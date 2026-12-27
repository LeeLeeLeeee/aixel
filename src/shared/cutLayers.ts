/** W233: the layers of a drawn motion's cuts, kept beside the motion, and one of them drawn anew in one cut or in all. */
import type { JointLimb, JointVerdict } from './drawnJoints'
import type { LayerSplitFailure } from './characterLayers'

/** The same thing already drawn elsewhere: in another cut of this motion, or in the standing picture's 레이어. */
export type LayerSample = { from: 'cut'; cutId: string } | { from: 'standing' }

export type CutLayersJob =
  | { job: 'split'; cutId: string }
  /** `sample`: null when the person wants another thing; left out, the app sends the first sure one it has. */
  | { job: 'redraw'; cutIds: string[]; layerId: string; request: string; sample?: LayerSample | null; anchorId?: string; follow?: true
    /** W240: the limb it was asked for, bent another way than the 모형: the new pictures' joints are read again. */
    limb?: JointLimb }

export interface CutLayer {
  id: string
  name: string
  cells: (string | null)[]
}

export interface CutLayersCut {
  id: string
  durationMs: number
  preview: string
  /** Back to front; null when the cut has none that join to its picture as it is now. */
  layers: CutLayer[] | null
}

/** `sure`: known to be another thing than the old layer (drawn anew, or in other colors), not only another pose of it. */
export interface SampleView { sample: LayerSample; label: string; picture: string; sure: boolean }

export interface CutLayersView {
  width: number
  height: number
  draftHash: string
  cuts: CutLayersCut[]
  /** By layer id. */
  samples: Record<string, SampleView[]>
  failure: LayerSplitFailure | null
}

export interface LayerMove {
  anchorId: string
  draftHash: string
  cuts: {
    cutId: string
    /** The cut with the layer moved; null when it was not moved. */
    picture: string | null
    /** Why it was not moved; an AI draws the cuts that say `turned`. */
    why: 'sample' | 'layers' | 'turned' | 'outside' | null
  }[]
}

export type CutLayersAction =
  | { type: 'read' }
  /** The sample's layer at each cut's place of the anchor part. `apply`: put on the draft in one step. */
  | { type: 'move'; layerId: string; sample: LayerSample; anchorId?: string; draftHash: string; apply?: true }
  | { type: 'result'; runId: string }

export type CutLayersAnswer = { view?: CutLayersView; move?: LayerMove; pictures?: Record<string, string>; joints?: Record<string, JointVerdict[] | null> }
