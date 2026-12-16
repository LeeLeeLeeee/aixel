# M38 약속: 레이어 이펙트 (문서 칸, 수명 식, 묶음, 게임 쪽)

M38의 aixel 단위(E1 문서와 계산, E2 단계와 화면, E3 굽기와 보내기)와 game-workbench 단위(E4 읽기·받기·굽기, E5 미리 보기, E6 Godot)가 함께 지킬 약속입니다. 단위끼리 꼴이 다르면 이 문서가 기준입니다. 바꿀 일이 생기면 리드에게 먼저 알리고 같이 고칩니다.

- 타입: aixel `src/shared/layered/types.ts`(`EffectLasts`, `EffectLayerPlay`, `EFFECT_LAYER_ID_PATTERN`, `EFFECT_LAYERED_TEMPLATES`, `EffectLayeredRequest`, `EffectLayeredStageView`, `LayeredEffectJson`)
- 근거: M38 설계 노트(agy 검토 반영판), 화면 시안 v2 https://claude.ai/artifact/2HyW7mBzwH83mBfnSzFyMP 와 그 리뷰 22건, M37 약속 `docs/contracts/m37-layers.md`
- game-workbench 담당은 0절, 2절(수명 식), 5절(묶음), 6절(게임 쪽)만 읽어도 됩니다. game-workbench 저장소의 `docs/design/ai-asset-tool/export-bundle-spec.md`와 `import-contract.md`에 같은 내용을 짧게 적었습니다.

단위: 위치와 크기는 모두 **픽셀(px)**, 시간은 모두 **밀리초(ms)**입니다. 위치는 이펙트 캔버스 왼쪽 위가 (0, 0)입니다. M37 약속의 1–2절(레이어 네 종류, 레이어마다 따로 반복, 시각 τ의 그림, 굽는 컷)은 그대로 씁니다.

## 0. 정한 것 한눈에

- **방식:** 레이어 이펙트는 방식 id `'pixel'` 그대로이고, `kind-request.json`의 `settings.kind === 'effect'`이면서 `layered`가 있으면 레이어 이펙트입니다(3-1). M37 소품과 같은 갈림입니다.
- **단계:** `04-layers` 레이어 편집 **한 단계**이고, 이 단계가 보내는 단계입니다(3-2).
- **문서:** M37 `LayeredDoc`에 `anchor`(기준점), 레이어마다 `play`(게임에서 트는 법)를 더합니다. 바탕 레이어는 없습니다(1절).
- **레이어 id:** 이펙트 문서는 `^[a-z][a-z0-9-]{0,31}$`(영문 소문자로 시작). 게임 층 id 규칙(`^[a-z][a-z0-9-]{0,47}$`)을 늘 지키게 하려는 것입니다(1-2).
- **수명 식 하나:** `한 바퀴 = 굽힌 컷 시간 합`일 때 `once` = 한 바퀴, `cast` = `max(1, 올림(시전 남은 시간 ÷ 한 바퀴)) × 한 바퀴`, `{ ms }` = `올림(ms ÷ 한 바퀴) × 한 바퀴`. aixel 무대, game-workbench 미리 보기, Godot이 모두 이 식을 씁니다(2절). **「시전 동안」도 「정한 시간」처럼 돌던 바퀴를 마치고 사라집니다**(리드 결정, 2026-12-10).
- **보내는 꼴:** `effect.json` v2 그대로. 레이어 하나가 시트 층 하나(`style: 'sheet'`, 파일 `layers/<id>.png`)이고, 한 번 터지는 값 레이어만 값 층으로 보내 game-workbench가 굽습니다(4절, 5절).
- **새 칸:** 층의 `lasts`(시트 층만)와 `blend: 'add'`(모든 층). 둘 다 선택 칸이라 옛 이펙트는 한 글자도 바뀌지 않습니다.
- **갈래:** game-workbench는 `layers/` 시트 층이 하나라도 있는 이펙트 묶음을 갈래 `layers`로 읽고, 값 이펙트 설치 길(`aixelValueImport`)로 설치합니다. 갈래가 `layers` ↔ `values`로 바뀌어도 같은 길이고, 새 판에 없는 `layers/*.png`는 지웁니다(6-1).

## 1. 문서

### 1-1. 이펙트용 칸

```ts
interface LayeredDoc {
  version: 1
  canvas: { width: number; height: number }   // 8–256 each, never changed after the asset is made
  layers: LoopLayer[]                          // 앞(위)부터
  anchor?: { x: number; y: number }            // M38: 이펙트에 꼭. 소품에는 없음
}

interface LoopLayer {
  // ...M37 칸 그대로
  play?: EffectLayerPlay                       // M38: 이펙트의 모든 레이어에 꼭. 소품에는 없음
  scale?: number                               // 이펙트 레이어 배율, 생략하면 1
}

type EffectLasts = 'once' | 'cast' | { ms: number }
interface EffectLayerPlay {
  lasts: EffectLasts       // 2절
  delayMs: number          // 0–10000, 정수
  follow: 'world' | 'anchor'
  behind: boolean          // 캐릭터 뒤
}
```

| 칸 | 뜻 | 범위 | 템플릿 아닌 새 레이어의 기본값 |
|---|---|---|---|
| `anchor` | 캐릭터의 붙는 곳에 놓이는 점(캔버스 좌표). 화면 이름은 「기준점(이펙트 전체)」 | 정수, −1024–2048 | 캔버스 가운데 `(floor(w ÷ 2), floor(h ÷ 2))` |
| `play.lasts` | 얼마나 트나 | `'once'` / `'cast'` / `{ ms: 100–60000 }`(정수) | `'cast'` |
| `scale` | 레이어 위치를 기준으로 확대하거나 축소 | 0.5–2 | 1 |
| `play.delayMs` | 이벤트 뒤 몇 ms에 시작하나 | 0–10000 | 0 |
| `play.follow` | `anchor` = 프레임마다 붙는 곳을 따라감, `world` = 시작한 자리에 남음 | | `'world'` |
| `play.behind` | 캐릭터 뒤에 그림 | | `false` |

