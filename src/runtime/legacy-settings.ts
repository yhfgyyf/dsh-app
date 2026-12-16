import { access, copyFile, lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

type Sections = Record<string, Record<string, unknown>>;
type Yaml = { parse(text: string): Sections | null; stringify(value: unknown): string };

/** ConfigEditor can write the desktop home patch, but not the legacy command-line overlay.
 * Move only static speech settings. Keep the effective (last) config and other overrides intact. */
export async function migrateSpeechOverlay(stateHome: string, yaml: any) {
  const overlay = join(stateHome, 'desktop.patch.yml'), home = join(stateHome, 'cordis.patch.yml');
  const stat = (file: string) => lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!(await stat(overlay))?.isFile()) return;
  const original = await readFile(overlay, 'utf8');
  if (!original.includes('speech-to-text')) return;
  const source = yaml.parseDocument(original);
  if (source.errors.length || !yaml.isSeq(source.contents)) return;
  const match = (row: any) => yaml.isMap(row) && row.get('id') === 'speech-to-text' && !row.has('insert') &&
    (!row.has('name') || row.get('name') === '@deepseek-ai/dsh-experimental-speech-to-text') && row.has('config');
  const rows = source.contents.items.filter(match);
  if (!rows.length) return;
  const info = await stat(home);
  if (info && !info.isFile()) return;
  const previous = info ? await readFile(home, 'utf8') : undefined;
  const target = yaml.parseDocument(previous || '[]');
  if (!target.contents) target.contents = target.createNode([]);
  if (target.errors.length || !yaml.isSeq(target.contents)) return;
  const current = target.contents.items.findLast(match);
  for (const row of [...rows, ...(current ? [current] : [])]) {
    const config = row.get('config');
    if (!yaml.isMap(config)) return;
    let dynamic = false;
    yaml.visit(config, (_: unknown, node: any) => { if (node?.tag || node?.anchor || yaml.isAlias(node)) dynamic = true; });
    if (dynamic) return;
  }
  const config = rows.at(-1).get('config');
  if (!config.has('autoOrder')) config.set('autoOrder', target.createNode(['sensevoice-local']));
  if (current) current.set('config', config);
  else target.contents.add(target.createNode({ id: 'speech-to-text', config }));
  for (const row of rows) {
    row.delete('config');
    if (row.items.every((item: any) => ['id', 'name'].includes(item.key.value))) source.contents.delete(source.contents.items.indexOf(row));
  }
  const save = async (path: string, before: string | undefined, text: string) => {
    if (text === before) return;
    if (before !== undefined) {
      const backup = path + '.before-0.1.66';
      await writeFile(backup, before, { flag: 'wx', mode: 0o600 }).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST' || await readFile(backup, 'utf8') !== before) throw error;
      });
      if (await readFile(path, 'utf8') !== before) throw new Error('Speech settings changed during migration');
    } else {
      await writeFile(path, text, { flag: 'wx', mode: 0o600 });
      return;
    }
    const temporary = path + '.' + process.pid + '.tmp';
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  };
  // If interrupted, the old, higher-priority overlay stays effective until the second write.
  await save(home, previous, String(target));
  await save(overlay, original, String(source));
}

/** Scheduling is built in from 0.2.2; retain the former activation list for rollback. */
export async function migrateRetiredScheduleBundle(profileDir: string) {
  const file = join(profileDir, 'package.json');
  const original = await readFile(file, 'utf8');
  const manifest = JSON.parse(original);
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !bundles.includes('@deepseek-ai/dsh-experimental-schedule-bundle')) return;
  manifest.dsh.profile.bundles = bundles.filter((name: string) => name !== '@deepseek-ai/dsh-experimental-schedule-bundle');
  await copyFile(file, `${file}.before-0.2.2-alpha.2`, constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  await rename(temporary, file);
}

