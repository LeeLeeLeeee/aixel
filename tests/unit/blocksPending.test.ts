import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openBlockEdits } from '../../src/core/blockEdits'
import * as fsx from '../../src/core/fsx'
import type { BlockWrite } from '../../src/shared/blocks'

function stroke(queueId: string, cell: number): BlockWrite {
  return { queueId, picture: 'one', direction: 's', patch: { brush: { [cell]: 'head' }, put: [], remove: [], items: null } }
}

it('두 창이 보관한 덩어리 획은 소유한 창만 바꾸고 닫은 뒤에는 각각 이어서 연다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'blocks-windows-'))
  try {
    const a = await openBlockEdits(dir)
    await a.keep([stroke(a.id, 1)])
    const b = await openBlockEdits(dir)
    expect(b.waiting).toEqual([])
    await expect(b.keep([stroke(a.id, 2)])).rejects.toThrow('다른 창')
    await b.keep([stroke(b.id, 3)])
    await a.close()
    const first = await openBlockEdits(dir)
    expect(first.waiting).toEqual([stroke(a.id, 1)])
    await b.close()
    const second = await openBlockEdits(dir)
    expect(second.waiting).toEqual([stroke(b.id, 3)])
    await first.keep([])
    await first.close()
    await second.close()
    const rest = await openBlockEdits(dir)
    expect(rest.waiting).toEqual([stroke(b.id, 3)])
    await rest.keep([])
    await rest.close()
    expect(await readdir(join(dir, '.pending-edits'))).toEqual([])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('자산에 다음 획을 보관할 수 없을 때도 이미 쓴 대기열은 없어지지 않는다', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'blocks-full-'))
  try {
    const a = await openBlockEdits(dir)
    await a.keep([stroke(a.id, 1)])
    vi.spyOn(fsx, 'writeJsonAtomic').mockRejectedValueOnce(new Error('ENOSPC'))
    await expect(a.keep([stroke(a.id, 1), stroke(a.id, 2)])).rejects.toThrow('ENOSPC')
    await a.close()
    const fresh = await openBlockEdits(dir)
    expect(fresh.waiting).toEqual([stroke(a.id, 1)])
    await fresh.close()
  } finally {
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  }
})
