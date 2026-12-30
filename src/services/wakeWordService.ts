import { markVoice } from './sarvamSpeech';
import { BRAND } from '../../shared/brand';
import { observeWakeBlock, recognitionLanguage, wakeBlocked, wakePrefix } from './voiceInputPolicy';
import { acquireVoiceInput, startRecognition, type VoiceInput } from './microphone';
import { isSpeechRecognitionSupported, startListening } from './speech';

export const WAKE_WORD_PHRASE = BRAND.wakePhrase;
export const WAKE_WORD_RESPONSE = BRAND.wakeResponse;

export type WakeWordStatus =
  | 'off'
  | 'starting'
  | 'standby'
  | 'paused_background'
  | 'paused_conversation'
  | 'triggered'
  | 'unsupported'
  | 'error';

export type WakeWordEngineMode = 'active_tab_phrase_matcher' | 'unsupported';

export interface WakeWordMatchResult {
  matched: boolean;
  trailingCommand: string;
}

// Only a direct greeting at the beginning of an utterance can wake the app.
// Match speech-to-text spellings, never a bare name or part of another word.
export function matchesWakeWord(rawTranscript: string): WakeWordMatchResult {
  const cleaned = rawTranscript.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const prefix = wakePrefix.exec(cleaned);
  return { matched: Boolean(prefix), trailingCommand: prefix ? cleaned.slice(prefix[0].length).trim() : '' };
}

export function wakeRequest(command = '') {
  const trailingCommand = command.trim();
  return trailingCommand ? { trailingCommand } : { initialGreeting: WAKE_WORD_RESPONSE };
}

// While a live turn is busy, match only the wake phrase. If the microphone
// detects a deliberate interruption, keep the same recognizer so the first
// syllables of "Hey Zyon" or an ordinary follow-up aren't lost.
export function listenForLiveWake(track: MediaStreamTrack, onSpeech: (text: string) => void) {
  let closed = false;
  let promoted = false;
  let cancel: (() => void) | null = null;
  let retry: number | undefined;

  function stop() {
    if (closed) return;
    closed = true;
    window.clearTimeout(retry);
    cancel?.();
  }
  function listen() {
    if (closed || document.visibilityState !== 'visible' || !track.enabled || track.readyState !== 'live') return;
    let code = '';
    let heard = '';
    cancel = startListening({
      track,
      onTranscript(text, final) { if (final) heard = text; },
      onError(_message, error) { code = error ?? 'unknown'; },
      onEnd() {
        cancel = null;
        if (closed || document.visibilityState !== 'visible') return;
        if (promoted || matchesWakeWord(heard).matched) {
          stop();
          onSpeech(heard);
          return;
        }
        if (['not-allowed', 'service-not-allowed', 'audio-capture', 'unsupported'].includes(code)) return;
        retry = window.setTimeout(listen, code === 'network' || code === 'start-failed' ? 1500 : 100);
      },
    });
  }
  listen();
  return {
    stop,
    promote() {
      if (closed || !cancel) return false;
      promoted = true;
      return true;
    },
    get promoted() { return promoted; },
  };
}

export function getWakeWordEngineInfo(): {
  mode: WakeWordEngineMode;
  label: string;
  limitationNote: string;
} {
  if (!isSpeechRecognitionSupported()) {
    return {
      mode: 'unsupported',
      label: 'Unavailable in this browser',
      limitationNote:
        'Voice activation is unavailable in this browser. Use Alt + Shift + C or type a command.',
    };
  }
  return {
    mode: 'active_tab_phrase_matcher',
    label: 'Wake word in this browser',
    limitationNote:
      'Allow microphone access and keep Zyon visible. Speech recognition may process audio online.',
  };
}

interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: {
    resultIndex?: number;
    results: {
      length: number;
      [index: number]: {
        isFinal: boolean;
        [index: number]: { transcript: string };
      };
    };
  }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: (track?: MediaStreamTrack) => void;
  stop: () => void;
  abort: () => void;
}

interface RecognitionWindow extends Window {
  SpeechRecognition?: new () => RecognitionLike;
  webkitSpeechRecognition?: new () => RecognitionLike;
}

