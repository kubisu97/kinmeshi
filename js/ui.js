/* 筋メシ - UI部品（シート・トースト・アイコン） */
'use strict';

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* ボトムシート（モーダル） */
function sheet(title, bodyHtml, { onClose } = {}) {
  closeSheet();
  const root = document.getElementById('modal-root');
  root.innerHTML = `
    <div class="overlay" id="overlay">
      <div class="sheet" role="dialog" aria-label="${esc(title)}">
        <div class="sheet-grabber" aria-hidden="true"></div>
        <div class="sheet-head">
          <div class="sheet-title">${esc(title)}</div>
          <button class="icon-btn round" id="sheet-close" aria-label="閉じる">${ICONS.xmark}</button>
        </div>
        <div class="sheet-body" id="sheet-body">${bodyHtml}</div>
      </div>
    </div>`;
  const overlay = root.querySelector('#overlay');
  requestAnimationFrame(() => overlay.classList.add('show'));
  const close = () => { closeSheet(); if (onClose) onClose(); };
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  root.querySelector('#sheet-close').addEventListener('click', close);
  return root.querySelector('#sheet-body');
}
function closeSheet() {
  const root = document.getElementById('modal-root');
  root.innerHTML = '';
}

function toast(msg, ms = 2200, { soft = false } = {}) {
  const t = document.getElementById('toast');
  // soft: 「取り消す」ボタンが出ている間は割り込まない（押したいボタンが消えないように）
  if (soft && t.classList.contains('has-action') && t.classList.contains('show')) return;
  t.textContent = msg;
  t.classList.remove('has-action');
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), ms);
}

/* 「取り消す」ボタンつきの通知（1タップ記録の押し間違えをすぐ戻せるように） */
function toastUndo(msg, onUndo, ms = 5000) {
  const t = document.getElementById('toast');
  t.textContent = '';
  const label = document.createElement('span');
  label.className = 'toast-msg';
  label.textContent = msg;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-undo';
  btn.textContent = '取り消す';
  btn.addEventListener('click', () => {
    clearTimeout(t._t);
    t.classList.remove('show');
    onUndo();
  }, { once: true });
  t.append(label, btn);
  t.classList.add('show', 'has-action');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), ms);
}

/* テキストのファイルを保存する。iPhoneでは共有シート（「"ファイル"に保存」など）を出す
   ※ホーム画面に追加したアプリではダウンロードが効かないことがあるため */
