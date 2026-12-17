// 재고 작업 대화상자 (출고/이동/소분/상태변경/실사/폐기) 및 제품 등록/수정
import { store, confirmBox, refreshPurposes, esc, fmtQty, modal, toast, locationOptions, locationPath, options, categorySelects, bindCategorySelects, STATUSES, statusBadge, fmtDate, daysUntil, debounce, expiryBadge, confirmNotCounting, qtyUnit } from './ui.js';
import { icon } from './icons.js';
import { attachProductPicker } from './picker.js';
import { suggestFromBarcode, sourceNote } from './lookup.js';
import { scanWithCamera, parseBarcode, gtinFromRaw, lookupGs1 } from './scanner.js';

const api = () => store.api;

function rowSummary(r) {
  return `<div class="summary">
    <div><b>${esc(r.name)}</b> <span class="muted">${esc(r.company)} · ${esc(r.cat_no)}</span></div>
    <div>Lot <b>${esc(r.lot_no || '-')}</b> · 유효기간 ${esc(fmtDate(r.expiry_date) || '-')} · ${statusBadge(r.status)}</div>
    <div>위치 <b>${esc(locationPath(r.location_id))}</b> · 현재 <b>${fmtQty(r.qty)} ${esc(r.unit)}</b></div>
  </div>`;
}
const qtyField = (r, label = '수량', value = '') => `
  <label>${label} (${esc(r.unit)})
    <input name="qty" type="number" step="any" min="0" max="${r.qty}" required value="${value}" inputmode="decimal">
  </label>`;
const noteField = `<label>비고<input name="note" maxlength="200"></label>`;
// 출고 용도/프로젝트: 최근 값 자동 제안 (datalist#purpose-list)
const purposeField = `<label><span>용도 / 프로젝트 <small class="muted">(선택 · 나중에 용도별 사용량 확인)</small></span><input name="purpose" maxlength="100" list="purpose-list" placeholder="예: QC, 밸리데이션, 과제명" autocomplete="off"></label>`;

// 개별 출고 시 FEFO 위반/만료/보류 경고
async function fefoWarning(r) {
  const notes = [];
  const d = daysUntil(r.expiry_date);
  if (d !== null && d < 0) notes.push(`이 Lot은 유효기간이 <b>${-d}일 지났습니다</b>.`);
  if (['보류', '폐기대기'].includes(r.status)) notes.push(`이 재고는 <b>${esc(r.status)}</b> 상태입니다.`);
  try {
    const plan = await api().rpc('fefo_plan', { p_product: r.product_id, p_unit: r.unit });
    const first = plan.allocations[0];
    if (first && first.lot_id !== r.lot_id && first.expiry_date &&
        (!r.expiry_date || first.expiry_date < fmtDate(r.expiry_date))) {
      notes.push(`유효기간이 더 빠른 재고가 있습니다: Lot <b>${esc(first.lot_no || '-')}</b> · ${esc(fmtDate(first.expiry_date))} · ${esc(first.location_path)} (${fmtQty(first.available)} ${esc(first.unit)}). 선입선출(FEFO)을 권장합니다.`);
    }
  } catch { /* 경고 조회 실패는 무시 */ }
  return notes.length ? `<div class="warn-box">${icon('alert', 16)}<div>${notes.join('<br>')}</div></div>` : '';
}

// ---------- 하위 단위로 출고 ----------
export const UNIT_SCHEMA = 17;   // 이 DB 버전부터 출고 창에서 하위 단위를 고를 수 있음
export const unitReady = () => store.schemaVersion >= UNIT_SCHEMA;
// 제품의 단위 목록(product_units)에서 이 줄의 단위보다 아래 단계인 것: [{ unit, per }] (per = 이 줄 단위 1개당 개수), 가까운 단계부터
export function subUnitsOf(units, row) {
  const base = Number(row.factor) || 1, seen = new Set();
  return (units || [])
    .filter((u) => Number(u.factor) > base && String(u.unit).toLowerCase() !== String(row.unit).toLowerCase())
    .sort((a, b) => Number(a.factor) - Number(b.factor) || Number(b.lots || 0) - Number(a.lots || 0))
    .filter((u) => !seen.has(String(u.unit).toLowerCase()) && seen.add(String(u.unit).toLowerCase()))
    .map((u) => ({ unit: u.unit, per: Math.round((Number(u.factor) / base) * 1e6) / 1e6 }));
}
async function subUnits(r) {
  try { return subUnitsOf(await api().rpc('product_units', { p_product: r.product_id }), r); } catch { return []; }
}
// 미리보기 문구. p = consume_unit(p_dry) 결과, qty = 입력한 수량
export function unitPlanText(p, qty) {
  const have = Number(p.have), max = Number(p.max), n = Number(p.opened), u = esc(p.unit), fu = esc(p.from_unit);
  const head = `쓸 수 있는 양: 최대 <b>${fmtQty(max)} ${u}</b>${have > 0 ? ` (풀어 둔 것 ${fmtQty(have)} ${u} 포함)` : ''}`;
  if (!(qty > 0)) return head;
  if (p.short) return `${head}<br><span class="low"><b>${fmtQty(qty)} ${u}</b>는 이 위치의 재고보다 많습니다.</span>`;
  if (n === 0) return `${head}<br>이미 풀어 둔 ${u}에서 <b>${fmtQty(qty)} ${u}</b> 출고 · ${fu}는 그대로 · ${u} ${fmtQty(p.left)} 남음`;
  return `${head}<br><b>${fmtQty(n)} ${fu}</b>를 풀어 ${fmtQty(n * Number(p.per))} ${u}로 만든 뒤 <b>${fmtQty(qty)} ${u}</b> 출고 · 남는 <b>${fmtQty(p.left)} ${u}</b>는 같은 위치에 보관`;
}

