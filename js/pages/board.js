// 게시판: 요청(기능 요청 · 오류 신고 · 자료 수정) / 공지 · 변경 내역
import { store, esc, $, $$, fmtDate, fmtDateTime, today, options, modal, toast, debounce, hashParam } from '../ui.js';
import { icon } from '../icons.js';
import { boardReady, BOARD_SCHEMA, REQ_KINDS, REQ_KIND_CLS, REQ_STATUS_CLS, REQ_GROUPS, filterRequests, similarRequests, requestRows, refreshBoardBadge, hideReady } from '../board.js';

const api = () => store.api;
const isAdmin = () => store.me?.role === 'admin';
const state = { tab: 'req', group: 'open', kind: '', q: '', mine: false };

const statusBadge = (s) => `<span class="badge ${REQ_STATUS_CLS[s] || 'gray'}">${esc(s)}</span>`;
const kindBadge = (k) => `<span class="badge ${REQ_KIND_CLS[k] || 'gray'}">${esc(k)}</span>`;
const text = (s) => `<div class="board-text">${esc(s)}</div>`;
const PRIVACY = '환자 이름 · 등록번호 등 <b>개인을 알 수 있는 정보는 적지 마세요.</b>';

// ---------- 요청 쓰기 / 수정 ----------
async function openRequestForm(all, r = null) {
  const id = await modal({
    title: r ? `요청 #${r.id} 수정` : '요청 쓰기', submitLabel: r ? '저장' : '올리기', wide: true,
    body: `
      <label>종류<select name="kind">${options(REQ_KINDS, r?.kind || REQ_KINDS[0])}</select></label>
      <p class="hint"><b>기능 요청</b>: 있으면 좋겠는 기능 · <b>오류 신고</b>: 동작이 이상한 것 · <b>자료 수정</b>: 제품 합치기, 주문 정정, 위치 추가처럼 관리자가 고쳐야 하는 것</p>
      <label><span>제목 * <small class="muted">(100자까지)</small></span><input name="title" required maxlength="100" value="${esc(r?.title || '')}" placeholder="예: 재고 현황에서 유효기간순 정렬"></label>
      <div id="bd-similar" class="board-similar small" hidden></div>
      <label><span>내용 <small class="muted">(어느 화면에서, 무엇을 하려다가, 어떻게 되었는지)</small></span><textarea name="body" rows="7" maxlength="2000">${esc(r?.body || '')}</textarea></label>
      <p class="hint">${PRIVACY} 올린 요청은 모든 사용자가 볼 수 있고, 지워지지 않습니다(취소만 가능).</p>`,
    onOpen: (dlg) => {
      if (r) return;
      const f = dlg.querySelector('form'), box = dlg.querySelector('#bd-similar');
      const show = () => {
        const list = similarRequests(all, f.title.value);
        box.hidden = !list.length;
        box.innerHTML = list.length ? `<b>비슷한 요청이 이미 있습니다.</b> 같은 내용이면 새로 쓰지 말고 그 요청에서 <b>나도 필요함</b>을 눌러 주세요.`
          + list.map((x) => `<div>${statusBadge(x.status)} <a href="#/board?req=${x.id}">#${x.id} ${esc(x.title)}</a> <span class="muted">${esc(x.requester || '')}</span></div>`).join('') : '';
      };
      f.title.addEventListener('input', debounce(show, 250));
    },
    onSubmit: (f, d) => api().rpc('save_board_request', { p: { id: r?.id, kind: d.kind, title: d.title, body: d.body } }),
  });
  if (id === undefined) return false;
  toast(r ? '요청을 수정했습니다.' : '요청을 올렸습니다.');
  return true;
}

// ---------- 요청 상세 ----------
const STATUS_BTNS = { 접수: [['진행 중', '진행 중으로', ''], ['완료', '완료 처리', 'primary'], ['보류', '보류', '']],
  '진행 중': [['완료', '완료 처리', 'primary'], ['보류', '보류', ''], ['접수', '접수로 되돌리기', 'ghost']],
  완료: [['진행 중', '다시 진행 중으로', 'ghost']], 보류: [['진행 중', '진행 중으로', ''], ['접수', '접수로 되돌리기', 'ghost']], 취소: [] };

