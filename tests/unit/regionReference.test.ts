import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { pixelDocument, reference } from '../../src/core/stages/pictures'
import { regionReference, writeRegionReferences } from '../../src/core/stages/regionReference'
import { versionRef } from '../../src/core/stages/state'
import { claudeArgs, claudeImageTurn, codexArgs, type LaunchSpec } from '../../src/main/runner/launch'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

it('attaches the improved design and the original pixels under the selection when its design version is pinned', async () => {
  const lib = await tempLibrary()
  const output = await tempDir()
  const sample = await writeSamplePng(output)
  const { assetId } = await importPicture(lib, sample, { name: '시험' })
  const asset = await openAsset(lib, assetId)
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  const oldDraft = await touch.readDraft()
  expect(await regionReference(asset, '04-touch', oldDraft)).toBeNull()

  const design = new StageStore<PixelDocument>(asset, '01-design')
  const full = await asset.blobs.put(await readFile(sample), 'png')
  const doc = pixelDocument(6, 4, [])
  doc.layers = [reference('design', '시안', full)]
  await design.createDraft(doc, 'human', { inputs: [], startedFrom: null, candidateId: 'chosen' })
  const chosen = await design.commitVersion('human')
  expect(await regionReference(asset, '04-touch', oldDraft)).toMatchObject({ kind: 'design', image: full })

  const improved = blankImage(8, 8)
  setPixel(improved, 4, 4, RED)
  setPixel(improved, 5, 4, DARK)
  const improvedBytes = encodePng(improved)
  const original = await asset.blobs.put(improvedBytes, 'png')
  await writeJsonAtomic(join(asset.dir, 'design-redraw.json'), {
    schemaVersion: 1,
    candidates: { chosen: { improved: { original } } },
    referenceFits: {
      [chosen.version]: {
        sourceHash: original.hash, width: 6, height: 4,
        source: { x: 2, y: 2, width: 6, height: 6 }, result: { x: 1, y: 0, width: 3, height: 3 }
      }
    }
  })
  const draft = { ...oldDraft, origin: { inputs: [versionRef(asset, chosen)], startedFrom: null } }
  const cells = [{ x: 2, y: 1 }]
  const [first, second] = await writeRegionReferences(asset, '04-touch', draft, cells, output)
  expect(await readFile(first)).toEqual(improvedBytes)
  const crop = decodePng(await readFile(second))
  expect([crop.width, crop.height]).toEqual([32, 32])
  expect(pixelAt(crop, 0, 0)).toBe(RED)
  expect(pixelAt(crop, 16, 0)).toBe(DARK)

  expect(await writeRegionReferences(asset, '04-touch', draft, [{ x: 0, y: 0 }], output)).toEqual([first])
  expect(await writeRegionReferences(asset, '04-touch', oldDraft, cells, output)).toEqual([first])
  expect(await writeRegionReferences(asset, '05-tileset', draft, cells, output)).toEqual([first])
  const resized = { ...draft, document: { ...draft.document, width: 7 } }
  expect(await writeRegionReferences(asset, '04-touch', resized, cells, output)).toEqual([first])
})

it('passes Codex image files and sends the Claude PNG bytes in an MCP-enabled user turn', () => {
  const spec: LaunchSpec = {
    prompt: '고른 영역만 고칩니다.', cwd: '/work', write: [], commands: [], design: false,
    mcpUrl: 'http://127.0.0.1:9876/mcp', token: 'token', attachImages: true,
    images: ['/work/reference.png', '/work/detail.png'],
    choice: { tool: 'claude', account: null, model: null, effort: null }
  }
  const claude = claudeArgs(spec)
  expect(claude.slice(0, 3)).toEqual(['-p', '--input-format', 'stream-json'])
  expect(claude.join(' ')).toContain(spec.mcpUrl)
  expect(claude).not.toContain(spec.prompt)
  const image = encodePng(blankImage(1, 1))
  expect(JSON.parse(claudeImageTurn(spec.prompt, [image])).message).toEqual({
    role: 'user',
    content: [
      { type: 'text', text: spec.prompt },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.toString('base64') } }
    ]
  })
  const codex = codexArgs({ ...spec, choice: { ...spec.choice, tool: 'codex' } })
  expect(codex.flatMap((arg, index) => arg === '-i' ? [codex[index + 1]] : [])).toEqual(spec.images)
})
