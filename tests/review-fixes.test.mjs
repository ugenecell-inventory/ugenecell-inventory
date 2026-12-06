// 전수 점검에서 찾은 문제의 재발 방지 테스트 — 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setupDb, isoDate } from './helpers.mjs';

const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });
const schema = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

test('날짜: DB 의 "오늘"과 기간 조회는 한국 시간 기준 (UTC 기준이면 오전 9시 전에 하루 어긋남)', async () => {
  const t = await setupDb();
  // DB 의 오늘(UTC)을 그대로 쓰는 코드가 다시 들어오지 않게
  assert.equal((schema.match(/current_date/g) || []).length, 0, 'schema.sql 에 current_date 를 쓰지 말고 public._today() 사용');
  const q = async (sql) => (await t.db.query(sql)).rows[0].r;
  // 한국 날짜 12-04 의 시작 = UTC 12-03 15:00
  assert.equal(await q(`select public._day_start(date '2026-12-04') = timestamptz '2026-12-03 15:00:00+00' as r`), true);
  assert.equal(await q(`select public._today() = (now() at time zone 'Asia/Seoul')::date as r`), true);
  // 기간 조회가 한국 날짜 기준으로 잘림: 방금 만든 기록은 "한국 날짜의 오늘"로 조회됨
  const a = await t.loc('A');
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  await t.rpc('receive', { p: { product_id: pid, qty: 1, location_id: a } });
  const kst = await q(`select public._today()::text as r`);
  assert.equal((await t.rpc('list_transactions', { p_from: kst, p_to: kst })).length, 1);
  assert.equal((await t.rpc('list_audit', { p_from: kst, p_to: kst })).length > 0, true);
  const yesterday = await q(`select (public._today() - 1)::text as r`);
  assert.equal((await t.rpc('list_transactions', { p_from: yesterday, p_to: yesterday })).length, 0);
  // 입고일을 보내지 않는 경로(주문 입고·엑셀·실사 발견)의 기본 입고일도 한국 날짜
  assert.equal(await q(`select (received_date = public._today()) as r from public.lots limit 1`), true);
});

test('수량: 터무니없이 큰 값(수량 칸에 바코드가 찍힌 경우 등)은 거부', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  await rejects(t.rpc('receive', { p: { product_id: pid, qty: 8801234567890, location_id: a } }), /너무 큽니다/);
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 5, location_id: a } });
  await rejects(t.rpc('adjust_stock', { p_lot: lot, p_location: a, p_new_qty: 8801234567890 }), /너무 큽니다/);
  await rejects(t.rpc('create_order', { p: { product_id: pid, qty: 1e12 } }), /너무 큽니다/);
  assert.equal(await t.total(pid), 5);
});

test('입고: 주문 번호는 주문 입고에서만 붙음, 숨긴 보관위치로는 입고·소분 불가', async () => {
  const t = await setupDb();
  const a = await t.loc('A'), b = await t.loc('B');
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  const oid = Number(await t.rpc('create_order', { p: { product_id: pid, qty: 3 } }));
  // 화면에서 직접 부르는 입고에 order_id 를 넣어도 주문에 붙지 않음
  t.as('member');
  await t.rpc('receive', { p: { product_id: pid, qty: 1, location_id: a, order_id: oid } });
  let od = await t.rpc('get_order', { p_id: oid });
  assert.equal(od.receipts.length, 0); assert.equal(Number(od.received_qty), 0);
  await rejects(t.rpc('_receive_impl', { p: { product_id: pid, qty: 1, location_id: a }, p_order: oid }), /permission denied/);
  // 주문 입고는 그대로 연결됨
  await t.rpc('receive_order', { p_order: oid, p: { qty: 3, location_id: a } });
  od = await t.rpc('get_order', { p_id: oid });
  assert.equal(od.receipts.length, 1); assert.equal(od.status, '입고완료');
  // 숨긴 위치
  t.as('admin');
  await t.rpc('save_location', { p: { id: b, name: 'B', parent_id: null, active: false } });
  await rejects(t.rpc('receive', { p: { product_id: pid, qty: 1, location_id: b } }), /숨긴 위치/);
  const lot = (await t.stockOf(pid))[0].lot_id;
  await rejects(t.rpc('aliquot', { p_lot: lot, p_from: a, p_src_qty: 1, p_to: b, p_count: 10, p_unit: 'tube' }), /위치가 올바르지/);
  const r = await t.rpc('import_rows', { rows: [{ category: '시약', name: 'P', company: 'C', cat_no: 'P1', unit: '병', qty: 1, location: 'B' }], p_skip_errors: true });
  assert.equal(r.ok, 0); assert.match(r.errors[0].message, /숨긴 보관위치/);
  assert.ok(await t.ledgerOk());
});

