/** W245: 표정 하나나 여럿을 한 GIF로. 이름은 그리지 않아 이름을 가리고 보여 줄 때도 쓴다. */
import type { FaceView } from '../../shared/face'
import type { FaceGifAsk } from '../../shared/faceApi'
import { cutAt } from '../../shared/facePlay'
import { encodeGif, type GifFrame } from '../../shared/gif'
import { blankImage, decodePng, paste, type Rgba } from '../png'

const SLOW = 3
const SCALE = 2
export function faceGif(view: FaceView, { ids, slow }: FaceGifAsk): { bytes: Uint8Array; name: string } {
  const picked = view.expressions.flatMap(({ id, name, motion }) => ids.includes(id) && motion ? [{ name, motion }] : [])
  if (!picked.length) throw new Error('GIF로 저장할 표정이 없습니다')
  const waiting = picked.find(({ motion }) => motion.cuts.some((cut) => !motion.pictures[cut.same ?? cut.id]))
  if (waiting) throw new Error(`「${waiting.name}」에 아직 그리지 않은 컷이 있습니다`)
  const images = picked.map(({ motion }) => new Map(Object.entries(motion.pictures).map(([id, url]): [string, Rgba] => [id, decodePng(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))])))
  // 짧은 표정은 평온에서 기다린다. 어느 표정이든 컷이 바뀌는 때마다 한 장이다.
  const starts = picked.flatMap(({ motion }) => motion.cuts.reduce((at, { ms }) => [...at, at[at.length - 1] + ms], [0]))
  const times = [...new Set(starts)].sort((a, b) => a - b)
  const frames = times.slice(0, -1).map((time, i): GifFrame => {
    const sheet = blankImage(view.width * picked.length, view.height)
    picked.forEach(({ motion }, at) => paste(sheet, images[at].get(cutAt(motion.cuts, time))!, view.width * at, 0))
    return { rgba: sheet.data, ms: (times[i + 1] - time) * (slow ? SLOW : 1) }
  })
  const result = encodeGif({ width: view.width * picked.length, height: view.height }, frames, SCALE)
  if (!result.ok) throw new Error(result.reason === 'colors' ? '색이 256가지를 넘어 GIF로 저장하지 못합니다' : 'GIF로 저장하지 못했습니다')
  return { bytes: result.bytes, name: picked.length === 1 ? picked[0].name : '표정 모음' }
}
