import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { openNewAsset, pickMethod } from './newAsset'
import { writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { savePath } from '../../src/core/effectPaths'
import { createEffectSet, effectSetView } from '../../src/core/effectSets'
import { createLibrary } from '../../src/core/library'
import type { EditChange } from '../../src/core/edits'
import { registerBuiltinMethods } from '../../src/core/methods'
import { documentHash, StageStore } from '../../src/core/stage'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import type { SetPreview } from '../../src/shared/effectSets'
import type { EffectFile } from '../../src/shared/effects/types'

/** The value editor's change record (`MethodChange` names only its type). */
const effectValuesChange = (before: EffectFile, after: EffectFile): EditChange => ({ type: 'effect-values', before, after } as EditChange)

const shot = async (page: Page, name: string): Promise<void> => {
  if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${name}.png`) })
}

const box = async (locator: Locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('보이지 않습니다')
  return b
}

async function withVersionedSet(work: (page: Page, app: Awaited<ReturnType<typeof electron.launch>>, saved: () => Promise<SetPreview>) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m33c-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
    // The body gets a newer version after the set was made: the set shows 「새 2판 있음」 and keeps version 1.
    const body = (await effectSetView(lib, setId)).phases[1].ref!.assetId
    const store = new StageStore<EffectFile>(await openAsset(lib, body), EFFECT_VALUES_STAGE)
    const before = (await store.readDraft()).document
    const after = { ...before, layers: before.layers.map((l) => ({ ...l, scale: 2 })) }
    await store.applyEdit({ author: 'human', baseHash: documentHash(before), changes: [effectValuesChange(before, after)] })
    await store.commitVersion('human')
    // A saved projectile path for 「길 고르기」.
    await savePath(lib.root, null, { kind: 'timed', name: '포물선', view: 'side', meaning: '투사체가 날아가는 길', use: 'projectile', anchor: 'actorFeet',
      backdrop: { width: 128, height: 64 }, points: [{ x: 0, y: 0, tMs: 0 }, { x: 40, y: -20, tMs: 250 }, { x: 80, y: 0, tMs: 500 }] })

    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      await work(await app.firstWindow(), app, async () => (await effectSetView(lib, setId)).file.preview)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

async function openSet(page: Page): Promise<void> {
  const row = page.getByRole('row').filter({ has: page.getByRole('button', { name: '불덩이', exact: true }) })
  await expect(row).toContainText('스킬 그림 묶음')
  await expect(row).toContainText('단계 3/4')
  await expect(row).toContainText('1판')
  await expect(row).toContainText('안 보냄')
  await expect(row).toContainText('새 판 있음 1개')
  await row.getByRole('button', { name: '불덩이', exact: true }).click()
}

test('스킬 그림 묶음: 1280×760에서 125%로 확대해도 단계 명령을 쓸 수 있다', async () => {
  await withVersionedSet(async (page, app) => {
    const win = await app.browserWindow(page)
    await win.evaluate((window) => {
      window.setContentSize(1280, 760)
      window.webContents.setZoomFactor(1.25)
    })
    const zoomShot = async (name: string): Promise<void> => {
      const shots = process.env.AIXEL_E2E_SHOTS
      if (!shots) return
      const png = await win.evaluate(async (window) => (await window.webContents.capturePage()).toPNG().toString('base64'))
      await mkdir(shots, { recursive: true })
      await writeFile(join(shots, `${name}.png`), Buffer.from(png, 'base64'))
    }
    await expect.poll(() => page.evaluate(() => [globalThis.innerWidth, globalThis.innerHeight])).toEqual([1024, 608])
    await openSet(page)
    const strip = page.getByRole('group', { name: '묶음 단계' })
    const travel = page.getByRole('region', { name: '날아감' })
    const clear = travel.getByRole('button', { name: '비우기', exact: true })
    const swap = travel.getByRole('button', { name: '바꾸기', exact: true })
    await strip.getByRole('button', { name: '날아감', exact: true }).click()
    await zoomShot('m33c-set-125-travel')
    for (const control of [clear, swap, strip, page.getByTestId('effect-stage-canvas'),
      page.getByRole('button', { name: '판으로 저장', exact: true }), page.getByRole('button', { name: '게임에 보내기', exact: true })]) {
      await expect(control).toBeInViewport({ ratio: 1, timeout: 2_000 })
    }
    await travel.getByRole('button', { name: '1판과 2판 비교', exact: true }).click()
    await expect(page.getByRole('heading', { name: '날아감 · 1판과 2판 비교' })).toBeVisible()
    await expect(swap).toBeInViewport({ ratio: 1 })
    await expect(clear).toBeInViewport({ ratio: 1 })
    await zoomShot('m33c-set-125-compare')
    await strip.getByRole('button', { name: '사라짐', exact: true }).click()
    const choose = page.getByRole('region', { name: '사라짐' }).getByRole('button', { name: '고르기', exact: true })
    await expect(choose).toBeInViewport({ ratio: 1 })
    await zoomShot('m33c-set-125-empty-phase')
    await choose.click()
    const picker = page.getByLabel('사라짐에 넣을 이펙트')
    await picker.scrollIntoViewIfNeeded()
    await expect(picker).toBeInViewport({ ratio: 1 })
    await expect(strip).toBeInViewport({ ratio: 1 })
    await expect(page.getByTestId('effect-stage-canvas')).toBeInViewport({ ratio: 1 })
  })
})

for (const action of ['비우기', '바꾸기']) {
  test(`스킬 그림 묶음: 비교 중 ${action}를 하면 이어 보기로 돌아온다`, async () => {
    await withVersionedSet(async (page) => {
      await page.setViewportSize({ width: 1440, height: 900 })
      await openSet(page)
      const travel = page.getByRole('region', { name: '날아감' })
      await page.getByRole('group', { name: '묶음 단계' }).getByRole('button', { name: '날아감', exact: true }).click()
      const compare = travel.getByRole('button', { name: '1판과 2판 비교', exact: true })
      await compare.click()
      await expect(page.getByRole('heading', { name: '날아감 · 1판과 2판 비교' })).toBeVisible()
      await travel.getByRole('button', { name: action, exact: true }).click()
      if (action === '바꾸기') {
        await travel.getByLabel('날아감에 넣을 이펙트').selectOption({ label: '불덩이 몸통 · 값 · 2판' })
        await travel.getByRole('button', { name: '넣기', exact: true }).click()
        await expect(travel.getByText('값 · 2판', { exact: true })).toBeVisible()
      } else {
        await expect(travel.getByRole('button', { name: '고르기', exact: true })).toBeVisible()
      }
      await expect(page.getByRole('heading', { name: '이어 보기', exact: true })).toBeVisible({ timeout: 2_000 })
      await expect(page.getByTestId('fxs-caption')).not.toBeEmpty()
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect(compare).toBeVisible()
      await expect(page.getByRole('heading', { name: '이어 보기', exact: true })).toBeVisible()
    })
  })
}

test('W232 이름표에 적던 값은 화면을 떠나거나 앱을 닫아도 남고, 이름표는 손잡이에서 천천히 옮겨도 남는다', async () => {
  await withVersionedSet(async (page, app, saved) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openSet(page)
    const preview = page.getByRole('region', { name: '이어 보기' })
    const handle = preview.getByRole('button', { name: '맞는 자리 끌기' })
    const value = preview.getByRole('button', { name: '비행 거리 직접 적기' })
    const field = preview.getByRole('spinbutton', { name: '비행 거리 px' })
    await handle.hover()
    const [from, to] = [await box(handle), await box(value)]
    const [x, y] = [from.x + from.width / 2, from.y + from.height / 2]
    const [dx, dy] = [to.x + to.width / 2 - x, to.y + to.height / 2 - y]
    for (let i = 1; i <= 6; i++) {
      await page.mouse.move(x + dx * i / 6, y + dy * i / 6)
      await page.waitForTimeout(650)
      await expect(value).toBeVisible()
    }
    await page.mouse.click(x + dx, y + dy)
    await field.fill('72')
    // 눌러 떠나면 칸의 초점이 먼저 빠지므로, 초점을 둔 채 화면만 바꾼다.
    await page.getByRole('button', { name: '라이브러리', exact: true }).evaluate((button) => (button as HTMLButtonElement).click())
    await expect(handle).toHaveCount(0)
    await expect.poll(async () => (await saved()).distance).toBe(72)
    await openSet(page)
    await handle.focus()
    await page.keyboard.press('Enter')
    await field.fill('91')
    // Esc로 버린 값은 떠나도 저장하지 않는다.
    await page.keyboard.press('Escape')
    await handle.focus()
    await page.keyboard.press('Enter')
    await expect(field).toHaveValue('72')
    await field.fill('88')
    const closed = app.waitForEvent('close')
    await app.evaluate(({ app }) => app.quit())
    await closed
    expect((await saved()).distance).toBe(88)
  })
})

test('스킬 그림 묶음: 불덩이 이어 보기가 시전 → 날아감 → 맞음 순서이고, 새 판 올리기·판 저장·색 변형·시작 모양이 된다', async () => {
  await withVersionedSet(async (page) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openSet(page)

    const head = page.getByTestId('set-head')
    await expect(head).toHaveText('스킬 그림 묶음 · 1판 · 템플릿 「불덩이」에서 시작')
    const phaseStrip = page.getByRole('group', { name: '묶음 단계' })
    await expect(phaseStrip.getByRole('button')).toHaveCount(4, { timeout: 2_000 })
    const travel = page.getByRole('region', { name: '날아감' })
    const travelTab = phaseStrip.getByRole('button', { name: '날아감', exact: true })
    await expect(travel).toHaveCount(0)
    await expect(travelTab).toContainText('새 2판')
    await travelTab.click()
    await expect(travel.getByText('값 · 1판을 씀')).toBeVisible()
    await expect(page.getByRole('region', { name: '시전' })).toHaveCount(0)
    const canvas = page.getByTestId('effect-stage-canvas')
    const save = page.getByRole('button', { name: '판으로 저장', exact: true })
    const send = page.getByRole('button', { name: '게임에 보내기', exact: true })
    for (const [width, height] of [[1280, 760], [1440, 900]]) {
      await page.setViewportSize({ width, height })
      await shot(page, `m33c-set-${width}`)
      for (const control of [phaseStrip, canvas, save, send, travel.getByRole('button', { name: '편집', exact: true }),
        travel.getByRole('button', { name: '경로 고르기', exact: true })]) {
        await expect(control).toBeInViewport({ ratio: 1 })
      }
      const stage = await box(canvas)
      const phases = await Promise.all((await phaseStrip.getByRole('button').all()).map(box))
      for (const phase of phases) expect(phase.y).toBe(phases[0].y)
      expect(phases[0].y).toBeGreaterThan(stage.y + stage.height)
    }
    await travel.getByRole('button', { name: '편집', exact: true }).click()
    await expect(page.locator('.ws .crumb').getByText('불덩이 몸통', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await expect(head).toHaveText('스킬 그림 묶음 · 1판 · 템플릿 「불덩이」에서 시작')
    await travelTab.click()

    // 이어 보기: stepping through the chain, the caption names the phases in order.
    const preview = page.getByRole('region', { name: '이어 보기' })
    await preview.getByRole('button', { name: '장면·보기 설정', exact: true }).click()
    const settings = preview.getByRole('group', { name: '장면·보기 설정' })
    await expect(settings.getByLabel('대상', { exact: true })).toBeVisible()
    await expect(settings.getByLabel('붙는 곳', { exact: true })).toHaveCount(0)
    await expect(preview.getByTestId('fxs-summary')).toHaveText(/^캐릭터 위 · [^·]+ · 속도 /)
    await preview.getByRole('button', { name: '설정 닫기', exact: true }).click()
    // W232: 맞는 자리를 끌면 비행 거리, 「날아감」 끝을 끌면 비행 시간. 저장한 뒤 처음 값으로 되돌린다.
    const distance = preview.getByRole('button', { name: '비행 거리 직접 적기' })
    const flight = preview.getByRole('button', { name: '비행 시간 직접 적기' })
    const write = async (handle: string, tag: string, unit: string, value: string): Promise<void> => {
      await preview.getByRole('button', { name: handle }).focus()
      await preview.getByRole('button', { name: `${tag} 직접 적기` }).click()
      await preview.getByRole('spinbutton', { name: `${tag} ${unit}` }).fill(value)
      await page.keyboard.press('Enter')
    }
    const pull = async (handle: string, dx: number): Promise<void> => {
      const at = await box(preview.getByRole('button', { name: handle }))
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
      await page.mouse.down()
      await page.mouse.move(at.x + at.width / 2 + dx, at.y + at.height / 2, { steps: 5 })
      await page.mouse.up()
      const now = await box(preview.getByRole('button', { name: handle }))
      expect(Math.abs(now.x - at.x - dx)).toBeLessThan(4)
    }
    await preview.getByRole('button', { name: '맞는 자리 끌기' }).focus()
    const firstDistance = (await distance.textContent())!
    await pull('맞는 자리 끌기', 30)
    await expect(distance).not.toHaveText(firstDistance)
    await write('맞는 자리 끌기', '비행 거리', 'px', firstDistance.replace('px', ''))
    await expect(distance).toHaveText(firstDistance)
    await pull('비행 시간 끌기', 40)
    await expect(flight).not.toHaveText('600ms')
    await write('비행 시간 끌기', '비행 시간', 'ms', '0')
    await expect(preview.locator('.effect-set-strip > span')).toHaveText(['시전 320ms', '날아감 0ms', '맞음 380ms'])
    await write('비행 시간 끌기', '비행 시간', 'ms', '600')
    /** Steps cut by cut through one whole 날아감 and gives the stage picture at its middle cut. */
    const flightMiddle = async (): Promise<Buffer> => {
      const caption = page.getByTestId('fxs-caption')
      const next = preview.getByRole('button', { name: '컷 ▶', exact: true })
      for (let i = 0; i < 200 && (await caption.textContent()) === '날아감'; i++) await next.click()
      for (let i = 0; i < 200 && (await caption.textContent()) !== '날아감'; i++) await next.click()
      const shots: Buffer[] = []
      for (let i = 0; i < 200 && (await caption.textContent()) === '날아감'; i++) {
        shots.push(await page.getByTestId('effect-stage-canvas').screenshot())
        await next.click()
      }
      expect(shots.length).toBeGreaterThan(2)
      return shots[Math.floor(shots.length / 2)]
    }
    await expect(preview.locator('.effect-set-strip > span')).toHaveText(['시전 320ms', '날아감 600ms', '맞음 380ms'])
    const caption = page.getByTestId('fxs-caption')
    await preview.getByRole('button', { name: '컷 ▶', exact: true }).scrollIntoViewIfNeeded()
    const stagePlace = await box(page.getByTestId('effect-stage-canvas'))
    await preview.getByRole('button', { name: '멈춤', exact: true }).click()
    const time = preview.getByRole('slider', { name: '시간' })
    await time.press('Home')
    await expect(time).toHaveValue('0')
    const seen: string[] = []
    for (let i = 0; i < 80 && !seen.includes('맞음'); i++) {
      const text = (await caption.textContent()) ?? ''
      if (text && seen.at(-1) !== text) seen.push(text)
      await preview.getByRole('button', { name: '컷 ▶', exact: true }).click()
    }
    expect(seen.filter((t) => t !== '동작')).toEqual(['시전', '날아감', '맞음'])
    expect(await box(page.getByTestId('effect-stage-canvas'))).toEqual(stagePlace)

    // 판 비교, then 올리기: the set's version changes only now, and 되돌리기 takes it back.
    await page.setViewportSize({ width: 1280, height: 760 })
    await travel.getByRole('button', { name: '1판과 2판 비교', exact: true }).click()
    await expect(preview.getByRole('heading', { name: '날아감 · 1판과 2판 비교' })).toBeVisible()
    await expect(phaseStrip).toBeInViewport({ ratio: 1 })
    await travel.getByRole('button', { name: '2판으로 올리기', exact: true }).click()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(travel.getByText('값 · 2판')).toBeVisible()
    await expect(save).toBeEnabled()
    await page.getByRole('button', { name: '되돌리기', exact: true }).click()
    await expect(travelTab).toContainText('새 2판')
    await expect(save).toBeDisabled()
    await page.getByRole('button', { name: '다시 하기', exact: true }).click()
    await save.click()
    await expect(head).toHaveText('스킬 그림 묶음 · 2판 · 템플릿 「불덩이」에서 시작')

    // 날아감 길: 저장한 경로를 고르면 그 이름이 적히고, 「곧게로 되돌리기」로 돌아간다.
    await travel.getByRole('button', { name: '경로 고르기', exact: true }).click()
    const picker = page.getByRole('dialog', { name: '경로 고르기' })
    await picker.getByRole('button', { name: '포물선', exact: true }).click()
    await shot(page, 'path-picker-travel')
    await picker.getByRole('button', { name: '이 경로 쓰기', exact: true }).click()
    await expect(travel.getByTestId('travel-path')).toHaveText('길 · 포물선 1판')
    // 이어 보기는 길로 날고, 비행 거리와 시간은 길에서 온다.
    await expect(preview.locator('.effect-set-strip > span')).toHaveText(['시전 320ms', '날아감 500ms', '맞음 380ms'])
    await preview.getByRole('button', { name: '맞는 자리 끌기' }).focus()
    await expect(distance).toHaveText('80px')
    await expect(distance).toHaveAttribute('aria-disabled', 'true')
    await expect(preview.getByRole('button', { name: '맞는 자리 끌기' })).toHaveAttribute('aria-disabled', 'true')
    const curved = await flightMiddle()
    if (process.env.AIXEL_E2E_TRAVEL_SHOT) await writeFile(process.env.AIXEL_E2E_TRAVEL_SHOT, curved)
    await travel.getByRole('button', { name: '곧게로 되돌리기', exact: true }).click()
    await expect(travel.getByTestId('travel-path')).toHaveText('길 · 곧게')
    await expect(preview.locator('.effect-set-strip > span')).toHaveText(['시전 320ms', '날아감 600ms', '맞음 380ms'])
    await expect(preview.getByRole('button', { name: '맞는 자리 끌기' })).not.toHaveAttribute('aria-disabled', 'true')
    // 날아감 한가운데의 무대는 굽은 길과 곧은 길에서 다르다(몸통이 길의 꼭대기에 있음).
    const straight = await flightMiddle()
    if (process.env.AIXEL_E2E_TRAVEL_SHOT) await writeFile(process.env.AIXEL_E2E_TRAVEL_SHOT.replace(/\.png$/, '-straight.png'), straight)
    expect(curved.equals(straight)).toBe(false)

    // 사라짐 [새로]: a start shape becomes a new value effect in the phase.
    const end = page.getByRole('region', { name: '사라짐' })
    const endTab = phaseStrip.getByRole('button', { name: '사라짐', exact: true })
    await endTab.click()
    await expect(travel).toHaveCount(0)
    await end.getByRole('button', { name: '새로', exact: true }).click()
    await end.getByLabel('사라짐 시작 모양').selectOption({ label: '바닥 먼지' })
    await end.getByRole('button', { name: '만들어 넣기', exact: true }).click()
    await expect(endTab).toContainText('불덩이 사라짐')
    await expect(preview.locator('.effect-set-strip > span')).toHaveText(['시전 320ms', '날아감 600ms', '맞음 380ms', '사라짐 420ms'])

    // 묶음 색 변형: a shorter window exercises scrolling the details under the pinned preview.
    await page.setViewportSize({ width: 1280, height: 680 })
    await page.getByText('묶음 색 변형 만들기').click()
    const variant = page.getByRole('region', { name: '묶음 색 변형' })
    await expect(variant.getByRole('button', { name: '→ 그림자', exact: true })).toHaveCount(0)
    await variant.getByRole('button', { name: '→ 얼음', exact: true }).click()
    await variant.getByLabel('새 묶음 이름').fill('얼음덩이')
    const details = page.locator('.effect-set-details')
    await details.evaluate((element) => element.scrollTo(0, element.scrollHeight))
    await expect.poll(() => details.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    for (const control of [canvas, save, send]) await expect(control).toBeInViewport({ ratio: 1 })
    await shot(page, 'm33c-set-scrolled-1280')
    await variant.getByRole('button', { name: '얼음덩이 만들기', exact: true }).click()
    await expect(head).toHaveText('스킬 그림 묶음 · 1판 · 원본: 불덩이')
    await expect(travelTab).toContainText('불덩이 몸통 (얼음덩이)')
    await shot(page, 'm33c-variant')

    // 시작 모양 관리: 기본은 지우지 못하고, 복제한 것은 바로 아래에서 이름을 바꾸고 올린다.
    await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
    await expect(page.getByRole('tab', { name: /^에셋 / })).toHaveAttribute('aria-selected', 'true')
    await expect(page.getByRole('button', { name: '시작 모양 관리' })).toHaveCount(0)
    await openNewAsset(page)
    await page.getByRole('button', { name: '이펙트', exact: true }).click()
    await pickMethod(page, '값으로 만들기', '만드는 법')
    await page.getByRole('button', { name: '시작 모양 관리', exact: true }).click()
    const list = page.getByRole('region', { name: '시작 모양 목록' })
    const picked = page.getByRole('region', { name: '고른 시작 모양' })
    await list.getByRole('button', { name: /충격파 고리/ }).click()
    await expect(picked.getByRole('button', { name: '지우기', exact: true })).toBeDisabled()
    await expect(picked.getByLabel('시작 모양 이름')).toBeDisabled()
    await picked.getByRole('button', { name: '복제', exact: true }).click()
    await expect(list.locator('.start-shape-row').nth(1)).toContainText('2 충격파 고리 복제 ← 고름')
    await picked.getByLabel('시작 모양 이름').fill('큰 고리')
    await picked.getByRole('button', { name: '이름 바꾸기', exact: true }).click()
    await picked.getByRole('button', { name: '위로', exact: true }).click()
    await expect(list.locator('.start-shape-row').first()).toContainText('1 큰 고리 ← 고름')
    await expect(list.locator('.start-shape-row').first()).toContainText('내가 만듦')
    await page.setViewportSize({ width: 1440, height: 900 })
    await shot(page, 'm33c-start-shapes')
    if (process.env.W102_SHOTS) await page.screenshot({ path: join(process.env.W102_SHOTS, 'a-start-shapes.png') })

    await expect(page.getByText('시작 모양으로 저장', { exact: true })).toHaveCount(0)
    const removeShape = picked.getByRole('button', { name: '지우기', exact: true })
    let prompt = ''
    page.once('dialog', async (dialog) => { prompt = dialog.message(); await dialog.dismiss() })
    await removeShape.click()
    expect(prompt).toBe('「큰 고리」 시작 모양을 지울까요?')
    await expect(list.getByRole('button', { name: /큰 고리/ })).toBeVisible()
    page.once('dialog', (dialog) => dialog.accept())
    await removeShape.click()
    await expect(list.getByRole('button', { name: /큰 고리/ })).toHaveCount(0)
  })
})
