/* gas/Code.gs のテスト。Google Apps Script の部品（シート・通信など）を模して Node で動かす。
   Claude と LINE への通信はすべてモックなので、APIキーは不要。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ok = [], fail = [];
const check = (cond, label) => { (cond ? ok : fail).push(label); console.log(`${cond ? '✅' : '❌'} ${label}`); };

/* ---------- Apps Script のモック ---------- */
function makeEnv() {
  const sheets = {};            // name -> 2次元配列（1行目は見出し）
  const props = {};
  const cache = {};
  const calls = { claude: [], gemini: [], line: [], triggers: [] };
  const handlers = { claude: [], gemini: [], lineReplyStatus: 200, lineContentStatus: 200, locked: false };

  const makeSheet = (name) => {
    const data = sheets[name] = [];
    const range = (r, c, nr, nc) => ({
      getValues: () => { const out = []; for (let i = 0; i < nr; i++) { const row = data[r - 1 + i] || []; out.push(Array.from({ length: nc }, (_, j) => row[c - 1 + j] === undefined ? '' : row[c - 1 + j])); } return out; },
      setValues: (vals) => { vals.forEach((row, i) => { const t = data[r - 1 + i] = data[r - 1 + i] || []; row.forEach((v, j) => { t[c - 1 + j] = v; }); }); },
      setNumberFormat: () => {},
      clearContent: () => { for (let i = 0; i < nr; i++) data[r - 1 + i] = []; while (data.length && !(data[data.length - 1] || []).some(v => v !== '' && v != null)) data.pop(); },
    });
    return {
      getRange: range,
      getLastRow: () => data.length,
      getMaxRows: () => 1000,
      setFrozenRows: () => {},
      appendRow: (row) => { data.push(row.slice()); },
      deleteRow: (r) => { data.splice(r - 1, 1); },
      deleteRows: (r, n) => { data.splice(r - 1, n); },
    };
  };
  const sheetObjs = {};
  const ss = {
    getSheetByName: (n) => sheetObjs[n] || null,
    insertSheet: (n) => (sheetObjs[n] = makeSheet(n)),
  };

  const res = (code, body, extra = {}) => ({
    getResponseCode: () => code,
    getContentText: () => typeof body === 'string' ? body : JSON.stringify(body),
    getBlob: () => ({ getBytes: () => extra.bytes || [1, 2, 3], getContentType: () => extra.type || 'image/jpeg' }),
  });

  const fmt = (d, pattern) => {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .formatToParts(d).reduce((a, x) => (a[x.type] = x.value, a), {});
    const hh = p.hour === '24' ? '00' : p.hour;
    return pattern.replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day).replace('HH', hh).replace('mm', p.minute).replace('ss', p.second);
  };

  let uuid = 0;
  const ctx = {
    console,
    SpreadsheetApp: { getActiveSpreadsheet: () => ss, getUi: () => { throw new Error('UI はテストでは使わない'); } },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k in props ? props[k] : null), setProperty: (k, v) => { props[k] = String(v); }, deleteProperty: k => { delete props[k]; } }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, tryLock: () => !handlers.locked, releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (s) => ({ body: s, setMimeType() { return this; } }),
    },
    HtmlService: {},
    ScriptApp: {
      getProjectTriggers: () => calls.triggers.map(t => ({ getHandlerFunction: () => t.fn, _t: t })),
      deleteTrigger: (t) => { calls.triggers.splice(calls.triggers.indexOf(t._t), 1); },
      newTrigger: (fn) => { const t = { fn }; const b = { timeBased: () => b, atHour: (h) => (t.hour = h, b), nearMinute: () => b, everyDays: () => b, everyMinutes: (m) => (t.every = m, b), inTimezone: (z) => (t.tz = z, b), create: () => { calls.triggers.push(t); } }; return b; },
    },
    Utilities: {
      formatDate: (d, tz, p) => fmt(d, p),
      getUuid: () => `0000${(++uuid).toString(16).padStart(4, '0')}-aaaa-bbbb-cccc-ddddeeeeffff`,
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
      base64EncodeWebSafe: (s) => Buffer.from(s, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      sleep: () => {},
    },
    UrlFetchApp: {
      fetch: (url, opt = {}) => {
        const payload = opt.payload ? JSON.parse(opt.payload) : null;
        if (url.includes('api.anthropic.com')) {
          calls.claude.push({ url, headers: opt.headers, body: payload });
          const h = handlers.claude.shift();
          if (!h) throw new Error('Claude のモックが足りない');
          if (h.status && h.status !== 200) return res(h.status, { type: 'error', error: { type: h.type || 'api_error', message: h.message || 'x' } });
          return res(200, { model: payload.model, stop_reason: h.stop || 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(h.json) }] });
        }
        if (url.includes('generativelanguage.googleapis.com')) {
          const model = decodeURIComponent(url.split('/models/')[1].split(':')[0]);
          calls.gemini.push({ url, model, headers: opt.headers, body: payload });
          const h = handlers.gemini.shift();
          if (!h) throw new Error('Gemini のモックが足りない');
          if (h.throws) throw new Error(h.throws);
          if (h.status && h.status !== 200) return res(h.status, { error: { code: h.status, message: h.message || 'x', status: 'X' } });
          if (h.raw) return res(200, h.raw);
          const text = h.text !== undefined ? h.text : JSON.stringify(h.json);
          return res(200, { candidates: [{ content: { role: 'model', parts: [{ text: '考え中', thought: true }, { text }] }, finishReason: h.finish || 'STOP' }] });
        }
        if (url.includes('/message/reply')) { calls.line.push({ kind: 'reply', body: payload, status: handlers.lineReplyStatus }); return res(handlers.lineReplyStatus, {}); }
        if (url.includes('/message/push')) { calls.line.push({ kind: 'push', body: payload }); return res(200, {}); }
        if (url.includes('/chat/loading/start')) { calls.line.push({ kind: 'loading', body: payload }); return res(202, {}); }
        if (url.includes('api-data.line.me')) { calls.line.push({ kind: 'content', url }); return res(handlers.lineContentStatus, '', { bytes: [0xff, 0xd8, 0xff], type: 'image/jpeg' }); }
        throw new Error('想定外の通信: ' + url);
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'gas', 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  ctx.now_ = () => new Date('2026-12-02T09:30:00+09:00'); // 水曜の朝に固定
  return { ctx, sheets, props, calls, handlers };
}

const TODAY = '2026-12-02';
const CHAT_BASE = { reply: '了解！', meals_add: [], meals_remove: [], weights: [], memory_add: [], memory_remove: [], replan_date: '', replan_request: '', plan_confirmed: false };
const PLAN_BASE = {
  type: 'training', title: '胸・三頭', minutes: 50, opening: 'おはよう！', rationale: '胸は4日あいているので今日やろう。',
  items: [
    { exId: 'px01', name: 'ベンチプレス', sets: [{ w: 62.5, r: 8 }, { w: 62.5, r: 8 }, { w: 62.5, r: 8 }], note: '前回より2.5kg上げる' },
    { exId: 'zz99', name: '存在しない種目', sets: [{ w: 10, r: 10 }], note: '' },
    { exId: '', name: '胸のストレッチ', sets: [], note: '' },
    { exId: 'px07', name: '腕立て伏せ', sets: [{ w: 20, r: 15 }], note: '' },
  ],
  advice: '肩甲骨を寄せて。', question: 'これでいく？',
};
const CATALOG = [
  { id: 'px01', name: 'ベンチプレス', muscle: 'chest', unit: 'kg' },
  { id: 'px07', name: '腕立て伏せ', muscle: 'chest', unit: 'bw' },
  { id: 'px20', name: 'スクワット', muscle: 'legs', unit: 'kg' },
];

const post = (env, body, k) => env.ctx.doPost({ postData: { contents: JSON.stringify(body) }, parameter: k === undefined ? {} : { k } });
const lineText = (text, id = 'e' + Math.random(), user = 'U_owner') => ({ events: [{ type: 'message', webhookEventId: id, replyToken: 'rt-' + id, source: { type: 'user', userId: user }, message: { type: 'text', id: 'm1', text } }] });
const lineImage = (id = 'e' + Math.random()) => ({ events: [{ type: 'message', webhookEventId: id, replyToken: 'rt-' + id, source: { type: 'user', userId: 'U_owner' }, message: { type: 'image', id: 'img9', contentProvider: { type: 'line' } } }] });
const rowsOf = (env, name) => (env.sheets[name] || []).slice(1).filter(r => r && r.length && r[0] !== '' && r[0] != null);
const lastLine = (env) => env.calls.line.filter(c => c.kind === 'reply' || c.kind === 'push').pop();

