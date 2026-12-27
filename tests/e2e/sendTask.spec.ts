import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import type { ExportJson } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { BASE_PICTURE } from '../../src/core/methods/pixel'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { readExportPreview, sendToGame } from '../../src/core/sendToGame'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { exportStageOf } from '../../src/core/stages/kinds'
import { motionStageId, settingsPath, type MotionSettings } from '../../src/core/stages/motions'
import { pixelDocument } from '../../src/core/stages/pictures'
import { switchRigConfiguration } from '../../src/core/stages/rigConfigurations'
import { setAssetFinish, versionRef } from '../../src/core/stages/state'
import { EXPORT_IPC } from '../../src/shared/api'
import { STAGE_IPC } from '../../src/shared/stages'
import { CHARACTER_TASK_IPC } from '../../src/shared/characterTasks'
import { FINISH_OFF, FINISH_STEP_ON } from '../../src/shared/finish'
import { DIRECTIONS_STAGE, withFlips } from '../../src/shared/rig'
import { seedTouch } from '../fixtures/rigCharacter'
import { openNewAsset, pickTool } from './newAsset'
import { openTaskSend, toStageScreen } from './stageScreen'
import { currentStage, openStage } from './w82Tabs'
import { pauseIpc, prepareFakeAi, prepareTaskFixture, writeTestSettings } from './taskFixture'

const sendPlan = (page: Page) => page.getByRole('region', { name: '보낼 것', exact: true })
const sentBundle = (page: Page) => page.getByRole('region', { name: '보낸 묶음', exact: true })
const sendHistory = (page: Page) => page.locator('.send-step details').filter({ has: page.locator('summary', { hasText: /^지난 묶음과 견주기/ }) })
const sendFinish = (page: Page) => page.locator('.send-step details').filter({ has: page.getByText('마무리', { exact: true }) })

test('W74: 일 줄에서 보낼 묶음을 비교하고 aixel 보관함에 내보낸다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('보내기 시험')
  try {
    const lib = fixture.library
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '작은 기사', gameId: null })
    const image = blankImage(64, 64)
    for (let y = 16; y < 48; y++) {
      for (let x = 20; x < 44; x++) setPixel(image, x, y, '#c0602e')
    }
    const doc = pixelDocument(64, 64, ['#14121a', '#c0602e'], await asset.blobs.put(encodePng(image), 'png'))
    const palm = blankImage(1, 1)
    setPixel(palm, 0, 0, '#c0602e')
    const pivot = { x: 0, y: 0 }
    doc.layers.push({
      id: 'unknown-hand', kind: 'rig-part', visible: true, name: '부위',
      parts: [{ id: 'hand_near', name: '가까운 손', parent: null, pivot, anchor: pivot }],
      shapes: [{ id: 'palm', partId: 'hand_near', name: '손', image: await asset.blobs.put(encodePng(palm), 'png'), pivot }],
      frames: { [doc.frames[0].id]: [{ partId: 'hand_near', shapeId: 'palm', x: 43, y: 40, z: 0, swap: {} }] }
    })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    await seedPixel(asset)
    await sendToGame(lib, asset.meta.assetId, 1)

    await writeTestSettings(fixture.userData)
    const app = await electron.launch(fixture.launch)
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('기사').click()
      await expect(page.locator('.asset-line .asset-finish')).toHaveCount(0)
      await openTaskSend(page)
      const plan = sendPlan(page)
      const base = plan.getByRole('button', { name: /^기준 그림 ·/ })
      await expect(base).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByText('이 캐릭터는 좌우를 알 수 없어 기본 손으로 그림')).toBeVisible()
      const compare = page.getByRole('region', { name: '보낼 그림 비교' })
      const more = sendHistory(page)
      await more.locator(':scope > summary').click()
      await expect(more.getByRole('heading', { name: '지난 묶음', exact: true })).toBeVisible()
      await more.getByRole('button', { name: '밀어 보기 · 끔' }).click()
      await expect(compare.locator('.pic-tag-left')).toContainText('지난 1번째 묶음 · 1판 · 기준 그림')
      await expect(compare.locator('.pic-tag-right')).toContainText('이번 묶음 · 1판 · 기준 그림')
      await more.locator('.compare-more > summary').click()
      await more.getByRole('group', { name: '나란히 보기 방식' }).getByRole('button', { name: '나란히', exact: true }).click()
      await expect(compare.getByText(/^왼쪽 · 지난 1번째 묶음/)).toBeVisible()
      await expect(compare.getByText(/^오른쪽 · 이번 묶음/)).toBeVisible()
      await more.getByRole('button', { name: '겹쳐 보기 · 끔' }).click()
      await expect(more.getByRole('slider', { name: '투명도' })).toBeVisible()
      const send = page.locator('.ws-next').filter({ hasText: /^보내기$/ })
      await expect(send).toHaveCount(0)
      await expect(sentBundle(page)).toContainText('같은 판과 설정으로 이미')

      const finish = sendFinish(page)
      await finish.locator('summary').click()
      await finish.getByRole('checkbox', { name: '보낼 때 외곽선', exact: true }).check()
      await expect(more).toContainText(/바뀐 픽셀 [1-9][\d,]*개/)
      await expect(send).toBeEnabled()
      await send.click()
      const archive = sentBundle(page)
      await expect(archive).toContainText('2번째 묶음')
      await expect(archive.getByRole('button', { name: '보낸 묶음 폴더 보기' })).toBeEnabled()
      await expect(send).toHaveCount(0)
      const bundle = join(fixture.bundleDir(asset.meta.assetId), 'export.json')
      expect(JSON.parse(await readFile(bundle, 'utf8'))).toMatchObject({ name: '기사', exportVersion: 2 })
      await openStage(page, /^손질$/)
      await expect(page.getByRole('region', { name: '게임에 보내기', exact: true })).toHaveCount(0)
      await expect(page.locator('.ws')).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

/** B7: a 픽셀 판 too, so the character has its tasks (since fix1 one with only 손질 is a 과도기 character on the stage screens). */
async function seedPixel(asset: Parameters<typeof seedTouch>[0]) {
  const touched = await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)
  const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
  await pixel.createDraft(touched.document, 'human', { inputs: [], startedFrom: null })
  await pixel.commitVersion('human')
}

async function failNextRename(app: ElectronApplication, target: string) {
  await app.evaluate(async (_electron, path) => {
    const fs = process.getBuiltinModule('node:fs/promises')
    const { basename, dirname, join } = process.getBuiltinModule('node:path')
    const realPath = join(await fs.realpath(dirname(path)), basename(path))
    const rename = fs.rename
    fs.rename = async function failOnce(from, to) {
      if (to !== path && to !== realPath) return rename(from, to)
      fs.rename = rename
      throw new Error('보내기 화면 시험에서 파일 쓰기 중단')
    }
  }, target)
}

