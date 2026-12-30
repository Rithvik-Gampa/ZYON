import { languages, type SpeechPreferences } from '../../shared/voice.ts';
import { z } from 'zod';

export const MemorySourceSchema = z.enum(['user_confirmed', 'ai_observed']);
export type MemorySource = z.infer<typeof MemorySourceSchema>;

export const MemoryCategorySchema = z.enum([
  'belongings',
  'room_layout',
  'signage',
  'people_context',
  'safety_note',
  'general',
]);
export type MemoryCategory = z.infer<typeof MemoryCategorySchema>;

export const MemoryProviderSchema = z.enum(['hindsight', 'sqlite_demo']);
export type MemoryProvider = z.infer<typeof MemoryProviderSchema>;

const ImageDataUrlSchema = z
  .string()
  .min(10, 'Image data is required')
  .max(12_000_000, 'Image payload is too large (max ~9MB decoded)')
  .refine(
    (val) => /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/.test(val) || /^[A-Za-z0-9+/=\s]{40,}$/.test(val),
    'Image must be a valid base64 image payload or data URL',
  );

export const VisionAnalyzeRequestSchema = z.object({
  imageBase64: ImageDataUrlSchema,
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']).optional().default('image/jpeg'),
  focusPrompt: z.string().max(600).optional(),
  spokenOnly: z.boolean().optional().default(false),
  saveToConversation: z.boolean().optional().default(true),
});

export const VisionAskRequestSchema = z.object({
  question: z.string().trim().min(1, 'Please enter a question').max(1000),
  imageBase64: ImageDataUrlSchema.optional(),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']).optional().default('image/jpeg'),
  includeMemory: z.boolean().optional().default(true),
  conversationHistory: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(2000),
      }),
    )
    .max(20)
    .optional()
    .default([]),
  liveSceneContextText: z.string().max(2500).optional(),
});

export const VisionLiveFrameRequestSchema = z.object({
  imageBase64: ImageDataUrlSchema,
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']).optional().default('image/jpeg'),
  previousSummary: z.string().max(1000).optional(),
  previousObjects: z.array(z.string().max(120)).max(24).optional().default([]),
  previousPersonPresent: z.boolean().optional(),
  previousVisibleText: z.array(z.string().max(200)).max(15).optional().default([]),
});

export const MemoryRetainRequestSchema = z.object({
  description: z.string().trim().min(3, 'Observation description must be at least 3 characters').max(1500),
  category: MemoryCategorySchema.optional().default('belongings'),
  source: MemorySourceSchema.optional().default('user_confirmed'),
  objectLabel: z.string().trim().max(120).optional(),
  locationHint: z.string().trim().max(200).optional(),
  imageNote: z.string().trim().max(400).optional(),
  userConsent: z.boolean().refine((v) => v === true, {
    message: 'Explicit user consent is required before saving an observation.',
  }),
});

export const MemoryUpdateRequestSchema = z.object({
  description: z.string().trim().min(3, 'Observation description must be at least 3 characters').max(1500).optional(),
  category: MemoryCategorySchema.optional(),
  source: MemorySourceSchema.optional(),
  objectLabel: z.string().trim().max(120).nullable().optional(),
  locationHint: z.string().trim().max(200).nullable().optional(),
});

export const MemoryRecallRequestSchema = z.object({
  query: z.string().trim().min(1, 'Please enter a search question').max(1000),
  limit: z.number().int().min(1).max(20).optional().default(5),
});

export const MemoryCompareRequestSchema = z.object({
  memoryId: z.string().trim().min(1).max(128).optional(),
  previousObservation: z.string().trim().min(3).max(1500).optional(),
  previousTimestamp: z.string().max(100).optional(),
  currentImageBase64: ImageDataUrlSchema,
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']).optional().default('image/jpeg'),
  focusObject: z.string().trim().max(200).optional(),
});

export const SettingsUpdateRequestSchema = z.object({
  autoSpeak: z.boolean().optional(),
  voiceAssistantEnabled: z.boolean().optional(),
  speechProvider: z.enum(['browser', 'sarvam']).optional(),
  speechVolume: z.number().min(0).max(1).optional(),
  sarvamLanguage: z.enum(languages).optional(),
  sarvamSpeaker: z.string().regex(/^[a-z0-9_]{1,64}$/).optional(),
  sarvamRate: z.number().min(0.6).max(1.8).optional(),
  speechRate: z.number().min(0.6).max(1.8).optional(),
  speechPitch: z.number().min(0.7).max(1.4).optional(),
  voiceName: z.string().max(180).optional(),
  responseLength: z.enum(['concise', 'detailed']).optional(),
  largeTextScale: z.enum(['standard', 'large', 'xlarge']).optional(),
  highContrastBoost: z.boolean().optional(),
  reducedMotion: z.boolean().optional(),
  screenReaderMode: z.boolean().optional(),
  onboardingCompleted: z.boolean().optional(),
  consentAlwaysAsk: z.boolean().optional(),
  wakeWordEnabled: z.boolean().optional(),
  liveAnnouncementMode: z.enum(['important', 'changes', 'off']).optional(),
  liveSampleIntervalSec: z.number().int().min(3).max(30).optional(),
  hindsightBankId: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9_-]+$/, 'Bank ID may only contain letters, numbers, hyphens, and underscores')
    .optional(),
});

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

export interface ConversationEntry {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sourceType: 'vision' | 'memory' | 'combined' | 'system';
  memoryRefs: Array<{ id: string; description: string; createdAt: string; source: MemorySource; provider: MemoryProvider }>;
  createdAt: string;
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

export interface SuggestedMemory {
  description: string;
  category: MemoryCategory;
  source: MemorySource;
  objectLabel: string | null;
  locationHint: string | null;
  reason: string;
}

export function extractRawBase64(
  input: string,
  fallbackMime: string = 'image/jpeg',
): { data: string; mimeType: string } {
  const trimmed = input.trim();
  const dataUrlMatch = /^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,(.+)$/s.exec(trimmed);
  if (dataUrlMatch) {
    const rawMime = dataUrlMatch[1] === 'image/jpg' ? 'image/jpeg' : dataUrlMatch[1];
    return {
      mimeType: rawMime,
      data: dataUrlMatch[2].replace(/\s+/g, ''),
    };
  }
  return {
    mimeType: fallbackMime,
    data: trimmed.replace(/\s+/g, ''),
  };
}
