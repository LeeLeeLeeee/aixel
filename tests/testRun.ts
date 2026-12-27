import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Folders checks save pictures to when the variable is set. Each run writes into `<folder>/<run>` instead, so a run
 * never overwrites an earlier run's pictures and two runs never mix.
 */
export const CAPTURE_DIRS = [
  'AIXEL_E2E_SHOTS', 'AIXEL_E4C_SHOTS', 'AIXEL_F3_RECORD', 'AIXEL_GRID_SHOTS', 'AIXEL_GUIDE_SHEET', 'AIXEL_M10C_OUT',
  'AIXEL_M11B_SHOTS', 'AIXEL_M28_SHOTS', 'AIXEL_QMAP_SHOTS', 'AIXEL_REFVIEW_SHOTS', 'AIXEL_SHEET_OUT', 'AIXEL_SHOT_DIR', 'AIXEL_TILE_AREA_SHOTS',
  'AIXEL_W103_BODY_SHOTS', 'AIXEL_W103_FINAL_SHOTS', 'AIXEL_W103_SHOTS', 'AIXEL_W116_BODY_SHOTS',
  'CHECK_TRIAL_SHOTS', 'M33E_SHOTS', 'W100_B4_SHOTS', 'W102_SHOTS', 'W116_SHOTS', 'W126_SHOTS', 'W133_SHOTS', 'W154_SHOTS', 'W160_SHOTS', 'W166_SHOTS', 'W219_SHOTS', 'W228_SHOTS', 'W81_D4_SHOTS', 'W81_TIMELINE_RECORD', 'W82_I7B_SHOTS',
  'W97_WALK_SHOTS', 'W232_SHOTS', 'W233_SHOTS', 'W233_LAYER_SHOTS', 'W240_SHOTS', 'W245_SHOTS'
] as const

/** Variables that name one file, which the person chose; a run writes exactly there. */
export const CAPTURE_FILES = ['AIXEL_E2E_TRAVEL_SHOT', 'AIXEL_J5_GAME_SHOT', 'AIXEL_TILE_AREA_SHOT_SHEET', 'W84_GOLDEN_OUT'] as const

function branch(): string {
  try {
    const name = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    if (name && name !== 'HEAD') return name
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return 'no-git'
  }
}

/**
 * `<YYYYMMDD-HHMMSS>-<branch>-<random>`, in local time, safe as one folder name. The random part keeps two runs that
 * start in the same second (in one checkout, or in worktrees sharing a capture folder) from sharing a folder.
 */
export function runName(now: Date = new Date(), branchName: string = branch(), unique: string = randomBytes(3).toString('hex')): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  const time = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  return `${time}-${branchName.replace(/[^\w.-]+/g, '-')}-${unique}`
}

/**
 * Names this run once (AIXEL_TEST_RUN) and points every set capture folder into its own subfolder. The runner's
 * workers inherit the environment and load the config again; they keep the same name and folders.
 */
export function startTestRun(env: NodeJS.ProcessEnv = process.env, name: () => string = runName): string {
  // Playwright cleans outputDir recursively. Never use a path or another launcher's name there.
  const owner = env.TEST_WORKER_INDEX === undefined ? process.pid : process.ppid
  const previous = env.AIXEL_TEST_RUN
  if (env.AIXEL_TEST_RUN_PID === String(owner) && previous && /^[\w-][\w.-]*$/.test(previous)) return previous
  const run = name()
  env.AIXEL_TEST_RUN_PID = String(process.pid)
  env.AIXEL_TEST_RUN = run
  for (const key of CAPTURE_DIRS) {
    const base = env[key]
    if (!base) continue
    env[key] = join(base, run)
    mkdirSync(env[key], { recursive: true })
  }
  return run
}
