import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { weaponBoneOf } from '../../src/core/methods/pixel/weaponBone'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS, stageContext, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { pixelDocument } from '../../src/core/stages/pictures'
import { preparePose } from '../../src/core/stages/poseTaskWork'
import { BROKEN_PARTS_CHECK, modelFit, PART_REACH_CHECK, rigCheck, rigLayer } from '../../src/core/stages/rigStages'
import { saveStageArtifacts, stageArtifactsOf, versionRef } from '../../src/core/stages/state'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { libraryPaths } from '../../src/core/library'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { colorsOf } from '../fixtures/rigCharacter'
import { button, lnFixture } from './w74LnFixture'
import { currentStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

const { dali } = requirePrereqs('python', 'dali')

const pythonPath = process.env.AIXEL_TEST_PYTHON

async function bodyFixture(root: string, camera: 'top-down' | 'quarter', base: 'e' | 'se', name: string, { direct = false, holdsWeapon = false } = {}) {
  await writeJsonAtomic(join(libraryPaths.profiles(root), 'body.json'), {
    schemaVersion: 1, gameId: 'body', name: '몸 단계 시험', version: 1, view: 'top', camera,
    referenceHeight: 48, tileSize: null, palette: null, style: null, characters: [], items: []
  })
  const { asset } = await createCharacter(root, { name, request: holdsWeapon ? '나무 검을 오른손에 든 병정' : name, gameId: 'body', partRig: direct ? 'custom' : 'biped', mannequin: !direct, ...(direct ? {} : { directionSet: camera }) })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit = initialFit('humanoid', { azimuth: base === 'e' ? 270 : 315, elevation: camera === 'quarter' ? 30 : 50 }, box)
  const image = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const doc = pixelDocument(64, 64, colorsOf(image), await asset.blobs.put(encodePng(image), 'png'))
  if (camera === 'quarter') doc.directions = { set: camera, base, drawn: {}, flip: {} }
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(doc, 'human')
  await touch.createDraft(doc, 'human')
  await touch.commitVersion('human')
  if (camera === 'top-down' && !direct) {
    const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    await directions.createDraft({ ...doc, directions: { set: camera, base, drawn: {}, flip: {} } }, 'human')
    await directions.commitVersion('human')
  }
  return { asset, target: { root, assetId: basename(asset.dir), taskId: 'pose' as const } }
}

const step = (page: Page, id: string) => page.locator(`.ws-map button[data-tab="${id}"]`)
const word = (page: Page, id: string) => step(page, id).locator('.ws-tab-word')
const next = (page: Page) => page.locator('.ws-next')

test('B11 · 쿼터뷰 se 모형부터 부위 검토 지적을 넘기고 몸 판을 확정한다', async () => {
  test.skip(!pythonPath, '부위 계산 스크립트에 Pillow와 NumPy가 필요합니다')
  test.setTimeout(120_000)
  const f = await lnFixture('B11 쿼터뷰')
  try {
    const name = '쿼터 병정'
    const { asset, target } = await bodyFixture(f.library.root, 'quarter', 'se', name)
    // The stand-in reviewer reports one visible finding for the first group, twice.
    const cli = join(f.dir, 'record-cli.mjs')
    await writeFile(cli, (await readFile(cli, 'utf8')).replace('const plan = JSON.parse(process.env.FAKE_PLAN)', [
      "const fs = await import('node:fs/promises')",
      "const images = codex ? args.flatMap((arg, i) => arg === '-i' ? [args[i + 1]] : []) : args.filter(arg => arg.startsWith('Read(//')).map(arg => arg.slice('Read(/'.length, -1))",
      "const image = images.find(arg => /review-\\d+\\//.test(arg))",
      "if (image) {",
      "  const groups = JSON.parse(await fs.readFile((args.includes('-C') ? args[args.indexOf('-C') + 1] : process.cwd()) + '/look-groups.json', 'utf8'))",
      "  const problems = image.includes('/review-1/') ? [{part: groups[0][0], kind: '관절 겹침', pose: 'rest', severity: 'visible', note: '시험 지적'}] : []",
      "  const out = event => console.log(JSON.stringify(event))",
      "  const answer = JSON.stringify({problems})",
      "  if (codex) {",
      "    out({type: 'item.completed', item: {type: 'agent_message', text: answer}})",
      "    out({type: 'turn.completed'})",
      "  } else {",
      "    for (const file_path of images) {",
      "      out({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Read', id: file_path, input: {file_path}}]}})",
      "      out({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: file_path, content: [{type: 'image'}]}]}})",
      "    }",
      "    out({type: 'result', subtype: 'success', result: answer})",
      "  }",
      "  process.exit(0)",
      "}",
      "const plan = JSON.parse(process.env.FAKE_PLAN)"
    ].join('\n')))
    await f.run(async (page) => {
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await button(page, name).click()
      await step(page, 'blocks').click()
      await expect(currentStage(page)).toHaveText('모형')
      await expect(step(page, 'joints')).toHaveAttribute('data-locked', 'true')
      await expect(step(page, 'pose')).toHaveAttribute('data-locked', 'true')
      await page.locator('.ws-crumb-menu').filter({ hasText: '모형' }).click()
      await page.getByRole('menuitem', { name: '처음 모형 그대로 쓰기' }).click()
      await expect(currentStage(page)).toHaveText('관절', { timeout: 45_000 })
      await expect(step(page, 'blocks')).toContainText('끝')
      await button(page, '부위로').click({ timeout: 45_000 })
      await expect(currentStage(page)).toHaveText('부위')
      await expect(page.getByRole('region', { name: '고른 부위' })).toBeVisible()
      await button(page, '부위 검토 · AI ▾').click()
      await button(page, /부위 검토 요청/).click()
      await expect(page.getByText(/시험 지적/).first()).toBeVisible({ timeout: 45_000 })
      await page.getByText(/시험 지적/).first().click()
      await page.getByLabel('지적을 넘어가는 까닭').fill('손으로 관절 겹침을 확인함')
      await button(page, '까닭 적고 넘기기').click()
      const stage = new StageStore<PixelDocument>(asset, PARTS)
      await expect.poll(() => readFile(join(stage.dir, 'look-accepted.json'), 'utf8').then(JSON.parse, () => [])).toEqual([
        { part: expect.any(String), kind: '관절 겹침', reason: '손으로 관절 겹침을 확인함' }
      ])
      await page.getByRole('dialog', { name: '부위 검토' }).getByRole('button', { name: '닫기' }).click()
      const confirm = next(page)
      await expect(confirm).toHaveText('몸 확인하고 확정')
      await confirm.click()
      const reason = page.getByLabel('확정 까닭')
      const confirmed = step(page, 'pose').filter({ hasText: '끝 · 1판' })
      await expect(reason.or(confirmed)).toBeVisible()
      if (await reason.isVisible()) {
        await reason.fill('서 있는 몸과 부위 경계를 확인함')
        await confirm.click()
      }
      await expect(confirmed).toBeVisible({ timeout: 45_000 })
      for (const id of [MANNEQUIN_STAGE, JOINTS, PARTS]) {
        await expect.poll(async () => (await new StageStore<PixelDocument>(asset, id).latestVersion())?.version, { message: id }).toBe(1)
      }
      for (const id of ['blocks', 'joints']) await expect(word(page, id)).toHaveText('끝')
      await expect(word(page, 'pose')).toHaveText('끝 · 1판')
      expect((await readCharacterTasks(target)).graph.directionSet).toBe('quarter')
      const versions = await Promise.all([MANNEQUIN_STAGE, JOINTS, PARTS].map(id =>
        new StageStore<PixelDocument>(asset, id).readVersion(1)))
      expect(modelFit(versions[0].document).view).toEqual({ azimuth: 315, elevation: 30 })
      const joints = rigLayer(versions[1].document)?.skeleton?.bones
      expect(joints?.find(({ id }) => id === 'arm_r_up')).toMatchObject({ side: 'near', pivot: { x: 27, y: 30 } })
      expect(joints?.find(({ id }) => id === 'arm_l_up')).toMatchObject({ side: 'far', pivot: { x: 37, y: 25 } })
      const parts = rigLayer(versions[2].document)?.parts
      expect(parts?.find(({ id }) => id === 'arm_r_up')).toMatchObject({ anchor: { x: 27, y: 30 }, joint: 'arm_r_up' })
      expect(parts?.find(({ id }) => id === 'arm_l_up')).toMatchObject({ anchor: { x: 37, y: 25 }, joint: 'arm_l_up' })
    })
  } finally {
    await f.dispose()
  }
})

test('B11 · 탑뷰 07의 e를 모형과 울타리에 쓰고 부위를 다시 자른다', async () => {
  test.skip(!pythonPath, '부위 계산 스크립트에 Pillow와 NumPy가 필요합니다')
  const f = await lnFixture('B11 탑뷰')
  try {
    const name = '탑뷰 병정'
    const { asset, target } = await bodyFixture(f.library.root, 'top-down', 'e', name)
    await preparePose(target, { kind: 'calculate', useInitialModel: true }, { pythonPath })
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    const model = await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readDraft()
    expect(modelFit(model.document).view.azimuth).toBe(270)
    await f.run(async (page) => {
      await button(page, name).click()
      await step(page, 'pose').click()
      await page.locator('summary').filter({ hasText: '울타리' }).click()
      await button(page, '울타리 그리기').click()
      const panel = page.locator('.ed-guide-panel')
      await panel.getByRole('button', { name: '사각형', exact: true }).click()
      const box = (await page.locator('.ed-hit').boundingBox())!
      const half = box.width / 128
      await page.mouse.move(box.x + half, box.y + half)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width - half, box.y + box.height - half, { steps: 5 })
      await page.mouse.up()
      await expect.poll(async () => rigLayer((await parts.readDraft()).document)?.guides?.direction).toBe('e')
      await expect(next(page)).toHaveText('울타리로 다시 자르기')
      await next(page).click()
      await expect.poll(async () => (await readCharacterTasks(target)).pose?.guideStatus, { timeout: 45_000 }).toBe('울타리 적용됨')
      const review = page.getByRole('dialog', { name: '울타리 비교와 자르기 기록' })
      await expect(review.getByText(/자르기 전 부위 색/).first()).toBeVisible()
      await expect(review.getByText(/보이는 픽셀 .*→/)).toBeVisible()
      await review.getByRole('button', { name: '그린 울타리' }).click()
      await expect(review.locator('.pose-guide-overlay')).toBeVisible()
      await review.locator('.task-records summary').click()
      await review.getByRole('button', { name: '이 그림 보기' }).last().click()
      await expect(review.getByAltText('기록 그림')).toBeVisible()
      await review.getByRole('button', { name: '닫기' }).click()
      await expect(review).toHaveCount(0)
      const applied = rigLayer((await parts.readDraft()).document)
      expect(applied?.guides).toMatchObject({ direction: 'e', width: 64, height: 64 })
      expect(applied?.parts.find(({ id }) => id === 'head')).toMatchObject({ anchor: { x: 29, y: 21 } })
      expect(applied?.parts.find(({ id }) => id === 'foot_l')).toMatchObject({ anchor: { x: 33, y: 54 } })
      expect(applied?.guides?.groups).toMatchObject([{
        parts: ['arm_l_up', 'arm_l_lo', 'hand_l'],
        shapes: [{ kind: 'rect', center: { x: 31.5, y: 31.5 }, width: 64, height: 64 }]
      }])
      expect(applied?.shapes.find(({ id }) => id === 'head.base')).toMatchObject({
        image: { hash: 'efd9c9af6ec0079dfc8824d81b82f0ef6d2c147df270e12367a490762ae0421a' },
        pivot: { x: 3, y: 15 }
      })
    })
  } finally {
    await f.dispose()
  }
})

