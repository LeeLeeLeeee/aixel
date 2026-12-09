import { join } from 'node:path'
import { rm } from 'node:fs/promises'
import {
  CHECK_GROUPS, CHECK_SETTINGS, keyMayBeOff, settingAppliesTo, settingByKey,
  type CheckOffRow, type CheckSettingsFile, type CheckSettingsView
} from '../shared/checkSettings'
import type { AssetHandle } from './asset'
import { exists, readJson, writeJsonAtomic } from './fsx'

/**
 * M19 검사 켜고 끄기: the asset's `check-settings.json` and the library's `check-defaults.json`. Kept out of `meta.json`:
 * a long job saving the meta it opened earlier (게임에 보내기) would wipe a setting changed meanwhile, and an older app
 * drops meta fields it does not know.
 */

export const checkSettingsPath = (assetDir: string): string => join(assetDir, 'check-settings.json')
export const checkDefaultsPath = (root: string): string => join(root, 'check-defaults.json')

/** `AIXEL_CHECK_TRIAL=1`: the safety tests may turn off checks that are `after-test`. Never set in the app. */
export function checkTrial(): boolean {
  return process.env.AIXEL_CHECK_TRIAL === '1'
}

/** Every key stored, known or not; [] when the file is missing or unreadable. */
async function readStored(path: string): Promise<string[] | null> {
  if (!await exists(path)) return null
  const value = await readJson(path).catch(() => null) as Partial<CheckSettingsFile> | null
  return Array.isArray(value?.off) ? [...new Set(value.off.filter((key): key is string => typeof key === 'string'))] : []
}

/** Keys in effect: stored, known and allowed off now. A missing file is every check on. */
export function effectiveOff(stored: readonly string[], trial = checkTrial()): string[] {
  return stored.filter((key) => keyMayBeOff(key, trial))
}

export async function readCheckSettings(asset: Pick<AssetHandle, 'dir'>): Promise<string[]> {
  return effectiveOff(await readStored(checkSettingsPath(asset.dir)) ?? [])
}

/**
 * Replaces the keys a person may change. Keys this app does not know stay as they are (a newer app wrote them); keys
 * it knows but cannot turn off now are dropped from the request. Call it inside the asset's graph lock.
 */
export async function writeCheckSettings(asset: Pick<AssetHandle, 'dir'>, off: readonly string[], trial = checkTrial()): Promise<string[]> {
  if (!Array.isArray(off) || off.some((key) => typeof key !== 'string')) throw new Error('검사 설정은 키 목록이어야 합니다')
  const path = checkSettingsPath(asset.dir)
  const stored = await readStored(path) ?? []
  const unknown = stored.filter((key) => !settingByKey(key))
  const wanted = [...new Set(off)].filter((key) => keyMayBeOff(key, trial))
  const next = [...unknown, ...wanted]
  if (next.length === 0 && stored.length === 0) {
    await rm(path, { force: true })
    return []
  }
  await writeJsonAtomic(path, { schemaVersion: 1, off: next } satisfies CheckSettingsFile)
  return wanted
}

export async function readLibraryCheckDefaults(root: string): Promise<string[] | null> {
  const stored = await readStored(checkDefaultsPath(root))
  return stored === null ? null : effectiveOff(stored)
}

export async function writeLibraryCheckDefaults(root: string, off: readonly string[] | null, trial = checkTrial()): Promise<void> {
  const path = checkDefaultsPath(root)
  if (off === null) {
    await rm(path, { force: true })
    return
  }
  if (!Array.isArray(off) || off.some((key) => typeof key !== 'string')) throw new Error('검사 설정은 키 목록이어야 합니다')
  const stored = await readStored(path) ?? []
  const unknown = stored.filter((key) => !settingByKey(key))
  await writeJsonAtomic(path, { schemaVersion: 1, off: [...unknown, ...new Set(off.filter((key) => keyMayBeOff(key, trial)))] } satisfies CheckSettingsFile)
}

/** A new asset starts from the library default, when there is one (the file is copied as it is). */
export async function copyLibraryCheckDefaults(root: string, assetDir: string): Promise<void> {
  const stored = await readStored(checkDefaultsPath(root))
  if (stored?.length) await writeJsonAtomic(checkSettingsPath(assetDir), { schemaVersion: 1, off: stored } satisfies CheckSettingsFile)
}

/** The keys in `off` that apply to stage `stageId`, with their names (검사 목록 끝 줄, 판 기록). */
export function offRowsFor(stageId: string, off: readonly string[]): CheckOffRow[] {
  return CHECK_SETTINGS.filter((def) => off.includes(def.key) && settingAppliesTo(def, stageId))
    .map(({ key, label }) => ({ key, label }))
}

/** Names of recorded keys (a confirmed version's `checksOff`); a key this app does not know shows as itself. */
export function offRowsOf(keys: readonly string[]): CheckOffRow[] {
  return keys.map((key) => ({ key, label: settingByKey(key)?.label ?? key }))
}

/** The settings list for an asset whose graph has stages `stageIds`: only checks that can show on one of them. */
export function checkSettingsView(off: readonly string[], stageIds: readonly string[], defaultsOff: string[] | null, trial = checkTrial(), kind?: string): CheckSettingsView {
  const present = CHECK_SETTINGS.filter((def) => stageIds.some((id) => settingAppliesTo(def, id)) && (!def.kinds || !kind || def.kinds.includes(kind)))
  const groups = CHECK_GROUPS.flatMap(({ id, label }) => {
    const rows = present.filter((def) => def.group === id && keyMayBeOff(def.key, trial))
    return rows.length ? [{ id, label, rows: rows.map(({ key, label, offable, note }) => ({ key, label, offable, ...(note ? { note } : {}) })) }] : []
  })
  const locked = present.filter((def) => !keyMayBeOff(def.key, trial))
    .map(({ key, label, why }) => ({ key, label, why: why ?? '끄면 그림이나 다음 단계가 망가집니다.' }))
  return { off: [...off], groups, locked, defaultsOff }
}
