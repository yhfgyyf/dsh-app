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
  const vswhere = join(process.env['ProgramFiles(x86)']!, 'Microsoft Visual Studio/Installer/vswhere.exe');
  const vs = execFileSync(vswhere, ['-latest','-products','*','-requires','Microsoft.VisualStudio.Component.VC.Tools.x86.x64','-property','installationPath'],{encoding:'utf8'}).trim();
  assert(vs, 'Visual Studio C++ x64 build tools required');
  const setup = join(vs,'VC/Auxiliary/Build/vcvars64.bat');
  const build = mkdtempSync(join(tmpdir(),'ask-host-'));
  const compile = join(build,'compile.cmd');
  copyFileSync(join(root,'scripts/ask-dsh-host.c'),join(build,'ask-dsh-host.c'));
  writeFileSync(compile, [
    '@echo off',
    'call "'+setup+'" || exit /b 1',
    'cl /nologo /O2 /MT /W4 /Fe:ask-dsh.exe ask-dsh-host.c /link shell32.lib /SUBSYSTEM:WINDOWS',
    '',
  ].join('\r\n'));
  execFileSync(process.env.ComSpec!, ['/d','/c','compile.cmd'],{cwd:build,windowsHide:true});
  copyFileSync(join(build,'ask-dsh.exe'),host);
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
    const body = Buffer.from(JSON.stringify({op:'status',id:randomUUID(),secret:'b'.repeat(64),text:'测试'}));
    const size = Buffer.alloc(4); size.writeUInt32LE(body.length);
    output.child.stdin!.end(Buffer.concat([size, body]));
    const {stdout} = await output;
    assert.equal(stdout.readUInt32LE(), stdout.length-4);
    assert.equal(JSON.parse(stdout.subarray(4).toString()).ok,true);
    console.log('Ask DSH Windows native messaging GUI shim and named pipe passed');
  } finally { server.close(); }
}
