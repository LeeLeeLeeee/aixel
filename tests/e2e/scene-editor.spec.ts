import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { importScene } from '../../src/core/methods/scene/import'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { SCENE_STAGES, type SceneDocument } from '../../src/shared/scene'
import { openNewAsset } from './newAsset'
import { toStageScreen } from './stageScreen'
import { prepareTaskFixture } from './taskFixture'

const FIXTURES = join(__dirname, '..', 'fixtures', 'm9-3d')

async function y(page: Page, name: string): Promise<number> {
  const box = await page.getByRole('button', { name, exact: true }).boundingBox()
  if (!box) throw new Error(`${name} 단추가 보이지 않습니다`)
  return box.y
}

async function dragGrip(page: Page, grip: Locator, dx: number, dy: number, during?: () => Promise<void>, across = 0.5) {
  await grip.scrollIntoViewIfNeeded()
  const box = await grip.boundingBox()
  if (!box) throw new Error('끌 손잡이를 찾을 수 없습니다.')
  const x = box.x + box.width * across
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 4 })
  await during?.()
  await page.mouse.up()
}

test('3D editor edits 01–03 in the pixel editor frame without moving its buttons', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-scene-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '3D 시험')
    const asset = await importScene(lib, { file: join(FIXTURES, 'Kenney-character-a.glb'), name: '블록 캐릭터' })
    // A pixel asset in the same library, opened at the end for a side-by-side screenshot of the two editors.
    const sample = blankImage(24, 16)
    for (let i = 4; i < 12; i++) setPixel(sample, i, 8, '#14121a')
    await writeFile(join(temp, '생쥐.png'), encodePng(sample))
    await importPicture(lib, join(temp, '생쥐.png'), { name: '픽셀 생쥐' })

    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.setViewportSize({ width: 1280, height: 800 })

      // 라이브러리: 3D can be chosen for a character; the import button says why it waits.
      await openNewAsset(page)
      await button('3D').click()
      await expect(page.locator('#new-asset-why')).toHaveText('GLB 파일을 골라 주세요.')
      // W67a 리뷰 2: the new-asset screen itself says how a render reaches the game (the list row is hidden under it).
      await expect(page.locator('.new-screen').getByText('3D 렌더를 시작할 그림으로 골라 픽셀 에셋을 만든 뒤, 그 에셋에서 게임에 보냅니다.', { exact: false })).toBeVisible()
      await button('그만두기').click()

      await button('블록 캐릭터').click()
      await expect(page.locator('.asset-line')).toContainText('캐릭터 · 3D')
      await expect(page.locator('.asset-line')).toContainText('내보내기: 다른 에셋을 거쳐 보냄')
      // The stage picture of 01 is the off-screen preview: drawn once when missing, then shown without words.
      await expect(page.locator('.pic-area .pic-tag').first()).toHaveText('작업본', { timeout: 20_000 })
      await expect(page.locator('.pic-area .pic-empty')).toHaveCount(0)
      await button('직접 고치기').click()

      await expect(page.locator('h1')).toHaveText('모델 · 편집기')
      await expect(page.locator('.sc-props h2')).toHaveText('모델 · 모델')
      await expect(page.locator('.sc-view-note')).toHaveText('끌어서 돌리고 휠로 확대합니다.')
      await expect(page.locator('.sc-view-label')).toHaveText('자유 보기 · 보기만 바뀜')
      // U6: the imported model is not asked for again; the generator place says it is not used.
      await expect(page.getByText('GLB 파일을 가져와 주세요.')).toHaveCount(0)
      await expect(page.getByText('가져온 GLB 모형을 쓰는 중 · 바꾸려면 「GLB 바꾸기」로 다시 가져옵니다. 모델 생성기는 쓰지 않습니다.')).toBeVisible()
      // Until M9-tools answers sceneRender:preview, the stored preview's failure is in words in its fixed place.
      await expect(page.locator('.sc-preview-words')).toContainText('저장 미리보기')
      await expect(page.locator('.sc-png-facts').first()).toContainText('동 · 컷 1/1 · 128×128px')

      const undoY = await y(page, '되돌리기')
      const commitY = await y(page, '판 확정')
      const pngBox = await page.locator('.sc-png-box').boundingBox()
      const still = async (): Promise<void> => {
        expect(await y(page, '되돌리기')).toBe(undoY)
        expect(await y(page, '판 확정')).toBe(commitY)
        expect(await page.locator('.sc-png-box').boundingBox()).toEqual(pngBox)
        expect(await page.locator('.sc-props').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
        expect(await page.locator('.ed-side').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
      }

      await button('렌더 카메라').click()
      await expect(page.locator('.sc-view-label')).toHaveText('렌더 카메라 동')
      for (const id of ['남', '북', '서']) {
        await button(id).click()
        await expect(page.locator('.sc-png-facts').first()).toContainText(' · 컷 1/1 · ')
        await still()
      }
      await button('동 기준').click()
      await button('1배 보기 끔').click()
      await expect(page.locator('.sc-png-facts').first()).toContainText('1배')
      await button('바닥선 켬').click()
      await expect(button('바닥선 끔')).toBeVisible()
      await still()
      await expect(button('재생 끔')).toBeDisabled()
      await expect(page.locator('.sc-footer-why')).toHaveText('정지 계획은 컷이 하나입니다.')

      // One drag is one edit, with a live preview and an Escape path.
      const modelDraft = new StageStore<SceneDocument>(asset, SCENE_STAGES.model)
      const model = (await modelDraft.readDraft()).document.model
      const scale = button('모델 배율 모서리')
      await dragGrip(page, scale, 16, 12, async () => {
        await expect(page.locator('.sc-status')).toContainText('모델 미리 보는 중')
        await expect(page.locator('.ed-state')).toHaveText('고치던 값을 저장하거나 Esc로 되돌려 주세요.')
        expect((await modelDraft.readDraft()).document.model.scale).toBe(model.scale)
      })
      await expect.poll(async () => (await modelDraft.readDraft()).history.done.length).toBe(1)
      const enlarged = (await modelDraft.readDraft()).document.model.scale
      expect(enlarged).toBeGreaterThan(model.scale)
      await still()
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.scale).toBe(model.scale)
      await button('다시 하기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.scale).toBe(enlarged)
      await dragGrip(page, scale, -10, -10, () => scale.press('Escape'))
      await expect(page.locator('.sc-status')).toHaveText('작업본')
      expect((await modelDraft.readDraft()).history.done.length).toBe(1)
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.scale).toBe(model.scale)
      await button('모델 X축 회전').press('ArrowRight')
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.rotation.x).toBe(model.rotation.x + 1)
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.rotation.x).toBe(model.rotation.x)
      await button('바닥 기준점 X').press('ArrowRight')
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.ground.x).toBeCloseTo(model.ground.x + 0.01)
      await button('되돌리기').click()
      await expect.poll(async () => (await modelDraft.readDraft()).document.model.ground.x).toBe(model.ground.x)
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-01-1280.png') })

      await expect(page.locator('.ed-state')).toHaveText('확정한 판 없음 · 지금 작업본을 확정할 수 있습니다')
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')

      // 02 재질 and 03 조명과 카메라 open the same frame with their own items.
      await button('단계 화면으로').click()
      await page.getByRole('button', { name: /재질/ }).first().click()
      await button('직접 고치기').click()
      await expect(page.locator('.sc-props h2')).toHaveText('재질 · 재질')
      await expect(page.locator('.sc-view-note')).toHaveText('끌어서 돌리고 휠로 확대합니다.')
      await expect(page.getByText(/고른 재질: .* · 가져온 값 그대로/)).toBeVisible()
      await expect(button('가져온 값으로')).toBeDisabled()
      await expect(page.getByText('덮어쓴 값이 없습니다.')).toBeVisible()
      // Kenney's material is unlit: roughness and metalness say why they are off; colour still works.
      await expect(page.getByText('무조명 재질이라 거칠기와 금속성이 그림에 영향을 주지 않습니다.')).toBeVisible()
      await expect(page.getByRole('group', { name: '거칠기', exact: true }).getByRole('button', { name: '매끈하게' })).toBeDisabled()
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-02-1280.png') })
      await page.getByLabel('기본색', { exact: true }).fill('#c86432')
      await page.getByLabel('기본색', { exact: true }).blur()
      await expect(page.getByText(/고른 재질: .* · 덮어쓴 값/)).toBeVisible()
      await expect(button('가져온 값으로')).toBeEnabled()
      await button('가져온 값으로').click()
      await expect(page.getByText(/고른 재질: .* · 가져온 값 그대로/)).toBeVisible()
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')

      await button('단계 화면으로').click()
      await page.getByRole('button', { name: /조명과 카메라/ }).first().click()
      await button('직접 고치기').click()
      await expect(page.locator('.sc-view-note')).toHaveText('끌어서 돌리고 휠로 확대합니다.')
      const undo03 = await y(page, '되돌리기')
      const commit03 = await y(page, '판 확정')
      const checks03 = (await page.getByRole('heading', { name: '검사' }).boundingBox())!.y
      for (const name of ['조명', '카메라', '캔버스', '컷 계획']) {
        await button(name).click()
        await expect(page.locator('.sc-props h2')).toHaveText(`조명과 카메라 · ${name}`)
        expect(await y(page, '되돌리기')).toBe(undo03)
        expect(await y(page, '판 확정')).toBe(commit03)
        expect((await page.getByRole('heading', { name: '검사' }).boundingBox())!.y).toBe(checks03)
        expect(await page.locator('.sc-props').evaluate((el) => el.scrollHeight <= el.clientHeight), name).toBe(true)
        if (shots) await page.screenshot({ path: join(shots, `scene-editor-03-${name}-1280.png`) })
      }
      const cameraDraft = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
      await button('조명').click()
      const cameraStart = (await cameraDraft.readDraft()).document
      await dragGrip(page, button('주 조명 방향'), 8, 5)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.lighting.key).toMatchObject({
        azimuthDeg: cameraStart.lighting.key.azimuthDeg + 16, elevationDeg: cameraStart.lighting.key.elevationDeg - 10
      })
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.lighting).toEqual(cameraStart.lighting)
      await button('카메라').click()
      await expect(page.locator('.sc-view-label')).toContainText('렌더 카메라')
      await button('바라보는 점 X').press('ArrowRight')
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera.target.x).toBeCloseTo(cameraStart.camera.target.x + 0.01)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera).toEqual(cameraStart.camera)
      await dragGrip(page, button('렌더 카메라 구도'), 20, 8, undefined, 0.25)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera.directions).not.toEqual(cameraStart.camera.directions)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera).toEqual(cameraStart.camera)
      await page.locator('.sc-live').hover({ position: { x: 50, y: 50 } })
      await page.mouse.wheel(0, -100)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera.projection).not.toEqual(cameraStart.camera.projection)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.camera).toEqual(cameraStart.camera)

      await button('캔버스').click()
      await button('PNG 바닥 기준점').press('ArrowLeft')
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.anchor.x).toBe(cameraStart.renderSettings.anchor.x - 1)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings).toEqual(cameraStart.renderSettings)
      await dragGrip(page, button('위 여백'), 0, 6)
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.margin.top).toBeGreaterThan(cameraStart.renderSettings.margin.top)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings).toEqual(cameraStart.renderSettings)
      await page.getByRole('group', { name: '가로', exact: true }).getByRole('button', { name: '96' }).click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.canvas.width).toBe(96)
      const direct = page.locator('.sc-size-choices').first().locator('input[type="number"]')
      await expect(direct).toBeHidden()
      await page.getByText('직접 적기', { exact: true }).first().click()
      await direct.fill('97')
      await direct.press('Enter')
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.canvas.width).toBe(97)
      await page.getByText('직접 적기', { exact: true }).first().click()
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings.canvas.width).toBe(96)
      await button('되돌리기').click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.renderSettings).toEqual(cameraStart.renderSettings)
      await button('외곽선 끔').click()
      await expect(button('외곽선 켬')).toBeVisible()
      await expect(page.locator('.sc-history-why')).toHaveText('다시 할 편집이 없습니다.')
      await button('컷 계획').click()
      await expect(page.locator('.sc-line').filter({ hasText: /정지 계획은 렌더에 필요해 지울 수 없습니다|동작 클립이 없는 모델입니다/ })).toBeVisible()
      expect(await page.locator('.ed-side').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-1280.png') })
      await button('동작 계획 더하기').click()
      const cutPicker = page.getByRole('group', { name: '컷 고르기' })
      await cutPicker.getByRole('button', { name: '2', exact: true }).click()
      const added = await cameraDraft.readDraft()
      const take = added.document.takes.find(({ kind }) => kind === 'motion')!
      expect(take.frames).toHaveLength(4)
      await dragGrip(page, button('컷 시간 끝'), 25, 0)
      await expect.poll(async () => (await cameraDraft.readDraft()).history.done.length).toBe(added.history.done.length + 1)
      const changed = (await cameraDraft.readDraft()).document.takes.find(({ id }) => id === take.id)!
      expect(changed.frames[1].durationMs).toBeGreaterThan(take.frames[1].durationMs)
      expect(changed.frames.filter((_, i) => i !== 1)).toEqual(take.frames.filter((_, i) => i !== 1))
      await page.getByRole('group', { name: '컷 수' }).getByRole('button', { name: '6' }).click()
      await expect.poll(async () => (await cameraDraft.readDraft()).document.takes.find(({ id }) => id === take.id)?.frames.length).toBe(6)
      if (shots) await page.screenshot({ path: join(shots, 'scene-editor-motion-1280.png') })

      if (shots) {
        await page.getByRole('button', { name: '라이브러리' }).first().click()
        await button('픽셀 생쥐').click()
        await button('직접 고치기').click()
        await expect(page.locator('h1')).toContainText('편집기')
        await page.screenshot({ path: join(shots, 'pixel-editor-1280.png') })
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('3D material chips show off-preset GLB values and save the chosen overrides', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-scene-material-'))
  try {
    // Keep Fox's original roughness (0.58) and give the test copy off-preset metalness too.
    const fox = await readFile(join(FIXTURES, 'Fox.glb'))
    const jsonEnd = 20 + fox.readUInt32LE(12)
    const gltf = JSON.parse(fox.toString('utf8', 20, jsonEnd)) as { materials: { pbrMetallicRoughness: { metallicFactor: number } }[] }
    gltf.materials[0].pbrMetallicRoughness.metallicFactor = 0.25
    const json = Buffer.from(JSON.stringify(gltf))
    const paddedLength = Math.ceil(json.length / 4) * 4
    const header = Buffer.from(fox.subarray(0, 20))
    header.writeUInt32LE(20 + paddedLength + fox.length - jsonEnd, 8)
    header.writeUInt32LE(paddedLength, 12)
    const file = join(temp, 'Fox.glb')
    await writeFile(file, Buffer.concat([header, json, Buffer.alloc(paddedLength - json.length, 0x20), fox.subarray(jsonEnd)]))

    const lib = await createLibrary(join(temp, 'lib'), '재질 시험')
    const asset = await importScene(lib, { file, name: '여우' })
    await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).commitVersion('human')
    const stage = new StageStore<SceneDocument>(asset, SCENE_STAGES.materials)
    const overrides = async () => (await stage.readDraft()).document.materials

    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '여우', exact: true }).click()
      await page.getByRole('button', { name: /재질/ }).first().click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()

      const roughness = page.getByRole('group', { name: '거칠기', exact: true })
      const metalness = page.getByRole('group', { name: '금속성', exact: true })
      await expect(roughness).toContainText('원래 값 58%')
      await expect(metalness).toContainText('원래 값 25%')
      await expect(roughness.getByRole('button', { pressed: true })).toHaveCount(0)
      await expect(metalness.getByRole('button', { pressed: true })).toHaveCount(0)
      expect(await overrides()).toEqual([])

      const roughChip = roughness.getByRole('button', { name: '거칠게' })
      await roughChip.click()
      await expect(roughChip).toHaveAttribute('aria-pressed', 'true')
      await expect(metalness).toContainText('원래 값 25%')
      await expect.poll(overrides).toMatchObject([{ materialIndex: 0, roughness: 1 }])

      const metalChip = metalness.getByRole('button', { name: '없음' })
      await metalChip.click()
      await expect(metalChip).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(overrides).toMatchObject([{ materialIndex: 0, roughness: 1, metalness: 0 }])

      await page.getByRole('button', { name: '가져온 값으로', exact: true }).click()
      await expect(roughness).toContainText('원래 값 58%')
      await expect(metalness).toContainText('원래 값 25%')
      await expect.poll(overrides).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

async function sceneWithPlans(lib: Library) {
  const asset = await importScene(lib, { file: join(FIXTURES, 'Kenney-character-a.glb'), name: '블록 캐릭터' })
  const model = (await new StageStore<SceneDocument>(asset, SCENE_STAGES.model).readDraft()).document
  const camera = new StageStore<SceneDocument>(asset, SCENE_STAGES.camera)
  const secondStill = { ...model.takes.find((take) => take.kind === 'still')!, id: 'still-again' }
  const walk = { id: 'walk', kind: 'motion' as const, clip: { modelHash: model.model.blob.hash, clipIndex: 2 }, loop: true,
    frames: [0, 150, 300].map((takenAtMs) => ({ takenAtMs, durationMs: 120 })) }
  const slowWalk = { ...walk, id: 'walk-slow', frames: walk.frames.map((frame) => ({ ...frame, durationMs: 180 })) }
  // 03 v1 draws the model at scale 1, which cuts the head (a margin check that names its cut); v2 keeps the fitted import scale.
  await camera.createDraft({ ...model, model: { ...model.model, scale: 1 }, takes: [...model.takes, walk] }, 'human')
  await camera.commitVersion('human')
  await camera.replaceDraft({ ...model, takes: [...model.takes, secondStill, walk, slowWalk] }, 'human', { inputs: [], startedFrom: null }, await camera.readDraft())
  await camera.commitVersion('human')
  return asset
}

test('3D 04/05 render from the stage screen, play by direction and cut, open a check\'s cut, then feed a pixel 01', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-scene-sets-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '3D 시험')
    await sceneWithPlans(lib)

    const userData = join(temp, 'electron')
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3', agyDraw: false }))
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.setViewportSize({ width: 1280, height: 800 })
      await button('블록 캐릭터').click()
      await button('단계 화면으로').click().catch(() => undefined)
      await page.getByRole('button', { name: /렌더/ }).first().click()

      const render = async (version: string, take: RegExp, takeId?: string): Promise<void> => {
        await page.getByLabel('입력 판').selectOption({ label: version })
        await expect(page.getByLabel('계획')).toContainText(take)
        if (takeId) await page.getByLabel('계획').selectOption(takeId)
        await page.getByLabel('범위').selectOption('all')
        await page.getByLabel('까닭').fill('시험 렌더')
        await button('렌더 실행').click()
        await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
        await button('받아들이기').click()
        await expect(page.locator('.scene-player .pic-tag').last()).toContainText('작업본 · ', { timeout: 10_000 })
      }
      await expect(page.locator('.scene-player-why')).toHaveText('아직 렌더한 세트가 없습니다. 오른쪽에서 렌더를 실행해 주세요.')
      await expect(page.locator('.scene-render-cut-why')).toHaveText('전체 렌더는 모든 방향과 컷을 그립니다.')
      await expect(button('렌더 실행')).toBeEnabled()
      await render('조명과 카메라 1판', /still · 정지/)

      // One still set: four directions, one cut each; the bar keeps its buttons where they are.
      const tag = page.locator('.scene-player .pic-tag').first()
      await expect(tag).toContainText('동 e · 컷 1/1')
      await expect(button('다음 컷')).toBeDisabled()
      await expect(page.locator('.scene-player-why')).toHaveText('정지 세트는 컷이 하나입니다.')
      const barY = (await page.locator('.scene-player-bar').boundingBox())!.y
      const picBox = await page.locator('.scene-player .pic').boundingBox()
      for (const name of ['남', '북', '서']) {
        await button(name).click()
        await expect(tag).toContainText(`${name} `)
        expect((await page.locator('.scene-player-bar').boundingBox())!.y).toBe(barY)
        expect(await page.locator('.scene-player .pic').boundingBox()).toEqual(picBox)
      }
      await button('1배 보기 끔').click()
      await expect(tag).toContainText('· 1배')
      expect(await page.locator('.scene-player .pic').boundingBox()).toEqual(picBox)
      await button('1배 보기 켬').click()

      // The head leaves the margin: pressing that check opens its direction and cut with the mark.
      await button('서').click()
      // U2 (27): a character's checks card is folded to a line; 펼치기 shows the rows.
      await page.locator('.checks-folded').getByRole('button', { name: '펼치기' }).first().click()
      await page.locator('.check-row').first().click()
      const text = (await page.locator('.zoom-text').textContent()) ?? ''
      expect(text).toContain('투명 여백')
      const direction = /^(e|s|n|w) 1번째 컷/.exec(text)?.[1]
      expect(direction).toBeTruthy()
      await expect(tag).toContainText(` ${direction} · 컷 1/1`)
      await expect(page.locator('.scene-player .pic-mark').first()).toBeVisible()
      if (shots) await page.screenshot({ path: join(shots, 'scene-04-check-1280.png') })

      // 03 v2 fits: render again from it and confirm 04.
      await render('조명과 카메라 2판', /still · 정지/)
      await expect(page.locator('.check-row .num-block')).toHaveCount(0)

      // 고른 컷만 다시: refused up front for another 03 version, then one cut redrawn from the same one.
      await page.getByLabel('범위').selectOption('cuts')
      await page.getByLabel('입력 판').selectOption({ label: '조명과 카메라 1판' })
      await expect(page.locator('.card .why-slot').filter({ hasText: '같은 판에서만' })).toBeVisible()
      await page.getByLabel('입력 판').selectOption({ label: '조명과 카메라 2판' })
      await expect(page.locator('.scene-render-cut-why')).toHaveText('이 방향에는 컷이 하나입니다.')
      await page.locator('.scene-render-cut select').first().selectOption('s')
      await page.getByLabel('까닭').fill('남쪽 컷만 다시')
      await button('고른 컷 다시 렌더').click()
      await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
      await button('받아들이기').click()
      await expect(page.locator('.check-row .num-block')).toHaveCount(0)
      // U2 (30): the confirm button moves up into 「할 일」 when confirming is the next step.
      const confirmNow = page.getByRole('region', { name: '할 일' }).locator('.todo-next .btn-primary')
      await expect(confirmNow).toBeEnabled()
      await confirmNow.click()
      await expect(page.getByText('1판 확정 · 작업본이 확정 판과 같습니다')).toBeVisible()

      const sendWhy = '3D 렌더는 픽셀이나 2D 에셋을 만들 때 시작할 그림으로 고른 뒤 그 에셋에서 게임에 보냅니다.'
      await expect(page.getByText(sendWhy, { exact: true })).toBeVisible()
      await expect(button('게임에 보내기')).toHaveCount(0)
      const history = page.locator('.stage-history')
      await expect(history.locator('ul')).toBeHidden()
      await history.locator('summary').click()
      await expect(history.getByRole('listitem').first()).toBeVisible()

      // 05 plays the motion plan's cuts.
      await page.getByRole('button', { name: /동작/ }).first().click()
      await render('조명과 카메라 2판', /walk · 동작/)
      await expect(tag).toContainText('컷 1/3 · 120ms')
      await expect(page.getByText('동작 단계의 동작은 라이브러리에 보관하며 게임에 보내지 않습니다.', { exact: false })).toBeVisible()
      await expect(button('게임에 보내기')).toHaveCount(0)
      await button('다음 컷').click()
      await expect(tag).toContainText('컷 2/3')
      await button('재생 끔').click()
      await expect(button('재생 켬')).toBeVisible()
      await expect(tag).toContainText('컷 1/3', { timeout: 2_000 })
      await button('재생 켬').click()
      if (shots) await page.screenshot({ path: join(shots, 'scene-05-play-1280.png') })

      // Compare two motion sets at 1280px. Both players keep their full controls within their own width.
      await confirmNow.click()
      await expect(page.getByText('1판 확정 · 작업본이 확정 판과 같습니다')).toBeVisible()
      await render('조명과 카메라 2판', /walk-slow · 동작/, 'walk-slow')
      await page.locator('button.ver-card').filter({ has: page.getByText('1판', { exact: true }) }).click()
      const bars = page.locator('.scene-compare .scene-player-bar')
      await expect(bars).toHaveCount(2)
      await expect(button('밀어 보기')).toBeHidden()
      await expect(bars.locator('.scene-player-dir')).toHaveCount(8)
      for (const bar of await bars.all()) {
        const bounds = (await bar.boundingBox())!
        for (const control of await bar.getByRole('button').all()) {
          const box = (await control.boundingBox())!
          expect(box.x).toBeGreaterThanOrEqual(bounds.x)
          expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width)
        }
      }
      await bars.last().getByRole('button', { name: '다음 컷' }).click()
      await expect(page.locator('.scene-compare .pic-tag').last()).toContainText('컷 2/3 · 180ms')

      // A pixel character takes the confirmed 04 set as its design input; 01 starts from the base PNG.
      await page.getByRole('button', { name: '라이브러리' }).first().click()
      await openNewAsset(page)
      // U7: the starting picture is under 「더 정하기」.
      await page.locator('.new-more > summary').click()
      await page.locator('#new-design-source').selectOption({ label: '블록 캐릭터 · 1판' })
      await expect(page.getByText('시안으로 넣을 컷 · 오른쪽')).toBeVisible()
      await page.getByLabel('요청 글', { exact: true }).fill('3D 렌더를 옮긴 블록 캐릭터')
      await page.getByLabel(/^이름/).fill('픽셀 블록')
      await page.getByRole('button', { name: '에셋 만들기' }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('디자인')
      await expect(page.locator('.cand')).toHaveCount(1, { timeout: 15_000 })
      await expect(page.locator('.cand').first()).toContainText('그림 세트 「블록 캐릭터」 1판 · e · 1번째 컷')
      if (shots) await page.screenshot({ path: join(shots, 'scene-01-pick-1280.png') })
      await page.locator('.cand').first().click()
      await page.getByRole('button', { name: '시안 1로 확정' }).click()
      await page.locator('.strip-box', { hasText: '픽셀' }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('픽셀')
      await button('실행').click()
      await expect(button('받아들이기')).toBeEnabled({ timeout: 180_000 })
      await button('받아들이기').click()

      // 02 at 1×: the 3D render (01 v1) beside the pixel result, as the game would show them.
      await expect(page.locator('.strip-box', { hasText: '픽셀' })).toContainText('작업본')
      await page.locator('.compare-more > summary').click()
      await button('1배 나란히').click()
      await expect(page.locator('.pic-split .pic-tag').first()).toHaveText('디자인 1판 · 1배')
      await expect(page.locator('.pic-split .pic-tag').nth(1)).toHaveText('작업본 · 1배')
      const sizes = await page.locator('.pic-split img').evaluateAll((imgs) => imgs.map((img) => {
        const el = img as unknown as { width: number; height: number; naturalWidth: number; naturalHeight: number }
        return [el.width === el.naturalWidth, el.height === el.naturalHeight]
      }))
      expect(sizes).toEqual([[true, true], [true, true]])
      if (shots) await page.screenshot({ path: join(shots, 'scene-02-one-to-one-1280.png') })

      // Start another pixel character from the previous 04 version's selected direction.
      await button('라이브러리').click()
      await button('블록 캐릭터').click()
      await page.getByRole('button', { name: /렌더/ }).first().click()
      await render('조명과 카메라 2판', /still-again · 정지/, 'still-again')
      await confirmNow.click()
      await expect(page.getByText('2판 확정 · 작업본이 확정 판과 같습니다')).toBeVisible()
      await page.locator('button.ver-card').filter({ has: page.getByText('1판', { exact: true }) }).click()
      const comparedPlayers = page.locator('.scene-compare .scene-player')
      await expect(comparedPlayers).toHaveCount(2)
      const previousPlayer = comparedPlayers.first()
      await previousPlayer.getByRole('button', { name: '서', exact: true }).click()
      await expect(previousPlayer.locator('.pic-tag')).toContainText('서 w · 컷 1/1')
      const previousPng = (await previousPlayer.locator('.pic img').getAttribute('src'))!
      const makeButton = '이 그림으로 픽셀 캐릭터 만들기'
      await expect(comparedPlayers.last().getByRole('button', { name: makeButton })).toBeEnabled()
      await previousPlayer.getByRole('button', { name: makeButton }).click()
      await expect(page.locator('.new-more')).toHaveJSProperty('open', false)
      await expect(page.getByAltText('고른 렌더 그림')).toHaveAttribute('src', previousPng)
      await expect(page.locator('.new-design-preview')).toContainText('블록 캐릭터 · 1판 · 서 · 컷 1')
      await expect(page.getByLabel('요청 글', { exact: true })).toHaveValue('')
      await expect(button('에셋 만들기')).toBeEnabled()
      await button('에셋 만들기').click()
      await expect(page.locator('.stage-title h1')).toHaveText('디자인')
      await expect(page.locator('.cand').first()).toContainText('그림 세트 「블록 캐릭터」 1판 · w · 1번째 컷', { timeout: 15_000 })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W74 X02 · 실제 3D 렌더의 방향·재생 컷과 검사에서 연 그림 일치', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('3D 렌더 컷 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await sceneWithPlans(fixture.library)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 800 })
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const player = page.locator('.scene-player').first()
    const tag = player.locator('.pic-tag').first()
    const image = player.locator('.pic img').first()
    const bar = player.locator('.scene-player-bar')
    const position = () => bar.evaluate((element) => {
      const { x, y } = element.getBoundingClientRect()
      return { x, y }
    })
    const render = async (version: number, take?: string) => {
      await page.getByLabel('입력 판').selectOption({ label: `조명과 카메라 ${version}판` })
      if (take) await page.getByLabel('계획').selectOption(take)
      await page.getByLabel('범위').selectOption('all')
      await page.getByLabel('까닭').fill('렌더 컷 시험')
      await button('렌더 실행').click()
      await expect(button('받아들이기')).toBeEnabled({ timeout: 60_000 })
      await button('받아들이기').click()
      await expect(tag).toContainText('작업본 ·')
    }
    const showCut = async (stage: typeof SCENE_STAGES.render | typeof SCENE_STAGES.motion, direction: string, frame: number) => {
      const { document } = await new StageStore<SceneDocument>(asset, stage).readDraft()
      const picture = document.render?.pictureSet.directions.find((row) => row.id === direction)?.frames[frame - 1]
      if (!picture) throw new Error(`${direction} ${frame}번째 렌더가 없습니다`)
      const png = await asset.blobs.get(picture.blob)
      await expect(image).toHaveAttribute('src', `data:image/png;base64,${png.toString('base64')}`)
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(document.render?.pictureSet.canvas.width)
    }

    await test.step('정지 렌더에서 검사 지적이 가리키는 방향과 컷 열기', async () => {
      await button('블록 캐릭터').click()
      await toStageScreen(page, '렌더')
      await render(1)
      await page.locator('.checks-folded').getByRole('button', { name: '펼치기' }).first().click()
      await button('서').click()
      await page.locator('.check-row').first().click()
      const check = page.locator('.zoom-text')
      await expect(check).toContainText('투명 여백')
      const cut = /^(e|s|n|w) (\d+)번째 컷/.exec(await check.textContent() ?? '')
      if (!cut) throw new Error('검사 지적이 가리키는 렌더 컷이 없습니다')
      await expect(tag).toContainText(` ${cut[1]} · 컷 ${cut[2]}/1`)
      await expect(player.locator('.pic-mark').first()).toBeVisible()
      await showCut(SCENE_STAGES.render, cut[1], Number(cut[2]))
    })
    await test.step('동작 렌더의 방향·컷을 바꾸고 재생해도 조작 위치 유지', async () => {
      await toStageScreen(page, '동작')
      await render(2, 'walk')
      await expect(tag).toContainText('동 e · 컷 1/3 · 120ms')
      const origin = await position()
      for (const [name, direction] of [['남', 's'], ['북', 'n'], ['서', 'w']]) {
        await button(name).click()
        await expect(tag).toContainText(`${name} ${direction} · 컷 1/3`)
        await showCut(SCENE_STAGES.motion, direction, 1)
        expect(await position()).toEqual(origin)
      }
      await button('다음 컷').click()
      await expect(tag).toContainText('서 w · 컷 2/3 · 120ms · 클립 150ms')
      await showCut(SCENE_STAGES.motion, 'w', 2)
      await button('재생 끔').click()
      await expect(tag).toContainText('서 w · 컷 1/3', { timeout: 3_000 })
      await button('재생 켬').click()
      await expect(button('재생 끔')).toBeVisible()
      expect(await position()).toEqual(origin)
    })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
