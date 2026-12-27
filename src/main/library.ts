import { recordError } from './errorJournal'
import { errorCodeFor, rawError } from '../core/errorCauses'
import { app, dialog, type BrowserWindow } from 'electron'
import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { exists, readJson, writeJsonAtomic } from '../core/fsx'
import { createLibrary, libraryPaths, openLibrary } from '../core/library'
import { decodePng } from '../core/png'
import { listEffectSets } from '../core/effectSets'
import { changedAssets, libraryStamp, type LibraryStamp } from './libraryStamp'
import { summarizeAssets, type SummaryCache } from '../core/summary'
import type { LibraryResult, LibraryView } from '../shared/api'
import { KIND_CARDS } from '../shared/kinds'

const KIND_LABELS = new Map(KIND_CARDS.map(({ id, label }) => [id, label]))

const settingsPath = (): string => join(app.getPath('userData'), 'settings.json')

async function lastLibrary(): Promise<string | null> {
  if (process.env.AIXEL_LIBRARY) return process.env.AIXEL_LIBRARY
  if (!(await exists(settingsPath()))) return null
  const raw = (await readJson(settingsPath())) as { lastLibrary?: unknown }
  return typeof raw.lastLibrary === 'string' ? raw.lastLibrary : null
}

let previous: { stamp: LibraryStamp; library: LibraryView; summaries: SummaryCache } | undefined
let revision = 0

type OnChecking = (ids: string[]) => void

async function view(root: string, onChecking?: OnChecking): Promise<LibraryView> {
  const lib = await openLibrary(root)
  const last = previous?.library.root === lib.root ? previous : undefined
  const stamp = await libraryStamp(lib.root, last?.stamp)
  const summaries: SummaryCache = new Map()
  const reuse = new Map<string, LibraryView['assets'][number]>()
  if (stamp && last && last.stamp.shared === stamp.shared &&
    last.library.name === lib.info.name && last.library.libraryId === lib.info.libraryId) {
    const changed = changedAssets(last.stamp, stamp)
    // A failed read is retried even without a file change. Its dependants are still valid.
    for (const row of last.library.assets) {
      if (!last.summaries.has(row.assetId)) changed.add(row.assetId)
    }
    if (!changed.size) return last.library
    onChecking?.([...changed])
    for (const row of last.library.assets) {
      const cached = last.summaries.get(row.assetId)
      if (!cached || changed.has(row.assetId)) continue
      summaries.set(row.assetId, cached)
      reuse.set(row.assetId, row)
    }
  } else if (last) {
    onChecking?.(last.library.assets.map((row) => row.assetId))
  }
  const [rows, effectSets] = await Promise.all([summarizeAssets(lib, summaries), listEffectSets(lib)])
  const library: LibraryView = {
    revision: ++revision,
    root: lib.root,
    name: lib.info.name,
    libraryId: lib.info.libraryId,
    effectSets,
    assets: rows.map((row) => {
      const cached = reuse.get(row.assetId)
      if (cached && row.kind !== 'material' && row.kind !== 'effect') return cached
      const image = row.previewPng ? decodePng(row.previewPng) : null
      return {
        revision: cached?.revision ?? revision,
        assetId: row.assetId,
        ...(row.colorVariant && { colorVariant: row.colorVariant }),
        ...(row.colorVariantSource && { colorVariantSource: row.colorVariantSource }),
        createdAt: row.createdAt,
        name: row.name,
        kindLabel: KIND_LABELS.get(row.kind) ?? row.kind,
        kind: row.kind,
        ...(row.pngOnly && { pngOnly: true as const }),
        method: row.method,
        methodLabel: row.methodLabel,
        stageLabel: row.stageLabel,
        migrationState: row.migrationState,
        stateText: row.stateText,
        exportText: row.exportText,
        exportDate: row.exportDate,
        preview: row.previewPng ? `data:image/png;base64,${row.previewPng.toString('base64')}` : null,
        previewSize: image ? { width: image.width, height: image.height } : null,
        problem: row.problem,
        exportVersion: row.exportVersion,
        profile: row.profileText === null ? null : {
          text: row.profileText,
          changed: row.profileChanged,
          ...(row.profileIssue && { issue: row.profileIssue }),
          ...(row.profileRemake && { remake: true as const })
        },
        palette: row.paletteText,
        ...(row.roomWarning && { roomWarning: row.roomWarning }),
        ...(row.oldMotions.length > 0 && { oldMotions: row.oldMotions }),
        ...(row.pendingMotions.length > 0 && { pendingMotions: row.pendingMotions }),
        ...(row.wholeMotions && { wholeMotions: true as const }),
        ...(row.includedIn.length > 0 && { includedIn: row.includedIn, includedVersions: row.includedVersions })
      }
    })
  }
  const after = stamp && await libraryStamp(lib.root, stamp)
  if (stamp && after && stamp.shared === after.shared) {
    // A run can keep writing while the rest of the library is already stable.
    for (const id of changedAssets(stamp, after)) summaries.delete(id)
    previous = { stamp, library, summaries }
  }
  return library
}

