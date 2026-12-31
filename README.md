<img src="public/icons/icon-128.png" alt="CropPiP logo" width="84" height="84" align="right" />

# CropPiP

Chromium Manifest V3 extension for popping out a cropped region of an HTML5 video into a Picture-in-Picture window.

![Manifest V3](https://img.shields.io/badge/manifest-v3-blue)
![Version](https://img.shields.io/badge/version-1.0.0-informational)
![License](https://img.shields.io/badge/license-MIT-green)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7.2-3178C6)

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Getting Started](#getting-started)
- [Usage](#usage)
- [Permissions](#permissions)
- [Project Structure](#project-structure)
- [Testing](#testing)
- [Packaging and Deployment](#packaging-and-deployment)
- [Contributing and License](#contributing-and-license)

## Overview

Standard browser Picture-in-Picture displays the entire `<video>` frame. CropPiP lets you select a sub-region of a video on the page and open only that region in an always-on-top Picture-in-Picture window.

Common use cases include isolating one speaker in a split-screen podcast or livestream, keeping a compact view of a live scoreboard, minimap, or chart while working in other windows, and reframing widescreen `16:9` or ultrawide `21:9` streams into `1:1` or `9:16` floating windows.

It runs as an unpacked Chromium extension with no backend, no build-time environment variables, and no runtime npm dependencies. Crop coordinates, preferences, and named crop presets are stored locally via `chrome.storage.local`.

## Key Features

- **Interactive crop overlay (`src/content/cropOverlay.ts`)**: Renders inside a Shadow DOM host using `popover="manual"` (with fixed `z-index: 2147483647` fallback). Supports drawing a new box on the video, moving it, resizing from 8 handles (`nw`, `n`, `ne`, `e`, `se`, `s`, `sw`, `w`), rule-of-thirds guides, live cropped pixel dimensions, aspect-ratio lock, and keyboard nudging.
- **8 built-in framing presets (`src/shared/cropMath.ts`)**: `full`, `center-zoom-50` (`Mid 50%`), `center-square` (`1:1`), `center-vertical` (`9:16`), `center-4-3` (`4:3`), `left-half` (`Left ½`), `right-half` (`Right ½`), and `ultrawide-16-9` (`21:9→16:9`).
- **Two Picture-in-Picture modes**:
  - **OS PiP (`native`, default, `src/content/canvasFallbackPip.ts`)**: Draws the cropped region onto an offscreen canvas (`maxOut = 1280` px) streamed at 60 fps (`canvas.captureStream(60)`) into a hidden proxy `<video>` opened with native `requestPictureInPicture()`. Syncs play/pause and `MediaSession` controls (`play`, `pause`, `seekbackward`, `seekforward`, `seekto`, `setPositionState`), pauses the draw loop when the video is paused, and supports live crop updates via `UPDATE_ACTIVE_CROP`. If pixel reads are blocked by DRM or CORS (`mediaKeys != null` or tainted canvas), it falls back to Document PiP (when supported in the top frame) or standard native PiP with a toast message.
  - **Toolbar PiP (`document`, `src/content/documentPip.ts`)**: Uses the Document Picture-in-Picture API (`window.documentPictureInPicture.requestWindow`, top frame only) to reparent the live `<video>` into a floating window with CSS cropping. Includes play/pause, seek bar, `-10s`/`+10s`, mute/volume, playback speed cycling (`0.5×`, `0.75×`, `1×`, `1.25×`, `1.5×`, `2×`), drag-to-pan, scroll-to-zoom, horizontal flip, 90° rotation, window auto-fit, presets/saved-slots drawer, and an in-PiP re-crop editor. Falls back to `launchCanvasOrNativePiP` if unsupported or if opening fails.
- **Caption bridging (`src/content/captionsBridge.ts`)**: In Toolbar PiP mode, mirrors native `<track>` (`subtitles` / `captions`) cues and host DOM caption containers (`.ytp-caption-segment`, `.ytp-caption-window-container`, `.player-timedtext`, `[data-a-target="player-captions"]`, `.player-captions-container`, `.vjs-text-track-display`) into the floating window.
- **Multi-frame and Shadow DOM discovery (`src/content/videoFinder.ts`, `src/shared/tabScanner.ts`)**: Collects `<video>` elements across the document, open shadow roots, active Document PiP windows, and non-restricted iframes. Skips internal URL schemes (`about:`, `chrome://`, `chrome-extension://`, `chrome-error://`, `devtools://`, `javascript:`) and `challenges.cloudflare.com`. Dynamically injects `content.js` with `chrome.scripting.executeScript` if a tab was open before extension install or reload. Scores candidates using playback state, active PiP status, unmuted audio, visibility/opacity (penalizing dimmed or `pointer-events: none` ambient overlays), rendered area, viewport visibility, duration, and resolution.
- **Per-site persistence (`src/shared/storage.ts`)**: Stores the last crop per hostname (controlled by the `Remember crop per site` toggle, enabled by default), preferred PiP mode (`native` or `document`), and up to `8` named crop slots per hostname (names trimmed to 28 characters) in `chrome.storage.local`.
- **Tab placeholder and restore (`src/content/pipPlaceholder.ts`)**: Inserts a placeholder with a `Return Video to Tab` button where the popped-out video lived, hides matching sibling ambient-glow `<video>` elements, and restores the original DOM position, inline styles, `controls`, and `playbackRate` when closed or on `beforeunload`.
- **Three entry points (`public/manifest.json`, `src/background/index.ts`)**: Toolbar popup (`popup.html`), keyboard shortcut `Alt+P` (`toggle-crop-overlay`), and context menu item `Crop & Pop Out Video (CropPiP)`.

## Architecture

```mermaid
flowchart LR
  Entry["Popup / Alt+P / Context Menu"] --> Scanner["tabScanner.ts\n(top frame 1500ms, subframes 700ms)"]
  Scanner --> Content["content.js (IIFE)\nall_frames: true"]
  Content --> Overlay["cropOverlay.ts\n(Shadow DOM + popover)"]
  Overlay --> Mode{"PiP mode\n(croppip_pip_mode_v1)"}
  Mode -- "native (default)" --> Canvas["canvasFallbackPip.ts\nCanvas captureStream -> OS PiP"]
  Mode -- "document (top frame)" --> DocPiP["documentPip.ts\nDocument PiP + captionsBridge.ts"]
  Canvas -- "DRM / CORS blocked" --> DocPiP
  DocPiP -- "unavailable / error" --> Canvas
  Canvas --> Native["video.requestPictureInPicture()"]
  Content <--> Storage["chrome.storage.local\n(croppip_settings_v1)"]
```

## Tech Stack

Declared in `package.json` and `public/manifest.json` (no runtime `dependencies`):

| Tool | Version in `package.json` | Purpose |
| --- | --- | --- |
| TypeScript | `^5.7.2` | Type checking (`strict: true`, target `ES2022`) |
| Vite | `^6.0.3` | Bundler (`vite.config.ts` for popup/background ES modules, `vite.content.config.ts` for IIFE `content.js`) |
| `@types/chrome` | `^0.0.290` | Chrome Extension Manifest V3 type definitions |
| Vitest | `^2.1.8` | Unit test runner |
| jsdom | `^25.0.1` | DOM environment for Vitest tests |

The UI uses plain HTML, CSS, and DOM APIs without a frontend framework.

## Getting Started

### Prerequisites

- Node.js and npm (`package.json` does not define an `engines` field; verified locally with Node `v24.19.0` and npm `11.17.0`).
- A Chromium-based browser that supports Manifest V3 (and the Document Picture-in-Picture API if you use **Toolbar** mode).

### Installation

```bash
git clone https://github.com/nisargpatel1906/croppip.git
cd croppip
npm install
```

### Environment Variables

The extension source code (`src/`) does not read any environment variables or require API keys.

### Building and Running Locally

Build the extension into `dist/`:

```bash
npm run build
```

This runs:

```bash
tsc --noEmit && vite build && vite build --config vite.content.config.ts
```

Note on watch mode: `npm run dev` runs `vite build --watch`, which only rebuilds `popup.html`, `popup.js`, `background.js`, and assets from `vite.config.ts`. It does not watch or rebuild `dist/content.js`. After editing files under `src/content/`, run `npm run build` (or run `npx vite build --config vite.content.config.ts --watch` in a second terminal).

To load the extension in Chrome (or another Chromium browser):

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the `dist/` directory in this repository.
5. Open a page with an HTML5 `<video>`, start playback if needed, and launch CropPiP.

After rebuilding, click the reload icon on the CropPiP card in `chrome://extensions` and reload the target tab.

## Usage

### Launching a Crop

There are three ways to open the crop selector on the active tab:

1. **Toolbar popup**: Click the CropPiP icon, select a stream from the **Stream** dropdown if multiple videos are found, choose a framing preset or saved slot, or click **Select Crop Area on Video**.
2. **Keyboard shortcut**: Press `Alt+P` (defined under `commands.toggle-crop-overlay` in `public/manifest.json`; customizable at `chrome://extensions/shortcuts`).
3. **Context menu**: Right-click a video or page and choose **Crop & Pop Out Video (CropPiP)**.

When **OS PiP** is already active, choosing a preset or saved slot in the popup updates the active crop live via `UPDATE_ACTIVE_CROP` without closing the PiP window.

In the popup footer:

- **Remember crop per site**: Toggles saving the last committed crop per hostname (`Reset` clears the saved crop for the current host).
- **PiP Style**: Switches between `OS PiP` (`native`) and `Toolbar` (`document`).

### Crop Overlay Shortcuts

| Input | Action |
| --- | --- |
| Drag on video | Draw a new crop rectangle |
| Drag inside box | Move crop region |
| Drag corner / edge handle | Resize crop region |
| Hold `Shift` while resizing | Lock aspect ratio |
| `L` | Toggle aspect-ratio lock |
| `Arrow` keys | Move crop by `0.02` (normalized) |
| `Alt` + `Arrow` keys | Fine move by `0.004` (normalized) |
| `Shift` + `Arrow` keys | Resize crop edge (`e` / `s`) |
| `Enter` | Commit crop and open Picture-in-Picture |
| `Escape` | Cancel and close overlay |

Inside the overlay toolbar, **+ Save** stores the current crop as a named slot for the current hostname (up to `8` slots per host, names truncated to `28` characters).

### Toolbar (Document) PiP Controls and Shortcuts

| Input | Action |
| --- | --- |
| Click stage / `Space` / `K` | Play / Pause |
| Drag stage | Pan crop region (when zoomed/cropped) |
| Scroll wheel on stage | Zoom in/out around cursor |
| `ArrowLeft` / `ArrowRight` | Seek `-5s` / `+5s` |
| `Shift` + `Arrow` keys | Pan crop by `24` px |
| `+` / `=` and `-` / `_` | Zoom in (`1.25×`) and out (`1 / 1.25×`) |
| `M` | Mute / Unmute |
| `0` | Reset to full crop, clear flip and rotation |
| `C` | Toggle captions |
| `F` | Fit PiP window to cropped aspect ratio (max `480` px, min `220` px) |
| `Re-crop` button | Open in-PiP crop editor (`Enter` applies, `Escape` cancels) |
| `⋯` button | Open drawer with `-10s`, `+10s`, `CC`, playback speed, `Flip`, `Rotate`, `Fit Window`, and `Tab Crop` |
| `Back` button | Close PiP window and return the `<video>` element to the page |

### Storage Keys

Data is stored locally in `chrome.storage.local`:

- `croppip_settings_v1`: `{ rememberPerSite, cropsByHost, savedPresetsByHost }`
- `croppip_pip_mode_v1`: `'native' | 'document'`

## Permissions

Declared in `public/manifest.json`:

| Permission | Reason |
| --- | --- |
| `storage` | Persist per-site crops, named crop slots, `rememberPerSite`, and PiP mode in `chrome.storage.local`. |
| `activeTab` | Query and message the active tab from the popup and keyboard command. |
| `scripting` | Inject `content.js` on demand into frames opened before extension install/reload. |
| `webNavigation` | Enumerate iframes via `chrome.webNavigation.getAllFrames` to scan embedded players. |
| `contextMenus` | Register the `Crop & Pop Out Video (CropPiP)` right-click menu item. |
| `<all_urls>` (host permission) | Run the content script and scan video elements across streaming sites and embedded frames. |

## Project Structure

- `public/`: Extension `manifest.json` and PNG icons (`16`, `32`, `48`, `128` px), copied into `dist/`.
- `src/background/`: Service worker registering the context menu, `Alt+P` shortcut handler, and frame scanning dispatch.
- `src/content/`: Injected content script bundle (video finder, crop overlay, OS/Canvas PiP, Document PiP, captions bridge, placeholder).
- `src/popup/`: Toolbar popup UI (`popup.html`, `popup.css`, `popup.ts`).
- `src/shared/`: Shared types, normalized crop math, `chrome.storage.local` helpers, and multi-frame tab scanner.

## Testing

The local Vitest test suite (`tests/*.test.ts`, `vitest.config.ts`) and Playwright E2E script (`tests/e2e.mjs`) are intentionally excluded from git via `.gitignore` so the repository stays focused on the extension source and build configuration. Before publishing or submitting changes, verify typechecking and the production bundle:

```bash
npm run build
```

## Packaging and Deployment

CropPiP is distributed via source builds and GitHub Releases (`dist/` is excluded from git via `.gitignore`):

1. Run `npm run build` to produce a clean `dist/` bundle (`manifest.json`, `popup.html`, `popup.js`, `background.js`, `content.js`, `chunks/`, `assets/`, and `icons/`).
2. Zip the contents of `dist/` (not the outer folder itself) to upload to the **Chrome Web Store Developer Dashboard**, **Microsoft Edge Add-ons**, or a **GitHub Release** (`https://github.com/nisargpatel1906/croppip/releases`).

## Contributing and License

Contributions are welcome:

1. Fork the repository and create a feature branch (`git checkout -b feat/my-change`).
2. Keep changes dependency-free at runtime, maintain strict TypeScript (`npm run build`), and avoid `innerHTML` in content scripts/Document PiP so Trusted Types pages (such as YouTube) remain supported.
3. Open a pull request describing the change and tested browsers/sites.

Licensed under the [MIT License](./LICENSE).