- 레이어의 `x`, `y`는 M37 그대로 「레이어 위치 · 이 레이어만」입니다. 기준점을 옮겨도 레이어는 움직이지 않습니다. 화면은 두 값을 다른 칸에 둡니다(시안 v2 agy 1).
- 레이어의 `blend`는 M37 칸 그대로이고, 모든 종류(값 레이어 포함)에 씁니다.

### 1-2. 막는 것 (`layeredProblems(doc, { kind: 'effect' })`, E1 `validate.ts`)

| 막는 것 | 글 |
|---|---|
| `anchor`가 없거나 범위 밖 | 「이펙트 기준점이 없습니다」 / 「기준점 x는 −1024–2048이어야 합니다」 |
| `play`가 없는 레이어 | 「게임에서 트는 법이 없는 레이어가 있습니다: <레이어 이름>」 |
| 레이어 id가 `EFFECT_LAYER_ID_PATTERN`에 맞지 않음 | 「레이어 이름표(id)는 영문 소문자로 시작해야 합니다: 1-rune」 |
| `base: true` 레이어 | 「이펙트에는 바탕 레이어가 없습니다」 |
| 뒤(`behind: true`) 레이어 다음에 앞 레이어가 옴 | 「캐릭터 뒤 레이어는 목록에서 캐릭터 줄 아래에 있어야 합니다」 |
| `once` 값 레이어의 `speed ≠ 1`이나 `phaseMs ≠ 0` | 「값 층으로 보내는 레이어는 1배, 시작 어긋남 0으로 틉니다: <레이어 이름>」 |
| `cast`나 `{ms}` 값 레이어의 `colorSource: 'target'` | 「다시 뿜는 값 레이어는 맞은 캐릭터 색을 쓸 수 없습니다: <레이어 이름>」 |
| `play.lasts.ms`, `delayMs` 범위 밖 | 칸 이름과 까닭 |

- 레이어 개수는 1–12입니다(M37과 같음). 0개 문서는 저장할 수 있지만 보낼 수 없습니다(4-4).
- **소품 문서**에 `anchor`나 `play`가 있으면 「소품에는 기준점과 게임 재생 칸이 없습니다」로 막습니다. 소품의 id 규칙과 M37 막는 것은 그대로입니다.
- `once` 값 레이어는 「맞은 캐릭터 색」을 허용합니다. game-workbench가 구울 때 맞은 캐릭터를 알기 때문입니다.
- 값 레이어 안 M33 층의 `follow`, `trigger`, `hidden`은 이펙트에서 읽지 않습니다. 보낼 때 덮거나 뺍니다(4-3). 그래서 막지도 않습니다.

### 1-3. 목록 순서와 캐릭터 줄

- 화면의 레이어 목록은 `layers` 순서(앞부터) 그대로이고, 마지막 앞 레이어와 첫 뒤 레이어 사이에 옮길 수 없는 「캐릭터」 줄을 그립니다.
- 레이어를 끌거나 ↑↓로 캐릭터 줄을 넘기면 그 레이어의 `play.behind`가 바뀝니다. 오른쪽의 [앞]/[뒤]를 누르면 레이어를 캐릭터 줄 바로 위(앞) 또는 바로 아래(뒤)로 옮깁니다. 두 길 모두 편집 하나입니다.
- 그래서 문서는 늘 「앞 레이어들 → 뒤 레이어들」 순서입니다(1-2에서 막음).

### 1-4. 새 레이어와 복제

- 새 레이어 id는 종류 이름에서 만듭니다: `still`, `frames`, `scroll`, `values`. 겹치면 `-2`, `-3`을 붙입니다. 복제는 `<원래 id>-copy`, 겹치면 `-copy-2`입니다. 32자를 넘으면 앞을 잘라 맞춥니다. 모두 `EFFECT_LAYER_ID_PATTERN`을 지킵니다.
- 새 레이어의 `play`는 1-1 표의 기본값입니다. 지금 고른 레이어 바로 위에 넣고, 그 레이어의 `behind`를 따릅니다.
- `play.lasts`를 `'once'`로 바꾸는 편집은 값 레이어의 `speed`를 1, `phaseMs`를 0으로 같이 바꿉니다.

## 2. 수명 식

`한 바퀴 L`은 **바퀴 = 보낸 정수 컷 길이의 합**입니다. game-workbench와 Godot은 시트 층 `sheet.durations`를 더하고, aixel 무대와 보내기 검사의 「실제 시간」도 굽기 전 레이어에서 같은 컷 길이(`bakeCuts`, 컷마다 `max(20, 반올림(ms ÷ speed))`)를 더합니다. `B ÷ speed`를 쓰지 않습니다. 예: 50ms 3컷 1.5배는 33ms × 3 = 99ms라 `{ ms: 100 }`이면 두 바퀴 198ms입니다.

**시작:** 이벤트 시각 + `delayMs`. 이 레이어가 시작한 뒤 흐른 시간을 `u`라 합니다.

**`castLeft`:** 레이어가 시작한 때부터 시전이 끝날 때까지 남은 시간입니다. `castLeft = 시전 길이 − delayMs`이고 음수면 0입니다. 시전이 끝나는 때는 지금 Godot의 `cast.ready`(다시 시전 가능)입니다.

