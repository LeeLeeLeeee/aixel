import { contextBridge, ipcRenderer } from 'electron'

/** The hidden render window reads the run's GLB bytes from main, without passing them through script source. */
contextBridge.exposeInMainWorld('sceneRenderHost', {
  readModel: (): Promise<Uint8Array> => ipcRenderer.invoke('sceneRender:model')
})
