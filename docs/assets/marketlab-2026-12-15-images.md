# 2026-12-15 개발기 이미지 제작·게시 정보

- 용도: 개발기16편의 대표 표지와 진입/청산 적용 범위 설명도.
- 제작: Codex가 실제 소스7f1f799·fa535cf와 관련 정책 문서를 대조해 직접 작성한 SVG. 외부 이미지·개인 화면·계좌·시세·성과 데이터는 사용하지 않았다.
- 파일: `marketlab-2026-12-15-cover.svg/png`(1280×720/2560×1440), `marketlab-2026-12-15-flow.svg/png`(1280×1090/2560×2180).
- 제작 방식: `render-2026-12-15-diagram.ps1`로 SVG의 텍스트·도형을 Windows GDI+와 맑은 고딕으로2배 렌더링. 기존 프로젝트용 렌더러를 이 글의 파일명에 맞춰 사용했다.
- 출처/이용 조건: 프로젝트 자체 제작 문서 자산. 외부 이미지 출처나 별도 외부 라이선스는 없다. 생성형 이미지 모델을 사용한 사진·그림이 아니며 실제 구현을 설명하는 코드 기반 도식이다.
- 확인: 두 PNG를 직접 열어 한글·도형·범위 구분·잘림 없는 배치를 확인했다. 표지는 본문에 반복 삽입하지 않고 대표 이미지용으로 보존한다.
- 표지 공개 원본: https://raw.githubusercontent.com/Kimkideok-Duke/kospi-paper-lab/main/docs/assets/marketlab-2026-12-15-cover.png
- 본문 공개 원본: https://raw.githubusercontent.com/Kimkideok-Duke/kospi-paper-lab/main/docs/assets/marketlab-2026-12-15-flow.png
- 게시 상태: GitHub 원문/이미지 보존 후 Velog 재연결 대기. 정식 UI에서 대표 이미지·본문 도식 로딩을 아직 확인하지 못했다. 재연결 후 기존 개발기 시리즈의 순서·동일 날짜 중복·계정·고정 주소를 먼저 확인한다.
- 공개 원본 확인:42cfd4c 일반 push 후 원고·표지PNG·본문PNG가 인증 없는HTTP200이며 본문 정규화/이미지SHA-256 대조로 로컬과 일치했다. 예정Velog주소는HTTP404다.
- 예정 주소: https://velog.io/@kkd9013/marketlab-devlog-2026-12-15 (미발행).
- 예정 소개(150자 이내): 추세 지속 진입을 추가하고 실제 비용·체결가를 맞췄다. 완료봉 청산은 국내 일반주식에만 적용하고 인버스·미국은 관측으로 남겼다. 관련72개 검사와 부진한 비교 결과도 함께 기록한다.
- 예정 태그: 개발일지, 자동매매, 백테스트, JavaScript.
