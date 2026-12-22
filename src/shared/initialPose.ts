import type { CharacterGoal } from './characterTasks'
import { latestBodyPlan } from './bodyPlan'
import { initialDrawPose } from './drawPose'
import { characterViewpoint, poseKeys, type CharacterCamera, type MannequinFit, type MannequinPose, type MannequinTemplate } from './mannequin'
import type { RigBody } from './stageSetup'

export interface ArmInitialPose {
  base: 't' | 'down'
  angles: MannequinPose
}
/** `stride`: arms and legs a little apart front and back, the 모형's own 그리기 자세 seen from the side. */
export type InitialPose = 't' | 'down' | 'stride' | { description: string } | ArmInitialPose

export const ARM_ENDS = ['hand_l', 'hand_r'] as const

export function readArmAngles(value: Record<string, unknown>): MannequinPose {
  const plan = latestBodyPlan('humanoid')
  if (!plan) return {}
  const angles: MannequinPose = {}
  for (const { key, part, unit, min, max } of poseKeys(plan)) {
    if (unit !== '°' || !/^(arm_[lr]_(up|lo)|hand_[lr])$/.test(part)) continue
    const degrees = Object.hasOwn(value, key) ? value[key] : undefined
    if (typeof degrees === 'number' && Number.isFinite(degrees)) angles[key] = Math.min(max, Math.max(min, degrees))
  }
  return angles
}

export function isArmPose(pose?: InitialPose): pose is ArmInitialPose {
  return typeof pose === 'object' && 'angles' in pose
}

export function initialPoseBase(pose?: InitialPose): ArmInitialPose['base'] | undefined {
  if (pose === 'stride') return 'down'
  return typeof pose === 'string' ? pose : isArmPose(pose) ? pose.base : undefined
}

export function initialArmAngles(plan: MannequinTemplate, view: MannequinFit['view'], pose: ArmInitialPose): MannequinPose {
  return { ...initialDrawPose(plan, view, pose.base === 't'), ...pose.angles }
}
export const DRAW_RANGES = { full: '전신', upper: '상반신', face: '얼굴만' } as const
export const FACE_VISIBILITY = { visible: '보임', covered: '가려짐', absent: '없음' } as const
export const PORTRAIT_VIEWS = {
  front: { label: '정면', direction: '정면을 봅니다.', view: { azimuth: 0, elevation: 0 } },
  angled: { label: '비스듬히', direction: '오른쪽으로 비스듬히 돌린 3/4 시점입니다.', view: { azimuth: 315, elevation: 0 } },
  side: { label: '옆', direction: '오른쪽을 보는 정확한 옆모습입니다.', view: { azimuth: 270, elevation: 0 } }
} as const

export interface CharacterComposition {
  range: keyof typeof DRAW_RANGES
  face: keyof typeof FACE_VISIBILITY
  view?: keyof typeof PORTRAIT_VIEWS
}

export function readCharacterComposition(value: unknown): CharacterComposition | undefined {
  if (!value || typeof value !== 'object' || !('range' in value) || !('face' in value)) return
  const { range, face } = value
  const view = 'view' in value ? value.view : undefined
  if ((range === 'full' || range === 'upper' || range === 'face') &&
      (face === 'visible' || face === 'covered' || face === 'absent')) {
    return { range, face, ...(range !== 'full' && (view === 'front' || view === 'angled' || view === 'side') ? { view } : {}) }
  }
}

export function isPortrait(composition?: CharacterComposition): boolean {
  return composition !== undefined && composition.range !== 'full'
}

export function portraitView(composition?: CharacterComposition) {
  return composition && isPortrait(composition) ? PORTRAIT_VIEWS[composition.view ?? 'front'] : null
}

export function compositionRule(composition: CharacterComposition): string {
  const { range } = composition
  const crop = range === 'full' ? '머리부터 발끝까지 전신을 한 화면에 담습니다.'
    : range === 'upper' ? '머리부터 허리까지 상반신만 담습니다. 허리 아래와 바닥은 화면 밖입니다.'
    : '머리와 얼굴이 있을 자리만 크게 담습니다. 어깨 아래와 몸통, 팔다리, 바닥은 화면 밖입니다.'
  return [portraitView(composition)?.direction, crop, faceRule(composition.face)].filter(Boolean).join('\n')
}

function faceRule(face: CharacterComposition['face']): string {
  return face === 'visible' ? '시점에서 보이는 얼굴 특징을 읽을 수 있게 그립니다.'
    : face === 'covered' ? '가림막이나 장비로 얼굴 전체를 가립니다. 눈, 코, 입을 드러내지 않습니다.'
    : '머리 모양은 그대로 그리고 눈, 코, 입과 얼굴 무늬를 그리지 않습니다. 요청 글에서 머리도 없다고 명시한 경우에는 머리를 그리지 않습니다.'
}

