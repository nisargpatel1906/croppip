export interface CropRect {
  /** Normalized left offset [0, 1] relative to intrinsic video width */
  x: number;
  /** Normalized top offset [0, 1] relative to intrinsic video height */
  y: number;
  /** Normalized width (0, 1] relative to intrinsic video width */
  width: number;
  /** Normalized height (0, 1] relative to intrinsic video height */
  height: number;
}

export type CropPresetId =
  | 'full'
  | 'center-square'
  | 'center-vertical'
  | 'center-4-3'
  | 'center-zoom-50'
  | 'left-half'
  | 'right-half'
  | 'ultrawide-16-9';

export interface NamedCropPreset {
  id: string;
  name: string;
  crop: CropRect;
  updatedAt: number;
}

export interface StageViewTransforms {
  flipX: boolean;
  rotateDeg: 0 | 90 | 180 | 270;
}

export interface VideoSummary {
  /** Ephemeral ID assigned by content script inside its frame */
  id: string;
  frameId: number;
  isTopFrame: boolean;
  hostname: string;
  inPiP: boolean;
  videoWidth: number;
  videoHeight: number;
  paused: boolean;
  muted: boolean;
  duration: number;
  currentTime: number;
  score: number;
  supportsDocumentPiP: boolean;
}

export type PiPMode = 'native' | 'document';

export interface SiteCropSettings {
  rememberPerSite: boolean;
  cropsByHost: Record<string, CropRect>;
  savedPresetsByHost: Record<string, NamedCropPreset[]>;
}

export interface VideoTransform {
  width: number;
  height: number;
  left: number;
  top: number;
  scale: number;
  originX: number;
  originY: number;
  rotateDeg: 0 | 90 | 180 | 270;
  flipX: boolean;
}

export type ExtensionMessage =
  | { type: 'PING' }
  | { type: 'SCAN_VIDEOS' }
  | {
      type: 'OPEN_CROP_OVERLAY';
      videoId?: string;
      initialCrop?: CropRect;
      preset?: CropPresetId;
    }
  | { type: 'CLOSE_CROP_OVERLAY' }
  | { type: 'RESTORE_PIP' }
  | {
      type: 'UPDATE_ACTIVE_CROP';
      preset?: CropPresetId;
      crop?: CropRect;
    };

export interface ScanVideosResponse {
  videos: VideoSummary[];
}
