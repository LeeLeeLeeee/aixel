// 4판 (2026-12-11): 라이브러리, 새 에셋, 이펙트, 타일셋.
// 4-2 그림 방식, 만드는 법, 타일 구성에 한 줄 설명. 꺼진 선택지는 까닭을 글자로.
// 4-3 값 이펙트 템플릿 카드는 그림과 이름이 한 카드 안.
// 4-4 시작 모양 썸네일이 비지 않음.
// 4-7 스킬 그림 묶음에 저장 안 한 고친 것이 있으면 주황 단추는 「판으로 저장」.
// 4-10 레이어 소품 「이음새 보기」, 4-11 레이어 이펙트 가운데 선과 투명도 막대는 패널 안.
// 4-13 레이어 목록에서 화살표 키는 자리를 옮기고, 안내 글도 그렇게 말함.
// 4-6 타일셋 조립 카드는 이어 붙인 섬과 타일 시트 전체를 함께 보여 줌.
// 4-5 라이브러리 오른쪽에는 새 에셋 양식만, 나머지는 위쪽 탭.
// 4-8 값 이펙트의 「팔레트 고르지 않음」은 층에 정한 색을 씀.
// 라이브러리와 앱 사용자 폴더는 임시 폴더.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createValueEffectV1 } from '../../src/core/effectAssets'
import { createEffectSet } from '../../src/core/effectSets'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { tilesetComposed } from '../../src/core/kinds/tileReferences'
import { versionRef } from '../../src/core/stages/state'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { layeredEffect, magicCircle } from '../fixtures/layeredEffects'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { templateEffect } from '../../src/shared/effectTemplates'
import { inPanel, openNewAsset, openPart, pickMethod, pickOtherBody } from './newAsset'

type App = Awaited<ReturnType<typeof electron.launch>>

