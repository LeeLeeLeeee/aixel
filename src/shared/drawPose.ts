/**
 * M50 그리기 자세 (m50-design 2판 2번): the pose a character is drawn in and its 모형 starts from, per body plan and
 * view. From the side and three-quarter views the standing legs are spread front and back so the far leg shows (차렷
 * hides it behind the near one); from the front the legs and arms open a little sideways. The same pose is attached to
 * the design request, so the picture and the model start alike.
 */
import { rightName } from './bodyPlan'
import { clampPoseValue, type MannequinFit, type MannequinPose, type MannequinTemplate } from './mannequin'

/** 옆, 쿼터뷰 보폭 (degrees each way). The lead picked ±10 (2026-12-11); ±20 was the value Codex followed in tests. */
export const DRAW_STRIDE = 10

/** One 디딤 사슬: the parts from the chain's first part down to the 디딤 contact. */
export interface PlantChain {
  name: string
  label: string
  side: 'l' | 'r' | null
  parts: string[]
}

const LIMB_WORDS: Record<string, string> = { leg: '다리', arm: '팔', fl: '앞다리', hl: '뒷다리', flip: '앞지느러미발' }

function chainWord(name: string, template: MannequinTemplate): string {
  const pair = template.sidePairs.find((p) => template.chains[name]?.[0] === p.left || template.chains[name]?.[0] === p.right)
  if (pair) return pair.word
  return LIMB_WORDS[name.replace(/_[lr](?=_|$).*$/, '')] ?? name.replaceAll('_', ' ')
}

/** The plan's 디딤 parts: the contacts whose way is plant (a v1 plan without ways: every contact). */
export function plantParts(template: MannequinTemplate): string[] {
  return template.contactWays ? Object.entries(template.contactWays).filter(([, way]) => way === 'plant').map(([part]) => part) : template.contacts
}

/**
 * Every chain that ends on a 디딤 part (사람형: 다리 위, 아래, 발). A 디딤 part on no chain is a chain of its own; a
 * plan with no 디딤 part (물고기, 탈것) has none.
 */
export function plantChains(template: MannequinTemplate): PlantChain[] {
  const parent = new Map(template.parts.map((p) => [p.id, p.parent]))
  const side = new Map(template.parts.map((p) => [p.id, p.side]))
  const limbs = template.chainKinds?.flatMap((c) => (c.kind === 'limb' || c.kind === 'segments' ? [{ name: c.name, parts: [...c.parts] }] : [])) ??
    Object.entries(template.chains).map(([name, parts]) => ({ name, parts: [...parts] }))
  return plantParts(template).map((foot) => {
    const limb = limbs.find((c) => c.parts.includes(foot) || parent.get(foot) === c.parts.at(-1))
    const parts = limb ? (limb.parts.includes(foot) ? limb.parts.slice(0, limb.parts.indexOf(foot) + 1) : [...limb.parts, foot]) : [foot]
    const s = side.get(parts[0]) ?? null
    const word = limb ? chainWord(limb.name, template) : foot
    return { name: limb?.name ?? foot, label: s === 'l' ? `왼${word}` : s === 'r' ? `오른${word}` : word, side: s, parts }
  })
}

/** Front or back (방위각 within 30° of s or n): the legs stand side by side and already show. */
export function frontView(view: MannequinFit['view']): boolean {
  const a = ((view.azimuth % 180) + 180) % 180
  return a <= 30 || a >= 150
}

const HUMANOID_SIDE = (s: number): MannequinPose => ({
  'leg_l_up.raise': s, 'leg_r_up.raise': -s, 'leg_l_lo.bend': s / 2, 'leg_r_lo.bend': s / 3,
  'arm_l_up.raise': -s * 1.2, 'arm_r_up.raise': s * 1.2, 'arm_l_lo.bend': s, 'arm_r_lo.bend': s
})
const HUMANOID_FRONT: MannequinPose = { 'leg_l_up.spread': 6, 'leg_r_up.spread': 6, 'arm_l_up.spread': 12, 'arm_r_up.spread': 12 }
const QUADRUPED_SIDE = (s: number): MannequinPose => ({
  'fl_l_up.raise': -s, 'fl_r_up.raise': s, 'hl_l_thigh.raise': s, 'hl_r_thigh.raise': -s
})

