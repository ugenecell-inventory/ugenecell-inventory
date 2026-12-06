// 실사 도중 입출고 / '실사 중' 안내 / 주문 목록의 사용 가능 재고 — 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDb } from './helpers.mjs';

test('실사: 시작 뒤 입출고가 있었던 줄은 반영하지 않고 지금 수량을 돌려줌 (이중 차감 방지)', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L', qty: 10, location_id: a } });
  const lot2 = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L2', qty: 5, location_id: a } });
  // 장부 10 으로 실사 시작 → 도중에 2개 출고 → 남은 8개를 셈
  await t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 2, p_note: '', p_type: '출고' });
  const body = { location_id: a, client_key: 'k1', items: [
    { lot_id: lot, location_id: a, expected: 10, counted: 8, reason: '파손/분실' },
    { lot_id: lot2, location_id: a, expected: 5, counted: 4, reason: '파손/분실' }] };
  const r = await t.rpc('submit_stocktake', { p: body });
  assert.deepEqual(r.conflicts.map((c) => [Number(c.lot_id), Number(c.current)]), [[lot, 8]]);
  assert.equal(await t.qtyAt(lot, a), 8, '2개가 또 빠지지 않음');
  assert.equal(await t.qtyAt(lot2, a), 5, '다른 줄도 반영되지 않음 (전부 아니면 전무)');
  assert.equal((await t.rpc('list_stocktakes', {})).length, 0);
  // 다시 센 값으로 같은 키로 제출하면 반영
  body.items[0] = { lot_id: lot, location_id: a, expected: 8, counted: 8 };
  const r2 = await t.rpc('submit_stocktake', { p: body });
  assert.ok(r2.id && !r2.conflicts);
  assert.equal(await t.qtyAt(lot, a), 8);
  assert.equal(await t.qtyAt(lot2, a), 4);
  // 재고가 모두 빠진 줄은 현재 0
  await t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 8, p_note: '', p_type: '출고' });
  const r3 = await t.rpc('submit_stocktake', { p: { location_id: a, items: [{ lot_id: lot, location_id: a, expected: 8, counted: 8 }] } });
  assert.equal(Number(r3.conflicts[0].current), 0);
  assert.ok(await t.ledgerOk());
});

test("실사 중 안내: 다른 사람에게만, 하위 위치 포함, 버리기·반영하면 사라짐", async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const a1 = await t.loc('A > A-1');
  const b = await t.loc('B');
  t.as('member');
  await t.rpc('begin_stocktake', { p_location: a, p_key: 'm1' });
  assert.equal((await t.rpc('active_stocktakes', { p_locations: [a1] })).length, 0, '본인에게는 안내 안 함');
  t.as('admin');
  const s = await t.rpc('active_stocktakes', { p_locations: [a1] });
  assert.equal(s.length, 1); assert.equal(s[0].user_name, '연구원');
  assert.equal((await t.rpc('active_stocktakes', { p_locations: [b] })).length, 0);
  // 다른 사람이 같은 키로 갱신할 수 없음, 끝낼 수도 없음
  await t.rpc('end_stocktake', { p_key: 'm1' });
  assert.equal((await t.rpc('active_stocktakes', { p_locations: [a] })).length, 1);
  // 4시간 넘게 소식 없으면 안내 안 함
  await t.db.query(`update public.stocktake_sessions set touched_at = now() - interval '5 hours'`);
  assert.equal((await t.rpc('active_stocktakes', { p_locations: [a] })).length, 0);
  // 다시 열면 갱신
  t.as('member');
  await t.rpc('begin_stocktake', { p_location: a, p_key: 'm1' });
  t.as('admin');
  assert.equal((await t.rpc('active_stocktakes', { p_locations: [a] })).length, 1);
  // 반영하면 사라짐
  t.as('member');
  await t.rpc('submit_stocktake', { p: { location_id: a, client_key: 'm1', items: [] , found: [] } }).catch(() => {});
  t.as('admin');
  // 빈 실사가 거부되는 경우에도 버리기로 끝낼 수 있어야 함
  t.as('member'); await t.rpc('end_stocktake', { p_key: 'm1' }); t.as('admin');
  assert.equal((await t.rpc('active_stocktakes', { p_locations: [a] })).length, 0);
  // 이미 반영된 키로는 다시 시작되지 않음
  const pid = await t.product({ name: 'P', company: 'C', cat_no: 'P1' });
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 1, location_id: b } });
  t.as('member');
  await t.rpc('begin_stocktake', { p_location: b, p_key: 'm2' });
  await t.rpc('submit_stocktake', { p: { location_id: b, client_key: 'm2', items: [{ lot_id: lot, location_id: b, expected: 1, counted: 1 }] } });
  await t.rpc('begin_stocktake', { p_location: b, p_key: 'm2' });
  t.as('admin');
  assert.equal((await t.rpc('active_stocktakes', { p_locations: [b] })).length, 0);
});

test('주문 목록: 재고 부족 판단과 같은 사용 가능 수량·입고 예정을 함께 보냄', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'Bst', company: 'C', cat_no: '001', min_stock: 5 });
  await t.rpc('receive', { p: { product_id: pid, lot_no: 'OK', qty: 3, location_id: a } });
  await t.rpc('receive', { p: { product_id: pid, lot_no: 'HOLD', qty: 7, location_id: a, status: '보류' } });
  const oid = await t.rpc('create_order', { p: { product_id: pid, qty: 8 } });
  await t.rpc('place_orders', { p: { items: [{ id: oid, qty: 8 }] } }).catch(async () => {
    await t.db.query(`update public.orders set status = '주문중' where id = $1`, [oid]);
  });
  const o = (await t.rpc('list_orders')).find((x) => x.id === oid);
  assert.equal(Number(o.stock_total), 10);
  assert.equal(Number(o.stock_available), 3, '보류 7 은 빠짐');
  assert.equal(Number(o.incoming), 8);
  const alert = (await t.rpc('get_alerts')).low_stock?.find((x) => x.product_id === pid);
  if (alert) assert.equal(Number(alert.available), Number(o.stock_available), '경고함과 같은 숫자');
});
