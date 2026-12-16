import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { documentHash, StageStore } from '../../src/core/stage'
import { openAsset } from '../../src/core/asset'
import { openLibrary } from '../../src/core/library'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { acceptMotion, completeMotionCli, prepareMotionCli, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { openMotion } from '../../src/core/stages/motions'
import { drawnCutsToSend, TEMPLATE_BUILD } from '../../src/shared/motions'
import type { JsonValue } from '../../src/core/json'
import { findRigLayer } from '../../src/core/methods/pixel/rigChanges'
import { celHash, drawnPath, DRAWN_LAYER_ID, poseHash } from '../../src/core/stages/drawnCuts'
import { EditorSession } from '../../src/main/editorService'
import type { RunWorker } from '../../src/shared/runs'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'
import { holdMotion } from './editorMotionFixture'
import { writeClassicSettings } from './taskFixture'

// W71 묶음 D (design _lead/w71/design.md 8절): the editor on a drawn motion. Turning a pose handle changes only the
// 자세 그림 and marks the cut 「자세가 바뀜」; 「이 자세로 다시 그리기」 opens the send box with that cut, and the stand-in
// Codex draws it (it copies the pose sheet as its picture). Taken on the motion screen, the cut is 「그림」 again.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

const drawPoseSheet = `#!/bin/sh
dir="$PWD"
read_dir=""
for arg in "$@"; do
  if [ "$read_dir" = "yes" ]; then dir="$arg"; read_dir=""; fi
  if [ "$arg" = "-C" ]; then read_dir="yes"; fi
done
if [ -f "$dir/reference-02-pose.png" ]; then
  mkdir -p "$dir/out"
  cp "$dir/reference-02-pose.png" "$dir/out/candidate-1.png" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi
echo '컷 그리기만 합니다' >&2
exit 1
`

async function openDrawnWalk(page: Page) {
  await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
  await page.getByRole('button', { name: '동작', exact: true }).first().click()
  const tabs = page.getByRole('navigation', { name: '동작 목록' })
  await tabs.getByRole('button', { name: /^걷기(?: |$)/ }).first().click()
}

async function drawnWalk(temp: string) {
  let lib = await createLibrary(join(temp, 'lib'), '편집기 다시 그리기 시험')
  const { assetId, fit } = await quarterBiped(lib, pythonPath!, { ne: false })
  lib = await openLibrary(lib.root)
  const target = { root: lib.root, assetId }
  const options = { resourceRoot: process.cwd(), pythonPath }
  const template = templateById('humanoid-walk')!
  const { id: motionId } = await addLibraryMotion(lib, 'walk', templateMotion(template, defaultValues(template), basisOf(fit)), true)
  const { stageId } = await createModelMotion(target, { name: '걷기', motionId }, options)
  // The pose pictures (the app's build), then every cut drawn by a stand-in run that hands back the pose sheet.
  const built = await prepareMotionRun({ target: { ...target, stageId }, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: null }, options)
  await acceptMotion(built, (await runHoldMotion(built, join(temp, 'build'), {})).document, 'build')
  const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
  const codex: RunWorker = { type: 'cli', choice: { tool: 'codex', model: null, account: null, effort: null } }
  const left = drawnCutsToSend((await openMotion({ ...target, stageId })).frames, 'left').cuts
  const draw = await prepareMotionRun({
    target: { ...target, stageId }, task: { kind: 'stage', drawCuts: { cuts: left } }, worker: codex, seenDraftHash: documentHash((await stage.readDraft()).document)
  }, options)
  const folder = join(temp, 'draw')
  await mkdir(folder, { recursive: true })
  await prepareMotionCli(draw, folder)
  await copyFile(join(folder, 'reference-02-pose.png'), join(folder, 'out', 'candidate-1.png'))
  await acceptMotion(draw, (await completeMotionCli(draw, folder, '', () => {}, undefined, 'draw'))!, 'draw')
  return { lib, assetId, stage, stageId }
}

test('W71 편집기: 자세 손잡이 → 「자세가 바뀜」 → 「이 자세로 다시 그리기」 보내기 창 → 받으면 칩이 「그림」', async () => {
  test.setTimeout(600_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w71d-'))
  try {
    const { lib, assetId, stage, stageId } = await drawnWalk(temp)
    // A visible layer above a transparent drawn cell, so the eyedropper has two different possible sources.
    const opened = await EditorSession.open(lib.root, assetId, stageId)
    const first = await opened.view()
    const coverId = await opened.act({ type: 'addLayer', kind: 'pixel', name: '덮는 레이어' })
    if (!coverId) throw new Error('no cover layer')
    await opened.act({ type: 'cells', layerId: coverId, frameId: first.frameId, cells: [{ x: 1, y: 0, before: null, after: first.palette[1] }] })
    expect(first.layers.find(({ id }) => id === DRAWN_LAYER_ID)?.cells[1]).toBeNull()
    expect((await opened.view()).layers.find(({ id }) => id === coverId)?.cells[1]).toBe(first.palette[1])
    // A confirmed 판 for 전후 비교, then cut 2 marked to be built again (as a moved 붙는 점 leaves it).
    const drawnDoc = (await stage.readDraft()).document
    await stage.commitVersion('human', [], documentHash(drawnDoc))
    const marked = structuredClone(drawnDoc)
    const rigLayer = marked.layers.find(({ kind }) => kind === 'rig-part')
    if (rigLayer?.kind !== 'rig-part') throw new Error('no rig layer')
    rigLayer.needsRebuild = [marked.frames[1].id]
    await stage.saveEdit({
      author: 'human', reason: '붙는 점 옮김', baseHash: documentHash(drawnDoc),
      changes: [{ type: 'value', path: ['layers'], before: drawnDoc.layers as unknown as JsonValue, after: marked.layers as unknown as JsonValue }]
    })
    const shapesOf = async (): Promise<string> => JSON.stringify(findRigLayer((await stage.readDraft()).document)?.shapes.map(({ image }) => image.hash))
    const shapes = await shapesOf()

    const userData = join(temp, 'user')
    const bin = join(temp, 'bin')
    await mkdir(userData)
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), drawPoseSheet)
    await chmod(join(bin, 'codex'), 0o755)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await openDrawnWalk(page)
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()

      // 4-1: the 「그린 컷」 is drawn on; the 자세 그림 stays hidden and its eye is refused.
      const cut = page.locator('.ed-tl-cutbox').first()
      const chip = cut.locator('.ed-tl-chip')
      await expect(chip).toHaveText(/^(그림|기준 그대로)$/, { timeout: 60_000 })
      const timeline = page.locator('.ed-timeline')
      await expect(timeline.getByText('캐릭터 동작의 컷 수와 순서는 동작 화면의 컷 계획을 따릅니다', { exact: true })).toBeVisible()
      for (const name of ['복제', '삭제', '← 앞으로', '뒤로 →', '빈 컷 추가']) {
        await expect(timeline.getByRole('button', { name, exact: true })).toHaveCount(0)
      }
      await expect(timeline.getByRole('button', { name: '이 컷 되돌리기' })).toBeVisible()
      const line = page.locator('.ed-tl-chipline')
      const firstWords = await chip.textContent()
      const layers = page.locator('.ed-layers')
      await expect(layers).toContainText('자세 그림')
      await expect(layers).toContainText('그린 컷')
      const overlay = page.locator('section').filter({ has: page.getByRole('heading', { name: '자세 그림 비교' }) })
      const wipe = overlay.getByRole('button', { name: '밀어 보기', exact: true })
      await expect(wipe).toBeVisible()
      const poseOn = overlay.getByRole('button', { name: '겹쳐 보기', exact: true })
      await expect(poseOn).toHaveAttribute('aria-pressed', 'false')
      const row = (name: string) => layers.locator('.ed-layer-row').filter({ hasText: name })
      await expect(row('그린 컷')).toContainText('고치는 중')
      const tools = page.getByRole('navigation', { name: '도구' })
      const compareState = overlay.getByRole('status')
      const snapshot = async () => ({ draft: await stage.readDraft(), drawn: await readFile(drawnPath(stage), 'utf8') })
      const beforeCompare = await snapshot()
      const poseEye = row('자세 그림').getByRole('button', { name: '자세 그림 보이기' })
      await poseEye.click()
      await expect(page.locator('.ed-msg-refused')).toContainText('자세 그림은 참고용 · 「겹쳐 보기」나 「밀어 보기」')
      await expect(compareState).toHaveText('비교 끔')
      const stateBox = await compareState.boundingBox()

      // 리뷰 4: 「부위 고르기」 from the tool bar chooses the 자세 그림 and shows it at once.
      await tools.getByRole('button', { name: '부위 고르기' }).click()
      await expect(poseOn).toHaveAttribute('aria-pressed', 'true')
      await expect(compareState).toHaveText('겹쳐 보기 중')
      expect(await compareState.boundingBox()).toEqual(stateBox)
      const partsHead = page.locator('.ed-side-head').filter({ has: page.getByRole('heading', { name: /^부위 \d+$/ }) })
      await expect(partsHead).toContainText('자식 부위는 부모 아래에 들여 씀')
      // 리뷰 6: 외곽선 그리기 from there opens at the first press, on the 그린 컷.
      await tools.getByRole('button', { name: '외곽선 그리기' }).click()
      const outline = page.getByRole('dialog', { name: '외곽선 그리기' })
      await expect(outline).toBeVisible()
      await outline.getByRole('button', { name: '취소', exact: true }).click()
      await expect(outline).toHaveCount(0)
      await expect(row('그린 컷')).toContainText('고치는 중')
      await expect(partsHead).toContainText('다른 레이어를 고치는 중')

      // 리뷰 2: with the pencil, choosing a part from the list keeps the 그린 컷 as the layer painted.
      await tools.getByRole('button', { name: '연필' }).click()
      await page.locator('.ed-rig-tree .ed-rig-row').first().click()
      await expect(row('그린 컷')).toContainText('고치는 중')

      // W74s: the two views share the same controls, and pressing the active button turns it off.
      const opacity = overlay.getByRole('slider', { name: '자세 그림', exact: true })
      await expect(opacity).toHaveValue('50')
      await opacity.fill('25')
      await expect(opacity).toHaveAttribute('aria-valuetext', '25%')
      await poseOn.click()
      await expect(opacity).toBeHidden()
      await wipe.click()
      await expect(wipe).toHaveAttribute('aria-pressed', 'true')
      await expect(compareState).toHaveText('밀어 보기 중')
      expect(await compareState.boundingBox()).toEqual(stateBox)
      const divider = page.getByRole('slider', { name: '자세 그림 비교 선' })
      await expect(divider).toHaveAttribute('aria-valuenow', '50')
      await wipe.click()
      await expect(divider).toHaveCount(0)
      await expect(wipe).toHaveAttribute('aria-pressed', 'false')
      await expect(compareState).toHaveText('비교 끔')
      await wipe.click()
      await page.locator('.ed-rig-tree .ed-rig-row').first().click()
      await expect(wipe).toHaveAttribute('aria-pressed', 'true')

      // Both pan gestures can start on the divider without moving the comparison line.
      const scroll = page.locator('.ed-scroll')
      const zoomLabel = page.locator('.ed-zoom span')
      const zoom = Number.parseInt(await zoomLabel.innerText(), 10)
      const changeZoom = (steps: number) => scroll.evaluate((element, steps) => {
        for (let step = 0; step < Math.abs(steps); step += 1) {
          element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, ctrlKey: true, deltaY: -Math.sign(steps) }))
        }
      }, steps)
      await changeZoom(48 - zoom)
      await expect(zoomLabel).toHaveText('48배')
      for (const button of ['left', 'middle'] as const) {
        await divider.scrollIntoViewIfNeeded()
        const scrollTop = await scroll.evaluate((element) => element.scrollTop)
        const grip = await divider.boundingBox()
        if (!grip) throw new Error('no comparison handle')
        const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2
        if (button === 'left') await page.keyboard.down('Space')
        await page.mouse.move(x, y)
        await page.mouse.down({ button })
        await page.mouse.move(x - 24, y - 32, { steps: 4 })
        await page.mouse.up({ button })
        if (button === 'left') await page.keyboard.up('Space')
        await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(scrollTop)
        await expect(divider).toHaveAttribute('aria-valuenow', '50')
      }
      await changeZoom(zoom - 48)
      await expect(zoomLabel).toHaveText(`${zoom}배`)
      await expect(poseEye).toHaveAttribute('aria-pressed', 'false')
      expect(await snapshot()).toEqual(beforeCompare)
      await page.getByRole('button', { name: '새 레이어', exact: true }).click()
      await expect(row('새 레이어')).toBeVisible()
      await expect(row('그린 컷')).toContainText('고치는 중')
      await row('덮는 레이어').getByRole('button', { name: '덮는 레이어', exact: true }).click()
      await expect(row('그린 컷')).toContainText('고치는 중')
      const drawing = page.locator('.ed-hit')
      const hit = await drawing.boundingBox()
      if (!hit) throw new Error('no canvas')
      const grip = await divider.boundingBox()
      if (!grip) throw new Error('no comparison handle')
      const draftBefore = await stage.readDraft()
      const cutOne = draftBefore.document.frames[0].id
      const celBefore = celHash(draftBefore.document, cutOne)
      const poseBefore = poseHash(draftBefore.document, cutOne)
      const edits = draftBefore.history.done.length
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
      await page.mouse.down()
      await page.mouse.move(hit.x + hit.width * 0.7, grip.y + grip.height / 2, { steps: 4 })
      await page.mouse.up()
      await expect(divider).toHaveAttribute('aria-valuenow', '70')

      // Painting and picking on the pose side still use the drawn cut.
      const paintPoint = { x: 0.5 * zoom, y: 0.5 * zoom }
      const color = await page.locator('.ed-swatch[aria-pressed="true"]').getAttribute('aria-label')
      if (!color) throw new Error('no paint colour')
      await drawing.click({ position: paintPoint, timeout: 5000 })
      await expect.poll(async () => (await stage.readDraft()).history.done.length, { timeout: 30_000 }).toBe(edits + 1)
      const painted = (await stage.readDraft()).document
      expect(celHash(painted, cutOne)).not.toBe(celBefore)
      expect(poseHash(painted, cutOne)).toBe(poseBefore)
      expect(painted.layers.filter(({ id }) => id !== DRAWN_LAYER_ID)).toEqual(draftBefore.document.layers.filter(({ id }) => id !== DRAWN_LAYER_ID))
      expect(await shapesOf()).toBe(shapes)
      await expect(chip).toContainText('손질함')
      await page.locator('.ed-swatch[aria-pressed="false"]').first().click()
      await tools.getByRole('button', { name: /^스포이트/ }).click()
      await drawing.click({ position: paintPoint })
      await expect(page.locator('.ed-swatch[aria-pressed="true"]')).toHaveAttribute('aria-label', color)
      await drawing.click({ position: { x: paintPoint.x + zoom, y: paintPoint.y } })
      await expect(page.getByText('투명 픽셀 · 집을 색 없음', { exact: true })).toBeVisible()
      await expect(page.locator('.ed-swatch[aria-pressed="true"]')).toHaveAttribute('aria-label', color)

      // Switching cuts updates the pose at the same origin. Playback keeps the controls and drawing in place.
      const poseCanvas = page.locator('.ed-before canvas')
      const poseImage = () => poseCanvas.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
      const firstPose = await poseImage()
      const buttonBox = await wipe.boundingBox()
      await page.getByRole('button', { name: '다음 컷 보기' }).click()
      await expect(page.locator('.ed-cut-chip')).toContainText('컷 2')
      await expect.poll(poseImage).not.toBe(firstPose)
      expect(await wipe.boundingBox()).toEqual(buttonBox)
      expect(await drawing.boundingBox()).toEqual(hit)
      await expect(divider).toHaveAttribute('aria-valuenow', '70')
      await page.getByRole('button', { name: '재생', exact: true }).click()
      await expect(page.locator('.ed-cut-chip')).toContainText('재생 중')
      expect(await wipe.boundingBox()).toEqual(buttonBox)
      expect(await drawing.boundingBox()).toEqual(hit)
      await page.getByRole('button', { name: '멈춤', exact: true }).click()
      await expect(divider).toHaveAttribute('aria-valuenow', '70')
      await page.getByRole('button', { name: '이전 컷 보기' }).click()
      await expect(page.locator('.ed-cut-chip')).toContainText('컷 1')
      await poseOn.click()
      await expect(opacity).toHaveValue('25')

      // 리뷰 1: 전후 비교 counts the 그린 컷 alone, with the 자세 그림 shown around it left out.
      await page.getByRole('button', { name: /^전후 비교/ }).click()
      await expect(page.locator('.ed-tag').filter({ hasText: '지금 작업본' })).toHaveText('지금 작업본 · 1픽셀 다름')
      await expect(overlay).toContainText('확정한 판과 비교 중')
      await expect(compareState).toHaveText('비교 끔')
      await wipe.click()
      await expect(page.locator('.ed-tag').filter({ hasText: '지금 작업본' })).toHaveCount(0)
      await expect(divider).toBeVisible()

      // Turning the head on cut 1 builds the 자세 그림 again and marks the cut; the AI is not asked.
      const draftBeforeTurn = await stage.readDraft()
      const before = draftBeforeTurn.history.done.length
      const posePanel = page.locator('section').filter({ has: page.getByRole('heading', { name: '이 컷의 자세' }) })
      const head = posePanel.locator('dt[data-bone="head"] + dd button')
      const next = posePanel.locator('.ed-pose-next')
      const redraw = next.getByRole('button', { name: '이 자세로 다시 그리기' })
      const poseChange = page.locator('canvas.ed-pose-change')
      await head.click()
      await expect(poseChange).toHaveCount(0)
      await expect(redraw).toHaveCount(0)
      const headTop = () => head.evaluate((button) => button.getBoundingClientRect().top - button.closest('section')!.getBoundingClientRect().top)
      const headBefore = await headTop()
      await expect(poseOn).toHaveAttribute('aria-pressed', 'true')
      const turn = page.locator('.ed-rig-handle-turn:enabled')
      await expect(turn).toBeVisible()
      await wipe.click()
      await divider.scrollIntoViewIfNeeded()
      const overlap = await divider.boundingBox()
      if (!overlap) throw new Error('no comparison handle')
      const overlapPoint = { x: overlap.x + overlap.width / 2, y: overlap.y + overlap.height / 2 }
      const turnStyle = await turn.evaluate((button, point) => {
        const handles = button.parentElement?.getBoundingClientRect()
        if (!handles) throw new Error('no rig handles')
        const original = button.style.cssText
        button.style.left = `${point.x - handles.left}px`
        button.style.top = `${point.y - handles.top}px`
        return original
      }, overlapPoint)
      const beforeOverlap = await snapshot()
      await page.mouse.move(overlapPoint.x, overlapPoint.y)
      await page.mouse.down()
      await page.mouse.move(overlapPoint.x - 35, overlapPoint.y + 20, { steps: 4 })
      await page.mouse.up()
      await expect(divider).not.toHaveAttribute('aria-valuenow', '70')
      expect(await snapshot()).toEqual(beforeOverlap)
      await turn.evaluate((button, style) => { button.style.cssText = style }, turnStyle)
      await poseOn.click()
      await page.getByRole('button', { name: '흑백', exact: true }).click()
      await turn.scrollIntoViewIfNeeded()
      const handle = await turn.boundingBox()
      const handles = await page.locator('.ed-rig-handles:not(.ed-rig-reference *)').boundingBox()
      if (!handle || !handles) throw new Error('no rotation handle')
      const pivot = await page.locator('.ed-rig-turn-line').evaluate((element) => ({ x: parseFloat(element.style.left), y: parseFloat(element.style.top) }))
      const px = handles.x + pivot.x, py = handles.y + pivot.y
      const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.keyboard.down('Shift')
      const radians = Math.PI / 6
      await page.mouse.move(px + (x - px) * Math.cos(radians) - (y - py) * Math.sin(radians), py + (x - px) * Math.sin(radians) + (y - py) * Math.cos(radians), { steps: 6 })
      const ghost = page.locator('.ed-rig-turn-clip .ed-rig-turn-ghost')
      await expect(ghost).toBeVisible()
      await expect(ghost).toHaveCSS('filter', 'grayscale(1)')
      await expect(ghost).toHaveCSS('opacity', '0.25')
      expect(await ghost.evaluate((canvas: HTMLCanvasElement) => {
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
        return canvas.style.transform !== 'rotate(0deg)' && pixels.some((value, i) => i % 4 === 3 && value > 0)
      })).toBe(true)
      await page.mouse.up()
      await page.keyboard.up('Shift')
      await page.getByRole('button', { name: '그대로', exact: true }).click()
      await expect.poll(async () => (await stage.readDraft()).history.done.length, { timeout: 60_000 }).toBe(before + 1)
      await expect(poseChange).toBeVisible()
      expect(await poseChange.evaluate((canvas: HTMLCanvasElement) => {
        const drawn = canvas.parentElement!.querySelector('div.ed-layer')!
        const opacity = Number(getComputedStyle(canvas).opacity)
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
        return !!(drawn.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING) && opacity > 0 && opacity < 1
          && pixels.some((value, i) => i % 4 === 3 && value > 0)
      })).toBe(true)
      await expect(next.getByRole('status')).toHaveText('자세가 바뀜')
      await expect(redraw).toBeEnabled()
      expect((await redraw.boundingBox())?.height).toBe(36)
      expect(await headTop()).toBe(headBefore)
      expect(celHash((await stage.readDraft()).document, cutOne)).toBe(celHash(draftBeforeTurn.document, cutOne))
      await expect(chip).toContainText('자세가 바뀜')
      await expect(line).toContainText('자세가 바뀜')
      expect(firstWords).not.toContain('자세가 바뀜')
      const undo = page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' })
      await undo.click()
      await expect(poseChange).toHaveCount(0)
      await expect(redraw).toHaveCount(0)
      await expect(chip).not.toContainText('자세가 바뀜')
      await page.locator('.ed-history-btns').getByRole('button', { name: '다시 하기' }).click()
      await expect(poseChange).toBeVisible()
      await expect(redraw).toBeEnabled()
      await poseOn.click()
      await expect(compareState).toHaveText('비교 끔')
      await expect(poseChange).toBeVisible()

      // W76 리뷰: 바뀐 자세도 보기 필터와 겹쳐 보기의 투명도를 따른다.
      const artCanvas = page.locator('.ed-art > div.ed-layer > canvas')
      for (const look of ['실루엣', '흑백', '그대로']) {
        await page.getByRole('button', { name: look, exact: true }).click()
        const renderedFilter = await artCanvas.evaluate((canvas) => getComputedStyle(canvas).filter)
        expect.soft(await poseChange.evaluate((canvas) => getComputedStyle(canvas).filter), look).toBe(renderedFilter)
      }
      await poseOn.click()
      for (const percent of [0, 37, 100]) {
        await opacity.fill(String(percent))
        await expect(opacity).toHaveAttribute('aria-valuetext', `${percent}%`)
        expect.soft(await poseChange.evaluate((canvas) => Number(getComputedStyle(canvas).opacity)), `자세 그림 ${percent}%`).toBe(percent / 100)
        if (percent === 0) {
          await poseOn.click()
          await expect.soft(poseChange).toHaveCSS('opacity', '0', { timeout: 1000 })
          await poseOn.click()
        }
      }
      await opacity.fill('25')

      await tools.getByRole('button', { name: '외곽선 그리기' }).click()
      await expect(outline).toBeVisible()
      await expect(poseChange).toBeVisible()
      await outline.getByRole('button', { name: '결과 그대로' }).click()
      await expect.soft(poseChange, '외곽선 그리기 결과 그대로').toBeHidden({ timeout: 1000 })
      await outline.getByRole('button', { name: '바뀔 픽셀만 밝게' }).click()
      await expect(poseChange).toBeVisible()
      await outline.getByRole('button', { name: '취소', exact: true }).click()
      await expect(poseOn).toHaveAttribute('aria-pressed', 'true')

      await tools.getByRole('button', { name: '사각형 선택', exact: true }).click()
      const canvasBox = await page.locator('.ed-hit').boundingBox()
      if (!canvasBox) throw new Error('캔버스가 보이지 않습니다')
      await page.mouse.move(canvasBox.x + canvasBox.width / 4, canvasBox.y + canvasBox.height / 4)
      await page.mouse.down()
      await page.mouse.move(canvasBox.x + canvasBox.width * 3 / 4, canvasBox.y + canvasBox.height * 3 / 4, { steps: 5 })
      await page.mouse.up()
      await page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^섞기/ }).click()
      const dither = page.getByRole('dialog', { name: '두 색 섞기' })
      await expect(dither).toBeVisible()
      await expect(poseChange).toBeVisible()
      await dither.getByRole('button', { name: '결과 그대로' }).click()
      await expect.soft(poseChange, '두 색 섞기 결과 그대로').toBeHidden({ timeout: 1000 })
      await dither.getByRole('button', { name: '취소', exact: true }).click()
      await expect(poseChange).toBeVisible()
      await poseOn.click()

      // 리뷰 5: 「남은 컷 모두 다시 그리기」 builds cut 2's pose picture first; the box opens only once that is saved.
      // Cut 1, painted by hand, is left out and named.
      const box = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
      await posePanel.getByRole('button', { name: '남은 컷 모두 다시 그리기 · 1컷' }).click()
      await expect(box).toBeVisible({ timeout: 60_000 })
      const rebuilt = await stage.readDraft()
      expect(await stage.readEdit(rebuilt.history.done.at(-1)!).then(({ reason }) => reason)).toBe('컷 2 자세를 다시 지음')
      expect(findRigLayer(rebuilt.document)?.needsRebuild ?? []).toEqual([])
      await expect(box).toContainText('범위: 다시 그릴 컷 2')
      await expect(box).toContainText('손질한 컷 1번 뺌')
      await page.getByRole('button', { name: 'AI에게 다시 요청' }).click()
      await expect(box).toHaveCount(0)

      // 「이 자세로 다시 그리기」 opens the send box with this cut; only 「다시 요청」 sends it. The hand-painted cut goes
      // only with 「손질한 컷도 다시 그리기」 ticked.
      await redraw.click()
      await expect(box).toContainText('고른 컷을 AI가 자세 그림을 보고 다시 그립니다')
      const send = box.getByRole('button', { name: '다시 요청' })
      await expect(box.getByRole('status')).toHaveText('손질한 컷만 · 「손질한 컷도 다시 그리기」 켜기', { timeout: 30_000 })
      await expect(send).toBeDisabled()
      await box.getByLabel('손질한 컷도 다시 그리기').check()
      await expect(box).toContainText('범위: 다시 그릴 컷 1')
      await box.getByLabel('고칠 까닭 (AI에게 함께 보냄)').fill('머리를 숙인 자세로 다시 그려 주세요.')
      await expect(send).toBeEnabled({ timeout: 30_000 })
      await send.click()
      await expect(page.locator('.ed-msg')).toContainText('컷 1 다시 그리기 보냄', { timeout: 30_000 })

      // The result is taken on the motion screen; back in the editor the cut is 「그림」 with no marks.
      await page.getByRole('button', { name: '동작으로 돌아가기', exact: true }).click()
      const result = page.locator('section.motion-card').filter({ has: page.getByRole('heading', { name: '동작 결과', exact: true }) })
      const accept = result.getByRole('button', { name: '받기', exact: true })
      await expect(accept).toBeEnabled({ timeout: 180_000 })
      await accept.click()
      await expect(result).toHaveCount(0)
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
      await expect(page.locator('.ed-tl-cutbox').first().locator('.ed-tl-chip')).toHaveText('그림', { timeout: 60_000 })
      await expect(poseChange).toHaveCount(0)
      const view = await openMotion({ root: lib.root, assetId, stageId })
      expect(view.frames[0].drawn).toMatchObject({ state: 'drawn', handEdited: false, poseChanged: false })
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'w71d-editor.png') })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W74 E01a · 전후·자세 비교를 번갈아 열어 같은 칸을 보고 조작 위치를 유지한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-compare-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { lib, assetId, stage, stageId } = await drawnWalk(temp)
    await stage.commitVersion('human')
    const editor = await EditorSession.open(lib.root, assetId, stageId)
    const view = await editor.view()
    const poseCells = view.layers.find(({ id }) => id === view.drawn?.poseLayerId)!.cells
    const drawnCells = view.layers.find(({ id }) => id === DRAWN_LAYER_ID)!.cells
    const index = poseCells.findIndex((cell, i) => cell !== null && cell === drawnCells[i])
    expect(index).toBeGreaterThanOrEqual(0)
    const x = index % view.width
    const y = Math.floor(index / view.width)
    await editor.act({ type: 'cells', layerId: DRAWN_LAYER_ID, frameId: view.frameId,
      cells: [{ x, y, before: drawnCells[index], after: null }] })
    const editedHash = documentHash((await stage.readDraft()).document)

    const userData = join(temp, 'user')
    await writeClassicSettings(userData)
    app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await openDrawnWalk(page)
    const open = page.getByRole('button', { name: '편집기에서 손질', exact: true })
    await open.click()
    const before = page.getByRole('button', { name: '전후 비교' })
    const pose = page.locator('.ed-pose-compare')
    const wipe = pose.getByRole('button', { name: '밀어 보기', exact: true })
    const overlay = pose.getByRole('button', { name: '겹쳐 보기', exact: true })
    const line = page.getByRole('slider', { name: '자세 그림 비교 선' })
    const alpha = page.getByRole('slider', { name: '자세 그림', exact: true })
    const art = page.locator('.ed-art')
    const scroll = page.locator('.ed-scroll')
    const zoom = page.locator('.ed-zoom span')
    const originalZoom = Number.parseInt(await zoom.innerText(), 10)
    for (const control of [before, pose.locator('.seg')]) {
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(36)
    }
    const positions = async () => Promise.all([before, wipe, overlay].map(async (button) => {
      const box = (await button.boundingBox())!
      return [box.x, box.y]
    }))
    const home = await positions()
    const sample = (selector: string) => page.locator(selector).evaluate((element, point) => {
      const canvas = element as HTMLCanvasElement
      const art = canvas.closest('.ed-art')!.getBoundingClientRect()
      const clip = canvas.getBoundingClientRect()
      const x = Math.floor((art.left + (point.x + 0.5) * art.width / point.width) * devicePixelRatio)
      const y = Math.floor((art.top + (point.y + 0.5) * art.height / point.height) * devicePixelRatio)
      return [...canvas.getContext('2d')!.getImageData(x - Math.round(clip.left * devicePixelRatio),
        y - Math.round(clip.top * devicePixelRatio), 1, 1).data]
    }, { x, y, width: view.width, height: view.height })
    const confirmed = '.ed-before canvas'
    const current = '.ed-art > .ed-layer canvas'

    await before.click()
    await expect(before).toHaveAttribute('aria-pressed', 'true')
    await expect(wipe).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.ed-tag').last()).toContainText('1픽셀 다름')
    const oldPixel = await sample(confirmed)
    expect(oldPixel[3]).toBe(255)
    await expect.poll(() => sample(current)).toEqual([0, 0, 0, 0])

    await wipe.click()
    await expect(before).toHaveAttribute('aria-pressed', 'false')
    await expect(line).toHaveAttribute('aria-valuenow', '50')
    expect(await positions()).toEqual(home)
    await expect.poll(() => sample(confirmed)).toEqual(oldPixel)
    const grip = (await line.boundingBox())!
    const canvas = (await art.boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(canvas.x + canvas.width * 0.7, grip.y + grip.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect(line).toHaveAttribute('aria-valuenow', '70')

    await scroll.evaluate((element, steps) => {
      for (let step = 0; step < steps; step += 1) {
        element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, ctrlKey: true, deltaY: -1 }))
      }
    }, 48 - originalZoom)
    await expect(zoom).toHaveText('48배')
    await line.scrollIntoViewIfNeeded()
    const zoomedGrip = (await line.boundingBox())!
    const top = await scroll.evaluate((element) => element.scrollTop)
    await page.keyboard.down('Space')
    await page.mouse.move(zoomedGrip.x + zoomedGrip.width / 2, zoomedGrip.y + zoomedGrip.height / 2)
    await page.mouse.down()
    await page.mouse.move(zoomedGrip.x + zoomedGrip.width / 2, zoomedGrip.y + zoomedGrip.height / 2 - 40, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Space')
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(top)
    await expect(line).toHaveAttribute('aria-valuenow', '70')
    await scroll.evaluate((element, point) => {
      const art = element.querySelector('.ed-art')!.getBoundingClientRect()
      const pane = element.getBoundingClientRect()
      const x = art.left + (point.x + 0.5) * art.width / point.width
      const y = art.top + (point.y + 0.5) * art.height / point.height
      if (x < pane.left || x >= pane.right || y < pane.top || y >= pane.bottom) {
        element.scrollBy(x - pane.left - pane.width / 2, y - pane.top - pane.height / 2)
      }
    }, { x, y, width: view.width, height: view.height })
    await expect.poll(() => sample(confirmed)).toEqual(oldPixel)

    await overlay.click()
    await expect(line).toHaveCount(0)
    expect(await positions()).toEqual(home)
    await alpha.fill('0')
    await expect.poll(() => sample(current)).toEqual([0, 0, 0, 0])
    await alpha.fill('100')
    await expect.poll(() => sample(current)).toEqual(oldPixel)
    await before.click()
    await expect(overlay).toHaveAttribute('aria-pressed', 'false')
    await expect(alpha).toBeHidden()
    expect(await positions()).toEqual(home)
    expect(documentHash((await stage.readDraft()).document)).toBe(editedHash)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('W74 E01b · 고른 컷과 비교선을 유지하고 동작 복귀 때 최신 그림을 본다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-compare-return-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { lib, stage } = await drawnWalk(temp)
    const hold = await holdMotion(temp, lib, pythonPath!)
    const userData = join(temp, 'user')
    await writeClassicSettings(userData)
    app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
    const edit = button('편집기에서 손질')
    const current = page.locator('.ed-tl-cut-title')
    const poseLine = page.getByRole('slider', { name: '자세 그림 비교 선' })
    const picture = page.getByRole('region', { name: '동작 미리보기' })
    const returnToMotion = button('동작으로 돌아가기')

    await openDrawnWalk(page)
    await edit.click()
    await page.locator('.ed-pose-compare').getByRole('button', { name: '밀어 보기', exact: true }).click()
    await expect(poseLine).toBeVisible()
    await poseLine.press('ArrowRight')
    await expect(poseLine).toHaveAttribute('aria-valuenow', '52')
    await page.locator('.ed-tl-cutbox').nth(1).getByRole('button', { name: /^컷 2 ·/ }).click()
    await expect(current).toHaveText('편집 중인 컷 · 2')
    await expect(poseLine).toHaveAttribute('aria-valuenow', '52')
    expect((await stage.readDraft()).document.frames).toHaveLength(await page.locator('.ed-tl-cutbox').count())
    await returnToMotion.click()
    await expect(page.getByRole('heading', { level: 1, name: /^걷기/ })).toBeVisible()

    await button('라이브러리').first().click()
    await button('인형').click()
    await button(/^(동작$|동작 만들기 · 선택|동작 화면 열기$)/).first().click()
    await button('흔들기').click()
    await button('컷 2 보기').click()
    await picture.getByRole('button', { name: '밀어 보기', exact: true }).click()
    await button('전후 비교 선').press('ArrowRight')
    const oldPreview = (await openMotion(hold)).frames[1].preview
    await edit.click()
    await expect(current).toHaveText('편집 중인 컷 · 2')
    await expect(page.getByRole('heading', { name: '자세 그림 비교' })).toHaveCount(0)
    await expect(poseLine).toHaveCount(0)
    await expect(page.locator('.ed-before')).toHaveCount(0)
    await button('#c0602e').click()
    const box = (await page.locator('.ed-hit').boundingBox())!
    await page.mouse.click(box.x + box.width * 1.5 / 16, box.y + box.height * 1.5 / 16)
    const savedPreview = async () => (await openMotion(hold)).frames[1].preview
    await expect.poll(savedPreview).not.toBe(oldPreview)
    const latest = (await savedPreview())!
    expect((await returnToMotion.boundingBox())!.height).toBeGreaterThanOrEqual(36)
    await returnToMotion.click()
    await expect(page.getByRole('heading', { level: 1, name: /^흔들기/ })).toBeVisible()
    await expect(button('컷 2 보기')).toHaveAttribute('aria-pressed', 'true')
    await expect(button('컷 2 보기').locator('img')).toHaveAttribute('src', latest)
    await expect(picture.locator('.pic-line')).toHaveAttribute('style', /left: 52%/)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