function ready(opts = {}) {
  const env = makeEnv();
  Object.assign(env.props, { HOOK_KEY: 'hook', APP_TOKEN: 'apptoken', LINE_TOKEN: 'line-token', CLAUDE_API_KEY: 'sk-test', WEB_URL: 'https://script.google.com/macros/s/X/exec' });
  if (opts.owner !== false) env.props.LINE_USER_ID = 'U_owner';
  if (opts.gemini) {
    env.props.GEMINI_API_KEY = 'AIza-test';
    if (!opts.claude) delete env.props.CLAUDE_API_KEY;
  }
  return env;
}
/* Gemini が混んでいる（3モデル×2回 = 6回とも 503） */
const geminiBusy = (env) => { for (let i = 0; i < 6; i++) env.handlers.gemini.push({ status: 503, message: 'The model is overloaded.' }); };
const at = (env, iso) => { env.ctx.now_ = () => new Date(iso); };
const texts = (call) => call.body.messages.map(m => m.text);
const sync = (env, extra = {}) => JSON.parse(post(env, Object.assign({ action: 'sync', token: 'apptoken' }, extra)).body);

/* ================= テスト ================= */

/* --- 入口の守り --- */
{
  const env = ready();
  check(post(env, lineText('こんにちは'), 'wrong').body === 'ng', 'Webhook: 合言葉が違うと受け付けない');
  check(post(env, lineText('こんにちは')).body === 'ng', 'Webhook: 合言葉なしも受け付けない');
  check(env.calls.claude.length === 0 && env.calls.line.length === 0, 'Webhook: 弾いたときは何も通信しない');
  check(post(env, { events: [] }, 'hook').body === 'ok', 'Webhook: LINE の疎通確認（空のイベント）に ok を返す');
  check(JSON.parse(post(env, { action: 'sync', token: 'bad' }).body).error === 'auth', 'アプリ: トークンが違うと同期できない');
  check(JSON.parse(env.ctx.doPost({ postData: { contents: '{' }, parameter: {} }).body).error === 'bad_json', '壊れたJSONは弾く');
}

/* --- 最初の1通で持ち主を登録 --- */
{
  const env = ready({ owner: false });
  post(env, lineText('はじめまして', 'e1', 'U_me'), 'hook');
  check(env.props.LINE_USER_ID === 'U_me', '最初に話しかけた人が持ち主になる');
  const m = lastLine(env);
  check(m.kind === 'reply' && /トレーナー/.test(m.body.messages[0].text), '最初の1通にはあいさつを返す');
  check(m.body.messages.some(x => /^KM1\./.test(x.text)), 'あいさつと一緒にアプリの接続コードを送る');
  check(env.calls.claude.length === 0, 'あいさつでは Claude を呼ばない');
  const n = env.calls.line.length;
  post(env, lineText('やあ', 'e2', 'U_other'), 'hook');
  check(env.calls.line.length === n && env.calls.claude.length === 0, '持ち主以外のメッセージには反応しない');
}

/* --- 接続コード --- */
{
  const env = ready();
  post(env, lineText('接続コード'), 'hook');
  const code = lastLine(env).body.messages.find(x => /^KM1\./.test(x.text)).text;
  const dec = JSON.parse(Buffer.from(code.slice(4).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
  check(dec.u === 'https://script.google.com/macros/s/X/exec' && dec.t === 'apptoken', '接続コードに URL とトークンが入っている');
}

/* --- 食事を文章で記録 --- */
{
  const env = ready();
  sync(env, { profile: { goal: 'cut', weight: 68, targets: { kcal: 2200, p: 130, f: 60, c: 270 } } });
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '記録したよ。唐揚げとビールで約900kcal。', meals_add: [{ date: TODAY, time: '19:30', name: '唐揚げ、ビール2杯', kcal: 900.4, p: 35, f: 40, c: 60, note: 'ビールは中ジョッキ想定' }] }) });
  post(env, lineText('夜にビール2杯と唐揚げ'), 'hook');
  const rows = rowsOf(env, 'meals');
  check(rows.length === 1 && rows[0][1] === TODAY && rows[0][2] === '19:30' && rows[0][3] === '唐揚げ、ビール2杯' && rows[0][4] === 900, '文章の食事がシートに記録される');
  check(rows[0][9] === 'text', '記録元は text');
  const req = env.calls.claude[0];
  check(req.body.model === 'claude-haiku-5-5', 'やりとりは Haiku 5.5 で行う');
  check(req.headers['anthropic-version'] === '2026-10-21' && req.headers['x-api-key'] === 'sk-test', 'Claude へのヘッダーが正しい');
  check(!('fallbacks' in req.body) && !req.headers['anthropic-beta'], 'Haiku には fallbacks を付けない');
  check(req.body.output_config.format.type === 'json_schema' && req.body.output_config.effort === 'medium', '構造化出力と effort を指定している');
  check(!('temperature' in req.body) && !('thinking' in req.body), 'temperature・thinking は送らない');
  check(/夜にビール2杯と唐揚げ/.test(req.body.messages[0].content) && /1日の目標: 2200kcal/.test(req.body.messages[0].content), '文脈にメッセージと目標が入っている');
  const m = lastLine(env);
  check(m.kind === 'reply' && /記録したよ/.test(m.body.messages[0].text), '返信で送る（通数に数えられない）');
  check(/📊 今日: 900 \/ 2,200kcal・タンパク質 35 \/ 130g/.test(m.body.messages[0].text), '今日の合計はコード側で正確に付ける');
  check(env.calls.line.some(c => c.kind === 'loading'), '考え中の表示を出す');
  const chat = rowsOf(env, 'chat');
  check(chat.length === 2 && chat[0][1] === 'user' && chat[1][1] === 'assistant', 'やりとりを記録する');

  // 2通目: 直前のやりとりと食事の id が文脈に入る
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '直したよ。', meals_remove: [rows[0][0]], meals_add: [{ date: 'x', time: 'y', name: '唐揚げ5個、ビール2杯', kcal: 1100, p: 45, f: 55, c: 65, note: '' }] }) });
  post(env, lineText('唐揚げは5個だった'), 'hook');
  const c2 = env.calls.claude[1].body.messages[0].content;
  check(c2.includes('[' + rows[0][0] + ']') && /クライアント: 夜にビール2杯と唐揚げ/.test(c2), '2通目の文脈に食事の id と直前のやりとりが入る');
  const after = rowsOf(env, 'meals');
  check(after.length === 1 && after[0][3] === '唐揚げ5個、ビール2杯', '訂正: 古い記録を消して新しい内容を入れる');
  check(after[0][1] === TODAY && /^\d{2}:\d{2}$/.test(after[0][2]), '日付や時刻が不正なら今の日時で補う');
  check(/📊 今日: 1,100 \/ 2,200kcal/.test(lastLine(env).body.messages[0].text), '訂正後の合計が返信に付く');
}

/* --- 写真で記録 --- */
{
  const env = ready();
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '鶏むね定食だね。', meals_add: [{ date: TODAY, time: '12:10', name: '鶏むね定食', kcal: 650, p: 50, f: 12, c: 80, note: '' }] }) });
  post(env, lineImage(), 'hook');
  const content = env.calls.claude[0].body.messages[0].content;
  check(Array.isArray(content) && content[0].type === 'image' && content[0].source.type === 'base64' && content[0].source.media_type === 'image/jpeg' && content[0].source.data === Buffer.from([0xff, 0xd8, 0xff]).toString('base64'), '写真を base64 で Claude に渡す');
  check(env.calls.line.some(c => c.kind === 'content' && /api-data\.line\.me\/v2\/bot\/message\/img9\/content/.test(c.url)), '写真は LINE のコンテンツAPIから取る');
  check(rowsOf(env, 'meals')[0][9] === 'photo', '記録元は photo');
  check(/📊 今日: 650kcal・タンパク質 50g/.test(lastLine(env).body.messages[0].text), '目標が未設定なら合計だけを付ける');
}

