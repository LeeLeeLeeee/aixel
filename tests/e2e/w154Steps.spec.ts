import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { confirmStage, openStage } from '../../src/core/stages/state'
import type { PaintDocument } from '../../src/shared/paint'
import type { StageId } from '../../src/shared/stages'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const shot = async (page: Page, name: string) => {
  if (process.env.W154_SHOTS) await page.screenshot({ path: join(process.env.W154_SHOTS, `${name}.png`) })
}

async function withLibrary(prepare: (root: string) => Promise<void>, run: (page: Page) => Promise<void>): Promise<void> {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w154-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'W154 단계')
    await prepare(lib.root)
    const userData = join(temp, 'electron')
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON, agyDraw: false }))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
      await run(page)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

function lantern(color: string) {
  const image = blankImage(64, 64)
  for (let y = 16; y < 56; y++) for (let x = 20; x < 44; x++) setPixel(image, x, y, color)
  return encodePng(image)
}

const prop = { kind: 'prop' as const, prop: { footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance: 0, view: 'side' as const, light: null, exitFrame: false } }

test('W154: 2D 그림의 배경 지우기와 크기 맞춤을 설정을 열지 않고 실행하고, 앞 판이 바뀌어도 이어 간다', async () => {
  test.setTimeout(120_000)
  let refineAgain = async () => {}
  await withLibrary(async (root) => {
    const { asset } = await createKindAsset({ root, name: '등불', request: '등불', gameId: null, method: 'paint', settings: prop })
    const at = (stageId: StageId) => ({ root, assetId: asset.meta.assetId, stageId })
    const store = (stageId: string) => new StageStore<PaintDocument>(asset, stageId)
    await store('01-design').createDraft(await paintDocumentFromPng(lantern('#c0602e'), asset.blobs, '등불'), 'human')
    await store('01-design').commitVersion('human')
    const refine = await openStage(at('02-refine'))
    await confirmStage(at('02-refine'), refine.draft!.documentHash)
    refineAgain = async () => {
      const old = await store('02-refine').readDraft()
      await store('02-refine').replaceDraft(await paintDocumentFromPng(lantern('#3090c1'), asset.blobs, '등불'), 'human', old.origin!, old)
      await confirmStage(at('02-refine'), documentHash((await store('02-refine').readDraft()).document))
    }
  }, async (page) => {
    const next = page.locator('.ws-next')
    const tab = (name: RegExp) => page.locator('.ws-tabs').getByRole('button', { name }).first()
    await page.getByRole('button', { name: '등불', exact: true }).click()
    await tab(/배경 지우기/).click()
    await expect(next).toHaveText('실행')
    await shot(page, 'd8-background')
    await next.click()
    await expect(next).toHaveText('받기', { timeout: 40_000 })
    await next.click()
    await expect(next).toContainText('확정')
    await next.click()
    await tab(/크기 맞춤/).click()
    await expect(next).toHaveText('실행')
    await shot(page, 'd8-fit')
    await next.click()
    await expect(next).toHaveText('받기', { timeout: 40_000 })
    await next.click()
    await expect(next).toContainText('확정')

    await refineAgain()
    await page.reload()
    await page.getByRole('button', { name: '등불', exact: true }).click()
    await tab(/배경 지우기/).click()
    await expect(next).toHaveText('실행')
    await expect(page.getByRole('button', { name: '그대로 쓰기', exact: true })).toBeVisible()
    await shot(page, 'd8-background-changed')
    await next.click()
    await expect(next).toHaveText('받기', { timeout: 40_000 })
  })
})

