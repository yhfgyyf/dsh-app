import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const runtime = fileURLToPath(new URL('../.runtime/', import.meta.url));
const anchor = join(runtime, 'package.json');
const boot = 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js';
const voice = '@deepseek-ai/dsh-experimental-voice-input-bundle';
const surface = 'dsh-desktop-surface';
const ids = ['speech-to-text', 'speech-to-text-sensevoice', 'api-speech-to-text', 'ui-voice-input', 'speech-to-text-deepseek'];

test('Kylin startup and settings reload share one registration for each voice component', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kylin-voice-'));
  try {
    const root = join(dir, 'test'), profile = join(dir, 'desktop');
    await mkdir(profile);
    await mkdir(dirname(join(root, boot)), { recursive: true });
    await symlink(join(runtime, 'node_modules'), join(dir, 'node_modules'), 'junction');
    const metadata = 'node_modules/@deepseek-ai/dsh-app-boot/package.json';
    await copyFile(join(runtime, metadata), join(root, metadata));
    await copyFile(join(runtime, boot), join(root, boot));
    const manifest = join(profile, 'package.json');
    const patchPath = join(profile, 'cordis.patch.yml');
    const settings = '- id: speech-to-text\n  config: { defaultProvider: sensevoice-local, language: zh }\n';
    await writeFile(patchPath, settings);
    const context = { name: 'desktop', dir: profile, home: dir, patchPath, installAnchor: anchor, overlayPaths: [] };
    const counts = (patches: any[]) => {
      const rows = patches.flatMap(patch => patch.insert ?? []);
      return ids.map(id => rows.filter(row => row.id === id).length);
    };
    const original = await import(pathToFileURL(join(runtime, boot)).href);
    await writeFile(manifest, JSON.stringify({ dsh: { profile: { bundles: [surface, voice] } } }));
    assert.deepEqual(counts(original.readProfilePatches('dsh', context)), [2, 2, 2, 2, 1]);
    const { patchKylinVoice } = await import(new URL('../scripts/kylin/voice-input.mjs', import.meta.url).href);
    patchKylinVoice(root);
    const loader = await import(pathToFileURL(join(root, boot)).href);
    for (const bundles of [[surface, voice], [voice, surface], [surface], [voice]]) {
      const before = JSON.stringify({ private: true, dsh: { profile: { bundles } } });
      await writeFile(manifest, before);
      const initial = loader.loadProfileDirectory('dsh-desktop', profile, anchor);
      assert.deepEqual(initial.skippedBundles, []);
      const startup = loader.readProfilePatches('dsh-desktop', context, initial);
      assert.deepEqual(counts(startup), [1, 1, 1, 1, bundles.includes(voice) ? 1 : 0]);
      assert.deepEqual(loader.readProfilePatches('dsh', context), startup);
      const speech = startup.flatMap((patch: any) => patch.insert ?? []).find((row: any) => row.id === 'speech-to-text');
      assert.equal(speech.config.defaultProvider, bundles.includes(surface) ? 'sensevoice-local' : 'auto');
      assert.ok(startup.some((patch: any) => patch.id === 'speech-to-text' && patch.config.language === 'zh'));
      assert.equal(await readFile(manifest, 'utf8'), before);
      assert.equal(await readFile(patchPath, 'utf8'), settings);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
