import { useEffect, useState } from 'react'
import type { MannequinDocView, MannequinLibraryItem } from '../../shared/mannequinLibrary'

export interface LibraryMotions {
  items: MannequinLibraryItem[]
  views: ReadonlyMap<string, MannequinDocView>
}

/** Every motion of the library with its current draft, read again when `reads` changes. Null while first read. */
export function useLibraryMotions(root: string | null, reads: unknown): { motions: LibraryMotions | null; error: string; loading: boolean } {
  const [state, setState] = useState<{ motions: LibraryMotions | null; error: string; reads: unknown }>({ motions: null, error: '', reads })
  useEffect(() => {
    if (!root) return
    let active = true
    void (async () => {
      const result = await window.aixelMannequinLibrary.list(root, true)
      if (!result.ok) throw new Error(result.error)
      const items = result.value.filter(({ kind }) => kind === 'motion')
      const read = await Promise.all(items.filter((row) => !row.problem).map((row) => window.aixelMannequinLibrary.open(root, 'motion', row.id)))
      if (active) setState({ reads, motions: { items, views: new Map(read.flatMap((r) => r.ok ? [[r.value.id, r.value]] : [])) }, error: '' })
    })().catch((error: unknown) => {
      if (active) setState((now) => ({ ...now, reads, error: `동작 읽기 실패 · ${error instanceof Error ? error.message : String(error)}` }))
    })
    return () => { active = false }
  }, [root, reads])
  return { ...state, loading: state.reads !== reads }
}
