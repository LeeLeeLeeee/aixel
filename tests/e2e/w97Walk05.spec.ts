import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { hiddenCells } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, decodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { preparePose } from '../../src/core/stages/poseTaskWork'
import { CHARACTER_TASK_IPC } from '../../src/shared/characterTasks'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { RUN_IPC, type RunView } from '../../src/shared/runs'
import { quarterBiped } from '../fixtures/quarterBiped'
import { colorsOf, confirmTestFit, seedTouch } from '../fixtures/rigCharacter'
import { makeFromModel, toStageScreen } from './stageScreen'
import { pauseIpc } from './taskFixture'
import { button, lnFixture } from './w74LnFixture'
import { currentStage, expectMotion, expectNewMotion, openStage } from './w82Tabs'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const python = process.env.AIXEL_TEST_PYTHON
const shot = (page: Page, name: string) => {
  const file = '05-' + name + '.png'
  const dir = process.env.W97_WALK_SHOTS
  return page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
}

const character = '톨'
const rightForearm = 'arm_r_lo'
const paintColor = '#d52781'
const version = async (stage: StageStore<PixelDocument>) => (await stage.latestVersion())?.version ?? 0
const hash = async (stage: StageStore<PixelDocument>) => documentHash(
  (await stage.hasDraft() ? await stage.readDraft() : (await stage.latestVersion())!).document
)

async function prepareCharacter(fixture: Awaited<ReturnType<typeof lnFixture>>) {
  const { root } = fixture.library
  const { asset } = await createCharacter(root, {
    name: character, request: '오른 아래팔 일부가 가려진 두발 캐릭터', gameId: null, partRig: 'biped', mannequin: true
  })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit = initialFit('humanoid', { azimuth: 45, elevation: 30 }, box)
  const picture = guideImage(fit, fit.rest, box.width, box.height, { joints: false })
  await seedTouch(asset, picture, [...new Set([paintColor, ...colorsOf(picture)])])
  await confirmTestFit(asset, fit)
  const target = { root, assetId: asset.meta.assetId, taskId: 'pose' } as const
  const options = { pythonPath: python }
  await preparePose(target, { kind: 'model' }, options)
  await preparePose(target, { kind: 'calculate', useInitialModel: true }, options)
  const recut = (await readCharacterTasks(target)).pose?.recut
  if (recut) await preparePose(target, { kind: 'calculate', decision: { kind: 'fresh', sourceHash: recut.sourceHash } }, options)
  return {
    asset, target,
    joints: new StageStore<PixelDocument>(asset, '05-joints'),
    parts: new StageStore<PixelDocument>(asset, '06-parts'),
    model: new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  }
}

type CharacterPose = Awaited<ReturnType<typeof prepareCharacter>>
type Cell = { x: number; y: number }

async function partPixels(asset: CharacterPose['asset'], doc: PixelDocument, partId: string) {
  const layer = doc.layers.find((l) => l.kind === 'rig-part' && l.parts.some(({ id }) => id === partId))
  if (layer?.kind !== 'rig-part') throw new Error('부위 없음 · ' + partId)
  const frameId = doc.frames[0].id
  const placement = layer.frames[frameId].find((p) => p.partId === partId)!
  const shape = layer.shapes.find(({ id }) => id === placement.shapeId)!
  const image = decodePng(await asset.blobs.get(shape.image))
  const hidden = await hiddenCells(doc, asset, layer, frameId, shape.id)
  const cells = Array.from({ length: image.width * image.height }, (_, i) => ({ x: i % image.width, y: Math.floor(i / image.width) }))
    .filter(({ x, y }) => x + placement.x >= 0 && y + placement.y >= 0 && x + placement.x < doc.width && y + placement.y < doc.height)
  return {
    cells,
    covered: ({ x, y }: Cell) => hidden.has(x + ',' + y),
    canvasCell: ({ x, y }: Cell) => ({ x: x + placement.x, y: y + placement.y }),
    colorAt: ({ x, y }: Cell) => pixelAt(image, x, y)
  }
}

async function canvasPoints(page: Page, doc: PixelDocument) {
  const canvas = (await page.locator('.ws-canvas-area canvas').first().boundingBox())!
  return ({ x, y }: Cell) => ({
    x: canvas.x + (x + .5) * canvas.width / doc.width,
    y: canvas.y + (y + .5) * canvas.height / doc.height
  })
}

