import { writeFile } from 'node:fs/promises'
import { KeyRing, MANNEQUIN_LIBRARY_KEY, type KeyGrant } from '../../core/ai/keys'
import { serveStdio, startAiHttpServer } from '../../core/ai/mcp'
import { openAsset, type AssetHandle } from '../../core/asset'
import { openLibrary, type Library } from '../../core/library'
import { openLibraryDoc } from '../../core/mannequinLibrary'
import { exportStageOf } from '../../core/stages/kinds'
import { SCENE_METHOD } from '../../shared/scene'
import { registerSceneWorkflow } from '../../core/methods/scene'
import { sceneRenderScript } from '../../core/methods/scene/renderRuns'
import { SCENE_STDIO_SCOPE, sceneRuns } from '../../core/methods/scene/runs'
import { need, type CommandArgs, type Command } from './aiCommon'

async function grant(args: CommandArgs): Promise<KeyGrant> {
  const lib = await openLibrary(need(args.positional, 0, '라이브러리 폴더'))
  if (args.options.mannequin !== undefined) return mannequinGrant(args, lib)
  const assets = need([args.options.asset], 0, '--asset').split(',').map((s) => s.trim()).filter(Boolean)
  const opened: AssetHandle[] = []
  for (const id of assets) opened.push(await openAsset(lib, id))
  const permission = args.options.permission ?? 'read'
  if (permission !== 'read' && permission !== 'edit') throw new Error('--permission은 read나 edit입니다')
  return {
    runId: need([args.options.run], 0, '--run(실행 ID)'),
    libraryRoot: lib.root,
    assets,
    stageId: args.options.stage ?? await sharedExportStage(opened),
    permission
  }
}

/** `--mannequin poses:<id>` or `motion:<id>`: a key on one library 자세 모음 or 모형 동작 (M10c), no asset. */
async function mannequinGrant(args: CommandArgs, lib: Library): Promise<KeyGrant> {
  const match = /^(poses|motion):(.+)$/.exec(args.options.mannequin ?? '')
  if (!match) throw new Error('--mannequin은 poses:<id>나 motion:<id>입니다')
  if (args.options.asset !== undefined || args.options.stage !== undefined) throw new Error('--mannequin에는 --asset과 --stage를 함께 쓰지 않습니다')
  const mannequinDoc = { kind: match[1] as 'poses' | 'motion', id: match[2] }
  await openLibraryDoc(lib, mannequinDoc.kind, mannequinDoc.id)
  const permission = args.options.permission ?? 'read'
  if (permission !== 'read' && permission !== 'edit') throw new Error('--permission은 read나 edit입니다')
  return { runId: need([args.options.run], 0, '--run(실행 ID)'), libraryRoot: lib.root, assets: [], stageId: MANNEQUIN_LIBRARY_KEY, permission, mannequinDoc }
}

/** Without `--stage`, every asset must send the same stage to the game; one key holds one stage. */
export async function sharedExportStage(assets: AssetHandle[]): Promise<string> {
  const stages = await Promise.all(assets.map(async (asset) => ({ name: asset.meta.name, stage: await exportStageOf(asset) })))
  const first = stages[0].stage
  if (stages.every(({ stage }) => stage === first)) return first
  const list = stages.map(({ name, stage }) => `${name} ${stage}`).join(', ')
  throw new Error(`에셋마다 기본 단계가 다릅니다(${list}). --stage로 단계를 정하거나 에셋마다 따로 실행하세요`)
}

/** `aixel mcp`: MCP over stdio without the app, limited to the given assets, stage and permission. */
export const mcpCommand: Command = async (args) => {
  const base = await grant(args)
  const lib = await openLibrary(base.libraryRoot)
  const assets = await Promise.all(base.assets.map((id) => openAsset(lib, id)))
  const scenes = assets.filter(({ meta }) => meta.method === SCENE_METHOD)
  if (scenes.length && scenes.length !== assets.length) throw new Error('3D와 다른 그림 방식은 따로 열어 주세요.')
  if (scenes.length) registerSceneWorkflow({ stageScript: sceneRenderScript, runs: sceneRuns })
  const key = new KeyRing().issue(scenes.length
    ? { ...base, methodId: SCENE_METHOD, methodScope: SCENE_STDIO_SCOPE }
    : base)
  await serveStdio(key)
}

/**
 * `aixel mcp-http`: the app's HTTP MCP server run headless. `--run a,b` makes one key per run (same assets,
 * stage and permission). Prints the URL and keys (and writes them to `--key-file` as JSON). Stops on Ctrl-C.
 */
export const mcpHttpCommand: Command = async (args) => {
  const keys = new KeyRing()
  const base = await grant(args)
  const runs = base.runId.split(',').map((s) => s.trim()).filter(Boolean)
  const issued = runs.map((runId) => keys.issue({ ...base, runId }))
  const server = await startAiHttpServer(keys, { port: args.options.port === undefined ? undefined : Number(args.options.port) })
  const info = { url: server.url, assets: base.assets, stageId: base.stageId, permission: base.permission, keys: Object.fromEntries(issued.map((k) => [k.runId, k.token])) }
  if (args.options['key-file']) await writeFile(args.options['key-file'], `${JSON.stringify(info, null, 2)}\n`, { mode: 0o600 })
  console.log(`MCP 서버: ${server.url}\n${base.mannequinDoc ? `${base.mannequinDoc.kind}:${base.mannequinDoc.id}` : `에셋 ${base.assets.join(', ')} · 단계 ${base.stageId}`} · ${base.permission}`)
  for (const key of issued) console.log(`실행 ${key.runId} 열쇠: ${key.token}`)
  console.log('끝내려면 Ctrl-C')
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  await server.close()
}
