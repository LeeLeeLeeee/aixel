import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { hashJson } from '../../src/core/hash'
import { createLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { setJoints } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { readMotion, readRigMotionChecks, recordMotionReview, recordRigMotionChecks } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { setAssetFinish } from '../../src/core/stages/state'
import { FINISH_OFF } from '../../src/shared/finish'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import type { PaintDocument, PaintStageId } from '../../src/shared/paint'
import { partLabel } from '../../src/shared/partNames'
import type { AixelRunsApi } from '../../src/shared/runs'
import type { AixelStagesApi } from '../../src/shared/stages'
import { openTaskMotion, toStageScreen, toTaskScreen } from './stageScreen'
import { touchSplit } from './w74Tasks'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

const CHARACTER_NAME = '모형 두발'
const FIRST_JOINTS_NAME = '확정 전 첫 관절'
const PROP_NAME = '가장자리 등불'
const MOTION_NAME = '무게 확인'
const PLAN_PROBLEM = '시험 움직임의 몸 중심이 받칠 발을 벗어납니다.'
const STRIDE = {
  'arm_l_up.raise': 25, 'arm_r_up.raise': -25, 'leg_l_up.raise': 20, 'leg_r_up.raise': -20,
  'leg_l_lo.bend': 15, 'leg_r_lo.bend': 15
}

async function createRigCharacter(lib: Library, temp: string, { name = CHARACTER_NAME, confirmJoints = true }: {
  name?: string
  confirmJoints?: boolean
} = {}) {
  const { asset } = await createCharacter(lib.root, {
    name, request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true
  })
  const target = (stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const silhouette = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(silhouette, x, y, '#c0602e')
  const fit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, silhouette), rest: STRIDE }
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const pixels = Buffer.from(picture.data)
  const colors = new Set<string>()
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3]) colors.add(`#${pixels.toString('hex', i, i + 3)}`)
  }
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human')
  await touch.commitVersion('human')

  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await openStage(target(MANNEQUIN_STAGE))
  const draft = await model.readDraft()
  const found = mannequinLayer(draft.document)!
  await model.saveEdit({
    author: 'human', reason: '자세', baseHash: documentHash(draft.document),
    changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }]
  })
  await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
  for (const id of ['05-joints', '06-parts']) {
    const prepared = await prepareStageRun({
      target: target(id), worker: { type: 'app', job: 'script', name: '관절' }, task: { kind: 'stage' }, seenDraftHash: null
    }, { pythonPath })
    await acceptPixelStage(prepared, await runPixelStage(prepared, join(temp, id)), `r-${id}`)
    if (!confirmJoints && id === '05-joints') break
    await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
  }
  return asset
}

async function createPaintProp(lib: Library) {
  const { asset } = await createKindAsset({
    root: lib.root, name: PROP_NAME, request: '그림 가장자리에 닿은 등불',
    gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
      footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side',
      light: null, exitFrame: false
    } }
  })
  const store = (id: PaintStageId) => new StageStore<PaintDocument>(asset, id)
  const refineTarget = { root: lib.root, assetId: asset.meta.assetId, stageId: '02-refine' }
  const sample = blankImage(16, 16)
  for (let y = 3; y < 14; y++) for (let x = 0; x < 8; x++) setPixel(sample, x, y, '#dc8d40')
  const doc = await paintDocumentFromPng(encodePng(sample), asset.blobs, '등불')
  await store('01-design').createDraft(doc, 'human')
  await store('01-design').commitVersion('human')
  await confirmStage(refineTarget, (await openStage(refineTarget)).draft!.documentHash)
  const refined = await store('02-refine').readVersion(1)
  const input = { assetId: asset.meta.assetId, stageId: '02-refine', version: 1, hash: refined.documentHash }
  await store('03-remove-background').createDraft(doc, 'human', { inputs: [input], startedFrom: input })
  const picked = await store('03-remove-background').commitVersion('human')
  const fitSource = { assetId: asset.meta.assetId, stageId: '03-remove-background', version: 1, hash: picked.documentHash }
  await store('04-fit').createDraft({
    ...doc, layout: { kind: 'prop', anchor: [4, 14], collision: { x: 0, y: 3, width: 8, height: 11 }, lightAt: null }
  }, 'human', { inputs: [fitSource], startedFrom: fitSource })
}

