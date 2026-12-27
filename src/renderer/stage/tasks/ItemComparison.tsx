import { useEffect, useState, type ReactNode } from 'react'
import type { AssetRow } from '../../../shared/api'
import { HELD_SIZE_HINT, itemScene, sceneGround } from '../../../shared/gameScene'
import { ITEM_SIZES, type ItemSettings } from '../../../shared/kinds'
import { opaqueBox } from '../../../shared/mannequinHandles'
import { gameLabel, type StageDefaults } from '../../../shared/stages'
import { loadImage, pixels } from '../../common/images'
import { heroLabel, useGameScene } from '../../library/GameScene'
import { sceneHero } from '../../library/direct/ItemStage'
import { SceneBackdrop } from '../../library/direct/SceneBackdrop'

interface Controls {
  item: ItemSettings
  change: (value: ItemSettings) => void
  disabled: boolean
}

export function ItemSizeSelect({ item, change, disabled }: Controls) {
  return <select className="ws-btn" aria-label="아이템 캔버스" value={item.size} disabled={disabled} onChange={event => {
    const size = ITEM_SIZES.find(n => n === Number(event.currentTarget.value))
    if (size) change({ ...item, size })
  }}>
    {ITEM_SIZES.map(n => <option key={n} value={n}>캔버스 {n}×{n}px</option>)}
  </select>
}

export function useItemScene(root: string, assetId: string, enabled = true) {
  const key = 'aixel.item.scene:' + root + '|' + assetId
  const [profiles, setProfiles] = useState<StageDefaults[]>([])
  const [game, setGame] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    if (!enabled) return
    void Promise.all([window.aixelStageSetup.listProfiles(root), window.aixelExport.gameInfo({ root, assetId })]).then(([all, own]) => {
      if (!live || !all.ok) return
      setProfiles(all.profiles)
      const pick = localStorage.getItem(key) ?? (own.ok ? own.info.gameId : null)
      setGame(all.profiles.some(p => p.gameId === pick) ? pick ?? null : null)
    })
    return () => { live = false }
  }, [root, assetId, key, enabled])
  const { scene, why } = useGameScene(root, game, assetId)
  const picker = <select className="ws-btn" aria-label="비교할 게임" value={game ?? ''} onChange={event => {
    setGame(event.target.value || null)
    localStorage.setItem(key, event.target.value)
  }}>
    <option value="">게임 장면 고르기</option>
    {profiles.map(p => <option key={p.gameId} value={p.gameId ?? ''}>{gameLabel(p)}</option>)}
  </select>
  return { scene, picker, why }
}

function usePicture(src: string | null) {
  const [image, setImage] = useState<{ src: string; width: number; height: number; bottom: number; tall: number; long: number } | null>(null)
  useEffect(() => {
    let live = true
    if (src) void loadImage(src).then(img => {
      const box = opaqueBox(pixels(img))
      if (!live || !box) return
      const tall = box.bottom - box.top + 1
      setImage({ src, width: img.naturalWidth, height: img.naturalHeight, bottom: box.bottom + 1, tall, long: Math.max(tall, box.right - box.left + 1) })
    })
    return () => { live = false }
  }, [src])
  return image?.src === src ? image : null
}

function ItemSample({ src, n, estimate, ratio, current }: {
  src: string | null; n: number; estimate: boolean; ratio: (n: number) => string; current: string
}) {
  const image = usePicture(src)
  const scale = image && estimate ? (n - 2) / image.long : 1
  return <>
    <svg width="76" height="100%" viewBox="0 0 76 72">{image && <image className={estimate ? undefined : 'new-pixels'} href={image.src}
      x={Math.round(38 - image.width * scale / 2)} y={Math.round(68 - image.bottom * scale)} width={image.width * scale} height={image.height * scale} />}</svg>
    <span>{n}×{n}px<br />{current} {image && ratio(image.tall * scale)}</span>
  </>
}

