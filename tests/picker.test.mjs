// 제품 검색(초성 포함) 테스트
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPos } from '../js/picker.js';

test('부분 일치 / 초성 / 초성+글자 혼합 / 영문 대소문자', () => {
  assert.equal(matchPos('제품 1', 'ㅈ'), 0);
  assert.equal(matchPos('제품 1', 'ㅈㅍ'), 0);
  assert.equal(matchPos('제품 1', '제ㅍ'), 0);
  assert.equal(matchPos('양성 대조 DNA', 'ㄷㅈ'), 3);
  assert.equal(matchPos('Taq Polymerase', 'poly'), 4);
  assert.equal(matchPos('필터 팁', 'ㅈ'), -1);
  assert.equal(matchPos('anything', ''), 0);
});
