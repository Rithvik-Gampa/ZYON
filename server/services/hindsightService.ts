import { BRAND } from '../../shared/brand.ts';
import { DEFAULT_BANK_ID, bankLabel } from '../../shared/storage.ts';
import { randomUUID } from 'node:crypto';
import {
  bindMemoryBank,
  createMemoryRow,
  deleteMemoryRow,
  getMemoryDeletionTarget,
  getStoredSettings,
  listMemories,
} from '../database/sqlite.ts';
import type {
  MemoryCategory,
  MemoryProvider,
  MemoryRecord,
  MemorySource,
} from '../models/schemas.ts';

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

export interface RecallResultItem {
  memory: MemoryRecord;
  score: number;
  matchedFrom: MemoryProvider;
  rawContent?: string;
}

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'is', 'was', 'were', 'are', 'be', 'been', 'being',
  'i', 'me', 'my', 'mine', 'you', 'your', 'did', 'do', 'does', 'where',
  'when', 'what', 'which', 'who', 'how', 'last', 'put', 'left', 'leave',
  'placed', 'place', 'saw', 'seen', 'see', 'remember', 'told', 'tell',
  'about', 'that', 'this', 'there', 'here', 'in', 'on', 'at', 'to',
  'of', 'for', 'with', 'from', 'by', 'and', 'or', 'can', 'could', 'it',
  'its', 'have', 'has', 'had', 'find', 'located', 'location',
]);

function normalizeBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    // Block cloud metadata endpoints to prevent unsafe outbound requests.
    if (host === '169.254.169.254' || host === 'metadata.google.internal') {
      return null;
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

function getHindsightConfig() {
  const apiKey = (process.env.HINDSIGHT_API_KEY || '').trim();
  const baseUrlRaw = (process.env.HINDSIGHT_BASE_URL || '').trim();
  const baseUrl = baseUrlRaw ? normalizeBaseUrl(baseUrlRaw) : null;
  const settings = getStoredSettings();
  const bankId = (process.env.HINDSIGHT_BANK_ID || settings.hindsightBankId || DEFAULT_BANK_ID)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-');

  const configured = Boolean(apiKey && baseUrl);

  return {
    apiKey,
    baseUrl,
    bankId: bankId || DEFAULT_BANK_ID,
    apiKeyConfigured: Boolean(apiKey),
    baseUrlConfigured: Boolean(baseUrl),
    configured,
  };
}

export function getHindsightStatus(): HindsightStatus {
  const cfg = getHindsightConfig();
  return {
    configured: cfg.configured,
    mode: cfg.configured ? 'hindsight' : 'demo',
    provider: cfg.configured ? 'hindsight' : 'sqlite_demo',
    providerLabel: cfg.configured ? 'Hindsight Persistent Memory' : 'SQLite Demo Memory (Fallback)',
    baseUrlConfigured: cfg.baseUrlConfigured,
    apiKeyConfigured: cfg.apiKeyConfigured,
    bankId: cfg.bankId,
    endpoints: {
      retain: `/v1/default/banks/${cfg.bankId}/memories`,
      recall: `/v1/default/banks/${cfg.bankId}/memories/recall`,
      deleteMemory: `/v1/default/banks/${cfg.bankId}/documents/{document_id}`,
    },
  };
}

function tokenizeQuery(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

function scoreLocalMemory(queryTokens: string[], rawQuery: string, memory: MemoryRecord): number {
  const haystack = [
    memory.description,
    memory.objectLabel ?? '',
    memory.locationHint ?? '',
    memory.category,
  ]
    .join(' ')
    .toLowerCase();

  if (queryTokens.length === 0) {
    return 0.1;
  }

  let matchedTokens = 0;
  let score = 0;

  for (const token of queryTokens) {
    if (haystack.includes(token)) {
      matchedTokens += 1;
      score += 1.0;
      if (memory.objectLabel && memory.objectLabel.toLowerCase().includes(token)) {
        score += 0.6;
      }
      if (memory.description.toLowerCase().includes(token)) {
        score += 0.3;
      }
    } else if (token.length >= 4 && haystack.includes(token.slice(0, 4))) {
      matchedTokens += 0.5;
      score += 0.35;
    }
  }

  const normalizedPhrase = rawQuery.toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  if (normalizedPhrase.length > 4 && haystack.includes(normalizedPhrase)) {
    score += 1.5;
  }

  if (matchedTokens === 0) {
    return 0;
  }

  const coverage = matchedTokens / queryTokens.length;
  const ageMs = Math.max(0, Date.now() - new Date(memory.createdAt).getTime());
  const recencyBoost = Math.max(0, 0.15 - ageMs / (1000 * 60 * 60 * 24 * 30) * 0.15);

  return Number((coverage * 0.6 + Math.min(1, score / (queryTokens.length * 1.6)) * 0.3 + recencyBoost).toFixed(3));
}

export async function retainMemory(input: {
  description: string;
  category: MemoryCategory;
  source: MemorySource;
  objectLabel?: string;
  locationHint?: string;
  imageNote?: string;
}): Promise<{
  memory: MemoryRecord;
  mode: 'hindsight' | 'demo';
  providerLabel: string;
  notice: string;
}> {
  const cfg = getHindsightConfig();
  const timestamp = new Date().toISOString();

  if (cfg.configured && cfg.baseUrl) {
    const documentId = `${BRAND.slug}-${randomUUID()}`;
    const endpoint = `${cfg.baseUrl}/v1/default/banks/${encodeURIComponent(cfg.bankId)}/memories`;
    const contextParts = [
      `Source: ${input.source === 'user_confirmed' ? 'User-confirmed observation' : 'AI-observed from image'}`,
      `Category: ${input.category}`,
      input.objectLabel ? `Object: ${input.objectLabel}` : null,
      input.locationHint ? `Location hint: ${input.locationHint}` : null,
    ].filter(Boolean);

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          async: false,
          items: [
            {
              document_id: documentId,
              content: input.description,
              timestamp,
              context: contextParts.join(' | '),
              metadata: {
                category: input.category,
                source: input.source,
                object_label: input.objectLabel ?? '',
                location_hint: input.locationHint ?? '',
                app: BRAND.slug,
              },
            },
          ],
        }),
        signal: AbortSignal.timeout(60_000),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(
          `Hindsight retain request returned HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 200)}` : ''}`,
        );
      }

      const receipt = await response.json();
      if (receipt?.success !== true || receipt.async === true ||
          (receipt.bank_id != null && receipt.bank_id !== cfg.bankId)) {
        throw new Error('Hindsight did not confirm saving this document to the selected bank.');
      }

      // Retain can extract multiple facts. Their source document is the one
      // stable deletion target shared by all facts from this observation.
      const memory = createMemoryRow({
        description: input.description,
        category: input.category,
        source: input.source,
        provider: 'hindsight',
        hindsightMemoryId: documentId,
        hindsightBankId: cfg.bankId,
        objectLabel: input.objectLabel ?? null,
        locationHint: input.locationHint ?? null,
        imageNote: input.imageNote ?? null,
      });

      return {
        memory,
        mode: 'hindsight',
        providerLabel: 'Hindsight Persistent Memory',
        notice: `Saved to Hindsight memory bank "${bankLabel(cfg.bankId)}" and indexed locally for management.`,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to reach Hindsight API';
      throw new Error(`Hindsight memory save failed: ${message}`);
    }
  }
   
  const memory = createMemoryRow({
    
    description: input.description,
    category: input.category,
    source: input.source,
    provider: 'sqlite_demo',
    hindsightMemoryId: null,
    objectLabel: input.objectLabel ?? null,
    locationHint: input.locationHint ?? null,
    imageNote: input.imageNote ?? null,
  });

  return {
    memory,
    mode: 'demo',
    providerLabel: 'SQLite Demo Memory (Fallback)',
    notice:
      'Saved in local SQLite demo memory because Hindsight credentials (HINDSIGHT_API_KEY and HINDSIGHT_BASE_URL) are not configured on the server.',
  };
}

export async function recallMemories(
  query: string,
  limit: number = 5,
): Promise<{
  results: RecallResultItem[];
  mode: 'hindsight' | 'demo';
  providerLabel: string;
  notice: string;
}> {
  const cfg = getHindsightConfig();

  if (cfg.configured && cfg.baseUrl) {
    const endpoint = `${cfg.baseUrl}/v1/default/banks/${encodeURIComponent(cfg.bankId)}/memories/recall`;
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          query,
          limit,
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        const errorText = await response.text().catch(() => '');
        throw new Error(
          `Hindsight recall request returned HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 200)}` : ''}`,
        );
      }

      const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const rawList = Array.isArray(payload.results)
      
        ? payload.results
        : Array.isArray(payload.items)
          ? payload.items
          : Array.isArray(payload.memories)
            ? payload.memories
            : [];

      const localMemories = listMemories();
      const mapped: RecallResultItem[] = [];

      for (const entry of rawList.slice(0, limit)) {
        if (!entry || typeof entry !== 'object') continue;
        const item = entry as Record<string, unknown>;
        const text = String(item.text ?? item.content ?? item.description ?? '').trim();
        if (!text) continue;

        const remoteId = typeof item.id === 'string' ? item.id : null;
        const matchedLocal = localMemories.find(
          (m) => (remoteId && m.hindsightMemoryId === remoteId) || m.description === text,
        );

        const metadata =
          item.metadata && typeof item.metadata === 'object'
            ? (item.metadata as Record<string, unknown>)
            : {};

        const memory: MemoryRecord = matchedLocal ?? {
          id: remoteId ?? `hs_${Math.random().toString(36).slice(2, 10)}`,
          description: text,
          category: (typeof metadata.category === 'string' ? metadata.category : 'general') as MemoryCategory,
          source: (metadata.source === 'ai_observed' ? 'ai_observed' : 'user_confirmed') as MemorySource,
          provider: 'hindsight',
          hindsightMemoryId: remoteId,
          objectLabel: typeof metadata.object_label === 'string' && metadata.object_label ? metadata.object_label : null,
          locationHint:
            typeof metadata.location_hint === 'string' && metadata.location_hint ? metadata.location_hint : null,
          imageNote: null,
          createdAt:
            typeof item.timestamp === 'string'
              ? item.timestamp
              : typeof item.occurred_start === 'string'
                ? item.occurred_start
                : new Date().toISOString(),
          updatedAt:
            typeof item.timestamp === 'string' ? item.timestamp : new Date().toISOString(),
        };

        mapped.push({
          memory,
          score:
            typeof item.score === 'number'
              ? item.score
              : scoreLocalMemory(tokenizeQuery(query), query, memory),
          matchedFrom: 'hindsight',
          rawContent: text,
        });
      }