| `lasts` | 수명 `life` | 예 |
|---|---|---|
| `'once'` | `L` | 폭발 6컷 × 70ms → 420ms |
| `'cast'` | `max(1, 올림(castLeft ÷ L)) × L` | 시전 800ms, 한 바퀴 480ms, 지연 0 → 올림(800 ÷ 480) = 2 → **960ms** |
| `{ ms }` | `올림(ms ÷ L) × L` | 3500ms, 한 바퀴 1000ms → **4000ms**. 시전 끝과 상관없음 |
| 없음(옛 층) | 지금 동작 그대로 | |

- 레이어는 `0 ≤ u < life`에서만 그립니다. `u`가 `life` 이상이면 그리지도 반복하지도 않습니다.
- 값이 바퀴 경계에 딱 맞으면 바퀴를 더하지 않습니다. 예: `{ ms: 960 }`, `L = 480` → 960ms. 시전 960ms, `L = 480` → 960ms.
- 시전이 이 레이어보다 먼저 끝나 `castLeft = 0`이면 `cast` 레이어도 한 바퀴는 틉니다.
- **날아감 칸의 몸통**은 `lasts`를 보지 않고 지금처럼 도착(`cast.done`)에 사라집니다. 이 규칙은 Godot과 game-workbench의 몸통 처리 그대로입니다.
- **이펙트 길이** = 레이어마다 `delayMs + life` 중 가장 큰 값. 값 층은 지금 `params.lifeMs`를 씁니다. aixel 무대 길이, 묶음 카드의 「최대 3.36초」, game-workbench 재생 길이가 이 값입니다.

| 쓰는 곳 | 단위 | 할 일 |
|---|---|---|
| aixel 무대 `effectFrameAt(doc, t, castMs, sources)` (`src/shared/layered/sample.ts`) | E1 | 위 식. 무대의 `castMs`는 공격자 동작 한 번, 캐릭터가 없으면 1000ms. 무대 칩은 「전체 1.20초 · 시전 끝난 뒤 0.40초」 꼴 |
| game-workbench `materialLife(body, untilEnd)` (`app/src/shared/playAssets.ts`) | E4 | 층에 `lasts`가 있으면 위 식(`untilEnd`가 `castLeft`). 없으면 지금 그대로. `effectLife`, `playWindows`, `playDraw`, `EffectFields`, `CombatReplay`, `ArenaReplay`가 따라옴 |
| Godot `baked_effects.gd` `step` | E6 | 처음 틀 때 `once`와 `{ms}`의 끝 시각을 `start + life`로 적어 두고 `now >= end`에 지움. `cast`는 지금 동작(시전이 끝나면 돌던 바퀴를 마침)이 이미 이 식과 같음 |

## 3. 요청, 단계, 화면

### 3-1. 요청 (`kind-request.json`)

```jsonc
{
  "schemaVersion": 1,
  "request": "위에서 내려다본 납작한 불의 마법진",
  "settings": { "kind": "effect", "effect": { "frameWidth": 80, "frameHeight": 40, "frameCount": 1, "durationMs": 1000, "loop": true } },
  "layered": { "template": "magic-circle" }        // EffectLayeredRequest. 없으면 지금 이펙트
}
```

- `settings.effect.frameWidth`, `frameHeight`가 캔버스 크기입니다(8–256). 레이어 이펙트에서 `frameCount`, `durationMs`, `loop`는 쓰지 않고 위 값(1, 1000, true)을 적습니다. 화면에서는 숨깁니다.
- `layered.template`: `magic-circle` 마법진, `explosion` 폭발, `empty` 빈 문서(레이어 없음). 타입 `EffectLayeredTemplate`.
- `layered.own`(선택): 내 이펙트 템플릿 `{ id, name, anchor, canvas, layers }`. `layers`는 그림 칸을 비운 것(M37 `emptiedLayers`)이고 `play`가 들어 있습니다. `own`이 있으면 `template`은 `empty`입니다.
- **종류가 맞아야 합니다:** 소품 요청에 `EFFECT_LAYERED_TEMPLATES`의 템플릿(또는 그 반대)이 오면 `layeredRequest`(`src/core/stages/kinds.ts`)가 「이 템플릿은 소품용입니다」/「이펙트용입니다」로 거절합니다. `empty`는 양쪽에 있으므로 `settings.kind`로 가립니다.
- 타입: E2가 `KindRequestFile.layered`와 `KindAssetRequest.layered`를 `LayeredRequest | EffectLayeredRequest`로 넓힙니다.
- **캔버스를 템플릿 기본값과 다르게 고르면:** 기준점은 새 캔버스의 가운데 `(floor(w ÷ 2), floor(h ÷ 2))`로 갑니다(시안 v2 「캔버스 크기를 바꾸면 기준점은 가운데로」). 레이어는 기준점과의 거리를 지키도록 `(새 기준점 − 템플릿 기준점)`만큼 같이 옮깁니다. `own` 템플릿도 같습니다.
- 내 이펙트 템플릿 목록은 라이브러리 `effect-templates/`에 둡니다: `order.json`, `<id>.json`, `names.json`. 꼴은 `prop-templates/`와 같고, `<id>.json`에 `anchor`, `canvas`가 더 있습니다. 소품 템플릿과 섞지 않습니다.

### 3-2. 단계

| 단계 | id | runner | inputs | editable | kindPanel | 보냄 |
|---|---|---|---|---|---|---|
| 레이어 편집 | `04-layers` | `human` | 없음 | 예 | `layers` | 예 |

