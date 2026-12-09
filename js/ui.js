// 공통 UI 도우미
import { icon } from './icons.js';
export const store = {
  api: null, me: null, locations: [], settings: {}, alertCount: 0, categories: [],
};

export const STATUSES = ['미개봉', '개봉(사용중)', '소분', '보류', '폐기대기'];
// 예전 이름 '개봉' · '사용중' (예전 엑셀 양식 등) → '개봉(사용중)'. DB 의 _norm_status 와 같은 규칙
export const normStatus = (s) => (['개봉', '사용중', '개봉(사용중)', '개봉/사용중'].includes(String(s ?? '').replace(/ /g, '')) ? '개봉(사용중)' : String(s ?? '').trim());
export const TX_TYPES = ['입고', '출고', '이동', '소분', '상태변경', '실사조정', '폐기'];

export function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function fmtQty(n) {
  const x = Number(n);
  if (!isFinite(x)) return '';
  return (Math.round(x * 1000) / 1000).toLocaleString('ko-KR', { maximumFractionDigits: 3 });
}
// 날짜만 있는 값(유효기간 등)은 그대로, 시각이 있는 값(DB 의 UTC 시각)은 이 컴퓨터 시간대(한국) 날짜로
export function fmtDate(d) {
  if (!d) return '';
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const t = d instanceof Date ? d : new Date(s);
  if (isNaN(t)) return s.slice(0, 10);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}