/* --- 体重・覚えること --- */
{
  const env = ready();
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '64.8kgね。', weights: [{ date: TODAY, kg: 64.84, bf: 0 }], memory_add: ['右肩に古傷がある', ''] }) });
  post(env, lineText('64.8 右肩は昔痛めた'), 'hook');
  check(JSON.stringify(rowsOf(env, 'weights').map(r => [r[0], r[1], r[2]])) === JSON.stringify([[TODAY, 64.8, '']]), '体重が記録される（体脂肪率なしは空）');
  const mem = rowsOf(env, 'memory');
  check(mem.length === 1 && mem[0][0] === 'm1' && mem[0][1] === '右肩に古傷がある', '覚えることが保存される（空は捨てる）');
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { weights: [{ date: TODAY, kg: 65.1, bf: 17.2 }, { date: TODAY, kg: 650, bf: 0 }], memory_remove: ['m1'], memory_add: ['右肩は完治した'] }) });
  post(env, lineText('測り直したら65.1、体脂肪17.2。肩はもう治った'), 'hook');
  check(env.calls.claude[1].body.messages[0].content.includes('m1: 右肩に古傷がある'), '覚えていることが次の文脈に入る');
  const w = rowsOf(env, 'weights');
  check(w.length === 1 && w[0][1] === 65.1 && w[0][2] === 17.2, '同じ日の体重は上書き。ありえない値は捨てる');
  const mem2 = rowsOf(env, 'memory');
  check(mem2.length === 1 && mem2[0][0] === 'm2' && mem2[0][1] === '右肩は完治した', '古い記憶を消して新しく覚える');
}

/* --- アプリの同期 --- */
{
  const env = ready();
  const days = {
    '2026-11-28': { entries: [{ exId: 'px01', name: 'ベンチプレス', muscle: 'chest', unit: 'kg', sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 8, done: true }, { w: 60, r: 6, done: false }] }], memo: '' },
    '2026-11-30': { entries: [{ exId: 'px20', name: 'スクワット', muscle: 'legs', unit: 'kg', sets: [{ w: 80, r: 5, done: true }] }], memo: '膝が少し気になる' },
  };
  let r = sync(env, { profile: { goal: 'gain', weight: 66, targets: { kcal: 2600, p: 140, f: 70, c: 330 }, gym: 'LifeFit' }, catalog: CATALOG, workouts: { from: '2026-10-28', days } });
  check(r.ok && r.today === TODAY && r.lineLinked === true, '同期が成功し、今日の日付と連携状態を返す');
  check(rowsOf(env, 'workouts').length === 2, '筋トレ記録が保存される');
  // 1日消して送り直す → サーバーからも消える。期間より前の記録は残る
  // 期間より前の記録（ベンチプレス・腕立て伏せをやったことがある）
  env.sheets.workouts.push(['2026-09-01', JSON.stringify({ entries: [
    { exId: 'px01', name: 'ベンチプレス', muscle: 'chest', unit: 'kg', sets: [{ w: 55, r: 8, done: true }] },
    { exId: 'px07', name: '腕立て伏せ', muscle: 'chest', unit: 'bw', sets: [{ w: 0, r: 15, done: true }] },
  ] }), 'old']);
  delete days['2026-11-28'];
  sync(env, { workouts: { from: '2026-10-28', days } });
  check(JSON.stringify(rowsOf(env, 'workouts').map(x => x[0])) === JSON.stringify(['2026-09-01', '2026-11-30']), '期間内はアプリの内容で入れ替え、期間より前は残す');

  // シートが日付・時刻を自動変換していても読める
  const D = (iso) => vm.runInContext(`new Date('${iso}')`, env.ctx); // スクリプト側の Date で作る（シートが返す値と同じ扱いにする）
  env.ctx.sheet_('meals').appendRow(['a1', D('2026-12-01T00:00:00+09:00'), D('1899-12-30T12:30:00+09:00'), '昨日の昼', '700', '40', '20', '80', '', 'text', '']);
  env.ctx.sheet_('meals').appendRow(['a0', '2026-12-01', '8:05', '昨日の朝', 400, 20, 10, 50, '', 'text', '']);
  env.ctx.sheet_('meals').appendRow(['old', '2026-01-01', '08:00', '古い記録', 1, 1, 1, 1, '', 'text', '']);
  env.ctx.sheet_('weights').appendRow([D('2026-12-01T00:00:00+09:00'), '66.2', '', '']);
  env.ctx.sheet_('plans').appendRow([TODAY, JSON.stringify({ date: TODAY, type: 'rest', title: '休養日', items: [] }), '']);
  env.ctx.sheet_('plans').appendRow(['2026-10-01', JSON.stringify({ date: '2026-10-01', type: 'rest', items: [] }), '']);
  r = sync(env);
  check(JSON.stringify(Object.keys(r.meals)) === JSON.stringify(['2026-12-01']) && r.meals['2026-12-01'].length === 2, '食事は直近60日分を日付ごとに返す（古いものは返さない）');
  check(r.meals['2026-12-01'][0].name === '昨日の朝' && r.meals['2026-12-01'][0].time === '08:05' && r.meals['2026-12-01'][1].time === '12:30' && r.meals['2026-12-01'][1].kcal === 700, 'セルが日付・時刻に変換されていても正しく読み、時刻順に並べる');
  check(r.weights.length === 1 && r.weights[0].date === '2026-12-01' && r.weights[0].kg === 66.2 && r.weights[0].bf === null, '体重を返す');
  check(JSON.stringify(Object.keys(r.plans)) === JSON.stringify([TODAY]), 'メニューは直近2週間分を返す');

  /* --- メニューの作り直し（同期済みの記録を使う） --- */
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '了解、組み直すね。', replan_date: TODAY, replan_request: '膝が気になるので脚は避けて上半身。45分' }) });
  env.handlers.claude.push({ json: PLAN_BASE });
  post(env, lineText('膝が気になるから今日は上半身にしたい'), 'hook');
  const planReq = env.calls.claude[1];
  check(planReq.body.model === 'claude-opus-5-5', 'メニュー作成は Opus 5.5 で行う');
  check(planReq.body.fallbacks === 'default' && planReq.headers['anthropic-beta'] === 'server-side-fallback-2026-07-01', 'Opus には fallbacks: default を付ける');
  const pc = planReq.body.messages[0].content;
  check(/px01: ベンチプレス（胸・重量kg×回数）/.test(pc) && /px07: 腕立て伏せ（胸・自重・回数）/.test(pc), '使える種目の一覧を渡す');
  check(/11\/30\(月\) 脚: スクワット 80kg×5回（メモ: 膝が少し気になる）/.test(pc), '直近の実績（完了セットのみ・メモつき）を渡す');
  check(/脚: 2日前/.test(pc) && /胸: 92日前/.test(pc) && /背中: 記録なし/.test(pc), '部位ごとの間隔を渡す');
  check(/条件: 膝が気になるので脚は避けて上半身。45分/.test(pc) && /目的: 増量/.test(pc), '依頼の条件とプロフィールを渡す');
  const saved = JSON.parse(rowsOf(env, 'plans').find(x => x[0] === TODAY)[1]);
  check(saved.title === '胸・三頭' && saved.status === 'proposed' && saved.items.length === 4, 'メニューが保存される（休養日の予定を上書き）');
  check(saved.items[0].exId === 'px01' && saved.items[0].sets.length === 3 && saved.items[0].sets[0].w === 62.5, '一覧にある種目は id つきで残る');
  check(saved.items[1].exId === null && saved.items[1].name === '存在しない種目', '一覧に無い id は外し、名前だけ残す');
  check(saved.items[2].exId === null && saved.items[2].name === '胸のストレッチ' && saved.items[2].sets.length === 0, '名前だけの項目（ストレッチなど）も残る');
  check(saved.items[3].sets[0].w === null && saved.items[3].sets[0].r === 15, '自重種目の重量は消す');
  const m = lastLine(env);
  check(m.body.messages.length === 2 && m.body.messages[0].text === '了解、組み直すね。', '返信は「一言」＋「新しいメニュー」の2通');
  const t = m.body.messages[1].text;
  check(/【メニュー】胸・三頭（約50分）/.test(t) && /1\. ベンチプレス 62\.5kg×8回×3セット/.test(t) && /└ 前回より2\.5kg上げる/.test(t) && /4\. 腕立て伏せ 15回/.test(t), 'メニューの本文はコード側で組み立てる');
  check(m.body.messages[1].quickReply.items.map(i => i.action.text).includes('これでOK'), 'メニューには選択肢ボタンを付ける');
  check(sync(env).plans[TODAY].title === '胸・三頭', '作り直したメニューがアプリに届く');

  /* --- 同意 --- */
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: 'よし、いこう！', plan_confirmed: true }) });
  post(env, lineText('これでOK'), 'hook');
  check(/【メニュー】胸・三頭/.test(env.calls.claude[2].body.messages[0].content), '今日のメニューが文脈に入っている');
  check(JSON.parse(rowsOf(env, 'plans').find(x => x[0] === TODAY)[1]).status === 'confirmed', '同意するとメニューが確定になる');
}

