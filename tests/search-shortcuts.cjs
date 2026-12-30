// Verify Electron shortcuts against the real Desktop and its bundled host, with a private local mock model.
// Run after building: node tests/search-shortcuts.cjs. Set DSH_TEST_SIDE_PACKAGE to a built dsh-side-chat directory to include /side.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launch } = require('./isolated-desktop.cjs');
const modifier = process.platform === 'darwin' ? 'meta' : 'control';
const timeout = 10000;
const main = '[data-conversation-content][data-conversation-session]:not([data-conversation-session=""])';
const composer = '[contenteditable="true"][data-phase="plain"]';
const token = 'ZenzeroProbe';
const sideToken = 'CardamomProbe';
const marker = 'ArtichokeProbe';
const sidePath = process.env.DSH_TEST_SIDE_PACKAGE;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, title, waitMs = timeout) {
  const end = Date.now() + waitMs;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw Error(title);
}

// Synthetic text appears only in the assistant body, never in the prompt or title.
function fixture(answer) {
  return createServer(async (req, res) => {
    let body = '';
    for await (const part of req) body += part;
    if (req.url?.endsWith('/models')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-flash', object: 'model', owned_by: 'fixture' }] }));
      return;
    }
    if (!req.url?.endsWith('/messages')) { res.writeHead(404); res.end('{}'); return; }
    const { model, stream, messages, tools } = JSON.parse(body);
    const text = JSON.stringify(messages).includes('fixture-side') ? sideToken : tools?.length ? answer : '搜索测试标题';
    const message = { id: 'fixture', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 128, output_tokens: 0 } };
    if (!stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const emit = (type, payload) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...payload }) + '\n\n');
    emit('message_start', { message });
    emit('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
    emit('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
    emit('content_block_stop', { index: 0 });
    emit('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 64 } });
    emit('message_stop', {});
    res.end();
  });
}

