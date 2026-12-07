# M5 약속: 부위 리그

M5의 두 조각, M5-rig(코어, 편집기, AI 도구)와 M5-tools(Python, 단계, 내보내기, 이전)가 함께 지킬 약속입니다. 바꿀 일이 생기면 리드를 거쳐 두 조각이 같이 고칩니다.

타입 파일:

- `src/core/methods/pixel/document.ts`: 리그 레이어와 문서에 더한 필드. 모두 선택 필드이고 `M5`라고 적었습니다.
- `src/shared/rig.ts`: 단계 이름, 리그 자세, 06 칸 옮기기, 다른 모델의 부위 판단, 07 방향, AI 도구의 인자
- `src/core/methods/pixel/rigFolder.ts`: Python 실행 폴더에 오가는 JSON
- 덧붙이기만 한 파일: `src/shared/stages.ts`(`Proposal.shapeId`), `src/shared/runs.ts`(`RunTask.rig`, `RunTask.directions`), `src/shared/motions.ts`(`MotionKind`의 `rig`, `MotionPlan.rig`), `src/core/ai/keys.ts`(`KeyGrant.parts`)

근거는 기획 `plan.md`의 4-3, 4-5, 6-1, 6-4, 7절입니다. 옮겨 온 모양은 game-workbench의 다음 파일들입니다.

- 단계 지침: `tools/make/steps/05-joints.md`, `06-parts.md`, `07-directions.md`
- 부위 리그 도구: `tools/make/rig2d.py`(리그 자세), `tools/make/split_pkg/`(자르기와 가려진 곳 채우기)
- 동작 도구: `tools/animate/PART_RIG.md`, `rigmotion.py`
- partrig: `tools/partrig/partrig/data.py`, `schema.py`
- 실제 자료: `examples/sprite-lab/art/make/mouse/06-parts/`, `examples/part-lab/rock_golem/`

## 1. 리그 문서

### 1-1. 지금 픽셀 문서에 얹는 방법

M0이 이미 `rig-part` 레이어를 두었습니다. 이 레이어는 부위(`parts`), 부위 모양(`shapes`), 컷마다 놓는 자리(`frames`: 모양, x, y, 앞뒤 `z`, 색 바꾸기)를 가집니다. 그리는 쪽은 모양 그림을 그 자리에 붙이기만 하고 돌리지는 않습니다. 돌린 모습은 각도마다 모양을 따로 만들어 둡니다. partrig의 「변형」과 같은 방식이고, 사람과 AI가 돌린 모양을 칸 단위로 손질할 수 있습니다.

M5는 이 레이어에 다음을 더합니다.

| 더한 것 | 뜻 | game-workbench에서 온 곳 |
|---|---|---|
| `parts` 배열 순서 | 기본 앞뒤 순서. 배열의 첫 부위가 맨 뒤에 그려집니다. 컷의 `z`는 그 컷에서만 순서를 바꿉니다 | `rig.json`의 `slots` 순서, partrig `layers` 순서 |
| `RigPart.anchor`, `pivot` | `anchor`는 부모 부위에 매달리는 칸이고, `pivot`은 이 부위가 도는 칸입니다. 둘 다 기준 자세의 캔버스 좌표이며, 보통은 같습니다 | 06: 그 부위 뼈의 `pivot`. partrig: 부모 모양의 `anchors[자식]`, 이 모양의 `ref` |
| `RigPart.joint`, `bones` | 이 부위가 따라 도는 뼈, 이 부위로 잘린 뼈 전부 | `slots[].bone`, `slots[].bones` |
| `RigPart.role` | `body`, `equip`(무기, 방패), `fx`. `equip`과 `fx`는 뒤를 채우지 않고 몸 검사에서 뺍니다 | partrig `kind`, 06의 무기 규칙 |
| `RigPart.baseShape` | 기준 자세에서 보이는 모양 | partrig `base_variant` |
| `RigPart.thickness` | 처음 자를 때 잰 팔다리 굵기. 다시 채워도 부위가 불어나지 않게 합니다 | `rig.json` `thickness` |
| `RigPart.ramps` | 이 부위가 쓰는 램프 이름 | partrig `colors.json` `parts` |
| `RigShape.pivot`, `anchors` | 모양 그림 안에서 부모에 붙는 칸, 자식이 붙는 칸 | partrig 변형의 `ref`, `anchors` |
| `RigShape.angle` | 기준 모양에서 돌린 각도. 기준 모양과 손으로 만든 모양은 `null` | partrig 변형 이름(`p035_1` = +35.1°) |
| `RigShape.touched` | 짓고 난 뒤 손질한 모양. 다시 지어도 바꾸지 않습니다 | `PART_RIG.md` 「각도가 같은 변형은 손질본을 그대로」 |
| `RigShape.hidden` | 가려진 곳을 어떻게 채웠는지(`open`, `rule`, `drawn`, `hand`)와 칸 수 | `split.py --fill-hidden`, `--take-drawn`, 손 칠 |
| `skeleton` | 05 관절: 몸 종류, 바닥 줄, 키, 뼈(관절 칸, 굵기, 부위), IK, 끝 칸, 기본 자세 | `skeleton.json` + `05-joints/fit.json` |
| `poses` | 컷마다 그 컷을 지은 리그 자세. 없으면 손으로 놓은 컷입니다 | `rig2d.py` `anims/<tag>.json`의 key |

