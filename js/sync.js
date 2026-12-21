/* 筋メシ - LINEトレーナー（Google Apps Script）との同期
   - 送る: 筋トレの記録・プロフィール・使える種目の一覧（この端末が正）
   - 受け取る: 食事・体重・トレーナーのメニュー（トレーナー側が正。LINEで送ったものが入る） */
'use strict';

const SYNC_WINDOW_DAYS = 35;      // ふだん送り直す期間
const SYNC_FIRST_DAYS = 180;      // 初回だけ送る期間（これまでの経過をトレーナーに渡す）
const SYNC_DEBOUNCE_MS = 8000;    // 記録を変えてから送るまでの待ち
const SYNC_MIN_GAP_MS = 60000;    // アプリに戻ったときの取り直しは最短1分あける
const SYNC_TIMEOUT_MS = 30000;

const Sync = { busy: false, again: false, timer: null, internal: false, lastErr: '', lastTry: 0 };

/* 通っているジム → 使える種目の絞り込み */
const TRAINER_GYMS = { lifefit: 'LifeFit（全店）', l: GYMS.l, n: GYMS.n, k: GYMS.k, h: GYMS.h, all: 'すべての種目' };

function trainerCfg() {
  if (!state.settings.trainer) state.settings.trainer = { url: '', token: '', gym: 'lifefit' };
  return state.settings.trainer;
}
function trainerLinked() { const t = trainerCfg(); return !!(t.url && t.token); }
function remoteData() {
  if (!state.remote) state.remote = { meals: {}, weights: [], plans: {}, syncedAt: 0, fullPushed: false, lineLinked: false };
  return state.remote;
}

/* 接続コード（KM1.xxxxx）を URL とトークンに戻す。送り先は Google Apps Script に限る */
function parseConnectCode(code) {
  const m = /KM1\.([A-Za-z0-9_\-=]+)/.exec(String(code || ''));
  if (!m) return null;
  try {
    const o = JSON.parse(atob(m[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (!o || typeof o.u !== 'string' || typeof o.t !== 'string' || !o.t) return null;
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(o.u)) return null;
    return { url: o.u, token: o.t };
  } catch (e) { return null; }
}

function trainerCatalog() {
  const gym = trainerCfg().gym || 'lifefit';
  const usable = (e) => {
    if (gym === 'all' || !Array.isArray(e.gyms)) return true; // 自分で足した種目はいつでも使える
    if (gym === 'lifefit') return e.gyms.some(g => g === 'l' || g === 'n' || g === 'k');
    return e.gyms.includes(gym);
  };
  return allExercises().filter(usable).map(e => ({ id: e.id, name: e.name, muscle: e.muscle, unit: e.unit }));
}

function buildSyncPayload() {
  const cfg = trainerCfg();
  const today = todayStr();
  const from = addDays(today, -(remoteData().fullPushed ? SYNC_WINDOW_DAYS : SYNC_FIRST_DAYS));
  const days = {};
  for (const d of Object.keys(state.workouts)) {
    if (d < from) continue;
    const w = state.workouts[d] || {};
    const entries = (w.entries || []).map(e => {
      const ex = exById(e.exId);
      if (!ex) return null;
      return { exId: ex.id, name: ex.name, muscle: ex.muscle, unit: ex.unit, sets: (e.sets || []).map(s => ({ w: s.w ?? null, r: s.r ?? null, done: !!s.done })) };
    }).filter(Boolean);
    if (entries.length || w.memo) days[d] = { entries, memo: w.memo || '' };
  }
  const s = state.settings;
  return {
    v: 1, action: 'sync', token: cfg.token, today,
    profile: {
      goal: s.profile.goal, weight: s.profile.weight, targets: s.targets, activity: s.activity,
      gym: TRAINER_GYMS[cfg.gym] || TRAINER_GYMS.lifefit,
      body: typeof inbodyInsightText === 'function' ? inbodyInsightText() : '',
    },
    catalog: trainerCatalog(),
    workouts: { from, days },
  };
}

/* 受け取ったデータを取り込む。中身が変わったら true */
function applyRemote(data) {
  const r = remoteData();
  const before = JSON.stringify([r.meals, r.weights, r.plans, r.lineLinked]);
  r.meals = data.meals && typeof data.meals === 'object' ? data.meals : {};
  r.weights = Array.isArray(data.weights) ? data.weights : [];
  r.plans = data.plans && typeof data.plans === 'object' ? data.plans : {};
  r.lineLinked = !!data.lineLinked;
  r.syncedAt = Date.now();
  r.fullPushed = true;
  // すでに「このメニューで始める」を押した日のメニューがLINEで変わっていたら、まだ手をつけていない種目だけ入れ替える
  let reapplied = false;
  const today = todayStr();
  const w = state.workouts[today];
  const plan = r.plans[today];
  if (w && w.planAt && plan && plan.updatedAt && plan.updatedAt !== w.planAt) { applyPlan(today, plan, { save: false }); reapplied = true; }
  Sync.internal = true;
  try { saveState(); } finally { Sync.internal = false; }
  return reapplied || before !== JSON.stringify([r.meals, r.weights, r.plans, r.lineLinked]);
}

async function trainerSync({ manual = false, keepalive = false } = {}) {
  if (!trainerLinked()) return false;
  if (Sync.busy) { Sync.again = true; return false; }
  Sync.busy = true;
  Sync.lastTry = Date.now();
  clearTimeout(Sync.timer); Sync.timer = null;
  let okFlag = false;
  const ctrl = new AbortController();
  const killer = setTimeout(() => ctrl.abort(), SYNC_TIMEOUT_MS);
  try {
    // text/plain で送る（Apps Script は事前確認のリクエストに応えられないため）
    const res = await fetch(trainerCfg().url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(buildSyncPayload()), redirect: 'follow', signal: ctrl.signal, keepalive,
    });
    if (!res.ok) throw new Error(`サーバーに届きませんでした（${res.status}）`);
    let data;
    try { data = await res.json(); } catch (e) { throw new Error('サーバーの返事を読めませんでした。ウェブアプリの公開設定を確認してください'); }
    if (!data || !data.ok) throw new Error(data && data.error === 'auth' ? '接続コードが古いか違います。LINEで「接続コード」と送って貼り直してください' : 'サーバーでエラーが起きました');
    const changed = applyRemote(data);
    Sync.lastErr = '';
    okFlag = true;
    if (changed) refreshAfterSync();
    if (manual) toast('同期しました');
  } catch (e) {
    Sync.lastErr = e && e.name === 'AbortError' ? '時間切れになりました。電波のよい所でもう一度試してください' : (e && e.message) || '同期に失敗しました';
    if (manual) toast(Sync.lastErr, 3500);
  } finally {
    clearTimeout(killer);
    Sync.busy = false;
    if (Sync.again) { Sync.again = false; scheduleSync(); }
  }
  return okFlag;
}

/* 入力の途中やシートを開いている間は画面を描き直さない（打っている欄が消えないように） */
function refreshAfterSync() {
  const a = document.activeElement;
  const typing = a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName);
  const sheetOpen = !!document.querySelector('#modal-root .overlay');
  if (!typing && !sheetOpen && typeof renderCurrent === 'function') renderCurrent();
}

