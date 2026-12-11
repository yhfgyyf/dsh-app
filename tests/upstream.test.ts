import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';

const runtimeNodeModules = resolve(process.env.DSH_UPSTREAM_TEST_RUNTIME ?? fileURLToPath(new URL('../.runtime/node_modules', import.meta.url)));
const upstream = join(runtimeNodeModules, '@deepseek-ai') + '/';
const classMap = {
  'ui-layout': ['pI_x6G_frame'],
  'ui-sidebar': ['hHd-Xa_root', 'hHd-Xa_logoRow', 'hHd-Xa_newSession', 'hHd-Xa_collapsed'],
  'ui-workspace': ['YDXeBa_sessionRow', 'YDXeBa_projectRow', 'bhn1Oq_searchButton'],
  'ui-settings-general': ['VOzbGW_trigger', 'VOzbGW_panel', 'VOzbGW_nav', 'VOzbGW_navCell'],
  'ui-chat': ['Sixlwa_userStack'],
};

test('the installed DSH version still exports every CSS-module control used by the desktop adapter', async () => {
  for (const [module, classes] of Object.entries(classMap)) {
    const source = await readFile(upstream + `dsh-client-${module}/lib/client.js`, 'utf8');
    for (const className of classes) assert.ok(source.includes(className), `${module}: ${className} changed; review the desktop adapter`);
  }
});

test('Host graph changes and rebuilt code preserve the page-owned desktop shell', async () => {
  const require = createRequire(join(runtimeNodeModules, 'dsh-upstream-test.cjs'));
  const { Context } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis')).href);
  const { default: Loader } = await import(pathToFileURL(require.resolve('@deepseek-ai/cordis-plugin-loader')).href);
  const evaluate = async (packageName: string, extra: object = {}) => {
    let exports: any;
    runInNewContext(await readFile(upstream + packageName + '/lib/client.js', 'utf8'), {
      console, URL, structuredClone, queueMicrotask, TransformStream, TextDecoderStream, AbortController,
      document: { querySelectorAll: () => [], head: { querySelectorAll: () => [] } },
      window: { __ModuleLoader__: { load(entry: any) { exports = entry.factory((name: string) => { throw new Error('Unexpected bootstrap dependency: ' + name); }); } } },
      ...extra,
    });
    assert.ok(exports);
    return exports;
  };
  const exports = await evaluate('dsh-client-modules');
  const counts = { desktopMount: 0, desktopDispose: 0, featureMount: 0, featureDispose: 0 };
  const factories: Record<string, () => any> = {
    'desktop-shell': () => ({ apply(ctx: any) { counts.desktopMount++; ctx.effect(() => () => { counts.desktopDispose++; }); } }),
    feature: () => ({ apply(ctx: any) { counts.featureMount++; ctx.effect(() => () => { counts.featureDispose++; }); } }),
  };
  const row = (id: string, rev = 'r1') => ({ id, rev, url: `/plugins/${id}/client.js?rev=${rev}` });
  const graph = (ids: string[]) => ({ rev: ids.join(','), entries: ids.map(id => row(id)), batches: ids.length ? [{ url: '/batch', rev: ids.join(','), phase: 'application', entries: ids }] : [] });
  const target: any = { mode: 'queue', pendingQueue: [], load() {} };
  const modules = exports.createClientModuleSystem(target, { id: 'bootstrap', exports: {} }, {
    boot: graph(['desktop-shell', 'feature']), staticModules: [],
    async loadBundle(url: string) {
      const ids = url === '/batch' ? ['desktop-shell', 'feature'] : [url.split('/')[2]];
      for (const id of ids) target.load({ id, factory: factories[id] });
    },
  });
  const context = new Context();
  try {
    await context.plugin(Loader);
    context.loader.internal = modules;
    await context.loader.create({ name: 'desktop-shell' });
    await modules.entries.start(context.loader, exports.parseBootManifest(graph(['feature'])));
    await modules.entries.sync(graph([]));
    assert.equal(counts.featureDispose, 1);
    assert.equal(counts.desktopDispose, 0);
    await modules.entries.sync(graph(['feature']));
    assert.equal(counts.featureMount, 2);
    await modules.entries.reload('feature', 'r2');
    assert.deepEqual(counts, { desktopMount: 1, desktopDispose: 0, featureMount: 3, featureDispose: 2 });
    assert.equal([...context.loader.entries()].filter((entry: any) => entry.options.name === 'desktop-shell').length, 1);
  } finally {
    await context.fiber.dispose();
  }
  assert.equal(counts.desktopDispose, 1);
});
