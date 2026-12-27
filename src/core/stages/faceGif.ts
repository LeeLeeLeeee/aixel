/** W245: 표정 하나나 여럿을 한 GIF로. 이름은 그리지 않아 이름을 가리고 보여 줄 때도 쓴다. */
import type { FaceView } from '../../shared/face'
import type { FaceGifAsk } from '../../shared/faceApi'
import { cutAt } from '../../shared/facePlay'
import { encodeGif, type GifFrame } from '../../shared/gif'
import { blankImage, decodePng, paste, type Rgba } from '../png'

const SLOW = 3
const SHORTEST = 20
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
  const end = times[times.length - 1]
  // GIF는 20ms보다 짧은 장을 받지 않는다. 그보다 가까이 바뀌는 컷은 한 장으로 묶고 마지막 모습을 그린다.
  const shots: { at: number; show: number }[] = []
  for (const time of times.slice(0, -1)) {
    const last = shots[shots.length - 1]
    if (last && (time - last.at < SHORTEST || end - time < SHORTEST)) last.show = time
    else shots.push({ at: time, show: time })
  }
  const frames = shots.map(({ at, show }, i): GifFrame => {
    const sheet = blankImage(view.width * picked.length, view.height)
    picked.forEach(({ motion }, n) => paste(sheet, images[n].get(cutAt(motion.cuts, show))!, view.width * n, 0))
    return { rgba: sheet.data, ms: ((shots[i + 1]?.at ?? end) - at) * (slow ? SLOW : 1) }
  })
  const result = encodeGif({ width: view.width * picked.length, height: view.height }, frames, SCALE)
  if (!result.ok) throw new Error(result.reason === 'colors' ? '색이 256가지를 넘어 GIF로 저장하지 못합니다' : 'GIF로 저장하지 못했습니다')
  return { bytes: result.bytes, name: picked.length === 1 ? picked[0].name : '표정 모음' }
}