export const ACTIONS = {
  // 하위 단위(예: 1 box = 5 pkg)를 쓰는 제품은 출고 창에서 단위를 고를 수 있음: 낱개를 고르면 필요한 만큼만 풀어서(소분) 출고
  consume: { label: '출고(사용)', run: async (r) => {
    const subs = unitReady() ? await subUnits(r) : [];
    return modal({
      title: '출고(사용)', submitLabel: '출고',
      body: rowSummary(r) + await fefoWarning(r) + (subs.length ? `
        <label>출고 단위<select name="unit"><option value="${esc(r.unit)}">${esc(r.unit)} (통째로)</option>${subs.map((u) => `<option value="${esc(u.unit)}">${esc(u.unit)} · 1 ${esc(r.unit)} = ${fmtQty(u.per)} ${esc(u.unit)}</option>`).join('')}</select></label>
        <p class="hint">이 제품은 <b>1 ${esc(r.unit)} = ${fmtQty(subs[0].per)} ${esc(subs[0].unit)}</b>로 나눠 씁니다. 낱개로 쓸 때는 단위를 <b>${esc(subs[0].unit)}</b>로 바꾸세요. 필요한 만큼만 자동으로 풀어서 출고합니다.</p>
        <label><span>사용 수량 (<span id="cu-unit">${esc(r.unit)}</span>)</span><input name="qty" type="number" step="any" min="0" max="${r.qty}" required inputmode="decimal"></label>
        <div id="cu-plan" class="summary small" hidden></div>` : qtyField(r, '사용 수량')) + purposeField + noteField,
      onOpen: (dlg) => {
        if (!subs.length) return;
        const f = dlg.querySelector('form'), box = dlg.querySelector('#cu-plan');
        let seq = 0;
        const show = async () => {
          const unit = f.unit.value, my = ++seq;
          dlg.querySelector('#cu-unit').textContent = unit;
          if (unit === r.unit) { f.qty.max = r.qty; box.hidden = true; return; }
          try {
            const p = await api().rpc('consume_unit', { p_lot: r.lot_id, p_location: r.location_id, p_qty: Number(f.qty.value) || null, p_unit: unit, p_dry: true });
            if (my !== seq) return;
            f.qty.max = p.max;
            box.hidden = false;
            box.innerHTML = unitPlanText(p, Number(f.qty.value) || 0);
          } catch (err) { if (my === seq) { box.hidden = false; box.innerHTML = `<span class="low">${esc(err.message)}</span>`; } }
        };
        f.unit.addEventListener('change', show);
        f.qty.addEventListener('input', debounce(show, 200));
      },
      onSubmit: async (f, d) => {
        if (!(await confirmNotCounting([r.location_id]))) return false;
        if (d.unit && d.unit !== r.unit) await api().rpc('consume_unit', { p_lot: r.lot_id, p_location: r.location_id, p_qty: Number(d.qty), p_unit: d.unit, p_note: d.note, p_purpose: d.purpose });
        else await api().rpc('consume', { p_lot: r.lot_id, p_location: r.location_id, p_qty: Number(d.qty), p_note: d.note, p_type: '출고', p_purpose: d.purpose });
        refreshPurposes();
      },
    });
  } },
  move: { label: '위치 이동', run: (r, toId) => modal({
    title: '위치 이동', submitLabel: '이동',
    body: rowSummary(r) + `
      <label>이동할 위치<select name="to" required>${locationOptions(toId, { blank: '선택하세요' })}</select></label>
      ${qtyField(r, '이동 수량', r.qty)}${noteField}`,
    onSubmit: async (f, d) => (await confirmNotCounting([r.location_id, d.to])) ? api().rpc('move_stock', { p_lot: r.lot_id, p_from: r.location_id, p_to: Number(d.to), p_qty: Number(d.qty), p_note: d.note }) : false,
  }) },
  // 소분: 이 제품에 이미 쓰는 하위 단위가 있으면(예: box > 20 pkg) 그 단위와 개수를 미리 채운다.
  aliquot: { label: '소분', run: async (r, toId) => {
    const base = Number(r.factor) || 1;
    let known = [];   // 이 줄의 단위보다 아래 단계인 단위: [{ unit, per }] (per = 이 줄 단위 1개당 개수), 가까운 단계부터
    try {
      const seen = new Set();
      known = (await api().rpc('product_units', { p_product: r.product_id }))
        .filter((u) => Number(u.factor) > base && u.unit.toLowerCase() !== String(r.unit).toLowerCase())
        .filter((u) => !seen.has(u.unit.toLowerCase()) && seen.add(u.unit.toLowerCase()))   // 같은 단위가 여러 개수로 있으면 가까운(작은) 것
        .map((u) => ({ unit: u.unit, per: Math.round((Number(u.factor) / base) * 1e6) / 1e6 }));
    } catch { /* 이전 DB 등: 미리 채우지 않음 */ }
    const perOf = (unit) => known.find((k) => k.unit.toLowerCase() === String(unit).trim().toLowerCase())?.per;
    const def = known[0];
    const times = (q, per) => Math.round(Number(q) * per * 1000) / 1000;
    return modal({
      title: '소분', submitLabel: '소분',
      body: rowSummary(r) + `
        <p class="hint">원본에서 꺼낸 양을 새 단위로 나눠 보관합니다. 예: 1 병 → 50 tube. Lot·유효기간은 원본을 따릅니다.
          ${def ? `<br><b>이 제품은 1 ${esc(r.unit)} = ${fmtQty(def.per)} ${esc(def.unit)}로 쓰고 있어 미리 채웠습니다.</b>` : ''}</p>
        <div class="grid2">
          ${qtyField(r, '원본에서 꺼낼 수량', 1)}
          <label>보관할 위치<select name="to" required>${locationOptions(toId ?? r.location_id)}</select></label>
          <label>나눈 개수<input name="count" type="number" step="any" min="0" required inputmode="decimal" value="${def ? times(1, def.per) : ''}"></label>
          <label>소분 단위<input name="unit" required value="${esc(def?.unit ?? '')}" placeholder="tube, pkg, ea …" list="${known.length ? 'aliquot-units' : 'unit-list'}"></label>
        </div>${known.length ? `<datalist id="aliquot-units">${known.map((k) => `<option value="${esc(k.unit)}">`).join('')}</datalist>` : ''}${noteField}`,
      onOpen: (dlg) => {
        const f = dlg.querySelector('form');
        let touched = false;   // 개수를 직접 고친 뒤에는 자동으로 바꾸지 않음
        const fill = () => { const per = perOf(f.elements.unit.value); if (!touched && per && Number(f.elements.qty.value) > 0) f.elements.count.value = times(f.elements.qty.value, per); };
        f.elements.count.addEventListener('input', () => { touched = true; });
        f.elements.qty.addEventListener('input', fill);
        f.elements.unit.addEventListener('input', fill);
      },
      onSubmit: async (f, d) => {
        const per = perOf(d.unit), now = Number(d.count) / Number(d.qty);
        if (per && Math.abs(now - per) > 1e-6 && !(await confirmBox('개수 확인',
          `이 제품은 지금까지 <b>1 ${esc(r.unit)} = ${fmtQty(per)} ${esc(d.unit.trim())}</b>로 썼습니다.<br>이번에는 1 ${esc(r.unit)} = ${fmtQty(Math.round(now * 1000) / 1000)} ${esc(d.unit.trim())}로 소분합니다. 계속할까요?`, { label: '계속' }))) return false;
        if (!(await confirmNotCounting([r.location_id, d.to]))) return false;
        return api().rpc('aliquot', { p_lot: r.lot_id, p_from: r.location_id, p_src_qty: Number(d.qty), p_to: Number(d.to), p_count: Number(d.count), p_unit: d.unit, p_note: d.note });
      },
    });
  } },
  status: { label: '관리상태 변경', run: (r) => modal({
    title: '관리상태 변경', submitLabel: '변경',
    body: rowSummary(r) + `
      <p class="hint">일부만 바꾸면 별도 재고단위로 나뉘어 관리됩니다. (예: 미개봉 5개 중 1개 개봉)</p>
      <div class="grid2">
        <label>새 상태<select name="status" required>${options(STATUSES.filter((s) => s !== r.status), '', '선택하세요')}</select></label>
        ${qtyField(r, '대상 수량', r.qty)}
      </div>${noteField}`,
    onSubmit: async (f, d) => (await confirmNotCounting([r.location_id])) ? api().rpc('change_status', { p_lot: r.lot_id, p_location: r.location_id, p_qty: Number(d.qty), p_status: d.status, p_note: d.note }) : false,
  }) },
  adjust: { label: '실사 조정', run: (r) => modal({
    title: '실사 조정 (실제 수량 입력)', submitLabel: '저장',
    body: rowSummary(r) + `
      <label>실제 수량 (${esc(r.unit)})<input name="qty" type="number" step="any" min="0" required value="${r.qty}" inputmode="decimal"></label>
      <label>사유<input name="note" maxlength="200" placeholder="재고 실사, 파손 등"></label>`,
    onSubmit: async (f, d) => (await confirmNotCounting([r.location_id])) ? api().rpc('adjust_stock', { p_lot: r.lot_id, p_location: r.location_id, p_new_qty: Number(d.qty), p_note: d.note }) : false,
  }) },
  discard: { label: '폐기', run: (r) => modal({
    title: '폐기', submitLabel: '폐기', danger: true,
    body: rowSummary(r) + qtyField(r, '폐기 수량', r.qty) + `<label>사유<input name="note" maxlength="200" placeholder="유효기간 만료, 오염 등"></label>`,
    onSubmit: async (f, d) => (await confirmNotCounting([r.location_id])) ? api().rpc('consume', { p_lot: r.lot_id, p_location: r.location_id, p_qty: Number(d.qty), p_note: d.note, p_type: '폐기' }) : false,
  }) },
  returnBack: { label: '반납(미사용분)', run: (r) => returnFromStock(r) },
  trace: { label: 'Lot 추적', run: (r) => { location.hash = `#/history?lot=${r.lot_id}`; return Promise.resolve(undefined); } },
  again: { label: '다시 입고', run: (r) => { location.hash = `#/receive?product=${r.product_id}&loc=${r.location_id}`; return Promise.resolve(undefined); } },
  editLot: { label: 'Lot 정보 수정', run: (r) => modal({
    title: 'Lot 정보 수정', submitLabel: '저장',
    body: rowSummary(r) + `
      <p class="hint">이 재고단위의 모든 위치에 함께 적용됩니다.</p>
      <div class="grid2">
        <label>Lot<input name="lot_no" value="${esc(r.lot_no)}"></label>
        <label>유효기간<input name="expiry_date" type="date" value="${esc(fmtDate(r.expiry_date))}"></label>
      </div>
      <label>Lot 비고<input name="note" value="${esc(r.lot_note)}"></label>`,
    onSubmit: (f, d) => api().rpc('update_lot', { p: { id: r.lot_id, lot_no: d.lot_no, expiry_date: d.expiry_date, note: d.note } }),
  }) },
};

