// 장비: 등록 · 코드(QR 값) 규칙 · 이동 · 반출/반입 · 수리 · 폐기 · 보관위치 연동 · 엑셀 일괄등록
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDb, isoDate } from './helpers.mjs';

const rejects = (p, re) => assert.rejects(p, re);
const eq = async (t, id) => (await t.rpc('list_equipment')).find((e) => e.id === Number(id));
const events = async (t, id) => (await t.rpc('list_equipment_events', { p_equipment: Number(id) })).map((v) => v.type);

test('장비 등록: 코드를 비우면 EQ-0001 부터 자동, 직접 정한 값은 그대로, 겹치면 어느 장비와 겹치는지 알려 줌', async () => {
  const t = await setupDb();
  const a = await t.rpc('save_equipment', { p: { name: '원심분리기', model: '5424R', maker: 'Eppendorf' } });
  const b = await t.rpc('save_equipment', { p: { name: '원심분리기', model: '5424R' } });
  const c = await t.rpc('save_equipment', { p: { name: 'PCR', code: ' UGC-PCR-01 ' } });
  assert.equal((await eq(t, a)).code, 'EQ-0001');
  assert.equal((await eq(t, b)).code, 'EQ-0002');
  assert.equal((await eq(t, c)).code, 'UGC-PCR-01', '앞뒤 빈칸은 다듬음');
  await rejects(t.rpc('save_equipment', { p: { name: '다른 것', code: 'ugc-pcr-01' } }), /이미 장비 "PCR \(UGC-PCR-01\)" 에 지정/);
  await rejects(t.rpc('save_equipment', { p: { name: '' } }), /장비명/);
  // 직접 정한 EQ- 번호 다음부터 이어서 매김
  await t.rpc('save_equipment', { p: { name: 'X', code: 'eq-0010' } });
  const d = await t.rpc('save_equipment', { p: { name: 'Y' } });
  assert.equal((await eq(t, d)).code, 'EQ-0011');
  // 찍었을 때: 대소문자 무시하고 찾고, 없으면 null
  assert.equal((await t.rpc('find_equipment', { p_code: 'eq-0001 ' })).id, Number(a));
  assert.equal(await t.rpc('find_equipment', { p_code: 'NOPE' }), null);
  assert.deepEqual(await events(t, a), ['등록']);
});

test('장비 코드: 제품 바코드(GTIN) 형식과 제품 Cat# 는 받지 않음 (스캔할 때 구분되어야 함)', async () => {
  const t = await setupDb();
  await t.product({ name: 'Taq', company: 'T', cat_no: 'AB-100' });
  for (const code of ['12345678', '8801234567893', '08801234567893', '(01)08801234567893', '0108801234567893172703']) {
    await rejects(t.rpc('save_equipment', { p: { name: 'E', code } }), /GTIN\) 형식/);
  }
  await rejects(t.rpc('save_equipment', { p: { name: 'E', code: 'ab-100' } }), /제품 "Taq" 의 Cat#/);
  await t.rpc('save_equipment', { p: { name: 'E', code: '1234567' } });   // 7자리 숫자는 바코드 형식이 아님
  await rejects(t.rpc('save_equipment', { p: { name: 'E2', gtin: '123' } }), /GTIN 형식/);
  const id = await t.rpc('save_equipment', { p: { name: 'E3', gtin: '8801234567893' } });
  assert.equal((await eq(t, id)).gtin, '08801234567893', '참고용 GTIN 은 14자리로 맞춰 저장');
});

test('장비 권한: 등록·수정·폐기·엑셀은 관리자만, 조회·이동·반출·상태 변경은 모든 사용자, 승인 대기는 전부 불가', async () => {
  const t = await setupDb();
  const room = await t.loc('실험실');
  const id = await t.rpc('save_equipment', { p: { name: '볼텍스' } });
  t.as('member');
  await rejects(t.rpc('save_equipment', { p: { name: 'X' } }), /관리자만/);
  await rejects(t.rpc('save_equipment', { p: { id, name: 'X' } }), /관리자만/);
  await rejects(t.rpc('import_equipment', { p_rows: [{ name: 'X' }] }), /관리자만/);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'dispose' }), /관리자만/);
  assert.equal((await t.rpc('list_equipment')).length, 1);
  await t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: room } });
  await t.rpc('equipment_action', { p_id: id, p_action: 'status', p: { status: '점검 필요', note: '소음' } });
  t.as('pending');
  await rejects(t.rpc('list_equipment'), /승인 대기/);
  await rejects(t.rpc('find_equipment', { p_code: 'EQ-0001' }), /승인 대기/);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'move', p: {} }), /승인 대기/);
});

