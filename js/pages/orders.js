// 주문 요청 / 발주 관리
import { store, availableOf, stockText, esc, $, $$, fmtQty, fmtDate, fmtDateTime, today, options, categoryNames, STATUSES, locationOptions,
  modal, confirmBox, confirmLargeQty, confirmNotCounting, toast, debounce, downloadXlsx, refreshAlertBadge, qtyUnit } from '../ui.js';
import { icon } from '../icons.js';
import { scanButton, attachScan } from '../scanner.js';
import { attachProductPicker } from '../picker.js';
import { exportOrders } from '../exports.js';

// 주문 목록의 재고 표시: 경고함·재고 부족 판단과 같은 '사용 가능'(만료·보류·폐기대기 제외) 기준
function orderStock(o) {
  if (o.stock_total === null || o.stock_total === undefined) return '';
  const total = Number(o.stock_total), avail = Number(o.stock_available ?? o.stock_total);
  const low = Number(o.min_stock) > 0 && avail <= Number(o.min_stock);
  return ` · 사용 가능 <b class="${low ? 'low' : ''}">${fmtQty(avail)}</b> ${esc(o.unit)}`
    + (Math.abs(total - avail) > 1e-9 ? ` (총 ${fmtQty(total)})` : '')
    + (Number(o.min_stock) > 0 ? ` · 최소 ${fmtQty(o.min_stock)}` : '')
    + (Number(o.incoming) > 0 ? ` · 입고 예정 ${fmtQty(o.incoming)}` : '');
}

const api = () => store.api;
const isAdmin = () => store.me?.role === 'admin';
const STATUS_CLS = { 요청: 'orange', 주문중: 'blue', 입고완료: 'green', 취소: 'gray', 삭제: 'red' };
const EVENT_CLS = { 요청: 'orange', 발주: 'blue', 입고: 'green', 마감: 'green', 취소: 'gray', 수정: 'gray', '관리자 정정': 'purple', 삭제: 'red' };
const state = { tab: 'request', q: '' };
const DIRECT_SCHEMA = 13;   // 이 DB 버전부터 "이미 주문했습니다"(요청 + 발주 한 번에) 가능

// 같은 제품의 진행 중(요청·주문중) 주문. key = { product_id } 또는 { company, cat_no }
export function openOrdersFor(orders, key) {
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  return (orders || []).filter((o) => ['요청', '주문중'].includes(o.status) && (
    key.product_id ? Number(o.product_id) === Number(key.product_id)
      : !!norm(key.cat_no) && norm(o.company) === norm(key.company) && norm(o.cat_no) === norm(key.cat_no)));
}

export const orderBadge = (s) => `<span class="badge ${STATUS_CLS[s] || 'gray'}">${esc(s)}</span>`;
const won = (n) => (n === null || n === undefined || n === '' ? '' : Number(n).toLocaleString('ko-KR') + '원');

