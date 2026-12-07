import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AixelApi, type LibraryResult } from '../shared/api'

const api: AixelApi = {
  currentLibrary: () => ipcRenderer.invoke(IPC.currentLibrary) as Promise<LibraryResult>,
  openLibrary: () => ipcRenderer.invoke(IPC.openLibrary) as Promise<LibraryResult>
}

contextBridge.exposeInMainWorld('aixel', api)
