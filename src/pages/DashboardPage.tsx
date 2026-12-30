import { BRAND } from '../../shared/brand';
import { AudioLines, Camera, Keyboard, Layers3, Mic, MicOff, Upload, Volume2 } from 'lucide-react';
import type { LiveAssistantPhase } from '../components/ai/activity';
import './home.css';

interface DashboardProps {
  onTalk: () => void;
  onPlayWelcome?: () => void;
  onCamera: () => void;
  onUpload?: () => void;
  onCompose: () => void;
  onMemories: () => void;
  voiceEnabled: boolean;
  active: boolean;
  status: string;
  phase: LiveAssistantPhase;
}

export function DashboardPage({ onTalk, onPlayWelcome, onCamera, onUpload, onCompose, onMemories, voiceEnabled, active, status, phase }: DashboardProps) {
  const TalkIcon = !voiceEnabled || phase === 'paused' ? MicOff : active ? AudioLines : Mic;
  const action = active ? 'Return to live conversation' : voiceEnabled ? 'Start live conversation' : 'Enable voice in Settings';
  return (
    <div className="home">
      <div className="home-sky" data-sphere-target="home" aria-hidden="true" />
      <div className="home-greeting">
        <h1>Hello, I'm <span>{BRAND.assistantName}.</span></h1>
        <p className="home-purpose">
          I’m a voice-first AI assistant for blind and visually impaired people.
          I describe your surroundings, read labels and help you remember where you left things.
        </p>
        {onPlayWelcome && (
          <button className="btn home-welcome" type="button" onClick={onPlayWelcome}>
            <Volume2 aria-hidden="true" size={20} /> Play introduction
          </button>
        )}
        <p className="home-status" role="status" aria-live="polite">{status}</p>
      </div>
      <div className="home-voice">
        <button type="button" className="home-talk" data-active={active} aria-label={action}
          aria-keyshortcuts="Alt+Shift+C" title={action} onClick={onTalk}>
          <TalkIcon size={32} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>
      <div className="home-actions" role="group" aria-label="More ways to interact" data-upload={Boolean(onUpload)}>
        <button type="button" onClick={onCamera} aria-label="Open Camera">
          <Camera aria-hidden="true" /><span><span className="long-label">Open </span>Camera</span>
        </button>
        {onUpload && (
          <button type="button" onClick={onUpload} aria-label="Upload Image">
            <Upload aria-hidden="true" /><span>Upload<span className="long-label"> Image</span></span>
          </button>
        )}
        <button type="button" onClick={onCompose} aria-label="Type a Message">
          <Keyboard aria-hidden="true" /><span><span className="long-label">Type a </span>Message</span>
        </button>
        <button type="button" onClick={onMemories} aria-label="Memory Library">
          <Layers3 aria-hidden="true" /><span>Memory<span className="long-label"> Library</span></span>
        </button>
      </div>
    </div>
  );
}
