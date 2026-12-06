// GS1 바코드 해석 테스트
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBarcode } from '../js/scanner.js';

const GS = '\x1d';

test('GS1 DataMatrix: GTIN + 유효기간 + Lot(가변, GS 구분) + 일련번호', () => {
  const r = parseBarcode(`]d20104049567123456172703311025A12B${GS}21SN0001`);
  assert.equal(r.gs1, true);
  assert.equal(r.gtin, '04049567123456');
  assert.equal(r.expiry, '2027-03-31');
  assert.equal(r.lot, '25A12B');
  assert.equal(r.serial, 'SN0001');
});

test('Lot 이 마지막이면 GS 없이도 끝까지 읽음', () => {
  const r = parseBarcode('01003451234567891726123110LOT-77');
  assert.equal(r.gtin, '00345123456789');
  assert.equal(r.expiry, '2026-12-31');
  assert.equal(r.lot, 'LOT-77');
});

test('유효기간 일자 00 은 그 달 말일', () => {
  assert.equal(parseBarcode('01040495671234561728020010X').expiry, '2028-02-29');
  assert.equal(parseBarcode('01040495671234561727020010X').expiry, '2027-02-28');
});

test('사람이 읽는 괄호 형식', () => {
  const r = parseBarcode('(01)04049567123456(17)270331(10)ABC 123');
  assert.equal(r.gtin, '04049567123456');
  assert.equal(r.expiry, '2027-03-31');
  assert.equal(r.lot, 'ABC 123');
});

test('EAN-13 단독은 GTIN-14로, GS1 아닌 코드는 원문 유지', () => {
  assert.equal(parseBarcode('4006381333931').gtin, '04006381333931');
  const r = parseBarcode('TF-200-R-S');
  assert.equal(r.gs1, false); assert.equal(r.gtin, ''); assert.equal(r.raw, 'TF-200-R-S');
});
