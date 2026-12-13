/**
 * W71 새로 그리기 동작 in the editor (design `_lead/w71/design.md` 4절): the cut chips, and what the pose section's
 * buttons send. The AI draws the cuts anew from their pose pictures; the editor only opens the send box, and a person
 * presses 「다시 요청」 there before anything goes to the AI.
 */
import type { EditorDrawn, EditorDrawnCut, EditorLayer, EditorRig, EditorView } from '../../shared/editor'
import { drawnCutWords, drawnCutsToSend } from '../../shared/motions'

/** 4-2: a cut's chip as lines (바탕 상태, then each mark), so the narrow cut box under a thumbnail holds it. */
export const chipLines = (cut: EditorDrawnCut): string[] => drawnCutWords(cut).split(' · ')

/** The cuts a press puts in the send box, and the hand-edited ones it left out (cut numbers). */
export interface DrawAsk {
  cuts: string[]
  skippedHand: number[]
}

export interface DrawButton {
  label: string
  /** Why it is off, or null. */
  why: string | null
  ask: DrawAsk
  /** The cuts whose pose picture is built again first (a 붙는 점 or 도는 점 moved since). */
  rebuild: 'cut' | 'all' | null
}

const numbers = (ns: number[]): string => ns.map((n) => `${n}번`).join(', ')

/**
 * 4-3 「이 자세로 다시 그리기」 and 「남은 컷 모두 다시 그리기 · N컷」. 남은 컷: 아직 안 그림 and 자세가 바뀜, and the cuts still
 * to build again (they will be 자세가 바뀜 once built); 손질한 컷 are left out and named (4-4 2).
 */
/** 리뷰 5: while the pose pictures are being built for a 다시 그리기, both buttons wait. */
export const REBUILDING = '자세 그림을 다시 짓는 중입니다. 다 지으면 보내기 창이 열립니다'
export function drawButtons(view: Pick<EditorView, 'frames' | 'frameId'>, drawn: EditorDrawn, rig: Pick<EditorRig, 'rebuildCuts' | 'rebuildWhy'>, rebuilding = false): { here: DrawButton; left: DrawButton } {
  const frames = view.frames.map(({ id }) => ({ id, drawn: drawn.cuts[id] && { ...drawn.cuts[id], pose: '' } }))
  const left = drawnCutsToSend(frames, 'left')
  const skippedHand = [...left.skippedHand]
  const cuts = [...left.cuts]
  for (const [i, { id }] of view.frames.entries()) {
    if (!rig.rebuildCuts.includes(id) || cuts.includes(id) || skippedHand.includes(i + 1)) continue
    const cut = drawn.cuts[id]
    if (cut?.handEdited && cut.state !== 'missing') skippedHand.push(i + 1)
    else cuts.push(id)
  }
  const order = view.frames.map(({ id }) => id)
  cuts.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  skippedHand.sort((a, b) => a - b)
  const hereRebuild = rig.rebuildCuts.includes(view.frameId)
  const allRebuild = rig.rebuildCuts.length > 0
  return {
    here: {
      label: '이 자세로 다시 그리기',
      why: rebuilding ? REBUILDING : hereRebuild ? rig.rebuildWhy : null,
      ask: { cuts: [view.frameId], skippedHand: [] },
      rebuild: hereRebuild ? 'cut' : null
    },
    left: {
      label: cuts.length ? `남은 컷 모두 다시 그리기 · ${cuts.length}컷` : '남은 컷 모두 다시 그리기',
      why: rebuilding ? REBUILDING : cuts.length === 0
        ? skippedHand.length ? `손질한 컷 ${numbers(skippedHand)}만 남았습니다. 그 컷은 골라서 「고른 컷만 다시 요청」으로 보냅니다` : '다시 그릴 컷이 없습니다'
        : allRebuild ? rig.rebuildWhy : null,
      ask: { cuts, skippedHand },
      rebuild: allRebuild ? 'all' : null
    }
  }
}

/** The words under the two buttons: what turning a handle does, and the hand-edited cuts 남은 컷 leaves out. */
export function drawButtonsNote(left: DrawButton): string {
  const skipped = left.ask.skippedHand.length ? ` · 손질한 컷 ${numbers(left.ask.skippedHand)}은 빼고 담습니다` : ''
  return `회전 손잡이를 끌면 자세 그림만 바뀌고 컷에 「자세가 바뀜」이 붙습니다. 다시 그리기는 보내기 창에서 「다시 요청」을 눌러야 AI에 갑니다${skipped}`
}

/**
 * 4-1: the layers the canvas draws. 「자세 그림 보기」 shows the hidden rig layer under the 「그린 컷」 (only on screen; the
 * document keeps it hidden), and 「모형 보기」 the cut's 모형 under both, as a reference the picture readouts leave out.
 */
export const MODEL_LAYER_ID = 'w71-model'
export function drawnCanvas(view: EditorView, layers: Map<string, EditorLayer>, shown: { pose: boolean; model: boolean }): { view: EditorView; layers: Map<string, EditorLayer> } {
  const drawn = view.drawn
  if (!drawn || (!shown.pose && !(shown.model && drawn.model))) return { view, layers }
  const out = new Map(layers)
  const pose = out.get(drawn.poseLayerId)
  if (shown.pose && pose) out.set(pose.id, { ...pose, visible: true })
  if (!shown.model || !drawn.model) return { view, layers: out }
  out.set(MODEL_LAYER_ID, {
    id: MODEL_LAYER_ID, name: '모형', kind: 'reference', kindLabel: '모형', visible: true, lockedWhy: '모형 그림은 보기만 합니다',
    referenceDeleteWhy: '모형 그림은 보기만 합니다', cells: drawn.model.cells
  })
  return { view: { ...view, drawOrder: [MODEL_LAYER_ID, ...view.drawOrder] }, layers: out }
}
