import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('Kylin builds include one opt-in upstream Computer Use entry and its X11 provider', () => {
  assert.match(source('scripts/build.ts'), /cua-kylin\.patch\.yml/);
  const patch = source('src/runtime/cua-kylin.patch.yml');
  assert.equal((patch.match(/id: ui-cua\b/g) ?? []).length, 1);
  assert.match(patch, /@deepseek-ai\/dsh-cua\/runtime-group/);
  assert.match(patch, /cua-x11.mjs['"]?\s+inject: \[cuaEnabled\]/);
  assert.doesNotMatch(patch, /cua-macos|cua-windows|app-cast|frame-forwarding|cua-animations|enabled: true|agentPreset:/);
});

test('Kylin helper denies capture and actions without a local X11 desktop', { skip: process.platform === 'win32' }, () => {
  const helper = fileURLToPath(new URL('../src/runtime/cua-x11.py', import.meta.url));
  const input = ['permissionStatus', 'listApps', 'screenshot', 'pressKey']
    .map(method => JSON.stringify({ id: method, method, params: {} })).join('\n') + '\n';
  for (const display of ['', 'remote:1', ':1']) {
    const proc = spawnSync('python3', ['-I', '-B', helper], {
      input, encoding: 'utf8',
      env: { PATH: process.env.PATH, DISPLAY: display, XDG_SESSION_TYPE: display === ':1' ? 'wayland' : 'x11' },
    });
    assert.equal(proc.status, 0, proc.stderr);
    const replies = proc.stdout.trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies.length, 4);
    assert.equal(replies[0].result.platform, 'linux');
    assert.equal(replies[0].result.captureAvailable, false);
    for (const row of replies.slice(1)) assert.equal(row.error.code, 'X11_UNAVAILABLE');
  }
});
