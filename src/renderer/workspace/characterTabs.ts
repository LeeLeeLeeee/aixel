import type { WorkspaceTask, WorkspaceTaskGroup } from './contract'

/** 캐릭터 단계 탭: 그림 만들기(시안 → 손질)와 몸과 동작(관절·부위 → 보내기). */
export type CharacterTab = 'design' | 'features' | 'improve' | 'pixelize' | 'touch' | 'joints' | 'pose' | 'motion' | 'send'

const DRAW: readonly (readonly [CharacterTab, string])[] = [['design', '시안'], ['features', '남길 특징'], ['improve', '이미지 개선'], ['pixelize', '픽셀화'], ['touch', '손질']]
const BODY: readonly (readonly [CharacterTab, string])[] = [['joints', '관절·부위'], ['pose', '자세'], ['motion', '동작'], ['send', '보내기']]

export type CharacterTabState = Omit<WorkspaceTask, 'id' | 'label'>

/** The design steps a screen past them shows: all 끝, each opening the design screen. */
export const DESIGN_TABS: readonly CharacterTab[] = ['design', 'features', 'improve', 'pixelize']

/**
 * 결정 4: 캐릭터는 단계가 7개 이상이라 묶음 단추 둘(그림 만들기 / 몸과 동작). Every screen of a character gives the same
 * tabs in the same places; a tab the screen knows nothing of is shown 남음 and is not opened from there. `extra` groups
 * (앞선 판, 동작 목록) are in the 묶음 메뉴 only.
 */
export function characterTaskGroups(tabs: Partial<Record<CharacterTab, CharacterTabState>>, extra: WorkspaceTaskGroup[] = []): WorkspaceTaskGroup[] {
  const row = ([id, label]: readonly [CharacterTab, string]): WorkspaceTask => ({ id, label, status: '', ...tabs[id] })
  return [
    { title: '그림 만들기', tasks: DRAW.map(row) },
    { title: '몸과 동작', tasks: BODY.map(row) },
    ...extra.filter((group) => group.tasks.length).map((group) => ({ ...group, menuOnly: true }))
  ]
}
