import type { BodyPlanRef } from './bodyPlan'
import type { BodyGameSize } from './bodySize'
import type { AssetViewpoint, MannequinFit, MannequinTemplateId } from './mannequin'
import type { MannequinLibraryDoc } from './mannequinMotion'
import type { BodyPlanStructureEdit } from './bodyPlanEdit'

/** M10b: 자세 모음 (`poses`) or 모형 동작 (`motion`) in the library's `mannequin/` folder. */
export type MannequinDocKind = 'poses' | 'motion'

/** One row of the library's 「자세와 동작」 card. */
export interface MannequinLibraryItem {
  kind: MannequinDocKind
  /** 빈 배열은 시점 안 정함. 자세 모음도 빈 배열이다. */
  viewpoints: AssetViewpoint[]
  id: string
  name: string
  template: MannequinTemplateId | null
  /** The body plan version the document reads (M11a 리뷰 4) and that version's name (「사람형 v1」). */
  templateVersion: number | null
  templateName: string | null
  /** Poses in a set, or cuts in a motion. */
  count: number
  totalMs: number | null
  version: number | null
  /** Why the document cannot be read, or null. */
  problem: string | null
  /** Why this item cannot be deleted, when requested by the library card. */
  removeWhy?: string | null
  /** With `removeWhy`: the character whose own copy this motion is (its 자세 screen edits it). */
  owner?: { assetId: string; name: string }
  /** Characters that reference this motion, for suggesting unset viewpoints. */
  usedBy?: { name: string; camera?: AssetViewpoint }[]
  /** With `removeWhy`: 「캐릭터 · 동작」 copies made from this motion. They keep their own poses when it is deleted. */
  startedBy?: string[]
}

export interface MannequinDocView {
  kind: MannequinDocKind
  id: string
  document: MannequinLibraryDoc
  hash: string
  version: number | null
  undoReason: string | null
  redoReason: string | null
  /** Why 판 확정 is off, or null. */
  confirmWhy: string | null
}

export type MannequinDocAction =
  | { type: 'edit'; hash: string; reason: string; document: MannequinLibraryDoc }
  | { type: 'undo' | 'redo' | 'confirm'; hash: string }

/** A character whose 모형 can show a library motion (its newest confirmed 모형 판). */
export interface PreviewModel {
  camera?: AssetViewpoint
  assetId: string
  name: string
  version: number
  fit: MannequinFit
  /** The 04 canvas. */
  canvas: { width: number; height: number }
  /** W56b: the character's confirmed 부위 has a weapon part, so the editor offers each cut's 무기 각도. */
  weapon?: boolean
}

/** 「PNG로 저장」: the motion as played, from one direction. */
export interface SheetRequest {
  hash: string
  direction: string
  elevation: number
  zoom: 1 | 2 | 4
  joints: boolean
  floor?: boolean
  /** The direction whose cuts are mirrored for `direction` (왼쪽 from 오른쪽), as the character's motion does. */
  flipFrom?: string
  /** With `preview`: the cuts as that character's 자세 screen poses them (`characterRows`); `elevation` and `flipFrom` are its own. */
  posed?: boolean
  /** A character's 모형 (its scale, ground and 04 canvas in every view); null for the template's own body. */
  preview: { assetId: string; version: number } | null
  /** The folder chosen after an earlier answer was a clash; absent to ask for one. */
  folder?: string
  /** With `folder`: replace the earlier sheet of the same name there, as one set. */
  replace?: boolean
}

/** The JSON written next to the sheet. Sizes and points are in the saved PNG's pixels. */
export interface SheetJson {
  motion: string
  direction: string
  elevation: number
  cuts: { id: string; label: string; ms: number }[]
  frameWidth: number
  frameHeight: number
  ground: { x: number; y: number }
  loop: boolean
  /** Pixels per 키 1. */
  scale: number
  zoom: number
}

export interface SheetSaved {
  kind: 'saved'
  folder: string
  files: string[]
  json: SheetJson
  /** Cut numbers (1-based) cut off at the character's 04 canvas. */
  outside: number[]
}

/** Nothing written: `folder` already holds a sheet of this name, and these files are relative to it. */
export interface SheetClash {
  kind: 'clash'
  folder: string
  overwrite: string[]
  remove: string[]
}

// ── M11b 몸 틀 ────────────────────────────────────────────

/** One row of the 「몸 틀」 group: a plan the app has, or a user plan of the library. */
export interface BodyPlanItem {
  id: string
  /** The draft's name (the app's plan: its own). */
  label: string
  builtIn: boolean
  /** Newest confirmed version that reads; null for a user plan with none. */
  version: number | null
  /** That version's own name and part count, what a new character picks (리뷰 7: not the draft's name). */
  confirmed: { label: string; parts: number } | null
  /** The draft's part count. */
  parts: number
  from: { id: string; version: number } | null
  /** Why the user plan's draft cannot be read, or null. */
  problem: string | null
  /** Confirmed versions that cannot be read, 「v2.json: …」 (리뷰 2); they are not offered anywhere. */
  broken: string[]
}

export interface BodyPlanList {
  items: BodyPlanItem[]
  /** Every confirmed user plan version that reads, for the window to read plans by id and version as the main process does. */
  documents: unknown[]
  examples: { id: string; label: string; note: string }[]
}

/**
 * What a new user plan starts from: one of the six examples, or a plan version the app or library has.
 * `{ parts }` starts the plan of a character from its confirmed 06 (the rule draft, design-m12d 3-2).
 */
