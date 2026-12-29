"use strict";
// Finds the recording that belongs to a document, across sessions, renames and moves.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const files = require("./files");
const Recording = require("./recording");

function samePath(a, b) {
    return !!a && !!b && path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
}

async function fileIsGone(recording) {
    return !recording.meta.path || !await files.exists(recording.meta.path);
}

class Library {
    constructor(root, logger) {
        this.root = root;
        this.recordings = [];
        files.mkdirs(root);
        fs.readdirSync(root).forEach(name => {
            const dir = path.join(root, name);
            try {
                this.recordings.push(Recording.load(dir));
            } catch (e) {
                if (e.code === "ENOENT" || e.code === "ENOTDIR") { return; }   // not a recording
                logger.error("Ignoring unreadable recording " + dir + ": " + e.message);
            }
        });
    }

    // Returns the document's recording, opened and reserved until release(), or null.
    async claim(info, jpeg) {
        const recording = await this.find(info, jpeg);
        if (recording) {
            await recording.open();
            recording.inUse = true;
        }
        return recording;
    }

    async release(recording) {
        recording.inUse = false;
        await recording.close();
    }

    async find(info, jpeg) {
        // An unsaved document has no identity to look up; it always starts fresh.
        if (!info.path) { return null; }
        const free = this.recordings.filter(r => !r.inUse);

        const byPath = free.find(r => samePath(r.meta.path, info.path));
        if (byPath) { return byPath; }

        // The file was moved or renamed outside Photoshop, or first saved while closing.
        // Only consider recordings whose own file is gone, so copies don't steal a history.
        for (const r of free) {
            if (info.docId && r.meta.docId === info.docId && await fileIsGone(r)) { return r; }
        }
        for (const r of free) {
            if (await fileIsGone(r) && await r.endsWith(jpeg)) { return r; }
        }
        return null;
    }

    // Starts a new recording, already reserved for the document.
    async create(info) {
        const safe = info.name.replace(/[^\w\- ]+/g, "_").slice(0, 40).trim();
        const id = Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
        const dir = path.join(this.root, safe + "-" + id);
        fs.mkdirSync(dir);
        const recording = new Recording(dir, { created: new Date().toISOString() });
        await this.assign(recording, info);
        recording.inUse = true;
        this.recordings.push(recording);
        return recording;
    }

    // A recording follows its live document, so after "Save As" it belongs to the new file.
    async assign(recording, info) {
        for (const other of this.recordings) {
            if (other !== recording && samePath(other.meta.path, info.path)) {
                other.meta.path = null;   // its file was overwritten by this document
                other.meta.docId = null;
                await other.saveMeta();
            }
        }
        recording.meta.name = info.name;
        recording.meta.path = info.path;
        recording.meta.docId = info.docId || recording.meta.docId || null;
        await recording.saveMeta();
    }
}

module.exports = Library;
