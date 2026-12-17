// 하위 단위로 출고 (예: 1 box = 5 pkg 인 제품에서 box 를 풀어 pkg 로 출고) — 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDb, isoDate } from './helpers.mjs';
import { subUnitsOf, unitPlanText } from '../js/actions.js';

const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });

// box 3개 입고 뒤 1 box 를 5 pkg 로 한 번 소분했다가 다 써서, "1 box = 5 pkg" 만 알려진 상태로 만듦
async function setup() {
  const t = await setupDb();
  const a = await t.loc('A');
  const pid = await t.product({ name: 'Kit', company: 'Q', cat_no: 'K1', unit: 'box' });
  const lot = Number(await t.rpc('receive', { p: { product_id: pid, lot_no: 'L1', expiry_date: isoDate(100), qty: 3, location_id: a } }));
  const child = Number(await t.rpc('aliquot', { p_lot: lot, p_from: a, p_src_qty: 1, p_to: a, p_count: 5, p_unit: 'pkg' }));
  await t.rpc('consume', { p_lot: child, p_location: a, p_qty: 5 });
  return { t, a, pid, lot, child };
}

test('하위 단위 출고: box 만 있을 때 1 pkg 출고 → 1 box 만 풀고 4 pkg 는 같은 위치에 남음', async () => {
  const { t, a, pid, lot, child } = await setup();
  assert.equal(await t.qtyAt(lot, a), 2);
  // 미리보기(바뀌는 것 없음)
  let p = await t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 1, p_unit: 'pkg', p_dry: true });
  assert.deepEqual([p.unit, p.from_unit, Number(p.per), Number(p.have), Number(p.max), Number(p.opened), Number(p.left), p.short], ['pkg', 'box', 5, 0, 10, 1, 4, false]);
  assert.equal(await t.qtyAt(lot, a), 2);
  t.as('member');
  const r = await t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 1, p_unit: 'pkg', p_note: '실험', p_purpose: 'QC' });
  assert.deepEqual([Number(r.opened), Number(r.left), Number(r.child_lot)], [1, 4, child]);
  assert.equal(await t.qtyAt(lot, a), 1);
  assert.equal(await t.qtyAt(child, a), 4);
  assert.equal(await t.total(pid), 1.8, '총 재고는 box 로 환산');
  // 기록: 손으로 한 것과 같게 소분 1건 + 출고 1건
  const tx = (await t.rpc('list_transactions', { p_product: pid })).slice(0, 2).reverse();
  assert.deepEqual(tx.map((x) => [x.type, Number(x.qty), x.unit]), [['소분', 1, 'box'], ['출고', 1, 'pkg']]);
  assert.match(tx[0].note, /자동으로 풂 \(1 box = 5 pkg\)/);
  assert.deepEqual([tx[1].purpose, tx[1].note, tx[1].user_name], ['QC', '실험', '연구원']);
  // 풀어 둔 것이 있으면 그것부터: 3 pkg 는 box 를 풀지 않음, 그다음 3 pkg 는 1 pkg + box 1개
  assert.equal(Number((await t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 3, p_unit: 'pkg' })).opened), 0);
  assert.deepEqual([await t.qtyAt(lot, a), await t.qtyAt(child, a)], [1, 1]);
  p = await t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 3, p_unit: 'pkg', p_dry: true });
  assert.deepEqual([Number(p.have), Number(p.max), Number(p.opened), Number(p.left)], [1, 6, 1, 3]);
  await t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 3, p_unit: 'pkg' });
  assert.deepEqual([await t.qtyAt(lot, a), await t.qtyAt(child, a)], [0, 3]);
  // 재고보다 많으면 거부하고 아무것도 바뀌지 않음
  await rejects(t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 4, p_unit: 'pkg' }), /최대 3 pkg/);
  assert.equal(await t.qtyAt(child, a), 3);
  assert.ok(await t.ledgerOk());
  // 반납은 풀린 pkg 로 되돌아감
  const out = (await t.rpc('list_transactions', { p_product: pid })).find((x) => x.type === '출고' && x.unit === 'pkg');
  await t.rpc('return_stock', { p_tx: out.id, p_qty: 1 });
  assert.equal(await t.qtyAt(child, a), 4);
  assert.ok(await t.ledgerOk());
});

test('하위 단위 출고: 같은 단위면 보통 출고, 나눈 적 없는 단위는 안내, 잘못된 수량 거부', async () => {
  const { t, a, lot } = await setup();
  await t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 1, p_unit: 'box' });
  assert.equal(await t.qtyAt(lot, a), 1);
  await rejects(t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 1, p_unit: 'tube' }), /1 box 이\(가\) 몇 tube 인지/);
  await rejects(t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 0, p_unit: 'pkg' }), /0보다/);
  await rejects(t.rpc('consume_unit', { p_lot: 999999, p_location: a, p_qty: 1, p_unit: 'pkg' }), /찾을 수 없습니다/);
  // 6 pkg = box 2개가 필요한데 1개뿐
  const p = await t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 6, p_unit: 'pkg', p_dry: true });
  assert.deepEqual([Number(p.max), p.short], [5, true]);
  await rejects(t.rpc('consume_unit', { p_lot: lot, p_location: a, p_qty: 6, p_unit: 'pkg' }), /최대 5 pkg/);
  assert.equal(await t.qtyAt(lot, a), 1);
  assert.ok(await t.ledgerOk());
});

