import { scanSubframeVideos, scanTopFrameVideos } from '../shared/tabScanner';

const CONTEXT_MENU_ID = 'croppip-context-crop';

function ensureContextMenu(): void {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Crop & Pop Out Video (CropPiP)',
      contexts: ['video', 'page'],
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  ensureContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  ensureContextMenu();
});

async function openCropOnTab(tabId: number, preferredFrameId?: number): Promise<void> {
  if (typeof preferredFrameId === 'number' && preferredFrameId > 0) {
    try {
      const res = (await chrome.tabs.sendMessage(
        tabId,
        { type: 'OPEN_CROP_OVERLAY' },
        { frameId: preferredFrameId },
      )) as { opened?: boolean } | undefined;
      if (res?.opened) return;
    } catch {
      // Fall through to normal scan
    }
  }

  const topVideos = await scanTopFrameVideos(tabId);
  let best = topVideos[0];

  if (!best) {
    const subVideos = await scanSubframeVideos(tabId);
    best = subVideos[0];
  }
  if (!best) return;

  try {
    await chrome.tabs.sendMessage(
      tabId,
      {
        type: 'OPEN_CROP_OVERLAY',
        videoId: best.id,
      },
      { frameId: best.frameId },
    );
  } catch {
    // Tab/frame unavailable or navigated away
  }
}

chrome.commands.onCommand.addListener((command) => {
  if (command !== 'toggle-crop-overlay') return;
  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    await openCropOnTab(tab.id);
  })();
});

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab?.id) return;
  void openCropOnTab(tab.id, info.frameId);
});
