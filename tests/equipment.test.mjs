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
  // 가장 최근에 등록한 "머리말 + 숫자" 코드를 이어서 매김 (머리말 표기 · 자릿수 유지, 그 머리말의 가장 큰 번호 다음)
  assert.equal(await t.rpc('next_equipment_code'), 'UGC-PCR-02');
  await t.rpc('save_equipment', { p: { name: 'X', code: 'UGC-0012' } });
  await t.rpc('save_equipment', { p: { name: 'X2', code: 'ugc-0007' } });   // 더 작은 번호를 나중에 넣어도 가장 큰 번호 다음
  assert.equal(await t.rpc('next_equipment_code'), 'ugc-0013');
  const d = await t.rpc('save_equipment', { p: { name: 'Y' } });
  assert.equal((await eq(t, d)).code, 'ugc-0013', '코드를 비우고 저장하면 추천 번호와 같은 값');
  await t.rpc('save_equipment', { p: { name: 'Z', code: 'UGC-9999' } });
  assert.equal(await t.rpc('next_equipment_code'), 'UGC-10000', '자릿수를 넘으면 그대로 늘어남');
  await t.rpc('save_equipment', { p: { name: 'W', code: '창고A' } });   // 숫자로 끝나지 않는 코드는 번호 체계에 영향 없음
  assert.equal(await t.rpc('next_equipment_code'), 'UGC-10000');
  await t.rpc('save_equipment', { p: { name: 'V', code: 'LAB1-EQ05' } });
  assert.equal(await t.rpc('next_equipment_code'), 'LAB1-EQ06', '가장 최근 코드의 머리말을 따름');
  t.as('pending'); await rejects(t.rpc('next_equipment_code'), /승인 대기/); t.as('admin');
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

