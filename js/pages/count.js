// 실사: 위치를 골라 재고를 하나씩 확인(맞음 / 실제 수량), 차이는 사유별로 한 번에 반영
import { store, esc, $, $$, fmtQty, fmtDate, fmtDateTime, daysUntil, locationTree, descendantIds, locationPath, locationOptions,
  options, STATUSES, modal, toast, confirmBox, catTag, expiryBadge, refreshBootstrap, refreshAlertBadge, debounce, qtyUnit, hashParam } from '../ui.js';
import { icon } from '../icons.js';
import { exportStocktakes } from '../exports.js';
import { scanWithCamera, parseBarcode } from '../scanner.js';
import { attachProductPicker } from '../picker.js';

const REASONS_DOWN = ['미기록 사용', '파손/분실', '셈 착오·기록 오류', '기타'];
const REASONS_UP = ['셈 착오·기록 오류', '기타'];
const reasonsFor = (r, m) => (Number(m.counted) < r.expected ? REASONS_DOWN : REASONS_UP);
const REASON_HINT = { '미기록 사용': '출고로 기록 (용도: 실사 확인)', '파손/분실': '실사 조정', '셈 착오·기록 오류': '실사 조정', 기타: '실사 조정' };
const keyOf = (r) => `${r.lot_id}|${r.location_id}`;
const draftKey = () => `stocktake-draft:${store.me?.id || ''}`;
const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const loadDraft = () => { try { return JSON.parse(localStorage.getItem(draftKey()) || 'null'); } catch { return null; } };
const saveDraft = (d) => { try { localStorage.setItem(draftKey(), JSON.stringify(d)); } catch { /* 저장 불가 시 무시 */ } };
const clearDraft = () => {
  const d = loadDraft();
  try { localStorage.removeItem(draftKey()); } catch { /* */ }
  if (d?.key) store.api.rpc('end_stocktake', { p_key: d.key }).catch(() => {});   // '실사 중' 안내 끝내기
};

function ago(date) {
  if (!date) return '<span class="muted">실사 기록 없음</span>';
  const d = -daysUntil(fmtDate(date));
  return `${fmtDate(date)} <span class="muted">(${d === 0 ? '오늘' : `${d}일 전`})</span>`;
}

// 실사 메뉴: 재고 실사 / 장비 실사 탭. 재고 실사를 진행하는 동안(#/count?resume)에는 탭 없이 실사 화면만 보임
let mode = 'stock';
export async function render(root) {
  const draft = loadDraft();
  if (draft && location.hash.includes('resume')) { mode = 'stock'; return counting(root, draft); }
  if (hashParam('tab') === 'equipment') mode = 'eq';
  root.innerHTML = `<div class="tabs"><button data-mode="stock">재고 실사</button><button data-mode="eq">장비 실사</button></div><div id="count-body"></div>`;
  const show = async (m) => {
    mode = m;
    $$('.tabs [data-mode]', root).forEach((b) => b.classList.toggle('sel', b.dataset.mode === m));
    // 탭마다 새 상자에 그림: 앞 탭이 늦게 받은 응답으로 지금 탭을 덮어쓰지 못하게 (떨어진 상자는 isConnected 가 false)
    const body = document.createElement('div');
    $('#count-body', root).replaceChildren(body);
    try {
      if (m === 'eq') await (await import('../equipment-count.js')).render(body);
      else await start(body, loadDraft());
    } catch (err) { if (body.isConnected) body.innerHTML = `<div class="card"><p class="form-error">${esc(err.message)}</p></div>`; }
  };
  root.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-mode]'); if (b) show(b.dataset.mode); });
  await show(mode);
}

