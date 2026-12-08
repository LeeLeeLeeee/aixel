# M9 장면 시험 자료

두 GLB는 텍스처를 파일 안에 담고 있으므로 시험 중에 원본을 다시 내려받을 필요가 없습니다.

| 파일 | 출처와 라이선스 | SHA-256 |
|---|---|---|
| `Fox.glb` | Khronos glTF Sample Assets의 [원본 GLB](https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/Fox/glTF-Binary/Fox.glb). 모델 PixelMannen CC0, 리그와 동작 tomkranis 및 glTF 변환 AsoboStudio·scurest CC BY 4.0. [원본 라이선스](Fox-LICENSE.md) | `d97044e701822bac5a62696459b27d7b375aada5de8574ed4362edbba94771f7` |
| `Kenney-character-a.glb` | Kenney [Blocky Characters 2.0](https://kenney.nl/assets/blocky-characters)의 `character-a.glb`에 동봉된 텍스처를 넣었습니다. [원본 라이선스](Kenney-LICENSE.txt) | `4ca29c21ed70498536f4f2cc65deb5badfcd5af9edd895cff560d4a44541c142` |

Kenney [공식 ZIP](https://kenney.nl/media/pages/assets/blocky-characters/8369c0cf30-1749547469/kenney_blocky-characters_20.zip)의 SHA-256은 `5e123859aa0c1598342b600c6db197024a1d63eb9ec531398b310725f589887e`입니다. ZIP의 `Models/GLB format/`에서 가져온 두 파일의 SHA-256은 다음과 같습니다.

| 원본 | SHA-256 |
|---|---|
| `character-a.glb` | `8ee5dae167ec589863f6bba222467eb90ace8be357a4c5abfcab289290181616` |
| `Textures/texture-a.png` | `257e944c582ce7cda206fbd8ceb717be648f9721756baf377a36478c11c0059a` |

```sh
python3 tests/fixtures/m9-3d/embed-kenney.py kenney_blocky-characters_20.zip /tmp/Kenney-character-a.glb
cmp /tmp/Kenney-character-a.glb tests/fixtures/m9-3d/Kenney-character-a.glb
```

탑다운 시험은 Kenney의 정면 `s`를 고릅니다. 쿼터뷰 시험은 Fox의 기준 방향 `se`를 씁니다. 두 모델의 배율과 기본 카메라는 가져올 때 GLB 위치 범위에서 정합니다. Fox의 정지는 `Survey`, 동작은 `Walk`의 시각을 고릅니다. Fox를 받는 픽셀 캐릭터에는 네발짐승 뼈대를 고릅니다. 그림 검토에서 볼 특징은 [M9 약속 8절](../../../docs/contracts/m9-3d.md#8-시험-자료와-구현-조각)을 따릅니다.
