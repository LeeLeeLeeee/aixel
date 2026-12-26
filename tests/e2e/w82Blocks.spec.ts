// W82 I5 덩어리 나누기 화면(판 BlockPaint · BlockShapes · BlockCheck · BlockAsk · BlockAI · BlockDirs).
// 1. 톨 사본: 「몸과 동작」 첫 탭 「덩어리」 → 도형과 붓으로 칠함(한 번 끌기 = 되돌리기 한 번) → 덩어리 확인(빈 곳 막힘,
//    「가까운 덩어리로 채우기」, 바꾸면 「검사 전」) → 관절·부위 요청(가짜 AI, effort medium): 그만두기 · 실패 뒤에도 칠은 그대로
//    → 후보(관절 · 부위 전환, 덩어리별 수) → 받기 → 관절 탭.
// 2. 쿼터 두발(기준 오른쪽 아래, 위 방향 그림, 뒤집은 방향): 기준을 칠함 → 다른 방향에 옮김 → 그 방향에서 덮어 칠함(직접 고침)
//    → 기준을 고치면 「기준 바뀜 · 확인 필요」 → 「다시 옮기기」는 덮어쓸지 묻고 옮김. 뒤집은 방향은 원본을 뒤집음.
// AIXEL_E2E_SHOTS: 장면을 1280×720으로 찍는다.
import { expect, test, type Page } from '@playwright/test'
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { snapshot } from '../../src/core/stages/poseTaskWork'
import type { BlockView } from '../../src/shared/blocks'
import { quarterBiped } from '../fixtures/quarterBiped'
import { onboarding } from './w74LnFixture'
import { forgetCut, tallCopy } from './w81AssetFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const shots = process.env.AIXEL_E2E_SHOTS
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')
test.skip(!existsSync(onboarding), '온보딩 라이브러리 원본이 없습니다')

const shot = async (page: Page, name: string): Promise<void> => {
  if (shots) await page.screenshot({ path: join(shots, `w82blocks-${name}.png`) })
}

/**
 * The stand-in AI for 덩어리 runs (a run folder with proposal.json).
 * The answer is the app's own proposal; a 방향 옮기기 gives each pixel of the other picture the block of the nearest base
 * pixel. Other runs go to the usual stand-in.
 */
async function blocksAi(root: string): Promise<{ mode: (m: 'ok' | 'slow' | 'fail' | 'outside') => Promise<void>; calls: () => Promise<string> }> {
  const dir = dirname(root)
  const control = join(dir, 'blocks-mode')
  const calls = join(dir, 'blocks-calls')
  await writeFile(control, 'ok')
  await writeFile(calls, '')
  const answer = `import json, sys
inp=json.load(open('input.json')); prop=json.load(open('proposal.json'))
if sys.argv[1]=='outside': prop['answer']['joints'][0]['point']={'x':0,'y':0}
pics={p['direction']:p for p in inp['pictures']}
def cells(spans): return [(y,x) for y,x0,x1 in spans for x in range(x0,x1+1)]
owned=[(y,x,b['id']) for b in pics[inp['base']]['blocks'] for (y,x) in cells(b['spans'])]
out=[]
for t in prop['transfers']:
  by={}
  for (y,x) in cells(pics[t['direction']]['ink']):
    by.setdefault(min(owned,key=lambda o:(o[0]-y)**2+(o[1]-x)**2)[2],[]).append((y,x))
  blocks=[]
  for bid,cs in by.items():
    cs.sort(); spans=[]
    for y,x in cs:
      if spans and spans[-1][0]==y and spans[-1][2]==x-1: spans[-1][2]=x
      else: spans.append([y,x,x])
    blocks.append({'blockId':bid,'spans':spans})
  out.append({'direction':t['direction'],'blocks':blocks})
prop['transfers']=out
json.dump(prop,open('result.json','w'))`
  await writeFile(join(dir, 'blocks-answer.py'), answer)
  for (const tool of ['codex', 'claude']) {
    const file = join(dir, 'bin', tool)
    const script = await readFile(file, 'utf8')
    await writeFile(file, script.replace('#!/bin/sh\n', `#!/bin/sh
if [ -f proposal.json ]; then
  cat >/dev/null
  echo "$*" >> "${calls}"
  mode=$(cat "${control}")
  if [ "$mode" = slow ]; then sleep 6; fi
  if [ "$mode" = fail ]; then echo '덩어리 시험 실패' >&2; exit 3; fi
  "${pythonPath}" "${join(dir, 'blocks-answer.py')}" "$mode" || exit 4
  echo '{"type":"turn.completed"}'
  exit 0
fi
`))
    await chmod(file, 0o755)
  }
  return { mode: (m) => writeFile(control, m), calls: () => readFile(calls, 'utf8') }
}

/** The same faults as the frame's own test: clipped text, buttons out of the window or under 36. */
async function frameFaults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const faults: string[] = []
    const name = (el: Element): string => `${el.tagName.toLowerCase()}.${Array.from(el.classList).join('.')} 「${(el.textContent ?? el.getAttribute('aria-label') ?? '').trim().slice(0, 24)}」`
    for (const zone of Array.from(document.querySelectorAll('.ws-top, .ws-bar, .ws-tools, .ws-status, .ws-palette'))) {
      for (const el of [zone, ...Array.from(zone.querySelectorAll('*'))]) {
        const box = el.getBoundingClientRect()
        if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue
        if (el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0
          && getComputedStyle(el).overflowX !== 'visible') faults.push(`잘림 ${name(el)} ${el.scrollWidth}>${el.clientWidth}`)
        if (el.matches('button, select')) {
          if (box.right > 1280.5 || box.bottom > 720.5 || box.left < -0.5 || box.top < -0.5) faults.push(`창 밖 ${name(el)}`)
          if (box.height < 35.5) faults.push(`36 미만 ${name(el)} ${box.height}`)
        }
      }
    }
    return faults
  })
}

