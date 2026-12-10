import { PYTHON_TOOLS_NEEDED, PYTHON_TOOLS_NEXT } from '../shared/stageSetup'

const MISSING = /ModuleNotFoundError: No module named '(PIL|numpy)\b/

/**
 * M32: a step script that stopped because the set Python has no Pillow or NumPy, said the way the notice says it;
 * null for any other failure. `execFile` puts the script's stderr in the error (message and `stderr`).
 */
export function pythonToolsError(error: unknown): Error | null {
  const stderr = typeof error === 'object' && error !== null && 'stderr' in error ? String((error as { stderr: unknown }).stderr) : ''
  const text = `${error instanceof Error ? error.message : String(error)}\n${stderr}`
  return MISSING.test(text) ? new Error(`${PYTHON_TOOLS_NEEDED}. ${PYTHON_TOOLS_NEXT}`, { cause: error }) : null
}
