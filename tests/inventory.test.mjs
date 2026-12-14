// 재고 로직 시나리오 테스트 — 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDb, isoDate } from './helpers.mjs';

const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });

test('입고 10 → 출고 3 → 실사 보정 8: 수량, 기록, 장부 일치', async () => {
  const t = await setupDb();
  const shelf = await t.loc('냉동고 > 1칸');
  const pid = await t.product({ name: 'Master Mix', company: 'T', cat_no: 'MM1' });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'A1', qty: 10, location_id: shelf } });
  await t.rpc('consume', { p_lot: lot, p_location: shelf, p_qty: 3, p_note: 'PCR' });
  assert.equal(await t.qtyAt(lot, shelf), 7);
  await t.rpc('adjust_stock', { p_lot: lot, p_location: shelf, p_new_qty: 8, p_note: '실사' });
  assert.equal(await t.qtyAt(lot, shelf), 8);

  const tx = await t.rpc('list_transactions', { p_product: pid });
  assert.deepEqual(tx.map((x) => [x.type, Number(x.qty)]).reverse(), [['입고', 10], ['출고', 3], ['실사조정', 1]]);
  assert.ok(tx.every((x) => x.user_name === '관리자'));
  assert.ok(await t.ledgerOk(), '기록 합계 = 현재 재고');
});

test('반납: 출고한 것 중 미사용분을 원래 Lot·위치로 되돌림 (출고 수량까지만, 기록은 반납)', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'Kit', company: 'Q', cat_no: 'K1', min_stock: 3 });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L1', qty: 5, location_id: a } });
  await t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 3, p_note: '', p_type: '출고', p_purpose: 'QC' });
  const out = (await t.rpc('list_transactions', { p_product: pid })).find((x) => x.type === '출고');
  assert.equal(Number(out.returned_qty), 0);
  assert.equal(Number(out.from_location_id), a);
  // 본인 출고는 사유 없이 1개 반납
  const r1 = await t.rpc('return_stock', { p_tx: out.id, p_qty: 1 });
  assert.deepEqual([Number(r1.returned), Number(r1.left)], [1, 2]);
  assert.equal(await t.qtyAt(lot, a), 3);
  let tx = await t.rpc('list_transactions', { p_product: pid });
  const ret = tx.find((x) => x.type === '반납');
  assert.equal(Number(ret.ref_tx_id), Number(out.id));
  assert.equal(ret.purpose, 'QC', '용도는 원래 출고를 따라감');
  assert.equal(ret.to_path, 'A'); assert.equal(Number(ret.lot_id), Number(lot));
  assert.equal(Number(tx.find((x) => x.type === '출고').returned_qty), 1);
  // 출고 수량을 넘는 반납은 거부 (나눠서 해도 합계 기준)
  await rejects(t.rpc('return_stock', { p_tx: out.id, p_qty: 3 }), /2 ea까지|까지입니다/);
  await rejects(t.rpc('return_stock', { p_tx: out.id, p_qty: 0 }), /0보다/);
  // 다른 사람의 출고는 사유 필수
  t.as('member');
  await rejects(t.rpc('return_stock', { p_tx: out.id, p_qty: 1 }), /사유/);
  await t.rpc('return_stock', { p_tx: out.id, p_qty: 2, p_note: '실험 취소' });
  assert.equal(await t.qtyAt(lot, a), 5);
  await rejects(t.rpc('return_stock', { p_tx: out.id, p_qty: 1, p_note: 'x' }), /이미 모두 반납/);
  // 출고가 아닌 기록, 없는 기록은 거부
  await rejects(t.rpc('return_stock', { p_tx: ret.id, p_qty: 1, p_note: 'x' }), /출고 기록만/);
  await rejects(t.rpc('return_stock', { p_tx: 999999, p_qty: 1 }), /찾을 수 없습니다/);
  // Lot 추적에도 반납이 원래 출고와 연결되어 보이고, 장부 대조가 맞음
  const tr = await t.rpc('lot_trace', { p_lot: lot });
  assert.deepEqual(tr.events.map((e) => e.type), ['입고', '출고', '반납', '반납']);
  assert.equal(Number(tr.events[2].ref_tx_id), Number(out.id));
  assert.ok(await t.ledgerOk());
  // 다 써서 재고 줄이 없어진 Lot 도 반납하면 다시 생김
  t.as('admin');
  await t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 5 });
  assert.equal(await t.qtyAt(lot, a), 0);
  const out2 = (await t.rpc('list_transactions', { p_product: pid })).find((x) => x.type === '출고' && Number(x.qty) === 5);
  await t.rpc('return_stock', { p_tx: out2.id, p_qty: 1 });
  assert.equal(await t.qtyAt(lot, a), 1);
  assert.ok(await t.ledgerOk());
});

test('재고 부족/잘못된 수량은 거부되고 아무것도 바뀌지 않음', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'Tip', company: 'X', cat_no: 'T1', unit: 'rack' });
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 5, location_id: a } });
  await rejects(t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 6 }), /재고가 부족/);
  await rejects(t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 0 }), /0보다/);
  await rejects(t.rpc('consume', { p_lot: lot, p_location: a, p_qty: -1 }), /0보다/);
  await rejects(t.rpc('adjust_stock', { p_lot: lot, p_location: a, p_new_qty: -1 }), /0 이상/);
  assert.equal(await t.qtyAt(lot, a), 5);
  assert.equal((await t.rpc('list_transactions', { p_product: pid })).length, 1);
  assert.ok(await t.ledgerOk());
});

test('이동은 출발지 감소 + 도착지 증가, 총량 불변', async () => {
  const t = await setupDb();
  const a = await t.loc('A'), b = await t.loc('B');
  const pid = await t.product({ name: 'Tube', company: 'E', cat_no: 'E1', unit: 'bag' });
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 4, location_id: a } });
  await t.rpc('move_stock', { p_lot: lot, p_from: a, p_to: b, p_qty: 3 });
  assert.equal(await t.qtyAt(lot, a), 1);
  assert.equal(await t.qtyAt(lot, b), 3);
  assert.equal(await t.total(pid), 4);
  await rejects(t.rpc('move_stock', { p_lot: lot, p_from: a, p_to: b, p_qty: 2 }), /재고가 부족/);
  await t.rpc('move_stock', { p_lot: lot, p_from: a, p_to: b, p_qty: 1 });
  assert.equal((await t.stockOf(pid)).length, 1, '0이 된 위치 행은 사라짐');
  assert.ok(await t.ledgerOk());
});

test('소분: 1병 → 50 tube, Lot/유효기간 승계, 총 재고 환산', async () => {
  const t = await setupDb();
  const fz = await t.loc('냉동고'), ul = await t.loc('초저온');
  const pid = await t.product({ name: 'Primer', company: 'B', cat_no: 'P1', min_stock: 2 });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L9', expiry_date: isoDate(100), qty: 3, location_id: fz } });
  const child = await t.rpc('aliquot', { p_lot: lot, p_from: fz, p_src_qty: 1, p_to: ul, p_count: 50, p_unit: 'tube' });
  await t.rpc('consume', { p_lot: child, p_location: ul, p_qty: 10 });
  const rows = await t.stockOf(pid);
  const c = rows.find((r) => r.lot_id === Number(child));
  assert.equal(c.lot_no, 'L9');
  assert.equal(c.expiry_date, isoDate(100));
  assert.equal(c.status, '소분');
  assert.equal(Number(c.qty), 40);
  assert.equal(await t.total(pid), 2 + 40 / 50);
  assert.ok(await t.ledgerOk());
});

test('관리상태 변경: 미개봉 5 중 1 개봉 → 별도 재고단위', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'Kit', company: 'Q', cat_no: 'K1', unit: 'kit' });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'Q1', qty: 5, location_id: a } });
  const opened = await t.rpc('change_status', { p_lot: lot, p_location: a, p_qty: 1, p_status: '개봉' });
  const rows = await t.stockOf(pid);
  assert.deepEqual(rows.map((r) => [r.status, Number(r.qty)]).sort(), [['개봉(사용중)', 1], ['미개봉', 4]]);
  assert.notEqual(Number(opened), Number(lot));
  assert.equal(await t.total(pid), 5);
  assert.ok(await t.ledgerOk());
});

test('같은 제품·Lot·상태로 다시 입고하면 같은 재고단위에 합산', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'Buffer', company: 'S', cat_no: 'B1' });
  const l1 = await t.rpc('receive', { p: { product_id: pid, lot_no: 'X', expiry_date: isoDate(50), qty: 2, location_id: a } });
  const l2 = await t.rpc('receive', { p: { product_id: pid, lot_no: 'X', expiry_date: isoDate(50), qty: 3, location_id: a } });
  const l3 = await t.rpc('receive', { p: { product_id: pid, lot_no: 'Y', expiry_date: isoDate(50), qty: 1, location_id: a } });
  assert.equal(Number(l1), Number(l2));
  assert.notEqual(Number(l1), Number(l3));
  assert.equal(await t.qtyAt(l1, a), 5);
});

test('FEFO: 유효기간 빠른 순으로 차감, 만료·보류 재고 제외', async () => {
  const t = await setupDb();
  const a = await t.loc('A'), b = await t.loc('B');
  const pid = await t.product({ name: 'Enzyme', company: 'N', cat_no: 'N1', unit: 'vial' });
  const late = await t.rpc('receive', { p: { product_id: pid, lot_no: 'LATE', expiry_date: isoDate(300), qty: 10, location_id: a } });
  const soon = await t.rpc('receive', { p: { product_id: pid, lot_no: 'SOON', expiry_date: isoDate(20), qty: 3, location_id: b } });
  const noexp = await t.rpc('receive', { p: { product_id: pid, lot_no: 'NOEXP', qty: 10, location_id: a } });
  const expired = await t.rpc('receive', { p: { product_id: pid, lot_no: 'OLD', expiry_date: isoDate(-1), qty: 10, location_id: a } });
  const hold = await t.rpc('receive', { p: { product_id: pid, lot_no: 'HOLD', expiry_date: isoDate(5), qty: 10, location_id: a, status: '보류' } });

  const plan = await t.rpc('fefo_plan', { p_product: pid, p_qty: 5 });
  assert.deepEqual(plan.allocations.map((x) => [x.lot_no, Number(x.take)]), [['SOON', 3], ['LATE', 2]]);

  const out = await t.rpc('issue_fefo', { p_product: pid, p_qty: 5, p_note: 'run1' });
  assert.deepEqual(out.map((x) => [x.lot_no, Number(x.take)]), [['SOON', 3], ['LATE', 2]]);
  assert.equal(await t.qtyAt(soon, b), 0);
  assert.equal(await t.qtyAt(late, a), 8);
  assert.equal(await t.qtyAt(expired, a), 10, '만료 Lot 은 건드리지 않음');
  assert.equal(await t.qtyAt(hold, a), 10, '보류 Lot 은 건드리지 않음');

  // 위치 제한
  await rejects(t.rpc('issue_fefo', { p_product: pid, p_qty: 1, p_location: b }), /사용 가능한 재고가 부족/);
  // 부족하면 전체 취소 (부분 출고 없음)
  await rejects(t.rpc('issue_fefo', { p_product: pid, p_qty: 19 }), /부족/);
  assert.equal(await t.qtyAt(late, a), 8);
  assert.equal(await t.qtyAt(noexp, a), 10);
  await t.rpc('issue_fefo', { p_product: pid, p_qty: 18 });
  assert.equal(await t.qtyAt(late, a), 0);
  assert.equal(await t.qtyAt(noexp, a), 0, '유효기간 없는 Lot 은 마지막');
  assert.ok(await t.ledgerOk());
});