// ---------- 주문 요청 (다른 화면에서도 호출) ----------
export async function openOrderRequest(preset = {}) {
  const products = (await api().rpc('list_products')).filter((p) => p.active);
  const label = (p) => `${p.name} | ${p.company} | ${p.cat_no}`;
  let product = products.find((p) => p.id === preset.product_id) || null;
  const suggested = preset.qty ?? (product && product.min_stock > 0 ? Math.max(1, Math.ceil(product.min_stock * 2 - availableOf(product) - Number(product.incoming || 0))) : '');
  let placed = false;
  const id = await modal({
    title: '주문 요청', submitLabel: '요청하기', wide: true,
    body: `
      <div class="seg" role="tablist">
        <label><input type="radio" name="kind" value="existing" ${preset.newItem ? '' : 'checked'}> 등록된 제품</label>
        <label><input type="radio" name="kind" value="new" ${preset.newItem ? 'checked' : ''}> 목록에 없는 새 품목</label>
      </div>
      <div data-kind="existing">
        <label>제품 *<input name="product" placeholder="제품명·회사·Cat# 검색 (초성 가능)"></label>
        <div id="ord-info" class="summary small" ${product ? '' : 'hidden'}></div>
      </div>
      <div data-kind="new" hidden>
        <div class="grid2">
          <label>분류<select name="category">${options(categoryNames(), categoryNames()[0])}</select></label>
          <label>단위 *<input name="unit" list="unit-list" placeholder="병, kit, box…"></label>
        </div>
        <label>제품명 *<input name="item_name"></label>
        <div class="grid2">
          <label>회사 *<input name="company"></label>
          <label><span>Cat# * <small class="muted">(시료: 내부코드)</small></span><input name="cat_no">
            <span class="check-inline"><input type="checkbox" name="nocat" id="ord-nocat"> <label for="ord-nocat">Cat# 없음 (자동 코드)</label></span></label>
        </div>
        <label>규격/용량<input name="spec" placeholder="예: 500 µL, 100 rxn"></label>
      </div>
      <div class="grid2">
        <label><span>수량 * <small class="muted" id="ord-unit">${product ? `(${esc(product.unit)})` : ''}</small></span><input name="qty" type="number" step="any" min="0" required value="${suggested}" inputmode="decimal"></label>
        <label>긴급도<select name="urgency"><option>보통</option><option ${preset.urgent ? 'selected' : ''}>긴급</option></select></label>
      </div>
      <label>요청 사유<input name="reason" maxlength="200" value="${esc(preset.reason || '')}" placeholder="예: 재고 부족, 신규 실험"></label>
      <div class="grid2">
        <label><span id="ord-vendor-lab">희망 구매처</span><input name="vendor" maxlength="100"></label>
        <label>비고<input name="note" maxlength="200"></label>
      </div>
      ${store.schemaVersion >= DIRECT_SCHEMA ? `<div class="ord-direct">
        <label class="ord-direct-check"><input type="checkbox" name="placed"> <span><b>이미 주문했습니다</b> <small class="muted">요청 대기를 건너뛰고 바로 주문 중으로 등록</small></span></label>
        <div id="ord-direct-more" hidden>
          <div class="grid2">
            <label>단가(원)<input name="unit_price" type="number" step="any" min="0" inputmode="decimal"></label>
            <label>주문번호<input name="po_no" maxlength="100"></label>
            <label>도착 예정일<input name="expected_date" type="date"></label>
          </div>
          <div id="ord-dup" class="ord-dup small" hidden></div>
        </div>
      </div>` : ''}`,
    onOpen: (dlg) => {
      const f = dlg.querySelector('form');
      const info = dlg.querySelector('#ord-info');
      const showInfo = () => {
        info.hidden = !product;
        if (product) {
          info.innerHTML = `현재 사용 가능 ${stockText(product)}${product.min_stock > 0 ? ` · 최소재고 ${fmtQty(product.min_stock)}` : ''}${product.spec ? ` · ${esc(product.spec)}` : ''}`;
          dlg.querySelector('#ord-unit').textContent = `(${product.unit})`;
        }
      };
      const setKind = () => {
        const k = f.kind.value;
        $$('[data-kind]', dlg).forEach((el) => { el.hidden = el.dataset.kind !== k; });
      };
      const pk = attachProductPicker(f.product, { getProducts: () => products,
        onSelect: (p) => { product = p; showInfo(); dlg.dispatchEvent(new Event('ord-product')); },
        onCreate: (text) => { f.kind.value = 'new'; dlg.querySelector('input[name=kind][value=new]').checked = true; setKind(); f.item_name.value = text; f.company.focus(); } });
      if (product) pk.set(product);
      $$('input[name=kind]', dlg).forEach((r) => r.addEventListener('change', setKind));
      f.nocat.addEventListener('change', () => { f.cat_no.disabled = f.nocat.checked; if (f.nocat.checked) f.cat_no.value = ''; });
      setKind(); showInfo();
      // 이미 주문한 건: 발주 때 적던 칸을 같은 창에서 받고, 같은 제품의 진행 중 주문이 있으면 알림 (막지는 않음)
      if (f.placed) {
        const more = dlg.querySelector('#ord-direct-more'), dup = dlg.querySelector('#ord-dup');
        const btn = dlg.querySelector('button[type=submit]');
        let orders = null;
        const showDup = async () => {
          if (!f.placed.checked) return;
          if (!orders) { try { orders = await api().rpc('list_orders'); } catch { orders = []; } }
          const key = f.kind.value === 'existing' ? { product_id: product?.id } : { company: f.company.value, cat_no: f.cat_no.value };
          const list = key.product_id || key.cat_no ? openOrdersFor(orders, key) : [];
          dup.hidden = !list.length;
          dup.innerHTML = list.length ? `<b>같은 제품의 진행 중 주문이 ${list.length}건 있습니다.</b> 겹치는 주문이 아닌지 확인하세요.`
            + list.slice(0, 5).map((o) => `<div>#${o.id} ${o.status === '요청' ? '요청 대기' : '주문 중'} · ${fmtQty(o.qty)} ${esc(o.unit)} · ${esc(o.requester || '')} · ${fmtDate(o.requested_at)}</div>`).join('') : '';
        };
        const sync = () => {
          const on = f.placed.checked;
          more.hidden = !on;
          btn.textContent = on ? '주문 등록' : '요청하기';
          dlg.querySelector('#ord-vendor-lab').textContent = on ? '구매처' : '희망 구매처';
          if (on) showDup(); else dup.hidden = true;
        };
        f.placed.addEventListener('change', sync);
        f.product.addEventListener('change', showDup);
        dlg.addEventListener('ord-product', showDup);
        [f.company, f.cat_no].forEach((el) => el.addEventListener('change', showDup));
        $$('input[name=kind]', dlg).forEach((r) => r.addEventListener('change', showDup));
      }
    },
    onSubmit: async (f, d) => {
      const p = { qty: Number(d.qty), urgency: d.urgency, reason: d.reason, vendor: d.vendor, note: d.note };
      placed = !!d.placed;
      if (placed) Object.assign(p, { placed: true, unit_price: d.unit_price, po_no: d.po_no, expected_date: d.expected_date });
      if (d.kind === 'existing') {
        if (!product) throw new Error('목록에서 제품을 선택하세요. 목록에 없으면 "새 품목"을 고르세요.');
        p.product_id = product.id;
      } else {
        let cat = (d.cat_no || '').trim();   // 비어 있으면 DB 가 자동 코드(NC-)를 붙이거나, 이름이 같은 제품에 연결
        if (!cat && !d.nocat) throw new Error('Cat#를 입력하거나 "Cat# 없음"을 체크하세요.');
        if (!cat && !(store.schemaVersion >= 1)) cat = 'NC-' + Date.now().toString(36).toUpperCase();   // DB 갱신 전(이전 DB)에도 끊기지 않게
        Object.assign(p, { item_name: d.item_name, company: d.company, cat_no: cat, unit: d.unit, spec: d.spec, category: d.category });
      }
      return api().rpc('create_order', { p });
    },
  });
  if (id !== undefined) {
    toast(placed ? '주문을 등록했습니다. (주문 중)' : '주문 요청을 등록했습니다.');
    if (placed) refreshAlertBadge();
    return placed ? 'placed' : true;
  }
  return false;
}

