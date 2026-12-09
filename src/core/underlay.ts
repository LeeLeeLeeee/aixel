import type { MethodContext } from './method'
import { addReferenceLayer } from './methods/pixel/docChanges'
import type { PixelDocument } from './methods/pixel/document'
import { decodePng } from './png'
import { documentHash, StageStore } from './stage'

/** Receive any PNG as an undoable reference, keeping the drawn cells untouched. */
export async function takeUnderlay(input: {
  stage: StageStore<PixelDocument>
  ctx: MethodContext
  png: Uint8Array
  draftHash: string
  frameId?: string
  source: string
  runId?: string
  guard?: () => void
}): Promise<void> {
  const draft = await input.stage.readDraft()
  if (documentHash(draft.document) !== input.draftHash) throw new Error('결과를 본 뒤 작업본이 바뀌었습니다. 결과를 다시 보고 받아들여 주세요')
  if (input.frameId !== undefined && !draft.document.frames.some(({ id }) => id === input.frameId)) throw new Error('밑바탕을 받을 컷이 작업본에 없습니다')
  if (!draft.document.layers.some((layer) => layer.kind === 'pixel' || layer.kind === 'rig-part')) throw new Error('밑바탕을 받을 그림 레이어가 없습니다')
  decodePng(input.png)
  const image = await input.ctx.blobs.put(input.png, 'png')
  const name = `밑바탕 · ${input.source}${input.runId ? ` · 실행 ${input.runId}` : ''}`
  await input.stage.saveEdit({
    author: input.runId ? `run:${input.runId}` : 'human',
    reason: `${name} 받기`,
    baseHash: input.draftHash,
    changes: addReferenceLayer(draft.document, image, name, input.frameId).changes,
    guard: input.guard
  })
}
