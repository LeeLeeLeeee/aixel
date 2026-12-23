# M41 약속: 움직이는 타일 (움직임 값, 컷 계산, 묶음, 방 바닥 물결)

M41의 aixel 단위(T1 움직임 계산, T2 단계·화면·보내기)와 game-workbench 단위(G1 받기와 등록, G2a 바닥 굽기, G2b 방 출력과 등록, G3 방 화면, G4 Godot)가 함께 지킬 약속입니다. 단위끼리 꼴이 다르면 이 문서가 기준입니다. 바꿀 일이 생기면 리드에게 먼저 알리고 같이 고칩니다.

- 타입: `src/shared/tileKinds.ts`의 `TileMotion`, `TilesetMotionJson`, `TILE_MOTION_FILES`, `TILE_MOTION_LIMITS`
- 근거: M41 설계 노트(agy 검토 반영판)와 M41 화면 시안 리뷰(agy 11건, Codex 11건) 가운데 데이터 꼴에 닿는 지적
- game-workbench 담당은 2절(컷 계산의 결과만), 5절(묶음)부터 읽어도 됩니다.

단위: 위치와 크기는 모두 **픽셀(px)**, 시간은 모두 **밀리초(ms)**입니다. 그림 좌표는 왼쪽 위가 (0, 0)이고 오른쪽과 아래로 늘어납니다. `w`는 조각 너비(`tileWidth` = `tileSize`), `h`는 조각 높이(`tileHeight`, 옆보기·탑다운은 `w`, 쿼터뷰는 `w / 2`)입니다.

## 0. 정한 것 한눈에

- **타일셋의 한쪽 재질 안쪽만 움직입니다.** 무늬 하나를 칸 격자에 붙여 깔고 한 바퀴에 한 칸만큼 흘립니다. 그래서 조각, 아래 재질, 변형이 모두 같은 컷 수와 같은 컷 시간을 가집니다(2절).
- **단계:** 01 디자인 → 02 픽셀 → 03 정리 → 04 손질 → `05-tileset` 조각 자르기 → **`06-tile-motion` 움직임(새로)**. 움직임을 켠 타일셋에만 붙습니다. 내보내는 단계는 06을 처음 확정할 때까지 05입니다(1-3).
- **시험하는 방향이 곧 보내는 방향입니다.** 미리 보기 전용 방향 값은 두지 않습니다. 꺾인 강 예시도 움직임 단계 안에서 확정 전에 봅니다(1-4).
- **묶음:** 지금 넷(`tiles.png`, `lower.png`, `variants.png`, `tileset.json`)은 첫 컷으로 두고, `motion/tiles.png`, `motion/lower.png`, `motion/variants.png`를 더합니다. 세 파일 모두 컷 k가 위에서 k번째 띠입니다. 묶음 형식 판은 2 그대로입니다(5절).
- **게임은 구운 컷만 씁니다.** 무늬와 마스크는 보내지 않습니다.
- **방 바닥:** game-workbench가 바닥을 컷마다 다시 구워 바뀌는 네모만 `map-ground-motion.png`에 모으고, `map.json` `ground.motion`에 자리를 적습니다. Godot과 방 화면은 바닥 위에 네모를 시간에 맞춰 얹습니다(7절).
- **멈춘 채로 두는 곳:** 그늘 밑, 높은 단 위, 방 밖 바닥의 물(모두 쿼터뷰에만 있는 것), 반복 재질로 그리는 지형, 손으로 그린 바닥을 쓰는 옆보기 방(7-5).
- **옛 정지 타일셋은 그대로입니다.** 움직임을 켜지 않으면 06 단계, `motion` 칸, `motion/` 파일, `ground.motion`, `map-ground-motion.png`가 하나도 생기지 않고 모든 출력이 바이트까지 전과 같습니다.

## 1. 움직임 값과 단계 (T2)

### 1-1. 켜는 곳

```ts
interface TilesetSettings {
  // ...지금 칸
  /** M41: 'scroll'이면 06-tile-motion이 붙음. 없으면 정지 타일셋. */
  motion?: 'scroll'
}
```

- 새 타일셋 요청과 이미 있는 타일셋의 에셋 설정 두 곳에서 켜고 끕니다. 움직임 단계 화면 안에는 켜고 끄는 단추를 두지 않습니다(시안 리뷰: 단계 안에서 끄면 그 단계가 사라짐).
- 켜면 그래프 끝에 06이 붙고, 01–05와 그 판은 그대로입니다. 끄면 06이 빠집니다. 06의 판은 지우지 않으므로 다시 켜면 돌아옵니다.
- **쿼터뷰는 `tileSize`가 4의 배수일 때만 켤 수 있습니다.** 쿼터뷰 칸 자리는 `(x + y) × tileSize / 4`를 반올림해서, 4로 나눈 나머지가 2인 크기(예: 30)에서는 칸마다 반 픽셀씩 어긋나 무늬 이음새가 1px 틀어집니다. 켜는 곳에 「쿼터뷰는 칸 크기가 4의 배수일 때만 물결을 켤 수 있습니다」를 보여 주고 단추를 끕니다. 옆보기·탑다운은 모든 크기에서 켤 수 있습니다.

### 1-2. 마무리 값 `finish.motion`

