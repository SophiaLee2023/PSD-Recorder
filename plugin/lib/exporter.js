"use strict";
const path = require("path");
const execFile = require("util").promisify(require("child_process").execFile);
const files = require("./files");

const ENCODER = path.join(__dirname, "..", "TimelapseEncoder.exe");

// Encodes a recording to MP4 and resolves to the video's path.
module.exports = async function exportVideo(recording, settings) {
    files.mkdirs(settings.outputDir);
    const now = new Date();
    const stamp = new Date(now - now.getTimezoneOffset() * 60000)      // local time
        .toISOString().slice(0, 19).replace("T", " ").replace(/:/g, "");
    const name = path.parse(recording.meta.name).name.replace(/[<>:"/\\|?*]/g, "_");
    const output = path.join(settings.outputDir, name + " timelapse " + stamp + ".mp4");
    try {
        await execFile(ENCODER, [recording.framesPath, output, String(settings.fps)],
            { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
    } catch (e) {
        throw new Error((e.stderr || "").trim() || e.message);
    }
    return output;
};
