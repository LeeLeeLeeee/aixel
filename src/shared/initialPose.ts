import type { CharacterGoal } from './characterTasks'
import type { RigBody } from './stageSetup'

export type InitialPose = 't' | 'down' | { description: string }
export type PoseChoice = 't' | 'down' | 'custom'
type Camera = 'top-down' | 'side' | 'quarter'

export function readInitialPose(value: unknown): InitialPose | undefined {
  if (value === 't' || value === 'down') return value
  if (value && typeof value === 'object' && 'description' in value && typeof value.description === 'string') {
    return { description: value.description.trim() }
  }
  return undefined
}

export function poseChoice(rig: RigBody | undefined, goal: CharacterGoal, picked?: PoseChoice): PoseChoice {
  if (rig !== 'biped') return 'custom'
  return picked ?? (goal === 'move' ? 't' : 'down')
}

/** The same instruction appears under the preview and in the first design request. */
export function poseGuide(pose: InitialPose, camera: Camera, rig?: RigBody, plan?: string) {
  const human = rig === 'biped'
  const view = camera === 'quarter' ? '쿼터뷰 · 오른쪽 아래' : camera === 'side' ? '옆모습 · 오른쪽'
    : human ? '탑뷰 · 아래쪽' : '탑뷰 · 오른쪽'
  const features = human ? (camera === 'side' ? '얼굴 옆선 · 손 · 신발 · 옷 옆선' : '얼굴 · 두 손 · 신발 · 옷 앞면')
    : rig === 'quadruped' ? '머리 · 네 발 · 꼬리' : plan === 'fish' ? '눈 · 지느러미 · 꼬리'
    : plan === 'vehicle' ? '차체 · 바퀴 · 진행 방향' : '몸의 윤곽 · 움직일 부분'
  const separation = camera === 'quarter' ? '가까운 쪽과 먼 쪽을 구별합니다.'
    : camera === 'side' ? '겹치는 부분의 윤곽을 구별합니다.' : '위에서 보이는 부위 사이에 간격을 둡니다.'
  const label = pose === 't' ? '팔 벌리기' : pose === 'down' ? '팔 내리기' : '직접 설명'
  const instruction = pose === 't' ? '두 팔을 어깨 높이로 양옆에 펼치고 다리를 조금 벌립니다.'
    : pose === 'down' ? '두 팔을 몸 옆으로 자연스럽게 내리고 섭니다.'
    : pose.description.trim() || '요청 글에 맞춰 특징이 잘 드러나는 기본 자세로 그립니다.'
  const visible = `보이게 할 것 · ${features} · ${separation}`
  return { label, view, visible, instruction, prompt: `초기 자세 · ${label} · ${view}\n${instruction}\n${visible}` }
}