// ---------- 시작 화면 ----------
async function start(root, draft) {
  await refreshBootstrap();
  const [stock, history] = await Promise.all([store.api.rpc('list_stock'), store.api.rpc('list_stocktakes', { p_limit: 30 })]);
  if (!root.isConnected) return;   // 불러오는 사이 다른 화면으로 이동함
  const counts = new Map();
  stock.forEach((s) => counts.set(s.location_id, (counts.get(s.location_id) || 0) + 1));
  const tree = locationTree();
  const total = (id) => [...descendantIds(id)].reduce((n, x) => n + (counts.get(x) || 0), 0);
  root.innerHTML = `
    ${draft ? `<div class="card draft-card"><div class="row-between">
        <div><b>진행 중인 실사</b> · ${esc(locationPath(draft.location_id))}
          <div class="muted small">${fmtDateTime(draft.started_at)} 시작 · 확인 ${Object.keys(draft.marks).length} / ${draft.rows.length}${draft.found.length ? ` · 발견 ${draft.found.length}` : ''} · 이 기기에 저장됨</div></div>
        <div class="row"><button class="btn primary" id="c-resume">이어서 하기</button><button class="btn" id="c-discard">버리기</button></div></div></div>` : ''}
    <section class="card">
      <h3>${icon('check', 16)} 실사할 위치 고르기</h3>
      <p class="hint">위치를 고르면 그 위치(하위 칸 포함)의 재고 목록이 나옵니다. 하나씩 <b>맞음</b> 또는 <b>실제 수량</b>을 입력하고, 끝나면 차이만 사유와 함께 한 번에 반영합니다. 진행 상황은 이 기기에 자동 저장됩니다.</p>
      <ul class="count-locs">${tree.map((l) => `
        <li style="padding-left:${8 + l.depth * 18}px">
          <div class="grow">${l.depth ? '└ ' : ''}<b>${esc(l.name)}</b> <span class="muted small">재고 ${total(l.id)}건</span>
            <div class="small">마지막 실사: ${ago(l.last_count)}</div></div>
          <button class="btn sm ${total(l.id) ? 'primary' : ''}" data-start="${l.id}">실사 시작</button>
        </li>`).join('') || '<li class="muted">보관위치가 없습니다.</li>'}</ul>
    </section>
    <section class="card">
      <div class="row-between"><h3>실사 기록</h3>${history.length ? `<button class="btn sm" id="c-export" title="실사 기록과 항목별 결과를 엑셀로">${icon('sheet', 14)} 엑셀</button>` : ''}</div>
      ${history.length ? `<ul class="list">${history.map((h) => `<li class="clickable-row" data-st="${h.id}">
        <b>${esc(h.location)}</b> <span class="muted small">실사 #${h.id}</span>
        <div class="small">확인 ${h.checked}건 · ${h.diffs ? `<span class="low">차이 ${h.diffs}건</span>` : '차이 없음'}${h.found ? ` · 추가 발견 ${h.found}건` : ''}${h.note ? ` · ${esc(h.note)}` : ''}</div>
        <div class="muted small">${fmtDateTime(h.created_at)} · ${esc(h.user_name || '')}</div></li>`).join('')}</ul>` : '<p class="muted">아직 실사 기록이 없습니다.</p>'}
    </section>`;

  root.querySelector('#c-resume')?.addEventListener('click', () => { location.hash = '#/count?resume'; });
  root.querySelector('#c-export')?.addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try { await exportStocktakes(await store.api.rpc('list_stocktakes', { p_limit: 1000 })); } catch (err) { toast(err.message, 'error'); } finally { b.disabled = false; }
  });
  root.querySelector('#c-discard')?.addEventListener('click', async () => {
    if (await confirmBox('진행 중인 실사 버리기', '입력한 확인 내용이 모두 사라집니다. (재고에는 아무 변화 없음)', { danger: true, label: '버리기' })) { clearDraft(); start(root, null); }
  });
  root.onclick = async (e) => {
    const b = e.target.closest('[data-start]');
    if (b) {
      if (draft && !(await confirmBox('새 실사 시작', '진행 중인 실사가 있습니다. 버리고 새로 시작할까요?', { danger: true, label: '새로 시작' }))) return;
      const locId = Number(b.dataset.start);
      const ids = descendantIds(locId);
      const order = new Map(locationTree().map((l, i) => [l.id, i]));
      const rows = stock.filter((s) => ids.has(s.location_id))
        .sort((a, c) => (order.get(a.location_id) ?? 0) - (order.get(c.location_id) ?? 0) || a.name.localeCompare(c.name, 'ko'))
        .map((s) => ({ lot_id: s.lot_id, location_id: s.location_id, expected: Number(s.qty), unit: s.unit, name: s.name, company: s.company,
          cat_no: s.cat_no, category: s.category, subcategory: s.subcategory, lot_no: s.lot_no, expiry_date: s.expiry_date, status: s.status,
          gtin: s.gtin, parent_lot_id: s.parent_lot_id }));
      const d = { location_id: locId, started_at: new Date().toISOString(), key: newKey(), rows, marks: {}, found: [], note: '' };
      if (draft) clearDraft();   // 버린 이전 실사의 '실사 중' 안내도 끝냄
      saveDraft(d);
      location.hash = '#/count?resume';
      return;
    }
    const st = e.target.closest('[data-st]');
    if (st) showStocktake(Number(st.dataset.st));
  };
}

