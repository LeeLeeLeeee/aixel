import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { describe, expect, it } from 'vitest'
import { KeyRing, type KeyPermission, type RunKey } from '../../src/core/ai/keys'
import { buildMcpServer, startAiHttpServer } from '../../src/core/ai/mcp'
import { AI_TOOLS, callTool, toolsFor, type ToolContext } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const BLUE = '#2a5a7a'

interface Setup {
  lib: Library
  assetId: string
  stage: StageStore<PixelDocument>
  keys: KeyRing
  key: RunKey
  ctx: ToolContext
}

async function setup(permission: KeyPermission = 'edit', runId = 'r1'): Promise<Setup> {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED, BLUE] })
  const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
  const keys = new KeyRing()
  const key = keys.issue({ runId, libraryRoot: lib.root, assets: [assetId], stageId: '04-touch', permission })
  return { lib, assetId, stage, keys, key, ctx: { key, isLive: () => keys.isLive(key.token) } }
}

async function hash(stage: StageStore<PixelDocument>): Promise<string> {
  return documentHash((await stage.readDraft()).document)
}

async function cell(stage: StageStore<PixelDocument>, x: number, y: number): Promise<string | null> {
  const layer = (await stage.readDraft()).document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('no pixel layer')
  const cel = layer.cels.f1
  return pixelAt(decodePng(await stage.asset.blobs.get(cel.image)), x - cel.x, y - cel.y)
}

const edit = (s: Setup, baseHash: string, cells: { x: number; y: number; before: string | null; after: string | null }[]) =>
  callTool(s.ctx, 'pixel_set_cells', { layer: 'body', baseHash, reason: '시험으로 고침', cells })

