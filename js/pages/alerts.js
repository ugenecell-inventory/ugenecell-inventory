// 경고함: 유효기간 만료 / 임박, 재고 부족을 모아서 확인
import { store, esc, $, fmtQty, fmtDate, fmtDateTime, modal, toast, refreshAlertBadge, warnDays, downloadXlsx } from '../ui.js';
import { showProduct } from './products.js';
import { openOrderRequest, orderBadge } from './orders.js';
import { exportAlerts } from '../exports.js';

const state = { unackedOnly: true };

const KINDS = {
  expired: { title: '유효기간 만료', cls: 'red', desc: '재고가 남아있는데 유효기간이 지난 항목' },
  expiring: { title: '유효기간 임박', cls: 'orange', desc: () => `${warnDays()}일 이내 만료 예정` },
  low: { title: '재고 부족', cls: 'red', desc: '사용 가능 재고(만료·보류·폐기대기 제외)가 최소재고 이하인 제품' },
};

export async function render(root) {
  root.innerHTML = `
    <section class="card">
      <div class="toolbar">
        <div class="grow"></div>
        <label class="check"><input type="checkbox" id="a-unacked" ${state.unackedOnly ? 'checked' : ''}> 미확인만 보기</label>
        <button class="btn" id="a-xlsx">엑셀 내보내기</button>
      </div>
      <p class="hint"><b>확인</b>은 "봤다"는 표시일 뿐 해결이 아닙니다. 경고는 원인이 없어져야(만료 재고 폐기·상태 변경, 재입고 등) 사라지며, 그 전까지는 <b>확인 후 미해결</b>로 남습니다.
        누가 언제 확인했는지 기록됩니다. 재고 부족은 다시 입고되어 해소되면 확인 기록이 지워지고, 다음에 부족해지면 새 경고로 뜹니다.
        ${store.me.role === 'admin' ? '임박 기준일은 관리 > 설정에서 바꿀 수 있습니다.' : ''}</p>
      <div id="a-body" class="muted">불러오는 중…</div>
    </section>`;

  let alerts = [], failed = false;
  const load = async () => { const r = await refreshAlertBadge(); failed = r === null; alerts = r || []; draw(); };

  const draw = () => {
    const body = $('#a-body', root);
    if (!root.isConnected || !body) return; // 다른 화면으로 이동한 뒤 늦게 도착한 갱신
    if (failed) {   // 불러오지 못한 것을 "경고 없음"으로 보이지 않게
      body.innerHTML = '<p class="form-error">경고를 불러오지 못했습니다. 통신 상태를 확인하고 <a href="javascript:void 0" id="a-retry">다시 시도</a>하세요.</p>';
      body.classList.remove('muted');
      $('#a-retry', body).onclick = () => { body.textContent = '불러오는 중…'; load(); };
      return;
    }
    const html = Object.entries(KINDS).map(([kind, k]) => {
      const all = alerts.filter((a) => a.kind === kind);
      const list = all.filter((a) => !state.unackedOnly || !a.ack);
      const unacked = all.filter((a) => !a.ack).length;
      const ackedN = all.length - unacked;
      return `<div class="alert-group">
        <h3><span class="badge ${k.cls}">${unacked}</span> ${k.title} <span class="muted small">${typeof k.desc === 'function' ? k.desc() : k.desc} · 전체 ${all.length}건${ackedN ? ` (확인 후 미해결 ${ackedN})` : ''}</span></h3>
        ${list.length ? `<ul class="alert-list">${list.map((a) => item(a, k)).join('')}</ul>` : '<p class="muted small">해당 없음</p>'}
      </div>`;
    }).join('');
    body.innerHTML = html;
    body.classList.remove('muted');
  };

  const item = (a) => `
    <li class="${a.ack ? 'acked' : ''}" data-key="${esc(a.key)}">
      <div class="grow">
        <a href="javascript:void 0" data-prod="${a.product_id}"><b>${esc(a.name)}</b></a> <span class="muted small">${esc(a.company)} · ${esc(a.cat_no)}</span>
        <div class="small">${a.kind === 'low'
          ? `사용 가능 <b class="low">${fmtQty(a.available ?? a.total)} ${esc(a.unit)}</b> / 최소 ${fmtQty(a.min_stock)}${Number(a.total) !== Number(a.available ?? a.total) ? ` <span class="muted">(총 ${fmtQty(a.total)} · 만료·보류 포함)</span>` : ''}${Number(a.incoming) > 0 ? ` · <span class="badge blue">입고 예정 ${fmtQty(a.incoming)}</span>` : ''}
             ${a.open_order ? ` · <a href="#/orders">주문 #${a.open_order.id}</a> ${orderBadge(a.open_order.status)}` : ''}`
          : `Lot <b>${esc(a.lot_no || '-')}</b> · 유효기간 <b>${esc(fmtDate(a.expiry_date))}</b>
             (${a.days_left < 0 ? `${-a.days_left}일 지남` : `D-${a.days_left}`}) · ${fmtQty(a.total)} ${esc(a.unit)} · ${esc(a.status)}
             <div class="muted">${esc(a.locations)}</div>`}</div>
        ${a.ack ? `<div class="small ack">✔ ${esc(a.ack.user_name)} 확인 · ${fmtDateTime(a.ack.acked_at)}${a.ack.note ? ` · ${esc(a.ack.note)}` : ''}</div>` : ''}
      </div>
      ${a.kind === 'low' && !a.open_order ? `<button class="btn sm" data-order="${a.product_id}">주문 요청</button>` : ''}
      ${a.ack ? '<button class="btn sm" data-unack>확인 취소</button>' : '<button class="btn sm primary" data-ack>확인</button>'}
    </li>`;

  $('#a-unacked').addEventListener('change', (e) => { state.unackedOnly = e.target.checked; draw(); });
  $('#a-body').addEventListener('click', async (e) => {
    const li = e.target.closest('li[data-key]');
    const prodLink = e.target.closest('[data-prod]');
    if (prodLink) {
      const p = (await store.api.rpc('list_products')).find((x) => x.id === Number(prodLink.dataset.prod));
      if (p && await showProduct(p)) load();
      return;
    }
    if (!li) return;
    const key = li.dataset.key;
    const ord = e.target.closest('[data-order]');
    if (ord) {
      if (await openOrderRequest({ product_id: Number(ord.dataset.order), reason: '재고 부족' })) load();
      return;
    }
    if (e.target.closest('[data-ack]')) {
      const ok = await modal({
        title: '경고 확인', submitLabel: '확인 처리',
        body: `<label>메모 (선택)<input name="note" maxlength="200" placeholder="예: 주문 완료, 폐기 예정, 사용 가능 확인"></label>`,
        onSubmit: (f, d) => store.api.rpc('ack_alert', { p_key: key, p_note: d.note }),
      });
      if (ok !== undefined) { await load(); toast('확인 처리했습니다.'); }
    } else if (e.target.closest('[data-unack]')) {
      await store.api.rpc('unack_alert', { p_key: key }); load();
    }
  });
  $('#a-xlsx').addEventListener('click', () => exportAlerts(alerts).catch((err) => toast(err.message, 'error')));

  await load();
}