test('주문: 단위가 다른 제품으로는 입고 불가, 관리자 정정으로 단위·상태 바로잡기, 제품 단위 변경 시 주문도 따라감', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  // 미등록 품목을 box 로 주문한 뒤, 같은 회사·Cat# 제품이 ea 로 등록됨
  const oid = Number(await t.rpc('create_order', { p: { item_name: 'Tube', company: 'S', cat_no: 'T1', unit: 'box', qty: 2 } }));
  const pid = await t.product({ name: 'Tube', company: 'S', cat_no: 'T1', unit: 'ea' });
  await rejects(t.rpc('receive_order', { p_order: oid, p: { qty: 2, location_id: a } }), /주문 단위\(box\)와 제품 단위\(ea\)/);
  assert.equal(await t.total(pid), 0, '거부되면 재고도 그대로');
  await t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { unit: 'ea', qty: 200, note: '단위 정정' } });
  let od = await t.rpc('get_order', { p_id: oid });
  assert.equal(od.unit, 'ea'); assert.match(od.events.at(-1).note, /단위 box → ea/);
  await t.rpc('place_orders', { p: { items: [{ id: oid }] } });
  await t.rpc('receive_order', { p_order: oid, p: { qty: 50, location_id: a } });
  // 관리자가 수량을 입고된 만큼으로 줄이면 입고완료, 다시 늘리면 주문중
  await t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { qty: 50, note: '수량 오기' } });
  od = await t.rpc('get_order', { p_id: oid });
  assert.equal(od.status, '입고완료'); assert.match(od.events.at(-1).note, /주문중 → 입고완료/);
  await t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { qty: 80, note: '추가분 있음' } });
  od = await t.rpc('get_order', { p_id: oid });
  assert.equal(od.status, '주문중'); assert.match(od.events.at(-1).note, /입고완료 → 주문중/);
  // 제품 단위를 바꾸면 진행 중인 주문의 단위도 바뀌어 입고 예정에 계속 잡힘
  await t.rpc('save_product', { p: { id: pid, name: 'Tube', company: 'S', cat_no: 'T1', unit: '개', category: '시약' } });
  assert.equal((await t.rpc('get_order', { p_id: oid })).unit, '개');
  assert.equal(Number((await t.rpc('list_products')).find((p) => p.id === pid).incoming), 30);
  // 수량만 다른 정정(구매처 등)은 상태를 건드리지 않음
  await t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { vendor: 'V', note: '구매처' } });
  assert.equal((await t.rpc('get_order', { p_id: oid })).status, '주문중');
});

test('주문: 분류를 안 보내면 첫 분류, 없는 분류는 거부 (예전에는 무조건 "시약"으로 저장)', async () => {
  const t = await setupDb();
  await rejects(t.rpc('create_order', { p: { item_name: 'X', company: 'S', cat_no: 'X1', unit: 'ea', qty: 1, category: '없는분류' } }), /분류가 없습니다/);
  const first = (await t.db.query(`select name from public.categories where active order by sort_order, name limit 1`)).rows[0].name;
  const oid = Number(await t.rpc('create_order', { p: { item_name: 'Y', company: 'S', cat_no: 'Y1', unit: 'ea', qty: 1 } }));
  assert.equal((await t.db.query(`select category from public.orders where id = $1`, [oid])).rows[0].category, first);
});

