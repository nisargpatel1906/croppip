import type { VideoSummary } from '../shared/types';

export interface DiscoveredVideo {
  id: string;
  element: HTMLVideoElement;
  score: number;
}

const videoToId = new WeakMap<HTMLVideoElement, string>();
const idToVideo = new Map<string, HTMLVideoElement>();
let nextId = 1;

function getOrAssignId(video: HTMLVideoElement): string {
  const existing = videoToId.get(video);
  if (existing) {
    idToVideo.set(existing, video);
    return existing;
  }
  const id = `v_${nextId++}`;
  videoToId.set(video, id);
  idToVideo.set(id, video);
  return id;
}

/**
 * Recursively collects all <video> elements across the document, open shadow roots,
 * and an active Document Picture-in-Picture window if present.
 */
export function collectVideoElements(
  root: Document | ShadowRoot = document,
): HTMLVideoElement[] {
  const found: HTMLVideoElement[] = [];
  const visitedRoots = new Set<Document | ShadowRoot>();

  function walk(currentRoot: Document | ShadowRoot): void {
    if (visitedRoots.has(currentRoot)) return;
    visitedRoots.add(currentRoot);

    const videos = currentRoot.querySelectorAll('video');
    for (const video of videos) {
      found.push(video);
    }

    const allElements = currentRoot.querySelectorAll('*');
    for (const el of allElements) {
      if (el.shadowRoot) {
        walk(el.shadowRoot);
      }
    }
  }

  walk(root);

  if (root === document) {
    const pipDoc = (
      window as unknown as {
        documentPictureInPicture?: { window?: Window | null };
      }
    ).documentPictureInPicture?.window?.document;
    if (pipDoc && pipDoc !== document) {
      walk(pipDoc);
    }
  }

  return found;
}

function isVideoInPiP(video: HTMLVideoElement): boolean {
  const root = video.getRootNode() as Document | ShadowRoot;
  return (
    video.hasAttribute('data-croppip-active') ||
    video.hasAttribute('data-croppip-canvas-active') ||
    document.pictureInPictureElement === video ||
    ('pictureInPictureElement' in root && root.pictureInPictureElement === video)
  );
}

function hasHiddenOrTransparentAncestor(video: HTMLVideoElement): {
  hidden: boolean;
  dimmedOrNonInteractive: boolean;
} {
  const ownerDoc = video.ownerDocument;
  const view = ownerDoc.defaultView ?? window;
  let dimmedOrNonInteractive = false;
  let cur: Element | null = video;

  while (cur && cur !== ownerDoc.documentElement) {
    const style = view.getComputedStyle(cur);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return { hidden: true, dimmedOrNonInteractive: true };
    }
    const opacity = Number.parseFloat(style.opacity || '1');
    if (opacity === 0) {
      return { hidden: true, dimmedOrNonInteractive: true };
    }
    if (opacity < 0.75 || style.pointerEvents === 'none') {
      dimmedOrNonInteractive = true;
    }
    cur = cur.parentElement;
  }

  return { hidden: false, dimmedOrNonInteractive };
}

export function isVideoCandidate(video: HTMLVideoElement): boolean {
  if (!video.isConnected) return false;
  if (video.hasAttribute('data-croppip-proxy')) return false;

  if (video.hasAttribute('data-croppip-active')) {
    return true;
  }

  if (video.videoWidth <= 0 || video.videoHeight <= 0) return false;

  const { hidden } = hasHiddenOrTransparentAncestor(video);
  if (hidden) return false;

  const rect = video.getBoundingClientRect();
  return rect.width >= 40 && rect.height >= 40;
}

export function scoreVideo(video: HTMLVideoElement): number {
  const rect = video.getBoundingClientRect();
  let score = 0;

  if (isVideoInPiP(video)) {
    score += 500;
  }

  if (!video.paused && !video.ended) {
    score += 1000;
  }

  if (!video.muted && video.volume > 0) {
    score += 200;
  }

  if (!video.hasAttribute('data-croppip-active')) {
    const { dimmedOrNonInteractive } = hasHiddenOrTransparentAncestor(video);
    if (dimmedOrNonInteractive) {
      // Penalize background/ambient-glow/non-interactive overlay videos (e.g. Kick ambient glow)
      score -= 800;
    }
  }

  const area = Math.min(rect.width * rect.height, 2_000_000);
  score += area / 1000;

  const inViewport =
    video.hasAttribute('data-croppip-active') ||
    (rect.bottom > 0 &&
      rect.top < window.innerHeight &&
      rect.right > 0 &&
      rect.left < window.innerWidth);
  if (inViewport) {
    score += 120;
  }

  if (video.duration === Infinity || (Number.isFinite(video.duration) && video.duration > 30)) {
    score += 60;
  }

  if (video.videoWidth >= 640) {
    score += 40;
  }

  return Math.round(score);
}

