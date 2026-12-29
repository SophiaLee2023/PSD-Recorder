"use strict";
// Captures the canvas once after every finished stroke or other edit, and at no other time:
// Photoshop can't be used while it renders a frame, so no render may be wasted.

const path = require("path");

const SETTLE = 30;             // one edit can send several events
const OPENING = 500;           // events this soon after opening describe the file, not an edit

// Parts of an imageChanged event that say nothing about the picture, unless layers changed as well.
const NOT_AN_EDIT = ["active", "file", "selection", "generatorSettings", "comps"];

function isEdit(event) {
    return !event.metaDataOnly && (!!event.layers || !NOT_AN_EDIT.some(key => key in event));
}

class OpenDocument {
    constructor(id) {
        this.id = id;              // Photoshop's document id, valid while it is open
        this.name = null;
        this.opening = true;
        this.attached = false;     // its existing recording was looked up
        this.changed = false;      // edited since the last capture
        this.capturing = false;
        this.lastEdit = 0;         // when we heard of the last edit
        this.edits = 0;            // edits, layers and open time not yet added to the recording
        this.layers = 0;
        this.openSince = Date.now();
        this.knownLayers = new Set();
        this.docId = null;         // the file's own permanent id
        this.recording = null;     // created by the first edit
        this.due = null;           // timer of the scheduled capture
    }
}

class Recorder {
    constructor(photoshop, library, settings, onError) {
        this.photoshop = photoshop;
        this.library = library;
        this.settings = settings;
        this.onError = onError;
        this.onChange = () => {};       // status() may have changed
        this.docs = new Map();          // by Photoshop document id
        this.activeId = null;
        this.queue = Promise.resolve(); // everything touching Photoshop or disk runs one at a time
    }

    // Never rejects: errors are reported here, and the result says whether the task succeeded.
    enqueue(task) {
        this.queue = this.queue.then(task).then(() => true, e => {
            this.onError(e);
            return false;
        }).then(ok => {
            this.onChange();
            return ok;
        });
        return this.queue;
    }

    // The active document's name and statistics, for display.
    status() {
        const doc = this.docs.get(this.activeId);
        const saved = doc && doc.recording && doc.recording.meta;
        return {
            document: doc ? doc.name : null,
            frames: saved ? doc.recording.records.length : 0,
            edits: (saved ? saved.edits : 0) + (doc ? doc.edits : 0),
            layers: (saved ? saved.layers : 0) + (doc ? doc.layers : 0),
            // As a moment instead of a duration, so the panel can run a clock by itself.
            openSince: doc ? doc.openSince - (saved ? saved.openMs : 0) : null
        };
    }

    isOpen(doc) {
        return this.docs.get(doc.id) === doc;
    }

    imageChanged(event) {
        if (!event || typeof event.id !== "number") { return; }
        if (event.closed) { return this.closed(event.id); }
        if (event.active) { this.activeId = event.id; }
        const doc = this.docs.get(event.id);
        if (!doc) { return this.opened(event.id); }

        // Saved, possibly just before closing. An unsaved document only has a name here.
        if (event.file && path.isAbsolute(event.file)) {
            const info = { name: path.basename(event.file), path: path.normalize(event.file) };
            this.enqueue(() => this.follow(doc, info));
        }
        if (event.layers) {
            this.countLayers(doc, event.layers);
            this.onChange();
        }
        if (doc.opening) { return; }
        if (isEdit(event)) {
            doc.changed = true;
            // Events in quick succession belong to the same edit.
            if (this.settings.enabled && Date.now() - doc.lastEdit > SETTLE) { doc.edits++; }
            doc.lastEdit = Date.now();
            this.schedule(doc);
            this.onChange();
        } else if (event.active) {
            // Only the active document can be accessed, so catch up on what was missed.
            if (!doc.attached) { this.enqueue(() => this.attach(doc)); }
            this.schedule(doc);
            this.onChange();
        }
    }

    // Undoing a deletion adds the same layer again, so each one is counted only once.
    countLayers(doc, layers) {
        layers.forEach(layer => {
            if (layer.added && !doc.opening && this.settings.enabled && !doc.knownLayers.has(layer.id)) { doc.layers++; }
            doc.knownLayers.add(layer.id);
            if (layer.layers) { this.countLayers(doc, layer.layers); }      // a group
        });
    }

