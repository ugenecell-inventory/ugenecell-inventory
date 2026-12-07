// 바코드로 제품 미리 등록: ① 한 개씩 / ③ 연속 스캔 일괄 등록 (재고 입고 없이 제품만)
import { store, esc, modal, toast, confirmBox, categoryNames, options } from './ui.js';
import { icon } from './icons.js';
import { scanWithCamera, scanContinuous, gtinFromRaw, lookupGs1 } from './scanner.js';
import { openProductModal } from './actions.js';
import { attachProductPicker, productLabel } from './picker.js';
import { suggestFromBarcode, sourceNote } from './lookup.js';

const api = () => store.api;

// ① 한 개씩: 이미 등록된 바코드면 그 제품, 처음 보는 바코드면 GTIN 이 채워진 새 제품 창
export async function registerByBarcode() {
  const g = await modal({
    title: '바코드로 제품 등록', submitLabel: '다음',
    body: `<p class="hint">박스의 바코드를 찍으세요. USB 스캐너는 아래 칸에 바로 찍으면 됩니다. 입고 없이 <b>제품만</b> 등록합니다.</p>
      <label>바코드<div class="row"><input name="code" placeholder="스캐너로 찍거나 숫자 입력" autocomplete="off">
        <button type="button" class="btn" data-cam>${icon('camera', 18)}<span class="hide-sm">카메라</span></button></div></label>`,
    onOpen: (dlg) => {
      const f = dlg.querySelector('form');
      dlg.querySelector('[data-cam]').addEventListener('click', async () => {
        const raw = await scanWithCamera(); if (!raw) return;
        f.code.value = raw; f.requestSubmit();
      });
    },
    onSubmit: (f, d) => {
      const raw = d.code.trim();
      if (!gtinFromRaw(raw)) throw new Error('제품코드(GTIN)를 읽지 못했습니다. 숫자 8~14자리 또는 GS1 바코드인지 확인하세요.');
      return raw;
    },
  });
  if (!g) return false;
  const raw = g, gtin = gtinFromRaw(raw);
  const products = await api().rpc('list_products');
  const hit = products.find((p) => p.gtin === gtin);
  if (hit) { toast(`이미 등록된 바코드입니다: ${hit.name} (${hit.company} · ${hit.cat_no})`); return false; }
  toast('처음 보는 바코드입니다. 제품 정보를 찾는 중…');
  const s = await suggestFromBarcode(raw, products.filter((p) => p.active));
  if (s.match && await confirmBox('같은 Cat# 제품이 있습니다',
      `바코드 속 Cat# <b>${esc(s.info.cat_no)}</b>와 같은 제품 <b>${esc(s.match.name)}</b> (${esc(s.match.company)})이 이미 있습니다.<br>이 바코드를 그 제품에 연결할까요?`, { label: '연결' })) {
    await api().rpc('link_gtin', { p_product: s.match.id, p_gtin: gtin });
    toast(`${s.match.name}에 바코드를 연결했습니다.`);
    return true;
  }
  const found = Object.keys(s.info).length > 0;
  const id = await openProductModal({
    gtin, ...s.info, title: '바코드로 새 제품 등록',
    notice: `<div class="summary small">GTIN <b>${esc(gtin)}</b> — 처음 보는 바코드입니다.
      ${found ? `<br><span class="found-note">✔ ${esc(sourceNote(s))}</span>` : '<br>자동으로 찾은 정보가 없습니다. 제품 정보를 입력하세요. 모르면 아래 <b>GS1</b> 버튼으로 조회할 수 있습니다.'}</div>`,
  });
  return !!id;
}

// ③ 연속 스캔 일괄 등록
const DRAFT = () => `barcode-bulk:${store.me?.id || ''}`;
const loadDraft = () => { try { return JSON.parse(localStorage.getItem(DRAFT()) || '[]'); } catch { return []; } };
const saveDraft = (rows) => { try { localStorage.setItem(DRAFT(), JSON.stringify(rows.filter((r) => r.status === 'new'))); } catch { /* */ } };

