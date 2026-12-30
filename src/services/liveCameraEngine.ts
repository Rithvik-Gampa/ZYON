import { BRAND } from '../../shared/brand';
import type { LiveFrameAnalysis } from '../types';
import { analyzeLiveFrame } from './api';

export interface LiveCameraEngineCallbacks {
  onStatusChange: (status: {
    active: boolean;
    analyzing: boolean;
    note: string;
    error: string | null;
  }) => void;
  onFrameResult: (result: {
    frame: LiveFrameAnalysis;
    analyzedAt: string;
    shouldAnnounce: boolean;
    announcementText: string;
  }) => void;
}

export interface LiveSceneMemory {
  lastFrame: LiveFrameAnalysis | null;
  lastAnalyzedAt: string | null;
  recentSummaries: Array<{ at: string; summary: string; personPresent: boolean }>;
}

const THUMB_W = 64;
const THUMB_H = 36;
const MAX_CAPTURE_WIDTH = 768;
const JPEG_QUALITY = 0.68;
const PIXEL_DELTA_THRESHOLD = 0.045;
const ANNOUNCEMENT_COOLDOWN_MS = 25_000;

function normalizeAnnouncement(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
}

function computeThumbnailLuma(video: HTMLVideoElement, thumbCanvas: HTMLCanvasElement): Uint8Array | null {
  const ctx = thumbCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || video.videoWidth === 0 || video.videoHeight === 0) return null;
  thumbCanvas.width = THUMB_W;
  thumbCanvas.height = THUMB_H;
  ctx.drawImage(video, 0, 0, THUMB_W, THUMB_H);
  const { data } = ctx.getImageData(0, 0, THUMB_W, THUMB_H);
  const luma = new Uint8Array(THUMB_W * THUMB_H);
  for (let i = 0; i < luma.length; i += 1) {
    const idx = i * 4;
    luma[i] = Math.round(data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114);
  }
  return luma;
}

function meanAbsoluteDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 1;
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += Math.abs(a[i] - b[i]);
  }
  return sum / (a.length * 255);
}

export function captureCompressedFrame(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
): { imageBase64: string; mimeType: 'image/jpeg' } | null {
  const srcW = video.videoWidth;
  const srcH = video.videoHeight;
  if (!srcW || !srcH) return null;

  const scale = srcW > MAX_CAPTURE_WIDTH ? MAX_CAPTURE_WIDTH / srcW : 1;
  const width = Math.round(srcW * scale);
  const height = Math.round(srcH * scale);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, width, height);
  return {
    imageBase64: canvas.toDataURL('image/jpeg', JPEG_QUALITY),
    mimeType: 'image/jpeg',
  };
}

