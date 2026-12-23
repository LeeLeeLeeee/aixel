import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { createKindAsset } from '../../src/core/stages/kinds'
import { confirmedMaterial } from '../fixtures/confirmedMaterial'
import type { KindSettings } from '../../src/shared/kinds'

registerBuiltinMethods()
let temp: string
let root: string
let app: ElectronApplication
let page: Page
let before: string[]

async function contents(dir: string): Promise<string[]> {
  const entries = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return (await Promise.all(entries.map(async ({ parentPath, name }) => `${join(parentPath, name)} ${(await readFile(join(parentPath, name))).toString('base64')}`))).sort()
}

/** A 시안 drawn as text, each letter a block of `size` cells. */
function drawn(rows: string[], colors: Record<string, string>, size = 24): Uint8Array {
  const image = blankImage(rows[0].length * size, rows.length * size)
  rows.forEach((row, y) => [...row].forEach((letter, x) => {
    if (!colors[letter]) return
    for (let i = 0; i < size * size; i++) setPixel(image, x * size + i % size, y * size + Math.floor(i / size), colors[letter])
  }))
  return encodePng(image)
}

const SWORD = drawn([
  '............ooo', '...........osso', '..........osSso', '.........osSso.', '........osSso..', '.......osSso...', '......osSso....', '.....osSso.....',
  '.oo.osSso......', 'oggosSso.......', '.oggoso........', '..oggo.........', '.obogo.........', 'oboo.oo........', 'ooo............'
], { o: '#14121a', s: '#dde3ec', S: '#a3abbb', g: '#e8c45a', b: '#8a5a36' })
const LAMP = drawn([
  '....oooooo....', '...oyyyyyyo...', '..oyywwwwyyo..', '..oywwwwwwyo..', '..oyywwwwyyo..', '...oyyyyyyo...', '....oooooo....', '......bb......',
  '......bb......', '......bb......', '......bb......', '......bb......', '......bb......', '.....bbbb.....', '....obbbbo....', '...oooooooo...'
], { o: '#14121a', y: '#e8c45a', w: '#dde3ec', b: '#5a3622' })

const FLAME = drawn([
  '.......r........', '......rr...r....', '...r..ror..rr...', '...rr.roorroor..', '..roorooooooor..', '..rooooyyooooor.', '.rooyyyyyyyooor.', '.rooyyywwyyyoor.',
  '.royyywwwwyyyor.', '.royyywwwwyyyor.', '..royyywwyyyor..', '...rooyyyyoor...', '....rrooorr.....'
], { r: '#8a3a20', o: '#c0602e', y: '#e8c45a', w: '#dde3ec' })

test.beforeAll(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'aixel-w108-kinds-e2e-')))
  root = (await createLibrary(join(temp, 'library'), '옵션 시험')).root
  await mkdir(libraryPaths.profiles(root), { recursive: true })
  await writeFile(join(libraryPaths.profiles(root), 'game.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'game', name: '숲의 기사', version: 1, view: 'top', camera: 'top-down', tileSize: { width: 16, height: 16 },
    palette: ['#14121a', '#dde3ec', '#a3abbb', '#e8c45a', '#8a5a36', '#5a3622', '#5f7a45', '#3d5230'], style: '어두운 숲', referenceHeight: 48, characters: [], items: []
  }))
  const make = (name: string, settings: KindSettings, startingPng: Uint8Array) => createKindAsset({ root, name, request: name, gameId: 'game', settings, startingPng })
  await make('은빛 검', { kind: 'item', item: { size: 32, held: true, madeFor: null } }, SWORD)
  await make('가로등', { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 1, view: 'top-down', light: null, exitFrame: false } }, LAMP)
  await make('불꽃', { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 6, durationMs: 100, loop: true } }, FLAME)
  await confirmedMaterial(root, '이끼 돌', 'upper', 16, '#5f7a45', '#3d5230')
  await confirmedMaterial(root, '흙바닥', 'upper', 16, '#8a5a36', '#5a3622')
  app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'electron')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
  page = await app.firstWindow()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900))
  await expect(page.locator('.lib-new')).toBeVisible()
  await page.getByRole('button', { name: '설정', exact: true }).click()
  await page.getByRole('button', { name: '옵션 확인' }).click()
  await expect(why('초기 자세')).toBeVisible(slow)
  // The library list holds short locks while it opens; two equal readings mean they are gone.
  await expect(async () => {
    before = await contents(root)
    expect(await contents(root)).toEqual(before)
  }).toPass(slow)
})
test.afterAll(async () => {
  await app?.close()
  await rm(temp, { recursive: true, force: true })
})

const panel = () => page.getByRole('tabpanel').filter({ visible: true })
const why = (label: string) => panel().getByRole('region', { name: '까닭' }).getByRole('listitem').filter({ hasText: label })
const pick = (label: string, side: string, value: string) => panel().getByLabel(`${label} · ${side} 설정`).selectOption({ label: value })
const slow = { timeout: 30_000 }

async function openTab(name: string): Promise<void> {
  await page.getByRole('tab', { name, exact: true }).click()
}
async function finish(name: string): Promise<void> {
  await expect(panel().locator('.lab-main')).toHaveAttribute('aria-busy', 'false', slow)
  await panel().locator('.lab-main').evaluate((main) => { main.scrollTop = 0 })
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
  expect(await contents(root)).toEqual(before)
}

