import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { hashJson } from '../../src/core/hash'
import { createLibrary, openLibrary, type Library } from '../../src/core/library'
import { actLibraryDoc, addLibraryMotion, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { rigDrawOrder } from '../../src/core/methods/pixel/render'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { createModelMotion } from '../../src/core/stages/modelMotion'
import { motionStageId, readMotion, readPoseRejections, recordRigMotionChecks } from '../../src/core/stages/motions'
import { directionPartsStage } from '../../src/shared/rig'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { MOTIONS_IPC } from '../../src/shared/motions'
import type { AixelRunsApi } from '../../src/shared/runs'
import { seedPartsPick } from '../fixtures/partsPick'
import { openTaskMotion, toStageScreen } from './stageScreen'
import { pauseIpc } from './taskFixture'

// The shared fixture builds a rig motion from a library model. Its lineless source fails drawn checks,
// so confirmation stays disabled until the built cuts are cleaned in the editor.
// AIXEL_E2E_SHOTS: save screenshots.
const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

const NAME = '걷기'
const STRIDE = { 'arm_l_up.raise': 25, 'arm_r_up.raise': -25, 'leg_l_up.raise': 20, 'leg_r_up.raise': -20, 'leg_l_lo.bend': 15, 'leg_r_lo.bend': 15 }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

/** A side-view biped whose 04 is its model's own picture, with 모형, 05 and 06 filled from the model and confirmed. */
async function character(lib: Library): Promise<string> {
  const { asset } = await createCharacter(lib.root, { name: '모형 두발', request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true })
  const target = (stageId: string) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  const fit: MannequinFit = { ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, box()), rest: STRIDE }
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const colors = new Set<string>()
  for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => picture.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
  await touch.commitVersion('human')
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  await openStage(target(MANNEQUIN_STAGE))
  const draft = await model.readDraft()
  const found = mannequinLayer(draft.document)!
  await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
  await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
  for (const id of ['05-joints', '06-parts']) {
    const prepared = await prepareStageRun({ target: target(id), worker: { type: 'app', job: 'script', name: '관절' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const dir = await mkdtemp(join(tmpdir(), `aixel-e2e-model-motion-${id}-`))
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${id}`)
    await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
  }
  return asset.meta.assetId
}

const rigIn = (doc: PixelDocument): { layer: RigPartLayer; index: number } => {
  const index = doc.layers.findIndex((l) => l.kind === 'rig-part')
  return { layer: doc.layers[index] as RigPartLayer, index }
}

test('W73b 짧은 모양과 할 일은 두 동작 방식에서 같은 자리에 열린다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w73b-shapes-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '짧은 모양 시험')
    const assetId = await character(lib)
    const { id: motionId } = await addLibraryMotion(lib, 'reach', {
      kind: 'motion', name: '팔 뻗기', template: 'humanoid', templateVersion: 1,
      cuts: [{ id: 'c1', label: '팔 뻗기', ms: 100 }], loop: false, travel: 0, hit: null,
      keys: { c1: { ease: 'step', pose: { ...STRIDE, 'arm_r_up.spread': 60, 'arm_l_up.spread': 60 } } }
    }, true)
    for (const [name, picture] of [['옛 동작', 'parts'], ['새 동작', 'drawn']] as const) {
      await createModelMotion({ root: lib.root, assetId }, { name, motionId, picture }, { resourceRoot: process.cwd(), pythonPath })
    }
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name: '모형 두발', exact: true }).click()
      await openTaskMotion(page)
      const tabs = page.getByRole('navigation', { name: '동작 목록' })
      const short = page.getByRole('region', { name: '꺾여서 다시 그릴 부위' })
      const more = short.getByRole('button', { name: '더 보기' })
      const attach = short.getByRole('button', { name: '모양 붙여 다시 만들기' })
      const draw = short.getByRole('button', { name: 'AI가 먼저 그리기' })
      const preview = page.locator('.motion-pictures').first()
      const todos = page.getByRole('region', { name: '할 일' })
      const group = todos.getByRole('listitem').filter({ has: page.locator('.todo-group-title', { hasText: /^꺾여서 다시 그릴 부위(?: ·|$)/ }) })
      const todo = group.getByRole('button', { name: /컷을 지은 뒤 새 모양 붙이기/ })
      for (const [name, width] of [['옛 동작', 1440], ['새 동작', 900]] as const) {
        await page.setViewportSize({ width, height: 850 })
        await tabs.getByRole('button', { name: new RegExp(`^${name}(?: |$)`) }).click()
        await expect(more).toBeVisible()
        await expect(page.getByText('리그 자세 값 보기', { exact: true })).toHaveCount(0)
        await expect(attach).toBeHidden()
        await expect(draw).toBeHidden()
        await more.scrollIntoViewIfNeeded()
        const boxes = () => Promise.all([preview.boundingBox(), more.boundingBox()])
        const before = await boxes()
        await more.click()
        await expect(attach).toBeVisible()
        await expect(draw).toBeVisible()
        expect(await boxes()).toEqual(before)
        await page.keyboard.press('Escape')
        await expect(attach).toBeHidden()
        expect(await boxes()).toEqual(before)
        await expect(todos.getByText(/^확정해도 되지만 보면 좋은 것/).first()).toBeVisible()
        await expect(todos.getByText(/^확정 전에 꼭 고칠 것/)).toHaveCount(0)
        await group.locator('summary').click()
        for (const _ of [1, 2]) {
          await todo.click()
          await expect(short.locator('li[data-todo]:focus')).toBeVisible()
          await expect(attach).toBeVisible()
          await page.keyboard.press('Escape')
          await expect(attach).toBeHidden()
        }
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

type ModelCase = '왕복' | '건너뛰기' | '검토 다시 하기' | '자세 검토' | '자세' | '길이' | '추가' | '삭제' | '순서' | '타격' | '수동 유지' | '수동 교체' | '방향 검사'

async function modelMotionCase(check: ModelCase) {
  test.setTimeout(1_200_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-model-motion-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `model-motion-${check}-${name}.png`) })
  }
  try {
    // Stand-in CLIs: Codex rejects the pose review, Claude answers the picture review with no issues.
    const bin = join(temp, 'bin')
    await mkdir(bin)
    const fake = resolve('tests/fixtures/fake-cli.mjs')
    const pose = JSON.stringify({ message: JSON.stringify({ ok: false, note: '3번 컷의 다리가 겹쳐 걷기로 읽기 어렵습니다.' }) })
    const look = JSON.stringify({ message: JSON.stringify({ requested: true, natural: true, summary: '요청대로 보입니다.', issues: [] }) })
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN='${pose}' exec node "${fake}" "$@"\n`)
    const login = join(temp, 'claude-login')
    const loggedOut = JSON.stringify({ loginRequired: true })
    const reviewCalls = join(temp, 'review-calls')
    await writeFile(join(bin, 'claude'), `#!/bin/sh
if [ "$1" != "-p" ]; then exec node "${fake}" "$@"; fi
printf '%s\\n' "$PWD" >> "${reviewCalls}"
if [ ! -f "${login}" ]; then FAKE_PLAN='${loggedOut}' exec node "${fake}" "$@"; fi
FAKE_PLAN='${look}' exec node "${fake}" "$@"
`)
    await chmod(join(bin, 'codex'), 0o755)
    await chmod(join(bin, 'claude'), 0o755)

    const created = await createLibrary(join(temp, 'lib'), '모형 동작 시험')
    const assetId = await character(created)
    const lib = await openLibrary(created.root)
    const motionId = await startMotion(lib, 'humanoid-walk')
    await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: (await openLibraryDoc(lib, 'motion', motionId)).hash })
    await seedPartsPick({ root: lib.root, assetId }, { name: NAME, motion: { kind: 'library', id: motionId, version: 1 } },
      { resourceRoot: process.cwd(), pythonPath })
    /** The next 판 of the library motion: `change` on the draft, then confirm. */
    const nextVersion = async (change: (doc: MotionDoc) => void): Promise<void> => {
      const view = await openLibraryDoc(lib, 'motion', motionId)
      const doc = structuredClone(view.document) as MotionDoc
      change(doc)
      const edited = await actLibraryDoc(lib, 'motion', motionId, { type: 'edit', hash: view.hash, reason: '시험', document: doc })
      await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: edited.hash })
    }
    const stage = async (): Promise<StageStore<PixelDocument>> => {
      const asset = await openAsset(lib, assetId)
      return new StageStore<PixelDocument>(asset, motionStageId(asset.meta.motions[NAME]))
    }
    const settings = async () => JSON.parse(await readFile(join((await stage()).dir, 'motion.json'), 'utf8')) as { model: { version: number; cutIds: string[] }; plan: { rig: { hit: unknown } } }
    type Snap = { ids: string[]; ms: number[]; frames: RigPartLayer['frames']; poses: NonNullable<RigPartLayer['poses']>; shapes: RigPartLayer['shapes']; hash: string }
    const snap = async (): Promise<Snap> => {
      const doc = (await (await stage()).readDraft()).document
      const { layer } = rigIn(doc)
      return { ids: doc.frames.map((f) => f.id), ms: doc.frames.map((f) => f.durationMs), frames: layer.frames, poses: layer.poses ?? {}, shapes: layer.shapes, hash: documentHash(doc) }
    }
    /** Cut ids whose placements or pose differ between two snaps (cuts in both). */
    const rebuilt = (a: Snap, b: Snap): string[] => b.ids.filter((id) => a.ids.includes(id) &&
      (hashJson(a.frames[id]) !== hashJson(b.frames[id]) || hashJson(a.poses[id] ?? null) !== hashJson(b.poses[id] ?? null)))
    /** One person's edit of the rig layer of the motion draft (as the editor would save it). */
    const editRig = async (reason: string, change: (layer: RigPartLayer) => RigPartLayer): Promise<void> => {
      const store = await stage()
      const doc = (await store.readDraft()).document
      const { layer, index } = rigIn(doc)
      await store.saveEdit({ author: 'human', reason, baseHash: documentHash(doc), changes: [{ type: 'value', path: ['layers', index], before: layer as never, after: change(structuredClone(layer)) as never }] })
    }

    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const env = { ...process.env }
    delete env.CLAUDE_CONFIG_DIR
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' })
      const tab = () => page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: new RegExp(`^${NAME}`) })
      const reopen = async (): Promise<void> => {
        await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 만들기', exact: true }).click()
        await expect(page.getByLabel('만들 동작 이름', { exact: true })).toHaveValue('걷기 2')
        await tab().click()
      }
      const todos = page.getByRole('region', { name: '할 일' })
      // U2 (12): a row is a group in 「할 일」; its last button opens it. Every piece of words must be in the group.
      const todo = (...words: (string | RegExp)[]) => words.reduce((item, text) => item.filter({ hasText: text }), todos.getByRole('listitem')).getByRole('button').last()
      const banner = page.getByRole('group', { name: '내 동작의 새 판' })
      /** 「새 판 받기」 for the 판 just confirmed; the status says what changed. */
      const take = async (words: RegExp, removedCuts = 0): Promise<void> => {
        const cuts = removedCuts ? await pauseIpc(app, MOTIONS_IPC.removedModelCuts, { error: '빠지는 컷 읽기 실패 시험' }) : null
        await reopen()
        await expect(banner).toBeVisible()
        const accept = banner.getByRole('button', { name: '새 판 받기', exact: true })
        if (cuts) {
          await cuts.wait()
          await cuts.resume()
          await expect(accept).toBeDisabled()
          await banner.getByRole('button', { name: '다시 읽기', exact: true }).click()
          await expect(accept).toBeEnabled()
          await expect(accept).toHaveAccessibleDescription(`새 판에서 컷 ${removedCuts}개 빠짐 · 작업본에서 해당 컷과 그림 삭제`)
        }
        await accept.click()
        await expect(page.locator('.motion-status')).toContainText(words, { timeout: 180_000 })
        await expect(banner).toBeHidden()
      }

      // 고르기: 「동작 고르기」 the confirmed 걷기 v1 (내 동작) and 「이 캐릭터에 만들기」 (M11d-2).
      await button('모형 두발').click()
      await toStageScreen(page)
      // p2b 3: the stage the library row opens; 「단계 화면으로」 from the motion screen comes back here, not to 손질.
      await expect(page.locator('.stage-title h1')).toBeVisible()
      await expect(page.locator('.stage-title h1')).not.toHaveText('손질')
      const opened = (await page.locator('.stage-title h1').textContent()) ?? ''
      await button('동작').first().click()
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /^걷기/ }).click()
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill(NAME)
      await picker.getByRole('button', { name: '이 캐릭터에 만들기' }).click()
      // 짓기: the pose review (stand-in Codex) says no and nothing is built; the press stops there and says why.
      await expect(picker.locator('.pick-stop')).toContainText('3번 컷의 다리가 겹쳐 걷기로 읽기 어렵습니다.', { timeout: 180_000 })
      await tab().click()
      await expect(page.getByRole('heading', { name: '컷 계획' })).toBeVisible({ timeout: 120_000 })
      await expect(page.getByRole('list', { name: '계획 검사에서 막힌 곳' })).toHaveCount(0)
      const rejected = page.getByRole('group', { name: '자세 검토 거절' })
      await expect(page.getByRole('region', { name: '동작 상태' })).toContainText('3번 컷의 다리가 겹쳐 걷기로 읽기 어렵습니다.', { timeout: 120_000 })
      const sentSheet = page.getByRole('img', { name: '검토에 보낸 자세 그림' })
      await expect(sentSheet).toBeVisible()
      await expect.poll(() => sentSheet.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
      const motionStage = await stage()
      const [review] = await readPoseRejections(motionStage)
      const attached = await readFile(join(motionStage.asset.dir, 'runs', review.runId, 'work', 'rig', 'out', 'sheet.png'))
      expect(await sentSheet.getAttribute('src')).toBe(`data:image/png;base64,${attached.toString('base64')}`)
      await shot(page, '01-plan')
      expect(await motionStage.hasDraft()).toBe(false)
      // The model supplies a read-only cut plan. Its form can request another review.
      const plan = page.locator('form[data-todo="plan"]')
      await expect(plan.getByRole('spinbutton')).toHaveCount(0)
      await expect(rejected.getByRole('button', { name: '그래도 만들기' })).toBeEnabled()
      await expect(plan.getByRole('button', { name: '고친 계획 검토 요청', exact: true })).toBeEnabled()
      await expect(page.locator('.motion-page .btn-primary')).toHaveCount(1)
      // p2b 4: the to-do's button stays plain while the plan's button is the orange one.
      await expect(page.locator('.btn.todo-go')).toHaveCount(0)
      const rejectionTodo = todo('확인 필요 · 걷기 · 컷 3', review.note)
      if (check === '자세 검토') {
        expect(await readMotion(await stage())).toMatchObject({ source: expect.objectContaining({ version: 1 }) })
        await expect(rejectionTodo).toBeVisible()
        return
      }
      if (check === '왕복') {
        await page.locator('.motion-back').click()
        await toStageScreen(page)
        await expect(page.locator('.stage-title h1')).toHaveText(opened)
        await button('동작').first().click()
        await tab().click()
        await expect(rejected).toBeVisible({ timeout: 60_000 })
        await rejectionTodo.click()
        await expect(page.locator('.motion-status')).toBeFocused()
        await shot(page, '02-pose-rejected')
        return
      }
      // The person builds anyway: the cuts are built from the plan and the choice is kept with the motion.
      const cleanup = page.getByRole('checkbox', { name: '새 컷 자동 정리 안 함' })
      const previewBefore = await page.locator('.motion-pictures').first().boundingBox()
      await cleanup.check()
      await expect(cleanup).toBeChecked()
      expect(await page.locator('.motion-pictures').first().boundingBox()).toEqual(previewBefore)
      await cleanup.uncheck()
      const buildAnyway = rejected.getByRole('button', { name: '그래도 만들기' })
      if (check === '건너뛰기') {
        const reply = await pauseIpc(app, MOTIONS_IPC.buildPastReview)
        try {
          await buildAnyway.click()
          await reply.wait(60_000)
          await expect(page.locator('.motion-status').getByRole('timer')).toBeVisible()
        } finally {
          await reply.resume()
        }
      } else {
        await buildAnyway.click()
      }
      await expect(page.getByRole('list', { name: '자세 검토를 넘긴 기록' })).toBeVisible({ timeout: 300_000 })
      await expect(page.locator('.motion-status').getByRole('timer')).toHaveCount(0)
      const overrides = JSON.parse(await readFile(join((await stage()).dir, 'pose-overrides.json'), 'utf8')) as { by: string; tool: string; note: string; at: string; builtAt: string }[]
      expect(overrides).toMatchObject([{ by: 'human', tool: 'codex', note: '3번 컷의 다리가 겹쳐 걷기로 읽기 어렵습니다.' }])
      await expect(rejected).toHaveCount(0)
      await expect(rejectionTodo).toHaveCount(0)
      const cleanupCounts = await page.locator('.motion-cleanup-count').allTextContents()
      expect(cleanupCounts).toHaveLength(6)
      expect(cleanupCounts.every((text) => /^자동 정리 \d+칸$/.test(text))).toBe(true)
      await shot(page, '02-built')
      const built = await snap()
      expect(built.ids).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
      if (check === '건너뛰기') return
      if (check === '검토 다시 하기') {
        await expect(button('Claude에게 검토 요청')).toBeEnabled({ timeout: 30_000 })
        const heading = page.locator('.motion-pictures').first()
        const pictureY = async (width: number): Promise<number | undefined> => {
          await page.setViewportSize({ width, height: width === 900 ? 700 : 900 })
          // Clicking the review button can scroll the page. Measure the diagram within the scroll area.
          return heading.evaluate((element) => {
            const scroll = element.closest('.motion-page')!
            return element.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop
          })
        }
        const beforeNarrow = await pictureY(900)
        const beforeWide = await pictureY(1440)
        expect(beforeNarrow).toBeDefined()
        expect(beforeWide).toBeDefined()
        const reviewFolders = async () => new Set((await readFile(reviewCalls, 'utf8').catch(() => '')).split('\n').filter(Boolean))
        const reviewRuns = () => page.evaluate(async ({ root, assetId }) => {
          const { aixelRuns } = globalThis as unknown as { aixelRuns: AixelRunsApi }
          return (await aixelRuns.assetRuns(root, assetId)).filter(({ task, worker }) =>
            task.kind === 'check' && worker.type === 'cli' && worker.choice.tool === 'claude')
        }, { root: lib.root, assetId })
        const foldersBefore = await reviewFolders()
        const runsBefore = new Set((await reviewRuns()).map(({ runId }) => runId))
        await button('Claude에게 검토 요청').click()
        const status = page.getByRole('region', { name: '동작 상태' })
        await expect(status).toContainText('Not logged in', { timeout: 120_000 })
        await expect(status).toContainText('Claude · 기본 계정 · 다시 로그인 필요')
        await expect(status).toContainText('터미널에서 claude를 열어 /login을 실행하세요.')
        await expect(status).not.toContainText('CLAUDE_CONFIG_DIR')
        const loginRow = todos.getByRole('listitem').filter({
          has: page.getByRole('button', { name: 'Claude · 기본 계정 · 다시 로그인 필요', exact: true }),
        })
        await expect(loginRow.getByRole('button', { name: '설정 열기' })).toBeVisible()
        await expect(loginRow).toContainText('터미널에서 claude를 열어 /login을 실행하세요.')
        await expect(loginRow).not.toContainText('CLAUDE_CONFIG_DIR')
        await expect(status.getByRole('button', { name: '설정 열기' })).toBeVisible()
        const confirm = page.getByRole('button', { name: '동작 확정', exact: true })
        await expect(confirm).toBeDisabled()
        expect((await status.getByRole('button', { name: '다시 하기' }).boundingBox())?.height).toBe(36)
        expect(await pictureY(900)).toBe(beforeNarrow)
        expect(await pictureY(1440)).toBe(beforeWide)
        await writeFile(login, '')
        await loginRow.getByRole('button', { name: '다시 하기' }).click()
        await expect(loginRow).toHaveCount(0)
        await expect(page.locator('.motion-review')).toContainText('요청대로 보입니다', { timeout: 120_000 })
        // 디딤 and 무게 are notices; what still stops 「동작 확정」 here are the drawn checks of the built cuts.
        const notice = page.getByLabel('검사 알림', { exact: true }).locator('details').first()
        await notice.locator('summary').click()
        await expect(notice.getByRole('listitem').first()).toBeVisible()
        await expect(button('동작 확정')).toBeDisabled()
        await shot(page, '03-reviewed')
        expect([...await reviewFolders()].filter((folder) => !foldersBefore.has(folder))).toHaveLength(2)
        const attempts = (await reviewRuns()).filter(({ runId }) => !runsBefore.has(runId))
        expect(attempts.map(({ state }) => state).sort()).toEqual(['done', 'failed'])
        expect(attempts[0].task).toEqual(attempts[1].task)
        expect(attempts[0].target).toEqual(attempts[1].target)
        expect(await snap()).toEqual(built)
        return
      }
      if (check !== '방향 검사') {
        const v1 = await snap()
        expect(v1.ids).toEqual(['c1', 'c2', 'c3', 'c4', 'c5', 'c6'])
        expect(Object.keys(v1.poses).sort()).toEqual(v1.ids)

        // 손질: one shape of cut 1 changed by hand (touched), which every new 판 keeps.
        const touchedId = v1.frames.c1.find((p) => v1.shapes.find((s) => s.id === p.shapeId)?.angle)?.shapeId ?? v1.frames.c1[0].shapeId
        const store = await stage()
        const original = v1.shapes.find((s) => s.id === touchedId)!
        const image = decodePng(await store.asset.blobs.get(original.image))
        // One painted cell takes another colour of the palette.
        const at = image.data.findIndex((v, i) => i % 4 === 3 && v > 0) - 3
        const was = `#${[0, 1, 2].map((c) => image.data[at + c].toString(16).padStart(2, '0')).join('')}`
        const now = (await store.readDraft()).document.palette.find((c) => c.toLowerCase() !== was)!
        for (const c of [0, 1, 2]) image.data[at + c] = parseInt(now.slice(1 + c * 2, 3 + c * 2), 16)
        const touchedImage = await store.asset.blobs.put(encodePng(image), 'png')
        await editRig('모양 손질', (layer) => ({ ...layer, shapes: layer.shapes.map((s) => (s.id === touchedId ? { ...s, image: touchedImage, touched: true } : s)) }))
        const keepsTouch = (s: Snap) => {
          expect(s.shapes.find((shape) => shape.id === touchedId)).toMatchObject({ touched: true, image: touchedImage })
          expect(s.frames.c1.some((p) => p.shapeId === touchedId)).toBe(true)
        }
        const before = await snap()

        if (check === '자세') {
          // 1. 자세: cut 2 bends; only cut 2 is built again.
          await nextVersion((doc) => { doc.keys.c2 = { ...doc.keys.c2, pose: { ...doc.keys.c2.pose, 'torso.bend': 12 } } })
          await take(/자세 바뀜 1컷/)
          await shot(page, '04-take-pose')
          const after = await snap()
          expect(after.ids).toEqual(before.ids)
          expect(rebuilt(before, after)).toEqual(['c2'])
          keepsTouch(after)
          expect((await settings()).model.version).toBe(2)

          return
        }

        if (check === '길이') {
          // 2. ms: cut 3 takes 200ms; nothing is built again.
          await nextVersion((doc) => { doc.cuts[2].ms = 200 })
          await take(/시간만 바뀜 1컷/)
          const after = await snap()
          expect(after.ms[2]).toBe(200)
          expect(rebuilt(before, after)).toEqual([])
          keepsTouch(after)

          return
        }

        if (check === '추가') {
          // 3. 컷 더하기: c7 after cut 3; only c7 is built.
          await nextVersion((doc) => {
            doc.cuts.splice(3, 0, { id: 'c7', label: '멈칫', ms: 80 })
            doc.keys.c7 = { ...doc.keys.c3 }
          })
          await take(/새 컷 1개/)
          const after = await snap()
          expect(after.ids).toEqual(['c1', 'c2', 'c3', 'c7', 'c4', 'c5', 'c6'])
          expect(after.poses.c7).toBeDefined()
          expect(rebuilt(before, after)).toEqual([])
          keepsTouch(after)

          return
        }

        if (check === '삭제') {
          // 4. 컷 지우기: c5 goes; the rest stay as they were.
          await nextVersion((doc) => {
            doc.cuts = doc.cuts.filter((c) => c.id !== 'c5')
            delete doc.keys.c5
          })
          await take(/지운 컷 1개/, 1)
          const after = await snap()
          expect(after.ids).toEqual(before.ids.filter((id) => id !== 'c5'))
          expect(after.frames.c5).toBeUndefined()
          expect(rebuilt(before, after)).toEqual([])
          keepsTouch(after)

          return
        }

        if (check === '순서') {
          // 5. 순서: c2 and c3 swap; nothing is built again.
          await nextVersion((doc) => {
            const [a, b] = [doc.cuts.findIndex((c) => c.id === 'c2'), doc.cuts.findIndex((c) => c.id === 'c3')]
            ;[doc.cuts[a], doc.cuts[b]] = [doc.cuts[b], doc.cuts[a]]
          })
          await take(/순서 바뀜/)
          const after = await snap()
          expect(after.ids).toEqual([before.ids[0], before.ids[2], before.ids[1], ...before.ids.slice(3)])
          expect(rebuilt(before, after)).toEqual([])
          keepsTouch(after)

          return
        }

        if (check === '타격') {
          // 6. 타격: the near arm hits in cut 3; cut 3 is built again with its arm reaching.
          await nextVersion((doc) => { doc.hit = { cutId: 'c3', chain: 'arm_r' } })
          await take(/자세 바뀜 1컷/)
          const after = await snap()
          expect(rebuilt(before, after)).toEqual(['c3'])
          expect(Object.keys(after.poses.c3.ik)).toContain('arm_r')
          expect((await settings()).plan.rig.hit).toEqual({ cutId: 'c3', chain: 'arm_r' })
          keepsTouch(after)
          await shot(page, '05-take-hit')
          return
        }

        // 손으로 놓은 컷: a part of cut 4 moved by hand, then a 판 that changes cut 4's pose: the person chooses.
        await editRig('컷 4 손으로 놓기', (layer) => {
          const list = layer.frames.c4
          const moved = list.findIndex((p) => p.offset)
          const { offset: _offset, ...place } = list[moved]
          list[moved] = { ...place, x: place.x + 1 }
          return layer
        })
        const handPlaced = await snap()
        await nextVersion((doc) => { doc.keys.c4 = { ...doc.keys.c4, pose: { ...doc.keys.c4.pose, 'head.nod': 10 } } })
        await reopen()
        const handNumber = handPlaced.ids.indexOf('c4') + 1
        const previousVersion = (await settings()).model.version
        const handTodo = todo(`확인 필요 · 걷기 · 컷 ${handNumber}`, '손으로 놓은 컷의 자세가 새 판에서 바뀌었습니다')
        await handTodo.click()
        await expect(banner.locator('[data-todo="conflict:c4"]')).toBeFocused()
        await expect(banner.getByRole('group', { name: '손으로 놓은 자세가 바뀐 컷' })).toBeVisible({ timeout: 120_000 })
        await expect(banner).toContainText(`컷 ${handNumber}`)
        await shot(page, '06-hand-choice')
        expect((await snap()).hash).toBe(handPlaced.hash)
        if (check === '수동 교체') {
          // Rebuild from the model: only cut 4 is built again.
          await banner.getByLabel('모형으로 다시 만들기').check()
          await banner.getByRole('button', { name: '고른 대로 새 판 받기' }).click()
          await expect(banner).toBeHidden({ timeout: 180_000 })
          const after = await snap()
          expect(rebuilt(handPlaced, after)).toEqual(['c4'])
          expect((await settings()).model.version).toBe(previousVersion + 1)
          keepsTouch(after)
          await shot(page, '07-hand-rebuilt')

          // Undo of the 판 (the editor's 되돌리기): the draft and the 판 settings both go back, so the 판 can be taken
          // again; redo takes both forward.
          const taken = after.hash
          await (await stage()).undo()
          expect((await snap()).hash).toBe(handPlaced.hash)
          expect((await settings()).model.version).toBe(previousVersion)
          await (await stage()).redo()
          expect((await snap()).hash).toBe(taken)
          expect((await settings()).model.version).toBe(previousVersion + 1)
          return
        }

        // Keeping the hand placement advances the model version without editing the draft.
        await banner.getByLabel('손으로 놓은 컷 유지').check()
        await banner.getByRole('button', { name: '고른 대로 새 판 받기' }).click()
        await expect(banner).toBeHidden({ timeout: 180_000 })
        expect((await snap()).hash).toBe(handPlaced.hash)
        expect((await settings()).model.version).toBe(previousVersion + 1)
        await expect(banner).toBeHidden()
        await shot(page, '08-hand-kept')
        return
      }

      page.setDefaultTimeout(8_000)
      // A confirmed directional source on the disposable library, plus the built cuts saved on its own draft.
      const asset = await openAsset(lib, assetId)
      asset.meta.directionParts = ['ne']
      await saveAssetMeta(asset)
      const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
      const northeast = new StageStore<PixelDocument>(asset, directionPartsStage('ne'))
      await northeast.createDraft(parts.document, 'human', { inputs: parts.inputs, startedFrom: null })
      await northeast.commitVersion('human')
      await createModelMotion({ root: lib.root, assetId }, { name: '옆걸음', motionId, picture: 'parts' }, { resourceRoot: process.cwd(), pythonPath })
      const directionalAsset = await openAsset(lib, assetId)
      const directionalStage = new StageStore<PixelDocument>(directionalAsset, motionStageId(directionalAsset.meta.motions['옆걸음-ne']))
      const directional = await readMotion(directionalStage)
      expect(directional.source.stageId).toBe(directionPartsStage('ne'))
      const draft = await directionalStage.createDraft((await (await stage()).readDraft()).document, 'human', {
        inputs: [directional.source], startedFrom: directional.source
      })
      const frameId = draft.document.frames[1].id
      const issue = '컷 2에서 튀는 칸'
      const record = (text: string) => recordRigMotionChecks(directionalStage, draft.document, directional.source, [
        { frameId, text, cell: { frameId, x: 31, y: 11, partId: null } }
      ])
      await record(issue)
      // M20 (7): another motion's rows fold under one line; open it first.
      await todos.getByText(/^다른 동작과 단계에 밀린 일 \d+묶음 · 보기$/).click()
      const issueRow = todo('옆걸음 (오른쪽 위) · 컷 2', '컷 2에서 튀는 칸')
      await issueRow.click()
      // The timeline is folded under the picture until it is opened (U4-1).
      await expect(page.getByRole('button', { name: /^타임라인/ })).toHaveAttribute('aria-expanded', 'true') // 2판 2-8: opens with the timeline out
      await expect(page.getByRole('button', { name: '컷 2 · 편집 중', exact: true })).toBeVisible()
      await expect(page.getByLabel('1배 미리보기 · 컷 2')).toBeVisible()
      await expect(page.getByText('검사 픽셀 (31, 11)', { exact: true })).toBeVisible()
      await shot(page, 'm11e-editor')

      // M13d: Alt-drag opens the part stack sideways. Each layer drag is a single undoable edit;
      // the scope decides whether another cut and the default order change too.
      const cutOrder = (doc: PixelDocument, id: string) => {
        const layer = rigIn(doc).layer
        return rigDrawOrder(layer.parts.map((part) => part.id), layer.frames[id]).map((part) => part.partId)
      }
      const originalStackDoc = (await directionalStage.readDraft()).document
      const originalHistory = (await directionalStage.readDraft()).history.done.length
      const stack = page.locator('.ed-rig-layers')
      const dragStack = async (): Promise<void> => {
        const art = await page.locator('.ed-hit').boundingBox()
        if (!art) throw new Error('no editor canvas')
        await page.keyboard.down('Alt')
        await expect(stack).toHaveAttribute('data-phase', 'ready')
        await page.mouse.move(art.x + art.width / 2, art.y + art.height / 2)
        await page.mouse.down()
        await page.mouse.move(art.x + art.width / 2 + 80, art.y + art.height / 2 + 40, { steps: 6 })
        await page.mouse.up()
        await expect(stack).toHaveAttribute('data-phase', 'open')
        await page.waitForTimeout(220) // Wait for the visual transform before picking a painted cell.
        const transforms = await stack.locator('canvas[data-part]').evaluateAll((canvases) => canvases.map((canvas) => {
          const browser = globalThis as unknown as { DOMMatrix: new (value: string) => { a: number; b: number; c: number; d: number; e: number; f: number }; getComputedStyle: (item: unknown) => { transform: string } }
          const matrix = new browser.DOMMatrix(browser.getComputedStyle(canvas).transform)
          return { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, x: matrix.e, y: matrix.f }
        }))
        expect(transforms.length).toBeGreaterThan(1)
        for (const matrix of transforms) {
          expect(Math.abs(matrix.a)).toBeCloseTo(0.65)
          expect(matrix.b).toBe(0)
          expect(matrix.c).toBe(0)
          expect(matrix.d).toBe(1)
        }
        const back = transforms[0], front = transforms[transforms.length - 1]
        expect(front.x).toBeGreaterThan(back.x)
        expect(front.y - back.y).toBeCloseTo(-(front.x - back.x) / 4, 4)
        await expect(stack.locator('.ed-rig-layers-label')).toContainText('↙ 뒤 · 앞 ↗')
        const cell = await stack.evaluate((root) => {
          type Canvas = { width: number; height: number; dataset: { part?: string }; style: { width: string; height: string }; getContext: (type: string) => { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } } | null }
          const browser = globalThis as unknown as {
            DOMMatrix: new (transform: string) => unknown
            DOMPoint: new (x: number, y: number) => { matrixTransform: (matrix: unknown) => { x: number; y: number } }
            getComputedStyle: (canvas: Canvas) => { transform: string }
            innerWidth: number; innerHeight: number; document: { elementFromPoint: (x: number, y: number) => unknown }
          }
          const element = root as unknown as { getBoundingClientRect: () => { left: number; top: number; width: number; height: number }; querySelectorAll: (selector: string) => Iterable<Canvas>; contains: (item: unknown) => boolean }
          const rect = element.getBoundingClientRect()
          const layers = [...element.querySelectorAll('canvas[data-part]')]
          for (let i = layers.length - 1; i > 0; i--) {
            const canvas = layers[i]
            const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
            const matrix = new browser.DOMMatrix(browser.getComputedStyle(canvas).transform)
            const sx = parseFloat(canvas.style.width) / canvas.width
            const sy = parseFloat(canvas.style.height) / canvas.height
            for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
              if (!pixels[(y * canvas.width + x) * 4 + 3]) continue
              const p = new browser.DOMPoint((x + 0.5) * sx, (y + 0.5) * sy).matrixTransform(matrix)
              const px = rect.left + p.x, py = rect.top + p.y
              if (p.x < 0 || p.y < 24 || p.x >= rect.width || p.y >= rect.height || px < 0 || py < 0 || px >= browser.innerWidth || py >= browser.innerHeight) continue
              if (!element.contains(browser.document.elementFromPoint(px, py))) continue
              return { x: px, y: py, id: canvas.dataset.part! }
            }
          }
          throw new Error('no visible part to drag')
        })
        await page.mouse.move(cell.x, cell.y)
        await expect(stack.locator('.ed-rig-layers-label')).toContainText('끌어 순서')
        await page.mouse.down()
        await page.mouse.move(cell.x - 160, cell.y, { steps: 5 })
        await page.mouse.up()
        await expect.poll(async () => (await directionalStage.readDraft()).history.done.length).toBe(originalHistory + 1)
        await page.keyboard.up('Alt')
        await expect(stack).toHaveCount(0)
      }
      await dragStack()
      let reordered = (await directionalStage.readDraft()).document
      expect(cutOrder(reordered, frameId)).not.toEqual(cutOrder(originalStackDoc, frameId))
      expect(cutOrder(reordered, originalStackDoc.frames[0].id)).toEqual(cutOrder(originalStackDoc, originalStackDoc.frames[0].id))
      await expect(page.getByRole('button', { name: /컷 2 · 편집 중 · 순서 바꿈/ })).toBeVisible()
      await page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(async () => documentHash((await directionalStage.readDraft()).document)).toBe(documentHash(originalStackDoc))
      await page.getByLabel('부위 순서 변경 범위').selectOption('all')
      await dragStack()
      reordered = (await directionalStage.readDraft()).document
      expect(rigIn(reordered).layer.parts.map((p) => p.id)).not.toEqual(rigIn(originalStackDoc).layer.parts.map((p) => p.id))
      expect(cutOrder(reordered, originalStackDoc.frames[0].id)).not.toEqual(cutOrder(originalStackDoc, originalStackDoc.frames[0].id))
      await page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(async () => documentHash((await directionalStage.readDraft()).document)).toBe(documentHash(originalStackDoc))

      // The rotation handle changes the chosen bone in one edit; Shift snaps to 15°.
      const posePanel = page.locator('section').filter({ has: page.getByRole('heading', { name: '이 컷의 자세' }) })
      await posePanel.locator('dt[data-bone="head"] + dd button').click()
      const turn = page.locator('.ed-rig-handle-turn:enabled')
      await expect(turn).toBeVisible()
      await turn.scrollIntoViewIfNeeded()
      const handle = await turn.boundingBox()
      const handles = await page.locator('.ed-rig-handles:not(.ed-rig-reference *)').boundingBox()
      const line = page.locator('.ed-rig-turn-line')
      if (!handle || !handles) throw new Error('no rotation handle')
      const pivot = await line.evaluate((element) => ({ x: parseFloat(element.style.left), y: parseFloat(element.style.top) }))
      const px = handles.x + pivot.x, py = handles.y + pivot.y
      const x = handle.x + handle.width / 2, y = handle.y + handle.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await expect(page.locator('.ed-rig-turn-ghost')).toBeVisible()
      const beforeTurn = await page.locator('.ed-rig-turn-label').innerText()
      await page.keyboard.down('Shift')
      const radians = Math.PI / 12
      await page.mouse.move(px + (x - px) * Math.cos(radians) - (y - py) * Math.sin(radians), py + (x - px) * Math.sin(radians) + (y - py) * Math.cos(radians), { steps: 6 })
      await expect(page.locator('.ed-rig-turn-label')).not.toHaveText(beforeTurn)
      await page.mouse.up()
      await page.keyboard.up('Shift')
      await expect.poll(async () => (await directionalStage.readDraft()).history.done.length, { timeout: 30_000 }).toBe(originalHistory + 1)
      await expect(page.locator('.ed-msg')).not.toContainText('거절함')
      const turned = (await directionalStage.readDraft()).document
      const beforePose = rigIn(originalStackDoc).layer.poses?.[frameId]?.rot ?? {}
      const afterPose = rigIn(turned).layer.poses?.[frameId]?.rot ?? {}
      expect(afterPose).not.toEqual(beforePose)
      const changedAngles = Object.keys(afterPose).filter((bone) => afterPose[bone] !== (beforePose[bone] ?? 0))
      expect(changedAngles).toHaveLength(1)
      expect(Math.abs(afterPose[changedAngles[0]] % 15)).toBe(0)
      await page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' }).click()
      await expect.poll(async () => documentHash((await directionalStage.readDraft()).document)).toBe(documentHash(originalStackDoc))

      const beforeOutline = documentHash((await directionalStage.readDraft()).document)
      const history = page.locator('.ed-history-row')
      await expect(history).toHaveCount(originalHistory)
      const outline = page.getByRole('dialog', { name: '외곽선 그리기' })
      const drawOutline = outline.getByRole('button', { name: '그리기', exact: true })
      // Some placed parts are already outlined or entirely covered on this cut.
      for (const row of await page.locator('.ed-rig-row').filter({ hasText: /보임/ }).all()) {
        await row.click()
        await button('외곽선 그리기').click()
        await outline.getByRole('group', { name: '모서리' }).getByRole('button', { name: '8방향' }).click()
        await outline.getByRole('group', { name: '범위' }).getByRole('button', { name: '부위 경계도' }).click()
        if (await drawOutline.isEnabled()) break
        await outline.getByRole('button', { name: '취소', exact: true }).click()
      }
      await expect(drawOutline).toBeEnabled()
      await drawOutline.click()
      await expect(history).toHaveCount(originalHistory + 1)
      await expect(history.first()).toContainText('외곽선 그리기')
      expect(documentHash((await directionalStage.readDraft()).document)).not.toBe(beforeOutline)
      await button('되돌리기').click()
      await expect(history).toHaveCount(originalHistory)
      expect(documentHash((await directionalStage.readDraft()).document)).toBe(beforeOutline)
      await button('동작으로 돌아가기').click()
      await expect(page.getByRole('heading', { name: NAME, exact: true })).toBeVisible()
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '옆걸음', exact: true }).click()
      await page.getByRole('group', { name: '방향', exact: true }).getByRole('button', { name: /^오른쪽 위/ }).click()
      await expect(page.getByRole('heading', { name: '옆걸음 · 오른쪽 위', exact: true })).toBeVisible()
      // The open motion's rows come first; the rest stay below it.
      await expect(todos.getByRole('listitem').first()).toContainText('옆걸음 (오른쪽 위)')
      const preview = page.getByRole('region', { name: '동작 미리보기' })
      const box = async () => ({ preview: await preview.boundingBox(), list: await todos.boundingBox() })
      for (const width of [900, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await preview.getByRole('button', { name: '컷 2 보기' }).click()
        const before = await box()
        await record(`${issue} ${width}`)
        await expect(todo(new RegExp(`${issue} ${width}`))).toBeVisible()
        expect(await box()).toEqual(before)
        await expect(preview.getByRole('button', { name: '컷 2 보기' })).toHaveAttribute('aria-pressed', 'true')
        await preview.getByRole('button', { name: '재생', exact: true }).click()
        const playing = await box()
        await record(`${issue} 재생 ${width}`)
        await expect(todo(new RegExp(`${issue} 재생 ${width}`))).toBeVisible()
        expect(await box()).toEqual(playing)
        await expect(preview.getByRole('button', { name: '정지', exact: true })).toBeVisible()
        await preview.getByRole('button', { name: '정지', exact: true }).click()
        await shot(page, `m11e-todo-${width}`)
        if (width === 1440) {
          // 2판 2-10: every cut card fits one row (none cut off on the right), and 「밀어 보기」 sits beside 「나란히」.
          const cuts = await preview.locator('.motion-cuts').boundingBox()
          const last = await preview.locator('.motion-cuts button').last().boundingBox()
          expect(cuts && last && last.x + last.width).toBeLessThanOrEqual((cuts?.x ?? 0) + (cuts?.width ?? 0) + 1)
          await preview.getByRole('button', { name: '밀어 보기', exact: true }).click()
          await expect(preview.getByRole('button', { name: '밀어 보기', exact: true })).toHaveAttribute('aria-pressed', 'true')
          await expect(preview.locator('.motion-cleanup-count').first()).toHaveText(/^자동 정리 \d+칸$/)
          await preview.getByRole('button', { name: '나란히', exact: true }).click()
        }
      }
      await directionalStage.saveEdit({
        author: 'human', reason: '컷 손질', baseHash: documentHash(draft.document), changes: [
          { type: 'value', path: ['frames', 1, 'durationMs'], before: draft.document.frames[1].durationMs, after: 155 }
        ]
      })
      await expect(todo(new RegExp(`${issue} 재생 1440`))).toBeVisible()
      await recordRigMotionChecks(directionalStage, (await directionalStage.readDraft()).document, directional.source, [])
      await expect(issueRow).toHaveCount(0)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}


for (const change of ['자세', '길이', '추가', '삭제', '순서', '타격'] as const) {
  test(`M11a 새 판에서 ${change}만 달라진 걷기`, () => modelMotionCase(change))
}
for (const choice of ['수동 유지', '수동 교체'] as const) {
  test(`M11b 새 자세와 손으로 놓은 컷이 겹칠 때 ${choice}`, () => modelMotionCase(choice))
}
test('M15a 자세 검토에서 거절된 일을 다시 열어 설명에 초점을 둔다', () => modelMotionCase('왕복'))
test('M15a 자세 검토에서 거절된 계획을 건너뛰고 여섯 컷을 짓는다', () => modelMotionCase('건너뛰기'))
test('M15b 같은 그림 검토를 다시 하면 로그인 오류가 사라진다', () => modelMotionCase('검토 다시 하기'))

test('M13 자세 검토가 짓기를 거절하면 입력 판과 거절한 일이 남는다', () => modelMotionCase('자세 검토'))

test('M11e 다른 방향의 검사에서 컷을 열어 손질하고 동작으로 돌아간다', () => modelMotionCase('방향 검사'))
