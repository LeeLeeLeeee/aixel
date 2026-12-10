# M37 약속: 레이어 소품 (레이어 문서, 그림 방식, 단계, 묶음, 굽기 색)

M37의 aixel 단위(A1–A5)와 game-workbench 단위(G1 가져오기, G2 Godot, G3 맵 화면)가 함께 지킬 약속입니다. 단위끼리 꼴이 다르면 이 문서가 기준입니다. 바꿀 일이 생기면 리드에게 먼저 알리고 같이 고칩니다.

- 타입: `src/shared/layered/types.ts` (이 문서의 모든 꼴이 들어 있음)
- 근거: M37 설계 노트(1–10절, 13절)와 화면 시안 v2
- game-workbench 담당은 4절(묶음), 6절(색), 7절(게임 쪽)만 읽어도 됩니다.

단위: 위치와 크기는 모두 **픽셀(px)**, 시간은 모두 **밀리초(ms)**, 위치는 소품 캔버스 왼쪽 위가 (0, 0)이고 오른쪽과 아래로 늘어납니다.

## 0. 정한 것 한눈에

- **레이어 소품은 「한 장 그림」 소품과 같은 픽셀 그림 방식을 씁니다.** `asset.meta.method`는 `'pixel'` 그대로이고, `kind-request.json`에 `layered` 칸이 있으면 레이어 소품입니다(3-1). 설계 노트는 새 방식 이름 `layered`를 적었지만, aixel 코드 35곳이 `method === 'pixel'`로 픽셀 단계를 가르므로 방식 id를 새로 만들지 않습니다. 화면에서는 「레이어로 만들기」로 부릅니다.
- **레이어 문서는 픽셀 문서의 새 칸 `layered`에 둡니다.** `finish`처럼 `['layered']` 값 편집으로만 바뀌므로 확정, 문서 해시, 되돌리기가 칸 편집과 같이 돕니다(1-1).
- **단계:** 01 디자인 → 02 픽셀 → 03 정리 → 04 손질(바탕) → **`04-layers` 레이어 편집(새로)** → `05-prop` 소품 마무리. 보내는 단계는 `05-prop` 그대로입니다(3-2).
- **레이어 네 종류:** 정지(`still`), 프레임(`frames`), 흐르는 그림(`scroll`), 값(`values`). 레이어마다 자기 길이로 끝과 처음이 이어집니다. 전체를 한 길이로 맞추지 않습니다(2절).
- **묶음:** `prop.png`(합친 첫 컷, 캔버스 크기로 자름), `prop.json`(지금 꼴 + `"layers": 1`), `layers/layers.json`, `layers/<id>.png`(레이어별 시트). 묶음 형식 판은 2 그대로입니다(4절).
- **색:** 사람이나 Codex가 그린 칸의 팔레트 밖 색은 막고, 값 레이어와 합친 첫 컷을 굽다가 생긴 섞인 색은 팔레트의 가장 가까운 색으로 바꿉니다(6절).
- **막는 것:** 문틀 소품(`exitFrame`)은 레이어로 만들 수 없습니다. 값 레이어에서 「맞은 캐릭터 색」(`colorSource: 'target'`)과 「붙은 곳 따라가기」(`follow: 'anchor'`)는 쓸 수 없습니다(1-6).

## 1. 레이어 문서

### 1-1. 저장 자리

```ts
interface PixelDocument {
  // ...지금 칸
  /** M37: 04-layers와 05-prop 문서의 레이어 문서. 다른 단계와 한 장 소품에서는 없음. */
  layered?: LayeredDoc | null
}
```

- 값 편집 `['layered']` 하나로 문서 전체를 바꿉니다(`finishEdit`와 같은 꼴). 레이어 편집 화면의 고치기는 모두 「새 `LayeredDoc` 하나로 바꾸기」이고, 편집 이유를 글로 붙입니다(「물보라 속도 1 → 1.5배」).
- 레이어 그림(바탕 말고)은 에셋 blob 저장소의 PNG입니다. 문서에는 `{ hash, ext: 'png' }`만 둡니다. PNG 칸의 색은 문서 `palette` 안 색이고, 진하기는 0 또는 255입니다.
- `parsePixelDocument`가 `layered`를 `parseLayered`(A1 `validate.ts`)로 읽고, 모르는 꼴이면 거절합니다.