// ---------- 확인 화면 ----------
function counting(root, d) {
  root.onclick = null;
  if (!d.key) { d.key = newKey(); saveDraft(d); }
  // 다른 사람의 입출고 화면에 '실사 중' 안내가 뜨도록 서버에 알림 (막지는 않음, 실패해도 실사는 계속)
  store.api.rpc('begin_stocktake', { p_location: d.location_id, p_key: d.key }).catch(() => {});
  const state = { q: '', filter: 'all' };
  const total = d.rows.length;
  root.innerHTML = `
    <section class="card count-head">
      <div class="row-between">
        <div><b class="count-title">${esc(locationPath(d.location_id))}</b> <span class="muted small">실사 중 · ${fmtDateTime(d.started_at)} 시작</span></div>
        <button class="btn sm" id="c-exit" title="진행 상황은 저장됩니다">나가기</button>
      </div>
      <div class="progress"><span id="c-bar"></span></div>
      <div class="toolbar">
        <div class="seg"><label><input type="radio" name="cf" value="all" checked> 전체</label><label><input type="radio" name="cf" value="todo"> 미확인</label><label><input type="radio" name="cf" value="diff"> 차이</label></div>
        <input id="c-q" type="search" placeholder="제품명, Lot, Cat# 검색">
        <button class="btn" id="c-scan" title="바코드로 찾기">${icon('camera', 18)}<span class="hide-sm">스캔</span></button>
        <button class="btn" id="c-found">${icon('plus', 16)} 목록에 없는 물품</button>
      </div>
    </section>
    <div id="c-list"></div>
    <div id="c-foundlist"></div>
    <div class="count-bar"><span id="c-sum"></span><button class="btn primary" id="c-done">완료하고 반영</button></div>`;

  const mark = (k) => d.marks[k];
  const status = (r) => { const m = mark(keyOf(r)); if (!m || m.counted === null || m.counted === undefined || m.counted === '') return 'todo'; return Number(m.counted) === r.expected ? 'ok' : 'diff'; };
  const save = () => { saveDraft(d); summary(); };
  const summary = () => {
    if (!root.isConnected) return;
    const st = d.rows.map(status);
    const done = st.filter((x) => x !== 'todo').length, diff = st.filter((x) => x === 'diff').length;
    $('#c-sum').innerHTML = `확인 <b>${done}</b>/${total} · 차이 <b class="${diff ? 'low' : ''}">${diff}</b>${d.found.length ? ` · 발견 ${d.found.length}` : ''}`;
    $('#c-bar').style.width = `${total ? Math.round((done / total) * 100) : 100}%`;
  };
  const reasonSel = (r, m) => {
    const list = reasonsFor(r, m);
    return `<div class="reason-row">
      <select data-f="reason" aria-label="차이 사유">${options(list, m.reason || '', '차이 사유 선택 *')}</select>
      <input data-f="note" maxlength="100" placeholder="메모 (선택)" value="${esc(m.note || '')}">
      ${m.reason ? `<span class="muted small">→ ${esc(REASON_HINT[m.reason])}</span>` : ''}</div>`;
  };
  const item = (r) => {
    const k = keyOf(r), m = mark(k) || {}, st = status(r);
    return `<div class="count-item ${st}" data-k="${k}">
      <div class="ci-main">
        <div>${catTag(r.category, r.subcategory)} <b>${esc(r.name)}</b></div>
        <div class="muted small">Lot ${esc(r.lot_no || '-')}${r.parent_lot_id ? ' (소분)' : ''} · ${expiryBadge(r.expiry_date)} · ${esc(r.company)} · ${esc(r.cat_no)}</div>
      </div>
      <div class="ci-qty">
        <div class="ci-expected">${r.recount && status(r) === 'todo' ? '<span class="badge orange">다시 세기</span> ' : ''}<span class="muted small">장부</span> <b>${fmtQty(r.expected)}</b> ${esc(r.unit)}</div>
        <div class="ci-input">
          <button class="btn sm ${st === 'ok' ? 'primary' : ''}" data-ok>${icon('check', 14)} 맞음</button>
          <input type="number" step="any" min="0" inputmode="decimal" data-f="counted" placeholder="실제" value="${m.counted ?? ''}" aria-label="실제 수량">
        </div>
      </div>
      ${st === 'diff' ? reasonSel(r, m) : ''}
    </div>`;
  };
  const draw = () => {
    if (!root.isConnected) return;
    const q = state.q.trim().toLowerCase();
    const list = d.rows.filter((r) => (state.filter === 'all' || status(r) === state.filter) &&
      (!q || [r.name, r.lot_no, r.cat_no, r.company, r.subcategory].some((v) => String(v || '').toLowerCase().includes(q))));
    let html = '', lastLoc = null;
    for (const r of list) {
      if (r.location_id !== lastLoc) { lastLoc = r.location_id; html += `<h4 class="count-loc">${icon('pin', 14)} ${esc(locationPath(r.location_id))}</h4>`; }
      html += item(r);
    }
    $('#c-list').innerHTML = html || `<div class="card"><p class="muted">${total ? '조건에 맞는 항목이 없습니다.' : '이 위치에는 장부상 재고가 없습니다. 실물이 있으면 "목록에 없는 물품"으로 추가하세요.'}</p></div>`;
    $('#c-foundlist').innerHTML = d.found.length ? `<section class="card"><h4>목록에 없던 물품 (반영 시 입고로 기록)</h4><ul class="list">${d.found.map((f, i) => `
      <li class="row-between"><span><b>${esc(f.name)}</b> ${fmtQty(f.qty)} ${esc(f.unit)} · Lot ${esc(f.lot_no || '-')} → ${esc(locationPath(f.location_id))}${f.note ? ` <span class="muted small">${esc(f.note)}</span>` : ''}</span>
      <button class="btn sm" data-unfound="${i}">삭제</button></li>`).join('')}</ul></section>` : '';
    summary();
  };
  const redrawItem = (k) => {
    const r = d.rows.find((x) => keyOf(x) === k);
    const el = root.querySelector(`.count-item[data-k="${k}"]`);
    if (el && r) { el.outerHTML = item(r); }
    summary();
  };

  const list = $('#c-list');
  list.addEventListener('click', (e) => {
    const okBtn = e.target.closest('[data-ok]'); if (!okBtn) return;
    const k = okBtn.closest('.count-item').dataset.k, r = d.rows.find((x) => keyOf(x) === k);
    d.marks[k] = { counted: r.expected };
    save(); redrawItem(k);
  });
  list.addEventListener('change', (e) => {
    const el = e.target.closest('[data-f]'); if (!el) return;
    const k = el.closest('.count-item').dataset.k;
    const m = d.marks[k] || (d.marks[k] = {});
    if (el.dataset.f === 'counted') {
      if (el.value === '') delete d.marks[k];
      else {
        m.counted = Number(el.value); if (m.counted < 0) m.counted = 0;
        // 차이 방향이 바뀌면(부족 ↔ 초과) 맞지 않는 사유는 지움: 화면에는 빈칸인데 이전 사유가 그대로 반영되는 것 방지
        const r = d.rows.find((x) => keyOf(x) === k);
        if (m.reason && r && !reasonsFor(r, m).includes(m.reason)) delete m.reason;
      }
      save(); redrawItem(k);
      root.querySelector(`.count-item[data-k="${k}"] [data-f=reason]`)?.focus();
    } else { m[el.dataset.f] = el.value; save(); if (el.dataset.f === 'reason') redrawItem(k); }
  });
  list.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.dataset.f === 'counted') e.target.blur(); });

  root.querySelectorAll('input[name=cf]').forEach((x) => x.addEventListener('change', () => { state.filter = x.value; draw(); }));
  $('#c-q').addEventListener('input', debounce((e) => { state.q = e.target.value; draw(); }));
  $('#c-exit').addEventListener('click', () => { location.hash = '#/count'; });
  $('#c-scan').addEventListener('click', async () => {
    const raw = await scanWithCamera(); if (!raw) return;
    const p = parseBarcode(raw);
    const hits = d.rows.filter((r) => (p.gtin && r.gtin === p.gtin) || (p.lot && String(r.lot_no).toLowerCase() === p.lot.toLowerCase()) || String(r.lot_no).toLowerCase() === p.raw.toLowerCase() || r.cat_no.toLowerCase() === p.raw.toLowerCase());
    const exact = p.lot ? hits.filter((r) => String(r.lot_no).toLowerCase() === p.lot.toLowerCase()) : hits;
    const found = exact.length ? exact : hits;
    if (!found.length) { toast('이 위치의 목록에 없는 바코드입니다. 실물이 있으면 "목록에 없는 물품"으로 추가하세요.', 'error'); return; }
    state.filter = 'all'; root.querySelector('input[name=cf][value=all]').checked = true;
    state.q = found.length === 1 ? (found[0].lot_no || found[0].name) : found[0].name; $('#c-q').value = state.q; draw();
    root.querySelector('.count-item [data-f=counted]')?.focus();
  });
  $('#c-foundlist').addEventListener('click', (e) => {
    const b = e.target.closest('[data-unfound]'); if (!b) return;
    d.found.splice(Number(b.dataset.unfound), 1); save(); draw();
  });
  $('#c-found').addEventListener('click', async () => {
    const products = (await store.api.rpc('list_products')).filter((p) => p.active);
    const ids = descendantIds(d.location_id);
    let product = null;
    const ok = await modal({
      title: '목록에 없는 물품 추가', submitLabel: '추가',
      body: `<p class="hint">장부에 없던 재고를 발견했을 때 추가합니다. 반영하면 <b>입고</b>로 기록됩니다(비고: 실사 발견). 다른 위치에서 옮겨 온 것이 확실하면 실사 후 재고 화면에서 <b>이동</b>으로 처리하는 편이 정확합니다.</p>
        <label>제품 *<input name="product" placeholder="제품명·Cat# 검색"></label>
        <div class="grid2">
          <label>Lot<input name="lot_no"></label>
          <label>유효기간<input name="expiry_date" type="date"></label>
          <label>수량 *<input name="qty" type="number" step="any" min="0" required inputmode="decimal"></label>
          <label>위치 *<select name="location_id">${locationTree().filter((l) => ids.has(l.id)).map((l) => `<option value="${l.id}">${esc(l.path)}</option>`).join('')}</select></label>
        </div>
        <label>메모<input name="note" maxlength="100" placeholder="예: 박스 뒤쪽에서 발견"></label>`,
      onOpen: (dlg) => attachProductPicker(dlg.querySelector('[name=product]'), { getProducts: () => products, onSelect: (p) => { product = p; } }),
      onSubmit: (f, v) => {
        if (!product) throw new Error('목록에서 제품을 고르세요. 새 제품이면 입고 화면에서 먼저 등록하세요.');
        if (!(Number(v.qty) > 0)) throw new Error('수량을 입력하세요.');
        d.found.push({ product_id: product.id, name: product.name, unit: product.unit, lot_no: v.lot_no, expiry_date: v.expiry_date, qty: Number(v.qty), location_id: Number(v.location_id), note: v.note });
        return true;
      },
    });
    if (ok) { save(); draw(); }
  });
  $('#c-done').addEventListener('click', () => review(root, d, status));

  draw();
}

