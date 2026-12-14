// 게시판(요청함 + 공지 · 변경 내역) 테스트 — 실행: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setupDb } from './helpers.mjs';
import { filterRequests, similarRequests, requestRows } from '../js/board.js';

const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(e.message, re); return true; });

test('게시판 요청: 누구나 쓰고, 접수 상태에서 본인만 수정, 나도 필요함, 댓글, 취소', async () => {
  const t = await setupDb();
  t.as('member');
  const id = Number(await t.rpc('save_board_request', { p: { kind: '기능 요청', title: '유효기간순 정렬', body: '재고 현황에서' } }));
  await rejects(t.rpc('save_board_request', { p: { title: '  ' } }), /제목을 입력/);
  await rejects(t.rpc('save_board_request', { p: { title: 'x', kind: '잡담' } }), /종류는/);
  await rejects(t.rpc('save_board_request', { p: { title: 'x'.repeat(101) } }), /100자/);
  let b = await t.rpc('list_board');
  assert.equal(b.requests.length, 1);
  assert.deepEqual([b.requests[0].status, b.requests[0].requester, Number(b.requests[0].votes), b.requests[0].voted], ['접수', '연구원', 0, false]);
  // 본인 요청에는 '나도 필요함'을 누를 수 없고, 다른 사람은 켰다 껐다 할 수 있음
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'vote' }), /본인이 쓴 요청/);
  t.as('admin');
  await t.rpc('board_request_action', { p_id: id, p_action: 'vote' });
  b = await t.rpc('list_board');
  assert.deepEqual([Number(b.requests[0].votes), b.requests[0].voted], [1, true]);
  await t.rpc('board_request_action', { p_id: id, p_action: 'vote' });
  assert.equal(Number((await t.rpc('list_board')).requests[0].votes), 0);
  // 남의 요청은 수정·취소할 수 없음
  await rejects(t.rpc('save_board_request', { p: { id, title: '바꿈' } }), /본인이 쓴 요청만 수정/);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'cancel' }), /본인이 쓴 요청만 취소/);
  // 댓글
  await t.rpc('board_request_action', { p_id: id, p_action: 'comment', p: { body: '어느 화면인가요?' } });
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'comment', p: { body: ' ' } }), /댓글 내용/);
  // 본인 수정: 바뀐 내용이 기록에 남음
  t.as('member');
  await t.rpc('save_board_request', { p: { id, kind: '기능 요청', title: '재고 현황 유효기간순 정렬', body: '재고 현황에서' } });
  let d = await t.rpc('get_board_request', { p_id: id });
  assert.equal(d.title, '재고 현황 유효기간순 정렬');
  assert.deepEqual(d.log.map((c) => c.kind), ['댓글', '수정']);
  assert.match(d.log[1].body, /제목: 유효기간순 정렬 → 재고 현황 유효기간순 정렬/);
  assert.equal(Number(d.comments), 1);
  // 댓글과 기록은 고치거나 지울 수 없음
  await assert.rejects(t.db.query(`update public.board_comments set body = 'x'`), /수정하거나 삭제할 수 없습니다/);
  await assert.rejects(t.db.query(`delete from public.board_comments`), /수정하거나 삭제할 수 없습니다/);
  // 취소: 본인만, 끝난 뒤에는 다시 못 함
  await t.rpc('board_request_action', { p_id: id, p_action: 'cancel', p: { note: '다른 방법으로 해결' } });
  d = await t.rpc('get_board_request', { p_id: id });
  assert.deepEqual([d.status, d.status_note], ['취소', '다른 방법으로 해결']);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'cancel' }), /이미 끝난 요청/);
  await rejects(t.rpc('save_board_request', { p: { id, title: '또 수정' } }), /접수 상태에서만/);
  t.as('admin');
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'status', p: { status: '진행 중' } }), /요청자가 취소한/);
  await rejects(t.rpc('get_board_request', { p_id: 99999 }), /찾을 수 없습니다/);
});

