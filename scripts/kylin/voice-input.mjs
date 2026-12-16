import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The desktop supplies the local microphone stack. Keep the optional bundle
// for its settings page and cloud provider without touching the saved profile.
function deduplicateDesktopVoice(layers) {
  const surface = layers.find(layer => layer.packageName === 'dsh-desktop-surface');
  const voice = layers.find(layer => layer.packageName === '@deepseek-ai/dsh-experimental-voice-input-bundle');
  if (!surface || !voice) return;
  const shared = new Set(['speech-to-text', 'speech-to-text-sensevoice', 'api-speech-to-text', 'ui-voice-input']);
  const owned = new Map(surface.patches.flatMap(patch => patch.insert ?? [])
    .filter(row => shared.has(row.id)).map(row => [row.id, row.name]));
  for (const patch of voice.patches) {
    if (patch.insert) patch.insert = patch.insert.filter(row => !owned.has(row.id) || owned.get(row.id) !== row.name);
  }
}

// Both ConfigEditor and hot reload rebuild the layers from disk. Applying the
// rule in the common loader keeps those reads consistent with initial boot.
export function patchKylinVoice(runtime) {
  const path = join(runtime, 'node_modules/@deepseek-ai/dsh-app-boot/lib/index.js');
  const source = readFileSync(path, 'utf8');
  const anchor = 'const patchPath = join(dir, PROFILE_PATCH_FILENAME);\n\tconst patches = options.userLayer !== false';
  if (createHash('sha256').update(source).digest('hex') !== '74e71a1b6171de0ff188e2585a7e7ae5d1dd4d0714a199f11a7a3f25401c684a' ||
      source.split(anchor).length !== 2) throw new Error('Review the Kylin voice input adapter against dsh-app-boot');
  writeFileSync(path, source.replace(anchor, 'deduplicateDesktopVoice(layers);\n\t' + anchor) + '\n' + deduplicateDesktopVoice + '\n');
}

if (import.meta.main) patchKylinVoice(process.argv[2]);