문서에는 `ramps`(램프 목록)가 더해집니다. 램프는 한 재질의 밝기 단계를 어두운 것부터 적은 목록이고, 색은 모두 `palette` 안에 있어야 합니다. partrig `colors.json`의 `ramps`에서 왔습니다.

**형식 판:** M5-rig가 읽기와 쓰기를 붙일 때 `PIXEL_SCHEMA_VERSION`을 3으로 올립니다. 지금 읽는 쪽은 모르는 필드를 버리므로, 판을 올리지 않으면 옛 앱이 새 문서를 열고 저장하다 리그 자료가 사라집니다. 이번 1단계에서는 타입만 더했고 판은 그대로 2입니다.

### 1-2. 부위 모양 편집

game-workbench의 06 부위 화면(`PartsReview.tsx`, `partEdits.ts`)과 partrig 변형 편집이 하는 일을 넷으로 나눕니다. 넷 다 편집 묶음 하나로 기록하고 되돌릴 수 있습니다.

1. **칸 옮기기**(06): 기준 그림의 칸을 다른 부위로 넘깁니다. 영역 밀기, 올가미, 의심 칸 제안 받기가 모두 이 동작입니다. 합친 그림이 한 칸이라도 바뀌면 거절합니다. 옮긴 칸은 단계 파일 `stages/06-parts/moves.json`(`RigCellMove[]`)에도 남겨, 다시 잘라도 그대로 적용됩니다.
2. **가려진 곳 칠하기**(06): 기준 모양의 가려진 칸만 칠하거나 지웁니다. 가려진 칸은 그 부위 앞에 놓인 부위에 덮인 칸이고, 문서에서 바로 계산합니다. 「가려진 부스러기 지우기」도 이 동작입니다. 보이는 칸을 바꾸면 합친 그림이 달라지므로 거절합니다. 칠하면 `hidden.state`가 `hand`가 됩니다. 다시 자르면 손으로 칠한 가려진 칸은 지금 game-workbench처럼 사라지고, 화면은 자르기 전에 이를 글로 알립니다.
3. **모양 손질**(동작): 돌린 모양은 칸을 자유롭게 고칠 수 있고, 고치면 `touched`가 됩니다. 모양 하나를 고치면 그 모양을 쓰는 모든 컷이 함께 바뀝니다. 동작 지침 6번의 「부위 모양마다 한 번 손질」이 이것입니다.
4. **모양 목록**: 모양을 복제해 새로 만들기, 이름 바꾸기, 지우기가 있습니다. 어느 컷이든 쓰고 있는 모양은 지울 수 없고, 버튼 옆에 「컷 3, 5가 쓰고 있습니다」처럼 까닭을 적습니다.

### 1-3. 램프 편집

partrig `colors.json`의 램프는 다음 두 곳에 쓰입니다.

