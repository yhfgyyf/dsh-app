import { build } from 'vite';
import { createHash } from 'node:crypto';
import { builtinModules, stripTypeScriptTypes } from 'node:module';
import { copyFile, mkdir, cp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCollabPlugin } from './build-collab-plugin.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const kylinBuild = process.argv.includes('--kylin-abi1');
const nodeTarget = kylinBuild ? 'node20' : 'node24';
const chromiumTarget = kylinBuild ? 'chrome126' : 'chrome148';
const nativeExternals = ['electron', ...builtinModules, ...builtinModules.map((name) => `node:${name}`)];
const auditInstaller = await import(new URL('install-audit-compat.mjs', import.meta.url).href);
await auditInstaller.applyAuditCompat({ nodeModules: resolve(root, '.runtime/node_modules'), pluginRoot: resolve(root, '.runtime/node_modules/dsh-audit-mode'), backupHome: resolve(root, '.build-runtime') });
const artifactInstaller = await import(new URL('install-artifact-links.mjs', import.meta.url).href);
await artifactInstaller.applyArtifactLinks();
const sidebarInstaller = await import(new URL('install-sidebar-autoclose.mjs', import.meta.url).href);
await sidebarInstaller.applySidebarAutoclose();
const marketplaceInstaller = await import(new URL('install-plugin-marketplace.mjs', import.meta.url).href);
await marketplaceInstaller.applyPluginMarketplace();
const progressiveImageInstaller = await import(new URL('install-progressive-images.mjs', import.meta.url).href);
await progressiveImageInstaller.applyProgressiveImages();
const workspaceInstaller = await import(new URL('install-workspace-dependencies.mjs', import.meta.url).href);
await workspaceInstaller.applyWorkspaceDependencies();

for (const entry of ['main', 'preload', 'updater', 'whale-preload', 'content-find-preload', 'ask-preload']) {
  await build({ configFile: false, root, build: { outDir: resolve(root, 'dist', entry), target: nodeTarget, lib: { entry: resolve(root, 'src', entry, 'index.ts'), formats: ['cjs'], fileName: () => 'index.cjs' }, rolldownOptions: { external: nativeExternals } } });
}

// Office parsers run in an opaque sandboxed frame, with no DSH preload or network.
const frameBuild = await build({ configFile: false, root, define: { 'process.env.NODE_ENV': JSON.stringify('production') }, build: {
  write: false, target: chromiumTarget, minify: true,
  lib: { entry: resolve(root, 'src/renderer/office-frame/index.ts'), name: 'DSHOfficePreview', formats: ['iife'] },
  rolldownOptions: { output: { codeSplitting: false } },
} });
const frameOutput = Array.isArray(frameBuild) ? frameBuild[0] : frameBuild;
if (!('output' in frameOutput)) throw new Error('Office preview build returned no output.');
const frameScript = frameOutput.output.find(item => item.type === 'chunk' && item.isEntry);
if (!frameScript || frameScript.type !== 'chunk') throw new Error('Office preview entry script is missing.');

const pluginBuild = await build({
  configFile: false,
  root,
  define: { __DSH_OFFICE_FRAME_SCRIPT__: JSON.stringify(frameScript.code) },
  build: {
    outDir: resolve(root, 'dist/renderer'),
    target: chromiumTarget,
    emptyOutDir: true,
    lib: { entry: resolve(root, 'src/renderer/plugin.tsx'), formats: ['cjs'], fileName: () => 'plugin.js' },
    rolldownOptions: {
      external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-store'],
      output: {
        banner: 'window.__ModuleLoader__.load({id:"dsh-desktop-shell",factory:(require)=>{const module={exports:{}};const exports=module.exports;',
        footer: 'return module.exports;}});',
      },
    },
  },
});

