"use strict";
// The only code that talks to Photoshop.

const TIMEOUT = 5 * 60 * 1000;   // commands queue up while a dialog is open in Photoshop

/* Runs inside Photoshop (ExtendScript, ES3). Read-only: no history state, no dirty flag.
   If size is 0 it renders nothing, but looks up the file's id. That is too slow to do for every frame:
   the metadata of old files can be huge. */
/* global app, ActionDescriptor, stringIDToTypeID, executeAction, DialogModes */
function snapshotJSX(id, size) {
    try {
        var started = new Date().getTime();
        if (!app.documents.length || app.activeDocument.id !== id) { return "inactive"; }
        var doc = app.activeDocument, file = "", docId = "";
        try { file = doc.fullName.fsName; } catch (unsaved) {}
        if (size) {
            // Photoshop flattens, downscales and JPEG-encodes natively, then sends the bytes to us.
            var d = new ActionDescriptor();
            d.putInteger(stringIDToTypeID("documentID"), id);
            d.putInteger(stringIDToTypeID("width"), size);
            d.putInteger(stringIDToTypeID("height"), size);
            d.putInteger(stringIDToTypeID("format"), 1);
            executeAction(stringIDToTypeID("sendDocumentThumbnailToNetworkClient"), d, DialogModes.NO);
        } else {
            try {
                var m = /xmpMM:DocumentID(?:="|>)([^"<]+)/.exec(doc.xmpMetadata.rawData);
                docId = m ? m[1] : "";
            } catch (noXmp) {}
        }
        return ["ok", encodeURIComponent(doc.name), encodeURIComponent(file), encodeURIComponent(docId),
            started, new Date().getTime() - started].join("|");
    } catch (e) {
        return "error|" + e;
    }
}

// Decodes snapshotJSX's result: null if the document isn't active, undefined for unrelated messages.
function parseReply(text) {
    const parts = String(text).split("|");
    if (parts[0] === "inactive") { return null; }
    if (parts[0] === "error") { throw new Error(text); }
    if (parts[0] !== "ok") { return undefined; }
    const values = parts.slice(1).map(decodeURIComponent);
    return {
        name: values[0], path: values[1] || null, docId: values[2] || null,
        started: Number(values[3]), cost: Number(values[4])
    };
}

function extractJpeg(body) {
    const start = body.indexOf(Buffer.from([0xff, 0xd8, 0xff]));   // skips the leading format byte
    if (start < 0 || start > 16) { throw new Error("Photoshop did not return a JPEG"); }
    return Buffer.from(body.slice(start));   // copy: body is a view of a shared receive buffer
}

class Photoshop {
    constructor(generator, logger) {
        this.generator = generator;
        this.logger = logger;
    }

    // Like snapshot(), but with the file's id instead of a picture.
    describe(id) {
        return this.snapshot(id, 0);
    }

    // Resolves to { name, path, started, cost, jpeg }, or null if the document isn't the active one.
    snapshot(id, size) {
        const script = "(" + snapshotJSX + ")(" + [id, size].join(",") + ")";
        return new Promise((resolve, reject) => {
            // Private, but it is what getPixmap() uses: the public calls can't receive binary replies.
            const deferred = this.generator._sendJSXString(script, undefined, true);
            let info = null, jpeg = null;
            let timer = setTimeout(() => finish(new Error("Photoshop did not respond")), TIMEOUT);

            const finish = (error, value) => {
                clearTimeout(timer);
                deferred.resolve();      // releases generator-core's bookkeeping
                if (error) { reject(error); } else { resolve(value); }
            };
            deferred.promise.progress(message => {
                try {
                    if (message.type === "pixmap") {
                        jpeg = extractJpeg(message.value);
                    } else if (message.type === "javascript") {
                        const reply = parseReply(message.value);
                        if (reply === null) { return finish(null, null); }
                        if (reply) {
                            info = reply;
                            clearTimeout(timer);
                            timer = setTimeout(() => finish(new Error("Photoshop sent no image")), 15000);
                        }
                    }
                    if (info && (jpeg || !size)) {
                        if (jpeg) { this.logger.info("Frame rendered in " + info.cost + " ms"); }
                        finish(null, Object.assign(info, { jpeg: jpeg }));
                    }
                } catch (e) {
                    finish(e);
                }
            });
            deferred.promise.fail(e => finish(new Error("Photoshop error: " + e)));
        });
    }

    activeDocumentId() {
        return Promise.resolve(this.generator.evaluateJSXString(
            "app.documents.length ? app.activeDocument.id : 0", true)).then(Number);
    }
}

module.exports = Photoshop;