async function openCharacterStage(page: Page, stage: RegExp) {
  await button(page, character).first().click()
  await expect(page.locator('.ws-tabs')).toBeVisible()
  await openStage(page, stage)
}

async function paintHiddenForearm(page: Page, { asset, parts }: CharacterPose) {
  const arm = page.locator('.wa-pick-group', { hasText: '오른팔' })
  if (await arm.getAttribute('aria-expanded') === 'false') await arm.click()
  await page.locator('.wa-pick-row b').filter({ hasText: /^오른 아래팔$/ }).click()
  await expect(page.locator('.wa-pick-row[data-picked=true] b')).toHaveText('오른 아래팔')
  await button(page, '자세 확인으로').click()
  await expect(currentStage(page)).toHaveText('자세')
  await button(page, '보기').click()
  await page.getByRole('menuitemcheckbox', { name: '가려진 곳 보기', exact: true }).click()
  const pencil = button(page, '연필')
  await pencil.click()
  await expect(pencil).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('.ws-info')).toContainText(/오른 아래팔 · 보이는 픽셀 \d+ · 가려진 픽셀 [1-9]\d*/)
  await button(page, '팔레트').click()
  const palette = page.getByRole('dialog', { name: '팔레트', exact: true })
  const swatch = palette.getByRole('button', { name: paintColor, exact: true })
  await swatch.click()
  await expect(swatch).toHaveAttribute('aria-pressed', 'true')
  await palette.getByRole('button', { name: '닫기', exact: true }).click()

  const doc = (await parts.readDraft()).document
  const pixels = await partPixels(asset, doc, rightForearm)
  const cell = pixels.cells.find((c) => pixels.covered(c) && pixels.colorAt(c) !== null && pixels.colorAt(c) !== paintColor)
  expect(cell, '다른 부위에 가려져 있으며 칠할 색과 다른 오른 아래팔 픽셀').toBeDefined()
  const pixel = pixels.canvasCell(cell!)
  const readPainted = async (document: PixelDocument) => {
    const part = await partPixels(asset, document, rightForearm)
    const local = part.cells.find((c) => {
      const point = part.canvasCell(c)
      return point.x === pixel.x && point.y === pixel.y
    })
    return local && part.covered(local) ? part.colorAt(local) : null
  }
  const point = (await canvasPoints(page, doc))(pixel)
  await page.mouse.click(point.x, point.y)
  await expect.poll(async () => readPainted((await parts.readDraft()).document)).toBe(paintColor)
  return readPainted
}

async function recheckPose(page: Page, target: CharacterPose['target']) {
  const confirm = page.locator('.ws-next')
  await expect(confirm).toHaveText('자세 확정')
  await expect(confirm).toHaveAttribute('title', '확정을 막는 검사 문제를 고쳐 주세요.')
  await button(page, /^막힘 \d+.*알림/).click()
  const checks = page.getByRole('dialog', { name: '검사 목록' })
  await checks.getByRole('button', { name: '다시 검사', exact: true }).click()
  await checks.getByRole('button', { name: '닫기', exact: true }).click()
  await expect.poll(async () => (await readCharacterTasks(target)).tasks.find(({ id }) => id === 'pose')?.confirmWhy,
    { timeout: 20_000 }).toBeNull()
  return confirm
}