test('장비 실사: 확인 · 못 찾음(소재 확인 필요 표시) · 반출·수리 중 · 다른 위치에서 발견(옮기기), 두 번 보내도 한 번만, 기록은 불변', async () => {
  const t = await setupDb();
  const lab = await t.loc('실험실'); const bench = await t.loc('실험실 > 실험대'); const other = await t.loc('분석실');
  const mk = (p) => t.rpc('save_equipment', { p }).then(Number);
  const a = await mk({ name: '원심분리기', location_id: bench });
  const b = await mk({ name: '볼텍스', location_id: bench });
  const c = await mk({ name: '피펫', location_id: lab });
  const d = await mk({ name: '저울', location_id: other });        // 다른 위치로 되어 있는데 여기서 발견
  const f = await mk({ name: '히팅블록', location_id: other });
  const g = await mk({ name: '냉장고', linked_location_id: other });   // 연동 장비는 옮기지 않음
  await t.rpc('equipment_action', { p_id: c, p_action: 'out', p: { to: '2층' } });
  await t.rpc('equipment_action', { p_id: f, p_action: 'out', p: { to: '3층' } });

  await rejects(t.rpc('submit_equipment_count', { p: { location_id: lab, items: [], extras: [] } }), /확인한 장비가 없습니다/);
  await rejects(t.rpc('submit_equipment_count', { p: { location_id: lab, items: [{ equipment_id: a, result: '몰라' }] } }), /실사 결과가 올바르지 않습니다/);
  t.as('member');   // 장비 실사는 누구나
  const payload = { location_id: lab, note: '분기 실사', token: 'tok-1',
    items: [{ equipment_id: a, result: 'found' }, { equipment_id: b, result: 'missing', note: '실험대에 없음' }, { equipment_id: c, result: 'away' }],
    extras: [{ equipment_id: d, move: true }, { equipment_id: f, move: true }, { equipment_id: g, move: true }] };
  const id = await t.rpc('submit_equipment_count', { p: payload });
  assert.equal(await t.rpc('submit_equipment_count', { p: payload }), id, '같은 실사를 다시 보내면 같은 기록');
  assert.equal((await t.rpc('list_equipment_counts')).length, 1);

  const list = await t.rpc('list_equipment_counts');
  assert.deepEqual([list[0].location, list[0].found, list[0].missing, list[0].away, list[0].extra, list[0].user_name, list[0].note], ['실험실', 1, 1, 1, 3, '연구원', '분기 실사']);
  const det = await t.rpc('get_equipment_count', { p_id: id });
  assert.deepEqual(det.items.map((i) => [i.name, i.result]), [['볼텍스', '못 찾음'], ['냉장고', '다른 위치에서 발견'], ['저울', '다른 위치에서 발견'], ['히팅블록', '다른 위치에서 발견'], ['피펫', '반출·수리 중'], ['원심분리기', '확인']]);
  assert.equal(det.items[0].place, '실험실 > 실험대'); assert.equal(det.items[0].note, '실험대에 없음');

  // 못 찾은 장비: 표시가 붙고 이력에 남음
  let eb = await eq(t, b);
  assert.equal(eb.check_needed, true); assert.equal(eb.check_note, '실험대에 없음');
  assert.deepEqual(await events(t, b), ['소재 확인 필요', '등록']);
  // 다른 위치에서 발견: 제자리 장비만 이 위치로 옮김. 반출 중 · 연동 장비는 기록만
  assert.equal((await eq(t, d)).location_id, lab);
  assert.deepEqual(await events(t, d), ['이동', '등록']);
  assert.equal((await eq(t, f)).location_id, other); assert.equal((await eq(t, f)).whereabouts, '반출 중');
  assert.equal((await eq(t, g)).location_id, other);
  assert.equal((await eq(t, a)).check_needed, false);

  // 다시 찾음: "소재 확인" 동작, 이동, 다음 실사의 확인 모두 표시를 풂
  await rejects(t.rpc('equipment_action', { p_id: a, p_action: 'found', p: {} }), /소재 확인이 필요한 장비가 아닙니다/);
  await t.rpc('equipment_action', { p_id: b, p_action: 'found', p: { note: '서랍에서 찾음' } });
  assert.equal((await eq(t, b)).check_needed, false);
  await t.rpc('submit_equipment_count', { p: { location_id: bench, token: 'tok-2', items: [{ equipment_id: b, result: 'missing' }, { equipment_id: a, result: 'missing' }] } });
  await t.rpc('equipment_action', { p_id: b, p_action: 'move', p: { location_id: lab } });
  assert.equal((await eq(t, b)).check_needed, false, '이동하면 풀림');
  await t.rpc('submit_equipment_count', { p: { location_id: bench, token: 'tok-3', items: [{ equipment_id: a, result: 'found' }] } });
  assert.equal((await eq(t, a)).check_needed, false, '다음 실사에서 확인되면 풀림');
  assert.deepEqual((await events(t, a)).slice(0, 2), ['소재 확인', '소재 확인 필요']);

  // 위치 미지정 장비 대상 실사, 폐기 장비는 대상 아님
  t.as('admin');
  const n = await mk({ name: '미지정 장비' });
  const z = await t.rpc('submit_equipment_count', { p: { location_id: null, items: [{ equipment_id: n, result: 'found' }] } });
  assert.equal((await t.rpc('get_equipment_count', { p_id: z })).location, '위치 미지정');
  await t.rpc('equipment_action', { p_id: n, p_action: 'dispose', p: {} });
  await rejects(t.rpc('submit_equipment_count', { p: { location_id: null, items: [{ equipment_id: n, result: 'found' }] } }), /폐기된 장비는 실사 대상이 아닙니다/);
  assert.equal((await t.rpc('list_equipment_counts')).length, 4, '오류가 난 실사는 기록되지 않음');

  await rejects(t.db.query(`delete from public.equipment_counts`), /수정하거나 삭제할 수 없습니다/);
  await rejects(t.db.query(`update public.equipment_count_items set result = '확인'`), /수정하거나 삭제할 수 없습니다/);
  t.as('pending');
  await rejects(t.rpc('list_equipment_counts'), /승인 대기/);
  await rejects(t.rpc('submit_equipment_count', { p: { items: [{ equipment_id: a, result: 'found' }] } }), /승인 대기/);
});

