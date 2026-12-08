/// <reference types="vite/client" />
import type { AixelApi, AixelEditorApi, AixelExportApi } from '../shared/api'
import type { AixelRunsApi } from '../shared/runs'
import type { AixelStagesApi } from '../shared/stages'
import type { AixelStageSetupApi } from '../shared/stageSetup'

import type { AixelMotionsApi } from '../shared/motions'
import type { AixelCleanupApi } from '../shared/cleanup'

declare global {
  interface Window {
    aixel: AixelApi
    aixelEditor: AixelEditorApi
    aixelRuns: AixelRunsApi
    aixelStages: AixelStagesApi
    aixelStageSetup: AixelStageSetupApi
    aixelExport: AixelExportApi
    aixelMotions: AixelMotionsApi
    aixelCleanup: AixelCleanupApi
  }
}
