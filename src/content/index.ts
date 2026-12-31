import { makePresetCrop } from '../shared/cropMath';
import { getSavedCropForHost, saveCropForHost } from '../shared/storage';
import type {
  CropPresetId,
  CropRect,
  ExtensionMessage,
  ScanVideosResponse,
  VideoSummary,
} from '../shared/types';
import {
  closeActiveCanvasPiP,
  getActiveCanvasPiPState,
  updateActiveCanvasPiPCrop,
} from './canvasFallbackPip';
import { closeCropOverlay, openCropOverlay } from './cropOverlay';
import {
  closeActiveDocumentPiP,
  getActiveDocumentPiPState,
} from './documentPip';
import { getBestVideo, getVideoById, summarizeVideos } from './videoFinder';

declare global {
  interface Window {
    __CROPPIP_LOADED__?: boolean;
    __CROPPIP_SCAN__?: () => VideoSummary[];
  }
}

function getPageHostname(): string {
  try {
    return window.location.hostname || '';
  } catch {
    return '';
  }
}

async function resolveInitialCrop(
  video: HTMLVideoElement,
  explicitCrop?: CropRect,
  preset?: CropPresetId,
  activePiPCrop?: CropRect,
): Promise<CropRect | undefined> {
  if (explicitCrop) return explicitCrop;
  if (preset) {
    const vw = video.videoWidth || Math.round(video.getBoundingClientRect().width);
    const vh = video.videoHeight || Math.round(video.getBoundingClientRect().height);
    return makePresetCrop(preset, vw, vh);
  }
  if (activePiPCrop) return activePiPCrop;
  const saved = await getSavedCropForHost(getPageHostname());
  return saved ?? undefined;
}

async function handleOpenCropOverlay(
  videoId?: string,
  explicitCrop?: CropRect,
  preset?: CropPresetId,
): Promise<boolean> {
  const activePiP = getActiveDocumentPiPState();
  const activeCanvas = getActiveCanvasPiPState();
  const video = (videoId ? getVideoById(videoId) : null) ?? getBestVideo();
  if (!video) return false;

  const activeCropForVideo =
    activePiP && activePiP.video === video
      ? activePiP.crop
      : activeCanvas && activeCanvas.video === video
        ? activeCanvas.crop
        : undefined;

  if (activePiP) {
    closeActiveDocumentPiP();
  }
  await closeActiveCanvasPiP();

  const initialCrop = await resolveInitialCrop(
    video,
    explicitCrop,
    preset,
    activeCropForVideo,
  );
  const host = getPageHostname();

  openCropOverlay(video, {
    initialCrop,
    initialPreset: preset,
    hostname: host,
    onCropCommitted: (crop) => {
      void saveCropForHost(host, crop);
    },
  });

  return true;
}

if (!window.__CROPPIP_LOADED__) {
  window.__CROPPIP_LOADED__ = true;
  window.__CROPPIP_SCAN__ = () => summarizeVideos(0);

  chrome.runtime.onMessage.addListener(
    (
      message: ExtensionMessage,
      _sender,
      sendResponse: (response?: unknown) => void,
    ) => {
      switch (message.type) {
        case 'PING':
          sendResponse({ ok: true });
          return false;

        case 'SCAN_VIDEOS': {
          const response: ScanVideosResponse = {
            videos: summarizeVideos(0),
          };
          sendResponse(response);
          return false;
        }

        case 'OPEN_CROP_OVERLAY':
          void handleOpenCropOverlay(
            message.videoId,
            message.initialCrop,
            message.preset,
          ).then((opened) => sendResponse({ opened }));
          return true;

        case 'CLOSE_CROP_OVERLAY':
          closeCropOverlay();
          sendResponse({ closed: true });
          return false;

        case 'RESTORE_PIP':
          closeActiveDocumentPiP();
          void closeActiveCanvasPiP().then(() => sendResponse({ restored: true }));
          return true;

        case 'UPDATE_ACTIVE_CROP': {
          const active = getActiveCanvasPiPState();
          if (!active) {
            sendResponse({ updated: false });
            return false;
          }
          const vw = active.video.videoWidth || Math.round(active.video.getBoundingClientRect().width) || 1280;
          const vh = active.video.videoHeight || Math.round(active.video.getBoundingClientRect().height) || 720;
          const nextCrop =
            message.crop ??
            (message.preset ? makePresetCrop(message.preset, vw, vh) : null);
          if (!nextCrop) {
            sendResponse({ updated: false });
            return false;
          }
          const updated = updateActiveCanvasPiPCrop(nextCrop);
          if (updated) {
            void saveCropForHost(getPageHostname(), nextCrop);
          }
          sendResponse({ updated });
          return false;
        }
      }
    },
  );
}
