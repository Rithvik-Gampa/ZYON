import { BRAND } from '../../shared/brand';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  AudioLines, Camera, ChevronRight, CircleAlert, Compass, Ear, Keyboard, MessageCircleMore, Mic, MicOff,
  Pause, Play, RotateCcw, Send, Square, X,
} from 'lucide-react';
import type { SpeechStatus } from '../types';
import type { WakeWordStatus } from '../services/wakeWordService';
import type { StartupBannerMode } from './VoiceStartupBanner';
import './voice-tools.css';

interface VoiceControlBarProps {
  enabled: boolean;
  isListening: boolean;
  speechStatus: SpeechStatus;
  canRepeat: boolean;
  voiceError: string | null;
  statusMessage: string;
  transcript: string;
  showOnboarding: boolean;
  liveActive?: boolean;
  liveCameraActive?: boolean;
  wakeWordStatus?: WakeWordStatus;
  wakeWordNote?: string;
  startupBanner?: ReactNode;
  startupMode?: StartupBannerMode;
  suspended?: boolean;
  onboardingRequest?: number;
  onToggleWakeWord?: () => void;
  onOpenLiveConversation: () => void;
  onActivateVoice: () => void;
  onSubmitCommandText: (command: string) => void;
  onRepeatLast: () => void;
  onPauseSpeech: () => void;
  onResumeSpeech: () => void;
  onStopSpeech: () => void;
  onOpenGuide: () => void;
  onSkipOnboarding: () => void;
  onStartGuideFromOnboarding: () => void;
  onDismissError: () => void;
}

const wakeLabels: Record<WakeWordStatus, string> = {
  off: 'Off',
  starting: 'Starting',
  standby: 'On',
  paused_background: 'Paused',
  paused_conversation: 'Paused',
  triggered: 'Detected',
  unsupported: 'Unavailable',
  error: 'Retry',
};

const nativePopover = typeof HTMLElement === 'undefined' || 'showPopover' in HTMLElement.prototype;

