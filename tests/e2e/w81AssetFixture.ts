// W81 F2: a copy of the onboarding 톨 with its walk forgotten, and stand-in AIs.
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import { prepareTaskFixture, writeTestSettings } from './taskFixture'
import { onboarding } from './w74LnFixture'

// The stand-in Codex draws each cut from its pose picture, then passes the pose review (as in pickMotion.spec.ts).
const drawPoseSheet = `dir="$PWD"
if [ -f "$(dirname "$0")/mock-cuts.json" ]; then
  export AIXEL_FAKE_CUTS="$(cat "$(dirname "$0")/mock-cuts.json")"
fi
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
fi
# W99 k4: a planned motion's sheet (the 기준 그림 in each planned cell), and its plan (the walk in plan-answer.json).
if [ -f "$dir/prompt.txt" ] && grep -q '동작 시트 그리기' "$dir/prompt.txt"; then
  node "${resolve('tests/fixtures/fake-sheet.mjs')}" "$(dirname "$0")/mock-source.png" "$@" "$dir" || exit 1
  echo '{"type":"turn.completed"}'
  exit 0
fi
if [ -f "$dir/base.png" ] && [ -f "$(dirname "$0")/plan-answer.json" ]; then
  printf '%s\\n' "$dir" >> "$(dirname "$0")/plan-calls.log" || exit 1
  cp "$dir/base.png" "$(dirname "$0")/mock-source.png" || exit 1
  FAKE_PLAN="$(cat "$(dirname "$0")/plan-answer.json")" exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"
fi`

/** W99 k4: the stand-in AI's plan of a walk (8 cuts, 100ms each). */
export const WALK_PLAN: { cuts: { durationMs: number; poseText: string; grounded: boolean; supportFoot?: string }[]; loopText?: string } = {
  cuts: ['왼발 뒤꿈치 디딤', '왼발로 체중 받음', '왼발 지나감', '오른발 앞으로', '오른발 뒤꿈치 디딤', '오른발로 체중 받음', '오른발 지나감', '왼발 앞으로']
    .map((poseText, i) => ({ durationMs: 100, poseText, grounded: true, supportFoot: i < 4 ? 'left' : 'right' })),
  loopText: '왼발 뒤꿈치 디딤으로 이어짐'
}

export async function tallCopy(name: string, { keepMotions = false } = {}) {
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
    if (keepMotions) break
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
  const pose = JSON.stringify({ message: JSON.stringify(answer), edits: [] })
  // W99 k4: the plan a 「계획 요청」 gets (a walk of 8 cuts; the cut row edits it).
  await writeFile(join(bin, 'plan-answer.json'), JSON.stringify({ edits: [], message: JSON.stringify(WALK_PLAN) }))
  const planLog = join(bin, 'plan-calls.log')
  await writeFile(planLog, '')
  // Every AI the app may call is a stand-in, with its own empty account folder.
  for (const tool of ['codex', 'claude', 'agy']) {
    await writeFile(join(bin, tool), `#!/bin/sh\n${drawPoseSheet}\nFAKE_PLAN='${pose}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`)
    await chmod(join(bin, tool), 0o755)
    await mkdir(join(dir, `${tool}-account`), { recursive: true })
  }
  await writeTestSettings(fixture.userData, { agyDraw: false })
  const launch = { ...fixture.launch, env: { ...fixture.launch.env, PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(dir, 'codex-account'), CLAUDE_CONFIG_DIR: join(dir, 'claude-account'), QUIET_WINDOW: '1' } }
  const open = async (work: (page: Page, app: ElectronApplication) => Promise<void>, cwd?: string) => {
    const app = await electron.launch({ ...launch, cwd })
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
  /** The plan the next 「계획 요청」 gets. */
  const setPlan = (plan: typeof WALK_PLAN) => writeFile(join(bin, 'plan-answer.json'), JSON.stringify({ edits: [], message: JSON.stringify(plan) }))
  const planCalls = async () => (await readFile(planLog, 'utf8')).trim().split('\n').filter(Boolean)
  return { fixture, assetId, open, launch, setPlan, planCalls }
}

/** W99 k4: the walk planned as the walkthrough keeps it (its first 6 cuts). */
export const WALK_PLAN_6 = { cuts: WALK_PLAN.cuts.slice(0, 6) }

/** W99 k4: a swing of 4 cuts (the plan a 공격 gets in the walkthrough). */
export const SWING_PLAN = {
  cuts: ['오른팔 뒤로 들어 올림', '오른팔 머리 위', '오른팔 앞으로 휘두름', '오른팔 아래로 내림'].map((poseText) => ({ durationMs: 90, poseText, grounded: true }))
}