- `KIND_STAGES.effect.graph`(`src/core/kinds/registry.ts`)는 `request.layered`가 있으면 이 한 단계만, `exportStage`도 `04-layers`입니다. `layered`가 없는 이펙트의 그래프와 내보내기는 지금과 한 글자도 다르지 않습니다.
- **처음 작업본:** `createKindAsset`(`src/core/stages/kinds.ts`)이 에셋을 만들 때 씁니다. 칸은 캔버스 크기의 투명 칸, 팔레트는 고른 팔레트, `layered`는 3-1의 템플릿 문서(값 레이어 색은 `snapLayeredColors`로 팔레트에 맞춤)입니다. 픽셀 문서 칸은 그리지도 보내지도 않습니다.
- **확정을 막는 것:** 1-2의 막는 것. 비어 있는 레이어와 숨긴 레이어는 막지 않습니다. 화면의 [게임에 보내기]는 저장하고 판을 확정한 뒤 보내기 창을 엽니다.

### 3-3. 화면 자리 (`EffectLayeredStageView`)

```ts
interface EffectLayeredStageView {
  kind: 'effect'
  doc: LayeredDoc                 // anchor, play 있음
  images: Record<string, string>  // blob 해시 → data: URL
  palette: string[]
  versions: { version: number; doc: LayeredDoc; images: Record<string, string> }[]   // 판 비교, 최신부터
}
type LayeredStageView = PropLayeredStageView | EffectLayeredStageView
```

- E0에서 M37의 `LayeredStageView`를 `PropLayeredStageView`(`kind: 'prop'`)로 이름을 바꿨습니다. `KindPanelView.layered`는 아직 `PropLayeredStageView`이고, E2가 `LayeredStageView`로 넓히면서 `kind`로 화면을 가릅니다.
- 이펙트 화면의 가운데는 `EffectStageHost`입니다. 공격자, 동작, 대상, 붙는 곳, 바닥, 방 어둡게는 무대가 `preview.json`과 `scene` IPC로 읽습니다. 캐릭터 투명도도 `preview.json`에 불투명도 `characterOpacity`(0–1)로 저장합니다. 옛 보기 설정은 1로 읽습니다.
- 레이어 문서는 `StageEffect`의 `kind: 'draw'`로 넘깁니다: `anchor` = 문서 `anchor`, `durationMs` = 이펙트 길이(2절), `draw(ctx, t, pass)`는 `pass === 'behind'`면 `play.behind` 레이어만, 아니면 나머지만 그립니다. 더하기 레이어는 `'lighter'`로 그립니다.
- 고치기는 M37 그대로 `setLayered(target, seenHash, next, reason)` 하나입니다. 기준점 옮기기도 편집 하나이고 [되돌리기]로 돌아옵니다.

## 4. 굽기 (aixel, E3 `layeredBake.ts`)

### 4-1. 레이어마다 보내는 꼴

| 레이어 | `lasts` | 보내는 꼴 | 컷 |
|---|---|---|---|
| 정지 | 아무거나 | 시트 층 | 1컷, `[1000]` |
| 프레임 | `once` | 시트 층, `loop: false` | 그린 컷 차례 그대로(시작 어긋남 무시), 컷 시간 = `round(durationMs ÷ speed)`, 20 미만이면 20 |
| 프레임 | `cast`, `{ms}` | 시트 층, `loop: true` | M37 2-3 그대로(시작 어긋남 반영) |
| 흐르는 그림 | 아무거나 | 시트 층 | M37 2-3 그대로. `once`면 `loop: false` |
| 값 | `once` | **값 층**(M33 그대로), aixel이 굽지 않음 | — |
| 값 | `cast`, `{ms}` | 시트 층(aixel이 구움) | M37 2-3 그대로 |

- **비어 있는 레이어**(그림 없는 정지·프레임·흐르는 그림, 그린 칸이 하나도 없는 다시 뿜는 값 레이어)는 시트도 층도 만들지 않습니다. 보내기 창에 「그림 없음 · 보내지 않음」으로 알립니다. 숨긴 레이어는 보냅니다(M37과 같음).

### 4-2. 시트 층

- **배치:** 칸을 **가로 한 줄**로 놓습니다(`width = frameWidth × frameCount`, `height = frameHeight`). game-workbench `SheetSpec`에 열 수 칸이 없기 때문입니다.
- **칸 크기:** 레이어 상자 크기 그대로입니다(값 레이어는 M37처럼 그린 칸이 드는 사각형). 기준점까지 넓히지 않습니다.
- 그림 레이어는 `scale`에 배율을 기록하고 시트에는 원본 픽셀을 담습니다. 배율이 1이면 `sheet.anchor = 문서 anchor − 칸 왼쪽 위`, `offsetX = offsetY = 0`입니다. 배율이 1 이외의 값이면 `sheet.anchor = 레이어 위치 − 칸 왼쪽 위`, `offsetX/Y = 레이어 위치 − 문서 anchor`입니다. 모든 좌표는 캔버스 기준입니다.
- 반복하는 값 레이어는 배율을 시트 픽셀에 적용합니다. `scale`은 1이고 시트 기준점은 문서 기준점입니다. `sheet.anchor`는 칸 밖 좌표(−1024–2048)도 허용합니다.
- 공통 칸은 `id`(레이어 id), `file`(`layers/<id>.png`), `loop`(4-1 표), `trigger: 'inherit'`, `delayMs`(`play.delayMs`), `follow`(`play.follow`), `lasts`(`play.lasts`), `blend`(더하기는 `'add'`, 보통은 생략), `order`(4-4)입니다.
- **크기 한도**는 원본 한 줄 16384px, 원본 칸 한 변 1024px, 컷 수 1–64입니다. Workbench는 배율을 적용한 칸 너비와 높이를 반올림하고 시트를 4096×4096px 안에 굽습니다. Aixel은 원본 칸과 배율을 적용한 칸 모두 `floor(4096 ÷ 칸 너비)`열로 배치했을 때 `ceil(컷 수 ÷ 열 수) × 칸 높이`가 4096px 이하인지 확인합니다.

