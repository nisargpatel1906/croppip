import type { CropPresetId, CropRect, StageViewTransforms, VideoTransform } from './types';

export const MIN_CROP_SIZE = 0.08;
export const FULL_CROP: CropRect = { x: 0, y: 0, width: 1, height: 1 };

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Clamps and normalizes a CropRect so width/height stay within [MIN_CROP_SIZE, 1]
 * and the box never exceeds [0, 1] bounds.
 */
export function clampCropRect(rect: CropRect): CropRect {
  const width = clamp(
    Number.isFinite(rect.width) ? rect.width : 1,
    MIN_CROP_SIZE,
    1,
  );
  const height = clamp(
    Number.isFinite(rect.height) ? rect.height : 1,
    MIN_CROP_SIZE,
    1,
  );
  const x = clamp(Number.isFinite(rect.x) ? rect.x : 0, 0, 1 - width);
  const y = clamp(Number.isFinite(rect.y) ? rect.y : 0, 0, 1 - height);

  return { x, y, width, height };
}

/**
 * Checks whether a crop rectangle effectively covers the full frame.
 */
export function isFullCrop(crop: CropRect, epsilon = 0.002): boolean {
  return (
    crop.x <= epsilon &&
    crop.y <= epsilon &&
    crop.width >= 1 - epsilon &&
    crop.height >= 1 - epsilon
  );
}

/**
 * Computes the normalized (width / height) ratio for a target pixel aspect ratio
 * on a video of intrinsic dimensions (videoWidth, videoHeight).
 */
export function pixelAspectToNormAspect(
  pixelAspect: number,
  videoWidth: number,
  videoHeight: number,
): number {
  const safeW = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 1920;
  const safeH = Number.isFinite(videoHeight) && videoHeight > 0 ? videoHeight : 1080;
  const videoAspect = safeW / safeH;
  return pixelAspect / videoAspect;
}

/**
 * Returns the pixel aspect ratio (cropPxW / cropPxH) of a CropRect.
 */
export function getCropPixelAspect(
  crop: CropRect,
  videoWidth: number,
  videoHeight: number,
): number {
  const safeW = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 1920;
  const safeH = Number.isFinite(videoHeight) && videoHeight > 0 ? videoHeight : 1080;
  const norm = clampCropRect(crop);
  return (norm.width * safeW) / (norm.height * safeH);
}

function makeCenteredAspectCrop(
  targetAspect: number,
  videoWidth: number,
  videoHeight: number,
): CropRect {
  const safeW = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 1920;
  const safeH = Number.isFinite(videoHeight) && videoHeight > 0 ? videoHeight : 1080;
  const videoAspect = safeW / safeH;

  let width = 1;
  let height = 1;

  if (videoAspect > targetAspect) {
    width = targetAspect / videoAspect;
    height = 1;
  } else {
    width = 1;
    height = videoAspect / targetAspect;
  }

  return clampCropRect({
    x: (1 - width) / 2,
    y: (1 - height) / 2,
    width,
    height,
  });
}

/**
 * Builds a CropRect for a named preset given intrinsic video dimensions.
 */
