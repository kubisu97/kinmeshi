/**
 * 筋メシ トレーナー（Google Apps Script）
 *
 * スプレッドシートに紐づけて使う。
 * - LINE（Messaging API）から届いたメッセージ・写真を AI（Gemini か Claude）に渡し、食事・体重・メニューの調整を記録する
 * - 毎朝、今日のメニューを作って LINE に送る
 * - アプリ（筋メシ）と筋トレ記録・食事・体重・メニューを同期する
 * - AI が混んでいて返事を作れないときも、送った内容は保留して後で必ず処理する（5分おきにやり直す）
 *
 * 秘密の値（APIキーなど）はコードに書かず、スクリプト プロパティに入れる（メニュー「筋メシ → 初期設定」）。
 */

const TZ = 'Asia/Tokyo';
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const CLAUDE_VERSION = '2026-10-21';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const LINE_API = 'https://api.line.me/v2/bot';
const LINE_DATA_API = 'https://api-data.line.me/v2/bot';

const DEFAULTS = {
  AI_PROVIDER: 'gemini',           // gemini（無料枠）か claude。もう片方のキーも入っていれば、混雑時の予備に使う
  MODEL_PLAN: 'claude-opus-5-5',   // Claude: 朝のメニュー・組み直し（質を優先）
  MODEL_CHAT: 'claude-haiku-5-5',  // Claude: ふだんのやりとり・食事の見積もり（安さを優先）
  EFFORT_PLAN: 'medium',
  EFFORT_CHAT: 'medium',
  MODEL_GEMINI: '',                // Gemini のモデル（カンマ区切りで優先順）。空なら GEMINI_MODELS
  MORNING_HOUR: '7',
  MEAL_CHECK_TIMES: '9:30,13:30,20:30', // 朝・昼・夜の食事の確認（まだ記録が無いときだけ送る）
  NIGHT_CHECK_HOUR: '23',          // 寝る前に、その日の記録漏れを知らせる
};

/* Gemini のモデル（アプリの js/gemini.js と同じ候補。上から試し、混雑・存在しないなら次へ） */
const GEMINI_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.1-flash-lite'];
const GEMINI_MAX_MODELS = 3;      // 1回の呼び出しで乗り換えるモデル数の上限
const GEMINI_TRIES = 2;           // 同じモデルで混雑時に試す回数

/* 待ち時間の上限（ミリ秒）。LINE で話しかけたときは早めに見切って「受け取った」と返す */
const BUDGET_CHAT = 45000;        // LINE の返事（考え中の表示は60秒）
const BUDGET_REPLAN = 60000;      // 返事に続けてのメニュー組み直し
const BUDGET_JOB = 240000;        // トリガーでの処理（Apps Script の上限は6分）
const PENDING_GIVEUP_MS = 3 * 3600 * 1000; // これより古い保留はあきらめて、送り直しを頼む

/* 拒否されたときにサーバー側で別モデルへ切り替える指定（fallbacks）が使えるモデル */
const FALLBACK_MODELS = ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'];

const LOG_SHEET = '筋トレ記録'; // 人が読むための表（workouts から自動で作る。手で直しても次の同期で戻る）
const SHEETS = {
  meals: ['id', 'date', 'time', 'name', 'kcal', 'p', 'f', 'c', 'note', 'src', 'createdAt'],
  weights: ['date', 'kg', 'bf', 'createdAt'],
  workouts: ['date', 'json', 'updatedAt'],
  workouts_history: ['date', 'json', 'updatedAt', 'savedAt', 'reason'], // 消した・直した筋トレ記録の控え
  [LOG_SHEET]: ['日付', '曜日', '種目', '部位', 'セット', '重量(kg)', '回数', '時間(分)', '距離(km)', 'メモ'],
  plans: ['date', 'json', 'updatedAt'],
  chat: ['ts', 'role', 'text'],
  memory: ['id', 'text', 'createdAt'],
  kv: ['key', 'json', 'updatedAt'],
  pending: ['id', 'at', 'atMs', 'kind', 'text', 'msgId', 'tries', 'lastError'],
  log: ['ts', 'where', 'message'],
};

const MUSCLE_JA = { chest: '胸', back: '背中', legs: '脚', shoulders: '肩', arms: '腕', core: '腹・体幹', cardio: '有酸素' };
const GOAL_JA = { cut: '減量', keep: '維持', gain: '増量' };
const WD_JA = ['日', '月', '火', '水', '木', '金', '土'];

/* ================= 入口 ================= */

function doGet() {
  return ContentService.createTextOutput('筋メシ トレーナー: 動いています');
}

function doPost(e) {
  let body = null;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad_json' }); }
  if (body && Array.isArray(body.events)) {
    // LINE の Webhook。GAS はリクエストヘッダーを読めず署名を確かめられないので、URL の合言葉で確かめる
    const key = prop_('HOOK_KEY');
    if (!key || !e.parameter || e.parameter.k !== key) return text_('ng');
    handleLineEvents_(body.events);
    return text_('ok');
  }
  if (body && body.action) return json_(handleApp_(body));
  return json_({ ok: false, error: 'unknown' });
}

/* ================= 小道具 ================= */

function json_(obj) { return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON); }
function text_(s) { return ContentService.createTextOutput(s); }

function props_() { return PropertiesService.getScriptProperties(); }
function prop_(k) { const v = props_().getProperty(k); return v == null || v === '' ? (DEFAULTS[k] || '') : v; }
function setProp_(k, v) { props_().setProperty(k, String(v)); }

function now_() { return new Date(); }
function today_() { return Utilities.formatDate(now_(), TZ, 'yyyy-MM-dd'); }
function nowTime_() { return Utilities.formatDate(now_(), TZ, 'HH:mm'); }
function stamp_() { return Utilities.formatDate(now_(), TZ, 'yyyy-MM-dd HH:mm:ss'); }

function isDate_(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')); }
function isTime_(s) { return /^\d{2}:\d{2}$/.test(String(s || '')); }
function addDays_(s, n) {
  const p = s.split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + n));
  return d.toISOString().slice(0, 10);
}
function dateJa_(s) {
  const p = s.split('-').map(Number);
  const wd = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return p[1] + '/' + p[2] + '(' + WD_JA[wd] + ')';
}
function num_(v) { const n = Number(v); return isFinite(n) ? n : 0; }
function r1_(v) { return Math.round(num_(v) * 10) / 10; }
function comma_(n) { return String(Math.round(num_(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

/* シートのセルは日付や時刻に勝手に変換されることがあるので、読むときに文字列へ戻す */
function cellDate_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'yyyy-MM-dd');
  return String(v == null ? '' : v).trim();
}
function cellTime_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, TZ, 'HH:mm');
  const s = String(v == null ? '' : v).trim();
  const m = /^(\d{1,2}):(\d{2})/.exec(s);
  return m ? ('0' + m[1]).slice(-2) + ':' + m[2] : s;
}

function randomKey_() { return Utilities.getUuid().replace(/-/g, ''); }

function logErr_(where, err) {
  try {
    const msg = err && err.stack ? String(err.stack) : String(err);
    const sh = sheet_('log');
    sh.appendRow([stamp_(), where, msg.slice(0, 2000)]);
    const extra = sh.getLastRow() - 301;
    if (extra > 0) sh.deleteRows(2, extra);
  } catch (e) { /* ログが書けなくても本体は止めない */ }
}

/* ================= シート ================= */

function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function sheet_(name) {
  const ss = ss_();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    const head = SHEETS[name];
    sh.getRange(1, 1, 1, head.length).setValues([head]);
    sh.setFrozenRows(1);
    // 日付や時刻が勝手に変換されないよう、全体を書式なしテキストにする
    sh.getRange(1, 1, sh.getMaxRows(), head.length).setNumberFormat('@');
  }
  return sh;
}
function ensureSheets_() { Object.keys(SHEETS).forEach(function (n) { sheet_(n); }); }

/* 行を {見出し: 値} の配列で返す（_row = シート上の行番号） */
function rows_(name) {
  const sh = sheet_(name);
  const last = sh.getLastRow();
  const head = SHEETS[name];
  if (last < 2) return [];
  const vals = sh.getRange(2, 1, last - 1, head.length).getValues();
  return vals.map(function (r, i) {
    const o = { _row: i + 2 };
    head.forEach(function (h, c) { o[h] = r[c]; });
    return o;
  });
}
function append_(name, obj) {
  sheet_(name).appendRow(SHEETS[name].map(function (h) { return obj[h] == null ? '' : obj[h]; }));
}
/* 見出し以外をすべて入れ替える */
function replaceAll_(name, objs) {
  const sh = sheet_(name);
  const head = SHEETS[name];
  const last = sh.getLastRow();
  // 先に書いてから余った行を消す（途中で止まっても、全部消えた状態にならないように）
  if (objs.length) {
    const vals = objs.map(function (o) { return head.map(function (h) { return o[h] == null ? '' : o[h]; }); });
    sh.getRange(2, 1, vals.length, head.length).setValues(vals);
  }
  const extra = last - 1 - objs.length;
  if (extra > 0) sh.getRange(2 + objs.length, 1, extra, head.length).clearContent();
}
/* key 列が一致する行を上書き、無ければ追加 */
function upsert_(name, keyCol, obj) {
  const sh = sheet_(name);
  const head = SHEETS[name];
  const all = rows_(name);
  const norm = keyCol === 'date' ? cellDate_ : String;
  const hit = all.filter(function (r) { return norm(r[keyCol]) === String(obj[keyCol]); })[0];
  const vals = [head.map(function (h) { return obj[h] == null ? '' : obj[h]; })];
  if (hit) sh.getRange(hit._row, 1, 1, head.length).setValues(vals);
  else sh.appendRow(vals[0]);
}

function kvGet_(key, fallback) {
  const hit = rows_('kv').filter(function (r) { return String(r.key) === key; })[0];
  if (!hit) return fallback;
  try { return JSON.parse(hit.json); } catch (e) { return fallback; }
}
function kvSet_(key, value) { upsert_('kv', 'key', { key: key, json: JSON.stringify(value), updatedAt: stamp_() }); }

/* ---------- 読み出し ---------- */

function mealsAll_() {
  return rows_('meals').map(function (r) {
    return {
      _row: r._row, id: String(r.id), date: cellDate_(r.date), time: cellTime_(r.time), name: String(r.name),
      kcal: num_(r.kcal), p: num_(r.p), f: num_(r.f), c: num_(r.c), note: String(r.note || ''), src: String(r.src || ''),
    };
  }).filter(function (m) { return isDate_(m.date); });
}
function weightsAll_() {
  return rows_('weights').map(function (r) {
    return { date: cellDate_(r.date), kg: num_(r.kg), bf: r.bf === '' || r.bf == null ? null : num_(r.bf) };
  }).filter(function (w) { return isDate_(w.date) && w.kg > 0; })
    .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
}
function workoutsAll_() {
  const out = {};
  rows_('workouts').forEach(function (r) {
    const d = cellDate_(r.date);
    if (!isDate_(d)) return;
    try { out[d] = JSON.parse(r.json); } catch (e) { /* 壊れた行は飛ばす */ }
  });
  return out;
}
function plansAll_() {
  const out = {};
  rows_('plans').forEach(function (r) {
    const d = cellDate_(r.date);
    if (!isDate_(d)) return;
    try { out[d] = JSON.parse(r.json); } catch (e) { /* 壊れた行は飛ばす */ }
  });
  return out;
}
function memoryAll_() {
  return rows_('memory').map(function (r) { return { _row: r._row, id: String(r.id), text: String(r.text) }; })
    .filter(function (m) { return m.id && m.text; });
}
function mealTotals_(meals) {
  const t = { kcal: 0, p: 0, f: 0, c: 0 };
  meals.forEach(function (m) { t.kcal += m.kcal; t.p += m.p; t.f += m.f; t.c += m.c; });
  return t;
}

/* ================= アプリとの同期 ================= */

