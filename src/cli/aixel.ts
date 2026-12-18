import { readFile } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { isAssetKind, openAsset } from '../core/asset'
import { writeExportBundle } from '../core/exportBundle'
import { exists } from '../core/fsx'
import { importPicture } from '../core/importPicture'
import { createLibrary, openLibrary } from '../core/library'
import { confirmStage } from '../core/stages'
import { exportStageOf, stageGraph } from '../core/stages/kinds'
import { importPictureSet } from '../core/methods/pictureSet/import'
import { registerBuiltinMethods } from '../core/methods'
import { readPaletteFile } from '../core/palette'
import { documentHash, StageStore } from '../core/stage'
import { summarizeAssets } from '../core/summary'
import { runMigrate } from './commands/migrate'
import { runMigration } from './commands/migration'
import { AI_COMMANDS, AI_USAGE } from './commands/ai'
import { runExportPng } from './commands/export-png'
import { runImportAseprite } from './commands/import-aseprite'
import { CLEANUP_USAGE, runCleanup } from './commands/cleanup'

const USAGE = `aixel — 화면 없이 라이브러리를 다루는 명령

  aixel init <라이브러리> [--name 이름]
  aixel import-picture <라이브러리> <그림.png> [--name 이름] [--kind character] [--palette 팔레트.gpl|asset.json]
      그림 한 장을 새 픽셀 에셋의 손질 작업본으로 들여옵니다. 확정은 하지 않습니다.
      같은 폴더에 asset.json이 있으면 이름(displayName)과 팔레트(palette.colors)를 거기서 읽습니다.
  aixel import-set <라이브러리> <PNG 또는 폴더> [--name 이름] [--kind character] [--asset assetId]
      그림 세트를 가져오기 작업본으로 들여옵니다. 확정은 하지 않습니다.
  aixel confirm <라이브러리> <assetId>
      사람이 작업본을 확인하고 다음 판으로 확정합니다.
  aixel export <라이브러리> <assetId> [--python 경로]
      확정한 마지막 판을 exports/<assetId>/ 내보내기 묶음으로 씁니다.
      재질과 타일셋은 Python으로 검사 값을 다시 셉니다. --python을 비우면 Pillow와 NumPy가 있는 Python을 찾습니다.
  aixel import-aseprite <라이브러리> <그림.aseprite> [--name 이름] [--kind character]
  aixel export-png <라이브러리> <assetId> <PNG 또는 폴더> [--mode merged|frames|layers] [--frame 프레임ID] [--version 판]
  aixel list <라이브러리>
  aixel migrate <라이브러리> <게임 사본> <등록 에셋 이름> [--profile 게임ID]
      게임에 등록된 캐릭터 하나(기준 그림과 동작)를 라이브러리 에셋으로 옮겨 판으로 확정하고 묶음으로 냅니다.
      마지막 손수정본과 프레임마다 픽셀과 시간이 같을 때만 게임 사본 art/make/<이름>/aixel-managed.json에 잠금 파일을 씁니다.
  aixel migrate <라이브러리> <partrig 데이터 루트> <캐릭터 폴더 이름> --format partrig [--rig rig.json] [--profile 게임ID]
    라이브러리에 게임 프로필이 하나면 연결합니다. 여러 개면 --profile로 고릅니다.
      partrig 모양과 동작을 옮기고 손수정 Aseprite와 대조합니다.
  aixel migration <survey|prepare|compare|publish|release> <라이브러리> --request <요청.json>
      game-workbench 일괄 이전의 한 걸음(docs/contracts/m7a-migrate.md 4절). 결과 JSON을 표준 출력에 씁니다.
      보류도 결과로 돌려주며, 실패하면 끝 코드 1입니다.
      재질·타일셋의 비교용 묶음은 Python 검사를 돌립니다. --python을 비우면 Pillow와 NumPy가 있는 Python을 찾습니다.
      --resources를 비우면 aixel 폴더의 도구를 씁니다.
${CLEANUP_USAGE}
${AI_USAGE}`

interface Parsed {
  positional: string[]
  options: Record<string, string>
}

function parseArgs(argv: string[]): Parsed {
  const positional: string[] = []
  const options: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      positional.push(arg)
      continue
    }
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`${arg} 뒤에 값이 없습니다`)
    options[arg.slice(2)] = value
    i++
  }
  return { positional, options }
}

function need(list: string[], index: number, what: string): string {
  const value = list[index]
  if (!value) throw new Error(`${what}을(를) 적어 주세요\n\n${USAGE}`)
  return value
}

async function sidecar(pngPath: string): Promise<{ name: string | null; palette: string[] | null }> {
  const path = join(dirname(pngPath), 'asset.json')
  if (!(await exists(path))) return { name: null, palette: null }
  const raw = JSON.parse(await readFile(path, 'utf8')) as { displayName?: unknown; palette?: unknown }
  const name = typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName.trim() : null
  const palette = raw.palette === undefined ? null : await readPaletteFile(path)
  return { name, palette }
}

