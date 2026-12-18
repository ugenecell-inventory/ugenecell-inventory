// 앱 시작, 로그인, 라우팅
import { CONFIG } from './config.js';
import { createBackend, isDemo } from './backend.js';
import { store, esc, $, $$, toast, modal, closeModals, refreshBootstrap, refreshAlertBadge, refreshPurposes, alignUnits } from './ui.js';
import { icon } from './icons.js';
import { toLoginEmail, displayId, idRuleError, authPw, passwordRuleError } from './login-id.js';
import { APP_VERSION, SCHEMA_VERSION } from './version.js';
import { versionState } from './version-check.js';
import { refreshEquipmentBadge } from './equipment.js';
import { refreshBoardBadge } from './board.js';
import { installStrip, bindInstall } from './install.js';

const ROUTES = {
  dashboard: { title: '대시보드', sub: '재고 현황과 경고를 한눈에', icon: 'dashboard', load: () => import('./pages/dashboard.js') },
  stock: { title: '재고 현황', sub: '위치별 재고 · 출고 · 이동 · 소분', icon: 'boxes', load: () => import('./pages/stock.js') },
  receive: { title: '입고', sub: '새로 들어온 물품 등록', icon: 'inbound', load: () => import('./pages/receive.js') },
  products: { title: '제품', sub: '제품별 총 재고와 최소재고', icon: 'flask', load: () => import('./pages/products.js') },
  count: { title: '실사', sub: '위치별 재고 확인 · 차이 반영', icon: 'clipboard', load: () => import('./pages/count.js') },
  history: { title: '기록', sub: '모든 입출고 이력', icon: 'history', load: () => import('./pages/history.js') },
  orders: { title: '주문', sub: '주문 요청 · 발주 · 입고', icon: 'cart', load: () => import('./pages/orders.js') },
  equipment: { title: '장비', sub: '장비 현황 · 이동 · 반출 · 수리', icon: 'equip', load: () => import('./pages/equipment.js') },
  alerts: { title: '경고함', sub: '유효기간 · 재고 부족 확인', icon: 'bell', load: () => import('./pages/alerts.js') },
  board: { title: '게시판', sub: '요청 · 공지 · 변경 내역', icon: 'board', load: () => import('./pages/board.js') },
  excel: { title: '엑셀', sub: '일괄 등록 · 내보내기', icon: 'sheet', load: () => import('./pages/excel.js') },
  admin: { title: '관리', sub: '사용자 · 보관위치 · 설정', icon: 'settings', load: () => import('./pages/admin.js'), admin: true },
};

const app = $('#app');
const fullTitle = `${CONFIG.COMPANY} ${CONFIG.APP_TITLE}`;
document.title = fullTitle;

const logo = (cls = '') => `
  <picture class="logo ${cls}">
    <source srcset="img/ugenecell_logo_white.png" media="(prefers-color-scheme: dark)">
    <img src="img/ugenecell_logo.png" alt="${esc(CONFIG.COMPANY)}" width="99" height="49">
  </picture>`;

function demoBanner() {
  if (!isDemo) return '';
  return `<div class="demo-banner">${icon('alert', 15)}<span>체험 모드 · 데이터가 <b>이 브라우저에만</b> 저장됩니다. 실제 운영은 config.js에 Supabase 정보를 넣으세요.</span>
    <button class="btn xs" id="demo-reset">체험 데이터 초기화</button></div>`;
}
function bindDemoReset() {
  $('#demo-reset')?.addEventListener('click', async () => {
    if (!confirm('체험 데이터를 모두 지우고 처음 상태로 되돌릴까요?')) return;
    await store.api.resetDemo(); location.reload();
  });
}

// ---------- 로그인 / 가입 ----------
function authLayout(inner) {
  return `${demoBanner()}
    <div class="auth-page">
      <aside class="auth-hero">
        <div class="hero-inner">
          <img class="hero-logo" src="img/ugenecell_logo_white.png" alt="${esc(CONFIG.COMPANY)}" width="99" height="49">
          <h1>분자진단 연구소<br>재고관리 시스템</h1>
          <p>${esc(CONFIG.COMPANY_KO)}(${esc(CONFIG.COMPANY)} Inc.) 사내 시약 · 소모품 · 시료 관리</p>
          <ul class="hero-points">
            <li>${icon('boxes', 16)} Lot · 관리상태별 재고와 보관위치</li>
            <li>${icon('bell', 16)} 유효기간 · 재고 부족 경고 모아보기</li>
            <li>${icon('history', 16)} 사용자별 입출고 기록 추적</li>
          </ul>
        </div>
        <div class="hero-foot">© ${new Date().getFullYear()} ${esc(CONFIG.COMPANY)} Inc. · ${esc(CONFIG.COMPANY_NOTE)}</div>
      </aside>
      <main class="auth-main">${inner}</main>
    </div>`;
}