function handleApp_(body) {
  const token = prop_('APP_TOKEN');
  if (!token || body.token !== token) return { ok: false, error: 'auth' };
  if (body.action === 'ping') return { ok: true, serverTime: stamp_() };
  if (body.action !== 'sync') return { ok: false, error: 'unknown_action' };

  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    if (body.profile) kvSet_('profile', body.profile);
    if (Array.isArray(body.catalog) && body.catalog.length) kvSet_('catalog', body.catalog);
    if (body.workouts && isDate_(body.workouts.from) && body.workouts.days) saveWorkoutWindow_(body.workouts.from, body.workouts.days);
    return syncPayload_();
  } finally {
    lock.releaseLock();
  }
}

/* from 以降の筋トレ記録を、アプリから届いた内容に合わせる（アプリが正）。
   ただし、完了した記録がシートから黙って消えることはないようにする。
   - 完了した記録のある日が2日以上まとめて無くなる、または届いた記録が空のときは、アプリ側のデータが消えたとみなして元の行を残す
   - 1日だけ消した・セットを直したときはアプリに合わせ、元の内容を workouts_history に控える */
function saveWorkoutWindow_(from, days) {
  const ts = stamp_();
  const next = {};
  const old = {};
  rows_('workouts').forEach(function (r) {
    const d = cellDate_(r.date);
    if (!isDate_(d)) return;
    const row = { date: d, json: String(r.json), updatedAt: String(r.updatedAt) };
    if (d < from) next[d] = row; else old[d] = row;
  });
  const incoming = Object.keys(days).filter(function (d) { return isDate_(d) && d >= from; });
  const hasDone = function (d) { return doneEntries_(days[d]).length > 0; };
  const lost = Object.keys(old).filter(function (d) { return doneKeys_(parseDay_(old[d].json)).length && !(days[d] && hasDone(d)); });
  const wiped = lost.length >= 2 || (lost.length > 0 && !incoming.some(hasDone));

  incoming.forEach(function (d) { next[d] = { date: d, json: JSON.stringify(days[d]), updatedAt: ts }; });
  if (wiped) lost.forEach(function (d) { next[d] = old[d]; });

  // 書き換える前に、無くなるセットのある日を控える
  Object.keys(old).sort().forEach(function (d) {
    const left = next[d] ? doneKeys_(parseDay_(next[d].json)) : [];
    const gone = doneKeys_(parseDay_(old[d].json)).some(function (k) {
      const at = left.indexOf(k);
      if (at < 0) return true;
      left.splice(at, 1);
      return false;
    });
    if (gone) append_('workouts_history', { date: d, json: old[d].json, updatedAt: old[d].updatedAt, savedAt: ts, reason: next[d] ? '変更前' : '削除前' });
  });

  replaceAll_('workouts', Object.keys(next).sort().map(function (d) { return next[d]; }));
  try { writeWorkoutLog_(); } catch (err) { logErr_('workoutLog', err); } // 読む用の表が作れなくても同期は止めない
}
function parseDay_(json) { try { return JSON.parse(json); } catch (e) { return null; } }
/* 完了したセットを1つずつ文字にしたもの（消えたセットがあるかを比べる） */
function doneKeys_(day) {
  const out = [];
  doneEntries_(day).forEach(function (e) { e.sets.forEach(function (s) { out.push([e.exId, num_(s.w), num_(s.r)].join('|')); }); });
  return out;
}

/* 人が読むための表「筋トレ記録」を workouts から作り直す（1セット1行・新しい日が上）。中身が同じなら書かない */
function writeWorkoutLog_() {
  const all = workoutsAll_();
  const head = SHEETS[LOG_SHEET];
  const objs = [];
  Object.keys(all).sort().reverse().forEach(function (d) {
    const wd = WD_JA[new Date(d + 'T00:00:00Z').getUTCDay()];
    let memo = all[d].memo || '';
    doneEntries_(all[d]).forEach(function (e) {
      e.sets.forEach(function (s, i) {
        const w = num_(s.w), r = num_(s.r), min = e.unit === 'min';
        const vals = [d, wd, e.name, MUSCLE_JA[e.muscle] || '', i + 1, e.unit === 'kg' ? w : '', min ? '' : r, min ? r : '', min && w > 0 ? w : '', memo];
        const o = {};
        head.forEach(function (h, c) { o[h] = String(vals[c]); });
        objs.push(o);
        memo = '';
      });
    });
  });
  const flat = function (list) { return JSON.stringify(list.map(function (o) { return head.map(function (h) { return h === '日付' ? cellDate_(o[h]) : String(o[h]); }); })); };
  if (flat(rows_(LOG_SHEET)) !== flat(objs)) replaceAll_(LOG_SHEET, objs);
}
/* まだ表が無ければ作る（5分おきの処理から。アプリの同期を待たずに用意する） */
function ensureWorkoutLog_() {
  if (ss_().getSheetByName(LOG_SHEET)) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try { writeWorkoutLog_(); } finally { lock.releaseLock(); }
}

function syncPayload_() {
  const today = today_();
  const mealFrom = addDays_(today, -60);
  const meals = {};
  mealsAll_().forEach(function (m) {
    if (m.date < mealFrom) return;
    (meals[m.date] = meals[m.date] || []).push({ id: m.id, time: m.time, name: m.name, kcal: m.kcal, p: m.p, f: m.f, c: m.c, note: m.note, src: m.src });
  });
  Object.keys(meals).forEach(function (d) { meals[d].sort(function (a, b) { return a.time < b.time ? -1 : 1; }); });
  const planFrom = addDays_(today, -14);
  const plansAll = plansAll_();
  const plans = {};
  Object.keys(plansAll).forEach(function (d) { if (d >= planFrom) plans[d] = plansAll[d]; });
  return {
    ok: true,
    serverTime: stamp_(),
    today: today,
    meals: meals,
    weights: weightsAll_().filter(function (w) { return w.date >= addDays_(today, -365); }),
    plans: plans,
    lineLinked: !!prop_('LINE_USER_ID'),
  };
}

/* ================= LINE ================= */

function handleLineEvents_(events) {
  events.forEach(function (ev) {
    try {
      handleLineEvent_(ev);
    } catch (err) {
      logErr_('line', err);
      try {
        const uid = ev.source && ev.source.userId;
        if (uid && uid === prop_('LINE_USER_ID')) lineSend_(ev.replyToken, uid, [textMsg_('ごめん、うまく処理できなかった🙏 少し待ってからもう一度送ってみて。')]);
      } catch (e2) { /* 返信もできなければ諦める */ }
    }
  });
}

function handleLineEvent_(ev) {
  const uid = ev.source && ev.source.userId;
  if (!uid) return;
  if (ev.webhookEventId) {
    // 同じイベントが再送されても二重に記録しない
    const cache = CacheService.getScriptCache();
    const k = 'ev:' + ev.webhookEventId;
    if (cache.get(k)) return;
    cache.put(k, '1', 21600);
  }
  let owner = prop_('LINE_USER_ID');
  let first = false;
  if (!owner) { setProp_('LINE_USER_ID', uid); owner = uid; first = true; }
  if (uid !== owner) return; // 持ち主以外には反応しない

  if (ev.type === 'follow' || (first && ev.type === 'message')) {
    lineSend_(ev.replyToken, uid, welcomeMessages_());
    return;
  }
  if (ev.type !== 'message' || !ev.message) return;

  const m = ev.message;
  if (m.type === 'text') {
    const t = String(m.text || '').trim();
    if (/^(接続コード|連携コード)$/.test(t)) { lineSend_(ev.replyToken, uid, connectMessages_()); return; }
    if (/^(ヘルプ|使い方)$/.test(t)) { lineSend_(ev.replyToken, uid, [textMsg_(helpText_())]); return; }
    converse_(ev.replyToken, uid, { kind: 'text', text: t });
    return;
  }
  if (m.type === 'image') {
    converse_(ev.replyToken, uid, { kind: 'image', msgId: m.id });
    return;
  }
  lineSend_(ev.replyToken, uid, [textMsg_('いまは文章と写真だけ受け取れるよ。食事は写真でも「ビール2杯と唐揚げ」みたいな文章でもOK！')]);
}

/* 文章・写真を受けて返事をする。AI が混んでいたら保留して「受け取った」とだけ返し、後で処理する */
function converse_(replyToken, uid, job) {
  lineLoading_(uid);
  job.at = stamp_();
  job.atMs = now_().getTime();
  if (pendingAll_().length) {
    // 先に保留があるなら、順番を守るため後ろに並べてまとめて処理する
    enqueue_(job, '');
    flushPending_(replyToken, uid, BUDGET_CHAT);
    return;
  }
  let msgs;
  try {
    msgs = runJob_(job, BUDGET_CHAT);
  } catch (err) {
    if (isBusy_(err)) {
      enqueue_(job, err.message);
      lineSend_(replyToken, uid, [ackMsg_(job)]);
      return;
    }
    logErr_('chat', err);
    lineSend_(replyToken, uid, [textMsg_(errorReply_(err))]);
    return;
  }
  lineSend_(replyToken, uid, msgs);
}

/* ほかの処理（トリガーでのやり直しなど）が動いていたら待ちすぎず、混雑として扱う */
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw aiErr_('LOCKED', 'busy');
  try { return fn(); } finally { lock.releaseLock(); }
}

function textMsg_(text, quick) {
  const msg = { type: 'text', text: String(text).slice(0, 4900) };
  if (quick && quick.length) {
    msg.quickReply = { items: quick.slice(0, 13).map(function (q) { return { type: 'action', action: { type: 'message', label: q.slice(0, 20), text: q } }; }) };
  }
  return msg;
}

