import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { quarterBiped } from '../fixtures/quarterBiped'
import { confirmTestFit, seedTouch } from '../fixtures/rigCharacter'
import { button, lnFixture } from './w74LnFixture'
import { openTaskMotion, toTaskScreen } from './stageScreen'
import { expectStepStatus, openStage } from './w82Tabs'
import { tallCopy } from './w81AssetFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const python = process.env.AIXEL_TEST_PYTHON
const shot = (page: Page, name: string) => {
  const file = '04-' + name + '.png'
  const dir = process.env.W97_WALK_SHOTS
  return page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
}

async function fakeBlockReplies(root: string, pythonPath: string) {
  const dir = dirname(root)
  const mode = join(dir, 'walk04-answer-mode')
  const script = join(dir, 'walk04-answer.py')
  await writeFile(script, `import json, sys
job = json.load(open('input.json'))
reply = json.load(open('proposal.json'))
if open(sys.argv[1]).read() == 'outside':
    reply['answer']['joints'][0]['point'] = {'x': 0, 'y': 0}
def cells(spans):
    return [(y, x) for y, lo, hi in spans for x in range(lo, hi + 1)]
if reply['transfers']:
    pictures = {p['direction']: p for p in job['pictures']}
    base = [(y, x, b['id']) for b in pictures[job['base']]['blocks'] for y, x in cells(b['spans'])]
    for transfer in reply['transfers']:
        blocks = {}
        for y, x in cells(pictures[transfer['direction']]['ink']):
            block = min(base, key=lambda p: (p[0] - y)**2 + (p[1] - x)**2)[2]
            blocks.setdefault(block, []).append([y, x, x])
        transfer['blocks'] = [{'blockId': b, 'spans': spans} for b, spans in blocks.items()]
json.dump(reply, open('result.json', 'w'))
`)
  for (const tool of ['codex', 'claude']) {
    const path = join(dir, 'bin', tool)
    const old = await readFile(path, 'utf8')
    await writeFile(path, old.replace('#!/bin/sh\n', `#!/bin/sh
if [ -f proposal.json ]; then
  cat >/dev/null
  "${pythonPath}" "${script}" "${mode}" || exit 4
  echo '{"type":"turn.completed"}'
  exit 0
fi
`))
  }
  return (answer: 'outside' | 'ok') => writeFile(mode, answer)
}

