import { ipcMain } from 'electron'
import { PROP_TEMPLATES_IPC as T, type PropTemplateReply } from '../shared/propTemplates'
import { openLibrary, type Library } from '../core/library'
import {
  listPropTemplates, movePropTemplate, removePropTemplate, renamePropTemplate, restorePropTemplateDefaults, savePropTemplateFrom
} from '../core/propTemplates'

async function reply<T>(root: string, work: (lib: Library) => Promise<T>): Promise<PropTemplateReply<T>> {
  try {
    return { ok: true, value: await work(await openLibrary(root)) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** M37b 레이어 소품 템플릿 관리. */
export function registerPropTemplateIpc(): void {
  ipcMain.handle(T.list, (_e, root: string) => reply(root, listPropTemplates))
  ipcMain.handle(T.saveFrom, (_e, root: string, input: { assetId: string; name: string }) => reply(root, (lib) => savePropTemplateFrom(lib, input)))
  ipcMain.handle(T.rename, (_e, root: string, id: string, name: string) => reply(root, (lib) => renamePropTemplate(lib, id, name)))
  ipcMain.handle(T.move, (_e, root: string, id: string, by: -1 | 1) => reply(root, (lib) => movePropTemplate(lib, id, by === -1 ? -1 : 1)))
  ipcMain.handle(T.remove, (_e, root: string, id: string) => reply(root, (lib) => removePropTemplate(lib, id)))
  ipcMain.handle(T.restoreDefaults, (_e, root: string) => reply(root, restorePropTemplateDefaults))
}
