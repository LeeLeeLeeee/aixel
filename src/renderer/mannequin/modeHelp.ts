/** The selected tool's label in the controls and the 3D view. */
export function modeHelp(mode: 'rotate' | 'translate' | 'nudge', part: boolean): string {
  if (mode === 'rotate') return '돌리기'
  if (mode === 'nudge') return '자세 옮기기'
  return part ? '관절 자리 옮기기' : '몸 전체 옮기기'
}
