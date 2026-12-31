import {
  clampCropRect,
  FULL_CROP,
  getCropPixelAspect,
  makePresetCrop,
  MIN_CROP_SIZE,
  nudgeCropRect,
  pixelAspectToNormAspect,
  resizeCropRect,
  type ResizeHandle,
} from '../shared/cropMath';
import {
  deleteNamedPresetForHost,
  getPipMode,
  getSavedPresetsForHost,
  saveNamedPresetForHost,
} from '../shared/storage';
import type { CropPresetId, CropRect, NamedCropPreset, PiPMode } from '../shared/types';
import { launchCanvasOrNativePiP, showPageToast } from './canvasFallbackPip';
import { isDocumentPiPSupported, openDocumentPiP } from './documentPip';
import { getRenderedVideoRect } from './videoFinder';

export interface CropOverlayOptions {
  initialCrop?: CropRect;
  initialPreset?: CropPresetId;
  hostname?: string;
  onCropCommitted?: (crop: CropRect) => void;
  onCancel?: () => void;
}

const HOST_ID = 'croppip-overlay-host';

const OVERLAY_STYLES = `
  *, *::before, *::after {
    box-sizing: border-box;
    user-select: none;
  }
  .backdrop {
    position: fixed;
    inset: 0;
    overflow: hidden;
    pointer-events: auto;
    background: rgba(0, 0, 0, 0.24);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .stage {
    position: fixed;
    overflow: visible;
    cursor: crosshair;
  }
  .crop-box {
    position: absolute;
    border: 1px solid rgba(255, 255, 255, 0.9);
    box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.6);
    cursor: move;
    touch-action: none;
  }
  .grid-line {
    position: absolute;
    background: rgba(255, 255, 255, 0.14);
    pointer-events: none;
    transition: background 0.15s ease;
  }
  .crop-box.is-dragging .grid-line {
    background: rgba(255, 255, 255, 0.32);
  }
  .grid-v1 { left: 33.333%; top: 0; bottom: 0; width: 1px; }
  .grid-v2 { left: 66.666%; top: 0; bottom: 0; width: 1px; }
  .grid-h1 { top: 33.333%; left: 0; right: 0; height: 1px; }
  .grid-h2 { top: 66.666%; left: 0; right: 0; height: 1px; }

  /* iOS Photos-style crisp corner L-brackets & edge pill bars */
  .handle {
    position: absolute;
    background: transparent;
  }
  .handle-nw, .handle-ne, .handle-se, .handle-sw {
    width: 22px;
    height: 22px;
  }
  .handle-nw::after, .handle-ne::after, .handle-se::after, .handle-sw::after {
    content: '';
    position: absolute;
    width: 14px;
    height: 14px;
    border-color: #ffffff;
    border-style: solid;
    filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.65));
  }
  .handle-nw { top: -4px; left: -4px; cursor: nwse-resize; }
  .handle-nw::after { top: 2px; left: 2px; border-width: 3px 0 0 3px; border-top-left-radius: 3px; }
  .handle-ne { top: -4px; right: -4px; cursor: nesw-resize; }
  .handle-ne::after { top: 2px; right: 2px; border-width: 3px 3px 0 0; border-top-right-radius: 3px; }
  .handle-se { bottom: -4px; right: -4px; cursor: nwse-resize; }
  .handle-se::after { bottom: 2px; right: 2px; border-width: 0 3px 3px 0; border-bottom-right-radius: 3px; }
  .handle-sw { bottom: -4px; left: -4px; cursor: nesw-resize; }
  .handle-sw::after { bottom: 2px; left: 2px; border-width: 0 0 3px 3px; border-bottom-left-radius: 3px; }

  .handle-n, .handle-s {
    width: 28px;
    height: 14px;
    left: 50%;
    transform: translateX(-50%);
    cursor: ns-resize;
  }
  .handle-n::after, .handle-s::after {
    content: '';
    position: absolute;
    left: 4px;
    right: 4px;
    height: 3px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.94);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.55);
  }
  .handle-n { top: -7px; }
  .handle-n::after { top: 5px; }
  .handle-s { bottom: -7px; }
  .handle-s::after { bottom: 5px; }

  .handle-e, .handle-w {
    width: 14px;
    height: 28px;
    top: 50%;
    transform: translateY(-50%);
    cursor: ew-resize;
  }
  .handle-e::after, .handle-w::after {
    content: '';
    position: absolute;
    top: 4px;
    bottom: 4px;
    width: 3px;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.94);
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.55);
  }
  .handle-e { right: -7px; }
  .handle-e::after { right: 5px; }
  .handle-w { left: -7px; }
  .handle-w::after { left: 5px; }

  .toolbar {
    position: fixed;
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-width: min(94vw, 620px);
    padding: 9px 11px;
    border-radius: 18px;
    background: rgba(24, 24, 26, 0.78);
    backdrop-filter: blur(32px) saturate(180%);
    -webkit-backdrop-filter: blur(32px) saturate(180%);
    border: 1px solid rgba(255, 255, 255, 0.14);
    box-shadow: 0 20px 44px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.14);
    color: rgba(255, 255, 255, 0.94);
    z-index: 10;
  }
  .tb-row {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-wrap: wrap;
  }
  .tb-segmented {
    background: rgba(255, 255, 255, 0.06);
    border-radius: 11px;
    padding: 3px;
    gap: 2px;
  }
  .chip {
    appearance: none;
    border: 1px solid transparent;
    background: transparent;
    color: rgba(235, 235, 245, 0.78);
    border-radius: 8px;
    padding: 5px 9px;
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    transition: background 0.14s ease, color 0.14s ease;
  }
  .chip:hover {
    background: rgba(255, 255, 255, 0.1);
    color: #ffffff;
  }
  .chip.active {
    background: rgba(255, 255, 255, 0.2);
    border-color: rgba(255, 255, 255, 0.12);
    color: #ffffff;
    font-weight: 600;
  }
  .chip-utility {
    border: 1px solid rgba(255, 255, 255, 0.12);
    background: rgba(255, 255, 255, 0.07);
    border-radius: 9px;
  }
  .chip-utility.active {
    background: rgba(10, 132, 255, 0.28);
    border-color: rgba(10, 132, 255, 0.7);
  }
  .slot-pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid rgba(255, 255, 255, 0.14);
    background: rgba(255, 255, 255, 0.09);
    border-radius: 9px;
    padding: 4px 6px 4px 9px;
  }
  .slot-apply {
    appearance: none;
    border: none;
    background: transparent;
    color: rgba(255, 255, 255, 0.92);
    font-size: 11.5px;
    font-weight: 500;
    padding: 0;
    cursor: pointer;
  }
  .slot-del {
    appearance: none;
    border: none;
    background: rgba(255, 255, 255, 0.12);
    color: rgba(255, 255, 255, 0.78);
    width: 15px;
    height: 15px;
    border-radius: 50%;
    font-size: 10.5px;
    line-height: 1;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .slot-del:hover {
    background: rgba(255, 69, 58, 0.8);
    color: #ffffff;
  }
  .save-form {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .save-form.hidden {
    display: none;
  }
  .save-input {
    appearance: none;
    width: 108px;
    border: 1px solid rgba(255, 255, 255, 0.22);
    background: rgba(0, 0, 0, 0.35);
    color: #ffffff;
    border-radius: 9px;
    padding: 4px 9px;
    font-size: 11.5px;
    outline: none;
    user-select: text;
  }
  .save-input::placeholder {
    color: rgba(235, 235, 245, 0.45);
  }
  .dims {
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    color: rgba(235, 235, 245, 0.56);
    padding: 0 5px;
    white-space: nowrap;
  }
  .spacer {
    flex: 1;
  }
  .btn-launch {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.18);
    border-radius: 10px;
    padding: 6px 14px;
    font-size: 12px;
    font-weight: 600;
    color: #ffffff;
    background: #0a84ff;
    cursor: pointer;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.22);
    transition: background 0.14s ease, transform 0.12s ease;
  }
  .btn-launch:hover {
    background: #2190ff;
  }
  .btn-cancel {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 10px;
    padding: 6px 11px;
    font-size: 12px;
    font-weight: 500;
    color: rgba(235, 235, 245, 0.8);
    background: rgba(255, 255, 255, 0.06);
    cursor: pointer;
  }
  .btn-cancel:hover {
    background: rgba(255, 255, 255, 0.14);
  }
`;

