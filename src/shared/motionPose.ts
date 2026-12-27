import type { DrawnHeldArm } from './drawMotion'
import { fitFacing, type MannequinFit } from './mannequin'
import type { MannequinDocView } from './mannequinLibrary'
import { cutPose, type MotionDoc, type MotionCut } from './mannequinMotion'
import type { HeldArmChoice } from './heldArm'
import type { CanvasRoom, PoseSize } from './motionPlan'
import type { Feel } from './motionPhysics'
import type { Direction } from './rig'

export type PoseCamera = 'side' | 'quarter' | 'top-down'
export interface PoseCopy {
  /** Saved at creation. Older motions use the unmodified fit. */
  motionRest?: MannequinFit['motionRest']
  /** W107: a walk made from the template since the front walk was settled. Older walks keep their look. */
  frontWalk?: boolean
  /** W107: the same for its side view, kept apart so either look can change alone. */
  sideWalk?: boolean
  id: string
  name: string
  request: string
  version?: number
  origin?: string
  /** The motion this copy is drawn in the place of. */
  legacyStage?: string
  /** W228: the 8-cut sketch its poses are read from. The motion opens without it. */
  sketch?: string
  /** W233: how strictly its movement is checked; unset is 「게임답게」. */
  feel?: Feel
  /** Directions of that motion the person asked to make again too. The others keep their pictures. */
  redraws?: Direction[]
  confirmed?: Pick<MotionCut, 'id' | 'support' | 'held'>[]
  amounts?: Partial<Record<Direction, number>>
  /** W240: the canvas made larger on the pose screen, until the direction's motion is there to keep it. */
  rooms?: Partial<Record<Direction | 'base', CanvasRoom>>
}
export interface SheetPlace { width: number; height: number; scale: number; middles: { x: number; y: number }[] }

/** `kept`: another copy's motion holds this direction, and confirming this one leaves it as it is (W117). */
export interface PoseDirection { dir: Direction; fit?: MannequinFit; carry?: DrawnHeldArm; flip?: Direction; stageId?: string; polishedStage?: string; polishedIds?: string[]; ready: boolean; /** W126: its whole picture (04, or 07 for a direction) is there to draw from. */ drawable?: boolean; /** W126: `stageId` is a motion the AI draws whole. */ redrawn?: true; /** W126: that motion has its picture. */ drawn?: true; /** W126: each cut of the model sheet as it is sent. */ sheet?: string[]; /** W233: the sheet's cells, how many one 키 takes, and where each cut's middle is on it. */ sheetAt?: SheetPlace; /** W240: the cells its canvas lacks for the model and the weapon. */ lack?: CanvasRoom; registered?: boolean; kept?: true; amount: number; pictures?: string[]; models?: string[]; warnings?: string[][]; error?: string }
export interface PoseSession {
  fit: MannequinFit
  camera: PoseCamera
  copies: PoseCopy[]
  directions: PoseDirection[]
  view?: MannequinDocView
  /** W233: the lengths the open motion is drawn and sent with, measured from the character's picture. Unset: the 모형's own. */
  size?: PoseSize
  modelSendWhy?: string
  modelSentVersion?: number
  weapon: boolean
  /** W134: the arm that holds things, and whether the app guessed it; unset for a body without two arms. */
  held?: HeldArmChoice
}
type WalkLook = Pick<PoseCopy, 'frontWalk' | 'sideWalk'>
/** The look a copy made now from this motion has. */
export const newWalkLook = (doc: MotionDoc): WalkLook => doc.from?.template === 'humanoid-walk' ? { frontWalk: true, sideWalk: true } : {}

export function poseDirectionFit(session: PoseSession, direction: Pick<PoseDirection, 'dir' | 'fit'>, copy: WalkLook | undefined = session.copies.find(c => c.id === session.view?.id)): MannequinFit {
  const fit = direction.fit
    ? { ...direction.fit, motionRest: session.fit.motionRest }
    : fitFacing(session.fit, session.directions[0].dir, direction.dir)
  if (copy?.frontWalk && direction.dir === 's') return { ...fit, newWalk: true }
  if (!copy?.sideWalk || direction.dir !== 'e' || session.directions[0].dir !== 's') return fit
  return { ...fit, newWalk: true, view: { ...fit.view, elevation: 0 }, sideWalk: { elevation: fit.view.elevation } }
}

/** The direction as its parts were cut, without the side walk's changes. */
export function cutFit({ sideWalk, newWalk, ...fit }: MannequinFit): MannequinFit {
  return sideWalk ? { ...fit, view: { ...fit.view, elevation: sideWalk.elevation } } : { ...fit, ...(newWalk && { newWalk }) }
}

/** W117: a walk made again with the new look. */
export const replacesWalk = (copy: PoseCopy): boolean => !!copy.legacyStage && !!copy.frontWalk