export function VoiceControlBar({
  enabled, isListening, speechStatus, canRepeat, voiceError, statusMessage, transcript,
  showOnboarding, liveActive = false, liveCameraActive = false, wakeWordStatus = 'off',
  wakeWordNote = '', startupBanner, startupMode, suspended = false, onboardingRequest = 0,
  onToggleWakeWord, onOpenLiveConversation, onActivateVoice, onSubmitCommandText,
  onRepeatLast, onPauseSpeech, onResumeSpeech, onStopSpeech, onOpenGuide,
  onSkipOnboarding, onStartGuideFromOnboarding, onDismissError,
}: VoiceControlBarProps) {
  const panelId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const commandToggle = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const [command, setCommand] = useState('');

  const wakeEnabled = ['standby', 'starting', 'triggered', 'paused_conversation', 'paused_background'].includes(wakeWordStatus);
  const hasWarning = Boolean(voiceError) || startupMode === 'mic_denied';
  const playing = speechStatus !== 'idle';
  const paused = speechStatus === 'paused';
  const liveLabel = liveActive ? 'Return to conversation' : 'Live voice';
  const TriggerIcon = hasWarning ? CircleAlert : wakeEnabled ? Ear : AudioLines;
  const triggerNote = hasWarning ? 'Voice notice' : wakeEnabled ? 'Wake word ' + wakeLabels[wakeWordStatus] : '';

  const setVisible = useCallback((visible: boolean) => {
    if (!nativePopover) setOpen(visible);
    else if (visible) panel.current?.showPopover();
    else panel.current?.hidePopover();
  }, []);

  // Explicit replay from Settings should show the guide. Automatic welcomes leave Home clear.
  useEffect(() => {
    if (onboardingRequest) setVisible(true);
  }, [onboardingRequest, setVisible]);

  useEffect(() => {
    if (suspended) setVisible(false);
  }, [suspended, setVisible]);

  const dismiss = useCallback(() => {
    setVisible(false);
    trigger.current?.focus({ preventScroll: true });
  }, [setVisible]);

  useEffect(() => {
    const sheet = panel.current;
    if (!open || !sheet) {
      setTyping(false);
      return;
    }
    sheet.scrollTop = 0;
    sheet.querySelector('button')?.focus({ preventScroll: true });
    if (nativePopover) return;

    // Keep older browsers usable when the native top layer is unavailable.
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!sheet.contains(target) && !trigger.current?.contains(target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) dismiss();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [dismiss, open]);

  // iOS and Android keyboards may resize only the visual viewport.
  useEffect(() => {
    const viewport = window.visualViewport;
    const sheet = panel.current;
    if (!open || !viewport || !sheet) return;
    const resize = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      sheet.style.setProperty('--vt-bottom', inset + 'px');
      sheet.style.setProperty('--vt-height', viewport.height + 'px');
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
    };
  }, [open]);

  const closeTyping = () => {
    setTyping(false);
    commandToggle.current?.focus();
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const text = command.trim();
    if (!text) return;
    dismiss();
    setCommand('');
    onSubmitCommandText(text);
  };

  const playback = (
    <div className="vt-playback" role="group" aria-label="Speech playback controls">
      <button type="button" className="icon-btn" onClick={onRepeatLast} disabled={!canRepeat}
        aria-label="Repeat the last spoken response" title="Repeat">
        <RotateCcw size={18} aria-hidden="true" />
      </button>
      {playing && (
        <button type="button" className="icon-btn" onClick={paused ? onResumeSpeech : onPauseSpeech}
          aria-label={paused ? 'Resume speech playback' : 'Pause speech playback'} title={paused ? 'Resume' : 'Pause'}>
          {paused ? <Play size={18} aria-hidden="true" /> : <Pause size={18} aria-hidden="true" />}
        </button>
      )}
      <button type="button" className="icon-btn" disabled={!playing} aria-label="Stop speech playback" title="Stop"
        onClick={() => {
          if (!open) trigger.current?.focus({ preventScroll: true });
          onStopSpeech();
        }}>
        <Square size={15} fill="currentColor" aria-hidden="true" />
      </button>
    </div>
  );

  return (
    <section className="vt" aria-label="Voice assistant and speech controls" data-expanded-tools={playing || liveActive || isListening || undefined}>
      {!open && playing && playback}
      {!open && liveActive && (
        <button type="button" className="vt-shortcut" onClick={onOpenLiveConversation}
          aria-label="Return to voice conversation" title={liveLabel}>
          <MessageCircleMore size={20} aria-hidden="true" />
          <span>Return to voice</span>
        </button>
      )}
      {!open && isListening && !liveActive && (
        <button type="button" className="vt-shortcut" onClick={onActivateVoice}
          aria-label="Stop listening for voice command" title="Stop listening">
          <MicOff size={20} aria-hidden="true" />
          <span>Stop listening</span>
        </button>
      )}
      <button
        ref={trigger}
        type="button"
        popoverTarget={nativePopover ? panelId : undefined}
        onClick={nativePopover ? undefined : () => setOpen(!open)}
        className="vt-trigger"
        data-warning={hasWarning || undefined}
        aria-label={triggerNote ? 'Voice tools, ' + triggerNote : 'Voice tools'}
        title="Voice tools"
        aria-controls={panelId}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <TriggerIcon size={19} aria-hidden="true" />
        <span>Voice tools</span>
      </button>

      <div
        id={panelId}
        ref={panel}
        popover="auto"
        hidden={!nativePopover && !open}
        role="dialog"
        aria-label="Voice tools"
        className="vt-panel"
        onToggle={event => setOpen(event.newState === 'open')}
        onBlur={event => {
          const next = event.relatedTarget;
          if (next && next !== trigger.current && !event.currentTarget.contains(next)) setVisible(false);
        }}
      >
        <div className="vt-line vt-header">
          <h2>Voice tools</h2>
          <button type="button" className="icon-btn" aria-label="Close voice tools" onClick={dismiss}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        {enabled && !liveActive && startupBanner}
        {voiceError && (!enabled || liveActive || startupMode !== 'mic_denied') && (
          <div className="vt-notice vt-line" data-warning>
            <p>{voiceError}</p>
            <button type="button" className="icon-btn" onClick={onDismissError} aria-label="Dismiss voice notice">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        )}
        {showOnboarding && (
          <section className="vt-notice" aria-label="Voice assistant welcome guide">
            <h3>Welcome to {BRAND.name}</h3>
            <p>Ask me to read text, describe a room or recall a memory. Say “Guide me” to learn more.</p>
            <div className="vt-welcome-actions">
              <button type="button" className="btn" onClick={() => { dismiss(); onStartGuideFromOnboarding(); }}>
                Start guide
              </button>
              <button type="button" className="btn btn-quiet" onClick={onSkipOnboarding}>Skip welcome</button>
            </div>
          </section>
        )}

        <div className="vt-line vt-player">
          <span>{paused ? 'Paused' : playing ? 'Speaking' : 'Playback'}</span>
          {open && playback}
        </div>
        {!enabled && <p className="vt-note">Voice is off in Settings. You can still type commands.</p>}
        <button type="button" className="vt-action" disabled={!enabled && !liveActive}
          onClick={() => { dismiss(); onOpenLiveConversation(); }}
          aria-label={liveActive ? liveLabel : 'Start continuous live voice conversation'}>
          <AudioLines size={20} aria-hidden="true" />
          {liveLabel}
          <ChevronRight size={17} className="vt-end" aria-hidden="true" />
        </button>
        {!liveActive && (
          <button type="button" className="vt-action" disabled={!enabled && !isListening}
            onClick={onActivateVoice} aria-pressed={isListening}
            aria-label={isListening ? 'Stop listening for voice command' : 'Speak a command'}>
            {isListening ? <MicOff size={20} aria-hidden="true" /> : <Mic size={20} aria-hidden="true" />}
            {isListening ? 'Stop listening' : 'Speak a command'}
          </button>
        )}
        {isListening && <p className="vt-note">{transcript || 'Listening for a command…'}</p>}
        <button type="button" className="vt-action" ref={commandToggle} aria-expanded={typing}
          onClick={() => setTyping(value => !value)}>
          <Keyboard size={20} aria-hidden="true" />
          Type a command
          <ChevronRight size={17} className="vt-end" aria-hidden="true" />
        </button>
        {typing && (
          <form className="vt-command" onSubmit={submit} aria-label="Type a voice command" onKeyDown={event => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              closeTyping();
            }
          }}>
            <input type="text" autoFocus className="field" value={command} onChange={e => setCommand(e.target.value)}
              aria-label="Navigation or assistant command" placeholder="Try “Open my memories”" />
            <button type="submit" className="icon-btn" disabled={!command.trim()} aria-label="Run command" title="Run command">
              <Send size={19} aria-hidden="true" />
            </button>
          </form>
        )}
        {onToggleWakeWord && (
          <button type="button" className="vt-action" onClick={onToggleWakeWord}
            disabled={(!enabled || isListening) && !wakeEnabled} aria-pressed={wakeEnabled}
            aria-label={BRAND.wakePhrase + ' ' + wakeLabels[wakeWordStatus] + '. ' + (wakeEnabled ? 'Disable' : 'Enable') + ' wake-word standby in this tab'}>
            <Ear size={20} aria-hidden="true" />
            {BRAND.wakePhrase}{' '}
            <span className="vt-end">{wakeLabels[wakeWordStatus]}</span>
          </button>
        )}
        {wakeEnabled && <p className="vt-note">{wakeWordNote || 'Browser recognition may use an online service.'}</p>}
        <button type="button" className="vt-action" onClick={() => { dismiss(); onOpenGuide(); }}
          aria-label="Open Guide Me step-by-step instructions">
          <Compass size={20} aria-hidden="true" />
          Guide Me
          <ChevronRight size={17} className="vt-end" aria-hidden="true" />
        </button>
        {liveCameraActive && <p className="vt-note"><Camera size={16} aria-hidden="true" /> {BRAND.cameraActive}</p>}
        {/* AppShell announces status changes in its existing live regions. */}
        {statusMessage && !startupMode && !voiceError && !isListening && !wakeEnabled && (
          <p className="vt-note vt-status">{statusMessage}</p>
        )}
      </div>
    </section>
  );
}
