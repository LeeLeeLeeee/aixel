import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, appendDesignCandidates, confirmStage, openStage, pickCandidate, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'

// M20 V1 (사용성 3차 1, 3): the button to press now is in 「할 일」 up to 렌더 실행 and 게임에 보내기, and nothing is
// fixed at the bottom of the right column when there is nothing to confirm.
// 1. A 3D model, materials and light confirmed: the render stage's 「할 일」 holds an orange 「렌더 실행」.
// 2. A confirmed 손질 of a character: 「할 일」 holds an orange 「게임에 보내기」, and sending says where it went.
// 3. An item (no 「할 일」): 게임에 보내기 stays on its card at the bottom.
// AIXEL_E2E_SHOTS: save screenshots there.
async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.AIXEL_E2E_SHOTS
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) })
}

const DARK = '#14121a'
const RED = '#c0602e'

async function picture(dir: string, name: string): Promise<string> {
  const image = blankImage(64, 64)
  for (let y = 16; y < 64 - 1; y++) for (let x = 20; x < 44; x++) setPixel(image, x, y, x === 20 || x === 43 ? DARK : RED)
  const path = join(dir, `${name}.png`)
  await writeFile(path, encodePng(image))
  return path
}

const row = (page: Page, name: string) => page.locator('tr.asset-row', { hasText: name })
const pythonPath = process.env.AIXEL_TEST_PYTHON

function crate(size: number): Buffer {
  const image = blankImage(size, size)
  for (let y = 12; y < size - 6; y++) for (let x = 10; x < size - 10; x++) setPixel(image, x, y, x < 16 || y < 18 || x >= size - 16 || y >= size - 12 ? DARK : RED)
  return encodePng(image)
}

/** An item with its icon (05-item) confirmed, by the app's scripts as the app runs them; never sent. */
async function confirmedItem(root: string, temp: string): Promise<void> {
  const { asset } = await createKindAsset({ root, name: '상자', request: '나무 상자', gameId: null, settings: { kind: 'item', item: { size: 32, held: false, madeFor: null } } })
  const target = (stageId: string) => ({ root, assetId: asset.meta.assetId, stageId })
  const hash = async (stageId: string): Promise<string> => {
    const draft = (await openStage(target(stageId))).draft
    if (!draft) throw new Error(`${stageId}에 작업본이 없습니다`)
    return draft.documentHash
  }
  const [candidate] = await appendDesignCandidates(target('01-design'), [{ bytes: crate(96), runId: 'design-run', tool: 'codex' }])
  const picked = (await pickCandidate(target('01-design'), candidate.id)).draft
  if (!picked) throw new Error('시안을 고르지 못했습니다')
  await confirmStage(target('01-design'), picked.documentHash)
  for (const stageId of ['02-pixel', '03-clean', '04-touch', '05-item']) {
    if (stageId !== '04-touch') {
      const seen = (await openStage(target(stageId))).draft?.documentHash ?? null
      const prepared = await prepareStageRun({ target: target(stageId), worker: { type: 'app', job: 'script', name: '픽셀 변환' }, task: { kind: 'stage' }, seenDraftHash: seen }, { pythonPath })
      const out = join(temp, `run-${stageId}`)
      await mkdir(out)
      await acceptPixelStage(prepared, await runPixelStage(prepared, out), `${stageId}-run`)
    }
    await confirmStage(target(stageId), await hash(stageId))
  }
}

