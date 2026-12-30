import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

// Load the shipped browser factory with real Cordis lifetimes and snapshot stores.
// No rendered components, external Host or persisted user profile are needed.
const modules = process.env.DSH_OVERLAY_TEST_RUNTIME ?? fileURLToPath(new URL('../.runtime/node_modules', import.meta.url));
const runtime = createRequire(resolve(modules, '..', 'package.json'));
const { Context } = runtime('@deepseek-ai/cordis');
const { createSnapshotStore } = runtime('@deepseek-ai/dsh-client-store');
const source = readFileSync(runtime.resolve('@deepseek-ai/dsh-client-ui-agent-preset/client'), 'utf8');
let plugin: unknown;
new Function('window', source)({ __ModuleLoader__: {
  load({ factory }: { factory: (resolve: (name: string) => unknown) => unknown }) {
    plugin = factory(name => name === '@deepseek-ai/dsh-client-ui-primitives/client' ? {} : runtime(name));
  },
} });

type Seat = { load(): Promise<void>; hooks: { agentPresetSeat: { getSnapshot(): { current: string; error: unknown } } } };
type Slot = { name: string; inject: (sessionId: string) => Seat };
const noop = () => {};
const cancelled = { ok: false, error: { code: 'gateway/cancelled', message: 'Disconnected' } };

for (const mode of ['chat', 'ptc']) {
  for (const stage of ['list', 'composed']) {
    for (const result of ['success', 'cancel']) {
      test(`${mode} preset ignores late ${stage} ${result} across reconnect`, () => reconnect(mode, stage, result));
    }
  }
}

async function reconnect(mode: string, stage: string, result: string) {
  const root = new Context();
  const sessionId = 'session-fixture';
  const binding = { ctx: root, sessionId };
  const slots = new Map<string, Slot>();
  const pending = Promise.withResolvers<unknown>();
  const roster = { ok: true, value: {
    presets: [{ id: 'standard', isDefault: true }, { id: mode }],
    legacyEnabled: mode === 'ptc', legacyIds: ['ptc'],
  } };
  const composed = { ok: true, value: mode };
  let delayed = true;
  let started = false;
  function read(method: string, response: unknown) {
    if (!delayed || method !== stage) return Promise.resolve(response);
    started = true;
    return pending.promise;
  }
  const agentPresets = { list: () => read('list', roster), composed: () => read('composed', composed) };
  const services = {
    sessions: {
      binding: () => binding,
      list: createSnapshotStore({ byId: { [sessionId]: { id: sessionId, blank: true } } }),
      retainInfo: () => createSnapshotStore({ retainedBy: { mainView: 1 } }),
    },
    slots: { register(slot: Slot) { slots.set(slot.name, slot); return () => slots.delete(slot.name); }, inject: noop },
    remote: { $on: () => noop, agentPresets }, 'remote:agentPresets': agentPresets, 'remote:settings': {},
    locale: { register: () => noop, bind: () => noop },
    configForms: { get: () => createSnapshotStore({ status: 'ready', value: { chatEnabled: true } }) },
    uiResponsive: {}, conversation: {}, uiWorkspace: {},
  };
  for (const [name, service] of Object.entries(services)) root.provide(name, service);
  async function mount() {
    const fiber = await root.use(plugin);
    await setImmediate();
    const slot = slots.get('conversation.input.left');
    assert.ok(slot);
    return { fiber, seat: slot.inject(sessionId) };
  }

  const old = await mount();
  const loading = old.seat.load();
  await setImmediate();
  assert.ok(started);
  await old.fiber.dispose();
  assert.equal(slots.has('conversation.input.left'), false);
  const disposedState = old.seat.hooks.agentPresetSeat.getSnapshot();
  delayed = false;
  const fresh = await mount();
  try {
    await fresh.seat.load();
    const currentState = fresh.seat.hooks.agentPresetSeat.getSnapshot();
    assert.equal(currentState.current, mode);
    pending.resolve(result === 'cancel' ? cancelled : stage === 'list' ? roster : composed);
    await loading;
    assert.equal(old.seat.hooks.agentPresetSeat.getSnapshot(), disposedState);
    assert.equal(fresh.seat.hooks.agentPresetSeat.getSnapshot(), currentState);
    await fresh.seat.load();
    assert.equal(fresh.seat.hooks.agentPresetSeat.getSnapshot().current, mode);
    assert.equal(fresh.seat.hooks.agentPresetSeat.getSnapshot().error, null);
  } finally { await fresh.fiber.dispose(); }
}
