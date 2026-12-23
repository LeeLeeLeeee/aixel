// Where a part of a picture is, as fractions of the picture measured from its top left.
export interface PictureBox { x: number; y: number; width: number; height: number }
export type PictureRegion = {
  id: string
  part: 'feature'
  name: string
} & (
  | { visibility: 'hidden' | 'uncertain' }
  | { visibility: 'visible'; mode: 'tone' | 'detail'; sample: PictureBox; outline: [number, number][] }
) | {
  id: string
  box: PictureBox
  outline?: [number, number][] // inner contour in the same coordinates as box, required for editing
  part: 'face' | 'hand' | 'color' | 'foot'
}
/** What of the confirmed character has to stay in every cut. */
export interface PictureFeature { id: string; name: string; note: string; sample?: PictureBox & { erase?: PictureBox[] } }
