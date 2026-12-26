import { DragHandle } from '../scene/DragHandle'

/** 그림 위의 끄는 틀. 자리는 칸 단위이고, 화살표로 한 칸씩 옮깁니다. */
export function MoveFrame({ name, label, box, zoom, flip, width, onMove }: {
  /** 이름표가 찾는 이름. */
  name: string
  label: string
  box: { x: number; y: number; width: number; height: number }
  zoom: number
  flip: boolean
  /** 그림의 가로 칸 수. */
  width: number
  onMove: (x: number, y: number) => void
}): React.JSX.Element {
  return <DragHandle data-handle={name} className="ed-move-frame" aria-label={label} title={label}
    style={{ left: (flip ? width - box.x - box.width : box.x) * zoom, top: box.y * zoom, width: box.width * zoom, height: box.height * zoom }}
    start={() => (dx, dy, _commit, keyboard) => {
      const cells = (moved: number): number => keyboard ? moved : Math.round(moved / zoom)
      onMove(box.x + cells(dx) * (flip ? -1 : 1), box.y + cells(dy))
    }}
    cancel={() => onMove(box.x, box.y)} />
}
