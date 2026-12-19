/** W96: a door set or a door frame prop that names a set (`exitSet`), as the library has them. */
export interface ExitSetRow { assetId: string; name: string; kind: 'door' | 'prop'; exitSet: string }

/**
 * Why `exitSet` cannot be taken by an asset of `kind` (`self` left out), or null. A 문틀 벌's name is its own; door frame
 * props share one name among themselves (a W95 set is several props) but not with a 문틀 벌.
 */
export function exitSetClash(rows: readonly ExitSetRow[], exitSet: string, kind: 'door' | 'prop', self?: string): string | null {
  const other = rows.find((row) => row.exitSet === exitSet && row.assetId !== self && (kind === 'door' || row.kind === 'door'))
  return other ? `벌 이름 「${exitSet}」은 「${other.name}」 ${other.kind === 'door' ? '문틀 벌' : '문틀 소품'}이 이미 씁니다. 다른 이름으로 고쳐 주세요.` : null
}
