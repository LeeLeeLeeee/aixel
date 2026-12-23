import { fitFacing, type MannequinFit } from './mannequin'
import type { MannequinDocView } from './mannequinLibrary'
import { cutPose, type MotionDoc, type MotionCut } from './mannequinMotion'
import { isGameMotionName } from './gameMotionNames'
import type { HeldArmChoice } from './heldArm'
import { templateById } from './motionTemplates'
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
  /** The motion this copy takes the place of: its sheet stage, or (`replacesWalk`) the old walk it is confirmed over. */
  legacyStage?: string
  /** Directions of that motion the person asked to make again too. The others keep their pictures. */
  redraws?: Direction[]
  confirmed?: Pick<MotionCut, 'id' | 'support' | 'held'>[]
  amounts?: Partial<Record<Direction, number>>
}
/** `kept`: another copy's motion holds this direction, and confirming this one leaves it as it is (W117). */
export interface PoseDirection { dir: Direction; fit?: MannequinFit; flip?: Direction; stageId?: string; polishedStage?: string; polishedIds?: string[]; ready: boolean; /** W126: its whole picture (04, or 07 for a direction) is there to draw from. */ drawable?: boolean; /** W126: `stageId` is a motion the AI draws whole. */ redrawn?: true; /** W126: that motion has its picture. */ drawn?: true; /** W126: each cut of the model sheet as it is sent. */ sheet?: string[]; registered?: boolean; kept?: true; amount: number; pictures?: string[]; models?: string[]; warnings?: string[][]; error?: string }
export interface PoseSession {
  fit: MannequinFit
  camera: PoseCamera
  copies: PoseCopy[]
  directions: PoseDirection[]
  view?: MannequinDocView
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

/** W117: a walk made again with the new look. It is confirmed in the old walk's own stage, unlike a moved sheet. */
export const replacesWalk = (copy: PoseCopy): boolean => !!copy.legacyStage && !!copy.frontWalk

/** W111 changed only these views, so a remade walk leaves an older back view alone. */
export const NEW_WALK_DIRECTIONS: readonly Direction[] = ['s', 'e']

export type PoseAction =
  | { type: 'list' }
  /** `source.version` 0: the library motion's current draft, not confirmed yet. `arm` (W134): the arm a 공격 strikes with; unset follows the held arm. */
  | { type: 'create'; name: string; request: string; source?: { id: string; version: number }; preset?: string; template?: string; values?: Record<string, number>; arm?: 'right' | 'left' }
  /** A motion made before poses came first: opens its copy, made when there is none. `dir`: the direction to make again. */
  | { type: 'migrate'; name: string; dir?: Direction }
  | { type: 'rewalk'; name: string }
  | { type: 'open' | 'discard'; id: string }
  /** `parts` (W126): the draft of the cut parts, for a motion that is drawn whole unless asked. */
  | { type: 'preview'; id: string; parts?: boolean }
  | { type: 'resizeIdle'; id: string; hash: string; cuts: number }
  | { type: 'look'; id: string; dir: Direction; amount: number }
  /** `draw` (W126): confirms the pose and registers motions drawn whole from it, without 부위. */
  | { type: 'confirm' | 'draw' | 'confirmCuts' | 'restoreCuts'; id: string; hash: string }

/**
 * W126: a new motion is drawn whole from its poses. One already made from 부위 stays so, as does a walk made again in an
 * older walk's place; a motion that hardly moves (대기) keeps the parts, which do not tremble between cuts, when there are any.
 */
export function drawnWhole(session: PoseSession): boolean {
  const copy = session.copies.find(({ id }) => id === session.view?.id)
  if (!copy || !session.directions[0].drawable) return false
  const made = session.directions.filter(({ registered }) => registered)
  if (made.length) return made.every(({ redrawn }) => redrawn)
  const doc = session.view!.document as MotionDoc
  const template = doc.from && templateById(doc.from.template)
  return !replacesWalk(copy) && (!session.directions[0].ready || ![copy.name, template?.name ?? ''].some((name) => isGameMotionName(name, 'idle')))
}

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
  if (input.source) return `library:${input.source.id}:${input.source.version}`
  if (input.preset) return `preset:${input.preset}`
  return input.template ? `template:${input.template}` : 'empty'
}

export function poseDirections(camera: PoseCamera, base: Direction): Pick<PoseDirection, 'dir' | 'flip'>[] {
  if (camera === 'quarter') return [{ dir: base }, { dir: 'ne' }, { dir: 'sw', flip: base }, { dir: 'nw', flip: 'ne' }]
  if (camera === 'side') return [{ dir: base }, { dir: 'w', flip: base }]
  return [{ dir: base }, { dir: base === 's' ? 'e' : 's' }, { dir: 'n' }, { dir: 'w', flip: 'e' }]
}