function renderLogin(mode = 'login', msg = '') {
  app.innerHTML = authLayout(`
    <div class="auth">
      ${logo('auth-logo')}
      <h2>${mode === 'signup' ? '계정 만들기' : '로그인'}</h2>
      <p class="muted">${mode === 'signup' ? '가입 후 관리자의 승인이 필요합니다.' : `${esc(CONFIG.COMPANY)} ${esc(CONFIG.APP_TITLE)}에 오신 것을 환영합니다.`}</p>
      <form id="auth-form" class="form">
        ${mode === 'signup' ? '<label>이름<input name="name" required autocomplete="name" placeholder="기록에 표시될 이름"></label>' : ''}
        <label>아이디<input name="login_id" required autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="60" placeholder="${mode === 'signup' ? '영문 소문자·숫자 (예: kimsj)' : '아이디'}"></label>
        <label>비밀번호<input name="password" type="password" required ${mode === 'signup' ? 'minlength="4"' : ''} autocomplete="${mode === 'signup' ? 'new-password' : 'current-password'}" placeholder="${mode === 'signup' ? '4자 이상 (숫자 4자리 가능)' : ''}"></label>
        <p class="form-error" ${msg ? '' : 'hidden'}>${esc(msg)}</p>
        <button class="btn primary block lg">${mode === 'signup' ? '가입 신청' : '로그인'}</button>
      </form>
      <p class="switch">${mode === 'signup'
        ? '이미 계정이 있나요? <a href="javascript:void 0" data-m="login">로그인</a>'
        : '처음 사용하나요? <a href="javascript:void 0" data-m="signup">가입 신청</a>'}</p>
      ${mode === 'login' ? '<p class="muted small center">비밀번호를 잊었으면 관리자에게 <b>임시 비밀번호</b>를 요청하세요.</p>' : ''}
      <p class="small center"><a href="guide.html" target="_blank" rel="noopener">사용 방법 보기</a></p>
      ${installStrip('login')}
      ${isDemo ? '<div class="demo-accounts"><b>체험 계정</b><br>admin / demo1234 (관리자)<br>user / demo1234 (일반)</div>' : ''}
    </div>`);
  bindDemoReset();
  bindInstall(app);
  $$('[data-m]').forEach((b) => b.addEventListener('click', () => renderLogin(b.dataset.m)));
  $('#auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target).entries());
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      if (mode === 'signup') {
        const idErr = d.login_id.includes('@') ? '아이디에는 @ 를 넣지 마세요.' : idRuleError(d.login_id);
        if (idErr) throw new Error(idErr);
        const pwErr = passwordRuleError(d.password);
        if (pwErr) throw new Error(pwErr);
        const r = await store.api.signUp(toLoginEmail(d.login_id), authPw(d.password), d.name.trim());
        if (r.needsConfirm) return renderLogin('login', '가입 신청 완료. 메일함의 인증 링크를 누른 뒤 로그인하세요.');
      } else {
        await store.api.signIn(toLoginEmail(d.login_id), authPw(d.password));
        loginPw = d.password;   // 임시 비밀번호로 들어온 경우 변경 화면에서 다시 묻지 않도록 (메모리에만, 쓰면 지움)
      }
      await start();
    } catch (err) {
      const p = $('.form-error'); p.textContent = err.message; p.hidden = false; btn.disabled = false;
    }
  });
}

function renderPending() {
  app.innerHTML = authLayout(`<div class="auth">
    ${logo('auth-logo')}
    <div class="pending-icon">${icon('clock', 28)}</div>
    <h2>승인 대기 중</h2>
    <p><b>${esc(store.me.name)}</b> (아이디 ${esc(displayId(store.me.email))}) 계정은 관리자의 승인이 필요합니다.<br>관리자에게 승인을 요청한 뒤 새로고침하세요.</p>
    <div class="form-actions start"><button class="btn primary" id="re">새로고침</button><button class="btn" id="lo">로그아웃</button></div>
  </div>`);
  bindDemoReset();
  $('#re').onclick = () => start();
  $('#lo').onclick = async () => { await store.api.signOut(); start(); };
}

// ---------- 비밀번호 ----------
let loginPw = '';

