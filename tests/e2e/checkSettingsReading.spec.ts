import { _electron as electron, expect, test } from '@playwright/test'
import { prepareFakeAi, writeTestSettings } from './taskFixture'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_MANNEQUIN_SCHEMA_VERSION, PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { rigDrawOrder } from '../../src/core/methods/pixel/render'
import { initialFit } from '../../src/core/methods/pixel/mannequin'
import { decodePng } from '../../src/core/png'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import type { RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { versionRef } from '../../src/core/stages/state'
import { pixelDocument } from '../../src/core/stages/pictures'
import { DIRECTION_AZIMUTH, MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { withFlips } from '../../src/shared/rig'
import { button, compareOn, launchTaskApp, openPage, pictureTools } from './w74Tasks'
import { requirePrereqs } from './prereqs'

const { dali } = requirePrereqs('python', 'dali')

const MOUSE = resolve('python/tests/fixtures/mouse_2')
const shots = process.env.AIXEL_E2E_SHOTS
const pythonPath = process.env.AIXEL_TEST_PYTHON

/** A quadruped with a 07 방향 draft, its parts and direction AI reviews off. */
async function makeLibrary(temp: string, withDirectionDraft = true, topDown = false, mapped = false): Promise<{ root: string; directionChecks: string; assetId: string }> {
  registerBuiltinMethods()
  const lib = await createLibrary(join(temp, 'lib'), '시험')
  const a = await importPicture(lib, join(MOUSE, 'base.png'), { name: '대상' })
  const metaFile = join(lib.root, 'assets', a.assetId, 'meta.json')
  await writeFile(metaFile, JSON.stringify({ ...JSON.parse(await readFile(metaFile, 'utf8')), partRig: 'quadruped',
    directionSet: topDown ? 'top-down' : 'quarter', ...((topDown || mapped) && { mannequin: true }) }))
  const asset = await openAsset(lib, a.assetId)
  await writeFile(join(asset.dir, 'check-settings.json'), JSON.stringify({ schemaVersion: 1, off: ['look', 'directions'] }))
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const touchVersion = await touch.commitVersion('human')
  const first = (await touch.readDraft()).document
  if (mapped) {
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(first, 'human')
    await pixel.commitVersion('human')
  }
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
  const picture = topDown || mapped ? decodePng(await readFile(join(MOUSE, 'base.png'))) : null
  const partsVersions = []
  for (const facing of topDown ? (mapped ? ['s'] : ['s', 'e']) : ['se']) {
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
  if (!withDirectionDraft) return { root: lib.root, directionChecks: join(seven.dir, 'checks'), assetId: a.assetId }
  const dirDoc = pixelDocument(doc.width,doc.height,doc.palette)
  const directionFrame = mapped && topDown ? 'dir-e' : 'dir-ne'
  dirDoc.frames = [{id:directionFrame,durationMs:100}]
  dirDoc.layers = [{id:'generated-directions',kind:'pixel',visible:true,name:'방향 그림',cels:{[directionFrame]:{image:await asset.blobs.put(await readFile(join(MOUSE,'base.png')),'png'),x:0,y:0,z:0}}}]
  dirDoc.directions = topDown ? withFlips({ set: 'top-down', base: 's', drawn: { e: directionFrame }, flip: {} })
    : withFlips({set:'quarter',base:'se',drawn:{ne:'dir-ne'},flip:{}})
  await seven.createDraft(dirDoc,'human',{inputs:[versionRef(asset, partsVersions[0])],startedFrom:null})
  if (mapped) {
    const documentHashValue = documentHash((await seven.readDraft()).document)
    await mkdir(join(seven.dir, 'checks'), { recursive: true })
    await writeFile(join(seven.dir, 'checks', `${documentHashValue}.json`), JSON.stringify({
      documentHash: documentHashValue, proposals: [], checks: [{
        ...row('ne-height', '오른쪽 위 · 키', 'notice', [{ x: 12, y: 12 }]), frameId: directionFrame
      }]
    }))
  }
  return { root: lib.root, directionChecks: join(seven.dir, 'checks'), assetId: a.assetId }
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

// W144: a confirmed 부위 with no checks yet runs its check by itself on opening. Sending it leaves the screen's buttons on,
// and a start the main process rejects says why, whoever asked for it.
test('부위를 열 때의 자동 검사는 단추를 잠그지 않고, 시작하지 못하면 까닭을 알린다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'w144-rig-check-'))
  try {
    const { root } = await makeLibrary(temp)
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeTestSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      // The first start waits, then every start is rejected.
      await app.evaluate(({ ipcMain }) => {
        let count = 0
        ipcMain.removeHandler('runs:start')
        ipcMain.handle('runs:start', async () => {
          const nth = ++count
          if (nth === 1) await new Promise<void>((resolve) => ipcMain.once('test:reject-start', () => resolve()))
          throw new Error(`시험 거절 ${nth}`)
        })
      })
      await page.getByRole('button', { name: '대상', exact: true }).click()
      await page.locator('.strip-box[title="부위"]').click()
      await page.getByRole('button', { name: '보기', exact: true }).click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('부위')
      await expect.poll(() => app.evaluate(({ ipcMain }) => ipcMain.listenerCount('test:reject-start'))).toBe(1)
      const recheck = page.getByRole('button', { name: '다시 검사', exact: true })
      await expect(recheck).toBeDisabled()
      await expect(button(page, '부위 다시 계산')).toBeEnabled()
      await app.evaluate(({ ipcMain }) => { ipcMain.emit('test:reject-start') })
      await expect(page.getByText('시험 거절 1', { exact: true })).toBeVisible()
      await recheck.click()
      await expect(page.getByText('시험 거절 2', { exact: true })).toBeVisible()
      await expect(recheck).toBeEnabled()
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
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

test('W100 B12 · 방향 그림과 위치 검사, 정확한 부위, 보내기를 한 지도에서 연다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  test.setTimeout(120_000)
  const temp = await mkdtemp(join(tmpdir(), 'w100-directions-'))
  try {
    const { root, assetId, directionChecks } = await makeLibrary(temp, true, false, true)
    const fake = await prepareFakeAi(temp)
    await fake.setPlan({ message: '가짜 방향 검토를 마쳤습니다.' })
    const app = await launchTaskApp(join(temp, 'user'), root, fake.env, { agyDraw: false })
    try {
      const page = await openPage(app, 1280, 760)
      await button(page, '대상').click()
      const map = page.locator('.ws-map')
      const directionTab = map.locator('[data-tab=directions]')
      await directionTab.click()
      await expect(directionTab).toHaveAttribute('aria-current', 'step')
      await expect(page.locator('.ws-internal-stages')).toHaveCount(0)
      await expect(page.locator('.dir-strip-row figure')).toHaveCount(4)
      await expect(page.locator('.dir-strip-row figure').first()).toHaveAttribute('data-direction', 'se')
      await expect(page.locator('.dir-strip-row [data-direction=nw]')).toContainText('오른쪽 위 반전')
      await expect(page.locator('.dir-strip-row [data-direction=sw]')).toContainText('오른쪽 아래 반전')
      await button(page, '오른쪽 위 미리 보기').click()
      const preview = page.getByRole('complementary', { name: '돌아서 있기 · 1배' })
      await expect(preview.getByRole('img')).toHaveAttribute('alt', '오른쪽 위')
      await page.keyboard.press('ArrowLeft')
      await expect(preview.getByRole('img')).toHaveAttribute('alt', '오른쪽 아래 · 기준 그림')
      await page.keyboard.press('Escape')
      await expect(preview).toHaveCount(0)
      await expect(button(page, '오른쪽 위 미리 보기')).toBeFocused()

      const todo = page.locator('.ws-todo')
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      await page.locator('.ws-status .ws-checks-btn').click()
      await expect(checks).toBeVisible()
      const item = checks.getByRole('button', { name: /오른쪽 위 · 키/ })
      await expect(item).toBeVisible()
      await item.click()
      await expect(item).toHaveAttribute('aria-pressed', 'true')
      await checks.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(page.locator('.dir-strip-row [data-direction=ne] .pic-mark').first()).toBeVisible()
      await todo.getByRole('button', { name: '방향 다시 검사 · AI 없이' }).click()
      await expect.poll(async () => {
        try {
          const files = await readdir(directionChecks)
          const reports = await Promise.all(files.map(async (file) => await readFile(join(directionChecks, file), 'utf8')))
          return reports.some((report) => {
            const saved = JSON.parse(report) as { skipped?: { id: string }[]; checks: { id: string }[] }
            return saved.skipped?.some(({ id }) => id === 'directions') && saved.checks.some(({ id }) => id === 'ne-height')
          })
        } catch { return false }
      }, { timeout: 30_000 }).toBe(true)
      await page.locator('.ws-status .ws-checks-btn').click()
      await checks.getByRole('button', { name: '검사 설정', exact: true }).click()
      const settings = page.getByRole('dialog', { name: '검사 설정' })
      await settings.locator('.asset-checks > summary').click()
      await settings.getByText('검사 규칙', { exact: true }).click()
      const directionRule = settings.getByRole('checkbox', { name: /^방향 그림/ })
      await expect(directionRule).not.toBeChecked()
      await directionRule.click()
      await expect(directionRule).toBeChecked()
      await settings.locator('.ws-pop-foot').getByRole('button', { name: '닫기', exact: true }).click()
      await todo.getByRole('button', { name: '방향 검토 · AI', exact: true }).click()
      await expect.poll(async () => {
        const files = await readdir(directionChecks)
        const reports = await Promise.all(files.map(async (file) => await readFile(join(directionChecks, file), 'utf8')))
        return reports.some((report) => report.includes('가짜 방향 검토를 마쳤습니다.'))
      }, { timeout: 30_000 }).toBe(true)
      await page.locator('.ws-status .ws-checks-btn').click()
      await expect(checks.getByRole('button', { name: /가짜 방향 검토를 마쳤습니다/ })).toBeVisible()
      await checks.getByRole('button', { name: '닫기', exact: true }).click()
      await todo.locator('.ws-next').filter({ hasText: /확정/ }).click()
      await expect.poll(async () => {
        const current = await openAsset(await openLibrary(root), assetId)
        return (await new StageStore<PixelDocument>(current, '07-directions').latestVersion())?.version
      }).toBe(1)
      const parts = page.getByRole('region', { name: '방향별 부위' })
      await parts.getByRole('button', { name: /오른쪽 위/ }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('부위(오른쪽 위)')
      await expect(directionTab).toHaveAttribute('aria-current', 'step')
      await expect(page.locator('.ws-internal-stages')).toHaveCount(0)
      await expect(todo.locator('.ws-next')).toHaveText('부위 만들기')
      await button(page, '방향 그림 열기').click()
      // 방향별 부위가 남았으므로 보내기보다 그 부위를 먼저 추천한다. 보내기는 지도에서 연다.
      await expect(todo.locator('.ws-next')).toHaveText('오른쪽 위 부위 만들기')
      await map.locator('[data-tab=send]').click()
      await expect(map.locator('[data-tab=send]')).toHaveAttribute('aria-current', 'step')
      await expect(page.getByRole('region', { name: '게임에 보내기' })).toBeVisible()
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('W100 B12 · 탑뷰 아래 기준은 위와 옆을 세 자리로 보여 준다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'w100-top-directions-'))
  try {
    const { root } = await makeLibrary(temp, true, true, true)
    const app = await launchTaskApp(join(temp, 'user'), root)
    try {
      const page = await openPage(app, 1280, 760)
      await button(page, '대상').click()
      await page.locator('.ws-map [data-tab=directions]').click()
      const cards = page.locator('.dir-strip-row figure')
      await expect(cards).toHaveCount(3)
      expect(await cards.evaluateAll((items) => items.map((item) => item.getAttribute('data-direction')))).toEqual(['s', 'n', 'e'])
      await expect(cards.nth(0)).toContainText('아래쪽(정면)')
      await expect(cards.nth(1)).toContainText('아직 그림 없음')
      await expect(cards.nth(2)).toContainText('이 그림을 반전해 왼쪽에 사용')
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

for (const [count, saved] of [[2, 1], [2, 2], [1, 0]]) test(`W100 방향 ${count}장 요청에서 ${count === 1 ? '두' : '세'} 번째 생성 중단 · ${saved}장 저장`, async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  const temp = await mkdtemp(join(tmpdir(), 'w100-direction-cap-'))
  try {
    const { root, assetId } = await makeLibrary(temp, false, true, true)
    const fake = await prepareFakeAi(temp)
    const original = join(MOUSE, 'base.png')
    await fake.setPlan({
      savedOriginal: saved ? original : null, savedSecond: saved === 2 ? original : null,
      generatedOriginal: saved === 2 ? null : original, generatedSecond: count === 1 ? original : null,
      codexEvents: ['a', 'b', 'c'].slice(0, count + 1).map(id => ({ event: { type: 'item.started', item: { type: 'tool_call', tool: 'image_generation', id } } })),
      holdMs: 60_000
    })
    const app = await launchTaskApp(join(temp, 'user'), root, fake.env, { agyDraw: false })
    try {
      const page = await openPage(app, 1280, 760)
      await button(page, '대상').click()
      await page.locator('.ws-map [data-tab=directions]').click()
      await button(page, '오른쪽 그리기 · AI ▾').click()
      const picker = page.getByRole('group', { name: '그릴 방향' })
      if (count === 2) await picker.getByRole('checkbox', { name: '위쪽(뒷면)' }).check()
      await button(page, '실행').click()
      const note = page.locator('.ws-note')
      if (!saved) {
        await expect(note).toHaveText(/원본 2장.*다시 요청.*직접.*비용/, { timeout: 15_000 })
        await expect(page.locator('.ws-todo').getByRole('button', { name: '받기', exact: true })).toHaveCount(0)
      } else if (saved === 1) {
        await expect(note).toContainText('요청한 2장을 다 받지 못했습니다. 다시 요청해 주세요.', { timeout: 15_000 })
      } else {
        await expect(page.locator('.ws-todo').getByRole('button', { name: '받기', exact: true })).toBeEnabled({ timeout: 60_000 })
        for (const name of ['n', 'e']) await expect(page.locator(`.dir-strip-row [data-direction=${name}] img`).first()).toBeVisible()
      }
      await expect(note).toContainText('추가 생성이 시작돼 비용이 들었을 수 있습니다.', { timeout: 15_000 })
      const dir = join(root, 'assets', assetId, 'runs')
      const run = join(dir, (await readdir(dir))[0])
      const { view } = JSON.parse(await readFile(join(run, 'run.json'), 'utf8'))
      if (!saved) {
        expect(view.state).toBe('failed')
        expect(view.failure.code).toBe('result-missing')
        expect(view.progress.generation).toEqual({ count: null, started: 2, attempted: 2, limit: 1 })
        expect(await readdir(join(run, 'work/out'))).toEqual(['originals'])
        expect((await readdir(join(run, 'work/out/originals'))).sort()).toEqual(['original-1.png', 'original-2.png'])
        return
      }
      expect(view.progress.generation).toEqual({ count: null, started: 3, attempted: 3, limit: 2 })
      expect(await readFile(join(run, 'work', 'out', 'candidate-1.png'))).toEqual(await readFile(original))
      expect(view.state).toBe(saved === 1 ? 'failed' : 'done')
      if (saved === 1) {
        await expect(note).toContainText('원본은 실행 기록에 보존됨')
        expect(await readFile(join(run, 'work', 'out', 'originals', 'original-1.png'))).toEqual(await readFile(original))
      } else {
        await app.evaluate(({ ipcMain }) => {
          ipcMain.removeHandler('runs:accept')
          ipcMain.handle('runs:accept', () => ({ ok: false, error: '방향 그림 받기 오류' }))
        })
        await page.locator('.ws-todo').getByRole('button', { name: '받기', exact: true }).click()
        await expect(note).toHaveText(/방향 그림 받기 오류.*초과 생성 시도.*비용/)
      }
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('W100 B12 · 한 방향을 골라 그린 결과를 받아 확정하고 부위를 연다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  const temp = await mkdtemp(join(tmpdir(), 'w100-direction-draw-'))
  try {
    const { root, assetId } = await makeLibrary(temp, false, false, true)
    const fake = await prepareFakeAi(temp)
    await fake.setPlan({ directionPicture: join(MOUSE, 'base.png') })
    const app = await launchTaskApp(join(temp, 'user'), root, fake.env, { agyDraw: false })
    try {
      const page = await openPage(app, 1280, 760)
      await button(page, '대상').click()
      await page.locator('.ws-map [data-tab=directions]').click()
      const todo = page.locator('.ws-todo')
      await expect(page.locator('.dir-strip-row [data-direction=ne]')).toContainText('아직 그림 없음')
      await button(page, '오른쪽 위 그리기 · AI ▾').click()
      const picker = page.getByRole('group', { name: '그릴 방향' })
      await expect(picker.getByRole('checkbox', { name: '오른쪽 아래 · 기준' })).toBeDisabled()
      await expect(picker.getByRole('checkbox', { name: '오른쪽 위' })).toBeChecked()
      await expect(picker.getByRole('checkbox', { name: '왼쪽 위' })).not.toBeChecked()
      await button(page, '실행').click()
      await expect.poll(async () => (await fake.styleCalls()).map(({ kind }) => kind)).toEqual(['direction-picture'])
      const [{ prompt }] = await fake.styleCalls()
      const foot = opaqueBox(decodePng(await readFile(join(MOUSE, 'base.png'))))!.bottom
      expect(prompt).toMatch(new RegExp(`out/candidate-1\\.png · ne: \\d+~${foot}줄, 발 줄 ${foot}`))
      expect(prompt).toContain('팔·다리가 카메라 앞뒤에서 겹치거나 가려지는 자세')
      await expect(page.locator('.dir-strip-row [data-direction=ne] img').first()).toBeVisible({ timeout: 60_000 })
      await todo.getByRole('button', { name: '받기', exact: true }).click()
      await expect.poll(async () => {
        const asset = await openAsset(await openLibrary(root), assetId)
        const draft = await new StageStore<PixelDocument>(asset, '07-directions').readDraft().catch(() => null)
        return draft?.document.directions
      }).toMatchObject({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' } })
      await expect(page.locator('.dir-strip-row [data-direction=nw]')).toContainText('오른쪽 위 반전')
      await todo.locator('.ws-next').filter({ hasText: /확정/ }).click()
      await expect.poll(async () => {
        const asset = await openAsset(await openLibrary(root), assetId)
        return (await new StageStore<PixelDocument>(asset, '07-directions').latestVersion())?.document.directions?.drawn.ne
      }).toBe('dir-ne')
      await page.getByRole('region', { name: '방향별 부위' }).getByRole('button', { name: /오른쪽 위/ }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('부위(오른쪽 위)')
      await expect(todo.locator('.ws-next')).toHaveText('부위 만들기')
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})


test('방향별 부위에서 함께 붙은 점을 끌면 관절도 옮겨지고 다시 검사에 반영된다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
  const temp = await mkdtemp(join(tmpdir(), 'aixel-dirjoint-'))
  try {
    const { root, assetId } = await makeLibrary(temp, true, true, true)
    const asset = await openAsset(await openLibrary(root), assetId)
    const seven = new StageStore<PixelDocument>(asset, '07-directions')
    await seven.commitVersion('human', (await seven.readDraft()).origin!.inputs)
    await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, directionParts: ['e'] }))
    const stage = new StageStore<PixelDocument>(asset, '08-parts-e')
    const prepared = await prepareStageRun({ target: { root, assetId, stageId: stage.stageId },
      worker: { type: 'app', job: 'script', name: '부위' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    await acceptPixelStage(prepared, await runPixelStage(prepared, join(temp, 'cut')), 'fixture')
    const original = (await stage.readDraft()).document
    const rig = findRigLayer(original)!
    const front = rigDrawOrder(rig.parts.map(({ id }) => id), rig.frames[original.frames[0].id]).at(-1)!
    const part = rig.parts.find(({ id }) => id === front.partId)!
    const shape = rig.shapes.find(({ id }) => id === front.shapeId)!
    const pixels = decodePng(await asset.blobs.get(shape.image))
    const alphaIndex = pixels.data.findIndex((alpha, i) => i % 4 === 3 && alpha > 0)
    expect(alphaIndex).toBeGreaterThanOrEqual(0)
    const solid = Math.floor(alphaIndex / 4)
    const fake = await prepareFakeAi(temp)
    const app = await launchTaskApp(join(temp, 'user'), root, fake.env)
    try {
      const page = await openPage(app)
      await button(page, '대상').click()
      await page.locator('.ws-map [data-tab=directions]').click()
      await page.getByRole('region', { name: '방향별 부위' }).getByRole('button', { name: /오른쪽/ }).click()
      await button(page, '직접 고치기').click()
      const canvas = page.locator('.ed-hit')
      await expect(canvas).toBeVisible()
      const review = page.getByText(/^직접 확인할 관절 \d+개$/)
      await expect(review).toBeInViewport()
      await review.click()
      await expect(review.locator('..').locator('span')).toBeInViewport()
      await review.click()
      const seamCount = page.getByText(/^회전 연결부 밑칠 \d+칸$/)
      await expect(seamCount).toBeInViewport()
      expect(rig.directionSetup?.review.length).toBeGreaterThan(0)
      await expect(seamCount).toHaveText(`회전 연결부 밑칠 ${rig.directionSetup?.seamCells}칸`)
      const box = await canvas.boundingBox()
      if (!box) throw new Error('편집 칸이 보이지 않습니다')
      const zoom = box.width / original.width
      await page.mouse.click(box.x + (front.x + solid % pixels.width + 0.5) * zoom,
        box.y + (front.y + Math.floor(solid / pixels.width) + 0.5) * zoom)
      const anchor = page.locator('.ed-rig-handles:not(.ed-rig-reference *)').getByRole('button', { name: /붙는 점 끌기/ })
      await expect(anchor).toBeVisible()
      const handle = await anchor.boundingBox()
      if (!handle) throw new Error('붙는 점이 보이지 않습니다')
      const x = handle.x + handle.width / 2
      const y = handle.y + handle.height / 2
      const dx = part.anchor.x < original.width - 2 ? 2 : -2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + zoom * dx, y, { steps: 4 })
      await page.mouse.up()
      const next = { x: part.anchor.x + dx, y: part.anchor.y }
      await expect.poll(async () => {
        const edited = findRigLayer((await stage.readDraft()).document)!
        const moved = edited.parts.find(({ id }) => id === part.id)!
        return [moved.anchor, moved.pivot, edited.skeleton?.bones.find(({ id }) => id === part.joint)?.pivot]
      }).toEqual([next, next, next])
      const hash = documentHash((await stage.readDraft()).document)
      await page.locator('.ws-status .ws-checks-btn').click()
      await button(page, '다시 검사').click()
      await expect.poll(async () => {
        const report = await readFile(join(stage.dir, 'checks', `${hash}.json`), 'utf8').catch(() => null)
        return report !== null && JSON.parse(report).checks.some(({ id, picture }: { id: string; picture?: string }) => id === 'flex' && picture)
      }).toBe(true)
      const report = JSON.parse(await readFile(join(stage.dir, 'checks', `${hash}.json`), 'utf8'))
      expect(report.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'direction-joints-review', amount: `${rig.directionSetup?.review.length}개` }),
        expect.objectContaining({ id: 'direction-seams', amount: `${rig.directionSetup?.seamCells}칸` })
      ]))
      expect(findRigLayer((await stage.readDraft()).document)?.directionSetup).toEqual(rig.directionSetup)
      expect(await fake.styleCalls()).toEqual([])
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('W100 B12 · 04에 새 판이 생기면 08의 지도와 부위 행에 같은 경고가 뜬다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'w100-stale-direction-parts-'))
  try {
    const { root, assetId } = await makeLibrary(temp, true, false, true)
    const library = await openLibrary(root)
    const asset = await openAsset(library, assetId)
    const seven = new StageStore<PixelDocument>(asset, '07-directions')
    const from = (await seven.readDraft()).origin!.inputs
    const directions = await seven.commitVersion('human', from)
    const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()
    const base = await new StageStore<PixelDocument>(asset, '06-parts').latestVersion()
    const eight = new StageStore<PixelDocument>(asset, '08-parts-ne')
    const inputs = [versionRef(asset, directions), versionRef(asset, model!)]
    await eight.createDraft(base!.document, 'tool:test', { inputs, startedFrom: null })
    await eight.commitVersion('human', inputs)
    const metaFile = join(asset.dir, 'meta.json')
    await writeFile(metaFile, JSON.stringify({ ...asset.meta, directionParts: ['ne'] }))
    await new StageStore<PixelDocument>(asset, '04-touch').commitVersion('human')
    const app = await launchTaskApp(join(temp, 'user'), root)
    try {
      const page = await openPage(app, 1280, 760)
      await button(page, '대상').click()
      const directionTab = page.locator('.ws-map [data-tab=directions]')
      await directionTab.click()
      const parts = page.getByRole('region', { name: '방향별 부위' })
      const row = parts.getByRole('button', { name: /오른쪽 위/ })
      const warning = '앞 단계에 새 판이 있다'
      await expect(row.getByRole('img', { name: warning, exact: true })).toBeVisible()
      await expect(row).toContainText(warning)
      await row.click()
      await expect(page.locator('.stage-title h1')).toHaveText('부위(오른쪽 위)')
      await expect(directionTab.getByRole('img', { name: warning, exact: true })).toBeVisible()
      await expect(row.getByRole('img', { name: warning, exact: true })).toBeVisible()
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('W100 B12 · 방향을 지운 작업본을 밀어 봐도 확정 판의 그림이 남는다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'w100-direction-compare-'))
  try {
    const { root, assetId } = await makeLibrary(temp, true, false, true)
    const asset = await openAsset(await openLibrary(root), assetId)
    const seven = new StageStore<PixelDocument>(asset, '07-directions')
    const first = await seven.readDraft()
    const origin = first.origin!
    await seven.replaceDraft({ ...first.document, directions: { set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} } },
      'human', origin, first)
    await seven.commitVersion('human', origin.inputs)
    const draft = await seven.readDraft()
    await seven.replaceDraft({ ...draft.document, directions: { set: 'quarter', base: 'se', drawn: { nw: 'dir-ne' }, flip: {} } },
      'human', origin, draft)
    const app = await launchTaskApp(join(temp, 'user'), root)
    try {
      const page = await openPage(app, 1280, 760)
      await button(page, '대상').click()
      await page.locator('.ws-map [data-tab=directions]').click()
      const ne = page.locator('.dir-strip-row [data-direction=ne]')
      await expect(ne).toContainText('아직 그림 없음')
      await compareOn(page)
      await expect(ne.locator('img')).toBeVisible()
      await expect(ne.getByText('위 그림 · 아직 그림 없음')).toBeVisible()
      const nw = page.locator('.dir-strip-row [data-direction=nw]')
      await expect(nw.locator('img')).toBeVisible()
      await expect(nw.getByText('아래 그림 · 아직 그림 없음')).toBeVisible()
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('W100 B12 · 달이의 탑뷰 이전 판을 봐도 현재 부위 연결은 그대로다', async () => {
  const source = dali
  test.skip(!source, '달이 시험용 라이브러리 사본이 없어 건너뜀(AIXEL_TEST_SKIP_MISSING)')
  const assetId = '3a9fd426-734e-4bc2-8a48-ec4ed113992f'
  const temp = await mkdtemp(join(tmpdir(), 'w100-dali-directions-'))
  try {
    const root = join(temp, 'lib')
    await cp(source!, root, { recursive: true })
    registerBuiltinMethods()
    const asset = await openAsset(await openLibrary(root), assetId)
    const seven = new StageStore<PixelDocument>(asset, '07-directions')
    const draft = await seven.readDraft()
    const current = (await seven.latestVersion())!
    const origin = { inputs: current.inputs, startedFrom: null }
    const directions = current.document.directions!
    await seven.replaceDraft({ ...current.document, directions: { ...directions, base: 'e' } }, 'tool:test', origin, draft)
    const older = await seven.commitVersion('human', origin.inputs)
    const drawn = { ...directions.drawn, e: directions.drawn.n }
    await seven.replaceDraft({ ...current.document, directions: withFlips({ ...directions, drawn }) },
      'tool:test', origin, await seven.readDraft())
    await seven.commitVersion('human', origin.inputs)
    await writeFile(join(asset.dir, 'meta.json'), JSON.stringify({ ...asset.meta, directionParts: ['n', 'e'] }))
    const app = await launchTaskApp(join(temp, 'user'), root)
    try {
      const page = await openPage(app, 1280, 760)
      await button(page, '달이').click()
      await button(page, '방향 그림 열기').click()
      const picture = page.locator('.dir-strip-row figure')
      const rows = page.getByRole('region', { name: '방향별 부위' })
      await expect(picture.first()).toHaveAttribute('data-direction', 's')
      await expect(picture).toHaveCount(3)
      await expect(rows.getByRole('button', { name: /아래쪽.*기준/ })).toBeVisible()
      await pictureTools(page).getByRole('button', { name: /^판 ·/ }).click()
      await pictureTools(page).getByRole('button', { name: `${older.version}판`, exact: true }).click()
      await expect(picture.first()).toHaveAttribute('data-direction', 'e')
      await expect(rows.getByRole('button', { name: /아래쪽.*기준/ })).toBeVisible()
      await expect(rows.getByRole('button', { name: /오른쪽.*기준/ })).toHaveCount(0)
      await rows.getByRole('button', { name: /오른쪽/ }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('부위(오른쪽)')
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
