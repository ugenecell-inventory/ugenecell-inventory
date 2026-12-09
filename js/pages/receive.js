// 입고: 제품 검색(초성) · 새 제품 빠른 등록 · 바코드 · 다시 입고
import { store, stockText, esc, $, fmtQty, fmtDateTime, today, options, STATUSES, categorySelects, bindCategorySelects, catTag, locationOptions, toast, refreshAlertBadge, confirmLargeQty, confirmNotCounting } from '../ui.js';
import { scanButton, attachScan } from '../scanner.js';
import { attachProductPicker } from '../picker.js';
import { suggestFromBarcode, sourceNote } from '../lookup.js';
import { icon } from '../icons.js';
import { equipmentReady } from '../equipment.js';

let lastLoc = '';

// 다른 화면에서 "다시 입고": #/receive?product=ID&loc=ID
export function receiveAgainHref(productId, locationId) {
  return `#/receive?product=${productId}${locationId ? `&loc=${locationId}` : ''}`;
}

export async function render(root) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  if (params.get('loc')) lastLoc = params.get('loc');

  root.innerHTML = `
    <div class="cols">
      <section class="card">
        <form id="recv-form" class="form" autocomplete="off" novalidate>
          <label><span>${icon('barcode', 16)} 제조사 바코드 <small class="muted">(카메라 또는 USB 스캐너)</small></span>
            <div class="row"><input name="barcode" placeholder="스캔하면 제품이 자동 선택됩니다">${scanButton()}</div>
          </label>
          <div id="gtin-link" hidden></div>

          <label>제품 *
            <div class="row">
              <input id="prod-search" placeholder="제품명·회사·Cat# 검색 (초성 가능: ㅌㅋ → 탁…)">
              <button type="button" class="btn" id="new-prod">${icon('plus', 16)}<span class="hide-sm">새 제품</span></button>
            </div>
          </label>
          <div id="prod-info" class="summary" hidden></div>

          <fieldset id="quick-new" class="quick-new" hidden>
            <legend>새 제품 빠른 등록 <button type="button" class="link-btn" id="quick-cancel">취소</button></legend>
            <div class="grid2">
              <label>제품명 *<input name="n_name"></label>
              <label>단위 *<input name="n_unit" list="unit-list" placeholder="병, kit, box…"></label>
              <label><span>회사 * <small class="muted">(시료: 출처)</small></span><input name="n_company" list="company-list"></label>
              <label><span>Cat# * <small class="muted">(시료: 내부코드)</small></span><input name="n_cat_no">
                <span class="check-inline"><input type="checkbox" name="n_nocat" id="n-nocat"> <label for="n-nocat">Cat# 없음 (자동 코드)</label></span></label>
              ${categorySelects('', '', { catName: 'n_category', subName: 'n_subcategory' })}
              <label>규격/용량<input name="n_spec" placeholder="예: 5 mL, 96/rack"></label>
            </div>
            <div id="quick-gtin" class="muted small" hidden></div>
            <p class="hint">입고와 함께 제품이 등록됩니다. 최소재고·CAS·유해성 등은 나중에 <a href="#/products">제품</a> 메뉴에서 보완하세요.</p>
          </fieldset>
          <datalist id="company-list"></datalist>

          <div class="grid2">
            <label>Lot<input name="lot_no" placeholder="없으면 비워두기"></label>
            <label>유효기간<input name="expiry_date" type="date"></label>
            <label>보관위치 *<select name="location_id">${locationOptions(lastLoc, { blank: '선택하세요' })}</select></label>
            <label><span>수량 * <small id="unit-label" class="muted"></small></span><input name="qty" type="number" step="any" min="0" inputmode="decimal"></label>
            <label>관리상태<select name="status">${options(STATUSES, '미개봉')}</select></label>
            <label>입고일<input name="received_date" type="date" value="${today()}"></label>
          </div>
          <label>비고<input name="note" maxlength="200" placeholder="구매처, 주문번호 등"></label>
          <div class="form-actions"><button class="btn primary lg" type="submit" id="recv-submit">입고</button></div>
          <p class="hint">같은 제품이라도 Lot·유효기간·관리상태가 다르면 별도 재고로 관리됩니다. 여러 품목을 한 번에 등록하려면 <a href="#/excel">엑셀 일괄등록</a>을 이용하세요.</p>
        </form>
      </section>
      <section class="card">
        <h3>최근 입고 <span class="muted small">· 다시 입고하면 제품·위치가 채워집니다</span></h3>
        <div id="recent" class="muted">불러오는 중…</div>
      </section>
    </div>`;

  const f = $('#recv-form');
  bindCategorySelects(f, { catName: 'n_category', subName: 'n_subcategory' });
  let products = [];
  let mode = 'pick';          // 'pick' | 'new'
  let pendingGtin = '';
  let pendingInfo = null;   // 처음 보는 바코드에서 찾은 제품 정보(제안)

  const loadProducts = async () => {
    products = (await store.api.rpc('list_products')).filter((p) => p.active);
    if (!root.isConnected) return;   // 다른 화면으로 이동했으면 그리지 않음
    $('#company-list').innerHTML = [...new Set(products.map((p) => p.company))].map((c) => `<option value="${esc(c)}">`).join('');
  };

  const showInfo = (p) => {
    const info = $('#prod-info');
    info.hidden = !p;
    $('#unit-label').textContent = p ? `(${p.unit})` : '';
    if (p) {
      info.innerHTML = `<b>${esc(p.name)}</b> ${catTag(p.category, p.subcategory)}<br>
        <span class="muted">${esc(p.company)} · ${esc(p.cat_no)}${p.spec ? ' · ' + esc(p.spec) : ''}</span><br>
        현재 사용 가능 ${stockText(p)}${p.min_stock > 0 ? ` (최소 ${fmtQty(p.min_stock)})` : ''}`;
    }
  };

  const setMode = (m, name = '') => {
    mode = m;
    $('#quick-new').hidden = m !== 'new';
    $('#prod-search').closest('label').hidden = m === 'new';
    if (m === 'new') {
      picker.clear(); showInfo(null);
      if (name) f.n_name.value = name;
      $('#quick-gtin').hidden = !pendingGtin;
      $('#quick-gtin').innerHTML = pendingGtin ? `${icon('barcode', 14)} 바코드 GTIN ${pendingGtin} 이(가) 이 제품에 연결됩니다.${pendingInfo?.sources?.length ? `<br><span class="found-note">✔ ${esc(sourceNote(pendingInfo))}</span>` : ''}` : '';
      if (pendingInfo && pendingInfo !== 'loading') for (const [k, el] of [['name', f.n_name], ['company', f.n_company], ['cat_no', f.n_cat_no]]) if (pendingInfo.info[k] && !el.value.trim()) el.value = pendingInfo.info[k];
      (f.n_name.value ? f.n_company : f.n_name).focus();
    }
    renderLink();
  };

  const picker = attachProductPicker($('#prod-search'), {
    getProducts: () => products,
    onSelect: (p) => { showInfo(p); renderLink(); if (p) f.qty.focus(); },
    onCreate: (text) => setMode('new', text),
  });

  // 처음 보는 바코드 안내
  const renderLink = () => {
    const box = $('#gtin-link');
    const sel = picker.get();
    if (!pendingGtin || mode === 'new') { box.hidden = true; return; }
    box.hidden = false;
    box.className = 'warn-box';
    const info = pendingInfo?.info || {};
    box.innerHTML = `<div>처음 보는 바코드입니다 (GTIN ${pendingGtin}).
      ${pendingInfo === 'loading' ? '<br><span class="muted">제품 정보를 찾는 중…</span>' : info.name || info.cat_no ? `<br><span class="found-note">✔ 찾은 정보: <b>${esc(info.name || '')}</b> ${esc([info.company, info.cat_no].filter(Boolean).join(' · '))} (${esc(pendingInfo.sources.join(' + '))})</span>` : ''}<br>
      ${sel ? `선택한 <b>${esc(sel.name)}</b>에 연결하거나, 새 제품으로 등록하세요.` : '아래에서 기존 제품을 검색해 고르거나, 새 제품으로 등록하세요.'}
      <div class="row" style="margin-top:8px">
        ${sel ? '<button type="button" class="btn sm primary" id="do-link">이 제품에 연결</button>' : ''}
        <button type="button" class="btn sm" id="do-new">새 제품으로 등록</button>
      </div></div>`;
    $('#do-link')?.addEventListener('click', async () => {
      try {
        await store.api.rpc('link_gtin', { p_product: sel.id, p_gtin: pendingGtin });
        toast(`${sel.name}에 바코드를 연결했습니다. 다음부터는 스캔만으로 선택됩니다.`);
        pendingGtin = ''; await loadProducts(); renderLink(); f.qty.focus();
      } catch (err) { toast(err.message, 'error'); }
    });
    $('#do-new')?.addEventListener('click', () => setMode('new'));
  };

  $('#new-prod').addEventListener('click', () => setMode('new', $('#prod-search').value.trim()));
  $('#quick-cancel').addEventListener('click', () => { setMode('pick'); $('#prod-search').focus(); });
  f.n_nocat.addEventListener('change', () => {
    f.n_cat_no.disabled = f.n_nocat.checked;
    if (f.n_nocat.checked) f.n_cat_no.value = '';
  });

  attachScan(f, { onResult: (r) => {
    if (r.lot) f.lot_no.value = r.lot;
    if (r.expiry) f.expiry_date.value = r.expiry;
    pendingGtin = ''; pendingInfo = null;
    const hit = (r.gtin && products.find((p) => p.gtin === r.gtin)) || products.find((p) => p.cat_no.toLowerCase() === r.raw.toLowerCase());
    if (hit) { setMode('pick'); picker.set(hit); showInfo(hit); f.qty.focus(); }
    else if (r.gtin) {
      pendingGtin = r.gtin; pendingInfo = 'loading';
      if (mode === 'new') setMode('new');
      const gtinNow = r.gtin;
      suggestFromBarcode(r, products).then((s) => {
        if (pendingGtin !== gtinNow) return;   // 그 사이 다른 바코드를 찍음
        pendingInfo = s;
        if (s.match) { setMode('pick'); picker.set(s.match); showInfo(s.match); toast(`바코드 속 Cat#가 같은 "${s.match.name}"을(를) 골랐습니다. 맞으면 [이 제품에 연결]을 누르세요.`); }
        else if (mode === 'new') setMode('new');
        renderLink();
      });
    }
    else {
      setMode('pick'); $('#prod-search').value = r.raw; $('#prod-search').dispatchEvent(new Event('input'));
      // 장비의 QR 라벨을 찍은 경우: 입고에는 쓸 수 없으므로 알려 줌
      if (equipmentReady()) store.api.rpc('find_equipment', { p_code: r.raw }).then((eq) => { if (eq && root.isConnected) toast(`장비 라벨입니다: ${eq.name} (${eq.code}). 입고에는 쓸 수 없습니다. 장비 메뉴에서 찍어 주세요.`, 'error'); }, () => {});
    }
    renderLink();
  } });

  const loadRecent = async () => {
    const tx = (await store.api.rpc('list_transactions', { p_limit: 300 })).filter((t) => t.type === '입고');
    if (!root.isConnected) return;
    const seen = new Set();
    const uniq = tx.filter((t) => { const k = t.product_id; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 12);
    $('#recent').classList.remove('muted');
    $('#recent').innerHTML = uniq.length ? `<ul class="list recent-list">${uniq.map((t) => `
      <li><div class="grow"><b>${esc(t.product_name)}</b> ${fmtQty(t.qty)} ${esc(t.unit)}
        <div class="muted small">Lot ${esc(t.lot_no || '-')} → ${esc(t.to_path)} · ${fmtDateTime(t.created_at)} · ${esc(t.user_name)}</div></div>
        <button class="btn sm" data-again="${t.product_id}" data-path="${esc(t.to_path)}">다시 입고</button></li>`).join('')}</ul>`
      : '<p class="muted">입고 기록이 없습니다.</p>';
  };
  $('#recent').addEventListener('click', (e) => {
    const b = e.target.closest('[data-again]'); if (!b) return;
    const p = products.find((x) => x.id === Number(b.dataset.again));
    if (!p) return toast('사용 중인 제품이 아닙니다.', 'error');
    const loc = store.locations.find((l) => l.path === b.dataset.path);
    prefill(p, loc?.id);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const prefill = (p, locId) => {
    setMode('pick'); picker.set(p); showInfo(p);
    if (locId) f.location_id.value = String(locId);
    f.lot_no.value = ''; f.expiry_date.value = ''; f.qty.value = '';
    f.lot_no.focus();
  };

  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#recv-submit');
    const qty = Number(f.qty.value);
    try {
      if (!f.location_id.value) throw new Error('보관위치를 선택하세요.');
      if (!(qty > 0)) throw new Error('수량을 입력하세요.');
      btn.disabled = true;
      let p = picker.get();
      if (!(await confirmLargeQty(qty, mode === 'new' ? f.n_unit.value.trim() : p?.unit))) return;
      if (!(await confirmNotCounting([f.location_id.value]))) return;
      if (mode === 'new') {
        const name = f.n_name.value.trim(), unit = f.n_unit.value.trim(), company = f.n_company.value.trim();
        let cat = f.n_cat_no.value.trim();   // 비어 있으면 DB 가 자동 코드(NC-)를 붙임
        if (!name || !unit || !company) throw new Error('새 제품의 제품명, 단위, 회사를 입력하세요.');
        if (!cat && !f.n_nocat.checked) throw new Error('Cat#를 입력하거나 "Cat# 없음"을 체크하세요.');
        if (!cat && !(store.schemaVersion >= 1)) cat = 'NC-' + Date.now().toString(36).toUpperCase();   // DB 갱신 전(빈 Cat# 를 받지 못하는 이전 DB)에도 끊기지 않게
        const id = Number(await store.api.rpc('save_product', { p: {
          category: f.n_category.value, subcategory: f.n_subcategory.value, name, unit, company, cat_no: cat, spec: f.n_spec.value.trim(), gtin: pendingGtin || undefined } }));
        await loadProducts();
        p = products.find((x) => x.id === id);
        pendingGtin = '';
        // 등록 직후 입고가 실패해도 제품은 남으므로, 선택 상태로 전환해 둔다
        setMode('pick'); picker.set(p); showInfo(p);
        ['n_name', 'n_unit', 'n_company', 'n_cat_no', 'n_spec'].forEach((k) => { f[k].value = ''; });
        f.n_nocat.checked = false; f.n_cat_no.disabled = false;
      }
      if (!p) throw new Error('제품을 검색해서 선택하거나, 새 제품으로 등록하세요.');
      await store.api.rpc('receive', { p: {
        product_id: p.id, qty, location_id: Number(f.location_id.value), lot_no: f.lot_no.value, expiry_date: f.expiry_date.value,
        status: f.status.value, received_date: f.received_date.value, note: f.note.value } });
      toast(`${p.name} ${fmtQty(qty)} ${p.unit} 입고 완료`);
      refreshAlertBadge();
      if (!root.isConnected) return;   // 저장하는 사이 다른 화면으로 이동함
      lastLoc = f.location_id.value;
      f.qty.value = ''; f.lot_no.value = ''; f.expiry_date.value = ''; f.note.value = ''; f.barcode.value = '';
      pendingGtin = ''; pendingInfo = null;   // 연결하지 않은 바코드 정보가 다음 입고·새 제품에 따라가지 않게
      root.querySelector('.scan-info')?.replaceChildren();
      picker.clear(); showInfo(null); renderLink();
      await Promise.all([loadProducts(), loadRecent()]);
    } catch (err) { toast(err.message, 'error'); } finally { btn.disabled = false; }
  });

  await Promise.all([loadProducts(), loadRecent()]);
  if (!root.isConnected) return;
  const pre = params.get('product') && products.find((p) => p.id === Number(params.get('product')));
  if (pre) prefill(pre, params.get('loc'));
}