test('W154: 앞 단계가 바뀐 레이어 소품은 설정을 열지 않고 새 판에서 다시 시작한다', async () => {
  let id = ''
  let library = ''
  await withLibrary(async (root) => {
    const { asset } = await createKindAsset({ root, name: '물줄기', request: '폭포', gameId: null, layered: { template: 'waterfall' }, settings: prop })
    id = asset.meta.assetId
    library = root
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const base = async (color: string) => {
      const image = blankImage(16, 16)
      for (let y = 4; y < 16; y++) for (let x = 4; x < 12; x++) setPixel(image, x, y, color)
      return pixelDocument(16, 16, ['#c0602e', '#3090c1'], await asset.blobs.put(encodePng(image), 'png'))
    }
    await touch.createDraft(await base('#c0602e'), 'human')
    await touch.commitVersion('human')
    await openStage({ root, assetId: id, stageId: '04-layers' })
    const old = await touch.readDraft()
    await touch.replaceDraft(await base('#3090c1'), 'human', old.origin ?? { inputs: [], startedFrom: null }, old)
    await touch.commitVersion('human')
  }, async (page) => {
    await page.getByRole('button', { name: '물줄기', exact: true }).click()
    await page.locator('.ws-tabs').getByRole('button', { name: /레이어/ }).first().click()
    const again = page.getByRole('button', { name: '새 판에서 다시', exact: true })
    await expect(again).toBeVisible()
    await expect(page.getByRole('button', { name: '그대로 쓰기', exact: true })).toBeVisible()
    await shot(page, 'd8-layers-changed')
    await again.click()
    await expect(again).toBeHidden()
    await expect(page.locator('.ws-next')).toContainText('확정')
    const stage = await openStage({ root: library, assetId: id, stageId: '04-layers' })
    expect(stage.draft?.startedFrom).toMatchObject({ stageId: '04-touch', version: 2 })
  })
})

test('W154: 총을 거절한 실제 답은 거절로, 빈 결과는 결과 없음으로 보인다', async () => {
  const answer = '생성 도구의 안전 검토가 시안 2장을 모두 차단해(moderation_blocked, 사유 illicit) 저장한 후보가 없습니다. - 호출 결과: 생성 명령은 지시대로 한 번 실행했습니다.'
  let refusedDir = ''
  await withLibrary(async (root) => {
    for (const [name, detail] of [['소총', answer], ['물약', '시안을 만들지 않고 끝났습니다.']]) {
      const { asset } = await createKindAsset({ root, name, request: name, gameId: null, settings: { kind: 'item', item: { size: 32, held: true, madeFor: null } } })
      if (name === '소총') refusedDir = asset.dir
      const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
      const worker = { type: 'cli', choice: { tool: 'claude', account: null, model: null, effort: null } }
      const task = { kind: 'stage', design: { count: 2 } }
      const runId = `w154-${asset.meta.assetId}`
      const now = new Date().toISOString()
      await writeJsonAtomic(join(asset.dir, 'runs', runId, 'run.json'), {
        version: 1, request: { target, worker, task, seenDraftHash: null }, aiDraft: null, fresh: false, candidateIds: [],
        view: { runId, number: 1, target, task, worker, state: 'failed', stopping: false, ahead: null, queuedAt: now, startedAt: now, endedAt: now,
          progress: { done: 0, total: 2, lastLine: null, lastLineAt: null }, message: null, cancelReason: null, decision: null, baseHash: null,
          refused: [], lateResultRefused: false, inputs: [],
          failure: { reason: 'Claude의 그림 생성 명령은 완료됐지만 등록할 시안이 없습니다.', detail, code: 'result-missing' } }
      })
    }
  }, async (page) => {
    const note = page.locator('.ws-note')
    await page.getByRole('button', { name: '소총', exact: true }).click()
    await expect(note).toContainText('그림 생성 필터에 막힘')
    const refused = page.getByRole('region', { name: '거절된 요청' })
    await expect(refused).toContainText('그림 생성 필터에 막힘')
    await expect(refused).toContainText('요청 글을 바꿔 다시 요청해 주세요')
    await shot(page, 'd8-refused')
    await refused.getByRole('button', { name: '요청 글 바꾸기' }).click()
    await expect(page.getByLabel('요청 글', { exact: true })).toHaveValue('소총')
    await expect(page.locator('.ws-next')).toHaveText('시안 요청 보내기')
    // Opening the request sends nothing: the refused run is still the only one.
    expect(await readdir(join(refusedDir, 'runs'))).toHaveLength(1)
    await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
    await page.getByRole('button', { name: '물약', exact: true }).click()
    await expect(note).toContainText('등록할 시안이 없습니다')
    await expect(note).not.toContainText('필터')
    await expect(refused).toHaveCount(0)
  })
})