const localMatches = listMemories()
  .map((memory) => ({
    memory,
    score: scoreLocalMemory(tokenizeQuery(query), query, memory),
matchedFrom: memory.provider as MemoryProvider,
    rawContent: memory.description,
  }))
  .filter((item) => item.score > 0.12)
  .sort((a, b) => b.score - a.score);

const mergedResults: RecallResultItem[] = [...localMatches];

for (const item of mapped) {
  const alreadyIncluded = mergedResults.some(
    (existing) =>
      existing.memory.id === item.memory.id ||
      existing.memory.description === item.memory.description,
  );

  if (!alreadyIncluded) {
    mergedResults.push(item);
  }
}

return {
  results: mergedResults.slice(0, limit),
  mode: 'hindsight',
  providerLabel: 'Hindsight Persistent Memory',
  notice: `Retrieved from Hindsight memory bank "${bankLabel(cfg.bankId)}" with local relevance matching.`,
};
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to reach Hindsight API';
      throw new Error(`Hindsight memory recall failed: ${message}`);
    }
  }

  const allLocal = listMemories();
  const tokens = tokenizeQuery(query);
  const scored = allLocal
    .map((memory) => ({
      memory,
      score: scoreLocalMemory(tokens, query, memory),
      matchedFrom: 'sqlite_demo' as const,
    }))
    .filter((entry) => entry.score > 0.12)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return {
    results: scored,
    mode: 'demo',
    providerLabel: 'SQLite Demo Memory (Fallback)',
    notice:
      'Retrieved from local SQLite demo memory (Hindsight API credentials are not configured).',
  };
}

