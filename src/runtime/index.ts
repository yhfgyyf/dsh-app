import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { RemoteBridge } from './remote/bridge.ts';
import { LanRemoteAccess } from './remote/lan.ts';
import { randomUUID } from 'node:crypto';
import type { LocalRemoteAction, RemoteRuntimeState } from '../shared/remote-access.ts';
import type { RemoteCredentials } from '../shared/remote-access.ts';
import { createCollabBroker } from './collab-transport.ts';
import { createBrowserUseController } from './browser-use.ts';
import { prepareLegacySettings, migrateProgressiveOverride, migrateRuntimePluginNames, migrateRetiredScheduleBundle, migrateSpeechOverlay } from './legacy-settings.ts';
import { desktopIndexInjections } from './index-injections.ts';
import { installTaskNotifications } from './task-notifications.ts';
import type { TaskEvent } from '../shared/task-notifications.ts';

const runtimeRoot = process.env.DSH_DESKTOP_RUNTIME_ROOT;
if (!runtimeRoot || !process.env.DSH_HOME || !process.send) throw new Error('Desktop core requires an owned runtime, data directory and IPC channel.');
const require = createRequire(join(runtimeRoot, 'package.json'));
const load = (id: string) => import(pathToFileURL(require.resolve(id)).href);
const {
  boot, loadLayeredEnv, installFailLoud,
  initProfile, loadProfileDirectory, readProfilePatches, createRuntimeResolution, PluginPackages, reportSkippedBundles,
} = await load('@deepseek-ai/dsh-app-boot');
const { bootInjections } = await load('@deepseek-ai/dsh-client-modules');
const directory = dirname(fileURLToPath(import.meta.url));
let context: any;
let closing = false;
let remoteBridge: RemoteBridge | undefined;
let lanRemote: LanRemoteAccess | undefined;
let remoteState: RemoteRuntimeState = { status: 'disabled' };
let collaborationCredentials: RemoteCredentials | undefined;
const localRequests = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
function localRemoteAction(action: LocalRemoteAction): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => { localRequests.delete(id); reject(new Error('手机绑定超时。')); }, 30000);
    localRequests.set(id, { resolve, reject, timer });
    process.send?.({ type: 'remote-local-action', id, action });
  });
}
let ready = false;
let browserUse: Awaited<ReturnType<typeof createBrowserUseController>>;
const readyListeners = new Set<() => void>();
const appReady = {
  onReady(listener: () => void) {
    if (ready) { listener(); return () => {}; }
    readyListeners.add(listener);
    return () => { readyListeners.delete(listener); };
  },
};
async function close(code = 0) {
  if (closing) return;
  closing = true;
  remoteBridge?.stop();
  await lanRemote?.stop();
  for (const request of localRequests.values()) { clearTimeout(request.timer); request.reject(new Error('Host closed')); }
  localRequests.clear();
  try { await context?.fiber.dispose(); } finally { process.exit(code); }
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { void close(); });
process.on('disconnect', () => { void close(); });
process.on('message', (message: unknown) => { if ((message as { type?: string })?.type === 'shutdown') void close(); });
process.on('message', (message: any) => {
  if (message?.type === 'remote-local-result' && typeof message.id === 'string') {
    const request = localRequests.get(message.id); if (!request) return;
    clearTimeout(request.timer); localRequests.delete(message.id);
    if (message.error) request.reject(new Error('手机绑定操作失败。')); else request.resolve(message.result);
    return;
  }
  if (message?.type === 'remote-configure' && typeof message.id === 'string') {
    collaborationCredentials = message.config?.credentials;
    const configure = async () => { if (!remoteBridge || !lanRemote || closing) throw new Error('远程模块未就绪。'); await lanRemote.configure(message.config); await remoteBridge.configure(message.config); };
    void configure().then(() => process.send?.({ type: 'remote-result', id: message.id }), () => process.send?.({ type: 'remote-result', id: message.id, error: '远程模块配置失败。' }));
    return;
  }
  if (message?.type === 'browser-use-configure' && typeof message.id === 'string') {
    const config = message.config;
    const configure = async () => {
      if (!browserUse || closing || typeof config?.enabled !== 'boolean' || (config.enabled && config.cdpEndpoint === undefined && (typeof config.executablePath !== 'string' || (config.userDataDir !== undefined && (typeof config.userDataDir !== 'string' || !config.userDataDir.trim())))) || (config.cdpEndpoint !== undefined && typeof config.cdpEndpoint !== 'string')) throw new Error('浏览器操作配置不可用。');
      if (config.extensionToken !== undefined && (typeof config.extensionToken !== 'string' || !/^[A-Za-z0-9_+/=-]{16,1024}$/.test(config.extensionToken) || !config.userDataDir)) throw new Error('浏览器连接令牌配置无效。');
      await browserUse.configure(config);
    };
    void configure().then(() => process.send?.({ type: 'browser-use-result', id: message.id }), error => process.send?.({ type: 'browser-use-result', id: message.id, error: error instanceof Error ? error.message : '浏览器操作配置失败。' }));
    return;
  }
  if (message?.type === 'get-boot' && typeof message.id === 'string' && context?.get('clientModules')) {
    try {
      const graph = context.get('clientModules').graph();
      const rows = context.get('webServer').collectIndexInjections(context.get('connection').browserPeer);
      process.send?.({ type: 'boot-result', id: message.id, graph, injections: desktopIndexInjections(rows, bootInjections(graph)) });
    } catch (error) {
      process.send?.({ type: 'boot-result', id: message.id, error: error instanceof Error ? error.message : 'DSH 页面注入准备失败。' });
    }
  }
});
const publishTaskEvent = (event: TaskEvent) => { if (process.connected) process.send?.({ type: 'task-event', event }, () => {}); };
installFailLoud('dsh-desktop', process, () => { publishTaskEvent({ kind: 'runtime-interrupted' }); return context?.fiber.dispose(); });
try {
  // Sessions, attachments, workspaces and credentials share the CLI's home.
  // Settings are imported once into the app's profile, as required by DSH 0.1.7.
  const launchEnvironment = loadLayeredEnv('dsh-desktop');
  const stateHome = process.env.DSH_DESKTOP_STATE_HOME ?? process.env.DSH_HOME;
  const profileDir = join(stateHome, 'profiles', 'desktop');
  const installAnchor = join(runtimeRoot, 'package.json');
  // Official 0.1.7 imports legacy settings into each profile's configuration.
  // Keep the CLI's source document available for its own independent migration.
  await prepareLegacySettings(process.env.DSH_HOME, stateHome, require('yaml'));
  if (process.platform === 'linux' && process.arch === 'loong64') {
    await migrateSpeechOverlay(stateHome, require('yaml')).catch(() => console.warn('语音输入配置迁移失败，保留原有设置。'));
  }
  const { parseEntryYaml, stringifyEntryYaml } = await load('@deepseek-ai/cordis-plugin-include');
  await migrateProgressiveOverride(stateHome, {
    parse: parseEntryYaml,
    stringify: stringifyEntryYaml,
  });
  await migrateRuntimePluginNames([join(profileDir, 'cordis.patch.yml'), join(stateHome, 'desktop.patch.yml')], {
    parse: parseEntryYaml,
    stringify: stringifyEntryYaml,
  });
  initProfile(profileDir, ['@deepseek-ai/dsh-base', 'dsh-desktop-surface']);
  await migrateRetiredScheduleBundle(profileDir);
  const localPlugins = join(profileDir, 'local-plugins');
  await mkdir(localPlugins, { recursive: true });
  // Anonymous local modules must not inherit the named profile's package metadata.
  // Exclusive creation preserves any existing user manifest, including during upgrades.
  await writeFile(join(localPlugins, 'package.json'), '{\n  "private": true\n}\n', { flag: 'wx' }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  const profile = loadProfileDirectory('dsh-desktop', profileDir, installAnchor);
  reportSkippedBundles('dsh-desktop', profile);
  const profileContext = {
    name: 'desktop', dir: profileDir, patchPath: profile.patchPath, installAnchor,
    packageManager: {
      command: join(runtimeRoot, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'),
      args: ['--expose-internals', join(runtimeRoot, 'package-manager/node_modules/pnpm/bin/pnpm.mjs')],
      env: { PATH: [join(runtimeRoot, 'bin'), process.env.PATH].filter(Boolean).join(delimiter) },
    },
    startedBundles: profile.layers.map((layer: { packageName: string }) => layer.packageName),
    cwd: process.cwd(), home: stateHome,
    telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
    overlayPaths: [join(stateHome, 'desktop.patch.yml')].filter(path => existsSync(path)),
  };
  const resolution = await createRuntimeResolution({ installAnchor, profile });
  const patches = readProfilePatches('dsh-desktop', profileContext, profile);
  // Imports and package metadata must share the profile's resolution scope.
  // Bundle-relative module paths have already been anchored by readProfilePatches.
  const rootConfig = join(profileDir, '.desktop.cordis.yml');
  await copyFile(join(directory, 'cordis.yml'), rootConfig);
  context = await boot('dsh-desktop', rootConfig, patches, async (ctx: any) => {
    context = ctx;
    installTaskNotifications(ctx, publishTaskEvent);
    // The device connection service uses the authenticated listener's local origin.
    ctx.provide('webApp', { getAdvertisedUrl: () => `http://127.0.0.1:${ctx.get('webServer').port}` });
    ctx.provide('launchEnvironment', launchEnvironment);
    ctx.provide('profileContext', profileContext);
    ctx.provide('appReady', appReady);
    ctx.provide('desktopCollabBroker', createCollabBroker(() => collaborationCredentials));
    if (process.platform === 'darwin' || process.platform === 'win32') {
      ctx.provide('desktopFrameReceiver', { path: join(runtimeRoot, 'lib/native', process.platform + '-' + process.arch, 'frame-forwarding.node') });
      await ctx.plugin(await import(pathToFileURL(join(runtimeRoot, 'app', 'shared-texture.js')).href));
    }
    await ctx.plugin(PluginPackages, { resolution });
  });
  const connection = context.get('connection');
  const extensionUtils = require(join(dirname(require.resolve('playwright-core/package.json')), 'lib/tools/utils/extension.js'));
  browserUse = await createBrowserUseController(context, load, join(dirname(require.resolve('@playwright/mcp/package.json')), 'cli.js'), extensionUtils);
  const server = context.get('webServer');
  const modules = context.get('clientModules');
  if (!connection || !server || !modules) throw new Error('Desktop host services are incomplete.');
  // Authentication handshake only. This process has no Web App homepage or static fallback.
  // The remote connector owns "/" and dispatches authenticated peers to index.html.
  context.effect(() => server.register({ kind: 'exact', path: context.get('remoteConnection') ? '/index.html' : '/',
    auth: 'required', resource: () => new Response(null, { status: 204 }) }));
  const endpoint = `http://127.0.0.1:${server.port}`;
  const entries: { label: string; url: string; open?: boolean }[] = [];
  context.emit(server, 'webserver/entry-url', endpoint, entries);
  const launchUrl = entries.find(entry => entry.label === 'dsh web' && entry.open)?.url;
  if (!launchUrl || new URL(launchUrl).origin !== endpoint) throw new Error('Desktop authentication provider supplied no local launch URL.');
  // Existing Desktop plugins request this host's login URL from the connection service.
  connection.authenticatedUrl = (base: string) => {
    if (base !== endpoint) throw new Error('Desktop plugin requested a different browser origin.');
    return launchUrl;
  };
  remoteBridge = new RemoteBridge(require('ws'), endpoint, launchUrl, state => {
    remoteState = { ...remoteState, ...state }; process.send?.({ type: 'remote-state', state: remoteState });
  });
  lanRemote = new LanRemoteAccess(require('ws'), endpoint, launchUrl, lan => {
    remoteState = { ...remoteState, lan }; process.send?.({ type: 'remote-state', state: remoteState });
  }, localRemoteAction);
  const names = Array.from(context.loader.entries(), (entry: any) => entry.options.name);
  if (names.some((name: unknown) => typeof name === 'string' && (name.includes('dsh-web-app') || name.includes('dsh-frontend-static')))) throw new Error('Web application entrypoints are forbidden in the desktop composition.');
  ready = true;
  for (const listener of [...readyListeners]) listener();
  readyListeners.clear();
  process.send!({ type: 'ready', endpoint, launchUrl: launchUrl, graph: modules.graph(), hostPlugins: names });
} catch (error) {
  console.error(error);
  process.send!({ type: 'failed', error: error instanceof Error ? error.message : 'Desktop core boot failed' });
  await close(1);
}
