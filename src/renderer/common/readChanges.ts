/** Changes received after a list read began take precedence over that read's rows. */
export function mergeReadChanges<T>(rows: T[], idOf: (row: T) => string, changes: ReadonlyMap<string, T>, includeNew = false): T[] {
  const merged = new Map(rows.map((row) => [idOf(row), row]))
  for (const [id, row] of changes) {
    if (includeNew || merged.has(id)) merged.set(id, row)
  }
  return [...merged.values()]
}
