# Canvas Timelapse for Photoshop

Records a timelapse of your canvas while you work and exports it as an MP4. Only document edits are
recorded: zooming, panning and rotating the view never show up. Windows, Photoshop 2020 (21.x).

## Install

1. Double-click `install.cmd` and accept the administrator prompt.
2. Restart Photoshop. *Preferences > Plug-ins > Enable Generator* must be on.

`install.cmd -Uninstall` removes it and keeps your recordings.

## Use

Recording is automatic for every document, starting with its first edit. With a document open, see
**File > Generate**:

- **Timelapse: Record Canvas** turns recording on or off for all documents (remembered).
- **Timelapse: Export Video** makes an MP4 of the active document in `Videos\Photoshop Timelapses`.
- **Timelapse: Open Recordings Folder**

## What continues, and what doesn't

- Closing and reopening the file, Photoshop or the PC continues the same recording. Every frame is
  flushed to disk as it is captured, so a crash loses at most the frame being written.
- Renaming or moving a file is detected when the canvas or the file's internal ID still matches.
- After **Save As**, the recording follows the new file. The old file starts a new one if edited again.
- An edit made in the last ~2 seconds before closing is picked up the next time the file is opened.

## Settings

`%LOCALAPPDATA%\CanvasTimelapse\settings.json`, read when Photoshop starts:

| Setting | Default | |
|---|---|---|
| `intervalMs` | 2000 | At most one frame per this long, and only if the canvas changed |
| `maxDimension` | 1600 | Longest side of a frame in pixels |
| `maxFrames` | 7200 | At this many frames, every other one is dropped and the interval doubles |
| `fps` | 30 | Exported video speed (7200 frames = 4 minutes) |
| `outputDir` | `Videos\Photoshop Timelapses` | |

Recordings are never deleted automatically. Each is a folder in `%LOCALAPPDATA%\CanvasTimelapse\recordings`;
delete it (with the document closed and Photoshop restarted afterwards) to free the space. A recording whose
document no longer exists can still be exported:

    TimelapseEncoder.exe "<recording folder>\frames.tlr" out.mp4

(found in Photoshop's `Plug-ins\Generator\canvas-timelapse`).

## How it works

It is a [Generator](https://github.com/adobe-photoshop/generator-core) plugin, because UXP plugins don't run in
Photoshop 2020. Photoshop's change events trigger a capture; Photoshop itself flattens, shrinks and JPEG-encodes
the image; identical frames are discarded. `TimelapseEncoder` creates H.264 with Windows Media Foundation.

`test/run.sh` (from WSL) tests it with Adobe's real Generator host against a simulated Photoshop.