// 재고: 사용 가능(만료·보류·폐기대기 제외) 기준. 총량과 다르면 함께 표시, 주문중 남은 수량은 '입고 예정'
export const availableOf = (p) => Number(p.available ?? p.total ?? 0);
export const isLowStock = (p) => p.min_stock > 0 && availableOf(p) <= Number(p.min_stock);
// 표 안의 "수량 단위": 단위마다 글자 수가 달라도 숫자 끝이 한 줄로 맞도록, 단위를 같은 폭의 칸에 왼쪽 정렬로 둔다.
// 칸의 폭(--qu-w)은 alignUnits() 가 표마다 가장 긴 단위에 맞춰 정한다.
export function qtyUnit(qty, unit, { bold = true, prefix = '' } = {}) {
  const n = `${prefix}${fmtQty(qty)}`;
  return `<span class="qu">${bold ? `<b>${n}</b>` : n} <span class="qu-u">${esc(unit ?? '')}</span></span>`;   // 사이의 빈칸은 복사·읽기용으로 실제 글자
}
export function alignUnits(root = document) {
  const range = document.createRange();
  for (const t of root.querySelectorAll('table')) {
    let w = 0;
    for (const u of t.querySelectorAll('.qu-u')) { if (!u.firstChild) continue; range.selectNodeContents(u); w = Math.max(w, range.getBoundingClientRect().width); }
    if (w > 0) t.style.setProperty('--qu-w', `${Math.ceil(w)}px`);
  }
}
// table: 표의 칸에 넣을 때 (숫자·단위를 정렬하고, "총 재고·입고 예정"은 아랫줄로 내려 숫자 위치가 흔들리지 않게)
export function stockText(p, { incoming = true, table = false } = {}) {
  const avail = availableOf(p), total = Number(p.total ?? avail);
  const extra = [];
  const hasTotal = Math.abs(total - avail) > 1e-9, hasIn = incoming && Number(p.incoming) > 0;
  const totalTip = '만료·보류·폐기대기를 포함한 실제 보관량', inBadge = hasIn ? `<span class="badge blue" title="주문중인 주문의 남은 수량">입고 예정 ${fmtQty(p.incoming)}</span>` : '';
  if (table) {
    // 아랫줄도 윗줄과 같은 모양(내용 + 빈칸 + 빈 단위 칸)으로 두어, 숫자 끝이 윗줄 숫자 끝과 같은 자리에 오게 한다
    const line = (inner) => `<div class="qu-extra"><span class="qu">${inner} <span class="qu-u"></span></span></div>`;
    return qtyUnit(avail, p.unit)
      + (hasTotal ? line(`<span class="muted small" title="${totalTip}">총 ${fmtQty(total)}</span>`) : '')
      + (hasIn ? line(inBadge) : '');
  }
  if (hasTotal) extra.push(`<span class="muted small" title="${totalTip}">(총 ${fmtQty(total)})</span>`);
  if (hasIn) extra.push(inBadge);
  return [`<b>${fmtQty(avail)}</b> ${esc(p.unit)}`, ...extra].join(' ');
}
export function fmtDateTime(d) {
  if (!d) return '';
  const t = new Date(d);
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}
export function today(offset = 0) {
  const d = new Date(); d.setDate(d.getDate() + offset);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function daysUntil(date) {
  if (!date) return null;
  const a = new Date(today() + 'T00:00:00'), b = new Date(String(date).slice(0, 10) + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}
export function warnDays() { return Number(store.settings.expiry_warn_days ?? 30) || 30; }
export function expiryBadge(date) {
  const d = daysUntil(date);
  if (d === null) return '<span class="muted">-</span>';
  if (d < 0) return `<span class="badge red" title="${-d}일 지남">${esc(fmtDate(date))} 만료</span>`;
  if (d <= warnDays()) return `<span class="badge orange" title="${d}일 남음">${esc(fmtDate(date))} (D-${d})</span>`;
  return esc(fmtDate(date));
}
export function statusBadge(s) {
  const cls = { 미개봉: 'gray', '개봉(사용중)': 'blue', 소분: 'purple', 보류: 'orange', 폐기대기: 'red' }[s] || 'gray';
  return `<span class="badge ${cls}">${esc(s)}</span>`;
}

// ---------- 토스트 ----------
export function toast(msg, type = 'ok') {
  let box = $('#toasts');
  if (!box) { box = document.createElement('div'); box.id = 'toasts'; document.body.append(box); }
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  box.append(el);
  setTimeout(() => el.remove(), type === 'error' ? 6000 : 3000);
}

// ---------- 모달 ----------
// body: HTML 문자열 (form 요소 포함), onSubmit(form, data) 이 값을 반환하면 닫힘. 예외시 메시지 표시.
// - 저장(onSubmit) 중에는 취소·✕·Esc 로 닫히지 않음: 닫히면 "취소"로 처리되는데 서버에는 반영되어 같은 작업을 또 하게 됨
// - 같은 창(제목·내용 동일)이 이미 떠 있으면 또 띄우지 않음: 버튼을 연달아 눌러 창이 겹치는 것 방지
// - 화면(메뉴)이 바뀌면 closeModals() 로 모두 닫음: 뒤로 가기 등으로 창만 남는 것 방지
const openModals = new Set();
export function closeModals() { for (const m of [...openModals]) m.leave(); }
export function modal({ title, body, submitLabel = '확인', cancelLabel = '취소', onSubmit, onOpen, wide = false, danger = false }) {
  const sig = `${title}\u0000${body}`;
  for (const m of openModals) if (m.sig === sig) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'modal' + (wide ? ' wide' : '');
    dlg.innerHTML = `
      <form method="dialog" novalidate>
        <header><h3>${esc(title)}</h3><button type="button" class="icon-btn" data-close aria-label="닫기">✕</button></header>
        <div class="modal-body">${body}</div>
        <p class="form-error" hidden></p>
        <footer>
          ${cancelLabel ? `<button type="button" class="btn" data-close>${esc(cancelLabel)}</button>` : ''}
          ${onSubmit ? `<button type="submit" class="btn ${danger ? 'danger' : 'primary'}">${esc(submitLabel)}</button>` : ''}
        </footer>
      </form>`;
    document.body.append(dlg);
    const form = $('form', dlg);
    const errEl = $('.form-error', dlg);
    let result, finished = false, busy = false, left = false;
    const entry = { sig, leave: () => { left = true; if (!busy) dlg.close(); } };   // 저장 중이면 끝난 뒤 닫음
    openModals.add(entry);
    // 'close' 이벤트가 늦거나 오지 않는 환경(백그라운드 탭 등)에서도 확실히 끝나도록 직접 정리
    const finish = () => { if (finished) return; finished = true; openModals.delete(entry); dlg.dispatchEvent(new Event('modal-done')); dlg.remove(); resolve(result); };
    const nativeClose = dlg.close.bind(dlg);
    dlg.close = () => { if (dlg.open) nativeClose(); finish(); };   // 다른 코드가 dlg.close() 를 불러도 정리되도록
    const close = (v) => { result = v; dlg.close(); };
    const closeBtns = $$('[data-close]', dlg);
    dlg.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); });   // 저장 중 Esc 무시
    dlg.addEventListener('close', () => {   // Esc 키 등 브라우저가 닫는 경우
      if (busy && !finished) { try { dlg.showModal(); } catch { /* 이미 열려 있음 */ } return; }
      finish();
    });
    closeBtns.forEach((b) => b.addEventListener('click', () => { if (!busy) close(undefined); }));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      if (!onSubmit) return close(true);
      if (!form.checkValidity()) { form.reportValidity(); return; }
      const btn = $('button[type=submit]', form);
      busy = true; btn.disabled = true; closeBtns.forEach((b) => { b.disabled = true; }); errEl.hidden = true;
      let done = false, r;
      try {
        const data = Object.fromEntries(new FormData(form).entries());
        r = await onSubmit(form, data);
        done = r !== false;
      } catch (err) {
        errEl.textContent = err.message; errEl.hidden = false;
        if (left) toast(err.message, 'error');   // 화면이 바뀌어 창을 닫을 것이므로 오류는 알림으로 남김
      } finally { busy = false; btn.disabled = false; closeBtns.forEach((b) => { b.disabled = false; }); }
      if (done) close(r ?? true); else if (left) close(undefined);
    });
    dlg.showModal();
    onOpen?.(dlg);
    const first = $('input:not([type=hidden]):not([readonly]), select, textarea', dlg);
    first?.focus();
  });
}

