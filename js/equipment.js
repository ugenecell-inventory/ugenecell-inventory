// 장비: 공통 목록 값, 상세 창, 이동·반출·반입·수리·폐기 창, 등록 양식, QR 스캔
// 장비는 재고와 달리 수량이 없고 한 대가 한 줄이다. QR 라벨에 담긴 값 = 장비의 code (라벨은 외부 라벨기로 따로 만든다).
import { store, esc, fmtDate, fmtDateTime, modal, toast, confirmBox, options, locationOptions, locationIcon } from './ui.js';
import { icon } from './icons.js';
import { scanWithCamera } from './scanner.js';

export const EQ_SCHEMA = 7;   // 장비 기능이 들어간 DB 버전. 그보다 이전 DB 에서는 안내만 보여 줌
// DB 의 _equipment_statuses 와 같은 목록 (tests/equipment.test.mjs 가 확인)
export const EQ_STATUSES = ['정상', '점검 필요', '고장', '폐기'];
export const EQ_USABLE = EQ_STATUSES.filter((s) => s !== '폐기');   // 사람이 직접 고를 수 있는 상태 (폐기는 따로)
export const EQ_WHERE = ['제자리', '반출 중', '수리 의뢰 중'];
const STATUS_CLS = { 정상: 'green', '점검 필요': 'orange', 고장: 'red', 폐기: 'gray' };
const WHERE_CLS = { '반출 중': 'blue', '수리 의뢰 중': 'purple' };
export const EVENT_CLS = { 등록: 'green', 이동: 'gray', 반출: 'blue', 반입: 'blue', '수리 의뢰': 'purple', '수리 완료': 'purple', '상태 변경': 'orange', 폐기: 'red', '소재 확인 필요': 'red', '소재 확인': 'green' };
// 장비 실사에서 못 찾아 "소재 확인 필요" 표시가 붙은 장비
export const eqCheckBadge = (e) => (e.check_needed ? `<span class="badge red" title="장비 실사에서 찾지 못했습니다${e.check_note ? ` · ${esc(e.check_note)}` : ''}">소재 확인 필요</span>` : '');

export const equipmentReady = () => (store.schemaVersion ?? 0) >= EQ_SCHEMA;
const isAdmin = () => store.me?.role === 'admin';

export const eqStatusBadge = (s) => `<span class="badge ${STATUS_CLS[s] || 'gray'}">${esc(s)}</span>`;
// 소재: 제자리는 표시하지 않고, 반출·수리 중일 때만 어디로 갔는지와 예정일을 보여 줌
export function eqWhereBadge(e, { detail = true } = {}) {
  if (e.whereabouts === '제자리') return '';
  const due = e.out_due ? ` · ${e.overdue ? '예정일 지남 ' : '~'}${esc(fmtDate(e.out_due))}` : '';
  return `<span class="badge ${e.overdue ? 'red' : WHERE_CLS[e.whereabouts] || 'gray'}">${esc(e.whereabouts)}</span>${detail ? ` <span class="small ${e.overdue ? 'low' : 'muted'}">${esc(e.out_to)}${due}</span>` : ''}`;
}
// 위치 표시: 보관위치 경로 + 세부 위치. 없으면 "위치 미지정"
export function eqPlace(e, { ico = true } = {}) {
  if (!e.location_id && !e.place_note) return '<span class="badge gray">위치 미지정</span>';
  const path = e.location_id ? `${ico ? locationIcon(e.location_id, { size: 14, inherit: true }) : ''}<span>${esc(e.location_path)}${e.place_note ? ` <span class="muted">· ${esc(e.place_note)}</span>` : ''}</span>` : `<span class="muted">${esc(e.place_note)}</span>`;
  return `<span class="loc-cell">${path}</span>${e.linked_location_id ? ' <span class="badge blue" title="이 장비가 곧 이 보관위치입니다">보관위치 연동</span>' : ''}`;
}
export const eqModel = (e) => [e.model, e.maker].filter(Boolean).join(' · ');

