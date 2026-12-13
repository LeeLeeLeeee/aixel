import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { acceptPixelStage, appendDesignCandidates, confirmStage, createCharacter, openStage, pickCandidate, prepareStageRun } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { saveStageArtifacts } from '../../src/core/stages/state'
import { PIXEL_CHARACTER_BASE, type StageView } from '../../src/shared/stages'

const [DESIGN, PIXEL, CLEAN] = PIXEL_CHARACTER_BASE
const pythonPath = process.env.AIXEL_TEST_PYTHON
const red = '#a85246'
const draftHash = (stage: StageView): string => {
  if (!stage.draft) throw new Error('작업본이 없습니다.')
  return stage.draft.documentHash
}

test('정리 후보를 보고 바꾼 뒤 받아들이고, 이른 픽셀 판을 보다가 최신 판으로 넘긴다', async () => {
  test.skip(!pythonPath, 'AIXEL_TEST_PYTHON')
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-cleanup-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '정리 시험')
    const { asset } = await createCharacter(lib.root, { name: '정리 시험 소년', request: '소년', gameId: null })
    const target = (stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const image = blankImage(48, 48)
    for (let y = 19; y < 42; y++) for (let x = 14; x < 34; x++) setPixel(image, x, y, red)
    const [design] = await appendDesignCandidates(target(DESIGN), [{ bytes: encodePng(image), runId: 'design-run', tool: 'codex' }])
    await confirmStage(target(DESIGN), draftHash(await pickCandidate(target(DESIGN), design.id)))
    setPixel(image, 4, 7, red)
    const makeDocument = async () => pixelDocument(48, 48, [red], await asset.blobs.put(encodePng(image), 'png'))
    const prepared = await prepareStageRun({
      target: target(PIXEL), worker: { type: 'app', job: 'script', name: '픽셀' }, task: { kind: 'stage' }, seenDraftHash: null
    }, { pythonPath })
    await acceptPixelStage(prepared, { document: await makeDocument(), checks: [], proposals: [] }, 'pixel-run')
    await confirmStage(target(PIXEL), draftHash(await openStage(target(PIXEL))))
    const pixel = new StageStore<PixelDocument>(asset, PIXEL)
    const draft = await pixel.readDraft()
    if (!draft.origin) throw new Error('픽셀 작업본에 입력이 없습니다.')
    setPixel(image, 8, 7, red)
    const secondPixel = await makeDocument()
    await pixel.replaceDraft(secondPixel, 'human', draft.origin, draft)
    await saveStageArtifacts(prepared.ctx, secondPixel, { checks: [], proposals: [] })

    const userData = join(temp, 'user-data')
    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    const callsFile = join(temp, 'calls.jsonl')
    await Promise.all([mkdir(userData), mkdir(bin), writeFile(callsFile, '')])
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const fake = (mode: string) => writeFile(plan, JSON.stringify({ expectedModel: 'fake-review', cleanup: { mode, callsFile } }))
    await fake('ok')
    const codex = join(bin, 'codex')
    await writeFile(codex, `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
    await chmod(codex, 0o755)

    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, QUIET_WINDOW: '1', PATH: `${bin}:${process.env.PATH ?? ''}` } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const box = (label: string) => page.locator('.strip-box', { hasText: label })
    const recalc = button('정리 다시 계산')
    const accept = button('받아들이기')
    const picture = page.locator('.pic-area')
    const rightImage = () => picture.locator('.pic-upper img').getAttribute('src')
    const calls = () => readFile(callsFile, 'utf8')
    const clean = new StageStore<PixelDocument>(asset, CLEAN)

    await button('정리 시험 소년').click()
    await box('픽셀').click()
    await button('2판으로 확정').click()
    await expect(box('픽셀')).toContainText('2판 확정')
    await box('정리').click()
    await expect(page.getByText('확인할 후보가 있습니다', { exact: true })).toBeVisible()
    await expect(page.getByText('AI 판단 안 함', { exact: true })).toBeVisible()
    await expect(accept).toBeEnabled()
    const original = await rightImage()
    await page.getByRole('tab', { name: '처음부터 다시' }).click()
    await page.getByLabel('쓸 픽셀 판').selectOption('1')
    await page.getByLabel('AI 판단 받기').check()
    await page.getByLabel('모델', { exact: true }).fill('fake-review')
    await expect(page.getByText('지금 대기 중인 결과와 선택을 버리고 다시 계산합니다.')).toBeVisible()
    await expect(page.locator('.pic-tag-left').first()).toHaveText('픽셀 2판')
    expect(await rightImage()).toBe(original)
    expect(await calls()).toBe('')

    await recalc.click()
    await expect(page.locator('.pic-tag-left').first()).toHaveText('픽셀 1판')
    const options = page.getByRole('group', { name: '후보 1 선택' })
    await button('후보 1').click()
    await expect(page.getByText('몸에서 떨어진 점입니다.')).toBeVisible()
    await expect(options.getByRole('button', { name: '고침', exact: true })).toHaveAttribute('aria-pressed', 'true')
    const suggested = await rightImage()
    expect(suggested).not.toBe(original)
    await expect(picture.locator('.pic-cell-marks').first()).toBeVisible()
    await options.getByRole('button', { name: '그대로 둠', exact: true }).click()
    await expect(options.getByRole('button', { name: '그대로 둠', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await rightImage()).not.toBe(suggested)
    await button('AI 추천으로 되돌리기').click()
    await expect(options.getByRole('button', { name: '고침', exact: true })).toHaveAttribute('aria-pressed', 'true')
    expect(await rightImage()).toBe(suggested)
    await button('겹쳐 보기').click()
    await expect(page.getByRole('slider', { name: '위 그림' })).toBeVisible()
    await page.getByRole('slider', { name: '위 그림' }).fill('35')
    await expect(page.getByRole('slider', { name: '위 그림' })).toHaveAttribute('aria-valuetext', '35%')
    await button('밀어 보기').click()

    // Accept a manual choice and then confirm exactly that preview and its earlier source.
    await options.getByRole('button', { name: '그대로 둠', exact: true }).click()
    await expect(options.getByRole('button', { name: '그대로 둠', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await accept.click()
    await button('1판으로 확정').click()
    await expect(box('정리')).toContainText('1판 확정')
    const first = await clean.readVersion(1)
    const earlier = await pixel.readVersion(1)
    expect(first.inputs).toEqual([{ assetId: asset.meta.assetId, stageId: PIXEL, version: 1, hash: earlier.documentHash }])
    expect(first.document).toEqual(earlier.document)

    await fake('missing')
    await page.getByLabel('쓸 픽셀 판').selectOption('1')
    await recalc.click()
    await expect(page.getByText('AI 판단을 받지 못했습니다', { exact: true })).toBeVisible()
    await expect(accept).toBeEnabled()
    await expect(page.locator('.pic-tag-left').first()).toHaveText('픽셀 1판')
    await expect(page.getByText('정리 없이 넘기면 최신 픽셀 2판을 씁니다.')).toBeVisible()
    await button('정리 없이 넘기기').click()
    await expect(box('정리')).toContainText('2판 확정')
    const latest = await pixel.readVersion(2)
    const second = await clean.readVersion(2)
    expect(second.inputs).toEqual([{ assetId: asset.meta.assetId, stageId: PIXEL, version: 2, hash: latest.documentHash }])
    expect(second.document).toEqual(latest.document)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
