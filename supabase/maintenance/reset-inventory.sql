-- =====================================================================
-- 재고 자료 초기화 (1회용 · 되돌릴 수 없음)
--   잘못 올린 초기 자료를 지우고 다시 시작할 때만 사용합니다.
--   평소 업데이트에 쓰는 schema.sql 이 아닙니다. 함께 실행하지 마세요.
--
-- 지우는 것 : 제품, 재고(Lot·수량), 입출고 기록, 주문, 실사 기록,
--             경고 확인 기록, 제품 합치기 기록, 제품·Lot 변경 이력
-- 남기는 것 : 사용자, 보관위치, 분류, 설정, 장비와 장비 이력 · 장비 실사 기록, 사용자·보관위치·분류·설정·장비 변경 이력
--
-- 실행 전에
--   1) 비공개 저장소 Ugenecell/inventory-backup > Actions > "DB backup" > Run workflow 로 직전 백업을 받습니다. (되돌릴 유일한 방법)
--   2) 다른 사용자가 쓰지 않는 시간에 실행합니다.
--   3) 아래 v_confirm 의 '아니오' 를 '초기화' 로 바꾼 뒤 Run 합니다. (바꾸지 않으면 아무것도 지우지 않고 멈춥니다)
-- 실행 후
--   결과 표에서 지운 건수와 남은 건수를 확인하고, 모든 사용자가 사이트를 새로고침합니다.
--   브라우저에 남아 있던 "진행 중인 실사"와 "바코드 등록 초안"은 버리세요.
-- =====================================================================
do $$
declare
  v_confirm text := '아니오';   -- ← 실행하려면 '초기화' 로 바꾸세요
  v_tables  text[] := array['products','lots','stock','transactions','orders','order_events',
                            'stocktakes','stocktake_items','stocktake_sessions','alert_acks','product_merges','product_not_same'];
  v_keep    text[] := array['profiles','locations','categories','subcategories','settings','equipment','equipment_events','equipment_counts','equipment_count_items',
                            'board_requests','board_comments','board_votes','board_notices','board_notice_reads','board_hidden_comments'];
  t text; n bigint; v_audit bigint; v_summary text := '';
begin
  if v_confirm <> '초기화' then
    raise exception '초기화하지 않았습니다. 정말 지우려면 이 SQL 의 v_confirm 값을 ''초기화'' 로 바꾼 뒤 다시 실행하세요.';
  end if;

  create temp table if not exists _reset_report (ord int, item text, before_rows bigint, after_rows bigint, note text) on commit preserve rows;
  delete from _reset_report;
  foreach t in array v_tables loop
    execute format('select count(*) from public.%I', t) into n;
    insert into _reset_report values (array_position(v_tables, t), t, n, null, '지움');
    if n > 0 then v_summary := v_summary || t || ' ' || n || ' · '; end if;
  end loop;
  foreach t in array v_keep loop
    execute format('select count(*) from public.%I', t) into n;
    insert into _reset_report values (100 + array_position(v_keep, t), t, n, null, '남김');
  end loop;
  select count(*) into v_audit from public.audit_log where entity in ('제품','Lot');
  insert into _reset_report values (50, 'audit_log (제품·Lot 변경 이력)', v_audit, null, '지움');

  -- 서로 참조하는 표를 한 번에 비움 (입출고 기록 등의 "수정·삭제 금지"는 줄 단위 삭제에만 걸리므로, 표를 통째로 비우는 이 작업은 DB 소유자만 가능)
  truncate table public.stock, public.transactions, public.stocktake_items, public.stocktakes, public.stocktake_sessions,
                 public.order_events, public.orders, public.alert_acks, public.product_merges, public.product_not_same,
                 public.lots, public.products;
  -- 변경 이력은 제품·Lot 것만 지움 (이 작업 동안만 수정·삭제 금지를 끔)
  alter table public.audit_log disable trigger audit_log_immutable;
  delete from public.audit_log where entity in ('제품','Lot');
  alter table public.audit_log enable trigger audit_log_immutable;
  -- 초기화했다는 사실은 변경 이력에 남김
  insert into public.audit_log(user_id, entity, entity_id, entity_label, action, detail)
  values (null, '설정', 'reset', '재고 자료 초기화', '초기화',
          '제품·재고·입출고 기록·주문·실사 기록을 모두 지움 (SQL Editor 에서 실행). 지운 건수: ' || coalesce(nullif(rtrim(v_summary, ' ·'), ''), '없음'));

  foreach t in array v_tables || v_keep loop
    execute format('select count(*) from public.%I', t) into n;
    update _reset_report set after_rows = n where item = t;
  end loop;
  update _reset_report set after_rows = (select count(*) from public.audit_log where entity in ('제품','Lot')) where ord = 50;
end $$;

-- 결과: 지운 표는 "실행 후"가 0, 남긴 표는 실행 전과 같아야 합니다.
select note as "구분", item as "표", before_rows as "실행 전", after_rows as "실행 후",
       case when note = '지움' and after_rows = 0 then '✔' when note = '남김' and after_rows = before_rows then '✔' else '확인 필요' end as "결과"
from _reset_report order by ord;
