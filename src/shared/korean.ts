const BATCHIM = [0, 1, 3, 6, 7, 8]

/** Particle after a number read in Korean: josa(3, '이', '가') → 이 (삼이), josa(2, '이', '가') → 가 (이가). */
export function josa(n: number, withBatchim: string, without: string): string {
  return BATCHIM.includes(Math.abs(n) % 10) ? withBatchim : without
}

/** 으로/로 after a number read in Korean: v3으로, v2로 (ㄹ받침 일, 칠, 팔도 로). */
export function ro(n: number): string {
  return [3, 6, 0].includes(Math.abs(n) % 10) ? '으로' : '로'
}

/** 을/를 and the like after a word: the first form when the word's last syllable has a final consonant. M6a. */
export function wordJosa(word: string, withBatchim: string, without: string): string {
  // A word ending in a number reads the number in Korean: 「시안 2를」, 「v3을」 (흠 13).
  const digits = /(\d+)$/.exec(word.trim())?.[1]
  if (digits) return josa(Number(digits.slice(-1)), withBatchim, without)
  const code = word.trim().charCodeAt(word.trim().length - 1) - 0xac00
  return code >= 0 && code < 11172 && code % 28 !== 0 ? withBatchim : without
}

/** 으로/로 after a word: 로 when the last syllable has no final consonant or ends in ㄹ (「걷기」로, 「불」로, 「불꽃」으로). */
export function wordRo(word: string): string {
  const digits = /(\d+)$/.exec(word.trim())?.[1]
  if (digits) return ro(Number(digits.slice(-1)))
  const code = word.trim().charCodeAt(word.trim().length - 1) - 0xac00
  return code >= 0 && code < 11172 && code % 28 !== 0 && code % 28 !== 8 ? '으로' : '로'
}
