# 2027book — 밀알두레학교 2027 겨울 집중배움 수강신청

기존 Google Apps Script 웹앱(`2027독서캠프 수정작업중` v14)을 **Vercel(프론트엔드 + Node 서버리스 함수) + Supabase(DB·Auth)** 구조로 옮긴 버전입니다.
화면·기능(시간표, 선택수업 5개, `9광이반 시읽기` 규칙과 노란 배지, 미리보기/인쇄, 교사용 학생 조회·출석부·엑셀)은 v14와 같고, 로그인만 **밀알두레학교 Google 계정(@miraldure.com)** 으로 바뀌었습니다.

### 신청 규칙 (2026-12-23 변경)

- 선택수업 5개도 각 수업 정원 **16명**: 카드에 `남은 자리 N`을 표시하고, 다 차면 `마감`으로 표시하며 누르면 `정원이 마감되었습니다` 중앙 팝업(이미 고른 과목·다른 날 이미 고른 과목은 안내 문구로 구분)
- 독서 시간: 책읽기 + 성경읽기 + 시읽기를 합쳐 2주 동안 **13시간 이상** (1/25 4교시 고정 책읽기 1시간 포함), 신청일마다 1시간 이상(1/27 제외)
- 8소영승현반(`soyoung`): 최대 **7시간**, 8시간째는 화면 팝업으로 막고 서버에서도 거부
- 9광이반 시읽기(`bible_gwang`): 하루 1회, 2주 최대 4회
- 정원(2026-12-23 축소): 8소영승현반(`soyoung`) 20명, 책읽기·성경읽기·시읽기 105개 행은 정원 14명에서 신청 12명 이하인 85행을 **12명**으로, 13명이 찬 1행(`2027-01-28` 2교시 6 현주반)을 **13명**으로 마감, 이미 14명이 찬 19행은 **14명** 유지(신청 인원보다 작게는 줄이지 않음), 선택수업 16명, 마리오네뜨/마네(`mane`) 20명, 영화 50명. `6 현승반`(교실 `과학실`, `room_hyunseung`) 21개 행은 2026-12-21 삭제
- 영화(`movie`): 2주 동안 최대 **2회**, 하루 1회(3번째는 화면 팝업으로 막고 서버에서도 거부), 마네 2주 4회·하루 1회, 선택수업은 선택수업 날짜마다 서로 다른 1개(5개)

규칙 값은 `index.html`(`limitMsg`, `check`)과 `api/camp.js`(`validateSchedule`) 두 곳에 있으니 함께 고쳐야 합니다.

- 운영 주소: <https://2027book.vercel.app>
- Vercel 프로젝트: `js-park2/2027book` (projectId `prj_nYlekoAC3TO0LJtKtCP5rBnIbrNw`)
- Supabase: `2027book` 조직의 `miraldure-camp` (`gpuqtqdzdwqgdtsspvij`, 서울 리전)

## 구조

```
index.html            수강신청 화면 (정적 파일, v14 UI 그대로 + 로그인 화면)
api/camp.js           서버리스 API (Node, CommonJS)
data/roster.json      담임 반별 명단 (6현승·6현주·7소민·7은혜·8소영·8승현 6개 반, 이름·학년·반·담임만 — 개인정보 없음)
test/local-api-test.js  로컬 API 점검 스크립트
package.json
```

`data/roster.json` 은 「2026중등주소록 전체」의 6·7·8학년 6개 반 시트에서 이름·반만 추출한 정적 명단입니다(80명). 9학년 시트는 이번 수강신청 대상이 아니라 포함하지 않았습니다. 명단이 바뀌면 이 파일의 `students` 배열만 고치면 됩니다.

교사용 「담임 반별 학생 보기」는 담임 반 칩(`전체` + 6개 반)과 신청 상태 칩(`전체`/`최종 접수`/`작성 중`/`미신청`, 각 인원 표시)을 조합해 걸러 봅니다. 상태 칩을 누르면 그 상태만, 같은 칩을 다시 누르거나 `전체`를 누르면 모든 상태로 돌아옵니다. `선택 반 시간표 일괄 인쇄` 는 상태 필터와 관계없이 선택한 반의 최종 접수 학생을 인쇄합니다.

상단 헤더의 로고·제목(`#homeBtn`, `#me` 버튼 영역 제외)을 누르면 교사용 화면에서도 수강신청 첫 화면(첫 날짜 탭, 스크롤 최상단)으로 돌아옵니다.

