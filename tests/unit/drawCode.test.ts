import { execFile } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { lookCommand } from '../../src/core/stages/drawCode'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

// W166: draw.py is written by an AI. Its sandbox is macOS's own.
const pythonPath = process.env.AIXEL_TEST_PYTHON ?? 'python3'
const mac = it.runIf(process.platform === 'darwin')
const worker = (tool: 'claude' | 'codex') => ({ type: 'cli' as const, choice: { tool, account: null, model: null, effort: null } })
let dir: string
let app: string
beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'aixel-draw-code-')))
  app = join(dir, 'app')
  await mkdir(join(app, 'resources', 'stages'), { recursive: true })
  await mkdir(join(app, 'python'))
  await copyFile(resolve('resources/stages/look.sh'), join(app, 'resources', 'stages', 'look.sh'))
  await symlink(resolve('python/draw_code.py'), join(app, 'python', 'draw_code.py'))
  await writeFile(join(app, 'python', 'small_look.py'), 'import sys\nfrom pathlib import Path\nsys.path.insert(0, str(Path(__file__).parent))\nimport draw_code\ndraw_code.run()\nprint("looked")\n')
})
afterAll(() => rm(dir, { recursive: true, force: true }))

async function look(name: string, code: string): Promise<{ stdout: string; stderr: string; folder: string }> {
  const folder = join(dir, name)
  await mkdir(folder)
  await writeFile(join(folder, 'draw.py'), code)
  const [file, ...args] = lookCommand({ resourceRoot: app, pythonPath }, folder, 'small_look', worker('claude'))
  const { stdout, stderr } = await promisify(execFile)(file, args).catch((error: { stdout: string; stderr: string }) => error)
  return { stdout, stderr, folder }
}

mac('runs draw.py in its folder, and stops the network, other programs and writing anywhere else', async () => {
  const { stdout, folder } = await look('tries', `
import os, socket
open('made.txt', 'w').write('x')
tries = [lambda: open('../out.txt', 'w'), lambda: open('/tmp/aixel-draw-code.txt', 'w'), lambda: os.symlink('/tmp', '../link'),
         lambda: socket.create_connection(('127.0.0.1', 9), 1), os.fork, lambda: os.posix_spawn('/usr/bin/true', ['true'], {})]
for act in tries:
    try:
        act()
        print('allowed')
    except PermissionError:
        print('stopped')
`)
  expect(stdout.trim().split('\n')).toEqual([...Array<string>(6).fill('stopped'), 'looked'])
  expect((await readdir(folder)).sort()).toEqual(['draw.py', 'made.txt'])
  expect(await readdir(dir)).not.toContain('out.txt')
})

mac('says where draw.py went wrong and shows nothing', async () => {
  const { stdout, stderr } = await look('wrong', 'x = 1\nprint(y)\n')
  expect(stderr).toMatch(/line 2[\s\S]*NameError/)
  expect(stdout).not.toContain('looked')
})

it('leaves the sandbox to Codex, which cannot start a second one', () => {
  expect(lookCommand({ resourceRoot: '/app', pythonPath: 'python3' }, '/run', 'direct_look', worker('codex')).slice(1)).toEqual(['python3', '/run', 'direct_look', 'codex'])
  expect(lookCommand({ resourceRoot: '/app', pythonPath: 'python3' }, '/run', 'direct_look', worker('claude')).slice(1)).toEqual(['python3', '/run', 'direct_look'])
})
