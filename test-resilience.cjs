/* Gemini通信の粘り強さ：503リトライ・モデル自動切替・キー不正は即通知・thinking非対応の自動回避・接続テストの自動修復 */
const H = require('./test-helpers.cjs');

(async () => {
const PORT = 4326;
const server = await H.startServer(PORT);
const URL = `http://localhost:${PORT}/index.html`;
const { check, finish } = H.makeChecker();
const { freshPage, close } = await H.launch();

/* Gemini を呼ぶ機能（筋トレ画面のAIメニュー作成と同じ呼び出し）を1回動かす */
const MENU = { title: 'T', rationale: 'R', items: [{ exId: 'px01', sets: [{ w: 60, r: 10 }] }], advice: 'A' };
const runMenu = (page) => page.evaluate(async () => {
  try { return { ok: true, menu: await aiWorkoutMenu('テスト') }; } catch (e) { return { ok: false, msg: e.message, status: e.status || null }; }
});

/* ========== 1. 503が続いても自動リトライで成功 ========== */
{
  const page = await freshPage();
  const calls = [];
  await page.route(H.GEN, async route => {
    calls.push(route.request().url());
    await route.fulfill(calls.length < 3 ? H.aiErr(503, 'The model is overloaded.') : H.aiOk(JSON.stringify(MENU)));
  });
  await H.seed(page);
  await page.goto(URL, { waitUntil: 'networkidle' });
  const t0 = Date.now();
  const r = await runMenu(page);
  const took = Date.now() - t0;
  check(calls.length === 3, `503が2回続いても自動リトライして成功（通信${calls.length}回）`);
  check(r.ok && r.menu.title === 'T' && r.menu.items[0].exId === 'px01', 'リトライ後に結果が返る');
  check(took < 15000, `全体の時間が現実的（${(took / 1000).toFixed(1)}秒）`);
  check(calls.every(u => u.includes('gemini-3.5-flash:')), '混雑リトライ中は同じモデルを使う');
}

/* ========== 2. 使えないモデル（404）は自動で乗り換えて記憶 ========== */
{
  const page = await freshPage();
  const used = [];
  await page.route(H.GEN, async route => {
    const mdl = (route.request().url().match(/models\/([^:]+):/) || [])[1];
    used.push(mdl);
    await route.fulfill(mdl === 'gemini-9.9-dead' ? H.aiErr(404, 'model not found') : H.aiOk(JSON.stringify(MENU)));
  });
  await H.seed(page, { settings: { model: 'gemini-9.9-dead' } });
  await page.goto(URL, { waitUntil: 'networkidle' });
  const r = await runMenu(page);
  check(used[0] === 'gemini-9.9-dead' && used[1] && used[1] !== 'gemini-9.9-dead', `404なら次のモデルへ（${used[0]} → ${used[1]}）`);
  check(r.ok && r.menu.title === 'T', '乗り換え後に結果が返る');
  const st = await H.readState(page);
  check(st.settings.model === used[1], `通ったモデルを記憶（${st.settings.model}）`);
}

/* ========== 3. キーが不正（400）ならリトライせず、理由が分かる ========== */
{
  const page = await freshPage();
  let n = 0;
  await page.route(H.GEN, async route => { n++; await route.fulfill(H.aiErr(400, 'API key not valid. Please pass a valid API key.')); });
  await H.seed(page);
  await page.goto(URL, { waitUntil: 'networkidle' });
  const r = await runMenu(page);
  check(n === 1, `キー不正ならリトライしない（通信${n}回）`);
  check(!r.ok && /APIキー/.test(r.msg), `キーの問題だと分かるメッセージ（${String(r.msg).slice(0, 40)}）`);
}

/* ========== 4. thinkingLevel非対応のモデルでも自動で下げて通る ========== */
{
  const page = await freshPage();
  const levels = [];
  await page.route(H.GEN, async route => {
    const body = JSON.parse(route.request().postData() || '{}');
    const lv = body.generationConfig && body.generationConfig.thinkingConfig && body.generationConfig.thinkingConfig.thinkingLevel;
    levels.push(lv || null);
    // このモデルは thinkingLevel を一切受け付けない想定
    if (lv) return route.fulfill(H.aiErr(400, `Invalid value at 'generation_config.thinking_config.thinking_level': "${lv}" is not supported for this model.`));
    await route.fulfill(H.aiOk(JSON.stringify(MENU)));
  });
  await H.seed(page);
  await page.goto(URL, { waitUntil: 'networkidle' });
  const r = await runMenu(page);
  check(levels[0] === 'low' && levels[levels.length - 1] === null, `弾かれたら指定なしまで下げる（${levels.map(x => x || 'なし').join(' → ')}）`);
  check(r.ok && r.menu.title === 'T', 'thinking非対応でも結果が返る');
  // 2回目は最初から通る設定で送る（同じ400を繰り返さない）
  levels.length = 0;
  const r2 = await runMenu(page);
  check(r2.ok && levels.length === 1 && levels[0] === null, `弾かれた設定は覚えて次から送らない（${levels.length}回）`);
}

/* ========== 5. 設定の接続テストが実際に生成まで試して自動修復 ========== */
{
  const page = await freshPage();
  await page.route('**generativelanguage.googleapis.com/v1beta/models?*', route => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ models: [
      { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.6-flash', supportedGenerationMethods: ['generateContent'] },
    ] }) }));
  await page.route(H.GEN, route => route.fulfill(H.aiOk('OK')));
  await H.seed(page, { settings: { model: 'gemini-9.9-dead' } });
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.click('.tabbar button[data-tab="settings"]');
  await page.click('#st-test');
  await page.waitForFunction(() => /接続OK|❌/.test(document.querySelector('#st-test-out').textContent), null, { timeout: 20000 });
  const out = await page.textContent('#st-test-out');
  check(/✅ 接続OK/.test(out) && /自動で切り替え/.test(out), `使えないモデルを自動で直す（${out.slice(0, 50)}）`);
  const st = await H.readState(page);
  check(st.settings.model === 'gemini-3.5-flash', `使えるモデルが保存される（${st.settings.model}）`);
}

await close();
server.close();
finish();
})();