- 부위마다 쓸 수 있는 재질
- 색 검사(회색 램프, 색상 이동)

편집은 넷입니다.

- **단계 색 바꾸기**: 바꾼 색을 쓰던 칸을 문서 전체에서 새 색으로 칠합니다. 픽셀 칸은 물론 모든 부위 모양의 칸도 바뀝니다. 지금의 `editColor`(팔레트 색 고치기)와 같은 길로 가고, 램프 목록도 함께 고칩니다.
- **단계 더하기, 빼기, 순서 바꾸기**: 뺀 색은 팔레트에 남습니다. 팔레트에서 지우는 것은 따로 하는 일입니다.
- **램프 새로 만들기, 이름 바꾸기, 지우기**
- **부위가 쓰는 램프 고르기**(`RigPart.ramps`)

### 1-4. 리그 자세에서 동작 컷으로

game-workbench `PART_RIG.md`의 순서를 따릅니다.

1. 리그 동작 단계(`motion-<UUID>`, `MotionPlan.kind: 'rig'`)는 확정한 06 판의 리그 레이어를 복사해 시작합니다. 모양 그림은 `blobs/`의 같은 파일을 가리킵니다.
2. 계획은 컷마다 하나씩인 `RigPose`입니다(`MotionPlan.rig.poses`, `rows`와 같은 순서). 핵심 자세만이 아니라 모든 컷을 적습니다. 컷 시간과 자세 이름은 `rows`에 남습니다.
3. Python `plan`이 그리기 전에 계획만 검사합니다. 막는 것은 닿음, 바닥, 디딤 고정, 체중입니다. 꼭 보일 특징과 팔다리가 보이는지는 알림입니다. 이어서 계획을 모르는 다른 모델이 자세 그림을 봅니다.
4. Python `build`가 계획에 나온 각도마다 모양을 돌리고(RotSprite), 컷마다 자리를 정합니다. 코어는 결과를 다음 규칙으로 넣습니다.
   - 같은 부위, 같은 각도의 모양이 이미 있으면 그 모양을 다시 씁니다.
   - `touched`인 모양은 바꾸지 않습니다.
   - 새 모양만 더하고 `frames[컷]`과 `poses[컷]`을 씁니다.
   - M4 컷 ID 규칙대로, 컷이 이미 있으면 그 ID를 그대로 둡니다.
5. 모양마다 한 번 손질하고(1-2의 3), Python `outline`의 외곽선 정리 제안을 칸 단위로 받습니다. 제안은 모양 그림 안의 칸이며 `Proposal.shapeId`로 구분합니다.
6. 다른 모델의 동작 검토와 사용자 재생, 확정은 M4 동작과 같습니다.

**앵커나 앞뒤 순서를 고치면** 그 부위가 나오는 컷 가운데 `poses`가 있는 컷은 「자세를 다시 지어야 함」이 됩니다. 「다시 짓기」는 같은 자세로 4번만 다시 합니다. 7절의 이전 확인(부위 하나의 앵커와 앞뒤 순서를 고쳐 다시 움직여 보기)이 이 길을 씁니다.

### 1-5. 단계마다의 문서

| 단계 | 작업본 문서 |
|---|---|
| 05 관절 | 04 판 그림(`pixel` 레이어)과, 부위 없이 `skeleton`만 있는 `rig-part` 레이어 하나. 사람은 관절 칸을 끌어 옮깁니다 |
| 06 부위 | 컷 하나. `rig-part` 레이어(부위, 기준 모양, 그 컷의 자리, 05의 `skeleton`)와, 04 그림을 숨긴 `reference` 레이어. 합친 그림이 04 판과 같아야 확정됩니다(막는 검사 `recompose`) |
| 07 방향 | 직접 그린 방향마다 컷 하나인 `pixel` 문서. 어느 컷이 어느 방향인지와 뒤집는 방향은 단계 파일 `stages/07-directions/directions.json`(`DirectionSet`)에 둡니다. 뒤집기는 게임이 그릴 때 합니다(기획 6-5) |
| 리그 동작 | 06 판의 리그 레이어를 복사한 문서. 컷마다 자리와 `poses`가 있고 이펙트 레이어(`fx.<이름>`)를 더할 수 있습니다 |

