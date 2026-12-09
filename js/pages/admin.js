// 관리: 사용자 승인/권한, 보관위치, 설정
import { store, esc, $, $$, fmtDateTime, fmtQty, modal, toast, confirmBox, locationTree, locationOptions, isEquipmentLocation, descendantIds, refreshBootstrap, refreshAlertBadge, isAutoCat, hashParam, LOCATION_KINDS, guessLocationKind, locationIcon } from '../ui.js';
import { attachProductPicker } from '../picker.js';
import { displayId } from '../login-id.js';
import { CONFIG } from '../config.js';
import { isDemo } from '../backend.js';
import { APP_VERSION, SCHEMA_VERSION } from '../version.js';

const EQ_LOC_SCHEMA = 8;   // 장비 전용 위치(locations.scope)가 들어간 DB 버전

let tab = 'users';

export async function render(root) {
  if (store.me.role !== 'admin') { root.innerHTML = '<p class="muted">관리자만 볼 수 있습니다.</p>'; return; }
  root.innerHTML = `
    <div class="tabs">
      <button data-tab="users">사용자</button><button data-tab="locations">보관위치</button><button data-tab="eqloc">장비 위치</button><button data-tab="categories">분류</button><button data-tab="merge">제품 정리</button><button data-tab="settings">설정</button><button data-tab="system">시스템</button>
    </div>
    <section class="card" id="adm"></section>`;
  const show = async (t) => {
    tab = t;
    $$('.tabs button').forEach((b) => b.classList.toggle('sel', b.dataset.tab === t));
    await ({ users, locations, eqloc: (el) => locations(el, true), categories, merge, settings, system })[t]($('#adm'));
  };
  $('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  const want = new URLSearchParams(location.hash.split('?')[1] || '').get('tab');   // #/admin?tab=system (DB 갱신 알림에서 옴)
  if (['users', 'locations', 'eqloc', 'categories', 'merge', 'settings', 'system'].includes(want)) tab = want;
  await show(tab);
}

async function users(el) {
  const list = await store.api.rpc('list_users');
  const pending = list.filter((u) => !u.active).length;
  el.innerHTML = `
    <h3>사용자 ${pending ? `<span class="badge orange">승인 대기 ${pending}</span>` : ''}</h3>
    <p class="hint">새 사용자는 로그인 화면에서 직접 가입한 뒤, 여기서 <b>승인</b>해야 사용할 수 있습니다. 퇴사자 등은 '사용' 체크를 해제하세요 (기록은 보존됩니다).<br>
      비밀번호를 잊은 사용자는 <b>임시 비밀번호</b>를 발급해 직접 전달하세요. 그 사람은 다음 로그인 때 새 비밀번호를 정해야 사용할 수 있습니다.</p>
    <div class="table-wrap"><table class="table">
      <thead><tr><th>이름</th><th>아이디</th><th>권한</th><th>사용</th><th>가입일</th><th></th></tr></thead>
      <tbody>${list.map((u) => `<tr data-id="${u.id}">
        <td><input class="sm-input" name="name" value="${esc(u.name)}"></td>
        <td class="small">${esc(displayId(u.email))}${u.must_change_password ? '<br><span class="badge orange">임시 비밀번호 사용 중</span>' : ''}</td>
        <td><select name="role"><option value="member" ${u.role === 'member' ? 'selected' : ''}>일반</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>관리자</option></select></td>
        <td><label class="check"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}> ${u.active ? '' : '<span class="badge orange">승인 대기</span>'}</label></td>
        <td class="small">${fmtDateTime(u.created_at)}</td>
        <td><div class="actions"><button class="btn sm primary" data-save>저장</button>${u.id === store.me.id ? '' : '<button class="btn sm" data-reset>임시 비밀번호</button>'}</div></td></tr>`).join('')}</tbody>
    </table></div>`;
  el.querySelector('tbody').addEventListener('click', async (e) => {
    if (e.target.closest('[data-reset]')) {
      const u = list.find((x) => x.id === e.target.closest('tr').dataset.id);
      if (!await confirmBox('임시 비밀번호 발급', `<b>${esc(u.name)}</b> (${esc(displayId(u.email))})의 비밀번호를 임시 비밀번호로 바꿉니다.<br>
          · 지금 쓰던 비밀번호는 더 이상 쓸 수 없고, <b>모든 기기에서 로그인이 풀립니다</b>.<br>
          · 그 사람은 임시 비밀번호로 로그인한 뒤 바로 새 비밀번호를 정해야 합니다.`, { label: '발급' })) return;
      try {
        const pw = await store.api.rpc('reset_user_password', { p_id: u.id });
        await modal({ title: '임시 비밀번호', cancelLabel: '닫기',
          body: `<p><b>${esc(u.name)}</b>님에게 아래 임시 비밀번호를 직접 전달하세요.</p>
            <div class="temp-pw"><code id="temp-pw">${esc(pw)}</code><button type="button" class="btn sm" id="copy-pw">복사</button></div>
            <p class="hint">이 창을 닫으면 다시 볼 수 없습니다(저장되지 않음). 잃어버리면 새로 발급하세요.<br>메일·메신저로 보냈다면 상대가 변경한 뒤 메시지를 지우도록 안내하세요.</p>`,
          onOpen: (dlg) => { $('#copy-pw', dlg).onclick = async () => {
            try { await navigator.clipboard.writeText(pw); toast('복사했습니다.'); } catch { toast('복사하지 못했습니다. 직접 선택해 복사하세요.', 'error'); }
          }; } });
        users(el);
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (!e.target.closest('[data-save]')) return;
    const tr = e.target.closest('tr');
    try {
      await store.api.rpc('update_user', {
        p_id: tr.dataset.id, p_role: tr.querySelector('[name=role]').value,
        p_active: tr.querySelector('[name=active]').checked, p_name: tr.querySelector('[name=name]').value,
      });
      toast('저장했습니다.');
      await refreshBootstrap();
      users(el);
    } catch (err) { toast(err.message, 'error'); }
  });
}

// eq = true: "장비 위치" 탭. 장비 전용 위치(재고 화면에 나오지 않고 재고를 둘 수 없음)만 관리한다.
//   장비 전용 위치가 보통 보관위치 아래에 있으면 그 상위 위치는 어디 아래인지 보여 주는 용도로만 표시(여기서 고치지 않음).
async function locations(el, eq = false) {
  await refreshBootstrap();
  if (eq && (store.schemaVersion ?? 0) < EQ_LOC_SCHEMA) {
    el.innerHTML = `<h3>장비 위치</h3><p class="hint">장비 전용 위치는 DB 버전 ${EQ_LOC_SCHEMA} 부터 쓸 수 있습니다 (지금 ${store.schemaVersion ?? 0}). <a href="#/admin?tab=system">시스템</a> 탭에서 DB 를 갱신하세요.</p>`;
    return;
  }
  const tree = locationTree(true, eq ? 'equipment' : 'stock');
  const mine = (l) => !eq || isEquipmentLocation(l);   // 이 탭에서 고칠 수 있는 줄
  // 같은 상위 위치 아래의 형제들 (화면에 보이는 순서)
  const siblings = (l) => tree.filter((x) => (x.parent_id ?? null) === (l.parent_id ?? null) && mine(x) === mine(l));
  el.innerHTML = eq ? `
    <div class="row-between"><h3>장비 위치</h3><button class="btn primary" data-add="">+ 최상위 장비 위치 추가</button></div>
    <p class="hint"><b>장비만 두는 자리</b>(실험대, 장비실, 장비 선반 등)를 여기서 만듭니다. 장비 전용 위치는 <b>재고 현황 · 입고 · 실사의 위치 목록에 나오지 않고</b> 재고를 둘 수 없습니다.
      장비는 여기서 만든 위치와 <a href="javascript:void 0" data-go-tab="locations">보관위치</a> 탭의 위치 어디에나 둘 수 있으므로, 시약과 장비가 함께 있는 곳은 따로 만들지 않아도 됩니다.
      기존 방 아래에 만들려면 추가할 때 <b>상위 위치</b>에서 그 방을 고르세요(회색 줄은 그 상위 위치이며 보관위치 탭에서 고칩니다).
      이미 만든 보관위치를 장비 전용으로 바꾸려면 보관위치 탭 → 수정 → <b>용도</b>를 바꿉니다(재고가 없어야 함).</p>
    <ul class="loc-admin">${tree.map((l) => `
      <li style="padding-left:${l.depth * 22}px" class="${l.active ? '' : 'inactive'} ${mine(l) ? '' : 'loc-context'}" data-id="${l.id}" title="${esc(l.path)}${l.note ? '\n' + esc(l.note) : ''}">
        <span class="grow">${l.depth ? '└ ' : ''}${locationIcon(l.id, { slot: true })}<b>${esc(l.name)}</b> ${l.kind ? `<span class="muted small">${esc(l.kind)}</span>` : ''} ${l.note ? `<span class="muted small">${esc(l.note)}</span>` : ''} ${mine(l) ? '' : '<span class="muted small">(보관위치)</span>'} ${l.active ? '' : '<span class="badge gray">숨김</span>'}</span>
        ${mine(l) ? `<span class="order-btns">
          <button class="btn sm icon" data-up="${l.id}" title="위로" aria-label="위로" ${siblings(l)[0].id === l.id ? 'disabled' : ''}>↑</button>
          <button class="btn sm icon" data-down="${l.id}" title="아래로" aria-label="아래로" ${siblings(l).at(-1).id === l.id ? 'disabled' : ''}>↓</button>
        </span>` : ''}
        ${l.active ? `<button class="btn sm" data-add="${l.id}">+ 하위 장비 위치</button>` : ''}
        ${!mine(l) ? '' : `<button class="btn sm" data-edit="${l.id}">수정</button>${l.active ? `<button class="btn sm danger-outline" data-del="${l.id}">삭제</button>` : `<button class="btn sm" data-restore="${l.id}">복원</button>`}`}
      </li>`).join('') || '<li class="muted">장비 전용 위치가 없습니다. 위의 버튼으로 추가하세요. (없어도 장비는 보관위치 탭의 위치에 둘 수 있습니다)</li>'}</ul>` : `
    <div class="row-between"><h3>보관위치</h3><button class="btn primary" data-add="">+ 최상위 위치 추가</button></div>
    <p class="hint">예: 냉동고 -20℃ > 2칸 > 박스 A 처럼 계층으로 만들 수 있습니다. <b>종류</b>(냉장고 · 서랍장 · 스토리지박스 등)를 정하면 아이콘으로 표시됩니다. ↑ ↓ 로 같은 단계 안의 순서를 바꿀 수 있습니다(재고 화면에도 이 순서로 표시). <b>⠿ 를 잡고 끌어서</b> 다른 줄의 <b>가운데</b>에 놓으면 그 하위로, 줄의 <b>위·아래 가장자리</b>(파란 선)에 놓으면 그 앞·뒤 순서로, 맨 위 칸에 놓으면 최상위로 옮겨집니다(하위 위치·재고도 함께, PC). 휴대폰에서는 수정 → 상위 위치를 바꾸세요. 재고가 남은 위치는 삭제할 수 없고, 기록이 있는 위치는 숨김 처리됩니다.</p>
    <div class="loc-root-drop" data-drop-root>⠿ 로 끌어 여기에 놓으면 <b>최상위</b>로 옮깁니다</div>
    <ul class="loc-admin">${tree.map((l) => `
      <li style="padding-left:${l.depth * 22}px" class="${l.active ? '' : 'inactive'}" data-id="${l.id}" draggable="true" title="${esc(l.path)}${l.note ? '\n' + esc(l.note) : ''}">
        <span class="grip" title="끌어서 다른 위치 아래로 옮기기">⠿</span>
        <span class="grow">${l.depth ? '└ ' : ''}${locationIcon(l.id, { slot: true })}<b>${esc(l.name)}</b> ${l.kind ? `<span class="muted small">${esc(l.kind)}</span>` : ''} ${l.note ? `<span class="muted small">${esc(l.note)}</span>` : ''} ${l.active ? '' : '<span class="badge gray">숨김</span>'}</span>
        <span class="order-btns">
          <button class="btn sm icon" data-up="${l.id}" title="위로" aria-label="위로" ${siblings(l)[0].id === l.id ? 'disabled' : ''}>↑</button>
          <button class="btn sm icon" data-down="${l.id}" title="아래로" aria-label="아래로" ${siblings(l).at(-1).id === l.id ? 'disabled' : ''}>↓</button>
        </span>
        <button class="btn sm" data-add="${l.id}">+ 하위</button>
        <button class="btn sm" data-edit="${l.id}">수정</button>
        ${l.active ? `<button class="btn sm danger-outline" data-del="${l.id}">삭제</button>` : `<button class="btn sm" data-restore="${l.id}">복원</button>`}
      </li>`).join('') || '<li class="muted">위치가 없습니다.</li>'}</ul>`;

  const form = (l = {}) => `
    <label>이름 *<input name="name" required value="${esc(l.name || '')}" placeholder="예: 냉동고 -20℃, 2칸, 박스 A"></label>
    <label>상위 위치<select name="parent_id">${locationOptions(l.parent_id ?? '', { blank: '(최상위)', scope: eq ? 'all' : 'stock' })}</select></label>
    ${(store.schemaVersion ?? 0) >= EQ_LOC_SCHEMA ? `<label><span>용도 <small class="muted">(장비 전용은 재고 화면에 나오지 않고 재고를 둘 수 없음 · 하위 위치도 함께 바뀜)</small></span><select name="scope">
      <option value="stock" ${(l.scope ?? (eq ? 'equipment' : 'stock')) === 'stock' ? 'selected' : ''}>재고 · 장비 함께 (보관위치)</option>
      <option value="equipment" ${(l.scope ?? (eq ? 'equipment' : 'stock')) === 'equipment' ? 'selected' : ''}>장비 전용 (장비 위치)</option></select></label>` : ''}
    <label><span>종류 <small class="muted">(아이콘 표시 · 이름으로 미리 골라 줍니다)</small></span><select name="kind"><option value="">없음 (상위 위치를 따름)</option>${LOCATION_KINDS.map(([k]) => `<option ${k === (l.kind ?? '') ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></label>
    <div class="grid2">
      <label>정렬 순서<input name="sort_order" type="number" value="${l.sort_order ?? 0}"></label>
      <label>메모<input name="note" value="${esc(l.note || '')}" placeholder="온도, 담당자 등"></label>
    </div>`;
  const save = (title, l) => modal({ title, submitLabel: '저장', body: form(l),
    onOpen: (dlg) => {   // 새 위치: 이름을 치는 동안 종류를 추천 (직접 고른 뒤에는 바꾸지 않음)
      if (l.id) return;
      const f = dlg.querySelector('form'); let picked = false;
      f.elements.kind.addEventListener('change', () => { picked = true; });
      f.elements.name.addEventListener('input', () => { if (!picked) f.elements.kind.value = guessLocationKind(f.elements.name.value); });
    },
    onSubmit: (f, d) => store.api.rpc('save_location', { p: { ...d, id: l.id ?? null, sort_order: Number(d.sort_order || 0) } }) });

  el.onclick = async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const byId = (id) => store.locations.find((x) => x.id === Number(id));
    let done;
    try {
      if (b.dataset.up || b.dataset.down) {
        const l = byId(b.dataset.up || b.dataset.down);
        const sib = siblings(l);
        const i = sib.findIndex((x) => x.id === l.id), j = b.dataset.up ? i - 1 : i + 1;
        if (j < 0 || j >= sib.length) return;
        [sib[i], sib[j]] = [sib[j], sib[i]];
        el.querySelectorAll('.order-btns button').forEach((x) => { x.disabled = true; });
        // 형제 전체를 10 간격으로 다시 번호 매김 (바뀐 것만 저장)
        for (const [k, x] of sib.entries()) {
          const order = (k + 1) * 10;
          if (x.sort_order !== order) {
            await store.api.rpc('save_location', { p: { id: x.id, name: x.name, parent_id: x.parent_id, note: x.note, active: x.active, sort_order: order } });
          }
        }
        done = true;
      } else if (b.dataset.add !== undefined) {
        const parent = b.dataset.add ? Number(b.dataset.add) : null;
        const sib = tree.filter((x) => (x.parent_id ?? null) === parent && mine(x));
        done = await save(eq ? '장비 위치 추가' : '위치 추가', { parent_id: parent, sort_order: sib.length ? Math.max(...sib.map((x) => x.sort_order)) + 10 : 10 });
      }
      else if (b.dataset.edit) done = await save('위치 수정', byId(b.dataset.edit));
      else if (b.dataset.restore) done = await store.api.rpc('save_location', { p: { ...byId(b.dataset.restore), active: true } });
      else if (b.dataset.del) {
        const l = byId(b.dataset.del);
        if (await confirmBox('위치 삭제', `<b>${esc(l.path)}</b> 위치를 삭제할까요?`, { danger: true, label: '삭제' })) {
          const r = await store.api.rpc('delete_location', { p_id: l.id });
          toast(r === 'hidden' ? '기록이 있어 숨김 처리했습니다.' : '삭제했습니다.');
          done = true;
        }
      }
    } catch (err) { toast(err.message, 'error'); }
    if (done !== undefined) locations(el, eq);
  };
  el.querySelector('[data-go-tab]')?.addEventListener('click', (e) => document.querySelector(`.tabs [data-tab=${e.target.dataset.goTab}]`)?.click());
  if (eq) { el.ondragstart = el.ondragend = el.ondragover = el.ondragleave = el.ondrop = null; return; }   // 장비 위치 탭은 끌어 옮기기 없음 (상위 위치는 수정에서 바꿈)

  // 끌어다 놓기: 줄의 위쪽 가장자리 = 그 위에, 아래쪽 가장자리 = 그 아래에(같은 단계), 가운데 = 그 위치의 하위로
  // 맨 위 칸 = 최상위 맨 끝. 하위 위치·재고는 함께 옮겨짐
  let dragId = null;
  const target = (e) => e.target.closest('li[data-id], [data-drop-root]');
  const zone = (e, t) => {
    if (t.dataset.dropRoot !== undefined) return 'in';
    const r = t.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
    return y < 0.3 ? 'before' : y > 0.7 ? 'after' : 'in';
  };
  const canDrop = (t) => {
    if (!t || !dragId) return false;
    if (t.dataset.dropRoot !== undefined) return true;
    return !descendantIds(dragId).has(Number(t.dataset.id));   // 자기 자신·하위로는 불가
  };
  const clear = () => el.querySelectorAll('.drop, .drop-before, .drop-after').forEach((x) => x.classList.remove('drop', 'drop-before', 'drop-after'));
  const cls = { in: 'drop', before: 'drop-before', after: 'drop-after' };
  el.ondragstart = (e) => {
    const li = e.target.closest?.('li[data-id]'); if (!li) return;
    dragId = Number(li.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', li.dataset.id);
    requestAnimationFrame(() => { if (dragId) { li.classList.add('dragging'); el.classList.add('loc-dragging'); } });   // 끌기 시작 직후 화면 변경은 끌기를 취소시킬 수 있어 한 박자 늦춤
  };
  el.ondragend = () => {
    dragId = null; clear();
    el.querySelectorAll('.dragging').forEach((x) => x.classList.remove('dragging'));
    el.classList.remove('loc-dragging');
  };
  el.ondragover = (e) => {
    const t = target(e);
    if (!canDrop(t)) return;
    e.preventDefault(); e.dataTransfer.dropEffect = 'move';
    const c = cls[zone(e, t)];
    if (!t.classList.contains(c)) { clear(); t.classList.add(c); }
  };
  el.ondragleave = (e) => { const t = target(e); if (t && !t.contains(e.relatedTarget)) t.classList.remove('drop', 'drop-before', 'drop-after'); };
  el.ondrop = async (e) => {
    const t = target(e);
    if (!canDrop(t)) return;
    e.preventDefault();
    const z = zone(e, t);
    const l = store.locations.find((x) => x.id === dragId);
    el.ondragend();
    if (!l) return;
    const tl = t.dataset.id ? store.locations.find((x) => x.id === Number(t.dataset.id)) : null;
    const to = z === 'in' ? (tl ? tl.id : null) : (tl.parent_id ?? null);   // 새 상위 위치
    const from = l.parent_id ?? null;
    // 새 상위 아래 형제 순서 (화면 순서), 옮기는 위치를 끼워 넣음
    const sib = tree.filter((x) => (x.parent_id ?? null) === to && x.id !== l.id);
    let at = sib.length;
    if (z !== 'in') at = sib.findIndex((x) => x.id === tl.id) + (z === 'after' ? 1 : 0);
    const next = [...sib.slice(0, at), l, ...sib.slice(at)];
    if (from === to && tree.filter((x) => (x.parent_id ?? null) === to).map((x) => x.id).join() === next.map((x) => x.id).join()) return;   // 그대로
    if (from !== to) {
      const kids = descendantIds(l.id).size - 1;
      const toName = to ? esc(store.locations.find((x) => x.id === to)?.path ?? '') : '최상위';
      const ok = await confirmBox('위치 옮기기',
        `<b>${esc(l.path)}</b> 를 <b>${toName}</b>${to ? ' 아래' : ''}로 옮길까요?<br><br>` +
        `${kids ? `하위 위치 ${kids}개와 ` : ''}그 안의 재고가 모두 함께 옮겨집니다. 지난 입출고 기록은 그대로 남습니다.`, { label: '옮기기' });
      if (!ok) return;
    }
    try {
      // 옮기는 위치를 먼저 저장(상위 변경), 그다음 형제 순서를 10 간격으로 다시 매김 (바뀐 것만)
      const order = (x) => (next.indexOf(x) + 1) * 10;
      await store.api.rpc('save_location', { p: { id: l.id, name: l.name, parent_id: to, note: l.note, active: l.active, sort_order: order(l) } });
      for (const x of next) {
        if (x !== l && x.sort_order !== order(x)) {
          await store.api.rpc('save_location', { p: { id: x.id, name: x.name, parent_id: x.parent_id, note: x.note, active: x.active, sort_order: order(x) } });
        }
      }
      if (from !== to) toast('옮겼습니다.');
    } catch (err) { toast(err.message, 'error'); }
    locations(el, eq);
  };
}

// ---------- 분류 (대분류 + 선택 세부분류) ----------
async function categories(el) {
  await refreshBootstrap();
  const cats = store.categories;
  const row = (kind, item, i, list, cat) => `
    <li class="${item.active ? '' : 'inactive'} ${kind === 'sub' ? 'sub' : ''}" data-kind="${kind}" data-key="${kind === 'cat' ? esc(item.name) : item.id}" ${cat ? `data-cat="${esc(cat)}"` : ''}>
      <span class="grow">${kind === 'sub' ? '└ ' : ''}<b>${esc(item.name)}</b>
        <span class="muted small">제품 ${item.product_count}개</span> ${item.active ? '' : '<span class="badge gray">숨김</span>'}</span>
      <span class="order-btns">
        <button class="btn sm icon" data-act="up" ${i === 0 ? 'disabled' : ''} aria-label="위로">↑</button>
        <button class="btn sm icon" data-act="down" ${i === list.length - 1 ? 'disabled' : ''} aria-label="아래로">↓</button>
      </span>
      ${kind === 'cat' ? '<button class="btn sm" data-act="add-sub">+ 세부분류</button>' : ''}
      <button class="btn sm" data-act="rename">이름 변경</button>
      ${item.active ? '<button class="btn sm danger-outline" data-act="delete">삭제</button>' : '<button class="btn sm" data-act="restore">복원</button>'}
    </li>`;
  el.innerHTML = `
    <div class="row-between"><h3>분류</h3><button class="btn primary" data-act="add-cat">+ 대분류 추가</button></div>
    <p class="hint">제품은 <b>대분류(필수)</b>와 <b>세부분류(선택)</b>를 가집니다. 세부분류는 필요할 때만 쓰고 평소에는 비워 두면 됩니다.
      이름을 바꾸면 기존 제품에도 자동 반영됩니다. 사용 중인 분류는 삭제 대신 숨김 처리됩니다(기존 제품은 유지, 새 등록 목록에서만 빠짐). 모든 변경은 기록에 남습니다.</p>
    <ul class="loc-admin">${cats.map((c, i) => row('cat', c, i, cats) + c.subs.map((s, j) => row('sub', s, j, c.subs, c.name)).join('')).join('')}</ul>`;

  const ask = (title, value = '') => modal({ title, submitLabel: '저장',
    body: `<label>이름 *<input name="name" required maxlength="40" value="${esc(value)}"></label>`, onSubmit: (f, d) => d.name.trim() });

  el.onclick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const li = b.closest('li');
    const kind = li?.dataset.kind, key = li?.dataset.key, cat = li?.dataset.cat;
    const item = kind === 'cat' ? cats.find((c) => c.name === key) : kind === 'sub' ? cats.find((c) => c.name === cat).subs.find((s) => String(s.id) === key) : null;
    let done = false;
    try {
      const act = b.dataset.act;
      if (act === 'add-cat') {
        const name = await ask('대분류 추가'); if (name) { await store.api.rpc('save_category', { p: { name } }); done = true; }
      } else if (act === 'add-sub') {
        const name = await ask(`세부분류 추가 · ${key}`); if (name) { await store.api.rpc('save_subcategory', { p: { category: key, name } }); done = true; }
      } else if (act === 'rename') {
        const name = await ask('이름 변경', item.name);
        if (name && name !== item.name) {
          if (kind === 'cat') await store.api.rpc('save_category', { p: { old_name: item.name, name } });
          else await store.api.rpc('save_subcategory', { p: { id: item.id, name } });
          toast('이름을 바꿨습니다. 기존 제품에도 반영됩니다.'); done = true;
        }
      } else if (act === 'restore') {
        if (kind === 'cat') await store.api.rpc('save_category', { p: { old_name: item.name, name: item.name, active: true } });
        else await store.api.rpc('save_subcategory', { p: { id: item.id, name: item.name, active: true } });
        done = true;
      } else if (act === 'delete') {
        const label = kind === 'cat' ? item.name : `${cat} > ${item.name}`;
        if (await confirmBox('분류 삭제', `<b>${esc(label)}</b>을(를) 삭제할까요?<br><span class="muted small">사용 중인 제품이 있으면 숨김 처리됩니다.</span>`, { danger: true, label: '삭제' })) {
          const r = kind === 'cat' ? await store.api.rpc('delete_category', { p_name: item.name }) : await store.api.rpc('delete_subcategory', { p_id: item.id });
          toast(r === 'hidden' ? '사용 중이라 숨김 처리했습니다.' : '삭제했습니다.'); done = true;
        }
      } else if (act === 'up' || act === 'down') {
        const list = kind === 'cat' ? [...cats] : [...cats.find((c) => c.name === cat).subs];
        const i = list.indexOf(item), j = act === 'up' ? i - 1 : i + 1;
        [list[i], list[j]] = [list[j], list[i]];
        el.querySelectorAll('.order-btns button').forEach((x) => { x.disabled = true; });
        for (const [k, x] of list.entries()) {
          const order = (k + 1) * 10;
          if (x.sort_order === order) continue;
          if (kind === 'cat') await store.api.rpc('save_category', { p: { old_name: x.name, name: x.name, sort_order: order } });
          else await store.api.rpc('save_subcategory', { p: { id: x.id, name: x.name, sort_order: order } });
        }
        done = true;
      }
    } catch (err) { toast(err.message, 'error'); }
    if (done) categories(el);
  };
}

async function settings(el) {
  el.innerHTML = `
    <h3>설정</h3>
    <form class="form narrow" id="set-form">
      <label>유효기간 임박 경고 기준 (일)<input name="warn" type="number" min="1" max="730" value="${esc(store.settings.expiry_warn_days ?? 30)}" required></label>
      <div class="form-actions"><button class="btn primary">저장</button></div>
    </form>
    <h3 style="margin-top:28px">장부 대조</h3>
    <p class="hint">모든 입출고 기록을 처음부터 다시 합산해 현재 재고와 일치하는지 검사합니다. 정상이라면 항상 '일치'가 나와야 합니다.</p>
    <button class="btn" id="ledger-btn">장부 대조 실행</button>
    <div id="ledger-out" style="margin-top:10px"></div>`;
  $('#ledger-btn').addEventListener('click', async () => {
    const out = $('#ledger-out');
    out.innerHTML = '<div class="loading"><span class="spinner"></span>검사 중…</div>';
    try {
      const r = await store.api.rpc('ledger_check');
      out.innerHTML = r.ok
        ? `<p class="ok-box">✔ 일치 — ${r.checked}개 재고 위치 모두 기록 합계와 같습니다.</p>`
        : `<p class="form-error">불일치 ${r.mismatches.length}건</p><ul class="list small">${r.mismatches.map((m) => `<li>재고단위 #${m.lot_id} · ${esc(m.location ?? '-')} · 기록 합계 ${m.ledger_qty} / 현재 ${m.stock_qty}</li>`).join('')}</ul>`;
    } catch (err) { out.innerHTML = `<p class="form-error">${esc(err.message)}</p>`; }
  });
  $('#set-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await store.api.rpc('set_setting', { p_key: 'expiry_warn_days', p_value: Number(e.target.warn.value) });
      await refreshBootstrap(); refreshAlertBadge();
      toast('저장했습니다.');
    } catch (err) { toast(err.message, 'error'); }
  });
}

// 시스템: 사이트·DB 버전과 DB 갱신(schema.sql 다시 실행) 방법. 외부 PC 에서도 이 화면만으로 갱신할 수 있게 함
async function system(el) {
  let latest = null;
  try { const r = await fetch('version.json', { cache: 'no-store' }); if (r.ok) latest = await r.json(); } catch { /* 연결 없음 */ }
  const db = store.schemaVersion ?? 0;
  const siteOk = !latest || latest.app === APP_VERSION, dbOk = isDemo || db === SCHEMA_VERSION;
  let ref = '';
  try { ref = new URL(CONFIG.SUPABASE_URL).hostname.split('.')[0]; } catch { /* 체험 모드 */ }
  el.innerHTML = `
    <h3>버전</h3>
    <table class="table compact"><tbody>
      <tr><th>사이트</th><td>${esc(APP_VERSION)} ${siteOk ? '<span class="badge green">최신</span>' : '<span class="badge orange">새 버전 있음 — 화면 위의 "새 버전으로 새로고침"을 누르세요</span>'}</td></tr>
      <tr><th>DB</th><td>버전 ${db} <span class="muted">(사이트가 필요로 하는 버전 ${SCHEMA_VERSION})</span>
        ${isDemo ? '<span class="badge gray">체험 모드: 자동 갱신</span>' : dbOk ? '<span class="badge green">일치</span>' : db < SCHEMA_VERSION ? '<span class="badge orange">갱신 필요</span>' : '<span class="badge gray">DB가 더 최신 — 사이트를 새로고침하세요</span>'}</td></tr>
    </tbody></table>
    <p class="hint">문서: <a href="admin-guide.html" target="_blank" rel="noopener">관리자 매뉴얼</a> (정기 점검 · DB 갱신 · 백업 확인 · 문제 해결) · <a href="overview.html" target="_blank" rel="noopener">구조 · 보안 안내</a> (비개발자용 모식도)</p>
    <h3 style="margin-top:28px">DB 갱신 (schema.sql 다시 실행)</h3>
    <p class="hint">사이트에 새 기능이 올라온 뒤 화면 위에 "DB 갱신이 필요합니다"가 뜨면 아래 순서로 합니다. 여러 번 실행해도 자료는 그대로 유지됩니다.</p>
    <ol class="steps">
      <li><button class="btn" id="sys-copy">schema.sql 전체 복사</button> <a href="supabase/schema.sql" target="_blank" rel="noopener" class="small">새 탭으로 열기</a></li>
      <li>${ref ? `<a class="btn" href="https://supabase.com/dashboard/project/${esc(ref)}/sql/new" target="_blank" rel="noopener">Supabase SQL Editor 열기</a>` : 'Supabase 대시보드의 SQL Editor'}
        에 회사 Supabase 계정으로 들어가 붙여 넣고 <b>Run</b>. "Success. No rows returned"가 나오면 끝입니다.</li>
      <li><button class="btn" id="sys-recheck">다시 확인</button> 을 눌러 DB 버전이 "일치"로 바뀌는지 봅니다.</li>
    </ol>`;
  $('#sys-copy').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const sql = await (await fetch('supabase/schema.sql', { cache: 'no-store' })).text();
      await navigator.clipboard.writeText(sql);
      toast(`schema.sql 을 복사했습니다 (${sql.split('\n').length.toLocaleString('ko-KR')}줄). SQL Editor 에 붙여 넣으세요.`);
    } catch {
      toast('자동 복사가 막혀 있습니다. "새 탭으로 열기"에서 전체 선택(Ctrl+A) 후 복사하세요.', 'error');
    } finally { e.target.disabled = false; }
  });
  $('#sys-recheck').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try { await refreshBootstrap(); await system(el); toast(isDemo || store.schemaVersion === SCHEMA_VERSION ? 'DB 버전이 일치합니다.' : `아직 DB 버전 ${store.schemaVersion} 입니다. schema.sql 전체를 실행했는지 확인하세요.`, isDemo || store.schemaVersion === SCHEMA_VERSION ? 'ok' : 'error'); }
    catch (err) { toast(err.message, 'error'); e.target.disabled = false; }
  });
}

// 제품 정리: 같은 제품이 둘로 등록된 것을 하나로 합침 (중복 의심 묶음 · 직접 골라 합치기 · 합치기 기록/되돌리기)
const MERGE_KIND = { name: '회사 · 제품명이 같음', cat: 'Cat#가 같고 회사 표기가 다름' };
const prodLine = (p) => `<b>${esc(p.name)}</b> <span class="muted">${esc(p.company)} · ${isAutoCat(p.cat_no) ? 'Cat# 없음' : `Cat# ${esc(p.cat_no)}`} · 단위 ${esc(p.unit)}</span>`;

// 합치기 확인 창: froms(합칠 제품들) → keep(남길 제품). 단위가 다르면 "1 box = 몇 pkg"를 받음
async function openMerge(froms, keep, orders) {
  const openOrders = (id) => orders.filter((o) => o.product_id === id && ['요청', '주문중'].includes(o.status)).length;
  const diff = (p) => p.unit.toLowerCase() !== keep.unit.toLowerCase();
  const done = [];
  const ok = await modal({
    title: '제품 합치기', submitLabel: `${froms.length > 1 ? `${froms.length}개 제품 ` : ''}합치기`, wide: true,
    body: `
      <div class="summary"><span class="badge green">남길 제품</span> ${prodLine(keep)}<br>
        <span class="muted small">총 재고 ${fmtQty(keep.total)} ${esc(keep.unit)} · 재고 ${keep.lot_count}줄${keep.min_stock > 0 ? ` · 최소재고 ${fmtQty(keep.min_stock)}` : ''}</span></div>
      ${froms.map((p) => `<div class="merge-item">
        <div><span class="badge orange">합칠 제품</span> ${prodLine(p)}</div>
        <div class="muted small">옮겨질 것: 재고 ${p.lot_count}줄 (총 ${fmtQty(p.total)} ${esc(p.unit)})${openOrders(p.id) ? ` · 진행 중인 주문 ${openOrders(p.id)}건` : ''}${p.gtin && !keep.gtin ? ' · 바코드' : ''}
          ${p.min_stock > 0 ? `<br>이 제품의 최소재고(${fmtQty(p.min_stock)} ${esc(p.unit)})는 옮겨지지 않습니다. 필요하면 남길 제품의 최소재고를 고치세요.` : ''}</div>
        ${diff(p) ? `<label class="inline unit-rel">단위가 다릅니다: 1 <b>${esc(keep.unit)}</b> = <input type="number" name="f${p.id}" min="1" step="any" required aria-label="개수"> <b>${esc(p.unit)}</b></label>
          <div class="muted small">합칠 제품의 재고는 수량 그대로 ${esc(p.unit)} 단위로 남고, 총 재고는 ${esc(keep.unit)} 기준으로 환산됩니다. 합칠 제품의 단위(${esc(p.unit)})가 더 큰 포장이면 취소하고 남길 제품을 바꾸세요.
            ${openOrders(p.id) ? '<br><b class="low">진행 중인 주문이 있어 합칠 수 없습니다. 주문을 먼저 입고·마감·취소하세요.</b>' : ''}</div>` : ''}
      </div>`).join('')}
      <ul class="list small muted">
        <li>합칠 제품의 재고와 주문이 남길 제품으로 옮겨지고, 합칠 제품은 목록에서 숨겨집니다. Lot · 유효기간 · 위치 · 수량은 그대로입니다.</li>
        <li>제품명 · 회사 · Cat# · 단위 · 최소재고는 남길 제품의 값을 씁니다. 예전 회사 · Cat#로 다시 입고하거나 엑셀에 적어도 남길 제품으로 들어갑니다.</li>
        <li>입출고 기록은 고치지 않습니다. 잘못 합쳤으면 아래 <b>합치기 기록</b>에서 되돌릴 수 있습니다.</li>
      </ul>`,
    onSubmit: async (f) => {
      for (const p of froms) {
        if (done.includes(p.id)) continue;
        try {
          await store.api.rpc('merge_products', { p_from: p.id, p_into: keep.id, p_factor: diff(p) ? Number(f.elements[`f${p.id}`].value) : null });
          done.push(p.id);
        } catch (err) { throw new Error(`${done.length ? `${done.length}개는 합쳤고, ` : ''}"${p.name}"에서 멈췄습니다: ${err.message}`); }
      }
      return true;
    },
  });
  if (ok) toast(`${froms.length}개 제품을 "${keep.name}"에 합쳤습니다.`);
  return !!ok || done.length > 0;
}

async function merge(el) {
  const [cands, products, merges, orders] = await Promise.all([
    store.api.rpc('merge_candidates'), store.api.rpc('list_products'), store.api.rpc('list_merges'), store.api.rpc('list_orders')]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const seen = new Set();   // 같은 묶음이 두 기준에 모두 걸리면 한 번만
  const groups = cands.filter((g) => { const k = g.ids.join(','); if (seen.has(k)) return false; seen.add(k); return true; })
    .map((g) => ({ ...g, items: g.ids.map((id) => byId.get(id)).filter(Boolean) })).filter((g) => g.items.length > 1);
  const open = groups.filter((g) => !g.dismissed), hidden = groups.filter((g) => g.dismissed);
  // 남길 제품 기본값: 진짜 Cat# 가 있는 쪽, 그중 재고 줄이 많은 쪽
  const keepDefault = (items) => [...items].sort((a, b) => isAutoCat(a.cat_no) - isAutoCat(b.cat_no) || b.lot_count - a.lot_count || a.id - b.id)[0].id;
  const usable = products.filter((p) => p.active && !p.merged_into);

  el.innerHTML = `
    <h3>중복 의심 제품 ${open.length ? `<span class="badge orange">${open.length}묶음</span>` : ''}</h3>
    <p class="hint">같은 제품이 둘로 등록된 것으로 보이는 묶음입니다. <b>남길 제품</b>을 고르고 <b>합치기</b>를 누르면, 나머지의 재고와 주문이 남길 제품으로 옮겨집니다.
      이름만 같고 실제로는 다른 제품(용량 차이 등)이면 <b>같은 제품 아님</b>으로 목록에서 내리세요.</p>
    ${open.length ? open.map((g, i) => {
      const keep = keepDefault(g.items);
      return `<div class="merge-group" data-g="${i}">
        <div class="row-between"><span class="badge blue">${MERGE_KIND[g.kind]}</span>
          <div class="row"><button class="btn sm primary" data-act="merge">합치기</button><button class="btn sm" data-act="notsame">같은 제품 아님</button></div></div>
        <div class="table-wrap"><table class="table compact">
          <thead><tr><th>남길 제품</th><th>합칠 제품</th><th>제품명</th><th>회사</th><th>Cat#</th><th>단위</th><th class="num">총 재고</th><th class="num">재고 줄</th></tr></thead>
          <tbody>${g.items.map((p) => `<tr>
            <td><input type="radio" name="keep${i}" value="${p.id}" ${p.id === keep ? 'checked' : ''} aria-label="남길 제품"></td>
            <td><input type="checkbox" name="from" value="${p.id}" ${p.id === keep ? 'disabled' : g.items.length === 2 ? 'checked' : ''} aria-label="합칠 제품"></td>
            <td><b>${esc(p.name)}</b></td><td>${esc(p.company)}</td><td>${isAutoCat(p.cat_no) ? '<span class="muted">없음</span>' : esc(p.cat_no)}</td><td>${esc(p.unit)}</td>
            <td class="num">${fmtQty(p.total)}</td><td class="num">${p.lot_count}</td></tr>`).join('')}</tbody>
        </table></div>
        ${g.items.length > 2 ? '<div class="muted small">셋 이상인 묶음은 합칠 제품을 직접 체크하세요.</div>' : ''}
      </div>`;
    }).join('') : '<p class="ok-box">✔ 중복으로 보이는 제품이 없습니다.</p>'}
    ${hidden.length ? `<details class="audit-box"><summary>"같은 제품 아님"으로 표시한 묶음 ${hidden.length}개</summary>
      <ul class="list small">${hidden.map((g, i) => `<li>${g.items.map((p) => `${esc(p.name)} (${esc(p.company)} · ${esc(p.cat_no)})`).join(' / ')}
        <button class="btn xs" data-restore="${i}">다시 표시</button></li>`).join('')}</ul></details>` : ''}

    <h3 style="margin-top:28px">직접 골라 합치기</h3>
    <p class="hint">이름이 조금 다르게 등록된 같은 제품처럼, 위 목록에 나오지 않는 두 제품을 합칩니다.</p>
    <div class="grid2">
      <label><span>합칠 제품 <small class="muted">(숨겨짐)</small></span><input id="mg-from" placeholder="제품명, 회사, Cat# 검색"></label>
      <label>남길 제품<input id="mg-into" placeholder="제품명, 회사, Cat# 검색"></label>
    </div>
    <div class="form-actions start"><button class="btn primary" id="mg-go">합치기</button></div>

    <h3 style="margin-top:28px">합치기 기록</h3>
    ${merges.length ? `<div class="table-wrap"><table class="table compact">
      <thead><tr><th>일시</th><th>합친 제품 → 남긴 제품</th><th>옮긴 것</th><th>한 사람</th><th></th></tr></thead>
      <tbody>${merges.map((m) => `<tr class="${m.undone_at ? 'inactive' : ''}">
        <td class="small">${fmtDateTime(m.created_at)}</td>
        <td>${esc(m.from.name)} <span class="muted small">(${esc(m.from.company)} · ${esc(m.from.cat_no)})</span> → <b>${esc(m.into.name)}</b> <span class="muted small">(${esc(m.into.company)} · ${esc(m.into.cat_no)})</span>
          ${Number(m.factor) !== 1 ? `<div class="muted small">1 ${esc(m.into.unit)} = ${fmtQty(m.factor)} ${esc(m.from.unit)}</div>` : ''}</td>
        <td class="small">재고 ${m.lots}줄${m.orders ? ` · 주문 ${m.orders}건` : ''}</td><td class="small">${esc(m.user_name || '')}</td>
        <td>${m.undone_at ? `<span class="muted small">되돌림 · ${fmtDateTime(m.undone_at)} ${esc(m.undone_by || '')}</span>` : `<button class="btn sm" data-undo="${m.id}">되돌리기</button>`}</td></tr>`).join('')}</tbody>
    </table></div>` : '<p class="muted">아직 합친 제품이 없습니다.</p>'}`;

  const again = () => merge(el);
  // 묶음: 남길 제품을 바꾸면 합칠 제품 체크를 맞춤
  el.querySelectorAll('.merge-group').forEach((box) => {
    const g = open[Number(box.dataset.g)];
    box.addEventListener('change', (e) => {
      if (e.target.type !== 'radio') return;
      box.querySelectorAll('input[name=from]').forEach((c) => {
        const isKeep = c.value === e.target.value;
        c.disabled = isKeep;
        if (isKeep) c.checked = false; else if (g.items.length === 2) c.checked = true;
      });
    });
    box.addEventListener('click', async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act; if (!act) return;
      try {
        if (act === 'notsame') {
          if (!await confirmBox('같은 제품 아님', `이 ${g.items.length}개 제품을 서로 다른 제품으로 표시하고 목록에서 내립니다. 나중에 아래 "같은 제품 아님으로 표시한 묶음"에서 다시 표시할 수 있습니다.`, { label: '목록에서 내리기' })) return;
          await store.api.rpc('mark_not_same', { p_ids: g.ids });
          return again();
        }
        const keep = byId.get(Number(box.querySelector('input[type=radio]:checked')?.value));
        const froms = [...box.querySelectorAll('input[name=from]:checked')].map((c) => byId.get(Number(c.value)));
        if (!keep || !froms.length) { toast('남길 제품과 합칠 제품을 고르세요.', 'error'); return; }
        if (await openMerge(froms, keep, orders)) again();
      } catch (err) { toast(err.message, 'error'); }
    });
  });
  el.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
    try { await store.api.rpc('mark_not_same', { p_ids: hidden[Number(b.dataset.restore)].ids, p_undo: true }); again(); } catch (err) { toast(err.message, 'error'); }
  }));

  // 직접 고르기
  let from = null, into = null;
  const pkFrom = attachProductPicker($('#mg-from'), { getProducts: () => usable.filter((p) => p.id !== into?.id), onSelect: (p) => { from = p; } });
  attachProductPicker($('#mg-into'), { getProducts: () => usable.filter((p) => p.id !== from?.id), onSelect: (p) => { into = p; } });
  const preset = byId.get(Number(hashParam('p')));   // 제품 상세의 "합치기"에서 옴
  if (preset && preset.active && !preset.merged_into) { from = preset; pkFrom.set(preset); $('#mg-into').focus(); }
  $('#mg-go').addEventListener('click', async () => {
    if (!from || !into) { toast('합칠 제품과 남길 제품을 목록에서 고르세요.', 'error'); return; }
    try { if (await openMerge([from], into, orders)) again(); } catch (err) { toast(err.message, 'error'); }
  });

  el.querySelectorAll('[data-undo]').forEach((b) => b.addEventListener('click', async () => {
    const m = merges.find((x) => x.id === Number(b.dataset.undo));
    if (!await confirmBox('합치기 되돌리기', `<b>${esc(m.from.name)}</b> (${esc(m.from.company)} · ${esc(m.from.cat_no)})을(를) <b>${esc(m.into.name)}</b>에서 다시 분리합니다.<br>
      · 그때 옮긴 재고 ${m.lots}줄${m.orders ? `과 주문 ${m.orders}건` : ''}이 원래 제품으로 돌아갑니다.<br>
      · 합친 뒤 그 재고에서 한 입출고는 재고와 함께 따라갑니다. 합친 뒤 남긴 제품에 새로 들어온 재고는 남긴 제품에 남습니다.`, { label: '되돌리기' })) return;
    try { await store.api.rpc('unmerge_products', { p_id: m.id }); toast('합치기를 되돌렸습니다.'); again(); } catch (err) { toast(err.message, 'error'); }
  }));
}