/** The former DeepSeek plugin became a transport library in DSH 0.2. */
export async function migrateRuntimePluginNames(files: string[], yaml: { parse(text: string): any; stringify(value: unknown): string }) {
  for (const file of files) {
    const original = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (original === undefined) continue;
    const rows = yaml.parse(original);
    if (!Array.isArray(rows)) continue;
    let changed = false;
    const visit = (entries: any[]) => {
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.name === '@deepseek-ai/dsh-llm-deepseek') {
          entry.name = '@deepseek-ai/dsh-llm-deepseek-api-key';
          changed = true;
        }
        if (entry.id === 'llm-deepseek' || entry.name === '@deepseek-ai/dsh-llm-deepseek-api-key') {
          for (const model of Array.isArray(entry.config?.models) ? entry.config.models : []) {
            if (!model || typeof model !== 'object' || !Object.hasOwn(model, 'imageMaxBytes')) continue;
            model.imageTargetBytes ??= model.imageMaxBytes;
            delete model.imageMaxBytes;
            changed = true;
          }
        }
        if (Array.isArray(entry.insert)) visit(entry.insert);
      }
    };
    visit(rows);
    if (!changed) continue;
    await copyFile(file, `${file}.before-0.2.3-alpha.2`, constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    const temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, yaml.stringify(rows), { mode: 0o600 });
    await rename(temporary, file);
  }
}

/** Preserve the former shared settings before the official per-profile import. */
export async function prepareLegacySettings(configHome: string, stateHome: string, yaml: Yaml) {
  const target = join(stateHome, 'settings.yaml');
  if (await access(`${target}.imported`).then(() => true, () => false)) return;
  const read = async (file: string) => readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  const local = await read(target);
  const shared = configHome === stateHome ? undefined : await read(join(configHome, 'settings.yaml')) ?? await read(join(configHome, 'settings.yaml.imported'));
  if (local === undefined && shared === undefined) return;
  const sections: Sections = { ...yaml.parse(shared ?? '') };
  for (const [key, value] of Object.entries(yaml.parse(local ?? '') ?? {})) sections[key] = { ...sections[key], ...value };
  const presets = sections['agent-presets'];
  if (presets) {
    const { default: defaultPreset, ...rest } = presets;
    const aliases: Record<string, string> = { code: 'ptc', guardian: 'audit' };
    sections['agent-preset-registry'] = {
      ...rest,
      ...(typeof defaultPreset === 'string' ? { selectedDefault: aliases[defaultPreset] ?? defaultPreset } : {}),
      ...sections['agent-preset-registry'],
    };
    delete sections['agent-presets'];
  }
  await mkdir(stateHome, { recursive: true });
  // Retain the exact old document, including comments and sections rejected by upstream.
  if (local !== undefined) await copyFile(target, `${target}.before-0.1.7`, constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  const temporary = `${target}.${process.pid}.tmp`;
  await writeFile(temporary, yaml.stringify(sections), { mode: 0o600 });
  await rename(temporary, target);
}

/** Retire our former file-URL override now that its fixes ship in the bundle. */
export async function migrateProgressiveOverride(stateHome: string, yaml: { parse(text: string): any; stringify(value: unknown): string }) {
  const file = join(stateHome, 'desktop.patch.yml');
  const original = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (original === undefined) return;
  const rows = yaml.parse(original);
  if (!Array.isArray(rows)) return;
  const inserted = rows.flatMap(row => row.insert ?? []);
  let legacy = inserted.find(row => row.id === 'progressive-tools-local' && typeof row.name === 'string' && /local-plugins[/\\]dsh-progressive-tools[/\\]lib[/\\]index\.js$/.test(row.name));
  if (!legacy) {
    const schemaOverride = inserted.find(row => row.id === 'progressive-tools-invoke-schema' && typeof row.name === 'string' && /[/\\]local-plugins[/\\]progressive-invoke-schema\.mjs$/.test(row.name));
    if (schemaOverride) {
      const bytes = await readFile(schemaOverride.name).catch(() => undefined);
      if (bytes && createHash('sha256').update(bytes).digest('hex') === '74d106d6f2d346e2ebe94356dc997cba22770469985f375d2f2c6dde6743688a') legacy = schemaOverride;
    }
  }
  if (!legacy) return;
  const next = rows.map(row => row.id === 'progressive-tools' ? { ...row, disabled: legacy.disabled ?? false, config: { ...row.config, ...legacy.config } } : row.insert ? { ...row, insert: row.insert.filter((entry: any) => entry !== legacy) } : row).filter(row => !row.insert || row.insert.length);
  if (!next.some(row => row.id === 'progressive-tools')) next.push({ id: 'progressive-tools', disabled: legacy.disabled ?? false, config: legacy.config ?? {} });
  await copyFile(file, `${file}.before-0.2.3-alpha.2`, constants.COPYFILE_EXCL).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, yaml.stringify(next), { mode: 0o600 });
  await rename(temporary, file);
}
