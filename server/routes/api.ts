import { needsVisualMemory } from '../../shared/visualIntent.ts';
import { serveSpeech, speechStatus } from '../services/sarvamTTSService.ts';
import { BRAND } from '../../shared/brand.ts';
import express, { type Request, type Response } from 'express';
import {
  MemoryCompareRequestSchema,
  MemoryRecallRequestSchema,
  MemoryRetainRequestSchema,
  MemoryUpdateRequestSchema,
  SettingsUpdateRequestSchema,
  VisionAnalyzeRequestSchema,
  VisionAskRequestSchema,
  VisionLiveFrameRequestSchema,
} from '../models/schemas.ts';
import {
  addConversationEntry,
  clearConversationEntries,
  getMemoryById,
  getStoredSettings,
  listConversationEntries,
  listMemories,
  saveStoredSettings,
  updateMemoryRow,
} from '../database/postgres.ts';
import {
  getHindsightStatus,
  recallMemories,
  removeMemory,
  retainMemory,
} from '../services/hindsightService.ts';
import {
  analyzeImageScene,
  analyzeLiveCameraFrame,
  locateForMemory,
  answerVisionQuestion,
  compareImageWithObservation,
  getVisionModel,
  isVisionConfigured,
  VisionRequestError,
} from '../services/visionService.ts';
import {
  buildMemoryContextForPrompt,
  detectRetainIntent,
  formatReadableTimestamp,
  identityAnswer,
  isRecallQuestion,
  synthesizeDirectMemoryAnswer,
  synthesizeNoMemoryAnswer,
} from '../services/reasoningService.ts';

export const apiRouter = express.Router();
apiRouter.post('/tts', serveSpeech);

function formatValidationError(err: { issues?: Array<{ path: PropertyKey[]; message: string }> }): string {
  if (!err.issues || err.issues.length === 0) return 'Invalid request payload.';
  return err.issues.map((i) => `${i.path.join('.') || 'field'}: ${i.message}`).join('; ');
}

function getMeaningfulTokens(value: string): string[] {
  const stopWords = new Set([
    'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'has', 'had',
    'what', 'where', 'when', 'which', 'who', 'whom', 'whose', 'why', 'how',
    'did', 'does', 'doing', 'are', 'was', 'were', 'is', 'am', 'be', 'been',
    'you', 'your', 'yours', 'my', 'mine', 'our', 'ours', 'their', 'them',
    'can', 'could', 'would', 'should', 'will', 'shall', 'please', 'tell',
    'show', 'find', 'know', 'about', 'there', 'here', 'again', 'same',
    'into', 'onto', 'near', 'last', 'time', 'earlier', 'previous', 'before',
    'remember', 'recall', 'memory', 'saved', 'observation',
  ]);

  return value
    .toLowerCase()
.replace(/[^a-z0-9\s]/g, ' ')
.split(/\s+/)
    .filter((token) => token.length >= 3 && !stopWords.has(token));
}

async function hasPotentialMemoryMatch(question: string): Promise<boolean> {
  const queryTokens = getMeaningfulTokens(question);
  if (queryTokens.length === 0) return false;

  const savedMemories = await listMemories();
  return savedMemories.some((memory) => {
    const memoryText = [
      memory.description,
      memory.objectLabel ?? '',
      memory.locationHint ?? '',
    ].join(' ').toLowerCase();

    // Require at least one meaningful, exact content-word match.
    // This is a cheap local gate; Hindsight performs semantic retrieval only
    // after the question has a plausible connection to a saved observation.
    return queryTokens.some((token) => memoryText.includes(token));
  });
}

function getSafeErrorMessage(error: unknown): string {
  if (error instanceof VisionRequestError) return error.message;
  // Hindsight wraps provider and network errors. Never forward their contents.
  if (error instanceof Error && error.message.startsWith('Hindsight memory save failed')) {
    return 'Hindsight could not confirm the save. Check your memories before trying again.';
  }
  if (error instanceof Error && error.message.startsWith('Hindsight memory recall failed')) {
    return 'Hindsight could not retrieve your memories. Please try again shortly.';
  }
  return 'The request could not be completed. Please try again shortly.';
}

apiRouter.get('/health', async (_req: Request, res: Response) => {
  const hindsight = getHindsightStatus();
  const memories = await listMemories();
  res.json({
    status: 'ok',
    service: BRAND.name,
    speech: speechStatus(_req),
    timestamp: new Date().toISOString(),
    vision: {
      configured: isVisionConfigured(),
      provider: 'AICredits',
      model: getVisionModel(),
    },
    memory: {
      ...hindsight,
      savedCount: memories.length,
    },
    storage: {
      engine: 'postgresql',
      status: 'connected',
    },
  });
});

