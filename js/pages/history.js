// 기록: 입출고 기록 / 변경 이력 / Lot 추적
import { TYPE_COLOR } from './dashboard.js';
import { exportTransactions, exportAudit, exportLotTrace } from '../exports.js';
import { openReturn, returnReady, returnableQty } from '../actions.js';
import { store, esc, $, $$, fmtQty, fmtDate, fmtDateTime, today, options, TX_TYPES, debounce, toast, catTag, statusBadge, expiryBadge, qtyUnit } from '../ui.js';

// auto: 기간을 직접 바꾸기 전까지는 화면을 열 때마다 '최근 30일 ~ 오늘'로 다시 맞춤 (탭을 밤새 열어 둬도 오늘 기록이 보이도록)
const state = { mode: 'tx', from: today(-30), to: today(), auto: true, type: '', entity: '', q: '', lotQ: '' };
export const AUDIT_ENTITIES = ['제품', 'Lot', '장비', '보관위치', '분류', '사용자', '설정'];
const ENTITY_CLS = { 제품: 'blue', Lot: 'purple', 장비: 'red', 보관위치: 'green', 분류: 'orange', 사용자: 'gray', 설정: 'gray' };

export function auditList(rows, { showEntity = true } = {}) {
  return rows.length ? `<ul class="timeline audit">${rows.map((a) => `<li>
      <span class="dot ${ENTITY_CLS[a.entity] || 'gray'}"></span>
      <div class="grow">${showEntity ? `<span class="badge ${ENTITY_CLS[a.entity] || 'gray'}">${esc(a.entity)}</span> ` : ''}<b>${esc(a.entity_label)}</b> · ${esc(a.action)}
        ${a.detail ? `<div class="audit-detail">${esc(a.detail).replaceAll(' / ', '<br>')}</div>` : ''}
        <div class="muted small">${fmtDateTime(a.created_at)} · ${esc(a.user_name || '-')}</div></div></li>`).join('')}</ul>`
    : '<p class="muted">변경 이력이 없습니다.</p>';
}

const purposeNote = (t) => [t.purpose ? `<span class="purpose">${esc(t.purpose)}</span>` : '', esc(t.note || '')].filter(Boolean).join(' ');