```ts
interface TileMotion {
  version: 1
  side: 'upper' | 'lower'
  pattern: TileBlobRef | null
  patternFrom: 'material' | 'codex' | 'drawn'
  material: { assetId: string; version: number } | null
  direction: TileMotionDirection
  cuts: 4 | 8 | 16
  loopMs: number
  mask: TileBlobRef | null
}
// TileKindFinish의 tileset 칸에 motion?: TileMotion | null (05와 정지 타일셋은 없음)
```

| 칸 | 뜻 | 범위 | 기본값 |
|---|---|---|---|
| `side` | 움직이는 쪽 | `upper` / `lower` | `lower` |
| `pattern` | 이음새 없는 무늬. 옆보기·탑다운은 `w × w`, 쿼터뷰는 `S × S`(`S = w / 2`) | 진하기 0 또는 255 | null(무늬 없음) |
| `patternFrom` | 무늬 출처. 화면 글자용 | 셋 중 하나 | 1-5 |
| `material` | 재질에서 가져왔으면 그 에셋과 판 | `patternFrom: 'material'`일 때만 null 아님 | null |
| `direction` | 흐르는 방향 | 옆보기·탑다운: `down` `up` `left` `right`. 쿼터뷰: 그 넷 + `down-right` `down-left` `up-right` `up-left` | 옆보기·탑다운 `down`, 쿼터뷰 `down-right` |
| `cuts` | 한 바퀴 컷 수 | 4, 8, 16 | 8 |
| `loopMs` | 한 바퀴 시간 | 정수, `20 × cuts` 이상 `10000 × cuts` 이하 | 1600 |
| `mask` | 움직이는 픽셀 모양(3절 시트) | 시트 크기 고정 | null이면 06 실행이 처음 모양을 잡아 채움 |

- 값 편집 `['finish', 'motion']` 하나로 칸 전체를 바꿉니다. 편집 이유를 글로 붙입니다(「흐름 방향 아래 → 오른쪽」).
- 확정하려면 `pattern`과 `mask`가 null이 아니고, 1-4의 다시 굽기 키가 맞아야 합니다.

### 1-3. 단계 `06-tile-motion`과 보내는 단계

- 05와 같은 꼴(`runner: 'script'`)이고 입력은 05 확정 판입니다. 06 문서의 칸은 05 조각 컷을 그대로 복사합니다. 06에서 조각 그림은 고치지 않습니다(고칠 것은 04로).
- **보내는 단계:** `motion: 'scroll'`이고 06에 확정 판이 하나라도 있으면 06, 아니면 05입니다(`partRigAdded`와 같은 안전장치). 그래서 이미 확정한 타일셋에 움직임을 켠 직후에도 05 판을 보낼 수 있습니다. 06 화면은 첫 확정 전에 「움직임을 처음 확정할 때까지 게임에는 조각 자르기 판 N을 보냅니다」 한 줄을 보입니다.
- 05를 고치면 지금 있는 「앞이 바뀜」 길이 06을 다시 하라고 알립니다.

### 1-4. 다시 굽기 키와 미리 보기

- 06 실행 결과에는 그 실행이 쓴 값의 키 `motionKey`가 들어갑니다(4-1). 키는 아래 JSON의 sha256 소문자 16진수입니다. 키 순서는 이 순서 그대로, 공백 없이 씁니다.
  `{"side":…,"pattern":<hash 또는 null>,"direction":…,"cuts":…,"loopMs":…,"mask":<hash 또는 null>}`
- 화면은 지금 `finish.motion`으로 만든 키가 마지막 실행 결과의 키와 다르면 「값이 바뀌어 다시 굽는 중」을 보이고, 미리 보기와 검사 결과를 흐리게 두고, 확정을 막습니다. 값을 바꾸면 06 실행을 자동으로 다시 부릅니다. 단, 마스크를 칠하는 동안은 손을 뗀 뒤 한 번만 부릅니다.
- 미리 보기 그림은 06 실행이 굽습니다(4-2). **섬**과 **꺾인 강** 둘이고, 둘 다 지금 `direction`으로 굽습니다. 미리 보기만 다른 방향으로 돌려 보는 값은 두지 않습니다. 꺾인 강에서 다른 방향이 낫다고 보면 `direction`을 바꾸고, 그 값이 다시 구워져 그대로 확정되고 보내집니다.

### 1-5. 무늬 받기

| 출처 | 하는 일 |
|---|---|
| 재질 에셋 (`material`) | 움직이는 쪽이 재질 에셋이면 기본값입니다. 그 재질 확정 판의 첫 칸(크기 `m × m`)을 무늬 크기 `P`로 가까운 픽셀 늘이기·줄이기(`src = floor(dst × m / P)`)해서 **복사해** 넣고 `material`에 판을 적습니다. 재질에 더 새 확정 판이 생기면 「재질 『맑은 물』에 4판이 있습니다 [다시 가져오기]」를 보이되 확정을 막지 않습니다. |
| Codex (`codex`) | 재질 에셋이 아니면 기본값입니다. 「무늬 없음」 → 「Codex에 무늬 요청」 → 「요청 중」 → 후보 → 「이 무늬 쓰기」 순서입니다. 요청과 후보 보관은 M37 흐르는 그림 무늬 요청(`pictureRequests.ts`) 길을 그대로 쓰고, 고른 후보만 `pattern`에 복사합니다. 요청 글에 「네 변이 모두 이어지게」를 더합니다. |
| 직접 그리기 (`drawn`) | M37 「무늬」 칠하기. 크기는 `P × P` 고정입니다. |