// ---------- 반납: 출고했지만 쓰지 않은(미개봉) 것을 원래 Lot · 위치로 되돌림 ----------
export const RETURN_SCHEMA = 14;
export const returnReady = () => store.schemaVersion >= RETURN_SCHEMA;
// 반납할 수 있는 남은 수량 (출고 기록 한 건 기준). 출고가 아니거나 실사에서 처리된 출고는 0
export function returnableQty(t) {
  if (!t || t.type !== '출고' || t.purpose === '실사 확인') return 0;
  return Math.max(0, Math.round((Number(t.qty) - Number(t.returned_qty || 0)) * 1e6) / 1e6);
}

// t = list_transactions 의 출고 기록 한 줄
export async function openReturn(t) {
  const left = returnableQty(t);
  if (!(left > 0)) { toast('반납할 수 있는 수량이 없습니다.', 'error'); return false; }
  const mine = t.user_id === store.me?.id;
  const ok = await modal({
    title: '반납 (미사용분)', submitLabel: '반납',
    body: `<div class="summary">
        <div><b>${esc(t.product_name)}</b> <span class="muted">${esc(t.company)} · ${esc(t.cat_no)}</span></div>
        <div>Lot <b>${esc(t.lot_no || '-')}</b> · ${statusBadge(t.status)}</div>
        <div>출고 <b>${fmtQty(t.qty)} ${esc(t.unit)}</b> · ${esc(t.user_name || '-')} · ${esc(String(t.created_at).slice(0, 10))}${Number(t.returned_qty) > 0 ? ` · 이미 반납 ${fmtQty(t.returned_qty)}` : ''}</div>
        <div>되돌릴 위치 <b>${esc(t.from_path || '-')}</b></div>
      </div>
      <p class="hint"><b>쓰지 않은 미개봉 제품만</b> 반납하세요. 원래 Lot과 원래 위치로 수량이 되돌아가고, 기록에는 입고가 아닌 <b>반납</b>으로 남습니다. 개봉했거나 일부 쓴 것은 반납 대상이 아닙니다.</p>
      <label><span>반납 수량 (${esc(t.unit)}) <small class="muted">최대 ${fmtQty(left)}</small></span>
        <input name="qty" type="number" step="any" min="0" max="${left}" required value="${left === 1 ? 1 : ''}" inputmode="decimal"></label>
      <label>사유${mine ? '' : ' *'}<input name="note" maxlength="200" ${mine ? '' : 'required'} placeholder="${mine ? '예: 미사용 (선택)' : '다른 사람의 출고는 사유 필수'}"></label>`,
    onSubmit: async (f, d) => (await confirmNotCounting([t.from_location_id]))
      ? api().rpc('return_stock', { p_tx: t.id, p_qty: Number(d.qty), p_note: d.note }) : false,
  });
  if (ok === undefined) return false;
  toast('반납 처리했습니다.');
  return true;
}

