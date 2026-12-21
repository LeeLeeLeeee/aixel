import { describe, expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { BlobStore } from '../../src/core/blobs'
import { PIXEL_SCHEMA_VERSION, parsePixelDocument, type PixelDocument, type Point, type RigPartLayer, type RigShape } from '../../src/core/methods/pixel/document'
import { applyValueChange, type EditChange, type ValueChange } from '../../src/core/edits'
import { moveCells, paintShape, rebuildCuts, setPartJoinedPoint, setPartPoint } from '../../src/core/methods/pixel/rigChanges'
import { rigScope, scopeProblem } from '../../src/core/methods/pixel/rigScope'
import { pixelMethod } from '../../src/core/methods/pixel'
import { partrigMotionPlan, partrigSetup } from '../../src/core/methods/pixel/partrigPose'
import { renderFrame } from '../../src/core/methods/pixel/render'
import { solveSkeleton, solvedCell } from '../../src/core/methods/pixel/rigSolve'
import type { RigPose } from '../../src/shared/rig'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import {
  angleFromVariant,
  applyFit,
  fitFromSkeleton,
  readPartrig,
  readRigFolder,
  resolveCopies,
  variantForAngle,
  writePartrig,
  writeRigFolder
} from '../../src/core/methods/pixel/rigFolderIo'
import { decodePng, pixelAt } from '../../src/core/png'
import { hashJson } from '../../src/core/hash'
import { renderRigTurns } from '../../src/core/stages/rigMotion'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const LIGHT = '#f0c09a'
const pythonPath = process.env.AIXEL_TEST_PYTHON

/** A 6×6 two-part rig: body (back) and arm (front) hanging on the shoulder bone. */
function rigJson(): RigFolderJson {
  return {
    version: 1,
    char: 'test',
    body: 'biped',
    canvas: [6, 6],
    ground_y: 5,
    height: 6,
    bones: [
      { name: 'root', parent: null, pivot: [2, 4], radius: 2, part: 'torso' },
      { name: 'neck', parent: 'root', pivot: [2, 1], radius: 1, part: 'torso' },
      { name: 'arm_near_up', parent: 'neck', pivot: [3, 2], radius: 1, part: 'arm_near_up' }
    ],
    ik: {},
    slots: [
      { name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] },
      { name: 'arm_near_up', bone: 'arm_near_up', part: 'arm_near_up', bones: ['arm_near_up'] }
    ],
    tips: { neck: [2, 0] },
    rest: null,
    thickness: { arm_near_up: 1 },
    edits: [{ part: 'arm_near_up', cells: [[3, 3]] }],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT },
    base: 'base.png'
  }
}

const PARTS = {
  torso: { at: [1, 0] as [number, number], rows: ['22', '11', '11', '11', '11', '1.'] },
  arm_near_up: { at: [3, 2] as [number, number], rows: ['3', '3'] }
}

