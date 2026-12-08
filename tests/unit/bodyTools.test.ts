import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool, toolsFor } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderPart } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { StageStore } from '../../src/core/stage'
import { JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { versionRef } from '../../src/core/stages/state'
import { tempLibrary } from './helpers'

const MOUSE = join(__dirname, '..', '..', 'python', 'tests', 'fixtures', 'mouse_2')

/** The mouse fixture as a 네발 character with 04, 05 and 06 confirmed (06 on the 05 version). */
async function mouse(lib: Library): Promise<string> {
  const { assetId } = await importPicture(lib, join(MOUSE, 'base.png'), { name: '생쥐' })
  const meta = join(lib.root, 'assets', assetId, 'meta.json')
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'quadruped' }))
  const asset = await openAsset(lib, assetId)
  const touch = new StageStore<PixelDocument>(asset, TOUCH)
  const { palette } = (await touch.readDraft()).document
  await touch.commitVersion('human')
  const rig = JSON.parse(await readFile(join(MOUSE, 'rig.json'), 'utf8'))
  const parts: Record<string, RigFolderPart> = {}
  for (const f of await readdir(join(MOUSE, 'parts'))) parts[f.replace(/\.json$/, '')] = JSON.parse(await readFile(join(MOUSE, 'parts', f), 'utf8'))
  const { layer } = await readRigFolder({ rig, parts }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: rig.canvas[0], height: rig.canvas[1], palette, frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const joints = new StageStore<PixelDocument>(asset, JOINTS)
  await joints.createDraft(doc, 'tool:test')
  const five = await joints.commitVersion('human')
  const six = new StageStore<PixelDocument>(asset, PARTS)
  await six.createDraft(doc, 'tool:test')
  await six.commitVersion('human', [versionRef(asset, five)])
  return assetId
}

describe('M12d 몸 틀 도구 (D2)', () => {
  it('06에서 시작한 몸 틀: 규칙 초안, AI 초안은 되돌리기 한 번, 거절은 아무것도 안 바꿈, 다시 누르면 같은 몸 틀', async () => {
    const lib = await tempLibrary()
    const assetId = await mouse(lib)
    const id = await startBodyPlan(lib, { parts: assetId }, '')
    const start = await openBodyPlan(lib, id)
    expect(start.forAsset).toEqual({ assetId })
    expect(start.draft.label).toBe('생쥐 몸')
    expect(start.from).toEqual({ id: 'quadruped', version: 1 })

    const ring = new KeyRing()
    const key = ring.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })
    const ctx = { key, isLive: () => ring.isLive(key.token) }
    expect(toolsFor(key).map((t) => t.name)).toEqual(['body_read_parts', 'body_propose', 'body_edit', 'body_preview'])
    expect(toolsFor({ ...key, permission: 'read' }).map((t) => t.name)).toEqual(['body_read_parts', 'body_preview'])

    const read = await callTool(ctx, 'body_read_parts', {})
    expect(read.text).toContain(`baseHash): ${start.hash}`)
    expect(read.text).toContain('hl_far_shin → hl_l_shin')
    expect(read.images).toHaveLength(2)

    // Refused: nothing changes.
    const refused = [
      { label: '쥐 몸', parts: { wing: { kind: 'wing' } } },
      { label: '쥐 몸', parts: { hl_l_shin: { kind: 'bend', bend: 'back', range: { min: -40, max: 90 } } } },
      { label: '쥐 몸', parts: { head: { oneSide: true } } }
    ]
    for (const choices of refused) await expect(callTool(ctx, 'body_propose', { baseHash: start.hash, choices, reason: '시험' })).rejects.toThrow()
    await expect(callTool(ctx, 'body_propose', { baseHash: 'old', choices: { label: '쥐' }, reason: '시험' })).rejects.toThrow('그사이 몸 틀이 바뀌었습니다')
    expect((await openBodyPlan(lib, id)).hash).toBe(start.hash)

    const proposed = await callTool(ctx, 'body_propose', { baseHash: start.hash, choices: { label: '쥐 몸 둘' }, reason: '이름' })
    expect(proposed.text).toContain('초안: 부위')
    const after = await openBodyPlan(lib, id)
    expect(after.undoReason).toBe('AI 초안: 이름')
    expect(after.draft.label).toBe('쥐 몸 둘')
    expect(after.forAsset).toEqual({ assetId })
    const back = await actBodyPlan(lib, id, { type: 'undo', hash: after.hash })
    expect(back.hash).toBe(start.hash)

    const edited = await callTool(ctx, 'body_edit', { baseHash: back.hash, edit: { type: 'size', part: 'head', length: 1.2, thick: 1 } })
    expect(edited.text).toContain('치수')
    await expect(callTool(ctx, 'body_edit', { baseHash: (await openBodyPlan(lib, id)).hash, edit: { type: 'size', part: 'head', length: 9, thick: 1 } })).rejects.toThrow('치수 배율')

    const preview = await callTool(ctx, 'body_preview', {})
    expect(preview.text).toMatch(/overlap: 모형 칸의 \d+%/)
    expect(preview.images.length).toBe(3)

    // Pressed again for the same character: the same plan, one more undo step.
    expect(await startBodyPlan(lib, { parts: assetId }, '')).toBe(id)
    expect((await openBodyPlan(lib, id)).undoReason).toBe('규칙 초안(06에서 다시)')

    // Another plan (not started from this 06) is refused; a cut key is refused.
    const other = await startBodyPlan(lib, { example: 'gorilla' }, '고릴라')
    const wrong = ring.issue({ runId: 'r2', libraryRoot: lib.root, assets: [assetId], stageId: PARTS, permission: 'edit', bodyPlan: { id: other, assetId } })
    await expect(callTool({ key: wrong, isLive: () => true }, 'body_read_parts', {})).rejects.toThrow('06에서 시작한 몸 틀이 아닙니다')
    await ring.revoke(key.token)
    await expect(callTool(ctx, 'body_preview', {})).rejects.toThrow('끊긴 열쇠')
    expect(() => ring.issue({ runId: 'r3', libraryRoot: lib.root, assets: ['other'], stageId: PARTS, permission: 'edit', bodyPlan: { id, assetId } })).toThrow('몸 틀 열쇠')
  })
})
