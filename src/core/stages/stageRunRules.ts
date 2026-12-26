import { LAYERS_STAGE } from '../../shared/characterLayers'
import { MANNEQUIN_STAGE } from '../../shared/mannequin'
import { DIRECTIONS_STAGE, partsStageDirection, RIG_STAGES } from '../../shared/rig'
import { PIXEL_CHARACTER_BASE } from '../../shared/stages'

// From shared, not ./character: ./character is in an import cycle with runs.ts, and its constants can still be unset
// when this table is built.
const [DESIGN, PIXEL, CLEAN, TOUCH] = PIXEL_CHARACTER_BASE
const [JOINTS, PARTS] = RIG_STAGES

/**
 * What a stage's run does, by stage ID, for prepareStageRun. Rules that depend on the asset (a tile kind's finishing,
 * a kind stage the script judges) are worked out there.
 */
export type StageRunFamily =
  /** 01 시안: new candidates, or one candidate again. */
  | 'design'
  /** 02 픽셀, 03 정리: the app's Python makes the picture from the newest input; the AI only checks. */
  | 'convert'
  /** 04 손질: the run goes on with the draft. */
  | 'touch'
  /** 모형: the AI takes only 「이유만 적고 다시」 on the draft. */
  | 'mannequin'
  /** 05 관절, 06 부위, 08 방향별 부위: the app's script; with no draft the run starts from the newest input. */
  | 'rig'
  /** 07 방향: with no draft the run starts from the newest input. */
  | 'directions'
  /** 05 레이어: always the newest 손질 taken apart anew. */
  | 'layers'
  /** 05 아이템: only the grip point changes. */
  | 'grip'
  /** 06 자세: draws the poses, then marks their points. */
  | 'poses'
  /** 04 프레임: the first cut is the confirmed 02; the AI draws the rest. */
  | 'frames'
  /** 06 상태: draws one state's cut again from the prop's present look. */
  | 'states'
  | 'other'

const FAMILIES: Record<string, StageRunFamily> = {
  [DESIGN]: 'design', [PIXEL]: 'convert', [CLEAN]: 'convert', [TOUCH]: 'touch', [MANNEQUIN_STAGE]: 'mannequin',
  [JOINTS]: 'rig', [PARTS]: 'rig', [DIRECTIONS_STAGE]: 'directions', [LAYERS_STAGE]: 'layers', '05-item': 'grip', '06-poses': 'poses', '04-frames': 'frames', '06-states': 'states'
}

export function stageRunFamily(stageId: string): StageRunFamily {
  return partsStageDirection(stageId) !== null ? 'rig' : FAMILIES[stageId] ?? 'other'
}

/** Why 「칠한 곳만 다시」 is refused on the stage. 「이유만 적고 다시」 on drawn poses marks their points again (m6a-kinds.md 2-1, 4절). */
export const PAINTED_REFUSED: Partial<Record<StageRunFamily, string>> = {
  poses: '자세는 칠한 곳만 다시 그리지 않습니다. 그림은 「정한 컷만 다시」, 점은 「이유만 적고 다시」로 요청해 주세요.',
  states: '상태 그림은 칠한 곳만 다시 그리지 않습니다. 상태를 골라 「AI로 그리기」로 요청해 주세요.',
  grip: '마무리에서는 잡는 점만 바꿀 수 있습니다. 그림은 손질에서 고쳐 주세요.'
}

/** 「정한 컷만 다시」: the stages where the AI draws cuts. */
export const drawsCuts = (family: StageRunFamily): boolean => family === 'poses' || family === 'frames' || family === 'states'
