# 개발자 인수인계 문서

UGENECELL 재고관리 시스템을 **처음 넘겨받는 개발자**를 위한 문서입니다.
이 시스템은 한 사람이 Claude Code(AI 코딩 도구)와 함께 만들었고, 그 사람이 없어도 유지 보수할 수 있도록 여기에 구조·절차·함정·결정 이유를 적습니다.

- 운영자(관리자)용 설명은 [`admin-guide.html`](../admin-guide.html), 구조와 보안의 큰 그림은 [`overview.html`](../overview.html), 설치·운영 절차는 [`README.md`](../README.md)에 있습니다.
- **계정 · 권한 · 비밀 값의 위치, 퇴사 시 체크리스트, 보안 평가 상세**는 공개 저장소에 두지 않고 비공개 저장소 `Ugenecell/inventory-backup` 의 `HANDOVER.md` 에 있습니다. 이 문서와 함께 꼭 읽으세요.
- 이 문서에는 비밀 값(비밀번호, 접속 주소, 암호)이 없습니다. 앞으로도 넣지 마세요.

## 0. 처음 30분에 할 일

1. 이 문서의 1~5장을 읽습니다.
2. 저장소를 받아 `npm ci` → `npm test` 가 전부 통과하는지 봅니다(약 1~2분).
3. 로컬에서 체험 모드로 사이트를 띄워 메뉴를 한 번씩 눌러 봅니다(4장).
4. `supabase/schema.sql` 의 맨 위 주석과 표 정의(처음 300줄), `js/app.js`, `js/pages/stock.js` 를 훑어봅니다.
5. 비공개 저장소의 `HANDOVER.md` 에서 어떤 계정으로 무엇에 접근하는지 확인합니다.

## 1. 한눈에 보기

| 무엇 | 어디 | 비고 |
|---|---|---|
| 사이트 | https://ugenecell-inventory.github.io/ugenecell-inventory/ | GitHub Pages, `main` 에 올리면 1~2분 뒤 반영 |
| 사이트 코드 | 공개 저장소 `ugenecell-inventory/ugenecell-inventory` | 이 저장소. 비밀 값 없음 |
| DB · 로그인 | Supabase 프로젝트 (주소는 `js/config.js`) | 무료 플랜. 표 · 권한 · 업무 규칙은 전부 `supabase/schema.sql` |
| 백업 · 복원 | 비공개 저장소 `Ugenecell/inventory-backup` | 매일 새벽 자동. DB 접속 주소와 백업 암호는 이 저장소 Secrets 에만 있음 |
| 자동 작업 | 이 저장소 Actions: `Tests`(올릴 때 테스트), `Supabase keep-alive`(3일마다, 일시정지 방지) | |

사용자는 약 10명, 한국어 전용, PC · 태블릿 · 휴대폰에서 씁니다.

## 2. 구조와 다섯 가지 원칙

```
브라우저 ──(정적 파일)── GitHub Pages
   │
   └──(로그인 + 정해진 DB 함수 호출)── Supabase (PostgreSQL)
                                          ▲
                비공개 저장소의 Actions ──┘ 매일 덤프 → 검증 → 암호화 보관
```

- 화면은 **빌드 과정이 없는** 순수 HTML/CSS/JavaScript(ES 모듈)입니다. 프레임워크, 번들러, 타입스크립트가 없습니다. 파일을 고쳐 올리면 그대로 사이트가 됩니다.
- 화면은 DB 표를 직접 읽거나 쓰지 않고, **DB 함수(RPC)만** 부릅니다. `store.api.rpc('함수이름', {...})`.

지키고 있는 원칙입니다. 고칠 때도 지켜 주세요.

