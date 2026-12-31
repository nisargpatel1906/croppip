import type { ScanVideosResponse, VideoSummary } from './types';

const FRAME_TIMEOUT_MS = 700;
const SKIP_FRAME_URL_PREFIXES = [
  'about:',
  'chrome://',
  'chrome-extension://',
  'chrome-error://',
  'devtools://',
  'javascript:',
];
const SKIP_FRAME_HOSTS = ['challenges.cloudflare.com'];

function shouldSkipFrameUrl(url: string): boolean {
  if (!url) return true;
  if (SKIP_FRAME_URL_PREFIXES.some((prefix) => url.startsWith(prefix))) {
    return true;
  }
  try {
    const parsed = new URL(url);
    if (SKIP_FRAME_HOSTS.includes(parsed.hostname)) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

async function scanSingleFrame(
  tabId: number,
  frameId: number,
): Promise<VideoSummary[]> {
  try {
    const resp = (await chrome.tabs.sendMessage(
      tabId,
      { type: 'SCAN_VIDEOS' },
      { frameId },
    )) as ScanVideosResponse | undefined;
    if (resp && Array.isArray(resp.videos)) {
      return resp.videos.map((v) => ({ ...v, frameId }));
    }
  } catch {
    // Content script not injected in this frame yet (e.g. tab open before extension install/reload)
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      files: ['content.js'],
    });
    const resp = (await chrome.tabs.sendMessage(
      tabId,
      { type: 'SCAN_VIDEOS' },
      { frameId },
    )) as ScanVideosResponse | undefined;
    if (resp && Array.isArray(resp.videos)) {
      return resp.videos.map((v) => ({ ...v, frameId }));
    }
  } catch {
    // Frame is restricted, sandboxed, or closed; ignore without failing other frames
  }

  return [];
}

/**
 * Fast-path scan of the top-level frame (frameId 0).
 * Never waits on third-party ad/tracker/Cloudflare iframes.
 */
export async function scanTopFrameVideos(tabId: number): Promise<VideoSummary[]> {
  const videos = await withTimeout(scanSingleFrame(tabId, 0), 1500, []);
  videos.sort((a, b) => b.score - a.score);
  return videos;
}

/**
 * Scans eligible non-top subframes independently with a strict timeout so a single
 * stalled or restricted iframe (ads, Cloudflare Turnstile, etc.) cannot hang or fail the scan.
 */
export async function scanSubframeVideos(tabId: number): Promise<VideoSummary[]> {
  let frameIds: number[] = [];

  if (chrome.webNavigation?.getAllFrames) {
    try {
      const frames = await chrome.webNavigation.getAllFrames({ tabId });
      if (frames) {
        frameIds = frames
          .filter((f) => f.frameId !== 0 && !shouldSkipFrameUrl(f.url))
          .map((f) => f.frameId);
      }
    } catch {
      frameIds = [];
    }
  }

  if (frameIds.length === 0) {
    return [];
  }

  const perFrameResults = await withTimeout(
    Promise.allSettled(
      frameIds.map((frameId) =>
        withTimeout(scanSingleFrame(tabId, frameId), FRAME_TIMEOUT_MS, []),
      ),
    ),
    FRAME_TIMEOUT_MS + 100,
    [] as PromiseSettledResult<VideoSummary[]>[],
  );

  const videos: VideoSummary[] = [];
  for (const res of perFrameResults) {
    if (res.status === 'fulfilled') {
      videos.push(...res.value);
    }
  }
  videos.sort((a, b) => b.score - a.score);
  return videos;
}

/**
 * Scans top frame immediately and merges subframe videos (bounded by a short timeout).
 */
export async function scanTabVideos(tabId: number): Promise<VideoSummary[]> {
  const [topVideos, subVideos] = await Promise.all([
    scanTopFrameVideos(tabId),
    scanSubframeVideos(tabId),
  ]);
  const merged = [...topVideos, ...subVideos];
  merged.sort((a, b) => b.score - a.score);
  return merged;
}
