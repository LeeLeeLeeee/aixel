import { ipcMain } from 'electron'
import { EFFECT_TEMPLATES_IPC as T, type EffectTemplateReply } from '../shared/effectLayerTemplates'
import { openLibrary, type Library } from '../core/library'
import { listEffectTemplates, removeEffectTemplate, saveEffectTemplateFrom } from '../core/effectLayerTemplates'

async function reply<T>(root: string, work: (lib: Library) => Promise<T>): Promise<EffectTemplateReply<T>> {
  try {
    return { ok: true, value: await work(await openLibrary(root)) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** M38 이펙트 템플릿. */
export function registerEffectTemplateIpc(): void {
  ipcMain.handle(T.list, (_e, root: string) => reply(root, listEffectTemplates))
  ipcMain.handle(T.saveFrom, (_e, root: string, input: { assetId: string; name: string }) => reply(root, (lib) => saveEffectTemplateFrom(lib, input)))
  ipcMain.handle(T.remove, (_e, root: string, id: string) => reply(root, (lib) => removeEffectTemplate(lib, id)))
}
