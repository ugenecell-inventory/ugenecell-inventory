// 제품 목록 (제품별 총 재고 / 최소재고)
import { store, isAutoCat, hashParam, isLowStock, qtyUnit, stockText, esc, $, fmtQty, fmtDateTime, options, categoryFilterOptions, matchCategory, catTag, debounce, expiryBadge, statusBadge, locationPath, modal } from '../ui.js';
import { icon } from '../icons.js';
import { registerByBarcode, bulkBarcodeRegister } from '../barcode-register.js';
import { openOrderRequest } from './orders.js';
import { auditList } from './history.js';
import { openFefoIssue, openProductModal, actionSelect, runAction } from '../actions.js';

const state = { q: '', category: '', low: false, inactive: false, auto: false };

export async function render(root) {
  if (hashParam('todo') === 'cat') state.auto = true;   // 대시보드의 "정리 필요"에서 옴
  root.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <input id="p-q" type="search" placeholder="제품명, 회사, Cat#, CAS 검색" value="${esc(state.q)}">
        <select id="p-cat">${categoryFilterOptions(state.category)}</select>
        <label class="check"><input type="checkbox" id="p-low" ${state.low ? 'checked' : ''}> 부족만</label>
        <label class="check"><input type="checkbox" id="p-inactive" ${state.inactive ? 'checked' : ''}> 미사용 포함</label>
        <label class="check" title="Cat# 없이 등록되어 자동 코드(NC-)가 붙은 제품. 진짜 Cat#를 알게 되면 제품을 눌러 '제품 정보 수정'에서 넣으세요."><input type="checkbox" id="p-auto" ${state.auto ? 'checked' : ''}> Cat# 없음 <span id="p-auto-n"></span></label>
        <button class="btn" id="p-scan" title="박스 바코드를 찍어 제품 등록 (입고 없이)">${icon('camera', 16)} 바코드로 등록</button>
        <button class="btn" id="p-bulk" title="여러 박스를 연달아 찍어 한 번에 등록">${icon('barcode', 16)} 연속 스캔 등록</button>
        <button class="btn primary" id="p-new">${icon('plus', 16)} 새 제품</button>
      </div>
      <div id="p-count" class="muted small"></div>
      <div class="table-wrap"><table class="table cardify" id="p-table">
        <thead><tr><th>분류</th><th>제품명</th><th>회사</th><th>Cat#</th><th>규격</th><th class="num" title="만료·보류·폐기대기 제외">사용 가능</th><th class="num">최소</th><th></th></tr></thead>
        <tbody><tr><td colspan="8" class="muted">불러오는 중…</td></tr></tbody>
      </table></div>
    </section>`;

  let rows = [];
  const load = async () => { const r = await store.api.rpc('list_products'); if (!root.isConnected) return; rows = r; draw(); };   // 다른 화면으로 이동했으면 그리지 않음
  const isLow = isLowStock;
  const draw = () => {
    if (!root.isConnected) return;
    const q = state.q.trim().toLowerCase();
    const list = rows.filter((p) => (state.inactive || p.active) && matchCategory(state.category, p.category, p.subcategory) &&
      (!state.low || isLow(p)) && (!state.auto || isAutoCat(p.cat_no)) &&
      (!q || [p.name, p.company, p.cat_no, p.cas_no, p.spec, p.category, p.subcategory, p.gtin].some((v) => String(v || '').toLowerCase().includes(q))));
    const autoN = rows.filter((p) => p.active && isAutoCat(p.cat_no)).length;
    $('#p-auto-n').textContent = autoN ? `(${autoN})` : '';
    $('#p-count').textContent = `${list.length}개 제품${state.auto ? ' · Cat# 없이 등록된 제품입니다. 진짜 Cat#를 알면 제품을 눌러 "제품 정보 수정"에서 넣으세요.' : ''}`;
    $('#p-table tbody').innerHTML = list.length ? list.map((p) => `
      <tr data-id="${p.id}" class="clickable ${p.active ? '' : 'inactive'}">
        <td class="hide-card">${catTag(p.category, p.subcategory)}</td>
        <td class="card-title"><span class="show-card">${catTag(p.category, p.subcategory)}</span> <b>${esc(p.name)}</b>${p.hazard ? ` <span class="badge red" title="유해성">${esc(p.hazard)}</span>` : ''}${p.merged_into ? ' <span class="badge gray">합쳐짐</span>' : p.active ? '' : ' <span class="badge gray">미사용</span>'}</td>
        <td data-label="회사">${esc(p.company)}</td><td data-label="Cat#">${isAutoCat(p.cat_no) ? `<span class="muted" title="Cat# 없이 등록 (자동 코드 ${esc(p.cat_no)})">없음</span>` : esc(p.cat_no)}</td><td data-label="규격" class="small">${esc(p.spec)}</td>
        <td data-label="사용 가능" class="num ${isLow(p) ? 'low' : ''}">${stockText(p, { table: true })}</td>
        <td data-label="최소" class="num muted">${p.min_stock > 0 ? fmtQty(p.min_stock) : '-'}</td>
        <td class="card-actions">${isLow(p) ? '<span class="badge red">부족</span>' : ''}</td>
      </tr>`).join('') : `<tr><td colspan="8" class="muted center">제품이 없습니다.</td></tr>`;
  };

  $('#p-q').addEventListener('input', debounce((e) => { state.q = e.target.value; draw(); }));
  $('#p-cat').addEventListener('change', (e) => { state.category = e.target.value; draw(); });
  $('#p-low').addEventListener('change', (e) => { state.low = e.target.checked; draw(); });
  $('#p-inactive').addEventListener('change', (e) => { state.inactive = e.target.checked; draw(); });
  $('#p-auto').addEventListener('change', (e) => { state.auto = e.target.checked; draw(); });
  $('#p-new').addEventListener('click', async () => { if (await openProductModal()) load(); });
  $('#p-scan').addEventListener('click', async () => { if (await registerByBarcode()) load(); });
  $('#p-bulk').addEventListener('click', async () => { if (await bulkBarcodeRegister()) load(); });
  $('#p-table tbody').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const p = rows.find((x) => x.id === Number(tr.dataset.id));
    if (await showProduct(p)) load();
  });

  await load();
}

// 제품 상세: 정보 + 위치별 재고 + 최근 기록
export async function showProduct(p) {
  const [stock, tx, pAudit, lotAudit] = await Promise.all([
    store.api.rpc('list_stock'),
    store.api.rpc('list_transactions', { p_product: p.id, p_limit: 30 }),
    store.api.rpc('list_audit', { p_entity: '제품', p_entity_id: String(p.id), p_limit: 200 }),
    store.api.rpc('list_audit', { p_entity: 'Lot', p_limit: 2000 }),
  ]);
  const mine = stock.filter((s) => s.product_id === p.id);
  const lotIds = new Set(mine.map((s) => String(s.lot_id)));
  const audits = [...pAudit, ...lotAudit.filter((a) => lotIds.has(a.entity_id))].sort((a, b) => b.id - a.id);
  let changed = false;
  await modal({
    title: p.name, wide: true, cancelLabel: '닫기',
    body: `
      <div class="summary">
        ${catTag(p.category, p.subcategory)} ${esc(p.company)} · Cat# <b>${esc(p.cat_no)}</b>${p.spec ? ' · ' + esc(p.spec) : ''}<br>
        ${p.cas_no ? `CAS ${esc(p.cas_no)} · ` : ''}${p.hazard ? `유해성 <b>${esc(p.hazard)}</b> · ` : ''}
        사용 가능 ${stockText(p)}${p.min_stock > 0 ? ` / 최소 ${fmtQty(p.min_stock)}` : ''}
        ${p.description ? `<div class="muted">${esc(p.description)}</div>` : ''}
        ${p.note ? `<div class="muted">비고: ${esc(p.note)}</div>` : ''}
        ${p.merged_into ? '<div class="warn-text">다른 제품에 합쳐진 제품입니다. 재고와 주문은 남긴 제품에 있습니다. (되돌리기: 관리 > 제품 정리 > 합치기 기록)</div>' : ''}
      </div>
      <div class="row-between"><h4>Lot · 위치별 재고</h4><div class="row"><button type="button" class="btn sm" id="pd-again">다시 입고</button><button type="button" class="btn sm" id="pd-order">주문 요청</button><button type="button" class="btn sm" id="pd-fefo">FEFO 출고</button><button type="button" class="btn sm" id="pd-edit">제품 정보 수정</button>${store.me.role === 'admin' && p.active && !p.merged_into ? '<button type="button" class="btn sm" id="pd-merge" title="같은 제품이 따로 등록되어 있으면 하나로 합칩니다 (관리 > 제품 정리)">다른 제품과 합치기</button>' : ''}</div></div>
      <div class="table-wrap"><table class="table compact" id="pd-stock">
        <thead><tr><th>Lot</th><th>유효기간</th><th>상태</th><th>위치</th><th class="num">수량</th><th></th></tr></thead>
        <tbody>${mine.length ? mine.map((s, i) => `<tr data-i="${i}">
          <td>${esc(s.lot_no || '-')}${s.parent_lot_id ? ' <span class="muted small">(소분)</span>' : ''}</td><td>${expiryBadge(s.expiry_date)}</td>
          <td>${statusBadge(s.status)}</td><td class="small">${esc(locationPath(s.location_id))}</td>
          <td class="num">${qtyUnit(s.qty, s.unit)}</td><td>${actionSelect()}</td></tr>`).join('')
          : '<tr><td colspan="6" class="muted center">재고 없음</td></tr>'}</tbody>
      </table></div>
      <h4>최근 기록</h4>
      <ul class="list small">${tx.length ? tx.map((t) => `<li><span class="badge gray">${esc(t.type)}</span> ${fmtQty(t.qty)} ${esc(t.unit)}${t.type === '소분' ? ` → ${fmtQty(t.child_qty)} ${esc(t.child_unit)}` : ''}
        ${t.from_path ? esc(t.from_path) : ''}${t.to_path && t.to_path !== t.from_path ? ' → ' + esc(t.to_path) : ''}
        ${t.note ? `<span class="muted">· ${esc(t.note)}</span>` : ''}<br><span class="muted">${fmtDateTime(t.created_at)} · ${esc(t.user_name)}</span></li>`).join('')
        : '<li class="muted">기록 없음</li>'}</ul>
      <details class="audit-box"><summary>변경 이력 (${audits.length}건) <span class="muted small">제품 정보·Lot 수정</span></summary>${auditList(audits.slice(0, 30), { showEntity: true })}</details>`,
    onOpen: (dlg) => {
      dlg.querySelector('#pd-again').addEventListener('click', () => { dlg.close(); location.hash = `#/receive?product=${p.id}`; });
      dlg.querySelector('#pd-order').addEventListener('click', async () => { if (await openOrderRequest({ product_id: p.id })) dlg.close(); });
      dlg.querySelector('#pd-fefo').addEventListener('click', async () => {
        if (await openFefoIssue({ product_id: p.id })) { changed = true; dlg.close(); }
      });
      dlg.querySelector('#pd-merge')?.addEventListener('click', () => { dlg.close(); location.hash = `#/admin?tab=merge&p=${p.id}`; });
      dlg.querySelector('#pd-edit').addEventListener('click', async () => {
        if (await openProductModal(p)) { changed = true; dlg.close(); }
      });
      dlg.querySelector('#pd-stock').addEventListener('change', async (e) => {
        if (!e.target.classList.contains('action-select')) return;
        const key = e.target.value; e.target.value = '';
        if (key && await runAction(key, mine[e.target.closest('tr').dataset.i])) { changed = true; dlg.close(); }
      });
    },
  });
  return changed;
}