export interface WakeWordStandbyOptions {
  onStatusChange: (status: WakeWordStatus, note?: string) => void;
  onMicLevel?: (rms: number, isTrackLive: boolean) => void;
  onWakeDetected: (trailingCommand: string) => void;
  onError: (message: string, code?: string) => void;
}

/** Opt-in wake matching only while this tab is visible. */
export class WakeWordStandbyEngine {
  private readonly options: WakeWordStandbyOptions;
  private input: VoiceInput | null = null;
  private generation = 0;
  private rafId: number | null = null;
  private recognition: RecognitionLike | null = null;
  private restartTimer: number | null = null;
  private greetingTimer: number | null = null;
  private unsubscribeSpeech?: () => void;
  private locale = recognitionLanguage();
  private lastEmitTime = 0;

  private active = false;
  private pausedForConversation = false;
  private disposed = false;
  private restartAttempts = 0;
  private triggeredCooldownUntil = 0;
  private visibilityListener: (() => void) | null = null;

  constructor(options: WakeWordStandbyOptions) {
    this.options = options;
  }

  public isActive(): boolean {
    return this.active && !this.disposed;
  }

  private hidden() {
    return document.visibilityState !== 'visible';
  }

  public isPausedForConversation(): boolean {
    return this.pausedForConversation;
  }

  public async start(): Promise<void> {
    if (this.disposed) return;
    if (this.hidden()) {
      this.stop('paused_background', 'Wake-word standby paused until Zyon is visible.');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.options.onStatusChange('unsupported', 'Microphone access is not supported in this browser.');
      this.options.onError(
        'Microphone access is not supported in this browser. Use the live conversation button instead.',
        'unsupported',
      );
      return;
    }

    if (!isSpeechRecognitionSupported()) {
      this.options.onStatusChange(
        'unsupported',
        'Automatic wake-word detection is not supported in this browser. Use the live conversation button or Alt+Shift+C.',
      );
      this.options.onError(
        'Automatic wake-word detection is not supported in this browser. Use the live conversation button or Alt+Shift+C instead.',
        'unsupported',
      );
      return;
    }

    const generation = ++this.generation;
    this.triggeredCooldownUntil = 0;
    this.active = true;
    this.pausedForConversation = false;
    this.restartAttempts = 0;
    this.attachVisibilityListener();
    this.options.onStatusChange('starting', 'Requesting microphone permission for wake-word standby…');

    try {
      const input = await acquireVoiceInput();
      if (!this.active || this.disposed || this.generation !== generation) {
        input.release();
        return;
      }
      this.teardownAudio();
      this.input = input;
      input.source.addEventListener('ended', this.onTrackEnded);
      this.startLocalMeter(input);
      this.unsubscribeSpeech?.();
      this.unsubscribeSpeech = observeWakeBlock(blocked => {
        this.clearRestartTimer();
        this.stopRecognition();
        if (this.pausedForConversation || !this.active || this.disposed || this.hidden()) return;
        if (!blocked) {
          this.restartTimer = window.setTimeout(() => this.startRecognitionLoop(), 100);
        }
      });

      if (this.pausedForConversation) return;
      if (this.hidden()) {
        this.stop('paused_background', 'Wake-word standby paused until Zyon is visible.');
        return;
      }

      this.options.onStatusChange('standby', BRAND.standby);
      this.startRecognitionLoop();
    } catch {
      if (!this.active || this.disposed || this.generation !== generation) return;
      this.stop('error', 'Microphone permission was denied or unavailable.');
      this.options.onError(
        'Microphone permission was denied. Use the live conversation button, Alt+Shift+C, or Type Command instead.',
        'not-allowed',
      );
    }
  }

  public pauseForConversation(): void {
    if (!this.active || this.disposed) return;
    this.pausedForConversation = true;
    this.clearRestartTimer();
    this.stopRecognition();
    this.options.onStatusChange('paused_conversation', 'Your conversation handles “Hey Zyon” while the microphone is on.');
  }

