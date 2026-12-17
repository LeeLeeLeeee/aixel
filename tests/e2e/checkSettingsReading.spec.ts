import { _electron as electron, expect, test } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_MANNEQUIN_SCHEMA_VERSION, PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { decodePng } from '../../src/core/png'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import type { RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { documentHash, StageStore } from '../../src/core/stage'
import { versionRef } from '../../src/core/stages/state'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DIRECTION_AZIMUTH, MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { withFlips } from '../../src/shared/rig'
import { button, launchTaskApp, openPage } from './w74Tasks'

const MOUSE = resolve('python/tests/fixtures/mouse_2')
const shots = process.env.AIXEL_E2E_SHOTS
const pythonPath = process.env.AIXEL_TEST_PYTHON

/** A quadruped with a 07 방향 draft, its parts and direction AI reviews off. */
async function makeLibrary(temp: string, withDirectionDraft = true, topDown = false): Promise<{ root: string; directionChecks: string }> {
  registerBuiltinMethods()
  const lib = await createLibrary(join(temp, 'lib'), '시험')
  const a = await importPicture(lib, join(MOUSE, 'base.png'), { name: '대상' })
  const metaFile = join(lib.root, 'assets', a.assetId, 'meta.json')
  await writeFile(metaFile, JSON.stringify({ ...JSON.parse(await readFile(metaFile, 'utf8')), partRig: 'quadruped',
    directionSet: topDown ? 'top-down' : 'quarter', ...(topDown && { mannequin: true }) }))
  const asset = await openAsset(lib, a.assetId)
  await writeFile(join(asset.dir, 'check-settings.json'), JSON.stringify({ schemaVersion: 1, off: ['look', 'directions'] }))
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const touchVersion = await touch.commitVersion('human')
  const first = (await touch.readDraft()).document
  const firstLayer = first.layers[0]
  const cel = firstLayer.kind === 'pixel' ? firstLayer.cels[first.frames[0].id] : undefined
  if (!cel) throw new Error('no cel')
  await touch.applyEdit({ author:'tool:test', reason:'two cuts', baseHash:documentHash(first), changes:addFrame(first,{ durationMs:100,cels:{[firstLayer.id]:{image:cel.image,x:cel.x,y:cel.y}}}).changes })
  const doc = (await touch.readDraft()).document
  const hash = documentHash(doc)
  const row = (id: string, label: string, level: string, cells: {x:number,y:number}[]) => ({ id,label,level,ok:level==='block',text:label,amount:`${cells.length}칸`,cells,cellCount:cells.length,frameId:doc.frames[0].id,candidateId:null,proposalId:null })
  await mkdir(join(touch.dir,'checks'),{recursive:true})
  await writeFile(join(touch.dir,'checks',`${hash}.json`),JSON.stringify({ documentHash:hash,proposals:[],checks:[row('clusters','색 덩어리','notice',[{x:12,y:12}]),row('density','원본 격자','notice',[{x:20,y:20}]),row('padding','투명 여백','block',[])] }))
  const rig = JSON.parse(await readFile(join(MOUSE,'rig.json'),'utf8'))
  const parts: Record<string,RigFolderPart> = {}
  for (const f of await readdir(join(MOUSE,'parts'))) parts[f.replace(/\.json$/,'')] = JSON.parse(await readFile(join(MOUSE,'parts',f),'utf8'))
  const { layer } = await readRigFolder({rig,parts},{blobs:asset.blobs},{layerId:'rig',frameId:'f1'})
  const rigDoc: PixelDocument = {schemaVersion:PIXEL_SCHEMA_VERSION,width:rig.canvas[0],height:rig.canvas[1],palette:doc.palette,frames:[{id:'f1',durationMs:100}],tags:[],layers:[layer]}
  const joints = new StageStore<PixelDocument>(asset,'05-joints')
  const six = new StageStore<PixelDocument>(asset,'06-parts')
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const touchRef = versionRef(asset, touchVersion)
  const picture = topDown ? decodePng(await readFile(join(MOUSE, 'base.png'))) : null
  const partsVersions = []
  for (const facing of topDown ? ['s', 'e'] : ['se']) {
    const jointInputs = []
    if (picture) {
      const fit = initialFit('quadruped', { azimuth: DIRECTION_AZIMUTH[facing], elevation: 50 }, picture)
      const modelDoc: PixelDocument = { ...rigDoc, schemaVersion: PIXEL_MANNEQUIN_SCHEMA_VERSION, layers: [{ ...layer, mannequin: fit }] }
      const existing = await model.latestVersion()
      if (existing) {
        const current = await model.readDraft()
        await model.replaceDraft(modelDoc, 'tool:test', current.origin!, current)
      } else await model.createDraft(modelDoc, 'tool:test', { inputs: [touchRef], startedFrom: touchRef })
      jointInputs.push(touchRef, versionRef(asset, await model.commitVersion('human', [touchRef])))
    }
    if (!partsVersions.length) {
      await joints.createDraft(rigDoc,'tool:test')
      await six.createDraft(rigDoc,'tool:test')
    }
    const five = await joints.commitVersion('human', jointInputs)
    partsVersions.push(await six.commitVersion('human', [versionRef(asset, five)]))
  }
  const seven = new StageStore<PixelDocument>(asset, '07-directions')
  if (!withDirectionDraft) return { root: lib.root, directionChecks: join(seven.dir, 'checks') }
  const dirDoc = pixelDocument(doc.width,doc.height,doc.palette)
  dirDoc.frames = [{id:'dir-ne',durationMs:100}]
  dirDoc.layers = [{id:'generated-directions',kind:'pixel',visible:true,name:'방향 그림',cels:{'dir-ne':{image:await asset.blobs.put(await readFile(join(MOUSE,'base.png')),'png'),x:0,y:0,z:0}}}]
  dirDoc.directions = topDown ? withFlips({ set: 'top-down', base: 's', drawn: { e: 'dir-ne' }, flip: {} })
    : withFlips({set:'quarter',base:'se',drawn:{ne:'dir-ne'},flip:{}})
  await seven.createDraft(dirDoc,'human',{inputs:[versionRef(asset, partsVersions[0])],startedFrom:null})
  return { root: lib.root, directionChecks: join(seven.dir, 'checks') }
}

// M19b review 1: with the parts and direction reviews off, their request buttons stay off while the setting is read.
test('M19b: 검사 설정을 읽는 동안 꺼 둔 AI 검토 버튼도 꺼 둠', async () => {
  test.setTimeout(120_000)
  const temp = await mkdtemp(join(tmpdir(), 'm19b-review-'))
  try {
    const { root } = await makeLibrary(temp)
    const userData = join(temp,'user')
    await mkdir(userData)
    await writeTestSettings(userData)
    const app = await electron.launch({args:['.',`--user-data-dir=${userData}`],env:{...process.env,AIXEL_LIBRARY:root}})
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({width:1440,height:900})
      // A slow settings read, and AI run requests recorded instead of started.
      const patched = await app.evaluate(({ipcMain}) => {
        const map = (ipcMain as unknown as {_invokeHandlers:Map<string,(...args:unknown[])=>unknown>})._invokeHandlers
        const original = map.get('stages:check-settings')
        if (!original) return false
        const state = globalThis as unknown as { m19bReviewRequests: unknown[] }
        state.m19bReviewRequests = []
        ipcMain.removeHandler('runs:start')
        ipcMain.handle('runs:start', (_event, request) => {
          state.m19bReviewRequests.push(request)
          return { ok: false, error: '시험에서 요청만 기록' }
        })
        ipcMain.removeHandler('stages:check-settings')
        ipcMain.handle('stages:check-settings', async (...args) => {
          await new Promise((resolve) => setTimeout(resolve, 3000))
          return original(...args)
        })
        return true
      })
      expect(patched).toBe(true)
      // Only the AI review counts: entering a stage may start the app's own check script.
      const requests = (): Promise<number> => app.evaluate(() => (globalThis as unknown as { m19bReviewRequests: { worker: { type: string } }[] }).m19bReviewRequests
        .filter((r) => r.worker.type === 'cli').length)
      await page.getByRole('button',{name:'대상',exact:true}).click()
      const summary = page.locator('.asset-checks > summary')
      for (const [title, button] of [['부위', /^부위 검토 요청/], ['방향', /^방향 검토 요청/]] as const) {
        await page.locator(`.strip-box[title="${title}"]`).click()
        if (title === '부위') {
          await page.getByRole('button', { name: '보기', exact: true }).click()
          await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
        }
        await expect(page.locator('.stage-title h1')).toHaveText(title)
        await expect(summary).toHaveText('검사: 읽는 중')
        await expect(page.getByRole('button',{name:button})).toBeDisabled()
        await expect(page.locator('.stage-review-status')).toHaveText('검사 설정 읽는 중')
        if (shots) await page.screenshot({ path: join(shots, `m19b-review-reading-${title.slice(0, 2)}.png`) })
        await page.getByRole('button',{name:button}).click({ force: true })
        await expect(summary).toHaveText('검사: 부위 검토, 방향 그림 꺼 둠',{timeout:10_000})
        if (title === '부위') {
          await expect(page.getByRole('button',{name:button})).toBeDisabled()
          await expect(page.locator('.stage-review-status')).toContainText('부위 검토 꺼 둠')
        } else {
          // Read: 07 offers the app's own direction checks in the review's place (next test).
          await expect(page.getByRole('button',{name:button})).toHaveCount(0)
          await expect(page.getByRole('button',{name:'방향 다시 검사 · AI 없이'})).toBeEnabled()
        }
        expect(await requests()).toBe(0)
      }
    } finally { await app.close() }
  } finally { await rm(temp,{recursive:true,force:true}) }
})

