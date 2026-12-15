import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { EditChange } from '../../src/core/edits'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame, addTag } from '../../src/core/methods/pixel/frameChanges'
import { blankImage, decodePng, encodePng, paste, pixelAt } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'

// The cut timeline (M4-timeline, design 3-2): a real 8-cut walk (a copy of sprite-lab's lava_shaman) as one
// document with a 「걷기」 motion, confirmed as v1. Picks a cut, draws on it, puts it back, changes its time,
// duplicates, moves and deletes cuts, plays, and edits motions. AIXEL_E2E_SHOTS saves screenshots there.
const SOURCE = process.env.AIXEL_E2E_WALK ?? join(__dirname, '..', '..', '..', 'game-workbench', 'examples', 'sprite-lab', 'assets', 'characters', 'lava_shaman')
const DURATIONS = [130, 60, 90, 150, 80, 70, 110, 140]

test.skip(!existsSync(join(SOURCE, 'walk.png')), `needs ${SOURCE}/walk.png`)

async function build(temp: string): Promise<{ root: string; stage: StageStore<PixelDocument> }> {
  registerBuiltinMethods()
  const lib = await createLibrary(join(temp, 'lib'), '시험')
  const base = join(temp, '기준그림.png')
  await copyFile(join(SOURCE, '기준그림.png'), base)
  const sheet = decodePng(await readFile(join(SOURCE, 'walk.png')))
  const { assetId } = await importPicture(lib, base, { name: '용암 주술사' })
  const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
  const save = async (reason: string, make: (doc: PixelDocument) => EditChange[]): Promise<void> => {
    const doc = (await stage.readDraft()).document
    await stage.applyEdit({ author: 'tool:test', reason, baseHash: documentHash(doc), changes: make(doc) })
  }
  const colours = new Set<string>()
  for (let y = 0; y < sheet.height; y++) for (let x = 0; x < sheet.width; x++) {
    const c = pixelAt(sheet, x, y)
    if (c) colours.add(c)
  }
  await save('걷기 색', (doc) => [{ type: 'value', path: ['palette'], before: doc.palette, after: [...doc.palette, ...[...colours].filter((c) => !doc.palette.includes(c))] }])
  // Cut 1 becomes walk cut 1; cuts 2–8 are added after it.
  const layerId = (await stage.readDraft()).document.layers[0].id
  for (let i = 0; i < 8; i++) {
    const cut = blankImage(72, 64)
    paste(cut, sheet, -i * 72, 0)
    const image = await stage.asset.blobs.put(encodePng(cut), 'png')
    if (i === 0) {
      await save('걷기 1컷', (doc) => [
        { type: 'value', path: ['layers', 0, 'cels', 'f1'], before: doc.layers[0].kind === 'pixel' ? (doc.layers[0].cels.f1 as never) : null, after: { image, x: 0, y: 0, z: 0 } },
        { type: 'value', path: ['frames', 0, 'durationMs'], before: doc.frames[0].durationMs, after: DURATIONS[0] }
      ])
      continue
    }
    await save(`걷기 ${i + 1}컷`, (doc) => addFrame(doc, { durationMs: DURATIONS[i], cels: { [layerId]: { image, x: 0, y: 0 } } }).changes)
  }
  await save('걷기 동작', (doc) => addTag(doc, { name: '걷기', from: doc.frames[0].id, to: doc.frames[7].id }))
  await stage.commitVersion('human')
  return { root: lib.root, stage }
}

const ids = async (stage: StageStore<PixelDocument>): Promise<string[]> => (await stage.readDraft()).document.frames.map((f) => f.id)
/** Edits saved in the draft; the history list on screen shows only the latest rows. */
const edits = async (stage: StageStore<PixelDocument>): Promise<number> => (await stage.readDraft()).history.done.length

async function drawAt(page: Page, x: number, y: number): Promise<void> {
  const box = await page.locator('.ed-hit').boundingBox()
  if (!box) throw new Error('no canvas')
  const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
  await page.mouse.click(box.x + x * zoom + zoom / 2, box.y + y * zoom + zoom / 2)
}

