// M20 V2 동작 화면: 부위 리그가 없는 캐릭터는 기본 걷기가 없는 까닭과 「손질 단계로 가기」를 본다(6). 직접 설계 계획의 빈
// 자세 칸은 앱 글로 알리고, 주황 「동작 만들기」가 첫 화면에 보인다(8). AI 실행이 멈추면 파이썬 오류 원문은
// 「자세히」 아래로 접힌다(17). 「새 동작」을 열면 다른 동작의 밀린 일은 한 줄로 접힌다(7).
// AIXEL_E2E_SHOTS: 완료 기준 장면을 1440×900으로 찍는다.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, createCharacter, pickCandidate } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { toStageScreen } from './stageScreen'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots) await page.screenshot({ path: join(shots, `m20v2-${name}.png`) })
}

const RAW = "FileNotFoundError: [Errno 2] No such file or directory: '/private/tmp/aixel-test/work/out/candidate-1.png'"

async function riglessMotionCase(check: '단계' | '실패') {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m20v2-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const reference = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(reference, x, y, y < 15 ? '#ecb572' : '#5a88a8')
    const png = join(temp, '기준그림.png')
    await writeFile(png, encodePng(reference))
    const { assetId } = await importPicture(lib, png, { name: '인형' })
    await new StageStore(await openAsset(lib, assetId), '04-touch').commitVersion('human')
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    // The AI stops with a Python error of its own, a file path in it.
    await writeFile(join(temp, 'claude'), `#!/bin/sh\necho run >> '${join(temp, 'calls')}'\nprintf '%s\\n' "${RAW.replace(/"/g, '\\"')}" >&2\nexit 1\n`, { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, CLAUDE_CONFIG_DIR: join(temp, 'claude-config'), PATH: `${temp}${delimiter}${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'claude'))
      await page.getByRole('button', { name: '인형', exact: true }).click()
      // W74: the character opens on its task screen; the stage screen is under 「더 보기」.
      await toStageScreen(page)
      await page.getByRole('button', { name: '동작', exact: true }).click()

      // 6: why there is no 기본 걷기, and the way to the 손질 stage; 직접 설계 below as the other choice.
      const base = page.getByRole('region', { name: '기본 동작' })
      const setup = base.getByRole('button', { name: /^(모형 단계|부위 리그) 더하기로 가기$/ })
      await expect(setup).toBeEnabled()
      await expect(page.getByRole('heading', { name: '또는 직접 설계하기' })).toBeVisible()
      const baseBox = await base.boundingBox()
      const ownBox = await page.getByRole('form', { name: '동작 직접 설계하기' }).boundingBox()
      expect(baseBox && ownBox && baseBox.y < ownBox.y).toBe(true)
      await shot(page, '6-no-rig')
      if (check === '단계') {
        await setup.click()
        await expect(page.locator('.stage-title h1')).toHaveText('손질')
        await expect(page.getByRole('button', { name: '모형 단계 더하기' })).toBeVisible()
        await expect(page.getByRole('button', { name: /부위 리그 더하기/ })).toBeVisible()
        await expect(page.getByRole('button', { name: '픽셀 손질로 돌아가기', exact: true })).toHaveCount(0)
        await shot(page, '6-touch')
        return
      }

      // 8: a 자세 left empty is named by the app; the orange button shows without scrolling.
      await page.getByLabel('새 동작 이름').fill('걷기')
      await page.getByLabel('어떻게 움직이나요?').fill('앞으로 천천히 걷는다')
      await page.getByRole('button', { name: '계획 작성' }).click()
      const method = page.getByLabel('만드는 방법')
      await expect(method).toHaveValue('draw')
      await method.selectOption('hold')
      await expect(method).toHaveValue('hold')
      await method.selectOption('draw')
      await expect(page.getByLabel('컷 1 자세')).toHaveAttribute('placeholder', /^예: /)
      await page.getByLabel('컷 1 자세').fill('왼발을 내민다')
      await page.getByLabel('컷 2 자세').fill('발을 모은다')
      await page.getByLabel('컷 4 자세').fill('발을 모은다')
      const approve = page.getByRole('button', { name: '동작 만들기', exact: true })
      await expect(approve).toBeDisabled()
      await expect(approve).toHaveClass(/btn-primary/)
      await expect(page.getByLabel('컷 3 자세')).toHaveValue('')
      await expect(approve).toHaveAccessibleDescription('컷 3 · 자세 필요')
      await shot(page, '8-empty-pose')
      await approve.scrollIntoViewIfNeeded()
      const approveBox = await approve.boundingBox()
      expect(approveBox?.height).toBe(36)
      const whyBox = await page.locator('#motion-plan-why').boundingBox()
      expect(approveBox && whyBox && Math.max(approveBox.y + approveBox.height, whyBox.y + whyBox.height) <= 900).toBe(true)

      // 17: the run stops; the plain sentence shows and the Python words wait under 「자세히」.
      await page.getByLabel('컷 3 자세').fill('오른발을 내민다')
      await approve.click()
      const status = page.getByRole('region', { name: '동작 상태' })
      await expect(status.getByText('자세히')).toBeVisible({ timeout: 30000 })
      await expect(status.getByText(RAW)).toBeHidden()
      await shot(page, '17-run-stopped')
      await status.getByText('자세히').click()
      await expect(status.getByText(RAW)).toBeVisible()

      // On the picker the existing motion keeps its own row, and the raw error starts folded there too.
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 만들기', exact: true }).click()
      const todos = page.getByRole('region', { name: '할 일' })
      await expect(todos.getByRole('heading', { name: '지어 둔 동작에서 고칠 것' })).toBeVisible()
      const queued = todos.getByRole('listitem').filter({ hasText: '걷기' }).filter({ hasText: RAW })
      await expect(queued.getByRole('button', { name: '동작 열기' })).toBeVisible()
      const details = queued.locator('details').filter({ hasText: RAW })
      if (await details.getAttribute('open') !== null) await details.getByText('자세히').click()
      await expect(queued.getByText(RAW)).toBeHidden()
      await shot(page, '7-folded')
      await details.getByText('자세히').click()
      await expect(queued.getByText(RAW)).toBeVisible()
      await shot(page, '7-opened')

      // On the motion itself its row is the open one's again.
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: /걷기/ }).click()
      await expect(todos.getByText(/확정 전에 꼭 고칠 것 1묶음/)).toBeVisible()
      await expect(todos.getByText(/다른 동작과 단계에 밀린 일/)).toBeHidden()

      // A stop that is not a login one is sent again as the same request: a second AI run starts.
      await todos.getByRole('button', { name: '같은 요청 다시 보내기' }).click()
      await expect.poll(async () => (await readFile(join(temp, 'calls'), 'utf8')).trim().split('\n').length, { timeout: 30000 }).toBe(2)
      await expect(todos.getByText('다시 보낼 멈춘 실행을 찾지 못했습니다.')).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

test('M14 리그 없는 동작에서 손질 단계의 모형과 부위 리그 추가로 간다', () => riglessMotionCase('단계'))
test('M14 빈 자세 안내와 접힌 오류를 보고 밀린 일의 같은 요청을 다시 보낸다', () => riglessMotionCase('실패'))

// fix1 리뷰 3: a character started from a design opens on its task screen. From its 동작 화면, 「손질 단계로 가기」 must open
// the 손질 stage screen (where 「모형 단계 더하기」 is), not the 픽셀 손질 task screen again.
test('K01a · 디자인부터 만든 캐릭터: 동작 화면의 모형·부위 추가 단추는 손질 단계 화면을 연다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m20v2-design-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createCharacter(lib.root, { name: '정령', request: '작은 정령', gameId: null })
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const design = { ...target, stageId: '01-design' }
    const picture = blankImage(32, 32)
    for (let y = 8; y < 27; y++) for (let x = 11; x < 22; x++) setPixel(picture, x, y, y < 15 ? '#ecb572' : '#5a88a8')
    const [candidate] = await appendDesignCandidates(design, [{ bytes: encodePng(picture) }])
    await confirmStage(design, (await pickCandidate(design, candidate.id)).draft!.documentHash)
    // 픽셀, 정리 and 손질 confirmed in turn, each on the one before.
    const doc = pixelDocument(32, 32, ['#ecb572', '#5a88a8'], await asset.blobs.put(encodePng(picture), 'png'))
    let input = versionRef(asset, (await new StageStore<PixelDocument>(asset, '01-design').latestVersion())!)
    for (const stageId of ['02-pixel', '03-clean', '04-touch']) {
      const stage = new StageStore<PixelDocument>(asset, stageId)
      await stage.createDraft(doc, 'tool:test', { inputs: [input], startedFrom: input })
      input = versionRef(asset, await stage.commitVersion('human'))
    }
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '정령', exact: true }).click()
      await expect(page.locator('.task-screen')).toBeVisible()
      await page.getByRole('button', { name: /^동작 만들기 · 선택/ }).click()
      await page.getByRole('region', { name: '기본 동작' }).getByRole('button', { name: /^(모형 단계|부위 리그) 더하기로 가기$/ }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      await expect(page.locator('.task-screen')).toHaveCount(0)
      await expect(page.getByRole('button', { name: '모형 단계 더하기' })).toBeVisible()
      await page.getByRole('button', { name: '픽셀 손질로 돌아가기', exact: true }).click()
      await expect(page.getByRole('heading', { level: 1, name: '픽셀 손질', exact: true })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
