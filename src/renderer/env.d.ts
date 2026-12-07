/// <reference types="vite/client" />
import type { AixelApi, AixelEditorApi } from '../shared/api'

declare global {
  interface Window {
    aixel: AixelApi
    aixelEditor: AixelEditorApi
  }
}