  public resumeFromConversation(): void {
    if (!this.active || this.disposed) return;
    this.pausedForConversation = false;
    this.restartAttempts = 0;
    this.triggeredCooldownUntil = Date.now() + 1200;

    if (this.hidden()) {
      this.stop('paused_background', 'Wake-word standby paused until Zyon is visible.');
      return;
    }

    if (this.input?.source.readyState !== 'live') {
      void this.start();
      return;
    }

    this.options.onStatusChange('standby', BRAND.standby);
    this.startRecognitionLoop();
  }

  public stop(finalStatus: WakeWordStatus = 'off', note = 'Wake-word standby is turned off.'): void {
    this.active = false;
    this.pausedForConversation = false;
    this.clearRestartTimer();
    this.stopRecognition();
    this.detachVisibilityListener();
    this.unsubscribeSpeech?.();
    this.unsubscribeSpeech = undefined;
    this.teardownAudio();
    this.options.onMicLevel?.(0, false);
    this.options.onStatusChange(finalStatus, note);
  }

  public dispose(): void {
    this.disposed = true;
    this.stop('off', 'Wake-word standby stopped.');
  }

  private onTrackEnded = () => {
    if (!this.active || this.disposed) return;
    const message = 'Microphone standby was stopped by the browser. Enable Wake Word again to resume.';
    this.stop('error', message);
    this.options.onError(message, 'track-ended');
  };