- 반투명 무늬 칸은 진하기 128 이상이면 255, 미만이면 0으로 자르고 자른 칸 수를 알립니다.
- 무늬 이음새는 축마다 따로 셉니다(4-1 `patternSeams`). 화면 글자는 「위아래 0 · 좌우 0」입니다.

## 2. 컷 계산 (T1, 결과는 모두가 씀)

### 2-1. 칸 격자에 깔기

조각은 방에서 어디에 놓일지 모릅니다. 그래서 무늬를 **조각 왼쪽 위 기준 조각 안 좌표**로 깔고, 그 무늬가 칸 격자만큼 옮겨도 같은 그림이 되게 합니다. 한 타일셋의 조각은 방에서 늘 같은 격자 위에 놓이므로(16조각의 반 칸 밀린 층도 그 층 안에서는 한 격자), 이웃 조각의 무늬가 이어집니다.

조각 안 픽셀 (x, y)에서 무늬 좌표 (u, v)와 무늬 크기 `P`:

| 보기 | `P` | u | v |
|---|---|---|---|
| 옆보기·탑다운 | `w` | `x` | `y` |
| 쿼터뷰 | `S = w / 2` | `floor((2x + 4y + 3) / 4)` | `floor((4y − 2x + 1) / 4)` |

- 쿼터뷰 식은 픽셀 가운데 (x + 0.5, y + 0.5)를 바닥 평면으로 눕힌 좌표입니다. 칸 격자 한 칸 (`w/2`, `h/2`)을 옮기면 u가 `S`, (`−w/2`, `h/2`)를 옮기면 v가 `S`만큼 늘어 무늬가 같습니다(`tileSize`가 4의 배수일 때, 1-1).
- `floor`는 음수에서도 아래로 내림이고, 나머지 `mod P`는 늘 0 이상입니다.

### 2-2. 컷 k의 무늬

- 컷 k(0부터 `cuts − 1`)에서 미는 거리는 `s = floor(k × P ÷ cuts)`입니다(M37 `scrollShift`와 같은 내림). 나누어떨어지지 않아도 끝과 처음이 이어집니다.
- 방향마다 (du, dv)를 정하고, 무늬 픽셀은 `pattern[(u − s × du) mod P, (v − s × dv) mod P]`입니다(앞이 열, 뒤가 줄).

| 방향 | 옆보기·탑다운 (du, dv) | 쿼터뷰 (du, dv) |
|---|---|---|
| `down` | (0, 1) | (1, 1) |
| `up` | (0, −1) | (−1, −1) |
| `right` | (1, 0) | (1, −1) |
| `left` | (−1, 0) | (−1, 1) |
| `down-right` | – | (1, 0) |
| `down-left` | – | (0, 1) |
| `up-right` | – | (0, −1) |
| `up-left` | – | (−1, 0) |

### 2-3. 얹기

- 마스크가 255인 픽셀: 무늬 픽셀 진하기가 255이면 무늬 색, 0이면 05 조각 색 그대로.
- 마스크가 0인 픽셀: 모든 컷에서 05 조각 색 그대로.
- 그래서 컷 0도 05 조각과 다를 수 있고, 모든 컷의 픽셀은 팔레트 안 색이며 섞인 색이 생기지 않습니다.
- TS `tileMotionCut(tile, mask, motion, k)`(`src/shared/tileMotion.ts`)와 파이썬 `tileset-motion`은 같은 입력에서 바이트까지 같은 컷을 냅니다(T1 쌍둥이 시험).

### 2-4. 컷 시간

- `durations[i] = round((i + 1) × loopMs ÷ cuts) − round(i × loopMs ÷ cuts)`. 합이 `loopMs`입니다(M37 2-3과 같은 나눔). 1600ms, 8컷이면 모두 200입니다.
- 시각 t(ms, 0 이상)의 컷: `τ = t mod sum(durations)`, `durations`를 앞에서부터 누적해 τ가 처음으로 누적값보다 작아지는 i. 방 화면, Godot, M39 레이어 소품 재생이 같은 함수로 고릅니다.

## 3. 마스크 시트 (T1, T2)

- 크기: 너비 `8 × w`, 높이 `(ceil(layout ÷ 8) + ceil(e ÷ 8)) × h`. `e`는 덧붙인 칸 수입니다.
- 앞부분은 `tiles.png`와 같은 자리(조각 i는 열 `i mod 8`, 줄 `floor(i ÷ 8)`)입니다.
- 덧붙인 칸은 그다음 줄부터 왼쪽 위에서 오른쪽으로 이 순서입니다.
  - 47조각: 아래 재질(`finish.lower`) 1칸 → 위 변형(`finish.variants.upper` 순서) → 아래 변형
  - 16조각: 위 변형 → 아래 변형. 아래 재질 칸은 따로 없습니다. 16조각의 아래 재질은 `tiles[0]`이라 칸을 따로 두면 두 마스크가 어긋날 수 있어서입니다.
  - 변형은 쪽마다 5장까지라 `e`는 많으면 11입니다. 남는 칸은 진하기 0입니다.
