// Run from the app directory with node --import tsx --test tests/*.test.mjs
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import express from 'express';
import * as api from '../src/services/api.ts';
import { buildLiveSceneContextText } from '../src/services/liveCameraEngine.ts';
import { GUIDE_STEPS, needsLiveMemory, parseVoiceCommand } from '../src/services/voiceCommands.ts';
import { matchesWakeWord } from '../src/services/wakeWordService.ts';
import { SAMPLE_CLASSROOM_AFTER_URL } from '../src/types.ts';
import { MemoryRetainRequestSchema, SettingsUpdateRequestSchema } from '../server/models/schemas.ts';
import { detectRetainIntent } from '../server/services/reasoningService.ts';

describe('Voice navigation and commands', () => {
  const commands = [
    ['Open visual assistant', 'navigate', 'assistant'],
    ['Start camera', 'start_camera'],
    ['Start live camera', 'start_live_camera'],
    ['Load classroom sample', 'load_sample'],
    ['Capture an image', 'capture_image'],
    ['Describe my surroundings', 'describe_surroundings'],
    ['Read visible text', 'read_text'],
    ['Remember this observation', 'remember'],
    ['Where did I last see my backpack?', 'recall'],
    ['Search memories for keys', 'search_memory'],
    ['Open my memories', 'navigate', 'memory'],
    ['Compare with my previous observation', 'compare'],
    ['Enable high contrast', 'update_setting'],
    ['Extra large text', 'update_setting'],
    ['Open settings', 'navigate', 'settings'],
    ['Enable wake word', 'enable_wake_word'],
    ['Turn off wake word', 'disable_wake_word'],
    ['Start live voice', 'start_conversation'],
    ['End conversation', 'end_conversation'],
    ['Stop speaking', 'stop_speaking'],
    ['Pause reading', 'pause_speaking'],
    ['Resume speaking', 'resume_speaking'],
    ['Guide me', 'guide_start'],
    ['Repeat that', 'repeat_last'],
    ['Stop camera', 'stop_camera'],
    ['What changed?', 'what_changed'],
    ['Go back', 'go_back'],
    ['I have a question', 'ask_question'],
  ];

  for (const [phrase, type, section] of commands) {
    test(phrase, () => {
      const intent = parseVoiceCommand(phrase);
      assert.equal(intent.type, type);
      if (section) assert.equal(intent.section, section);
    });
  }

  test('Consent answers apply only while a confirmation is pending', () => {
    const pending = { awaitingConfirmation: true };
    assert.equal(parseVoiceCommand('yes').type, 'ask_question');
    assert.equal(parseVoiceCommand('yes', pending).type, 'confirm_yes');
    assert.equal(parseVoiceCommand('no', pending).type, 'confirm_no');
    assert.equal(parseVoiceCommand('not yet', pending).type, 'ask_question');
  });

  test('The eight-step guide supports spoken navigation', () => {
    assert.equal(GUIDE_STEPS.length, 8);
    const guide = { guideActive: true };
    assert.equal(parseVoiceCommand('next', guide).type, 'guide_next');
    assert.equal(parseVoiceCommand('previous', guide).type, 'guide_prev');
    assert.equal(parseVoiceCommand('repeat', guide).type, 'guide_repeat');
    assert.equal(parseVoiceCommand('stop guide', guide).type, 'guide_stop');
  });

  test('Wake phrase preserves the command that follows it', () => {
    assert.deepEqual(matchesWakeWord('Hey Zyon, start live camera'), {
      matched: true,
      trailingCommand: 'start live camera',
    });
    assert.equal(matchesWakeWord('Hi there').matched, false);
  });

  test('Live context stays empty until an actual frame is available', () => {
    assert.equal(buildLiveSceneContextText({
      lastFrame: null, lastAnalyzedAt: null, recentSummaries: [],
    }), '');
  });
});

const observation = {
  description: 'I left my keys on the desk.',
  category: 'belongings',
  source: 'user_confirmed',
  objectLabel: 'keys',
  locationHint: 'on the desk',
};
const display = { largeTextScale: 'xlarge', screenReaderMode: true, reducedMotion: true, highContrastBoost: true };

