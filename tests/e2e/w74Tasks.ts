import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore, type DraftOrigin } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'

// W74 화면 시험 다시 짜기 (디자인 고르기 D, 픽셀 손질 P): the app launch, the fake AI and the drawn characters the
// new task-screen checks share.
export const pythonPath = process.env.AIXEL_TEST_PYTHON
export { onboarding as ONBOARDING } from './taskFixture'
export const DESIGN_PICTURES = resolve('tests/fixtures/m2-design')
export const RED = '#c0602e'
export const BLUE = '#0044cc'

/** The test's own temporary folder (the fixture's), for the fake AI and other files. */
export const workDir = (fixture: { userData: string }): string => dirname(fixture.userData)

/**
 * Launches the app on `root` with its own settings folder `userData` (the test Python saved there); `env` adds to (and
 * wins over) the test env.
 */
export async function launchTaskApp(userData: string, root: string, env: Record<string, string> = {}, settings: object = {}): Promise<ElectronApplication> {
  await mkdir(userData, { recursive: true })
  await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, ...settings }))
  const { AIXEL_USER_DATA: _ignored, ...base } = process.env
  return electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...base, AIXEL_LIBRARY: root, ...env } })
}

export async function openPage(app: ElectronApplication, width = 1440, height = 900): Promise<Page> {
  const page = await app.firstWindow()
  await page.setViewportSize({ width, height })
  return page
}

export const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `w74t-${name}.png`) })
}

/** The colour of one cell of a pixel document's first layer and frame (null: clear). */
export async function cellOf(asset: AssetHandle, doc: PixelDocument, x: number, y: number): Promise<string | null> {
  return (await layerGrid(doc, { blobs: asset.blobs }, doc.layers[0], doc.frames[0].id)).cells[y * doc.width + x]
}

/** A red block; `dots` are extra red cells away from it (the cleanup finds them as 떨어진 점). */
export function spiritImage(dots: [number, number][] = []) {
  const image = blankImage(48, 48)
  for (let y = 19; y < 42; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, RED)
  for (const [x, y] of dots) setPixel(image, x, y, RED)
  return image
}

/**
 * 정령 (as pixelTask.spec): a confirmed design and a pixel draft with two stray dots, the way 디자인 확정 hands one over.
 * The 픽셀 손질 task opens on it.
 */
export async function spirit(root: string, name = '정령', body?: 'biped') {
  const { asset } = await createCharacter(root, { name, request: '작은 정령', gameId: null, partRig: body, mannequin: !!body })
  const design = { root, assetId: asset.meta.assetId, stageId: '01-design' }
  const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(spiritImage()) }])
  await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
  const image = spiritImage([[3, 3], [6, 6]])
  const designRef = versionRef(asset, (await new StageStore<PixelDocument>(asset, '01-design').latestVersion())!)
  const origin: DraftOrigin = { inputs: [designRef], startedFrom: designRef }
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(48, 48, [RED, BLUE], await asset.blobs.put(encodePng(image), 'png')), 'human', origin)
  return { asset, image, target: (stageId: string) => ({ root, assetId: asset.meta.assetId, stageId }) }
}

export const touchWorkspace = (page: Page) => page.locator('[data-workspace-touch]')

/** Open the cleanup panel once the candidates have been computed. */
export async function pixelReady(page: Page): Promise<void> {
  const review = page.getByRole('region', { name: '정리 선택과 AI 추천' })
  if (!await review.isVisible()) {
    const workspace = touchWorkspace(page)
    const open = workspace.getByRole('button', { name: '정리 후보 · AI', exact: true })
      .or(workspace.getByRole('button', { name: '정리 후보', exact: true }))
    await expect(open).toBeVisible({ timeout: 60_000 })
    await open.click()
  }
  await expect(review).toBeVisible()
}

export const pictureTools = (page: Page) => page.getByRole('toolbar', { name: '그림 도구' })

export async function compareOn(page: Page): Promise<void> {
  await pictureTools(page).getByRole('button', { name: '밀어 보기', exact: true }).click()
}

export async function touchSplit(page: Page, mode: 'split' | '1x' = 'split'): Promise<void> {
  const tools = pictureTools(page)
  await tools.getByRole('button', { name: /^견줄 그림 ·/ }).click()
  await tools.getByRole('combobox', { name: '다른 비교 방식' }).selectOption(mode)
  await page.keyboard.press('Escape')
}
