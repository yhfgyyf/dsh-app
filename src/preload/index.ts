import { contextBridge, ipcRenderer } from 'electron';
import { createSharedTextureClientExport } from '../../vendor/harness-desktop/apps/desktop/src/shared-texture/preload.ts';
import type { DesktopAPI } from '../shared/desktop-api.ts';
import { isDesktopCommand, externalWebUrl } from '../shared/desktop-api.ts';
import { validBrowserId, type BrowserState, type BrowserFindResult } from '../shared/sidebar-browser.ts';
import type { UpdateState } from '../shared/updates.ts';
import type { BrowserUseState } from '../shared/browser-use.ts';
import { readContentFindAction, readContentFindId, readContentFindState } from '../shared/content-find.ts';

const api: DesktopAPI = {
  setNotificationView: sessionId => ipcRenderer.invoke('desktop:notification-view', sessionId),
  takeNotificationTarget: () => ipcRenderer.invoke('desktop:notification-target'),
  onNotificationOpen: listener => {
    const callback = () => listener();
    ipcRenderer.on('desktop:notification-open', callback);
    return () => ipcRenderer.removeListener('desktop:notification-open', callback);
  },
  exportRemoteDiagnostics: () => ipcRenderer.invoke('desktop:remote-diagnostics'),
  getRemoteState: () => ipcRenderer.invoke('desktop:remote-state'),
  remoteAction: action => ipcRenderer.invoke('desktop:remote-action', action),
  onRemoteState: listener => {
    const callback = (_event: unknown, state: import('../shared/remote-access.ts').RemoteState) => listener(state);
    ipcRenderer.on('desktop:remote-state', callback);
    return () => ipcRenderer.removeListener('desktop:remote-state', callback);
  },
  askStatus: action => ipcRenderer.invoke('desktop:ask-status', action),
  onAskDraft: listener => {
    const callback = (_event: unknown, ticket: string, data: import('../renderer/ask-draft.ts').AskMaterial) => {
      let result: {ok: boolean; error?: string} = {ok:false,error:'主会话尚未就绪，请重试。'};
      try { result = listener(data); } finally { void ipcRenderer.invoke('desktop:ask-answer', ticket, result); }
    };
    ipcRenderer.on('desktop:ask-draft', callback);
    void ipcRenderer.invoke('desktop:ask-ready', true);
    return () => { ipcRenderer.off('desktop:ask-draft', callback); void ipcRenderer.invoke('desktop:ask-ready', false); };
  },
  getBrowserUseState: () => ipcRenderer.invoke('desktop:browser-use-state'),
  setBrowserUseEnabled: enabled => ipcRenderer.invoke('desktop:browser-use-enabled', enabled),
  saveBrowserUseToken: token => ipcRenderer.invoke('desktop:browser-use-token', token),
  onBrowserUseState: listener => {
    const callback = (_event: unknown, state: BrowserUseState) => listener(state);
    ipcRenderer.on('desktop:browser-use-state', callback);
    return () => ipcRenderer.removeListener('desktop:browser-use-state', callback);
  },
  getUpdateState: () => ipcRenderer.invoke('desktop:update-state'),
  setUpdateSchedule: (schedule) => ipcRenderer.invoke('desktop:update-schedule', schedule),
  checkForUpdates: () => ipcRenderer.invoke('desktop:update-check'),
  downloadUpdate: () => ipcRenderer.invoke('desktop:update-download'),
  installUpdate: () => ipcRenderer.invoke('desktop:update-install'),
  onUpdateState: (listener) => {
    const callback = (_event: unknown, state: UpdateState) => listener(state);
    ipcRenderer.on('desktop:update-state', callback);
    return () => ipcRenderer.removeListener('desktop:update-state', callback);
  },
  getInfo: () => ipcRenderer.invoke('desktop:info'),
  getBoot: () => ipcRenderer.invoke('desktop:boot'),
  connect: (input) => ipcRenderer.invoke('desktop:connect', input),
  showConnection: () => ipcRenderer.invoke('desktop:connection'),
  reconnect: () => ipcRenderer.invoke('desktop:reconnect'),
  ready: () => ipcRenderer.invoke('desktop:ready'),
  setColorScheme: (scheme) => ipcRenderer.invoke('desktop:color-scheme', scheme),
  openExternal: (url) => ipcRenderer.invoke('desktop:external', url),
  openLocal: (request) => ipcRenderer.invoke('desktop:local-open', request),
  browserOpen: (id, target, navigation) => ipcRenderer.invoke('desktop:browser-open', id, target, navigation),
  browserBounds: (id, bounds) => ipcRenderer.invoke('desktop:browser-bounds', id, bounds),
  browserNavigate: (id, url) => ipcRenderer.invoke('desktop:browser-navigate', id, url),
  browserAction: (id, action) => ipcRenderer.invoke('desktop:browser-action', id, action),
  browserClose: (id) => ipcRenderer.invoke('desktop:browser-close', id),
  browserFind: (id, query, forward) => ipcRenderer.invoke('desktop:browser-find', id, query, forward),
  showContentFind: id => ipcRenderer.invoke('desktop:content-find-show', readContentFindId(id)),
  updateContentFind: state => ipcRenderer.invoke('desktop:content-find-update', readContentFindState(state)),
  closeContentFind: id => ipcRenderer.invoke('desktop:content-find-close', readContentFindId(id)),
  onContentFindAction: listener => {
    const callback = (_event: unknown, action: unknown) => listener(readContentFindAction(action));
    ipcRenderer.on('desktop:content-find-action', callback);
    return () => ipcRenderer.removeListener('desktop:content-find-action', callback);
  },
  onBrowserFindResult: listener => {
    const callback = (_event: unknown, result: BrowserFindResult) => listener(result);
    ipcRenderer.on('desktop:browser-find-result', callback);
    return () => ipcRenderer.removeListener('desktop:browser-find-result', callback);
  },
  onOpenLink: (listener) => {
    const callback = (_event: unknown, value: unknown) => { const url = externalWebUrl(value); if (url) listener(url); };
    ipcRenderer.on('desktop:open-link', callback);
    return () => ipcRenderer.removeListener('desktop:open-link', callback);
  },
  onBrowserState: (listener) => {
    const callback = (_event: unknown, state: BrowserState) => listener(state);
    ipcRenderer.on('desktop:browser-state', callback);
    return () => ipcRenderer.removeListener('desktop:browser-state', callback);
  },
  onCommand: (listener) => {
    const callback = (_event: unknown, command: unknown, browserId: unknown) => {
      if (isDesktopCommand(command)) listener(command, validBrowserId(browserId) ? browserId : undefined);
    };
    ipcRenderer.on('desktop:command', callback);
    return () => ipcRenderer.removeListener('desktop:command', callback);
  },
};

const textures = process.platform === 'darwin' || process.platform === 'win32'
  ? createSharedTextureClientExport(ipcRenderer) : undefined;
contextBridge.exposeInMainWorld('dshDesktop', Object.freeze({ ...api, textures }));

contextBridge.exposeInMainWorld('dshSimDesktop', {
  doubleClickRestore: true,
  configure: (prefs: unknown) => ipcRenderer.invoke('desktop:whale-config', prefs),
  input: (id: string, action: string | null, busy: boolean) => ipcRenderer.invoke('desktop:whale-input', id, action, busy),
  reset: () => ipcRenderer.invoke('desktop:whale-reset'),
  onDictate: (callback: (id: string, action: string) => void) => {
    const receive = (_: Electron.IpcRendererEvent, id: string, action: string) => callback(id, action);
    ipcRenderer.on('whale:dictate', receive);
    return () => ipcRenderer.off('whale:dictate', receive);
  },
});