export async function bulkBarcodeRegister() {
  const products = (await api().rpc('list_products')).filter((p) => p.active);
  const cats = categoryNames();
  let rows = loadDraft().map((r) => ({ ...r, status: 'new' }));
  let changed = false;

  const add = (raw) => {
    const gtin = gtinFromRaw(raw);
    if (!gtin) return `읽었지만 제품코드가 없는 바코드: ${raw}`;
    if (rows.some((r) => r.gtin === gtin)) return `이미 목록에 있음: ${gtin}`;
    const hit = products.find((p) => p.gtin === gtin);
    const r = hit ? { gtin, status: 'exists', product: hit.name } : { gtin, status: 'new', mode: 'new', name: '', company: '', cat_no: '', unit: '', category: cats[0], looking: true };
    rows.unshift(r);
    saveDraft(rows); draw();
    if (!hit) {
      suggestFromBarcode(raw, products).then((s) => {
        r.looking = false;
        if (s.match) { r.mode = 'link'; r.linkId = s.match.id; r.linkLabel = productLabel(s.match); r.source = 'Cat# 일치하는 기존 제품'; }
        else { for (const k of ['name', 'company', 'cat_no']) if (s.info[k] && !r[k]) r[k] = s.info[k]; if (s.sources.length) r.source = s.sources.join(' + '); }
        saveDraft(rows); draw();
      });
    }
    return hit ? `이미 등록됨: ${hit.name}` : `새 바코드 추가: ${gtin}`;
  };

  let dlgRef = null;
  const row = (r, i) => r.status === 'exists'
    ? `<tr class="muted-row"><td class="card-title"><b>${esc(r.gtin)}</b></td><td colspan="4" data-label="상태">이미 등록됨 · ${esc(r.product)}</td><td class="card-actions"><button type="button" class="btn sm" data-del="${i}">빼기</button></td></tr>`
    : `<tr data-i="${i}">
        <td class="card-title"><b>${esc(r.gtin)}</b>
          ${r.looking ? '<div class="muted small">정보 찾는 중…</div>' : r.source ? `<div class="found-note small">✔ ${esc(r.source)}</div>` : ''}
          <div class="seg seg-sm"><label><input type="radio" name="m${i}" value="new" ${r.mode === 'new' ? 'checked' : ''} data-f="mode"> 새 제품</label>
          <label><input type="radio" name="m${i}" value="link" ${r.mode === 'link' ? 'checked' : ''} data-f="mode"> 기존 제품에 연결</label></div></td>
        ${r.mode === 'link'
          ? `<td colspan="4" data-label="연결할 제품"><input data-f="link" placeholder="제품명·Cat# 검색" value="${esc(r.linkLabel || '')}"></td>`
          : `<td data-label="제품명 *"><input data-f="name" value="${esc(r.name)}"></td>
             <td data-label="회사 *"><input data-f="company" value="${esc(r.company)}" list="bb-company"></td>
             <td data-label="Cat#"><input data-f="cat_no" value="${esc(r.cat_no)}" placeholder="없으면 비움"></td>
             <td data-label="단위 · 분류 *"><div class="row"><input data-f="unit" value="${esc(r.unit)}" list="unit-list" placeholder="단위" class="unit-in"><select data-f="category">${options(cats, r.category)}</select></div></td>`}
        <td class="card-actions"><div class="actions"><button type="button" class="btn sm" data-gs1="${i}">GS1</button><button type="button" class="btn sm" data-del="${i}">빼기</button></div>
          ${r.error ? `<div class="low small">${esc(r.error)}</div>` : ''}</td>
      </tr>`;
  const draw = () => {
    if (!dlgRef) return;
    const n = rows.filter((r) => r.status === 'new').length;
    dlgRef.querySelector('#bb-count').textContent = `새 바코드 ${n}건 · 이미 등록 ${rows.length - n}건`;
    dlgRef.querySelector('#bb-body').innerHTML = rows.length
      ? `<div class="table-wrap"><table class="table compact cardify bb-table"><thead><tr><th>바코드(GTIN)</th><th>제품명 *</th><th>회사 *</th><th>Cat#</th><th>단위 · 분류 *</th><th></th></tr></thead>
          <tbody>${rows.map(row).join('')}</tbody></table></div>`
      : '<p class="muted center">아직 찍은 바코드가 없습니다. 위 칸에 스캐너로 찍거나 [연속 스캔]을 누르세요.</p>';
    dlgRef.querySelectorAll('[data-f=link]').forEach((inp) => {
      const i = Number(inp.closest('tr').dataset.i);
      const pk = attachProductPicker(inp, { getProducts: () => products.filter((p) => !p.gtin), emptyText: '바코드가 아직 없는 제품 중 일치하는 것이 없습니다.',
        onSelect: (p) => { rows[i].linkId = p?.id ?? null; rows[i].linkLabel = p ? productLabel(p) : ''; saveDraft(rows); } });
      // 다시 그린 뒤에도 '선택됨' 상태를 이어받아야, 칸을 지우거나 고쳐 쓸 때 이전 선택이 풀림 (안 그러면 화면과 다른 제품에 연결됨)
      const cur = rows[i].linkId && products.find((p) => p.id === rows[i].linkId);
      if (cur) pk.set(cur); else if (rows[i].linkId) { rows[i].linkId = null; rows[i].linkLabel = ''; inp.value = ''; }
    });
    const btn = dlgRef.querySelector('button[type=submit]');
    btn.textContent = n ? `${n}건 등록` : '등록';
    btn.disabled = !n;
  };

  await modal({
    title: '바코드 일괄 등록 (연속 스캔)', submitLabel: '등록', wide: true,
    body: `<p class="hint">선반의 박스를 연달아 찍어 목록을 만든 뒤, 처음 보는 바코드만 제품 정보를 채워 한 번에 등록합니다. 이미 등록된 바코드는 자동으로 표시됩니다.
        목록은 이 기기에 저장되어 창을 닫았다 열어도 남아 있습니다. 회사·제품을 모르면 <b>GS1</b>으로 조회해 보세요(무료 하루 30건).</p>
      <div class="row"><input id="bb-code" placeholder="USB 스캐너로 찍기 (Enter)" autocomplete="off">
        <button type="button" class="btn primary" id="bb-cam">${icon('camera', 18)} 연속 스캔</button></div>
      <div id="bb-count" class="muted small" style="margin-top:6px"></div>
      <datalist id="bb-company">${[...new Set(products.map((p) => p.company))].map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
      <div id="bb-body"></div>`,
    onOpen: (dlg) => {
      dlgRef = dlg; draw();
      const code = dlg.querySelector('#bb-code');
      code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); if (code.value.trim()) { toast(add(code.value.trim())); code.value = ''; } } });
      dlg.querySelector('#bb-cam').addEventListener('click', () => scanContinuous(async (raw) => add(raw)));
      const body = dlg.querySelector('#bb-body');
      body.addEventListener('input', (e) => {
        const el = e.target.closest('[data-f]'); const tr = el?.closest('tr[data-i]'); if (!tr || el.dataset.f === 'link') return;
        rows[Number(tr.dataset.i)][el.dataset.f] = el.value; saveDraft(rows);
      });
      body.addEventListener('change', (e) => {
        const el = e.target.closest('[data-f]'); const tr = el?.closest('tr[data-i]'); if (!tr) return;
        const r = rows[Number(tr.dataset.i)];
        if (el.dataset.f === 'mode') { r.mode = el.value; saveDraft(rows); draw(); }
        else if (el.dataset.f === 'category') { r.category = el.value; saveDraft(rows); }
      });
      body.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.preventDefault(); });
      body.addEventListener('click', (e) => {
        const del = e.target.closest('[data-del]'); if (del) { rows.splice(Number(del.dataset.del), 1); saveDraft(rows); draw(); return; }
        const g = e.target.closest('[data-gs1]'); if (g) lookupGs1(rows[Number(g.dataset.gs1)].gtin);
      });
    },
    onSubmit: async () => {
      let ok = 0, fail = 0;
      for (const r of rows.filter((x) => x.status === 'new')) {
        r.error = '';
        try {
          if (r.mode === 'link') {
            if (!r.linkId) throw new Error('연결할 제품을 고르세요.');
            await api().rpc('link_gtin', { p_product: r.linkId, p_gtin: r.gtin });
          } else {
            if (!r.name?.trim() || !r.company?.trim() || !r.unit?.trim()) throw new Error('제품명·회사·단위를 입력하세요. (Cat#는 없으면 비워 두면 자동 코드)');
            await api().rpc('save_product', { p: { name: r.name.trim(), company: r.company.trim(), cat_no: (r.cat_no || '').trim(), unit: r.unit.trim(), category: r.category, gtin: r.gtin } });
          }
          r.status = 'done'; ok++;
        } catch (err) { r.error = err.message; fail++; }
      }
      rows = rows.filter((r) => r.status !== 'done');
      saveDraft(rows);
      changed = changed || ok > 0;
      if (fail) { draw(); toast(`${ok}건 등록, ${fail}건은 확인이 필요합니다 (빨간 글씨).`, 'error'); return false; }
      toast(`${ok}건 등록했습니다. 이제 이 바코드들은 스캔만으로 제품이 선택됩니다.`);
      return true;
    },
  });
  dlgRef = null;
  return changed;
}