```ts
interface LayeredDoc {
  version: 1
  canvas: { width: number; height: number }   // propCanvas(settings)
  layers: LoopLayer[]                          // 앞(위)부터. layers[0]이 맨 위에 그려짐
}
```

### 1-2. 레이어 네 종류

| 종류 `body.kind` | 무엇 | 칸 | 한 바퀴(속도 1배) |
|---|---|---|---|
| `still` 정지 | 그림 한 장 | `image`(없으면 null = 비어 있음), `width`, `height` | 없음 |
| `frames` 프레임 | 컷을 차례로, 마지막 다음은 첫 컷 | `width`, `height`, `cuts: { image, durationMs }[]`(빈 배열 = 비어 있음) | 컷 시간 합 |
| `scroll` 흐르는 그림 | 이음새 없는 무늬 타일을 상자에 깔고 한 방향으로 밀고, 마스크로 자름 | `width`, `height`(상자 = 마스크 크기), `pattern`, `patternWidth`, `patternHeight`, `mask`(null = 상자 전체), `direction` `down`·`up`·`left`·`right`, `pxPerSec` | 위아래로 흐르면 `patternHeight ÷ pxPerSec × 1000`, 좌우면 `patternWidth`로 |
| `values` 값 | M33 값 층 묶음을 `everyMs`마다 다시 뿜음 | `layers: EffectLayer[]`(M33 그대로), `everyMs`, `variants`, `seed` | `everyMs × variants` |

- 정지·프레임·흐르는 그림의 `x`, `y`는 상자 왼쪽 위입니다. 값 레이어의 `x`, `y`는 M33 층이 뿜어지는 점이고, M33 층의 `offsetX`, `offsetY`는 이 점에서 잽니다.
- 마스크는 진하기 255인 칸이 보이는 곳, 0인 칸이 가려지는 곳입니다. 색은 쓰지 않습니다.

### 1-3. 바탕 레이어

- `base: true`인 정지 레이어가 바탕입니다. 문서에 많아야 하나입니다.
- `04-layers`에서 바탕의 `image`는 늘 null이고, 그림은 **그 단계 픽셀 문서의 칸**(04 손질에서 받은 그림)입니다. 바탕 「직접 그리기」는 지금 픽셀 편집기로 칸을 고치는 일입니다. 상자는 캔버스 크기, `x`, `y`는 0입니다.
- `05-prop` 문서를 만들 때 코어가 `04-layers` 칸을 PNG blob으로 넣어 바탕 `image`를 채웁니다(3-4). 그래서 `05-prop`과 보내기는 바탕을 blob으로 읽습니다.

### 1-4. 레이어마다 정하는 것

| 칸 | 뜻 | 범위 | 기본값 |
|---|---|---|---|
| `id` | 문서 안에서 하나. 시트 파일 이름 `layers/<id>.png`에도 씀 | `[a-z0-9-]{1,32}` | 템플릿이 정함 |
| `name` | 보이는 이름 | 1–40자 | 템플릿이 정함 |
| `blend` | 섞는 법 | `normal` 보통 / `add` 더하기 | `normal` |
| `x`, `y` | 1-2 표 | 정수, **음수와 캔버스 밖 허용**, −1024–2048 | 0, 0 |
| `phaseMs` | 0초에 한 바퀴의 몇 ms 지점부터 시작하나(속도 1배 기준) | 0 – 한 바퀴 − 1 | 0 |
| `speed` | 빠르기 | 0.5–2 | 1 |
| `hidden` | 미리 보기에서만 숨김. **굽기와 보내기에는 들어감** | `true` 또는 없음 | 없음 |
| `prompt` | 템플릿이 채운 Codex 요청 글 | 0–2000자 | 템플릿이 정함 |

- 「혼자 보기」는 화면 상태이고 문서에 저장하지 않습니다.
- 정지 레이어는 `phaseMs`, `speed`를 읽지 않습니다(0과 1로 둠).

### 1-5. 값 범위

| 칸 | 범위 |
|---|---|
| `canvas.width`, `canvas.height` | `propCanvas` 값. 1–512 |
| 레이어 수 | 1–12 |
| 정지·프레임·흐르는 그림 상자 `width`, `height` | 1–512 |
| 프레임 `cuts` | 0–64장, 컷마다 `durationMs` 20–60000 |
| 흐르는 그림 `patternWidth`, `patternHeight` | 2–256, `pxPerSec` 1–256 |
| 값 `everyMs` | 20–10000, `variants` 1–16, `seed` 0 – 2³¹−1 정수 |
| 값 `layers` | 1–8개, M33 `validateEffect` 규칙 그대로 |

