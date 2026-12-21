import { useEffect, useState } from 'react'
import type { StageTarget } from '../../../shared/stages'
import type { PendingTileEdits, TileWorkspaceEdit, TileWorkspaceView } from '../../../shared/tileWorkspace'
import { loadImage, pixels } from '../../common/images'
import { watchPendingEdits } from '../../common/pendingEdits'
import { cellKey, pixelChanges } from './pixelChanges'
import { failureWords, untilSaved } from './mapSaves'

interface PixelLine {
  queue: Promise<void>
  waiting: TileWorkspaceEdit[]
  hash: string | null
  layout: string
  before: Record<string, string>
  stored: PendingTileEdits | null
  backedUp: boolean
  busy: boolean
  failed: string | null
}

const lines = new Map<string, PixelLine>()

if (typeof window !== 'undefined') watchPendingEdits(() => {
  const pending = [...lines.values()].filter(line => line.waiting.length)
  return pending.length ? { name: '타일 픽셀', stored: pending.every(line => line.backedUp) } : null
})

// Only decode the affected pieces when a save fails. A cell written earlier in this queue already
// has its updated base colour, even if a second window changed the picture before our next read.
async function rememberColors(line: PixelLine, base: TileWorkspaceView | null): Promise<void> {
  const images = new Map<string, ImageData>()
  for (const edit of line.waiting) {
    if (edit.kind !== 'paint') continue
    for (const cell of edit.cells) {
      const key = cellKey(edit.cut, cell)
      if (line.before[key]) continue
      let image = images.get(edit.cut)
      if (!image) {
        const cut = base?.cuts.find(cut => cut.id === edit.cut)
        if (!cut) throw new Error('처음 칠한 조각을 찾지 못했습니다.')
        image = pixels(await loadImage(cut.preview))
        images.set(edit.cut, image)
      }
      const i = (cell.y * image.width + cell.x) * 4
      line.before[key] = '#' + [...image.data.slice(i, i + 3)].map(v => v.toString(16).padStart(2, '0')).join('')
    }
  }
}

function lineOf(key: string): PixelLine {
  const existing = lines.get(key)
  if (existing) return existing
  const line: PixelLine = { queue: Promise.resolve(), waiting: [], hash: null, layout: '', before: {}, stored: null, backedUp: false, busy: false, failed: null }
  lines.set(key, line)
  return line
}

function layout(view: TileWorkspaceView): string {
  return JSON.stringify([view.layerId, view.tiles, view.cuts.map(({ id, width, height }) => [id, width, height])])
}

export function usePixelSaves(key: string, target: StageTarget) {
  const line = lineOf(key)
  const [finish, setFinish] = useState<TileWorkspaceView | null>(null)
  const [waiting, setWaiting] = useState(line.busy)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const read = async () => {
    const data = await window.aixelStages.readTileWorkspace(target)
    return data?.tiles?.length === 16 ? data : null
  }

  const restore = async (): Promise<void> => {
    if (line.waiting.length) return
    const saved = await window.aixelStages.readPendingTiles(target)
    if (!saved) return
    line.stored = saved
    line.backedUp = true
    line.hash = saved.hash
    line.layout = saved.layout
    line.before = { ...saved.before }
    line.waiting = [...saved.waiting]
    line.failed = '이전에 저장하지 못한 획을 자산에서 불러왔습니다.'
  }

  useEffect(() => {
    let live = true
    void line.queue.then(async () => {
      const view = await read()
      if (!live) return
      if (!line.waiting.length) {
        line.hash = view?.hash ?? null
        line.failed = null
        await restore()
      }
      if (live) setFinish(view)
    }).catch(cause => { if (live) line.failed = failureWords(cause) }).finally(() => {
      if (!live) return
      setFailed(line.failed)
      setWaiting(false)
    })
    return () => { live = false }
  }, [key])

  // A refusal leaves the head AND all later strokes pending. Only an explicit reapply can switch their base.
  const save = (action: 'retry' | 'reapply' | 'reload'): void => {
    if (line.busy) return
    line.busy = true
    line.backedUp = false
    setBusy(true)
    line.queue = untilSaved(line.queue.then(async () => {
      let base = finish
      try {
        if (action !== 'retry' || !line.waiting.length) {
          const fresh = await read()
          if (!fresh) throw new Error('마무리 작업본을 다시 읽지 못함')
          if (action === 'reapply' && line.waiting.length) {
            if (line.layout !== layout(fresh)) throw new Error('조각 구성이 달라 다시 적용할 수 없습니다.')
            line.waiting = pixelChanges(line.waiting, line.before)
          }
          if (action === 'reload') line.waiting.length = 0
          base = fresh
          line.before = {}
          line.hash = fresh.hash
          setFinish(fresh)
        }
        while (line.waiting.length) {
          if (!line.hash) throw new Error('마무리 작업본이 없음')
          const reply = await window.aixelStages.editTileWorkspace(target, line.hash, line.waiting[0])
          if (!reply.ok) throw new Error(reply.error)
          const saved = line.waiting.shift()!
          if (saved.kind === 'paint') {
            for (const cell of saved.cells) line.before[cellKey(saved.cut, cell)] = cell.color.toLowerCase()
          }
          line.hash = reply.stage.savedHash
          const view = await read()
          if (!view) throw new Error('마무리 작업본을 다시 읽지 못함')
          if (!line.waiting.length) line.hash = view.hash
          setFinish(view)
        }
        line.failed = null
      } catch (cause) {
        line.failed = failureWords(cause)
      }
      try {
        if (line.waiting.length) {
          if (!line.hash) throw new Error('기준 판을 읽지 못함')
          await rememberColors(line, base)
          const next: PendingTileEdits = { schemaVersion: 1, id: line.stored?.id ?? crypto.randomUUID(),
            hash: line.hash, layout: line.layout, before: line.before, waiting: line.waiting }
          await window.aixelStages.savePendingTiles(target, line.stored, next)
          line.stored = structuredClone(next)
          line.backedUp = true
          line.failed += ' · 자산에 보관함'
        } else if (line.stored) {
          await window.aixelStages.savePendingTiles(target, line.stored, null)
          line.stored = null
          await restore()
        }
      } catch (cause) {
        line.failed = [line.failed, '보관 파일을 갱신하지 못함', failureWords(cause)].filter(Boolean).join(' · ')
      } finally {
        line.busy = false
        setBusy(false)
        setFailed(line.failed)
      }
    }))
  }

  const edit = (change: TileWorkspaceEdit): void => {
    if (!finish || line.failed) return
    if (!line.busy) {
      line.layout = layout(finish)
      line.before = {}
    }
    line.waiting.push(change)
    save('retry')
  }
  return { line, finish, waiting, busy, failed, edit, save }
}
