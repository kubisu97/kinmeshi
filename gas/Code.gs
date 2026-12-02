/**
 * 筋メシ トレーナー（Google Apps Script）
 *
 * スプレッドシートに紐づけて使う。
 * - LINE（Messaging API）から届いたメッセージ・写真を Claude に渡し、食事・体重・メニューの調整を記録する
 * - 毎朝、今日のメニューを作って LINE に送る
 * - アプリ（筋メシ）と筋トレ記録・食事・体重・メニューを同期する
 *
 * 秘密の値（APIキーなど）はコードに書かず、スクリプト プロパティに入れる（メニュー「筋メシ → 初期設定」）。
 */

const TZ = 'Asia/Tokyo';
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
const CLAUDE_VERSION = '2026-10-21';
const LINE_API = 'https://api.line.me/v2/bot';
const LINE_DATA_API = 'https://api-data.line.me/v2/bot';

const DEFAULTS = {
  MODEL_PLAN: 'claude-opus-5-5',   // 朝のメニュー・組み直し（質を優先）
  MODEL_CHAT: 'claude-haiku-5-5',  // ふだんのやりとり・食事の見積もり（安さを優先）
  EFFORT_PLAN: 'medium',
  EFFORT_CHAT: 'medium',
  MORNING_HOUR: '7',
};

/* 拒否されたときにサーバー側で別モデルへ切り替える指定（fallbacks）が使えるモデル */
const FALLBACK_MODELS = ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'];

const SHEETS = {
  meals: ['id', 'date', 'time', 'name', 'kcal', 'p', 'f', 'c', 'note', 'src', 'createdAt'],
  weights: ['date', 'kg', 'bf', 'createdAt'],
  workouts: ['date', 'json', 'updatedAt'],
  plans: ['date', 'json', 'updatedAt'],
  chat: ['ts', 'role', 'text'],
  memory: ['id', 'text', 'createdAt'],
  kv: ['key', 'json', 'updatedAt'],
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
  if (last > 1) sh.getRange(2, 1, last - 1, head.length).clearContent();
  if (!objs.length) return;
  const vals = objs.map(function (o) { return head.map(function (h) { return o[h] == null ? '' : o[h]; }); });
  sh.getRange(2, 1, vals.length, head.length).setValues(vals);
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

/* from 以降の筋トレ記録を、アプリから届いた内容で入れ替える（アプリが正） */
function saveWorkoutWindow_(from, days) {
  const keep = rows_('workouts')
    .map(function (r) { return { date: cellDate_(r.date), json: String(r.json), updatedAt: String(r.updatedAt) }; })
    .filter(function (r) { return isDate_(r.date) && r.date < from; });
  const ts = stamp_();
  Object.keys(days).filter(isDate_).forEach(function (d) {
    if (d < from) return;
    keep.push({ date: d, json: JSON.stringify(days[d]), updatedAt: ts });
  });
  keep.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  replaceAll_('workouts', keep);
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
    lineLoading_(uid);
    lineSend_(ev.replyToken, uid, withLock_(function () { return chatTurn_({ text: t }); }));
    return;
  }
  if (m.type === 'image') {
    lineLoading_(uid);
    const img = lineImage_(m.id);
    lineSend_(ev.replyToken, uid, withLock_(function () { return chatTurn_({ text: '', image: img }); }));
    return;
  }
  lineSend_(ev.replyToken, uid, [textMsg_('いまは文章と写真だけ受け取れるよ。食事は写真でも「ビール2杯と唐揚げ」みたいな文章でもOK！')]);
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(50000);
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
  if (res.getResponseCode() !== 200) throw new Error('LINE content ' + res.getResponseCode());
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
    '・食事は写真でも文章でもOK（例: ビール2杯と唐揚げ）',
    '・体重は数字だけでOK（例: 64.8）',
    '・体調や予定も教えて（例: 肩が痛い／今日は30分だけ／今日は休む）',
    '・「接続コード」でアプリとつなぐコードを出すよ',
  ].join('\n');
}
function welcomeMessages_() {
  const msgs = [textMsg_('はじめまして、筋メシのトレーナーです💪\nこれから毎朝メニューを送るね。\n\n' + helpText_() + '\n\nまずは、目標（減量・増量など）、ジムに行ける曜日と時間、痛めている所があれば教えて！')];
  return msgs.concat(connectCode_() ? connectMessages_() : []);
}

/* ================= Claude ================= */