### 1-6. 막는 것 (`layeredProblems`, A1 `validate.ts`)

| 막는 것 | 글 |
|---|---|
| 문틀 소품을 레이어로 | 「문틀 소품은 레이어로 만들 수 없습니다.」 |
| 값 레이어의 `colorSource: 'target'` | 「소품의 값 레이어는 맞은 캐릭터 색을 쓸 수 없습니다: <레이어 이름>」 |
| 값 레이어의 `follow: 'anchor'` | 「소품의 값 레이어는 붙은 곳 따라가기를 쓸 수 없습니다: <레이어 이름>」 |
| `id`가 겹치거나 꼴이 틀림, 바탕이 둘 이상, 범위 밖 | 칸 이름과 까닭 |

막는 것은 문서를 읽을 때와 값 편집을 받을 때 모두 거절합니다. 비어 있는 레이어는 막지 않고, 보내기 창에서 「비어 있는 레이어 2개는 빼고 보냅니다」로 알립니다(4-1).

## 2. 이어지는 반복

### 2-1. 레이어마다 따로

레이어 하나하나가 자기 길이로 끝과 처음이 이어지면 겹친 모습에도 이음새가 없습니다. 레이어 길이가 400ms와 600ms여도 둘을 1200ms로 맞추지 않습니다.

- 속도 1배 한 바퀴 `B`는 1-2 표대로 계산합니다. 실제 한 바퀴는 `L = B ÷ speed`입니다.
- 시각 `t`(ms, 0 이상)에서 레이어 안의 시각은 `τ = (t × speed + phaseMs) mod B`입니다.

### 2-2. 시각 τ의 그림 (A1 `sample.ts`)

| 종류 | τ의 그림 |
|---|---|
| 정지 | 늘 `image`(바탕은 픽셀 문서 칸) |
| 프레임 | 컷 시간을 누적해 τ가 드는 컷 |
| 흐르는 그림 | 무늬를 상자에 깔고 `floor(τ × pxPerSec ÷ 1000)` px만큼 `direction` 쪽으로 민 그림(무늬 길이로 나머지), 마스크 밖은 투명 |
| 값 | 아래 |

**값 레이어:** k번째 뿜기(k는 정수, 음수 포함)는 `k × everyMs`에 뿜고 시드는 `seed + (k mod variants)`(양수 나머지)입니다. τ에서는 `0 ≤ τ − k × everyMs < 수명`인 뿜기를 모두 M33 `paintEffect`로 그립니다(수명 = M33 `effectLife`). 0초 근처에서는 음수 k(한 바퀴 전에 뿜은 것)까지 그리므로 τ = 0과 τ = B의 그림이 칸 하나까지 같습니다. 같은 칸에 여러 뿜기가 겹치면 뒤에 뿜은 것을 위에 보통으로 섞습니다.

**레이어 겹치기:** 뒤(`layers`의 끝)부터 앞으로 그립니다. 보통은 알파 겹치기(source-over), 더하기는 RGB를 진하기만큼 더하고 255에서 자릅니다.

### 2-3. 굽는 컷 (A5 `layeredBake.ts`)

| 종류 | 컷 수 n과 시간 |
|---|---|
| 정지 | 1컷, `durations: [1000]` |
| 프레임 | 그린 컷 그대로. 컷 시간 = `round(durationMs ÷ speed)`, 20 미만이면 20 |
| 흐르는 그림 | `n = min(무늬 길이, 64, floor(L ÷ 20))`, 1 이상. 컷 i는 τ = `(i × B ÷ n + phaseMs) mod B` |
| 값 | `n = min(64, floor(L ÷ 20))`, 1 이상. 컷 i는 흐르는 그림과 같은 τ |

- 흐르는 그림과 값의 컷 시간은 합이 `round(L)`이 되게 나눕니다: 컷 i = `round((i+1) × L ÷ n) − round(i × L ÷ n)`.
- 프레임의 시작 어긋남은 `phaseMs`가 드는 컷을 첫 컷으로 돌려서 반영합니다(그 컷의 처음으로 맞춤).
- 그래서 게임은 속도와 어긋남을 몰라도 됩니다.

## 3. 그림 방식과 단계

### 3-1. 요청 (`kind-request.json`, 새 에셋)

