import {
  clampCropRect,
  computePiPWindowSize,
  computeVideoTransform,
  FULL_CROP,
  getCropPixelAspect,
  isFullCrop,
  makePresetCrop,
  MIN_CROP_SIZE,
  panCropRect,
  pixelAspectToNormAspect,
  resizeCropRect,
  type ResizeHandle,
  zoomCropRect,
} from '../shared/cropMath';
import { getSavedPresetsForHost } from '../shared/storage';
import type {
  CropPresetId,
  CropRect,
  NamedCropPreset,
  StageViewTransforms,
} from '../shared/types';
import { createCaptionsController } from './captionsBridge';
import { mountPiPPlaceholder } from './pipPlaceholder';

interface DocumentPictureInPictureAPI {
  requestWindow: (options?: {
    width?: number;
    height?: number;
    disallowReturnToOpener?: boolean;
  }) => Promise<Window>;
  window?: Window | null;
}

declare global {
  interface Window {
    documentPictureInPicture?: DocumentPictureInPictureAPI;
  }
}

export interface DocumentPiPOptions {
  hostname?: string;
  onCropChange?: (crop: CropRect) => void;
  onRequestRecrop?: (video: HTMLVideoElement, crop: CropRect) => void;
  onClose?: () => void;
}

interface ActivePiPSession {
  video: HTMLVideoElement;
  getCrop: () => CropRect;
  close: () => void;
}

let activeSession: ActivePiPSession | null = null;
let launchGeneration = 0;

const SPEED_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;

const LIVE_PRESETS: Array<[CropPresetId, string]> = [
  ['full', 'Full'],
  ['center-zoom-50', 'Mid 50%'],
  ['center-square', '1:1'],
  ['center-vertical', '9:16'],
  ['center-4-3', '4:3'],
  ['left-half', 'Left ½'],
  ['right-half', 'Right ½'],
  ['ultrawide-16-9', '21:9→16:9'],
];

export function isDocumentPiPSupported(): boolean {
  return (
    window === window.top &&
    typeof window.documentPictureInPicture?.requestWindow === 'function'
  );
}

export function getActiveDocumentPiPState(): {
  video: HTMLVideoElement;
  crop: CropRect;
} | null {
  if (!activeSession) return null;
  return {
    video: activeSession.video,
    crop: activeSession.getCrop(),
  };
}

