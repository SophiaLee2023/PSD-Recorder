"use strict";
const os = require("os");
const path = require("path");
const spawn = require("child_process").spawn;
const files = require("./lib/files");
const loadSettings = require("./lib/settings");
const exportVideo = require("./lib/exporter");
const Library = require("./lib/library");
const Photoshop = require("./lib/photoshop");
const Recorder = require("./lib/recorder");

function explorer(args) {
    spawn("explorer.exe", args, { stdio: "ignore" }).on("error", () => {});
}

exports.init = function (generator, config, logger) {
    const root = process.env.CANVAS_TIMELAPSE_HOME ||
        path.join(process.env.LOCALAPPDATA || os.homedir(), "CanvasTimelapse");
    files.mkdirs(root);
    const store = loadSettings(path.join(root, "settings.json"), logger);
    const settings = store.settings;
    store.save();

    const logError = e => logger.error(e.stack || String(e));

    let warned = false;
    const captureFailed = e => {
        logError(e);
        if (warned) { return; }         // one dialog per session, the rest goes to the log
        warned = true;
        generator.alert("Canvas Timelapse could not record a frame: " + e.message);
    };

    const photoshop = new Photoshop(generator);
    const library = new Library(path.join(root, "recordings"), logger);
    const recorder = new Recorder(photoshop, library, settings, captureFailed);

    const menu = [
        { id: "canvas-timelapse-toggle", label: "Timelapse: Record Canvas", checked: settings.enabled, run: toggle },
        { id: "canvas-timelapse-export", label: "Timelapse: Export Video", checked: false, run: exportActive },
        { id: "canvas-timelapse-folder", label: "Timelapse: Open Recordings Folder", checked: false,
            run: () => explorer([library.root]) }
    ];

    async function toggle() {
        recorder.setEnabled(!settings.enabled);
        store.save();
        await generator.toggleMenu(this.id, true, settings.enabled);
    }

    async function exportActive() {
        const recording = await recorder.flush(await photoshop.activeDocumentId());
        if (recording === undefined) { return; }
        if (recording === null) {
            generator.alert("There is no timelapse for this document yet. It starts with the first edit.");
            return;
        }
        if (recording.exporting) { return; }
        recording.exporting = true;
        try {
            explorer(["/select,", await exportVideo(recording, settings)]);
        } catch (e) {
            logError(e);
            generator.alert("Timelapse export failed: " + e.message);
        } finally {
            recording.exporting = false;
        }
    }

    async function onMenu(event) {
        const id = event && event.generatorMenuChanged && event.generatorMenuChanged.name;
        const item = menu.find(m => m.id === id);
        if (item) { await item.run(); }
    }

    // An exception escaping from here would take down Photoshop's whole Generator process.
    const listen = (event, handler) => {
        generator.onPhotoshopEvent(event, value => { Promise.resolve(value).then(handler).catch(logError); });
    };

    async function start() {
        listen("imageChanged", event => recorder.imageChanged(event));
        listen("generatorMenuChanged", onMenu);
        listen("save", () => recorder.captureNow());
        for (const item of menu) {
            await generator.addMenuItem(item.id, item.label, true, item.checked);
        }
        // Documents that were already open, e.g. when Photoshop was started by opening a file.
        (await generator.getOpenDocumentIDs()).forEach(id => recorder.imageChanged({ id: id }));
    }
    start().catch(logError);
};