```jsonc
{
  "schemaVersion": 1,
  "request": "바위 틈에서 떨어지는 작은 폭포",
  "settings": { "kind": "prop", "prop": { "footprint": { "cols": 2, "rows": 3 }, "tileSize": 32, "heightAllowance": 2,
                "shadow": false, "view": "quarter", "light": null, "exitFrame": false } },
  "defaults": { "...": "지금 그대로" },
  "fit": "floor",
  "layered": { "template": "waterfall" }   // 새 칸. 없으면 한 장 소품
}
```

- `layered.template`: `waterfall` 폭포, `torch` 횃불, `campfire` 모닥불, `fountain` 분수, `flag` 깃발, `empty` 빈 레이어 문서(바탕만).
- `layered.own`(선택): 내가 만든 템플릿 `{ id, name, layers: LoopLayer[] }`. `layers`는 그림 칸을 비운 것입니다(정지 `image: null`, 프레임 `cuts: []`, 흐르는 그림 `pattern`, `mask` null, `emptiedLayers`). `own`이 있으면 `template` 대신 `layeredFromOwn(own.layers, canvas, palette)`로 문서를 채웁니다. 바탕이 없으면 맨 뒤에 바탕을 더합니다. 타입은 M37b가 `LayeredRequest`에 `own?`으로 더합니다.
- 내 템플릿 목록은 라이브러리 `prop-templates/`에 둡니다: `order.json`(보이는 순서), `<id>.json`(템플릿 하나), `names.json`(이름). M37b가 정합니다.
- 새 에셋 요청 `KindAssetRequest`에 `layered?: LayeredRequest`를 더합니다. `method`는 보내지 않거나 `'pixel'`입니다.
- 소품 설정(`PropSettings`)은 바뀌지 않습니다. 템플릿을 고르면 화면이 템플릿의 기본 설정(5절)으로 칸을 채우고, 사람이 고칠 수 있습니다.
- `layered`와 `exitFrame: true`가 같이 오면 새 에셋을 거절합니다(1-6 글).

### 3-2. 단계 그래프

| 단계 | id | runner | inputs | editable | kindPanel |
|---|---|---|---|---|---|
| 01 디자인 – 04 손질 | 지금 그대로 | | | | |
| 레이어 편집 | `04-layers` | `human` | `04-touch` | 예 | `layers` (새 값) |
| 소품 마무리 | `05-prop` | `script` | **`04-layers`** | 아니오 | `prop` |

- 단계 이름: `KIND_STAGE_LABELS['04-layers'] = '레이어 편집'`. 화면 글에는 단계 번호를 쓰지 않습니다.
- `KIND_STAGE_IDS`, `KIND_DRAFT_FROM_INPUT`에 `04-layers`를 더합니다. `KIND_JUDGED_STAGES`에는 넣지 않습니다(검사 스크립트 없음).
- `layered`가 없는 소품의 그래프와 내보내기는 지금과 한 글자도 다르지 않습니다.

### 3-3. `04-layers`를 열 때

1. 작업본은 04 손질 확정 판의 사본입니다(`KIND_DRAFT_FROM_INPUT`).
2. 작업본에 `layered`가 없으면 코어가 `layeredFromTemplate(request.layered.template, propCanvas(settings), 문서 palette)`(A1 `templates.ts`)로 채웁니다. 팔레트를 주면 값 레이어 색이 가장 가까운 팔레트 색으로 바뀌어(`snapLayeredColors`) 템플릿이 처음부터 막히지 않습니다. 바탕 레이어 하나와 템플릿 레이어들이 들어가고, 정지·프레임·흐르는 그림은 비어 있습니다.
3. 04 손질이 새 판으로 바뀌어 「새 판에서 다시」를 고르면 칸(바탕)만 새 판으로 바꾸고 `layered`는 그대로 둡니다(`copyInput`).
4. 확정을 막는 것: 1-6의 막는 것. 비어 있는 레이어와 숨긴 레이어는 막지 않습니다.

### 3-4. `05-prop`으로 넘기는 것

`05-prop` 작업본을 만들 때 코어가 아래 둘을 합니다.

