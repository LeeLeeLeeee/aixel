import { setTimeout } from 'node:timers/promises'
import { openAsset } from '../../src/core/asset'
import { openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { StageStore } from '../../src/core/stage'

async function run(): Promise<void> {
  const [root, assetId, baseHash, x] = process.argv.slice(2)
  registerBuiltinMethods()
  const asset = await openAsset(await openLibrary(root), assetId)
  const stage = new StageStore(asset, '04-touch', { beforeRename: () => setTimeout(250) })
  const start = new Promise((resolve) => process.once('message', resolve))
  process.send?.('ready')
  await start
  try {
    const paint: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: Number(x), y: 0, before: null, after: '#c0602e' }] }
    await stage.applyEdit({ author: 'human', baseHash, changes: [paint] })
    process.send?.('saved')
  } catch (error) {
    process.send?.(error instanceof Error ? error.message : String(error))
  } finally {
    process.disconnect?.()
  }
}

void run()
