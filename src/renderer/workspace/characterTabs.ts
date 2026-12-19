import type { WorkspaceTask, WorkspaceTaskGroup } from './contract'

/** 캐릭터 단계 탭: 그림 만들기(시안 → 손질)와 몸과 동작(덩어리 → 보내기). */
export type CharacterTab = 'design' | 'features' | 'improve' | 'pixelize' | 'touch' | 'blocks' | 'joints' | 'pose' | 'motion' | 'send'

const DRAW: readonly (readonly [CharacterTab, string])[] = [['design', '시안'], ['features', '남길 특징'], ['improve', '이미지 개선'], ['pixelize', '픽셀화'], ['touch', '손질']]
const BODY: readonly (readonly [CharacterTab, string])[] = [['blocks', '덩어리'], ['joints', '관절·부위'], ['pose', '자세'], ['motion', '동작'], ['send', '보내기']]

export type CharacterTabState = Omit<WorkspaceTask, 'id' | 'label'>

/** The design steps a screen past them shows: all 끝, each opening the design screen. */
export const DESIGN_TABS: readonly CharacterTab[] = ['design', 'features', 'improve', 'pixelize']

const designStepKey = (root: string, assetId: string): string => `aixel.designStep:${root}:${assetId}`

/**
 * The design tabs on a screen past them (손질, 몸과 동작): each opens the design screen at its own step. The step is left
 * for the design screen to take when it opens (takeDesignStep).
 */
export function designTabs(design: CharacterTabState | undefined, root: string, assetId: string, status?: string): Partial<Record<CharacterTab, CharacterTabState>> {
  if (!design) return {}
  return Object.fromEntries(DESIGN_TABS.map((tab) => [tab, {
    ...design, status: status ?? design.status,
    open: design.open ? () => { sessionStorage.setItem(designStepKey(root, assetId), tab); design.open?.() } : undefined
  }]))
}

/** W90 토리 ②: the design screen opens at `tab` (a remade character starts at 남길 특징). */
export function askDesignStep(root: string, assetId: string, tab: CharacterTab): void {
  sessionStorage.setItem(designStepKey(root, assetId), tab)
}

/** The step a design tab elsewhere asked for, once. */
export function takeDesignStep(root: string, assetId: string): CharacterTab | null {
  const key = designStepKey(root, assetId)
  const tab = sessionStorage.getItem(key) as CharacterTab | null
  sessionStorage.removeItem(key)
  return tab && DESIGN_TABS.includes(tab) ? tab : null
}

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
