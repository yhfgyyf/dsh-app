import { AskWindows } from './ask-window.ts';
import { WhaleCompanion } from './whale-companion.ts';
import { createDesktopSharedTextures } from '../../vendor/harness-desktop/apps/desktop/src/shared-texture/main.ts';
import { DESKTOP_IPC } from '../../vendor/harness-desktop/apps/desktop/src/ipc.ts';
import { app, BrowserWindow, dialog, ipcMain, Menu, Tray, nativeImage, nativeTheme, powerMonitor, protocol, safeStorage, screen, session, shell } from 'electron';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, extname, resolve } from 'node:path';
import { defaultPreferences, isEndpointDocument, parseConnectionInput } from '../shared/config.ts';
import type { DesktopPreferences } from '../shared/config.ts';
import { externalWebUrl } from '../shared/desktop-api.ts';
import type { DesktopCommand, DesktopInfo } from '../shared/desktop-api.ts';
import { PreferencesFile } from './preferences.ts';
import { createDshTransport } from './transport.ts';
import { DesktopRemoteAccess } from './remote-access.ts';
import { RemoteCredentialsFile } from './remote-access-credentials.ts';
import { DesktopRuntime } from './runtime.ts';
import { kylinRecovery } from './kylin-recovery.ts';
import { SidebarBrowser } from './sidebar-browser.ts';
import { DesktopUpdates } from './updates.ts';
import { createUpdateFetch } from './update-network.ts';
import { installTextContextMenu } from './context-menu.ts';
import { openLocal } from './local-open.ts';
import { DesktopBrowserUse } from './browser-use.ts';
import { BrowserUseCredentialsFile } from './browser-use-credentials.ts';
import { ContentFindWindow } from './content-find.ts';
import { installDesktopPermissions } from './permissions.ts';
import { createNativeTaskNotifications, prepareTaskNotificationIdentity } from './native-task-notifications.ts';
import { notificationSessionId } from '../shared/task-notifications.ts';
import type { TaskNotifications } from './task-notifications.ts';

app.setName('DSH Desktop');
const customData = process.env.DSH_DESKTOP_DATA_DIR;
if (customData && isAbsolute(customData)) app.setPath('userData', customData);
else app.setPath('userData', join(app.getPath('appData'), 'DSH Desktop'));

protocol.registerSchemesAsPrivileged([
  ...['dsh', 'dsh-preview'].map(scheme => ({ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } })),
  // Older Chromium otherwise parses DSH resource addresses without a hostname.
  { scheme: 'dsh-resource', privileges: { standard: true } },
]);

