import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { colorVariant, colorVariantOutdated } from '../../src/core/colorVariant'
import { readColorVariant } from '../../src/core/colorVariantFiles'
import { writeExportBundle } from '../../src/core/exportBundle'
import { importPicture } from '../../src/core/importPicture'
import { decodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { rgbaColor } from '../../src/shared/colorVariant'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

it('creates independent confirmed art with the original layout and keeps selected pixels', async () => {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '창병', palette: [DARK, RED] })
  const stage = new StageStore(await openAsset(lib, assetId), '04-touch')
  await stage.commitVersion('human')
  const original = await writeExportBundle(lib, assetId)
  const path = '기준그림.png'
  const initial = await readFile(join(original.dir, path))
  const source = decodePng(initial)
  const kept = source.data.findIndex((_, i) => i % 4 === 0 && source.data[i + 3] > 0 && rgbaColor(source.data, i) === DARK) / 4
  expect(kept).toBeGreaterThanOrEqual(0)

  const opened = await colorVariant(lib.root, assetId, { kind: 'open' })
  if (!opened.view) throw new Error('색 변형 읽기 실패')
  const created = await colorVariant(lib.root, assetId, {
    kind: 'create', name: '창병 2', snapshot: opened.view.snapshot, colors: { [RED]: DARK, [DARK]: RED }, kept: { [path]: [kept] }
  })
  if (!created.assetId) throw new Error('색 변형 만들기 실패')
  const variant = await openAsset(lib, created.assetId)
  const record = await readColorVariant(variant)
  expect(variant.meta.variantOf).toEqual({ assetId, version: 1 })
  expect(record).toMatchObject({ colors: { [RED]: DARK, [DARK]: RED }, kept: { [path]: [kept] } })
  expect(await colorVariantOutdated(variant, record!)).toBe(false)
  const sent = await writeExportBundle(lib, created.assetId)
  const rendered = decodePng(await readFile(join(sent.dir, path)))
  const originalLayout = JSON.parse(await readFile(join(original.dir, 'asset.json'), 'utf8'))
  const variantLayout = JSON.parse(await readFile(join(sent.dir, 'asset.json'), 'utf8'))
  expect(variantLayout.motions).toEqual(originalLayout.motions)
  expect(await readFile(join(original.dir, path))).toEqual(initial)
  expect(original.exportJson).not.toHaveProperty('variantOf')
  expect(rendered.data).not.toEqual(source.data)
  for (let i = 0; i < source.data.length; i += 4) {
    expect(rendered.data[i + 3]).toBe(source.data[i + 3])
    const before = rgbaColor(source.data, i)
    expect(rgbaColor(rendered.data, i)).toBe(source.data[i + 3] && i / 4 !== kept ? ({ [RED]: DARK, [DARK]: RED })[before] ?? before : before)
  }
})