### 1-6. 옛 문서를 읽어 올리기

- **형식 판 1, 2 → 3:** 더할 값이 없습니다. 새 필드가 모두 선택 필드이기 때문입니다. 읽은 뒤 저장할 때 3으로 씁니다.
- **game-workbench 06 리그**(`aixel migrate`, M5-tools)는 아래처럼 옮깁니다.
  - 05: `skeleton.json`과 `05-joints/fit.json` → 05 판의 `skeleton`
  - 06: `06-parts/rig.json`, `parts/<부위>.json` → 06 판. 기호 줄(`rows`)은 `symbols`로 색을 찾아 모양 PNG로 바꿉니다. `edits`는 `moves.json`으로 옮깁니다.
- **partrig 데이터 폴더**(`parts/parts.json`, `parts/<부위>.<모양>.json`, `motions/<동작>.json`, `colors.json`)는 리그 동작 단계로 옮깁니다. 변형은 모양, `motions`의 컷은 컷과 자리, `colors.json`은 `ramps`가 됩니다.
- **손수정 확인:** 옮긴 결과를 마지막 손수정본과 견줍니다.
  - 06: `06-parts/<char>.aseprite`의 부위 레이어
  - 동작: 동작 `.aseprite`의 프레임
  - 프레임마다 픽셀과 시간이 같아야 합니다. 다르면 원래 편집본을 그대로 두고 「이전 완료」 표시를 미룹니다(기획 7절).

## 2. 단계 값

- `src/shared/rig.ts`가 단계 이름을 정합니다: `RIG_STAGES = ['05-joints', '06-parts']`, `DIRECTIONS_STAGE = '07-directions'`, 화면 이름 `RIG_STAGE_LABELS`(「05 관절」, 「06 부위」, 「07 방향」). `StageBranch`에는 이미 `rig`, `directions`, `motion`이 있어 고치지 않았습니다.
- 그래프는 M5-tools가 `src/core/stages/character.ts`에 더합니다. 아래 값은 제안이며, M5-tools가 실제로 돌려 보고 바꿔도 됩니다.

| 단계 | branch | runner | inputs | editable | 비고 |
|---|---|---|---|---|---|
| 05 관절 | `rig` | `ai` | 04 | 예 | `propose`로 초안을 만들고 AI가 그림에 맞춥니다. 사람이 끌어 고치고 확정 |
| 06 부위 | `rig` | `script` | 05 | 예 | `recut`가 자르고 채웁니다. 가려진 곳 그리기와 지적 고치기는 AI 실행 |
| 07 방향 | `directions` | `ai` | 06(부위 캐릭터) 또는 04 | 예 | 방향마다 그림 AI 후보 → `direction-fit` → 손질 |
| 리그 동작 | `motion` | `ai` | 06 | 예 | `motion-<UUID>`, `MotionKind` `rig` |

- **부위 캐릭터인지:** 05와 06은 부위로 움직일 캐릭터에만 있습니다. game-workbench `spec.json`의 `parts`와 같은 뜻입니다. 이 값을 에셋 정보 어디에 둘지는 M5-tools가 정하고 리드에게 알립니다.
- `runs.ts`에 더한 것:
  - `RunTask` `stage`에 `rig?: RigRunJob`이 붙습니다. `job`은 `draw-hidden`이나 `fix-look`이고, 대상 부위를 `parts`로 받습니다.
  - 같은 자리에 `directions?: Direction[]`가 붙습니다(그릴 방향만 고르기).
  - Python 단계 스크립트는 지금처럼 `RunWorker` `{ type: 'app', job: 'script' }`로 돕니다.
