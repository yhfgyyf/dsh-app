// Both the unpacked test tree and DSH_TEST_EXECUTABLE use disposable user, host and keychain state.
const path = require('node:path');
const { _electron } = require('../.runtime/node_modules/playwright-core');

exports.launch = async (home, config, fixture = {}) => {
  const root = path.resolve(__dirname, '..');
  const executable = process.env.DSH_TEST_EXECUTABLE;
  // Match the native settings and Computer Use tests on Windows. Electron
  // needs the runner's system folders. Isolate DSH state independently.
  const windows = process.platform === 'win32';
  const env = {
    ...(windows ? process.env : { HOME: home, TMPDIR: home, PATH: process.env.PATH }), LANG: 'zh_CN.UTF-8',
    DSH_DESKTOP_DATA_DIR: path.join(home, 'data'), DSH_DESKTOP_CONFIG_HOME: config, DSH_HOME: config,
    DSH_TELEMETRY_DISABLED: '1', ...fixture,
  };
  for (const key of ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return _electron.launch({
    executablePath: executable ? path.resolve(executable) : require('electron'),
    args: [...(executable ? [] : [root]), '--lang=zh-CN', '--use-mock-keychain', '--mute-audio'],
    env, cwd: windows ? root : home, timeout: 30000,
  });
};
