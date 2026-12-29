"use strict";
// Decides when to capture. Purely event driven: idle documents cost nothing.

const SETTLE = 400;            // let a burst of events finish before looking at the canvas
const MAX_LOAD = 1 / 20;       // never spend more than ~5% of the time capturing
const MAX_BACKOFF = 10000;

class OpenDocument {
    constructor(id) {
        this.id = id;              // Photoshop's document id, valid while it is open
        this.attached = false;     // captured once, and its existing recording was looked up
        this.pending = false;      // a capture was due but did not happen yet
        this.docId = null;         // the file's own permanent id
        this.recording = null;
        this.baseline = null;      // the picture as opened, until the first edit creates a recording
        this.timer = null;
        this.lastCapture = 0;
        this.cost = 0;             // how long the last capture took
    }
}

class Recorder {
    constructor(photoshop, library, settings, onError) {
        this.photoshop = photoshop;
        this.library = library;
        this.settings = settings;
        this.onError = onError;
        this.docs = new Map();          // by Photoshop document id
        this.queue = Promise.resolve(); // everything touching Photoshop or disk runs one at a time
    }

    // Never rejects: errors are reported here, and the result says whether the task succeeded.
    enqueue(task) {
        this.queue = this.queue.then(task).then(() => true, e => {
            this.onError(e);
            return false;
        });
        return this.queue;
    }

    imageChanged(event) {
        if (!event || typeof event.id !== "number") { return; }
        if (event.closed) { return this.closed(event.id); }
        if (!this.docs.has(event.id)) { this.docs.set(event.id, new OpenDocument(event.id)); }
        const doc = this.docs.get(event.id);
        // Guides, generator settings etc. can't change pixels, and neither can switching documents.
        // But only the active document can be captured, so switching is the time to catch up.
        if (event.metaDataOnly && doc.attached && !(event.active && doc.pending)) { return; }
        this.schedule(doc);
    }

    closed(id) {
        const doc = this.docs.get(id);
        if (!doc) { return; }
        this.cancel(doc);
        this.docs.delete(id);
        // Look at doc.recording only when it's our turn: a queued capture may still create it.
        this.enqueue(() => doc.recording && this.library.release(doc.recording));
    }

    // Capture right away, e.g. after a save, so the new path is noticed before the file closes.
    captureNow() {
        if (this.settings.enabled) { this.docs.forEach(doc => this.startTimer(doc, 0)); }
    }

    setEnabled(enabled) {
        this.settings.enabled = enabled;
        this.docs.forEach(doc => enabled ? this.schedule(doc) : this.cancel(doc));
    }

    // Brings the document's recording up to date. Resolves to it, to null if there is none,
    // or to undefined if capturing failed (already reported).
    async flush(id) {
        const doc = this.docs.get(id);
        if (!doc) { return null; }
        return await this.enqueue(() => this.capture(doc)) ? doc.recording : undefined;
    }

    schedule(doc) {
        if (!this.settings.enabled || doc.timer) { return; }
        const stride = doc.recording ? doc.recording.meta.stride : 1;
        const gap = Math.max(this.settings.intervalMs * stride, Math.min(doc.cost / MAX_LOAD, MAX_BACKOFF));
        this.startTimer(doc, Math.max(SETTLE, doc.lastCapture + gap - Date.now()));
    }

    startTimer(doc, delay) {
        this.cancel(doc);
        doc.timer = setTimeout(() => {
            doc.timer = null;
            this.enqueue(() => this.capture(doc));
        }, delay);
    }

    cancel(doc) {
        clearTimeout(doc.timer);
        doc.timer = null;
    }

    async capture(doc) {
        if (this.docs.get(doc.id) !== doc) { return; }      // closed meanwhile
        const started = Date.now();
        doc.pending = true;
        const shot = await this.photoshop.snapshot(doc.id, this.settings.maxDimension, !doc.attached);
        if (!shot) { return; }                              // not the active document
        doc.lastCapture = Date.now();
        doc.cost = doc.lastCapture - started;

        if (!doc.attached) {
            doc.recording = await this.library.claim(shot, shot.jpeg);
            doc.baseline = doc.recording ? null : shot.jpeg;
            doc.docId = shot.docId;
            doc.attached = true;
        }
        // While paused we only look up the existing recording, so it can still be exported.
        if (this.settings.enabled) { await this.record(doc, shot, started); }
        doc.pending = false;
    }

    async record(doc, shot, started) {
        shot.docId = doc.docId;                             // only the first snapshot asks for it
        if (!doc.recording) {
            // Merely opening a file creates nothing; the first real edit does.
            if (doc.baseline.equals(shot.jpeg)) { return; }
            doc.recording = await this.library.create(shot);
            await doc.recording.append(doc.baseline, started);
            doc.baseline = null;
        }
        const recording = doc.recording;
        if (recording.meta.path !== shot.path) { await this.library.assign(recording, shot); }
        if (await recording.append(shot.jpeg, doc.lastCapture) &&
                recording.records.length >= this.settings.maxFrames) {
            await recording.thin();
        }
    }
}

module.exports = Recorder;