async function changeStatus(r, to) {
  const need = ['완료', '보류'].includes(to);
  const ok = await modal({
    title: `요청 #${r.id}: ${r.status} → ${to}`, submitLabel: to === '완료' ? '완료 처리' : '저장',
    body: `<div class="summary small"><b>${esc(r.title)}</b> · ${esc(r.requester || '')}</div>
      <label>${to === '완료' ? '처리 내용' : to === '보류' ? '보류 사유' : '메모'}${need ? ' *' : ''}
        <textarea name="note" rows="4" maxlength="1000" ${need ? 'required' : ''} placeholder="${to === '완료' ? '무엇을 어떻게 처리했는지 (요청자와 모든 사용자가 봅니다)' : to === '보류' ? '왜 지금 하지 않는지' : '(선택)'}"></textarea></label>
      ${to === '완료' ? `<label class="check"><input type="checkbox" name="publish" ${r.kind === '기능 요청' ? 'checked' : ''}> 변경 내역에도 올리기 (오늘 날짜로 한 줄 추가)</label>
        <label id="bd-pub-title"><span>변경 내역 제목</span><input name="publish_title" maxlength="100" value="${esc(r.title)}"></label>` : ''}`,
    onOpen: (dlg) => {
      const f = dlg.querySelector('form'); if (!f.publish) return;
      const sync = () => { dlg.querySelector('#bd-pub-title').hidden = !f.publish.checked; };
      f.publish.addEventListener('change', sync); sync();
    },
    onSubmit: (f, d) => api().rpc('board_request_action', { p_id: r.id, p_action: 'status',
      p: { status: to, note: d.note, publish: !!d.publish, publish_title: d.publish_title } }),
  });
  if (ok === undefined) return false;
  toast(`${to}(으)로 바꿨습니다.`);
  return true;
}

// 가리기 (관리자): 지우지 않고 일반 사용자에게 내용을 보이지 않게 함. 되돌릴 수 있음
async function askHide(r, what) {
  return (await modal({ title: `${what} 가리기`, submitLabel: '가리기', danger: true,
    body: `<div class="summary small"><b>#${r.id} ${esc(r.title)}</b></div>
      <p class="hint">${what === '요청' ? '가린 요청은 일반 사용자의 목록에서 빠지고 열 수 없습니다.' : '가린 글은 일반 사용자에게 "관리자가 가린 글입니다"로만 보입니다.'}
        지워지지는 않고, 관리자는 계속 볼 수 있으며 <b>가리기 취소</b>로 되돌릴 수 있습니다.</p>
      <label>사유 *<input name="note" required maxlength="200" placeholder="예: 개인정보 포함, 잘못 올림, 중복"></label>`,
    onSubmit: (f, d) => d.note }));
}