describe('AI tool promises (plan 6-4)', () => {
  it('1. refuses the whole call when any before colour differs', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    await expect(
      edit(s, base, [
        { x: 0, y: 0, before: null, after: RED },
        { x: 1, y: 1, before: RED, after: BLUE } // really DARK
      ])
    ).rejects.toThrow('before와 달라')
    expect(await cell(s.stage, 0, 0)).toBeNull()
    expect(await hash(s.stage)).toBe(base)
  })

  it('2. refuses an edit made on an old document hash', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    await edit(s, base, [{ x: 0, y: 0, before: null, after: RED }])
    // A person (or another run) edits other cells; the AI still holds the old hash.
    await expect(edit(s, base, [{ x: 5, y: 3, before: null, after: RED }])).rejects.toThrow('그사이 작업본이 바뀌었습니다')
    expect(await cell(s.stage, 5, 3)).toBeNull()
  })

  it('3. applies all cells or none (one off-palette colour stops the rest)', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    await expect(
      edit(s, base, [
        { x: 0, y: 0, before: null, after: RED },
        { x: 0, y: 1, before: null, after: '#123456' }
      ])
    ).rejects.toThrow('팔레트 밖 색')
    expect(await cell(s.stage, 0, 0)).toBeNull()
    expect((await s.stage.readDraft()).history.done).toEqual([])
  })

  it('4. keeps the state before and undoes the run’s own edit, but not someone else’s', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    const out = await edit(s, base, [{ x: 0, y: 0, before: null, after: RED }])
    const afterHash = /새 문서 해시\(다음 편집의 baseHash\): (\w+)/.exec(out.text)?.[1]
    expect(afterHash).toBe(await hash(s.stage))
    const undone = await callTool(s.ctx, 'pixel_undo', { baseHash: afterHash })
    expect(undone.text).toContain('되돌렸습니다')
    expect(await hash(s.stage)).toBe(base)
    expect(await cell(s.stage, 0, 0)).toBeNull()
    // A person's edit is newest now: the run may not undo it.
    const humanCell: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 5, y: 0, before: null, after: DARK }] }
    await s.stage.applyEdit({ author: 'human', baseHash: base, changes: [humanCell] })
    await expect(callTool(s.ctx, 'pixel_undo', { baseHash: await hash(s.stage) })).rejects.toThrow('이 실행의 편집만 되돌립니다')
    expect(await cell(s.stage, 5, 0)).toBe(DARK)
  })

  it('5. answers an edit with the changed frame before and after', async () => {
    const s = await setup()
    const out = await edit(s, await hash(s.stage), [{ x: 0, y: 0, before: null, after: RED }])
    expect(out.images).toHaveLength(1)
    const image = decodePng(out.images[0].png)
    const scale = image.height / 4
    expect(image.width).toBe(6 * scale * 2 + scale * 2)
    // Left (before) top-left cell is backdrop grey; right (after) top-left cell is red.
    expect(pixelAt(image, 0, 0)).not.toBe(RED)
    expect(pixelAt(image, 6 * scale + scale * 2, 0)).toBe(RED)
  })

  it('5. adds a close-up when the change is small next to the canvas', async () => {
    const lib = await tempLibrary()
    const big = blankImage(40, 30)
    setPixel(big, 20, 15, DARK)
    const path = join(await tempDir(), 'big.png')
    await writeFile(path, encodePng(big))
    const { assetId } = await importPicture(lib, path, { name: '큰 것', palette: [DARK, RED] })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const key = new KeyRing().issue({ runId: 'r', libraryRoot: lib.root, assets: [assetId], stageId: '04-touch', permission: 'edit' })
    const out = await callTool({ key, isLive: () => true }, 'pixel_set_cells', { layer: 'body', baseHash: await hash(stage), reason: '한 칸', cells: [{ x: 21, y: 15, before: null, after: RED }] })
    expect(out.images.map((i) => i.label)).toEqual(['전후', '바뀐 곳 확대 x 17–25, y 11–19'])
    const close = decodePng(out.images[1].png)
    const s = close.height / 9
    // Right half (after) shows the new red cell at (21,15) → local (4,4).
    expect(pixelAt(close, 9 * s + s + 4 * s, 4 * s)).toBe(RED)
    expect(pixelAt(close, 4 * s, 4 * s)).not.toBe(RED)
    if (process.env.AIXEL_SHOT_DIR) await writeFile(join(process.env.AIXEL_SHOT_DIR, 'closeup.png'), out.images[1].png)
  })

  it('6. reads both an enlarged picture and a cell-colour text grid', async () => {
    const s = await setup()
    const out = await callTool(s.ctx, 'pixel_read', {})
    expect(out.text).toContain(`문서 해시(baseHash): ${await hash(s.stage)}`)
    expect(out.text).toContain(`a=${DARK} b=${RED} c=${BLUE} .=투명`)
    const rows = out.text.split('\n').filter((l) => /^\d /.test(l))
    expect(rows).toEqual(['0 ......', '1 .aa...', '2 .aa.b.', '3 ......'])
    expect(out.images.map((i) => i.label)).toEqual(['합친 그림 f1 ×16', '레이어 body ×16'])
    expect(decodePng(out.images[1].png).width).toBe(6 * 16)
    const region = await callTool(s.ctx, 'pixel_read', { region: { x: 4, y: 2, width: 2, height: 2 } })
    expect(region.text.split('\n').filter((l) => /^\d /.test(l))).toEqual(['2 b.', '3 ..'])
  })

  it('7. refuses off-palette colours, copies only inside the asset and canvas, and never writes a confirmed version', async () => {
    const s = await setup()
    await expect(callTool(s.ctx, 'pixel_fill', { layer: 'body', baseHash: await hash(s.stage), reason: '채움', x: 0, y: 0, color: '#ffffff' })).rejects.toThrow('팔레트 밖 색')
    const v1 = await s.stage.commitVersion('human')
    const v1Bytes = await readFile(join(s.stage.dir, 'versions', 'v1.json'), 'utf8')
    // Copy the confirmed v1 dark block to the right; v1 itself stays as it was.
    const out = await callTool(s.ctx, 'pixel_copy_region', {
      layer: 'body',
      baseHash: await hash(s.stage),
      reason: '왼쪽 덩어리를 오른쪽에 복사',
      source: { layer: 'body', version: v1.version },
      rect: { x: 1, y: 1, width: 2, height: 2 },
      to: { x: 3, y: 0 }
    })
    expect(out.text).toContain('고쳤습니다: 4칸')
    expect(await cell(s.stage, 3, 0)).toBe(DARK)
    expect(await readFile(join(s.stage.dir, 'versions', 'v1.json'), 'utf8')).toBe(v1Bytes)
    expect(await s.stage.listVersions()).toEqual([1])
    await expect(
      callTool(s.ctx, 'pixel_copy_region', { layer: 'body', baseHash: await hash(s.stage), reason: '밖으로', source: { layer: 'body' }, rect: { x: 0, y: 0, width: 2, height: 2 }, to: { x: 5, y: 0 } })
    ).rejects.toThrow('캔버스')
    await expect(
      callTool(s.ctx, 'pixel_copy_region', { asset: 'other-asset', layer: 'body', baseHash: 'x', reason: '남의 것', source: { layer: 'body' }, rect: { x: 0, y: 0, width: 1, height: 1 }, to: { x: 0, y: 0 } })
    ).rejects.toThrow('열쇠 밖 에셋')
    // There is no tool that confirms, writes files or runs commands.
    expect(AI_TOOLS.map((t) => t.name).filter((n) => /commit|confirm|write|shell|exec|script/.test(n))).toEqual([])
  })

  it('8. opens only the fixed tools, only for the key’s assets, and stops a cut key', async () => {
    const s = await setup()
    expect(AI_TOOLS.map((t) => t.name)).toEqual([
      'pixel_read',
      'pixel_set_cells',
      'pixel_replace_color',
      'pixel_fill',
      'pixel_copy_region',
      'pixel_undo',
      'pixel_checks',
      'pixel_preview'
    ])
    await expect(callTool(s.ctx, 'run_shell', { command: 'ls' })).rejects.toThrow('없는 도구')
    // Another asset in the same library is outside this key.
    const other = await importPicture(s.lib, await writeSamplePng(await tempDir()), { name: '다른 것', palette: [DARK, RED] })
    await expect(callTool(s.ctx, 'pixel_read', { asset: other.assetId })).rejects.toThrow('열쇠 밖 에셋')
    // A read key cannot see or call the editing tools.
    const read = s.keys.issue({ ...s.key, runId: 'reader', permission: 'read' })
    expect(toolsFor(read).map((t) => t.name)).toEqual(['pixel_read', 'pixel_checks', 'pixel_preview'])
    await expect(callTool({ key: read, isLive: () => true }, 'pixel_set_cells', {})).rejects.toThrow('없는 도구')
    // Cutting the key stops the next call before it writes.
    const base = await hash(s.stage)
    s.keys.revoke(s.key.token)
    await expect(edit(s, base, [{ x: 0, y: 0, before: null, after: RED }])).rejects.toThrow('끊긴 열쇠')
    expect(await hash(s.stage)).toBe(base)
  })
})