// ---------- 목록 화면의 판단 (화면 없이 테스트할 수 있게 분리) ----------
// filter: { q, status, where, loc, disposed } · loc: '' 전체 / 'none' 미지정 / Set(보관위치 id)
export function filterEquipment(list, f = {}) {
  const terms = String(f.q || '').toLowerCase().split(' ').filter(Boolean);
  return list.filter((e) =>
    (f.status ? e.status === f.status : f.disposed || e.status !== '폐기') &&
    (!f.where || (f.where === 'overdue' ? e.overdue : f.where === 'check' ? e.check_needed : e.whereabouts === f.where)) &&
    (!f.loc || (f.loc === 'none' ? !e.location_id : f.loc.has(e.location_id))) &&
    terms.every((t) => [e.code, e.name, e.model, e.maker, e.serial_no, e.owner, e.location_path, e.place_note, e.out_to, e.note, e.gtin].some((v) => String(v || '').toLowerCase().includes(t))));
}
// 장비명 끝의 내부 구분 표시를 뗀 이름: "원심분리기 (A12)" · "원심분리기 [2호]" · "원심분리기 #3" → "원심분리기"
export function baseName(name) {
  const OPEN = { ')': '(', ']': '[', '）': '（' };
  let s = String(name || '').trim();
  for (let i = 0; i < 3; i++) {
    const open = OPEN[s.slice(-1)];
    const at = open ? s.lastIndexOf(open) : (s.match(/#[ ]*[0-9A-Za-z-]+$/)?.index ?? -1);
    if (!(at > 0)) break;   // 표시가 없거나, 떼면 이름이 남지 않음
    s = s.slice(0, at).trim();
  }
  return s;
}
// by: 'model' = 모델 + 제조사가 같은 것끼리 (장비명은 "원심분리기 (A12)"처럼 내부 구분을 붙이는 경우가 있어 기준에서 뺌).
//               모델을 적지 않은 장비는 구분 표시를 뗀 장비명으로 묶음. 대수가 많은 묶음부터
//     'location' = 보관위치별
export function groupEquipment(list, by) {
  const SEP = String.fromCharCode(1);
  const norm = (v) => String(v || '').trim().toLowerCase();
  const groups = new Map();
  for (const e of list) {
    const model = String(e.model || '').trim(), maker = String(e.maker || '').trim();
    const key = by !== 'model' ? String(e.location_id ?? '') : model ? ['m', norm(model), norm(maker)].join(SEP) : ['n', norm(baseName(e.name))].join(SEP);
    if (!groups.has(key)) {
      groups.set(key, by === 'model' ? { key, label: model || baseName(e.name), model, maker, noModel: !model, sub: '', names: [], items: [] }
        : { key, label: e.location_path || '위치 미지정', sub: '', location_id: e.location_id, items: [] });
    }
    groups.get(key).items.push(e);
  }
  if (by === 'model') {
    for (const g of groups.values()) {
      g.names = [...new Set(g.items.map((e) => String(e.name || '').trim()))];
      const names = `${g.names.slice(0, 3).join(', ')}${g.names.length > 3 ? ` 외 ${g.names.length - 3}` : ''}`;
      g.sub = g.noModel ? (g.names.length > 1 || g.names[0] !== g.label ? `모델 미입력 · ${names}` : '모델 미입력') : [g.maker, names].filter(Boolean).join(' · ');
    }
  }
  return [...groups.values()].sort((x, y) => (by === 'location' ? (!x.location_id) - (!y.location_id) || x.label.localeCompare(y.label, 'ko') : y.items.length - x.items.length || x.label.localeCompare(y.label, 'ko')));
}
export function equipmentCounts(list) {
  const live = list.filter((e) => e.status !== '폐기');
  return { total: live.length, out: live.filter((e) => e.whereabouts === '반출 중').length, repair: live.filter((e) => e.whereabouts === '수리 의뢰 중').length,
    overdue: live.filter((e) => e.overdue).length, check: live.filter((e) => e.check_needed).length, noLoc: live.filter((e) => !e.location_id).length, broken: live.filter((e) => e.status !== '정상').length };
}
// 보관위치별 장비 대수 (폐기 제외). 재고 현황의 위치 나무에서 씀
export function equipmentByLocation(list, { disposed = false } = {}) {
  const m = new Map();
  for (const e of list) if ((disposed || e.status !== '폐기') && e.location_id) m.set(e.location_id, (m.get(e.location_id) || 0) + 1);
  return m;
}
// 이동할 수 없는 장비면 그 이유 (이동할 수 있으면 ''). DB 의 equipment_action('move') 와 같은 조건
export function moveBlocked(e) {
  if (e.status === '폐기') return '폐기된 장비는 이동할 수 없습니다.';
  if (e.whereabouts !== '제자리') return `${e.whereabouts}인 장비입니다. 먼저 ${e.whereabouts === '반출 중' ? '반입' : '수리 완료'} 처리하세요.`;
  if (e.linked_location_id) return '보관위치와 연동된 장비입니다. 위치는 관리 > 보관위치에서 그 보관위치를 옮기세요.';
  return '';
}

// ---------- 일괄 수정 ----------
// 목록의 칸에서 바로 고칠 수 있는 항목 (코드 · 상태 · 보관위치는 칸에서 고치지 않음)
export const BULK_INLINE = { name: '장비명', model: '모델', maker: '제조사', serial_no: '시리얼', owner: '담당자', place_note: '세부 위치' };
// 여러 대를 골라 같은 값으로 바꿀 수 있는 항목. admin: 관리자만
export const BULK_SET = [['owner', '담당자', true], ['location', '보관위치', false], ['status', '상태', false], ['model', '모델', true], ['maker', '제조사', true]];
// 칸에서 고친 내용(edits: Map(장비 id → { 항목: 새 값 })) → 실제로 달라진 항목만 담은 줄 목록
export function bulkEditRows(edits, byId) {
  const out = [];
  for (const [id, fields] of edits) {
    const e = byId.get(Number(id)); if (!e) continue;
    const row = { id: e.id };
    for (const f of Object.keys(BULK_INLINE)) {
      if (!(f in fields)) continue;
      const v = String(fields[f] ?? '').trim();
      if (v !== String(e[f] ?? '').trim()) row[f] = v;
    }
    if (Object.keys(row).length > 1) out.push(row);
  }
  return out;
}
// 고른 장비들에 같은 값 넣기. location 의 value: { location_id, place_note } (위치를 옮기면 세부 위치는 새로 적은 값으로 바뀜)
export function bulkSetRows(ids, field, value) {
  return [...ids].map((id) => (field === 'location'
    ? { id: Number(id), location_id: value?.location_id ? Number(value.location_id) : null, place_note: String(value?.place_note ?? '').trim() }
    : { id: Number(id), [field]: String(value ?? '').trim() }));
}
// 일괄 수정 결과를 사람이 읽는 말로
export function bulkResultText(res) {
  const failed = res.errors?.length || 0, same = res.rows - res.changed - failed;
  return `${res.changed}대를 바꿨습니다.${same > 0 ? ` ${same}대는 이미 같은 값이라 그대로입니다.` : ''}${failed ? ` ${failed}대는 바꾸지 못했습니다.` : ''}`;
}

// 메뉴의 장비 배지: 반입 예정일이 지난 장비 수
export async function refreshEquipmentBadge(list) {
  const el = document.getElementById('eq-badge'); if (!el) return;
  if (!equipmentReady()) { el.hidden = true; return; }
  try {
    list ??= await store.api.rpc('list_equipment');
    const n = equipmentCounts(list).overdue;
    el.textContent = n; el.hidden = n === 0;
  } catch { el.hidden = true; }
}

// ---------- 등록 · 정보 수정 (관리자) ----------
// 코드 칸에 넣은 값의 문제 (없으면 ''). DB 의 _equipment_code 와 같은 규칙: 저장을 누르기 전에, 입력하는 동안 미리 알려 주는 용도
export function codeProblem(code, { equipment = [], products = [], selfId = null } = {}) {
  const c = String(code ?? '').trim();
  if (!c) return '';
  if (c.length > 64) return '코드는 64자까지입니다.';
  if (/^[0-9]{8}$|^[0-9]{12,14}$|^[(]?01[)]?[0-9]{14}/.test(c)) return '제품 바코드(GTIN) 형식이라 장비 코드로 쓸 수 없습니다. 글자를 섞은 값으로 정하세요.';
  const lc = c.toLowerCase();
  const p = products.find((x) => String(x.cat_no || '').toLowerCase() === lc);
  if (p) return `제품 "${p.name}"의 Cat#와 같아 스캔할 때 구분되지 않습니다. 다른 값으로 정하세요.`;
  const e = equipment.find((x) => x.id !== selfId && String(x.code).toLowerCase() === lc);
  if (e) return `이미 장비 "${e.name}"${e.location_path ? ` (${e.location_path})` : ''}에 지정된 코드입니다.`;
  return '';
}

const codeField = (value, { hint }) => `
  <label><span>코드 <small class="muted">(QR 라벨의 값)</small></span>
    <div class="row"><input name="code" value="${esc(value || '')}" maxlength="64" autocapitalize="characters" spellcheck="false" placeholder="${hint}">
      <button type="button" class="btn icon-only" data-code-scan title="라벨의 QR 을 찍어 값 넣기">${icon('camera', 18)}</button></div>
    <div class="code-hint small muted" data-code-hint aria-live="polite"></div></label>`;
// 코드 칸: 새 장비면 다음 번호를 미리 채우고, 입력하는 동안 겹치는 코드인지 알려 줌. 돌려주는 함수는 지금 값의 문제('' = 없음)
function bindCodeField(root, e) {
  const input = root.querySelector('[name=code]'), hint = root.querySelector('[data-code-hint]');
  let known = null, suggested = '';
  const problem = () => (known ? codeProblem(input.value, { ...known, selfId: e.id ?? null }) : '');
  const check = () => {
    const v = input.value.trim(), msg = problem();
    hint.textContent = msg || (!known ? '' : !v ? (e.id ? '' : '비워 두면 다음 번호가 자동으로 붙습니다.')
      : v === suggested ? '다음 번호를 넣어 두었습니다 (지금 쓰는 번호 중 가장 큰 것 다음). 바꿔도 됩니다.'
      : e.id && v.toLowerCase() === String(e.code).toLowerCase() ? '' : '사용할 수 있는 코드입니다.');
    hint.className = `code-hint small ${msg ? 'low' : 'muted'}`;
  };
  input.addEventListener('input', check);
  Promise.all([store.api.rpc('list_equipment'), store.api.rpc('list_products')])
    .then(([equipment, products]) => { known = { equipment, products }; check(); }, () => {});   // 못 불러와도 저장할 때 DB 가 검사함
  if (!e.id && !e.code) {
    store.api.rpc('next_equipment_code').then((c) => { if (c && root.isConnected && !input.value.trim()) { suggested = c; input.value = c; check(); } }, () => {});   // 이전 DB 면 추천 없이 빈칸
  }
  root.querySelector('[data-code-scan]')?.addEventListener('click', async () => {
    const raw = await scanEquipmentLabel(); if (!raw) return;
    input.value = raw; check();
    toast(`라벨 값 ${raw} 을(를) 넣었습니다.`);
  });
  return problem;
}

export function openEquipmentForm(e = {}) {
  const away = e.id && e.whereabouts !== '제자리';
  let codeIssue = () => '';
  return modal({
    title: e.id ? '장비 정보 수정' : '새 장비 등록', submitLabel: '저장', wide: true,
    body: `
      <div class="grid2">
        <label>장비명 *<input name="name" required value="${esc(e.name || '')}" placeholder="예: 원심분리기, 피펫 P200"></label>
        ${codeField(e.code, { hint: e.id ? '' : '비워 두면 다음 번호 자동' })}
        <label>모델<input name="model" value="${esc(e.model || '')}"></label>
        <label>제조사<input name="maker" value="${esc(e.maker || '')}"></label>
        <label>시리얼 번호<input name="serial_no" value="${esc(e.serial_no || '')}"></label>
        <label>담당자<input name="owner" value="${esc(e.owner || '')}"></label>
        <label><span>보관위치 <small class="muted">(모르면 비워 둠)</small></span><select name="location_id" ${away ? 'disabled' : ''}>${locationOptions(e.linked_location_id ? '' : e.location_id, { blank: '위치 미지정' })}</select></label>
        <label><span>세부 위치 <small class="muted">(글로 적기)</small></span><input name="place_note" value="${esc(e.place_note || '')}" maxlength="200" placeholder="예: 창가 쪽 실험대 왼편"></label>
        <label><span>보관위치와 연동 <small class="muted">(냉장고처럼 이 장비가 곧 보관위치일 때)</small></span><select name="linked_location_id" ${away ? 'disabled' : ''}>${locationOptions(e.linked_location_id, { blank: '연동 안 함' })}</select></label>
        ${e.id ? '' : `<label>처음 상태<select name="status">${options(EQ_USABLE, '정상')}</select></label>`}
        <label>도입일<input name="acquired_on" type="date" value="${esc(String(e.acquired_on || '').slice(0, 10))}"></label>
        <label><span>GTIN <small class="muted">(참고용 · 모르면 비워 둠)</small></span><input name="gtin" value="${esc(e.gtin || '')}" inputmode="numeric"></label>
      </div>
      <label>메모<input name="note" value="${esc(e.note || '')}" maxlength="500"></label>
      <p class="hint">코드는 장비에 붙이는 QR 라벨에 담긴 값입니다. 새 장비에는 <b>지금 쓰는 번호 다음 번호</b>가 미리 들어갑니다(예: UGC-0012 다음은 UGC-0013). 라벨을 먼저 만들었으면 카메라 버튼으로 찍어 넣으세요. 겹치는 코드는 입력하는 동안 바로 알려 줍니다.
        ${away ? `<br><b>${esc(e.whereabouts)}</b>인 장비라 위치는 반입(수리 완료) 처리할 때 정합니다.` : '보관위치와 연동하면 위치는 그 보관위치로 정해집니다.'}</p>`,
    onOpen: (dlg) => {
      codeIssue = bindCodeField(dlg, e);
      const loc = dlg.querySelector('[name=location_id]'), link = dlg.querySelector('[name=linked_location_id]');
      const sync = () => { if (!away) loc.disabled = !!link.value; };
      link.addEventListener('change', sync); sync();
    },
    onSubmit: (f, d) => {
      const issue = codeIssue();
      if (issue) throw new Error(`코드 "${d.code.trim()}": ${issue}`);
      return store.api.rpc('save_equipment', { p: {
      ...(e.id ? { id: e.id } : { status: d.status }),
      code: d.code.trim(), name: d.name.trim(), model: d.model, maker: d.maker, serial_no: d.serial_no, owner: d.owner, gtin: d.gtin,
      // 꺼 둔 칸(연동 중 · 반출 중)은 폼이 값을 보내지 않으므로 기존 값을 그대로 보냄
      location_id: away ? e.location_id : d.location_id || null, linked_location_id: away ? e.linked_location_id : d.linked_location_id || null,
      place_note: d.place_note, acquired_on: d.acquired_on, note: d.note } });
    },
  });
}

// ---------- 동작 창: 바뀐 장비를 돌려줌 (취소하면 undefined) ----------
const act = (e, action, p) => store.api.rpc('equipment_action', { p_id: e.id, p_action: action, p });
const head = (e) => `<p><b>${esc(e.name)}</b> <span class="muted">${esc(e.code)}${eqModel(e) ? ` · ${esc(eqModel(e))}` : ''}</span><br><span class="small">현재 위치: ${eqPlace(e, { ico: false })}</span></p>`;
const placeFields = (e, { linked = false } = {}) => (linked ? '' : `
  <label><span>보관위치 <small class="muted">(모르면 위치 미지정)</small></span><select name="location_id">${locationOptions(e.location_id, { blank: '위치 미지정' })}</select></label>
  <label><span>세부 위치 <small class="muted">(선택)</small></span><input name="place_note" value="${esc(e.place_note || '')}" maxlength="200" placeholder="예: 창가 쪽 실험대 왼편"></label>`);
const noteField = (label = '메모', ph = '') => `<label><span>${label} <small class="muted">(선택)</small></span><input name="note" maxlength="300" placeholder="${ph}"></label>`;
const dueField = '<label><span>반입 예정일 <small class="muted">(선택 · 지나면 장비 메뉴에 표시)</small></span><input name="due" type="date"></label>';

export const EQ_ACTIONS = {
  move: (e, to) => modal({ title: '장비 이동', submitLabel: '이동',
    body: `${head(e)}${placeFields(to === undefined ? e : { location_id: to, place_note: '' })}${noteField('사유')}`,
    onSubmit: (f, d) => act(e, 'move', { location_id: d.location_id || null, place_note: d.place_note, note: d.note }) }),
  out: (e) => modal({ title: '장비 반출', submitLabel: '반출',
    body: `${head(e)}<label>반출처 * <input name="to" required maxlength="200" placeholder="어디로, 누구에게 (예: 2층 분석실 김OO)"></label>${dueField}${noteField('사유')}`,
    onSubmit: (f, d) => act(e, 'out', { to: d.to, due: d.due, note: d.note }) }),
  in: (e) => modal({ title: '장비 반입', submitLabel: '반입',
    body: `${head(e)}<p class="small muted">반출처: ${esc(e.out_to)}${e.out_due ? ` · 예정일 ${esc(fmtDate(e.out_due))}` : ''}</p>
      <p class="hint">돌아온 자리가 원래와 다르면 바꿔 주세요.</p>${placeFields(e, { linked: !!e.linked_location_id })}${noteField()}`,
    onSubmit: (f, d) => act(e, 'in', { ...(e.linked_location_id ? {} : { location_id: d.location_id || null, place_note: d.place_note }), note: d.note }) }),
  repair_out: (e) => modal({ title: '수리 의뢰', submitLabel: '수리 의뢰',
    body: `${head(e)}<label>수리처 * <input name="to" required maxlength="200" placeholder="예: 제조사 AS, OO 서비스"></label>
      <label>상태<select name="status">${options(EQ_USABLE, e.status === '정상' ? '고장' : e.status)}</select></label>${dueField}${noteField('증상', '예: 전원이 켜지지 않음')}`,
    onSubmit: (f, d) => act(e, 'repair_out', { to: d.to, status: d.status, due: d.due, note: d.note }) }),
  repair_in: (e) => modal({ title: '수리 완료', submitLabel: '수리 완료',
    body: `${head(e)}<p class="small muted">수리처: ${esc(e.out_to)}</p>
      <label>돌아온 뒤 상태<select name="status">${options(EQ_USABLE, '정상')}</select></label>${placeFields(e, { linked: !!e.linked_location_id })}${noteField('수리 내용')}`,
    onSubmit: (f, d) => act(e, 'repair_in', { status: d.status, ...(e.linked_location_id ? {} : { location_id: d.location_id || null, place_note: d.place_note }), note: d.note }) }),
  status: (e) => modal({ title: '상태 변경', submitLabel: '변경',
    body: `${head(e)}<label>새 상태<select name="status">${options(EQ_USABLE.filter((s) => s !== e.status))}</select></label>${noteField('사유')}`,
    onSubmit: (f, d) => act(e, 'status', { status: d.status, note: d.note }) }),
  dispose: (e) => modal({ title: '장비 폐기', submitLabel: '폐기', danger: true,
    body: `${head(e)}<p>폐기하면 목록에서 빠지고(“폐기 포함”을 켜면 보임) 이동·반출을 할 수 없습니다. 이력은 남고, 관리자가 폐기 취소할 수 있습니다.
      ${e.linked_location_id ? '<br><b>보관위치 연동이 풀립니다.</b> 보관위치와 그 안의 재고는 그대로입니다.' : ''}</p>${noteField('사유')}`,
    onSubmit: (f, d) => act(e, 'dispose', { note: d.note }) }),
  found: (e) => modal({ title: '소재 확인됨', submitLabel: '확인됨',
    body: `${head(e)}<p>장비 실사에서 찾지 못했던 장비입니다${e.check_note ? ` (${esc(e.check_note)})` : ''}. 지금 자리에 있는 것을 확인했으면 표시를 풉니다. 자리가 바뀌었으면 이 창 대신 <b>이동</b>을 쓰세요.</p>${noteField('메모', '예: 서랍 안에서 찾음')}`,
    onSubmit: (f, d) => act(e, 'found', { note: d.note }) }),
  restore: async (e) => ((await confirmBox('폐기 취소', `<b>${esc(e.name)}</b> (${esc(e.code)}) 을(를) 다시 “정상” 상태로 되돌릴까요?`, { label: '폐기 취소' })) ? act(e, 'restore', {}) : undefined),
  edit: async (e) => ((await openEquipmentForm(e)) ? (await store.api.rpc('list_equipment')).find((x) => x.id === e.id) : undefined),
};
// 지금 상태에서 할 수 있는 동작: [키, 버튼 글자]
export function availableActions(e, admin = isAdmin()) {
  const a = [];
  if (e.status === '폐기') { if (admin) a.push(['restore', '폐기 취소']); }
  else if (e.whereabouts === '반출 중') a.push(['in', '반입']);
  else if (e.whereabouts === '수리 의뢰 중') a.push(['repair_in', '수리 완료']);
  else { if (e.check_needed) a.push(['found', '소재 확인됨']); if (!moveBlocked(e)) a.push(['move', '이동']); a.push(['out', '반출'], ['repair_out', '수리 의뢰'], ['status', '상태 변경']); }
  if (admin) { a.push(['edit', '정보 수정']); if (e.status !== '폐기') a.push(['dispose', '폐기']); }
  return a;
}

// ---------- 상세 창 ----------
// 동작을 하면 바뀐 내용으로 다시 열어 결과를 바로 보여 줌. 하나라도 바뀌었으면 true
export async function showEquipment(e) {
  let changed = false;
  for (let cur = e; cur;) {
    const next = await detail(cur);
    if (!next) break;
    changed = true; cur = next;
  }
  if (changed) refreshEquipmentBadge();
  return changed;
}
async function detail(e) {
  const [events, audits] = await Promise.all([
    store.api.rpc('list_equipment_events', { p_equipment: e.id, p_limit: 200 }),
    store.api.rpc('list_audit', { p_entity: '장비', p_entity_id: String(e.id), p_limit: 200 }).then((a) => a.filter((x) => x.action !== '등록'), () => []),
  ]);
  let result;
  const info = [['모델', e.model], ['제조사', e.maker], ['시리얼', e.serial_no], ['담당자', e.owner], ['도입일', e.acquired_on ? fmtDate(e.acquired_on) : ''], ['GTIN', e.gtin]].filter(([, v]) => v);
  await modal({
    title: e.name, wide: true, cancelLabel: '닫기',
    body: `
      <div class="summary">
        <span class="eq-code">${icon('qr', 15)} ${esc(e.code)}</span> ${eqStatusBadge(e.status)} ${eqWhereBadge(e)} ${eqCheckBadge(e)}<br>
        위치: ${eqPlace(e)}
        ${info.length ? `<br>${info.map(([k, v]) => `${k} <b>${esc(v)}</b>`).join(' · ')}` : ''}
        ${e.note ? `<div class="muted">메모: ${esc(e.note)}</div>` : ''}
        ${e.overdue ? '<div class="low">반입 예정일이 지났습니다. 돌아왔으면 반입(수리 완료) 처리하세요.</div>' : ''}
      </div>
      <div class="row eq-actions">${availableActions(e).map(([k, label]) => `<button type="button" class="btn sm ${k === 'in' || k === 'repair_in' ? 'primary' : ''}" data-eq-act="${k}">${label}</button>`).join('')}
        ${e.linked_location_id ? `<a class="btn sm" href="#/stock?loc=${e.linked_location_id}">이 보관위치의 재고 보기</a>` : ''}</div>
      <h4>이력</h4>
      <ul class="timeline">${events.length ? events.map((v) => `<li><span class="dot ${EVENT_CLS[v.type] || 'gray'}"></span><div class="grow">
          <span class="badge ${EVENT_CLS[v.type] || 'gray'}">${esc(v.type)}</span> ${[v.from_path, v.to_path].some(Boolean) ? `${esc(v.from_path)}${v.from_path && v.to_path ? ' → ' : ''}${esc(v.to_path)}` : ''}
          ${v.detail ? `<div class="small">${esc(v.detail)}</div>` : ''}
          <div class="muted small">${fmtDateTime(v.created_at)} · ${esc(v.user_name || '-')}</div></div></li>`).join('') : '<li class="muted">이력 없음</li>'}</ul>
      ${audits.length ? `<details class="audit-box"><summary>정보 수정 이력 (${audits.length}건)</summary><ul class="timeline audit">${audits.map((a) => `<li><span class="dot gray"></span><div class="grow"><b>${esc(a.action)}</b>
          ${a.detail ? `<div class="audit-detail">${esc(a.detail).replaceAll(' / ', '<br>')}</div>` : ''}<div class="muted small">${fmtDateTime(a.created_at)} · ${esc(a.user_name || '-')}</div></div></li>`).join('')}</ul></details>` : ''}`,
    onOpen: (dlg) => {
      dlg.querySelector('.eq-actions').addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-eq-act]'); if (!b) return;
        const r = await EQ_ACTIONS[b.dataset.eqAct](e);
        if (r) { result = r; dlg.close(); }
      });
    },
  });
  return result;
}

