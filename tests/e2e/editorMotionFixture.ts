import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { TOUCH } from '../../src/core/stages/character'
import { acceptMotion, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { createMotion, saveMotionPlan } from '../../src/core/stages/motions'

export async function holdMotion(temp: string, lib: Library, pythonPath: string) {
  const picture = blankImage(16, 16)
  for (let y = 4; y < 12; y++) for (let x = 5; x < 11; x++) setPixel(picture, x, y, '#303030')
  const path = join(temp, 'base.png')
  await writeFile(path, encodePng(picture))
  const { assetId } = await importPicture(lib, path, { name: '인형', palette: ['#303030', '#c0602e'] })
  await new StageStore(await openAsset(lib, assetId), TOUCH).commitVersion('human')
  const source = { root: lib.root, assetId }
  const { stageId } = await createMotion(source, { name: '흔들기', description: '몸을 흔듭니다.', frameCount: 2, loop: true })
  const target = { ...source, stageId }
  await saveMotionPlan(target, { kind: 'hold', rows: [
    { pose: '서기', durationMs: 120, x: 0, y: 0 },
    { pose: '기울기', durationMs: 80, x: 1, y: -1 }
  ] })
  const prepared = await prepareMotionRun({
    target, task: { kind: 'stage' }, worker: { type: 'app', job: 'script', name: '한 장 움직이기' }, seenDraftHash: null
  }, { pythonPath })
  await acceptMotion(prepared, (await runHoldMotion(prepared, join(temp, 'hold'), {})).document, 'hold')
  return target
}
