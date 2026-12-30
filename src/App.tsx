import { needsVisualMemory } from '../shared/visualIntent';
import { speechDefaults } from '../shared/voice';
import { configureSpeech, unlockSpeech } from './services/speech';
import { markVoice } from './services/sarvamSpeech';
import { BRAND } from '../shared/brand';
import { DEFAULT_BANK_ID } from '../shared/storage';
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AppShell } from './components/AppShell';
import { VoiceControlBar } from './components/VoiceControlBar';
import { GuideMePanel } from './components/GuideMePanel';
import { LiveConversationOverlay } from './components/LiveConversationOverlay';
import { visiblePhase, type LiveAssistantPhase } from './components/ai/activity';
import { IntelligenceSphere } from './components/ai/IntelligenceSphere';
import { Starfield } from './components/ai/Starfield';
import { DashboardPage } from './pages/DashboardPage';
import { VisualAssistantPage } from './pages/VisualAssistantPage';
import { MemoryPage } from './pages/MemoryPage';
import { ComparePage } from './pages/ComparePage';
import { SettingsPage } from './pages/SettingsPage';
import {
  analyzeImage,
  askAssistant,
  fetchConversation,
  fetchHealth,
  fetchMemoryHistory,
  fetchSettings,
  recallObservations,
  retainObservation,
  updateSettings,
} from './services/api';
import { LiveAudioEngine, type AudioMeterSnapshot } from './services/liveConversationEngine';
import { listenForWelcomeCommand, welcomeMessage } from './services/welcomeCommands';
import { canListenDuring } from './services/voiceInputPolicy';
import {
  WAKE_WORD_RESPONSE,
  listenForLiveWake,
  matchesWakeWord,
  wakeRequest,
  WakeWordStandbyEngine,
  type WakeWordStatus,
} from './services/wakeWordService';
import { VoiceStartupBanner, type StartupBannerMode } from './components/VoiceStartupBanner';
import {
  attemptAutoSpeak,
  checkMicrophonePermissionState,
  getLastSpokenText,
  isSpeechRecognitionSupported,
  pauseSpeaking,
  resumeSpeaking,
  speakText,
  startListening,
  stopSpeaking,
  type MicPermissionState,
} from './services/speech';
import {
  GUIDE_STEPS,
  HELP_COMMANDS_MESSAGE,
  VOICE_INTRO_MESSAGE,
  VOICE_ONBOARDING_MESSAGE,
  parseVoiceCommand,
  needsLiveMemory,
} from './services/voiceCommands';
import type {
  AppSettings,
  AssistantVoiceSignal,
  ConversationEntry,
  HealthResponse,
  HindsightStatus,
  MemoryRecord,
  NavSection,
  SpeechStatus,
  SuggestedMemory,
} from './types';

const DEFAULT_SETTINGS: AppSettings = {
  ...speechDefaults,
  autoSpeak: true,
  voiceAssistantEnabled: true,
  speechRate: 0.95,
  speechPitch: 1.0,
  voiceName: '',
  responseLength: 'concise',
  largeTextScale: 'large',
  highContrastBoost: false,
  reducedMotion: false,
  screenReaderMode: false,
  onboardingCompleted: false,
  consentAlwaysAsk: true,
  wakeWordEnabled: false,
  liveAnnouncementMode: 'important',
  liveSampleIntervalSec: 7,
  hindsightBankId: DEFAULT_BANK_ID,
};

const SECTION_SPOKEN_NAMES: Record<NavSection, string> = {
  dashboard: 'Dashboard',
  assistant: 'Visual Assistant',
  memory: 'Memory Library',
  compare: 'Compare',
  settings: 'Settings',
};

