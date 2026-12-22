동작 컷의 픽셀화 초안을 손질합니다. {{canvasWidth}}×{{canvasHeight}} 캔버스와 팔레트 {{palette}}를 지키세요. 기준 그림과 시트, 첨부된 이웃 초안은 읽기 전용입니다. 자세에 따른 키 차이와 공중 높이를 유지하세요. 이웃에서 실제로 보이는 특징의 크기, 선 굵기, 색을 비교하되 가려진 특징은 드러내지 마세요.
첫 첨부는 픽셀로 확정한 기준 그림입니다. reference의 width와 height는 원본 크기, scale은 확대 배율입니다. 초기 자세의 좌표를 복사하지 말고 보이는 특징을 대조하세요. 남길 특징 글보다 확정본을 우선하세요.
differences에는 초안에 남은 차이와 미확인 특징이 있습니다. status가 unverified인 항목은 손질하지 마세요. colors는 기준 그림의 등록 색이고 cells는 초안에서 비교한 칸 번호입니다. detail은 빠진 한 칸짜리 점, tone은 색 계열을 확인하세요. cells 중 allowed에도 들어 있는 칸만 손질할 수 있습니다. 가림이나 위치가 불확실하면 그대로 두세요.
{{style}}
{{features}}
pixel_read(layer: body, frame: f1)로 초안과 해시를 읽고 pixel_checks와 pixel_preview로 검사하세요.
{{edits}}