test('FEFO: 같은 유효기간이면 개봉된 것을 먼저 사용', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'dNTP', company: 'N', cat_no: 'D1', unit: 'tube' });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'Z', expiry_date: isoDate(40), qty: 5, location_id: a } });
  await t.rpc('change_status', { p_lot: lot, p_location: a, p_qty: 1, p_status: '개봉' });
  await t.rpc('issue_fefo', { p_product: pid, p_qty: 1 });
  const rows = await t.stockOf(pid);
  assert.equal(rows.find((r) => r.status === '개봉(사용중)'), undefined, '개봉분이 먼저 소진됨');
  assert.equal(Number(rows.find((r) => r.status === '미개봉').qty), 4);
});

test('기록은 수정·삭제할 수 없고, 테이블 직접 쓰기/내부 함수 호출은 차단', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'X', company: 'X', cat_no: 'X' });
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 1, location_id: a } });
  await rejects(t.db.query(`update public.transactions set qty = 999`), /수정하거나 삭제할 수 없습니다/);
  await rejects(t.db.query(`delete from public.transactions`), /수정하거나 삭제할 수 없습니다/);

  await t.db.exec('set role authenticated');
  try {
    await rejects(t.db.query(`update public.stock set qty = 999`), /permission denied|policy/);
    await rejects(t.db.query(`select public._add_stock(${lot}, ${a}, 100)`), /permission denied/);
  } finally { await t.db.exec('reset role'); }
  assert.equal(await t.qtyAt(lot, a), 1);
});

test('권한: 일반 사용자는 관리 기능 불가, 승인 전 사용자는 전부 차단', async () => {
  const t = await setupDb();
  t.as('member');
  await rejects(t.rpc('save_location', { p: { name: 'x' } }), /관리자만/);
  await rejects(t.rpc('list_users'), /관리자만/);
  assert.ok(Array.isArray(await t.rpc('list_stock')));
  t.as('pending');
  await rejects(t.rpc('list_stock'), /승인 대기/);
  await rejects(t.rpc('receive', { p: { product_id: 1, qty: 1, location_id: 1 } }), /승인 대기/);
  t.as('admin');
  await rejects(t.rpc('update_user', { p_id: t.users.admin, p_role: 'member', p_active: true, p_name: '' }), /자기 자신|최소 1명/);
});

test('무작위 작업 300회 후에도 음수 재고 없음 + 장부(기록 합계)와 재고 일치', async () => {
  const t = await setupDb();
  const locs = [await t.loc('A'), await t.loc('B'), await t.loc('C > 1')];
  const pids = [await t.product({ name: 'P1', company: 'R', cat_no: '1' }), await t.product({ name: 'P2', company: 'R', cat_no: '2' })];
  let seed = 42; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  let ok = 0, rejected = 0;
  for (let i = 0; i < 300; i++) {
    const stock = await t.rpc('list_stock');
    const s = stock.length ? stock[rnd(stock.length)] : null;
    const op = s ? rnd(7) : 0;
    try {
      if (op === 0) await t.rpc('receive', { p: { product_id: pids[rnd(2)], lot_no: 'L' + rnd(3), expiry_date: isoDate(rnd(200) - 10), qty: 1 + rnd(10), location_id: locs[rnd(3)] } });
      if (op === 1) await t.rpc('consume', { p_lot: s.lot_id, p_location: s.location_id, p_qty: 1 + rnd(12) });
      if (op === 2) await t.rpc('move_stock', { p_lot: s.lot_id, p_from: s.location_id, p_to: locs[rnd(3)], p_qty: 1 + rnd(5) });
      if (op === 3) await t.rpc('aliquot', { p_lot: s.lot_id, p_from: s.location_id, p_src_qty: 1, p_to: locs[rnd(3)], p_count: 10, p_unit: 'tube' });
      if (op === 4) await t.rpc('adjust_stock', { p_lot: s.lot_id, p_location: s.location_id, p_new_qty: rnd(8) });
      if (op === 5) await t.rpc('issue_fefo', { p_product: s.product_id, p_qty: 1 + rnd(6), p_unit: s.unit });
      if (op === 6) await t.rpc('change_status', { p_lot: s.lot_id, p_location: s.location_id, p_qty: 1, p_status: ['개봉', '사용중', '보류'][rnd(3)] });
      ok++;
    } catch (e) {
      assert.match(e.message, /부족|같은 위치|같은 상태|0보다/, `예상하지 못한 오류: ${e.message}`);
      rejected++;
    }
  }
  const stock = await t.rpc('list_stock');
  assert.ok(stock.every((s) => Number(s.qty) > 0));
  assert.ok(await t.ledgerOk());
  assert.ok(ok > 100 && rejected > 0, `ok=${ok} rejected=${rejected}`);
});

test('장부 대조는 기록 없이 바뀐 재고를 잡아낸다', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'Z', company: 'Z', cat_no: 'Z' });
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 5, location_id: a } });
  assert.ok(await t.ledgerOk());
  await t.db.query(`update public.stock set qty = 4 where lot_id = $1`, [lot]); // 관리자 권한으로 기록 없이 변경 (앱에서는 불가)
  const r = await t.rpc('ledger_check');
  assert.equal(r.ok, false);
  assert.deepEqual(r.mismatches.map((m) => [Number(m.ledger_qty), Number(m.stock_qty)]), [[5, 4]]);
});

test('주문: 요청 → 여러 건 한 번에 발주(수량 수정) → 부분입고 → 입고완료, 기록 연결', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const p1 = await t.product({ name: 'Taq', company: 'T', cat_no: 'TQ', min_stock: 5 });
  const p2 = await t.product({ name: 'Tip', company: 'A', cat_no: 'TP', unit: 'rack' });
  t.as('member');
  const o1 = Number(await t.rpc('create_order', { p: { product_id: p1, qty: 5, urgency: '긴급', reason: '재고 부족' } }));
  const o2 = Number(await t.rpc('create_order', { p: { product_id: p2, qty: 10 } }));
  // 재고부족 경고에 진행 중 주문 표시
  assert.equal((await t.rpc('get_alerts')).find((x) => x.kind === 'low' && x.product_id === p1).open_order.id, o1);
  // 관리자가 아니어도 발주 가능 (승인 단계 없음). 발주 직전 수량 6으로 변경
  const n = await t.rpc('place_orders', { p: { vendor: '코리아바이오', po_no: 'PO-1', expected_date: isoDate(7),
    items: [{ id: o1, qty: 6, unit_price: 120000 }, { id: o2, vendor: '다른업체' }] } });
  assert.equal(n, 2);
  let d1 = await t.rpc('get_order', { p_id: o1 });
  assert.equal(d1.status, '주문중'); assert.equal(Number(d1.qty), 6); assert.equal(Number(d1.requested_qty), 5);
  assert.equal(d1.orderer, '연구원'); assert.equal(d1.vendor, '코리아바이오');
  assert.match(d1.events.at(-1).note, /수량 5 → 6/);
  assert.equal((await t.rpc('get_order', { p_id: o2 })).vendor, '다른업체', '줄별 구매처가 공통값보다 우선');
  await rejects(t.rpc('place_orders', { p: { items: [{ id: o1 }] } }), /이미 주문중/);
  // 부분 입고 후 입고완료
  await t.rpc('receive_order', { p_order: o1, p: { qty: 4, lot_no: 'L1', expiry_date: isoDate(200), location_id: a } });
  await rejects(t.rpc('order_action', { p_id: o1, p_action: 'cancel' }), /마감/);
  await t.rpc('receive_order', { p_order: o1, p: { qty: 2, lot_no: 'L1', expiry_date: isoDate(200), location_id: a } });
  d1 = await t.rpc('get_order', { p_id: o1 });
  assert.equal(d1.status, '입고완료');
  assert.deepEqual(d1.events.map((e) => e.action), ['요청', '발주', '입고', '입고']);
  assert.equal(d1.receipts.length, 2);
  assert.equal(await t.total(p1), 6);
  // 부분 입고 후 마감: 누구나, 사유 필수
  await t.rpc('receive_order', { p_order: o2, p: { qty: 8, location_id: a } });
  await rejects(t.rpc('order_action', { p_id: o2, p_action: 'close' }), /사유/);
  await t.rpc('order_action', { p_id: o2, p_action: 'close', p: { note: '2개 품절' } });
  assert.equal((await t.rpc('get_order', { p_id: o2 })).status, '입고완료');
  assert.ok(await t.ledgerOk());
});