// ---------- 주문 건 입고 ----------
async function receiveOrder(o) {
  const remain = Math.max(0, Number(o.qty) - Number(o.received_qty));
  const ok = await modal({
    title: `주문 #${o.id} 입고`, submitLabel: '입고', wide: true,
    body: `
      <div class="summary"><b>${esc(o.item_name)}</b> <span class="muted">${esc(o.company)} · ${esc(o.cat_no)}</span><br>
        주문 ${fmtQty(o.qty)} ${esc(o.unit)} · 입고됨 ${fmtQty(o.received_qty)} · <b>남은 수량 ${fmtQty(remain)}</b>
        ${o.product_id ? '' : '<br><span class="muted small">미등록 품목 → 입고 시 제품으로 자동 등록됩니다.</span>'}</div>
      <label><span>바코드 <small class="muted">(제조사 라벨을 스캔하면 Lot·유효기간 자동 입력)</small></span>
        <div class="row"><input name="barcode" placeholder="스캐너로 찍거나 카메라 버튼" autocomplete="off">${scanButton()}</div></label>
      <div class="grid2">
        <label>Lot<input name="lot_no"></label>
        <label>유효기간<input name="expiry_date" type="date"></label>
        <label>보관위치 *<select name="location_id" required>${locationOptions('', { blank: '선택하세요' })}</select></label>
        <label>수량 * (${esc(o.unit)})<input name="qty" type="number" step="any" min="0" required value="${remain || ''}" inputmode="decimal"></label>
        <label>관리상태<select name="status">${options(STATUSES, '미개봉')}</select></label>
        <label>비고<input name="note" maxlength="200"></label>
      </div>`,
    onOpen: (dlg) => attachScan(dlg, { onResult: (r) => {
      const f = dlg.querySelector('form');
      if (r.lot) f.lot_no.value = r.lot;
      if (r.expiry) f.expiry_date.value = r.expiry;
    } }),
    onSubmit: async (f, d) => {
      const qty = Number(d.qty);
      // 주문 수량을 넘는 입고는 막지 않되(실제로 더 올 수 있음) 오타일 수 있으니 한 번 확인
      if (qty > remain + 1e-9 && !(await confirmBox('주문 수량 초과',
        `남은 수량은 <b>${fmtQty(remain)} ${esc(o.unit)}</b> 인데 <b>${fmtQty(qty)} ${esc(o.unit)}</b> 을(를) 입고하려고 합니다. 맞습니까?`, { label: '그대로 입고' }))) return false;
      if (!(await confirmLargeQty(qty, o.unit))) return false;
      if (!(await confirmNotCounting([d.location_id]))) return false;
      return api().rpc('receive_order', { p_order: o.id, p: {
        qty, lot_no: d.lot_no, expiry_date: d.expiry_date, location_id: Number(d.location_id), status: d.status, note: d.note } });
    },
  });
  if (ok !== undefined) { toast('입고 처리했습니다.'); refreshAlertBadge(); return true; }
  return false;
}

