// M12e: the drawing part of a prompt when agy draws. agy's image-generator keeps its pictures in agy's own
// conversation folder and agy has no shell here, so it only draws; the app copies the pictures, in the order they
// were finished, to out/candidate-1.png … (src/main/runner/agy.ts).

/** The steps an agy drawing run follows, after the request text. `references`: absolute PNG paths, in order.
 * `guideBackground`: a tile kind (material, tileset, wall set) whose guide asks for an opaque background (M44). */
export function agyDrawSteps(count: number, references: string[], guideBackground = false): string {
  return [
    `그리기(agy): image-generator 하위 에이전트로 ${guideBackground ? '지침의 바탕대로 그린' : '배경이 투명한'} PNG ${count}장을 그립니다.`,
    '- 부를 때마다 위의 요청 글 전체를 그대로 넘기고, 참조 PNG를 아래 순서대로 붙입니다.',
    '- 한 번에 하나씩 부르고, 앞 그림이 끝난 뒤 다음 그림을 부릅니다. 위에 번호(candidate-1, candidate-2 …)가 적혀 있으면 그 순서대로 그립니다. 앱이 끝난 순서대로 그 번호의 파일에 넣습니다.',
    '- 그림 파일을 옮기거나 복사하지 않고 셸 명령을 쓰지 않습니다. 앱이 가져갑니다.',
    '- 끝나면 그림마다 무엇을 그렸고 어디를 보면 되는지 한국어로 짧게 남깁니다. 막히면 어디서 왜 막혔는지 남깁니다.',
    references.length ? `참조 PNG\n${references.map((file) => `- ${file}`).join('\n')}` : '참조 PNG 없음: 요청 글만으로 그립니다.'
  ].join('\n')
}
