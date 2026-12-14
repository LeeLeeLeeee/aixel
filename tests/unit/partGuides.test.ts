import { describe, expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { applyValueChange } from '../../src/core/edits'
import { hasSchema3Fields, parsePixelDocument, type PixelDocument, type RigPartLayer } from '../../src/core/methods/pixel/document'
import { guideChanges, partGuideHash } from '../../src/core/methods/pixel/guideEdits'
import { documentHash, StageStore } from '../../src/core/stage'
import seal from '../../src/shared/bodies/examples/seal.json'
import { bodyPlanFor, readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import type { MannequinTemplate } from '../../src/shared/mannequin'
import {
  buildGuideCutInput, guideChoices, guideSpans, hiddenGuideSpans, partsAllowedByGuides,
  type GuideShape, type PartGuideEdit, type PartGuides
} from '../../src/shared/partGuides'
import { tempLibrary } from './helpers'

const circle: GuideShape = { kind: 'circle', center: { x: 1, y: 1 }, radius: 1 }
const rect: GuideShape = { kind: 'rect', center: { x: 2, y: 1 }, width: 2, height: 0.5 }
const guides: PartGuides = {
  v: 1, touch: { assetId: 'asset', stageId: '04-touch', version: 2, hash: 'touch-hash' },
  width: 4, height: 3, bodyPlan: null, direction: 'se',
  groups: [{ id: 'arm', parts: ['arm'], shapes: [circle, rect] }]
}

const origin = { x: 0, y: 0 }
const part = (id: string, parent: string | null = null) => ({ id, name: id, parent, anchor: origin, pivot: origin })
const layer: RigPartLayer = {
  id: 'rig', name: '리그', visible: true, kind: 'rig-part',
  parts: [part('torso'), part('arm', 'torso')], shapes: [], frames: {}
}
const oldDoc: PixelDocument = {
  schemaVersion: 3, width: 4, height: 3, palette: [], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer]
}
const withGuides = (value: unknown) => ({ ...oldDoc, layers: [{ ...layer, guides: value }] })

describe('part guides', () => {
  it('uses inclusive cell centers and clips the union to the canvas', () => {
    expect(guideSpans([circle, rect, circle], 4, 3)).toEqual([[0, 1, 1], [1, 0, 3], [2, 1, 1]])
    expect(guideSpans([{ ...circle, center: { x: -0.5, y: 0 }, radius: 1.5 }], 2, 2)).toEqual([[0, 0, 1], [1, 0, 0]])
    expect(guideSpans([{ ...circle, center: { x: -3, y: -3 } }], 4, 3)).toEqual([])
    expect(guideSpans([{ ...rect, center: { x: 1.5, y: 1 }, width: 0.5 }], 4, 3)).toEqual([])
  })

  it('rasterizes the finite capsule including its round caps and degenerate circle', () => {
    const capsule: GuideShape = { kind: 'capsule', from: { x: 1, y: 1 }, to: { x: 3, y: 2 }, thickness: 2 }
    expect(guideSpans([capsule], 5, 4)).toEqual([[0, 1, 1], [1, 0, 3], [2, 1, 4], [3, 3, 3]])
    expect(guideSpans([{ ...capsule, to: capsule.from }], 4, 3)).toEqual(guideSpans([circle], 4, 3))
  })

  it('serializes the Python contract and applies guide bounds without excluding unguarded parts', () => {
    const value: PartGuides = { ...guides, groups: [{ ...guides.groups[0], parts: ['hand', 'arm'] }] }
    const slots = ['arm', 'hand', 'torso']
    const input = buildGuideCutInput(value, slots)!
    expect(input).toEqual({
      v: 1, width: 4, height: 3, groups: [{ id: 'arm', parts: ['arm', 'hand'], spans: [[0, 1, 1], [1, 0, 3], [2, 1, 1]] }]
    })
    expect(buildGuideCutInput(undefined, slots)).toBeUndefined()
    expect(() => buildGuideCutInput(value, ['arm', 'torso'])).toThrow('hand')
    expect(partsAllowedByGuides(input, slots, 1, 0)).toEqual(slots)
    expect(partsAllowedByGuides(input, slots, 0, 0)).toEqual(['torso'])
    expect(partsAllowedByGuides(input, ['arm', 'hand'], 0, 0)).toEqual([])
  })

  it('intersects a guarded part with actual ink in front and preserves holes', () => {
    const slots = ['behind', 'arm', 'torso', 'head']
    const input = buildGuideCutInput(guides, slots)
    const ink = (id: string, x: number, y: number) => id === 'behind' || (id === 'torso' && y === 1 && x !== 1) || (id === 'head' && x === 0)
    expect(hiddenGuideSpans(input, slots, 'arm', ink)).toEqual([[1, 0, 0], [1, 2, 3]])
    expect(hiddenGuideSpans(input, slots, 'torso', ink)).toBeUndefined()
    expect(hiddenGuideSpans(input, [...slots].reverse(), 'arm', (id) => id === 'torso')).toEqual([])
  })

  it('normalizes hash inputs and respects semantic geometry, context and slot order', () => {
    const other = { id: 'body', parts: ['torso', 'head'], shapes: [rect] }
    const a = { ...guides, groups: [...guides.groups, other] }
    const b = { ...guides, zoom: 10, selected: 'arm', groups: [
      { ...other, parts: ['head', 'torso'] }, { ...guides.groups[0], shapes: [rect, circle] }
    ] }
    const slots = ['torso', 'arm', 'head']
    expect(partGuideHash(a, slots)).toBe(partGuideHash(b, slots))
    expect(partGuideHash(a, slots)).not.toBe(partGuideHash(a, [...slots].reverse()))
    expect(partGuideHash(a, slots)).not.toBe(partGuideHash({ ...a, direction: 's' }, slots))
    expect(partGuideHash(a, slots)).not.toBe(partGuideHash({ ...a, touch: { ...a.touch, version: 3 } }, slots))
    expect(partGuideHash(a, slots)).not.toBe(partGuideHash({ ...a, groups: [other] }, slots))
    expect(partGuideHash(undefined, slots)).toBeNull()
  })

  it.each([
    ['humanoid', 'arm_l', ['arm_l_up', 'arm_l_lo', 'hand_l']],
    ['quadruped', 'fl_l', ['fl_l_up', 'fl_l_lo', 'fl_l_foot']],
    ['quadruped', 'fl_r', ['fl_r_up', 'fl_r_lo', 'fl_r_foot']],
    ['quadruped', 'hl_l', ['hl_l_thigh', 'hl_l_shin', 'hl_l_foot']]
  ] as const)('expands %s v1 %s to actual slots including the end', (id, chain, members) => {
    const plan = bodyPlanFor({ template: id, templateVersion: 1 })
    expect(plan.chainKinds).toBeUndefined()
    const parts = [...new Set(plan.parts.map(({ id }) => plan.slots[id] ?? id))].map((id) => part(id))
    parts.push(part('weapon_l'), part('fx.spark'))
    const choices = guideChoices({ parts }, plan)
    expect(choices.groups.find(({ id }) => id === chain)?.parts).toEqual(members)
    expect(choices.singles.flatMap(({ parts }) => parts)).not.toContain('weapon_l')
    expect(choices.singles.flatMap(({ parts }) => parts)).not.toContain('fx.spark')
  })

  it('falls back to a legacy IK and part tree, preserving merged slot IDs', () => {
    const parts = [part('upper'), part('lower', 'upper'), part('hand', 'lower'), { ...part('wand', 'hand'), role: 'equip' as const }]
    const choices = guideChoices({
      parts, skeleton: {
        body: 'biped', groundY: 0, height: 1, tips: {}, rest: null,
        bones: [
          { id: 'elbow_a', parent: null, pivot: origin, radius: 1, partId: 'upper' },
          { id: 'elbow_b', parent: 'elbow_a', pivot: origin, radius: 1, partId: 'lower' }
        ],
        ik: { arm_l: { bones: ['elbow_a', 'elbow_b'], end: origin, bend: 1 } }
      }
    })
    expect(choices.groups).toEqual([{ id: 'arm_l', label: '왼 팔', parts: ['upper', 'lower', 'hand'] }])
  })

  it('keeps the forearm when a hidden effect slot shares its bone', () => {
    const plan = bodyPlanFor({ template: 'humanoid', templateVersion: 1 })
    const parts = [part('arm_l_up'), part('arm_l_lo', 'arm_l_up'), part('hand_l', 'arm_l_lo'), part('spark')]
    const choices = guideChoices({
      parts, skeleton: {
        body: 'biped', groundY: 0, height: 1, tips: {}, rest: null, ik: {},
        bones: [{ id: 'arm_l_lo', parent: null, pivot: origin, radius: 1, partId: 'arm_l_lo' }],
        slots: [
          { id: 'arm_l_lo', bone: 'arm_l_lo', bones: ['arm_l_lo'], shown: true },
          { id: 'spark', bone: 'arm_l_lo', bones: ['arm_l_lo'], shown: false, fx: true }
        ]
      }
    }, plan)
    expect(choices.groups.find(({ id }) => id === 'arm_l')?.parts).toEqual(['arm_l_up', 'arm_l_lo', 'hand_l'])
    expect(choices.singles.map(({ id }) => id)).not.toContain('spark')
  })

  it('finds a legacy hand in the part tree when the lower bone has an equipment child', () => {
    const parts: RigPartLayer['parts'] = [
      part('upper'), part('lower', 'upper'), part('hand', 'lower'), { ...part('held', 'lower'), role: 'equip' }
    ]
    const choices = guideChoices({
      parts, skeleton: {
        body: 'biped', groundY: 0, height: 1, tips: {}, rest: null,
        bones: [
          { id: 'upper_joint', parent: null, pivot: origin, radius: 1, partId: 'upper' },
          { id: 'lower_joint', parent: 'upper_joint', pivot: origin, radius: 1, partId: 'lower' },
          { id: 'held_joint', parent: 'lower_joint', pivot: origin, radius: 0, partId: 'held' }
        ],
        ik: { arm_l: { bones: ['upper_joint', 'lower_joint'], end: origin, bend: 1 } }
      }
    })
    expect(choices.groups.find(({ id }) => id === 'arm_l')?.parts).toEqual(['upper', 'lower', 'hand'])
  })

  it('excludes legacy sword and blade parts from both choices and guide validation', () => {
    const parts: RigPartLayer['parts'] = [
      part('upper'), part('lower', 'upper'), part('hand', 'lower'),
      part('sword', 'lower'), { ...part('blade', 'lower'), role: 'body' }
    ]
    const rig: RigPartLayer = {
      ...layer, parts, skeleton: {
        body: 'biped', groundY: 0, height: 1, tips: {}, rest: null,
        bones: parts.map(({ id, parent }) => ({ id, parent, pivot: origin, radius: 1, partId: id })),
        ik: { arm_l: { bones: ['upper', 'lower'], end: origin, bend: 1 } }
      }
    }
    const choices = guideChoices(rig)
    expect(choices.singles.map(({ id }) => id)).toEqual(['upper', 'lower', 'hand'])
    expect(choices.groups.find(({ id }) => id === 'arm_l')?.parts).toEqual(['upper', 'lower', 'hand'])
    for (const id of ['sword', 'blade']) {
      const value = { ...guides, groups: [{ ...guides.groups[0], parts: [id] }] }
      expect(() => parsePixelDocument({ ...oldDoc, layers: [{ ...rig, guides: value }] })).toThrow(id)
      expect(() => guideChanges({ ...oldDoc, layers: [rig] }, rig.id, {
        kind: 'addGroup', id: 'arm', parts: [id], context: guides
      })).toThrow(id)
    }
  })

  it('uses the body plan before names and the explicit part role before the plan', () => {
    const plan = bodyPlanFor({ template: 'humanoid', templateVersion: 1 })
    const bladePlan: MannequinTemplate = {
      ...plan, id: 'guides-blade',
      parts: plan.parts.map((p) => ({
        ...p, id: p.id === 'arm_l_lo' ? 'blade' : p.id, parent: p.parent === 'arm_l_lo' ? 'blade' : p.parent
      })),
      chains: { ...plan.chains, arm_l: ['arm_l_up', 'blade'] }
    }
    registerBodyPlans([bladePlan])
    const upper = part('arm_l_up')
    const lower = part('blade', upper.id)
    const hand = part('hand_l', lower.id)
    const members = ['arm_l_up', 'blade', 'hand_l']
    const value = {
      ...guides, bodyPlan: { template: bladePlan.id, templateVersion: bladePlan.version },
      groups: [{ ...guides.groups[0], parts: members }]
    }
    const doc = parsePixelDocument({ ...oldDoc, layers: [{ ...layer, parts: [upper, lower, hand], guides: value }] })
    const rig = doc.layers[0] as RigPartLayer
    expect(rig.guides).toEqual(value)
    expect(guideChoices(rig).groups.find(({ id }) => id === 'arm_l')?.parts).toEqual(members)
    expect(guideChoices({ parts: [upper, { ...lower, role: 'equip' }, hand] }, bladePlan).singles.map(({ id }) => id))
      .toEqual(['arm_l_up', 'hand_l'])
  })

  it('uses the existing body-plan name for the seal flipper chain', () => {
    const plan = readBodyPlan(seal, '물개')
    const parts = [part('flip_l_up'), part('flip_l_lo', 'flip_l_up')]
    expect(guideChoices({ parts }, plan).groups).toContainEqual({
      id: 'flip_l', label: '왼 앞 지느러미', parts: ['flip_l_up', 'flip_l_lo']
    })
  })

  it('deduplicates merged slots and traverses a limb joint without a part', () => {
    const plan = bodyPlanFor({ template: 'quadruped', templateVersion: 1 })
    const parts = [part('front_l'), part('fl_l_foot', 'front_l'), part('hl_l_thigh'), part('hl_l_shin'), part('hl_l_foot')]
    const pivot = { x: 0, y: 0 }
    const choices = guideChoices({
      parts, skeleton: {
        body: 'quadruped', groundY: 0, height: 1, tips: {}, rest: null, ik: {},
        slots: [{ id: 'front_l', shown: true, bone: 'fl_l_up', bones: ['fl_l_up', 'fl_l_lo'] }],
        bones: [{ id: 'fl_l_up', parent: null, pivot, radius: 1, partId: 'front_l' }]
      }
    }, { ...plan, parts: plan.parts.map((part) => part.id === 'hl_l_foot' ? { ...part, parent: 'hl_l_meta' } : part)
      .concat({ ...plan.parts.find(({ id }) => id === 'hl_l_shin')!, id: 'hl_l_meta', parent: 'hl_l_shin' }) })
    expect(choices.groups.find(({ id }) => id === 'fl_l')?.parts).toEqual(['front_l', 'fl_l_foot'])
    expect(choices.groups.find(({ id }) => id === 'hl_l')?.parts).toEqual(['hl_l_thigh', 'hl_l_shin', 'hl_l_foot'])
  })

  it('preserves old JSON and its hash and round-trips schema 8 only with guides', () => {
    const old = parsePixelDocument(oldDoc)
    expect(JSON.stringify(old)).toBe(JSON.stringify(oldDoc))
    expect(documentHash(old)).toBe('5703ee12c1634e5fd49b8e3154ca66cf09657b3913245ef22ddd0f080b7085e3')
    expect(hasSchema3Fields(old)).toBe(false)
    const doc = parsePixelDocument(withGuides(guides))
    expect(doc.schemaVersion).toBe(8)
    expect(hasSchema3Fields(doc)).toBe(true)
    expect(parsePixelDocument(JSON.parse(JSON.stringify(doc)))).toEqual(doc)
    expect(parsePixelDocument({ ...withGuides({ ...guides, groups: [] }), schemaVersion: 8 })).toEqual(old)
  })

  it('rejects invalid context, duplicate IDs or parts, and malformed shapes', () => {
    expect(() => parsePixelDocument(withGuides({ ...guides, width: 2 }))).toThrow('크기')
    expect(() => parsePixelDocument(withGuides({ ...guides, v: 2 }))).toThrow('형식')
    expect(() => parsePixelDocument(withGuides({ ...guides, touch: { ...guides.touch, stageId: '06-parts' } }))).toThrow('손질')
    expect(() => parsePixelDocument(withGuides({ ...guides, groups: [...guides.groups, { ...guides.groups[0], parts: ['torso'] }] }))).toThrow('겹칩니다')
    expect(() => parsePixelDocument(withGuides({ ...guides, groups: [...guides.groups, { ...guides.groups[0], id: 'new' }] }))).toThrow('겹칩니다')
    expect(() => parsePixelDocument(withGuides({ ...guides, groups: [{ ...guides.groups[0], parts: ['arm', 'arm'] }] }))).toThrow('겹칩니다')
    expect(() => parsePixelDocument(withGuides({ ...guides, groups: [{ ...guides.groups[0], parts: ['unknown'] }] }))).toThrow('unknown')
    expect(() => parsePixelDocument(withGuides({ ...guides, groups: [{ ...guides.groups[0], shapes: [{ ...circle, radius: 0.75 }] }] }))).toThrow('반 픽셀')
  })

  it('builds one reversible value change per operation and drops the final guides key', async () => {
    const stage = new StageStore<PixelDocument>(await createAsset(await tempLibrary(), { kind: 'character', method: 'pixel', name: '울타리' }), '06-parts')
    await stage.createDraft(oldDoc, 'human')
    const { v: _version, groups: _groups, ...context } = guides
    const edits: PartGuideEdit[] = [
      { kind: 'addGroup', id: 'a', parts: ['torso'], context },
      { kind: 'addShape', id: 'a', shape: circle },
      { kind: 'moveShape', id: 'a', index: 0, delta: { x: 0.5, y: -0.5 } },
      { kind: 'resizeShape', id: 'a', index: 0, shape: { ...circle, center: { x: 1.5, y: 0.5 }, radius: 1.5 } },
      { kind: 'setParts', id: 'a', parts: ['torso', 'arm'] },
      { kind: 'splitGroup', id: 'a', newId: 'b', parts: ['arm'] },
      { kind: 'deleteShape', id: 'b', index: 0 },
      { kind: 'deleteGroup', id: 'b' },
      { kind: 'deleteGroup', id: 'a' }
    ]
    const snapshots = [oldDoc]
    for (const edit of edits) {
      const before = (await stage.readDraft()).document
      const changes = guideChanges(before, 'rig', edit)
      expect(changes).toHaveLength(1)
      const next = applyValueChange(before, changes[0], 'forward')
      expect(parsePixelDocument(applyValueChange(next, changes[0], 'backward'))).toEqual(before)
      await stage.saveEdit({ author: 'human', baseHash: documentHash(before), changes })
      snapshots.push((await stage.readDraft()).document)
    }
    expect(snapshots[3].layers[0]).toMatchObject({ guides: { groups: [{ shapes: [{ center: { x: 1.5, y: 0.5 } }] }] } })
    expect(snapshots[6].layers[0]).toMatchObject({ guides: { groups: [
      { id: 'a', parts: ['torso'], shapes: [{ radius: 1.5 }] },
      { id: 'b', parts: ['arm'], shapes: [{ radius: 1.5 }] }
    ] } })
    expect(snapshots[7].layers[0]).toMatchObject({ guides: { groups: [{ id: 'a' }, { id: 'b', shapes: [] }] } })
    expect(snapshots.at(-1)).toEqual(oldDoc)
    for (let i = edits.length - 1; i >= 0; i--) {
      await stage.undo()
      expect((await stage.readDraft()).document).toEqual(snapshots[i])
    }
    for (const snapshot of snapshots.slice(1)) {
      await stage.redo()
      expect((await stage.readDraft()).document).toEqual(snapshot)
    }
  })
})
