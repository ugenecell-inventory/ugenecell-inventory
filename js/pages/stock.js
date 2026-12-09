// 재고 현황: 왼쪽 보관위치 트리 + 재고 목록, 드래그 앤 드롭으로 이동/소분
import { store, esc, $, $$, fmtQty, expiryBadge, statusBadge, locationTree, descendantIds, locationPath, options,
  categoryFilterOptions, matchCategory, catTag, STATUSES, debounce, daysUntil, warnDays, modal, toast, refreshAlertBadge, isAutoCat, hashParam, qtyUnit, locationKind, locationIcon } from '../ui.js';
import { actionSelect, runAction, openFefoIssue, scanAndIssue } from '../actions.js';
import { icon } from '../icons.js';
import { equipmentReady, equipmentByLocation } from '../equipment.js';

const state = { loc: null, locQ: '', q: '', category: '', status: '', expiring: false, todo: '', view: 'lot', open: new Set(), locOpen: null };
// 정리 필요: 처음 자료를 일단 올린 뒤 채워 넣을 것들
const TODO = { lot: ['Lot 없음', (r) => !r.lot_no], exp: ['유효기간 없음', (r) => !r.expiry_date], cat: ['Cat# 없음 (자동 코드)', (r) => isAutoCat(r.cat_no)] };   // locOpen: 펼친 보관위치 id