// ---------- 여러 건 발주 (확인 목록에서 수량·단가·구매처 확인) ----------
async function placeOrders(list) {
  const dupKey = (o) => o.product_id ?? `${o.company}|${o.cat_no}`;
  const counts = list.reduce((m, o) => m.set(dupKey(o), (m.get(dupKey(o)) || 0) + 1), new Map());
  const ok = await modal({
    title: `발주 확인 (${list.length}건)`, submitLabel: `${list.length}건 발주`, wide: true,
    body: `
      <p class="hint">수량·단가를 확인하고 발주하세요. 구매처·주문번호는 공통으로 한 번 입력하고, 다른 줄만 따로 바꾸면 됩니다. 발주하면 <b>주문중</b>으로 바뀌고 발주자로 기록됩니다.</p>
      <div class="grid2">
        <label>구매처 (공통)<input name="vendor" maxlength="100" value="${esc(list.find((o) => o.vendor)?.vendor || '')}"></label>
        <label>주문번호 (공통)<input name="po_no" maxlength="100"></label>
        <label>도착 예정일<input name="expected_date" type="date"></label>
        <label>메모<input name="note" maxlength="200"></label>
      </div>
      <div class="table-wrap"><table class="table compact cardify place-table"><thead><tr>
        <th>품목</th><th>요청</th><th class="num">발주 수량</th><th class="num">단가(원)</th><th>구매처(개별)</th></tr></thead><tbody>
        ${list.map((o) => `<tr data-id="${o.id}">
          <td class="card-title"><b>${esc(o.item_name)}</b> ${o.urgency === '긴급' ? '<span class="badge red">긴급</span>' : ''}
            ${counts.get(dupKey(o)) > 1 ? '<span class="badge orange" title="같은 제품 요청이 여러 건입니다. 합칠지 확인하세요.">중복 요청</span>' : ''}
            <div class="muted small">${esc(o.company)} · ${esc(o.cat_no)}${orderStock(o)}</div></td>
          <td data-label="요청" class="small">${esc(o.requester || '')} · ${fmtQty(o.qty)} ${esc(o.unit)}${o.reason ? `<div class="muted">${esc(o.reason)}</div>` : ''}</td>
          <td data-label="발주 수량 (${esc(o.unit)})" class="num"><input class="qty-in" data-f="qty" type="number" step="any" min="0" value="${o.qty}" inputmode="decimal"></td>
          <td data-label="단가(원)" class="num"><input class="qty-in" data-f="unit_price" type="number" step="any" min="0" value="${o.unit_price ?? ''}" inputmode="decimal"></td>
          <td data-label="구매처(개별)"><input data-f="vendor" placeholder="공통" value="${esc(o.vendor || '')}"></td>
        </tr>`).join('')}</tbody></table></div>`,
    onSubmit: (f, d) => {
      const items = [...f.querySelectorAll('tbody tr[data-id]')].map((tr) => {
        const v = (k) => tr.querySelector(`[data-f=${k}]`).value.trim();
        if (!(Number(v('qty')) > 0)) throw new Error('발주 수량은 0보다 커야 합니다.');
        return { id: Number(tr.dataset.id), qty: Number(v('qty')), unit_price: v('unit_price'), vendor: v('vendor') };
      });
      return api().rpc('place_orders', { p: { vendor: d.vendor, po_no: d.po_no, expected_date: d.expected_date, note: d.note, items } });
    },
  });
  if (ok !== undefined) { toast(`${list.length}건 발주했습니다. (주문중)`); refreshAlertBadge(); return true; }
  return false;
}