export function preserveCharacterComposition(composition?: CharacterComposition): string {
  if (!composition) return ''
  const crop = composition.range === 'upper' ? '원본에 담긴 상반신의 범위만 유지합니다.'
    : composition.range === 'face' ? '원본에 담긴 머리와 얼굴 자리의 범위만 유지합니다.' : ''
  const rule = [portraitView(composition)?.direction, crop, (crop || composition.face !== 'visible') && faceRule(composition.face)]
    .filter(Boolean).join('\n')
  return rule ? `현재 캐릭터의 그릴 범위와 얼굴 설정을 유지합니다. 아래 규칙을 다른 그림 지시보다 우선합니다.\n${rule}` : ''
}

/** The 시안 request's sentence for a 사람형's game view. A side view needs none: it gave the same pictures without one (W107). */
export const DESIGN_VIEW_RULES: Partial<Record<CharacterCamera, string>> = {
  'top-down': '위에서 비스듬히 내려다본 게임 시점. 화면 아래를 본다. 머리 꼭대기와 두 어깨 윗면이 넓게, 얼굴은 짧게 보인다.',
  quarter: '위에서 약 30도 비스듬히 내려다본 게임 시점. 캐릭터는 화면 오른쪽 아래를 본다. 머리와 두 어깨의 윗면이 보이고, 몸통의 앞면과 옆면이 함께 보인다.'
}

export type PoseChoice = 't' | 'down' | 'stride' | 'custom'
export const POSE_LABELS = { t: '팔 벌리기', down: '팔 내리기', stride: '앞뒤로 조금 벌리기' } as const

export function readInitialPose(value: unknown): InitialPose | undefined {
  if (value === 't' || value === 'down' || value === 'stride') return value
  if (value && typeof value === 'object' && 'base' in value && (value.base === 't' || value.base === 'down')
    && 'angles' in value && value.angles && typeof value.angles === 'object' && !Array.isArray(value.angles)) {
    const angles = readArmAngles({ ...value.angles })
    if (Object.keys(angles).length) return { base: value.base, angles }
  }
  if (value && typeof value === 'object' && 'description' in value && typeof value.description === 'string') {
    return { description: value.description.trim() }
  }
  return undefined
}

/** `stride` is offered in a side view only, where it is the default. */
export function poseChoice(rig: RigBody | undefined, goal: CharacterGoal, side: boolean, picked?: PoseChoice): PoseChoice {
  if (rig !== 'biped') return 'custom'
  if (side) return picked ?? 'stride'
  return (picked === 'stride' ? undefined : picked) ?? (goal === 'move' ? 't' : 'down')
}

/** The same instruction appears under the preview and in the first design request. */
export function poseGuide(pose: InitialPose, camera: CharacterCamera, rig?: RigBody, plan?: string, composition?: CharacterComposition) {
  const human = rig === 'biped'
  const { base } = characterViewpoint({ camera }, { partRig: rig })
  const direction = { s: '아래쪽', e: '오른쪽', se: '오른쪽 아래' }[base]
  const view = `${{ quarter: '쿼터뷰', side: '옆모습', 'top-down': '탑뷰' }[camera]} · ${direction}`
  const features = human ? (camera === 'side' ? '얼굴 옆선 · 손 · 신발 · 옷 옆선' : '얼굴 · 두 손 · 신발 · 옷 앞면')
    : rig === 'quadruped' ? '머리 · 네 발 · 꼬리' : plan === 'fish' ? '눈 · 지느러미 · 꼬리'
    : plan === 'vehicle' ? '차체 · 바퀴 · 진행 방향' : '몸의 윤곽 · 움직일 부분'
  const separation = camera === 'quarter' ? '가까운 쪽과 먼 쪽을 구별합니다.'
    : camera === 'side' ? '겹치는 부분의 윤곽을 구별합니다.' : '위에서 보이는 부위 사이에 간격을 둡니다.'
  const label = typeof pose === 'string' ? POSE_LABELS[pose] : isArmPose(pose) ? '끌어 정한 팔 자세' : '직접 설명'
  const instruction = pose === 't' ? '두 팔을 어깨 높이로 양옆에 펼치고 다리를 조금 벌립니다.'
    : pose === 'down' ? '두 팔을 몸 옆으로 자연스럽게 내리고 섭니다.'
    : pose === 'stride' ? '팔다리를 앞뒤로 조금 벌린 자세입니다.'
    : isArmPose(pose) ? '가이드 그림에 맞춰 두 팔과 팔꿈치의 각도를 유지합니다.'
    : pose.description.trim() || '요청 글에 맞춰 특징이 잘 드러나는 기본 자세로 그립니다.'
  const visible = composition && (isPortrait(composition) || composition.face !== 'visible')
    ? compositionRule(composition) : `보이게 할 것 · ${features} · ${separation}`
  const posePrompt = isPortrait(composition) ? '' : `초기 자세 · ${label}\n${instruction}\n`
  return { label, view: portraitView(composition)?.label ?? view, direction, visible, instruction, prompt: posePrompt + visible }
}