await mkdir(resolve(root, 'dist/renderer'), { recursive: true });
await copyFile(resolve(root, 'assets/readme/app-icon.png'), resolve(root, 'dist/renderer/tray.png'));
const pluginOutput = Array.isArray(pluginBuild) ? pluginBuild[0] : pluginBuild;
if (!('output' in pluginOutput)) throw new Error('Desktop plugin build returned no output.');
const documentStyles = pluginOutput.output.filter(item => item.type === 'asset' && item.fileName.endsWith('.css')).map(item => item.type === 'asset' ? Buffer.from(item.source).toString('utf8') : '').join('\n');
await writeFile(resolve(root, 'dist/renderer/theme.css'), await readFile(resolve(root, 'src/renderer/theme.css'), 'utf8') + '\n' + documentStyles);
for (const [packagePath, files] of [
  ['qrcode', ['license']], ['pngjs', ['LICENSE']], ['dijkstrajs', ['LICENSE.md']], ['docx-preview', ['LICENSE']], ['@aiden0z/pptx-renderer', ['LICENSE']], ['xlsx', ['LICENSE', 'dist/LICENSE']],
  ['echarts', ['LICENSE', 'NOTICE', 'licenses']], ['zrender', ['LICENSE']],
  ['tslib', ['LICENSE.txt', 'CopyrightNotice.txt']],
  ['@tanstack/react-virtual', ['LICENSE']], ['@tanstack/virtual-core', ['LICENSE']], ['zod', ['LICENSE']],
  ['jszip', ['LICENSE.markdown']], ['pako', ['LICENSE']], ['lie', ['license.md']], ['immediate', ['LICENSE.txt']],
  ['readable-stream', ['LICENSE']], ['core-util-is', ['LICENSE']], ['inherits', ['LICENSE']], ['isarray', ['README.md']],
  ['process-nextick-args', ['license.md']], ['safe-buffer', ['LICENSE']], ['string_decoder', ['LICENSE']],
  ['util-deprecate', ['LICENSE']], ['setimmediate', ['LICENSE.txt']],
] as const) for (const file of files) {
  const destination = resolve(root, 'dist/renderer/licenses', packagePath, file);
  await mkdir(resolve(destination, '..'), { recursive: true });
  await cp(resolve(root, 'node_modules', packagePath, file), destination, { recursive: true });
}
await build({
  configFile: false,
  root: resolve(root, 'src/renderer/setup'),
  base: './',
  build: { outDir: resolve(root, 'dist/renderer/setup'), target: chromiumTarget, emptyOutDir: true },
});
await build({ configFile: false, root: resolve(root, 'src/renderer/content-find'), base: './', build: { outDir: resolve(root, 'dist/renderer/content-find'), target: 'chrome126', emptyOutDir: true } });
await build({ configFile: false, root: resolve(root, 'src/renderer/ask'), base: './', build: { outDir: resolve(root, 'dist/renderer/ask'), target: 'chrome126', emptyOutDir: true } });

