-- =====================================================================
--  실험실 재고관리 - Supabase(PostgreSQL) 스키마
--  Supabase 대시보드 > SQL Editor 에 전체를 붙여넣고 Run 하세요.
--  (여러 번 실행해도 안전하도록 작성됨. 데이터는 유지됩니다)
--
--  보안 구조: 모든 테이블은 RLS로 직접 접근을 막고,
--  아래의 security definer 함수(RPC)를 통해서만 읽기/쓰기합니다.
--  각 함수는 "승인된 사용자"인지 먼저 확인합니다.
-- =====================================================================

-- ---------- 테이블 ----------------------------------------------------

create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  name        text not null default '',
  role        text not null default 'member' check (role in ('admin','member')),
  active      boolean not null default false,          -- 관리자 승인 여부
  created_at  timestamptz not null default now()
);
-- 관리자가 임시 비밀번호를 발급하면 true → 본인이 새 비밀번호를 정하기 전까지 다른 기능 잠금
alter table public.profiles add column if not exists must_change_password boolean not null default false;

create table if not exists public.locations (
  id          bigint generated always as identity primary key,
  parent_id   bigint references public.locations(id),
  name        text not null,
  note        text not null default '',
  sort_order  int not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique nulls not distinct (parent_id, name)
);
-- 보관위치 종류 (아이콘 표시용). null = 아직 정하지 않음(아래에서 이름으로 한 번 추천), '' = 없음(상위 위치를 따름)
alter table public.locations add column if not exists kind text;
-- (DB 버전 8 에서 잠시 있던 '장비 전용 위치' 구분은 없앰: 위치는 재고 · 장비가 함께 쓰는 한 목록. 그때 만든 장비 전용 위치는 보통 보관위치가 됨)
alter table public.locations drop constraint if exists locations_scope_check;
alter table public.locations drop column if exists scope;
create or replace function public._location_kinds() returns text[] language sql immutable as $$
  select array['공간','냉장고','냉동고','냉장/냉동고','초저온','서랍장','선반','시약장','캐비닛','박스','스토리지박스'];
$$;
-- 이름으로 종류 추천 (js/ui.js 의 guessLocationKind 와 같은 규칙). 맞는 것이 없으면 ''
create or replace function public._guess_location_kind(p_name text) returns text
language sql immutable as $$
  select case
    when n ~ '(초저온|-80|-70|deep)' then '초저온'
    when n ~ '냉장' and n ~ '냉동' then '냉장/냉동고'
    when n ~ '(냉동|-20|-30|freezer)' then '냉동고'
    when n ~ '(냉장|4℃|4°c|4도|fridge|refrigerat)' then '냉장고'
    when n ~ '(스토리지|storage|cryo)' then '스토리지박스'
    when n ~ '(서랍|drawer)' then '서랍장'
    when n ~ '시약장' then '시약장'
    when n ~ '(캐비닛|캐비넷|cabinet)' then '캐비닛'
    when n ~ '(선반|shelf|랙|rack)' then '선반'   -- 랙 = 철제 선반 랙 (튜브 랙이 아님)
    when n ~ '(박스|상자|box)' then '박스'
    when n ~ '(실|룸)( |$)' or n ~ '(창고|공간|room|lab)' then '공간'
    else '' end
  from (select lower(coalesce(p_name, '')) as n) x;
$$;
update public.locations set kind = public._guess_location_kind(name) where kind is null;
update public.locations set kind = '선반' where kind = '랙';   -- '랙' 종류는 없앰 (철제 선반 랙 = 선반)

create table if not exists public.products (
  id          bigint generated always as identity primary key,
  category    text not null,
  name        text not null,
  company     text not null,                 -- 시료: 출처
  cat_no      text not null,                 -- 시료: 내부 코드
  unit        text not null default 'ea',    -- 기본 단위 (최소재고 기준)
  spec        text not null default '',      -- 규격/농도/용량
  cas_no      text not null default '',
  hazard      text not null default '',
  description text not null default '',
  min_stock   numeric not null default 0 check (min_stock >= 0),
  note        text not null default '',
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  created_by  uuid references public.profiles(id),
  unique (company, cat_no)
);

-- 재고단위: 같은 제품이라도 Lot/유효기간/관리상태/소분여부가 다르면 별도 행
create table if not exists public.lots (
  id            bigint generated always as identity primary key,
  product_id    bigint not null references public.products(id),
  lot_no        text not null default '',
  expiry_date   date,
  status        text not null default '미개봉'
                check (status in ('미개봉','개봉(사용중)','소분','보류','폐기대기')),
  unit          text not null,                -- 이 재고단위의 단위 (소분 시 바뀜)
  factor        numeric not null default 1 check (factor > 0), -- 기본단위 1 = 이 단위 몇 개
  parent_lot_id bigint references public.lots(id),
  received_date date not null default ((now() at time zone 'Asia/Seoul')::date),
  note          text not null default '',
  created_at    timestamptz not null default now(),
  created_by    uuid references public.profiles(id)
);
create index if not exists lots_product_idx on public.lots(product_id);
-- 관리상태 '개봉' 과 '사용중' 을 '개봉(사용중)' 하나로 통합 (FEFO 순서·사용 가능 계산이 같아 구분할 이유가 없었음)
alter table public.lots drop constraint if exists lots_status_check;
update public.lots set status = '개봉(사용중)' where status in ('개봉','사용중');
alter table public.lots add constraint lots_status_check check (status in ('미개봉','개봉(사용중)','소분','보류','폐기대기'));

-- 제조사 바코드(GS1) 제품코드. 바코드 스캔 시 제품 자동 선택에 사용
alter table public.products add column if not exists gtin text not null default '';
create unique index if not exists products_gtin_uq on public.products(gtin) where gtin <> '';

-- ---------- 분류: 대분류(필수) + 세부분류(선택), 관리자가 편집 ----------
create table if not exists public.categories (
  name        text primary key,
  sort_order  int not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create table if not exists public.subcategories (
  id          bigint generated always as identity primary key,
  category    text not null references public.categories(name) on update cascade,
  name        text not null,
  sort_order  int not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (category, name)
);
do $$ begin
  -- 처음 설치할 때만 기본 분류 생성 (관리자가 바꾼 이름이 재실행으로 되살아나지 않도록)
  if not exists (select 1 from public.categories) then
    insert into public.categories(name, sort_order) values ('시약', 10), ('소모품', 20), ('시료', 30), ('기타', 90);
    insert into public.subcategories(category, name, sort_order) values
      ('시료', '검체', 10), ('시료', '표준물질', 20), ('시료', '대조물질', 30), ('시료', '간섭물질', 40);
  end if;
end $$;
insert into public.categories(name, sort_order) select distinct category, 50 from public.products on conflict do nothing;
alter table public.products drop constraint if exists products_category_check;
alter table public.products add column if not exists subcategory text;
alter table public.products drop constraint if exists products_category_fkey;
alter table public.products add constraint products_category_fkey foreign key (category) references public.categories(name) on update cascade;
alter table public.categories    enable row level security;
alter table public.subcategories enable row level security;

-- ---------- 변경 기록: 제품·Lot·위치·사용자·분류·설정 (수정·삭제 불가) ----------
create table if not exists public.audit_log (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  user_id       uuid references public.profiles(id),
  entity        text not null,              -- 제품 / Lot / 보관위치 / 사용자 / 분류 / 설정
  entity_id     text,
  entity_label  text not null default '',
  action        text not null,              -- 등록 / 수정 / 숨김 / 삭제 …
  detail        text not null default ''    -- '항목: 이전 → 이후 / …'
);
create index if not exists audit_created_idx on public.audit_log(created_at desc);
create index if not exists audit_entity_idx on public.audit_log(entity, entity_id);
alter table public.audit_log enable row level security;

-- ---------- 실사 (재고 실사 기록, 수정·삭제 불가) ----------
create table if not exists public.stocktakes (
  id            bigint generated always as identity primary key,
  location_id   bigint not null references public.locations(id),   -- 실사한 위치(하위 포함)
  location_ids  bigint[] not null,                                  -- 실사 당시 포함된 위치 전체
  user_id       uuid references public.profiles(id),
  created_at    timestamptz not null default now(),
  checked       int not null default 0,     -- 확인한 재고 줄 수
  diffs         int not null default 0,     -- 차이 있던 줄 수
  found         int not null default 0,     -- 목록에 없어 추가 등록한 수
  note          text not null default ''
);
create table if not exists public.stocktake_items (
  id            bigint generated always as identity primary key,
  stocktake_id  bigint not null references public.stocktakes(id),
  lot_id        bigint references public.lots(id),
  location_id   bigint references public.locations(id),
  expected      numeric,                    -- 셀 때 화면에 보인 장부 수량
  counted       numeric,                    -- 실제 센 수량
  delta         numeric,                    -- counted - expected
  result        text not null,              -- 일치 / 출고 / 실사조정 / 추가 발견
  reason        text not null default '',
  note          text not null default ''
);
create index if not exists stocktake_items_idx on public.stocktake_items(stocktake_id);
-- 같은 실사가 두 번 반영되지 않게 하는 키 (화면이 실사를 시작할 때 만든 값)
alter table public.stocktakes add column if not exists client_key text;
create unique index if not exists stocktakes_client_key on public.stocktakes(client_key) where client_key is not null;
alter table public.stocktakes      enable row level security;
alter table public.stocktake_items enable row level security;
-- 진행 중인 실사 (입출고 화면의 '실사 중' 안내용. 막지는 않음). 4시간 동안 소식이 없으면 끝난 것으로 봄
create table if not exists public.stocktake_sessions (
  client_key    text primary key,
  location_id   bigint not null references public.locations(id),
  location_ids  bigint[] not null,
  user_id       uuid references public.profiles(id),
  started_at    timestamptz not null default now(),
  touched_at    timestamptz not null default now()
);
alter table public.stocktake_sessions enable row level security;

create table if not exists public.stock (
  lot_id      bigint not null references public.lots(id),
  location_id bigint not null references public.locations(id),
  qty         numeric not null check (qty >= 0),
  updated_at  timestamptz not null default now(),
  primary key (lot_id, location_id)
);

create table if not exists public.transactions (
  id               bigint generated always as identity primary key,
  created_at       timestamptz not null default now(),
  user_id          uuid references public.profiles(id),
  type             text not null check (type in ('입고','출고','이동','소분','상태변경','실사조정','폐기','반납')),
  product_id       bigint references public.products(id),
  lot_id           bigint references public.lots(id),
  from_location_id bigint references public.locations(id),
  to_location_id   bigint references public.locations(id),
  qty              numeric,           -- lot 단위 기준 (실사조정은 증감량)
  child_lot_id     bigint references public.lots(id),
  child_qty        numeric,
  note             text not null default ''
);
create index if not exists tx_created_idx on public.transactions(created_at desc);
create index if not exists tx_product_idx on public.transactions(product_id);

create table if not exists public.alert_acks (
  alert_key  text primary key,
  user_id    uuid references public.profiles(id),
  acked_at   timestamptz not null default now(),
  note       text not null default ''
);

create table if not exists public.settings (
  key   text primary key,
  value jsonb not null
);
insert into public.settings(key, value) values ('expiry_warn_days', '30')
  on conflict (key) do nothing;

alter table public.profiles     enable row level security;
alter table public.locations    enable row level security;
alter table public.products     enable row level security;
alter table public.lots         enable row level security;
alter table public.stock        enable row level security;
alter table public.transactions enable row level security;
alter table public.alert_acks   enable row level security;
alter table public.settings     enable row level security;

-- ---------- 주문 요청 / 발주 ------------------------------------------
-- 흐름: 요청(누구나) → 발주 = 주문중(누구나, 여러 건 한 번에) → 입고(누구나, 부분입고 가능) → 입고완료
--       취소 / 마감 / 삭제(관리자, 숨김)로 종료. 모든 변경은 order_events 에 남음(수정·삭제 불가).
--       관리자는 승인권자가 아니라 '바로잡기' 담당 (오기 수정·발주자 정정·삭제, 모두 기록).
create table if not exists public.orders (
  id             bigint generated always as identity primary key,
  product_id     bigint references public.products(id),     -- 미등록 새 품목이면 null (입고 시 자동 등록)
  category       text not null default '시약',
  item_name      text not null,
  company        text not null,
  cat_no         text not null,
  unit           text not null,
  spec           text not null default '',
  qty            numeric not null check (qty > 0),
  requested_qty  numeric,
  received_qty   numeric not null default 0 check (received_qty >= 0),
  urgency        text not null default '보통' check (urgency in ('보통','긴급')),
  status         text not null default '요청',
  reason         text not null default '',
  vendor         text not null default '',
  po_no          text not null default '',
  unit_price     numeric check (unit_price is null or unit_price >= 0),
  expected_date  date,
  note           text not null default '',
  requested_by   uuid references public.profiles(id),
  requested_at   timestamptz not null default now(),
  approved_by    uuid references public.profiles(id),   -- (구버전 호환, 사용 안 함)
  approved_at    timestamptz,
  ordered_by     uuid references public.profiles(id),
  ordered_at     timestamptz,
  closed_at      timestamptz
);
create index if not exists orders_status_idx on public.orders(status);
create index if not exists orders_product_idx on public.orders(product_id);

-- 구버전(승인 단계 있던 상태값) → 새 상태값
alter table public.orders add column if not exists requested_qty numeric;
alter table public.orders drop constraint if exists orders_status_check;
alter table public.orders drop constraint if exists orders_category_check;
update public.orders set status = '요청' where status = '승인';
update public.orders set status = '주문중' where status = '주문완료';
update public.orders set status = '취소' where status = '반려';
update public.orders set requested_qty = qty where requested_qty is null;
alter table public.orders add constraint orders_status_check check (status in ('요청','주문중','입고완료','취소','삭제'));

create table if not exists public.order_events (
  id         bigint generated always as identity primary key,
  order_id   bigint not null references public.orders(id),
  created_at timestamptz not null default now(),
  user_id    uuid references public.profiles(id),
  action     text not null,
  note       text not null default ''
);
create index if not exists order_events_order_idx on public.order_events(order_id);

alter table public.transactions add column if not exists order_id bigint references public.orders(id);
-- 출고 용도/프로젝트 (어느 실험·검사에 썼는지)
alter table public.transactions add column if not exists purpose text not null default '';
-- 반납: 출고했지만 쓰지 않은(미개봉) 것을 원래 Lot · 위치로 되돌림. ref_tx_id = 원래 출고 기록
alter table public.transactions add column if not exists ref_tx_id bigint references public.transactions(id);
create index if not exists tx_ref_idx on public.transactions(ref_tx_id) where ref_tx_id is not null;
alter table public.transactions drop constraint if exists transactions_type_check;
alter table public.transactions add constraint transactions_type_check check (type in ('입고','출고','이동','소분','상태변경','실사조정','폐기','반납'));

alter table public.orders       enable row level security;
alter table public.order_events enable row level security;

-- ---------- 제품 합치기 (같은 제품이 둘로 등록된 경우 정리, 관리자) ----------
-- 합쳐진 제품은 지우지 않고 숨긴 채 merged_into 로 남긴 제품을 가리킨다.
-- (입출고 기록은 고치지 않음. 예전 회사·Cat# 로 다시 들어온 입고·엑셀·주문은 남긴 제품으로 연결됨)
alter table public.products add column if not exists merged_into bigint references public.products(id);
create table if not exists public.product_merges (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  user_id     uuid references public.profiles(id),
  from_id     bigint not null references public.products(id),   -- 합쳐져 숨긴 제품
  into_id     bigint not null references public.products(id),   -- 남긴 제품
  factor      numeric not null default 1 check (factor > 0),    -- 단위가 달랐으면: 남긴 제품 단위 1 = 합친 제품 단위 몇 개
  lot_ids     bigint[] not null default '{}',                   -- 옮긴 재고단위 (되돌리기용)
  order_ids   bigint[] not null default '{}',                   -- 옮긴 주문
  moved_gtin  text not null default '',                         -- 남긴 제품으로 옮긴 바코드
  from_active boolean not null default true,                    -- 합치기 전 사용 여부
  undone_at   timestamptz,
  undone_by   uuid references public.profiles(id)
);
-- "같은 제품 아님"으로 표시한 쌍 (중복 의심 목록에서 내림). a < b
create table if not exists public.product_not_same (
  a          bigint not null references public.products(id),
  b          bigint not null references public.products(id),
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles(id),
  primary key (a, b)
);
alter table public.product_merges   enable row level security;
alter table public.product_not_same enable row level security;

-- ---------- 가입 시 프로필 생성 -------------------------------------
-- 모든 가입자는 '승인 대기 일반 사용자'로 시작. (자동 관리자 없음: 웹에 공개된 뒤 남이 먼저 가입해도 안전)
-- 첫 관리자는 가입 후 SQL Editor 에서 지정:
--   update public.profiles set role = 'admin', active = true where email = '본인 이메일';

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles(id, email, name, role, active)
  values (new.id, new.email,
          coalesce(nullif(new.raw_user_meta_data->>'name',''), split_part(new.email,'@',1)),
          'member', false)
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- 내부 헬퍼 ------------------------------------------------

create or replace function public._me() returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare p public.profiles;
begin
  select * into p from public.profiles where id = auth.uid();
  if p.id is null then raise exception '로그인이 필요합니다.'; end if;
  if not p.active then raise exception '관리자 승인 대기 중인 계정입니다.'; end if;
  if p.must_change_password then raise exception '임시 비밀번호로 로그인했습니다. 먼저 새 비밀번호를 정하세요.'; end if;
  return p;
end $$;

create or replace function public._require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if (public._me()).role <> 'admin' then raise exception '관리자만 할 수 있습니다.'; end if;
end $$;

create or replace function public.location_path(p_id bigint) returns text
language sql stable security definer set search_path = public as $$
  with recursive t(id, parent_id, name, depth) as (
    select id, parent_id, name, 0 from public.locations where id = p_id
    union all
    select l.id, l.parent_id, l.name, t.depth + 1 from public.locations l join t on l.id = t.parent_id
  )
  select string_agg(name, ' > ' order by depth desc) from t;
$$;

-- 제품 총 재고 (기본단위 환산)
create or replace function public._product_total(p_product bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(s.qty / l.factor), 0)
  from public.stock s join public.lots l on l.id = s.lot_id
  where l.product_id = p_product;
$$;

-- 날짜 기준은 한국 시간. DB 는 UTC 로 돌아가므로 DB 의 "오늘"을 그대로 쓰면 오전 9시 전에는 "어제"가 되어
-- 어제 만료된 Lot 이 사용 가능으로 남고, 기록의 날짜 조회도 9시간 밀린다.
create or replace function public._today() returns date
language sql stable as $$ select (now() at time zone 'Asia/Seoul')::date $$;
-- 날짜 d 의 한국 시간 0시 (기록을 한국 날짜 기준으로 자르기 위함)
create or replace function public._day_start(d date) returns timestamptz
language sql stable as $$ select d::timestamp at time zone 'Asia/Seoul' $$;
alter table public.lots alter column received_date set default ((now() at time zone 'Asia/Seoul')::date);

-- 사용 가능 재고: 만료·보류·폐기대기 제외 (FEFO 출고 대상과 같은 기준). 재고 부족 경고는 이 값으로 판단
create or replace function public._product_available(p_product bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(s.qty / l.factor), 0)
  from public.stock s join public.lots l on l.id = s.lot_id
  where l.product_id = p_product and l.status not in ('보류','폐기대기')
    and (l.expiry_date is null or l.expiry_date >= public._today());
$$;

-- 입고 예정: 주문중인 주문의 남은 수량 (제품 기본 단위로 주문한 것만)
create or replace function public._product_incoming(p_product bigint) returns numeric
language sql stable security definer set search_path = public as $$
  select coalesce(sum(greatest(o.qty - o.received_qty, 0)), 0)
  from public.orders o join public.products p on p.id = o.product_id
  where o.product_id = p_product and o.status = '주문중' and o.unit = p.unit;
$$;

create or replace function public._add_stock(p_lot bigint, p_loc bigint, p_delta numeric) returns numeric
language plpgsql security definer set search_path = public as $$
-- 동시성: 재고단위(lot) 행을 먼저 잠가 같은 Lot에 대한 작업을 한 줄로 세우고,
-- 위치별 행은 '없으면 0으로 만든 뒤 잠금'으로 처리해 동시 생성 충돌도 막는다.
-- 수량을 직접 덮어쓰는 API는 없고, 모든 변경은 이 함수 + transactions 기록이 같은 트랜잭션에서 일어난다.
declare cur numeric; nxt numeric;
begin
  if p_loc is null then raise exception '보관위치를 지정하세요.'; end if;
  perform 1 from public.lots where id = p_lot for update;
  if not found then raise exception '재고단위를 찾을 수 없습니다.'; end if;
  insert into public.stock(lot_id, location_id, qty) values (p_lot, p_loc, 0) on conflict do nothing;
  select qty into cur from public.stock where lot_id = p_lot and location_id = p_loc for update;
  nxt := cur + p_delta;
  if nxt < 0 then
    raise exception '재고가 부족합니다. (현재 %, 요청 %)', cur, -p_delta;
  end if;
  if nxt = 0 then
    delete from public.stock where lot_id = p_lot and location_id = p_loc;
  else
    update public.stock set qty = nxt, updated_at = now() where lot_id = p_lot and location_id = p_loc;
  end if;
  return nxt;
end $$;

-- 재고부족이 해소되면 해당 경고 '확인' 기록을 지워서, 다음에 다시 부족해지면 새 경고로 뜨게 함
create or replace function public._refresh_acks(p_product bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public._product_available(p_product) > (select min_stock from public.products where id = p_product) then
    delete from public.alert_acks where alert_key = 'low:' || p_product;
  end if;
end $$;

create or replace function public._check_qty(p_qty numeric) returns void
language plpgsql immutable as $$
begin
  if p_qty is null or p_qty <= 0 then raise exception '수량은 0보다 커야 합니다.'; end if;
  -- 수량 칸에 바코드가 찍히는 등 터무니없는 값 차단 (10억 초과)
  if p_qty > 1000000000 then raise exception '수량이 너무 큽니다. 입력값을 확인하세요. (%)', p_qty; end if;
end $$;

-- 같은 속성의 재고단위가 있으면 재사용, 없으면 생성
-- 관리상태 이름 정리: 예전 이름 '개봉' · '사용중' (엑셀의 예전 양식 등) → '개봉(사용중)'
create or replace function public._norm_status(p text) returns text
language sql immutable as $$
  select case when replace(trim(coalesce(p,'')), ' ', '') in ('개봉','사용중','개봉(사용중)','개봉/사용중') then '개봉(사용중)' else trim(coalesce(p,'')) end;
$$;

create or replace function public._find_or_create_lot(
  p_product bigint, p_lot_no text, p_expiry date, p_status text, p_unit text,
  p_factor numeric, p_parent bigint, p_note text, p_received date, p_uid uuid
) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  p_status := public._norm_status(p_status);
  -- 같은 제품의 재고단위 생성을 직렬화 (동시 입고 시 중복 행 방지)
  perform 1 from public.products where id = p_product for update;
  select id into v_id from public.lots
   where product_id = p_product and lot_no = coalesce(p_lot_no,'')
     and expiry_date is not distinct from p_expiry and status = p_status
     and unit = p_unit and factor = p_factor
     and parent_lot_id is not distinct from p_parent
   order by id limit 1;
  if v_id is null then
    insert into public.lots(product_id, lot_no, expiry_date, status, unit, factor, parent_lot_id, note, received_date, created_by)
    values (p_product, coalesce(p_lot_no,''), p_expiry, p_status, p_unit, p_factor, p_parent,
            coalesce(p_note,''), coalesce(p_received, public._today()), p_uid)
    returning id into v_id;
  end if;
  return v_id;
end $$;

create or replace function public._loc_descendants(p_loc bigint) returns setof bigint
language sql stable security definer set search_path = public as $$
  with recursive d(id) as (
    select p_loc union all select l.id from public.locations l join d on l.parent_id = d.id
  ) select id from d;
$$;

-- FEFO(First Expired, First Out) 후보 순서:
--   유효기간 빠른 순(없음은 마지막) → 이미 개봉(사용중)/소분된 것 먼저 → 입고일 → 등록순
--   제외: 유효기간 지난 것, '보류'·'폐기대기' 상태
create or replace function public._fefo_candidates(p_product bigint, p_unit text, p_location bigint)
returns table(lot_id bigint, location_id bigint, qty numeric, lot_no text, expiry_date date, status text, unit text, rank int)
language sql stable security definer set search_path = public as $$
  select s.lot_id, s.location_id, s.qty, l.lot_no, l.expiry_date, l.status, l.unit,
         (row_number() over (order by l.expiry_date nulls last,
                                      case when l.status in ('개봉(사용중)','소분') then 0 else 1 end,
                                      l.received_date, l.id, s.location_id))::int
  from public.stock s join public.lots l on l.id = s.lot_id
  where l.product_id = p_product and l.unit = p_unit and s.qty > 0
    and l.status not in ('보류','폐기대기')
    and (l.expiry_date is null or l.expiry_date >= public._today())
    and (p_location is null or s.location_id in (select public._loc_descendants(p_location)))
  order by 8;
$$;

-- 기록은 수정·삭제 불가 (감사 추적)
create or replace function public._tx_immutable() returns trigger language plpgsql as $$
begin
  raise exception '입출고 기록은 수정하거나 삭제할 수 없습니다. 정정은 실사 조정으로 하세요.';
end $$;
drop trigger if exists tx_immutable on public.transactions;
create trigger tx_immutable before update or delete on public.transactions
  for each row execute function public._tx_immutable();
drop trigger if exists order_events_immutable on public.order_events;
create trigger order_events_immutable before update or delete on public.order_events
  for each row execute function public._tx_immutable();
drop trigger if exists audit_log_immutable on public.audit_log;
create trigger audit_log_immutable before update or delete on public.audit_log
  for each row execute function public._tx_immutable();
drop trigger if exists stocktakes_immutable on public.stocktakes;
create trigger stocktakes_immutable before update or delete on public.stocktakes
  for each row execute function public._tx_immutable();
drop trigger if exists stocktake_items_immutable on public.stocktake_items;
create trigger stocktake_items_immutable before update or delete on public.stocktake_items
  for each row execute function public._tx_immutable();

create or replace function public._audit(p_entity text, p_id text, p_label text, p_action text, p_detail text) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_log(user_id, entity, entity_id, entity_label, action, detail)
  values (auth.uid(), p_entity, p_id, coalesce(p_label,''), p_action, coalesce(p_detail,''));
$$;

-- 두 jsonb 에서 labels 에 지정한 항목 중 바뀐 것만 '라벨: 이전 → 이후' 로
create or replace function public._diff(o jsonb, n jsonb, labels jsonb) returns text
language sql immutable as $$
  select string_agg((l.value #>> '{}') || ': ' || coalesce(nullif(o->>l.key,''), '(없음)') || ' → ' || coalesce(nullif(n->>l.key,''), '(없음)'), ' / ' order by l.ord)
  from jsonb_each(labels) with ordinality as l(key, value, ord)
  where (o->>l.key) is distinct from (n->>l.key);
$$;

create or replace function public._categories_json() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', c.name, 'sort_order', c.sort_order, 'active', c.active,
      'product_count', (select count(*) from public.products p where p.category = c.name),
      'subs', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'sort_order', s.sort_order, 'active', s.active,
                  'product_count', (select count(*) from public.products p where p.category = c.name and p.subcategory = s.name))
                order by s.sort_order, s.name) from public.subcategories s where s.category = c.name), '[]'))
    order by c.sort_order, c.name), '[]')
  from public.categories c;