test('시리얼 중복: 같은 모델에 같은 시리얼이 이미 있으면 등록 · 수정 · 엑셀 모두 막음 (시리얼을 비운 장비와 다른 모델은 허용)', async () => {
  const t = await setupDb();
  const a = await t.rpc('save_equipment', { p: { name: '피펫 (A1)', model: 'P200', serial_no: 'SN-001' } });
  await rejects(t.rpc('save_equipment', { p: { name: '피펫 (A2)', model: 'p200 ', serial_no: ' sn-001' } }), /시리얼 "sn-001" 은\(는\) 같은 모델의 장비 "피펫 \(A1\) \(EQ-0001\)" 에 이미 등록/);
  const b = await t.rpc('save_equipment', { p: { name: '피펫 (A2)', model: 'P20', serial_no: 'SN-001' } });   // 모델이 다르면 가능
  await t.rpc('save_equipment', { p: { name: '피펫 (A3)', model: 'P200' } });                                 // 시리얼이 없으면 검사하지 않음
  await t.rpc('save_equipment', { p: { name: '피펫 (A4)', model: 'P200' } });
  await t.rpc('save_equipment', { p: { id: a, name: '피펫 (A1)', model: 'P200', serial_no: 'SN-001', owner: '김' } });   // 자기 자신은 문제 아님
  await rejects(t.rpc('save_equipment', { p: { id: b, name: '피펫 (A2)', model: 'P200', serial_no: 'SN-001' } }), /같은 모델의 장비/);
  const res = await t.rpc('import_equipment', { p_rows: [{ _row: 2, name: '피펫', model: 'P200', serial_no: 'SN-001' }, { _row: 3, name: '피펫', model: 'P200', serial_no: 'SN-002' },
    { _row: 4, name: '피펫', model: 'P200', serial_no: 'SN-002' }] });
  assert.equal(res.ok, 1); assert.deepEqual(res.errors.map((x) => x.row), [2, 4], '이미 있는 것과 같은 파일 안에서 겹친 것 모두 빠짐');
});

