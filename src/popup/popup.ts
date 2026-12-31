import {
  clearSavedCropForHost,
  deleteNamedPresetForHost,
  getPipMode,
  loadSettings,
  setPipMode,
  setRememberPerSite,
} from '../shared/storage';
import { scanSubframeVideos, scanTopFrameVideos } from '../shared/tabScanner';
import type { CropPresetId, CropRect, NamedCropPreset, PiPMode, VideoSummary } from '../shared/types';

const statusDot = document.getElementById('status-dot') as HTMLSpanElement;
const statusText = document.getElementById('status-text') as HTMLSpanElement;
const videoSelectWrap = document.getElementById('video-select-wrap') as HTMLDivElement;
const videoSelect = document.getElementById('video-select') as HTMLSelectElement;
const iframeNote = document.getElementById('iframe-note') as HTMLParagraphElement;
const actionsSection = document.getElementById('actions-section') as HTMLElement;
const btnSelectCrop = document.getElementById('btn-select-crop') as HTMLButtonElement;
const btnRestorePiP = document.getElementById('btn-restore-pip') as HTMLButtonElement;
const toggleRemember = document.getElementById('toggle-remember') as HTMLInputElement;
const btnClearSite = document.getElementById('btn-clear-site') as HTMLButtonElement;
const modeNativeBtn = document.getElementById('mode-native') as HTMLButtonElement;
const modeDocumentBtn = document.getElementById('mode-document') as HTMLButtonElement;
const savedSlotsBlock = document.getElementById('saved-slots-block') as HTMLDivElement;
const savedSlotsList = document.getElementById('saved-slots-list') as HTMLDivElement;

let activeTabId: number | null = null;
let activeHostname = '';
let activePipMode: PiPMode = 'native';
let cachedCropsByHost: Record<string, CropRect> = {};
let cachedPresetsByHost: Record<string, NamedCropPreset[]> = {};
let discoveredVideos: VideoSummary[] = [];

function renderPipModeUI(): void {
  modeNativeBtn.classList.toggle('active', activePipMode === 'native');
  modeDocumentBtn.classList.toggle('active', activePipMode === 'document');
}

function getSelectedVideo(): VideoSummary | null {
  if (discoveredVideos.length === 0) return null;
  if (discoveredVideos.length === 1) return discoveredVideos[0];
  const idx = Number(videoSelect.value);
  return discoveredVideos[idx] ?? discoveredVideos[0];
}

function getTargetHostname(): string {
  const selected = getSelectedVideo();
  return selected?.hostname || activeHostname;
}