async function showRequest(id, all, onChange) {
  for (;;) {
    let r;
    try { r = await api().rpc('get_board_request', { p_id: Number(id) }); } catch (err) { toast(err.message, 'error'); return; }
    const mine = r.user_id === store.me?.id;
    const open = ['접수', '진행 중'].includes(r.status);
    let again = false;
    await modal({
      title: `요청 #${r.id}`, cancelLabel: '닫기', wide: true,
      body: `
        ${r.hidden ? `<div class="warn-box">${icon('alert', 16)}<div><b>가린 요청입니다.</b> 일반 사용자에게는 보이지 않습니다. 사유: ${esc(r.hidden_note || '-')} · ${esc(r.hidden_by || '')} · ${fmtDate(r.hidden_at)}</div></div>` : ''}
        <div class="board-head">${statusBadge(r.status)} ${kindBadge(r.kind)} <b class="board-title">${esc(r.title)}</b></div>
        <div class="muted small">${esc(r.requester || '-')} · ${fmtDateTime(r.created_at)}</div>
        ${r.body ? text(r.body) : '<p class="muted small">(내용 없음)</p>'}
        ${r.status_note ? `<div class="summary small board-result"><b>${r.status === '완료' ? '처리 내용' : r.status === '진행 중' || r.status === '접수' ? '메모' : `${esc(r.status)} 사유`}</b> · ${esc(r.handler || r.requester || '')}${r.handled_at ? ` · ${fmtDate(r.handled_at)}` : ''}${text(r.status_note)}
          ${r.notice_id ? '<div class="muted">변경 내역에도 올라가 있습니다.</div>' : ''}</div>` : ''}
        <div class="board-actions">
          ${!mine && open ? `<button type="button" class="btn sm ${r.voted ? 'primary' : ''}" data-ba="vote" title="같은 요청을 새로 쓰는 대신 눌러 주세요">${icon('plus', 14)} 나도 필요함 ${Number(r.votes) || ''}</button>`
            : `<span class="muted small">나도 필요함 ${Number(r.votes) || 0}명</span>`}
          ${mine && r.status === '접수' ? '<button type="button" class="btn sm" data-ba="edit">수정</button>' : ''}
          ${mine && open ? '<button type="button" class="btn sm" data-ba="cancel">요청 취소</button>' : ''}
          ${isAdmin() ? (STATUS_BTNS[r.status] || []).map(([to, label, cls]) => `<button type="button" class="btn sm ${cls}" data-ba="status" data-to="${to}">${label}</button>`).join('') : ''}
          ${isAdmin() && hideReady() ? `<button type="button" class="btn sm ghost" data-ba="${r.hidden ? 'unhide' : 'hide'}">${r.hidden ? '가리기 취소' : '가리기'}</button>` : ''}
        </div>
        <h4>진행 기록 · 댓글</h4>
        ${r.log.length ? `<ul class="timeline">${r.log.map((c) => `<li data-cid="${c.id}" class="${c.hidden ? 'board-hidden' : ''}">
          <span class="dot ${c.kind === '상태' ? 'blue' : c.kind === '수정' ? 'purple' : 'gray'}"></span>
          <div class="grow">${c.kind === '댓글' ? '' : `<span class="badge ${c.kind === '상태' ? 'blue' : 'purple'}">${c.kind === '상태' ? '처리 기록' : '수정'}</span> `}
            ${c.hidden ? `<span class="badge gray">가림</span>${isAdmin() ? ` <span class="muted small">사유: ${esc(c.hidden_note || '-')}</span>` : ''}` : ''}
            ${c.hidden && !isAdmin() ? '<div class="muted board-text">관리자가 가린 글입니다.</div>' : text(c.body)}
            <div class="muted small">${fmtDateTime(c.created_at)} · ${esc(c.user_name || '-')}</div></div>
          ${isAdmin() && hideReady() && c.kind !== '상태' ? `<button type="button" class="btn xs ghost" data-ba="${c.hidden ? 'unhide_comment' : 'hide_comment'}">${c.hidden ? '가리기 취소' : '가리기'}</button>` : ''}</li>`).join('')}</ul>`
          : '<p class="muted small">아직 댓글이 없습니다.</p>'}
        <label>댓글<textarea id="bd-comment" rows="2" maxlength="1000" placeholder="보충 설명이나 질문 (올린 댓글은 지울 수 없습니다)"></textarea></label>
        <div class="row-between"><span class="hint">${PRIVACY}</span><button type="button" class="btn sm primary" data-ba="comment">댓글 올리기</button></div>`,
      onOpen: (dlg) => dlg.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-ba]'); if (!b || b.disabled) return;
        b.disabled = true;
        try {
          let ok = false;
          if (b.dataset.ba === 'vote') { await api().rpc('board_request_action', { p_id: r.id, p_action: 'vote' }); ok = true; }
          else if (b.dataset.ba === 'comment') {
            const body = dlg.querySelector('#bd-comment').value.trim();
            if (!body) { toast('댓글 내용을 입력하세요.', 'error'); return; }
            await api().rpc('board_request_action', { p_id: r.id, p_action: 'comment', p: { body } }); ok = true;
          } else if (b.dataset.ba === 'hide') {
            const note = await askHide(r, '요청');
            if (note !== undefined) { await api().rpc('board_request_action', { p_id: r.id, p_action: 'hide', p: { note } }); toast('요청을 가렸습니다.'); ok = true; }
          } else if (b.dataset.ba === 'unhide') { await api().rpc('board_request_action', { p_id: r.id, p_action: 'unhide' }); toast('가리기를 취소했습니다.'); ok = true; }
          else if (b.dataset.ba === 'hide_comment') {
            const note = await askHide(r, '글');
            if (note !== undefined) { await api().rpc('board_request_action', { p_id: r.id, p_action: 'hide_comment', p: { comment_id: Number(b.closest('[data-cid]').dataset.cid), note } }); toast('글을 가렸습니다.'); ok = true; }
          } else if (b.dataset.ba === 'unhide_comment') {
            await api().rpc('board_request_action', { p_id: r.id, p_action: 'unhide_comment', p: { comment_id: Number(b.closest('[data-cid]').dataset.cid) } }); toast('가리기를 취소했습니다.'); ok = true;
          } else if (b.dataset.ba === 'edit') ok = await openRequestForm(all, r);
          else if (b.dataset.ba === 'status') ok = await changeStatus(r, b.dataset.to);
          else if (b.dataset.ba === 'cancel') {
            ok = (await modal({ title: `요청 #${r.id} 취소`, submitLabel: '요청 취소', danger: true,
              body: `<div class="summary small"><b>${esc(r.title)}</b></div><p class="hint">취소한 요청은 목록의 "보류 · 취소"에 남고, 다시 되살릴 수 없습니다.</p>
                <label>사유<input name="note" maxlength="200" placeholder="(선택) 예: 다른 방법으로 해결"></label>`,
              onSubmit: (f, d) => api().rpc('board_request_action', { p_id: r.id, p_action: 'cancel', p: { note: d.note } }) })) !== undefined;
          }
          if (ok) { again = true; dlg.close(); }
        } catch (err) { toast(err.message, 'error'); } finally { b.disabled = false; }
      }),
    });
    if (!again) return;
    await onChange?.();
  }
}

