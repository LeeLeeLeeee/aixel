import { isPortrait, poseChoice, type ArmInitialPose, type CharacterComposition, type PoseChoice } from '../../../shared/initialPose'
import type { CharacterGoal } from '../../../shared/characterTasks'
import { assetViewpoint, characterViewpoint, type AssetViewpoint } from '../../../shared/mannequin'
import type { CharacterSizeFields } from '../../../shared/pixelSize'
import { directionSetWhy, type DirectionSetName } from '../../../shared/rig'
import type { StageDefaults } from '../../../shared/stages'
import type { RigBody } from '../../../shared/stageSetup'

/** 새 캐릭터 화면에서 정하는 값. 몸 틀과 목표는 다른 것까지 함께 바꾸므로 화면이 따로 둡니다. */
export interface CharacterForm {
  composition: CharacterComposition
  /** 빈 글이면 게임 시점을 따릅니다. */
  viewpoint: AssetViewpoint | ''
  pickedPose?: PoseChoice
  armPose?: ArmInitialPose
  description: string
  mannequinReference: boolean
  directionSet: DirectionSetName | ''
  ownHeight: boolean
  size: CharacterSizeFields
  timesTyped: string
  /** 끌어 정한 팔·무기 끝(키의 배수). 캔버스를 정할 때만 쓰고 요청에는 넣지 않습니다. */
  tip?: number
}

export const EMPTY_CHARACTER: CharacterForm = {
  composition: { range: 'full', face: 'visible' }, viewpoint: '', description: '', mannequinReference: false, directionSet: '',
  ownHeight: false, size: { width: '', height: '', characterHeight: '' }, timesTyped: ''
}

/** 몸 틀을 바꾸면 자세는 처음 값으로 돌아갑니다. */
export const NO_POSE = { pickedPose: undefined, armPose: undefined, description: '' } as const

export interface CharacterContext {
  body: { value: string; partRig?: RigBody }
  goal: CharacterGoal
  game: StageDefaults | null
  hasStartingPicture: boolean
  /** 픽셀 캐릭터일 때만 그릴 범위를 씁니다. */
  framed: boolean
}

/** 고른 값에서 정해지는 것. 만들기와 그림이 같은 계산을 쓰고, 끄는 동안에는 끄는 값으로 다시 셉니다. */
export function characterFacts(form: CharacterForm, { body, goal, game, hasStartingPicture, framed }: CharacterContext) {
  const portrait = framed && isPortrait(form.composition)
  const viewpoint = form.viewpoint || undefined
  const topView = !characterViewpoint(game, { viewpoint }).singleOnly
  const choice = poseChoice(body.partRig, !topView, form.pickedPose)
  const armEditable = body.value === 'biped' && !portrait && !form.mannequinReference && !hasStartingPicture
  const arms = armEditable ? form.armPose : undefined
  const pose = arms ?? (choice === 'custom' ? { description: form.description.trim() } : choice)
  // A body plan (사람형, 네발 or another) may take the 모형 stage; 직접 구성 and no rig take none.
  const modelable = !portrait && !!body.partRig && body.value !== 'custom'
  const withModel = goal === 'move' && modelable
  const seen = viewpoint ? { view: viewpoint === 'side' ? 'side' as const : 'top' as const, camera: viewpoint } : game
  const setWhy = (set: DirectionSetName): string | null => (seen ? directionSetWhy(seen, !!body.partRig, set, withModel) : null)
  const directions = !portrait && topView && form.directionSet && setWhy(form.directionSet) === null ? form.directionSet : undefined
  return {
    portrait, topView, choice, armEditable, arms, pose, modelable, withModel, setWhy, directions,
    effectivePose: portrait || form.mannequinReference || hasStartingPicture ? undefined : pose,
    gameCamera: assetViewpoint(game, { directionSet: directions }),
    camera: characterViewpoint(game, { viewpoint, directionSet: directions, partRig: body.partRig }).camera
  }
}