export function buildLiveSceneContextText(memory: LiveSceneMemory): string {
  if (!memory.lastFrame) return '';
  const parts: string[] = [];
  if (memory.recentSummaries.length > 1) {
    const prior = memory.recentSummaries.slice(0, -1).slice(-2);
    for (const item of prior) {
      const timeLabel = new Date(item.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
      parts.push(`Earlier live frame (${timeLabel}): ${item.summary} (person visible: ${item.personPresent ? 'yes' : 'no'})`);
    }
  }
  const latest = memory.lastFrame;
  parts.push(`Latest sampled live frame: ${latest.summary} (person visible: ${latest.personPresent ? 'yes' : 'no'})`);
  if (latest.objects.length > 0) {
    parts.push(`Objects with approximate positions: ${latest.objects.map((o) => `${o.label} (${o.position})`).join(', ')}`);
  }
  if (latest.visibleText.length > 0) {
    parts.push(`Visible text: ${latest.visibleText.join('; ')}`);
  }
  if (latest.hasMeaningfulChange && latest.changeAnnouncement) {
    parts.push(`Latest detected change: ${latest.changeAnnouncement}`);
  }
  return parts.join('\n');
}

/**
 * Samples live camera frames on a controlled interval with local pixel-difference
 * gating so unchanged scenes never waste API calls. Keeps raw frames in memory
 * only for the duration of a single analysis request.
 */
export class LiveCameraUnderstandingEngine {
  private readonly callbacks: LiveCameraEngineCallbacks;
  private videoEl: HTMLVideoElement | null = null;
  private captureCanvas: HTMLCanvasElement;
  private thumbCanvas: HTMLCanvasElement;

  private timerId: number | null = null;
  private running = false;
  private inFlight = false;
  private intervalSec = 7;
  private announcementMode: 'important' | 'changes' | 'off' = 'important';
  private consecutiveErrors = 0;

  private lastThumb: Uint8Array | null = null;
  private lastAnnouncementNorm = '';
  private lastAnnouncementAt = 0;
  private sceneMemory: LiveSceneMemory = {
    lastFrame: null,
    lastAnalyzedAt: null,
    recentSummaries: [],
  };

  constructor(callbacks: LiveCameraEngineCallbacks) {
    this.callbacks = callbacks;
    this.captureCanvas = document.createElement('canvas');
    this.thumbCanvas = document.createElement('canvas');
  }

  public getSceneMemory(): LiveSceneMemory {
    return this.sceneMemory;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public setConfig(opts: {
    intervalSec?: number;
    announcementMode?: 'important' | 'changes' | 'off';
  }): void {
    const prevInterval = this.intervalSec;
    if (typeof opts.intervalSec === 'number') {
      this.intervalSec = Math.max(3, Math.min(30, Math.round(opts.intervalSec)));
    }
    if (opts.announcementMode) {
      this.announcementMode = opts.announcementMode;
    }
    if (this.running && prevInterval !== this.intervalSec) {
      this.scheduleTimer();
      this.callbacks.onStatusChange({
        active: true,
        analyzing: this.inFlight,
        note: `Live understanding active · sampling every ${this.intervalSec}s`,
        error: null,
      });
    }
  }

  public start(videoEl: HTMLVideoElement): void {
    this.videoEl = videoEl;
    this.running = true;
    this.consecutiveErrors = 0;
    this.lastThumb = null;
    this.sceneMemory = {
      lastFrame: null,
      lastAnalyzedAt: null,
      recentSummaries: [],
    };
    this.callbacks.onStatusChange({
      active: true,
      analyzing: false,
      note: `Live understanding active · sampling every ${this.intervalSec}s`,
      error: null,
    });
    this.scheduleTimer();
    // Run an initial check promptly once video dimensions settle.
    window.setTimeout(() => {
      if (this.running) void this.sampleOnce(true);
    }, 800);
  }

  public stop(): void {
    this.running = false;
    this.inFlight = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.lastThumb = null;
    this.videoEl = null;
    this.callbacks.onStatusChange({
      active: false,
      analyzing: false,
      note: 'Live understanding stopped.',
      error: null,
    });
  }

  public async sampleNow(): Promise<LiveFrameAnalysis | null> {
    if (!this.videoEl) return null;
    return this.sampleOnce(true);
  }

  private scheduleTimer(): void {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
    }
    this.timerId = window.setInterval(() => {
      if (this.running && document.visibilityState === 'visible') {
        void this.sampleOnce(false);
      }
    }, this.intervalSec * 1000);
  }

  private async sampleOnce(force: boolean): Promise<LiveFrameAnalysis | null> {
    if (!this.videoEl || this.inFlight) return null;
    if (this.videoEl.readyState < 2 || this.videoEl.videoWidth === 0) return null;

    const currentThumb = computeThumbnailLuma(this.videoEl, this.thumbCanvas);
    if (!force && currentThumb && this.lastThumb) {
      const delta = meanAbsoluteDiff(currentThumb, this.lastThumb);
      if (delta < PIXEL_DELTA_THRESHOLD) {
        this.callbacks.onStatusChange({
          active: this.running,
          analyzing: false,
          note: `Scene visually unchanged · next check in ${this.intervalSec}s`,
          error: null,
        });
        return null;
      }
    }

    const captured = captureCompressedFrame(this.videoEl, this.captureCanvas);
    if (!captured) return null;

    this.inFlight = true;
    this.callbacks.onStatusChange({
      active: this.running,
      analyzing: true,
      note: 'Analyzing sampled camera frame…',
      error: null,
    });

    try {
      const prev = this.sceneMemory.lastFrame;
      const res = await analyzeLiveFrame({
        imageBase64: captured.imageBase64,
        mimeType: captured.mimeType,
        previousSummary: prev?.summary,
        previousObjects: prev?.objects.map((o) => `${o.label} (${o.position})`),
        previousPersonPresent: prev?.personPresent,
        previousVisibleText: prev?.visibleText,
      });

      this.consecutiveErrors = 0;
      if (currentThumb) {
        this.lastThumb = currentThumb;
      }

      const nextSummaries = [
        ...this.sceneMemory.recentSummaries.slice(-3),
        { at: res.analyzedAt, summary: res.frame.summary, personPresent: res.frame.personPresent },
      ];
      this.sceneMemory = {
        lastFrame: res.frame,
        lastAnalyzedAt: res.analyzedAt,
        recentSummaries: nextSummaries,
      };

      const { shouldAnnounce, announcementText } = this.evaluateAnnouncement(res.frame, force);

      this.callbacks.onStatusChange({
        active: this.running,
        analyzing: false,
        note: `Live understanding active · sampling every ${this.intervalSec}s`,
        error: null,
      });
      this.callbacks.onFrameResult({
        frame: res.frame,
        analyzedAt: res.analyzedAt,
        shouldAnnounce,
        announcementText,
      });
      return res.frame;
    } catch (err) {
      this.consecutiveErrors += 1;
      const errMsg = err instanceof Error ? err.message : 'Unable to analyze live camera frame.';
      this.callbacks.onStatusChange({
        active: this.running,
        analyzing: false,
        note:
          this.consecutiveErrors >= 3
            ? 'Live frame analysis paused after repeated errors.'
            : 'Temporary network issue — will retry on next interval.',
        error: errMsg,
      });
      if (this.consecutiveErrors >= 3 && this.timerId !== null) {
        window.clearInterval(this.timerId);
        this.timerId = null;
        this.running = false;
      }
      return null;
    } finally {
      this.inFlight = false;
    }
  }

  private evaluateAnnouncement(
    frame: LiveFrameAnalysis,
    isFirstForced: boolean,
  ): { shouldAnnounce: boolean; announcementText: string } {
    if (this.announcementMode === 'off') {
      return { shouldAnnounce: false, announcementText: '' };
    }

    const hadPrevious = this.sceneMemory.recentSummaries.length > 1;
    let candidate = '';

    if (!hadPrevious && isFirstForced) {
      candidate = frame.summary;
    } else if (frame.hasMeaningfulChange && frame.changeAnnouncement) {
      if (this.announcementMode === 'important' && frame.changeSeverity !== 'important') {
        return { shouldAnnounce: false, announcementText: '' };
      }
      if (this.announcementMode === 'changes' && frame.changeSeverity === 'none') {
        return { shouldAnnounce: false, announcementText: '' };
      }
      candidate = frame.changeAnnouncement;
    } else {
      return { shouldAnnounce: false, announcementText: '' };
    }

    const norm = normalizeAnnouncement(candidate);
    const now = Date.now();
    if (!norm) return { shouldAnnounce: false, announcementText: '' };
    if (norm === this.lastAnnouncementNorm && now - this.lastAnnouncementAt < ANNOUNCEMENT_COOLDOWN_MS) {
      return { shouldAnnounce: false, announcementText: '' };
    }

    this.lastAnnouncementNorm = norm;
    this.lastAnnouncementAt = now;
    return {
      shouldAnnounce: true,
      announcementText: `${BRAND.assistantName}. ${candidate}`,
    };
  }
}