test('장비 이동·반출·반입·수리·폐기: 상태와 소재가 따로 움직이고, 순서가 안 맞으면 막고, 이력은 지울 수 없음', async () => {
  const t = await setupDb();
  const bench = await t.loc('실험실 > 실험대');
  const shelf = await t.loc('실험실 > 선반');
  const id = await t.rpc('save_equipment', { p: { name: '피펫 P200', location_id: bench, place_note: '왼쪽' } });
  let e = await eq(t, id);
  assert.equal(e.location_path, '실험실 > 실험대');
  assert.equal(e.status, '정상'); assert.equal(e.whereabouts, '제자리');

  // 이동: 위치 미지정으로도 옮길 수 있고, 같은 자리면 거부
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: bench, place_note: '왼쪽' } }), /지금 위치와 같습니다/);
  await t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: shelf, place_note: '', note: '정리' } });
  await t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: null, place_note: '' } });
  assert.equal((await eq(t, id)).location_id, null);
  await t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: shelf } });

  // 반출: 반출처 필수, 반출 중에는 이동·다시 반출 불가
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'out', p: {} }), /반출처/);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'in', p: {} }), /반출 중인 장비가 아닙니다/);
  e = await t.rpc('equipment_action', { p_id: id, p_action: 'out', p: { to: '2층 분석실 김OO', due: isoDate(-2), note: '공동 실험' } });
  assert.equal(e.whereabouts, '반출 중'); assert.equal(e.out_to, '2층 분석실 김OO'); assert.equal(e.overdue, true, '예정일이 지남');
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: bench } }), /반출 중 인 장비/);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'out', p: { to: 'x' } }), /이미 반출 중/);
  await rejects(t.rpc('save_equipment', { p: { id, name: '피펫 P200', location_id: bench } }), /반입\(수리 완료\) 처리할 때/);
  // 반입: 자리를 보내지 않으면 원래 자리로
  e = await t.rpc('equipment_action', { p_id: id, p_action: 'in', p: {} });
  assert.equal(e.whereabouts, '제자리'); assert.equal(e.location_id, shelf); assert.equal(e.out_to, ''); assert.equal(e.out_due, null); assert.equal(e.overdue, false);

  // 수리 의뢰 → 완료 (돌아올 자리와 상태를 정함)
  e = await t.rpc('equipment_action', { p_id: id, p_action: 'repair_out', p: { to: '제조사 AS', status: '고장', due: isoDate(7), note: '흡입 안 됨' } });
  assert.equal(e.whereabouts, '수리 의뢰 중'); assert.equal(e.status, '고장'); assert.equal(e.overdue, false);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'in', p: {} }), /반출 중인 장비가 아닙니다/);
  e = await t.rpc('equipment_action', { p_id: id, p_action: 'repair_in', p: { location_id: bench, place_note: '오른쪽' } });
  assert.equal(e.status, '정상'); assert.equal(e.whereabouts, '제자리'); assert.equal(e.location_id, bench); assert.equal(e.place_note, '오른쪽');

  // 상태 변경: 같은 상태 거부, 폐기는 따로
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'status', p: { status: '정상' } }), /이미 "정상"/);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'status', p: { status: '폐기' } }), /쓸 수 없습니다/);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'explode', p: {} }), /알 수 없는 동작/);

  // 폐기 → 다른 동작 불가 → 폐기 취소
  await t.rpc('equipment_action', { p_id: id, p_action: 'dispose', p: { note: '노후' } });
  assert.equal((await eq(t, id)).status, '폐기');
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: shelf } }), /폐기된 장비/);
  await t.rpc('equipment_action', { p_id: id, p_action: 'restore', p: {} });
  assert.equal((await eq(t, id)).status, '정상');

  assert.deepEqual((await events(t, id)).reverse(), ['등록', '이동', '이동', '이동', '반출', '반입', '수리 의뢰', '수리 완료', '폐기', '상태 변경']);
  const out = (await t.rpc('list_equipment_events', { p_equipment: id })).find((v) => v.type === '반출');
  assert.equal(out.from_path, '실험실 > 선반'); assert.equal(out.to_path, '2층 분석실 김OO'); assert.match(out.detail, /공동 실험 · 반입 예정/);
  assert.equal(out.user_name, '관리자');
  // 이력은 고치거나 지울 수 없음
  await rejects(t.db.query(`delete from public.equipment_events`), /장비 이력은 수정하거나 삭제할 수 없습니다/);
  await rejects(t.db.query(`update public.equipment_events set detail = 'x'`), /장비 이력은 수정하거나 삭제할 수 없습니다/);
});

