import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { addLibraryMotion } from '../../src/core/mannequinLibrary'
import { setHeldArm, startPick } from '../../src/core/stages/motionPick'
import { findMotions } from '../../src/core/stages/motions'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { quarterBiped } from '../fixtures/quarterBiped'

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

it('keeps the choice committed from a second picker while the first picker builds', async () => {
  await setHeldArm(target, 'right')
  const started = join(temp, 'python-started')
  const release = join(temp, 'python-release')
  const gated = join(temp, 'gated-python')
  await writeFile(gated, '#!/bin/sh\ntouch "' + started + '"\nwhile [ ! -f "' + release + '" ]; do sleep 0.02; done\nexec "' + pythonPath + '" "$@"\n', { mode: 0o755 })
  const pending = startPick(target, { name: '동시에 걷기', motion: { kind: 'template', doc: walk } }, { ...options, pythonPath: gated })
  const ready = async () => {
    for (let i = 0; i < 250; i += 1) {
      if (await access(started).then(() => true, () => false)) return 'ready' as const
      await setTimeout(20)
    }
    return new Error('Python did not reach the gate')
  }
  const observed = await Promise.race([ready(), pending.then(() => new Error('Build ended before the gate'), (error: Error) => error)])
  // The chip is saved while the build holds the plan: it waits for the build, then the person's choice is the one kept.
  const saving = observed === 'ready' ? setHeldArm(target, 'left') : Promise.resolve()
  await setTimeout(300)
  await writeFile(release, '')
  await pending
  await saving
  if (observed !== 'ready') throw observed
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
  const { id, version } = await addLibraryMotion(lib, 'm51-strike', attack, true)
  const make = async (arm: 'none' | 'right', name: string) => {
    await setHeldArm(target, arm)
    await startPick(target, { name, motion: { kind: 'library', id, version: version! } }, options)
    const motions = await findMotions(await openAsset(lib, target.assetId))
    return motions.find(({ settings }) => settings.request.name === name)!.settings.plan.rig!
  }
  const before = await make('none', '찌르기 비교')
  const after = await make('right', '찌르기 들고')
  expect(before.poses[1].ik?.arm_r).toBeDefined()
  expect(after.hit).toEqual(before.hit)
  expect(after.poses[1].ik?.arm_r).toEqual(before.poses[1].ik?.arm_r)
}, 60_000)