1. **업무 규칙은 DB 에 둔다.** 수량 계산, 권한, Cat# 규칙, 단위 환산은 `schema.sql` 의 함수 안에 있습니다. 화면은 보여 주고 입력받는 역할만 합니다. 규칙을 화면에만 넣으면 엑셀 · 다른 화면에서 어긋납니다.
2. **표는 잠겨 있다.** 모든 표에 RLS 를 켜고 정책을 만들지 않았습니다(직접 접근 전부 거부). 함수는 기본 차단이고, 앱이 쓰는 것만 `schema.sql` 끝의 허용 목록에 있습니다.
3. **기록은 고치거나 지우지 않는다.** 입출고(`transactions`), 주문 이력, 실사, 변경 이력은 수정 · 삭제가 트리거로 막혀 있습니다. 정정은 새 기록으로 합니다.
4. **재고는 기록의 합계다.** 수량을 직접 쓰는 길이 없고, 모든 변경은 "기록 추가 + 재고 증감"이 한 트랜잭션입니다. `ledger_check()` 가 기록을 다시 합산해 재고와 맞는지 검증합니다.
5. **`schema.sql` 은 몇 번을 실행해도 안전하다.** 운영 DB 갱신은 관리자가 이 파일 전체를 SQL Editor 에서 다시 실행하는 방식입니다. 자료는 유지됩니다.

## 3. 폴더와 파일

```
index.html              진입점 (js/app.js 를 불러옴)
guide.html              사용자용 사용 방법
admin-guide.html        관리자용 상세 매뉴얼
overview.html           구조 · 보안 모식도 (비개발자용)
404.html                없는 주소로 들어왔을 때의 안내 (GitHub Pages 가 자동으로 보여 줌. /equipment 처럼 # 없이 메뉴 이름을 붙인 주소는 올바른 주소로 넘김)
css/style.css           스타일 전부 (라이트/다크 자동)
js/app.js               시작, 로그인 · 가입 · 비밀번호, 메뉴와 화면 전환, 버전 알림 띠
js/backend.js           Supabase 연결 / 체험 모드(브라우저 안 PostgreSQL) 연결
js/config.js            Supabase 주소와 공개용 키, 회사명
js/ui.js                공통 도우미: store, 숫자 · 날짜 표시, 창(modal), 알림(toast), 위치 · 분류 · 상태 목록
js/equipment.js         장비: 상태 목록, 상세 창, 이동 · 반출 · 수리 창, 등록 양식, QR 스캔 (목록 화면은 js/pages/equipment.js)
js/equipment-count.js   장비 실사 (실사 메뉴의 "장비 실사" 탭. js/pages/count.js 가 탭을 나눠 불러옴)
js/equipment-excel.js   장비 엑셀: 양식, 올리기 미리보기, 장비 목록 · 라벨용 코드 내려받기
js/actions.js           재고 줄의 작업(출고 · 이동 · 소분 · 상태 변경 · 실사 조정 · 폐기 · Lot 수정), 제품 등록 창, FEFO
js/picker.js            제품 검색 선택기 (초성 검색)
js/scanner.js, lookup.js, barcode-register.js   바코드 스캔 · 제품 정보 조회 · 바코드로 제품 등록
js/xlsx.js, exports.js  엑셀 만들기 · 내보내기
js/icons.js             아이콘 (SVG)
js/login-id.js          아이디 → 내부 이메일, 짧은 비밀번호 처리
js/version.js           버전 (도구가 만듦, 직접 고치지 않음)
js/version-check.js     버전 알림을 띄울지 판단
js/pages/*.js           메뉴 화면 하나당 파일 하나 (dashboard, stock, receive, products, count, history, orders, equipment, alerts, board, excel, admin)
supabase/schema.sql     DB 전체: 표, 권한, 함수 (약 2,600줄, 함수 110여 개)
supabase/maintenance/reset-inventory.sql   재고 자료 초기화 (1회용, 평소에는 쓰지 않음)
tests/                  시나리오 테스트 (node --test)
tools/stamp.mjs         버전 도장 (npm test 앞에 자동 실행)
version.json            사이트에 올라가 있는 버전 (도구가 만듦)
.github/workflows/      test.yml(자동 테스트), keepalive.yml(일시정지 방지)
docs/HANDOVER.md        이 문서
```

`schema.sql` 안의 순서: 표 정의 → 내부 도우미(`_` 로 시작) → 조회 → 재고 변경 → 주문 → 경고 → 엑셀 일괄등록 → 관리자 기능 → 제품 합치기 → 비밀번호 → Lot 추적 → 실사 → 분류 → 장비 → 자동 유지 → 실행 권한(허용 목록).
구역마다 `-- ---------- 제목 ----------` 주석이 있어 검색으로 찾습니다.