test('W74: 옛 기준 확인을 취소하고, 바뀐 판을 확인한 뒤 실패한 묶음을 실제로 다시 보낸다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-send-retry-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '다시 보내기 시험')
    const { asset } = await createCharacter(lib.root, { name: '기사', request: '작은 기사', gameId: null })
    const image = blankImage(16, 16)
    setPixel(image, 7, 7, '#c0602e')
    await seedTouch(asset, image)
    await seedPixel(asset)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const base = await touch.readVersion(1)
    const oldSource = versionRef(asset, base)
    const id = randomUUID()
    asset.meta.motions['걷기'] = id
    await saveAssetMeta(asset)
    const walk = new StageStore<PixelDocument>(asset, motionStageId(id))
    const settings: MotionSettings = {
      request: { name: '걷기', description: '', frameCount: 1, loop: true }, source: oldSource, plan: { kind: 'draw', rows: [] }
    }
    await walk.createDraft(base.document, 'human', { inputs: [oldSource], startedFrom: null })
    await writeJsonAtomic(settingsPath(walk), settings)
    await walk.commitVersion('human')
    await sendToGame(lib, asset.meta.assetId, 1)
    await writeJsonAtomic(join(asset.dir, 'stages', motionStageId(randomUUID()), 'exported', 'v1.json'), { exportVersion: 1 })

    setPixel(image, 8, 7, '#c0602e')
    const changed = pixelDocument(image.width, image.height, ['#c0602e'], await asset.blobs.put(encodePng(image), 'png'))
    await touch.replaceDraft(changed, 'human', { inputs: [], startedFrom: null }, await touch.readDraft())
    const next = await touch.commitVersion('human')
    const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    await directions.createDraft({ ...next.document, directions: withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'f1' }, flip: {} }) },
      'human', { inputs: [versionRef(asset, next)], startedFrom: null })
    await directions.commitVersion('human')
    const bundle = join(libraryPaths.export(lib.root, asset.meta.assetId), 'export.json')
    const readBundle = async () => JSON.parse(await readFile(bundle, 'utf8'))

    const userData = join(temp, 'user')
    await writeTestSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const warning = page.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })
      const plan = sendPlan(page)
      const archive = sentBundle(page)
      await button('기사').click()
      await openTaskSend(page)
      await expect(plan.getByRole('button', { name: /^걷기/ })).toContainText('최신 아님')
      await button('보내기').click()
      await expect(warning).toBeVisible()
      await button('동작 먼저 고치기').click()
      await expect(page.getByRole('region', { name: '게임에 보내기', exact: true })).toHaveCount(0)
      expect(await readBundle()).toMatchObject({ exportVersion: 1 })
      await button('라이브러리').click()
      await button('기사').click()
      await openTaskSend(page)
      await button('보내기').click()
      await setAssetFinish({ root: lib.root, assetId: asset.meta.assetId }, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })
      await button('그대로 보내기').click()
      await expect(page.getByText('보낼 내용이 바뀌었습니다', { exact: true })).toBeVisible()
      const details = page.getByText('실패 상세', { exact: true })
      const reason = page.getByText(/보내려던 사이 보낼 판/)
      await expect(reason).toBeHidden()
      await details.click()
      await expect(reason).toBeVisible()
      await details.click()
      await expect(button('보내기')).toBeEnabled()
      await expect(button('다시 보내기')).toHaveCount(0)
      expect(await readBundle()).toMatchObject({ exportVersion: 1 })

      await button('보내기').click()
      await expect(warning).toBeVisible()
      await failNextRename(app, libraryPaths.export(lib.root, asset.meta.assetId))
      await button('그대로 보내기').click()
      await expect(button('다시 보내기')).toBeEnabled()
      await expect(sendHistory(page).locator(':scope > summary')).toContainText('1번째 묶음')
      expect(await readBundle()).toMatchObject({ exportVersion: 1 })

      const walkMark = join(walk.dir, 'exported', 'v1.json')
      await failNextRename(app, walkMark)
      await button('다시 보내기').click()
      await expect(warning).toBeVisible()
      await button('그대로 보내기').click()
      await expect(archive).toContainText('2번째 묶음')
      expect(await app.evaluate(() => process.getBuiltinModule('node:fs/promises').rename.name)).not.toBe('failOnce')
      expect(await readBundle()).toMatchObject({ exportVersion: 2, motions: { 걷기: { motionId: id } } })
      for (const mark of [join(touch.dir, 'exported', 'v2.json'), join(directions.dir, 'exported', 'v1.json'), walkMark]) {
        expect(JSON.parse(await readFile(mark, 'utf8'))).toMatchObject({ exportVersion: 2 })
      }
      await expect(sentBundle(page)).toContainText('2번째 묶음')
      const more = sendHistory(page)
      await more.locator(':scope > summary').click()
      await expect(more.getByRole('listitem').filter({ hasText: '2번째 묶음' })).toContainText('걷기 1판')
      await expect(more.getByRole('listitem').filter({ hasText: '1번째 묶음' })).toContainText('이름을 확인할 수 없는 항목 1판')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

const profiles = {
  schemaVersion: 1, gameId: 'game-1', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
  palette: ['#14121a', '#c0602e'], style: null, referenceHeight: 44, characters: [], items: []
}

async function withSendFixture<T>(name: string, seed: (fixture: Awaited<ReturnType<typeof prepareTaskFixture>>) => Promise<T>,
  check: (app: ElectronApplication, data: T) => Promise<void>) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name)
  try {
    const data = await seed(fixture)
    await writeTestSettings(fixture.userData)
    const app = await electron.launch(fixture.launch)
    try { await check(app, data) } finally { await app.close() }
  } finally { await fixture.dispose() }
}

