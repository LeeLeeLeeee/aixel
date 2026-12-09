import { finishOn, type FinishSettings } from '../../../shared/finish'
import { finishEdits } from './tools/finish'

/** An RGBA picture: core `Rgba`, or a canvas `ImageData` in the window. Nothing here uses Node. */
export interface FinishPicture<D extends Uint8Array | Uint8ClampedArray = Uint8Array | Uint8ClampedArray> {
  width: number
  height: number
  data: D
}

/**
 * M14b: the finished copy of a picture the asset sends to the game (the input is left as it is). A sheet is cut into
 * `frame`-sized cuts and each cut is finished on its own, so an outline never runs from one cut into the next.
 * Off settings or an empty palette give the input back.
 */
export function finishImage<D extends Uint8Array | Uint8ClampedArray>(image: FinishPicture<D>, palette: readonly string[],
  settings: FinishSettings | null | undefined, frame: { width: number; height: number } = image): FinishPicture<D> {
  if (!finishOn(settings) || !palette.length || frame.width < 1 || frame.height < 1) return image
  const data = image.data.slice() as D
  const { width: fw, height: fh } = frame
  for (let ty = 0; ty + fh <= image.height; ty += fh) {
    for (let tx = 0; tx + fw <= image.width; tx += fw) {
      const cells: (string | null)[] = []
      for (let y = 0; y < fh; y++) {
        for (let x = 0; x < fw; x++) {
          const i = ((ty + y) * image.width + tx + x) * 4
          cells.push(data[i + 3] === 0 ? null : `#${[data[i], data[i + 1], data[i + 2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`)
        }
      }
      for (const edit of finishEdits({ width: fw, height: fh, cells }, palette, settings)) {
        const i = ((ty + edit.y) * image.width + tx + edit.x) * 4
        if (edit.after === null) {
          data.fill(0, i, i + 4)
          continue
        }
        data[i] = parseInt(edit.after.slice(1, 3), 16)
        data[i + 1] = parseInt(edit.after.slice(3, 5), 16)
        data[i + 2] = parseInt(edit.after.slice(5, 7), 16)
        data[i + 3] = 255
      }
    }
  }
  return { width: image.width, height: image.height, data }
}