function failure(error: unknown): LibraryResult {
  return { ok: false, error: error instanceof Error ? error.message : String(error) }
}

export async function currentLibrary(onChecking?: OnChecking): Promise<LibraryResult> {
  let root: string | null = null
  try {
    root = await lastLibrary()
    if (!root) return { ok: false, error: null }
    return { ok: true, library: await view(root, onChecking) }
  } catch (error) {
    await recordError(root, { operation: 'library:open', operationLabel: '라이브러리 열기', code: errorCodeFor(error, 'read-failed'), raw: rawError(error) })
    return failure(error)
  }
}

/**
 * M36a: why an open request for `root` (and `assetId` in it) cannot be shown, in words; null when it can. Writes
 * nothing, so a request that fails leaves the window and settings.json as they were.
 */
export async function openProblem(root: string, assetId?: string, gameId?: string): Promise<string | null> {
  if (!(await exists(libraryPaths.info(root)))) return `aixel 라이브러리가 아닙니다(library.json 없음): ${root}`
  if (assetId && !(await exists(join(libraryPaths.asset(root, assetId), 'meta.json')))) return `이 라이브러리에 그 에셋이 없습니다 (aixel ID ${assetId}).`
  if (gameId && !(await exists(join(libraryPaths.profiles(root), `${gameId}.json`)))) return `이 라이브러리에 그 게임이 없습니다 (게임 ID ${gameId}).`
  const current = await lastLibrary()
  if (current && (await sameFolder(current, root))) return null
  if (process.env.AIXEL_LIBRARY) return `이 aixel 창은 AIXEL_LIBRARY로 다른 라이브러리(${process.env.AIXEL_LIBRARY})에 묶여 있어 ${root}를 열지 않았습니다.`
  return null
}

const sameFolder = async (a: string, b: string): Promise<boolean> => (await realpath(a).catch(() => a)) === (await realpath(b).catch(() => b))

/** W208: `root` as the window names it once opened (its library view's `root`), so the form kept for that library is found. */
export async function shownRoot(root: string): Promise<string> {
  const current = await lastLibrary()
  return resolve(current && (await sameFolder(current, root)) ? current : root)
}

/** M36a: makes `root` the library the window shows, once the window goes ahead with an open request. */
export async function switchLibrary(root: string): Promise<string | null> {
  const problem = await openProblem(root)
  if (problem) return problem
  const current = await lastLibrary()
  if (!current || !(await sameFolder(current, root))) await writeJsonAtomic(settingsPath(), { lastLibrary: root })
  return null
}

export async function pickLibrary(win: BrowserWindow): Promise<LibraryResult> {
  const picked = await dialog.showOpenDialog(win, { title: '라이브러리 폴더 열기', properties: ['openDirectory', 'createDirectory'] })
  const root = picked.filePaths[0]
  if (picked.canceled || !root) return currentLibrary()
  try {
    if (!(await exists(libraryPaths.info(root)))) {
      const answer = await dialog.showMessageBox(win, {
        type: 'question',
        buttons: ['새 라이브러리로 만들기', '그만두기'],
        defaultId: 0,
        cancelId: 1,
        message: '이 폴더에는 라이브러리가 없습니다',
        detail: `${root}\n\n여기에 library.json과 assets, profiles, exports 폴더를 만듭니다.`
      })
      if (answer.response !== 0) return currentLibrary()
      await createLibrary(root)
    }
    const library = await view(root)
    await writeJsonAtomic(settingsPath(), { lastLibrary: library.root })
    return { ok: true, library }
  } catch (error) {
    await recordError(root, { operation: 'library:open', operationLabel: '라이브러리 열기', code: errorCodeFor(error, 'read-failed'), raw: rawError(error) })
    return failure(error)
  }
}