test('장비 정보 수정: 바뀐 항목이 변경 이력에 남고, 위치를 바꾸면 이동 이력, 코드(라벨)를 다른 값으로 바꿔 연결할 수 있음', async () => {
  const t = await setupDb();
  const a = await t.loc('A실'); const b = await t.loc('B실');
  const id = await t.rpc('save_equipment', { p: { name: '저울', location_id: a } });
  await t.rpc('save_equipment', { p: { id, name: '전자저울', code: 'LBL-7781', maker: 'Mettler', location_id: b, owner: '김', acquired_on: '2025-03-02' } });
  const e = await eq(t, id);
  assert.equal(e.code, 'LBL-7781'); assert.equal(e.location_id, b); assert.equal(e.acquired_on, '2025-03-02');
  assert.equal(await t.rpc('find_equipment', { p_code: 'EQ-0001' }), null, '예전 코드로는 더 이상 찾지 않음');
  const audit = (await t.rpc('list_audit', { p_entity: '장비', p_entity_id: String(id) }));
  assert.deepEqual(audit.map((x) => x.action), ['수정', '등록']);
  assert.match(audit[0].detail, /코드\(QR 값\): EQ-0001 → LBL-7781/);
  assert.match(audit[0].detail, /장비명: 저울 → 전자저울/);
  assert.deepEqual(await events(t, id), ['이동', '등록']);
  await rejects(t.rpc('save_equipment', { p: { id, name: '전자저울', acquired_on: '어제' } }), /날짜로 읽을 수 없습니다/);
  // 코드를 비워 보내면 기존 코드 유지
  await t.rpc('save_equipment', { p: { id, name: '전자저울', code: '', location_id: b } });
  assert.equal((await eq(t, id)).code, 'LBL-7781');
});

test('장비와 보관위치: 연동(냉장고 = 보관위치)은 1:1, 장비가 있는 위치는 숨기거나 지울 수 없음, 숨긴 위치로는 못 옮김', async () => {
  const t = await setupDb();
  const fz = await t.loc('냉동고 1호'); const room = await t.loc('실험실'); const spare = await t.loc('빈 방');
  const id = await t.rpc('save_equipment', { p: { name: '냉동고 1호', linked_location_id: fz } });
  let e = await eq(t, id);
  assert.equal(e.linked_path, '냉동고 1호'); assert.equal(e.location_id, fz, '연동한 장비의 위치는 그 보관위치');
  await rejects(t.rpc('save_equipment', { p: { name: '다른 냉동고', linked_location_id: fz } }), /이미 장비 "냉동고 1호 \(EQ-0001\)" 와 연동/);
  await rejects(t.rpc('equipment_action', { p_id: id, p_action: 'move', p: { location_id: room } }), /보관위치와 연동된 장비/);
  await rejects(t.rpc('delete_location', { p_id: fz }), /장비가 놓여 있거나 장비와 연동된 위치/);
  await rejects(t.rpc('save_location', { p: { id: fz, name: '냉동고 1호', active: false } }), /장비가 놓여 있거나 장비와 연동된 위치/);

  const v = await t.rpc('save_equipment', { p: { name: '볼텍스', location_id: room } });
  await rejects(t.rpc('delete_location', { p_id: room }), /장비가 놓여 있거나/);
  // 숨긴 위치로는 옮길 수 없음
  await t.rpc('save_location', { p: { id: spare, name: '빈 방', active: false } });
  await rejects(t.rpc('equipment_action', { p_id: v, p_action: 'move', p: { location_id: spare } }), /숨긴 보관위치/);
  await rejects(t.rpc('equipment_action', { p_id: v, p_action: 'move', p: { location_id: 999999 } }), /보관위치를 찾을 수 없습니다/);
  // 폐기하면 연동이 풀리고 위치를 정리할 수 있음 (기록이 남아 있으므로 숨김 처리)
  await t.rpc('equipment_action', { p_id: id, p_action: 'dispose', p: {} });
  e = await eq(t, id);
  assert.equal(e.linked_location_id, null);
  assert.equal(await t.rpc('delete_location', { p_id: fz }), 'hidden');
});

