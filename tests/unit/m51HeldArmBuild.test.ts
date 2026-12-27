import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { poseSession } from '../../src/core/stages/motionPose'
import { setHeldArm } from '../../src/core/stages/motionPick'
import { findMotions } from '../../src/core/stages/motions'
import * as rigPython from '../../src/core/stages/rigPython'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'
import { requirePrereqs } from '../testPrereqs'
import { seedPartsPick } from '../fixtures/partsPick'

requirePrereqs('python')

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, mkdir: vi.fn(fs.mkdir) }
})

const pythonPath = process.env.AIXEL_TEST_PYTHON!
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }
let temp: string
let lib: Library
let target: { root: string; assetId: string }
let walk: MotionDoc

beforeAll(async () => {
  registerBuiltinMethods()
  temp = await mkdtemp(join(tmpdir(), 'aixel-m51-build-'))
  lib = await createLibrary(join(temp, 'lib'), 'M51 짓기')
  const made = await quarterBiped(lib, pythonPath, { ne: false })
  target = { root: lib.root, assetId: made.assetId }
  const template = templateById('humanoid-walk')!
  walk = templateMotion(template, defaultValues(template), basisOf(made.fit))
}, 120_000)
afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

function signal() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

async function failAfter(ms: number, message: string, signal: AbortSignal): Promise<never> {
  await setTimeout(ms, undefined, { signal })
  throw new Error(message)
}

it('keeps the choice committed from a second picker while the first picker builds', async () => {
  await setHeldArm(target, 'right')
  const lock = join((await openAsset(lib, target.assetId)).dir, '.stage-graph-lock')
  const entered = signal()
  const release = signal()
  const blocked = signal()
  const run = rigPython.runRigPython
  const gate = vi.spyOn(rigPython, 'runRigPython').mockImplementationOnce(async (...args) => {
    entered.resolve()
    await release.promise
    return run(...args)
  })
  const { mkdir: realMkdir } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const timers = new AbortController()
  const build = new AbortController()
  const buildOptions = { ...options, signal: build.signal }
  const deadline = failAfter(5_000, 'Build and held-arm save did not reach the same graph lock', timers.signal)
  const pending = seedPartsPick(target, { name: '동시에 걷기', motion: { kind: 'template', doc: walk } }, buildOptions)
  let saving: Promise<void> | undefined
  try {
    await Promise.race([entered.promise, deadline, pending.then(() => { throw new Error('Build ended before the gate') })])
    // Observe the save hitting the actual lock held by the build before letting Python run.
    vi.mocked(mkdir).mockImplementation(async (path, options) => {
      try {
        return await realMkdir(path, options)
      } catch (error) {
        if (path === lock && error instanceof Error && 'code' in error && error.code === 'EEXIST') blocked.resolve()
        throw error
      }
    })
    saving = setHeldArm(target, 'left')
    await Promise.race([blocked.promise, deadline, saving.then(() => { throw new Error('Save finished without waiting for the build') })])
    release.resolve()
    await Promise.race([
      Promise.all([pending, saving]),
      failAfter(45_000, 'Build and held-arm save did not finish', timers.signal)
    ])
  } finally {
    timers.abort()
    build.abort()
    release.resolve()
    const cleanup = new AbortController()
    try {
      await Promise.race([
        Promise.allSettled([pending, saving]),
        failAfter(5_000, 'Build and held-arm save did not settle during cleanup', cleanup.signal)
      ])
    } finally {
      cleanup.abort()
      vi.mocked(mkdir).mockReset()
      gate.mockRestore()
    }
  }
  const asset = await openAsset(lib, target.assetId)
  expect(asset.meta.motions).toHaveProperty('동시에 걷기')
  expect(asset.meta.heldArm).toBe('left')
  // The walk from a 동작 틀 still keeps the arm chosen when it started (오른팔) as drawn.
  const built = (await findMotions(asset)).find(({ settings }) => settings.request.name === '동시에 걷기')!.settings
  expect(built.model?.notes.join(' ')).toContain('오른팔은 기본 걷기, 뛰기, 대기에서 그린 자세 그대로')
  expect(built.plan.rig!.poses.every((pose) => pose.ik?.arm_r === undefined)).toBe(true)
}, 60_000)

it('keeps the authored right-arm strike in a moving library motion', async () => {
  const attack: MotionDoc = {
    ...walk, name: '앞으로 찌르기', from: undefined, loop: false,
    cuts: [{ id: 'c1', label: '준비', ms: 100 }, { id: 'c2', label: '찌르기', ms: 100 }],
    keys: {
      c1: { pose: {}, ease: 'step' },
      c2: { pose: { 'arm_r_up.raise': 40, 'arm_r_up.spread': 65 }, ease: 'step' }
    },
    hit: { cutId: 'c2', chain: 'arm_r' }
  }
  const { id, version } = await addLibraryMotion(lib, 'm51-strike', attack, true, [])
  const make = async (arm: 'none' | 'right', name: string) => {
    await setHeldArm(target, arm)
    await seedPartsPick(target, { name, motion: { kind: 'library', id, version: version! } }, options)
    const motions = await findMotions(await openAsset(lib, target.assetId))
    return motions.find(({ settings }) => settings.request.name === name)!.settings.plan.rig!
  }
  const before = await make('none', '찌르기 비교')
  const after = await make('right', '찌르기 들고')
  expect(before.poses[1].ik?.arm_r).toBeDefined()
  expect(after.hit).toEqual(before.hit)
  expect(after.poses[1].ik?.arm_r).toEqual(before.poses[1].ik?.arm_r)
}, 60_000)

it('strikes with the left arm only in an attack made after the person chose it (W134)', async () => {
  const attack = async (name: string) => {
    const { view } = await poseSession(target, { type: 'create', name, request: '', template: 'humanoid-attack' }, options)
    return { id: view!.id, doc: view!.document as MotionDoc }
  }
  await setHeldArm(target, 'right')
  const right = await attack('오른손 공격')
  await setHeldArm(target, 'left')
  const left = await attack('왼손 공격')
  expect([right, left].map(({ doc }) => [doc.hit!.chain, doc.swings, doc.from!.basis.hand])).toEqual([['arm_r', 'arm_r', undefined], ['arm_l', 'arm_l', 'left']])
  expect((await poseSession(target, { type: 'open', id: right.id }, options)).view!.document).toEqual(right.doc)
}, 60_000)
