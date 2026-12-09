// 장비 현황: 왼쪽 보관위치 나무 + 장비 목록(목록 · 모델별 · 위치별), QR 스캔으로 찾기, 끌어다 놓아 이동, 등록(관리자)
import { store, esc, $, $$, debounce, options, locationTree, locationKind, locationIcon, locationPath, descendantIds, hashParam, toast } from '../ui.js';
import { icon } from '../icons.js';
import { EQ_SCHEMA, EQ_STATUSES, EQ_WHERE, EQ_ACTIONS, equipmentReady, eqStatusBadge, eqWhereBadge, eqCheckBadge, eqPlace, eqModel, filterEquipment, groupEquipment, equipmentCounts,
  equipmentByLocation, moveBlocked, showEquipment, openEquipmentForm, openByCode, scanEquipment, refreshEquipmentBadge } from '../equipment.js';

// loc: '' 전체 / 'none' 위치 미지정 / 보관위치 id(숫자)
const state = { q: '', status: '', where: '', loc: '', locQ: '', locOpen: null, disposed: false, view: 'list', open: new Set() };

export async function render(root) {
  if (!equipmentReady()) {
    root.innerHTML = `<section class="card"><p><b>DB 갱신 후 사용할 수 있습니다.</b></p>
      <p class="hint">장비 기능은 DB 버전 ${EQ_SCHEMA} 부터 들어 있습니다 (지금 DB 버전 ${store.schemaVersion ?? 0}).
      ${store.me.role === 'admin' ? '<a href="#/admin?tab=system">관리 &gt; 시스템</a>에서 갱신 방법을 확인하세요.' : '관리자에게 DB 갱신을 요청하세요.'}</p></section>`;
    return;
  }
  const admin = store.me.role === 'admin';
  state.locOpen ??= new Set();   // 처음엔 모두 접힘 (최상위만 보임)
  const fromLoc = store.locations.find((l) => l.active && String(l.id) === hashParam('loc'));   // 재고 현황의 "이 위치의 장비"에서 옴
  if (fromLoc) {
    Object.assign(state, { loc: fromLoc.id, locQ: '', view: 'list', q: '', status: '', where: '' });
    for (let p = fromLoc; p; p = store.locations.find((l) => l.id === p.parent_id)) state.locOpen.add(p.id);
  }
  if (typeof state.loc === 'number' && !store.locations.some((l) => l.active && l.id === state.loc)) state.loc = '';   // 그 사이 숨기거나 지운 위치
  root.innerHTML = `
    <div class="stock-layout">
      <aside class="loc-panel card">
        <div class="loc-head"><h3>${icon('pin', 16)} 보관위치</h3><span class="muted small">장비 행을 위치로 끌어다 놓으면 이동</span></div>
        <input id="eq-loc-q" type="search" class="loc-q" placeholder="위치 검색 (예: 실험대, 장비실)" value="${esc(state.locQ)}" aria-label="보관위치 검색">
        <div id="eq-tree" class="loc-tree"></div>
      </aside>
      <section class="card eq-main">
        <div class="toolbar">
          <div class="seg view-seg">${[['list', '목록', ''], ['model', '모델별', '모델 + 제조사가 같은 장비끼리 묶어 대수를 봅니다. 모델을 적지 않은 장비는 장비명으로 묶습니다.'], ['location', '위치별', '보관위치별 대수']].map(([v, label, tip]) => `<label title="${tip}"><input type="radio" name="eq-view" value="${v}" ${state.view === v ? 'checked' : ''}> ${label}</label>`).join('')}</div>
          <input id="eq-q" type="search" placeholder="장비명, 코드, 모델, 시리얼, 담당자, 위치 검색" value="${esc(state.q)}">
          <button class="btn" id="eq-scan" title="장비의 QR 라벨을 찍어 바로 엽니다">${icon('qrScan', 18)} QR 스캔</button>
          <select id="eq-status">${options(EQ_STATUSES, state.status, '전체 상태')}</select>
          <select id="eq-where"><option value="">전체 소재</option>${EQ_WHERE.map((w) => `<option ${state.where === w ? 'selected' : ''}>${w}</option>`).join('')}<option value="overdue" ${state.where === 'overdue' ? 'selected' : ''}>반입 예정일 지남</option><option value="check" ${state.where === 'check' ? 'selected' : ''}>소재 확인 필요</option></select>
          <label class="check"><input type="checkbox" id="eq-disposed" ${state.disposed ? 'checked' : ''}> 폐기 포함</label>
          ${admin ? `<a class="btn" href="#/excel" title="장비 엑셀 올리기 · 내려받기 · 라벨용 코드 목록">${icon('sheet', 16)} 엑셀</a><button class="btn primary" id="eq-new">${icon('plus', 16)} 새 장비</button>` : ''}
          <a class="btn" href="#/count?tab=equipment" title="위치별로 장비가 제자리에 있는지 확인">${icon('clipboard', 16)} 장비 실사</a>
        </div>
        <div id="eq-title" class="stock-title"></div>
        <div id="eq-sum" class="eq-sum"></div>
        <div class="table-wrap"><table class="table cardify" id="eq-table">
          <thead><tr><th>코드</th><th>장비</th><th>위치</th><th>담당자</th><th>상태</th><th></th></tr></thead>
          <tbody><tr><td colspan="6" class="muted">불러오는 중…</td></tr></tbody>
        </table></div>
        <p class="hint">행을 누르면 이력을 보고 <b>이동 · 반출 · 반입 · 수리 의뢰 · 상태 변경</b>을 할 수 있습니다. 장비에 붙인 QR 라벨을 찍어도 같은 창이 열립니다.
          ${admin ? '라벨에 넣을 값은 장비의 “코드”입니다. 목록은 엑셀 메뉴의 “라벨용 코드 목록”으로 받을 수 있습니다.' : '등록과 정보 수정은 관리자가 합니다.'}</p>
      </section>
    </div>`;

  let rows = [];
  const load = async () => { const r = await store.api.rpc('list_equipment'); if (!root.isConnected) return; rows = r; refreshEquipmentBadge(r); draw(); };
  const after = async (changed) => { if (changed) await load(); };
  const filter = (withLoc = true) => ({ ...state, loc: !withLoc || state.loc === '' ? '' : state.loc === 'none' ? 'none' : descendantIds(state.loc) });

  // ---------- 왼쪽 보관위치 나무 (재고 현황과 같은 모양). 숫자는 지금 검색 · 필터에 맞는 장비 대수 (하위 위치 포함) ----------
  const drawTree = () => {
    const pool = filterEquipment(rows, filter(false));
    const at = equipmentByLocation(pool, { disposed: true });   // pool 이 이미 폐기 포함 여부를 걸렀음
    const tree = locationTree();
    const total = (id) => [...descendantIds(id)].reduce((s, x) => s + (at.get(x) || 0), 0);
    const hasKids = new Set(tree.map((l) => l.parent_id).filter(Boolean));
    const terms = state.locQ.toLowerCase().split(' ').filter(Boolean);
    let visible, hits = null;
    if (terms.length) {
      const byId = new Map(tree.map((l) => [l.id, l]));
      hits = new Set(tree.filter((l) => { const hay = `${l.path} ${locationKind(l.id).kind}`.toLowerCase(); return terms.every((t) => hay.includes(t)); }).map((l) => l.id));
      const show = new Set(hits);
      for (const id of hits) for (let p = byId.get(byId.get(id).parent_id); p; p = byId.get(p.parent_id)) show.add(p.id);
      visible = tree.filter((l) => show.has(l.id));
    } else {
      let hideBelow = Infinity;   // 접힌 위치의 하위는 숨김 (나무는 깊이 우선 순서)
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
    const noLoc = pool.filter((e) => !e.location_id).length;
    $('#eq-tree').innerHTML = `
      <div class="loc-node ${state.loc === '' ? 'sel' : ''}" data-loc=""><span>전체</span><span class="loc-all">${hits ? `<span class="muted small">검색 ${hits.size}곳</span>` : hasKids.size ? `<button type="button" class="tw-all" data-twall="${allOpen ? 'close' : 'open'}">${allOpen ? '모두 접기' : '모두 펼치기'}</button>` : ''}<span class="cnt">${pool.length}</span></span></div>
      <div class="loc-node ${state.loc === 'none' ? 'sel' : ''}" data-loc="none" title="보관위치를 정하지 않은 장비. 장비 행을 여기로 끌어다 놓으면 위치 미지정으로 바꿉니다."><span class="ln"><span class="tw"></span><span class="loc-ico" style="width:15px"></span>위치 미지정</span><span class="cnt">${noLoc || ''}</span></div>
      ${visible.map((l) => `<div class="loc-node ${state.loc === l.id ? 'sel' : ''} ${hits && !hits.has(l.id) ? 'dim' : ''}" data-loc="${l.id}" style="padding-left:${4 + l.depth * 16}px" title="${esc(l.path)}${locationKind(l.id).kind ? ` · ${esc(locationKind(l.id).kind)}` : ''}${l.note ? '\n' + esc(l.note) : ''}">
          <span class="ln">${tw(l)}${locationIcon(l.id, { slot: true })}${esc(l.name)}</span><span class="cnt">${total(l.id) || ''}</span></div>`).join('')}
      ${tree.length ? (hits && !hits.size ? '<p class="muted small">일치하는 위치가 없습니다.</p>' : '') : '<p class="muted small">보관위치가 없습니다. 위치 없이도 장비를 등록할 수 있습니다.</p>'}`;
  };

  const row = (e, child = false) => `
    <tr data-id="${e.id}" draggable="true" class="clickable ${child ? 'child-row' : ''} ${e.status === '폐기' ? 'inactive' : ''}">
      <td data-label="코드" class="eq-code">${esc(e.code)}</td>
      <td class="card-title"><b>${esc(e.name)}</b>${eqModel(e) ? `<div class="muted small">${esc(eqModel(e))}${e.serial_no ? ` · S/N ${esc(e.serial_no)}` : ''}</div>` : e.serial_no ? `<div class="muted small">S/N ${esc(e.serial_no)}</div>` : ''}</td>
      <td data-label="위치" class="small">${eqPlace(e)}</td>
      <td data-label="담당자">${esc(e.owner) || '<span class="muted">-</span>'}</td>
      <td data-label="상태">${eqStatusBadge(e.status)} ${eqWhereBadge(e)} ${eqCheckBadge(e)}</td>
      <td class="eq-grip">${moveBlocked(e) ? '' : `<span class="drag-handle" title="끌어서 위치로 이동">${icon('grip', 16)}</span>`}</td>
    </tr>`;

  const draw = () => {
    if (!root.isConnected) return;
    drawTree();
    const c = equipmentCounts(rows);
    const chip = (n, label, set, cls = '') => (n ? `<button type="button" class="eq-chip ${cls}" data-set='${JSON.stringify(set)}'>${label} <b>${n}</b></button>` : '');
    $('#eq-sum').innerHTML = `<span>전체 <b>${c.total}</b>대</span>${chip(c.out, '반출 중', { where: '반출 중' })}${chip(c.repair, '수리 의뢰 중', { where: '수리 의뢰 중' })}
      ${chip(c.overdue, '반입 예정일 지남', { where: 'overdue' }, 'red')}${chip(c.check, '소재 확인 필요', { where: 'check' }, 'red')}${chip(c.noLoc, '위치 미지정', { loc: 'none' })}`;
    const list = filterEquipment(rows, filter());
    $('#eq-title').innerHTML = `<b>${state.loc === '' ? '전체 위치' : state.loc === 'none' ? '위치 미지정' : esc(locationPath(state.loc))}</b> <span class="muted">· ${list.length}대${typeof state.loc === 'number' ? ' (하위 위치 포함)' : ''}</span>`;
    const tb = $('#eq-table tbody');
    if (!list.length) {
      tb.innerHTML = `<tr><td colspan="6" class="muted center">${rows.length ? '조건에 맞는 장비가 없습니다.' : `등록된 장비가 없습니다.${admin ? ' “새 장비”로 하나씩 넣거나 엑셀 메뉴에서 한 번에 올리세요.' : ''}`}</td></tr>`;
      return;
    }
    if (state.view === 'list') { tb.innerHTML = list.map((e) => row(e)).join(''); return; }
    tb.innerHTML = groupEquipment(list, state.view).map((g) => {
      const open = state.open.has(`${state.view}:${g.key}`);
      const st = EQ_STATUSES.map((s) => [s, g.items.filter((e) => e.status === s).length]).filter(([, n]) => n);
      const away = g.items.filter((e) => e.whereabouts !== '제자리').length;
      const locs = [...new Set(g.items.map((e) => e.location_path || '위치 미지정'))];
      return `<tr class="group-row ${open ? 'open' : ''}" data-g="${esc(g.key)}">
          <td data-label="대수"><b>${g.items.length}</b>대</td>
          <td class="card-title"><div class="pname"><span class="caret">${open ? '▾' : '▸'}</span> ${esc(g.label)}</div>${g.sub ? `<div class="muted small">${esc(g.sub)}</div>` : ''}</td>
          <td data-label="위치" class="small">${state.view === 'location' ? '' : `${esc(locs.slice(0, 2).join(', '))}${locs.length > 2 ? ` 외 ${locs.length - 2}곳` : ''}`}</td>
          <td data-label="담당자" class="small muted">${esc([...new Set(g.items.map((e) => e.owner).filter(Boolean))].slice(0, 3).join(', '))}</td>
          <td data-label="상태">${st.map(([s, n]) => `${eqStatusBadge(s)}<span class="small muted"> ${n}</span>`).join(' ')}${away ? ` <span class="badge blue">반출·수리 중 ${away}</span>` : ''}</td>
          <td></td>
        </tr>${open ? g.items.map((e) => row(e, true)).join('') : ''}`;
    }).join('');
  };

  $('#eq-q').addEventListener('input', debounce((e) => { state.q = e.target.value; draw(); }));
  // 스캐너(키보드 입력)로 코드를 찍고 Enter: 정확히 같은 코드가 있으면 바로 엶
  $('#eq-q').addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    const hit = rows.find((x) => x.code.toLowerCase() === e.target.value.trim().toLowerCase());
    if (hit) { e.target.value = ''; state.q = ''; draw(); after(await showEquipment(hit)); }
  });
  $('#eq-loc-q').addEventListener('input', debounce((e) => { state.locQ = e.target.value; drawTree(); }, 120));
  $('#eq-status').addEventListener('change', (e) => { state.status = e.target.value; draw(); });
  $('#eq-where').addEventListener('change', (e) => { state.where = e.target.value; draw(); });
  $('#eq-disposed').addEventListener('change', (e) => { state.disposed = e.target.checked; draw(); });
  root.querySelectorAll('input[name=eq-view]').forEach((x) => x.addEventListener('change', () => { state.view = x.value; draw(); }));
  $('#eq-sum').addEventListener('click', (e) => {
    const b = e.target.closest('[data-set]'); if (!b) return;
    Object.assign(state, { where: '', loc: '', status: '' }, JSON.parse(b.dataset.set));
    $('#eq-where').value = state.where; $('#eq-status').value = '';
    draw();
  });
  $('#eq-scan').addEventListener('click', async () => { try { after(await scanEquipment()); } catch (err) { toast(err.message, 'error'); } });
  $('#eq-new')?.addEventListener('click', async () => after(await openEquipmentForm(typeof state.loc === 'number' ? { location_id: state.loc } : {})));

  // 위치 선택 · 접기 · 펼치기
  const tree = $('#eq-tree');
  tree.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tw]');
    if (t) { const id = Number(t.dataset.tw); state.locOpen.has(id) ? state.locOpen.delete(id) : state.locOpen.add(id); drawTree(); return; }
    const a = e.target.closest('[data-twall]');
    if (a) { state.locOpen = new Set(a.dataset.twall === 'open' ? store.locations.map((l) => l.id) : []); drawTree(); return; }
    const n = e.target.closest('.loc-node'); if (!n) return;
    state.loc = n.dataset.loc === '' || n.dataset.loc === 'none' ? n.dataset.loc : Number(n.dataset.loc); draw();
  });

  const tbody = $('#eq-table tbody');
  tbody.addEventListener('click', async (e) => {
    const g = e.target.closest('tr.group-row');
    if (g) { const k = `${state.view}:${g.dataset.g}`; state.open.has(k) ? state.open.delete(k) : state.open.add(k); draw(); return; }
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    after(await showEquipment(rows.find((x) => x.id === Number(tr.dataset.id))));
  });

  // 끌어다 놓기: 장비 행 → 보관위치 (또는 "위치 미지정"). 놓으면 이동 창이 그 위치가 골라진 채로 열림
  let dragEq = null, hoverLoc = null, hoverTimer = null;
  tbody.addEventListener('dragstart', (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    dragEq = rows.find((x) => x.id === Number(tr.dataset.id));
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `${dragEq.name} ${dragEq.code}`);
    tr.classList.add('dragging');
    document.body.classList.add('is-dragging');
  });
  tbody.addEventListener('dragend', (e) => {
    e.target.closest('tr')?.classList.remove('dragging');
    document.body.classList.remove('is-dragging');
    clearTimeout(hoverTimer); hoverLoc = null;
    $$('.loc-node.drop').forEach((n) => n.classList.remove('drop'));
  });
  tree.addEventListener('dragover', (e) => {
    const n = e.target.closest('.loc-node[data-loc]:not([data-loc=""])');
    if (!n || !dragEq) return;
    e.preventDefault();
    $$('.loc-node.drop').forEach((x) => x !== n && x.classList.remove('drop'));
    n.classList.add('drop');
    // 접힌 위치 위에 잠시 머무르면 펼쳐서 하위 위치로 놓을 수 있게
    if (hoverLoc !== n.dataset.loc) {
      hoverLoc = n.dataset.loc; clearTimeout(hoverTimer);
      if (n.querySelector('[data-tw][aria-expanded=false]')) hoverTimer = setTimeout(() => { state.locOpen.add(Number(n.dataset.loc)); drawTree(); }, 700);
    }
  });
  tree.addEventListener('dragleave', (e) => e.target.closest('.loc-node')?.classList.remove('drop'));
  tree.addEventListener('drop', async (e) => {
    const n = e.target.closest('.loc-node[data-loc]:not([data-loc=""])');
    if (!n || !dragEq) return;
    e.preventDefault();
    n.classList.remove('drop');
    const eq = dragEq; dragEq = null;
    const to = n.dataset.loc === 'none' ? null : Number(n.dataset.loc);
    const why = moveBlocked(eq);
    if (why) { toast(why, 'error'); return; }
    if ((eq.location_id ?? null) === to) { toast(to ? '이미 그 위치에 있습니다. 세부 위치만 바꾸려면 행을 눌러 “이동”을 쓰세요.' : '이미 위치 미지정입니다.', 'error'); return; }
    try { after(!!(await EQ_ACTIONS.move(eq, to))); } catch (err) { toast(err.message, 'error'); }
  });

  await load();
  const code = hashParam('code');   // 다른 화면에서 장비 라벨을 찍고 넘어옴
  if (code) after(await openByCode(code));
}
