import { describe, expect, it } from 'vitest'
import type { EditorLayer, EditorRigPart } from '../../src/shared/editor'
import { layerTarget, paintTarget, partTarget, toShape } from '../../src/renderer/editor/paintTarget'

// M23 D: where a cell edit goes. The refusal words and their order are the editor's (tests/e2e/editorPaintRecord.spec.ts
// records them on screen); a document with no editable layer cannot be opened there, so its refusal is held here.

const layer = (kind: EditorLayer['kind'], lockedWhy: string | null = null): EditorLayer => ({
  id: kind, name: kind, kind, kindLabel: kind, visible: true, lockedWhy, referenceDeleteWhy: null, cells: []
})
const placed = { shapeId: 's1', x: 2, y: 3, z: 0, width: 1, height: 2 }
const part = (onCut: boolean): EditorRigPart => ({ id: 'arm', name: '팔', placed: onCut ? placed : null, cells: [] } as unknown as EditorRigPart) // only the fields read here

describe('paintTarget', () => {
  it('보통 레이어, 잠긴 레이어, 레이어 없음', () => {
    const pixel = layer('pixel')
    for (const target of [layerTarget, (l: EditorLayer | null) => paintTarget(l, part(true))]) {
      expect(target(pixel)).toEqual({ kind: 'layer', layer: pixel })
      expect(target(layer('reference', '따라 칠할 때 쓰는 밑바탕 레이어입니다'))).toEqual({ kind: 'refused', why: '따라 칠할 때 쓰는 밑바탕 레이어입니다' })
      expect(target(null)).toEqual({ kind: 'refused', why: '그릴 레이어가 없습니다. 레이어를 하나 만들어 주세요' })
    }
  })

  it('리그 레이어: 레이어 전체 편집은 거절하고, 영역 작업은 이 컷에 놓인 부위 모양으로', () => {
    const rig = layer('rig-part')
    expect(layerTarget(rig)).toEqual({ kind: 'refused', why: '부위 모양은 연필, 지우개, 외곽선 그리기로 고칩니다' })
    expect(paintTarget(rig, part(true))).toEqual({ kind: 'part', part: part(true), placed })
    expect(paintTarget(rig, null)).toEqual({ kind: 'refused', why: '고칠 부위를 먼저 고르세요' })
    expect(paintTarget(rig, part(false))).toEqual({ kind: 'refused', why: '이 컷에 팔가 없습니다' })
    // A locked rig layer refuses before the part is asked for.
    expect(paintTarget(layer('rig-part', '부위로 움직이는 캐릭터가 아니라 부위 레이어를 고치지 않습니다'), null))
      .toEqual({ kind: 'refused', why: '부위로 움직이는 캐릭터가 아니라 부위 레이어를 고치지 않습니다' })
  })

  it('연필의 부위 대상과 모양 좌표', () => {
    expect(partTarget(null)).toEqual({ kind: 'refused', why: '고칠 부위를 먼저 고르세요' })
    expect(partTarget(part(false))).toEqual({ kind: 'refused', why: '이 컷에 팔가 없습니다' })
    expect(toShape(placed, [{ x: 2, y: 4, before: null, after: '#c0602e' }])).toEqual([{ x: 0, y: 1, before: null, after: '#c0602e' }])
  })
})