// 재고 줄에서: 이 Lot · 이 위치의 최근 출고 중 반납할 수 있는 것을 골라 반납
async function returnFromStock(r) {
  if (!returnReady()) { toast('DB 갱신 후 쓸 수 있습니다. (관리 > 시스템)', 'error'); return undefined; }
  const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const list = (await api().rpc('list_transactions', { p_from: since, p_product: r.product_id, p_limit: 2000 }))
    .filter((t) => Number(t.lot_id) === Number(r.lot_id) && Number(t.from_location_id) === Number(r.location_id) && returnableQty(t) > 0);
  if (!list.length) { toast('이 재고에서 최근 90일 안에 출고한 기록이 없습니다. 기록 화면에서 출고 건을 찾아 반납하세요.', 'error'); return undefined; }
  let pick = list[0];
  if (list.length > 1) {
    const id = await modal({
      title: '어느 출고를 반납합니까?', submitLabel: '다음',
      body: rowSummary(r) + `<div class="return-pick">${list.slice(0, 20).map((t, i) => `<label class="radio"><input type="radio" name="tx" value="${t.id}" ${i ? '' : 'checked'}>
        <span><b>${fmtQty(t.qty)} ${esc(t.unit)}</b> 출고 · ${esc(t.user_name || '-')} · ${esc(String(t.created_at).slice(0, 10))}
          <span class="muted small">${t.purpose ? esc(t.purpose) + ' · ' : ''}반납 가능 ${fmtQty(returnableQty(t))}</span></span></label>`).join('')}</div>`,
      onSubmit: (f, d) => Number(d.tx),
    });
    if (id === undefined) return undefined;
    pick = list.find((t) => Number(t.id) === Number(id));
  }
  return (await openReturn(pick)) ? true : undefined;
}

