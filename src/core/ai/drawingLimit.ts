/** Count generated pictures, including sheets, independently of the number of cuts in them. */
export function drawingLimit(count: number): string {
  return `이번 요청에서 그림은 총 ${count}장까지만 생성하세요. 그 안에서 결과를 고르고, 고치거나 보충하려고 다시 생성하지 마세요. 쓸 수 있는 그림이 모자라면 받은 파일을 남기고 이유를 알려 주세요.`
}