- 값은 진하기만 봅니다. 255 = 움직임, 0 = 멈춤. 색은 쓰지 않습니다(M37 마스크와 같음). 화면에서는 흰색과 검은색으로 보입니다.
- **처음 모양(06 실행이 `mask: null`일 때 잡음):** 움직이는 쪽 재질 색 묶음에 들고, 다른 쪽 재질 색 묶음에는 들지 않는 불투명 픽셀만 255입니다. 색 묶음은 05의 `material_colours`가 냅니다. 외곽선 색, 섞인 색, 투명 픽셀은 0입니다. 둘레를 깎지 않습니다.
- 사람은 M37 마스크 칠하기(두 색)로 고칩니다. 판 크기 바꾸기와 늘이기는 마스크에 쓰지 않습니다.

## 4. 06 실행 결과와 검사 (T1 → T2)

### 4-1. `tileset-motion` 결과

파이썬 새 방식 `tileset-motion`은 05 `tileset-check`와 같은 꼴(`checks`, `result`)을 내고, `result.motion`에 아래를 담습니다.

```json
{
  "motionKey": "3f2a…",
  "mask": { "hash": "…", "ext": "png" },
  "maskPairs": 312,
  "maskMismatches": [{ "a": 4, "b": 5, "direction": "right", "pixels": 2 }],
  "stillPairs": 263,
  "stillMismatches": [],
  "dropVariants": { "upper": [], "lower": [0, 1, 2, 3] },
  "patternSeams": { "vertical": 0, "horizontal": 0 },
  "clampedAlpha": 0,
  "cuts": [{ "hash": "…", "ext": "png" }],
  "review": { "island": "review/island-frames.png", "river": "review/river-frames.png" }
}
```

| 키 | 뜻 |
|---|---|
| `motionKey` | 1-4 |
| `mask` | 실행이 쓴 마스크. 처음 모양을 잡았으면 새 blob이고, T2가 `finish.motion.mask`에 넣음 |
| `maskPairs`, `maskMismatches` | 마스크 시트에 `check_neighbours`를 돌린 결과. 경계 양쪽이 둘 다 움직이거나 둘 다 멈춰야 함. 꼴은 `tileset.json` `mismatches`와 같고 `a`, `b`는 조각 번호(−1 = 아래 재질) |
| `stillPairs`, `stillMismatches` | 컷 0에서 맞닿는 두 픽셀이 둘 다 마스크 0인 쌍만 색이 같은지 본 결과. 꼴 같음 |
| `dropVariants` | 모든 컷이 그 쪽 순수 조각과 픽셀까지 같아진 변형의 번호(`finish.variants.<쪽>`의 자리) |
| `patternSeams` | 무늬를 위아래로 이었을 때(`vertical`)와 좌우로 이었을 때(`horizontal`) 맞닿는 줄에서 다른 칸 수 |
| `clampedAlpha` | 1-5에서 진하기를 자른 무늬 칸 수 |
| `cuts` | 컷마다 마스크와 같은 꼴의 시트(조각 + 덧붙인 칸)를 구운 blob. 보내기가 이것을 그대로 잘라 씀 |
| `review` | 4-2 |

- 검사 두 가지(`maskMismatches`, `stillMismatches`)는 05처럼 「까닭을 적고 확정」이 됩니다. 화면은 실패 항목을 누르면 미리 보기에서 그 조각과 경계를 보여 줍니다.
- 이어지는 무늬의 경계는 2절 격자 규칙이 보장하므로 따로 검사하지 않고 T1 시험으로 확인합니다.

### 4-2. 검토 그림

- `review/island-frames.png`: 05와 같은 섬(`ISLAND` 줄)을 컷마다 이어 붙여 아래로 쌓은 그림. 컷 k는 위에서 k번째 띠.
- `review/river-frames.png`: 꺾인 강 예시. 칸 지도는 `resources/rules/tilesetRules.json`의 새 칸 `motionRiver`(움직이는 쪽이 ㄴ자로 꺾이는 13 × 9칸, 위·아래 재질 두 값)로 고정하고, 섬과 같은 이어 붙이기(`assemble`)를 씁니다. 쌓는 법은 섬과 같습니다.
- `tileRun.ts`의 `INPUT_PNG`, `OUTPUT_PNG`와 `tileFolder.ts`에 무늬(`motion-pattern.png`), 마스크(`motion-mask.png`), 컷(`motion-cuts.png`), 위 두 검토 그림 이름을 더합니다.

## 5. 묶음 꼴 (aixel → game-workbench)

### 5-1. 파일

```
asset.json           지금 그대로 (kind: "tileset", palette)
tiles.png            첫 컷(컷 0) 조각 시트. 지금과 같은 크기
lower.png            첫 컷 아래 재질. 지금처럼 늘 있음(16조각은 tiles[0]의 첫 컷)
variants.png         첫 컷 변형. 남은 변형이 있을 때만
tileset.json         지금 칸(값은 5-2) + "motion"
motion/tiles.png     컷마다 tiles.png 한 장
motion/lower.png     컷마다 lower.png 한 장
motion/variants.png  컷마다 variants.png 한 장. variants.png가 있을 때만
export.json          files에 위 파일 모두와 sha256 (bundleVersion 2)
```

| 파일 | 크기 | 컷 k의 자리 |
|---|---|---|
| `motion/tiles.png` | `8w` × `ceil(layout ÷ 8) × h × cuts` | y = `k × ceil(layout ÷ 8) × h` |
| `motion/lower.png` | `w` × `h × cuts` | y = `k × h` |
| `motion/variants.png` | `(upper + lower) × w` × `h × cuts` | y = `k × h` |