function scheduleSync(ms = SYNC_DEBOUNCE_MS) {
  if (!trainerLinked()) return;
  clearTimeout(Sync.timer);
  Sync.timer = setTimeout(() => { Sync.timer = null; trainerSync(); }, ms);
}

/* saveState のたびに呼ばれる */
function onStateSaved() {
  if (Sync.internal) return;
  scheduleSync();
}

function initSync() {
  document.addEventListener('visibilitychange', () => {
    if (!trainerLinked()) return;
    if (document.hidden) {
      if (Sync.timer) trainerSync({ keepalive: true }); // 送り残しがあれば閉じる前に送る
    } else if (Date.now() - Sync.lastTry > SYNC_MIN_GAP_MS) {
      trainerSync();
    }
  });
  setInterval(() => { if (!document.hidden && trainerLinked()) trainerSync(); }, 5 * 60 * 1000);
  if (trainerLinked()) trainerSync();
}

/* ---------- トレーナーのメニュー ---------- */

function planFor(date) {
  const r = state.remote;
  return (r && r.plans && r.plans[date]) || null;
}
function planUsableItems(plan) {
  return ((plan && plan.items) || []).filter(it => it.exId && exById(it.exId));
}
/* そのメニューを筋トレの記録にセット済みか */
function planIsApplied(date, plan) {
  const w = workoutOf(date);
  return !!(w && plan && w.planAt && w.planAt === (plan.updatedAt || '1'));
}

/* メニューを今日の記録に入れる。前に入れたメニューの種目は、まだ手をつけていないものだけ入れ替える */
function applyPlan(date, plan, { save = true } = {}) {
  const w = ensureWorkout(date);
  const items = planUsableItems(plan);
  const want = new Set(items.map(it => it.exId));
  const started = (e) => (e.sets || []).some(s => s.done);
  w.entries = w.entries.filter(e => !(e.fromPlan && !started(e) && !want.has(e.exId)));
  let added = 0;
  for (const it of items) {
    const sets = (it.sets || []).map(s => ({ w: s.w != null ? num(s.w) : null, r: s.r != null ? num(s.r) : null, done: false }));
    const cur = w.entries.find(e => e.exId === it.exId);
    if (cur) {
      if (cur.fromPlan && !started(cur) && sets.length) cur.sets = sets;
      continue;
    }
    w.entries.push({ id: uid(), exId: it.exId, sets: sets.length ? sets : [{ w: null, r: null, done: false }], fromPlan: true });
    added++;
  }
  w.planAt = plan.updatedAt || '1';
  if (save) saveState();
  return added;
}

