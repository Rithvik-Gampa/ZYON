import { needsVisualMemory } from '../../shared/visualIntent';
import { parseVoiceCommand } from '../services/voiceCommands';
import { matchesWakeWord } from '../services/wakeWordService';
import { BRAND } from '../../shared/brand';
import { bankLabel } from '../../shared/storage';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type MutableRefObject } from 'react';
import {
  BookmarkPlus,
  Camera,
  CameraOff,
  ArrowUpRight,
  ChevronDown,
  Eye,
  EyeOff,
  GraduationCap,
  Loader2,
  MessageCircle,
  Mic,
  MicOff,
  ScanText,
  ScanEye,
  Send,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  LiveCameraUnderstandingEngine,
  buildLiveSceneContextText,
  captureCompressedFrame,
} from '../services/liveCameraEngine';
import {
  analyzeImage,
  askAssistant,
  clearConversation,
  retainObservation,
  urlToDataUrl,
} from '../services/api';
import { isSpeechRecognitionSupported, startListening } from '../services/speech';
import {
  SAMPLE_CLASSROOM_BEFORE_URL,
  formatCategoryLabel,
  formatDisplayTime,
  formatSourceLabel,
  type AppSettings,
  type AssistantVoiceSignal,
  type ConversationEntry,
  type HindsightStatus,
  type LiveFrameAnalysis,
  type MemoryCategory,
  type MemoryRecord,
  type MemorySource,
  type StructuredSceneAnalysis,
  type SuggestedMemory,
} from '../types';
import { ConsentMemoryModal } from '../components/ConsentMemoryModal';
import './visual-assistant.css';

const READ_TEXT_PROMPT = 'Read all visible text, signs, labels, and whiteboard writing verbatim. Report clearly if no readable text is present.';
const CLASSROOM_TITLE = 'Classroom sample · Room 204';

function serviceError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : fallback;
  if (/API_KEY.*not configured/i.test(message)) {
    return 'Image analysis needs a server API key. You can still take photos or search your memories.';
  }
  return message;
}

interface VisualAssistantPageProps {
  uploadInputRef?: MutableRefObject<HTMLInputElement | null>;
  settings: AppSettings;
  memoryStatus: HindsightStatus | null;
  conversation: ConversationEntry[];
  onConversationChange: (entries: ConversationEntry[]) => void;
  onMemorySaved: (memory: MemoryRecord, notice: string) => void;
  onSpeakText: (text: string, opts?: { force?: boolean }) => void;
  onStopSpeaking: () => void;
  onWake: (command: string) => void;
  isSpeaking: boolean;
  onAnnounce: (msg: string, priority?: 'polite' | 'assertive') => void;
  autoLoadSampleSignal: number;
  cameraSignal?: number;
  composeSignal?: number;
  liveSessionActive?: boolean;
  visionConfigured?: boolean;
  onProcessingChange?: (processing: boolean) => void;
  voiceSignal?: AssistantVoiceSignal | null;
  onImageContextChange?: (ctx: {
    imageBase64: string | null;
    mimeType: string;
    imageLabel: string;
    cameraActive: boolean;
  }) => void;
  captureFrameRef?: MutableRefObject<(() => { imageBase64: string; mimeType: string } | null) | null>;
  onLiveSceneContextChange?: (contextText: string) => void;
  onLiveCameraStateChange?: (active: boolean) => void;
  onCameraFeedback?: (error?: string) => void;
  onLiveAnnouncement?: (text: string) => void;
  onAnnouncementModeChange?: (mode: 'important' | 'changes' | 'off') => void;
}