apiRouter.post('/vision/analyze', async (req: Request, res: Response) => {
  const parsed = VisionAnalyzeRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  try {
    const analysis = await analyzeImageScene({
      detailed: (await getStoredSettings()).responseLength === 'detailed',
      spokenOnly: parsed.data.spokenOnly,
      imageBase64: parsed.data.imageBase64,
      mimeType: parsed.data.mimeType,
      focusPrompt: parsed.data.focusPrompt,
    });

    if (parsed.data.saveToConversation) {
      await addConversationEntry({
        role: 'user',
        content: parsed.data.focusPrompt?.trim()
          ? `Describe this image with focus on: ${parsed.data.focusPrompt.trim()}`
          : 'Describe my current surroundings from this image.',
        sourceType: 'vision',
      });
      await addConversationEntry({
        role: 'assistant',
        content: analysis.summary,
        sourceType: 'vision',
      });
    }

    res.json({
      analysis,
      sourceType: 'vision',
      disclaimer:
        'This description is based strictly on the captured image. It is not a substitute for physical mobility aids or live obstacle detection.',
      analyzedAt: new Date().toISOString(),
    });
  } catch (error) {
    res.status(502).json({ error: getSafeErrorMessage(error) });
  }
});

apiRouter.post('/vision/live-frame', async (req: Request, res: Response) => {
  const parsed = VisionLiveFrameRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  try {
    // Raw live camera frames are never written to SQLite or Hindsight memory.
    const frame = await analyzeLiveCameraFrame({
      imageBase64: parsed.data.imageBase64,
      mimeType: parsed.data.mimeType,
      previousSummary: parsed.data.previousSummary,
      previousObjects: parsed.data.previousObjects,
      previousPersonPresent: parsed.data.previousPersonPresent,
      previousVisibleText: parsed.data.previousVisibleText,
    });

    res.json({
      frame,
      analyzedAt: new Date().toISOString(),
    });
  } catch (error) {
    res.status(502).json({ error: getSafeErrorMessage(error) });
  }
});