function useMotionPreference() {
  const [reduce, setReduce] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduce(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return reduce;
}

const silence: AudioMeterSnapshot = { rms:0, bands:new Array(24).fill(0), isTrackLive:false };

export default function App() {
  const reducedBySystem = useMotionPreference();
  const [cameraSignal, setCameraSignal] = useState(0);
  const [composeSignal, setComposeSignal] = useState(0);
  const [processing, setProcessing] = useState(false);
  const [onboardingRequest, setOnboardingRequest] = useState(0);
  const [activeSection, setActiveSection] = useState<NavSection>('dashboard');
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [navHistory, setNavHistory] = useState<NavSection[]>([]);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [memoryStatus, setMemoryStatus] = useState<HindsightStatus | null>(null);
  const [conversation, setConversation] = useState<ConversationEntry[]>([]);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [voicePreferencesLoaded, setVoicePreferencesLoaded] = useState(false);
  const [visionConfigured, setVisionConfigured] = useState(false);
  const [loading, setLoading] = useState(true);

  const [speechStatus, setSpeechStatus] = useState<SpeechStatus>('idle');
  const [hasLastSpoken, setHasLastSpoken] = useState(false);
  const [politeAnnouncement, setPoliteAnnouncement] = useState('');
  const [assertiveAnnouncement, setAssertiveAnnouncement] = useState('');
  const pendingAnnouncement = useRef<{ id: number; priority: 'polite' | 'assertive' } | null>(null);

  const [compareMemoryId, setCompareMemoryId] = useState<string | null>(null);
  const [sampleSignal, setSampleSignal] = useState(0);
  const [voiceSignal, setVoiceSignal] = useState<AssistantVoiceSignal | null>(null);
  const [memorySearchSignal, setMemorySearchSignal] = useState<{ nonce: number; query: string } | null>(null);

  const [voiceListening, setVoiceListening] = useState(false);
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceStatusMessage, setVoiceStatusMessage] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [guideStepIndex, setGuideStepIndex] = useState(0);
  const [startupBannerMode, setStartupBannerMode] = useState<StartupBannerMode>(null);
  const [micPermission, setMicPermission] = useState<MicPermissionState>('prompt');
  const [welcomeTurn, setWelcomeTurn] = useState<number | null>(null);

  // Continuous live voice conversation state
  const [liveSessionActive, setLiveSessionActive] = useState(false);
  const [liveOverlayOpen, setLiveOverlayOpen] = useState(false);
  const [livePhase, setLivePhase] = useState<LiveAssistantPhase>('idle');
  // High-frequency samples belong to the canvas, not the React render loop.
  const audioMeter = useRef<AudioMeterSnapshot>(silence);
  const turnGeneration = useRef(0);
  const livePlayback = useRef<(text:string, after?: () => void, voiceName?: string) => void>(() => {});
  const singleCommandGeneration = useRef(0);
  const [liveMicLive, setLiveMicLive] = useState(false);
  const [liveMuted, setLiveMuted] = useState(false);
  const [liveInterim, setLiveInterim] = useState('');
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveStatusNote, setLiveStatusNote] = useState('');
  const [pendingVoiceMemory, setPendingVoiceMemory] = useState<SuggestedMemory | null>(null);
  const [savingVoiceMemory, setSavingVoiceMemory] = useState(false);
  const savingSession = useRef<number | null>(null);

  // Wake-word standby and continuous live camera context state
  const [wakeWordStatus, setWakeWordStatus] = useState<WakeWordStatus>('off');
  const [wakeWordNote, setWakeWordNote] = useState('');
  const [liveCameraActive, setLiveCameraActive] = useState(false);

  const stopVoiceRef = useRef<(() => void) | null>(null);
  const lastSpokenRef = useRef<string>('');
  const signalNonceRef = useRef<number>(1);
  const hasIntroducedRef = useRef<boolean>(false);
  const startupAttemptedRef = useRef<boolean>(false);

  const audioEngineRef = useRef<LiveAudioEngine | null>(null);
  const wakeWordEngineRef = useRef<WakeWordStandbyEngine | null>(null);
  const shouldResumeWakeRef = useRef(false);
  const liveSceneContextRef = useRef('');
  const liveStopRecogRef = useRef<(() => void) | null>(null);
  const liveWakeRef = useRef<ReturnType<typeof listenForLiveWake> | null>(null);
  const liveActiveRef = useRef(false);
  const liveMutedRef = useRef(false);
  const livePhaseRef = useRef<LiveAssistantPhase>('idle');
  const liveReconnectAttemptsRef = useRef(0);
  const liveReconnectTimerRef = useRef<number | null>(null);
  const liveSessionGenRef = useRef(0);
  const speechGenRef = useRef(0);
  const pendingVoiceMemoryRef = useRef<SuggestedMemory | null>(null);
  const conversationRef = useRef<ConversationEntry[]>([]);
  const activeImageCtxRef = useRef<{
    imageBase64: string | null;
    mimeType: string;
    imageLabel: string;
    cameraActive: boolean;
  }>({ imageBase64: null, mimeType: 'image/jpeg', imageLabel: '', cameraActive: false });
  const captureFrameRef = useRef<(() => { imageBase64: string; mimeType: string } | null) | null>(null);
  const startLiveTurnRef = useRef<() => void>(() => {});
  const handleLiveUtteranceRef = useRef<(text: string, cameraOpened?: boolean) => Promise<void>>(async () => {});
  const pendingCameraTask = useRef<'read' | 'describe' | { question: string } | null>(null);
  const triggerWakeGreetingRef = useRef<(trailing?: string) => void>(() => {});

  // A previously delivered camera or voice intent must never replay on remount.
  useEffect(() => {
    if (activeSection !== 'memory') setMemorySearchSignal(null);
    if (activeSection === 'assistant') return;
    pendingCameraTask.current = null;
    setVoiceSignal(null);
    setSampleSignal(0);
    setCameraSignal(0);
    setComposeSignal(0);
    setProcessing(false);
    setLiveCameraActive(false);
    liveSceneContextRef.current = '';
    captureFrameRef.current = null;
    activeImageCtxRef.current = { imageBase64: null, mimeType: 'image/jpeg', imageLabel: '', cameraActive: false };
  }, [activeSection]);

  useEffect(() => {
    conversationRef.current = conversation;
  }, [conversation]);

  useEffect(() => {
    pendingVoiceMemoryRef.current = pendingVoiceMemory;
  }, [pendingVoiceMemory]);

  useEffect(() => () => {
    window.clearTimeout(pendingAnnouncement.current?.id);
    pendingAnnouncement.current = null;
  }, []);

  const announce = useCallback((msg: string, priority: 'polite' | 'assertive' = 'polite') => {
    const cleaned = msg.trim();
    if (!cleaned) return;
    // A permission error can arrive in the same frame as the request.
    // Only announce the current state, giving an incoming alert priority.
    if (priority === 'polite' && pendingAnnouncement.current?.priority === 'assertive') return;
    window.clearTimeout(pendingAnnouncement.current?.id);
    setVoiceStatusMessage(cleaned);
    setPoliteAnnouncement('');
    setAssertiveAnnouncement('');
    const publish = priority === 'assertive' ? setAssertiveAnnouncement : setPoliteAnnouncement;
    const id = window.setTimeout(() => {
      pendingAnnouncement.current = null;
      publish(cleaned);
    }, 20);
    pendingAnnouncement.current = { id, priority };
  }, []);

  const handleSpeak = useCallback(
    (text: string, opts?: { force?: boolean; voiceName?: string }) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      lastSpokenRef.current = cleaned;
      setHasLastSpoken(true);

      // Avoid conflicting duplicate speech when screen-reader mode is enabled unless explicitly requested.
      if (settings.screenReaderMode && !opts?.force) {
        return;
      }

      if (liveActiveRef.current) {
        livePlayback.current(cleaned, undefined, opts?.voiceName);
        return;
      }
      setWelcomeTurn(null);
      const playback = ++speechGenRef.current;
      setSpeechStatus('idle');
      const update = (state: SpeechStatus) => {
        if (playback === speechGenRef.current) setSpeechStatus(state);
      };
      speakText(cleaned, {
        allowWake: true,
        rate: settings.speechRate,
        pitch: settings.speechPitch,
        voiceName: opts?.voiceName ?? settings.voiceName,
        onStart: () => {
          update('speaking');
          if (cleaned === VOICE_INTRO_MESSAGE && playback === speechGenRef.current) setWelcomeTurn(playback);
        },
        onPause: () => update('paused'),
        onResume: () => update('speaking'),
        onEnd: () => update('idle'),
      });
    },
    [settings.screenReaderMode, settings.speechRate, settings.speechPitch, settings.voiceName],
  );

  const handleStopSpeaking = useCallback(() => {
    setWelcomeTurn(null);
    speechGenRef.current++;
    stopSpeaking();
    audioEngineRef.current?.setAiSpeaking(false);
    setSpeechStatus('idle');
    if (liveActiveRef.current && !liveMutedRef.current) startLiveTurnRef.current();
    else if (liveActiveRef.current) {
      livePhaseRef.current = 'paused';
      setLivePhase('paused');
    }
    announce('Speech stopped.');
  }, [announce]);

  const handlePauseSpeaking = useCallback(() => {
    pauseSpeaking();
  }, []);

  const handleResumeSpeaking = useCallback(() => {
    resumeSpeaking();
  }, []);

  const handleRepeatLast = useCallback(() => {
    const text = lastSpokenRef.current || getLastSpokenText();
    if (text) {
      handleSpeak(text, { force: true });
      announce('Repeating last response.');
    } else {
      announce('There is no previous response to repeat yet.');
    }
  }, [handleSpeak, announce]);

  const navigateTo = useCallback(
    (section: NavSection, announceNav = false) => {
      setLiveOverlayOpen(false);
      if (activeSection !== section) {
        setNavHistory((hist) => [...hist.slice(-10), activeSection]);
        setActiveSection(section);
      }
      if (announceNav) {
        announce(`Opened ${SECTION_SPOKEN_NAMES[section]}.`);
      }
    },
    [activeSection, announce],
  );

  const handleGoBack = useCallback(() => {
    const previous = navHistory.at(-1);
    const message = previous ? `Returned to ${SECTION_SPOKEN_NAMES[previous]}.` : 'You are already on the starting page.';
    if (previous) {
      setLiveOverlayOpen(false);
      setNavHistory(hist => hist.slice(0, -1));
      setActiveSection(previous);
    }
    announce(message);
    handleSpeak(message);
  }, [navHistory, announce, handleSpeak]);

  const speakGuideStep = useCallback(
    (index: number, force = false) => {
      const step = GUIDE_STEPS[index];
      if (!step) return;
      const text = `${step.title}. ${step.summary} ${step.voiceHint}`;
      announce(step.title);
      handleSpeak(text, { force });
    },
    [announce, handleSpeak],
  );

  const handleOpenGuide = useCallback(() => {
    setShowOnboarding(false);
    setGuideStepIndex(0);
    setGuideOpen(true);
    speakGuideStep(0);
  }, [speakGuideStep]);

  const handleGuideNext = useCallback(() => {
    const next = Math.min(GUIDE_STEPS.length - 1, guideStepIndex + 1);
    setGuideStepIndex(next);
    speakGuideStep(next);
  }, [guideStepIndex, speakGuideStep]);

  const handleGuidePrev = useCallback(() => {
    const prev = Math.max(0, guideStepIndex - 1);
    setGuideStepIndex(prev);
    speakGuideStep(prev);
  }, [guideStepIndex, speakGuideStep]);

  const handleGuideStop = useCallback(() => {
    setGuideOpen(false);
    announce('Guide closed.');
    handleSpeak('Guide closed.');
  }, [announce, handleSpeak]);

  const handleSkipOnboarding = useCallback(() => {
    setShowOnboarding(false);
    handleStopSpeaking();
    announce('Onboarding skipped.');
    void updateSettings({ onboardingCompleted: true })
      .then((res) => setSettings(res.settings))
      .catch(() => {});
  }, [announce, handleStopSpeaking]);

  const handleReplayOnboarding = useCallback(() => {
    setShowOnboarding(true);
    setOnboardingRequest(n => n + 1);
    announce('Voice welcome guide opened.');
    handleSpeak(VOICE_ONBOARDING_MESSAGE, { force: true });
  }, [announce, handleSpeak]);

  const dispatchAssistantSignal = useCallback(
    (action: AssistantVoiceSignal['action'], text?: string) => {
      signalNonceRef.current += 1;
      setVoiceSignal({ nonce: signalNonceRef.current, action, text });
    },
    [],
  );

  useEffect(() => {
    configureSpeech(settings, voicePreferencesLoaded && Boolean(health?.speech?.configured));
  }, [settings, voicePreferencesLoaded, health?.speech?.configured]);

  useEffect(() => {
    const fallback = () => {
      const note = 'Natural voice interrupted. Using browser speech. Repeat if you missed anything.';
      setVoiceStatusMessage(note);
      announce(note);
    };
    window.addEventListener('zyon-voice-fallback', fallback);
    window.addEventListener('pointerdown', unlockSpeech);
    window.addEventListener('keydown', unlockSpeech);
    return () => {
      window.removeEventListener('zyon-voice-fallback', fallback);
      window.removeEventListener('pointerdown', unlockSpeech);
      window.removeEventListener('keydown', unlockSpeech);
    };
  }, [announce]);

  const refreshData = useCallback(async () => {
    const [healthRes, historyRes, convRes, settingsRes] = await Promise.all([
      fetchHealth().catch(() => null),
      fetchMemoryHistory().catch(() => null),
      fetchConversation().catch(() => null),
      fetchSettings().catch(() => null),
    ]);

    if (healthRes) {
      setHealth(healthRes);
      setVisionConfigured(healthRes.vision.configured);
      setMemoryStatus(healthRes.memory);
    }
    if (historyRes) {
      setMemories(historyRes.memories);
      setMemoryStatus(historyRes.memoryStatus);
    }
    if (convRes) {
      setConversation(convRes.entries);
    }
    if (settingsRes) {
      setSettings(settingsRes.settings);
      setVoicePreferencesLoaded(true);
      setMemoryStatus(settingsRes.memoryStatus);
      setVisionConfigured(settingsRes.visionConfigured);
    }
  }, []);

  const refreshMemoriesOnly = useCallback(async () => {
    const [historyRes, healthRes] = await Promise.all([
      fetchMemoryHistory(),
      fetchHealth().catch(() => null),
    ]);
    setMemories(historyRes.memories);
    setMemoryStatus(historyRes.memoryStatus);
    if (healthRes) setHealth(healthRes);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        await refreshData();
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
      liveActiveRef.current = false;
      liveSessionGenRef.current++;
      speechGenRef.current++;
      singleCommandGeneration.current++;
      shouldResumeWakeRef.current = false;
      if (liveReconnectTimerRef.current !== null) {
        window.clearTimeout(liveReconnectTimerRef.current);
      }
      liveStopRecogRef.current?.();
      liveWakeRef.current?.stop();
      liveWakeRef.current = null;
      audioEngineRef.current?.dispose();
      wakeWordEngineRef.current?.dispose();
      wakeWordEngineRef.current = null;
      stopVoiceRef.current?.();
      stopSpeaking();
    };
  }, [refreshData]);

  // Accessible keyboard shortcut (Alt + Shift + C) fallback for voice activation
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.repeat && event.altKey && event.shiftKey && event.code === 'KeyC') {
        if (document.querySelector('dialog[open]')) return;
        event.preventDefault();
        triggerWakeGreetingRef.current('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const stopWakeWordStandby = useCallback(
    (persistPreference = false) => {
      shouldResumeWakeRef.current = false;
      wakeWordEngineRef.current?.stop('off', 'Wake-word standby is turned off.');
      setWakeWordStatus('off');
      setWakeWordNote('Wake-word standby is turned off.');
      if (persistPreference) {
        void updateSettings({ wakeWordEnabled: false })
          .then((res) => setSettings(res.settings))
          .catch(() => {});
      }
      announce('Wake-word standby turned off.');
    },
    [announce],
  );

  const startWakeWordStandby = useCallback(
    async (persistPreference = false) => {
      if (liveActiveRef.current) {
        shouldResumeWakeRef.current = true;
        setWakeWordStatus('paused_conversation');
        setWakeWordNote('Say “Hey Zyon” to interrupt a reply or resume a quiet conversation.');
        if (persistPreference) {
          void updateSettings({ wakeWordEnabled: true })
            .then((res) => setSettings(res.settings))
            .catch(() => {});
        }
        announce('Wake-word standby will resume after your live conversation ends.');
        return;
      }

      if (!wakeWordEngineRef.current) {
        wakeWordEngineRef.current = new WakeWordStandbyEngine({
          onStatusChange: (status, note) => {
            setWakeWordStatus(status);
            setWakeWordNote(note ?? '');
          },
          onWakeDetected: (trailingCommand) => {
            triggerWakeGreetingRef.current(trailingCommand);
          },
          onError: (msg, code) => {
            if (code === 'not-allowed') {
              setMicPermission('denied');
              setStartupBannerMode('mic_denied');
            }
            setVoiceError(msg);
            announce(msg, 'assertive');
          },
        });
      }

      shouldResumeWakeRef.current = true;
      if (persistPreference) {
        void updateSettings({ wakeWordEnabled: true })
          .then((res) => setSettings(res.settings))
          .catch(() => {});
      }
      if (wakeWordEngineRef.current.isActive()) return;
      await wakeWordEngineRef.current.start();
      if (wakeWordEngineRef.current?.isActive()) {
        setVoiceError(null);
        setMicPermission('granted');
        setStartupBannerMode(mode => mode === 'mic_prompt' || mode === 'mic_denied' ? null : mode);
        announce('Wake-word standby is enabled in this tab.');
      } else if (!liveActiveRef.current) {
        shouldResumeWakeRef.current = false;
      }
    },
    [announce],
  );

  // Restore an explicit preference only with existing browser authorization.
  // A first visit, a denied grant, or a hidden tab must not open the microphone.
  useEffect(() => {
    if (loading || !settings.voiceAssistantEnabled || !settings.wakeWordEnabled) return;
    let cancelled = false;
    const restore = async () => {
      if (document.visibilityState !== 'visible' || liveActiveRef.current || wakeWordEngineRef.current?.isActive()) return;
      const permission = await checkMicrophonePermissionState();
      if (cancelled || document.visibilityState !== 'visible' || permission !== 'granted' || liveActiveRef.current) return;
      if (!wakeWordEngineRef.current?.isActive()) void startWakeWordStandby(false);
    };
    void restore();
    document.addEventListener('visibilitychange', restore);
    window.addEventListener('pageshow', restore);
    window.addEventListener('online', restore);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', restore);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('online', restore);
    };
  }, [loading, settings.voiceAssistantEnabled, settings.wakeWordEnabled, startWakeWordStandby]);

  const toggleWakeWordStandby = useCallback(() => {
    const isCurrentlyActive =
      wakeWordStatus === 'standby' ||
      wakeWordStatus === 'starting' ||
      wakeWordStatus === 'triggered' ||
      wakeWordStatus === 'paused_conversation' ||
      wakeWordStatus === 'paused_background';
    if (isCurrentlyActive) {
      stopWakeWordStandby(true);
    } else {
      void startWakeWordStandby(true);
    }
  }, [startWakeWordStandby, stopWakeWordStandby, wakeWordStatus]);

  const setPhase = useCallback((next: LiveAssistantPhase) => {
    livePhaseRef.current = next;
    setLivePhase(next);
    if (next !== 'speaking') audioEngineRef.current?.setAiSpeaking(false);
  }, []);

  const clearReconnectTimer = useCallback(() => {
    if (liveReconnectTimerRef.current !== null) {
      window.clearTimeout(liveReconnectTimerRef.current);
      liveReconnectTimerRef.current = null;
    }
  }, []);

  const stopLiveRecognitionHandle = useCallback(() => {
    liveWakeRef.current?.stop();
    liveWakeRef.current = null;
    turnGeneration.current++;
    const stop = liveStopRecogRef.current;
    liveStopRecogRef.current = null;
    stop?.();
  }, []);

  const appendConversation = useCallback((newEntries: ConversationEntry[]) => {
    const next = [...conversationRef.current, ...newEntries];
    conversationRef.current = next;
    setConversation(next);
  }, []);

  const speakInLiveSession = useCallback(
    (text: string, afterPlayback?: () => void, voiceName?: string) => {
      const cleaned = text.trim();
      if (!cleaned) {
        if (afterPlayback) afterPlayback();
        else if (liveActiveRef.current && !liveMutedRef.current) {
          startLiveTurnRef.current();
        }
        return;
      }

      lastSpokenRef.current = cleaned;
      setHasLastSpoken(true);

      const mySessionGen = liveSessionGenRef.current;
      speechGenRef.current += 1;
      const mySpeechGen = speechGenRef.current;

      if (!liveActiveRef.current) return;
      clearReconnectTimer();
      // Keep wake feedback visible until the browser actually starts playback.
      const greeting = cleaned === WAKE_WORD_RESPONSE;
      setPhase(greeting ? 'listening' : 'speaking');
      audioEngineRef.current?.setAiSpeaking(false);
      setSpeechStatus('idle');
      stopLiveRecognitionHandle();

      speakText(cleaned, {
        rate: settings.speechRate,
        pitch: settings.speechPitch,
        voiceName: voiceName ?? settings.voiceName,
        onStart: () => {
          if (mySpeechGen !== speechGenRef.current) return;
          if (greeting) setPhase('speaking');
          setSpeechStatus('speaking');
          audioEngineRef.current?.setAiSpeaking(true);
        },
        onPause: () => {
          if (mySpeechGen !== speechGenRef.current) return;
          setSpeechStatus('paused');
          audioEngineRef.current?.setAiSpeaking(false);
        },
        onResume: () => {
          if (mySpeechGen !== speechGenRef.current) return;
          setSpeechStatus('speaking');
          audioEngineRef.current?.setAiSpeaking(true);
        },
        onEnd: () => {
          if (mySpeechGen !== speechGenRef.current) return;
          setSpeechStatus('idle');
          audioEngineRef.current?.setAiSpeaking(false);
          if (mySessionGen !== liveSessionGenRef.current) return;
          if (afterPlayback) {
            afterPlayback();
            return;
          }
          if (liveActiveRef.current && !liveMutedRef.current) {
            window.setTimeout(() => {
              if (
                mySessionGen === liveSessionGenRef.current &&
                mySpeechGen === speechGenRef.current &&
                liveActiveRef.current &&
                !liveMutedRef.current
              ) {
                startLiveTurnRef.current();
              }
            }, 100);
          } else if (liveActiveRef.current && liveMutedRef.current) {
            setPhase('paused');
          }
        },
      });
    },
    [clearReconnectTimer, setPhase, settings.speechPitch, settings.speechRate, settings.voiceName, stopLiveRecognitionHandle],
  );

  useEffect(() => { livePlayback.current = speakInLiveSession; }, [speakInLiveSession]);

  const endLiveConversation = useCallback(
    () => {
      liveSessionGenRef.current += 1;
      speechGenRef.current += 1;
      liveActiveRef.current = false;
      liveMutedRef.current = false;
      liveReconnectAttemptsRef.current = 0;

      clearReconnectTimer();
      stopLiveRecognitionHandle();
      stopSpeaking();
      audioEngineRef.current?.dispose();
      audioEngineRef.current = null;

      setSpeechStatus('idle');
      setLiveSessionActive(false);
      setLiveOverlayOpen(false);
      setLiveMicLive(false);
      setLiveMuted(false);
      setLiveInterim('');
      audioMeter.current = silence;
      savingSession.current = null;
      pendingVoiceMemoryRef.current = null;
      pendingCameraTask.current = null;
      setSavingVoiceMemory(false);
      setLiveError(null);
      setLiveStatusNote('');
      setPendingVoiceMemory(null);
      setPhase('idle');

      // Stop camera processing cleanly when the user ends the session.
      if (activeImageCtxRef.current.cameraActive || liveCameraActive) {
        dispatchAssistantSignal('stop_camera');
      }

      // Return automatically to wake-word standby if the user kept it enabled.
      if (shouldResumeWakeRef.current) {
        announce('Live conversation ended. Returning to wake-word standby.');
        void startWakeWordStandby(false);
      } else {
        announce('Live conversation ended. Microphone is off.');
      }
    },
    [announce, clearReconnectTimer, dispatchAssistantSignal, liveCameraActive, setPhase, startWakeWordStandby, stopLiveRecognitionHandle],
  );

  const startLiveRecognitionTurn = useCallback(() => {
    clearReconnectTimer();
    if (!liveActiveRef.current || liveMutedRef.current || document.visibilityState !== 'visible') return;

    const track = audioEngineRef.current?.getRecognitionTrack();
    if (!track) {
      setPhase('stopped');
      setLiveStatusNote('Microphone off. Type a message or retry voice input.');
      return;
    }
    if (!isSpeechRecognitionSupported()) {
      setLiveStatusNote(
        'Speech recognition is not supported in this browser. Type your messages below to continue.',
      );
      setPhase('stopped');
      return;
    }

    stopLiveRecognitionHandle();
    const mySessionGen = liveSessionGenRef.current;
    const turn = turnGeneration.current;
    const stale = () => mySessionGen !== liveSessionGenRef.current || turn !== turnGeneration.current;
    let latestTranscript = '';
    let errorCode = '';

    setLiveInterim('');
    setLiveError(null);
    setPhase('listening');

    const stopFn = startListening({
      track,
      onTranscript: (text, isFinal) => {
        if (stale()) return;
        if (isFinal) latestTranscript = text;
        setLiveInterim(text);
      },
      onError: (msg, code) => {
        if (stale()) return;
        errorCode = code ?? 'error';
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setMicPermission('denied');
          setStartupBannerMode('mic_denied');
          audioEngineRef.current?.dispose();
          audioEngineRef.current = null;
          setLiveMicLive(false);
          setLiveError(msg);
          setPhase('error');
          announce(msg, 'assertive');
        } else if (code === 'audio-capture') {
          audioEngineRef.current?.dispose();
          audioEngineRef.current = null;
          setLiveMicLive(false);
          setLiveError(msg);
          setPhase('error');
          announce(msg, 'assertive');
        } else if (code === 'network') {
          setLiveStatusNote('Network interrupted speech recognition. Reconnecting…');
        }
        // 'no-speech' and 'aborted' are handled quietly in onEnd.
      },
      onEnd: () => {
        if (stale()) return;
        liveStopRecogRef.current = null;
        setLiveInterim('');

        if (!liveActiveRef.current || liveMutedRef.current || document.visibilityState !== 'visible') return;
        if (livePhaseRef.current === 'speaking' || livePhaseRef.current === 'thinking') return;
        if (
          errorCode === 'not-allowed' ||
          errorCode === 'service-not-allowed' ||
          errorCode === 'audio-capture' ||
          errorCode === 'unsupported'
        ) {
          return;
        }

        const spoken = latestTranscript.trim();
        if (spoken) {
          liveReconnectAttemptsRef.current = 0;
          setLiveStatusNote('');
          void handleLiveUtteranceRef.current(spoken);
          return;
        }

        if (liveReconnectAttemptsRef.current < 3) {
          liveReconnectAttemptsRef.current += 1;
          setPhase('reconnecting');
          liveReconnectTimerRef.current = window.setTimeout(() => {
            if (mySessionGen === liveSessionGenRef.current && liveActiveRef.current && !liveMutedRef.current) {
              startLiveTurnRef.current();
            }
          }, errorCode === 'network' ? 900 : 250);
        } else {
          setPhase('stopped');
          const note = shouldResumeWakeRef.current
            ? 'Say “Hey Zyon” to keep talking, or press Resume Listening.'
            : 'Continuous listening paused after silence. Press Resume Listening to keep talking.';
          setLiveStatusNote(note);
          announce(note);
        }
      },
    });

    liveStopRecogRef.current = stopFn;
  }, [announce, clearReconnectTimer, setPhase, stopLiveRecognitionHandle]);

  useEffect(() => {
    startLiveTurnRef.current = startLiveRecognitionTurn;
  }, [startLiveRecognitionTurn]);

  // Release physical capture, including the level meter. Keep the current
  // conversation and the user's explicit mute intact across tab switches.
  useEffect(() => {
    let suspended: LiveAudioEngine | null = null;
    let generation = 0;
    const visibility = async () => {
      const turn = ++generation;
      const engine = audioEngineRef.current;
      if (!engine || !liveActiveRef.current) return;
      if (document.visibilityState !== 'visible') {
        suspended = engine;
        clearReconnectTimer();
        stopLiveRecognitionHandle();
        engine.suspend();
        audioMeter.current = silence;
        setLiveMicLive(false);
        setLiveInterim('');
        if (!['speaking', 'thinking', 'paused'].includes(livePhaseRef.current)) setPhase('stopped');
        return;
      }
      if (engine !== suspended || liveMutedRef.current) return;
      const granted = await checkMicrophonePermissionState();
      if (generation !== turn || engine !== audioEngineRef.current || liveMutedRef.current) return;
      if (granted !== 'granted') {
        setLiveStatusNote('Allow microphone access to resume listening.');
        return;
      }
      try {
        if (!await engine.start() || turn !== generation || engine !== audioEngineRef.current) return;
        suspended = null;
        setLiveMicLive(true);
        if (!['speaking', 'thinking'].includes(livePhaseRef.current)) {
          if (shouldResumeWakeRef.current) {
            setLiveStatusNote('Say “Hey Zyon” to keep talking, or press Resume Listening.');
            setPhase('stopped');
          } else startLiveTurnRef.current();
        }
      } catch {
        if (engine === audioEngineRef.current && turn === generation) {
          setLiveStatusNote('Microphone unavailable. Press Resume Listening to retry.');
          setPhase('stopped');
        }
      }
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      generation++;
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [clearReconnectTimer, setPhase, stopLiveRecognitionHandle]);

  // Reconcile with the current track after each transition, including two
  // consecutive replies in the same phase. Ordinary listening owns the mic.
  useEffect(() => {
    const track = audioEngineRef.current?.getRecognitionTrack();
    const busy = livePhase === 'thinking' || livePhase === 'speaking' || livePhase === 'stopped' ||
      livePhase === 'reconnecting' || liveWakeRef.current?.promoted;
    const echoRisk = speechStatus === 'speaking' && !canListenDuring(lastSpokenRef.current);
    if (document.visibilityState !== 'visible' || !track || !liveSessionActive || liveMuted || !busy || echoRisk || liveStopRecogRef.current ||
        !settings.voiceAssistantEnabled || !settings.wakeWordEnabled) {
      liveWakeRef.current?.stop();
      liveWakeRef.current = null;
      return;
    }
    if (liveWakeRef.current) return;
    const session = liveSessionGenRef.current;
    liveWakeRef.current = listenForLiveWake(track, text => {
      liveWakeRef.current = null;
      if (session !== liveSessionGenRef.current || liveMutedRef.current || !liveActiveRef.current) return;
      clearReconnectTimer();
      liveReconnectAttemptsRef.current = 0;
      if (text) void handleLiveUtteranceRef.current(text);
      else startLiveTurnRef.current();
    });
  });

  const handleConfirmVoiceMemory = useCallback(async () => {
    const pending = pendingVoiceMemoryRef.current;
    const session = liveSessionGenRef.current;
    if (!liveActiveRef.current || !pending || savingSession.current === session) return;
    savingSession.current = session;
    clearReconnectTimer();
    stopLiveRecognitionHandle();
    speechGenRef.current++;
    stopSpeaking();
    setSpeechStatus('idle');
    setSavingVoiceMemory(true);
    setPhase('thinking');
    try {
      const result = await retainObservation({
        description: pending.description,
        category: pending.category,
        source: pending.source,
        objectLabel: pending.objectLabel ?? undefined,
        locationHint: pending.locationHint ?? undefined,
        imageNote: activeImageCtxRef.current.imageLabel || undefined,
        userConsent: true,
      });
      if (liveSessionGenRef.current !== session) {
        await refreshMemoriesOnly();
        return;
      }
      setPendingVoiceMemory(null);
      pendingVoiceMemoryRef.current = null;
      await refreshMemoriesOnly();
      if (liveSessionGenRef.current !== session) return;

      const confirmEntry: ConversationEntry = {
        id: `live_mem_${Date.now()}`,
        role: 'assistant',
        content: `Saved to memory: "${result.memory.description}"`,
        sourceType: 'memory',
        memoryRefs: [
          {
            id: result.memory.id,
            description: result.memory.description,
            createdAt: result.memory.createdAt,
            source: result.memory.source,
            provider: result.memory.provider,
          },
        ],
        createdAt: result.memory.createdAt,
      };
      appendConversation([confirmEntry]);
      announce(`Your observation has been saved. ${result.notice}`);
      speakInLiveSession(BRAND.saved);
    } catch {
      if (liveSessionGenRef.current !== session) return;
      const msg = "Sorry, I couldn't save that observation. Please try again.";
      setLiveError(msg);
      announce(msg, 'assertive');
      speakInLiveSession(msg);
    } finally {
      if (savingSession.current === session) {
        savingSession.current = null;
        setSavingVoiceMemory(false);
      }
    }
  }, [announce, appendConversation, clearReconnectTimer, refreshMemoriesOnly, setPhase, speakInLiveSession, stopLiveRecognitionHandle]);

  const handleCancelVoiceMemory = useCallback(() => {
    setPendingVoiceMemory(null);
    pendingVoiceMemoryRef.current = null;
    announce('Observation was not saved.');
    if (liveActiveRef.current) {
      speakInLiveSession('Okay, I will not save that observation.');
    }
  }, [announce, speakInLiveSession]);

  const prepareLiveReply = useCallback((afterCameraOpen: boolean) => {
      // Start analysis immediately, but finish the camera cue before speaking
      // a fast result. Barge-in or a new turn invalidates both callbacks.
      let playingCue = afterCameraOpen;
      let queuedReply = '';
      if (afterCameraOpen) {
        speakInLiveSession(BRAND.camera, () => {
          playingCue = false;
          if (queuedReply) speakInLiveSession(queuedReply);
          else setPhase('thinking');
        });
      }
      const turn = speechGenRef.current;
      const playReply = (text: string) => {
        if (turn !== speechGenRef.current) return;
        if (playingCue) queuedReply = text;
        else speakInLiveSession(text);
      };
      return {playReply, current: () => turn === speechGenRef.current};
  }, [setPhase, speakInLiveSession]);

  const handleLiveCaptureAndLook = useCallback(
    async (readTextOnly = false, afterCameraOpen = false) => {
      const mySessionGen = liveSessionGenRef.current;
      clearReconnectTimer();
      speechGenRef.current++;
      stopSpeaking();
      setSpeechStatus('idle');
      stopLiveRecognitionHandle();
      setPhase('thinking');

      const freshFrame = captureFrameRef.current?.() ?? null;
      const fallbackImg = activeImageCtxRef.current.imageBase64
        ? {
            imageBase64: activeImageCtxRef.current.imageBase64,
            mimeType: activeImageCtxRef.current.mimeType,
          }
        : null;
      const target = freshFrame ?? fallbackImg;

      if (!target) {
        if (afterCameraOpen || activeImageCtxRef.current.cameraActive) {
          speakInLiveSession(BRAND.uncertain);
          return;
        }
        pendingCameraTask.current = readTextOnly ? 'read' : 'describe';
        navigateTo('assistant', false);
        dispatchAssistantSignal('start_camera');
        return;
      }

      const {playReply, current} = prepareLiveReply(afterCameraOpen);
      const announceMsg = readTextOnly
        ? 'Capturing image and reading visible text.'
        : 'Capturing image and analyzing your surroundings.';
      setLiveStatusNote(announceMsg);
      announce(announceMsg);

      try {
        markVoice('ai-start');
        const res = await analyzeImage({
          imageBase64: target.imageBase64,
          mimeType: target.mimeType,
          spokenOnly: settings.responseLength === 'concise',
          focusPrompt: readTextOnly
            ? 'Read all visible text, signs, labels, and whiteboard writing verbatim. If unclear, ask the user to face the label toward the camera and hold it steady. Never guess.'
            : undefined,
          saveToConversation: true,
        }, settings.responseLength);
        if (mySessionGen !== liveSessionGenRef.current || !current()) return;

        markVoice('ai-response');
        let replyText = res.analysis.summary;
        if (readTextOnly && res.analysis.visibleText.length > 0) {
          replyText = `Visible text reads: ${res.analysis.visibleText.join('. ')}. ${res.analysis.summary}`;
        } else if (settings.responseLength === 'detailed') {
          const parts = [res.analysis.summary];
          if (res.analysis.visibleText.length > 0) {
            parts.push(`Visible text: ${res.analysis.visibleText.join('; ')}.`);
          }
          if (res.analysis.objects.length > 0) {
            parts.push(`Objects seen: ${res.analysis.objects.slice(0, 6).join(', ')}.`);
          }
          if (res.analysis.spatialRelationships.length > 0) {
            parts.push(`Layout: ${res.analysis.spatialRelationships.slice(0, 3).join(' ')}`);
          }
          if (res.analysis.uncertaintyNotes) {
            parts.push(`Uncertainty note: ${res.analysis.uncertaintyNotes}`);
          }
          replyText = parts.join(' ');
        }

        appendConversation([
          {
            id: `live_u_${Date.now()}`,
            role: 'user',
            content: readTextOnly ? 'Read the visible text.' : 'Describe what is in front of me.',
            sourceType: 'vision',
            memoryRefs: [],
            createdAt: res.analyzedAt,
          },
          {
            id: `live_a_${Date.now() + 1}`,
            role: 'assistant',
            content: replyText,
            sourceType: 'vision',
            memoryRefs: [],
            createdAt: res.analyzedAt,
          },
        ]);
        if (current()) setLiveStatusNote('');
        playReply(replyText);
      } catch {
        if (mySessionGen !== liveSessionGenRef.current || !current()) return;
        const errMsg = "Sorry, I couldn't analyze that image right now. Please try again.";
        setLiveError(errMsg);
        announce(errMsg, 'assertive');
        playReply(errMsg);
      }
    },
    [
      announce,
      appendConversation,
      clearReconnectTimer,
      dispatchAssistantSignal,
      navigateTo,
      prepareLiveReply,
      setPhase,
      settings.responseLength,
      speakInLiveSession,
      stopLiveRecognitionHandle,
    ],
  );

  const handleLiveUtterance = useCallback(
    async (rawText: string, cameraOpened = false) => {
      const wake = matchesWakeWord(rawText);
      if (wake.matched) {
        pendingCameraTask.current = null;
        setLiveInterim('');
        setLiveError(null);
        setLiveStatusNote('');
        liveReconnectAttemptsRef.current = 0;
      }
      if (wake.matched && !wake.trailingCommand) {
        setLiveOverlayOpen(true);
        speakInLiveSession(WAKE_WORD_RESPONSE);
        return;
      }
      const cleaned = wake.matched ? wake.trailingCommand : rawText.trim();
      if (!cleaned) return;
      const mySessionGen = liveSessionGenRef.current;

      setLiveError(null);
      setLiveInterim('');
      clearReconnectTimer();
      stopLiveRecognitionHandle();

      const intent = parseVoiceCommand(cleaned, {
        guideActive: guideOpen,
        awaitingConfirmation: Boolean(pendingVoiceMemoryRef.current),
      });
      if (intent.type !== 'pause_speaking' && intent.type !== 'resume_speaking') {
        speechGenRef.current++;
        stopSpeaking();
        setSpeechStatus('idle');
        setPhase('thinking');
      }

      switch (intent.type) {
        case 'confirm_yes':
          await handleConfirmVoiceMemory();
          return;
        case 'confirm_no':
          handleCancelVoiceMemory();
          return;
        case 'stop':
        case 'end_conversation':
        case 'stop_listening':
          endLiveConversation();
          return;
        case 'stop_speaking':
          speechGenRef.current += 1;
          stopSpeaking();
          setSpeechStatus('idle');
          audioEngineRef.current?.setAiSpeaking(false);
          setLiveStatusNote('Speech stopped. Listening again.');
          startLiveTurnRef.current();
          return;
        case 'pause_speaking':
          handlePauseSpeaking();
          if (livePhaseRef.current !== 'speaking') startLiveTurnRef.current();
          return;
        case 'resume_speaking':
          handleResumeSpeaking();
          if (livePhaseRef.current !== 'speaking') startLiveTurnRef.current();
          return;
        case 'continue_conversation':
          setLiveStatusNote('I am listening. What would you like to do next?');
          speakInLiveSession('Go ahead, I am listening.');
          return;
        case 'repeat_last': {
          const prev = lastSpokenRef.current || getLastSpokenText();
          if (prev) {
            speakInLiveSession(prev);
          } else {
            speakInLiveSession('I have not spoken anything to repeat yet.');
          }
          return;
        }
        case 'help':
          speakInLiveSession(HELP_COMMANDS_MESSAGE);
          return;
        case 'navigate':
          navigateTo(intent.section, true);
          speakInLiveSession(`Opened ${SECTION_SPOKEN_NAMES[intent.section]}.`);
          return;
        case 'go_back':
          handleGoBack();
          if (livePhaseRef.current !== 'speaking') startLiveTurnRef.current();
          return;
        case 'search_memory':
          navigateTo('memory', false);
          signalNonceRef.current += 1;
          setMemorySearchSignal({ nonce: signalNonceRef.current, query: intent.query });
          speakInLiveSession(`Searching your memories for ${intent.query}.`);
          return;
        case 'compare':
          navigateTo('compare', true);
          speakInLiveSession(
            'Opened Compare. Choose a saved observation and a current image to check what may have changed.',
          );
          return;
        case 'enable_wake_word':
          void startWakeWordStandby(true);
          speakInLiveSession('Wake-word standby will resume when this conversation ends.');
          return;
        case 'disable_wake_word':
          stopWakeWordStandby(true);
          speakInLiveSession('Wake-word standby is turned off.');
          return;
        case 'start_live_camera':
          navigateTo('assistant', false);
          setLiveOverlayOpen(false);
          dispatchAssistantSignal('start_live_understanding');
          return;
        case 'stop_camera':
          dispatchAssistantSignal('stop_camera');
          setLiveCameraActive(false);
          liveSceneContextRef.current = '';
          speakInLiveSession('Live camera stopped.');
          return;
        case 'start_camera':
          navigateTo('assistant', false);
          setLiveOverlayOpen(false);
          dispatchAssistantSignal('start_camera');
          return;
        case 'load_sample':
          navigateTo('assistant', false);
          dispatchAssistantSignal('load_sample');
          return;
case 'capture_image':
  navigateTo('assistant', false);
  setLiveOverlayOpen(false);
  dispatchAssistantSignal('capture_image');
  return;

case 'describe_surroundings':
  await handleLiveCaptureAndLook(false);
  return;
        case 'read_text':
          await handleLiveCaptureAndLook(true);
          return;
        case 'guide_start':
          setLiveOverlayOpen(false);
          handleOpenGuide();
          if (livePhaseRef.current !== 'speaking') startLiveTurnRef.current();
          return;
        case 'guide_next':
          handleGuideNext();
          if (livePhaseRef.current !== 'speaking') startLiveTurnRef.current();
          return;
        case 'guide_prev':
          handleGuidePrev();
          if (livePhaseRef.current !== 'speaking') startLiveTurnRef.current();
          return;
        case 'guide_repeat':
          speakGuideStep(guideStepIndex, true);
          return;
        case 'guide_stop':
          handleGuideStop();
          if (livePhaseRef.current !== 'speaking') startLiveTurnRef.current();
          return;
        case 'update_setting': {
          const patch = { ...intent.patch };
          delete (patch as { speechRateDelta?: number }).speechRateDelta;
          const nextPatch: Partial<AppSettings> = { ...patch };
          if (intent.patch.speechRateDelta) {
            const field = settings.speechProvider === 'sarvam' && health?.speech?.configured ? 'sarvamRate' : 'speechRate';
            nextPatch[field] = Number(Math.min(1.8, Math.max(0.6, settings[field] + intent.patch.speechRateDelta)).toFixed(2));
          }
          try {
            const res = await updateSettings(nextPatch);
            setSettings(res.settings);
            setMemoryStatus(res.memoryStatus);
            announce(intent.announcement);
            speakInLiveSession(intent.announcement);
          } catch {
            speakInLiveSession("Sorry, I couldn't update that setting.");
          }
          return;
        }
        default:
          break;
      }

      // Natural conversation turn: handles remember, recall, follow-ups, and scene Q&A
      const queryText =
        intent.type === 'remember'
          ? intent.text || 'Remember this observation from my surroundings.'
          : intent.type === 'recall'
            ? intent.query
            : cleaned;

      const visualRequest = intent.type === 'find_object' || (intent.type === 'remember' && needsVisualMemory(queryText));
      const freshOrActiveImg =
        intent.type === 'remember' && !visualRequest
          ? null
          : captureFrameRef.current?.() ??
            (activeImageCtxRef.current.imageBase64
              ? {
                  imageBase64: activeImageCtxRef.current.imageBase64,
                  mimeType: activeImageCtxRef.current.mimeType,
                }
              : null);

      if (visualRequest && !freshOrActiveImg) {
        if (activeImageCtxRef.current.cameraActive) speakInLiveSession(BRAND.uncertain);
        else {
          pendingCameraTask.current = { question: queryText };
          navigateTo('assistant', false);
          dispatchAssistantSignal('start_camera');
        }
        return;
      }

      const {playReply, current} = prepareLiveReply(cameraOpened);
      const userEntry: ConversationEntry = {
        id: `live_u_${Date.now()}`,
        role: 'user',
        content: queryText,
        sourceType: freshOrActiveImg ? 'vision' : 'memory',
        memoryRefs: [],
        createdAt: new Date().toISOString(),
      };
      const recent = conversationRef.current.slice(-8);
      appendConversation([userEntry]);

      try {
        markVoice('ai-start');
        const res = await askAssistant({
          question:
            intent.type === 'what_changed'
              ? `${queryText} Compare the latest camera view against the previous live frame context and report only supported changes.`
              : queryText,
          imageBase64: freshOrActiveImg?.imageBase64,
          mimeType: freshOrActiveImg?.mimeType ?? 'image/jpeg',
          includeMemory: needsLiveMemory(intent, recent),
          liveSceneContextText: liveSceneContextRef.current.slice(-2500) || undefined,
          conversationHistory: recent.map((c) => ({
            role: c.role,
            content: c.content.slice(0, 2000),
          })),
        }, settings.responseLength);
        if (mySessionGen !== liveSessionGenRef.current || !current()) return;

        markVoice('ai-response');
        const assistantEntry: ConversationEntry = {
          id: `live_a_${Date.now() + 1}`,
          role: 'assistant',
          content: res.answer,
          sourceType: res.sourceType,
          memoryRefs: res.recalledMemories.map((m) => ({
            id: m.id,
            description: m.description,
            createdAt: m.createdAt,
            source: m.source,
            provider: m.provider,
          })),
          createdAt: res.timestamp,
        };
        appendConversation([assistantEntry]);

        if (res.suggestedMemory) {
          // A camera request may have moved the user out of the live overlay.
          // Keep both spoken and keyboard confirmation available.
          setLiveOverlayOpen(true);
          setPendingVoiceMemory(res.suggestedMemory);
          pendingVoiceMemoryRef.current = res.suggestedMemory;
        }
        playReply(res.answer);
      } catch {
        if (mySessionGen !== liveSessionGenRef.current || !current()) return;
        const fallback = "Sorry, I couldn't answer that right now. Please try again.";
        setLiveError(fallback);
        announce(fallback, 'assertive');
        playReply(fallback);
      }
    },
    [
      announce,
      appendConversation,
      clearReconnectTimer,
      dispatchAssistantSignal,
      endLiveConversation,
      guideOpen,
      guideStepIndex,
      handleCancelVoiceMemory,
      handleConfirmVoiceMemory,
      handleGoBack,
      handleGuideNext,
      handleGuidePrev,
      handleGuideStop,
      handleLiveCaptureAndLook,
      prepareLiveReply,
      handleOpenGuide,
      handlePauseSpeaking,
      handleResumeSpeaking,
      navigateTo,
      setPhase,
      settings.responseLength,
      settings.speechRate, settings.speechProvider, settings.sarvamRate, health?.speech?.configured,
      speakGuideStep,
      speakInLiveSession,
      startWakeWordStandby,
      stopLiveRecognitionHandle,
      stopWakeWordStandby,
    ],
  );

  useEffect(() => {
    handleLiveUtteranceRef.current = handleLiveUtterance;
  }, [handleLiveUtterance]);

  const startLiveConversation = useCallback(async (opts?: { initialGreeting?: string; trailingCommand?: string }) => {
    if (document.visibilityState !== 'visible') return;
    if (!settings.voiceAssistantEnabled) {
      navigateTo('settings', true);
      announce('Turn on Voice assistant in Settings to start a conversation.');
      return;
    }
    if (liveActiveRef.current && (audioEngineRef.current?.isRunning() || livePhaseRef.current === 'starting')) {
      setLiveOverlayOpen(true);
      return;
    }
    // Keep the filtered stream warm until live mode owns it, then drop standby's lease.
    const standby = wakeWordEngineRef.current?.isActive() ? wakeWordEngineRef.current : null;
    standby?.pauseForConversation();
    setWelcomeTurn(null);
    setVoiceError(null);
    singleCommandGeneration.current++;
    speechGenRef.current++;
    setSpeechStatus('idle');
    clearReconnectTimer();
    stopLiveRecognitionHandle();
    // Stop any one-shot listener or speech first.
    if (stopVoiceRef.current) {
      stopVoiceRef.current();
      stopVoiceRef.current = null;
      setVoiceListening(false);
    }
    stopSpeaking();
    setStartupBannerMode(null);

    liveSessionGenRef.current += 1;
    const mySessionGen = liveSessionGenRef.current;
    liveActiveRef.current = true;
    liveMutedRef.current = false;
    liveReconnectAttemptsRef.current = 0;

    setLiveSessionActive(true);
    setLiveOverlayOpen(true);
    setLiveMuted(false);
    setLiveError(null);
    setLiveInterim('');
    setLiveStatusNote('Requesting microphone permission for live conversation…');
    setPhase('starting');

    audioEngineRef.current?.dispose();
    const engine = new LiveAudioEngine({
      onMeter: (sample) => {
        if (mySessionGen !== liveSessionGenRef.current) return;
        if (sample.isTrackLive !== audioMeter.current.isTrackLive) setLiveMicLive(sample.isTrackLive);
        audioMeter.current = sample;
      },
      onBargeIn: () => {
        if (mySessionGen !== liveSessionGenRef.current) return;
        if (!liveActiveRef.current || liveMutedRef.current) return;
        if (livePhaseRef.current !== 'speaking') return;
        speechGenRef.current += 1;
        stopSpeaking();
        setSpeechStatus('idle');
        audioEngineRef.current?.setAiSpeaking(false);
        setLiveStatusNote('Interrupted — listening to you.');
        if (liveWakeRef.current?.promote()) setPhase('listening');
        else startLiveTurnRef.current();
      },
      onTrackEnded: () => {
        if (mySessionGen !== liveSessionGenRef.current) return;
        stopLiveRecognitionHandle();
        setLiveMicLive(false);
        setPhase('stopped');
        setLiveStatusNote('Microphone stopped by the browser. Press Resume Listening to continue.');
        announce('Microphone stopped by the browser. Press Resume Listening to continue.', 'assertive');
      },
    });
    audioEngineRef.current = engine;

    try {
      const started = await engine.start().finally(() => {
        if (standby?.isPausedForConversation()) {
          standby.stop('paused_conversation', 'Standby paused during live conversation.');
        }
      });
      if (mySessionGen !== liveSessionGenRef.current) {
        engine.dispose();
        return;
      }
      if (!started) return;
      setMicPermission('granted');
      if (settings.wakeWordEnabled) shouldResumeWakeRef.current = true;
      setLiveMicLive(true);

      if (!isSpeechRecognitionSupported()) {
        setLiveStatusNote(
          'Microphone audio is active, but speech recognition is not supported in this browser. Type your messages below.',
        );
        setPhase('stopped');
        return;
      }

      setLiveStatusNote('Live voice session active. Speak naturally whenever you are ready.');
      announce('Live voice conversation started.');
      if (opts?.trailingCommand?.trim()) {
        void handleLiveUtteranceRef.current(opts.trailingCommand.trim());
      } else if (opts?.initialGreeting) {
        setLiveStatusNote(BRAND.listening);
        speakInLiveSession(opts.initialGreeting);
      } else {
        startLiveTurnRef.current();
      }
    } catch {
      if (mySessionGen !== liveSessionGenRef.current) return;
      engine.dispose();
      audioEngineRef.current = null;
      setLiveMicLive(false);
      setMicPermission('denied');
      setLiveStatusNote('');
      setPhase('error');
      const msg =
        'Type a message, or allow microphone access in your browser and retry.';
      setLiveError(msg);
      announce(msg, 'assertive');
    }
  }, [announce, clearReconnectTimer, navigateTo, settings.voiceAssistantEnabled, settings.wakeWordEnabled, setPhase, speakInLiveSession, stopLiveRecognitionHandle]);

  const openLive = useCallback(() => {
    if (liveActiveRef.current) setLiveOverlayOpen(true);
    else void startLiveConversation();
  }, [startLiveConversation]);

  const openCamera = () => {
    navigateTo('assistant', true);
    if (!activeImageCtxRef.current.cameraActive) setCameraSignal(n => n + 1);
  };

  const openUpload = () => {
    // Mount the existing picker within the user gesture, including on mobile.
    flushSync(() => navigateTo('assistant', true));
    uploadInputRef.current?.click();
  };

  const openComposer = () => {
    navigateTo('assistant', true);
    setComposeSignal(n => n + 1);
  };

  useEffect(() => {
    triggerWakeGreetingRef.current = (trailingCommand = '') => {
      void startLiveConversation(wakeRequest(trailingCommand));
    };
  }, [startLiveConversation]);

  const handleToggleLiveMute = useCallback(() => {
    const nextMuted = !liveMutedRef.current;
    if (!nextMuted && !audioEngineRef.current?.isRunning()) {
      void startLiveConversation();
      return;
    }
    liveMutedRef.current = nextMuted;
    setLiveMuted(nextMuted);
    audioEngineRef.current?.setMuted(nextMuted);
    if (nextMuted) {
      clearReconnectTimer();
      stopLiveRecognitionHandle();
      setLiveInterim('');
      if (!['speaking', 'thinking'].includes(livePhaseRef.current)) setPhase('paused');
      setLiveStatusNote('Microphone paused.');
      announce('Microphone paused.');
    } else {
      liveReconnectAttemptsRef.current = 0;
      setLiveStatusNote('Microphone resumed.');
      announce('Microphone resumed.');
      if (!['speaking', 'thinking'].includes(livePhaseRef.current)) startLiveTurnRef.current();
    }
  }, [announce, clearReconnectTimer, setPhase, startLiveConversation, stopLiveRecognitionHandle]);

  const handleResumeLiveListening = useCallback(async () => {
    if (!audioEngineRef.current?.isRunning()) {
      await startLiveConversation();
      return;
    }
    liveMutedRef.current = false;
    setLiveMuted(false);
    liveReconnectAttemptsRef.current = 0;
    audioEngineRef.current.setMuted(false);
    setLiveStatusNote('Listening again.');
    startLiveTurnRef.current();
  }, [startLiveConversation]);

  const executeVoiceCommand = useCallback(
    async (rawCommand: string) => {
      const wake = matchesWakeWord(rawCommand);
      if (wake.matched && !wake.trailingCommand) {
        triggerWakeGreetingRef.current();
        return;
      }
      const cleaned = wake.matched ? wake.trailingCommand : rawCommand.trim();
      if (!cleaned) return;
      setVoiceError(null);
      const intent = parseVoiceCommand(cleaned, { guideActive: guideOpen });

      switch (intent.type) {
        case 'stop':
          if (liveActiveRef.current) {
            endLiveConversation();
          } else {
            singleCommandGeneration.current++;
            stopVoiceRef.current?.();
            stopVoiceRef.current = null;
            setVoiceListening(false);
            handleStopSpeaking();
            if (activeImageCtxRef.current.cameraActive) dispatchAssistantSignal('stop_camera');
          }
          break;
        case 'start_conversation':
          openLive();
          break;
        case 'end_conversation':
          if (liveActiveRef.current) {
            endLiveConversation();
          } else {
            announce('There is no active live conversation.');
          }
          break;
        case 'stop_listening':
          if (liveActiveRef.current) {
            endLiveConversation();
            break;
          }
          if (stopVoiceRef.current) {
            stopVoiceRef.current();
            stopVoiceRef.current = null;
          }
          setVoiceListening(false);
          announce('Microphone listening stopped.');
          handleSpeak('Stopped listening.');
          break;
        case 'stop_speaking':
          handleStopSpeaking();
          break;
        case 'pause_speaking':
          handlePauseSpeaking();
          break;
        case 'resume_speaking':
          handleResumeSpeaking();
          break;
        case 'repeat_last':
          handleRepeatLast();
          break;
        case 'guide_start':
          handleOpenGuide();
          break;
        case 'guide_next':
          handleGuideNext();
          break;
        case 'guide_prev':
          handleGuidePrev();
          break;
        case 'guide_repeat':
          speakGuideStep(guideStepIndex, true);
          break;
        case 'guide_stop':
          handleGuideStop();
          break;
        case 'onboarding_start':
          handleReplayOnboarding();
          break;
        case 'onboarding_skip':
          handleSkipOnboarding();
          break;
        case 'help':
          announce(HELP_COMMANDS_MESSAGE);
          handleSpeak(HELP_COMMANDS_MESSAGE, { force: true });
          break;
        case 'go_back':
          handleGoBack();
          break;
        case 'navigate':
          navigateTo(intent.section, true);
          handleSpeak(`Opened ${SECTION_SPOKEN_NAMES[intent.section]}.`);
          break;
        case 'search_memory':
          navigateTo('memory', false);
          signalNonceRef.current += 1;
          setMemorySearchSignal({ nonce: signalNonceRef.current, query: intent.query });
          handleSpeak(`Searching your memories for ${intent.query}.`);
          break;
        case 'compare':
          navigateTo('compare', true);
          handleSpeak('Opened Compare. Choose a previous observation and a current image to check what may have changed.');
          break;
        case 'what_changed':
          if (liveSceneContextRef.current) {
            void startLiveConversation({ trailingCommand: cleaned });
          } else {
            navigateTo('compare', true);
            handleSpeak('No live camera frame is active yet. Opened Compare so you can check a photo against saved memory.');
          }
          break;
        case 'enable_wake_word':
          await startWakeWordStandby(true);
          if (wakeWordEngineRef.current?.isActive()) handleSpeak('Wake-word standby is enabled.');
          break;
        case 'disable_wake_word':
          stopWakeWordStandby(true);
          handleSpeak('Wake-word standby turned off.');
          break;
        case 'start_live_camera':
          navigateTo('assistant', false);
          dispatchAssistantSignal('start_live_understanding');
          break;
        case 'stop_camera':
          dispatchAssistantSignal('stop_camera');
          setLiveCameraActive(false);
          liveSceneContextRef.current = '';
          handleSpeak('Camera stopped.');
          break;
        case 'start_camera':
          navigateTo('assistant', false);
          dispatchAssistantSignal('start_camera');
          break;
        case 'load_sample':
          navigateTo('assistant', false);
          dispatchAssistantSignal('load_sample');
          break;
        case 'capture_image':
          navigateTo('assistant', false);
          dispatchAssistantSignal('capture_image');
          break;
        case 'describe_surroundings':
          navigateTo('assistant', false);
          dispatchAssistantSignal('describe_surroundings');
          break;
        case 'read_text':
          navigateTo('assistant', false);
          dispatchAssistantSignal('read_text');
          break;
        case 'find_object':
          navigateTo('assistant', false);
          dispatchAssistantSignal('ask_question', intent.question);
          break;
        case 'remember':
          navigateTo('assistant', false);
          dispatchAssistantSignal('remember_observation', intent.text);
          break;
        case 'recall':
          announce('Searching saved memories.');
          try {
            const recallRes = await recallObservations(intent.query, 3);
            if (recallRes.results.length > 0) {
              const reply = `I found a previous observation. ${recallRes.answer}`;
              announce(reply);
              handleSpeak(reply, { force: true });
            } else {
              announce(recallRes.answer);
              handleSpeak(recallRes.answer, { force: true });
            }
          } catch {
            const fallback = "Sorry, I couldn't complete that memory search. Please try again.";
            announce(fallback, 'assertive');
            handleSpeak(fallback, { force: true });
          }
          break;
        case 'update_setting': {
          const patch = { ...intent.patch };
          delete (patch as { speechRateDelta?: number }).speechRateDelta;
          const nextPatch: Partial<AppSettings> = { ...patch };
          if (intent.patch.speechRateDelta) {
            const field = settings.speechProvider === 'sarvam' && health?.speech?.configured ? 'sarvamRate' : 'speechRate';
            nextPatch[field] = Number(Math.min(1.8, Math.max(0.6, settings[field] + intent.patch.speechRateDelta)).toFixed(2));
          }
          try {
            const res = await updateSettings(nextPatch);
            setSettings(res.settings);
            setMemoryStatus(res.memoryStatus);
            announce(intent.announcement);
            handleSpeak(intent.announcement, { force: true });
          } catch {
            const err = "Sorry, I couldn't update that setting. Please try again.";
            announce(err, 'assertive');
            handleSpeak(err, { force: true });
          }
          break;
        }
        case 'ask_question':
          navigateTo('assistant', false);
          dispatchAssistantSignal('ask_question', intent.question);
          break;
      }
    },
    [
      announce,
      dispatchAssistantSignal,
      endLiveConversation,
      guideOpen,
      guideStepIndex,
      handleGoBack,
      handleGuideNext,
      handleGuidePrev,
      handleGuideStop,
      handleOpenGuide,
      handlePauseSpeaking,
      handleRepeatLast,
      handleReplayOnboarding,
      handleResumeSpeaking,
      handleSkipOnboarding,
      handleSpeak,
      handleStopSpeaking,
      navigateTo,
      settings.speechRate, settings.speechProvider, settings.sarvamRate, health?.speech?.configured,
      speakGuideStep,
      openLive,
      startLiveConversation,
      startWakeWordStandby,
      stopWakeWordStandby,
    ],
  );

  const startVoiceListeningSession = useCallback(
    (skipIntro = true) => {
      if (liveActiveRef.current) return;
      const commandGeneration = ++singleCommandGeneration.current;
      setVoiceError(null);
      if (voiceListening) {
        stopVoiceRef.current?.();
        stopVoiceRef.current = null;
        setVoiceListening(false);
        announce('Stopped listening.');
        return;
      }

      if (!skipIntro && !hasIntroducedRef.current) {
        hasIntroducedRef.current = true;
        handleSpeak(VOICE_INTRO_MESSAGE, { force: true });
      }

      let latestTranscript = '';
      setVoiceTranscript('');
      setVoiceListening(true);
      announce('Listening for your command.');

      const stopFn = startListening({
        onTranscript: (text, isFinal) => {
          if (commandGeneration !== singleCommandGeneration.current) return;
          setVoiceTranscript(text);
          if (isFinal) latestTranscript = text;
        },
        onError: (msg, code) => {
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            setMicPermission('denied');
            setStartupBannerMode('mic_denied');
          }
          setVoiceError(msg);
          announce(msg, 'assertive');
        },
        onEnd: () => {
          if (commandGeneration !== singleCommandGeneration.current) return;
          setVoiceListening(false);
          stopVoiceRef.current = null;
          announce('Stopped listening.');
          const command = latestTranscript.trim();
          if (command) {
            const wake = matchesWakeWord(command);
            if (wake.matched) triggerWakeGreetingRef.current(wake.trailingCommand);
            else void executeVoiceCommand(command);
          }
        },
      });

      stopVoiceRef.current = stopFn;
    },
    [announce, executeVoiceCommand, handleSpeak, voiceListening],
  );

  const handleActivateVoice = useCallback(() => {
    setStartupBannerMode(null);
    if (welcomeTurn !== null) {
      setWelcomeTurn(null);
      if (speechStatus === 'idle') {
        announce('Stopped listening.');
        return;
      }
      handleStopSpeaking();
    }
    startVoiceListeningSession(true);
  }, [announce, handleStopSpeaking, speechStatus, startVoiceListeningSession, welcomeTurn]);

  const handleEnableMicrophone = useCallback(async () => {
    setStartupBannerMode(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicPermission('unsupported');
      announce('Microphone input is not supported in this browser. You can use Type Command instead.', 'assertive');
      return;
    }
    await startLiveConversation();
  }, [announce, startLiveConversation]);

  // Scope direct replies to this welcome. Switching from speech to silence
  // destroys the old recognizer, so a late echo cannot authorize camera use.
  useEffect(() => {
    if (welcomeTurn === null) return;
    if (welcomeTurn !== speechGenRef.current || activeSection !== 'dashboard' ||
        !settings.voiceAssistantEnabled || liveSessionActive || voiceListening || guideOpen) {
      setWelcomeTurn(null);
      return;
    }
    if (speechStatus === 'paused') return;
    if (micPermission !== 'granted' || !isSpeechRecognitionSupported()) {
      if (speechStatus === 'idle') {
        setWelcomeTurn(null);
        if (micPermission === 'denied') setStartupBannerMode('mic_denied');
        else if (micPermission === 'prompt') setStartupBannerMode('mic_prompt');
      }
      return;
    }
    const speaking = speechStatus === 'speaking';
    return listenForWelcomeCommand({
      speaking,
      wakeEnabled: settings.wakeWordEnabled,
      onCommand(command) {
        if (welcomeTurn !== speechGenRef.current || liveActiveRef.current) return;
        setWelcomeTurn(null);
        setShowOnboarding(false);
        if (command === 'stop') handleStopSpeaking();
        else triggerWakeGreetingRef.current(command);
      },
      onClose(message, code) {
        if (welcomeTurn !== speechGenRef.current) return;
        // A recognizer may be unavailable while this device is playing
        // audio. Give the reply its own chance once playback ends.
        if (speaking && (code === 'start-failed' || code === 'network' || code === 'audio-capture')) return;
        setWelcomeTurn(null);
        if (code === 'not-allowed' || code === 'service-not-allowed') {
          setMicPermission('denied');
          setStartupBannerMode('mic_denied');
        }
        if (message) {
          setVoiceError(message);
          announce(message, 'assertive');
        }
      },
    });
  }, [activeSection, announce, guideOpen, handleStopSpeaking, liveSessionActive, micPermission,
      settings.voiceAssistantEnabled, settings.wakeWordEnabled, speechStatus, voiceListening, welcomeTurn]);

  const handleStartVoiceExperience = useCallback(() => {
    const welcome = ++speechGenRef.current;
    const isReturning = settings.onboardingCompleted;
    const welcomeText = welcomeMessage(micPermission, isSpeechRecognitionSupported(), isReturning);
    hasIntroducedRef.current = true;
    lastSpokenRef.current = welcomeText;
    setHasLastSpoken(true);
    setStartupBannerMode(null);

    announce(welcomeText);
    if (liveActiveRef.current) { speakInLiveSession(welcomeText); return; }
    speakText(welcomeText, {
      allowWake: true,
      rate: settings.speechRate,
      pitch: settings.speechPitch,
      voiceName: settings.voiceName,
      onStart: () => {
        if (welcome !== speechGenRef.current) return;
        setWelcomeTurn(welcome);
        setSpeechStatus('speaking');
        if (!isReturning) {
          setShowOnboarding(true);
          void updateSettings({ onboardingCompleted: true })
            .then((res) => setSettings(res.settings))
            .catch(() => {});
        }
      },
      onBlocked: () => {
        if (welcome === speechGenRef.current) setStartupBannerMode('autoplay_blocked');
      },
      onPause: () => setSpeechStatus('paused'),
      onResume: () => setSpeechStatus('speaking'),
      onEnd: () => {
        if (welcome !== speechGenRef.current) return;
        setSpeechStatus('idle');
      },
    });
  }, [
    announce,
    micPermission,
    speakInLiveSession,
    settings.onboardingCompleted,
    settings.speechPitch,
    settings.speechRate,
    settings.voiceName,
  ]);

  // Automatic voice-first startup runs once after persisted settings finish loading.
  useEffect(() => {
    if (loading || startupAttemptedRef.current) return;
    startupAttemptedRef.current = true;

    if (!settings.voiceAssistantEnabled || !settings.autoSpeak || liveActiveRef.current) return;
    const welcome = ++speechGenRef.current;
    const isReturning = settings.onboardingCompleted;
    void (async () => {
      const permissionState = await checkMicrophonePermissionState();
      if (welcome !== speechGenRef.current) return;
      setMicPermission(permissionState);
      const welcomeText = welcomeMessage(permissionState, isSpeechRecognitionSupported(), isReturning);
      lastSpokenRef.current = welcomeText;
      setHasLastSpoken(true);

      // Respect screen-reader mode (TalkBack / VoiceOver) to avoid duplicate overlapping speech.
      if (settings.screenReaderMode) {
        announce(welcomeText);
        if (permissionState === 'denied') {
          setStartupBannerMode('mic_denied');
        } else if (permissionState === 'prompt') {
          setStartupBannerMode('mic_prompt');
        }
        return;
      }

      const autoResult = await attemptAutoSpeak(welcomeText, {
        allowWake: true,
        rate: settings.speechRate,
        pitch: settings.speechPitch,
        voiceName: settings.voiceName,
        onStart: () => {
          if (welcome !== speechGenRef.current) return;
          hasIntroducedRef.current = true;
          setWelcomeTurn(welcome);
          setSpeechStatus('speaking');
          if (!isReturning) {
            setShowOnboarding(true);
            void updateSettings({ onboardingCompleted: true })
              .then((res) => setSettings(res.settings))
              .catch(() => {});
          }
        },
        onPause: () => setSpeechStatus('paused'),
        onResume: () => setSpeechStatus('speaking'),
        onEnd: () => {
          if (welcome !== speechGenRef.current) return;
          setSpeechStatus('idle');
        },
      });

      if (welcome !== speechGenRef.current) return;
      if (autoResult === 'blocked') {
        setStartupBannerMode('autoplay_blocked');
        announce(
          'Select Play introduction on Home to hear Zyon.',
        );
      } else if (autoResult === 'unsupported') {
        announce(welcomeText);
        if (permissionState === 'prompt') {
          setStartupBannerMode('mic_prompt');
        }
      }
    })();
  }, [
    announce,
    loading,
    settings.onboardingCompleted,
    settings.screenReaderMode,
    settings.speechPitch,
    settings.speechRate,
    settings.voiceAssistantEnabled,
    settings.voiceName,
  ]);

  const handleOpenSampleDemo = () => {
    navigateTo('assistant', true);
    setSampleSignal((n) => n + 1);
  };

  const handleCompareMemory = (memoryId: string) => {
    setCompareMemoryId(memoryId);
    navigateTo('compare', true);
  };

  const handleMemorySaved = (_memory: MemoryRecord, notice: string) => {
    void refreshMemoriesOnly();
    announce(`Your observation has been saved. ${notice}`);
  };

  const activity = {
    phase: livePhase, micLive: liveMicLive, muted: liveMuted, session: liveSessionActive,
    speech: speechStatus, wake: wakeWordStatus, processing, interim: Boolean(liveInterim),
  };
  const phase = visiblePhase(activity);
  const reduceMotion = settings.reducedMotion || reducedBySystem;
  const dock = liveOverlayOpen ? 'live' : activeSection === 'dashboard' ? 'home'
    : activeSection === 'assistant' ? 'camera' : null;
  const activityLabel = {
    idle: '', starting: 'Waiting for microphone permission…', listening: BRAND.listening,
    thinking: BRAND.thinking, speaking: BRAND.speaking, paused: speechStatus === 'paused' ? 'Speech paused' : BRAND.paused,
    reconnecting: 'Reconnecting…', stopped: 'Listening paused. Return to voice to resume.',
    error: 'Microphone unavailable. Return to voice to retry.',
  }[phase];
  const waitingForReply = welcomeTurn !== null && speechStatus === 'idle' && micPermission === 'granted';
  const status = activityLabel || (waitingForReply ? 'Listening for “Open camera” or “Stop”' :
    voiceListening ? 'Listening for a command…' :
    voiceError ? voiceError :
    startupBannerMode === 'mic_prompt' ? 'Tap the microphone and allow access to speak.' :
    startupBannerMode === 'mic_denied' ? 'Microphone blocked. Allow access in your browser settings.' :
    wakeWordStatus === 'standby' ? BRAND.standby :
    settings.voiceAssistantEnabled ? '' : 'Voice is off. Tap the mic to open Settings.');

  const scaleClass =
    settings.largeTextScale === 'xlarge'
      ? 'scale-xlarge'
      : settings.largeTextScale === 'standard'
        ? 'scale-standard'
        : 'scale-large';

  return (
    <div
      className={`${scaleClass} ${settings.highContrastBoost ? 'high-contrast-boost' : ''} ${
        settings.reducedMotion ? 'reduced-motion-override' : ''
      }`}
    >
      <Starfield reducedMotion={reduceMotion} dimmed={dock !== 'home' && dock !== 'live'} />
      <IntelligenceSphere {...activity} target={dock} meter={audioMeter}
        camera={liveCameraActive} reducedMotion={reduceMotion} />
      <AppShell
        activeSection={activeSection}
        onNavigate={(section) => navigateTo(section, true)}
        canGoBack={navHistory.length > 0}
        onGoBack={handleGoBack}
        status={loading ? 'Checking connection' : !health ? 'Server unavailable' :
          visionConfigured ? 'Connected' : 'Vision needs configuration'}
        covered={liveOverlayOpen}
        onGuide={handleOpenGuide}
        onDemo={handleOpenSampleDemo}
        recent={memories[0]}
        onRead={handleSpeak}
        politeAnnouncement={politeAnnouncement}
        assertiveAnnouncement={liveOverlayOpen && liveError === assertiveAnnouncement ? '' : assertiveAnnouncement}
        bottomBar={
          <VoiceControlBar
            enabled={settings.voiceAssistantEnabled}
            isListening={voiceListening || waitingForReply}
            speechStatus={speechStatus}
            canRepeat={hasLastSpoken}
            voiceError={voiceError}
            statusMessage={voiceStatusMessage}
            transcript={voiceTranscript}
            showOnboarding={showOnboarding}
            liveActive={liveSessionActive}
            liveCameraActive={liveCameraActive}
            wakeWordStatus={wakeWordStatus}
            wakeWordNote={wakeWordNote}
            onToggleWakeWord={toggleWakeWordStandby}
            onOpenLiveConversation={openLive}
            suspended={liveOverlayOpen || guideOpen}
            onboardingRequest={onboardingRequest}
            startupMode={startupBannerMode}
            startupBanner={<VoiceStartupBanner
              mode={startupBannerMode}
              isReturningUser={settings.onboardingCompleted}
              micPermission={micPermission}
              onStartVoiceExperience={handleStartVoiceExperience}
              onEnableMicrophone={() => void handleEnableMicrophone()}
              onDismiss={() => setStartupBannerMode(null)}
            />}
            onActivateVoice={handleActivateVoice}
            onSubmitCommandText={(cmd) => void executeVoiceCommand(cmd)}
            onRepeatLast={handleRepeatLast}
            onPauseSpeech={handlePauseSpeaking}
            onResumeSpeech={handleResumeSpeaking}
            onStopSpeech={handleStopSpeaking}
            onOpenGuide={handleOpenGuide}
            onSkipOnboarding={handleSkipOnboarding}
            onStartGuideFromOnboarding={handleOpenGuide}
            onDismissError={() => setVoiceError(null)}
          />
        }
      >

        {activeSection === 'dashboard' && (
          <DashboardPage
            onTalk={openLive}
            onPlayWelcome={startupBannerMode === 'autoplay_blocked' && settings.voiceAssistantEnabled &&
              !liveSessionActive && speechStatus === 'idle' ? handleStartVoiceExperience : undefined}
            onCamera={openCamera}
            onUpload={openUpload}
            onCompose={openComposer}
            onMemories={() => navigateTo('memory', true)}
            voiceEnabled={settings.voiceAssistantEnabled}
            active={liveSessionActive}
            status={status}
            phase={phase}
          />
        )}

        {activeSection === 'assistant' && (
          <VisualAssistantPage
            uploadInputRef={uploadInputRef}
            settings={settings}
            memoryStatus={memoryStatus}
            conversation={conversation}
            onConversationChange={setConversation}
            onMemorySaved={handleMemorySaved}
            onSpeakText={handleSpeak}
            onStopSpeaking={handleStopSpeaking}
            isSpeaking={speechStatus !== 'idle'}
            onWake={command => triggerWakeGreetingRef.current(command)}
            onAnnounce={announce}
            autoLoadSampleSignal={sampleSignal}
            cameraSignal={cameraSignal}
            composeSignal={composeSignal}
            liveSessionActive={liveSessionActive}
            visionConfigured={visionConfigured}
            onProcessingChange={setProcessing}
            voiceSignal={voiceSignal}
            onImageContextChange={(ctx) => {
              activeImageCtxRef.current = ctx;
            }}
            captureFrameRef={captureFrameRef}
            onLiveSceneContextChange={(text) => {
              liveSceneContextRef.current = text;
            }}
            onCameraFeedback={(error) => {
              if (!liveActiveRef.current) return;
              const task = pendingCameraTask.current;
              pendingCameraTask.current = null;
              if (error) speakInLiveSession(error);
              else if (task && typeof task === 'object') {
                void handleLiveUtteranceRef.current(task.question, true);
              }
              else if (task) void handleLiveCaptureAndLook(task === 'read', true);
              else speakInLiveSession(BRAND.camera);
            }}
            onLiveCameraStateChange={(active) => {
              setLiveCameraActive(active);
            }}
            onLiveAnnouncement={(announcementText) => {
              // Avoid interrupting active user speech or in-flight direct question responses.
              if (livePhaseRef.current === 'thinking' || Boolean(liveInterim)) {
                return;
              }
              announce(announcementText);
              if (liveActiveRef.current) {
                speakInLiveSession(announcementText);
              } else if (settings.autoSpeak) {
                handleSpeak(announcementText);
              }
            }}
            onAnnouncementModeChange={(mode) => {
              void updateSettings({ liveAnnouncementMode: mode })
                .then((res) => {
                  setSettings(res.settings);
                  announce(`Live camera announcements set to ${mode === 'off' ? 'off' : mode === 'important' ? 'important changes only' : 'all meaningful changes'}.`);
                })
                .catch(() => {});
            }}
          />
        )}

        {activeSection === 'memory' && (
          <MemoryPage
            autoSpeak={settings.autoSpeak}
            memories={memories}
            memoryStatus={memoryStatus}
            loading={loading}
            onRefresh={refreshMemoriesOnly}
            onSpeakText={handleSpeak}
            onCompareMemory={handleCompareMemory}
            onAnnounce={announce}
            voiceSearchSignal={memorySearchSignal}
          />
        )}

        {activeSection === 'compare' && (
          <ComparePage
            memories={memories}
            selectedMemoryId={compareMemoryId}
            onSelectMemoryId={setCompareMemoryId}
            settings={settings}
            onSpeakText={handleSpeak}
            onAnnounce={announce}
          />
        )}

        {activeSection === 'settings' && (
          <SettingsPage
            speech={health?.speech}
            settings={settings}
            memoryStatus={memoryStatus}
            visionConfigured={visionConfigured}
            wakeWordStatus={wakeWordStatus}
            onWakeWordChange={enabled => enabled ? void startWakeWordStandby(false) : stopWakeWordStandby(false)}
            onSettingsUpdated={(nextSettings, nextStatus) => {
              if (speechStatus !== 'idle' && (settings.speechProvider !== nextSettings.speechProvider || (settings.autoSpeak && !nextSettings.autoSpeak))) {
                handleStopSpeaking();
              }
              if (!nextSettings.voiceAssistantEnabled) {
                if (shouldResumeWakeRef.current) stopWakeWordStandby(false);
                if (liveActiveRef.current) endLiveConversation();
              }
              setSettings(nextSettings);
              setMemoryStatus(nextStatus);
            }}
            onSpeakText={handleSpeak}
            onAnnounce={announce}
            onOpenGuide={handleOpenGuide}
            onReplayOnboarding={handleReplayOnboarding}
          />
        )}
      </AppShell>

      {guideOpen && (
        <GuideMePanel
          steps={GUIDE_STEPS}
          currentIndex={guideStepIndex}
          onNext={handleGuideNext}
          onPrev={handleGuidePrev}
          onRepeat={() => speakGuideStep(guideStepIndex, true)}
          onOpenSection={() => {
            const target = GUIDE_STEPS[guideStepIndex]?.section ?? 'dashboard';
            setGuideOpen(false);
            navigateTo(target, true);
            handleSpeak(`Opened ${SECTION_SPOKEN_NAMES[target]}.`);
          }}
          onStop={handleGuideStop}
        />
      )}

      <LiveConversationOverlay
        open={liveOverlayOpen}
        phase={livePhase}
        speechStatus={speechStatus}
        spokenText={lastSpokenRef.current}
        onPauseSpeech={handlePauseSpeaking}
        onResumeSpeech={handleResumeSpeaking}
        onCamera={openCamera}
        isMicLive={liveMicLive}
        muted={liveMuted}
        interimTranscript={liveInterim}
        errorMessage={liveError}
        statusNote={liveStatusNote}
        conversation={conversation}
        pendingMemory={pendingVoiceMemory}
        savingMemory={savingVoiceMemory}
        highContrast={settings.highContrastBoost}
        reducedMotion={reduceMotion}
        canRepeat={hasLastSpoken}
        onMinimize={() => setLiveOverlayOpen(false)}
        onEndConversation={endLiveConversation}
        onToggleMute={handleToggleLiveMute}
        onResumeListening={() => void handleResumeLiveListening()}
        onStopSpeaking={handleStopSpeaking}
        onRepeatLast={handleRepeatLast}
        onCaptureAndLook={() => void handleLiveCaptureAndLook(false)}
        onSendText={(text) => void handleLiveUtterance(text)}
        onConfirmMemory={() => void handleConfirmVoiceMemory()}
        onCancelMemory={handleCancelVoiceMemory}
      />
    </div>
  );
}