### 4-3. 값 층 (`once` 값 레이어)

`hidden: true`인 안 층은 빼고, 나머지 안 층마다 바꿔서 보냅니다.

| 칸 | 값 |
|---|---|
| `id` | `<레이어 id>-<안 층 id>`를 다듬은 것: `[a-z0-9-]` 밖 글자는 `-`로, 32자를 넘으면 잘라 끝에 `-2`, `-3`을 붙여 겹치지 않게. 레이어 id가 영문 소문자로 시작하므로 다듬은 id도 그렇습니다 |
| `offsetX`, `offsetY` | 안 층 오프셋 × 레이어 배율 + `(레이어 x − anchor.x)`, `(레이어 y − anchor.y)` |
| `scale` | 안 층 배율 × 레이어 배율 |
| `delayMs` | 안 층 값 + `play.delayMs` |
| `follow` | `play.follow`로 덮음 |
| `trigger` | `'inherit'`로 덮음 |
| `order` | 4-4 |
| `blend` | 레이어가 더하기면 `'add'`, 아니면 칸 없음 |
| `hidden` | 쓰지 않음 |
| 나머지 | 안 층 그대로(`params`, `curves`, `colorRamp`) |

### 4-4. 앞뒤 순서와 검사

- **`order`:** 목록 순서를 지킵니다. 뒤 레이어는 목록 맨 아래부터 −n … −1, 앞 레이어는 캐릭터 줄 바로 위부터 1 … m입니다. 0은 쓰지 않습니다(공격자와 같은 z). 값 레이어가 안 층 여러 개로 나뉘면 같은 레이어의 안 층은 안 층 순서대로 이어지는 번호를 받고, 다음 레이어 번호가 그만큼 밀립니다.
- **보내기 전 검사(`inspectLayeredEffect`, E3 `sendEffects.ts`):** 다 만든 `effect.json`을 game-workbench와 같은 규칙으로 한 번 더 봅니다. 층 id 규칙, 겹치는 id, 시트 크기, 크기 한도입니다. 층 id 하나만 틀려도 game-workbench가 이펙트 전체를 거절하기 때문입니다.
- **보낼 수 없는 문서:** 보낼 층이 하나도 없으면(레이어 0개 또는 모두 비어 있음) 「보낼 레이어가 없습니다」로 막습니다.
- **값 층만 남으면:** 시트 층이 0개인 레이어 이펙트는 값 이펙트로 보냅니다(5-1 갈래 `values`).

### 4-5. 색과 팔레트

- 굽기와 색 검사는 **보낼 게임의 팔레트**로 합니다. `kindExporter`(`src/core/kinds/export.ts`)가 `exportGameId`를 레이어 이펙트에도 넘깁니다(M37 소품과 같은 길).
- 색 규칙은 M37 약속 6절 그대로입니다. 사람과 Codex가 그린 칸의 팔레트 밖 색은 막고, 다시 뿜는 값 레이어를 굽다가 생긴 섞인 색은 가장 가까운 팔레트 색으로 바꿉니다(보내기 창에 칸 수와 [바뀐 칸 보기]). 값 층으로 보내는 레이어는 입력 색만 검사합니다(`inspectEffectValues`).

## 5. 묶음 (aixel → game-workbench)

### 5-1. 파일

```
export.json          kind: "effect", bundleVersion 2 그대로, files에 layers/*.png 포함
asset.json           { "version": 1, "kind": "effect", "palette": { "file": null, "colors": [...] } }   레이어 이펙트는 팔레트 필수
effect.json          5-2
layers/<id>.png      시트 층마다 하나
```

- `sheet.png`는 넣지 않습니다. 레이어 이펙트에는 `sheet.png` 시트 층이 없습니다.
- **갈래:** game-workbench는 `effect.json`에 `sheet.file`이 `layers/`로 시작하는 시트 층이 하나라도 있으면 갈래 `layers`로 읽습니다. 시트 층이 없으면 지금처럼 `values`입니다. 한 이펙트에 `sheet.png` 층과 `layers/` 층이 섞이면 거절합니다.
- `export.json.files`에는 `asset.json`, `effect.json`, 모든 `layers/*.png`의 SHA-256을 적습니다. 묶음에 있는 파일과 목록이 정확히 같아야 합니다(game-workbench `kindHashes`).
- 보낼 때 aixel은 파일마다 `mkdir(dirname(대상 경로), { recursive: true })`를 먼저 부릅니다(`publishEffect`, `sendEffects.ts`). 지금은 대상 폴더만 만들어 `layers/`에서 `ENOENT`가 납니다.

### 5-2. `effect.json` (`LayeredEffectJson`)

예: 폭발 템플릿(캔버스 64×64, 기준점 (32, 40)). 폭발 프레임 레이어 상자가 (8, 8)에 48×48이면 `sheet.anchor`는 (24, 32)입니다.

```json
{
  "version": 2, "id": "effect-<assetId>", "name": "폭발", "description": "",
  "layers": [
    { "style": "lines", "id": "lines-burst", "params": { "...": "M33 그대로" },
      "trigger": "inherit", "delayMs": 0, "follow": "world", "order": 3,
      "offsetX": 0, "offsetY": 0, "scale": 1, "blend": "add" },
    { "style": "sparks", "id": "sparks-burst", "params": { "...": "M33 그대로" },
      "trigger": "inherit", "delayMs": 0, "follow": "world", "order": 2,
      "offsetX": 0, "offsetY": -4, "scale": 1, "blend": "add" },
    { "style": "sheet", "id": "blast",
      "sheet": { "file": "layers/blast.png", "frameWidth": 48, "frameHeight": 48, "frameCount": 6,
                 "durations": [70, 70, 70, 70, 70, 70], "loop": false, "anchor": { "x": 24, "y": 32 } },
      "trigger": "inherit", "delayMs": 0, "follow": "world", "order": 1,
      "offsetX": 0, "offsetY": 0, "scale": 1, "lasts": "once" },
    { "style": "dust", "id": "smoke-puff", "params": { "...": "M33 그대로" },
      "trigger": "inherit", "delayMs": 120, "follow": "world", "order": -1,
      "offsetX": 0, "offsetY": 0, "scale": 1 }
  ]
}
```

