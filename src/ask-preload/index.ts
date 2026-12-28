import { contextBridge, ipcRenderer } from 'electron';
import type { AskApi } from '../shared/ask-window.ts';

contextBridge.exposeInMainWorld('askDsh', {
  onOpen: callback => ipcRenderer.once('ask:open', (_, value) => callback(value)),
  onUpdate: callback => ipcRenderer.on('ask:update', (_, value) => callback(value)),
  send: value => ipcRenderer.send('ask:action',value),
} satisfies AskApi);
