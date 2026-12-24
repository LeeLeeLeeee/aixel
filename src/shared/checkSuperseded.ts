import { TILESET_MOTION_DRAFT_CHANGED } from './tileKinds'

/** A run was refused because the screen asked for it on a draft that had already changed. */
export const RUN_DRAFT_CHANGED = '실행하려던 사이 작업본이 바뀌었습니다. 작업본을 다시 읽어 주세요'

/** A check could not save because a newer draft replaced the one it inspected. */
export function checkSuperseded(detail: string | null | undefined): boolean {
  return detail === TILESET_MOTION_DRAFT_CHANGED || detail === '검사하는 사이 리그 작업본이 바뀌었습니다' ||
    detail === '검사하는 사이 방향 작업본이 바뀌었습니다' || detail === '실행 중에 손질본이 바뀌어 결과를 넣지 않았습니다.'
}