async function checkSettingsCase(check: '설정' | '알림' | '가장자리' | '비교' | '부위 검토' | '관절 비교' | '동작 이동') {
  const motionOnly = check === '설정' || check === '알림'
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m19c-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '검사 설정 C 시험')
    if (check === '가장자리') await createPaintProp(lib)
    if (check === '비교') {
      const { asset } = await createCharacter(lib.root, { name: '손질 전', request: '작은 점', gameId: null })
      const raw = new StageStore<PixelDocument>(asset, '02-pixel')
      const image = blankImage(64, 64)
      setPixel(image, 10, 10, '#c0602e')
      const doc = pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png'))
      await raw.createDraft(doc, 'human')
      await raw.commitVersion('human')
      const edit: CellsChange = {
        type: 'cells', layerId: doc.layers[0].id, frameId: doc.frames[0].id,
        cells: [{ x: 11, y: 10, before: null, after: '#c0602e' }]
      }
      await raw.saveEdit({ author: 'human', baseHash: documentHash(doc), changes: [edit] })
    }
    const asset = await createRigCharacter(lib, temp)
    const firstJointsAsset = check === '관절 비교'
      ? await createRigCharacter(lib, join(temp, 'first'), { name: FIRST_JOINTS_NAME, confirmJoints: false })
      : null
    const assetTarget = { root: lib.root, assetId: asset.meta.assetId }
    const rigTarget = { ...assetTarget, stageId: '06-parts' }
    const parts = new StageStore<PixelDocument>(asset, rigTarget.stageId)
    const { document: partDoc } = await parts.readVersion(1)
    const layer = partDoc.layers.find((l) => l.kind === 'rig-part')!
    const partId = layer.parts[0].id
    await writeFile(join(parts.dir, 'look.json'), JSON.stringify({
      rigHash: hashJson(layer),
      problems: [{ part: partId, kind: '관절 겹침', pose: 'rest', severity: 'visible', note: '시험용 관절 겹침' }]
    }))

    const motionId = await startMotion(lib, 'humanoid-walk')
    await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: (await openLibraryDoc(lib, 'motion', motionId)).hash })
    const moved = await createModelMotion(assetTarget, { motionId, name: MOTION_NAME, picture: 'parts' }, { pythonPath, resourceRoot: resolve('.') })
    expect(moved.model?.blocks).toEqual([])
    const motion = new StageStore<PixelDocument>(asset, moved.stageId)
    const { source } = await readMotion(motion)
    let doc = { ...partDoc, frames: [partDoc.frames[0]] }
    await motion.createDraft(doc, 'human', { inputs: [source], startedFrom: source })
    const secondCut = check === '알림' || check === '동작 이동'
    if (secondCut) {
      for (let index = 1; index < 6; index++) {
        await motion.saveEdit({
          author: 'human', baseHash: documentHash(doc),
          changes: duplicateFrame(doc, doc.frames[0].id, doc.frames.length).changes
        })
        doc = (await motion.readDraft()).document
      }
    }
    const cell = secondCut ? { frameId: doc.frames[1].id, x: 1, y: 1, partId: null } : undefined
    await recordRigMotionChecks(motion, doc, source, [{
      text: `${cell ? '2' : '1'}번: ${PLAN_PROBLEM}`, check: 'plan', rule: 'weight', notice: true,
      ...(cell && { cell, frameId: cell.frameId })
    }])
    await recordMotionReview(motion, documentHash(doc), source, 'codex', '시험 검토 완료', [{ top: 1, bottom: 30, areaPercent: 100 }])

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const bin = join(temp, 'local-bin')
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: [bin, process.env.PATH].join(delimiter) }
    })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      const btn = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const partsStage = page.locator('button.strip-box[title^="부위"]')
      const compareMore = page.locator('.compare-more > summary')
      const rules = page.locator('.asset-checks-rules > summary')
      const summary = page.locator('.asset-checks > summary')
      const turnOff = async (label: RegExp) => {
        await summary.click()
        const checkbox = page.getByRole('checkbox', { name: label })
        if (!await checkbox.isVisible()) await rules.click()
        await expect(checkbox).toBeChecked()
        await checkbox.click()
        await expect(checkbox).not.toBeChecked()
        await summary.click()
      }

      if (check === '동작 이동') {
        const touch = await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)
        await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(touch.document, 'human')
        await btn(CHARACTER_NAME).click()
        await toTaskScreen(page, '픽셀 손질')
        await page.locator('.ws-checks-btn').click()
        const other = page.locator('.todo-other')
        await expect(page.getByRole('dialog', { name: '검사 목록' })).toContainText('다른 동작과 단계')
        await other.locator('summary').first().click()
        const row = other.locator('.todo-group').filter({ hasText: PLAN_PROBLEM })
        await row.locator('summary').first().click()
        await row.getByRole('button', { name: '컷 2 그림에서 보기' }).click()
        await expect(page.locator('.wt-cut').nth(1)).toHaveAttribute('aria-pressed', 'true')
        await expect(page.locator('.ed-mark-label')).toHaveText('검사 픽셀 (1, 1)')
        return
      }
      if (motionOnly) {
        await btn(CHARACTER_NAME).click()
        await toStageScreen(page)
        await partsStage.click()
      }
      if (check === '가장자리') await test.step('배경 지우기에서 가장자리 알림을 끄고 크기 맞춤에서는 유지한다', async () => {
        await btn(PROP_NAME).click()
        await toStageScreen(page, '배경 지우기')
        const edgeRow = page.locator('.check-row').filter({ hasText: '그림 확인' })
        await expect(edgeRow).toBeVisible()
        await expect(btn('그림 확인 이 검사 끄기')).toHaveCount(0)
        await turnOff(/^그림이 가장자리에 닿음/)
        await expect(edgeRow).toHaveCount(0)
        await expect(page.getByRole('status').filter({ hasText: /꺼 둔 검사 .*그림이 가장자리에 닿음/ })).toBeVisible()

        await page.locator('button.strip-box[title="크기 맞춤"]').click()
        await expect(edgeRow).toBeVisible()
        await expect(btn('그림 확인 이 검사 끄기')).toHaveCount(0)
        await summary.click()
        await page.locator('.asset-checks-locked > summary').click()
        await expect(page.getByText('크기 맞춤에서 그림이 가장자리에 닿음', { exact: true })).toBeVisible()
      })

      if (check === '비교') await test.step('판 비교의 두 그림에 달라진 칸을 표시하고 단추 자리를 유지한다', async () => {
        const touch = new StageStore<PixelDocument>(asset, '04-touch')
        const touchDraft = await touch.readDraft()
        const { document } = touchDraft
        const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
        await pixel.createDraft(document, 'human')
        const pixelVersion = await pixel.commitVersion('human')
        const pixelInput = { assetId: asset.meta.assetId, stageId: '02-pixel', version: 1, hash: pixelVersion.documentHash }
        await touch.replaceDraft(document, 'human', { inputs: [pixelInput], startedFrom: pixelInput }, touchDraft)
        const edit: CellsChange = {
          type: 'cells', layerId: document.layers[0].id, frameId: document.frames[0].id,
          cells: [{ x: 0, y: 0, before: null, after: document.palette[0].slice(0, 7) }]
        }
        for (const store of [pixel, touch]) {
          await store.saveEdit({ author: 'human', baseHash: documentHash(document), changes: [edit] })
        }
        await pixel.commitVersion('human')
        for (const x of [1, 2]) {
          const draft = await pixel.readDraft()
          const nextEdit: CellsChange = { ...edit, cells: [{ ...edit.cells[0], x }] }
          await pixel.saveEdit({ author: 'human', baseHash: documentHash(draft.document), changes: [nextEdit] })
          await pixel.commitVersion('human')
        }
        await setAssetFinish(assetTarget, { ...FINISH_OFF, outline: { neighbors: 4, color: document.palette.at(-1)! } })
        await btn('손질 전').click()
        const show = btn('바뀐 칸만')
        const marks = page.locator('canvas.pic-cell-marks')
        await toTaskScreen(page, '픽셀 손질')
        const bar = page.getByRole('toolbar', { name: '그림 도구' })
        const choose = bar.getByRole('button', { name: /^견줄 그림 ·/ })
        const pick = async (name: string) => {
          await choose.click()
          await bar.getByRole('button', { name, exact: true }).click()
          await expect(choose).toContainText(name)
        }
        const finish = async (before: boolean) => {
          await btn('보기').click()
          const toggle = page.getByRole('menuitemcheckbox', { name: '마무리 보기' })
          await expect(toggle).toHaveAttribute('aria-checked', String(before))
          await toggle.click()
        }
        await expect(show).toHaveCount(0)
        const pic = page.locator('.dw-touch-canvas > .pic')
        const target = pic.locator('.pic-half').first().locator('.pic-tag')
        const summary = pic.locator('.pic-half').last().locator('.pic-tag')
        const backgroundLeft = async () => {
          await btn('보기').click()
          const light = page.getByRole('menuitemradio', { name: '밝음' })
          await expect(light).toBeVisible()
          const [box, item] = await Promise.all([bar.boundingBox(), light.boundingBox()])
          await page.keyboard.press('Escape')
          return item!.x - box!.x
        }
        const unavailable = await backgroundLeft()
        await expect(bar.getByRole('button', { name: '픽셀 1판', exact: true })).toHaveCount(0)
        await pick('픽셀 1판')
        await touchSplit(page, '1x')
        await choose.click()
        await expect(bar.getByRole('combobox', { name: '다른 비교 방식' })).toHaveValue('1x')
        await expect(bar.getByRole('button', { name: '픽셀 1판', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await choose.click()
        await expect(show).toBeEnabled()
        await show.click()
        await expect(marks).toHaveCount(0)
        await show.click()
        await expect(marks).toHaveCount(2)
        await expect(summary).toContainText('픽셀 작업본 · 다른 칸 1개')
        await btn('끔').click()
        await expect(show).toHaveCount(0)
        await expect(marks).toHaveCount(0)
        expect(await backgroundLeft()).toBe(unavailable)

        await btn('라이브러리').click()
        await btn(CHARACTER_NAME).click()
        await toTaskScreen(page, '픽셀 손질')
        await finish(true)
        await expect(show).toHaveCount(0)
        const before = await backgroundLeft()
        await pick('손질 1판')
        await touchSplit(page)
        await expect(summary).toContainText('다른 칸 1개')
        expect(await backgroundLeft()).toBe(before)
        const targetControls = [btn('밀어 보기'), btn('겹쳐 보기'), choose, show, btn('보기')]
        const layout = () => Promise.all(targetControls.map((control) => control.boundingBox()))
        const previousLayout = await layout()
        const left = pic.locator('.pic-half img').first()
        const first = await left.evaluate((img: HTMLImageElement) => img.src)
        expect(first).toBeTruthy()
        await pick('픽셀 4판')
        await expect(summary).toContainText('다른 칸 2개')
        await expect(left).not.toHaveAttribute('src', first)
        await pick('픽셀 1판')
        await expect(target).toHaveText('왼쪽 · 픽셀 1판')
        await expect(summary).toContainText('작업본 · 다른 칸 1개')
        await expect(left).toHaveAttribute('src', first)
        expect(await layout()).toEqual(previousLayout)
        await pick('손질 1판')
        await expect(target).toHaveText('왼쪽 · 손질 1판')
        await expect(summary).toContainText('작업본 · 다른 칸 1개')
        expect(await layout()).toEqual(previousLayout)
        expect(await backgroundLeft()).toBe(before)
        await show.click()
        await expect(marks).toHaveCount(0)
        await show.click()
        await expect(marks).toHaveCount(2)
        await finish(false)
        await expect(summary).toContainText('다른 칸 3개')
        await btn('겹쳐 보기').click()
        await expect(show).toHaveAttribute('aria-pressed', 'true')
        await expect(marks).toBeVisible()
        await show.click()
        await expect(marks).toHaveCount(0)
        await pick('픽셀 작업본')
        await expect(pic.locator('.pic-tag-left')).toHaveText('아래 · 픽셀 작업본')
      })

      if (check === '부위 검토') await test.step('부위 검토를 끄면 지난 지적을 숨기고 검토와 수정 요청을 막는다', async () => {
        await btn(CHARACTER_NAME).click()
        await toStageScreen(page)
        await partsStage.click()
        const review = btn(/^부위 검토 요청/)
        await expect(review).toBeEnabled()
        const folded = page.locator('.checks-folded').getByRole('button', { name: '펼치기' })
        if (await folded.isVisible()) await folded.click()
        const lookRow = page.locator('.check-row').filter({ hasText: '다른 모델의 부위 검토' })
        await lookRow.click()
        const retry = btn('이 부위만 다시')
        await expect(retry).toBeVisible()
        const assetRuns = () => page.evaluate(async ({ root, assetId }) => {
          const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
          return aixelRuns.assetRuns(root, assetId)
        }, assetTarget)
        const runCount = async () => (await assetRuns()).length
        const before = await runCount()
        const hiddenParts = page.getByRole('group', { name: '가려진 칸을 그릴 부위' })
        const guide = (await openStage(rigTarget)).partGuide!.find(({ spans }) => spans.length)!
        const name = partLabel(guide.id)
        const part = hiddenParts.getByRole('button', { name, exact: true })
        await expect(part.locator('.part-guide-dot')).toBeVisible()
        await part.hover()
        const highlight = page.locator('.part-guide-overlay path')
        await expect(highlight).toHaveAttribute('fill', guide.color)
        await expect(part.locator('.stage-picked')).toBeHidden()
        const partBounds = await part.boundingBox()
        await part.click()
        await expect(part.locator('.stage-picked')).toBeVisible()
        expect(await part.boundingBox()).toEqual(partBounds)
        await btn('가려진 칸 그리기').click()
        const request = page.getByRole('group', { name: '부위 AI 요청 확인' })
        const cancel = request.getByRole('button', { name: '취소', exact: true })
        const send = request.getByRole('button', { name: /^Codex에 요청 보내기$/ })
        await expect(request).toContainText(name)
        await expect(send).toBeVisible()
        await expect(cancel).toBeVisible()
        await cancel.click()
        await expect(request).toHaveCount(0)
        await btn('가려진 칸 그리기').click()
        const otherId = layer.parts.find(({ id, role }) => id !== guide.id && role !== 'fx')!.id
        await part.click()
        await hiddenParts.getByRole('button', { name: partLabel(otherId), exact: true }).click()
        await expect(request).toHaveCount(0)
        expect(await runCount()).toBe(before)
        await btn('가려진 칸 그리기').click()
        await expect(request).toContainText(partLabel(otherId))
        expect(await runCount()).toBe(before)
        await retry.click()
        await expect(request).toContainText('검토 지적 고치기')
        await cancel.click()
        await expect(request).toHaveCount(0)
        await retry.click()
        expect(await runCount()).toBe(before)
        await expect(send).toBeEnabled()
        await send.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
        await expect(request).toHaveCount(0)
        await expect.poll(async () => (await assetRuns()).at(0)?.state).toBe('failed')
        expect(await assetRuns()).toMatchObject([{ task: { rig: { job: 'fix-look', parts: [partId] } } }])
        await expect(retry).toBeEnabled()
        await retry.click()
        await turnOff(/^부위 검토/)
        await expect(review).toBeDisabled()
        await expect(retry).toHaveCount(0)
        await expect(lookRow).toHaveCount(0)
        await expect(request).toHaveCount(0)
        await expect(btn('다시 검사')).toBeVisible()

        const attempt = await page.evaluate(async ({ target, partId, seenDraftHash }) => {
          const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
          const worker = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as const
          const runsBefore = (await aixelRuns.assetRuns(target.root, target.assetId)).length
          const check = await aixelRuns.startRun({ target, worker, seenDraftHash, task: { kind: 'check', question: '검토' } })
          const fix = await aixelRuns.startRun({ target, worker, seenDraftHash, task: { kind: 'stage', rig: { job: 'fix-look', parts: [partId] } } })
          const runsAfter = (await aixelRuns.assetRuns(target.root, target.assetId)).length
          return { check, fix, runsBefore, runsAfter }
        }, { target: rigTarget, partId, seenDraftHash: documentHash(partDoc) })
        expect(attempt.check).toMatchObject({ ok: false, error: '다른 모델의 검토 꺼 둠', run: null })
        expect(attempt.fix).toMatchObject({ ok: false, error: '다른 모델의 검토 꺼 둠', run: null })
        expect(attempt.runsAfter).toBe(attempt.runsBefore)

        await btn('가려진 칸 그리기').click()
        expect(await runCount()).toBe(before + 1)
        await send.click()
        await expect.poll(runCount).toBe(before + 2)
        expect(await assetRuns()).toContainEqual(expect.objectContaining({
          task: expect.objectContaining({ rig: { job: 'draw-hidden', parts: [otherId] } })
        }))

        await expect.poll(async () => (await assetRuns()).at(0)?.state).toBe('failed')
        await summary.click()
        const lookEnabled = page.getByRole('checkbox', { name: /^부위 검토/ })
        if (!await lookEnabled.isVisible()) await rules.click()
        await expect(lookEnabled).not.toBeChecked()
        await lookEnabled.click()
        await expect(lookEnabled).toBeChecked()
        await summary.click()
        if (await folded.isVisible()) await folded.click()
        await expect(lookRow).toBeVisible()
        if (await lookRow.getAttribute('aria-pressed') !== 'true') await lookRow.click()
        const reason = '관절 겹침은 이 자세에서 허용합니다'
        await page.getByLabel('지적을 넘어가는 까닭').fill(reason)
        await btn('까닭 적고 넘기기').click()
        await expect(lookRow).toHaveCount(0)
        const passedRow = page.getByRole('button', { name: /넘어간 지적.*넘기기 기록/ })
        await expect(passedRow).toHaveCount(1)
        await passedRow.click()
        await expect(page.locator('.zoom-text')).toContainText(reason)
        expect(JSON.parse(await readFile(join(parts.dir, 'look-accepted.json'), 'utf8'))).toEqual([
          { part: partId, kind: '관절 겹침', reason }
        ])
      })

      if (motionOnly) await test.step('동작에서 몸 중심 알림을 숨기고 확정한 판에 설정을 남긴다', async () => {
        await app.evaluate(({ dialog }) => {
          dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
        })
        const openMotion = (name = MOTION_NAME) => openTaskMotion(page, name)
        const checks = page.getByRole('dialog', { name: '검사 목록', exact: true })
        const openChecks = () => page.locator('.ws-checks-btn').click()
        const notice = checks.getByRole('button', { name: /시험 움직임의 몸 중심/ })
        const confirm = btn(`${MOTION_NAME} 확정`)
        const todoHasNotice = () => page.evaluate(async ({ target, problem }) => {
          const { aixelStages } = globalThis as unknown as { aixelStages: AixelStagesApi }
          return (await aixelStages.characterTodos(target)).rows.some((row) => row.problem.includes(problem))
        }, { target: assetTarget, problem: PLAN_PROBLEM })
        await openMotion()
        await openChecks()
        await expect(notice).toBeVisible()
        expect(await todoHasNotice()).toBe(true)
        if (check === '알림') {
          await expect(notice).toContainText('컷 2')
          await notice.click()
          await expect(page.locator('.wt-cut').nth(1)).toHaveAttribute('aria-pressed', 'true')
          await expect(page.locator('.ws-info')).toContainText('컷 2')
          await page.keyboard.press('Escape')
          await confirm.click()
          await expect.poll(() => motion.latestVersion()).toMatchObject({ version: 1, inputs: [source] })
          expect((await motion.latestVersion())?.document.frames).toHaveLength(6)
          return
        }

        await toStageScreen(page)
        await partsStage.click()
        await turnOff(/^몸 중심을 받칠 발/)
        await openMotion()
        await expect(confirm).toBeEnabled()
        await openChecks()
        await expect(checks).toBeVisible()
        await expect(notice).toHaveCount(0)
        expect(await todoHasNotice()).toBe(false)
        await page.keyboard.press('Escape')
        await confirm.click()
        await expect.poll(async () => motion.latestVersion()).toMatchObject({ checksOff: ['plan.weight'], inputs: [source] })

        await recordRigMotionChecks(motion, doc, source, [], [{ id: 'plan.weight', label: '몸 중심', level: 'notice' }])
        expect(await readRigMotionChecks(motion, doc, source, ['plan.weight'])).toEqual([])
        expect(await readRigMotionChecks(motion, doc, source, [])).toEqual([
          expect.objectContaining({ check: 'plan', recheck: true, notice: true })
        ])
        if (check === '설정') {
          await parts.commitVersion('human')
          await btn('라이브러리').click()
          await btn(CHARACTER_NAME).click()
          await toStageScreen(page)
          await partsStage.click()
          await openTaskMotion(page)
          await page.locator('.ws-crumb-menu').first().click()
          await page.getByRole('menu', { name: '동작' }).getByRole('menuitemcheckbox', { name: `${MOTION_NAME} · 옛 기준`, exact: true }).click()
          await expect(page.getByRole('toolbar', { name: '단계와 도구 값' })).toContainText('새 기준 2판')
          await expect(btn('옛 기준 그대로 쓰기')).toBeEnabled()
          // W166: 부위로 만든 옛 동작의 새 기준은 자세를 정해 새로 그린다.
          await expect(page.locator('.ws-state')).toHaveText('새 기준으로 다시 그리기 전')
          await expect(btn('자세 정하기')).toBeEnabled()
          expect((await motion.latestVersion())?.inputs).toEqual([source])
        }
      })

      if (!firstJointsAsset) return
      await test.step('관절 끝 이동과 뒤 단계가 사용한 판을 표시한다', async () => {
        for (const owner of [firstJointsAsset, asset]) {
          const joints = new StageStore<PixelDocument>(owner, '05-joints')
          const { document } = await joints.readDraft()
          const rig = document.layers.find((layer) => layer.kind === 'rig-part')!
          const [id, { end }] = Object.entries(rig.skeleton!.ik)[0]
          const changes = setJoints(document, rig.id, { ends: { [id]: { before: end, after: { x: end.x + 1, y: end.y } } } })
          await joints.saveEdit({ author: 'human', baseHash: documentHash(document), changes })
        }
        await btn(FIRST_JOINTS_NAME).click()
        await toStageScreen(page)
        await page.locator('button.strip-box[title="관절"]').click()
        await expect(page.locator('.versions .ver-static')).toContainText('옮긴 관절 1개')
        await expect(btn('나란히')).toHaveCount(0)
        await compareMore.click()
        await btn('나란히').click()
        await expect(page.locator('.joint-was')).toHaveCount(1)
        await expect(page.locator('.joint-moved')).toHaveCount(1)
        await btn('라이브러리').click()
        await btn(CHARACTER_NAME).click()
        await toStageScreen(page)
        await page.locator('button.strip-box[title="관절"]').click()
        await expect(page.locator('.pic-summary')).toContainText('옮긴 관절 1개')
        await compareMore.click()
        await btn('나란히').click()
        await expect(page.locator('.joint-was')).toHaveCount(1)
        await expect(page.locator('.joint-moved')).toHaveCount(1)

        await new StageStore<PixelDocument>(asset, '04-touch').commitVersion('human')
        await toStageScreen(page, '손질')
        const todos = page.getByRole('region', { name: '할 일' })
        await expect(todos).toContainText('모형 1판 · 기준 손질 1판 → 2판')
        await expect(todos).toContainText('모형·관절 자동 확정 · 부위 확인 후 확정')
        await expect(todos.getByRole('button', { name: '뒤 단계 이어서 만들기' })).toBeEnabled()
        await page.locator('button.strip-box[title="관절"]').click()
        const upstream = page.locator('.card').filter({ has: page.getByRole('heading', { name: '앞 판 바뀜' }) })
        await expect(upstream.getByRole('button', { name: /^손질 2판에서 다시 시작/ })).toBeEnabled()
        await expect(upstream).toContainText('관절만 다시 시작')
      })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

test('M13 몸 중심 알림을 끄면 확정한 동작 판에 기준과 검사 설정이 남는다', () => checkSettingsCase('설정'))

test('B16a 손질의 다른 동작 지적에서 둘째 컷 검사 픽셀로 간다', () => checkSettingsCase('동작 이동'))

test('M07 알림이 가리킨 둘째 컷을 확대해도 여섯 컷을 1판으로 확정할 수 있다', () => checkSettingsCase('알림'))

test('L06 그림 소품 가장자리는 배경 지우기에서만 검사를 끌 수 있다', () => checkSettingsCase('가장자리'))
test('P02a 픽셀 작업본과 앞 단계·확정 판의 다른 칸을 양쪽에 표시한다', () => checkSettingsCase('비교'))
test('R07 부위 검토를 끄면 지난 지적과 요청을 감추고 켜면 복원한다', () => checkSettingsCase('부위 검토'))
test('R03 옛 관절 끝 이동을 비교하고 뒤 단계가 사용한 판을 가리킨다', () => checkSettingsCase('관절 비교'))