test('A request to remember produces a reviewable suggestion', () => {
  const suggestion = detectRetainIntent('Remember that I left my keys on the desk.');
  assert.ok(suggestion);
  assert.equal(suggestion.description, observation.description);
  assert.equal(suggestion.objectLabel, observation.objectLabel);
  assert.equal(suggestion.locationHint, observation.locationHint);
  assert.equal(detectRetainIntent('Where are my keys?'), null);
});

test('Retention requires explicit boolean consent', () => {
  for (const userConsent of [undefined, false, 'true', 1, true]) {
    const result = MemoryRetainRequestSchema.safeParse({ ...observation, userConsent });
    assert.equal(result.success, userConsent === true);
  }
});

test('The settings schema accepts accessibility preferences together', () => {
  assert.deepEqual(SettingsUpdateRequestSchema.parse(display), display);
});

describe('Local API and SQLite fallback', { concurrency: false }, () => {
  const originalDirectory = process.cwd();
  const originalFetch = globalThis.fetch;
  const providerEnv = new Map();
  const tempRoot = realpathSync(tmpdir());
  let scratch, db, server, origin;
  let externalAttempts = 0;

  before(async () => {
    // sqlite.ts resolves its database path at module evaluation time. Do not
    // statically import that module or the router above this directory change.
    scratch = mkdtempSync(join(tempRoot, 'zyon-tests-'));
    process.chdir(scratch);
    for (const key of Object.keys(process.env)) {
      if (/^(AICREDITS_|HINDSIGHT_|GEMINI_|VISION_|GOOGLE_API_KEY$)/i.test(key)) {
        providerEnv.set(key, process.env[key]);
        delete process.env[key];
      }
    }

    // The real browser client uses relative URLs. Only this test server may
    // receive a request, including requests made inside provider integrations.
    globalThis.fetch = (path, options) => {
      const url = new URL(path, origin);
      if (!origin || url.origin !== origin) {
        externalAttempts++;
        throw new Error('External requests are disabled in regression tests');
      }
      return originalFetch(url, { ...options, redirect: 'error' });
    };

    const { getDb } = await import('../server/database/sqlite.ts');
    db = getDb();
    const databasePath = db.prepare('PRAGMA database_list').get().file;
    assert.equal(realpathSync(databasePath), realpathSync(join(scratch, 'data', 'contextsight.db')));
    const { apiRouter } = await import('../server/routes/api.ts');
    const app = express();
    app.use(express.json({ limit: '15mb' }));
    app.use('/api', apiRouter);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  });

  // Each scenario starts from the same empty database, even after a failed test.
  beforeEach(() => db.exec('SAVEPOINT scenario'));
  afterEach(() => db.exec('ROLLBACK TO scenario; RELEASE scenario'));
  after(async () => {
    try {
      if (server?.listening) await server[Symbol.asyncDispose]();
      db?.close();
    } finally {
      globalThis.fetch = originalFetch;
      for (const [key, value] of providerEnv) process.env[key] = value;
      process.chdir(originalDirectory);
      if (scratch) {
        const target = realpathSync(scratch);
        assert.equal(dirname(target), tempRoot);
        assert.match(basename(target), /^zyon-tests-[a-z0-9]+$/i);
        rmSync(target, { recursive: true, maxRetries: 3 });
      }
    }
    assert.equal(externalAttempts, 0);
  });

  async function save() {
    return api.retainObservation({ ...observation, userConsent: true });
  }

  // Exercise the real UI client, API route and SQLite store. Only the cloud
  // host is simulated and no Hindsight credentials or network are needed.
  function cloudBank(t) {
    const localFetch = globalThis.fetch;
    const base = 'https://hindsight.invalid';
    const prefix = '/v1/default/banks/original';
    Object.assign(process.env, {
      HINDSIGHT_API_KEY: 'test-only', HINDSIGHT_BASE_URL: base, HINDSIGHT_BANK_ID: 'original',
    });
    const state = { docs: new Set(), deletes: [], reads: [], fail: null };
    globalThis.fetch = async (path, init = {}) => {
      const url = new URL(path, origin);
      if (url.origin !== base) return localFetch(path, init);
      const route = url.pathname;
      assert.equal(init.headers.Authorization, 'Bearer test-only');
      if (route === prefix + '/memories' && init.method === 'POST') {
        const request = JSON.parse(init.body);
        assert.equal(request.async, false);
        const documentId = request.items[0].document_id;
        assert.match(documentId, /^zyon-/);
        state.docs.add(documentId);
        return Response.json({ success: true, bank_id: 'original', items_count: 1, async: false });
      }
      const id = route.split('/').at(-1);
      if (route === prefix + '/documents/' + id && init.method === 'DELETE') {
        state.deletes.push(id);
        if (state.fail === 'connect-once') {
          state.fail = null;
          throw new TypeError('connection timed out before sending');
        }
        if (state.fail === 'lost-reply') {
          state.docs.delete(id);
          throw new TypeError('connection lost after deletion');
        }
        if (state.fail === 'wrong-bank') return Response.json({}, { status: 504 });
        if (state.fail === 'denied') return Response.json({}, { status: 403 });
        if (state.fail === 'network') throw new Error('offline');
        if (state.fail === 'wrong') return Response.json({ success: true, document_id: 'other' });
        if (state.fail === 'empty') return Response.json({});
        if (state.fail === 'absent' || !state.docs.has(id)) return Response.json({}, { status: 404 });
        if (state.fail !== 'still-visible') state.docs.delete(id);
        return Response.json({ success: true, document_id: id, memory_units_deleted: 2 });
      }
      if (route === prefix + '/documents/' + id && init.method === 'GET') {
        state.reads.push(id);
        const bank_id = state.fail === 'wrong-bank' ? 'other' : 'original';
        return Response.json({ id, bank_id }, { status: state.docs.has(id) ? 200 : 404 });
      }
      if (route === prefix + '/memories/list' && init.method === 'GET') {
        const documentId = url.searchParams.get('document_id');
        state.reads.push(documentId);
        if (state.fail === 'connection-once') {
          state.fail = null;
          throw new TypeError('connection failed');
        }
        if (state.fail === 'incomplete-json') {
          state.fail = null;
          return new Response('{"items":[');
        }
        const pending = state.docs.has(documentId) || state.fail === 'pending-facts';
        return Response.json(pending ? { items: [{ document_id: documentId }], total: 1 } : { items: [], total: 0 });
      }
      assert.fail('Unexpected cloud route or bank');
    };
    t.after(() => {
      globalThis.fetch = localFetch;
      for (const key of ['HINDSIGHT_API_KEY', 'HINDSIGHT_BASE_URL', 'HINDSIGHT_BANK_ID']) delete process.env[key];
    });
    return state;
  }

  test('deleting one of two identical observations uses its document and original bank only', async t => {
    const cloud = cloudBank(t);
    const { memory: first } = await save();
    const { memory: second } = await save();
    assert.notEqual(first.hindsightMemoryId, second.hindsightMemoryId);
    process.env.HINDSIGHT_BANK_ID = 'another';
    await api.updateObservation(first.id, { description: 'A changed local description' });
    const result = await api.deleteObservation(first.id);
    assert.ok(result.deleted && result.remoteDeleted);
    assert.deepEqual(cloud.deletes, [first.hindsightMemoryId]);
    assert.deepEqual(cloud.reads, [first.hindsightMemoryId, first.hindsightMemoryId]);
    assert.deepEqual([...cloud.docs], [second.hindsightMemoryId]);
    assert.deepEqual((await api.fetchMemoryHistory()).memories, [second]);
  });

  test('failed or unconfirmed cloud deletions leave the local observation available to retry', async t => {
    const cloud = cloudBank(t);
    const { memory } = await save();
    for (const reason of ['denied', 'network', 'wrong', 'empty', 'still-visible', 'pending-facts']) {
      cloud.fail = reason;
      const response = await fetch('/api/memory/' + memory.id, { method: 'DELETE' });
      assert.equal(response.status, 502, reason);
      assert.match((await response.json()).error, /local observation was kept/i);
      assert.equal((await api.fetchMemoryHistory()).total, 1);
    }
    assert.equal(cloud.docs.size, 0);
    cloud.fail = null;
    assert.equal((await api.deleteObservation(memory.id)).remoteDeleted, true);
    assert.equal((await api.fetchMemoryHistory()).total, 0);
  });

  test('a failed first connection completes on the same click after checking the original document', async t => {
    const cloud = cloudBank(t);
    const { memory } = await save();
    cloud.fail = 'connect-once';
    assert.equal((await api.deleteObservation(memory.id)).remoteDeleted, true);
    assert.deepEqual(cloud.deletes, [memory.hindsightMemoryId, memory.hindsightMemoryId]);
    assert.equal(cloud.docs.size, 0);
    assert.equal((await api.fetchMemoryHistory()).total, 0);
  });

  test('a lost reply after a successful delete is resolved without another delete', async t => {
    const cloud = cloudBank(t);
    const { memory } = await save();
    cloud.fail = 'lost-reply';
    assert.equal((await api.deleteObservation(memory.id)).remoteDeleted, true);
    assert.deepEqual(cloud.deletes, [memory.hindsightMemoryId]);
    assert.deepEqual(cloud.reads, [memory.hindsightMemoryId, memory.hindsightMemoryId]);
    assert.equal((await api.fetchMemoryHistory()).total, 0);
  });

  test('a gateway timeout followed by a mismatched bank does not authorize a retry', async t => {
    const cloud = cloudBank(t);
    const { memory } = await save();
    cloud.fail = 'wrong-bank';
    await assert.rejects(api.deleteObservation(memory.id), /local observation was kept/);
    assert.deepEqual(cloud.deletes, [memory.hindsightMemoryId]);
    assert.equal((await api.fetchMemoryHistory()).total, 1);
  });

  test('a truncated verification response retries just the read', async t => {
    const cloud = cloudBank(t);
    const { memory } = await save();
    cloud.fail = 'incomplete-json';
    assert.equal((await api.deleteObservation(memory.id)).remoteDeleted, true);
    assert.equal(cloud.reads.length, 3);
    assert.deepEqual(cloud.deletes, [memory.hindsightMemoryId]);
  });

  test('a transient verification failure retries the read without repeating the delete', async t => {
    const cloud = cloudBank(t);
    const { memory } = await save();
    cloud.fail = 'connection-once';
    assert.equal((await api.deleteObservation(memory.id)).remoteDeleted, true);
    assert.equal(cloud.reads.length, 3);
    assert.deepEqual(cloud.deletes, [memory.hindsightMemoryId]);
  });

  test('legacy observations keep their local record on a wrong-bank 404 or missing document link', async t => {
    const cloud = cloudBank(t);
    const { memory } = await save();
    db.prepare('UPDATE memories SET hindsight_bank_id = NULL WHERE id = ?').run(memory.id);
    cloud.fail = 'absent';
    await assert.rejects(api.deleteObservation(memory.id), /original Hindsight bank/);
    db.prepare('UPDATE memories SET hindsight_memory_id = NULL WHERE id = ?').run(memory.id);
    await assert.rejects(api.deleteObservation(memory.id), /no linked Hindsight document/);
    assert.equal((await api.fetchMemoryHistory()).total, 1);
    assert.deepEqual(cloud.deletes, [memory.hindsightMemoryId]);
  });

  test('Health reports local storage, no provider and no existing data', async () => {
    const health = await api.fetchHealth();
    assert.equal(health.status, 'ok');
    assert.equal(health.vision.configured, false);
    assert.equal(health.memory.configured, false);
    assert.equal(health.memory.provider, 'sqlite_demo');
    assert.equal(health.memory.mode, 'demo');
    assert.equal(health.memory.savedCount, 0);
    assert.deepEqual(health.storage, { engine: 'sqlite', status: 'connected' });
  });

  test('Zyon introduces itself exactly, even without the vision or memory provider', async () => {
    const health = await api.fetchHealth();
    assert.equal(health.service, 'Zyon');
    assert.equal(health.vision.provider, 'AICredits');
    for (const [question, answer] of [
      ['What is your name?', "I'm Zyon, your personal visual assistant."],
      ['Who are you?', "I'm Zyon, your personal visual assistant. I can help you understand your surroundings, find objects, read text and remember where you left your belongings."],
    ]) {
      const reply = await api.askAssistant({ question, includeMemory: true });
      assert.equal(reply.answer, answer);
      assert.equal(reply.sourceType, 'system');
      assert.deepEqual(reply.recalledMemories, []);
      assert.equal((await api.fetchConversation()).entries.at(-1).content, answer);
    }
  });

  test('Asking to remember opens a consent opportunity without creating a memory', async () => {
    const reply = await api.askAssistant({ question: 'Remember that I left my keys on the desk.' });
    assert.equal(reply.suggestedMemory.description, observation.description);
    assert.equal(reply.answer, 'Would you like me to remember this?');
    assert.equal(reply.sourceType, 'system');
    assert.equal((await api.fetchMemoryHistory()).total, 0);
    assert.equal((await api.fetchConversation()).entries.length, 2);
  });

  test('an unknown location never becomes a proposed fact', async () => {
    const reply = await api.askAssistant({question: 'Remember where I kept my bottle.'});
    assert.equal(reply.suggestedMemory, null);
    assert.match(reply.answer, /show me/i);
    assert.equal((await api.fetchMemoryHistory()).total, 0);
  });

  test('voice provider, volume, language, speaker and speed persist independently', async () => {
    const patch = {speechProvider:'browser', speechVolume:.55, sarvamLanguage:'hi-IN', sarvamSpeaker:'aparna_hi_customer', sarvamRate:1.1};
    await api.updateSettings(patch);
    const {settings} = await api.fetchSettings();
    for (const [key, value] of Object.entries(patch)) assert.equal(settings[key], value);
    await assert.rejects(api.updateSettings({speechVolume:3}), /speechVolume/);
  });

  test('The server refuses missing and declined consent without any write', async () => {
    await assert.rejects(api.retainObservation(observation), /userConsent/);
    await assert.rejects(api.retainObservation({ ...observation, userConsent: false }), /consent/i);
    assert.equal((await api.fetchMemoryHistory()).total, 0);
    assert.deepEqual((await api.fetchConversation()).entries, []);
  });

  test('A confirmed observation supports search, edit, filters and deletion', async () => {
    const { mode, memory } = await save();
    assert.equal(mode, 'demo');
    assert.equal(memory.provider, 'sqlite_demo');
    assert.ok(Number.isFinite(Date.parse(memory.createdAt)));
    const matching = await api.fetchMemoryHistory({ search: 'KEYS', category: 'belongings', source: 'user_confirmed' });
    assert.deepEqual(matching.memories, [memory]);
    assert.equal((await api.fetchMemoryHistory({ category: 'signage' })).total, 0);
    assert.equal((await api.fetchMemoryHistory({ source: 'ai_observed' })).total, 0);
    await assert.rejects(api.updateObservation(memory.id, { description: ' ' }), /description/i);
    const patch = { description: 'I moved the keys to the shelf.', locationHint: 'on the shelf' };
    const updated = await api.updateObservation(memory.id, patch);
    assert.equal(updated.memory.createdAt, memory.createdAt);
    assert.equal(updated.memory.description, patch.description);
    assert.equal((await api.fetchMemoryHistory({ search: 'desk' })).total, 0);
    assert.deepEqual((await api.fetchMemoryHistory({ search: 'shelf' })).memories, [updated.memory]);
    const result = await api.deleteObservation(memory.id);
    assert.equal(result.deleted, true);
    assert.equal(result.remoteDeleted, false);
    assert.equal((await api.fetchHealth()).memory.savedCount, 0);
    await assert.rejects(api.deleteObservation(memory.id), /not found/i);
  });

  test('Recall labels earlier evidence and keeps references separate from chat history', async () => {
    const { memory } = await save();
    const question = 'Where did I leave my keys?';
    const recall = await api.recallObservations(question, 1);
    assert.equal(recall.results[0].memory.id, memory.id);
    assert.equal(recall.results[0].matchedFrom, 'sqlite_demo');
    const reply = await api.askAssistant({ question });
    assert.equal(reply.sourceType, 'memory');
    assert.equal(reply.recalledMemories[0].id, memory.id);
    assert.match(reply.answer, /desk/);
    assert.match(reply.answer, /cannot confirm/i);
    const { entries } = await api.fetchConversation();
    assert.ok(entries.some(entry => entry.content === reply.answer && entry.memoryRefs[0]?.id === memory.id));
    await api.clearConversation();
    assert.deepEqual((await api.fetchConversation()).entries, []);
    assert.equal((await api.fetchMemoryHistory()).total, 1);
  });

  test('a direct wake request recalls a saved backpack observation through the API', async () => {
    const { memory } = await api.retainObservation({
      ...observation, description: 'I left my backpack beside the front desk.',
      objectLabel: 'backpack', locationHint: 'beside the front desk', userConsent: true,
    });
    const command = matchesWakeWord('Hey Zyon, where is my backpack?');
    const intent = parseVoiceCommand(command.trailingCommand);
    assert.equal(intent.type, 'recall');
    const reply = await api.askAssistant({ question: intent.query, includeMemory: needsLiveMemory(intent, []) });
    assert.equal(reply.sourceType, 'memory');
    assert.equal(reply.recalledMemories[0].id, memory.id);
    assert.match(reply.answer, /beside the front desk/i);
  });

  test('Missing memories and unavailable AI do not produce invented observations', async () => {
    const reply = await api.askAssistant({ question: 'Where did I leave my keys?' });
    assert.deepEqual(reply.recalledMemories, []);
    assert.equal(reply.suggestedMemory, null);
    assert.match(reply.answer, /do not have a saved observation/i);
    const empty = await api.recallObservations('keys');
    assert.deepEqual(empty.results, []);
    await assert.rejects(api.askAssistant({ question: '  ' }), /question/i);
  });

  test('Accessibility changes persist and invalid updates leave them intact', async () => {
    const initial = await api.fetchSettings();
    const patch = { ...display, liveAnnouncementMode: 'off', liveSampleIntervalSec: 10 };
    await api.updateSettings(patch);
    await assert.rejects(api.updateSettings({ speechRate: 5 }), /speechRate/);
    const updated = await api.fetchSettings();
    assert.deepEqual(updated.settings, { ...initial.settings, ...patch });
    assert.equal(updated.visionConfigured, false);
  });

  test('Image analysis, chat, live frames and comparison surface missing credentials', async () => {
    const image = readFileSync(new URL('..' + SAMPLE_CLASSROOM_AFTER_URL, import.meta.url));
    const imageBase64 = 'data:image/jpeg;base64,' + image.toString('base64');
    const missingKey = /AICREDITS_API_KEY is not configured/;
    await assert.rejects(api.analyzeImage({ imageBase64 }), missingKey);
    await assert.rejects(api.analyzeLiveFrame({ imageBase64 }), missingKey);
    await assert.rejects(api.askAssistant({ imageBase64, question: 'What can you see?' }), missingKey);
    assert.deepEqual((await api.fetchConversation()).entries, []);
    const current = { currentImageBase64: imageBase64 };
    await assert.rejects(api.compareObservation(current), /previous observation/i);
    await assert.rejects(api.compareObservation({ ...current, memoryId: 'missing' }), /not found/i);
    const { memory } = await save();
    await assert.rejects(api.compareObservation({ ...current, memoryId: memory.id }), missingKey);
    await assert.rejects(api.compareObservation({ ...current, previousObservation: observation.description }), missingKey);
  });
});
