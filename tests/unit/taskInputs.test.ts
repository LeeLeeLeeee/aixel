import { expect, it } from 'vitest'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { documentHash, StageStore } from '../../src/core/stage'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { createCharacter, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { resolveStageSource } from '../../src/core/stages/taskInputs'
import { tempLibrary } from './helpers'

it('확정 손질과 그 판을 사용한 모형·관절 작업본의 해시를 검사한다', async () => {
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
  const jointRef = { stageId: JOINTS, hash: documentHash(doc) }
  await model.createDraft(modelDoc, 'human', { inputs: [pin], startedFrom: pin })
  await joints.createDraft(doc, 'human', { inputs: [pin], startedFrom: pin, pose: { touch: pin, drafts: [modelRef] } })
  const pose = { touch: pin, drafts: [modelRef, jointRef] }
  expect(await resolveStageSource(asset, PARTS, pose)).toMatchObject({ touch: { document: doc }, model: { document: modelDoc }, joints: { document: doc } })
  await expect(resolveStageSource(asset, PARTS, { ...pose, drafts: [modelRef, { ...jointRef, hash: 'changed' }] })).rejects.toThrow('관절 작업본이 바뀌었습니다')
  await expect(resolveStageSource(asset, PARTS, { ...pose, touch: { ...pin, hash: 'changed' } })).rejects.toThrow('손질')
  await model.replaceDraft(doc, 'human', { inputs: [pin], startedFrom: pin }, await model.readDraft())
  await expect(resolveStageSource(asset, PARTS, pose)).rejects.toThrow('모형 작업본이 바뀌었습니다')
})