export async function runAction(key, row, toId) {
  const ok = await ACTIONS[key].run(row, toId);
  if (ok !== undefined && key !== 'returnBack') toast(`${ACTIONS[key].label} 완료`);
  return ok !== undefined;
}

export function actionSelect() {
  return `<select class="action-select" aria-label="작업">
    <option value="">작업 ▾</option>
    ${Object.entries(ACTIONS).map(([k, a]) => `<option value="${k}">${a.label}</option>`).join('')}
  </select>`;
}

// ---------- FEFO 출고 (제품 단위, 유효기간 빠른 순 자동 차감) ----------
export async function openFefoIssue(preset = {}) {
  const products = (await api().rpc('list_products')).filter((p) => p.active && p.total > 0);
  const stock = await api().rpc('list_stock');
  const label = (p) => `${p.name} | ${p.company} | ${p.cat_no}`;
  let product = products.find((p) => p.id === preset.product_id) || null;
  let plan = null;

  const done = await modal({
    title: 'FEFO 출고 (선입선출)', submitLabel: '출고', wide: true,
    body: `
      <p class="hint">제품과 수량만 입력하면 <b>유효기간이 빠른 재고부터</b> 자동으로 차감합니다. 같은 유효기간이면 이미 개봉한 것을 먼저 씁니다.
        유효기간이 지난 재고와 '보류'·'폐기대기' 상태는 제외됩니다.</p>
      <label>제품 *<input name="product" placeholder="제품명·회사·Cat# 검색 (초성 가능)"></label>
      <div class="grid2">
        <label>단위<select name="unit"></select></label>
        <label>수량 *<input name="qty" type="number" step="any" min="0" required inputmode="decimal"></label>
        <label><span>위치 제한 <small class="muted">(선택)</small></span><select name="location">${locationOptions('', { blank: '전체 위치' })}</select></label>
        <label>비고<input name="note" maxlength="200"></label>
      </div>
      ${purposeField}
      <div id="fefo-plan" class="fefo-plan muted small">제품을 고르면 사용할 순서(FEFO)대로 위치와 가용 수량이 표시됩니다.</div>`,
    onOpen: (dlg) => {
      const f = dlg.querySelector('form');
      const box = dlg.querySelector('#fefo-plan');
      const fillUnits = async () => {
        const units = [...new Set(stock.filter((s) => product && s.product_id === product.id).map((s) => s.unit))];
        if (product && !units.includes(product.unit)) units.unshift(product.unit);
        const draw = () => { f.unit.innerHTML = units.map((u) => `<option ${product && u === product.unit ? 'selected' : ''}>${esc(u)}</option>`).join(''); };
        draw();
        // 지금 재고에는 없지만 이 제품에서 써 온 하위 단위(예: pkg)도 고를 수 있게 함: 상위 단위를 풀어서 출고
        if (product && unitReady()) {
          const pid = product.id, sel = f.unit.value;
          try {
            const more = (await api().rpc('product_units', { p_product: pid })).map((u) => u.unit).filter((u) => !units.includes(u));
            if (product?.id !== pid || !more.length) return;
            units.push(...new Set(more)); draw(); f.unit.value = sel;
          } catch { /* 단위 목록을 못 불러오면 재고에 있는 단위만 */ }
        }
      };
      const refresh = debounce(async () => {
        plan = null;
        const qty = Number(f.qty.value);
        if (!product) { box.classList.add('muted'); box.innerHTML = '제품을 고르면 사용할 순서(FEFO)대로 위치와 가용 수량이 표시됩니다.'; return; }
        const hasQty = qty > 0;
        try {
          const loc = f.location.value ? Number(f.location.value) : null;
          // 수량 없으면 후보 전체(사용 순서), 있으면 차감 계획
          plan = await api().rpc('fefo_plan', { p_product: product.id, p_qty: hasQty ? qty : null, p_unit: f.unit.value, p_location: loc });
          const usable = plan.allocations.filter((a) => !a.open).reduce((s, a) => s + Number(a.available), 0);
          const openable = Number(plan.openable || 0);
          // 제외된 재고 (만료 / 보류·폐기대기) 안내
          const mine = stock.filter((s) => s.product_id === product.id && s.unit === f.unit.value);
          const expired = mine.filter((s) => s.expiry_date && daysUntil(s.expiry_date) < 0).reduce((t, s) => t + Number(s.qty), 0);
          const held = mine.filter((s) => ['보류', '폐기대기'].includes(s.status) && !(s.expiry_date && daysUntil(s.expiry_date) < 0)).reduce((t, s) => t + Number(s.qty), 0);
          box.classList.remove('muted');
          box.innerHTML = `
            <div class="fefo-head"><b>사용 가능 ${fmtQty(usable + openable)} ${esc(plan.unit)}</b>${openable ? ` <span class="muted small">(풀어 둔 것 ${fmtQty(usable)} + 상위 단위를 풀면 ${fmtQty(openable)})</span>` : ''}${hasQty ? '' : ' <span class="muted">· 위에서부터 먼저 사용</span>'}
              ${expired || held ? `<span class="muted small"> · 제외: ${expired ? `만료 ${fmtQty(expired)}` : ''}${expired && held ? ', ' : ''}${held ? `보류/폐기대기 ${fmtQty(held)}` : ''}</span>` : ''}</div>
            <table class="table compact fefo-table"><thead><tr><th>순서</th><th>위치</th><th class="num">가용</th>${hasQty ? '<th class="num">차감</th>' : ''}<th>Lot · 유효기간</th></tr></thead><tbody>
            ${plan.allocations.map((a, i) => `<tr><td class="center">${i + 1}</td><td><b>${esc(a.location_path)}</b></td><td class="num">${qtyUnit(a.available, a.unit, { bold: false })}</td>${hasQty ? `<td class="num take"><b>${fmtQty(a.take)}</b>${a.open ? ` <span class="muted small">${esc(plan.unit)}</span>` : ''}</td>` : ''}
              <td class="small">Lot ${esc(a.lot_no || '-')} · ${expiryBadge(a.expiry_date)} ${a.status !== '미개봉' ? statusBadge(a.status) : ''}
                ${a.open ? `<div class="fefo-open"><b>${fmtQty(a.open)} ${esc(a.unit)}</b>를 풀어서 출고 (1 ${esc(a.unit)} = ${fmtQty(a.per)} ${esc(plan.unit)})${Number(a.left) > 0 ? ` · ${fmtQty(a.left)} ${esc(plan.unit)} 남음` : ''}</div>` : ''}</td></tr>`).join('')
              || `<tr><td colspan="${hasQty ? 5 : 4}" class="muted center">사용 가능한 재고가 없습니다.</td></tr>`}</tbody></table>
            ${hasQty && Number(plan.shortage) > 0 ? `<p class="form-error">사용 가능한 재고가 ${fmtQty(plan.shortage)} ${esc(plan.unit)} 부족합니다.</p>` : ''}`;
        } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
      }, 250);
      const pk = attachProductPicker(f.product, { getProducts: () => products, emptyText: '재고가 있는 제품 중 일치하는 것이 없습니다.',
        onSelect: async (p) => { product = p; await fillUnits(); refresh(); if (p) f.qty.focus(); } });
      if (product) pk.set(product);
      f.unit.addEventListener('change', refresh);
      f.qty.addEventListener('input', refresh);
      f.location.addEventListener('change', refresh);
      fillUnits();
      if (product) f.qty.focus();
    },
    onSubmit: async (f, d) => {
      if (!product) throw new Error('목록에서 제품을 선택하세요.');
      // 차감될 위치(미리보기 기준). 미리보기가 없으면 지정 위치
      const locs = plan?.allocations?.filter((a) => !(Number(a.take) >= 0) || Number(a.take) > 0).map((a) => a.location_id) ?? [];
      if (!(await confirmNotCounting(locs.length ? locs : [d.location]))) return false;
      const out = await api().rpc('issue_fefo', { p_product: product.id, p_qty: Number(d.qty), p_unit: d.unit,
        p_location: d.location ? Number(d.location) : null, p_note: d.note, p_purpose: d.purpose });
      refreshPurposes();
      return out;
    },
  });
  if (done && Array.isArray(done)) {
    toast(`FEFO 출고 완료: ${done.map((a) => `Lot ${a.lot_no || '-'} ${fmtQty(a.take)}${a.unit}${a.opened ? ` (${fmtQty(a.opened)} ${a.from_unit} 풂)` : ''}`).join(', ')}`);
    return true;
  }
  return false;
}