/** W111 changed only these views, so a remade walk leaves an older back view alone. */
export const NEW_WALK_DIRECTIONS: readonly Direction[] = ['s', 'e']

/** The other directions this copy makes again with its base. A walk's copy from before W166 does not say. */
export const remadeDirections = (copy: PoseCopy): readonly Direction[] => copy.redraws ?? (replacesWalk(copy) ? NEW_WALK_DIRECTIONS : [])

export type PoseAction =
  | { type: 'list' }
  /** `source.version` 0: the library motion's current draft, not confirmed yet. `arm` (W134): the arm a 공격 strikes with; unset follows the held arm. */
  | { type: 'create'; name: string; request: string; source?: { id: string; version: number }; preset?: string; template?: string; values?: Record<string, number>; arm?: 'right' | 'left'; sketch?: string }
  /** A motion made before poses came first: opens its copy, made when there is none. `dir`: the direction to make again. */
  | { type: 'migrate'; name: string; dir?: Direction }
  | { type: 'rewalk'; name: string }
  | { type: 'open' | 'discard'; id: string }
  | { type: 'preview'; id: string }
  /** W240: every direction's canvas grows by what its cuts lack. */
  | { type: 'widen'; id: string }
  | { type: 'sendModel'; id: string; hash: string; gameId: string }
  | { type: 'resizeIdle'; id: string; hash: string; cuts: number }
  | { type: 'feel'; id: string; feel: Feel }
  | { type: 'look'; id: string; dir: Direction; amount: number }
  /** `draw` (W126): confirms the pose and registers motions drawn whole from it. `confirm`: a motion already made from 부위. */
  | { type: 'confirm' | 'draw' | 'confirmCuts' | 'restoreCuts'; id: string; hash: string }

/** A motion is drawn whole from its poses. One already made from 부위 stays so until it is made again from its poses (W166). */
export const drawnWhole = ({ directions }: PoseSession): boolean => directions.every(({ registered, redrawn }) => !registered || !!redrawn)

export const modelSendNoBase = '캐릭터의 기준 그림을 먼저 확정해 주세요.'
export const modelSendRedraw = '이미 그림이 확정된 동작입니다. 새 동작의 자세는 모형으로 보낼 수 있습니다.'

export const idleCutsLocked = '그린 컷이 있어 자세 화면에서 바꿉니다'
export const noIdleTemplate = '이 몸에는 대기 틀이 없습니다'

export function hasWorkedPoseCuts(copy: PoseCopy, doc: MotionDoc): boolean {
  return !!copy.version || doc.cuts.some(c => !!c.held)
}

export function changedCutOrder(directions: PoseDirection[], cuts: MotionCut[]) {
  return directions.some(({ polishedIds: ids }) => ids && (ids.length !== cuts.length || ids.some((id, i) => cuts[i].id !== id)))
}

export const changedCutsMessage = '컷 수나 순서가 달라 손질한 그림과 맞지 않습니다. 새 구성을 쓰면 남은 컷의 손질을 보존하고 새 컷과 자세가 바뀐 컷만 다시 다듬습니다.'

export function restoreCutOrder(saved: MotionDoc, edited: MotionDoc): MotionDoc {
  const cuts = saved.cuts.map(c => edited.cuts.find(e => e.id === c.id) ?? c)
  const keys: MotionDoc['keys'] = {}
  for (const { id } of cuts) {
    const at = edited.cuts.findIndex(c => c.id === id)
    const key = at < 0 ? saved.keys[id] : edited.keys[id]
    if (key) keys[id] = key
    else if (cuts[0].id === id) keys[id] = { pose: cutPose(edited, at), ease: 'linear' }
  }
  const hit = edited.hit && cuts.some(c => c.id === edited.hit?.cutId) ? edited.hit : null
  return { ...edited, cuts, keys, hit }
}

export function poseOrigin(input: Extract<PoseAction, { type: 'create' }>) {
  if (input.sketch) return `sketch:${input.sketch}`
  if (input.source) return `library:${input.source.id}:${input.source.version}`
  if (input.preset) return `preset:${input.preset}`
  return input.template ? `template:${input.template}` : 'empty'
}

export function poseDirections(camera: PoseCamera, base: Direction): Pick<PoseDirection, 'dir' | 'flip'>[] {
  if (camera === 'quarter') return [{ dir: base }, { dir: 'ne' }, { dir: 'sw', flip: base }, { dir: 'nw', flip: 'ne' }]
  if (camera === 'side') return [{ dir: base }, { dir: 'w', flip: base }]
  return [{ dir: base }, { dir: base === 's' ? 'e' : 's' }, { dir: 'n' }, { dir: 'w', flip: 'e' }]
}
