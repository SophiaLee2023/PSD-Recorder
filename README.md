# PSD Recorder

Records a timelapse of your canvas while you work and exports it as an MP4. Only document edits are
recorded: zooming, panning and rotating the view never show up. Windows, Photoshop 2020 (21.x).

## Install

1. Double-click **setup.exe**, allow it to make changes, and click *Install*.
2. Restart Photoshop. *Preferences > Plug-ins > Enable Generator* must be on.
3. Open **Window > Extensions > Recorder** and dock the panel where you like.

To remove it, use *Settings > Apps > Installed apps > PSD Recorder*. Your recordings are kept.

## Use

Recording is automatic for every document, with one frame after every finished stroke or
other edit. Nothing is captured without an edit. If you start the next stroke before Photoshop has rendered the
frame, both strokes share one. It works with the panel closed, too.

The panel shows the active document, its number of edits and created layers (counted while recording is on), and
how long it has been open. The clock always runs while the document is open, and continues when you open it again.

- **Recording** turns recording on or off for all documents (remembered).
- **Export Video** lets you choose the frame rate, shows the number of frames and the length of the video, and
  makes an MP4 of the active document in `Videos\Photoshop Timelapses`.
- **Open Folder** shows the recordings.

## What continues, and what doesn't

- Closing and reopening the file, Photoshop or the PC continues the same recording. Every frame is
  flushed to disk as it is captured, so a crash loses at most the frame being written.
- Renaming or moving a file is detected by the file's internal ID.
- After **Save As**, the recording follows the new file. The old file starts a new one if edited again.
- An edit made right before closing may be missing until you edit the file again.

## Settings

`%LOCALAPPDATA%\PSDRecorder\settings.json`, read when Photoshop starts:

| Setting | Default | |
|---|---|---|
| `maxDimension` | 1600 | Longest side of a frame in pixels |
| `fps` | 30 | Frame rate last chosen for an export |
| `outputDir` | `Videos\Photoshop Timelapses` | |

Recordings are never thinned out or deleted automatically; expect roughly 50-300 KB per stroke. Each is a folder in
`%LOCALAPPDATA%\PSDRecorder\recordings`. To free the space, close Photoshop and delete it. A recording whose document
no longer exists can still be exported:

    Encoder.exe "<recording folder>\frames.tlr" out.mp4

(found in Photoshop's `Plug-ins\Generator\psd-recorder`).

## How it works

- `plugin/` does the recording. It is a [Generator](https://github.com/adobe-photoshop/generator-core) plugin, because
  UXP plugins don't run in Photoshop 2020. After every edit, Photoshop itself flattens, shrinks and JPEG-encodes the
  image; identical frames are discarded.
- `panel/` is a CEP extension that controls the plugin over a named pipe.
- `encoder/` creates the video (H.264) with Windows Media Foundation.
- `installer/` is the source of `setup.exe`, which contains all of the above.

After changing anything, run `tools/build-installer.sh` from WSL. It needs only what is part of Windows, and Adobe's
signing tool if the panel changed (see `tools/sign-panel.sh`).
