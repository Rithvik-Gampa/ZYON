import { speakers, firstSpeaker, type SpeechPreferences, type VoiceLanguage } from '../../shared/voice';
import { previewSpeech } from '../services/speech';
import { BRAND } from '../../shared/brand';
import { legacyBank } from '../../shared/storage';
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  Accessibility, AudioLines, Camera, Check, ChevronRight, Compass,
  Minus, Plus, RotateCcw, Server, Volume2,
} from 'lucide-react';
import { updateSettings } from '../services/api';
import {
  getAvailableVoices,
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  subscribeVoicesChanged,
} from '../services/speech';
import type { WakeWordStatus } from '../services/wakeWordService';
import type { AppSettings, HindsightStatus } from '../types';
import './settings.css';

interface SettingsPageProps {
  speech?: { configured: boolean; defaults: SpeechPreferences };
  settings: AppSettings;
  memoryStatus: HindsightStatus | null;
  visionConfigured: boolean;
  wakeWordStatus?: WakeWordStatus;
  onWakeWordChange?: (enabled: boolean) => void;
  onSettingsUpdated: (settings: AppSettings, memoryStatus: HindsightStatus) => void;
  onSpeakText: (text: string, opts?: { force?: boolean; voiceName?: string }) => void;
  onAnnounce: (msg: string, priority?: 'polite' | 'assertive') => void;
  onOpenGuide: () => void;
  onReplayOnboarding: () => void;
}

const tabs = [
  { id: 'voice', label: 'Voice', title: 'Voice & speech', icon: AudioLines },
  { id: 'accessibility', label: 'Accessibility', title: 'Accessibility', icon: Accessibility },
  { id: 'camera', label: 'Camera', title: 'Live camera', icon: Camera },
  { id: 'services', label: 'Services', title: 'Connected services', icon: Server },
] as const;

const shortcuts = [
  ['Tab or Shift + Tab', 'Move between controls'],
  ['Enter or Space', 'Activate a control'],
  ['Arrow keys', 'Move through choices or adjust a slider'],
  ['Left or Right', 'Change steps in Guide Me'],
  ['Escape', 'Close a dialog, menu or guide'],
  ['Alt + Shift + C', `Wake ${BRAND.assistantName}`],
];

const standbyDescriptions: Record<WakeWordStatus, string> = {
  off: 'Listen for “Hey Zyon” across the app. Your browser may process speech online.',
  starting: 'Starting standby. Check the microphone permission prompt.',
  standby: 'Say “Hey Zyon” even during replies. Listening stops when you hide this tab. Your browser may process speech online.',
  paused_background: 'Paused while this tab is in the background.',
  paused_conversation: 'Your live conversation handles the wake phrase while the microphone is on.',
  triggered: 'Wake phrase detected.',
  unsupported: 'This browser cannot listen for a wake phrase. Use Alt + Shift + C.',
  error: 'Standby stopped. Check microphone access and try again.',
};

function SwitchRow({ id, label, hint, checked, disabled, onChange }: {
  id: string;
  label: string;
  hint: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="pref-row pref-switch">
      <span>
        <strong id={id + '-label'}>{label}</strong>
        <span id={id + '-hint'} className="pref-note">{hint}</span>
      </span>
      <span className="pref-switch-control">
        <input
          type="checkbox" role="switch" checked={checked} disabled={disabled}
          aria-labelledby={id + '-label'} aria-describedby={id + '-hint'}
          onChange={e => onChange(e.target.checked)}
        />
        <span aria-hidden="true" className="pref-track">
          <span>{checked && <Check size={15} strokeWidth={3} />}</span>
        </span>
      </span>
    </label>
  );
}

