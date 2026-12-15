// W81 F2: a copy of the onboarding 톨 with its walk forgotten, stand-in AIs and the 「새 작업 화면」 setting.
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { prepareTaskFixture } from './taskFixture'
import { onboarding } from './w74LnFixture'

const pythonPath = process.env.AIXEL_TEST_PYTHON

// The stand-in Codex draws each cut from its pose picture, then passes the pose review (as in pickMotion.spec.ts).
const drawPoseSheet = `dir="$PWD"
read_dir=""
for arg in "$@"; do
  if [ "$read_dir" = "yes" ]; then dir="$arg"; read_dir=""; fi
  if [ "$arg" = "-C" ]; then read_dir="yes"; fi
done
if [ -f "$dir/reference-02-pose.png" ]; then
  mkdir -p "$dir/out"
  cp "$dir/reference-02-pose.png" "$dir/out/candidate-1.png" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi`

export async function tallCopy(name: string) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(name, onboarding)
  const assets = join(fixture.library.root, 'assets')
  let assetId = ''
  for (const id of await readdir(assets)) {
    const metaPath = join(assets, id, 'meta.json')
    if (!existsSync(metaPath)) continue
    const meta = JSON.parse(await readFile(metaPath, 'utf8'))
    if (meta.name !== '톨') continue
    assetId = id
    // No motion yet: the copy forgets its walk.
    await writeFile(metaPath, JSON.stringify({ ...meta, motions: {} }, null, 2))
    for (const stage of await readdir(join(assets, id, 'stages'))) {
      if (stage.startsWith('motion-')) await rm(join(assets, id, 'stages', stage), { recursive: true, force: true })
    }
  }
  if (!assetId) throw new Error('온보딩 라이브러리에 톨이 없습니다')
  const dir = join(fixture.library.root, '..')
  const bin = join(dir, 'bin')
  await mkdir(bin, { recursive: true })
  // One answer for the pose review (ok, note) and the picture review (requested, natural, summary, issues).
  const answer = { ok: true, note: '걷기로 읽힙니다.', requested: true, natural: true, summary: '걷기로 읽힙니다.', issues: [] }
  const pose = JSON.stringify({ message: JSON.stringify(answer) })
  // Every AI the app may call is a stand-in, with its own empty account folder.
  for (const tool of ['codex', 'claude', 'agy']) {
    await writeFile(join(bin, tool), `#!/bin/sh\n${drawPoseSheet}\nFAKE_PLAN='${pose}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`)
    await chmod(join(bin, tool), 0o755)
    await mkdir(join(dir, `${tool}-account`), { recursive: true })
  }
  const settings = async (workspace: boolean) => {
    await mkdir(fixture.userData, { recursive: true })
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ workspace, pythonPath, agyDraw: false }))
  }
  await settings(true)
  const launch = { ...fixture.launch, env: { ...fixture.launch.env, PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(dir, 'codex-account'), CLAUDE_CONFIG_DIR: join(dir, 'claude-account'), QUIET_WINDOW: '1' } }
  /** `video`: a folder to record the window into (the walkthrough recordings). */
  const open = async (work: (page: Page, app: ElectronApplication) => Promise<void>, video?: string) => {
    const app = await electron.launch(video ? { ...launch, recordVideo: { dir: video, size: { width: 1280, height: 720 } } } : launch)
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await work(page, app)
    } finally {
      await app.close()
    }
  }
  return { fixture, assetId, settings, open }
}
