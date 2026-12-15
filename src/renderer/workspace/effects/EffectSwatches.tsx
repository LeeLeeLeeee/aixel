export function EffectSwatches({ colors, color, onColor, custom }: {
  colors: readonly string[]; color: string | null; onColor: (color: string) => void; custom?: boolean
}): React.JSX.Element {
  return <div className="d4-swatches">
    <span>{color}</span>
    {custom ? <input type="color" aria-label="손질 색" value={color?.slice(0, 7) ?? '#ffffff'}
      onInput={(event) => onColor(event.currentTarget.value)} /> : null}
    <div className="d4-swatches-grid">
      {colors.map((swatch, i) => <button type="button" key={`${swatch}/${i}`} aria-label={swatch} aria-pressed={color === swatch}
        title={swatch} style={{ background: swatch }} onClick={() => onColor(swatch)} />)}
    </div>
  </div>
}
