// 바코드 → 제품 정보 제안 (FDA GUDID 응답은 가짜 fetch 로 대체)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBarcode } from '../js/scanner.js';
import { suggestFromBarcode, mapGudid } from '../js/lookup.js';

const GS = '\x1d';
const fakeFetch = (table) => async (url) => {
  const di = decodeURIComponent(url.split('di=')[1]);
  const dev = table[di];
  return { ok: !!dev, json: async () => ({ gudid: { device: dev } }) };
};

test('바코드 속 품목코드(AI 240) 읽기', () => {
  const r = parseBarcode(`0104049567123456${GS}24011800-500G${GS}10MKCR1234${GS}17270331`);
  assert.equal(r.itemCode, '11800-500G');
  assert.equal(r.lot, 'MKCR1234');
  assert.equal(r.expiry, '2027-03-31');
});

test('FDA GUDID 응답 → 제품명·회사·Cat#·설명', () => {
  const m = mapGudid({ gudid: { device: { brandName: 'Xpert Xpress', companyName: 'Cepheid', catalogNumber: 'XPRSARS-COV2-10', deviceDescription: 'SARS-CoV-2 test cartridge' } } });
  assert.deepEqual(m, { name: 'Xpert Xpress', company: 'Cepheid', cat_no: 'XPRSARS-COV2-10', description: 'SARS-CoV-2 test cartridge', source: 'FDA GUDID' });
});

test('제안: 품목코드가 기존 제품 Cat# 와 같으면 연결 제안, 아니면 GUDID 로 채움', async () => {
  const products = [{ id: 7, name: 'Sodium chloride', company: 'Sigma-Aldrich', cat_no: '11800-500G', gtin: '' }];
  const s1 = await suggestFromBarcode(`0104049567123456${GS}24011800-500G`, products, { fetchFn: fakeFetch({}) });
  assert.equal(s1.match.id, 7);
  const s2 = await suggestFromBarcode('0100812345000012', products, { fetchFn: fakeFetch({ '00812345000012': { brandName: 'Kit A', companyName: 'Co', catalogNumber: 'KA-1', deviceDescription: 'desc' } }) });
  assert.equal(s2.match, null);
  assert.deepEqual(s2.info, { name: 'Kit A', company: 'Co', cat_no: 'KA-1', description: 'desc' });
  assert.deepEqual(s2.sources, ['FDA GUDID']);
  // 14자리로 없으면 앞 0 을 뺀 13자리로 한 번 더
  const s3 = await suggestFromBarcode('0100812345000029', [], { fetchFn: fakeFetch({ '0812345000029': { brandName: 'Kit B', companyName: 'Co' } }) });
  assert.equal(s3.info.name, 'Kit B');
  const s4 = await suggestFromBarcode('0100812345000036', [], { fetchFn: fakeFetch({}) });
  assert.deepEqual([s4.info, s4.sources], [{}, []]);
});