예: 마법진의 원 문양(캔버스 80×40, 기준점 (40, 20), 상자 (0, 0) 80×40, 4컷 × 120ms, 뒤, 3초):

```json
{ "style": "sheet", "id": "rune",
  "sheet": { "file": "layers/rune.png", "frameWidth": 80, "frameHeight": 40, "frameCount": 4,
             "durations": [120, 120, 120, 120], "loop": true, "anchor": { "x": 40, "y": 20 } },
  "trigger": "inherit", "delayMs": 0, "follow": "world", "order": -1,
  "offsetX": 0, "offsetY": 0, "scale": 1, "lasts": { "ms": 3000 } }
```

| 칸 | 규칙 | 지금과 다른 점 |
|---|---|---|
| 층 `id` | 시트 층은 레이어 id(`^[a-z][a-z0-9-]{0,31}$`), 값 층은 4-3의 다듬은 id. game-workbench `idPattern`(`^[a-z][a-z0-9-]{0,47}$`) 안 | 없음 |
| `sheet.file` | `'layers/<층 id>.png'`. 층 id와 파일 이름이 같아야 함 | `layers/…` 허용 |
| 시트 PNG | 가로 한 줄, `frameWidth × frameCount` × `frameHeight`. 칸 한 변 1024 이하, 컷 1–64 | 없음 |
| `sheet.anchor` | 컷의 왼쪽 위에서 레이어 부착점까지의 좌표. `layers/` 시트는 −1024–2048까지 허용 | 칸 밖 허용 |
| `sheet.loop` | `lasts`가 `'once'`면 false, 아니면 true | 없음. 옛 애드온은 이 값만 봄 |
| `lasts` | `'once'` / `'cast'` / `{ "ms": 100–60000 }`. **시트 층에만.** aixel은 레이어 이펙트의 모든 시트 층에 적음. 값 층에 있으면 거절 | 새 칸, 선택 |
| `blend` | `'add'`만. 없으면 보통. **시트 층과 값 층 모두** | 새 칸, 선택 |
| `order` | 0 미만은 공격자 뒤, 0 이상은 앞. 픽셀 방식은 0을 쓰지 않고, 손질한 값 층은 원래 순서를 유지 | 없음 |
| `offsetX`, `offsetY`, `scale` | 픽셀 방식의 시트 층은 4-2, 값 층은 4-3 참조. 손질한 값 층은 원래 오프셋을 기록하고 배율을 시트 픽셀에 굽기 때문에 `scale`은 1 | 게임이 오프셋에 방향을 적용 |

- 픽셀 방식의 레이어 이펙트는 `effect.json`에 대표 재료 칸(최상위 `style` 등)과 `seed`를 적지 않습니다. 값 층의 시드는 안 층 `params` 그대로입니다.
- 손질한 값 층을 시트로 구울 때 `orb`는 `lifeMs`와 `pulseMs` 중 짧은 시간, `streak`는 `lifeMs`가 한 바퀴입니다. 두 층은 `sheet.loop: true`와 `lasts: 'cast'`를 씁니다. 투사체 몸통에 붙은 층은 비행이 끝날 때까지 반복합니다.
- Workbench는 구운 시트를 4096px 너비에 맞춰 여러 행으로 배치합니다. 손질한 값 시트는 `frameHeight × ceil(frameCount ÷ floor(4096 ÷ frameWidth))`가 4096px를 넘으면 Aixel의 보내기에서 막힙니다.
- **옛 이펙트가 그대로인 까닭:** 새 칸은 모두 선택이고, `sheet.png` 하나뿐인 이펙트의 읽기, 굽기 해시, 구운 칸 경계, 그림 키는 바꾸지 않습니다.

### 5-3. 스킬 그림 묶음

- `effect-set` 묶음의 `effects/<UUID>/`에 레이어 이펙트의 5-1 묶음을 그대로 넣습니다. 바깥 `export.json.files`에 안쪽 `layers/*.png`까지 적습니다.
- aixel 묶음 화면: `effectMethodOf`(`src/core/effectAssets.ts`)가 갈래 `layers`를 돌려줍니다(`pixel` 방식 + `layered`). 칸 미리 보기 자료 `SetEffectData`에 `{ kind: 'layers'; doc; images; anchor }`를 더합니다. 시전 칸의 `cast` 레이어는 공격자 동작 한 번을 시전 길이로, 날아감 칸은 몸통이 도착하면 사라집니다(2절).
- 레이어 이펙트의 색 변형은 이번 판에서 열지 않습니다(버튼 끔, 「레이어 이펙트는 색 변형을 아직 쓸 수 없습니다」).
- game-workbench에서 날아감 칸이 든 묶음은 지금처럼 스킬 공격 방식이 「날려서 맞힘」일 때만 붙습니다. M38에서 바꾸지 않습니다.

## 6. 게임 쪽

### 6-1. 가져오기와 등록 (E4)

