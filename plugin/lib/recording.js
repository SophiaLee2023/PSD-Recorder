"use strict";
// One recording = one folder holding recording.json (metadata) and frames.tlr.
//
// frames.tlr is an append-only list of records, so a crash can only ever damage the tail:
//   "PTL1" | uint32 jpegLength | double unixMillis | jpeg bytes        (little endian)

const fs = require("fs");
const path = require("path");
const files = require("./files");

const MAGIC = Buffer.from("PTL1");
const HEADER = 16;
const JPEG_END = Buffer.from([0xff, 0xd9]);
const LARGE_LOSS = 32 * 1024 * 1024;
const META_FILE = "recording.json";

// Total length of the record starting with this header, or 0 if it isn't one.
function recordLength(header) {
    return header.slice(0, 4).equals(MAGIC) ? HEADER + header.readUInt32LE(4) : 0;
}

class Recording {
    constructor(dir, meta) {
        this.dir = dir;
        this.meta = Object.assign({}, meta, { stride: meta.stride || 1 });   // { name, path, docId, created, stride }
        this.framesPath = path.join(dir, "frames.tlr");
        this.inUse = false;        // fed by an open document
        this.exporting = false;    // the encoder is reading frames.tlr, so don't replace it
        this.fd = null;
        this.records = [];         // [{ offset, length }], length includes the header
        this.end = 0;
        this.last = null;          // last JPEG, used to drop unchanged frames
    }

    static load(dir) {
        return new Recording(dir, JSON.parse(fs.readFileSync(path.join(dir, META_FILE), "utf8")));
    }

    async saveMeta() {
        const file = path.join(this.dir, META_FILE);
        const json = Buffer.from(JSON.stringify(this.meta, null, 2));
        await files.writeSynced(file + ".tmp", fd => files.writeFully(fd, json, 0));
        await files.rename(file + ".tmp", file);
    }

    async open() {
        if (this.fd !== null) { return; }
        // "r+" would fail on a missing file and "w+" would truncate, so create it explicitly.
        const fd = await files.open(this.framesPath, fs.constants.O_RDWR | fs.constants.O_CREAT);
        try {
            const size = (await files.fstat(fd)).size;
            const header = Buffer.alloc(HEADER);
            const records = [];
            let end = 0;
            while (end + HEADER <= size && await files.readFully(fd, header, end)) {
                const length = recordLength(header);
                if (!length || end + length > size) { break; }
                records.push({ offset: end, length: length });
                end += length;
            }
            if (end < size) {
                // Normally a half-written last frame. Anything bigger is worth keeping a copy of.
                if (size - end > LARGE_LOSS) {
                    await files.copyFile(this.framesPath, this.framesPath + "." + Date.now() + ".damaged");
                }
                await files.ftruncate(fd, end);
            }
            this.last = null;
            if (records.length) {
                const tail = records[records.length - 1];
                this.last = Buffer.alloc(tail.length - HEADER);
                await files.readFully(fd, this.last, tail.offset + HEADER);
            }
            this.records = records;
            this.end = end;
            this.fd = fd;
        } catch (e) {
            await files.close(fd);
            throw e;
        }
    }

    async close() {
        if (this.fd === null) { return; }
        const fd = this.fd;
        this.fd = null;
        this.records = [];
        this.last = null;
        await files.close(fd);
    }

    // Whether this closed recording's last frame is exactly this JPEG. Looks only at the end of the
    // file, so checking many recordings is cheap; one with a damaged tail gets the full open().
    async endsWith(jpeg) {
        let intact = false;
        const fd = await files.open(this.framesPath, "r").catch(() => null);
        if (fd !== null) {
            try {
                const size = (await files.fstat(fd)).size;
                const ending = Buffer.alloc(JPEG_END.length), header = Buffer.alloc(HEADER);
                const start = size - HEADER - jpeg.length;
                intact = size > HEADER && await files.readFully(fd, ending, size - ending.length) && ending.equals(JPEG_END);
                if (start >= 0 && await files.readFully(fd, header, start) && recordLength(header) === size - start) {
                    const tail = Buffer.alloc(jpeg.length);
                    if (await files.readFully(fd, tail, start + HEADER) && tail.equals(jpeg)) { return true; }
                }
            } finally {
                await files.close(fd);
            }
        }
        if (intact) { return false; }
        await this.open();
        const matches = this.last !== null && this.last.equals(jpeg);
        await this.close();
        return matches;
    }

    // Returns false, storing nothing, if the picture is the same as the last one.
    async append(jpeg, time) {
        await this.open();
        if (this.last && this.last.equals(jpeg)) { return false; }
        const header = Buffer.alloc(HEADER);
        MAGIC.copy(header, 0);
        header.writeUInt32LE(jpeg.length, 4);
        header.writeDoubleLE(time, 8);
        const record = Buffer.concat([header, jpeg]);
        await files.writeFully(this.fd, record, this.end);
        await files.fsync(this.fd);
        // Only advance after a successful write: a failed one is simply overwritten next time.
        this.records.push({ offset: this.end, length: record.length });
        this.end += record.length;
        this.last = jpeg;
        return true;
    }

    // Drop every other frame and halve the future capture rate, so size stays bounded while
    // the video still covers the whole history evenly. The first and last frames always stay.
    async thin() {
        if (this.exporting) { return; }
        const count = this.records.length;
        const keep = this.records.filter((r, i) => i === 0 || (count - 1 - i) % 2 === 0);
        const buffer = Buffer.allocUnsafe(keep.reduce((max, r) => Math.max(max, r.length), 0));
        const records = [];
        let end = 0;
        await files.writeSynced(this.framesPath + ".tmp", async out => {
            for (const r of keep) {
                const record = buffer.slice(0, r.length);
                if (!await files.readFully(this.fd, record, r.offset)) { throw new Error("short read while thinning"); }
                await files.writeFully(out, record, end);
                records.push({ offset: end, length: r.length });
                end += r.length;
            }
        });
        const last = this.last;
        await this.close();              // Windows can't replace an open file
        await files.rename(this.framesPath + ".tmp", this.framesPath);
        this.meta.stride *= 2;
        await this.saveMeta();
        this.fd = await files.open(this.framesPath, "r+");
        this.records = records;
        this.end = end;
        this.last = last;
    }
}

module.exports = Recording;
