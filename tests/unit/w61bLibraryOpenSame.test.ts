/**
 * W61b: opening a whole library (what the library screen asks for: the list rows and every asset's stages) gives the
 * same answer before and after the speed work, on a real library (the kit one). Runs only with
 * `AIXEL_SAME_LIBRARY=<library folder>` and `AIXEL_SAME_BASELINE=<json file>`: the first run (on the old code) writes
 * the baseline, later runs compare with it. The library is copied first, so the folder given is never changed.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listAssetIds, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { listStages } from '../../src/core/stages/state'
import { summarizeAssets } from '../../src/core/summary'

registerBuiltinMethods()

const library = process.env.AIXEL_SAME_LIBRARY
const baseline = process.env.AIXEL_SAME_BASELINE

/** The library screen's answer, with the copy's folder and the check times taken out so two opens compare. */
async function openWhole(root: string): Promise<Record<string, string>> {
  const lib = await openLibrary(root)
  const ids = await listAssetIds(lib)
  const [rows, ...stages] = await Promise.all([summarizeAssets(lib), ...ids.map((assetId) =>
    listStages({ root, assetId }).then((value) => ({ ok: true, value }), (error: unknown) => ({ ok: false, error: String(error) })))])
  const out: Record<string, string> = {
    rows: JSON.stringify(rows.map((row) => ({ ...row, previewPng: row.previewPng?.toString('base64') ?? null })))
  }
  for (const [i, assetId] of ids.entries()) out[assetId] = JSON.stringify(stages[i])
  // The time a check ran is the only part that changes from one open to the next.
  return Object.fromEntries(Object.entries(out).map(([key, text]) =>
    [key, text.replaceAll(root, '<library>').replace(/"checkedAt":"[^"]*"/g, '"checkedAt":"<time>"')]))
}

describe.skipIf(!library || !baseline)('W61b 라이브러리 열기 결과가 고치기 전과 같음', () => {
  it('키트 라이브러리: 처음 연 것과 두 번 다시 연 것이 모두 기준과 같음', { timeout: 600_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'w61b-same-'))
    try {
      const root = join(dir, 'lib')
      execFileSync('cp', ['-cR', `${library}/`, root])
      // The first open makes the stages' first working copies, so it is compared on its own.
      const made = await openWhole(root)
      const opened = [await openWhole(root), await openWhole(root)]
      if (!existsSync(baseline!)) {
        writeFileSync(baseline!, JSON.stringify({ made, opened: opened[0] }))
        return
      }
      const before = JSON.parse(readFileSync(baseline!, 'utf8')) as { made: Record<string, string>; opened: Record<string, string> }
      for (const [now, then] of [[made, before.made], ...opened.map((o) => [o, before.opened])]) {
        expect(Object.keys(now).sort()).toEqual(Object.keys(then).sort())
        for (const key of Object.keys(then)) expect(now[key], key).toBe(then[key])
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
