import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore, type DraftOrigin } from '../../src/core/stage'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { savePixelHandoff } from '../../src/core/stages/pixelHandoff'
import { versionRef } from '../../src/core/stages/state'
import { openTaskSend } from './stageScreen'
import { compareOn } from './w74Tasks'

// W74 1차 B: 픽셀 손질 on the task screen. The candidates are worked out once, picked one by one or kept, 직접 칠하기
// opens the 손질 editor and comes back here, a pick over a painted cell asks first (겹친 칸), and 확정 saves the three
// stages as 픽셀 손질 1판. A character without a body plan has two tasks. AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const RED = '#c0602e'
const BLUE = '#0044cc'

async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `pixel-${name}.png`), fullPage: true })
}

/** 정령: a confirmed design, and a pixel draft with two stray dots (two candidates). Returns the drawn image. */
async function spirit(root: string) {
  const { asset } = await createCharacter(root, { name: '정령', request: '작은 정령', gameId: null })
  const design = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const image = blankImage(48, 48)
  for (let y = 19; y < 42; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, RED)
  const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(image) }])
  await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
  setPixel(image, 3, 3, RED)
  setPixel(image, 6, 6, RED)
  const designRef = versionRef(asset, (await new StageStore<PixelDocument>(asset, '01-design').latestVersion())!)
  const origin: DraftOrigin = { inputs: [designRef], startedFrom: designRef }
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png')), 'human', origin)
  return { asset, image }
}

async function cellOf(asset: Awaited<ReturnType<typeof spirit>>['asset'], doc: PixelDocument, x: number, y: number) {
  return (await layerGrid(doc, { blobs: asset.blobs }, doc.layers[0], doc.frames[0].id)).cells[y * doc.width + x]
}

/** The person paints (6, 6) blue in the 손질 editor (as the editor would save it). */
async function paintBlue(asset: Awaited<ReturnType<typeof spirit>>['asset']): Promise<StageStore<PixelDocument>> {
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const drawn = await touch.readDraft()
  const paint: CellsChange = {
    type: 'cells', layerId: drawn.document.layers[0].id, frameId: drawn.document.frames[0].id,
    cells: [{ x: 6, y: 6, before: RED, after: BLUE }]
  }
  await touch.saveEdit({ author: 'human', baseHash: documentHash(drawn.document), changes: [paint] })
  return touch
}

async function launch(temp: string, root: string) {
  const userData = join(temp, 'user')
  await mkdir(userData)
  await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath }))
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
}

