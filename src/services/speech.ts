import { speechDefaults, type SpeechPreferences } from '../../shared/voice';
import { playSarvam, prepareVoiceAudio, markVoice } from './sarvamSpeech';
import { canListenDuring, recognitionLanguage, spokenText, suspendStandby } from './voiceInputPolicy';
import { acquireVoiceInput, startRecognition, type VoiceInput } from './microphone';

export interface SpeechRecognitionEventLike {
  results: {
    length: number;
    [index: number]: {
      isFinal: boolean;
      [index: number]: {
        transcript: string;
      };
    };
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: (track?: MediaStreamTrack) => void;
  stop: () => void;
  abort: () => void;
}

interface SpeechRecognitionWindow extends Window {
  SpeechRecognition?: new () => SpeechRecognitionInstance;
  webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
}

let preferences = speechDefaults;
let configured = false;
let fallbackUntil = 0;
let preview: SpeechPreferences | undefined;
let natural: ReturnType<typeof playSarvam> | undefined;
let cancelPending: (() => void) | undefined;

export function configureSpeech(settings: SpeechPreferences, available: boolean) {
  if (preferences.speechProvider !== settings.speechProvider || available !== configured ||
      preferences.sarvamSpeaker !== settings.sarvamSpeaker) fallbackUntil = 0;
  preferences = settings;
  configured = available;
}

export function previewSpeech(settings: SpeechPreferences, speak: () => void) {
  preview = settings;
  if (settings.speechProvider === 'sarvam') fallbackUntil = 0;
  try { speak(); } finally { preview = undefined; }
}

export function unlockSpeech() {
  if (configured && preferences.speechProvider === 'sarvam') prepareVoiceAudio();
}

let cachedLastSpoken = '';
let releaseOutput: (() => void) | undefined;

function startOutput(keepWake: boolean) {
  const release = keepWake ? () => {} : suspendStandby();
  releaseOutput?.();
  releaseOutput = release;
  return () => {
    if (releaseOutput === release) releaseOutput = undefined;
    release();
  };
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as SpeechRecognitionWindow;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function getAvailableVoices(): SpeechSynthesisVoice[] {
  if (!isSpeechSynthesisSupported()) return [];
  const voices = window.speechSynthesis.getVoices();
  return [...voices].sort((a, b) => {
    const aEn = a.lang.toLowerCase().startsWith('en') ? 0 : 1;
    const bEn = b.lang.toLowerCase().startsWith('en') ? 0 : 1;
    if (aEn !== bEn) return aEn - bEn;
    return a.name.localeCompare(b.name);
  });
}

export function subscribeVoicesChanged(callback: () => void): () => void {
  if (!isSpeechSynthesisSupported()) return () => {};
  const synth = window.speechSynthesis;
  const handler = () => callback();
  if (typeof synth.addEventListener === 'function') {
    synth.addEventListener('voiceschanged', handler);
    return () => synth.removeEventListener('voiceschanged', handler);
  }
  const previous = synth.onvoiceschanged;
  synth.onvoiceschanged = handler;
  return () => {
    synth.onvoiceschanged = previous ?? null;
  };
}

export function getLastSpokenText(): string {
  return cachedLastSpoken;
}

export function setLastSpokenText(text: string): void {
  if (text.trim()) {
    cachedLastSpoken = text.trim();
  }
}

function createUtterance(text: string, options?: { rate?: number; pitch?: number; voiceName?: string }) {
  const voices = window.speechSynthesis.getVoices?.() ?? [];
  const voice = options?.voiceName ? voices.find(v => v.name === options.voiceName) : undefined;
  const pronunciationVoice = voice ?? voices.find(v => v.default);
  const utterance = new SpeechSynthesisUtterance(spokenText(text, pronunciationVoice?.name));
  if (voice) utterance.voice = voice;
  utterance.lang = voice?.lang ?? 'en-US';
  utterance.rate = Math.min(1.8, Math.max(0.6, options?.rate ?? 0.95));
  utterance.pitch = Math.min(1.4, Math.max(0.7, options?.pitch ?? 1.0));
  return utterance;
}

type SpeechOptions = {
    rate?: number;
    pitch?: number;
    voiceName?: string;
    onStart?: () => void;
    onPause?: () => void;
    onResume?: () => void;
    onEnd?: () => void;
    rememberAsLast?: boolean;
    allowWake?: boolean;
    onBlocked?: () => void;
  };

export function speakText(text: string, options?: SpeechOptions): boolean {
  const prefs = preview ?? preferences;
  const clean = text.trim();
  if (!clean) { options?.onEnd?.(); return false; }
  if (options?.rememberAsLast !== false) cachedLastSpoken = clean;
  // Acquire the next standby block before releasing the previous one.
  const release = startOutput(Boolean(options?.allowWake) && canListenDuring(clean));
  cancelPending?.();
  natural?.stop();
  natural = undefined;
  const owner = releaseOutput;
  const current = () => releaseOutput === owner;
  if (isSpeechSynthesisSupported()) {
    try { window.speechSynthesis.cancel(); } catch { /* Already stopped. */ }
  }
  let started = false;
  const start = () => {
    if (!current() || started) return;
    started = true;
    markVoice('speech-start');
    options?.onStart?.();
  };
  const finish = () => {
    if (!current()) return;
    natural = undefined;
    cancelPending = undefined;
    release();
    if (!started) options?.onBlocked?.();
    options?.onEnd?.();
  };
  cancelPending = () => { if (!started) options?.onBlocked?.(); };
  const browser = (remaining: string) => {
    if (!current()) return false;
    natural = undefined;
    if (!remaining || !isSpeechSynthesisSupported()) { finish(); return false; }
    return speakBrowser(remaining, {
      ...options, onStart: start, onEnd: finish,
      onPause: () => { if (current()) options?.onPause?.(); },
      onResume: () => { if (current()) options?.onResume?.(); },
    }, prefs.speechVolume);
  };
  if (configured && prefs.speechProvider === 'sarvam' && Date.now() >= fallbackUntil && typeof Audio !== 'undefined') {
    try {
      natural = playSarvam(clean, prefs, {
        start, end: finish, blocked: finish,
        pause: () => options?.onPause?.(), resume: () => options?.onResume?.(),
        fallback: rest => {
          if (!current()) return;
          // A last-segment playback interruption has no unread text. Keep
          // the selected voice for Repeat instead of forcing browser speech.
          if (!rest) { finish(); return; }
          fallbackUntil = Date.now() + 60000;
          window.dispatchEvent(new Event('zyon-voice-fallback'));
          browser(rest);
        },
      });
      return true;
    } catch { /* Browser audio not available. */ }
  }
  return browser(clean);
}

function speakBrowser(cleaned: string, options: SpeechOptions, volume: number): boolean {
  const owner = releaseOutput;
  let startupTimer: number | undefined;
  let ended = false;
  const finish = () => {
    if (ended) return;
    ended = true;
    window.clearTimeout(startupTimer);
    options?.onEnd?.();
  };
  try {
    const utterance = createUtterance(cleaned, options);
    utterance.volume = volume;

    utterance.onstart = () => {
      window.clearTimeout(startupTimer);
      if (!ended && releaseOutput === owner) options?.onStart?.();
    };
    utterance.onpause = () => options?.onPause?.();
    utterance.onresume = () => options?.onResume?.();
    utterance.onend = finish;
    utterance.onerror = finish;

    // A browser can silently block synthesized audio after restoring a tab.
    // Release the turn so the mic and any queued camera reply can continue.
    startupTimer = window.setTimeout(() => {
      if (releaseOutput !== owner || window.speechSynthesis.speaking) return;
      try { window.speechSynthesis.cancel(); } catch { /* No queued speech. */ }
      finish();
    }, 1800);
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    finish();
    return false;
  }
}

export function pauseSpeaking(): boolean {
  if (natural) return natural.pause();
  if (!isSpeechSynthesisSupported()) return false;
  try {
    if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
      window.speechSynthesis.pause();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function resumeSpeaking(): boolean {
  if (natural) return natural.resume();
  if (!isSpeechSynthesisSupported()) return false;
  try {
    if (window.speechSynthesis.paused) {
      window.speechSynthesis.resume();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function stopSpeaking(): void {
  cancelPending?.();
  cancelPending = undefined;
  natural?.stop();
  natural = undefined;
  releaseOutput?.();
  releaseOutput = undefined;
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore browser cancellation errors.
  }
}

export type AutoSpeakResult = 'started' | 'blocked' | 'unsupported';

export function attemptAutoSpeak(text: string, options?: SpeechOptions): Promise<AutoSpeakResult> {
  if (!text.trim() || (!isSpeechSynthesisSupported() && !configured)) return Promise.resolve('unsupported');
  return new Promise(resolve => {
    let started = false;
    speakText(text, {
      ...options,
      onStart: () => { started = true; resolve('started'); options?.onStart?.(); },
      onBlocked: () => resolve('blocked'),
      onEnd: () => { if (started) options?.onEnd?.(); },
    });
  });
}

export type MicPermissionState = 'granted' | 'prompt' | 'denied' | 'unsupported';

export async function checkMicrophonePermissionState(): Promise<MicPermissionState> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return 'unsupported';
  }
  if (!navigator.permissions || typeof navigator.permissions.query !== 'function') {
    return 'prompt';
  }
  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    if (status.state === 'granted' || status.state === 'denied' || status.state === 'prompt') {
      return status.state;
    }
    return 'prompt';
  } catch {
    return 'prompt';
  }
}

export function startListening(callbacks: {
  /** Live sessions own this input across turns. One-shot commands acquire their own lease. */
  track?: MediaStreamTrack;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError: (message: string, errorCode?: string) => void;
  onEnd: () => void;
}): (() => void) | null {
  if (document.visibilityState !== 'visible') {
    callbacks.onEnd();
    return null;
  }
  if (!isSpeechRecognitionSupported()) {
    callbacks.onError(
      'Voice recognition is not supported in this browser. You can use a screen reader, keyboard, or type your commands instead.',
      'unsupported',
    );
    callbacks.onEnd();
    return null;
  }

  const w = window as SpeechRecognitionWindow;
  const RecognitionCtor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!RecognitionCtor) {
    callbacks.onError(
      'Voice recognition is unavailable in this browser. Please type your command instead.',
      'unsupported',
    );
    callbacks.onEnd();
    return null;
  }

  const recognition = new RecognitionCtor();
  markVoice('recognition-start');
  const releaseStandby = callbacks.track ? undefined : suspendStandby();
  recognition.lang = recognitionLanguage();
  recognition.continuous = false;
  recognition.interimResults = true;

  let input: VoiceInput | undefined;
  let ended = false;
  let started = false;

  function finish(stop = false) {
    if (ended) return;
    ended = true;
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
    document.removeEventListener('visibilitychange', onVisibility);
    input?.source.removeEventListener('ended', onInputEnded);
    if (stop && started) {
      try { recognition.abort(); } catch { /* Recognition already ended. */ }
    }
    input?.release();
    releaseStandby?.();
    callbacks.onEnd();
  }

  recognition.onresult = (event) => {
    if (ended || document.visibilityState !== 'visible') return;
    // Results are cumulative. Wait for all segments, but don't wait for the
    // browser's separate, sometimes delayed, end-of-session notification.
    const parts: string[] = [];
    let final = true;
    for (let i = 0; i < event.results.length; i++) {
      const result = event.results[i];
      parts.push(result[0]?.transcript ?? '');
      if (!result.isFinal) final = false;
    }
    const text = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (final) markVoice('recognition-final');
    callbacks.onTranscript(text, final);
    if (final) finish(true);
  };

  function onInputEnded() {
    recognition.onerror?.({ error: 'audio-capture' });
  }

  function onVisibility() {
    if (document.visibilityState !== 'visible') finish(true);
  }
  document.addEventListener('visibilitychange', onVisibility);

  recognition.onerror = (event) => {
    if (ended) return;
    if (event.error === 'language-not-supported' && recognition.lang === 'en-IN') {
      recognition.lang = 'en-US';
      recognition.onend = () => {
        if (ended) return;
        recognition.onend = () => finish();
        begin(callbacks.track ?? input?.track);
      };
      return;
    }
    switch (event.error) {
      case 'no-speech':
        callbacks.onError(
          'No speech was detected. Press the voice button to try again, or type your command.',
          event.error,
        );
        break;
      case 'not-allowed':
      case 'service-not-allowed':
        callbacks.onError(
          'Microphone permission was denied. Allow microphone access in your browser settings, or continue using keyboard and screen-reader controls.',
          event.error,
        );
        break;
      case 'audio-capture':
        callbacks.onError(
          'No microphone was found on this device. You can continue using text input and screen-reader navigation.',
          event.error,
        );
        break;
      case 'network':
        callbacks.onError(
          'A network interruption stopped voice recognition. Please try again or type your command.',
          event.error,
        );
        break;
      case 'aborted':
        // User intentionally cancelled.
        break;
      default:
        callbacks.onError(
          'Voice recognition could not finish. Please try again or type your command.',
          event.error,
        );
        break;
    }
    finish(true);
  };

  recognition.onend = () => finish();

  function begin(track?: MediaStreamTrack) {
    try {
      started = true;
      startRecognition(recognition, track);
    } catch {
      callbacks.onError(
        'Could not start microphone listening. Please check that no other app is using the microphone.',
        'start-failed',
      );
      finish();
    }
  }

  if (callbacks.track || typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    begin(callbacks.track);
  } else {
    void acquireVoiceInput().then(mic => {
      if (ended) { mic.release(); return; }
      input = mic;
      mic.source.addEventListener('ended', onInputEnded);
      begin(mic.track);
    }, error => {
      recognition.onerror?.({
        error: error?.name === 'NotAllowedError' || error?.name === 'SecurityError' ? 'not-allowed' : 'audio-capture',
      });
    });
  }

  return ended ? null : () => finish(true);
}