export type BodyPlanSource = { example: string } | { plan: { id: string; version: number } } | { parts: string }

/** The draft of a user plan as the editor shows it. */
export interface BodyPlanDraft {
  label: string
  body: { id: string; label: string; min: number; max: number; value: number }[]
  /** Parts as written (a 좌우 짝 once, for both sides). */
  parts: { id: string; label: string; pair: boolean; size: { length: number; thick: number } }[]
}

export interface BodyPlanView {
  id: string
  draft: BodyPlanDraft
  /** M11f: the draft plan document as written (the window reads it as `~draft-<id>` to draw and pose it). */
  document: Record<string, unknown>
  hash: string
  /** M11f 편집 기록: the words of the step 되돌리기 and 다시 하기 would take back, or null. */
  undoReason: string | null
  redoReason: string | null
  /** Newest confirmed version, or null. */
  version: number | null
  /** The version 확정 makes. */
  next: number
  confirmWhy: string | null
  from: { id: string; version: number } | null
  /** Characters on this plan, by the version each reads. */
  users: { assetId: string; name: string; version: number }[]
  /** M12d: the character whose 06 this plan was started from (「부위로 몸 틀 초안 만들기」), or null. */
  forAsset: { assetId: string } | null
  /** A draft made from a drawing, including its fit for the editor overlay. */
  fromSketch?: import('./bodySketch').BodySketchOrigin | null
}

export interface BodyPlanSketchSource {
  png: string | null
  /** The 등고선 그림 kept with the draft (M31); null for older drafts or runs that left none. */
  volume: string | null
  request: string | null
}

export type BodyPlanEdit =
  | { type: 'label'; label: string }
  | { type: 'body'; id: string; min: number; max: number; value: number }
  | { type: 'size'; part: string; length: number; thick: number; axis?: 'length' | 'thick' }
  /** W75 size: the plan's game size (bodySize.ts); null takes it away (키 ×1, as 사람형). */
  | { type: 'gameSize'; size: BodyGameSize | null }
  | BodyPlanStructureEdit

export type BodyPlanAction =
  /** `run`: an AI run's change (M12d); the run's changes after its first join that one undo step. */
  | { type: 'edit'; hash: string; edit: BodyPlanEdit; run?: string }
  | { type: 'confirm'; hash: string }
  | { type: 'undo'; hash: string }
  | { type: 'redo'; hash: string }
  /** M12d: the whole document at once (an AI draft from `body_propose`), one undo step with `reason`. */
  | { type: 'replace'; hash: string; document: Record<string, unknown>; reason: string; run?: string }

type Reply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelMannequinLibraryApi {
  list(root: string, withRemoval?: boolean): Promise<Reply<MannequinLibraryItem[]>>
  startMotion(root: string, start: string | BodyPlanRef, viewpoint?: AssetViewpoint): Promise<Reply<string>>
  setViewpoints(root: string, id: string, viewpoints: AssetViewpoint[]): Promise<Reply<void>>
  startPoseSet(root: string, plan: MannequinTemplateId | BodyPlanRef): Promise<Reply<string>>
  /** One of the plan's `basicMotions` as a new motion. */
  startBasic(root: string, plan: BodyPlanRef, id: string, viewpoint?: AssetViewpoint): Promise<Reply<string>>
  /** A copy of the motion's current draft as the person's own, named 「X 사본」 without a name. */
  copyMotion(root: string, id: string, name?: string): Promise<Reply<string>>
  remove(root: string, kind: MannequinDocKind, id: string): Promise<Reply<void>>
  open(root: string, kind: MannequinDocKind, id: string): Promise<Reply<MannequinDocView>>
  act(root: string, kind: MannequinDocKind, id: string, action: MannequinDocAction): Promise<Reply<MannequinDocView>>
  previews(root: string): Promise<Reply<PreviewModel[]>>
  /** Asks for a folder (unless `request.folder`); null value when the person closed the dialog. */
  saveSheet(root: string, id: string, request: SheetRequest): Promise<Reply<SheetSaved | SheetClash | null>>
  bodies(root: string): Promise<Reply<BodyPlanList>>
  startBody(root: string, source: BodyPlanSource, label: string): Promise<Reply<string>>
  openBody(root: string, id: string): Promise<Reply<BodyPlanView>>
  bodySketchSource(root: string, id: string): Promise<Reply<BodyPlanSketchSource>>
  actBody(root: string, id: string, action: BodyPlanAction): Promise<Reply<BodyPlanView>>
  /** M12d 「확정하고 캐릭터에 쓰기」: the plan drafted from a character's 06 goes onto that character (the message to show). */
  useBody(root: string, id: string): Promise<Reply<string>>
}

export const MANNEQUIN_LIBRARY_IPC = {
  list: 'mannequin-library:list',
  startMotion: 'mannequin-library:start-motion',
  setViewpoints: 'mannequin-library:set-viewpoints',
  startPoseSet: 'mannequin-library:start-poses',
  startBasic: 'mannequin-library:start-basic',
  copyMotion: 'mannequin-library:copy-motion',
  remove: 'mannequin-library:remove',
  open: 'mannequin-library:open',
  act: 'mannequin-library:act',
  previews: 'mannequin-library:previews',
  saveSheet: 'mannequin-library:save-sheet',
  bodies: 'mannequin-library:bodies',
  startBody: 'mannequin-library:start-body',
  openBody: 'mannequin-library:open-body',
  bodySketchSource: 'mannequin-library:body-sketch-source',
  actBody: 'mannequin-library:act-body',
  useBody: 'mannequin-library:use-body'
} as const
