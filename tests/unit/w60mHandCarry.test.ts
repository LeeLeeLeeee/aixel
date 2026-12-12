import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { applyValueChange, isValueChange } from '../../src/core/edits'
import { type Library } from '../../src/core/library'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { findRigLayer, paintShape } from '../../src/core/methods/pixel/rigChanges'
import { decodePng, pixelAt } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { carryHandPaint, handPaint, writeHandCarry } from '../../src/core/stages/handCarry'
import { rebaseAnyMotion } from '../../src/core/stages/modelMotion'
import { startPick } from '../../src/core/stages/motionPick'
import { acceptMotion, prepareMotionRun, runHoldMotion } from '../../src/core/stages/motionRuns'
import { chooseHandConflicts, findMotions, oldBaseMotions, openMotion } from '../../src/core/stages/motions'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { MOTION_REVIEW_CHECK, TEMPLATE_BUILD } from '../../src/shared/motions'
import { libraryBaseline } from '../fixtures/libraryBaseline'
import { quarterBiped } from '../fixtures/quarterBiped'
import { tempDir } from './helpers'

// W60m (audit-w60k 상 3): a motion built again on a new 부위 판 keeps the cells a person painted on its cuts.
const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

describe.skipIf(!pythonPath)('W60m 새 기준으로 다시 지어도 손질한 칸이 남는다', () => {
  async function motion(lib: Library, assetId: string, name: string) {
    const target = { root: lib.root, assetId }
    const asset = await openAsset(lib, assetId)
    const { stage, settings } = (await findMotions(asset)).find(({ settings }) => settings.request.name === name)!
    return { asset, stage, settings, stageTarget: { ...target, stageId: stage.stageId }, target }
  }

  async function build({ stage, stageTarget }: Awaited<ReturnType<typeof motion>>, runId: string) {
    const draftHash = await stage.hasDraft() ? documentHash((await stage.readDraft()).document) : null
    const prepared = await prepareMotionRun({ target: stageTarget, task: { kind: 'stage' }, worker: TEMPLATE_BUILD, seenDraftHash: draftHash }, options)
    const { document } = await runHoldMotion(prepared, await tempDir(), {})
    await acceptMotion(prepared, document, runId)
  }

  const name = '걷기'
  const copyBuiltWalk = libraryBaseline(async (lib) => {
    const { assetId, fit } = await quarterBiped(lib, pythonPath!, { ne: false })
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(fit))
    await startPick({ root: lib.root, assetId }, { name, motion: { kind: 'template', doc } }, options)
    await build(await motion(lib, assetId, name), 'build-1')
    return { assetId, doc }
  })

  async function copyMotion() {
    const { lib, ids: { assetId, doc } } = await copyBuiltWalk()
    return { ...await motion(lib, assetId, name), walkDoc: doc }
  }

  async function cellOf(asset: Awaited<ReturnType<typeof motion>>['asset'], doc: PixelDocument, shapeId: string, x: number, y: number) {
    const shape = findRigLayer(doc)!.shapes.find(({ id }) => id === shapeId)!
    const pivot = shape.pivot ?? { x: 0, y: 0 }
    return pixelAt(decodePng(await asset.blobs.get(shape.image)), x + pivot.x, y + pivot.y)
  }

  async function filledCells({ asset, stage }: Awaited<ReturnType<typeof motion>>, shapeId?: string) {
    const draft = await stage.readDraft()
    const layer = findRigLayer(draft.document)!
    const cut = draft.document.frames[0].id
    const shape = layer.shapes.find(({ id }) => id === (shapeId ?? layer.frames[cut][0].shapeId))!
    const image = decodePng(await asset.blobs.get(shape.image))
    const pivot = shape.pivot ?? { x: 0, y: 0 }
    const cells: { x: number; y: number; color: string }[] = []
    for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
      const color = pixelAt(image, x, y)
      if (color) cells.push({ x, y, color })
    }
    return { draft, layer, shape, cells, pivot }
  }

  async function paintFirstCell(setup: Awaited<ReturnType<typeof motion>>) {
    const { asset, stage } = setup
    const { draft, layer, shape, cells: [cell], pivot } = await filledCells(setup)
    const color = draft.document.palette.find((c) => c !== cell.color)!
    const changes = await paintShape(draft.document, { blobs: asset.blobs }, layer.id, shape.id, [{ x: cell.x, y: cell.y, before: cell.color, after: color }], { mode: 'motion' })
    await stage.saveEdit({ author: 'human', reason: '목 칠하기', baseHash: documentHash(draft.document), changes })
    return { shapeId: shape.id, x: cell.x - pivot.x, y: cell.y - pivot.y, color }
  }

  async function confirmWithReason({ stage, stageTarget }: Awaited<ReturnType<typeof motion>>) {
    const view = await openMotion(stageTarget)
    await stage.commitVersion('human', undefined, view.draftHash!, undefined, undefined, { reason: '팔 흔들림은 일부러 둠', checks: [MOTION_REVIEW_CHECK] })
  }

  async function addPartsColor({ asset }: Awaited<ReturnType<typeof motion>>, color: string) {
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    const before = (await parts.readDraft()).document
    const change = { type: 'value' as const, path: ['palette'], before: before.palette, after: [...before.palette, color] }
    await parts.saveEdit({ author: 'human', reason: '색 하나 더', baseHash: documentHash(before), changes: [change] })
    await parts.commitVersion('human')
  }

  async function carryPaintToNewBase(setup: Awaited<ReturnType<typeof motion>>) {
    const painted = await paintFirstCell(setup)
    await confirmWithReason(setup)
    await addPartsColor(setup, '#123456')
    await rebaseAnyMotion(setup.stageTarget, options)
    await build(setup, 'build-2')
    return painted
  }

  async function conflictAt({ asset, stage }: Awaited<ReturnType<typeof motion>>, { shapeId, x, y }: { shapeId: string; x: number; y: number }) {
    const draft = await stage.readDraft()
    const base = await cellOf(asset, draft.document, shapeId, x, y)
    const hand = draft.document.palette.find((c) => c !== base && c !== '#123456')!
    // The person painted over a colour the new 기준 no longer has there.
    const carry = await carryHandPaint(asset, draft.document, [{ shapeId, partId: '', cells: [{ x, y, before: '#123456', after: hand }] }])
    return { draft, base, hand, carry }
  }

  it('지은 동작의 컷에 칠하고 확정한 뒤 부위 새 판이 나오면 옛 기준 동작으로 센다', async () => {
    const setup = await copyMotion()
    await paintFirstCell(setup)
    await confirmWithReason(setup)
    const { asset, stageTarget } = setup
    // W60m (중 5): the next confirm offers the reason this 판 was confirmed with.
    expect((await openMotion(stageTarget)).lastReason).toEqual({ version: 1, reason: '팔 흔들림은 일부러 둠', same: false })

    await addPartsColor(setup, '#123456')
    expect((await oldBaseMotions(await openAsset(asset.lib, asset.meta.assetId))).map(({ label }) => label)).toEqual(['걷기'])
  }, 600_000)

  it('새 기준으로 다시 지어 받아들이면 칠한 칸이 새 컷에 다시 얹힌다', async () => {
    const setup = await copyMotion()
    const { asset, stageTarget, stage } = setup
    const painted = await carryPaintToNewBase(setup)
    const draft = await stage.readDraft()
    expect(await cellOf(asset, draft.document, painted.shapeId, painted.x, painted.y)).toBe(painted.color)
    const last = await stage.readEdit(draft.history.done.at(-1)!)
    expect(last).toMatchObject({ author: 'human', reason: '손질 다시 얹기' })
    const view = await openMotion(stageTarget)
    expect(view.handCarried).toEqual({ cells: 1, lost: 0 })
    expect(view.handConflicts).toBeUndefined()
  }, 600_000)

  it('새 기준도 바꾼 칸은 묻고, 고르기 전에는 확정할 수 없고, 손질 유지를 고르면 칠한 색이 된다', async () => {
    const setup = await copyMotion()
    const { asset, stage, stageTarget } = setup
    const { shape, cells: [cell], pivot } = await filledCells(setup)
    const painted = { shapeId: shape.id, x: cell.x - pivot.x, y: cell.y - pivot.y }
    const { draft, base, hand: other, carry } = await conflictAt(setup, painted)
    expect(carry.changes).toEqual([])
    expect(carry.conflicts).toMatchObject([{ shapeId: painted.shapeId, cells: [{ x: painted.x, y: painted.y, hand: other, base }] }])
    await writeHandCarry(stage, draft, carry)
    const asked = await openMotion(stageTarget)
    expect(asked.handConflicts).toMatchObject([{ shapeId: painted.shapeId, cells: 1 }])
    expect(asked.handConflicts![0].cuts.length).toBeGreaterThan(0)
    expect(asked.canConfirm).toBe(false)

    const chosen = await chooseHandConflicts(stageTarget, [painted.shapeId])
    expect(chosen.handConflicts).toBeUndefined()
    expect(await cellOf(asset, (await stage.readDraft()).document, painted.shapeId, painted.x, painted.y)).toBe(other)
    // The kept cells are one edit of the person's: undo takes them off.
    const layer = findRigLayer((await stage.readDraft()).document) as RigPartLayer
    expect(layer.shapes.find(({ id }) => id === painted.shapeId)?.touched).toBe(true)
    const last = await stage.readEdit((await stage.readDraft()).history.done.at(-1)!)
    expect(last).toMatchObject({ author: 'human', reason: '손질 유지' })
    expect(last.changes.every((change) => isValueChange(change))).toBe(true)
  }, 600_000)

  it('리뷰 2: 충돌을 고르기 전에 다시 지어도 고르지 않은 손질이 새 작업본으로 옮겨 간다', async () => {
    const setup = await copyMotion()
    const { asset, stage, stageTarget } = setup
    const painted = await carryPaintToNewBase(setup)
    const first = await conflictAt(setup, painted)
    expect(first.base).toBe(painted.color)
    expect(first.carry.conflicts).toHaveLength(1)
    await writeHandCarry(stage, first.draft, first.carry)
    await chooseHandConflicts(stageTarget, [painted.shapeId])
    const chosen = await stage.readDraft()
    expect(await stage.readEdit(chosen.history.done.at(-1)!)).toMatchObject({ author: 'human', reason: '손질 유지' })

    const { cells, pivot } = await filledCells(setup, painted.shapeId)
    const cell = cells.find(({ x, y }) => x - pivot.x !== painted.x || y - pivot.y !== painted.y)!
    const x = cell.x - pivot.x, y = cell.y - pivot.y
    const { draft, hand, carry } = await conflictAt(setup, { shapeId: painted.shapeId, x, y })
    expect(carry.conflicts).toHaveLength(1)
    await writeHandCarry(stage, draft, carry)
    expect((await openMotion(stageTarget)).handConflicts).toHaveLength(1)
    await addPartsColor(setup, '#234567')
    await rebaseAnyMotion(stageTarget, options)
    await build(setup, 'build-3')
    const after = await stage.readDraft()
    expect(await cellOf(asset, after.document, painted.shapeId, x, y)).toBe(hand)
    expect(await cellOf(asset, after.document, painted.shapeId, painted.x, painted.y)).toBe(first.hand)
    expect((await openMotion(stageTarget)).handConflicts).toBeUndefined()
  }, 600_000)

  it('리뷰 3: 관절만 옮긴 새 기준에서도 손질은 부위 그림의 같은 칸에 얹힌다', async () => {
    const setup = await copyMotion()
    const { asset, stage } = setup
    const painted = await paintFirstCell(setup)
    const draft = await stage.readDraft()
    const hand = await handPaint(stage, asset, draft)
    const mine = hand.find(({ shapeId }) => shapeId === painted.shapeId)!
    expect(mine).toBeTruthy()
    // The build without the person's paint: every human edit taken back.
    let unpainted = draft.document
    for (const id of [...draft.history.done].reverse()) {
      const edit = await stage.readEdit(id)
      if (edit.author !== 'human') break
      for (const change of [...edit.changes].reverse()) if (isValueChange(change)) unpainted = applyValueChange(unpainted, change, 'backward')
    }
    // The same part picture with its joint one cell to the right.
    const layer = findRigLayer(unpainted)!
    const index = unpainted.layers.indexOf(layer)
    const shape = layer.shapes.find(({ id }) => id === painted.shapeId)!
    const pivot = shape.pivot ?? { x: 0, y: 0 }
    const moved: PixelDocument = structuredClone(unpainted)
    ;(moved.layers[index] as RigPartLayer).shapes = layer.shapes.map((s) => s.id === shape.id ? { ...s, pivot: { x: pivot.x + 1, y: pivot.y } } : s)
    const carry = await carryHandPaint(asset, moved, [mine])
    const out = findRigLayer(carry.document)!.shapes.find(({ id }) => id === painted.shapeId)!
    const picture = decodePng(await asset.blobs.get(out.image))
    const outPivot = out.pivot ?? { x: 0, y: 0 }
    const want = await cellOf(asset, draft.document, painted.shapeId, mine.cells[0].x, mine.cells[0].y)
    // The painted cell is at the same place of the part picture: the old pivot, not the moved one.
    const grow = outPivot.x - (pivot.x + 1)
    expect(pixelAt(picture, mine.cells[0].x + pivot.x + grow, mine.cells[0].y + outPivot.y)).toBe(want)
  }, 600_000)

  it('같은 값의 기본 동작을 다시 지으면 내 동작 사본을 만들지 않고 있던 것을 가리킨다 (하 2)', async () => {
    const { settings, target, walkDoc } = await copyMotion()
    const first = settings.model!
    const { job } = await startPick(target, { name: '걷기 둘', motion: { kind: 'template', doc: walkDoc } }, options)
    expect(job.motion).toMatchObject({ id: first.motionId, version: first.version })
  }, 600_000)
})
