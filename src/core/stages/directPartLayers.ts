import { cp, lstat, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../png'
import type { DirectJob } from './directDraw'
import { colorCounts, shaded } from './limbShades'
import { limbMaterialMaps, limbReferenceFor } from './limbMaterials'

const MIN_SAMPLE = 8
const layerName = /^(\d+)-(\d+)-([\w.-]+)\.png$/
const regular = (path: string) => lstat(path).then((stat) => stat.isFile(), () => false)
const directory = (path: string) => lstat(path).then((stat) => stat.isDirectory(), () => false)

interface Layer { file: string; id: string; z: number; image: Rgba }

function readImage(bytes: Buffer | undefined, size: Rgba): Rgba | null {
  if (!bytes) return null
  try {
    const image = decodePng(bytes)
    if (image.width !== size.width || image.height !== size.height || image.data.some((a, i) => i % 4 === 3 && a !== 0 && a !== 255)) return null
    return image
  } catch { return null }
}

function combine(layers: Layer[], size: Rgba): Rgba {
  const image = blankImage(size.width, size.height)
  for (const layer of layers) paste(image, layer.image, 0, 0)
  return image
}

export async function readPartLayers(folder: string, job: DirectJob): Promise<Map<number, Layer[]>> {
  const result = new Map<number, Layer[]>()
  const out = join(folder, 'out')
  if (!await directory(out) || !await directory(join(out, 'layers'))) return result
  const numbers = new Set(job.cuts.map(({ number }) => number))
  const names = await readdir(join(out, 'layers'))
  const files = [...job.cuts.map(({ number }) => `cut-${number}.png`),
    ...names.filter((name) => numbers.has(Number(name.split('-')[0]))).map((name) => join('layers', name))]
  const bytes = new Map<string, Buffer>()
  await Promise.all(files.map(async (file) => {
    const path = join(out, file)
    if (await regular(path)) bytes.set(file, await readFile(path))
  }))
  for (const { number } of job.cuts) {
    const flat = readImage(bytes.get(`cut-${number}.png`), job.base)
    if (!flat) continue
    const candidates = names.filter((name) => name.startsWith(`${number}-`) && name.endsWith('.png'))
    const layers = candidates.flatMap((name): Layer[] => {
      const file = join('layers', name), match = layerName.exec(name)
      const image = readImage(bytes.get(file), job.base)
      return match && image && Number.isSafeInteger(Number(match[2])) ? [{ file, image, id: match[3], z: Number(match[2]) }] : []
    }).sort((a, b) => a.z - b.z)
    if (!layers.length || layers.length !== candidates.length || new Set(layers.map(({ z }) => z)).size !== layers.length) continue
    if (!Buffer.from(combine(layers, job.base).data).equals(Buffer.from(flat.data))) continue
    result.set(number, layers)
  }
  return result
}

export interface LimbDepthIssue {
  number: number
  label: string
  near: string
  far: string
  changed: boolean
  unsupported: string[]
  unmatched: string[]
  boot?: { near: string; far: string; step: number } | null
}

export function limbDepthFailed({ unsupported, unmatched, boot }: LimbDepthIssue): boolean {
  return unsupported.length > 0 || unmatched.length > 0 || (boot !== undefined && (!boot || boot.step < 1))
}

export function limbDepthNote({ label, changed, unsupported, unmatched, boot }: LimbDepthIssue): string {
  const notes = [label]
  if (changed) notes.push('기준 그림의 부위 색으로 명암 보정')
  if (unsupported.length) notes.push('기준에 없는 기존 색 확인 필요 ' + unsupported.join(', '))
  if (unmatched.length) notes.push('같은 재질의 기준 색을 찾지 못해 유지 ' + unmatched.join(', '))
  if (boot !== undefined) notes.push(boot ? `장화 대표색 ${boot.near} / ${boot.far} · ${boot.step}단계` : '장화 대표색 확인 필요')
  if (boot && boot.step < 1) notes.push('앞뒤 1단계 차이 미달')
  return notes.join(' · ')
}

function visibleColors(layers: Layer[]): Map<Layer, Map<string, number>> {
  const covered = new Uint8Array(layers[0].image.width * layers[0].image.height)
  const result = new Map<Layer, Map<string, number>>()
  for (const layer of [...layers].reverse()) {
    const sample = { ...layer.image, data: layer.image.data.slice() }
    let visible = 0, drawn = 0
    for (let cell = 0; cell < covered.length; cell++) {
      const alpha = cell * 4 + 3
      if (!sample.data[alpha]) continue
      drawn++
      if (covered[cell]) sample.data[alpha] = 0
      else visible++
      covered[cell] = 1
    }
    if (visible >= MIN_SAMPLE && visible >= drawn * 0.15) result.set(layer, colorCounts(sample))
  }
  return result
}

/** Compare exposed pixels of equivalent parts. Retain every layer and the original alpha and order. */
export async function correctLimbDepth(folder: string, job: DirectJob): Promise<LimbDepthIssue[]> {
  if (!job.cuts.some(({ depthPairs }) => depthPairs?.length)) return []
  const layers = await readPartLayers(folder, job)
  const reports: LimbDepthIssue[] = []
  const changes = new Map<string, Rgba>()
  for (const { number, depthPairs } of job.cuts) {
    const ordered = layers.get(number)
    if (!ordered || !depthPairs?.length) continue
    const visible = visibleColors(ordered)
    let changed = false
    for (const { near, far, leg, boot: foot } of depthPairs) {
      const reference = limbReferenceFor(job.limbReferences ?? [], near, far)
      if (!reference) continue
      const nl = ordered.filter(({ id }) => id === near), fl = ordered.filter(({ id }) => id === far)
      if (nl.length !== 1 || fl.length !== 1) continue
      const n = visible.get(nl[0]), f = visible.get(fl[0])
      if (!n || !f) continue
      const { light, dark, unsupported, unmatched, boot } = limbMaterialMaps(reference,
        colorCounts(nl[0].image), colorCounts(fl[0].image), n, f)
      let adjusted = false
      for (const [layer, map] of [[nl[0], light], [fl[0], dark]] as const) {
        if (!Object.keys(map).length) continue
        if (Object.values(map).some((color) => !reference.colors.has(color))) throw new Error('기준 그림의 부위에 없는 명암 보정 색입니다')
        layer.image = shaded(layer.image, map)
        changes.set(layer.file, layer.image)
        adjusted = changed = true
      }
      if (!adjusted && !(leg && (unsupported.length || unmatched.length)) && !foot) continue
      const label = job.parts?.find(({ id }) => id === near)?.label ?? near
      reports.push({ number, label, near, far, changed: adjusted, unsupported, unmatched, boot })
    }
    if (changed) changes.set(`cut-${number}.png`, combine(ordered, job.base))
  }
  if (!changes.size) return reports
  const out = join(folder, 'out')
  const staging = await mkdtemp(join(folder, '.limb-shade-'))
  const next = join(staging, 'next'), previous = join(staging, 'previous')
  let recoverable = false
  try {
    await cp(out, next, { recursive: true, verbatimSymlinks: true })
    await Promise.all([...changes].map(([file, image]) => writeFile(join(next, file), encodePng(image))))
    await rename(out, previous)
    recoverable = true
    try {
      await rename(next, out)
      recoverable = false
    } catch (error) {
      await rename(previous, out)
      recoverable = false
      throw error
    }
  } finally {
    if (!recoverable) await rm(staging, { recursive: true, force: true })
  }
  return reports
}