export async function render(root) {
  if (Object.hasOwn(TODO, hashParam('todo') ?? '')) { state.todo = hashParam('todo'); state.loc = null; }   // 대시보드의 "정리 필요"에서 옴
  const startLoc = store.locations.find((l) => l.active && String(l.id) === hashParam('loc'));   // 장비 화면의 "이 보관위치의 재고 보기"에서 옴
  if (startLoc) {
    state.loc = startLoc.id; state.locQ = ''; state.q = ''; state.todo = '';
    state.locOpen ??= new Set();
    for (let p = startLoc; p; p = store.locations.find((l) => l.id === p.parent_id)) state.locOpen.add(p.id);
  }
  root.innerHTML = `
    <div class="stock-layout">
      <aside class="loc-panel card">
        <div class="loc-head"><h3>${icon('pin', 16)} 보관위치</h3><span class="muted small">재고 행을 위치로 끌어다 놓으면 이동·소분</span></div>
        <input id="loc-q" type="search" class="loc-q" placeholder="위치 검색 (예: 서랍 7, 냉동)" value="${esc(state.locQ)}" aria-label="보관위치 검색">
        <div id="loc-tree" class="loc-tree"></div>
      </aside>
      <section class="card stock-main">
        <div class="toolbar">
          <div class="seg view-seg"><label><input type="radio" name="view" value="lot" ${state.view === 'lot' ? 'checked' : ''}> Lot별</label><label><input type="radio" name="view" value="product" ${state.view === 'product' ? 'checked' : ''}> 제품별</label></div>
          <input id="f-q" type="search" placeholder="제품명, 회사, Cat#, Lot, 분류 검색" value="${esc(state.q)}">
          <button class="btn" id="f-scan" title="바코드를 찍으면 바로 출고 창이 열립니다">${icon('camera', 18)}<span class="hide-sm">스캔 출고</span></button>
          <select id="f-cat">${categoryFilterOptions(state.category)}</select>
          <select id="f-status">${options(STATUSES, state.status, '전체 상태')}</select>
          <label class="check"><input type="checkbox" id="f-exp" ${state.expiring ? 'checked' : ''}> 유효기간 임박/만료</label>
          <select id="f-todo" title="처음 자료를 올린 뒤 채워 넣을 재고만 보기. Lot·유효기간은 행의 '작업 ▾ > Lot 정보 수정'에서 넣습니다."><option value="">정리 필요…</option>${Object.entries(TODO).map(([k, [label]]) => `<option value="${k}" ${state.todo === k ? 'selected' : ''}>${label}</option>`).join('')}</select>
          <button class="btn" id="f-fefo" title="유효기간 빠른 재고부터 자동 차감">${icon('clock', 16)} FEFO 출고</button>
          <a class="btn primary" href="#/receive">${icon('plus', 16)} 입고</a>
        </div>
        <div id="stock-title" class="stock-title"></div>
        <div class="table-wrap"><table class="table cardify" id="stock-table">
          <thead><tr><th>제품</th><th>Lot</th><th>유효기간</th><th>상태</th><th>위치</th><th class="num">수량</th><th></th></tr></thead>
          <tbody><tr><td colspan="7" class="muted">불러오는 중…</td></tr></tbody>
        </table></div>
      </section>
    </div>`;

  let rows = [], eqAt = new Map();   // eqAt: 보관위치 id → 그 위치에 놓인 장비 대수
  const load = async () => {
    const [r, eq] = await Promise.all([store.api.rpc('list_stock'), equipmentReady() ? store.api.rpc('list_equipment').catch(() => []) : []]);
    if (!root.isConnected) return;   // 다른 화면으로 이동했으면 그리지 않음
    rows = r; eqAt = equipmentByLocation(eq); draw();
  };
  const eqTotal = (id) => [...descendantIds(id)].reduce((s, x) => s + (eqAt.get(x) || 0), 0);

  const filtered = () => {
    const q = state.q.trim().toLowerCase();
    const locSet = state.loc ? descendantIds(state.loc) : null;
    return rows.filter((r) =>
      (!locSet || locSet.has(r.location_id)) &&
      matchCategory(state.category, r.category, r.subcategory) &&
      (!state.status || r.status === state.status) &&
      (!state.expiring || (r.expiry_date && daysUntil(r.expiry_date) <= warnDays())) &&
      (!state.todo || TODO[state.todo][1](r)) &&
      (!q || [r.name, r.company, r.cat_no, r.lot_no, r.spec, r.cas_no, r.category, r.subcategory].some((v) => String(v || '').toLowerCase().includes(q))));
  };

  const drawTree = () => {
    const counts = new Map();
    for (const r of rows) counts.set(r.location_id, (counts.get(r.location_id) || 0) + 1);
    const tree = locationTree();
    const total = (id) => [...descendantIds(id)].reduce((s, x) => s + (counts.get(x) || 0), 0);
    const hasKids = new Set(tree.map((l) => l.parent_id).filter(Boolean));
    if (!state.locOpen) state.locOpen = new Set();   // 처음엔 모두 접힘 (최상위만 보임)
    // 위치 검색: 경로나 종류에 검색어(띄어 쓰면 모두)가 들어 있는 위치와 그 상위만, 접힘과 상관없이 펼쳐서 보여 줌
    const terms = state.locQ.toLowerCase().split(' ').filter(Boolean);
    let visible, hits = null;
    if (terms.length) {
      const byId = new Map(tree.map((l) => [l.id, l]));
      hits = new Set(tree.filter((l) => { const hay = `${l.path} ${locationKind(l.id).kind}`.toLowerCase(); return terms.every((t) => hay.includes(t)); }).map((l) => l.id));
      const show = new Set(hits);
      for (const id of hits) for (let p = byId.get(byId.get(id).parent_id); p; p = byId.get(p.parent_id)) show.add(p.id);
      visible = tree.filter((l) => show.has(l.id));
    } else {
      // 접힌 위치의 하위는 숨김 (트리는 깊이 우선 순서)
      let hideBelow = Infinity;
      visible = tree.filter((l) => {
        if (l.depth > hideBelow) return false;
        hideBelow = hasKids.has(l.id) && !state.locOpen.has(l.id) ? l.depth : Infinity;
        return true;
      });
    }
    const tw = (l) => {
      if (!hasKids.has(l.id) || hits) return '<span class="tw"></span>';
      const o = state.locOpen.has(l.id);
      return `<button type="button" class="tw" data-tw="${l.id}" aria-expanded="${o}" title="${o ? '접기' : '펼치기'}">${o ? '▾' : '▸'}</button>`;
    };
    const allOpen = [...hasKids].every((id) => state.locOpen.has(id));
    $('#loc-tree').innerHTML = `
      <div class="loc-node ${state.loc ? '' : 'sel'}" data-loc=""><span>전체</span><span class="loc-all">${hits ? `<span class="muted small">검색 ${hits.size}곳</span>` : hasKids.size ? `<button type="button" class="tw-all" data-twall="${allOpen ? 'close' : 'open'}">${allOpen ? '모두 접기' : '모두 펼치기'}</button>` : ''}<span class="cnt">${rows.length}</span></span></div>
      ${visible.map((l) => `<div class="loc-node ${state.loc === l.id ? 'sel' : ''} ${hits && !hits.has(l.id) ? 'dim' : ''}" data-loc="${l.id}" style="padding-left:${4 + l.depth * 16}px" title="${esc(l.path)}${locationKind(l.id).kind ? ` · ${esc(locationKind(l.id).kind)}` : ''}${l.note ? '\n' + esc(l.note) : ''}">
          <span class="ln">${tw(l)}${locationIcon(l.id, { slot: true })}${esc(l.name)}</span><span class="loc-all">${eqTotal(l.id) ? `<span class="cnt-eq" title="장비 ${eqTotal(l.id)}대 (하위 위치 포함)">${icon('equip', 11)}${eqTotal(l.id)}</span>` : ''}<span class="cnt">${total(l.id) || ''}</span></span></div>`).join('')}
      ${tree.length ? (hits && !hits.size ? '<p class="muted small">일치하는 위치가 없습니다.</p>' : '') : '<p class="muted small">보관위치가 없습니다. 관리 메뉴에서 추가하세요.</p>'}`;
  };

  const draw = () => {
    if (!root.isConnected) return;
    drawTree();
    const list = filtered();
    $('#stock-title').innerHTML = `<b>${state.loc ? esc(locationPath(state.loc)) : '전체 위치'}</b> <span class="muted">· ${list.length}건</span>${state.loc && eqTotal(state.loc) ? ` <a class="small" href="#/equipment?loc=${state.loc}">· 이 위치의 장비 ${eqTotal(state.loc)}대 보기</a>` : ''}${state.todo ? ` <span class="badge orange">${TODO[state.todo][0]}만 표시</span> <span class="muted small">${state.todo === 'cat' ? '제품 메뉴의 "제품 정보 수정"에서 Cat#를 넣으세요' : '행의 "작업 ▾ > Lot 정보 수정"에서 넣으세요'}</span>` : ''}`;
    const tb = $('#stock-table tbody');
    if (!list.length) { tb.innerHTML = `<tr><td colspan="7" class="muted center">표시할 재고가 없습니다.</td></tr>`; return; }
    const lotRow = (r, child = false) => `
      <tr draggable="true" data-i="${rows.indexOf(r)}" class="${child ? 'child-row' : ''}">
        <td class="card-title">${child ? `<div class="child-title">└ Lot <b>${esc(r.lot_no || '-')}</b>${r.parent_lot_id ? ' <span class="muted small">(소분)</span>' : ''}</div>` : `<div class="pname">${catTag(r.category, r.subcategory)} ${esc(r.name)}</div><div class="muted small">${esc(r.company)} · ${esc(r.cat_no)}${r.spec ? ' · ' + esc(r.spec) : ''}</div>`}</td>
        <td data-label="Lot">${esc(r.lot_no || '-')}${r.parent_lot_id ? ' <span class="muted small">(소분)</span>' : ''}</td>
        <td data-label="유효기간">${expiryBadge(r.expiry_date)}</td>
        <td data-label="상태">${statusBadge(r.status)}</td>
        <td data-label="위치" class="small"><span class="loc-cell">${locationIcon(r.location_id, { size: 14, inherit: true })}<span>${esc(locationPath(r.location_id))}</span></span></td>
        <td data-label="수량" class="num card-qty">${qtyUnit(r.qty, r.unit)}</td>
        <td class="card-actions"><div class="actions"><button class="btn sm" data-act="consume">출고</button>${actionSelect()}<span class="drag-handle" title="끌어서 위치로 이동">${icon('grip', 16)}</span></div></td>
      </tr>`;
    if (state.view === 'lot') { tb.innerHTML = list.map((r) => lotRow(r)).join(''); return; }
    // 제품별: 제품 한 줄 + 펼치면 Lot·위치
    const groups = new Map();
    for (const r of list) { if (!groups.has(r.product_id)) groups.set(r.product_id, []); groups.get(r.product_id).push(r); }
    $('#stock-title').innerHTML += ` <span class="muted">· ${groups.size}개 제품</span>`;
    tb.innerHTML = [...groups.values()].map((g) => {
      const r = g[0];
      const byUnit = new Map(); g.forEach((x) => byUnit.set(x.unit, (byUnit.get(x.unit) || 0) + Number(x.qty)));
      const qtyText = [...byUnit].map(([u, q]) => `<div>${qtyUnit(q, u)}</div>`).join('');   // 단위가 여럿이면 한 줄에 하나씩 (숫자 끝이 맞도록)
      const earliest = g.map((x) => x.expiry_date).filter(Boolean).sort()[0];
      const locs = [...new Set(g.map((x) => locationPath(x.location_id)))];
      const open = state.open.has(r.product_id);
      return `<tr class="group-row ${open ? 'open' : ''}" data-pid="${r.product_id}">
          <td class="card-title"><div class="pname"><span class="caret">${open ? '▾' : '▸'}</span> ${catTag(r.category, r.subcategory)} ${esc(r.name)}</div><div class="muted small">${esc(r.company)} · ${esc(r.cat_no)}${r.spec ? ' · ' + esc(r.spec) : ''}</div></td>
          <td data-label="Lot">${g.length}건</td>
          <td data-label="가장 빠른 유효기간">${expiryBadge(earliest)}</td>
          <td data-label="상태">${[...new Set(g.map((x) => x.status))].map(statusBadge).join(' ')}</td>
          <td data-label="위치" class="small">${esc(locs.slice(0, 2).join(', '))}${locs.length > 2 ? ` 외 ${locs.length - 2}곳` : ''}</td>
          <td data-label="합계" class="num card-qty">${qtyText}</td>
          <td class="card-actions"><div class="actions"><button class="btn sm" data-gact="fefo">FEFO 출고</button><button class="btn sm ghost" data-gact="toggle">${open ? '접기' : 'Lot 보기'}</button></div></td>
        </tr>${open ? g.map((x) => lotRow(x, true)).join('') : ''}`;
    }).join('');
  };

  const after = async (done) => { if (done) { await load(); refreshAlertBadge(); } };

  // 필터
  $('#f-q').addEventListener('input', debounce((e) => { state.q = e.target.value; draw(); }));
  $('#loc-q').addEventListener('input', debounce((e) => { state.locQ = e.target.value; drawTree(); }, 120));
  $('#f-cat').addEventListener('change', (e) => { state.category = e.target.value; draw(); });
  $('#f-status').addEventListener('change', (e) => { state.status = e.target.value; draw(); });
  $('#f-exp').addEventListener('change', (e) => { state.expiring = e.target.checked; draw(); });
  $('#f-todo').addEventListener('change', (e) => { state.todo = e.target.value; draw(); });

  $('#f-scan').addEventListener('click', async () => after(await scanAndIssue()));
  root.querySelectorAll('input[name=view]').forEach((x) => x.addEventListener('change', () => { state.view = x.value; draw(); }));
  $('#f-fefo').addEventListener('click', async () => after(await openFefoIssue()));

  // 위치 선택
  $('#loc-tree').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tw]');
    if (t) { const id = Number(t.dataset.tw); state.locOpen.has(id) ? state.locOpen.delete(id) : state.locOpen.add(id); drawTree(); return; }
    const a = e.target.closest('[data-twall]');
    if (a) { state.locOpen = new Set(a.dataset.twall === 'open' ? store.locations.map((l) => l.id) : []); drawTree(); return; }
    const n = e.target.closest('.loc-node'); if (!n) return;
    state.loc = n.dataset.loc ? Number(n.dataset.loc) : null; draw();
  });

  // 행 작업
  const tbody = $('#stock-table tbody');
  tbody.addEventListener('click', async (e) => {
    const g = e.target.closest('tr.group-row');
    if (g) {
      const pid = Number(g.dataset.pid);
      if (e.target.closest('[data-gact=fefo]')) { after(await openFefoIssue({ product_id: pid })); return; }
      state.open.has(pid) ? state.open.delete(pid) : state.open.add(pid);
      draw(); return;
    }
    const b = e.target.closest('[data-act]'); if (!b) return;
    const r = rows[b.closest('tr').dataset.i];
    after(await runAction(b.dataset.act, r));
  });
  tbody.addEventListener('change', async (e) => {
    if (!e.target.classList.contains('action-select')) return;
    const key = e.target.value; e.target.value = '';
    if (!key) return;
    const r = rows[e.target.closest('tr').dataset.i];
    after(await runAction(key, r));
  });

  // 드래그 앤 드롭: 재고 행 → 보관위치
  let dragRow = null;
  tbody.addEventListener('dragstart', (e) => {
    const tr = e.target.closest('tr[data-i]'); if (!tr) return;
    dragRow = rows[tr.dataset.i];
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `${dragRow.name} ${dragRow.lot_no}`);
    tr.classList.add('dragging');
    document.body.classList.add('is-dragging');
  });
  tbody.addEventListener('dragend', (e) => {
    e.target.closest('tr')?.classList.remove('dragging');
    document.body.classList.remove('is-dragging');
    clearTimeout(hoverTimer); hoverLoc = null;
    $$('.loc-node.drop').forEach((n) => n.classList.remove('drop'));
  });
  const tree = $('#loc-tree');
  let hoverLoc = null, hoverTimer = null;
  tree.addEventListener('dragover', (e) => {
    const n = e.target.closest('.loc-node[data-loc]:not([data-loc=""])');
    if (!n || !dragRow) return;
    e.preventDefault();
    $$('.loc-node.drop').forEach((x) => x !== n && x.classList.remove('drop'));
    n.classList.add('drop');
    // 접힌 위치 위에 잠시 머무르면 펼쳐서 하위 위치로 놓을 수 있게
    const id = Number(n.dataset.loc);
    if (hoverLoc !== id) {
      hoverLoc = id; clearTimeout(hoverTimer);
      if (n.querySelector('[data-tw][aria-expanded=false]')) hoverTimer = setTimeout(() => { state.locOpen.add(id); drawTree(); }, 700);
    }
  });
  tree.addEventListener('dragleave', (e) => e.target.closest('.loc-node')?.classList.remove('drop'));
  tree.addEventListener('drop', async (e) => {
    const n = e.target.closest('.loc-node[data-loc]:not([data-loc=""])');
    if (!n || !dragRow) return;
    e.preventDefault();
    n.classList.remove('drop');
    const r = dragRow; dragRow = null;
    const to = Number(n.dataset.loc);
    after(await dropDialog(r, to));
  });

  await load();
}

// 드롭 시: 이동 또는 소분 선택
async function dropDialog(r, to) {
  const choice = await modal({
    title: `${locationPath(to)} 로 옮기기`, submitLabel: '다음',
    body: `<p><b>${esc(r.name)}</b> (Lot ${esc(r.lot_no || '-')}) · 현재 ${esc(locationPath(r.location_id))}에 ${fmtQty(r.qty)} ${esc(r.unit)}</p>
      <div class="choice">
        <label class="radio"><input type="radio" name="how" value="move" checked> <span><b>그대로 이동</b><br><small class="muted">같은 단위 그대로 옮김</small></span></label>
        <label class="radio"><input type="radio" name="how" value="aliquot"> <span><b>소분해서 보관</b><br><small class="muted">예: 1병 → 50 tube</small></span></label>
      </div>`,
    onSubmit: (f, d) => d.how,
  });
  if (!choice) return false;
  if (choice !== 'aliquot' && r.location_id === to) { toast('같은 위치입니다.', 'error'); return false; }
  return runAction(choice, r, to);
}
