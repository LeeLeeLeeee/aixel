/**
 * M38 이펙트 템플릿 (m38-effect-layers.md 3-1, 7절). 소품 템플릿(`propTemplates.ts`)과 섞지 않고 라이브러리에 따로 둡니다.
 *
 *   effect-templates/order.json   { order: string[] } 내가 만든 템플릿의 순서
 *   effect-templates/<id>.json    내가 만든 템플릿 하나: { name, canvas, anchor, layers, request, from }
 *
 * 기본 템플릿(마법진, 폭발)은 코드에 있고 파일로 두지 않습니다. 게임에는 보내지 않습니다.
 */
import type { EffectLayeredTemplate, LoopLayer } from './layered/types'

export interface EffectTemplate {
  /** `builtin-<template>` or my own: lowercase letters, digits and `-`. */
  id: string
  name: string
  builtin: boolean
  /** The built-in template the request names; `empty` for my own (its layers go in `layered.own`). */
  template: EffectLayeredTemplate
  /** The canvas and anchor the layers are laid out on; also the new effect's starting canvas. */
  canvas: { width: number; height: number }
  anchor: { x: number; y: number }
  /** Front first, pictures empty, `play` on every layer. */
  layers: LoopLayer[]
  /** The request text 새 이펙트 starts with while people have not edited it. */
  request: string
  /** 「템플릿으로 저장」한 이펙트와 판(작업본이면 null), 그때의 이름. */
  from?: { assetId: string; version: number | null; name: string }
}

export type EffectTemplateReply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelEffectTemplatesApi {
  list(root: string): Promise<EffectTemplateReply<EffectTemplate[]>>
  /** 레이어 편집 「템플릿으로 저장」: 그 이펙트의 레이어(그림 뺌), 캔버스, 기준점을 목록 맨 아래에. */
  saveFrom(root: string, input: { assetId: string; name: string }): Promise<EffectTemplateReply<EffectTemplate>>
  /** M45: 내가 만든 템플릿만 이름을 바꿉니다. 기본 템플릿은 그대로 둡니다. */
  rename(root: string, id: string, name: string): Promise<EffectTemplateReply<EffectTemplate[]>>
  /** M45: 내가 만든 템플릿끼리 한 칸 옮깁니다. 기본 템플릿은 늘 맨 위입니다. */
  move(root: string, id: string, by: -1 | 1): Promise<EffectTemplateReply<EffectTemplate[]>>
  /** 내가 만든 템플릿만 지웁니다. */
  remove(root: string, id: string): Promise<EffectTemplateReply<EffectTemplate[]>>
}

export const EFFECT_TEMPLATES_IPC = {
  list: 'effect-templates:list',
  saveFrom: 'effect-templates:save-from',
  rename: 'effect-templates:rename',
  move: 'effect-templates:move',
  remove: 'effect-templates:remove'
} as const
