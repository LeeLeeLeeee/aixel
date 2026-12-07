import { readFile } from 'node:fs/promises'
import { callTool } from '../../core/ai/tools'
import { RIG_TOOLS } from '../../shared/rig'
import { localKey, need, printOutput, type Command } from './aiCommon'

const READ_ONLY = new Set(['rig_read', 'rig_where', 'rig_checks'])

/**
 * `aixel rig <라이브러리> <assetId> <도구> --args '{…}'`: the rig AI tools without the app, with the same checks
 * (before values, base hash, the stage each tool belongs to). `<도구>` is the tool name with or without `rig_`
 * (`read`, `shape-cells`, `set-part`, `pixel_set_ramp`…). `--args` is JSON text or `@file.json`.
 */
export const rigCommand: Command = async (args) => {
  const raw = need(args.positional, 2, '도구 이름(read, where, checks, set-joints, shape-cells, move-cells, set-part, set-placement, pose, ramp)')
  const name = toolName(raw)
  const text = args.options.args ?? '{}'
  const input = JSON.parse(text.startsWith('@') ? await readFile(text.slice(1), 'utf8') : text) as unknown
  const key = await localKey(args, READ_ONLY.has(name) ? 'read' : 'edit')
  const out = await callTool({ key, isLive: () => true }, name, input)
  await printOutput(out, args.options.png)
  if (out.blocking) process.exitCode = 1
}

function toolName(raw: string): string {
  const dashed = raw.replaceAll('-', '_')
  const name = dashed === 'ramp' ? 'pixel_set_ramp' : dashed.startsWith('rig_') || dashed.startsWith('pixel_') ? dashed : `rig_${dashed}`
  if (!(RIG_TOOLS as readonly string[]).includes(name)) throw new Error(`모르는 리그 도구입니다: ${raw}. 있는 도구: ${RIG_TOOLS.join(', ')}`)
  return name
}