- **세 파일 모두 컷 k가 위에서 k번째 띠입니다.** 띠 하나는 같은 이름의 첫 컷 파일과 같은 크기, 같은 칸 배치입니다. 컷 0 띠는 첫 컷 파일과 픽셀까지 같습니다.
- `motion/variants.png`에는 움직이지 않는 쪽 변형도 들어갑니다(모든 컷이 같은 그림). `variants.png`와 같은 칸 배치를 지켜 읽는 쪽이 자르는 규칙을 하나만 쓰게 하려는 것입니다.
- 그림이 크게 나와도 됩니다(64px 옆보기 47조각 16컷이면 512 × 6144). Godot에 넣지 않고 game-workbench가 PNG로 읽습니다.
- `motion/` 아래에는 이 세 파일만 있습니다. 무늬와 마스크는 보내지 않습니다.

### 5-2. `tileset.json`

06에서 보낼 때(05에서 보낼 때는 지금 그대로):

| 칸 | 값 |
|---|---|
| `tiles`, `layout`, `tileSize`, `view`, `tileWidth`, `tileHeight`, `columns`, `lower`, `godot`, `harmonized` | 05와 같음 |
| `mismatches`, `pairs` | 4-1의 `stillMismatches`, `stillPairs` |
| `variants.upper`, `variants.lower` | `dropVariants`를 뺀 수 |
| `variants.weights.<쪽>` | 뺀 변형의 비중을 그 쪽 `weights[0]`(순수 조각)에 더하고 뺀 자리를 지움. 합은 그대로 |
| `variants` 칸 전체 | 두 쪽 다 0이면 칸을 빼고, `variants.png`와 `motion/variants.png`도 보내지 않음 |
| `motion` | 아래 |

```json
"motion": {
  "version": 1,
  "side": "lower",
  "cuts": 8,
  "durations": [200, 200, 200, 200, 200, 200, 200, 200],
  "files": { "tiles": "motion/tiles.png", "lower": "motion/lower.png", "variants": "motion/variants.png" }
}
```

| 키 | 검사 |
|---|---|
| `version` | 늘 1 |
| `side` | `upper` / `lower`. 화면 글자용 |
| `cuts` | 4, 8, 16 |
| `durations` | `cuts`개, 정수, 칸마다 20–10000 |
| `files.tiles`, `files.lower` | 위 이름 그대로 |
| `files.variants` | `variants` 칸이 있으면 `"motion/variants.png"`, 없으면 키가 없음 |

- 06 보내기는 05 `tileset-check`를 다시 돌리지 않고, 06 확정 판의 실행 결과(4-1)를 씁니다. 컷 0으로 05 검사를 돌리면 꽉 찬 무늬로 같아진 물 쪽 변형이 「변형 안쪽이 기본과 달라야 함」에 걸려 보내기가 막히기 때문입니다.

### 5-3. 옛 것과 호환

- **옛 game-workbench**는 이 묶음을 받지 못합니다. `export.json` 파일 목록에 `motion/`이 있으면 거절합니다. aixel 보내기 창은 「game-workbench를 갱신해야 이 묶음을 받습니다」를 보입니다.
- **새 game-workbench로 설치한 게임을 옛 `map.py`나 옛 game-workbench가 읽으면** `motion`을 모르는 칸으로 넘기고 `tiles.png`(첫 컷)만 읽어 정지 타일셋으로 보입니다.
- **옛 `map.gd`**는 `ground.motion`을 모르고 정지 바닥을 그립니다(7-6 안내).

## 6. 받기와 등록 (G1)

### 6-1. 묶음 검사 (`aixelTileBundle.ts` `checkTileFiles`)

- `tileset.json`에 `motion`이 있으면 5-2 표대로 검사합니다. 틀리면 묶음을 거절합니다(「tileset.json의 물결 컷 수와 시간을 확인하세요」).
- `motion/*` 세 파일이 5-1 표의 크기인지, 컷 0 띠가 첫 컷 파일과 픽셀까지 같은지 봅니다.
- `motion/*`는 크기만 검사하고 `asset.json`의 `motions`에는 적지 않습니다. 이름에 `/`가 들어가 `motions` 이름 규칙과 부딪히기 때문입니다.
- `export.json` `files`에 `motion/tiles.png`, `motion/lower.png`, `motion/variants.png`를 허용합니다(타일셋만). `motion` 칸이 없는 `tileset.json`과 `motion/` 파일이 같이 오면 거절합니다.

### 6-2. 관리 파일과 교체 범위