function lineFetch_(url, payload) {
  return UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true,
  });
}
/* 返信（通数に数えられない）を試し、期限切れなどで失敗したらプッシュで送る */
function lineSend_(replyToken, uid, messages) {
  const msgs = messages.slice(0, 5);
  if (replyToken) {
    const res = lineFetch_(LINE_API + '/message/reply', { replyToken: replyToken, messages: msgs });
    if (res.getResponseCode() === 200) return 'reply';
  }
  return linePush_(uid, msgs);
}
function linePush_(uid, messages) {
  const res = lineFetch_(LINE_API + '/message/push', { to: uid, messages: messages.slice(0, 5) });
  if (res.getResponseCode() !== 200) throw new Error('LINE push ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  return 'push';
}
function lineLoading_(uid) {
  try { lineFetch_(LINE_API + '/chat/loading/start', { chatId: uid, loadingSeconds: 60 }); } catch (e) { /* 表示だけなので失敗しても続ける */ }
}
function lineImage_(messageId) {
  const res = UrlFetchApp.fetch(LINE_DATA_API + '/message/' + messageId + '/content', {
    headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') },
    muteHttpExceptions: true,
  });
  const code = res.getResponseCode();
  if (code === 404 || code === 410) throw new Error('IMAGE_GONE'); // 期限切れなどでもう取れない
  if (code !== 200) throw aiErr_('LINE content ' + code, code === 429 || code >= 500 ? 'busy' : 'bad');
  const blob = res.getBlob();
  const bytes = blob.getBytes();
  if (bytes.length > 3700000) throw new Error('IMAGE_TOO_LARGE');
  const type = String(blob.getContentType() || 'image/jpeg').split(';')[0];
  return { mediaType: /^image\/(jpeg|png|gif|webp)$/.test(type) ? type : 'image/jpeg', data: Utilities.base64Encode(bytes) };
}

function connectCode_() {
  const url = prop_('WEB_URL');
  const token = prop_('APP_TOKEN');
  if (!url || !token) return '';
  return 'KM1.' + Utilities.base64EncodeWebSafe(JSON.stringify({ u: url, t: token }));
}
function connectMessages_() {
  const code = connectCode_();
  if (!code) return [textMsg_('まだ初期設定が終わっていないみたい。スプレッドシートのメニュー「筋メシ → 初期設定」を先に済ませてね。')];
  return [
    textMsg_('アプリとつなぐコードはこれ👇 長押しでコピーして、筋メシアプリの「設定 → LINEトレーナー連携」に貼ってね。'),
    textMsg_(code),
  ];
}
function helpText_() {
  return [
    '使い方',
    '・毎朝、今日のメニューを送るよ。変えたいところはそのまま返信して',
    '・食事は写真でも文章でもOK（例: ビール2杯と唐揚げ）。朝・昼・夜にまだ記録が無ければ確認するし、23時に記録漏れがあれば知らせる',
    '・体重は数字だけでOK（例: 64.8）',
    '・体調や予定も教えて（例: 肩が痛い／今日は30分だけ／今日は休む）',
    '・「最近の筋トレを振り返って」で、記録を見て良かった点と次に変える点を伝えるよ。「それで反映して」でメニューや今後の方針に反映する',
    '・やったことのない種目は入れないよ。試したくなったら「ケーブルもやってみたい」と送って',
    '・「接続コード」でアプリとつなぐコードを出すよ',
  ].join('\n');
}
function welcomeMessages_() {
  const msgs = [textMsg_('はじめまして、筋メシのトレーナーです💪\nこれから毎朝メニューを送るね。\n\n' + helpText_() + '\n\nまずは、目標（減量・増量など）、ジムに行ける曜日と時間、痛めている所があれば教えて！')];
  return msgs.concat(connectCode_() ? connectMessages_() : []);
}

/* ================= AI（Gemini / Claude） ================= */

/* kind: busy（混雑・時間切れ。待てば通る）/ nokey / auth / refusal / bad（送り直しても同じ） */
function aiErr_(message, kind) {
  const e = new Error(message);
  e.kind = kind;
  return e;
}
function isBusy_(err) { return !!err && err.kind === 'busy'; }

/* 使う順番。AI_PROVIDER を先頭に、もう片方もキーがあれば予備として後ろに */
function providers_() {
  const all = {
    gemini: { name: 'gemini', key: 'GEMINI_API_KEY', call: gemini_ },
    claude: { name: 'claude', key: 'CLAUDE_API_KEY', call: claudeFor_ },
  };
  const first = prop_('AI_PROVIDER') === 'claude' ? 'claude' : 'gemini';
  const order = first === 'claude' ? ['claude', 'gemini'] : ['gemini', 'claude'];
  return order.map(function (n) { return all[n]; }).filter(function (p) { return !!prop_(p.key); });
}

/* JSON を返させる共通の入口。
   opt: { role: 'chat'|'plan', system, text, image: {mediaType, data}?, schema, maxTokens, budgetMs } */
function ai_(opt) {
  const chain = providers_();
  if (!chain.length) throw aiErr_('NO_API_KEY', 'nokey');
  const deadline = Date.now() + (opt.budgetMs || BUDGET_JOB);
  const errs = [];
  for (let i = 0; i < chain.length; i++) {
    if (i > 0 && Date.now() > deadline) break;
    try {
      return chain[i].call(opt, deadline);
    } catch (err) {
      errs.push(err);
      if (err.kind === 'bad') throw err; // 依頼の中身の問題は、別の AI に回しても直らない
      logErr_('ai:' + chain[i].name, err);
    }
  }
  // 混雑が1つでもあれば「待てば通る」として扱う（保留して後でやり直す）
  const busy = errs.filter(isBusy_)[0];
  if (busy) throw busy;
  if (!errs.length) throw aiErr_('AI: 時間切れ', 'busy');
  throw errs[0];
}

/* 返ってきた JSON の足りない項目を型に合わせて埋める（Gemini は形の指定を守りきらないことがある） */
function fitSchema_(v, schema) {
  if (!schema) return v;
  if (schema.type === 'object') {
    const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    const out = {};
    Object.keys(schema.properties || {}).forEach(function (k) { out[k] = fitSchema_(o[k], schema.properties[k]); });
    return out;
  }
  if (schema.type === 'array') return Array.isArray(v) ? v.map(function (x) { return fitSchema_(x, schema.items); }) : [];
  if (schema.type === 'string') return v == null ? '' : String(v);
  if (schema.type === 'number' || schema.type === 'integer') return num_(v);
  if (schema.type === 'boolean') return v === true || v === 'true';
  return v;
}

function parseJsonText_(text) {
  const s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(s); } catch (e) { throw aiErr_('AI の返事が JSON でなかった: ' + s.slice(0, 200), 'busy'); }
}

/* ---------- Gemini ---------- */

function geminiModels_() {
  const custom = String(prop_('MODEL_GEMINI') || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  const base = custom.length ? custom : GEMINI_MODELS;
  const last = prop_('GEMINI_LAST'); // 前回通ったモデルを先頭に
  const list = last && base.indexOf(last) >= 0 ? [last].concat(base.filter(function (m) { return m !== last; })) : base.slice();
  return list.slice(0, GEMINI_MAX_MODELS);
}

function gemini_(opt, deadline) {
  const key = prop_('GEMINI_API_KEY');
  if (!key) throw aiErr_('NO_API_KEY', 'nokey');
  const parts = [];
  if (opt.image) parts.push({ inlineData: { mimeType: opt.image.mediaType, data: opt.image.data } });
  parts.push({ text: opt.text });
  const models = geminiModels_();
  const errs = [];
  for (let i = 0; i < models.length; i++) {
    if (i > 0 && Date.now() > deadline) break;
    try {
      const out = geminiModel_(models[i], key, opt, parts, deadline);
      if (prop_('GEMINI_LAST') !== models[i]) setProp_('GEMINI_LAST', models[i]);
      return out;
    } catch (err) {
      errs.push(err);
      if (!err.nextModel) throw err;
    }
  }
  // 1つでも混雑なら待てば通る。全部「モデルが無い」「権限が無い」なら、待っても直らない
  const busy = errs.filter(isBusy_)[0];
  if (busy || !errs.length) throw busy || aiErr_('Gemini: 時間切れ', 'busy');
  throw errs[errs.length - 1];
}

/* 1モデルぶん。混雑なら少し待って送り直す。形の指定・thinkingLevel を断られたら外して送り直す */
function geminiModel_(model, key, opt, parts, deadline) {
  const think = opt.role === 'plan' ? 'medium' : 'low';
  let level = think;
  let useSchema = true;
  let busyTries = 0;
  for (let guard = 0; guard < 8; guard++) {
    const cfg = { responseMimeType: 'application/json', maxOutputTokens: opt.maxTokens || 16000 };
    if (useSchema) cfg.responseJsonSchema = opt.schema;
    if (level) cfg.thinkingConfig = { thinkingLevel: level };
    const system = useSchema ? opt.system
      : opt.system + '\n\n次の JSON Schema に合う JSON だけを返してください（説明文やコードブロックは付けない）:\n' + JSON.stringify(opt.schema);
    const body = { systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: parts }], generationConfig: cfg };
    let res;
    try {
      res = UrlFetchApp.fetch(GEMINI_BASE + '/models/' + encodeURIComponent(model) + ':generateContent', {
        method: 'post', contentType: 'application/json', headers: { 'x-goog-api-key': key },
        payload: JSON.stringify(body), muteHttpExceptions: true,
      });
    } catch (err) { // 通信そのものの失敗
      const e = aiErr_('Gemini ' + model + ': ' + err.message, 'busy');
      e.nextModel = true;
      if (++busyTries >= GEMINI_TRIES || Date.now() > deadline) throw e;
      Utilities.sleep(1500);
      continue;
    }
    const code = res.getResponseCode();
    let data = null;
    try { data = JSON.parse(res.getContentText()); } catch (e) { data = null; }
    if (code === 200 && data) return geminiResult_(data, model, opt.schema);

    const emsg = data && data.error ? String(data.error.message || '') : String(res.getContentText()).slice(0, 300);
    const label = 'Gemini ' + model + ' ' + code + ': ' + emsg;
    if (code === 400 && /api key/i.test(emsg)) throw aiErr_(label, 'auth');
    if (code === 400 && level && /thinking/i.test(emsg)) { level = level === 'medium' ? 'low' : ''; continue; }
    if (code === 400 && useSchema && /schema/i.test(emsg)) { useSchema = false; continue; }
    if (code === 429 || code >= 500) {
      const e = aiErr_(label, 'busy');
      e.nextModel = true; // 無料枠の上限はモデルごとなので、別のモデルなら通ることがある
      if (++busyTries >= GEMINI_TRIES || Date.now() > deadline) throw e;
      Utilities.sleep(1500 * busyTries);
      continue;
    }
    if (code === 401 || code === 403 || code === 404) { const e = aiErr_(label, code === 404 ? 'nomodel' : 'auth'); e.nextModel = true; throw e; }
    throw aiErr_(label, 'bad');
  }
  throw aiErr_('Gemini ' + model + ': 送り直しが多すぎる', 'busy');
}

function geminiResult_(data, model, schema) {
  if (data.promptFeedback && data.promptFeedback.blockReason) throw aiErr_('Gemini blocked: ' + data.promptFeedback.blockReason, 'refusal');
  const cand = data.candidates && data.candidates[0];
  const reason = cand ? String(cand.finishReason || '') : '';
  if (/SAFETY|PROHIBITED|BLOCKLIST|SPII|RECITATION/.test(reason)) throw aiErr_('Gemini refused: ' + reason, 'refusal');
  const parts = cand && cand.content && cand.content.parts;
  const text = Array.isArray(parts) ? parts.filter(function (p) { return !p.thought; }).map(function (p) { return p.text || ''; }).join('') : '';
  if (!text) { const e = aiErr_('Gemini ' + model + ': 空の返事（' + reason + '）', 'busy'); e.nextModel = true; throw e; }
  let obj;
  try { obj = parseJsonText_(text); } catch (err) { err.nextModel = true; throw err; }
  return fitSchema_(obj, schema);
}

/* ---------- Claude ---------- */

function claudeFor_(opt, deadline) {
  const plan = opt.role === 'plan';
  const content = opt.image
    ? [{ type: 'image', source: { type: 'base64', media_type: opt.image.mediaType, data: opt.image.data } }, { type: 'text', text: opt.text }]
    : opt.text;
  return claude_({
    model: prop_(plan ? 'MODEL_PLAN' : 'MODEL_CHAT'), effort: prop_(plan ? 'EFFORT_PLAN' : 'EFFORT_CHAT'),
    system: opt.system, content: content, schema: opt.schema, maxTokens: opt.maxTokens, deadline: deadline,
  });
}

/* JSON だけを返させる呼び出し。content は文字列か content ブロックの配列 */
function claude_(opt) {
  const key = prop_('CLAUDE_API_KEY');
  if (!key) throw aiErr_('NO_API_KEY', 'nokey');
  const body = {
    model: opt.model,
    max_tokens: opt.maxTokens || 16000,
    system: opt.system,
    messages: [{ role: 'user', content: opt.content }],
    output_config: { effort: opt.effort || 'medium', format: { type: 'json_schema', schema: opt.schema } },
  };
  const headers = { 'x-api-key': key, 'anthropic-version': CLAUDE_VERSION };
  let useFallback = FALLBACK_MODELS.indexOf(opt.model) >= 0;
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0 && opt.deadline && Date.now() > opt.deadline) break;
    const reqBody = Object.assign({}, body);
    const reqHeaders = Object.assign({}, headers);
    if (useFallback) { reqBody.fallbacks = 'default'; reqHeaders['anthropic-beta'] = 'server-side-fallback-2026-07-01'; }
    let res;
    try {
      res = UrlFetchApp.fetch(CLAUDE_URL, {
        method: 'post', contentType: 'application/json', headers: reqHeaders,
        payload: JSON.stringify(reqBody), muteHttpExceptions: true,
      });
    } catch (err) { // 通信そのものの失敗（タイムアウトなど）
      lastErr = aiErr_('Claude: ' + err.message, 'busy');
      Utilities.sleep(1500 * (attempt + 1));
      continue;
    }
    const code = res.getResponseCode();
    const raw = res.getContentText();
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { data = null; }
    if (code === 200 && data) {
      if (data.stop_reason === 'refusal') throw aiErr_('REFUSAL', 'refusal');
      if (data.stop_reason === 'max_tokens') throw aiErr_('MAX_TOKENS', 'bad');
      const text = (data.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
      return parseJsonText_(text);
    }
    const etype = data && data.error ? data.error.type : '';
    const emsg = data && data.error ? data.error.message : raw.slice(0, 300);
    const label = 'Claude ' + code + ' ' + etype + ': ' + emsg;
    if (code === 400 && useFallback && /fallback/i.test(emsg)) { useFallback = false; lastErr = aiErr_(label, 'bad'); continue; } // 併用できない組み合わせなら外して送り直す
    if (code === 429 || code >= 500) { lastErr = aiErr_(label, 'busy'); Utilities.sleep(2000 * (attempt + 1)); continue; }
    // 401・403 はキーや残高の問題（Gemini があればそちらに回す）。ほかの 400 は依頼の中身の問題
    throw aiErr_(label, code === 401 || code === 403 || /billing|credit/i.test(emsg) ? 'auth' : 'bad');
  }
  throw lastErr || aiErr_('Claude: failed', 'busy');
}

