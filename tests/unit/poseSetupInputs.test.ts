import { expect, it } from 'vitest'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { createCharacter, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { PreparedStageRun } from '../../src/core/stages/runs'
import { setupInputs } from '../../src/core/stages/rigStages'
import { versionRef } from '../../src/core/stages/state'
import { tempLibrary } from './helpers'

// W74 C3: a rig run on a 자세 확인 draft reads the drafts the pose used (A2 resolvePoseRigInputs), not confirmed inputs.
it('자세 작업본으로 도는 부위 실행은 확정 판 대신 자세 계산이 쓴 작업본을 읽는다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '병정', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
  const joints = new StageStore<PixelDocument>(asset, JOINTS)
  const doc = pixelDocument(16, 16, ['#112233'])
  await touch.createDraft(doc, 'human')
  const pin = versionRef(asset, await touch.commitVersion('human'))
  const modelDoc = { ...doc, palette: ['#445566'] }
  const modelRef = { stageId: MANNEQUIN_STAGE, hash: documentHash(modelDoc) }
  await model.createDraft(modelDoc, 'human', { inputs: [pin], startedFrom: pin })
  await joints.createDraft(doc, 'human', { inputs: [pin], startedFrom: pin, pose: { touch: pin, drafts: [modelRef] } })
  const source = { touch: pin, drafts: [modelRef, { stageId: JOINTS, hash: documentHash(doc) }] }
  // No confirmed 관절 to pin: the stage path would stop at 「앞 단계를 먼저 확정해 주세요」.
  const prepared = { asset, ctx: { id: PARTS }, inputs: [], pose: { source, latestTouch: pin } } as unknown as PreparedStageRun
  // This 모형 작업본 has no 모형 layer, which only the pose path reads and refuses.
  await expect(setupInputs(prepared)).rejects.toThrow('모형 작업본에 모형이 없습니다.')
  await expect(setupInputs({ ...prepared, pose: undefined })).rejects.toThrow('앞 단계를 먼저 확정해 주세요')
})
