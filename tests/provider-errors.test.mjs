import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { after, before, mock, test } from 'node:test';
import { SAMPLE_CLASSROOM_AFTER_URL } from '../src/types.ts';

const marker = 'PRIVATE-MOCK-DIAGNOSTIC';
const imageBase64 = 'data:image/jpeg;base64,' +
  readFileSync(new URL('..' + SAMPLE_CLASSROOM_AFTER_URL, import.meta.url)).toString('base64');
const env = process.env;
const temp = realpathSync(tmpdir());
let work, db, apiRouter;

before(async () => {
  work = mkdtempSync(join(temp, 'zyon-errors-'));
  process.env = {
    ...env, VERCEL: '', HINDSIGHT_BASE_URL: 'https://memory.invalid',
    HINDSIGHT_API_KEY: 'test-only', HINDSIGHT_BANK_ID: 'isolated',
    AICREDITS_BASE_URL: 'https://vision.invalid', AICREDITS_API_KEY: 'test-only',
  };
  // sqlite.ts resolves its directory at import. Keep the OS working directory
  // unchanged so child tooling cannot hold the scratch directory open on Windows.
  const cwd = mock.method(process, 'cwd', () => work);
  try {
    db = (await import('../server/database/sqlite.ts')).getDb();
  } finally {
    cwd.mock.restore();
  }
  assert.equal(realpathSync(db.prepare('PRAGMA database_list').get().file), realpathSync(join(work, 'data', 'contextsight.db')));
  ({ apiRouter } = await import('../server/routes/api.ts'));
});

after(() => {
  db?.close();
  process.env = env;
  if (!work) return;
  const target = realpathSync(work);
  assert.equal(dirname(target), temp);
  assert.match(basename(target), /^zyon-errors-[a-z0-9]+$/i);
  rmSync(target, { recursive: true, maxRetries: 3 });
});

// Dispatch through the real Express router in memory. No socket or provider
// connection is opened, even for the retries and transport error scenarios.
async function post(url, body) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(data) { resolve({ status: this.statusCode, data }); },
    };
    apiRouter({ url, method: 'POST', headers: {}, body }, res, reject);
  });
}

async function rejected(url, body, expected) {
  const response = await post(url, body);
  assert.equal(response.status, 502);
  assert.deepEqual(Object.keys(response.data), ['error']);
  assert.doesNotMatch(response.data.error, /PRIVATE-MOCK-DIAGNOSTIC|test-only|\.invalid/);
  assert.match(response.data.error, expected);
}

for (const [status, expected] of [
  [401, /authentication/i], [403, /authentication/i], [402, /balance/i],
  [429, /rate limit/i], [413, /smaller/i], [504, /timed out/i], [500, /unavailable/i],
]) {
  test(`vision HTTP ${status} gives local recovery guidance and discards upstream diagnostics`, async t => {
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ error: { message: marker }, message: marker }, { status }));
    await rejected('/vision/analyze', { imageBase64 }, expected);
  });
}

test('transport and timeout failures never echo a provider address or request', async t => {
  let failure = new TypeError('https://vision.invalid/' + marker);
  t.mock.method(globalThis, 'fetch', async () => { throw failure; });
  await rejected('/vision/ask', { question: 'What is visible here?', imageBase64, includeMemory: false }, /unavailable/i);
  failure = new DOMException(marker, 'AbortError');
  await rejected('/vision/live-frame', { imageBase64 }, /timed out/i);
});

test('malformed provider and structured model JSON never leak parser excerpts', async t => {
  let reply = () => new Response(marker);
  t.mock.method(globalThis, 'fetch', async () => reply());
  await rejected('/memory/compare', { previousObservation: 'The desk was empty.', currentImageBase64: imageBase64 }, /incomplete/i);
  reply = () => Response.json({ choices: [{ message: { content: marker } }] });
  await rejected('/vision/ask', { question: 'Remember where the bag is.', imageBase64 }, /incomplete/i);
  reply = () => Response.json({ error: { message: marker }, choices: [{ message: { content: marker } }] });
  await rejected('/vision/ask', { question: 'What can you see?', imageBase64, includeMemory: false }, /incomplete/i);
});

test('memory errors do not expose Hindsight responses or confuse them with vision failures', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(marker, { status: 403 }));
  await rejected('/memory/retain', { description: 'Sample desk', userConsent: true }, /confirm the save/i);
  await rejected('/memory/recall', { query: 'desk' }, /retrieve your memories/i);
  await rejected('/vision/ask', { question: 'Where did I leave my keys?', includeMemory: true }, /retrieve your memories/i);
});

test('a failed memory lookup leaves current image questions available with an explicit warning', async t => {
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith('https://memory.invalid/')) return new Response(marker, { status: 503 });
    assert.equal(url, 'https://vision.invalid/chat/completions');
    assert.doesNotMatch(init.body, /stale note/);
    return Response.json({ choices: [{ message: { content: 'A blue bag is visible.' } }] });
  });
  const { status, data } = await post('/vision/ask', {
    question: 'What is visible now?', imageBase64, includeMemory: true,
    conversationHistory: [{ role: 'user', content: 'stale note' }],
  });
  assert.equal(status, 200);
  assert.equal(data.sourceType, 'vision');
  assert.deepEqual(data.recalledMemories, []);
  assert.match(data.answer, /couldn't check saved memories.*blue bag/);
});