## 4. 개발 환경

필요한 것: Node.js 22 이상, git, 웹 브라우저. (정적 서버로 Python 을 쓰지만 다른 것이어도 됩니다)

```
git clone https://github.com/ugenecell-inventory/ugenecell-inventory.git
cd ugenecell-inventory
npm ci
npm test
python -m http.server 5500
```

- 브라우저에서 `http://localhost:5500/?demo` 를 엽니다. **`?demo` 가 붙으면 체험 모드**입니다: 브라우저 안의 PostgreSQL(PGlite)에 같은 `schema.sql` 을 올려 동작하고, 회사 DB 에는 닿지 않습니다. 체험 계정은 로그인 화면에 표시됩니다.
- `?demo` 없이 열면 `js/config.js` 의 **운영 DB** 에 연결됩니다. 개발 중에는 반드시 `?demo` 로 엽니다.
- 체험 모드의 자료는 그 브라우저에만 저장됩니다. 화면 위 "체험 데이터 초기화"로 처음 상태로 돌립니다.
- 브라우저가 예전 파일을 붙들고 있으면 강력 새로고침(Ctrl+F5)을 합니다.

커밋은 회사 계정 명의로 합니다(개인 이름 · 메일을 저장소 이력에 남기지 않기 위함). 기존 커밋의 작성자 정보와 같은 값으로 `git config user.name` / `user.email` 을 이 저장소에만 설정하세요.

## 5. 고치고 올리는 절차

1. 코드를 고칩니다.
2. 체험 모드(`?demo`)에서 직접 눌러 확인합니다.
3. `npm test` 를 실행합니다. 전부 통과해야 합니다.
   - 이때 **버전 도장**이 자동으로 찍힙니다(6장). `version.json`, `js/version.js`, 경우에 따라 `supabase/schema.sql` 의 버전 줄이 바뀝니다.
4. 바뀐 파일을 **버전 파일까지 함께** 커밋하고 `main` 에 올립니다.
5. 1~2분 뒤 사이트에 반영됩니다. 열려 있던 화면에는 "새 버전으로 새로고침" 띠가 뜹니다.
6. `schema.sql` 이 바뀌었으면 **관리자에게 DB 갱신을 요청**합니다. 관리자 화면에 "DB 갱신이 필요합니다" 띠가 뜨고, 관리 > 시스템에서 `schema.sql` 을 복사해 Supabase SQL Editor 에서 실행합니다.
7. 올린 뒤 Actions 의 `Tests` 가 초록색인지 봅니다.

알아둘 점:
- **시험용 사이트가 없습니다.** `main` 에 올리면 바로 운영입니다. 체험 모드와 테스트가 안전장치의 전부입니다.
- **자동 테스트는 배포를 막지 않습니다.** 실패해도 사이트는 이미 바뀌어 있습니다. 실패 메일을 받으면 바로 고치거나 되돌립니다(`git revert`).
- **DB 갱신 전까지는 사이트(새 코드)와 DB(옛 구조)가 어긋납니다.** 새 코드는 옛 DB 에서도 기존 기능이 깨지지 않게 만듭니다. 예: 새 DB 함수를 부르는 곳은 실패해도 화면이 죽지 않게 하고, 옛 DB 에서 필요한 동작은 `store.schemaVersion` 을 보고 남겨 둡니다(`js/pages/receive.js` 의 자동 코드 처리 참고).

## 6. 버전 체계

`tools/stamp.mjs` 가 관리합니다. 직접 숫자를 고치지 않습니다.

| 값 | 어디 | 언제 바뀌나 | 쓰임 |
|---|---|---|---|
| 사이트 버전 (`APP_VERSION`) | `js/version.js`, `version.json` | HTML · `js/` · `css/` 내용이 바뀌면 (내용의 지문) | 열린 화면의 코드가 최신이 아니면 "새 버전으로 새로고침" 띠 |
| DB 버전 (`SCHEMA_VERSION`) | `schema.sql` 의 `_schema_version()`, `js/version.js` | `schema.sql` 내용이 바뀌면 +1 (주석 · 빈 줄만 바뀌면 그대로) | DB 가 사이트보다 낮으면 "DB 갱신이 필요합니다" 띠 |

