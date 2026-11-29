/**
 * [pc-helper/src/preload.ts]
 * 렌더러(Clean Studio UI) <-> Electron 메인 프로세스 안전 브릿지 (contextIsolation: true)
 */

import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('gujefitHelper', {
  getConfig: () => ipcRenderer.invoke('helper:getConfig'),
  saveConfig: (partial: Record<string, unknown>) => ipcRenderer.invoke('helper:saveConfig', partial),
  getState: () => ipcRenderer.invoke('helper:getState'),
  openSession: (
    market: 'bunjang' | 'joongna' | 'fruits' | 'charan',
    options?: { fruitsMode?: 'web' | 'ldplayer' }
  ) => ipcRenderer.invoke('helper:openSession', market, options),
  cancelAll: () => ipcRenderer.invoke('helper:cancelAll'),
  openExternal: (url: string) => ipcRenderer.invoke('helper:openExternal', url),
  onLog: (callback: (line: string) => void) => {
    const listener = (_event: unknown, line: string) => callback(line);
    ipcRenderer.on('helper:log', listener);
    return () => ipcRenderer.removeListener('helper:log', listener);
  },
  onState: (callback: (state: any) => void) => {
    const listener = (_event: unknown, state: any) => callback(state);
    ipcRenderer.on('helper:state', listener);
    return () => ipcRenderer.removeListener('helper:state', listener);
  },
});
