// 폰 홈 화면에 추가: 어떤 폰에서 어떤 안내를 보일지, 홈 화면용 설정 파일이 맞는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installMode } from '../js/install.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1',
  iphoneKakao: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 11.2.0',
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  android: 'Mozilla/5.0 (Linux; Android 14; SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  pc: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

test('홈 화면에 추가: 폰 종류에 따라 버튼 동작이 정해짐', () => {
  assert.equal(installMode({ ua: UA.android, canPrompt: true }), 'prompt');     // 설치 창을 바로 띄움
  assert.equal(installMode({ ua: UA.android, canPrompt: false }), 'android');   // 신호가 없으면 메뉴 안내
  assert.equal(installMode({ ua: UA.iphone, touch: 5 }), 'ios');
  assert.equal(installMode({ ua: UA.iphoneChrome, touch: 5 }), 'ios-other');    // Safari 로 열기부터 안내
  assert.equal(installMode({ ua: UA.iphoneKakao, touch: 5 }), 'ios-other');
  assert.equal(installMode({ ua: UA.ipad, touch: 5 }), 'ios');                  // 아이패드는 Mac 으로 나옴
});

test('홈 화면에 추가: PC 와 이미 아이콘으로 연 화면에서는 보이지 않음', () => {
  assert.equal(installMode({ ua: UA.pc, canPrompt: true }), 'none');
  assert.equal(installMode({ ua: UA.ipad, touch: 0 }), 'none');                 // 진짜 Mac
  assert.equal(installMode({ ua: UA.iphone, touch: 5, standalone: true }), 'none');
  assert.equal(installMode({ ua: UA.android, canPrompt: true, standalone: true }), 'none');
});

test('홈 화면용 설정: manifest 와 아이콘 파일이 있고 index.html 이 가리킴', () => {
  const m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8'));
  const html0 = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, './');   // 저장소 이름이 붙은 주소(/ugenecell-inventory/)에서도 맞도록 상대 경로
  assert.equal(m.short_name, '유진셀 재고관리');   // 홈 화면 아이콘 아래 이름
  assert.match(html0, /apple-mobile-web-app-title" content="유진셀 재고관리"/);   // 아이폰도 같은 이름
  for (const size of ['192x192', '512x512']) assert.ok(m.icons.some((i) => i.sizes === size), `${size} 아이콘`);
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const refs = [...m.icons.map((i) => i.src), html.match(/rel="apple-touch-icon" href="([^"]+)"/)?.[1]];
  assert.match(html, /rel="manifest" href="manifest\.webmanifest"/);
  for (const f of refs) {
    assert.ok(f && fs.existsSync(path.join(root, f)), `${f} 파일`);
    const buf = fs.readFileSync(path.join(root, f));
    const [w, h] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];   // PNG 머리말의 가로 · 세로
    assert.equal(w, h, `${f} 는 정사각형`);
    assert.equal(w, Number(f.match(/(\d+)\.png$/)[1]), `${f} 크기`);
  }
});
