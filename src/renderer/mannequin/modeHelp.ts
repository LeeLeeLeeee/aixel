/** 2판 2-15: what the picked 조작 does, so 「옮기기」 and 「자세 옮기기」 can be told apart. */
export function modeHelp(mode: 'rotate' | 'translate' | 'nudge', part: boolean): string {
  if (mode === 'rotate') return '돌리기 · 고리를 끌어 돌립니다.'
  if (mode === 'nudge') return '자세 옮기기 · 관절 자리는 두고 이 자세에서 부위만 조금 밉니다.'
  return part ? '관절 자리 옮기기 · 관절 자리를 옮겨 몸 비율을 맞춥니다.' : '옮기기 · 몸 전체를 옮깁니다.'
}
