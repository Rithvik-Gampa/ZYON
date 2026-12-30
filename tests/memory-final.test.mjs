import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import express from 'express';
import { SAMPLE_CLASSROOM_AFTER_URL } from '../src/types.ts';

test('consented cloud memory is searchable and compared as historical evidence (mock providers)', async () => {
  const cwd = process.cwd();
  const temp = realpathSync(tmpdir());
  const work = mkdtempSync(join(temp, 'zyon-compare-'));
  const originalFetch = globalThis.fetch;
  const env = process.env;
  const note = 'A blue backpack was beside the front desk.';
  const remoteNote = { id: 'test-notebook', text: 'A notebook was on the shelf.', timestamp: '2025-09-01T08:00:00Z' };
  const photo = 'data:image/jpeg;base64,' + readFileSync(join(cwd, SAMPLE_CLASSROOM_AFTER_URL)).toString('base64');
  let db, server, document;
  const calls = [];
  try {
    process.chdir(work);
    process.env = {
      ...env, VERCEL: '', HINDSIGHT_BASE_URL: 'https://memory.invalid',
      HINDSIGHT_API_KEY: 'test-only', HINDSIGHT_BANK_ID: 'isolated',
      AICREDITS_BASE_URL: 'https://vision.invalid', AICREDITS_API_KEY: 'test-only',
    };
    globalThis.fetch = async (url, init) => {
      assert.equal(init.method, 'POST');
      assert.equal(init.headers.Authorization, 'Bearer test-only');
      const body = JSON.parse(init.body);
      calls.push(url);
      const memories = 'https://memory.invalid/v1/default/banks/isolated/memories';
      if (url === memories) {
        document = body.items[0];
        if (document.content === 'Unconfirmed observation') {
          return Response.json({ success: true, async: false, bank_id: 'wrong-bank' });
        }
        assert.equal(document.content, note);
        return Response.json({ success: true, async: false, bank_id: 'isolated' });
      }
      if (url === memories + '/recall') {
        if (body.query === 'notebook') return Response.json({ results: [remoteNote] });
        assert.equal(body.query, 'backpack');
        return Response.json({ results: [{ text: document.content, id: document.document_id }] });
      }
      assert.equal(url, 'https://vision.invalid/chat/completions');
      const parts = body.messages.find(item => item.role === 'user').content;
      assert.ok(parts.some(part => part.text?.includes(note)));
      assert.ok(parts.some(part => part.image_url?.url === photo));
      const content = JSON.stringify({ currentObservation: 'Backpack by a student chair.', changeStatus: 'possible_change' });
      return Response.json({ choices: [{ message: { content } }] });
    };
    db = (await import('../server/database/sqlite.ts')).getDb();
    assert.equal(realpathSync(db.prepare('PRAGMA database_list').get().file), realpathSync(join(work, 'data', 'contextsight.db')));
    const { apiRouter } = await import('../server/routes/api.ts');
    const app = express().use(express.json({ limit: '15mb' })).use('/api', apiRouter);
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const request = async (path, data, status = 200) => {
      const response = await originalFetch('http://127.0.0.1:' + server.address().port + '/api/memory/' + path, {
        method: data ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data), redirect: 'error',
      });
      assert.equal(response.status, status);
      return response.json();
    };
    await request('retain', { description: note, userConsent: false }, 400);
    assert.equal(calls.length, 0);
    await request('retain', { description: 'Unconfirmed observation', userConsent: true }, 502);
    assert.deepEqual((await request('history')).memories, []);
    const { memory } = await request('retain', { description: note, userConsent: true }, 201);
    assert.equal(memory.provider, 'hindsight');
    assert.equal(memory.hindsightMemoryId, document.document_id);
    assert.deepEqual((await request('history?search=backpack')).memories, [memory]);
    const recall = await request('recall', { query: 'backpack' });
    assert.equal(recall.results.length, 1);
    assert.equal(recall.results[0].memory.id, memory.id);
    assert.match(recall.answer, /cannot confirm/i);
    const cloudOnly = await request('recall', { query: 'notebook' });
    assert.equal(cloudOnly.results[0].memory.description, remoteNote.text);
    assert.equal(cloudOnly.results[0].memory.createdAt, remoteNote.timestamp);
    assert.equal(cloudOnly.results[0].matchedFrom, 'hindsight');
    const comparison = await request('compare', { memoryId: memory.id, currentImageBase64: photo });
    assert.equal(comparison.previousObservation, note);
    assert.equal(comparison.comparison.currentObservation, 'Backpack by a student chair.');
    assert.equal(comparison.comparison.changeStatus, 'possible_change');
    assert.ok(comparison.comparison.identityCaution);
    assert.equal(calls.length, 5);
    assert.deepEqual((await request('history')).memories, [memory]);
  } finally {
    globalThis.fetch = originalFetch;
    process.env = env;
    if (server?.listening) await server[Symbol.asyncDispose]();
    db?.close();
    process.chdir(cwd);
    const target = realpathSync(work);
    assert.equal(dirname(target), temp);
    assert.match(basename(target), /^zyon-compare-[a-z0-9]+$/i);
    rmSync(target, { recursive: true, maxRetries: 3 });
  }
});
