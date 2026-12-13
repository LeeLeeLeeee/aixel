import type { ReactNode } from 'react'
import { REPEAT_LABELS, type TileView } from '../../shared/tileKinds'

function Diagram({ label, children }: { label: string; children: ReactNode }) {
  return <svg className="material-preview" role="img" aria-label={label} width="92" height="58" viewBox="0 0 92 58">
    {children}
  </svg>
}

export function MaterialSizePreview({ size, characterHeight }: { size: number; characterHeight: number }) {
  const scale = 42 / Math.max(size, characterHeight)
  const tile = size * scale
  const person = characterHeight * scale
  return <Diagram label={`한 칸 ${size}px와 기준 캐릭터 키 ${characterHeight}px 비교`}>
    <path d="M8 50h76" stroke="#657476" />
    <g transform={`translate(25 ${50 - person}) scale(${person / 40})`} fill="#d9c5a0">
      <circle cy="6" r="6" />
      <path d="M-6 14h12l4 13h-5v13h-4v-12h-2v12h-4v-13h-5z" />
    </g>
    <rect x="40" y={50 - tile} width={tile} height={tile} fill="#355452" stroke="#8fb3a9" />
  </Diagram>
}

const viewpoints: Record<TileView, { label: string; outline: string }> = {
  side: { label: '옆모습 띠', outline: 'M16 22h60v14H16z M36 22v14m20-14v14' },
  'top-down': { label: '탑다운 네모', outline: 'M28 11h36v36H28z M46 11v36 M28 29h36' },
  quarter: { label: '쿼터뷰 마름모', outline: 'M46 12 80 29 46 46 12 29z M29 20.5l34 17m0-17-34 17' }
}

export function MaterialViewPreview({ view }: { view: TileView }) {
  const { label, outline } = viewpoints[view]
  return <Diagram label={label}><path d={outline} fill="#355452" stroke="#8fb3a9" /></Diagram>
}

const grid = 'M22 5h48v48H22z M38 5v48m16-48v48 M22 21h48m-48 16h48'

export function MaterialRepeatPreview({ repeat }: { repeat: keyof typeof REPEAT_LABELS }) {
  return <Diagram label={`3×3 반복 · ${REPEAT_LABELS[repeat]}`}>
    <path d={grid} fill="#355452" stroke="#8fb3a9" />
    <g fill="none" stroke="#fff0bd" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
      {repeat !== 'vertical' && <path d="M26 29h40m-4-4 4 4-4 4" />}
      {repeat !== 'horizontal' && <path d="M46 9v40m-4-4 4 4 4-4" />}
    </g>
  </Diagram>
}

const samples = [0, 1, 0, 2, 0, 3, 1, 3, 2]
const fills = ['#355452', '#51465c', '#67543b', '#40506a']

export function MaterialVariantsPreview({ count }: { count: number }) {
  return <Diagram label={`3×3 배치 · 변형 ${count}가지`}>
    {samples.map((sample, i) => {
      const x = 22 + (i % 3) * 16
      const y = 5 + Math.floor(i / 3) * 16
      const variant = sample % count
      return <g key={i}>
        <rect x={x} y={y} width="16" height="16" fill={fills[variant]} />
        <text x={x + 8} y={y + 11} fill="#f2e9d6" textAnchor="middle" fontSize="9">{'ABCD'[variant]}</text>
      </g>
    })}
    <path d={grid} fill="none" stroke="#8fb3a9" />
  </Diagram>
}
