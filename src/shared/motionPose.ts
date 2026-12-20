import type { MannequinFit } from './mannequin'
import type { MannequinDocView } from './mannequinLibrary'
import type { Direction } from './rig'

export type PoseCamera = 'side' | 'quarter' | 'top-down'
export interface PoseCopy { id: string; name: string; request: string; version?: number }
export interface PoseDirection { dir: Direction; flip?: Direction; ready: boolean; registered?: boolean; amount: number; pictures?: string[]; models?: string[]; warnings?: string[][]; error?: string }
export interface PoseSession {
  fit: MannequinFit
  camera: PoseCamera
  copies: PoseCopy[]
  directions: PoseDirection[]
  view?: MannequinDocView
  weapon: boolean
}
export type PoseAction =
  | { type: 'list' }
  | { type: 'create'; name: string; request: string; source?: { id: string; version: number }; preset?: string; template?: string; values?: Record<string, number> }
  | { type: 'open' | 'preview'; id: string }
  | { type: 'look'; id: string; dir: Direction; amount: number }
  | { type: 'confirm'; id: string; hash: string }

export function poseDirections(camera: PoseCamera, base: Direction): Pick<PoseDirection, 'dir' | 'flip'>[] {
  if (camera === 'quarter') return [{ dir: base }, { dir: 'ne' }, { dir: 'sw', flip: base }, { dir: 'nw', flip: 'ne' }]
  if (camera === 'side') return [{ dir: base }, { dir: 'w', flip: base }]
  return [{ dir: base }, { dir: base === 's' ? 'e' : 's' }, { dir: 'n' }, { dir: 'w', flip: 'e' }]
}