/* --- 毎朝のメッセージ --- */
{
  const env = ready();
  sync(env, { catalog: CATALOG });
  env.handlers.claude.push({ json: PLAN_BASE });
  env.ctx.morningJob();
  const m = lastLine(env);
  check(m.kind === 'push' && m.body.to === 'U_owner', '朝はプッシュで送る');
  check(/^おはよう！/.test(m.body.messages[0].text) && /これでいく？$/.test(m.body.messages[0].text), 'ひとこと・メニュー・問いかけの順に並ぶ');
  check(m.body.messages[0].quickReply.items.length === 5 && m.body.messages[0].quickReply.items.every(i => i.action.label.length <= 20), '選択肢ボタンが5つ（ラベル20字以内）');
  check(/毎朝のメッセージとして送る/.test(env.calls.claude[0].body.messages[0].content), '朝用の依頼として作る');
  check(rowsOf(env, 'chat').length === 1 && rowsOf(env, 'chat')[0][1] === 'assistant', '朝のメッセージもやりとりに残す');

  // 休養日
  env.handlers.claude.push({ json: Object.assign({}, PLAN_BASE, { type: 'rest', title: '休養日', minutes: 0, items: PLAN_BASE.items }) });
  env.ctx.morningJob();
  const r = lastLine(env).body.messages[0];
  check(/【休養日】/.test(r.text) && !/ベンチプレス/.test(r.text) && r.quickReply.items[0].action.text === '了解、休む', '休養日は種目を出さず、選択肢も変える');
  check(/前日までに決めていた予定/.test(env.calls.claude[1].body.messages[0].content), '前日までの予定があれば、それを基本にする');

  // 失敗したら理由を伝える
  env.handlers.claude.push({ status: 400, type: 'invalid_request_error', message: 'bad' });
  env.ctx.morningJob();
  check(/うまく作れなかった/.test(lastLine(env).body.messages[0].text), '朝の作成に失敗したら、その旨を送る');
  check(rowsOf(env, 'log').length === 1 && rowsOf(env, 'log')[0][1] === 'morning', '失敗はログに残す');

  // 持ち主が未登録なら何もしない
  const env2 = ready({ owner: false });
  env2.ctx.morningJob();
  check(env2.calls.claude.length === 0 && env2.calls.line.length === 0, '持ち主が未登録なら朝は何も送らない');
}

/* --- 通信の粘り・失敗時の返事 --- */
{
  const env = ready();
  env.handlers.claude.push({ status: 529, type: 'overloaded_error' }, { status: 429, type: 'rate_limit_error' }, { json: CHAT_BASE });
  post(env, lineText('調子どう？'), 'hook');
  check(env.calls.claude.length === 3 && lastLine(env).body.messages[0].text === '了解！', '混雑（529・429）は送り直して成功する');

  env.handlers.claude.push({ status: 401, type: 'authentication_error', message: 'invalid x-api-key' });
  post(env, lineText('もう一回'), 'hook');
  check(env.calls.claude.length === 4 && /APIキーが正しくない/.test(lastLine(env).body.messages[0].text), 'APIキーの誤りは送り直さず、理由を返す');
  check(rowsOf(env, 'chat').length === 2, '失敗した往復はやりとりに残さない');

  env.handlers.claude.push({ json: CHAT_BASE, stop: 'refusal' });
  post(env, lineText('？'), 'hook');
  check(/返事を作れなかった/.test(lastLine(env).body.messages[0].text), '拒否（refusal）のときは作れなかったと返す');

  delete env.props.CLAUDE_API_KEY;
  post(env, lineText('キーなし'), 'hook');
  check(/APIキーが入っていない/.test(lastLine(env).body.messages[0].text), 'APIキー未設定なら設定を促す');
  env.props.CLAUDE_API_KEY = 'sk-test';

  // fallbacks が使えない組み合わせなら外して送り直す
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '組み直すね', replan_request: '軽めに' }) });
  env.handlers.claude.push({ status: 400, type: 'invalid_request_error', message: 'fallbacks is not supported with this request' }, { json: PLAN_BASE });
  post(env, lineText('軽めにして'), 'hook');
  const last2 = env.calls.claude.slice(-2);
  check(last2[0].body.fallbacks === 'default' && !('fallbacks' in last2[1].body) && lastLine(env).body.messages.length === 2, 'fallbacks を断られたら、外して送り直す');

  // 返信トークンが期限切れ → プッシュで届ける
  env.handlers.lineReplyStatus = 400;
  env.handlers.claude.push({ json: CHAT_BASE });
  post(env, lineText('遅い返事'), 'hook');
  const tail = env.calls.line.slice(-2);
  check(tail[0].kind === 'reply' && tail[1].kind === 'push' && tail[1].body.to === 'U_owner', '返信が期限切れならプッシュで届ける');
  env.handlers.lineReplyStatus = 200;

  // 同じイベントの再送は処理しない
  const n = env.calls.claude.length;
  env.handlers.claude.push({ json: CHAT_BASE });
  post(env, lineText('一度だけ', 'dup1'), 'hook');
  post(env, lineText('一度だけ', 'dup1'), 'hook');
  check(env.calls.claude.length === n + 1, '同じイベントが再送されても二重に処理しない');
  env.handlers.claude.length = 0;

  // 文章・写真以外
  post(env, { events: [{ type: 'message', webhookEventId: 'st1', replyToken: 'r', source: { userId: 'U_owner' }, message: { type: 'sticker', id: 's' } }] }, 'hook');
  check(/文章と写真だけ/.test(lastLine(env).body.messages[0].text) && env.calls.claude.length === n + 1, 'スタンプなどには案内を返し、Claude は呼ばない');
}

/* ================= Gemini ================= */

/* --- Gemini でのやりとり（既定） --- */
{
  const env = ready({ gemini: true });
  sync(env, { profile: { goal: 'cut', weight: 68, targets: { kcal: 2200, p: 130, f: 60, c: 270 } } });
  env.handlers.gemini.push({ json: Object.assign({}, CHAT_BASE, { reply: '記録したよ。', meals_add: [{ date: TODAY, time: '12:00', name: '牛丼並', kcal: 650, p: 25, f: 20, c: 90, note: '' }] }) });
  post(env, lineText('昼に牛丼並'), 'hook');
  const req = env.calls.gemini[0];
  check(env.calls.claude.length === 0 && req.model === 'gemini-3.5-flash', 'AI_PROVIDER が未設定なら Gemini を使う（候補の先頭から）');
  check(req.headers['x-goog-api-key'] === 'AIza-test' && /:generateContent$/.test(req.url), 'Gemini へは APIキーをヘッダーで送る');
  const g = req.body.generationConfig;
  check(g.responseMimeType === 'application/json' && g.responseJsonSchema.required.includes('meals_add') && g.thinkingConfig.thinkingLevel === 'low', 'JSON の形を指定し、やりとりは考える深さ low');
  check(/パーソナルトレーナー/.test(req.body.systemInstruction.parts[0].text) && /昼に牛丼並/.test(req.body.contents[0].parts[0].text), 'system と文脈を Gemini の形で渡す');
  check(!('temperature' in g), 'temperature は指定しない（Gemini 3 はループすることがある）');
  check(rowsOf(env, 'meals').length === 1 && /📊 今日: 650 \/ 2,200kcal/.test(lastLine(env).body.messages[0].text), 'Gemini の返事で食事を記録し、合計を付ける');
  check(env.props.GEMINI_LAST === 'gemini-3.5-flash', '通ったモデルを覚える');

  // 写真
  env.handlers.gemini.push({ json: Object.assign({}, CHAT_BASE, { reply: 'サラダだね。' }) });
  post(env, lineImage(), 'hook');
  const parts = env.calls.gemini[1].body.contents[0].parts;
  check(parts[0].inlineData.mimeType === 'image/jpeg' && parts[0].inlineData.data === Buffer.from([0xff, 0xd8, 0xff]).toString('base64') && typeof parts[1].text === 'string', '写真は inlineData で Gemini に渡す');

  // 項目が欠けた JSON・コードブロックつきでも動く
  env.handlers.gemini.push({ text: '```json\n{"reply":"やあ！","weights":[{"kg":"65.2"}]}\n```' });
  post(env, lineText('65.2'), 'hook');
  check(lastLine(env).body.messages[0].text === 'やあ！' && rowsOf(env, 'weights')[0][1] === 65.2, '欠けた項目は型どおりに埋め、コードブロックも外して読む');
}

