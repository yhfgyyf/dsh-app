import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { extractFile } from '@electron/asar';
import { verifyAppCastHelper } from '../vendor/harness-desktop/apps/desktop/scripts/verify-app-cast-helper.ts';
import { verifyWindowsCuaHelper } from '../vendor/harness-desktop/apps/desktop/scripts/verify-windows-cua-helper.ts';
import { verifySharedTextureAddons } from '../vendor/harness-desktop/apps/desktop/scripts/verify-shared-texture.mjs';
import { runtimeManifest } from './runtime-manifest.ts';
const [installed, packaged] = process.argv.slice(2);
if (!installed || !packaged) throw new Error('Expected installed and packaged directories');
assert.deepEqual(await readFile(join(installed, 'resources/app.asar')), await readFile(join(packaged, 'resources/app.asar')));
for (const path of ['dist/renderer/content-find/index.html', 'dist/content-find-preload/index.cjs', 'dist/renderer/ask/index.html', 'dist/ask-preload/index.cjs']) {
  assert.deepEqual(extractFile(join(installed, 'resources/app.asar'), normalize(path)), await readFile(new URL('../' + path, import.meta.url)));
}
assert.doesNotMatch(extractFile(join(installed, 'resources/app.asar'), join('dist', 'renderer', 'theme.css')).toString(), /\.desktop-content-find-scope|\.desktop-content-find\s*\{/);
assert.deepEqual(await runtimeManifest(join(installed, 'resources/runtime')), await runtimeManifest(join(packaged, 'resources/runtime')));
const runtime = join(installed, 'resources/runtime');
assert.match(extractFile(join(installed, 'resources/app.asar'), join('dist', 'main', 'index.cjs')).toString(), /setOverlayIcon/);
for (const name of ['app/task-notifications.ts', 'node_modules/dsh-desktop-surface/task-notifications.js']) assert.equal(existsSync(join(runtime, name)), true, name);
assert.deepEqual(JSON.parse(await readFile(join(runtime, 'local-plugins/package.json'), 'utf8')), { private: true });
assert.deepEqual(await readdir(join(runtime, 'local-plugins')), ['package.json']);
for (const name of ['dsh-p2p-collab', 'dsh-ask-dsh', 'dsh-side-chat', 'dsh-sim', 'dsh-context', 'dsh-orchestrator', 'dsh-univer-office', 'dsh-open-artifact', 'dsh-read-aloud-local', '@deepseek-ai/dsh-subagent-codex']) {
  for (const folder of ['node_modules', 'plugins']) assert.equal(existsSync(join(runtime, folder, name)), false, name);
}
assert.equal(JSON.parse(await readFile(join(runtime, 'package.json'), 'utf8')).dependencies?.['dsh-p2p-collab'], undefined);
const pins = JSON.parse(await readFile(new URL('../runtime/dependencies.json', import.meta.url), 'utf8'));
const modules = join(runtime, 'node_modules/@deepseek-ai');
for (const name of ['dsh', 'dsh-cua', 'dsh-cua-windows', 'dsh-cua-animations', 'dsh-app-cast', 'dsh-host-directory-picker-auto']) {
  assert.equal(JSON.parse(await readFile(join(modules, name, 'package.json'), 'utf8')).version, pins.dsh);
}
assert.equal(existsSync(join(runtime, 'computer-use')), false, 'Legacy Computer Use still installed');
verifyWindowsCuaHelper(runtime, 'x64');
verifyAppCastHelper(runtime, 'x64', JSON.parse(await readFile(join(modules, 'libreoffice-kit/package.json'), 'utf8')).version);
await verifySharedTextureAddons(runtime, { platform: 'win32', arch: 'x64' });
assert.ok(existsSync(join(modules, 'dsh-cua-animations/native/bin/win32-x64/dsh-cua-animator.exe')));
assert.match(execFileSync(join(installed, 'resources/runtime/bin/node.exe'), ['--version'], { encoding: 'utf8', env: { ...process.env, PATH: process.env.SystemRoot ?? 'C:\\Windows' } }), /^v24\./);
console.log('Installed Windows app and runtime verified.');