$$;

-- ---------- 조회 RPC ------------------------------------------------

-- DB 버전. 사이트(js/version.js)가 기대하는 버전과 다르면 화면에 "schema.sql 다시 실행" 알림이 뜬다.
-- 숫자는 tools/stamp.mjs 가 이 파일 내용이 바뀔 때 올린다 (직접 고치지 않음, 줄 모양도 바꾸지 않음)
create or replace function public._schema_version() returns int language sql immutable as $$ select 17 $$;

create or replace function public.bootstrap() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = auth.uid();
  if me.id is null then return jsonb_build_object('me', null); end if;
  if not me.active or me.must_change_password then return jsonb_build_object('me', to_jsonb(me)); end if;
  return jsonb_build_object(
    'me', to_jsonb(me),
    'locations', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'parent_id', parent_id, 'name', name, 'note', note,
        'sort_order', sort_order, 'active', active, 'kind', coalesce(kind, ''), 'path', public.location_path(id),
        'last_count', (select max(st.created_at) from public.stocktakes st where public.locations.id = any(st.location_ids)))
        order by sort_order, name) from public.locations), '[]'),
    'settings', coalesce((select jsonb_object_agg(key, value) from public.settings), '{}'),
    'categories', public._categories_json(),
    'schema_version', public._schema_version()
  );
end $$;

create or replace function public.list_products() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((
    select jsonb_agg(to_jsonb(p) || jsonb_build_object(
             'total', public._product_total(p.id),
             'available', public._product_available(p.id),
             'incoming', public._product_incoming(p.id),
             'lot_count', (select count(distinct s.lot_id) from public.stock s join public.lots l on l.id = s.lot_id where l.product_id = p.id))
           order by p.category, p.name)
    from public.products p), '[]');
end $$;

create or replace function public.list_stock() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'lot_id', l.id, 'location_id', s.location_id, 'qty', s.qty, 'updated_at', s.updated_at,
      'lot_no', l.lot_no, 'expiry_date', l.expiry_date, 'status', l.status, 'unit', l.unit,
      'factor', l.factor, 'parent_lot_id', l.parent_lot_id, 'received_date', l.received_date, 'lot_note', l.note,
      'product_id', p.id, 'category', p.category, 'subcategory', p.subcategory, 'name', p.name, 'company', p.company,
      'cat_no', p.cat_no, 'gtin', p.gtin, 'base_unit', p.unit, 'spec', p.spec, 'cas_no', p.cas_no, 'hazard', p.hazard,
      'description', p.description, 'product_note', p.note)
      order by p.name, l.expiry_date nulls last, l.id)
    from public.stock s
    join public.lots l on l.id = s.lot_id
    join public.products p on p.id = l.product_id
    where s.qty > 0), '[]');
end $$;

create or replace function public.list_transactions(
  p_from date default null, p_to date default null,
  p_product bigint default null, p_limit int default 500
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((
    select jsonb_agg(row_to_json(x)::jsonb order by x.created_at desc, x.id desc) from (
      select t.id, t.created_at, t.type, t.qty, t.child_qty, t.note, t.purpose, t.lot_id, t.child_lot_id, t.order_id,
             t.user_id, t.from_location_id, t.ref_tx_id,
             case when t.type = '출고' then (select coalesce(sum(r.qty), 0) from public.transactions r where r.ref_tx_id = t.id and r.type = '반납') end as returned_qty,
             u.name as user_name, p.id as product_id, p.name as product_name, p.company, p.cat_no,
             l.lot_no, l.unit, l.status, cl.unit as child_unit,
             public.location_path(t.from_location_id) as from_path,
             public.location_path(t.to_location_id) as to_path
      from public.transactions t
      left join public.profiles u on u.id = t.user_id
      left join public.lots l on l.id = t.lot_id
      left join public.products p on p.id = coalesce(l.product_id, t.product_id)
      left join public.lots cl on cl.id = t.child_lot_id
      where (p_from is null or t.created_at >= public._day_start(p_from))
        and (p_to is null or t.created_at < public._day_start(p_to + 1))
        and (p_product is null or coalesce(l.product_id, t.product_id) = p_product)
      order by t.created_at desc, t.id desc
      limit greatest(1, least(coalesce(p_limit, 500), 1000000))
    ) x), '[]');
end $$;

create or replace function public.get_alerts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare warn int;
begin
  perform public._me();
  begin
    select (value #>> '{}')::numeric::int into warn from public.settings where key = 'expiry_warn_days';
  exception when others then warn := null;   -- 값이 잘못 저장되어 있어도 경고 조회는 계속되게
  end;
  warn := coalesce(warn, 30);
  if warn < 1 or warn > 3650 then warn := 30; end if;
  return coalesce((
    select jsonb_agg(a || jsonb_build_object(
             'ack', (select jsonb_build_object('user_name', u.name, 'acked_at', k.acked_at, 'note', k.note)
                     from public.alert_acks k left join public.profiles u on u.id = k.user_id
                     where k.alert_key = a->>'key'))
           order by (a->>'sort')::int, a->>'name')
    from (
      -- 재고 부족
      select jsonb_build_object('key', 'low:' || p.id, 'kind', 'low', 'sort', 3,
               'product_id', p.id, 'name', p.name, 'company', p.company, 'cat_no', p.cat_no,
               'unit', p.unit, 'total', public._product_total(p.id), 'available', public._product_available(p.id),
               'incoming', public._product_incoming(p.id), 'min_stock', p.min_stock,
               'open_order', (select jsonb_build_object('id', o.id, 'status', o.status, 'qty', o.qty, 'received_qty', o.received_qty)
                              from public.orders o where o.product_id = p.id and o.status in ('요청','주문중') order by o.id desc limit 1)) as a
      from public.products p
      where p.active and p.min_stock > 0 and public._product_available(p.id) <= p.min_stock
      union all
      -- 유효기간 만료 / 임박 (재고가 남아있는 것만)
      select jsonb_build_object(
               'key', case when l.expiry_date < public._today() then 'expired:' else 'expiring:' end || l.id,
               'kind', case when l.expiry_date < public._today() then 'expired' else 'expiring' end,
               'sort', case when l.expiry_date < public._today() then 1 else 2 end,
               'product_id', p.id, 'lot_id', l.id, 'name', p.name, 'company', p.company, 'cat_no', p.cat_no,
               'lot_no', l.lot_no, 'status', l.status, 'unit', l.unit, 'expiry_date', l.expiry_date,
               'days_left', l.expiry_date - public._today(),
               'total', (select sum(qty) from public.stock where lot_id = l.id),
               'locations', (select string_agg(public.location_path(location_id) || ' (' || qty || ')', ', ')
                             from public.stock where lot_id = l.id))
      from public.lots l join public.products p on p.id = l.product_id
      where l.expiry_date is not null and l.expiry_date <= public._today() + warn
        and exists (select 1 from public.stock s where s.lot_id = l.id and s.qty > 0)
    ) z), '[]');
end $$;

-- ---------- 재고 변경 RPC ------------------------------------------

-- GTIN 정규화: 숫자만, 8/12/13자리는 14자리로 앞에 0 채움
create or replace function public._norm_gtin(v text) returns text
language sql immutable as $$
  -- 14자리보다 길면 자르지 않고 그대로 둠 → 호출한 쪽의 길이 검사에서 걸러짐 (잘라서 엉뚱한 번호가 저장되는 것 방지)
  select case when d = '' then '' when length(d) > 14 then d else lpad(d, 14, '0') end
  from (select coalesce(regexp_replace(v, '\D', '', 'g'), '') as d) x;
$$;

-- 스캔한 바코드를 기존 제품에 연결
create or replace function public.link_gtin(p_product bigint, p_gtin text) returns void
language plpgsql security definer set search_path = public as $$
declare g text := public._norm_gtin(p_gtin); other text; old public.products;
begin
  perform public._me();
  if length(g) <> 14 then raise exception 'GTIN 형식이 올바르지 않습니다.'; end if;
  select name into other from public.products where gtin = g and id <> p_product;
  if other is not null then raise exception '이 바코드는 이미 "%" 제품에 연결되어 있습니다.', other; end if;
  select * into old from public.products where id = p_product for update;
  if old.id is null then raise exception '제품을 찾을 수 없습니다.'; end if;
  update public.products set gtin = g where id = p_product;
  perform public._audit('제품', p_product::text, old.name, '바코드 연결', 'GTIN: ' || coalesce(nullif(old.gtin,''), '(없음)') || ' → ' || g);
end $$;

-- 합쳐진 제품이면 남긴 제품의 id (여러 번 합쳐졌으면 끝까지 따라감)
create or replace function public._resolve_product(p_id bigint) returns bigint
language plpgsql stable security definer set search_path = public as $$
declare v bigint := p_id; nxt bigint; i int := 0;
begin
  loop
    select merged_into into nxt from public.products where id = v;
    exit when nxt is null or i >= 20;
    v := nxt; i := i + 1;
  end loop;
  return v;
end $$;

-- Cat# 없는 제품의 자동 코드. 같은 회사 안에서 겹치지 않게 만든다
create or replace function public._auto_cat_no(p_company text) returns text
language plpgsql security definer set search_path = public as $$
declare v_code text;
begin
  loop
    v_code := 'NC-' || upper(substr(md5(gen_random_uuid()::text), 1, 8));
    exit when not exists (select 1 from public.products where company = trim(p_company) and cat_no = v_code);
  end loop;
  return v_code;
end $$;

-- Cat# 규칙 (입고 · 주문 · 제품 · 바코드 등록 · 엑셀 공통, 화면마다 따로 두지 않음)
--   Cat# 있음: 회사 + Cat# 가 같으면 같은 제품
--   Cat# 비움: 자동 코드(NC-)를 붙임. 단, 회사 + 제품명(대소문자·띄어쓰기 무시)이 같은 제품이 이미 있으면
--              새로 만들지 않음 (엑셀·주문은 그 제품에 연결, 제품 등록 화면은 오류로 알려 줌)
create or replace function public.save_product(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_id bigint; old public.products; v_cat text; v_sub text; v_detail text;
  v_catno text := trim(coalesce(p->>'cat_no','')); v_n int; v_cats text;
begin
  if coalesce(trim(p->>'name'),'') = '' or coalesce(trim(p->>'company'),'') = '' or coalesce(trim(p->>'unit'),'') = '' then
    raise exception '제품명, 회사, 단위는 필수입니다.';
  end if;
  if (p->>'id') is not null then
    select * into old from public.products where id = (p->>'id')::bigint for update;
    if old.id is null then raise exception '제품을 찾을 수 없습니다.'; end if;
    if old.merged_into is not null then
      raise exception '다른 제품에 합쳐진 제품입니다. 수정하려면 관리 > 제품 정리에서 합치기를 먼저 되돌리세요.';
    end if;
  end if;
  if v_catno = '' then
    if old.id is not null and old.cat_no like 'NC-%' then
      v_catno := old.cat_no;   -- 자동 코드 제품을 수정하면서 Cat# 칸을 비워 둔 경우: 그대로
    else
      if old.id is null then
        select count(*), string_agg(cat_no, ', ' order by cat_no) into v_n, v_cats from public.products
         where merged_into is null
           and public._norm_key(company) = public._norm_key(p->>'company') and public._norm_key(name) = public._norm_key(p->>'name');
        if v_n > 0 then
          raise exception '회사·제품명이 같은 제품이 이미 있습니다 (Cat# %). 그 제품을 선택하거나, 다른 제품이면 Cat#를 적어 주세요.', v_cats;
        end if;
      end if;
      v_catno := public._auto_cat_no(p->>'company');
    end if;
  end if;
  -- 분류 / 세부분류 확인 (세부분류는 선택)
  v_cat := coalesce(nullif(trim(p->>'category'),''), old.category, '기타');
  v_sub := case when p ? 'subcategory' then nullif(trim(p->>'subcategory'),'') else old.subcategory end;
  if not exists (select 1 from public.categories where name = v_cat) then
    raise exception '"%" 분류가 없습니다. 관리 > 분류에서 확인하세요.', v_cat;
  end if;
  if v_sub is not null and not exists (select 1 from public.subcategories where category = v_cat and name = v_sub) then
    raise exception '"%" 분류에 "%" 세부분류가 없습니다.', v_cat, v_sub;
  end if;
  if length(public._norm_gtin(p->>'gtin')) > 14 then
    raise exception 'GTIN 은 숫자 14자리 이하입니다. 바코드 전체가 들어갔다면 GTIN 부분만 남기세요. (입력 %자리)', length(public._norm_gtin(p->>'gtin'));
  end if;
  begin
    if old.id is null then
      insert into public.products(category, subcategory, name, company, cat_no, unit, spec, cas_no, hazard, description, min_stock, note, created_by, gtin)
      values (v_cat, v_sub, trim(p->>'name'), trim(p->>'company'), v_catno, trim(p->>'unit'),
              coalesce(p->>'spec',''), coalesce(p->>'cas_no',''), coalesce(p->>'hazard',''), coalesce(p->>'description',''),
              coalesce(nullif(p->>'min_stock','')::numeric, 0), coalesce(p->>'note',''), me.id, public._norm_gtin(p->>'gtin'))
      returning id into v_id;
      perform public._audit('제품', v_id::text, trim(p->>'name'), '등록',
        concat_ws(' · ', v_cat || coalesce(' > ' || v_sub, ''), trim(p->>'company'), v_catno, trim(p->>'unit')));
    else
      v_id := old.id;
      update public.products set
        category = v_cat, subcategory = v_sub, name = trim(p->>'name'), company = trim(p->>'company'),
        cat_no = v_catno, unit = trim(p->>'unit'), spec = coalesce(p->>'spec',''),
        gtin = case when p ? 'gtin' then public._norm_gtin(p->>'gtin') else gtin end,
        cas_no = coalesce(p->>'cas_no',''), hazard = coalesce(p->>'hazard',''),
        description = coalesce(p->>'description',''), min_stock = coalesce(nullif(p->>'min_stock','')::numeric, 0),
        note = coalesce(p->>'note',''),
        active = case when me.role = 'admin' then coalesce((p->>'active')::boolean, active) else active end
      where id = v_id;
      -- 기본 단위가 바뀌면 소분되지 않은 재고단위도 같이 변경
      update public.lots set unit = trim(p->>'unit') where product_id = v_id and parent_lot_id is null and factor = 1;
      -- 진행 중인 주문의 단위도 같이 변경 (이름만 바뀌는 것, 수량 환산 없음). 안 하면 입고 예정 계산에서 빠지고 입고 때 단위가 어긋남
      if old.unit is distinct from trim(p->>'unit') then
        update public.orders set unit = trim(p->>'unit') where product_id = v_id and status in ('요청','주문중') and unit = old.unit;
      end if;
      perform public._refresh_acks(v_id);
      select public._diff(to_jsonb(old), to_jsonb(n), '{"category":"분류","subcategory":"세부분류","name":"제품명","company":"회사","cat_no":"Cat#","unit":"단위","spec":"규격","gtin":"GTIN","cas_no":"CAS","hazard":"유해성","description":"설명","min_stock":"최소재고","note":"비고","active":"사용"}')
        into v_detail from public.products n where n.id = v_id;
      if v_detail is not null then perform public._audit('제품', v_id::text, trim(p->>'name'), '수정', v_detail); end if;
    end if;
  exception when unique_violation then
    if sqlerrm like '%gtin%' then raise exception '이 바코드(GTIN %)는 이미 다른 제품에 연결되어 있습니다.', p->>'gtin'; end if;
    raise exception '같은 회사 + Cat# 제품이 이미 있습니다: % / %', p->>'company', v_catno;
  end;
  return v_id;
end $$;

-- 입고 (내부 구현). p_order 는 주문 입고(receive_order)에서만 넘어옴.
-- 화면에서 직접 부르는 receive() 는 주문 번호를 지정할 수 없음 (아무 주문에나 입고 기록을 붙이는 것 방지)
create or replace function public._receive_impl(p jsonb, p_order bigint) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); prod public.products; v_lot bigint; v_qty numeric := (p->>'qty')::numeric;
        v_loc bigint := nullif(p->>'location_id','')::bigint;
begin
  perform public._check_qty(v_qty);
  select * into prod from public.products where id = public._resolve_product((p->>'product_id')::bigint);
  if prod.id is null then raise exception '제품을 찾을 수 없습니다.'; end if;
  if v_loc is null or not exists (select 1 from public.locations where id = v_loc and active) then
    raise exception '보관위치를 찾을 수 없거나 숨긴 위치입니다. 다른 위치를 고르세요.';
  end if;
  -- _lot_unit / _lot_factor: 엑셀 일괄등록의 하위 단위(예: box > 10 pkg)만 사용. 화면 입고·주문 입고에서는 지움
  v_lot := public._find_or_create_lot(prod.id, trim(coalesce(p->>'lot_no','')), nullif(p->>'expiry_date','')::date,
             coalesce(nullif(p->>'status',''),'미개봉'), coalesce(nullif(p->>'_lot_unit',''), prod.unit),
             coalesce(nullif(p->>'_lot_factor','')::numeric, 1), null, p->>'lot_note',
             nullif(p->>'received_date','')::date, me.id);
  perform public._add_stock(v_lot, v_loc, v_qty);
  insert into public.transactions(user_id, type, product_id, lot_id, to_location_id, qty, note, order_id)
  values (me.id, '입고', prod.id, v_lot, v_loc, v_qty, coalesce(p->>'note',''), p_order);
  perform public._refresh_acks(prod.id);
  return v_lot;
end $$;

-- 입고 (화면·엑셀·실사에서 호출)
create or replace function public.receive(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
begin
  return public._receive_impl(p - '_lot_unit' - '_lot_factor', null);
end $$;

-- ---------- 주문 요청 / 발주 RPC -----------------------------------
-- create_order 의 p.placed = true 이면 요청과 발주를 한 번에 처리 (추가 값: unit_price, po_no, expected_date)

create or replace function public._order_event(p_order bigint, p_action text, p_note text) returns void
language sql security definer set search_path = public as $$
  insert into public.order_events(order_id, user_id, action, note) values (p_order, auth.uid(), p_action, coalesce(p_note,''));
$$;

create or replace function public._fmt_num(v numeric) returns text
language sql immutable as $$ select case when v is null then '-' else trim(trailing '.' from trim(trailing '0' from v::text)) end $$;

create or replace function public.create_order(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); prod public.products; v_id bigint; v_qty numeric := nullif(p->>'qty','')::numeric; v_cat text;
  v_catno text := trim(coalesce(p->>'cat_no','')); v_n int; v_pid bigint; v_cats text;
begin
  perform public._check_qty(v_qty);
  if nullif(p->>'product_id','') is not null then
    select * into prod from public.products where id = public._resolve_product((p->>'product_id')::bigint);
    if prod.id is null then raise exception '제품을 찾을 수 없습니다.'; end if;
  else
    if coalesce(trim(p->>'item_name'),'') = '' or coalesce(trim(p->>'company'),'') = '' or coalesce(trim(p->>'unit'),'') = '' then
      raise exception '새 품목은 제품명, 회사, 단위가 필요합니다.';
    end if;
    if v_catno <> '' then
      select * into prod from public.products where company = trim(p->>'company') and cat_no = v_catno;
      if prod.merged_into is not null then select * into prod from public.products where id = public._resolve_product(prod.id); end if;
    else
      -- Cat# 비움 (save_product 와 같은 규칙): 회사 + 제품명이 같은 제품이 1개면 그 제품의 주문, 없으면 자동 코드, 여러 개면 오류
      select count(*), min(id), string_agg(cat_no, ', ' order by cat_no) into v_n, v_pid, v_cats from public.products
       where merged_into is null
         and public._norm_key(company) = public._norm_key(p->>'company') and public._norm_key(name) = public._norm_key(p->>'item_name');
      if v_n > 1 then
        raise exception '회사·제품명이 같은 제품이 %개 있습니다 (Cat# %). 목록에서 그 제품을 고르거나 Cat#를 적어 주세요.', v_n, v_cats;
      elsif v_n = 1 then
        select * into prod from public.products where id = v_pid;
      else
        v_catno := public._auto_cat_no(p->>'company');
      end if;
    end if;
  end if;
  -- 분류: 지정이 없으면 첫 번째 분류. 없는 분류로 저장되면 나중에 입고(제품 자동 등록)가 막힘
  v_cat := coalesce(prod.category, nullif(trim(p->>'category'),''));
  if v_cat is null then select name into v_cat from public.categories where active order by sort_order, name limit 1; end if;
  if v_cat is null or not exists (select 1 from public.categories where name = v_cat) then
    raise exception '"%" 분류가 없습니다. 관리 > 분류에서 확인하세요.', coalesce(v_cat, '(없음)');
  end if;
  insert into public.orders(product_id, category, item_name, company, cat_no, unit, spec, qty, requested_qty, urgency, reason, vendor, note, requested_by)
  values (prod.id,
          v_cat,
          coalesce(prod.name, trim(p->>'item_name')), coalesce(prod.company, trim(p->>'company')),
          coalesce(prod.cat_no, v_catno), coalesce(prod.unit, trim(p->>'unit')),
          coalesce(prod.spec, coalesce(p->>'spec','')), v_qty, v_qty,
          coalesce(nullif(p->>'urgency',''), '보통'), coalesce(p->>'reason',''), coalesce(p->>'vendor',''),
          coalesce(p->>'note',''), me.id)
  returning id into v_id;
  perform public._order_event(v_id, '요청', public._fmt_num(v_qty) || ' ' || coalesce(prod.unit, trim(p->>'unit'))
    || case when coalesce(p->>'reason','') <> '' then ' / ' || (p->>'reason') else '' end);
  -- 요청 없이 본인이 바로 주문한 경우: 요청 대기를 건너뛰고 같은 처리 안에서 발주까지 (이력에는 요청 + 발주 둘 다 남음)
  if coalesce(nullif(p->>'placed','')::boolean, false) then
    perform public.place_orders(jsonb_build_object(
      'po_no', p->>'po_no', 'expected_date', p->>'expected_date', 'note', '요청 없이 바로 주문',
      'items', jsonb_build_array(jsonb_build_object('id', v_id, 'unit_price', p->>'unit_price'))));
  end if;
  return v_id;
end $$;

-- 여러 건 한 번에 발주(주문중으로). p = { vendor, po_no, expected_date, note, items: [{id, qty, unit_price, vendor, po_no}] }
create or replace function public.place_orders(p jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); it jsonb; o public.orders; v_qty numeric; n int := 0;
        v_vendor text; v_po text; v_price numeric; msg text;
begin
  if jsonb_array_length(coalesce(p->'items','[]')) = 0 then raise exception '발주할 항목을 선택하세요.'; end if;
  for it in select * from jsonb_array_elements(p->'items') order by (value->>'id')::bigint loop
    select * into o from public.orders where id = (it->>'id')::bigint for update;
    if o.id is null then raise exception '주문을 찾을 수 없습니다. (#%)', it->>'id'; end if;
    if o.status <> '요청' then raise exception '주문 #%은(는) 이미 % 상태입니다. 목록을 새로고침하세요.', o.id, o.status; end if;
    v_qty := coalesce(nullif(it->>'qty','')::numeric, o.qty);
    perform public._check_qty(v_qty);
    v_vendor := coalesce(nullif(trim(it->>'vendor'),''), nullif(trim(p->>'vendor'),''), o.vendor);
    v_po := coalesce(nullif(trim(it->>'po_no'),''), nullif(trim(p->>'po_no'),''), o.po_no);
    v_price := coalesce(nullif(it->>'unit_price','')::numeric, o.unit_price);
    update public.orders set status = '주문중', qty = v_qty, vendor = v_vendor, po_no = v_po, unit_price = v_price,
      expected_date = coalesce(nullif(p->>'expected_date','')::date, expected_date),
      ordered_by = me.id, ordered_at = now()
    where id = o.id;
    msg := concat_ws(' / ',
      case when v_qty <> o.qty then '수량 ' || public._fmt_num(o.qty) || ' → ' || public._fmt_num(v_qty) || ' ' || o.unit end,
      nullif(v_vendor,''), nullif(v_po,''),
      case when nullif(p->>'expected_date','') is not null then '도착예정 ' || (p->>'expected_date') end,
      nullif(trim(coalesce(p->>'note','')),''));
    perform public._order_event(o.id, '발주', coalesce(msg,''));
    n := n + 1;
  end loop;
  return n;
end $$;

-- p_action: cancel | close | edit | admin_fix | delete
create or replace function public.order_action(p_id bigint, p_action text, p jsonb default '{}') returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); o public.orders; is_admin boolean := me.role = 'admin';
        v_note text := trim(coalesce(p->>'note','')); changes text[] := '{}'; v_new_by uuid; nm_old text; nm_new text; o2 public.orders;
begin
  select * into o from public.orders where id = p_id for update;
  if o.id is null then raise exception '주문을 찾을 수 없습니다.'; end if;
  if o.status = '삭제' and p_action <> 'admin_fix' then raise exception '삭제된 주문입니다.'; end if;

  if p_action = 'cancel' then
    if o.status not in ('요청','주문중') then raise exception '이미 종료된 주문입니다. (현재: %)', o.status; end if;
    if o.received_qty > 0 then raise exception '일부 입고된 주문은 취소 대신 "마감"하세요.'; end if;
    if o.requested_by is distinct from me.id and v_note = '' then raise exception '다른 사람의 요청을 취소할 때는 사유를 입력하세요.'; end if;
    update public.orders set status = '취소', closed_at = now() where id = p_id;
    perform public._order_event(p_id, '취소', v_note);

  elsif p_action = 'close' then
    if o.status <> '주문중' then raise exception '주문중 상태에서만 마감할 수 있습니다.'; end if;
    if v_note = '' then raise exception '마감 사유를 입력하세요. (예: 나머지 품절, 단종)'; end if;
    update public.orders set status = '입고완료', closed_at = now() where id = p_id;
    perform public._order_event(p_id, '마감', public._fmt_num(o.received_qty) || '/' || public._fmt_num(o.qty) || ' ' || o.unit || ' 입고 후 마감 / ' || v_note);

  elsif p_action = 'edit' then   -- 요청자 본인: 발주 전까지 수량·긴급도·사유·비고 수정
    if o.status <> '요청' then raise exception '발주 전(요청 상태)에만 수정할 수 있습니다.'; end if;
    if o.requested_by is distinct from me.id then raise exception '본인 요청만 수정할 수 있습니다.'; end if;
    if nullif(p->>'qty','') is not null then
      perform public._check_qty((p->>'qty')::numeric);
      if (p->>'qty')::numeric <> o.qty then changes := changes || ('수량 ' || public._fmt_num(o.qty) || ' → ' || public._fmt_num((p->>'qty')::numeric)); end if;
    end if;
    update public.orders set qty = coalesce(nullif(p->>'qty','')::numeric, qty), urgency = coalesce(nullif(p->>'urgency',''), urgency),
      reason = coalesce(p->>'reason', reason), note = coalesce(p->>'note', note), vendor = coalesce(p->>'vendor', vendor)
    where id = p_id;
    perform public._order_event(p_id, '수정', array_to_string(changes || nullif(v_note,''), ' / '));

  elsif p_action = 'admin_fix' then   -- 관리자 바로잡기: 바뀐 항목을 '이전 → 이후'로 기록
    if not is_admin then raise exception '관리자만 정정할 수 있습니다.'; end if;
    if v_note = '' then raise exception '정정 사유를 입력하세요.'; end if;
    if nullif(p->>'qty','') is not null and (p->>'qty')::numeric <> o.qty then
      perform public._check_qty((p->>'qty')::numeric);
      if (p->>'qty')::numeric < o.received_qty then raise exception '이미 입고된 수량(%)보다 작게 할 수 없습니다.', o.received_qty; end if;
      changes := changes || ('수량 ' || public._fmt_num(o.qty) || ' → ' || public._fmt_num((p->>'qty')::numeric));
    end if;
    if coalesce(trim(p->>'unit'),'') <> '' and trim(p->>'unit') <> o.unit then
      changes := changes || ('단위 ' || o.unit || ' → ' || trim(p->>'unit'));
    end if;
    if p ? 'vendor' and coalesce(p->>'vendor','') <> o.vendor then changes := changes || ('구매처 "' || o.vendor || '" → "' || (p->>'vendor') || '"'); end if;
    if p ? 'po_no' and coalesce(p->>'po_no','') <> o.po_no then changes := changes || ('주문번호 "' || o.po_no || '" → "' || (p->>'po_no') || '"'); end if;
    if p ? 'unit_price' and nullif(p->>'unit_price','')::numeric is distinct from o.unit_price then
      changes := changes || ('단가 ' || public._fmt_num(o.unit_price) || ' → ' || public._fmt_num(nullif(p->>'unit_price','')::numeric)); end if;
    if p ? 'expected_date' and nullif(p->>'expected_date','')::date is distinct from o.expected_date then
      changes := changes || ('도착예정 ' || coalesce(o.expected_date::text,'-') || ' → ' || coalesce(nullif(p->>'expected_date',''),'-')); end if;
    if p ? 'urgency' and coalesce(nullif(p->>'urgency',''), o.urgency) <> o.urgency then changes := changes || ('긴급도 ' || o.urgency || ' → ' || (p->>'urgency')); end if;
    if nullif(p->>'ordered_by','') is not null and (p->>'ordered_by')::uuid is distinct from o.ordered_by then
      v_new_by := (p->>'ordered_by')::uuid;
      select name into nm_old from public.profiles where id = o.ordered_by;
      select name into nm_new from public.profiles where id = v_new_by;
      if nm_new is null then raise exception '발주자로 지정할 사용자를 찾을 수 없습니다.'; end if;
      changes := changes || ('발주자 ' || coalesce(nm_old,'-') || ' → ' || nm_new);
    end if;
    if nullif(p->>'requested_by','') is not null and (p->>'requested_by')::uuid is distinct from o.requested_by then
      select name into nm_old from public.profiles where id = o.requested_by;
      select name into nm_new from public.profiles where id = (p->>'requested_by')::uuid;
      if nm_new is null then raise exception '요청자로 지정할 사용자를 찾을 수 없습니다.'; end if;
      changes := changes || ('요청자 ' || coalesce(nm_old,'-') || ' → ' || nm_new);
    end if;
    if cardinality(changes) = 0 then raise exception '바뀐 내용이 없습니다.'; end if;
    update public.orders set
      qty = coalesce(nullif(p->>'qty','')::numeric, qty),
      unit = coalesce(nullif(trim(p->>'unit'),''), unit),
      vendor = case when p ? 'vendor' then coalesce(p->>'vendor','') else vendor end,
      po_no = case when p ? 'po_no' then coalesce(p->>'po_no','') else po_no end,
      unit_price = case when p ? 'unit_price' then nullif(p->>'unit_price','')::numeric else unit_price end,
      expected_date = case when p ? 'expected_date' then nullif(p->>'expected_date','')::date else expected_date end,
      urgency = coalesce(nullif(p->>'urgency',''), urgency),
      ordered_by = coalesce(v_new_by, ordered_by),
      requested_by = coalesce(nullif(p->>'requested_by','')::uuid, requested_by)
    where id = p_id;
    -- 수량을 고쳤으면 상태도 다시 맞춤 (입고가 주문 수량에 도달 → 입고완료, 수량을 늘려 남은 것이 생김 → 주문중)
    select * into o2 from public.orders where id = p_id;
    if o2.qty <> o.qty then
      if o.status = '주문중' and o2.received_qty > 0 and o2.received_qty >= o2.qty then
        update public.orders set status = '입고완료', closed_at = now() where id = p_id;
        changes := array_append(changes, '상태 주문중 → 입고완료 (입고 수량이 주문 수량에 도달)');
      elsif o.status = '입고완료' and o2.received_qty < o2.qty then
        update public.orders set status = '주문중', closed_at = null where id = p_id;
        changes := array_append(changes, '상태 입고완료 → 주문중 (남은 수량이 생김)');
      end if;
    end if;
    perform public._order_event(p_id, '관리자 정정', array_to_string(changes, ' / ') || ' / 사유: ' || v_note);

  elsif p_action = 'delete' then
    if not is_admin then raise exception '관리자만 삭제할 수 있습니다.'; end if;
    if v_note = '' then raise exception '삭제 사유를 입력하세요.'; end if;
    if o.received_qty > 0 then raise exception '입고 기록이 있는 주문은 삭제할 수 없습니다. 마감하세요.'; end if;
    update public.orders set status = '삭제', closed_at = now() where id = p_id;
    perform public._order_event(p_id, '삭제', '이전 상태: ' || o.status || ' / 사유: ' || v_note);
  else
    raise exception '알 수 없는 작업: %', p_action;
  end if;
end $$;

-- 주문 건 입고 (부분 입고 가능). 미등록 품목이면 제품을 자동 등록
create or replace function public.receive_order(p_order bigint, p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); o public.orders; v_pid bigint; v_lot bigint; v_qty numeric := nullif(p->>'qty','')::numeric; v_unit text;
begin
  perform public._check_qty(v_qty);
  select * into o from public.orders where id = p_order for update;
  if o.id is null then raise exception '주문을 찾을 수 없습니다.'; end if;
  if o.status not in ('요청','주문중') then raise exception '요청 또는 주문중 상태에서만 입고할 수 있습니다. (현재: %)', o.status; end if;
  v_pid := public._resolve_product(o.product_id);
  if v_pid is null then
    select public._resolve_product(id) into v_pid from public.products where company = o.company and cat_no = o.cat_no;
    if v_pid is null then
      v_pid := public.save_product(jsonb_build_object('category', o.category, 'name', o.item_name, 'company', o.company,
                 'cat_no', o.cat_no, 'unit', o.unit, 'spec', o.spec));
    end if;
    update public.orders set product_id = v_pid where id = p_order;
  end if;
  -- 주문 단위와 제품 단위가 다르면 같은 숫자가 서로 다른 단위로 기록되므로 막음 (예: 2 box 주문을 ea 재고 2개로 입고)
  select unit into v_unit from public.products where id = v_pid;
  if v_unit is distinct from o.unit then
    raise exception '주문 단위(%)와 제품 단위(%)가 다릅니다. 관리자가 주문 "정정"에서 단위와 수량을 제품 단위 기준으로 고친 뒤 입고하세요.', o.unit, v_unit;
  end if;
  v_lot := public._receive_impl((p - '_lot_unit' - '_lot_factor') || jsonb_build_object('product_id', v_pid,
             'note', '주문 #' || p_order || case when coalesce(p->>'note','') <> '' then ' / ' || (p->>'note') else '' end), p_order);
  update public.orders set received_qty = received_qty + v_qty,
    status = case when received_qty + v_qty >= qty then '입고완료' else '주문중' end,
    closed_at = case when received_qty + v_qty >= qty then now() else closed_at end,
    ordered_at = coalesce(ordered_at, now()), ordered_by = coalesce(ordered_by, me.id)
  where id = p_order;
  perform public._order_event(p_order, '입고', public._fmt_num(v_qty) || ' ' || o.unit || ' (누적 ' || public._fmt_num(o.received_qty + v_qty) || '/' || public._fmt_num(o.qty) || ')');
  return v_lot;
end $$;

create or replace function public.list_orders() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  return coalesce((
    select jsonb_agg(to_jsonb(o) || jsonb_build_object(
        'requester', (select name from public.profiles where id = o.requested_by),
        'orderer', (select name from public.profiles where id = o.ordered_by),
        'stock_total', case when o.product_id is not null then public._product_total(o.product_id) end,
        'stock_available', case when o.product_id is not null then public._product_available(o.product_id) end,
        'incoming', case when o.product_id is not null then public._product_incoming(o.product_id) end,
        'min_stock', (select min_stock from public.products where id = o.product_id))
      order by case o.status when '요청' then 0 when '주문중' then 1 else 2 end,
               case o.urgency when '긴급' then 0 else 1 end, o.requested_at desc)
    from public.orders o where o.status <> '삭제' or me.role = 'admin'), '[]');
end $$;

create or replace function public.get_order(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  return (select to_jsonb(o) || jsonb_build_object(
      'requester', (select name from public.profiles where id = o.requested_by),
      'orderer', (select name from public.profiles where id = o.ordered_by),
      'events', coalesce((select jsonb_agg(jsonb_build_object('created_at', e.created_at, 'action', e.action, 'note', e.note,
                   'user_name', (select name from public.profiles where id = e.user_id)) order by e.id)
                 from public.order_events e where e.order_id = o.id), '[]'),
      'receipts', coalesce((select jsonb_agg(jsonb_build_object('created_at', t.created_at, 'qty', t.qty, 'lot_no', l.lot_no,
                   'expiry_date', l.expiry_date, 'location', public.location_path(t.to_location_id),
                   'user_name', (select name from public.profiles where id = t.user_id)) order by t.id)
                 from public.transactions t join public.lots l on l.id = t.lot_id where t.order_id = o.id), '[]'))
    from public.orders o where o.id = p_id and (o.status <> '삭제' or me.role = 'admin'));
end $$;

-- 주문 화면용: 발주자/요청자 정정 시 고를 사용자 목록 (관리자)
create or replace function public.list_people() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'active', active) order by active desc, name) from public.profiles), '[]');
end $$;

