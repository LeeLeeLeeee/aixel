import { useEffect, useRef, useState } from 'react'
import { cutJump, type CutBox, type CutJump, type SequenceMotion, type SequenceRoom } from '../../../shared/sequence'
import { finishedUrl, useFinishShown } from '../../common/finish'
import { loadImage, pixels } from '../../common/images'
import type { LineCut } from './line'

/** `raw`: the cut as drawn, for measuring. `shown`: as it goes to the game. */
export interface CutPicture { shown: HTMLImageElement; raw: ImageData; drawn: CutBox }

function drawnBox({ width, height, data }: ImageData): CutBox {
  const box = { left: width, top: height, right: -1, bottom: -1 }
  for (let i = 0; i < width * height; i++) {
    if (!data[i * 4 + 3]) continue
    const [x, y] = [i % width, Math.floor(i / width)]
    box.left = Math.min(box.left, x)
    box.right = Math.max(box.right, x)
    box.top = Math.min(box.top, y)
    box.bottom = Math.max(box.bottom, y)
  }
  return box
}

async function readCut(preview: string, { finish, width, height }: SequenceMotion, after: boolean): Promise<CutPicture> {
  const raw = pixels(await loadImage(preview))
  const shown = finish && after ? await finishedUrl(preview, finish, { width, height }).catch(() => preview) : preview
  return { shown: await loadImage(shown), raw, drawn: drawnBox(raw) }
}

interface ReadMotions { motions: SequenceMotion[]; pictures: ReadonlyMap<string, CutPicture>; after: boolean }

/** The motions on the screen with every cut's picture by its `preview`. New ones take over once all their pictures are read. */
export function useMotionPictures(): { read: ReadMotions | null; show: (motions: SequenceMotion[]) => Promise<void> } {
  const [after] = useFinishShown()
  const [read, setRead] = useState<ReadMotions | null>(null)
  const latest = useRef(0)
  const show = async (motions: SequenceMotion[]): Promise<void> => {
    const turn = ++latest.current
    const had = read?.after === after ? read.pictures : null
    const pictures = await Promise.all(motions.flatMap((motion) => motion.cuts.map(async ({ preview }) =>
      [preview, had?.get(preview) ?? await readCut(preview, motion, after)] as const)))
    if (turn === latest.current) setRead({ motions, pictures: new Map(pictures), after })
  }
  useEffect(() => { if (read && read.after !== after) void show(read.motions) }, [after])
  useEffect(() => () => { latest.current++ }, [])
  return { read, show }
}

export function useRoomPictures(room: SequenceRoom | null): HTMLImageElement[] | null {
  const [read, setRead] = useState<{ room: SequenceRoom; images: HTMLImageElement[] } | null>(null)
  useEffect(() => {
    if (!room) return
    let live = true
    void Promise.all(room.pictures.map(({ src }) => loadImage(src))).then((images) => { if (live) setRead({ room, images }) }, () => undefined)
    return () => { live = false }
  }, [room])
  return room && read?.room === room ? read.images : null
}

/** Reads each pair of cuts once. */
export function useJumps(pictures: ReadonlyMap<string, CutPicture>): (a: LineCut, b: LineCut) => CutJump | null {
  const known = useRef(new Map<string, CutJump>())
  return (a, b) => {
    const [from, to] = [pictures.get(a.cut.preview), pictures.get(b.cut.preview)]
    if (!from || !to) return null
    const key = `${a.motion.hash}/${a.cut.id}/${b.motion.hash}/${b.cut.id}`
    const jump = known.current.get(key) ?? cutJump({ picture: from.raw, floor: a.motion.floor, places: a.cut.places },
      { picture: to.raw, floor: b.motion.floor, places: b.cut.places })
    known.current.set(key, jump)
    return jump
  }
}