(async () => {
  const fixtures = path.resolve(__dirname, '../.test-data');
  await fs.mkdir(fixtures, { recursive: true });
  const data = await fs.mkdtemp(path.join(fixtures, 'search-shortcuts-'));
  const core = path.join(data, 'data', 'core');
  const files = ['ts', 'txt'].map(ext => path.join(data, 'search-document.' + ext));
  const links = files.map(file => '[' + path.basename(file) + '](<' + file.replaceAll('\\', '/') + '>)').join('\n\n');
  const server = fixture('测试正文 ' + token + ' 主对话中出现一次。\n\n' + links);
  let app;
  try {
    await fs.mkdir(core, { recursive: true });
    if (sidePath) {
      const profile = path.join(core, 'profiles', 'desktop');
      const dest = path.join(profile, 'node_modules', 'dsh-side-chat');
      await fs.cp(path.resolve(sidePath), dest, { recursive: true });
      const manifest = JSON.parse(await fs.readFile(path.join(dest, 'package.json'), 'utf8'));
      assert.equal(manifest.name, 'dsh-side-chat');
      await fs.writeFile(path.join(profile, 'package.json'), JSON.stringify({
        name: 'dsh-profile-desktop', private: true, dependencies: { 'dsh-side-chat': 'file:' + path.resolve(sidePath) },
        dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'dsh-desktop-surface', 'dsh-side-chat'] } },
      }));
      console.log('Testing dsh-side-chat', manifest.version);
    }
    for (const file of files) {
      await fs.writeFile(file, Array.from({ length: 3000 }, (_, i) => '// Line ' + i + (i === 2468 ? ' ' + marker : '')).join('\n'));
    }
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    await fs.writeFile(path.join(core, 'desktop.patch.yml'), '- id: llm-deepseek\n  config:\n    baseURL: http://127.0.0.1:' + server.address().port + '\n    apiKeyEnv: DSH_DESKTOP_FIXTURE_KEY\n    maxTokens: 4096\n');
    app = await launch(data, core, { DSH_DESKTOP_FIXTURE_KEY: 'fixture-only' });
    const page = await app.firstWindow();
    page.setDefaultTimeout(timeout);
    await page.getByRole('button', { name: '账号菜单' }).waitFor({ timeout: 30000 });
    const welcome = page.getByRole('dialog', { name: '开始使用' });
    await welcome.waitFor({ timeout: 1600 }).catch(() => {});
    if (await welcome.isVisible()) await welcome.getByRole('button', { name: '关闭', exact: true }).click();

    const host = await app.browserWindow(page);
    const key = (keyCode, mods = [modifier], win = host) => win.evaluate((w, { keyCode, modifiers }) => {
      w.focus(); w.webContents.focus();
      for (const type of ['keyDown', 'keyUp']) w.webContents.sendInputEvent({ type, keyCode, modifiers });
    }, { keyCode, modifiers: mods });
    const focused = field => field.evaluate(e => e === document.activeElement);
    const showing = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(w => w.isVisible() && w.getTitle() === 'DSH 内容搜索'));
    const session = page.locator(main).first();
    const box = session.locator(composer).first();
    await box.waitFor({ state: 'visible' });
    const submit = async text => {
      await box.click();
      await page.keyboard.insertText(text);
      await page.keyboard.press('Enter');
    };
    await submit('fixture-alpha');
    await session.getByText(token, { exact: false }).first().waitFor({ timeout: 15000 });
    const id = await session.getAttribute('data-conversation-session');
    const locate = file => session.locator('button[title$="' + path.basename(file) + '"]').first();
    await locate(files[0]).waitFor();
    const find = async (target, needle, excluded) => {
      await target.click();
      await key('s');
      await until(showing, 'No visible external find window');
      const popup = await until(() => app.windows().find(w => w !== page), 'Missing external find webContents');
      const field = popup.getByLabel('搜索当前内容');
      await field.fill(needle.toLowerCase());
      await until(async () => (await popup.locator('output').innerText()) === '1/1', 'Unexpected search count for ' + needle);
      // A streaming reply can replace its ranges between browser round trips.
      const content = await until(() => page.evaluate(() => {
        const hits = CSS.highlights.get('desktop-content-results');
        return hits?.size === 1 && Array.from(hits)[0].toString();
      }), 'Expected exactly one nonempty DOM highlight');
      assert.equal(content, needle);
      if (excluded) {
        await field.fill(excluded);
        await until(async () => (await popup.locator('output').innerText()) === '0/0', 'Wrong panel was searched for ' + excluded);
      }
      return app.browserWindow(popup);
    };
    const popup = await find(box, token);
    const globalField = page.getByPlaceholder('搜索会话', { exact: true });
    const checkSearch = async () => {
      await until(async () => !await showing() && await focused(globalField), 'Expected focus in the session search');
      assert.equal(await page.evaluate(() => CSS.highlights.has('desktop-content-results')), false);
    };
    await key('f', [modifier], popup);
    await checkSearch();
    console.log('PASS main conversation search, external window and switch to session search');
    await key('Escape', []);
    await key('n');
    await until(async () => id !== await session.getAttribute('data-conversation-session'), 'Creating another session failed');
    await key('f');
    await checkSearch();
    await globalField.fill(token);
    const hit = page.locator('[data-sidebar-scrollport] mark').filter({ hasText: token }).first();
    await hit.waitFor();
    await page.getByText('搜索测试标题', { exact: true }).first().waitFor();
    await hit.click();
    await until(async () => id === await session.getAttribute('data-conversation-session'), 'The result did not open the original session');
    console.log('PASS session full-text search finds a body-only match and opens the original session');

    for (const file of files) {
      await locate(file).click();
      if (file.endsWith('.txt')) await page.locator('[data-document-preview="text"]:visible .cm-content').waitFor();
      const cm = page.locator('[data-code-viewer]:visible');
      const editor = cm.locator('.cm-content');
      await editor.waitFor();
      assert(!(await editor.innerText()).includes(marker), 'Distant line should not be mounted before searching');
      await editor.click();
      await key('s');
      const field = cm.locator('[data-search-field] input[name="search"]');
      await field.waitFor();
      await until(() => focused(field), 'Expected focus in CodeMirror search');
      assert.equal(await showing(), false);
      await field.fill(marker);
      await field.press('Enter');
      await until(async () => (await editor.innerText()).includes('Line 2468 ' + marker), 'CodeMirror did not navigate to the distant line');
      assert.equal(await cm.locator('.cm-searchMatch-selected').innerText(), marker);
      await key('s');
      await until(() => field.evaluate(e => e === document.activeElement && e.selectionStart === 0 && e.selectionEnd === e.value.length), 'Expected CodeMirror query reuse');
      assert.equal(await showing(), false);
      await key('f');
      await checkSearch();
      await key('Escape', []);
      console.log('PASS', path.extname(file), 'CodeMirror search, line 2469/3000, reuse and session search');
    }
    // Native DOM selection misses virtualized lines. Hover the actual draft chip without submitting.
    const editor = page.locator('[data-document-preview="text"]:visible .cm-content');
    await editor.click();
    const expected = await fs.readFile(files[1], 'utf8');
    await key('a');
    // The renderer captures selectionchange on the next animation frame.
    await until(() => editor.evaluate((e, size) => e.dshReadSelection?.().length === size, expected.length), 'Editor did not select all lines');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const action = page.getByRole('button', { name: '引用文本到主会话', exact: true });
    await action.waitFor();
    await action.click();
    const chip = box.locator('[data-quote-preview-text]').last();
    await chip.scrollIntoViewIfNeeded();
    const bounds = await chip.boundingBox();
    await host.evaluate((w, box) => {
      w.focus();
      w.webContents.sendInputEvent({ type: 'mouseMove', x: 1, y: 1 });
      w.webContents.sendInputEvent({ type: 'mouseMove', x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
    }, bounds);
    const full = await page.locator('[data-quote-popover]').first().textContent();
    assert.ok(full === expected, 'The full quote must exactly match the entire original file');
    console.log('PASS long CodeMirror quote includes all', expected.length, 'source characters');
    await key('Escape', []);
    await box.click();
    await key('a');
    await page.keyboard.press('Backspace');
    await chip.waitFor({ state: 'hidden' });
    const mainWindow = await find(box, token);
    await key('Escape', [], mainWindow);
    await until(async () => !await showing(), 'External search did not close');
    console.log('PASS focus returns to the main conversation with the file open');
    if (sidePath) {
      await submit('/side fixture-side');
      const side = page.locator('[data-side-chat-session] [data-conversation-content]');
      await side.getByText(sideToken, { exact: false }).first().waitFor({ timeout: 15000 });
      const child = await find(side.locator(composer).first(), sideToken, token);
      await key('Escape', [], child);
      await until(async () => !await showing(), 'Side search did not close');
      await find(box, token, sideToken);
      console.log('PASS /side and main conversation search scopes');
    }
  } finally {
    try { await app?.close(); }
    finally {
      server.close();
      await fs.rm(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
