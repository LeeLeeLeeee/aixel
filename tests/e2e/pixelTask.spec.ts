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
import { versionRef } from '../../src/core/stages/state'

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

test('W74: 픽셀 손질 · 후보 고르기, 직접 칠하기 왕복, 겹친 칸, 확정', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the candidates are the app\'s cleanup script')
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w74-pixel-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createCharacter(lib.root, { name: '정령', request: '작은 정령', gameId: null })
    const design = { root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }
    const image = blankImage(48, 48)
    for (let y = 19; y < 42; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, RED)
    const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(image) }])
    await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
    // Two stray dots in the pixel draft: two candidates.
    setPixel(image, 3, 3, RED)
    setPixel(image, 6, 6, RED)
    const designRef = versionRef(asset, (await new StageStore<PixelDocument>(asset, '01-design').latestVersion())!)
    const origin: DraftOrigin = { inputs: [designRef], startedFrom: designRef }
    await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png')), 'human', origin)

    // A biped with its model and parts: three tasks, 자세 확인 locked until 픽셀 손질 is confirmed.
    await createCharacter(lib.root, { name: '사람', request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true })
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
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

      // 직접 칠하기 opens the 손질 editor and comes back to this task.
      await button('직접 칠하기 · 편집기 열기').click()
      await expect(button('단계 화면으로')).toBeVisible()
      // The person paints the second dot blue (as the editor would save it).
      const touch = new StageStore<PixelDocument>(asset, '04-touch')
      const drawn = await touch.readDraft()
      const paint: CellsChange = {
        type: 'cells', layerId: drawn.document.layers[0].id, frameId: drawn.document.frames[0].id,
        cells: [{ x: 6, y: 6, before: RED, after: BLUE }]
      }
      await touch.saveEdit({ author: 'human', baseHash: documentHash(drawn.document), changes: [paint] })
      await button('단계 화면으로').click()
      await expect(page.locator('.task-head h1')).toHaveText('픽셀 손질')
      await expect(line).toContainText('다른 칸 1개', { timeout: 30_000 })

      // Fixing the dot the person painted asks first: 겹친 칸, and 확정 waits.
      await button(/^떨어진 점 2개/).click()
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
      const kept = (await touch.readDraft()).document
      const cells = (await layerGrid(kept, { blobs: asset.blobs }, kept.layers[0], kept.frames[0].id)).cells
      expect(cells[6 * kept.width + 6]).toBe(BLUE)

      // 확정: 픽셀 손질 1판, and 게임에 보내기 opens.
      await expect(button('픽셀 손질 확정')).toBeEnabled()
      await button('픽셀 손질 확정').click()
      await expect(card('픽셀 손질')).toContainText('확정함 · 1판', { timeout: 30_000 })
      await expect(card('게임에 보내기')).toBeEnabled()
      await expect(card('게임에 보내기')).toContainText('손질 1판을 보낼 수 있음')
      await shot(page, '4-confirmed')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