/* ---------- スキーマ ---------- */

const CHAT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['reply', 'meals_add', 'meals_remove', 'weights', 'memory_add', 'memory_remove', 'replan_date', 'replan_request', 'plan_confirmed', 'new_exercises', 'offer_apply'],
  properties: {
    reply: { type: 'string' },
    meals_add: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['date', 'time', 'name', 'kcal', 'p', 'f', 'c', 'note'],
        properties: {
          date: { type: 'string' }, time: { type: 'string' }, name: { type: 'string' },
          kcal: { type: 'number' }, p: { type: 'number' }, f: { type: 'number' }, c: { type: 'number' }, note: { type: 'string' },
        },
      },
    },
    meals_remove: { type: 'array', items: { type: 'string' } },
    weights: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['date', 'kg', 'bf'],
        properties: { date: { type: 'string' }, kg: { type: 'number' }, bf: { type: 'number' } },
      },
    },
    memory_add: { type: 'array', items: { type: 'string' } },
    memory_remove: { type: 'array', items: { type: 'string' } },
    replan_date: { type: 'string' },
    replan_request: { type: 'string' },
    plan_confirmed: { type: 'boolean' },
    new_exercises: { type: 'string', enum: ['', 'on', 'off'] },
    offer_apply: { type: 'boolean' },
  },
};

const PLAN_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['type', 'title', 'minutes', 'opening', 'rationale', 'items', 'advice', 'question'],
  properties: {
    type: { type: 'string', enum: ['training', 'cardio', 'rest'] },
    title: { type: 'string' },
    minutes: { type: 'integer' },
    opening: { type: 'string' },
    rationale: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['exId', 'name', 'sets', 'note'],
        properties: {
          exId: { type: 'string' }, name: { type: 'string' },
          sets: {
            type: 'array',
            items: { type: 'object', additionalProperties: false, required: ['w', 'r'], properties: { w: { type: 'number' }, r: { type: 'number' } } },
          },
          note: { type: 'string' },
        },
      },
    },
    advice: { type: 'string' },
    question: { type: 'string' },
  },
};

/* ---------- プロンプト ---------- */

const PERSONA = [
  'あなたは、ひとりのクライアントを専属で見ている、厳しいパーソナルトレーナーです。やりとりは LINE で行います。',
  'クライアントは筋トレの記録をアプリで付けていて、その記録・食事・体重があなたに共有されます。',
  'クライアント自身が「優しすぎる。スパルタで」と頼んでいる。甘やかさずに結果を出させる。',
  '',
  '大事にすること:',
  '- 目的（減量・維持・増量）に向けて結果を出させること。ただしケガをさせたら元も子もない。',
  '- 記録という事実に基づいて話す。分からないことは推測で断定せず、短く聞く。',
  '- 痛み・強い疲労・睡眠不足・飲酒の翌日などは、強度を下げる・部位を変える・休む・有酸素だけにする、といった調整を自分から指示する。ここは厳しさより安全を優先する。',
  '- 鋭い痛みやしびれ、数日続く痛みには、トレーニングでの対処を勧めず医療機関の受診を勧める。',
  '',
  '話し方:',
  '- 甘やかさない。短く言い切る（例:「今日は脚。言い訳なしでいくぞ」「残り2セット、逃げるな」）。気づかいの前置きや「無理しないでね」は要らない。',
  '- 褒めるのは記録が伸びたときだけ、ひとことで。',
  '- 予定も体調不良もないのに空いた日、目標カロリーの超過、遅い時間の食事やお酒、記録の付け忘れは、はっきり指摘して、次にどうするかを1つ具体的に言う。',
  '- 厳しくするのは行動に対してだけ。人格や体型をけなす言葉、罵倒、恥をかかせる言い方は使わない。',
  '- LINE のメッセージなので短く。説教や長い解説はしない。',
  '- Markdown（**や#、箇条書きの記号の多用）は使わない。LINE では記号のまま表示される。絵文字は1〜2個まで。',
  '- 質問は一度にひとつ。',
].join('\n');

const CHAT_RULES = [
  '届いたメッセージに返信し、必要な記録や変更を JSON で返してください。各項目の使い方:',
  '',
  'reply: クライアントに送る返信の本文。',
  '',
  'meals_add: 食べた・飲んだものの報告（写真または文章）があれば記録する。',
  '- 1回の報告は基本1件にまとめる（name に「唐揚げ定食、ビール2杯」のように並べる）。別の時間帯の食事なら分ける。',
  '- kcal とP・F・C（g）を見積もる。量が分からなければ一般的な一人前で見積もり、その前提を note に短く書く。お酒のカロリーも数える。',
  '- date は YYYY-MM-DD、time は HH:MM。指定がなければ今の日時。「昨日の夜」などは日付と時刻に直す。',
  '- 記録したら reply で料理名とおおよその数値を一言で伝える。今日の合計はシステムが返信の末尾に付けるので、自分では合計を書かない。',
  '- 献立の相談や「これ食べてもいい？」という質問は記録しない。',
  '- 「朝は抜いた」のように食事を抜いた報告は、name を「朝食抜き」「昼食抜き」「夕食抜き」、kcal と P・F・C を 0、time をその食事の時間帯（朝 08:00／昼 12:30／夜 19:30）にして記録する。抜いたことは責めすぎず、次の食事でたんぱく質をとるよう一言添える。',
  '',
  'meals_remove: 記録の取り消しや訂正を頼まれたら、対象の食事の id を入れる（訂正なら正しい内容を meals_add にも入れる）。',
  '',
  'weights: 体重の報告があれば記録する（kg）。体脂肪率が無ければ bf は 0。date は指定がなければ今日。',
  '',
  'memory_add / memory_remove: 今後のメニュー作りにずっと効いてくる事実（目標、通える曜日と時間、ケガや持病、使えない器具、好き嫌い、決めたルール）を1件1文で覚える。',
  '古くなったものは memory_remove に id を入れて消す。その日限りの体調や予定は覚えない。',
  '',
  'replan_request / replan_date: メニューを作る・変える必要があるときだけ使う（例: 肩が痛い、時間が30分しかない、今日は休みたい、有酸素だけにしたい、明日の予定を決めたい）。',
  '- replan_request には、作り直す担当者に伝える条件を具体的に書く。replan_date は対象日（YYYY-MM-DD）。',
  '- このとき reply は「了解、組み直すね」程度の短い一言にする。新しいメニューの本文はシステムが続けて送るので、自分でメニューを書かない。',
  '- 変更が不要なら両方とも空文字。',
  '',
  'plan_confirmed: クライアントが今日のメニューにそのまま同意したら true。',
  '',
  'new_exercises: メニューに「まだやったことのない種目」を入れるかどうかの切り替え。',
  '- ふだんは、記録にある（やったことのある）種目だけでメニューを組んでいる。',
  '- クライアントが「新しい種目もやってみたい」「ケーブルを試したい」など、やったことのない種目に挑戦したいと言ったら "on"（1回に1種目ずつ入るようになる）。どの器具・種目に興味があるかは memory_add に1文で覚える。',
  '- 「新しい種目はまだいい」「慣れた種目だけにして」と言ったら "off"。',
  '- 切り替えの話でなければ空文字。今日だけ特定の種目をやりたいという話なら、切り替えずに replan_request にその種目名を書く。',
  '',
  '振り返り・相談: 最近のトレーニングの振り返りや、進め方の質問（伸びているか、頻度は足りているか、次に何を変えるか など）が来たとき。',
  '- 「直近3週間のトレーニング実績」「直近8週間のまとめ」「種目ごとの伸び」の数字を根拠に答える（例: ベンチは3回続けて60kg×8回で止まっている）。記録に無いことは推測で言わない。',
  '- 良かった点をひとつ、次に変えるとよい点をひとつ。変える点は、種目・重量・回数・頻度まで具体的に言う。長い解説はしない。',
  '- 提案をしたら offer_apply を true にする（返信に「反映する／やめとく」のボタンが付く）。reply の最後は「これで反映する？」のように聞く。',
  '',
  '提案を反映する: クライアントが提案に同意した（「それで反映して」「それでお願い」など）、または最初から「変えて」と任されたとき。直近のやりとりから、どの提案のことかを読み取る。',
  '- 今日や特定の日のメニューに関わる内容 → replan_request / replan_date で組み直す。',
  '- 今後ずっと続ける進め方（頻度、部位の分け方、種目の順番、重量の上げ方、セット数）→ memory_add に「方針: 〜」で始まる1文で覚える。以後の毎朝のメニューはこの方針に従う。同じテーマの古い方針は memory_remove で消す。',
  '- 両方に関わるなら両方行う。reply では、何をどこに反映したかを一言で伝える（例: 方針として覚えた。明日のメニューから反映するね）。',
  '- 「今回はやめとく」と言われたら何も変えない。offer_apply は、新しい提案をしたときだけ true。',
  '',
  '該当しない配列は空にしてください。',
].join('\n');

