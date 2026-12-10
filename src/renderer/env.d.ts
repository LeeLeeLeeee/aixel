/// <reference types="vite/client" />
import type { AixelApi, AixelEditorApi, AixelExportApi } from '../shared/api'
import type { AixelRunsApi } from '../shared/runs'
import type { AixelStagesApi } from '../shared/stages'
import type { AixelStageSetupApi } from '../shared/stageSetup'

import type { AixelMotionsApi } from '../shared/motions'
import type { AixelCleanupApi } from '../shared/cleanup'

import type { AixelEffectEditorApi } from '../shared/effects/editor'
import type { AixelPaintEditorApi } from '../shared/paintEditor'
import type { AixelSceneApi } from '../shared/sceneEditor'
import type { AixelMannequinApi } from '../shared/mannequinEditor'
import type { AixelMannequinLibraryApi } from '../shared/mannequinLibrary'
import type { AixelPalettesApi } from '../shared/palettes'
import type { AixelBodySketchApi } from '../shared/bodySketchRuns'
import type { AixelEffectStageApi } from '../shared/effectStage'
import type { AixelEffectPathApi } from '../shared/effectPaths'
import type { AixelEffectSetsApi } from '../shared/effectSets'
import type { AixelStartShapesApi } from '../shared/startShapes'
import type { AixelValueCandidatesApi } from '../shared/valueCandidates'

declare global {
  interface Window {
    aixel: AixelApi
    aixelEditor: AixelEditorApi
    aixelEffectEditor: AixelEffectEditorApi
    aixelPaintEditor: AixelPaintEditorApi
    aixelRuns: AixelRunsApi
    aixelStages: AixelStagesApi
    aixelStageSetup: AixelStageSetupApi
    aixelExport: AixelExportApi
    aixelMotions: AixelMotionsApi
    aixelScene: AixelSceneApi
    aixelMannequin: AixelMannequinApi
    aixelMannequinLibrary: AixelMannequinLibraryApi
    aixelCleanup: AixelCleanupApi
    aixelPalettes: AixelPalettesApi
    aixelBodySketch: AixelBodySketchApi
    aixelEffectStage: AixelEffectStageApi
    aixelEffectPath: AixelEffectPathApi
    aixelEffectSets: AixelEffectSetsApi
    aixelStartShapes: AixelStartShapesApi
    aixelValueCandidates: AixelValueCandidatesApi
  }
}
