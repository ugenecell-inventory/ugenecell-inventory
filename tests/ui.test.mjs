// 화면 구성 정적 검사 (브라우저 없이 소스만 읽음)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const sources = () => {
  const out = [path.join(root, 'index.html')];
  (function walk(d) {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      if (fs.statSync(p).isDirectory()) walk(p); else if (f.endsWith('.js')) out.push(p);
    }
  })(path.join(root, 'js'));
  return out;
};

// label 은 세로(flex column) 배치라, 제목 글자 뒤에 <small>/<span> 등이 따로 오면
// 그것만 한 줄을 더 차지해 입력칸이 아래로 밀린다 (2열 배치에서 옆 칸과 높이가 어긋남).
// 제목에 꾸밈 요소가 있으면 제목 전체를 <span> 하나로 감싸야 한다.
test('입력 라벨: 제목(글자+안내 문구)이 한 덩어리라 입력칸이 밀리지 않음', () => {
  const bad = [];
  for (const file of sources()) {
    const src = fs.readFileSync(file, 'utf8');
    const re = /<label\b([^>]*)>/g;
    let m;
    while ((m = re.exec(src))) {
      if (/class="[^"]*\b(check|inline|radio|file-drop)\b/.test(m[1])) continue; // 가로 배치 라벨
      const rest = src.slice(re.lastIndex);
      const end = rest.search(/<(input|select|textarea|div|ul|\/label)\b/);
      const head = rest.slice(0, end < 0 ? 0 : end).trim();
      if (!head.includes('<')) continue; // 글자만 있음
      let ok = head.startsWith('<span') && head.endsWith('</span>');
      if (ok) { // 맨 앞 <span> 이 제목 끝까지 감싸는지 (중간에 닫히지 않는지)
        let depth = 0;
        for (const t of head.matchAll(/<(\/?)span\b[^>]*>/g)) {
          depth += t[1] ? -1 : 1;
          if (depth === 0 && t.index + t[0].length < head.length) { ok = false; break; }
        }
      }
      if (!ok) bad.push(`${path.relative(root, file)}:${src.slice(0, m.index).split('\n').length}  ${head.slice(0, 60)}`);
    }
  }
  assert.deepEqual(bad, [], `제목을 <span>…</span> 하나로 감싸세요:\n${bad.join('\n')}`);
});

test('수량 단위: 표에서는 단위를 따로 감싸 숫자 끝을 맞추고, 총 재고·입고 예정은 아랫줄로', async () => {
  const { qtyUnit, stockText } = await import('../js/ui.js');
  assert.equal(qtyUnit(1234.5, 'box'), '<span class="qu"><b>1,234.5</b> <span class="qu-u">box</span></span>');
  assert.equal(qtyUnit(50, '<tube>', { bold: false, prefix: '→ ' }), '<span class="qu">→ 50 <span class="qu-u">&lt;tube&gt;</span></span>');
  const p = { unit: 'kit', total: 3, available: 1, incoming: 2 };
  const cell = stockText(p, { table: true });
  assert.ok(cell.startsWith('<span class="qu"><b>1</b> <span class="qu-u">kit</span></span><div class="qu-extra">'));
  assert.match(cell, /총 3<\/span> <span class="qu-u"><\/span>.*입고 예정 2<\/span> <span class="qu-u"><\/span>/, '아랫줄도 빈 단위 칸을 두어 숫자 끝을 윗줄과 맞춤');
  assert.ok(!cell.includes('(총'), '표에서는 괄호 없이');
  assert.equal(stockText({ unit: 'kit', total: 3, available: 3 }, { table: true }), '<span class="qu"><b>3</b> <span class="qu-u">kit</span></span>');
  assert.ok(stockText(p).startsWith('<b>1</b> kit '), '표 밖(문장 속)에서는 예전처럼 한 줄');
});