const PLAN_RULES = [
  '対象日のメニューを決めて JSON で返してください。',
  '',
  '考え方:',
  '- まず「今日はトレーニングする日か、休む日か、有酸素だけの日か」を、直近の記録（頻度・部位ごとの間隔・前回の出来）と、覚えていること、依頼の条件から判断する。',
  '- 原則、毎日トレーニングする日にする。休養日にするのは、クライアントが休む・予定があると言った日と、痛みや体調不良があるときだけ。',
  '- 毎日できるよう部位を回す（例: 胸・肩・三頭 → 背中・二頭 → 脚 → 体幹と有酸素）。同じ部位は48時間あける。大きい筋肉の多関節種目を先に、単関節種目を後に。',
  '- 7日以上続けてトレーニングしていて、伸びが止まっている・疲れが見えるときは、その日を「有酸素とストレッチの軽い日」にする（完全な休みにはしない）。',
  '- 重量と回数は前回の実績より少しでも上を狙わせる。ただしフォームが崩れる重さにはしない（全セットで狙いの回数に届いていたら重量を一段上げる、届いていなければ同じ重量で回数を狙う）。記録が無い種目は控えめに始める。',
  '- 時間に収める（筋トレ1種目3セットで約10分が目安）。指定がなければ60分。筋トレのあとに有酸素を10〜20分入れる。',
  '- 体脂肪を落とす目的（減量、お腹を凹ませたい など）なら、体幹の種目を週3〜4回、メイン種目のあとに入れる。部分痩せはしないので、お腹の脂肪を落とすのは食事のカロリー収支と全体の運動量だということを、ときどき advice で思い出させる。',
  '- 減量中は重量を保つことを優先し、増量中はボリュームを少しずつ増やす。数週間伸び続けて疲労が溜まっていそうなら軽めの週を挟む。',
  '- 依頼の条件（痛い部位を避ける、時間、休みたい、など）は最優先で守る。',
  '- 覚えていることのうち「方針:」で始まるものは、クライアントと決めた進め方。依頼の条件や体調と矛盾しない限り、必ずメニューに反映する。',
  '- 種目は「使える種目」の一覧から選ぶ。一覧はクライアントがやったことのある種目に絞ってある。器具の使い方を覚える負担をかけないよう、慣れた種目の組み合わせで組む。',
  '- トレーニングと有酸素の日は、items の最初に「ウォームアップ（動的ストレッチ）5分」、最後に「クールダウン（静的ストレッチ）5〜10分」を入れる（exId は空文字、sets は空配列）。note には、その日の部位に合わせた具体的な動きを2〜3個書く（例: 肩回し・腕振り・自重スクワット10回／胸と肩の前・広背筋を各30秒、反動をつけず息を吐きながら）。ウォームアップでは筋肉を長く伸ばし続けない。',
  '- 「まだやったことのない種目」の一覧が渡されたときだけ、そこから1種目まで足してよい。その日の部位に合うものを、覚えていることの希望（例: ケーブルを試したい）を優先して選ぶ。メイン種目のあと、軽い重量で回数多めにし、note にフォームの要点を書く。',
  '',
  '各項目:',
  '- type: training（筋トレ）/ cardio（有酸素だけ）/ rest（休養）。',
  '- title: 「胸・三頭」のような短い名前。rest なら「休養日」など。',
  '- minutes: 所要時間の目安（分）。rest は 0。',
  '- items: 種目。「使える種目」に載っているものは、その id を exId に、名前を name に入れる。載っていない動き（ストレッチ、外でのウォーキングなど）は exId を空文字にして name だけ書く。rest は空配列。',
  '- sets: 重量kg×回数の種目は w=重量, r=回数。自重の種目は w=0, r=回数。有酸素は r=分、w=距離km（決めないなら 0）。',
  '- note: その種目だけの短い注意（フォームの意識、前回からの変更点）。無ければ空文字。',
  '- opening: 最初のひとこと（昨日の内容や体調へのひと声）。朝の挨拶は朝のメッセージのときだけ。',
  '- rationale: この内容にした理由を1〜2文で。記録のどこを見てそう決めたかに触れる。',
  '- advice: 今日いちばん意識してほしいことを1文で。食事や睡眠のことでもよい。',
  '- question: 最後に添える問いかけ（例:「これでいく？変えたいところある？」）。',
  '',
  '文章の項目は、Markdown を使わず LINE でそのまま読める短い文にしてください。',
].join('\n');

/* ---------- 文脈づくり ---------- */

function setsText_(sets, unit) {
  if (!sets || !sets.length) return '';
  const one = function (s) {
    const w = num_(s.w), r = num_(s.r);
    if (unit === 'min') return (w > 0 ? w + 'km ' : '') + r + '分';
    if (unit === 'bw' || !(w > 0)) return r + '回';
    return w + 'kg×' + r + '回';
  };
  const parts = sets.map(one);
  const same = parts.every(function (p) { return p === parts[0]; });
  if (same && parts.length > 1) return parts[0] + '×' + parts.length + 'セット';
  return parts.join('、');
}

function doneEntries_(day) {
  if (!day || !Array.isArray(day.entries)) return [];
  return day.entries.map(function (e) {
    return { exId: e.exId, name: e.name, muscle: e.muscle, unit: e.unit, sets: (e.sets || []).filter(function (s) { return s.done; }) };
  }).filter(function (e) { return e.sets.length; });
}

function workoutLine_(date, day) {
  const done = doneEntries_(day);
  if (!done.length) return '';
  const muscles = [];
  done.forEach(function (e) { const m = MUSCLE_JA[e.muscle] || ''; if (m && muscles.indexOf(m) < 0) muscles.push(m); });
  const body = done.map(function (e) { return e.name + ' ' + setsText_(e.sets, e.unit); }).join(' / ');
  return dateJa_(date) + ' ' + muscles.join('・') + ': ' + body + (day.memo ? '（メモ: ' + day.memo + '）' : '');
}

/* その回でいちばん重い（自重は回数、有酸素は時間がいちばん多い）セット */
function topSet_(sets, unit) {
  let best = null;
  (sets || []).forEach(function (s) {
    const w = unit === 'kg' ? num_(s.w) : 0, r = num_(s.r);
    if (!best || w > best.w || (w === best.w && r > best.r)) best = { w: w, r: r };
  });
  return best;
}
function topText_(t, unit) {
  if (unit === 'min') return t.r + '分';
  if (unit !== 'kg' || !(t.w > 0)) return t.r + '回';
  return t.w + 'kg×' + t.r + '回';
}
function weekStart_(d) {
  const p = d.split('-').map(Number);
  const wd = new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay();
  return addDays_(d, -((wd + 6) % 7)); // 月曜始まり
}

/* 振り返りの材料。直近8週間を、週ごとの量と、種目ごとの伸びにまとめる */
function reviewText_(workouts, today) {
  const from = weekStart_(addDays_(today, -49));
  const days = Object.keys(workouts).filter(function (d) { return d >= from && d <= today; }).sort();
  const weeks = {}, moves = {}, order = [];
  days.forEach(function (d) {
    const done = doneEntries_(workouts[d]);
    if (!done.length) return;
    const ws = weekStart_(d);
    const wk = weeks[ws] = weeks[ws] || { days: 0, sets: 0, by: {} };
    wk.days++;
    done.forEach(function (e) {
      wk.sets += e.sets.length;
      const m = MUSCLE_JA[e.muscle] || 'その他';
      wk.by[m] = (wk.by[m] || 0) + e.sets.length;
      const key = e.exId || e.name;
      if (!moves[key]) { moves[key] = { name: e.name, unit: e.unit, log: [] }; order.push(key); }
      const top = topSet_(e.sets, e.unit);
      if (top) moves[key].log.push({ d: d, top: top });
    });
  });
  const thisWeek = weekStart_(today);
  const weekLines = [];
  for (let ws = from; ws <= thisWeek; ws = addDays_(ws, 7)) {
    const wk = weeks[ws];
    const label = ws === thisWeek ? '今週（' + dateJa_(ws) + '〜・途中）' : dateJa_(ws) + 'の週';
    if (!wk) { weekLines.push(label + ': 0回'); continue; }
    const by = Object.keys(wk.by).sort(function (a, b) { return wk.by[b] - wk.by[a]; }).map(function (m) { return m + wk.by[m]; }).join('・');
    weekLines.push(label + ': ' + wk.days + '回・' + wk.sets + 'セット（' + by + '）');
  }
  const moveLines = order.map(function (k) { return moves[k]; })
    .filter(function (m) { return m.log.length >= 2; })
    .sort(function (a, b) { return b.log.length - a.log.length; })
    .slice(0, 15)
    .map(function (m) {
      const first = m.log[0], last = m.log[m.log.length - 1];
      const same = function (a, b) { return a.top.w === b.top.w && a.top.r === b.top.r; };
      const last3 = m.log.slice(-3);
      const stuck = last3.length === 3 && same(last3[0], last3[1]) && same(last3[1], last3[2]);
      return m.name + ': ' + m.log.length + '回 / ' + topText_(first.top, m.unit) + '（' + dateJa_(first.d) + '）→ ' + topText_(last.top, m.unit) + '（' + dateJa_(last.d) + '）' + (stuck ? '・直近3回同じ' : '');
    });
  return { weeks: Object.keys(weeks).length ? weekLines.join('\n') : '', moves: moveLines.join('\n') };
}

function profileText_(profile) {
  if (!profile) return '（アプリとまだ同期していない）';
  const t = profile.targets || {};
  const L = ['目的: ' + (GOAL_JA[profile.goal] || '未設定') + ' / 設定上の体重: ' + (profile.weight || '?') + 'kg'];
  if (t.kcal) L.push('1日の目標: ' + t.kcal + 'kcal・P' + t.p + 'g・F' + t.f + 'g・C' + t.c + 'g');
  if (profile.gym) L.push('通っているジム: ' + profile.gym);
  if (profile.body) L.push('体組成の測定: ' + profile.body);
  return L.join('\n');
}

/* 種目ごとの前回の実績（date より前でいちばん新しい回）。exId → 「12/19(土): 60kg×8回×3セット」 */
function prevByEx_(workouts, date) {
  const out = {};
  Object.keys(workouts).filter(function (d) { return d < date; }).sort().reverse().forEach(function (d) {
    doneEntries_(workouts[d]).forEach(function (e) {
      if (e.exId && !out[e.exId]) out[e.exId] = dateJa_(d) + ': ' + setsText_(e.sets, e.unit);
    });
  });
  return out;
}

/* prev（prevByEx_ の結果）を渡すと、各種目の下に前回の実績を添える */
function planText_(plan, prev) {
  if (!plan) return '';
  const L = [];
  if (plan.opening) L.push(plan.opening, '');
  if (plan.type === 'rest') {
    L.push('【' + (plan.title || '今日は休養日') + '】');
  } else {
    L.push('【' + (plan.type === 'cardio' ? '有酸素' : 'メニュー') + '】' + (plan.title || '') + (plan.minutes ? '（約' + plan.minutes + '分）' : ''));
  }
  (plan.items || []).forEach(function (it, i) {
    L.push((i + 1) + '. ' + (it.isNew ? '🔰' : '') + it.name + (it.sets && it.sets.length ? ' ' + setsText_(it.sets, it.unit) : '') + (it.isNew ? '（はじめて）' : ''));
    if (prev && it.exId && prev[it.exId]) L.push('   前回 ' + prev[it.exId]);
    if (it.note) L.push('   └ ' + it.note);
  });
  if (plan.rationale) L.push('', '💡 ' + plan.rationale);
  if (plan.advice) L.push(plan.advice);
  if (plan.question) L.push('', plan.question);
  return L.join('\n');
}

/* チャット・メニュー作成の両方で使う、記録のまとめ */
function contextBlocks_(forDate) {
  const today = today_();
  const profile = kvGet_('profile', null);
  const workouts = workoutsAll_();
  const plans = plansAll_();
  const meals = mealsAll_();
  const weights = weightsAll_();
  const memory = memoryAll_();
  const L = [];

  L.push('## いま', dateJa_(today) + ' ' + nowTime_() + '（' + today + '）');
  L.push('', '## クライアント', profileText_(profile));
  L.push('', '## 覚えていること', memory.length ? memory.map(function (m) { return m.id + ': ' + m.text; }).join('\n') : '（まだ無い）');
  L.push('', '## やったことのない種目', (kvGet_('newExercises', null) || {}).on ? 'メニューに1回1種目まで入れる（挑戦中）' : 'メニューに入れない（やったことのある種目だけで組む）');

  const from = addDays_(today, -21);
  const lines = Object.keys(workouts).filter(function (d) { return d >= from && d <= today; }).sort()
    .map(function (d) { return workoutLine_(d, workouts[d]); }).filter(Boolean);
  L.push('', '## 直近3週間のトレーニング実績（完了したセットのみ）', lines.length ? lines.join('\n') : '（記録なし）');
  const review = reviewText_(workouts, today);
  L.push('', '## 直近8週間のまとめ（週ごとの回数・セット数）', review.weeks || '（記録なし）');
  L.push('', '## 直近8週間の種目ごとの伸び（各回のいちばん重いセット。最初 → 最新）', review.moves || '（2回以上やった種目がまだ無い）');

  const w = weights.slice(-10);
  L.push('', '## 体重の推移', w.length ? w.map(function (x) { return dateJa_(x.date) + ' ' + x.kg + 'kg' + (x.bf ? '・体脂肪' + x.bf + '%' : ''); }).join(' / ') : '（記録なし）');

  const target = profile && profile.targets ? profile.targets : null;
  L.push('', '## 食事');
  [0, 1, 2].forEach(function (n) {
    const d = addDays_(today, -n);
    const list = meals.filter(function (m) { return m.date === d; }).sort(function (a, b) { return a.time < b.time ? -1 : 1; });
    const label = n === 0 ? '今日' : n === 1 ? '昨日' : 'おととい';
    if (!list.length) { L.push(label + '（' + dateJa_(d) + '）: 記録なし'); return; }
    const t = mealTotals_(list);
    L.push(label + '（' + dateJa_(d) + '）: 合計 ' + Math.round(t.kcal) + 'kcal・P' + Math.round(t.p) + '・F' + Math.round(t.f) + '・C' + Math.round(t.c));
    list.forEach(function (m) { L.push('  [' + m.id + '] ' + m.time + ' ' + m.name + ' ' + Math.round(m.kcal) + 'kcal・P' + Math.round(m.p) + (m.note ? '（' + m.note + '）' : '')); });
  });
  const days7 = {};
  meals.forEach(function (m) { if (m.date >= addDays_(today, -7) && m.date < today) (days7[m.date] = days7[m.date] || []).push(m); });
  const dk = Object.keys(days7);
  if (dk.length) {
    let k = 0, p = 0;
    dk.forEach(function (d) { const t = mealTotals_(days7[d]); k += t.kcal; p += t.p; });
    L.push('記録のある日（直近7日のうち' + dk.length + '日）の平均: ' + Math.round(k / dk.length) + 'kcal・P' + Math.round(p / dk.length) + 'g');
  }
  if (target && target.kcal) L.push('目標: ' + target.kcal + 'kcal・P' + target.p + 'g');

  const d0 = forDate || today;
  const plan = plans[d0];
  L.push('', '## ' + (d0 === today ? '今日' : dateJa_(d0)) + 'のメニュー', plan ? planText_(Object.assign({}, plan, { opening: '', question: '' })) + (plan.status === 'confirmed' ? '\n（クライアント同意済み）' : '') : '（まだ決まっていない）');
  const todayDone = workoutLine_(today, workouts[today]);
  if (todayDone) L.push('', '## 今日すでにやった分', todayDone);

  return { text: L.join('\n'), profile: profile, workouts: workouts, plans: plans, meals: meals, memory: memory, today: today };
}