- **칸 = 마무리 그림:** 바탕, 다른 정지 레이어, 「보통」으로 섞는 프레임 레이어의 첫 컷만 2-2 규칙으로 겹친 캔버스 크기 그림입니다. 흐르는 그림, 값 레이어, 더하기 레이어는 뺍니다. 마무리 스크립트(`python/kinds.py`)의 바닥 닿음 검사와 충돌 제안(`suggestedCollision`)이 물안개나 불빛을 잡지 않게 하려는 것입니다. 숨긴 레이어도 이 규칙대로 넣거나 뺍니다.
- **`layered` = `04-layers` 문서 그대로,** 바탕 `image`만 `04-layers` 칸의 PNG blob으로 채웁니다.

`05-prop`에서는 레이어를 고치지 않습니다. 기준점, 충돌, 빛 점(`finish`)은 지금처럼 `05-prop`에서 정합니다.
「앞 단계가 바뀜」의 칸 수는 이전과 새 확정 판에서 마무리 그림을 각각 합성해 비교합니다.

### 3-5. 레이어 편집 화면 자리 (A2 ↔ A3)

- `04-layers` 단계 화면은 `KindPanelView.layered: LayeredStageView`를 받습니다(타입 파일). 단계 화면(A2)이 이 값을 만들고, 레이어 편집 컴포넌트(A3, `src/renderer/layers/`)가 받아 그립니다.
- 고치기는 `AixelStagesApi.setLayered(target, seenHash, next: LayeredDoc, reason: string)`(A2) 하나입니다. 코어는 `layeredProblems`로 검사한 뒤 `['layered']` 값 편집으로 저장합니다.
- 레이어 그림 넣기(Codex 후보 고르기, 파일 넣기)는 `AixelStagesApi.putLayerImage(target, seenHash, layerId, png: data URL)`(A4)가 blob에 넣고 `setLayered`와 같은 편집으로 저장합니다.
- 「위치 x/y」와 「맞춰 붙이기」는 레이어의 같은 좌표를 씁니다.
- 「판 크기 바꾸기」는 그림의 왼쪽 위를 기준으로 오른쪽과 아래에 투명 칸을 더하거나 바깥 칸을 자릅니다. 「늘이기·줄이기」는 새 칸마다 가장 가까운 원본 픽셀을 씁니다. 두 작업 모두 프레임의 모든 컷과 흐르는 그림의 마스크에 적용할 수 있고 되돌릴 수 있습니다.

## 4. 묶음 꼴 (aixel → game-workbench)

### 4-1. 파일

레이어 소품 묶음은 한 장 소품 묶음에 파일이 더해진 것입니다. 묶음 형식 판(`export.json` `bundleVersion`)은 2 그대로이고 `kind`는 `prop`입니다.

```
asset.json            지금 그대로 (kind: "prop", palette)
prop.png              합친 첫 컷. 캔버스 크기 그대로 (4-5)
prop.json             지금 칸 + "layers": 1
layers/layers.json    레이어 목록 (4-3)
layers/<id>.png       레이어별 시트 (4-4)
export.json           files에 위 파일 모두와 sha256
```

- 비어 있는 레이어(그림 없는 정지·프레임·흐르는 그림, 그린 칸이 하나도 없는 값 레이어)는 시트도 `layers.json` 항목도 만들지 않습니다.
- 숨긴 레이어는 보냅니다.
- `layers/` 아래에는 `layers.json`과 그 안에 적힌 PNG만 있습니다.

### 4-2. `prop.json`

```json
{
  "footprint": [2, 3],
  "tileSize": 32,
  "anchor": [40, 100],
  "collision": { "x": 8, "y": 84, "width": 64, "height": 18 },
  "layers": 1
}
```

- `layers`는 레이어 꼴 판이고 지금은 늘 `1`입니다. 이 칸이 있으면 `layers/layers.json`이 반드시 있습니다.
- `layers`와 `exitFrame`은 같이 오지 않습니다.
- 나머지 칸과 좌표(`anchor`, `collision`, `light.at`은 캔버스 픽셀 가장자리 좌표)는 지금 그대로입니다. `anchor`, `collision`은 지금처럼 `prop.png` 안에 있어야 합니다.

### 4-3. `layers/layers.json`

