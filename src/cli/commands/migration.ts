import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { MIGRATION_COMMANDS, runMigrationCommand } from '../../core/migration'

/**
 * `aixel migration <command> <library> --request <file.json>`: one step of a game-workbench batch migration. The
 * answer is a MigrationCommandResult on stdout; a deferral is an answer too. A failure exits with 1.
 */
export async function runMigration(positional: string[], options: Record<string, string>): Promise<void> {
  const [command, library] = positional
  if (!command || !(MIGRATION_COMMANDS as readonly string[]).includes(command)) throw new Error(`이전 명령을 적어 주세요: ${MIGRATION_COMMANDS.join(', ')}`)
  if (!library) throw new Error('라이브러리 폴더를 적어 주세요')
  if (!options.request) throw new Error('--request <요청.json>을 적어 주세요')
  const request = JSON.parse(await readFile(resolve(options.request), 'utf8')) as Record<string, unknown>
  const target = request.library as { root?: unknown } | undefined
  if (!target || resolve(String(target.root)) !== resolve(library)) throw new Error('요청의 library.root가 명령의 라이브러리와 다릅니다')
  try {
    // The tile kinds' bundle checks run the package's Python tools: out/main/cli.js → the package root.
    const resourceRoot = resolve(options.resources ?? resolve(dirname(process.argv[1] ?? '.'), '..', '..'))
    const result = await runMigrationCommand(command, request, { resourceRoot, pythonPath: options.python ?? 'python3' })
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    console.log(JSON.stringify({ ok: false, failed: error instanceof Error ? error.message : String(error) }, null, 2))
    process.exitCode = 1
  }
}
