import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

test('a fresh application process can reopen memory, history and voice preferences', () => {
  const parent = realpathSync(tmpdir());
  const folder = mkdtempSync(join(parent, 'zyon-restart-'));
  const store = new URL('../server/database/sqlite.ts', import.meta.url).href;
  const run = action => execFileSync(process.execPath, [
    '--import', 'tsx', '--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import { dirname } from 'node:path';
      import { realpathSync } from 'node:fs';
      process.chdir(${JSON.stringify(folder)});
      const store = await import(${JSON.stringify(store)});
      const db = store.getDb();
      const file = db.prepare('PRAGMA database_list').get().file;
      assert.equal(realpathSync(dirname(dirname(file))), realpathSync(process.cwd()));
      ${action}
      db.close();
    `,
  ], { encoding: 'utf8' });

  try {
    run(`
      store.saveStoredSettings({ wakeWordEnabled: true, speechRate: 1.15, hindsightBankId: 'existing-bank' });
      store.createMemoryRow({ id: 'prior', description: 'Backpack by the desk', category: 'belongings',
        source: 'user_confirmed', provider: 'hindsight', hindsightMemoryId: 'existing-document', hindsightBankId: 'existing-bank' });
      store.addConversationEntry({ role: 'user', content: 'Where is my backpack?', sourceType: 'memory' });
    `);
    run(`
      const settings = store.getStoredSettings();
      assert.equal(settings.wakeWordEnabled, true);
      assert.equal(settings.speechRate, 1.15);
      assert.equal(settings.hindsightBankId, 'existing-bank');
      const memory = store.getMemoryById('prior');
      assert.equal(memory.description, 'Backpack by the desk');
      assert.equal(memory.hindsightMemoryId, 'existing-document');
      assert.equal(store.listConversationEntries()[0].content, 'Where is my backpack?');
    `);
  } finally {
    const target = realpathSync(folder);
    assert.equal(dirname(target), parent);
    assert.match(basename(target), /^zyon-restart-[a-z0-9]+$/i);
    rmSync(target, { recursive: true, maxRetries: 3 });
  }
});