test('W203: 받는 게임 색으로 바꾸고 되돌린 뒤 새 판을 보낸다', async () => {
  await withSendFixture('게임 팔레트 시험', async ({ library }) => {
    const profile = join(libraryPaths.profiles(library.root), 'game-1.json')
    await writeJsonAtomic(profile, profiles)
    const { asset } = await createCharacter(library.root, { name: '톨', request: '작은 기사', gameId: 'game-1' })
    const image = blankImage(32, 32)
    setPixel(image, 16, 20, '#c0602e')
    await seedTouch(asset, image, profiles.palette)
    await seedPixel(asset)
    await sendToGame(library, asset.meta.assetId, 1, { exportGameId: 'game-1' })
    await writeJsonAtomic(profile, { ...profiles, version: 2, palette: ['#14121a'] })
    const preview = await readExportPreview(library, asset.meta.assetId)
    expect(preview.paletteIssues).toMatchObject([
      { label: '기준 그림', color: '#c0602e', pixels: 1, canEdit: true }
    ])
  }, async app => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    const issue = page.getByRole('button', { name: /기준 그림 · #c0602e.*컷 1 · 모두 1칸.*고치러 가기/ })
    await issue.click()
    const fix = page.getByRole('dialog', { name: '게임 팔레트에 맞춰 색 고치기' })
    await expect(fix.getByRole('button', { name: '컷 1', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(fix.getByLabel('문제 컷').locator('svg path').first()).toBeVisible()
    await fix.getByRole('button', { name: '고른 컷 1개 한 번에 바꾸기' }).click()
    await fix.getByRole('button', { name: '↶ 되돌리기' }).click()
    await expect(fix.getByText('1칸이 팔레트 밖 색입니다', { exact: false })).toBeVisible()
    await fix.getByRole('button', { name: '↷ 다시 하기' }).click()
    await fix.getByRole('button', { name: '새 판으로 확정' }).click()
    await expect(fix).toHaveCount(0)
    await expect(issue).toHaveCount(0)
    await page.locator('.ws-next').filter({ hasText: /^보내기$/ }).click()
    await expect(sentBundle(page)).toContainText('2번째 묶음')
  })
})

test('W203: 동작 하나를 검토하고 확정한 뒤 다음 동작에 고른 색을 제안한다', async () => {
  await withSendFixture('게임 팔레트 동작 시험', async ({ library, launch, userData }) => {
    const fake = await prepareFakeAi(dirname(userData))
    await fake.setPlan({ message: JSON.stringify({ requested: true, natural: true, summary: '색 수정 검토', issues: [] }) })
    Object.assign(launch.env, fake.env)
    const profile = join(libraryPaths.profiles(library.root), 'game-1.json')
    await writeJsonAtomic(profile, profiles)
    const { asset } = await createCharacter(library.root, { name: '톨', request: '작은 기사', gameId: 'game-1' })
    const image = blankImage(32, 32)
    for (let y = 8; y < 24; y++) for (let x = 9; x < 22; x++) setPixel(image, x, y, '#14121a')
    await seedTouch(asset, image, profiles.palette)
    await seedPixel(asset)
    const base = await new StageStore<PixelDocument>(asset, '04-touch').readVersion(1)
    const source = versionRef(asset, base)
    setPixel(image, 16, 20, '#c0602e')
    const doc = pixelDocument(32, 32, profiles.palette, await asset.blobs.put(encodePng(image), 'png'))
    for (const name of ['걷기', '뛰기']) {
      const id = randomUUID()
      asset.meta.motions[name] = id
      const stage = new StageStore<PixelDocument>(asset, motionStageId(id))
      await stage.createDraft(doc, 'human', { inputs: [source], startedFrom: null })
      await writeJsonAtomic(settingsPath(stage), {
        request: { name, description: '', frameCount: 1, loop: true }, source, plan: { kind: 'draw', rows: [] }
      } satisfies MotionSettings)
      await stage.commitVersion('human')
    }
    await saveAssetMeta(asset)
    await sendToGame(library, asset.meta.assetId, 1, { exportGameId: 'game-1' })
    await writeJsonAtomic(profile, { ...profiles, version: 2, palette: ['#14121a', '#bf5f2d'] })
    const preview = () => readExportPreview(library, asset.meta.assetId)
    expect((await preview()).paletteIssues?.map(row => row.label)).toEqual(['걷기', '뛰기'])
    return preview
  }, async (app, preview) => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    await page.getByRole('button', { name: /^걷기 · #c0602e/ }).click()
    const fix = page.getByRole('dialog', { name: '게임 팔레트에 맞춰 색 고치기' })
    await expect(fix.getByLabel('컷 줄').locator('img')).toBeVisible()
    await expect(fix.getByRole('button', { name: '#bf5f2d · 가장 가까움' })).toHaveAttribute('aria-pressed', 'true')
    const chosen = fix.getByRole('button', { name: '#14121a', exact: true })
    await chosen.click()
    const apply = fix.getByRole('button', { name: '고른 컷 1개 한 번에 바꾸기' })
    await apply.click()
    await fix.getByRole('button', { name: '↶ 되돌리기' }).click()
    await fix.getByRole('button', { name: '#bf5f2d · 가장 가까움' }).click()
    await fix.getByRole('button', { name: '↷ 다시 하기' }).click()
    const confirm = fix.getByRole('button', { name: '새 판으로 확정' })
    await confirm.click()
    await fix.getByRole('button', { name: '그림 검토 요청' }).click()
    await confirm.click()
    await fix.getByRole('button', { name: '다음: 뛰기' }).click()
    await expect(fix.getByRole('heading', { name: '뛰기 · #c0602e 고치기' })).toBeVisible()
    await expect(chosen).toHaveAttribute('aria-pressed', 'true')
    await expect(apply).toBeEnabled()
    expect((await preview()).paletteIssues?.map(row => row.label)).toEqual(['뛰기'])
  })
})

async function seedSendPlan(fixture: Awaited<ReturnType<typeof prepareTaskFixture>>, state: 'new' | 'sent' | 'old',
  { gameId = null, initialPose, legacyShadow = false }: { gameId?: string | null; initialPose?: 't'; legacyShadow?: boolean } = {}) {
  const lib = fixture.library
  if (gameId) await writeJsonAtomic(join(libraryPaths.profiles(lib.root), gameId + '.json'), { ...profiles, gameId })
  const { asset } = await createCharacter(lib.root, { name: '톨', request: '작은 기사', gameId })
  if (initialPose) asset.meta.initialPose = initialPose
  const image = blankImage(32, 32)
  for (let y = 8; y < 24; y++) for (let x = 9; x < 22; x++) setPixel(image, x, y, '#c0602e')
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  if (legacyShadow) {
    const document = pixelDocument(32, 32, profiles.palette, await asset.blobs.put(encodePng(image), 'png'))
    const shade = blankImage(32, 32)
    setPixel(shade, 28, 29, '#14121a')
    document.layers.unshift({ id: 'fx.그림자', kind: 'fx', name: 'fx.그림자', visible: true, cels: {
      [document.frames[0].id]: { image: await asset.blobs.put(encodePng(shade), 'png'), x: 0, y: 0, z: 0 }
    } })
    await touch.createDraft(document, 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
  } else await seedTouch(asset, image, profiles.palette)
  await seedPixel(asset)
  const base = await touch.readVersion(1)
  const source = versionRef(asset, base)
  const id = randomUUID()
  asset.meta.motions['걷기'] = id
  await saveAssetMeta(asset)
  const walk = new StageStore<PixelDocument>(asset, motionStageId(id))
  await walk.createDraft(base.document, 'human', { inputs: [source], startedFrom: null })
  await writeJsonAtomic(settingsPath(walk), {
    request: { name: '걷기', description: '', frameCount: 1, loop: true }, source, plan: { kind: 'draw', rows: [] }
  } satisfies MotionSettings)
  await walk.commitVersion('human')
  if (state !== 'new') await sendToGame(lib, asset.meta.assetId, 1)
  const bundleDir = fixture.bundleDir(asset.meta.assetId)
  const readManifest = () => readFile(join(bundleDir, 'export.json'), 'utf8')
  const marks = [join(touch.dir, 'exported', 'v2.json'), join(walk.dir, 'exported', 'v1.json')]
  if (state === 'old') {
    await writeJsonAtomic(join(asset.dir, 'stages', motionStageId(randomUUID()), 'exported', 'v1.json'), { exportVersion: 1 })
    setPixel(image, 8, 8, '#c0602e')
    const changed = pixelDocument(32, 32, profiles.palette, await asset.blobs.put(encodePng(image), 'png'))
    await touch.replaceDraft(changed, 'human', { inputs: [], startedFrom: null }, await touch.readDraft())
    const next = await touch.commitVersion('human')
    const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    const frames = ['f1', 'f2', 'f3']
    const directionDoc: PixelDocument = {
      ...changed,
      frames: frames.map((id) => ({ id, durationMs: 100 })),
      layers: changed.layers.map((layer) => layer.kind === 'pixel'
        ? { ...layer, cels: Object.fromEntries(frames.map((id) => [id, layer.cels.f1])) } : layer),
      directions: withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'f1', nw: 'f2', sw: 'f3' }, flip: {} })
    }
    await directions.createDraft(directionDoc,
      'human', { inputs: [versionRef(asset, next)], startedFrom: null })
    await directions.commitVersion('human')
    marks.push(join(directions.dir, 'exported', 'v1.json'))
  }
  return { lib, asset, id, bundleDir, readManifest, marks }
}

test('B13 보낸 묶음을 가짜 game-workbench에 넘기고 실행 실패 뒤 묶음 폴더를 연다', async ({}, info) => {
  const capture = info.outputPath('gw-open.json')
  await withSendFixture('가져오기 요청', async (fixture) => {
    const data = await seedSendPlan(fixture, 'new', { gameId: 'game-1' })
    const fake = join(dirname(fixture.library.root), 'fake-workbench')
    const electron = join(fake, 'node_modules', 'electron')
    const failure = join(fake, 'failure')
    await Promise.all([mkdir(join(fake, 'out', 'main'), { recursive: true }), mkdir(join(electron, 'dist'), { recursive: true }),
      mkdir(dirname(capture), { recursive: true })])
    await Promise.all([
      writeJsonAtomic(join(fake, 'package.json'), { name: 'game-workbench' }),
      writeFile(join(fake, 'out', 'main', 'index.js'), '// GW_OPEN_HANDOFF'),
      writeFile(join(electron, 'path.txt'), 'fake'),
      writeFile(join(electron, 'dist', 'fake'), [
        '#!/bin/sh',
        '[ "$GW_OPEN_HANDOFF" = 1 ] && [ "$#" = 1 ] && [ "$1" -ef . ] || exit 10',
        '[ ! -f "$FAKE_GW_FAILURE" ] || exit 9',
        'printf "%s" "$GW_OPEN" > "$FAKE_GW_CAPTURE"'
      ].join('\n') + '\n', { mode: 0o755 })
    ])
    Object.assign(fixture.launch.env, { AIXEL_WORKBENCH_APP: fake, FAKE_GW_CAPTURE: capture, FAKE_GW_FAILURE: failure })
    return { ...data, failure }
  }, async (app, data) => {
    await app.evaluate(({ shell }) => {
      shell.openPath = async (path: string) => { (globalThis as { b13Opened?: string }).b13Opened = path; return '' }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 760 })
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    await page.locator('.ws-next').click()
    const bundle = sentBundle(page)
    await expect(bundle).toContainText('1번째 묶음')
    const open = page.getByRole('button', { name: 'game-workbench에서 가져오기 열기' })
    await open.click()
    await expect(bundle.getByRole('status')).toContainText('가져오기 요청을 보냈습니다')
    expect(JSON.parse(await readFile(capture, 'utf8'))).toEqual({
      screen: 'aixel-import', library: data.lib.root, gameId: 'game-1', assetId: data.asset.meta.assetId, exportVersion: 1
    })
    await page.screenshot({ path: info.outputPath('B13-보낸-묶음.png'), scale: 'css' })
    await writeFile(data.failure, '')
    await open.click()
    await expect(bundle.getByRole('alert')).toContainText('끝 코드 9')
    await expect(open).toHaveCount(0)
    await expect(bundle.getByRole('status')).toHaveCount(0)
    await bundle.getByRole('button', { name: '보낸 묶음 폴더 보기' }).click()
    await expect.poll(() => app.evaluate(() => (globalThis as { b13Opened?: string }).b13Opened)).toBe(data.bundleDir)
  })
})

test('옛 자동 그림자는 보내기 화면과 새 묶음에서 빠진다', async () => {
  await withSendFixture('옛 자동 그림자', (fixture) => seedSendPlan(fixture, 'new', { legacyShadow: true }), async (app, data) => {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 760 })
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page, '걷기')
    const picture = page.getByRole('region', { name: '보낼 그림 비교' }).locator('img').first()
    await expect(picture).toBeVisible()
    const preview = await picture.getAttribute('src')
    const frame = decodePng(Buffer.from(preview!.split(',')[1], 'base64'))
    expect(pixelAt(frame, 28, 29)).toBeNull()
    expect(pixelAt(frame, 9, 8)).toBe('#c0602e')
    await expect(page.getByText(/바닥 그림자/)).toHaveCount(0)
    const send = page.locator('.ws-next')
    await expect(send).toBeEnabled()
    await send.click()
    await expect(sentBundle(page)).toContainText('1번째 묶음')
    expect(JSON.parse(await data.readManifest())).not.toHaveProperty('shadow')
    expect(preview).toBe('data:image/png;base64,' + (await readFile(join(data.bundleDir, '걷기.png'))).toString('base64'))
  })
})