- **읽기:** `readSheet`(`app/src/shared/playAssets.ts`)가 `sheet.file`로 `'sheet.png'`와 `'layers/<층 id>.png'`를 받습니다. `layers/` 시트의 기준점은 −1024–2048입니다. `readEffectLayer`가 `lasts`(시트 층만)와 `blend`(모든 층)를 읽고, 타입 `EffectLayer`(`app/src/shared/play/types.ts`)에 `lasts?: 'once' | 'cast' | { ms: number }`, `blend?: 'add'`를 더합니다.
- **묶음:** `readKindBundle`(`aixelKindBundle.ts`)은 5-1 규칙으로 갈래 `layers`를 정하고, 시트 파일마다 PNG 크기를 봅니다. 레이어 파일을 `inputs`에 넣어 `export.json.files`와 맞춥니다. 갈래 `layers`는 팔레트가 없으면 거절합니다.
- **설치 길:** `aixelImport.ts`는 `mode === 'layers'`도 `values`처럼 `buildValueEffectPlan` / `persistValueEffect`로 보냅니다. 빠뜨리면 「sheet.png 없음」으로 실패합니다. 묶음 속 이펙트(`aixelEffectSetImport.ts`)도 같습니다.
- **고를 것:** 게임에서 `effect.json`을 고쳤으면 지금 값 이펙트처럼 `file`(`file:effect.json`) 하나를 냅니다. 답은 `effect.json`과 `layers/*.png` **한 묶음**에 걸립니다. `keep-game`(기본값)은 설치한 판을 통째로 두고, `take-bundle`은 둘 다 새 판으로 바꿉니다. 섞인 상태(새 `effect.json` + 옛 레이어 그림)는 만들지 않습니다. 바꿀 때 게임이 고친 `effect.json`은 등록 트랜잭션의 원본 보관 자리에 남깁니다.
- **등록 기록:** 갈래 `layers` 설치는 `effect.json`과 모든 `layers/*.png`의 해시를 `record.files`에 적습니다(값 이펙트는 지금처럼 비움). 그래야 등록 일지 검사(`registrationTransaction.ts`)가 이 쓰기를 받고, 다음 판에서 무엇을 지울지 압니다.
- **지우기:** 지난 등록 `record.files`에 있고 새 판에 없는 `layers/*.png`는 `aixelDeletedFiles`에 넣어 지웁니다. 새 판이 `values` 갈래여도 같습니다(그래서 `layers` → `values` 판에서는 레이어 파일이 모두 지워짐). `aixelRemovedSheet`는 `kind === 'effect'`의 `layers/<id>.png`도 허용합니다(M37e 소품 `isPropLayerPath`와 같은 꼴). 게임이 `layers/`에 따로 넣은 파일(기록에 없는 것)은 지우지 않습니다.
- **게임 폴더:**

```
assets/effects/aixel-<ID>/
  effect.json
  layers/<id>.png                         aixel 관리 파일
  baked/<해시>/<층 id>.png, .tres, manifest.json
  baked/latest.json
```

### 6-2. 굽기 (E4 `effectBake.ts`)

- 원본 시트를 파일별 `Map<file, PNG>`로 읽고, `rasterLayer`가 자기 층의 파일을 받습니다.
- **해시 재료:** 지금 `sheet`(시트 한 장의 해시)를 `sheets: { [file]: sha256 }`로 넓힙니다. `sheet.png` 하나뿐인 이펙트는 지금 꼴을 그대로 써서 해시가 바뀌지 않습니다.
- **구운 칸 경계:** `layers/` 시트는 `smooth` 시트처럼 실제 시트 사각형만 경계로 잡습니다(원점 (0, 0)을 넣지 않음). `sheet.png` 시트는 지금 그대로입니다.
- **`baked/latest.json`:** 갈래 `layers`면 `layerFileHashes: { "layers/rune.png": "<sha256>", ... }`와 `nativeValues: true`(식 없이 고정)를 적습니다. `nativeValues`가 없으면 Godot이 날아감 칸에서 옛 프레임 그림 길로 틀어 `delayMs`, `attach`, `trigger`, `lasts`를 무시합니다.
- **굽기 맞음:** `hasCurrentEffectBake`는 `layerFileHashes`도 확인합니다. 레이어 그림만 바뀐 판도 다시 굽습니다.
- 구운 층 정보에 `lasts`에 맞춘 `loop`(`once`면 false)와 `blend`를 실습니다(시트 층, 값 층 모두).

### 6-3. 미리 보기 (E5)

- `EffectEntry`(`app/src/shared/contracts/assets.ts`)에 `layerImages: Record<file, dataUrl>`를 더합니다.
- 그림 키: `e:<이펙트 id>:<시트 파일>`. `sheet.png` 이펙트는 지금 키(`e:<이펙트 id>`) 그대로입니다.
- `playDraw`는 끝을 2절 `materialLife` 하나로 정하고, `blend: 'add'` 층만 `'lighter'`로 그립니다(시트 층, 값 층 모두).
- 재생 길이(`EffectFields`, `CombatReplay`)는 `effectLife`까지 늘려 `{ms}` 층이 끝까지 보이게 합니다. 캔버스 크기에 `sheet.anchor`를 넣어 칸 밖 기준점 레이어가 잘리지 않게 합니다.
- 층 목록 글: 「뒤 · 3초 · 더하기」 꼴(`order < 0`이면 뒤, `lasts`, `blend`). `bakeRevision`에 레이어 파일 해시를 넣습니다. 「시트 없음」은 그 층의 `layers/` 그림이 없을 때만 씁니다.

### 6-4. Godot (E6 `baked_effects.gd`)