-- 출고 / 폐기
drop function if exists public.consume(bigint, bigint, numeric, text, text);
create or replace function public.consume(p_lot bigint, p_location bigint, p_qty numeric, p_note text default '', p_type text default '출고', p_purpose text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_prod bigint;
begin
  perform public._check_qty(p_qty);
  if p_type not in ('출고','폐기') then raise exception '잘못된 유형'; end if;
  select product_id into v_prod from public.lots where id = p_lot;
  perform public._add_stock(p_lot, p_location, -p_qty);
  insert into public.transactions(user_id, type, product_id, lot_id, from_location_id, qty, note, purpose)
  values (me.id, p_type, v_prod, p_lot, p_location, p_qty, coalesce(p_note,''), trim(coalesce(p_purpose,'')));
end $$;

-- ---------- 하위 단위로 출고 (DB 버전 17) ----------
-- 예: 1 box = 5 pkg 로 쓰는 제품에서 box 만 있을 때 1 pkg 를 출고 → box 를 필요한 만큼만 풀고(소분) 그 pkg 에서 출고.
-- 기록은 손으로 할 때와 같게 소분 1건 + 출고 1건이 남는다.
-- 이 제품에서 p_unit 단위가 갖는 환산값(factor). p_parent 의 하위로 만든 적이 있으면 그 값을, 아니면 가장 많이 쓴 값을 씀
create or replace function public._sub_factor(p_product bigint, p_unit text, p_parent bigint default null) returns numeric
language sql stable security definer set search_path = public as $$
  select factor from public.lots where product_id = p_product and unit = p_unit
  group by factor order by count(*) filter (where parent_lot_id = p_parent) desc, count(*) desc, factor limit 1;
$$;

-- 풀어서 쓸 수 있는 상위 단위 재고 (FEFO 순서). per = 상위 단위 1개당 p_unit 개수. 1개 미만으로 남은 것 · 만료 · 보류 · 폐기대기는 제외
create or replace function public._fefo_parents(p_product bigint, p_unit text, p_location bigint)
returns table(lot_id bigint, location_id bigint, qty numeric, lot_no text, expiry_date date, status text, unit text, per numeric)
language sql stable security definer set search_path = public as $$
  with tf as (select public._sub_factor(p_product, p_unit, null) as f)
  select s.lot_id, s.location_id, s.qty, l.lot_no, l.expiry_date, l.status, l.unit, tf.f / l.factor
  from public.stock s join public.lots l on l.id = s.lot_id cross join tf
  where l.product_id = p_product and l.unit <> p_unit and tf.f is not null and l.factor < tf.f and s.qty >= 1
    and l.status not in ('보류','폐기대기')
    and (l.expiry_date is null or l.expiry_date >= public._today())
    and (p_location is null or s.location_id in (select public._loc_descendants(p_location)))
  order by l.expiry_date nulls last, case when l.status in ('개봉(사용중)','소분') then 0 else 1 end, l.factor desc, l.received_date, l.id, s.location_id;
$$;

-- 재고 한 줄에서 하위 단위로 출고. p_unit 이 그 줄의 단위와 같으면 보통 출고와 같음.
-- 같은 위치에 이미 풀어 둔 것이 있으면 그것부터 쓰고, 모자라는 만큼만 상위 단위를 풂. p_dry = true 면 계산만 해서 돌려줌(미리보기)
create or replace function public.consume_unit(p_lot bigint, p_location bigint, p_qty numeric, p_unit text,
  p_note text default '', p_purpose text default '', p_dry boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); src public.lots; v_unit text := trim(coalesce(p_unit,'')); v_tf numeric; k numeric;
  v_child bigint; v_new bigint; e numeric := 0; b numeric := 0; n numeric := 0;
begin
  select * into src from public.lots where id = p_lot;
  if src.id is null then raise exception '재고단위를 찾을 수 없습니다.'; end if;
  if v_unit = '' or v_unit = src.unit then
    if not p_dry then perform public.consume(p_lot, p_location, p_qty, p_note, '출고', p_purpose); end if;
    return jsonb_build_object('unit', src.unit, 'opened', 0);
  end if;
  v_tf := public._sub_factor(src.product_id, v_unit, src.id);
  if v_tf is null or v_tf <= src.factor then
    raise exception '이 제품은 1 % 이(가) 몇 % 인지 정해진 적이 없습니다. 먼저 작업 메뉴의 소분으로 한 번 나눠 주세요.', src.unit, v_unit;
  end if;
  k := v_tf / src.factor;
  if not p_dry then perform 1 from public.lots where id = p_lot for update; end if;
  select id into v_child from public.lots
   where product_id = src.product_id and lot_no = src.lot_no and expiry_date is not distinct from src.expiry_date
     and status = '소분' and unit = v_unit and factor = v_tf and parent_lot_id = src.id
   order by id limit 1;
  if v_child is not null then
    select coalesce((select qty from public.stock where lot_id = v_child and location_id = p_location), 0) into e;
  end if;
  select coalesce((select qty from public.stock where lot_id = p_lot and location_id = p_location), 0) into b;
  if coalesce(p_qty, 0) > 0 then n := ceil(greatest(p_qty - e, 0) / k); end if;
  if p_dry then
    return jsonb_build_object('unit', v_unit, 'from_unit', src.unit, 'per', k, 'have', e, 'boxes', b, 'max', e + floor(b) * k,
      'opened', n, 'left', e + n * k - coalesce(p_qty, 0), 'short', n > floor(b));
  end if;
  perform public._check_qty(p_qty);
  if n > floor(b) then
    raise exception '재고가 부족합니다. 이 위치에서 쓸 수 있는 양은 최대 % % 입니다. (풀어 둔 것 % % + % % × %)',
      public._fmt_num(e + floor(b) * k), v_unit, public._fmt_num(e), v_unit, public._fmt_num(floor(b)), src.unit, public._fmt_num(k);
  end if;
  if n > 0 then
    v_new := public.aliquot(p_lot, p_location, n, p_location, n * k, v_unit,
               '출고를 위해 자동으로 풂 (1 ' || src.unit || ' = ' || public._fmt_num(k) || ' ' || v_unit || ')');
    if v_child is not null and v_new <> v_child then
      raise exception '단위 환산이 맞지 않아 자동으로 풀 수 없습니다. 작업 메뉴의 소분으로 먼저 나눈 뒤 출고해 주세요.';
    end if;
    v_child := v_new;
  end if;
  perform public.consume(v_child, p_location, p_qty, p_note, '출고', p_purpose);
  return jsonb_build_object('unit', v_unit, 'from_unit', src.unit, 'per', k, 'opened', n, 'left', e + n * k - p_qty, 'child_lot', v_child);
end $$;

-- 반납: 출고 기록 하나를 골라, 쓰지 않은 수량을 원래 Lot · 원래 위치로 되돌림 (입고와 구분되는 '반납' 기록, 원래 출고와 연결)
--  · 그 출고의 수량까지만 (여러 번 나눠도 합계가 넘지 않음)  · 다른 사람의 출고는 사유 필수  · 실사에서 처리된 출고는 대상 아님
create or replace function public.return_stock(p_tx bigint, p_qty numeric, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); t public.transactions; v_prod bigint; v_done numeric; v_left numeric; v_unit text;
begin
  perform public._check_qty(p_qty);
  select * into t from public.transactions where id = p_tx;
  if t.id is null then raise exception '출고 기록을 찾을 수 없습니다.'; end if;
  if t.type <> '출고' then raise exception '출고 기록만 반납할 수 있습니다. (이 기록: %)', t.type; end if;
  if t.purpose = '실사 확인' then raise exception '실사에서 처리된 출고는 반납할 수 없습니다. 수량이 다르면 실사로 맞추세요.'; end if;
  select product_id, unit into v_prod, v_unit from public.lots where id = t.lot_id for update;   -- 같은 Lot의 반납을 한 줄로 세움
  if v_prod is null then raise exception '재고단위를 찾을 수 없습니다.'; end if;
  select coalesce(sum(qty), 0) into v_done from public.transactions where ref_tx_id = t.id and type = '반납';
  v_left := t.qty - v_done;
  if v_left <= 0 then raise exception '이 출고는 이미 모두 반납되었습니다. (출고 % %)', public._fmt_num(t.qty), v_unit; end if;
  if p_qty > v_left then
    raise exception '반납할 수 있는 수량은 % %까지입니다. (출고 %, 이미 반납 %)',
      public._fmt_num(v_left), v_unit, public._fmt_num(t.qty), public._fmt_num(v_done);
  end if;
  if t.user_id is distinct from me.id and trim(coalesce(p_note,'')) = '' then
    raise exception '다른 사람의 출고를 반납할 때는 사유를 적어 주세요.';
  end if;
  if not exists (select 1 from public.locations where id = t.from_location_id and active) then
    raise exception '원래 위치 "%"이(가) 숨김 상태라 되돌릴 수 없습니다. 관리 > 보관위치에서 복원한 뒤 다시 하거나, 다른 위치에 입고로 넣어 주세요.',
      public.location_path(t.from_location_id);
  end if;
  perform public._add_stock(t.lot_id, t.from_location_id, p_qty);
  insert into public.transactions(user_id, type, product_id, lot_id, to_location_id, qty, note, purpose, ref_tx_id)
  values (me.id, '반납', v_prod, t.lot_id, t.from_location_id, p_qty, trim(coalesce(p_note,'')), t.purpose, t.id);
  perform public._refresh_acks(v_prod);
  return jsonb_build_object('returned', p_qty, 'left', v_left - p_qty);
end $$;

-- 위치 이동
create or replace function public.move_stock(p_lot bigint, p_from bigint, p_to bigint, p_qty numeric, p_note text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_prod bigint;
begin
  perform public._check_qty(p_qty);
  if p_from = p_to then raise exception '같은 위치로는 이동할 수 없습니다.'; end if;
  if not exists (select 1 from public.locations where id = p_to and active) then raise exception '이동할 위치가 올바르지 않습니다.'; end if;
  select product_id into v_prod from public.lots where id = p_lot;
  perform public._add_stock(p_lot, p_from, -p_qty);
  perform public._add_stock(p_lot, p_to, p_qty);
  insert into public.transactions(user_id, type, product_id, lot_id, from_location_id, to_location_id, qty, note)
  values (me.id, '이동', v_prod, p_lot, p_from, p_to, p_qty, coalesce(p_note,''));
end $$;

-- 소분: 원본 p_src_qty 를 꺼내 새 단위 p_count 개로 나눠 p_to 위치에 보관
create or replace function public.aliquot(
  p_lot bigint, p_from bigint, p_src_qty numeric, p_to bigint, p_count numeric, p_unit text, p_note text default ''
) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); src public.lots; v_child bigint;
begin
  perform public._check_qty(p_src_qty);
  perform public._check_qty(p_count);
  if coalesce(trim(p_unit),'') = '' then raise exception '소분 단위를 입력하세요.'; end if;
  if not exists (select 1 from public.locations where id = p_to and active) then raise exception '보관할 위치가 올바르지 않습니다.'; end if;
  select * into src from public.lots where id = p_lot;
  v_child := public._find_or_create_lot(src.product_id, src.lot_no, src.expiry_date, '소분', trim(p_unit),
               src.factor * p_count / p_src_qty, src.id, '', public._today(), me.id);
  perform public._add_stock(p_lot, p_from, -p_src_qty);
  perform public._add_stock(v_child, p_to, p_count);
  insert into public.transactions(user_id, type, product_id, lot_id, from_location_id, to_location_id, qty, child_lot_id, child_qty, note)
  values (me.id, '소분', src.product_id, p_lot, p_from, p_to, p_src_qty, v_child, p_count, coalesce(p_note,''));
  return v_child;
end $$;

-- 관리상태 변경 (예: 미개봉 5개 중 1개를 '개봉(사용중)'으로 분리)
create or replace function public.change_status(p_lot bigint, p_location bigint, p_qty numeric, p_status text, p_note text default '')
returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); src public.lots; v_new bigint;
begin
  perform public._check_qty(p_qty);
  select * into src from public.lots where id = p_lot;
  p_status := public._norm_status(p_status);
  if src.status = p_status then raise exception '이미 같은 상태입니다.'; end if;
  v_new := public._find_or_create_lot(src.product_id, src.lot_no, src.expiry_date, p_status, src.unit,
             src.factor, src.parent_lot_id, src.note, src.received_date, me.id);
  perform public._add_stock(p_lot, p_location, -p_qty);
  perform public._add_stock(v_new, p_location, p_qty);
  insert into public.transactions(user_id, type, product_id, lot_id, from_location_id, to_location_id, qty, child_lot_id, child_qty, note)
  values (me.id, '상태변경', src.product_id, p_lot, p_location, p_location, p_qty, v_new, p_qty,
          src.status || ' → ' || p_status || case when coalesce(p_note,'') <> '' then ' / ' || p_note else '' end);
  perform public._refresh_acks(src.product_id);   -- 보류 해제 등으로 부족이 풀리면 확인 기록 정리
  return v_new;
