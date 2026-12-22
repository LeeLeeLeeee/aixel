import { TILESET_MOTION_DRAFT_CHANGED } from './tileKinds'

/** A check could not save because a newer draft replaced the one it inspected. */
export function checkSuperseded(detail: string | null | undefined): boolean {
  return detail === TILESET_MOTION_DRAFT_CHANGED || detail === '검사하는 사이 리그 작업본이 바뀌었습니다' ||
    detail === '검사하는 사이 방향 작업본이 바뀌었습니다' || detail === '실행 중에 손질본이 바뀌어 결과를 넣지 않았습니다.'
}