test('W97 04 덩어리와 마네킹으로 몸의 초안 만들기', async () => {
  test.skip(!python, '덩어리·모형 계산에 Python 필요')
  test.setTimeout(210_000)
  const fixture = await lnFixture('W97 04 덩어리와 모형')
  try {
    const lib = fixture.library
    const { root } = lib
    const { asset: blockAsset } = await createCharacter(root, {
      name: '토리 · 덩어리', request: '덩어리부터 나누는 토리', gameId: null, partRig: 'biped', mannequin: true
    })
    const target = { root, assetId: blockAsset.meta.assetId }
    const setAnswer = await fakeBlockReplies(root, python!)
    const quarter = await quarterBiped(lib, python!)
    const { asset: modelAsset } = await createCharacter(root, {
      name: '토리 · 모형 맞추기', request: '모형으로 시작하는 토리', gameId: null, partRig: 'biped', mannequin: true
    })
    const box = blankImage(64, 64)
    for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
    const fit = initialFit('humanoid', { azimuth: 270, elevation: 0 }, box)
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    await seedTouch(blockAsset, guideImage(quarter.fit, quarter.fit.rest, box.width, box.height, { joints: false }))
    await confirmTestFit(blockAsset, quarter.fit)
    await seedTouch(modelAsset, picture)

    await fixture.run(async (page) => {
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      const control = (name: string | RegExp) => button(page, name)
      const tools = page.getByRole('navigation', { name: '도구' })
      const block = (name: string) => page.getByRole('group', { name: '덩어리 목록' }).getByRole('button').filter({ hasText: new RegExp('^' + name) })
      const state = page.locator('.ws-state')
      const expectBlocksDraft = async (picture: string) => {
        await page.locator('.ws-task').click()
        const row = page.getByRole('menu', { name: '단계' }).getByRole('menuitem', { name: /^덩어리(?:\s|$)/ })
        await expect.soft(row).toContainText('작업본')
        await shot(page, picture)
        await page.keyboard.press('Escape')
      }
      const view = (assetId: string) => page.evaluate(async (t) => {
        const result = await window.aixelBlocks.open(t)
        if (!result.ok) throw new Error(result.error)
        return result.value
      }, { root, assetId })
      const drag = async (width: number, x0: number, y0: number, x1: number, y1: number) => {
        const bounds = (await page.locator('.bk-picture').boundingBox())!
        const cell = bounds.width / width
        const move = (x: number, y: number) => page.mouse.move(bounds.x + (x + .5) * cell, bounds.y + (y + .5) * cell, { steps: 3 })
        await move(x0, y0)
        await page.mouse.down()
        await move(x1, y1)
        await page.mouse.up()
      }
      const paint = async (assetId: string) => {
        const data = await view(assetId)
        const d = data.directions.find((direction) => direction.direction === data.base)!
        const xs = d.ink.map((cell) => cell % d.width)
        const ys = d.ink.map((cell) => Math.floor(cell / d.width))
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
        const head = y0 + Math.round((y1 - y0) * .3)
        const leg = y0 + Math.round((y1 - y0) * .62)
        const left = x0 + Math.round((x1 - x0) * .25)
        const right = x1 - Math.round((x1 - x0) * .25)
        const middle = Math.round((x0 + x1) / 2)
        await tools.getByRole('button', { name: '사각형 덩어리' }).click()
        for (const [name, a, b, c, e] of [
          ['머리', x0, y0, x1, head], ['몸통', left + 1, head + 1, right - 1, leg],
          ['오른팔', x0, head + 1, left, leg], ['왼팔', right, head + 1, x1, leg],
          ['오른다리', x0, leg + 1, middle - 1, y1], ['왼다리', middle, leg + 1, x1, y1]
        ] as const) {
          await block(name).click()
          await drag(d.width, a, b, c, e)
        }
        return d
      }

      await test.step('「덩어리」 → 「덩어리 확인」 → 「빈 곳 보기」', async () => {
        await control('토리 · 덩어리').first().click()
        await expect(page.locator('.ws-tabs')).toBeVisible()
        await openStage(page, '덩어리')
        const d = await paint(target.assetId)
        const cell = d.ink[Math.floor(d.ink.length / 2)]
        await tools.getByRole('button', { name: '덩어리 지우기 · 덩어리 없음으로' }).click()
        await drag(d.width, cell % d.width, Math.floor(cell / d.width), cell % d.width, Math.floor(cell / d.width))
        await control('덩어리 확인').click()
        await expect(state).toHaveText(/빈 곳 [1-9]\d*픽셀/)
        await control('빈 곳 보기').click()
        await expect(control('가까운 덩어리로 채우기')).toBeVisible()
        await shot(page, '01-빈-곳')
        await control('가까운 덩어리로 채우기').click()
        await control('덩어리 확인').click()
        await expect(control('관절·부위 요청 · AI')).toBeEnabled()
      })

      await test.step('「관절·부위 요청」 → 「관절」 또는 「부위」 → 「받기」', async () => {
        const checks = page.getByRole('region', { name: '덩어리', exact: true })
        await setAnswer('outside')
        await control('관절·부위 요청 · AI').click()
        await expect(control('받기')).toBeDisabled({ timeout: 60_000 })
        await expect(checks).toContainText('덩어리 밖 관절1')
        await control('덩어리 고치기').click()
        await setAnswer('ok')
        await control('관절·부위 요청 · AI').click()
        await expect(control('받기')).toBeEnabled({ timeout: 60_000 })
        await expect(checks).toContainText('덩어리 밖 관절0')
        const bar = page.getByRole('toolbar', { name: '단계와 도구 값' })
        await bar.getByRole('button', { name: '부위', exact: true }).click()
        await expect(bar.getByRole('button', { name: '부위', exact: true })).toHaveAttribute('aria-pressed', 'true')
        await shot(page, '02-관절과-부위-후보')
        await control('받기').click()
        const recut = control('새로 자르기')
        const joint = page.getByRole('rowheader', { name: '목 밑', exact: true })
        await expect(recut.or(joint)).toBeVisible({ timeout: 60_000 })
        const recutting = await recut.isVisible()
        if (recutting) await recut.click()
        const discard = control(/^새로 자르기 · .+ 버림$/)
        await expect(discard.or(joint)).toBeVisible({ timeout: 60_000 })
        if (await discard.isVisible()) await discard.click()
        await expect(joint).toBeVisible({ timeout: 60_000 })
        if (recutting) await expect(page.locator('.ws-state')).toHaveText('부위 새로 자름 · 관절에서 확인')
        expect((await view(target.assetId)).accepted).toBe(true)
        await expectStepStatus(page, '덩어리', '끝')
        await openStage(page, /^덩어리$/)
        const saved = await view(target.assetId)
        const d = saved.directions.find((direction) => direction.direction === saved.base)!
        const cell = d.ink.find((i) => d.check.owners[i] != null)!
        expect(cell).toBeDefined()
        await tools.getByRole('button', { name: '덩어리 지우기 · 덩어리 없음으로' }).click()
        await drag(d.width, cell % d.width, Math.floor(cell / d.width), cell % d.width, Math.floor(cell / d.width))
        await expect.poll(async () => (await view(target.assetId)).directions.find((row) => row.direction === d.direction)?.check.owners[cell]).toBeNull()
        expect.soft((await view(target.assetId)).accepted).toBe(false)
        await openStage(page, /^관절·부위$/)
        await expectBlocksDraft('07-blocks-edited')
      })

      await test.step('「덩어리」에서 다른 방향 선택', async () => {
        await control('라이브러리').click()
        await control('쿼터 두발').first().click()
        const tabs = page.locator('.ws-tabs')
        const confirm = control('부위 1판 확정')
        await expect(tabs.or(confirm).first()).toBeVisible()
        if (!await tabs.isVisible()) await confirm.click()
        await expect(tabs).toBeVisible()
        await openStage(page, '덩어리')
        await paint(quarter.assetId)
        await control('덩어리 확인').click()
        const fill = control('가까운 덩어리로 채우기')
        if (await fill.isVisible()) {
          await fill.click()
          await control('덩어리 확인').click()
        }
        await expect(control('관절·부위 요청 · AI')).toBeEnabled()
        const direction = page.locator('.ws-crumb-menu')
        const menu = page.getByRole('menu', { name: '방향' })
        await direction.click()
        await expect(menu).toContainText('뒤집음 ·')
        await menu.getByRole('menuitemcheckbox').filter({ hasText: '옮기기 전' }).first().click()
        await control('이 방향에 옮기기 · AI').click()
        await expect.poll(async () => (await view(quarter.assetId)).directions.some((d) => d.state === 'transferred'), { timeout: 60_000 }).toBe(true)
        await tools.getByRole('button', { name: '덩어리 칠하기 · 덮어 칠함' }).click()
        const d = (await view(quarter.assetId)).directions.find((row) => row.state === 'transferred')!
        const cell = d.ink.find((i) => d.check.owners[i] !== 'arm_l')!
        await block('왼팔').click()
        await drag(d.width, cell % d.width, Math.floor(cell / d.width), cell % d.width, Math.floor(cell / d.width))
        await expect.poll(async () => (await view(quarter.assetId)).directions.find((row) => row.direction === d.direction)?.state).toBe('edited')
        await direction.click()
        await expect(menu).toContainText('직접 고침')
        await shot(page, '03-다른-방향')
      })

      await test.step('「자세 확인」에서 「AI로 모형 맞추기」 또는 「처음 모형 그대로 쓰기」', async () => {
        await page.keyboard.press('Escape')
        await control('라이브러리').click()
        await control('토리 · 모형 맞추기').first().click()
        const stand = page.locator('.ws-map .ws-tab[data-tab="stand"]')
        await expect(stand).toHaveAttribute('data-status', '해당 없음')
        await expect(stand).toBeDisabled()
        await expect(page.locator('.task-screen, .ws-tab, .ws-task').first()).toBeVisible()
        if (await page.locator('.task-screen').count()) await toTaskScreen(page, '자세 확인')
        else await openStage(page, /^자세 확인$/)
        await expect(page.getByRole('heading', { name: '자세 확인', exact: true })).toBeVisible()
        const defaultFit = control('처음 모형 그대로 쓰기')
        await expect(defaultFit).toBeEnabled()
        await expect(control('AI로 모형 맞추기')).toBeEnabled()
        await shot(page, '04-처음-모형')
      })

      await test.step('「모형 직접 맞추기」 → 「모형 맞추기」 → 「자세 확인으로 돌아가기」', async () => {
        await control('모형 직접 맞추기').click()
        await expect(page.getByText('모형 맞추기', { exact: true }).first()).toBeVisible()
        const model = new StageStore<PixelDocument>(modelAsset, MANNEQUIN_STAGE)
        const groundX = async () => mannequinLayer((await model.readDraft()).document)?.layer.mannequin.ground.x
        await control('몸 전체').click()
        const ground = control('바닥 기준점')
        await expect(ground).toBeVisible()
        const initialX = (await groundX())!
        await ground.press('Shift+ArrowRight')
        await expect.poll(groundX).toBe(initialX + 5)
        await control('손질 그림에 맞추기').click()
        await expect.poll(groundX).toBe(initialX)
        const back = control('자세 확인으로 돌아가기')
        await expect(back).toBeEnabled()
        await shot(page, '05-모형-편집')
        await back.click()
        await expect(control('처음 모형 그대로 쓰기')).toBeVisible()
        await control('처음 모형 그대로 쓰기').click()
        const confirm = control('자세 확인 확정')
        const reason = page.getByPlaceholder('까닭', { exact: true })
        await expect(reason.or(confirm.and(page.locator(':enabled'))).first()).toBeVisible({ timeout: 60_000 })
        if (await reason.isVisible()) await reason.fill('시험 그림에서 모형과 계산된 부위를 확인합니다.')
        await expect(confirm).toBeEnabled()
        const joints = await new StageStore<PixelDocument>(modelAsset, '05-joints').readDraft()
        const parts = await new StageStore<PixelDocument>(modelAsset, '06-parts').readDraft()
        expect(joints.document.layers.some((layer) => layer.kind === 'rig-part' && !!layer.skeleton?.bones.length)).toBe(true)
        expect(parts.document.layers.some((layer) => layer.kind === 'rig-part' && layer.shapes.length > 0)).toBe(true)
        await confirm.click()
        await expect(confirm).toHaveAttribute('title', '이미 확정한 판입니다.', { timeout: 60_000 })
        await openTaskMotion(page)
        await expectStepStatus(page, '덩어리', '건너뜀')
        await page.locator('.ws-task').click()
        await shot(page, '06-blocks-skipped')
        await page.keyboard.press('Escape')
        await openStage(page, /^덩어리$/)
        const d = await paint(modelAsset.meta.assetId)
        await expect.poll(async () => (await view(modelAsset.meta.assetId)).directions.find((row) => row.direction === d.direction)?.touched).toBe(true)
        await openStage(page, /^관절·부위$/)
        await expectBlocksDraft('08-blocks-saved')
      })
    })
  } finally {
    await fixture.dispose()
  }
})

test('확정한 모형은 덩어리 칠하기 전에는 안 칠한 칸을 세지 않는다', async () => {
  const { fixture, open } = await tallCopy('W111 확정 모형', { keepMotions: true })
  try {
    await open(async page => {
      await page.getByRole('row').getByRole('button', { name: '톨', exact: true }).click()
      const blocks = page.locator('.ws-map .ws-tab[data-tab="blocks"]')
      await expect(blocks).toHaveAttribute('data-status', '끝')
      await blocks.click()
      await expect(page.getByRole('button', { name: '덩어리로 칠하기', exact: true })).toBeVisible()
      await expect(page.locator('.ws-state')).not.toContainText('안 칠한 픽셀')
      await expect(page.getByRole('group', { name: '덩어리 목록' })).not.toContainText('남음')
    })
  } finally {
    await fixture.dispose()
  }
})
