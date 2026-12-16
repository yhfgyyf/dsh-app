// Pinned to Harness 0.3.0-rc.2. invoke_tool forwards cua_run_code with a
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
  patch('dsh-tool-registry-ptc/lib/index.js', 'db4acbe7220ab4b9dbff6b7ecf1865b70a6ea78221a23edb01cb46db00667f4c',
    source => source.replaceAll('parentCallId: exec.callId,', 'parentCallId: loggedParent(toolName, exec),') + '\n' + loggedParent + '\n');
  // The zstd worker embeds its own copy of the JSONL scanner.
  for (const [file, sha] of [
    ['index.js', '062bedf05da1c2963f1549e2dcdff875cee774e92aeef1493078df1309a3ff05'],
    ['worker.cjs', '3dafae3b76d6ac43096aa5a7ed7a7657762ed2bc57ed837ea39d2fdaba79f3de'],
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