test('B13 서 있기 막힘에서 B9 모형 준비를 연다', async () => {
  await withSendFixture('서 있기 막힘', (fixture) => seedSendPlan(fixture, 'new', { initialPose: 't' }), async (app, data) => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    await expect(page.getByRole('region', { name: '보낼 수 없는 까닭' })).toContainText('서 있기 그림 확정 전')
    const stand = page.locator('.ws-next').filter({ hasText: '서 있기 만들기' })
    await expect(stand).toBeEnabled()
    await stand.click()
    await expect(page.getByText('서 있기는 모형 자세로 그립니다. 모형을 먼저 확정해 주세요.')).toBeVisible()
    await expect(page.getByRole('region', { name: '게임에 보내기', exact: true })).toHaveCount(0)
    await expect(data.readManifest()).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

test('S01 첫 묶음의 기준 그림과 걷기를 확인하고 같은 묶음의 중복 전송을 막는다', async () => {
  await withSendFixture('첫 보내기', (fixture) => seedSendPlan(fixture, 'new'), async (app, data) => {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page, '걷기')
    const plan = sendPlan(page)
    await expect(plan.getByRole('button', { name: /^기준 그림/ })).toContainText('1판')
    await expect(plan.getByRole('button', { name: /^걷기/ })).toContainText('1판')
    const compare = page.getByRole('region', { name: '보낼 그림 비교' })
    await expect(compare).toContainText('걷기 · 첫 컷')
    await expect(compare.locator('img.px').first()).toBeVisible()
    const action = page.getByRole('region', { name: '지금 할 일' })
    const send = action.getByRole('button', { name: '보내기', exact: true })
    await expect(page.getByRole('button', { name: '보내기', exact: true })).toHaveCount(1)
    const color = await send.evaluate((el) => getComputedStyle(el).color)
    await send.hover()
    await expect(send).toHaveCSS('color', color)
    await send.click()
    await expect(sentBundle(page)).toContainText('1번째 묶음')
    const manifest = await data.readManifest()
    const bundle = JSON.parse(manifest) as ExportJson
    expect(bundle).toMatchObject({ name: '톨', exportVersion: 1, motions: { 걷기: { motionId: data.id, cutIds: ['f1'] } } })
    expect(Object.keys(bundle.files).length).toBeGreaterThan(1)
    await page.getByText(/^받는 곳 ·/).click()
    await page.getByRole('button', { name: '다시 읽기' }).click()
    await expect(sentBundle(page)).toContainText('같은 판과 설정으로 이미')
    await expect(send).toHaveCount(0)
    expect(await data.readManifest()).toBe(manifest)
  })
})

function notifyCharacterChanged(app: ElectronApplication, target: { root: string; assetId: string }) {
  return app.evaluate(({ BrowserWindow }, args) => {
    BrowserWindow.getAllWindows()[0].webContents.send(args.channel, args.target)
  }, { channel: STAGE_IPC.characterTodosChanged, target })
}

test('S02 다른 라이브러리의 같은 에셋을 열 때 이전 보내기 클릭을 버린다', async () => {
  await withSendFixture('보내기 사본', async fixture => {
    const data = await seedSendPlan(fixture, 'new')
    const copy = join(dirname(data.lib.root), 'copy')
    await cp(data.lib.root, copy, { recursive: true })
    const assetId = data.asset.meta.assetId
    const other = await openAsset({ ...data.lib, root: copy }, assetId)
    other.meta.name = '두 번째 톨'
    await saveAssetMeta(other)
    fixture.launch.env.AIXEL_LIBRARY = ''
    await writeJsonAtomic(join(fixture.userData, 'settings.json'), { lastLibrary: data.lib.root })
    return { ...data, assetId, copy }
  }, async (app, data) => {
    const page = await app.firstWindow()
    const open = (library: string) => app.evaluate(({ app }, open) => {
      app.emit('second-instance', {}, [], '', { open })
    }, { library, assetId: data.assetId, screen: 'asset' })
    await expect(page.getByRole('button', { name: '톨', exact: true })).toBeVisible()
    await open(data.lib.root)
    await openTaskSend(page)
    const send = page.locator('.ws-next').filter({ hasText: /^보내기$/ })
    await expect(send).toBeEnabled()
    const pending = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend)
    await notifyCharacterChanged(app, { root: data.lib.root, assetId: data.assetId })
    await pending.wait()
    await send.click()
    await expect(page.locator('.ws-state')).toHaveText('보낼 내용 확인 중')
    await open(data.copy)
    await expect(page.locator('.ws')).toContainText('두 번째 톨')
    await pending.resume()
    await expect.soft(page.locator('.send-step')).toHaveCount(0)
    const manifest = join(libraryPaths.export(data.copy, data.assetId), 'export.json')
    await expect(readFile(manifest, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    await openTaskSend(page)
    await expect(send).toBeEnabled()
    await send.click()
    await expect(sentBundle(page)).toContainText('1번째 묶음')
    expect(JSON.parse(await readFile(manifest, 'utf8'))).toMatchObject({ exportVersion: 1 })
    await expect(data.readManifest()).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

test('S02 마무리 저장과 파일 알림이 겹치면 새 보낼 내용을 읽을 때까지 기다린다', async () => {
  await withSendFixture('마무리 재조회', fixture => seedSendPlan(fixture, 'new'), async (app, data) => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    const send = page.locator('.ws-next').filter({ hasText: /^보내기$/ })
    const finish = sendFinish(page)
    await finish.locator('summary').click()
    // Each reload waits for both replies. Release the save's read while the notification's read is pending.
    const first = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend, { before: true })
    await finish.getByRole('checkbox', { name: '보낼 때 외곽선', exact: true }).check()
    await first.wait()
    const savedFinish = { ...FINISH_OFF, outline: FINISH_STEP_ON.outline }
    const saved = await openAsset(data.lib, data.asset.meta.assetId)
    expect(saved?.meta.finish).toEqual(savedFinish)
    const second = await pauseIpc(app, STAGE_IPC.list, { all: true })
    await notifyCharacterChanged(app, { root: data.lib.root, assetId: data.asset.meta.assetId })
    await second.wait()
    await first.resume()
    await expect(page.locator('.ws-state')).not.toHaveText('저장 중')
    await expect(send).toBeDisabled()
    await expect(page.locator('.ws-state')).toHaveText('보낼 내용 확인 중')
    await expect(data.readManifest()).rejects.toMatchObject({ code: 'ENOENT' })
    await second.resume()
    await expect(send).toBeEnabled()
    await send.click()
    await expect(sentBundle(page)).toContainText('1번째 묶음')
    expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 1, finish: savedFinish })
  })
})

test('S02 마무리 확인란을 누르고 떼는 사이에 파일 알림이 와도 누른 값을 저장한다', async () => {
  await withSendFixture('마무리 누름', async fixture => {
    const data = await seedSendPlan(fixture, 'new')
    await setAssetFinish({ root: data.lib.root, assetId: data.asset.meta.assetId }, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })
    return data
  }, async (app, data) => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    const finish = sendFinish(page)
    await finish.locator('summary').click()
    const target = { root: data.lib.root, assetId: data.asset.meta.assetId }
    const saved = async () => (await openAsset(data.lib, target.assetId)).meta.finish
    const box = finish.getByRole('checkbox', { name: '안티에일리어싱', exact: true })
    await expect(box).toBeEnabled()
    const read = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend, { all: true })
    await box.hover()
    await page.mouse.down()
    await notifyCharacterChanged(app, target)
    await read.wait()
    const save = await pauseIpc(app, STAGE_IPC.finish, { before: true })
    await page.mouse.up()
    await expect(box).toBeChecked()
    await save.wait()
    // The read that began before the press answers with the old value while the save is still going.
    const shown = box.evaluate((input: HTMLInputElement) => new Promise<boolean>((done) => {
      const until = performance.now() + 1500
      const look = (): void => { if (!input.checked) done(false); else if (performance.now() > until) done(true); else requestAnimationFrame(look) }
      look()
    }))
    await read.resume()
    expect(await shown).toBe(true)
    await save.resume()
    await expect(box).toBeEnabled()
    await expect(box).toBeChecked()
    expect(await saved()).toEqual({ ...FINISH_OFF, outline: FINISH_STEP_ON.outline, antialias: FINISH_STEP_ON.antialias })
  })
})