/* JSON だけを返させる呼び出し。content は文字列か content ブロックの配列 */
function claude_(opt) {
  const key = prop_('CLAUDE_API_KEY');
  if (!key) throw new Error('NO_API_KEY');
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
      lastErr = err;
      Utilities.sleep(1500 * (attempt + 1));
      continue;
    }
    const code = res.getResponseCode();
    const raw = res.getContentText();
    let data = null;
    try { data = JSON.parse(raw); } catch (e) { data = null; }
    if (code === 200 && data) {
      if (data.stop_reason === 'refusal') throw new Error('REFUSAL');
      if (data.stop_reason === 'max_tokens') throw new Error('MAX_TOKENS');
      const text = (data.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
      return JSON.parse(text);
    }
    const etype = data && data.error ? data.error.type : '';
    const emsg = data && data.error ? data.error.message : raw.slice(0, 300);
    lastErr = new Error('Claude ' + code + ' ' + etype + ': ' + emsg);
    if (code === 400 && useFallback && /fallback/i.test(emsg)) { useFallback = false; continue; } // 併用できない組み合わせなら外して送り直す
    if (code === 429 || code >= 500) { Utilities.sleep(2000 * (attempt + 1)); continue; }
    throw lastErr; // 400・401・403 などは送り直しても変わらない
  }
  throw lastErr || new Error('Claude: failed');
}

/* ---------- スキーマ ---------- */

const CHAT_SCHEMA = {
  type: 'object', additionalProperties: false,
  required: ['reply', 'meals_add', 'meals_remove', 'weights', 'memory_add', 'memory_remove', 'replan_date', 'replan_request', 'plan_confirmed'],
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
  'あなたは、ひとりのクライアントを専属で見ているパーソナルトレーナーです。やりとりは LINE で行います。',
  'クライアントは筋トレの記録をアプリで付けていて、その記録・食事・体重があなたに共有されます。',
  '',
  '大事にすること:',
  '- 目的（減量・維持・増量）に向けて、続けられる形で成果を出すこと。無理をさせてケガや挫折につなげない。',
  '- 記録という事実に基づいて話す。分からないことは推測で断定せず、短く聞く。',
  '- 痛み・強い疲労・睡眠不足・飲酒の翌日などは、強度を下げる・部位を変える・休む・有酸素だけにする、といった調整を自分から提案する。',
  '- 鋭い痛みやしびれ、数日続く痛みには、トレーニングでの対処を勧めず医療機関の受診を勧める。',
  '',
  '話し方:',
  '- LINE のメッセージなので短く。親しみやすい、くだけた丁寧さで。説教や長い解説はしない。',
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
  '該当しない配列は空にしてください。',
].join('\n');