/**
 * 그리기 자세 for a plan seen from `view`. The built-in 사람형 and 네발 use measured values; any other plan spreads each
 * left–right pair of 디딤 chains front and back on its first part's 앞뒤 axis (x), pairs alternating like a walk.
 * Wheels, wings, fins and plans with no 디딤 chain keep 차렷.
 */
export function drawPose(template: MannequinTemplate, view: MannequinFit['view'], stride = DRAW_STRIDE): MannequinPose {
  const front = frontView(view)
  const pose: MannequinPose = template.id === 'humanoid' && template.geometry === 'humanoid-v1' ? (front ? HUMANOID_FRONT : HUMANOID_SIDE(stride))
    : template.id === 'quadruped' && template.geometry === 'quadruped-v1' ? (front ? {} : QUADRUPED_SIDE(stride))
      : front ? {} : genericStride(template, stride)
  return Object.fromEntries(Object.entries(pose).map(([key, value]) => [key, Math.round(clampPoseValue(template, key, value) * 1000) / 1000]))
}

function genericStride(template: MannequinTemplate, stride: number): MannequinPose {
  const pose: MannequinPose = {}
  let pair = 0
  for (const chain of plantChains(template)) {
    if (chain.side !== 'l') continue
    const right = rightName(chain.parts[0])
    const left = template.parts.find((p) => p.id === chain.parts[0])
    const axis = left?.angles.find((a) => a.axis === 'x')
    if (!axis || !template.parts.some((p) => p.id === right)) continue
    const s = pair % 2 === 0 ? stride : -stride
    pose[`${chain.parts[0]}.${axis.name}`] = s
    pose[`${right}.${axis.name}`] = -s
    pair++
  }
  return pose
}

/** M50: a 디딤 chain showing fewer cells than this is hidden (behind the other leg, or under the body). */
export const PLANT_CHAIN_SHOWN_MIN = 6

export interface PlantChainFit extends PlantChain {
  /** Shown cells of the chain's parts, and how many of them lie on painted cells (0–100). */
  cells: number
  share: number
  /** The other side's chain (왼다리 → 오른다리), the one a hidden leg hides behind. */
  partner: string | null
  hidden: boolean
}

/**
 * Each 디딤 chain's shown cells and share on paint, from per-part counts (`parts`: the mask's part ids; `shown`, `on`:
 * cells per part). A chain is hidden below 6 shown cells (fewer on a small canvas: a quarter of the largest chain's).
 */
export function plantChainShares(template: MannequinTemplate, counts: { parts: readonly string[]; shown: readonly number[]; on: readonly number[] }): PlantChainFit[] {
  const chains = plantChains(template)
  const index = new Map(counts.parts.map((id, i) => [id, i]))
  const sums = chains.map((c) => c.parts.reduce((n, id) => {
    const i = index.get(id)
    return i === undefined ? n : [n[0] + counts.shown[i], n[1] + counts.on[i]]
  }, [0, 0]))
  const largest = Math.max(0, ...sums.map(([n]) => n))
  const min = Math.max(1, Math.min(PLANT_CHAIN_SHOWN_MIN, Math.round(largest / 4)))
  return chains.map((chain, i) => {
    const [cells, onPaint] = sums[i]
    const other = chain.side === null ? null : chain.side === 'l' ? rightName(chain.parts[0]) : chain.parts[0].replace(/_r(?=_|$)/, '_l')
    const partner = chains.find((c) => c !== chain && c.parts[0] === other)?.label ?? null
    return { ...chain, cells, share: cells ? Math.round((onPaint / cells) * 100) : 0, partner, hidden: cells < min }
  })
}

/** Use the same shoulder and elbow angles in the preview and the first model. */
export function initialDrawPose(plan: MannequinTemplate, view: MannequinFit['view'], armsOut: boolean): MannequinPose {
  const pose = drawPose(plan, view)
  if (!armsOut) return pose
  return {
    ...pose, 'arm_l_up.spread': 90, 'arm_r_up.spread': 90,
    'arm_l_up.raise': 0, 'arm_r_up.raise': 0, 'arm_l_lo.bend': 0, 'arm_r_lo.bend': 0
  }
}
