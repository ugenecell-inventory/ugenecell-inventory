// 게시판 공통: 요청함 + 공지 · 변경 내역 (메뉴 숫자, 목록 거르기, 비슷한 요청 찾기)
import { store, $, fmtDate } from './ui.js';

export const BOARD_SCHEMA = 15;   // 이 DB 버전부터 게시판 사용 가능
export const BOARD_HIDE_SCHEMA = 16;   // 이 DB 버전부터 관리자 가리기 가능
export const hideReady = () => store.schemaVersion >= BOARD_HIDE_SCHEMA;
export const boardReady = () => store.schemaVersion >= BOARD_SCHEMA;

export const REQ_KINDS = ['기능 요청', '오류 신고', '자료 수정'];
export const REQ_KIND_CLS = { '기능 요청': 'blue', '오류 신고': 'red', '자료 수정': 'purple' };
export const REQ_STATUS_CLS = { 접수: 'orange', '진행 중': 'blue', 완료: 'green', 보류: 'gray', 취소: 'gray' };
export const REQ_GROUPS = {
  open: { label: '처리 중', test: (r) => ['접수', '진행 중'].includes(r.status), empty: '처리를 기다리는 요청이 없습니다.' },
  done: { label: '완료', test: (r) => r.status === '완료', empty: '완료된 요청이 없습니다.' },
  closed: { label: '보류 · 취소', test: (r) => ['보류', '취소'].includes(r.status), empty: '보류되거나 취소된 요청이 없습니다.' },
  all: { label: '전체', test: () => true, empty: '요청이 없습니다.' },
};

// 목록 거르기. f = { group, kind, q, mine }, meId = 내 사용자 id
export function filterRequests(list, f = {}, meId = null) {
  const q = String(f.q || '').trim().toLowerCase();
  const g = REQ_GROUPS[f.group] || REQ_GROUPS.all;
  return (list || []).filter((r) => g.test(r)
    && (!f.kind || r.kind === f.kind)
    && (!f.mine || r.user_id === meId)
    && (!q || [r.title, r.body, r.requester, r.status_note, `#${r.id}`].some((v) => String(v || '').toLowerCase().includes(q))));
}

// 새 요청을 쓰는 동안 보여 줄 비슷한 요청 (제목의 낱말이 겹치는 것, 취소된 것은 제외)
export function similarRequests(list, title, { limit = 5, skipId = null } = {}) {
  const words = [...new Set(String(title || '').toLowerCase().split(/[\s,.·:;()[\]"']+/).filter((w) => w.length >= 2))];
  if (!words.length) return [];
  return (list || []).filter((r) => r.status !== '취소' && !r.hidden && r.id !== skipId)
    .map((r) => ({ r, n: words.filter((w) => `${r.title} ${r.body}`.toLowerCase().includes(w)).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || b.r.id - a.r.id)
    .slice(0, limit).map((x) => x.r);
}

// 엑셀용 줄
export function requestRows(list) {
  return (list || []).map((r) => ({
    번호: r.id, 상태: r.hidden ? `${r.status} (가림)` : r.status, 종류: r.kind, 제목: r.title, 내용: r.body, 요청자: r.requester || '', 요청일: fmtDate(r.created_at),
    '나도 필요함': Number(r.votes) || 0, 댓글: Number(r.comments) || 0, '처리 내용': r.status_note || '', 처리자: r.handler || '', 처리일: r.handled_at ? fmtDate(r.handled_at) : '',
    _tone: r.status === '완료' ? 'green' : r.status === '접수' ? 'orange' : r.status === '진행 중' ? 'blue' : null,
  }));
}

// 메뉴 숫자: 안 읽은 공지 · 변경 내역 + (관리자) 접수 상태 요청. 돌려주는 값은 대시보드의 공지 띠에도 씀
export async function refreshBoardBadge() {
  if (!boardReady()) return null;
  try {
    const c = await store.api.rpc('board_counts');
    const n = Number(c.unread || 0) + Number(c.open || 0);
    const el = $('#board-badge');
    if (el) {
      el.textContent = n; el.hidden = n === 0;
      el.title = [Number(c.open) ? `새 요청 ${c.open}건` : '', Number(c.unread) ? `안 읽은 공지 · 변경 내역 ${c.unread}건` : ''].filter(Boolean).join(' · ');
    }
    return c;
  } catch (err) { console.error(err); return null; }
}
