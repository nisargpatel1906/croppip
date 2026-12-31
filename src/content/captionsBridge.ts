export interface CaptionsController {
  isEnabled: () => boolean;
  hasAvailableCaptions: () => boolean;
  setEnabled: (enabled: boolean) => void;
  toggle: () => boolean;
  destroy: () => void;
}

const DOM_CAPTION_SELECTORS = [
  '.ytp-caption-window-container',
  '.player-timedtext',
  '[data-a-target="player-captions"]',
  '.player-captions-container',
  '.vjs-text-track-display',
];

function cleanCueText(raw: string): string {
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

function getSubtitleTracks(video: HTMLVideoElement): TextTrack[] {
  if (!video.textTracks) return [];
  const tracks: TextTrack[] = [];
  for (let i = 0; i < video.textTracks.length; i++) {
    const t = video.textTracks[i];
    if (t && (t.kind === 'subtitles' || t.kind === 'captions')) {
      tracks.push(t);
    }
  }
  return tracks;
}

function findDomCaptionElement(): HTMLElement | null {
  for (const sel of DOM_CAPTION_SELECTORS) {
    const el = document.querySelector(sel) as HTMLElement | null;
    if (el) return el;
  }
  return null;
}

function readDomCaptionLines(): string[] {
  const ytSegments = document.querySelectorAll('.ytp-caption-segment');
  if (ytSegments.length > 0) {
    const segs = Array.from(ytSegments)
      .map((el) => (el as HTMLElement).textContent?.trim() || '')
      .filter(Boolean);
    if (segs.length > 0) return [segs.join(' ')];
  }

  for (const sel of DOM_CAPTION_SELECTORS) {
    const container = document.querySelector(sel) as HTMLElement | null;
    if (!container) continue;
    const text = (container.innerText || container.textContent || '').trim();
    if (text) {
      return text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    }
  }
  return [];
}

/**
 * Bridges native <track> cues and host DOM caption overlays (YouTube, Netflix, Twitch, Video.js)
 * into a Document PiP overlay element without relying on innerHTML.
 */
export function createCaptionsController(
  video: HTMLVideoElement,
  onCaptionText: (lines: string[]) => void,
): CaptionsController {
  const originalModes = new Map<TextTrack, TextTrackMode>();
  let enabled = false;
  let domObserver: MutationObserver | null = null;
  let pollTimer: number | undefined;
  let lastEmitted = '';

  function emit(lines: string[]): void {
    const key = lines.join('\n');
    if (key === lastEmitted) return;
    lastEmitted = key;
    onCaptionText(lines);
  }

  function readNativeTrackLines(): string[] {
    const tracks = getSubtitleTracks(video);
    const lines: string[] = [];
    for (const track of tracks) {
      if (track.mode === 'disabled' || !track.activeCues) continue;
      for (let i = 0; i < track.activeCues.length; i++) {
        const cue = track.activeCues[i] as TextTrackCue & { text?: string };
        if (typeof cue?.text === 'string') {
          const cleaned = cleanCueText(cue.text);
          if (cleaned) lines.push(cleaned);
        }
      }
    }
    return lines;
  }

  function refreshCaptions(): void {
    if (!enabled) {
      emit([]);
      return;
    }
    const nativeLines = readNativeTrackLines();
    if (nativeLines.length > 0) {
      emit(nativeLines);
      return;
    }
    emit(readDomCaptionLines());
  }

  const onCueChange = () => refreshCaptions();

  function attachTrackListeners(): void {
    for (const track of getSubtitleTracks(video)) {
      track.removeEventListener('cuechange', onCueChange);
      track.addEventListener('cuechange', onCueChange);
    }
  }

  function activateTracks(): void {
    const tracks = getSubtitleTracks(video);
    let anyActive = tracks.some((t) => t.mode === 'showing' || t.mode === 'hidden');
    for (const track of tracks) {
      if (!originalModes.has(track)) {
        originalModes.set(track, track.mode);
      }
      if (track.mode === 'showing') {
        // Hide native browser track rendering inside cropped stage; we render it in .pip-captions
        track.mode = 'hidden';
        anyActive = true;
      } else if (!anyActive && track.mode === 'disabled') {
        track.mode = 'hidden';
        anyActive = true;
      }
    }
    attachTrackListeners();
  }

  function restoreTracks(): void {
    for (const [track, mode] of originalModes) {
      try {
        track.mode = mode;
      } catch {
        // Ignore read-only/detached tracks
      }
    }
    originalModes.clear();
  }

  function startObservers(): void {
    stopObservers();
    const domContainer = findDomCaptionElement();
    if (domContainer) {
      domObserver = new MutationObserver(refreshCaptions);
      domObserver.observe(domContainer, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    } else {
      // Fallback light poll in case YouTube/Netflix mounts caption container lazily
      pollTimer = window.setInterval(refreshCaptions, 400);
    }
  }

  function stopObservers(): void {
    domObserver?.disconnect();
    domObserver = null;
    if (pollTimer !== undefined) {
      window.clearInterval(pollTimer);
      pollTimer = undefined;
    }
  }

  const onAddTrack = () => {
    if (enabled) activateTracks();
  };
  video.textTracks?.addEventListener?.('addtrack', onAddTrack);

  function setEnabled(next: boolean): void {
    if (enabled === next) return;
    enabled = next;
    if (enabled) {
      activateTracks();
      startObservers();
      refreshCaptions();
    } else {
      stopObservers();
      restoreTracks();
      emit([]);
    }
  }

  function hasAvailableCaptions(): boolean {
    return getSubtitleTracks(video).length > 0 || findDomCaptionElement() !== null;
  }

  function destroy(): void {
    enabled = false;
    stopObservers();
    for (const track of getSubtitleTracks(video)) {
      track.removeEventListener('cuechange', onCueChange);
    }
    video.textTracks?.removeEventListener?.('addtrack', onAddTrack);
    restoreTracks();
    emit([]);
  }

  // Auto-enable if a native track or DOM caption is already actively showing
  const hasShowingNative = getSubtitleTracks(video).some((t) => t.mode === 'showing');
  if (hasShowingNative || readDomCaptionLines().length > 0) {
    setEnabled(true);
  }

  return {
    isEnabled: () => enabled,
    hasAvailableCaptions,
    setEnabled,
    toggle: () => {
      setEnabled(!enabled);
      return enabled;
    },
    destroy,
  };
}