- `npm test` 가 앞에서 도장을 찍고, 테스트 하나가 "버전 파일이 현재 내용과 맞는지"를 검사합니다. Actions 의 `Tests` 도 같은 검사를 합니다.
- 새 HTML 페이지를 만들면 `tools/stamp.mjs` 의 `PAGES` 에 추가합니다.
- "새 버전으로 새로고침" 버튼은 `version.json` 의 파일 목록을 캐시 없이 다시 받은 뒤 새로고침합니다(`js/app.js` 의 `reloadFresh`).

## 7. DB 를 고칠 때의 규칙

`schema.sql` 은 **빈 DB 에서도, 운영 중인 DB 에서도** 같은 파일로 실행됩니다. 그래서:

- 표는 `create table if not exists`, 칸 추가는 `alter table ... add column if not exists`, 함수는 `create or replace function`.
- 제약을 바꿀 때는 `drop constraint if exists` → (기존 자료 `update`) → `add constraint`. 예: 관리상태 통합(`lots_status_check`).
- **기존 자료를 바꿔야 하면 그 `update` 문도 파일에 넣습니다.** 여러 번 실행돼도 결과가 같아야 합니다. 예: `update ... where kind is null`.
- 새 표에는 `alter table ... enable row level security;` 를 꼭 넣습니다(정책은 만들지 않음).
- 함수는 `security definer set search_path = public` 으로 만들고, 첫 줄에서 `public._me()`(로그인 · 승인 확인) 또는 `public._require_admin()` 을 부릅니다.
- **앱이 부르는 새 함수는 파일 끝의 허용 목록(`api text[]`)에 추가합니다.** 빠뜨리면 운영에서 "permission denied" 가 납니다. 테스트(`권한: 앱이 쓰는 함수만 허용`)가 `js/` 에서 `rpc('이름'` 을 찾아 빠진 것을 잡습니다.
- 화면이 부르지 않는 내부 함수는 이름을 `_` 로 시작합니다. 허용 목록에 넣지 않습니다.
- 여러 값을 받는 인자는 배열 타입이 아니라 **`jsonb`** 로 받습니다(Supabase · 체험 모드 · 테스트가 모두 같은 방식으로 넘길 수 있도록).
- 날짜는 한국 기준입니다. "오늘"은 `public._today()`, 날짜 범위는 `public._day_start()` 를 씁니다(DB 는 UTC).
- 수량을 바꾸는 함수는 재고단위(Lot) 행을 먼저 잠급니다(`for update`). 기존 함수의 순서를 따르세요.
- **새 표를 만들면 `supabase/maintenance/reset-inventory.sql` 의 지울 표 · 남길 표 목록도 고칩니다.** 테스트가 초기화 SQL 을 실제로 돌려 검증합니다.
- 관리상태 목록, 보관위치 종류 목록은 **DB 와 화면 두 곳**에 있습니다(`schema.sql` 과 `js/ui.js`). 테스트가 둘이 같은지 확인합니다.

핵심 표의 관계(개념):

```
products (제품: 회사 + Cat# 로 구분, 기본 단위)
 └ lots (재고단위: Lot · 유효기간 · 관리상태 · 단위 · factor 가 다르면 별도)
    └ stock (위치별 수량)
transactions (입출고 기록, 불변)   orders / order_events (주문과 이력)
stocktakes / stocktake_items (실사)   audit_log (변경 이력)   locations / categories / profiles / settings
equipment (장비: 한 대 = 한 줄, code = QR 값)  └ equipment_events (이동 · 반출 · 수리 이력, 불변)
equipment_counts └ equipment_count_items (장비 실사 기록, 불변)
board_requests └ board_comments (댓글·상태 변경 기록, 불변) · board_votes (나도 필요함) · board_hidden_comments (관리자가 가린 댓글)
board_notices (공지·변경 내역) └ board_notice_reads (사용자별 읽음)
```

