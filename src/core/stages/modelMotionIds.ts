import { join } from 'node:path'
import { configurationRoot, motionIdFor, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'

const idsPath = (asset: AssetHandle) => join(configurationRoot(asset), 'model-motion-ids.json')

async function readIds(path: string): Promise<Record<string, string>> {
  return await exists(path) ? await readJson(path) as Record<string, string> : {}
}

export async function reservedModelMotionId(asset: AssetHandle, poseId: string, name: string): Promise<string | undefined> {
  return (await readIds(idsPath(asset)))[JSON.stringify([poseId, name])]
}

export async function reserveModelMotionId(asset: AssetHandle, poseId: string, name: string): Promise<string> {
  const path = idsPath(asset)
  const ids = await readIds(path)
  const key = JSON.stringify([poseId, name])
  if (ids[key]) return ids[key]
  const id = motionIdFor({ ...asset.meta, motions: { ...asset.meta.motions } }, name)
  await writeJsonAtomic(path, { ...ids, [key]: id })
  return id
}
