## 값 이펙트 파일 꼴

후보 하나는 JSON 파일 하나입니다. 시작 값 파일과 같은 꼴입니다.

```json
{
  "description": "이 후보가 무엇을 바꿨는지 한 줄",
  "seed": 0,
  "layers": [
    { "id": "layer-1", "style": "ring", "params": { "color": "#ffffff", "lifeMs": 220, "startRadius": 2, "endRadius": 14, "thickness": 1, "squash": 80 },
      "trigger": "inherit", "delayMs": 0, "follow": "world", "order": 0, "offsetX": 0, "offsetY": 0, "scale": 1 }
  ]
}
```

- `id`와 `name`은 쓰지 않아도 됩니다. 앱이 작업본 것을 둡니다.
- `description`에는 이 후보가 시작 값에서 무엇을 바꿨는지 사람이 읽을 한 줄을 씁니다(300자까지).
- 층 `id`는 영문 소문자로 시작하는 영문 소문자·숫자·- 이고, 층끼리 겹치지 않습니다.
- `style`은 「층 종류와 값 범위」에 적은 것만 씁니다. 이동 잔상(`trail`)은 게임에서 나오지 않아 쓰지 않습니다.
- 숫자는 범위 안의 정수로 씁니다. 범위 밖이면 그 후보는 쓰지 못합니다.
- 색은 `#rrggbb` 꼴입니다. 반짝임·파편(`sparks`)은 `colorSource: "fixed"`, `colors`에 색 1개 이상, `shape`는 `star` 또는 `square`.
- 투사체 몸통(`orb`)은 `color`, `core` 두 색, 투사체 꼬리(`streak`)는 `color` 한 색입니다.
- 층 공통 값:
  - `trigger`: 늘 `"inherit"`.
  - `delayMs`: 이 층이 시작하는 때(0–5000).
  - `follow`: `"world"`(제자리) 또는 `"anchor"`(붙은 곳을 따라감).
  - `order`: 음수면 캐릭터 뒤, 0 이상이면 앞. 큰 것이 위에 그려집니다.
  - `offsetX`, `offsetY`: 붙는 점에서 옮긴 칸(-64–64).
  - `scale`: 0.25–4.
- 선택 값:
  - `curves.size`, `curves.opacity`: 수명 비율 `t`(0–1)마다 `value`인 점 2–6개.
  - `colorRamp`: `t`(0–1)마다 `color`인 점 2–6개.

## 후보를 만드는 법

1. 시작 값 파일을 읽습니다.
2. 요청(과 다시 요청한 이유)에 맞게 서로 다른 방향으로 후보를 만듭니다. 세 후보가 비슷하면 사람이 고를 수 없습니다.
   - 예: 하나는 시작 값을 조금만 바꾸고, 하나는 크기와 시간을 크게 바꾸고, 하나는 층을 더하거나 뺍니다.
3. 보이는 층은 하나 이상 남깁니다. 층은 8개를 넘기지 않습니다.
4. 각 후보를 적은 경로에 씁니다. 다른 파일은 쓰지 않습니다.
5. 끝나면 후보마다 무엇이 다른지 한 줄씩 답합니다. 쓰지 못했으면 왜 막혔는지 답합니다.