describe('AI tools: colour change, fill, checks, preview', () => {
  it('replaces a colour inside a rectangle and fills a connected area', async () => {
    const s = await setup()
    const out = await callTool(s.ctx, 'pixel_replace_color', { layer: 'body', baseHash: await hash(s.stage), reason: '왼쪽 위만 파랑', from: DARK, to: BLUE, rect: { x: 0, y: 0, width: 2, height: 2 } })
    expect(out.text).toContain('고쳤습니다: 1칸')
    expect(await cell(s.stage, 1, 1)).toBe(BLUE)
    expect(await cell(s.stage, 2, 2)).toBe(DARK)
    const filled = await callTool(s.ctx, 'pixel_fill', { layer: 'body', baseHash: await hash(s.stage), reason: '덩어리를 빨강으로', x: 2, y: 1, color: RED })
    expect(filled.text).toContain('고쳤습니다: 3칸')
    expect(await cell(s.stage, 1, 1)).toBe(BLUE)
    expect(await cell(s.stage, 1, 2)).toBe(RED)
  })

  it('reads check places and previews flipped without changing the document', async () => {
    const s = await setup()
    const checks = await callTool(s.ctx, 'pixel_checks', {})
    expect(checks.text).toContain('알림 stray f1 (4,2)')
    expect(checks.blocking).toBe(false)
    const base = await hash(s.stage)
    const preview = await callTool(s.ctx, 'pixel_preview', { flip: true, scale: 1, background: 'transparent' })
    const image = decodePng(preview.images[1].png)
    expect(pixelAt(image, 1, 2)).toBe(RED) // (4,2) seen mirrored at (1,2)
    expect(await hash(s.stage)).toBe(base)
  })

  it('needs a reason for every AI edit', async () => {
    const s = await setup()
    await expect(callTool(s.ctx, 'pixel_set_cells', { layer: 'body', baseHash: await hash(s.stage), reason: '  ', cells: [{ x: 0, y: 0, before: null, after: RED }] })).rejects.toThrow()
    const ok = await edit(s, await hash(s.stage), [{ x: 0, y: 0, before: null, after: RED }])
    const id = /편집 ID (\S+)/.exec(ok.text)?.[1] ?? ''
    const bundle = await s.stage.readEdit(id)
    expect(bundle.author).toBe('run:r1')
    expect(bundle.reason).toBe('시험으로 고침')
  })
})

