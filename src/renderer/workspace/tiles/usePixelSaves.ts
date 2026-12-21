import { useEffect, useState } from 'react'
import type { StageTarget } from '../../../shared/stages'
import type { TileWorkspaceEdit, TileWorkspaceView } from '../../../shared/tileWorkspace'
import { failureWords, untilSaved } from './mapSaves'

interface PixelLine {
  queue: Promise<void>
  waiting: TileWorkspaceEdit[]
  hash: string | null
  layout: string
  busy: boolean
  failed: string | null
}

const lines = new Map<string, PixelLine>()

function lineOf(key: string): PixelLine {
  const existing = lines.get(key)
  if (existing) return existing
  const line = { queue: Promise.resolve(), waiting: [], hash: null, layout: '', busy: false, failed: null }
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

  useEffect(() => {
    let live = true
    void line.queue.then(read).catch(() => null).then((view) => {
      if (!live) return
      if (!line.waiting.length) {
        line.hash = view?.hash ?? null
        if (view) line.failed = null
      }
      setFinish(view)
      setFailed(line.failed)
      setWaiting(false)
    })
    return () => { live = false }
  }, [key])

  // A refusal leaves the head AND all later strokes pending. Only an explicit reapply can switch their base.
  const save = (action: 'retry' | 'reapply' | 'reload'): void => {
    if (line.busy) return
    line.busy = true
    setBusy(true)
    line.queue = untilSaved(line.queue.then(async () => {
      try {
        if (action !== 'retry' || !line.waiting.length) {
          const fresh = await read()
          if (!fresh) throw new Error('마무리 작업본을 다시 읽지 못함')
          if (action === 'reapply' && line.waiting.length && (line.layout !== layout(fresh) || line.waiting.some((edit) => edit.kind !== 'paint'))) {
            throw new Error('다른 작업본에는 같은 조각의 칠하기만 다시 적용할 수 있습니다.')
          }
          if (action === 'reload') line.waiting.length = 0
          line.hash = fresh.hash
          setFinish(fresh)
        }
        while (line.waiting.length) {
          if (!line.hash) throw new Error('마무리 작업본이 없음')
          const reply = await window.aixelStages.editTileWorkspace(target, line.hash, line.waiting[0])
          if (!reply.ok) throw new Error(reply.error)
          line.waiting.shift()
          line.hash = reply.stage.draft?.documentHash ?? null
          const view = await read()
          if (!view) throw new Error('마무리 작업본을 다시 읽지 못함')
          setFinish(view)
        }
        line.failed = null
      } catch (cause) {
        line.failed = failureWords(cause)
      } finally {
        line.busy = false
        setBusy(false)
        setFailed(line.failed)
      }
    }))
  }

  const edit = (change: TileWorkspaceEdit): void => {
    if (!finish || line.failed) return
    if (!line.waiting.length) line.layout = layout(finish)
    line.waiting.push(change)
    save('retry')
  }
  return { line, finish, waiting, busy, failed, edit, save }
}