export function closeActiveDocumentPiP(): void {
  launchGeneration++;
  if (activeSession) {
    activeSession.close();
    activeSession = null;
  }
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

const PIP_STYLES = `
  *, *::before, *::after {
    box-sizing: border-box;
    user-select: none;
  }
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: #000000;
    color: rgba(255, 255, 255, 0.94);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .pip-root {
    position: relative;
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: #000000;
  }
  .pip-stage {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    cursor: grab;
  }
  .pip-stage.is-panning {
    cursor: grabbing;
  }
  .pip-stage.is-full {
    cursor: pointer;
  }
  video[data-croppip-active="true"] {
    position: absolute !important;
    margin: 0 !important;
    padding: 0 !important;
    min-width: 0 !important;
    min-height: 0 !important;
    max-width: none !important;
    max-height: none !important;
    object-fit: fill !important;
    pointer-events: none !important;
    background: transparent !important;
  }
  .pip-toast {
    position: absolute;
    top: 12px;
    left: 50%;
    transform: translateX(-50%) translateY(-4px);
    background: rgba(24, 24, 26, 0.8);
    backdrop-filter: blur(28px) saturate(180%);
    -webkit-backdrop-filter: blur(28px) saturate(180%);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 10px 26px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    border-radius: 9999px;
    padding: 5px 12px;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: -0.01em;
    color: rgba(255, 255, 255, 0.94);
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.16s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
    z-index: 30;
  }
  .pip-toast.visible {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
  .pip-captions {
    position: absolute;
    left: 12px;
    right: 12px;
    bottom: 16px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    pointer-events: none;
    z-index: 12;
    transition: bottom 0.2s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .pip-root.show-controls .pip-captions,
  .pip-root.is-paused .pip-captions {
    bottom: 84px;
  }
  .pip-root.show-presets .pip-captions,
  .pip-root.show-tools .pip-captions {
    bottom: 146px;
  }
  .pip-caption-line {
    max-width: 94%;
    padding: 4px 11px;
    border-radius: 10px;
    background: rgba(20, 20, 22, 0.76);
    backdrop-filter: blur(20px) saturate(160%);
    -webkit-backdrop-filter: blur(20px) saturate(160%);
    border: 1px solid rgba(255, 255, 255, 0.12);
    color: #ffffff;
    font-size: 12.5px;
    font-weight: 500;
    line-height: 1.35;
    text-align: center;
    text-shadow: 0 1px 2px rgba(0, 0, 0, 0.65);
  }
  .pip-popover {
    position: absolute;
    right: 10px;
    bottom: 84px;
    width: fit-content;
    max-width: calc(100% - 20px);
    padding: 8px 10px;
    border-radius: 15px;
    background: rgba(24, 24, 26, 0.84);
    backdrop-filter: blur(32px) saturate(180%);
    -webkit-backdrop-filter: blur(32px) saturate(180%);
    border: 1px solid rgba(255, 255, 255, 0.15);
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.52), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    display: flex;
    flex-direction: column;
    gap: 6px;
    opacity: 0;
    pointer-events: none;
    transform: translateY(6px);
    transition: opacity 0.16s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
    z-index: 20;
  }
  .pip-popover-title {
    font-size: 10px;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: rgba(235, 235, 245, 0.52);
    padding: 0 2px;
  }
  .pip-popover-grid {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }
  .pip-root.show-presets .pip-presets-drawer,
  .pip-root.show-tools .pip-tools-drawer {
    opacity: 1;
    pointer-events: auto;
    transform: translateY(0);
  }
  .pip-controls {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 10px;
    padding: 7px 10px;
    border-radius: 16px;
    background: rgba(24, 24, 26, 0.78);
    backdrop-filter: blur(32px) saturate(180%);
    -webkit-backdrop-filter: blur(32px) saturate(180%);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    display: flex;
    flex-direction: column;
    gap: 6px;
    opacity: 0;
    pointer-events: none;
    transform: translateY(6px);
    transition: opacity 0.16s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
    z-index: 22;
  }
  .pip-root.show-controls .pip-controls,
  .pip-root:hover .pip-controls,
  .pip-root:focus-within .pip-controls,
  .pip-root.is-paused .pip-controls,
  .pip-root.show-presets .pip-controls,
  .pip-root.show-tools .pip-controls {
    opacity: 1;
    pointer-events: auto;
    transform: translateY(0);
  }
  .pip-progress-row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .pip-seek {
    flex: 1;
    height: 3px;
    accent-color: #ffffff;
    cursor: pointer;
    margin: 0;
  }
  .pip-time {
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    color: rgba(235, 235, 245, 0.72);
    white-space: nowrap;
  }
  .pip-btn-row {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: nowrap;
    overflow-x: auto;
    scrollbar-width: none;
  }
  .pip-btn-row::-webkit-scrollbar {
    display: none;
  }
  .pip-btn {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.1);
    background: rgba(255, 255, 255, 0.08);
    color: rgba(255, 255, 255, 0.9);
    border-radius: 9px;
    height: 26px;
    padding: 0 8px;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    flex-shrink: 0;
    transition: background 0.14s ease, border-color 0.14s ease, transform 0.12s ease;
    white-space: nowrap;
  }
  .pip-btn svg {
    width: 13px;
    height: 13px;
    display: block;
    pointer-events: none;
  }
  .pip-btn:hover {
    background: rgba(255, 255, 255, 0.16);
    border-color: rgba(255, 255, 255, 0.22);
    color: #ffffff;
  }
  .pip-btn:active {
    transform: scale(0.95);
  }
  .pip-btn.active {
    background: rgba(10, 132, 255, 0.3);
    border-color: rgba(10, 132, 255, 0.72);
    color: #ffffff;
  }
  .pip-btn.primary {
    background: #0a84ff;
    border-color: rgba(255, 255, 255, 0.18);
    color: #ffffff;
    font-weight: 600;
  }
  .pip-btn.primary:hover {
    background: #2190ff;
  }
  .pip-btn.slot {
    background: rgba(255, 255, 255, 0.12);
    border-color: rgba(255, 255, 255, 0.2);
    color: #ffffff;
  }
  .pip-volume {
    width: 42px;
    height: 3px;
    accent-color: #ffffff;
    cursor: pointer;
    flex-shrink: 0;
  }
  .pip-spacer {
    flex: 1;
    min-width: 2px;
  }
  .pip-zoom-badge {
    font-size: 10.5px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    color: rgba(235, 235, 245, 0.75);
    min-width: 28px;
    text-align: center;
    flex-shrink: 0;
  }

  /* Live In-PiP Re-Crop Editor */
  .pip-edit-stage {
    position: absolute;
    display: none;
    overflow: visible;
    cursor: crosshair;
    z-index: 24;
  }
  .pip-root.is-editing-crop .pip-edit-stage {
    display: block;
  }
  .pip-divider {
    width: 1px;
    height: 16px;
    background: rgba(255, 255, 255, 0.14);
    margin: 0 2px;
    flex-shrink: 0;
  }
  .pip-root.is-editing-crop .pip-controls,
  .pip-root.is-editing-crop .pip-presets-drawer,
  .pip-root.is-editing-crop .pip-tools-drawer,
  .pip-root.is-editing-crop .pip-captions {
    opacity: 0 !important;
    pointer-events: none !important;
  }
  .pip-edit-box {
    position: absolute;
    border: 1px solid rgba(255, 255, 255, 0.92);
    box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.62);
    cursor: move;
    touch-action: none;
  }
  .pip-edit-handle {
    position: absolute;
    background: transparent;
  }
  .pip-edit-handle[data-handle="nw"],
  .pip-edit-handle[data-handle="ne"],
  .pip-edit-handle[data-handle="se"],
  .pip-edit-handle[data-handle="sw"] {
    width: 18px;
    height: 18px;
  }
  .pip-edit-handle[data-handle="nw"]::after,
  .pip-edit-handle[data-handle="ne"]::after,
  .pip-edit-handle[data-handle="se"]::after,
  .pip-edit-handle[data-handle="sw"]::after {
    content: '';
    position: absolute;
    width: 11px;
    height: 11px;
    border-color: #ffffff;
    border-style: solid;
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.7));
  }
  .pip-edit-handle[data-handle="nw"] { top: -3px; left: -3px; cursor: nwse-resize; }
  .pip-edit-handle[data-handle="nw"]::after { top: 2px; left: 2px; border-width: 2.5px 0 0 2.5px; border-top-left-radius: 2px; }
  .pip-edit-handle[data-handle="ne"] { top: -3px; right: -3px; cursor: nesw-resize; }
  .pip-edit-handle[data-handle="ne"]::after { top: 2px; right: 2px; border-width: 2.5px 2.5px 0 0; border-top-right-radius: 2px; }
  .pip-edit-handle[data-handle="se"] { bottom: -3px; right: -3px; cursor: nwse-resize; }
  .pip-edit-handle[data-handle="se"]::after { bottom: 2px; right: 2px; border-width: 0 2.5px 2.5px 0; border-bottom-right-radius: 2px; }
  .pip-edit-handle[data-handle="sw"] { bottom: -3px; left: -3px; cursor: nesw-resize; }
  .pip-edit-handle[data-handle="sw"]::after { bottom: 2px; left: 2px; border-width: 0 0 2.5px 2.5px; border-bottom-left-radius: 2px; }
  .pip-edit-handle[data-handle="n"],
  .pip-edit-handle[data-handle="s"] {
    width: 22px;
    height: 12px;
    left: 50%;
    transform: translateX(-50%);
    cursor: ns-resize;
  }
  .pip-edit-handle[data-handle="n"]::after,
  .pip-edit-handle[data-handle="s"]::after {
    content: '';
    position: absolute;
    left: 3px;
    right: 3px;
    height: 2.5px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.94);
  }
  .pip-edit-handle[data-handle="n"] { top: -6px; }
  .pip-edit-handle[data-handle="n"]::after { top: 4px; }
  .pip-edit-handle[data-handle="s"] { bottom: -6px; }
  .pip-edit-handle[data-handle="s"]::after { bottom: 4px; }
  .pip-edit-handle[data-handle="e"],
  .pip-edit-handle[data-handle="w"] {
    width: 12px;
    height: 22px;
    top: 50%;
    transform: translateY(-50%);
    cursor: ew-resize;
  }
  .pip-edit-handle[data-handle="e"]::after,
  .pip-edit-handle[data-handle="w"]::after {
    content: '';
    position: absolute;
    top: 3px;
    bottom: 3px;
    width: 2.5px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.94);
  }
  .pip-edit-handle[data-handle="e"] { right: -6px; }
  .pip-edit-handle[data-handle="e"]::after { right: 4px; }
  .pip-edit-handle[data-handle="w"] { left: -6px; }
  .pip-edit-handle[data-handle="w"]::after { left: 4px; }

  .pip-edit-bar {
    position: absolute;
    left: 50%;
    transform: translateX(-50%);
    bottom: 10px;
    width: fit-content;
    max-width: calc(100% - 20px);
    padding: 6px 8px;
    border-radius: 15px;
    background: rgba(24, 24, 26, 0.84);
    backdrop-filter: blur(32px) saturate(180%);
    -webkit-backdrop-filter: blur(32px) saturate(180%);
    border: 1px solid rgba(255, 255, 255, 0.16);
    box-shadow: 0 16px 36px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    display: none;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    scrollbar-width: none;
    z-index: 28;
  }
  .pip-edit-bar::-webkit-scrollbar {
    display: none;
  }
  .pip-root.is-editing-crop .pip-edit-bar {
    display: flex;
  }
  @media (max-width: 440px) {
    .pip-hide-vol {
      display: none !important;
    }
  }
  @media (max-width: 360px) {
    .pip-hide-narrow {
      display: none !important;
    }
    .pip-popover {
      left: 10px;
      right: 10px;
      width: auto;
    }
  }
`;

export async function openDocumentPiP(
  video: HTMLVideoElement,
  initialCrop: CropRect,
  options: DocumentPiPOptions = {},
): Promise<void> {
  if (!isDocumentPiPSupported() || !window.documentPictureInPicture) {
    throw new Error('Document Picture-in-Picture is not supported in this context.');
  }

  closeActiveDocumentPiP();
  const sessionGen = ++launchGeneration;

  let currentCrop = clampCropRect(initialCrop);
  const viewTransforms: StageViewTransforms = { flipX: false, rotateDeg: 0 };
  const videoWidth =
    video.videoWidth || Math.max(1, Math.round(video.getBoundingClientRect().width));
  const videoHeight =
    video.videoHeight || Math.max(1, Math.round(video.getBoundingClientRect().height));
  const winSize = computePiPWindowSize(currentCrop, videoWidth, videoHeight, 480, 220);

  const pipWindow = await window.documentPictureInPicture.requestWindow({
    width: winSize.width,
    height: winSize.height,
  });

  if (sessionGen !== launchGeneration) {
    if (!pipWindow.closed) {
      pipWindow.close();
    }
    return;
  }

  const pipDoc = pipWindow.document;

  // Snapshot original DOM placement, inline styles, controls, and playbackRate before reparenting
  const originalParent = video.parentNode;
  const originalNextSibling = video.nextSibling;
  const originalCssText = video.style.cssText;
  const originalControls = video.controls;
  const originalPlaybackRate = video.playbackRate;
  const wasPlaying = !video.paused && !video.ended;

  let placeholderHandle: ReturnType<typeof mountPiPPlaceholder> | null = null;
  placeholderHandle = mountPiPPlaceholder(video, {
    onReturnToTab: () => restore(false),
  });
  const placeholder = placeholderHandle.element;

  // Build PiP document styles & UI
  const styleEl = pipDoc.createElement('style');
  styleEl.textContent = PIP_STYLES;
  pipDoc.head.appendChild(styleEl);
  const dynamicStyleEl = pipDoc.createElement('style');
  dynamicStyleEl.id = 'croppip-dynamic-style';
  pipDoc.head.appendChild(dynamicStyleEl);
  pipDoc.title = 'CropPiP';

  const root = pipDoc.createElement('div');
  root.className = 'pip-root';
  if (video.paused) root.classList.add('is-paused');

  const stage = pipDoc.createElement('div');
  stage.className = 'pip-stage';

  const toast = pipDoc.createElement('div');
  toast.className = 'pip-toast';

  const captionsBox = pipDoc.createElement('div');
  captionsBox.className = 'pip-captions';

  const presetsDrawer = pipDoc.createElement('div');
  presetsDrawer.className = 'pip-popover pip-presets-drawer';

  const toolsDrawer = pipDoc.createElement('div');
  toolsDrawer.className = 'pip-popover pip-tools-drawer';

  const controls = pipDoc.createElement('div');
  controls.className = 'pip-controls';

  const setSvgIcon = (
    el: HTMLElement,
    paths: Array<{ tag: 'path' | 'polygon' | 'rect' | 'line'; attrs: Record<string, string> }>,
    fill = 'none',
  ) => {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = pipDoc.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', fill);
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.6');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    for (const p of paths) {
      const node = pipDoc.createElementNS(NS, p.tag);
      for (const [k, v] of Object.entries(p.attrs)) {
        node.setAttribute(k, v);
      }
      svg.appendChild(node);
    }
    el.replaceChildren(svg);
  };

  const makePipButton = (
    action: string,
    label: string,
    title: string,
    extraClass = '',
  ): HTMLButtonElement => {
    const btn = pipDoc.createElement('button');
    btn.type = 'button';
    btn.className = extraClass ? `pip-btn ${extraClass}` : 'pip-btn';
    btn.dataset.action = action;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.textContent = label;
    return btn;
  };

  const progressRow = pipDoc.createElement('div');
  progressRow.className = 'pip-progress-row';

  const seekInput = pipDoc.createElement('input');
  seekInput.className = 'pip-seek';
  seekInput.type = 'range';
  seekInput.min = '0';
  seekInput.max = '1000';
  seekInput.value = '0';
  seekInput.setAttribute('aria-label', 'Seek video');

  const timeLabel = pipDoc.createElement('span');
  timeLabel.className = 'pip-time';
  timeLabel.textContent = '0:00 / 0:00';
  progressRow.append(seekInput, timeLabel);

  const btnRow = pipDoc.createElement('div');
  btnRow.className = 'pip-btn-row';

  const playBtn = makePipButton('play', '', 'Play / Pause (Space)');
  const muteBtn = makePipButton('mute', '', 'Mute / Unmute (M)');

  const volInput = pipDoc.createElement('input');
  volInput.className = 'pip-volume pip-hide-vol';
  volInput.type = 'range';
  volInput.min = '0';
  volInput.max = '1';
  volInput.step = '0.05';
  volInput.setAttribute('aria-label', 'Volume');

  const spacer = pipDoc.createElement('span');
  spacer.className = 'pip-spacer';

  const zoomOutBtn = makePipButton('zoom-out', '−', 'Zoom out (-)');
  const zoomBadge = pipDoc.createElement('span');
  zoomBadge.className = 'pip-zoom-badge';
  zoomBadge.textContent = '1.0×';
  const zoomInBtn = makePipButton('zoom-in', '+', 'Zoom in (+)');
  const presetsBtn = makePipButton('presets', 'Presets', 'Switch crop presets & site slots');
  const editCropBtn = makePipButton('edit-crop', 'Re-crop', 'Re-crop live inside PiP window', 'primary');
  const moreBtn = makePipButton('more', '⋯', 'Playback, captions & transform tools');
  const closeBtn = makePipButton('close', 'Back', 'Return video to tab');

  btnRow.append(
    playBtn,
    muteBtn,
    volInput,
    spacer,
    zoomOutBtn,
    zoomBadge,
    zoomInBtn,
    presetsBtn,
    editCropBtn,
    moreBtn,
    closeBtn,
  );
  controls.append(progressRow, btnRow);

  // Secondary tools drawer (keeps main dock minimal and prevents button crowding)
  const toolsTitle = pipDoc.createElement('div');
  toolsTitle.className = 'pip-popover-title';
  toolsTitle.textContent = 'Playback & Frame';
  const toolsGrid = pipDoc.createElement('div');
  toolsGrid.className = 'pip-popover-grid';

  const back10Btn = makePipButton('back10', '-10s', 'Back 10s');
  const fwd10Btn = makePipButton('fwd10', '+10s', 'Forward 10s');
  const ccBtn = makePipButton('cc', 'CC', 'Toggle captions / subtitles (C)');
  const speedBtn = makePipButton('speed', '1×', 'Cycle playback speed');
  const flipBtn = makePipButton('flip', 'Flip', 'Flip horizontally');
  const rotateBtn = makePipButton('rotate', 'Rotate', 'Rotate 90°');
  const recropBtn = makePipButton('recrop', 'Tab Crop', 'Re-select crop on main tab');
  const fitBtn = makePipButton('fit', 'Fit Window', 'Fit window to cropped shape (F)');

  toolsGrid.append(
    back10Btn,
    fwd10Btn,
    ccBtn,
    speedBtn,
    flipBtn,
    rotateBtn,
    fitBtn,
    recropBtn,
  );
  toolsDrawer.append(toolsTitle, toolsGrid);

  // Live In-PiP Re-Crop Editor DOM
  const editStage = pipDoc.createElement('div');
  editStage.className = 'pip-edit-stage';
  const editBox = pipDoc.createElement('div');
  editBox.className = 'pip-edit-box';
  const editHandleNames: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  for (const h of editHandleNames) {
    const handle = pipDoc.createElement('div');
    handle.className = 'pip-edit-handle';
    handle.dataset.handle = h;
    editBox.appendChild(handle);
  }
  editStage.appendChild(editBox);

  const editBar = pipDoc.createElement('div');
  editBar.className = 'pip-edit-bar';
  for (const [presetId, label] of [
    ['full', 'Full'],
    ['center-zoom-50', '50%'],
    ['center-square', '1:1'],
    ['center-vertical', '9:16'],
    ['left-half', 'L ½'],
    ['right-half', 'R ½'],
  ] as Array<[CropPresetId, string]>) {
    const b = makePipButton('edit-preset', label, `Select ${label}`);
    b.dataset.editPreset = presetId;
    editBar.appendChild(b);
  }
  const editDivider = pipDoc.createElement('span');
  editDivider.className = 'pip-divider';
  const editCancelBtn = makePipButton('edit-cancel', 'Cancel', 'Cancel re-crop (Esc)');
  const editApplyBtn = makePipButton('edit-apply', 'Apply', 'Apply new crop (Enter)', 'primary');
  editBar.append(editDivider, editCancelBtn, editApplyBtn);

  root.append(stage, toast, captionsBox, presetsDrawer, toolsDrawer, controls, editStage, editBar);
  pipDoc.body.appendChild(root);

  // Move live video element into PiP stage
  video.setAttribute('data-croppip-active', 'true');
  video.controls = false;
  video.style.cssText = '';
  stage.appendChild(video);

  let userPausedInPiP = false;
  let resumeGuardTimer1: number | undefined;
  let resumeGuardTimer2: number | undefined;
  let knownVideoW = videoWidth;
  let knownVideoH = videoHeight;

  const ensurePlayingIfNotUserPaused = () => {
    if (!restored && wasPlaying && !userPausedInPiP && video.paused && !video.ended) {
      void video.play().catch(() => {});
    }
  };

  if (wasPlaying) {
    if (video.paused) {
      void video.play().catch(() => {});
    }
    queueMicrotask(ensurePlayingIfNotUserPaused);
    resumeGuardTimer1 = window.setTimeout(ensurePlayingIfNotUserPaused, 80);
    resumeGuardTimer2 = window.setTimeout(ensurePlayingIfNotUserPaused, 260);
  }

  let styleObserver: MutationObserver | null = null;
  let transformRafId = 0;
  let lastDynamicCss = '';
  let lastRenderedVideoW = 1;
  let lastRenderedVideoH = 1;
  let toastTimer: number | undefined;
  let hideControlsTimer: number | undefined;
  let restored = false;
  let externalStyleMutations = 0;
  let externalMutationWindowStart = 0;
  let isEditingInPiP = false;
  let editCrop: CropRect = { ...currentCrop };
  let cropBeforeEdit: CropRect = { ...currentCrop };

  function syncEditOverlay(): void {
    if (!isEditingInPiP || restored) return;
    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;
    const fullT = computeVideoTransform(
      FULL_CROP,
      knownVideoW,
      knownVideoH,
      stageRect.width,
      stageRect.height,
    );
    editStage.style.left = `${fullT.left.toFixed(2)}px`;
    editStage.style.top = `${fullT.top.toFixed(2)}px`;
    editStage.style.width = `${fullT.width.toFixed(2)}px`;
    editStage.style.height = `${fullT.height.toFixed(2)}px`;

    editBox.style.left = `${editCrop.x * 100}%`;
    editBox.style.top = `${editCrop.y * 100}%`;
    editBox.style.width = `${editCrop.width * 100}%`;
    editBox.style.height = `${editCrop.height * 100}%`;
  }

  function enterInPiPEdit(): void {
    if (isEditingInPiP) return;
    isEditingInPiP = true;
    cropBeforeEdit = { ...currentCrop };
    editCrop = { ...currentCrop };
    root.classList.remove('show-presets');
    presetsBtn.classList.remove('active');
    root.classList.add('is-editing-crop');
    applyTransform();
    syncEditOverlay();
  }

  function exitInPiPEdit(applyChanges: boolean): void {
    if (!isEditingInPiP) return;
    isEditingInPiP = false;
    root.classList.remove('is-editing-crop');
    if (applyChanges) {
      updateCrop(editCrop, 'Crop updated');
    } else {
      currentCrop = clampCropRect(cropBeforeEdit);
      applyTransform();
    }
    bumpControls();
  }

  function showToast(text: string): void {
    toast.textContent = text;
    toast.classList.add('visible');
    if (toastTimer) pipWindow.clearTimeout(toastTimer);
    toastTimer = pipWindow.setTimeout(() => {
      toast.classList.remove('visible');
    }, 1150);
  }

  function applyTransform(): void {
    if (restored) return;
    const stageRect = stage.getBoundingClientRect();
    if (stageRect.width <= 0 || stageRect.height <= 0) return;

    // Update dimensions atomically only when both are valid so transient 0x0 during ABR switches never warps layout
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      knownVideoW = video.videoWidth;
      knownVideoH = video.videoHeight;
    }
    const vw = knownVideoW;
    const vh = knownVideoH;
    const renderCrop = isEditingInPiP ? FULL_CROP : currentCrop;
    const renderTransforms = isEditingInPiP ? { flipX: false, rotateDeg: 0 as const } : viewTransforms;
    const t = computeVideoTransform(
      renderCrop,
      vw,
      vh,
      stageRect.width,
      stageRect.height,
      renderTransforms,
    );

    lastRenderedVideoW = t.width;
    lastRenderedVideoH = t.height;

    const cssTransform =
      t.rotateDeg === 0 && !t.flipX
        ? 'none'
        : `rotate(${t.rotateDeg}deg) scaleX(${t.flipX ? -1 : 1})`;

    const nextSig = `${t.width.toFixed(2)}|${t.height.toFixed(2)}|${t.left.toFixed(2)}|${t.top.toFixed(2)}|${t.originX.toFixed(2)}|${t.originY.toFixed(2)}|${cssTransform}`;

    const nextRule = [
      'video[data-croppip-active="true"] {',
      '  position: absolute !important;',
      `  width: ${t.width.toFixed(2)}px !important;`,
      `  height: ${t.height.toFixed(2)}px !important;`,
      `  left: ${t.left.toFixed(2)}px !important;`,
      `  top: ${t.top.toFixed(2)}px !important;`,
      '  right: auto !important;',
      '  bottom: auto !important;',
      `  transform-origin: ${t.originX.toFixed(2)}px ${t.originY.toFixed(2)}px !important;`,
      `  transform: ${cssTransform} !important;`,
      '  object-fit: fill !important;',
      '  display: block !important;',
      '  visibility: visible !important;',
      '  opacity: 1 !important;',
      '}',
    ].join('\n');

    if (nextRule !== lastDynamicCss || !video.style.left) {
      lastDynamicCss = nextRule;
      dynamicStyleEl.textContent = nextRule;

      video.style.setProperty('position', 'absolute', 'important');
      video.style.setProperty('width', `${t.width.toFixed(2)}px`, 'important');
      video.style.setProperty('height', `${t.height.toFixed(2)}px`, 'important');
      video.style.setProperty('left', `${t.left.toFixed(2)}px`, 'important');
      video.style.setProperty('top', `${t.top.toFixed(2)}px`, 'important');
      video.style.setProperty('right', 'auto', 'important');
      video.style.setProperty('bottom', 'auto', 'important');
      video.style.setProperty(
        'transform-origin',
        `${t.originX.toFixed(2)}px ${t.originY.toFixed(2)}px`,
        'important',
      );
      video.style.setProperty('transform', cssTransform, 'important');
      video.style.setProperty('object-fit', 'fill', 'important');
      video.style.setProperty('display', 'block', 'important');
      video.style.setProperty('visibility', 'visible', 'important');
      video.style.setProperty('opacity', '1', 'important');
      styleObserver?.takeRecords();
    }
    void nextSig;

    const zoomFactor = 1 / Math.max(currentCrop.width, currentCrop.height);
    zoomBadge.textContent = `${zoomFactor.toFixed(1)}×`;
    stage.classList.toggle('is-full', isFullCrop(currentCrop));
    flipBtn.classList.toggle('active', viewTransforms.flipX);
    rotateBtn.classList.toggle('active', viewTransforms.rotateDeg !== 0);
    if (isEditingInPiP) {
      syncEditOverlay();
    }
  }

  function updateControlsUI(): void {
    if (video.paused) {
      setSvgIcon(
        playBtn,
        [{ tag: 'polygon', attrs: { points: '4.5,3 13,8 4.5,13', fill: 'currentColor', stroke: 'none' } }],
      );
    } else {
      setSvgIcon(playBtn, [
        { tag: 'rect', attrs: { x: '4', y: '3', width: '2.8', height: '10', rx: '0.8', fill: 'currentColor', stroke: 'none' } },
        { tag: 'rect', attrs: { x: '9.2', y: '3', width: '2.8', height: '10', rx: '0.8', fill: 'currentColor', stroke: 'none' } },
      ]);
    }
    root.classList.toggle('is-paused', video.paused);
    if (video.muted || video.volume === 0) {
      setSvgIcon(muteBtn, [
        { tag: 'polygon', attrs: { points: '2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10', fill: 'currentColor', stroke: 'none' } },
        { tag: 'line', attrs: { x1: '11.5', y1: '5.5', x2: '14.5', y2: '10.5' } },
        { tag: 'line', attrs: { x1: '14.5', y1: '5.5', x2: '11.5', y2: '10.5' } },
      ]);
    } else {
      setSvgIcon(muteBtn, [
        { tag: 'polygon', attrs: { points: '2.5,6 5.5,6 9,3 9,13 5.5,10 2.5,10', fill: 'currentColor', stroke: 'none' } },
        { tag: 'path', attrs: { d: 'M11.3 5.3a4 4 0 0 1 0 5.4' } },
        { tag: 'path', attrs: { d: 'M13.3 3.5a6.5 6.5 0 0 1 0 9' } },
      ]);
    }
    volInput.value = String(video.muted ? 0 : video.volume);
    speedBtn.textContent = `${video.playbackRate}×`;

    const dur =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    if (dur > 0) {
      seekInput.disabled = false;
      seekInput.value = String(Math.round((cur / dur) * 1000));
      timeLabel.textContent = `${formatTime(cur)} / ${formatTime(dur)}`;
    } else {
      seekInput.disabled = true;
      seekInput.value = '0';
      timeLabel.textContent = `${formatTime(cur)} / LIVE`;
    }
  }

  function bumpControls(): void {
    root.classList.add('show-controls');
    if (hideControlsTimer) pipWindow.clearTimeout(hideControlsTimer);
    hideControlsTimer = pipWindow.setTimeout(() => {
      root.classList.remove('show-controls');
    }, 2400);
  }

  function updateCrop(nextCrop: CropRect, toastMessage?: string): void {
    currentCrop = clampCropRect(nextCrop);
    applyTransform();
    options.onCropChange?.(currentCrop);
    if (toastMessage) {
      showToast(toastMessage);
    }
  }

  function fitWindowToCrop(): void {
    const vw = video.videoWidth || videoWidth;
    const vh = video.videoHeight || videoHeight;
    const target = computePiPWindowSize(
      currentCrop,
      vw,
      vh,
      480,
      220,
      viewTransforms.rotateDeg,
    );
    const chromeW = Math.max(0, (pipWindow.outerWidth || target.width) - pipWindow.innerWidth);
    const chromeH = Math.max(0, (pipWindow.outerHeight || target.height) - pipWindow.innerHeight);
    try {
      pipWindow.resizeTo(target.width + chromeW, target.height + chromeH);
      showToast(`Fit ${target.width}×${target.height}`);
    } catch {
      showToast('Resize not allowed');
    }
  }

  // Captions bridge (native <track> + YouTube/Netflix/Twitch DOM captions)
  const captions = createCaptionsController(video, (lines) => {
    captionsBox.replaceChildren();
    for (const line of lines) {
      const span = pipDoc.createElement('span');
      span.className = 'pip-caption-line';
      span.textContent = line;
      captionsBox.appendChild(span);
    }
  });
  ccBtn.classList.toggle('active', captions.isEnabled());

  function populatePresetsDrawer(savedSlots: NamedCropPreset[]): void {
    presetsDrawer.replaceChildren();

    const header = pipDoc.createElement('div');
    header.className = 'pip-popover-title';
    header.textContent = savedSlots.length > 0 ? 'Saved & Framing Presets' : 'Framing Presets';
    const grid = pipDoc.createElement('div');
    grid.className = 'pip-popover-grid';

    for (const slot of savedSlots) {
      const btn = pipDoc.createElement('button');
      btn.type = 'button';
      btn.className = 'pip-btn slot';
      btn.textContent = slot.name;
      btn.title = `Switch to saved slot "${slot.name}"`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        updateCrop(slot.crop, slot.name);
        bumpControls();
      });
      grid.appendChild(btn);
    }

    for (const [presetId, label] of LIVE_PRESETS) {
      const btn = pipDoc.createElement('button');
      btn.type = 'button';
      btn.className = 'pip-btn';
      if (presetId === 'full') {
        btn.dataset.action = 'reset';
      }
      btn.textContent = label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (presetId === 'full') {
          viewTransforms.flipX = false;
          viewTransforms.rotateDeg = 0;
        }
        const vw = video.videoWidth || videoWidth;
        const vh = video.videoHeight || videoHeight;
        updateCrop(makePresetCrop(presetId, vw, vh), label);
        bumpControls();
      });
      grid.appendChild(btn);
    }

    presetsDrawer.append(header, grid);
  }

  populatePresetsDrawer([]);
  if (options.hostname) {
    void getSavedPresetsForHost(options.hostname).then((slots) => {
      if (!restored && slots.length > 0) {
        populatePresetsDrawer(slots);
      }
    });
  }

  // Guard against host player JS mutating video inline styles while popped out (rAF-throttled + loop breaker)
  styleObserver = new MutationObserver(() => {
    if (restored) return;
    const now = Date.now();
    if (now - externalMutationWindowStart > 500) {
      externalMutationWindowStart = now;
      externalStyleMutations = 0;
    }
    externalStyleMutations++;
    if (externalStyleMutations > 15) {
      // Prevent observer ping-pong if host script repeatedly mutates video.style; stylesheet rule still applies
      styleObserver?.disconnect();
      return;
    }
    if (transformRafId) return;
    transformRafId = (pipWindow.requestAnimationFrame ?? window.requestAnimationFrame)(() => {
      transformRafId = 0;
      lastDynamicCss = '';
      applyTransform();
    });
  });
  styleObserver.observe(video, { attributes: true, attributeFilter: ['style'] });

  const resizeObserver = new ResizeObserver(() => {
    applyTransform();
  });
  resizeObserver.observe(stage);

  // Stage pointer interactions: drag to pan crop, click to play/pause, wheel to zoom
  let dragging = false;
  let moved = false;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;

  stage.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    dragging = true;
    moved = false;
    startX = e.clientX;
    startY = e.clientY;
    lastX = e.clientX;
    lastY = e.clientY;
    stage.setPointerCapture(e.pointerId);
    if (!isFullCrop(currentCrop)) {
      stage.classList.add('is-panning');
    }
    bumpControls();
  });

  stage.addEventListener('pointermove', (e: PointerEvent) => {
    bumpControls();
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (Math.hypot(e.clientX - startX, e.clientY - startY) > 4) {
      moved = true;
    }
    lastX = e.clientX;
    lastY = e.clientY;

    if (moved && !isFullCrop(currentCrop)) {
      updateCrop(
        panCropRect(
          currentCrop,
          dx,
          dy,
          lastRenderedVideoW,
          lastRenderedVideoH,
          viewTransforms,
        ),
      );
    }
  });

  const cancelStageDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    stage.classList.remove('is-panning');
    if (stage.hasPointerCapture(e.pointerId)) {
      stage.releasePointerCapture(e.pointerId);
    }
  };

  stage.addEventListener('pointerup', (e: PointerEvent) => {
    if (!dragging) return;
    cancelStageDrag(e);
    if (!moved) {
      if (video.paused) {
        userPausedInPiP = false;
        void video.play().catch(() => {});
      } else {
        userPausedInPiP = true;
        video.pause();
      }
      updateControlsUI();
    }
  });

  stage.addEventListener('pointercancel', cancelStageDrag);

  stage.addEventListener(
    'wheel',
    (e: WheelEvent) => {
      e.preventDefault();
      bumpControls();
      const stageRect = stage.getBoundingClientRect();
      const anchorX =
        stageRect.width > 0 ? (e.clientX - stageRect.left) / stageRect.width : 0.5;
      const anchorY =
        stageRect.height > 0 ? (e.clientY - stageRect.top) / stageRect.height : 0.5;
      const zoomFactor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const next = zoomCropRect(currentCrop, zoomFactor, anchorX, anchorY, true);
      const z = 1 / Math.max(next.width, next.height);
      updateCrop(next, `Zoom ${z.toFixed(1)}×`);
    },
    { passive: false },
  );

  // Control bar & tools drawer interactions
  root.addEventListener('pointermove', bumpControls);
  const handleControlClick = (e: MouseEvent) => {
    e.stopPropagation();
    bumpControls();
    const target = (e.target as HTMLElement).closest('[data-action]') as HTMLElement | null;
    const action = target?.dataset.action;
    if (!action) return;

    switch (action) {
      case 'play':
        if (video.paused) {
          userPausedInPiP = false;
          void video.play().catch(() => {});
        } else {
          userPausedInPiP = true;
          video.pause();
        }
        updateControlsUI();
        break;
      case 'back10': {
        const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        video.currentTime = Math.max(0, cur - 10);
        updateControlsUI();
        break;
      }
      case 'fwd10': {
        const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
        if (Number.isFinite(video.duration)) {
          video.currentTime = Math.min(video.duration, cur + 10);
        } else {
          video.currentTime = cur + 10;
        }
        updateControlsUI();
        break;
      }
      case 'mute':
        video.muted = !video.muted;
        updateControlsUI();
        break;
      case 'zoom-in': {
        const next = zoomCropRect(currentCrop, 1.25, 0.5, 0.5, true);
        const z = 1 / Math.max(next.width, next.height);
        updateCrop(next, `Zoom ${z.toFixed(1)}×`);
        break;
      }
      case 'zoom-out': {
        const next = zoomCropRect(currentCrop, 1 / 1.25, 0.5, 0.5, true);
        const z = 1 / Math.max(next.width, next.height);
        updateCrop(next, `Zoom ${z.toFixed(1)}×`);
        break;
      }
      case 'fit':
        fitWindowToCrop();
        break;
      case 'cc': {
        const on = captions.toggle();
        ccBtn.classList.toggle('active', on);
        showToast(on ? 'Captions On' : 'Captions Off');
        break;
      }
      case 'speed': {
        const idx = SPEED_STEPS.findIndex((s) => Math.abs(s - video.playbackRate) < 0.05);
        const nextRate = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
        video.playbackRate = nextRate;
        updateControlsUI();
        if (Math.abs(video.playbackRate - nextRate) > 0.05) {
          showToast('Live stream speed locked');
        } else {
          showToast(`Speed ${video.playbackRate}×`);
        }
        break;
      }
      case 'flip':
        viewTransforms.flipX = !viewTransforms.flipX;
        applyTransform();
        showToast(viewTransforms.flipX ? 'Flipped' : 'Unflipped');
        break;
      case 'rotate':
        viewTransforms.rotateDeg = ((viewTransforms.rotateDeg + 90) % 360) as
          | 0
          | 90
          | 180
          | 270;
        applyTransform();
        showToast(`Rotate ${viewTransforms.rotateDeg}°`);
        break;
      case 'presets': {
        root.classList.remove('show-tools');
        moreBtn.classList.remove('active');
        const open = root.classList.toggle('show-presets');
        presetsBtn.classList.toggle('active', open);
        break;
      }
      case 'more': {
        root.classList.remove('show-presets');
        presetsBtn.classList.remove('active');
        const open = root.classList.toggle('show-tools');
        moreBtn.classList.toggle('active', open);
        break;
      }
      case 'edit-crop':
        root.classList.remove('show-presets', 'show-tools');
        presetsBtn.classList.remove('active');
        moreBtn.classList.remove('active');
        enterInPiPEdit();
        break;
      case 'recrop': {
        const cropSnapshot = { ...currentCrop };
        restore(false);
        options.onRequestRecrop?.(video, cropSnapshot);
        break;
      }
      case 'close':
        restore(false);
        break;
    }
  };
  controls.addEventListener('click', handleControlClick);
  toolsDrawer.addEventListener('click', handleControlClick);

  // In-PiP Re-Crop pointer interactions (drag box, resize handles, draw new box, and editBar buttons)
  let editDragMode: 'move' | ResizeHandle | null = null;
  let editDrawingNew = false;
  let editDrawOrigX = 0;
  let editDrawOrigY = 0;
  let editStartX = 0;
  let editStartY = 0;
  let editStartCrop: CropRect = { ...editCrop };

  editBox.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0 || !isEditingInPiP) return;
    e.stopPropagation();
    const h = (e.target as HTMLElement).closest('[data-handle]') as HTMLElement | null;
    editDragMode = (h?.dataset.handle as ResizeHandle | undefined) ?? 'move';
    editStartX = e.clientX;
    editStartY = e.clientY;
    editStartCrop = { ...editCrop };
    editBox.setPointerCapture(e.pointerId);
  });

  editBox.addEventListener('pointermove', (e: PointerEvent) => {
    if (!editDragMode || !isEditingInPiP) return;
    const r = editStage.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const dx = (e.clientX - editStartX) / r.width;
    const dy = (e.clientY - editStartY) / r.height;
    if (editDragMode === 'move') {
      editCrop = clampCropRect({
        x: Math.min(1 - editStartCrop.width, Math.max(0, editStartCrop.x + dx)),
        y: Math.min(1 - editStartCrop.height, Math.max(0, editStartCrop.y + dy)),
        width: editStartCrop.width,
        height: editStartCrop.height,
      });
    } else {
      const locked = e.shiftKey
        ? pixelAspectToNormAspect(getCropPixelAspect(editStartCrop, knownVideoW, knownVideoH), knownVideoW, knownVideoH)
        : null;
      editCrop = resizeCropRect(editStartCrop, editDragMode, dx, dy, locked);
    }
    syncEditOverlay();
  });

  const endEditDrag = (e: PointerEvent) => {
    if (!editDragMode) return;
    editDragMode = null;
    if (editBox.hasPointerCapture(e.pointerId)) {
      editBox.releasePointerCapture(e.pointerId);
    }
  };
  editBox.addEventListener('pointerup', endEditDrag);
  editBox.addEventListener('pointercancel', endEditDrag);

  editStage.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0 || e.target !== editStage || !isEditingInPiP) return;
    e.stopPropagation();
    const r = editStage.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    editDrawingNew = true;
    editStartX = e.clientX;
    editStartY = e.clientY;
    editDrawOrigX = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    editDrawOrigY = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    editStage.setPointerCapture(e.pointerId);
  });

  editStage.addEventListener('pointermove', (e: PointerEvent) => {
    if (!editDrawingNew || !isEditingInPiP) return;
    if (Math.hypot(e.clientX - editStartX, e.clientY - editStartY) < 6) return;
    const r = editStage.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const curX = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const curY = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    const left = Math.min(editDrawOrigX, curX);
    const top = Math.min(editDrawOrigY, curY);
    const width = Math.max(MIN_CROP_SIZE, Math.abs(curX - editDrawOrigX));
    const height = Math.max(MIN_CROP_SIZE, Math.abs(curY - editDrawOrigY));
    editCrop = clampCropRect({ x: left, y: top, width, height });
    syncEditOverlay();
  });

  const endEditStageDraw = (e: PointerEvent) => {
    if (!editDrawingNew) return;
    editDrawingNew = false;
    if (editStage.hasPointerCapture(e.pointerId)) {
      editStage.releasePointerCapture(e.pointerId);
    }
  };
  editStage.addEventListener('pointerup', endEditStageDraw);
  editStage.addEventListener('pointercancel', endEditStageDraw);

  editBar.addEventListener('click', (e: MouseEvent) => {
    e.stopPropagation();
    const btn = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'edit-preset') {
      const pid = btn.dataset.editPreset as CropPresetId | undefined;
      if (pid) {
        editCrop = makePresetCrop(pid, knownVideoW, knownVideoH);
        syncEditOverlay();
      }
    } else if (action === 'edit-cancel') {
      exitInPiPEdit(false);
    } else if (action === 'edit-apply') {
      exitInPiPEdit(true);
    }
  });

  // PiP window keyboard shortcuts
  const onPipKeyDown = (e: KeyboardEvent) => {
    if (isEditingInPiP) {
      if (e.key === 'Escape') {
        e.preventDefault();
        exitInPiPEdit(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        exitInPiPEdit(true);
      }
      return;
    }
    const targetTag = (e.target as HTMLElement | null)?.tagName;
    if (targetTag === 'INPUT' && (e.target as HTMLInputElement).type === 'text') return;

    if (e.key === ' ' || e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (video.paused) {
        userPausedInPiP = false;
        void video.play().catch(() => {});
      } else {
        userPausedInPiP = true;
        video.pause();
      }
      updateControlsUI();
      bumpControls();
      return;
    }

    if (e.shiftKey && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const stepPx = 24;
      const dx = e.key === 'ArrowLeft' ? stepPx : e.key === 'ArrowRight' ? -stepPx : 0;
      const dy = e.key === 'ArrowUp' ? stepPx : e.key === 'ArrowDown' ? -stepPx : 0;
      updateCrop(
        panCropRect(
          currentCrop,
          dx,
          dy,
          lastRenderedVideoW,
          lastRenderedVideoH,
          viewTransforms,
        ),
      );
      bumpControls();
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      video.currentTime = Math.max(0, cur - 5);
      updateControlsUI();
      bumpControls();
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      if (Number.isFinite(video.duration)) {
        video.currentTime = Math.min(video.duration, cur + 5);
      } else {
        video.currentTime = cur + 5;
      }
      updateControlsUI();
      bumpControls();
      return;
    }

    if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      const next = zoomCropRect(currentCrop, 1.25, 0.5, 0.5, true);
      const z = 1 / Math.max(next.width, next.height);
      updateCrop(next, `Zoom ${z.toFixed(1)}×`);
      bumpControls();
      return;
    }

    if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      const next = zoomCropRect(currentCrop, 1 / 1.25, 0.5, 0.5, true);
      const z = 1 / Math.max(next.width, next.height);
      updateCrop(next, `Zoom ${z.toFixed(1)}×`);
      bumpControls();
      return;
    }

    if (e.key.toLowerCase() === 'm') {
      e.preventDefault();
      video.muted = !video.muted;
      updateControlsUI();
      showToast(video.muted ? 'Muted' : 'Unmuted');
      bumpControls();
      return;
    }

    if (e.key === '0') {
      e.preventDefault();
      viewTransforms.flipX = false;
      viewTransforms.rotateDeg = 0;
      updateCrop({ ...FULL_CROP }, 'Reset Full');
      bumpControls();
      return;
    }

    if (e.key.toLowerCase() === 'c') {
      e.preventDefault();
      const on = captions.toggle();
      ccBtn.classList.toggle('active', on);
      showToast(on ? 'Captions On' : 'Captions Off');
      bumpControls();
      return;
    }

    if (e.key.toLowerCase() === 'f') {
      e.preventDefault();
      fitWindowToCrop();
      bumpControls();
    }
  };
  pipWindow.addEventListener('keydown', onPipKeyDown);

  seekInput.addEventListener('input', () => {
    const dur =
      Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    if (dur > 0) {
      video.currentTime = (Number(seekInput.value) / 1000) * dur;
      updateControlsUI();
    }
  });

  volInput.addEventListener('input', () => {
    const v = Number(volInput.value);
    video.volume = v;
    video.muted = v === 0;
    updateControlsUI();
  });

  const videoEvents = [
    'play',
    'pause',
    'timeupdate',
    'volumechange',
    'ratechange',
    'loadedmetadata',
    'loadeddata',
    'canplay',
    'resize',
  ] as const;
  const onVideoEvent = (e: Event) => {
    if (
      e.type === 'loadedmetadata' ||
      e.type === 'loadeddata' ||
      e.type === 'canplay' ||
      e.type === 'resize'
    ) {
      applyTransform();
      if (e.type === 'loadeddata' || e.type === 'canplay') {
        ensurePlayingIfNotUserPaused();
      }
    }
    updateControlsUI();
  };
  for (const evt of videoEvents) {
    video.addEventListener(evt, onVideoEvent);
  }

  const onPageHide = () => restore(false);
  const onBeforeUnload = () => restore(true);

  function restore(fromUnload = false): void {
    if (restored) return;
    restored = true;

    if (toastTimer !== undefined) {
      pipWindow.clearTimeout?.(toastTimer);
      toastTimer = undefined;
    }
    if (hideControlsTimer !== undefined) {
      pipWindow.clearTimeout?.(hideControlsTimer);
      hideControlsTimer = undefined;
    }
    if (resumeGuardTimer1 !== undefined) {
      window.clearTimeout(resumeGuardTimer1);
      resumeGuardTimer1 = undefined;
    }
    if (resumeGuardTimer2 !== undefined) {
      window.clearTimeout(resumeGuardTimer2);
      resumeGuardTimer2 = undefined;
    }
    if (transformRafId) {
      (pipWindow.cancelAnimationFrame ?? window.cancelAnimationFrame)(transformRafId);
      transformRafId = 0;
    }

    captions.destroy();
    pipWindow.removeEventListener?.('keydown', onPipKeyDown);
    styleObserver?.disconnect();
    resizeObserver.disconnect();
    for (const evt of videoEvents) {
      video.removeEventListener(evt, onVideoEvent);
    }
    pipWindow.removeEventListener?.('pagehide', onPageHide);
    window.removeEventListener('beforeunload', onBeforeUnload);

    const wasPlayingBeforeRestore = !video.paused && !video.ended;

    video.removeAttribute('data-croppip-active');
    video.style.cssText = originalCssText;
    video.controls = originalControls;
    try {
      video.playbackRate = originalPlaybackRate;
    } catch {
      // Ignore if media already unloaded
    }

    try {
      if (placeholder.parentNode) {
        placeholder.parentNode.insertBefore(video, placeholder);
      } else if (originalParent && originalParent.isConnected) {
        const refNode =
          originalNextSibling && originalNextSibling.parentNode === originalParent
            ? originalNextSibling
            : null;
        originalParent.insertBefore(video, refNode);
      }
      placeholderHandle?.restore();
    } catch {
      placeholderHandle?.restore();
      if (!video.isConnected && document.body) {
        document.body.appendChild(video);
      }
    }

    if (!fromUnload && wasPlayingBeforeRestore) {
      if (video.paused) {
        void video.play().catch(() => {});
      }
      queueMicrotask(() => {
        if (video.paused && !video.ended) {
          void video.play().catch(() => {});
        }
      });
    }

    if (activeSession?.close === closeSession) {
      activeSession = null;
    }

    if (!pipWindow.closed) {
      pipWindow.close();
    }
    options.onClose?.();
  }

  const closeSession = () => restore(false);

  activeSession = {
    video,
    getCrop: () => ({ ...currentCrop }),
    close: closeSession,
  };
  pipWindow.addEventListener('pagehide', onPageHide, { once: true });
  window.addEventListener('beforeunload', onBeforeUnload, { once: true });

  updateControlsUI();
  applyTransform();
  pipWindow.requestAnimationFrame?.(() => applyTransform());
  bumpControls();
}
