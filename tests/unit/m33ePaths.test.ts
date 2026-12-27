import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { listPaths, pathRevisions, PATH_STALE, PATH_UNCHANGED, readPath, removePath, savePath } from '../../src/core/effectPaths'
import { createEffectSet, saveEffectSetVersion, setTravelPath } from '../../src/core/effectSets'
import { createEffectValues } from '../../src/core/methods/effectValues'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { attachPath, frameGuidePictures, guideCutPictures, withStrokeLayer } from '../../src/core/pathAttach'
import { readPreview } from '../../src/core/effectPreview'
import { blankImage, encodePng } from '../../src/core/png'
import { pixelDocument } from '../../src/core/stages/pictures'
import { rigTipTrack, TIP_NO_RIG, TIP_NO_TIPS } from '../../src/core/rigTipTrack'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { EFFECT_VALUES_STAGE } from '../../src/shared/effects/editor'
import {
  DEFAULT_PATH_PLACEMENT, parsePath, pathPointAt, pathScale, pathValue, placePathPoint, retimePath, reversePath,
  travelFromPath, travelPointAt, type PathDraft, type TimedPath
} from '../../src/shared/effects/paths'
import { strokeCells } from '../../src/shared/effects/stroke'
import { parseEffect } from '../../src/shared/effects/validate'
import type { EffectFile } from '../../src/shared/effects/types'
import { reverseWork, stampPoint, timingLine, workToDraft, newWork } from '../../src/renderer/effects/pathDraft'
import { phaseStageEffect, sequenceParts } from '../../src/renderer/effects/setSequence'
import { gwPixels, gwPlan } from '../fixtures/gwPathEffectPixels'
import { tempLibrary } from './helpers'

/** game-workbench `tests/unit/paths.test.ts`의 예시 경로(`preset` → `use`, `characterId` → `characterAssetId`, id는 aixel 꼴). */
const gwCrescent = {
  version: 1, id: 'crescent', revision: 1, name: '반달', createdAt: '2026-12-02T05:00:00.000Z',
  meaning: '칼끝이 발밑으로 내려가는 길', preset: 'weaponTip', view: 'side', anchor: 'actorFeet',
  backdrop: { width: 96, height: 80, characterId: 'knight', heightPx: 64 }, kind: 'timed',
  points: [{ x: 4, y: -42, tMs: 0 }, { x: 22, y: -35, tMs: 60 }, { x: 29, y: -17, tMs: 120 }, { x: 17, y: -2, tMs: 180 }]
}
function fromGw(gw: typeof gwCrescent): unknown {
  const { preset, backdrop: { characterId, ...backdrop }, id, ...rest } = gw
  return { ...rest, id: `path-${id}`, use: preset, backdrop: { ...backdrop, characterAssetId: characterId } }
}
const crescent = pathValue(parsePath(fromGw(gwCrescent))) as TimedPath

const draftOf = (path: TimedPath): PathDraft => {
  const { version: _v, id: _i, revision: _r, createdAt: _c, ...draft } = path
  return draft
}