const open = (page: Page, target: { root: string; assetId: string }): Promise<BlockView> => page.evaluate(async (t) => {
  const r = await window.aixelBlocks.open(t)
  if (!r.ok) throw new Error(r.error)
  return r.value
}, target)

/** Drags on the picture from pixel a to pixel b (pixel centres). */
async function dragPixels(page: Page, a: { x: number; y: number }, b: { x: number; y: number }, width: number): Promise<void> {
  const box = (await page.locator('.bk-picture').boundingBox())!
  const z = box.width / width
  const at = (p: { x: number; y: number }) => [box.x + (p.x + 0.5) * z, box.y + (p.y + 0.5) * z] as const
  await page.mouse.move(...at(a))
  await page.mouse.down()
  await page.mouse.move(...at({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }), { steps: 3 })
  await page.mouse.move(...at(b), { steps: 3 })
  await page.mouse.up()
}

const row = (page: Page, name: string) => page.getByRole('group', { name: '덩어리 목록' }).getByRole('button').filter({ hasText: new RegExp(`^${name}`) })
const tool = (page: Page, label: string) => page.getByRole('navigation', { name: '도구' }).getByRole('button', { name: label })

/** 여섯 덩어리를 사각형 도형으로: 머리 위, 다리 아래 좌우, 팔 양옆, 몸통 가운데. */
async function paintSix(page: Page, view: BlockView, direction = view.base): Promise<void> {
  const d = view.directions.find((x) => x.direction === direction)!
  const xs = d.ink.map((c) => c % d.width), ys = d.ink.map((c) => Math.floor(c / d.width))
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const h = y1 - y0, w = x1 - x0, mx = Math.round((x0 + x1) / 2)
  const headY = y0 + Math.round(h * 0.3), legY = y0 + Math.round(h * 0.62)
  const armL = x0 + Math.round(w * 0.25), armR = x1 - Math.round(w * 0.25)
  await page.getByRole('button', { name: '보기', exact: true }).click()
  await page.getByRole('menuitem', { name: /전체 맞춰 보기/ }).click()
  await expect.poll(async () => {
    const picture = (await page.locator('.bk-picture').boundingBox())!
    const area = (await page.locator('.bk-scroll').boundingBox())!
    return picture.y >= area.y && picture.y + picture.height <= area.y + area.height
  }).toBe(true)
  await tool(page, '사각형 덩어리').click()
  for (const [name, a, b] of [
    ['머리', { x: x0, y: y0 }, { x: x1, y: headY }],
    ['몸통', { x: armL + 1, y: headY + 1 }, { x: armR - 1, y: legY }],
    ['오른팔', { x: x0, y: headY + 1 }, { x: armL, y: legY }],
    ['왼팔', { x: armR, y: headY + 1 }, { x: x1, y: legY }],
    ['오른다리', { x: x0, y: legY + 1 }, { x: mx - 1, y: y1 }],
    ['왼다리', { x: mx, y: legY + 1 }, { x: x1, y: y1 }]
  ] as const) {
    await row(page, name).click()
    await dragPixels(page, a, b, d.width)
    await expect(row(page, name)).toContainText('사각형 1')
  }
}