test('B11 · 달이 사본의 모형과 관절은 끝, 부위는 끝 · 1판 표시', async () => {
  const source = dali
  test.skip(!source, '달이 시험용 라이브러리 사본이 없어 건너뜀(AIXEL_TEST_SKIP_MISSING)')
  const f = await lnFixture('B11 달이', source)
  try {
    const view = await readCharacterTasks({ root: f.library.root, assetId: '3a9fd426-734e-4bc2-8a48-ec4ed113992f' })
    expect(view.pose?.status).toBe('confirmed')
    await f.run(async (page) => {
      await button(page, '달이').click()
      for (const id of ['blocks', 'joints']) await expect(word(page, id)).toHaveText('끝')
      await expect(word(page, 'pose')).toHaveText('끝 · 1판')
    })
  } finally {
    await f.dispose()
  }
})

test('B11 · 모형 없는 직접 구성의 관절 칸에서 AI 배치를 연다', async () => {
  const f = await lnFixture('B11 직접 구성')
  try {
    const name = '직접 구성 시험 캐릭터'
    const { asset } = await bodyFixture(f.library.root, 'top-down', 'e', name, { direct: true })
    const touch = await new StageStore<PixelDocument>(asset, TOUCH).readVersion(1)
    const layer: RigPartLayer = {
      id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {},
      skeleton: {
        body: 'custom', height: 48, groundY: 60, ik: {}, rest: null,
        bones: [{ id: 'torso', parent: null, pivot: { x: 32, y: 38 }, radius: 2, partId: 'torso' }],
        tips: { torso: { x: 32, y: 15 } }, slots: [{ id: 'torso', bone: 'torso', bones: ['torso'], shown: true }]
      }
    }
    await new StageStore<PixelDocument>(asset, JOINTS).createDraft(
      { ...touch.document, layers: [...touch.document.layers, layer] }, 'human',
      { inputs: [versionRef(asset, touch)], startedFrom: null }
    )
    expect(await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).latestVersion()).toBeNull()
    await f.run(async page => {
      await button(page, name).click()
      await step(page, 'joints').click()
      await expect(currentStage(page)).toHaveText('관절')
      await expect(step(page, 'pose')).toHaveAttribute('data-locked', 'true')
      const ai = button(page, 'AI로 관절 놓기')
      await expect(ai).toBeEnabled()
      await ai.click()
      await expect(page.getByRole('region', { name: 'AI로 관절 놓기' })).toBeVisible()
      await expect(page.locator('.ws-map')).toBeVisible()
      await expect(page.locator('.stage-side')).toHaveCount(0)
      await page.locator('.task-back').click()
      await expect(ai).toBeEnabled()
      expect(await f.calls()).toEqual([])
    })
  } finally {
    await f.dispose()
  }
})

