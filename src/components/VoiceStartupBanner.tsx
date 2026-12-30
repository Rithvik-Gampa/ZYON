import { Mic, Volume2, X } from 'lucide-react';
import type { MicPermissionState } from '../services/speech';

export type StartupBannerMode = 'autoplay_blocked' | 'mic_prompt' | 'mic_denied' | null;

interface VoiceStartupBannerProps {
  mode: StartupBannerMode;
  isReturningUser: boolean;
  micPermission: MicPermissionState;
  onStartVoiceExperience: () => void;
  onEnableMicrophone: () => void;
  onDismiss: () => void;
}

export function VoiceStartupBanner({
  mode,
  isReturningUser,
  micPermission,
  onStartVoiceExperience,
  onEnableMicrophone,
  onDismiss,
}: VoiceStartupBannerProps) {
  const welcome = mode === 'autoplay_blocked';
  if (!mode || (!welcome && micPermission === 'unsupported')) return null;

  const denied = mode === 'mic_denied' || micPermission === 'denied';
  const action = welcome
    ? isReturningUser ? 'Play welcome message' : 'Hear the introduction'
    : denied ? 'Retry microphone' : 'Enable microphone';
  const Icon = welcome ? Volume2 : Mic;

  return (
    <section
      aria-label={welcome ? 'Voice introduction' : 'Microphone access'}
      className="vt-notice"
      data-warning={denied || undefined}
    >
      {denied && (
        <p>Microphone access is blocked. Allow access in your browser’s site settings or type a command below.</p>
      )}
      {!denied && !welcome && <p>Allow the microphone to start a live conversation.</p>}
      <div className="vt-line">
        <button type="button" className="vt-action" onClick={welcome ? onStartVoiceExperience : onEnableMicrophone}>
          <Icon size={19} aria-hidden="true" />
          {action}
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label={welcome ? 'Dismiss welcome message' : 'Continue without microphone'}
          onClick={onDismiss}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