for (const change of ['같은 내용', '마무리 변경', '몸 설정 변경', '받는 게임 변경', '뗄 때 이미 바뀐 판'] as const) {
  test(`S02 보내기를 누르고 떼는 사이에 파일 알림이 온다 · ${change}`, async () => {
    const gameId = change === '받는 게임 변경' ? 'game-1' : null
    await withSendFixture('보내기 재조회', fixture => seedSendPlan(fixture, 'new', { gameId }), async (app, data) => {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await openTaskSend(page)
      if (gameId) {
        await page.getByRole('combobox', { name: '받는 게임' }).selectOption(gameId)
        await expect(page.getByText(/처음 가져올 때 표시 배율 제안/)).toBeVisible()
      }
      const send = page.locator('.ws-next').filter({ hasText: /^보내기$/ })
      await expect(send).toBeEnabled()
      const pending = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend, { all: true })
      const target = { root: data.lib.root, assetId: data.asset.meta.assetId }
      await send.hover()
      await page.mouse.down()
      if (gameId) await writeJsonAtomic(join(libraryPaths.profiles(target.root), gameId + '.json'), { ...profiles, version: 2 })
      if (change === '몸 설정 변경') {
        await switchRigConfiguration(target, { expected: 1, body: { partRig: 'quadruped' }, initialPose: { description: '네 발로 서기' }, reuseBasis: false })
        await switchRigConfiguration(target, { expected: 2, restore: 1 })
      }
      if (change === '마무리 변경') await setAssetFinish(target, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })
      if (change === '뗄 때 이미 바뀐 판') {
        const touch = new StageStore<PixelDocument>(data.asset, '04-touch')
        const base = await touch.readVersion(1)
        await touch.replaceDraft(base.document, 'human', { inputs: [], startedFrom: null }, await touch.readDraft())
        await touch.commitVersion('human')
      }
      await notifyCharacterChanged(app, target)
      await pending.wait()
      if (change === '뗄 때 이미 바뀐 판') {
        await pending.resume()
        await expect(sendPlan(page)).toContainText('기준 그림 · 2판')
        await page.mouse.up()
      } else {
        await page.mouse.up()
        await expect(page.locator('.ws-state')).toHaveText('보낼 내용 확인 중')
        await expect(data.readManifest()).rejects.toMatchObject({ code: 'ENOENT' })
        await pending.resume()
      }
      if (change === '같은 내용') {
        await expect(sentBundle(page)).toContainText('1번째 묶음')
        expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 1 })
        return
      }
      await expect(page.getByText('보낼 내용이 바뀌었습니다', { exact: true })).toBeVisible()
      const reason = gameId ? '받는 게임과 그 설정' : change === '뗄 때 이미 바뀐 판' ? '새 기준 판' : '몸 설정과 마무리'
      await expect(page.getByRole('status').filter({ hasText: reason })).toContainText('다시 보내 주세요.')
      await expect(data.readManifest()).rejects.toMatchObject({ code: 'ENOENT' })
      if (gameId) await expect(readFile(join(target.root, 'exports-by-game', gameId, target.assetId, 'export.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    })
  })
}

for (const change of ['같은 내용', '마무리 변경'] as const) {
  test(`S03 「그대로 보내기」를 누르고 떼는 사이에 파일 알림이 온다 · ${change}`, async () => {
    await withSendFixture('확인 재조회', fixture => seedSendPlan(fixture, 'old'), async (app, data) => {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await openTaskSend(page)
      const before = await data.readManifest()
      const send = page.locator('.ws-next').filter({ hasText: /^보내기$/ })
      await send.click()
      const warning = page.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })
      const confirm = warning.getByRole('button', { name: '그대로 보내기' })
      await expect(confirm).toBeEnabled()
      const pending = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend, { all: true })
      const target = { root: data.lib.root, assetId: data.asset.meta.assetId }
      await confirm.hover()
      await page.mouse.down()
      const finish = { ...FINISH_OFF, outline: FINISH_STEP_ON.outline }
      if (change === '마무리 변경') await setAssetFinish(target, finish)
      await notifyCharacterChanged(app, target)
      await pending.wait()
      await page.mouse.up()
      await expect(page.locator('.ws-state')).toHaveText('보낼 내용 확인 중')
      expect(await data.readManifest()).toBe(before)
      await pending.resume()
      if (change === '같은 내용') {
        await expect(sentBundle(page)).toContainText('2번째 묶음')
        expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 2 })
        return
      }
      await expect(page.getByRole('status').filter({ hasText: '몸 설정과 마무리' })).toContainText('다시 보내 주세요.')
      await expect(warning).toHaveCount(0)
      expect(await data.readManifest()).toBe(before)
      // The new content is asked about again before it goes out.
      await send.click()
      await confirm.click()
      await expect(sentBundle(page)).toContainText('2번째 묶음')
      expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 2, finish })
    })
  })
}