await mkdir(resolve(root, 'dist/runtime'), { recursive: true });
for (const name of ['index.ts', 'index-injections.ts', 'directory-picker.ts', 'browser-use.ts', 'task-notifications.ts', 'legacy-settings.ts', 'plugin-marketplace.ts', 'plugin-security-host.ts', 'plugin-security.ts', 'plugin-audit-package.ts', 'collab-transport.ts', 'cordis.yml', 'desktop.patch.yml', 'package.json']) await copyFile(resolve(root, 'src/runtime', name), resolve(root, 'dist/runtime', name));
// Use the upstream settings, lazy native providers and presets without mounting the Web App surface.
const desktopPatchPath = resolve(root, 'dist/runtime/desktop.patch.yml');
let desktopPatch = await readFile(desktopPatchPath, 'utf8');
const cuaPatch = kylinBuild ? 'src/runtime/cua-kylin.patch.yml' : '.runtime/node_modules/@deepseek-ai/dsh-web-app/cua.patch.yml';
desktopPatch += '\n' + await readFile(resolve(root, cuaPatch), 'utf8');
if (kylinBuild) {
  desktopPatch = desktopPatch.replace('defaultProvider: sensevoice-local', 'defaultProvider: sensevoice-local\n        autoOrder: [sensevoice-local]');
  for (const file of ['cua-x11.mjs', 'cua-x11.py']) {
    await copyFile(resolve(root, 'src/runtime', file), resolve(root, 'dist/runtime', file));
  }
}
for (const preset of ['ptc', 'chat', 'standard', 'minimal']) {
  let declaration = await readFile(resolve(root, '.runtime/node_modules/@deepseek-ai/dsh-web-app/presets', `${preset}.patch.yml`), 'utf8');
  if (preset === 'minimal') {
    // Expose Minimal on Desktop without changing its tools or enabling Computer Use.
    const hidden = /^        availability: hidden\r?\n/m;
    if (!hidden.test(declaration)) throw new Error('Review Desktop visibility for the upstream Minimal preset.');
    declaration = declaration.replace(hidden, '');
  }
  desktopPatch += '\n' + declaration;
}
await writeFile(desktopPatchPath, desktopPatch);
// Evaluate desktop overrides with the package's own React and components.
async function componentAdapter(entry: string) {
  const result = await build({ configFile: false, root, build: {
    write: false, target: chromiumTarget,
    lib: { entry: resolve(root, 'src/renderer', entry), formats: ['cjs'] },
    rolldownOptions: { external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-ui-primitives'] },
  } });
  const output = Array.isArray(result) ? result[0] : result;
  const chunk = 'output' in output && output.output.find(file => file.type === 'chunk' && file.isEntry);
  if (!chunk || chunk.type !== 'chunk') throw new Error('Missing desktop component adapter: ' + entry);
  return `(require => { const module = {exports:{}}; const exports = module.exports; ${chunk.code}\nreturn module.exports; })`;
}
const slotAdapter = await componentAdapter('univer-slot-core.ts');
const markdownAdapter = await componentAdapter('artifact-markdown.tsx');
await build({ configFile: false, plugins: [{
  name: 'desktop-browser-loader',
  transform(code, id) {
    if (id.endsWith('/renderer/entry.tsx')) return code
      .replace('rendererAdapter(slots, __DSH_SLOT_ADAPTER__', () => 'rendererAdapter(slots, ' + slotAdapter)
      .replace('rendererAdapter(primitives, __DSH_MARKDOWN_ADAPTER__', () => 'rendererAdapter(primitives, ' + markdownAdapter);
    if (!id.replaceAll('\\', '/').endsWith('/@deepseek-ai/cordis-plugin-loader/lib/index.js')) return;
    // The shared Loader publishes a Node default. Desktop renderer supplies its
    // own module system, so omit the host initializers and Windows drive-path handling.
    const env = 'envData = process.env.CORDIS_SHARED ? JSON.parse(process.env.CORDIS_SHARED) : { startTime: Date.now() };';
    const internal = 'internal = ModuleLoader.fromInternal();';
    const windowsPath = 'if (process.platform === "win32" && driveLetter.test(name)) name = url.pathToFileURL(name).href;';
    if (!code.includes(env) || !code.includes(internal) || !code.includes(windowsPath)) throw new Error('Pinned Loader browser adapter contract changed.');
    return code.replace(env, 'envData = { startTime: Date.now() };').replace(internal, 'internal = undefined;').replace(windowsPath, '');
  },
}], root: resolve(root, 'src/renderer'), base: '/__dsh_desktop__/app/', build: { outDir: resolve(root, 'dist/renderer/app'), target: chromiumTarget, emptyOutDir: true } });

// Load the official Host plugin from the runtime so it shares the Host's Cordis services.
const textureHost = await readFile(resolve(root, 'vendor/harness-desktop/apps/desktop-host/src/shared-texture.ts'), 'utf8');
await writeFile(resolve(root, 'dist/runtime/shared-texture.js'), stripTypeScriptTypes(textureHost, { mode: 'transform' }));
await cp(resolve(root, 'vendor/harness-desktop/LICENSE'), resolve(root, 'dist/runtime/LICENSE-harness-desktop'));
await cp(resolve(root, 'src/runtime/remote'), resolve(root, 'dist/runtime/remote'), { recursive: true });
await cp(resolve(root, 'dist/runtime'), resolve(root, '.runtime/app'), { recursive: true });
await mkdir(resolve(root, '.runtime/local-plugins'), { recursive: true });
await writeFile(resolve(root, '.runtime/local-plugins/package.json'), '{\n  "private": true\n}\n', { flag: 'wx' }).catch(error => {
  if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
});
// Keep the built-in surface discoverable to Plugin Manager on every platform.
const surfaceRoot = resolve(root, '.runtime/node_modules/dsh-desktop-surface');
await cp(resolve(root, 'dist/runtime'), surfaceRoot, { recursive: true });
// Node cannot strip TypeScript inside node_modules; compile the host entries.
for (const name of ['directory-picker', 'browser-use', 'task-notifications', 'legacy-settings', 'plugin-marketplace', 'plugin-security-host', 'plugin-security', 'plugin-audit-package']) {
  const source = await readFile(resolve(root, 'src/runtime', `${name}.ts`), 'utf8');
  const compiled = stripTypeScriptTypes(source).replaceAll("'./plugin-audit-package.ts'", "'./plugin-audit-package.js'").replaceAll("'./plugin-security.ts'", "'./plugin-security.js'");
  await writeFile(resolve(surfaceRoot, `${name}.js`), compiled);
}
const surfacePatch = await readFile(resolve(surfaceRoot, 'desktop.patch.yml'), 'utf8');
await writeFile(resolve(surfaceRoot, 'desktop.patch.yml'), surfacePatch.replace('./directory-picker.ts', './directory-picker.js').replace('./plugin-marketplace.ts', './plugin-marketplace.js').replace('./plugin-security-host.ts', './plugin-security-host.js'));
const runtimeManifestPath = resolve(root, '.runtime/package.json');
const runtimeManifest = JSON.parse(await readFile(runtimeManifestPath, 'utf8'));
runtimeManifest.dependencies['dsh-desktop-surface'] = 'file:./app';
await writeFile(runtimeManifestPath, JSON.stringify(runtimeManifest, null, 2));
await buildCollabPlugin(root);

if (kylinBuild) {
  const buildScript = await readFile(fileURLToPath(import.meta.url));
  await writeFile(resolve(root, 'kylin-build-targets.json'), JSON.stringify({
    targets: [nodeTarget, chromiumTarget],
    buildScriptAfterSha256: createHash('sha256').update(buildScript).digest('hex'),
  }, null, 2));
}