test('W82 I5: 덩어리 칠하기 → 확인 → 요청(그만두기 · 실패 · 후보) → 받기', async () => {
  test.setTimeout(300_000)
  const copy = await tallCopy('W82 덩어리')
  try {
    await forgetCut(await openAsset(copy.fixture.library, copy.assetId))
    const { root } = copy.fixture.library
    const target = { root, assetId: copy.assetId }
    const ai = await blocksAi(root)
    await copy.open(async (page, app) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const status = page.locator('.ws-checks-btn')
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.ws-map')).toBeVisible({ timeout: 60_000 })
      // 지도에서 모형을 연다.
      await expect(page.locator('.ws-map [data-tab=blocks] .ws-tab-name')).toHaveText('모형')
      await openStage(page, '모형')
      await page.getByRole('button', { name: '덩어리로 칠하기' }).click()
      await expect(currentStage(page)).toHaveText('모형')
      await page.keyboard.press('c')
      await expect(tool(page, '원 덩어리')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('toolbar', { name: '그림 도구' })).toBeVisible()
      await expect(next).toHaveText('덩어리 확인')
      await expect(status).toHaveText('검사 전')
      await expect(row(page, '머리')).toContainText('도형 없음')
      expect(await frameFaults(page)).toEqual([])
      await expect(page.locator('.ws-palette').getByRole('region', { name: '덩어리' })).toBeVisible()

      // 도형: 사각형 여섯, 하나씩 되돌리기 한 번.
      let view = await open(page, target)
      await paintSix(page, view)
      await expect(row(page, '왼다리')).toContainText('사각형 1')
      // 자리 밀림 0: 도구를 바꿔도 둘째 줄 값의 자리는 그대로.
      const slider = async () => (await page.getByLabel('덩어리 투명도').boundingBox())!.x
      const at = await slider()

      // 도형 고르기 → 돌리기 손잡이 · 복제 · 지우기, 하나마다 되돌리기 한 번.
      await tool(page, '도형 옮기기 · 돌리기').click()
      expect(await slider()).toBe(at)
      let shapes = (await open(page, target)).directions[0].sheet.paint.shapes
      await expect.poll(async () => (shapes = (await open(page, target)).directions[0].sheet.paint.shapes).length).toBe(6)
      const leg = shapes.at(-1)!
      const addAt = (await page.locator('.bk-add').boundingBox())!.y
      await dragPixels(page, { x: Math.round(leg.center.x), y: Math.round(leg.center.y) }, { x: Math.round(leg.center.x), y: Math.round(leg.center.y) }, 64)
      await expect(page.getByRole('region', { name: '덩어리' })).toContainText('사각형 · 왼다리 · 0°')
      expect((await page.locator('.bk-add').boundingBox())!.y).toBe(addAt)
      const knob = (await page.locator('.bk-handle-rotate').boundingBox())!
      const pic = (await page.locator('.bk-picture').boundingBox())!
      const z = pic.width / 64
      await page.mouse.move(knob.x + 6, knob.y + 6)
      await page.mouse.down()
      await page.mouse.move(pic.x + (leg.center.x + 0.5 + 12) * z, pic.y + (leg.center.y + 0.5) * z, { steps: 4 })
      await page.mouse.up()
      await expect(page.getByRole('region', { name: '덩어리' })).toContainText('사각형 · 왼다리 · 90°')
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.shapes.find((x) => x.id === leg.id)?.angle).toBe(90)
      await shot(page, '1-rotate')
      await page.getByRole('button', { name: '도형 복제' }).click()
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.shapes.length).toBe(7)
      await page.getByRole('button', { name: '도형 지우기' }).click()
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.shapes.length).toBe(6)
      for (let i = 0; i < 3; i++) await page.getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.shapes.find((x) => x.id === leg.id)?.angle).toBe(0)
      // 고르기만 한 것은 되돌리기 칸이 아님(리뷰 8): 넷째 되돌리기는 마지막에 그린 도형을 뺀다.
      await page.getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.shapes.length).toBe(5)
      await page.getByRole('button', { name: '다시 하기' }).click()
      await tool(page, '덩어리 칠하기 · 덮어 칠함').click()
      expect(await slider()).toBe(at)
      await expect(row(page, '머리')).toContainText(/\d+픽셀/)
      await shot(page, '1-shapes')

      // 붓: 한 번 끌기는 되돌리기 한 번.
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.shapes.length).toBe(6)
      view = await open(page, target)
      const d = view.directions[0]
      const torso = d.ink.find((c) => d.check.owners[c] === 'torso')!
      await row(page, '머리').click()
      const before = (await page.locator('.bk-row', { hasText: '머리' }).textContent()) ?? ''
      await dragPixels(page, { x: torso % 64, y: Math.floor(torso / 64) }, { x: torso % 64 + 2, y: Math.floor(torso / 64) }, 64)
      await expect(page.locator('.bk-row', { hasText: '머리' })).not.toHaveText(before)
      await expect.poll(async () => Object.keys((await open(page, target)).directions[0].sheet.paint.brush).length).toBeGreaterThan(0)
      await page.getByRole('button', { name: '되돌리기' }).click()
      await expect(page.locator('.bk-row', { hasText: '머리' })).toHaveText(before)
      await expect.poll(async () => Object.keys((await open(page, target)).directions[0].sheet.paint.brush).length).toBe(0)
      await page.getByRole('button', { name: '다시 하기' }).click()
      await expect(page.locator('.bk-row', { hasText: '머리' })).not.toHaveText(before)

      // 지우개는 덩어리 없음으로 → 확인에서 빈 곳 막힘.
      await tool(page, '덩어리 지우기 · 덩어리 없음으로').click()
      await dragPixels(page, { x: torso % 64, y: Math.floor(torso / 64) }, { x: torso % 64, y: Math.floor(torso / 64) }, 64)
      await next.click()
      await expect(status).toContainText('막힘 1')
      await expect(state).toHaveText(/빈 곳 \d+픽셀/)
      await expect(next).toHaveText('빈 곳 보기')
      await expect(page.getByRole('region', { name: '덩어리' })).toContainText('막힘')
      await shot(page, '2-check')
      expect(await frameFaults(page)).toEqual([])
      // 채우기도 바꾸는 일이라 「검사 전」(리뷰 7), 다시 확인하면 빈 곳 0.
      await page.getByRole('button', { name: '가까운 덩어리로 채우기' }).click()
      await expect(status).toHaveText('검사 전')
      await expect(next).toHaveText('덩어리 확인')
      await next.click()
      await expect(status).toContainText('막힘 0')
      await expect(next).toHaveText(/^(관절로|관절·부위 요청) · AI/)
      // A change after the check: 「검사 전」 again.
      await tool(page, '덩어리 칠하기 · 덮어 칠함').click()
      await dragPixels(page, { x: torso % 64, y: Math.floor(torso / 64) }, { x: torso % 64, y: Math.floor(torso / 64) }, 64)
      await expect(status).toHaveText('검사 전')
      await next.click()
      await expect(next).toHaveText(/^(관절로|관절·부위 요청) · AI/)

      // 요청 중에는 관절 탭에 경과 시간과 「멈추기」가 보이고 칠을 고칠 수 없다. 멈추면 칠은 그대로.
      await expect(next).toBeEnabled()
      const saved = (await open(page, target)).directions[0].sheet
      expect(saved.paint.brush[torso]).toBe('head')
      const painted = JSON.stringify(saved)
      await ai.mode('slow')
      await next.click()
      const stop = page.getByRole('button', { name: '멈추기', exact: true })
      await expect(stop).toBeVisible({ timeout: 20_000 })
      await expect(currentStage(page)).toHaveText('관절')
      await expect(state).toHaveText(/AI (관절·부위 맞추는 중|대기 중) · \d+:\d\d/)
      await expect(row(page, '머리')).toContainText('요청 중')
      await expect(page.getByRole('button', { name: '되돌리기' })).toBeDisabled()
      await shot(page, '3-asking')
      await stop.click()
      await expect(state).toHaveText('그만둠 · 덩어리 그대로', { timeout: 20_000 })
      await expect(currentStage(page)).toHaveText('모형')
      expect(JSON.stringify((await open(page, target)).directions[0].sheet)).toBe(painted)

      // 실패: 이유와 「다시 요청」, 칠은 그대로.
      await ai.mode('fail')
      await next.click()
      await expect(state).toContainText('요청 실패', { timeout: 30_000 })
      await expect(next).toHaveText('다시 요청 · AI')
      expect(JSON.stringify((await open(page, target)).directions[0].sheet)).toBe(painted)
      await shot(page, '4-failed')

      // 후보: 관절 · 부위 전환, 아래 덩어리 줄, 덩어리별 수, 「덩어리 고치기」.
      await ai.mode('ok')
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(state).toHaveText('후보 · 받기 전')
      await expect(page.locator('.top-runs')).toContainText('받을 결과 1')
      await expect(currentStage(page)).toHaveText('관절')
      const list = page.getByRole('region', { name: '덩어리' })
      await expect(page.locator('.ws-palette').getByRole('region', { name: '덩어리' })).toBeVisible()
      expect((await list.boundingBox())!.x).toBeGreaterThan((await page.getByRole('region', { name: '그림', exact: true }).boundingBox())!.x)
      await expect(row(page, '머리')).toContainText(/관절 \d+ · 부위 \d+/)
      await expect(page.getByRole('region', { name: '덩어리' })).toContainText('덩어리 밖 관절0')
      await shot(page, '5-candidate')
      await page.getByRole('toolbar', { name: '그림 도구' }).getByRole('button', { name: '부위', exact: true }).click()
      await expect(page.getByRole('toolbar', { name: '그림 도구' }).getByRole('button', { name: '부위', exact: true })).toHaveAttribute('aria-pressed', 'true')
      expect(await frameFaults(page)).toEqual([])
      const calls = await ai.calls()
      expect(calls).toContain('model_reasoning_effort="medium"')

      // 다시 읽기를 끝내기 전에는 이전 후보를 받거나 버릴 수 없다.
      await openStage(page, '부위')
      await expect(currentStage(page)).toHaveText('부위')
      await expect(page.locator('.bk-picture')).toHaveCount(0)
      await app.evaluate(({ ipcMain }) => {
        const { _invokeHandlers: handlers } = ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> }
        const original = handlers.get('blocks:open')!
        const released = new Promise(resolve => ipcMain.once('test:release-open', resolve))
        handlers.set('blocks:open', async (...args) => {
          await released
          handlers.set('blocks:open', original)
          return original(...args)
        })
      })
      await openStage(page, '모형')
      await expect(page.getByText('덩어리 읽는 중')).toBeVisible()
      await expect(page.getByRole('button', { name: /^(받기|덩어리 고치기|버리기)$/ })).toHaveCount(0)
      await app.evaluate(({ ipcMain }) => ipcMain.emit('test:release-open'))
      await expect(next).toHaveText('받기')

      // 받기 → 관절 탭, 자세 작업본이 이 실행에서.
      const candidate = (await open(page, target)).candidate!
      await next.click()
      // 톨은 이미 자른 부위가 있어 이전 편집을 어떻게 할지 묻는다: 취소하면 후보가 그대로 남고, 새로 자르면 받는다.
      await expect(state).toContainText('처음 자른 부위를 찾지 못함', { timeout: 120_000 })
      await expect(next).toHaveText('새로 자르기')
      await shot(page, '6-recut')
      await page.getByRole('toolbar', { name: '그림 도구' }).getByRole('button', { name: '취소', exact: true }).click()
      await expect(page.locator('.ws-note')).toHaveText('받지 않음 · 이전 작업본 그대로', { timeout: 60_000 })
      await expect(page.locator('.bk-picture')).toHaveCount(1)
      await next.click()
      await expect(state).toContainText('처음 자른 부위를 찾지 못함', { timeout: 120_000 })
      await page.getByRole('button', { name: '새로 자르기', exact: true }).click()
      const discardRemaining = page.getByRole('button', { name: /^새로 자르기 · .+ 버림$/ })
      const editJoints = page.locator('.ed-joint-list summary')
      // 받는 중에 기본 단추가 바뀌어도, 다음 질문 또는 관절·부위 화면을 기다린다.
      await expect(discardRemaining.or(editJoints)).toBeVisible({ timeout: 60_000 })
      if (await discardRemaining.isVisible()) await discardRemaining.click()
      await expect(editJoints).toBeVisible({ timeout: 60_000 })
      await expect(page.locator('.top-runs')).not.toContainText('받을 결과')
      const received = await open(page, target)
      expect(received.accepted).toBe(true)
      expect(received.candidate).toBeNull()
      const pose = await snapshot(await openAsset(copy.fixture.library, copy.assetId))
      expect([pose.joints, pose.parts].map((x) => x?.origin?.runId)).toEqual([candidate.runId, candidate.runId])
      await shot(page, '7-accepted')
      await expect(state).toHaveText('부위 새로 자름 · 관절에서 확인')
    })
  } finally {
    await copy.fixture.dispose()
  }
})