test('S03 「이대로 보내기」를 다시 읽는 동안 취소하면 보내지 않는다', async () => {
  await withSendFixture('빠진 동작 재조회', async fixture => {
    const data = await seedSendPlan(fixture, 'sent')
    const assetId = data.asset.meta.assetId
    await switchRigConfiguration({ root: data.lib.root, assetId }, {
      expected: 1, body: { partRig: 'quadruped' }, initialPose: { description: '네 발로 서기' }, reuseBasis: false
    })
    const current = await openAsset(data.lib, assetId)
    const image = blankImage(32, 32)
    setPixel(image, 9, 9, '#c0602e')
    await seedTouch(current, image, profiles.palette)
    await seedPixel(current)
    return data
  }, async (app, data) => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    const before = await data.readManifest()
    const send = page.locator('.ws-next').filter({ hasText: /^보내기$/ })
    const ask = page.getByRole('group', { name: '이전 동작이 빠진 묶음 보내기' })
    const state = page.locator('.ws-state')
    const target = { root: data.lib.root, assetId: data.asset.meta.assetId }
    const pressWhileReading = async () => {
      await send.click()
      await expect(ask).toBeVisible()
      const pending = await pauseIpc(app, EXPORT_IPC.inspectCharacterSend, { all: true })
      await notifyCharacterChanged(app, target)
      await pending.wait()
      await ask.getByRole('button', { name: '이대로 보내기' }).click()
      await expect(state).toHaveText('보낼 내용 확인 중')
      return pending
    }
    const first = await pressWhileReading()
    await ask.getByRole('button', { name: '취소' }).click()
    await first.resume()
    await expect(send).toBeEnabled()
    await expect(state).toHaveText(/^보낼 것/)
    expect(await data.readManifest()).toBe(before)
    const second = await pressWhileReading()
    await second.resume()
    await expect(sentBundle(page)).toContainText('2번째 묶음')
    expect(JSON.parse(await data.readManifest()).motions).not.toHaveProperty('걷기')
  })
})

for (const mode of ['밀어 보기', '겹쳐 보기'] as const) {
  test(`S02 ${mode}로 지난 묶음과 새 덧그리기를 비교한 뒤 보낸다`, async () => {
    await withSendFixture('덧그리기', (fixture) => seedSendPlan(fixture, 'sent'), async (app, data) => {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await openTaskSend(page)
      const finish = sendFinish(page)
      await finish.locator('summary').click()
      for (const name of ['보낼 때 외곽선', '그늘색', '안티에일리어싱']) {
        const setting = finish.getByRole('checkbox', { name })
        await setting.click()
        await expect(setting).toBeChecked()
        await expect(setting).toBeEnabled()
      }
      const plan = sendPlan(page)
      const more = sendHistory(page)
      await more.locator(':scope > summary').click()
      await expect(more).toContainText(/바뀐 픽셀 [1-9][\d,]*개/)
      const compare = page.getByRole('region', { name: '보낼 그림 비교' })
      const compareMode = more.getByRole('button', { name: new RegExp(`^${mode}`) })
      if (await compareMode.getAttribute('aria-pressed') !== 'true') await compareMode.click()
      await expect(compareMode).toHaveAttribute('aria-pressed', 'true')
      await expect(compare.locator('.pic-tag-left')).toContainText('지난 1번째 묶음 · 1판 · 기준 그림')
      await expect(compare.locator('.pic-tag-right')).toContainText('이번 묶음 · 1판 · 기준 그림')
      if (mode === '겹쳐 보기') await expect(more.getByRole('slider', { name: '투명도' })).toBeVisible()
      await plan.getByRole('button', { name: /^걷기 ·/ }).click()
      await expect(compare).toContainText('걷기 · 첫 컷')
      await expect(compare.locator('img.px').first()).toBeVisible()
      await page.locator('.ws-next').filter({ hasText: /^보내기$/ }).click()
      await expect(sentBundle(page)).toContainText('2번째 묶음')
      expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 2, finish: FINISH_STEP_ON, motions: { 걷기: { motionId: data.id } } })
    })
  })
}

