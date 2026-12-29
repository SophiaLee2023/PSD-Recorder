"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULTS = {
    enabled: true,
    intervalMs: 2000,      // at most one frame per this much time, and only when something changed
    maxDimension: 1600,    // longest side of a frame, in pixels
    maxFrames: 7200,       // when reached, every other frame is dropped and the rate halves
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
    ["intervalMs", "maxDimension", "maxFrames", "fps"].forEach(key => {
        if (!(settings[key] > 0)) { settings[key] = DEFAULTS[key]; }
    });
    settings.maxDimension = Math.round(settings.maxDimension);
    settings.maxFrames = Math.max(settings.maxFrames, 10);

    const save = () => {
        if (writable) { fs.writeFileSync(file, JSON.stringify(settings, null, 2)); }
    };
    return { settings, save };
};