export async function confirmBox(title, message, { danger = false, label = '확인' } = {}) {
  return !!(await modal({ title, body: `<p>${message}</p>`, submitLabel: label, danger, onSubmit: () => true }));
}
// 다른 사람이 실사 중인 위치에서 입출고하면 한 번 확인 (막지는 않음. 실사 쪽은 제출할 때 다시 세도록 안내됨)
export async function confirmNotCounting(locationIds) {
  const ids = [...new Set((locationIds || []).map(Number).filter((x) => x > 0))];
  if (!ids.length) return true;
  let list = [];
  try { list = await store.api.rpc('active_stocktakes', { p_locations: ids }); } catch { return true; }   // 확인 못 하면 그냥 진행
  if (!list?.length) return true;
  const who = list.map((s) => `<b>${esc(s.location)}</b> — ${esc(s.user_name || '')}님, ${fmtDateTime(s.started_at)} 시작`).join('<br>');
  return confirmBox('실사 진행 중인 위치', `${who}<br><br>지금 입출고하면 그 실사에서 이 항목을 다시 세야 할 수 있습니다. 계속할까요?`, { label: '계속' });
}
// 수량 칸에 바코드가 찍히거나 자릿수를 잘못 넣은 경우를 걸러내기 위한 확인 (막지는 않음)
export const LARGE_QTY = 100000;
export async function confirmLargeQty(qty, unit = '') {
  if (!(Number(qty) >= LARGE_QTY)) return true;
  return confirmBox('수량 확인', `수량이 <b>${fmtQty(qty)} ${esc(unit)}</b> 입니다. 매우 큰 값인데 맞습니까?<br><span class="muted small">수량 칸에 바코드가 찍혔거나 자릿수가 잘못 들어갔을 수 있습니다.</span>`, { label: '맞습니다' });
}