export function makePresetCrop(
  preset: CropPresetId,
  videoWidth: number,
  videoHeight: number,
): CropRect {
  const hasValidDims =
    Number.isFinite(videoWidth) &&
    Number.isFinite(videoHeight) &&
    videoWidth > 0 &&
    videoHeight > 0;

  if (preset === 'full') {
    return { ...FULL_CROP };
  }
  if (preset === 'center-zoom-50') {
    return { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  }
  if (preset === 'left-half') {
    return { x: 0, y: 0, width: 0.5, height: 1 };
  }
  if (preset === 'right-half') {
    return { x: 0.5, y: 0, width: 0.5, height: 1 };
  }
  if (!hasValidDims) {
    return { ...FULL_CROP };
  }

  const targetAspect =
    preset === 'center-square'
      ? 1
      : preset === 'center-vertical'
        ? 9 / 16
        : preset === 'center-4-3'
          ? 4 / 3
          : 16 / 9; // ultrawide-16-9

  return makeCenteredAspectCrop(targetAspect, videoWidth, videoHeight);
}

/**
 * Resizes a CropRect from a drag handle, optionally locking normalized aspect ratio
 * (normAspect = crop.width / crop.height) cleanly within [0, 1] bounds.
 */
export function resizeCropRect(
  startCrop: CropRect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  lockedNormAspect?: number | null,
): CropRect {
  const s = clampCropRect(startCrop);

  if (!lockedNormAspect || !Number.isFinite(lockedNormAspect) || lockedNormAspect <= 0) {
    let left = s.x;
    let top = s.y;
    let right = s.x + s.width;
    let bottom = s.y + s.height;

    if (handle.includes('w')) {
      left = Math.min(right - MIN_CROP_SIZE, Math.max(0, s.x + dx));
    }
    if (handle.includes('e')) {
      right = Math.max(left + MIN_CROP_SIZE, Math.min(1, s.x + s.width + dx));
    }
    if (handle.includes('n')) {
      top = Math.min(bottom - MIN_CROP_SIZE, Math.max(0, s.y + dy));
    }
    if (handle.includes('s')) {
      bottom = Math.max(top + MIN_CROP_SIZE, Math.min(1, s.y + s.height + dy));
    }

    return clampCropRect({
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    });
  }

  const ratio = lockedNormAspect;
  const minW = Math.max(MIN_CROP_SIZE, MIN_CROP_SIZE * ratio);
  const minH = minW / ratio;

  // Single-edge handle with locked aspect: anchor opposite edge, expand/shrink symmetrically on cross-axis
  if (handle === 'e' || handle === 'w') {
    const anchorX = handle === 'e' ? s.x : s.x + s.width;
    const rawW = handle === 'e' ? s.width + dx : s.width - dx;
    const maxWFromAnchor = handle === 'e' ? 1 - anchorX : anchorX;
    const maxW = Math.min(maxWFromAnchor, ratio);
    const w = clamp(rawW, minW, Math.max(minW, maxW));
    const h = w / ratio;
    const x = handle === 'e' ? anchorX : anchorX - w;
    const centerY = s.y + s.height / 2;
    const y = clamp(centerY - h / 2, 0, 1 - h);
    return clampCropRect({ x, y, width: w, height: h });
  }

  if (handle === 'n' || handle === 's') {
    const anchorY = handle === 's' ? s.y : s.y + s.height;
    const rawH = handle === 's' ? s.height + dy : s.height - dy;
    const maxHFromAnchor = handle === 's' ? 1 - anchorY : anchorY;
    const maxH = Math.min(maxHFromAnchor, 1 / ratio);
    const h = clamp(rawH, minH, Math.max(minH, maxH));
    const w = h * ratio;
    const y = handle === 's' ? anchorY : anchorY - h;
    const centerX = s.x + s.width / 2;
    const x = clamp(centerX - w / 2, 0, 1 - w);
    return clampCropRect({ x, y, width: w, height: h });
  }

  // Corner handles: anchor opposite corner strictly
  const anchorX = handle.includes('w') ? s.x + s.width : s.x;
  const anchorY = handle.includes('n') ? s.y + s.height : s.y;
  const maxW = handle.includes('w') ? anchorX : 1 - anchorX;
  const maxH = handle.includes('n') ? anchorY : 1 - anchorY;
  const maxBoundW = Math.min(maxW, maxH * ratio);

  const candW = handle.includes('w') ? s.width - dx : s.width + dx;
  const candH = handle.includes('n') ? s.height - dy : s.height + dy;

  const useWidthDriver = Math.abs(dx) >= Math.abs(dy) * ratio;
  const desiredW = useWidthDriver ? candW : candH * ratio;
  const w = clamp(desiredW, minW, Math.max(minW, maxBoundW));
  const h = w / ratio;

  const x = handle.includes('w') ? anchorX - w : anchorX;
  const y = handle.includes('n') ? anchorY - h : anchorY;

  return clampCropRect({ x, y, width: w, height: h });
}

/**
 * Nudges or resizes a CropRect by normalized keyboard step deltas.
 */
export function nudgeCropRect(
  crop: CropRect,
  direction: 'left' | 'right' | 'up' | 'down',
  step: number,
  resize = false,
  lockedNormAspect?: number | null,
): CropRect {
  const c = clampCropRect(crop);
  const dx = direction === 'left' ? -step : direction === 'right' ? step : 0;
  const dy = direction === 'up' ? -step : direction === 'down' ? step : 0;

  if (!resize) {
    return {
      x: clamp(c.x + dx, 0, 1 - c.width),
      y: clamp(c.y + dy, 0, 1 - c.height),
      width: c.width,
      height: c.height,
    };
  }

  const handle: ResizeHandle =
    direction === 'left' || direction === 'right' ? 'e' : 's';
  return resizeCropRect(c, handle, dx, dy, lockedNormAspect);
}

/**
 * Computes initial Document PiP window dimensions matching the cropped aspect ratio
 * (accounting for 90° / 270° rotation if applied).
 */
export function computePiPWindowSize(
  crop: CropRect,
  videoWidth: number,
  videoHeight: number,
  maxDimension = 480,
  minDimension = 220,
  rotateDeg: 0 | 90 | 180 | 270 = 0,
): { width: number; height: number } {
  const safeW = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 1920;
  const safeH = Number.isFinite(videoHeight) && videoHeight > 0 ? videoHeight : 1080;
  const norm = clampCropRect(crop);

  const rawCropW = norm.width * safeW;
  const rawCropH = norm.height * safeH;
  const swapped = rotateDeg === 90 || rotateDeg === 270;
  const cropPxW = swapped ? rawCropH : rawCropW;
  const cropPxH = swapped ? rawCropW : rawCropH;
  const aspect = cropPxW / cropPxH;

  let width: number;
  let height: number;

  if (aspect >= 1) {
    width = maxDimension;
    height = Math.round(maxDimension / aspect);
    if (height < minDimension) {
      height = minDimension;
    }
  } else {
    height = maxDimension;
    width = Math.round(maxDimension * aspect);
    if (width < minDimension) {
      width = minDimension;
    }
  }

  return { width, height };
}

/**
 * Computes exact CSS pixel sizing, offset, and center-anchored Flip/Rotate transforms
 * for a reparented <video> inside an overflow-hidden stage of size (stageWidth, stageHeight).
 */
export function computeVideoTransform(
  crop: CropRect,
  videoWidth: number,
  videoHeight: number,
  stageWidth: number,
  stageHeight: number,
  viewTransforms: Partial<StageViewTransforms> = {},
): VideoTransform {
  const safeW = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 1920;
  const safeH = Number.isFinite(videoHeight) && videoHeight > 0 ? videoHeight : 1080;
  const safeStageW = Math.max(1, Number.isFinite(stageWidth) ? stageWidth : 1);
  const safeStageH = Math.max(1, Number.isFinite(stageHeight) ? stageHeight : 1);
  const norm = clampCropRect(crop);

  const rotateDeg = viewTransforms.rotateDeg ?? 0;
  const flipX = Boolean(viewTransforms.flipX);
  const swapped = rotateDeg === 90 || rotateDeg === 270;

  const cropPxW = norm.width * safeW;
  const cropPxH = norm.height * safeH;
  const dispCropW = swapped ? cropPxH : cropPxW;
  const dispCropH = swapped ? cropPxW : cropPxH;

  const scale = Math.min(safeStageW / dispCropW, safeStageH / dispCropH);

  const width = safeW * scale;
  const height = safeH * scale;

  const originX = (norm.x + norm.width / 2) * width;
  const originY = (norm.y + norm.height / 2) * height;

  const left = safeStageW / 2 - originX;
  const top = safeStageH / 2 - originY;

  return { width, height, left, top, scale, originX, originY, rotateDeg, flipX };
}

/**
 * Zooms a CropRect by a multiplicative factor around a normalized anchor point
 * within the current crop, preserving aspect ratio on both zoom-in and zoom-out.
 */
export function zoomCropRect(
  crop: CropRect,
  zoomMultiplier: number,
  anchorX = 0.5,
  anchorY = 0.5,
  preserveAspect = true,
): CropRect {
  const current = clampCropRect(crop);
  const rawFactor =
    Number.isFinite(zoomMultiplier) && zoomMultiplier > 0 ? zoomMultiplier : 1;
  const maxFactorIn = Math.min(
    current.width / MIN_CROP_SIZE,
    current.height / MIN_CROP_SIZE,
  );
  const minFactorOut = preserveAspect
    ? Math.max(current.width, current.height)
    : 0.1;

  const factor =
    rawFactor > 1
      ? Math.min(rawFactor, Math.max(1, maxFactorIn))
      : Math.max(rawFactor, Math.min(1, minFactorOut));

  const nextWidth = clamp(current.width / factor, MIN_CROP_SIZE, 1);
  const nextHeight = clamp(current.height / factor, MIN_CROP_SIZE, 1);

  const focusX = current.x + current.width * clamp(anchorX, 0, 1);
  const focusY = current.y + current.height * clamp(anchorY, 0, 1);

  return clampCropRect({
    x: focusX - nextWidth * clamp(anchorX, 0, 1),
    y: focusY - nextHeight * clamp(anchorY, 0, 1),
    width: nextWidth,
    height: nextHeight,
  });
}

/**
 * Pans a CropRect by pixel drag deltas relative to the rendered full video dimensions,
 * accounting for active Flip/Rotate stage transforms so dragging follows screen motion.
 */
export function panCropRect(
  crop: CropRect,
  dxPx: number,
  dyPx: number,
  renderedVideoWidth: number,
  renderedVideoHeight: number,
  viewTransforms: Partial<StageViewTransforms> = {},
): CropRect {
  const current = clampCropRect(crop);
  if (renderedVideoWidth <= 0 || renderedVideoHeight <= 0) {
    return current;
  }

  const rotateDeg = viewTransforms.rotateDeg ?? 0;
  const flipX = Boolean(viewTransforms.flipX);

  // Map screen drag delta back into source video coordinate space
  let vDx = flipX ? -dxPx : dxPx;
  let vDy = dyPx;

  if (rotateDeg === 90) {
    const tmp = vDx;
    vDx = vDy;
    vDy = -tmp;
  } else if (rotateDeg === 180) {
    vDx = -vDx;
    vDy = -vDy;
  } else if (rotateDeg === 270) {
    const tmp = vDx;
    vDx = -vDy;
    vDy = tmp;
  }

  const dxNorm = -vDx / renderedVideoWidth;
  const dyNorm = -vDy / renderedVideoHeight;

  return {
    x: clamp(current.x + dxNorm, 0, 1 - current.width),
    y: clamp(current.y + dyNorm, 0, 1 - current.height),
    width: current.width,
    height: current.height,
  };
}

/**
 * Converts normalized CropRect into integer source pixel coordinates for canvas drawImage.
 */
export function computeCanvasSourceRect(
  crop: CropRect,
  videoWidth: number,
  videoHeight: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const safeW = Math.max(
    1,
    Math.round(Number.isFinite(videoWidth) ? videoWidth : 1),
  );
  const safeH = Math.max(
    1,
    Math.round(Number.isFinite(videoHeight) ? videoHeight : 1),
  );
  const norm = clampCropRect(crop);

  const sx = Math.min(safeW - 1, Math.round(norm.x * safeW));
  const sy = Math.min(safeH - 1, Math.round(norm.y * safeH));
  const sw = Math.max(1, Math.min(safeW - sx, Math.round(norm.width * safeW)));
  const sh = Math.max(1, Math.min(safeH - sy, Math.round(norm.height * safeH)));

  return { sx, sy, sw, sh };
}