const newPasswordFields = `
  <label>새 비밀번호<input name="new_pw" type="password" required minlength="4" autocomplete="new-password" placeholder="4자 이상 (숫자 4자리 가능)"></label>
  <label>새 비밀번호 확인<input name="new_pw2" type="password" required autocomplete="new-password"></label>`;

async function submitNewPassword(current, d) {
  if (d.new_pw !== d.new_pw2) throw new Error('새 비밀번호 두 칸이 서로 다릅니다.');
  const err = passwordRuleError(d.new_pw);
  if (err) throw new Error(err);
  await store.api.rpc('change_my_password', { p_current: authPw(current), p_new: authPw(d.new_pw) });
}

function renderForceChange() {
  const known = loginPw; loginPw = '';
  app.innerHTML = authLayout(`<div class="auth">
    ${logo('auth-logo')}
    <div class="pending-icon">${icon('lock', 28)}</div>
    <h2>새 비밀번호 정하기</h2>
    <p class="muted"><b>${esc(store.me.name)}</b>님, 관리자가 발급한 <b>임시 비밀번호</b>로 로그인했습니다.<br>본인만 아는 새 비밀번호로 바꾼 뒤 사용할 수 있습니다.</p>
    <form id="pw-form" class="form">
      ${known ? `<input type="hidden" name="cur" value="">` : '<label>임시 비밀번호<input name="cur" type="password" required autocomplete="current-password"></label>'}
      ${newPasswordFields}
      <p class="form-error" hidden></p>
      <button class="btn primary block lg">비밀번호 변경</button>
    </form>
    <p class="switch"><a href="javascript:void 0" id="lo">로그아웃</a></p>
  </div>`);
  bindDemoReset();
  $('#lo').onclick = async () => { await store.api.signOut(); start(); };
  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target).entries());
    const btn = e.target.querySelector('button'); btn.disabled = true;
    try {
      await submitNewPassword(known || d.cur, d);
      toast('비밀번호를 바꿨습니다. 다음부터 새 비밀번호로 로그인하세요.');
      await start();
    } catch (err) {
      const p = $('.form-error'); p.textContent = err.message; p.hidden = false; btn.disabled = false;
    }
  });
}

async function openChangePassword() {
  const ok = await modal({ title: '비밀번호 변경', submitLabel: '변경',
    body: `<label>현재 비밀번호<input name="cur" type="password" required autocomplete="current-password"></label>${newPasswordFields}
      <p class="hint">다른 기기의 로그인은 그대로 유지됩니다.</p>`,
    onSubmit: (f, d) => submitNewPassword(d.cur, d) });
  if (ok) toast('비밀번호를 바꿨습니다.');
}

// ---------- 버전 알림 ----------
// 화면 맨 위 띠로 알림:
//  - 열려 있는 화면이 사이트의 최신 버전이 아님 → 버튼 한 번으로 새 버전 받기 (Ctrl+F5 를 몰라도 되게)
//  - DB 가 사이트보다 이전 버전 (schema.sql 을 다시 실행해야 함) → 관리자에게 갱신 방법 안내
let latest = null;          // version.json: 지금 사이트에 올라가 있는 버전 (캐시 없이 읽음)
let lastVersionCheck = 0;
async function checkSiteVersion(force = false) {
  if (!force && Date.now() - lastVersionCheck < 5 * 60 * 1000) return;
  lastVersionCheck = Date.now();
  try { const r = await fetch('version.json', { cache: 'no-store' }); if (r.ok) latest = await r.json(); } catch { /* 연결이 없으면 다음에 다시 확인 */ }
  renderSysBanner();
}
async function reloadFresh(btn) {
  btn.disabled = true; btn.textContent = '새 버전 받는 중…';
  // 브라우저에 남아 있는 예전 파일을 모두 새로 받아 둔 뒤 새로고침 (일반 새로고침만으로는 일부가 예전 것으로 남을 수 있음)
  await Promise.all(['./', 'version.json', ...(latest?.files ?? [])].map((f) => fetch(f, { cache: 'reload' }).catch(() => null)));
  location.reload();
}
function renderSysBanner() {
  const box = $('#sys-banner'); if (!box) return;
  const db = store.schemaVersion ?? 0;
  const state = versionState({ latest, appVersion: APP_VERSION, schemaVersion: SCHEMA_VERSION, dbVersion: db, demo: isDemo });
  if (state === 'site-old') {
    box.innerHTML = `<div class="sys-banner">${icon('alert', 15)}<span>사이트에 <b>새 버전</b>이 올라와 있습니다. 입력 중인 내용이 있으면 먼저 저장한 뒤 눌러 주세요.</span>
      <button class="btn xs" id="sys-reload">새 버전으로 새로고침</button></div>`;
    $('#sys-reload').onclick = (e) => reloadFresh(e.target);
  } else if (state === 'db-old') {
    box.innerHTML = `<div class="sys-banner">${icon('alert', 15)}<span><b>DB 갱신이 필요합니다</b> (DB 버전 ${db} → ${SCHEMA_VERSION}). 새로 올라온 기능이 동작하지 않거나 오류가 날 수 있습니다.
      ${store.me?.role === 'admin' ? '' : '관리자에게 알려 주세요.'}</span>
      ${store.me?.role === 'admin' ? '<a class="btn xs" href="#/admin?tab=system">갱신 방법 보기</a>' : ''}</div>`;
  } else box.innerHTML = '';
}
window.addEventListener('bootstrap', renderSysBanner);   // DB 를 갱신하고 "다시 확인"을 누르면 띠가 사라지도록
document.addEventListener('visibilitychange', () => { if (!document.hidden && store.me?.active) checkSiteVersion(); });