test('주문: 이미 주문한 건은 요청과 발주를 한 번에 (바로 주문중)', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const p1 = await t.product({ name: 'Taq', company: 'T', cat_no: 'TQ' });
  t.as('member');
  const o1 = Number(await t.rpc('create_order', { p: { product_id: p1, qty: 3, vendor: '코리아바이오', placed: true,
    unit_price: '50000', po_no: 'PO-9', expected_date: isoDate(5) } }));
  let d = await t.rpc('get_order', { p_id: o1 });
  assert.equal(d.status, '주문중');
  assert.equal(d.requester, '연구원'); assert.equal(d.orderer, '연구원');
  assert.equal(d.vendor, '코리아바이오'); assert.equal(Number(d.unit_price), 50000);
  assert.equal(Number(d.qty), 3); assert.equal(Number(d.requested_qty), 3);
  assert.deepEqual(d.events.map((e) => e.action), ['요청', '발주']);
  assert.match(d.events.at(-1).note, /요청 없이 바로 주문/);
  assert.match(d.events.at(-1).note, /PO-9/);
  // 빈 값(단가·주문번호·예정일 없음)으로도 등록됨. 목록에 없는 새 품목도 같음
  const o2 = Number(await t.rpc('create_order', { p: { item_name: 'New Kit', company: 'NEB', cat_no: 'E9', unit: 'kit', qty: 1,
    placed: true, unit_price: '', po_no: '', expected_date: '' } }));
  assert.equal((await t.rpc('get_order', { p_id: o2 })).status, '주문중');
  // placed 가 없거나 false 면 지금처럼 요청 대기
  const o3 = Number(await t.rpc('create_order', { p: { product_id: p1, qty: 1, placed: false } }));
  assert.equal((await t.rpc('get_order', { p_id: o3 })).status, '요청');
  // 수량이 잘못되면 요청도 남지 않음
  await rejects(t.rpc('create_order', { p: { product_id: p1, qty: 0, placed: true } }), /./);
  assert.equal((await t.rpc('list_orders')).length, 3);
  // 이후 흐름은 그대로: 입고하면 입고완료
  await t.rpc('receive_order', { p_order: o1, p: { qty: 3, location_id: a } });
  d = await t.rpc('get_order', { p_id: o1 });
  assert.equal(d.status, '입고완료');
  assert.ok(await t.ledgerOk());
});

test('주문: 취소 규칙, 요청자 수정, 새 품목 자동 등록', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  t.as('member');
  const oid = Number(await t.rpc('create_order', { p: { item_name: 'New Kit', company: 'NEB', cat_no: 'E1234', unit: 'kit', qty: 2 } }));
  await rejects(t.rpc('create_order', { p: { item_name: 'x', qty: 1 } }), /새 품목은/);
  await t.rpc('order_action', { p_id: oid, p_action: 'edit', p: { qty: 3, note: '한 개 더' } });
  assert.equal(Number((await t.rpc('get_order', { p_id: oid })).qty), 3);
  t.as('admin');
  await rejects(t.rpc('order_action', { p_id: oid, p_action: 'edit', p: { qty: 4 } }), /본인 요청만/);
  await t.rpc('place_orders', { p: { items: [{ id: oid }] } });
  await t.rpc('receive_order', { p_order: oid, p: { qty: 3, location_id: a } });
  const prod = (await t.rpc('list_products')).find((p) => p.cat_no === 'E1234');
  assert.equal(prod.name, 'New Kit'); assert.equal(Number(prod.total), 3);
  // 남의 요청 취소는 사유 필요, 본인 요청은 바로 취소
  t.as('member');
  const o2 = Number(await t.rpc('create_order', { p: { product_id: prod.id, qty: 1 } }));
  const o3 = Number(await t.rpc('create_order', { p: { product_id: prod.id, qty: 1 } }));
  await t.rpc('order_action', { p_id: o2, p_action: 'cancel' });
  t.as('admin');
  await rejects(t.rpc('order_action', { p_id: o3, p_action: 'cancel' }), /사유/);
  await t.rpc('order_action', { p_id: o3, p_action: 'cancel', p: { note: '중복 요청' } });
  assert.deepEqual((await t.rpc('list_orders')).map((x) => [x.id, x.status]).sort(), [[oid, '입고완료'], [o2, '취소'], [o3, '취소']].sort());
  await rejects(t.db.query(`delete from public.order_events`), /수정하거나 삭제할 수 없습니다/);
});

test('주문: 관리자 정정·삭제는 관리자만, 모든 변경이 이전 → 이후로 기록', async () => {
  const t = await setupDb();
  const pid = await t.product({ name: 'Buf', company: 'S', cat_no: 'B1' });
  t.as('member');
  const oid = Number(await t.rpc('create_order', { p: { product_id: pid, qty: 2 } }));
  await t.rpc('place_orders', { p: { vendor: 'V1', items: [{ id: oid }] } });
  await rejects(t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { qty: 3, note: 'x' } }), /관리자만/);
  await rejects(t.rpc('order_action', { p_id: oid, p_action: 'delete', p: { note: 'x' } }), /관리자만/);
  t.as('admin');
  await rejects(t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { qty: 3 } }), /사유/);
  await t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { qty: 3, vendor: 'V2', ordered_by: t.users.admin, note: '오기 수정' } });
  const d = await t.rpc('get_order', { p_id: oid });
  assert.equal(Number(d.qty), 3); assert.equal(d.vendor, 'V2'); assert.equal(d.orderer, '관리자');
  const ev = d.events.at(-1);
  assert.equal(ev.action, '관리자 정정');
  assert.match(ev.note, /수량 2 → 3/); assert.match(ev.note, /구매처 "V1" → "V2"/); assert.match(ev.note, /발주자 연구원 → 관리자/); assert.match(ev.note, /사유: 오기 수정/);
  await rejects(t.rpc('order_action', { p_id: oid, p_action: 'admin_fix', p: { note: '변경 없음' } }), /바뀐 내용이 없습니다/);
  await t.rpc('order_action', { p_id: oid, p_action: 'delete', p: { note: '잘못 등록' } });
  assert.equal((await t.rpc('get_order', { p_id: oid })).status, '삭제', '관리자는 삭제 건도 조회');
  t.as('member');
  assert.equal((await t.rpc('list_orders')).length, 0, '일반 사용자 목록에서는 숨김');
  assert.equal(await t.rpc('get_order', { p_id: oid }), null);
});

test('바코드: GTIN 정규화·연결·중복 방지', async () => {
  const t = await setupDb();
  const p1 = await t.product({ name: 'A', company: 'X', cat_no: '1', gtin: '0 4049 5671 2345 6' });
  const p2 = await t.product({ name: 'B', company: 'X', cat_no: '2' });
  let prods = await t.rpc('list_products');
  assert.equal(prods.find((p) => p.id === p1).gtin, '04049567123456');
  await rejects(t.rpc('link_gtin', { p_product: p2, p_gtin: '4049567123456' }), /이미 "A"/);
  await t.rpc('link_gtin', { p_product: p2, p_gtin: '5012345678900' }); // EAN-13 → 14자리
  prods = await t.rpc('list_products');
  assert.equal(prods.find((p) => p.id === p2).gtin, '05012345678900');
  await rejects(t.rpc('save_product', { p: { id: p1, name: 'A', company: 'X', cat_no: '1', unit: '병', gtin: '05012345678900' } }), /이미 다른 제품/);
});

test('보안: 가입자는 누구든 승인 대기 일반 사용자로 시작, 자기 권한 해제 불가', async () => {
  const t = await setupDb();
  const r = await t.db.query(`select role, active from public.profiles where id = $1`, [t.users.pending]);
  assert.deepEqual(r.rows[0], { role: 'member', active: false });
  // 프로필이 하나도 없던 첫 가입자도 자동 관리자가 아님
  await t.db.query(`delete from public.profiles where id = $1`, [t.users.pending]);
  t.as('admin');
  await rejects(t.rpc('update_user', { p_id: t.users.admin, p_role: 'admin', p_active: false, p_name: '' }), /자기 자신/);
  await rejects(t.rpc('update_user', { p_id: t.users.admin, p_role: 'member', p_active: true, p_name: '' }), /자기 자신/);
});

test('분류: 기본 대분류·세부분류, 세부분류는 선택, 잘못된 조합 거부, 이름 변경 자동 반영', async () => {
  const t = await setupDb();
  const cats = await t.rpc('list_categories');
  assert.deepEqual(cats.map((c) => c.name), ['시약', '소모품', '시료', '기타']);
  assert.deepEqual(cats.find((c) => c.name === '시료').subs.map((s) => s.name), ['검체', '표준물질', '대조물질', '간섭물질']);
  const p1 = await t.product({ name: 'HbA1c 표준', company: 'NIST', cat_no: 'SRM1', category: '시료', subcategory: '표준물질' });
  const p2 = await t.product({ name: '일반 버퍼', company: 'S', cat_no: 'B1', category: '시약' }); // 세부분류 없이
  await rejects(t.product({ name: 'x', company: 'x', cat_no: 'x', category: '시약', subcategory: '표준물질' }), /세부분류가 없습니다/);
  await rejects(t.product({ name: 'y', company: 'y', cat_no: 'y', category: '없는분류' }), /분류가 없습니다/);
  // 이름 변경 → 제품에 자동 반영
  await t.rpc('save_category', { p: { old_name: '시료', name: '시험물질' } });
  const sub = (await t.rpc('list_categories')).find((c) => c.name === '시험물질').subs.find((s) => s.name === '표준물질');
  await t.rpc('save_subcategory', { p: { id: sub.id, name: '인증표준물질' } });
  const prods = await t.rpc('list_products');
  assert.deepEqual([prods.find((p) => p.id === p1).category, prods.find((p) => p.id === p1).subcategory], ['시험물질', '인증표준물질']);
  assert.equal(prods.find((p) => p.id === p2).subcategory, null);
  // 사용 중이면 숨김, 아니면 삭제 / 일반 사용자는 관리 불가
  assert.equal(await t.rpc('delete_category', { p_name: '시험물질' }), 'hidden');
  await t.rpc('save_category', { p: { name: '장비 소모품' } });
  assert.equal(await t.rpc('delete_category', { p_name: '장비 소모품' }), 'deleted');
  t.as('member');
  await rejects(t.rpc('save_category', { p: { name: 'z' } }), /관리자만/);
});

test('변경 기록: 제품·Lot·위치·사용자·분류·설정 변경이 이전 → 이후로 남고 수정 불가', async () => {
  const t = await setupDb();
  const a = await t.loc('냉동고');
  const pid = await t.product({ name: 'Kit', company: 'Q', cat_no: 'K1', min_stock: 1 });
  await t.rpc('save_product', { p: { id: pid, name: 'Kit v2', company: 'Q', cat_no: 'K1', unit: '병', category: '시료', subcategory: '대조물질', min_stock: 3 } });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L1', expiry_date: isoDate(30), qty: 1, location_id: a } });
  await t.rpc('update_lot', { p: { id: lot, lot_no: 'L1-A', expiry_date: isoDate(60) } });
  await t.rpc('save_location', { p: { id: a, name: '냉동고 -20℃', parent_id: null, note: '2층' } });
  await t.rpc('update_user', { p_id: t.users.member, p_role: 'admin', p_active: true, p_name: '연구원' });
  await t.rpc('set_setting', { p_key: 'expiry_warn_days', p_value: 45 });
  const log = await t.rpc('list_audit', {});
  const find = (entity, action) => log.find((x) => x.entity === entity && x.action === action);
  assert.match(find('제품', '등록').detail, /Q/);
  const pe = find('제품', '수정').detail;
  assert.match(pe, /제품명: Kit → Kit v2/); assert.match(pe, /분류: 시약 → 시료/); assert.match(pe, /세부분류: \(없음\) → 대조물질/); assert.match(pe, /최소재고: 1 → 3/);
  assert.match(find('Lot', '수정').detail, /Lot: L1 → L1-A/);
  assert.match(find('Lot', '수정').detail, new RegExp(`유효기간: ${isoDate(30)} → ${isoDate(60)}`));
  assert.match(find('보관위치', '수정').detail, /이름: 냉동고 → 냉동고 -20℃/);
  assert.match(find('사용자', '수정').detail, /권한: 일반 → 관리자/);
  assert.match(find('설정', '수정').detail, /30 → 45/);
  assert.ok(log.every((x) => x.user_name === '관리자'));
  // 제품별 조회, 아무것도 안 바뀐 저장은 기록 안 함
  const before = (await t.rpc('list_audit', { p_entity: '제품', p_entity_id: String(pid) })).length;
  await t.rpc('save_product', { p: { id: pid, name: 'Kit v2', company: 'Q', cat_no: 'K1', unit: '병', min_stock: 3 } });
  assert.equal((await t.rpc('list_audit', { p_entity: '제품', p_entity_id: String(pid) })).length, before);
  await rejects(t.db.query(`update public.audit_log set detail = 'x'`), /수정하거나 삭제할 수 없습니다/);
});

