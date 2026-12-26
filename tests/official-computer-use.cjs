// Exercise the actual official settings against an isolated desktop profile.
// This test never grants macOS or application permissions and never operates another app.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { _electron } = require('../.runtime/node_modules/playwright-core');
const root = resolve(__dirname, '..');
const reports = join(root, '.test-data');
fs.mkdirSync(reports, { recursive: true });
const home = fs.mkdtempSync(join(reports, 'official-computer-use-'));
const data = join(home, 'data'), config = join(home, 'config');
fs.mkdirSync(data);
const report = { platform: process.platform, checks: [] };
const executable = process.env.DSH_TEST_EXECUTABLE;
const supported = ['win32', 'darwin'].includes(process.platform);
async function launch(restart) {
  const app = await _electron.launch({
    executablePath: executable || require('electron'),
    args: [...(executable ? [] : [root]), '--lang=zh-CN', '--use-mock-keychain', '--mute-audio'],
    env: { ...process.env, DSH_DESKTOP_DATA_DIR: data, DSH_HOME: config, DSH_DESKTOP_CONFIG_HOME: config, DSH_TELEMETRY_DISABLED: '1' },
  });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message.slice(0, 170)));
    const button = name => page.getByRole('button', { name, exact: true });
    await button('选择工作区').waitFor({ timeout: 35000 });
    const intro = page.getByRole('dialog', { name: '开始使用' });
    await intro.waitFor({ timeout: 1100 }).catch(() => {});
    if (await intro.isVisible()) await intro.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await page.locator('.desktop-computer, .desktop-computer-popover').count(), 0);
    assert.equal(await page.evaluate(() => Object.keys(window.dshDesktop).some(name => /computer/i.test(name))), false);
    assert.equal(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.some(item => item.label === '电脑操作') ?? false), false);
    await button('插件').first().click();
    const basic = page.locator('[data-plugin-panel]');
    await basic.waitFor();
    const row = basic.locator('[data-plugin-item="ui-cua"]');
    if (!supported) { assert.equal(await row.count(), 0); return; }
    await row.waitFor();
    assert.equal(await page.locator('[data-plugin-item="ui-cua"]').count(), 1);
    assert.equal(await page.evaluate(() => typeof window.dshDesktop.textures?.onFrame), 'function');
    await row.locator('button').first().click();
    const toggle = page.locator('[data-plugin-panel] [role=switch]').first();
    const panel = page.locator('[data-cua-settings]');
    assert.equal(await toggle.getAttribute('aria-checked'), String(restart));
    if (!restart) await toggle.click();
    await panel.waitFor();
    if (!restart) {
      const later = button('稍后');
      await later.waitFor({ timeout: 2300 }).catch(() => {});
      if (await later.isVisible()) await later.click();
    }
    const option = name => panel.getByRole('switch', { name, exact: true });
    const preview = option('显示实时预览'), animate = option('显示操作动画');
    const input = option('允许请求使用系统鼠标和键盘');
    await preview.waitFor(); await animate.waitFor(); await input.waitFor();
    assert.equal(await input.getAttribute('aria-checked'), 'false');
    assert.equal(await preview.getAttribute('aria-checked'), String(!restart));
    assert.equal(await animate.getAttribute('aria-checked'), String(!restart));
    if (process.platform === 'darwin') {
      await panel.getByText('DSH Computer Use.app', { exact: true }).first().waitFor();
      assert.equal(await panel.getByText('系统权限', { exact: true }).count(), 1);
    }
    assert.deepEqual(await panel.getByRole('alert').allInnerTexts(), []);
    report.checks.push(restart ? 'persisted official preferences' : 'single plugin entry and official platform provider');
    for (const control of [preview, animate]) {
      await control.click();
      await page.waitForFunction(([name, value]) => [...document.querySelectorAll('[data-cua-settings] [role=switch]')]
        .some(node => node.getAttribute('aria-label') === name && node.getAttribute('aria-checked') === value && !node.disabled),
        [await control.getAttribute('aria-label'), String(restart)]);
    }
    if (restart) {
      await toggle.click();
      await panel.waitFor({ state: 'detached' });
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      report.checks.push('disabled and detached');
    } else if (process.env.DSH_TEST_SCREENSHOT) await page.screenshot({ path: process.env.DSH_TEST_SCREENSHOT, scale: 'css' });
    assert.deepEqual(errors, []);
    console.log('Official Computer Use', report.checks);
  } finally { await app.close(); }
}
(async () => {
  await launch(false);
  const profile = join(data, 'core/profiles/desktop');
  if (supported) {
    // Upgraded profiles can have a saved CUA entry without the optional input
    // preference. That must retain the same opt-in behavior as a new install.
    const patch = join(profile, 'cordis.patch.yml');
    const saved = fs.readFileSync(patch, 'utf8');
    assert.match(saved, /id: ui-cua/);
    fs.writeFileSync(patch, saved.replace(/^ +blockSystemInput: true\r?\n/m, ''));
    await launch(true);
    report.checks.push('legacy profile still requires system input opt-in');
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(join(profile, 'local-plugins/package.json'))), { private: true });
  fs.writeFileSync(join(reports, 'official-computer-use.json'), JSON.stringify(report, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