describe('M33e 경로 형식', () => {
  it('game-workbench 예시 경로를 읽고 다시 쓰면 같음', () => {
    const written = JSON.parse(JSON.stringify(crescent)) as unknown
    expect(pathValue(parsePath(written))).toEqual(crescent)
    expect(crescent.points).toEqual(gwCrescent.points)
    expect(crescent.backdrop).toEqual({ width: 96, height: 80, characterAssetId: 'knight', heightPx: 64 })
  })

  it('몸이 움직이는 길(bodyMotion)과 쓰임에 맞지 않는 꼴은 거절', () => {
    const body = parsePath({ ...(fromGw(gwCrescent) as object), use: 'bodyMotion' })
    expect(body.ok).toBe(false)
    if (!body.ok) expect(body.message).toContain('무기 끝 길, 투사체 길, 이펙트 모양')
    expect(parsePath({ ...(fromGw(gwCrescent) as object), use: 'effectShape', anchor: 'canvasCenter' }).ok).toBe(false)
    expect(parsePath({ ...(fromGw(gwCrescent) as object), use: 'projectile' }).ok).toBe(true)
    expect(parsePath({ ...(fromGw(gwCrescent) as object), anchor: 'canvasCenter' }).ok).toBe(false)
    const shape = { ...(fromGw(gwCrescent) as object), use: 'effectShape', anchor: 'canvasCenter', kind: 'shape', closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }] }
    expect(parsePath(shape).ok).toBe(true)
  })

  it('다시 시간 맞추기와 뒤집기가 game-workbench 함수의 결과와 같음', () => {
    // game-workbench tests/unit/paths.test.ts의 기대값 그대로.
    const points = [{ x: 0, y: 0, tMs: 0 }, { x: 20, y: 0, tMs: 300 }, { x: 20, y: 0, tMs: 600 }, { x: 45, y: 10, tMs: 1500 }]
    const short = retimePath(points, 250)
    expect(short).toEqual(points.map((point) => ({ ...point, tMs: point.tMs / 6 })))
    expect(pathPointAt(short, 75)).toEqual({ x: 20, y: 0 })
    expect(retimePath(short, 1500)).toEqual(points)
    expect(retimePath(Array.from({ length: 41 }, (_, tMs) => ({ x: tMs, y: 0, tMs })), 20)).toEqual(Array.from({ length: 21 }, (_, tMs) => ({ x: tMs * 2, y: 0, tMs })))
    const simple = [{ x: 0, y: 0, tMs: 0 }, { x: 8, y: 0, tMs: 20 }, { x: 8, y: 0, tMs: 60 }, { x: 10, y: 0, tMs: 100 }]
    expect(reversePath(simple).map(({ tMs }) => tMs)).toEqual([0, 40, 80, 100])
    expect(reversePath(reversePath(simple))).toEqual(simple)
  })

  it('키 비율과 왼쪽 보기 놓기', () => {
    const half = { ...DEFAULT_PATH_PLACEMENT, targetHeightPx: 32 }
    const larger = { ...half, targetHeightPx: 96 }
    expect(pathScale(crescent, half)).toBe(0.5)
    expect(pathScale(crescent, larger)).toBe(1.5)
    expect(placePathPoint(crescent.points[0], crescent, { ...larger, scale: 2, offsetX: 1, offsetY: -2 }, true)).toEqual({ x: -13, y: -128 })
  })
})