- 타일셋의 관리 파일: `tiles.png`, `lower.png`, `variants.png`, `tileset.json`, `tiles.aseprite`, `motion/tiles.png`, `motion/lower.png`, `motion/variants.png`.
- **움직이는 타일셋은 일곱 파일(`tiles.png`, `lower.png`, `variants.png`, `tileset.json`, `motion/` 셋 가운데 묶음에 있는 것)을 한 묶음으로 고릅니다(`grouped`).** 첫 컷 파일과 `motion/`이 다른 판인 상태는 만들지 않습니다.
- **게임 쪽 `tiles.png`, `lower.png`, `variants.png` 가운데 하나라도 손으로 고친 타일셋**(등록 기록의 해시와 다름, `TilesetFix` 포함)에 움직이는 새 판이 오면 기본은 게임 쪽 통째 유지이고 「게임에서 고친 타일 그림이 있어 움직임을 받지 않았습니다」를 보입니다.
- 「묶음 판으로 바꾸기」 고르는 줄은 바꾸기 전에 이것을 보여 줍니다: 게임에 있는 판 번호, 도착한 판 번호, 함께 바꾸는 파일 이름 목록, 고친 그림의 백업 자리. 백업은 M37 레이어 소품(7-1)과 같은 길을 씁니다. 「그림 비교」로 게임 쪽 첫 컷과 도착한 첫 컷을 밀어 보기·겹쳐 보기로 봅니다.
- **지운 움직임 정리:** 새 판에 없는 `motion/*`(움직임을 끈 판, 변형이 없어진 판)는 지웁니다. `registrationTransaction.ts` `aixelRemovedSheet`가 타일셋의 `motion/*` 지우기를 허용합니다.

### 6-3. 방 자료 (`roomResources.ts`)

- `tileset.json`에 `motion`이 있으면 `motion/*`를 읽어 컷마다 조각, 아래 재질, 변형을 잘라 `RoomTiles.motion = { durations, cuts: RoomTilesFrame[] }`로 넘깁니다. `cuts[k]`는 지금 `RoomTiles`의 `tiles`, `lowerImage`, `variants`와 같은 꼴입니다.
- 읽지 못하면 움직임만 빼고 정지로 쓰고 「『강가 풀밭』 물결 그림을 읽지 못해 멈춘 채로 보입니다」를 경고에 넣습니다.

### 6-4. 재료 해시 (두 곳을 같게)

`roomResources.ts`의 `hashRoomMaterial(...)` 인자, `roomMaterialRevisions.ts` `revision()`, `tools/map/map.py`의 재료 판 기록이 모두 같은 파일을 같은 순서로 씁니다.

```
tileset.json, tiles.png, lower.png(47조각만), variants.png(있을 때)
  + motion이 있을 때만: motion/tiles.png, motion/lower.png, motion/variants.png(있을 때)
```

- 해시는 지금 그대로 `sha256(JSON.stringify([각 파일의 sha256 16진수, ...]))`입니다(파이썬 `material_revision`과 같음).
- `motion`이 없는 타일셋은 목록이 전과 같아 해시도 바뀌지 않습니다.

## 7. 방 바닥 물결 (G2a, G2b)

### 7-1. 계산 `groundMotion` (파이썬 `map_geometry.py`와 TS `groundMotion.ts` 쌍둥이)

1. 방에 `motion`이 있는 타일셋이 하나도 없으면 아무것도 하지 않습니다. `map.json`에 `ground.motion`이 없고 `map-ground-motion.png`도 만들지 않습니다.
2. **무리:** 방에 쓰인 움직이는 타일셋마다 무리 하나. 무리 순서는 타일셋 이름의 코드 포인트 순서입니다.
3. 무리 g의 컷 k 바닥 = `render_ground` / `renderRoomGround`에 g의 조각, 아래 재질, 변형만 컷 k 것으로 바꿔 구운 그림. 다른 타일셋은 첫 컷 그대로입니다. 컷 0 바닥은 `map-ground.png`와 같습니다.
4. **굽는 범위:** g의 타일셋이 그린 칸을 감싸는 칸 범위(16조각은 한 칸씩 넓게)만 굽습니다. 범위만 구운 결과는 전체를 구운 결과의 그 부분과 같아야 합니다.
5. **숨긴 지형:** 컷 0에서 `strip_hidden` / `stripHidden`이 지운 픽셀 자리를 기억해 두고, 컷 k에서는 색 비교를 다시 하지 않고 그 자리만 지웁니다.
6. **네모:** 바닥을 `block = [w, h]` 크기 네모로 나눕니다. 네모 왼쪽 위는 (`i × w`, `j × h`)이고, 바닥 그림 밖으로 나간 부분은 투명입니다.
7. 네모 B와 무리 g에서, 어떤 컷에서든 컷 0과 다른 픽셀의 모임을 C라 합니다. C가 비면 그 네모는 건너뜁니다.
8. **높은 단(쿼터뷰만):** 픽셀 가운데 (x + 0.5, y + 0.5)를 `unprojectHeight`로 칸 좌표로 돌려 `floor`한 칸이 `heightTileSurfaces(map)`의 칸(높이 > 0 또는 계단)이면 C에서 뺍니다(`heightImage.ts`의 바닥 비우기 규칙과 같음). 파이썬판도 1픽셀까지 같아야 합니다.
9. 네모의 컷 k 칸 = C 자리는 무리 g 컷 k 바닥 픽셀, 나머지는 투명. C의 픽셀은 모든 컷에서 진하기 255입니다.
10. **같은 줄 합치기:** 모든 컷 칸이 픽셀까지 같은 네모는 줄 하나를 같이 씁니다. 줄 번호는 무리마다 네모를 y, 그다음 x 순서로 훑으며 처음 나온 순서로 붙입니다.

### 7-2. `map-ground-motion.png`

