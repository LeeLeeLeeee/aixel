/**
 * M37b 약속: 레이어 소품 템플릿 관리 (시안 v2 「새 소품 시작」). M33 시작 모양(`startShapes.ts`)처럼 라이브러리에 둡니다.
 *
 *   prop-templates/order.json   { order: string[] } 보이는 순서(기본과 내가 만듦을 함께). 없으면 기본 3종 순서
 *   prop-templates/names.json   { [기본 id]: 이름 } 이름을 바꾼 기본 템플릿
 *   prop-templates/<id>.json    내가 만든 템플릿 하나
 *
 * 기본 3종(`builtin-waterfall`, `builtin-torch`, `builtin-campfire`)은 이름만 바꾸고 지우지 못합니다. 「기본 템플릿
 * 되살리기」는 기본의 이름과 순서를 처음으로 돌립니다(내가 만듦은 그대로 뒤에 둠). 게임에는 보내지 않습니다.
 */
import type { PropLightColor, PropLightRange } from './kinds'
import type { LayeredTemplate, LoopLayer } from './layered/types'

/** The prop settings a template fills in on the new prop screen; people may change them. */
export interface PropTemplateSettings {
  cols: number
  rows: number
  heightAllowance: number
  light: { color: PropLightColor; range: PropLightRange } | null
}

export interface PropTemplate {
  /** `builtin-<template>` or my own: lowercase letters, digits and `-`. */
  id: string
  name: string
  builtin: boolean
  /** The built-in template the request names; `empty` for my own (its layers go in `layered.own`). */
  template: LayeredTemplate
  settings: PropTemplateSettings
  /** Front first, pictures empty. Built-in layers are laid out for the template's own canvas at 16 px tiles. */
  layers: LoopLayer[]
  /** The base layer's request text, for the base picture's Codex request. */
  baseRequest: string
  /** 「템플릿으로 저장」한 소품과 판(작업본이면 null), 그때의 이름. */
  from?: { assetId: string; version: number | null; name: string }
}

export type PropTemplateReply<T> = { ok: true; value: T } | { ok: false; error: string }

export interface AixelPropTemplatesApi {
  list(root: string): Promise<PropTemplateReply<PropTemplate[]>>
  /** 레이어 편집 「템플릿으로 저장」: 그 소품의 레이어(그림 뺌)와 소품 설정을 목록 맨 아래에 「내가 만듦」으로. */
  saveFrom(root: string, input: { assetId: string; name: string }): Promise<PropTemplateReply<PropTemplate>>
  rename(root: string, id: string, name: string): Promise<PropTemplateReply<PropTemplate[]>>
  /** -1 = 위로, 1 = 아래로. */
  move(root: string, id: string, by: -1 | 1): Promise<PropTemplateReply<PropTemplate[]>>
  /** 내가 만듦만 지웁니다. */
  remove(root: string, id: string): Promise<PropTemplateReply<PropTemplate[]>>
  /** 기본 이름과 순서를 처음으로. */
  restoreDefaults(root: string): Promise<PropTemplateReply<PropTemplate[]>>
}

export const PROP_TEMPLATES_IPC = {
  list: 'prop-templates:list',
  saveFrom: 'prop-templates:save-from',
  rename: 'prop-templates:rename',
  move: 'prop-templates:move',
  remove: 'prop-templates:remove',
  restoreDefaults: 'prop-templates:restore-defaults'
} as const