// M19c review 1: 07 has no 다시 검사; with its AI review off, 「방향 다시 검사」 runs the app's Python direction checks.
test('M19c: 방향 AI 검토를 끄면 「방향 다시 검사」가 앱 검사만 돌림', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(120_000)
  const temp = await mkdtemp(join(tmpdir(), 'm19c-direction-'))
  try {
    const { root, directionChecks } = await makeLibrary(temp)
    // The saved direction check results that skipped the AI review (rigStageCli runDirectionCheck).
    const skippedReview = async (): Promise<{ checks: { id: string }[] }[]> => {
      const files = await readdir(directionChecks).catch(() => [] as string[])
      const saved = await Promise.all(files.filter((f) => f.endsWith('.json')).map(async (f) => JSON.parse(await readFile(join(directionChecks, f), 'utf8')) as { checks: { id: string }[]; skipped?: { id: string }[] }))
      return saved.filter((r) => r.skipped?.some((x) => x.id === 'directions'))
    }
    const userData = join(temp,'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const app = await electron.launch({args:['.',`--user-data-dir=${userData}`],env:{...process.env,AIXEL_LIBRARY:root}})
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({width:1440,height:900})
      await page.getByRole('button',{name:'대상',exact:true}).click()
      await page.locator('.strip-box[title="방향"]').click()
      await expect(page.locator('.stage-title h1')).toHaveText('방향')
      await expect(page.locator('.asset-checks > summary')).toHaveText('검사: 부위 검토, 방향 그림 꺼 둠')
      const recheck = page.getByRole('button',{name:'방향 다시 검사 · AI 없이'})
      await expect(page.locator('.stage-review-status')).toHaveText('방향 그림 AI 검토 꺼짐 · 앱 검사만')
      if (shots) await page.screenshot({ path: join(shots, 'm19c-direction-recheck-before.png') })
      expect(await skippedReview()).toHaveLength(0)
      await recheck.click()
      await expect.poll(async () => (await skippedReview()).length, { timeout: 60_000 }).toBe(1)
      await expect(recheck).toBeEnabled({ timeout: 10_000 })
      await expect(page.locator('.stage-review-status')).toHaveText('방향 그림 AI 검토 꺼짐 · 앱 검사만')
      const [saved] = await skippedReview()
      expect(saved.checks.map((c) => c.id)).toEqual(expect.arrayContaining(['ne-height', 'ne-ground', 'ne-palette']))
      expect(saved.checks.map((c) => c.id)).not.toContain('directions')
      const card = page.locator('.card',{has:page.getByRole('heading',{name:/^검사/})}).first()
      await card.getByRole('button',{name:'펼치기'}).click()
      // The run's rows show on the card without leaving the stage, and the AI review is not among them.
      await expect(card).toContainText('오른쪽 위 · 키')
      await expect(card).toContainText('오른쪽 위 · 팔레트')
      await expect(page.getByRole('button',{name:/확정$/}).first()).toBeEnabled()
      if (shots) await page.screenshot({ path: join(shots, 'm19c-direction-recheck-after.png') })
    } finally { await app.close() }
  } finally { await rm(temp,{recursive:true,force:true}) }
})