async function saveTextFile(filename, text, mime = 'text/csv') {
  const blob = new Blob(['\ufeff' + text], { type: `${mime};charset=utf-8` }); // BOM付き＝Excelで文字化けしない
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (ios && navigator.canShare) {
    try {
      const file = new File([blob], filename, { type: mime });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancel';
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return 'downloaded';
}

/* ドラッグで並べ替え：.ro-row の .ro-handle をつかんで上下に動かす。離したら onMove(from, to) */
function makeSortable(list, onMove) {
  list.addEventListener('pointerdown', (ev) => {
    const handle = ev.target.closest('.ro-handle');
    if (!handle || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    const rows = [...list.querySelectorAll('.ro-row')];
    const row = handle.closest('.ro-row');
    const from = rows.indexOf(row);
    if (from < 0 || rows.length < 2) return;
    ev.preventDefault();
    try { handle.setPointerCapture(ev.pointerId); } catch (e) { /* noop */ }
    const tops = rows.map(r => r.getBoundingClientRect().top);
    const step = (tops[1] - tops[0]) || row.getBoundingClientRect().height;
    const startY = ev.clientY;
    let to = from;
    row.classList.add('dragging');
    const onPointerMove = (e) => {
      if (e.pointerId !== ev.pointerId) return;
      const dy = e.clientY - startY;
      const lo = -from * step - step / 2, hi = (rows.length - 1 - from) * step + step / 2;
      row.style.transform = `translateY(${Math.max(lo, Math.min(hi, dy))}px)`;
      to = Math.max(0, Math.min(rows.length - 1, from + Math.round(dy / step)));
      rows.forEach((r, i) => {
        if (r === row) return;
        const shift = (from < to && i > from && i <= to) ? -step : (from > to && i >= to && i < from) ? step : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const finish = (commit) => (e) => {
      if (e.pointerId !== ev.pointerId) return;
      handle.removeEventListener('pointermove', onPointerMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onCancel);
      rows.forEach(r => { r.style.transform = ''; });
      row.classList.remove('dragging');
      if (commit && to !== from) onMove(from, to);
    };
    const onUp = finish(true), onCancel = finish(false);
    handle.addEventListener('pointermove', onPointerMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onCancel);
  });
}

function confirmDlg(msg, okLabel = '削除する') {
  return new Promise(resolve => {
    const body = sheet('確認', `
      <p class="confirm-msg">${esc(msg)}</p>
      <div class="btn-row">
        <button class="btn ghost" id="cf-no">キャンセル</button>
        <button class="btn danger" id="cf-yes">${esc(okLabel)}</button>
      </div>`, { onClose: () => resolve(false) });
    body.querySelector('#cf-no').addEventListener('click', () => { closeSheet(); resolve(false); });
    body.querySelector('#cf-yes').addEventListener('click', () => { closeSheet(); resolve(true); });
  });
}

/* 日付ナビ（‹ 8/10(月) ›） */
function dateNavHtml(dateStr, idPrefix) {
  const isToday = dateStr === todayStr();
  return `
  <div class="date-nav">
    <button class="icon-btn" id="${idPrefix}-prev" aria-label="前の日">‹</button>
    <button class="date-nav-label" id="${idPrefix}-today">${isToday ? '今日 ' : ''}${fmtDateJa(dateStr)}</button>
    <button class="icon-btn" id="${idPrefix}-next" aria-label="次の日" ${isToday ? 'disabled' : ''}>›</button>
  </div>`;
}
function wireDateNav(el, idPrefix, get, set) {
  el.querySelector(`#${idPrefix}-prev`).addEventListener('click', () => { set(addDays(get(), -1)); });
  const next = el.querySelector(`#${idPrefix}-next`);
  if (next) next.addEventListener('click', () => { if (get() < todayStr()) set(addDays(get(), 1)); });
  el.querySelector(`#${idPrefix}-today`).addEventListener('click', () => { set(todayStr()); });
}

/* タブアイコン */
const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/></svg>',
  workout: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12h3M19 12h3"/><rect x="5" y="8" width="3" height="8" rx="1"/><rect x="16" y="8" width="3" height="8" rx="1"/><path d="M8 12h8"/></svg>',
  meals: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/><path d="M8 15h.01M12 15h.01M16 15h.01"/></svg>',
  advisor: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8z"/><path d="M8.5 11.5h.01M12 11.5h.01M15.5 11.5h.01"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19h16"/><path d="M7 15l4-4 3 3 5-6"/><path d="M15 8h4v4"/></svg>',
  xmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M7 7l10 10M17 7L7 17"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r=".6" fill="currentColor"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  pen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/></svg>',
};

/* 提案カード */
function suggestionCardsHtml(sugs) {
  if (!sugs.length) return '';
  return sugs.map(s => `
    <div class="card sug-card" ${s.action ? `data-sug-action="${esc(s.action.type)}"` : ''}>
      <div class="sug-icon">${s.icon}</div>
      <div class="sug-text">
        <div class="sug-title">${esc(s.title)}</div>
        <div class="sug-body">${esc(s.body)}</div>
      </div>
    </div>`).join('');
}
function wireSuggestionCards(el) {
  el.querySelectorAll('[data-sug-action]').forEach(c => {
    c.addEventListener('click', () => {
      const a = c.dataset.sugAction;
      if (a === 'goWorkout') switchTab('workout');
    });
  });
}