describe('rig folder converters', () => {
  it('reads a 06 rig folder into a layer and writes the same files back', async () => {
    const ctx = { blobs: new BlobStore(await tempDir()) }
    const { layer, moves, colors } = await readRigFolder({ rig: rigJson(), parts: PARTS }, ctx, { layerId: 'rig', frameId: 'f1' })
    expect(layer.parts.map((p) => [p.id, p.parent, p.name])).toEqual([
      ['torso', null, '몸통'],
      ['arm_near_up', 'torso', '가까운 위팔']
    ])
    expect(layer.parts[1]).toMatchObject({ anchor: { x: 3, y: 2 }, joint: 'arm_near_up', thickness: 1, role: 'body', baseShape: 'arm_near_up.base' })
    expect(layer.shapes[0]).toMatchObject({ id: 'torso.base', pivot: { x: 1, y: 4 }, anchors: { arm_near_up: { x: 2, y: 2 } }, angle: null })
    expect(moves).toEqual([{ part: 'arm_near_up', cells: [[3, 3]] }])
    expect(colors).toEqual([DARK, RED, LIGHT])

    const doc: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION,
      width: 6,
      height: 6,
      palette: [DARK, RED, LIGHT],
      frames: [{ id: 'f1', durationMs: 100 }],
      tags: [],
      layers: [layer]
    }
    const parsed = parsePixelDocument(JSON.parse(JSON.stringify(doc)))
    expect(parsed).toEqual(doc)
    const picture = await renderFrame(parsed, ctx, 'f1', ['rig-part'])
    expect(pixelAt(picture, 3, 2)).toBe(LIGHT)
    expect(pixelAt(picture, 2, 0)).toBe(RED)

    const back = await writeRigFolder(parsed, layer, ctx, { char: 'test', frameId: 'f1', moves })
    expect(back.parts).toEqual(PARTS)
    const original = rigJson()
    expect(back.rig).toEqual({ ...original, symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT } })
  })

  it('carries visible setup dither into its part and follows a cell transferred to another part', async () => {
    const ctx = { blobs: new BlobStore(await tempDir()) }
    const dither = new Set([3 * 6 + 3, 1])
    const { layer, moves } = await readRigFolder({ rig: rigJson(), parts: PARTS }, ctx, { layerId: 'rig', frameId: 'f1', dither })
    const doc: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT],
      frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer]
    }
    const marks = new Set<number>()
    await renderFrame(doc, ctx, 'f1', ['rig-part'], false, marks)
    expect(marks).toEqual(dither)
    const original = await writeRigFolder(doc, layer, ctx, { char: 'test', frameId: 'f1', moves })
    expect(original.parts.arm_near_up.dither).toEqual([[0, 1]])
    expect(original.parts.torso.dither).toEqual([[0, 0]])
    const changes = await moveCells(doc, ctx, layer.id, 'f1', 'arm_near_up', [{ x: 1, y: 0, from: 'torso' }])
    const moved = applyValueChange(doc, changes[0] as ValueChange, 'forward')
    const movedLayer = moved.layers[0]
    if (movedLayer.kind !== 'rig-part') throw new Error('missing rig')
    expect(movedLayer.shapes.find(({ id }) => id === 'torso.base')?.dither).toBeUndefined()
    expect(movedLayer.shapes.find(({ id }) => id === 'arm_near_up.base')?.dither).toEqual([{ x: 2, y: 3 }, { x: 0, y: 0 }])
    const transferred = new Set<number>()
    await renderFrame(moved, ctx, 'f1', ['rig-part'], false, transferred)
    expect(transferred).toEqual(dither)
  })

  it.skipIf(!pythonPath)('renders three 1× previews around the selected rotation using the setup shapes', async () => {
    const asset = await createAsset(await tempLibrary(), { kind: 'character', method: 'pixel', name: '시험' })
    const rig = { ...rigJson(), canvas: [12, 12] as [number, number] }
    const parts = { ...PARTS, arm_near_up: { ...PARTS.arm_near_up, rows: Array<string>(8).fill('33') } }
    const { layer } = await readRigFolder({ rig, parts }, asset, { layerId: 'rig', frameId: 'f1' })
    const doc: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION, width: 12, height: 12, palette: [DARK, RED, LIGHT],
      frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer]
    }
    const options = { resourceRoot: process.cwd(), pythonPath }
    const bone = 'arm_near_up'
    const degrees = [-15, 0, 15]
    const pose = (rot: Record<string, number>) => ({ rot, world: {}, move: {}, ik: {}, attach: {}, order: {} })
    const render = async (document: PixelDocument, rot: Record<string, number> | null) =>
      (await renderRigTurns(asset, doc, document, layer.id, options, { bone, degrees, pose: rot && pose(rot) })).map(decodePng)
    const setup = await render(doc, null)
    const motion = { ...doc, layers: [{ ...layer, frames: { f1: [] } }] }
    const posed = await render(motion, { [bone]: 15 })
    expect(setup.map(({ width, height }) => [width, height])).toEqual([[12, 12], [12, 12], [12, 12]])
    expect(setup[1].data).toEqual((await renderFrame(doc, asset, 'f1', ['rig-part'])).data)
    expect(setup[0].data).not.toEqual(setup[1].data)
    expect(setup[2].data).not.toEqual(setup[1].data)
    expect(posed[0].data).toEqual(setup[1].data)
    expect(posed[1].data).toEqual(setup[2].data)
  })

  it('fits joints and names turned shapes by angle', async () => {
    const ctx = { blobs: new BlobStore(await tempDir()) }
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, ctx, { layerId: 'rig', frameId: 'f1' })
    const skeleton = layer.skeleton!
    const moved = applyFit(skeleton, { pivots: { arm_near_up: [4, 2] }, ends: {}, tips: {} })
    expect(fitFromSkeleton(moved).pivots.arm_near_up).toEqual([4, 2])
    expect(() => applyFit(skeleton, { pivots: { tail: [0, 0] }, ends: {}, tips: {} })).toThrow('tail')
    expect(angleFromVariant('p035_1')).toBe(35.1)
    expect(angleFromVariant('n006_5')).toBe(-6.5)
    expect(angleFromVariant('base')).toBeNull()
    expect(variantForAngle(-6.5)).toBe('n006_5')
  })

  it('reads partrig data with ramps and writes it back for the builder', async () => {
    const ctx = { blobs: new BlobStore(await tempDir()) }
    let n = 0
    const read = await readPartrig(
      {
        parts: {
          char: 'golem',
          canvas: [6, 6],
          ground_y: 5,
          facing: 'right',
          symbols: { '.': 'transparent', '1': 'outline', '2': 'clay.0', '3': 'clay.1' },
          layers: [
            { layer: 2, part: 'arm', tile_size: [1, 2], parent: 'torso', attach: 'arm', base_variant: 'base', variants: ['base', 'p090_0'] },
            { layer: 1, part: 'torso', tile_size: [2, 2], parent: null, attach: null, kind: 'body', base_variant: 'base', variants: ['base'] }
          ]
        },
        variants: [
          { part: 'torso', variant: 'base', tile_size: [2, 2], ref: [0, 1], anchors: { arm: [1, 0] }, rows: ['12', '11'] },
          { part: 'arm', variant: 'base', tile_size: [1, 2], ref: [0, 0], anchors: {}, rows: ['3', '3'] },
          { part: 'arm', variant: 'p090_0', tile_size: [2, 1], ref: [0, 0], anchors: {}, rows: ['33'] }
        ],
        motions: [
          {
            tag: 'wave',
            direction: 'forward',
            repeat: 0,
            frames: [
              { label: 'wave:1', ms: 90, parts: [
                { part: 'torso', variant: 'base', z: 0, anchor: null, offset: [0, 0], pos: [1, 2] },
                { part: 'arm', variant: 'base', z: 0, anchor: 'torso.arm', offset: [0, 0], pos: [2, 2] }
              ] },
              { label: 'wave:2', ms: 120, parts: [
                { part: 'torso', variant: 'base', z: 0, anchor: null, offset: [0, 0], pos: [1, 2] },
                { part: 'arm', variant: 'p090_0', z: -1, anchor: 'torso.arm', offset: [1, 0], pos: [3, 2] }
              ] }
            ]
          }
        ],
        colors: { outline: DARK, ramps: { clay: [RED, LIGHT] }, material_order: ['clay'], parts: { torso: ['clay'], arm: ['clay'] } }
      },
      ctx,
      { layerId: 'rig', newFrameId: () => `c${++n}` }
    )
    expect(read.layer.parts.map((p) => p.id)).toEqual(['torso', 'arm'])
    expect(read.layer.parts[1]).toMatchObject({ anchor: { x: 2, y: 2 }, ramps: ['clay'] })
    expect(read.layer.shapes.find((s) => s.id === 'arm.p090_0')?.angle).toBe(90)
    expect(read.frames).toEqual([{ id: 'c1', durationMs: 90 }, { id: 'c2', durationMs: 120 }])
    expect(read.tags).toEqual([{ name: 'wave', from: 'c1', to: 'c2', direction: 'forward', repeat: 0 }])
    expect(read.ramps).toEqual([{ name: 'clay', colors: [RED, LIGHT] }])
    expect(read.layer.frames.c2[1]).toMatchObject({ shapeId: 'arm.p090_0', z: -1 })

    const doc: PixelDocument = {
      schemaVersion: PIXEL_SCHEMA_VERSION,
      width: 6,
      height: 6,
      palette: [DARK, RED, LIGHT],
      frames: read.frames,
      tags: read.tags,
      layers: [read.layer],
      ramps: read.ramps
    }
    const written = await writePartrig(doc, read.layer, ctx, { char: 'golem' })
    expect(written.parts.symbols).toEqual({ '.': 'transparent', '1': DARK, '2': 'clay.0', '3': 'clay.1' })
    expect(written.parts.layers.map((l) => [l.part, l.layer, l.attach, l.variants])).toEqual([
      ['torso', 1, null, ['base']],
      ['arm', 2, 'arm', ['base', 'p090_0']]
    ])
    expect(written.variants.find((v) => v.variant === 'p090_0')).toMatchObject({ rows: ['33'], angle: 90 })
    expect(written.variants.find((v) => v.part === 'torso')).toMatchObject({ rows: ['12', '11'], anchors: { arm: [1, 0] } })
    const setup = partrigSetup(read.layer, written.parts, 'setup')
    expect(setup.skeleton.bones).toMatchObject([{ id: 'torso', parent: null }, { id: 'arm', parent: 'torso' }])
    expect(setup.parts[1].anchor).toEqual({ x: 2, y: 2 })
    const plan = partrigMotionPlan(false, read.layer, setup.skeleton)
    expect(plan.loop).toBe(false)
    // The turned variant is the arm's turn, so its bone stands where the cut draws it and a further turn starts there.
    expect(plan.poses[1]).toMatchObject({ rot: { arm: 90 }, move: { arm: { x: 1, y: 0 } }, order: { arm: -1 } })
    expect(plan.poses[1].attach).toEqual({})
  })

  it('resolves partrig copies whose remap names a symbol, a meaning or a colour, and says what is missing in words', () => {
    const symbols = { '.': 'transparent', '1': 'outline', '2': 'clay.0', '3': 'clay.1' }
    const variants = [
      { part: 'arm', variant: 'p090_0', tile_size: [1, 2] as [number, number], from: 'base', remap: [{ from: '3', to: 'clay.0' }] },
      { part: 'arm', variant: 'base', tile_size: [1, 2] as [number, number], ref: [0, 0] as [number, number], rows: ['3', '1'] },
      { part: 'arm', variant: 'p180_0', tile_size: [1, 2] as [number, number], from: 'p090_0', remap: [{ from: RED, to: '1' }] }
    ]
    const resolved = resolveCopies(variants, symbols, { '1': DARK, '2': RED, '3': LIGHT })
    expect(resolved.map((v) => [v.variant, v.rows])).toEqual([['p090_0', ['2', '1']], ['base', ['3', '1']], ['p180_0', ['1', '1']]])
    expect(() => resolveCopies([variants[1], { part: 'arm', variant: 'bad', tile_size: [1, 2] as [number, number], from: 'base', remap: [{ from: '9', to: '1' }] }], symbols))
      .toThrow('의 모양 bad: 색 바꾸기 9 → 1의 9가 parts.json 기호 표에 없습니다')
  })

  it('reads an old partrig motion without direction and repeat as forward and looping', async () => {
    const ctx = { blobs: new BlobStore(await tempDir()) }
    const read = await readPartrig(
      {
        parts: {
          char: 'blob', canvas: [2, 2], ground_y: 1, facing: 'right', symbols: { '.': 'transparent', '1': '#101010' },
          layers: [{ layer: 1, part: 'torso', tile_size: [1, 1], parent: null, attach: null, kind: 'body', base_variant: 'base', variants: ['base'] }]
        },
        variants: [{ part: 'torso', variant: 'base', tile_size: [1, 1], ref: [0, 0], anchors: {}, rows: ['1'] }],
        motions: [{ tag: 'idle', frames: [{ label: 'idle:1', ms: 100, parts: [{ part: 'torso', variant: 'base', z: 0, anchor: null, offset: [0, 0], pos: [0, 1] }] }] }],
        colors: null
      },
      ctx,
      { layerId: 'rig', newFrameId: () => 'c1' }
    )
    expect(read.tags).toEqual([{ name: 'idle', from: 'c1', to: 'c1', direction: 'forward', repeat: 0 }])
  })

  it('replays turned partrig parents so every bone stands on the drawn pivot', () => {
    // The replay reads only pivots, anchors and angles; no picture is needed.
    const shape = (id: string, pivot: Point, anchors: Record<string, Point>, angle: number | null): RigShape =>
      ({ id, partId: id.split('.')[0], name: id.split('.')[1], image: { hash: 'none', ext: 'png' }, pivot, anchors, angle })
    const layer: RigPartLayer = {
      id: 'rig', name: '부위', visible: true, kind: 'rig-part',
      parts: [
        { id: 'torso', name: '몸통', parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, baseShape: 'torso.base' },
        { id: 'arm', name: '팔', parent: 'torso', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, baseShape: 'arm.base' },
        { id: 'hand', name: '손', parent: 'arm', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, baseShape: 'hand.base' }
      ],
      shapes: [
        shape('torso.base', { x: 0, y: 1 }, { arm: { x: 1, y: 0 } }, null),
        shape('torso.p090_0', { x: 1, y: 1 }, { arm: { x: 0, y: 0 } }, 90),
        shape('arm.base', { x: 0, y: 0 }, { hand: { x: 0, y: 2 } }, null),
        shape('arm.n030_0', { x: 0, y: 0 }, { hand: { x: -1, y: 2 } }, -30),
        shape('hand.base', { x: 0, y: 0 }, {}, null)
      ],
      frames: {
        rest: [
          { partId: 'torso', shapeId: 'torso.base', x: 4, y: 4, z: 0, swap: {} },
          { partId: 'arm', shapeId: 'arm.base', x: 5, y: 4, z: 0, swap: {}, offset: { x: 0, y: 0 } },
          { partId: 'hand', shapeId: 'hand.base', x: 5, y: 6, z: 0, swap: {}, offset: { x: 0, y: 0 } }
        ],
        turned: [
          { partId: 'torso', shapeId: 'torso.p090_0', x: 4, y: 4, z: 0, swap: {} },
          { partId: 'arm', shapeId: 'arm.n030_0', x: 4, y: 4, z: 0, swap: {}, offset: { x: 0, y: 0 } },
          { partId: 'hand', shapeId: 'hand.base', x: 3, y: 6, z: 0, swap: {}, offset: { x: 0, y: 0 } }
        ]
      }
    }
    const header = { char: 'c', canvas: [12, 12], ground_y: 11, facing: 'right', symbols: {}, layers: [] } as unknown as Parameters<typeof partrigSetup>[1]
    const { skeleton } = partrigSetup(layer, header, 'setup')
    const plan = partrigMotionPlan(true, layer, skeleton)
    expect(plan.poses[1]).toMatchObject({ rot: { torso: 90, arm: -120, hand: 30 }, attach: {} })
    // rig2d.solve: a child stands at its parent's pivot plus the setup distance turned by the parent's angle, plus move.
    const turn = (v: Point, deg: number): Point => {
      const c = Math.cos((deg * Math.PI) / 180), s = Math.sin((deg * Math.PI) / 180)
      return { x: v.x * c + v.y * s, y: -v.x * s + v.y * c }
    }
    const rest = new Map(skeleton.bones.map((b) => [b.id, b.pivot]))
    for (const [cut, pose] of Object.values(layer.frames).map((list, i) => [list, plan.poses[i]] as const)) {
      const solved = new Map<string, { at: Point; angle: number }>()
      for (const b of skeleton.bones) {
        const move = pose.move[b.id] ?? { x: 0, y: 0 }
        const parent = b.parent ? solved.get(b.parent)! : null
        const gap = parent ? turn({ x: b.pivot.x - rest.get(b.parent!)!.x, y: b.pivot.y - rest.get(b.parent!)!.y }, parent.angle) : { x: 0, y: 0 }
        const at = parent ? { x: parent.at.x + gap.x + move.x, y: parent.at.y + gap.y + move.y } : { x: b.pivot.x + move.x, y: b.pivot.y + move.y }
        solved.set(b.id, { at, angle: (parent?.angle ?? 0) + (pose.rot[b.id] ?? 0) })
      }
      for (const p of cut) {
        const pivot = layer.shapes.find((s) => s.id === p.shapeId)!.pivot!
        const bone = solved.get(p.partId)!.at
        expect([p.partId, Math.round(bone.x), Math.round(bone.y)]).toEqual([p.partId, p.x + pivot.x, p.y + pivot.y])
      }
    }
  })

  it('reads schema 2 and keeps old edit hashes valid', () => {
    const v2 = { schemaVersion: 2, width: 1, height: 1, palette: [DARK], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [] }
    const doc = parsePixelDocument(v2)
    expect(doc.schemaVersion).toBe(3)
    expect(pixelMethod.legacyDocumentHashes?.(doc)).toContain(hashJson(v2))
  })
})