// ---------- 공지 · 변경 내역 쓰기 ----------
async function openNoticeForm(kind, n = null) {
  const isLog = (n?.kind || kind) === '변경 내역';
  const ok = await modal({
    title: n ? `${n.kind} 수정` : isLog ? '변경 내역 추가' : '공지 쓰기', submitLabel: n ? '저장' : '올리기', wide: true,
    body: `
      <label><span>제목 * <small class="muted">(100자까지)</small></span><input name="title" required maxlength="100" value="${esc(n?.title || '')}" placeholder="${isLog ? '예: 재고 현황에 유효기간순 정렬 추가' : '예: 12/20 전체 재고 실사 예정'}"></label>
      <label>내용<textarea name="body" rows="6" maxlength="2000">${esc(n?.body || '')}</textarea></label>
      ${isLog ? `<label>언제부터<input name="effective_date" type="date" required value="${esc(fmtDate(n?.effective_date) || today())}"></label>` : ''}
      <p class="hint">${isLog ? '무엇이 언제부터 가능해졌는지 남깁니다.' : '올리면 모든 사용자의 대시보드 위쪽에 띠로 보이고, 각자 "확인"을 누르면 사라집니다.'} ${PRIVACY}</p>`,
    onSubmit: (f, d) => api().rpc('save_notice', { p: { id: n?.id, kind: n?.kind || kind, title: d.title, body: d.body, effective_date: d.effective_date } }),
  });
  if (ok === undefined) return false;
  toast('저장했습니다.');
  return true;
}