describe('MCP server', () => {
  it('lists and runs tools over MCP with text and image results', async () => {
    const s = await setup()
    const server = buildMcpServer(s.ctx)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(b)
    const listed = await client.listTools()
    expect(listed.tools.map((t) => t.name)).toContain('pixel_set_cells')
    const result = await client.callTool({ name: 'pixel_read', arguments: {} })
    const content = result.content as { type: string }[]
    expect(content.map((c) => c.type)).toEqual(['text', 'text', 'image', 'text', 'image'])
    const refused = await client.callTool({ name: 'pixel_set_cells', arguments: { layer: 'body', baseHash: 'old', reason: '옛 해시', cells: [{ x: 0, y: 0, before: null, after: RED }] } })
    expect(refused.isError).toBe(true)
    await client.close()
  })

  it('serves only on 127.0.0.1 with a live key, and refuses a cut key', async () => {
    const s = await setup()
    const http = await startAiHttpServer(s.keys)
    try {
      expect(http.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
      const noKey = await fetch(http.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      expect(noKey.status).toBe(401)
      const fromPage = await fetch(http.url, { method: 'POST', headers: { origin: 'http://evil.example', authorization: `Bearer ${s.key.token}` }, body: '{}' })
      expect(fromPage.status).toBe(403)

      const client = new Client({ name: 'test', version: '0' })
      await client.connect(new StreamableHTTPClientTransport(new URL(http.url), { requestInit: { headers: { authorization: `Bearer ${s.key.token}` } } }))
      const base = await hash(s.stage)
      const done = await client.callTool({ name: 'pixel_set_cells', arguments: { layer: 'body', baseHash: base, reason: 'HTTP로 고침', cells: [{ x: 0, y: 0, before: null, after: RED }] } })
      expect(done.isError).toBeFalsy()
      expect(await cell(s.stage, 0, 0)).toBe(RED)
      s.keys.revoke(s.key.token)
      await expect(client.callTool({ name: 'pixel_read', arguments: {} })).rejects.toThrow()
      await client.close().catch(() => undefined)
    } finally {
      await http.close()
    }
    // Nothing but draft.json, edits and blobs changed; no stray files.
    expect((await readdir(s.stage.dir)).sort()).toEqual(['draft.json', 'edits'])
  })
})
