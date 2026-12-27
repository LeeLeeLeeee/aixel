/** W245: 표정 화면과 main 사이. */
import type { FaceAction, FaceView } from './face'

type AssetTarget = { root: string; assetId: string }

/** `slow`: 3배 느리게. `ids`: 한 화면에 나란히 놓을 표정. */
export interface FaceGifAsk { ids: string[]; slow: boolean }
export interface AixelFacesApi {
  act(target: AssetTarget, action: FaceAction): Promise<FaceView>
  /** False: the person closed the save dialog. */
  saveGif(target: AssetTarget, ask: FaceGifAsk): Promise<boolean>
}
export const FACE_IPC = { act: 'faces:act', gif: 'faces:gif' } as const