// ---------- QR 스캔 ----------
// 라벨의 QR 을 찍어 그 값(앞뒤 빈칸 제거)을 돌려줌
export async function scanEquipmentLabel() {
  const raw = await scanWithCamera({ title: '장비 QR 스캔', hint: '장비에 붙인 QR 라벨을 네모 안에 맞춰 주세요.' });
  return raw ? String(raw).trim() : '';
}
// 찍은 값(또는 직접 넣은 값)의 장비를 엶. 등록되지 않은 값이면 관리자는 새로 등록하거나 기존 장비에 연결. 바뀐 것이 있으면 true
export async function openByCode(code) {
  code = String(code || '').trim();
  if (!code) return false;
  const e = await store.api.rpc('find_equipment', { p_code: code });
  if (e) return showEquipment(e);
  if (!isAdmin()) { toast(`등록되지 않은 장비 코드입니다: ${code}. 관리자에게 등록을 요청하세요.`, 'error'); return false; }
  const list = (await store.api.rpc('list_equipment')).filter((x) => x.status !== '폐기');
  const how = await modal({ title: '등록되지 않은 라벨', submitLabel: '다음',
    body: `<p>라벨 값 <b>${esc(code)}</b> 은(는) 아직 어느 장비에도 지정되지 않았습니다.</p>
      <div class="choice">
        <label class="radio"><input type="radio" name="how" value="new" checked> <span><b>새 장비로 등록</b><br><small class="muted">이 값을 코드로 넣어 둡니다</small></span></label>
        <label class="radio"><input type="radio" name="how" value="link" ${list.length ? '' : 'disabled'}> <span><b>등록된 장비에 연결</b><br><small class="muted">그 장비의 코드를 이 값으로 바꿉니다</small></span></label>
      </div>
      <label><span>연결할 장비 <small class="muted">(“등록된 장비에 연결”일 때)</small></span><select name="target"><option value="">고르세요</option>${list.map((x) => `<option value="${x.id}">${esc(x.name)}${eqModel(x) ? ` · ${esc(eqModel(x))}` : ''} — ${esc(x.code)}${x.location_path ? ` · ${esc(x.location_path)}` : ''}</option>`).join('')}</select></label>`,
    onSubmit: async (f, d) => {
      if (d.how === 'new') return 'new';
      const t = list.find((x) => String(x.id) === d.target);
      if (!t) throw new Error('연결할 장비를 고르세요.');
      // 코드만 바꿈: 나머지 값은 그대로 보냄
      await store.api.rpc('save_equipment', { p: { id: t.id, code, name: t.name, model: t.model, maker: t.maker, serial_no: t.serial_no, owner: t.owner, gtin: t.gtin,
        location_id: t.location_id, linked_location_id: t.linked_location_id, place_note: t.place_note, acquired_on: t.acquired_on || '', note: t.note } });
      toast(`${t.name} 의 코드를 ${t.code} → ${code} (으)로 바꿨습니다.`);
      return 'linked';
    } });
  if (how === 'new') return !!(await openEquipmentForm({ code }));
  return how === 'linked';
}
export async function scanEquipment() {
  const code = await scanEquipmentLabel();
  return code ? openByCode(code) : false;
}