test('장비 엑셀 일괄등록: 오류 줄만 빼고 등록, 줄 번호와 사유 보고, 코드 비우면 자동, 위치는 경로로', async () => {
  const t = await setupDb();
  await t.loc('실험실 > 실험대');
  const res = await t.rpc('import_equipment', { p_rows: [
    { _row: 2, name: '피펫 P20', model: 'P20', maker: 'Gilson', location: '실험실 > 실험대', place_note: '1번', owner: '김', status: '', acquired_on: '2024-01-05' },
    { _row: 3, name: '피펫 P200', code: 'PIP-200-A', location: '', status: '점검 필요' },
    { _row: 4, name: '', code: 'X-1' },
    { _row: 5, name: '중복', code: 'pip-200-a' },
    { _row: 6, name: '상태 틀림', status: '폐기' },
    { _row: 7, name: '새 위치', location: '장비실 > 벤치 2' },
  ] });
  assert.equal(res.rows, 6); assert.equal(res.ok, 3);
  assert.deepEqual(res.errors.map((x) => x.row), [4, 5, 6]);
  assert.match(res.errors[0].message, /장비명/); assert.match(res.errors[1].message, /이미 장비/); assert.match(res.errors[2].message, /쓸 수 없습니다/);
  const list = await t.rpc('list_equipment');
  assert.equal(list.length, 3);
  const p20 = list.find((e) => e.name === '피펫 P20');
  assert.equal(p20.code, 'EQ-0001'); assert.equal(p20.location_path, '실험실 > 실험대'); assert.equal(p20.place_note, '1번');
  assert.equal(list.find((e) => e.code === 'PIP-200-A').status, '점검 필요');
  assert.equal(list.find((e) => e.name === '새 위치').location_path, '장비실 > 벤치 2', '없는 위치는 만들어짐 (시약 일괄등록과 같음)');
  const ev = await t.rpc('list_equipment_events', { p_equipment: p20.id });
  assert.equal(ev[0].detail, '엑셀 일괄등록');
});

