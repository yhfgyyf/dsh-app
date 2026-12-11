import { createDesktopModuleFacade } from './univer-slot-compat.ts';
import * as Cordis from '@deepseek-ai/cordis';
import Loader from '@deepseek-ai/cordis-plugin-loader';
import * as ClientStore from '@deepseek-ai/dsh-client-store';
import * as Zod from 'zod';
import type { ClientBundleRegistration } from '@deepseek-ai/dsh-client-modules/client';
import './updates.css';
import { assertDesktopBoot, DESKTOP_PLUGIN_ID, withDesktopPlugin } from '../shared/dsh-boot.ts';
import { applyIndexInjections } from './index-injections.ts';
import '../shared/desktop-api.ts';

const target = window as unknown as { __ModuleLoader__: any };
const root = document.getElementById('root')!;
function showStartup(error?: string) {
  const status = document.createElement('div');
  status.className = 'desktop-startup';
  const title = document.createElement('strong');
  title.textContent = 'DSH Desktop';
  const message = document.createElement('p');
  message.textContent = error ?? '正在加载会话、工具和设置…';
  status.append(title, message);
  if (error) {
    const reload = document.createElement('button');
    reload.textContent = '重新加载';
    reload.onclick = () => location.reload();
    status.append(reload);
  }
  root.replaceChildren(status);
}
showStartup();
type ModuleFactory = (require: (name: string) => unknown) => Record<string, unknown>;
declare const __DSH_SLOT_ADAPTER__: ModuleFactory;
declare const __DSH_MARKDOWN_ADAPTER__: ModuleFactory;
function rendererAdapter(id: string, adapter: ModuleFactory, exported: string, local: string) {
  return (original: Record<string, unknown>, require: (name: string) => unknown) => {
    const values = adapter(name => name === id ? original : require(name));
    return { [exported]: exported === 'SlotCore' ? (values[local] as (base: unknown) => unknown)(original.SlotCore) : values[local] };
  };
}
let context: Cordis.Context | undefined;
// DSH's renderer installs shared component styles from each compiled module's metadata.
function linkedModule(id: string, namespace: object, overrides?: Record<string, unknown>): ClientBundleRegistration {
  const manifest = Reflect.get(namespace, '__$dsh_client_module_manifest') as ClientBundleRegistration | undefined;
  if (manifest?.id !== id || typeof manifest.factory !== 'function') {
    throw new Error(`DSH 控件模块清单缺失：${id}`);
  }
  if (!overrides) return manifest;
  return { ...manifest, factory: (require: Parameters<ClientBundleRegistration['factory']>[0]) =>
    ({ ...manifest.factory(require), ...overrides }) };
}
async function bootDesktop() {
  const boot = await window.dshDesktop!.getBoot();
  assertDesktopBoot(boot);
  const hostGraph = boot.graph;
  const graph = withDesktopPlugin(hostGraph, (await window.dshDesktop!.getInfo()).version);
  const slots = '@deepseek-ai/dsh-client-ui-slots';
  const primitives = '@deepseek-ai/dsh-client-ui-primitives';
  const facade = createDesktopModuleFacade({
    [slots]: rendererAdapter(slots, __DSH_SLOT_ADAPTER__, 'SlotCore', 'adaptUniverSlotCore'),
    [primitives]: rendererAdapter(primitives, __DSH_MARKDOWN_ADAPTER__, 'MarkdownText', 'ArtifactMarkdown'),
  });
  const queue = facade.pendingQueue;
  target.__ModuleLoader__ = facade;
  const loadScript = (url: string) => new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url; script.onload = () => resolve(); script.onerror = () => reject(new Error('无法加载 DSH 功能模块。'));
    document.head.append(script);
  });
  await applyIndexInjections(boot.injections, loadScript);
  for (const batch of graph.batches.filter(batch => batch.phase === 'bootstrap')) await loadScript(batch.url);
  const index = queue.findIndex(row => row.id === '@deepseek-ai/dsh-client-modules');
  if (index < 0) throw new Error('DSH 模块加载器缺失。');
  const [registration] = queue.splice(index, 1);
  const exports = registration.factory(name => { throw new Error(`Unexpected bootstrap external: ${name}`); });
  const platformModules = Object.entries({
    zod: Zod,
    '@deepseek-ai/cordis': Cordis,
  }).map(([id, value]) => ({ id, factory: () => value }));
  const modules = exports.createClientModuleSystem(facade, { id: registration.id, exports }, { boot: graph, staticModules: [
    ...platformModules,
    linkedModule('@deepseek-ai/dsh-client-store', ClientStore),
  ] });
  const ctx = context = new Cordis.Context();
  ctx.logger.exporter({ colors: false, export(message) {
    if (message.type === 'error') console.error('DSH 模块：', ...message.args);
  } });
  await ctx.plugin(Loader);
  ctx.loader.internal = modules;
  await Promise.all(modules.manifest.plugins.filter((row: { immediately?: boolean }) => row.immediately).map((row: { id: string }) => modules.prefetch(row.id)));
  // Host HMR owns the server roster. The page-local shell survives graph
  // replacement and is disposed only with this Desktop window's Loader.
  await ctx.loader.create({ name: DESKTOP_PLUGIN_ID });
  await modules.entries.start(ctx.loader, exports.parseBootManifest(hostGraph));
  await ctx.loader.await();
  const failed = Array.from(ctx.loader.entries()).filter(entry => entry.fiber?.state !== 2);
  if (failed.length) {
    const details = await Promise.all(failed.map(async entry => {
      try { await entry.fiber?.await(); }
      catch (error) { return `${entry.options.name}: ${error instanceof Error ? error.message : String(error)}`; }
      const missing = Object.keys(entry.fiber?.inject ?? {}).filter(name => ctx.get(name) === undefined);
      return `${entry.options.name}${missing.length ? ` (等待 ${missing.join(', ')})` : ''}`;
    }));
    throw new Error(`DSH 模块未激活：${details.join(', ')}`);
  }
  root.replaceChildren();
  await ctx.inject(['uiRenderer'], scope => {
    scope.effect(() => (scope.get('uiRenderer') as { mount(root: HTMLElement): () => void }).mount(root));
  });
  await window.dshDesktop!.ready();
}
void bootDesktop().catch(error => { console.error(error); showStartup(error instanceof Error ? error.message : '启动失败'); });
addEventListener('beforeunload', () => { void context?.fiber.dispose(); });