/* --- Gemini の粘り：送り直し・モデル乗り換え・指定を外す --- */
{
  const env = ready({ gemini: true });
  env.handlers.gemini.push({ status: 503 }, { status: 429 }, { json: Object.assign({}, CHAT_BASE, { reply: '通った！' }) });
  post(env, lineText('混んでる？'), 'hook');
  const models = env.calls.gemini.map(c => c.model);
  check(JSON.stringify(models) === JSON.stringify(['gemini-3.5-flash', 'gemini-3.5-flash', 'gemini-3.5-flash-lite']) && lastLine(env).body.messages[0].text === '通った！', '混雑は同じモデルで送り直し、だめなら次のモデルへ');
  check(env.props.GEMINI_LAST === 'gemini-3.5-flash-lite', '乗り換えたモデルを覚える');
  env.handlers.gemini.push({ json: CHAT_BASE });
  post(env, lineText('次'), 'hook');
  check(env.calls.gemini[3].model === 'gemini-3.5-flash-lite', '次からは通ったモデルから試す');

  env.handlers.gemini.push({ status: 400, message: 'Invalid JSON payload: unknown field responseJsonSchema' }, { status: 400, message: 'thinking_level is not supported for this model' }, { json: Object.assign({}, CHAT_BASE, { reply: 'OK' }) });
  post(env, lineText('指定'), 'hook');
  const [a, b, c] = env.calls.gemini.slice(-3);
  check(a.body.generationConfig.responseJsonSchema && !b.body.generationConfig.responseJsonSchema && /JSON Schema に合う JSON/.test(b.body.systemInstruction.parts[0].text), '形の指定を断られたら、指示文に書いて送り直す');
  check(b.body.generationConfig.thinkingConfig && !c.body.generationConfig.thinkingConfig && lastLine(env).body.messages[0].text === 'OK', 'thinkingLevel を断られたら外して送り直す');

  env.handlers.gemini.push({ status: 400, message: 'API key not valid. Please pass a valid API key.' });
  post(env, lineText('キー'), 'hook');
  check(/APIキーが正しくない/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 0, 'APIキーの誤りは保留せず、理由を返す');

  env.handlers.gemini.push({ status: 404, message: 'models/x is not found' }, { status: 404 }, { status: 404 });
  post(env, lineText('モデル'), 'hook');
  check(/モデルが見つからなかった/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 0, 'モデルが全部見つからなければ、保留せず理由を返す');
  env.handlers.gemini.push({ status: 404 }, { status: 503 }, { status: 503 }, { status: 404 });
  post(env, lineText('まざり'), 'hook');
  check(/受け取ったよ/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 1, '混雑したモデルが1つでもあれば、保留してやり直す');
  env.ctx.sheet_('pending').deleteRow(2);

  env.handlers.gemini.push({ json: CHAT_BASE, finish: 'SAFETY' });
  post(env, lineText('？？'), 'hook');
  check(/返事を作れなかった/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 0, '安全フィルタで止められたら、作れなかったと返す（保留しない）');
}

/* --- メニュー作成も Gemini で --- */
{
  const env = ready({ gemini: true });
  sync(env, { catalog: CATALOG });
  env.handlers.gemini.push({ json: Object.assign({}, CHAT_BASE, { reply: '了解、組み直すね。', replan_date: TODAY, replan_request: '30分で' }) }, { json: PLAN_BASE });
  post(env, lineText('30分しかない'), 'hook');
  const p = env.calls.gemini[1].body;
  check(p.generationConfig.thinkingConfig.thinkingLevel === 'medium' && p.generationConfig.responseJsonSchema.required.includes('items'), 'メニュー作成は考える深さ medium で、メニューの形を指定する');
  check(lastLine(env).body.messages.length === 2 && /【メニュー】胸・三頭/.test(lastLine(env).body.messages[1].text), 'Gemini で組み直したメニューを送る');
}

/* --- Gemini が混んでいたら Claude を予備に使う --- */
{
  const env = ready({ gemini: true, claude: true });
  geminiBusy(env);
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: 'Claude です' }) });
  post(env, lineText('予備'), 'hook');
  check(env.calls.gemini.length === 6 && env.calls.claude.length === 1 && lastLine(env).body.messages[0].text === 'Claude です', 'Gemini が全部混んでいたら Claude で返す');
  env.props.AI_PROVIDER = 'claude';
  env.handlers.claude.push({ json: CHAT_BASE });
  post(env, lineText('切り替え'), 'hook');
  check(env.calls.claude.length === 2 && env.calls.gemini.length === 6, 'AI_PROVIDER=claude なら Claude を先に使う');
}

/* ================= 保留（混雑でも止めない） ================= */

/* --- 混雑なら「受け取った」と返し、後でやり直して送る --- */
{
  const env = ready({ gemini: true });
  geminiBusy(env);
  post(env, lineText('夜にビール2杯と唐揚げ'), 'hook');
  let m = lastLine(env);
  check(m.kind === 'reply' && /「夜にビール2杯と唐揚げ」、受け取ったよ/.test(m.body.messages[0].text) && /少しあとで送る/.test(m.body.messages[0].text), '混雑で返事が作れなければ、すぐ「受け取った」と返す');
  let pend = rowsOf(env, 'pending');
  check(pend.length === 1 && pend[0][3] === 'text' && pend[0][4] === '夜にビール2杯と唐揚げ', '送った内容は保留シートに残る');
  check(rowsOf(env, 'chat').length === 0 && rowsOf(env, 'meals').length === 0, '保留のあいだは記録もやりとりも書かない');

  // 保留があるあいだに次のメッセージ → 後ろに並ぶ（まだ混雑）
  geminiBusy(env);
  post(env, lineText('唐揚げは5個だった'), 'hook');
  pend = rowsOf(env, 'pending');
  check(pend.length === 2 && pend[1][4] === '唐揚げは5個だった' && /「唐揚げは5個だった」、受け取ったよ/.test(lastLine(env).body.messages[0].text), '保留があるときの新しいメッセージは後ろに並べ、受け取ったと返す');
  check(env.calls.gemini.length === 12, '並べるときも、まず古い保留から試す');

  // 何もない5分おきのトリガーは何もしない
  const env0 = ready({ gemini: true });
  env0.ctx.retryPending();
  check(env0.calls.gemini.length === 0 && env0.calls.line.length === 0, '保留が無ければトリガーは何もしない');

  // 10分後、混雑が解けた
  at(env, '2026-12-02T09:40:00+09:00');
  env.handlers.gemini.push(
    { json: Object.assign({}, CHAT_BASE, { reply: '唐揚げとビールで約900kcal。', meals_add: [{ date: TODAY, time: 'x', name: '唐揚げ、ビール2杯', kcal: 900, p: 35, f: 40, c: 60, note: '' }] }) },
    { json: Object.assign({}, CHAT_BASE, { reply: '5個に直したよ。', meals_remove: ['?'], meals_add: [] }) },
  );
  const n = env.calls.line.length;
  env.ctx.retryPending();
  const pushes = env.calls.line.slice(n).filter(c => c.kind === 'push');
  check(pushes.length === 2 && /^（09:30 に送ってくれた分）\n唐揚げとビール/.test(pushes[0].body.messages[0].text) && /5個に直した/.test(pushes[1].body.messages[0].text), 'やり直しは古い順に処理し、いつの分かを添えてプッシュで送る');
  check(/09:30 に届いたもの/.test(env.calls.gemini[12].body.contents[0].parts[0].text), 'AI には届いた時刻を伝える');
  const meal = rowsOf(env, 'meals')[0];
  check(meal[1] === TODAY && meal[2] === '09:30', '時刻の指定が無ければ、届いた時刻で記録する');
  check(rowsOf(env, 'pending').length === 0 && rowsOf(env, 'chat').length === 4, '処理できた保留は消え、やりとりに残る');
}