- `lots.factor`: "제품 기본 단위 1 = 이 단위 몇 개". 제품 총 재고 = Σ(수량 ÷ factor). 소분과 엑셀의 `box > 10 pkg` 가 이 값을 씁니다.
- 합쳐진 제품은 `products.merged_into` 로 남긴 제품을 가리킵니다. 제품을 찾는 곳은 `_resolve_product()` 를 거칩니다.
- **장비는 재고 구조와 섞지 않습니다.** `equipment` 는 `locations` 만 함께 씁니다(`location_id` 는 비울 수 있고, `linked_location_id` 는 "이 장비가 곧 이 보관위치"). 상태(`status`)와 소재(`whereabouts`)는 따로 움직이고, 바꾸는 길은 `equipment_action()` 하나입니다. QR 라벨은 사이트가 만들지 않고, 읽은 값을 `code` 와 맞춰 봅니다(`find_equipment`). 코드가 제품 바코드 · Cat# 와 겹치지 않게 `_equipment_code()` 가 막습니다. 여러 대를 한 번에 바꾸는 길은 `update_equipment_bulk()` 하나이고, 위치 · 상태는 그 안에서 `equipment_action()` 을 그대로 불러 규칙과 이력이 한 대씩 할 때와 같습니다(줄마다 따로 처리, 안 된 줄은 사유와 함께 돌려줌). 장비 실사(`submit_equipment_count`)는 수량이 아니라 "있는지"를 기록하고, 못 찾은 장비에 `check_needed` 를 켭니다(다시 확인 · 이동 · 반입하면 꺼짐). 장비 상태 목록은 DB(`_equipment_statuses`)와 화면(`js/equipment.js` 의 `EQ_STATUSES`) 두 곳에 있고 테스트가 같은지 봅니다.

## 8. 화면을 고칠 때의 규칙

- 메뉴 화면은 `js/pages/이름.js` 에서 `export async function render(root)` 하나를 내보냅니다. `js/app.js` 의 `ROUTES` 에 등록합니다.
- HTML 은 템플릿 문자열로 만듭니다. **사용자가 입력한 값은 반드시 `esc()` 로 감쌉니다.** 빠뜨리면 화면이 깨지거나 보안 문제가 됩니다.
- 서버 호출은 `store.api.rpc('이름', { 인자 })`. 오류는 `Error` 로 던져지므로 `try/catch` 후 `toast(err.message, 'error')`.
- 입력 창은 `modal({ title, body, onSubmit })`. `onSubmit` 이 `false` 를 돌려주면 창이 닫히지 않습니다.
- 응답을 기다리는 사이 사용자가 다른 메뉴로 갈 수 있습니다. 응답 뒤 화면을 그리기 전에 `if (!root.isConnected) return;` 을 둡니다.
- 표의 "수량 단위"는 `qtyUnit(qty, unit)` 으로 그립니다(숫자 끝 정렬).
- `<label>` 안에 제목 글자와 꾸밈 요소(`<small>` 등)가 함께 있으면 제목 전체를 `<span>` 하나로 감쌉니다. 안 그러면 입력칸이 밀립니다. 테스트(`tests/ui.test.mjs`)가 잡습니다.
- 같은 규칙이 여러 화면에 있으면 **한 번에 전부** 고칩니다. 과거에 "Cat# 없이 등록"을 입고 → 주문 → 엑셀 순으로 따로 고치다 빠진 화면이 생겼습니다. 가능하면 규칙을 DB 함수로 옮깁니다.
- 오류 문구는 **무엇과 충돌하는지, 어디서 고치는지**를 적습니다. 예: 몇 행과 단위가 다른지, 관리 > 분류에서 추가하라는 안내.

## 9. 테스트

`npm test` (= `node --test tests/*.test.mjs`). 실제 `schema.sql` 을 PGlite(PostgreSQL 을 WebAssembly 로 돌리는 것)에 올리고, Supabase 와 같은 방식으로 함수를 불러 검증합니다. `schema.sql` 을 **두 번 실행**해 재실행 안전성도 같이 봅니다.

