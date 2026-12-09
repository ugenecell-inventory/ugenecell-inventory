// 제조사 바코드(GS1) 스캔: 휴대폰 카메라 또는 USB 바코드 스캐너(키보드 입력)
// GS1 DataMatrix / GS1-128 에서 (01) GTIN, (17) 유효기간, (10) Lot, (21) 일련번호를 읽음
import { esc, modal, toast } from './ui.js';
import { icon } from './icons.js';

const POLYFILL = 'https://cdn.jsdelivr.net/npm/barcode-detector@3.2.4/ponyfill/+esm';
const FORMATS = ['data_matrix', 'qr_code', 'code_128', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_39', 'itf'];
const GS = '\x1d';

// 고정 길이 AI (GS1 일반 규격)
const FIXED = { '00': 18, '01': 14, '02': 14, 11: 6, 12: 6, 13: 6, 15: 6, 16: 6, 17: 6, 20: 2 };
const VARIABLE = ['10', '21', '22', '240', '241', '30', '37', '90', '91', '92', '93', '94', '95', '96', '97', '98', '99'];

function yymmdd(s) {
  if (!/^\d{6}$/.test(s)) return '';
  const yy = +s.slice(0, 2), mm = +s.slice(2, 4); let dd = +s.slice(4, 6);
  if (mm < 1 || mm > 12) return '';
  const year = yy >= 51 ? 1900 + yy : 2000 + yy; // GS1: 현재 기준 ±50년 (단순화)
  const last = new Date(year, mm, 0).getDate();
  if (dd === 0) dd = last; // 일자 00 = 그 달 말일
  if (dd > last) return ''; // 없는 날짜(예: 2월 31일)는 버림: 잘못된 값이 조용히 들어가지 않게
  const p = (n) => String(n).padStart(2, '0');
  return `${year}-${p(mm)}-${p(dd)}`;
}

export function parseBarcode(input) {
  let raw = String(input || '').trim();
  const res = { raw, gs1: false, gtin: '', lot: '', expiry: '', serial: '', itemCode: '', ai: {} };
  if (!raw) return res;
  raw = raw.replace(/^\](d2|C1|Q3|e0|J1)/, '').replace(/^\x1d/, '');

  if (/^\(\d{2,4}\)/.test(raw)) {
    // 사람이 읽는 형식: (01)04049...(17)270331(10)ABC
    for (const m of raw.matchAll(/\((\d{2,4})\)([^(]*)/g)) res.ai[m[1]] = m[2].trim();
  } else if (/^(01|02|00)\d/.test(raw) && raw.length >= 16) {
    let i = 0;
    while (i < raw.length) {
      let ai = raw.slice(i, i + 2);
      if (!(ai in FIXED) && !VARIABLE.includes(ai)) {
        const ai3 = raw.slice(i, i + 3);
        if (VARIABLE.includes(ai3)) ai = ai3; else break;
      }
      i += ai.length;
      if (ai in FIXED) { res.ai[ai] = raw.slice(i, i + FIXED[ai]); i += FIXED[ai]; }
      else {
        let end = raw.indexOf(GS, i); if (end < 0) end = raw.length;
        res.ai[ai] = raw.slice(i, end); i = end + 1;
      }
      if (raw[i] === GS) i++;
    }
  }
  if (res.ai['01'] || res.ai['02']) {
    res.gs1 = true;
    res.gtin = (res.ai['01'] || res.ai['02']).replace(/\D/g, '').padStart(14, '0');
    res.lot = (res.ai['10'] || '').replace(new RegExp(GS, 'g'), '');
    res.expiry = yymmdd(res.ai['17'] || '');
    res.serial = res.ai['21'] || '';
    // (240) 추가 품목 식별 = 제조사 품목 코드(카탈로그 번호). 예: Sigma-Aldrich Smart Label
    res.itemCode = (res.ai['240'] || '').trim();
  } else if (/^\d{8}$|^\d{12,14}$/.test(raw)) {
    res.gtin = raw.padStart(14, '0'); // EAN/UPC 단독
  }
  return res;
}

export function describe(r) {
  if (!r.raw) return '';
  const parts = [];
  if (r.gtin) parts.push(`GTIN ${r.gtin}`);
  if (r.lot) parts.push(`Lot ${r.lot}`);
  if (r.expiry) parts.push(`유효기간 ${r.expiry}`);
  if (r.itemCode) parts.push(`품목코드 ${r.itemCode}`);
  if (r.serial) parts.push(`S/N ${r.serial}`);
  return parts.length ? parts.join(' · ') : `코드 ${r.raw}`;
}

let Detector;
async function getDetector() {
  if (!Detector) {
    if ('BarcodeDetector' in window) {
      const supported = await window.BarcodeDetector.getSupportedFormats().catch(() => []);
      if (supported.includes('data_matrix')) Detector = window.BarcodeDetector;
    }
    if (!Detector) Detector = (await import(POLYFILL)).BarcodeDetector;
  }
  return new Detector({ formats: FORMATS });
}

// 카메라 스캔 창. 결과 문자열 또는 undefined 반환
export async function scanWithCamera({ title = '바코드 스캔', hint = '' } = {}) {
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('이 브라우저에서는 카메라를 쓸 수 없습니다. (HTTPS 주소에서 열어야 합니다)', 'error');
    return undefined;
  }
  let stream, timer, stopped = false, detector, found;
  const stop = () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  await modal({
    title, cancelLabel: '닫기',
    body: `<div class="scan-box"><video playsinline muted></video><div class="scan-frame"></div></div>
      <p class="hint center" id="scan-msg">카메라 준비 중… ${esc(hint || '라벨의 2D 바코드(DataMatrix)를 네모 안에 맞춰 주세요.')}</p>`,
    onOpen: async (dlg) => {
      const video = dlg.querySelector('video');
      const msg = dlg.querySelector('#scan-msg');
      dlg.addEventListener('close', stop);
      try {
        const cam = navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        cam.then((s) => { stream = s; if (stopped) stop(); }, () => {});   // 판독기 준비가 실패해도 카메라는 끌 수 있게 먼저 잡아 둠
        [stream, detector] = await Promise.all([cam, getDetector()]);
        if (stopped) return stop();
        video.srcObject = stream; await video.play();
        msg.textContent = hint || '라벨의 바코드를 네모 안에 맞춰 주세요. 작은 2D 코드는 10~15cm 거리에서 잘 읽힙니다.';
        const tick = async () => {
          if (stopped) return;
          try {
            const codes = await detector.detect(video);
            if (codes.length) {
              const best = codes.find((c) => c.format === (hint ? 'qr_code' : 'data_matrix')) || codes[0];
              navigator.vibrate?.(80);
              found = best.rawValue;
              stop(); dlg.close();
              return;
            }
          } catch { /* 프레임 준비 전 */ }
          timer = setTimeout(tick, 180);
        };
        tick();
      } catch (e) {
        stop();   // 판독기 준비 실패 등: 켜진 카메라가 있으면 끔
        msg.innerHTML = `<span class="low">카메라를 열 수 없습니다: ${esc(e.message || e.name)}</span><br>브라우저의 카메라 권한을 허용했는지 확인하세요.`;
      }
    },
  });
  stop();
  return found;
}