// ---------- 취소 / 마감 / 요청 수정 ----------
async function act(o, action) {
  const mine = o.requested_by === store.me.id;
  const forms = {
    cancel: { title: '주문 취소', label: '취소 처리', danger: true,
      body: `<label>사유${mine ? '' : ' *'}<input name="note" maxlength="200" ${mine ? '' : 'required'} placeholder="${mine ? '(선택)' : '다른 사람의 요청은 사유 필수'}"></label>` },
    close: { title: '입고 마감', label: '마감',
      body: `<p>입고 ${fmtQty(o.received_qty)} / ${fmtQty(o.qty)} ${esc(o.unit)} 상태로 마감합니다. 나머지는 들어오지 않는 것으로 처리됩니다.</p>
        <label>사유 *<input name="note" required maxlength="200" placeholder="예: 나머지 품절, 단종"></label>` },
    edit: { title: '요청 수정', label: '저장', body: `
      <div class="grid2">
        <label>수량 (${esc(o.unit)})<input name="qty" type="number" step="any" min="0" value="${o.qty}" required></label>
        <label>긴급도<select name="urgency"><option ${o.urgency === '보통' ? 'selected' : ''}>보통</option><option ${o.urgency === '긴급' ? 'selected' : ''}>긴급</option></select></label>
      </div>
      <label>요청 사유<input name="reason" maxlength="200" value="${esc(o.reason)}"></label>
      <label>희망 구매처<input name="vendor" maxlength="100" value="${esc(o.vendor)}"></label>
      <label>비고<input name="note" maxlength="200" value="${esc(o.note)}"></label>` },
  };
  const cfg = forms[action];
  const ok = await modal({ title: `${cfg.title} · 주문 #${o.id}`, submitLabel: cfg.label, danger: cfg.danger,
    body: `<div class="summary small"><b>${esc(o.item_name)}</b> · ${fmtQty(o.qty)} ${esc(o.unit)} · 요청 ${esc(o.requester || '')}</div>` + cfg.body,
    onSubmit: (f, d) => api().rpc('order_action', { p_id: o.id, p_action: action, p: d }) });
  if (ok !== undefined) { toast(`${cfg.title} 완료`); return true; }
  return false;
}