test('W74: 픽셀 손질 · 후보 고르기, 직접 칠하기 왕복, 겹친 칸, 확정', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w74-pixel-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await spirit(lib.root)

    // A biped with its model and parts: three tasks, 자세 확인 locked until 픽셀 손질 is confirmed.
    await createCharacter(lib.root, { name: '사람', request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true })
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const card = (name: string) => page.locator('.task-card', { has: page.locator('.task-card-name', { hasText: new RegExp(`^${name}`) }) })
      await button('사람').click()
      await expect(page.locator('.task-strip')).toContainText('세 가지 일을 차례로 확정합니다')
      await expect(card('자세 확인')).toBeDisabled()
      await expect(card('자세 확인')).toHaveAttribute('title', '픽셀 손질을 먼저 확정해 주세요.')
      await button('라이브러리').click()

      await button('정령').click()
      await expect(page.locator('.task-strip')).toContainText('두 가지 일을 차례로 확정합니다')
      await expect(page.locator('.task-head h1')).toHaveText('픽셀 손질')
      await expect(page.getByRole('region', { name: '정리 선택과 AI 추천' })).toBeVisible({ timeout: 60_000 })
      await shot(page, '1-prepared')
      const status = page.getByRole('region', { name: '정리 선택과 AI 추천' })
      const line = page.locator('.task-compare-line')
      const action = page.getByRole('region', { name: '지금 할 일' })
      await expect(status).toContainText('0개 후보 고침 · 실제로 바뀐 0칸')
      // W74 fix9: 픽셀 손질 opens on one picture; the comparison is turned on by hand.
      await compareOn(page)
      await expect(line).toContainText('원본 · 게임 크기로 바꾼 그대로 ↔ 최종 작업본')

      // One candidate fixed: the final picture differs from the original by one cell.
      const fix = async (n: number): Promise<void> => {
        await page.getByRole('group', { name: '떨어진 점 후보' }).getByRole('button', { name: `후보 ${n}`, exact: true }).click()
        await page.getByRole('group', { name: `후보 ${n} 선택` }).getByRole('button', { name: '고침', exact: true }).click()
      }
      await button(/^떨어진 점 2개/).click()
      await fix(1)
      await expect(status).toContainText('1개 후보 고침 · 실제로 바뀐 1칸')
      await expect(line).toContainText('다른 칸 1개')
      await shot(page, '2-one-fixed')
      // 모두 그대로 두기 lets every candidate go again.
      await button('모두 그대로 두기 · 정리 없이 넘기기').click()
      await expect(status).toContainText('0개 후보 고침 · 실제로 바뀐 0칸')

      // 직접 칠하기 opens the 손질 editor: the person paints (6, 6) blue with the pencil and comes back to this task (리뷰 10).
      await button('직접 칠하기 · 편집기 열기').click()
      await expect(button('픽셀 손질로 돌아가기')).toBeVisible()
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      const edits = await page.locator('.ed-history-row').count()
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const at = (x: number, y: number): [number, number] => [box.x + x * zoom + zoom / 2, box.y + y * zoom + zoom / 2]
      await button('연필').click()
      await page.mouse.move(...at(6, 6))
      await page.keyboard.press('p')
      await page.getByRole('group', { name: '마우스 옆 팔레트' }).getByRole('button', { name: BLUE, exact: true }).click()
      await page.mouse.click(...at(6, 6))
      await expect(page.locator('.ed-history-row')).toHaveCount(edits + 1)
      await expect.poll(async () => cellOf(asset, (await touch.readDraft()).document, 6, 6)).toBe(BLUE)
      await button('픽셀 손질로 돌아가기').click()
      await expect(page.locator('.task-head h1')).toHaveText('픽셀 손질')
      await compareOn(page)
      await expect(line).toContainText('다른 칸 1개', { timeout: 30_000 })

      // Fixing the dot the person painted asks first: 겹친 칸, and 확정 waits. (The group stays open across the editor.)
      if (!(await page.getByRole('group', { name: '떨어진 점 후보' }).isVisible())) await button(/^떨어진 점 2개/).click()
      const painted = await page.getByRole('group', { name: '떨어진 점 후보' }).getByRole('button').count()
      for (let n = 1; n <= painted; n++) {
        await fix(n)
        if (await page.getByRole('region', { name: '겹친 칸' }).count()) break
      }
      const clash = page.getByRole('region', { name: '겹친 칸' })
      await expect(clash).toContainText('겹친 칸 1개')
      await expect(clash).toContainText('위치 (6, 6)')
      await expect(action).toContainText('밑바탕으로 받기')
      await expect(button('픽셀 손질 확정')).toHaveCount(0)
      await shot(page, '3-clash')
      // 밑바탕으로 받기 with every cell left on 내 칠 유지: the blue cell stays.
      await button('밑바탕으로 받기').click()
      await expect(clash).toHaveCount(0)
      expect(await cellOf(asset, (await touch.readDraft()).document, 6, 6)).toBe(BLUE)

      // 확정: 픽셀 손질 1판, and 게임에 보내기 opens.
      await expect(button('픽셀 손질 확정')).toBeEnabled()
      await button('픽셀 손질 확정').click()
      await expect(card('픽셀 손질')).toContainText('확정함 · 1판', { timeout: 30_000 })
      await expect(card('게임에 보내기')).toBeEnabled()
      await expect(card('게임에 보내기')).toContainText('손질 1판을 보낼 수 있음')
      await shot(page, '4-confirmed')
      // The painted cell is in the confirmed picture too.
      expect(await cellOf(asset, (await touch.latestVersion())!.document, 6, 6)).toBe(BLUE)
      // The send task opens with the confirmed picture selected.
      await openTaskSend(page)
      await expect(button('묶음 전체 보내기')).toBeEnabled()
      await shot(page, '4b-send')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

// 1차 리뷰 4·5: a new design under a painted 손질 작업본 asks first — keep the painted cells on the new picture, start over
// (after one more question with the painted cell count), or stay on the previous one. Painting and 확정 wait for it.
test('W74: 픽셀 손질 · 새 디자인이 오면 앞 판 선택', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w74-upstream-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset, image } = await spirit(lib.root)
    const app = await launch(temp, lib.root)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const action = page.getByRole('region', { name: '지금 할 일' })
      const line = page.locator('.task-compare-line')
      await button('정령').click()
      await expect(page.getByRole('region', { name: '정리 선택과 AI 추천' })).toBeVisible({ timeout: 60_000 })
      await button('직접 칠하기 · 편집기 열기').click()
      await expect(button('픽셀 손질로 돌아가기')).toBeVisible()
      const touch = await paintBlue(asset)
      await button('픽셀 손질로 돌아가기').click()
      await compareOn(page)
      await expect(line).toContainText('다른 칸 1개', { timeout: 30_000 })

      // A new design version carries a new pixel picture without the two dots (as 디자인 확정 would hand it over).
      const design = versionRef(asset, await new StageStore<PixelDocument>(asset, '01-design').commitVersion('human'))
      setPixel(image, 3, 3, null)
      setPixel(image, 6, 6, null)
      const replacement = pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png'))
      await savePixelHandoff(asset, { design, document: replacement, before: await new StageStore<PixelDocument>(asset, '02-pixel').readDraft() })
      await button('라이브러리').click()
      await button('정령').click()

      await expect(action).toContainText('앞의 일이 바뀌었습니다', { timeout: 30_000 })
      await compareOn(page)
      await expect(line).toContainText('지금 손질 작업본 · 앞 디자인에서 ↔ 새 디자인 · 게임 크기로 바꾼 그대로')
      await expect(button('고친 것 유지하며 다시 만들기')).toBeEnabled()
      await expect(button('이전 판 그대로')).toBeEnabled()
      await expect(button('직접 칠하기 · 편집기 열기')).toHaveCount(0)
      await expect(button('픽셀 손질 확정')).toHaveCount(0)
      await expect(page.getByRole('region', { name: '정리 선택과 AI 추천' })).toHaveCount(0)
      await shot(page, '5-upstream')

      // 처음부터 다시 asks once with the painted cell count; 그만두기 goes back to the three buttons.
      await button('처음부터 다시…').click()
      await expect(action).toContainText('직접 칠한 칸 1개가 새 작업본에 남지 않습니다')
      await expect(button('고친 1칸 버리고 처음부터 다시')).toBeVisible()
      await shot(page, '6-upstream-fresh')
      await button('그만두기').click()
      await expect(button('고친 것 유지하며 다시 만들기')).toBeVisible()

      // 고친 것 유지: the blue cell is painted again on the new picture, and the candidates come back.
      await button('고친 것 유지하며 다시 만들기').click()
      await expect(page.getByRole('region', { name: '정리 선택과 AI 추천' })).toBeVisible({ timeout: 60_000 })
      await expect(action).not.toContainText('앞의 일이 바뀌었습니다')
      await expect(button('직접 칠하기 · 편집기 열기')).toBeEnabled()
      const kept = (await touch.readDraft()).document
      const cells = (await layerGrid(kept, { blobs: asset.blobs }, kept.layers[0], kept.frames[0].id)).cells
      expect(cells[6 * kept.width + 6]).toBe(BLUE)
      expect(cells[3 * kept.width + 3]).toBeNull()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