// 연속 스캔: 닫을 때까지 계속 읽음. onCode(raw) 가 돌려준 문구를 창 아래 목록에 표시
export async function scanContinuous(onCode) {
  if (!navigator.mediaDevices?.getUserMedia) {
    toast('이 브라우저에서는 카메라를 쓸 수 없습니다. (HTTPS 주소에서 열어야 합니다)', 'error');
    return;
  }
  let stream, timer, stopped = false, detector, last = '', lastAt = 0;
  const stop = () => { stopped = true; clearTimeout(timer); stream?.getTracks().forEach((t) => t.stop()); };
  await modal({
    title: '연속 스캔', cancelLabel: '다 찍었음',
    body: `<div class="scan-box"><video playsinline muted></video><div class="scan-frame"></div></div>
      <p class="hint center" id="scan-msg">카메라 준비 중…</p>
      <ul class="scan-log" id="scan-log"></ul>`,
    onOpen: async (dlg) => {
      const video = dlg.querySelector('video'), msg = dlg.querySelector('#scan-msg'), log = dlg.querySelector('#scan-log');
      dlg.addEventListener('close', stop);
      try {
        const cam = navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        cam.then((s) => { stream = s; if (stopped) stop(); }, () => {});   // 판독기 준비가 실패해도 카메라는 끌 수 있게 먼저 잡아 둠
        [stream, detector] = await Promise.all([cam, getDetector()]);
        if (stopped) return stop();
        video.srcObject = stream; await video.play();
        msg.textContent = '박스를 하나씩 비춰 주세요. 읽힐 때마다 진동하고 아래에 쌓입니다. 끝나면 "다 찍었음".';
        const tick = async () => {
          if (stopped) return;
          let wait = 180;
          try {
            const codes = await detector.detect(video);
            const best = codes.find((c) => c.format === 'data_matrix') || codes[0];
            if (stopped) return;   // 판독 중에 창을 닫았으면 추가하지 않음
            if (best && !(best.rawValue === last && Date.now() - lastAt < 2500)) {
              last = best.rawValue; lastAt = Date.now();
              navigator.vibrate?.(60);
              const text = await onCode(best.rawValue);
              const li = document.createElement('li'); li.textContent = text || best.rawValue;
              log.prepend(li);
              wait = 800; // 같은 박스를 연달아 읽지 않도록 잠깐 쉼
            }
          } catch { /* 프레임 준비 전 */ }
          timer = setTimeout(tick, wait);
        };
        tick();
      } catch (e) {
        stop();   // 판독기 준비 실패 등: 켜진 카메라가 있으면 끔
        msg.innerHTML = `<span class="low">카메라를 열 수 없습니다: ${esc(e.message || e.name)}</span><br>브라우저의 카메라 권한을 허용했는지 확인하세요.`;
      }
    },
  });
  stop();
}