test('W97 05 관절·부위 고치기와 자세 확정', async () => {
  test.skip(!python, '관절과 부위 계산에 Python 필요')
  test.setTimeout(180_000)
  const fixture = await lnFixture('W97 05 관절·부위', undefined, { drawPose: true })
  try {
    const pose = await prepareCharacter(fixture)
    const { asset, target, parts, joints, model } = pose
    const { assetId: quarterId, addLateDirections, confirmNe } = await quarterBiped(fixture.library, python!, { late: true, ne: false })
    await fixture.run(async (page) => {
      const control = (name: string | RegExp) => button(page, name)
      const picked = page.locator('.wa-pick-row[data-picked=true] b')
      const previousParts = await version(parts)

      await test.step('「관절·부위」 → 「편집기에서 관절·부위 고치기」', async () => {
        await openCharacterStage(page, /^관절/)
        await control('보기').click()
        await page.getByRole('menu', { name: '보기' }).getByText('화면에 맞추기', { exact: true }).click()
        const elbow = page.getByRole('rowheader', { name: '오른 팔꿈치', exact: true })
        await elbow.getByRole('button', { name: '오른 팔꿈치', exact: true }).click()
        await expect(page.locator('.ed-point-strong')).toBeVisible()
        const original = await hash(joints)
        const point = (await page.locator('.ed-point-strong').boundingBox())!
        const cell = Number((await page.locator('.ws-info').innerText()).match(/(\d+)배/)?.[1] ?? 1)
        const x = point.x + point.width / 2
        const y = point.y + point.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + cell, y, { steps: 3 })
        await page.mouse.up()
        await expect.poll(() => hash(joints)).not.toBe(original)
        await expect(page.locator('.ws-timeline .ws-row[aria-selected=true]').getByRole('rowheader')).toContainText('오른 팔꿈치')
        await control(/^되돌리기/).last().click()
        await expect.poll(() => hash(joints)).toBe(original)
        await control('부위').click()
        const doc = (await parts.readDraft()).document
        const pixels = await partPixels(asset, doc, 'head')
        const head = pixels.cells.filter((c) => !pixels.covered(c) && pixels.colorAt(c) !== null)
        expect(head.length).toBeGreaterThan(9)
        const anchor = pixels.canvasCell(head[Math.floor(head.length / 2)])
        const at = await canvasPoints(page, doc)
        const inside = at(anchor)
        const corner = at({ x: anchor.x + 2, y: anchor.y + 2 })
        await page.mouse.click(inside.x, inside.y)
        await expect(picked).toHaveText('머리')
        const uncut = await hash(parts)
        await control('울타리 사각형').click()
        await page.mouse.move(inside.x, inside.y)
        await page.mouse.down()
        await page.mouse.move(corner.x, corner.y)
        await page.mouse.up()
        await page.locator('.ws-next').click()
        await expect(page.locator('.ed-msg-refused')).toContainText(/머리 · (다른 부위와 경계|손으로 고친)/)
        expect(await hash(parts)).toBe(uncut)
        await shot(page, '01-부위-울타리-충돌')
        await control('울타리 닫기').click()
      })

      const readPainted = await test.step('「편집기로 · 가려진 픽셀 칠하기」 또는 「가려진 픽셀 다시 받기…」', async () => {
        const read = await paintHiddenForearm(page, pose)
        await shot(page, '02-가려진-픽셀')
        return read
      })

      await test.step('「자세 확인」 → 「자세 확정」', async () => {
        await control(/부위 펼쳐 보기/).click()
        await expect(page.locator('.ed-rig-layers.is-expanded')).toBeVisible()
        await control(/부위 펼쳐 보기/).click()
        const confirm = await recheckPose(page, target)
        await expect(confirm).toBeEnabled()
        const painted = await hash(parts)
        await confirm.click()
        await expect.poll(() => version(parts), { timeout: 30_000 }).toBe(previousParts + 1)
        const saved = (await parts.latestVersion())!
        expect(documentHash(saved.document)).toBe(painted)
        expect(await readPainted(saved.document)).toBe(paintColor)
        const savedJoints = (await joints.latestVersion())!
        const savedModel = (await model.latestVersion())!
        expect(saved.inputs.find(({ stageId }) => stageId === '05-joints')?.version).toBe(savedJoints.version)
        expect(savedJoints.inputs.find(({ stageId }) => stageId === MANNEQUIN_STAGE)?.version).toBe(savedModel.version)
        await expect(page.locator('.ws-state')).toHaveText(/^(자세를 확정함|자세 확정(?: · .+)?)$/)
        await shot(page, '03-자세-확정')
      })

    })

    await test.step('「방향 그림」, 동작 화면의 「방향」', async () => {
      await fixture.ai.setPlan({ edits: [], message: JSON.stringify({
        ok: true, note: '걷기로 읽힙니다.', requested: true, natural: true, summary: '걷기로 읽힙니다.', issues: []
      }) })
      await fixture.run(async (page) => {
        await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
        await button(page, '쿼터 두발').first().click()
        await openStage(page, /^새 동작 만들기/)
        await expectNewMotion(page)
        await button(page, '✓자동 정리').click()
        // W99 k4: 기본 버튼은 「계획 요청」. 방향을 이어 만드는 걷기는 아직 예전 방식(동작 메뉴)으로 만든다.
        await expect(page.locator('.ws-next')).toHaveText('계획 요청 · AI')
        await makeFromModel(page)
        await expectMotion(page, '걷기', 120_000)
      })

      // Extra direction art and its cut are prepared as in the shared quarter-view fixture.
      await addLateDirections()
      await confirmNe()
      const quarter = await openAsset(fixture.library, quarterId)
      const ne = new StageStore<PixelDocument>(quarter, '08-parts-ne')
      expect(await ne.latestVersion()).not.toBeNull()
      await fixture.run(async (page) => {
        await button(page, '쿼터 두발').first().click()
        await toStageScreen(page, '방향')
        await expect(page.getByText('오른쪽 위', { exact: true }).first()).toBeVisible()
        await button(page, '라이브러리').click()
        await button(page, '쿼터 두발').first().click()
        const tabs = page.locator('.ws-tabs')
        const motions = button(page, '동작').first()
        await expect(tabs.or(motions).first()).toBeVisible()
        if (!(await tabs.isVisible())) await motions.click()
        await openStage(page, /^걷기$/)
        await expectMotion(page, '걷기')
        const direction = page.locator('.ws-crumb-menu').nth(1)
        await direction.click()
        const menu = page.getByRole('menu', { name: '방향', exact: true })
        await expect(menu.getByRole('menuitemcheckbox', { name: '왼쪽 위', exact: true })).toHaveAttribute('title', '부위 확정 먼저')
        const ready = menu.getByRole('menuitemcheckbox', { name: '오른쪽 위 이어서 만들기', exact: true })
        await expect(ready).toBeEnabled()
        await shot(page, '04-동작의-방향')
        await ready.click()
        await expectNewMotion(page)
        await expect(direction).toContainText('오른쪽 위')
        await expect(button(page, '걷기 이어서 만들기 · AI')).toBeEnabled()
      })
    })

  } finally {
    await fixture.dispose()
  }
})