test('장비 일괄 수정: 보낸 항목만 바꾸고, 위치 · 상태는 이력에 남고, 안 되는 줄은 사유와 함께 돌려주며 나머지는 반영', async () => {
  const t = await setupDb();
  const room = await t.loc('실험실'); const shelf = await t.loc('실험실 > 선반'); const fz = await t.loc('냉동고');
  const mk = (p) => t.rpc('save_equipment', { p }).then(Number);
  const a = await mk({ name: 'A', model: 'M1', maker: 'X', serial_no: 'S1', owner: '김', location_id: room });
  const b = await mk({ name: 'B', model: 'M1', serial_no: 'S2', owner: '김', location_id: room, place_note: '창가' });
  const c = await mk({ name: 'C', owner: '김', location_id: room });
  const linked = await mk({ name: '냉동고', linked_location_id: fz });
  const gone = await mk({ name: '폐기품' });
  await t.rpc('equipment_action', { p_id: c, p_action: 'out', p: { to: '2층' } });
  await t.rpc('equipment_action', { p_id: gone, p_action: 'dispose', p: {} });

  // 담당자를 한꺼번에: 반출 중이어도 정보는 바꿀 수 있음. 같은 값이면 바뀐 것으로 세지 않음
  let res = await t.rpc('update_equipment_bulk', { p_rows: [{ id: a, owner: '이' }, { id: b, owner: '이' }, { id: c, owner: '이' }, { id: linked, owner: '' }, { id: gone, owner: '이' }, { id: 999999, owner: '이' }] });
  assert.equal(res.rows, 6); assert.equal(res.changed, 3);
  assert.deepEqual(res.errors.map((x) => [x.name, x.message]), [['폐기품', '폐기된 장비입니다.'], [null, '장비를 찾을 수 없습니다.']]);
  assert.deepEqual((await t.rpc('list_equipment')).filter((e) => [a, b, c].includes(e.id)).map((e) => e.owner), ['이', '이', '이']);
  const au = await t.rpc('list_audit', { p_entity: '장비', p_entity_id: String(a) });
  assert.match(au[0].detail, /담당자: 김 → 이 \/ \(일괄 수정\)/);
  assert.equal((await eq(t, a)).serial_no, 'S1', '보내지 않은 항목은 그대로');

  // 위치를 한꺼번에: 이동 이력이 남고, 옮길 수 없는 장비(반출 중 · 보관위치 연동)는 사유와 함께 빠짐
  res = await t.rpc('update_equipment_bulk', { p_rows: [a, b, c, linked].map((id) => ({ id, location_id: shelf, place_note: '' })) });
  assert.equal(res.changed, 2);
  assert.deepEqual(res.errors.map((x) => [x.code, x.message.slice(0, 12)]), [['EQ-0003', '반출 중 인 장비입니다'], ['EQ-0004', '보관위치와 연동된 장비']]);
  assert.deepEqual([(await eq(t, a)).location_id, (await eq(t, b)).location_id, (await eq(t, b)).place_note, (await eq(t, c)).location_id], [shelf, shelf, '', room]);
  const ev = await t.rpc('list_equipment_events', { p_equipment: b });
  assert.deepEqual([ev[0].type, ev[0].from_path, ev[0].to_path, ev[0].detail], ['이동', '실험실 · 창가', '실험실 > 선반', '일괄 수정']);
  // 세부 위치만 보내면 보관위치는 그대로
  await t.rpc('update_equipment_bulk', { p_rows: [{ id: a, place_note: '2단' }] });
  assert.deepEqual([(await eq(t, a)).location_id, (await eq(t, a)).place_note], [shelf, '2단']);

  // 상태를 한꺼번에: 폐기는 여기서 못 함
  res = await t.rpc('update_equipment_bulk', { p_rows: [{ id: a, status: '점검 필요' }, { id: b, status: '정상' }, { id: c, status: '폐기' }] });
  assert.equal(res.changed, 1); assert.match(res.errors[0].message, /쓸 수 없습니다/);
  assert.equal((await eq(t, a)).status, '점검 필요');
  assert.equal((await events(t, a))[0], '상태 변경');

  // 칸에서 고치기: 여러 항목을 한 줄에. 장비명은 비울 수 없고, 같은 모델의 같은 시리얼은 막음. 한 줄 안에서는 전부 되거나 전부 안 됨
  res = await t.rpc('update_equipment_bulk', { p_rows: [{ id: a, name: 'A2', model: 'M2', note: '메모' }, { id: b, name: ' ' }, { id: b, serial_no: 'S1', model: 'M2', location_id: room }] });
  assert.equal(res.changed, 1);
  assert.deepEqual(res.errors.map((x) => x.message.slice(0, 10)), ['장비명은 비울 수 ', '시리얼 "S1" 은']);
  assert.deepEqual([(await eq(t, a)).name, (await eq(t, a)).model, (await eq(t, a)).note], ['A2', 'M2', '메모']);
  assert.deepEqual([(await eq(t, b)).name, (await eq(t, b)).serial_no, (await eq(t, b)).location_id], ['B', 'S2', shelf], '오류가 난 줄은 위치까지 포함해 아무것도 바뀌지 않음');

  // 권한: 일반 사용자는 위치 · 상태만. 승인 대기는 불가
  t.as('member');
  res = await t.rpc('update_equipment_bulk', { p_rows: [{ id: a, owner: '박' }, { id: b, location_id: room, status: '고장' }, { id: a, owner: '이', status: '정상' }] });
  assert.equal(res.changed, 2);
  assert.deepEqual(res.errors.map((x) => x.message.slice(0, 5)), ['장비 정보']);
  assert.deepEqual([(await eq(t, b)).location_id, (await eq(t, b)).status, (await eq(t, a)).status, (await eq(t, a)).owner], [room, '고장', '정상', '이'], '값이 그대로인 정보 항목은 권한 검사에 걸리지 않음');
  t.as('pending');
  await rejects(t.rpc('update_equipment_bulk', { p_rows: [{ id: a, status: '고장' }] }), /승인 대기/);
});