test('W100 관절·부위 후보를 받을 결과로 세고 버리면 뺀다', async () => {
  test.setTimeout(150_000)
  const copy = await tallCopy('W100 관절·부위 후보')
  try {
    const { root } = copy.fixture.library
    await blocksAi(root)
    await copy.open(async (page) => {
      const next = page.locator('.ws-next')
      const top = page.locator('.top-runs')
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, '모형')
      await page.getByRole('button', { name: '덩어리로 칠하기' }).click()
      await expect(next).toHaveText('덩어리 확인')
      await paintSix(page, await open(page, { root, assetId: copy.assetId }))
      await next.click()
      await expect(next).toHaveText(/^(관절로|관절·부위 요청) · AI/)
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 90_000 })
      await expect(top).toContainText('받을 결과 1')
      await top.getByRole('button').click()
      await top.getByRole('listitem').filter({ hasText: '결과 받기 전' }).getByRole('button', { name: '그 화면으로', exact: true }).click()
      await expect(next).toHaveText('받기')
      await page.getByRole('button', { name: '덩어리 고치기' }).click()
      await expect(next).toHaveText('덩어리 확인')
      await expect(top).not.toContainText('받을 결과')
    })
  } finally {
    await copy.fixture.dispose()
  }
})

test('W82 walk4fix: 덩어리 밖 관절은 검사 목록에 나오고 정상 후보에서 사라진다', async () => {
  test.setTimeout(300_000)
  const copy = await tallCopy('W82 후보 검사')
  try {
    const { root } = copy.fixture.library
    const ai = await blocksAi(root)
    await copy.open(async (page) => {
      const next = page.locator('.ws-next')
      const status = page.locator('.ws-checks-btn')
      const checks = page.getByRole('dialog', { name: '검사 목록' })
      const outside = checks.getByRole('button', { name: '막힘 덩어리 밖 관절 1' })
      const target = { root, assetId: copy.assetId }
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, '모형')
      await page.getByRole('button', { name: '덩어리로 칠하기' }).click()
      await expect(next).toHaveText('덩어리 확인')
      await paintSix(page, await open(page, target))
      await next.click()
      await expect(next).toHaveText(/^(관절로|관절·부위 요청) · AI/)
      await ai.mode('outside')
      await next.click()
      await expect(page.getByRole('region', { name: '덩어리' })).toContainText('덩어리 밖 관절1', { timeout: 120_000 })
      await expect(next).toHaveText('막힌 곳 보기')
      await expect(status).toContainText('막힘 1')
      await page.getByRole('toolbar', { name: '그림 도구' }).getByRole('button', { name: '부위', exact: true }).click()
      const picture = page.locator('.bk-picture')
      const width = (await picture.boundingBox())!.width
      const candidate = (await open(page, target)).candidate
      expect(candidate).toBeTruthy()
      await next.click()
      await expect(checks).toBeVisible()
      expect(await open(page, target)).toMatchObject({ candidate: { runId: candidate!.runId }, accepted: false })
      await outside.click()
      await expect(page.getByRole('toolbar', { name: '그림 도구' }).getByRole('button', { name: '관절', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(async () => (await picture.boundingBox())!.width).toBeGreaterThan(width)

      await page.getByRole('button', { name: '덩어리 고치기' }).click()
      await expect(next).toHaveText(/^(관절로|관절·부위 요청) · AI/)
      await expect(status).toContainText('막힘 0')
      await ai.mode('ok')
      await next.click()
      await expect(next).toHaveText('받기', { timeout: 120_000 })
      await expect(next).toBeEnabled()
      await expect(status).toContainText('막힘 0')
      await status.click()
      await expect(checks).toBeVisible()
      await expect(outside).toHaveCount(0)
    })
  } finally {
    await copy.fixture.dispose()
  }
})

test('W82 I5: 방향 · 옮기기, 손댄 방향 보호와 다시 옮기기, 뒤집은 방향', async () => {
  test.setTimeout(300_000)
  const copy = await tallCopy('W82 덩어리 방향')
  try {
    const { root } = copy.fixture.library
    const { assetId } = await quarterBiped(copy.fixture.library, pythonPath!)
    const target = { root, assetId }
    await blocksAi(root)
    await copy.open(async (page) => {
      const next = page.locator('.ws-next')
      const state = page.locator('.ws-state')
      const dirs = page.locator('.ws-crumb-menu')
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).first().click()
      // 이 캐릭터는 마지막 단계(방향 부위)의 옛 화면에서 열린다: 부위 단계로 가면 캐릭터 작업 화면.
      if (!await page.locator('.ws-tabs').isVisible()) await page.getByRole('button', { name: '부위 1판 확정' }).click()
      await expect(page.locator('.ws-tabs')).toBeVisible({ timeout: 60_000 })
      await openStage(page, '덩어리')
      let view = await open(page, target)
      const base = view.base
      const other = view.directions.find((d) => d.state === 'waiting')!
      const mirror = view.directions.find((d) => d.state === 'mirror')
      expect(mirror, '뒤집은 방향').toBeTruthy()
      await paintSix(page, view)
      await next.click()
      if (await page.getByRole('button', { name: '가까운 덩어리로 채우기' }).isVisible()) {
        await page.getByRole('button', { name: '가까운 덩어리로 채우기' }).click()
        await next.click()
      }
      await expect(next).toHaveText(/^(관절로|관절·부위 요청) · AI/)

      // 경로 「방향 ▾」에 방향별 상태 글자.
      await dirs.click()
      const menu = page.getByRole('menu', { name: '방향' })
      await expect(menu.getByRole('menuitemcheckbox').first()).toContainText('기준 · 칠함')
      await expect(menu).toContainText('옮기기 전')
      await expect(menu).toContainText('뒤집음 · ')
      await shot(page, '7-dirs-menu')
      await menu.getByRole('menuitemcheckbox').filter({ hasText: '옮기기 전' }).first().click()
      await page.getByRole('button', { name: '이 방향에 옮기기' }).click()
      await expect.poll(async () => (await open(page, target)).directions.find((d) => d.direction === other.direction)!.state, { timeout: 60_000 }).toBe('transferred')
      await tool(page, '덩어리 칠하기 · 덮어 칠함').click()
      await expect(page.locator('.bk-row', { hasText: '머리' })).toContainText(/\d+픽셀/)
      await expect(page.locator('.ws-crumb-menu')).toContainText(/위/)
      await shot(page, '8-moved')

      // 그 방향에서 덮어 칠함 → 직접 고침.
      view = await open(page, target)
      const there = view.directions.find((d) => d.direction === other.direction)!
      const cell = there.ink[0]
      await row(page, '왼팔').click()
      await dragPixels(page, { x: cell % there.width, y: Math.floor(cell / there.width) }, { x: cell % there.width, y: Math.floor(cell / there.width) }, there.width)
      await expect.poll(async () => (await open(page, target)).directions.find((d) => d.direction === other.direction)!.state).toBe('edited')
      // 목록은 기준 방향에서만.
      await expect(page.getByRole('button', { name: '덩어리 더하기' })).toBeDisabled()

      // 기준을 고침 → 손댄 방향은 「기준 바뀜 · 확인 필요」, 그대로.
      await dirs.click()
      await page.getByRole('menu', { name: '방향' }).getByRole('menuitemcheckbox').first().click()
      view = await open(page, target)
      const b = view.directions.find((d) => d.direction === base)!
      const head = b.ink.find((c) => b.check.owners[c] === 'head')!
      await row(page, '몸통').click()
      await dragPixels(page, { x: head % b.width, y: Math.floor(head / b.width) }, { x: head % b.width, y: Math.floor(head / b.width) }, b.width)
      await expect.poll(async () => (await open(page, target)).directions.find((d) => d.direction === other.direction)!.state).toBe('stale')
      const kept = JSON.stringify((await open(page, target)).directions.find((d) => d.direction === other.direction)!.sheet)
      await dirs.click()
      await page.getByRole('menu', { name: '방향' }).getByRole('menuitemcheckbox').filter({ hasText: '기준 바뀜 · 확인 필요' }).click()
      await expect(state).toHaveText('기준 바뀜 · 확인 필요')
      await shot(page, '9-stale')

      // 다시 옮기기: 덮어쓸지 묻고, 그만두면 그대로, 덮어쓰면 옮김.
      await page.getByRole('button', { name: '다시 옮기기' }).click()
      const ask = page.getByRole('dialog', { name: '다시 옮기기' })
      await expect(ask).toContainText('고친 곳을 덮어씁니다')
      await shot(page, '10-overwrite')
      await ask.getByRole('button', { name: '그만두기' }).click()
      expect(JSON.stringify((await open(page, target)).directions.find((d) => d.direction === other.direction)!.sheet)).toBe(kept)
      await page.getByRole('button', { name: '다시 옮기기' }).click()
      await page.getByRole('dialog', { name: '다시 옮기기' }).getByRole('button', { name: '덮어쓰고 옮기기' }).click()
      await expect.poll(async () => (await open(page, target)).directions.find((d) => d.direction === other.direction)!.state, { timeout: 60_000 }).toBe('transferred')
      expect(await frameFaults(page)).toEqual([])

      // 뒤집은 방향(리뷰 11): 원본 방향의 덩어리를 좌우로 뒤집어 보이고, 거기서 칠하면 원본에 뒤집혀 저장된다. 요청은 원본에서.
      {
        const m = mirror!.direction
        const src = mirror!.mirrorOf!
        await dirs.click()
        await page.getByRole('menu', { name: '방향' }).getByRole('menuitemcheckbox').filter({ hasText: '뒤집음 · ' }).first().click()
        view = await open(page, target)
        const from = view.directions.find((d) => d.direction === src)!
        const there = view.directions.find((d) => d.direction === m)!
        const w = there.width
        const flip = (c: number): number => c + w - 1 - 2 * (c % w)
        expect(there.sheet.paint.shapes.map((x) => x.center.x)).toEqual(from.sheet.paint.shapes.map((x) => w - 1 - x.center.x))
        // -0 and 0 are the same turn (toEqual tells them apart).
        expect(there.sheet.paint.shapes.map((x) => x.angle + 0)).toEqual(from.sheet.paint.shapes.map((x) => -x.angle + 0))
        const cell = there.ink.find((c) => there.check.owners[c] !== 'head' && from.ink.includes(flip(c)))!
        await tool(page, '덩어리 칠하기 · 덮어 칠함').click()
        await row(page, '머리').click()
        await dragPixels(page, { x: cell % w, y: Math.floor(cell / w) }, { x: cell % w, y: Math.floor(cell / w) }, w)
        await expect.poll(async () => (await open(page, target)).directions.find((d) => d.direction === src)!.sheet.paint.brush[flip(cell)]).toBe('head')
        await expect.poll(async () => (await open(page, target)).directions.find((d) => d.direction === m)!.sheet.paint.brush[cell]).toBe('head')
        await next.click()
        if (await page.getByRole('button', { name: '가까운 덩어리로 채우기' }).isVisible()) {
          await page.getByRole('button', { name: '가까운 덩어리로 채우기' }).click()
          await next.click()
        }
        await expect(next).toBeDisabled()
        await expect(next).toHaveAttribute('title', /방향에서 요청/)
      }

      // 덩어리 더하기(기준 방향): 이름과 붙는 덩어리.
      await dirs.click()
      await page.getByRole('menu', { name: '방향' }).getByRole('menuitemcheckbox').first().click()
      await page.getByRole('button', { name: '덩어리 더하기' }).click()
      const add = page.getByRole('dialog', { name: '덩어리 더하기' })
      await add.getByRole('textbox', { name: '덩어리 이름' }).fill('무기')
      await add.getByRole('combobox', { name: '붙는 덩어리' }).selectOption({ label: '오른팔' })
      await shot(page, '11-add')
      await add.getByRole('button', { name: '더하기' }).click()
      await expect(row(page, '무기')).toContainText('남음')
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.items.at(-1)).toEqual({ id: 'extra_1', name: '무기', parent: 'arm_r' })
      expect(await frameFaults(page)).toEqual([])

      // 덩어리 자리에서 「보내기」 탭은 확인 칸을 연다(리뷰 9); 닫으면 덩어리 그대로.
      await openStage(page, '보내기')
      const sendBox = page.getByRole('dialog', { name: '확인 칸' })
      await expect(sendBox).toBeVisible()
      await expect(currentStage(page)).toHaveText('보내기')
      await expect(page.locator('.bk-picture')).toBeVisible()
      await sendBox.getByRole('button', { name: '닫기' }).first().click()
      await expect(sendBox).toBeHidden()
      await expect(currentStage(page)).toHaveText('덩어리')
    })
  } finally {
    await copy.fixture.dispose()
  }
})

