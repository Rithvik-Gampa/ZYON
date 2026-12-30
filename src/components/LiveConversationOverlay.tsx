import { BRAND } from '../../shared/brand';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowUp,
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  Keyboard,
  MessagesSquare,
  Mic,
  MicOff,
  Pause,
  PhoneOff,
  Play,
  RotateCcw,
  ScanEye,
  Square,
  X,
} from 'lucide-react';
import type { LiveAssistantPhase } from './ai/activity';
import { formatDisplayTime, type ConversationEntry, type SpeechStatus, type SuggestedMemory } from '../types';
import './live-conversation.css';

interface LiveConversationOverlayProps {
  open: boolean;
  phase: LiveAssistantPhase;
  speechStatus: SpeechStatus;
  spokenText?: string;
  isMicLive: boolean;
  muted: boolean;
  interimTranscript: string;
  errorMessage: string | null;
  statusNote: string;
  conversation: ConversationEntry[];
  pendingMemory: SuggestedMemory | null;
  savingMemory: boolean;
  highContrast: boolean;
  reducedMotion: boolean;
  canRepeat: boolean;
  onMinimize: () => void;
  onEndConversation: () => void;
  onToggleMute: () => void;
  onResumeListening: () => void;
  onStopSpeaking: () => void;
  onPauseSpeech: () => void;
  onResumeSpeech: () => void;
  onRepeatLast: () => void;
  onCamera: () => void;
  onCaptureAndLook: () => void;
  onSendText: (text: string) => void;
  onConfirmMemory: () => void;
  onCancelMemory: () => void;
}

const SOURCE: Record<ConversationEntry['sourceType'], string> = {
  vision: 'Image analysis',
  memory: 'Memory',
  combined: 'Image and memory',
  system: BRAND.assistantName,
};

function sessionLabel({ speechStatus, phase, isMicLive, muted, savingMemory }: LiveConversationOverlayProps) {
  // The session can be preparing speech before the browser actually starts playback.
  if (speechStatus === 'paused') return 'Speech paused';
  if (speechStatus === 'speaking') return BRAND.speaking;
  if (phase === 'thinking') return savingMemory ? 'Saving memory…' : BRAND.thinking;
  if (muted || phase === 'paused') return BRAND.paused;
  switch (phase) {
    case 'starting': return 'Starting conversation…';
    case 'reconnecting': return 'Reconnecting…';
    case 'speaking': return 'Preparing a reply…';
    case 'listening': return isMicLive ? BRAND.listening : 'Microphone off';
    case 'stopped': return isMicLive ? 'Listening paused' : 'Microphone off';
    case 'error': return isMicLive ? 'Voice interrupted' : 'Microphone unavailable';
    default: return 'Ready to talk';
  }
}

