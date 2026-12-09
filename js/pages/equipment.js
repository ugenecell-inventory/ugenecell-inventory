// 장비 현황: 왼쪽 보관위치 나무 + 장비 목록(목록 · 모델별 · 위치별), QR 스캔으로 찾기, 끌어다 놓아 이동, 등록(관리자)
import { store, esc, $, $$, debounce, options, locationOptions, modal, confirmBox, locationTree, locationKind, locationIcon, locationPath, descendantIds, hashParam, toast } from '../ui.js';
import { icon } from '../icons.js';
import { EQ_SCHEMA, EQ_STATUSES, EQ_WHERE, EQ_ACTIONS, equipmentReady, eqStatusBadge, eqWhereBadge, eqCheckBadge, eqPlace, eqModel, filterEquipment, groupEquipment, equipmentCounts,
  equipmentByLocation, moveBlocked, EQ_USABLE, BULK_INLINE, BULK_SET, bulkEditRows, bulkSetRows, bulkResultText, showEquipment, openEquipmentForm, openByCode, scanEquipment, refreshEquipmentBadge } from '../equipment.js';

// loc: '' 전체 / 'none' 위치 미지정 / 보관위치 id(숫자)
const state = { q: '', status: '', where: '', loc: '', locQ: '', locOpen: null, disposed: false, view: 'list', open: new Set(), bulk: false };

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
          <button class="btn" id="eq-bulk" title="여러 대의 담당자 · 위치 · 상태 등을 한 번에 바꿉니다">${icon('check', 16)} 일괄 수정</button>
        </div>
        <div id="eq-title" class="stock-title"></div>
        <div id="eq-sum" class="eq-sum"></div>
        <div id="eq-bulk-bar"></div>
        <div class="table-wrap"><table class="table cardify" id="eq-table">
          <thead id="eq-head"><tr><th>코드</th><th>장비</th><th>위치</th><th>담당자</th><th>상태</th><th></th></tr></thead>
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

  // ---------- 일괄 수정 모드 ----------
  // sel: 고른 장비 id · edits: 칸에서 고친 내용 (장비 id → { 항목: 새 값 }). 검색 · 위치를 바꿔 다시 그려도 유지
  const sel = new Set(), edits = new Map();
  let bulkField = '', shown = [];   // shown: 지금 표에 보이는 장비 (모두 선택의 대상)
  const HEAD = '<tr><th>코드</th><th>장비</th><th>위치</th><th>담당자</th><th>상태</th><th></th></tr>';
  const narrow = () => globalThis.matchMedia?.('(max-width: 900px)').matches;   // 좁은 화면에서는 칸에서 고치기를 빼고 "골라서 바꾸기"만
  const inline = () => admin && !narrow();
  const byId = () => new Map(rows.map((e) => [e.id, e]));
  const dirtyRows = () => bulkEditRows(edits, byId());
  const bulkCell = (e, f, label) => {
    if (!inline()) return `<td data-label="${label}">${esc(e[f]) || '<span class="muted">-</span>'}</td>`;
    const v = edits.get(e.id)?.[f];
    const dirty = v !== undefined && String(v).trim() !== String(e[f] ?? '').trim();
    return `<td data-label="${label}"><input class="sm-input eq-in ${dirty ? 'dirty' : ''}" data-f="${f}" value="${esc(v ?? e[f] ?? '')}" aria-label="${label}" maxlength="200"></td>`;
  };
  const bulkRow = (e) => `
    <tr data-id="${e.id}" class="${sel.has(e.id) ? 'sel' : ''}">
      <td class="pick-cell"><input type="checkbox" class="eq-pick" ${sel.has(e.id) ? 'checked' : ''} aria-label="${esc(e.name)} 선택"></td>
      <td data-label="코드" class="eq-code">${esc(e.code)}</td>
      ${bulkCell(e, 'name', '장비명')}${bulkCell(e, 'model', '모델')}${bulkCell(e, 'maker', '제조사')}${bulkCell(e, 'serial_no', '시리얼')}${bulkCell(e, 'owner', '담당자')}
      <td data-label="위치" class="small">${e.location_id ? `<span class="loc-cell">${locationIcon(e.location_id, { size: 14, inherit: true })}<span>${esc(e.location_path)}</span></span>` : '<span class="badge gray">위치 미지정</span>'}${e.linked_location_id ? ' <span class="badge blue">연동</span>' : ''}</td>
      ${bulkCell(e, 'place_note', '세부 위치')}
      <td data-label="상태">${eqStatusBadge(e.status)} ${eqWhereBadge(e, { detail: false })} ${eqCheckBadge(e)}</td>
    </tr>`;
  const setFields = () => BULK_SET.filter(([, , adminOnly]) => admin || !adminOnly);
  const valueControl = () => {
    if (bulkField === 'location') return `<select id="bulk-loc" aria-label="보관위치">${locationOptions(typeof state.loc === 'number' ? state.loc : '', { blank: '위치 미지정' })}</select><input id="bulk-place" class="sm-input" placeholder="세부 위치 (선택)" maxlength="200" aria-label="세부 위치">`;
    if (bulkField === 'status') return `<select id="bulk-v" aria-label="상태">${options(EQ_USABLE)}</select>`;
    if (!bulkField) return '';
    return `<input id="bulk-v" class="sm-input" placeholder="새 값 (비우면 지움)" maxlength="200" aria-label="새 값">`;
  };
  const updateBar = () => {
    const bar = $('#eq-bulk-bar'); if (!state.bulk || !bar.firstChild) return;
    const n = dirtyRows().length;
    $('#bulk-n', bar).textContent = sel.size;
    $('[data-b=apply]', bar).disabled = !sel.size || !bulkField;
    $('#bulk-dirty', bar).hidden = !n;
    $('#bulk-dirty-n', bar).textContent = n;
    const all = $('#eq-all'); if (all) { all.checked = shown.length > 0 && shown.every((e) => sel.has(e.id)); all.indeterminate = !all.checked && shown.some((e) => sel.has(e.id)); }
  };
  const drawBar = () => {
    const bar = $('#eq-bulk-bar');
    if (!state.bulk) { bar.innerHTML = ''; return; }
    bar.innerHTML = `<div class="eq-bulk">
        <span><b>일괄 수정</b> · 선택 <b id="bulk-n">0</b>대</span>
        <button type="button" class="btn sm" data-b="all">보이는 장비 모두 선택</button><button type="button" class="btn sm" data-b="none">선택 해제</button>
        <span class="bulk-set">선택한 장비의 <select id="bulk-field" aria-label="바꿀 항목"><option value="">바꿀 항목…</option>${setFields().map(([k, label]) => `<option value="${k}" ${bulkField === k ? 'selected' : ''}>${label}</option>`).join('')}</select>
          <span id="bulk-val">${valueControl()}</span><button type="button" class="btn sm primary" data-b="apply" disabled>적용</button></span>
        <span class="grow"></span>
        <span id="bulk-dirty" hidden>고친 줄 <b id="bulk-dirty-n">0</b> <button type="button" class="btn sm" data-b="revert">되돌리기</button> <button type="button" class="btn sm primary" data-b="save">고친 내용 저장</button></span>
        <button type="button" class="btn sm" data-b="exit">일괄 수정 끝내기</button>
      </div>
      <p class="hint">${inline() ? '<b>칸에서 바로 고치기</b>: 장비명 · 모델 · 제조사 · 시리얼 · 담당자 · 세부 위치를 고친 뒤 “고친 내용 저장”. ' : ''}<b>골라서 바꾸기</b>: 체크한 장비들의 ${setFields().map(([, label]) => label).join(' · ')}을(를) 같은 값으로 바꿉니다. 검색과 왼쪽 위치로 걸러 “보이는 장비 모두 선택”을 쓰면 편합니다.
        위치와 상태를 바꾸면 장비마다 이력에 남습니다. 반출 · 수리 의뢰 · 폐기와 코드 변경은 장비를 눌러 한 대씩 합니다.${admin ? '' : ' 담당자 등 장비 정보는 관리자가 바꿉니다.'}</p>`;
    updateBar();
  };
  const drawBulk = (list) => {
    shown = list.filter((e) => e.status !== '폐기');
    $('#eq-head').innerHTML = `<tr><th class="pick-cell"><input type="checkbox" id="eq-all" aria-label="보이는 장비 모두 선택"></th><th>코드</th><th>장비명</th><th>모델</th><th>제조사</th><th>시리얼</th><th>담당자</th><th>보관위치</th><th>세부 위치</th><th>상태</th></tr>`;
    $('#eq-table tbody').innerHTML = shown.length ? shown.map(bulkRow).join('') : '<tr><td colspan="10" class="muted center">조건에 맞는 장비가 없습니다.</td></tr>';
    $('#eq-all').addEventListener('change', (e) => { shown.forEach((x) => (e.target.checked ? sel.add(x.id) : sel.delete(x.id))); draw(); });
    updateBar();
  };
  // 결과 알림: 바꾸지 못한 장비가 있으면 어떤 장비가 왜 안 됐는지 창으로
  const bulkDone = async (res) => {
    if (!res.errors.length) { toast(bulkResultText(res)); return; }
    await modal({ title: '일괄 수정 결과', cancelLabel: '닫기',
      body: `<p>${esc(bulkResultText(res))}</p><div class="table-wrap tall"><table class="table compact"><thead><tr><th>코드</th><th>장비</th><th>바꾸지 못한 이유</th></tr></thead>
        <tbody>${res.errors.map((x) => `<tr><td class="eq-code">${esc(x.code || '')}</td><td>${esc(x.name || '')}</td><td class="small low">${esc(x.message)}</td></tr>`).join('')}</tbody></table></div>` });
  };
  const applySet = async () => {
    const [, label] = BULK_SET.find(([k]) => k === bulkField);
    const bar = $('#eq-bulk-bar');
    const value = bulkField === 'location' ? { location_id: $('#bulk-loc', bar).value, place_note: $('#bulk-place', bar).value } : $('#bulk-v', bar).value;
    const text = bulkField === 'location' ? `${value.location_id ? $('#bulk-loc', bar).selectedOptions[0].textContent : '위치 미지정'}${value.place_note.trim() ? ` · ${value.place_note.trim()}` : ''}` : String(value).trim();
    const names = [...sel].map((id) => byId().get(id)?.name).filter(Boolean);
    if (!(await confirmBox('골라서 바꾸기', `선택한 <b>${sel.size}대</b>의 <b>${label}</b>을(를) <b>${text ? esc(text) : '(빈 값 · 지움)'}</b>(으)로 바꿉니다.<br>
        <span class="muted small">${esc(names.slice(0, 6).join(', '))}${names.length > 6 ? ` 외 ${names.length - 6}대` : ''}</span>
        ${bulkField === 'location' ? '<br><span class="muted small">옮길 수 없는 장비(반출 · 수리 중, 보관위치 연동)는 빼고 결과에 알려 줍니다. 세부 위치는 여기 적은 값으로 바뀝니다.</span>' : ''}`, { label: '바꾸기' }))) return;
    const res = await store.api.rpc('update_equipment_bulk', { p_rows: bulkSetRows(sel, bulkField, value) });
    sel.clear();
    await load();
    await bulkDone(res);
  };
  const saveEdits = async () => {
    const list = dirtyRows(), map = byId();
    if (!list.length) return;
    const lines = list.slice(0, 8).map((r) => `<li><b>${esc(map.get(r.id).name)}</b> <span class="muted">${esc(map.get(r.id).code)}</span> — ${Object.keys(r).filter((k) => k !== 'id').map((k) => `${BULK_INLINE[k]}: ${esc(map.get(r.id)[k] || '(없음)')} → <b>${esc(r[k] || '(없음)')}</b>`).join(', ')}</li>`).join('');
    if (!(await confirmBox('고친 내용 저장', `<b>${list.length}대</b>의 정보를 바꿉니다.<ul class="list small">${lines}</ul>${list.length > 8 ? `<p class="muted small">외 ${list.length - 8}대</p>` : ''}`, { label: '저장' }))) return;
    const res = await store.api.rpc('update_equipment_bulk', { p_rows: list });
    const failed = new Set(res.errors.map((x) => x.id));
    for (const id of [...edits.keys()]) if (!failed.has(id)) edits.delete(id);   // 안 된 줄은 고친 값을 남겨 다시 고칠 수 있게
    await load();
    await bulkDone(res);
  };
  $('#eq-bulk-bar').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-b]'); if (!b) return;
    const act = b.dataset.b;
    try {
      if (act === 'all') { shown.forEach((x) => sel.add(x.id)); draw(); }
      else if (act === 'none') { sel.clear(); draw(); }
      else if (act === 'apply') { b.disabled = true; await applySet(); }
      else if (act === 'revert') { edits.clear(); draw(); }
      else if (act === 'save') { b.disabled = true; await saveEdits(); }
      else if (act === 'exit') {
        if (dirtyRows().length && !(await confirmBox('일괄 수정 끝내기', '저장하지 않은 고친 내용이 있습니다. 버리고 끝낼까요?', { danger: true, label: '버리고 끝내기' }))) return;
        state.bulk = false; sel.clear(); edits.clear(); draw();
      }
    } catch (err) { toast(err.message, 'error'); }
    updateBar();
  });
  $('#eq-bulk-bar').addEventListener('change', (e) => {
    if (e.target.id !== 'bulk-field') return;
    bulkField = e.target.value;
    $('#bulk-val').innerHTML = valueControl();
    updateBar();
  });
  $('#eq-bulk').addEventListener('click', () => { if (!state.bulk) { state.bulk = true; draw(); $('#eq-bulk-bar').scrollIntoView({ block: 'nearest' }); } });

  const draw = () => {
    if (!root.isConnected) return;
    drawTree();
    root.querySelector('.eq-main').classList.toggle('bulk-on', state.bulk);
    $('#eq-bulk').hidden = state.bulk;
    if (!$('#eq-bulk-bar').firstChild === state.bulk) drawBar();   // 모드가 바뀔 때만 다시 그림 (입력 중인 값이 지워지지 않게)
    if (!state.bulk) $('#eq-head').innerHTML = HEAD;
    const c = equipmentCounts(rows);
    const chip = (n, label, set, cls = '') => (n ? `<button type="button" class="eq-chip ${cls}" data-set='${JSON.stringify(set)}'>${label} <b>${n}</b></button>` : '');
    $('#eq-sum').innerHTML = `<span>전체 <b>${c.total}</b>대</span>${chip(c.out, '반출 중', { where: '반출 중' })}${chip(c.repair, '수리 의뢰 중', { where: '수리 의뢰 중' })}
      ${chip(c.overdue, '반입 예정일 지남', { where: 'overdue' }, 'red')}${chip(c.check, '소재 확인 필요', { where: 'check' }, 'red')}${chip(c.noLoc, '위치 미지정', { loc: 'none' })}`;
    const list = filterEquipment(rows, filter());
    $('#eq-title').innerHTML = `<b>${state.loc === '' ? '전체 위치' : state.loc === 'none' ? '위치 미지정' : esc(locationPath(state.loc))}</b> <span class="muted">· ${list.length}대${typeof state.loc === 'number' ? ' (하위 위치 포함)' : ''}</span>`;
    if (state.bulk) { drawBulk(list); return; }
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
  // 일괄 수정: 칸에서 고친 값을 기억 (원래 값과 같아지면 고친 것으로 치지 않음)
  tbody.addEventListener('input', (e) => {
    if (!state.bulk || !e.target.classList.contains('eq-in')) return;
    const id = Number(e.target.closest('tr').dataset.id), f = e.target.dataset.f, org = rows.find((x) => x.id === id);
    const same = e.target.value.trim() === String(org?.[f] ?? '').trim();
    const cur = edits.get(id) || {};
    if (same) delete cur[f]; else cur[f] = e.target.value;
    if (Object.keys(cur).length) edits.set(id, cur); else edits.delete(id);
    e.target.classList.toggle('dirty', !same);
    updateBar();
  });
  tbody.addEventListener('click', async (e) => {
    if (state.bulk) {   // 일괄 수정 중에는 줄을 눌러 고르기 (입력칸을 누른 것은 제외)
      const tr = e.target.closest('tr[data-id]');
      if (!tr || e.target.classList.contains('eq-in')) return;
      const id = Number(tr.dataset.id);
      sel.has(id) ? sel.delete(id) : sel.add(id);
      tr.classList.toggle('sel', sel.has(id)); tr.querySelector('.eq-pick').checked = sel.has(id);
      updateBar();
      return;
    }
    const g = e.target.closest('tr.group-row');
    if (g) { const k = `${state.view}:${g.dataset.g}`; state.open.has(k) ? state.open.delete(k) : state.open.add(k); draw(); return; }
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    after(await showEquipment(rows.find((x) => x.id === Number(tr.dataset.id))));
  });

  // 끌어다 놓기: 장비 행 → 보관위치 (또는 "위치 미지정"). 놓으면 이동 창이 그 위치가 골라진 채로 열림
  let dragEq = null, hoverLoc = null, hoverTimer = null;
  tbody.addEventListener('dragstart', (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    if (state.bulk) { e.preventDefault(); return; }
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
