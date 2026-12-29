"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULTS = {
    enabled: true,
    maxDimension: 1600,    // longest side of a frame, in pixels
    fps: 30,               // of the exported video
    outputDir: path.join(os.homedir(), "Videos", "Photoshop Timelapses")
};

// Returns { settings, save }. A file we can't parse is left alone rather than overwritten.
module.exports = function loadSettings(file, logger) {
    let saved = {}, writable = true;
    try {
        saved = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch (e) {
        if (e.code !== "ENOENT") {
            writable = false;
            logger.error("Can't read settings.json, using defaults: " + e.message);
        }
    }
    const settings = Object.assign({}, DEFAULTS, saved);
    Object.keys(settings).forEach(key => { if (!(key in DEFAULTS)) { delete settings[key]; } });   // obsolete
    ["maxDimension", "fps"].forEach(key => {
        if (!(settings[key] > 0)) { settings[key] = DEFAULTS[key]; }
    });
    settings.maxDimension = Math.round(settings.maxDimension);

    const save = () => {
        if (!writable) { return; }
        try {
            fs.writeFileSync(file + ".tmp", JSON.stringify(settings, null, 2));
            fs.renameSync(file + ".tmp", file);     // so a crash can't leave half a file
        } catch (e) {
            logger.error("Can't save settings.json: " + e.message);
        }
    };
    return { settings, save };
};