async function withApp(name: string, setup: (lib: Library, temp: string) => Promise<void>, run: (page: Page) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), `aixel-e2e-p4-${name}-`))
  let app: App | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await setup(lib, temp)
    const userData = join(temp, 'user')
    await mkdir(userData)
    if (name === 'layers' || name === 'tileset') await writeTestSettings(userData)
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    page.setDefaultTimeout(10_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await run(page)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const tab = (page: Page, name: string | RegExp) => page.getByRole('tab', { name, exact: typeof name === 'string' })

/** Cells a canvas has painted (alpha above 0). */
const painted = (canvas: ReturnType<Page['locator']>) => canvas.evaluate((el: HTMLCanvasElement) => {
  const data = el.getContext('2d')!.getImageData(0, 0, el.width, el.height).data
  let n = 0
  for (let i = 3; i < data.length; i += 4) if (data[i] > 0) n++
  return n
})

test('4-5: 오른쪽은 새 에셋 양식만, 내보내기·팔레트·몸 틀·자세·동작·정리는 위쪽 탭', async () => {
  await withApp('tabs', async () => {}, async (page) => {
    // W66 (U6b): the form is its own screen, opened from 「새 에셋 만들기」.
    const side = page.locator('.new-screen')
    await openNewAsset(page)
    await expect(side.getByRole('heading', { name: '새 에셋 만들기' })).toBeVisible()
    for (const selector of ['.export-card', '.pal-card', '.mannequin-card', '.cleanup-card']) await expect(side.locator(selector)).toHaveCount(0)
    await button(page, '그만두기').click()
    await expect(tab(page, /^에셋 0/)).toHaveAttribute('aria-selected', 'true')
    const cards: [string, string][] = [['내보내기', '.export-card'], ['팔레트', '[aria-label="팔레트"]'],
      ['몸 틀', '.mannequin-plan-row:first-child'], ['자세·동작', '[aria-label="기본 동작"]'], ['정리', '.cleanup-card']]
    for (const [name, selector] of cards) {
      await tab(page, name).click()
      await expect(tab(page, name)).toHaveAttribute('aria-selected', 'true')
      await expect(page.locator('.lib-main').locator(selector)).toBeVisible()
    }
    // The new-asset form points at the 몸 틀 tab and opens it.
    await tab(page, /^에셋/).click()
    await openNewAsset(page)
    await pickOtherBody(page, '몸 틀 없음 (나중에 더할 수 있음)')
    await side.getByRole('button', { name: '그림으로 새 몸 틀' }).click()
    await expect(page.locator('.lib-main').getByRole('form', { name: '몸 그림 요청' })).toBeVisible()
    await expect(page.getByLabel('몸 틀 이름')).toBeFocused()
  })
})

test('4-2, 4-8: 그림 방식과 이펙트 시작 방식 선택, 값 이펙트 팔레트는 레이어 색', async () => {
  await withApp('words', async () => {}, async (page) => {
    await openNewAsset(page)
    const side = page.locator('.new-screen')
    const methods = page.getByRole('group', { name: '그림 방식' })
    await button(page, '그림 방식').click()
    await expect(methods.getByRole('button', { name: '픽셀', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(methods.getByRole('button', { name: '2D 그림', exact: true })).toBeDisabled()
    await expect(methods.getByRole('button', { name: '2D 그림', exact: true })).toContainText('2D 캐릭터 그림을 게임에 등록하는 방법이 아직 없습니다.')
    await methods.getByRole('button', { name: '내 그림 가져오기', exact: true }).click()
    await expect(button(page, '그림 세트 가져오기')).toBeDisabled()
    await pickMethod(page, '3D')
    await expect(button(page, 'GLB 파일 고르기')).toBeVisible()
    await expect(side).not.toContainText('2D 에셋')

    await button(page, '소품').click()
    await button(page, '그림 방식').click()
    await expect(methods.getByRole('button', { name: '3D', exact: true })).toBeDisabled()
    await expect(methods.getByRole('button', { name: '3D', exact: true })).toContainText('3D는 지금 캐릭터만 만들 수 있습니다.')
    await page.keyboard.press('Escape')
    await expect(side.getByRole('checkbox', { name: '그림자', exact: true })).toHaveCount(0)
    await openPart(page, 'view')
    await expect(side.locator('.new-stage-panel').getByRole('group', { name: '시점' })).toBeVisible()

    await button(page, '이펙트').click()
    for (const mode of ['값으로 만들기', '그림으로 만들기', '레이어로 만들기', '스킬 그림 묶음']) {
      await pickMethod(page, mode, '만드는 법')
      await expect(button(page, '만드는 법')).toHaveText(`${mode} ▾`)
    }
    await pickMethod(page, '값으로 만들기', '만드는 법')
    await expect(side.getByRole('combobox', { name: /^팔레트/ }).locator('option').last()).toHaveText('고르지 않음 (레이어 색 그대로)')
    await expect(side).not.toContainText('시안에서 제안')

    await button(page, '타일셋').click()
    // W84 rfcover: a side-view game's tileset starts over 「빈 곳」, which is 16장 only: there is no 조각 판 to choose on.
    await openPart(page, 'lower')
    await expect(inPanel(page, '빈 곳')).toHaveAttribute('aria-pressed', 'true')
    await expect(side.getByRole('combobox', { name: '아래 재질', exact: true })).toHaveCount(0)
    await expect(side).toContainText('재질부터 만들고 확정 뒤 AI 타일')
    await expect(page.locator('.new-stage [data-s="layout"]')).toHaveCount(0)
    await expect(side.getByRole('textbox', { name: '만들 재질 설명' })).toBeVisible()
    await inPanel(page, '재질').click()
    await openPart(page, 'layout')
    await expect(inPanel(page, '16장 · 꼭짓점')).toHaveAttribute('aria-pressed', 'true')
    await expect(inPanel(page, '47장 · 여덟 이웃')).toBeEnabled()
    for (const [part, label, material] of [['upper', '위 재질', '잔디'], ['lower', '아래 재질', '물']]) {
      await openPart(page, part)
      await expect(side.getByRole('combobox', { name: label, exact: true })).toHaveValue('')
      const description = side.getByRole('textbox', { name: `${label} 설명` })
      await description.fill(material)
      await expect(description).toHaveValue(material)
    }
  })
})

test('값 이펙트의 색 변형에서 현재 색 프리셋만 고를 수 있다', async () => {
  const name = '색 변형 원본'
  await withApp('color-preset', async (lib) => {
    const document = templateEffect('fireball', 'travel')
    if (!document) throw new Error('불덩이의 날아가는 이펙트가 필요합니다.')
    await createValueEffectV1(lib, { name, document: { ...document, name } })
  }, async (page) => {
    await button(page, name).click()
    await button(page, '값 메뉴').click()
    await button(page, '색 변형 만들기').click()
    const colors = page.getByRole('combobox', { name: '바꿀 색' })
    await expect(colors.locator('option')).toHaveText(['얼음', '독', '번개', '불'])
    await colors.selectOption('lightning')
    await expect(colors).toHaveValue('lightning')
  })
})

test('4-3, 4-4: 템플릿 카드는 그림과 이름이 한 카드 안, 시작 모양 썸네일은 비지 않음', async () => {
  await withApp('shapes', async () => {}, async (page) => {
    await openNewAsset(page)
    await button(page, '이펙트').click()
    await pickMethod(page, '값으로 만들기', '만드는 법')
    const choices = page.locator('[aria-label="시작 모양"]').getByRole('button')
    await expect(button(page, '직접 그리기')).toHaveAttribute('aria-pressed', 'true')
    const cards = choices.filter({ has: page.locator('canvas') })
    await expect(cards).toHaveCount(7)
    const boxes = await cards.evaluateAll((buttons) => buttons.map((b) => {
      const card = b.getBoundingClientRect()
      const parts = [b.querySelector('canvas')!, b.querySelector('span')!].map((el) => el.getBoundingClientRect())
      return { card: { top: card.top, bottom: card.bottom, left: card.left, right: card.right }, inside: parts.every((r) => r.top >= card.top - 0.5 && r.bottom <= card.bottom + 0.5 && r.left >= card.left - 0.5 && r.right <= card.right + 0.5) }
    }))
    for (const [i, box] of boxes.entries()) {
      expect(box.inside, `카드 ${i + 1}`).toBe(true)
      for (const other of boxes.slice(i + 1)) {
        const overlap = box.card.left < other.card.right && other.card.left < box.card.right && box.card.top < other.card.bottom && other.card.top < box.card.bottom
        expect(overlap, `카드 ${i + 1}이 다른 카드와 겹침`).toBe(false)
      }
    }
    for (const i of [0, 3, 4]) expect(await painted(cards.nth(i).locator('canvas')), `카드 ${i + 1}`).toBeGreaterThan(8)

    await cards.nth(3).click()
    const nameInput = page.getByRole('textbox', { name: '이름', exact: true })
    await nameInput.fill('시험용 고리')
    await button(page, '시작 모양 관리').click()
    const list = page.getByRole('region', { name: '시작 모양 목록' })
    for (const name of ['충격파 고리', '휘두르기 궤적', '충격선']) {
      const thumb = list.getByRole('img', { name, exact: true })
      await expect(thumb).toBeVisible()
      await expect.poll(() => painted(thumb), name).toBeGreaterThan(8)
    }
    await expect(button(page, '새 에셋 만들기')).toBeVisible()
    await button(page, '새 에셋 만들기').click()
    await expect(cards.nth(3)).toHaveAttribute('aria-pressed', 'true')
    await expect(nameInput).toHaveValue('시험용 고리')
    await button(page, '그만두기').click()
    await expect(page.locator('.lib-main')).toBeVisible()
    await expect(button(page, '시작 모양 관리')).toHaveCount(0)
  })
})

test('4-7: 묶음에 저장 안 한 고친 것이 있으면 주황 단추는 「판으로 저장」, 단추 자리는 그대로', async () => {
  await withApp('set-save', async (lib) => { await createEffectSet(lib, { template: 'fireball', name: '불덩이' }) }, async (page) => {
    // 묶음은 탭 없이 에셋 목록의 한 줄입니다.
    await page.getByRole('row').getByRole('button', { name: '불덩이', exact: true }).click()
    const head = page.locator('.effect-set-head')
    const save = head.getByRole('button', { name: '판으로 저장', exact: true })
    const send = head.getByRole('button', { name: '게임에 보내기', exact: true })
    await expect(send).toHaveClass(/btn-primary/)
    await expect(save).not.toHaveClass(/btn-primary/)
    await expect(save).toBeDisabled()
    const before = [await save.boundingBox(), await send.boundingBox()]
    await page.getByRole('region', { name: '시전' }).getByRole('button', { name: '비우기', exact: true }).click()
    await expect(save).toBeEnabled()
    await expect(save).toHaveClass(/btn-primary/)
    await expect(send).not.toHaveClass(/btn-primary/)
    await expect(head.locator('.btn-primary')).toHaveCount(1)
    expect([await save.boundingBox(), await send.boundingBox()]).toEqual(before)
    await save.click()
    await expect(save).toBeDisabled()
    await expect(send).toHaveClass(/btn-primary/)
  })
})

/** Elements matching `selector` whose right or bottom edge runs past the nearest `section`. */
const outside = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.flatMap((el) => {
  const panel = el.closest('section')!.getBoundingClientRect()
  const box = el.getBoundingClientRect()
  return box.width && (box.right > panel.right + 0.5 || box.left < panel.left - 0.5) ? [el.textContent?.trim() || el.getAttribute('aria-label') || el.tagName] : []
}))

test('4-10, 4-11, 4-13: 레이어 화면 단추와 막대는 패널 안, 목록의 화살표 키는 자리 옮기기', async () => {
  test.setTimeout(120_000)
  await withApp('layers', async (lib) => {
    const { asset } = await createKindAsset({
      root: lib.root, name: '바위 폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, view: 'quarter', light: null, exitFrame: false } }
    })
    const rock = blankImage(80, 104)
    for (let y = 20; y < 96; y++) for (let x = 14; x < 66; x++) setPixel(rock, x, y, '#6b625a')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(80, 104, ['#6b625a', '#4a8fd8'], await asset.blobs.put(encodePng(rock), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    await layeredEffect(lib, '불기둥 마법진', magicCircle)
  }, async (page) => {
    // 4-10: the flowing layer's four buttons, 이음새 보기 last, stay inside the right panel.
    await button(page, '바위 폭포').click()
    await openStage(page, /^레이어 편집$/)
    await expect(page.getByTestId('layer-editor')).toBeVisible()
    await page.getByTestId('layer-row-stream').locator('.layer-pick').click()
    await expect(page.locator('.side-buttons').getByRole('button', { name: '이음새 보기' })).toBeVisible()
    expect(await outside(page, '.side-buttons .btn')).toEqual([])

    // 4-11: the compare row's two sliders stay inside the stage panel.
    await button(page, '라이브러리').click()
    await button(page, '불기둥 마법진').click()
    await button(page, '보기').click()
    await page.getByRole('menuitem', { name: '단계 화면으로 열기', exact: true }).click()
    await expect(page.getByTestId('layer-editor')).toBeVisible()
    await expect(page.getByRole('slider', { name: '투명도' })).toBeVisible()
    expect(await outside(page, '.fxs-compare-row input[type=range], .fxs-compare-row .fxs-field')).toEqual([])

    // 4-13: the chosen layer moves with the arrow keys and the layer order stays.
    const list = page.locator('.layer-list')
    const rows = () => list.locator('[data-testid^="layer-row-"]').evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')))
    const order = await rows()
    const first = list.locator('.layer-row:not(.layer-row-character) .layer-pick').first()
    await first.click()
    await expect(first).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByTestId('layer-move-state')).toHaveAttribute('title', /화살표 1픽셀/)
    const x = Number(await page.getByLabel('위치 x').inputValue())
    await first.focus()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByLabel('위치 x')).toHaveValue(String(x + 1))
    expect(await rows()).toEqual(order)
  })
})

test('4-6: 타일 시트 16장을 네 줄로 보고 그 자리에서 타일을 고른다', async () => {
  await withApp('tileset', async (lib) => {
    const tileset = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'words', description: '돌바닥' }, lower: { source: 'words', description: '물' } } as const
    const { asset } = await createKindAsset({
      root: lib.root, name: '돌섬', request: '돌바닥이 물을 둘러싼 섬', gameId: null,
      settings: { kind: 'tileset', tileset }
    })
    const colors = ['#5b6b7a', '#9aa5b8', '#2f5f8f', '#ffffff']
    const tile = (i: number) => {
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, colors[(x + y + i) % 3])
      if (i === 4) setPixel(image, 1, 2, '#ffffff')
      return image
    }
    const { image: island } = tilesetComposed(tileset, tile(0), tile(1))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(island.width, island.height, colors, await asset.blobs.put(encodePng(island), 'png')), 'human')
    const source = await touch.commitVersion('human')
    const ids = Array.from({ length: 16 }, (_, i) => `t${i}`)
    const cels = Object.fromEntries(await Promise.all(ids.map(async (id, i) => [id, { image: await asset.blobs.put(encodePng(tile(i)), 'png'), x: 0, y: 0, z: 0 }] as const)))
    const doc = {
      ...pixelDocument(16, 16, colors), frames: ids.map((id) => ({ id, durationMs: 100 })),
      layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel' as const, cels }],
      finish: { kind: 'tileset' as const, tiles: ids, lower: null, variants: { upper: [], lower: [] }, weights: null, harmonized: null }
    }
    await new StageStore(asset, '05-tileset').createDraft(doc, 'human', { inputs: [versionRef(asset, source)], startedFrom: null })
  }, async (page) => {
    await button(page, '돌섬').click()
    if (!(await currentStage(page).innerText()).includes('마무리')) await openStage(page, /^마무리/)
    const grid = page.getByRole('group', { name: '조각 격자' })
    const pieces = grid.getByRole('button')
    await expect(page.locator('.tw-piece-grid')).toContainText('조각 16 · 4 × 4')
    await expect(pieces).toHaveCount(16)
    await expect(button(page, '타일 시트')).toHaveCount(0)
    const cells = await pieces.evaluateAll((els) => els.map((el) => {
      const { x, y } = el.getBoundingClientRect()
      return [x, y]
    }))
    expect(new Set(cells.map(([x]) => x)).size).toBe(4)
    expect(new Set(cells.map(([, y]) => y)).size).toBe(4)
    const cut = grid.getByRole('button', { name: '조각 5', exact: true })
    const rotate = button(page, '시계 방향 90°')
    const initial = grid.getByRole('button', { name: '조각 16', exact: true })
    await expect(initial).toHaveAttribute('aria-pressed', 'true')
    await expect(rotate).toBeEnabled()
    await expect(cut).toHaveAttribute('aria-pressed', 'false')
    await cut.click()
    await expect(initial).toHaveAttribute('aria-pressed', 'false')
    await expect(cut).toHaveAttribute('aria-pressed', 'true')
    await expect(rotate).toBeEnabled()
    await rotate.click()
    // 조각 5에만 찍은 흰 점이 시계 방향으로 90° 돌아간다.
    const pixel = (name: string, x: number, y: number) => page.getByRole('img', { name, exact: true })
      .evaluate((canvas: HTMLCanvasElement, [x, y]) => Array.from(canvas.getContext('2d')!.getImageData(x, y, 1, 1).data), [x, y])
    await expect.poll(() => pixel('바꾸기 전', 1, 2)).toEqual([255, 255, 255, 255])
    await expect.poll(() => pixel('바꾼 뒤', 13, 1)).toEqual([255, 255, 255, 255])
  })
})
