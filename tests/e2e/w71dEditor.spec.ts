import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import type { RunWorker } from '../../src/shared/runs'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'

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

test('W71 편집기: 자세 손잡이 → 「자세가 바뀜」 → 「이 자세로 다시 그리기」 보내기 창 → 받으면 칩이 「그림」', async () => {
  test.setTimeout(600_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w71d-'))
  try {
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

    const userData = join(temp, 'user')
    const bin = join(temp, 'bin')
    await mkdir(userData)
    await mkdir(bin)
    await writeFile(join(bin, 'codex'), drawPoseSheet)
    await chmod(join(bin, 'codex'), 0o755)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH}` }
    })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      const tabs = page.getByRole('navigation', { name: '동작 목록' })
      await tabs.getByRole('button', { name: /^걷기(?: |$)/ }).first().click()
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()

      // 4-1: the 「그린 컷」 is drawn on; the 자세 그림 stays hidden and its eye is refused.
      const cut = page.locator('.ed-tl-cutbox').first()
      const chip = cut.locator('.ed-tl-chip')
      await expect(chip).toHaveText(/^(그림|기준 그대로)$/, { timeout: 60_000 })
      const line = page.locator('.ed-tl-chipline')
      const firstWords = await chip.textContent()
      const layers = page.locator('.ed-layers')
      await expect(layers).toContainText('자세 그림')
      await expect(layers).toContainText('그린 컷')
      const overlay = page.locator('section').filter({ has: page.getByRole('heading', { name: '겹쳐 보기' }) })
      await expect(overlay.getByRole('button', { name: '자세 그림 보기' })).toHaveAttribute('aria-pressed', 'false')

      // Turning the head on cut 1 builds the 자세 그림 again and marks the cut; the AI is not asked.
      const before = (await stage.readDraft()).history.done.length
      const posePanel = page.locator('section').filter({ has: page.getByRole('heading', { name: '이 컷의 자세' }) })
      await posePanel.locator('dt[title="head"] + dd button').click()
      await expect(overlay.getByRole('button', { name: '자세 그림 보기' })).toHaveAttribute('aria-pressed', 'true')
      const turn = page.locator('.ed-rig-handle-turn:enabled')
      await expect(turn).toBeVisible()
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
      await page.mouse.up()
      await page.keyboard.up('Shift')
      await expect.poll(async () => (await stage.readDraft()).history.done.length, { timeout: 60_000 }).toBe(before + 1)
      await expect(chip).toContainText('자세가 바뀜')
      await expect(line).toContainText('자세가 바뀜')
      expect(firstWords).not.toContain('자세가 바뀜')

      // 「이 자세로 다시 그리기」 opens the send box with this cut; only 「다시 요청」 sends it.
      await posePanel.getByRole('button', { name: '이 자세로 다시 그리기' }).click()
      const box = page.getByRole('dialog', { name: 'AI에게 다시 요청' })
      await expect(box).toContainText('고른 컷을 AI가 자세 그림을 보고 다시 그립니다')
      await expect(box).toContainText('범위: 다시 그릴 컷 1')
      await box.getByLabel('고칠 까닭 (적으면 AI에게 함께 보냅니다)').fill('머리를 숙인 자세로 다시 그려 주세요.')
      const send = box.getByRole('button', { name: '다시 요청' })
      await expect(send).toBeEnabled({ timeout: 30_000 })
      await send.click()
      await expect(page.locator('.ed-msg')).toContainText('컷 1 다시 그리기를 보냈습니다', { timeout: 30_000 })

      // The result is taken on the motion screen; back in the editor the cut is 「그림」 with no marks.
      await page.getByRole('button', { name: '단계 화면으로', exact: true }).click()
      const result = page.locator('section.motion-card').filter({ has: page.getByRole('heading', { name: '실행 결과', exact: true }) })
      const accept = result.getByRole('button', { name: '받아들이기' })
      await expect(accept).toBeEnabled({ timeout: 180_000 })
      await accept.click()
      await expect(result).toHaveCount(0)
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
      await expect(page.locator('.ed-tl-cutbox').first().locator('.ed-tl-chip')).toHaveText('그림', { timeout: 60_000 })
      const view = await openMotion({ ...target, stageId })
      expect(view.frames[0].drawn).toMatchObject({ state: 'drawn', handEdited: false, poseChanged: false })
      if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'w71d-editor.png') })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
