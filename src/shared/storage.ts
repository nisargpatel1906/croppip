import { clampCropRect } from './cropMath';
import type { CropRect, NamedCropPreset, PiPMode, SiteCropSettings } from './types';

const STORAGE_KEY = 'croppip_settings_v1';
const PIP_MODE_KEY = 'croppip_pip_mode_v1';
const MAX_PRESETS_PER_HOST = 8;

export async function getPipMode(): Promise<PiPMode> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return 'native';
  }
  const result = await chrome.storage.local.get(PIP_MODE_KEY);
  return result[PIP_MODE_KEY] === 'document' ? 'document' : 'native';
}

export async function setPipMode(mode: PiPMode): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  await chrome.storage.local.set({ [PIP_MODE_KEY]: mode });
}

export async function loadSettings(): Promise<SiteCropSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return {
      rememberPerSite: true,
      cropsByHost: {},
      savedPresetsByHost: {},
    };
  }
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const raw = result[STORAGE_KEY] as Partial<SiteCropSettings> | undefined;
  return {
    rememberPerSite: raw?.rememberPerSite ?? true,
    cropsByHost: raw?.cropsByHost ? { ...raw.cropsByHost } : {},
    savedPresetsByHost: raw?.savedPresetsByHost
      ? { ...raw.savedPresetsByHost }
      : {},
  };
}

export async function getSavedCropForHost(
  hostname: string,
): Promise<CropRect | null> {
  if (!hostname) return null;
  const settings = await loadSettings();
  if (!settings.rememberPerSite) return null;
  const crop = settings.cropsByHost[hostname];
  return crop ? clampCropRect(crop) : null;
}

export async function saveCropForHost(
  hostname: string,
  crop: CropRect,
): Promise<void> {
  if (!hostname || typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  const settings = await loadSettings();
  if (!settings.rememberPerSite) return;
  settings.cropsByHost[hostname] = clampCropRect(crop);
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

export async function clearSavedCropForHost(hostname: string): Promise<void> {
  if (!hostname || typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  const settings = await loadSettings();
  delete settings.cropsByHost[hostname];
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

export async function setRememberPerSite(enabled: boolean): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return;
  }
  const settings = await loadSettings();
  settings.rememberPerSite = enabled;
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

export async function getSavedPresetsForHost(
  hostname: string,
): Promise<NamedCropPreset[]> {
  if (!hostname) return [];
  const settings = await loadSettings();
  const list = settings.savedPresetsByHost[hostname];
  if (!Array.isArray(list)) return [];
  return list.map((p) => ({
    ...p,
    crop: clampCropRect(p.crop),
  }));
}

export async function saveNamedPresetForHost(
  hostname: string,
  name: string,
  crop: CropRect,
): Promise<NamedCropPreset[]> {
  const cleanName = name.trim().slice(0, 28);
  if (!hostname || !cleanName || typeof chrome === 'undefined' || !chrome.storage?.local) {
    return [];
  }

  const settings = await loadSettings();
  const current = Array.isArray(settings.savedPresetsByHost[hostname])
    ? [...settings.savedPresetsByHost[hostname]]
    : [];

  const normalized = clampCropRect(crop);
  const existingIdx = current.findIndex(
    (p) => p.name.toLowerCase() === cleanName.toLowerCase(),
  );

  if (existingIdx >= 0) {
    current[existingIdx] = {
      ...current[existingIdx],
      name: cleanName,
      crop: normalized,
      updatedAt: Date.now(),
    };
  } else {
    current.unshift({
      id: `slot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      crop: normalized,
      updatedAt: Date.now(),
    });
  }

  settings.savedPresetsByHost[hostname] = current.slice(0, MAX_PRESETS_PER_HOST);
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
  return settings.savedPresetsByHost[hostname];
}

export async function deleteNamedPresetForHost(
  hostname: string,
  presetId: string,
): Promise<NamedCropPreset[]> {
  if (!hostname || typeof chrome === 'undefined' || !chrome.storage?.local) {
    return [];
  }
  const settings = await loadSettings();
  const current = Array.isArray(settings.savedPresetsByHost[hostname])
    ? settings.savedPresetsByHost[hostname]
    : [];
  const next = current.filter((p) => p.id !== presetId);
  if (next.length > 0) {
    settings.savedPresetsByHost[hostname] = next;
  } else {
    delete settings.savedPresetsByHost[hostname];
  }
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
  return next;
}