for (const choice of ['다시 적용', '최신으로 다시 열기']) {
  test(`W82 I5: 같은 판의 칠이 겹치면 미저장 획을 알리고 ${choice}`, async () => {
    const copy = await tallCopy('W82 덩어리 충돌')
    try {
      const target = { root: copy.fixture.library.root, assetId: copy.assetId }
      await copy.open(async page => {
        const view = await open(page, target)
        const d = view.directions[0]
        const cell = d.ink[0]
        const key = 'blocks:pending:' + JSON.stringify([target.root, target.assetId])
        const picture = `${view.touch.version}:${view.touch.hash}:${d.pictureUrl}`
        const patch = { brush: { [cell]: 'head' }, put: [], remove: [], items: null }
        const before = { paint: { brush: { [cell]: 'torso' }, shapes: [] }, items: d.sheet.items.filter(item => item.id === 'head') }
        const line = [{ direction: d.direction, picture, width: d.width, patch, before }]
        await page.evaluate(({ key, line }) => localStorage.setItem(key, JSON.stringify(line)), { key, line })
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        await expect(page.locator('.ws-map')).toBeVisible({ timeout: 60_000 })
        await openStage(page, '모형')
        await page.getByRole('button', { name: '다시 시도', exact: true }).click()
        await expect(page.locator('.ws-state')).toContainText('충돌 · 미저장 편집 1개')
        await expect(page.getByText(/다시 열면 이 방향의 미저장 편집을 버립니다/)).toBeVisible()
        expect((await open(page, target)).directions[0].sheet.paint.brush).toEqual({})
        const asset = await openAsset(copy.fixture.library, copy.assetId)
        const pending = async () => (await readdir(join(asset.dir, '.pending-edits'))).filter(name => /^blocks-.*[.]json$/.test(name))
        await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toBeNull()
        expect(await pending()).toHaveLength(1)
        await page.getByRole('button', { name: choice, exact: true }).click()
        await expect.poll(pending).toEqual([])
        expect((await open(page, target)).directions[0].sheet.paint.brush).toEqual(choice === '다시 적용' ? patch.brush : {})
      })
    } finally {
      await copy.fixture.dispose()
    }
  })
}

