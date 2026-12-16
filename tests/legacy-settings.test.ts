import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { prepareLegacySettings, migrateProgressiveOverride, migrateRuntimePluginNames, migrateRetiredScheduleBundle, migrateSpeechOverlay } from '../src/runtime/legacy-settings.ts';

const yaml = createRequire(new URL('../.runtime/package.json', import.meta.url))('yaml');
test('Kylin speech preferences move out of the read-only overlay without losing other plugin settings', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-speech-'));
  const overlay = join(home, 'desktop.patch.yml'), editable = join(home, 'cordis.patch.yml');
  const before = `# retain
- id: other
  config: { path: !!js dshHomePath('other') }
- id: speech-to-text
  disabled: false
  config: { defaultProvider: deepseek-asr, language: en }
- id: speech-to-text
  config: { defaultProvider: sensevoice-local, language: zh }
`;
  const prior = '- id: other\n  disabled: true\n- id: speech-to-text\n  config: { defaultProvider: auto, autoOrder: [sensevoice-local] }\n';
  try {
    await writeFile(overlay, before);
    await writeFile(editable, prior);
    await migrateSpeechOverlay(home, yaml);
    const result = await readFile(overlay, 'utf8');
    assert.match(result, /# retain/);
    assert.match(result, /!!js dshHomePath/);
    assert.deepEqual(yaml.parseDocument(result).toJS().slice(1), [{ id: 'speech-to-text', disabled: false }]);
    const updated = await readFile(editable, 'utf8');
    assert.deepEqual(yaml.parse(updated), [{ id: 'other', disabled: true },
      { id: 'speech-to-text', config: { defaultProvider: 'sensevoice-local', language: 'zh', autoOrder: ['sensevoice-local'] } }]);
    assert.equal(await readFile(overlay + '.before-0.1.66', 'utf8'), before);
    assert.equal(await readFile(editable + '.before-0.1.66', 'utf8'), prior);
    await migrateSpeechOverlay(home, yaml);
    assert.equal(await readFile(editable, 'utf8'), updated);
    assert.equal(await readFile(overlay, 'utf8'), result);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('Kylin speech migration leaves dynamic overrides and custom plugin declarations alone', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-speech-'));
  const overlay = join(home, 'desktop.patch.yml');
  const before = '- insert: [{id: speech-to-text, name: custom}]\n- id: speech-to-text\n  config: { defaultProvider: !!js provider() }\n';
  try {
    await writeFile(overlay, before);
    await migrateSpeechOverlay(home, yaml);
    assert.equal(await readFile(overlay, 'utf8'), before);
    await assert.rejects(readFile(join(home, 'cordis.patch.yml')), { code: 'ENOENT' });
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('0.2.2 profile migration preserves live YAML expressions through the Include dialect', async () => {
  const requireRuntime = createRequire(new URL('../.runtime/package.json', import.meta.url));
  const { parseEntryYaml: parse, stringifyEntryYaml: stringify } = await import(pathToFileURL(requireRuntime.resolve('@deepseek-ai/cordis-plugin-include')).href);
  const dialect = { parse, stringify };
  const home = await mkdtemp(join(tmpdir(), 'dsh-profile-expression-'));
  const file = join(home, 'cordis.patch.yml');
  const original = "- id: llm-deepseek\n  name: '@deepseek-ai/dsh-llm-deepseek'\n  disabled: !!js process.platform === 'win32'\n";
  await writeFile(file, original);
  try {
    const before = dialect.parse(original);
    await migrateRuntimePluginNames([file], dialect);
    const after = dialect.parse(await readFile(file, 'utf8'));
    assert.deepEqual(after[0].disabled, before[0].disabled);
    assert.equal(after[0].name, '@deepseek-ai/dsh-llm-deepseek-api-key');
    assert.equal(await readFile(file + '.before-0.2.3-alpha.2', 'utf8'), original);
  } finally { await rm(home, { recursive: true, force: true }); }
});
test('schedule promotion removes only its retired bundle and preserves an exact rollback document', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-profile-v022-'));
  const file = join(home, 'package.json');
  const manifest = { private: true, dependencies: { custom: 'file:custom' }, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-experimental-schedule-bundle', 'custom'] } } };
  const original = JSON.stringify(manifest, null, 4) + '\n';
  await writeFile(file, original);
  try {
    await migrateRetiredScheduleBundle(home);
    const migrated = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(migrated, { ...manifest, dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', 'custom'] } } });
    assert.equal(await readFile(file + '.before-0.2.2-alpha.2', 'utf8'), original);
    const once = await readFile(file, 'utf8');
    await migrateRetiredScheduleBundle(home);
    assert.equal(await readFile(file, 'utf8'), once);
    assert.equal(await readFile(file + '.before-0.2.2-alpha.2', 'utf8'), original);
  } finally { await rm(home, { recursive: true, force: true }); }
});
test('0.2 upgrades the explicit DeepSeek plugin name while preserving models, secrets and the original profile', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-profile-v020-'));
  const file = join(home, 'cordis.patch.yml');
  const rows = [
    { id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek', config: { models: [{ id: 'retained-model' }], apiKey: 'test-fixture-only' } },
    { id: 'custom', name: 'custom-provider', config: { name: '@deepseek-ai/dsh-llm-deepseek' } },
    { insert: [{ id: 'second', name: '@deepseek-ai/dsh-llm-deepseek', disabled: true }] },
  ];
  const original = '# preserve the exact original\n' + yaml.stringify(rows);
  await writeFile(file, original);
  try {
    await migrateRuntimePluginNames([file, join(home, 'missing.yml')], yaml);
    const migrated = yaml.parse(await readFile(file, 'utf8'));
    assert.equal(migrated[0].name, '@deepseek-ai/dsh-llm-deepseek-api-key');
    assert.deepEqual(migrated[0].config, rows[0].config);
    assert.deepEqual(migrated[1], rows[1]);
    assert.deepEqual(migrated[2].insert[0], { ...rows[2].insert![0], name: '@deepseek-ai/dsh-llm-deepseek-api-key' });
    assert.equal(await readFile(file + '.before-0.2.3-alpha.2', 'utf8'), original);
    const once = await readFile(file, 'utf8');
    await migrateRuntimePluginNames([file], yaml);
    assert.equal(await readFile(file, 'utf8'), once);
    assert.equal(await readFile(file + '.before-0.2.3-alpha.2', 'utf8'), original);
  } finally { await rm(home, { recursive: true, force: true }); }
});
test('legacy import merges shared models with existing desktop settings and migrates the selected preset once', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-settings-'));
  const shared = join(root, 'shared'), desktop = join(root, 'desktop');
  await mkdir(shared); await mkdir(desktop);
  const models = { 'llm-pi-ai': { providers: { fixture: { models: [{ id: 'retained' }] } } }, 'agent-presets': { default: 'code', modeSelectionEnabled: true } };
  const original = '# retain this comment\nui-onboarding:\n  welcomeNoticeVersion: 4\n';
  await writeFile(join(shared, 'settings.yaml'), yaml.stringify(models));
  await writeFile(join(desktop, 'settings.yaml'), original);
  try {
    await prepareLegacySettings(shared, desktop, yaml);
    const merged = yaml.parse(await readFile(join(desktop, 'settings.yaml'), 'utf8'));
    assert.deepEqual(merged['llm-pi-ai'], models['llm-pi-ai']);
    assert.deepEqual(merged['agent-preset-registry'], { selectedDefault: 'ptc', modeSelectionEnabled: true });
    assert.equal(merged['ui-onboarding'].welcomeNoticeVersion, 4);
    assert.equal(merged['agent-presets'], undefined);
    assert.equal(await readFile(join(desktop, 'settings.yaml.before-0.1.7'), 'utf8'), original);
    assert.deepEqual(yaml.parse(await readFile(join(shared, 'settings.yaml'), 'utf8')), models);
    await writeFile(join(desktop, 'settings.yaml.imported'), 'import finished');
    await writeFile(join(desktop, 'settings.yaml'), 'new profile settings');
    await prepareLegacySettings(shared, desktop, yaml);
    assert.equal(await readFile(join(desktop, 'settings.yaml'), 'utf8'), 'new profile settings');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the former local progressive-tools override migrates to the bundled fix without losing unrelated rows', async () => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-overrides-'));
  const file = join(home, 'desktop.patch.yml');
  const rows = [{ id: 'audit-bundle', config: { binary: '/test/dsh' } }, { id: 'progressive-tools', disabled: true }, { insert: [{ id: 'progressive-tools-local', name: 'file:///app/local-plugins/dsh-progressive-tools/lib/index.js', config: { optionalEagerTools: ['fixture'] } }] }];
  const original = yaml.stringify(rows);
  await writeFile(file, original);
  try {
    await migrateProgressiveOverride(home, yaml);
    assert.deepEqual(yaml.parse(await readFile(file, 'utf8')), [rows[0], { id: 'progressive-tools', disabled: false, config: { optionalEagerTools: ['fixture'] } }]);
    assert.equal(await readFile(file + '.before-0.2.3-alpha.2', 'utf8'), original);
    const once = await readFile(file, 'utf8');
    await migrateProgressiveOverride(home, yaml);
    assert.equal(await readFile(file, 'utf8'), once);
  } finally { await rm(home, { recursive: true, force: true }); }
});
