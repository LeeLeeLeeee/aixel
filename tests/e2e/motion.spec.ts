import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('plans and accepts a motion, then opens the cut-specific request from the editor', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-motion-'))
  try {
    registerBuiltinMethods()
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const reference = blankImage(32, 32)
    for (let y = 8; y < 27; y++) {
      for (let x = 11; x < 22; x++) {
        const color = y < 15 ? '#ecb572' : x < 18 ? '#5a88a8' : '#294563'
        if (y < 24 || x < 15 || x > 18) setPixel(reference, x, y, color)
      }
    }
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(reference))
    const { assetId } = await importPicture(lib, png, { name: '인형' })
    const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
    await stage.commitVersion('human')
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const reviewCalls = join(temp, 'review-calls.txt')
    const reviewLoggedOut = join(temp, 'review-logged-out')
    const account = join(temp, 'claude-config')
    const reviewResult = JSON.stringify({
      type: 'result', subtype: 'success',
      result: JSON.stringify({ requested: true, natural: true, summary: '요청대로 보입니다.', issues: [] })
    })
    // A picture-only review opens each picture it may read (its Read(/<path>) rules) before answering.
    await writeFile(join(temp, 'claude'), `#!/bin/sh
if [ -f "$AIXEL_TEST_REVIEW_LOGGED_OUT" ]; then
  printf 'Not logged in. Please run /login\\n' >&2
  exit 1
fi
printf '%s\\n' "$$" >> "$AIXEL_TEST_REVIEW_CALLS"
n=0
for a in "$@"; do
  case "$a" in
    'Read(//'*')')
      f=\${a#Read(/}; f=\${f%)}; n=$((n + 1))
      printf '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"r%s","name":"Read","input":{"file_path":"%s"}}]}}\\n' "$n" "$f"
      printf '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"r%s","content":[{"type":"image"}]}]}}\\n' "$n" ;;
  esac
done
printf '%s\\n' '${reviewResult}'
`, { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: {
        ...process.env, AIXEL_LIBRARY: lib.root, CLAUDE_CONFIG_DIR: account, AIXEL_TEST_REVIEW_CALLS: reviewCalls,
        AIXEL_TEST_REVIEW_LOGGED_OUT: reviewLoggedOut, PATH: `${temp}${delimiter}${process.env.PATH ?? ''}`
      }
    })
    try {
      expect(await realpath(await app.evaluate(({ app }) => app.getPath('userData')))).toBe(await realpath(userData))
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'claude'))
      await page.getByRole('button', { name: '인형', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).click()
      await page.getByLabel('새 동작 이름').fill('가볍게 뛰기')
      await page.getByLabel('어떻게 움직이나요?').fill('한 칸씩 올라갔다 제자리로 내려옵니다.')
      // M15c: 컷 수 is picked from chips; 3 is typed after 「직접 적기」.
      const cuts = page.getByRole('group', { name: '컷 수' })
      await cuts.getByRole('button', { name: '직접 적기' }).click()
      await cuts.getByLabel('컷 수 직접 적기').fill('3')
      await cuts.getByLabel('컷 수 직접 적기').press('Enter')
      await expect(cuts).toContainText('3컷')
      if (shots) await page.screenshot({ path: join(shots, '1-motion-request.png') })
      await page.getByRole('button', { name: '계획 작성' }).click()
      await page.getByLabel('만드는 방법').selectOption('hold')
      await page.getByLabel('컷 1 자세').fill('발을 바닥에 댑니다')
      await page.getByLabel('컷 2 자세').fill('몸을 위로 올립니다')
      // M15c: cut 2 is moved on the base picture: two cells up with the arrow keys, then the 아래 행 line dragged to 16.
      const hold = page.getByRole('group', { name: '컷 옮기기' })
      await hold.getByRole('group', { name: '맞출 컷' }).getByRole('button', { name: '컷 2' }).click()
      const pad = hold.getByLabel('컷 2 옮기기 그림')
      await pad.focus()
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('ArrowUp')
      const padBox = await pad.boundingBox()
      if (!padBox) throw new Error('no pad')
      const zoom = Number(await pad.getAttribute('data-zoom'))
      const last = Number(await pad.getAttribute('data-last'))
      const lineX = padBox.x + padBox.width / 2
      await page.mouse.move(lineX, padBox.y + (last + 1) * zoom)
      await page.mouse.down()
      await page.mouse.move(lineX, padBox.y + 17 * zoom, { steps: 4 })
      await page.mouse.up()
      await expect(page.locator('.motion-plan tbody tr').nth(1)).toContainText('위 2칸 · 0행부터 16행까지')
      // M15c 리뷰 2: with cut 3 moved down, the 아래 행 line stops before the moved rows would cover the floor, and one
      // press takes the whole drag back.
      await hold.getByRole('group', { name: '맞출 컷' }).getByRole('button', { name: '컷 3' }).click()
      const pad3 = hold.getByLabel('컷 3 옮기기 그림')
      await pad3.focus()
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      const floor = Number(await pad3.getAttribute('data-floor'))
      const last3 = Number(await pad3.getAttribute('data-last'))
      await page.mouse.move(lineX, padBox.y + (last3 + 1) * zoom)
      await page.mouse.down()
      await page.mouse.move(lineX, padBox.y + floor * zoom, { steps: 6 })
      await page.mouse.up()
      await expect(hold.locator('.why-slot')).toHaveText('이 행까지 옮기면 바닥 줄을 덮어 여기서 멈춥니다')
      const stopped = Number(await pad3.getAttribute('data-last'))
      expect(stopped).toBeGreaterThan(last3)
      expect(stopped).toBeLessThan(floor - 1)
      // An arrow move after the drag is not taken back with it: the button waits until the cut is as the drag left it.
      const undoDrag = hold.getByRole('button', { name: '방금 끌기 되돌리기' })
      await expect(undoDrag).toBeEnabled()
      await pad3.focus()
      await page.keyboard.press('ArrowLeft')
      await expect(undoDrag).toBeDisabled()
      await page.keyboard.press('ArrowRight')
      await expect(undoDrag).toBeEnabled()
      await undoDrag.click()
      await expect(page.locator('.motion-plan tbody tr').nth(2)).toContainText('아래 2칸 · 0행부터 허리까지(기본)')
      await hold.getByRole('button', { name: '제자리로' }).click()
      await expect(page.locator('.motion-plan tbody tr').nth(2)).toContainText('그대로 · 0행부터 허리까지(기본)')
      await page.getByLabel('컷 3 자세').fill('원래 높이로 돌아옵니다')
      if (shots) await page.screenshot({ path: join(shots, '2-motion-plan.png') })
      await page.getByRole('button', { name: '계획 승인하고 컷 만들기' }).click()
      const accept = page.getByRole('button', { name: '받아들이기' })
      await expect(accept).toBeEnabled({ timeout: 20000 })
      if (shots) await page.screenshot({ path: join(shots, '3-motion-result.png') })
      await accept.click()
      await expect(page.getByRole('button', { name: '동작 확정' })).toBeDisabled()
      await page.getByRole('button', { name: 'Claude에게 검토 요청' }).click()
      await expect(page.getByText('자동으로 묶은 같은 지적', { exact: false })).toBeVisible({ timeout: 20000 })
      expect(new Set((await readFile(reviewCalls, 'utf8')).trim().split('\n')).size).toBe(2)
      await expect(page.getByRole('button', { name: '동작 확정' })).toBeEnabled()
      await writeFile(reviewLoggedOut, '')
      await page.getByRole('button', { name: 'Claude에게 검토 요청' }).click()
      const status = page.getByRole('region', { name: '동작 상태' })
      await expect(status).toContainText('Not logged in')
      await expect(status).toContainText(account)
      await expect(status).toContainText('CLAUDE_CONFIG_DIR을 이 폴더로 지정하고')
      await expect(page.getByRole('button', { name: '동작 확정' })).toBeEnabled()
      await page.getByRole('button', { name: '동작 확정' }).click()
      await expect(page.getByText('가볍게 뛰기 1판을 확정했습니다.')).toBeVisible()
      await expect(page.getByRole('heading', { name: '게임으로 보내기' })).toHaveCount(0)
      await page.getByRole('button', { name: '단계 화면으로 가기' }).click()
      await page.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      await expect(page.getByRole('button', { name: '폴더 열기' })).toBeVisible()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: /^가볍게 뛰기/ }).click()
      await page.getByRole('button', { name: '편집기에서 손질' }).click()
      await expect(page.locator('.ed-tl-title')).toContainText('가볍게 뛰기 · 3컷')
      await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
      await page.getByRole('checkbox', { name: '컷 2 고르기' }).check()
      await page.getByRole('button', { name: '고른 컷만 다시 요청' }).click()
      await expect(page.getByRole('heading', { name: '정한 컷만 다시' })).toBeVisible()
      await expect(page.getByText('고른 컷 2', { exact: true })).toBeVisible()
      const redo = page.getByRole('button', { name: '고른 컷 다시 요청' })
      const review = page.getByRole('heading', { name: '그림 검토' })
      const model = page.getByLabel('모델', { exact: true })
      await expect(model).toBeEnabled()
      await expect(redo).toBeDisabled()
      await expect(page.getByText('고칠 곳과 이유를 적어 주세요.')).toBeVisible()
      const toolBox = (await page.getByRole('combobox', { name: '실행할 AI', exact: true }).boundingBox())!
      const accountBox = (await page.getByRole('combobox', { name: '계정', exact: true }).boundingBox())!
      const modelBox = (await model.boundingBox())!
      const redoBox = (await redo.boundingBox())!
      const reviewBox = await review.boundingBox()
      expect(accountBox.y).toBe(toolBox.y)
      expect(modelBox.y).toBe(toolBox.y)
      expect(accountBox.x).toBeGreaterThan(toolBox.x)
      expect(modelBox.x).toBeGreaterThan(accountBox.x)
      expect(redoBox.y).toBeGreaterThan(modelBox.y + modelBox.height)
      if (shots) await page.screenshot({ path: join(shots, '4-motion-redo-blocked.png') })
      await page.getByLabel('고칠 곳과 이유').fill('두 번째 컷에서 발이 더 높이 들리게 해 주세요.')
      await expect(redo).toBeEnabled()
      await expect(page.getByText('고칠 곳과 이유를 적어 주세요.')).toBeHidden()
      expect(await redo.boundingBox()).toEqual(redoBox)
      expect(await review.boundingBox()).toEqual(reviewBox)
      await model.fill('잘못된 모델')
      await expect(redo).toBeDisabled()
      await expect(page.getByText('모델 이름에는 띄어쓰기를 넣을 수 없습니다')).toBeVisible()
      expect(await redo.boundingBox()).toEqual(redoBox)
      expect(await review.boundingBox()).toEqual(reviewBox)
      await model.clear()
      await expect(redo).toBeEnabled()
      if (shots) await page.screenshot({ path: join(shots, '4-motion-redo.png') })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
