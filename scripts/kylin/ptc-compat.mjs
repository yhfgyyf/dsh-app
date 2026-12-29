// Pinned to Harness 0.4.1-alpha.1. invoke_tool forwards cua_run_code with a
// private execution ID, but never publishes a tool/call for that ID.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function loggedParent(toolName, exec) {
  if (toolName === 'cua_run_code' && exec.callId !== exec.rootCallId && exec.callId.endsWith(':invoke')) {
    return exec.callId.slice(0, -':invoke'.length);
  }
  return exec.callId;
}

// Called only after the normal reader rejects a parent. Rebuild the edge only
// for a still-open, recorded invoke_tool -> cua_run_code -> cua chain.
function restoreCuaParents(events) {
  const calls = new Map();
  return events.map(event => {
    const data = event.data;
    if (event.type === 'turn/start' || event.type === 'step/end') calls.clear();
    if (event.type === 'tool/result') calls.delete(data.message.toolCallId);
    const nested = event.type === 'tool/ptc-dispatch-start';
    if (event.type === 'tool/call' || nested) {
      if (data.name === 'invoke_tool') {
        let args = data.arguments;
        if (typeof args === 'string') {
          try { args = JSON.parse(args); } catch { return event; }
        }
        if (args?.name === 'cua_run_code') {
          calls.set(nested ? data.subCallId : data.callId, nested ? data.rootCallId : data.callId);
        }
      }
    } else if (event.type === 'tool/ptc-dispatch') calls.delete(data.subCallId);
    else return event;
    const { rootCallId, parentCallId, subCallId } = data;
    if (data.name !== 'cua' || !parentCallId?.endsWith(':invoke')) return event;
    const parent = parentCallId.slice(0, -':invoke'.length);
    if (calls.get(parent) !== rootCallId || !subCallId.startsWith(parentCallId + ':ptc:') ||
        !/^[1-9]\d*$/.test(subCallId.slice(parentCallId.length + 5))) return event;
    return { ...event, data: { ...data, parentCallId: parent } };
  });
}

export function patchKylinPtc(runtime) {
  const modules = join(runtime, 'node_modules/@deepseek-ai');
  function patch(file, sha, edit) {
    const path = join(modules, file);
    const source = readFileSync(path, 'utf8');
    if (createHash('sha256').update(source).digest('hex') !== sha) throw new Error('Review PTC compatibility for ' + file);
    writeFileSync(path, edit(source));
  }
  patch('dsh-tool-registry-ptc/lib/index.js', 'a073cbf454814672acca052e0a209eed3a28cc59dda118354cf27201c4536776',
    source => source.replaceAll('parentCallId: exec.callId,', 'parentCallId: loggedParent(toolName, exec),') + '\n' + loggedParent + '\n');
  // The zstd worker embeds its own copy of the JSONL scanner.
  for (const [file, sha] of [
    ['index.js', '908596d718d89051d6a4d487a34fa47139f908e4077ee4938a3058a88c68ceb3'],
    ['worker.cjs', '843eb0e65e4f2e6bb48f0e7cbe2c3bd3c02f71c10fd69225f89cd3159c064afb'],
  ]) {
    patch('dsh-session-persistence-jsonl/lib/' + file, sha, source => source.replace(
      'const artifact = this.restore.finish();\n\t\tassertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES);',
      `let artifact = this.restore.finish();
    try {
      assertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES);
    } catch (error) {
      if (error.message !== 'PTC parentCallId does not belong to rootCallId') throw error;
      artifact = { ...artifact, events: restoreCuaParents(artifact.events) };
      assertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES);
    }`) + '\n' + restoreCuaParents + '\n');
  }
}

if (import.meta.main) patchKylinPtc(process.argv[2]);