const ownInstance = app.requestSingleInstanceLock();
if (!ownInstance) app.quit();
else {
  let window: BrowserWindow | undefined;
  const recovery = process.platform === 'linux' && process.arch === 'loong64' ? kylinRecovery(app.getPath('userData')) : undefined;
  if (recovery) {
    recovery.record('start');
    process.on('uncaughtExceptionMonitor', () => recovery.record('main-exception'));
    app.on('will-quit', () => recovery.record('quit'));
  }
  const runtimeRoot = app.isPackaged ? join(process.resourcesPath, 'runtime') : join(app.getAppPath(), '.runtime');
  const textures = process.platform === 'darwin' || process.platform === 'win32'
    ? createDesktopSharedTextures(runtimeRoot, () => window) : undefined;
  function resetTextures(gpuProcessGone = false) {
    void textures?.reset({ gpuProcessGone }).catch(error => console.error('Preview cleanup failed', error));
  }
  app.on('child-process-gone', (_event, details) => {
    if (details.type === 'GPU') {
      recovery?.record('gpu-exit', details.exitCode, details.reason);
      resetTextures(true);
    }
  });
  let preferences: DesktopPreferences = defaultPreferences();
  let preferencesFile: PreferencesFile;
  let runtime: DesktopRuntime;
  let remoteAccess: DesktopRemoteAccess;
  let remoteTray: Tray | undefined;
  let browser: SidebarBrowser | undefined;
  let updates: DesktopUpdates;
  let browserUse: DesktopBrowserUse;
  let askState: import('../shared/desktop-api.ts').AskStatus = {active:false,installed:false,count:0,lastContact:0};
  const questions = new AskWindows(message => {
    if (runtime.child?.connected) runtime.child.send({type:'ask-dsh-chat', ...message});
  });
  let askReady = false;
  const askOutstanding = new Map<string, string>();
  function askReply(ticket: string, result: unknown) {
    if (runtime.child?.connected) runtime.child.send({type:'ask-dsh-reply',ticket,result});
  }
  async function askEvent({kind, ticket, data, active, installed, count, lastContact, error}: any) {
    if (kind === 'status') {
      const changed = askState.active !== active;
      if (!active) questions.closeAll();
      askState = {active, installed, count, lastContact, error};
      if (changed && runtime.ready) await browserUse.setEnabled(active && preferences.browserUseEnabled);
      return;
    }
    if (!askState.active) return;
    if (kind === 'chat') return questions.update(data);
    if (typeof ticket !== 'string') return;
    if (kind === 'question') {
      await questions.open(data);
      return askReply(ticket,{ok:true});
    }
    if (kind === 'draft' && data?.op === 'text')
      return askReply(ticket,{ok:false,error:'请更新 Ask DSH 插件至 0.2.0，以使用独立提问窗口。'});
    if (kind === 'pair' && /^[A-F0-9]{6}$/.test(data)) {
      restoreWindow();
      const answer = await dialog.showMessageBox({type:'question', buttons:['取消','允许配对'], cancelId:0, defaultId:0,
        message:'允许 Ask DSH 连接此电脑？',detail:'请核对浏览器显示的配对码 ' + data + '。配对后可在独立窗口询问文字或图片，也可提取文字和翻译图片。浏览器操作需另行授权。'});
      askReply(ticket, {ok:answer.response===1});
    } else if (kind === 'draft' && ['image','reserve'].includes(data?.op)) {
      const until = Date.now()+10000;
      while (!askReady && Date.now()<until && askState.active) await new Promise(resolve=>setTimeout(resolve,100));
      if (!window || !askReady || !askState.active) return askReply(ticket,{ok:false,error:'请打开 DSH 主会话后重试。'});
      askOutstanding.set(ticket,data.op);
      setTimeout(()=>askOutstanding.delete(ticket),15000);
      window.webContents.send('desktop:ask-draft',ticket,data);
    }
  }
  let contentFind: ContentFindWindow | undefined;
  let taskNotifications: TaskNotifications;
  let notificationTarget: string | null = null;
  let connected = false;
  let connecting = false;
  let connectionError: string | undefined;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let whale: WhaleCompanion;
  let quitting = false;
  const resources = join(app.getAppPath(), 'dist', 'renderer');
  const setupUrl = 'dsh://app/index.html';

  function info(): DesktopInfo {
    return { name: 'DSH Desktop', version: app.getVersion(), endpoint: preferences.endpoint, connected, connecting, error: connectionError, zoomFactor: preferences.zoomFactor, platform: process.platform, arch: process.arch };
  }

  function isSetupDocument(value: string) {
    try {
      const url = new URL(value);
      return url.protocol === 'dsh:' && url.hostname === 'app' && url.pathname === '/index.html';
    } catch { return false; }
  }

  function assertSender(event: IpcMainInvokeEvent) {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        (!isSetupDocument(event.senderFrame.url) && !isEndpointDocument(event.senderFrame.url, preferences.endpoint))) {
      throw new Error('此页面不能调用桌面接口。');
    }
  }

  async function savePreferences() {
    if (window && !window.isDestroyed()) {
      preferences = { ...preferences, window: { ...window.getNormalBounds(), maximized: window.isMaximized() } };
    }
    try { await preferencesFile.save(preferences); }
    catch { connectionError = '桌面配置保存失败，原文件已保留。'; }
  }

  function scheduleSave() {
    if (window && !window.isDestroyed()) preferences.window = { ...window.getNormalBounds(), maximized: window.isMaximized() };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void savePreferences(); }, 250);
  }

  async function showConnection(error?: string) {
    connected = false;
    if (error) connectionError = error;
    if (window && !window.isDestroyed()) await (recovery?.load(window, setupUrl) ?? window.loadURL(setupUrl));
  }

  function sendCommand(command: DesktopCommand) {
    if (questions.focused()) return;
    if (window && !window.isDestroyed() && isEndpointDocument(window.webContents.getURL(), preferences.endpoint)) {
      const browserId = command === 'find-content' ? browser?.focusedId() : undefined;
      if (browserId) window.webContents.focus();
      window.webContents.send('desktop:command', command, browserId);
    }
  }

  function openSidebarLink(value: string) {
    const url = externalWebUrl(value);
    if (url && window && !window.isDestroyed()) window.webContents.send('desktop:open-link', url);
  }

  function applyZoom(value: number) {
    preferences.zoomFactor = Math.max(0.5, Math.min(2, Math.round(value * 10) / 10));
    window?.webContents.setZoomFactor(preferences.zoomFactor);
    scheduleSave();
  }

  function restoreWindow() {
    if (process.platform === 'darwin' && app.isHidden()) app.show();
    if (window?.isMinimized()) window.restore();
    window?.show(); window?.focus();
  }

  function updateTaskFocus() {
    taskNotifications?.setFocused(window?.isFocused() === true && window.isVisible() && !window.isMinimized());
  }

  function ensureRemoteTray() {
    if (remoteTray) return remoteTray;
    const icon = nativeImage.createFromPath(join(app.getAppPath(), 'dist/renderer/tray.png')).resize({ width: 22, height: 22 });
    if (icon.isEmpty()) throw new Error('tray_icon_missing');
    remoteTray = new Tray(icon);
    remoteTray.setToolTip('DSH Desktop');
    remoteTray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开 DSH', click: restoreWindow },
      { label: '退出 DSH', click: () => app.quit() },
    ]));
    remoteTray.on('click', restoreWindow);
    return remoteTray;
  }

  function installMenu() {
    const template: MenuItemConstructorOptions[] = [
      { label: 'DSH Desktop', submenu: [{ role: 'about', label: '关于 DSH Desktop' }, { label: '设置…', accelerator: 'CmdOrCtrl+,', click: () => sendCommand('settings') }, { label: '运行状态…', accelerator: 'CmdOrCtrl+Shift+,', click: () => { void showConnection(); } }, { type: 'separator' }, { role: 'hide', label: '隐藏 DSH Desktop' }, { role: 'hideOthers', label: '隐藏其他' }, { role: 'unhide', label: '显示全部' }, { type: 'separator' }, { role: 'quit', label: '退出 DSH Desktop' }] },
      { label: '文件', submenu: [{ label: '新建会话', accelerator: 'CmdOrCtrl+N', click: () => sendCommand('new-session') }, { label: '搜索会话', accelerator: 'CmdOrCtrl+F', click: () => sendCommand('search') }, { label: '查找当前内容', accelerator: 'CmdOrCtrl+S', click: () => sendCommand('find-content') }, { type: 'separator' }, { role: 'close', label: '关闭窗口' }] },
      { label: '编辑', submenu: [{ role: 'undo', label: '撤销' }, { role: 'redo', label: '重做' }, { type: 'separator' }, { role: 'cut', label: '剪切' }, { role: 'copy', label: '复制' }, { role: 'paste', label: '粘贴' }, { role: 'selectAll', label: '全选' }] },
      { label: '视图', submenu: [{ label: '切换侧边栏', accelerator: 'CmdOrCtrl+B', click: () => sendCommand('sidebar') }, { label: '打开右侧面板', accelerator: 'CmdOrCtrl+Shift+I', click: () => sendCommand('details') }, { type: 'separator' }, { role: 'reload', label: '重新加载' }, { label: '放大', accelerator: 'CmdOrCtrl+Plus', click: () => applyZoom(preferences.zoomFactor + 0.1) }, { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => applyZoom(preferences.zoomFactor - 0.1) }, { label: '实际大小', accelerator: 'CmdOrCtrl+0', click: () => applyZoom(1) }, { type: 'separator' }, { role: 'togglefullscreen', label: '切换全屏' }, { role: 'toggleDevTools', label: '开发者工具' }] },
      { role: 'windowMenu', label: '窗口' },
      { label: '帮助', submenu: [{ label: 'DSH 项目', click: () => { void shell.openExternal('https://github.com/deepseek-ai/deepseek-harness'); } }] },
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    app.setAboutPanelOptions({ applicationName: 'DSH Desktop', applicationVersion: app.getVersion(), copyright: 'Independent desktop client for DeepSeek Harness' });
  }

  async function createWindow() {
    const bounds = preferences.window;
    const visible = bounds.x !== undefined && bounds.y !== undefined && screen.getAllDisplays().some(({ workArea }) =>
      bounds.x! + bounds.width > workArea.x + 80 && bounds.x! < workArea.x + workArea.width - 80 &&
      bounds.y! + bounds.height > workArea.y + 80 && bounds.y! < workArea.y + workArea.height - 80);
    window = new BrowserWindow({
      width: bounds.width, height: bounds.height,
      ...(visible ? { x: bounds.x, y: bounds.y } : {}),
      minWidth: 640, minHeight: 480, show: false,
      title: 'DSH Desktop',
      ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 18, y: 16 } } : {}),
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#181818' : '#f6f6f6',
      webPreferences: { preload: join(app.getAppPath(), 'dist', 'preload', 'index.cjs'), partition: 'persist:dsh', contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false },
    });
    if (bounds.maximized) window.maximize();
    installTextContextMenu(window.webContents, window);
    browser = new SidebarBrowser(window, () => preferences.endpoint, openSidebarLink);
    contentFind = new ContentFindWindow(window, app.getAppPath(), () => sendCommand('search'));
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, mainFrame) => { if (mainFrame && !inPlace) { browser?.clear(); taskNotifications?.setView(undefined); } });
    window.once('ready-to-show', () => window?.show());
    window.on('resize', scheduleSave);
    window.on('move', scheduleSave);
    window.on('focus', updateTaskFocus).on('blur', updateTaskFocus).on('show', updateTaskFocus).on('hide', updateTaskFocus).on('minimize', updateTaskFocus).on('restore', updateTaskFocus);
    window.on('close', event => {
      scheduleSave();
      if (!quitting) {
        event.preventDefault();
        try {
          ensureRemoteTray();
          if (process.platform === 'darwin') window?.minimize();
          else window?.hide();
        } catch { window?.minimize(); }
      }
    });
    window.webContents.on('did-navigate', () => resetTextures());
    window.on('closed', () => { resetTextures(); browser?.clear(); browser = undefined; window = undefined; connected = false; });
    window.webContents.on('did-finish-load', () => window?.webContents.setZoomFactor(preferences.zoomFactor));
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.alt || !(input.meta || input.control) || input.isAutoRepeat) return;
      const key = input.key.toLowerCase();
      const command: DesktopCommand | undefined = input.shift ? (key === 'i' ? 'details' : undefined) : ({ n: 'new-session', b: 'sidebar', f: 'search', s: 'find-content', ',': 'settings' } as const)[key as 'n' | 'b' | 'f' | 's' | ','];
      if (command) { event.preventDefault(); sendCommand(command); }
    });
    window.webContents.on('will-navigate', (event, url) => {
      if (isSetupDocument(url) || isEndpointDocument(url, preferences.endpoint)) return;
      event.preventDefault();
      openSidebarLink(url);
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      openSidebarLink(url);
      return { action: 'deny' };
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      resetTextures();
      if (quitting) return;
      recovery?.record('renderer-exit', details.exitCode, details.reason);
      void showConnection('界面进程已退出。请重新加载界面。');
    });
    await showConnection();
  }

  async function connect(): Promise<{ ok: boolean; error?: string }> {
    if (connecting) return { ok: false, error: '正在启动，请稍候。' };
    connecting = true;
    connectionError = undefined;
    try {
      const running = runtime.ready !== undefined;
      const ready = await runtime.start();
      if (!running) await browserUse.setEnabled(askState.active && preferences.browserUseEnabled);
      preferences.endpoint = ready.endpoint;
      if (!running) void remoteAccess.ready();
      const ses = session.fromPartition('persist:dsh');
      if (!running) {
        const response = await ses.fetch(ready.launchUrl, { credentials: 'include', bypassCustomProtocolHandlers: true, signal: AbortSignal.timeout(12000) });
        if (!response.ok) throw new Error(`DSH 核心认证失败 (${response.status})。`);
      }
      await window?.loadURL(ready.endpoint + '/');
      return { ok: true };
    } catch (error) {
      connectionError = error instanceof Error ? error.message : 'DSH 核心启动失败。';
      await showConnection();
      return { ok: false, error: connectionError };
    } finally { connecting = false; }
  }

  async function installProtocols() {
    const ses = session.fromPartition('persist:dsh');
    const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
    const setupAssets = new Map<string, string>();
    async function collect(directory: string, prefix = '/') {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) await collect(join(directory, entry.name), prefix + entry.name + '/');
        else if (entry.isFile()) setupAssets.set(prefix + entry.name, join(directory, entry.name));
      }
    }
    await collect(join(resources, 'setup'));
    ses.protocol.handle('dsh', async (request) => {
      const url = new URL(request.url);
      const path = url.hostname === 'app' ? setupAssets.get(url.pathname) : undefined;
      if (!path || !['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 404 });
      return new Response(request.method === 'HEAD' ? null : await readFile(path), { headers: { 'content-type': types[extname(path)] ?? 'application/octet-stream', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'", 'x-content-type-options': 'nosniff' } });
    });
    const appAssets = new Map<string, string>();
    async function collectApp(directory: string, prefix = '') {
      for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory()) await collectApp(join(directory, entry.name), prefix + entry.name + '/');
        else appAssets.set('app/' + prefix + entry.name, join(directory, entry.name));
      }
    }
    await collectApp(join(resources, 'app'));
    for (const name of ['plugin.js', 'theme.css']) appAssets.set(name, join(resources, name));
    const handle = createDshTransport({
      getEndpoint: () => preferences.endpoint,
      fetch: (request) => ses.fetch(request, { bypassCustomProtocolHandlers: true }),
      getAsset: async (name) => {
        const path = appAssets.get(name);
        return path ? { body: await readFile(path), contentType: types[extname(path)] ?? 'application/octet-stream' } : undefined;
      },
    });
    ses.protocol.handle('http', handle);
    ses.protocol.handle('https', handle);
    installDesktopPermissions(ses, () => window?.webContents, () => preferences.endpoint);
    ses.on('will-download', (_event, item) => {
      item.setSaveDialogOptions({ title: '保存 DSH 文件', defaultPath: join(app.getPath('downloads'), item.getFilename()) });
    });
  }

  function installIpc() {
    const fromApp = (event: Electron.IpcMainEvent) => window && event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame && isEndpointDocument(event.senderFrame.url, preferences.endpoint);
    ipcMain.on(DESKTOP_IPC.sharedTextureImported, (event, id, result) => {
      if (fromApp(event) && typeof id === 'number') textures?.rendererImported(id, result);
    });
    ipcMain.on(DESKTOP_IPC.sharedTextureReleased, (event, id) => {
      if (fromApp(event) && typeof id === 'number') textures?.rendererReleased(id);
    });
    const handle = (channel: string, callback: (...args: any[]) => unknown) => ipcMain.handle(channel, (event, ...args) => { assertSender(event); return callback(...args); });
    handle('desktop:whale-config', prefs => whale.configure(prefs));
    handle('desktop:whale-input', (id, action, busy) => whale.updateInput(id, action, busy));
    handle('desktop:whale-reset', () => whale.reset());
    handle('desktop:notification-view', value => {
      if (value !== null && !notificationSessionId(value)) throw new Error('通知会话标识无效。');
      updateTaskFocus(); taskNotifications.setView(value ?? undefined);
    });
    handle('desktop:notification-target', () => { const target = notificationTarget; notificationTarget = null; return target; });
    handle('desktop:ask-ready', ready => { askReady = ready === true; });
    handle('desktop:ask-answer', (ticket, result) => {
      const op = askOutstanding.get(ticket);
      if (!op || typeof result?.ok !== 'boolean') return;
      askOutstanding.delete(ticket);
      if (result.ok && op !== 'reserve') restoreWindow();
      askReply(ticket, {ok:result.ok,error:typeof result.error === 'string' ? result.error.slice(0,180) : undefined});
    });
    handle('desktop:ask-status', async action => {
      if (askState.active && (action === 'setup' || action === 'forget') && runtime.child?.connected) {
        const before = askState;
        runtime.child.send({type:'ask-dsh-reply',action});
        for (let i=0; i<80 && before===askState; i++) await new Promise(r=>setTimeout(r,50));
        if (action==='setup' && askState.installed) {
          const problem = await shell.openPath(join(app.getPath('userData'),'core/ask-dsh/extension'));
          if (problem) throw Error(problem);
        }
      }
      return askState;
    });
    handle('desktop:browser-use-state', () => browserUse.state);
    handle('desktop:browser-use-token', value => browserUse.saveExtensionToken(value));
    handle('desktop:browser-use-enabled', async value => {
      if (typeof value !== 'boolean') throw new Error('浏览器操作开关值无效。');
      if (value && !askState.active) throw new Error('请先启用 Ask DSH。');
      const state = await browserUse.setEnabled(value);
      preferences.browserUseEnabled = state.enabled;
      await preferencesFile.save(preferences);
      return state;
    });
    handle('desktop:update-state', () => updates.state);
    handle('desktop:update-schedule', value => updates.setSchedule(value));
    handle('desktop:update-check', () => updates.check());
    handle('desktop:update-download', () => updates.download());
    handle('desktop:update-install', () => updates.install());
    handle('desktop:remote-diagnostics', async () => {
      if (!window) throw new Error('窗口已关闭。');
      const result = await dialog.showSaveDialog(window, { title: '导出远程连接诊断', defaultPath: 'dsh-remote-diagnostics.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (result.canceled || !result.filePath) return;
      const data = { at: new Date().toISOString(), appVersion: app.getVersion(), platform: process.platform, arch: process.arch, ...remoteAccess.diagnostics() };
      await writeFile(result.filePath, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
      return result.filePath;
    });
    handle('desktop:remote-state', () => remoteAccess.state);
    handle('desktop:remote-action', action => remoteAccess.act(action));
    handle('desktop:info', info);
    handle('desktop:boot', () => runtime.boot());
    handle('desktop:connect', connect);
    handle('desktop:connection', () => showConnection());
    handle('desktop:reconnect', () => connect());
    handle('desktop:ready', () => { connected = true; connectionError = undefined; if (notificationTarget) window?.webContents.send('desktop:notification-open'); });
    handle('desktop:color-scheme', (scheme: unknown) => {
      if (scheme !== 'light' && scheme !== 'dark') throw new Error('外观参数无效。');
      window?.setBackgroundColor(scheme === 'dark' ? '#181818' : '#f6f6f6');
    });
    handle('desktop:external', (value: unknown) => {
      const url = externalWebUrl(value);
      if (!url) throw new Error('此链接不能在外部浏览器打开。');
      return shell.openExternal(url);
    });
    handle('desktop:local-open', request => {
      if (!window) throw new Error('窗口已关闭。');
      return openLocal(window, request);
    });
    handle('desktop:browser-open', (id, target, navigation) => browser?.open(id, target, navigation));
    handle('desktop:browser-bounds', (id, bounds) => browser?.bounds(id, bounds));
    handle('desktop:browser-navigate', (id, url) => browser?.navigate(id, url));
    handle('desktop:browser-action', (id, action) => browser?.action(id, action));
    handle('desktop:browser-close', (id) => browser?.close(id));
    handle('desktop:browser-find', (id, query, forward) => browser?.find(id, query, forward));
    handle('desktop:content-find-show', id => contentFind?.show(id));
    handle('desktop:content-find-update', state => contentFind?.update(state));
    handle('desktop:content-find-close', id => contentFind?.close(id));
  }

  app.on('second-instance', restoreWindow);
  app.whenReady().then(async () => {
    prepareTaskNotificationIdentity();
    taskNotifications = createNativeTaskNotifications(() => window, id => {
      notificationTarget = id; restoreWindow();
      if (window && !window.isDestroyed() && isEndpointDocument(window.webContents.getURL(), preferences.endpoint)) window.webContents.send('desktop:notification-open');
    }, (count, image) => {
      window?.setIcon(image);
      if (count) ensureRemoteTray();
      remoteTray?.setImage(image);
      remoteTray?.setToolTip(count ? `DSH Desktop · ${count} 个会话有未读任务结果` : 'DSH Desktop');
    });
    preferencesFile = new PreferencesFile(app.getPath('userData'));
    try { preferences = await preferencesFile.load(); }
    catch { connectionError = '已有桌面配置无法读取，原文件已保留。'; }
    whale = new WhaleCompanion(() => window, restoreWindow);
    runtime = new DesktopRuntime({
      askEvent: event => { void askEvent(event).catch(()=>askReply(event.ticket,{ok:false})); },
      runtimeRoot, textures: textures?.channel,
      installationDirectory: process.platform === 'win32' && app.isPackaged ? dirname(process.execPath) : undefined,
      entry: join(runtimeRoot, 'app/index.ts'),
      home: join(app.getPath('userData'), 'core'),
      configHome: resolve(process.env.DSH_DESKTOP_CONFIG_HOME ?? process.env.DSH_HOME ?? join(app.getPath('home'), '.dsh')),
      cwd: app.getPath('home'),
      simNotice: (id, kind) => whale.notice(id, kind),
      taskEvent: event => taskNotifications.receive(event),
      remoteState: state => remoteAccess?.update(state),
      localRemoteAction: action => remoteAccess.localAction(action),
      pickDirectory: async () => {
        if (!window) return null;
        const result = await dialog.showOpenDialog(window, { title: '选择工作区', buttonLabel: '选择工作区', properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      },
      onExit: (code, signal) => {
        if (!quitting) recovery?.record('core-exit', code, signal);
        whale.close();
        if (!quitting) taskNotifications.receive({ kind: 'runtime-interrupted' });
        connected = false;
        remoteAccess?.update({ status: 'error', error: 'DSH 核心已退出，远程连接已断开。' });
        questions.closeAll();
        askState.active = false;
        browserUse?.disconnected();
        if (!quitting) void showConnection('DSH 核心已退出，请重新启动。');
      },
    });
    browserUse = new DesktopBrowserUse(config => runtime.configureBrowserUse(config), state => {
      if (window && !window.isDestroyed()) window.webContents.send('desktop:browser-use-state', state);
    }, undefined, new BrowserUseCredentialsFile(app.getPath('userData'), safeStorage));
    await browserUse.restoreCredentials();
    remoteAccess = new DesktopRemoteAccess(new RemoteCredentialsFile(app.getPath('userData'), safeStorage), config => runtime.configureRemote(config), state => {
      if (window && !window.isDestroyed()) window.webContents.send('desktop:remote-state', state);
    });
    await remoteAccess.restore();
    powerMonitor.on('resume', () => { if (runtime.ready) void remoteAccess.ready(); });
    await installProtocols();
    updates = new DesktopUpdates({
      currentVersion: app.getVersion(), platform: process.platform, arch: process.arch,
      home: join(app.getPath('userData'), 'updates'), appPath: app.getAppPath(),
      runtimeRoot: app.isPackaged ? join(process.resourcesPath, 'runtime') : join(app.getAppPath(), '.runtime'),
      executable: process.execPath, packaged: app.isPackaged,
      userApplications: join(app.getPath('home'), 'Applications'),
      fetch: createUpdateFetch(),
      corePid: () => runtime.child?.pid, quit: () => app.quit(),
      publish: state => { if (window && !window.isDestroyed()) window.webContents.send('desktop:update-state', state); },
    });
    await updates.restoreResult();
    installIpc();
    installMenu();
    await createWindow();
    app.on('activate', () => { if (!window) void createWindow().then(() => connect()); else restoreWindow(); });
    await connect();
    updates.start();
  }).catch(() => {
    recovery?.record('startup-failed');
    console.error('DSH Desktop 无法启动。请检查应用资源和配置目录。');
    app.quit();
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' && !quitting) app.quit(); });
  app.on('before-quit', (event) => {
    if (quitting || !preferencesFile) return;
    event.preventDefault();
    quitting = true;
    questions.closeAll();
    whale?.close();
    taskNotifications?.dispose();
    updates?.stop();
    remoteAccess?.stop();
    remoteTray?.destroy();
    clearTimeout(saveTimer);
    void savePreferences().then(async () => { browser?.clear(); window?.destroy(); await runtime?.stop(); await textures?.dispose(); }).finally(() => app.quit());
  });
}