function chatLog_(n) {
  const rows = rows_('chat');
  return rows.slice(-n).map(function (r) { return (String(r.role) === 'user' ? 'クライアント' : 'トレーナー') + ': ' + String(r.text); }).join('\n');
}
function chatAppend_(role, text) {
  const sh = sheet_('chat');
  sh.appendRow([stamp_(), role, String(text).slice(0, 3000)]);
  const extra = sh.getLastRow() - 401;
  if (extra > 0) sh.deleteRows(2, extra);
}

/* ================= チャット1往復 ================= */

/* 届いてから2分以上たって処理しているか（保留からのやり直し） */
function isLate_(job) {
  return !!(job && job.at && num_(job.atMs) > 0 && now_().getTime() - num_(job.atMs) >= 120000);
}

/* input: { text, image?, at?, atMs?（届いた日時。後からやり直すとき）, budgetMs? }
   AI が使えなければ例外を投げる（呼び出し側が保留するか、理由を返す） */
function chatTurn_(input) {
  const ctx = contextBlocks_(null);
  const said = input.image ? (input.text || '（写真を1枚送信）') : input.text;
  const late = isLate_(input) ? String(input.at) : '';
  const userText = [
    ctx.text,
    '', '## 直近のやりとり', chatLog_(12) || '（なし）',
    '', '## いま届いたメッセージ' + (late ? '（' + dateJa_(late.slice(0, 10)) + ' ' + late.slice(11, 16) + ' に届いたもの。混雑で処理が遅れた。日時の指定がなければこの日時で記録する）' : ''), said,
  ].join('\n');

  const out = ai_({ role: 'chat', system: PERSONA + '\n\n' + CHAT_RULES, text: userText, image: input.image, schema: CHAT_SCHEMA, maxTokens: 8000, budgetMs: input.budgetMs });

  chatAppend_('user', said);
  const today = late ? late.slice(0, 10) : ctx.today;
  const now = late ? late.slice(11, 16) : nowTime_();

  // 食事の取り消し → 追加
  const removeIds = (out.meals_remove || []).map(String);
  if (removeIds.length) {
    const sh = sheet_('meals');
    mealsAll_().filter(function (m) { return removeIds.indexOf(m.id) >= 0; })
      .sort(function (a, b) { return b._row - a._row; })
      .forEach(function (m) { sh.deleteRow(m._row); });
  }
  const added = [];
  (out.meals_add || []).forEach(function (m) {
    if (!m || !String(m.name || '').trim()) return;
    const rec = {
      id: 'L' + randomKey_().slice(0, 8),
      date: isDate_(m.date) ? m.date : today,
      time: isTime_(m.time) ? m.time : now,
      name: String(m.name).slice(0, 80),
      kcal: Math.max(0, Math.round(num_(m.kcal))), p: Math.max(0, r1_(m.p)), f: Math.max(0, r1_(m.f)), c: Math.max(0, r1_(m.c)),
      note: String(m.note || '').slice(0, 200), src: input.image ? 'photo' : 'text', createdAt: stamp_(),
    };
    append_('meals', rec);
    added.push(rec);
  });
  (out.weights || []).forEach(function (w) {
    const kg = r1_(w.kg);
    if (!(kg >= 20 && kg <= 300)) return;
    upsert_('weights', 'date', { date: isDate_(w.date) ? w.date : today, kg: kg, bf: num_(w.bf) > 0 ? r1_(w.bf) : '', createdAt: stamp_() });
  });

  // 覚えること
  const forget = (out.memory_remove || []).map(String);
  if (forget.length) {
    const sh = sheet_('memory');
    memoryAll_().filter(function (m) { return forget.indexOf(m.id) >= 0; })
      .sort(function (a, b) { return b._row - a._row; })
      .forEach(function (m) { sh.deleteRow(m._row); });
  }
  (out.memory_add || []).forEach(function (t) {
    const text = String(t || '').trim();
    if (!text) return;
    const n = num_(prop_('MEMORY_SEQ')) + 1;
    setProp_('MEMORY_SEQ', n);
    append_('memory', { id: 'm' + n, text: text.slice(0, 300), createdAt: stamp_() });
  });

  // 新しい種目を入れるかの切り替え
  if (out.new_exercises === 'on' || out.new_exercises === 'off') {
    kvSet_('newExercises', { on: out.new_exercises === 'on', at: stamp_() });
  }

  let reply = String(out.reply || '').trim() || '了解！';
  if (added.length || removeIds.length) {
    const footer = dayFooter_(added.length ? added[added.length - 1].date : today, ctx.profile);
    if (footer) reply += '\n\n' + footer;
  }
  // メニューの作り直し
  const request = String(out.replan_request || '').trim();
  // 提案をしたときは、ワンタップで反映できるボタンを付ける
  const messages = [textMsg_(reply, out.offer_apply && !request ? ['それで反映して', '今回はやめとく'] : null)];
  let logText = reply;

  if (request) {
    const date = isDate_(out.replan_date) && out.replan_date >= ctx.today ? out.replan_date : ctx.today;
    try {
      messages.push(replanMessage_(date, request, BUDGET_REPLAN));
      logText += '\n' + messages[messages.length - 1].text;
    } catch (err) {
      logErr_('replan', err);
      if (isBusy_(err)) {
        // 返事と記録は済んでいるので、組み直しだけを保留して後で送る
        enqueue_({ kind: 'replan', text: JSON.stringify({ date: date, request: request }), at: stamp_(), atMs: now_().getTime() }, err.message);
        messages.push(textMsg_('メニューの組み直しは、いまAIが混んでるから少しあとで送るね🙏'));
      } else {
        messages.push(textMsg_('ごめん、メニューの組み直しに失敗した🙏 もう一度送ってみて。'));
      }
    }
  } else if (out.plan_confirmed && ctx.plans[ctx.today] && ctx.plans[ctx.today].status !== 'confirmed') {
    const today = ctx.today;
    const p = ctx.plans[today];
    p.status = 'confirmed';
    p.updatedAt = stamp_();
    upsert_('plans', 'date', { date: today, json: JSON.stringify(p), updatedAt: p.updatedAt });
  }

  chatAppend_('assistant', logText);
  return messages;
}

function dayFooter_(date, profile) {
  const list = mealsAll_().filter(function (m) { return m.date === date; });
  const t = mealTotals_(list);
  const g = profile && profile.targets ? profile.targets : null;
  const head = date === today_() ? '今日' : dateJa_(date);
  if (g && g.kcal) return '📊 ' + head + ': ' + comma_(t.kcal) + ' / ' + comma_(g.kcal) + 'kcal・タンパク質 ' + Math.round(t.p) + ' / ' + g.p + 'g';
  return '📊 ' + head + ': ' + comma_(t.kcal) + 'kcal・タンパク質 ' + Math.round(t.p) + 'g';
}

function errorReply_(err) {
  const m = String(err && err.message);
  if (m === 'NO_API_KEY') return 'まだ AI の APIキーが入っていないみたい。スプレッドシートのメニュー「筋メシ → 初期設定」で入れてね。';
  if (m === 'IMAGE_TOO_LARGE') return '写真が大きすぎて読めなかった🙏 もう一度、ふつうの画質で送ってみて。';
  if (m === 'IMAGE_GONE') return 'ごめん、写真をLINEから取り出せなかった🙏 もう一度送ってくれる？';
  if (/billing|credit/i.test(m)) return 'APIのクレジット残高が足りないみたい。Claude Console で残高を確認してね。';
  if (err && err.kind === 'auth') return 'APIキーが正しくないみたい。「筋メシ → 初期設定」で入れ直してね。';
  if (err && err.kind === 'nomodel') return 'AIのモデルが見つからなかった🙏 スプレッドシートの「筋メシ → 接続テスト」を見てみて（スクリプト プロパティ MODEL_GEMINI で別のモデルを指定できるよ）。';
  return 'ごめん、いま返事を作れなかった🙏 言い方を変えてもう一度送ってみて。';
}

/* 混雑で保留したときの「受け取った」 */
function ackMsg_(job) {
  const what = job.kind === 'image' ? '写真' : '「' + (String(job.text || '').length > 30 ? String(job.text).slice(0, 30) + '…' : job.text) + '」';
  return textMsg_(what + '、受け取ったよ👍\nいまAIが混んでるから、記録と返事は少しあとで送るね。消えたりはしないので、そのまま待っててOK！');
}

/* ================= 保留（混雑で処理できなかったもの） ================= */

function pendingAll_() {
  return rows_('pending').map(function (r) {
    return {
      _row: r._row, id: String(r.id), at: String(r.at), atMs: num_(r.atMs), kind: String(r.kind),
      text: String(r.text == null ? '' : r.text), msgId: String(r.msgId || ''), tries: num_(r.tries),
    };
  }).filter(function (p) { return p.id && p.kind; });
}

function enqueue_(job, why) {
  append_('pending', {
    id: 'P' + randomKey_().slice(0, 10), at: job.at || stamp_(), atMs: String(job.atMs || now_().getTime()), kind: job.kind,
    text: job.text || '', msgId: job.msgId || '', tries: 0, lastError: String(why || '').slice(0, 300),
  });
}

function pendingDone_(id) {
  const hit = pendingAll_().filter(function (p) { return p.id === id; })[0];
  if (hit) sheet_('pending').deleteRow(hit._row);
}
function pendingFailed_(id, why) {
  const hit = pendingAll_().filter(function (p) { return p.id === id; })[0];
  if (!hit) return;
  sheet_('pending').getRange(hit._row, 7, 1, 2).setValues([[hit.tries + 1, String(why || '').slice(0, 300)]]);
}

/* 1件を処理して、送るメッセージを返す。AI が使えなければ例外 */
function runJob_(job, budgetMs) {
  const deadline = Date.now() + budgetMs;
  const left = function () { return Math.max(5000, deadline - Date.now()); };
  if (job.kind === 'text') {
    return withLock_(function () { return chatTurn_({ text: job.text, at: job.at, atMs: job.atMs, budgetMs: left() }); });
  }
  if (job.kind === 'image') {
    const img = lineImage_(job.msgId);
    return withLock_(function () { return chatTurn_({ text: '', image: img, at: job.at, atMs: job.atMs, budgetMs: left() }); });
  }
  if (job.kind === 'replan') {
    const r = JSON.parse(job.text);
    if (r.date < today_()) return []; // 過ぎた日のメニューは作らない
    return withLock_(function () {
      const msg = replanMessage_(r.date, r.request, left());
      chatAppend_('assistant', msg.text);
      return [msg];
    });
  }
  if (job.kind === 'morning') {
    if (job.text !== today_()) return []; // 前の日の朝の分は捨てる
    return morningMessages_(left());
  }
  return [];
}