export function LiveConversationOverlay(props: LiveConversationOverlayProps) {
  const {
    open, phase, speechStatus, spokenText, isMicLive, muted, interimTranscript, errorMessage, statusNote,
    conversation, pendingMemory, savingMemory, highContrast, reducedMotion, canRepeat, onMinimize,
    onEndConversation, onToggleMute, onResumeListening, onStopSpeaking, onPauseSpeech, onResumeSpeech,
    onRepeatLast, onCamera, onCaptureAndLook, onSendText, onConfirmMemory, onCancelMemory,
  } = props;
  const [typedInput, setTypedInput] = useState('');
  const [composing, setComposing] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const typeButton = useRef<HTMLButtonElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const captions = useRef<HTMLDivElement>(null);
  const followHistory = useRef(true);
  const latest = conversation.at(-1);
  const previousEntry = useRef(latest?.id);

  useEffect(() => {
    // Preserve drafts and the current turn on minimize. Never present old history as a new reply.
    if (!open && phase === 'idle') {
      previousEntry.current = latest?.id;
      setTypedInput('');
      setComposing(false);
      setHistoryOpen(false);
    }
  }, [latest?.id, open, phase]);

  useLayoutEffect(() => {
    const room = dialog.current;
    if (!open || !room) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    heading.current?.focus({ preventScroll: true });

    // On phones the visual viewport shrinks when the keyboard opens, even when dvh does not.
    const viewport = window.visualViewport;
    const fitViewport = () => {
      if (!viewport || viewport.scale !== 1) return;
      room.style.setProperty('--live-height', viewport.height + 'px');
      room.style.top = viewport.offsetTop + 'px';
    };
    fitViewport();
    viewport?.addEventListener('resize', fitViewport);
    viewport?.addEventListener('scroll', fitViewport);
    return () => {
      document.body.style.overflow = oldOverflow;
      viewport?.removeEventListener('resize', fitViewport);
      viewport?.removeEventListener('scroll', fitViewport);
      queueMicrotask(() => {
        if (document.activeElement !== document.body) return;
        const target = opener && opener !== document.body && opener.isConnected
          ? opener : document.getElementById('main-content');
        target?.focus({ preventScroll: true });
      });
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !dialog.current) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (composing && (!historyOpen || document.activeElement === input.current)) {
          setComposing(false);
          typeButton.current?.focus();
        } else if (historyOpen) {
          setHistoryOpen(false);
          historyButton.current?.focus();
        } else {
          onMinimize();
        }
      }
      if (event.key !== 'Tab') return;
      const controls = Array.from(dialog.current.querySelectorAll<HTMLElement>(
        'button:enabled, input:enabled, [tabindex="0"]',
      )).filter((node) => node.getClientRects().length);
      const index = controls.indexOf(document.activeElement as HTMLElement);
      if (index === -1 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
        event.preventDefault();
        controls[event.shiftKey ? controls.length - 1 : 0]?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, composing, historyOpen, onMinimize]);

  useLayoutEffect(() => {
    if (open && composing) input.current?.focus({ preventScroll: true });
  }, [open, composing]);

  useLayoutEffect(() => {
    if (pendingMemory) setHistoryOpen(false);
  }, [pendingMemory]);

  useLayoutEffect(() => {
    if (historyOpen) {
      followHistory.current = true;
      captions.current?.focus({ preventScroll: true });
    }
  }, [historyOpen, open]);

  useLayoutEffect(() => {
    const pane = captions.current;
    if (!open || !pane) return;
    // Do not pull the whole page, or someone reviewing a previous turn, back to the end.
    if (historyOpen && followHistory.current) pane.scrollTop = pane.scrollHeight;
    if (!historyOpen) pane.scrollTop = interimTranscript ? pane.scrollHeight : 0;
  }, [open, historyOpen, latest?.id, interimTranscript, pendingMemory, errorMessage]);

  if (!open) return null;

  const busy = phase === 'thinking' || savingMemory;
  const starting = phase === 'starting';
  const playback = speechStatus !== 'idle';
  const paused = speechStatus === 'paused';
  const recover = !starting && (phase === 'error' || phase === 'idle' || phase === 'stopped' || !isMicLive);
  const status = sessionLabel(props);
  const micState = muted ? 'Microphone muted' : isMicLive ? 'Microphone on' : 'Microphone off';
  const micLabel = starting ? 'Waiting' : !isMicLive ? 'Retry' : muted ? 'Unmute' : 'Mute';
  const currentTurn = latest?.id === previousEntry.current ? undefined : latest;
  const actualSpeech = playback && spokenText && spokenText !== errorMessage ? spokenText : '';
  const caption = interimTranscript || actualSpeech || currentTurn?.content;
  const isUser = Boolean(interimTranscript || (!actualSpeech && currentTurn?.role === 'user'));
  const explanation = starting ? 'Allow microphone access in your browser to start talking.'
    : recover && !playback && !busy ? (phase === 'stopped' && statusNote) || 'Retry the microphone or type a message.'
    : phase === 'reconnecting' ? 'Reconnecting speech recognition. You can still type a message.'
    : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const message = typedInput.trim();
    if (!message || busy || starting) return;
    onSendText(message);
    setTypedInput('');
    setHistoryOpen(false);
    input.current?.focus();
  }

  return (
    <div
      ref={dialog}
      className="live-room"
      role="dialog"
      aria-modal="true"
      aria-labelledby="live-conv-heading"
      aria-describedby="live-mic-state"
      data-contrast={highContrast}
      data-reduced={reducedMotion}
      data-composing={composing}
    >
      <header className="live-header">
        <div>
          <h2 id="live-conv-heading" tabIndex={-1} ref={heading}>Live conversation</h2>
          <p id="live-mic-state" data-active={isMicLive && !muted}>
            {isMicLive && !muted ? <Mic aria-hidden="true" /> : <MicOff aria-hidden="true" />}
            {micState}
          </p>
        </div>
        <div className="live-header-actions">
          <button
            type="button"
            ref={historyButton}
            onClick={() => setHistoryOpen(!historyOpen)}
            aria-label="Conversation history"
            aria-expanded={historyOpen}
            aria-controls="live-captions"
          >
            <MessagesSquare aria-hidden="true" />
            <span>History</span>
          </button>
          <button
            type="button"
            onClick={onMinimize}
            aria-label="Minimize and keep conversation active"
            title="Minimize and keep conversation active"
          >
            <ChevronDown aria-hidden="true" />
            <span>Minimize</span>
          </button>
        </div>
      </header>

      <div
        className="live-stage"
        data-compact={historyOpen || Boolean(pendingMemory)}
        data-attention={Boolean(errorMessage) || recover}
      >
        <div data-sphere-target="live" aria-hidden="true" />
        <div
          id="live-captions"
          ref={captions}
          role="region"
          tabIndex={0}
          aria-label={historyOpen ? 'Conversation history' : 'Live captions'}
          onScroll={(event) => {
            const pane = event.currentTarget;
            followHistory.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40;
          }}
        >
          <div className="live-status" role="status" aria-atomic="true">
            {status}
            {status !== micState && <span className="sr-only">. {micState}.</span>}
          </div>
          {errorMessage && !playback ? (
            <p className="live-warning" role="alert">{errorMessage}</p>
          ) : explanation && <p className="live-hint">{explanation}</p>}
          {recover && isMicLive && !muted && !playback && !busy && (
            <button type="button" className="btn btn-quiet live-retry" onClick={onResumeListening}>
              <Mic aria-hidden="true" />Resume listening
            </button>
          )}
          <div className="sr-only" aria-live="polite" aria-atomic="true">
            {pendingMemory && !savingMemory && BRAND.confirmMemory + ' ' + pendingMemory.description + ' Choose Yes, save or Cancel.'}
          </div>
          {pendingMemory && (
            <section className="live-consent" aria-labelledby="live-consent-title" aria-busy={savingMemory}>
              <h3 id="live-consent-title"><Bookmark aria-hidden="true" />{BRAND.confirmMemory}</h3>
              <p>{pendingMemory.description}</p>
              {isMicLive && !muted && <p className="live-hint">Say “yes” to save or “no” to cancel.</p>}
              <div>
                <button type="button" className="btn btn-quiet" disabled={savingMemory} onClick={onCancelMemory}>
                  Cancel
                </button>
                <button type="button" className="btn btn-primary" disabled={savingMemory} onClick={onConfirmMemory}>
                  <Check aria-hidden="true" />{savingMemory ? 'Saving…' : 'Yes, save'}
                </button>
              </div>
            </section>
          )}
          {historyOpen ? (
            <div className="live-history" role="log" aria-label="Conversation messages" aria-relevant="additions">
              {conversation.length === 0 && !interimTranscript && <p className="live-hint">No messages yet.</p>}
              {conversation.map((entry) => (
                <article key={entry.id} data-author={entry.role}>
                  <div>
                    <strong>{entry.role === 'user' ? 'You' : SOURCE[entry.sourceType]}</strong>
                    <time dateTime={entry.createdAt}>{formatDisplayTime(entry.createdAt)}</time>
                  </div>
                  <p>{entry.content}</p>
                </article>
              ))}
              {interimTranscript && <article data-author="user"><strong>You</strong><p>{interimTranscript}</p></article>}
            </div>
          ) : !pendingMemory && (
            <div aria-live={interimTranscript ? 'off' : 'polite'} aria-atomic="true">
              {caption ? (
                <p className="live-phrase" key={interimTranscript ? 'interim' : currentTurn?.id || 'reply'}>
                  <span>{isUser ? 'You' : BRAND.assistantName}</span>
                  {caption}
                </p>
              ) : !explanation && !errorMessage && (
                <p className="live-hint">
                  {muted ? 'Type a message or unmute to talk.'
                    : playback ? 'You can interrupt at any time.'
                    : phase === 'listening' ? 'Speak naturally. You can interrupt at any time.' : statusNote}
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="live-deck">
        <div className="live-tools" role="group" aria-label="Image and speech controls">
          <button type="button" onClick={onCaptureAndLook} disabled={busy || starting} aria-label="Describe the current image or camera view">
            <ScanEye aria-hidden="true" /><span>Describe</span>
          </button>
          <button type="button" onClick={onRepeatLast} disabled={!canRepeat || busy || starting} aria-label="Repeat last response">
            <RotateCcw aria-hidden="true" /><span>Repeat</span>
          </button>
          {playback && (
            <>
              <button type="button" onClick={paused ? onResumeSpeech : onPauseSpeech} aria-label={paused ? 'Resume speech' : 'Pause speech'}>
                {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                <span>{paused ? 'Resume' : 'Pause'}</span>
              </button>
              <button type="button" onClick={onStopSpeaking} aria-label="Stop speech">
                <Square aria-hidden="true" /><span>Stop</span>
              </button>
            </>
          )}
        </div>
        {composing && (
          <form id="live-composer" onSubmit={submit}>
            <label className="sr-only" htmlFor="live-typed-input">Type a message in the live conversation</label>
            <input
              ref={input}
              id="live-typed-input"
              className="field"
              value={typedInput}
              onChange={(event) => setTypedInput(event.target.value)}
              placeholder="Type a message…"
              autoComplete="off"
              enterKeyHint="send"
            />
            <button type="submit" className="btn btn-primary" aria-label="Send typed message" disabled={busy || starting || !typedInput.trim()}>
              <ArrowUp aria-hidden="true" />
            </button>
          </form>
        )}
        <div className="live-dock" role="group" aria-label="Conversation controls">
          <button
            type="button"
            onClick={isMicLive ? onToggleMute : onResumeListening}
            disabled={starting || (!isMicLive && (busy || playback))}
            data-muted={muted || !isMicLive}
            aria-label={starting ? 'Waiting for microphone permission' : micLabel + ' microphone'}
          >
            {isMicLive && !muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
            <span>{micLabel}</span>
          </button>
          <button type="button" onClick={onCamera} aria-label="Open camera">
            <Camera aria-hidden="true" />
            <span>Camera</span>
          </button>
          <button
            type="button"
            ref={typeButton}
            onClick={() => setComposing(!composing)}
            aria-label={composing ? 'Close keyboard' : 'Type a message'}
            aria-expanded={composing}
            aria-controls={composing ? 'live-composer' : undefined}
          >
            {composing ? <X aria-hidden="true" /> : <Keyboard aria-hidden="true" />}
            <span>{composing ? 'Close' : 'Type'}</span>
          </button>
          <button type="button" className="live-end" onClick={onEndConversation} aria-label="End conversation">
            <PhoneOff aria-hidden="true" />
            <span>End</span>
          </button>
        </div>
      </div>
    </div>
  );
}