// ---------- 스캔하면 바로 출고 ----------
// 제조사 바코드: Lot 까지 맞는 재고가 한 곳이면 그 재고 출고 창, 아니면 그 제품의 FEFO 출고 창
export async function scanAndIssue(raw) {
  raw ??= await scanWithCamera();
  if (!raw) return false;
  const r = parseBarcode(raw);
  const [stock, products] = await Promise.all([api().rpc('list_stock'), api().rpc('list_products')]);
  const prod = (r.gtin && products.find((p) => p.gtin === r.gtin)) || products.find((p) => p.cat_no.toLowerCase() === r.raw.toLowerCase());
  // 숫자만으로 된 Lot 바코드(8·12~14자리)는 제품 바코드처럼 보이므로, 맞는 제품이 없으면 Lot 번호로도 찾아봄
  const lotNo = (r.lot || (!prod && (!r.gtin || !r.gs1) ? r.raw : '')).toLowerCase();
  let rows = stock.filter((s) => (!prod || s.product_id === prod.id) && (!lotNo || String(s.lot_no).toLowerCase() === lotNo));
  if (!prod && !lotNo) rows = [];
  if (rows.length === 1) return runAction('consume', rows[0]);
  const pid = prod?.id ?? (rows.length && rows.every((x) => x.product_id === rows[0].product_id) ? rows[0].product_id : null);
  if (pid) {
    if (!stock.some((s) => s.product_id === pid)) { toast(`${prod?.name || '해당 제품'}의 재고가 없습니다.`, 'error'); return false; }
    return openFefoIssue({ product_id: pid });
  }
  // 제품 바코드가 아니면 장비의 QR 라벨인지 확인 (장비 코드는 제품 바코드·Cat# 와 겹치지 않게 DB 가 막음)
  if (!r.gs1) {
    const eqm = await import('./equipment.js');
    const eq = eqm.equipmentReady() ? await api().rpc('find_equipment', { p_code: r.raw }).catch(() => null) : null;
    if (eq) { toast(`장비 라벨입니다: ${eq.name}. 장비 창을 엽니다.`); await eqm.showEquipment(eq); return false; }
  }
  toast(`등록되지 않은 바코드입니다${r.gtin ? ` (GTIN ${r.gtin})` : ''}. 입고 화면에서 제품에 연결하세요.`, 'error');
  return false;
}

