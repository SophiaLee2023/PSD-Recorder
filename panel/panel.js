"use strict";
// Only a remote control for the Generator plugin, which does the recording. It is told when something
// changes and never runs scripts in Photoshop, so having it open doesn't slow down drawing.
(function () {
    const nodeRequire = window.cep_node ? window.cep_node.require : window.require;
    const net = nodeRequire("net"), os = nodeRequire("os");
    const PIPE = "\\\\.\\pipe\\psd-recorder-" + os.userInfo().username;     // see plugin/lib/panel.js
    const RETRY = 2000;
    const HOLD = 2;             // seconds the finished picture stays at the end, see Encoder.cs
    const cep = window.__adobe_cep__;
    const el = id => document.getElementById(id);
    let socket = null, state = null;
    let fps = null;             // chosen here, null until the plugin told us the last one used

    const pad = n => String(n).padStart(2, "0");
    const count = (n, thing) => n.toLocaleString() + " " + thing + (n === 1 ? "" : "s");

    // Elapsed is the time the document has been open over all sessions.
    function showStatus() {
        if (!state || !state.document) { return; }
        const seconds = Math.max(0, Math.floor((Date.now() - state.openSince) / 1000));
        el("status").textContent = [
            count(state.edits, "edit"),
            Math.floor(seconds / 3600) + ":" + pad(Math.floor(seconds / 60) % 60) + ":" + pad(seconds % 60) + " elapsed",
            count(state.layers, "layer") + " created"
        ].join("\n");
    }

    function show(newState) {
        state = newState;
        if (state && fps === null) { setFps(state.fps); }
        document.documentElement.classList.toggle("recording", !!state && state.recording);
        el("document").textContent = !state ? "Not connected" : state.document || "No document open";
        el("status").textContent = state ? ""
            : "Waiting for Photoshop. If this stays, turn on Preferences > Plug-ins > Enable Generator.";
        el("status").title = state && state.document ? "Elapsed: how long this document has been open in total" : "";
        showStatus();
        el("toggle-label").textContent = state && state.recording ? "Recording" : "Recording is off";
        el("toggle").title = state && state.recording ? "Click to stop recording" : "Click to start recording";
        el("export").textContent = state && state.exporting ? "Exporting\u2026" : "Export Video";
        el("toggle").disabled = el("folder").disabled = !state;
        el("export").disabled = !state || !state.frames || state.exporting;
        if (el("export").disabled) { el("options").hidden = true; }
        showEstimate();
        el("message").textContent = state && state.message ? state.message.text : "";
        el("message").className = state && state.message && state.message.error ? "error" : "dim";
    }

    // Hours:minutes:seconds without leading zeros, with a decimal if it isn't a whole second: 2:23:02.5
    function length(seconds) {
        const tenths = Math.round(seconds * 10), whole = Math.floor(tenths / 10);
        const h = Math.floor(whole / 3600), m = Math.floor(whole / 60) % 60, s = whole % 60;
        const decimal = tenths % 10 ? "." + tenths % 10 : "";
        return h ? h + ":" + pad(m) + ":" + pad(s) + decimal : m ? m + ":" + pad(s) + decimal : s + decimal + "s";
    }

    function showEstimate() {
        if (!state || !fps) { return; }
        el("estimate").textContent = count(state.frames, "frame") +
            " \u00b7 " + length(state.frames / fps + HOLD) + " video";
    }

    function setFps(value) {
        fps = Math.min(60, Math.max(1, Math.round(value) || 1));
        el("fps").value = el("fps-slider").value = fps;
        showEstimate();
    }

    function connect() {
        let received = "";
        socket = net.connect(PIPE);
        socket.setEncoding("utf8");
        socket.on("data", chunk => {
            const lines = (received + chunk).split("\n");
            received = lines.pop();
            if (lines.length) { show(JSON.parse(lines[lines.length - 1])); }
        });
        socket.on("error", () => {});       // always followed by "close"
        socket.on("close", () => {
            socket = null;
            show(null);
            setTimeout(connect, RETRY);
        });
    }

    const send = command => { if (socket) { socket.write(command + "\n"); } };
    // Gives the keyboard back to Photoshop, so its shortcuts keep working after using the panel.
    function leave(id) {
        el(id).blur();
        cep.dispatchEvent({ type: "com.adobe.PhotoshopLoseFocus", scope: "APPLICATION",
            appId: "PHXS", extensionId: cep.getExtensionId(), data: "" });
    }

    const buttons = {
        toggle: () => send("toggle"),
        folder: () => send("folder"),
        export: () => { el("options").hidden = !el("options").hidden; },
        cancel: () => { el("options").hidden = true; },
        create: () => {
            el("options").hidden = true;
            send("export " + fps);
        }
    };
    Object.keys(buttons).forEach(id => {
        el(id).addEventListener("click", () => {
            buttons[id]();
            leave(id);
        });
    });

    el("fps-slider").addEventListener("input", () => setFps(el("fps-slider").value));
    el("fps-slider").addEventListener("change", () => leave("fps-slider"));
    el("fps").addEventListener("change", () => {      // not "input", to not correct while typing
        setFps(el("fps").value);
        leave("fps");
    });

    function matchTheme() {
        const c = JSON.parse(cep.getHostEnvironment()).appSkinInfo.panelBackgroundColor.color;
        const rgb = [c.red, c.green, c.blue].map(Math.round);
        document.documentElement.style.setProperty("--bg", "rgb(" + rgb.join(",") + ")");
        document.documentElement.classList.toggle("light", rgb[1] > 128);
    }
    cep.addEventListener("com.adobe.csxs.events.ThemeColorChanged", matchTheme);
    matchTheme();
    show(null);
    setInterval(showStatus, 1000);
    connect();
}());
