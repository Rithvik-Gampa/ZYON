import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('local server protects user files and returns safe JSON errors', { timeout: 25000 }, async () => {
  const root = tmpdir();
  const cwd = mkdtempSync(join(root, 'zyon-http-'));
  mkdirSync(join(cwd, 'dist', 'data'), { recursive: true });
  writeFileSync(join(cwd, 'dist', 'index.html'), 'app-shell');
  writeFileSync(join(cwd, 'dist', 'data', 'sample.db'), 'private fixture');
  const entry = fileURLToPath(new URL('../server.ts', import.meta.url));
  const child = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), entry], {
    cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NODE_ENV: 'production', PORT: '0', VERCEL: '',
      AICREDITS_API_KEY: '', HINDSIGHT_API_KEY: '', SARVAM_API_KEY: '' },
  });
  const exited = once(child, 'exit');
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Local startup timed out')), 12000);
      child.stdout.on('data', chunk => {
        const match = /localhost:(\d+)/.exec(String(chunk));
        if (match) { clearTimeout(timer); resolve(Number(match[1])); }
      });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Local server exited')); });
    });
    const base = 'http://127.0.0.1:' + port;
    const request = (path, options) => fetch(base + path, { ...options, redirect: 'error' });
    const ok = await request('/api/health');
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get('cache-control'), /no-store/);
    assert.equal(await (await request('/')).text(), 'app-shell');
    for (const path of ['/data/sample.db', '/.env', '/.env.local', '/.git/config', '/sample.sqlite3']) {
      assert.equal((await request(path)).status, 404);
    }
    assert.equal((await request('/api/health', { headers: { origin: 'https://example.invalid' } })).status, 403);
    const post = (path, body) => request(path, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body,
    });
    const malformed = await post('/api/vision/ask', '{"private fixture"');
    assert.equal(malformed.status, 400);
    assert.equal((await malformed.json()).error, 'Invalid JSON request body.');
    const large = await post('/api/tts', JSON.stringify({ text: 'a'.repeat(8192) }));
    assert.equal(large.status, 413);
    assert.match((await large.json()).error, /shorter message/);
  } finally {
    child.kill();
    await exited;
    if (dirname(cwd) === root && basename(cwd).startsWith('zyon-http-')) {
      rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