// ---------- 제품 등록/수정 ----------
export function productForm(p = {}) {
  const isAdmin = store.me?.role === 'admin';
  return `
    <div class="grid2">
      ${categorySelects(p.category, p.subcategory)}
      <label><span>단위 * <small class="muted">(최소재고 기준)</small></span><input name="unit" required value="${esc(p.unit || '')}" placeholder="병, kit, box, rack, tube…" list="unit-list"></label>
    </div>
    <label>제품명 *<input name="name" required value="${esc(p.name || '')}"></label>
    <div class="grid2">
      <label><span>회사 * <small class="muted">(시료: 출처)</small></span><input name="company" required value="${esc(p.company || '')}" list="company-list"></label>
      <label><span>Cat# <small class="muted">(시료: 내부코드 · 없으면 비워 두면 자동 코드)</small></span><input name="cat_no" value="${esc(p.cat_no || '')}" placeholder="없으면 비워 두세요"></label>
      <label>규격/농도/용량<input name="spec" value="${esc(p.spec || '')}" placeholder="예: 5 mL, 10 µM, 96/rack"></label>
      <label><span>최소재고 <small class="muted">(이하 시 경고, 0=사용안함)</small></span><input name="min_stock" type="number" step="any" min="0" value="${p.min_stock ?? 0}"></label>
      <label>CAS No.<input name="cas_no" value="${esc(p.cas_no || '')}"></label>
      <label>유해성<input name="hazard" value="${esc(p.hazard || '')}" placeholder="인화성, 독성 등"></label>
      <label><span>바코드 GTIN <small class="muted">(제조사 라벨의 제품코드)</small></span>
        <div class="row"><input name="gtin" value="${esc(p.gtin || '')}" inputmode="numeric" placeholder="찍거나 숫자 입력">
          <button type="button" class="btn icon-only" data-gtin-scan title="카메라로 바코드 찍기">${icon('camera', 18)}</button>
          <button type="button" class="btn" data-gs1 title="GS1 공식 조회(제조사·제품 확인)">GS1</button></div></label>
    </div>
    <label>설명 (Description)<textarea name="description" rows="2">${esc(p.description || '')}</textarea></label>
    <label>비고<input name="note" value="${esc(p.note || '')}"></label>
    ${p.id && isAdmin ? `<label class="check"><input type="checkbox" name="active" ${p.active !== false ? 'checked' : ''}> 사용 중 (해제 시 목록에서 숨김)</label>` : ''}
    <p class="hint">시료는 환자 식별정보(이름, 등록번호 등)를 절대 입력하지 마세요. 내부 코드만 사용합니다.</p>`;
}