test('게시판 요청 처리: 상태는 관리자만, 완료·보류는 내용 필수, 완료하면서 변경 내역에 올리기', async () => {
  const t = await setupDb();
  t.as('member');
  const id = Number(await t.rpc('save_board_request', { p: { kind: '기능 요청', title: '반납 기능', body: '' } }));
  const id2 = Number(await t.rpc('save_board_request', { p: { kind: '자료 수정', title: '위치 추가', body: '실험대 2' } }));
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'status', p: { status: '완료', note: 'x' } }), /관리자만/);
  assert.equal(Number((await t.rpc('board_counts')).open), 0, '일반 사용자에게는 새 요청 수를 세지 않음');
  t.as('admin');
  assert.equal(Number((await t.rpc('board_counts')).open), 2);
  const seeded = (await t.rpc('list_board')).notices.length;
  assert.ok(seeded >= 10, '처음에 지금까지의 변경 내역이 들어 있음');
  await t.rpc('board_request_action', { p_id: id, p_action: 'status', p: { status: '진행 중' } });
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'status', p: { status: '진행 중' } }), /이미 진행 중/);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'status', p: { status: '완료' } }), /처리 내용/);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'status', p: { status: '삭제', note: 'x' } }), /상태는/);
  assert.equal(Number((await t.rpc('board_counts')).open), 1);
  const r = await t.rpc('board_request_action', { p_id: id, p_action: 'status',
    p: { status: '완료', note: '기록 화면에서 반납할 수 있습니다.', publish: true, publish_title: '반납(미사용분) 추가' } });
  assert.ok(r.notice_id);
  let d = await t.rpc('get_board_request', { p_id: id });
  assert.deepEqual([d.status, d.handler, Number(d.notice_id)], ['완료', '관리자', Number(r.notice_id)]);
  assert.deepEqual(d.log.map((c) => c.body), ['접수 → 진행 중', '진행 중 → 완료 / 기록 화면에서 반납할 수 있습니다.']);
  let b = await t.rpc('list_board');
  assert.equal(b.notices.length, seeded + 1);
  const n = b.notices.find((x) => x.id === Number(r.notice_id));
  assert.deepEqual([n.kind, n.title, n.body, Number(n.request_id), n.read], ['변경 내역', '반납(미사용분) 추가', '기록 화면에서 반납할 수 있습니다.', id, true]);
  // 변경 내역에 올리지 않고 보류
  await t.rpc('board_request_action', { p_id: id2, p_action: 'status', p: { status: '보류', note: '공간 확정 뒤' } });
  assert.equal((await t.rpc('list_board')).notices.length, seeded + 1);
  // 끝난 요청에는 '나도 필요함'을 누를 수 없음
  await rejects(t.rpc('board_request_action', { p_id: id2, p_action: 'vote' }), /이미 끝난 요청/);
  await rejects(t.rpc('board_request_action', { p_id: id2, p_action: 'nope' }), /잘못된 작업/);
  // 대기 중인(승인 전) 사용자는 볼 수 없음
  t.as('pending');
  await assert.rejects(t.rpc('list_board'));
});

test('공지 · 변경 내역: 관리자만 쓰고, 읽음 표시와 안 읽은 수, 내리기', async () => {
  const t = await setupDb();
  t.as('member');
  await rejects(t.rpc('save_notice', { p: { kind: '공지', title: '실사 예정' } }), /관리자만/);
  const base = Number((await t.rpc('board_counts')).unread);
  assert.ok(base >= 10, '처음 들어 있는 변경 내역은 안 읽은 글');
  assert.deepEqual((await t.rpc('board_counts')).notices, [], '변경 내역은 대시보드 띠에 나오지 않음');
  t.as('admin');
  await rejects(t.rpc('save_notice', { p: { kind: '잡담', title: 'x' } }), /종류는/);
  await rejects(t.rpc('save_notice', { p: { kind: '공지', title: '' } }), /제목/);
  const n1 = Number(await t.rpc('save_notice', { p: { kind: '공지', title: '12/20 실사 예정', body: '오전에 진행합니다.' } }));
  const n2 = Number(await t.rpc('save_notice', { p: { kind: '변경 내역', title: '정렬 추가', effective_date: '2026-12-01' } }));
  assert.equal(Number((await t.rpc('board_counts')).unread), base, '쓴 사람에게는 읽은 글');
  t.as('member');
  let c = await t.rpc('board_counts');
  assert.equal(Number(c.unread), base + 2);
  assert.deepEqual(c.notices.map((x) => [x.id, x.title, x.author]), [[n1, '12/20 실사 예정', '관리자']]);
  // 읽음 표시: 여러 번 보내도 한 번, 없는 번호는 무시
  assert.equal(Number(await t.rpc('mark_notices_read', { p_ids: [n1, 999999] })), 1);
  assert.equal(Number(await t.rpc('mark_notices_read', { p_ids: [n1] })), 0);
  c = await t.rpc('board_counts');
  assert.deepEqual([Number(c.unread), c.notices.length], [base + 1, 0]);
  const list = (await t.rpc('list_board')).notices;
  assert.deepEqual([list.find((x) => x.id === n1).read, list.find((x) => x.id === n2).read], [true, false]);
  assert.equal(String(list.find((x) => x.id === n2).effective_date).slice(0, 10), '2026-12-01');
  // 수정과 내리기: 내린 글은 일반 사용자에게 보이지 않고 수에서도 빠짐
  t.as('admin');
  await t.rpc('save_notice', { p: { id: n2, title: '정렬 기능 추가' } });
  await t.rpc('save_notice', { p: { id: n2, active: false } });
  const a = (await t.rpc('list_board')).notices.find((x) => x.id === n2);
  assert.deepEqual([a.title, a.active, String(a.effective_date).slice(0, 10)], ['정렬 기능 추가', false, '2026-12-01']);
  t.as('member');
  assert.equal((await t.rpc('list_board')).notices.some((x) => x.id === n2), false);
  assert.equal(Number((await t.rpc('board_counts')).unread), base);
});

