import { clampCropRect, computeCanvasSourceRect } from '../shared/cropMath';
import type { CropRect } from '../shared/types';
import { mountPiPPlaceholder, type PiPPlaceholderHandle } from './pipPlaceholder';

export interface CanvasPiPSession {
  close: () => Promise<void>;
  updateCrop: (nextCrop: CropRect) => void;
  video: HTMLVideoElement;
  getCrop: () => CropRect;
}

export interface CanvasPiPOptions {
  onDrmFallback?: () => Promise<void>;
}

let activeCanvasSession: CanvasPiPSession | null = null;
let canvasLaunchGeneration = 0;

export function getActiveCanvasPiPState(): {
  video: HTMLVideoElement;
  crop: CropRect;
} | null {
  if (!activeCanvasSession) return null;
  return {
    video: activeCanvasSession.video,
    crop: activeCanvasSession.getCrop(),
  };
}

export function updateActiveCanvasPiPCrop(nextCrop: CropRect): boolean {
  if (!activeCanvasSession) return false;
  activeCanvasSession.updateCrop(nextCrop);
  return true;
}

function canReadVideoPixels(video: HTMLVideoElement): boolean {
  if (video.mediaKeys != null) {
    return false;
  }
  try {
    const testCanvas = document.createElement('canvas');
    testCanvas.width = 2;
    testCanvas.height = 2;
    const ctx = testCanvas.getContext('2d');
    if (!ctx) return false;
    ctx.drawImage(video, 0, 0, 2, 2);
    ctx.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

export function showPageToast(message: string): void {
  const existing = document.getElementById('croppip-toast');
  existing?.remove();

  const toast = document.createElement('div');
  toast.id = 'croppip-toast';
  toast.textContent = message;
  toast.style.cssText = [
    'position: fixed',
    'bottom: 26px',
    'left: 50%',
    'transform: translateX(-50%)',
    'z-index: 2147483647',
    'background: rgba(24, 24, 26, 0.82)',
    'backdrop-filter: blur(28px) saturate(180%)',
    '-webkit-backdrop-filter: blur(28px) saturate(180%)',
    'color: rgba(255, 255, 255, 0.94)',
    'border: 1px solid rgba(255, 255, 255, 0.14)',
    'border-radius: 9999px',
    'padding: 9px 16px',
    'font: 500 12.5px/1.35 -apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif',
    'box-shadow: 0 16px 36px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.12)',
    'pointer-events: none',
  ].join(';');

  (document.body ?? document.documentElement).appendChild(toast);
  window.setTimeout(() => toast.remove(), 4200);
}

async function requestNativePiP(video: HTMLVideoElement): Promise<void> {
  if ((video as HTMLVideoElement & { disablePictureInPicture?: boolean }).disablePictureInPicture) {
    showPageToast('This video disables Picture-in-Picture.');
    return;
  }
  try {
    if (document.pictureInPictureElement === video) {
      await document.exitPictureInPicture();
    } else {
      await video.requestPictureInPicture();
    }
  } catch {
    showPageToast('Picture-in-Picture could not be opened for this video.');
  }
}

/**
 * Fallback PiP launcher for cross-origin iframes where Document PiP is unavailable.
 * Attempts Canvas captureStream cropping with Play/Pause sync, MediaSession controls,
 * and CPU-saving pause throttling; falls back to native PiP if DRM/CORS tainted.
 */
export async function launchCanvasOrNativePiP(
  video: HTMLVideoElement,
  crop: CropRect,
  options: CanvasPiPOptions = {},
): Promise<void> {
  const gen = ++canvasLaunchGeneration;

  if (activeCanvasSession) {
    await activeCanvasSession.close();
    activeCanvasSession = null;
  }
  if (gen !== canvasLaunchGeneration) return;

  let normCrop = clampCropRect(crop);
  const readable = canReadVideoPixels(video);

  if (!readable || typeof HTMLCanvasElement.prototype.captureStream !== 'function') {
    if (!readable && options.onDrmFallback) {
      try {
        await options.onDrmFallback();
        return;
      } catch {
        // Fall through to standard native PiP
      }
    }
    showPageToast(
      'DRM/protected stream blocks frame cropping — opening standard Picture-in-Picture.',
    );
    await requestNativePiP(video);
    return;
  }

  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const computeOutSize = (c: CropRect, w: number, h: number) => {
    const src = computeCanvasSourceRect(c, w, h);
    const maxOut = 1280;
    const sc = Math.min(1, maxOut / Math.max(src.sw, src.sh));
    return {
      outW: Math.max(2, Math.round(src.sw * sc)),
      outH: Math.max(2, Math.round(src.sh * sc)),
    };
  };
  let { outW, outH } = computeOutSize(normCrop, vw, vh);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    await requestNativePiP(video);
    return;
  }

  let lastW = vw;
  let lastH = vh;

  const syncPositionState = () => {
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.mediaSession?.setPositionState === 'function' &&
      Number.isFinite(video.duration) &&
      video.duration > 0
    ) {
      try {
        navigator.mediaSession.setPositionState({
          duration: video.duration,
          playbackRate: video.playbackRate || 1,
          position: Math.min(video.duration, Math.max(0, video.currentTime || 0)),
        });
      } catch {
        // Ignore unsupported position state updates
      }
    }
  };

  const renderOnce = (): 'ok' | 'skip' | 'tainted' => {
    if (video.videoWidth <= 0 || video.videoHeight <= 0 || video.readyState < 2) {
      return 'skip';
    }
    lastW = video.videoWidth;
    lastH = video.videoHeight;
    const { sx, sy, sw, sh } = computeCanvasSourceRect(normCrop, lastW, lastH);
    try {
      ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);
      return 'ok';
    } catch (err) {
      if (err instanceof DOMException && err.name === 'SecurityError') {
        return 'tainted';
      }
      return 'skip';
    }
  };

  if (renderOnce() === 'tainted') {
    await requestNativePiP(video);
    return;
  }

  const stream = canvas.captureStream(60);
  const proxyVideo = document.createElement('video');
  proxyVideo.setAttribute('data-croppip-proxy', 'true');
  proxyVideo.muted = true;
  proxyVideo.playsInline = true;
  proxyVideo.srcObject = stream;
  proxyVideo.style.cssText =
    'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px;top:-9999px;';
  (document.body ?? document.documentElement).appendChild(proxyVideo);

  let stopped = false;
  let rafId = 0;
  let rvfcId = 0;
  let loopActive = false;
  let syncingPlayback = false;
  let placeholderHandle: PiPPlaceholderHandle | null = null;
  const originalVideoCss = video.style.cssText;

  type RVFCVideo = HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
    cancelVideoFrameCallback?: (handle: number) => void;
  };
  const rvfcVideo = video as RVFCVideo;

  const cancelScheduled = () => {
    loopActive = false;
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (rvfcId && typeof rvfcVideo.cancelVideoFrameCallback === 'function') {
      rvfcVideo.cancelVideoFrameCallback(rvfcId);
      rvfcId = 0;
    }
  };

  const scheduleNext = () => {
    if (stopped || (video.paused && !video.ended)) {
      loopActive = false;
      return;
    }
    loopActive = true;
    if (typeof rvfcVideo.requestVideoFrameCallback === 'function') {
      rvfcId = rvfcVideo.requestVideoFrameCallback(drawFrame);
    } else {
      rafId = window.requestAnimationFrame(drawFrame);
    }
  };

  let emptiedTimer: number | undefined;

  const drawFrame = () => {
    if (stopped) return;
    const status = renderOnce();
    if (status === 'tainted') {
      void cleanup();
      return;
    }
    scheduleNext();
  };

  // Sync play/pause between native PiP proxyVideo and source <iframe> video
  const onProxyPlay = () => {
    if (stopped || syncingPlayback) return;
    if (video.paused) {
      syncingPlayback = true;
      void video.play().catch(() => {}).finally(() => {
        syncingPlayback = false;
      });
    }
    if (!loopActive) drawFrame();
  };

  const onProxyPause = () => {
    if (stopped || syncingPlayback) return;
    if (!video.paused) {
      syncingPlayback = true;
      video.pause();
      syncingPlayback = false;
    }
    cancelScheduled();
  };

  const onSourcePlay = () => {
    if (stopped) return;
    if (!syncingPlayback && proxyVideo.paused) {
      syncingPlayback = true;
      void proxyVideo.play().catch(() => {}).finally(() => {
        syncingPlayback = false;
      });
    }
    if (!loopActive) drawFrame();
  };

  const onSourcePause = () => {
    if (stopped) return;
    cancelScheduled();
    if (!syncingPlayback && !proxyVideo.paused) {
      syncingPlayback = true;
      proxyVideo.pause();
      syncingPlayback = false;
    }
  };

  const onSourceSeeked = () => {
    if (!stopped) {
      renderOnce();
      syncPositionState();
    }
  };

  const onSourceReady = () => {
    if (stopped) return;
    if (emptiedTimer !== undefined) {
      window.clearTimeout(emptiedTimer);
      emptiedTimer = undefined;
    }
    renderOnce();
    syncPositionState();
    if (!video.paused && !loopActive) {
      drawFrame();
    }
  };

  const onSourceEmptied = () => {
    if (stopped) return;
    if (emptiedTimer !== undefined) window.clearTimeout(emptiedTimer);
    // Allow quality/source reload transitions to recover without killing PiP immediately
    emptiedTimer = window.setTimeout(() => {
      emptiedTimer = undefined;
      if (!stopped && !video.isConnected) {
        void cleanup();
      }
    }, 1500);
  };

  proxyVideo.addEventListener('play', onProxyPlay);
  proxyVideo.addEventListener('pause', onProxyPause);
  video.addEventListener('play', onSourcePlay);
  video.addEventListener('pause', onSourcePause);
  video.addEventListener('seeked', onSourceSeeked);
  video.addEventListener('resize', onSourceReady);
  video.addEventListener('loadeddata', onSourceReady);
  video.addEventListener('timeupdate', syncPositionState);
  video.addEventListener('ratechange', syncPositionState);
  video.addEventListener('emptied', onSourceEmptied);

  // Wire MediaSession action handlers so native PiP transport controls drive source video
  const registeredActions: MediaSessionAction[] = [];
  if (typeof navigator !== 'undefined' && navigator.mediaSession?.setActionHandler) {
    const bindAction = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler,
    ) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
        registeredActions.push(action);
      } catch {
        // Unsupported action in current Chromium build
      }
    };

    bindAction('play', () => {
      void video.play().catch(() => {});
      void proxyVideo.play().catch(() => {});
      if (!loopActive) drawFrame();
    });
    bindAction('pause', () => {
      video.pause();
      proxyVideo.pause();
      cancelScheduled();
    });
    bindAction('seekbackward', (details) => {
      const offset = details.seekOffset ?? 10;
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      video.currentTime = Math.max(0, cur - offset);
      renderOnce();
    });
    bindAction('seekforward', (details) => {
      const offset = details.seekOffset ?? 10;
      const cur = Number.isFinite(video.currentTime) ? video.currentTime : 0;
      if (Number.isFinite(video.duration)) {
        video.currentTime = Math.min(video.duration, cur + offset);
      } else {
        video.currentTime = cur + offset;
      }
      renderOnce();
    });
    bindAction('seekto', (details) => {
      if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
        video.currentTime = Math.max(0, details.seekTime);
        renderOnce();
      }
    });
  }

  const cleanup = async () => {
    if (stopped) return;
    stopped = true;
    cancelScheduled();
    if (emptiedTimer !== undefined) {
      window.clearTimeout(emptiedTimer);
      emptiedTimer = undefined;
    }

    proxyVideo.removeEventListener('play', onProxyPlay);
    proxyVideo.removeEventListener('pause', onProxyPause);
    video.removeEventListener('play', onSourcePlay);
    video.removeEventListener('pause', onSourcePause);
    video.removeEventListener('seeked', onSourceSeeked);
    video.removeEventListener('resize', onSourceReady);
    video.removeEventListener('loadeddata', onSourceReady);
    video.removeEventListener('timeupdate', syncPositionState);
    video.removeEventListener('ratechange', syncPositionState);
    video.removeEventListener('emptied', onSourceEmptied);

    if (typeof navigator !== 'undefined' && navigator.mediaSession?.setActionHandler) {
      for (const action of registeredActions) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          // Ignore cleanup errors
        }
      }
    }

    placeholderHandle?.restore();
    placeholderHandle = null;
    video.style.cssText = originalVideoCss;
    video.removeAttribute('data-croppip-canvas-active');
    for (const track of stream.getTracks()) {
      track.stop();
    }
    if (document.pictureInPictureElement === proxyVideo) {
      try {
        await document.exitPictureInPicture();
      } catch {
        // Ignore if already exited
      }
    }
    proxyVideo.srcObject = null;
    proxyVideo.remove();
    if (activeCanvasSession === session) {
      activeCanvasSession = null;
    }
  };

  const session: CanvasPiPSession = {
    close: cleanup,
    video,
    getCrop: () => ({ ...normCrop }),
    updateCrop: (nextCrop: CropRect) => {
      if (stopped) return;
      normCrop = clampCropRect(nextCrop);
      const cw = video.videoWidth || lastW;
      const ch = video.videoHeight || lastH;
      const nextOut = computeOutSize(normCrop, cw, ch);
      outW = nextOut.outW;
      outH = nextOut.outH;
      if (canvas.width !== outW || canvas.height !== outH) {
        canvas.width = outW;
        canvas.height = outH;
      }
      renderOnce();
    },
  };
  activeCanvasSession = session;
  video.setAttribute('data-croppip-canvas-active', 'true');
  syncPositionState();

  proxyVideo.addEventListener('leavepictureinpicture', () => {
    void cleanup();
  });

  try {
    if (!video.paused) {
      await proxyVideo.play();
      drawFrame();
    } else {
      // Keep canvas frame rendered while paused without burning 60fps CPU
      renderOnce();
    }
    if (gen !== canvasLaunchGeneration) {
      await cleanup();
      return;
    }
    await proxyVideo.requestPictureInPicture();
    if (gen !== canvasLaunchGeneration) {
      await cleanup();
      return;
    }
    placeholderHandle = mountPiPPlaceholder(video, {
      insertBeforeVideo: true,
      onReturnToTab: () => {
        void cleanup();
      },
    });
    video.style.setProperty('visibility', 'hidden', 'important');
    video.style.setProperty('opacity', '0', 'important');
  } catch {
    await cleanup();
    await requestNativePiP(video);
  }
}

export async function closeActiveCanvasPiP(): Promise<void> {
  canvasLaunchGeneration++;
  if (activeCanvasSession) {
    await activeCanvasSession.close();
    activeCanvasSession = null;
  }
  if (document.pictureInPictureElement) {
    try {
      await document.exitPictureInPicture();
    } catch {
      // Ignore if native PiP already closed
    }
  }
}
