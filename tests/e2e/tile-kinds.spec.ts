import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'

test('tile settings and the pinned material version', async () => {
  test.setTimeout(60_000)
  registerBuiltinMethods()
  const folder = await mkdtemp(join(tmpdir(), 'aixel-e2e-tiles-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(folder, 'lib'), '타일 시험')
    const material = await createKindAsset({
      root: lib.root, name: '돌바닥', request: '밝은 회색 돌바닥', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
    })
    const store = new StageStore(material.asset, '05-material')
    const publish = async (color: string) => {
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, color)
      const doc = pixelDocument(16, 16, [color], await material.asset.blobs.put(encodePng(image), 'png'))
      doc.finish = { kind: 'material', route: 'drafts', swatch: null }
      const previous = await store.hasDraft() ? await store.readDraft() : null
      await store.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, previous)
      await store.commitVersion('human')
    }
    await publish('#a6a091')
    app = await electron.launch({ args: ['.'], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const dir = process.env.AIXEL_E2E_SHOTS
    const shot = async (name: string) => { if (dir) await page.screenshot({ path: join(dir, `${name}.png`) }) }
    const form = page.locator('.lib-side')
    await form.getByRole('button', { name: '재질', exact: true }).click()
    await expect(form.getByLabel('반복 방향')).toBeVisible()
    await form.getByLabel('반복 방향').scrollIntoViewIfNeeded()
    await shot('1-material')
    await form.getByRole('button', { name: '벽 세트', exact: true }).click()
    await expect(form.getByLabel('견본 방의 캐릭터')).toBeVisible()
    await form.getByLabel('견본 방의 캐릭터').scrollIntoViewIfNeeded()
    await shot('2-wall')
    await form.getByRole('button', { name: '타일셋', exact: true }).click()
    await form.locator('#new-request').fill('돌바닥이 진흙을 둘러싼 섬')
    await form.locator('#new-name').fill('돌섬')
    await form.getByLabel('시점', { exact: true }).selectOption('top-down')
    await form.getByLabel('타일 구성').selectOption('16')
    await form.getByLabel('위 재질 (땅)').selectOption({ label: '돌바닥 · v1' })
    await form.getByLabel('아래 재질 설명').fill('짙은 진흙')
    await form.getByLabel('아래 재질 설명').scrollIntoViewIfNeeded()
    await shot('3-tileset')
    await publish('#827b73')
    await form.getByRole('button', { name: '에셋 만들기', exact: true }).click()
    await expect(page.locator('.stage-title h1')).toHaveText('01 디자인')
    const card = page.locator('section.kind-card', { hasText: '다른 에셋의 입력' })
    await expect(card).toContainText('쓴 판 v1 · 최신 판 v2')
    const keep = card.getByRole('button', { name: '그대로 쓰기' })
    await keep.scrollIntoViewIfNeeded()
    await shot('4-material-update')
    const height = (await card.boundingBox())?.height
    await keep.click()
    await expect(keep).toHaveCount(0)
    expect((await card.boundingBox())?.height).toBe(height)
    await expect(card).toContainText('쓴 판 v1 · 최신 판 v2')
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await page.getByRole('button', { name: '돌바닥', exact: true }).click()
    const preview = page.getByRole('img', { name: '반복해서 붙인 재질' })
    await expect(preview).toBeVisible()
    await page.getByRole('button', { name: '왼쪽', exact: true }).click()
    await preview.scrollIntoViewIfNeeded()
    await shot('5-material-repeat')
  } finally {
    await app?.close()
    await rm(folder, { recursive: true, force: true })
  }
})
