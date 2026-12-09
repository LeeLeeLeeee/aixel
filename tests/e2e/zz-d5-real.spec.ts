import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { openBodyPlan, partsBodyStatus, planForAsset } from '../../src/core/bodyPlanLibrary'
import { loadLibraryBodyPlans } from '../../src/core/bodyPlanStore'
import { importPicture } from '../../src/core/importPicture'
import { openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { draftPlan, partsDraftReport, partsFit, readPartsSource } from '../../src/core/partsToBody'
import { StageStore } from '../../src/core/stage'
import { JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { versionRef } from '../../src/core/stages/state'

// D5 (not committed): the real AI on a copy of the library. Reads D5_DIR (lib copy inside), D5_ACCOUNT.
const dir = process.env.D5_DIR!
const MOUSE = resolve('python/tests/fixtures/mouse_2')

test('D5 실제 AI', async () => {
  test.setTimeout(3_600_000)
  registerBuiltinMethods()
  const root = join(dir, 'lib')
  const lib = await openLibrary(root)
  let mouseId = (await readdir(join(root, 'assets'))).find(() => false)
  for (const id of await readdir(join(root, 'assets'))) {
    const meta = JSON.parse(await readFile(join(root, 'assets', id, 'meta.json'), 'utf8'))
    if (meta.name === 'D5 생쥐') mouseId = id
  }
  if (!mouseId) {
    const { assetId } = await importPicture(lib, join(MOUSE, 'base.png'), { name: 'D5 생쥐' })
    const metaFile = join(root, 'assets', assetId, 'meta.json')
    await writeFile(metaFile, JSON.stringify({ ...JSON.parse(await readFile(metaFile, 'utf8')), partRig: 'quadruped' }))
    const asset = await openAsset(lib, assetId)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const { palette } = (await touch.readDraft()).document
    await touch.commitVersion('human')
    const rig = JSON.parse(await readFile(join(MOUSE, 'rig.json'), 'utf8'))
    const parts: Record<string, RigFolderPart> = {}
    for (const f of await readdir(join(MOUSE, 'parts'))) parts[f.replace(/\.json$/, '')] = JSON.parse(await readFile(join(MOUSE, 'parts', f), 'utf8'))
    const { layer } = await readRigFolder({ rig, parts }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: rig.canvas[0], height: rig.canvas[1], palette, frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    await joints.createDraft(doc, 'tool:test')
    const five = await joints.commitVersion('human')
    const six = new StageStore<PixelDocument>(asset, PARTS)
    await six.createDraft(doc, 'tool:test')
    await six.commitVersion('human', [versionRef(asset, five)])
    mouseId = assetId
  }
  const names = (process.env.D5_NAMES ?? 'wick_hero,D5 생쥐').split(',')
  const userData = join(dir, 'user')
  await mkdir(userData, { recursive: true })
  await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON, agyDesign: false }))
  const inherited = Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...Object.fromEntries(inherited), AIXEL_LIBRARY: root } })
  const results: Record<string, unknown>[] = []
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const name of names) {
      await page.getByRole('button', { name, exact: true }).click()
      await page.locator('.strip-box[title="06 부위"]').click()
      const card = page.getByRole('region', { name: '부위로 몸 틀' })
      const line = card.getByRole('status')
      await expect(line).toHaveText('이 캐릭터 그림에 맞춘 몸 틀을 새로 만듭니다(꼬리, 무기 같은 부위 포함)')
      const pick = card.locator('.run-choice')
      await pick.getByLabel('실행할 AI').selectOption('claude')
      await pick.getByLabel('계정').selectOption(process.env.D5_ACCOUNT ?? 'claude-b')
      const started = Date.now()
      await card.getByRole('button', { name: '부위로 몸 틀 초안 만들기' }).click()
      await expect(line).toHaveText(/만드는 중입니다/)
      await expect(line).not.toHaveText(/만드는 중입니다/, { timeout: 1_800_000 })
      results.push({ name, seconds: Math.round((Date.now() - started) / 1000), line: await line.textContent(), card: await card.textContent() })
      await page.screenshot({ path: join(dir, `${name}-card.png`), fullPage: true })
      await page.locator('.crumb-link', { hasText: '라이브러리' }).first().click()
    }
  } finally {
    await app.close()
  }
  const after = await openLibrary(root)
  await loadLibraryBodyPlans(after)
  for (const r of results) {
    const assetId = (await (async () => {
      for (const id of await readdir(join(root, 'assets'))) {
        if (JSON.parse(await readFile(join(root, 'assets', id, 'meta.json'), 'utf8')).name === r.name) return id
      }
      return ''
    })())
    const asset = await openAsset(after, assetId)
    const id = await planForAsset(after, assetId)
    if (!id) { r.plan = null; continue }
    const view = await openBodyPlan(after, id)
    const source = await readPartsSource(asset)
    const plan = draftPlan(view)
    const report = partsDraftReport(plan, partsFit(plan, source), source)
    r.plan = { id, undo: view.undoReason, report, status: await partsBodyStatus(asset) }
    const runsDir = join(root, 'assets', assetId, 'runs')
    const runIds = (await readdir(runsDir)).sort()
    const last = JSON.parse(await readFile(join(runsDir, runIds.at(-1)!, 'run.json'), 'utf8'))
    r.run = { state: last.view.state, message: last.view.message, failure: last.view.failure }
    await writeFile(join(dir, `${r.name}-plan.json`), JSON.stringify(view.document, null, 1))
  }
  await writeFile(join(dir, 'result.json'), JSON.stringify(results, null, 1))
})
