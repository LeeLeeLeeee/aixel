import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { readCandidates } from '../../src/core/stages/state'
import { inPanel, openNewAsset, openPart, pickIn, pickTool } from './newAsset'
import { requirePrereqs } from './prereqs'
import { prepareFakeAi, prepareTaskFixture, writeTestSettings } from './taskFixture'

requirePrereqs('python')
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const bricks = (width: number, height: number, [gap, lit, face]: string[] = ['#5a3830', '#c07860', '#a05c48']): Buffer => {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) setPixel(image, x, y, y % 8 === 0 ? gap : y % 8 === 1 ? lit : face)
  return encodePng(image)
}
const shot = async (page: Page, name: string): Promise<void> => {
  const folder = process.env.AIXEL_E2E_SHOTS
  if (!folder) return
  await mkdir(folder, { recursive: true })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(folder, `${name}.png`) })
}

test('W185 · 칸보다 큰 재질과 붙인 그림은 줄이지 않고 벽과 문짝 칸에 새로 그린다', async () => {
  registerBuiltinMethods()
  const old = await mkdtemp(join(tmpdir(), 'aixel-w185-'))
  execFileSync('tar', ['xzf', join(process.cwd(), 'tests/fixtures/w185/old-walls.tgz'), '-C', old])
  const fixture = await prepareTaskFixture('새로 그리기', join(old, 'old-library'))
  const { library } = fixture
  await createKindAsset({ root: library.root, name: '붙인 벽돌', request: '붉은 벽돌', gameId: null, startingPng: bricks(256, 256),
    settings: { kind: 'wall', wall: { view: 'top-down', shape: 'box', tileSize: 16, actor: null, floor: null, material: { source: 'words', description: '붉은 벽돌' } } } })
  const wallId = (JSON.parse(await readFile(join(library.root, 'w185.json'), 'utf8')) as Record<string, string>)['상자 벽 탑다운']
  const wall = (await new StageStore(await openAsset(library, wallId), '05-wall').latestVersion())!
  await createKindAsset({ root: library.root, name: '붙인 문짝', request: '나무 문', gameId: null, startingPng: bricks(64, 64),
    settings: { kind: 'door', door: { view: 'top-down', tileSize: 16, wall: wallId, leaf: '', leafWords: '나무', states: ['closed', 'open'], exitSet: 'pasted_gate' } },
    assetInputs: [{ slot: 'wall', assetId: wallId, version: { assetId: wallId, stageId: '05-wall', version: wall.version, hash: wall.documentHash } }] })
  const fake = await prepareFakeAi(dirname(library.root))
  await writeTestSettings(fixture.userData, { agyDraw: false })
  const app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env } })
  const drawn = async (file: string, width: number, colors?: string[]) => {
    await writeFile(join(dirname(library.root), file), bricks(width, 16, colors))
    await fake.setPlan({ designFile: join(dirname(library.root), file) })
  }
  const newest = async (name: string) => {
    const assets = await Promise.all((await listAssetIds(library)).map((id) => openAsset(library, id)))
    return assets.find(({ meta }) => meta.name === name)!
  }
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    // A new wall: the 32-cell material is refused as it is and becomes the reference of a 16-cell drawing.
    await drawn('wall.png', 64)
    await openNewAsset(page)
    await button(page, '벽 세트').click()
    await pickIn(page, 'view', '탑다운')
    await openPart(page, 'tile')
    await page.locator('.new-stage-panel').getByRole('button', { name: /16px/ }).click()
    await openPart(page, 'wall')
    await page.getByRole('combobox', { name: '재질' }).selectOption({ label: await page.getByRole('combobox', { name: '재질' }).locator('option', { hasText: '큰 돌' }).innerText() })
    await expect(page.getByText('이 재질은 32칸입니다.')).toBeVisible()
    await expect(page.locator('#new-asset-why')).toHaveText('32칸 재질 · 16칸 벽에 맞게 새로 그리기')
    await shot(page, '01-new-wall-large-material')
    await inPanel(page, '16칸 벽에 맞게 새로 그리기').click()
    await expect(page.getByText('참고 재질 · 큰 돌')).toBeVisible()
    await page.getByRole('textbox', { name: '요청 글', exact: true }).fill('푸른 돌벽')
    await page.getByRole('combobox', { name: '시안 수' }).selectOption('1')
    await shot(page, '02-new-wall-reference')
    await pickTool(page, 'codex')
    await page.getByRole('button', { name: /^에셋 만들기/ }).click()
    await expect(button(page, '시안 1')).toBeVisible({ timeout: 30_000 })
    await shot(page, '03-new-wall-drawn')
    await button(page, '라이브러리').click()

    // A new door leaf, for a 16-cell wall.
    await drawn('leaf.png', 16)
    await openNewAsset(page)
    await button(page, '문틀 벌').click()
    await pickIn(page, 'view', '탑다운')
    const pieces = page.getByRole('group', { name: '끌어 놓을 것' })
    await pieces.getByRole('button', { name: '상자 벽 탑다운' }).click()
    await openPart(page, 'leaf')
    await page.getByRole('combobox', { name: '문짝 재질' }).selectOption({ label: await page.getByRole('combobox', { name: '문짝 재질' }).locator('option', { hasText: '큰 나무' }).innerText() })
    await expect(page.getByText('이 재질은 32칸입니다.')).toBeVisible()
    await shot(page, '04-new-door-large-material')
    await inPanel(page, '16칸 문짝에 맞게 새로 그리기').click()
    await expect(page.getByText('참고 재질 · 큰 나무')).toBeVisible()
    await shot(page, '05-new-door-reference')
    await button(page, '취소').or(button(page, '라이브러리')).first().click()

    // A pasted picture already in the library: 01 offers the redraw where 확정 would be.
    await drawn('pasted.png', 64)
    await button(page, '붙인 벽돌').click()
    await button(page, '시안 1').click()
    await expect(page.getByText('이 재질은 64칸입니다.')).toBeVisible()
    await shot(page, '06-pasted-design')
    await button(page, '16칸 벽에 맞게 새로 그리기').click()
    await expect(button(page, '시안 2')).toBeVisible({ timeout: 30_000 })
    await button(page, '시안 2').click()
    await expect(button(page, '시안 2로 확정')).toBeEnabled()
    await shot(page, '07-pasted-redrawn')
    expect((await readCandidates(await newest('붙인 벽돌'))).map(({ width, height }) => [width, height])).toEqual([[256, 256], [64, 16]])
    await button(page, '라이브러리').click()

    // The door set has its own screen: the same choice stands where its 확정 card is.
    // This leaf is the color of the plain floor, and the AI's one mending does not change it: the card says why.
    await drawn('pasted-leaf.png', 16, ['#665e55', '#6e665d', '#6a6259'])
    await button(page, '붙인 문짝').click()
    await page.getByRole('button', { name: /^시안 1(?: |$)/ }).first().click()
    await expect(page.getByText('이 재질은 64칸입니다.')).toBeVisible()
    await shot(page, '08-pasted-leaf')
    await button(page, '16칸 문짝에 맞게 새로 그리기').click()
    await page.getByRole('button', { name: /^시안 2(?: |$)/ }).first().click({ timeout: 30_000 })
    await expect(page.getByText(/색 차이가 모자라 마무리에서 막힙니다\. .*up 0\.0\d\d,.*최소 0\.060/)).toBeVisible()
    await expect(page.getByRole('button', { name: /^(시안 2로|1판으로) 확정/ })).toBeEnabled()
    await shot(page, '09-pasted-leaf-redrawn')
    expect((await readCandidates(await newest('붙인 문짝'))).map(({ width, height }) => [width, height])).toEqual([[64, 64], [16, 16]])
  } finally {
    await app.close()
    await fixture.dispose()
    await rm(old, { recursive: true, force: true })
  }
})