test('엑셀 부분 등록: 오류 줄만 빼고 나머지 등록, 오류 줄 번호 보고', async () => {
  const t = await setupDb();
  const rows = [
    { _row: 2, category: '시료', subcategory: '간섭물질', name: 'Hemoglobin', company: 'Sigma', cat_no: 'H1', unit: 'g', qty: 1, location: '냉장고' },
    { _row: 3, category: '시약', subcategory: '표준물질', name: 'Bad', company: 'X', cat_no: 'X1', unit: 'ea', qty: 1, location: '냉장고' },
    { _row: 4, category: '소모품', name: 'Tube', company: 'E', cat_no: 'T1', unit: 'bag', qty: 2 },
    { _row: 5, category: '소모품', name: 'Tip', company: 'A', cat_no: 'P1', unit: 'rack', qty: 3, location: '선반' },
  ];
  await rejects(t.rpc('import_rows', { rows }), /3행: .*세부분류가 없습니다/);
  assert.equal((await t.rpc('list_products')).length, 0, '기본(전체 취소) 모드는 아무것도 등록 안 함');
  const res = await t.rpc('import_rows', { rows, p_skip_errors: true });
  assert.equal(res.ok, 2);
  assert.deepEqual(res.errors.map((e) => e.row), [3, 4]);
  assert.match(res.errors[1].message, /보관위치/);
  const names = (await t.rpc('list_products')).map((p) => p.name).sort();
  assert.deepEqual(names, ['Hemoglobin', 'Tip'], '실패한 줄의 제품은 남지 않음');
  assert.ok(await t.ledgerOk());
});

test('엑셀 Cat# 비움: 회사+제품명이 같으면 같은 제품, 없으면 NC- 자동 코드, 여러 개면 오류', async () => {
  const t = await setupDb();
  await t.product({ name: 'Filter tip 200', company: 'Axygen', cat_no: 'TF-200' });
  await t.product({ name: 'Plate', company: 'Bio-Rad', cat_no: 'P1' });
  await t.product({ name: 'Plate', company: 'Bio-Rad', cat_no: 'P2' });
  const base = { category: '소모품', unit: '병', qty: 1, lot_no: '', expiry_date: '' };
  const res = await t.rpc('import_rows', { p_skip_errors: true, rows: [
    { ...base, _row: 2, name: 'filter  TIP 200', company: 'Axygen', cat_no: '', location: '창고 > A' },
    { ...base, _row: 3, name: 'New Tube', company: 'E', cat_no: '', location: '창고 > A' },
    { ...base, _row: 4, name: 'new tube', company: 'E', location: '창고 > B' },          // 앞 행이 만든 제품, 다른 위치
    { ...base, _row: 5, name: 'Plate', company: 'Bio-Rad', cat_no: '', location: '창고 > A' },
    { ...base, _row: 6, name: 'New Tube', company: 'E', cat_no: 'NT-9', location: '창고 > A' }, // Cat# 있으면 다른 제품
  ] });
  assert.equal(res.ok, 4);
  assert.deepEqual(res.errors.map((e) => e.row), [5]);
  assert.match(res.errors[0].message, /2개 있습니다 \(Cat# P1, P2\)/);
  assert.equal(res.new_products, 2);
  const ps = await t.rpc('list_products');
  assert.equal(ps.find((p) => p.cat_no === 'TF-200').total, 1, '기존 제품에 추가');
  const tubes = ps.filter((p) => p.company === 'E');
  assert.equal(tubes.length, 2);
  const auto = tubes.find((p) => p.cat_no.startsWith('NC-'));
  assert.match(auto.cat_no, /^NC-[0-9A-F]{8}$/);
  assert.equal(auto.total, 2, '두 위치의 재고가 한 제품으로');
  assert.equal(tubes.find((p) => p.cat_no === 'NT-9').total, 1);
  // 다시 올려도 중복 제품이 생기지 않음
  await t.rpc('import_rows', { rows: [{ ...base, name: 'FILTER tip 200', company: 'Axygen', location: '창고 > A' }] });
  assert.equal((await t.rpc('list_products')).filter((p) => p.company === 'Axygen').length, 1);
  // 이제 E / New Tube 는 Cat#별로 2개 → Cat# 없이 올리면 어느 것인지 몰라 오류
  await rejects(t.rpc('import_rows', { rows: [{ ...base, name: 'NEW TUBE', company: 'E', location: '창고 > A' }] }), /2개 있습니다/);
  assert.ok(await t.ledgerOk());
});

test('엑셀 단위 "box > 10 pkg": 하위 단위 재고로 입고, 총 재고는 box 환산, 기본 단위가 다르면 오류', async () => {
  const t = await setupDb();
  const base = { category: '소모품', name: 'Kit', company: 'K', cat_no: 'K1', lot_no: 'L1', location: '냉장고' };
  const res = await t.rpc('import_rows', { p_skip_errors: true, rows: [
    { ...base, _row: 2, unit: 'box', qty: 3 },
    { ...base, _row: 3, unit: 'box > 10 pkg', qty: 4, status: '개봉' },
    { ...base, _row: 4, unit: 'BOX>10pkg', qty: 2, status: '개봉' },           // 같은 재고단위로 합쳐짐
    { ...base, _row: 5, unit: 'box > pkg', qty: 1 },                           // 개수 없음
    { ...base, _row: 6, unit: 'pkg', qty: 1 },                                  // 기본 단위와 다름
    { ...base, _row: 7, unit: 'box > 10 pkg > 5 tube', qty: 25, status: '소분' },
    { ...base, _row: 8, cat_no: 'N1', name: 'New', unit: 'case > 12 ea', qty: 6 }, // 새 제품: 기본 단위 case
  ] });
  assert.deepEqual(res.errors.map((e) => e.row), [5, 6]);
  assert.match(res.errors[0].message, /개수를 적으세요/);
  assert.match(res.errors[1].message, /기본 단위는 "box"/);
  const ps = await t.rpc('list_products');
  const kit = ps.find((p) => p.cat_no === 'K1');
  assert.equal(kit.unit, 'box');
  assert.equal(Number(kit.total), 3 + 0.6 + 0.5, '3 box + 6 pkg(0.6 box) + 25 tube(0.5 box)');
  const lots = (await t.db.query(`select unit, factor::float as f, status, sum(s.qty)::float as q from public.lots l join public.stock s on s.lot_id = l.id
    where l.product_id = $1 group by 1,2,3 order by 2`, [kit.id])).rows;
  assert.deepEqual(lots, [{ unit: 'box', f: 1, status: '미개봉', q: 3 }, { unit: 'pkg', f: 10, status: '개봉(사용중)', q: 6 }, { unit: 'tube', f: 50, status: '소분', q: 25 }]);
  const nw = ps.find((p) => p.cat_no === 'N1');
  assert.equal(nw.unit, 'case');
  assert.equal(Number(nw.total), 0.5);
  // 화면 입고에서는 하위 단위 값을 보내도 무시 (기본 단위로만 입고)
  const loc = await t.loc('선반');
  const lot = await t.rpc('receive', { p: { product_id: kit.id, qty: 1, location_id: loc, _lot_unit: 'x', _lot_factor: 1000 } });
  assert.deepEqual((await t.db.query(`select unit, factor::float as f from public.lots where id = $1`, [lot])).rows[0], { unit: 'box', f: 1 });
  assert.ok(await t.ledgerOk());
});

test('출고 용도: 직접 출고·FEFO 모두 저장, 최근 용도 목록', async () => {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'MM', company: 'T', cat_no: 'M1' });
  const lot = await t.rpc('receive', { p: { product_id: pid, lot_no: 'L1', expiry_date: isoDate(30), qty: 10, location_id: a } });
  await t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 2, p_purpose: 'COVID PCR 밸리데이션' });
  await t.rpc('issue_fefo', { p_product: pid, p_qty: 3, p_purpose: 'QC-2026-12' });
  await t.rpc('consume', { p_lot: lot, p_location: a, p_qty: 1 }); // 용도 없이도 가능
  const tx = await t.rpc('list_transactions', { p_product: pid });
  assert.deepEqual(tx.filter((x) => x.type === '출고').map((x) => x.purpose), ['', 'QC-2026-12', 'COVID PCR 밸리데이션']);
  assert.deepEqual(await t.rpc('list_purposes'), ['QC-2026-12', 'COVID PCR 밸리데이션']);
  assert.ok(await t.ledgerOk());
});