export function VisualAssistantPage({
  uploadInputRef,
  settings,
  memoryStatus,
  conversation,
  onConversationChange,
  onMemorySaved,
  onSpeakText,
  onStopSpeaking,
  onWake,
  isSpeaking,
  onAnnounce,
  autoLoadSampleSignal,
  cameraSignal = 0,
  composeSignal = 0,
  liveSessionActive = false,
  visionConfigured,
  onProcessingChange,
  voiceSignal,
  onImageContextChange,
  captureFrameRef,
  onLiveSceneContextChange,
  onLiveCameraStateChange,
  onCameraFeedback,
  onLiveAnnouncement,
  onAnnouncementModeChange,
}: VisualAssistantPageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const localUploadRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = uploadInputRef ?? localUploadRef;
  const streamRef = useRef<MediaStream | null>(null);
  const stopListenRef = useRef<(() => void) | null>(null);
  const chatFeedRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const cameraControls = useRef<HTMLElement | null>(null);
  const restoreCameraFocus = useRef(false);
  const lastVoiceNonceRef = useRef<number>(0);
  const lastCameraSignal = useRef(0);
  const lastComposeSignal = useRef(0);
  const sourceRequest = useRef(0);
  const photoRevision = useRef(0);
  const lastAnalysis = useRef<{
    revision: number;
    focus?: string;
    length: AppSettings['responseLength'];
    at: number;
  } | null>(null);
  const openingCamera = useRef(false);
  const mounted = useRef(true);
  const latest = useRef({ conversation, settings, onLiveAnnouncement, onSpeakText, liveSessionActive });
  useEffect(() => {
    latest.current = { conversation, settings, onLiveAnnouncement, onSpeakText, liveSessionActive };
  }, [conversation, settings, onLiveAnnouncement, onSpeakText, liveSessionActive]);

  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<{ data: string; mime: string; label: string; sample: boolean } | null>(null);
  const capturedImage = photo?.data ?? null;
  const capturedMime = photo?.mime ?? 'image/jpeg';
  const imageLabel = photo?.label ?? '';

  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<StructuredSceneAnalysis | null>(null);
  const [analysisDisclaimer, setAnalysisDisclaimer] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [readingText, setReadingText] = useState(false);

  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [includeMemory, setIncludeMemory] = useState(false);
  const [attachImageToQuestion, setAttachImageToQuestion] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const [pendingConsent, setPendingConsent] = useState<SuggestedMemory | null>(null);
  const [savingMemory, setSavingMemory] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  // Continuous live camera understanding state
  const liveEngineRef = useRef<LiveCameraUnderstandingEngine | null>(null);
  const [liveUnderstandingActive, setLiveUnderstandingActive] = useState(false);
  const [liveUnderstandingAnalyzing, setLiveUnderstandingAnalyzing] = useState(false);
  const [liveUnderstandingNote, setLiveUnderstandingNote] = useState('');
  const [liveUnderstandingError, setLiveUnderstandingError] = useState<string | null>(null);
  const [liveFrame, setLiveFrame] = useState<LiveFrameAnalysis | null>(null);
  const [liveFrameAt, setLiveFrameAt] = useState<string | null>(null);

  const memoryModeLabel = memoryStatus?.mode === 'hindsight'
    ? `Hindsight (${bankLabel(memoryStatus.bankId)})`
    : 'SQLite demo memory';

  const report = (message: string, priority: 'polite' | 'assertive' = 'polite') => {
    onAnnounce(message, priority);
    const current = latest.current;
    if (current.settings.autoSpeak && !current.liveSessionActive) current.onSpeakText(message);
  };

  // Preserve intervening live voice turns when a request resolves later.
  const appendEntries = (...entries: ConversationEntry[]) => {
    const updated = [...latest.current.conversation, ...entries];
    latest.current.conversation = updated;
    onConversationChange(updated);
  };

  const retainCameraFocus = () => {
    restoreCameraFocus.current = Boolean(cameraControls.current?.contains(document.activeElement));
  };

  useEffect(() => {
    if (restoreCameraFocus.current && document.activeElement === document.body) {
      cameraControls.current?.querySelector<HTMLButtonElement>('.va-start button, .va-dock button:enabled')?.focus();
    }
    restoreCameraFocus.current = false;
  }, [cameraActive, capturedImage, cameraStarting]);

  const selectPhoto = (image: string | null, mime = 'image/jpeg', label = '', sample = false) => {
    retainCameraFocus();
    ++photoRevision.current;
    lastAnalysis.current = null;
    setPhoto(image ? { data: image, mime, label, sample } : null);
    setAttachImageToQuestion(true);
    setAnalysis(null);
    setAnalysisDisclaimer(null);
    setAnalysisError(null);
    setCameraError(null);
    setFileError(null);
    setSaveNotice(null);
    setReadingText(false);
  };

  const stopLiveUnderstanding = (silent = false) => {
    // Ignore late frame results and drop old scene context on stop.
    const engine = liveEngineRef.current;
    liveEngineRef.current = null;
    engine?.stop();
    setLiveUnderstandingActive(false);
    setLiveUnderstandingAnalyzing(false);
    setLiveUnderstandingNote('');
    setLiveUnderstandingError(null);
    setLiveFrame(null);
    setLiveFrameAt(null);
    onLiveSceneContextChange?.('');
    if (!silent) {
      onAnnounce('Live camera understanding stopped.');
    }
  };

  const stopCamera = () => {
    retainCameraFocus();
    ++sourceRequest.current;
    openingCamera.current = false;
    setCameraStarting(false);
    stopLiveUnderstanding(true);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraActive(false);
    onLiveCameraStateChange?.(false);
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stopCamera();
      stopListenRef.current?.();
      onProcessingChange?.(false);
      onImageContextChange?.({ imageBase64: null, mimeType: 'image/jpeg', imageLabel: '', cameraActive: false });
    };
  }, []);

  useEffect(() => {
    onProcessingChange?.(analyzing || asking || liveUnderstandingAnalyzing);
  }, [analyzing, asking, liveUnderstandingAnalyzing, onProcessingChange]);

  useEffect(() => {
    if (!liveSessionActive) return;
    stopListenRef.current?.();
    stopListenRef.current = null;
    setIsListening(false);
    return () => {
      // The session may end before the browser answers a permission prompt.
      if (openingCamera.current) stopCamera();
    };
  }, [liveSessionActive]);

  useEffect(() => {
    // Only scroll the transcript. Opening the assistant must leave the camera in view.
    const feed = chatFeedRef.current;
    if (feed) feed.scrollTop = feed.scrollHeight;
  }, [conversation.at(-1)?.id]);

  useEffect(() => {
    if (!composeSignal || composeSignal === lastComposeSignal.current) return;
    // Run after the shell's navigation focus and before the next paint.
    const frame = requestAnimationFrame(() => {
      lastComposeSignal.current = composeSignal;
      const input = composerRef.current;
      if (!input || input.closest('[inert]') || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      input.focus({ preventScroll: true });
      input.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [composeSignal]);

  useEffect(() => {
    onImageContextChange?.({
      imageBase64: capturedImage,
      mimeType: capturedMime,
      imageLabel,
      cameraActive,
    });
  }, [cameraActive, capturedImage, capturedMime, imageLabel, onImageContextChange]);

  useEffect(() => {
    if (!captureFrameRef) return;
    captureFrameRef.current = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (cameraActive && video && canvas) {
        const compressed = captureCompressedFrame(video, canvas);
        if (compressed) {
          // Live questions get a fresh frame without replacing a selected still.
          return compressed;
        }
      }
      if (capturedImage) {
        return { imageBase64: capturedImage, mimeType: capturedMime };
      }
      return null;
    };
    return () => {
      captureFrameRef.current = null;
    };
  }, [cameraActive, captureFrameRef, capturedImage, capturedMime]);

  // Report success only after video.play() and installation of the frame reader.
  const readyNotified = useRef<MediaStream | null>(null);
  useEffect(() => {
    if (!cameraActive || !streamRef.current || readyNotified.current === streamRef.current) return;
    readyNotified.current = streamRef.current;
    onAnnounce(BRAND.cameraActive);
    if (liveSessionActive) onCameraFeedback?.();
    else if (settings.autoSpeak) onSpeakText(BRAND.camera);
  }, [cameraActive, liveSessionActive, onCameraFeedback, onAnnounce, onSpeakText, settings.autoSpeak]);

  // Keep live camera sampling configuration synced with user settings.
  useEffect(() => {
    liveEngineRef.current?.setConfig({
      intervalSec: settings.liveSampleIntervalSec,
      announcementMode: settings.liveAnnouncementMode,
    });
  }, [settings.liveAnnouncementMode, settings.liveSampleIntervalSec]);

  const handleLoadSampleClassroom = async () => {
    stopCamera();
    const request = sourceRequest.current;
    setCameraError(null);
    setFileError(null);
    try {
      const { dataUrl, mimeType } = await urlToDataUrl(SAMPLE_CLASSROOM_BEFORE_URL);
      if (request !== sourceRequest.current) return;
      selectPhoto(dataUrl, mimeType, CLASSROOM_TITLE, true);
      onAnnounce('Loaded sample classroom image showing a blue backpack beside the front desk.');
      if (latest.current.liveSessionActive) {
        latest.current.onSpeakText('Loaded the classroom sample image. You can ask what is in front of you.', { force: true });
      }
    } catch (err) {
      if (request !== sourceRequest.current) return;
      const message = err instanceof Error ? err.message : 'Unable to load sample image.';
      setFileError(message);
      if (latest.current.liveSessionActive) latest.current.onSpeakText(message, { force: true });
    }
  };

  useEffect(() => {
    if (autoLoadSampleSignal > 0) {
      void handleLoadSampleClassroom();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoLoadSampleSignal]);

  const startUnderstanding = (video: HTMLVideoElement) => {
    if (liveEngineRef.current?.isRunning()) return;
    const engine: LiveCameraUnderstandingEngine = new LiveCameraUnderstandingEngine({
      onStatusChange: (status) => {
        if (liveEngineRef.current !== engine) return;
        setLiveUnderstandingActive(status.active);
        setLiveUnderstandingAnalyzing(status.analyzing);
        setLiveUnderstandingNote(status.note);
        setLiveUnderstandingError(status.error);
        if (status.error) {
          // The engine can pause itself after reporting repeated failures.
          queueMicrotask(() => {
            if (liveEngineRef.current === engine && !engine.isRunning()) {
              liveEngineRef.current = null;
              onLiveSceneContextChange?.('');
              setLiveUnderstandingActive(false);
              setLiveFrame(null);
              setLiveFrameAt(null);
            }
          });
        }
      },
      onFrameResult: ({ frame, analyzedAt, shouldAnnounce, announcementText }) => {
        if (liveEngineRef.current !== engine || !engine.isRunning()) return;
        setLiveFrame(frame);
        setLiveFrameAt(analyzedAt);
        onLiveSceneContextChange?.(buildLiveSceneContextText(engine.getSceneMemory()));
        if (shouldAnnounce && announcementText) {
          const announceLive = latest.current.onLiveAnnouncement;
          if (announceLive) announceLive(announcementText);
          else report(announcementText);
        }
      },
    });
    liveEngineRef.current = engine;
    const current = latest.current.settings;
    engine.setConfig({
      intervalSec: current.liveSampleIntervalSec,
      announcementMode: current.liveAnnouncementMode,
    });
    engine.start(video);
    onAnnounce(`Live understanding started. Checking for changes every ${current.liveSampleIntervalSec} seconds.`);
  };

  const handleStartCamera = async (enableLiveUnderstanding = false) => {
    if (openingCamera.current) return;
    setFileError(null);
    if (streamRef.current?.active && videoRef.current) {
      if (enableLiveUnderstanding) startUnderstanding(videoRef.current);
      if (liveSessionActive) onCameraFeedback?.();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      const msg = 'This browser cannot open the camera. Upload a photo or try the classroom sample.';
      setCameraError(msg);
      report(msg, 'assertive');
      if (liveSessionActive) onCameraFeedback?.(msg);
      return;
    }

    const request = ++sourceRequest.current;
    openingCamera.current = true;
    setCameraStarting(true);
    setCameraError(null);
    onAnnounce('Waiting for camera access.');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: false,
      });
      // A permission prompt can outlive the screen that requested it.
      const video = videoRef.current;
      if (request !== sourceRequest.current || !video) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const track = stream.getVideoTracks()[0];
      if (!track || track.readyState !== 'live') throw new Error('Camera unavailable');
      track.addEventListener('ended', () => {
        if (streamRef.current !== stream) return;
        stopCamera();
        const message = 'Camera disconnected. Reconnect it and choose Start camera to try again.';
        setCameraError(message);
        report(message, 'assertive');
      }, { once: true });
      video.srcObject = stream;
      await video.play();
      if (request !== sourceRequest.current) return;
      openingCamera.current = false;
      setCameraStarting(false);
      setCameraActive(true);
      onLiveCameraStateChange?.(true);
      selectPhoto(null);
      if (enableLiveUnderstanding) startUnderstanding(video);

    } catch (error) {
      if (request !== sourceRequest.current) return;
      stopCamera();
      const name = error instanceof Error ? error.name : '';
      const message = name === 'NotAllowedError'
        ? 'Camera access is blocked. Allow the camera in browser settings or upload a photo.'
        : name === 'NotReadableError'
          ? 'Camera in use. Close other camera apps and try again.'
          : 'No camera available. Upload a photo or try the classroom sample.';
      setCameraError(message);
      report(message, 'assertive');
      if (latest.current.liveSessionActive) onCameraFeedback?.(message);
    }
  };

  useEffect(() => {
    if (cameraSignal && cameraSignal !== lastCameraSignal.current) {
      lastCameraSignal.current = cameraSignal;
      void handleStartCamera();
    }
  }, [cameraSignal]);

  const handleCapturePhoto = (autoAnalyze = false, focusPrompt?: string) => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    if (!cameraActive || !video.videoWidth || !video.videoHeight || video.readyState < 2) {
      const msg = cameraActive
        ? 'The camera is starting. Try again in a moment.'
        : 'Start the camera or upload an image before taking a photo.';
      setCameraError(msg);
      report(msg, 'assertive');
      return;
    }
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      setCameraError('Could not capture a photo in this browser. Upload a photo instead.');
      return;
    }
    ctx.drawImage(video, 0, 0);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    selectPhoto(dataUrl, 'image/jpeg', `Captured photo · ${formatDisplayTime(new Date().toISOString())}`);
    if (autoAnalyze) void handleAnalyzeScene(dataUrl, 'image/jpeg', focusPrompt);
    else report('Image captured. You can describe the scene, read text or ask a question.');
  };

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
      setFileError('Choose a JPEG, PNG, WebP or GIF image.');
      return;
    }
    // Keep the encoded data URL within the server's image payload limit.
    if (file.size > 8_999_970) {
      setFileError('This photo is too large. Choose an image smaller than 9 MB.');
      return;
    }
    stopCamera();
    const request = sourceRequest.current;
    const reader = new FileReader();
    reader.onload = () => {
      if (request !== sourceRequest.current || typeof reader.result !== 'string') return;
      selectPhoto(reader.result, file.type, file.name);
      onAnnounce(`Uploaded ${file.name}. Choose Describe scene to analyze it.`);
    };
    reader.onerror = () => {
      if (request === sourceRequest.current) setFileError('Could not open that file. Please choose a different photo.');
    };
    reader.readAsDataURL(file);
  };

  const formatAnalysisForSpeech = (res: StructuredSceneAnalysis): string => {
    if (settings.responseLength === 'concise') {
      return res.summary;
    }
    const parts = [res.summary];
    if (res.visibleText.length > 0) {
      parts.push(`Visible text: ${res.visibleText.join('; ')}.`);
    }
    if (res.objects.length > 0) {
      parts.push(`Objects seen: ${res.objects.slice(0, 6).join(', ')}.`);
    }
    if (res.spatialRelationships.length > 0) {
      parts.push(`Layout: ${res.spatialRelationships.slice(0, 3).join(' ')}`);
    }
    if (res.uncertaintyNotes) {
      parts.push(`Uncertainty note: ${res.uncertaintyNotes}`);
    }
    return parts.join(' ');
  };

  const announceAnalysis = (scene: StructuredSceneAnalysis, focus?: string) => {
    const spokenText = focus && scene.visibleText.length > 0
      ? `Visible text reads: ${scene.visibleText.join('. ')}. ${scene.summary}`
      : formatAnalysisForSpeech(scene);
    onAnnounce(latest.current.settings.screenReaderMode ? spokenText : 'Your image analysis is ready.');
    if (latest.current.settings.autoSpeak) {
      latest.current.onSpeakText(`Your image analysis is ready. ${spokenText}`);
    }
  };

  const handleAnalyzeScene = async (
    overrideImage?: string,
    overrideMime?: string,
    focusPrompt?: string,
  ) => {
    if (analyzing) return;
    const targetImage = overrideImage ?? capturedImage;
    const targetMime = overrideMime ?? capturedMime;
    if (!targetImage && cameraActive) {
      handleCapturePhoto(true, focusPrompt);
      return;
    }
    if (!targetImage) {
      const msg = 'Please capture a photo, upload an image, or load the classroom example first.';
      setAnalysisError(msg);
      report(msg, 'assertive');
      return;
    }
    const revision = photoRevision.current;
    const last = lastAnalysis.current;
    if (!overrideImage && analysis && last && last.revision === revision &&
        last.focus === focusPrompt && last.length === settings.responseLength && performance.now() - last.at < 60_000) {
      setAnalysisError(null);
      announceAnalysis(analysis, focusPrompt);
      return;
    }
    setAnalyzing(true);
    setReadingText(Boolean(focusPrompt));
    setAnalysisError(null);
    setSaveNotice(null);
    onAnnounce(focusPrompt ? 'Reading visible text from image.' : 'Analyzing your surroundings.');
    try {
      const res = await analyzeImage({
        imageBase64: targetImage,
        mimeType: targetMime,
        focusPrompt,
        saveToConversation: true,
      }, settings.responseLength);
      const userEntry: ConversationEntry = {
        id: `local_u_${Date.now()}`,
        role: 'user',
        content: focusPrompt
          ? 'Read all visible text and signs from this image.'
          : 'Describe my current surroundings from this image.',
        sourceType: 'vision',
        memoryRefs: [],
        createdAt: res.analyzedAt,
      };
      const assistantEntry: ConversationEntry = {
        id: `local_a_${Date.now() + 1}`,
        role: 'assistant',
        content: res.analysis.summary,
        sourceType: 'vision',
        memoryRefs: [],
        createdAt: res.analyzedAt,
      };
      if (!mounted.current) return;
      appendEntries(userEntry, assistantEntry);
      if (photoRevision.current !== revision) return;
      lastAnalysis.current = { revision, focus: focusPrompt, length: settings.responseLength, at: performance.now() };
      setAnalysis(res.analysis);
      setAnalysisDisclaimer(res.disclaimer);
      announceAnalysis(res.analysis, focusPrompt);
    } catch (err) {
      if (!mounted.current || photoRevision.current !== revision) return;
      const errMsg = serviceError(err, 'Unable to analyze image.');
      setAnalysisError(errMsg);
      report(errMsg, 'assertive');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleReadVisibleText = () => {
    void handleAnalyzeScene(undefined, undefined, READ_TEXT_PROMPT);
  };

  const handleAskSubmit = async (e?: FormEvent, overrideQuestion?: string) => {
    e?.preventDefault();
    const prompt = (overrideQuestion ?? question).trim();
    if (!prompt || asking || clearing) return;

    setAsking(true);
    setAskError(null);
    setSaveNotice(null);

    try {
      const visualRequest = needsVisualMemory(prompt) || parseVoiceCommand(prompt).type === 'find_object';
      const frame = visualRequest && cameraActive ? captureFrameRef?.current?.() : null;
      const image = frame?.imageBase64 ?? (attachImageToQuestion && capturedImage ? capturedImage : undefined);
      if (visualRequest && !image) {
        report('Show me the item with the camera or attach a photo first.');
        return;
      }
      const res = await askAssistant({
        question: prompt,
        imageBase64: image,
        mimeType: frame?.mimeType ?? capturedMime,
        includeMemory,
        liveSceneContextText: liveEngineRef.current
          ? buildLiveSceneContextText(liveEngineRef.current.getSceneMemory()).slice(-2500) || undefined
          : undefined,
        conversationHistory: conversation
          .filter((c) => c.sourceType !== 'memory' && c.sourceType !== 'combined')
          .slice(-8)
          .map(({ role, content }) => ({ role, content: content.slice(0, 2000) })),
      }, settings.responseLength);

      const userEntry: ConversationEntry = {
        id: `u_${Date.now()}`,
        role: 'user',
        content: prompt,
        sourceType: image ? 'vision' : 'memory',
        memoryRefs: [],
        createdAt: res.timestamp,
      };
      const assistantEntry: ConversationEntry = {
        id: `a_${Date.now() + 1}`,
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

      if (!mounted.current) return;
      appendEntries(userEntry, assistantEntry);
      if (!overrideQuestion) setQuestion((current) => current.trim() === prompt ? '' : current);

      if (res.suggestedMemory) {
        setPendingConsent(res.suggestedMemory);
      }

      onAnnounce(latest.current.settings.screenReaderMode ? res.answer : 'Assistant response ready.');
      if (latest.current.settings.autoSpeak) {
        latest.current.onSpeakText(res.answer);
      }
    } catch (err) {
      setAskError(serviceError(err, 'Could not get an answer right now.'));
    } finally {
      setAsking(false);
    }
  };

  const handleToggleListening = () => {
    if (liveSessionActive) return;
    setVoiceError(null);
    if (isListening) {
      stopListenRef.current?.();
      stopListenRef.current = null;
      setIsListening(false);
      return;
    }

    if (!isSpeechRecognitionSupported()) {
      setVoiceError('Speech recognition is not supported in this browser. Please type your question.');
      return;
    }

    if (isSpeaking) onStopSpeaking();
    setIsListening(true);
    const previousQuestion = question;
    const stopFn = startListening({
      onTranscript: (text, isFinal) => {
        const wake = matchesWakeWord(text);
        if (isFinal && wake.matched && settings.voiceAssistantEnabled && settings.wakeWordEnabled) {
          setQuestion(previousQuestion);
          onWake(wake.trailingCommand);
          return;
        }
        setQuestion(text);
        if (isFinal && text.length > 0) {
          onAnnounce(`Heard: ${text}`);
        }
      },
      onError: (msg) => setVoiceError(msg),
      onEnd: () => {
        setIsListening(false);
        stopListenRef.current = null;
      },
    });
    stopListenRef.current = stopFn;
  };

  const handleConfirmSaveMemory = async (payload: {
    description: string;
    category: MemoryCategory;
    source: MemorySource;
    objectLabel?: string;
    locationHint?: string;
    userConsent: boolean;
  }) => {
    setSavingMemory(true);
    setSaveError(null);
    try {
      const result = await retainObservation({
        ...payload,
        imageNote: imageLabel || undefined,
      });
      setPendingConsent(null);
      setSaveNotice(result.notice);
      onMemorySaved(result.memory, result.notice);

      const confirmEntry: ConversationEntry = {
        id: `mem_saved_${Date.now()}`,
        role: 'assistant',
        content: `Saved to ${result.providerLabel} on ${formatDisplayTime(result.memory.createdAt)}: "${result.memory.description}"`,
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
      appendEntries(confirmEntry);

      if (settings.autoSpeak) {
        onSpeakText(BRAND.saved);
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save observation.');
    } finally {
      setSavingMemory(false);
    }
  };

  // Handle global voice navigation/action signals dispatched from App.tsx.
  useEffect(() => {
    if (!voiceSignal || voiceSignal.nonce === lastVoiceNonceRef.current) return;
    lastVoiceNonceRef.current = voiceSignal.nonce;

    switch (voiceSignal.action) {
      case 'load_sample':
        void handleLoadSampleClassroom();
        break;
      case 'start_camera':
        void handleStartCamera(false);
        break;
      case 'start_live_understanding':
        void handleStartCamera(true);
        break;
      case 'stop_live_understanding':
        stopLiveUnderstanding(false);
        break;
      case 'stop_camera':
        stopCamera();
        onAnnounce('Camera stopped.');
        break;
      case 'capture_image':
        handleCapturePhoto(true);
        break;
      case 'describe_surroundings':
        void handleAnalyzeScene();
        break;
      case 'read_text':
        handleReadVisibleText();
        break;
      case 'remember_observation':
        if (voiceSignal.text) {
          void handleAskSubmit(undefined, voiceSignal.text);
        } else {
          const suggestedDesc =
            analysis?.suggestedObservations[0]?.description ||
            analysis?.summary ||
            question.trim();
          setPendingConsent({
            description: suggestedDesc,
            category: analysis?.suggestedObservations[0]?.category || 'general',
            source: analysis ? 'ai_observed' : 'user_confirmed',
            objectLabel: analysis?.suggestedObservations[0]?.objectLabel || null,
            locationHint: analysis?.suggestedObservations[0]?.locationHint || null,
            reason: BRAND.confirmMemory,
          });
          onSpeakText(BRAND.confirmMemory);
        }
        break;
      case 'open_save_dialog':
        setPendingConsent({
          description: voiceSignal.text || question.trim(),
          category: 'general',
          source: 'user_confirmed',
          objectLabel: null,
          locationHint: null,
          reason: BRAND.confirmMemory,
        });
        onSpeakText(BRAND.confirmMemory);
        break;
      case 'ask_question':
        if (voiceSignal.text) {
          void handleAskSubmit(undefined, voiceSignal.text);
        }
        break;
      default:
        break;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceSignal]);

  const handleClearChat = async () => {
    setClearing(true);
    try {
      await clearConversation();
      lastAnalysis.current = null;
      onConversationChange([]);
      setConfirmClear(false);
      onAnnounce('Conversation cleared.');
    } catch {
      setAskError('Could not clear conversation history.');
    } finally {
      setClearing(false);
    }
  };

  const sourceLabelForMessage = (type: ConversationEntry['sourceType']): string => {
    switch (type) {
      case 'vision':
        return 'Image analysis';
      case 'memory':
        return 'Saved memory';
      case 'combined':
        return 'Image and memory';
      default:
        return BRAND.assistantName;
    }
  };

  const status = cameraStarting ? 'Waiting for camera access'
    : cameraActive ? (capturedImage ? `${BRAND.cameraActive} · Reviewing photo` : BRAND.cameraActive)
    : capturedImage ? 'Photo selected · Camera off' : 'Camera off';
  const processing = analyzing ? (readingText ? 'Reading text…' : 'Describing scene…')
    : asking ? 'Thinking…' : liveUnderstandingAnalyzing ? 'Checking a frame…' : '';
  const hasSource = cameraActive || Boolean(capturedImage);
  const prompts: { label: string; draft?: string }[] = photo?.sample
    ? [
        { label: 'What’s on the whiteboard?' },
        { label: 'Where is the blue backpack?' },
        { label: 'Remember the backpack’s location', draft: 'Remember that the blue backpack was beside the front desk in Room 204.' },
      ]
    : capturedImage
      ? [{ label: 'What text can you read?' }, { label: 'What objects are in this photo?' }]
      : [{ label: 'Where did I last leave my backpack?' }, { label: 'What did I ask you to remember?' }];

  const playback = (text: string) => (
    <button type="button" className="btn btn-quiet va-read"
      onClick={() => isSpeaking ? onStopSpeaking() : onSpeakText(text, { force: true })}>
      {isSpeaking ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
      {isSpeaking ? 'Stop speech' : 'Read aloud'}
    </button>
  );

  return (
    <>
      <div className="va">
        <div className="va-heading">
          <div className="va-identity">
            <div className="va-orb" data-sphere-target="camera" aria-hidden="true" />
            <div>
              <h1 className="page-title">Visual assistant</h1>
              <p className="va-status" data-active={cameraActive}>
                {status}{processing && <span> · {processing}</span>}
              </p>
            </div>
          </div>
          <div className="va-sources">
            <input ref={fileInputRef} hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={handleFileUpload} aria-label="Upload a photo for analysis" />
            <button className="btn" type="button" onClick={() => fileInputRef.current?.click()}>
              <Upload aria-hidden="true" />Upload photo
            </button>
            <button type="button" className="btn" onClick={handleLoadSampleClassroom}>
              <GraduationCap aria-hidden="true" />Classroom sample
            </button>
          </div>
        </div>

        <div className="va-layout">
          <div className="va-observation">
            <section className="va-camera" aria-label="Camera and image input" ref={cameraControls}>
              <div className="va-stage" data-source={hasSource}>
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  aria-label="Live camera preview"
                  aria-hidden={!cameraActive || Boolean(capturedImage)}
                />
                <canvas ref={canvasRef} hidden aria-hidden="true" />
                {capturedImage && (
                  <img src={capturedImage}
                    alt={photo?.sample ? 'Room 204, with a blue backpack beside the front desk and a seminar schedule on the whiteboard.' : imageLabel || 'Photo selected for analysis'}
                    onError={() => {
                      selectPhoto(null);
                      setFileError('Could not display this image. Please choose a different photo.');
                    }} />
                )}
                {!hasSource && (
                  <div className="va-start">
                    <div className="va-lens" aria-hidden="true">
                      {cameraError ? <CameraOff /> : <Camera />}
                    </div>
                    <h2>{cameraStarting ? 'Waiting for permission' : cameraError ? 'Camera unavailable' : 'What’s in front of you?'}</h2>
                    {cameraError ? <p>{cameraError}</p> : (
                      <p>{cameraStarting
                        ? 'Allow camera access in your browser, or choose a photo instead.'
                        : 'Take a photo to describe the scene or read text.'}</p>
                    )}
                    {cameraStarting ? (
                      <button type="button" className="btn" onClick={stopCamera}>Cancel</button>
                    ) : (
                      <button type="button" className="btn btn-primary" onClick={() => void handleStartCamera()}>
                        {cameraError ? 'Retry camera' : 'Start camera'}
                      </button>
                    )}
                  </div>
                )}
              </div>
              {hasSource && (
                <>
                  <div className="va-caption">
                    <span>{imageLabel || 'Live camera preview'}</span>
                    {capturedImage && (
                      <button type="button" className="btn btn-quiet" onClick={() => selectPhoto(null)}>
                        <X aria-hidden="true" />{cameraActive ? 'Back to live' : 'Remove photo'}
                      </button>
                    )}
                    {cameraActive || cameraStarting ? (
                      <button type="button" className="btn btn-quiet va-stop" onClick={() => {
                        stopCamera();
                        onAnnounce('Camera stopped.');
                      }}>
                        <CameraOff aria-hidden="true" />{cameraStarting ? 'Cancel' : 'Stop camera'}
                      </button>
                    ) : (
                      <button type="button" className="btn btn-quiet" onClick={() => void handleStartCamera()}>
                        <Camera aria-hidden="true" />Start camera
                      </button>
                    )}
                  </div>
                  <div className="va-dock" role="group" aria-label="Image actions">
                    {cameraActive && (
                      <button type="button" onClick={() => handleCapturePhoto()} className="btn" disabled={analyzing}>
                        <Camera aria-hidden="true" />{capturedImage ? 'Retake photo' : 'Capture photo'}
                      </button>
                    )}
                    <button type="button" className="btn btn-primary"
                      onClick={() => void handleAnalyzeScene()} disabled={analyzing || cameraStarting}>
                      {analyzing && !readingText ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ScanEye aria-hidden="true" />}
                      {analyzing && !readingText ? 'Describing…' : 'Describe scene'}
                    </button>
                    <button type="button" className="btn" onClick={handleReadVisibleText} disabled={analyzing || cameraStarting}>
                      {analyzing && readingText ? <Loader2 className="animate-spin" aria-hidden="true" /> : <ScanText aria-hidden="true" />}
                      {analyzing && readingText ? 'Reading…' : 'Read visible text'}
                    </button>
                  </div>
                  {cameraError && <p className="va-alert">{cameraError}</p>}
                  {visionConfigured === false && !analysisError && !analysis && (
                    <p className="va-notice">Photo analysis needs a server API key. Capture and saved memories are available.</p>
                  )}
                </>
              )}
              {fileError && <p className="va-alert" role="alert">{fileError}</p>}
              {analysisError && <p className="va-alert">{analysisError}</p>}
            </section>

            {analysis && (
              <section aria-labelledby="va-description-heading" className="va-result">
                <div className="va-row">
                  <h2 id="va-description-heading">Scene description</h2>
                  {playback(readingText && analysis.visibleText.length ? analysis.visibleText.join('. ') : analysis.summary)}
                </div>
                <p>{analysis.summary}</p>
                {analysis.visibleText.length > 0 && (
                  <details className="va-details" open={readingText}>
                    <summary>Visible text and signs <ChevronDown aria-hidden="true" /></summary>
                    <ul>{analysis.visibleText.map((line, i) => <li key={i}>{line}</li>)}</ul>
                  </details>
                )}
                <details className="va-details">
                  <summary>Objects and layout <ChevronDown aria-hidden="true" /></summary>
                  <h3>Objects</h3>
                  {analysis.objects.length
                    ? <ul>{analysis.objects.map((item, i) => <li key={i}>{item}</li>)}</ul>
                    : <p>None clearly identified.</p>}
                  <h3>Furniture</h3>
                  {analysis.furniture.length
                    ? <ul>{analysis.furniture.map((item, i) => <li key={i}>{item}</li>)}</ul>
                    : <p>None clearly identified.</p>}
                  {analysis.spatialRelationships.length > 0 && <>
                    <h3>Spatial layout</h3>
                    <ul>{analysis.spatialRelationships.map((item, i) => <li key={i}>{item}</li>)}</ul>
                  </>}
                </details>
                {analysis.suggestedObservations.length > 0 && (
                  <details className="va-details">
                    <summary>Save an observation <ChevronDown aria-hidden="true" /></summary>
                    {analysis.suggestedObservations.map((obs, i) => (
                      <div className="va-suggestion" key={i}>
                        <div>
                          <p>{obs.description}</p>
                          <small>{formatCategoryLabel(obs.category)} · AI-observed</small>
                        </div>
                        <button type="button" className="btn" onClick={() => setPendingConsent({
                          ...obs, source: 'ai_observed', reason: 'Suggested from the selected image.',
                        })}>
                          <BookmarkPlus aria-hidden="true" />Review and save
                        </button>
                      </div>
                    ))}
                  </details>
                )}
                {analysis.uncertaintyNotes && <p className="va-fine">{analysis.uncertaintyNotes}</p>}
                {analysisDisclaimer && <p className="va-fine">{analysisDisclaimer}</p>}
              </section>
            )}

            <section className="va-live" aria-labelledby="va-live-heading">
              <div className="va-row">
                <div>
                  <h2 id="va-live-heading">Live understanding</h2>
                  <p className="va-fine">{liveUnderstandingNote || `Checks the camera for changes every ${settings.liveSampleIntervalSec} seconds.`}</p>
                </div>
                <button type="button" className="btn" disabled={cameraStarting}
                  aria-label={liveUnderstandingActive ? 'Stop live understanding' : 'Start live understanding'}
                  onClick={() => liveUnderstandingActive ? stopLiveUnderstanding() : void handleStartCamera(true)}>
                  {liveUnderstandingActive ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                  {liveUnderstandingActive ? 'Stop live' : 'Start live'}
                </button>
              </div>
              {liveUnderstandingError && <p role="alert" className="va-alert">{serviceError(liveUnderstandingError, 'Unable to analyze a live frame.')}</p>}
              {onAnnouncementModeChange && (
                <details className="va-details">
                  <summary>Announcements
                    <span>{settings.liveAnnouncementMode === 'off' ? 'Off' : settings.liveAnnouncementMode === 'changes' ? 'All changes' : 'Important only'}</span>
                    <ChevronDown aria-hidden="true" />
                  </summary>
                  <div className="va-modes" role="group" aria-label="Live announcements">
                    {([
                      { id: 'important', label: 'Important only' },
                      { id: 'changes', label: 'All changes' },
                      { id: 'off', label: 'Off' },
                    ] as const).map(({ id, label }) => (
                      <button key={id} type="button" className="btn" aria-pressed={settings.liveAnnouncementMode === id}
                        onClick={() => onAnnouncementModeChange(id)}>{label}</button>
                    ))}
                  </div>
                  <p className="va-fine">Live understanding sends changed frames for analysis without saving the raw images.</p>
                </details>
              )}
            </section>

            {liveFrame && (
              <section aria-label="Live camera scene context" className="va-result">
                <div className="va-row">
                  <div>
                    <h2>Latest camera observation</h2>
                    {liveFrameAt && <time dateTime={liveFrameAt}>{formatDisplayTime(liveFrameAt)}</time>}
                  </div>
                  {playback(liveFrame.summary)}
                </div>
                <p>{liveFrame.summary}</p>
                {liveFrame.hasMeaningfulChange && liveFrame.changeAnnouncement && (
                  <p className="va-change"><strong>Latest change</strong> {liveFrame.changeAnnouncement}</p>
                )}
                <details className="va-details">
                  <summary>Scene details <ChevronDown aria-hidden="true" /></summary>
                  {liveFrame.objects.length > 0 && (
                    <ul>{liveFrame.objects.map((item, i) => <li key={i}>{item.label} · {item.position}</li>)}</ul>
                  )}
                  {liveFrame.spatialNotes.length > 0 && (
                    <ul>{liveFrame.spatialNotes.map((note, i) => <li key={i}>{note}</li>)}</ul>
                  )}
                  {liveFrame.visibleText.length > 0 && <p>Visible text · {liveFrame.visibleText.join(' · ')}</p>}
                  {liveFrame.personPresent && <p>A person was visible. Identity is unknown.</p>}
                  <p>{liveFrame.uncertaintyNotes}</p>
                </details>
                <button type="button" className="btn" onClick={() => setPendingConsent({
                  description: liveFrame.summary,
                  category: 'room_layout',
                  source: 'ai_observed',
                  objectLabel: liveFrame.objects[0]?.label || null,
                  locationHint: liveFrame.objects[0]?.position || null,
                  reason: 'Save current live scene observation with consent.',
                })}>
                  <BookmarkPlus aria-hidden="true" />Remember this
                </button>
              </section>
            )}
          </div>

          <section className="va-chat panel" aria-labelledby="va-conversation-heading">
            <div className="va-row">
              <h2 id="va-conversation-heading"><MessageCircle aria-hidden="true" />Conversation</h2>
              {conversation.length > 0 && (
                <button className="icon-btn" type="button" title="Clear conversation" aria-label="Clear conversation history"
                  disabled={asking || analyzing || clearing} aria-expanded={confirmClear}
                  onClick={() => setConfirmClear(!confirmClear)}>
                  <Trash2 aria-hidden="true" />
                </button>
              )}
            </div>

            {confirmClear && (
              <div className="va-confirm" role="group" aria-label="Confirm clearing conversation">
                <p>Clear all messages? Saved memories will stay in your library.</p>
                <div className="va-actions">
                  <button className="btn" type="button" disabled={clearing} onClick={() => setConfirmClear(false)}>Cancel</button>
                  <button className="btn btn-danger" type="button" disabled={clearing || asking || analyzing} onClick={handleClearChat}>
                    {clearing ? 'Clearing…' : 'Clear messages'}
                  </button>
                </div>
              </div>
            )}
            {conversation.length === 0 ? (
              <div className="va-welcome">
                <p>{capturedImage ? 'Ask about the photo or a saved memory.' : 'Ask a question or tell me what to remember.'}</p>
                <div className="va-prompts" aria-label="Example questions">
                  {prompts.map(({ label, draft }) => (
                    <button key={label} type="button" onClick={() => {
                      setQuestion(draft ?? label);
                      composerRef.current?.focus();
                    }}>
                      {label}
                      <ArrowUpRight aria-hidden="true" />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div ref={chatFeedRef} className="va-feed" tabIndex={0} role="log" aria-label="Conversation history" aria-live="off">
                {conversation.map((entry) => (
                  <article key={entry.id} className="va-message" data-role={entry.role}>
                    <div className="va-meta">
                      <strong>{entry.role === 'user' ? 'You' : entry.sourceType === 'system' ? BRAND.assistantName : `${BRAND.assistantName} · ${sourceLabelForMessage(entry.sourceType)}`}</strong>
                      <time dateTime={entry.createdAt}>{formatDisplayTime(entry.createdAt)}</time>
                    </div>
                    <p>{entry.content}</p>
                    {entry.memoryRefs.length > 0 && (
                      <details className="va-details">
                        <summary>Referenced memories <ChevronDown aria-hidden="true" /></summary>
                        {entry.memoryRefs.map((ref) => (
                          <div key={ref.id}>
                            <p>{ref.description}</p>
                            <small>{formatDisplayTime(ref.createdAt)} · {formatSourceLabel(ref.source)} · {ref.provider === 'hindsight' ? 'Hindsight' : 'SQLite demo'}</small>
                          </div>
                        ))}
                      </details>
                    )}
                    {entry.role === 'assistant' && playback(entry.content)}
                  </article>
                ))}
              </div>
            )}

            <form className="va-form" onSubmit={handleAskSubmit}>
              {askError && <p role="alert" className="va-alert">{askError}</p>}
              {voiceError && <p role="alert" className="va-alert">{voiceError}</p>}
              {saveNotice && <p role="status" className="va-notice">{saveNotice}</p>}
              <div className="va-options">
                {capturedImage && (
                  <label>
                    <input type="checkbox" checked={attachImageToQuestion} onChange={(e) => setAttachImageToQuestion(e.target.checked)} />
                    Include photo
                  </label>
                )}
                <label title={`When off, ${BRAND.name} still checks memory for relevant questions.`}>
                  <input type="checkbox" checked={includeMemory} onChange={(e) => setIncludeMemory(e.target.checked)}
                    aria-describedby="va-search-default" />
                  Always search memory
                </label>
                <span className="sr-only" id="va-search-default">Memory is searched automatically when relevant.</span>
              </div>
              <div className="va-compose">
                <label htmlFor="assistant-question-input" className="sr-only">Ask a question or describe an observation to remember</label>
                <textarea
                  id="assistant-question-input"
                  ref={composerRef}
                  rows={2}
                  maxLength={1000}
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleAskSubmit();
                    }
                  }}
                  placeholder={isListening ? 'Speak your question…' : `Message ${BRAND.assistantName}…`}
                />
                <div className="va-actions">
                  {!liveSessionActive && (
                    <button type="button" className="icon-btn" onClick={handleToggleListening}
                      aria-pressed={isListening} aria-label={isListening ? 'Stop listening' : 'Speak question'}
                      title={isListening ? 'Stop listening' : 'Speak question'}>
                      {isListening ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
                    </button>
                  )}
                  <button type="button" className="btn btn-quiet va-save" onClick={() => setPendingConsent({
                    description: question.trim(),
                    category: 'general',
                    source: 'user_confirmed',
                    objectLabel: null,
                    locationHint: null,
                    reason: 'Manual observation save requested.',
                  })}>
                    <BookmarkPlus aria-hidden="true" />Save note
                  </button>
                  <button type="submit" className="btn btn-primary va-send" disabled={asking || clearing || !question.trim()}>
                    {asking ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Send aria-hidden="true" />}
                    {asking ? 'Thinking…' : 'Send'}
                  </button>
                </div>
              </div>
              <p className="va-fine">{isListening
                ? 'Speak when your microphone turns on. Review the text before sending.'
                : cameraActive && !capturedImage
                  ? 'Capture a photo to include it with your message.'
                  : 'You’ll review each memory before saving it.'}</p>
            </form>
          </section>
        </div>
      </div>
      {pendingConsent && (
        <ConsentMemoryModal
          initialDescription={pendingConsent.description}
          initialCategory={pendingConsent.category}
          initialSource={pendingConsent.source}
          initialObjectLabel={pendingConsent.objectLabel}
          initialLocationHint={pendingConsent.locationHint}
          memoryModeLabel={memoryModeLabel}
          saving={savingMemory}
          saveError={saveError}
          onCancel={() => { setPendingConsent(null); setSaveError(null); }}
          onConfirm={handleConfirmSaveMemory}
        />
      )}
    </>
  );
}