test('W97 05 재검사 뒤 늦게 도착한 이전 조회에도 자세 확정이 유지된다', async () => {
  test.skip(!python, '관절과 부위 계산에 Python 필요')
  test.setTimeout(60_000)
  const fixture = await lnFixture('W97 05 자세 재검사')
  try {
    const pose = await prepareCharacter(fixture)
    await fixture.run(async (page, app) => {
      await openCharacterStage(page, /^관절/)
      await button(page, '부위').click()
      await paintHiddenForearm(page, pose)
      const confirm = page.locator('.ws-next')
      await expect(confirm).toHaveAttribute('title', '확정을 막는 검사 문제를 고쳐 주세요.')
      const previous = await pauseIpc(app, CHARACTER_TASK_IPC.read)
      const now = new Date().toISOString()
      const run: RunView = {
        runId: 'earlier-pose-check', number: 1, target: { root: pose.target.root, assetId: pose.target.assetId, stageId: '06-parts' },
        state: 'done', task: { kind: 'check', question: '검사' }, worker: { type: 'app', job: 'script', name: '이전 검사' },
        stopping: false, ahead: null, queuedAt: now, startedAt: now, endedAt: now,
        progress: { done: null, total: null, lastLine: '', lastLineAt: null }, message: null,
        failure: null, cancelReason: null, decision: null, baseHash: null, refused: [], lateResultRefused: false
      }
      // Trigger a refresh and hold its already-read response before the real recheck.
      const window = await app.browserWindow(page)
      await window.evaluate(({ webContents }, { channel, run }) => { webContents.send(channel, run) }, { channel: RUN_IPC.changed, run })
      await previous.wait()
      try {
        await recheckPose(page, pose.target)
        await expect(confirm).toBeEnabled()
      } finally {
        await previous.resume()
      }
      // Give the released IPC reply a chance to render before checking the button again.
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      try {
        await expect(confirm).toBeEnabled()
      } finally {
        await shot(page, '03-재검사-이전-조회-도착')
      }
    })
  } finally {
    await fixture.dispose()
  }
})