### API (`POST /api/camp`)

| action | 설명 |
| --- | --- |
| `me` | 로그인 사용자 정보 + 수업 목록 + 잔여석 + 내 신청 내역 |
| `seats` | 잔여석만 새로고침 |
| `save` | 신청 저장/최종 제출 (`offeringIds`, `isFinal`) |
| `studentSchedules` | (교사) 학생 이름으로 최종 제출 시간표 조회 |
| `attendance` | (교사) 날짜·교시별 반 목록과 학생 명단 |
| `homeroomStudents` | (교사) 담임 반별 학생 전체 명단과 신청 상태(최종 접수/작성 중/미신청) |

`GET /api/camp` 는 브라우저가 쓰는 공개 설정(Supabase URL, publishable key, 일정)만 돌려줍니다.

### 보안

- 브라우저는 **publishable(anon) 키**로 Supabase Auth(Google OAuth)에 로그인하고 access token만 갖습니다.
- 모든 `/api/*` 요청은 서버에서 `auth/v1/user`로 토큰을 검증하고 **검증된 이메일**이 `@miraldure.com` 인지 확인합니다. 클라이언트가 이메일을 위조할 수 없습니다.
- DB 접근은 서버에서만, `SUPABASE_SERVICE_ROLE_KEY`로 합니다(브라우저에 노출되지 않음).
- 정원 초과 방지는 Supabase RPC `submit_camp_registration` 의 행 잠금(`FOR UPDATE`)이 담당합니다.

## 환경변수 (Vercel → Settings → Environment Variables)

| 이름 | 설명 |
| --- | --- |
| `SUPABASE_URL` | `https://gpuqtqdzdwqgdtsspvij.supabase.co` |
| `SUPABASE_ANON_KEY` | Supabase publishable key (`sb_publishable_...`, 공개 값) |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase secret key (`sb_secret_...`) — **절대 저장소에 커밋하지 말 것** |
| `TEACHER_EMAILS` | (선택) 교사용 화면을 쓸 이메일 목록, 쉼표 구분. 기본 `jungsik.park@miraldure.com` |
| `ALLOWED_EMAIL_DOMAINS` | (선택) 허용 도메인, 기본 `miraldure.com` |

## Google 로그인 설정 (이미 구성됨)

- Google Cloud 프로젝트 `miraldure-camp` → OAuth 동의화면: 앱 이름 `밀알두레 집중배움 수강신청`, 사용자 유형 **내부(Internal)**
- OAuth 클라이언트(웹) 승인된 리디렉션 URI: `https://gpuqtqdzdwqgdtsspvij.supabase.co/auth/v1/callback`
- Supabase → Authentication → Providers → Google: Client ID/Secret 입력 후 활성화
- Supabase → Authentication → URL Configuration: Site URL = Vercel 배포 주소, Redirect URLs 에 `https://<배포주소>/**` 추가

## 일정/규칙 바꾸기

- 일정·고정 일정·선택수업 기간: `api/camp.js` 상단 `DAY_CONFIG`, `FIXED_SCHEDULE`, `ELECTIVE_PERIOD_EXCEPTIONS`
- 화면의 고정 일정 표시·선택수업 목록: `index.html` 안 `FX`, `COURSES`
- 수업 데이터 자체(`camp_classes`)는 기존처럼 Apps Script에서 `rebuildScheduleAndSyncSupabase()` 를 실행해 시트 → Supabase로 밀어 넣습니다.

> 두 곳(서버 `DAY_CONFIG`, 화면 `FX`)을 함께 고쳐야 화면과 검증 규칙이 어긋나지 않습니다.

## 로컬 점검

```bash
export SUPABASE_SERVICE_ROLE_KEY=...   # secret key
node test/local-api-test.js            # 실제 Supabase에 붙어 읽기/검증 규칙 점검
```

`vercel dev` 로 띄우려면 Vercel CLI와 위 환경변수가 필요합니다.

## 참고

- Apps Script v14 원본 백업: `downloads/2027독서캠프 수정작업중-14.json` (Code.gs / Supabase.gs / Index.html)
- 이전 테스트 코드는 `legacy-test` 브랜치에 보존
- 배포: GitHub `main` 브랜치에 푸시하면 Vercel(`js-park2/2027book`)이 자동으로 Production 배포합니다. (2026-12-12 Git 연동)
