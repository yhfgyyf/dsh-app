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
  // The verified Desktop 0.1.68 ABI1 base already contains this exact adaptation.
  const hash = createHash('sha256').update(source).digest('hex');
  if (hash === '5d35122f33ba3c4bfdbf63db226ba23a24ad31e1fea969cc0d532f8be0221b66') return;
  const anchor = 'const patchPath = join(dir, PROFILE_PATCH_FILENAME);\n\tconst patches = options.userLayer !== false';
  if (hash !== '8e97068b4f542385adadc8b14e77c66afb9ec67c9f58dda028c72146ee8ca1d6' ||
      source.split(anchor).length !== 2) throw new Error('Review the Kylin voice input adapter against dsh-app-boot');
  writeFileSync(path, source.replace(anchor, 'deduplicateDesktopVoice(layers);\n\t' + anchor) + '\n' + deduplicateDesktopVoice + '\n');
}

if (import.meta.main) patchKylinVoice(process.argv[2]);
