# 2026-12-02 개발기 이미지 제작 정보

- 용도: 개발기07 대표 표지와 과거 분봉 수집의 중복 대기 제거 설명. 표지는 본문에 반복하지 않는다.
- 원본: `marketlab-2026-12-02-cover.svg`(1280×720), `marketlab-2026-12-02-collection-flow.svg`(1280×860).
- 배포: 같은 이름의 PNG, 2560×1440·2560×1720. Windows System.Drawing과 맑은 고딕으로 2배 렌더링했고 두 PNG의 글자·여백·연결선과 잘림 여부를 로컬 이미지로 시각 점검했다.
- 재현: `render-2026-12-02-diagram.ps1 -ImageName marketlab-2026-12-02-cover` 또는 `-ImageName marketlab-2026-12-02-collection-flow`.
- 제작 근거: 소스7ff962d의 `server/local-research.mjs`, `server/market-transport.mjs`, `test/local-research.test.mjs`; 표지는 12월2일 변경 기록과 세션·동적 전략 구현을 요약한다.
- 직접 작성한 코드 기반 도식이며 생성형 이미지 모델을 사용하지 않았다. 도형 길이는 대기 시간이나 성과 비율이 아니다. 파일 저장 순서는 과거 분봉 수집 경로를 설명하며 다른 차트 조회가 같은 파일을 쓴다는 뜻이 아니다.
- 권리: 프로젝트 자체 제작 자산, CC BY4.0. 제3자 이미지·로고·아이콘과 글꼴 파일은 포함하지 않는다.
- 실제 개인 계좌·거래·가격·평가자산·성과 자료를 포함하지 않는다. 전략 수익 개선이나 백테스트 완료를 나타내지 않는다.
- 공개 확인(2026-12-03): [Velog07편](https://velog.io/@kkd9013/marketlab-devlog-2026-12-02)을 전체 공개로 발행했다. 대표 표지는 정식 Velog 업로드([공개 PNG](https://velog.velcdn.com/images/kkd9013/post/72790c82-f490-4818-81ad-e7b798f9f1ed/image.png)), 본문 도식은 공개 저장소 PNG를 사용했다. 브라우저에서 각각2560×1440·2560×1720 로딩을 확인했고, 인증 없는 글HTTP200에도 두 이미지 주소가 있었다. 두 이미지 파일의 인증 없는 HTTP200·100,469/142,845바이트 및 로컬 자산과 SHA-256 일치를 확인했다.