end $$;

-- 실사 조정 (실제 수량으로 맞춤)
create or replace function public.adjust_stock(p_lot bigint, p_location bigint, p_new_qty numeric, p_note text default '')
returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); cur numeric; v_prod bigint;
begin
  if p_new_qty is null or p_new_qty < 0 then raise exception '수량은 0 이상이어야 합니다.'; end if;
  if p_new_qty > 1000000000 then raise exception '수량이 너무 큽니다. 입력값을 확인하세요. (%)', p_new_qty; end if;
  select product_id into v_prod from public.lots where id = p_lot for update;   -- 먼저 잠금
  if v_prod is null then raise exception '재고단위를 찾을 수 없습니다.'; end if;
  select coalesce((select qty from public.stock where lot_id = p_lot and location_id = p_location for update), 0) into cur;
  if cur = p_new_qty then return; end if;
  perform public._add_stock(p_lot, p_location, p_new_qty - cur);
  insert into public.transactions(user_id, type, product_id, lot_id, to_location_id, qty, note)
  values (me.id, '실사조정', v_prod, p_lot, p_location, p_new_qty - cur,
          public._fmt_num(cur) || ' → ' || public._fmt_num(p_new_qty) || case when coalesce(p_note,'') <> '' then ' / ' || p_note else '' end);
  perform public._refresh_acks(v_prod);
end $$;

-- FEFO 출고 계획 (변경 없음). p_qty 가 null 이면 후보 전체(최대 100) 반환
create or replace function public.fefo_plan(p_product bigint, p_qty numeric default null, p_unit text default null, p_location bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_unit text; remaining numeric := p_qty; out jsonb := '[]'; c record; take numeric; v_n numeric; v_openable numeric := 0;
begin
  perform public._me();
  select coalesce(nullif(p_unit,''), unit) into v_unit from public.products where id = p_product;
  for c in select * from public._fefo_candidates(p_product, v_unit, p_location) limit 100 loop
    exit when remaining is not null and remaining <= 0;
    take := case when remaining is null then c.qty else least(c.qty, remaining) end;
    out := out || jsonb_build_object('lot_id', c.lot_id, 'location_id', c.location_id, 'location_path', public.location_path(c.location_id),
             'available', c.qty, 'take', take, 'lot_no', c.lot_no, 'expiry_date', c.expiry_date, 'status', c.status, 'unit', c.unit, 'rank', c.rank);
    if remaining is not null then remaining := remaining - take; end if;
  end loop;
  -- 모자라면 상위 단위(예: box)를 풀어서 채움. 이미 풀어 둔 것을 먼저 쓰고, 그다음 유효기간이 빠른 상위 단위부터
  for c in select * from public._fefo_parents(p_product, v_unit, p_location) limit 100 loop
    v_openable := v_openable + floor(c.qty) * c.per;
    continue when remaining is null or remaining <= 0;
    v_n := least(ceil(remaining / c.per), floor(c.qty));
    take := least(v_n * c.per, remaining);
    out := out || jsonb_build_object('lot_id', c.lot_id, 'location_id', c.location_id, 'location_path', public.location_path(c.location_id),
             'available', c.qty, 'take', take, 'lot_no', c.lot_no, 'expiry_date', c.expiry_date, 'status', c.status, 'unit', c.unit,
             'open', v_n, 'per', c.per, 'left', v_n * c.per - take);
    remaining := remaining - take;
  end loop;
  return jsonb_build_object('unit', v_unit, 'allocations', out, 'shortage', greatest(coalesce(remaining, 0), 0), 'openable', v_openable);
end $$;

-- FEFO 출고: 유효기간이 빠른 재고부터 자동으로 차감. 부족하면 전체 취소.
drop function if exists public.issue_fefo(bigint, numeric, text, bigint, text);
create or replace function public.issue_fefo(p_product bigint, p_qty numeric, p_unit text default null, p_location bigint default null, p_note text default '', p_purpose text default '')
returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_unit text; remaining numeric := p_qty; c record; avail numeric; take numeric; out jsonb := '[]';
  v_n numeric; v_child bigint;
begin
  perform public._check_qty(p_qty);
  select coalesce(nullif(p_unit,''), unit) into v_unit from public.products where id = p_product;
  if v_unit is null then raise exception '제품을 찾을 수 없습니다.'; end if;
  for c in select * from public._fefo_candidates(p_product, v_unit, p_location) loop
    exit when remaining <= 0;
    perform 1 from public.lots where id = c.lot_id for update;          -- 잠근 뒤 최신 수량 다시 읽기
    select qty into avail from public.stock where lot_id = c.lot_id and location_id = c.location_id for update;
    take := least(coalesce(avail, 0), remaining);
    continue when take <= 0;
    perform public._add_stock(c.lot_id, c.location_id, -take);
    insert into public.transactions(user_id, type, product_id, lot_id, from_location_id, qty, note, purpose)
    values (me.id, '출고', p_product, c.lot_id, c.location_id, take, 'FEFO' || case when coalesce(p_note,'') <> '' then ' / ' || p_note else '' end,
            trim(coalesce(p_purpose,'')));
    out := out || jsonb_build_object('lot_id', c.lot_id, 'lot_no', c.lot_no, 'expiry_date', c.expiry_date,
             'location_path', public.location_path(c.location_id), 'take', take, 'unit', v_unit);
    remaining := remaining - take;
  end loop;
  -- 모자라면 상위 단위(예: box)를 필요한 만큼만 풀어서 채움 (소분 기록 + 출고 기록)
  if remaining > 0 then
    for c in select * from public._fefo_parents(p_product, v_unit, p_location) loop
      exit when remaining <= 0;
      perform 1 from public.lots where id = c.lot_id for update;
      select qty into avail from public.stock where lot_id = c.lot_id and location_id = c.location_id for update;
      v_n := least(ceil(remaining / c.per), floor(coalesce(avail, 0)));
      continue when v_n <= 0;
      v_child := public.aliquot(c.lot_id, c.location_id, v_n, c.location_id, v_n * c.per, v_unit,
                   'FEFO 출고를 위해 자동으로 풂 (1 ' || c.unit || ' = ' || public._fmt_num(c.per) || ' ' || v_unit || ')');
      take := least(v_n * c.per, remaining);
      perform public._add_stock(v_child, c.location_id, -take);
      insert into public.transactions(user_id, type, product_id, lot_id, from_location_id, qty, note, purpose)
      values (me.id, '출고', p_product, v_child, c.location_id, take, 'FEFO' || case when coalesce(p_note,'') <> '' then ' / ' || p_note else '' end,
              trim(coalesce(p_purpose,'')));
      out := out || jsonb_build_object('lot_id', v_child, 'lot_no', c.lot_no, 'expiry_date', c.expiry_date,
               'location_path', public.location_path(c.location_id), 'take', take, 'unit', v_unit, 'opened', v_n, 'from_unit', c.unit);
      remaining := remaining - take;
    end loop;
  end if;
  if remaining > 0 then
    raise exception '사용 가능한 재고가 부족합니다. (% % 부족 · 만료/보류/폐기대기 재고는 제외됨)', remaining, v_unit;
  end if;
  return out;
end $$;

-- 장부 대조: 기록(transactions)만으로 재계산한 수량과 현재 재고가 일치하는지 검사
create or replace function public.ledger_check() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare bad jsonb; n int;
begin
  perform public._me();
  with mv(lot_id, loc, q) as (
    select lot_id, to_location_id, qty from public.transactions where type in ('입고','반납')
    union all select lot_id, from_location_id, -qty from public.transactions where type in ('출고','폐기','이동','소분','상태변경')
    union all select lot_id, to_location_id, qty from public.transactions where type = '이동'
    union all select child_lot_id, to_location_id, child_qty from public.transactions where type in ('소분','상태변경')
    union all select lot_id, to_location_id, qty from public.transactions where type = '실사조정'
  ), led as (select lot_id, loc, sum(q) q from mv group by 1, 2),
  cmp as (
    select coalesce(led.lot_id, s.lot_id) lot_id, coalesce(led.loc, s.location_id) loc,
           coalesce(led.q, 0) ledger_qty, coalesce(s.qty, 0) stock_qty
    from led full join public.stock s on s.lot_id = led.lot_id and s.location_id = led.loc
  )
  select coalesce(jsonb_agg(jsonb_build_object('lot_id', lot_id, 'location', public.location_path(loc),
           'ledger_qty', ledger_qty, 'stock_qty', stock_qty)), '[]'), (select count(*) from cmp)
    into bad, n
  from cmp where ledger_qty <> stock_qty;
  return jsonb_build_object('ok', jsonb_array_length(bad) = 0, 'checked', n, 'mismatches', bad);
end $$;

-- 재고단위 정보 수정 (Lot 번호 / 유효기간 / 비고)
create or replace function public.update_lot(p jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare old public.lots; v_detail text; v_name text;
begin
  perform public._me();
  select * into old from public.lots where id = (p->>'id')::bigint for update;
  if old.id is null then raise exception '재고단위를 찾을 수 없습니다.'; end if;
  update public.lots set
    lot_no = coalesce(trim(p->>'lot_no'), lot_no),
    expiry_date = case when p ? 'expiry_date' then nullif(p->>'expiry_date','')::date else expiry_date end,
    note = coalesce(p->>'note', note)
  where id = old.id;
  perform public._refresh_acks(old.product_id);   -- 유효기간 수정으로 부족이 풀리면 확인 기록 정리
  select public._diff(to_jsonb(old), to_jsonb(n), '{"lot_no":"Lot","expiry_date":"유효기간","note":"비고"}') into v_detail
    from public.lots n where n.id = old.id;
  select name into v_name from public.products where id = old.product_id;
  if v_detail is not null then
    perform public._audit('Lot', old.id::text, v_name || ' / Lot ' || coalesce(nullif(old.lot_no,''), '-'), '수정', v_detail);
  end if;
end $$;

-- ---------- 경고 확인 ----------------------------------------------

create or replace function public.ack_alert(p_key text, p_note text default '') returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  insert into public.alert_acks(alert_key, user_id, note) values (p_key, me.id, coalesce(p_note,''))
  on conflict (alert_key) do update set user_id = excluded.user_id, acked_at = now(), note = excluded.note;
end $$;

create or replace function public.unack_alert(p_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public._me();
  delete from public.alert_acks where alert_key = p_key;
end $$;

-- ---------- 엑셀 일괄 등록 -----------------------------------------
-- rows: [{category,name,company,cat_no,unit,qty,lot_no,expiry_date,status,location,spec,cas_no,hazard,description,min_stock,note}]
-- location: "냉동고 -20 > 선반 1 > 박스 A" 형식. 없으면 자동 생성.

drop function if exists public._location_by_path(text, text);   -- 버전 8 의 모양
create or replace function public._location_by_path(p_path text) returns bigint
language plpgsql security definer set search_path = public as $$
declare part text; cur bigint := null; nxt bigint; v_active boolean;
begin
  if coalesce(trim(p_path),'') = '' then return null; end if;
  foreach part in array regexp_split_to_array(p_path, '\s*>\s*') loop
    part := trim(part);
    continue when part = '';
    nxt := null; v_active := null;
    select id, active into nxt, v_active from public.locations where parent_id is not distinct from cur and name = part;
    if nxt is not null and not v_active then
      raise exception '"%" 은(는) 숨긴 보관위치입니다. 관리 > 보관위치에서 되살리거나 다른 위치를 쓰세요.', part;
    end if;
    if nxt is null then
      insert into public.locations(parent_id, name, kind) values (cur, part, public._guess_location_kind(part)) returning id into nxt;
      perform public._audit('보관위치', nxt::text, public.location_path(nxt), '추가', '엑셀 일괄등록으로 자동 생성');
    end if;
    cur := nxt;
  end loop;
  return cur;
end $$;

-- 이름 비교용: 대소문자·띄어쓰기 차이 무시 (엑셀 화면 미리보기의 normKey 와 같은 규칙)
create or replace function public._norm_key(t text) returns text
language sql immutable as $$
  select lower(regexp_replace(coalesce(t, ''), '[[:space:]' || chr(160) || chr(12288) || ']+', '', 'g'));
$$;

drop function if exists public.import_rows(jsonb);
create or replace function public.import_rows(rows jsonb, p_skip_errors boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); r jsonb; i int := 0; v_prod bigint; v_loc bigint;
        n_prod int := 0; n_recv int := 0; v_qty numeric; errs jsonb := '[]'; ok int := 0;
        v_n int; v_cats text; v_code text; v_parts text[]; v_base text; v_unit text; v_factor numeric; m text[]; v_punit text;
begin
  for r in select * from jsonb_array_elements(rows) loop
    i := i + 1;
    begin   -- 줄마다 저장점: 실패한 줄만 되돌림
      v_prod := null;
      -- 단위: "box" 또는 위치처럼 "box > 10 pkg" (상위 1개에 든 개수 + 하위 단위, 여러 단계 가능).
      -- 맨 앞이 제품의 기본 단위, 수량은 맨 끝 단위 기준 → 소분된 재고와 같은 형태(단위 pkg, 1 box = 10 pkg)로 입고
      v_parts := string_to_array(coalesce(r->>'unit', ''), '>');
      v_base := trim(v_parts[1]); v_unit := v_base; v_factor := 1;
      for k in 2 .. coalesce(array_length(v_parts, 1), 1) loop
        m := regexp_match(trim(v_parts[k]), '^([0-9]+([.][0-9]+)?)[[:space:]]*([^[:space:]].*)$');
        if m is null or m[1]::numeric <= 0 then
          raise exception '단위 "%": 하위 단위 앞에 상위 단위 1개에 든 개수를 적으세요. (예: box > 10 pkg)', trim(r->>'unit');
        end if;
        v_factor := v_factor * m[1]::numeric;
        v_unit := trim(m[3]);
      end loop;
      r := r || jsonb_build_object('unit', coalesce(v_base, ''));
      if coalesce(trim(r->>'cat_no'), '') <> '' then
        -- Cat# 있음: 회사 + Cat# 가 같아야 같은 제품 (Cat# 가 다르면 이름이 같아도 다른 제품)
        select public._resolve_product(id) into v_prod from public.products where company = trim(r->>'company') and cat_no = trim(r->>'cat_no');
      else
        -- Cat# 없음: 회사 + 제품명(대소문자·띄어쓰기 무시)이 같은 제품에 추가. 여러 개면 어느 것인지 알 수 없으므로 오류
        select count(*), min(id), string_agg(cat_no, ', ' order by cat_no) into v_n, v_prod, v_cats
          from public.products
         where merged_into is null
           and public._norm_key(company) = public._norm_key(r->>'company') and public._norm_key(name) = public._norm_key(r->>'name');
        if v_n > 1 then
          raise exception '회사·제품명이 같은 제품이 %개 있습니다 (Cat# %). 어느 제품인지 Cat#를 적어 주세요.', v_n, v_cats;
        end if;
        if v_prod is null then
          v_code := public._auto_cat_no(r->>'company');
          r := r || jsonb_build_object('cat_no', v_code);
        end if;
      end if;
      if v_prod is null then
        v_prod := public.save_product(r - 'id');
        n_prod := n_prod + 1;
      else
        select unit into v_punit from public.products where id = v_prod;
        if lower(v_punit) <> lower(v_base) then
          raise exception '이 제품의 기본 단위는 "%"입니다. 단위를 "%"로 적거나, 하위 단위면 "% > 개수 %"처럼 적으세요.', v_punit, v_punit, v_punit, v_unit;
        end if;
        v_base := v_punit;
        if v_factor = 1 then v_unit := v_punit; end if;
      end if;
      v_qty := coalesce(nullif(r->>'qty','')::numeric, 0);
      if v_qty > 0 then
        v_loc := public._location_by_path(r->>'location');
        if v_loc is null then raise exception '수량이 있으면 보관위치가 필요합니다.'; end if;
        perform public._receive_impl(jsonb_build_object('product_id', v_prod, 'lot_no', r->>'lot_no',
                 'expiry_date', r->>'expiry_date', 'status', r->>'status', 'location_id', v_loc,
                 'qty', v_qty, 'note', '엑셀 일괄등록', '_lot_unit', v_unit, '_lot_factor', v_factor), null);
        n_recv := n_recv + 1;
      end if;
      ok := ok + 1;
    exception when others then
      if not p_skip_errors then raise exception '%행: %', coalesce(r->>'_row', i::text), sqlerrm; end if;
      errs := errs || jsonb_build_object('row', coalesce((r->>'_row')::int, i), 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('rows', i, 'ok', ok, 'new_products', n_prod, 'received', n_recv, 'errors', errs);
end $$;

-- ---------- 관리자 기능 --------------------------------------------

create or replace function public.save_location(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_parent bigint := nullif(p->>'parent_id','')::bigint; old public.locations; o jsonb; n jsonb; v_detail text;
  v_kind text := trim(coalesce(p->>'kind',''));
begin
  perform public._require_admin();
  if coalesce(trim(p->>'name'),'') = '' then raise exception '위치 이름을 입력하세요.'; end if;
  if v_kind <> '' and not (v_kind = any(public._location_kinds())) then
    raise exception '보관위치 종류 "%"은(는) 없습니다. (%)', v_kind, array_to_string(public._location_kinds(), ', ');
  end if;
  begin
    if (p->>'id') is null then
      -- 종류를 보내지 않으면 이름으로 추천 (순서 바꾸기·옮기기처럼 종류 없이 저장하는 호출은 기존 종류를 유지)
      insert into public.locations(parent_id, name, note, sort_order, kind)
      values (v_parent, trim(p->>'name'), coalesce(p->>'note',''), coalesce((p->>'sort_order')::int, 0),
              case when p ? 'kind' then v_kind else public._guess_location_kind(p->>'name') end)
      returning id into v_id;
      perform public._audit('보관위치', v_id::text, public.location_path(v_id), '추가', '');
    else
      v_id := (p->>'id')::bigint;
      select * into old from public.locations where id = v_id for update;
      -- 자기 자신이나 하위 위치 밑으로 옮기는 것 방지
      if v_parent is not null and exists (
          with recursive d(id) as (select v_id union all select l.id from public.locations l join d on l.parent_id = d.id)
          select 1 from d where id = v_parent) then
        raise exception '자기 자신이나 하위 위치 밑으로 옮길 수 없습니다.';
      end if;
      -- 숨기기는 삭제와 같은 조건: 재고나 사용 중인 하위 위치가 있으면 안 됨
      if old.active and (p->>'active')::boolean is false then
        if exists (select 1 from public.stock where location_id = v_id and qty > 0) then
          raise exception '재고가 남아 있는 위치는 숨길 수 없습니다. 먼저 이동하세요.';
        end if;
        if exists (select 1 from public.locations where parent_id = v_id and active) then
          raise exception '하위 위치가 있습니다. 하위 위치를 먼저 정리하세요.';
        end if;
        if exists (select 1 from public.equipment where (location_id = v_id or linked_location_id = v_id) and status <> '폐기') then
          raise exception '장비가 놓여 있거나 장비와 연동된 위치는 숨길 수 없습니다. 장비 메뉴에서 먼저 옮기거나 연동을 푸세요.';
        end if;
      end if;
      o := jsonb_build_object('name', old.name, 'parent', coalesce(public.location_path(old.parent_id), '(최상위)'), 'note', old.note, 'active', old.active,
                              'kind', coalesce(nullif(old.kind, ''), '(없음)'));
      update public.locations set parent_id = v_parent, name = trim(p->>'name'),
        note = coalesce(p->>'note',''), sort_order = coalesce((p->>'sort_order')::int, sort_order),
        active = coalesce((p->>'active')::boolean, active),
        kind = case when p ? 'kind' then v_kind else kind end
      where id = v_id;
      select jsonb_build_object('name', name, 'parent', coalesce(public.location_path(parent_id), '(최상위)'), 'note', note, 'active', active,
                                'kind', coalesce(nullif(kind, ''), '(없음)'))
        into n from public.locations where id = v_id;
      v_detail := public._diff(o, n, '{"name":"이름","parent":"상위 위치","note":"메모","active":"사용","kind":"종류"}');
      if v_detail is not null then perform public._audit('보관위치', v_id::text, public.location_path(v_id), '수정', v_detail); end if;
    end if;
  exception when unique_violation then
    if exists (select 1 from public.locations where parent_id is not distinct from v_parent and name = trim(p->>'name') and not active) then
      raise exception '같은 이름의 숨긴 위치가 있습니다. 새로 만들지 말고 되살려 쓰세요. (관리 > 보관위치에서 "숨김" 표시된 위치를 수정해 사용으로 변경)';
    end if;
    raise exception '같은 위치 아래에 같은 이름이 이미 있습니다.';
  end;
  return v_id;
end $$;

create or replace function public.delete_location(p_id bigint) returns text
language plpgsql security definer set search_path = public as $$
declare v_path text := public.location_path(p_id);
begin
  perform public._require_admin();
  if exists (select 1 from public.stock where location_id = p_id and qty > 0) then
    raise exception '재고가 남아 있는 위치는 삭제할 수 없습니다. 먼저 이동하세요.';
  end if;
  if exists (select 1 from public.locations where parent_id = p_id and active) then
    raise exception '하위 위치가 있습니다. 하위 위치를 먼저 정리하세요.';
  end if;
  if exists (select 1 from public.equipment where (location_id = p_id or linked_location_id = p_id) and status <> '폐기') then
    raise exception '장비가 놓여 있거나 장비와 연동된 위치는 삭제할 수 없습니다. 장비 메뉴에서 먼저 옮기거나 연동을 푸세요.';
  end if;
  -- 한 번이라도 쓰인 위치(입출고·실사 기록, 하위 위치)는 기록 보존을 위해 숨김. 전혀 쓰이지 않은 위치만 완전히 삭제
  -- (예전에는 '추가' 변경 이력이 있다는 이유로 항상 숨김이 되어, 잘못 만든 위치도 지울 수 없고 같은 이름을 다시 쓸 수 없었음)
  if not (exists (select 1 from public.transactions where from_location_id = p_id or to_location_id = p_id)
     or exists (select 1 from public.locations where parent_id = p_id)
     or exists (select 1 from public.stocktakes where location_id = p_id or p_id = any(location_ids))
     or exists (select 1 from public.stocktake_items where location_id = p_id)) then
    begin
      delete from public.locations where id = p_id;
      perform public._audit('보관위치', p_id::text, v_path, '삭제', '사용 기록이 없어 완전히 삭제');
      return 'deleted';
    exception when foreign_key_violation then null;   -- 다른 기록이 참조 중이면 아래에서 숨김 처리
    end;
  end if;
  update public.locations set active = false where id = p_id;   -- 기록 보존을 위해 숨김 처리
  perform public._audit('보관위치', p_id::text, v_path, '숨김', '');
  return 'hidden';
end $$;

create or replace function public.list_users() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((select jsonb_agg(to_jsonb(p) order by p.active, p.created_at) from public.profiles p), '[]');
end $$;

create or replace function public.update_user(p_id uuid, p_role text, p_active boolean, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare old public.profiles; v_detail text;
begin
  perform public._require_admin();
  perform 1 from public.profiles where role = 'admin' for update;   -- 관리자 변경을 한 번에 하나씩 (동시에 서로 내려 관리자가 0명이 되는 것 방지)
  if p_role not in ('admin','member') then raise exception '잘못된 권한'; end if;
  if p_id = auth.uid() and (not p_active or p_role <> 'admin') then
    raise exception '자기 자신의 관리자 권한이나 사용 상태는 바꿀 수 없습니다. 다른 관리자에게 요청하세요.';
  end if;
  select * into old from public.profiles where id = p_id for update;
  update public.profiles set role = p_role, active = p_active, name = coalesce(nullif(trim(p_name),''), name)
  where id = p_id;
  if not exists (select 1 from public.profiles where role = 'admin' and active) then
    raise exception '활성 관리자가 최소 1명은 있어야 합니다.';
  end if;
  select public._diff(
      jsonb_build_object('name', old.name, 'role', case old.role when 'admin' then '관리자' else '일반' end, 'active', case when old.active then '사용' else '사용 안 함(승인 대기)' end),
      jsonb_build_object('name', n.name, 'role', case n.role when 'admin' then '관리자' else '일반' end, 'active', case when n.active then '사용' else '사용 안 함(승인 대기)' end),
      '{"name":"이름","role":"권한","active":"상태"}') into v_detail
    from public.profiles n where n.id = p_id;
  if v_detail is not null then perform public._audit('사용자', p_id::text, coalesce(old.name,'') || ' (' || public._login_id(old.email) || ')', '수정', v_detail); end if;
end $$;

create or replace function public.update_my_name(p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare v_old text;
begin
  perform public._me();   -- 승인된 사용자만 (승인 대기 계정이 변경 이력을 채우는 것 방지)
  if coalesce(trim(p_name),'') = '' then raise exception '이름을 입력하세요.'; end if;
  if length(trim(p_name)) > 50 then raise exception '이름은 50자 이내로 입력하세요.'; end if;
  select name into v_old from public.profiles where id = auth.uid();
  update public.profiles set name = trim(p_name) where id = auth.uid();
  if v_old is distinct from trim(p_name) then
    perform public._audit('사용자', auth.uid()::text, trim(p_name), '이름 변경', '이름: ' || coalesce(v_old,'') || ' → ' || trim(p_name));
  end if;
end $$;

-- ---------- 제품 합치기 (관리자) ---------------------------------------
-- 중복 의심 묶음: ① 회사 + 제품명이 같음(대소문자·띄어쓰기 무시)  ② Cat# 가 같고 회사 표기만 다름
-- dismissed = 묶음 안의 모든 쌍이 "같은 제품 아님"으로 표시됨 (새 제품이 끼면 다시 나타남)
create or replace function public.merge_candidates() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object('kind', g.kind, 'ids', g.ids,
             'dismissed', not exists (
               select 1 from unnest(g.ids) x, unnest(g.ids) y
               where x < y and not exists (select 1 from public.product_not_same n where n.a = x and n.b = y)))
           order by g.kind desc, g.label, g.ids[1])
    from (
      select 'name' as kind, array_agg(id order by id) as ids, min(name) as label
        from public.products where active and merged_into is null
       group by public._norm_key(company), public._norm_key(name) having count(*) > 1
      union all
      select 'cat', array_agg(id order by id), min(name)
        from public.products where active and merged_into is null and cat_no not like 'NC-%'
       group by public._norm_key(cat_no) having count(*) > 1
    ) g), '[]');
end $$;

-- "같은 제품 아님" 표시 / 표시 취소: p_ids 안의 모든 쌍
create or replace function public.mark_not_same(p_ids jsonb, p_undo boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare ids bigint[];
begin
  perform public._require_admin();
  select array_agg(x::bigint) into ids from jsonb_array_elements_text(p_ids) x;
  if coalesce(array_length(ids, 1), 0) < 2 then raise exception '제품을 둘 이상 고르세요.'; end if;
  if p_undo then
    delete from public.product_not_same n where n.a = any(ids) and n.b = any(ids);
  else
    insert into public.product_not_same(a, b, created_by)
    select x, y, auth.uid() from unnest(ids) x, unnest(ids) y where x < y
    on conflict do nothing;
  end if;
end $$;

-- 합치기: p_from 의 재고단위·주문을 p_into 로 옮기고 p_from 은 숨김. 입출고 기록과 수량은 고치지 않음(장부 대조 그대로).
-- 단위가 다르면 p_factor = "남길 제품 단위 1 = 합칠 제품 단위 몇 개" (예: 1 box = 10 pkg → 10). 합칠 제품의 재고는 하위 단위 재고가 됨.
create or replace function public.merge_products(p_from bigint, p_into bigint, p_factor numeric default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); a public.products; b public.products;
  v_factor numeric := 1; v_lots bigint[]; v_orders bigint[]; v_gtin text := ''; v_id bigint; v_open int;
begin
  perform public._require_admin();
  if p_from is null or p_into is null or p_from = p_into then raise exception '서로 다른 두 제품을 고르세요.'; end if;
  perform 1 from public.products where id in (p_from, p_into) order by id for update;   -- id 순서로 잠금 (교착 방지)
  select * into b from public.products where id = p_from;
  select * into a from public.products where id = p_into;
  if a.id is null or b.id is null then raise exception '제품을 찾을 수 없습니다.'; end if;
  if b.merged_into is not null then raise exception '"%"은(는) 이미 다른 제품에 합쳐져 있습니다.', b.name; end if;
  if a.merged_into is not null then raise exception '남길 제품 "%"이(가) 다른 제품에 합쳐진 제품입니다.', a.name; end if;
  if not a.active then raise exception '남길 제품 "%"이(가) 미사용 상태입니다. 먼저 사용 중으로 바꾸세요.', a.name; end if;
  select count(*) into v_open from public.orders where product_id = b.id and status in ('요청','주문중');
  if lower(a.unit) <> lower(b.unit) then
    if p_factor is null or p_factor <= 0 then
      raise exception '단위가 다릅니다 (남길 제품 %, 합칠 제품 %). 1 %가 몇 %인지 넣어 주세요.', a.unit, b.unit, a.unit, b.unit;
    end if;
    if p_factor < 1 then
      raise exception '합칠 제품의 단위(%)가 더 큰 포장입니다. 남길 제품과 합칠 제품을 바꿔서 합치세요.', b.unit;
    end if;
    if v_open > 0 then
      raise exception '합칠 제품에 진행 중인 주문이 %건 있고 단위가 다릅니다. 주문을 먼저 입고·마감·취소한 뒤 합치세요.', v_open;
    end if;
    v_factor := p_factor;
  end if;
  select coalesce(array_agg(id order by id), '{}') into v_lots from public.lots where product_id = b.id;
  select coalesce(array_agg(id order by id), '{}') into v_orders from public.orders where product_id = b.id;
  if v_factor <> 1 then
    update public.lots set product_id = a.id, factor = factor * v_factor where product_id = b.id;
  else   -- 같은 단위(표기만 다른 경우 포함): 기본 재고단위의 단위 이름을 남길 제품에 맞춤
    update public.lots set product_id = a.id,
           unit = case when parent_lot_id is null and factor = 1 and unit = b.unit then a.unit else unit end
     where product_id = b.id;
  end if;
  update public.orders set product_id = a.id,
         unit = case when status in ('요청','주문중') and unit = b.unit then a.unit else unit end
   where product_id = b.id;
  if a.gtin = '' and b.gtin <> '' then   -- 바코드는 남길 제품에 없을 때만 옮김
    v_gtin := b.gtin;
    update public.products set gtin = '' where id = b.id;
    update public.products set gtin = v_gtin where id = a.id;
  end if;
  update public.products set active = false, merged_into = a.id where id = b.id;
  delete from public.alert_acks where alert_key = 'low:' || b.id;
  perform public._refresh_acks(a.id);
  insert into public.product_merges(user_id, from_id, into_id, factor, lot_ids, order_ids, moved_gtin, from_active)
  values (me.id, b.id, a.id, v_factor, v_lots, v_orders, v_gtin, b.active) returning id into v_id;
  perform public._audit('제품', a.id::text, a.name, '합치기', format('%s (%s · %s)의 재고단위 %s건 · 주문 %s건을 가져옴%s',
    b.name, b.company, b.cat_no, coalesce(array_length(v_lots, 1), 0), coalesce(array_length(v_orders, 1), 0),
    case when v_factor <> 1 then format(' · 1 %s = %s %s', a.unit, public._fmt_num(v_factor), b.unit) else '' end));
  perform public._audit('제품', b.id::text, b.name, '합쳐짐', format('%s (%s · %s)에 합쳐짐', a.name, a.company, a.cat_no));
  return v_id;
end $$;

-- 합치기 되돌리기: 옮겼던 재고단위(그 뒤 거기서 소분된 하위 포함)와 주문을 원래 제품으로 돌려놓음.
-- 합친 뒤 그 재고단위에 생긴 입출고는 재고단위와 함께 따라감. 남긴 제품에 새로 생긴 재고단위는 그대로 남음.
create or replace function public.unmerge_products(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); m public.product_merges; a public.products; b public.products; fam bigint[];
begin
  perform public._require_admin();
  select * into m from public.product_merges where id = p_id for update;
  if m.id is null then raise exception '합치기 기록을 찾을 수 없습니다.'; end if;
  if m.undone_at is not null then raise exception '이미 되돌린 합치기입니다.'; end if;
  perform 1 from public.products where id in (m.from_id, m.into_id) order by id for update;
  select * into b from public.products where id = m.from_id;
  select * into a from public.products where id = m.into_id;
  if b.merged_into is distinct from a.id then raise exception '합쳐진 상태가 아닙니다.'; end if;
  if a.merged_into is not null then
    raise exception '남긴 제품 "%"이(가) 그 뒤 다른 제품에 합쳐졌습니다. 그 합치기를 먼저 되돌리세요.', a.name;
  end if;
  with recursive f(id) as (
    select unnest(m.lot_ids)
    union
    select l.id from public.lots l join f on l.parent_lot_id = f.id
  ) select coalesce(array_agg(id), '{}') into fam from f;
  if m.factor <> 1 then
    update public.lots set product_id = b.id, factor = factor / m.factor where id = any(fam) and product_id = a.id;
  else
    update public.lots set product_id = b.id,
           unit = case when parent_lot_id is null and factor = 1 and unit = a.unit then b.unit else unit end
     where id = any(fam) and product_id = a.id;
  end if;
  update public.orders set product_id = b.id,
         unit = case when status in ('요청','주문중') and unit = a.unit then b.unit else unit end
   where id = any(m.order_ids) and product_id = a.id;
  if m.moved_gtin <> '' and a.gtin = m.moved_gtin then
    update public.products set gtin = '' where id = a.id;
    update public.products set gtin = m.moved_gtin where id = b.id;
  end if;
  update public.products set active = m.from_active, merged_into = null where id = b.id;
  update public.product_merges set undone_at = now(), undone_by = me.id where id = m.id;
  perform public._refresh_acks(a.id);
  perform public._refresh_acks(b.id);
  perform public._audit('제품', a.id::text, a.name, '합치기 되돌림', format('%s (%s · %s)을(를) 다시 분리', b.name, b.company, b.cat_no));
  perform public._audit('제품', b.id::text, b.name, '합치기 되돌림', format('%s (%s · %s)에서 분리', a.name, a.company, a.cat_no));
end $$;

-- 합치기 기록 (최근 100건)
create or replace function public.list_merges() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._require_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'created_at', m.created_at, 'factor', m.factor,
             'user_name', (select name from public.profiles where id = m.user_id),
             'from', jsonb_build_object('id', b.id, 'name', b.name, 'company', b.company, 'cat_no', b.cat_no, 'unit', b.unit),
             'into', jsonb_build_object('id', a.id, 'name', a.name, 'company', a.company, 'cat_no', a.cat_no, 'unit', a.unit),
             'lots', coalesce(array_length(m.lot_ids, 1), 0), 'orders', coalesce(array_length(m.order_ids, 1), 0),
             'undone_at', m.undone_at, 'undone_by', (select name from public.profiles where id = m.undone_by))
           order by m.id desc)
    from (select * from public.product_merges order by id desc limit 100) m
    join public.products a on a.id = m.into_id join public.products b on b.id = m.from_id), '[]');
end $$;

-- ---------- 비밀번호 -------------------------------------------------
-- 비밀번호는 Supabase 인증(auth.users)에 bcrypt 해시로만 저장. 원래 값은 어디에도 남지 않음.
-- (체험 모드의 가짜 auth.users 에는 demo_password 열이 있어 그쪽을 사용)
create or replace function public._is_demo_auth() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from information_schema.columns
                 where table_schema = 'auth' and table_name = 'users' and column_name = 'demo_password');