apiRouter.post('/vision/ask', async (req: Request, res: Response) => {
  const parsed = VisionAskRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  const { question, imageBase64, mimeType, includeMemory, conversationHistory, liveSceneContextText } = parsed.data;
  const hindsightStatus = getHindsightStatus();

  const identity = identityAnswer(question);
  const visualMemory = needsVisualMemory(question);
  let retainSuggestion = identity || visualMemory ? null : detectRetainIntent(question);
  if (visualMemory && imageBase64) {
    try { retainSuggestion = await locateForMemory(question, imageBase64, mimeType); }
    catch (error) {
      res.status(502).json({ error: getSafeErrorMessage(error) });
      return;
    }
  }
  if (identity || retainSuggestion || visualMemory) {
    const answerText = identity ?? (!visualMemory ? BRAND.confirmMemory :
      retainSuggestion ? `${retainSuggestion.description} Would you like me to remember that?` :
      imageBase64 ? "I can't see the item clearly yet. Could you show me another angle?" :
      "Please show me the item with the camera or tell me where you left it.");
    const sourceType = visualMemory && imageBase64 ? 'vision' : 'system';
    await addConversationEntry({ role: 'user', content: question, sourceType });
    await addConversationEntry({ role: 'assistant', content: answerText, sourceType });

    res.json({
      answer: answerText,
      sourceType,
      memoryMode: hindsightStatus.mode,
      providerLabel: hindsightStatus.providerLabel,
      recalledMemories: [],
      suggestedMemory: retainSuggestion,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  try {
    let recalledMemories: Array<{
      id: string;
      description: string;
      createdAt: string;
      source: 'user_confirmed' | 'ai_observed';
      provider: 'hindsight' | 'sqlite_demo';
      score: number;
    }> = [];
    let memoryMode = hindsightStatus.mode;
    let providerLabel = hindsightStatus.providerLabel;

    // Search memory only when the user explicitly enables it, asks a recall
    // question, or the question shares meaningful content with a saved record.
    const recallFocused = isRecallQuestion(question);
    const shouldSearchMemory = includeMemory || recallFocused || await hasPotentialMemoryMatch(question);
    let memoryUnavailable = false;

    if (shouldSearchMemory) {
      const recallRes = await recallMemories(question, 4).catch((error) => {
        // A camera question still has current evidence. A recall-only question
        // must fail explicitly so an outage never looks like an empty library.
        if (!imageBase64 || !(error instanceof Error) || !error.message.startsWith('Hindsight memory recall failed')) {
          throw error;
        }
        memoryUnavailable = true;
        return { results: [], mode: memoryMode, providerLabel };
      });
      memoryMode = recallRes.mode;
      providerLabel = recallRes.providerLabel;

      // For automatic searches, keep only records with a real content-word
      // overlap. Explicit recall/manual search can use Hindsight's semantic
      // matches even when wording differs.
      const resultsToUse =
        !includeMemory && !recallFocused
          ? recallRes.results.filter((r) => {
              const queryTokens = getMeaningfulTokens(question);
              const memoryText = [
                r.memory.description,
                r.memory.objectLabel ?? '',
                r.memory.locationHint ?? '',
              ].join(' ').toLowerCase();
              return queryTokens.some((token) => memoryText.includes(token));
            })
          : recallRes.results;

      recalledMemories = resultsToUse.map((r) => ({
        id: r.memory.id,
        description: r.memory.description,
        createdAt: r.memory.createdAt,
        source: r.memory.source,
        provider: r.memory.provider,
        score: r.score,
      }));
    }

    const memoryContextText = buildMemoryContextForPrompt(
      recalledMemories.map((rm) => ({
        id: rm.id,
        description: rm.description,
        category: 'general',
        source: rm.source,
        provider: rm.provider,
        hindsightMemoryId: null,
        objectLabel: null,
        locationHint: null,
        imageNote: null,
        createdAt: rm.createdAt,
        updatedAt: rm.createdAt,
      })),
    );

    let answer = '';
    let sourceType: 'vision' | 'memory' | 'combined' | 'system' = 'vision';

    if (!imageBase64) {
      // No live image provided: answer strictly from persistent memory with clear safety caveats.
      if (recallFocused && recalledMemories.length > 0) {
        const topFull = await getMemoryById(recalledMemories[0].id);
        const topRecord = topFull ?? {
          id: recalledMemories[0].id,
          description: recalledMemories[0].description,
          category: 'general' as const,
          source: recalledMemories[0].source,
          provider: recalledMemories[0].provider,
          hindsightMemoryId: null,
          objectLabel: null,
          locationHint: null,
          imageNote: null,
          createdAt: recalledMemories[0].createdAt,
          updatedAt: recalledMemories[0].createdAt,
        };
        answer = synthesizeDirectMemoryAnswer(question, topRecord, memoryMode);
        sourceType = 'memory';
      } else if (recallFocused) {
        answer = synthesizeNoMemoryAnswer(question, memoryMode);
        sourceType = 'memory';
      } else if (isVisionConfigured()) {
        answer = await answerVisionQuestion({
          detailed: (await getStoredSettings()).responseLength === 'detailed',
          question,
          memoryContextText: recalledMemories.length > 0 ? memoryContextText : undefined,
          liveSceneContextText,
          conversationHistory,
        });
        sourceType = recalledMemories.length > 0 ? 'combined' : 'system';
      } else {
        answer = synthesizeNoMemoryAnswer(question, memoryMode);
        sourceType = 'memory';
      }
    } else {
      // Current image provided: current visual evidence takes priority over old memories.
      answer = await answerVisionQuestion({
        detailed: (await getStoredSettings()).responseLength === 'detailed',
        question,
        imageBase64,
        mimeType,
        memoryContextText: recalledMemories.length > 0 ? memoryContextText : undefined,
        liveSceneContextText: memoryUnavailable ? undefined : liveSceneContextText,
        conversationHistory: memoryUnavailable ? undefined : conversationHistory,
      });
      if (memoryUnavailable) {
        answer = "I couldn't check saved memories. I'm using only the current image. " + answer;
      }
      sourceType = recalledMemories.length > 0 ? 'combined' : 'vision';
    }

    const memoryRefs = recalledMemories.map((m) => ({
      id: m.id,
      description: m.description,
      createdAt: m.createdAt,
      source: m.source,
      provider: m.provider,
    }));

    await addConversationEntry({
      role: 'user',
      content: question,
      sourceType: imageBase64 ? 'vision' : 'memory',
    });
    await addConversationEntry({
      role: 'assistant',
      content: answer,
      sourceType,
      memoryRefs,
    });

    res.json({
      answer,
      sourceType,
      memoryMode,
      providerLabel,
      recalledMemories,
      suggestedMemory: null,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    res.status(502).json({ error: getSafeErrorMessage(error) });
  }
});

apiRouter.post('/memory/retain', async (req: Request, res: Response) => {
  const parsed = MemoryRetainRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  try {
    const result = await retainMemory({
      description: parsed.data.description,
      category: parsed.data.category,
      source: parsed.data.source,
      objectLabel: parsed.data.objectLabel,
      locationHint: parsed.data.locationHint,
      imageNote: parsed.data.imageNote,
    });

    const formattedTs = formatReadableTimestamp(result.memory.createdAt);
    await addConversationEntry({
      role: 'assistant',
      content: `Saved to ${result.providerLabel} on ${formattedTs}: "${result.memory.description}"`,
      sourceType: 'memory',
      memoryRefs: [
        {
          id: result.memory.id,
          description: result.memory.description,
          createdAt: result.memory.createdAt,
          source: result.memory.source,
          provider: result.memory.provider,
        },
      ],
    });

    res.status(201).json(result);
  } catch (error) {
    res.status(502).json({ error: getSafeErrorMessage(error) });
  }
});

apiRouter.post('/memory/recall', async (req: Request, res: Response) => {
  const parsed = MemoryRecallRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  try {
    const recallResult = await recallMemories(parsed.data.query, parsed.data.limit);
    const answer =
      recallResult.results.length > 0
        ? synthesizeDirectMemoryAnswer(parsed.data.query, recallResult.results[0].memory, recallResult.mode)
        : synthesizeNoMemoryAnswer(parsed.data.query, recallResult.mode);

    res.json({
      query: parsed.data.query,
      answer,
      ...recallResult,
    });
  } catch (error) {
    res.status(502).json({ error: getSafeErrorMessage(error) });
  }
});

apiRouter.post('/memory/compare', async (req: Request, res: Response) => {
  const parsed = MemoryCompareRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  let previousObservation = parsed.data.previousObservation?.trim() || '';
  let previousTimestamp = parsed.data.previousTimestamp;
  let referencedMemory = null;

  if (parsed.data.memoryId) {
    referencedMemory = await getMemoryById(parsed.data.memoryId);
    if (!referencedMemory) {
      res.status(404).json({ error: 'Selected saved observation was not found.' });
      return;
    }
    previousObservation = referencedMemory.description;
    previousTimestamp = formatReadableTimestamp(referencedMemory.createdAt);
  }

  if (!previousObservation) {
    res.status(400).json({ error: 'Please select a saved observation or enter a previous observation description.' });
    return;
  }

  try {
    const comparison = await compareImageWithObservation({
      detailed: (await getStoredSettings()).responseLength === 'detailed',
      previousObservation,
      previousTimestamp,
      currentImageBase64: parsed.data.currentImageBase64,
      mimeType: parsed.data.mimeType,
      focusObject: parsed.data.focusObject,
    });

    res.json({
      comparison,
      previousObservation,
      previousTimestamp: previousTimestamp || null,
      referencedMemory,
      comparedAt: new Date().toISOString(),
    });
  } catch (error) {
    res.status(502).json({ error: getSafeErrorMessage(error) });
  }
});

apiRouter.get('/memory/history', async (req: Request, res: Response) => {
  const search = typeof req.query.search === 'string' ? req.query.search : undefined;
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  const source = typeof req.query.source === 'string' ? req.query.source : undefined;

  const memories = await listMemories({ search, category, source });
  const status = getHindsightStatus();

  res.json({
    memories,
    total: memories.length,
    memoryStatus: status,
  });
});

apiRouter.patch('/memory/:memoryId', async (req: Request, res: Response) => {
  const memoryId = String(req.params.memoryId || '').trim();
  if (!memoryId) {
    res.status(400).json({ error: 'Memory ID is required.' });
    return;
  }

  const parsed = MemoryUpdateRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  const updated = await updateMemoryRow(memoryId, parsed.data);
  if (!updated) {
    res.status(404).json({ error: 'Memory observation not found.' });
    return;
  }

  res.json({ memory: updated });
});

apiRouter.delete('/memory/:memoryId', async (req: Request, res: Response) => {
  const memoryId = String(req.params.memoryId || '').trim();
  if (!memoryId) {
    res.status(400).json({ error: 'Memory ID is required.' });
    return;
  }

  try {
    const result = await removeMemory(memoryId);
    if (!result.deleted) {
      res.status(result.errorStatus ?? 502).json({ error: result.message });
      return;
    }
    res.json(result);
  } catch (error) {
    res.status(502).json({ error: getSafeErrorMessage(error) });
  }
});

apiRouter.get('/conversation', async (_req: Request, res: Response) => {
  const entries = await listConversationEntries(60);
  res.json({ entries });
});

apiRouter.delete('/conversation', async (_req: Request, res: Response) => {
  await clearConversationEntries();
  res.json({ cleared: true });
});

apiRouter.get('/settings', async (_req: Request, res: Response) => {
  res.json({
    settings: await getStoredSettings(),
    memoryStatus: getHindsightStatus(),
    visionConfigured: isVisionConfigured(),
  });
});

apiRouter.patch('/settings', async (req: Request, res: Response) => {
  const parsed = SettingsUpdateRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: formatValidationError(parsed.error) });
    return;
  }

  const updated = await saveStoredSettings(parsed.data);
  res.json({
    settings: updated,
    memoryStatus: getHindsightStatus(),
  });
});