for (const choice of ['새 판에 얹기', '이전 편집 버리기']) {
  test(`W82 I5: 판이 바뀐 뒤 다시 연 덩어리에서 ${choice}`, async () => {
    const copy = await tallCopy('W82 덩어리 이전 판')
    try {
      const target = { root: copy.fixture.library.root, assetId: copy.assetId }
      await copy.open(async page => {
        const d = (await open(page, target)).directions[0]
        const cell = d.ink[0]
        const key = 'blocks:pending:' + JSON.stringify([target.root, target.assetId])
        const patch = { brush: { [cell]: 'head' }, put: [], remove: [], items: null }
        const line = [{ direction: d.direction, picture: 'old-touch', width: d.width, patch }]
        await page.evaluate(({ key, line }) => localStorage.setItem(key, JSON.stringify(line)), { key, line })
        await page.getByRole('button', { name: '톨', exact: true }).first().click()
        await expect(page.locator('.ws-map')).toBeVisible({ timeout: 60_000 })
        await openStage(page, '모형')
        await expect(page.locator('.ws-state')).toContainText('그림 판이 바뀜')
        await expect(page.locator('.ws-state')).toContainText('이전 편집 1개')
        expect(await frameFaults(page)).toEqual([])
        const asset = await openAsset(copy.fixture.library, copy.assetId)
        const pending = async () => (await readdir(join(asset.dir, '.pending-edits'))).filter(name => /^blocks-.*[.]json$/.test(name))
        await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key)).toBeNull()
        expect(await pending()).toHaveLength(1)
        await page.getByRole('button', { name: choice, exact: true }).click()
        await expect.poll(pending).toEqual([])
        expect((await open(page, target)).directions[0].sheet.paint.brush).toEqual(choice === '새 판에 얹기' ? patch.brush : {})
      })
    } finally {
      await copy.fixture.dispose()
    }
  })
}

