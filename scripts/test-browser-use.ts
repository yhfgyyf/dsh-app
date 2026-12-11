import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { DesktopRuntime } from '../src/main/runtime.ts';
import { browserCandidates } from '../src/main/browser-use.ts';
import { connectFixture } from '../tests/fixture-client.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
await mkdir(join(root, '.test-data'), { recursive: true });
const data = await mkdtemp(join(root, '.test-data/browser-use-'));
const home = join(data, 'home'); const state = join(data, 'state');
await mkdir(home); await mkdir(state);
const browser = (await Promise.all(browserCandidates(process.platform, homedir(), process.env).map(async value => await access(value.path).then(() => value, () => undefined)))).find(Boolean);
assert.ok(browser, 'Install Chrome or Edge to run the real Browser Use integration test');
const probe = join(data, 'probe.mjs');
await writeFile(probe, `import { randomUUID } from 'node:crypto';
export const inject = ['connection', 'webServer', 'agents', 'tools'];
export function apply(ctx) {
  ctx.connection.rpc.handle('/browser-use-test', async (method, payload, signal) => {
    const agent = ctx.agents.get(payload.args.sessionId);
    if (!agent) throw new Error('Fixture session not found');
    if (method === 'catalog') return { ok: true, value: { provider: ctx.get('browserUse')?.providerName ?? null, tools: ctx.tools.getAll(agent).map(tool => tool.name) } };
    const batch = await ctx.tools.execute({ agent, signal, calls: [{ type: 'tool-call', id: randomUUID(), name: payload.args.name, arguments: payload.args.arguments }] });
    return { ok: true, value: batch.results[0].result };
  });
}
`);
await writeFile(join(state, 'desktop.patch.yml'), '- id: audit-bundle\n  config: { enabled: false }\n- insert:\n    - id: browser-use-test\n      name: ' + JSON.stringify(probe) + '\n');
const page = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<html><title>DSH Browser Use fixture</title><label>Name <input id="name"></label><button onclick="document.querySelector('output').textContent=document.querySelector('input').value">Apply</button><output></output></html>`); });
await new Promise<void>(resolve => page.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(page.address() as { port: number }).port}/`;
const core = new DesktopRuntime({ runtimeRoot: join(root, '.runtime'), entry: join(root, '.runtime/app/index.ts'), home: state, configHome: home, cwd: data, onExit: () => {} });
let client: Awaited<ReturnType<typeof connectFixture>> | undefined;
let cdpChild: ReturnType<typeof spawn> | undefined;
let cdpInspector: any;
const checks: string[] = [];
try {
  const ready = await core.start();
  const connection = join(data, 'connection.json');
  await writeFile(connection, JSON.stringify({ owner: 'dsh-desktop-test', ...ready }), { mode: 0o600 });
  client = await connectFixture(connection);
  const create = async () => (await client!.rpc('session/create', { request: { cwd: data, agentPreset: 'standard' } })).sessionId as string;
  const catalog = (sessionId: string) => client!.rpc('catalog', { sessionId }, false, '/browser-use-test');
  const call = async (sessionId: string, name: string, args: object) => {
    // A cold Windows browser and its MCP server can outlive the fixture's ordinary 20s RPC deadline.
    const result = await client!.rpc('execute', { sessionId, name, arguments: args }, false, '/browser-use-test', 75000);
    assert.equal(result.isError, false, JSON.stringify(result));
    return result;
  };
  const before = await create();
  assert.equal((await catalog(before)).provider, null);
  checks.push('Browser Use is absent by default');
  const emptyProfile = join(data, 'extension-profile');
  await mkdir(join(emptyProfile, 'Default'), { recursive: true });
  // If the preflight regresses, Node exits on browser flags without opening any user browser.
  await core.configureBrowserUse({ enabled: true, executablePath: process.execPath, userDataDir: emptyProfile });
  const extensionSession = await create();
  await call(extensionSession, 'describe_tools', { names: ['mcp__playwright-mcp__browser_tabs'] });
  for (const [name, args] of [
    ['invoke_tool', { name: 'mcp__playwright-mcp__browser_tabs', arguments: { action: 'list' } }],
    ['mcp__playwright-mcp__browser_tabs', { action: 'list' }],
  ] as const) {
    const started = Date.now();
    const result = await client.rpc('execute', { sessionId: extensionSession, name, arguments: args }, false, '/browser-use-test');
    assert.equal(result.isError, true);
    const message = result.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n');
    assert.match(message, /Playwright Extension/);
    assert.match(message, /安装/);
    assert.doesNotMatch(message, /Request timed out/);
    assert.ok(Date.now() - started < 5000, 'Missing extensions must not wait for the 60-second MCP timeout');
  }
  checks.push('Extension mode rejects a missing extension promptly through both progressive and native tool calls');
  await core.configureBrowserUse({ enabled: false });
  await core.configureBrowserUse({ enabled: true, executablePath: browser.path });
  const first = await create();
  assert.equal((await catalog(first)).provider, 'playwright-mcp');
  await call(first, 'describe_tools', { names: ['mcp__playwright-mcp__browser_navigate', 'mcp__playwright-mcp__browser_evaluate', 'mcp__playwright-mcp__browser_take_screenshot'] });
  await call(first, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_navigate', arguments: { url } });
  const edited = await call(first, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_evaluate', arguments: { function: '() => { document.querySelector("input").value = "DSH_BROWSER_OK"; document.querySelector("button").click(); localStorage.setItem("dshFixture", "first"); return document.querySelector("output").textContent; }' } });
  await writeFile(join(data, 'edit-result.json'), JSON.stringify(edited, null, 2));
  assert.match(edited.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n').split('### Ran Playwright code')[0], /DSH_BROWSER_OK/);
  const screenshot = await call(first, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_take_screenshot', arguments: { type: 'png' } });
  assert.ok(screenshot.content.some((block: any) => block.type === 'image'), 'Screenshot must survive progressive tool invocation');
  checks.push('Real browser navigation, form interaction and screenshot through describe_tools/invoke_tool');
  const second = await create();
  await call(second, 'describe_tools', { names: ['mcp__playwright-mcp__browser_navigate', 'mcp__playwright-mcp__browser_evaluate'] });
  await call(second, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_navigate', arguments: { url } });
  const isolated = await call(second, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_evaluate', arguments: { function: '() => ({ isolated: localStorage.getItem("dshFixture") === null })' } });
  const output = isolated.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n').split('### Ran Playwright code')[0];
  assert.match(output, /"isolated":\s*true/);
  checks.push('Two sessions use isolated browser storage');
  await core.configureBrowserUse({ enabled: false });
  for (const sessionId of [before, first, second]) {
    const state = await catalog(sessionId);
    assert.equal(state.provider, null);
    assert.ok(state.tools.every((name: string) => !name.startsWith('mcp__playwright-mcp__')));
  }
  checks.push('Disable unloads provider and removes tools from all sessions');
  await core.configureBrowserUse({ enabled: true, executablePath: browser.path });
  await create();
  await core.configureBrowserUse({ enabled: false });
  checks.push('Provider can be enabled again after complete cleanup');
  const cdpProfile = join(data, 'cdp-profile');
  await mkdir(cdpProfile);
  cdpChild = spawn(browser.path, ['--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0', '--user-data-dir=' + cdpProfile, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  let port: number | undefined;
  for (let n = 0; n < 150; n++) {
    port = await readFile(join(cdpProfile, 'DevToolsActivePort'), 'utf8').then(text => Number(text.split('\n')[0]), () => undefined);
    if (port) break;
    assert.equal(cdpChild.exitCode, null, 'Owned CDP browser exited before readiness');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.ok(port, 'Owned CDP browser never became ready');
  const cdpEndpoint = 'http://127.0.0.1:' + port;
  const require = createRequire(new URL('../.runtime/package.json', import.meta.url));
  cdpInspector = await require('playwright-core').chromium.connectOverCDP(cdpEndpoint);
  await cdpInspector.contexts()[0].addCookies([{ name: 'dsh_cdp_fixture', value: 'preserved', url }]);
  await core.configureBrowserUse({ enabled: true, cdpEndpoint });
  const attached = await create();
  await call(attached, 'describe_tools', { names: ['mcp__playwright-mcp__browser_navigate', 'mcp__playwright-mcp__browser_type', 'mcp__playwright-mcp__browser_click', 'mcp__playwright-mcp__browser_snapshot', 'mcp__playwright-mcp__browser_take_screenshot'] });
  await call(attached, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_navigate', arguments: { url } });
  await call(attached, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_type', arguments: { target: '#name', text: 'DSH_CDP_OK' } });
  await call(attached, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_click', arguments: { target: 'button' } });
  const snapshot = await call(attached, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_snapshot', arguments: {} });
  assert.match(snapshot.content.filter((block: any) => block.type === 'text').map((block: any) => block.text).join('\n'), /DSH_CDP_OK/);
  const cdpImage = await call(attached, 'invoke_tool', { name: 'mcp__playwright-mcp__browser_take_screenshot', arguments: { type: 'png', scale: 'css' } });
  assert.ok(cdpImage.content.some((block: any) => block.type === 'image'));
  checks.push('Official CDP attach performs real navigation, browser input/click, result snapshot and screenshot');
  const context = cdpInspector.contexts()[0];
  assert.ok((await context.cookies(url)).some((cookie: any) => cookie.name === 'dsh_cdp_fixture' && cookie.value === 'preserved'));
  const controlled = context.pages().find((page: any) => page.url() === url);
  assert.equal(await controlled.locator('output').textContent(), 'DSH_CDP_OK');
  checks.push('CDP uses the pre-existing browser context and preserves its synthetic login cookie');
  await core.configureBrowserUse({ enabled: false });
  assert.equal(cdpChild.exitCode, null, 'Disabling DSH must not terminate the external browser');
  assert.equal((await fetch(cdpEndpoint + '/json/version')).status, 200);
  assert.equal(await controlled.locator('output').textContent(), 'DSH_CDP_OK');
  checks.push('Disabling CDP disconnects DSH while retaining the external browser, page and cookie');
  const report = { status: 'pass', browser: browser.name, platform: process.platform, checks };
  await mkdir(join(root, 'docs/evidence'), { recursive: true });
  await writeFile(join(root, 'docs/evidence/browser-use.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  client?.close(); await core.stop();
  await cdpInspector?.close();
  if (cdpChild && cdpChild.exitCode === null) {
    cdpChild.kill('SIGTERM');
    await new Promise<void>(resolve => cdpChild!.once('exit', () => resolve()));
  }
  await new Promise<void>(resolve => page.close(() => resolve()));
}