test('M20 V1: 렌더 실행 and 게임에 보내기 in 할 일, an item keeps its send card', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON: the item is made by the app\'s scripts')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m20v1-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    // 3D: model, materials and camera confirmed; no render yet.
    const fox = await importScene(lib, { file: resolve('tests/fixtures/m9-3d', 'Fox.glb'), name: '여우' })
    const model = new StageStore<SceneDocument>(fox, SCENE_STAGES.model)
    const start = await model.readDraft()
    const doc: SceneDocument = { ...start.document, model: { ...start.document.model, scale: 0.01 } }
    await model.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, start)
    await model.commitVersion('human')
    for (const stageId of [SCENE_STAGES.materials, SCENE_STAGES.camera]) {
      const store = new StageStore<SceneDocument>(fox, stageId)
      await store.createDraft(doc, 'human')
      await store.commitVersion('human')
    }
    // A character and an item, their 04 confirmed and never sent.
    const knight = await importPicture(lib, await picture(temp, 'knight'), { name: '기사', palette: [DARK, RED] })
    await new StageStore(await openAsset(lib, knight.assetId), '04-touch').commitVersion('human')
    await confirmedItem(lib.root, temp)
    const userData = join(temp, 'user-data')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath }))

    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await app.evaluate(({ shell }) => { shell.openPath = async () => '' })
      const next = page.locator('.todo-next')

      // ── 1. 렌더 단계 ──
      await row(page, '여우').getByRole('button', { name: '여우' }).click()
      await page.locator('.strip-box[title="렌더"]').click()
      await expect(page.locator('.stage-title h1')).toHaveText('렌더')
      const render = next.getByRole('button', { name: '렌더 실행', exact: true })
      await expect(render).toBeEnabled({ timeout: 15_000 })
      await expect(render).toHaveClass(/btn-primary/)
      await expect(page.locator('.character-todos')).not.toContainText('할 일은 끝났습니다')
      await expect(page.locator('.confirm-card')).toHaveCount(0)
      // The card keeps the choices; its own button gave way to the one above.
      const card = page.locator('.card', { hasText: '정지 세트 렌더' })
      await expect(card).toContainText('고른 뒤 위 할 일의 「렌더 실행」을 누릅니다.')
      await expect(card.getByRole('button', { name: '렌더 실행' })).toHaveCount(0)
      // 고른 곳 확대 waits for a check that points at a cell; a 3D stage has none.
      await expect(page.locator('.zoom-card')).toHaveCount(0)
      await shot(page, 'm20-1-render-start')
      await render.click()
      await expect(next).toContainText('스크립트 결과가 나왔습니다', { timeout: 60_000 })
      await shot(page, 'm20-1-render-result')

      // ── 2. 캐릭터 손질 확정 뒤 보내기 ──
      await page.getByRole('button', { name: '라이브러리' }).click()
      await row(page, '기사').getByRole('button', { name: '기사' }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      const send = next.getByRole('button', { name: '게임에 보내기', exact: true })
      await expect(send).toBeEnabled({ timeout: 15_000 })
      // 2판 2-3: a character with no confirmed motion gets 「동작 만들기」 as the orange button; sending stays possible.
      await expect(next.getByRole('button', { name: '동작 만들기', exact: true })).toHaveClass(/btn-primary/)
      await expect(send).not.toHaveClass(/btn-primary/)
      await expect(next).toContainText('확정한 동작이 아직 없습니다.')
      await expect(next).toContainText('1판을 게임에 보냅니다. 에셋 전체를 내보내기 폴더에 씁니다.')
      await expect(page.locator('.confirm-card')).toHaveCount(0)
      await expect(page.getByRole('button', { name: '게임에 보내기' })).toHaveCount(1)
      // 다시 요청 is not covered by anything fixed at the bottom: its button is the last thing in the column.
      const redo = page.getByRole('button', { name: /^(\S+(와 agy)?에 다시 요청|앱에서 다시 만들기)$/ })
      await redo.scrollIntoViewIfNeeded()
      await expect(redo).toBeInViewport({ ratio: 1 })
      await shot(page, 'm20-3-send-ready')
      await page.locator('.stage-side').evaluate((side) => { side.scrollTop = 0 })
      await send.click()
      await expect(next.getByRole('button', { name: '보냄', exact: true })).toBeDisabled({ timeout: 15_000 })
      await expect(next).toContainText('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요')
      await expect(next).toContainText('game-workbench에서 「aixel에서 가져오기」')
      await expect(next.getByRole('button', { name: '폴더 열기' })).toBeVisible()
      await shot(page, 'm20-3-sent')

      // ── 3. 아이템은 할 일이 없어 아래 카드에서 보낸다 ──
      await page.getByRole('button', { name: '라이브러리' }).click()
      await row(page, '상자').getByRole('button', { name: '상자' }).click()
      await page.locator('.strip-box[title="마무리"]').click()
      await expect(page.locator('.stage-title h1')).toHaveText('마무리')
      await expect(page.locator('.character-todos')).toHaveCount(0)
      const itemCard = page.locator('.confirm-card')
      const itemSend = itemCard.getByRole('button', { name: '게임에 보내기', exact: true })
      await expect(itemSend).toBeEnabled({ timeout: 15_000 })
      await shot(page, 'm20-3-item-send')
      await itemSend.click()
      await expect(itemCard.getByRole('button', { name: '보냄', exact: true })).toBeDisabled({ timeout: 15_000 })
      await expect(itemCard).toContainText('보냈습니다. game-workbench의 「aixel에서 가져오기」에서 설치하세요')
      // M47: 「폴더 열기」 sits on 「보냄」's row, not on a line of its own under the card.
      const sentBox = (await itemCard.getByRole('button', { name: '보냄', exact: true }).boundingBox())!
      const folderBox = (await itemCard.getByRole('button', { name: '폴더 열기', exact: true }).boundingBox())!
      expect(Math.abs(sentBox.y + sentBox.height / 2 - (folderBox.y + folderBox.height / 2))).toBeLessThan(4)
      await expect(itemCard).toContainText('aixel에서 가져오기')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