describe('M33e 경로 판 저장', () => {
  it('새 경로 판 1, 다음 판, 그사이 판이 늘면 거절, 바뀐 것 없으면 거절, 목록은 마지막 판', async () => {
    const lib = await tempLibrary()
    const first = await savePath(lib.root, null, draftOf(crescent))
    expect(first.revision).toBe(1)
    expect(await readFile(join(lib.root, 'paths', first.id, '1.json'), 'utf8')).toContain('"use": "weaponTip"')
    await expect(savePath(lib.root, { pathId: first.id, latestRevision: 1 }, draftOf(crescent))).rejects.toThrow(PATH_UNCHANGED)
    const second = await savePath(lib.root, { pathId: first.id, latestRevision: 1 }, { ...draftOf(crescent), name: '큰 반달' })
    expect(second.revision).toBe(2)
    await expect(savePath(lib.root, { pathId: first.id, latestRevision: 1 }, { ...draftOf(crescent), name: '또' })).rejects.toThrow(PATH_STALE)
    expect(await pathRevisions(lib.root, first.id)).toEqual([2, 1])
    expect((await readPath(lib.root, { pathId: first.id, revision: 1 })).name).toBe('반달')
    const listed = await listPaths(lib.root)
    expect(listed.paths).toEqual([expect.objectContaining({ pathId: first.id, revision: 2, name: '큰 반달', use: 'weaponTip' })])
    expect(listed.problems).toEqual([])
  })

  it('경로 목록에서 마지막 판을 확인한 뒤 쓰지 않는 경로의 모든 판을 지운다', async () => {
    const lib = await tempLibrary()
    const first = await savePath(lib.root, null, draftOf(crescent))
    await savePath(lib.root, { pathId: first.id, latestRevision: 1 }, { ...draftOf(crescent), name: '큰 반달' })
    const other = await savePath(lib.root, null, draftOf(crescent))

    await expect(removePath(lib, { pathId: first.id, revision: 1 })).rejects.toThrow('경로 목록이 바뀌었습니다')
    expect(await pathRevisions(lib.root, first.id)).toEqual([2, 1])
    await removePath(lib, { pathId: first.id, revision: 2 })
    expect(await pathRevisions(lib.root, first.id)).toEqual([])
    expect((await listPaths(lib.root)).paths.map((path) => path.pathId)).toEqual([other.id])
  })

  it('묶음의 현재 작업본에서 경로를 빼도 저장한 판에서 쓰면 지울 수 없다', async () => {
    const lib = await tempLibrary()
    const saved = await savePath(lib.root, null, { ...draftOf(crescent), use: 'projectile' })
    const ref = { pathId: saved.id, revision: saved.revision }
    const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
    await setTravelPath(lib, setId, ref)
    await saveEffectSetVersion(lib, setId)
    await setTravelPath(lib, setId, null)

    await expect(removePath(lib, ref)).rejects.toThrow('스킬 그림 묶음 「불덩이」')
    expect(await pathRevisions(lib.root, saved.id)).toEqual([1])
  })
})

/** 팔 뼈 하나(어깨 (10,10), 끝 (20,10))와 컷마다 각도. */
function armDoc(angles: (number | null)[], tips = true): PixelDocument {
  const frames = angles.map((_, i) => ({ id: `f${i + 1}`, durationMs: 100 + i * 10 }))
  const poses = Object.fromEntries(angles.flatMap((a, i) => a === null ? [] : [[`f${i + 1}`, { rot: { arm: a }, world: {}, move: {}, ik: {}, attach: {}, order: {} }]]))
  return {
    width: 32, height: 32, frames, layers: [{
      id: 'rig', name: '리그', visible: true, kind: 'rig-part', parts: [], shapes: [], frames: {},
      skeleton: { body: 'custom', groundY: 30, height: 24, bones: [{ id: 'arm', parent: null, pivot: { x: 10, y: 10 }, radius: 1, partId: 'arm' }], ik: {}, tips: tips ? { arm: { x: 20, y: 10 } } : {}, rest: null },
      poses
    }]
  } as unknown as PixelDocument
}

describe('M33e 리그 무기 끝 따라가기', () => {
  it('점 수와 시각이 동작 컷과 맞고, 발 자리가 0', () => {
    const track = rigTipTrack(armDoc([0, 90, 180]), { x: 10, y: 30 }, 'right', 24)
    expect(track.ok).toBe(true)
    if (!track.ok) return
    expect(track.cuts).toBe(3)
    const [arm] = track.tips
    expect(arm.points.map((p) => p.tMs)).toEqual([0, 100, 210])
    expect(arm.points[0]).toEqual({ x: 10, y: -20, tMs: 0 })
    expect(arm.points[1].x).toBeCloseTo(0)
    expect(arm.points[1].y).toBeCloseTo(-30)
    expect(arm.points[2].x).toBeCloseTo(-10)
    const later = rigTipTrack(armDoc([0, 90, 180]), { x: 10, y: 30 }, 'left', 24, 2)
    expect(later.ok && later.tips[0].points.map((p) => [p.tMs, Math.round(p.x)])).toEqual([[0, -0], [110, 10]])
  })

  it('리그나 뼈 끝이 없으면 까닭 글', () => {
    expect(rigTipTrack(armDoc([0, 90], false), { x: 0, y: 0 }, 'right', 24)).toEqual({ ok: false, reason: TIP_NO_TIPS })
    expect(rigTipTrack({ ...armDoc([0, 90]), layers: [] }, { x: 0, y: 0 }, 'right', 24)).toEqual({ ok: false, reason: TIP_NO_RIG })
    expect(rigTipTrack(armDoc([0, null]), { x: 0, y: 0 }, 'right', 24).ok).toBe(false)
  })
})

