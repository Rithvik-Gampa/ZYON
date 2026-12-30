import type { SpeechPreferences } from '../shared/voice';
export type NavSection = 'dashboard' | 'assistant' | 'memory' | 'compare' | 'settings';

export type MemorySource = 'user_confirmed' | 'ai_observed';
export type MemoryCategory =
  | 'belongings'
  | 'room_layout'
  | 'signage'
  | 'people_context'
  | 'safety_note'
  | 'general';
export type MemoryProvider = 'hindsight' | 'sqlite_demo';

export interface MemoryRecord {
  id: string;
  description: string;
  category: MemoryCategory;
  source: MemorySource;
  provider: MemoryProvider;
  hindsightMemoryId: string | null;
  objectLabel: string | null;
  locationHint: string | null;
  imageNote: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HindsightStatus {
  configured: boolean;
  mode: 'hindsight' | 'demo';
  provider: MemoryProvider;
  providerLabel: string;
  baseUrlConfigured: boolean;
  apiKeyConfigured: boolean;
  bankId: string;
  endpoints: {
    retain: string;
    recall: string;
    deleteMemory: string;
  };
}

export interface HealthResponse {
  speech: { configured: boolean; defaults: SpeechPreferences };
  status: string;
  service: string;
  timestamp: string;
  vision: {
    configured: boolean;
    provider: string;
    model: string;
  };
  memory: HindsightStatus & {
    savedCount: number;
  };
  storage: {
    engine: string;
    status: string;
  };
}

export interface SuggestedObservation {
  description: string;
  category: Exclude<MemoryCategory, 'people_context'>;
  objectLabel: string;
  locationHint: string;
}

export interface StructuredSceneAnalysis {
  summary: string;
  objects: string[];
  furniture: string[];
  visibleText: string[];
  spatialRelationships: string[];
  uncertaintyNotes: string;
  suggestedObservations: SuggestedObservation[];
}

export interface LiveFrameObject {
  label: string;
  position: string;
  category: 'object' | 'furniture' | 'person' | 'text' | 'belonging';
}

export interface LiveFrameAnalysis {
  summary: string;
  objects: LiveFrameObject[];
  personPresent: boolean;
  visibleText: string[];
  spatialNotes: string[];
  hasMeaningfulChange: boolean;
  changeAnnouncement: string;
  changeSeverity: 'none' | 'minor' | 'important';
  uncertaintyNotes: string;
}

export interface LiveSceneSnapshot {
  frame: LiveFrameAnalysis;
  analyzedAt: string;
}

export interface SuggestedMemory {
  description: string;
  category: MemoryCategory;
  source: MemorySource;
  objectLabel: string | null;
  locationHint: string | null;
  reason: string;
}

export interface ConversationEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sourceType: 'vision' | 'memory' | 'combined' | 'system';
  memoryRefs: Array<{
    id: string;
    description: string;
    createdAt: string;
    source: MemorySource;
    provider: MemoryProvider;
  }>;
  createdAt: string;
}

export interface RecallResultItem {
  memory: MemoryRecord;
  score: number;
  matchedFrom: MemoryProvider;
  rawContent?: string;
}

export interface ComparisonAnalysis {
  summary: string;
  currentObservation: string;
  differences: string[];
  similarities: string[];
  identityCaution: string;
  uncertaintyNotes: string;
  changeStatus: 'possible_change' | 'consistent' | 'not_visible' | 'uncertain';
}

export interface AppSettings extends SpeechPreferences {
  autoSpeak: boolean;
  voiceAssistantEnabled: boolean;
  speechRate: number;
  speechPitch: number;
  voiceName: string;
  responseLength: 'concise' | 'detailed';
  largeTextScale: 'standard' | 'large' | 'xlarge';
  highContrastBoost: boolean;
  reducedMotion: boolean;
  screenReaderMode: boolean;
  onboardingCompleted: boolean;
  consentAlwaysAsk: boolean;
  wakeWordEnabled: boolean;
  liveAnnouncementMode: 'important' | 'changes' | 'off';
  liveSampleIntervalSec: number;
  hindsightBankId: string;
}

export interface AssistantVoiceSignal {
  nonce: number;
  action:
    | 'load_sample'
    | 'start_camera'
    | 'stop_camera'
    | 'start_live_understanding'
    | 'stop_live_understanding'
    | 'capture_image'
    | 'describe_surroundings'
    | 'read_text'
    | 'remember_observation'
    | 'ask_question'
    | 'open_save_dialog';
  text?: string;
}

export interface GuideStep {
  id: string;
  title: string;
  section: NavSection;
  summary: string;
  voiceHint: string;
  keyboardHint: string;
}

export type SpeechStatus = 'idle' | 'speaking' | 'paused';

export const SAMPLE_CLASSROOM_BEFORE_URL = '/src/assets/images/sample_classroom_before_1798291110819.jpg';
export const SAMPLE_CLASSROOM_AFTER_URL = '/src/assets/images/sample_classroom_after_1798291110827.jpg';

export function formatDisplayTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function formatCategoryLabel(category: MemoryCategory): string {
  switch (category) {
    case 'belongings':
      return 'Belongings';
    case 'room_layout':
      return 'Room layout';
    case 'signage':
      return 'Signage';
    case 'people_context':
      return 'People context';
    case 'safety_note':
      return 'Safety note';
    default:
      return 'General';
  }
}

export function formatSourceLabel(source: MemorySource): string {
  return source === 'user_confirmed' ? 'User-confirmed' : 'AI-observed';
}