test('재고 부족 확인 기록: 보류 해제·유효기간 수정으로 부족이 풀려도 지워져, 다음에는 새 경고로 뜸', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1', min_stock: 5 });
  const ok = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L1', qty: 3, location_id: a } });
  const hold = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L2', qty: 5, location_id: a, status: '보류' } });
  const low = () => t.rpc('get_alerts').then((x) => x.find((y) => y.kind === 'low' && y.product_id === pid));
  await t.rpc('ack_alert', { p_key: (await low()).key, p_note: '주문함' });
  assert.ok((await low()).ack);
  await t.rpc('change_status', { p_lot: hold, p_location: a, p_qty: 5, p_status: '미개봉' });   // 사용 가능 8 → 부족 해소
  assert.equal(await low(), undefined);
  await t.rpc('consume', { p_lot: ok, p_location: a, p_qty: 3 });   // 사용 가능 5 → 다시 부족
  assert.equal((await low()).ack, null, '이전 확인이 따라오지 않고 새 경고로');
  // 유효기간 수정 경로
  const pid2 = await t.product({ name: 'Q', company: 'C', cat_no: 'Q1', min_stock: 1 });
  const lot2 = await t.rpc('receive', { p: { product_id: pid2, lot_no: 'E', expiry_date: isoDate(-5), qty: 2, location_id: a } });
  const low2 = () => t.rpc('get_alerts').then((x) => x.find((y) => y.kind === 'low' && y.product_id === pid2));
  await t.rpc('ack_alert', { p_key: (await low2()).key });
  await t.rpc('update_lot', { p: { id: lot2, expiry_date: isoDate(300) } });
  assert.equal(await low2(), undefined);
  assert.equal((await t.db.query(`select count(*)::int as n from public.alert_acks where alert_key = $1`, [`low:${pid2}`])).rows[0].n, 0);
});

test('사용자: 승인 대기 계정은 이름 변경 불가(변경 이력 채우기 방지), 이름 길이 제한', async () => {
  const t = await setupDb();
  t.as('pending');
  await rejects(t.rpc('update_my_name', { p_name: '아무개' }), /승인|사용할 수 없|대기/);
  t.as('member');
  await rejects(t.rpc('update_my_name', { p_name: '가'.repeat(51) }), /50자/);
  await t.rpc('update_my_name', { p_name: '새이름' });
  assert.equal((await t.rpc('bootstrap')).me.name, '새이름');
});

test('설정·바코드 입력 검증: 잘못된 임박 기준·모르는 항목 거부, 14자리 넘는 GTIN 은 자르지 않고 거부', async () => {
  const t = await setupDb();
  await rejects(t.rpc('set_setting', { p_key: 'expiry_warn_days', p_value: 30.5 }), /정수/);
  await rejects(t.rpc('set_setting', { p_key: 'expiry_warn_days', p_value: '"abc"' }), /정수/);
  await rejects(t.rpc('set_setting', { p_key: 'expiry_warn_days', p_value: 0 }), /정수/);
  await rejects(t.rpc('set_setting', { p_key: 'other', p_value: 1 }), /알 수 없는 설정/);
  await t.rpc('set_setting', { p_key: 'expiry_warn_days', p_value: 45 });
  // 이미 잘못된 값이 들어 있어도 경고 조회는 멈추지 않음
  await t.db.query(`update public.settings set value = '"abc"' where key = 'expiry_warn_days'`);
  assert.ok(Array.isArray(await t.rpc('get_alerts')));
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  const raw = '0108801234567890172703311012345';   // GS1 문자열 전체가 GTIN 칸에 들어간 경우
  await rejects(t.rpc('link_gtin', { p_product: pid, p_gtin: raw }), /GTIN 형식/);
  await rejects(t.rpc('save_product', { p: { id: pid, name: 'P', company: 'C', cat_no: 'P1', unit: '병', category: '시약', gtin: raw } }), /14자리 이하/);
  await rejects(t.rpc('link_gtin', { p_product: 999999, p_gtin: '8801234567890' }), /제품을 찾을 수 없습니다/);
  await t.rpc('link_gtin', { p_product: pid, p_gtin: '8801234567890' });
  assert.equal((await t.rpc('list_products')).find((p) => p.id === pid).gtin, '08801234567890');
});

