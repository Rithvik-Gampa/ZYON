import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchHealth } from '../src/services/api.ts';

test('a successful SPA response cannot be used as API health', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>Home</html>'));
  await assert.rejects(fetchHealth(), /could not reach its API/);
});

test('a non-JSON upload error still tells the user how to recover', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response('Request too large', { status: 413 }));
  await assert.rejects(fetchHealth(), /smaller image/);
});

test('the client preserves a valid error message from the API', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: 'Try again later.' }, { status: 503 }));
  await assert.rejects(fetchHealth(), /Try again later/);
});