// ---------- 메인 화면 ----------
function renderShell() {
  const nav = Object.entries(ROUTES).filter(([, r]) => !r.admin || store.me.role === 'admin')
    .map(([k, r]) => `<a href="#/${k}" data-route="${k}">${icon(r.icon, 18)}<span>${r.title}</span>${k === 'alerts' ? '<span id="alert-badge" class="nav-badge" hidden>0</span>' : ''}${k === 'orders' ? '<span id="order-badge" class="nav-badge blue" hidden>0</span>' : ''}${k === 'equipment' ? '<span id="eq-badge" class="nav-badge" title="반입 예정일이 지난 장비" hidden>0</span>' : ''}${k === 'board' ? '<span id="board-badge" class="nav-badge blue" hidden>0</span>' : ''}</a>`).join('');
  const initial = esc((store.me.name || '?').slice(0, 1));
  app.innerHTML = `
    ${demoBanner()}
    <div id="sys-banner"></div>
    <div class="shell">
      <aside class="sidebar" id="sidebar">
        <div class="side-brand">
          <a href="#/dashboard" class="side-logo">${logo()}</a>
          <div class="side-title"><b>${esc(CONFIG.APP_TITLE)}</b><span>${esc(CONFIG.COMPANY_KO)} 분자진단</span></div>
          <button class="icon-btn side-close" id="side-close" aria-label="메뉴 닫기">${icon('close', 20)}</button>
        </div>
        <nav id="nav">${nav}</nav>
        <a class="side-help" href="guide.html" target="_blank" rel="noopener">${icon('help', 18)}<span>사용 방법</span></a>
        <div class="side-foot">
          <button class="me" id="me-btn" title="내 정보 (이름·비밀번호 변경)">
            <span class="avatar">${initial}</span>
            <span class="me-text"><b>${esc(store.me.name)}</b><small>${store.me.role === 'admin' ? '관리자' : '연구원'} · ${esc(displayId(store.me.email))}</small></span>
          </button>
          <button class="icon-btn" id="logout" title="로그아웃" aria-label="로그아웃">${icon('logout', 18)}</button>
        </div>
        <div class="side-copy">© ${esc(CONFIG.COMPANY)} Inc. · ${esc(CONFIG.COMPANY_NOTE)}</div>
      </aside>
      <div class="scrim" id="scrim"></div>
      <div class="content">
        <header class="pagebar">
          <button class="icon-btn menu-btn" id="menu-btn" aria-label="메뉴">${icon('menu', 22)}</button>
          <div class="page-head"><h1 id="page-title"></h1><p id="page-sub"></p></div>
          <a class="mobile-logo" href="#/dashboard">${logo()}</a>
        </header>
        <main id="page"></main>
      </div>
    </div>
    <datalist id="purpose-list"></datalist>
    <datalist id="unit-list">${['ea', '병', 'kit', 'box', 'pack', 'rack', 'tube', 'vial', 'plate', 'bag', 'mL', 'L', 'g', 'kg', 'µL'].map((u) => `<option value="${u}">`).join('')}</datalist>`;
  bindDemoReset();
  renderSysBanner();
  const side = $('#sidebar');
  const setOpen = (v) => { side.classList.toggle('open', v); $('#scrim').classList.toggle('show', v); };
  $('#menu-btn').onclick = () => setOpen(true);
  $('#side-close').onclick = () => setOpen(false);
  $('#scrim').onclick = () => setOpen(false);
  $('#nav').addEventListener('click', () => setOpen(false));
  $('#logout').onclick = async () => { closeModals(); await store.api.signOut(); store.me = null; loginPw = ''; location.hash = ''; start(); };
  $('#me-btn').onclick = async () => {
    const ok = await modal({ title: '내 정보', submitLabel: '이름 저장',
      body: `<label>이름 (기록에 표시)<input name="name" required value="${esc(store.me.name)}"></label>
        <div class="me-pw"><span class="muted small">아이디 ${esc(displayId(store.me.email))}</span><button type="button" class="btn sm" id="me-pw">${icon('lock', 14)} 비밀번호 변경</button></div>`,
      onOpen: (dlg) => { $('#me-pw', dlg).onclick = () => { dlg.close(); openChangePassword(); }; },
      onSubmit: (f, d) => store.api.rpc('update_my_name', { p_name: d.name }) });
    if (ok !== undefined) { await refreshBootstrap(); renderShell(); refreshAlertBadge(); refreshEquipmentBadge(); refreshBoardBadge(); route(); }
  };
}

