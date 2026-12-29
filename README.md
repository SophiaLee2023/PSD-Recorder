# PSD Recorder

Records a timelapse of your canvas while you work in Photoshop 2020 (Windows) and exports it as an MP4.
Zooming, panning and rotating the view never show up.

## Install

1. Run **setup.exe** and restart Photoshop.
2. Open **Window > Extensions > Recorder**.

If the panel says "Not connected", turn on *Preferences > Plug-ins > Enable Generator*.
To uninstall, use Windows' *Installed apps*. Your recordings are kept.

## Use

Every document is recorded automatically, one frame per finished stroke or other edit, even with the panel closed.
Reopening a file continues its recording. **Export Video** saves to `Videos\Photoshop Timelapses`.

- Save a new document at least once, or its recording can't be continued after closing it.
- Recordings are stored on this PC in `%LOCALAPPDATA%\PSDRecorder`, not in the PSD. They are never deleted
  automatically and take roughly 50-300 KB per stroke.
- Frame size (`maxDimension`) and video folder (`outputDir`) can be changed in `settings.json` there.

## Development

After changing anything, run `tools/build-installer.sh` from WSL to rebuild `setup.exe`. Changing `panel/` also needs
Adobe's signing tool, see `tools/sign-panel.sh`.