// ---------- 보관위치 ----------
// scope: 'stock' = 보통 보관위치만 (재고 화면 · 입고 위치 선택의 기본값. 장비 전용 위치는 재고를 둘 수 없어 뺌)
//        'all' = 장비 전용 위치까지 (장비 화면) / 'equipment' = 장비 전용 위치와 그 상위 (관리 > 장비 위치)
export const isEquipmentLocation = (l) => l?.scope === 'equipment';
export function locationTree(includeInactive = false, scope = 'stock') {
  let list = store.locations.filter((l) => includeInactive || l.active);
  if (scope === 'stock') list = list.filter((l) => !isEquipmentLocation(l));
  else if (scope === 'equipment') {
    const keep = new Set();
    for (const l of list) if (isEquipmentLocation(l)) for (let p = l; p && !keep.has(p.id); p = store.locations.find((x) => x.id === p.parent_id)) keep.add(p.id);
    list = store.locations.filter((l) => keep.has(l.id));
  }
  const byParent = new Map();
  for (const l of list) {
    const k = l.parent_id ?? 0;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(l);
  }
  for (const arr of byParent.values()) arr.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'ko'));
  const walk = (pid, depth) => (byParent.get(pid) || []).flatMap((l) => [{ ...l, depth }, ...walk(l.id, depth + 1)]);
  return walk(0, 0);
}
// ---------- 보관위치 종류 (아이콘) ----------
// [이름, 아이콘, 저온 여부]. DB 의 _location_kinds 와 같은 목록
export const LOCATION_KINDS = [
  ['공간', 'locRoom', false], ['냉장고', 'locFridge', true], ['냉동고', 'locFreezer', true], ['냉장/냉동고', 'locFridgeFreezer', true],
  ['초저온', 'locUlt', true], ['서랍장', 'locDrawer', false], ['선반', 'locShelf', false], ['시약장', 'locReagent', false],
  ['캐비닛', 'locCabinet', false], ['박스', 'locBox', false], ['스토리지박스', 'locStorage', false],
];
// 이름으로 종류 추천 (DB 의 _guess_location_kind 와 같은 규칙). 맞는 것이 없으면 ''
export function guessLocationKind(name) {
  const n = String(name ?? '').toLowerCase();
  if (/(초저온|-80|-70|deep)/.test(n)) return '초저온';
  if (/냉장/.test(n) && /냉동/.test(n)) return '냉장/냉동고';
  if (/(냉동|-20|-30|freezer)/.test(n)) return '냉동고';
  if (/(냉장|4℃|4°c|4도|fridge|refrigerat)/.test(n)) return '냉장고';
  if (/(스토리지|storage|cryo)/.test(n)) return '스토리지박스';
  if (/(서랍|drawer)/.test(n)) return '서랍장';
  if (/시약장/.test(n)) return '시약장';
  if (/(캐비닛|캐비넷|cabinet)/.test(n)) return '캐비닛';
  if (/(선반|shelf|랙|rack)/.test(n)) return '선반';   // 랙 = 철제 선반 랙 (튜브 랙이 아님)
  if (/(박스|상자|box)/.test(n)) return '박스';
  if (/(실|룸)( |$)/.test(n) || /(창고|공간|room|lab)/.test(n)) return '공간';
  return '';
}
// 위치의 종류: 자기 종류가 없으면 가장 가까운 상위의 종류. cold = 자기나 상위 중 저온(냉장·냉동·초저온) 위치가 있음
export function locationKind(id) {
  let kind = '', own = false, cold = false;
  for (let l = store.locations.find((x) => x.id === Number(id)), first = true, i = 0; l && i < 30; l = store.locations.find((x) => x.id === l.parent_id), first = false, i++) {
    const k = LOCATION_KINDS.find(([name]) => name === l.kind);
    if (!k) continue;
    if (!kind) { kind = k[0]; own = first; }
    cold = cold || k[2];
  }
  return { kind, own, cold };
}
// 종류 아이콘. inherit: 자기 종류가 없으면 상위의 종류로 표시 (재고 줄의 위치 칸 등). 종류가 없으면 slot 이 true 일 때 빈 자리만 차지
export function locationIcon(id, { size = 15, inherit = false, slot = false } = {}) {
  const k = locationKind(id);
  const name = k.own || inherit ? k.kind : '';
  if (!name) return slot ? `<span class="loc-ico" style="width:${size}px"></span>` : '';
  return `<span class="loc-ico ${k.cold ? 'cold' : ''}" title="${esc(name)}">${icon(LOCATION_KINDS.find(([n]) => n === name)[1], size)}</span>`;
}

export function locationOptions(selected, { blank = '', scope = 'stock' } = {}) {
  const opts = locationTree(false, scope).map((l) =>
    `<option value="${l.id}" ${String(l.id) === String(selected) ? 'selected' : ''}>${esc(l.path)}</option>`);
  return (blank ? `<option value="">${esc(blank)}</option>` : '') + opts.join('');
}
export function locationPath(id) { return store.locations.find((l) => l.id === Number(id))?.path ?? ''; }
export function descendantIds(id) {
  const out = new Set([Number(id)]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const l of store.locations) if (l.parent_id && out.has(l.parent_id) && !out.has(l.id)) { out.add(l.id); grew = true; }
  }
  return out;
}

export function options(list, selected, blank) {
  return (blank !== undefined ? `<option value="">${esc(blank)}</option>` : '') +
    list.map((v) => `<option ${v === selected ? 'selected' : ''}>${esc(v)}</option>`).join('');
}

export async function refreshBootstrap() {
  const b = await store.api.rpc('bootstrap');
  store.me = b.me; store.locations = b.locations || []; store.settings = b.settings || {}; store.categories = b.categories || [];
  store.schemaVersion = Number(b.schema_version ?? 0);   // 이전 DB 는 이 값이 없음 → 0
  globalThis.dispatchEvent?.(new Event('bootstrap'));
  return b;
}

// Cat# 없이 등록되어 자동 코드(NC-)가 붙은 제품인지 (나중에 진짜 Cat# 를 넣어 정리할 대상)
export const isAutoCat = (c) => /^NC-/i.test(String(c || ''));
// 주소의 ?이름=값 (예: #/stock?todo=lot)
export const hashParam = (k) => new URLSearchParams(location.hash.split('?')[1] || '').get(k);