for (const action of ['취소', '설정 변경'] as const) {
  test(`S03 옛 기준 경고에서 ${action}하면 지난 묶음이 유지된다`, async () => {
    await withSendFixture('옛 기준', (fixture) => seedSendPlan(fixture, 'old'), async (app, data) => {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '톨', exact: true }).click()
      await openTaskSend(page)
      const plan = sendPlan(page)
      await expect(plan.getByRole('button', { name: /^기준 그림/ })).toContainText('2판')
      await expect(plan.getByRole('button', { name: /^걷기/ })).toContainText('최신 아님')
      for (const name of ['오른쪽 위', '왼쪽 위', '왼쪽 아래']) {
        const row = plan.getByRole('button', { name: new RegExp(`^${name} ·`) })
        await expect(row).toContainText('1판')
        await row.click()
        await expect(row).toHaveAttribute('aria-pressed', 'true')
        await expect(page.getByRole('region', { name: '보낼 그림 비교' })).toContainText(name)
      }
      const more = sendHistory(page)
      await more.locator(':scope > summary').click()
      await expect(more.getByRole('listitem').filter({ hasText: '1번째 묶음' })).toContainText('이름을 확인할 수 없는 항목 1판')
      const before = await data.readManifest()
      await page.getByRole('button', { name: '보내기', exact: true }).click()
      const warning = page.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })
      await expect(warning).toBeVisible()
      if (action === '취소') {
        await warning.getByRole('button', { name: '동작 먼저 고치기' }).click()
        await expect(currentStage(page)).toHaveText('걷기')
      } else {
        await setAssetFinish({ root: data.lib.root, assetId: data.asset.meta.assetId }, { ...FINISH_OFF, outline: FINISH_STEP_ON.outline })
        await warning.getByRole('button', { name: '그대로 보내기' }).click()
        await expect(page.getByText('보낼 내용이 바뀌었습니다', { exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: '보내기', exact: true })).toBeEnabled()
      }
      await expect(warning).toHaveCount(0)
      expect(await data.readManifest()).toBe(before)
    })
  })
}

test('W98 리뷰 · 일 화면 읽기 실패 후에도 옛 기준 동작 확인을 거쳐 보낸다', async () => {
  await withSendFixture('일 화면 읽기 실패', (fixture) => seedSendPlan(fixture, 'old'), async (app, data) => {
    const page = await app.firstWindow()
    await app.evaluate(({ ipcMain }, channel) => {
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, () => ({ ok: false, error: '시험 중 일 화면 읽기 실패' }))
    }, CHARACTER_TASK_IPC.read)
    await page.getByRole('button', { name: '톨', exact: true }).click()
    const fallback = page.getByText(/일 화면을 읽지 못해 단계 화면으로 엽니다/)
    await expect(fallback).toBeVisible()
    await page.locator('.strip-box[title="손질"]').click()
    await expect(fallback).toBeVisible()
    await page.locator('.todo-next').getByRole('button', { name: /^게임에 보내기/ }).click()
    await expect(page.getByRole('heading', { level: 1, name: '게임에 보내기', exact: true })).toBeVisible()
    const warning = page.getByRole('group', { name: '옛 기준 동작과 함께 보내기' })
    await expect(warning).toBeVisible()
    await expect(page.getByRole('region', { name: '옛 기준 동작', exact: true })).toContainText('걷기')
    await expect(page.getByRole('row', { name: /^걷기/ })).toContainText('손질 1판')
    expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 1 })
    await warning.getByRole('button', { name: '그대로 보내기' }).click()
    await expect(page.getByText('2번째 묶음이 보관함에 있습니다', { exact: true })).toBeVisible()
    expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 2, motions: { 걷기: { motionId: data.id } } })
  })
})

test('S04 묶음 쓰기 중단 뒤 다시 보내면 세 판이 한 번만 새 묶음으로 표시된다', async () => {
  await withSendFixture('다시 보내기', (fixture) => seedSendPlan(fixture, 'old'), async (app, data) => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    const before = await data.readManifest()
    await failNextRename(app, data.bundleDir)
    await page.getByRole('button', { name: '보내기', exact: true }).click()
    await page.getByRole('button', { name: '그대로 보내기' }).click()
    const retry = page.getByRole('button', { name: '다시 보내기' })
    await expect(retry).toBeEnabled()
    expect(await data.readManifest()).toBe(before)
    await retry.click()
    await page.getByRole('button', { name: '그대로 보내기' }).click()
    await expect(sentBundle(page)).toContainText('2번째 묶음')
    expect(JSON.parse(await data.readManifest())).toMatchObject({ exportVersion: 2, motions: { 걷기: { motionId: data.id } } })
    for (const mark of data.marks) expect(JSON.parse(await readFile(mark, 'utf8'))).toMatchObject({ exportVersion: 2 })
    const more = sendHistory(page)
    await more.locator(':scope > summary').click()
    const record = more.getByRole('listitem').filter({ hasText: '2번째 묶음' })
    await expect(record).toContainText('손질 2판')
    await expect(record).toContainText('걷기 1판')
    expect(Object.keys((JSON.parse(await data.readManifest()) as ExportJson).files)).toEqual(expect.arrayContaining(['ne', 'nw', 'sw'].map((direction) => `${BASE_PICTURE}-${direction}.png`)))
  })
})

