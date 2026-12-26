import type { EditorTarget } from './editor'
import type { MannequinEdit, MannequinFit, MannequinPose } from './mannequin'

/** One row of the 모형 checks: `block` stops 확정 (the model leaves the canvas), the rest are notices. */
export interface MannequinCheckView {
  id: string
  label: string
  level: 'block' | 'notice'
  ok: boolean
  text: string
}

export interface MannequinEditorView {
  name: string
  fit: MannequinFit
  canvas: { width: number; height: number }
  /** The 04 picture the model is fitted to, as a PNG data URL. */
  picture: string
  chin?: { left: number; right: number; top: number; row: number }
  checks: MannequinCheckView[]
  hash: string
  /** The newest confirmed version, or null. */
  version: number | null
  undoId: string | null
  redoId: string | null
  lastEdit: { reason: string; author: string } | null
  /**
   * M10f: the character's direction set, when it draws more directions (the height angle is picked for them). M12c: else
   * the set a quarter or top-down game's camera gives, so the angle is picked before the set is added.
   */
  directionSet: 'top-down' | 'quarter' | null
  /** M10f: the 「기본」 height angle: the one last picked for this game's characters, else the direction set's. */
  defaultElevation: number
  /** M12c: whether the character has a part rig (05, 06); one drawn without has the 모형 alone until 「부위 리그 더하기」. */
  partRig: boolean
  /** M11f: the body plan the model reads, a newer confirmed version, and the character's own copy. */
  plan: MannequinPlanView
  /** What the action just done has to say. */
  note?: string
}

export interface MannequinPlanView {
  /** 「용 v1」. */
  name: string
  id: string
  version: number
  /** The plan's newest confirmed version when newer than the model's (「몸 틀 v2가 있음」), else null. */
  newer: number | null
  /** Why 「이 캐릭터용 몸 틀 만들기」 is off, or null. */
  copyWhy: string | null
  /** The library plan documents of that version and the newer one, for the window to read the model with. */
  documents: unknown[]
}

export type MannequinEditorAction =
  | { type: 'edit'; hash: string; reason: string; edits: MannequinEdit[] }
  | { type: 'undo' | 'redo'; hash: string; id: string }
  /** M11f: 「새 판 받기」, 「이 캐릭터용 몸 틀 만들기」. */
  | { type: 'takePlan' | 'copyPlan'; hash: string }
  /** W232 「벤드」: whether the part (and its pair) can curl. */
  | { type: 'curl'; hash: string; part: string; on: boolean }
  /** M50: 「그리기 자세에서 다시」: the plan's 그리기 자세, placed on the picture again; 체형 and 관절 stay. */
  | { type: 'drawPose'; hash: string }

/** 「자세 PNG 저장」: the guide of one pose (part colours, joint dots), 1x or 4x, alone or over the 04 picture. */
export interface MannequinPngRequest {
  hash: string
  pose: MannequinPose
  zoom: 1 | 4
  overPicture: boolean
}

type Reply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelMannequinApi {
  open(target: EditorTarget): Promise<Reply<MannequinEditorView>>
  act(target: EditorTarget, action: MannequinEditorAction): Promise<Reply<MannequinEditorView>>
  /** Asks where to save; null value when the person closed the dialog. */
  savePng(target: EditorTarget, request: MannequinPngRequest): Promise<Reply<string | null>>
}

export const MANNEQUIN_IPC = {
  open: 'mannequin-editor:open',
  act: 'mannequin-editor:act',
  savePng: 'mannequin-editor:save-png'
} as const
