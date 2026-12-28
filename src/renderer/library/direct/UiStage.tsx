import { useRef, type ReactNode } from 'react'
import { barCells, basicUiParts, bubbleCells, sliced, UI_PART_LABELS, UI_PARTS, unpackPicture, type UiPart } from '../../../shared/ui'
import { UiPicture, useBoxSize } from '../../workspace/ui/UiPicture'
import { UI_PLACES, UI_SCENE } from '../../workspace/ui/UiScene'

/** 새 UI 한 벌이 게임 화면에 놓인 모습. 그림을 누르면 그 부분을 빼거나 넣습니다. */
export function UiStage({ parts, palette, busy, onChange, children }: {
  parts: readonly UiPart[]; palette: readonly string[] | null; busy: boolean; onChange: (parts: UiPart[]) => void; children?: ReactNode
}): React.JSX.Element {
  const box = useRef<HTMLDivElement>(null)
  const room = useBoxSize(box)
  const scale = Math.max(1, Math.floor(Math.min(room.width / UI_SCENE.width, room.height / UI_SCENE.height)))
  const basic = basicUiParts(palette)
  return <div className="new-stage new-ui" role="region" aria-label="UI 한 벌">
    {children}
    <p className="new-ui-description">창, 대화 상자, 체력 막대, 단추에 말풍선과 고른 단추 표시를 더할 수 있습니다.</p>
    <div className="ui-scene-box" ref={box}>
      <div className="ui-scene" role="group" aria-label="만들 부분" style={{ width: UI_SCENE.width * scale, height: UI_SCENE.height * scale }}>
        {UI_PARTS.map((part) => {
          const { x, y, width, height } = UI_PLACES[part]
          const plain = part === 'window' ? basic.window : part === 'dialog' ? basic.dialog : { picture: basic.button.normal, slice: basic.button.slice }
          const cells = part === 'bar' ? barCells(basic.bar, width, 0.7) : part === 'pointer' ? unpackPicture(basic.pointer)
            : part === 'bubble' ? bubbleCells(basic.bubble, width, height!)
            : sliced(unpackPicture(plain.picture), plain.slice, width, height ?? plain.picture.height)
          const on = parts.includes(part)
          return <button key={part} type="button" className="new-ui-part" data-part={part} aria-pressed={on} disabled={busy} title={on ? '누르면 뺍니다' : '누르면 넣습니다'}
            style={{ left: x * scale, top: y * scale, width: cells.width * scale, height: cells.height * scale }}
            onClick={() => onChange(UI_PARTS.filter((id) => id === part ? !on : parts.includes(id)))}>
            {on ? <UiPicture cells={cells} scale={scale} label="" /> : null}
            <span>{on ? '✓' : '＋'} {part === 'bar' ? '체력 막대' : UI_PART_LABELS[part]}</span>
          </button>
        })}
      </div>
    </div>
  </div>
}
