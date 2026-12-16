/** Kylin uses the same Host consent checks, tool registry and agent lifetime as the upstream providers. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Schema from '@deepseek-ai/schemastery';
import { installCua } from '@deepseek-ai/dsh-cua';
import { CuaConfigFields } from '@deepseek-ai/dsh-cua/config';

export const name = 'cua-kylin';
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents'];
export const Config = Schema.object(CuaConfigFields);

function createChannel(_owner, { helperPath }) {
  // Only pass desktop/session variables to the isolated helper. Never evaluate user commands.
  const env = {};
  for (const key of ['HOME', 'DISPLAY', 'XAUTHORITY', 'LANG', 'XDG_RUNTIME_DIR', 'XDG_SESSION_ID',
    'XDG_SESSION_TYPE', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'LD_LIBRARY_PATH']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const proc = spawn(join(process.env.DSH_DESKTOP_RUNTIME_ROOT, 'dependencies/python/bin/python3'),
    ['-I', '-B', '-u', helperPath], { env, stdio: ['pipe', 'pipe', 'ignore'] });
  const done = new Promise((resolve, reject) => {
    proc.once('error', reject);
    proc.once('close', resolve);
  });
  return {
    stdin: proc.stdin, stdout: proc.stdout, done, waitForClose: () => done,
    close() {
      proc.stdin.end();
      if (proc.exitCode === null) proc.kill('SIGTERM');
    },
  };
}

export function apply(ctx, config) {
  installCua(ctx, { ...config, requireSystemInputApproval: true }, {
    helperPath: fileURLToPath(new URL('./cua-x11.py', import.meta.url)), createChannel,
    acceptsPidSelector: true, permissionParameters: () => ({}),
    capabilities: {
      platform: 'linux', systemInput: true, appLevelAccessibility: false,
      methods: ['getCapabilities', 'listApps', 'findApps', 'getApp', 'activate', 'show', 'listWindows',
        'getState', 'screenshot', 'mouseMove', 'click', 'scroll', 'drag', 'pressKey', 'typeText', 'paste'],
      keyboard: ['window', 'app'], coordinateSpace: 'screenshot-pixels', browser: false,
    },
    getGuidance: (_, input) => [
      'Kylin X11 operates open windows only. Select a listed app ID and use listWindows, show and getScreenshot.',
      'Use window screenshot coordinates. No accessibility elements or background input. Never guess a window ID.',
      input ? 'All input requires the focused target and session approval. Pass useSystemInput: true where supported. Use plain text only.'
        : 'Input is disabled. The user can enable system input requests in Computer Use settings.',
    ].join(' '),
  });
}