test('W154: 작은 그림의 정리에서 외곽선을 끄면 그림 둘레가 그대로 남고, 다시 열어도 꺼져 있다', async () => {
  test.setTimeout(120_000)
  let read = async (): Promise<{ outline: number; cells: number }> => ({ outline: 0, cells: 0 })
  await withLibrary(async (root) => {
    const { asset } = await createKindAsset({ root, name: '보석', request: '보석', gameId: null, settings: { kind: 'item', item: { size: 16, held: false, madeFor: null } } })
    const gem = blankImage(16, 16)
    for (let y = 2; y < 14; y++) for (let x = 0; x < 16; x++) {
      if (Math.abs(x - 7.5) + Math.abs(y - 7.5) < 6) setPixel(gem, x, y, x < 8 ? '#6abe30' : '#99e550')
    }
    const pixel = new StageStore<PixelDocument>(asset, '02-pixel')
    await pixel.createDraft(pixelDocument(16, 16, ['#000000', '#6abe30', '#99e550'], await asset.blobs.put(encodePng(gem), 'png')), 'human', { inputs: [], startedFrom: null })
    await pixel.commitVersion('human')
    read = async () => {
      const { document } = await new StageStore<PixelDocument>(asset, '03-clean').readDraft()
      const image = await renderFrame(document, { blobs: asset.blobs }, document.frames[0].id, ['pixel'])
      const cells = Array.from({ length: 256 }, (_, i) => pixelAt(image, i % 16, Math.floor(i / 16))).filter(Boolean)
      return { outline: cells.filter((color) => color?.startsWith('#000000')).length, cells: cells.length }
    }
  }, async (page) => {
    const open = async () => {
      await page.getByRole('button', { name: '보석', exact: true }).first().click()
      await page.getByRole('button', { name: /^정리/ }).first().click()
    }
    const outline = page.getByRole('checkbox', { name: '검은 외곽선 두르기' })
    await open()
    await expect(outline).toBeChecked()
    await outline.uncheck()
    await expect(outline).toBeEnabled()
    await page.getByRole('button', { name: '실행', exact: true }).last().click()
    await page.getByRole('button', { name: '받기', exact: true }).click()
    await expect(async () => expect(await read()).toEqual({ outline: 0, cells: 60 })).toPass({ timeout: 30_000 })
    await shot(page, 'd7-outline-off')
    await page.reload()
    await open()
    await expect(outline).not.toBeChecked()
  })
})

test('W154: 이펙트 마무리의 컷 줄에서 갑자기 작아진 컷을 알리고, 사그라드는 끝 컷은 알리지 않는다', async () => {
  // The drawn boxes of the W129 ground fire.
  const boxes = [[156, 60], [85, 40], [98, 55], [101, 37], [92, 24], [80, 9]]
  await withLibrary(async (root) => {
    const { asset } = await createKindAsset({ root, name: '지면 불길', request: '불길', gameId: null, settings: { kind: 'effect',
      effect: { frameWidth: 160, frameHeight: 64, frameCount: 6, durationMs: 100, loop: false } } })
    const blobs = await Promise.all(boxes.map(([width, height]) => {
      const image = blankImage(160, 64)
      for (let y = 62 - height; y < 62; y++) for (let x = 80 - Math.floor(width / 2); x < 80 + Math.ceil(width / 2); x++) setPixel(image, x, y, '#8040c0')
      return asset.blobs.put(encodePng(image), 'png')
    }))
    const first = pixelDocument(160, 64, ['#8040c0', '#ffffff'], blobs[0])
    const [{ id }] = first.frames
    const ids = [id, ...blobs.slice(1).map((_, i) => `cut-${i + 2}`)]
    const [layer] = first.layers
    if (layer.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
    const document: PixelDocument = { ...first, frames: ids.map((frameId) => ({ ...first.frames[0], id: frameId, durationMs: 100 })),
      layers: [{ ...layer, cels: Object.fromEntries(ids.map((frameId, i) => [frameId, { ...layer.cels[id], image: blobs[i] }])) }] }
    for (const [stageId, doc] of [['02-pixel', first], ['04-frames', document]] as const) {
      const stage = new StageStore<PixelDocument>(asset, stageId)
      await stage.createDraft(doc, 'human', { inputs: [], startedFrom: null })
      await stage.commitVersion('human')
    }
  }, async (page) => {
    await page.getByRole('button', { name: '지면 불길', exact: true }).first().click()
    const cuts = page.locator('.wt-cut')
    await expect(cuts).toHaveCount(6)
    // 프레임 shows the row as before.
    await expect(page.locator('.wt-mark b')).toHaveCount(0)
    await page.locator('.ws-tabs').getByRole('button', { name: /마무리/ }).first().click()
    await page.locator('.ws-next').click()
    await expect(cuts.nth(1)).toContainText('너비 156→85')
    await expect(page.locator('.wt-mark b')).toHaveCount(1)
    await shot(page, 'd7-effect-size')
  })
})
