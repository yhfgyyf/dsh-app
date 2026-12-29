// Real Desktop Host, renderer and IPC. Substitute only the native dialog response.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { launch } = require('./isolated-desktop.cjs');

const root = resolve(__dirname, '..');
fs.mkdirSync(join(root, '.test-data'), { recursive: true });
const home = fs.mkdtempSync(join(root, '.test-data/workspace-picker-'));
const config = join(home, 'config');
const existing = join(home, '已有 项目'), created = join(home, '新建 项目');
fs.mkdirSync(existing);

async function run(restart) {
  const client = await launch(home, config);
  try {
    const page = await client.firstWindow();
    page.setDefaultTimeout(12000);
    const button = name => page.getByRole('button', { name, exact: true });
    const add = button('添加工作区');
    const pick = button('选择工作区');
    const item = page.getByRole('menuitem', { name: /添加工作区/ });
    // A narrow desktop keeps the add button on the rail, but unmounts its
    // workspace tree. Use the real toggle and restore the layout after checking.
    const expectRows = async (...names) => {
      const collapsed = await page.locator('[data-sidebar-collapsed="true"]').count() > 0;
      if (collapsed) await button('打开侧边栏').first().click();
      for (const name of names) await page.getByRole('treeitem', { name, exact: true }).waitFor();
      if (collapsed) await button('收起侧边栏').first().click();
    };
    await pick.waitFor({ timeout: 35000 });
    assert.equal(await page.evaluate(() => globalThis.__DSH_DIRECTORY_PICKER_BACKEND__?.kind), 'native');
    await add.waitFor();
    const intro = page.getByRole('dialog', { name: '开始使用' });
    await intro.waitFor({ timeout: 1200 }).catch(() => {});
    if (await intro.isVisible()) await intro.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await add.count(), 1);
    // The default session can still dismiss the picker during startup.
    await page.locator('[data-conversation-content][data-conversation-session]:not([data-conversation-session=""]) [contenteditable="true"][data-phase="plain"]').first().waitFor({ state: 'attached' });
    await pick.click();
    await item.waitFor();
    assert.equal(await item.count(), 1);
    if (restart) {
      await page.keyboard.press('Escape');
      await expectRows('已有 项目', '新建 项目');
      console.log('Restart retained both workspaces and both entry points.');
      return;
    }
    await client.evaluate(({ dialog }, { existing, created }) => {
      const fs = process.getBuiltinModule('fs');
      globalThis.pickerCalls = [];
      dialog.showOpenDialog = async (owner, options) => {
        const n = globalThis.pickerCalls.push([!!owner, options.properties]);
        if (n === 3) fs.mkdirSync(created);
        return { canceled: n === 1, filePaths: n === 1 ? [] : [n === 2 ? existing : created] };
      };
    }, { existing, created });
    const calls = () => client.evaluate(() => globalThis.pickerCalls);
    await item.click();
    await item.waitFor({ state: 'hidden' });
    assert.deepEqual(await calls(), [[true, ['openDirectory', 'createDirectory']]]);
    assert.equal(await page.getByRole('treeitem', { name: /已有 项目|新建 项目/ }).count(), 0);
    await add.click();
    await expectRows('已有 项目');
    await pick.filter({ hasText: '已有 项目' }).waitFor();
    await pick.click();
    await item.click();
    await expectRows('新建 项目');
    await pick.filter({ hasText: '新建 项目' }).waitFor();
    assert.deepEqual(await calls(), Array(3).fill([true, ['openDirectory', 'createDirectory']]));
    assert.ok(fs.statSync(created).isDirectory());
    console.log('Native picker IPC, cancel, existing and new folder passed.');
  } finally {
    await client.close();
  }
}

(async () => {
  await run(false);
  await run(true);
  const profile = join(home, 'data/core/profiles/desktop');
  assert.deepEqual(JSON.parse(fs.readFileSync(join(profile, 'local-plugins/package.json'))), { private: true });
  assert.ok(!fs.existsSync(join(profile, 'node_modules/dsh-desktop-workspace-picker')));
})().finally(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }))
  .catch(error => { console.error(error); process.exitCode = 1; });
