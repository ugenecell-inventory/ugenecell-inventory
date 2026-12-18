// 대시보드
import { store, categoryNames, esc, fmtQty, fmtDate, fmtDateTime, refreshAlertBadge, warnDays, isAutoCat, toast } from '../ui.js';
import { icon } from '../icons.js';
import { openFefoIssue, scanAndIssue } from '../actions.js';
import { equipmentReady, equipmentCounts, scanEquipment } from '../equipment.js';
import { refreshBoardBadge } from '../board.js';
import { installStrip, bindInstall } from '../install.js';

export const TYPE_COLOR = { 입고: 'green', 출고: 'blue', 이동: 'gray', 소분: 'purple', 상태변경: 'gray', 실사조정: 'orange', 폐기: 'red', 반납: 'green' };

export async function render(root) {
  const [products, stock, alertsRaw, tx, orders] = await Promise.all([
    store.api.rpc('list_products'), store.api.rpc('list_stock'), refreshAlertBadge(),
    store.api.rpc('list_transactions', { p_limit: 10 }), store.api.rpc('list_orders'),
  ]);
  // 중복 의심 제품 묶음 수 (관리자만. 이전 DB 등으로 못 불러오면 표시하지 않음)
  const dupGroups = store.me.role === 'admin' ? await store.api.rpc('merge_candidates').then((c) => new Set(c.filter((g) => !g.dismissed).map((g) => g.ids.join(','))).size, () => 0) : 0;
  const eqc = equipmentReady() ? await store.api.rpc('list_equipment').then(equipmentCounts, () => null) : null;   // 장비: 자리를 비운 것만 알림
  const board = await refreshBoardBadge();   // 안 읽은 공지 (게시판). 이전 DB 면 null
  if (!root.isConnected) return;   // 불러오는 사이 다른 화면으로 이동함
  const alertsFailed = alertsRaw === null;   // 경고를 불러오지 못함 ("경고 없음"으로 보이면 안 됨)
  const alerts = alertsRaw || [];
  const openOrders = orders.filter((o) => ['요청', '주문중'].includes(o.status));
  const un = (k) => alerts.filter((a) => a.kind === k && !a.ack);
  const acked = (k) => alerts.filter((a) => a.kind === k && a.ack).length;   // 확인했지만 원인이 아직 남은 것
  const tone = (k, bad) => (alertsFailed ? 'orange' : un(k).length ? bad : acked(k) ? 'orange' : 'ok');
  const foot = (k, base) => (alertsFailed ? '불러오지 못함 · 새로고침' : `${base}${acked(k) ? ` · 확인 후 미해결 ${acked(k)}` : ''}`);
  const cnt = (k) => (alertsFailed ? '?' : un(k).length);
  const openAcked = alerts.filter((a) => a.ack).length;
  const active = products.filter((p) => p.active);
  const byCat = categoryNames(true).map((c) => [c, active.filter((p) => p.category === c).length]);
  const urgent = alerts.filter((a) => !a.ack).slice(0, 6);
  // 정리 필요: 처음 자료를 일단 올린 뒤 채워 넣을 것 (있을 때만 표시)
  const todo = [[active.filter((p) => isAutoCat(p.cat_no)).length, '#/products?todo=cat', 'Cat# 없는 제품', '개'], [stock.filter((s) => !s.lot_no).length, '#/stock?todo=lot', 'Lot 없는 재고', '건'],
    [dupGroups, '#/admin?tab=merge', '중복 의심 제품', '묶음']].filter(([n]) => n);
  const stat = (href, ic, tone, label, value, foot) => `
    <a class="stat ${tone}" href="${href}">
      <span class="stat-ico">${icon(ic, 20)}</span>
      <span class="label">${label}</span>
      <span class="value">${value}</span>
      <span class="foot">${foot}</span>
    </a>`;

  root.innerHTML = `
    ${installStrip('dashboard')}
    ${(board?.notices || []).map((n) => `<div class="notice-strip" data-notice="${n.id}">${icon('bell', 16)}
      <div class="grow"><b>${esc(n.title)}</b> <span class="muted small">공지 · ${esc(n.author || '')} · ${fmtDate(n.created_at)}</span>${n.body ? `<div class="small notice-body">${esc(n.body)}</div>` : ''}</div>
      <button class="btn xs" data-notice-read>확인</button></div>`).join('')}
    <div class="stats">
      ${stat('#/products', 'flask', 'brand', '등록 제품', active.length, byCat.filter(([, n]) => n).map(([c, n]) => `${esc(c)} ${n}`).join(' · ') || '제품 없음')}
      ${stat('#/stock', 'boxes', 'brand', '재고 항목', stock.length, 'Lot · 위치별')}
      ${stat('#/alerts', 'alert', tone('expired', 'red'), '유효기간 만료', cnt('expired'), foot('expired', '미확인'))}
      ${stat('#/alerts', 'clock', tone('expiring', 'orange'), '유효기간 임박', cnt('expiring'), foot('expiring', `${warnDays()}일 이내 · 미확인`))}
      ${stat('#/orders', 'cart', openOrders.length ? 'brand' : 'ok', '진행 중 주문', openOrders.length,
        `요청 ${openOrders.filter((o) => o.status === '요청').length} · 주문중 ${openOrders.filter((o) => o.status === '주문중').length}`)}
      ${stat('#/alerts', 'trendDown', tone('low', 'red'), '재고 부족', cnt('low'), foot('low', '사용 가능 ≤ 최소 · 미확인'))}
    </div>
    <div class="quick">
      <a class="btn primary" href="#/receive">${icon('inbound', 16)} 입고 등록</a>
      <button class="btn" id="q-scan">${icon('camera', 16)} 스캔 출고</button>
      <button class="btn" id="q-fefo">${icon('clock', 16)} FEFO 출고</button>
      ${equipmentReady() ? `<button class="btn" id="q-eq" title="장비에 붙인 QR 라벨을 찍어 그 장비를 바로 엽니다 (이동 · 반출 · 반입)">${icon('qrScan', 16)} 장비 QR 스캔</button>` : ''}
      <a class="btn" href="#/stock">${icon('boxes', 16)} 재고 현황 · 출고 · 이동</a>
      <a class="btn" href="#/excel">${icon('sheet', 16)} 엑셀 일괄등록</a>
    </div>
    ${todo.length ? `<p class="todo-note small">${icon('clipboard', 14)} <b>정리 필요</b> ${todo.map(([n, href, label, u]) => `<a href="${href}">${label} ${n}${u}</a>`).join(' · ')} <span class="muted">— 급하지 않습니다. 알게 될 때 채워 넣으세요.</span></p>` : ''}
    ${eqc && (eqc.out || eqc.repair || eqc.check) ? `<p class="todo-note small">${icon('equip', 14)} <b>장비</b> <a href="#/equipment">반출 중 ${eqc.out}대 · 수리 의뢰 중 ${eqc.repair}대</a>${eqc.overdue ? ` · <a href="#/equipment" class="low">반입 예정일 지남 ${eqc.overdue}대</a>` : ''}${eqc.check ? ` · <a href="#/equipment" class="low">소재 확인 필요 ${eqc.check}대</a>` : ''}</p>` : ''}
    <div class="cols">
      <section class="card">
        <div class="card-head"><h3>최근 기록</h3><a href="#/history" class="more">전체 보기 ${icon('arrowRight', 14)}</a></div>
        <ul class="timeline">${tx.length ? tx.map((t) => `<li>
          <span class="dot ${TYPE_COLOR[t.type] || 'gray'}"></span>
          <div><span class="badge ${TYPE_COLOR[t.type] || 'gray'}">${esc(t.type)}</span> <b>${esc(t.product_name)}</b>
            ${fmtQty(t.qty)} ${esc(t.unit)}${t.type === '소분' ? ` → ${fmtQty(t.child_qty)} ${esc(t.child_unit)}` : ''}
            <div class="muted small">${t.from_path ? esc(t.from_path) : ''}${t.to_path && t.to_path !== t.from_path ? ' → ' + esc(t.to_path) : ''}${t.note ? ' · ' + esc(t.note) : ''}</div>
            <div class="muted small">${fmtDateTime(t.created_at)} · ${esc(t.user_name)}</div></div></li>`).join('')
          : '<li class="empty">아직 기록이 없습니다. 입고부터 시작하세요.</li>'}</ul>
      </section>
      <section class="card">
        <div class="card-head"><h3>확인이 필요한 항목</h3><a href="#/alerts" class="more">경고함 ${icon('arrowRight', 14)}</a></div>
        ${urgent.length ? `<ul class="mini-alerts">${urgent.map((a) => `<li>
          <span class="mini-ico ${a.kind === 'expiring' ? 'orange' : 'red'}">${icon(a.kind === 'low' ? 'trendDown' : a.kind === 'expired' ? 'alert' : 'clock', 16)}</span>
          <div><b>${esc(a.name)}</b><div class="muted small">${a.kind === 'low'
            ? `사용 가능 ${fmtQty(a.available ?? a.total)} / 최소 ${fmtQty(a.min_stock)} ${esc(a.unit)}${Number(a.incoming) > 0 ? ` · 입고 예정 ${fmtQty(a.incoming)}` : ''}`
            : `Lot ${esc(a.lot_no || '-')} · ${esc(fmtDate(a.expiry_date))} ${a.days_left < 0 ? `(${-a.days_left}일 지남)` : `(D-${a.days_left})`}`}</div></div></li>`).join('')}</ul>`
          : alertsFailed ? `<div class="empty-state">${icon('alert', 28)}<p>경고를 불러오지 못했습니다. 새로고침해 주세요.</p></div>`
          : `<div class="empty-state">${icon('check', 28)}<p>확인할 경고가 없습니다.</p></div>`}
        ${openAcked ? `<p class="small acked-note">${icon('clock', 14)} 확인했지만 아직 해결되지 않은 경고 <b>${openAcked}건</b> — 만료 재고 폐기, 재입고 등으로 원인이 없어져야 사라집니다. <a href="#/alerts">경고함</a></p>` : ''}
      </section>
    </div>`;
  bindInstall(root);
  root.querySelector('#q-fefo').addEventListener('click', async () => { if (await openFefoIssue()) render(root); });
  root.querySelectorAll('[data-notice-read]').forEach((b) => b.addEventListener('click', async () => {
    const box = b.closest('[data-notice]');
    try { await store.api.rpc('mark_notices_read', { p_ids: [Number(box.dataset.notice)] }); box.remove(); refreshBoardBadge(); }
    catch (err) { toast(err.message, 'error'); }
  }));
  root.querySelector('#q-scan').addEventListener('click', async () => { if (await scanAndIssue()) render(root); });
  root.querySelector('#q-eq')?.addEventListener('click', async () => {
    try { if (await scanEquipment()) render(root); } catch (err) { toast(err.message, 'error'); }
  });
}
