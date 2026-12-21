import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { readJson } from '../../src/core/fsx'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { openStage } from '../../src/core/stages'
import { PARTS } from '../../src/core/stages/character'
import { prepareRigLook } from '../../src/core/stages/rigLook'
import { prepareStageRun } from '../../src/core/stages/runs'
import { quarterBiped } from '../fixtures/quarterBiped'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W75 리뷰: the other model's review checks the parts again and its checks replace the stage's; without the model
// 「모형보다 넓은 부위」 dropped out of them, and a part only that check stopped could be confirmed without a reason.

const pythonPath = process.env.AIXEL_TEST_PYTHON!
let temp: string
let lib: Library
let assetId: string

beforeAll(async () => {
  registerBuiltinMethods()
  temp = await mkdtemp(join(tmpdir(), 'aixel-w75-look-'))
  lib = await createLibrary(join(temp, 'lib'), 'W75 검토')
  assetId = (await quarterBiped(lib, pythonPath, { ne: false })).assetId
}, 180_000)
afterAll(async () => { if (temp) await rm(temp, { recursive: true, force: true }) })

it('keeps 「모형보다 넓은 부위」 in the checks the other model’s review brings back', async () => {
  const target = { root: lib.root, assetId, stageId: PARTS }
  const seen = (await openStage(target)).draft?.documentHash ?? null
  const prepared = await prepareStageRun({ target, worker: { type: 'app', job: 'script', name: 'look' }, task: { kind: 'check', question: '부위 검토' }, seenDraftHash: seen }, { pythonPath })
  const dir = await mkdtemp(join(temp, 'look-'))
  await prepareRigLook(prepared, dir)
  const checks = await readJson(join(dir, 'look-checks.json')) as { id: string }[] | { checks: { id: string }[] }
  expect((Array.isArray(checks) ? checks : checks.checks).map(({ id }) => id)).toContain('partReach')
}, 180_000)