// 제품 폼의 GTIN 칸: 스캔 버튼, GS1 조회 버튼
export function bindGtinField(root) {
  const input = root.querySelector('[name=gtin]'); if (!input) return;
  root.querySelector('[data-gtin-scan]')?.addEventListener('click', async () => {
    const raw = await scanWithCamera(); if (!raw) return;
    const g = gtinFromRaw(raw);
    if (!g) { toast('제품코드(GTIN)가 없는 바코드입니다. 숫자를 직접 입력하세요.', 'error'); return; }
    input.value = g;
    const f = input.form;
    if (f && !f.elements.name.value.trim()) {   // 새 제품이면 자동 채움
      toast(`GTIN ${g} 을 넣었습니다. 제품 정보를 찾는 중…`);
      const s = await suggestFromBarcode(raw, []);
      let filled = 0;
      for (const k of ['name', 'company', 'cat_no', 'description']) if (s.info[k] && f.elements[k] && !f.elements[k].value.trim()) { f.elements[k].value = s.info[k]; filled++; }
      toast(filled ? `✔ ${sourceNote(s)}` : '자동으로 찾은 정보가 없습니다. 직접 입력하거나 GS1으로 조회하세요.', filled ? 'ok' : 'error');
    } else toast(`GTIN ${g} 을 넣었습니다.`);
  });
  root.querySelector('[data-gs1]')?.addEventListener('click', () => lookupGs1(gtinFromRaw(input.value) || input.value.replace(/\D/g, '')));
}

export function openProductModal(p = {}) {
  return modal({
    title: p.title || (p.id ? '제품 수정' : '새 제품 등록'), submitLabel: '저장', wide: true,
    body: (p.notice || '') + productForm(p),
    onOpen: (dlg) => { bindCategorySelects(dlg); bindGtinField(dlg); },
    onSubmit: async (f, d) => {
      const payload = { ...d, id: p.id ?? null, min_stock: d.min_stock === '' ? 0 : Number(d.min_stock) };
      // 세부분류가 없는 분류로 바꾸면 세부분류 칸이 꺼져 값이 전송되지 않음 → 빈 값으로 명시해 이전 세부분류가 남지 않게
      if (f.elements.subcategory?.disabled) payload.subcategory = '';
      if (p.id && store.me.role === 'admin') payload.active = f.elements.active?.checked ?? true;
      delete payload.active_raw;
      const id = await api().rpc('save_product', { p: payload });
      toast('제품 저장 완료');
      return id;
    },
  });
}