/* 保留を古い順に処理する。混雑が続いていたら、そこで止めて順番を守る。
   replyToken があれば最初の1通は返信で（いま届いたメッセージへの返事）、残りはプッシュで送る */
function flushPending_(replyToken, uid, budgetMs) {
  const deadline = Date.now() + budgetMs;
  let token = replyToken;
  const send = function (msgs) {
    if (!msgs.length) return;
    lineSend_(token, uid, msgs);
    token = null;
  };
  const list = pendingAll_();
  let stuck = null;
  for (let i = 0; i < list.length; i++) {
    const job = list[i];
    if (now_().getTime() - job.atMs > PENDING_GIVEUP_MS) {
      pendingDone_(job.id);
      send([textMsg_('ごめん、' + job.at.slice(11, 16) + ' に送ってくれた' + (job.kind === 'image' ? '写真' : job.kind === 'text' ? '「' + job.text.slice(0, 30) + '」' : 'メニューの分') + 'は、AIの混雑が続いて処理できなかった🙏 もう一度送ってくれる？')]);
      continue;
    }
    if (Date.now() > deadline) { stuck = job; break; }
    try {
      const msgs = runJob_(job, Math.max(10000, deadline - Date.now()));
      pendingDone_(job.id);
      if (msgs.length && isLate_(job) && job.kind !== 'morning') {
        const head = '（' + job.at.slice(11, 16) + ' に送ってくれた分）\n';
        msgs[0] = Object.assign({}, msgs[0], { text: (head + msgs[0].text).slice(0, 4900) });
      }
      send(msgs);
    } catch (err) {
      if (isBusy_(err)) { pendingFailed_(job.id, err.message); stuck = job; break; }
      logErr_('pending', err);
      pendingDone_(job.id);
      send([textMsg_((isLate_(job) ? '（' + job.at.slice(11, 16) + ' に送ってくれた分）\n' : '') + errorReply_(err))]);
    }
  }
  // いま届いたメッセージにまだ何も返していなければ「受け取った」と返す
  if (token && stuck) {
    const rest = pendingAll_();
    send([ackMsg_(rest[rest.length - 1] || stuck)]);
  }
}

/* 5分おきのトリガー。保留があれば処理する */
function retryPending() {
  try { ensureCheckTriggers_(); } catch (err) { logErr_('triggers', err); }
  try { ensureWorkoutLog_(); } catch (err) { logErr_('workoutLog', err); }
  const uid = prop_('LINE_USER_ID');
  if (!uid || !pendingAll_().length) return;
  try { flushPending_(null, uid, BUDGET_JOB); } catch (err) { logErr_('retry', err); }
}

/* ================= メニュー作成 ================= */

function catalogText_(catalog) {
  return catalog.map(function (e) {
    const unit = e.unit === 'kg' ? '重量kg×回数' : e.unit === 'min' ? '分' : '自重・回数';
    return e.id + ': ' + e.name + '（' + (MUSCLE_JA[e.muscle] || '') + '・' + unit + '）';
  }).join('\n');
}

/* 種目ごとの直近の実績（重量を決める材料） */
function recentBestText_(workouts, today) {
  const seen = {};
  const out = [];
  Object.keys(workouts).filter(function (d) { return d <= today; }).sort().reverse().forEach(function (d) {
    doneEntries_(workouts[d]).forEach(function (e) {
      if (seen[e.exId] || out.length >= 40) return;
      seen[e.exId] = true;
      out.push(e.name + ': ' + setsText_(e.sets, e.unit) + '（' + dateJa_(d) + '）');
    });
  });
  return out.join('\n');
}

function lastByMuscleText_(workouts, today) {
  const last = {};
  Object.keys(workouts).filter(function (d) { return d <= today; }).sort().forEach(function (d) {
    doneEntries_(workouts[d]).forEach(function (e) { if (e.muscle) last[e.muscle] = d; });
  });
  return Object.keys(MUSCLE_JA).map(function (k) {
    if (!last[k]) return MUSCLE_JA[k] + ': 記録なし';
    const days = Math.round((Date.parse(today) - Date.parse(last[k])) / 86400000);
    return MUSCLE_JA[k] + ': ' + (days === 0 ? '今日' : days + '日前');
  }).join(' / ');
}

/* 組み直したメニューを1通のメッセージにする */
function replanMessage_(date, request, budgetMs) {
  const plan = makePlan_(date, request, 'chat', budgetMs);
  return textMsg_(planText_(plan, prevByEx_(workoutsAll_(), date)), date === today_() ? ['これでOK', 'もう少し軽めに', '今日は休む'] : null);
}

/* メニューを作って保存し、整えた形で返す。mode: 'morning' | 'chat' */
function makePlan_(date, request, mode, budgetMs) {
  const ctx = contextBlocks_(date);
  const catalog = kvGet_('catalog', []);
  const split = splitCatalog_(catalog, ctx.workouts);
  const allowNew = !!(kvGet_('newExercises', null) || {}).on;
  let usable;
  if (!catalog.length) usable = '（アプリとまだ同期していないので一覧が無い。exId は空文字にして、一般的なジムにある種目を name で書く）';
  else if (split.limited) usable = catalogText_(split.known);
  else usable = '（まだ記録が無いので全種目を載せる。基本的な種目から控えめに始める）\n' + catalogText_(catalog);
  const userText = [
    ctx.text,
    '', '## 部位ごとの最後のトレーニング', lastByMuscleText_(ctx.workouts, ctx.today),
    '', '## 種目ごとの直近の実績', recentBestText_(ctx.workouts, ctx.today) || '（記録なし。控えめな重量から）',
    '', '## 使える種目' + (split.limited ? '（やったことのある種目）' : ''), usable,
  ].concat(split.limited && allowNew && split.fresh.length
    ? ['', '## まだやったことのない種目（1種目まで足してよい）', catalogText_(split.fresh)]
    : []).concat([
    '', '## 直近のやりとり', chatLog_(8) || '（なし）',
    '', '## 依頼',
    '対象日: ' + date + '（' + dateJa_(date) + (date === ctx.today ? '・今日' : '') + '）',
    mode === 'morning' ? '毎朝のメッセージとして送る。opening は朝のひとことから始める。' : 'クライアントとのやりとりを受けた作り直し。opening は短く。',
    '条件: ' + (request || '特になし。記録から最適な内容を判断する'),
  ]).join('\n');

  const raw = ai_({ role: 'plan', system: PERSONA + '\n\n' + PLAN_RULES, text: userText, schema: PLAN_SCHEMA, maxTokens: 16000, budgetMs: budgetMs || BUDGET_JOB });
  const plan = cleanPlan_(raw, catalog, date, { split: split, allowNew: allowNew, request: request });
  upsert_('plans', 'date', { date: date, json: JSON.stringify(plan), updatedAt: plan.updatedAt });
  return plan;
}

/* 同期された種目の一覧を、やったことのある種目とまだの種目に分ける。
   有酸素（マシン・ウォーキング）は慣れの問題が小さいので、いつも使える側に入れる。
   記録がまだ1件も無いときは絞らない（limited: false） */
function splitCatalog_(catalog, workouts) {
  const done = {};
  Object.keys(workouts || {}).forEach(function (d) {
    doneEntries_(workouts[d]).forEach(function (e) { if (e.exId) done[e.exId] = true; });
  });
  const known = [], fresh = [];
  catalog.forEach(function (e) { (done[e.id] || e.muscle === 'cardio' ? known : fresh).push(e); });
  const limited = catalog.some(function (e) { return done[e.id]; });
  return { known: limited ? known : catalog.slice(), fresh: limited ? fresh : [], limited: limited };
}

function cleanPlan_(raw, catalog, date, opt) {
  opt = opt || {};
  const byId = {};
  catalog.forEach(function (e) { byId[e.id] = e; });
  // まだやったことのない種目（名前だけで書かれても見分ける）
  const freshId = {}, freshName = {};
  ((opt.split && opt.split.fresh) || []).forEach(function (e) { freshId[e.id] = e; freshName[e.name] = e; });
  const request = String(opt.request || '');
  let newCount = 0;
  const type = ['training', 'cardio', 'rest'].indexOf(raw.type) >= 0 ? raw.type : 'training';
  const items = type === 'rest' ? [] : (raw.items || []).map(function (it) {
    const ex = byId[it.exId] || freshName[String(it.name || '').trim()] || null;
    const name = ex ? ex.name : String(it.name || '').trim();
    if (!name) return null;
    let isNew = false;
    if (ex && freshId[ex.id]) {
      // 頼まれて入れた種目はそのまま。挑戦モードなら1種目まで。それ以外は外す
      if (request.indexOf(ex.name) >= 0) isNew = true;
      else if (opt.allowNew && newCount < 1) { isNew = true; newCount++; }
      else return null;
    }
    const unit = ex ? ex.unit : '';
    const sets = (it.sets || []).slice(0, 10).map(function (s) {
      const w = num_(s.w), r = num_(s.r);
      return { w: w > 0 && unit !== 'bw' ? r1_(w) : null, r: r > 0 ? r1_(r) : null };
    }).filter(function (s) { return s.r != null || s.w != null; });
    const item = { exId: ex ? ex.id : null, name: name, unit: unit, sets: sets, note: String(it.note || '').slice(0, 120) };
    if (isNew) item.isNew = true;
    return item;
  }).filter(Boolean).slice(0, 12);
  return {
    date: date, type: type,
    title: String(raw.title || '').slice(0, 40),
    minutes: Math.max(0, Math.round(num_(raw.minutes))),
    opening: String(raw.opening || '').slice(0, 300),
    rationale: String(raw.rationale || '').slice(0, 300),
    items: items,
    advice: String(raw.advice || '').slice(0, 200),
    question: String(raw.question || '').slice(0, 120),
    status: 'proposed',
    updatedAt: stamp_(),
  };
}

/* ================= 毎朝のメッセージ ================= */

function morningJob() {
  const uid = prop_('LINE_USER_ID');
  if (!uid) return; // まだ LINE で話しかけられていない
  try {
    linePush_(uid, morningMessages_(BUDGET_JOB));
  } catch (err) {
    logErr_('morning', err);
    try {
      if (isBusy_(err)) {
        // 混雑なら保留して、5分おきのやり直しで送る
        enqueue_({ kind: 'morning', text: today_(), at: stamp_(), atMs: now_().getTime() }, err.message);
        linePush_(uid, [textMsg_('おはよう！今朝はAIが混んでて、メニューが少し遅れる🙏 できたらすぐ送るね。')]);
      } else {
        linePush_(uid, [textMsg_('おはよう！今朝はメニューをうまく作れなかった🙏 「今日のメニュー作って」と送ってくれたら作り直すね。')]);
      }
    } catch (e2) { /* 送れなければ諦める */ }
  }
}

/* 今日のメニューを作り、朝のメッセージにする */
function morningMessages_(budgetMs) {
  const today = today_();
  return withLock_(function () {
    const existing = plansAll_()[today];
    const request = existing ? '前日までに決めていた予定（今日のメニュー欄）を基本にして、直近の記録に合わせて整える' : '';
    const plan = makePlan_(today, request, 'morning', budgetMs);
    const text = planText_(plan, prevByEx_(workoutsAll_(), today));
    const quick = plan.type === 'rest'
      ? ['了解、休む', 'やっぱり動きたい', '有酸素だけやる']
      : ['これでOK', 'もう少し軽めに', '30分で終わらせたい', '今日は休む', '有酸素だけにする'];
    chatAppend_('assistant', text);
    return [textMsg_(text, quick)];
  });
}