function planSetsText(it) {
  const ex = it.exId ? exById(it.exId) : null;
  if (!it.sets || !it.sets.length) return '';
  return ex ? fmtSets(it.sets, ex.unit, ex) : '';
}

/* ホームと筋トレ画面に出す「今日のトレーナーメニュー」 */
function trainerCardHtml(date, { compact = false } = {}) {
  if (!trainerLinked()) {
    if (compact) return '';
    return `
    <section class="card trainer-card" id="trainer-card">
      <h2 class="card-title">🧑‍🏫 LINEトレーナー</h2>
      <div class="sug-body">${mealsOn() ? '毎朝LINEに今日のメニューが届き、食事や体重もLINEで送るだけで記録されます。' : '毎朝LINEに今日のメニューが届きます。体重もLINEで送るだけで記録されます。'}</div>
      <button class="btn primary small" data-tr="link" style="margin-top:10px">設定でつなぐ</button>
    </section>`;
  }
  const plan = planFor(date);
  if (!plan) {
    if (compact) return '';
    return `
    <section class="card trainer-card" id="trainer-card">
      <h2 class="card-title">🧑‍🏫 今日のメニュー</h2>
      <div class="sug-body muted">まだ届いていません。LINEで「今日のメニュー作って」と送ると、すぐ作ってくれます。</div>
    </section>`;
  }
  const rest = plan.type === 'rest';
  const usable = planUsableItems(plan);
  const applied = planIsApplied(date, plan);
  const rows = (plan.items || []).map(it => {
    const ex = it.exId ? exById(it.exId) : null;
    return `
      <div class="menu-item">
        ${ex ? exArt(ex.id) : '<span class="tr-noart">•</span>'}
        <div class="menu-item-t">
          <b>${esc(ex ? ex.name : it.name)}</b>
          <span>${esc([planSetsText(it), it.note].filter(Boolean).join(' ／ '))}</span>
        </div>
      </div>`;
  }).join('');
  const typeChip = rest ? '休養日' : plan.type === 'cardio' ? '有酸素' : '筋トレ';
  return `
    <section class="card trainer-card${rest ? ' rest' : ''}" id="trainer-card">
      <h2 class="card-title">🧑‍🏫 ${compact ? 'トレーナーのメニュー' : '今日のメニュー'}</h2>
      <div class="tr-head">
        <b class="tr-title">${esc(plan.title || (rest ? '休養日' : '今日のメニュー'))}</b>
        <span class="chip">${typeChip}</span>
        ${plan.minutes ? `<span class="chip">約${Math.round(num(plan.minutes))}分</span>` : ''}
        ${plan.status === 'confirmed' ? '<span class="chip ok">✓ 決定</span>' : ''}
      </div>
      ${rows ? `<div class="menu-list">${rows}</div>` : ''}
      ${!compact && plan.rationale ? `<div class="an-note">${esc(plan.rationale)}</div>` : ''}
      ${!compact && plan.advice ? `<div class="hint">💡 ${esc(plan.advice)}</div>` : ''}
      ${usable.length ? (applied
        ? `<div class="tr-applied">✓ 筋トレの記録にセット済み${compact ? '' : ' <button class="btn ghost small" data-tr="open">筋トレを開く</button>'}</div>`
        : `<button class="btn primary" data-tr="apply" style="margin-top:10px">このメニューで始める</button>`) : ''}
      ${compact ? '' : '<div class="hint">変えたいときはLINEでトレーナーに伝えてください。ここにも反映されます。</div>'}
    </section>`;
}

function wireTrainerCard(root, date, after) {
  const card = root.querySelector('#trainer-card');
  if (!card) return;
  card.querySelectorAll('[data-tr]').forEach(btn => btn.addEventListener('click', () => {
    const act = btn.dataset.tr;
    if (act === 'link') { switchTab('settings'); return; }
    if (act === 'open') { App.wDate = date; switchTab('workout'); return; }
    if (act === 'apply') {
      const plan = planFor(date);
      if (!plan) return;
      const added = applyPlan(date, plan);
      toast(added ? `メニューをセットしました（${added}種目）🔥` : 'メニューをセットしました');
      if (after) after();
    }
  }));
}
