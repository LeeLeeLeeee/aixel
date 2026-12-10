import { execFileSync } from 'node:child_process'

/**
 * The Python the step-script tests use: AIXEL_TEST_PYTHON, or the app's own default `python3`. Sets AIXEL_TEST_PYTHON
 * before the test workers start, so tests that read it never skip quietly. Throws, saying why, when that Python is
 * missing or has no Pillow and NumPy.
 */
export function useTestPython(): void {
  const given = process.env.AIXEL_TEST_PYTHON
  const python = given || 'python3'
  try {
    execFileSync(python, ['-c', 'import PIL, numpy'], { stdio: 'pipe' })
  } catch (error) {
    const why = error instanceof Error ? error.message.split('\n')[0] : String(error)
    throw new Error(`시험에 쓸 파이썬을 찾지 못했습니다: ${given ? `AIXEL_TEST_PYTHON=${given}` : 'python3'}에서 Pillow와 NumPy를 불러오지 못함 (${why}). ` +
      'Pillow와 NumPy가 있는 파이썬을 AIXEL_TEST_PYTHON에 적어 주세요. 단계 스크립트를 쓰는 시험이 그 파이썬으로 돕니다.')
  }
  process.env.AIXEL_TEST_PYTHON = python
}