// ---------- 검토 후 반영 ----------
async function review(root, d, status) {
  const checked = d.rows.filter((r) => status(r) !== 'todo');
  const diffs = d.rows.filter((r) => status(r) === 'diff');
  const todo = d.rows.length - checked.length;
  const missing = diffs.filter((r) => { const m = d.marks[keyOf(r)]; return !m.reason || !reasonsFor(r, m).includes(m.reason); });
  if (missing.length) { toast(`차이가 있는 ${missing.length}건의 사유를 골라 주세요.`, 'error'); return; }
  if (!checked.length && !d.found.length) { toast('확인한 항목이 없습니다.', 'error'); return; }
  if (!d.key) { d.key = newKey(); saveDraft(d); }   // 같은 실사가 두 번 반영되지 않도록 서버가 이 값으로 중복을 걸러냄
  const res = await modal({
    title: '실사 반영 확인', submitLabel: '반영', wide: true,
    body: `
      <div class="stats trace-stats">
        <div class="stat"><span class="label">확인</span><span class="value sm">${checked.length}건</span></div>
        <div class="stat ${diffs.length ? 'orange' : 'ok'}"><span class="label">차이</span><span class="value sm">${diffs.length}건</span></div>
        <div class="stat"><span class="label">추가 발견</span><span class="value sm">${d.found.length}건</span></div>
        <div class="stat"><span class="label">미확인</span><span class="value sm">${todo}건</span></div>
      </div>
      ${todo ? `<p class="warn-box">${icon('alert', 16)}<span>미확인 ${todo}건은 <b>변경하지 않습니다</b>. 나중에 다시 실사하면 됩니다.</span></p>` : ''}
      ${diffs.length ? `<h4>차이 반영 내역</h4><ul class="list small">${diffs.map((r) => { const m = d.marks[keyOf(r)]; const delta = Number(m.counted) - r.expected; return `
        <li><b>${esc(r.name)}</b> Lot ${esc(r.lot_no || '-')} · ${esc(locationPath(r.location_id))}<br>
        장부 ${fmtQty(r.expected)} → 실제 ${fmtQty(m.counted)} ${esc(r.unit)} (<b class="${delta < 0 ? 'low' : ''}">${delta > 0 ? '+' : ''}${fmtQty(delta)}</b>) · ${esc(m.reason)} → ${esc(REASON_HINT[m.reason])}${m.note ? ` · ${esc(m.note)}` : ''}</li>`; }).join('')}</ul>` : ''}
      <p class="hint">반영은 <b>셀 때 본 차이만큼</b> 현재 수량에 적용됩니다. 실사를 시작한 뒤 입출고가 있었던 항목은 반영하지 않고 다시 세도록 안내합니다.</p>
      <label>실사 메모<input name="note" maxlength="200" placeholder="예: 12월 정기 실사" value="${esc(d.note || '')}"></label>`,
    onSubmit: (f, v) => store.api.rpc('submit_stocktake', { p: {
      location_id: d.location_id, note: v.note, client_key: d.key,
      items: checked.map((r) => { const m = d.marks[keyOf(r)]; return { lot_id: r.lot_id, location_id: r.location_id, expected: r.expected, counted: Number(m.counted), reason: m.reason || '', note: m.note || '' }; }),
      found: d.found.map((x) => ({ product_id: x.product_id, lot_no: x.lot_no, expiry_date: x.expiry_date, qty: x.qty, location_id: x.location_id, note: x.note })),
    } }),
  });
  if (!res) return;
  if (res.conflicts) {
    // 실사 시작 뒤 입출고가 있었던 줄: 장부 수량을 지금 값으로 바꾸고 그 줄만 다시 세게 함 (아무것도 반영되지 않았음)
    for (const c of res.conflicts) {
      const r = d.rows.find((x) => x.lot_id === Number(c.lot_id) && x.location_id === Number(c.location_id));
      if (!r) continue;
      r.expected = Number(c.current); r.recount = true;
      delete d.marks[keyOf(r)];
    }
    saveDraft(d);
    await confirmBox('다시 세어 주세요',
      `실사를 시작한 뒤 <b>${res.conflicts.length}건</b>에 입출고가 있었습니다. 센 수량이 그 전인지 후인지 알 수 없어 <b>아무것도 반영하지 않았습니다.</b><br>
      해당 항목의 장부 수량을 지금 값으로 바꿨으니, <b>"다시 세기"</b> 표시된 항목만 다시 확인한 뒤 반영하세요.`, { label: '확인' });
    return counting(root, d);
  }
  clearDraft();
  refreshAlertBadge();
  toast(`실사 #${res.id} 반영 완료 — 확인 ${res.checked}건, 차이 ${res.diffs}건${res.found ? `, 발견 ${res.found}건` : ''}`);
  location.hash = '#/count';
  setTimeout(() => showStocktake(res.id), 400);
}