// 바코드 문자열 → GTIN-14 (없으면 '')
export function gtinFromRaw(raw) {
  const r = parseBarcode(raw);
  return r.gtin || '';
}

// GS1 공식 조회(Verified by GS1, 무료 웹 조회 하루 30건): GTIN 을 복사하고 조회 페이지를 엶
export const GS1_URL = 'https://gepir.gs1.org';
export async function lookupGs1(gtin) {
  if (!gtin) { toast('GTIN 이 없습니다.', 'error'); return; }
  try { await navigator.clipboard.writeText(gtin); } catch { /* 복사 실패해도 페이지는 열기 */ }
  window.open(GS1_URL, '_blank', 'noopener');
  toast(`GTIN ${gtin} 을 복사했습니다. 열린 GS1 페이지의 검색창에 붙여넣으세요. (무료 조회 하루 30건)`);
}

// 모달/폼 안의 [name=barcode] 입력칸 + [data-scan] 버튼 연결
export function scanButton() {
  return `<button type="button" class="btn" data-scan title="카메라로 스캔">${icon('camera', 18)}<span class="hide-sm">스캔</span></button>`;
}
export function attachScan(root, { onResult, input = 'barcode' }) {
  const el = root.querySelector(`[name=${input}]`);
  const info = document.createElement('div');
  info.className = 'scan-info';
  el.closest('label')?.after(info);
  const handle = (raw) => {
    const r = parseBarcode(raw);
    if (!r.raw) return;
    el.value = r.raw.replace(new RegExp(GS, 'g'), '␝');
    info.innerHTML = `${icon('check', 14)} ${esc(describe(r))}`;
    onResult(r, info);
  };
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); handle(el.value.replace(/␝/g, GS)); } });
  el.addEventListener('change', () => handle(el.value.replace(/␝/g, GS)));
  root.querySelector('[data-scan]')?.addEventListener('click', async () => {
    const raw = await scanWithCamera();
    if (raw) handle(raw);
  });
  return { handle };
}
