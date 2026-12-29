"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const spawn = require("child_process").spawn;
const files = require("./lib/files");
const loadSettings = require("./lib/settings");
const exportVideo = require("./lib/exporter");
const Library = require("./lib/library");
const Panel = require("./lib/panel");
const Photoshop = require("./lib/photoshop");
const Recorder = require("./lib/recorder");

const SAVE_STATS = 60 * 1000;

function explorer(args) {
    spawn("explorer.exe", args, { stdio: "ignore" }).on("error", () => {});
}

// Recordings and settings. Before the project was renamed, they were in CanvasTimelapse.
function dataFolder(logger) {
    const local = process.env.LOCALAPPDATA || os.homedir();
    const folder = path.join(local, "PSDRecorder"), old = path.join(local, "CanvasTimelapse");
    if (!fs.existsSync(folder) && fs.existsSync(old)) {
        try {
            fs.renameSync(old, folder);
        } catch (e) {                   // in use: stay there for now, so nothing gets split up
            logger.warn("Will move the recordings next time: " + e.message);
            return old;
        }
    }
    files.mkdirs(folder);
    return folder;
}

exports.init = function (generator, config, logger) {
    const root = dataFolder(logger);
    const store = loadSettings(path.join(root, "settings.json"), logger);
    const settings = store.settings;
    store.save();

    const logError = e => logger.error(e.stack || String(e));

    let warned = false;
    const captureFailed = e => {
        logError(e);
        if (warned) { return; }         // one dialog per session, the rest goes to the log
        warned = true;
        generator.alert("PSD Recorder could not record a frame: " + e.message);
    };

    const photoshop = new Photoshop(generator, logger);
    const library = new Library(path.join(root, "recordings"), logger);
    const recorder = new Recorder(photoshop, library, settings, captureFailed);

    let message = null;                 // the last thing the panel should tell: { text, error }
    let exporting = false;

    function toggle() {
        recorder.setEnabled(!settings.enabled);
        store.save();
    }

    async function exportActive(fps) {
        if (exporting) { return; }
        if (fps >= 1 && fps <= 60) {
            settings.fps = Math.round(fps);         // remembered for the next export
            store.save();
        }
        exporting = true;
        message = null;
        panel.update();
        try {
            const recording = await recorder.flush(await photoshop.activeDocumentId());
            if (recording === undefined) { throw new Error("could not capture the last edit"); }
            if (recording === null) { throw new Error("this document has no recording yet"); }
            const video = await exportVideo(recording, settings);
            message = { text: "Saved " + path.basename(video) };
            explorer(["/select,", video]);
        } catch (e) {
            logError(e);
            message = { text: "Export failed: " + e.message, error: true };
        } finally {
            exporting = false;
        }
    }

    const command = run => argument => Promise.resolve(argument).then(run).catch(logError).then(() => panel.update());
    const panel = new Panel(
        () => Object.assign({ recording: settings.enabled, fps: settings.fps, exporting: exporting, message: message }, recorder.status()),
        new Map([
            ["toggle", command(toggle)],
            ["export", command(exportActive)],
            ["folder", command(() => explorer([library.root]))]
        ]), logger);
    recorder.onChange = () => panel.update();

    // An exception escaping from here would take down Photoshop's whole Generator process.
    const listen = (event, handler) => {
        generator.onPhotoshopEvent(event, value => { Promise.resolve(value).then(handler).catch(logError); });
    };

    async function start() {
        listen("imageChanged", event => recorder.imageChanged(event));
        listen("save", () => recorder.saved());
        // Documents that were already open, e.g. when Photoshop was started by opening a file.
        (await generator.getOpenDocumentIDs()).forEach(id => recorder.imageChanged({ id: id }));
        panel.listen();
        setInterval(() => recorder.saveAllStats(), SAVE_STATS);
    }
    start().catch(logError);
};