function Choices<T extends string | number>({ name, label, hint, value, options, onChange }: {
  name: string;
  label: string;
  hint?: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (next: T, description: string) => void;
}) {
  return (
    <div className="pref-row">
      <fieldset aria-describedby={hint ? name + '-hint' : undefined}>
        <legend>{label}</legend>
        {hint && <p className="pref-note" id={name + '-hint'}>{hint}</p>}
        <div className="pref-options">
          {options.map(([id, text]) => (
            <label key={id}>
              <input
                type="radio" name={name} checked={value === id} value={id}
                onChange={() => onChange(id, text)}
              />
              <span>{value === id && <Check size={17} aria-hidden="true" />}{text}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

// The native change event commits once per drag. React's input event keeps the
// readout current while the pointer is moving without sending a request per pixel.
function VoiceSlider({ id, label, value, min, max, onCommit, rate = false }: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onCommit: (next: number) => void;
  rate?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  useEffect(() => {
    const slider = input.current!;
    const commit = () => onCommit(slider.valueAsNumber);
    slider.addEventListener('change', commit);
    return () => slider.removeEventListener('change', commit);
  }, [onCommit]);

  const adjustBy = (amount: number) => onCommit(Number(Math.max(min, Math.min(max, draft + amount)).toFixed(2)));
  const volume = id === 'speech-volume';
  const displayedValue = volume ? Math.round(draft * 100) + '%' : draft.toFixed(2);
  return (
    <div className="pref-slider">
      <label htmlFor={id}>
        <strong>{label}</strong>
        <span aria-hidden="true">{displayedValue}{rate ? '×' : ''}</span>
      </label>
      <input
        ref={input} id={id} type="range" min={min} max={max} step={0.05}
        aria-valuetext={rate ? displayedValue + ' times' : displayedValue}
        value={draft} onChange={e => setDraft(e.currentTarget.valueAsNumber)}
      />
      {rate && (
        <div className="pref-adjust">
          <button type="button" className="btn btn-quiet" disabled={draft <= min} onClick={() => adjustBy(-0.1)}>
            <Minus aria-hidden="true" size={16} /> Slower
          </button>
          <button type="button" className="btn btn-quiet" disabled={draft >= max} onClick={() => adjustBy(0.1)}>
            <Plus aria-hidden="true" size={16} /> Faster
          </button>
        </div>
      )}
    </div>
  );
}

export function SettingsPage({
  settings: saved, speech, memoryStatus, visionConfigured, wakeWordStatus, onWakeWordChange,
  onSettingsUpdated, onSpeakText, onAnnounce, onOpenGuide, onReplayOnboarding,
}: SettingsPageProps) {
  const [active, setActive] = useState(0);
  const [compact, setCompact] = useState(false);
  const tab = tabs[active];
  const [bankDraft, setBankDraft] = useState<string | null>(null);
  const bankId = bankDraft ?? (legacyBank(saved.hindsightBankId) ? '' : saved.hindsightBankId);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(getAvailableVoices);
  const [pending, setPending] = useState<Partial<AppSettings>>({});
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const queue = useRef<{ patch: Partial<AppSettings>; note: string } | null>(null);
  const queuedPatch = () => queue.current?.patch ?? {};
  const running = useRef(false);
  const settings = { ...saved, ...pending };
  const saving = Object.keys(pending).length > 0;
  const [draftVoice, setDraftVoice] = useState<Pick<SpeechPreferences, 'sarvamLanguage' | 'sarvamSpeaker'> | null>(null);
  const [browserDraft, setBrowserDraft] = useState<string | null>(null);
  const { sarvamLanguage, sarvamSpeaker } = draftVoice ?? settings;
  const options = new Map(Object.entries(speakers[sarvamLanguage] ?? {}));
  if (speech?.defaults?.sarvamLanguage === sarvamLanguage && !options.has(speech.defaults.sarvamSpeaker)) {
    options.set(speech.defaults.sarvamSpeaker, 'Server default');
  }
  const natural = settings.speechProvider === 'sarvam';
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const report = () => setFailed(true);
    window.addEventListener('zyon-voice-fallback', report);
    return () => window.removeEventListener('zyon-voice-fallback', report);
  }, []);
  const recognitionSupported = isSpeechRecognitionSupported();
  const synthesisSupported = isSpeechSynthesisSupported();
  const wakeActive = wakeWordStatus === undefined
    ? settings.wakeWordEnabled
    : !['off', 'error', 'unsupported'].includes(wakeWordStatus);
  const standbyDisabled = !settings.voiceAssistantEnabled && !wakeActive;

  useEffect(() => {
    const query = window.matchMedia('(max-width: 880px)');
    const syncLayout = () => setCompact(query.matches);
    syncLayout();
    query.addEventListener('change', syncLayout);
    return () => query.removeEventListener('change', syncLayout);
  }, []);

  useEffect(() => {
    setVoices(getAvailableVoices());
    return subscribeVoicesChanged(() => setVoices(getAvailableVoices()));
  }, []);

  // Serialize writes so a late reply can't overwrite a more recent adjustment.
  const save = async (patch: Partial<AppSettings>, note = 'Settings saved.') => {
    setMessage('');
    setError('');
    setPending(previous => ({ ...previous, ...patch }));
    queue.current = { patch: { ...queue.current?.patch, ...patch }, note };
    if (running.current) return;
    running.current = true;
    while (queue.current) {
      const request = queue.current;
      queue.current = null;
      try {
        const result = await updateSettings(request.patch);
        onSettingsUpdated(result.settings, result.memoryStatus);
        if (!queue.current) {
          setMessage('Saved');
          onAnnounce(request.note);
        }
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : 'Unable to save settings. Please try again.';
        setError(reason);
        onAnnounce(reason, 'assertive');
      } finally {
        setPending(queuedPatch());
      }
    }
    running.current = false;
  };

  const navigateTabs = (event: KeyboardEvent<HTMLButtonElement>) => {
    const backwards = ['ArrowLeft', 'ArrowUp'].includes(event.key);
    const forwards = ['ArrowRight', 'ArrowDown'].includes(event.key);
    if (!backwards && !forwards && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
      : (active + (backwards ? -1 : 1) + tabs.length) % tabs.length;
    setActive(next);
    document.getElementById('pref-tab-' + tabs[next].id)?.focus();
  };

  return (
    <div className="preferences">
      <header className="pref-header">
        <h1 className="page-title">Settings</h1>
        <div className="pref-help">
          <button className="btn btn-quiet" type="button" aria-haspopup="dialog" onClick={onOpenGuide}>
            <Compass aria-hidden="true" size={19} /> Guide Me
          </button>
          <button className="btn" type="button" onClick={onReplayOnboarding}>
            <RotateCcw aria-hidden="true" size={18} /> Replay welcome
          </button>
        </div>
      </header>

      <div className="pref-layout">
        <div className="pref-tabs" role="tablist" aria-label="Settings categories" aria-orientation={compact ? 'horizontal' : 'vertical'}>
          {tabs.map(({ id, label, icon: Icon }, index) => (
            <button key={id} type="button" role="tab" aria-selected={active === index}
              aria-controls={'pref-panel-' + id} id={'pref-tab-' + id} tabIndex={active === index ? 0 : -1}
              onClick={() => setActive(index)} onKeyDown={navigateTabs}>
              <Icon size={20} aria-hidden="true" />
              {label}
              <ChevronRight className="pref-chevron" aria-hidden="true" size={17} />
            </button>
          ))}
        </div>

        {tabs.map(({ id }) => (
          <section key={id} className="panel pref-panel" role="tabpanel" id={'pref-panel-' + id}
            aria-labelledby={'pref-tab-' + id} hidden={tab.id !== id}>
            {tab.id === id && <>
              <div className="pref-title">
                <h2>{tab.title}</h2>
                {saving ? <span>Saving…</span> : message && !error && (
                  <span><Check size={16} aria-hidden="true" />{message}</span>
                )}
              </div>
              {error && <p className="pref-error">{error}</p>}

              {id === 'voice' && <>
                <SwitchRow id="voice-enabled" label="Voice assistant"
                  hint="Open Voice tools to start a live conversation or speak a command."
                  checked={settings.voiceAssistantEnabled}
                  onChange={enabled => {
                    if (!enabled && wakeActive) onWakeWordChange?.(false);
                    void save(enabled ? { voiceAssistantEnabled: true } : { voiceAssistantEnabled: false, wakeWordEnabled: false });
                  }} />
                <SwitchRow id="read-aloud" label="Automatic speech"
                  hint="Read welcomes, descriptions, memories and comparisons aloud. Live voice and manual playback stay available."
                  checked={settings.autoSpeak} onChange={enabled => void save({ autoSpeak: enabled })} />
                <SwitchRow id="wake-standby" label={BRAND.wakePhrase}
                  disabled={standbyDisabled}
                  hint={standbyDisabled ? 'Turn on Voice assistant to use the wake phrase.' :
                    wakeWordStatus ? standbyDescriptions[wakeWordStatus] : 'Listen for the wake phrase while this tab is visible.'}
                  checked={wakeActive} onChange={enabled => {
                    onWakeWordChange?.(enabled);
                    void save({ wakeWordEnabled: enabled }, 'Wake phrase preference saved.');
                  }} />

                <Choices<SpeechPreferences['speechProvider']> name="speech-provider" label="Voice output"
                  value={settings.speechProvider} options={[['sarvam','Sarvam natural voice'],['browser','Browser voice']]}
                  onChange={speechProvider => void save({speechProvider})} />
                {natural && <div className="pref-row voice-cloud">
                  <strong><AudioLines aria-hidden="true" size={18} /> Sarvam natural voice</strong>
                  <p className="pref-note">Cloud speech sends text to Sarvam, including memories and text read from images. Choose Browser voice to avoid sending text to Sarvam.</p>
                  <p className="voice-availability" role="status">{!synthesisSupported && (!speech?.configured || failed)
                    ? 'Speech playback is unavailable. You can still read responses on screen.'
                    : !speech?.configured
                    ? 'Using browser speech. Sarvam needs a server key and a trusted connection.'
                    : failed ? 'Using browser speech. Select Preview to retry Sarvam.' : 'Sarvam configured. Preview a voice before saving.'}</p>
                  <div className="voice-pickers">
                    <label>Speech language
                      <select className="field" value={sarvamLanguage} onChange={e => {
                        const lang = e.target.value as VoiceLanguage;
                        setDraftVoice({sarvamLanguage:lang, sarvamSpeaker:firstSpeaker(lang)});
                      }}>
                        <option value="en-IN">English (India)</option><option value="hi-IN">Hindi</option><option value="te-IN">Telugu</option>
                      </select>
                    </label>
                    <label>Speaker
                      <select className="field" value={sarvamSpeaker} onChange={e => setDraftVoice({sarvamLanguage,sarvamSpeaker:e.target.value})}>
                        {[...options].map(([id,label]) => <option key={id} value={id}>{label}</option>)}
                      </select>
                    </label>
                  </div>
                  <p className="pref-note">Language controls pronunciation. Questions and answers stay in English.</p>
                  <div className="voice-actions">
                    <button type="button" className="btn" disabled={!speech?.configured || saving} aria-label="Preview Sarvam voice" onClick={() => {
                      setFailed(false);
                      previewSpeech({...settings,sarvamLanguage,sarvamSpeaker}, () => onSpeakText(
                        sarvamLanguage === 'te-IN' ? 'నమస్కారం. మీకు ఎలా సహాయం చేయగలను?' :
                        sarvamLanguage === 'hi-IN' ? 'नमस्ते। मैं आपकी कैसे मदद कर सकती हूँ?' : BRAND.returning, {force:true}));
                    }}><Volume2 size={18} aria-hidden="true" /> Preview</button>
                    <button type="button" className="btn btn-primary" disabled={!draftVoice || saving}
                      onClick={() => { if (draftVoice) void save(draftVoice).then(() => setDraftVoice(null)); }}>Use this voice</button>
                  </div>
                  <VoiceSlider id="natural-rate" label="Natural speaking speed" rate min={0.6} max={1.8}
                    value={settings.sarvamRate} onCommit={sarvamRate => void save({sarvamRate})}/>
                </div>}
                <div className="pref-row">
                  <label htmlFor="voice-select"><strong>{natural ? 'Browser fallback voice' : 'Browser voice'}</strong></label>
                  <div className="pref-inline">
                    <select id="voice-select" className="field" value={browserDraft ?? settings.voiceName}
                      onChange={e => setBrowserDraft(e.target.value)} disabled={!synthesisSupported}>
                      <option value="">System default voice</option>
                      {settings.voiceName && !voices.some(voice => voice.name === settings.voiceName) &&
                        <option value={settings.voiceName}>{settings.voiceName} (unavailable)</option>}
                      {voices.map(voice => (
                        <option key={voice.voiceURI + voice.lang} value={voice.name}>{voice.name} ({voice.lang})</option>
                      ))}
                    </select>
                    <button type="button" className="btn" disabled={!synthesisSupported || saving}
                      onClick={() => previewSpeech({...settings, speechProvider:'browser'}, () =>
                        onSpeakText(BRAND.returning, { force: true, voiceName: browserDraft ?? settings.voiceName }))}>
                      <Volume2 size={19} aria-hidden="true" /> Test voice
                    </button>
                  </div>
                  {browserDraft !== null && <button className="btn" type="button" disabled={saving}
                    onClick={() => void save({voiceName:browserDraft}).then(() => setBrowserDraft(null))}>Use browser selection</button>}
                </div>

                <div className="pref-row">
                  <VoiceSlider id="speech-volume" label="Volume" min={0} max={1}
                    value={settings.speechVolume} onCommit={speechVolume => void save({speechVolume})} />
                </div>
                <div className="pref-row pref-sliders">
                  <VoiceSlider id="speech-rate-range" label="Browser speaking speed" rate min={0.6} max={1.8}
                    value={settings.speechRate} onCommit={next => void save({ speechRate: next })} />
                  <VoiceSlider id="speech-pitch-range" label="Browser pitch" min={0.7} max={1.4}
                    value={settings.speechPitch} onCommit={next => void save({ speechPitch: next })} />
                </div>
                <Choices<AppSettings['responseLength']> name="response-length" label="Response length"
                  value={settings.responseLength} options={[[ 'concise', 'Concise' ], [ 'detailed', 'Detailed' ]]}
                  onChange={next => void save({ responseLength: next })} />
                <div className="pref-row">
                  <strong>Browser support</strong>
                  <p className="pref-note">Speech recognition is {recognitionSupported ? 'available' : 'unavailable'}.
                    {' '}Browser speech synthesis is {synthesisSupported ? 'available' : 'unavailable'}.
                    {' '}Your browser may process speech online.</p>
                </div>
              </>}

              {id === 'accessibility' && <>
                <Choices<AppSettings['largeTextScale']> name="text-size" label="Text size"
                  value={settings.largeTextScale} options={[[ 'standard', 'Standard' ], [ 'large', 'Large' ], [ 'xlarge', 'Extra large' ]]}
                  onChange={next => void save({ largeTextScale: next })} />
                <SwitchRow id="high-contrast" label="High contrast"
                  hint="Strengthen text, borders and keyboard focus outlines."
                  checked={settings.highContrastBoost} onChange={enabled => void save({ highContrastBoost: enabled })} />
                <SwitchRow id="reduced-motion" label="Reduced motion"
                  hint="Keep the sphere and stars still and minimize transitions."
                  checked={settings.reducedMotion} onChange={enabled => void save({ reducedMotion: enabled })} />
                <SwitchRow id="screen-reader" label="Screen reader mode"
                  hint="Reduce automatic speech so your screen reader can announce updates."
                  checked={settings.screenReaderMode} onChange={enabled => void save({ screenReaderMode: enabled })} />
                <details className="pref-row pref-details">
                  <summary>Keyboard shortcuts</summary>
                  <dl className="pref-list">
                    {shortcuts.map(([key, action]) => (
                      <div key={key}><dt><kbd>{key}</kbd></dt><dd>{action}</dd></div>
                    ))}
                  </dl>
                </details>
              </>}

              {id === 'camera' && <>
                <Choices<AppSettings['liveAnnouncementMode']> name="live-announce" label="Spoken updates"
                  hint="Choose which changes to hear while live scene understanding is on. You can still ask questions with updates off."
                  value={settings.liveAnnouncementMode}
                  options={[[ 'important', 'Important changes' ], [ 'changes', 'All changes' ], [ 'off', 'Off' ]]}
                  onChange={next => void save({ liveAnnouncementMode: next })} />
                <Choices<number> name="live-interval" label="Time between checks"
                  hint="The camera checks for visual changes before sending a new frame for analysis. Longer intervals reduce battery and data use."
                  value={settings.liveSampleIntervalSec}
                  options={[...new Set([4, 7, 12, settings.liveSampleIntervalSec])].sort((a, b) => a - b)
                    .map(seconds => [seconds, seconds + ' seconds'] as const)}
                  onChange={next => void save({ liveSampleIntervalSec: next })} />
              </>}

              {id === 'services' && <>
                <div className="pref-row">
                  <p className="pref-note">The server manages these connections. API keys stay on the server.</p>
                  <dl className="pref-list">
                    <div><dt>Vision & chat</dt><dd>{visionConfigured ? 'AICredits configured' : 'Set AICREDITS_API_KEY on the server'}</dd></div>
                    <div><dt>Sarvam speech</dt><dd>{!speech ? 'Status unavailable' : speech.configured ? 'Configured' : 'Unavailable on this connection'}</dd></div>
                    <div><dt>Memory storage</dt><dd>{!memoryStatus ? 'Status unavailable' :
                      memoryStatus.mode === 'hindsight' ? 'Hindsight' : 'Local SQLite demo'}</dd></div>
                    <div><dt>Hindsight API key</dt><dd>{!memoryStatus ? 'Status unavailable' :
                      memoryStatus.apiKeyConfigured ? 'Configured' : 'HINDSIGHT_API_KEY is missing'}</dd></div>
                    <div><dt>Hindsight server</dt><dd>{!memoryStatus ? 'Status unavailable' :
                      memoryStatus.baseUrlConfigured ? 'Configured' : 'Check HINDSIGHT_BASE_URL'}</dd></div>
                  </dl>
                </div>

                <form className="pref-row" onSubmit={event => {
                  event.preventDefault();
                  if (!saving && bankId.trim()) void save({ hindsightBankId: bankId.trim() }, 'Memory bank ID saved.');
                }}>
                  <label htmlFor="hindsight-bank-id"><strong>Hindsight memory bank ID</strong></label>
                  <p className="pref-note" id="bank-hint">Use letters, numbers, hyphens or underscores. A server setting can override this ID.</p>
                  <div className="pref-inline">
                    <input className="field" id="hindsight-bank-id" type="text" value={bankId} placeholder="Default memory bank"
                      required maxLength={80} pattern="[a-zA-Z0-9_\-]+" aria-describedby="bank-hint"
                      spellCheck="false" onChange={e => setBankDraft(e.target.value)} />
                    <button className="btn btn-primary" type="submit" disabled={saving || !bankId.trim()}>Save bank ID</button>
                  </div>
                </form>
                {memoryStatus && (
                  <details className="pref-row pref-details">
                    <summary>Hindsight endpoints</summary>
                    <div className="pref-endpoints">
                      <code>POST {memoryStatus.endpoints.retain.replace('/' + memoryStatus.bankId + '/', '/{bank_id}/')}</code>
                      <code>POST {memoryStatus.endpoints.recall.replace('/' + memoryStatus.bankId + '/', '/{bank_id}/')}</code>
                      <code>DELETE {memoryStatus.endpoints.deleteMemory.replace('/' + memoryStatus.bankId + '/', '/{bank_id}/')}</code>
                    </div>
                  </details>
                )}
              </>}
            </>}
          </section>
        ))}
      </div>
    </div>
  );
}