- `stages.ts`에 더한 것: `Proposal.shapeId`. 이 값이 있으면 제안 칸은 그 모양 그림 안의 칸입니다.
- `motions.ts`에 더한 것: `MotionKind`의 `rig`, `MotionPlan.rig`.
- `keys.ts`에 더한 것: `KeyGrant.parts`. 이 값이 있으면 리그 편집 도구가 다른 부위의 모양, 자리, 앵커를 거절합니다(06 「이 부위만 다시」). 컷을 묶는 `cuts`와 함께 쓸 수 있습니다.
- 단계 파일:
  - `stages/06-parts/moves.json`: `RigCellMove[]`
  - `stages/06-parts/look.json`: `RigLookJson`. 부위가 바뀌면 지난 답이 됩니다.
  - `stages/06-parts/look-accepted.json`: `RigLookAccepted[]`
  - `stages/07-directions/directions.json`: `DirectionSet`

## 3. Python 경계

코어가 실행 폴더에 파일을 꺼내고 `python/rig.py <mode> <폴더>`를 부릅니다. Python은 문서를 모릅니다. 결과는 `out/` 아래에 쓰고, 마지막으로 `out/result.json`(`RigPyResult`)을 씁니다. 코어는 `sourceHash`가 지금 판이나 작업본과 같은지 확인한 뒤 결과를 편집 묶음 하나로 넣습니다(기획 4-7).

```text
<실행 폴더>/
  in.json          RigPyRequest: mode, sourceHash, args
  base.png         기준 그림(몸 레이어만 합친 것)
  rig.json         RigFolderJson: game-workbench 06-parts/rig.json v1 모양 그대로
  parts/<부위>.json RigFolderPart: {at, rows}
  fit.json         05에서만
  moves.json       06에서만
  poses.json       리그 동작: 컷마다 RigPose와 ms (rig2d anims 모양)
  shapes/          리그 동작: 지금 있는 모양 (partrig parts.json, <부위>.<모양>.json, angle 포함)
  out/             Python의 결과
```

| mode | args | 결과(`out/`) | 옮겨 올 곳 |
|---|---|---|---|
| `propose` | — | `fit.json` | `split.py --propose` |
| `joints` | `limb?`(뼈 이름 앞부분) | `review/joints-8x.png`, `review/joints-<limb>-16x.png`, `checks.json` | `split.py --joints` |
| `recut` | — | `rig.json`(thickness 포함), `parts/*.json`, `recompose.png`, `review/*.png`, `checks.json` | `split.py --recut` |
| `fill-hidden` | — | `parts/*.json`, `checks.json` | `split.py --fill-hidden` |
| `draw-hidden` | `parts?` | `draw/<부위>-v<n>.in.png`, `.prompt.txt`, `.in.json`, `draw/whole.png` | `split.py --draw-hidden` |
| `take-drawn` | `name` | `parts/<부위>.json`, `draw/<name>.take.json` | `split.py --take-drawn` |
| `look-input` | `group?` | `look/*.png`, `look/prompt.txt` | `split.py --look`(모델을 부르는 일은 코어의 실행기가 함) |
| `plan` | `keep?`(꼭 보일 색) | `check.json`, `sheet.png`, `feedback.md` | `rigmotion.py plan`, `motion_check.py` |
| `build` | `keep?` | `parts/parts.json`, `parts/<부위>.<모양>.json`(새 모양만), `motions/<동작>.json`, `check.json` | `rigmotion.py build`, `rig_partrig.py` |
| `outline` | `shapes?` | `proposals.json`(모양 칸 제안) | `rigmotion.py rigoutline` |
| `direction-fit` | `direction`, `candidate` | `<방향>.png` | `directions.py <방향> --from` |
| `direction-check` | — | `checks.json`, `review/directions.png` | `directions.py --check` |

- 검사 결과 `checks.json`은 지금 단계들처럼 `StageCheck[]`로 바꿔 넣습니다. 06에서 막는 검사는 game-workbench와 같이 `recompose`(0칸)와 `crumbs`(0)입니다. `aseprite` 검사는 Aseprite를 쓰지 않으므로 뺍니다. 나머지(`joints`, `misassigned`, `emptyParts`, `whole`, `stub`, `flex`, `look`)는 알림입니다.
- 「칸 하나를 누가 그렸나」(`rigwhere`)는 Python을 부르지 않고 코어가 문서의 자리에서 바로 셉니다.
- 쓰지 않는 것: Aseprite 실행과 Lua, game-workbench 경로, `status.py`의 상태 기록. 상태는 aixel 단계가 압니다.