test('게시판 가리기: 관리자만, 사유 필수, 일반 사용자에게는 내용을 보내지 않음, 되돌릴 수 있음', async () => {
  const t = await setupDb();
  t.as('member');
  const id = Number(await t.rpc('save_board_request', { p: { kind: '오류 신고', title: '홍길동 환자 검체 오류', body: '등록번호 12345' } }));
  const id2 = Number(await t.rpc('save_board_request', { p: { kind: '기능 요청', title: '정렬', body: '' } }));
  await t.rpc('board_request_action', { p_id: id2, p_action: 'comment', p: { body: '환자 김철수 건' } });
  await t.rpc('board_request_action', { p_id: id2, p_action: 'comment', p: { body: '괜찮은 댓글' } });
  let d = await t.rpc('get_board_request', { p_id: id2 });
  const [c1, c2] = d.log.map((c) => c.id);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'hide', p: { note: 'x' } }), /관리자만/);
  await rejects(t.rpc('board_request_action', { p_id: id2, p_action: 'hide_comment', p: { comment_id: c1, note: 'x' } }), /관리자만/);
  t.as('admin');
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'hide' }), /사유/);
  await t.rpc('board_request_action', { p_id: id, p_action: 'hide', p: { note: '개인정보 포함' } });
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'hide', p: { note: '또' } }), /이미 가린/);
  assert.equal(Number((await t.rpc('board_counts')).open), 1, '가린 요청은 새 요청 수에서 빠짐');
  // 관리자는 계속 보고 사유도 봄
  const a = (await t.rpc('list_board')).requests.find((r) => r.id === id);
  assert.deepEqual([a.hidden, a.hidden_note, a.hidden_by, a.title], [true, '개인정보 포함', '관리자', '홍길동 환자 검체 오류']);
  assert.equal((await t.rpc('get_board_request', { p_id: id })).body, '등록번호 12345');
  // 일반 사용자(쓴 사람 포함)에게는 목록에서 빠지고, 열거나 고치거나 댓글을 달 수 없음
  t.as('member');
  assert.deepEqual((await t.rpc('list_board')).requests.map((r) => r.id), [id2]);
  assert.equal(JSON.stringify(await t.rpc('list_board')).includes('홍길동'), false);
  await rejects(t.rpc('get_board_request', { p_id: id }), /관리자가 가린 요청/);
  await rejects(t.rpc('save_board_request', { p: { id, title: '수정' } }), /관리자가 가린 요청/);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'comment', p: { body: 'x' } }), /관리자가 가린 요청/);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'cancel' }), /관리자가 가린 요청/);
  // 댓글 가리기: 일반 사용자에게는 내용이 비어서 감
  t.as('admin');
  await rejects(t.rpc('board_request_action', { p_id: id2, p_action: 'hide_comment', p: { comment_id: 999999, note: 'x' } }), /댓글을 찾을 수 없습니다/);
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'hide_comment', p: { comment_id: c1, note: 'x' } }), /댓글을 찾을 수 없습니다/);
  await t.rpc('board_request_action', { p_id: id2, p_action: 'hide_comment', p: { comment_id: c1, note: '개인정보' } });
  await rejects(t.rpc('board_request_action', { p_id: id2, p_action: 'hide_comment', p: { comment_id: c1, note: 'x' } }), /이미 가린/);
  d = await t.rpc('get_board_request', { p_id: id2 });
  assert.deepEqual(d.log.find((c) => c.id === c1), { ...d.log.find((c) => c.id === c1), hidden: true, hidden_note: '개인정보', body: '환자 김철수 건' });
  t.as('member');
  d = await t.rpc('get_board_request', { p_id: id2 });
  assert.deepEqual([d.log.find((c) => c.id === c1).hidden, d.log.find((c) => c.id === c1).body, d.log.find((c) => c.id === c1).hidden_note], [true, '', null]);
  assert.equal(d.log.find((c) => c.id === c2).body, '괜찮은 댓글');
  assert.equal(JSON.stringify(d).includes('김철수'), false);
  assert.match(d.log.at(-1).body, /글 하나를 가림 \/ 개인정보/);
  // 가리기 취소
  t.as('admin');
  await t.rpc('board_request_action', { p_id: id2, p_action: 'unhide_comment', p: { comment_id: c1 } });
  await rejects(t.rpc('board_request_action', { p_id: id2, p_action: 'unhide_comment', p: { comment_id: c1 } }), /가린 글이 아닙니다/);
  await t.rpc('board_request_action', { p_id: id, p_action: 'unhide' });
  await rejects(t.rpc('board_request_action', { p_id: id, p_action: 'unhide' }), /가린 요청이 아닙니다/);
  t.as('member');
  assert.equal((await t.rpc('get_board_request', { p_id: id2 })).log.find((c) => c.id === c1).body, '환자 김철수 건');
  d = await t.rpc('get_board_request', { p_id: id });
  assert.equal(d.hidden, false);
  assert.deepEqual(d.log.map((c) => c.body), ['요청 가림 / 개인정보 포함', '요청 가리기 취소']);
});