function renderSavedSlotsUI(): void {
  const host = getTargetHostname();
  const slots = host ? cachedPresetsByHost[host] ?? [] : [];
  savedSlotsList.replaceChildren();

  if (slots.length === 0) {
    savedSlotsBlock.classList.add('hidden');
    return;
  }

  for (const slot of slots) {
    const chip = document.createElement('div');
    chip.className = 'slot-chip';

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'slot-chip-btn';
    applyBtn.textContent = slot.name;
    applyBtn.addEventListener('click', () => {
      void openCropOnSelected(undefined, slot.crop);
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'slot-chip-del';
    delBtn.textContent = '×';
    delBtn.title = `Remove "${slot.name}"`;
    delBtn.setAttribute('aria-label', `Remove ${slot.name}`);
    delBtn.addEventListener('click', () => {
      void deleteNamedPresetForHost(host, slot.id).then((next) => {
        if (next.length > 0) {
          cachedPresetsByHost[host] = next;
        } else {
          delete cachedPresetsByHost[host];
        }
        renderSavedSlotsUI();
      });
    });

    chip.append(applyBtn, delBtn);
    savedSlotsList.appendChild(chip);
  }

  savedSlotsBlock.classList.remove('hidden');
}

function updateVideoDetailsUI(): void {
  const selected = getSelectedVideo();
  const host = getTargetHostname();
  btnClearSite.classList.toggle('hidden', !host || !cachedCropsByHost[host]);
  renderSavedSlotsUI();
  if (!selected) return;
  if (!selected.isTopFrame) {
    iframeNote.textContent =
      'Embedded frame — uses Canvas crop when allowed, or native PiP on DRM embeds.';
    iframeNote.classList.remove('hidden');
  } else if (activePipMode === 'document' && !selected.supportsDocumentPiP) {
    iframeNote.textContent =
      'This browser lacks Toolbar PiP — falls back to Real OS PiP.';
    iframeNote.classList.remove('hidden');
  } else {
    iframeNote.classList.add('hidden');
  }
}

function renderVideosUI(videos: VideoSummary[], scanningSubframes = false): void {
  const prevSelected = getSelectedVideo();
  const prevKey = prevSelected ? `${prevSelected.frameId}:${prevSelected.id}` : null;

  discoveredVideos = [...videos].sort((a, b) => b.score - a.score);

  if (discoveredVideos.length === 0) {
    if (scanningSubframes) {
      statusDot.classList.remove('ready', 'warn');
      statusText.textContent = 'Scanning embedded players…';
    } else {
      statusDot.classList.remove('ready');
      statusDot.classList.add('warn');
      statusText.textContent =
        'No active video detected on this page. Start playing a video first.';
      actionsSection.classList.add('hidden');
      btnRestorePiP.classList.add('hidden');
      videoSelectWrap.classList.add('hidden');
    }
    return;
  }

  statusDot.classList.remove('warn');
  statusDot.classList.add('ready');
  const best = discoveredVideos[0];
  const anyInPiP = discoveredVideos.some((v) => v.inPiP);
  btnRestorePiP.classList.toggle('hidden', !anyInPiP);
  const pipSuffix = anyInPiP ? ' • PiP active' : '';
  statusText.textContent = `Found ${discoveredVideos.length} video${discoveredVideos.length > 1 ? 's' : ''} (${best.videoWidth}×${best.videoHeight} • ${best.paused ? 'Paused' : 'Playing'}${pipSuffix})`;

  if (discoveredVideos.length > 1) {
    videoSelect.replaceChildren();
    let restoredIdx = 0;
    discoveredVideos.forEach((v, i) => {
      const opt = document.createElement('option');
      opt.value = String(i);
      const state = v.paused ? 'Paused' : 'Playing';
      const frameTag = v.isTopFrame ? '' : ' [iframe]';
      const pipTag = v.inPiP ? ' [PiP]' : '';
      opt.textContent = `#${i + 1}: ${v.videoWidth}×${v.videoHeight} (${state})${frameTag}${pipTag}`;
      videoSelect.appendChild(opt);
      if (prevKey && `${v.frameId}:${v.id}` === prevKey) {
        restoredIdx = i;
      }
    });
    videoSelect.value = String(restoredIdx);
    videoSelectWrap.classList.remove('hidden');
  } else {
    videoSelectWrap.classList.add('hidden');
  }

  actionsSection.classList.remove('hidden');
  updateVideoDetailsUI();
}

async function openCropOnSelected(
  preset?: CropPresetId,
  initialCrop?: CropRect,
): Promise<void> {
  const selected = getSelectedVideo();
  if (!activeTabId || !selected) return;

  // If Real OS PiP is active and user picked a preset or saved slot, update live without closing PiP
  if (selected.inPiP && (preset || initialCrop)) {
    try {
      const liveRes = (await chrome.tabs.sendMessage(
        activeTabId,
        {
          type: 'UPDATE_ACTIVE_CROP',
          preset,
          crop: initialCrop,
        },
        { frameId: selected.frameId },
      )) as { updated?: boolean } | undefined;
      if (liveRes?.updated) {
        window.close();
        return;
      }
    } catch {
      // Fall through to opening crop overlay
    }
  }

  try {
    let res = (await chrome.tabs.sendMessage(
      activeTabId,
      {
        type: 'OPEN_CROP_OVERLAY',
        videoId: selected.id,
        preset,
        initialCrop,
      },
      { frameId: selected.frameId },
    )) as { opened?: boolean } | undefined;

    if (!res?.opened) {
      res = (await chrome.tabs.sendMessage(
        activeTabId,
        {
          type: 'OPEN_CROP_OVERLAY',
          preset,
          initialCrop,
        },
        { frameId: selected.frameId },
      )) as { opened?: boolean } | undefined;
    }

    if (res?.opened) {
      window.close();
      return;
    }

    statusDot.classList.remove('ready');
    statusDot.classList.add('warn');
    statusText.textContent =
      'Video element changed or became hidden. Make sure the video is playing and try again.';
  } catch {
    statusDot.classList.remove('ready');
    statusDot.classList.add('warn');
    statusText.textContent = 'Could not connect to the video frame. Try reloading the page.';
  }
}

async function init(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTabId = tab?.id ?? null;

  if (tab?.url) {
    try {
      activeHostname = new URL(tab.url).hostname;
    } catch {
      activeHostname = '';
    }
  }

  if (!activeTabId) {
    const settings = await loadSettings();
    toggleRemember.checked = settings.rememberPerSite;
    cachedCropsByHost = settings.cropsByHost;
    cachedPresetsByHost = settings.savedPresetsByHost;
    statusDot.classList.add('warn');
    statusText.textContent = 'No active browser tab found.';
    return;
  }

  const [settings, pipMode, topVideos] = await Promise.all([
    loadSettings(),
    getPipMode(),
    scanTopFrameVideos(activeTabId),
  ]);

  activePipMode = pipMode;
  renderPipModeUI();
  toggleRemember.checked = settings.rememberPerSite;
  cachedCropsByHost = settings.cropsByHost;
  cachedPresetsByHost = settings.savedPresetsByHost;
  updateVideoDetailsUI();

  renderVideosUI(topVideos, topVideos.length === 0);

  const subVideos = await scanSubframeVideos(activeTabId);
  if (subVideos.length > 0 || topVideos.length === 0) {
    renderVideosUI([...topVideos, ...subVideos], false);
  }
}

videoSelect.addEventListener('change', updateVideoDetailsUI);

btnSelectCrop.addEventListener('click', () => {
  void openCropOnSelected();
});

for (const btn of document.querySelectorAll('.btn-preset')) {
  btn.addEventListener('click', () => {
    const preset = (btn as HTMLButtonElement).dataset.preset as CropPresetId | undefined;
    if (preset) {
      void openCropOnSelected(preset);
    }
  });
}

btnRestorePiP.addEventListener('click', () => {
  void (async () => {
    if (!activeTabId) return;
    const frameIds = new Set<number>([0, ...discoveredVideos.map((v) => v.frameId)]);
    for (const frameId of frameIds) {
      try {
        await chrome.tabs.sendMessage(
          activeTabId,
          { type: 'RESTORE_PIP' },
          { frameId },
        );
      } catch {
        // Ignore frame restore failures
      }
    }
    window.close();
  })();
});

toggleRemember.addEventListener('change', () => {
  void setRememberPerSite(toggleRemember.checked);
});

for (const btn of [modeNativeBtn, modeDocumentBtn]) {
  btn.addEventListener('click', () => {
    const nextMode: PiPMode = btn.dataset.mode === 'document' ? 'document' : 'native';
    activePipMode = nextMode;
    renderPipModeUI();
    updateVideoDetailsUI();
    void setPipMode(nextMode);
  });
}

btnClearSite.addEventListener('click', () => {
  void (async () => {
    const host = getTargetHostname();
    if (!host) return;
    await clearSavedCropForHost(host);
    delete cachedCropsByHost[host];
    btnClearSite.classList.add('hidden');
  })();
});

void init();