- 너비 = 무리들의 `cuts` 가운데 가장 큰 값 × `w`, 높이 = 모든 무리 줄 수의 합 × `h`.
- 무리 g의 줄 r, 컷 k 칸은 (`k × w`, `(rows[0] + r) × h`)입니다. 컷이 적은 무리의 남는 칸은 투명입니다.
- 무리는 2번 순서대로 위에서부터 줄을 쌓습니다.

### 7-3. `map.json` `ground.motion`

```json
"ground": {
  "file": "map-ground.png",
  "size": [1920, 960],
  "motion": {
    "version": 1,
    "file": "map-ground-motion.png",
    "block": [32, 16],
    "groups": [
      { "tileset": "lake", "durations": [200, 200, 200, 200, 200, 200, 200, 200], "rows": [0, 23],
        "places": [[320, 144, 0], [352, 144, 0], [384, 160, 4]] }
    ]
  }
}
```

| 키 | 뜻 | 검사 |
|---|---|---|
| `version` | 늘 1 | |
| `file` | 늘 `"map-ground-motion.png"` | |
| `block` | 네모 크기 `[w, h]` | 방의 칸 너비와 `mapTileHeight`와 같음 |
| `groups` | 1개 이상, `tileset` 이름 순서 | 이름 겹치지 않음 |
| `tileset` | 방 `tilesets`에 있는 이름 | |
| `durations` | 타일셋 `motion.durations` 그대로 | 4, 8, 16개, 칸마다 20–10000 |
| `rows` | `[첫 줄, 줄 수]` | 무리끼리 이어지고 겹치지 않음. 줄 수 1 이상 |
| `places` | `[x, y, 줄]`. x, y는 바닥 그림 기준 네모 왼쪽 위, 줄은 `rows[0]`부터 셈 | x, y는 `block`의 배수, 0 이상, `size` 미만. 줄은 0 – 줄 수 − 1. y, x 순서로 정렬 |

- 그리는 법: 무리를 `groups` 순서대로, `places`마다 그 줄의 지금 컷 칸을 (x, y)에 보통 섞기로 얹습니다. 컷은 2-4로 고르고 시각 t는 모든 무리와 레이어 소품이 같이 씁니다.
- `map-preview.png`는 지금처럼 첫 컷입니다.
- `readMapOutput`은 이 표대로 검사하고, `writeMapOutput`은 `ground.motion`을 지킵니다(지금처럼 `{ file, size }`로 덮어쓰지 않음).

### 7-4. 방 출력과 등록 (G2b)

| 곳 | 약속 |
|---|---|
| 방 출력(`map.py`, `roomEditor.ts` `outputFiles`) | `ground.motion`이 있으면 `map-ground-motion.png`를 쓰고, 없으면 지움 |
| 게임에 넣기(`registrationOutput.ts`) | `ground.motion`이 있을 때만 `map-ground-motion.png`를 등록 계약에 넣음 |
| 등록 기록(`registrationState.ts` `mapRootOutputs`) | `map-ground-motion.png`를 방의 관리 파일로 받음 |
| 움직임을 뺀 방(`staticRegistration.ts`) | 새 판에 없으면 게임 폴더의 옛 `map-ground-motion.png`를 지움 |
| 「Godot에서 해 보기」(`writeRoomScene`, `roomSceneContent`) | 씬 폴더에 `map-ground-motion.png`도 넣고, 씬 해시에 이 파일 바이트를 넣음 |
| `map.py`가 aixel 타일셋 읽기 | 제작 폴더가 없으면 등록 폴더에서 `tileset.json`, 그림, `motion/*`를 읽음(소품 `registered_props`와 같은 길). 재료 해시는 6-4 |

### 7-5. 멈춘 채로 두는 곳

| 곳 | 보기 | 까닭 | 사람에게 보이는 글자 |
|---|---|---|---|
| 그늘 밑 | 쿼터뷰만 | Godot이 바닥을 어둡게 복사해 z −2에 그림 | 방 화면 「그늘 밑 물은 멈춤」 |
| 높은 단 위 | 쿼터뷰만 | 단 윗면을 바닥 복사본으로 그림. 7-1의 8번으로 네모를 만들지 않음 | 「높은 단 위 물은 멈춤」 |
| 방 밖 바닥 | 쿼터뷰만 | 방 둘레를 바닥에서 복사해 이어 그림 | 없음(어둡게 보이는 곳) |
| 반복 재질로 그리는 지형 | 모두 | 지형에 `material`이 있으면 바닥 굽기가 타일셋을 쓰지 않음 | 지형 목록 「반복 재질로 그리는 지형이라 물결이 나오지 않습니다 [재질 연결 끊기]」 |
| 손으로 그린 바닥을 쓰는 옆보기 방 | 옆보기 | 바닥이 굽기 결과가 아님. `ground.motion`을 만들지 않음 | 「손으로 그린 바닥을 쓰는 방이라 물이 멈춘 채입니다」 |

- 탑다운과 옆보기 방 화면에는 그늘, 높은 단, 밝기 글자를 보이지 않습니다. 그 방에는 그 기능이 없습니다.
- **[재질 연결 끊기]:** `map.json` `terrains`에서 그 지형의 `material` 키를 지웁니다. 누르기 전에 「이 지형을 칠한 칸 N개가 타일셋으로 다시 그려집니다」를 보이고, 누르면 바닥과 물결을 다시 굽습니다. 되돌리기로 돌아옵니다.

### 7-6. 애드온 판

