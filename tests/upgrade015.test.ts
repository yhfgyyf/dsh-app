import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const requireRuntime = createRequire(new URL('../.runtime/package.json', import.meta.url));
const load = (name: string) => import(pathToFileURL(requireRuntime.resolve(name)).href);
const { Context } = await load('@deepseek-ai/cordis');
const { HostConnectionService, ConnectionAuthentication } = await load('@deepseek-ai/dsh-client-connection');

test('DeepSeek Messages preserves historical system updates according to the route capability', async () => {
  const url = pathToFileURL(requireRuntime.resolve('@deepseek-ai/dsh-llm-deepseek')).href + '?projection-test';
  const code = await readFile(requireRuntime.resolve('@deepseek-ai/dsh-llm-deepseek'), 'utf8');
  const hook = registerHooks({ load(id, context, next) {
    if (id !== url) return next(id, context);
    return { shortCircuit: true, format: 'module', source: code + '\nexport { serialize as serializeForTest };' };
  } });
  try {
    const { serializeForTest } = await import(url);
    const message = (role: string, text: string) => ({ role, content: [{ type: 'text', text }] });
    const history = [message('system', 'original'), message('user', 'question'), message('system', 'updated')];
    const project = (capability?: string) => serializeForTest({ model: 'fixture', reasoningEffort: 'off' },
      { defaults: { thinking: 'disabled' }, models: [{ id: 'fixture', systemPromptUpdate: capability }], maxTokens: 100 }, history, new Map(), {});
    const continuing = project('in-history');
    assert.equal(continuing.system, 'original');
    assert.deepEqual(continuing.messages, [history[1], history[2]]);
    const leading = project();
    assert.equal(leading.system, 'original\n\nupdated');
    assert.deepEqual(leading.messages, [history[1]]);
    assert.equal(history[0].content[0].text, 'original');
  } finally { hook.deregister(); }
});

test('RPC channels survive late HTTP-server activation and release their routes on disposal', async () => {
  const ctx = new Context();
  const routes = new Map<string, object>();
  let release: () => Promise<void>;
  const serverPlugin = (inner: typeof ctx) => inner.provide('webServer', {
    register(route: { path: string }) {
      assert.equal(routes.has(route.path), false);
      routes.set(route.path, route);
      return () => routes.delete(route.path);
    },
  });
  try {
    await ctx.plugin(ConnectionAuthentication);
    await ctx.plugin({ inject: ['connection.authentication'], apply(inner: typeof ctx) { new HostConnectionService(inner, []); } });
    await ctx.plugin({ inject: ['connection'], apply(inner: typeof ctx) {
      release = inner.connection.rpc.handle('/upgrade-test', async () => ({ ok: true, value: true }));
    } });
    assert.equal(routes.size, 0);
    const firstServer = await ctx.plugin(serverPlugin);
    await ctx.fiber.await(); assert.equal(routes.size, 1);
    await firstServer.dispose(); assert.equal(routes.size, 0);
    const secondServer = await ctx.plugin(serverPlugin);
    await ctx.fiber.await(); assert.equal(routes.size, 1);
    await release!(); assert.equal(routes.size, 0);
    await secondServer.dispose();
  } finally { await ctx.fiber.dispose(); }
});
