/// <reference types="vite/client" />
import type { AixelApi, AixelEditorApi, AixelExportApi } from '../shared/api'
import type { AixelRunsApi } from '../shared/runs'
import type { AixelDesignRedrawApi, AixelStagesApi } from '../shared/stages'
import type { AixelStageSetupApi } from '../shared/stageSetup'

import type { AixelMotionsApi } from '../shared/motions'
import type { AixelSequenceApi } from '../shared/sequence'
import type { AixelCleanupApi } from '../shared/cleanup'

import type { AixelEffectEditorApi } from '../shared/effects/editor'
import type { AixelPaintEditorApi } from '../shared/paintEditor'
import type { AixelSceneApi } from '../shared/sceneEditor'
import type { AixelMannequinApi } from '../shared/mannequinEditor'
import type { AixelMannequinLibraryApi } from '../shared/mannequinLibrary'
import type { AixelPalettesApi } from '../shared/palettes'
import type { AixelStylesApi } from '../shared/styles'
import type { AixelBodySketchApi } from '../shared/bodySketchRuns'
import type { AixelEffectStageApi } from '../shared/effectStage'
import type { AixelEffectPathApi } from '../shared/effectPaths'
import type { AixelEffectSetsApi } from '../shared/effectSets'
import type { AixelStartShapesApi } from '../shared/startShapes'
import type { AixelOptionLabApi } from '../shared/optionLab'
import type { AixelPropTemplatesApi } from '../shared/propTemplates'
import type { AixelEffectTemplatesApi } from '../shared/effectLayerTemplates'
import type { AixelValueCandidatesApi } from '../shared/valueCandidates'
import type { AixelOpenApi } from '../shared/openRequest'

import type { AixelErrorsApi } from '../shared/errors'

declare global {
  interface Window {
    aixel: AixelApi
    aixelErrors: AixelErrorsApi
    aixelOpen: AixelOpenApi
    aixelEditor: AixelEditorApi
    aixelEffectEditor: AixelEffectEditorApi
    aixelPaintEditor: AixelPaintEditorApi
    aixelBlocks: import('../shared/blocks').BlockApi
    aixelRuns: AixelRunsApi
    aixelStages: AixelStagesApi
    aixelStageSetup: AixelStageSetupApi
    aixelExport: AixelExportApi
    aixelMotions: AixelMotionsApi
    aixelTrail: import('../shared/trail').AixelTrailApi
    aixelFaces: import('../shared/faceApi').AixelFacesApi
    aixelSequence: AixelSequenceApi
    aixelScene: AixelSceneApi
    aixelMannequin: AixelMannequinApi
    aixelMannequinLibrary: AixelMannequinLibraryApi
    aixelCleanup: AixelCleanupApi
    aixelPalettes: AixelPalettesApi
    aixelStyles: AixelStylesApi
    aixelOptionLab: AixelOptionLabApi
    aixelDesignRedraw: AixelDesignRedrawApi
    aixelBodySketch: AixelBodySketchApi
    aixelEffectStage: AixelEffectStageApi
    aixelEffectPath: AixelEffectPathApi
    aixelEffectSets: AixelEffectSetsApi
    aixelStartShapes: AixelStartShapesApi
    aixelPropTemplates: AixelPropTemplatesApi
    aixelEffectTemplates: AixelEffectTemplatesApi
    aixelValueCandidates: AixelValueCandidatesApi
  }
}
