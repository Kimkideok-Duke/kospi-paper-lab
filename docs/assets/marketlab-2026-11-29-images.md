# 2026-11-29 개발기 이미지 제작 정보

- 용도: 개발기05의 제목 표지와 수집 오류 처리 설명. 대표 표지는 본문에 반복하지 않는다.
- 원본: `marketlab-2026-11-29-cover.svg`(1280×720), `marketlab-2026-11-29-collection-flow.svg`(1280×880).
- 배포: 같은 이름의 PNG, 각각2560×1440·2560×1760. Windows System.Drawing과 맑은 고딕으로2배 렌더링했다.
- 재현: `render-2026-11-29-diagram.ps1 -ImageName marketlab-2026-11-29-cover` 또는 `-ImageName marketlab-2026-11-29-collection-flow`.
- 제작 근거:5037787의 `server/local-research.mjs`, `web/research.js`, `test/local-research.test.mjs`. 정확한 설명을 위해 직접 작성한 코드 기반 도식이며 생성형 이미지 모델은 사용하지 않았다.
- 권리: 프로젝트용 자체 제작 자산, CC BY 4.0. 제3자 이미지·아이콘·로고나 글꼴 파일은 포함하지 않는다.
- 실제 시세·계좌·체결·성과 자료가 없으며 중단 보호의 구현을 설명한다. 실제 공급원 복구 완료나 백테스트 완료를 나타내지 않는다.
- 공개 확인: [Velog05편](https://velog.io/@kkd9013/marketlab-devlog-2026-11-29)을 전체 공개 발행했다. 본문에는 공개 저장소 PNG, 대표 표지에는 정식 Velog 업로드를 사용했다. 브라우저에서 각각2560×1760·2560×1440 로딩을 확인했고 인증 없는 글HTTP200 본문에도 두 이미지 주소가 포함됐다. 두 이미지 파일의 인증 없는 요청도 각각200이었다.
