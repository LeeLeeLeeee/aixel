import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { publishedFile, readPublishedBundle } from '../../src/core/exportBundle'
import { createLibrary, libraryPaths, listAssetIds } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { compositePaint } from '../../src/core/methods/paint/composite'
import { blankImage, decodePng, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { BACKGROUND_PAINT_STAGE, type PaintDocument } from '../../src/shared/paint'
import { paintDocumentFromPng } from '../../src/core/methods/paint/tiles'
import { sendToGame } from '../../src/core/sendToGame'
import { createKindAsset } from '../../src/core/stages/kinds'
import { prepareTaskFixture } from './taskFixture'
import { launchTaskApp, openPage } from './w74Tasks'
import { backToLibrary, button } from './w74LnFixture'
import { openNewAsset, openStart } from './newAsset'

function skyline(width: number, height: number): Buffer {
  const image = blankImage(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const ridge = Math.round(height * (0.62 + 0.15 * Math.cos(x * 4 * Math.PI / (width - 1))))
      const color = y === ridge - 1 ? [183, 99, 61, 130] : y >= ridge ? [36, 57, 72, 255] : [24 + Math.floor(y / 4), 42, 65, 255]
      image.data.set(color, (y * width + x) * 4)
    }
  }
  image.data.set([173, 44, 29, 3], 4)
  return encodePng(image)
}