describe('M33e 경로 선 층', () => {
  it('한 프레임이 game-workbench 칼 베기 붓과 같은 칸(굵기 4, 꼬리 120ms)', () => {
    const body = { trace: { kind: 'timed' as const, points: crescent.points }, params: { color: '#ffffff', lifeMs: 340, drawMs: 180, width: 4, tailMs: 120 } }
    const plan = gwPlan(crescent, DEFAULT_PATH_PLACEMENT)
    for (const frame of plan.frames) {
      const ours = new Map([...strokeCells(body, frame.tMs).values()].map((c) => [`${c.x},${c.y}`, Math.round(c.alpha * 255)]))
      expect(ours, `${frame.tMs}ms`).toEqual(gwPixels(crescent, DEFAULT_PATH_PLACEMENT, frame))
    }
    // 다 그린 뒤 옅어지고, 수명이 끝나면 비고, 왼쪽은 0번 칸 앞 경계로 뒤집힘.
    expect(Math.max(...[...strokeCells(body, 260).values()].map((c) => c.alpha))).toBeLessThan(1)
    expect(strokeCells(body, 340).size).toBe(0)
    const right = [...strokeCells(body, 100).values()].map((c) => `${-c.x - 1},${c.y}`).sort()
    expect([...strokeCells(body, 100, 1, true).values()].map((c) => `${c.x},${c.y}`).sort()).toEqual(right)
  })

  it('경로 선 층을 읽고 다시 쓰면 같고, 시간 있는 경로의 길이와 drawMs가 다르면 거절', () => {
    const empty: EffectFile = { version: 2, id: 'effect-a', name: '베기', description: '', layers: [] }
    const { doc } = withStrokeLayer(empty, { pathId: crescent.id, revision: 1 }, crescent)
    const parsed = parseEffect(JSON.parse(JSON.stringify(doc)))
    expect(parsed.ok && parsed.value).toEqual(doc)
    const layer = doc.layers[0]
    expect(layer.style === 'stroke' && layer.params.drawMs).toBe(180)
    const bad = { ...doc, layers: [{ ...layer, params: { ...(layer.params as object), drawMs: 100 } }] }
    expect(parseEffect(bad).ok).toBe(false)
  })

  it('컷마다 밑그림 장 수 = 컷 수', () => {
    const pictures = guideCutPictures(crescent, 48, 48, [60, 60, 60, 60, 60])
    expect(pictures).toHaveLength(5)
    expect(pictures.every((p) => p.width === 48 && p.height === 48)).toBe(true)
    expect(pictures[0].data.some((v, i) => i % 4 === 3 && v > 0)).toBe(true)
  })
})

