import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

export interface WorkbenchOpenRequest {
  screen: 'aixel-import'
  library: string
  gameId: string
  assetId: string
  exportVersion: number
}

function readText(path: string): string {
  try { return readFileSync(path, 'utf8') } catch { return '' }
}

function appFolder(appPath: string): string {
  const folder = resolve(process.env.AIXEL_WORKBENCH_APP ?? join(appPath, '..', 'game-workbench', 'app'))
  let name: unknown
  try { name = JSON.parse(readText(join(folder, 'package.json'))).name } catch { /* missing app */ }
  if (name !== 'game-workbench') throw new Error(`game-workbench 앱 폴더를 찾지 못했습니다 (${folder}).`)
  return folder
}

function handoff(electron: string, root: string, env: NodeJS.ProcessEnv): Promise<number | null> {
  return new Promise((done, fail) => {
    const child = spawn(electron, [root], { cwd: root, env: { ...env, GW_OPEN_HANDOFF: '1' }, stdio: 'ignore' })
    const timer = setTimeout(() => { child.kill(); fail(new Error('game-workbench가 요청에 응답하지 않았습니다.')) }, 20_000)
    child.once('error', (error) => { clearTimeout(timer); fail(error) })
    child.once('exit', (code) => { clearTimeout(timer); done(code) })
  })
}

function startDev(root: string, env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((done, fail) => {
    const dir = mkdtempSync(join(tmpdir(), 'aixel-workbench-'))
    const log = join(dir, 'start.log')
    const fd = openSync(log, 'w')
    const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'dev'], {
      cwd: root, env, detached: true, stdio: ['ignore', fd, fd]
    })
    closeSync(fd)
    const output = (): string => readText(log)
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearInterval(poll)
      clearTimeout(timer)
      child.unref()
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* the running app may hold the log open */ }
      if (error) fail(error)
      else done()
    }
    const started = (): boolean => output().includes('starting electron app')
    const poll = setInterval(() => { if (started()) finish() }, 300)
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error('game-workbench 창을 띄우는 시간이 초과되었습니다.'))
    }, 120_000)
    child.once('error', finish)
    child.once('exit', (code) => {
      if (started()) return finish()
      const last = output().trim().split('\n').at(-1) ?? ''
      finish(new Error(`game-workbench를 띄우지 못했습니다 (끝 코드 ${code ?? '없음'}). ${last}`))
    })
  })
}

export async function openWorkbench(appPath: string, request: WorkbenchOpenRequest): Promise<void> {
  const root = appFolder(appPath)
  const bin = readText(join(root, 'node_modules', 'electron', 'path.txt')).trim()
  const electron = join(root, 'node_modules', 'electron', 'dist', bin)
  if (!bin || !existsSync(electron)) throw new Error(`game-workbench 폴더에 Electron이 없습니다 (${root}).`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('ELECTRON_') && key !== 'GW_OPEN_HANDOFF'))
  env.GW_OPEN = JSON.stringify(request)
  if (readText(join(root, 'out', 'main', 'index.js')).includes('GW_OPEN_HANDOFF')) {
    const code = await handoff(electron, root, env)
    if (code === 0) return
    if (code !== 3) throw new Error(`game-workbench가 가져오기 요청을 받지 못했습니다 (끝 코드 ${code ?? '없음'}).`)
  }
  await startDev(root, env)
}
