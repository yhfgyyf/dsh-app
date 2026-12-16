import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { zstdCompressSync } from 'node:zlib';

const runtime = fileURLToPath(new URL('../.runtime/', import.meta.url));
const lib = (root: string, name: string) => join(root, 'node_modules/@deepseek-ai', name, 'lib/index.js');

// Run the shipped PTC transport. Stub only the program and device execution.
async function dispatch(root: string, callId = 'call1:invoke') {
  const { PtcToolRegistry } = await import(pathToFileURL(lib(root, 'dsh-tool-registry-ptc')).href);
  const events: any[] = [];
  const ctx = { tools: {}, on() {}, effect() {}, logger: { warn() {} },
    get: (key: string) => key === 'workingDirectory' ? { ensure: () => '/tmp' } : undefined,
    waterfall: (_: unknown, __: unknown, event: any) => event.content };
  const registry = new PtcToolRegistry(ctx, { name: 'cua_run_code', runtime: { language: 'typescript',
    resolve: (spec: object) => ({ ...spec, timeoutMs: null }),
    async run(spec: any) { await spec.bindings[0].functions.cua({}); return { output: [] }; } } });
  registry.register({ name: 'cua', description: 'fixture', parameters: { type: 'object', properties: {} },
    execute: async () => 1, output: { schema: { type: 'number' }, render: () => [] } });
  Object.assign(registry.pipeline, {
    executionMode: () => ({ kind: 'exclusive' }),
    prepare: async (exec: any) => ({ kind: 'final-result', exec, result: { isError: false, value: 1, content: [] } }),
    complete: async (_: unknown, parked: any) => parked.result,
  });
  const agent = { ctx, session: { id: 'fixture', append: (type: string, data: any) => events.push({ type, data }) } };
  await registry.get('cua_run_code').execute({ code: 'fixture', description: 'fixture' },
    { callId, rootCallId: 'call1', agent, signal: new AbortController().signal });
  return events;
}

function archive(subcalls: any[], target = 'cua_run_code') {
  const header = { type: 'session', version: 4, id: 'test', createdAt: 1, cwd: '/tmp', isSeeded: false, delegationDepth: 0 };
  const step = { turn: 1, step: 1 };
  const call = { name: 'invoke_tool', arguments: JSON.stringify({ name: target, arguments: {} }) };
  const events = [
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'step/start', data: step },
    { type: 'assistant/message', surfaceOp: 'append', data: { ...step, stream: [], message: {
      id: 'm1', role: 'assistant', source: { kind: 'model', provider: 'test', model: 'test' },
      content: [{ type: 'tool-call', id: 'call1', ...call }],
    } } },
    { type: 'tool/call', data: { ...step, callId: 'call1', ...call } },
    ...subcalls,
  ].map((event, seq) => ({ ...event, seq, time: seq + 1 }));
  const frame = (rows: object[]) => zstdCompressSync(Buffer.from(rows.map(row => JSON.stringify(row) + '\n').join('')));
  return Buffer.concat([frame([header]), frame(events)]);
}

test('Kylin records the visible CUA parent and restores only provable legacy edges in compressed histories', async () => {
  const { patchKylinPtc } = await import(new URL('../scripts/kylin/ptc-compat.mjs', import.meta.url).href);
  const dir = await mkdtemp(join(tmpdir(), 'dsh-kylin-ptc-'));
  const patched = join(dir, 'test');
  try {
    await symlink(join(runtime, 'node_modules'), join(dir, 'node_modules'), 'junction');
    for (const name of ['dsh-tool-registry-ptc', 'dsh-session-persistence-jsonl']) {
      const target = dirname(lib(patched, name));
      await mkdir(target, { recursive: true });
      await writeFile(join(target, 'package.json'), '{"type":"module"}');
      for (const file of name === 'dsh-tool-registry-ptc' ? ['index.js'] : ['index.js', 'worker.cjs']) {
        await copyFile(join(dirname(lib(runtime, name)), file), join(target, file));
      }
    }
    patchKylinPtc(patched);
    const read = async (root: string, bytes: Buffer) => {
      const mod = await import(pathToFileURL(lib(root, 'dsh-session-persistence-jsonl')).href);
      return (await mod.JsonlSessionPersistence.prototype.readZstdPrefix(bytes)).events.slice(4);
    };
    const old = await dispatch(runtime), current = await dispatch(patched);
    assert.deepEqual(current.map(event => event.data.parentCallId), ['call1', 'call1']);
    assert.deepEqual((await dispatch(patched, 'call1')).map(event => event.data.parentCallId), ['call1', 'call1']);
    const bytes = archive(old), copy = Buffer.from(bytes);
    await assert.rejects(read(runtime, bytes), /PTC parentCallId/);
    assert.deepEqual(await read(patched, bytes), await read(runtime, archive(current)));
    assert.deepEqual(bytes, copy);
    assert.equal((await read(patched, archive(old.slice(0, 1)))).length, 1);
    await assert.rejects(read(patched, archive(old, 'unrelated')), /PTC parentCallId/);
    const crossed = structuredClone(old);
    crossed[0].data.rootCallId = 'another';
    await assert.rejects(read(patched, archive(crossed)), /PTC parentCallId/);
    old[1].data.arguments = { changed: true };
    await assert.rejects(read(patched, archive(old)), /does not match its start/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