- `map.gd`에 `const GROUND_MOTION_API := 1`, game-workbench `app/src/shared/maker/prop.ts`의 `PROP_LAYER_API` 옆에 `GROUND_MOTION_API = 1`을 둡니다. 읽는 법은 `addonApi(loader, 'GROUND_MOTION_API')`입니다.
- 방에 `ground.motion`이 생기는데 게임의 `map.gd`가 옛것이면 방 화면에 「게임 애드온을 갱신하면 게임에서도 물이 움직입니다. 지금은 게임에서 멈춘 그림으로 보입니다(Godot에서 해 보기에서는 움직입니다)」를 보입니다. 「Godot에서 해 보기」는 앱에 든 최신 `map.gd`를 씬 폴더에 복사해 쓰기 때문입니다.
- 애드온 안내(`PlayAddonUpdate.tsx`)는 기능을 여러 개 받습니다. 움직이는 소품과 움직이는 바닥이 한 방에 있으면 「움직이는 소품, 움직이는 바닥」 둘 다 적습니다.

## 8. 재생 (G3 방 화면, G4 Godot)

### 8-1. Godot (`map.gd`)

- 안쪽 클래스 `GroundMotion extends Node2D`를 `Ground`(Sprite2D, z −3) 바로 뒤에 같은 z −3으로 둡니다(트리 순서로 위). 그늘(z −2)은 그 위입니다.
- `open()`에서 `ground.motion`의 `version`이 1이고 7-3 검사를 통과하면 만듭니다. 읽지 못하면 `problems`에 「바닥 물결 그림을 읽지 못해 멈춘 채로 보입니다」를 남기고 방은 엽니다. `ground.motion`이 없으면 노드도 없습니다.
- 시각 t는 방을 연 뒤 지난 ms입니다. `_process`에서 무리마다 2-4로 컷을 고르고, 바뀐 무리가 있을 때만 `queue_redraw()`. `_draw`는 `draw_texture_rect_region`으로 그립니다.

### 8-2. 방 화면 (`RoomEditor.tsx`)

- 저장할 때와 같은 TS `groundMotion`으로 네모를 구합니다. 지형을 칠하는 동안은 멈춘 바닥을 보이고, 손을 뗀 뒤 한 번 계산합니다. 계산하는 동안 「물결 다시 굽는 중」, 끝나면 「물결 준비됨」을 글자로 보입니다.
- `stageGround` 바로 위, `frame.sprites` 아래에 바닥과 같은 크기의 캔버스를 겹쳐 그립니다. M39의 그리기 루프와 「움직임 보기」 단추 하나가 소품 레이어와 바닥 물결을 같이 켜고 끕니다. 끄면 첫 컷입니다.
- **자르기:** 빛을 입히기 전 `frame.ground` 픽셀이 맨 바닥(`background`) 픽셀과 같은 곳에만 그립니다. 그늘과 접근 못 하는 칸 빗금 자리는 멈춘 채입니다.
- **빛(쿼터뷰만):** 네모를 컷마다 `lightRoomImage`, `mixRoomLight`로 바닥과 같게 미리 비춰 둡니다. 지형, 방 밝기, 빛이 바뀔 때 다시 비춥니다.
- 지형 목록의 움직이는 타일셋 줄에 「움직임 있음」 글자를 둡니다.

## 9. 단위가 맡는 절

| 단위 | 이 문서의 절 | 파일 |
|---|---|---|
| T1 움직임 계산 | 2, 3, 4 | `src/shared/tileMotion.ts`(새로), `python/kinds_tileset.py`(`tileset-motion`), `python/tileset_geometry.py`, `resources/rules/tilesetRules.json`(`motionRiver`), `src/core/kinds/tileRun.ts`, `src/core/kinds/tileFolder.ts` |
| T2 단계·화면·보내기 | 1, 5 | `src/shared/tileKinds.ts`, `src/core/kinds/tileStages.ts`, `src/core/stages/kinds.ts`, `src/core/kinds/tileExport.ts`, `src/renderer/stage/TileCard.tsx`, `src/renderer/library/TileFields.tsx`, M37 칠하기와 무늬 요청 연결 |
| G1 받기와 등록 | 5, 6 | `aixelTileBundle.ts`, `aixelBundle.ts`, `registrationState.ts`, `registrationTransaction.ts`, `aixelTileImport.ts`, `shared/aixelImport.ts`, `main/assets/aixelImport.ts`, `AixelImport.tsx`, `roomResources.ts`, `roomMaterialRevisions.ts`, 묶음 규격·가져오기 계약 문서 |
| G2a 바닥 굽기 | 7-1, 7-2, 6-4(`map.py`) | `shared/maker/groundMotion.ts`(새로), `roomGround.ts`, `tools/map/map_geometry.py`, `tools/map/map.py` |
| G2b 방 출력과 등록 | 7-3, 7-4 | `shared/maker/map.ts`, `main/maker/roomEditor.ts`, `registrationOutput.ts`, `registrationState.ts`, `staticRegistration.ts` |
| G3 방 화면 | 7-5, 7-6, 8-2 | `RoomEditor.tsx`, `playAddon.ts`, `shared/maker/prop.ts`, `PlayAddonUpdate.tsx`, `shared/gymPlayConnection.ts` |
| G4 Godot | 7-3, 8-1 | `godot/addons/workbench_play/map.gd` |