    opened(id) {
        const doc = new OpenDocument(id);
        this.docs.set(id, doc);
        setTimeout(() => {
            doc.opening = false;
            this.enqueue(() => this.attach(doc));
        }, OPENING);
    }

    closed(id) {
        const doc = this.docs.get(id);
        if (!doc) { return; }
        this.cancel(doc);
        this.docs.delete(id);
        // Look at doc.recording only when it's our turn: a queued capture may still create it.
        this.enqueue(async () => {
            if (!doc.recording) { return; }
            try { await this.saveStats(doc); } finally { await this.library.release(doc.recording); }
        });
    }

    // Notices a new path or file id. Renders nothing, so saving stays fast.
    saved() {
        this.docs.forEach(doc => this.enqueue(async () => {
            if (!doc.recording || !this.isOpen(doc)) { return; }
            const info = await this.photoshop.describe(doc.id);
            if (info) { await this.follow(doc, info); }
        }));
    }

    setEnabled(enabled) {
        this.settings.enabled = enabled;
        this.docs.forEach(doc => enabled ? this.schedule(doc) : this.cancel(doc));
    }

    // Brings the document's recording up to date. Resolves to it, to null if there is none,
    // or to undefined if that failed (already reported).
    async flush(id) {
        const doc = this.docs.get(id);
        if (!doc) { return null; }
        const ok = await this.enqueue(async () => {
            await this.attach(doc);
            await this.capture(doc);
        });
        return ok ? doc.recording : undefined;
    }

    schedule(doc) {
        // During a capture, wait for its end: it may turn out to include this edit.
        if (!this.settings.enabled || !doc.changed || doc.due || doc.capturing) { return; }
        doc.due = setTimeout(() => {
            doc.due = null;
            this.enqueue(() => this.capture(doc));
        }, SETTLE);
    }

    cancel(doc) {
        clearTimeout(doc.due);
        doc.due = null;
    }

    // Finds the recording this document already has, without rendering anything.
    async attach(doc) {
        if (doc.attached || !this.isOpen(doc)) { return; }
        const info = await this.photoshop.describe(doc.id);
        if (!info) { return; }                              // not the active document
        this.activeId = doc.id;
        doc.recording = await this.library.claim(info);
        doc.attached = true;
        await this.follow(doc, info);
    }

    async capture(doc) {
        if (!this.settings.enabled || !doc.changed || !this.isOpen(doc)) { return; }
        await this.attach(doc);
        if (!doc.attached) { return; }                      // not active; or we might miss its recording
        doc.capturing = true;
        doc.changed = false;
        let done = false;
        try {
            const shot = await this.photoshop.snapshot(doc.id, this.settings.maxDimension);
            if (shot) {
                // Photoshop only answers between strokes. If another stroke ended before it did,
                // this picture already shows it.
                if (doc.lastEdit < shot.started) { doc.changed = false; }
                await this.record(doc, shot);
                done = true;
            }
        } finally {
            doc.capturing = false;
            if (this.isOpen(doc)) { this.schedule(doc); }   // if edited during the capture
            if (!done) { doc.changed = true; }              // retried at the next edit or activation
        }
    }

    async record(doc, shot) {
        if (doc.recording) {
            await this.follow(doc, shot);
        } else {
            doc.recording = await this.library.create({ name: shot.name, path: shot.path, docId: doc.docId });
        }
        await doc.recording.append(shot.jpeg, shot.started);
        await this.saveStats(doc);
    }

    async saveStats(doc) {
        const now = Date.now(), added = { edits: doc.edits, layers: doc.layers, openMs: now - doc.openSince };
        doc.edits = doc.layers = 0;
        doc.openSince = now;
        await doc.recording.addStats(added);
    }

    // Called regularly, so that a crash hardly loses any open time.
    saveAllStats() {
        this.docs.forEach(doc => this.enqueue(() => doc.recording && this.isOpen(doc) && this.saveStats(doc)));
    }

    // The recording belongs to its live document, so after "Save As" it follows to the new file.
    async follow(doc, info) {
        doc.name = info.name;
        doc.docId = info.docId || doc.docId;                // "Save As" may give the file a new one
        if (!doc.recording) { return; }
        const meta = doc.recording.meta;
        const docId = doc.docId || meta.docId;
        if (meta.path === info.path && meta.docId === docId) { return; }
        await this.library.assign(doc.recording, { name: info.name, path: info.path, docId: docId });
    }
}

module.exports = Recorder;