```json
{
  "version": 1,
  "canvas": { "width": 80, "height": 104 },
  "layers": [
    { "id": "rock", "name": "바위", "file": "layers/rock.png", "cellWidth": 80, "cellHeight": 104, "columns": 1,
      "frameCount": 1, "durations": [1000], "x": 0, "y": 0, "blend": "normal", "order": 0 },
    { "id": "stream", "name": "물줄기", "file": "layers/stream.png", "cellWidth": 24, "cellHeight": 64, "columns": 6,
      "frameCount": 32, "durations": [42, 41, 42, "... 32개"], "x": 28, "y": 22, "blend": "normal", "order": 1 },
    { "id": "mist", "name": "물안개", "file": "layers/mist.png", "cellWidth": 60, "cellHeight": 40, "columns": 6,
      "frameCount": 32, "durations": [25, 25, "... 32개"], "x": 10, "y": -6, "blend": "add", "order": 4 }
  ]
}
```

| 키 | 뜻 | 검사 |
|---|---|---|
| `version` | 늘 1 | |
| `canvas` | `prop.png` 크기와 같음 | 다르면 거절 |
| `layers` | 1–12개 | |
| `id` | `[a-z0-9-]{1,32}`, 겹치지 않음 | |
| `name` | 1–40자. 보여 주기만 함 | |
| `file` | `layers/<id>.png` 그대로 | 다르면 거절 |
| `cellWidth`, `cellHeight` | 한 칸(px), 1–1024 | |
| `columns` | 한 줄의 칸 수, 1 – `frameCount` | |
| `frameCount` | 1–64 | |
| `durations` | `frameCount`개, 칸마다 20–60000 ms | |
| `x`, `y` | 칸 왼쪽 위가 캔버스의 어디인가. 정수, **음수 허용**, −1024–2048 | |
| `blend` | `normal` / `add` | |
| `order` | 0이 맨 뒤. 0부터 1씩 늘어나고 겹치지 않음. 작은 것부터 그림 | |

- 모든 레이어가 같은 시각 0에서 시작해 자기 `durations`로 끝없이 반복합니다. 레이어끼리 길이를 맞추지 않습니다.
- 속도와 시작 어긋남은 이미 구워져 있습니다(2-3).

### 4-4. 레이어 시트 PNG

- 칸을 왼쪽 위부터 오른쪽으로 `columns`개씩 채우고 다음 줄로 갑니다. 시트 크기는 `cellWidth × columns` by `cellHeight × ceil(frameCount ÷ columns)`이고, 가로세로 모두 1024px 이하입니다. 마지막 줄의 빈 칸은 투명입니다.
- `columns`는 1024px를 넘지 않는 한 `ceil(sqrt(frameCount))`입니다.
- 정지와 프레임은 상자 크기 그대로, 흐르는 그림은 상자(마스크) 크기, 값 레이어는 한 바퀴 동안 칠한 칸을 모두 담는 가장 작은 상자입니다. 그래서 값 레이어는 캔버스 밖까지 나가고 `x`, `y`가 음수일 수 있습니다.
- 칸 색은 `asset.json` 팔레트 안 색이고, 진하기는 0–255입니다(값 레이어는 반투명 칸이 있음).

### 4-5. `prop.png` (합친 첫 컷)

- 모든 레이어(숨긴 것도)의 시각 0 그림을 2-2 규칙(보통, 더하기)으로 겹친 뒤 **캔버스 크기로 자릅니다.** 캔버스 밖으로 나간 부분은 `prop.png`에 없습니다.
- 그래서 `prop.png`는 한 장 소품과 같은 자리, 같은 크기입니다. game-workbench `propFits`, 맵 미리 보기, `tools/map/map.py`, 옛 `map.gd`가 고치지 않고 정지 소품으로 읽습니다.

### 4-6. 게임 폴더에 설치한 이름

| 묶음 | 게임 폴더 `<asset>/` |
|---|---|
| `prop.png` | `<asset>.png` |
| `prop.json` | `prop.json` |
| `layers/layers.json` | `layers/layers.json` |
| `layers/<id>.png` | `layers/<id>.png` |

`layers.json`의 `file`은 묶음과 게임 폴더에서 같은 상대 경로입니다.

## 5. 템플릿 (A1 `templates.ts`)

