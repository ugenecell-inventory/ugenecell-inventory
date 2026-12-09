// 장비 현황: 목록 · 모델별 · 위치별 보기, QR 스캔으로 찾기, 등록(관리자)
import { store, esc, $, debounce, options, locationOptions, descendantIds, hashParam, toast } from '../ui.js';
import { icon } from '../icons.js';
import { EQ_SCHEMA, EQ_STATUSES, EQ_WHERE, equipmentReady, eqStatusBadge, eqWhereBadge, eqPlace, eqModel, filterEquipment, groupEquipment, equipmentCounts,
  showEquipment, openEquipmentForm, openByCode, scanEquipment, refreshEquipmentBadge } from '../equipment.js';

const state = { q: '', status: '', where: '', loc: '', disposed: false, view: 'list', open: new Set() };

export async function render(root) {
  if (!equipmentReady()) {
    root.innerHTML = `<section class="card"><p><b>DB 갱신 후 사용할 수 있습니다.</b></p>
      <p class="hint">장비 기능은 DB 버전 ${EQ_SCHEMA} 부터 들어 있습니다 (지금 DB 버전 ${store.schemaVersion ?? 0}).
      ${store.me.role === 'admin' ? '<a href="#/admin?tab=system">관리 &gt; 시스템</a>에서 갱신 방법을 확인하세요.' : '관리자에게 DB 갱신을 요청하세요.'}</p></section>`;
    return;
  }
  const admin = store.me.role === 'admin';
  const fromLoc = hashParam('loc');   // 재고 현황의 "이 위치의 장비"에서 옴
  if (fromLoc) { state.loc = fromLoc; state.view = 'list'; state.q = ''; state.status = ''; state.where = ''; }
  root.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <div class="seg view-seg">${[['list', '목록'], ['model', '모델별'], ['location', '위치별']].map(([v, label]) => `<label><input type="radio" name="eq-view" value="${v}" ${state.view === v ? 'checked' : ''}> ${label}</label>`).join('')}</div>
        <input id="eq-q" type="search" placeholder="장비명, 코드, 모델, 시리얼, 담당자, 위치 검색" value="${esc(state.q)}">
        <button class="btn" id="eq-scan" title="장비의 QR 라벨을 찍어 바로 엽니다">${icon('qr', 18)}<span class="hide-sm">QR 스캔</span></button>
        <select id="eq-loc" title="보관위치 (하위 위치 포함)"><option value="">전체 위치</option><option value="none" ${state.loc === 'none' ? 'selected' : ''}>위치 미지정</option>${locationOptions(state.loc)}</select>
        <select id="eq-status">${options(EQ_STATUSES, state.status, '전체 상태')}</select>
        <select id="eq-where"><option value="">전체 소재</option>${EQ_WHERE.map((w) => `<option ${state.where === w ? 'selected' : ''}>${w}</option>`).join('')}<option value="overdue" ${state.where === 'overdue' ? 'selected' : ''}>반입 예정일 지남</option></select>
        <label class="check"><input type="checkbox" id="eq-disposed" ${state.disposed ? 'checked' : ''}> 폐기 포함</label>
        ${admin ? `<a class="btn" href="#/excel" title="장비 엑셀 올리기 · 내려받기 · 라벨용 코드 목록">${icon('sheet', 16)} 엑셀</a><button class="btn primary" id="eq-new">${icon('plus', 16)} 새 장비</button>` : ''}
      </div>
      <div id="eq-sum" class="eq-sum"></div>
      <div class="table-wrap"><table class="table cardify" id="eq-table">
        <thead><tr><th>코드</th><th>장비</th><th>위치</th><th>담당자</th><th>상태</th></tr></thead>
        <tbody><tr><td colspan="5" class="muted">불러오는 중…</td></tr></tbody>
      </table></div>
      <p class="hint">행을 누르면 이력을 보고 <b>이동 · 반출 · 반입 · 수리 의뢰 · 상태 변경</b>을 할 수 있습니다. 장비에 붙인 QR 라벨을 찍어도 같은 창이 열립니다.
        ${admin ? '라벨에 넣을 값은 장비의 “코드”입니다. 목록은 엑셀 메뉴의 “라벨용 코드 목록”으로 받을 수 있습니다.' : '등록과 정보 수정은 관리자가 합니다.'}</p>
    </section>`;

  let rows = [];
  const load = async () => { const r = await store.api.rpc('list_equipment'); if (!root.isConnected) return; rows = r; refreshEquipmentBadge(r); draw(); };
  const after = async (changed) => { if (changed) await load(); };
  const filter = () => ({ ...state, loc: state.loc === 'none' ? 'none' : state.loc ? descendantIds(state.loc) : '' });

  const row = (e, child = false) => `
    <tr data-id="${e.id}" class="clickable ${child ? 'child-row' : ''} ${e.status === '폐기' ? 'inactive' : ''}">
      <td data-label="코드" class="eq-code">${esc(e.code)}</td>
      <td class="card-title"><b>${esc(e.name)}</b>${eqModel(e) ? `<div class="muted small">${esc(eqModel(e))}${e.serial_no ? ` · S/N ${esc(e.serial_no)}` : ''}</div>` : e.serial_no ? `<div class="muted small">S/N ${esc(e.serial_no)}</div>` : ''}</td>
      <td data-label="위치" class="small">${eqPlace(e)}</td>
      <td data-label="담당자">${esc(e.owner) || '<span class="muted">-</span>'}</td>
      <td data-label="상태">${eqStatusBadge(e.status)} ${eqWhereBadge(e)}</td>
    </tr>`;

  const draw = () => {
    if (!root.isConnected) return;
    const c = equipmentCounts(rows);
    const chip = (n, label, set, cls = '') => (n ? `<button type="button" class="eq-chip ${cls}" data-set='${JSON.stringify(set)}'>${label} <b>${n}</b></button>` : '');
    $('#eq-sum').innerHTML = `<span>전체 <b>${c.total}</b>대</span>${chip(c.out, '반출 중', { where: '반출 중' })}${chip(c.repair, '수리 의뢰 중', { where: '수리 의뢰 중' })}
      ${chip(c.overdue, '반입 예정일 지남', { where: 'overdue' }, 'red')}${chip(c.noLoc, '위치 미지정', { loc: 'none' })}`;
    const list = filterEquipment(rows, filter());
    const tb = $('#eq-table tbody');
    if (!list.length) {
      tb.innerHTML = `<tr><td colspan="5" class="muted center">${rows.length ? '조건에 맞는 장비가 없습니다.' : `등록된 장비가 없습니다.${admin ? ' “새 장비”로 하나씩 넣거나 엑셀 메뉴에서 한 번에 올리세요.' : ''}`}</td></tr>`;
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
          <td data-label="상태">${st.map(([s, n]) => `${eqStatusBadge(s)}<span class="small muted"> ${n}</span>`).join(' ')}${away ? ` <span class="badge blue">자리 비움 ${away}</span>` : ''}</td>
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
  $('#eq-loc').addEventListener('change', (e) => { state.loc = e.target.value; draw(); });
  $('#eq-status').addEventListener('change', (e) => { state.status = e.target.value; draw(); });
  $('#eq-where').addEventListener('change', (e) => { state.where = e.target.value; draw(); });
  $('#eq-disposed').addEventListener('change', (e) => { state.disposed = e.target.checked; draw(); });
  root.querySelectorAll('input[name=eq-view]').forEach((x) => x.addEventListener('change', () => { state.view = x.value; draw(); }));
  $('#eq-sum').addEventListener('click', (e) => {
    const b = e.target.closest('[data-set]'); if (!b) return;
    Object.assign(state, { where: '', loc: '', status: '' }, JSON.parse(b.dataset.set));
    $('#eq-where').value = state.where; $('#eq-loc').value = state.loc; $('#eq-status').value = '';
    draw();
  });
  $('#eq-scan').addEventListener('click', async () => { try { after(await scanEquipment()); } catch (err) { toast(err.message, 'error'); } });
  $('#eq-new')?.addEventListener('click', async () => after(await openEquipmentForm()));
  $('#eq-table tbody').addEventListener('click', async (e) => {
    const g = e.target.closest('tr.group-row');
    if (g) { const k = `${state.view}:${g.dataset.g}`; state.open.has(k) ? state.open.delete(k) : state.open.add(k); draw(); return; }
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    after(await showEquipment(rows.find((x) => x.id === Number(tr.dataset.id))));
  });

  await load();
  const code = hashParam('code');   // 다른 화면에서 장비 라벨을 찍고 넘어옴
  if (code) after(await openByCode(code));
}