/* --- 写真の保留・あきらめ・ロック中 --- */
{
  const env = ready({ gemini: true });
  geminiBusy(env);
  post(env, lineImage('img-e1'), 'hook');
  check(/写真、受け取ったよ/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending')[0][5] === 'img9', '写真は LINE のメッセージ ID を保留しておく');
  at(env, '2026-12-02T09:35:00+09:00');
  env.handlers.gemini.push({ json: Object.assign({}, CHAT_BASE, { reply: '鶏むね定食だね。', meals_add: [{ date: TODAY, time: '09:30', name: '鶏むね定食', kcal: 650, p: 50, f: 12, c: 80, note: '' }] }) });
  env.ctx.retryPending();
  check(env.calls.line.filter(c => c.kind === 'content').length === 2 && rowsOf(env, 'meals')[0][9] === 'photo', 'やり直すときに写真を取り直して記録する');

  // 写真がもう取れない
  geminiBusy(env);
  post(env, lineImage('img-e2'), 'hook');
  env.handlers.lineContentStatus = 404;
  env.ctx.retryPending();
  check(/写真をLINEから取り出せなかった/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 0, '写真が取れなくなっていたら、送り直しを頼んで保留を消す');
  env.handlers.lineContentStatus = 200;

  // 3時間たっても通らない
  geminiBusy(env);
  post(env, lineText('プロテイン飲んだ'), 'hook');
  at(env, '2026-12-02T13:00:00+09:00');
  const g = env.calls.gemini.length;
  env.ctx.retryPending();
  check(/「プロテイン飲んだ」は、AIの混雑が続いて処理できなかった/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 0 && env.calls.gemini.length === g, '3時間たっても処理できなければ、あきらめて送り直しを頼む');

  // ほかの処理が動いていて待たされたら、保留にする
  env.handlers.locked = true;
  post(env, lineText('ロック中'), 'hook');
  check(/受け取ったよ/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 1 && env.calls.gemini.length === g, 'ほかの処理中で待たされたら、保留にして受け取ったと返す');
  env.handlers.locked = false;
}

/* --- 朝のメニュー・組み直しも保留できる --- */
{
  const env = ready({ gemini: true });
  sync(env, { catalog: CATALOG });
  geminiBusy(env);
  env.ctx.morningJob();
  check(/少し遅れる/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending')[0][3] === 'morning', '朝のメニューが混雑で作れなければ、遅れると伝えて保留する');
  at(env, '2026-12-02T09:45:00+09:00');
  env.handlers.gemini.push({ json: PLAN_BASE });
  env.ctx.retryPending();
  const m = lastLine(env);
  check(m.kind === 'push' && /^おはよう！/.test(m.body.messages[0].text) && m.body.messages[0].quickReply, 'やり直しで朝のメニューを送る');

  // 前の日の朝の分は捨てる
  geminiBusy(env);
  env.ctx.morningJob();
  at(env, '2026-12-03T07:05:00+09:00');
  const g = env.calls.gemini.length;
  env.ctx.retryPending();
  check(rowsOf(env, 'pending').length === 0 && env.calls.gemini.length === g, '前の日の朝のメニューは作らずに捨てる');

  // 返事はできたが、組み直しだけ混雑
  at(env, '2026-12-03T08:00:00+09:00');
  env.handlers.gemini.push({ json: Object.assign({}, CHAT_BASE, { reply: '了解、組み直すね。', replan_date: '2026-12-03', replan_request: '軽めに' }) });
  geminiBusy(env);
  post(env, lineText('軽めにして'), 'hook');
  check(JSON.stringify(texts(lastLine(env))) === JSON.stringify(['了解、組み直すね。', 'メニューの組み直しは、いまAIが混んでるから少しあとで送るね🙏']) && rowsOf(env, 'pending')[0][3] === 'replan', '組み直しだけ混雑なら、返事はすぐ返して組み直しを保留する');
  at(env, '2026-12-03T08:10:00+09:00');
  env.handlers.gemini.push({ json: PLAN_BASE });
  env.ctx.retryPending();
  check(/【メニュー】胸・三頭/.test(lastLine(env).body.messages[0].text) && rowsOf(env, 'pending').length === 0, 'やり直しで組み直したメニューを送る');
}

/* --- やったことのある種目だけで組む・新しい種目は頼まれたら1つずつ --- */
{
  const env = ready();
  const CAT = CATALOG.concat([
    { id: 'px30', name: 'ケーブルクロスオーバー', muscle: 'chest', unit: 'kg' },
    { id: 'px31', name: 'ケーブルフライ', muscle: 'chest', unit: 'kg' },
    { id: 'px40', name: 'トレッドミル', muscle: 'cardio', unit: 'min' },
  ]);
  const done = (exId, name, muscle) => ({ exId, name, muscle, unit: 'kg', sets: [{ w: 50, r: 10, done: true }] });
  sync(env, { catalog: CAT, workouts: { from: '2026-11-01', days: {
    '2026-11-25': { entries: [done('px01', 'ベンチプレス', 'chest'), done('px20', 'スクワット', 'legs')] },
    '2026-11-27': { entries: [{ exId: 'px31', name: 'ケーブルフライ', muscle: 'chest', unit: 'kg', sets: [{ w: 10, r: 10, done: false }] }] },
  } } });
  const PLAN = Object.assign({}, PLAN_BASE, { items: [
    { exId: 'px01', name: 'ベンチプレス', sets: [{ w: 60, r: 8 }], note: '' },
    { exId: 'px30', name: 'ケーブルクロスオーバー', sets: [{ w: 10, r: 12 }], note: '胸を張る' },
    { exId: '', name: 'ケーブルフライ', sets: [{ w: 10, r: 12 }], note: '' },
    { exId: 'px40', name: 'トレッドミル', sets: [{ w: 0, r: 15 }], note: '' },
    { exId: '', name: '胸のストレッチ', sets: [], note: '' },
  ] });

  // ふだん: 記録にある種目だけ
  env.handlers.claude.push({ json: PLAN });
  env.ctx.morningJob();
  let pc = env.calls.claude[0].body.messages[0].content;
  const usable = pc.split('## 使える種目')[1].split('## ')[0];
  check(/やったことのある種目/.test(pc) && /px01: ベンチプレス/.test(usable) && /px20: スクワット/.test(usable) && /px40: トレッドミル/.test(usable), '使える種目は、やったことのある種目（と有酸素）に絞る');
  check(!/ケーブル/.test(usable) && !/まだやったことのない種目（/.test(pc), 'やったことのない種目（完了していないセットだけの種目も）は渡さない');
  check(/腕立て伏せ/.test(pc) === false, '記録の無い自重種目も渡さない');
  let saved = JSON.parse(rowsOf(env, 'plans').find(x => x[0] === TODAY)[1]);
  check(JSON.stringify(saved.items.map(i => i.name)) === JSON.stringify(['ベンチプレス', 'トレッドミル', '胸のストレッチ']), 'AI がやったことのない種目を入れても外す（名前だけで書かれても）');
  check(!/はじめて/.test(lastLine(env).body.messages[0].text), 'ふだんは「はじめて」の印が出ない');

  // LINE で「ケーブルやってみたい」→ 挑戦モード
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: 'いいね、少しずつ入れていこう！', new_exercises: 'on', memory_add: ['ケーブル種目を試したい'] }) });
  post(env, lineText('そろそろケーブルもやってみたい'), 'hook');
  check(/やったことのない種目\nメニューに入れない/.test(env.calls.claude[1].body.messages[0].content), 'やりとりの文脈に、いまの切り替えの状態を渡す');
  check(/"on":true/.test(rowsOf(env, 'kv').find(x => x[0] === 'newExercises')[1]), '「やってみたい」で挑戦モードになる');

  env.handlers.claude.push({ json: PLAN });
  env.ctx.morningJob();
  pc = env.calls.claude[2].body.messages[0].content;
  check(/## まだやったことのない種目（1種目まで足してよい）\npx07: 腕立て伏せ（胸・自重・回数）\npx30: ケーブルクロスオーバー（胸・重量kg×回数）\npx31: ケーブルフライ/.test(pc) && !/px40: トレッドミル（[^\n]*\n*$/.test(pc.split('## まだやったことのない種目')[1].split('## ')[0]) && /ケーブル種目を試したい/.test(pc), '挑戦モードでは、まだの種目と希望を渡す');
  saved = JSON.parse(rowsOf(env, 'plans').find(x => x[0] === TODAY)[1]);
  check(JSON.stringify(saved.items.map(i => i.name)) === JSON.stringify(['ベンチプレス', 'ケーブルクロスオーバー', 'トレッドミル', '胸のストレッチ']) && saved.items[1].isNew === true && !saved.items[0].isNew, '新しい種目は1回に1種目まで（2つ目は外す）');
  check(/2\. 🔰ケーブルクロスオーバー 10kg×12回（はじめて）/.test(lastLine(env).body.messages[0].text), '新しい種目には「はじめて」の印を付ける');

  // 「まだいい」で戻す
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '了解、慣れた種目でいこう。', new_exercises: 'off' }) });
  post(env, lineText('やっぱり新しいのはまだいいや'), 'hook');
  check(/"on":false/.test(rowsOf(env, 'kv').find(x => x[0] === 'newExercises')[1]), '「まだいい」で元に戻る');
  env.handlers.claude.push({ json: CHAT_BASE });
  post(env, lineText('おはよう'), 'hook');
  check(/"on":false/.test(rowsOf(env, 'kv').find(x => x[0] === 'newExercises')[1]), '関係ない話では切り替わらない');

  // 今日だけ頼まれた種目は入れる
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '了解、組み直すね。', replan_date: TODAY, replan_request: '今日はケーブルフライを試したい' }) });
  env.handlers.claude.push({ json: PLAN });
  post(env, lineText('今日だけケーブルフライやってみたい'), 'hook');
  saved = JSON.parse(rowsOf(env, 'plans').find(x => x[0] === TODAY)[1]);
  check(saved.items.some(i => i.name === 'ケーブルフライ' && i.exId === 'px31' && i.isNew) && !saved.items.some(i => i.name === 'ケーブルクロスオーバー'), '頼まれた種目だけは入れる（ほかの新しい種目は外す）');

  // 記録がまだ無いときは絞らない
  const env2 = ready();
  sync(env2, { catalog: CAT });
  env2.handlers.claude.push({ json: PLAN });
  env2.ctx.morningJob();
  const pc2 = env2.calls.claude[0].body.messages[0].content;
  check(/まだ記録が無いので全種目/.test(pc2) && /px30: ケーブルクロスオーバー/.test(pc2), '記録が無いうちは全種目から選ぶ');
  check(JSON.parse(rowsOf(env2, 'plans').find(x => x[0] === TODAY)[1]).items.length === 5, '記録が無いうちは種目を外さない');
}