let routeSeq = 0;
async function route() {
  const key = (location.hash.replace(/^#\/?/, '').split('?')[0]) || 'dashboard';
  const rk = Object.hasOwn(ROUTES, key) && (!ROUTES[key].admin || store.me.role === 'admin') ? key : 'dashboard';
  const r = ROUTES[rk];
  $$('#nav a').forEach((a) => a.classList.toggle('sel', a.dataset.route === rk));
  const page = $('#page');
  if (!page) return;
  closeModals();   // 화면이 바뀌면 떠 있던 창은 닫음 (뒤로 가기로 창만 남는 것 방지)
  $('#page-title').textContent = r.title;
  $('#page-sub').textContent = r.sub;
  const seq = ++routeSeq;
  // 화면마다 새 상자에 그림: 이전 화면이 늦게 받은 응답으로 지금 화면을 덮어쓰지 못함
  // (이전 상자는 문서에서 떨어져 있어 root.isConnected === false → 각 화면이 이를 보고 그리기를 멈춤)
  const el = document.createElement('div');
  el.className = 'page-root';
  el.innerHTML = '<div class="loading"><span class="spinner"></span>불러오는 중…</div>';
  page.replaceChildren(el);
  try {
    const mod = await r.load();
    if (seq !== routeSeq) return;
    el.innerHTML = '';
    document.title = `${r.title} · ${fullTitle}`;
    await mod.render(el);
  } catch (err) {
    console.error(err);
    if (seq === routeSeq) el.innerHTML = `<div class="card"><p class="form-error">${esc(err.message)}</p></div>`;
  }
}

async function start() {
  const session = await store.api.session();
  if (!session) return renderLogin();
  const b = await refreshBootstrap();
  if (!b.me) { loginPw = ''; await store.api.signOut(); return renderLogin('login', '계정 정보를 찾을 수 없습니다.'); }
  if (!b.me.active) { loginPw = ''; return renderPending(); }
  if (b.me.must_change_password) return renderForceChange();
  loginPw = '';
  renderShell();
  checkSiteVersion(true);
  refreshAlertBadge();
  refreshEquipmentBadge();
  refreshBoardBadge();
  refreshPurposes();
  route();
}

window.addEventListener('hashchange', () => { if (store.me?.active && $('#page')) route(); });

(async () => {
  app.innerHTML = `<div class="boot">${logo()}<div class="loading"><span class="spinner"></span>${isDemo ? '체험용 데이터베이스 준비 중… (처음 한 번은 10초 정도 걸릴 수 있습니다)' : '불러오는 중…'}</div></div>`;
  try {
    store.api = await createBackend();
    await start();
  } catch (err) {
    console.error(err);
    app.innerHTML = `<div class="boot"><div class="card auth"><h2>시작 오류</h2><p class="form-error">${esc(err.message)}</p>
      <p class="hint">Supabase 설정(config.js)과 schema.sql 실행 여부를 확인하세요.</p></div></div>`;
  }
})();
// 표의 "수량 단위" 칸 폭을 표마다 가장 긴 단위에 맞춤 (화면이 다시 그려질 때마다, 한 프레임에 한 번)
let unitRaf = 0;
new MutationObserver(() => { cancelAnimationFrame(unitRaf); unitRaf = requestAnimationFrame(() => alignUnits()); }).observe(document.body, { childList: true, subtree: true });
window.addEventListener('unhandledrejection', (e) => toast(e.reason?.message || String(e.reason), 'error'));
