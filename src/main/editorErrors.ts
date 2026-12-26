import { EditRefusedError, StaleStageDraftError } from '../core/draftErrors'
import { PixelDocumentError } from '../core/methods/pixel/document'
import type { EditorResult } from '../shared/editor'
import { LAYER_PAINT_MIN_MS_WHY, MASK_PALETTE_WHY } from '../shared/layered/paint'
import { ConflictError, POSE_LAYER_ON_WHY } from './editorService'

type ErrorText = Pick<Extract<EditorResult, { ok: false }>, 'error' | 'errorDetail'>

/** Keep internal names and coordinates in the diagnostic, alongside a short description of the failed edit. */
const documentErrors: readonly (readonly [RegExp, string])[] = [
  [/프레임 id가 겹칩니다/, '컷 정보가 겹침'],
  [/프레임이 하나도 없습니다/, '그림에 컷 없음'],
  [/레이어 id가 겹칩니다/, '레이어 정보가 겹침'],
  [/모양 id가 겹칩니다/, '부위 모양 정보가 겹침'],
  [/부위 id가 겹칩니다/, '부위 정보가 겹침'],
  [/뼈 id가 겹칩니다/, '관절 정보가 겹침'],
  [/모르는 형식 판/, '지원하지 않는 그림 형식'],
  [/^directions[.:]/, '방향 정보 오류'],
  [/^palette\b|^ramps\b|#rrggbb/, '그림의 색 정보 오류'],
  [/\.skeleton\b/, '그림의 관절 정보 오류'],
  [/\.shapes\b|\.poses\b|\.parts\b/, '그림의 부위 정보 오류'],
  [/^울타리와 그림의 크기가 다릅니다$/, '울타리와 그림의 크기가 다름']
]

const editErrors: readonly (readonly [RegExp, string])[] = [
  [/^다시 자를 부위와 울타리를 골라 주세요\.$/, '자를 부위와 울타리 먼저 고르기'],
  [/^손으로 고친 픽셀이 잘립니다\. 울타리를 넓혀 주세요\.$/, '손으로 고친 픽셀이 잘림 · 울타리 넓히기'],
  [/^다른 부위와 경계가 맞지 않습니다\. 울타리를 넓히거나 칸을 먼저 옮겨 주세요\.$/, '다른 부위와 경계가 맞지 않음 · 울타리를 넓히거나 픽셀 옮기기'],
  [/^울타리 안에 남을 부위가 없습니다\.$/, '남는 픽셀이 없음 · 울타리 넓히기'],
  [/^픽셀 편집기는 픽셀 에셋만 엽니다/, '픽셀 에셋만 열 수 있음'],
  [/^작업본도 확정한 판도 없는/, '열 수 있는 작업본이나 확정 판 없음'],
  [/^확정하려던 사이 작업본이 바뀌/, '작업본이 바뀜 · 바뀐 그림을 보고 다시 확정'],
  [/^가장 최근 편집이 /, '최근 편집이 바뀜 · 편집 기록 확인'],
  [/^관절의 지금 칸이 before와 달라/, '관절이 바뀜 · 현재 위치에서 다시 편집'],
  [/^부위.* before와 다릅니다|^이 컷에서 부위.* before와 다릅니다/, '부위 정보가 바뀜 · 현재 그림에서 다시 편집'],
  [/^칸의 지금 색이 before와 달라/, '편집 충돌 · 현재 픽셀의 색이 바뀜'],
  [/^없는 (레이어|부위|모양|컷|프레임)|^이 컷에 (부위 .+가 없습니다|없는 부위입니다)/, '편집할 대상이 없음 · 현재 그림에서 다시 선택'],
  [/^캔버스 밖 칸:/, '캔버스 밖 픽셀 · 캔버스 안에서 편집'],
  [/^모양 그림 밖 칸입니다/, '부위 모양 밖 픽셀'],
  [/^칠할 칸이 없습니다/, '칠할 픽셀 없음'],
  [/^옮길 칸이 없습니다/, '옮길 픽셀 없음'],
  [/^부위 .+의 도는 점이 붙는 점과 달라/, '도는 점과 붙는 점이 다름 · 따로 옮기기'],
  [/^이 컷의 부위 순서 밖입니다/, '부위 순서가 맞지 않음 · 현재 순서 확인'],
  [/^팔레트 밖 색은 쓸 수 없습니다|^팔레트 밖의 색/, '팔레트에 없는 색 · 다른 색 선택'],
  [/^픽셀 .*받는 부위의 울타리 안에 있어야 합니다/, '받는 부위의 울타리 밖 픽셀'],
  [/^픽셀 .*울타리 안의 가려진 픽셀만/, '울타리 안의 가려진 픽셀만 편집 가능'],
  [/^픽셀 .*보이는 (칸|픽셀)이라/, '가려진 픽셀만 편집 가능 · 합친 그림 유지'],
  [/^칸 .*이미 .*의 칸입니다/, '이미 받는 부위에 있는 픽셀'],
  [/^칸 .*에 칠해져 있지 않습니다/, '보내는 부위에 없는 픽셀'],
  [/^칸을 옮기면 합친 그림이 달라져/, '받는 부위가 가려짐 · 합친 그림 유지'],
  [/^이미 있는 모양 이름입니다/, '이미 있는 모양 이름 · 다른 이름 쓰기'],
  [/^모양을 지울 수 없습니다: 부위의 기준 모양입니다$/, '부위의 기준 모양은 지울 수 없음'],
  [/^모양 .*는 이 부위의 모양이 아닙니다/, '고른 모양이 다른 부위에 속함'],
  [/^캐릭터 동작의 컷 수와 순서는/, '컷 수와 순서 · 동작 화면의 컷 계획에서 변경'],
  [/^자세는 네 자세마다 한 컷/, '자세마다 한 컷 · 컷 수와 순서 고정'],
  [/^따라 칠할 때 쓰는 밑바탕 레이어/, '밑바탕은 참고용 · 칠할 레이어 선택'],
  [/^부위로 움직이는 캐릭터가 아니라/, '이 캐릭터는 부위 편집을 지원하지 않음'],
  [/^기준 그림의 외곽선은 손질 단계/, '기준 그림 외곽선 · 손질에서 편집'],
  [/^리그 짓기\(Python\)가 이 창에/, '컷을 만들 수 없음 · 설정에서 Python 확인'],
  [/^리그 작업 결과를 읽을 수 없습니다/, '컷 만들기 결과를 읽을 수 없음 · Python 설정과 실행 기록 확인'],
  [/^다시 지을 컷이 없습니다/, '다시 만들 컷 없음'],
  [/^확정한 판이 없고 지은 그대로를/, '되돌릴 확정 판이나 처음 만든 그림 없음'],
  [/^다시 짓지 않을 컷의 결과|^다시 지을 컷의 결과가 없습니다|^결과가 없는 모양/, '컷을 다시 만들지 못함 · 만든 결과 확인'],
  [/^이 동작에 다시 지을 리그 자세 계획|^동작 계획의 컷 수와 작업본의 컷 수가 다릅니다|^컷을 지을 자세가 없습니다/, '컷을 다시 만들 수 없음 · 동작 계획 확인']
]

const recoveryInstructions = new Set([
  '울타리 바뀜 · 울타리로 다시 잘라 주세요',
  '보이는 레이어를 먼저 고르세요',
  '관절은 캔버스 안에 둡니다',
  '이 레이어에는 관절이 없습니다',
  '고른 울타리가 없습니다',
  '모양 이름이 비어 있습니다',
  '모양 이름은 영어 소문자, 숫자, _로 32자까지입니다',
  '울타리는 기본 자세에서만 고칠 수 있습니다',
  '실행 결과를 받아들인 뒤 확정해 주세요',
  '지금 작업본의 그림을 검토한 뒤 확정해 주세요',
  LAYER_PAINT_MIN_MS_WHY,
  MASK_PALETTE_WHY
])

export function editorError(cause: unknown, opening: boolean): ErrorText {
  if (cause instanceof ConflictError && cause.cause instanceof Error) {
    return { error: cause.message, errorDetail: cause.cause.message }
  }
  const detail = cause instanceof Error ? cause.message : String(cause)
  const summary = (error: string): ErrorText => error === detail || !detail ? { error } : { error, errorDetail: detail }
  if (cause instanceof StaleStageDraftError) return summary('작업본이 바뀜 · 바뀐 그림을 보고 다시 편집')
  if (cause instanceof EditRefusedError) return { error: detail }
  if (cause instanceof PixelDocumentError) {
    return summary(documentErrors.find(([pattern]) => pattern.test(detail))?.[1] ?? '작업본의 그림 정보 오류')
  }
  if (cause instanceof SyntaxError || /^(draft|v\d+)\.json[: ]/.test(detail)) return summary('작업본 또는 확정 판의 기록을 읽을 수 없음')
  if (cause instanceof Error && 'code' in cause) {
    if (cause.code === 'ENOENT') return summary('그림에 필요한 파일 없음')
    if (cause.code === 'EACCES' || cause.code === 'EPERM') return summary('그림 파일에 접근할 수 없음')
  }
  const usedBy = /^모양을 지울 수 없습니다: 이 모양을 쓰는 컷이 있습니다\(컷 ([\d, ]+)\)$/.exec(detail)
  if (usedBy) return summary(`${usedBy[1]}번 컷에서 쓰는 모양 · 컷의 모양을 바꾼 뒤 지우기`)
  const matched = editErrors.find(([pattern]) => pattern.test(detail))
  if (matched) {
    const coordinates = /^(픽셀 |칸 |캔버스 밖 칸:|모양 그림 밖 칸입니다)/.test(detail)
      ? detail.match(/\(-?\d+,\s*-?\d+\)/g)?.join(', ') : null
    return summary(coordinates ? `${matched[1]} · ${coordinates}` : matched[1])
  }
  const blocked = /^확정을 막는 검사 문제가 있어 확정하지 않았습니다\((\d+)개\)/.exec(detail)
  if (blocked) return summary(`검사 문제 ${blocked[1]}개 · 고친 뒤 다시 확정`)
  if (detail === POSE_LAYER_ON_WHY) return summary('자세 그림은 참고용 · 「겹쳐 보기」나 「밀어 보기」')
  if (recoveryInstructions.has(detail)) return { error: detail }
  return summary(opening ? '편집기에서 그림을 열 수 없음' : '편집을 적용하지 못함')
}
