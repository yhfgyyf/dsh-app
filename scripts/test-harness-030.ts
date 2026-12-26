import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { connectFixture } from '../tests/fixture-client.ts';

const require = createRequire(new URL('../package.json', import.meta.url));
const zip = new (require('jszip'))();
const stamp = '2026-01-04T12:00:00.000Z';
const title = 'Desktop import fixture';
const id = 'fixture-chat-030';
const msg = (role: string, type: string, content: string, n: number) => ({
  id: n, parent_id: n === 1 ? null : 1, role, status: 'FINISHED', inserted_at: stamp, fragments: [{ type, content }],
});
zip.file('manifest.json', JSON.stringify({ export_format_version: 3 }));
zip.file('chat_session_index.json', JSON.stringify([{ id, title, pinned: false, inserted_at: stamp, updated_at: stamp, message_count: 2 }]));
zip.file('chat_sessions/' + id + '.json', JSON.stringify({ id, title, inserted_at: stamp, messages: [
  msg('USER', 'REQUEST', 'Import verification', 1), msg('ASSISTANT', 'RESPONSE', 'Reply preserved', 2),
] }));
const client = await connectFixture(process.env.DSH_TEST_CONNECTION_FILE);
try {
  const device = await client.rpc('deviceHub/list');
  assert.ok(device && typeof device === 'object' && Object.values(device).some(Array.isArray));
  console.log('PASS authenticated owner can list devices');
  const limits = await client.rpc('deepseekChatImport/limits');
  assert.ok(limits.maxUploadBytes > 0);
  await mkdir(resolve('.test-data'), { recursive: true });
  const path = await mkdtemp(resolve('.test-data/import-workspace-'));
  const { workspace } = await client.rpc('workspace/create', { request: { path } });
  const { sessionId } = await client.rpc('session/create', { request: { cwd: path, agentPreset: 'chat' } });
  assert.ok(sessionId);
  console.log('PASS create a Chat mode session in a new workspace');
  const url = new URL('/api/deepseek-chat-import/archive', client.endpoint);
  url.searchParams.set('workspaceId', workspace.workspaceId);
  const res = await fetch(url, { method: 'POST', headers: { ...client.headers, 'content-type': 'application/octet-stream' }, body: await zip.generateAsync({ type: 'nodebuffer' }) });
  assert.equal(res.status, 200);
  const events = (await res.text()).trim().split('\n').map(row => JSON.parse(row));
  const result = events.find(event => event.type === 'outcome')?.outcome;
  assert.equal(result?.ok, true);
  assert.equal(result.value.sessionIds.length, 1);
  assert.deepEqual(result.value.skipped, []);
  const listing = await client.rpc('session/list', { _request: {} });
  const imported = listing.items.find((item: any) => item.sessionId === result.value.sessionIds[0]);
  assert.ok(imported, 'Imported conversation is in the session roster');
  const history = await client.rpc('session/events', { request: { address: { kind: 'session', sessionId: imported.sessionId }, maxMessages: 10 } });
  assert.match(JSON.stringify(history), /Reply preserved/);
  console.log('PASS account export archive import preserves user and assistant history');
} finally { client.close(); }
