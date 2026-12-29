"use strict";
// Connects the panel to this plugin over a named pipe, which web pages can't reach.
// To the panel: the whole state as a line of JSON, whenever it changes. From the panel: a command per line,
// optionally followed by a space and an argument.

const net = require("net");
const os = require("os");

const PIPE = process.env.PSD_RECORDER_PIPE || "\\\\.\\pipe\\psd-recorder-" + os.userInfo().username;
const RETRY = 2000;

class Panel {
    constructor(getState, commands, logger) {
        this.getState = getState;
        this.commands = commands;       // name -> function
        this.logger = logger;
        this.sockets = new Set();
        this.sent = "";
    }

    listen() {
        const server = net.createServer(socket => this.connected(socket));
        let logged = false;
        server.on("error", e => {       // e.g. the previous Photoshop is still shutting down
            if (!logged) { this.logger.warn("Panel connection: " + e.message); }
            logged = true;
            setTimeout(() => server.listen(PIPE), RETRY);
        });
        server.listen(PIPE);
    }

    connected(socket) {
        let received = "";
        this.sockets.add(socket);
        socket.setEncoding("utf8");
        socket.on("error", () => {});   // always followed by "close"
        socket.on("close", () => this.sockets.delete(socket));
        socket.on("data", chunk => {
            const lines = (received + chunk).split("\n");
            received = lines.pop();
            lines.map(line => line.split(" ")).forEach(words => {
                if (this.commands.has(words[0])) { this.commands.get(words[0])(words[1]); }
            });
        });
        socket.write(JSON.stringify(this.getState()) + "\n");
    }

    update() {
        const state = JSON.stringify(this.getState());
        if (state === this.sent) { return; }
        this.sent = state;
        this.sockets.forEach(socket => socket.write(state + "\n"));
    }
}

module.exports = Panel;