| 템플릿 | 기본 설정 (`PropSettings`) | 레이어 (앞 → 뒤, `layers` 순서) |
|---|---|---|
| `waterfall` 폭포 | 2×3칸, 위쪽 여유 2, 빛 없음 → 칸 32px 쿼터뷰면 80×104 | 반짝이는 줄(값, 반짝임, 보통) · 물안개(값, 먼지, **더하기**) · 물보라(프레임 6컷) · 아래 거품(프레임 4컷) · 물줄기(흐르는 그림, 아래로) · 바위(정지, 바탕) |
| `torch` 횃불 | 1×1칸, 위쪽 여유 1, **빛 켬**(따뜻한 색, 보통) → 32×48 | 불똥(값, 반짝임, 더하기, 캔버스 위로 나감) · 불빛 번짐(값, 투사체 몸통 `orb` 맥동, 더하기) · 불꽃(프레임 4컷) · 받침(정지, 바탕) |
| `campfire` 모닥불 | 2×2칸, 위쪽 여유 1, 빛 켬(따뜻한 색, 보통) → 64×64 | 불똥(값, 더하기) · 연기(값, 먼지) · 불꽃(프레임 6컷) · 장작(정지, 바탕) |
| `fountain` 분수 | 2×2칸, 위쪽 여유 2, 빛 없음 | 물방울(값) · 물보라(프레임 6컷) · 받침(정지, 바탕) |
| `flag` 깃발 | 1×1칸, 위쪽 여유 2, 빛 없음 | 깃발 펄럭임(프레임 6컷) · 깃대(정지, 바탕) |
| `empty` 빈 문서 | 바꾸지 않음 | 바탕(정지)만 |

- 기본 설정은 `TEMPLATE_PROP_SETTINGS[template]`(`{ cols, rows, heightAllowance, light }`)입니다. 칸 크기와 보기는 프로필 값(없으면 16px 옆모습)을 그대로 씁니다. 템플릿 레이어의 위치와 상자는 캔버스 비율로 놓습니다.
- 정지(바탕 말고)·프레임·흐르는 그림 레이어는 비어 있고, `prompt`에 요청 글이 들어 있습니다. 프레임 레이어의 컷 수는 요청 글과 A4 요청이 씁니다.
- 값 레이어는 숫자가 채워져 있어 템플릿을 고르자마자 미리 보기에서 움직입니다.
- 내 템플릿을 다른 크기의 소품에 쓰면 저장한 바탕의 가로·세로를 기준으로 레이어의 위치와 상자를 각각 맞춥니다. 바탕이 없는 템플릿은 저장 당시의 좌표를 씁니다.

## 6. 굽기 색 규칙

레이어 굽기(`src/core/layeredBake.ts`, A5)의 규칙입니다. M33 한 장 굽기(`effectBakeSheet.ts`)는 바뀌지 않습니다.

| 칸 | 규칙 |
|---|---|
| 정지·프레임·흐르는 그림 레이어 칸(사람이나 Codex가 그린 그림) | 팔레트 밖 색이면 **보내기를 막음**. 「물보라 3번째 컷에 팔레트 밖 색 #aabbcc가 4칸 있습니다」 |
| 값 레이어의 입력 색(층 색, 색 변화 칸) | 팔레트 밖이면 **막음**(M33과 같음) |
| 값 레이어를 구울 때 생긴 섞인 색(반투명 겹침, 색 변화 사이 색) | 칸마다 **팔레트의 가장 가까운 색으로 바꿈**. 진하기는 그대로 |
| 합친 첫 컷(`prop.png`)의 섞인 색 | 위와 같이 바꿈 |
| 시트 가로나 세로가 1024px 넘음 | 막음(레이어마다) |

- 가장 가까운 색은 RGB 거리 제곱이 가장 작은 팔레트 색이고, 같으면 팔레트에서 앞선 색입니다.
- 보내기 창에 「섞인 색 23칸을 팔레트 색으로 바꿈」(바꾼 칸 수, 레이어와 합친 첫 컷 합)을 글자로 보여 줍니다. 막지 않습니다.
- 바꾼 뒤에는 팔레트 안 색만 남으므로 256색 검사는 저절로 통과합니다.

## 7. 게임 쪽 (G1, G2, G3이 읽을 곳)

### 7-1. 가져오기와 등록 (G1)

- `prop.json` 키 화이트리스트에 `layers`를 더합니다. `layers`가 있으면 4-3 표로 `layers/layers.json`을 검사하고, 적힌 PNG가 모두 있고 크기가 4-4 계산과 맞는지 봅니다. 틀리면 묶음을 거절합니다.
- `export.json` `files`에 `layers/layers.json`과 `layers/<id>.png`를 허용합니다(소품만).
- 레이어 소품의 관리 파일: `<asset>.png`, `prop.json`, `layers/layers.json`, `layers/<id>.png`. 한 묶음으로 고르고(`grouped`), 새 판에서 빠진 `layers/<id>.png`는 지웁니다.
- 게임 쪽 `<asset>.png`를 손으로 고친 소품에 새 레이어 판이 오면 기본은 셋을 통째로 옛 판 유지이고, 「게임에서 고친 첫 컷이 있어 새 레이어를 받지 않았습니다」를 보여 줍니다. 「묶음 판으로 바꾸기」는 셋을 통째로 바꾸고 고친 첫 컷을 백업합니다. `<asset>.png`와 `layers/`가 다른 판인 상태는 만들지 않습니다.