test('첫 방향 그림 요청에서 기준 방향을 표시하고 선택을 막는다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'w89-direction-'))
  try {
    const { root } = await makeLibrary(temp, false)
    const app = await launchTaskApp(join(temp, 'user'), root)
    try {
      const page = await openPage(app)
      await button(page, '대상').click()
      await page.locator('.strip-box[title="방향"]').click()
      const directions = page.getByRole('group', { name: '그릴 방향' })
      const base = directions.getByRole('checkbox', { name: /오른쪽 아래.*기준/ })
      await expect(base).toHaveAttribute('disabled', '')
      await expect(base).not.toBeChecked()
      await expect(directions.getByRole('checkbox', { name: /오른쪽 위/ })).toBeEnabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('탑다운 방향을 처음부터 다시 요청하면 고른 부위 판의 모형 방향이 기준이 된다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'w89-direction-restart-'))
  try {
    const { root } = await makeLibrary(temp, true, true)
    const app = await launchTaskApp(join(temp, 'user'), root)
    try {
      const page = await openPage(app)
      await button(page, '대상').click()
      await page.locator('.strip-box[title="방향"]').click()
      await button(page, /^방향 작업본 그대로 쓰기/).click()
      await page.getByRole('tab', { name: '처음부터 다시' }).click()
      const input = page.getByRole('combobox', { name: '쓸 부위 판' })
      const directions = page.getByRole('group', { name: '그릴 방향' })
      await expect(directions.getByRole('checkbox', { name: '오른쪽 · 기준' })).toBeDisabled()
      await input.selectOption('1')
      await expect(directions.getByRole('checkbox', { name: '아래쪽(정면) · 기준' })).toBeDisabled()
      await expect(directions.getByRole('checkbox', { name: '오른쪽', exact: true })).toBeEnabled()
      await input.selectOption('2')
      await expect(directions.getByRole('checkbox', { name: '오른쪽 · 기준' })).toBeDisabled()
      await expect(directions.getByRole('checkbox', { name: '아래쪽(정면)', exact: true })).toBeEnabled()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