function pruneDisconnectedVideos(): void {
  for (const [id, el] of idToVideo) {
    if (!el.isConnected) {
      idToVideo.delete(id);
    }
  }
}

export function discoverVideos(
  root: Document | ShadowRoot = document,
): DiscoveredVideo[] {
  pruneDisconnectedVideos();
  const candidates = collectVideoElements(root).filter(isVideoCandidate);
  const discovered = candidates.map((element) => ({
    id: getOrAssignId(element),
    element,
    score: scoreVideo(element),
  }));

  discovered.sort((a, b) => b.score - a.score);
  return discovered;
}

export function getVideoById(id: string): HTMLVideoElement | null {
  pruneDisconnectedVideos();
  const cached = idToVideo.get(id);
  if (cached && cached.isConnected) {
    if (cached.hasAttribute('data-croppip-active')) {
      return cached;
    }
    const rect = cached.getBoundingClientRect();
    if (rect.width >= 40 && rect.height >= 40) {
      return cached;
    }
  }
  const all = discoverVideos();
  return all.find((item) => item.id === id)?.element ?? null;
}

export function getBestVideo(): HTMLVideoElement | null {
  const all = discoverVideos();
  return all[0]?.element ?? null;
}

export function summarizeVideos(frameId = 0): VideoSummary[] {
  const isTopFrame = window === window.top;
  const hostname = (() => {
    try {
      return window.location.hostname || '';
    } catch {
      return '';
    }
  })();
  const supportsDocumentPiP =
    isTopFrame &&
    'documentPictureInPicture' in window &&
    typeof (window as unknown as { documentPictureInPicture?: { requestWindow?: unknown } })
      .documentPictureInPicture?.requestWindow === 'function';

  return discoverVideos().map(({ id, element, score }) => ({
    id,
    frameId,
    isTopFrame,
    hostname,
    inPiP: isVideoInPiP(element),
    videoWidth: element.videoWidth || Math.round(element.getBoundingClientRect().width),
    videoHeight: element.videoHeight || Math.round(element.getBoundingClientRect().height),
    paused: element.paused,
    muted: element.muted,
    duration: Number.isFinite(element.duration) ? element.duration : 0,
    currentTime: Number.isFinite(element.currentTime) ? element.currentTime : 0,
    score,
    supportsDocumentPiP,
  }));
}

export interface RenderedBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Computes the actual rendered picture bounds of a <video> element in viewport
 * coordinates, accounting for object-fit: contain letterboxing.
 */
export function getRenderedVideoRect(video: HTMLVideoElement): RenderedBox {
  const rect = video.getBoundingClientRect();
  const elemW = rect.width;
  const elemH = rect.height;

  if (
    elemW <= 0 ||
    elemH <= 0 ||
    video.videoWidth <= 0 ||
    video.videoHeight <= 0
  ) {
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(1, elemW),
      height: Math.max(1, elemH),
    };
  }

  const style = window.getComputedStyle(video);
  const objectFit = style.objectFit || 'contain';

  if (objectFit === 'fill' || objectFit === 'cover') {
    return {
      left: rect.left,
      top: rect.top,
      width: elemW,
      height: elemH,
    };
  }

  const videoAspect = video.videoWidth / video.videoHeight;
  const elemAspect = elemW / elemH;

  let renderedW = elemW;
  let renderedH = elemH;

  if (objectFit === 'none') {
    renderedW = Math.min(elemW, video.videoWidth);
    renderedH = Math.min(elemH, video.videoHeight);
  } else if (objectFit === 'scale-down') {
    const containW = elemAspect > videoAspect ? elemH * videoAspect : elemW;
    const containH = elemAspect > videoAspect ? elemH : elemW / videoAspect;
    if (video.videoWidth < containW && video.videoHeight < containH) {
      renderedW = video.videoWidth;
      renderedH = video.videoHeight;
    } else {
      renderedW = containW;
      renderedH = containH;
    }
  } else {
    // 'contain' (default for <video>)
    if (elemAspect > videoAspect) {
      renderedH = elemH;
      renderedW = elemH * videoAspect;
    } else {
      renderedW = elemW;
      renderedH = elemW / videoAspect;
    }
  }

  const left = rect.left + (elemW - renderedW) / 2;
  const top = rect.top + (elemH - renderedH) / 2;

  return {
    left,
    top,
    width: Math.max(1, renderedW),
    height: Math.max(1, renderedH),
  };
}
