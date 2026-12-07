/// <reference types="vite/client" />
import type { AixelApi } from '../shared/api'

declare global {
  interface Window {
    aixel: AixelApi
  }
}
