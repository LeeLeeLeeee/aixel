// Helpers every migration shares: the one-character `aixel migrate` (migrate.ts), the kinds (migrateKinds.ts), the part
// rig format (migratePartrig.ts) and the batch commands (migration.ts).

import type { AssetHandle } from './asset'
import { listProfiles, readProfile, type Library } from './library'
import type { PixelDocument } from './methods/pixel/document'
import { blankImage, pixelAt, type Rgba } from './png'
import { StageStore, type InputRef } from './stage'

/** The lock file a migration leaves in the game's `art/make/<name>/`. Only `aixel migrate` writes it. */
export const LOCK_FILE = 'aixel-managed.json'

/** One difference between the migrated asset and the game's last hand-edited pictures. Any one defers the migration. */
export interface MigrationDifference {
  motion: string
  /** 1-based; null when the whole motion differs (size, count). */
  frame: number | null
  /** Which picture the migrated frame was compared with. */
  against: string
  text: string
}

export class MigrationDeferred extends Error {
  constructor(readonly differences: MigrationDifference[], readonly notes: string[]) {
    super(`옮긴 결과가 게임의 마지막 손수정본과 달라 이전을 미뤘습니다(차이 ${differences.length}곳). 게임 사본과 라이브러리는 바꾸지 않았습니다.\n` +
      differences.slice(0, 20).map((d) => `- ${d.motion}${d.frame === null ? '' : ` ${d.frame}번째 컷`} · ${d.against}: ${d.text}`).join('\n') +
      (differences.length > 20 ? `\n- 외 ${differences.length - 20}곳` : ''))
  }
}

export class MissingMigrationProfile extends Error {
  constructor(gameId: string) {
    super(`게임 프로필이 라이브러리에 없습니다: ${gameId}`)
  }
}

export async function migrationProfile(lib: Library, gameId?: string) {
  if (gameId !== undefined) {
    if (!gameId || gameId.startsWith('.') || /[/\\]/.test(gameId)) throw new Error('게임 프로필 ID가 올바르지 않습니다')
    const profile = await readProfile(lib, gameId).catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new MissingMigrationProfile(gameId)
      throw error
    })
    if (profile.gameId !== gameId) throw new Error(`게임 프로필 ID가 파일 이름과 다릅니다: ${gameId}`)
    return profile
  }
  const profiles = await listProfiles(lib)
  if (profiles.length > 1) throw new Error(`게임 프로필이 여러 개입니다. --profile로 고르세요 (${profiles.map(({ gameId }) => gameId).join(', ')})`)
  return profiles[0] ?? null
}

/** Cells whose colour (or transparency) differ; -1 when the sizes differ. */
export function countDifferentCells(a: Rgba, b: Rgba): number {
  if (a.width !== b.width || a.height !== b.height) return -1
  let cells = 0
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (pixelAt(a, x, y) !== pixelAt(b, x, y)) cells++
  return cells
}

export function crop(src: Rgba, x0: number, y0: number, width: number, height: number): Rgba {
  const out = blankImage(width, height)
  for (let y = 0; y < height; y++) {
    const from = ((y0 + y) * src.width + x0) * 4
    out.data.set(src.data.subarray(from, from + width * 4), y * width * 4)
  }
  return out
}

export async function confirmMigrationStage(asset: AssetHandle, stageId: string, doc: PixelDocument, inputs: InputRef[] = []) {
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'tool:migrate', { inputs, startedFrom: null })
  return stage.commitVersion('human')
}