| 파일 | 내용 |
|---|---|
| `inventory.test.mjs` | 입고 · 출고 · 소분 · 상태 · FEFO · 실사 · 주문 · 엑셀 · Cat# 규칙 · 제품 합치기 · 초기화 SQL · 위치 종류 · 권한 |
| `export.test.mjs` | 엑셀 양식 · 내보내기 파일, 엑셀 미리보기 판단(단위 섞임 등) |
| `equipment.test.mjs` | 장비: 코드 규칙, 권한, 이동 · 반출 · 수리 · 폐기, 보관위치 연동, 엑셀 일괄등록 (장비 엑셀 파일과 목록 판단은 `export.test.mjs`) |
| `review-fixes.test.mjs`, `stocktake-orders.test.mjs` | 과거에 발견한 문제의 재발 방지 |
| `ui.test.mjs` | 화면 코드의 정적 검사(라벨 규칙), 수량 표시 |
| `login-id.test.mjs`, `picker.test.mjs`, `barcode.test.mjs`, `lookup.test.mjs`, `migration.test.mjs` | 아이디 · 비밀번호 변환, 검색, 바코드, 예전 자료 변환 |
| `concurrency.mjs` | 동시성 테스트. 실제 PostgreSQL 이 필요해 평소에는 돌리지 않음(`npm run test:concurrency`) |

`migration.test.mjs` 는 예전(연습 단계) `schema.sql` 을 git 이력에서 꺼내 쓰는데, 회사 저장소에는 그 이력이 없어 **건너뜀(skip)** 으로 표시됩니다. 그래서 Actions 에서는 106개 중 105개 통과 · 1개 건너뜀이 정상입니다.

새 테스트는 `tests/helpers.mjs` 의 `setupDb()` 로 시작합니다. `t.rpc(이름, 인자)`, `t.as('admin' | 'member' | 'pending')`, `t.product(...)`, `t.loc('상위 > 하위')`, `t.total(제품)`, `t.ledgerOk()` 를 씁니다. **기능을 고치면 테스트를 같이 고치거나 추가합니다.**

올릴 때는 GitHub Actions 의 `Tests` 가 같은 테스트를 자동으로 돌립니다(`.github/workflows/test.yml`).

## 10. 자주 하는 작업

**화면 문구만 고치기**: 해당 `js/pages/*.js` 수정 → 체험 모드 확인 → `npm test` → 커밋. DB 갱신 불필요.

**DB 함수 추가**: `schema.sql` 에 함수 작성 → 허용 목록에 이름 추가 → 화면에서 `rpc` 호출 → 테스트 추가 → `npm test`(DB 버전이 자동으로 +1) → 커밋 → 관리자에게 DB 갱신 요청.

**표에 칸 추가**: `alter table ... add column if not exists` → 필요하면 기존 행을 채우는 `update` → 그 칸을 돌려주는 조회 함수 수정 → 화면 수정 → 테스트.

**관리상태 · 위치 종류 추가/삭제**: `schema.sql`(제약 또는 목록 함수, 기존 자료 변환)과 `js/ui.js`(`STATUSES`, `LOCATION_KINDS`, 아이콘은 `js/icons.js`) 양쪽을 고칩니다. 엑셀 양식 · 사용 방법 문서에도 목록이 있습니다.

**엑셀 열 추가**: `js/pages/excel.js` 의 `COLUMNS`(열 이름 ↔ 내부 이름), 양식 생성, `validate`, DB 의 `import_rows`.

**새 메뉴**: `js/pages/새이름.js` 작성(`render(root)`) → `js/app.js` 의 `ROUTES` 에 추가 → 아이콘은 `js/icons.js`.

**외부 라이브러리 버전 올리기**: 주소에 버전이 박혀 있습니다(`js/backend.js`, `js/ui.js`, `js/xlsx.js`, `js/scanner.js`, `index.html`). 테스트용은 `package.json`. 체험 모드와 엑셀 기능을 직접 확인합니다.

**Supabase 프로젝트를 바꾸기 / 복원 후 연결**: `js/config.js` 의 주소와 공개용 키만 바꿉니다. 새 프로젝트에는 `schema.sql` 을 먼저 실행합니다. 절차는 README 와 비공개 저장소 README.

**첫 관리자 지정**: 가입 후 SQL Editor 에서 `update public.profiles set role = 'admin', active = true where email = '<아이디>@ugenecell.invalid';`

## 11. 알려진 함정