$$;

create or replace function public._password_store(p_uid uuid, p_pw text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public._is_demo_auth() then
    execute 'update auth.users set demo_password = $1 where id = $2' using p_pw, p_uid;
  else
    execute 'update auth.users set encrypted_password = extensions.crypt($1, extensions.gen_salt(''bf'', 10)), updated_at = now() where id = $2'
      using p_pw, p_uid;
  end if;
end $$;

create or replace function public._password_ok(p_uid uuid, p_pw text) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare ok boolean;
begin
  if public._is_demo_auth() then
    execute 'select demo_password = $1 from auth.users where id = $2' into ok using p_pw, p_uid;
  else
    execute 'select encrypted_password is not null and encrypted_password = extensions.crypt($1, encrypted_password) from auth.users where id = $2'
      into ok using p_pw, p_uid;
  end if;
  return coalesce(ok, false);
end $$;

-- 그 사용자의 모든 기기 로그인 해제 (다음 토큰 갱신부터 로그인 화면으로)
create or replace function public._end_sessions(p_uid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public._is_demo_auth() then return; end if;
  execute 'delete from auth.sessions where user_id = $1' using p_uid;
exception when insufficient_privilege or undefined_table then
  raise notice '로그인 해제 생략: %', sqlerrm;   -- 잠금(must_change_password)은 그대로 걸려 있음
end $$;

-- 화면은 4자 이상을 받고, 6자 미만이면 뒤에 고정 문자를 붙여 보낸다(js/login-id.js). 그래서 여기 오는 값은 6자 이상.
create or replace function public._check_new_password(p_pw text) returns void
language plpgsql immutable as $$
begin
  if length(coalesce(p_pw,'')) < 6 then raise exception '새 비밀번호는 4자 이상이어야 합니다.'; end if;
  if octet_length(p_pw) > 72 then raise exception '새 비밀번호가 너무 깁니다.'; end if;
end $$;

-- 로그인 아이디 표시용: kimsj@ugenecell.invalid → kimsj (예전 이메일 계정은 그대로)
create or replace function public._login_id(p_email text) returns text
language sql immutable as $$ select regexp_replace(coalesce(p_email,''), '@ugenecell\.invalid$', '', 'i') $$;

-- 관리자: 임시 비밀번호 발급. 결과(임시 비밀번호)는 이 응답에서 한 번만 보임
create or replace function public.reset_user_password(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare u public.profiles; b bytea := uuid_send(gen_random_uuid()); v_pw text := ''; i int;
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   -- 헷갈리는 I O 0 1 제외 (32자)
begin
  perform public._require_admin();
  if p_id = auth.uid() then raise exception '본인 비밀번호는 왼쪽 아래 내 이름 > [비밀번호 변경]에서 바꾸세요.'; end if;
  select * into u from public.profiles where id = p_id for update;
  if u.id is null then raise exception '사용자를 찾을 수 없습니다.'; end if;
  foreach i in array array[0,1,2,3,4,5,9,10,11,12] loop        -- UUID 의 무작위 바이트만 사용
    v_pw := v_pw || substr(alphabet, get_byte(b, i) % 32 + 1, 1);
  end loop;
  v_pw := substr(v_pw, 1, 5) || '-' || substr(v_pw, 6, 5);
  perform public._password_store(p_id, v_pw);
  update public.profiles set must_change_password = true where id = p_id;
  perform public._end_sessions(p_id);
  perform public._audit('사용자', p_id::text, coalesce(u.name,'') || ' (' || public._login_id(u.email) || ')', '임시 비밀번호 발급',
    '기존 로그인 해제 · 다음 로그인 때 새 비밀번호로 변경해야 사용 가능');
  return v_pw;
end $$;

-- 본인: 비밀번호 변경 (현재/임시 비밀번호 확인 후)
create or replace function public.change_my_password(p_current text, p_new text) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles;
begin
  select * into me from public.profiles where id = auth.uid() for update;
  if me.id is null then raise exception '로그인이 필요합니다.'; end if;
  if not public._password_ok(me.id, coalesce(p_current,'')) then
    raise exception '%', case when me.must_change_password then '임시 비밀번호가 올바르지 않습니다.' else '현재 비밀번호가 올바르지 않습니다.' end;
  end if;
  perform public._check_new_password(p_new);
  if p_new = p_current then raise exception '새 비밀번호는 지금 비밀번호와 달라야 합니다.'; end if;
  perform public._password_store(me.id, p_new);
  update public.profiles set must_change_password = false where id = me.id;
  perform public._audit('사용자', me.id::text, coalesce(me.name,''), '비밀번호 변경',
    case when me.must_change_password then '임시 비밀번호 → 본인 비밀번호' else '' end);
end $$;

create or replace function public.set_setting(p_key text, p_value jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare v_old jsonb;
begin
  perform public._require_admin();
  if p_key = 'expiry_warn_days' then
    if (p_value #>> '{}') is null or (p_value #>> '{}') !~ '^[0-9]{1,4}$' then
      raise exception '유효기간 임박 기준은 1~3650 사이의 정수(일)여야 합니다.';
    end if;
    if (p_value #>> '{}')::int < 1 or (p_value #>> '{}')::int > 3650 then
      raise exception '유효기간 임박 기준은 1~3650 사이의 정수(일)여야 합니다.';
    end if;
    p_value := to_jsonb((p_value #>> '{}')::int);
  else
    raise exception '알 수 없는 설정 항목입니다: %', p_key;
  end if;
  select value into v_old from public.settings where key = p_key;
  insert into public.settings(key, value) values (p_key, p_value)
  on conflict (key) do update set value = excluded.value;
  if v_old is distinct from p_value then
    perform public._audit('설정', p_key, case p_key when 'expiry_warn_days' then '유효기간 임박 기준(일)' else p_key end, '수정',
      coalesce(v_old #>> '{}', '(없음)') || ' → ' || (p_value #>> '{}'));
  end if;
end $$;

-- ---------- 출고 용도 / Lot 추적 -------------------------------------

-- 최근 1년간 쓴 출고 용도 (최근 사용순)
create or replace function public.list_purposes() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((select jsonb_agg(purpose order by last_used desc) from (
      select purpose, max(created_at) as last_used from public.transactions
      where purpose <> '' and created_at > now() - interval '1 year'
      group by purpose order by max(created_at) desc limit 40) x), '[]');
end $$;

-- 제품에 이미 쓰인 단위와 개수 (기본 단위 1 = factor 개). 소분 창이 기존 하위 단위를 미리 채우는 데 사용. 재고가 0 인 것도 포함
create or replace function public.product_units(p_product bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((select jsonb_agg(jsonb_build_object('unit', unit, 'factor', factor, 'lots', n) order by factor, n desc)
    from (select unit, factor, count(*) as n from public.lots where product_id = p_product group by unit, factor) x), '[]');
end $$;

-- Lot 검색: Lot 번호·제품명·Cat#·회사 (재고가 0 인 지난 Lot 포함). 빈 검색어면 최근 활동순
create or replace function public.search_lots(p_q text default '') returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare q text := '%' || lower(trim(coalesce(p_q,''))) || '%';
begin
  perform public._me();
  return coalesce((select jsonb_agg(x order by x->>'last_at' desc) from (
    select jsonb_build_object('lot_id', l.id, 'lot_no', l.lot_no, 'expiry_date', l.expiry_date, 'status', l.status, 'unit', l.unit,
             'parent_lot_id', l.parent_lot_id, 'received_date', l.received_date,
             'product_id', p.id, 'name', p.name, 'company', p.company, 'cat_no', p.cat_no, 'category', p.category, 'subcategory', p.subcategory,
             'qty', coalesce((select sum(qty) from public.stock s where s.lot_id = l.id), 0),
             'last_at', coalesce((select max(created_at) from public.transactions t where t.lot_id = l.id or t.child_lot_id = l.id), l.created_at)) as x
    from public.lots l join public.products p on p.id = l.product_id
    where trim(coalesce(p_q,'')) = '' or lower(l.lot_no) like q or lower(p.name) like q or lower(p.cat_no) like q or lower(p.company) like q
    order by l.id desc limit 300) z), '[]');
end $$;

-- Lot 추적: 시작 Lot 과 연결된 재고단위 전체(소분 하위·상태 분리·같은 Lot 번호)의 이력
create or replace function public.lot_trace(p_lot bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_prod bigint; fam bigint[];
begin
  perform public._me();
  select product_id into v_prod from public.lots where id = p_lot;
  if v_prod is null then raise exception '재고단위를 찾을 수 없습니다.'; end if;
  with recursive edges(a, b) as (
      select id, parent_lot_id from public.lots where product_id = v_prod and parent_lot_id is not null
      union all
      select t.lot_id, t.child_lot_id from public.transactions t join public.lots tl on tl.id = t.lot_id
       where tl.product_id = v_prod and t.child_lot_id is not null
      union all
      select l1.id, l2.id from public.lots l1 join public.lots l2
        on l2.product_id = l1.product_id and l2.lot_no = l1.lot_no and l2.id <> l1.id
      where l1.product_id = v_prod and l1.lot_no <> ''
    ), f(id) as (
      select p_lot
      union
      select case when e.a = f.id then e.b else e.a end from edges e join f on e.a = f.id or e.b = f.id
    )
  select array_agg(id order by id) into fam from f;

  return jsonb_build_object(
    'start', p_lot,
    'product', (select jsonb_build_object('id', id, 'name', name, 'company', company, 'cat_no', cat_no, 'unit', unit,
                 'category', category, 'subcategory', subcategory, 'spec', spec) from public.products where id = v_prod),
    'lots', (select jsonb_agg(jsonb_build_object('id', l.id, 'lot_no', l.lot_no, 'expiry_date', l.expiry_date, 'status', l.status,
               'unit', l.unit, 'factor', l.factor, 'parent_lot_id', l.parent_lot_id, 'received_date', l.received_date, 'note', l.note,
               'qty', coalesce((select sum(qty) from public.stock s where s.lot_id = l.id), 0),
               'locations', (select string_agg(public.location_path(s.location_id) || ' ' || public._fmt_num(s.qty), ', ')
                             from public.stock s where s.lot_id = l.id)) order by l.id)
             from public.lots l where l.id = any(fam)),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'created_at', t.created_at, 'type', t.type,
               'lot_id', t.lot_id, 'child_lot_id', t.child_lot_id, 'qty', t.qty, 'child_qty', t.child_qty,
               'unit', l.unit, 'child_unit', cl.unit, 'note', t.note, 'purpose', t.purpose, 'order_id', t.order_id, 'ref_tx_id', t.ref_tx_id,
               'from_path', public.location_path(t.from_location_id), 'to_path', public.location_path(t.to_location_id),
               'user_name', (select name from public.profiles where id = t.user_id)) order by t.created_at, t.id)
             from public.transactions t join public.lots l on l.id = t.lot_id left join public.lots cl on cl.id = t.child_lot_id
             where t.lot_id = any(fam) or t.child_lot_id = any(fam)), '[]'),
    'audits', coalesce((select jsonb_agg(jsonb_build_object('created_at', a.created_at, 'entity_id', a.entity_id, 'action', a.action,
               'detail', a.detail, 'user_name', (select name from public.profiles where id = a.user_id)) order by a.id)
             from public.audit_log a where a.entity = 'Lot' and a.entity_id = any(select x::text from unnest(fam) x)), '[]')
  );
end $$;

-- ---------- 실사 ----------------------------------------------------
-- p = { location_id, note,
--       items: [{ lot_id, location_id, expected, counted, reason, note }],      ← 확인한 줄만 (미확인은 보내지 않음)
--       found: [{ product_id, lot_no, expiry_date, status, qty, location_id, note }] }   ← 목록에 없던 물품
-- 반영 원칙: 셀 때 본 차이(counted - expected)만큼 현재 수량에 적용 → 실사 도중의 다른 출고를 덮어쓰지 않음
--   사유 '미기록 사용'(줄어든 경우) → 출고(용도 '실사 확인'), 그 밖 → 실사 조정
create or replace function public.submit_stocktake(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_loc bigint := (p->>'location_id')::bigint; v_ids bigint[]; v_st bigint;
        it jsonb; v_lot bigint; v_iloc bigint; v_exp numeric; v_cnt numeric; v_delta numeric; cur numeric; v_reason text; v_note text;
        v_result text; n_checked int := 0; n_diff int := 0; n_found int := 0; n_out int := 0; n_adj int := 0; v_tag text;
        v_key text := nullif(trim(coalesce(p->>'client_key','')), ''); v_conf jsonb;
begin
  if v_loc is null or not exists (select 1 from public.locations where id = v_loc) then raise exception '실사할 위치를 고르세요.'; end if;
  -- 같은 실사가 이미 반영됨(버튼 연타·재전송): 다시 적용하지 않고 이전 결과를 돌려줌
  if v_key is not null then
    select id into v_st from public.stocktakes where client_key = v_key;
    if v_st is not null then
      return (select jsonb_build_object('id', s.id, 'checked', s.checked, 'diffs', s.diffs, 'found', s.found, 'duplicate', true)
              from public.stocktakes s where s.id = v_st);
    end if;
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items','[]')) x where nullif(x->>'expected','') is null) then
    raise exception '장부 수량이 빠진 항목이 있습니다. 실사를 새로 시작해 주세요.';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items','[]')) x group by x->>'lot_id', x->>'location_id' having count(*) > 1) then
    raise exception '같은 재고(Lot·위치)가 두 번 들어 있습니다. 실사를 새로 시작해 주세요.';
  end if;
  select array_agg(x) into v_ids from public._loc_descendants(v_loc) x;
  if exists (select 1 from jsonb_array_elements(coalesce(p->'items','[]')) x where not ((x->>'location_id')::bigint = any(v_ids))) then
    raise exception '실사 범위 밖의 위치가 포함되어 있습니다.';
  end if;
  -- 실사 시작 뒤 입출고가 있었던 줄: 셀 때 본 수량이 출고 전인지 후인지 알 수 없어 차이를 잘못 반영할 수 있음
  -- (예: 장부 10, 도중 2개 출고, 남은 8개를 세면 2개가 또 빠짐). 반영하지 않고 그 줄만 다시 세도록 돌려보냄
  perform 1 from public.lots where id in (select (x->>'lot_id')::bigint from jsonb_array_elements(coalesce(p->'items','[]')) x) order by id for update;
  select coalesce(jsonb_agg(jsonb_build_object('lot_id', c.lot_id, 'location_id', c.location_id, 'current', c.cur)), '[]') into v_conf
  from (select (x->>'lot_id')::bigint lot_id, (x->>'location_id')::bigint location_id, (x->>'expected')::numeric exp,
               coalesce((select s.qty from public.stock s where s.lot_id = (x->>'lot_id')::bigint and s.location_id = (x->>'location_id')::bigint), 0) cur
        from jsonb_array_elements(coalesce(p->'items','[]')) x) c
  where c.cur <> c.exp;
  if jsonb_array_length(v_conf) > 0 then return jsonb_build_object('conflicts', v_conf); end if;
  delete from public.stocktake_sessions where client_key = v_key;
  -- 요약(확인·차이·발견 수)은 입력으로 미리 계산해 한 번에 기록 (이후 수정 불가)
  insert into public.stocktakes(location_id, location_ids, user_id, client_key, note, checked, diffs, found)
  values (v_loc, v_ids, me.id, v_key, coalesce(p->>'note',''),
          jsonb_array_length(coalesce(p->'items','[]')),
          (select count(*) from jsonb_array_elements(coalesce(p->'items','[]')) x where (x->>'counted')::numeric <> (x->>'expected')::numeric),
          jsonb_array_length(coalesce(p->'found','[]')))
  returning id into v_st;
  v_tag := '실사 #' || v_st;

  for it in select * from jsonb_array_elements(coalesce(p->'items', '[]')) loop
    v_lot := (it->>'lot_id')::bigint; v_iloc := (it->>'location_id')::bigint;
    v_exp := (it->>'expected')::numeric; v_cnt := (it->>'counted')::numeric;
    v_reason := trim(coalesce(it->>'reason','')); v_note := trim(coalesce(it->>'note',''));
    if not (v_iloc = any(v_ids)) then raise exception '실사 범위 밖의 위치가 포함되어 있습니다.'; end if;
    if v_cnt is null or v_cnt < 0 then raise exception '실제 수량은 0 이상이어야 합니다.'; end if;
    n_checked := n_checked + 1;
    v_delta := v_cnt - v_exp;
    if v_delta = 0 then
      v_result := '일치';
    else
      n_diff := n_diff + 1;
      if v_reason = '' then raise exception '차이가 있는 항목은 사유를 고르세요.'; end if;
      perform 1 from public.lots where id = v_lot for update;
      select coalesce((select qty from public.stock where lot_id = v_lot and location_id = v_iloc for update), 0) into cur;
      if v_reason = '미기록 사용' and v_delta < 0 and least(-v_delta, cur) > 0 then
        perform public.consume(v_lot, v_iloc, least(-v_delta, cur), v_tag || coalesce(' / ' || nullif(v_note,''), ''), '출고', '실사 확인');
        v_result := '출고'; n_out := n_out + 1;
      else
        perform public.adjust_stock(v_lot, v_iloc, greatest(cur + v_delta, 0), v_tag || ' · ' || v_reason || coalesce(' / ' || nullif(v_note,''), ''));
        v_result := '실사조정'; n_adj := n_adj + 1;
      end if;
    end if;
    insert into public.stocktake_items(stocktake_id, lot_id, location_id, expected, counted, delta, result, reason, note)
    values (v_st, v_lot, v_iloc, v_exp, v_cnt, v_delta, v_result, case when v_delta = 0 then '' else v_reason end, v_note);
  end loop;

  for it in select * from jsonb_array_elements(coalesce(p->'found', '[]')) loop
    v_iloc := (it->>'location_id')::bigint;
    if not (v_iloc = any(v_ids)) then raise exception '실사 범위 밖의 위치가 포함되어 있습니다.'; end if;
    v_lot := public.receive(jsonb_build_object('product_id', it->>'product_id', 'lot_no', it->>'lot_no', 'expiry_date', it->>'expiry_date',
               'status', coalesce(nullif(it->>'status',''), '미개봉'), 'location_id', v_iloc, 'qty', it->>'qty',
               'note', v_tag || ' 발견' || coalesce(' / ' || nullif(trim(coalesce(it->>'note','')),''), '')));
    insert into public.stocktake_items(stocktake_id, lot_id, location_id, expected, counted, delta, result, reason, note)
    values (v_st, v_lot, v_iloc, 0, (it->>'qty')::numeric, (it->>'qty')::numeric, '추가 발견', '', coalesce(it->>'note',''));
    n_found := n_found + 1;
  end loop;

  return jsonb_build_object('id', v_st, 'checked', n_checked, 'diffs', n_diff, 'found', n_found, 'consumed', n_out, 'adjusted', n_adj);
end $$;

-- 실사 시작·계속(화면을 열 때마다 시각 갱신) / 버리기
create or replace function public.begin_stocktake(p_location bigint, p_key text) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_ids bigint[];
begin
  if nullif(trim(coalesce(p_key,'')),'') is null then return; end if;
  if not exists (select 1 from public.locations where id = p_location) then raise exception '실사할 위치를 고르세요.'; end if;
  if exists (select 1 from public.stocktakes where client_key = p_key) then return; end if;   -- 이미 반영된 실사
  select array_agg(x) into v_ids from public._loc_descendants(p_location) x;
  delete from public.stocktake_sessions where touched_at < now() - interval '1 day';
  insert into public.stocktake_sessions(client_key, location_id, location_ids, user_id)
  values (p_key, p_location, v_ids, me.id)
  on conflict (client_key) do update set touched_at = now(), location_ids = excluded.location_ids
    where public.stocktake_sessions.user_id = me.id;
end $$;

create or replace function public.end_stocktake(p_key text) returns void
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  delete from public.stocktake_sessions where client_key = p_key and user_id = me.id;
end $$;

-- 주어진 위치(들)에서 다른 사람이 진행 중인 실사 (최근 4시간 안에 화면을 연 것만)
create or replace function public.active_stocktakes(p_locations jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  return coalesce((select jsonb_agg(jsonb_build_object('location', public.location_path(s.location_id), 'started_at', s.started_at,
                     'user_name', (select name from public.profiles where id = s.user_id)) order by s.started_at)
    from public.stocktake_sessions s
    where s.touched_at > now() - interval '4 hours' and s.user_id is distinct from me.id
      and s.location_ids && array(select x::bigint from jsonb_array_elements_text(coalesce(p_locations, '[]')) x)), '[]');
end $$;

create or replace function public.list_stocktakes(p_limit int default 100) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'created_at', s.created_at, 'location_id', s.location_id,
      'location', public.location_path(s.location_id), 'checked', s.checked, 'diffs', s.diffs, 'found', s.found, 'note', s.note,
      'user_name', (select name from public.profiles where id = s.user_id)) order by s.id desc)
    from (select * from public.stocktakes order by id desc limit greatest(1, least(coalesce(p_limit, 100), 100000))) s), '[]');
end $$;

-- 실사 항목 전체 (엑셀용, 한 번에)
create or replace function public.list_stocktake_items(p_from date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((select jsonb_agg(jsonb_build_object(
      'stocktake_id', s.id, 'created_at', s.created_at, 'st_location', public.location_path(s.location_id),
      'user_name', (select name from public.profiles where id = s.user_id),
      'lot_id', i.lot_id, 'location', public.location_path(i.location_id),
      'expected', i.expected, 'counted', i.counted, 'delta', i.delta, 'result', i.result, 'reason', i.reason, 'note', i.note,
      'lot_no', l.lot_no, 'unit', l.unit, 'product', pr.name, 'company', pr.company, 'cat_no', pr.cat_no)
    order by s.id desc, (i.delta = 0), i.id)
    from public.stocktakes s join public.stocktake_items i on i.stocktake_id = s.id
      left join public.lots l on l.id = i.lot_id left join public.products pr on pr.id = l.product_id
    where p_from is null or s.created_at >= public._day_start(p_from)), '[]');
end $$;

create or replace function public.get_stocktake(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return (select jsonb_build_object('id', s.id, 'created_at', s.created_at, 'location', public.location_path(s.location_id),
      'checked', s.checked, 'diffs', s.diffs, 'found', s.found, 'note', s.note,
      'user_name', (select name from public.profiles where id = s.user_id),
      'items', coalesce((select jsonb_agg(jsonb_build_object('lot_id', i.lot_id, 'location', public.location_path(i.location_id),
                 'expected', i.expected, 'counted', i.counted, 'delta', i.delta, 'result', i.result, 'reason', i.reason, 'note', i.note,
                 'lot_no', l.lot_no, 'unit', l.unit, 'product', pr.name, 'company', pr.company, 'cat_no', pr.cat_no)
               order by (i.delta = 0), i.id)
               from public.stocktake_items i left join public.lots l on l.id = i.lot_id left join public.products pr on pr.id = l.product_id
               where i.stocktake_id = s.id), '[]'))
    from public.stocktakes s where s.id = p_id);
end $$;

-- ---------- 분류 관리 (관리자) ---------------------------------------

-- p = { old_name?, name, sort_order?, active? }  old_name 이 있으면 이름 변경(제품·주문에 자동 반영)
create or replace function public.save_category(p jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare v_old text := nullif(trim(p->>'old_name'),''); v_name text := trim(coalesce(p->>'name','')); o public.categories; v_detail text;
begin
  perform public._require_admin();
  if v_name = '' then raise exception '분류 이름을 입력하세요.'; end if;
  begin
    if v_old is null then
      insert into public.categories(name, sort_order)
      values (v_name, coalesce(nullif(p->>'sort_order','')::int, (select coalesce(max(sort_order), 0) + 10 from public.categories)));
      perform public._audit('분류', v_name, v_name, '추가', '대분류');
    else
      select * into o from public.categories where name = v_old for update;
      if o.name is null then raise exception '분류를 찾을 수 없습니다.'; end if;
      update public.categories set name = v_name, sort_order = coalesce(nullif(p->>'sort_order','')::int, sort_order),
        active = coalesce((p->>'active')::boolean, active) where name = v_old;   -- 제품·세부분류는 on update cascade
      if v_name <> v_old then update public.orders set category = v_name where category = v_old; end if;
      v_detail := public._diff(jsonb_build_object('name', o.name, 'active', case when o.active then '사용' else '숨김' end),
                               jsonb_build_object('name', v_name, 'active', case when coalesce((p->>'active')::boolean, o.active) then '사용' else '숨김' end),
                               '{"name":"이름","active":"상태"}');
      if v_detail is not null then perform public._audit('분류', v_name, v_name, '수정', v_detail); end if;
    end if;
  exception when unique_violation then
    raise exception '같은 이름의 분류가 이미 있습니다.';
  end;
  return v_name;
end $$;

-- p = { id?, category, name, sort_order?, active? }
create or replace function public.save_subcategory(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint := nullif(p->>'id','')::bigint; v_name text := trim(coalesce(p->>'name','')); o public.subcategories; v_detail text;
begin
  perform public._require_admin();
  if v_name = '' then raise exception '세부분류 이름을 입력하세요.'; end if;
  begin
    if v_id is null then
      if not exists (select 1 from public.categories where name = p->>'category') then raise exception '대분류를 찾을 수 없습니다.'; end if;
      insert into public.subcategories(category, name, sort_order)
      values (p->>'category', v_name, coalesce(nullif(p->>'sort_order','')::int,
              (select coalesce(max(sort_order), 0) + 10 from public.subcategories where category = p->>'category')))
      returning id into v_id;
      perform public._audit('분류', p->>'category' || ' > ' || v_name, p->>'category' || ' > ' || v_name, '추가', '세부분류');
    else
      select * into o from public.subcategories where id = v_id for update;
      if o.id is null then raise exception '세부분류를 찾을 수 없습니다.'; end if;
      update public.subcategories set name = v_name, sort_order = coalesce(nullif(p->>'sort_order','')::int, sort_order),
        active = coalesce((p->>'active')::boolean, active) where id = v_id;
      if v_name <> o.name then update public.products set subcategory = v_name where category = o.category and subcategory = o.name; end if;
      v_detail := public._diff(jsonb_build_object('name', o.name, 'active', case when o.active then '사용' else '숨김' end),
                               jsonb_build_object('name', v_name, 'active', case when coalesce((p->>'active')::boolean, o.active) then '사용' else '숨김' end),
                               '{"name":"이름","active":"상태"}');
      if v_detail is not null then perform public._audit('분류', o.category || ' > ' || v_name, o.category || ' > ' || v_name, '수정', v_detail); end if;
    end if;
  exception when unique_violation then
    raise exception '같은 대분류 안에 같은 이름의 세부분류가 이미 있습니다.';
  end;
  return v_id;
end $$;

-- 사용 중이면 숨김, 아니면 삭제
create or replace function public.delete_category(p_name text) returns text
language plpgsql security definer set search_path = public as $$
begin
  perform public._require_admin();
  if exists (select 1 from public.products where category = p_name) or exists (select 1 from public.orders where category = p_name) then
    update public.categories set active = false where name = p_name;
    perform public._audit('분류', p_name, p_name, '숨김', '사용 중이라 숨김 처리');
    return 'hidden';
  end if;
  delete from public.subcategories where category = p_name;
  delete from public.categories where name = p_name;
  perform public._audit('분류', p_name, p_name, '삭제', '');
  return 'deleted';
end $$;

create or replace function public.delete_subcategory(p_id bigint) returns text
language plpgsql security definer set search_path = public as $$
declare o public.subcategories;
begin
  perform public._require_admin();
  select * into o from public.subcategories where id = p_id;
  if o.id is null then raise exception '세부분류를 찾을 수 없습니다.'; end if;
  if exists (select 1 from public.products where category = o.category and subcategory = o.name) then
    update public.subcategories set active = false where id = p_id;
    perform public._audit('분류', o.category || ' > ' || o.name, o.category || ' > ' || o.name, '숨김', '사용 중이라 숨김 처리');
    return 'hidden';
  end if;
  delete from public.subcategories where id = p_id;
  perform public._audit('분류', o.category || ' > ' || o.name, o.category || ' > ' || o.name, '삭제', '');
  return 'deleted';
end $$;

create or replace function public.list_categories() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return public._categories_json();
end $$;

-- 변경 기록 조회 (모든 사용자 열람 가능)
create or replace function public.list_audit(p_entity text default null, p_entity_id text default null,
  p_from date default null, p_to date default null, p_limit int default 500) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((
    select jsonb_agg(x order by (x->>'id')::bigint desc) from (
      select jsonb_build_object('id', a.id, 'created_at', a.created_at, 'entity', a.entity, 'entity_id', a.entity_id,
               'entity_label', a.entity_label, 'action', a.action, 'detail', a.detail,
               'user_name', (select name from public.profiles where id = a.user_id)) as x
      from public.audit_log a
      where (p_entity is null or a.entity = p_entity) and (p_entity_id is null or a.entity_id = p_entity_id)
        and (p_from is null or a.created_at >= public._day_start(p_from)) and (p_to is null or a.created_at < public._day_start(p_to + 1))
      order by a.id desc
      limit greatest(1, least(coalesce(p_limit, 500), 1000000))
    ) q), '[]');
end $$;

-- ---------- 장비 ----------------------------------------------------
-- 재고와 따로 관리: 수량·Lot 없이 한 대가 한 줄. QR 라벨에 담긴 값이 곧 code (라벨은 외부 라벨기로 따로 만듦).
-- 위치는 재고와 같은 보관위치를 쓰되 선택 사항(미지정 가능). 냉장고처럼 "장비가 곧 보관위치"면 linked_location_id 로 연동.
-- 출고가 아니라 이동·반출·반입·수리·폐기로 관리하고, 그 이력(equipment_events)은 수정·삭제할 수 없음.
create table if not exists public.equipment (
  id                  bigint generated always as identity primary key,
  code                text not null,                       -- QR 라벨의 값 (대소문자 무시하고 유일)
  name                text not null,
  model               text not null default '',
  maker               text not null default '',
  serial_no           text not null default '',
  gtin                text not null default '',            -- 참고용 (식별에는 쓰지 않음)
  location_id         bigint references public.locations(id),   -- null = 위치 미지정
  place_note          text not null default '',            -- 세부 위치 (글로)
  linked_location_id  bigint references public.locations(id),   -- 이 장비가 곧 이 보관위치 (냉장고 등)
  owner               text not null default '',            -- 담당자
  status              text not null default '정상' check (status in ('정상','점검 필요','고장','폐기')),
  whereabouts         text not null default '제자리' check (whereabouts in ('제자리','반출 중','수리 의뢰 중')),
  out_to              text not null default '',            -- 반출처 / 수리처
  out_due             date,                                -- 반입 예정일
  acquired_on         date,
  note                text not null default '',
  created_at          timestamptz not null default now(),
  created_by          uuid references public.profiles(id)
);
create unique index if not exists equipment_code_key on public.equipment (lower(code));
create unique index if not exists equipment_linked_key on public.equipment (linked_location_id) where linked_location_id is not null;
create index if not exists equipment_location_idx on public.equipment (location_id);
alter table public.equipment enable row level security;

create table if not exists public.equipment_events (
  id            bigint generated always as identity primary key,
  created_at    timestamptz not null default now(),
  user_id       uuid references public.profiles(id),
  equipment_id  bigint not null references public.equipment(id),
  type          text not null,                -- 등록 / 이동 / 반출 / 반입 / 수리 의뢰 / 수리 완료 / 상태 변경 / 폐기
  from_path     text not null default '',     -- 그때의 위치 이름 (나중에 위치 이름이 바뀌어도 기록은 그대로)
  to_path       text not null default '',
  detail        text not null default ''
);
create index if not exists equipment_events_eq_idx on public.equipment_events (equipment_id, id desc);
alter table public.equipment_events enable row level security;
create or replace function public._equipment_event_immutable() returns trigger language plpgsql as $$
begin
  raise exception '장비 이력은 수정하거나 삭제할 수 없습니다.';
end $$;
drop trigger if exists equipment_events_immutable on public.equipment_events;
create trigger equipment_events_immutable before update or delete on public.equipment_events
  for each row execute function public._equipment_event_immutable();

-- 화면(js/pages/equipment.js)의 목록과 같아야 함
create or replace function public._equipment_statuses() returns text[] language sql immutable as $$
  select array['정상','점검 필요','고장','폐기'];
$$;

-- 장비 코드 검사: 비어 있지 않고, 제품 바코드·Cat# 와 헷갈리지 않고, 다른 장비와 겹치지 않아야 함. 다듬은 값을 돌려줌
create or replace function public._equipment_code(p_code text, p_self bigint) returns text
language plpgsql stable security definer set search_path = public as $$
declare c text := trim(coalesce(p_code, '')); v_other text;
begin
  if c = '' then raise exception '장비 코드(QR 라벨의 값)를 입력하세요.'; end if;
  if length(c) > 64 then raise exception '장비 코드는 64자까지입니다.'; end if;
  if c ~ '^[0-9]{8}$' or c ~ '^[0-9]{12,14}$' or c ~ '^\(?01\)?[0-9]{14}' then
    raise exception '"%" 은(는) 제품 바코드(GTIN) 형식이라 장비 코드로 쓸 수 없습니다. 글자를 섞은 값(예: EQ-0001)으로 정하세요.', c;
  end if;
  select name into v_other from public.products where lower(cat_no) = lower(c) limit 1;
  if v_other is not null then
    raise exception '"%" 은(는) 제품 "%" 의 Cat# 와 같아 스캔할 때 구분되지 않습니다. 다른 값으로 정하세요.', c, v_other;
  end if;
  select name || ' (' || code || ')' into v_other from public.equipment where lower(code) = lower(c) and id is distinct from p_self;
  if v_other is not null then
    raise exception '코드 "%" 은(는) 이미 장비 "%" 에 지정되어 있습니다. 그 장비의 코드를 먼저 바꾸거나 다른 값을 쓰세요.', c, v_other;
  end if;
  return c;
end $$;

-- 다음 장비 코드: 지금 쓰는 번호 체계를 이어 감.
--   가장 최근에 등록한 "머리말 + 숫자" 코드(예: UGC-0012)의 머리말을 따르고, 그 머리말의 가장 큰 번호 + 1 (자릿수 유지 → UGC-0013).
--   중간에 빈 번호는 채우지 않음. 그런 코드가 하나도 없으면 EQ-0001.
create or replace function public._next_equipment_code() returns text
language plpgsql stable security definer set search_path = public as $$
declare v_prefix text; v_width int; v_max numeric; v_next text;
begin
  select substring(code from '^(.*[^0-9])[0-9]{1,12}$'), length(substring(code from '([0-9]{1,12})$'))
    into v_prefix, v_width
  from public.equipment where code ~ '^.*[^0-9][0-9]{1,12}$' order by id desc limit 1;
  if v_prefix is null then return 'EQ-0001'; end if;
  select max(substring(code from '([0-9]{1,12})$')::numeric) into v_max
  from public.equipment
  where code ~ '^.*[^0-9][0-9]{1,12}$' and lower(substring(code from '^(.*[^0-9])[0-9]{1,12}$')) = lower(v_prefix);
  v_next := (v_max + 1)::text;
  return v_prefix || case when length(v_next) < v_width then lpad(v_next, v_width, '0') else v_next end;
end $$;

-- 새 장비 창에 미리 채워 줄 다음 코드 (추천일 뿐이고, 저장할 때 다시 검사함)
create or replace function public.next_equipment_code() returns text
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return public._next_equipment_code();
end $$;

create or replace function public._equipment_json(e public.equipment) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(e) || jsonb_build_object(
    'location_path', coalesce(public.location_path(e.location_id), ''),
    'linked_path', coalesce(public.location_path(e.linked_location_id), ''),
    'overdue', e.whereabouts <> '제자리' and e.out_due is not null and e.out_due < public._today(),
    'created_by_name', coalesce((select name from public.profiles where id = e.created_by), ''));
$$;

-- 위치 표시: 보관위치 경로 + 세부 위치. 둘 다 없으면 '(위치 미지정)'
create or replace function public._equipment_place(p_location bigint, p_note text) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(nullif(concat_ws(' · ', public.location_path(p_location), nullif(trim(coalesce(p_note, '')), '')), ''), '(위치 미지정)');
$$;

create or replace function public._equipment_event(p_id bigint, p_type text, p_from text, p_to text, p_detail text) returns void
language sql security definer set search_path = public as $$
  insert into public.equipment_events(user_id, equipment_id, type, from_path, to_path, detail)
  values (auth.uid(), p_id, p_type, coalesce(p_from, ''), coalesce(p_to, ''), coalesce(p_detail, ''));
$$;

-- 쓸 수 있는 보관위치인지 (null 은 "미지정"이라 통과)
create or replace function public._equipment_location(p_location bigint) returns bigint
language plpgsql stable security definer set search_path = public as $$
declare v_active boolean;
begin
  if p_location is null then return null; end if;
  select active into v_active from public.locations where id = p_location;
  if v_active is null then raise exception '보관위치를 찾을 수 없습니다.'; end if;
  if not v_active then raise exception '숨긴 보관위치입니다. 다른 위치를 고르세요.'; end if;
  return p_location;
end $$;

create or replace function public.list_equipment() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((select jsonb_agg(public._equipment_json(e) order by e.name, e.code) from public.equipment e), '[]');
end $$;

-- QR 을 찍었을 때: 그 값의 장비 (없으면 null)
create or replace function public.find_equipment(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return (select public._equipment_json(e) from public.equipment e where lower(e.code) = lower(trim(coalesce(p_code, ''))));
end $$;

create or replace function public.list_equipment_events(p_equipment bigint default null, p_limit int default 500) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((
    select jsonb_agg(x order by (x->>'id')::bigint desc) from (
      select jsonb_build_object('id', v.id, 'created_at', v.created_at, 'equipment_id', v.equipment_id, 'code', e.code, 'name', e.name,
               'type', v.type, 'from_path', v.from_path, 'to_path', v.to_path, 'detail', v.detail,
               'user_name', (select name from public.profiles where id = v.user_id)) as x
      from public.equipment_events v join public.equipment e on e.id = v.equipment_id
      where p_equipment is null or v.equipment_id = p_equipment
      order by v.id desc
      limit greatest(1, least(coalesce(p_limit, 500), 1000000))
    ) q), '[]');
end $$;

-- 장비 등록 · 정보 수정 (관리자). 상태·반출은 equipment_action 으로만 바꿈 (등록할 때의 처음 상태만 여기서 받음)
create or replace function public.save_equipment(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint; old public.equipment; o jsonb; n jsonb; v_detail text;
  v_code text; v_gtin text := public._norm_gtin(p->>'gtin'); v_loc bigint; v_link bigint; v_date date; v_status text;
  v_other text;
begin
  perform public._require_admin();
  if coalesce(trim(p->>'name'), '') = '' then raise exception '장비명을 입력하세요.'; end if;
  if v_gtin <> '' and length(regexp_replace(coalesce(p->>'gtin', ''), '[^0-9]', '', 'g')) not in (8, 12, 13, 14) then raise exception 'GTIN 형식이 올바르지 않습니다. (숫자 8 · 12 · 13 · 14자리, 모르면 비워 두세요)'; end if;
  begin
    v_date := nullif(trim(coalesce(p->>'acquired_on', '')), '')::date;
  exception when others then raise exception '도입일 "%" 을(를) 날짜로 읽을 수 없습니다. (예: 2026-03-15)', p->>'acquired_on';
  end;
  perform public._equipment_serial(p->>'model', p->>'serial_no', nullif(p->>'id', '')::bigint);
  v_loc := public._equipment_location(nullif(p->>'location_id', '')::bigint);
  v_link := public._equipment_location(nullif(p->>'linked_location_id', '')::bigint);
  if v_link is not null then
    select name || ' (' || code || ')' into v_other from public.equipment where linked_location_id = v_link and id is distinct from nullif(p->>'id', '')::bigint;
    if v_other is not null then
      raise exception '보관위치 "%" 은(는) 이미 장비 "%" 와 연동되어 있습니다.', public.location_path(v_link), v_other;
    end if;
    v_loc := v_link;   -- 연동한 장비의 위치는 그 보관위치 자체
  end if;

  if (p->>'id') is null then
    v_code := public._equipment_code(coalesce(nullif(trim(p->>'code'), ''), public._next_equipment_code()), null);
    v_status := coalesce(nullif(trim(p->>'status'), ''), '정상');
    if v_status not in ('정상', '점검 필요', '고장') then
      raise exception '상태 "%" 은(는) 쓸 수 없습니다. (정상, 점검 필요, 고장)', v_status;
    end if;
    insert into public.equipment(code, name, model, maker, serial_no, gtin, location_id, place_note, linked_location_id, owner, status, acquired_on, note, created_by)
    values (v_code, trim(p->>'name'), trim(coalesce(p->>'model', '')), trim(coalesce(p->>'maker', '')), trim(coalesce(p->>'serial_no', '')), v_gtin,
            v_loc, trim(coalesce(p->>'place_note', '')), v_link, trim(coalesce(p->>'owner', '')), v_status, v_date, coalesce(p->>'note', ''), auth.uid())
    returning id into v_id;
    perform public._audit('장비', v_id::text, trim(p->>'name') || ' (' || v_code || ')', '등록', '');
    perform public._equipment_event(v_id, '등록', '', public._equipment_place(v_loc, p->>'place_note'), coalesce(p->>'_source', ''));
    return v_id;
  end if;

  v_id := (p->>'id')::bigint;
  select * into old from public.equipment where id = v_id for update;
  if old.id is null then raise exception '장비를 찾을 수 없습니다.'; end if;
  v_code := public._equipment_code(coalesce(nullif(trim(p->>'code'), ''), old.code), v_id);
  if old.whereabouts <> '제자리' and (v_loc is distinct from old.location_id) then
    raise exception '% 인 장비입니다. 위치는 반입(수리 완료) 처리할 때 정하세요.', old.whereabouts;
  end if;
  o := jsonb_build_object('code', old.code, 'name', old.name, 'model', old.model, 'maker', old.maker, 'serial_no', old.serial_no, 'gtin', old.gtin,
         'owner', old.owner, 'acquired_on', old.acquired_on, 'note', old.note, 'linked', coalesce(public.location_path(old.linked_location_id), ''));
  update public.equipment set code = v_code, name = trim(p->>'name'), model = trim(coalesce(p->>'model', '')), maker = trim(coalesce(p->>'maker', '')),
    serial_no = trim(coalesce(p->>'serial_no', '')), gtin = v_gtin, location_id = v_loc, place_note = trim(coalesce(p->>'place_note', '')),
    linked_location_id = v_link, owner = trim(coalesce(p->>'owner', '')), acquired_on = v_date, note = coalesce(p->>'note', '')
  where id = v_id;
  select jsonb_build_object('code', code, 'name', name, 'model', model, 'maker', maker, 'serial_no', serial_no, 'gtin', gtin,
         'owner', owner, 'acquired_on', acquired_on, 'note', note, 'linked', coalesce(public.location_path(linked_location_id), ''))
    into n from public.equipment where id = v_id;
  v_detail := public._diff(o, n, '{"code":"코드(QR 값)","name":"장비명","model":"모델","maker":"제조사","serial_no":"시리얼","gtin":"GTIN","owner":"담당자","acquired_on":"도입일","note":"메모","linked":"연동 보관위치"}');
  if v_detail is not null then perform public._audit('장비', v_id::text, trim(p->>'name') || ' (' || v_code || ')', '수정', v_detail); end if;
  -- 위치를 바꿨으면 이동 이력으로 남김
  if v_loc is distinct from old.location_id or trim(coalesce(p->>'place_note', '')) <> old.place_note then
    perform public._equipment_event(v_id, '이동', public._equipment_place(old.location_id, old.place_note),
            public._equipment_place(v_loc, p->>'place_note'), '정보 수정에서 변경');
  end if;
  return v_id;
end $$;

-- 장비 동작: move(이동) · out(반출) · in(반입) · repair_out(수리 의뢰) · repair_in(수리 완료) · status(상태 변경) · found(소재 확인)
--            dispose(폐기, 관리자) · restore(폐기 취소, 관리자). 바뀐 장비를 돌려줌
create or replace function public.equipment_action(p_id bigint, p_action text, p jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare e public.equipment; v_loc bigint; v_place text; v_from text; v_to text; v_due date; v_status text;
  v_note text := trim(coalesce(p->>'note', '')); v_dest text := trim(coalesce(p->>'to', ''));
begin
  perform public._me();
  select * into e from public.equipment where id = p_id for update;
  if e.id is null then raise exception '장비를 찾을 수 없습니다.'; end if;
  if e.status = '폐기' and p_action <> 'restore' then raise exception '폐기된 장비입니다.'; end if;
  begin
    v_due := nullif(trim(coalesce(p->>'due', '')), '')::date;
  exception when others then raise exception '반입 예정일 "%" 을(를) 날짜로 읽을 수 없습니다.', p->>'due';
  end;
  v_from := public._equipment_place(e.location_id, e.place_note);

  if p_action = 'move' then
    if e.whereabouts <> '제자리' then raise exception '% 인 장비입니다. 먼저 반입(수리 완료) 처리하세요.', e.whereabouts; end if;
    if e.linked_location_id is not null then
      raise exception '보관위치와 연동된 장비입니다. 위치는 관리 > 보관위치에서 그 보관위치를 옮기세요.';
    end if;
    v_loc := public._equipment_location(nullif(p->>'location_id', '')::bigint);
    v_place := trim(coalesce(p->>'place_note', ''));
    if v_loc is not distinct from e.location_id and v_place = e.place_note then raise exception '지금 위치와 같습니다.'; end if;
    update public.equipment set location_id = v_loc, place_note = v_place, check_needed = false, check_note = '' where id = p_id;
    perform public._equipment_event(p_id, '이동', v_from, public._equipment_place(v_loc, v_place), v_note);

  elsif p_action in ('out', 'repair_out') then
    if e.whereabouts <> '제자리' then raise exception '이미 % 입니다.', e.whereabouts; end if;
    if v_dest = '' then raise exception '%를 입력하세요.', case when p_action = 'out' then '반출처(어디로, 누구에게)' else '수리처' end; end if;
    v_status := nullif(trim(coalesce(p->>'status', '')), '');
    if v_status is not null and v_status not in ('정상', '점검 필요', '고장') then raise exception '상태 "%" 은(는) 쓸 수 없습니다.', v_status; end if;
    update public.equipment set whereabouts = case when p_action = 'out' then '반출 중' else '수리 의뢰 중' end,
      out_to = v_dest, out_due = v_due, status = coalesce(v_status, status) where id = p_id;
    perform public._equipment_event(p_id, case when p_action = 'out' then '반출' else '수리 의뢰' end, v_from, v_dest,
      concat_ws(' · ', nullif(v_note, ''), case when v_due is not null then '반입 예정 ' || v_due end,
                case when v_status is not null and v_status <> e.status then '상태 ' || e.status || ' → ' || v_status end));

  elsif p_action in ('in', 'repair_in') then
    if p_action = 'in' and e.whereabouts <> '반출 중' then raise exception '반출 중인 장비가 아닙니다.'; end if;
    if p_action = 'repair_in' and e.whereabouts <> '수리 의뢰 중' then raise exception '수리 의뢰 중인 장비가 아닙니다.'; end if;
    -- 돌아온 자리: 보내지 않으면 원래 위치 그대로
    v_loc := case when p ? 'location_id' and e.linked_location_id is null then public._equipment_location(nullif(p->>'location_id', '')::bigint) else e.location_id end;
    v_place := case when p ? 'place_note' then trim(coalesce(p->>'place_note', '')) else e.place_note end;
    v_status := case when p_action = 'repair_in' then coalesce(nullif(trim(coalesce(p->>'status', '')), ''), '정상') else e.status end;
    if v_status not in ('정상', '점검 필요', '고장') then raise exception '상태 "%" 은(는) 쓸 수 없습니다.', v_status; end if;
    update public.equipment set whereabouts = '제자리', out_to = '', out_due = null, location_id = v_loc, place_note = v_place, status = v_status,
      check_needed = false, check_note = '' where id = p_id;
    perform public._equipment_event(p_id, case when p_action = 'in' then '반입' else '수리 완료' end, e.out_to, public._equipment_place(v_loc, v_place),
      concat_ws(' · ', nullif(v_note, ''), case when v_status <> e.status then '상태 ' || e.status || ' → ' || v_status end));

  elsif p_action = 'status' then
    v_status := trim(coalesce(p->>'status', ''));
    if v_status not in ('정상', '점검 필요', '고장') then raise exception '상태 "%" 은(는) 쓸 수 없습니다. (정상, 점검 필요, 고장)', v_status; end if;
    if v_status = e.status then raise exception '이미 "%" 상태입니다.', v_status; end if;
    update public.equipment set status = v_status where id = p_id;
    perform public._equipment_event(p_id, '상태 변경', '', '', concat_ws(' · ', e.status || ' → ' || v_status, nullif(v_note, '')));

  elsif p_action = 'found' then
    -- 실사에서 못 찾았던 장비를 찾음 (자리는 그대로일 때. 자리가 바뀌었으면 이동을 씀)
    if not e.check_needed then raise exception '소재 확인이 필요한 장비가 아닙니다.'; end if;
    update public.equipment set check_needed = false, check_note = '' where id = p_id;
    perform public._equipment_event(p_id, '소재 확인', '', v_from, v_note);

  elsif p_action = 'dispose' then
    perform public._require_admin();
    update public.equipment set status = '폐기', whereabouts = '제자리', out_to = '', out_due = null, linked_location_id = null,
      check_needed = false, check_note = '' where id = p_id;
    perform public._equipment_event(p_id, '폐기', v_from, '', concat_ws(' · ', nullif(v_note, ''),
      case when e.whereabouts <> '제자리' then e.whereabouts || ' 상태에서 폐기 (' || e.out_to || ')' end,
      case when e.linked_location_id is not null then '보관위치 연동 해제: ' || public.location_path(e.linked_location_id) end));

  elsif p_action = 'restore' then
    perform public._require_admin();
    if e.status <> '폐기' then raise exception '폐기된 장비가 아닙니다.'; end if;
    update public.equipment set status = '정상' where id = p_id;
    perform public._equipment_event(p_id, '상태 변경', '', '', concat_ws(' · ', '폐기 → 정상 (폐기 취소)', nullif(v_note, '')));

  else
    raise exception '알 수 없는 동작입니다: %', p_action;
  end if;
  return (select public._equipment_json(x) from public.equipment x where x.id = p_id);
end $$;

-- 같은 모델에 같은 시리얼 번호가 이미 있으면 막음 (같은 장비를 두 번 등록하는 실수 방지. 시리얼을 비운 장비는 검사하지 않음)
create or replace function public._equipment_serial(p_model text, p_serial text, p_self bigint) returns void
language plpgsql stable security definer set search_path = public as $$
declare v_serial text := trim(coalesce(p_serial, '')); v_other text;
begin
  if v_serial = '' then return; end if;
  select name || ' (' || code || ')' into v_other from public.equipment
  where lower(trim(serial_no)) = lower(v_serial) and lower(trim(model)) = lower(trim(coalesce(p_model, ''))) and id is distinct from p_self
  order by id limit 1;
  if v_other is not null then
    raise exception '시리얼 "%" 은(는) 같은 모델의 장비 "%" 에 이미 등록되어 있습니다. 같은 장비를 두 번 올린 것이 아닌지 확인하세요.', v_serial, v_other;
  end if;
end $$;

-- 장비 일괄 수정: 여러 대의 값을 한 번에 바꿈. 줄마다 따로 처리해 되는 줄은 반영하고, 안 된 줄은 사유와 함께 돌려줌.
--   p_rows: [{ id, 바꿀 항목만 … }]  항목: name · model · maker · serial_no · owner · note (관리자만)
--                                         location_id · place_note (이동으로 기록) · status (상태 변경으로 기록) (모든 사용자)
--   반출 · 수리 의뢰 · 폐기 · 코드 변경은 여기서 하지 않음 (한 대씩, 장비 창에서)
create or replace function public.update_equipment_bulk(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; e public.equipment; n public.equipment; i int := 0; v_changed int := 0; errs jsonb := '[]'; v_did boolean;
  o jsonb; nn jsonb; v_detail text; v_loc bigint; v_place text; v_status text;
  v_admin boolean := (public._me()).role = 'admin';
begin
  if jsonb_typeof(coalesce(p_rows, '[]')) <> 'array' then raise exception '보낸 내용의 모양이 올바르지 않습니다.'; end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    i := i + 1;
    begin
      v_did := false;
      select * into e from public.equipment where id = (r->>'id')::bigint for update;
      if e.id is null then raise exception '장비를 찾을 수 없습니다.'; end if;
      if e.status = '폐기' then raise exception '폐기된 장비입니다.'; end if;

      -- 장비 정보 (관리자만). 보낸 항목만 바꿈
      n := e;
      if r ? 'name' then n.name := trim(coalesce(r->>'name', '')); end if;
      if r ? 'model' then n.model := trim(coalesce(r->>'model', '')); end if;
      if r ? 'maker' then n.maker := trim(coalesce(r->>'maker', '')); end if;
      if r ? 'serial_no' then n.serial_no := trim(coalesce(r->>'serial_no', '')); end if;
      if r ? 'owner' then n.owner := trim(coalesce(r->>'owner', '')); end if;
      if r ? 'note' then n.note := coalesce(r->>'note', ''); end if;
      if (n.name, n.model, n.maker, n.serial_no, n.owner, n.note) is distinct from (e.name, e.model, e.maker, e.serial_no, e.owner, e.note) then
        if not v_admin then raise exception '장비 정보(이름 · 모델 · 시리얼 · 담당자 등)는 관리자만 바꿀 수 있습니다.'; end if;
        if n.name = '' then raise exception '장비명은 비울 수 없습니다.'; end if;
        if (n.model, n.serial_no) is distinct from (e.model, e.serial_no) then perform public._equipment_serial(n.model, n.serial_no, e.id); end if;
        o := jsonb_build_object('name', e.name, 'model', e.model, 'maker', e.maker, 'serial_no', e.serial_no, 'owner', e.owner, 'note', e.note);
        nn := jsonb_build_object('name', n.name, 'model', n.model, 'maker', n.maker, 'serial_no', n.serial_no, 'owner', n.owner, 'note', n.note);
        update public.equipment set name = n.name, model = n.model, maker = n.maker, serial_no = n.serial_no, owner = n.owner, note = n.note where id = e.id;
        v_detail := public._diff(o, nn, '{"name":"장비명","model":"모델","maker":"제조사","serial_no":"시리얼","owner":"담당자","note":"메모"}');
        perform public._audit('장비', e.id::text, n.name || ' (' || e.code || ')', '수정', v_detail || ' / (일괄 수정)');
        v_did := true;
      end if;

      -- 위치 (이동과 같은 규칙 · 같은 이력)
      if r ? 'location_id' or r ? 'place_note' then
        v_loc := case when r ? 'location_id' then nullif(r->>'location_id', '')::bigint else e.location_id end;
        v_place := case when r ? 'place_note' then trim(coalesce(r->>'place_note', '')) else e.place_note end;
        if v_loc is distinct from e.location_id or v_place <> e.place_note then
          perform public.equipment_action(e.id, 'move', jsonb_build_object('location_id', v_loc, 'place_note', v_place, 'note', '일괄 수정'));
          v_did := true;
        end if;
      end if;

      -- 상태 (상태 변경과 같은 규칙 · 같은 이력)
      if r ? 'status' then
        v_status := trim(coalesce(r->>'status', ''));
        if v_status <> e.status then
          perform public.equipment_action(e.id, 'status', jsonb_build_object('status', v_status, 'note', '일괄 수정'));
          v_did := true;
        end if;
      end if;

      if v_did then v_changed := v_changed + 1; end if;
    exception when others then
      errs := errs || jsonb_build_object('id', (r->>'id')::bigint, 'code', e.code, 'name', e.name, 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('rows', i, 'changed', v_changed, 'errors', errs);
end $$;

-- 장비 엑셀 일괄등록 (관리자). 줄마다 따로 처리해 오류 줄만 빼고 등록하고, 오류 줄 번호와 사유를 돌려줌
create or replace function public.import_equipment(p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r jsonb; i int := 0; ok int := 0; errs jsonb := '[]'; v_loc bigint;
begin
  perform public._require_admin();
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]')) loop
    i := i + 1;
    begin
      v_loc := public._location_by_path(r->>'location');
      perform public.save_equipment((r - 'id' - 'location' - 'linked_location_id') || jsonb_build_object('location_id', v_loc, '_source', '엑셀 일괄등록'));
      ok := ok + 1;
    exception when others then
      errs := errs || jsonb_build_object('row', coalesce((r->>'_row')::int, i), 'message', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('rows', i, 'ok', ok, 'errors', errs);
end $$;

-- ---------- 장비 실사 ------------------------------------------------
-- 수량을 세지 않고 "그 자리에 있는지"를 확인한다. 결과는 기록으로 남고(수정·삭제 불가),
-- 못 찾은 장비에는 "소재 확인 필요" 표시(equipment.check_needed)가 붙는다. 다시 확인되거나 이동·반입하면 표시가 풀린다.
alter table public.equipment add column if not exists check_needed boolean not null default false;
alter table public.equipment add column if not exists check_note text not null default '';

create table if not exists public.equipment_counts (
  id              bigint generated always as identity primary key,
  created_at      timestamptz not null default now(),
  user_id         uuid references public.profiles(id),
  location_id     bigint references public.locations(id),   -- null = "위치 미지정" 장비를 대상으로 한 실사
  location_label  text not null default '',                 -- 그때의 위치 이름
  note            text not null default '',
  token           text unique                               -- 같은 실사를 두 번 보내도 한 번만 반영
);
alter table public.equipment_counts enable row level security;
create table if not exists public.equipment_count_items (
  id            bigint generated always as identity primary key,
  count_id      bigint not null references public.equipment_counts(id),
  equipment_id  bigint not null references public.equipment(id),
  code          text not null default '',
  name          text not null default '',
  result        text not null check (result in ('확인','못 찾음','반출·수리 중','다른 위치에서 발견')),
  place         text not null default '',     -- 실사 전 장부의 위치
  note          text not null default ''
);
create index if not exists equipment_count_items_count_idx on public.equipment_count_items (count_id);
-- 실사 결과의 용어 변경: '자리 비움' → '반출·수리 중' (DB 버전 11). 이미 저장된 기록도 새 용어로 바꿈.
-- 기록은 수정할 수 없게 막혀 있으므로 이 작업 동안만 잠시 풀고, 바꿀 것이 없으면 아무것도 하지 않음
alter table public.equipment_count_items drop constraint if exists equipment_count_items_result_check;
do $$ begin
  if exists (select 1 from public.equipment_count_items where result = '자리 비움') then
    alter table public.equipment_count_items disable trigger user;
    update public.equipment_count_items set result = '반출·수리 중' where result = '자리 비움';
    alter table public.equipment_count_items enable trigger user;
  end if;
end $$;
alter table public.equipment_count_items add constraint equipment_count_items_result_check
  check (result in ('확인','못 찾음','반출·수리 중','다른 위치에서 발견'));
alter table public.equipment_count_items enable row level security;
drop trigger if exists equipment_counts_immutable on public.equipment_counts;
create trigger equipment_counts_immutable before update or delete on public.equipment_counts
  for each row execute function public._equipment_event_immutable();
drop trigger if exists equipment_count_items_immutable on public.equipment_count_items;
create trigger equipment_count_items_immutable before update or delete on public.equipment_count_items
  for each row execute function public._equipment_event_immutable();

-- p: { location_id (없으면 위치 미지정 장비 대상), note, token,
--      items:  [{ equipment_id, result: 'found' | 'missing' | 'away', note }]   그 자리에 있어야 할 장비
--      extras: [{ equipment_id, move: true|false, note }] }                     다른 위치로 되어 있는데 여기서 발견된 장비
create or replace function public.submit_equipment_count(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_loc bigint := public._equipment_location(nullif(p->>'location_id', '')::bigint); it jsonb; e public.equipment;
  v_result text; v_note text; v_label text; v_token text := nullif(p->>'token', '');
begin
  perform public._me();
  if v_token is not null then
    select id into v_id from public.equipment_counts where token = v_token;
    if v_id is not null then return v_id; end if;   -- 이미 반영한 실사 (두 번 눌렀거나 다시 보냄)
  end if;
  if jsonb_array_length(coalesce(p->'items', '[]')) + jsonb_array_length(coalesce(p->'extras', '[]')) = 0 then
    raise exception '확인한 장비가 없습니다.';
  end if;
  v_label := coalesce(public.location_path(v_loc), '위치 미지정');
  insert into public.equipment_counts(user_id, location_id, location_label, note, token)
  values (auth.uid(), v_loc, v_label, trim(coalesce(p->>'note', '')), v_token) returning id into v_id;

  for it in select * from jsonb_array_elements(coalesce(p->'items', '[]')) loop
    select * into e from public.equipment where id = (it->>'equipment_id')::bigint for update;
    if e.id is null then raise exception '장비를 찾을 수 없습니다 (id %).', it->>'equipment_id'; end if;
    v_note := trim(coalesce(it->>'note', ''));
    v_result := case it->>'result' when 'found' then '확인' when 'missing' then '못 찾음' when 'away' then '반출·수리 중' end;
    if v_result is null then raise exception '실사 결과가 올바르지 않습니다: %', it->>'result'; end if;
    if e.status = '폐기' then raise exception '폐기된 장비는 실사 대상이 아닙니다: % (%)', e.name, e.code; end if;
    insert into public.equipment_count_items(count_id, equipment_id, code, name, result, place, note)
    values (v_id, e.id, e.code, e.name, v_result, public._equipment_place(e.location_id, e.place_note), v_note);
    if v_result = '확인' then
      if e.check_needed then
        update public.equipment set check_needed = false, check_note = '' where id = e.id;
        perform public._equipment_event(e.id, '소재 확인', '', '', '장비 실사에서 확인 (' || v_label || ')');
      end if;
    elsif v_result = '못 찾음' then
      if not e.check_needed or e.check_note <> v_note then
        update public.equipment set check_needed = true, check_note = v_note where id = e.id;
        if not e.check_needed then
          perform public._equipment_event(e.id, '소재 확인 필요', '', '', concat_ws(' · ', '장비 실사에서 찾지 못함 (' || v_label || ')', nullif(v_note, '')));
        end if;
      end if;
    end if;   -- '반출·수리 중'(반출 · 수리 중)은 기록만 남김
  end loop;

  for it in select * from jsonb_array_elements(coalesce(p->'extras', '[]')) loop
    select * into e from public.equipment where id = (it->>'equipment_id')::bigint for update;
    if e.id is null then raise exception '장비를 찾을 수 없습니다 (id %).', it->>'equipment_id'; end if;
    if e.status = '폐기' then raise exception '폐기된 장비입니다: % (%). 관리자가 폐기 취소한 뒤 다시 확인하세요.', e.name, e.code; end if;
    v_note := trim(coalesce(it->>'note', ''));
    insert into public.equipment_count_items(count_id, equipment_id, code, name, result, place, note)
    values (v_id, e.id, e.code, e.name, '다른 위치에서 발견', public._equipment_place(e.location_id, e.place_note), v_note);
    -- 이 위치로 옮기기: 제자리이고 보관위치 연동이 아닌 장비만 (반출·수리 중이면 기록만 남기고 사람이 반입 처리)
    if coalesce((it->>'move')::boolean, false) and v_loc is not null and e.whereabouts = '제자리' and e.linked_location_id is null
       and e.location_id is distinct from v_loc then
      update public.equipment set location_id = v_loc, place_note = '', check_needed = false, check_note = '' where id = e.id;
      perform public._equipment_event(e.id, '이동', public._equipment_place(e.location_id, e.place_note), public._equipment_place(v_loc, ''), '장비 실사에서 발견되어 옮김');
    elsif e.check_needed then
      update public.equipment set check_needed = false, check_note = '' where id = e.id;
      perform public._equipment_event(e.id, '소재 확인', '', '', '장비 실사에서 발견 (' || v_label || ')');
    end if;
  end loop;

  return v_id;
end $$;

create or replace function public.list_equipment_counts(p_limit int default 200) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return coalesce((
    select jsonb_agg(x order by (x->>'id')::bigint desc) from (
      select jsonb_build_object('id', c.id, 'created_at', c.created_at, 'location_id', c.location_id, 'location', c.location_label, 'note', c.note,
               'found', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '확인'), 'missing', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '못 찾음'), 'away', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '반출·수리 중'), 'extra', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '다른 위치에서 발견'),
               'user_name', (select name from public.profiles where id = c.user_id)) as x
      from public.equipment_counts c order by c.id desc limit greatest(1, least(coalesce(p_limit, 200), 100000))
    ) q), '[]');
end $$;

create or replace function public.get_equipment_count(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public._me();
  return (select jsonb_build_object('id', c.id, 'created_at', c.created_at, 'location', c.location_label, 'note', c.note,
            'found', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '확인'), 'missing', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '못 찾음'), 'away', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '반출·수리 중'), 'extra', (select count(*) from public.equipment_count_items i where i.count_id = c.id and i.result = '다른 위치에서 발견'),
            'user_name', (select name from public.profiles where id = c.user_id),
            'items', coalesce((select jsonb_agg(jsonb_build_object('equipment_id', i.equipment_id, 'code', i.code, 'name', i.name, 'result', i.result, 'place', i.place, 'note', i.note)
                                order by case i.result when '못 찾음' then 1 when '다른 위치에서 발견' then 2 when '반출·수리 중' then 3 else 4 end, i.name, i.code)
                               from public.equipment_count_items i where i.count_id = c.id), '[]'))
          from public.equipment_counts c where c.id = p_id);
end $$;

-- ---------- 게시판: 요청함 + 공지 · 변경 내역 (DB 버전 15) -------------
-- 요청: 누구나 쓰고 서로 볼 수 있음. 상태(접수 → 진행 중 → 완료 / 보류)는 관리자만 바꿈. 요청자는 접수 상태에서 수정, 끝나기 전 취소.
-- 요청과 댓글은 지우지 않음 (댓글 · 상태 변경 기록은 수정 · 삭제 불가).
-- 공지 · 변경 내역: 관리자만 씀. 변경 내역은 "언제부터 무엇이 가능해졌는지". 요청을 완료 처리하면서 함께 올릴 수 있음.
create table if not exists public.board_requests (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  user_id     uuid references public.profiles(id),
  kind        text not null check (kind in ('기능 요청','오류 신고','자료 수정')),
  title       text not null,
  body        text not null default '',
  status      text not null default '접수' check (status in ('접수','진행 중','완료','보류','취소')),
  status_note text not null default '',          -- 처리 내용 / 보류 · 취소 사유
  handled_by  uuid references public.profiles(id),
  handled_at  timestamptz
);
create table if not exists public.board_comments (
  id          bigint generated always as identity primary key,
  request_id  bigint not null references public.board_requests(id),
  created_at  timestamptz not null default now(),
  user_id     uuid references public.profiles(id),
  kind        text not null default '댓글' check (kind in ('댓글','상태','수정')),
  body        text not null
);
create index if not exists board_comments_request_idx on public.board_comments (request_id);
create table if not exists public.board_votes (
  request_id  bigint not null references public.board_requests(id),
  user_id     uuid not null references public.profiles(id),
  created_at  timestamptz not null default now(),
  primary key (request_id, user_id)
);
create table if not exists public.board_notices (
  id             bigint generated always as identity primary key,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  user_id        uuid references public.profiles(id),
  kind           text not null check (kind in ('공지','변경 내역')),
  title          text not null,
  body           text not null default '',
  effective_date date not null,                  -- 변경 내역: 언제부터 / 공지: 올린 날
  request_id     bigint references public.board_requests(id),
  active         boolean not null default true   -- false = 내림 (관리자에게만 보임)
);
create table if not exists public.board_notice_reads (
  notice_id  bigint not null references public.board_notices(id),
  user_id    uuid not null references public.profiles(id),
  read_at    timestamptz not null default now(),
  primary key (notice_id, user_id)
);
-- 가리기 (DB 버전 16): 개인정보를 잘못 적었거나 잘못 올린 글을 관리자가 가림. 지우지는 않고, 일반 사용자에게는 내용을 보내지 않음. 되돌릴 수 있음
alter table public.board_requests add column if not exists hidden boolean not null default false;
alter table public.board_requests add column if not exists hidden_note text not null default '';
alter table public.board_requests add column if not exists hidden_by uuid references public.profiles(id);
alter table public.board_requests add column if not exists hidden_at timestamptz;
-- 댓글 · 기록은 고칠 수 없으므로, 가린 댓글은 따로 적어 둠 (가리기 취소 = 이 줄을 지움)
create table if not exists public.board_hidden_comments (
  comment_id  bigint primary key references public.board_comments(id),
  user_id     uuid references public.profiles(id),
  created_at  timestamptz not null default now(),
  note        text not null default ''
);
alter table public.board_hidden_comments enable row level security;
alter table public.board_requests     enable row level security;
alter table public.board_comments     enable row level security;
alter table public.board_votes        enable row level security;
alter table public.board_notices      enable row level security;
alter table public.board_notice_reads enable row level security;

create or replace function public._board_comment_immutable() returns trigger language plpgsql as $$
begin
  raise exception '게시판의 댓글과 처리 기록은 수정하거나 삭제할 수 없습니다.';
end $$;
drop trigger if exists board_comments_immutable on public.board_comments;
create trigger board_comments_immutable before update or delete on public.board_comments
  for each row execute function public._board_comment_immutable();

-- 지금까지의 주요 변경 내역 (표가 비어 있을 때 한 번만 넣음)
do $$ begin
  if not exists (select 1 from public.board_notices) then
    insert into public.board_notices(kind, title, body, effective_date) values
      ('변경 내역', '재고관리 시스템 운영 시작', '입고 · 출고 · 이동 · 소분 · 실사 · 주문 · 엑셀 일괄등록 · 기록(Lot 추적)을 쓸 수 있습니다.', date '2026-12-07'),
      ('변경 내역', '중복 제품 합치기와 되돌리기', '관리 > 제품 정리에서 같은 제품이 둘로 등록된 것을 하나로 합칠 수 있습니다.', date '2026-12-07'),
      ('변경 내역', '보관위치 종류 아이콘과 위치 검색', '재고 현황의 위치 목록을 접고 펼치고, 이름으로 찾을 수 있습니다.', date '2026-12-07'),
      ('변경 내역', '장비 메뉴 추가', '장비 현황, QR 라벨 스캔, 이동 · 반출 · 반입 · 수리 기록, 장비 엑셀을 쓸 수 있습니다.', date '2026-12-09'),
      ('변경 내역', '장비 실사', '실사 > 장비 실사에서 위치별로 장비가 있는지 확인합니다. 못 찾은 장비에는 "소재 확인 필요"가 붙습니다.', date '2026-12-09'),
      ('변경 내역', '대시보드에서 장비 QR 스캔', '대시보드의 "장비 QR 스캔" 버튼으로 장비를 바로 엽니다.', date '2026-12-09'),
      ('변경 내역', '장비 코드 자동 추천', '새 장비를 등록할 때 다음 번호가 미리 채워지고, 이미 쓰는 코드는 입력하는 동안 알려 줍니다.', date '2026-12-09'),
      ('변경 내역', '장비 일괄 수정', '장비 화면의 "일괄 수정"으로 담당자 · 위치 · 상태를 여러 대 한꺼번에 바꿉니다. 같은 모델에 같은 시리얼은 등록되지 않습니다.', date '2026-12-09'),
      ('변경 내역', '주문: 이미 주문한 건 바로 등록', '주문 요청 창에서 "이미 주문했습니다"를 체크하면 요청 대기를 거치지 않고 주문 중으로 들어갑니다.', date '2026-12-14'),
      ('변경 내역', '반납(미사용분)', '출고했지만 쓰지 않은 미개봉 제품을 원래 Lot · 위치로 되돌립니다. 기록 > 입출고 기록의 출고 줄 또는 재고 줄의 작업 메뉴에서 합니다.', date '2026-12-14'),
      ('변경 내역', '게시판 추가', '요청(기능 요청 · 오류 신고 · 자료 수정)을 남기고 처리 상태를 볼 수 있습니다. 공지와 변경 내역도 여기에 올라옵니다.', public._today());
  end if;
end $$;

drop function if exists public._board_request_json(public.board_requests, uuid);
create or replace function public._board_request_json(r public.board_requests, p_me uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'hidden', r.hidden, 'hidden_note', r.hidden_note, 'hidden_at', r.hidden_at,
    'hidden_by', (select name from public.profiles where id = r.hidden_by),
    'id', r.id, 'created_at', r.created_at, 'updated_at', r.updated_at, 'user_id', r.user_id,
    'requester', (select name from public.profiles where id = r.user_id),
    'kind', r.kind, 'title', r.title, 'body', r.body, 'status', r.status, 'status_note', r.status_note,
    'handler', (select name from public.profiles where id = r.handled_by), 'handled_at', r.handled_at,
    'votes', (select count(*) from public.board_votes v where v.request_id = r.id),
    'voted', exists (select 1 from public.board_votes v where v.request_id = r.id and v.user_id = p_me),
    'comments', (select count(*) from public.board_comments c where c.request_id = r.id and c.kind = '댓글'));
$$;

create or replace function public.list_board() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  return jsonb_build_object(
    'requests', coalesce((select jsonb_agg(public._board_request_json(r, me.id) order by r.id desc) from public.board_requests r
                           where not r.hidden or me.role = 'admin'), '[]'),
    'notices', coalesce((select jsonb_agg(jsonb_build_object(
        'id', n.id, 'created_at', n.created_at, 'kind', n.kind, 'title', n.title, 'body', n.body,
        'effective_date', n.effective_date, 'request_id', n.request_id, 'active', n.active,
        'author', (select name from public.profiles where id = n.user_id),
        'read', exists (select 1 from public.board_notice_reads x where x.notice_id = n.id and x.user_id = me.id))
        order by n.effective_date desc, n.id desc)
      from public.board_notices n where n.active or me.role = 'admin'), '[]'));
end $$;

-- 메뉴 숫자와 대시보드 공지 띠: 안 읽은 공지 · 변경 내역 수, 안 읽은 공지 목록, (관리자) 접수 상태 요청 수
create or replace function public.board_counts() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles := public._me();
begin
  return jsonb_build_object(
    'unread', (select count(*) from public.board_notices n where n.active
                 and not exists (select 1 from public.board_notice_reads x where x.notice_id = n.id and x.user_id = me.id)),
    'open', case when me.role = 'admin' then (select count(*) from public.board_requests where status = '접수' and not hidden) else 0 end,
    'notices', coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'title', n.title, 'body', n.body, 'created_at', n.created_at,
                 'author', (select name from public.profiles where id = n.user_id)) order by n.id desc)
               from public.board_notices n where n.active and n.kind = '공지'
                 and not exists (select 1 from public.board_notice_reads x where x.notice_id = n.id and x.user_id = me.id)), '[]'));
end $$;

create or replace function public.get_board_request(p_id bigint) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me public.profiles := public._me(); r public.board_requests;
begin
  select * into r from public.board_requests where id = p_id;
  if r.id is null then raise exception '요청을 찾을 수 없습니다.'; end if;
  if r.hidden and me.role <> 'admin' then raise exception '관리자가 가린 요청입니다.'; end if;
  return public._board_request_json(r, me.id) || jsonb_build_object(
    'log', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'created_at', c.created_at, 'kind', c.kind,
               'hidden', h.comment_id is not null,
               'hidden_note', case when me.role = 'admin' then h.note end,
               'body', case when h.comment_id is not null and me.role <> 'admin' then '' else c.body end,   -- 가린 댓글의 내용은 일반 사용자에게 보내지 않음
               'user_name', (select name from public.profiles where id = c.user_id)) order by c.id)
             from public.board_comments c left join public.board_hidden_comments h on h.comment_id = c.id
             where c.request_id = r.id), '[]'),
    'notice_id', (select max(id) from public.board_notices where request_id = r.id));
end $$;

-- 요청 쓰기 / 본인 요청 수정(접수 상태에서만). p: { id, kind, title, body }
create or replace function public.save_board_request(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_id bigint := nullif(p->>'id','')::bigint; r public.board_requests;
  v_title text := trim(coalesce(p->>'title','')); v_body text := trim(coalesce(p->>'body',''));
  v_kind text := coalesce(nullif(trim(p->>'kind'),''), '기능 요청'); v_diff text;
begin
  if v_title = '' then raise exception '제목을 입력하세요.'; end if;
  if length(v_title) > 100 then raise exception '제목은 100자까지 쓸 수 있습니다. (지금 %자)', length(v_title); end if;
  if length(v_body) > 2000 then raise exception '내용은 2000자까지 쓸 수 있습니다. (지금 %자)', length(v_body); end if;
  if v_kind not in ('기능 요청','오류 신고','자료 수정') then raise exception '종류는 기능 요청 · 오류 신고 · 자료 수정 중 하나여야 합니다.'; end if;
  if v_id is null then
    insert into public.board_requests(user_id, kind, title, body) values (me.id, v_kind, v_title, v_body) returning id into v_id;
    return v_id;
  end if;
  select * into r from public.board_requests where id = v_id for update;
  if r.id is null then raise exception '요청을 찾을 수 없습니다.'; end if;
  if r.hidden then raise exception '관리자가 가린 요청입니다. 필요하면 새 요청으로 올려 주세요.'; end if;
  if r.user_id is distinct from me.id then raise exception '본인이 쓴 요청만 수정할 수 있습니다. 덧붙일 내용은 댓글로 남겨 주세요.'; end if;
  if r.status <> '접수' then raise exception '접수 상태에서만 수정할 수 있습니다. (현재: %) 덧붙일 내용은 댓글로 남겨 주세요.', r.status; end if;
  v_diff := concat_ws(' / ',
    case when r.kind <> v_kind then '종류: ' || r.kind || ' → ' || v_kind end,
    case when r.title <> v_title then '제목: ' || r.title || ' → ' || v_title end,
    case when r.body <> v_body then '내용 수정 (이전 내용: ' || case when r.body = '' then '없음' else r.body end || ')' end);
  if coalesce(v_diff, '') = '' then return v_id; end if;
  update public.board_requests set kind = v_kind, title = v_title, body = v_body, updated_at = now() where id = v_id;
  insert into public.board_comments(request_id, user_id, kind, body) values (v_id, me.id, '수정', v_diff);
  return v_id;
end $$;

-- p_action: vote(나도 필요함 켜기/끄기) | comment { body } | cancel { note } (요청자) | status { status, note, publish, publish_title } (관리자)
--           hide { note } · unhide (관리자: 요청 가리기)  |  hide_comment { comment_id, note } · unhide_comment { comment_id } (관리자: 댓글 · 기록 가리기)
create or replace function public.board_request_action(p_id bigint, p_action text, p jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); r public.board_requests;
  v_note text := trim(coalesce(p->>'note','')); v_body text := trim(coalesce(p->>'body','')); v_status text := trim(coalesce(p->>'status',''));
  v_notice bigint; v_cid bigint := nullif(p->>'comment_id','')::bigint;
begin
  select * into r from public.board_requests where id = p_id for update;
  if r.id is null then raise exception '요청을 찾을 수 없습니다.'; end if;
  if length(v_note) > 1000 then raise exception '처리 내용(사유)은 1000자까지 쓸 수 있습니다.'; end if;
  if p_action in ('hide','unhide','hide_comment','unhide_comment') then
    if me.role <> 'admin' then raise exception '가리기는 관리자만 할 수 있습니다.'; end if;
    if p_action in ('hide','hide_comment') and v_note = '' then raise exception '가리는 사유를 적어 주세요. (예: 개인정보 포함, 잘못 올림)'; end if;
    if p_action = 'hide' then
      if r.hidden then raise exception '이미 가린 요청입니다.'; end if;
      update public.board_requests set hidden = true, hidden_note = v_note, hidden_by = me.id, hidden_at = now() where id = p_id;
      insert into public.board_comments(request_id, user_id, kind, body) values (p_id, me.id, '상태', '요청 가림 / ' || v_note);
    elsif p_action = 'unhide' then
      if not r.hidden then raise exception '가린 요청이 아닙니다.'; end if;
      update public.board_requests set hidden = false, hidden_note = '', hidden_by = null, hidden_at = null where id = p_id;
      insert into public.board_comments(request_id, user_id, kind, body) values (p_id, me.id, '상태', '요청 가리기 취소');
    else
      if not exists (select 1 from public.board_comments where id = v_cid and request_id = p_id) then raise exception '댓글을 찾을 수 없습니다.'; end if;
      if p_action = 'hide_comment' then
        if exists (select 1 from public.board_hidden_comments where comment_id = v_cid) then raise exception '이미 가린 글입니다.'; end if;
        insert into public.board_hidden_comments(comment_id, user_id, note) values (v_cid, me.id, v_note);
        insert into public.board_comments(request_id, user_id, kind, body) values (p_id, me.id, '상태', '글 하나를 가림 / ' || v_note);
      else
        delete from public.board_hidden_comments where comment_id = v_cid;
        if not found then raise exception '가린 글이 아닙니다.'; end if;
        insert into public.board_comments(request_id, user_id, kind, body) values (p_id, me.id, '상태', '글 가리기 취소');
      end if;
    end if;
    return jsonb_build_object('id', p_id);
  end if;
  if r.hidden and me.role <> 'admin' then raise exception '관리자가 가린 요청입니다.'; end if;
  if p_action = 'vote' then
    if r.user_id is not distinct from me.id then raise exception '본인이 쓴 요청에는 누를 수 없습니다.'; end if;
    if r.status not in ('접수','진행 중') then raise exception '이미 끝난 요청입니다. (현재: %)', r.status; end if;
    if exists (select 1 from public.board_votes where request_id = p_id and user_id = me.id) then
      delete from public.board_votes where request_id = p_id and user_id = me.id;
    else
      insert into public.board_votes(request_id, user_id) values (p_id, me.id);
    end if;
  elsif p_action = 'comment' then
    if v_body = '' then raise exception '댓글 내용을 입력하세요.'; end if;
    if length(v_body) > 1000 then raise exception '댓글은 1000자까지 쓸 수 있습니다. (지금 %자)', length(v_body); end if;
    insert into public.board_comments(request_id, user_id, body) values (p_id, me.id, v_body);
    update public.board_requests set updated_at = now() where id = p_id;
  elsif p_action = 'cancel' then
    if r.user_id is distinct from me.id then raise exception '본인이 쓴 요청만 취소할 수 있습니다. 관리자는 보류로 처리하세요.'; end if;
    if r.status not in ('접수','진행 중') then raise exception '이미 끝난 요청입니다. (현재: %)', r.status; end if;
    update public.board_requests set status = '취소', status_note = v_note, updated_at = now() where id = p_id;
    insert into public.board_comments(request_id, user_id, kind, body)
    values (p_id, me.id, '상태', r.status || ' → 취소' || case when v_note <> '' then ' / ' || v_note else '' end);
  elsif p_action = 'status' then
    if me.role <> 'admin' then raise exception '요청의 상태는 관리자만 바꿀 수 있습니다.'; end if;
    if v_status not in ('접수','진행 중','완료','보류') then raise exception '상태는 접수 · 진행 중 · 완료 · 보류 중 하나여야 합니다.'; end if;
    if r.status = '취소' then raise exception '요청자가 취소한 요청입니다. 다시 필요하면 새 요청으로 올려 주세요.'; end if;
    if r.status = v_status then raise exception '이미 % 상태입니다.', v_status; end if;
    if v_status in ('완료','보류') and v_note = '' then raise exception '완료 · 보류는 처리 내용(사유)을 적어 주세요.'; end if;
    update public.board_requests set status = v_status, status_note = v_note, handled_by = me.id, handled_at = now(), updated_at = now() where id = p_id;
    insert into public.board_comments(request_id, user_id, kind, body)
    values (p_id, me.id, '상태', r.status || ' → ' || v_status || case when v_note <> '' then ' / ' || v_note else '' end);
    if v_status = '완료' and coalesce(nullif(p->>'publish','')::boolean, false) then
      insert into public.board_notices(user_id, kind, title, body, effective_date, request_id)
      values (me.id, '변경 내역', left(coalesce(nullif(trim(p->>'publish_title'),''), r.title), 100), v_note, public._today(), p_id)
      returning id into v_notice;
      insert into public.board_notice_reads(notice_id, user_id) values (v_notice, me.id);
    end if;
  else
    raise exception '잘못된 작업입니다.';
  end if;
  return jsonb_build_object('id', p_id, 'notice_id', v_notice);
end $$;

-- 공지 · 변경 내역 쓰기 / 수정 / 내리기 (관리자). p: { id, kind, title, body, effective_date, active }
create or replace function public.save_notice(p jsonb) returns bigint
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); v_id bigint := nullif(p->>'id','')::bigint; n public.board_notices;
  v_title text; v_body text; v_kind text := trim(coalesce(p->>'kind',''));
begin
  perform public._require_admin();
  if v_id is not null then
    select * into n from public.board_notices where id = v_id for update;
    if n.id is null then raise exception '글을 찾을 수 없습니다.'; end if;
  end if;
  v_title := trim(coalesce(p->>'title', n.title, ''));
  v_body := trim(coalesce(p->>'body', n.body, ''));
  if v_title = '' then raise exception '제목을 입력하세요.'; end if;
  if length(v_title) > 100 then raise exception '제목은 100자까지 쓸 수 있습니다. (지금 %자)', length(v_title); end if;
  if length(v_body) > 2000 then raise exception '내용은 2000자까지 쓸 수 있습니다. (지금 %자)', length(v_body); end if;
  if v_id is null then
    if v_kind not in ('공지','변경 내역') then raise exception '종류는 공지 또는 변경 내역이어야 합니다.'; end if;
    insert into public.board_notices(user_id, kind, title, body, effective_date)
    values (me.id, v_kind, v_title, v_body, coalesce(nullif(p->>'effective_date','')::date, public._today()))
    returning id into v_id;
    insert into public.board_notice_reads(notice_id, user_id) values (v_id, me.id);
    return v_id;
  end if;
  update public.board_notices set title = v_title, body = v_body,
    effective_date = coalesce(nullif(p->>'effective_date','')::date, n.effective_date),
    active = coalesce(nullif(p->>'active','')::boolean, n.active), updated_at = now()
  where id = v_id;
  return v_id;
end $$;

-- 읽음 표시. p_ids: [공지 id …]
create or replace function public.mark_notices_read(p_ids jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare me public.profiles := public._me(); n int;
begin
  insert into public.board_notice_reads(notice_id, user_id)
  select b.id, me.id from public.board_notices b
   where b.id in (select value::bigint from jsonb_array_elements_text(coalesce(p_ids, '[]')))
  on conflict do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------- 자동 유지(keep-alive) ---------------------------------
-- 무료 플랜은 1주일간 DB 활동이 없으면 일시정지됨. GitHub Actions 가 3일마다 호출(.github/workflows/keepalive.yml).
-- 로그인 없이 호출 가능하지만 데이터는 돌려주지 않음 (정상 여부와 시각만).
create or replace function public.keepalive() returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  select count(*) into n from public.locations;   -- 실제 DB 조회로 활동 기록
  return jsonb_build_object('ok', true, 'at', now());
end $$;

-- ---------- 실행 권한: 기본 차단 + 허용 목록 --------------------------
-- 모든 함수를 먼저 막고, 앱이 호출하는 함수만 이름으로 허용한다.
-- (새 RPC 를 만들면 아래 목록에 추가. 내부 헬퍼(_로 시작 등)는 절대 넣지 않음)
-- 허용된 함수는 각자 안에서 "로그인·승인 여부(_me)" 또는 관리자 여부를 검사한다.
revoke execute on all functions in schema public from public, anon, authenticated;
do $$
declare f regprocedure;
  api text[] := array[
    -- 공통
    'bootstrap','update_my_name','change_my_password','list_categories','list_people','list_purposes',
    -- 재고·제품
    'list_products','list_stock','save_product','link_gtin','receive','consume','consume_unit','return_stock','move_stock','aliquot','change_status',
    'adjust_stock','fefo_plan','issue_fefo','update_lot','search_lots','lot_trace','import_rows','product_units',
    -- 기록·경고·실사
    'list_transactions','list_audit','get_alerts','ack_alert','unack_alert','ledger_check',
    'submit_stocktake','begin_stocktake','end_stocktake','active_stocktakes','list_stocktakes','get_stocktake','list_stocktake_items',
    -- 주문
    'create_order','place_orders','order_action','receive_order','list_orders','get_order',
    -- 관리자 (함수 안에서 관리자 검사)
    'save_location','delete_location','save_category','save_subcategory','delete_category','delete_subcategory',
    'list_users','update_user','reset_user_password','set_setting',
    'merge_candidates','mark_not_same','merge_products','unmerge_products','list_merges',
    -- 장비 (등록·정보 수정·폐기·엑셀은 함수 안에서 관리자 검사)
    'list_equipment','find_equipment','list_equipment_events','equipment_action','save_equipment','import_equipment',
    'submit_equipment_count','list_equipment_counts','get_equipment_count','next_equipment_code','update_equipment_bulk',
    -- 게시판 (상태 변경 · 공지 쓰기는 함수 안에서 관리자 검사)
    'list_board','board_counts','get_board_request','save_board_request','board_request_action','save_notice','mark_notices_read'];
begin
  for f in select p.oid::regprocedure from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname = any(api) loop
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
-- 자동 유지 함수만 비로그인(anon) 호출 허용 (데이터 반환 없음)
grant execute on function public.keepalive() to anon, authenticated;
