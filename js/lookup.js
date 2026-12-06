// 처음 보는 바코드의 제품 정보 찾기
//  1) 바코드 안의 품목 코드(AI 240, 예: Sigma-Aldrich) → Cat#
//  2) 미국 FDA AccessGUDID(의료기기·체외진단 제품 공개 DB, 무료·키 없음) → 제품명·회사·Cat#·설명
// 결과는 '제안'일 뿐이며 사람이 확인 후 저장한다.
import { parseBarcode } from './scanner.js';

const GUDID = 'https://accessgudid.nlm.nih.gov/api/v2/devices/lookup.json?di=';
const cache = new Map();

export function mapGudid(json) {
  const d = json?.gudid?.device;
  if (!d) return null;
  const desc = (d.deviceDescription || '').trim();
  const name = (d.brandName || '').trim() || desc.slice(0, 80);
  return {
    name,
    company: (d.companyName || '').trim(),
    cat_no: (d.catalogNumber || d.versionModelNumber || '').trim(),
    description: desc && desc !== name ? desc : '',
    source: 'FDA GUDID',
  };
}

// GTIN-14 로 FDA AccessGUDID 조회. 없거나 실패하면 null (조용히)
export async function lookupGudid(gtin, { timeoutMs = 7000, fetchFn = globalThis.fetch } = {}) {
  if (!gtin || !fetchFn) return null;
  if (cache.has(gtin)) return cache.get(gtin);
  const tryDi = async (di) => {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = setTimeout(() => ctrl?.abort(), timeoutMs);
    try {
      const res = await fetchFn(GUDID + encodeURIComponent(di), { signal: ctrl?.signal });
      if (!res.ok) return null;
      return mapGudid(await res.json());
    } catch { return null; } finally { clearTimeout(timer); }
  };
  let hit = await tryDi(gtin);
  if (!hit && gtin.startsWith('0')) hit = await tryDi(gtin.slice(1)); // 일부는 13자리로 등록
  cache.set(gtin, hit);
  return hit;
}

// 바코드 하나에 대한 제안: { gtin, itemCode, match(기존 제품 Cat# 일치), info(채울 값), sources[] }
export async function suggestFromBarcode(raw, products = [], opts = {}) {
  const r = typeof raw === 'string' ? parseBarcode(raw) : raw;
  const out = { gtin: r.gtin || '', itemCode: r.itemCode || '', lot: r.lot || '', expiry: r.expiry || '', match: null, info: {}, sources: [] };
  if (out.itemCode) {
    out.info.cat_no = out.itemCode;
    out.sources.push('바코드 속 품목코드');
    out.match = products.find((p) => p.cat_no.trim().toLowerCase() === out.itemCode.toLowerCase() && !p.gtin) || null;
  }
  if (out.gtin && !out.match) {
    const g = await lookupGudid(out.gtin, opts);
    if (g) {
      for (const k of ['name', 'company', 'cat_no', 'description']) if (g[k] && !out.info[k]) out.info[k] = g[k];
      out.sources.push(g.source);
      if (!out.match && out.info.cat_no) {
        out.match = products.find((p) => p.cat_no.trim().toLowerCase() === out.info.cat_no.toLowerCase() && !p.gtin) || null;
      }
    }
  }
  return out;
}

export const sourceNote = (s) => (s.sources.length ? `${s.sources.join(' + ')}에서 가져온 값입니다. 확인 후 저장하세요.` : '');
