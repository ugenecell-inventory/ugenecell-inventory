// 제품 검색 선택기: 부분 일치 + 한글 초성 검색(ㅈㅍ → 제품), 휴대폰 친화 목록
import { esc, fmtQty } from './ui.js';

const CHO = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const isCho = (c) => CHO.includes(c);
const choOf = (c) => {
  const code = c.charCodeAt(0) - 0xac00;
  return code >= 0 && code < 11172 ? CHO[Math.floor(code / 588)] : c;
};

// q 가 text 안에 (초성 섞어서) 연속으로 나타나는 위치. 없으면 -1
export function matchPos(text, q) {
  const t = String(text || '').toLowerCase(), s = String(q || '').toLowerCase().trim();
  if (!s) return 0;
  const direct = t.indexOf(s);
  if (direct >= 0) return direct;
  if (![...s].some(isCho)) return -1;
  outer: for (let i = 0; i + s.length <= t.length; i++) {
    for (let k = 0; k < s.length; k++) {
      const qc = s[k], tc = t[i + k];
      if (isCho(qc) ? choOf(tc) !== qc : tc !== qc) continue outer;
    }
    return i;
  }
  return -1;
}

function score(p, q) {
  const n = matchPos(p.name, q);
  if (n === 0) return 0;
  if (n > 0) return 1;
  if ([p.cat_no, p.company, p.gtin, p.spec, p.category, p.subcategory].some((v) => matchPos(v, q) >= 0)) return 2;
  return -1;
}

export const productLabel = (p) => `${p.name} · ${p.company} · ${p.cat_no}`;

// input: <input> 요소. getProducts(): 현재 제품 목록. onSelect(p|null). onCreate(text) 가 있으면 "새 제품" 항목 표시
export function attachProductPicker(input, { getProducts, onSelect, onCreate, showStock = true, emptyText = '일치하는 제품이 없습니다.' }) {
  const wrap = document.createElement('div');
  wrap.className = 'picker';
  input.parentNode.insertBefore(wrap, input);
  wrap.append(input);
  const list = document.createElement('ul');
  list.className = 'picker-list';
  list.hidden = true;
  wrap.append(list);
  input.setAttribute('autocomplete', 'off');
  input.removeAttribute('list');

  let items = [], active = -1, selected = null;

  const render = () => {
    const q = input.value.trim();
    const all = getProducts();
    items = all.map((p) => [p, score(p, q)]).filter(([, s]) => s >= 0)
      .sort((a, b) => a[1] - b[1] || a[0].name.localeCompare(b[0].name, 'ko')).slice(0, 30).map(([p]) => p);
    const create = onCreate && q && !all.some((p) => p.name.toLowerCase() === q.toLowerCase());
    active = items.length ? 0 : (create ? items.length : -1);
    list.innerHTML = items.map((p, i) => `<li data-i="${i}" class="${i === active ? 'on' : ''}">
        <div class="pk-name">${esc(p.name)}${p.spec ? ` <span class="muted small">${esc(p.spec)}</span>` : ''}</div>
        <div class="muted small">${esc(p.subcategory || p.category || '')} · ${esc(p.company)} · ${esc(p.cat_no)}${showStock ? ` · 재고 <b>${fmtQty(p.available ?? p.total)}</b> ${esc(p.unit)}` : ''}</div></li>`).join('')
      + (create ? `<li data-create class="pk-create ${active === items.length ? 'on' : ''}">＋ "<b>${esc(q)}</b>" 새 제품으로 등록</li>` : '')
      + (!items.length && !create ? `<li class="pk-empty muted">${esc(emptyText)}</li>` : '');
    list.hidden = false;
  };
  const close = () => { list.hidden = true; };
  const choose = (p) => {
    selected = p;
    input.value = p ? productLabel(p) : '';
    close();
    onSelect(p);
  };
  const pickActive = () => {
    if (active >= 0 && active < items.length) choose(items[active]);
    else if (onCreate && active === items.length && input.value.trim()) { const q = input.value.trim(); close(); onCreate(q); }
  };
  const move = (d) => {
    const n = items.length + (list.querySelector('[data-create]') ? 1 : 0);
    if (!n) return;
    active = (active + d + n) % n;
    [...list.children].forEach((li, i) => li.classList.toggle('on', i === active));
    list.children[active]?.scrollIntoView({ block: 'nearest' });
  };

  input.addEventListener('input', (e) => {
    if (selected) { selected = null; onSelect(null); }
    // 제품명이 정확히 하나와 일치하면 자동 선택.
    // 단, 그 이름으로 시작하는 다른 제품이 있으면(예: "PBS" 와 "PBS 10X") 계속 입력할 수 있게 고르지 않음. 한글 조합 중에도 고르지 않음
    const q = input.value.trim().toLowerCase();
    const all = getProducts();
    const exact = q && !e.isComposing && all.filter((p) => p.name.toLowerCase() === q || productLabel(p).toLowerCase() === q);
    if (exact && exact.length === 1 && !all.some((p) => p !== exact[0] && p.name.toLowerCase().startsWith(q))) { choose(exact[0]); return; }
    render();
  });
  input.addEventListener('focus', () => { if (!selected) render(); else input.select?.(); });
  input.addEventListener('click', () => { if (selected) { render(); } });
  input.addEventListener('keydown', (e) => {
    if (list.hidden && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { render(); e.preventDefault(); return; }
    if (e.key === 'ArrowDown') { move(1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { move(-1); e.preventDefault(); }
    else if (e.key === 'Enter' && !list.hidden) { e.preventDefault(); pickActive(); }
    else if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
  list.addEventListener('pointerdown', (e) => {
    const li = e.target.closest('li'); if (!li) return;
    e.preventDefault();
    if (li.dataset.create !== undefined) { const q = input.value.trim(); close(); onCreate(q); }
    else if (li.dataset.i !== undefined) choose(items[Number(li.dataset.i)]);
  });

  return {
    set: (p) => { selected = p || null; input.value = p ? productLabel(p) : ''; close(); },
    get: () => selected,
    clear: () => { selected = null; input.value = ''; close(); },
  };
}