export async function render(root) {
  if (!boardReady()) {
    root.innerHTML = `<section class="card"><p><b>DB 갱신 후 쓸 수 있습니다.</b> (DB 버전 ${store.schemaVersion ?? 0} → ${BOARD_SCHEMA})</p>
      <p class="hint">${isAdmin() ? '<a href="#/admin?tab=system">관리 › 시스템</a>에서 갱신 방법을 확인하세요.' : '관리자에게 알려 주세요.'}</p></section>`;
    return;
  }
  if (hashParam('tab') === 'notice') state.tab = 'notice';
  let data = { requests: [], notices: [] };
  let fresh = new Set();   // 이번에 처음 본(안 읽었던) 공지 · 변경 내역

  root.innerHTML = `<div class="tabs"><button data-tab="req">요청</button><button data-tab="notice">공지 · 변경 내역</button></div><div id="bd-body"></div>`;
  const body = $('#bd-body', root);
  const setTabs = () => $$('.tabs [data-tab]', root).forEach((b) => {
    b.classList.toggle('sel', b.dataset.tab === state.tab);
    const n = b.dataset.tab === 'req' ? (isAdmin() ? data.requests.filter((r) => r.status === '접수').length : 0)
      : data.notices.filter((x) => x.active && !x.read && !fresh.has(x.id)).length;
    b.innerHTML = `${b.dataset.tab === 'req' ? '요청' : '공지 · 변경 내역'}${n ? ` <span class="badge red">${n}</span>` : ''}`;
  });

  const load = async () => {
    const d = await api().rpc('list_board');
    if (!root.isConnected) return false;
    data = d; return true;
  };

  // ----- 요청 -----
  const drawReq = () => {
    const list = filterRequests(data.requests, state, store.me?.id);
    const count = (g) => filterRequests(data.requests, { ...state, group: g }, store.me?.id).length;
    body.innerHTML = `<section class="card">
      <div class="toolbar">
        <div class="tabs inline">${Object.entries(REQ_GROUPS).map(([k, g]) => `<button data-group="${k}" class="${state.group === k ? 'sel' : ''}">${g.label} ${count(k) || ''}</button>`).join('')}</div>
        <select id="bd-kind">${options(REQ_KINDS, state.kind, '전체 종류')}</select>
        <input id="bd-q" type="search" placeholder="제목, 내용, 요청자, #번호 검색" value="${esc(state.q)}">
        <label class="check"><input type="checkbox" id="bd-mine" ${state.mine ? 'checked' : ''}> 내 요청만</label>
        <button class="btn" id="bd-xlsx">엑셀</button>
        <button class="btn primary" id="bd-new">${icon('plus', 16)} 요청 쓰기</button>
      </div>
      <p class="hint">생각나거나 불편한 점을 바로 적어 두세요. 관리자가 확인해 <b>접수 → 진행 중 → 완료</b>(또는 보류)로 표시합니다. 이미 있는 요청이면 새로 쓰지 말고 <b>나도 필요함</b>을 눌러 주세요.</p>
      <div class="table-wrap"><table class="table cardify" id="bd-table">
        <thead><tr><th>상태</th><th>종류</th><th>제목</th><th>요청</th><th class="num">나도 필요함</th><th>처리</th></tr></thead>
        <tbody>${list.length ? list.map((r) => `<tr data-req="${r.id}" class="clickable ${r.hidden ? 'board-hidden' : ''}">
          <td data-label="상태">${statusBadge(r.status)}${r.hidden ? ' <span class="badge gray" title="일반 사용자에게는 보이지 않습니다">가림</span>' : ''}<div class="muted small">#${r.id}</div></td>
          <td data-label="종류">${kindBadge(r.kind)}</td>
          <td class="card-title"><b>${esc(r.title)}</b>${Number(r.comments) ? ` <span class="muted small">댓글 ${r.comments}</span>` : ''}
            ${r.body ? `<div class="muted small board-clip">${esc(r.body)}</div>` : ''}</td>
          <td data-label="요청" class="small nowrap">${esc(r.requester || '-')}<div class="muted">${fmtDate(r.created_at)}</div></td>
          <td data-label="나도 필요함" class="num">${Number(r.votes) ? `<b>${r.votes}</b>${r.voted ? ' <span class="muted small">(나)</span>' : ''}` : '<span class="muted">-</span>'}</td>
          <td data-label="처리" class="small">${r.status_note ? `<div class="board-clip">${esc(r.status_note)}</div>` : ''}${r.handler ? `<div class="muted">${esc(r.handler)} · ${fmtDate(r.handled_at)}</div>` : ''}</td>
        </tr>`).join('') : `<tr><td colspan="6" class="muted center">${state.q || state.kind || state.mine ? '조건에 맞는 요청이 없습니다.' : REQ_GROUPS[state.group].empty}</td></tr>`}</tbody></table></div>
    </section>`;
  };

  // ----- 공지 · 변경 내역 -----
  const noticeItem = (n) => `<li data-notice="${n.id}" class="${n.active ? '' : 'inactive'}">
      <span class="dot ${n.kind === '공지' ? 'orange' : 'green'}"></span>
      <div class="grow">${n.kind === '변경 내역' ? `<span class="muted small nowrap">${esc(fmtDate(n.effective_date))}</span> ` : ''}<b>${esc(n.title)}</b>
        ${fresh.has(n.id) ? '<span class="badge red">새 글</span>' : ''}${n.active ? '' : ' <span class="badge gray">내림</span>'}
        ${n.request_id ? ` <a class="small" href="#/board?req=${n.request_id}">요청 #${n.request_id}</a>` : ''}
        ${n.body ? text(n.body) : ''}
        <div class="muted small">${n.kind === '공지' ? `${fmtDateTime(n.created_at)} · ` : ''}${esc(n.author || '시스템')}</div></div>
      ${isAdmin() ? `<div class="actions"><button class="btn sm" data-na="edit">수정</button><button class="btn sm" data-na="toggle">${n.active ? '내리기' : '다시 올리기'}</button></div>` : ''}</li>`;
  const drawNotice = () => {
    const notices = data.notices.filter((n) => n.kind === '공지');
    const logs = data.notices.filter((n) => n.kind === '변경 내역');
    body.innerHTML = `
      <section class="card">
        <div class="row-between"><h3>공지</h3>${isAdmin() ? `<button class="btn primary" data-new="공지">${icon('plus', 16)} 공지 쓰기</button>` : ''}</div>
        ${notices.length ? `<ul class="timeline board-notices">${notices.map(noticeItem).join('')}</ul>` : '<p class="muted">공지가 없습니다.</p>'}
      </section>
      <section class="card">
        <div class="row-between"><h3>변경 내역</h3>${isAdmin() ? `<button class="btn" data-new="변경 내역">${icon('plus', 16)} 변경 내역 추가</button>` : ''}</div>
        <p class="hint">무엇이 언제부터 가능해졌는지 날짜순으로 남깁니다. 요청을 완료 처리할 때 함께 올릴 수 있습니다.</p>
        ${logs.length ? `<ul class="timeline board-notices">${logs.map(noticeItem).join('')}</ul>` : '<p class="muted">변경 내역이 없습니다.</p>'}
      </section>`;
  };
  // 이 탭을 연 것으로 읽음 처리 (이번에 처음 본 글은 "새 글"로 한 번 보여 줌)
  const markRead = async () => {
    const ids = data.notices.filter((n) => n.active && !n.read).map((n) => n.id);
    if (!ids.length) return;
    ids.forEach((id) => fresh.add(id));
    try { await api().rpc('mark_notices_read', { p_ids: ids }); refreshBoardBadge(); } catch (err) { console.error(err); }
  };

  const draw = async () => {
    if (state.tab === 'notice') { await markRead(); drawNotice(); } else drawReq();
    setTabs();
  };
  const reload = async () => { if (await load()) { await draw(); refreshBoardBadge(); } };

  root.querySelector('.tabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]'); if (!b) return;
    state.tab = b.dataset.tab; draw();
  });
  body.addEventListener('click', async (e) => {
    const g = e.target.closest('[data-group]');
    if (g) { state.group = g.dataset.group; drawReq(); return; }
    if (e.target.closest('#bd-new')) { if (await openRequestForm(data.requests)) { state.group = 'open'; await reload(); } return; }
    if (e.target.closest('#bd-xlsx')) {
      try {
        const { exportXlsx } = await import('../xlsx.js');
        await exportXlsx(`요청목록_${today()}.xlsx`, [{ name: '요청', title: `게시판 요청 목록 (${today()})`, rows: requestRows(filterRequests(data.requests, state, store.me?.id)),
          freezeCols: 4, center: ['상태', '종류', '요청자', '처리자'], widths: { 제목: 36, 내용: 60, '처리 내용': 50 }, note: '주황 = 접수, 파랑 = 진행 중, 초록 = 완료' }]);
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const nw = e.target.closest('[data-new]');
    if (nw) { if (await openNoticeForm(nw.dataset.new)) await reload(); return; }
    const na = e.target.closest('[data-na]');
    if (na) {
      const n = data.notices.find((x) => x.id === Number(na.closest('[data-notice]').dataset.notice));
      try {
        if (na.dataset.na === 'edit') { if (await openNoticeForm(n.kind, n)) await reload(); }
        else { await api().rpc('save_notice', { p: { id: n.id, active: !n.active } }); toast(n.active ? '내렸습니다. (관리자에게만 보입니다)' : '다시 올렸습니다.'); await reload(); }
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (e.target.closest('a')) return;
    const tr = e.target.closest('[data-req]');
    if (tr) await showRequest(tr.dataset.req, data.requests, reload);
  });
  body.addEventListener('change', (e) => {
    if (e.target.id === 'bd-kind') { state.kind = e.target.value; drawReq(); }
    if (e.target.id === 'bd-mine') { state.mine = e.target.checked; drawReq(); }
  });
  body.addEventListener('input', debounce((e) => {
    if (e.target.id !== 'bd-q') return;
    state.q = e.target.value; drawReq();
    const q = $('#bd-q', body); q.focus(); q.setSelectionRange(q.value.length, q.value.length);
  }, 250));

  if (!(await load())) return;
  await draw();
  const req = hashParam('req');
  if (req) { state.tab = 'req'; await draw(); await showRequest(req, data.requests, reload); }
}