export async function showStocktake(id) {
  const s = await store.api.rpc('get_stocktake', { p_id: id });
  const cls = { 일치: 'green', 출고: 'blue', 실사조정: 'orange', '추가 발견': 'purple' };
  await modal({
    title: `실사 #${s.id} · ${s.location}`, wide: true, cancelLabel: '닫기',
    body: `<div class="summary">${fmtDateTime(s.created_at)} · ${esc(s.user_name || '')} · 확인 ${s.checked}건 · 차이 ${s.diffs}건 · 추가 발견 ${s.found}건${s.note ? `<br>${esc(s.note)}` : ''}</div>
      <div class="table-wrap"><table class="table compact cardify"><thead><tr><th>제품</th><th>Lot</th><th>위치</th><th class="num">장부</th><th class="num">실제</th><th>결과</th><th>사유 · 메모</th></tr></thead>
      <tbody>${s.items.map((i) => `<tr>
        <td class="card-title"><b>${esc(i.product)}</b><div class="muted small">${esc(i.company)} · ${esc(i.cat_no)}</div></td>
        <td data-label="Lot">${esc(i.lot_no || '-')}</td><td data-label="위치" class="small">${esc(i.location)}</td>
        <td data-label="장부" class="num">${fmtQty(i.expected)}</td><td data-label="실제" class="num">${qtyUnit(i.counted, i.unit || '')}</td>
        <td data-label="결과"><span class="badge ${cls[i.result] || 'gray'}">${esc(i.result)}</span></td>
        <td data-label="사유 · 메모" class="small">${esc([i.reason, i.note].filter(Boolean).join(' · '))}</td></tr>`).join('')}</tbody></table></div>`,
  });
}