// ---------- 관리자 정정 / 삭제 (모두 기록) ----------
async function adminFix(o) {
  const people = await api().rpc('list_people');
  const sel = (name, cur) => `<select name="${name}">${people.map((u) => `<option value="${u.id}" ${u.id === cur ? 'selected' : ''}>${esc(u.name)}${u.active ? '' : ' (미사용)'}</option>`).join('')}</select>`;
  let deleted = false;
  const ok = await modal({
    title: `관리자 정정 · 주문 #${o.id}`, submitLabel: '정정 저장', wide: true,
    body: `
      <p class="hint">오기·발주자 정보 등을 바로잡습니다. 바뀐 항목은 <b>이전 → 이후</b>로 진행 이력에 남습니다. 입고된 수량은 여기서 바꾸지 않습니다(재고의 실사 조정 이용).</p>
      <div class="summary small"><b>${esc(o.item_name)}</b> · ${orderBadge(o.status)} · 입고 ${fmtQty(o.received_qty)} / ${fmtQty(o.qty)} ${esc(o.unit)}</div>
      <div class="grid2">
        <label>수량 (${esc(o.unit)})<input name="qty" type="number" step="any" min="0" value="${o.qty}"></label>
        <label>단위<input name="unit" list="unit-list" maxlength="20" value="${esc(o.unit)}"></label>
        <label>긴급도<select name="urgency"><option ${o.urgency === '보통' ? 'selected' : ''}>보통</option><option ${o.urgency === '긴급' ? 'selected' : ''}>긴급</option></select></label>
        <label>요청자${sel('requested_by', o.requested_by)}</label>
        <label>발주자${o.ordered_by ? sel('ordered_by', o.ordered_by) : '<input disabled value="(아직 발주 전)">'}</label>
        <label>구매처<input name="vendor" value="${esc(o.vendor)}"></label>
        <label>주문번호<input name="po_no" value="${esc(o.po_no)}"></label>
        <label>단가 (원)<input name="unit_price" type="number" step="any" min="0" value="${o.unit_price ?? ''}"></label>
        <label>도착 예정일<input name="expected_date" type="date" value="${esc(fmtDate(o.expected_date))}"></label>
      </div>
      <label>정정 사유 *<input name="note" required maxlength="200" placeholder="예: 수량 오기, 발주자 잘못 기록"></label>
      ${o.status !== '삭제' && Number(o.received_qty) === 0 ? `<div class="danger-zone"><span>잘못 등록된 주문이면 삭제할 수 있습니다 (목록에서 숨김, 기록은 보존).</span>
        <button type="button" class="btn sm danger-outline" id="adm-del">주문 삭제</button></div>` : ''}`,
    onOpen: (dlg) => {
      dlg.querySelector('#adm-del')?.addEventListener('click', async () => {
        const r = await modal({ title: `주문 #${o.id} 삭제`, submitLabel: '삭제', danger: true,
          body: `<p><b>${esc(o.item_name)}</b> 주문을 삭제합니다. 일반 사용자 목록에서 사라지고, 관리자는 '전체' 탭에서 볼 수 있습니다.</p>
            <label>삭제 사유 *<input name="note" required maxlength="200"></label>`,
          onSubmit: (f, d) => api().rpc('order_action', { p_id: o.id, p_action: 'delete', p: d }) });
        if (r !== undefined) { deleted = true; dlg.close(); }
      });
    },
    onSubmit: (f, d) => api().rpc('order_action', { p_id: o.id, p_action: 'admin_fix', p: d }),
  });
  if (deleted) { toast('주문을 삭제했습니다.'); return true; }
  if (ok !== undefined) { toast('정정했습니다. 진행 이력에 기록되었습니다.'); return true; }
  return false;
}

function actionButtons(o) {
  const mine = o.requested_by === store.me.id;
  const b = [];
  if (o.status === '요청') {
    b.push(['order', '발주', 'primary']);
    if (mine) b.push(['edit', '수정', '']);
    b.push(['cancel', '취소', '']);
  } else if (o.status === '주문중') {
    b.push(['receive', '입고', 'primary']);
    if (Number(o.received_qty) > 0) b.push(['close', '마감', '']);
    else b.push(['cancel', '취소', '']);
  }
  if (isAdmin()) b.push(['fix', '정정', 'ghost']);
  return b.map(([a, l, c]) => `<button class="btn sm ${c}" data-act="${a}">${l}</button>`).join('');
}

async function showOrder(o) {
  const d = await api().rpc('get_order', { p_id: o.id });
  await modal({
    title: `주문 #${o.id}`, wide: true, cancelLabel: '닫기',
    body: `
      <div class="summary">
        ${orderBadge(d.status)} ${d.urgency === '긴급' ? '<span class="badge red">긴급</span>' : ''} <b>${esc(d.item_name)}</b>
        <span class="muted">${esc(d.company)} · ${esc(d.cat_no)}${d.spec ? ' · ' + esc(d.spec) : ''}</span><br>
        수량 <b>${fmtQty(d.received_qty)} / ${fmtQty(d.qty)} ${esc(d.unit)}</b> 입고
        ${d.requested_qty !== null && Number(d.requested_qty) !== Number(d.qty) ? ` <span class="muted">(요청 ${fmtQty(d.requested_qty)})</span>` : ''}
        · 요청 ${esc(d.requester || '-')}${d.orderer ? ` · 발주 ${esc(d.orderer)}` : ''}
        ${d.vendor ? `<br>구매처 ${esc(d.vendor)}` : ''}${d.po_no ? ` · 주문번호 ${esc(d.po_no)}` : ''}
        ${d.unit_price !== null ? ` · 단가 ${won(d.unit_price)} (합계 ${won(d.unit_price * d.qty)})` : ''}
        ${d.expected_date ? ` · 도착예정 ${esc(fmtDate(d.expected_date))}` : ''}
        ${d.reason ? `<div class="muted">사유: ${esc(d.reason)}</div>` : ''}${d.note ? `<div class="muted">비고: ${esc(d.note)}</div>` : ''}
      </div>
      <h4>진행 이력</h4>
      <ul class="timeline">${d.events.map((e) => `<li><span class="dot ${EVENT_CLS[e.action] || 'gray'}"></span><div>
        <b>${esc(e.action)}</b> ${e.note ? `<span class="muted">· ${esc(e.note)}</span>` : ''}
        <div class="muted small">${fmtDateTime(e.created_at)} · ${esc(e.user_name)}</div></div></li>`).join('')}</ul>
      ${d.receipts.length ? `<h4>입고 내역</h4><ul class="list small">${d.receipts.map((r) => `<li>${fmtQty(r.qty)} ${esc(d.unit)} · Lot ${esc(r.lot_no || '-')}
        ${r.expiry_date ? ` · ${esc(fmtDate(r.expiry_date))}` : ''} → ${esc(r.location)} <span class="muted">· ${fmtDateTime(r.created_at)} · ${esc(r.user_name)}</span></li>`).join('')}</ul>` : ''}`,
  });
}

