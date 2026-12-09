// 장비 실사: 위치를 골라 그 자리에 있어야 할 장비를 하나씩 확인 (QR 라벨을 찍거나 직접 체크)
// 수량을 세지 않는다. 결과는 확인 / 못 찾음 / 반출·수리 중(자리에 없는 것이 정상) / 다른 위치에서 발견.
// 못 찾은 장비에는 "소재 확인 필요" 표시가 붙고, 진행 상황은 이 기기에 저장된다.
import { store, esc, $, fmtDate, fmtDateTime, daysUntil, locationTree, descendantIds, locationPath, locationIcon, modal, toast, confirmBox, refreshBootstrap } from './ui.js';
import { icon } from './icons.js';
import { scanContinuous } from './scanner.js';
import { equipmentReady, eqModel, eqPlace, eqStatusBadge, eqWhereBadge, moveBlocked, refreshEquipmentBadge } from './equipment.js';

export const EQ_COUNT_SCHEMA = 9;   // 장비 실사가 들어간 DB 버전
const RESULT_CLS = { 확인: 'green', '못 찾음': 'red', '반출·수리 중': 'blue', '다른 위치에서 발견': 'orange' };
const draftKey = () => `eq-count-draft:${store.me?.id || ''}`;
const newToken = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const loadDraft = () => { try { return JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch { return null; } };
const saveDraft = (d) => { try { localStorage.setItem(draftKey(), JSON.stringify(d)); } catch { /* 저장 불가 시 무시 */ } };
const clearDraft = () => { try { localStorage.removeItem(draftKey()); } catch { /* */ } };
const targetLabel = (target) => (target === 'none' ? '위치 미지정' : locationPath(target));

// ---------- 판단 (화면 없이 테스트할 수 있게 분리) ----------
// target: 'none' (위치 미지정 장비) 또는 보관위치 id (하위 위치 포함). 폐기 장비는 대상이 아님
export function countTargets(list, target) {
  const live = list.filter((e) => e.status !== '폐기');
  if (target === 'none') return live.filter((e) => !e.location_id);
  const ids = descendantIds(target);
  return live.filter((e) => ids.has(e.location_id));
}
// 찍은 코드가 무엇인지: expected(이 자리 장비) / extra(다른 위치로 되어 있는 장비) / disposed(폐기) / unknown(등록되지 않은 라벨)
export function classifyScan(code, list, expectedIds) {
  const c = String(code || '').trim().toLowerCase();
  const e = c ? list.find((x) => x.code.toLowerCase() === c) : null;
  if (!e) return { kind: 'unknown' };
  if (e.status === '폐기') return { kind: 'disposed', e };
  return { kind: expectedIds.has(e.id) ? 'expected' : 'extra', e };
}
// 실사 완료 때 보낼 내용. 표시하지 않은 장비는 unmarked 로 돌려줌(보내기 전에 어떻게 할지 물음)
export function countPayload(d, expected) {
  const items = [], unmarked = [];
  for (const e of expected) {
    const m = d.marks[e.id];
    if (m?.r) items.push({ equipment_id: e.id, result: m.r, note: m.r === 'missing' ? (m.note || '').trim() : '' });
    else unmarked.push(e);
  }
  const extras = Object.entries(d.extras).map(([id, x]) => ({ equipment_id: Number(id), move: !!x.move }));
  const note = [d.note?.trim(), d.unknown?.length ? `등록되지 않은 라벨: ${d.unknown.join(', ')}` : ''].filter(Boolean).join(' · ');
  return { payload: { location_id: d.target === 'none' ? null : d.target, token: d.token, note, items, extras }, unmarked };
}
export const countSummary = (d, expected) => {
  const n = (r) => expected.filter((e) => d.marks[e.id]?.r === r).length;
  return { found: n('found'), missing: n('missing'), away: n('away'), left: expected.filter((e) => !d.marks[e.id]?.r).length, extra: Object.keys(d.extras).length, total: expected.length };
};

function ago(date) {
  if (!date) return '<span class="muted">장비 실사 기록 없음</span>';
  const n = -daysUntil(fmtDate(date));
  return `${fmtDate(date)} <span class="muted">(${n === 0 ? '오늘' : `${n}일 전`})</span>`;
}

export async function render(root) {
  if (!equipmentReady() || (store.schemaVersion ?? 0) < EQ_COUNT_SCHEMA) {
    root.innerHTML = `<section class="card"><p><b>DB 갱신 후 사용할 수 있습니다.</b></p><p class="hint">장비 실사는 DB 버전 ${EQ_COUNT_SCHEMA} 부터 들어 있습니다 (지금 ${store.schemaVersion ?? 0}).
      ${store.me.role === 'admin' ? '<a href="#/admin?tab=system">관리 &gt; 시스템</a>에서 갱신 방법을 확인하세요.' : '관리자에게 DB 갱신을 요청하세요.'}</p></section>`;
    return;
  }
  return start(root);
}

// ---------- 시작 화면 ----------
async function start(root) {
  await refreshBootstrap();
  const [list, history] = await Promise.all([store.api.rpc('list_equipment'), store.api.rpc('list_equipment_counts', { p_limit: 30 })]);
  if (!root.isConnected) return;
  const draft = loadDraft();
  const live = list.filter((e) => e.status !== '폐기');
  const at = new Map();
  live.forEach((e) => { if (e.location_id) at.set(e.location_id, (at.get(e.location_id) || 0) + 1); });
  const total = (id) => [...descendantIds(id)].reduce((n, x) => n + (at.get(x) || 0), 0);
  const last = new Map();   // 위치별 마지막 장비 실사 (그 위치를 직접 고른 실사 기준)
  for (const h of history) { const k = h.location_id ?? 'none'; if (!last.has(k)) last.set(k, h.created_at); }
  const noLoc = live.filter((e) => !e.location_id).length;
  const tree = locationTree().filter((l) => total(l.id));   // 장비가 있는 위치만 (하위 포함)
  root.innerHTML = `
    ${draft ? `<div class="card draft-card"><div class="row-between">
        <div><b>진행 중인 장비 실사</b> · ${esc(targetLabel(draft.target))}
          <div class="muted small">${fmtDateTime(draft.started_at)} 시작 · 표시 ${Object.values(draft.marks).filter((m) => m.r).length}대${Object.keys(draft.extras).length ? ` · 다른 위치에서 발견 ${Object.keys(draft.extras).length}` : ''} · 이 기기에 저장됨</div></div>
        <div class="row"><button class="btn primary" id="ec-resume">이어서 하기</button><button class="btn" id="ec-discard">버리기</button></div></div></div>` : ''}
    <section class="card">
      <h3>${icon('qrScan', 16)} 장비 실사할 위치 고르기</h3>
      <p class="hint">위치를 고르면 그 위치(하위 위치 포함)에 있어야 할 장비 목록이 나옵니다. QR 라벨을 찍거나 직접 눌러 <b>확인</b> 또는 <b>못 찾음</b>으로 표시합니다. 수량은 세지 않습니다.
        못 찾은 장비에는 <b>소재 확인 필요</b> 표시가 붙어 장비 메뉴에서 모아 볼 수 있습니다. 장비가 없는 위치는 목록에 나오지 않습니다.</p>
      <ul class="count-locs">
        ${noLoc ? `<li><div class="grow"><b>위치 미지정</b> <span class="muted small">장비 ${noLoc}대</span><div class="small">마지막 실사: ${ago(last.get('none'))}</div></div>
          <button class="btn sm primary" data-start="none">실사 시작</button></li>` : ''}
        ${tree.map((l) => `
        <li style="padding-left:${8 + l.depth * 18}px">
          <div class="grow">${l.depth ? '└ ' : ''}${locationIcon(l.id, { size: 14 })}<b>${esc(l.name)}</b> <span class="muted small">장비 ${total(l.id)}대</span>
            <div class="small">마지막 실사: ${ago(last.get(l.id))}</div></div>
          <button class="btn sm primary" data-start="${l.id}">실사 시작</button>
        </li>`).join('')}
        ${!noLoc && !tree.length ? '<li class="muted">등록된 장비가 없습니다. 장비 메뉴에서 먼저 등록하세요.</li>' : ''}</ul>
    </section>
    <section class="card">
      <h3>최근 장비 실사</h3>
      <div class="table-wrap"><table class="table compact" id="ec-hist">
        <thead><tr><th>일시</th><th>위치</th><th class="num">확인</th><th class="num">못 찾음</th><th class="num">반출·수리 중</th><th class="num">다른 위치에서</th><th>사용자</th><th>메모</th></tr></thead>
        <tbody>${history.length ? history.map((h) => `<tr class="clickable" data-id="${h.id}">
          <td class="small">${fmtDateTime(h.created_at)}</td><td>${esc(h.location)}</td><td class="num">${h.found}</td>
          <td class="num ${h.missing ? 'low' : ''}">${h.missing || ''}</td><td class="num">${h.away || ''}</td><td class="num">${h.extra || ''}</td>
          <td>${esc(h.user_name || '')}</td><td class="small muted">${esc(h.note)}</td></tr>`).join('') : '<tr><td colspan="8" class="muted center">기록 없음</td></tr>'}</tbody>
      </table></div>
      <p class="hint">행을 누르면 그 실사의 장비별 결과를 볼 수 있습니다. 기록은 고치거나 지울 수 없습니다.</p>
    </section>`;

  const begin = (target) => { const d = { target, started_at: new Date().toISOString(), token: newToken(), marks: {}, extras: {}, unknown: [], note: '' }; saveDraft(d); counting(root, d); };
  $('#ec-resume', root)?.addEventListener('click', () => counting(root, draft));
  $('#ec-discard', root)?.addEventListener('click', async () => {
    if (await confirmBox('진행 중인 장비 실사 버리기', '표시한 내용이 모두 사라집니다. (장비 정보에는 아무 변화 없음)', { danger: true, label: '버리기' })) { clearDraft(); start(root); }
  });
  root.querySelector('.count-locs').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-start]'); if (!b) return;
    const target = b.dataset.start === 'none' ? 'none' : Number(b.dataset.start);
    if (draft && !(await confirmBox('새 장비 실사 시작', `진행 중인 실사(${esc(targetLabel(draft.target))})를 버리고 새로 시작할까요?`, { danger: true, label: '새로 시작' }))) return;
    begin(target);
  });
  $('#ec-hist', root).addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-id]'); if (!tr) return;
    const c = await store.api.rpc('get_equipment_count', { p_id: Number(tr.dataset.id) });
    modal({ title: `장비 실사 · ${c.location}`, wide: true, cancelLabel: '닫기',
      body: `<p class="small muted">${fmtDateTime(c.created_at)} · ${esc(c.user_name || '')}${c.note ? ` · ${esc(c.note)}` : ''}</p>
        <div class="table-wrap tall"><table class="table compact"><thead><tr><th>결과</th><th>코드</th><th>장비</th><th>실사 전 위치</th><th>메모</th></tr></thead>
        <tbody>${c.items.map((i) => `<tr><td><span class="badge ${RESULT_CLS[i.result] || 'gray'}">${esc(i.result)}</span></td><td class="eq-code">${esc(i.code)}</td><td>${esc(i.name)}</td><td class="small">${esc(i.place)}</td><td class="small">${esc(i.note)}</td></tr>`).join('')}</tbody></table></div>` });
  });
}