test('W144 다른 곳에서 바뀐 작업본을 다시 읽는 동안 긋던 획도 저장된다', async () => {
  const copy = await tallCopy('W144 덩어리 이어 칠하기')
  try {
    const target = { root: copy.fixture.library.root, assetId: copy.assetId }
    await copy.open(async (page, app) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.ws-map')).toBeVisible({ timeout: 60_000 })
      await openStage(page, '모형')
      await row(page, '머리').click()
      const d = (await open(page, target)).directions[0]
      const cells = [0.3, 0.7].map((part) => d.ink[Math.floor(d.ink.length * part)])
      const box = (await page.locator('.bk-picture').boundingBox())!
      const move = (cell: number) => page.mouse.move(box.x + (cell % d.width + 0.5) * box.width / d.width, box.y + (Math.floor(cell / d.width) + 0.5) * box.height / d.height)
      // Something else changes the character just before the first save (as the first 모형 draft does), and the screen's next read is held.
      await app.evaluate(({ ipcMain }, settings) => {
        const { _invokeHandlers: handlers } = ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> }
        const save = handlers.get('blocks:save')!, open = handlers.get('blocks:open')!
        handlers.set('blocks:save', async (...args) => {
          handlers.set('blocks:save', save)
          process.getBuiltinModule('node:fs').writeFileSync(settings, JSON.stringify({ schemaVersion: 1, off: ['look'] }))
          handlers.set('blocks:open', async (...read) => {
            handlers.set('blocks:open', open)
            const answer = await open(...read)
            const released = new Promise(resolve => ipcMain.once('test:release-open', resolve))
            ipcMain.emit('test:open-held')
            await released
            return answer
          })
          return save(...args)
        })
        ;(globalThis as unknown as { held: Promise<void> }).held = new Promise(resolve => ipcMain.once('test:open-held', () => resolve()))
      }, join(target.root, 'assets', target.assetId, 'check-settings.json'))
      await move(cells[0])
      await page.mouse.down()
      await page.mouse.up()
      await move(cells[1])
      await page.mouse.down()
      await app.evaluate(() => (globalThis as unknown as { held: Promise<void> }).held)
      await page.mouse.up()
      await expect(page.locator('.bk-picture')).toBeVisible()
      await app.evaluate(({ ipcMain }) => { ipcMain.emit('test:release-open') })
      await expect.poll(async () => {
        const { brush } = (await open(page, target)).directions[0].sheet.paint
        return cells.map((cell) => brush[cell])
      }).toEqual(['head', 'head'])
      await expect(page.locator('.ws-state')).toHaveText(/^안 칠한 픽셀 \d+/)
    })
  } finally {
    await copy.fixture.dispose()
  }
})