## 4. AI 도구

`pixel_*`와 같은 MCP 서버에 `RIG_TOOLS`를 더합니다. 인자는 `RigToolArgs`입니다.

| 도구 | 하는 일 | 쓸 수 있는 단계 |
|---|---|---|
| `rig_read` | 부위 트리, 앵커와 기준점, 앞뒤 순서, 모양 목록, 가려진 곳 상태, 뼈대, 한 컷의 자리와 자세. 크게 그린 그림과, 요청한 모양의 칸 색 글자 격자를 함께 줍니다(약속 6) | 모두 |
| `rig_where` | 한 컷의 캔버스 칸을 어느 부위, 어느 모양의 어느 칸이 그렸는지 | 모두 |
| `rig_checks` | 그 단계의 리그 검사 | 모두 |
| `rig_set_joints` | 관절, IK 끝, 끝 칸 옮기기 | 05 |
| `rig_shape_cells` | 모양 그림의 칸 칠하기. 06 기준 모양은 가려진 칸만 됩니다 | 06, 리그 동작 |
| `rig_move_cells` | 기준 그림의 칸을 다른 부위로. 합친 그림이 바뀌면 거절 | 06 |
| `rig_set_part` | 부위의 앵커, 기준점, 기본 앞뒤 순서 | 06, 리그 동작 |
| `rig_set_placement` | 한 컷에서 한 부위의 모양, 자리, 앞뒤 | 리그 동작 |
| `rig_pose` | 컷의 자세를 정하고 그 컷을 다시 짓기(1-4의 4) | 리그 동작 |
| `pixel_set_ramp` | 램프 단계 바꾸기(1-3) | 모두 |

편집 도구는 모두 기획 6-4의 약속 여덟 가지를 지킵니다.

- 바꿀 값마다 지금 값(`before`)을 같이 받고, 하나라도 다르면 아무것도 바꾸지 않습니다.
- 직전 결과의 해시(`baseHash`)를 받아, 그사이 문서가 바뀌었으면 거절합니다.
- 한 번의 호출은 모두 적용되거나 하나도 적용되지 않습니다.
- 되돌리기는 지금의 `pixel_undo`로 합니다.
- 결과에는 바뀐 컷의 전후 그림을 붙입니다.
- 팔레트 밖 색과 확정한 판은 도구가 막습니다.
- 열쇠 범위는 실행 열쇠가 정합니다. `stageId`가 위 표의 단계를 정하고, `cuts`가 컷을, `parts`가 부위를 묶습니다.
- 임의 스크립트는 받지 않습니다. `rig_pose`는 정해진 Python `build`만 앱 안에서 부릅니다.

거절 문구는 쉬운 한국어로 까닭을 씁니다. 예: 「이 칸은 보이는 칸이라 06에서 바꿀 수 없습니다(합친 그림이 달라짐)」.

## 5. 내보내기 묶음 v3

부위 캐릭터를 내보내면 `export.json`의 `version`을 3으로 씁니다. 파일 이름은 game-workbench 등록 폴더(`registrationOutput.ts`의 `06-parts` 줄)와 같게 맞춰, 가져오기가 지금 등록 규칙 그대로 설치할 수 있게 합니다.

```text
exports/<assetId>/
  export.json               version 3
  asset.json                directions 포함(방향이 있을 때)
  기준그림.png               06 확정 판의 합친 그림 (= 06-parts/recompose.png)
  기준그림-<방향>.png         직접 그린 방향마다
  <동작>.png                 리그 동작도 지금처럼 가로 시트
  06-parts/rig.json         RigFolderJson, base는 "../기준그림.png"
  06-parts/parts/<부위>.json RigFolderPart
  06-parts/layers/<부위>.png 캔버스 크기, 기준 자세의 그 부위만
  06-parts/recompose.png
```

