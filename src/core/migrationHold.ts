import { withMetaLock } from './stageLock'
import { join } from 'node:path'
import type { MigrationHold, MigrationPreparedHead } from '../shared/migration'
import { exists, readJson, writeJsonAtomic } from './fsx'
import { asInt, asRecord, asString } from '../shared/json'

/** `meta.json` field `migration` (docs/contracts/m7a-migrate.md 3절 「이전 중인 에셋」). */
export function parseMigrationHold(value: unknown): MigrationHold {
  const raw = asRecord(value, 'meta.json migration')
  const state = raw.state
  if (state !== 'preparing' && state !== 'prepared' && state !== 'deferred') throw new Error(`meta.json migration.state: 모르는 상태 ${String(state)}`)
  return {
    planId: asString(raw.planId, 'migration.planId'),
    entryId: asString(raw.entryId, 'migration.entryId'),
    sourceRoot: asString(raw.sourceRoot, 'migration.sourceRoot'),
    ...(raw.registeredDir === undefined ? {} : { registeredDir: asString(raw.registeredDir, 'migration.registeredDir') }),
    state,
    heldAt: asString(raw.heldAt, 'migration.heldAt'),
    exportVersion: asInt(raw.exportVersion, 'migration.exportVersion', 1),
    ...(raw.heads === undefined ? {} : { heads: parseHeads(raw.heads) })
  }
}

function parseHeads(value: unknown): MigrationPreparedHead[] {
  if (!Array.isArray(value)) throw new Error('meta.json migration.heads: 배열이 아닙니다')
  return value.map((item, i) => {
    const head = asRecord(item, `migration.heads[${i}]`)
    if (head.state !== 'confirmed') throw new Error(`meta.json migration.heads[${i}].state: 확정 판만 적습니다`)
    return { state: 'confirmed', stageId: asString(head.stageId, `migration.heads[${i}].stageId`), version: asInt(head.version, `migration.heads[${i}].version`, 1) }
  })
}

const metaPath = (assetDir: string): string => join(assetDir, 'meta.json')

/** The hold as it is on disk now, not as an open handle remembers it. */
export async function readHold(assetDir: string): Promise<MigrationHold | null> {
  if (!(await exists(metaPath(assetDir)))) return null
  const raw = asRecord(await readJson(metaPath(assetDir)), 'meta.json')
  return raw.migration === undefined ? null : parseMigrationHold(raw.migration)
}

export type HeldAction = 'export' | 'edit'

/** Why aixel refuses `action` on a held asset, or null. Export stays refused while deferred; edits do not. */
export function holdWhy(hold: MigrationHold | null, action: HeldAction): string | null {
  if (!hold) return null
  if (action === 'edit' && hold.state === 'deferred') return null
  const where = `게임 사본 ${hold.sourceRoot}에서 이전 중입니다(계획 ${hold.planId})`
  if (action === 'export') {
    return hold.state === 'deferred'
      ? `${where}. 이전이 보류된 동안에는 내보낼 수 없습니다. 준비본은 고칠 수 있고, game-workbench에서 「다시 조사」하거나 이전을 그만두면 내보낼 수 있습니다.`
      : `${where}. 이전이 끝날 때까지 내보낼 수 없습니다.`
  }
  return `${where}. 이전이 끝나거나 보류될 때까지 고치거나 실행하거나 확정할 수 없습니다.`
}

export async function refuseHeld(assetDir: string, action: HeldAction): Promise<void> {
  const why = holdWhy(await readHold(assetDir), action)
  if (why) throw new Error(why)
}

/** Writes or removes the hold on disk, keeping every other field as it is there. Only the migration entry points call this. */
export async function writeHold(assetDir: string, hold: MigrationHold | null): Promise<void> {
  await withMetaLock(assetDir, async () => {
    const { migration: _old, ...rest } = asRecord(await readJson(metaPath(assetDir)), 'meta.json')
    await writeJsonAtomic(metaPath(assetDir), hold ? { ...rest, migration: hold } : rest)
  })
}
