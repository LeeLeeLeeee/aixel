import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { pixelDocument } from '../../src/core/stages/pictures'
import { preparePose } from '../../src/core/stages/poseTaskWork'
import { rigLayer } from '../../src/core/stages/rigStages'
import { libraryPaths } from '../../src/core/library'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { colorsOf } from '../fixtures/rigCharacter'
import { button, lnFixture } from './w74LnFixture'
import { currentStage } from './w82Tabs'

const pythonPath = process.env.AIXEL_TEST_PYTHON

async function bodyFixture(root: string, camera: 'top-down' | 'quarter', base: 's' | 'se', name: string) {
  await writeJsonAtomic(join(libraryPaths.profiles(root), 'body.json'), {
    schemaVersion: 1, gameId: 'body', name: '몸 단계 시험', version: 1, view: 'top', camera,
    referenceHeight: 48, tileSize: null, palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(root, { name, request: name, gameId: 'body', partRig: 'biped', mannequin: true, directionSet: camera })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit = initialFit('humanoid', { azimuth: base === 's' ? 0 : 315, elevation: camera === 'quarter' ? 30 : 0 }, box)
  const image = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const doc = pixelDocument(64, 64, colorsOf(image), await asset.blobs.put(encodePng(image), 'png'))
  if (camera === 'quarter') doc.directions = { set: camera, base, drawn: {}, flip: {} }
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(doc, 'human')
  await touch.createDraft(doc, 'human')
  await touch.commitVersion('human')
  return { asset, target: { root, assetId: basename(asset.dir), taskId: 'pose' as const } }
}

const step = (page: Page, id: string) => page.locator(`.ws-map button[data-tab="${id}"]`)
const next = (page: Page) => page.locator('.ws-next')

test('B11 · 쿼터뷰 se 모형부터 부위 검토 지적을 넘기고 몸 판을 확정한다', async () => {
  test.skip(!pythonPath, '부위 계산 스크립트에 Pillow와 NumPy가 필요합니다')
  test.setTimeout(120_000)
  const f = await lnFixture('B11 쿼터뷰')
  try {
    const name = '쿼터 병정'
    const { asset, target } = await bodyFixture(f.library.root, 'quarter', 'se', name)
    // The stand-in reviewer reports one visible finding for the first group, twice.
    const cli = join(f.dir, 'record-cli.mjs')
    await writeFile(cli, (await readFile(cli, 'utf8')).replace('const plan = JSON.parse(process.env.FAKE_PLAN)', [
      "const fs = await import('node:fs/promises')",
      "const images = codex ? args.flatMap((arg, i) => arg === '-i' ? [args[i + 1]] : []) : args.filter(arg => arg.startsWith('Read(//')).map(arg => arg.slice('Read(/'.length, -1))",
      "const image = images.find(arg => /review-\\d+\\//.test(arg))",
      "if (image) {",
      "  const groups = JSON.parse(await fs.readFile((args.includes('-C') ? args[args.indexOf('-C') + 1] : process.cwd()) + '/look-groups.json', 'utf8'))",
      "  const problems = image.includes('/review-1/') ? [{part: groups[0][0], kind: '관절 겹침', pose: 'rest', severity: 'visible', note: '시험 지적'}] : []",
      "  const out = event => console.log(JSON.stringify(event))",
      "  const answer = JSON.stringify({problems})",
      "  if (codex) {",
      "    out({type: 'item.completed', item: {type: 'agent_message', text: answer}})",
      "    out({type: 'turn.completed'})",
      "  } else {",
      "    for (const file_path of images) {",
      "      out({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Read', id: file_path, input: {file_path}}]}})",
      "      out({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: file_path, content: [{type: 'image'}]}]}})",
      "    }",
      "    out({type: 'result', subtype: 'success', result: answer})",
      "  }",
      "  process.exit(0)",
      "}",
      "const plan = JSON.parse(process.env.FAKE_PLAN)"
    ].join('\n')))
    await f.run(async (page) => {
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await button(page, name).click()
      await step(page, 'blocks').click()
      await expect(currentStage(page)).toHaveText('모형')
      await expect(step(page, 'joints')).toHaveAttribute('data-locked', 'true')
      await expect(step(page, 'pose')).toHaveAttribute('data-locked', 'true')
      await page.locator('.ws-crumb-menu').filter({ hasText: '모형' }).click()
      await page.getByRole('menuitem', { name: '처음 모형 그대로 쓰기' }).click()
      await expect(currentStage(page)).toHaveText('관절', { timeout: 45_000 })
      await expect(step(page, 'blocks')).toContainText('끝')
      await button(page, '부위로').click({ timeout: 45_000 })
      await expect(currentStage(page)).toHaveText('부위')
      await expect(page.getByRole('group', { name: '부위 품질 검사' }).getByRole('button')).toHaveCount(7)
      await button(page, '부위 검토 · AI ▾').click()
      await button(page, /부위 검토 요청/).click()
      await expect(page.getByText(/시험 지적/).first()).toBeVisible({ timeout: 45_000 })
      await page.getByText(/시험 지적/).first().click()
      await page.getByLabel('지적을 넘어가는 까닭').fill('손으로 관절 겹침을 확인함')
      await button(page, '까닭 적고 넘기기').click()
      const stage = new StageStore<PixelDocument>(asset, PARTS)
      await expect.poll(() => readFile(join(stage.dir, 'look-accepted.json'), 'utf8').then(JSON.parse, () => [])).toEqual([
        { part: expect.any(String), kind: '관절 겹침', reason: '손으로 관절 겹침을 확인함' }
      ])
      await page.getByRole('dialog', { name: '부위 검토' }).getByRole('button', { name: '닫기' }).click()
      const confirm = button(page, '몸 확인하고 확정')
      await confirm.click()
      const reason = page.getByLabel('확정 까닭')
      const confirmed = step(page, 'pose').filter({ hasText: '끝 · 1판' })
      await expect(reason.or(confirmed)).toBeVisible()
      if (await reason.isVisible()) {
        await reason.fill('서 있는 몸과 부위 경계를 확인함')
        await confirm.click()
      }
      await expect(confirmed).toBeVisible({ timeout: 45_000 })
      for (const id of [MANNEQUIN_STAGE, JOINTS, PARTS]) {
        await expect.poll(async () => (await new StageStore<PixelDocument>(asset, id).latestVersion())?.version, { message: id }).toBe(1)
      }
      for (const id of ['blocks', 'joints', 'pose']) await expect(step(page, id)).toContainText('끝 · 1판', { timeout: 45_000 })
      expect((await readCharacterTasks(target)).graph.directionSet).toBe('quarter')
      expect((await new StageStore<PixelDocument>(asset, TOUCH).readDraft()).document.directions?.base).toBe('se')
    })
  } finally {
    await f.dispose()
  }
})

test('B11 · 탑뷰 s 울타리 다시 자르기가 같은 부위 작업본을 만든다', async () => {
  test.skip(!pythonPath, '부위 계산 스크립트에 Pillow와 NumPy가 필요합니다')
  const f = await lnFixture('B11 탑뷰')
  try {
    const name = '탑뷰 병정'
    const { asset, target } = await bodyFixture(f.library.root, 'top-down', 's', name)
    await preparePose(target, { kind: 'calculate', useInitialModel: true }, { pythonPath })
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const original = await parts.readDraft()
    await f.run(async (page) => {
      await button(page, name).click()
      await step(page, 'pose').click()
      await page.locator('summary').filter({ hasText: '울타리' }).click()
      await button(page, '울타리 그리기').click()
      const panel = page.locator('.ed-guide-panel')
      await panel.getByRole('button', { name: '사각형', exact: true }).click()
      const box = (await page.locator('.ed-hit').boundingBox())!
      await page.mouse.move(box.x + 2, box.y + 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width - 2, box.y + box.height - 2, { steps: 5 })
      await page.mouse.up()
      await expect.poll(async () => rigLayer((await parts.readDraft()).document)?.guides?.direction).toBe('s')
      const fenced = await parts.readDraft()
      const state = await readCharacterTasks(target)
      expect(state.pose?.guideHash).toBeTruthy()
      await preparePose(target, { kind: 'calculate', guideHash: state.pose?.guideHash }, { pythonPath })
      const expected = documentHash((await parts.readDraft()).document)
      expect(expected).not.toBe(documentHash(original.document))
      const applied = await parts.readDraft()
      await parts.replaceDraft(fenced.document, 'human', fenced.origin!, applied)
      await expect(next(page)).toHaveText('울타리로 다시 자르기')
      await next(page).click()
      await expect.poll(async () => documentHash((await parts.readDraft()).document), { timeout: 45_000 }).toBe(expected)
    })
  } finally {
    await f.dispose()
  }
})

test('B11 · 달이 사본의 확정 몸 세 칸에 끝 · 1판 표시', async () => {
  const source = process.env.AIXEL_B11_FIXTURE
  test.skip(!source, 'AIXEL_B11_FIXTURE에 달이 시험용 사본을 지정하세요')
  const f = await lnFixture('B11 달이', source)
  try {
    const view = await readCharacterTasks({ root: f.library.root, assetId: '3a9fd426-734e-4bc2-8a48-ec4ed113992f' })
    expect(view.pose?.status).toBe('confirmed')
    await f.run(async (page) => {
      await button(page, '달이').click()
      for (const id of ['blocks', 'joints', 'pose']) await expect(step(page, id)).toContainText('끝 · 1판', { timeout: 45_000 })
    })
  } finally {
    await f.dispose()
  }
})