- **`_read_bake`:** `layerFileHashes`가 있으면 파일마다 확인합니다. 키는 `^layers/[a-z][a-z0-9-]{0,31}\.png$`만 받고, 다른 경로가 있으면 굽기 전 상태로 봅니다. 파일이 있으면 해시를 비교하고, 없으면 `ResourceLoader.exists(path, "Texture2D")`로 봅니다(내보낸 게임 `.pck`에는 원본 PNG가 없음).
- **끝내는 때:** 층의 `lasts`가 `"once"`면 반복하지 않고, `{ms}`면 처음 틀 때 `entry.end = entry.start + life`(2절)를 적어 `now >= entry.end`에 지웁니다. 없거나 `"cast"`면 지금 그대로입니다. 몸통(`entry.body`)은 늘 지금 그대로입니다.
- **더하기:** `blend == "add"`인 층의 스프라이트에 `CanvasItemMaterial`(`BLEND_MODE_ADD` + `LIGHT_MODE_UNSHADED`)를 붙입니다. 어두운 방(`CanvasModulate`)에서도 밝게 보입니다. 재질은 하나를 만들어 같이 씁니다.
- **판 상수:** `workbench_play.gd`에 `EFFECT_LAYER_API := 1`. `playAddon.ts`가 설치된 `workbench_play.gd`도 읽어 `PlayAddonState.effectLayers: boolean`을 정하고, `PlayAddonUpdate.tsx` 안내 목록에 `effectLayers: { subject: '레이어 이펙트' }`를 더합니다. 안내 글: 「갱신 전에 게임을 Godot에서 실행하면 더하기는 보통 섞기로, 정한 시간은 시전 동안으로 보입니다」.

### 6-5. 옛 판

| 조합 | 결과 |
|---|---|
| 옛 game-workbench + 레이어 이펙트 묶음 | 가져오기 거절(`sheet.file` 검사). 「game-workbench를 갱신해 주세요」 |
| 새 game-workbench + 옛 애드온 | 레이어가 모두 틀어짐. 더하기는 보통, `{ms}`는 시전 동안으로 보임. 레이어 파일 해시는 확인하지 않음. 날아감 칸은 `nativeValues: true`라 층별로 틂 |
| 새 game-workbench + 새 애드온 | 전부 |

## 7. 템플릿 (E1 `templates.ts`)

| 템플릿 | 캔버스, 기준점 | 레이어(앞부터) |
|---|---|---|
| 마법진 `magic-circle` | 80×40, (40, 20) | `rise` 떠오르는 빛: 값(반짝임, 위로), `everyMs 300`, 더하기, 앞, `{ms: 3000}` · `band` 빛 띠: 흐르는 그림(오른쪽, 무늬 16×8, 고리 모양 마스크), 더하기, 뒤, `{ms: 3000}` · `rune` 원 문양: 프레임 4컷 × 120ms, 보통, 뒤, `{ms: 3000}` |
| 폭발 `explosion` | 64×64, (32, 40) | `lines` 충격선: 값(`lines`), 더하기, 앞, `once` · `sparks` 불똥: 값(`sparks`), 더하기, 앞, `once` · `blast` 폭발: 프레임 6컷 × 70ms, 보통, 앞, `once` · `smoke` 연기: 값(`dust`), 지연 120ms, 뒤, `once` |
| 빈 문서 `empty` | 고른 캔버스, 가운데 | 없음 |

- 모든 레이어의 `follow`는 `'world'`, `delayMs`는 표에 없으면 0입니다.
- 정지·프레임·흐르는 그림 레이어는 비어 있고 `prompt`에 요청 글이 있습니다(「위에서 내려다본 납작한 원 문양, 바깥 고리에 룬 8개, 4컷 동안 조금씩 돈다」). 컷 수는 요청 글과 그림 요청이 씁니다.
- 값 레이어 색은 고른 팔레트의 가장 가까운 색으로 맞춰 시작합니다(`snapLayeredColors`).
- 새 이펙트 화면의 요청 글: 사람이 고치지 않은 「기본 요청」이면 템플릿을 바꿀 때 새 템플릿의 기본 요청으로 바뀌고, 고쳤으면 그대로 둡니다. 화면 상태라 문서에는 저장하지 않습니다.

## 8. 단위가 맡는 파일

| 단위 | 파일 |
|---|---|
| E1 | `src/shared/layered/validate.ts`, `templates.ts`, `sample.ts` |
| E2 | `src/core/kinds/registry.ts`, `src/core/stages/kinds.ts`, `src/core/kinds/layeredStages.ts`, `src/core/propTemplates.ts`, `src/shared/kinds.ts`(`layered` 타입 넓히기), 새 에셋 화면, `src/renderer/stage/LayersStage.tsx`, `src/renderer/layers/*` |
| E3 | `src/core/layeredBake.ts`, `src/core/kinds/export.ts`, `src/core/sendEffects.ts`, `src/core/effectAssets.ts`, `src/shared/effectSets.ts`, 묶음 화면과 보내기 창 |
| E4 | game-workbench `app/src/shared/playAssets.ts`, `app/src/shared/play/types.ts`, `app/src/main/assets/{playAssets,effectBake,aixelImport,aixelKindBundle,aixelValueImport,aixelEffectSetImport,registrationState,registrationTransaction}.ts`, `app/src/shared/contracts/assets.ts` |
| E5 | game-workbench `app/src/renderer/gym/playDraw.ts`, `skills/EffectSheet.tsx`, 그림을 받아 그리는 중간 파일과 부르는 곳(설계 노트 7절 표) |
| E6 | game-workbench `godot/addons/workbench_play/baked_effects.gd`, `workbench_play.gd`, `app/src/main/gym/playAddon.ts`, `app/src/shared/gymPlayConnection.ts`, `app/src/renderer/gym/PlayAddonUpdate.tsx`, 안내를 띄우는 화면 |
