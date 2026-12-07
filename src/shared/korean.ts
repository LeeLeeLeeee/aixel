const BATCHIM = [0, 1, 3, 6, 7, 8]

/** Particle after a number read in Korean: josa(3, '이', '가') → 이 (삼이), josa(2, '이', '가') → 가 (이가). */
export function josa(n: number, withBatchim: string, without: string): string {
  return BATCHIM.includes(Math.abs(n) % 10) ? withBatchim : without
}

/** 으로/로 after a number read in Korean: v3으로, v2로 (ㄹ받침 일, 칠, 팔도 로). */
export function ro(n: number): string {
  return [3, 6, 0].includes(Math.abs(n) % 10) ? '으로' : '로'
}