export function ItemComparison({ root, assetId, item, change, picture, current, source, versions, selectedVersion, apply, disabled, children }: Controls & {
  source: string | null; versions: Map<number, { version: number; src: string }>; selectedVersion?: number
  root: string; assetId: string; picture: string | null; current?: number; apply: (() => Promise<void>) | null; children: ReactNode
}) {
  const { picker, scene: gameScene, why } = useItemScene(root, assetId)
  const scene = itemScene(gameScene, item.held)
  const [place, setPlace] = useState('바닥')
  const [characters, setCharacters] = useState<AssetRow[]>([])
  const image = usePicture(picture)
  const next = usePicture(versions.get(item.size)?.src ?? source)
  useEffect(() => {
    let live = true
    void window.aixel.currentLibrary().then(r => {
      if (live && r.ok && r.library.root === root) setCharacters(r.library.assets.filter(row => row.kind === 'character'))
    })
    return () => { live = false }
  }, [root])
  const { width, height } = scene.screen
  const foot = sceneGround(height)
  const hero = sceneHero(scene, 'side', width / 2 - 30, foot, 1)
  const tall = image?.tall ?? 0
  const long = image?.long ?? 0
  const slot = place === '가방 칸'
  const center = slot ? width / 2 : width / 2 + 16
  const y = slot ? height / 2 : foot
  const ratio = (n: number) => Math.round(n * 100 / scene.snapshot.height) + '%'
  const bigger = current && item.size > current
  const suggested = ITEM_SIZES.find(n => n >= Math.ceil(long * Math.SQRT2))
  const compare = current && item.size !== current ? next : null
  const scale = compare && !selectedVersion ? (item.size - 2) / compare.long : 1
  // 게임은 캔버스의 하단 중앙을 바닥에 놓는다. 예상 그림은 새 캔버스 가운데에 맞춘다.
  const gap = image ? image.height - image.bottom : 0
  const nextGap = !compare ? 0 : selectedVersion ? compare.height - compare.bottom : Math.round((item.size - compare.tall * scale) / 2)
  const draw = (pic: NonNullable<typeof image>, scale: number, x: number, top: number) => <image className={scale === 1 ? 'new-pixels' : undefined} href={pic.src}
    x={Math.round(x - pic.width * scale / 2)} y={top} width={pic.width * scale} height={pic.height * scale} />
  return <div className="item-compare">
    <div className="item-options">
      {picker}
      {['바닥', '가방 칸', '원본과 나란히'].map(label => <button type="button" className="ws-btn" key={label}
        aria-pressed={place === label} onClick={() => setPlace(label)}>{label}</button>)}
      <button type="button" className="ws-btn" aria-pressed={item.held} disabled={disabled}
        onClick={() => change({ ...item, held: !item.held, madeFor: null })}>손에 듦</button>
      {item.held && <select className="ws-btn" aria-label="들 캐릭터" value={item.madeFor ?? ''} disabled={disabled}
        onChange={event => change({ ...item, madeFor: event.target.value || null })}>
        <option value="">들 캐릭터 고르기</option>
        {characters.map(row => <option key={row.assetId} value={row.assetId}>{row.name}</option>)}
      </select>}
      {item.held && !item.madeFor && <span>캐릭터를 골라야 네 자세를 만듭니다.</span>}
    </div>
    {place === '원본과 나란히' ? children : <div className="item-scene">
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height="100%">
        <SceneBackdrop scene={scene} W={width} foot={foot} px={1} />
        {slot ? <rect x={center - 16} y={y - 16} width="32" height="32" rx="2" fill="#181818" stroke="#e8cab0" />
          : <image className="new-pixels" {...hero.image} />}
        {image && draw(image, 1, center, slot ? Math.round(y + tall / 2 - image.bottom) : foot - image.height)}
        {!slot && current && compare && <g opacity=".55">{draw(compare, scale, center + current / 2 + item.size / 2 + 4,
          selectedVersion ? foot - compare.height : foot - nextGap - compare.bottom * scale)}</g>}
      </svg>
      <div className="item-sizes">{ITEM_SIZES.map(n => {
        const version = versions.get(n)
        const actual = n === current ? picture : version?.src
        return <button key={n} type="button" className="ws-btn" aria-pressed={n === item.size} disabled={disabled}
          onClick={() => change({ ...item, size: n })}>
          <ItemSample src={actual ?? source} n={n} estimate={!actual} ratio={ratio}
            current={n === current ? '현재' : version ? version.version + '판' : '예상'} />
        </button>
      })}</div>
    </div>}
    <div className="item-options">
      <span>{why ?? (slot ? '가방 칸 예시 · 32×32px' : heroLabel(scene))}</span>
      {tall > 0 && <strong>현재 그림 높이 {tall}px · 키의 {ratio(tall)}</strong>}
      {place === '바닥' && item.held && <span>{HELD_SIZE_HINT}</span>}
      {place === '바닥' && gap > 0 && <span>{current}px · 바닥에서 {gap}칸 뜸</span>}
      {place === '바닥' && nextGap > 0 && <span>{item.size}px{!selectedVersion && ' 예상'} · 바닥에서 {nextGap}칸 뜸</span>}
      {current && item.madeFor && suggested && suggested > item.size && <button type="button" className="ws-btn" disabled={disabled}
        onClick={() => change({ ...item, size: suggested })}>회전 여백 확보 · {suggested}px</button>}
      {apply && <button className="ws-btn" type="button" disabled={disabled} onClick={() => void apply()}>
        {selectedVersion ? selectedVersion + '판 그림 불러오기' : bigger ? '그림 그대로 캔버스만 넓히기' : '그림 그대로 손 설정 적용'}</button>}
      {item.madeFor && <span>잡는 점은 마무리에서 정합니다.</span>}
    </div>
  </div>
}