export async function removeMemory(memoryId: string): Promise<{
  deleted: boolean;
  remoteDeleted: boolean;
  mode: 'hindsight' | 'demo';
  message: string;
  errorStatus?: number;
}> {
  const target = getMemoryDeletionTarget(memoryId);
  if (!target) {
    return {
      deleted: false, remoteDeleted: false, errorStatus: 404,
      mode: getHindsightConfig().configured ? 'hindsight' : 'demo',
      message: 'Memory record was not found.',
    };
  }

  if (target.provider === 'sqlite_demo') {
    const deleted = deleteMemoryRow(memoryId);
    return {
      deleted, remoteDeleted: false, mode: 'demo',
      message: deleted ? 'Observation deleted from SQLite demo memory.' : 'Observation could not be deleted.',
    };
  }

  const keep = (reason: string, errorStatus = 502) => ({
    deleted: false, remoteDeleted: false, mode: 'hindsight' as const, errorStatus,
    message: `${reason} The local observation was kept. Please retry deletion.`,
  });
  const cfg = getHindsightConfig();
  if (!cfg.configured || !cfg.baseUrl) return keep('Hindsight is not connected.', 503);
  const { documentId } = target;
  if (!documentId || documentId === '.' || documentId === '..') {
    return keep('This observation has no linked Hindsight document ID.', 409);
  }

  // Older rows predate stored bank IDs. Never use a client-supplied bank,
  // a description match, or a bank-wide delete to resolve a missing document.
  const bankId = target.bankId ?? cfg.bankId;
  const bank = `${cfg.baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}`;
  const document = `${bank}/documents/${encodeURIComponent(documentId)}`;
  const deadline = AbortSignal.timeout(40_000);
  const request = async (url: string, method: 'GET' | 'DELETE') => {
    try {
      const response = await fetch(url, {
        method,
        headers: { Authorization: `Bearer ${cfg.apiKey}` },
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.any([deadline, AbortSignal.timeout(12_000)]),
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return { status: response.status, data: null };
      }
      // A connection can also drop after the headers but before the JSON arrives.
      return { status: response.status, data: await response.json() };
    } catch {
      return { status: 0, data: null };
    }
  };
  const transient = (status: number) => status === 0 || status === 408 || status >= 500;
  const verify = async (url: string) => {
    const result = await request(url, 'GET');
    return transient(result.status) && !deadline.aborted ? request(url, 'GET') : result;
  };

  // A lost DELETE reply is ambiguous. Check the original document first:
  // it may already be gone, in which case another DELETE is unnecessary.
  for (let attempt = 0; ; attempt++) {
    const removal = await request(document, 'DELETE');
    const uncertain = transient(removal.status);
    if (removal.status === 404) {
      if (!target.bankId) return keep('Document not found. Check the original Hindsight bank.', 409);
    } else if (!uncertain) {
      if (removal.status < 200 || removal.status >= 300) {
        return keep(`Hindsight rejected the deletion (HTTP ${removal.status}).`);
      }
      if (removal.data?.success !== true || removal.data.document_id !== documentId) {
        return keep('Hindsight did not confirm deletion of the selected document.');
      }
      if (!target.bankId) bindMemoryBank(memoryId, bankId);
    }

    const lookup = await verify(document);
    if (lookup.status === 404) {
      if (uncertain && !target.bankId) return keep('Check the original Hindsight bank.', 409);
      break;
    }
    // Retry only when Hindsight confirms the exact document is still present.
    // A permission error or a mismatched document must never trigger another write.
    if (uncertain && attempt < 2 && !deadline.aborted && lookup.status === 200 &&
        lookup.data?.id === documentId && lookup.data.bank_id === bankId) {
      await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
      continue;
    }
    return keep(lookup.status === 200
      ? 'The observation is still in Hindsight Cloud.'
      : 'Could not reach the original Hindsight document to check its status.');
  }

  const facts = await verify(`${bank}/memories/list?document_id=${encodeURIComponent(documentId)}&limit=1`);
  const page = facts.data;
  if (facts.status !== 200 || page?.total !== 0 || !Array.isArray(page.items) || page.items.length !== 0) {
    return keep('Hindsight has not confirmed removal of the linked memories.');
  }

  const deleted = deleteMemoryRow(memoryId);
  return {
    deleted, remoteDeleted: true, mode: 'hindsight',
    message: deleted
      ? `Observation deleted from Hindsight Cloud and ${BRAND.name}.`
      : 'Hindsight deleted the document, but the local record could not be removed. Refresh the memory list.',
  };
}