for (const kind of ['character', 'prop'] as const) {
  test(`S05 ${kind === 'character' ? '캐릭터' : '소품'} 전송 성공 줄과 실제 폴더를 확인한다`, async () => {
    const other = await prepareTaskFixture('다른 라이브러리')
    try {
      await withSendFixture('보낼 라이브러리', async (fixture) => {
        const lib = fixture.library
        await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-1.json'), profiles)
        await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'game-2.json'), { ...profiles, gameId: 'game-2' })
        const ai = await prepareFakeAi(dirname(lib.root))
        await ai.setPlan({ loginRequired: true })
        Object.assign(fixture.launch.env, ai.env)
        return fixture
      }, async (app, fixture) => {
        await app.evaluate(({ shell, dialog }, alternate) => {
          const captured = globalThis as unknown as { w74Opened: string[] }
          captured.w74Opened = []
          shell.openPath = async (path: string) => { captured.w74Opened.push(path); return '' }
          dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [alternate] })
        }, other.library.root)
        const page = await app.firstWindow()
        await page.setViewportSize({ width: 1440, height: 900 })
        const button = (name: string) => page.getByRole('button', { name, exact: true })
        await openNewAsset(page)
        if (kind === 'prop') await button('소품').click()
        const profile = page.locator('#new-profile')
        await expect(profile.locator('option[value="game-1"]')).toHaveCount(1)
        await profile.selectOption('game-2')
        await page.locator('#new-name').fill('보낼 것')
        await page.getByLabel('요청 글', { exact: true }).fill('작은 표식')
        await pickTool(page, 'codex')
        await button(kind === 'character' ? '시안 요청 · Codex' : '에셋 만들기 · Codex').click({ timeout: 8000 })
        await expect(page.locator('.new-screen')).toBeHidden()
        const [id] = await listAssetIds(fixture.library)
        const asset = await openAsset(fixture.library, id)
        const stage = new StageStore<PixelDocument>(asset, await exportStageOf(asset))
        const image = blankImage(16, 16)
        setPixel(image, 8, 8, '#c0602e')
        const doc = pixelDocument(16, 16, profiles.palette, await asset.blobs.put(encodePng(image), 'png'))
        await stage.createDraft(kind === 'prop' ? { ...doc, finish: {
          kind: 'prop', anchor: { x: 8, y: 15 }, collision: { x: 8, y: 8, width: 1, height: 1 }, light: null
        } } : doc, 'human')
        await stage.commitVersion('human')
        const mapped = kind === 'character'
        if (mapped) {
          delete asset.meta.initialPose
          await saveAssetMeta(asset)
          await seedPixel(asset)
        }
        const bundleDir = fixture.bundleDir(id)
        await button('라이브러리').click()
        await button('보낼 것').click()
        const next = page.locator('.ws-next')
        if (mapped) {
          await openTaskSend(page)
          await expect(next).toHaveText('보내기')
          await next.click()
        } else {
          await toStageScreen(page, '마무리')
          await button('게임에 보내기').click()
        }
        const sent = mapped ? button('game-workbench에서 가져오기 열기') : button('보냄')
        if (mapped) await expect(sent).toBeEnabled()
        else await expect(sent).toBeDisabled()
        const card = mapped ? sentBundle(page) : page.locator('.confirm-card').filter({ has: sent })
        const folder = card.getByRole('button', { name: mapped ? '보낸 묶음 폴더 보기' : '폴더 열기' })
        await expect(folder).toBeVisible()
        for (const [width, zoom] of [[1440, 1], [900, 1.25]]) {
          await page.setViewportSize({ width, height: 900 })
          await app.evaluate(({ BrowserWindow }, factor) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor), zoom)
          const [a, b] = await Promise.all([sent.boundingBox(), folder.boundingBox()])
          expect(a?.height).toBeGreaterThanOrEqual(36)
          expect(b?.height).toBeGreaterThanOrEqual(36)
          if (!mapped) expect(a && b && Math.abs(a.y + a.height / 2 - (b.y + b.height / 2))).toBeLessThan(4)
          expect(await (mapped ? next : card.locator('.btn-primary')).count()).toBeLessThanOrEqual(1)
        }
        if (mapped) await expect(card).toContainText('1번째 묶음')
        else await expect(card).toContainText('「aixel에서 가져오기」')
        await folder.click()
        await expect.poll(() => app.evaluate(() => (globalThis as unknown as { w74Opened: string[] }).w74Opened)).toEqual([bundleDir])
        expect(JSON.parse(await readFile(join(bundleDir, 'export.json'), 'utf8'))).toMatchObject({ name: '보낼 것', kind, exportVersion: 1, profile: { gameId: 'game-2', version: 1 } })
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1))
        await page.setViewportSize({ width: 1440, height: 900 })
        if (mapped) {
          await expect(page.locator('.ws-map')).toContainText('끝 · 1번째 묶음')
          expect(JSON.parse(await readFile(join(stage.dir, 'exported', 'v1.json'), 'utf8'))).toMatchObject({ exportVersion: 1 })
        }
        const finish = mapped ? sendFinish(page) : page.locator('.asset-finish')
        await finish.locator('summary').click()
        await finish.getByRole('checkbox', { name: '보낼 때 외곽선', exact: true }).check()
        await expect(finish).toContainText('보낼 때 외곽선 설정이 지난번에 보낸 것과 다릅니다')
        const send = mapped ? next.filter({ hasText: /^보내기$/ }) : button('게임에 보내기')
        await expect(send).toBeEnabled()
        await send.click()
        if (mapped) await expect(card).toContainText('2번째 묶음')
        else await expect(sent).toBeDisabled()
        expect(JSON.parse(await readFile(join(bundleDir, 'export.json'), 'utf8'))).toMatchObject({
          exportVersion: 2, finish: { outline: { neighbors: 4, color: 'auto' } }
        })
        expect(await stage.listVersions()).toEqual([1])
        await page.setViewportSize({ width: 850, height: 900 })
        await button('라이브러리').click()
        await expect(page.locator('tr.asset-row', { hasText: '보낼 것' })).toContainText('2번 보냄')
        await button('다른 라이브러리 열기').click()
        await expect(page.getByRole('heading', { name: '다른 라이브러리' })).toBeVisible()
        await page.getByRole('tab', { name: '내보내기' }).click()
        await expect(button('폴더 열기')).toHaveCount(0)
      })
    } finally { await other.dispose() }
  })
}

for (const screen of ['기존 에셋', '새 에셋'] as const) {
  test(`S06 ${screen}을 열어 둔 동안 바뀐 프로필을 다시 읽는다`, async () => {
    await withSendFixture('프로필 변경', async ({ library }) => {
      const profile = join(libraryPaths.profiles(library.root), 'game-1.json')
      await writeJsonAtomic(profile, profiles)
      await createCharacter(library.root, { name: '고블린', request: '작은 고블린', gameId: 'game-1' })
      await writeJsonAtomic(profile, { ...profiles, version: 2, tileSize: { width: 24, height: 24 } })
      return profile
    }, async (app, profile) => {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      if (screen === '새 에셋') {
        await openNewAsset(page)
        const option = page.locator('#new-profile option').first()
        await expect(option).toHaveText('이름 없는 게임 · game-1 2판 · 팔레트 2색 · 캐릭터 키 44px')
        await writeJsonAtomic(profile, { ...profiles, folderName: '작은 광산', version: 3, palette: [...profiles.palette, '#e8e0c8'], referenceHeight: 40 })
        await expect(option).toHaveText('작은 광산 3판 · 팔레트 3색 · 캐릭터 키 40px')
        return
      }
      await page.getByRole('button', { name: '고블린', exact: true }).click()
      const name = page.getByRole('button', { name: '고블린', exact: true })
      const profileChange = page.getByRole('img', { name: '프로필 또는 팔레트 변경' })
      await expect(profileChange).toBeVisible()
      await name.click()
      const info = page.getByRole('dialog', { name: '캐릭터 정보' })
      const warning = info.locator('.hint-warn')
      await expect(warning).toHaveText('게임 프로필 이름 없는 게임 · game-1이 1판에서 2판으로 바뀜 · 이 에셋은 1판 기준')
      await writeJsonAtomic(profile, { ...profiles, version: 3, characters: [{ name: '견본', file: 'sample.png' }] })
      await expect(warning).toHaveCount(0)
      await expect(profileChange).toHaveCount(0)
    })
  })
}

test('받는 게임을 바꾸면 해당 게임의 마지막 묶음과 배율을 보여 준다', async () => {
  await withSendFixture('게임별 묶음', async fixture => {
    const data = await seedSendPlan(fixture, 'new', { gameId: 'game-1' })
    await writeJsonAtomic(join(libraryPaths.profiles(data.lib.root), 'game-2.json'), { ...profiles, gameId: 'game-2', referenceHeight: 36 })
    return data
  }, async (app, { lib, asset }) => {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '톨', exact: true }).click()
    await openTaskSend(page)
    const receiver = page.getByRole('combobox', { name: '받는 게임' })
    for (const [i, game] of ['game-1', 'game-2'].entries()) {
      await receiver.selectOption(game)
      await expect(page.getByText(/처음 가져올 때 표시 배율 제안/)).toHaveText(`처음 가져올 때 표시 배율 제안 ${i === 0 ? 3 : 2}배`)
      await page.locator('.ws-next').click()
      await expect(sentBundle(page)).toContainText(String(i + 1) + '번째 묶음')
      const path = join(lib.root, 'exports-by-game', game, asset.meta.assetId, 'export.json')
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ targetProfile: { gameId: game }, exportVersion: i + 1 })
    }
    await receiver.selectOption('game-1')
    await expect(sentBundle(page)).toContainText('1번째 묶음')
  })
})