test('배경의 기준 크기, 가로 이음새, 확정과 보내기', async ({}, info) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w157-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '배경 시험')
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'user-data')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await openNewAsset(page)
      await button('배경').click()
      await expect(button('1920×1080')).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('textbox', { name: '요청 글' })).toBeEmpty()
      await openStart(page)
      const png = skyline(640, 300)
      await page.locator('.new-file input').setInputFiles({ name: '노을.png', mimeType: 'image/png', buffer: png })
      await page.keyboard.press('Escape')
      await button('기준 크기 · 640×300').click()
      await page.screenshot({ path: info.outputPath('background-size.png') })
      await button('에셋 만들기').click()
      await button('2D 편집기 열기').click()
      await button('직접 칠하기').click()
      const canvas = page.locator('.pe-canvas')
      const fittedWidth = () => page.locator('.pe-view').evaluate(box =>
        Math.min(box.clientWidth - 36, (box.clientHeight - 36) * 640 / 300, 640 * 4))
      const width = () => canvas.evaluate(el => el.getBoundingClientRect().width)
      await expect.poll(width).toBeCloseTo(await fittedWidth(), 0)
      const seam = button('가로 이음새 보기')
      await expect(seam).toBeEnabled()
      await seam.click()
      const paired = page.getByLabel('배경 두 장을 이은 미리 보기')
      await expect(paired).toBeVisible()
      expect(await paired.evaluate((canvas: HTMLCanvasElement) => {
        const context = canvas.getContext('2d')!
        const first = context.getImageData(0, 0, canvas.width / 2, canvas.height).data
        const second = context.getImageData(canvas.width / 2, 0, canvas.width / 2, canvas.height).data
        return first.some((value, i) => i % 4 === 3 && value > 0) && first.every((value, i) => value === second[i])
      })).toBe(true)
      await page.screenshot({ path: info.outputPath('background-seam.png') })
      await button('편집으로 돌아가기').click()
      await button('세로 이음새 보기').click()
      await expect(paired).toBeVisible()
      await expect(paired).toHaveAttribute('height', '600')
      await button('편집으로 돌아가기').click()
      await button('겹으로 나누기').click()
      await button('직접 칠하기').click()
      await expect.poll(width).toBeCloseTo(await fittedWidth(), 0)
      expect(await canvas.evaluate((el: HTMLCanvasElement) => el.getContext('2d')!.getImageData(0, 0, 1, 1).data[3])).toBe(255)
      await expect(button('판 확정')).toBeEnabled()
      await button('판 확정').click()
      await expect(button('판 확정')).toBeDisabled()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      expect(asset.meta).toMatchObject({ kind: 'background', method: 'paint' })
      const store = new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE)
      await expect.poll(() => store.listVersions()).toEqual([1])
      const version = await store.readVersion(1)
      expect(version.document.canvas).toEqual({ width: 640, height: 300 })
      expect(version.document).not.toHaveProperty('repeat')
      await button('단계 화면으로').click()
      await button('2D 편집기 열기').click()
      await button('직접 칠하기').click()
      await expect(seam).toHaveAttribute('aria-pressed', 'false')
      await button('단계 화면으로').click()
      await button('게임에 보내기').click()
      const send = page.getByRole('dialog', { name: /게임에 보내기|확인 칸/ })
      if (await send.isVisible()) await send.getByRole('button', { name: /^(게임에 )?보내기$/ }).click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      const bundle = (await readPublishedBundle(asset))!
      expect(bundle.exportJson).toMatchObject({ kind: 'background', version: 2, motions: {} })
      expect(Object.keys(bundle.exportJson.files).sort()).toEqual(['asset.json', 'background.png'])
      expect(JSON.parse((await publishedFile(bundle, 'asset.json')).toString())).toEqual({ kind: 'background', version: 1 })
      const exported = decodePng(await publishedFile(bundle, 'background.png'))
      expect([exported.width, exported.height]).toEqual([640, 300])
      expect(Array.from(exported.data.subarray(4, 8))).toEqual([173, 44, 29, 3])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('배경 요청으로 2D 시안을 골라 배경 그림을 확정하고 보낸다', async ({}, info) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w157-design-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '배경 시안 시험')
    await writeFile(join(libraryPaths.profiles(lib.root), 'lantern.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'lantern', name: '등불 길', version: 1, view: 'side', camera: 'side',
      referenceHeight: null, tileSize: null, palette: null, style: null, characters: [], items: []
    }))
    const source = join(temp, 'candidate.png')
    await writeFile(source, skyline(1536, 1024))
    const short = join(temp, 'candidate-short.png')
    await writeFile(short, skyline(640, 200))
    await writeFile(join(temp, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs')
fs.copyFileSync(${JSON.stringify(source)}, 'out/candidate-1.png')
fs.copyFileSync(${JSON.stringify(short)}, 'out/candidate-2.png')
fs.writeFileSync('test-prompt.txt', process.argv.at(-1))
console.log(JSON.stringify({ type: 'turn.completed' }))
`, { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'user-data')],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${temp}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await openNewAsset(page)
      await button('배경').click()
      await page.getByRole('combobox', { name: '게임 프로필' }).selectOption('lantern')
      await page.getByRole('textbox', { name: '요청 글' }).fill('안개 낀 새벽, 자작나무 숲 뒤로 보이는 오래된 돌 수로. 옅은 청록색과 작은 주황빛 등불.')
      await openStart(page)
      await page.locator('.new-file input').setInputFiles({ name: '기준.png', mimeType: 'image/png', buffer: skyline(640, 300) })
      await page.keyboard.press('Escape')
      await button('기준 크기 · 640×300').click()
      await page.getByRole('combobox', { name: '시안 수' }).selectOption('2')
      await button('AI와 모델 고르기').click()
      await page.locator('#new-tool').selectOption('codex')
      await page.getByRole('textbox', { name: '모델' }).fill('gpt-6.2-sol')
      await page.keyboard.press('Escape')
      await button(/에셋 만들기 · Codex/).click()
      const candidate = button(/^시안 1 /)
      await expect(candidate).toContainText('1536×1024 · 그림판과 비율이 달라 위아래를 자릅니다', { timeout: 30_000 })
      const shortCandidate = button(/^시안 2 /)
      await expect(shortCandidate).toContainText('640×200 · 그림판과 비율이 달라 위아래에 투명 여백을 둡니다')
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      const design = new StageStore<PaintDocument>(asset, '01-design')
      await shortCandidate.click()
      await expect(shortCandidate).toHaveAttribute('aria-pressed', 'true')
      const padded = await compositePaint((await design.readDraft()).document, asset.blobs)
      expect([padded.width, padded.height]).toEqual([640, 300])
      expect([49, 50, 249, 250].map((y) => padded.data[y * padded.width * 4 + 3])).toEqual([0, 255, 255, 0])
      await candidate.click()
      const confirm = button(/^시안 1로 확정/)
      await expect(confirm).toBeEnabled()
      await page.screenshot({ path: info.outputPath('background-ai-design.png') })
      const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root: lib.root, assetId: asset.meta.assetId })
      expect(runs).toHaveLength(1)
      const prompt = await readFile(join(asset.dir, 'runs', runs[0].runId, 'work', 'test-prompt.txt'), 'utf8')
      expect(prompt).toContain('가로 640px × 세로 300px')
      expect(prompt).toContain('게임 시점은 옆모습')
      expect(prompt).toContain('주인공이 서고 움직일 자리를 비워')
      expect(prompt).toContain('왼쪽과 오른쪽 끝의 형태, 높이, 색이 서로 이어지게')
      await confirm.click()
      await button(/^배경 그림 /).click()
      await button('2D 편집기 열기').click()
      await button('직접 칠하기').click()
      await button('가로 이음새 보기').click()
      await expect(page.getByLabel('배경 두 장을 이은 미리 보기')).toBeVisible()
      await page.screenshot({ path: info.outputPath('background-ai-seam.png') })
      await button('편집으로 돌아가기').click()
      await button('판 확정').click()
      const stage = new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE)
      await expect.poll(() => stage.listVersions()).toEqual([1])
      const version = await stage.readVersion(1)
      expect(version.document.canvas).toEqual({ width: 640, height: 300 })
      expect(version.inputs).toMatchObject([{ stageId: '01-design', version: 1 }])
      await button('단계 화면으로').click()
      await button('게임에 보내기').click()
      const send = page.getByRole('dialog', { name: /게임에 보내기|확인 칸/ })
      if (await send.isVisible()) await send.getByRole('button', { name: /^(게임에 )?보내기$/ }).click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      const bundle = (await readPublishedBundle(asset))!
      const png = await publishedFile(bundle, 'background.png')
      const image = decodePng(png)
      expect([image.width, image.height]).toEqual([640, 300])
      // The first output row comes from the middle crop, 63 rows into the 640×427 proportional resize.
      expect(Array.from(image.data.subarray(0, 4))).toEqual([62, 42, 65, 255])
      for (let y = 0; y < image.height; y++) {
        const first = y * image.width * 4
        const last = first + (image.width - 1) * 4
        expect(image.data.subarray(first, first + 4)).toEqual(image.data.subarray(last, last + 4))
      }
      await writeFile(info.outputPath('background-ai.png'), png)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('도트 배경은 시안을 보고 게임 화면 크기에 새로 그려 확정한다', async ({}, info) => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w175-dots-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '도트 배경 시험')
    await writeFile(join(libraryPaths.profiles(lib.root), 'lantern.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'lantern', name: '등불 길', version: 1, view: 'side', camera: 'side', screenHeight: 360,
      referenceHeight: null, tileSize: null, palette: ['#182a41', '#24394a', '#b7633d'], style: null, characters: [], items: []
    }))
    // A 시안 as large as the background itself is still only a 시안.
    await writeFile(join(temp, 'design.png'), skyline(1280, 360))
    const drawn = blankImage(1280, 360)
    for (let i = 0; i < drawn.data.length; i += 4) drawn.data.set(i / 4 < 1280 * 220 ? [24, 42, 65, 255] : [36, 57, 74, 255], i)
    await writeFile(join(temp, 'drawn.png'), encodePng(drawn))
    await writeFile(join(temp, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs')
fs.writeFileSync('test-prompt.txt', process.argv.at(-1))
if (fs.existsSync('job.json')) {
  fs.writeFileSync('draw.py', '')
  fs.copyFileSync(${JSON.stringify(join(temp, 'drawn.png'))}, 'out/cut-1.png')
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'said', type: 'agent_message', text: '그렸습니다.' } }))
} else fs.copyFileSync(${JSON.stringify(join(temp, 'design.png'))}, 'out/candidate-1.png')
console.log(JSON.stringify({ type: 'turn.completed' }))
`, { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'user-data')],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${temp}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      await openNewAsset(page)
      await button('배경').click()
      await page.getByRole('combobox', { name: '게임 프로필' }).selectOption('lantern')
      await expect(button('그림 방식')).toHaveText('도트 ▾')
      await button('그림 방식').click()
      await button('2D 그림').click()
      await expect(button('1920×1080')).toHaveAttribute('aria-pressed', 'true')
      await button('그림 방식').click()
      await button('도트').click()
      await openStart(page)
      await expect(button('화면 크기 · 640×360')).toHaveAttribute('aria-pressed', 'true')
      await button('옆으로 길게 · 1280×360').click()
      await page.screenshot({ path: info.outputPath('dots-new.png') })
      await page.keyboard.press('Escape')
      await page.getByRole('textbox', { name: '요청 글' }).fill('달밤의 숲, 멀리 산과 폐허')
      await page.getByRole('combobox', { name: '시안 수' }).selectOption('1')
      await button('AI와 모델 고르기').click()
      await page.locator('#new-tool').selectOption('codex')
      await page.keyboard.press('Escape')
      await button(/에셋 만들기 · Codex/).click()
      const design = button(/^시안 1 /)
      await expect(design).toContainText('참고 시안', { timeout: 30_000 })
      await design.click()
      const draw = button('도트로 그리기')
      await expect(draw).toBeEnabled()
      await expect(button(/^시안 1로 확정/)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('dots-design.png') })
      await draw.click()
      const dots = button(/^시안 2 /)
      await expect(dots).toContainText('1280×360', { timeout: 30_000 })
      await expect(dots).not.toContainText('참고 시안')
      await dots.click()
      const confirm = button(/^시안 2로 확정/)
      await expect(confirm).toBeEnabled()
      await page.screenshot({ path: info.outputPath('dots-drawn.png') })
      // A reason mends the drawn picture; on a 시안 it asks for another 시안.
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('달을 조금 더 크게')
      await expect(page.getByText('범위: 고른 도트 그림 고치기 · 한 장')).toBeVisible()
      await button('Codex에 다시 요청').click()
      const mended = button(/^시안 3 /)
      await expect(mended).toContainText('달을 조금 더 크게', { timeout: 30_000 })
      await expect(mended).not.toContainText('참고 시안')
      await design.click()
      await page.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('달을 왼쪽으로')
      await expect(page.getByText('범위: 새 시안 3장')).toBeVisible()
      await button('Codex에 다시 요청').click()
      await expect(button(/^시안 4 /)).toContainText('참고 시안', { timeout: 30_000 })
      await dots.click()
      await confirm.click()
      const asset = await openAsset(lib, (await listAssetIds(lib))[0])
      const store = new StageStore<PaintDocument>(asset, '01-design')
      await expect.poll(() => store.listVersions()).toEqual([1])
      const kept = await compositePaint((await store.readVersion(1)).document, asset.blobs)
      expect([kept.width, kept.height]).toEqual([1280, 360])
      expect(Buffer.from(kept.data).equals(Buffer.from(drawn.data))).toBe(true)
      const runs = await page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), { root: lib.root, assetId: asset.meta.assetId })
      const prompts = await Promise.all(runs.map(({ runId }) => readFile(join(asset.dir, 'runs', runId, 'work', 'test-prompt.txt'), 'utf8')))
      const palettes = await Promise.all(runs.map(({ runId }) => readFile(join(asset.dir, 'runs', runId, 'work', 'palette.json'), 'utf8').catch(() => null)))
      expect(palettes.filter((text) => text?.toLowerCase().includes('#182a41'))).toHaveLength(2)
      const direct = prompts.filter((text) => text.includes('draw.py'))
      expect(direct).toHaveLength(2)
      expect(direct.filter((text) => text.includes('before.py') && text.includes('달을 조금 더 크게'))).toHaveLength(1)
      const prompt = direct.find((text) => !text.includes('before.py'))!
      for (const words of ['1280×360 격자에 처음부터', '달밤의 숲, 멀리 산과 폐허', 'palette.json', '멀수록 색 수와 대비를 낮춥니다', '주인공이 지나는 자리는 조용하게', '왼쪽 끝과 오른쪽 끝이 이어집니다']) expect(prompt).toContain(words)
      await button(/^배경 그림 /).click()
      await button('2D 편집기 열기').click()
      await button('직접 칠하기').click()
      await button('판 확정').click()
      await expect.poll(() => new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE).listVersions()).toEqual([1])
      await button('단계 화면으로').click()
      await button('게임에 보내기').click()
      const send = page.getByRole('dialog', { name: /게임에 보내기|확인 칸/ })
      if (await send.isVisible()) await send.getByRole('button', { name: /^(게임에 )?보내기$/ }).click()
      await expect.poll(async () => (await readPublishedBundle(asset))?.exportJson.exportVersion).toBe(1)
      const bundle = (await readPublishedBundle(asset))!
      expect(JSON.parse((await publishedFile(bundle, 'asset.json')).toString())).toEqual({ kind: 'background', version: 1, pixel: true })
      const sent = decodePng(await publishedFile(bundle, 'background.png'))
      expect(Buffer.from(sent.data).equals(Buffer.from(drawn.data))).toBe(true)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('보관함에서 고른 배경만 보내고 같은 검색과 종류로 돌아온다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('그림 골라 보내기')
  const { library } = fixture
  try {
    const make = async (name: string, color: number) => {
      const { asset } = await createKindAsset({ root: library.root, name, request: '', gameId: null, method: 'paint', startingPng: skyline(640, 360),
        settings: { kind: 'background', background: { size: { width: 640, height: 360 }, pixel: true } } })
      const paint = new StageStore<PaintDocument>(asset, BACKGROUND_PAINT_STAGE)
      await paint.commitVersion('human')
      await sendToGame(library, asset.meta.assetId, 1)
      const image = decodePng(skyline(640, 360))
      for (let i = 0; i < image.data.length; i += 4) image.data[i] = color
      const doc = await paintDocumentFromPng(encodePng(image), asset.blobs)
      await paint.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, await paint.readDraft())
      await paint.commitVersion('human')
      return asset.meta.assetId
    }
    const ids = [await make('새벽 강가', 72), await make('저녁 강가', 180), await make('구름 너머', 105)]
    const app = await launchTaskApp(fixture.userData, library.root)
    try {
      const page = await openPage(app, 1280, 800)
      const search = page.getByPlaceholder('이름으로 찾기')
      const kind = page.getByRole('combobox', { name: '에셋 종류' })
      await kind.selectOption('background')
      await search.fill('강가')
      await expect(page.locator('tr.asset-row')).toHaveCount(2)
      const check = (name: string) => page.getByRole('checkbox', { name: name + ' 2판 보내기' })
      await check('새벽 강가').check()
      await button(page, '새벽 강가').click()
      await backToLibrary(page)
      await expect(search).toHaveValue('강가')
      await expect(kind).toHaveValue('background')
      await expect(check('새벽 강가')).toBeChecked()
      await check('저녁 강가').check()
      const send = button(page, '선택한 2개 보내기')
      await send.click()
      const list = page.locator('.lib-send-items')
      await expect(list.locator('img')).toHaveCount(2)
      await expect(list).toContainText('새벽 강가 · 2판')
      await expect(list).not.toContainText('구름 너머')
      await button(page, '취소').click()
      await expect(search).toHaveValue('강가')
      await send.click()
      await button(page, '2개 보내기 확인').click()
      await expect(button(page, '안 보낸 판 1개 보내기')).toBeEnabled({ timeout: 20000 })
      const versions = () => Promise.all(ids.map(async id => (await readPublishedBundle(await openAsset(library, id)))?.exportJson.exportVersion))
      expect(await versions()).toEqual([2, 2, 1])
      await button(page, '안 보낸 판 1개 보내기').click()
      await expect(list).toContainText('구름 너머 · 2판')
      await button(page, '1개 보내기 확인').click()
      await expect(button(page, '안 보낸 판 없음')).toBeDisabled({ timeout: 20000 })
      expect(await versions()).toEqual([2, 2, 2])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
