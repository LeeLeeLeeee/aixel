import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { openLibraryDoc, readLibraryVersion, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import type { SheetJson } from '../../src/shared/mannequinLibrary'
import { flipPose, previewFit, type MotionDoc, type PoseSetDoc } from '../../src/shared/mannequinMotion'
import { Vector3 } from 'three'
import { posedBounds, posedModel } from '../../src/shared/mannequinModel'
import { cameraFrame } from '../../src/renderer/mannequin/mannequinView'


const MOUSE = join(__dirname, '..', '..', 'python', 'tests', 'fixtures', 'mouse_2', 'base.png')

function figure(): Buffer {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, x === 26 ? '#14121a' : '#c0602e')
  return encodePng(image)
}

/** A character with a confirmed 04 and a confirmed 모형 (its body values changed first when given). */
async function withModel(lib: Library, name: string, partRig: 'biped' | 'quadruped', png: Buffer, body: Record<string, number> = {}): Promise<string> {
  const { asset } = await createCharacter(lib.root, { name, request: name, gameId: null, partRig, mannequin: true })
  const image = decodePng(png)
  const colors = new Set<string>()
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => image.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  }
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(image.width, image.height, [...colors], await asset.blobs.put(png, 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  await openStage(target)
  const store = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  let doc = (await store.readDraft()).document
  const fit = mannequinLayer(doc)!.layer.mannequin
  const edits = Object.entries(body).map(([id, after]) => ({ path: ['body', id] as ['body', string], before: fit.body[id] ?? null, after }))
  if (edits.length) {
    await store.applyEdit({ author: 'human', reason: '체형', baseHash: documentHash(doc), changes: mannequinChanges(doc, edits) })
    doc = (await store.readDraft()).document
  }
  await confirmStage(target, documentHash(doc))
  return asset.meta.assetId
}

/** Confirms the next 모형 판 of a character with other body values (the editor still shows the one it listed). */
async function nextModel(lib: Library, assetId: string, body: Record<string, number>): Promise<void> {
  const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
  const doc = (await store.readDraft()).document
  const fit = mannequinLayer(doc)!.layer.mannequin
  const edits = Object.entries(body).map(([id, after]) => ({ path: ['body', id] as ['body', string], before: fit.body[id] ?? null, after }))
  await store.applyEdit({ author: 'human', reason: '체형', baseHash: documentHash(doc), changes: mannequinChanges(doc, edits) })
  await confirmStage({ root: lib.root, assetId, stageId: MANNEQUIN_STAGE }, documentHash((await store.readDraft()).document))
}

/** A model point on the 3D view at the editors' first orbit (the 모형 editor test's own projection). */
async function screenOf(page: Page, p: Vector3, initial: ReturnType<typeof posedModel>): Promise<{ x: number; y: number }> {
  const box = await page.locator('.sc-live').boundingBox()
  if (!box) throw new Error('3D 보기가 없습니다')
  const { r, u, target, half } = cameraFrame({ azimuth: 315, elevation: 15, zoom: 1 }, box.width / box.height, posedBounds(initial))
  const q = p.clone().sub(target)
  return { x: box.x + box.width / 2 + (q.dot(r) / (half * box.width / box.height)) * box.width / 2, y: box.y + box.height / 2 - (q.dot(u) / half) * box.height / 2 }
}

async function draftOf<T>(lib: Library, kind: 'poses' | 'motion', id: string): Promise<T> {
  return (await openLibraryDoc(lib, kind, id)).document as T
}

test('M10b 자세 모음과 동작: 저장, 불러오기, 뒤집기, 위치, 재생, PNG 시트, 다시 열기', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m10b-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'M10b 시험')
    await withModel(lib, '머리 큰 사람', 'biped', figure(), { head: 0.2 })
    const smallId = await withModel(lib, '머리 작은 사람', 'biped', figure(), { head: 0.125 })
    await withModel(lib, '생쥐', 'quadruped', await readFile(MOUSE))
    const out = shots ?? join(temp, 'out')

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const pickFolder = async (folder: string): Promise<void> => {
        await app.evaluate(({ dialog }, path) => {
          dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as unknown as typeof dialog.showOpenDialog
        }, folder)
      }

      const motions = page.getByRole('tab', { name: '자세·동작', exact: true })
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      const card = page.locator('.mannequin-card')
      await expect(button('복사해 새 몸 틀 만들기')).toBeEnabled()
      await expect(button('그림으로 새 몸 틀')).toBeVisible()
      await expect(card.getByLabel('기본 동작')).toHaveCount(0)
      await expect(card.getByText('자세 모음', { exact: true })).toHaveCount(0)
      await motions.click()
      await expect(card.getByRole('heading')).toHaveText('자세·동작')
      await expect(card).toContainText('캐릭터 동작을 고를 때 쓰는 재료 · 동작 › 동작 고르기')
      await expect(card.locator('.mannequin-plan-row')).toHaveCount(0)
      await expect(button('복사해 새 몸 틀 만들기')).toHaveCount(0)
      await expect(button('그림으로 새 몸 틀')).toHaveCount(0)
      await expect(card).toContainText('사람형 기본 자세')
      await expect(card).toContainText('네발짐승 기본 자세')
      await shot(page, '01-library-card')

      // 자세 모음: 겨누기를 다른 이름으로 저장하고 뒤집는다.
      await card.getByRole('button', { name: '사람형 기본 자세', exact: true }).click()
      await expect(page.locator('.ed-title')).toHaveText('자세 모음 · 편집기')
      const first = (await draftOf<PoseSetDoc>(lib, 'poses', 'humanoid-poses')).poses[0].pose
      const base = previewFit({ template: 'humanoid', templateVersion: 1 }, { azimuth: 270, elevation: 0 })
      const initial = posedModel(base, first)
      await button('더 보기').click()
      await page.getByRole('group', { name: '자세 고르기' }).getByRole('button', { name: '겨누기', exact: true }).click()
      await shot(page, '02-poses-aim')
      const nameField = page.getByLabel('자세 이름')
      await nameField.fill('겨누기')
      await button('자세로 저장').click()
      await expect(page.locator('.pm-why').last()).toContainText('「겨누기」 · 같은 이름 있음 · 자세 1개 덮어씀')
      await expect(button('덮어쓰기')).toBeVisible()
      await button('다른 이름').click()
      await expect(nameField).toBeFocused()
      await nameField.fill('겨누기 왼손')
      await button('자세로 저장').click()
      await expect(page.getByRole('button', { name: '겨누기 왼손', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await button('좌우 뒤집기').click()
      await expect(page.locator('.pm-history').first()).toContainText('겨누기 왼손 · 좌우 뒤집기')
      let set = await draftOf<PoseSetDoc>(lib, 'poses', 'humanoid-poses')
      const aim = set.poses.find((p) => p.name === '겨누기')!.pose
      expect(set.poses.find((p) => p.name === '겨누기 왼손')!.pose).toEqual(flipPose({ template: 'humanoid', templateVersion: 1 }, aim))
      await shot(page, '03-poses-flipped')
      // 자세에서 부위 위치 옮기기 (M15a: the 「옮기기」 handle, no number field): the left upper arm dragged far in this
      // pose only stops at its ±0.03 키 and says so; the row reads the saved value.
      const partButton = page.locator('.mq-part', { hasText: '왼 위팔' })
      expect((await partButton.boundingBox())?.height).toBeGreaterThanOrEqual(36)
      await partButton.click()
      await expect(page.locator('.pm-props input')).toHaveCount(3)
      await expect(page.locator('.mq-read input')).toHaveCount(0)
      await button('자세 옮기기').click()
      await button('더 보기').click()
      await expect(page.getByRole('heading', { name: '겨누기 왼손 · 왼 위팔', exact: true })).toBeVisible()
      const aimed = (await draftOf<PoseSetDoc>(lib, 'poses', 'humanoid-poses')).poses.find((p) => p.name === '겨누기 왼손')!.pose
      const arm = new Vector3().setFromMatrixPosition(posedModel({ ...previewFit({ template: 'humanoid', templateVersion: 1 }, { azimuth: 270, elevation: 0 }), rest: aimed }).world.get('arm_l_up')!)
      const from = await screenOf(page, arm, initial)
      await page.mouse.move(from.x, from.y)
      await page.mouse.move(from.x + 1, from.y)
      await page.mouse.down()
      await page.mouse.move(from.x + 120, from.y + 40, { steps: 8 })
      await page.mouse.up()
      await expect(page.locator('.mq-problem')).toContainText('몸 높이의 ±0.03배 안입니다 · 끝에서 멈춤')
      await expect.poll(async () => Object.keys((await draftOf<PoseSetDoc>(lib, 'poses', 'humanoid-poses')).poses.find((p) => p.name === '겨누기 왼손')!.pose).filter((k) => /^arm_l_up\.[xyz]$/.test(k)).length).toBeGreaterThan(0)
      const moved = (await draftOf<PoseSetDoc>(lib, 'poses', 'humanoid-poses')).poses.find((p) => p.name === '겨누기 왼손')!.pose
      for (const axis of ['x', 'y', 'z']) expect(Math.abs(moved[`arm_l_up.${axis}`] ?? 0)).toBeLessThanOrEqual(0.03)
      await button('더 보기').click()
      await expect(page.locator('.mq-read', { hasText: '바깥으로 옮기기' })).toContainText(`몸 높이 ${moved['arm_l_up.x'] ?? 0}배`)
      await button('돌리기').click()
      await shot(page, '04-poses-part-moved')
      await button('더 보기').click()
      const confirm = button('판 확정')
      await expect(page.locator('.pm-toolbar .ed-state + button')).toHaveText('판 확정')
      await expect(confirm).toBeEnabled()
      const confirmBox = await confirm.boundingBox()
      const angle = page.getByRole('spinbutton', { name: '앞으로 들기' })
      await angle.fill('-30')
      await expect(page.locator('.ed-state')).toHaveText('미리 보는 중 · Esc로 취소')
      await expect(confirm).toBeDisabled()
      await expect(confirm).toHaveAttribute('title', '저장 또는 Esc 먼저')
      expect(await confirm.boundingBox()).toEqual(confirmBox)
      await angle.press('Escape')
      await confirm.click()
      await expect(page.locator('.ed-state')).toHaveText('확정한 1판')
      await expect(confirm).toBeDisabled()
      await expect(confirm).toHaveAttribute('title', '이미 확정한 판입니다.')
      expect(await confirm.boundingBox()).toEqual(confirmBox)
      set = (await readLibraryVersion(lib, 'poses', 'humanoid-poses', 1)) as PoseSetDoc
      expect(set.poses.map((p) => p.name)).toContain('겨누기 왼손')

      // 동작: 사람형 걷기 6컷에서 시작, 첫 컷에 자세 불러오기, ms가 다른 컷, 키 풀기와 되돌리기.
      await page.getByRole('button', { name: '자세·동작', exact: true }).click()
      await expect(motions).toHaveAttribute('aria-selected', 'true')
      await page.getByLabel('기본 동작').selectOption('humanoid-walk')
      await button('복사해 새 동작 만들기').click()
      await expect(page.locator('.ed-title')).toHaveText('내 동작 · 편집기')
      await button('더 보기').click()
      await expect(page.locator('.pm-cut')).toHaveCount(6)
      await page.getByRole('button', { name: '걷기 한 발', exact: true }).click()
      await button('이 컷에 불러오기').click()
      await expect(page.locator('.pm-cut').first()).toContainText('자세: 걷기 한 발')
      await page.getByRole('listitem', { name: '컷 2' }).click()
      // M15a: a cut's time from the common steps, from its grip (10 ms a stop, one edit) and, last, typed.
      const times = page.getByRole('group', { name: '시간 ms' })
      await times.getByRole('button', { name: '200', exact: true }).click()
      await expect(page.locator('.pm-cut').nth(1)).toContainText('200ms')
      await expect(times.getByRole('button', { name: '200', exact: true })).toHaveAttribute('aria-pressed', 'true')
      const grip = (await page.getByLabel('컷 2 시간 끌기').boundingBox())!
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
      await page.mouse.down()
      await page.mouse.move(grip.x + grip.width / 2 + 20, grip.y + grip.height / 2, { steps: 4 })
      await page.mouse.up()
      await expect(page.locator('.pm-cut').nth(1)).toContainText('240ms')
      await expect(page.locator('.pm-history').first()).toContainText('컷 2 · 200ms → 240ms')
      await button('직접 적기').click()
      const typed = page.getByLabel('시간 ms 직접 적기')
      await typed.fill('200')
      await typed.press('Enter')
      await expect(page.locator('.pm-cut').nth(1)).toContainText('200ms')
      await expect(button('직접 적기')).toBeVisible()
      await button('◇ 사이로').click()
      await expect(page.getByLabel('사이 컷 채우기', { exact: true })).not.toHaveValue('')
      await expect(page.getByLabel('사이 컷 채우기', { exact: true })).toBeDisabled()
      await button('키 컷 1로').click()
      await expect(page.getByRole('listitem', { name: '컷 1' })).toContainText('첫 컷 · 키 컷')
      await expect(button('◇ 사이로')).toBeDisabled()
      await expect(page.getByRole('listitem', { name: '컷 1' })).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('listitem', { name: '컷 2' }).click()
      await expect(page.locator('.pm-cut').nth(1)).toContainText('사이 컷')
      await shot(page, '05-motion-computed-cut')
      await button('되돌리기').click()
      await expect(page.locator('.pm-cut').nth(1)).toContainText('키 컷')
      const motionId = (await readdir(join(lib.root, 'mannequin', 'motions')))[0]
      const motion = await draftOf<MotionDoc>(lib, 'motion', motionId)
      expect(motion.cuts.map((c) => c.ms)).toEqual([120, 200, 120, 120, 90, 120])

      // 재생: two bodies (머리 0.20, 0.125); the playback steps through the cuts by their ms.
      for (const [label, name] of [['머리 큰 사람 · 모형 1판', 'big'], ['머리 작은 사람 · 모형 1판', 'small']] as const) {
        await page.getByLabel('미리보기 모형').selectOption({ label })
        await page.getByRole('listitem', { name: '컷 1' }).click()
        await button('재생').click()
        await expect(page.locator('.pm-play-state')).toContainText('재생 중 · 컷 2/6 · 200ms')
        await shot(page, `06-play-${name}`)
        // Every cut shows in turn, each with its own ms (looping back to cut 1).
        const seen = new Set<string>()
        await expect.poll(async () => {
          const text = (await page.locator('.pm-play-state').textContent()) ?? ''
          const m = /컷 (\d)\/6 · (\d+)ms/.exec(text)
          if (m) seen.add(`${m[1]}:${m[2]}`)
          return [...seen].sort()
        }, { intervals: [10], timeout: 8000 }).toEqual(['1:120', '2:200', '3:120', '4:120', '5:90', '6:120'])
        // Two loops timed from the screen: each cut's text change, from one 「컷 1/6」 to the next (770ms a loop).
        // Run in the page (this file has no DOM types): every change of the play state text, with its time.
        const marks = await page.evaluate(`(async () => {
          const state = document.querySelector('.pm-play-state')
          const seenAt = []
          const watch = new MutationObserver(() => {
            const text = state.textContent ?? ''
            if (seenAt.at(-1)?.text !== text) seenAt.push({ t: performance.now(), text })
          })
          watch.observe(state, { childList: true, subtree: true, characterData: true })
          await new Promise((done) => setTimeout(done, 2500))
          watch.disconnect()
          return seenAt
        })()`) as { t: number; text: string }[]
        const starts = marks.filter((m) => m.text.includes('컷 1/6')).map((m) => m.t)
        const loops = starts.slice(1).map((t, i) => Math.round(t - starts[i]))
        const cutsShown = marks.slice(1).map((m, i) => ({ cut: /컷 (\d)\/6/.exec(marks[i].text)?.[1], ms: Math.round(m.t - marks[i].t) }))
        if (shots) await writeFile(join(shots, `play-timing-${name}.json`), `${JSON.stringify({ loops, cutsShown }, null, 2)}\n`)
        expect(loops.length).toBeGreaterThanOrEqual(2)
        for (const loop of loops) expect(Math.abs(loop - 770)).toBeLessThan(50)
        await button('멈춤').click()
        await expect(page.locator('.pm-play-state')).toContainText('멈춤')
      }
      // 모형 판: the sheet uses the 판 picked on screen, even after a newer one is confirmed.
      await page.getByLabel('미리보기 모형').selectOption({ label: '머리 작은 사람 · 모형 1판' })
      await button('옆모습').click()
      await pickFolder(join(out, 'model-v1'))
      await button('PNG로 저장').click()
      await expect(page.locator('.pm-saved')).toContainText('저장함 · ')
      await nextModel(lib, smallId, { head: 0.2 })
      await pickFolder(join(out, 'model-v1-after-v2'))
      await button('PNG로 저장').click()
      await expect(page.locator('.pm-saved')).toContainText('저장함 · ')
      expect((await readFile(join(out, 'model-v1-after-v2', '걷기-e.png'))).equals(await readFile(join(out, 'model-v1', '걷기-e.png')))).toBe(true)
      await page.getByLabel('미리보기 모형').selectOption({ label: '사람형 기본 체형' })

      // PNG 시트: 옆모습, 쿼터뷰, 탑다운. The JSON and the picture agree on cut order, ms, canvas and ground.
      const sheets: Record<string, SheetJson> = {}
      for (const [preset, dir] of [['옆모습', 'e'], ['쿼터뷰', 'se'], ['탑다운', 's']] as const) {
        await button(preset).click()
        await pickFolder(join(out, 'sheets-1'))
        await button('PNG로 저장').click()
        await expect(page.locator('.pm-saved')).toContainText('저장함 · ')
        const json = JSON.parse(await readFile(join(out, 'sheets-1', `걷기-${dir}.json`), 'utf8')) as SheetJson
        const png = decodePng(await readFile(join(out, 'sheets-1', `걷기-${dir}.png`)))
        expect(json.cuts.map((c) => c.ms)).toEqual([120, 200, 120, 120, 90, 120])
        expect(json.cuts.map((c) => c.id)).toEqual(motion.cuts.map((c) => c.id))
        expect([png.width, png.height]).toEqual([json.frameWidth * 6, json.frameHeight])
        const one = decodePng(await readFile(join(out, 'sheets-1', `걷기-${dir}`, '6.png')))
        expect([one.width, one.height]).toEqual([json.frameWidth, json.frameHeight])
        // Seen level, the floor line is on the ground row of every cut (from above there is no line).
        for (let i = 0; i < 6; i++) expect(png.data[(json.ground.y * png.width + i * json.frameWidth) * 4 + 3]).toBe(dir === 'e' ? 255 : 0)
        sheets[dir] = json
        await shot(page, `07-sheet-${dir}`)
      }
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('확정한 1판')

      // 닫고 다시 열기: the same sheet comes out.
      await page.getByRole('button', { name: '자세·동작', exact: true }).click()
      await expect(motions).toHaveAttribute('aria-selected', 'true')
      await page.locator('.mannequin-card').getByRole('button', { name: '걷기', exact: true }).click()
      await button('더 보기').click()
      await button('옆모습').click()
      await pickFolder(join(out, 'sheets-2'))
      await button('PNG로 저장').click()
      await expect(page.locator('.pm-saved')).toContainText('저장함 · ')
      expect((await readFile(join(out, 'sheets-2', '걷기-e.png'))).equals(await readFile(join(out, 'sheets-1', '걷기-e.png')))).toBe(true)
      expect(JSON.parse(await readFile(join(out, 'sheets-2', '걷기-e.json'), 'utf8'))).toEqual(sheets.e)
      await shot(page, '08-reopened')

      // 생쥐: 한 방향 걷기 4컷을 생쥐 모형으로, 1배 시트.
      await page.getByRole('button', { name: '자세·동작', exact: true }).click()
      await expect(motions).toHaveAttribute('aria-selected', 'true')
      await page.getByLabel('기본 동작').selectOption('quadruped-walk')
      await button('복사해 새 동작 만들기').click()
      await expect(page.locator('.pm-cut')).toHaveCount(4)
      await button('더 보기').click()
      await page.getByLabel('미리보기 모형').selectOption({ label: '생쥐 · 모형 1판' })
      await button('옆모습').click()
      await expect(button('1배').locator('span')).toBeVisible()
      await expect(button('2배').locator('span')).toBeHidden()
      await button('2배').click()
      await expect(button('1배').locator('span')).toBeHidden()
      await expect(button('2배').locator('span')).toBeVisible()
      await button('1배').click()
      await button('재생').click()
      await expect(page.locator('.pm-play-state')).toContainText('재생 중')
      await shot(page, '09-mouse-playing')
      await button('멈춤').click()
      await pickFolder(join(out, 'mouse'))
      await button('PNG로 저장').click()
      await expect(page.locator('.pm-saved')).toContainText('저장함 · ')
      const mouse = JSON.parse(await readFile(join(out, 'mouse', '걷기-e.json'), 'utf8')) as SheetJson
      expect(mouse.cuts).toHaveLength(4)
      expect(mouse.zoom).toBe(1)
      await shot(page, '10-mouse-sheet')
      // 같은 이름 시트: the 4-cut walk into the folder that holds the 6-cut 「걷기-e」 asks first, then replaces the set.
      await pickFolder(join(out, 'sheets-1'))
      await button('PNG로 저장').click()
      await expect(page.locator('.pm-saved')).toContainText('같은 이름 있음')
      await expect(page.locator('.pm-saved')).toContainText('덮어쓸 파일 6개')
      await expect(page.locator('.pm-saved')).toContainText('걷기-e/ 안 컷 PNG 4장')
      await expect(page.locator('.pm-saved')).toContainText('삭제할 PNG 2장 · 걷기-e/5.png, 걷기-e/6.png')
      expect(await readdir(join(out, 'sheets-1', '걷기-e'))).toHaveLength(6)
      await shot(page, '12-sheet-clash')
      await button('덮어쓰기·삭제').click()
      await expect(page.locator('.pm-saved')).toContainText('저장함 · ')
      expect((await readdir(join(out, 'sheets-1', '걷기-e'))).sort()).toEqual(['1.png', '2.png', '3.png', '4.png'])
      expect(JSON.parse(await readFile(join(out, 'sheets-1', '걷기-e.json'), 'utf8'))).toEqual(mouse)
      // 되돌리기 뒤 고른 컷: add a cut after cut 4, undo, and cut 4 stays chosen.
      await page.getByRole('listitem', { name: '컷 4' }).click()
      await expect(button('뒤로')).toBeDisabled()
      await button('뒤에 더하기').click()
      await expect(page.locator('.pm-cut')).toHaveCount(5)
      await expect(page.getByRole('listitem', { name: '컷 5' })).toHaveAttribute('aria-pressed', 'true')
      await button('되돌리기').click()
      await expect(page.locator('.pm-cut')).toHaveCount(4)
      await expect(page.getByRole('listitem', { name: '컷 4' })).toContainText('고름')
      await shot(page, '13-undo-cut')
      // The options get their own space while the cut and pose strips stay in place.
      await page.setViewportSize({ width: 1280, height: 820 })
      const cutFour = page.getByRole('listitem', { name: '컷 4' })
      const live = page.locator('.sc-live')
      const fixed = [cutFour, ...['판 확정', '되돌리기', '다시 하기', '더 보기', '재생', '한 컷 뒤', '한 컷 앞'].map(button)]
      const bounds = () => Promise.all(fixed.map((item) => item.boundingBox()))
      const openBoxes = await bounds()
      const openView = (await live.boundingBox())!
      const options = (await page.getByRole('complementary', { name: '편집 옵션' }).boundingBox())!
      expect(openView.x + openView.width).toBeLessThanOrEqual(options.x)
      await expect(cutFour.locator('canvas')).toBeVisible()
      expect(openBoxes.every(Boolean)).toBe(true)
      await button('더 보기').click()
      await expect(button('PNG로 저장')).toBeHidden()
      await expect(button('이 컷에 불러오기')).toBeVisible()
      expect((await live.boundingBox())!.width).toBeGreaterThan(openView.width)
      await expect(cutFour).toBeInViewport()
      expect(await bounds()).toEqual(openBoxes)
      await button('더 보기').click()
      expect(await bounds()).toEqual(openBoxes)
      await button('PNG로 저장').scrollIntoViewIfNeeded()
      await expect(button('PNG로 저장')).toBeInViewport()
      await button('이 컷에 불러오기').scrollIntoViewIfNeeded()
      await expect(button('이 컷에 불러오기')).toBeInViewport()
      await shot(page, '11-motion-1280')
      // 900px: the cut row folds onto two lines, so the time chips leave every cut button on screen and clickable.
      await page.setViewportSize({ width: 900, height: 820 })
      const cutRow = page.getByRole('group', { name: '컷 값' })
      await cutRow.scrollIntoViewIfNeeded()
      for (const name of ['뒤에 더하기', '지우기', '앞으로', '뒤로', '직접 적기']) await expect(cutRow.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('button', { name: '200', exact: true })).toBeInViewport({ ratio: 1 })
      await shot(page, '11b-motion-900')
      await page.setViewportSize({ width: 1440, height: 900 })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('동작 관리에서 폭 좁은 04 캐릭터의 모형도 잘리지 않고 같은 그림을 저장한다', async ({}) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motionboard-model-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '모형 시트 시험')
    const image = blankImage(14, 64)
    for (let y = 8; y < 60; y++) for (let x = 2; x < 12; x++) setPixel(image, x, y, '#c0602e')
    const model = await withModel(lib, '폭 좁은 04', 'biped', encodePng(image))
    const motion = await startMotion(lib, 'humanoid-walk')
    const doc = await draftOf<MotionDoc>(lib, 'motion', motion)
    const user = join(temp, 'electron')
    await writeTestSettings(user)
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + user], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await page.getByRole('button', { name: '동작 관리', exact: true }).click()
      await page.getByLabel('모형', { exact: true }).selectOption(model)
      await page.locator(`[data-motion="${motion}"] .mb-pick`).click()
      const row = page.locator('[data-sheet-direction="e"]')
      const firstCut = row.locator('canvas').first()
      // W125: the whole figure on one box, as the 자세 screen draws it, not cut to the narrow 04.
      await expect(firstCut).toBeVisible()
      expect(Number(await firstCut.getAttribute('width'))).toBeGreaterThan(14)
      await page.getByLabel('바닥선').uncheck()
      await expect(firstCut).toBeVisible()
      const edges = await row.locator('canvas').evaluateAll((all) => (all as HTMLCanvasElement[]).map((canvas) => {
        const { width, height } = canvas
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height)
        return Array.from({ length: height }, (_, y) => data[y * width * 4 + 3] + data[(y * width + width - 1) * 4 + 3]).reduce((sum, a) => sum + a, 0)
      }))
      expect(edges).toEqual(edges.map(() => 0))
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, temp)
      await row.getByRole('button', { name: 'PNG로 저장' }).click()
      await expect(page.locator('.mb-sheets [role="status"]')).toContainText('PNG 시트 저장')
      const bytes = await firstCut.evaluate((canvas: HTMLCanvasElement) => Array.from(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data))
      expect(Array.from(decodePng(await readFile(join(temp, `${doc.name}-e`, '1.png'))).data)).toEqual(bytes)
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
