/**
 * M33c 약속: 값 이펙트의 시작 모양 관리(설계 시안 StartShapes 판). 팔레트처럼 라이브러리에 둡니다.
 *
 *   start-shapes/order.json   목록 순서(기본과 내가 만듦을 함께). 없으면 기본 7종 순서
 *   start-shapes/<id>.json    내가 만든 시작 모양 하나
 *
 * 기본 7종(`builtin-<style>`)은 앱이 준 것이라(`src/shared/effects/params.ts`의 `START_SHAPES`, `TEMPLATES`)
 * 이름 바꾸기와 지우기를 하지 못하고, 복제해서 「내가 만듦」으로 고칩니다. 게임에는 보내지 않습니다.
 */
import type { EffectLayer } from './effects/types'

export interface StartShape {
  /** 기본은 `builtin-ring` 꼴, 내가 만듦은 영문 소문자·숫자·-. */
  id: string
  name: string
  builtin: boolean
  /** 새 이펙트가 받는 층(숨긴 층은 저장할 때 뺐습니다). */
  layers: EffectLayer[]
  /** 「시작 모양으로 저장」한 이펙트와 판(작업본이면 null), 그때의 이름. 원래 이펙트를 고쳐도 시작 모양은 그대로입니다. */
  from?: { assetId: string; version: number | null; name: string }
  /** 복제한 시작 모양의 이름. */
  copiedFrom?: string
}

export type StartShapeReply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelStartShapesApi {
  /** 목록 순서대로. 새 이펙트 화면도 이 순서로 보입니다. */
  list(root: string): Promise<StartShapeReply<StartShape[]>>
  /** 값 편집기 「시작 모양으로 저장」: 그 에셋의 작업본(숨긴 층 뺌)을 목록 맨 아래에 「내가 만듦」으로. */
  saveFrom(root: string, input: { assetId: string; name: string }): Promise<StartShapeReply<StartShape>>
  rename(root: string, id: string, name: string): Promise<StartShapeReply<StartShape[]>>
  /** -1 = 위로, 1 = 아래로. */
  move(root: string, id: string, by: -1 | 1): Promise<StartShapeReply<StartShape[]>>
  /** 복제는 바로 아래에 「내가 만듦」으로 들어갑니다. 새 목록과 새 id. */
  duplicate(root: string, id: string): Promise<StartShapeReply<{ list: StartShape[]; id: string }>>
  remove(root: string, id: string): Promise<StartShapeReply<StartShape[]>>
}

export const START_SHAPES_IPC = {
  list: 'start-shapes:list',
  saveFrom: 'start-shapes:save-from',
  rename: 'start-shapes:rename',
  move: 'start-shapes:move',
  duplicate: 'start-shapes:duplicate',
  remove: 'start-shapes:remove'
} as const
