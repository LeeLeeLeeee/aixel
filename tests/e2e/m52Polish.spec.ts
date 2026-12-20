// M52 흠 정리 (2026-12-11), 설명서를 찍으며 본 것과 4-9 나머지.
// 7 새 에셋 만들기에서 종류를 바꾸면 앞서 적은 이름이 남지 않음.
// 9 라이브러리 머리에는 폴더 이름만, 전체 경로는 올려 두면 보임.
// 8 섬 그림 없이 검사된 타일셋도 「다시 검사」로 섬을 볼 수 있음(꺼진 단추 옆에 「다시 검사하면」만 남지 않음).
// 4-9 확정 카드는 스크롤되는 카드 칸 밖, 아래에 따로 있어 카드의 단추를 가리지 않음.
// 라이브러리와 앱 사용자 폴더는 임시 폴더.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { currentStage, openStage } from './w82Tabs'
import { openStageReadOnly } from '../../src/core/stages/state'
import { openNewAsset } from './newAsset'

type App = Awaited<ReturnType<typeof electron.launch>>

async function withApp(name: string, setup: (lib: Library) => Promise<void>, run: (page: Page, lib: Library) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), `aixel-e2e-m52-${name}-`))
  let app: App | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    await setup(lib)
    const userData = join(temp, 'user')
    await mkdir(userData)
    if (name === 'island') await writeTestSettings(userData)
    app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    page.setDefaultTimeout(10_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await run(page, lib)
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
}

/** A 16-tile tileset whose 05 draft was made before the island picture existed: judged, no island. */
async function oldTileset(lib: Library): Promise<string> {
  const { asset } = await createKindAsset({
    root: lib.root, name: '돌섬', request: '돌바닥이 물을 둘러싼 섬', gameId: null,
    settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'words', description: '돌바닥' }, lower: { source: 'words', description: '물' } } }
  })
  const colors = ['#5b6b7a', '#9aa5b8', '#2f5f8f']
  const tile = (i: number) => {
    const image = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, colors[(x + y + i) % 3])
    return asset.blobs.put(encodePng(image), 'png')
  }
  const touch = new StageStore(asset, '04-touch')
  await touch.replaceDraft(pixelDocument(16, 16, colors, await tile(0)), 'human', { inputs: [], startedFrom: null }, null)
  await touch.commitVersion('human')
  const ids = Array.from({ length: 16 }, (_, i) => `t${i}`)
  const cels = Object.fromEntries(await Promise.all(ids.map(async (id, i) => [id, { image: await tile(i), x: 0, y: 0, z: 0 }] as const)))
  await new StageStore(asset, '05-tileset').replaceDraft({
    ...pixelDocument(16, 16, colors), frames: ids.map((id) => ({ id, durationMs: 100 })),
    layers: [{ id: 'body', name: '기준 그림', visible: true, kind: 'pixel' as const, cels }],
    finish: { kind: 'tileset' as const, tiles: ids, lower: null, variants: { upper: [], lower: [] }, weights: null, harmonized: null }
  }, 'human', { inputs: [], startedFrom: null }, null)
  return asset.meta.assetId
}

test('7: 새 에셋 만들기에서 종류를 바꾸면 앞서 적은 이름은 비워짐', async () => {
  await withApp('name', async () => {}, async (page) => {
    await openNewAsset(page)
    const side = page.locator('.new-screen')
    await side.locator('summary', { hasText: '게임 크기' }).click()
    await side.locator('#new-name').fill('불꽃 묶음')
    await expect(side.locator('#new-name')).toHaveValue('불꽃 묶음')
    await side.getByRole('button', { name: '타일셋', exact: true }).click()
    await expect(side.locator('#new-name')).toHaveValue('')
    await expect(side.locator('summary', { hasText: '더 정하기' })).not.toContainText('불꽃 묶음')
  })
})

test('9: 라이브러리 머리에는 폴더 이름만, 전체 경로는 올려 두면', async () => {
  await withApp('path', async () => {}, async (page, lib) => {
    const sub = page.locator('.page-head .sub')
    await expect(sub).toHaveText('lib 폴더 · 에셋 0개')
    await expect(sub).toHaveAttribute('title', lib.root)
  })
})

test('8, 4-9: 섬 없는 타일셋은 다시 검사가 켜지고, 확정 카드는 카드 칸 밖 아래에', async () => {
  test.setTimeout(60_000)
  let assetId: string
  await withApp('island', async (lib) => { assetId = await oldTileset(lib) }, async (page, lib) => {
    await page.getByRole('button', { name: '돌섬', exact: true }).click()
    if (!(await currentStage(page).innerText()).includes('마무리')) await openStage(page, /^마무리/)
    await expect(page.getByLabel('타일셋 견본 방')).toBeVisible()
    await page.locator('.ws-checks-btn').click()
    const recheck = page.getByRole('button', { name: '다시 검사', exact: true })
    await expect.poll(async () => {
      const stage = await openStageReadOnly({ root: lib.root, assetId, stageId: '05-tileset' })
      const island = stage.kindPanel?.review.find(({ label }) => label === '이어 붙인 섬')
      if (!island) return await recheck.isVisible() && await recheck.isEnabled()
      return decodePng(Buffer.from(island.image.split(',')[1], 'base64')).width > 0
    }, { timeout: 30_000 }).toBe(true)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '보기', exact: true }).click()
    await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()

    // 4-9: the cards scroll in their own box; the 확정 card is after it, not over it.
    const cards = page.locator('.stage-side > .stage-side-cards')
    await expect(cards).toHaveCount(1)
    const confirm = page.locator('.stage-side > .confirm-card')
    await expect(confirm).toHaveCount(1)
    await expect(cards.locator('.confirm-card')).toHaveCount(0)
    await cards.evaluate((el) => { el.scrollTop = el.scrollHeight })
    const [box, below] = [await cards.boundingBox(), await confirm.boundingBox()]
    expect(box!.y + box!.height).toBeLessThanOrEqual(below!.y)
    if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, 'm52-stage-side.png') })
  })
})