### 7-2. Godot 재생 (G2)

- `map.gd`에 `const PROP_LAYER_API := 1`. game-workbench는 레이어 소품을 방에 놓을 때 게임의 `map.gd`가 이보다 옛것이면 「게임 애드온을 갱신하면 움직입니다. 지금은 정지 그림으로 보입니다」를 보여 줍니다.
- 소품 Sprite2D는 지금처럼 `<asset>.png`를 texture로 두고(크기, 경계, 그림자 계산용) `self_modulate.a = 0`으로 그리지 않습니다. 그 아래 `Raise`(Node2D) 밑에 레이어마다 노드를 `order` 순서로 둡니다.
- 레이어 노드 위치는 `sprite.offset + (x, y)`입니다(`offset`이 캔버스 왼쪽 위를 노드 원점에 맞추는 값). 컷은 `layers.json`의 칸 순서와 `durations`로 반복합니다. `frameCount` 1은 정지 그림입니다.
- `blend: "add"`는 `CanvasItemMaterial`의 `blend_mode = BLEND_MODE_ADD`, `light_mode = LIGHT_MODE_UNSHADED`입니다. 「보통」은 지금 소품과 같이 방 밝기를 받습니다.
- 높은 단에서는 `Raise.position.y`를 `offset.y`와 같은 양만큼 옮깁니다. 카메라 경계는 레이어 영역 합(캔버스 밖 포함)을 씁니다.

### 7-3. 맵 화면 (G3)

맵 화면 소품 목록에서 `prop.json`에 `layers`가 있는 소품에 「움직임 있음」을 붙입니다. 맵 미리 보기와 `map.py`는 `<asset>.png`를 그대로 읽습니다.

## 8. 단위가 맡는 파일

A1이 내는 함수(다른 단위가 부름):

| 파일 | 함수 | 하는 일 |
|---|---|---|
| `validate.ts` | `parseLayered(value): LayeredDoc` | 꼴과 범위 검사, 틀리면 throw(까닭 한 줄씩) |
| `validate.ts` | `layeredProblems(doc, { exitFrame? }): string[]` | 1-6 막는 것 |
| `templates.ts` | `layeredFromTemplate(template, canvas, palette?)`, `layeredFromOwn(layers, canvas, palette?)`, `emptiedLayers(layers)`, `TEMPLATE_PROP_SETTINGS`, `TEMPLATE_LABELS` | 5절 |
| `sample.ts` | `loopMs`, `localTime`, `drawLayerAt`, `drawLayerLocal`, `composeAt`, `finishPicture`, `inFinishPicture`, `isEmptyLayer`, `bakeCuts` | 2절, 3-4 |
| `color.ts` | `nearestPaletteColor`, `nearestIndex` | 6절 |


| 단위 | 이 문서의 절 | 파일 |
|---|---|---|
| A1 레이어 틀 | 1, 2-1, 2-2, 5 | `src/shared/layered/types.ts`, `sample.ts`, `validate.ts`, `templates.ts`, `color.ts` |
| A2 단계 (M37b) | 3 | `src/shared/kinds.ts`, `src/core/kinds/registry.ts`, `src/core/stages/kinds.ts`, `src/core/methods/pixel/document.ts`(`layered` 칸), `src/core/kinds/run.ts`, `python/kinds.py`, 새 에셋 화면 |
| A3 레이어 편집 화면 | 3-5 | `src/renderer/layers/`, `EffectStage.tsx`의 바닥 |
| A4 Codex 레이어 요청 | 3-5 | `src/core/ai/`, `resources/stages/gen.sh`, `PictureFit`의 `canvas` |
| A5 굽기와 보내기 | 2-3, 4, 6 | `src/core/layeredBake.ts`, `src/core/kinds/export.ts` |
| G1, G2, G3 | 4, 6, 7 | game-workbench |