test('Lot 추적: 소분 하위 Lot·상태 분리·같은 Lot 번호를 한 흐름으로, 지난 Lot 도 검색', async () => {
  const t = await setupDb();
  const fz = await t.loc('냉동고'), ul = await t.loc('초저온');
  const pid = await t.product({ name: '표준 DNA', company: 'NIST', cat_no: 'S1', category: '시료', subcategory: '표준물질' });
  const other = await t.product({ name: '다른 제품', company: 'X', cat_no: 'X1' });
  const root = await t.rpc('receive', { p: { product_id: pid, lot_no: 'A100', expiry_date: isoDate(100), qty: 2, location_id: fz } });
  const child = await t.rpc('aliquot', { p_lot: root, p_from: fz, p_src_qty: 1, p_to: ul, p_count: 20, p_unit: 'tube' });
  const opened = await t.rpc('change_status', { p_lot: root, p_location: fz, p_qty: 1, p_status: '개봉' });
  await t.rpc('consume', { p_lot: child, p_location: ul, p_qty: 5, p_purpose: '검량선' });
  await t.rpc('update_lot', { p: { id: child, note: '분주 완료' } });
  // 같은 Lot 번호, 다른 유효기간으로 재입고 → 별도 재고단위지만 같은 흐름에 포함
  const again = await t.rpc('receive', { p: { product_id: pid, lot_no: 'A100', expiry_date: isoDate(200), qty: 1, location_id: fz } });
  await t.rpc('receive', { p: { product_id: other, lot_no: 'A100', qty: 1, location_id: fz } }); // 다른 제품의 같은 번호는 제외
  const tr = await t.rpc('lot_trace', { p_lot: child });
  assert.deepEqual(tr.lots.map((l) => Number(l.id)).sort((x, y) => x - y), [root, child, opened, again].map(Number).sort((x, y) => x - y));
  assert.deepEqual(tr.events.map((e) => e.type), ['입고', '소분', '상태변경', '출고', '입고']);
  assert.equal(tr.events.find((e) => e.type === '출고').purpose, '검량선');
  assert.match(tr.audits[0].detail, /분주 완료/);
  assert.equal(tr.product.subcategory, '표준물질');
  assert.equal(Number(tr.lots.find((l) => Number(l.id) === Number(child)).qty), 15);
  // 재고가 0 이 된 Lot 도 검색됨
  await t.rpc('consume', { p_lot: again, p_location: fz, p_qty: 1 });
  const found = await t.rpc('search_lots', { p_q: 'a100' });
  assert.ok(found.some((x) => Number(x.lot_id) === Number(again) && Number(x.qty) === 0));
  assert.ok(found.some((x) => x.name === '다른 제품'));
  assert.ok((await t.rpc('search_lots', { p_q: '표준' })).every((x) => x.name === '표준 DNA'));
});