test('timeline and layer controls have 36px targets without moving the cuts', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-tl-targets-'))
  try {
    const { root, stage } = await build(temp)
    const doc = (await stage.readDraft()).document
    await stage.applyEdit({ author: 'tool:test', reason: '다른 재생 구간', baseHash: documentHash(doc),
      changes: addTag(doc, { name: '짧게 걷기', from: doc.frames[0].id, to: doc.frames[2].id }) })
    await stage.commitVersion('human')
    await writeClassicSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1024, height: 768 })
      await page.getByRole('button', { name: '용암 주술사' }).click()
      await page.getByRole('button', { name: '직접 고치기' }).click()

      const eye = page.locator('.ed-eye').first()
      const bg = page.locator('.ed-tl-bg')
      const play = page.locator('.ed-tl-playbtn')
      const pick = page.getByRole('combobox', { name: '재생할 구간' })
      const timeline = page.locator('.ed-timeline')
      const cuts = page.locator('.ed-tl-cutbox')
      const target = cuts.nth(1).locator('.ed-tl-check-target')
      for (const control of [eye, bg, play, pick, target]) {
        await expect(control).toBeVisible()
        const box = await control.boundingBox()
        expect(box?.width).toBeGreaterThanOrEqual(36)
        expect(box?.height).toBeGreaterThanOrEqual(36)
      }
      const timelineBox = await timeline.boundingBox()
      const cutBoxes = await cuts.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()))
      expect(timelineBox?.height).toBe(180)
      expect(new Set(cutBoxes.map(({ y }) => y)).size).toBe(1)

      await eye.click()
      await expect(eye).toHaveAttribute('aria-pressed', 'false')
      await bg.click()
      await expect(bg).toHaveAttribute('aria-pressed', 'true')
      await pick.selectOption('짧게 걷기')
      await expect(page.getByText('한 바퀴 280ms')).toBeVisible()
      await play.click()
      await expect(play).toHaveAttribute('aria-pressed', 'true')
      await play.click()

      const check = page.getByRole('checkbox', { name: '컷 2 고르기' })
      await target.click({ position: { x: 2, y: 34 } })
      await expect(check).toBeChecked()
      await expect(page.locator('.ed-cut-chip')).toHaveText('컷 1 · 130ms')
      const thumb = cuts.nth(1).locator('.ed-tl-thumb')
      const thumbBox = await thumb.boundingBox()
      const picture = await thumb.locator('canvas').boundingBox()
      const checkBox = await target.boundingBox()
      if (!thumbBox || !picture || !checkBox) throw new Error('no cut picture or checkbox')
      await page.mouse.click(picture.x + picture.width / 2, picture.y + picture.height / 2)
      await expect(page.locator('.ed-cut-chip')).toHaveText('컷 2 · 60ms')
      await expect(check).toBeChecked()
      expect(thumbBox.x + thumbBox.width).toBeLessThanOrEqual(checkBox.x)
      expect(await timeline.boundingBox()).toEqual(timelineBox)
      expect(await cuts.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()))).toEqual(cutBoxes)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('timeline picks, draws, puts back, times, duplicates, moves, deletes, plays and names motions', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-tl-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  let app: ElectronApplication | undefined
  try {
    const { root, stage } = await build(temp)
    const start = await ids(stage)
    await writeClassicSettings(join(temp, 'user-data'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '용암 주술사' }).click()
    await page.getByRole('button', { name: '직접 고치기' }).click()
    const rows = page.locator('.ed-history-row')

    // The timeline shows 8 cuts with their times and the walk motion, once opened under the picture (U4-1).
    await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
    await expect(page.locator('.ed-tl-title')).toHaveText('걷기 · 8컷 · 1배')
    await expect(page.getByText('한 바퀴 830ms')).toBeVisible()
    await expect(page.locator('.ed-tl-cutbox')).toHaveCount(8)
    await expect(page.locator('.ed-tl-tag')).toHaveText('걷기 · 반복')
    await expect(page.getByRole('button', { name: '이 컷 되돌리기' })).toBeDisabled()
    await expect(page.getByText('이 컷의 칸과 시간이 확정한 1판과 같습니다', { exact: true })).toBeVisible()
    // The view (timeline and history) comes in one answer, so the history is read in full by now.
    const count = await rows.count()
    expect(count).toBeGreaterThanOrEqual(9)

    // Cut 4: shown on the canvas; one cell drawn goes into cut 4 only.
    await page.getByRole('button', { name: '컷 4', exact: true }).click()
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 150ms')
    await expect(page.locator('.ed-tl-cut-title')).toHaveText('편집 중인 컷 · 4')
    await page.locator('.ed-swatch').first().click()
    await drawAt(page, 1, 1)
    await expect(rows).toHaveCount(count + 1)
    await expect(rows.first()).toContainText('컷 4 · 손으로 고침')
    if (shots) await page.screenshot({ path: join(shots, '3-2-editor-motion.png') })

    // 이 컷 되돌리기 puts cut 4 back as v1 has it.
    await page.getByRole('button', { name: '이 컷 되돌리기' }).click()
    await expect(rows.first()).toContainText('컷 4를 확정한 1판대로 되돌림')
    await expect(page.getByRole('button', { name: '이 컷 되돌리기' })).toBeDisabled()

    // M15c: cut 4's time 150 → 200ms by dragging its right end (5ms a pixel, 10ms steps): one edit, one undo.
    const end = page.getByRole('slider', { name: '컷 4 시간 끌기' })
    const endBox = await end.boundingBox()
    if (!endBox) throw new Error('no cut end')
    const timelineBox = await page.locator('.ed-tl-cutbox').first().boundingBox()
    await page.mouse.move(endBox.x + endBox.width / 2, endBox.y + endBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(endBox.x + endBox.width / 2 + 10, endBox.y + endBox.height / 2, { steps: 5 })
    await expect(end).toHaveAttribute('aria-valuenow', '200')
    await page.mouse.up()
    await expect(rows.first()).toContainText('컷 4 시간을 150ms에서 200ms로 늘림')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 200ms')
    expect(await page.locator('.ed-tl-cutbox').first().boundingBox()).toEqual(timelineBox)
    if (shots) await page.screenshot({ path: join(shots, '3-1b-cut-time-drag.png') })
    const before = await rows.count()
    await page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' }).click()
    await expect(rows).toHaveCount(before - 1)
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 150ms')

    // Typing waits behind a click on the time: 150 → 200ms.
    const ms = page.getByRole('textbox', { name: '컷 4 시간(ms)' })
    const typeTime = page.getByRole('button', { name: '컷 4 시간 직접 적기' })
    await typeTime.click()
    await ms.fill('200')
    await ms.press('End')
    await ms.press('Space')
    await expect(ms).toHaveValue('200 ')
    await ms.press('Enter')
    await expect(rows.first()).toContainText('컷 4 시간을 150ms에서 200ms로 늘림')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 200ms')
    await expect(page.getByText('한 바퀴 880ms')).toBeVisible()
    await typeTime.click()
    await ms.fill('0')
    await ms.press('Enter')
    await expect(page.locator('.ed-msg-refused')).toContainText('1–60000ms')
    // Escape leaves the box without saving what was typed.
    const timed = await edits(stage)
    await typeTime.click()
    await ms.fill('300')
    await ms.press('Escape')
    await expect(ms).toHaveCount(0)
    await expect(typeTime).toHaveText('200')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 200ms')
    expect(await edits(stage)).toBe(timed)

    // M15c 리뷰 4: only the drag changes the time. A 137ms cut stays 137ms when the end moves up and down only or comes
    // back to where it started (nothing saved); a 7ms cut dragged or keyed shorter stays 7ms and says why.
    const setTime = async (value: string): Promise<void> => {
      await typeTime.click()
      await ms.fill(value)
      await ms.press('Enter')
      await expect(page.locator('.ed-cut-chip')).toHaveText(`컷 4 · ${value}ms`)
    }
    const grip = await end.boundingBox()
    if (!grip) throw new Error('no cut end')
    const [gx, gy] = [grip.x + grip.width / 2, grip.y + grip.height / 2]
    await setTime('137')
    const held = await edits(stage)
    await page.mouse.move(gx, gy)
    await page.mouse.down()
    await page.mouse.move(gx, gy + 20, { steps: 4 })
    await page.mouse.up()
    await page.mouse.move(gx, gy)
    await page.mouse.down()
    await page.mouse.move(gx + 30, gy, { steps: 4 })
    await page.mouse.move(gx, gy, { steps: 4 })
    await expect(end).toHaveAttribute('aria-valuenow', '137')
    await page.mouse.up()
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 137ms')
    expect(await edits(stage)).toBe(held)
    await setTime('7')
    const short = await edits(stage)
    await page.mouse.move(gx, gy)
    await page.mouse.down()
    await page.mouse.move(gx - 40, gy, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 7ms')
    await expect(page.locator('.ed-msg')).toContainText('끌어 바꾸는 컷 시간은 10–60000ms에서 멈춤')
    await end.focus()
    await page.keyboard.press('ArrowLeft')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 7ms')
    expect(await edits(stage)).toBe(short)
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 4 · 17ms')
    await setTime('200')

    // Duplicate: a 9th cut right after it, inside the walk; then move it to the front and delete it.
    const duplicate = page.getByRole('button', { name: '복제' })
    await duplicate.click()
    await expect(page.locator('.ed-tl-cutbox')).toHaveCount(9)
    await expect(duplicate).toBeFocused()
    const art = page.locator('.ed-art')
    await page.keyboard.down('Space')
    await expect(art).toHaveCSS('cursor', 'grab')
    await page.keyboard.up('Space')
    await expect(art).toHaveCSS('cursor', 'crosshair')
    await expect(page.locator('.ed-tl-cutbox')).toHaveCount(9)
    // M13a: a cut tick keeps focus after a click; Space then still pans and does not tick it again.
    const tick = page.getByRole('checkbox', { name: '컷 1 고르기' })
    await tick.click()
    await expect(tick).toBeFocused()
    await expect(tick).toBeChecked()
    const ticked = await edits(stage)
    await page.keyboard.down('Space')
    await expect(art).toHaveCSS('cursor', 'grab')
    const hitBox = await page.locator('.ed-hit').boundingBox()
    if (!hitBox) throw new Error('no canvas')
    await page.mouse.click(hitBox.x + 8, hitBox.y + 8)
    await page.keyboard.up('Space')
    await expect(art).toHaveCSS('cursor', 'crosshair')
    await expect(tick).toBeChecked()
    expect(await edits(stage)).toBe(ticked)
    await tick.click()
    await expect(tick).not.toBeChecked()
    await expect(page.locator('.ed-tl-cut-title')).toHaveText('편집 중인 컷 · 5')
    await expect(page.locator('.ed-tl-title')).toHaveText('걷기 · 9컷 · 1배')
    const copy = (await ids(stage))[4]
    expect(await ids(stage)).toEqual([...start.slice(0, 4), copy, ...start.slice(4)])
    await page.getByRole('button', { name: '← 앞으로' }).click()
    await expect(page.locator('.ed-tl-cut-title')).toHaveText('편집 중인 컷 · 4')
    expect(await ids(stage)).toEqual([...start.slice(0, 3), copy, ...start.slice(3)])
    await page.getByRole('button', { name: '삭제' }).click()
    await expect(page.locator('.ed-tl-cutbox')).toHaveCount(8)
    expect(await ids(stage)).toEqual(start)

    // 앞 컷 겹쳐 보기: off on the first cut, with its reason; on for cut 2.
    await page.getByRole('button', { name: '컷 1', exact: true }).click()
    await expect(page.getByRole('button', { name: /앞 컷 겹쳐 보기/ })).toBeDisabled()
    await expect(page.getByText('첫 컷 · 앞으로 못 옮김', { exact: true })).toBeVisible()
    await page.keyboard.press('.')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 2 · 60ms')

    // A stroke begun on cut 2 is saved on cut 2 even when . shows cut 3 before the pointer lifts.
    const box = await page.locator('.ed-hit').boundingBox()
    if (!box) throw new Error('no canvas')
    const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
    const drawn = await edits(stage)
    await page.mouse.move(box.x + zoom * 1.5, box.y + zoom * 1.5)
    await page.mouse.down()
    await page.keyboard.press('.')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 3 · 90ms')
    await page.mouse.up()
    await expect(rows.first()).toContainText('컷 2 · 손으로 고침')
    expect(await edits(stage)).toBe(drawn + 1)
    await page.keyboard.press(',')
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 2 · 60ms')
    await page.getByRole('button', { name: /앞 컷 겹쳐 보기/ }).click()
    await expect(page.getByRole('button', { name: /앞 컷 겹쳐 보기/ })).toContainText('켬')

    // Play goes through the walk in the small preview; the canvas stays on cut 2. (The bottom bar has its own 재생, M18b.)
    await page.locator('.ed-timeline').getByRole('button', { name: '재생' }).click()
    await expect(page.locator('.ed-timeline').getByRole('button', { name: '멈춤' })).toBeVisible()
    await expect(page.locator('.ed-tl-preview canvas')).not.toHaveAttribute('aria-label', '1배 미리보기 · 컷 2', { timeout: 2000 })
    await expect(page.locator('.ed-cut-chip')).toHaveText('컷 2 · 60ms')
    await page.locator('.ed-timeline').getByRole('button', { name: '멈춤' }).click()

    // Ticked cuts: the redo button stays off here, saying where it is done.
    await page.getByRole('checkbox', { name: '컷 3 고르기' }).check()
    await page.getByRole('checkbox', { name: '컷 4 고르기' }).check()
    await expect(page.getByRole('button', { name: '고른 컷만 다시 요청' })).toBeDisabled()
    await expect(page.getByText('고른 컷만 다시 요청은 동작, 자세, 프레임 단계에서만')).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, '3-2a-cuts-ticked.png') })
    await page.getByRole('checkbox', { name: '컷 3 고르기' }).uncheck()
    await page.getByRole('checkbox', { name: '컷 4 고르기' }).uncheck()

    // Motions: walk over cuts 2–8 played once, then 「서 있기」 on cut 1.
    await page.locator('.ed-tl-tag').click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('combobox', { name: '첫 컷' }).selectOption({ label: '컷 2' })
    await dialog.getByRole('button', { name: '한 번' }).click()
    if (shots) await page.screenshot({ path: join(shots, '3-2c-motion-edit.png') })
    await dialog.getByRole('button', { name: '저장' }).click()
    await expect(page.locator('.ed-tl-tag')).toHaveText('걷기 · 한 번')
    // Played once, the preview stops after the last cut (60+90+200+80+70+110+140 = 750ms).
    await page.locator('.ed-timeline').getByRole('button', { name: '재생' }).click()
    await expect(page.locator('.ed-timeline').getByRole('button', { name: '멈춤' })).toBeVisible()
    await expect(page.locator('.ed-timeline').getByRole('button', { name: '재생' })).toBeVisible({ timeout: 3000 })
    // The dialog starts at the chosen cut: wait until the click has chosen it before opening.
    await page.getByRole('button', { name: '컷 1', exact: true }).click()
    await expect(page.locator('.ed-cut-chip')).toHaveText(/^컷 1 · /)
    await page.getByRole('button', { name: '컷 구간 이름 붙이기' }).click()
    await expect(dialog.getByRole('combobox', { name: '첫 컷' }).locator('option:checked')).toHaveText('컷 1')
    await expect(dialog.getByRole('button', { name: '만들기' })).toBeDisabled()
    const name = dialog.getByRole('textbox', { name: '이름' })
    await name.fill('서')
    await name.press('Space')
    await name.pressSequentially('있기')
    await expect(name).toHaveValue('서 있기')
    await dialog.getByRole('button', { name: '만들기' }).click()
    await expect(page.locator('.ed-tl-tag')).toHaveText(['서 있기 · 반복', '걷기 · 한 번'])
    await expect(page.locator('.ed-tl-title')).toHaveText('서 있기 · 1컷 · 1배')
    const doc = (await stage.readDraft()).document
    expect(doc.tags.map((t) => [t.name, t.from, t.to, t.repeat])).toEqual([['걷기', start[1], start[7], 1], ['서 있기', start[0], start[0], 0]])
    if (shots) await page.screenshot({ path: join(shots, '3-2d-two-motions.png') })

    // A second motion over the same cuts: both names stay on the bar, and the play list picks either.
    await page.getByRole('button', { name: '컷 2', exact: true }).click()
    await expect(page.locator('.ed-cut-chip')).toHaveText(/^컷 2 · /)
    await page.getByRole('button', { name: '컷 구간 이름 붙이기' }).click()
    await expect(dialog.getByRole('combobox', { name: '첫 컷' }).locator('option:checked')).toHaveText('컷 2')
    await dialog.getByRole('textbox', { name: '이름' }).fill('뛰기')
    await dialog.getByRole('combobox', { name: '끝 컷' }).selectOption({ label: '컷 8' })
    await dialog.getByRole('button', { name: '만들기' }).click()
    await expect(page.locator('.ed-tl-tag')).toHaveText(['서 있기 · 반복', '걷기 2–8 · 한 번', '뛰기 2–8 · 반복'])
    const pickPlay = page.getByRole('combobox', { name: '재생할 구간' })
    await expect(pickPlay).toHaveValue('걷기')
    await pickPlay.selectOption('뛰기')
    await expect(pickPlay).toHaveValue('뛰기')
    if (shots) await page.screenshot({ path: join(shots, '3-2e-overlapping-motions.png') })

    // Arrows in the motion range list stay in the list; no cell moves.
    const kept = await edits(stage)
    await page.getByRole('button', { name: '걷기 2–8 · 한 번' }).click()
    await dialog.getByRole('combobox', { name: '첫 컷' }).focus()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowLeft')
    await dialog.getByRole('button', { name: '닫기' }).click()
    await expect(dialog).toHaveCount(0)
    expect(await edits(stage)).toBe(kept)

    // Undo goes back through motion, cut and time edits in turn.
    const undo = page.getByRole('button', { name: '되돌리기', exact: true })
    await undo.click()
    await expect(page.locator('.ed-tl-tag')).toHaveText(['서 있기 · 반복', '걷기 · 한 번'])
    await expect(undo).toBeFocused()
    await page.keyboard.press('Space')
    await expect(page.locator('.ed-tl-tag')).toHaveText(['서 있기 · 반복', '걷기 · 한 번'])
    await undo.click()
    await expect(page.locator('.ed-tl-tag')).toHaveText(['걷기 · 한 번'])
    await undo.click()
    await expect(page.locator('.ed-tl-tag')).toHaveText('걷기 · 반복')
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