test('W82 I5: 탭을 떠난 뒤 끊긴 저장 · 오류 기록과 상태줄 · 읽기 실패 후 다시 시도', async () => {
  test.setTimeout(120_000)
  const copy = await tallCopy('W82 덩어리 저장 실패')
  try {
    const target = { root: copy.fixture.library.root, assetId: copy.assetId }
    await copy.open(async (page, app) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await expect(page.locator('.ws-map')).toBeVisible({ timeout: 60_000 })
      await openStage(page, '모형')
      await expect(row(page, '머리')).toBeVisible()
      const d = (await open(page, target)).directions[0]
      const cell = d.ink[Math.floor(d.ink.length / 2)]
      const point = { x: cell % d.width, y: Math.floor(cell / d.width) }
      // Hold the invoke until the tab is gone. Only this call fails.
      await app.evaluate(({ ipcMain }) => {
        const { _invokeHandlers: handlers } = ipcMain as unknown as { _invokeHandlers: Map<string, () => Promise<unknown>> }
        const original = handlers.get('blocks:save')!
        handlers.set('blocks:save', async () => {
          handlers.set('blocks:save', original)
          await new Promise(resolve => ipcMain.once('test:release-save', resolve))
          throw Error('w82-invoke-test "/Users/test/private input.png" sessionid=hidden-value')
        })
      })
      await row(page, '머리').click()
      await dragPixels(page, point, point, d.width)
      await openStage(page, '관절')
      await expect(page.locator('.bk-picture')).toHaveCount(0)
      const sent = await app.evaluate(({ ipcMain }) => new Promise<string>(resolve => {
        ipcMain.once('blocks:save-failed', (_event, _target, message: string) => resolve(message))
        ipcMain.emit('test:release-save')
      }))
      expect(sent).toContain('w82-invoke-test [경로 가림] sessionid=***')
      expect(sent).not.toMatch(/\/Users\/test|private input|hidden-value/)
      await expect(page.locator('.ws-note')).toContainText('덩어리 저장 실패 · 연결 끊김')
      await page.getByRole('button', { name: /^오류 [1-9]/ }).click()
      const dialog = page.locator('dialog.err-dialog')
      await expect(dialog).toContainText('덩어리 저장 실패')
      await expect(dialog).toContainText('덩어리로 가서 다시 시도')
      await expect(dialog).not.toContainText('w82-invoke-test')
      await dialog.getByRole('button', { name: '원문 펼치기' }).click()
      await expect(dialog.locator('pre')).toContainText('w82-invoke-test')
      await expect(dialog).not.toContainText(/\/Users\/test|private input|hidden-value/)
      const journal = join(target.root, '.aixel-errors')
      const entries = await Promise.all((await readdir(journal)).filter(name => name.endsWith('.json'))
        .map(name => readFile(join(journal, name), 'utf8')))
      const persisted = entries.find(text => text.includes('w82-invoke-test'))
      expect(persisted).toContain('[경로 가림]')
      expect(persisted).toContain('sessionid=***')
      expect(persisted).not.toMatch(/\/Users\/test|private input|hidden-value/)
      await dialog.getByRole('button', { name: '닫기' }).click()
      expect((await open(page, target)).directions[0].sheet.paint.brush).toEqual({})
      await openStage(page, '모형')
      await expect(page.locator('.ws-state')).toHaveText('덩어리 저장 실패 · 연결 끊김')
      await expect(page.locator('.ws-next')).toHaveText('다시 시도')
      await app.evaluate(({ ipcMain }) => {
        const { _invokeHandlers: handlers } = ipcMain as unknown as { _invokeHandlers: Map<string, () => Promise<unknown>> }
        const original = handlers.get('blocks:open')!
        handlers.set('blocks:open', async () => {
          handlers.set('blocks:open', original)
          throw Error('w82-read-test')
        })
      })
      await page.locator('.ws-next').click()
      await expect(page.getByText(/덩어리 읽기 실패/)).toBeVisible()
      await expect(page.locator('.bk-picture')).toHaveCount(0)
      await page.getByRole('button', { name: '다시 시도', exact: true }).click()
      await expect(row(page, '머리')).toBeVisible()
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.brush[cell]).toBe('head')
      await expect(page.locator('.ws-note')).not.toContainText('저장 실패')
      await page.getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(async () => (await open(page, target)).directions[0].sheet.paint.brush).toEqual({})
    })
  } finally {
    await copy.fixture.dispose()
  }
})
