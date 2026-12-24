import type { KindId } from '../../../shared/kinds'

const PATHS: Record<KindId, string> = {
  character: 'M15 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0M5 12l5-2h4l5 2M10 10v5l-2 6M14 10v5l2 6',
  item: 'M19 4l-9 9M19 4l-1 4-7 7-3-3 7-7zM6 12l6 6M8 16l-4 4',
  prop: 'M4 9l8-4 8 4v8l-8 4-8-4zM4 9l8 4 8-4M12 13v8',
  background: 'M3 5h18v14H3zM3 16l5-5 4 4 4-5 5 6M8 8h1',
  ui: 'M3 4h18v10H3zM3 8h18M5 17h14v4H5zM5 19h8',
  effect: 'M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  material: 'M4 4h16v16H4zM4 12h16M12 4v8M8 12v8M16 12v8',
  tileset: 'M4 4h16v16H4zM8 9c2-2 6-2 8 0s1 6-1 7-5 1-7-1-1-5 0-6z',
  wall: 'M3 20V8l9-4 9 4v12M3 12l9-4 9 4M12 4v4',
  door: 'M5 21V8a7 7 0 0114 0v13zM9 21V10h6v11M13 15h.5'
}

export function KindIcon({ kind }: { kind: KindId }): React.JSX.Element {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[kind]} /></svg>
}