let cleanupActiveOverlay: (() => void) | null = null;

export function closeCropOverlay(): void {
  if (cleanupActiveOverlay) {
    cleanupActiveOverlay();
    cleanupActiveOverlay = null;
  }
}

export function openCropOverlay(
  video: HTMLVideoElement,
  options: CropOverlayOptions = {},
): void {
  closeCropOverlay();

  let crop: CropRect = clampCropRect(options.initialCrop ?? FULL_CROP);
  let activePreset: CropPresetId | null = options.initialPreset ?? null;
  let aspectLocked = false;
  let lockedPixelAspect: number | null = null;
  let preferredPipMode: PiPMode = 'native';

  void getPipMode().then((mode) => {
    if (!closed) {
      preferredPipMode = mode;
    }
  });

  const hostname =
    options.hostname ??
    (() => {
      try {
        return window.location.hostname || '';
      } catch {
        return '';
      }
    })();

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.setAttribute('popover', 'manual');
  host.style.cssText = [
    'all: initial !important',
    'position: fixed !important',
    'inset: 0 !important',
    'width: 100vw !important',
    'height: 100vh !important',
    'margin: 0 !important',
    'padding: 0 !important',
    'border: none !important',
    'background: transparent !important',
    'display: block !important',
    'visibility: visible !important',
    'opacity: 1 !important',
    'z-index: 2147483647 !important',
    'pointer-events: auto !important',
  ].join(';');

  const shadow = host.attachShadow({ mode: 'open' });
  const styleEl = document.createElement('style');
  styleEl.textContent = OVERLAY_STYLES;

  const backdrop = document.createElement('div');
  backdrop.className = 'backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-label', 'CropPiP Region Selector');

  const stage = document.createElement('div');
  stage.className = 'stage';

  const cropBox = document.createElement('div');
  cropBox.className = 'crop-box';

  for (const gridClass of ['grid-v1', 'grid-v2', 'grid-h1', 'grid-h2']) {
    const line = document.createElement('div');
    line.className = `grid-line ${gridClass}`;
    cropBox.appendChild(line);
  }

  const handleNames: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  for (const handle of handleNames) {
    const handleEl = document.createElement('div');
    handleEl.className = `handle handle-${handle}`;
    handleEl.dataset.handle = handle;
    cropBox.appendChild(handleEl);
  }

  const toolbar = document.createElement('div');
  toolbar.className = 'toolbar';

  const presetRow = document.createElement('div');
  presetRow.className = 'tb-row tb-segmented';

  const presetItems: Array<[CropPresetId, string]> = [
    ['full', 'Full'],
    ['center-zoom-50', '50%'],
    ['center-square', '1:1'],
    ['center-vertical', '9:16'],
    ['center-4-3', '4:3'],
    ['left-half', 'Left ½'],
    ['right-half', 'Right ½'],
    ['ultrawide-16-9', '16:9'],
  ];
  const presetBtns: HTMLButtonElement[] = [];
  for (const [presetId, label] of presetItems) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'chip';
    btn.dataset.preset = presetId;
    btn.textContent = label;
    presetBtns.push(btn);
    presetRow.appendChild(btn);
  }

  const actionRow = document.createElement('div');
  actionRow.className = 'tb-row';

  const slotsContainer = document.createElement('div');
  slotsContainer.className = 'tb-row';

  const lockBtn = document.createElement('button');
  lockBtn.type = 'button';
  lockBtn.className = 'chip chip-utility';
  lockBtn.dataset.action = 'toggle-lock';
  lockBtn.textContent = 'Lock Ratio';
  lockBtn.title = 'Lock aspect ratio during resize (L or hold Shift)';

  const saveToggleBtn = document.createElement('button');
  saveToggleBtn.type = 'button';
  saveToggleBtn.className = 'chip chip-utility';
  saveToggleBtn.dataset.action = 'open-save';
  saveToggleBtn.textContent = '+ Save';

  const saveForm = document.createElement('div');
  saveForm.className = 'save-form hidden';

  const saveInput = document.createElement('input');
  saveInput.type = 'text';
  saveInput.className = 'save-input';
  saveInput.placeholder = 'e.g. Host A';
  saveInput.maxLength = 28;

  const saveConfirmBtn = document.createElement('button');
  saveConfirmBtn.type = 'button';
  saveConfirmBtn.className = 'chip active';
  saveConfirmBtn.dataset.action = 'confirm-save';
  saveConfirmBtn.textContent = 'Save';

  saveForm.append(saveInput, saveConfirmBtn);

  const dimsLabel = document.createElement('span');
  dimsLabel.className = 'dims';

  const spacer = document.createElement('span');
  spacer.className = 'spacer';

  const launchBtn = document.createElement('button');
  launchBtn.type = 'button';
  launchBtn.className = 'btn-launch';
  launchBtn.dataset.action = 'launch';
  launchBtn.textContent = 'Pop Out PiP';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'btn-cancel';
  cancelBtn.dataset.action = 'cancel';
  cancelBtn.textContent = 'Cancel';

  actionRow.append(
    slotsContainer,
    lockBtn,
    saveToggleBtn,
    saveForm,
    dimsLabel,
    spacer,
    launchBtn,
    cancelBtn,
  );

  toolbar.append(presetRow, actionRow);

  stage.appendChild(cropBox);
  backdrop.append(stage, toolbar);
  shadow.append(styleEl, backdrop);

  const fsEl = document.fullscreenElement;
  const canMountInFullscreen =
    fsEl &&
    fsEl.tagName !== 'VIDEO' &&
    fsEl.tagName !== 'IFRAME' &&
    fsEl.tagName !== 'CANVAS';
  if (fsEl && !canMountInFullscreen) {
    void document.exitFullscreen().catch(() => {});
  }
  const mountRoot =
    (canMountInFullscreen ? fsEl : null) ??
    document.body ??
    document.documentElement;
  mountRoot.appendChild(host);
  try {
    (host as HTMLElement & { showPopover?: () => void }).showPopover?.();
  } catch {
    // Fallback to fixed z-index positioning if Top Layer popover is unavailable
  }

  let stageRect = getRenderedVideoRect(video);
  let rafId = 0;
  let closed = false;
  let lastLayoutSig = '';

  function getVideoDims(): { vw: number; vh: number } {
    return {
      vw: video.videoWidth || Math.max(1, Math.round(stageRect.width)),
      vh: video.videoHeight || Math.max(1, Math.round(stageRect.height)),
    };
  }

  function getEffectiveNormAspect(shiftKey: boolean, referenceCrop: CropRect): number | null {
    if (!aspectLocked && !shiftKey) return null;
    const { vw, vh } = getVideoDims();
    const pxAspect = lockedPixelAspect ?? getCropPixelAspect(referenceCrop, vw, vh);
    return pixelAspectToNormAspect(pxAspect, vw, vh);
  }

  function updateLockUI(): void {
    lockBtn.classList.toggle('active', aspectLocked);
    lockBtn.setAttribute('aria-pressed', String(aspectLocked));
  }

  function renderSavedSlots(slots: NamedCropPreset[]): void {
    slotsContainer.replaceChildren();
    for (const slot of slots) {
      const pill = document.createElement('div');
      pill.className = 'slot-pill';

      const applyBtn = document.createElement('button');
      applyBtn.type = 'button';
      applyBtn.className = 'slot-apply';
      applyBtn.textContent = slot.name;
      applyBtn.title = `Apply "${slot.name}"`;
      applyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        crop = clampCropRect(slot.crop);
        activePreset = null;
        if (aspectLocked) {
          const { vw, vh } = getVideoDims();
          lockedPixelAspect = getCropPixelAspect(crop, vw, vh);
        }
        syncLayout(true);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'slot-del';
      delBtn.textContent = '×';
      delBtn.title = `Remove "${slot.name}"`;
      delBtn.setAttribute('aria-label', `Remove ${slot.name}`);
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void deleteNamedPresetForHost(hostname, slot.id).then((next) => {
          if (!closed) {
            renderSavedSlots(next);
            syncLayout(true);
          }
        });
      });

      pill.append(applyBtn, delBtn);
      slotsContainer.appendChild(pill);
    }
  }

  if (hostname) {
    void getSavedPresetsForHost(hostname).then((slots) => {
      if (!closed && slots.length > 0) {
        renderSavedSlots(slots);
        syncLayout(true);
      }
    });
  }

  function syncLayout(force = false): void {
    if (closed) return;
    if (!video.isConnected) {
      teardown();
      options.onCancel?.();
      return;
    }
    stageRect = getRenderedVideoRect(video);

    const { vw, vh } = getVideoDims();
    const layoutSig = [
      stageRect.left.toFixed(1),
      stageRect.top.toFixed(1),
      stageRect.width.toFixed(1),
      stageRect.height.toFixed(1),
      crop.x.toFixed(4),
      crop.y.toFixed(4),
      crop.width.toFixed(4),
      crop.height.toFixed(4),
      vw,
      vh,
      activePreset ?? '',
      aspectLocked,
      window.innerWidth,
      window.innerHeight,
    ].join('|');

    if (!force && layoutSig === lastLayoutSig) {
      return;
    }
    lastLayoutSig = layoutSig;

    stage.style.left = `${stageRect.left}px`;
    stage.style.top = `${stageRect.top}px`;
    stage.style.width = `${stageRect.width}px`;
    stage.style.height = `${stageRect.height}px`;

    cropBox.style.left = `${crop.x * 100}%`;
    cropBox.style.top = `${crop.y * 100}%`;
    cropBox.style.width = `${crop.width * 100}%`;
    cropBox.style.height = `${crop.height * 100}%`;

    const pxW = Math.round(crop.width * vw);
    const pxH = Math.round(crop.height * vh);
    dimsLabel.textContent = `${pxW}×${pxH}`;

    for (const btn of presetBtns) {
      btn.classList.toggle('active', btn.dataset.preset === activePreset);
    }

    const tbRect = toolbar.getBoundingClientRect();
    const tbW = tbRect.width || 560;
    const tbH = tbRect.height || 84;
    const centerX = stageRect.left + stageRect.width / 2;
    const left = Math.max(
      12,
      Math.min(window.innerWidth - tbW - 12, centerX - tbW / 2),
    );
    const belowTop = stageRect.top + stageRect.height + 12;
    const preferredTop =
      belowTop + tbH + 10 <= window.innerHeight
        ? belowTop
        : stageRect.top + stageRect.height - tbH - 12;
    const top = Math.max(
      12,
      Math.min(window.innerHeight - tbH - 12, preferredTop),
    );

    toolbar.style.left = `${left}px`;
    toolbar.style.top = `${top}px`;
  }

  function loopTrack(): void {
    if (closed) return;
    syncLayout();
    rafId = window.requestAnimationFrame(loopTrack);
  }

  // Drag / resize existing crop box
  let dragMode: 'move' | ResizeHandle | null = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let startCrop: CropRect = { ...crop };
  let suppressBackdropClick = false;
  let clearSuppressTimer: number | undefined;

  cropBox.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    if (clearSuppressTimer !== undefined) {
      window.clearTimeout(clearSuppressTimer);
      clearSuppressTimer = undefined;
    }
    suppressBackdropClick = true;
    const handleEl = (e.target as HTMLElement).closest('[data-handle]') as HTMLElement | null;
    dragMode = (handleEl?.dataset.handle as ResizeHandle | undefined) ?? 'move';
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    startCrop = { ...crop };
    activePreset = null;
    cropBox.classList.add('is-dragging');
    cropBox.setPointerCapture(e.pointerId);
  });

  cropBox.addEventListener('pointermove', (e: PointerEvent) => {
    if (!dragMode || stageRect.width <= 0 || stageRect.height <= 0) return;
    const dx = (e.clientX - dragStartX) / stageRect.width;
    const dy = (e.clientY - dragStartY) / stageRect.height;

    if (dragMode === 'move') {
      crop = clampCropRect({
        x: Math.min(1 - startCrop.width, Math.max(0, startCrop.x + dx)),
        y: Math.min(1 - startCrop.height, Math.max(0, startCrop.y + dy)),
        width: startCrop.width,
        height: startCrop.height,
      });
      syncLayout();
      return;
    }

    const lockedNorm = getEffectiveNormAspect(e.shiftKey, startCrop);
    crop = resizeCropRect(startCrop, dragMode, dx, dy, lockedNorm);
    syncLayout();
  });

  const endCropDrag = (e: PointerEvent) => {
    if (!dragMode) return;
    dragMode = null;
    cropBox.classList.remove('is-dragging');
    if (cropBox.hasPointerCapture(e.pointerId)) {
      cropBox.releasePointerCapture(e.pointerId);
    }
    clearSuppressTimer = window.setTimeout(() => {
      suppressBackdropClick = false;
      clearSuppressTimer = undefined;
    }, 0);
  };

  cropBox.addEventListener('pointerup', endCropDrag);
  cropBox.addEventListener('pointercancel', endCropDrag);

  // Draw-to-select a brand new crop rectangle directly on the stage
  let drawingNew = false;
  let drawOriginNormX = 0;
  let drawOriginNormY = 0;
  let drawMoved = false;

  stage.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0 || e.target !== stage) return;
    e.stopPropagation();
    if (clearSuppressTimer !== undefined) {
      window.clearTimeout(clearSuppressTimer);
      clearSuppressTimer = undefined;
    }
    suppressBackdropClick = true;
    drawingNew = true;
    drawMoved = false;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    drawOriginNormX = Math.min(1, Math.max(0, (e.clientX - stageRect.left) / Math.max(1, stageRect.width)));
    drawOriginNormY = Math.min(1, Math.max(0, (e.clientY - stageRect.top) / Math.max(1, stageRect.height)));
    stage.setPointerCapture(e.pointerId);
  });

  stage.addEventListener('pointermove', (e: PointerEvent) => {
    if (!drawingNew || stageRect.width <= 0 || stageRect.height <= 0) return;
    if (!drawMoved && Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) < 6) {
      return;
    }
    drawMoved = true;
    activePreset = null;

    const curX = Math.min(1, Math.max(0, (e.clientX - stageRect.left) / stageRect.width));
    const curY = Math.min(1, Math.max(0, (e.clientY - stageRect.top) / stageRect.height));

    let left = Math.min(drawOriginNormX, curX);
    let top = Math.min(drawOriginNormY, curY);
    let width = Math.max(MIN_CROP_SIZE, Math.abs(curX - drawOriginNormX));
    let height = Math.max(MIN_CROP_SIZE, Math.abs(curY - drawOriginNormY));

    const lockedNorm = getEffectiveNormAspect(e.shiftKey, crop);
    if (lockedNorm) {
      height = width / lockedNorm;
      if (curY < drawOriginNormY) {
        top = Math.max(0, drawOriginNormY - height);
      }
      if (top + height > 1) {
        height = 1 - top;
        width = height * lockedNorm;
      }
    }

    if (curX < drawOriginNormX) {
      left = Math.max(0, drawOriginNormX - width);
    }

    crop = clampCropRect({ x: left, y: top, width, height });
    syncLayout();
  });

  const endStageDraw = (e: PointerEvent) => {
    if (!drawingNew) return;
    drawingNew = false;
    if (stage.hasPointerCapture(e.pointerId)) {
      stage.releasePointerCapture(e.pointerId);
    }
    clearSuppressTimer = window.setTimeout(() => {
      suppressBackdropClick = false;
      clearSuppressTimer = undefined;
    }, 0);
  };

  stage.addEventListener('pointerup', endStageDraw);
  stage.addEventListener('pointercancel', endStageDraw);

  function launchPiPFromGesture(): void {
    const finalCrop = clampCropRect(crop);
    options.onCropCommitted?.(finalCrop);
    teardown();

    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }

    const launchDocument = () =>
      openDocumentPiP(video, finalCrop, {
        hostname,
        onCropChange: (updated) => options.onCropCommitted?.(updated),
        onRequestRecrop: (v, latestCrop) => {
          openCropOverlay(v, {
            initialCrop: latestCrop,
            hostname,
            onCropCommitted: options.onCropCommitted,
          });
        },
      });

    if (preferredPipMode === 'native') {
      void launchCanvasOrNativePiP(video, finalCrop, {
        onDrmFallback: () => {
          if (!isDocumentPiPSupported()) {
            return Promise.reject(new Error('Document PiP unavailable'));
          }
          return launchDocument();
        },
      }).catch(() => {
        showPageToast('Could not open Picture-in-Picture for this video.');
      });
    } else if (isDocumentPiPSupported()) {
      void launchDocument().catch(() => {
        void launchCanvasOrNativePiP(video, finalCrop).catch(() => {
          showPageToast('Could not open Picture-in-Picture for this video.');
        });
      });
    } else {
      void launchCanvasOrNativePiP(video, finalCrop).catch(() => {
        showPageToast('Could not open Picture-in-Picture for this video.');
      });
    }
  }

  function submitSaveSlot(): void {
    const name = saveInput.value.trim();
    if (!name || !hostname) return;
    const toSave = clampCropRect(crop);
    saveForm.classList.add('hidden');
    saveToggleBtn.classList.remove('hidden');
    saveInput.value = '';
    void saveNamedPresetForHost(hostname, name, toSave).then((updated) => {
      if (!closed) {
        renderSavedSlots(updated);
        syncLayout(true);
      }
    });
  }

  saveInput.addEventListener('keydown', (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      submitSaveSlot();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      saveForm.classList.add('hidden');
      saveToggleBtn.classList.remove('hidden');
    }
  });

  toolbar.addEventListener('click', (e: MouseEvent) => {
    e.stopPropagation();
    const target = (e.target as HTMLElement).closest('button') as HTMLButtonElement | null;
    if (!target) return;

    const preset = target.dataset.preset as CropPresetId | undefined;
    if (preset) {
      const { vw, vh } = getVideoDims();
      crop = makePresetCrop(preset, vw, vh);
      activePreset = preset;
      if (aspectLocked) {
        lockedPixelAspect = getCropPixelAspect(crop, vw, vh);
      }
      syncLayout(true);
      return;
    }

    switch (target.dataset.action) {
      case 'toggle-lock': {
        aspectLocked = !aspectLocked;
        if (aspectLocked) {
          const { vw, vh } = getVideoDims();
          lockedPixelAspect = getCropPixelAspect(crop, vw, vh);
        } else {
          lockedPixelAspect = null;
        }
        updateLockUI();
        syncLayout(true);
        break;
      }
      case 'open-save':
        saveToggleBtn.classList.add('hidden');
        saveForm.classList.remove('hidden');
        saveInput.focus();
        syncLayout(true);
        break;
      case 'confirm-save':
        submitSaveSlot();
        break;
      case 'launch':
        launchPiPFromGesture();
        break;
      case 'cancel':
        teardown();
        options.onCancel?.();
        break;
    }
  });

  backdrop.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.target === backdrop) {
      suppressBackdropClick = false;
    }
  });

  backdrop.addEventListener('click', (e: MouseEvent) => {
    if (suppressBackdropClick) {
      suppressBackdropClick = false;
      return;
    }
    if (e.target === backdrop) {
      teardown();
      options.onCancel?.();
    }
  });

  function onKeyDown(e: KeyboardEvent): void {
    const activeInSaveInput = shadow.activeElement === saveInput;
    if (activeInSaveInput) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      teardown();
      options.onCancel?.();
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      launchPiPFromGesture();
      return;
    }

    if (e.key.toLowerCase() === 'l') {
      e.preventDefault();
      e.stopPropagation();
      aspectLocked = !aspectLocked;
      if (aspectLocked) {
        const { vw, vh } = getVideoDims();
        lockedPixelAspect = getCropPixelAspect(crop, vw, vh);
      } else {
        lockedPixelAspect = null;
      }
      updateLockUI();
      syncLayout(true);
      return;
    }

    if (e.key.startsWith('Arrow')) {
      e.preventDefault();
      e.stopPropagation();
      const dirMap = {
        ArrowLeft: 'left',
        ArrowRight: 'right',
        ArrowUp: 'up',
        ArrowDown: 'down',
      } as const;
      const dir = dirMap[e.key as keyof typeof dirMap];
      if (dir) {
        const step = e.altKey ? 0.004 : 0.02;
        const lockedNorm = aspectLocked
          ? getEffectiveNormAspect(false, crop)
          : null;
        crop = nudgeCropRect(crop, dir, step, e.shiftKey, lockedNorm);
        activePreset = null;
        syncLayout(true);
      }
      return;
    }

    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      e.stopPropagation();
    }
  }

  window.addEventListener('keydown', onKeyDown, true);

  function teardown(): void {
    if (closed) return;
    closed = true;
    if (clearSuppressTimer !== undefined) {
      window.clearTimeout(clearSuppressTimer);
      clearSuppressTimer = undefined;
    }
    window.cancelAnimationFrame(rafId);
    window.removeEventListener('keydown', onKeyDown, true);
    try {
      (host as HTMLElement & { hidePopover?: () => void }).hidePopover?.();
    } catch {
      // Ignore if not open in Top Layer
    }
    host.remove();
    if (cleanupActiveOverlay === teardown) {
      cleanupActiveOverlay = null;
    }
  }

  cleanupActiveOverlay = teardown;
  updateLockUI();
  syncLayout(true);
  rafId = window.requestAnimationFrame(loopTrack);
}