export async function render(root) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  const startLot = params.get('lot');
  if (startLot) state.mode = 'lot';
  if (state.auto) { state.from = today(-30); state.to = today(); }

  root.innerHTML = `
    <div class="tabs"><button data-mode="tx">입출고 기록</button><button data-mode="audit">변경 이력</button><button data-mode="lot">Lot 추적</button></div>
    <section class="card" id="h-card"></section>`;
  const card = $('#h-card');
  // 탭을 빨리 바꾸거나 화면을 떠난 뒤 늦게 도착한 응답이 지금 화면을 건드리지 못하게 함
  let view = 0;
  const stale = (my) => my !== view || !root.isConnected;
  const setTabs = () => $$('.tabs [data-mode]', root).forEach((b) => b.classList.toggle('sel', b.dataset.mode === state.mode));

  // ---------- 입출고 기록 / 변경 이력 ----------
  const renderList = async () => {
    const my = ++view;
    const isTx = state.mode === 'tx';
    card.innerHTML = `
      <div class="toolbar">
        <label class="inline">기간 <input type="date" id="h-from" value="${state.from}"> ~ <input type="date" id="h-to" value="${state.to}"></label>
        <select id="h-type">${isTx ? options(TX_TYPES, state.type, '전체 유형') : options(AUDIT_ENTITIES, state.entity, '전체 대상')}</select>
        <input id="h-q" type="search" value="${esc(state.q)}" placeholder="${isTx ? '제품, Lot, 용도, 사용자, 비고 검색' : '대상 이름, 변경 내용, 사용자 검색'}">
        <button class="btn" id="h-xlsx">엑셀 내보내기</button>
      </div>
      ${isTx ? '' : '<p class="hint">제품·Lot·보관위치·분류·사용자·설정의 등록과 수정 내용이 "이전 → 이후"로 남습니다. 기록은 수정하거나 지울 수 없습니다.</p>'}
      <div id="h-count" class="muted small"></div>
      <div id="h-body"><div class="loading"><span class="spinner"></span>불러오는 중…</div></div>`;
    let rows = isTx
      ? await store.api.rpc('list_transactions', { p_from: state.from || null, p_to: state.to || null, p_limit: 5000 })
      : await store.api.rpc('list_audit', { p_from: state.from || null, p_to: state.to || null, p_limit: 5000 });
    if (stale(my)) return;
    const filtered = () => {
      const q = state.q.trim().toLowerCase();
      if (isTx) return rows.filter((t) => (!state.type || t.type === state.type) &&
        (!q || [t.product_name, t.cat_no, t.lot_no, t.user_name, t.note, t.purpose, t.from_path, t.to_path].some((v) => String(v || '').toLowerCase().includes(q))));
      return rows.filter((a) => (!state.entity || a.entity === state.entity) &&
        (!q || [a.entity_label, a.detail, a.action, a.user_name].some((v) => String(v || '').toLowerCase().includes(q))));
    };
    const draw = () => {
      if (stale(my)) return;
      const list = filtered();
      $('#h-count').textContent = `${list.length}건${rows.length >= 5000 ? ' (최대 5000건까지 표시. 기간을 좁혀 주세요)' : ''}`;
      if (!isTx) { $('#h-body').innerHTML = auditList(list); return; }
      const canReturn = returnReady();
      $('#h-body').innerHTML = `<div class="table-wrap"><table class="table cardify" id="h-table">
        <thead><tr><th>일시</th><th>유형</th><th>제품</th><th>Lot</th><th class="num">수량</th><th>위치</th><th>용도 · 비고</th><th>사용자</th>${canReturn ? '<th></th>' : ''}</tr></thead>
        <tbody>${list.length ? list.map((t) => `<tr data-tx="${t.id}">
        <td data-label="일시" class="small nowrap">${fmtDateTime(t.created_at)}</td>
        <td data-label="유형"><span class="badge ${TYPE_COLOR[t.type] || 'gray'}">${esc(t.type)}</span></td>
        <td class="card-title"><b>${esc(t.product_name)}</b><div class="muted small">${esc(t.company)} · ${esc(t.cat_no)}</div></td>
        <td data-label="Lot"><a href="#/history?lot=${t.lot_id}" title="Lot 추적">${esc(t.lot_no || '-')}</a></td>
        <td data-label="수량" class="num nowrap">${qtyUnit(t.qty, t.unit, { bold: false })}${t.type === '소분' ? `<div class="muted small">${qtyUnit(t.child_qty, t.child_unit, { bold: false, prefix: '→ ' })}</div>` : ''}${Number(t.returned_qty) > 0 ? `<div class="muted small">반납 ${fmtQty(t.returned_qty)}</div>` : ''}</td>
        <td data-label="위치" class="small">${t.from_path ? esc(t.from_path) : ''}${t.to_path && t.to_path !== t.from_path ? ` → ${esc(t.to_path)}` : ''}</td>
        <td data-label="용도 · 비고" class="small">${purposeNote(t)}</td>
        <td data-label="사용자" class="small nowrap">${esc(t.user_name)}</td>
        ${canReturn ? `<td class="card-actions">${returnableQty(t) > 0 ? '<button class="btn sm" data-return title="쓰지 않은 미개봉 제품을 원래 위치로 되돌립니다">반납</button>' : ''}</td>` : ''}</tr>`).join('')
        : `<tr><td colspan="${canReturn ? 9 : 8}" class="muted center">기록이 없습니다.</td></tr>`}</tbody></table></div>`;
    };
    $('#h-body').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-return]'); if (!b) return;
      const t = rows.find((x) => Number(x.id) === Number(b.closest('tr').dataset.tx));
      if (t && await openReturn(t)) await renderList();
    });
    const reload = async () => { state.from = $('#h-from').value; state.to = $('#h-to').value; state.auto = false; await renderList(); };
    $('#h-from').addEventListener('change', reload);
    $('#h-to').addEventListener('change', reload);
    $('#h-type').addEventListener('change', (e) => { if (isTx) state.type = e.target.value; else state.entity = e.target.value; draw(); });
    $('#h-q').addEventListener('input', debounce((e) => { state.q = e.target.value; draw(); }));
    $('#h-xlsx').addEventListener('click', async () => {
      try { if (isTx) await exportTransactions(filtered(), state.from, state.to); else await exportAudit(filtered(), state.from, state.to); }
      catch (e) { toast(e.message, 'error'); }
    });
    draw();
  };

  // ---------- Lot 추적 ----------
  const renderLotSearch = async () => {
    const my = ++view;
    card.innerHTML = `
      <div class="toolbar"><input id="lot-q" type="search" placeholder="Lot 번호, 제품명, Cat#, 회사 검색 (다 쓴 Lot 포함)" value="${esc(state.lotQ)}"></div>
      <p class="hint">Lot을 고르면 입고 → 소분(하위 Lot) → 상태 분리 → 이동·출고(용도) → 정보 수정까지 한 흐름으로 보여 줍니다. 재고 현황의 작업 메뉴나 기록의 Lot 번호를 눌러도 열립니다.</p>
      <div id="lot-results"><div class="loading"><span class="spinner"></span>불러오는 중…</div></div>`;
    const search = async () => {
      const rows = await store.api.rpc('search_lots', { p_q: state.lotQ });
      if (stale(my)) return;
      $('#lot-results').innerHTML = rows.length ? `<ul class="lot-results">${rows.slice(0, 80).map((l) => `
        <li data-lot="${l.lot_id}"><div class="grow"><b>Lot ${esc(l.lot_no || '-')}</b> ${l.parent_lot_id ? '<span class="badge purple">소분</span>' : ''} ${statusBadge(l.status)}
          <div>${catTag(l.category, l.subcategory)} ${esc(l.name)} <span class="muted small">${esc(l.company)} · ${esc(l.cat_no)}</span></div>
          <div class="muted small">유효기간 ${esc(fmtDate(l.expiry_date) || '-')} · 현재 ${fmtQty(l.qty)} ${esc(l.unit)} · 최근 ${fmtDateTime(l.last_at)}</div></div>
          <span class="muted">›</span></li>`).join('')}</ul>${rows.length > 80 ? '<p class="hint">결과가 많아 80건만 표시합니다. 검색어를 더 입력하세요.</p>' : ''}`
        : '<p class="muted">일치하는 Lot이 없습니다.</p>';
    };
    $('#lot-q').addEventListener('input', debounce((e) => { state.lotQ = e.target.value; search(); }, 300));
    $('#lot-results').addEventListener('click', (e) => { const li = e.target.closest('[data-lot]'); if (li) location.hash = `#/history?lot=${li.dataset.lot}`; });
    await search();
  };

  const renderTrace = async (lotId) => {
    const my = ++view;
    card.innerHTML = '<div class="loading"><span class="spinner"></span>불러오는 중…</div>';
    const tr = await store.api.rpc('lot_trace', { p_lot: Number(lotId) });
    if (stale(my)) return;
    const p = tr.product;
    const lotName = new Map(tr.lots.map((l) => [Number(l.id), `${l.lot_no || '-'}${l.parent_lot_id ? ' (소분)' : ''}${l.status !== '미개봉' ? ` · ${l.status}` : ''}`]));
    const inUnits = (type) => {
      const m = new Map();
      tr.events.filter((e) => e.type === type).forEach((e) => m.set(e.unit, (m.get(e.unit) || 0) + Number(e.qty)));
      return [...m].map(([u, q]) => `${fmtQty(q)} ${u}`).join(' + ') || '0';
    };
    const nowUnits = (() => {
      const m = new Map(); tr.lots.forEach((l) => m.set(l.unit, (m.get(l.unit) || 0) + Number(l.qty)));
      return [...m].filter(([, q]) => q > 0).map(([u, q]) => `${fmtQty(q)} ${u}`).join(' + ') || '0';
    })();
    const timeline = [
      ...tr.events.map((e) => ({ at: e.created_at, kind: 'tx', e })),
      ...tr.audits.map((a) => ({ at: a.created_at, kind: 'audit', a })),
    ].sort((x, y) => String(x.at).localeCompare(String(y.at)));
    card.innerHTML = `
      <div class="row-between"><button class="btn sm" id="tr-back">‹ Lot 검색</button><button class="btn sm" id="tr-xlsx">엑셀 내보내기</button></div>
      <div class="trace-head">
        <div>${catTag(p.category, p.subcategory)} <b class="trace-name">${esc(p.name)}</b></div>
        <div class="muted small">${esc(p.company)} · ${esc(p.cat_no)}${p.spec ? ' · ' + esc(p.spec) : ''}</div>
      </div>
      <div class="stats trace-stats">
        <div class="stat"><span class="label">입고 합계</span><span class="value sm">${esc(inUnits('입고'))}</span></div>
        <div class="stat"><span class="label">출고 합계</span><span class="value sm">${esc(inUnits('출고'))}${inUnits('반납') !== '0' ? ` <small class="muted">(반납 ${esc(inUnits('반납'))})</small>` : ''}</span></div>
        <div class="stat"><span class="label">현재 재고</span><span class="value sm">${esc(nowUnits)}</span></div>
        <div class="stat"><span class="label">재고단위</span><span class="value sm">${tr.lots.length}개</span></div>
      </div>
      <h4>재고단위 (연결된 Lot)</h4>
      <div class="table-wrap"><table class="table compact cardify">
        <thead><tr><th>Lot</th><th>유효기간</th><th>상태</th><th class="num">현재</th><th>위치</th><th>비고</th></tr></thead>
        <tbody>${tr.lots.map((l) => `<tr class="${Number(l.id) === Number(tr.start) ? 'picked' : ''}">
          <td class="card-title"><b>${esc(l.lot_no || '-')}</b> ${l.parent_lot_id ? `<span class="badge purple">소분 ← ${esc(lotName.get(Number(l.parent_lot_id)) || '#' + l.parent_lot_id)}</span>` : ''}</td>
          <td data-label="유효기간">${expiryBadge(l.expiry_date)}</td><td data-label="상태">${statusBadge(l.status)}</td>
          <td data-label="현재" class="num">${qtyUnit(l.qty, l.unit)}</td>
          <td data-label="위치" class="small">${esc(l.locations || '-')}</td><td data-label="비고" class="small">${esc(l.note || '')}</td></tr>`).join('')}</tbody></table></div>
      <h4>이력 (시간순)</h4>
      <ul class="timeline">${timeline.map((x) => x.kind === 'tx' ? `<li>
          <span class="dot ${TYPE_COLOR[x.e.type] || 'gray'}"></span>
          <div class="grow"><span class="badge ${TYPE_COLOR[x.e.type] || 'gray'}">${esc(x.e.type)}</span>
            <b>${fmtQty(x.e.qty)} ${esc(x.e.unit)}</b>${x.e.child_lot_id ? ` → ${fmtQty(x.e.child_qty)} ${esc(x.e.child_unit)} <span class="muted small">(${esc(lotName.get(Number(x.e.child_lot_id)) || '')})</span>` : ''}
            <span class="muted small">Lot ${esc(lotName.get(Number(x.e.lot_id)) || '')}</span>
            <div class="small">${x.e.from_path ? esc(x.e.from_path) : ''}${x.e.to_path && x.e.to_path !== x.e.from_path ? ` → ${esc(x.e.to_path)}` : ''}
              ${x.e.purpose ? ` · <span class="purpose">${esc(x.e.purpose)}</span>` : ''}${x.e.note ? ` · <span class="muted">${esc(x.e.note)}</span>` : ''}
              ${x.e.order_id ? ` · <a href="#/orders">주문 #${x.e.order_id}</a>` : ''}</div>
            <div class="muted small">${fmtDateTime(x.at)} · ${esc(x.e.user_name || '-')}</div></div></li>` : `<li>
          <span class="dot purple"></span>
          <div class="grow"><span class="badge purple">정보 수정</span> <span class="muted small">Lot ${esc(lotName.get(Number(x.a.entity_id)) || '')}</span>
            <div class="audit-detail">${esc(x.a.detail).replaceAll(' / ', '<br>')}</div>
            <div class="muted small">${fmtDateTime(x.at)} · ${esc(x.a.user_name || '-')}</div></div></li>`).join('')}</ul>`;
    $('#tr-back').addEventListener('click', () => { location.hash = '#/history?mode=lot'; });
    $('#tr-xlsx').addEventListener('click', () => exportLotTrace(tr).catch((err) => toast(err.message, 'error')));
  };

  const show = async () => {
    setTabs();
    if (state.mode !== 'lot') return renderList();
    if (startLot) return renderTrace(startLot);
    return renderLotSearch();
  };
  root.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]'); if (!b) return;
    state.mode = b.dataset.mode; state.q = '';
    if (location.hash.includes('?')) location.hash = state.mode === 'lot' ? '#/history?mode=lot' : '#/history';
    else show();
  });
  if (params.get('mode') === 'lot') state.mode = 'lot';
  await show();
}