/* --- 振り返り・提案をそのまま反映する --- */
{
  const env = ready();
  const one = (exId, name, muscle, w, r) => ({ exId, name, muscle, unit: 'kg', sets: [{ w, r, done: true }, { w: w + 20, r: 1, done: false }] });
  sync(env, { catalog: CATALOG, workouts: { from: '2026-10-01', days: {
    '2026-11-04': { entries: [one('px01', 'ベンチプレス', 'chest', 55, 8)] },
    '2026-11-11': { entries: [one('px01', 'ベンチプレス', 'chest', 60, 8), one('px20', 'スクワット', 'legs', 80, 5)] },
    '2026-11-18': { entries: [one('px01', 'ベンチプレス', 'chest', 60, 8)] },
    '2026-11-25': { entries: [one('px01', 'ベンチプレス', 'chest', 60, 8), one('px20', 'スクワット', 'legs', 85, 5)] },
    '2026-12-01': { entries: [one('px20', 'スクワット', 'legs', 85, 5), { exId: 'px07', name: '腕立て伏せ', muscle: 'chest', unit: 'bw', sets: [{ w: 0, r: 12, done: true }] }] },
  } } });

  // 振り返りを頼む → 8週間のまとめが文脈に入り、返信に「反映する」ボタンが付く
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: 'ベンチは3回続けて60kg×8回で止まってる。次は62.5kgで6回を狙おう。これで反映する？', offer_apply: true }) });
  post(env, lineText('最近の筋トレを振り返って'), 'hook');
  const c = env.calls.claude[0].body.messages[0].content;
  check(/10\/12\(月\)の週: 0回/.test(c) && /11\/9\(月\)の週: 1回・2セット（胸1・脚1）/.test(c) && /今週（11\/30\(月\)〜・途中）: 1回・2セット（脚1・胸1）/.test(c), '週ごとの回数・セット数（完了セットのみ・月曜始まり・8週間）を渡す');
  check(/ベンチプレス: 4回 \/ 55kg×8回（11\/4\(水\)）→ 60kg×8回（11\/25\(水\)）・直近3回同じ/.test(c), '種目ごとの伸びを渡し、止まっている種目に印を付ける');
  check(/スクワット: 3回 \/ 80kg×5回（11\/11\(水\)）→ 85kg×5回（12\/1\(火\)）\n/.test(c + '\n') && !/スクワット[^\n]*直近3回同じ/.test(c), '伸びている種目には印を付けない');
  check(!/腕立て伏せ: 1回/.test(c), '1回しかやっていない種目は伸びの一覧に出さない');
  let m = lastLine(env).body.messages;
  check(m.length === 1 && JSON.stringify(m[0].quickReply.items.map(i => i.action.text)) === JSON.stringify(['それで反映して', '今回はやめとく']), '提案には「反映する／やめとく」のボタンを付ける');
  check(rowsOf(env, 'memory').length === 0 && rowsOf(env, 'plans').length === 0, '提案しただけでは何も変えない');

  // 同意 → 方針として覚え、今日のメニューも組み直す
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '方針として覚えた。今日のメニューも組み直すね。', memory_add: ['方針: ベンチプレスは8回×3セットが揃わなくても、3回続けて同じなら2.5kg上げて6回から'], replan_date: TODAY, replan_request: 'ベンチプレスを62.5kg×6回で', offer_apply: true }) });
  env.handlers.claude.push({ json: PLAN_BASE });
  post(env, lineText('それで反映して'), 'hook');
  check(/トレーナー: ベンチは3回続けて60kg×8回で止まってる/.test(env.calls.claude[1].body.messages[0].content), 'どの提案への同意かが分かるよう、直近のやりとりを渡す');
  check(rowsOf(env, 'memory').length === 1 && /^方針: ベンチプレス/.test(rowsOf(env, 'memory')[0][1]), '同意した提案を方針として覚える');
  m = lastLine(env).body.messages;
  check(m.length === 2 && !m[0].quickReply && /【メニュー】/.test(m[1].text), '反映するときは、返事に「反映する」ボタンを付けず、組み直したメニューを続けて送る');
  check(sync(env).plans[TODAY].items[0].name === 'ベンチプレス', '組み直したメニューがアプリに届く');
  check(/1\. ベンチプレス 62\.5kg×8回×3セット\n   前回 11\/25\(水\): 60kg×8回\n   └ 前回より2\.5kg上げる/.test(m[1].text) && /4\. 腕立て伏せ 15回\n   前回 12\/1\(火\): 12回/.test(m[1].text), 'メニューの各種目に、前回の実績（完了セットのみ）を添える');
  check(!/存在しない種目[^\n]*\n   前回/.test(m[1].text) && !/胸のストレッチ\n   前回/.test(m[1].text), '記録の無い項目には前回を出さない');
  const pc = env.calls.claude[2].body.messages[0].content;
  check(/m1: 方針: ベンチプレス/.test(pc) && /直近8週間の種目ごとの伸び/.test(pc) && /「方針:」で始まるもの/.test(env.calls.claude[2].body.system), 'メニュー作成に方針と8週間のまとめを渡し、方針を守るよう指示する');

  // 次の日の朝も方針が効く
  at(env, '2026-12-03T07:00:00+09:00');
  env.handlers.claude.push({ json: PLAN_BASE });
  env.ctx.morningJob();
  check(/m1: 方針: ベンチプレス/.test(env.calls.claude[3].body.messages[0].content), '次の日の朝のメニューにも方針を渡す');

  // 断ったら何も変わらない。ふつうの返事にはボタンを付けない
  env.handlers.claude.push({ json: Object.assign({}, CHAT_BASE, { reply: '了解、このままいこう。' }) });
  post(env, lineText('今回はやめとく'), 'hook');
  check(!lastLine(env).body.messages[0].quickReply && rowsOf(env, 'memory').length === 1, '断ったら何も変えず、ボタンも付けない');
  const menuCtx = env.calls.claude[4].body.messages[0].content.split('## 今日のメニュー')[1].split('## ')[0];
  check(/1\. ベンチプレス 62\.5kg×8回×3セット/.test(menuCtx) && !/前回 11\/25/.test(menuCtx), 'AI に渡すメニュー欄には前回を重ねて書かない（実績は別の欄にある）');
  check(/最近の筋トレを振り返って/.test(env.ctx.helpText_()), '使い方に振り返りを載せる');

  // 記録が無いとき
  const env2 = ready();
  env2.handlers.claude.push({ json: CHAT_BASE });
  post(env2, lineText('最近どう？'), 'hook');
  const c2 = env2.calls.claude[0].body.messages[0].content;
  check(/直近8週間のまとめ（週ごとの回数・セット数）\n（記録なし）/.test(c2) && /（2回以上やった種目がまだ無い）/.test(c2), '記録が無いときは「記録なし」と渡す');
}

