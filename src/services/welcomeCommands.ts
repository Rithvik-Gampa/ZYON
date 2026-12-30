import { BRAND } from '../../shared/brand';
import { startListening, type MicPermissionState } from './speech';
import { matchesWakeWord } from './wakeWordService';
import { parseVoiceCommand } from './voiceCommands';

export function welcomeMessage(permission: MicPermissionState, recognitionSupported: boolean, returning = false) {
  const introduction = returning ? BRAND.returningIntroduction : BRAND.introduction;
  if (!recognitionSupported || permission === 'unsupported') {
    return `${introduction} Voice commands are unavailable here. Use the Open Camera button for assistance.`;
  }
  if (permission === 'granted') return `${introduction} ${BRAND.welcomeChoices}`;
  const instruction = permission === 'denied'
    ? 'To use voice commands, allow microphone access in your browser settings and tap the microphone.'
    : 'To use voice commands, tap the microphone and allow access.';
  return `${introduction} ${instruction} ${BRAND.welcomeChoices}`;
}

// Do not send ambient conversations to the assistant. Only the commands Zyon
// just offered (or an explicitly enabled wake phrase) can start a turn.
export function welcomeCommand(text: string, speaking: boolean, wakeEnabled: boolean): string | null {
  const wake = matchesWakeWord(text);
  const command = wake.matched ? wake.trailingCommand : text.trim();
  const intent = parseVoiceCommand(command);
  if (intent.type === 'stop' || intent.type === 'stop_speaking') return 'stop';
  // The introduction contains "Open camera" but never the wake phrase.
  if (wake.matched && wakeEnabled) return command;
  if (speaking) return null;
  if (/^(?:please\s+)?(?:open|start|turn on)\s+(?:the\s+|my\s+)?camera(?:,?\s+please)?[.!?,]*$/i.test(command)) {
    return 'open camera';
  }
  return null;
}

export function listenForWelcomeCommand(options: {
  speaking: boolean;
  wakeEnabled: boolean;
  onCommand: (command: string) => void;
  onClose: (message?: string, code?: string) => void;
}) {
  let closed = false;
  let cancel: (() => void) | null = null;
  let retry: number | undefined;
  let deadline: number | undefined;

  function dispose() {
    if (closed) return;
    closed = true;
    window.clearTimeout(deadline);
    window.clearTimeout(retry);
    document.removeEventListener('visibilitychange', visibility);
    cancel?.();
  }
  function visibility() {
    if (document.visibilityState !== 'visible') close();
  }
  function close(message?: string, code?: string) {
    if (closed) return;
    dispose();
    options.onClose(message, code);
  }
  function listen() {
    if (closed) return;
    if (document.visibilityState !== 'visible') return close();
    cancel = startListening({
      onTranscript(text, final) {
        if (!final || closed || document.visibilityState !== 'visible') return;
        const command = welcomeCommand(text, options.speaking, options.wakeEnabled);
        if (command === null) return;
        dispose();
        options.onCommand(command);
      },
      onError(message, code) {
        if (code !== 'no-speech') close(message, code);
      },
      onEnd() {
        // Some browsers end a turn after a few seconds of silence.
        if (!closed) retry = window.setTimeout(listen, 150);
      },
    });
  }
  document.addEventListener('visibilitychange', visibility);
  deadline = window.setTimeout(() => close(), options.speaking ? 60000 : 20000);
  listen();
  return dispose;
}
