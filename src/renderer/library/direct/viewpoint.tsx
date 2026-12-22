import type { ReactNode } from 'react'
import type { AssetViewpoint } from '../../../shared/mannequin'
import { Choices, clamp, Part, Pills, Tag, type Look, type Scene } from './stage'

export const VIEW_LABELS: Record<AssetViewpoint, string> = { side: '옆모습', quarter: '쿼터뷰', 'top-down': '탑다운' }
const ORDER: readonly AssetViewpoint[] = ['side', 'quarter', 'top-down']

/** 에셋의 시점. `picked`가 빈 글이면 게임 시점을 따릅니다. */
export interface ViewPick {
  picked: AssetViewpoint | ''
  game: AssetViewpoint
  /** 게임을 골랐을 때만 게임 시점과 견줍니다. */
  hasGame: boolean
}
export const viewNow = ({ picked, game }: ViewPick): AssetViewpoint => picked || game
export const viewDiffers = (pick: ViewPick): boolean => pick.hasGame && viewNow(pick) !== pick.game

/** 빈 곳을 끌거나 그림 아래 이름을 눌러 시점을 고르는 부분. 시점이 있는 모든 종류가 함께 씁니다. */
export function viewpointScene<V>({ pickOf, put, offered = ORDER, extra }: {
  pickOf: (value: V) => ViewPick
  /** 게임 시점과 같으면 빈 글을 받습니다. */
  put: (value: V, picked: AssetViewpoint | '') => V
  offered?: readonly AssetViewpoint[]
  /** 오른쪽 칸에서 시점 아래에 둘 것(방향 세트). */
  extra?: (value: V) => ReactNode
}) {
  const set = (value: V, view: AssetViewpoint | ''): V => put(value, view === pickOf(value).game ? '' : view)
  const name = (pick: ViewPick, view: AssetViewpoint): string => `${VIEW_LABELS[view]}${pick.hasGame && view === pick.game ? ' · 게임' : ''}`
  const first = ORDER.indexOf(offered[0])
  const drags: Scene<V>['drags'] = {
    turn: (_arg, { value }) => {
      const from = Math.max(first, ORDER.indexOf(viewNow(pickOf(value))))
      return {
        move(dx, dy) {
          const turn = clamp(from + (dx + dy * 0.7) / 150, first - 0.15, 2.15)
          return { value: set(value, ORDER[clamp(Math.round(turn), first, 2)]), free: { turn } }
        },
        rest: (next) => ({ turn: ORDER.indexOf(viewNow(pickOf(next))) })
      }
    }
  }
  const keys: Scene<V>['keys'] = {
    turn: (_arg, dx, dy, _big, { value }) => {
      const next = offered[offered.indexOf(viewNow(pickOf(value))) + (dx || dy)]
      return next ? set(value, next) : null
    }
  }
  return {
    drags, keys, set,
    /** 돌리는 중이면 사이 값, 아니면 고른 시점의 자리(0 옆모습, 1 쿼터뷰, 2 탑다운). */
    turnOf: ({ value, free }: Look<V>): number => free?.turn ?? ORDER.indexOf(viewNow(pickOf(value))),
    tag({ value, sel }: Look<V>, x: number, y: number, onChange: (value: V) => void, more = ''): React.JSX.Element {
      const pick = pickOf(value), now = viewNow(pick), differs = viewDiffers(pick)
      if (sel === 'view') {
        return <Choices<AssetViewpoint | 'game'> x={x} y={y} label="시점 고르기" now={now} onPick={(view) => onChange(set(value, view === 'game' ? '' : view))}
          options={[...offered.map((view) => [view, name(pick, view)] as const), ...(differs ? [['game', '↺ 게임 시점으로'] as const] : [])]} />
      }
      return <Part id="view" drag="turn" label={`시점 ${VIEW_LABELS[now]}`} on={false} cursor="ew-resize" focusKey="s-view-name">
        <rect className="new-clear" x={x - 80} y={y - 14} width={160} height={28} />
        <Tag x={x} y={y} text={`${VIEW_LABELS[now]}${differs ? ' · 게임 시점과 다름' : ''}${more}`} tone={differs ? 'warn' : ''} />
      </Part>
    },
    panel(value: V, onChange: (value: V) => void): { title: string; body: ReactNode } {
      const pick = pickOf(value), differs = viewDiffers(pick)
      return {
        title: '시점', body: <>
          <Pills label="시점" now={viewNow(pick)} options={offered.map((view) => [view, name(pick, view)] as const)} onPick={(view) => onChange(set(value, view))}
            hint={differs ? '게임 시점과 다름 · 이 에셋만' : null} />
          {differs ? <button type="button" className="btn new-field" onClick={() => onChange(set(value, ''))}>게임 시점으로</button> : null}
          {extra?.(value)}
        </>
      }
    }
  }
}