/* --- いつもスパルタ --- */
{
  const env = ready();
  env.handlers.claude.push({ json: CHAT_BASE });
  post(env, lineText('おはよう'), 'hook');
  let sys = env.calls.claude[0].body.system;
  check(/厳しいパーソナルトレーナー/.test(sys) && /甘やかさない/.test(sys) && !/親しみやすい/.test(sys), 'やりとりは、いつも厳しい話し方');
  check(/人格や体型をけなす言葉/.test(sys) && /厳しさより安全を優先する/.test(sys), '厳しくても罵倒はせず、痛み・体調不良では安全を優先する');

  env.handlers.claude.push({ json: PLAN_BASE });
  env.ctx.morningJob();
  sys = env.calls.claude[1].body.system;
  check(/原則、毎日トレーニングする日/.test(sys) && /指定がなければ60分/.test(sys) && /部分痩せはしない/.test(sys) && !/中2〜3日あけて週2回/.test(sys), 'メニューは、ほぼ毎日・60分・脂肪を落とす考え方で組む');
  check(/ウォームアップ（動的ストレッチ）/.test(sys) && /クールダウン（静的ストレッチ）/.test(sys), 'メニューの最初と最後にストレッチを入れるよう指示する');
}

/* --- 食事の確認と、寝る前の記録漏れの通知 --- */
{
  const env = ready();
  const meal = (time, name) => env.ctx.append_('meals', { id: 'x' + time, date: TODAY, time, name, kcal: 500, p: 20, f: 10, c: 60, note: '', src: 'text', createdAt: '' });
  const pushes = () => env.calls.line.filter(c => c.kind === 'push');

  at(env, TODAY + 'T09:30:00+09:00');
  env.ctx.mealCheckJob();
  let last = pushes().pop();
  check(pushes().length === 0 ? false : /朝ごはんの報告がまだ/.test(last.body.messages[0].text) && last.body.messages[0].quickReply.items[0].action.text === '朝は抜いた', '朝: 記録が無ければ確認を送る（「朝は抜いた」ボタン付き）');

  meal('12:10', '牛丼並');
  const n = pushes().length;
  at(env, TODAY + 'T13:30:00+09:00');
  env.ctx.mealCheckJob();
  check(pushes().length === n, '昼: もう記録があれば送らない');

  at(env, TODAY + 'T20:30:00+09:00');
  env.ctx.mealCheckJob();
  check(/夜ごはんの報告/.test(pushes().pop().body.messages[0].text), '夜: 記録が無ければ確認を送る');

  at(env, TODAY + 'T23:00:00+09:00');
  env.ctx.nightCheckJob();
  last = pushes().pop().body.messages[0];
  check(/記録ができてないぞ：朝・夜。/.test(last.text) && last.quickReply.items.map(i => i.action.text).join(',') === '朝は抜いた,夜は抜いた', '23時: 記録が無い食事を挙げて知らせる');

  meal('07:40', 'トーストとコーヒー');
  meal('19:30', '鶏むねとサラダ');
  const m = pushes().length;
  env.ctx.nightCheckJob();
  check(pushes().length === m, '23時: 3食とも記録があれば送らない');

  const env2 = ready({ owner: false });
  env2.ctx.mealCheckJob(); env2.ctx.nightCheckJob();
  check(env2.calls.line.length === 0, 'LINE の持ち主がまだいなければ送らない');
}

/* --- コードを入れ替えただけでも、食事の確認の予約がそろう --- */
{
  const env = ready();
  env.calls.triggers.push({ fn: 'morningJob', hour: 7 }, { fn: 'retryPending', every: 5 });
  env.ctx.retryPending();
  env.ctx.retryPending();
  const fns = env.calls.triggers.map(t => t.fn);
  check(fns.filter(f => f === 'mealCheckJob').length === 3 && fns.filter(f => f === 'nightCheckJob').length === 1 && fns.filter(f => f === 'retryPending').length === 1, '5分おきの処理が、足りない予約だけを足す（何度動いても増えない）');
}

/* --- 筋トレの記録がシートから消えない --- */
{
  const env = ready();
  const day = (id, name, unit, sets, memo = '') => ({ entries: [{ exId: id, name, muscle: unit === 'min' ? 'cardio' : 'chest', unit, sets: sets.map(([w, r, done = true]) => ({ w, r, done })) }], memo });
  const full = {
    '2026-11-26': day('px01', 'ベンチプレス', 'kg', [[60, 8], [60, 7]], '調子よい'),
    '2026-11-28': day('c1', 'トレッドミル', 'min', [[3, 20]]),
    '2026-11-30': day('px01', 'ベンチプレス', 'kg', [[62.5, 8], [62.5, 6, false]]),
  };
  const push = (days, from = '2026-10-28') => sync(env, { workouts: { from, days } });
  const dates = () => rowsOf(env, 'workouts').map(r => r[0]).join(',');
  const hist = () => rowsOf(env, 'workouts_history');
  const ALL = '2026-11-26,2026-11-28,2026-11-30';
  push(full); push(full);
  check(dates() === ALL && hist().length === 0, '同じ内容の同期では控えを作らない');
  const log = rowsOf(env, '筋トレ記録');
  check(JSON.stringify(log.map(r => r.join('/'))) === JSON.stringify(['2026-11-30/月/ベンチプレス/胸/1/62.5/8///', '2026-11-28/土/トレッドミル/有酸素/1///20/3/', '2026-11-26/木/ベンチプレス/胸/1/60/8///調子よい', '2026-11-26/木/ベンチプレス/胸/2/60/7///']), '読む用の表に、完了したセットだけが1行ずつ新しい順に入る');

  push({}, '2026-06-05');
  check(dates() === ALL, 'アプリのデータが消えて空で届いても、シートの記録は残る');
  push({ '2026-12-02': day('px01', 'ベンチプレス', 'kg', [[50, 10]]) }, '2026-06-05');
  check(dates() === ALL + ',2026-12-02', '消えたあとに新しく記録しても、前の記録は残って新しい日が足される');
  push({ '2026-11-26': day('px01', 'ベンチプレス', 'kg', [[60, 8, false]]), '2026-12-02': day('px01', 'ベンチプレス', 'kg', [[50, 10]]) });
  check(JSON.parse(rowsOf(env, 'workouts')[0][1]).entries[0].sets.length === 2, '未完了だけの日で上書きされない（まとめて消えたとき）');
  check(hist().length === 0 && rowsOf(env, '筋トレ記録').length === 5, '残したときは控えは不要で、読む用の表も減らない');

  const now = Object.assign({}, full, { '2026-12-02': day('px01', 'ベンチプレス', 'kg', [[50, 10]]) });
  push(Object.assign({}, now, { '2026-12-02': day('px01', 'ベンチプレス', 'kg', [[50, 10], [50, 9]]) }));
  check(hist().length === 0, 'セットを足しただけなら控えを作らない');
  push(now);
  check(hist().length === 1 && hist()[0][0] === '2026-12-02' && hist()[0][4] === '変更前', 'セットを消すと、変更前の内容を控える');
  delete now['2026-11-28'];
  push(now);
  check(dates() === '2026-11-26,2026-11-30,2026-12-02' && hist().length === 2 && hist()[1][4] === '削除前' && JSON.parse(hist()[1][1]).entries[0].name === 'トレッドミル', '1日だけ消したらアプリに合わせ、消す前の内容を控える');

  const env2 = ready();
  env2.ctx.sheet_('workouts').appendRow(['2026-11-30', JSON.stringify(full['2026-11-30']), 'old']);
  env2.ctx.retryPending();
  check(rowsOf(env2, '筋トレ記録').length === 1, '5分おきの処理が、読む用の表を無ければ作る');
}

/* --- 朝の予約 --- */
{
  const env = ready();
  env.props.MORNING_HOUR = '6';
  env.ctx.installTrigger_();
  env.ctx.installTrigger_();
  const morning = env.calls.triggers.filter(t => t.fn === 'morningJob');
  const retry = env.calls.triggers.filter(t => t.fn === 'retryPending');
  check(morning.length === 1 && morning[0].hour === 6 && morning[0].tz === 'Asia/Tokyo', '朝の予約は1つだけ（入れ直しても増えない）');
  const meal = env.calls.triggers.filter(t => t.fn === 'mealCheckJob');
  const night = env.calls.triggers.filter(t => t.fn === 'nightCheckJob');
  check(meal.map(t => t.hour).join(',') === '9,13,20' && night.length === 1 && night[0].hour === 23 && env.calls.triggers.length === 6, '食事の確認（9・13・20時台）と23時の通知を予約する（入れ直しても増えない）');
  check(retry.length === 1 && retry[0].every === 5, '保留のやり直しを5分おきに予約する（1つだけ）');
}

console.log(`\n===== ${ok.length} passed / ${fail.length} failed =====`);
if (fail.length) { fail.forEach(f => console.log('  ❌ ' + f)); process.exitCode = 1; }