test('실사: 일치·미기록 사용(출고)·파손(실사조정)·추가 발견', async () => {
  const t = await setupDb();
  const fz = await t.loc('냉동고 > 1칸'), fz2 = await t.loc('냉동고 > 2칸'), shelf = await t.loc('선반');
  const freezer = (await t.rpc('bootstrap')).locations.find((l) => l.path === '냉동고').id;
  const pA = await t.product({ name: 'A', company: 'C', cat_no: 'A' });
  const pB = await t.product({ name: 'B', company: 'C', cat_no: 'B' });
  const la = await t.rpc('receive', { p: { product_id: pA, lot_no: 'LA', qty: 10, location_id: fz } });
  const lb = await t.rpc('receive', { p: { product_id: pB, lot_no: 'LB', qty: 5, location_id: fz2 } });
  const lc = await t.rpc('receive', { p: { product_id: pB, lot_no: 'LC', qty: 3, location_id: fz2 } });
  await t.rpc('receive', { p: { product_id: pA, lot_no: 'OUT', qty: 1, location_id: shelf } });
  // (실사 도중 입출고가 있었던 경우는 tests/stocktake-orders.test.mjs)
  const res = await t.rpc('submit_stocktake', { p: { location_id: freezer, note: '12월 정기',
    items: [
      { lot_id: la, location_id: fz, expected: 10, counted: 8, reason: '미기록 사용' },   // -2 → 출고 2 (10 → 8)
      { lot_id: lb, location_id: fz2, expected: 5, counted: 4, reason: '파손/분실', note: '튜브 깨짐' }, // -1 → 실사조정
      { lot_id: lc, location_id: fz2, expected: 3, counted: 3 },                         // 일치
    ],
    found: [{ product_id: pB, lot_no: 'NEW', qty: 2, location_id: fz2, note: '뒤쪽에서 발견' }] } });
  assert.deepEqual([res.checked, res.diffs, res.found, res.consumed, res.adjusted], [3, 2, 1, 1, 1]);
  assert.equal(await t.qtyAt(la, fz), 8);
  assert.equal(await t.qtyAt(lb, fz2), 4);
  const tx = await t.rpc('list_transactions', {});
  const out = tx.find((x) => x.type === '출고' && x.purpose === '실사 확인');
  assert.equal(Number(out.qty), 2); assert.match(out.note, /실사 #/);
  assert.match(tx.find((x) => x.type === '실사조정').note, /파손\/분실 \/ 튜브 깨짐/);
  assert.ok(tx.some((x) => x.type === '입고' && /발견/.test(x.note)));
  // 기록·마지막 실사일
  const st = await t.rpc('get_stocktake', { p_id: res.id });
  assert.deepEqual(st.items.map((i) => i.result).sort(), ['일치', '실사조정', '추가 발견', '출고'].sort());
  const locs = (await t.rpc('bootstrap')).locations;
  assert.ok(locs.find((l) => l.id === fz).last_count, '하위 위치에도 실사일');
  assert.equal(locs.find((l) => l.id === shelf).last_count, null, '범위 밖 위치는 그대로');
  assert.equal((await t.rpc('list_stocktakes', {}))[0].diffs, 2);
  // 범위 밖 / 사유 누락 거부, 기록 수정 불가
  await rejects(t.rpc('submit_stocktake', { p: { location_id: freezer, items: [{ lot_id: la, location_id: shelf, expected: 1, counted: 1 }] } }), /범위 밖/);
  await rejects(t.rpc('submit_stocktake', { p: { location_id: freezer, items: [{ lot_id: la, location_id: fz, expected: 8, counted: 7 }] } }), /사유/);
  await rejects(t.db.query(`update public.stocktakes set note = 'x'`), /수정하거나 삭제할 수 없습니다/);
  assert.ok(await t.ledgerOk());
});

test('자동 유지: 로그인 없이 keepalive 만 호출 가능, 데이터는 돌려주지 않음', async () => {
  const t = await setupDb();
  await t.loc('A');
  await t.db.query(`select set_config('request.jwt.claim.sub', '', false)`);
  await t.db.exec('set role anon');
  try {
    const r = (await t.db.query(`select public.keepalive() as r`)).rows[0].r;
    assert.deepEqual(Object.keys(r).sort(), ['at', 'ok']);
    assert.equal(r.ok, true);
    await rejects(t.db.query(`select public.list_stock()`), /permission denied/);
    await rejects(t.db.query(`select public.bootstrap()`), /permission denied/);
  } finally { await t.db.exec('reset role'); }
});

test('비밀번호: 관리자 임시 발급 → 변경 전까지 잠금 → 본인 변경 후 해제', async () => {
  const t = await setupDb();
  const pwOf = async (who) => (await t.db.query(`select demo_password from auth.users where id = $1`, [t.users[who]])).rows[0].demo_password;

  // 일반 사용자는 발급 불가, 관리자는 본인 발급 불가
  t.as('member');
  await rejects(t.rpc('reset_user_password', { p_id: t.users.admin }), /관리자만/);
  t.as('admin');
  await rejects(t.rpc('reset_user_password', { p_id: t.users.admin }), /본인 비밀번호/);

  const temp = await t.rpc('reset_user_password', { p_id: t.users.member });
  assert.match(temp, /^[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/);
  assert.equal(await pwOf('member'), temp);
  assert.notEqual(await t.rpc('reset_user_password', { p_id: t.users.member }), temp, '매번 다른 값');
  const temp2 = await pwOf('member');
  const users = await t.rpc('list_users');
  assert.equal(users.find((u) => u.id === t.users.member).must_change_password, true);

  // 잠금: 다른 기능 불가, bootstrap 은 내 정보만
  t.as('member');
  await rejects(t.rpc('list_stock'), /임시 비밀번호/);
  const b = await t.rpc('bootstrap');
  assert.equal(b.me.must_change_password, true);
  assert.equal(b.locations, undefined);

  // 변경: 임시 비밀번호 확인, 규칙 확인
  await rejects(t.rpc('change_my_password', { p_current: 'WRONG-PASS', p_new: 'abcd1234' }), /임시 비밀번호가 올바르지/);
  await rejects(t.rpc('change_my_password', { p_current: temp2, p_new: '12345' }), /4자 이상/);   // 화면은 6자 미만에 고정 문자를 붙여 보냄
  await t.rpc('change_my_password', { p_current: temp2, p_new: 'newpass99' });
  assert.equal(await pwOf('member'), 'newpass99');
  assert.ok(Array.isArray(await t.rpc('list_stock')), '잠금 해제');

  // 평소 변경은 현재 비밀번호가 맞아야 함
  await rejects(t.rpc('change_my_password', { p_current: 'nope', p_new: 'other1234' }), /현재 비밀번호가 올바르지/);
  await rejects(t.rpc('change_my_password', { p_current: 'newpass99', p_new: 'newpass99' }), /달라야/);

  // 이력: 발급·변경이 남고 비밀번호 값은 남지 않음
  const audit = await t.rpc('list_audit', { p_entity: '사용자' });
  assert.ok(audit.some((a) => a.action === '임시 비밀번호 발급'));
  assert.ok(audit.some((a) => a.action === '비밀번호 변경'));
  assert.ok(!JSON.stringify(audit).includes(temp) && !JSON.stringify(audit).includes('newpass99'));

  // 내부 함수는 직접 호출 불가
  await t.db.exec('set role authenticated');
  try {
    await rejects(t.db.query(`select public._password_store($1::uuid, 'x')`, [t.users.admin]), /permission denied/);
    await rejects(t.db.query(`select public._password_ok($1::uuid, 'x')`, [t.users.admin]), /permission denied/);
  } finally { await t.db.exec('reset role'); }
});

test('권한: 앱이 쓰는 함수만 허용(기본 차단), 내부 함수·승인 대기 계정 차단', async () => {
  const fs = await import('node:fs');
  const t = await setupDb();
  const path = await import('node:path');
  const jsDir = new URL('../js/', import.meta.url);
  const files = fs.readdirSync(jsDir, { recursive: true }).filter((f) => String(f).endsWith('.js'));
  const used = new Set(files.flatMap((f) => [...fs.readFileSync(path.join(jsDir.pathname.replace(/^\/([A-Za-z]:)/, '$1'), String(f)), 'utf8')
    .matchAll(/rpc\('([a-z_]+)'/g)].map((m) => m[1])));
  assert.ok(used.size > 30, '앱 코드에서 RPC 이름을 읽음');
  const rows = (await t.db.query(`select p.proname as name, has_function_privilege('authenticated', p.oid, 'execute') as auth,
      has_function_privilege('anon', p.oid, 'execute') as anon from pg_proc p where p.pronamespace = 'public'::regnamespace`)).rows;
  const allowed = new Set(rows.filter((r) => r.auth).map((r) => r.name));
  for (const n of used) assert.ok(allowed.has(n), `앱이 호출하는 ${n} 이(가) 허용되어 있어야 함`);
  for (const r of rows.filter((x) => x.auth)) {
    assert.ok(!r.name.startsWith('_') && !['location_path', 'handle_new_user'].includes(r.name), `내부 함수 ${r.name} 이(가) 열려 있음`);
  }
  assert.deepEqual(rows.filter((r) => r.anon).map((r) => r.name), ['keepalive']);

  // 승인 대기 계정: 내부 함수 직접 호출 불가, 업무 함수는 승인 대기 오류, bootstrap 은 내 정보만
  const fz = await t.loc('냉동고');
  t.as('pending');
  assert.equal((await t.rpc('bootstrap')).locations, undefined);
  await rejects(t.rpc('list_stock'), /승인 대기/);
  await t.db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [t.users.pending]);
  await t.db.exec('set role authenticated');
  try {
    await rejects(t.db.query(`select public.location_path(${fz})`), /permission denied/);
    await rejects(t.db.query(`select public._product_total(1)`), /permission denied/);
    await rejects(t.db.query(`select public._loc_descendants(${fz})`), /permission denied/);
  } finally { await t.db.exec('reset role'); }
});

test('재고: 총 재고 / 사용 가능(만료·보류·폐기대기 제외) / 입고 예정, 부족 경고는 사용 가능 기준', async () => {
  const t = await setupDb();
  const fz = await t.loc('냉동고');
  const p = await t.product({ name: '폴리머레이스', company: 'N', cat_no: 'POL', unit: 'vial', min_stock: 5 });
  await t.rpc('receive', { p: { product_id: p, lot_no: 'OK', expiry_date: isoDate(100), qty: 3, location_id: fz } });
  await t.rpc('receive', { p: { product_id: p, lot_no: 'EXP', expiry_date: isoDate(-1), qty: 4, location_id: fz } });
  await t.rpc('receive', { p: { product_id: p, lot_no: 'HOLD', expiry_date: isoDate(100), qty: 3, location_id: fz } });
  const holdLot = (await t.rpc('list_stock')).find((s) => s.lot_no === 'HOLD').lot_id;
  await t.rpc('change_status', { p_lot: holdLot, p_location: fz, p_qty: 3, p_status: '보류' });
  let prod = (await t.rpc('list_products')).find((x) => x.id === p);
  assert.deepEqual([Number(prod.total), Number(prod.available), Number(prod.incoming)], [10, 3, 0]);
  let low = (await t.rpc('get_alerts')).find((a) => a.kind === 'low' && a.product_id === p);
  assert.ok(low, '총 10 이지만 사용 가능 3 ≤ 최소 5 → 부족 경고');
  assert.deepEqual([Number(low.total), Number(low.available)], [10, 3]);
  // 주문중 → 입고 예정
  const oid = Number(await t.rpc('create_order', { p: { product_id: p, qty: 6 } }));
  await t.rpc('place_orders', { p: { items: [{ id: oid }] } });
  prod = (await t.rpc('list_products')).find((x) => x.id === p);
  assert.equal(Number(prod.incoming), 6);
  // 사용 가능 재고가 최소를 넘으면 경고 사라짐
  await t.rpc('receive', { p: { product_id: p, lot_no: 'NEW', expiry_date: isoDate(200), qty: 5, location_id: fz } });
  low = (await t.rpc('get_alerts')).find((a) => a.kind === 'low' && a.product_id === p);
  assert.equal(low, undefined);
});

test('Cat# 규칙은 한 곳(DB): 제품 등록·주문·엑셀 모두 비우면 자동 코드, 이름이 같은 제품이 있으면 새로 만들지 않음', async () => {
  const t = await setupDb();
  const products = async () => t.rpc('list_products');
  // 제품 등록(입고 화면의 새 제품, 제품 메뉴, 바코드 사전 등록이 모두 이 함수를 씀): Cat# 없이 등록 → NC- 자동 코드
  const a = await t.product({ name: 'Buffer A', company: 'Sigma' });
  const pa = (await products()).find((p) => p.id === a);
  assert.match(pa.cat_no, /^NC-[0-9A-F]{8}$/);
  // 같은 회사·제품명(대소문자·띄어쓰기 무시)을 Cat# 없이 또 등록 → 중복을 만들지 않고 알려 줌
  await rejects(t.product({ name: 'buffer  a', company: 'sigma' }), /이미 있습니다 \(Cat# NC-/);
  // Cat# 를 적으면 다른 제품으로 등록됨 (엑셀과 같은 규칙)
  const a2 = await t.product({ name: 'Buffer A', company: 'Sigma', cat_no: 'B-100' });
  assert.notEqual(a2, a);
  await rejects(t.product({ name: 'x', company: 'y', unit: '' }), /제품명, 회사, 단위는 필수/);
  // 수정: 자동 코드 제품에서 Cat# 칸을 비워 둬도 코드가 바뀌지 않음, 진짜 Cat# 를 넣으면 바뀜
  await t.rpc('save_product', { p: { ...pa, id: a, cat_no: '', spec: '1 L' } });
  assert.equal((await products()).find((p) => p.id === a).cat_no, pa.cat_no);
  await t.rpc('save_product', { p: { ...pa, id: a, cat_no: 'S-777' } });
  assert.equal((await products()).find((p) => p.id === a).cat_no, 'S-777');
  // 진짜 Cat# 를 지우면 자동 코드로
  await t.rpc('save_product', { p: { ...pa, id: a, cat_no: '' } });
  assert.match((await products()).find((p) => p.id === a).cat_no, /^NC-/);

  // 주문의 새 품목: Cat# 없이 → 이름이 같은 제품이 없으면 자동 코드로 주문, 입고하면 그 코드의 제품이 생김
  const o1 = Number(await t.rpc('create_order', { p: { item_name: 'New Enzyme', company: 'NEB', unit: 'vial', qty: 2 } }));
  const ord1 = await t.rpc('get_order', { p_id: o1 });
  assert.match(ord1.cat_no, /^NC-[0-9A-F]{8}$/);
  assert.equal(ord1.product_id, null);
  const loc = await t.loc('냉동고');
  await t.rpc('receive_order', { p_order: o1, p: { qty: 2, location_id: loc } });
  const enz = (await products()).find((p) => p.name === 'New Enzyme');
  assert.equal(enz.cat_no, ord1.cat_no);
  // 이름이 같은 제품이 1개 있으면 그 제품의 주문으로 연결 (새 제품을 또 만들지 않음)
  const o2 = Number(await t.rpc('create_order', { p: { item_name: 'new enzyme', company: 'NEB', unit: 'vial', qty: 1 } }));
  assert.equal((await t.rpc('get_order', { p_id: o2 })).product_id, enz.id);
  // 여러 개면 어느 것인지 알 수 없으므로 오류
  await rejects(t.rpc('create_order', { p: { item_name: 'Buffer A', company: 'Sigma', unit: '병', qty: 1 } }), /2개 있습니다/);
  await rejects(t.rpc('create_order', { p: { item_name: 'x', qty: 1 } }), /새 품목은 제품명, 회사, 단위/);
  // 엑셀도 같은 형식의 코드
  await t.rpc('import_rows', { rows: [{ category: '소모품', name: 'Tube X', company: 'E', cat_no: '', unit: 'bag', qty: 1, location: '냉동고' }] });
  assert.match((await products()).find((p) => p.name === 'Tube X').cat_no, /^NC-[0-9A-F]{8}$/);
  assert.ok(await t.ledgerOk());
});

test('DB 버전: bootstrap 이 알려 주고 사이트 코드가 기대하는 버전과 같음, 버전 파일이 현재 내용과 맞음', async () => {
  const t = await setupDb();
  const { SCHEMA_VERSION, APP_VERSION } = await import('../js/version.js');
  const { check, schemaVersion } = await import('../tools/stamp.mjs');
  assert.equal((await t.rpc('bootstrap')).schema_version, SCHEMA_VERSION);
  assert.equal(schemaVersion(), SCHEMA_VERSION);
  assert.match(APP_VERSION, /^[0-9a-f]{10}$/);
  assert.deepEqual(check(), [], 'npm run stamp 을 실행하세요 (npm test 는 자동으로 실행함)');
  // 승인 대기 계정에는 버전을 포함한 아무 자료도 주지 않음
  t.as('pending');
  assert.equal((await t.rpc('bootstrap')).schema_version, undefined);
});

test('제품 합치기: 재고·주문이 남긴 제품으로, 기록·수량은 그대로, 예전 Cat# 는 남긴 제품으로 연결, 되돌리기', async () => {
  const t = await setupDb();
  const loc = await t.loc('냉장고'), loc2 = await t.loc('선반');
  const prods = async () => t.rpc('list_products');
  const P = async (id) => (await prods()).find((p) => p.id === id);
  // A: 진짜 Cat# (box), B: Cat# 없이 같은 이름으로 따로 등록됨 (box) — B 를 A 에 합침
  const a = await t.product({ name: 'Kit X', company: 'Qiagen', cat_no: 'K-1', unit: 'box', min_stock: 2 });
  await t.db.query(`insert into public.products(category, name, company, cat_no, unit, gtin) values ('시약', 'kit  x', 'qiagen', 'NC-AAAA1111', 'box', '08801234567893')`);
  const b = (await prods()).find((p) => p.cat_no === 'NC-AAAA1111').id;
  await t.rpc('receive', { p: { product_id: a, lot_no: 'L1', qty: 1, location_id: loc } });
  const bLot = Number(await t.rpc('receive', { p: { product_id: b, lot_no: 'L2', qty: 4, location_id: loc2 } }));
  await t.rpc('consume', { p_lot: bLot, p_location: loc2, p_qty: 1, p_note: '합치기 전 사용' });
  const ob = Number(await t.rpc('create_order', { p: { product_id: b, qty: 5 } }));

  // 중복 의심 목록: 회사 + 제품명이 같은 묶음
  let cands = await t.rpc('merge_candidates');
  assert.deepEqual(cands.map((c) => [c.kind, c.ids, c.dismissed]), [['name', [a, b].sort((x, y) => x - y), false]]);
  // "같은 제품 아님" → 목록에서 내려감, 취소하면 다시
  await t.rpc('mark_not_same', { p_ids: [a, b] });
  assert.equal((await t.rpc('merge_candidates'))[0].dismissed, true);
  await t.rpc('mark_not_same', { p_ids: [a, b], p_undo: true });
  assert.equal((await t.rpc('merge_candidates'))[0].dismissed, false);

  // 권한·입력 검사
  t.as('member');
  await rejects(t.rpc('merge_products', { p_from: b, p_into: a }), /관리자만/);
  await rejects(t.rpc('merge_candidates'), /관리자만/);
  t.as('admin');
  await rejects(t.rpc('merge_products', { p_from: a, p_into: a }), /서로 다른 두 제품/);

  const mid = Number(await t.rpc('merge_products', { p_from: b, p_into: a }));
  assert.equal(await t.total(a), 4);                                   // 1 + (4 - 1)
  assert.deepEqual((await t.stockOf(a)).map((s) => [s.lot_no, Number(s.qty)]).sort(), [['L1', 1], ['L2', 3]]);
  assert.equal((await t.stockOf(b)).length, 0);
  const pb = await P(b);
  assert.deepEqual([pb.active, pb.merged_into, pb.gtin], [false, a, '']);
  assert.equal((await P(a)).gtin, '08801234567893');                   // 바코드는 남긴 제품에 없을 때만 옮김
  assert.equal((await t.rpc('get_order', { p_id: ob })).product_id, a);
  assert.equal(Number((await P(a)).incoming ?? 0), 0);                 // 요청 상태라 입고 예정은 아님 (주문중이면 포함)
  assert.ok(await t.ledgerOk(), '합친 뒤에도 장부 대조 일치');
  // 기록: 합치기 전 B 의 기록도 남긴 제품의 기록으로 보임 (기록 자체는 고치지 않음)
  const hist = await t.rpc('list_transactions', { p_product: a });
  assert.equal(hist.length, 3);
  assert.ok(hist.every((h) => h.product_id === a && h.product_name === 'Kit X'));
  assert.equal((await t.rpc('list_transactions', { p_product: b })).length, 0);
  assert.equal(Number((await t.db.query(`select count(*) n from public.transactions where product_id = $1`, [b])).rows[0].n), 2, '원래 기록은 그대로');
  assert.equal((await t.rpc('merge_candidates')).length, 0);
  // 합쳐진 제품은 수정·재합치기 불가
  await rejects(t.rpc('save_product', { p: { ...pb, id: b, active: true } }), /합쳐진 제품/);
  await rejects(t.rpc('merge_products', { p_from: b, p_into: a }), /이미 다른 제품에 합쳐져/);

  // 예전 정보로 다시 들어와도 남긴 제품으로: 엑셀(예전 Cat#, Cat# 비움), 입고(예전 id), 주문(새 품목, Cat# 비움)
  const imp = await t.rpc('import_rows', { rows: [
    { category: '시약', name: 'Kit X', company: 'qiagen', cat_no: 'NC-AAAA1111', unit: 'box', qty: 1, location: '선반' },
    { category: '시약', name: 'KIT X', company: 'Qiagen', cat_no: '', unit: 'box', qty: 1, location: '선반' }] });
  assert.equal(imp.new_products, 0);
  await t.rpc('receive', { p: { product_id: b, qty: 1, location_id: loc } });
  assert.equal(await t.total(a), 7);
  const o2 = Number(await t.rpc('create_order', { p: { item_name: 'kit x', company: 'Qiagen', unit: 'box', qty: 1 } }));
  assert.equal((await t.rpc('get_order', { p_id: o2 })).product_id, a);
  assert.equal((await prods()).filter((p) => /kit\s*x/i.test(p.name)).length, 2, '새 제품이 더 생기지 않음');

  // 되돌리기: 옮겼던 재고단위와 주문이 원래 제품으로 (합친 뒤 남긴 제품에 새로 들어온 재고는 남긴 제품에 남음)
  const list = await t.rpc('list_merges');
  assert.deepEqual([list[0].id, list[0].from.id, list[0].into.id, list[0].lots, list[0].orders, list[0].undone_at], [mid, b, a, 1, 1, null]);
  await t.rpc('unmerge_products', { p_id: mid });
  const pb2 = await P(b);
  assert.deepEqual([pb2.active, pb2.merged_into, pb2.gtin, (await P(a)).gtin], [true, null, '08801234567893', '']);
  assert.deepEqual((await t.stockOf(b)).map((s) => [s.lot_no, Number(s.qty)]), [['L2', 3]]);
  assert.equal(await t.total(a), 4);
  assert.equal((await t.rpc('get_order', { p_id: ob })).product_id, b);
  await rejects(t.rpc('unmerge_products', { p_id: mid }), /이미 되돌린/);
  assert.ok(await t.ledgerOk());
  const audits = (await t.rpc('list_audit', {})).filter((x) => x.entity === '제품').map((x) => x.action);
  for (const act of ['합치기', '합쳐짐', '합치기 되돌림']) assert.ok(audits.includes(act), `변경 이력에 ${act}`);
});

test('제품 합치기: 단위가 다르면 "1 box = 몇 pkg"로 하위 단위 재고가 됨, 큰 단위 쪽이 남아야 함, 연속 합치기', async () => {
  const t = await setupDb();
  const loc = await t.loc('선반');
  const box = await t.product({ name: 'Tip', company: 'Axygen', cat_no: 'T-1', unit: 'box' });
  const pkg = await t.product({ name: 'Tip (낱개)', company: 'Axygen', cat_no: 'T-1P', unit: 'pkg' });
  await t.rpc('receive', { p: { product_id: box, qty: 2, location_id: loc } });
  const pl = Number(await t.rpc('receive', { p: { product_id: pkg, lot_no: 'P1', qty: 15, location_id: loc } }));
  const child = Number(await t.rpc('aliquot', { p_lot: pl, p_from: loc, p_src_qty: 1, p_to: loc, p_count: 5, p_unit: 'ea' }));
  // 개수 없이, 또는 거꾸로(큰 단위를 작은 단위 제품에) 합치면 거부
  await rejects(t.rpc('merge_products', { p_from: pkg, p_into: box }), /1 box가 몇 pkg인지/);
  await rejects(t.rpc('merge_products', { p_from: box, p_into: pkg, p_factor: 0.1 }), /남길 제품과 합칠 제품을 바꿔서/);
  // 진행 중인 주문이 있고 단위가 다르면 거부
  const o = Number(await t.rpc('create_order', { p: { product_id: pkg, qty: 3 } }));
  await rejects(t.rpc('merge_products', { p_from: pkg, p_into: box, p_factor: 10 }), /진행 중인 주문이 1건/);
  await t.rpc('order_action', { p_id: o, p_action: 'cancel' });

  const mid = Number(await t.rpc('merge_products', { p_from: pkg, p_into: box, p_factor: 10 }));
  // 2 box + 14 pkg(=1.4 box) + 5 ea(1 pkg = 5 ea → 1 box = 50 ea → 0.1 box)
  assert.equal(await t.total(box), 3.5);
  const st = (await t.stockOf(box)).map((s) => [s.unit, Number(s.qty)]).sort();
  assert.deepEqual(st, [['box', 2], ['ea', 5], ['pkg', 14]]);
  assert.deepEqual((await t.db.query(`select unit, factor::float8 f from public.lots where id = any($1) order by id`, [[pl, child]])).rows, [{ unit: 'pkg', f: 10 }, { unit: 'ea', f: 50 }]);
  assert.ok(await t.ledgerOk());
  // 남긴 제품을 또 다른 제품에 합친 뒤에는 앞의 합치기를 먼저 되돌릴 수 없음 (순서대로)
  const big = await t.product({ name: 'Tip 정품', company: 'Axygen', cat_no: 'T-1R', unit: 'box' });
  const mid2 = Number(await t.rpc('merge_products', { p_from: box, p_into: big }));
  assert.equal(await t.total(big), 3.5);
  await t.rpc('receive', { p: { product_id: pkg, qty: 1, location_id: loc } });   // 두 번 합쳐진 예전 제품 → 끝까지 따라가 남긴 제품에 입고
  assert.equal(await t.total(big), 4.5);
  await rejects(t.rpc('unmerge_products', { p_id: mid }), /그 합치기를 먼저 되돌리세요/);
  await t.rpc('unmerge_products', { p_id: mid2 });
  await t.rpc('unmerge_products', { p_id: mid });
  assert.deepEqual((await t.db.query(`select unit, factor::float8 f from public.lots where id = any($1) order by id`, [[pl, child]])).rows, [{ unit: 'pkg', f: 1 }, { unit: 'ea', f: 5 }]);
  assert.equal(await t.total(pkg), 15);   // 14 pkg + 5 ea(= 1 pkg)
  assert.ok(await t.ledgerOk());
});

test('재고 자료 초기화 SQL: 확인 문구 없이는 아무것도 안 지움, 제품·재고·기록만 지우고 사용자·보관위치·분류·설정은 유지', async () => {
  const fs = await import('node:fs');
  const sql = fs.readFileSync(new URL('../supabase/maintenance/reset-inventory.sql', import.meta.url), 'utf8');
  const t = await setupDb();
  const loc = await t.loc('냉동고 > 1칸');
  const a = await t.product({ name: 'A', company: 'C', cat_no: 'A1' });
  const b = await t.product({ name: 'B', company: 'C', cat_no: 'B1' });
  const lot = Number(await t.rpc('receive', { p: { product_id: a, lot_no: 'L1', qty: 5, location_id: loc } }));
  await t.rpc('consume', { p_lot: lot, p_location: loc, p_qty: 1 });
  await t.rpc('aliquot', { p_lot: lot, p_from: loc, p_src_qty: 1, p_to: loc, p_count: 10, p_unit: 'tube' });
  await t.rpc('create_order', { p: { product_id: a, qty: 3 } });
  const st = (await t.rpc('list_stock')).filter((s) => s.location_id === loc);
  await t.rpc('submit_stocktake', { p: { location_id: loc, items: st.map((s) => ({ lot_id: s.lot_id, location_id: loc, expected: Number(s.qty), counted: Number(s.qty) })) } });
  await t.rpc('merge_products', { p_from: b, p_into: a });
  await t.rpc('set_setting', { p_key: 'expiry_warn_days', p_value: 45 });
  const eqId = await t.rpc('save_equipment', { p: { name: '원심분리기', location_id: loc } });   // 장비는 초기화 대상이 아님
  await t.rpc('equipment_action', { p_id: eqId, p_action: 'out', p: { to: '2층' } });
  const count = async (tbl) => Number((await t.db.query(`select count(*) n from public.${tbl}`)).rows[0].n);
  const keep = ['profiles', 'locations', 'categories', 'subcategories', 'settings', 'equipment', 'equipment_events'];
  const before = Object.fromEntries(await Promise.all(keep.map(async (k) => [k, await count(k)])));
  assert.ok(await count('transactions') >= 3 && await count('products') === 2);

  // 확인 문구를 바꾸지 않으면 멈추고 아무것도 지우지 않음
  await assert.rejects(t.db.exec(sql), /초기화하지 않았습니다/);
  assert.equal(await count('products'), 2);

  const res = await t.db.exec(sql.replace("v_confirm text := '아니오'", "v_confirm text := '초기화'"));
  const report = res.at(-1).rows;
  assert.ok(report.length >= 18 && report.every((r) => r['결과'] === '✔'), JSON.stringify(report.filter((r) => r['결과'] !== '✔')));
  for (const tbl of ['products', 'lots', 'stock', 'transactions', 'orders', 'order_events', 'stocktakes', 'stocktake_items', 'stocktake_sessions', 'alert_acks', 'product_merges', 'product_not_same']) {
    assert.equal(await count(tbl), 0, tbl);
  }
  for (const k of keep) assert.equal(await count(k), before[k], k);
  const audits = await t.rpc('list_audit', {});
  assert.equal(audits.filter((x) => ['제품', 'Lot'].includes(x.entity)).length, 0);
  assert.ok(audits.some((x) => x.entity === '보관위치'), '보관위치 변경 이력은 남음');
  assert.ok(audits.some((x) => x.action === '초기화' && /products 2/.test(x.detail)), '초기화 사실이 변경 이력에 남음');
  // 기록 보호는 그대로: 초기화 뒤에도 앱에서는 기록을 고치거나 지울 수 없음
  await assert.rejects(t.db.query(`delete from public.audit_log`), /수정하거나 삭제할 수 없습니다/);
  // 초기화 뒤 바로 다시 쓸 수 있음
  assert.equal((await t.rpc('bootstrap')).settings.expiry_warn_days, 45);
  assert.ok(await t.ledgerOk());
  const c = await t.product({ name: 'A', company: 'C', cat_no: 'A1' });
  await t.rpc('receive', { p: { product_id: c, qty: 2, location_id: loc } });
  assert.equal(await t.total(c), 2);
  await t.db.exec((await import('node:fs')).readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));   // 초기화 뒤 schema.sql 재실행도 문제없음
  assert.ok(await t.ledgerOk());
});

test('관리상태: 개봉과 사용중은 "개봉(사용중)" 하나, 예전 이름으로 들어와도 받음, 기존 자료는 갱신 때 바뀜', async () => {
  const t = await setupDb();
  const loc = await t.loc('선반');
  const p = await t.product({ name: 'S', company: 'C', cat_no: 'S1' });
  const lot = Number(await t.rpc('receive', { p: { product_id: p, lot_no: 'L', qty: 5, location_id: loc } }));
  await t.rpc('change_status', { p_lot: lot, p_location: loc, p_qty: 1, p_status: '개봉' });
  await t.rpc('change_status', { p_lot: lot, p_location: loc, p_qty: 1, p_status: '사용중' });      // 같은 재고단위로 합쳐짐
  await t.rpc('receive', { p: { product_id: p, lot_no: 'L', qty: 1, location_id: loc, status: '개봉(사용중)' } });
  await t.rpc('import_rows', { rows: [{ category: '시약', name: 'S', company: 'C', cat_no: 'S1', unit: '병', qty: 1, lot_no: 'L', status: '사용중', location: '선반' }] });
  assert.deepEqual((await t.stockOf(p)).map((s) => [s.status, Number(s.qty)]).sort(), [['개봉(사용중)', 4], ['미개봉', 3]]);
  const opened = (await t.stockOf(p)).find((s) => s.status === '개봉(사용중)');
  await rejects(t.rpc('change_status', { p_lot: opened.lot_id, p_location: loc, p_qty: 1, p_status: '개봉' }), /이미 같은 상태/);
  await rejects(t.rpc('receive', { p: { product_id: p, qty: 1, location_id: loc, status: '없는상태' } }), /lots_status_check|check constraint/);
  // 예전 DB 의 자료(개봉 / 사용중)는 schema.sql 을 다시 실행하면 바뀜
  await t.db.exec(`alter table public.lots drop constraint lots_status_check; update public.lots set status = '사용중' where status = '개봉(사용중)';`);
  await t.db.exec((await import('node:fs')).readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
  assert.deepEqual([...new Set((await t.stockOf(p)).map((s) => s.status))].sort(), ['개봉(사용중)', '미개봉']);
  assert.ok(await t.ledgerOk());
  // 소분 창이 쓰는 단위 조회: 기본 단위와 하위 단위(재고가 0 이어도)
  const kit = await t.product({ name: 'Kit', company: 'C', cat_no: 'K1', unit: 'box' });
  await t.rpc('import_rows', { rows: [{ category: '시약', name: 'Kit', company: 'C', cat_no: 'K1', unit: 'box', qty: 2, location: '선반' },
    { category: '시약', name: 'Kit', company: 'C', cat_no: 'K1', unit: 'box > 20 pkg', qty: 3, location: '선반' }] });
  const pk = (await t.stockOf(kit)).find((s) => s.unit === 'pkg');
  await t.rpc('consume', { p_lot: pk.lot_id, p_location: loc, p_qty: 3 });
  assert.deepEqual((await t.rpc('product_units', { p_product: kit })).map((u) => [u.unit, Number(u.factor)]), [['box', 1], ['pkg', 20]]);
});

test('보관위치 종류: 이름으로 추천(화면과 DB 가 같은 규칙), 직접 지정·없음 유지, 순서 바꾸기는 종류를 건드리지 않음', async () => {
  const t = await setupDb();
  const { guessLocationKind, LOCATION_KINDS, locationKind, store } = await import('../js/ui.js');
  const expect = {
    '냉동고 -20℃': '냉동고', '초저온 -80': '초저온', 'Deep freezer': '초저온', '냉장고 4℃': '냉장고', '냉장/냉동고 1': '냉장/냉동고', '냉장냉동고': '냉장/냉동고',
    '서랍장 3': '서랍장', '선반 A': '선반', '시약장': '시약장', '캐비닛 2': '캐비닛', '캐비넷': '캐비닛', '철제 랙 2': '선반', 'Rack B': '선반', '박스 A': '박스', '소모품 상자': '박스',
    '스토리지박스 81칸': '스토리지박스', 'Cryobox 3': '스토리지박스', '실험실': '공간', '준비실 B': '공간', '창고': '공간', 'Room 201': '공간',
    'Freezer B': '냉동고', '1칸': '', '상온': '', '실험대': '',
  };
  for (const [name, kind] of Object.entries(expect)) {
    assert.equal(guessLocationKind(name), kind, `화면: ${name}`);
    assert.equal((await t.db.query('select public._guess_location_kind($1) k', [name])).rows[0].k, kind, `DB: ${name}`);
  }
  assert.deepEqual(LOCATION_KINDS.map(([k]) => k), (await t.db.query('select public._location_kinds() k')).rows[0].k);

  const locs = async () => (await t.rpc('bootstrap')).locations;
  const L = async (id) => (await locs()).find((l) => l.id === id);
  // 종류 없이 만들면 이름으로 추천, 엑셀로 자동 생성되는 위치도 같음
  const room = Number(await t.rpc('save_location', { p: { name: '실험실' } }));
  const fz = Number(await t.rpc('save_location', { p: { name: '냉동고 -20℃', parent_id: room } }));
  const shelf1 = Number(await t.rpc('save_location', { p: { name: '1칸', parent_id: fz } }));
  assert.deepEqual([(await L(room)).kind, (await L(fz)).kind, (await L(shelf1)).kind], ['공간', '냉동고', '']);
  const p = await t.product({ name: 'X', company: 'C', cat_no: 'X1' });
  await t.rpc('import_rows', { rows: [{ category: '시약', name: 'X', company: 'C', cat_no: 'X1', unit: '병', qty: 1, location: '실험실 > 서랍장 7 > 스토리지박스 2' }] });
  const all = await locs();
  assert.deepEqual(['서랍장 7', '스토리지박스 2'].map((n) => all.find((l) => l.name === n).kind), ['서랍장', '스토리지박스']);
  // 직접 지정 / 없음으로 지정 (이름이 추천과 달라도 그대로), 없는 종류는 거부
  const box = Number(await t.rpc('save_location', { p: { name: '소모품 모음', parent_id: room, kind: '박스' } }));
  const plain = Number(await t.rpc('save_location', { p: { name: '박스 보관대', parent_id: room, kind: '' } }));
  assert.deepEqual([(await L(box)).kind, (await L(plain)).kind], ['박스', '']);
  await rejects(t.rpc('save_location', { p: { name: 'Y', kind: '금고' } }), /종류 "금고"/);
  await rejects(t.rpc('save_location', { p: { name: 'Y', kind: '랙' } }), /종류 "랙"/);   // 랙은 없앤 종류 (선반으로 통합)
  // 순서 바꾸기·옮기기처럼 종류 없이 저장하는 호출은 종류를 유지, 수정으로 바꾸면 변경 이력에 남음
  await t.rpc('save_location', { p: { id: box, name: '소모품 모음', parent_id: room, note: '', active: true, sort_order: 30 } });
  assert.equal((await L(box)).kind, '박스');
  await t.rpc('save_location', { p: { id: box, name: '소모품 모음', parent_id: room, kind: '캐비닛' } });
  assert.ok((await t.rpc('list_audit', { p_entity: '보관위치' })).some((a) => /종류: 박스 → 캐비닛/.test(a.detail)));
  // schema.sql 을 다시 실행해도 "없음"으로 둔 위치를 다시 추천하지 않음. 아직 정하지 않은(null) 위치만 채움
  await t.db.exec(`update public.locations set kind = null where id = ${fz}`);
  await t.db.exec((await import('node:fs')).readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
  assert.deepEqual([(await L(fz)).kind, (await L(plain)).kind], ['냉동고', '']);
  // 예전에 '랙'으로 저장된 위치는 갱신 때 '선반'으로
  await t.db.exec(`update public.locations set kind = '랙' where id = ${box}`);
  await t.db.exec((await import('node:fs')).readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
  assert.equal((await L(box)).kind, '선반');
  await t.rpc('save_location', { p: { id: box, name: '소모품 모음', parent_id: room, kind: '캐비닛' } });
  // 화면: 자기 종류가 없으면 상위의 종류, 상위에 저온 위치가 있으면 저온 표시
  store.locations = await locs();
  assert.deepEqual(locationKind(shelf1), { kind: '냉동고', own: false, cold: true });
  assert.deepEqual(locationKind(fz), { kind: '냉동고', own: true, cold: true });
  assert.deepEqual(locationKind(box), { kind: '캐비닛', own: true, cold: false });
  assert.deepEqual(locationKind(plain), { kind: '공간', own: false, cold: false });
});
