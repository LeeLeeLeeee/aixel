/**
 * Korean names for skeleton part ids (`arm_far_lo` → `먼 아래팔`, `arm_l_lo` → `왼 아래팔`). Only for showing: the id stays the skeleton
 * name, and an id with an unknown word is spelled out as it is.
 */
const PART_WORDS = new Map(Object.entries({
  root: '골반',
  pelvis: '골반',
  body: '몸',
  torso: '몸통',
  neck: '목',
  head: '머리',
  weapon: '무기',
  shield: '방패',
  spine: '등',
  chest: '가슴',
  ear: '귀',
  wing: '날개',
  arm: '팔',
  f1: '손가락 1',
  f2: '손가락 2',
  arm_up: '위팔',
  arm_lo: '아래팔',
  leg_up: '허벅지',
  leg_lo: '정강이',
  foot: '발',
  hand: '손',
  muzzle: '주둥이',
  hock: '뒷발목',
  tail: '꼬리',
  tail_base: '꼬리 밑동',
  tail_tip: '꼬리 끝',
  shoulder: '어깨',
  hip: '엉덩이',
  wrist: '손목',
  ankle: '발목',
  fl_up: '앞다리 위',
  fl_lo: '앞다리 아래',
  fl_ankle: '앞다리 발목',
  fl_foot: '앞발',
  hl_thigh: '뒷다리 허벅지',
  hl_shin: '뒷다리 정강이',
  hl_meta: '뒷다리 발목',
  hl_ankle: '뒷다리 발목',
  hl_foot: '뒷발',
  abdomen: '배',
  // Chain names (`arm_l`, `fl_l`, `leg_far`): the whole limb.
  leg: '다리',
  fl: '앞다리',
  hl: '뒷다리'
}))

function partWord(stem: string): string | null {
  const whole = PART_WORDS.get(stem)
  if (whole !== undefined) return whole
  // Many-legged bodies number their legs front to back.
  const leg = /^leg(\d+)_(up|lo)$/.exec(stem)
  if (leg) return `${leg[1]}번 다리 ${leg[2] === 'up' ? '위' : '아래'}`
  const hip = /^hip(\d+)$/.exec(stem)
  if (hip) return `${hip[1]}번 다리 뿌리`
  const words = stem.split('_').map((word) => PART_WORDS.get(word))
  if (words.some((word) => word === undefined)) return null
  return words.join(' ')
}

const SIDE_WORDS: Record<string, string> = { far: '먼 ', near: '가까운 ', l: '왼 ', r: '오른 ' }

/** The side word, the stem without it, and trailing numbers: `fl_l_up` → 왼, `fl_up`, ''. */
function split(id: string): { side: string; stem: string; numbers: string } {
  const tokens = id.replace(/^fx\./, '').split('_')
  // `far`/`near` in old skeleton names; `l`/`r` in 3D model part ids (M10c: `arm_l_up` → 왼 위팔).
  const sideIndex = tokens.findIndex((word, i) => word === 'far' || word === 'near' || (i > 0 && (word === 'l' || word === 'r')))
  const side = sideIndex < 0 ? '' : SIDE_WORDS[tokens.splice(sideIndex, 1)[0]]
  const whole = tokens.join('_')
  const numbers = /(?:_\d+)+$/.exec(whole)?.[0] ?? ''
  return { side, stem: whole.slice(0, whole.length - numbers.length), numbers: numbers.replaceAll('_', ' ') }
}

/** The Korean name of a part id, or null when a word of it is unknown. */
export function knownPartLabel(id: string): string | null {
  const { side, stem, numbers } = split(id)
  const word = partWord(stem)
  return word === null ? null : `${side}${word}${numbers}`
}

/** A body plan's own part names by id (물고기 `fin_l` → 왼 가슴지느러미), for the plans made of parts (bodyWords.ts). */
export type PartNames = Readonly<Record<string, string>>

export function partLabel(id: string, names?: PartNames): string {
  return names?.[id] ?? knownPartLabel(id) ?? id.replaceAll('_', ' ')
}

/** U5: where a bone turns, by the bone (its pivot is the joint with its parent): `leg_l_lo` → 왼 무릎. */
const PIVOT_WORDS = new Map(Object.entries({
  root: '골반', pelvis: '골반', spine: '허리', torso: '허리', chest: '가슴', neck: '목 밑', head: '목', muzzle: '주둥이 뿌리',
  shoulder: '어깨', arm_up: '어깨', arm_lo: '팔꿈치', hand: '손목', hip: '고관절', leg_up: '고관절', leg_lo: '무릎', foot: '발목',
  fl_up: '앞다리 어깨', fl_lo: '앞 무릎', fl_foot: '앞 발목', hl_thigh: '뒷다리 고관절', hl_shin: '뒷 무릎', hl_meta: '뒷 발목', hl_foot: '뒷발 뿌리', weapon: '무기 쥐는 곳'
}))
export function usualPivot(id: string): string | null {
  const { stem, numbers } = split(id)
  if (numbers) return null
  return stem === 'leg_up' ? '엉덩이' : PIVOT_WORDS.get(stem) ?? null
}

/** The end cell of a two-bone chain (`arm_l`, `hl_far`). */
const END_WORDS = new Map(Object.entries({ arm: '손목', leg: '발목', fl: '앞 발목', hl: '뒷 발목' }))

/**
 * U5: the name of a joint point in the 관절 단계 (pivot of a bone, end of a two-bone chain, tip of a bone):
 * `pivot leg_l_lo` → 왼 무릎, `end arm_l` → 왼 손목, `tip head` → 머리 끝. Unknown bones say whose joint it is.
 */
export function jointLabel(kind: 'pivot' | 'end' | 'tip', name: string, modelPartLabel?: string): string {
  const { side, stem, numbers } = split(name)
  const pivot = PIVOT_WORDS.get(stem)
  const word = kind === 'pivot' && ![...END_WORDS.values()].includes(pivot ?? '') ? pivot
    : kind === 'end' ? END_WORDS.get(stem) : undefined
  if (word !== undefined && !numbers) return `${side}${word}`
  return `${modelPartLabel ?? partLabel(name)} ${kind === 'pivot' ? '뿌리' : '끝'}`
}

/**
 * U5: part ids in a check's words written as part names (`arm_l_lo (29, 37)` → `왼 아래팔 (29, 37)`); other words stay.
 * W75: `names`, the body plan's own names, come first (물고기 `fin_l` → 왼 가슴지느러미).
 */
export function partNamesIn(text: string, names?: PartNames): string {
  return text.replace(/(?:fx\.)?\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*\b/g, (id) => names?.[id] ?? knownPartLabel(id) ?? id)
}

/** U5: a chain's name for the screen: its own word when it has one (`fl_l` → 왼 앞다리, `tail` → 꼬리), else its first and last parts' names. */
export function chainLabel(name: string, parts: readonly string[]): string {
  const known = knownPartLabel(name)
  if (known !== null) return known
  if (parts.length === 0) return name.replaceAll('_', ' ')
  return parts.length === 1 ? parts[0] : `${parts[0]}–${parts[parts.length - 1]}`
}

/** Add the stored chain name when two labels in the same list collide. */
export function distinguishChainLabels<T extends { label: string; chain?: string }>(rows: readonly T[]): T[] {
  const counts = new Map<string, number>()
  for (const { label } of rows) counts.set(label, (counts.get(label) ?? 0) + 1)
  return rows.map((row) => row.chain && (counts.get(row.label) ?? 0) > 1 ? { ...row, label: `${row.label} (${row.chain})` } : row)
}
