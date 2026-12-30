import type { SpeechStatus } from '../../types';
import type { WakeWordStatus } from '../../services/wakeWordService';

export type LiveAssistantPhase =
  | 'idle' | 'starting' | 'listening' | 'thinking' | 'speaking'
  | 'paused' | 'reconnecting' | 'stopped' | 'error';

export interface Activity {
  phase: LiveAssistantPhase;
  micLive: boolean;
  muted: boolean;
  session: boolean;
  speech: SpeechStatus;
  wake: WakeWordStatus;
  processing: boolean;
  interim: boolean;
}

/** A requested utterance may be blocked by the browser. Only speech events count. */
export function visiblePhase(state: Activity): LiveAssistantPhase {
  if (state.speech === 'paused') return 'paused';
  if (state.speech === 'speaking') return 'speaking';
  if (state.processing) return 'thinking';
  if (state.wake === 'triggered' && !state.session) return 'listening';
  if (!state.session) return state.wake === 'starting' ? 'starting' : 'idle';
  if (state.phase === 'thinking') return 'thinking';
  if (state.muted) return 'paused';
  if (state.phase === 'speaking') return 'idle';
  if (state.phase === 'listening' && !state.micLive) return 'stopped';
  return state.phase;
}

export function canReadMeter(state: Activity) {
  return state.session && state.phase === 'listening' && state.micLive &&
    !state.muted && !state.processing && state.speech === 'idle';
}
