// 폰 홈 화면에 추가: 앱을 따로 만들지 않고, 홈 화면 아이콘으로 사이트를 바로 여는 기능
//   안드로이드: 브라우저가 "설치 가능" 신호(beforeinstallprompt)를 주면 버튼으로 설치 창을 바로 띄움
//   아이폰    : 사이트가 직접 추가할 수 없음(애플 제한) → 버튼은 방법 안내만 보여 줌
//   PC, 이미 홈 화면 아이콘으로 연 경우: 버튼을 보이지 않음
import { modal, toast } from './ui.js';
import { icon } from './icons.js';

const HIDE_KEY = 'lab-inventory-install-hide';   // 대시보드 띠를 닫은 폰 (로그인 화면의 버튼은 계속 보임)
let deferred = null;   // 안드로이드 브라우저가 준 설치 신호

// 어떤 안내를 보일지: none(숨김) · prompt(바로 설치) · android(메뉴 안내) · ios(Safari 안내) · ios-other(Safari 로 열기부터)
export function installMode({ ua = '', touch = 0, standalone = false, canPrompt = false } = {}) {
  if (standalone) return 'none';
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);   // 아이패드는 Mac 으로 나옴
  if (ios) return /CriOS|FxiOS|EdgiOS|OPiOS|NAVER|KAKAOTALK|Whale|Instagram|FBAN|FBAV|Line\//i.test(ua) ? 'ios-other' : 'ios';
  if (/Android/i.test(ua)) return canPrompt ? 'prompt' : 'android';
  return 'none';
}

const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
export const currentInstallMode = () => installMode({ ua: navigator.userAgent, touch: navigator.maxTouchPoints || 0, standalone: isStandalone(), canPrompt: !!deferred });

const hidden = () => { try { return localStorage.getItem(HIDE_KEY) === '1'; } catch { return false; } };
const removeStrips = () => document.querySelectorAll('[data-install-strip]').forEach((el) => el.remove());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; });   // 브라우저의 자동 안내 대신 우리 버튼에서 띄움
  window.addEventListener('appinstalled', () => { deferred = null; removeStrips(); toast('홈 화면에 추가했습니다. 이제 아이콘으로 열 수 있습니다.'); });
}

const STEPS = {
  ios: ['화면 아래 가운데의 <b>공유 버튼</b>(네모에서 화살표가 위로 나온 모양)을 누릅니다.',
    '목록을 아래로 내려 <b>홈 화면에 추가</b>를 누릅니다.',
    '오른쪽 위 <b>추가</b>를 누르면 홈 화면에 <b>유진셀 재고관리</b> 아이콘이 생깁니다.'],
  android: ['브라우저 오른쪽 위(삼성 인터넷은 오른쪽 아래)의 <b>메뉴</b>(⋮ 또는 ≡)를 누릅니다.',
    '<b>홈 화면에 추가</b> 또는 <b>앱 설치</b>를 누릅니다. 삼성 인터넷은 <b>현재 페이지 추가 › 홈 화면</b>입니다.',
    '<b>추가</b>(설치)를 누르면 홈 화면에 <b>유진셀 재고관리</b> 아이콘이 생깁니다.'],
};

// 방법 안내 창 (mode: ios · ios-other · android)
export function openInstallGuide(mode = currentInstallMode()) {
  const ios = mode === 'ios' || mode === 'ios-other';
  const steps = [...(mode === 'ios-other' ? ['<b>Safari</b>로 이 사이트를 엽니다. 아래 <b>주소 복사</b>를 누른 뒤 Safari 주소창에 붙여 넣으세요.'] : []), ...STEPS[ios ? 'ios' : 'android']];
  const url = location.href.split('#')[0].split('?')[0];
  return modal({
    title: '홈 화면에 추가',
    cancelLabel: '닫기',
    body: `<p>홈 화면에 아이콘을 만들어 두면, 브라우저 즐겨찾기를 거치지 않고 바로 열 수 있습니다.</p>
      <ol class="install-steps">${steps.map((s) => `<li>${s}</li>`).join('')}</ol>
      ${mode === 'ios-other' ? `<p><button type="button" class="btn sm" data-copy-url>${icon('clipboard', 14)} 주소 복사</button></p>` : ''}
      ${mode === 'android' ? '<p class="muted small">카카오톡 · 네이버 앱 안에서 연 화면에는 이 메뉴가 없습니다. Chrome이나 삼성 인터넷으로 열어 주세요.</p>' : ''}
      <p class="muted small">${ios ? '홈 화면 아이콘으로 처음 열 때는 한 번 다시 로그인해야 합니다.' : '아이콘은 폰마다 한 번만 추가하면 됩니다.'}</p>`,
    onOpen: (dlg) => dlg.querySelector('[data-copy-url]')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(url); toast('주소를 복사했습니다. Safari 주소창에 붙여 넣으세요.'); }
      catch { toast(`복사하지 못했습니다. 주소: ${url}`, 'error'); }
    }),
  });
}

// 버튼 동작: 설치 신호가 있으면 브라우저의 설치 창, 없으면 방법 안내
export async function addToHome() {
  if (!deferred) return openInstallGuide();
  const ev = deferred; deferred = null;   // 신호는 한 번만 쓸 수 있음
  try {
    await ev.prompt();
    const choice = await ev.userChoice;
    if (choice?.outcome === 'accepted') removeStrips();
  } catch { openInstallGuide('android'); }
}

// where: 'login'(로그인 화면, 항상) · 'dashboard'(닫으면 그 폰에서는 다시 안 나옴)
export function installStrip(where) {
  if (currentInstallMode() === 'none' || (where === 'dashboard' && hidden())) return '';
  return `<div class="install-strip ${where}" data-install-strip>${icon('download', 16)}
    <div class="grow"><b>홈 화면에 추가</b><div class="muted small">아이콘을 눌러 바로 열 수 있습니다.</div></div>
    <button type="button" class="btn sm primary" data-install-add>추가</button>
    ${where === 'dashboard' ? '<button type="button" class="icon-btn" data-install-hide aria-label="닫기" title="닫기 (사용 방법 문서에서 다시 볼 수 있습니다)">✕</button>' : ''}</div>`;
}
export function bindInstall(root = document) {
  root.querySelectorAll('[data-install-add]').forEach((b) => b.addEventListener('click', () => addToHome()));
  root.querySelectorAll('[data-install-hide]').forEach((b) => b.addEventListener('click', () => {
    try { localStorage.setItem(HIDE_KEY, '1'); } catch { /* 저장 못 해도 이번 화면에서는 닫음 */ }
    b.closest('[data-install-strip]')?.remove();
  }));
}
