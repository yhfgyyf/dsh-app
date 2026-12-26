import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readdir, readFile, rm, symlink } from 'node:fs/promises';
import { join, parse } from 'node:path';

/** Operates only on the private packaging copy, before code signing. */
export async function slimDesktopRuntime(runtime: string, platform: 'darwin' | 'win32', arch: string) {
  // Apply the same session recovery and voice guards to each staged desktop copy.
  const { patchKylinPtc } = await import(new URL('./kylin/ptc-compat.mjs', import.meta.url).href);
  const { patchKylinVoice } = await import(new URL('./kylin/voice-input.mjs', import.meta.url).href);
  patchKylinPtc(runtime);
  patchKylinVoice(runtime);
  const modules = join(runtime, 'node_modules');
  const resolve = createRequire(join(runtime, 'package.json'));
  const office = await import(pathToFileURL(resolve.resolve('@deepseek-ai/libreoffice-kit')).href);
  const discoverNative = async () => {
    const engine = await office.discoverRuntime();
    assert.equal(engine.backend, 'native', 'A local native Office engine is required');
  };
  await discoverNative();
  await rm(join(modules, '@deepseek-ai/libreoffice-kit-wasm'), { recursive: true, force: true });
  await discoverNative();

  if (platform === 'darwin') {
    const helpers = join(modules, '@deepseek-ai/dsh-cua-macos/native/bin');
    for (const target of await readdir(helpers)) {
      if (target !== 'darwin-' + arch) await rm(join(helpers, target), { recursive: true });
    }
    const bins = join(runtime, 'dependencies/python/bin');
    const interpreter = await readFile(join(bins, 'python3.12'));
    for (const alias of ['python', 'python3']) {
      const path = join(bins, alias);
      assert.ok((await readFile(path)).equals(interpreter), 'Unexpected Python interpreter at ' + path);
      await rm(path);
      await symlink('python3.12', path);
    }
  }
  const prebuilds = join(modules, 'node-pty/prebuilds');
  for (const target of await readdir(prebuilds)) {
    if (target !== platform + '-' + arch) await rm(join(prebuilds, target), { recursive: true });
  }

  const settings = join(modules, '@deepseek-ai/dsh-client-ui-settings-account');
  const builtAssets = join(settings, 'lib/assets');
  const shipped = await readdir(builtAssets);
  const client = await readFile(join(settings, 'lib/client.js'), 'utf8');
  const originals = join(settings, 'src/client/assets');
  for (const file of await readdir(originals).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  })) {
    const { name, ext } = parse(file);
    const matches = shipped.filter(asset => asset.startsWith(name + '-') && asset.endsWith(ext) &&
      /^[a-f0-9]+$/.test(asset.slice(name.length + 1, -ext.length)) && client.includes(asset));
    if (matches.length !== 1) continue;
    const original = join(originals, file);
    if ((await readFile(original)).equals(await readFile(join(builtAssets, matches[0])))) await rm(original);
  }

  async function removeMaps(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await removeMaps(path);
      else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|css)\.map$/.test(entry.name)) await rm(path);
    }
  }
  await removeMaps(runtime);
}