test('장비 전용 위치: 재고를 둘 수 없고, 하위는 모두 장비 전용, 재고가 있으면 전환 불가, 장비 엑셀이 만드는 위치는 장비 전용', async () => {
  const t = await setupDb();
  const scopeOf = async (id) => (await t.rpc('bootstrap')).locations.find((l) => l.id === Number(id)).scope;
  const room = await t.loc('실험실');
  const shelf = await t.loc('실험실 > 선반');
  assert.equal(await scopeOf(shelf), 'stock', '보통 보관위치가 기본');
  // 장비 전용 위치는 재고 위치 아래에도, 최상위에도 만들 수 있음
  const bench = Number(await t.rpc('save_location', { p: { name: '실험대 A', parent_id: room, scope: 'equipment' } }));
  const eqRoom = Number(await t.rpc('save_location', { p: { name: '장비실', scope: 'equipment' } }));
  assert.equal(await scopeOf(bench), 'equipment');
  // 그 아래에 만드는 위치는 용도를 보내지 않아도 장비 전용
  const slot = Number(await t.rpc('save_location', { p: { name: '1번 자리', parent_id: bench } }));
  assert.equal(await scopeOf(slot), 'equipment');
  await rejects(t.rpc('save_location', { p: { id: slot, name: '1번 자리', parent_id: bench, scope: 'stock' } }), /장비 전용 위치 "실험실 > 실험대 A" 아래에는 재고 위치를 둘 수 없습니다/);
  await rejects(t.rpc('save_location', { p: { id: shelf, name: '선반', parent_id: eqRoom } }), /아래에는 재고 위치를 둘 수 없습니다/);
  await rejects(t.rpc('save_location', { p: { name: 'x', scope: '아무거나' } }), /용도가 올바르지 않습니다/);

  // 재고는 장비 전용 위치에 둘 수 없음: 입고 · 이동 · 엑셀 모두
  const pid = await t.product({ name: 'Taq', company: 'T', cat_no: 'T1' });
  await rejects(t.rpc('receive', { p: { product_id: pid, qty: 1, location_id: bench } }), /장비 전용 위치라 재고를 둘 수 없습니다/);
  const lot = await t.rpc('receive', { p: { product_id: pid, qty: 3, location_id: shelf } });
  await rejects(t.rpc('move_stock', { p_lot: lot, p_from: shelf, p_to: eqRoom, p_qty: 1 }), /장비 전용 위치라 재고를 둘 수 없습니다/);
  const imp = await t.rpc('import_rows', { rows: [{ _row: 2, category: '시약', name: 'Taq', company: 'T', cat_no: 'T1', unit: '병', qty: 1, location: '장비실' }], p_skip_errors: true });
  assert.equal(imp.ok, 0); assert.match(imp.errors[0].message, /장비 전용 위치/);
  assert.ok(await t.ledgerOk());

  // 재고가 있는 위치(하위 포함)는 장비 전용으로 바꿀 수 없고, 비우면 하위까지 함께 바뀜
  await rejects(t.rpc('save_location', { p: { id: room, name: '실험실', scope: 'equipment' } }), /재고가 있어 장비 전용으로 바꿀 수 없습니다/);
  await t.rpc('consume', { p_lot: lot, p_location: shelf, p_qty: 3 });
  await t.rpc('save_location', { p: { id: room, name: '실험실', scope: 'equipment' } });
  assert.deepEqual([await scopeOf(room), await scopeOf(shelf)], ['equipment', 'equipment']);
  // 되돌리기: 상위부터. 순서 바꾸기처럼 용도를 보내지 않는 저장은 용도를 건드리지 않음
  await t.rpc('save_location', { p: { id: room, name: '실험실', sort_order: 30 } });
  assert.equal(await scopeOf(room), 'equipment');
  await t.rpc('save_location', { p: { id: room, name: '실험실', scope: 'stock' } });
  assert.deepEqual([await scopeOf(room), await scopeOf(shelf)], ['stock', 'equipment'], '하위는 하나씩 되돌림');
  const audit = await t.rpc('list_audit', { p_entity: '보관위치', p_entity_id: String(room) });
  assert.ok(audit.some((a) => /용도: 재고 · 장비 함께 → 장비 전용/.test(a.detail)));

  // 장비는 두 종류의 위치 어디에나 둘 수 있음. 장비 엑셀이 새로 만드는 위치는 장비 전용
  const e1 = await t.rpc('save_equipment', { p: { name: '원심분리기', location_id: bench } });
  await t.rpc('equipment_action', { p_id: e1, p_action: 'move', p: { location_id: room } });
  const res = await t.rpc('import_equipment', { p_rows: [{ _row: 2, name: 'PCR', location: '분석실 > 벤치 2' }, { _row: 3, name: '저울', location: '실험실 > 새 자리' }] });
  assert.equal(res.ok, 2);
  const locs = (await t.rpc('bootstrap')).locations;
  assert.deepEqual(['분석실', '분석실 > 벤치 2', '실험실 > 새 자리'].map((p) => locs.find((l) => l.path === p).scope), ['equipment', 'equipment', 'equipment']);
  // 시약 엑셀이 만드는 위치는 지금처럼 보통 보관위치
  await t.rpc('import_rows', { rows: [{ _row: 2, category: '시약', name: 'Taq', company: 'T', cat_no: 'T1', unit: '병', qty: 1, location: '냉장고 9' }] });
  assert.equal((await t.rpc('bootstrap')).locations.find((l) => l.path === '냉장고 9').scope, 'stock');
});
