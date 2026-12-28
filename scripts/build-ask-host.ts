import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';

export async function buildAskHost(root: string, runtime: string) {
  const host = join(runtime, 'bin/ask-dsh.exe');
  const compiler = join(process.env.SystemRoot!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  execFileSync(compiler, ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/out:' + host, join(root, 'scripts/AskDshHost.cs')], { windowsHide: true });
  const pe = readFileSync(host);
  assert.equal(pe.readUInt16LE(pe.readUInt32LE(60) + 24 + 68), 2, 'Native host must have the GUI subsystem');
  assert.equal(spawnSync(host, ['chrome-extension://unexpected/'], {windowsHide:true}).status, 2);
  const dir = mkdtempSync(join(tmpdir(), 'ask dsh '));
  const base = join(dir, 'core/ask-dsh');
  mkdirSync(base, {recursive:true});
  const origin = 'chrome-extension://aaolngmaabbdffggmiihabclplofakim/';
  const endpoint = '\\\\.\\pipe\\ask-dsh-' + randomUUID();
  copyFileSync(join(root, 'plugins/dsh-ask-dsh/src/native.cjs'), join(base, 'native.cjs'));
  writeFileSync(join(base, 'native.json'), JSON.stringify({origin,endpoint}));
  const server = createServer(client => {
    let payload = '';
    client.setEncoding('utf8');
    client.on('data', part => { payload += part; if (payload.endsWith('\n')) client.end(JSON.stringify({ok: JSON.parse(payload).text==='测试'})); });
  });
  server.listen(endpoint);
  await once(server,'listening');
  try {
    const output = promisify(execFile)(host, [origin], {env:{...process.env,DSH_DESKTOP_DATA_DIR:dir},encoding:'buffer',timeout:10000,windowsHide:true});
    const body = Buffer.from(JSON.stringify({op:'status',text:'测试'}));
    const size = Buffer.alloc(4); size.writeUInt32LE(body.length);
    output.child.stdin!.end(Buffer.concat([size, body]));
    const {stdout} = await output;
    assert.equal(stdout.readUInt32LE(), stdout.length-4);
    assert.equal(JSON.parse(stdout.subarray(4).toString()).ok,true);
    console.log('Ask DSH Windows native messaging GUI shim and named pipe passed');
  } finally { server.close(); }
}
