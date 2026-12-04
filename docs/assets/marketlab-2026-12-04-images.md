# 2026-12-04 개발기 이미지 제작 정보

- 용도: 개발기09 대표 표지와 매수 목적별 관리/레버리지 공통 청산 경계 설명. 대표 표지는 본문에 반복하지 않는다.
- 원본: `marketlab-2026-12-04-cover.svg`(1280×720), `marketlab-2026-12-04-strategy-purpose.svg`(1280×980).
- 배포 PNG: 각각2560×1440·2560×1960. `render-2026-12-04-diagram.ps1`의 Windows System.Drawing으로 직접 렌더링한다.
- 제작: Codex가 최종 소스6e7badd와 당일8개 소스 변경 커밋을 근거로 문구·상자·선을 작성한 코드 기반 도식이다. 이미지 생성 모델은 사용하지 않았다. 외부 사진·아이콘·실제 계좌·가격·거래·성과 화면은 포함하지 않는다.
- 글꼴: Windows 맑은 고딕으로 렌더링하며 글꼴 파일은 배포하지 않는다.
- 근거: 반복 반등 진입4bf6e24·자산 범위c185ece·상승 방향성c905b37·레버리지 공통 제한d4d4db3 및 server/domestic-reversal.mjs, bearish-inverse.mjs, reversal-assets.mjs, leverage-intraday.mjs.
- 한계: 구현된 조건을 설명하며 최적 매개변수·수익 개선·당일 전량 체결을 입증하지 않는다. 반등의 기존 일별 청산 창은 진입 반복 변경과 구분한다.
- 소스·SVG·직접 제작한 PNG의 이용 조건은 저장소의 라이선스 및 고지를 따른다. 외부 이미지 라이선스는 적용되지 않는다.
- 제작/검수일: 2026-12-05(Asia/Seoul). 두 PNG를 로컬 이미지 뷰어로 확인했다. 표지의 날짜 잘림을 수정해 다시 렌더링했고 문구·대비·정렬을 검수했다. 공개 URL과 Velog 로딩은 발행 단계에서 별도 확인한다.
- 공개 주소: `https://raw.githubusercontent.com/Kimkideok-Duke/kospi-paper-lab/main/docs/assets/marketlab-2026-12-04-cover.png`, `https://raw.githubusercontent.com/Kimkideok-Duke/kospi-paper-lab/main/docs/assets/marketlab-2026-12-04-strategy-purpose.png`.
- 공개 검증: 두PNG가 인증 없는HTTP200·91,445/171,826바이트이고 로컬SHA-256과 일치했다. Velog09편은 대표 표지 정식 업로드와 본문 공개URL을 사용했으며 브라우저의 naturalWidth/Height 및 complete로2560×1440·2560×1960 정상 로딩을 확인했다. 인증 없는 글HTTP200에도 두 이미지 주소와 제목·본문이 확인됐다.
