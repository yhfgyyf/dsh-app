import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AskAction, AskDraft, AskUpdate } from '../shared/ask-window.ts';

export class AskWindows {
  private windows = new Map<string, BrowserWindow>();
  constructor(private send: (message: (AskAction | {action:'close'}) & {id:string}) => void) {}

  async open({id, ...draft}: AskDraft & {id:string}) {
    if (this.windows.has(id)) return;
    const root = app.getAppPath();
    const page = join(root, 'dist/renderer/ask/index.html');
    const win = new BrowserWindow({
      title:'Ask DSH', width:640, height:660, minWidth:400, minHeight:390,
      autoHideMenuBar:true, show:false,
      webPreferences:{
        preload:join(root, 'dist/ask-preload/index.cjs'), partition:'ask-dsh',
        sandbox:true, contextIsolation:true, nodeIntegration:false, spellcheck:false,
      },
    });
    this.windows.set(id,win);
    const contents = win.webContents;
    contents.setWindowOpenHandler(() => ({action:'deny'}));
    contents.on('will-navigate', event => event.preventDefault());
    contents.once('render-process-gone', () => { if (!win.isDestroyed()) win.destroy(); });
    // This channel belongs only to this WebContents. The renderer never supplies a window ID.
    contents.ipc.on('ask:action', (event, value: AskAction) => {
      if (event.senderFrame !== contents.mainFrame || event.senderFrame?.url !== pathToFileURL(page).href) return;
      if (value?.action === 'stop') this.send({id, action:'stop'});
      if (value?.action === 'submit' && typeof value.prompt === 'string' && Number.isInteger(value.index))
        this.send({id, action:'submit', prompt:value.prompt, index:value.index, quote:value.quote===true});
    });
    win.once('closed', () => {
      this.windows.delete(id);
      this.send({id,action:'close'});
    });
    try {
      await win.loadFile(page);
      contents.send('ask:open', draft);
      win.show();
      win.focus();
    } catch (error) {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  }

  update({id,...value}: AskUpdate & {id:string}) {
    const win = this.windows.get(id);
    if (win && !win.isDestroyed()) win.webContents.send('ask:update',value);
  }

  focused() { return [...this.windows.values()].some(win => win.isFocused()); }
  closeAll() { for (const win of this.windows.values()) win.destroy(); }
}