test('게시판 화면 논리: 목록 거르기, 비슷한 요청 찾기, 엑셀 줄', () => {
  const list = [
    { id: 1, user_id: 'u1', kind: '기능 요청', title: '재고 현황 유효기간순 정렬', body: '', status: '접수', requester: '김', votes: 2, comments: 1 },
    { id: 2, user_id: 'u2', kind: '오류 신고', title: '엑셀 올리기 오류', body: '유효기간 칸이 비면 멈춤', status: '진행 중', requester: '이' },
    { id: 3, user_id: 'u1', kind: '자료 수정', title: '제품 합치기 요청', body: '', status: '완료', requester: '김', status_note: '합쳤습니다', handler: '관리자', handled_at: '2026-12-14T01:00:00Z' },
    { id: 4, user_id: 'u2', kind: '기능 요청', title: '유효기간 알림 메일', body: '', status: '취소', requester: '이' },
    { id: 5, user_id: 'u2', kind: '기능 요청', title: '장비 사진', body: '', status: '보류', requester: '이' },
  ];
  assert.deepEqual(filterRequests(list, { group: 'open' }).map((r) => r.id), [1, 2]);
  assert.deepEqual(filterRequests(list, { group: 'done' }).map((r) => r.id), [3]);
  assert.deepEqual(filterRequests(list, { group: 'closed' }).map((r) => r.id), [4, 5]);
  assert.deepEqual(filterRequests(list, { group: 'all', kind: '기능 요청' }).map((r) => r.id), [1, 4, 5]);
  assert.deepEqual(filterRequests(list, { group: 'all', mine: true }, 'u1').map((r) => r.id), [1, 3]);
  assert.deepEqual(filterRequests(list, { group: 'all', q: '유효기간' }).map((r) => r.id), [1, 2, 4]);
  assert.deepEqual(filterRequests(list, { group: 'all', q: '#3' }).map((r) => r.id), [3]);
  // 비슷한 요청: 낱말이 많이 겹치는 순, 취소된 것은 제외, 한 글자 낱말은 무시
  assert.deepEqual(similarRequests(list, '유효기간순 정렬').map((r) => r.id), [1]);
  assert.deepEqual(similarRequests(list, '유효기간 정렬').map((r) => r.id), [1, 2]);
  assert.deepEqual(similarRequests(list, '새 것'), []);
  assert.deepEqual(similarRequests(list, ''), []);
  const rows = requestRows(list);
  assert.deepEqual([rows[0].번호, rows[0].상태, rows[0]['나도 필요함'], rows[0].댓글, rows[0]._tone], [1, '접수', 2, 1, 'orange']);
  assert.deepEqual([rows[2]['처리 내용'], rows[2].처리자, rows[2]._tone], ['합쳤습니다', '관리자', 'green']);
});
