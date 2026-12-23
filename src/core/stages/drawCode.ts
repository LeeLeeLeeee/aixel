import { join } from 'node:path'
import type { RunWorker } from '../../shared/runs'

/** W166: these paint with code of their own on the game's grid. agy only makes pictures. */
export const drawsWithCode = (worker: RunWorker): boolean =>
  worker.type === 'cli' && (worker.choice.tool === 'codex' || worker.choice.tool === 'claude')

/**
 * The one command such a run may use: it runs the run folder's draw.py without a network, writing only in that folder, and
 * shows the AI what it drew. `look`: our script in python/ that makes the views. The runner request goes with it as
 * `{ direct: true, write: true, command, followUp? }`.
 */
export const lookCommand = (options: { resourceRoot: string; pythonPath: string }, folder: string, look: string, worker: RunWorker): string[] => [
  join(options.resourceRoot, 'resources', 'stages', 'look.sh'), options.pythonPath, folder, look,
  ...(worker.type === 'cli' && worker.choice.tool === 'codex' ? ['codex'] : [])
]
