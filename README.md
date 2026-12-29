# aixel

**게임에 쓸 픽셀아트를 AI에게 부탁하고, 검사하고, 직접 고치는 데스크톱 앱입니다.**

<img src="docs/preview.webp" width="100%" alt="픽셀 편집 화면에서 나침반의 여덟 컷 움직임을 고치고 있습니다. 아래는 왼쪽부터 네 겹으로 나눈 숲 배경, 게임 UI 한 벌, 털모자를 쓴 물범의 앞뒤 그림입니다.">

## 왜 만들었나

AI가 그린 그림은 한 장으로는 그럴듯해도 바로 게임에 넣기 어렵습니다. 픽셀 크기가 들쭉날쭉하고, 팔레트에 없는 색이 섞이고, 컷마다 모습이 달라집니다. aixel은 그림을 만드는 과정을 단계로 나눠, 단계마다 결과를 검사하고 사람이 고친 뒤 확정하게 합니다.

## 할 수 있는 일

- **단계별 제작**: 디자인, 픽셀, 정리, 손질, 레이어 순서로 만들고, 확정한 판은 덮어쓰지 않습니다.
- **픽셀 편집기**: 팔레트, 레이어, 컷별 시간을 한 화면에서 다루고, AI가 바꾼 곳도 되돌릴 수 있습니다.
- **캐릭터 동작**: 색으로 나눈 몸 모형의 자세를 잡고, 그 자세를 보고 AI가 컷을 그립니다.
- **게임에 필요한 여러 종류**: 캐릭터, 아이템, 소품, 배경, 이펙트, 게임 UI, 타일셋, 벽 세트를 만듭니다.
- **게임으로 보내기**: 확정한 그림만 파일 묶음으로 내보냅니다.

## 함께 쓰는 앱

혼자서도 게임을 끝까지 만들 수 있도록 하는 일마다 앱을 나눴습니다. 앱끼리는 서로의 코드를 불러오지 않고, 정해 둔 형식의 파일로 결과를 주고받습니다.

| 앱 | 하는 일 |
|---|---|
| [game-planner](https://github.com/LeeLeeLeeee/game-planner) | 세계관부터 레벨까지 게임을 기획합니다 |
| **aixel** (이 앱) | 픽셀아트 캐릭터, 타일, 이펙트를 만듭니다 |
| [aixel-paint](https://github.com/LeeLeeLeeee/aixel-paint) | 매끈한 2D 캐릭터, 소품, 배경을 그립니다 |
| [aixel-3d](https://github.com/LeeLeeLeeee/aixel-3d) | 3D 모델을 움직여 2D 게임용 그림으로 뽑습니다 |
| [game-workbench](https://github.com/LeeLeeLeeee/game-workbench) | 그림을 받아 방과 스킬을 만들고 Godot에서 실행합니다 |
| [video-workbench](https://github.com/LeeLeeLeeee/video-workbench) | 게임 그림으로 짧은 영상을 만듭니다 |

## 실행

사용한 기술: Electron, React, TypeScript, three.js, Python(Pillow, NumPy)

```sh
npm install
npm run dev
```

시험 방법과 저장 형식 같은 자세한 내용은 [개발 문서](docs/development.md)에 있습니다.
