import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { PictureSet } from '../../../shared/assetInputs'
import { createAsset, openAsset, saveAssetMeta, type AssetHandle, type AssetKind, type AssetMeta } from '../../asset'
import { readJson } from '../../fsx'
import { asArray, asRecord, asString } from '../../../shared/json'
import type { Library } from '../../library'
import { decodePng } from '../../png'
import { StageStore } from '../../stage'
import { parsePictureSet, PICTURE_SET_METHOD, PICTURE_SET_STAGE } from './index'

async function readSet(path: string, folder: boolean, asset: AssetHandle): Promise<PictureSet> {
  const root = folder ? await realpath(path) : null
  const raw = root ? asRecord(await readJson(join(root, 'set.json')).catch((error: unknown) => {
    if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    throw new Error('고른 폴더에 set.json이 없습니다. 그림 세트 폴더는 set.json과 컷 PNG를 담아야 합니다. PNG 한 장이면 「PNG 한 장 고르기」를 쓰세요.')
  }), 'set.json') : {
    schemaVersion: 1, view: null, baseDirection: 'single', anchor: null, loop: false,
    directions: [{ id: 'single', frames: [{ durationMs: 100 }] }]
  }
  let canvas: PictureSet['canvas'] | undefined
  const directions = []
  for (const value of asArray(raw.directions, '방향')) {
    const row = asRecord(value, '방향')
    const frames = []
    for (const value of asArray(row.frames, '컷')) {
      const frame = asRecord(value, '컷')
      let png = path
      if (root) {
        const file = asString(frame.file, '컷 파일')
        if (isAbsolute(file) || file.split(/[\\/]/).some((part) => part === '..')) throw new Error('컷 PNG는 set.json 폴더 안에 넣어 주세요.')
        png = await realpath(resolve(root, file))
        const fromRoot = relative(root, png)
        if (!fromRoot || fromRoot === '..' || fromRoot.startsWith('../') || fromRoot.startsWith('..\\') || isAbsolute(fromRoot)) {
          throw new Error('컷 PNG는 set.json 폴더 안에 넣어 주세요.')
        }
      }
      if (extname(png).toLowerCase() !== '.png') throw new Error('컷 파일로 PNG를 골라 주세요.')
      const bytes = await readFile(png)
      const image = decodePng(bytes)
      canvas ??= { width: image.width, height: image.height }
      frames.push({ blob: await asset.blobs.put(bytes, 'png'), durationMs: frame.durationMs, takenAtMs: frame.takenAtMs ?? null })
    }
    directions.push({ id: row.id, frames })
  }
  return parsePictureSet({ ...raw, directions, canvas })
}

export async function importPictureSet(
  lib: Library, path: string, options: { name?: string; kind: AssetKind; assetId?: string; plannedAs?: AssetMeta['plannedAs'] }
): Promise<AssetHandle> {
  const folder = (await stat(path)).isDirectory()
  const save = async (asset: AssetHandle) => {
    const stage = new StageStore<PictureSet>(asset, PICTURE_SET_STAGE)
    const previous = await stage.hasDraft() ? await stage.readDraft() : null
    const set = await readSet(path, folder, asset)
    await stage.replaceDraft(set, 'human', { inputs: [], startedFrom: null }, previous)
    return set
  }
  if (options.assetId !== undefined) {
    const asset = await openAsset(lib, options.assetId)
    if (asset.meta.method !== PICTURE_SET_METHOD) throw new Error('「내 그림 가져오기」로 만든 에셋을 골라 주세요.')
    await save(asset)
    return asset
  }
  const name = options.name?.trim() || basename(path, folder ? undefined : extname(path))
  return createAsset(lib, { name, kind: options.kind, method: PICTURE_SET_METHOD, plannedAs: options.plannedAs }, async (asset) => {
    const set = await save(asset)
    const { kind } = asset.meta
    if (set.view && (kind === 'character' || kind === 'item' || kind === 'effect')) {
      asset.meta.viewpoint = set.view
      await saveAssetMeta(asset)
    }
  })
}
