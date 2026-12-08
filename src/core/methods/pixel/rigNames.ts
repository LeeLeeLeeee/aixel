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
  abdomen: '배'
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

export function partLabel(id: string): string {
  const tokens = id.replace(/^fx\./, '').split('_')
  // `far`/`near` in old skeleton names; `l`/`r` in 3D model part ids (M10c: `arm_l_up` → 왼 위팔).
  const sideIndex = tokens.findIndex((word, i) => word === 'far' || word === 'near' || (i > 0 && (word === 'l' || word === 'r')))
  const side = sideIndex < 0 ? '' : SIDE_WORDS[tokens.splice(sideIndex, 1)[0]]
  const stem = tokens.join('_')
  const numbers = /(?:_\d+)+$/.exec(stem)?.[0] ?? ''
  const word = partWord(stem.slice(0, stem.length - numbers.length))
  if (word === null) return id.replaceAll('_', ' ')
  return `${side}${word}${numbers.replaceAll('_', ' ')}`
}
