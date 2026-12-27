import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { poseSession } from '../../src/core/stages/motionPose'
import { MANNEQUIN_STAGE, type AssetViewpoint } from '../../src/shared/mannequin'
import { actLibraryDoc, listMannequinLibrary, openLibraryDoc, setMotionViewpoints, startBasicMotion } from '../../src/core/mannequinLibrary'
import { confirmTestStage, seedTouch } from '../fixtures/rigCharacter'
import { writeTestSettings } from './taskFixture'

async function character(lib: Library, name: string, viewpoint: AssetViewpoint) {
  const { asset } = await createCharacter(lib.root, { name, request: name, gameId: null, partRig: 'biped', mannequin: true, viewpoint })
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
  await seedTouch(asset, image)
  const target = { root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
  await openStage(target)
  await confirmTestStage(target)
  return asset
}
test('캐릭터와 동작 관리에서 시점으로 고르고, 저장할 시점은 직접 정한다', async ({}, info) => {
  test.setTimeout(100_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w261-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시점 시험')
    const own = async (basic: string, name: string, views: AssetViewpoint[]) => {
      const id = await startBasicMotion(lib, { template: 'humanoid', templateVersion: 2 }, basic), v = await openLibraryDoc(lib, 'motion', id)
      await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: v.hash, reason: '이름', document: { ...v.document, name } })
      await setMotionViewpoints(lib, id, views)
      return id
    }
    const quarterWalk = await own('template:humanoid-walk', '살금살금 걷기', ['quarter'])
    await own('template:humanoid-attack', '내려치기', ['side'])
    await own('humanoid-jump', '두 발 점프', ['side', 'quarter'])
    await own('template:humanoid-run', '전력 질주', ['top-down'])
    const unset = await own('template:humanoid-hurt', '뒤로 밀리기', [])
    const hero = await character(lib, '쿼터 기사', 'quarter'), top = await character(lib, '달이', 'top-down')
    let dagger = ''
    for (const [a, view, name] of [[hero, 'quarter', '방패 걷기'], [top, 'top-down', '단검 공격']] as const) {
      const s = await poseSession({ root: lib.root, assetId: a.meta.assetId }, { type: 'create', name, request: '', template: name === '방패 걷기' ? 'humanoid-walk' : 'humanoid-attack' }, { resourceRoot: 'resources' })
      expect(s.camera).toBe(view)
      if (a === top) dagger = s.view!.id
    }
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(12_000)
      await page.setViewportSize({ width: 1280, height: 800 })
      const shot = async (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) })
      const filters = page.getByRole('group', { name: '시점으로 보기' })
      const filter = (name: string) => filters.getByRole('button', { name, exact: true })
      const card = (id: string) => page.locator(`[data-motion="${id}"]`)
      const pick = (id: string) => card(id).locator('.mb-pick').click()
      const points = async (id: string) => (await listMannequinLibrary(lib)).find(row => row.id === id)?.viewpoints
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('쿼터 기사').first().click()
      await page.locator('.ws-map [data-tab=new]').click()
      const picker = page.getByLabel('동작 고르기')
      await expect(picker.locator('.mb-strip canvas').first()).toBeVisible()
      await expect(filter('쿼터뷰 12')).toHaveAttribute('aria-pressed', 'true')
      await expect(picker.locator('.mb-pick')).toHaveCount(14)
      await expect(picker.getByRole('article', { name: '뒤로 밀리기' })).toContainText('시점 안 정함')
      await expect(picker.getByRole('article', { name: '두 발 점프' }).locator('.mb-tag')).toHaveCount(0)
      await expect(picker.locator('.mb-chosen canvas').first()).toBeVisible()
      await shot('1-pick-quarter')
      await filter('다른 시점 5').click()
      await expect(picker.locator('.mb-pick')).toHaveCount(5)
      await expect(picker.locator('.mb-tag')).toHaveCount(5)
      await expect(picker.locator('.mb-chosen canvas').first()).toBeVisible()
      await expect(picker.locator('.mb-strip')).toHaveCount(5)
      await expect(picker.locator('.mb-strip canvas').last()).toBeVisible()
      expect(await picker.locator('.mb-pick').evaluateAll(nodes => nodes.every(node => {
        const name = node.querySelector('.mb-name')!.getBoundingClientRect()
        return name.width >= 48 && name.right <= node.querySelector('small')!.getBoundingClientRect().left
      }))).toBe(true)
      await shot('2-pick-other')
      await button('내려치기').click()
      await expect(picker.locator('.mb-chosen [data-sheet-direction]')).toHaveCount(4)
      await filter('쿼터뷰 12').click()
      await expect(picker.locator('.mb-chosen')).toContainText('내려치기')
      await button('라이브러리').first().click()
      const tab = page.getByRole('tab', { name: '자세·동작', exact: true })
      await tab.click()
      await expect(filter('전체 7')).toBeVisible()
      await shot('5-library-tab')
      const poses = page.locator('.mannequin-group').filter({ hasText: '자세 모음' }).locator('.mannequin-row')
      const before = await poses.count()
      expect(before).toBeGreaterThan(0)
      await filter('옆모습 2').click()
      await expect(poses).toHaveCount(before)
      await expect(button('두 발 점프')).toBeVisible()
      await expect(button('살금살금 걷기')).toHaveCount(0)
      await button('동작 관리').click()
      await expect(page.locator('.mb-strip canvas').first()).toBeVisible()
      await pick(unset)
      await expect(card(unset).locator('.mb-cuts canvas').first()).toBeVisible()
      await shot('3-board-all')
      const quarter = filters.getByRole('button', { name: /^쿼터뷰/ })
      const total = Number(await quarter.locator('b').innerText())
      await quarter.click()
      await expect(page.getByRole('combobox', { name: '시점', exact: true })).toHaveCount(0)
      await pick(quarterWalk)
      await expect(card(quarterWalk).locator('[data-sheet-direction]')).toHaveCount(4)
      await expect(card(quarterWalk).locator('.mb-cuts canvas')).toHaveCount(24)
      await shot('4-board-quarter')
      const matching = page.getByRole('group', { name: '맞는 시점' })
      await matching.getByRole('button', { name: '쿼터뷰' }).click()
      await expect(quarter.locator('b')).toHaveText(String(total - 1))
      await expect(card(quarterWalk)).toBeVisible()
      await pick(quarterWalk)
      await expect(card(quarterWalk)).toHaveCount(0)
      expect(await points(quarterWalk)).toEqual([])
      await setMotionViewpoints(lib, dagger, [])
      await button('자세·동작').click()
      await button('동작 관리').click()
      await filter('시점 안 정함 3').click()
      await pick(dagger)
      await expect(matching).toContainText('달이(탑다운)가 씀')
      expect(await points(dagger)).toEqual([])
      await expect(card(dagger).locator('.mb-cuts canvas').first()).toBeVisible()
      await shot('6-suggestion')
      await matching.getByRole('button', { name: '탑다운' }).click()
      await expect(filter('시점 안 정함 2')).toBeVisible()
      expect(await points(dagger)).toEqual(['top-down'])
      await button('라이브러리').first().click()
      await page.reload()
      await button('쿼터 기사').first().click()
      await page.locator('.ws-map [data-tab=new]').click()
      await filter('다른 시점 5').click()
      await button('내려치기').click()
      await button('이 동작으로 자세 만들기').click()
      await expect.poll(async () => (await listMannequinLibrary(lib, true))
        .find(row => row.owner?.assetId === hero.meta.assetId && row.name === '내려치기')?.viewpoints).toEqual(['quarter'])
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})

test('동작 관리와 자세·동작에서 빈 동작을 만들면 필터로 고른 시점이 저장된다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-blank-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '빈 동작')
    const user = join(temp, 'electron')
    await writeTestSettings(user)
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + user], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const saved = async () => (await listMannequinLibrary(lib)).filter(row => row.kind === 'motion').map(row => row.viewpoints)
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await button('동작 관리').click()
      await page.getByRole('button', { name: /^쿼터뷰 / }).click()
      await button('＋ 빈 동작').click()
      await page.getByLabel('동작 이름').press('Escape')
      expect(await saved()).toEqual([['quarter']])
      await button('자세·동작').click()
      await button('옆모습 0').click()
      await button('빈 동작 만들기').click()
      await expect.poll(saved).toEqual([['quarter'], ['side']])
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