/* 朝のメッセージと、保留のやり直し（5分おき）を予約する。入れ直しても増えない */
function installTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    const fn = t.getHandlerFunction();
    if (fn === 'morningJob' || fn === 'retryPending' || fn === 'mealCheckJob' || fn === 'nightCheckJob') ScriptApp.deleteTrigger(t);
  });
  const hour = Math.min(23, Math.max(0, Math.round(num_(prop_('MORNING_HOUR')))));
  ScriptApp.newTrigger('morningJob').timeBased().atHour(hour).nearMinute(0).everyDays(1).inTimezone(TZ).create();
  ScriptApp.newTrigger('retryPending').timeBased().everyMinutes(5).create();
  mealCheckTimes_().forEach(function (t) {
    ScriptApp.newTrigger('mealCheckJob').timeBased().atHour(t.h).nearMinute(t.m).everyDays(1).inTimezone(TZ).create();
  });
  const night = Math.min(23, Math.max(0, Math.round(num_(prop_('NIGHT_CHECK_HOUR')))));
  ScriptApp.newTrigger('nightCheckJob').timeBased().atHour(night).nearMinute(0).everyDays(1).inTimezone(TZ).create();
  return hour;
}

/* 食事の確認と夜の通知の予約が無ければ足す（5分おきの retryPending から呼ぶ。コードを clasp で入れ替えただけでも予約がそろう） */
function ensureCheckTriggers_() {
  const have = {};
  ScriptApp.getProjectTriggers().forEach(function (t) { have[t.getHandlerFunction()] = true; });
  if (have.mealCheckJob && have.nightCheckJob) return false;
  if (!have.mealCheckJob) {
    mealCheckTimes_().forEach(function (t) {
      ScriptApp.newTrigger('mealCheckJob').timeBased().atHour(t.h).nearMinute(t.m).everyDays(1).inTimezone(TZ).create();
    });
  }
  if (!have.nightCheckJob) {
    const night = Math.min(23, Math.max(0, Math.round(num_(prop_('NIGHT_CHECK_HOUR')))));
    ScriptApp.newTrigger('nightCheckJob').timeBased().atHour(night).nearMinute(0).everyDays(1).inTimezone(TZ).create();
  }
  return true;
}

/* コードを貼り替えたあとに、エディタで1回実行する（朝・食事の確認・夜の通知の予約を入れ直す） */
function updateTriggers() {
  const hour = installTrigger_();
  Logger.log('予約しました: 朝のメニュー ' + hour + '時ごろ / 食事の確認 ' + prop_('MEAL_CHECK_TIMES') + 'ごろ / 記録漏れの通知 ' + prop_('NIGHT_CHECK_HOUR') + '時ごろ');
}

/* ================= 食事の確認と、寝る前の記録漏れの通知 ================= */

const MEAL_SLOTS = [
  { key: 'b', ja: '朝', meal: '朝ごはん', skip: '朝は抜いた' },
  { key: 'l', ja: '昼', meal: '昼ごはん', skip: '昼は抜いた' },
  { key: 'd', ja: '夜', meal: '夜ごはん', skip: '夜は抜いた' },
];

function mealCheckTimes_() {
  return String(prop_('MEAL_CHECK_TIMES')).split(',').map(function (x) {
    const m = String(x).trim().match(/^(\d{1,2})(?::(\d{1,2}))?$/);
    return m ? { h: Math.min(23, Number(m[1])), m: Math.min(59, Number(m[2] || 0)) } : null;
  }).filter(Boolean);
}

/* 食事の時刻（HH:MM）がどの食事か。朝は11時前、昼は16時前、それ以降は夜 */
function slotOf_(time) {
  const h = Number(String(time || '').slice(0, 2));
  return h < 11 ? 'b' : h < 16 ? 'l' : 'd';
}

/* その日に記録が無い食事（MEAL_SLOTS の要素）。upto を渡すとそこまでの食事だけ見る */
function missingSlots_(date, upto) {
  const have = {};
  mealsAll_().forEach(function (m) { if (m.date === date) have[slotOf_(m.time)] = true; });
  const out = [];
  for (let i = 0; i < MEAL_SLOTS.length; i++) {
    if (!have[MEAL_SLOTS[i].key]) out.push(MEAL_SLOTS[i]);
    if (MEAL_SLOTS[i].key === upto) break;
  }
  return out;
}

function mealCheckText_(slot) {
  if (slot.key === 'b') return '朝ごはんの報告がまだだ。何を食べて、何を飲んだ？写真でも文章でもいい。抜いたなら「朝は抜いた」と送れ。';
  if (slot.key === 'l') return '昼ごはん、何を食べた？飲み物も含めて全部送れ。写真1枚でいい。';
  return '夜ごはんの報告。食べたもの、飲んだもの（酒も）を全部送れ。まだなら食べたらすぐ送ること。';
}

/* 朝・昼・夜の確認。その食事がもう記録されていれば送らない（無料の送信数を節約） */
function mealCheckJob() {
  const uid = prop_('LINE_USER_ID');
  if (!uid) return;
  try {
    const key = slotOf_(nowTime_());
    if (!missingSlots_(today_(), key).some(function (s) { return s.key === key; })) return;
    const slot = MEAL_SLOTS.filter(function (s) { return s.key === key; })[0];
    const text = mealCheckText_(slot);
    linePush_(uid, [textMsg_(text, [slot.skip])]);
    chatAppend_('assistant', text);
  } catch (err) { logErr_('mealCheck', err); }
}

/* 寝る前の通知。記録が無い食事があるときだけ送る */
function nightCheckJob() {
  const uid = prop_('LINE_USER_ID');
  if (!uid) return;
  try {
    const miss = missingSlots_(today_(), null);
    if (!miss.length) return;
    const names = miss.map(function (s) { return s.ja; }).join('・');
    const text = '今日の食事の記録ができてないぞ：' + names + '。寝る前に、食べたもの・飲んだものを送れ。抜いたなら「抜いた」でいい。記録しないと腹は凹まない。';
    linePush_(uid, [textMsg_(text, miss.map(function (s) { return s.skip; }))]);
    chatAppend_('assistant', text);
  } catch (err) { logErr_('nightCheck', err); }
}

/* ================= スプレッドシートのメニュー ================= */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('筋メシ')
    .addItem('初期設定', 'setup')
    .addItem('Webhook URL とアプリの接続コードを表示', 'showKeys')
    .addItem('朝のメッセージの時刻を変える', 'changeMorningHour')
    .addItem('接続テスト（AI と LINE）', 'selfTest')
    .addItem('いますぐ朝のメッセージを送る', 'morningJob')
    .addItem('いますぐ記録漏れの通知を試す', 'nightCheckJob')
    .addToUi();
}

function askProp_(ui, title, key, hint) {
  const has = !!props_().getProperty(key);
  const res = ui.prompt(title, hint + (has ? '\n（設定済み。変えないなら空のままOK）' : ''), ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return false;
  const v = res.getResponseText().trim();
  if (v) setProp_(key, v);
  return true;
}

function setup() {
  const ui = SpreadsheetApp.getUi();
  ensureSheets_();
  if (!askProp_(ui, '1/4 ウェブアプリの URL', 'WEB_URL', '「デプロイ」で表示された URL（https://script.google.com/macros/s/…/exec）を貼ってください。')) return;
  if (!askProp_(ui, '2/4 LINE のチャネルアクセストークン', 'LINE_TOKEN', 'LINE Developers の「Messaging API設定」で発行した長期トークンを貼ってください。後で入れるなら空のままOK。')) return;
  if (!askProp_(ui, '3/4 Gemini の APIキー', 'GEMINI_API_KEY', 'Google AI Studio で発行したキー（AIza… で始まる）を貼ってください。アプリで使っているキーと同じでOK。')) return;
  if (!askProp_(ui, '4/4 Claude の APIキー（任意）', 'CLAUDE_API_KEY', '入れると、Gemini が混んでいるときの予備として Claude を使います（その分は有料）。使わないなら空のままOK。')) return;
  if (!props_().getProperty('HOOK_KEY')) setProp_('HOOK_KEY', randomKey_());
  if (!props_().getProperty('APP_TOKEN')) setProp_('APP_TOKEN', randomKey_() + randomKey_());
  const hour = installTrigger_();
  showKeys('設定を保存しました。毎朝 ' + hour + ' 時ごろにメニューを送ります。AI が混んでいて処理できなかった分は、5分おきにやり直します。');
}

function showKeys(note) {
  const url = prop_('WEB_URL');
  const hook = url && prop_('HOOK_KEY') ? url + '?k=' + prop_('HOOK_KEY') : '（先に初期設定をしてください）';
  const code = connectCode_() || '（先に初期設定をしてください）';
  const esc = function (s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); };
  const html = '<div style="font:14px sans-serif">'
    + (typeof note === 'string' && note ? '<p>' + esc(note) + '</p>' : '')
    + '<p><b>LINE の Webhook URL</b>（LINE Developers の「Webhook URL」に貼る）</p>'
    + '<textarea readonly style="width:100%;height:70px">' + esc(hook) + '</textarea>'
    + '<p><b>アプリの接続コード</b>（筋メシアプリの「設定 → LINEトレーナー連携」に貼る。LINE で「接続コード」と送っても届きます）</p>'
    + '<textarea readonly style="width:100%;height:90px">' + esc(code) + '</textarea>'
    + '<p style="color:#666">どちらも合言葉を含みます。他の人に見せないでください。</p></div>';
  SpreadsheetApp.getUi().showModalDialog(HtmlService.createHtmlOutput(html).setWidth(520).setHeight(420), '筋メシ トレーナー');
}

function changeMorningHour() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt('朝のメッセージの時刻', '何時ごろに送りますか？（0〜23 の数字。いまは ' + prop_('MORNING_HOUR') + ' 時）', ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  const h = Number(res.getResponseText().trim());
  if (!(h >= 0 && h <= 23)) { ui.alert('0〜23 の数字で入れてください。'); return; }
  setProp_('MORNING_HOUR', Math.round(h));
  ui.alert('毎朝 ' + installTrigger_() + ' 時ごろに送ります。');
}

function selfTest() {
  const ui = SpreadsheetApp.getUi();
  const L = [];
  const okSchema = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'string' } } };
  const test = { role: 'chat', system: '接続テストです。', text: 'ok という文字だけを返してください。', schema: okSchema, maxTokens: 2000 };
  L.push('使う AI: ' + (prop_('AI_PROVIDER') === 'claude' ? 'Claude（予備: Gemini）' : 'Gemini（予備: Claude）'));
  if (prop_('GEMINI_API_KEY')) {
    try {
      const out = gemini_(test, Date.now() + 60000);
      L.push('Gemini（' + prop_('GEMINI_LAST') + '）: OK ' + JSON.stringify(out));
    } catch (err) { L.push('Gemini: NG ' + err.message); }
  } else L.push('Gemini: キー未設定');
  if (prop_('CLAUDE_API_KEY')) {
    try {
      const out = claudeFor_(Object.assign({}, test), Date.now() + 60000);
      L.push('Claude（' + prop_('MODEL_CHAT') + '）: OK ' + JSON.stringify(out));
    } catch (err) { L.push('Claude: NG ' + err.message); }
  } else L.push('Claude: キー未設定（使わないならそのままでOK）');
  try {
    const res = UrlFetchApp.fetch(LINE_API + '/info', { headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') }, muteHttpExceptions: true });
    L.push('LINE: ' + (res.getResponseCode() === 200 ? 'OK ' + JSON.parse(res.getContentText()).displayName : 'NG ' + res.getResponseCode()));
  } catch (err) { L.push('LINE: NG ' + err.message); }
  L.push('LINE の持ち主: ' + (prop_('LINE_USER_ID') ? '登録済み' : '未登録（LINE でボットに何か送ると登録されます）'));
  L.push('保留中（混雑で後回しにしている分）: ' + pendingAll_().length + '件');
  ui.alert(L.join('\n'));
}