- **아이디는 내부적으로 이메일이다.** `kimsj` → `kimsj@ugenecell.invalid`. Supabase 의 메일 인증(Confirm email)은 꺼져 있어야 합니다. 비밀번호 재설정 메일은 쓸 수 없고, 관리자가 임시 비밀번호를 발급합니다.
- **짧은 비밀번호**: 화면은 4자 이상을 받고 6자 미만이면 고정 문자를 붙여 보냅니다(`js/login-id.js`). 보안을 높이는 장치가 아닙니다.
- **Supabase 무료 플랜**: 7일 동안 접속이 없으면 일시정지됩니다. `keepalive.yml` 이 3일마다 호출합니다. 정지되면 대시보드에서 Restore.
- **공개 저장소의 예약 작업은 60일간 저장소 활동이 없으면 꺼집니다.** `keepalive.yml` 이 스스로 다시 켭니다.
- **주소가 조금만 달라도 404 입니다.** GitHub Pages 는 대소문자를 구분하고, 저장소 이름(`/ugenecell-inventory/`)이 빠지면 찾지 못합니다. 이 저장소 주소 아래의 잘못된 경로는 `404.html` 이 안내하지만, 대문자가 섞였거나 저장소 이름이 빠진 주소는 GitHub 의 기본 404 가 떠서 손쓸 수 없습니다. "아이폰에서 404"라는 문의는 대부분 예전 주소의 즐겨찾기입니다.
- **GitHub Pages 는 파일을 약 10분 캐시합니다.** 그래서 버전 띠와 "새 버전으로 새로고침"이 있습니다.
- **백업 저장소는 SHA-256 형식**입니다. `actions/checkout` 이 동작하지 않아 작업 안에서 `git clone` 을 직접 합니다. 로컬에서 새로 만들 때는 `git init --object-format=sha256`.
- **Windows**: git 이 줄바꿈을 바꿉니다(`core.autocrlf`). 버전 지문은 줄바꿈을 무시하고 계산하므로 문제없지만, 셸 스크립트는 LF 여야 합니다.
- **PGlite 와 실제 PostgreSQL 의 차이**: 테스트는 대부분 같게 동작하지만, 동시성은 실제 DB 에서만 확인됩니다.
- **`schema.sql` 을 일부만 실행하면 안 됩니다.** 항상 전체를 실행합니다. 권한 부여가 파일 끝에 있습니다.
- **기록을 지워야 할 일이 생기면** 앱으로는 불가능합니다. DB 소유자가 SQL Editor 에서만 할 수 있고, `reset-inventory.sql` 이 그 예입니다. 신중하게, 백업 후에.

## 12. 왜 이렇게 만들었나 (결정 기록)