describe('rig edits', () => {
  async function setup() {
    const ctx = { blobs: new BlobStore(await tempDir()) }
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, ctx, { layerId: 'rig', frameId: 'f1' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }], tags: [], layers: [layer] }
    return { ctx, doc }
  }
  const apply = (doc: PixelDocument, changes: EditChange[]): PixelDocument => changes.reduce((d, c) => applyValueChange(d, c as ValueChange, 'forward'), doc)

  it('W70b 리뷰2 2: the joined point on a replayed motion keeps the drawings and turns the shape about the new cell', async () => {
    const { doc } = await setup()
    const layer = doc.layers[0] as RigPartLayer
    const neutral: RigPose = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
    const withFollow = {
      ...layer, frames: { ...layer.frames, f2: layer.frames.f1.map((p) => (p.partId === 'arm_near_up' ? { ...p, offset: { x: 0, y: 0 } } : p)) },
      poses: { f1: neutral, f2: neutral }
    }
    const start = { ...doc, layers: [withFollow] }
    const armOf = (l: RigPartLayer) => l.parts.find((p) => p.id === 'arm_near_up')!
    expect(armOf(withFollow).pivot).toEqual(armOf(withFollow).anchor)
    const at = armOf(withFollow).anchor
    const changes = setPartJoinedPoint(start, 'rig', 'arm_near_up', { before: at, after: { x: at.x, y: at.y + 1 }, keepDrawn: true })
    expect(changes).toHaveLength(1)
    const rig = apply(start, changes).layers[0] as RigPartLayer
    expect([armOf(rig).anchor, armOf(rig).pivot]).toEqual([{ x: at.x, y: at.y + 1 }, { x: at.x, y: at.y + 1 }])
    // The drawings stay where they were in every cut.
    expect(rig.frames).toEqual(withFollow.frames)
    // The parent's hang cell and the arm's own turning cell both moved one row: the place it follows is unchanged.
    const armShape = (l: RigPartLayer) => l.shapes.find((s) => s.id === 'arm_near_up.base')!
    const torsoShape = (l: RigPartLayer) => l.shapes.find((s) => s.id === 'torso.base')!
    expect(armShape(rig).pivot).toEqual({ x: armShape(withFollow).pivot!.x, y: armShape(withFollow).pivot!.y + 1 })
    expect(torsoShape(rig).anchors?.arm_near_up).toEqual({ x: torsoShape(withFollow).anchors!.arm_near_up.x, y: torsoShape(withFollow).anchors!.arm_near_up.y + 1 })
    const torso = rig.frames.f2.find((p) => p.partId === 'torso')!
    const arm = rig.frames.f2.find((p) => p.partId === 'arm_near_up')!
    expect(torso.x + torsoShape(rig).anchors!.arm_near_up.x - armShape(rig).pivot!.x + arm.offset!.x).toBe(arm.x)
    expect(torso.y + torsoShape(rig).anchors!.arm_near_up.y - armShape(rig).pivot!.y + arm.offset!.y).toBe(arm.y)
    // One edit: taking it back gives the layer as it was.
    expect(changes.reduceRight((d, c) => applyValueChange(d, c as ValueChange, 'backward'), apply(start, changes))).toEqual(start)
  })

  it('moves an anchor by moving the parent shape anchors and recomputing following places', async () => {
    const { doc } = await setup()
    const layer = doc.layers[0] as RigPartLayer
    const neutral: RigPose = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
    const withFollow = {
      ...layer, frames: { ...layer.frames, f2: layer.frames.f1.map((p) => (p.partId === 'arm_near_up' ? { ...p, offset: { x: 0, y: 0 } } : p)) },
      poses: { f1: { ...neutral, fixedParts: ['arm_near_up'] }, f2: neutral }
    }
    const start = { ...doc, layers: [withFollow] }
    const after = apply(start, setPartPoint(start, 'rig', 'arm_near_up', 'anchor', { before: { x: 3, y: 2 }, after: { x: 3, y: 3 } }))
    const rig = after.layers[0] as RigPartLayer
    expect(rig.shapes.find((s) => s.id === 'torso.base')?.anchors?.arm_near_up).toEqual({ x: 2, y: 3 })
    expect(rig.frames.f2.find((p) => p.partId === 'arm_near_up')).toMatchObject({ x: 3, y: 3 })
    expect(rig.frames.f1.find((p) => p.partId === 'arm_near_up')).toMatchObject({ x: 3, y: 2 })
    expect(() => setPartPoint(start, 'rig', 'arm_near_up', 'anchor', { before: { x: 0, y: 0 }, after: { x: 1, y: 1 } })).toThrow('before')
    // The arm hangs one cell lower in the cut that follows its parent: it turns about the moved cell, and so does its bone.
    const arm = rig.parts.find((p) => p.id === 'arm_near_up')!
    const was = layer.parts.find((p) => p.id === 'arm_near_up')!
    expect(arm).toMatchObject({ anchor: { x: 3, y: 3 }, pivot: { x: was.pivot.x, y: was.pivot.y + 1 } })
    const bone = (l: RigPartLayer, id: string) => l.skeleton!.bones.find((b) => b.id === id)!.pivot
    expect(bone(rig, arm.joint!)).toEqual({ x: bone(layer, arm.joint!).x, y: bone(layer, arm.joint!).y + 1 })
    expect(rig.parts.find((p) => p.id === 'torso')?.pivot).toEqual(layer.parts.find((p) => p.id === 'torso')?.pivot)
    // A rebuild keeps each cut as shown: the arm placed on the canvas in f1 stays, the following arm in f2 moves down.
    const cellOf = (l: RigPartLayer, cut: string) => solvedCell(solveSkeleton(l.skeleton!, l.poses![cut]).get(arm.joint!)!)
    expect(rig.poses!.f1.move[arm.joint!]).toEqual({ x: 0, y: -1 })
    expect(cellOf(rig, 'f1')).toEqual(cellOf(withFollow, 'f1'))
    expect(cellOf(rig, 'f2')).toEqual({ x: cellOf(withFollow, 'f2').x, y: cellOf(withFollow, 'f2').y + 1 })
    expect(rig.poses!.f2.move).toEqual({})
    // A setup cut places every part on the canvas: only the hang point changes there.
    const still = (apply(doc, setPartPoint(doc, 'rig', 'arm_near_up', 'anchor', { before: { x: 3, y: 2 }, after: { x: 3, y: 3 } })).layers[0] as RigPartLayer)
    expect(still.parts.find((p) => p.id === 'arm_near_up')?.pivot).toEqual(was.pivot)
    expect(bone(still, arm.joint!)).toEqual(bone(layer, arm.joint!))
  })

  it('paints only hidden cells of a setup shape and refuses moves that change the composite', async () => {
    const base = await setup()
    const ctx = base.ctx
    const rigLayer = base.doc.layers[0] as RigPartLayer
    // The arm moved one cell left covers torso canvas (2, 2) = torso shape (1, 2); (0, 2) stays visible.
    const doc = { ...base.doc, layers: [{ ...rigLayer, frames: { f1: rigLayer.frames.f1.map((p) => (p.partId === 'arm_near_up' ? { ...p, x: 2 } : p)) } }] }
    const ok = await paintShape(doc, ctx, 'rig', 'torso.base', [{ x: 1, y: 2, before: DARK, after: RED }], { mode: 'setup' })
    expect(ok).toHaveLength(1)
    await expect(paintShape(doc, ctx, 'rig', 'torso.base', [{ x: 0, y: 2, before: DARK, after: RED }], { mode: 'setup' })).rejects.toThrow('보이는 칸')
    // W70b 20번: the refusal names the cell as the picture (and the cell readout) does, not inside the shape.
    const torso = (doc.layers[0] as RigPartLayer).frames.f1.find((p) => p.shapeId === 'torso.base')!
    await expect(paintShape(doc, ctx, 'rig', 'torso.base', [{ x: 0, y: 2, before: DARK, after: RED }], { mode: 'setup' }))
      .rejects.toThrow(`픽셀 (${torso.x}, ${2 + torso.y})`)
    const moved = apply(doc, await moveCells(doc, ctx, 'rig', 'f1', 'arm_near_up', [{ x: 1, y: 3, from: 'torso' }]))
    expect((moved.layers[0] as RigPartLayer).moves?.at(-1)).toEqual({ part: 'arm_near_up', cells: [[1, 3]] })
  })

  it('rebuilds cuts, reusing shapes of the same angle and never replacing touched ones', async () => {
    const { ctx, doc } = await setup()
    const layer = doc.layers[0] as RigPartLayer
    const touched: RigShape = { ...layer.shapes[1], id: 'arm_near_up.p090_0', name: 'p090_0', angle: 90, touched: true }
    const start = { ...doc, layers: [{ ...layer, shapes: [...layer.shapes, touched] }] }
    const pose = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
    const changes = await rebuildCuts(start, ctx, {
      layerId: 'rig',
      cuts: ['f2'],
      plan: { poses: [pose, { ...pose, rot: { arm_near_up: 90 } }], cuts: [{}, {}], loop: false, ground: 'floor', travel: 0, hit: null },
      built: {
        parts: { char: 'test', canvas: [6, 6], ground_y: 5, facing: 'right', symbols: { '.': 'transparent', '1': DARK, '2': RED, '3': LIGHT }, layers: [] },
        variants: [
          { part: 'arm_near_up', variant: 'p090_0', tile_size: [2, 1], ref: [0, 0], anchors: {}, rows: ['22'], angle: 90 },
          { part: 'torso', variant: 'p010_0', tile_size: [1, 1], ref: [0, 0], anchors: {}, rows: ['1'], angle: 10 }
        ],
        motion: { tag: 'm', direction: 'forward', repeat: 0, frames: [{ label: 'f2', ms: 100, parts: [
          { part: 'torso', variant: 'p010_0', z: 0, anchor: null, offset: [0, 0], pos: [1, 0] },
          { part: 'arm_near_up', variant: 'p090_0', z: 0, anchor: 'torso.arm_near_up', offset: [0, 0], pos: [3, 2] }
        ] }] }
      }
    })
    const rig = apply(start, changes).layers[0] as RigPartLayer
    expect(rig.shapes.find((s) => s.id === 'arm_near_up.p090_0')).toEqual(touched)
    expect(rig.shapes.find((s) => s.id === 'torso.p010_0')?.angle).toBe(10)
    expect(rig.frames.f2.map((p) => p.shapeId)).toEqual(['torso.p010_0', 'arm_near_up.p090_0'])
    expect(rig.poses?.f2.rot).toEqual({ arm_near_up: 90 })
    expect(rig.frames.f1).toEqual(layer.frames.f1)
    const scope = rigScope(start, apply(start, changes))
    expect([...scope.cuts]).toEqual(['f2'])
    expect(scopeProblem(start, scope, { cuts: ['f1'] })).toContain('범위 밖 컷 2')
  })
})