async function run(argv: string[]): Promise<void> {
  registerBuiltinMethods()
  const [command, ...rest] = argv
  const { positional, options } = parseArgs(rest)
  switch (command) {
    case 'init': {
      const lib = await createLibrary(need(positional, 0, '라이브러리 폴더'), options.name)
      console.log(`라이브러리를 만들었습니다: ${lib.root}\nlibraryId ${lib.info.libraryId}`)
      return
    }
    case 'import-picture': {
      const lib = await openLibrary(need(positional, 0, '라이브러리 폴더'))
      const png = need(positional, 1, '그림 PNG')
      const side = await sidecar(png)
      const kind = options.kind ?? 'character'
      if (!isAssetKind(kind)) throw new Error(`모르는 종류: ${kind}`)
      const fileName = basename(png, extname(png))
      const name = options.name ?? side.name ?? (fileName === '기준그림' ? basename(dirname(png)) : fileName)
      const palette = options.palette ? await readPaletteFile(options.palette) : side.palette ?? undefined
      const result = await importPicture(lib, png, { name, kind, palette })
      console.log(`들여왔습니다: ${name}\nassetId ${result.assetId}\n팔레트 ${result.palette.length}색 · 손질 작업본 · 확정 전`)
      return
    }
    case 'import-set': {
      const lib = await openLibrary(need(positional, 0, '라이브러리 폴더'))
      const kind = options.kind ?? 'character'
      if (!isAssetKind(kind)) throw new Error(`모르는 종류: ${kind}`)
      const asset = await importPictureSet(lib, need(positional, 1, 'PNG 또는 폴더'), { name: options.name, kind, assetId: options.asset })
      console.log(`들여왔습니다: ${asset.meta.name}\nassetId ${asset.meta.assetId}\n01 가져오기 작업본 · 확정 전`)
      return
    }
    case 'confirm': {
      const lib = await openLibrary(need(positional, 0, '라이브러리 폴더'))
      const asset = await openAsset(lib, need(positional, 1, 'assetId'))
      const stageId = await exportStageOf(asset)
      const stage = new StageStore(asset, stageId)
      // An asset with stages confirms through the stage rules (checks for this very draft, 앞이 바뀜), as the screen does.
      if ((await stageGraph(asset)).stages.length > 0) {
        if (!(await stage.hasDraft())) throw new Error(`${stageId}에 확정할 작업본이 없습니다`)
        const view = await confirmStage({ root: lib.root, assetId: asset.meta.assetId, stageId }, documentHash((await stage.readDraft()).document))
        console.log(`${asset.meta.name}: ${stageId} v${view.versions.at(-1)?.version}로 확정했습니다`)
        return
      }
      const version = await stage.commitVersion('human')
      console.log(`${asset.meta.name}: ${stage.stageId} v${version.version}로 확정했습니다`)
      return
    }
    case 'export': {
      const lib = await openLibrary(need(positional, 0, '라이브러리 폴더'))
      // Material and tileset exports run the Python tools beside the built CLI (out/main/cli.js).
      const resourceRoot = resolve(dirname(process.argv[1]), '..', '..')
      const { dir, exportJson } = await writeExportBundle(lib, need(positional, 1, 'assetId'), { resourceRoot, pythonPath: options.python })
      console.log(`내보냈습니다: ${dir}\n내보내기 판 ${exportJson.exportVersion} · 파일 ${Object.keys(exportJson.files).join(', ')}`)
      return
    }
    case 'migrate':
      return runMigrate(need(positional, 0, '라이브러리 폴더'), need(positional, 1, '게임 사본 또는 partrig 데이터 폴더'), need(positional, 2, '에셋 이름'), options)
    case 'migration': return runMigration(positional, options)
    case 'import-aseprite': return runImportAseprite(positional, options)
    case 'export-png': return runExportPng(positional, options)
    case 'cleanup': return runCleanup(need(positional, 0, '라이브러리 폴더'), options)
    case 'list': {
      const lib = await openLibrary(need(positional, 0, '라이브러리 폴더'))
      const rows = await summarizeAssets(lib)
      console.log(`${lib.info.name} · 에셋 ${rows.length}개 · libraryId ${lib.info.libraryId}`)
      for (const row of rows) {
        console.log(`${row.assetId}  ${row.name}  ${row.kind}  ${row.methodLabel}  ${row.stageLabel}  ${row.stateText}  ${row.exportText}${row.profileText ? `  ${row.profileText}` : ''}${row.problem ? `  문제: ${row.problem}` : ''}`)
      }
      return
    }
    default:
      if (command && AI_COMMANDS[command]) return AI_COMMANDS[command]({ positional, options })
      console.log(USAGE)
      if (command && command !== 'help' && command !== '--help') process.exitCode = 1
  }
}

run(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