describe('M33e 붙이기', () => {
  it('발밑 경로의 선 끝은 개별 무대와 묶음 이어 보기에서 같은 높이', async () => {
    const lib = await tempLibrary()
    const saved = await savePath(lib.root, null, { ...draftOf(crescent), backdrop: { width: 96, height: 80, heightPx: 64 } })
    const made = await attachPath(lib, { pathId: saved.id, revision: 1 }, { kind: 'valueLayer', assetId: null, name: '베기' })
    const { openAsset } = await import('../../src/core/asset')
    const doc = (await new StageStore<EffectFile>(await openAsset(lib, made.ownerId), EFFECT_VALUES_STAGE).readDraft()).document
    const preview = await readPreview(lib.root, made.ownerId)
    const phase = phaseStageEffect({ kind: 'values', file: doc, palettes: {} })
    const [cast] = sequenceParts([{ phase: 'cast', effect: phase }], { distance: 64, travelMs: 400 })
    const pointY = crescent.points.at(-1)!.y + doc.layers[0].offsetY
    const individualAnchor = preview.attach === 'feet' ? 32 : 0
    const individualY = (individualAnchor + pointY) * preview.scale
    const setY = (pointY + cast.from.y) * preview.scale
    expect(individualY).toBe(setY)
    expect(individualY).toBe((32 + crescent.points.at(-1)!.y) * preview.scale)
  })

  it('베기 궤적: 경로 선 층 하나로 새 값 이펙트, 기존 값 이펙트에는 층 더하기', async () => {
    const lib = await tempLibrary()
    const saved = await savePath(lib.root, null, { ...draftOf(crescent), backdrop: { width: 96, height: 80, heightPx: 64 } })
    const ref = { pathId: saved.id, revision: 1 }
    const made = await attachPath(lib, ref, { kind: 'valueLayer', assetId: null, name: '새 값 이펙트' })
    const { openAsset } = await import('../../src/core/asset')
    const doc = (await new StageStore<EffectFile>(await openAsset(lib, made.ownerId), EFFECT_VALUES_STAGE).readDraft()).document
    expect(doc.layers.map((l) => l.style)).toEqual(['stroke'])
    // 공격자 중심 기준에 발밑 길을 맞춥니다.
    expect(doc.layers[0].offsetY).toBe(32)
    expect((await readPreview(lib.root, made.ownerId)).attach).toBe('attacker')
    await expect(removePath(lib, ref)).rejects.toThrow('이펙트 「반달 궤적」')
    const other = await createEffectValues(lib, { name: '불꽃', startShape: 'ring' })
    await attachPath(lib, ref, { kind: 'valueLayer', assetId: other.meta.assetId, name: '불꽃' })
    const after = (await new StageStore<EffectFile>(other, EFFECT_VALUES_STAGE).readDraft()).document
    expect(after.layers.map((l) => l.style)).toEqual(['ring', 'stroke'])
  })

  it('밑그림: 프레임 이펙트 요청 사본에 guide와 밑그림 참조 하나', async () => {
    const lib = await tempLibrary()
    const saved = await savePath(lib.root, null, draftOf(crescent))
    const { asset } = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 4, durationMs: 80, loop: false } } })
    const ref = { pathId: saved.id, revision: 1 }
    await attachPath(lib, ref, { kind: 'frameGuide', assetId: asset.meta.assetId, name: '불꽃' })
    await attachPath(lib, ref, { kind: 'frameGuide', assetId: asset.meta.assetId, name: '불꽃' })
    const request = JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8')) as { guide: unknown; references: { name: string }[] }
    expect(request.guide).toEqual({ path: ref, name: '반달', kind: 'timed' })
    await expect(removePath(lib, ref)).rejects.toThrow('이펙트 「불꽃」')
    expect(request.references.filter((r) => r.name.startsWith('밑그림 · '))).toHaveLength(1)
    // 프레임 그리기 요청: 컷마다 한 장, 네 배로 확대.
    const guides = await frameGuidePictures(asset, [80, 80, 80, 80], 32, 32, 4)
    expect(guides?.map(({ width, height }) => [width, height])).toEqual(Array(4).fill([128, 128]))
  })

  it('밑그림 다시 붙이기: 작업본의 밑그림 층 하나를 같은 자리에서 바꿈', async () => {
    const lib = await tempLibrary()
    const first = await savePath(lib.root, null, draftOf(crescent))
    const second = await savePath(lib.root, null, { ...draftOf(crescent), name: '찌르기' })
    const { asset } = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 4, durationMs: 80, loop: false } } })
    const frames = new StageStore<PixelDocument>(asset, '04-frames')
    await frames.createDraft(pixelDocument(32, 32, ['#ffffff'], await asset.blobs.put(encodePng(blankImage(32, 32)), 'png')), 'human', { inputs: [], startedFrom: null })
    const guides = async () => (await frames.readDraft()).document.layers.filter((l) => l.kind === 'reference' && l.name.startsWith('밑그림 · '))
    await attachPath(lib, { pathId: first.id, revision: 1 }, { kind: 'frameGuide', assetId: asset.meta.assetId, name: '불꽃' })
    const [before] = await guides()
    await attachPath(lib, { pathId: second.id, revision: 1 }, { kind: 'frameGuide', assetId: asset.meta.assetId, name: '불꽃' })
    const after = await guides()
    expect(after.map((l) => l.name)).toEqual(['밑그림 · 찌르기'])
    expect(after[0].id).toBe(before.id)
    expect((await frames.readDraft()).document.layers.findIndex((l) => l.id === before.id)).toBe(0)
  })
})

