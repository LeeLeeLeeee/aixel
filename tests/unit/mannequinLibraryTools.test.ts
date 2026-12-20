import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { KeyRing, MANNEQUIN_LIBRARY_KEY } from '../../src/core/ai/keys'
import { callTool, toolsFor, type ToolContext } from '../../src/core/ai/tools'
import { actLibraryDoc, ensureMannequinDefaults, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import type { MotionDoc, PoseSetDoc } from '../../src/shared/mannequinMotion'
import { tempLibrary } from './helpers'

async function setup(kind: 'poses' | 'motion', permission: 'read' | 'edit' = 'edit') {
  const lib = await tempLibrary()
  await ensureMannequinDefaults(lib)
  const id = kind === 'poses' ? 'humanoid-poses' : await startMotion(lib, 'humanoid-walk')
  const keys = new KeyRing()
  const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [], stageId: MANNEQUIN_LIBRARY_KEY, permission, mannequinDoc: { kind, id } })
  const ctx: ToolContext = { key, isLive: () => keys.isLive(key.token) }
  const view = () => openLibraryDoc(lib, kind, id)
  return { lib, id, keys, key, ctx, view }
}

describe('자세 모음과 동작의 모형 AI 도구 (M10c)', () => {
  it('동작 사본의 사람 잠금은 AI 쓰기를 거절하고 해시를 보존한다', async () => {
    const { lib, id, ctx, view } = await setup('motion')
    const start = await view()
    const document = start.document as MotionDoc
    const cut = document.cuts[0]
    cut.held = 'person'
    const base = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: start.hash, reason: '사람', document })
    ctx.key.mannequinDoc!.poseRun = { base, assetId: 'test', edits: [], resourceRoot: process.cwd() }
    await expect(callTool(ctx, 'mannequin_pose', { baseHash: base.hash, cut: cut.id, reason: '팔 들기',
      values: { 'arm_l_up.raise': { before: document.keys[cut.id].pose['arm_l_up.raise'] ?? 0, after: 40 } } })).rejects.toThrow('사람이 고친 컷')
    expect((await view()).hash).toBe(base.hash)
    expect(ctx.key.mannequinDoc!.poseRun.edits).toEqual([])
  })
  it('열쇠는 문서 하나에만 묶이고, 동작에만 컷 도구가 있으며, 입력에 튜플이 없다', async () => {
    const poses = await setup('poses')
    expect(toolsFor(poses.key).map((t) => t.name)).toEqual(['mannequin_read', 'mannequin_pose', 'mannequin_pose_set', 'mannequin_preview', 'pixel_undo'])
    const motion = await setup('motion')
    expect(toolsFor(motion.key).map((t) => t.name)).toContain('mannequin_cuts')
    expect(toolsFor((await setup('motion', 'read')).key).map((t) => t.name)).toEqual(['mannequin_read', 'mannequin_preview'])
    expect(() => new KeyRing().issue({ runId: 'x', libraryRoot: poses.lib.root, assets: ['a'], stageId: MANNEQUIN_LIBRARY_KEY, permission: 'edit', mannequinDoc: { kind: 'poses', id: 'humanoid-poses' } })).toThrow()
    for (const tool of toolsFor(motion.key)) {
      const schema = JSON.stringify(z.toJSONSchema(z.object(tool.input), { io: 'input', unrepresentable: 'any' }))
      expect(schema, tool.name).not.toContain('prefixItems')
    }
    const read = await callTool(poses.ctx, 'mannequin_read', {})
    expect(read.text).toContain(`문서 해시(baseHash): ${(await poses.view()).hash}`)
    expect(read.text).toContain('arm_l_up.raise')
    expect(read.images).toHaveLength(1)
  })

  it('자세 값을 이름으로 고치고, 범위와 before가 틀리면 아무것도 바꾸지 않고, 사람 편집과 한 되돌리기 줄에 선다', async () => {
    const { ctx, view, lib, id } = await setup('poses')
    const start = await view()
    const first = (start.document as PoseSetDoc).poses[0]
    await expect(callTool(ctx, 'mannequin_pose', { baseHash: start.hash, pose: first.id, reason: '팔', values: { 'arm_l_up.raise': { before: first.pose['arm_l_up.raise'] ?? 0, after: 999 } } }))
      .rejects.toThrow('범위 밖')
    await expect(callTool(ctx, 'mannequin_pose', { baseHash: start.hash, pose: first.id, reason: '팔', values: { 'arm_l_up.raise': { before: 77, after: 10 } } }))
      .rejects.toThrow('그사이 바뀌어')
    expect((await view()).hash).toBe(start.hash)
    const out = await callTool(ctx, 'mannequin_pose', { baseHash: start.hash, pose: first.id, reason: '팔 들기', values: { 'arm_l_up.raise': { before: first.pose['arm_l_up.raise'] ?? 0, after: 40 } } })
    expect(out.images.map((i) => i.label)[1]).toBe('바꾼 뒤')
    const edited = await view()
    expect((edited.document as PoseSetDoc).poses[0].pose['arm_l_up.raise']).toBe(40)
    expect(edited.undoReason).toBe('팔 들기')

    // A person edits after the run: the run cannot undo past it; once the person undoes theirs, the run undoes its own.
    const renamed = { ...(edited.document as PoseSetDoc), name: '사람이 바꾼 이름' }
    const person = await actLibraryDoc(lib, 'poses', id, { type: 'edit', hash: edited.hash, reason: '이름', document: renamed })
    await expect(callTool(ctx, 'pixel_undo', { baseHash: person.hash })).rejects.toThrow('이 실행의 편집만')
    const back = await actLibraryDoc(lib, 'poses', id, { type: 'undo', hash: person.hash })
    await callTool(ctx, 'pixel_undo', { baseHash: back.hash })
    expect((await view()).hash).toBe(start.hash)
  })

  it('자세 모음 다루기는 모두 아니면 없음이다', async () => {
    const { ctx, view } = await setup('poses')
    const start = await view()
    const doc = start.document as PoseSetDoc
    await expect(callTool(ctx, 'mannequin_pose_set', {
      baseHash: start.hash, reason: '더하고 이름', actions: [{ op: 'add', name: '새 자세' }, { op: 'rename', pose: doc.poses[0].id, before: '틀린 이름', after: 'x' }]
    })).rejects.toThrow('actions[1] rename')
    expect((await view()).hash).toBe(start.hash)
    await callTool(ctx, 'mannequin_pose_set', {
      baseHash: start.hash, reason: '복사해 뒤집기', actions: [{ op: 'add', name: '뒤집은 자세', from: doc.poses[0].id }, { op: 'flip', pose: `p${doc.poses.length + 1}` }]
    })
    const after = (await view()).document as PoseSetDoc
    expect(after.poses).toHaveLength(doc.poses.length + 1)
    expect(after.poses.at(-1)!.name).toBe('뒤집은 자세')
  })

  it('동작의 컷, 시간, 키, 보간, 반복을 고치고, 자세 모음의 자세를 불러온다', async () => {
    const { ctx, view } = await setup('motion')
    const start = await view()
    const doc = start.document as MotionDoc
    const [c1, c2] = doc.cuts
    await expect(callTool(ctx, 'mannequin_cuts', { baseHash: start.hash, reason: '시간', actions: [{ op: 'ms', cut: c2.id, before: c2.ms, after: 5 }] })).rejects.toThrow('ms 정수')
    await expect(callTool(ctx, 'mannequin_cuts', { baseHash: start.hash, reason: '키', actions: [{ op: 'unkey', cut: c1.id }] })).rejects.toThrow('첫 컷은 키')
    expect((await view()).hash).toBe(start.hash)
    await callTool(ctx, 'mannequin_cuts', {
      baseHash: start.hash, reason: '컷 손질', actions: [
        { op: 'add', after: c1.id, ms: 90, label: '사이' }, { op: 'loop', before: doc.loop, after: !doc.loop },
        { op: 'ms', cut: c2.id, before: c2.ms, after: 150 }
      ]
    })
    const mid = await view()
    const motion = mid.document as MotionDoc
    expect(motion.cuts.map((c) => c.ms).slice(0, 3)).toEqual([c1.ms, 90, 150])
    expect(motion.loop).toBe(!doc.loop)
    const added = motion.cuts[1]
    await expect(callTool(ctx, 'mannequin_pose', { baseHash: mid.hash, cut: added.id, reason: '계산 컷', values: { 'arm_l_up.raise': { before: 0, after: 10 } } })).rejects.toThrow('계산 컷')
    await callTool(ctx, 'mannequin_pose_set', { baseHash: mid.hash, reason: '불러오기', actions: [{ op: 'load', cut: added.id, set: 'humanoid-poses', pose: 'p1' }] })
    const loaded = (await view()).document as MotionDoc
    expect(loaded.keys[added.id].note).toMatch(/^자세: /)
  })
})