  private startLocalMeter(input: VoiceInput): void {
    const { analyser } = input;
    if (!analyser) {
      this.options.onMicLevel?.(0, true);
      return;
    }
    const time = new Float32Array(analyser.fftSize);
    const tick = (now: number) => {
      if (!this.active || this.disposed || this.input !== input) return;
      this.rafId = window.requestAnimationFrame(tick);
      if (this.pausedForConversation || document.visibilityState === 'hidden' || now - this.lastEmitTime < 90) return;
      this.lastEmitTime = now;
      analyser.getFloatTimeDomainData(time);
      let sum = 0;
      for (const sample of time) sum += sample * sample;
      this.options.onMicLevel?.(Math.min(1, Math.sqrt(sum / time.length) * 1.9), true);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private attachVisibilityListener(): void {
    this.detachVisibilityListener();
    this.visibilityListener = () => {
      if (!this.active || this.disposed) return;
      if (this.hidden()) {
        // App rechecks the stored preference and permission on return.
        this.stop('paused_background', 'Wake-word standby paused until Zyon is visible.');
      }
    };
    document.addEventListener('visibilitychange', this.visibilityListener);
  }

  private detachVisibilityListener(): void {
    if (this.visibilityListener) {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
  }

  private startRecognitionLoop(): void {
    if (!this.active || this.disposed || this.pausedForConversation) return;
    if (this.hidden() || !this.input || wakeBlocked()) return;

    const w = window as RecognitionWindow;
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) {
      this.stop('unsupported', 'Speech recognition is unavailable in this browser.');
      return;
    }

    this.stopRecognition();
    const rec = new Ctor();
    rec.lang = this.locale;
    rec.continuous = true;
    rec.interimResults = true;
    this.recognition = rec;

    let fatalError = false;
    let shouldBackoff = false;

    let processed = 0;
    let pendingGreeting = false;
    let greetingPrefix = '';
    let prefixExpires = 0;
    let preview = false;
    const current = () => this.recognition === rec && this.active && !this.disposed &&
      !this.pausedForConversation && !wakeBlocked() && !this.hidden();

    const trigger = (command: string) => {
      if (!current() || Date.now() < this.triggeredCooldownUntil) return;
      this.triggeredCooldownUntil = Date.now() + 2000;
      this.pausedForConversation = true;
      this.clearRestartTimer();
      this.stopRecognition();
      if (!preview) this.options.onStatusChange('triggered', BRAND.listening);
      markVoice('wake-detected');
      this.options.onWakeDetected(command);
    };

    rec.onresult = event => {
      if (!current()) return;
      const results = event.results;
      if (Date.now() < this.triggeredCooldownUntil) {
        processed = results.length;
        return;
      }

      // A continuous recognizer repeats all prior finals. Only inspect this
      // utterance, retaining any final prefix while its command is still interim.
      const parts: string[] = [];
      let final = true;
      for (let i = processed; i < results.length; i++) {
        parts.push(results[i][0]?.transcript ?? '');
        if (!results[i].isFinal) final = false;
      }
      const text = parts.join(' ').replace(/\s+/g, ' ').trim();
      if (final) processed = results.length;
      if (!text) {
        // An engine may retract the entire interim result before replacing it.
        if (preview && !pendingGreeting) {
          preview = false;
          this.options.onStatusChange('standby', BRAND.standby);
        }
        return;
      }
      let match = matchesWakeWord(text);
      // Some engines segment "Hey," and the name into adjacent final results.
      // Keep only an isolated salutation, never an earlier sentence.
      if (!match.matched && greetingPrefix && Date.now() < prefixExpires) {
        match = matchesWakeWord(`${greetingPrefix} ${text}`);
      }
      if (final) {
        greetingPrefix = !pendingGreeting && /^(?:hey|hi|hello|ok(?:ay)?)[,.!?]*$/iu.test(text) ? text : '';
        prefixExpires = Date.now() + 650;
      }
      if (!pendingGreeting && !match.matched) {
        if (preview) this.options.onStatusChange('standby', BRAND.standby);
        preview = false;
        return;
      }
      if (!preview) this.options.onStatusChange('triggered', BRAND.listening);
      if (final) markVoice('wake-final');
      preview = true;
      this.clearGreetingTimer();
      if (!final) return;
      const command = match.matched ? match.trailingCommand : text;
      if (command) {
        trigger(command);
      } else {
        // Some engines finalize the name just before the following command.
        pendingGreeting = true;
        this.greetingTimer = window.setTimeout(() => trigger(''), 220);
      }
    };

    rec.onerror = (event) => {
      if (!current()) return;
      this.clearGreetingTimer();
      if (event.error === 'language-not-supported' && this.locale === 'en-IN') {
        this.locale = 'en-US';
        return;
      }
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        fatalError = true;
        this.stop('error', 'Microphone permission was revoked. Wake-word standby is stopped.');
        this.options.onError(
          'Microphone permission was denied. Enable it in browser settings or use the live conversation button.',
          event.error,
        );
      } else if (event.error === 'audio-capture') {
        fatalError = true;
        this.stop('error', 'No microphone was found for wake-word standby.');
        this.options.onError('No microphone was found on this device.', event.error);
      } else if (event.error === 'network') {
        shouldBackoff = true;
        this.options.onStatusChange('standby', 'Browser speech matcher hit a network hiccup; retrying…');
      }
    };

    rec.onend = () => {
      if (!current()) return;
      if (pendingGreeting && this.greetingTimer !== null) {
        trigger('');
        return;
      }
      this.recognition = null;
      if (preview && !fatalError) this.options.onStatusChange('standby', BRAND.standby);
      if (!this.active || this.disposed || this.pausedForConversation || fatalError) return;
      if (this.hidden()) return;

      if (shouldBackoff) {
        this.restartAttempts = Math.min(5, this.restartAttempts + 1);
      } else {
        this.restartAttempts = 0;
      }

      this.clearRestartTimer();
      this.restartTimer = window.setTimeout(
        () => {
          if (this.active && !this.disposed && !this.pausedForConversation) {
            this.startRecognitionLoop();
          }
        },
        shouldBackoff ? Math.min(15000, 750 * 2 ** this.restartAttempts) : 180,
      );
    };

    try {
      startRecognition(rec, this.input.track);
    } catch {
      this.clearRestartTimer();
      this.restartTimer = window.setTimeout(() => {
        if (this.active && !this.disposed && !this.pausedForConversation) {
          this.startRecognitionLoop();
        }
      }, 600);
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private clearGreetingTimer() {
    if (this.greetingTimer !== null) window.clearTimeout(this.greetingTimer);
    this.greetingTimer = null;
  }

  private stopRecognition(): void {
    this.clearGreetingTimer();
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // Ignore.
      }
    }
  }

  private teardownAudio(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.input?.source.removeEventListener('ended', this.onTrackEnded);
    this.input?.release();
    this.input = null;
  }
}