test('아이템', async () => {
  await openTab('아이템')
  await expect(why('손에 들기')).toContainText('시안 AI에 전달되지 않음', slow)
  await expect(why('손에 들기')).toContainText('마무리 AI의 요청 글')
  await expect(panel().getByLabel('지금 설정의 마무리 요청 글')).toBeVisible()
  await expect(why('손에 들기')).toBeInViewport()
  await expect(panel().getByLabel('들 캐릭터 · 견줄 설정')).toBeDisabled()
  await pick('캔버스 크기', '견줄', '16×16px')
  await expect(why('캔버스 크기')).toContainText('캔버스 바뀜', slow)
  await finish('item')
})

test('소품', async () => {
  await openTab('소품')
  await expect(why('빛')).toContainText('게임에 보내는 값 바뀜', slow)
  await expect(panel().getByLabel('견줄 설정의 게임에 보내는 값').locator('mark')).not.toHaveCount(0)
  await expect(panel().getByLabel('바닥에 눕힘 · 견줄 설정')).toHaveCount(0)
  await pick('방 출구 문틀', '견줄', '켬')
  await expect(panel().getByLabel('바닥에 눕힘 · 견줄 설정')).toBeVisible()
  await pick('방 출구 문틀', '견줄', '끔')
  await panel().getByLabel('가로 칸 · 견줄 설정').fill('9')
  await expect(panel().getByRole('status')).toContainText('견줄 설정 ·')
  await panel().getByLabel('가로 칸 · 견줄 설정').fill('2')
  await expect(why('가로 칸')).toContainText('캔버스 바뀜', slow)
  await finish('prop')
})

test('타일셋', async () => {
  await openTab('타일셋')
  // Materials in words are made first, so the layout waits for their tileset.
  await expect(why('타일 구성')).toContainText('AI에 전달되지 않음 · 재질을 확정한 뒤 타일셋에 적용합니다.', slow)
  await panel().getByLabel('위 재질 설명 · 견줄 설정').fill('이끼 낀 돌바닥')
  await expect(why('위 재질 설명')).toContainText('문장 바뀜', slow)
  await expect(panel().getByLabel('견줄 설정의 요청 글').locator('mark')).not.toHaveCount(0)
  await expect(panel().getByText('재질을 확정하면 두 재질을 이어 타일셋을 만듭니다.').first()).toBeVisible()
  await pick('움직임', '견줄', '흐르는 물')
  await expect(why('움직임')).toContainText('재질을 확정한 뒤 타일셋에 적용합니다.', slow)
  // With both materials confirmed the app joins them: the layout and the motion change the tileset itself.
  for (const side of ['지금', '견줄']) {
    await pick('위 재질', side, '이끼 돌 · 1판')
    await pick('아래 재질', side, '흙바닥 · 1판')
  }
  await expect(why('타일 구성')).toContainText('캔버스 바뀜', slow)
  await expect(why('움직임')).toContainText('단계 바뀜', slow)
  await finish('tileset')
  await pick('위 재질', '견줄', '말로 설명')
  await panel().getByLabel('위 재질 설명 · 견줄 설정').fill('')
  await expect(panel().getByRole('status')).toContainText('견줄 설정 ·')
})

test('벽 세트', async () => {
  await openTab('벽 세트')
  await expect(why('벽 모양')).toContainText('문장 바뀜', slow)
  await expect(panel().getByLabel('앞면 높이 · 견줄 설정')).toBeVisible()
  await pick('벽 모양', '견줄', '상자 안')
  await expect(panel().getByLabel('앞면 높이 · 견줄 설정')).toHaveCount(0)
  await pick('재질', '지금', '이끼 돌 · 1판')
  await pick('재질', '견줄', '이끼 돌 · 1판')
  await pick('견본 방의 바닥', '견줄', '흙바닥')
  await expect(why('견본 방의 바닥')).toContainText('앱이 만든 그림 바뀜', slow)
  await expect(panel().getByRole('img', { name: '견줄 설정의 견본 방' })).toBeVisible()
  await finish('wall')
})

test('이펙트', async () => {
  await openTab('이펙트')
  await expect(why('컷 수')).toContainText('프레임 AI의 요청 글', slow)
  await pick('재생', '견줄', '한 번')
  await expect(why('재생')).toContainText('AI에 전달되지 않음', slow)
  await finish('effect')
})

test('동작', async () => {
  await openTab('동작')
  await expect(why('보폭')).toContainText('칸 바뀜', slow)
  await pick('과장', '견줄', '0.5')
  await expect(why('과장')).toContainText('칸 바뀜')
  await panel().getByLabel('자세 요청 · 견줄 설정').fill('다리를 절며 걷기')
  await expect(panel().getByLabel('견줄 설정의 자세 요청 글', { exact: true }).locator('mark')).toHaveCount(1, slow)
  await panel().getByLabel('재생', { exact: true }).uncheck()
  await finish('motion')
  await panel().getByLabel('기본 동작').selectOption({ label: '네발 공격 (물기)' })
  await expect(panel().getByLabel('웅크림 · 지금 설정')).toBeVisible()
})