- **프레임워크 없음**: 설치 · 빌드 없이 GitHub Pages 에 그대로 올리기 위함. 규모가 작고(화면 코드 약 5천 줄) 유지 보수자가 도구 체인을 관리하지 않아도 됩니다.
- **DB 함수로만 접근**: 공개된 사이트라 브라우저가 보내는 요청을 믿을 수 없습니다. 검증을 DB 안에서 해야 화면을 조작해도 규칙이 지켜집니다.
- **기록 불변 + 재고는 합계**: 수량이 틀어졌을 때 원인을 추적할 수 있어야 한다는 요구에서 출발했습니다.
- **Lot 단위 재고와 factor**: 같은 제품도 Lot · 유효기간 · 개봉 상태 · 소분 여부가 다르면 따로 관리해야 한다는 현장 요구. FEFO(유효기간 빠른 것부터) 출고가 이 구조 위에 있습니다.
- **관리자 = 사이트 관리자**: 주문 승인자가 아닙니다. 주문은 누구나 요청 · 발주하고, 관리자는 오류 정정만 합니다.
- **느슨한 통제**: 만료 재고도 출고를 막지 않고 알리기만 합니다. 내부 재고를 편하게 추적하는 것이 목적이지 엄격한 통제가 목적이 아닙니다.
- **Cat# 없는 제품 허용, 제품 합치기**: 초기 자료가 정리되지 않은 상태로 들어온다는 현실 때문. "일단 올리고 나중에 정리"가 가능해야 했습니다.
- **장비는 별도 메뉴 · 별도 표**: 수량 · Lot · 유효기간이 없고 한 대씩 고유해 재고 표에 넣으면 실사 · 부족 알림 · 엑셀에 예외가 생깁니다. 위치는 한꺼번에 정리할 수 없다는 현장 사정 때문에 선택 사항으로 두었습니다. **장비 전용 위치를 따로 두는 방식(`locations.scope`, DB 버전 8)은 넣었다가 버전 9에서 뺐습니다.** 같은 방 이름을 두 번 만들 수 없고(위치 이름은 상위 안에서 유일), 관리 탭이 둘로 나뉘어 어디서 만들지 헷갈렸기 때문입니다. 위치는 재고와 장비가 함께 쓰는 한 목록으로 둡니다. `schema.sql` 위쪽의 `drop column if exists scope` 는 버전 8 DB 를 정리하는 구문이라 지우지 마세요. QR 라벨은 외부 라벨기(NIIMBOT)로 만들기로 해 사이트에는 QR 생성 기능이 없습니다. 반입 예정일 초과는 경고함이 아니라 장비 메뉴 배지와 대시보드에 표시합니다(경고함은 제품 · Lot 의 확인 처리 구조라 섞지 않음).
- **백업을 비공개 저장소로**: 공개 저장소의 Actions 산출물은 로그인한 누구나 받을 수 있기 때문.
- **버전 도장과 알림 띠**: DB 갱신을 사람이 직접 해야 하는 구조라, 빠뜨렸을 때 화면이 알려 주도록.

## 13. 남아 있는 일 (후보)

하기로 정해진 것이 아니라, 필요해지면 검토할 것들입니다.

- 로그인 연속 실패 제한(짧은 비밀번호 보완)
- 오래된 승인 대기 계정 정리 기능
- 화면 코드의 긴 줄 정리(자동 정렬 도구 도입), `schema.sql` 을 구역별 파일로 나누고 합쳐서 배포
- 시험용 사이트(별도 Supabase 프로젝트 + 별도 Pages)
- 외부 라이브러리를 저장소에 넣어 배포 서버 의존 없애기
- 자동 테스트가 통과해야만 배포되게 하기(Pages 를 Actions 배포로 전환)
- 중복 의심 제품의 유사 이름 탐지, 일괄등록 되돌리기
- 장비: 점검 · 교정 주기와 이력, 엑셀로 기존 장비 정보 일괄 수정, 장비 실사 기록의 기간별 내보내기

보안 관련 상세 평가와 우선순위는 비공개 저장소의 `HANDOVER.md` 에 있습니다.

## 14. Claude Code 로 이어서 개발한다면

이 시스템은 Claude Code 와 대화하며 만들었습니다. 같은 방식으로 이어갈 수 있고, 쓰지 않아도 유지 보수할 수 있게 만들어져 있습니다.

- 저장소 폴더에서 Claude Code 를 열고 **이 문서와 README 를 먼저 읽게** 한 뒤 요청합니다.
- 잘 통했던 요청 방식: "의견부터 말해 달라 → 결정 → 진행". 바꾸기 전에 영향 범위를 설명하게 하면 빠진 화면이 줄어듭니다.
- 완료 기준을 분명히 합니다: 체험 모드에서 직접 확인, `npm test` 통과, 확인하지 못한 것은 따로 보고.
- **비밀 값(DB 비밀번호, 접속 주소, 백업 암호, 서비스 키)은 대화에 넣지 않습니다.** GitHub Secrets 와 Supabase 화면에 직접 입력합니다. 로그인, 계정 생성, 삭제 실행은 사람이 합니다.
- 결과는 사람이 검토합니다. 특히 `schema.sql` 의 권한(허용 목록, `_me()` 호출)과 자료를 바꾸는 `update` 문은 직접 읽어 보세요.

## 15. 문서 관리

기능을 바꾸면 함께 고칠 문서: `guide.html`(사용자), `admin-guide.html`(관리자), `overview.html`(구조 · 보안), `README.md`(설치 · 운영), 이 문서(개발). 엑셀 양식의 "작성방법" 시트(`js/pages/excel.js`)도 사용자 문서입니다.
