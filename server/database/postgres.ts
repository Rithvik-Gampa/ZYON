import 'dotenv/config';
import crypto from 'node:crypto';
import { Pool, type QueryResultRow } from 'pg';
import {
  speechDefaults,
  languages,
  firstSpeaker,
  validSpeaker,
} from '../../shared/voice.ts';
import { voiceDefaults } from '../services/sarvamTTSService.ts';
import { DEFAULT_BANK_ID } from '../../shared/storage.ts';
import type {
  AppSettings,
  ConversationEntry,
  MemoryCategory,
  MemoryProvider,
  MemoryRecord,
  MemorySource,
} from '../models/schemas.ts';

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error('DATABASE_URL is not configured.');
}

const pool = new Pool({
  connectionString,
  ssl: { rejectUnauthorized: false },
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

let initialization: Promise<void> | null = null;

export async function getDb(): Promise<Pool> {
  if (!initialization) {
    initialization = (async () => {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS memories (
          id TEXT PRIMARY KEY,
          description TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'belongings',
          source TEXT NOT NULL DEFAULT 'user_confirmed',
          provider TEXT NOT NULL DEFAULT 'sqlite_demo',
          hindsight_memory_id TEXT,
          hindsight_bank_id TEXT,
          object_label TEXT,
          location_hint TEXT,
          image_note TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          source_type TEXT NOT NULL DEFAULT 'system',
          memory_refs_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
    })().catch((error) => {
      initialization = null;
      throw error;
    });
  }

  await initialization;
  return pool;
}

function mapMemoryRow(row: QueryResultRow): MemoryRecord {
  return {
    id: String(row.id),
    description: String(row.description),
    category: String(row.category) as MemoryCategory,
    source: String(row.source) as MemorySource,
    provider: String(row.provider) as MemoryProvider,
    hindsightMemoryId: row.hindsight_memory_id
      ? String(row.hindsight_memory_id)
      : null,
    objectLabel: row.object_label ? String(row.object_label) : null,
    locationHint: row.location_hint ? String(row.location_hint) : null,
    imageNote: row.image_note ? String(row.image_note) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function createMemoryRow(input: {
  id?: string;
  description: string;
  category: MemoryCategory;
  source: MemorySource;
  provider: MemoryProvider;
  hindsightMemoryId?: string | null;
  hindsightBankId?: string | null;
  objectLabel?: string | null;
  locationHint?: string | null;
  imageNote?: string | null;
}): Promise<MemoryRecord> {
  const db = await getDb();
  const id = input.id ?? `mem_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  await db.query(
    `INSERT INTO memories (
      id, description, category, source, provider,
      hindsight_memory_id, hindsight_bank_id,
      object_label, location_hint, image_note,
      created_at, updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      id,
      input.description,
      input.category,
      input.source,
      input.provider,
      input.hindsightMemoryId ?? null,
      input.hindsightBankId ?? null,
      input.objectLabel ?? null,
      input.locationHint ?? null,
      input.imageNote ?? null,
      now,
      now,
    ],
  );

  return {
    id,
    description: input.description,
    category: input.category,
    source: input.source,
    provider: input.provider,
    hindsightMemoryId: input.hindsightMemoryId ?? null,
    objectLabel: input.objectLabel ?? null,
    locationHint: input.locationHint ?? null,
    imageNote: input.imageNote ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

export async function listMemories(options?: {
  search?: string;
  category?: string;
  source?: string;
}): Promise<MemoryRecord[]> {
  const db = await getDb();
  const clauses: string[] = [];
  const params: string[] = [];

  if (options?.search?.trim()) {
    params.push(`%${options.search.trim().toLowerCase()}%`);
    const p = `$${params.length}`;
    clauses.push(
      `(LOWER(description) LIKE ${p}
      OR LOWER(COALESCE(object_label, '')) LIKE ${p}
      OR LOWER(COALESCE(location_hint, '')) LIKE ${p}
      OR LOWER(category) LIKE ${p})`,
    );
  }

  if (options?.category && options.category !== 'all') {
    params.push(options.category);
    clauses.push(`category = $${params.length}`);
  }

  if (options?.source && options.source !== 'all') {
    params.push(options.source);
    clauses.push(`source = $${params.length}`);
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const result = await db.query(
    `SELECT * FROM memories ${where} ORDER BY created_at DESC`,
    params,
  );

  return result.rows.map(mapMemoryRow);
}

export async function getMemoryById(
  id: string,
): Promise<MemoryRecord | null> {
  const db = await getDb();
  const result = await db.query(
    'SELECT * FROM memories WHERE id = $1 LIMIT 1',
    [id],
  );
  return result.rows[0] ? mapMemoryRow(result.rows[0]) : null;
}

export async function updateMemoryRow(
  id: string,
  patch: {
    description?: string;
    category?: MemoryCategory;
    source?: MemorySource;
    objectLabel?: string | null;
    locationHint?: string | null;
  },
): Promise<MemoryRecord | null> {
  const db = await getDb();
  const existing = await getMemoryById(id);
  if (!existing) return null;

  const now = new Date().toISOString();

  await db.query(
    `UPDATE memories SET
      description = $1,
      category = $2,
      source = $3,
      object_label = $4,
      location_hint = $5,
      updated_at = $6
    WHERE id = $7`,
    [
      patch.description ?? existing.description,
      patch.category ?? existing.category,
      patch.source ?? existing.source,
      patch.objectLabel !== undefined
        ? patch.objectLabel
        : existing.objectLabel,
      patch.locationHint !== undefined
        ? patch.locationHint
        : existing.locationHint,
      now,
      id,
    ],
  );

  return getMemoryById(id);
}

export async function getMemoryDeletionTarget(id: string) {
  const db = await getDb();
  const result = await db.query(
    `SELECT provider,
      hindsight_memory_id AS "documentId",
      hindsight_bank_id AS "bankId"
     FROM memories WHERE id = $1`,
    [id],
  );

  return result.rows[0] as
    | {
        provider: MemoryProvider;
        documentId: string | null;
        bankId: string | null;
      }
    | undefined;
}

export async function bindMemoryBank(
  id: string,
  bankId: string,
): Promise<void> {
  const db = await getDb();
  await db.query(
    `UPDATE memories
     SET hindsight_bank_id = $1
     WHERE id = $2 AND hindsight_bank_id IS NULL`,
    [bankId, id],
  );
}

export async function deleteMemoryRow(id: string): Promise<boolean> {
  const db = await getDb();
  const result = await db.query(
    'DELETE FROM memories WHERE id = $1',
    [id],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function addConversationEntry(input: {
  role: 'user' | 'assistant';
  content: string;
  sourceType: 'vision' | 'memory' | 'combined' | 'system';
  memoryRefs?: ConversationEntry['memoryRefs'];
}): Promise<ConversationEntry> {
  const db = await getDb();
  const id = `msg_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const memoryRefs = input.memoryRefs ?? [];

  await db.query(
    `INSERT INTO conversations
      (id, role, content, source_type, memory_refs_json, created_at)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [
      id,
      input.role,
      input.content,
      input.sourceType,
      JSON.stringify(memoryRefs),
      now,
    ],
  );

  return {
    id,
    role: input.role,
    content: input.content,
    sourceType: input.sourceType,
    memoryRefs,
    createdAt: now,
  };
}

export async function listConversationEntries(
  limit = 50,
): Promise<ConversationEntry[]> {
  const db = await getDb();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));

  const result = await db.query(
    `SELECT * FROM (
       SELECT * FROM conversations
       ORDER BY created_at DESC
       LIMIT $1
     ) recent ORDER BY created_at ASC`,
    [safeLimit],
  );

  return result.rows.map((row) => {
    let memoryRefs: ConversationEntry['memoryRefs'] = [];

    try {
      const parsed = JSON.parse(String(row.memory_refs_json || '[]'));
      if (Array.isArray(parsed)) memoryRefs = parsed;
    } catch {
      memoryRefs = [];
    }

    return {
      id: String(row.id),
      role: String(row.role) as 'user' | 'assistant',
      content: String(row.content),
      sourceType: String(row.source_type) as ConversationEntry['sourceType'],
      memoryRefs,
      createdAt: String(row.created_at),
    };
  });
}

export async function clearConversationEntries(): Promise<void> {
  const db = await getDb();
  await db.query('DELETE FROM conversations');
}

const DEFAULT_SETTINGS: AppSettings = {
  ...speechDefaults,
  autoSpeak: true,
  voiceAssistantEnabled: true,
  speechRate: 0.95,
  speechPitch: 1,
  voiceName: '',
  responseLength: 'concise',
  largeTextScale: 'large',
  highContrastBoost: false,
  reducedMotion: false,
  screenReaderMode: false,
  onboardingCompleted: false,
  consentAlwaysAsk: true,
  wakeWordEnabled: false,
  liveAnnouncementMode: 'important',
  liveSampleIntervalSec: 7,
  hindsightBankId:
    process.env.HINDSIGHT_BANK_ID?.trim() || DEFAULT_BANK_ID,
};

export async function getStoredSettings(): Promise<AppSettings> {
  const db = await getDb();
  const result = await db.query(
    'SELECT key, value FROM app_settings',
  );

  const map = new Map<string, string>(
    result.rows.map((row) => [String(row.key), String(row.value)]),
  );

  const parseBool = (key: string, fallback: boolean) => {
    const value = map.get(key);
    if (value === 'true') return true;
    if (value === 'false') return false;
    return fallback;
  };

  const parseNum = (
    key: string,
    fallback: number,
    min: number,
    max: number,
  ) => {
    const raw = map.get(key);
    if (raw === undefined) return fallback;
    const num = Number(raw);
    return Number.isNaN(num)
      ? fallback
      : Math.min(max, Math.max(min, num));
  };

  const scale = map.get('largeTextScale');
  const responseLength = map.get('responseLength');
  const announcement = map.get('liveAnnouncementMode');

  const defaults = voiceDefaults();
  const lang =
    languages.find((item) => item === map.get('sarvamLanguage')) ??
    defaults.sarvamLanguage;
  const speaker = map.get('sarvamSpeaker') ?? defaults.sarvamSpeaker;

  return {
    speechProvider:
      map.get('speechProvider') === 'browser' ? 'browser' : 'sarvam',
    speechVolume: parseNum('speechVolume', 1, 0, 1),
    sarvamLanguage: lang,
    sarvamSpeaker: validSpeaker(lang, speaker, defaults)
      ? speaker
      : firstSpeaker(lang),
    sarvamRate: parseNum('sarvamRate', defaults.sarvamRate, 0.6, 1.8),
    autoSpeak: parseBool('autoSpeak', DEFAULT_SETTINGS.autoSpeak),
    voiceAssistantEnabled: parseBool(
      'voiceAssistantEnabled',
      DEFAULT_SETTINGS.voiceAssistantEnabled,
    ),
    speechRate: parseNum('speechRate', 0.95, 0.6, 1.8),
    speechPitch: parseNum('speechPitch', 1, 0.7, 1.4),
    voiceName: map.get('voiceName') ?? '',
    responseLength:
      responseLength === 'detailed' ? 'detailed' : 'concise',
    largeTextScale:
      scale === 'standard' || scale === 'xlarge' ? scale : 'large',
    highContrastBoost: parseBool('highContrastBoost', false),
    reducedMotion: parseBool('reducedMotion', false),
    screenReaderMode: parseBool('screenReaderMode', false),
    onboardingCompleted: parseBool('onboardingCompleted', false),
    consentAlwaysAsk: parseBool('consentAlwaysAsk', true),
    wakeWordEnabled: parseBool('wakeWordEnabled', false),
    liveAnnouncementMode:
      announcement === 'changes' || announcement === 'off'
        ? announcement
        : 'important',
    liveSampleIntervalSec: Math.round(
      parseNum('liveSampleIntervalSec', 7, 3, 30),
    ),
    hindsightBankId:
      map.get('hindsightBankId') || DEFAULT_SETTINGS.hindsightBankId,
  };
}

export async function saveStoredSettings(
  patch: Partial<AppSettings>,
): Promise<AppSettings> {
  const db = await getDb();
  const current = await getStoredSettings();
  const merged = { ...current, ...patch };

  for (const [key, value] of Object.entries(merged)) {
    await db.query(
      `INSERT INTO app_settings (key, value)
       VALUES ($1, $2)
       ON CONFLICT (key)
       DO UPDATE SET value = EXCLUDED.value`,
      [key, String(value)],
    );
  }

  return merged;
}

export async function closeDb(): Promise<void> {
  await pool.end();
}
