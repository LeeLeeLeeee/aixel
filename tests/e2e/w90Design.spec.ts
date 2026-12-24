// W90 토리 가 묶음: 시안 지우개(①), 지금 기준으로 새로 만들기(②), 라이브러리 시안에서 시작(③), 시안 다시 요청 줄(④),
// 밀어 보기 맞춤(⑤).
import { expect, test, type Page } from '@playwright/test'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { KIND_CARDS } from '../../src/shared/kinds'
import { blankImage, decodePng, encodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCandidates } from '../../src/core/stages/state'
import { inPanel, openNewAsset, openPart, openStart, pickMethod } from './newAsset'
import { waitForTaskScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, DESIGN_PICTURES, launchTaskApp, openPage, pictureTools, pythonPath, workDir } from './w74Tasks'
import { backToLibrary, lnFixture } from './w74LnFixture'
import { openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const next = (page: Page) => page.locator('.ws-next')
const design = (page: Page) => page.locator('[data-workspace-design]')
const choose = (page: Page, number = 1) => page.locator('.dw-candidates').getByRole('button', { name: `시안 ${number}`, exact: true }).click()

async function profile(lib: Library, version: number, referenceHeight: number, gameId = 'g'): Promise<void> {
  await writeFile(join(libraryPaths.profiles(lib.root), `${gameId}.json`), JSON.stringify({
    schemaVersion: 1, gameId, version, view: 'side', camera: 'side', tileSize: null, palette: null,
    style: null, referenceHeight, characters: [], items: []
  }))
}

async function assetsNamed(lib: Library, name: string) {
  const assets = await Promise.all((await listAssetIds(lib)).map((id) => openAsset(lib, id)))
  return assets.filter(({ meta }) => meta.name === name)
}

test('새 에셋 종류마다 이름과 요청 글을 스크롤 없이 입력할 수 있다', async () => {
  const fixture = await prepareTaskFixture('새 에셋 미리 보기')
  const { root } = fixture.library
  try {
    await writeFile(join(libraryPaths.profiles(root), 'forest.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'forest', name: '숲 마을', version: 1, view: 'top', camera: 'quarter',
      tileSize: { width: 24, height: 24 }, palette: null, style: null, referenceHeight: 36, characters: [], items: []
    }))
    const app = await launchTaskApp(fixture.userData, root)
    try {
      const page = await openPage(app, 1440, 900)
      const shots = process.env.AIXEL_W103_FINAL_SHOTS
      if (shots) await mkdir(shots, { recursive: true })
      const shot = async (name: string) => {
        if (shots) await page.screenshot({ path: join(shots, `${name}.png`), scale: 'css' })
      }
      await openNewAsset(page)
      await expect(page.locator('#new-asset-why')).not.toContainText('읽는 중')
      for (const { id, label } of KIND_CARDS) {
        await button(page, label).click()
        const name = page.locator('#new-name')
        const request = page.locator('#new-request')
        // UI는 앱의 기본 한 벌에서 시작해 고를 그림이 없다.
        const start = id === 'ui' ? [] : [page.getByRole('button', { name: '시작할 그림 고르기' })]
        for (const field of [name, request, ...start]) {
          await expect(field).toBeInViewport({ ratio: 1 })
        }
        await expect(page.locator('.new-stage')).toBeInViewport({ ratio: 1 })
        if (id === 'character') {
          for (const part of ['frame', 'pose']) await expect(page.locator(`.new-stage [data-s="${part}"][tabindex="0"]`).first()).toBeInViewport({ ratio: 1 })
          await expect(page.getByLabel('이 캐릭터의 목표')).toBeInViewport({ ratio: 1 })
        }
        if (id === 'door') await expect(page.locator('.new-stage')).toContainText('이 시점의 벽 세트 없음')
        await shot(id)
        if (id === 'character') {
          await openPart(page, 'frame')
          await inPanel(page, '얼굴만').click()
          await expect(page.locator('.new-stage [data-s="pose"]')).toHaveCount(0)
          await expect(page.getByText('팔 벌리기')).toHaveCount(0)
          await shot('character-face')
        }
        if (id === 'effect') {
          await pickMethod(page, '값으로 만들기', '만드는 법')
          await expect(page.getByLabel('말로 요청 (선택)')).toBeInViewport({ ratio: 1 })
          const preview = page.locator('.new-center')
          await expect(preview.getByRole('button', { name: '선으로 모양 그리기' })).toBeVisible()
          await shot('effect-values')
          await page.getByRole('group', { name: '시작 모양' }).getByRole('button').first().click()
          await expect(preview.getByRole('img')).not.toHaveAccessibleName('시작 모양 미리 보기')
          const frame = await preview.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
          await expect.poll(() => preview.locator('canvas').evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())).not.toBe(frame)
          await shot('effect-values-template')
          await pickMethod(page, '레이어로 만들기', '만드는 법')
          await shot('effect-layers')
          await pickMethod(page, '스킬 그림 묶음', '만드는 법')
          await shot('effect-set')
        }
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('얼굴만 미리 보고 칠한 곳만 AI에 요청해 원래 시안과 마스크 밖을 보존한다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W103 시안')
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { name: '가면 여행자', request: '등불을 든 가면 여행자', gameId: null, partRig: 'biped' })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const bytes = await readFile(join(DESIGN_PICTURES, 'cand1.png'))
    const [source] = await appendDesignCandidates(target, [{ bytes }])
    const { width, height } = source
    const redrawn = blankImage(width, height)
    for (let i = 0; i < redrawn.data.length; i += 4) redrawn.data.set([255, 32, 90, 255], i)
    const resultFile = join(workDir(fixture), 'painted.png')
    await writeFile(resultFile, encodePng(redrawn))
    const ai = await prepareFakeAi(workDir(fixture))
    await ai.setPlan({
      savedOriginal: resultFile,
      codexEvents: [
        { event: { type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', id: 'draw' } } },
        { event: { type: 'turn.completed' } }
      ]
    })
    const app = await launchTaskApp(fixture.userData, root, ai.env, { agyDraw: false })
    try {
      const page = await openPage(app, 1440, 900)
      const shots = process.env.AIXEL_W103_SHOTS
      if (shots) await mkdir(shots, { recursive: true })
      await openNewAsset(page)
      await expect(page.locator('.new-stage-panel')).toHaveCount(0)
      const frame = page.locator('.new-stage [data-s="frame"]')
      await openPart(page, 'frame')
      await inPanel(page, '얼굴만').click()
      await inPanel(page, '가려짐').click()
      const view = page.locator('.new-stage [data-s="view"][tabindex="0"]')
      await expect(view).toHaveAttribute('aria-label', '보는 쪽 정면')
      await openPart(page, 'view')
      await inPanel(page, '비스듬히').click()
      await openPart(page, 'frame')
      await inPanel(page, '상반신').click()
      await expect(view).toHaveAttribute('aria-label', '보는 쪽 비스듬히')
      await inPanel(page, '얼굴만').click()
      await openPart(page, 'view')
      await inPanel(page, '정면').click()
      await openPart(page, 'frame')
      await expect(view).toHaveAttribute('aria-label', '보는 쪽 정면')
      await expect(frame).toHaveAttribute('aria-label', '그릴 범위 얼굴만')
      await expect(page.locator('.new-stage [data-s="face"]')).toHaveAttribute('aria-label', '얼굴 가려짐')
      if (shots) await page.screenshot({ path: join(shots, 'new-asset.png'), scale: 'css' })
      await button(page, '그만두기').click()

      await button(page, '가면 여행자').click()
      await expect(design(page)).toBeVisible()
      await choose(page)
      await button(page, '고칠 곳 칠하기').click()
      const canvas = page.getByLabel('시안 1 고칠 곳 칠하기')
      await expect(canvas).toBeVisible()
      const box = (await canvas.boundingBox())!
      await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.5)
      await page.getByLabel('고칠 내용').fill('등불만 분홍색으로')
      if (shots) await page.screenshot({ path: join(shots, 'painted-design.png'), scale: 'css' })
      await next(page).click()
      await expect.poll(async () => (await readCandidates(asset)).length, { timeout: 30_000 }).toBe(2)
      const [kept, painted] = await readCandidates(asset)
      expect(kept.blob).toBe(source.blob)
      expect(painted.fromCandidate).toBe(source.id)
      const original = decodePng(bytes)
      const result = decodePng(await asset.blobs.get({ hash: painted.blob, ext: 'png' }))
      const radius = Math.max(2, Math.round(Math.max(width, height) / 48)) + 2
      const different: number[] = []
      for (let i = 0; i < width * height; i++) {
        const at = i * 4
        if (result.data.subarray(at, at + 4).some((v, channel) => v !== original.data[at + channel])) different.push(i)
      }
      expect(different.length).toBeGreaterThan(0)
      expect(different.every((at) => Math.hypot(at % width - width * 0.45, Math.floor(at / width) - height * 0.5) <= radius)).toBe(true)
      if (shots) {
        await choose(page, 2)
        await page.screenshot({ path: join(shots, 'painted-result.png'), scale: 'css' })
      }
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('시안 지우개로 새 시안을 더하고, 다시 요청 줄 실행 대상과 이름표가 창 안에 있고, 밀어 보기가 같은 자리를 맞춘다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W90 가')
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { name: '돌쥐', request: '등불 든 돌쥐', gameId: null, partRig: 'biped', mannequin: false })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [source] = await appendDesignCandidates(target, [{ bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')) }])
    const ai = await prepareFakeAi(workDir(fixture))
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app, 1440, 960)
      await button(page, '돌쥐').click()
      await expect(design(page)).toBeVisible()
      await choose(page)

      // ① 지우개: 원본은 그대로, 지운 그림은 시안 2로.
      await button(page, '지우개').click()
      const canvas = page.getByLabel('시안 1 지우개')
      await expect(canvas).toBeVisible()
      await expect(next(page)).toHaveText('막힌 곳 보기')
      await next(page).click()
      await expect(page.locator('.ws-todo-warn')).toHaveText('지운 곳 없음')
      await expect(canvas).toBeVisible()
      expect(await readCandidates(asset)).toHaveLength(1)
      const box = (await canvas.boundingBox())!
      for (const y of [0.45, 0.55]) {
        await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * y)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * y, { steps: 12 })
        await page.mouse.up()
      }
      await expect(button(page, '되돌리기')).toBeEnabled()
      await button(page, '되돌리기').click()
      await expect(button(page, '되돌리기')).toBeDisabled()
      await expect(next(page)).toHaveText('새 시안으로 저장')
      await expect(next(page)).toBeEnabled()
      await next(page).click()
      await expect(page.locator('.dw-candidates').getByRole('button', { name: '시안 2', exact: true })).toBeVisible()
      const [kept, erased] = await readCandidates(asset)
      expect(kept.blob).toBe(source.blob)
      expect(erased).toMatchObject({ tool: 'human', fromCandidate: source.id, note: '시안 1에서 지움', width: source.width, height: source.height })
      const before = decodePng(await asset.blobs.get({ hash: kept.blob, ext: 'png' }))
      const after = decodePng(await asset.blobs.get({ hash: erased.blob, ext: 'png' }))
      // The first stroke (y 0.45) stays erased, the undone second one (y 0.55) is back, and nothing else changed.
      const { width: w, height: h } = before
      const radius = Math.max(2, Math.round(Math.max(w, h) / 48))
      const firstY = Math.round(h * 0.45)
      const secondY = Math.round(h * 0.55)
      let firstRow = 0
      let firstRowKept = 0
      let secondRowCleared = 0
      let outside = 0
      let changed = 0
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4
          const opaque = before.data[i + 3] !== 0
          const cleared = opaque && after.data[i + 3] === 0
          if (y === firstY && x >= w * 0.15 && x <= w * 0.85 && opaque) {
            firstRow++
            if (!cleared) firstRowKept++
          }
          if (y === secondY && cleared) secondRowCleared++
          const inFirst = Math.abs(y - h * 0.45) <= radius + 2 && x >= w * 0.1 - radius - 2 && x <= w * 0.9 + radius + 2
          if (cleared && !inFirst) outside++
          if (!cleared && after.data.subarray(i, i + 4).some((value, k) => value !== before.data[i + k])) changed++
        }
      }
      expect(firstRow, '첫 획 아래 원본 칸').toBeGreaterThan(0)
      expect(firstRowKept, '첫 획 아래 남은 칸').toBe(0)
      expect(secondRowCleared, '되돌린 둘째 획 아래 지운 칸').toBe(0)
      expect(outside, '획 밖에서 지운 칸').toBe(0)
      // Cells not erased keep their exact bytes.
      expect(changed).toBe(0)

      // ④ 다시 요청의 다섯 입력 칸과 AI 이름표를 누를 수 있다.
      await button(page, '시안 다시 요청 · AI').click()
      for (const [width, height] of [[1280, 760], [1280, 800], [1440, 960], [1728, 1117], [1920, 1080]]) {
        await page.setViewportSize({ width, height })
        const options = page.locator('.run-options:popover-open')
        const bar = (await options.boundingBox())!
        const picks = options.locator('.run-pick')
        await expect(picks).toHaveCount(3)
        const tools = options
        await expect.poll(() => tools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
        const requestFields = tools.locator('textarea[aria-label="요청 글"], [aria-label="시안 수"], .run-pick select, .run-pick input')
        await expect(requestFields).toHaveCount(5)
        for (const field of await requestFields.all()) {
          await expect.poll(() => field.evaluate((el) => {
            const rect = el.getBoundingClientRect()
            return document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 2) === el
          })).toBe(true)
        }
        const aiChoice = picks.first().locator('select')
        const choiceRoom = await aiChoice.evaluate((select) => {
          const style = getComputedStyle(select)
          const measure = document.createElement('canvas').getContext('2d')!
          measure.font = style.font
          const labelWidths = Array.from((select as HTMLSelectElement).options, ({ text }) => measure.measureText(text).width)
          return select.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 16 - Math.max(...labelWidths)
        })
        expect(choiceRoom, `${width} 실행할 AI 전체 이름`).toBeGreaterThanOrEqual(0)
        for (let i = 0; i < 3; i++) {
          await expect(picks.nth(i).locator('select, input')).toBeInViewport({ ratio: 1 })
          const label = (await picks.nth(i).locator('.hint').boundingBox())!
          const field = (await picks.nth(i).locator('select, input').boundingBox())!
          expect(label.y, `${width} 이름표 ${i}`).toBeGreaterThanOrEqual(bar.y)
          expect(field.y + field.height, `${width} 칸 ${i}`).toBeLessThanOrEqual(bar.y + bar.height)
          const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.run-pick') !== null,
            { x: label.x + label.width / 2, y: label.y + 2 })
          expect(hit, `${width} 이름표 ${i} 윗부분`).toBe(true)
        }
      }
      await page.setViewportSize({ width: 1440, height: 960 })

      await page.keyboard.press('Escape')
      // ⑤ 밀어 보기: 원본의 몸 상자가 결과의 몸 상자와 같은 자리에 온다.
      await choose(page)
      await openStage(page, '픽셀화')
      await ai.setPlan({ style: { pixelize: {} } })
      await expect(next(page)).toHaveText('픽셀화 요청 · AI')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 손질로', { timeout: 60_000 })
      await expect(pictureTools(page).getByRole('button', { name: '밀어 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
      const fitBox = page.locator('.dw-fit[data-aligned]')
      await expect(fitBox).toBeVisible()
      const read = await page.evaluate((value) => window.aixelDesignRedraw.read(value), target)
      if (!read.ok) throw new Error(read.error)
      const last = read.view.candidates[source.id]?.pixelization.last
      if (last?.state !== 'ready' || !last.fit) throw new Error('맞출 변환이 없는 픽셀화 결과입니다.')
      const { fit } = last
      // Where each picture is actually drawn inside its element (object-fit), not only the element's box.
      const drawn = (name: string) => fitBox.getByRole('img', { name, exact: true }).evaluate((img: HTMLImageElement) => {
        const box = img.getBoundingClientRect()
        const { objectFit } = getComputedStyle(img)
        if (objectFit === 'fill') return { x: box.x, y: box.y, width: box.width, height: box.height, objectFit }
        const scale = Math.min(box.width / img.naturalWidth, box.height / img.naturalHeight)
        const width = img.naturalWidth * scale
        const height = img.naturalHeight * scale
        return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height, objectFit }
      })
      const sourceImg = await drawn('원본 · 시안 1')
      const resultImg = await drawn(await fitBox.locator('img.dw-pixel').getAttribute('alt') ?? '')
      expect(sourceImg.objectFit).toBe('fill')
      const sx = sourceImg.width / fit.sourceSize.width
      const sy = sourceImg.height / fit.sourceSize.height
      const rx = resultImg.width / fit.resultSize.width
      const ry = resultImg.height / fit.resultSize.height
      for (const [a, b] of [
        [sourceImg.x + fit.source.x * sx, resultImg.x + fit.result.x * rx],
        [sourceImg.y + fit.source.y * sy, resultImg.y + fit.result.y * ry],
        [sourceImg.x + (fit.source.x + fit.source.width) * sx, resultImg.x + (fit.result.x + fit.result.width) * rx],
        [sourceImg.y + (fit.source.y + fit.source.height) * sy, resultImg.y + (fit.result.y + fit.result.height) * ry]
      ]) expect(Math.abs(a - b)).toBeLessThan(2)
      await expect(page.getByRole('slider', { name: '밀기' })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('라이브러리에서 사라지거나 읽히지 않는 게임 프로필의 이유를 키보드로 연다', async () => {
  const fixture = await lnFixture('W99 게임 프로필 오류')
  try {
    const expectations = [
      { gameId: 'missing', name: '사라진 기준', label: '프로필 없음', detail: /라이브러리에 없음 · 에셋에 복사한 4판 기준/ },
      { gameId: 'unreadable', name: '깨진 기준', label: '프로필 읽기 실패', detail: /읽지 못함 · 에셋에 복사한 4판 기준 \(/ },
    ]
    for (const { gameId, name } of expectations) {
      await profile(fixture.library, 4, 48, gameId)
      await createCharacter(fixture.library.root, { name, request: name, gameId })
    }
    const path = libraryPaths.profiles(fixture.library.root)
    await unlink(join(path, 'missing.json'))
    await writeFile(join(path, 'unreadable.json'), '{')
    await fixture.run(async (page) => {
      for (const { name, label, detail } of expectations) {
        const row = page.locator('.asset-row').filter({ hasText: name })
        await row.getByRole('button', { name, exact: true }).focus()
        await page.keyboard.press('Tab')
        await expect(row.getByRole('button', { name: name + ' 할 일' })).toBeFocused()
        await page.keyboard.press('Tab')
        const badge = row.locator('summary').filter({ hasText: label })
        await expect(badge).toBeFocused()
        await expect(row.getByText(detail)).toBeHidden()
        await page.keyboard.press('Enter')
        await expect(row.getByText(detail)).toBeVisible()
        await expect(row.getByText('옛 기준', { exact: true })).toHaveCount(0)
      }
    })
  } finally {
    await fixture.dispose()
  }
})

test('프로필이 바뀐 캐릭터를 지금 기준으로 새로 만들고, 확정 안 한 라이브러리 시안으로 새 에셋을 시작한다', async () => {
  test.setTimeout(120_000)
  const fixture = await lnFixture('W90 가 시작')
  try {
    const lib = fixture.library
    await profile(lib, 4, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리 머리 아이', gameId: 'g' })
    const target = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    const designs = await Promise.all(['cand1.png', 'cand2.png'].map((name) => readFile(join(DESIGN_PICTURES, name))))
    const [first, second] = await appendDesignCandidates(target, designs.map((bytes) => ({ bytes, tool: 'codex' })))
    await pickCandidate(target, second.id)
    await profile(lib, 5, 40)
    await fixture.run(async (page) => {
      const row = page.locator('.asset-row').filter({ hasText: '토리' })
      await expect(row.getByText('옛 기준', { exact: true })).toHaveAttribute('title', /4판에서 5판으로 바뀜/)
      await row.getByRole('button', { name: '지금 기준으로 새로 만들기' }).click()
      await expect(page.getByText(/시안 2에서 5판 기준 새 에셋을 만들었습니다/)).toBeVisible({ timeout: 20_000 })
      const tori = await assetsNamed(lib, '토리')
      expect(tori).toHaveLength(2)
      const made = tori.find(({ meta }) => meta.assetId !== old.meta.assetId)!
      expect(made.meta.profile).toEqual({ gameId: 'g', version: 5 })
      const [copied] = await readCandidates(made)
      expect(copied.blob).toBe(second.blob)
      expect((await new StageStore(made, '01-design').readDraft()).origin?.candidateId).toBe(copied.id)
      const again = await openAsset(lib, old.meta.assetId)
      expect(again.meta.profile).toEqual({ gameId: 'g', version: 4 })

      await backToLibrary(page)
      await openNewAsset(page)
      await page.locator('#new-name').fill('토리 사본')
      await openStart(page)
      await page.locator('#new-design-source').selectOption({ label: '토리 · 4판 기준 · 시안 1' })
      await expect(page.getByAltText('시작 그림 · 토리 · 4판 기준 · 시안 1')).toBeVisible()
      await page.keyboard.press('Escape')
      await button(page, /^에셋 만들기/).click()
      await waitForTaskScreen(page, '디자인 고르기')
      const [copy] = await assetsNamed(lib, '토리 사본')
      expect(await readCandidates(copy)).toMatchObject([{ tool: 'asset', blob: first.blob, note: '「토리」 시안 1' }])
      expect(await fixture.calls()).toHaveLength(0)
    })
  } finally {
    await fixture.dispose()
  }
})

test('시안 화면 가운데에 그림 도구 완료 여부와 후보를 남기지 않은 까닭이 나오고 다시 요청할 수 있다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('시안 실패 상세')
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { name: '돌쥐', request: '위에서 보는 돌쥐', gameId: null, partRig: 'biped', mannequin: false })
    const ai = await prepareFakeAi(workDir(fixture))
    const message = (text: string) => ({ event: { type: 'item.completed', item: { type: 'agent_message', text } } })
    const drawn = { event: { type: 'item.completed', item: { type: 'tool_call', tool: 'image_generation', id: 'draw' } } }
    const end = { event: { type: 'turn.completed' } }
    const unavailable = '그림 도구를 사용할 수 없었습니다.'
    const rejected = '위에서 보는 모습보다 정면에 가까워 후보를 저장하지 않았습니다.'
    await ai.setPlan({ codexEvents: [message(unavailable), end] })

    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app, 1440, 960)
      await button(page, '돌쥐').click()
      const submit = async () => {
        await expect(next(page)).toHaveText('시안 요청 · AI')
        await next(page).click()
        await page.getByLabel('실행할 AI').selectOption('codex')
        await page.getByLabel('시안 수').selectOption('1')
        await button(page, '시안 요청 보내기').click()
      }
      const detail = page.locator('.dw-empty details')
      await submit()
      await detail.locator('summary').click()
      await expect(detail.getByText('Codex의 그림 생성이 확인되지 않았습니다.', { exact: true })).toBeVisible()
      await expect(detail.getByText(unavailable, { exact: true })).toBeVisible()
      expect(await readCandidates(asset)).toHaveLength(0)

      await ai.setPlan({ codexEvents: [drawn, message(rejected), end] })
      await submit()
      await expect(detail).toContainText(rejected)
      if (await detail.getAttribute('open') === null) await detail.locator('summary').click()
      await expect(detail.getByText('Codex의 그림 생성 도구는 완료됐지만 등록할 시안이 없습니다.', { exact: true })).toBeVisible()
      await expect(detail.getByText(rejected, { exact: true })).toBeVisible()
      expect(await readCandidates(asset)).toHaveLength(0)

      await ai.setPlan({
        codexEvents: [drawn, message('시안 한 장을 저장했습니다.'), end],
        savedOriginal: join(DESIGN_PICTURES, 'cand1.png')
      })
      await submit()
      await expect(page.locator('.dw-candidates').getByRole('button', { name: '시안 1', exact: true })).toBeVisible()
      await expect(detail).toHaveCount(0)
      expect(await readCandidates(asset)).toMatchObject([{ tool: 'codex' }])
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})