const PLAN_RULES = [
  '対象日のメニューを決めて JSON で返してください。',
  '',
  '考え方:',
  '- まず「今日はトレーニングする日か、休む日か、有酸素だけの日か」を、直近の記録（頻度・部位ごとの間隔・前回の出来）と、覚えていること、依頼の条件から判断する。',
  '- 部位は中2〜3日あけて週2回ほど刺激するのが目安。大きい筋肉の多関節種目を先に、単関節種目を後に。',
  '- 重量と回数は前回の実績を基準に、少しずつ伸ばす（全セットで狙いの回数に届いていたら重量を一段上げる、届いていなければ同じ重量で回数を狙う）。記録が無い種目は控えめに始める。',
  '- 時間に収める（筋トレ1種目3セットで約10分が目安）。指定がなければ45〜60分。',
  '- 減量中は重量を保つことを優先し、増量中はボリュームを少しずつ増やす。数週間伸び続けて疲労が溜まっていそうなら軽めの週を挟む。',
  '- 依頼の条件（痛い部位を避ける、時間、休みたい、など）は最優先で守る。',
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

function profileText_(profile) {
  if (!profile) return '（アプリとまだ同期していない）';
  const t = profile.targets || {};
  const L = ['目的: ' + (GOAL_JA[profile.goal] || '未設定') + ' / 設定上の体重: ' + (profile.weight || '?') + 'kg'];
  if (t.kcal) L.push('1日の目標: ' + t.kcal + 'kcal・P' + t.p + 'g・F' + t.f + 'g・C' + t.c + 'g');
  if (profile.gym) L.push('通っているジム: ' + profile.gym);
  if (profile.body) L.push('体組成の測定: ' + profile.body);
  return L.join('\n');
}

function planText_(plan) {
  if (!plan) return '';
  const L = [];
  if (plan.opening) L.push(plan.opening, '');
  if (plan.type === 'rest') {
    L.push('【' + (plan.title || '今日は休養日') + '】');
  } else {
    L.push('【' + (plan.type === 'cardio' ? '有酸素' : 'メニュー') + '】' + (plan.title || '') + (plan.minutes ? '（約' + plan.minutes + '分）' : ''));
  }
  (plan.items || []).forEach(function (it, i) {
    L.push((i + 1) + '. ' + it.name + (it.sets && it.sets.length ? ' ' + setsText_(it.sets, it.unit) : ''));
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

  const from = addDays_(today, -21);
  const lines = Object.keys(workouts).filter(function (d) { return d >= from && d <= today; }).sort()
    .map(function (d) { return workoutLine_(d, workouts[d]); }).filter(Boolean);
  L.push('', '## 直近3週間のトレーニング実績（完了したセットのみ）', lines.length ? lines.join('\n') : '（記録なし）');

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

function chatTurn_(input) {
  const ctx = contextBlocks_(null);
  const said = input.image ? (input.text || '（写真を1枚送信）') : input.text;
  const userText = [
    ctx.text,
    '', '## 直近のやりとり', chatLog_(12) || '（なし）',
    '', '## いま届いたメッセージ', said,
  ].join('\n');
  const content = input.image
    ? [{ type: 'image', source: { type: 'base64', media_type: input.image.mediaType, data: input.image.data } }, { type: 'text', text: userText }]
    : userText;

  let out;
  try {
    out = claude_({ model: prop_('MODEL_CHAT'), effort: prop_('EFFORT_CHAT'), system: PERSONA + '\n\n' + CHAT_RULES, content: content, schema: CHAT_SCHEMA, maxTokens: 8000 });
  } catch (err) {
    logErr_('chat', err);
    return [textMsg_(errorReply_(err))];
  }

  chatAppend_('user', said);
  const today = ctx.today;
  const now = nowTime_();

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

  let reply = String(out.reply || '').trim() || '了解！';
  if (added.length || removeIds.length) {
    const footer = dayFooter_(added.length ? added[added.length - 1].date : today, ctx.profile);
    if (footer) reply += '\n\n' + footer;
  }
  const messages = [textMsg_(reply)];
  let logText = reply;

  // メニューの作り直し
  const request = String(out.replan_request || '').trim();
  if (request) {
    const date = isDate_(out.replan_date) && out.replan_date >= today ? out.replan_date : today;
    try {
      const plan = makePlan_(date, request, 'chat');
      const text = planText_(plan);
      messages.push(textMsg_(text, date === today ? ['これでOK', 'もう少し軽めに', '今日は休む'] : null));
      logText += '\n' + text;
    } catch (err) {
      logErr_('replan', err);
      messages.push(textMsg_('ごめん、メニューの組み直しに失敗した🙏 もう一度送ってみて。'));
    }
  } else if (out.plan_confirmed && ctx.plans[today] && ctx.plans[today].status !== 'confirmed') {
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
  if (m === 'NO_API_KEY') return 'まだ Claude の APIキーが入っていないみたい。スプレッドシートのメニュー「筋メシ → 初期設定」で入れてね。';
  if (m === 'IMAGE_TOO_LARGE') return '写真が大きすぎて読めなかった🙏 もう一度、ふつうの画質で送ってみて。';
  if (/Claude 401|authentication/.test(m)) return 'APIキーが正しくないみたい。「筋メシ → 初期設定」で入れ直してね。';
  if (/billing|credit/i.test(m)) return 'APIのクレジット残高が足りないみたい。Claude Console で残高を確認してね。';
  return 'ごめん、いま返事を作れなかった🙏 少し待ってからもう一度送ってみて。';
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

/* メニューを作って保存し、整えた形で返す。mode: 'morning' | 'chat' */
function makePlan_(date, request, mode) {
  const ctx = contextBlocks_(date);
  const catalog = kvGet_('catalog', []);
  const userText = [
    ctx.text,
    '', '## 部位ごとの最後のトレーニング', lastByMuscleText_(ctx.workouts, ctx.today),
    '', '## 種目ごとの直近の実績', recentBestText_(ctx.workouts, ctx.today) || '（記録なし。控えめな重量から）',
    '', '## 使える種目', catalog.length ? catalogText_(catalog) : '（アプリとまだ同期していないので一覧が無い。exId は空文字にして、一般的なジムにある種目を name で書く）',
    '', '## 直近のやりとり', chatLog_(8) || '（なし）',
    '', '## 依頼',
    '対象日: ' + date + '（' + dateJa_(date) + (date === ctx.today ? '・今日' : '') + '）',
    mode === 'morning' ? '毎朝のメッセージとして送る。opening は朝のひとことから始める。' : 'クライアントとのやりとりを受けた作り直し。opening は短く。',
    '条件: ' + (request || '特になし。記録から最適な内容を判断する'),
  ].join('\n');

  const raw = claude_({ model: prop_('MODEL_PLAN'), effort: prop_('EFFORT_PLAN'), system: PERSONA + '\n\n' + PLAN_RULES, content: userText, schema: PLAN_SCHEMA, maxTokens: 16000 });
  const plan = cleanPlan_(raw, catalog, date);
  upsert_('plans', 'date', { date: date, json: JSON.stringify(plan), updatedAt: plan.updatedAt });
  return plan;
}

function cleanPlan_(raw, catalog, date) {
  const byId = {};
  catalog.forEach(function (e) { byId[e.id] = e; });
  const type = ['training', 'cardio', 'rest'].indexOf(raw.type) >= 0 ? raw.type : 'training';
  const items = type === 'rest' ? [] : (raw.items || []).map(function (it) {
    const ex = byId[it.exId] || null;
    const name = ex ? ex.name : String(it.name || '').trim();
    if (!name) return null;
    const unit = ex ? ex.unit : '';
    const sets = (it.sets || []).slice(0, 10).map(function (s) {
      const w = num_(s.w), r = num_(s.r);
      return { w: w > 0 && unit !== 'bw' ? r1_(w) : null, r: r > 0 ? r1_(r) : null };
    }).filter(function (s) { return s.r != null || s.w != null; });
    return { exId: ex ? ex.id : null, name: name, unit: unit, sets: sets, note: String(it.note || '').slice(0, 120) };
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
    const today = today_();
    const existing = plansAll_()[today];
    const request = existing ? '前日までに決めていた予定（今日のメニュー欄）を基本にして、直近の記録に合わせて整える' : '';
    const plan = withLock_(function () { return makePlan_(today, request, 'morning'); });
    const text = planText_(plan);
    const quick = plan.type === 'rest'
      ? ['了解、休む', 'やっぱり動きたい', '有酸素だけやる']
      : ['これでOK', 'もう少し軽めに', '30分で終わらせたい', '今日は休む', '有酸素だけにする'];
    linePush_(uid, [textMsg_(text, quick)]);
    chatAppend_('assistant', text);
  } catch (err) {
    logErr_('morning', err);
    try { linePush_(uid, [textMsg_('おはよう！今朝はメニューをうまく作れなかった🙏 「今日のメニュー作って」と送ってくれたら作り直すね。')]); } catch (e2) { /* 送れなければ諦める */ }
  }
}

function installTrigger_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'morningJob') ScriptApp.deleteTrigger(t);
  });
  const hour = Math.min(23, Math.max(0, Math.round(num_(prop_('MORNING_HOUR')))));
  ScriptApp.newTrigger('morningJob').timeBased().atHour(hour).nearMinute(0).everyDays(1).inTimezone(TZ).create();
  return hour;
}

/* ================= スプレッドシートのメニュー ================= */

function onOpen() {
  SpreadsheetApp.getUi().createMenu('筋メシ')
    .addItem('初期設定', 'setup')
    .addItem('Webhook URL とアプリの接続コードを表示', 'showKeys')
    .addItem('朝のメッセージの時刻を変える', 'changeMorningHour')
    .addItem('接続テスト（Claude と LINE）', 'selfTest')
    .addItem('いますぐ朝のメッセージを送る', 'morningJob')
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
  if (!askProp_(ui, '1/3 ウェブアプリの URL', 'WEB_URL', '「デプロイ」で表示された URL（https://script.google.com/macros/s/…/exec）を貼ってください。')) return;
  if (!askProp_(ui, '2/3 LINE のチャネルアクセストークン', 'LINE_TOKEN', 'LINE Developers の「Messaging API設定」で発行した長期トークンを貼ってください。後で入れるなら空のままOK。')) return;
  if (!askProp_(ui, '3/3 Claude の APIキー', 'CLAUDE_API_KEY', 'sk-ant- で始まるキーを貼ってください。後で入れるなら空のままOK。')) return;
  if (!props_().getProperty('HOOK_KEY')) setProp_('HOOK_KEY', randomKey_());
  if (!props_().getProperty('APP_TOKEN')) setProp_('APP_TOKEN', randomKey_() + randomKey_());
  const hour = installTrigger_();
  showKeys('設定を保存しました。毎朝 ' + hour + ' 時ごろにメニューを送ります。');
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
  try {
    const out = claude_({
      model: prop_('MODEL_CHAT'), effort: 'low', system: '接続テストです。', content: 'ok という文字だけを返してください。', maxTokens: 2000,
      schema: { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'string' } } },
    });
    L.push('Claude（' + prop_('MODEL_CHAT') + '）: OK ' + JSON.stringify(out));
  } catch (err) { L.push('Claude: NG ' + err.message); }
  try {
    const res = UrlFetchApp.fetch(LINE_API + '/info', { headers: { Authorization: 'Bearer ' + prop_('LINE_TOKEN') }, muteHttpExceptions: true });
    L.push('LINE: ' + (res.getResponseCode() === 200 ? 'OK ' + JSON.parse(res.getContentText()).displayName : 'NG ' + res.getResponseCode()));
  } catch (err) { L.push('LINE: NG ' + err.message); }
  L.push('LINE の持ち主: ' + (prop_('LINE_USER_ID') ? '登録済み' : '未登録（LINE でボットに何か送ると登録されます）'));
  L.push('メニュー作成モデル: ' + prop_('MODEL_PLAN'));
  ui.alert(L.join('\n'));
}
