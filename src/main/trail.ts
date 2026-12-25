import { ipcMain } from 'electron'
import { changeTrail, openTrail } from '../core/trail'
import { TRAIL_IPC, type TrailAction, type TrailResult, type TrailView } from '../shared/trail'
import { notifyCharacterTodosChanged } from './stages'

type AssetTarget = { root: string; assetId: string }

async function reply(work: () => Promise<TrailView>): Promise<TrailResult> {
  try {
    return { ok: true, view: await work() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** W219 이동 방식: the snake's parts, joints and confirmed versions. */
export function registerTrailIpc(): void {
  ipcMain.handle(TRAIL_IPC.open, (_event, target: AssetTarget) => reply(() => openTrail(target)))
  ipcMain.handle(TRAIL_IPC.act, (_event, target: AssetTarget, action: TrailAction) => reply(async () => {
    const view = await changeTrail(target, action)
    if (action.kind === 'confirm' || action.kind === 'basicOnly') notifyCharacterTodosChanged(target)
    return view
  }))
}