// ---------- 실사 진행 ----------
async function counting(root, d) {
  const list = await store.api.rpc('list_equipment');
  if (!root.isConnected) return;
  const byId = new Map(list.map((e) => [e.id, e]));
  const expected = countTargets(list, d.target);
  const expectedIds = new Set(expected.map((e) => e.id));
  // 그 사이 이 자리 장비가 되었거나 폐기된 것은 "다른 위치에서 발견"에서 뺌
  for (const id of Object.keys(d.extras)) { const e = byId.get(Number(id)); if (!e || e.status === '폐기' || expectedIds.has(e.id)) delete d.extras[id]; }
  // 반출 · 수리 중인 장비는 자리에 없는 것이 정상: 처음에 "반출·수리 중"으로 표시해 둠 (실제로 있으면 "확인"으로 바꿈)
  for (const e of expected) if (!d.marks[e.id] && e.whereabouts !== '제자리') d.marks[e.id] = { r: 'away' };
  saveDraft(d);

  const item = (e) => {
    const m = d.marks[e.id] || {};
    const btn = (r, label, on) => `<button type="button" class="btn sm ${m.r === r ? on : ''}" data-mark="${r}">${label}</button>`;
    return `<div class="count-item ${m.r === 'found' ? 'ok' : m.r === 'missing' ? 'diff' : ''}" data-id="${e.id}">
      <div><b>${esc(e.name)}</b> <span class="eq-code muted">${esc(e.code)}</span> ${e.status === '정상' ? '' : eqStatusBadge(e.status)} ${eqWhereBadge(e)} ${e.check_needed ? '<span class="badge red">소재 확인 필요</span>' : ''}
        <div class="muted small">${[eqModel(e), e.serial_no ? `S/N ${e.serial_no}` : ''].filter(Boolean).map(esc).join(' · ')}</div>
        <div class="small">${eqPlace(e)}</div>
        ${m.r === 'missing' ? `<input class="sm-input ec-note" maxlength="200" placeholder="메모 (선택) 예: 지난주부터 안 보임" value="${esc(m.note || '')}">` : ''}</div>
      <div class="row">${btn('found', '확인', 'primary')}${btn('missing', '못 찾음', 'danger')}${e.whereabouts !== '제자리' ? btn('away', '반출·수리 중', 'primary') : ''}</div>
    </div>`;
  };
  const draw = () => {
    if (!root.isConnected) return;
    const s = countSummary(d, expected);
    $('#ec-prog', root).innerHTML = `확인 <b>${s.found}</b> · 못 찾음 <b class="${s.missing ? 'low' : ''}">${s.missing}</b>${s.away ? ` · 반출·수리 중 <b>${s.away}</b>` : ''} · 남음 <b>${s.left}</b> / ${s.total}대${s.extra ? ` · 다른 위치에서 발견 <b>${s.extra}</b>` : ''}`;
    $('#ec-list', root).innerHTML = expected.length ? expected.map(item).join('') : '<p class="muted">이 위치로 되어 있는 장비가 없습니다. 여기서 발견한 장비의 라벨을 찍으면 아래에 추가됩니다.</p>';
    const ex = Object.keys(d.extras).map((id) => byId.get(Number(id))).filter(Boolean);
    $('#ec-extra', root).innerHTML = ex.length || d.unknown.length ? `
      ${ex.length ? `<h4>다른 위치의 장비가 여기서 발견됨 <span class="muted small">${ex.length}대</span></h4>${ex.map((e) => {
        const can = d.target !== 'none' && !moveBlocked(e);
        return `<div class="count-item diff" data-xid="${e.id}"><div><b>${esc(e.name)}</b> <span class="eq-code muted">${esc(e.code)}</span> ${eqWhereBadge(e)}
            <div class="small">장부의 위치: ${eqPlace(e)}</div>
            ${can ? `<label class="check small"><input type="checkbox" data-move ${d.extras[e.id].move ? 'checked' : ''}> 이 위치(${esc(targetLabel(d.target))})로 옮기기</label>`
              : `<div class="small muted">${d.target === 'none' ? '기록만 남깁니다.' : `${esc(moveBlocked(e))} 기록만 남깁니다.`}</div>`}</div>
          <div class="row"><button type="button" class="btn sm" data-xdel>빼기</button></div></div>`; }).join('')}` : ''}
      ${d.unknown.length ? `<h4>등록되지 않은 라벨 <span class="muted small">${d.unknown.length}개 · 실사 메모에 남습니다. 관리자가 장비 메뉴의 QR 스캔으로 등록하거나 연결하세요.</span></h4>
        <p>${d.unknown.map((c, i) => `<span class="badge gray">${esc(c)} <a href="javascript:void 0" data-udel="${i}" aria-label="빼기">✕</a></span>`).join(' ')}</p>` : ''}` : '';
  };

  root.innerHTML = `
    <section class="card count-head">
      <div class="row-between"><div><div class="count-title"><b>장비 실사</b> · ${esc(targetLabel(d.target))}</div><div class="small" id="ec-prog"></div></div>
        <div class="row"><button class="btn" id="ec-exit" title="진행 상황은 이 기기에 저장됩니다">나가기</button></div></div>
      <div class="toolbar">
        <button class="btn primary" id="ec-scan">${icon('qrScan', 18)} QR 연속 스캔</button>
        <input id="ec-code" type="search" placeholder="코드를 직접 입력하거나 스캐너로 찍고 Enter" autocapitalize="characters" spellcheck="false">
        <button class="btn" id="ec-all" title="아직 표시하지 않은 장비를 모두 확인으로">남은 것 모두 확인</button>
      </div>
    </section>
    <div id="ec-list"></div>
    <div id="ec-extra"></div>
    <div class="count-bar"><span class="small muted">${fmtDateTime(d.started_at)} 시작 · 자동 저장</span><button class="btn primary lg" id="ec-done">실사 완료</button></div>`;

  // 코드 하나 처리: 찍었을 때와 직접 입력했을 때 공통. 화면에 남길 문구를 돌려줌
  const handle = (raw) => {
    const code = String(raw || '').trim(); if (!code) return '';
    const r = classifyScan(code, list, expectedIds);
    let msg;
    if (r.kind === 'expected') { const was = d.marks[r.e.id]?.r; d.marks[r.e.id] = { r: 'found' }; msg = `✔ ${r.e.name} (${r.e.code})${was === 'found' ? ' · 이미 확인함' : ''}`; }
    else if (r.kind === 'extra') { d.extras[r.e.id] ??= { move: d.target !== 'none' && !moveBlocked(r.e) }; msg = `다른 위치의 장비: ${r.e.name} (${r.e.code}) · 장부 위치 ${r.e.location_path || '미지정'}`; }
    else if (r.kind === 'disposed') msg = `폐기된 장비입니다: ${r.e.name} (${r.e.code}). 관리자에게 알려 주세요.`;
    else { if (!d.unknown.some((c) => c.toLowerCase() === code.toLowerCase())) d.unknown.push(code.slice(0, 64)); msg = `등록되지 않은 라벨: ${code}`; }
    saveDraft(d); draw();
    return msg;
  };
  $('#ec-scan', root).addEventListener('click', () => scanContinuous(async (raw) => handle(raw)));
  $('#ec-code', root).addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const msg = handle(e.target.value); e.target.value = '';
    if (msg) toast(msg, msg.startsWith('✔') ? 'ok' : 'error');
  });
  $('#ec-all', root).addEventListener('click', async () => {
    const left = expected.filter((e) => !d.marks[e.id]?.r);
    if (!left.length) { toast('표시하지 않은 장비가 없습니다.', 'error'); return; }
    if (!(await confirmBox('남은 것 모두 확인', `아직 표시하지 않은 <b>${left.length}대</b>를 모두 “확인”으로 표시합니다. 실제로 눈으로 본 경우에만 쓰세요.`, { label: '모두 확인' }))) return;
    left.forEach((e) => { d.marks[e.id] = { r: 'found' }; }); saveDraft(d); draw();
  });
  $('#ec-list', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-mark]'); if (!b) return;
    const id = Number(b.closest('[data-id]').dataset.id), r = b.dataset.mark;
    if (d.marks[id]?.r === r) delete d.marks[id]; else d.marks[id] = { r, note: r === 'missing' ? d.marks[id]?.note || '' : '' };   // 같은 버튼을 다시 누르면 표시 해제
    saveDraft(d); draw();
  });
  $('#ec-list', root).addEventListener('input', (e) => {
    if (!e.target.classList.contains('ec-note')) return;
    const id = Number(e.target.closest('[data-id]').dataset.id);
    if (d.marks[id]) { d.marks[id].note = e.target.value; saveDraft(d); }
  });
  $('#ec-extra', root).addEventListener('click', (e) => {
    const u = e.target.closest('[data-udel]');
    if (u) { d.unknown.splice(Number(u.dataset.udel), 1); saveDraft(d); draw(); return; }
    if (e.target.closest('[data-xdel]')) { delete d.extras[e.target.closest('[data-xid]').dataset.xid]; saveDraft(d); draw(); }
  });
  $('#ec-extra', root).addEventListener('change', (e) => {
    if (e.target.matches('[data-move]')) { d.extras[e.target.closest('[data-xid]').dataset.xid].move = e.target.checked; saveDraft(d); }
  });
  $('#ec-exit', root).addEventListener('click', () => start(root));

  $('#ec-done', root).addEventListener('click', async () => {
    let { unmarked } = countPayload(d, expected);
    if (unmarked.length) {
      if (!(await confirmBox('표시하지 않은 장비', `아직 표시하지 않은 장비가 <b>${unmarked.length}대</b> 있습니다. 이 장비들을 <b>못 찾음</b>으로 기록하고 완료할까요?<br><span class="muted small">${unmarked.slice(0, 5).map((e) => esc(e.name)).join(', ')}${unmarked.length > 5 ? ` 외 ${unmarked.length - 5}대` : ''}</span>`, { label: '못 찾음으로 기록', danger: true }))) return;
      unmarked.forEach((e) => { d.marks[e.id] = { r: 'missing', note: '' }; }); saveDraft(d); draw();
    }
    const s = countSummary(d, expected);
    if (!s.total && !s.extra) { toast('확인한 장비가 없습니다.', 'error'); return; }
    const moves = Object.values(d.extras).filter((x) => x.move).length;
    const ok = await modal({ title: '장비 실사 완료', submitLabel: '완료',
      body: `<p><b>${esc(targetLabel(d.target))}</b><br>확인 ${s.found}대 · 못 찾음 <b class="${s.missing ? 'low' : ''}">${s.missing}대</b>${s.away ? ` · 반출·수리 중 ${s.away}대` : ''}${s.extra ? ` · 다른 위치에서 발견 ${s.extra}대${moves ? ` (${moves}대는 이 위치로 옮김)` : ''}` : ''}</p>
        ${s.missing ? '<p class="hint">못 찾은 장비에는 <b>소재 확인 필요</b> 표시가 붙습니다. 나중에 찾으면 장비 창에서 “소재 확인됨” 또는 “이동”으로 풀 수 있습니다.</p>' : ''}
        <label><span>메모 <small class="muted">(선택)</small></span><input name="note" maxlength="300" value="${esc(d.note || '')}" placeholder="예: 분기 정기 실사"></label>`,
      onSubmit: async (f, data) => { d.note = data.note; saveDraft(d); await store.api.rpc('submit_equipment_count', { p: countPayload(d, expected).payload }); return true; } });
    if (!ok) return;
    clearDraft();
    toast(`장비 실사를 기록했습니다.${s.missing ? ` 못 찾음 ${s.missing}대는 장비 메뉴에서 “소재 확인 필요”로 볼 수 있습니다.` : ''}`);
    refreshEquipmentBadge();
    start(root);
  });

  draw();
}