test('B11 · 부위 도구에서 관절 점으로 이동하고 무기 관절을 만들고 지운다', async () => {
  test.skip(!pythonPath, '부위 계산 스크립트에 Pillow와 NumPy가 필요합니다')
  const f = await lnFixture('B11 부위 도구')
  try {
    const name = '무기 병정'
    const { asset, target } = await bodyFixture(f.library.root, 'quarter', 'se', name, { holdsWeapon: true })
    await preparePose(target, { kind: 'calculate', useInitialModel: true }, { pythonPath })
    const stage = new StageStore<PixelDocument>(asset, JOINTS)
    const joints = async () => rigLayer((await stage.readDraft()).document)?.skeleton?.bones ?? []
    const weapon = async () => weaponBoneOf({ bones: await joints() })?.id ?? null
    expect(await weapon()).toBeNull()
    await f.run(async page => {
      await button(page, name).click()
      await step(page, 'pose').click()
      const dialog = page.getByRole('dialog', { name: '부위 도구' })
      const tools = async () => {
        await page.locator('.ws-crumb-menu').filter({ hasText: '부위' }).click()
        await page.getByRole('menuitem', { name: '무기 관절 · 가려진 픽셀 · 몸 틀' }).click()
        await expect(dialog).toBeVisible()
      }
      const hit = (await page.locator('.ed-hit').boundingBox())!
      await page.mouse.click(hit.x + hit.width / 2, hit.y + hit.height * .2)
      await expect(page.getByRole('region', { name: '고른 부위' }).locator('header strong')).toHaveText('머리')
      await tools()
      await expect(dialog.getByText('관절 점 · (32, 24)')).toBeVisible()
      await dialog.getByRole('button', { name: '편집기로 · 점 옮기기' }).click()
      await expect(currentStage(page)).toHaveText('관절')
      await expect(page.getByRole('navigation', { name: '도구', exact: true }).getByRole('button', { name: '관절', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await step(page, 'pose').click()
      await tools()
      await dialog.getByRole('button', { name: '무기 관절 만들기' }).click()
      await expect.poll(weapon).not.toBeNull()
      const remove = dialog.getByRole('button', { name: '무기 관절 지우기' })
      await remove.click()
      await expect.poll(weapon).toBeNull()
    })
  } finally {
    await f.dispose()
  }
})

test('B11 · 넘길 수 있는 검사만 실패하면 까닭을 써야 몸을 확정한다', async () => {
  test.skip(!pythonPath, '부위 계산 스크립트에 Pillow와 NumPy가 필요합니다')
  const f = await lnFixture('B11 확정 까닭')
  try {
    const name = '까닭 병정'
    const { asset, target } = await bodyFixture(f.library.root, 'quarter', 'se', name)
    await preparePose(target, { kind: 'calculate', useInitialModel: true }, { pythonPath })
    const stage = new StageStore<PixelDocument>(asset, PARTS)
    const { document } = await stage.readDraft()
    const artifacts = await stageArtifactsOf(asset, PARTS, document)
    expect(artifacts).not.toBeNull()
    const checks = [BROKEN_PARTS_CHECK, PART_REACH_CHECK]
    await saveStageArtifacts(await stageContext({ ...target, stageId: PARTS }), document, {
      ...artifacts!,
      checks: artifacts!.checks.filter(check => !checks.includes(check.id) && (check.ok || check.level !== 'block')).concat([
        rigCheck(BROKEN_PARTS_CHECK, false, '시험: 빈 부위', 'block'),
        rigCheck(PART_REACH_CHECK, false, '시험: 모형보다 넓은 부위', 'block')
      ])
    })
    expect((await readCharacterTasks(target)).pose?.confirmReason?.checks).toEqual(checks)
    await f.run(async page => {
      await button(page, name).click()
      await step(page, 'pose').click()
      const confirm = next(page)
      await expect(confirm).toHaveText('몸 확인하고 확정')
      const input = page.getByLabel('확정 까닭')
      await expect(input).toBeHidden()
      await confirm.click()
      await expect(input).toBeFocused()
      await page.locator('.ws-checks-btn').click()
      await page.getByRole('dialog', { name: '검사 목록' }).getByRole('button', { name: '막힘 빈 몸통과 팔다리', exact: true }).click()
      await expect(page.locator('.ed-quality')).toContainText('시험: 빈 부위')
      await page.locator('.ed-quality').getByRole('button', { name: '확정 까닭 적기' }).click()
      await expect(input).toBeFocused()
      await expect(input).toBeVisible()
      await expect(confirm).toHaveText('막힌 곳 보기')
      await confirm.click()
      await expect(page.getByText('확정 까닭 먼저', { exact: true })).toBeVisible()
      expect(await stage.latestVersion()).toBeNull()
      const reason = '빈 부위와 모형 밖 픽셀을 직접 확인함'
      await input.fill(reason)
      await confirm.click()
      await expect.poll(async () => (await stage.latestVersion())?.confirmNote).toEqual({ checks, reason })
    })
  } finally {
    await f.dispose()
  }
})
