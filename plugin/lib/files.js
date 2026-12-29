"use strict";
// Promise-based file helpers. Photoshop 2020 ships Node 8: no fs.promises, no recursive mkdir.

const fs = require("fs");
const path = require("path");
const promisify = require("util").promisify;

const open = promisify(fs.open), close = promisify(fs.close), fsync = promisify(fs.fsync);
const read = promisify(fs.read), write = promisify(fs.write);
const access = promisify(fs.access);

function mkdirs(dir) {
    if (fs.existsSync(dir)) { return; }
    if (path.dirname(dir) === dir) { throw new Error("the drive " + dir + " is not available"); }
    mkdirs(path.dirname(dir));
    fs.mkdirSync(dir);
}

function exists(file) {
    return access(file).then(() => true, () => false);
}

// fs.read and fs.write may transfer fewer bytes than asked for; these two don't.
async function readFully(fd, buffer, position) {
    let done = 0;
    while (done < buffer.length) {
        const n = (await read(fd, buffer, done, buffer.length - done, position + done)).bytesRead;
        if (!n) { return false; }
        done += n;
    }
    return true;
}
async function writeFully(fd, buffer, position) {
    let done = 0;
    while (done < buffer.length) {
        done += (await write(fd, buffer, done, buffer.length - done, position + done)).bytesWritten;
    }
}

// Creates a file through fill(fd) and returns once it is safely on disk.
async function writeSynced(file, fill) {
    const fd = await open(file, "w");
    try {
        await fill(fd);
        await fsync(fd);
    } finally {
        await close(fd);
    }
}

module.exports = {
    open, close, fsync, exists, mkdirs, readFully, writeFully, writeSynced,
    fstat: promisify(fs.fstat), ftruncate: promisify(fs.ftruncate),
    rename: promisify(fs.rename), copyFile: promisify(fs.copyFile)
};
