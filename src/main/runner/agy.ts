// agy (Antigravity CLI) for drawing and pixelization. In drawing runs, agy keeps its generated
// pictures in its own conversation folder (`~/.gemini/antigravity-cli/brain/<대화 ID>/`), as transparent PNGs. It
// cannot copy them out without a shell, so the run reads only, and the app copies the conversation's new PNGs into
// the run's out/ when agy has ended. The login and the account folder are agy's own; the app only uses them.
import { constants, copyFile, lstat, mkdir, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { PIXELIZATION_TOOLS } from '../../core/ai/keys'
import type { LaunchSpec } from './launch'
import { PictureRecoveryError, saveOriginal } from './pictureFiles'

/** The model the earlier workbench drew with; a model typed in the run choice wins. */
export const AGY_DESIGN_MODEL = 'gemini-4-neon-high'
/** Three candidates take agy a few minutes; agy ends its own turn after this. */
const PRINT_TIMEOUT = '900s'
const CONVERSATION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const PICTURES = new Set(['.png', '.jpg', '.jpeg', '.webp'])

const AGY_DESIGN_PROMPT = 'aixel 앱이 비대화형으로 띄운 디자인 실행입니다. 질문할 사람이 없으니 막히면 이유를 남기고 끝냅니다. 그림은 image-generator 하위 에이전트로 그리고, 셸 명령은 쓰지 않습니다. 시안 선택과 확정은 사람이 앱에서 합니다.'

/** `agy -p`: edits only inside the run folder (accept-edits), no shell; the stream is read by `createLineReader('agy')`. */
export function agyArgs(spec: LaunchSpec, unseenRule: string): string[] {
  const { model } = spec.choice
  const files = spec.images?.map((file) => basename(file)).join(', ')
  const prompt = spec.imagesOnly
    ? `view_file로 ${files}을 열고 JSON만 답하세요. 셸, 그림 생성, 파일 쓰기는 쓰지 않습니다.\n\n${spec.prompt}`
    : spec.pixelization
      ? `aixel 앱의 비대화형 픽셀화 실행입니다. view_file로 시안 ${files}을 먼저 열고 aixel MCP로 초안을 고칩니다. ${unseenRule} 셸, 그림 생성, 파일 쓰기는 쓰지 않습니다.\n\n${spec.prompt}`
      : `${AGY_DESIGN_PROMPT}\n\n${spec.prompt}`
  return [
    '-p', prompt,
    '--output-format', 'stream-json',
    '--mode', 'accept-edits',
    '--disable-slash-commands',
    '--print-timeout', spec.imagesOnly ? `${spec.reviewTimeoutSeconds ?? 60}s` : spec.pixelization ? `${spec.pixelization.timeoutSeconds}s` : PRINT_TIMEOUT,
    ...(spec.imagesOnly || spec.pixelization ? ['--settings', join(spec.cwd, '.agents', 'pixelization-settings.json')] : []),
    '--model', model ?? AGY_DESIGN_MODEL
  ]
}

/** The style job owns this temporary workspace and removes it when the run ends. */
export async function prepareAgyPixelization(spec: LaunchSpec, mcpName: string): Promise<void> {
  const configDir = join(await realpath(spec.cwd), '.agents')
  await mkdir(configDir, { mode: 0o700 })
  await writeFile(join(configDir, 'mcp_config.json'), JSON.stringify({
    mcpServers: spec.imagesOnly ? {} : {
      [mcpName]: {
        serverUrl: spec.mcpUrl, headers: { Authorization: `Bearer ${spec.token}` },
        enabledTools: PIXELIZATION_TOOLS,
        tools: Object.fromEntries(PIXELIZATION_TOOLS.map((name) => [name, { eager: true }]))
      }
    }
  }), { mode: 0o600 })
  await writeFile(join(configDir, 'pixelization-settings.json'), JSON.stringify({
    toolPermission: 'request-review', allowNonWorkspaceAccess: false,
    permissions: {
      allow: spec.imagesOnly ? [] : PIXELIZATION_TOOLS.map((name) => `mcp(${mcpName}/${name})`),
      deny: ['command(*)', 'unsandboxed(*)', 'write_file(*)', `read_file(${configDir})`, 'read_url(*)', 'execute_url(*)', 'download_url(*)']
    }
  }), { mode: 0o600 })
}

/** Where agy keeps each conversation's files. AIXEL_AGY_BRAIN: a stand-in folder for the tests' fake agy. */
export function agyBrain(env: NodeJS.ProcessEnv): string {
  return env.AIXEL_AGY_BRAIN || join(env.HOME || homedir(), '.gemini', 'antigravity-cli', 'brain')
}

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))

async function newPictures(brain: string, sessions: Iterable<string>, since: number): Promise<{ file: string; at: number; size: number }[]> {
  const found: { file: string; at: number; size: number }[] = []
  for (const session of new Set(sessions)) {
    if (!CONVERSATION.test(session)) continue
    const folder = join(brain, session)
    const names = await readdir(folder).catch(() => [] as string[])
    for (const name of names) {
      if (!PICTURES.has(extname(name).toLowerCase())) continue
      const info = await lstat(join(folder, name)).catch(() => null)
      if (info?.isFile() && info.mtimeMs >= since) found.push({ file: join(folder, name), at: info.mtimeMs, size: info.size })
    }
  }
  return found.sort((a, b) => a.at - b.at || a.file.localeCompare(b.file))
}

/**
 * Preserve every PNG in this run's conversations. Number candidates oldest first only within the requested count.
 * Waits until two looks a second apart see the same files and sizes (a picture may still be
 * being written when agy ends). Returns how many it copied; a JPG or WebP without any PNG is refused with why.
 * `exact`: each picture has a place (a direction, a sheet), so any other number of PNGs is refused rather than guessed.
 */
export async function collectAgyPictures(brain: string, sessions: Iterable<string>, since: number, out: string, count: number, exact = false): Promise<number> {
  const ids = [...sessions]
  let pictures = await newPictures(brain, ids, since)
  for (let look = 0; look < 10; look++) {
    await wait(1000)
    const again = await newPictures(brain, ids, since)
    const same = again.length === pictures.length && again.every((p, i) => p.file === pictures[i].file && p.size === pictures[i].size)
    pictures = again
    if (same) break
  }
  const pngs = pictures.filter(({ file }) => extname(file).toLowerCase() === '.png')
  if (pngs.length === 0 && pictures.length > 0) {
    throw new Error(`agy가 PNG가 아닌 그림(${extname(pictures[0].file)})만 냈습니다. 시안은 투명 배경 PNG여야 해서 받지 않았습니다.`)
  }
  const originals: string[] = []
  for (const { file } of pngs) originals.push(await saveOriginal(out, await readFile(file)))
  if (!originals.length) return 0
  if (originals.length > count) {
    throw new PictureRecoveryError(originals, `agy가 요청한 ${count}장보다 많이 그려 추가 비용이 들었을 수 있습니다.`)
  }
  if (exact && originals.length < count) {
    throw new PictureRecoveryError(originals, `요청한 ${count}장을 다 받지 못해 그림의 자리를 정할 수 없습니다.`)
  }
  for (const [i, file] of originals.entries()) {
    try {
      await copyFile(file, join(out, `candidate-${i + 1}.png`), constants.COPYFILE_EXCL)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      throw new PictureRecoveryError(originals, '기존 후보와 이름이 겹쳐 결과를 정할 수 없습니다.')
    }
  }
  return originals.length
}
