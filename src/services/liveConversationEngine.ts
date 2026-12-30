import { acquireVoiceInput, type VoiceInput } from './microphone';

export interface AudioMeterSnapshot {
  /** Normalized RMS amplitude from real microphone input (0..1). */
  rms: number;
  /** 24 normalized frequency band amplitudes from real AnalyserNode data (0..1). */
  bands: number[];
  isTrackLive: boolean;
}

export interface LiveAudioEngineOptions {
  onMeter: (snapshot: AudioMeterSnapshot) => void;
  onBargeIn?: () => void;
  onTrackEnded?: () => void;
}

const BAND_COUNT = 24;

/** Estimate background between replies. Reject short clicks, rumble and steady noise. */
export class InterruptionDetector {
  private floor = .012;
  private speechStart: number | null = null;
  private aboveSince: number | null = null;
  private fired = false;

  setSpeaking(speaking: boolean, now: number) {
    this.speechStart = speaking ? now : null;
    this.aboveSince = null;
    this.fired = false;
  }

  resetCandidate() {
    this.aboveSince = null;
  }

  sample(now: number, rms: number, voiceFraction: number) {
    if (this.speechStart === null) {
      // Follow drops quickly and sustained background gradually, not speech peaks.
      this.floor += (Math.min(rms, .09) - this.floor) * (rms < this.floor ? .09 : .012);
      return false;
    }
    if (this.fired || now - this.speechStart < 300) return false;
    if (rms < Math.max(.076, 2.15 * this.floor) || voiceFraction < .52) {
      this.aboveSince = null;
      return false;
    }
    this.aboveSince ??= now;
    if (now - this.aboveSince < 155) return false;
    this.fired = true;
    return true;
  }
}

export class LiveAudioEngine {
  private input: VoiceInput | null = null;
  private rafId: number | null = null;
  private disposed = false;
  private generation = 0;
  private muted = false;
  private readonly detector = new InterruptionDetector();

  constructor(private readonly options: LiveAudioEngineOptions) {}

  public isRunning(): boolean {
    return !this.disposed && this.input?.source.readyState === 'live';
  }

  public getRecognitionTrack() {
    return this.isRunning() && !this.muted ? this.input?.track : undefined;
  }

  private silence() {
    this.options.onMeter({ rms: 0, bands: new Array(BAND_COUNT).fill(0), isTrackLive: this.isRunning() });
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    this.input?.setMuted(muted);
    if (muted) {
      this.detector.resetCandidate();
      this.silence();
    }
  }

  public setAiSpeaking(speaking: boolean) {
    this.detector.setSpeaking(speaking, performance.now());
  }

  private onEnded = () => {
    if (this.disposed) return;
    this.dispose();
    this.silence();
    this.options.onTrackEnded?.();
  };

  public async start() {
    if (this.disposed || document.visibilityState !== 'visible') return false;
    const generation = ++this.generation;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone audio is not supported in this browser.');
    }
    const input = await acquireVoiceInput();
    if (this.disposed || generation !== this.generation || document.visibilityState !== 'visible') {
      input.release();
      return false;
    }
    this.input = input;
    input.setMuted(this.muted);
    input.source.addEventListener('ended', this.onEnded);
    if (input.analyser) this.startLoop(input.analyser);
    else this.silence();
    return true;
  }

  private startLoop(analyser: AnalyserNode) {
    const time = new Float32Array(analyser.fftSize);
    const freq = new Uint8Array(analyser.frequencyBinCount);
    const binHz = analyser.context.sampleRate / analyser.fftSize;
    let lastEmit = -Infinity;
    const tick = (now: number) => {
      if (this.disposed) return;
      this.rafId = window.requestAnimationFrame(tick);
      if (this.muted || !this.isRunning()) return;
      analyser.getFloatTimeDomainData(time);
      let sum = 0;
      for (const sample of time) sum += sample * sample;
      const rms = Math.min(1, Math.sqrt(sum / time.length) * 1.9);
      analyser.getByteFrequencyData(freq);
      let speech = 0, total = 0;
      for (let i = 0; i < freq.length; i++) {
        const weight = freq[i] * freq[i];
        total += weight;
        if (i * binHz >= 120 && i * binHz <= 4500) speech += weight;
      }
      if (this.detector.sample(now, rms, speech / Math.max(total, 1))) this.options.onBargeIn?.();
      if (now - lastEmit < 40) return;
      lastEmit = now;
      const bands = new Array<number>(BAND_COUNT);
      for (let b = 0; b < BAND_COUNT; b++) {
        const start = Math.floor(b * freq.length / BAND_COUNT);
        const end = Math.floor((b + 1) * freq.length / BAND_COUNT);
        let value = 0;
        for (let k = start; k < end; k++) value += freq[k];
        bands[b] = value / Math.max(1, end - start) / 255;
      }
      this.options.onMeter({ rms, bands, isTrackLive: true });
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  public dispose() {
    this.disposed = true;
    this.suspend();
  }

  public suspend() {
    this.generation++;
    if (this.rafId !== null) window.cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.input?.source.removeEventListener('ended', this.onEnded);
    this.input?.release();
    this.input = null;
  }
}