describe('M33e 화면 계산', () => {
  it('닫힌 모양은 첫 점을 두고, 열린 선은 끝에서부터 뒤집는다', () => {
    const a = { x: -3, y: 19 }, b = { x: -14, y: 1 }, c = { x: 7, y: -8 }, d = { x: 2, y: 15 }
    const ordered = (points: typeof a[]) => points.map((point, tMs) => ({ ...point, tMs }))
    const work = { ...newWork('effectShape'), closed: true, points: ordered([a, b, c, d]) }
    const reversed = reverseWork(work)
    expect(reversed.points).toEqual(ordered([a, d, c, b]))
    expect(reverseWork(reversed)).toEqual(work)
    expect(reverseWork({ ...work, closed: false }).points).toEqual(ordered([d, c, b, a]))
    expect(work.points).toEqual(ordered([a, b, c, d]))
  })

  it('시점 줄과 컷마다 찍기', () => {
    expect(timingLine([100, 100, 100, 100, 100], 3, 150)).toBe('시점: 동작 컷 3에서 시작 · 컷 4에서 끝남')
    expect(timingLine([100, 100, 100], 2, 280)).toBe('시점: 동작 컷 2에서 시작 · 동작이 끝난 뒤 80ms 더 감')
    let work = newWork('weaponTip')
    work = stampPoint(work, { x: 1, y: -1 }, 0)
    work = stampPoint(work, { x: 5, y: -5 }, 100)
    work = stampPoint(work, { x: 9, y: -9 }, 100)
    expect(work.points).toEqual([{ x: 1, y: -1, tMs: 0 }, { x: 9, y: -9, tMs: 100 }])
    expect(workToDraft({ ...work, name: '' }, null)).toEqual({ ok: false, why: '이름 필요' })
    expect(workToDraft({ ...work, name: '찌르기', points: [] }, null)).toEqual({ ok: false, why: '경로 · 점 2개 필요' })
    const drafted = workToDraft({ ...work, name: '찌르기' }, { width: 32, height: 32, heightCells: 24 })
    expect(drafted.ok && parsePath({ ...drafted.draft, version: 1, id: 'path-x', revision: 1, createdAt: '2026-12-10T00:00:00.000Z' }).ok).toBe(true)
  })

  it('날아감 길: 비행 거리와 시간, 시전 위치 기준 자리', () => {
    const arc = [{ x: 0, y: -10, tMs: 0 }, { x: 40, y: -30, tMs: 300 }, { x: 80, y: -10, tMs: 600 }]
    expect(travelFromPath(arc)).toEqual({ distance: 80, travelMs: 600 })
    expect(travelPointAt(arc, 300)).toEqual({ x: 40, y: -20 })
    expect(travelPointAt(arc, 300, true)).toEqual({ x: -40, y: -20 })
  })
})
