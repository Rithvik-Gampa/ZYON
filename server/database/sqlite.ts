import { speechDefaults, languages, firstSpeaker, validSpeaker } from '../../shared/voice.ts';
import { voiceDefaults } from '../services/sarvamTTSService.ts';
import { DEFAULT_BANK_ID } from '../../shared/storage.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  AppSettings,
  ConversationEntry,
  MemoryCategory,
  MemoryProvider,
  MemoryRecord,
  MemorySource,
} from '../models/schemas.ts';

const DATA_DIR = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'contextsight.db');

let dbInstance: DatabaseSync | null = null;

function mapMemoryRow(row: Record<string, unknown>): MemoryRecord {
  return {
    id: String(row.id),
    description: String(row.description),
    category: String(row.category) as MemoryCategory,
    source: String(row.source) as MemorySource,
    provider: String(row.provider) as MemoryProvider,
    hindsightMemoryId: row.hindsight_memory_id ? String(row.hindsight_memory_id) : null,
    objectLabel: row.object_label ? String(row.object_label) : null,
    locationHint: row.location_hint ? String(row.location_hint) : null,
    imageNote: row.image_note ? String(row.image_note) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function getDb(): DatabaseSync {
  if (dbInstance) {
    return dbInstance;
  }

  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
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

  // Existing installations already store the Hindsight document ID. Keep the
  // bank alongside it so a settings change cannot redirect later deletions.
  if (!db.prepare("SELECT 1 FROM pragma_table_info('memories') WHERE name = 'hindsight_bank_id'").get()) {
    db.exec('ALTER TABLE memories ADD COLUMN hindsight_bank_id TEXT');
  }

  dbInstance = db;
  return db;
}

export function createMemoryRow(input: {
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
}): MemoryRecord {
  const db = getDb();
  const id = input.id ?? `mem_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  const stmt = db.prepare(`
    INSERT INTO memories (
      id, description, category, source, provider, hindsight_memory_id, hindsight_bank_id,
      object_label, location_hint, image_note, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  stmt.run(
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

export function listMemories(options?: {
  search?: string;
  category?: string;
  source?: string;
}): MemoryRecord[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: string[] = [];

  if (options?.search && options.search.trim().length > 0) {
    const pattern = `%${options.search.trim().toLowerCase()}%`;
    clauses.push(
      '(LOWER(description) LIKE ? OR LOWER(COALESCE(object_label, \'\')) LIKE ? OR LOWER(COALESCE(location_hint, \'\')) LIKE ? OR LOWER(category) LIKE ?)',
    );
    params.push(pattern, pattern, pattern, pattern);
  }

  if (options?.category && options.category !== 'all') {
    clauses.push('category = ?');
    params.push(options.category);
  }

  if (options?.source && options.source !== 'all') {
    clauses.push('source = ?');
    params.push(options.source);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const stmt = db.prepare(`SELECT * FROM memories ${whereSql} ORDER BY created_at DESC`);
  const rows = stmt.all(...params) as Array<Record<string, unknown>>;
  return rows.map(mapMemoryRow);
}

export function getMemoryById(id: string): MemoryRecord | null {
  const db = getDb();
  const stmt = db.prepare('SELECT * FROM memories WHERE id = ? LIMIT 1');
  const row = stmt.get(id) as Record<string, unknown> | undefined;
  return row ? mapMemoryRow(row) : null;
}

export function updateMemoryRow(
  id: string,
  patch: {
    description?: string;
    category?: MemoryCategory;
    source?: MemorySource;
    objectLabel?: string | null;
    locationHint?: string | null;
  },
): MemoryRecord | null {
  const existing = getMemoryById(id);
  if (!existing) {
    return null;
  }

  const db = getDb();
  const now = new Date().toISOString();
  const next = {
    description: patch.description ?? existing.description,
    category: patch.category ?? existing.category,
    source: patch.source ?? existing.source,
    objectLabel: patch.objectLabel !== undefined ? patch.objectLabel : existing.objectLabel,
    locationHint: patch.locationHint !== undefined ? patch.locationHint : existing.locationHint,
  };

  const stmt = db.prepare(`
    UPDATE memories
    SET description = ?, category = ?, source = ?, object_label = ?, location_hint = ?, updated_at = ?
    WHERE id = ?
  `);

  stmt.run(next.description, next.category, next.source, next.objectLabel, next.locationHint, now, id);
  return getMemoryById(id);
}

export function getMemoryDeletionTarget(id: string) {
  return getDb().prepare(`
    SELECT provider, hindsight_memory_id AS documentId, hindsight_bank_id AS bankId
    FROM memories WHERE id = ?
  `).get(id) as { provider: MemoryProvider; documentId: string | null; bankId: string | null } | undefined;
}

export function bindMemoryBank(id: string, bankId: string): void {
  getDb().prepare('UPDATE memories SET hindsight_bank_id = ? WHERE id = ? AND hindsight_bank_id IS NULL')
    .run(bankId, id);
}

export function deleteMemoryRow(id: string): boolean {
  const db = getDb();
  const stmt = db.prepare('DELETE FROM memories WHERE id = ?');
  const result = stmt.run(id);
  return Number(result.changes) > 0;
}

export function addConversationEntry(input: {
  role: 'user' | 'assistant';
  content: string;
  sourceType: 'vision' | 'memory' | 'combined' | 'system';
  memoryRefs?: ConversationEntry['memoryRefs'];
}): ConversationEntry {
  const db = getDb();
  const id = `msg_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const memoryRefs = input.memoryRefs ?? [];

  const stmt = db.prepare(`
    INSERT INTO conversations (id, role, content, source_type, memory_refs_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  stmt.run(id, input.role, input.content, input.sourceType, JSON.stringify(memoryRefs), now);

  return {
    id,
    role: input.role,
    content: input.content,
    sourceType: input.sourceType,
    memoryRefs,
    createdAt: now,
  };
}

export function listConversationEntries(limit: number = 50): ConversationEntry[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const stmt = db.prepare(
    'SELECT * FROM (SELECT * FROM conversations ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC',
  );
  const rows = stmt.all(safeLimit) as Array<Record<string, unknown>>;

  return rows.map((row) => {
    let parsedRefs: ConversationEntry['memoryRefs'] = [];
    try {
      const raw = JSON.parse(String(row.memory_refs_json || '[]'));
      if (Array.isArray(raw)) {
        parsedRefs = raw;
      }
    } catch {
      parsedRefs = [];
    }
    return {
      id: String(row.id),
      role: String(row.role) as 'user' | 'assistant',
      content: String(row.content),
      sourceType: String(row.source_type) as ConversationEntry['sourceType'],
      memoryRefs: parsedRefs,
      createdAt: String(row.created_at),
    };
  });
}

export function clearConversationEntries(): void {
  const db = getDb();
  db.exec('DELETE FROM conversations;');
}

const DEFAULT_SETTINGS: AppSettings = {
  ...speechDefaults,
  autoSpeak: true,
  voiceAssistantEnabled: true,
  speechRate: 0.95,
  speechPitch: 1.0,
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
  hindsightBankId: process.env.HINDSIGHT_BANK_ID?.trim() || DEFAULT_BANK_ID,
};

export function getStoredSettings(): AppSettings {
  const db = getDb();
  const stmt = db.prepare('SELECT key, value FROM app_settings');
  const rows = stmt.all() as Array<{ key: string; value: string }>;
  const map = new Map(rows.map((r) => [r.key, r.value]));

  const parseBool = (key: string, fallback: boolean): boolean => {
    const val = map.get(key);
    if (val === 'true') return true;
    if (val === 'false') return false;
    return fallback;
  };

  const parseNum = (key: string, fallback: number, min: number, max: number): number => {
    const raw = map.get(key);
    if (raw === undefined) return fallback;
    const num = Number(raw);
    if (Number.isNaN(num)) return fallback;
    return Math.min(max, Math.max(min, num));
  };

  const scale = map.get('largeTextScale');
  const validScale: AppSettings['largeTextScale'] =
    scale === 'standard' || scale === 'large' || scale === 'xlarge' ? scale : DEFAULT_SETTINGS.largeTextScale;

  const lengthVal = map.get('responseLength');
  const validResponseLength: AppSettings['responseLength'] =
    lengthVal === 'detailed' || lengthVal === 'concise' ? lengthVal : DEFAULT_SETTINGS.responseLength;

  const announceVal = map.get('liveAnnouncementMode');
  const validAnnounceMode: AppSettings['liveAnnouncementMode'] =
    announceVal === 'important' || announceVal === 'changes' || announceVal === 'off'
      ? announceVal
      : DEFAULT_SETTINGS.liveAnnouncementMode;

  const defaults = voiceDefaults();
  const lang = languages.find(l => l === map.get('sarvamLanguage')) ?? defaults.sarvamLanguage;
  const persona = map.get('sarvamSpeaker') ?? defaults.sarvamSpeaker;
  return {
    speechProvider: map.get('speechProvider') === 'browser' ? 'browser' : 'sarvam',
    speechVolume: parseNum('speechVolume', 1, 0, 1),
    sarvamLanguage: lang,
    sarvamSpeaker: validSpeaker(lang, persona, defaults) ? persona : firstSpeaker(lang),
    sarvamRate: parseNum('sarvamRate', defaults.sarvamRate, 0.6, 1.8),
    autoSpeak: parseBool('autoSpeak', DEFAULT_SETTINGS.autoSpeak),
    voiceAssistantEnabled: parseBool('voiceAssistantEnabled', DEFAULT_SETTINGS.voiceAssistantEnabled),
    speechRate: parseNum('speechRate', DEFAULT_SETTINGS.speechRate, 0.6, 1.8),
    speechPitch: parseNum('speechPitch', DEFAULT_SETTINGS.speechPitch, 0.7, 1.4),
    voiceName: map.get('voiceName') ?? DEFAULT_SETTINGS.voiceName,
    responseLength: validResponseLength,
    largeTextScale: validScale,
    highContrastBoost: parseBool('highContrastBoost', DEFAULT_SETTINGS.highContrastBoost),
    reducedMotion: parseBool('reducedMotion', DEFAULT_SETTINGS.reducedMotion),
    screenReaderMode: parseBool('screenReaderMode', DEFAULT_SETTINGS.screenReaderMode),
    onboardingCompleted: parseBool('onboardingCompleted', DEFAULT_SETTINGS.onboardingCompleted),
    consentAlwaysAsk: parseBool('consentAlwaysAsk', DEFAULT_SETTINGS.consentAlwaysAsk),
    wakeWordEnabled: parseBool('wakeWordEnabled', DEFAULT_SETTINGS.wakeWordEnabled),
    liveAnnouncementMode: validAnnounceMode,
    liveSampleIntervalSec: Math.round(parseNum('liveSampleIntervalSec', DEFAULT_SETTINGS.liveSampleIntervalSec, 3, 30)),
    hindsightBankId: map.get('hindsightBankId') || DEFAULT_SETTINGS.hindsightBankId,
  };
}

export function saveStoredSettings(patch: Partial<AppSettings>): AppSettings {
  const db = getDb();
  const current = getStoredSettings();
  const merged: AppSettings = {
    ...current,
    ...patch,
  };

  const stmt = db.prepare(`
    INSERT INTO app_settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  for (const [key, value] of Object.entries(merged)) {
    stmt.run(key, String(value));
  }

  return merged;
}
