import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { kylinRecovery } from '../src/main/kylin-recovery.ts';

test('Kylin recovery coalesces overlapping setup loads and handles a closed window', async () => {
  const recovery = kylinRecovery('');
  let loads = 0;
  const window = { isDestroyed: () => false, async loadURL() { loads++; } };
  await Promise.all([recovery.load(window, 'setup'), recovery.load(window, 'setup')]);
  assert.equal(loads, 1);
  await recovery.load(window, 'setup');
  assert.equal(loads, 2);
  window.isDestroyed = () => true;
  await recovery.load(window, 'setup');
  assert.equal(loads, 2);
});

test('Kylin bounds recovery attempts and records only local process metadata', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-recovery-'));
  try {
    const recovery = kylinRecovery(home);
    let attempts = 0;
    const window = { isDestroyed: () => false, async loadURL() { attempts++; throw new Error('private text'); } };
    await recovery.load(window, 'private URL');
    assert.equal(attempts, 2);
    recovery.record('renderer-exit', 1, 'oom');
    recovery.record('core-exit', null, 'SIGKILL');
    recovery.record('core-exit', 2, 'private data');
    const log = await readFile(join(home, 'kylin-process.jsonl'), 'utf8');
    assert.doesNotMatch(log, /private/);
    assert.deepEqual(log.trim().split('\n').map(line => JSON.parse(line).reason), [undefined, 'oom', 'SIGKILL', undefined]);
  } finally { await rm(home, { recursive: true, force: true }); }
});