// ---------- 분류 (대분류 + 선택 세부분류, 관리자가 편집) ----------
export function categoryNames(includeHidden = false) {
  return store.categories.filter((c) => includeHidden || c.active).map((c) => c.name);
}
export function subNames(cat, includeHidden = false) {
  return (store.categories.find((c) => c.name === cat)?.subs || []).filter((s) => includeHidden || s.active).map((s) => s.name);
}
export function catTag(cat, sub) {
  return `<span class="tag">${esc(cat)}${sub ? `<span class="tag-sub"> · ${esc(sub)}</span>` : ''}</span>`;
}
export const catText = (cat, sub) => (sub ? `${cat} · ${sub}` : cat || '');
// 필터: '' 전체 / 'c:대분류' / 's:대분류|세부분류'
export function categoryFilterOptions(selected = '') {
  return `<option value="">전체 분류</option>` + store.categories.filter((c) => c.active).map((c) =>
    `<option value="c:${esc(c.name)}" ${selected === `c:${c.name}` ? 'selected' : ''}>${esc(c.name)}</option>` +
    c.subs.filter((s) => s.active).map((s) => `<option value="s:${esc(c.name)}|${esc(s.name)}" ${selected === `s:${c.name}|${s.name}` ? 'selected' : ''}>　└ ${esc(s.name)}</option>`).join('')).join('');
}
export function matchCategory(filter, cat, sub) {
  if (!filter) return true;
  if (filter.startsWith('c:')) return cat === filter.slice(2);
  const [c, s] = filter.slice(2).split('|');
  return cat === c && sub === s;
}
// 제품 폼용: 대분류 select + 세부분류 select(선택). bindCategorySelects 로 연동
export function categorySelects(cat, sub, { catName = 'category', subName = 'subcategory', required = true } = {}) {
  const cats = categoryNames();
  if (cat && !cats.includes(cat)) cats.push(cat); // 숨김 처리된 분류를 쓰는 기존 제품
  const current = cat || cats[0];
  return `
    <label>분류 ${required ? '*' : ''}<select name="${catName}" ${required ? 'required' : ''}>${cats.map((c) => `<option ${c === current ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
    <label><span>세부분류 <small class="muted">(선택)</small></span><select name="${subName}">${subOptions(current, sub)}</select></label>`;
}
function subOptions(cat, sub) {
  const subs = subNames(cat);
  if (sub && !subs.includes(sub)) subs.push(sub);
  return `<option value="">(없음)</option>` + subs.map((s) => `<option ${s === sub ? 'selected' : ''}>${esc(s)}</option>`).join('');
}
export function bindCategorySelects(root, { catName = 'category', subName = 'subcategory' } = {}) {
  const c = root.querySelector(`[name=${catName}]`), s = root.querySelector(`[name=${subName}]`);
  if (!c || !s) return;
  const sync = () => { s.innerHTML = subOptions(c.value, ''); s.disabled = !subNames(c.value).length; };
  c.addEventListener('change', sync);
  s.disabled = !subNames(c.value).length && !s.value;
}

export async function refreshAlertBadge() {
  try {
    const alerts = await store.api.rpc('get_alerts');
    store.alertCount = alerts.filter((a) => !a.ack).length;
    const el = $('#alert-badge');
    if (el) { el.textContent = store.alertCount; el.hidden = store.alertCount === 0; }
    store.api.rpc('list_orders').then((orders) => {
      // 발주를 기다리는 요청 건수
      const n = orders.filter((o) => o.status === '요청').length;
      const ob = $('#order-badge'); if (ob) { ob.textContent = n; ob.hidden = n === 0; }
    }).catch(() => {});
    return alerts;
  } catch (err) { console.error(err); return null; }   // null = 불러오지 못함 ("경고 없음"과 구분해서 표시)
}

export function debounce(fn, ms = 200) {
  let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

let XLSXmod;
export async function loadXLSX() {
  XLSXmod ??= await import('https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs');
  return XLSXmod;
}
export async function downloadXlsx(filename, sheets) {
  const XLSX = await loadXLSX();
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = XLSX.utils.json_to_sheet(rows.length ? rows : [{}]);
    const keys = Object.keys(rows[0] || {});
    ws['!cols'] = keys.map((k) => ({ wch: Math.min(40, Math.max(k.length * 2, ...rows.slice(0, 200).map((r) => String(r[k] ?? '').length)) + 2) }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  XLSX.writeFile(wb, filename);
}

// 출고 용도 자동 제안 목록 (datalist#purpose-list)
export async function refreshPurposes() {
  try {
    const list = await store.api.rpc('list_purposes');
    const dl = document.getElementById('purpose-list');
    if (dl) dl.innerHTML = list.map((v) => `<option value="${esc(v)}">`).join('');
  } catch { /* 무시 */ }
}
