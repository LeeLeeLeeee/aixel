const BATCHIM = [0, 1, 3, 6, 7, 8]

/** Particle after a number read in Korean: josa(3, '이', '가') → 이 (삼이), josa(2, '이', '가') → 가 (이가). */
export function josa(n: number, withBatchim: string, without: string): string {
  return BATCHIM.includes(Math.abs(n) % 10) ? withBatchim : without
}