const TABS = {
  request: { label: '요청 대기', test: (o) => o.status === '요청', empty: '발주를 기다리는 요청이 없습니다.' },
  ordering: { label: '주문 중', test: (o) => o.status === '주문중', empty: '입고를 기다리는 주문이 없습니다.' },
  done: { label: '완료·취소', test: (o) => ['입고완료', '취소', '삭제'].includes(o.status), empty: '완료된 주문이 없습니다.' },
  all: { label: '전체', test: () => true, empty: '주문이 없습니다.' },
};

export async function render(root) {
  root.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <div class="tabs inline">${Object.entries(TABS).map(([k, t]) => `<button data-tab="${k}">${t.label} <span class="tab-n" data-n="${k}"></span></button>`).join('')}</div>
        <input id="o-q" type="search" placeholder="품목, 회사, Cat#, 구매처, 요청자 검색" value="${esc(state.q)}">
        <button class="btn" id="o-xlsx">${icon('download', 16)} 엑셀</button>
        <button class="btn primary" id="o-new">${icon('plus', 16)} 주문 요청</button>
      </div>
      <p class="hint">흐름: <b>주문 요청</b>(누구나) → 요청 대기에서 여러 건 체크 후 <b>선택 발주</b>(누구나, 수량 확인) → <b>주문 중</b> → <b>입고</b>(나눠서 입고 가능) → 입고완료${store.schemaVersion >= DIRECT_SCHEMA ? '<br>본인이 이미 주문한 건은 주문 요청 창에서 <b>이미 주문했습니다</b>를 체크하면 바로 주문 중으로 등록됩니다.' : ''}</p>
      <div id="o-bulk" class="bulk-bar" hidden></div>
      <div id="o-list"></div>
    </section>`;

  let rows = [];
  const sel = new Set();
  const load = async () => { const r = await api().rpc('list_orders'); if (!root.isConnected) return; rows = r; for (const id of [...sel]) if (!rows.some((o) => o.id === id && o.status === '요청')) sel.delete(id); draw(); };
  const filtered = () => {
    const q = state.q.trim().toLowerCase();
    return rows.filter((o) => TABS[state.tab].test(o) &&
      (!q || [o.item_name, o.company, o.cat_no, o.vendor, o.po_no, o.requester, o.orderer].some((v) => String(v || '').toLowerCase().includes(q))));
  };
  const drawBulk = () => {
    const bar = $('#o-bulk');
    const can = state.tab === 'request' && filtered().length > 0;
    bar.hidden = !can;
    if (!can) return;
    bar.innerHTML = `<label class="check"><input type="checkbox" id="o-all" ${filtered().every((o) => sel.has(o.id)) ? 'checked' : ''}> 전체 선택</label>
      <span class="muted small">${sel.size}건 선택</span>
      <button class="btn primary" id="o-place" ${sel.size ? '' : 'disabled'}>${icon('cart', 16)} 선택 발주 (${sel.size})</button>`;
  };
  const draw = () => {
    if (!root.isConnected) return;   // 다른 화면으로 이동했으면 그리지 않음
    $$('.tabs.inline button', root).forEach((b) => b.classList.toggle('sel', b.dataset.tab === state.tab));
    for (const [k, t] of Object.entries(TABS)) { const n = rows.filter(t.test).length; const el = root.querySelector(`[data-n=${k}]`); if (el) el.textContent = k === 'all' || k === 'done' ? '' : (n || ''); }
    const list = filtered();
    const pick = state.tab === 'request';
    $('#o-list').innerHTML = list.length ? `
      <div class="table-wrap"><table class="table cardify" id="o-table">
        <thead><tr>${pick ? '<th></th>' : ''}<th>상태</th><th>품목</th><th class="num">수량</th><th>요청</th><th>발주</th><th></th></tr></thead>
        <tbody>${list.map((o) => `<tr data-id="${o.id}" class="clickable ${sel.has(o.id) ? 'picked' : ''}">
          ${pick ? `<td class="pick-cell"><input type="checkbox" class="o-pick" ${sel.has(o.id) ? 'checked' : ''} aria-label="선택"></td>` : ''}
          <td data-label="상태">${orderBadge(o.status)} ${o.urgency === '긴급' ? '<span class="badge red">긴급</span>' : ''}<div class="muted small">#${o.id}</div></td>
          <td data-label="품목" class="card-title"><b>${esc(o.item_name)}</b>${o.product_id ? '' : ' <span class="badge gray">신규</span>'}
            <div class="muted small">${esc(o.company)} · ${esc(o.cat_no)}${orderStock(o)}</div></td>
          <td data-label="수량" class="num">${qtyUnit(o.qty, o.unit)}${Number(o.received_qty) > 0 ? `<div class="qu-extra"><span class="qu"><span class="muted small">입고 ${fmtQty(o.received_qty)}</span> <span class="qu-u"></span></span></div>` : ''}</td>
          <td data-label="요청" class="small">${esc(o.requester || '')}<div class="muted">${fmtDate(o.requested_at)}</div>${o.reason ? `<div class="muted">${esc(o.reason)}</div>` : ''}</td>
          <td data-label="발주" class="small">${o.orderer ? `${esc(o.orderer)} · ${fmtDate(o.ordered_at)}` : '-'}${o.vendor ? `<div class="muted">${esc(o.vendor)}${o.po_no ? ' · ' + esc(o.po_no) : ''}</div>` : ''}${o.expected_date ? `<div class="muted">도착예정 ${esc(fmtDate(o.expected_date))}</div>` : ''}</td>
          <td class="card-actions"><div class="actions">${actionButtons(o)}</div></td>
        </tr>`).join('')}</tbody></table></div>`
      : `<div class="empty-state">${icon('check', 28)}<p>${TABS[state.tab].empty}</p></div>`;
    drawBulk();
  };

  root.querySelector('.tabs.inline').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) { state.tab = b.dataset.tab; draw(); } });
  $('#o-q').addEventListener('input', debounce((e) => { state.q = e.target.value; draw(); }));
  $('#o-new').addEventListener('click', async () => {
    const r = await openOrderRequest();
    if (r === 'placed') state.tab = 'ordering';   // 바로 주문한 건은 주문 중 탭에 있으므로 그 탭을 보여 줌
    if (r) load();
  });
  $('#o-xlsx').addEventListener('click', () => exportOrders(filtered(), `주문 목록 (${TABS[state.tab].label})`).catch((err) => toast(err.message, 'error')));
  $('#o-bulk').addEventListener('change', (e) => {
    if (e.target.id !== 'o-all') return;
    filtered().forEach((o) => (e.target.checked ? sel.add(o.id) : sel.delete(o.id)));
    draw();
  });
  $('#o-bulk').addEventListener('click', async (e) => {
    if (!e.target.closest('#o-place')) return;
    const list = rows.filter((o) => sel.has(o.id));
    if (await placeOrders(list)) { sel.clear(); state.tab = 'ordering'; load(); }
  });
  $('#o-list').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const o = rows.find((x) => x.id === Number(tr.dataset.id));
    if (e.target.closest('.pick-cell')) {
      if (!e.target.classList.contains('o-pick')) { const cb = tr.querySelector('.o-pick'); cb.checked = !cb.checked; }
      const cb = tr.querySelector('.o-pick');
      cb.checked ? sel.add(o.id) : sel.delete(o.id);
      tr.classList.toggle('picked', cb.checked); drawBulk();
      return;
    }
    const b = e.target.closest('[data-act]');
    if (!b) { await showOrder(o); return; }
    let changed = false;
    if (b.dataset.act === 'order') changed = await placeOrders([o]);
    else if (b.dataset.act === 'receive') changed = await receiveOrder(o);
    else if (b.dataset.act === 'fix') changed = await adminFix(o);
    else changed = await act(o, b.dataset.act);
    if (changed) load();
  });

  await load();
}