test('보관위치: 재고가 있으면 숨길 수 없음, 쓰인 적 없는 위치는 완전히 삭제되어 같은 이름을 다시 쓸 수 있음', async () => {
  const t = await setupDb();
  const a = await t.loc('A'), tmp = await t.loc('잘못만든위치');
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 2, location_id: a } });
  await rejects(t.rpc('save_location', { p: { id: a, name: 'A', parent_id: null, active: false } }), /재고가 남아 있는 위치는 숨길 수 없습니다/);
  // 쓰인 적 없는 위치: 삭제 후 같은 이름으로 다시 생성 가능
  assert.equal(await t.rpc('delete_location', { p_id: tmp }), 'deleted');
  assert.ok(await t.loc('잘못만든위치'));
  // 입출고 기록이 있는 위치: 숨김 (기록 보존), 같은 이름으로 새로 만들려 하면 되살리라고 안내
  await t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 2 });
  assert.equal(await t.rpc('delete_location', { p_id: a }), 'hidden');
  await rejects(t.rpc('save_location', { p: { name: 'A', parent_id: null } }), /숨긴 위치가 있습니다/);
  await t.rpc('save_location', { p: { id: a, name: 'A', parent_id: null, active: true } });
  assert.ok((await t.rpc('bootstrap')).locations.find((l) => l.id === a).active);
});

test('실사: 같은 실사를 두 번 보내도 한 번만 반영, 장부 수량 누락·중복 줄은 거부', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L', qty: 10, location_id: a } });
  const body = { location_id: a, client_key: 'key-1', items: [{ lot_id: lot, location_id: a, expected: 10, counted: 8, reason: '파손/분실' }] };
  const r1 = await t.rpc('submit_stocktake', { p: body });
  assert.equal(await t.qtyAt(lot, a), 8);
  const r2 = await t.rpc('submit_stocktake', { p: body });   // 저장 중 창을 닫고 다시 누른 경우
  assert.equal(r2.id, r1.id); assert.equal(r2.duplicate, true);
  assert.equal(await t.qtyAt(lot, a), 8, '차이가 두 번 적용되지 않음');
  assert.equal((await t.rpc('list_stocktakes', {})).length, 1);
  // 키가 없으면(예전 화면) 그대로 동작
  await t.rpc('submit_stocktake', { p: { location_id: a, items: [{ lot_id: lot, location_id: a, expected: 8, counted: 8 }] } });
  assert.equal((await t.rpc('list_stocktakes', {})).length, 2);
  // 장부 수량이 빠지면 0 으로 맞춰지던 문제 → 거부
  await rejects(t.rpc('submit_stocktake', { p: { location_id: a, items: [{ lot_id: lot, location_id: a, counted: 8, reason: '기타' }] } }), /장부 수량이 빠진/);
  await rejects(t.rpc('submit_stocktake', { p: { location_id: a, items: [
    { lot_id: lot, location_id: a, expected: 8, counted: 7, reason: '기타' }, { lot_id: lot, location_id: a, expected: 8, counted: 7, reason: '기타' }] } }), /두 번 들어/);
  assert.equal(await t.qtyAt(lot, a), 8);
  assert.ok(await t.ledgerOk());
});
