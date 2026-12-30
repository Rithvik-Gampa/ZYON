import { prepareVisionPhoto } from './visionPhoto';
import type {
  AppSettings,
  ComparisonAnalysis,
  ConversationEntry,
  HealthResponse,
  HindsightStatus,
  LiveFrameAnalysis,
  MemoryCategory,
  MemoryRecord,
  MemorySource,
  RecallResultItem,
  StructuredSceneAnalysis,
  SuggestedMemory,
} from '../types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== 'object') {
    if (response.status === 413) throw new Error('The image is too large. Choose a smaller image and try again.');
    throw new Error('Zyon could not reach its API. Check that the server is running and try again.');
  }
  if (!response.ok) {
    const errMsg =
      payload && typeof payload === 'object' && 'error' in payload && typeof payload.error === 'string'
        ? payload.error
        : `Request failed with status ${response.status}`;
    throw new Error(errMsg);
  }
  return payload as T;
}

export function fetchHealth(): Promise<HealthResponse> {
  return requestJson<HealthResponse>('/api/health');
}

export async function analyzeImage(input: {
  imageBase64: string;
  mimeType?: string;
  focusPrompt?: string;
  spokenOnly?: boolean;
  saveToConversation?: boolean;
}, responseLength?: AppSettings['responseLength']): Promise<{
  analysis: StructuredSceneAnalysis;
  sourceType: 'vision';
  disclaimer: string;
  analyzedAt: string;
}> {
  const imageBase64 = input.focusPrompt || responseLength === 'detailed' ? input.imageBase64
    : await prepareVisionPhoto(input.imageBase64);
  return requestJson('/api/vision/analyze', {
    method: 'POST',
    body: JSON.stringify({ ...input, imageBase64 }),
  });
}

export function analyzeLiveFrame(input: {
  imageBase64: string;
  mimeType?: string;
  previousSummary?: string;
  previousObjects?: string[];
  previousPersonPresent?: boolean;
  previousVisibleText?: string[];
}): Promise<{
  frame: LiveFrameAnalysis;
  analyzedAt: string;
}> {
  return requestJson('/api/vision/live-frame', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function askAssistant(input: {
  question: string;
  imageBase64?: string;
  mimeType?: string;
  includeMemory?: boolean;
  liveSceneContextText?: string;
  conversationHistory?: Array<{ role: 'user' | 'assistant'; content: string }>;
}, responseLength?: AppSettings['responseLength']): Promise<{
  answer: string;
  sourceType: 'vision' | 'memory' | 'combined' | 'system';
  memoryMode: 'hindsight' | 'demo';
  providerLabel: string;
  recalledMemories: Array<{
    id: string;
    description: string;
    createdAt: string;
    source: MemorySource;
    provider: 'hindsight' | 'sqlite_demo';
    score: number;
  }>;
  suggestedMemory: SuggestedMemory | null;
  timestamp: string;
}> {
  const imageBase64 = !input.imageBase64 || responseLength === 'detailed' ? input.imageBase64
    : await prepareVisionPhoto(input.imageBase64, input.question);
  return requestJson('/api/vision/ask', {
    method: 'POST',
    body: JSON.stringify({ ...input, imageBase64 }),
  });
}

export function retainObservation(input: {
  description: string;
  category: MemoryCategory;
  source: MemorySource;
  objectLabel?: string;
  locationHint?: string;
  imageNote?: string;
  userConsent: boolean;
}): Promise<{
  memory: MemoryRecord;
  mode: 'hindsight' | 'demo';
  providerLabel: string;
  notice: string;
}> {
  return requestJson('/api/memory/retain', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function recallObservations(query: string, limit = 5): Promise<{
  query: string;
  answer: string;
  results: RecallResultItem[];
  mode: 'hindsight' | 'demo';
  providerLabel: string;
  notice: string;
}> {
  return requestJson('/api/memory/recall', {
    method: 'POST',
    body: JSON.stringify({ query, limit }),
  });
}

export async function compareObservation(input: {
  memoryId?: string;
  previousObservation?: string;
  previousTimestamp?: string;
  currentImageBase64: string;
  mimeType?: string;
  focusObject?: string;
}, responseLength?: AppSettings['responseLength']): Promise<{
  comparison: ComparisonAnalysis;
  previousObservation: string;
  previousTimestamp: string | null;
  referencedMemory: MemoryRecord | null;
  comparedAt: string;
}> {
  const currentImageBase64 = responseLength === 'detailed' ? input.currentImageBase64
    : await prepareVisionPhoto(input.currentImageBase64, input.focusObject);
  return requestJson('/api/memory/compare', {
    method: 'POST',
    body: JSON.stringify({ ...input, currentImageBase64 }),
  });
}

export function fetchMemoryHistory(filters?: {
  search?: string;
  category?: string;
  source?: string;
}): Promise<{
  memories: MemoryRecord[];
  total: number;
  memoryStatus: HindsightStatus;
}> {
  const params = new URLSearchParams();
  if (filters?.search?.trim()) params.set('search', filters.search.trim());
  if (filters?.category && filters.category !== 'all') params.set('category', filters.category);
  if (filters?.source && filters.source !== 'all') params.set('source', filters.source);
  const qs = params.toString();
  return requestJson(`/api/memory/history${qs ? `?${qs}` : ''}`);
}

export function updateObservation(
  memoryId: string,
  patch: {
    description?: string;
    category?: MemoryCategory;
    source?: MemorySource;
    objectLabel?: string | null;
    locationHint?: string | null;
  },
): Promise<{ memory: MemoryRecord }> {
  return requestJson(`/api/memory/${encodeURIComponent(memoryId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteObservation(memoryId: string): Promise<{
  deleted: boolean;
  remoteDeleted: boolean;
  mode: 'hindsight' | 'demo';
  message: string;
}> {
  return requestJson(`/api/memory/${encodeURIComponent(memoryId)}`, {
    method: 'DELETE',
  });
}

export function fetchConversation(): Promise<{ entries: ConversationEntry[] }> {
  return requestJson('/api/conversation');
}

export function clearConversation(): Promise<{ cleared: boolean }> {
  return requestJson('/api/conversation', { method: 'DELETE' });
}

export function fetchSettings(): Promise<{
  settings: AppSettings;
  memoryStatus: HindsightStatus;
  visionConfigured: boolean;
}> {
  return requestJson('/api/settings');
}

export function updateSettings(patch: Partial<AppSettings>): Promise<{
  settings: AppSettings;
  memoryStatus: HindsightStatus;
}> {
  return requestJson('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function urlToDataUrl(url: string): Promise<{ dataUrl: string; mimeType: string }> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error('Could not load sample image.');
  }
  const blob = await response.blob();
  const mimeType = blob.type || 'image/jpeg';
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve({ dataUrl: reader.result, mimeType });
      } else {
        reject(new Error('Failed to encode sample image.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read sample image.'));
    reader.readAsDataURL(blob);
  });
}