test('FEFO 출고: pkg 가 모자라면 유효기간이 빠른 box 부터 필요한 만큼만 풀어서 채움', async () => {
  const { t, a, pid, lot, child } = await setup();
  const b = await t.loc('B');
  const late = Number(await t.rpc('receive', { p: { product_id: pid, lot_no: 'L2', expiry_date: isoDate(300), qty: 2, location_id: b } }));
  const held = Number(await t.rpc('receive', { p: { product_id: pid, lot_no: 'L0', expiry_date: isoDate(10), qty: 4, location_id: b, status: '보류' } }));
  // 계획: pkg 재고 없음 → L1(유효기간 빠름) box 2개를 풀고, 모자란 2 pkg 는 L2 box 1개에서. 보류는 쓰지 않음
  let plan = await t.rpc('fefo_plan', { p_product: pid, p_qty: 12, p_unit: 'pkg' });
  assert.deepEqual(plan.allocations.map((x) => [x.lot_no, x.unit, Number(x.open), Number(x.take), Number(x.left)]), [['L1', 'box', 2, 10, 0], ['L2', 'box', 1, 2, 3]]);
  assert.deepEqual([Number(plan.shortage), Number(plan.openable)], [0, 20]);
  assert.equal(Number((await t.rpc('fefo_plan', { p_product: pid, p_qty: 21, p_unit: 'pkg' })).shortage), 1);
  assert.equal(Number((await t.rpc('fefo_plan', { p_product: pid, p_unit: 'pkg' })).openable), 20, '수량 없이 물으면 풀 수 있는 양만 알려 줌');
  await rejects(t.rpc('issue_fefo', { p_product: pid, p_qty: 21, p_unit: 'pkg' }), /부족/);
  assert.deepEqual([await t.qtyAt(lot, a), await t.qtyAt(late, b)], [2, 2], '부족하면 아무것도 풀지 않음');
  const out = await t.rpc('issue_fefo', { p_product: pid, p_qty: 12, p_unit: 'pkg', p_purpose: 'QC' });
  assert.deepEqual(out.map((x) => [x.lot_no, Number(x.take), x.unit, Number(x.opened), x.from_unit]), [['L1', 10, 'pkg', 2, 'box'], ['L2', 2, 'pkg', 1, 'box']]);
  assert.deepEqual([await t.qtyAt(lot, a), await t.qtyAt(child, a), await t.qtyAt(late, b), await t.qtyAt(held, b)], [0, 0, 1, 4]);
  const stock = await t.stockOf(pid);
  assert.deepEqual(stock.filter((s) => s.unit === 'pkg').map((s) => [s.lot_no, Number(s.qty), s.location_id]), [['L2', 3, b]]);
  // 그다음에는 풀어 둔 pkg 부터 쓰고, 모자랄 때만 box 를 풂
  plan = await t.rpc('fefo_plan', { p_product: pid, p_qty: 4, p_unit: 'pkg' });
  assert.deepEqual(plan.allocations.map((x) => [x.unit, Number(x.open || 0), Number(x.take)]), [['pkg', 0, 3], ['box', 1, 1]]);
  await t.rpc('issue_fefo', { p_product: pid, p_qty: 4, p_unit: 'pkg' });
  assert.equal(await t.qtyAt(late, b), 0);
  assert.equal(await t.total(pid), 4 + 0.8, '보류 4 box + 남은 4 pkg');
  // box 단위 출고는 지금과 같음 (pkg 를 box 로 합치지는 않음)
  await rejects(t.rpc('issue_fefo', { p_product: pid, p_qty: 1, p_unit: 'box' }), /부족/);
  assert.ok(await t.ledgerOk());
});

test('하위 단위 출고 화면 논리: 고를 수 있는 단위와 미리보기 문구', () => {
  const units = [{ unit: 'box', factor: 1, lots: 3 }, { unit: 'pkg', factor: 5, lots: 2 }, { unit: 'pkg', factor: 10, lots: 1 }, { unit: 'tube', factor: 50, lots: 1 }];
  assert.deepEqual(subUnitsOf(units, { unit: 'box', factor: 1 }), [{ unit: 'pkg', per: 5 }, { unit: 'tube', per: 50 }]);
  assert.deepEqual(subUnitsOf(units, { unit: 'pkg', factor: 5 }), [{ unit: 'tube', per: 10 }], '같은 이름의 단위와 위 단계는 빠짐');
  assert.deepEqual(subUnitsOf(units, { unit: 'tube', factor: 50 }), []);
  assert.deepEqual(subUnitsOf([], { unit: 'box', factor: 1 }), []);
  const base = { unit: 'pkg', from_unit: 'box', per: 5, have: 0, max: 10 };
  assert.match(unitPlanText({ ...base, opened: 1, left: 4, short: false }, 1), /1 box<\/b>를 풀어 5 pkg로 만든 뒤 <b>1 pkg<\/b> 출고 · 남는 <b>4 pkg<\/b>/);
  assert.match(unitPlanText({ ...base, have: 4, max: 14, opened: 0, left: 1, short: false }, 3), /이미 풀어 둔 pkg에서 <b>3 pkg<\/b> 출고 · box는 그대로 · pkg 1 남음/);
  assert.match(unitPlanText({ ...base, opened: 3, left: 4, short: true }, 11), /재고보다 많습니다/);
  assert.doesNotMatch(unitPlanText({ ...base, opened: 0, left: 0, short: false }, 0), /출고/);
});