- `export.json.rig`는 문서에서 씁니다. `body`는 `skeleton.body`이고, `weaponPart`는 무기 부위가 있는지, `hasPartRig`는 부위가 하나라도 있는지입니다.
- 리그 동작의 partrig 자료(돌린 모양, 자세)는 묶음에 넣지 않습니다. 게임은 시트만 재생하고, 리그 자료는 라이브러리에 남습니다.
- `.aseprite`는 넣지 않습니다(기획 6-5).
- 부위가 없는 캐릭터는 지금처럼 v2로 냅니다. 방향만 있으면 v2에 `기준그림-<방향>.png`와 `directions`만 더합니다.
- 묶음 규격 문서(game-workbench `docs/design/ai-asset-tool/export-bundle-spec.md`)는 제 범위 밖이라 고치지 않았습니다. v3 절을 더하는 일은 리드가 정해 주세요(M5-tools나 M5-gw).

## 6. 조각 나누기

지시서의 경계가 맞습니다. 파일 경계를 아래처럼 더 자르기를 제안합니다.

| 파일 | 맡는 조각 |
|---|---|
| `src/core/methods/pixel/document.ts` 리그 부분(읽기와 쓰기, 형식 판 3) | M5-rig |
| `src/core/methods/pixel/rigChanges.ts`(새 파일: 칸 옮기기, 가려진 곳, 모양 목록, 앵커와 순서, 자리, 램프 편집 묶음) | M5-rig |
| `src/core/methods/pixel/rigFolderIo.ts`(새 파일: 문서 ↔ 실행 폴더 변환, 기호 줄 ↔ PNG, partrig 자료 읽기) | M5-rig. M5-tools가 단계와 이전에서 부르므로 가장 먼저 커밋합니다 |
| `src/core/ai/rigTools.ts`(새 파일), `src/core/ai/tools.ts`에 등록 한 줄 | M5-rig |
| `src/renderer/editor/` 리그 화면 | M5-rig |
| CLI의 리그 읽기와 고치기 명령 | M5-rig |
| `python/rig.py`와 그 아래 모듈 | M5-tools |
| `src/core/stages/`(05, 06, 07, 리그 동작 갈래), `resources/stages/05-joints.md`, `06-parts.md`, `07-directions.md`, 동작 지침의 리그 갈래 | M5-tools |
| `src/core/exportBundle.ts`, `src/core/methods/pixel/index.ts`의 내보내기(v3) | M5-tools |
| `src/core/migrate.ts`와 `aixel migrate`의 리그 이전 | M5-tools. 변환은 `rigFolderIo.ts`를 씁니다 |

겹칠 수 있는 곳이 세 군데 있습니다.

- **`rigFolderIo.ts`:** M5-tools의 단계와 이전 코드가 이 파일에 기댑니다. 그래서 M5-rig가 2단계 첫 커밋으로 변환을 내고 커밋 번호를 알립니다. 그 전에 M5-tools는 `rigFolder.ts`의 타입만 보고 Python 쪽부터 합니다.
- **`src/core/stages/motions.ts`:** 리그 동작의 계획 저장은 M5-tools가 맡고, 편집기에서 「다시 짓기」를 누르는 길은 M5-rig가 맡습니다. M5-rig는 `rig_pose`와 같은 코어 함수(`rebuildCuts`)를 `rigChanges.ts`에 두고, M5-tools는 그것을 부릅니다.
- **`src/shared/api.ts`, preload, `src/main/index.ts`:** 둘 다 덧붙이기만 합니다.

## 7. 아직 정하지 않은 것

- **부위 캐릭터라는 값을 둘 곳:** M5-tools가 정해 리드에게 알립니다(2절).
- **05 화면 시안:** 리그 화면 시안(`3-3-editor-rig`, `3-3a-anchors-off`, `3-3b-check2-merged`)에는 06 부위와 앵커만 있고 05 관절 화면은 없습니다. 05는 시안의 문법(상태는 글로, 화면이 움직이지 않음)대로 M5-rig가 만들고 사진으로 보고합니다.
- **`plan`의 다른 모델 보기:** 계획 검사의 「다른 모델이 자세 그림을 봄」은 M4 동작 검토(`clip.py look`과 같은 길)를 그대로 씁니다. 실행기에 새 일을 더하지 않는다고 봅니다. 다르게 해야 하면 M5-tools가 알립니다.
