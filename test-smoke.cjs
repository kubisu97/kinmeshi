/* 変更が既存機能を壊していないかの確認（主要機能の非退行チェック） */
const fs = require('fs');
const path = require('path');
const { startServer, makeChecker, dayKey, seed, aiOk, sseOk, GEN, STREAM, launch, readState } = require('./test-helpers.cjs');

const PORT = 4327;

(async () => {
  const { check, finish } = makeChecker();

  /* --- ファイルの整合（ブラウザを使わない確認） --- */
  {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
    const sw = fs.readFileSync(path.join(__dirname, 'sw.js'), 'utf8');
    const scripts = [...html.matchAll(/<script src="\.\/(js\/[\w-]+\.js)"/g)].map(m => m[1]);
    const assets = [...sw.matchAll(/'\.\/([\w./-]+)'/g)].map(m => m[1]);
    const missing = assets.filter(a => !fs.existsSync(path.join(__dirname, a)));
    check(missing.length === 0, `sw.js のキャッシュ対象がすべて存在する（1つでも無いとアプリが更新されない）${missing.join(',')}`);
    const uncached = scripts.filter(s => !assets.includes(s));
    check(scripts.length > 10 && uncached.length === 0, `index.html が読むスクリプトはすべて sw.js のキャッシュ対象に入っている ${uncached.join(',')}`);
    const ver = (/CACHE = 'kinmeshi-v([\d.]+)'/.exec(sw) || [])[1];
    const settings = fs.readFileSync(path.join(__dirname, 'js', 'scr-settings.js'), 'utf8');
    check(!!ver && settings.includes(`筋メシ v${ver} `), `sw.js のキャッシュ名と設定画面のバージョン表記が同じ（v${ver}）`);
  }

  const server = await startServer(PORT);
  const { freshPage, close } = await launch();
  const page = await freshPage();
  const d0 = dayKey(0), d1 = dayKey(1);

  // 相談チャットはストリーミング（SSE）
  await page.route(STREAM, route => route.fulfill(sseOk('了解。', 'いい感じだよ。')));
  await page.route(GEN, async route => {
    const b = JSON.parse(route.request().postData() || '{}');
    const p = b.contents.map(c => c.parts.map(x => x.text || '').join('')).join('\n');
    if (/"exId"/.test(p)) return route.fulfill(aiOk(JSON.stringify({ title: 'T', rationale: 'R', items: [{ exId: 'px01', sets: [{ w: 60, r: 10 }] }], advice: 'A' })));
    if (/"slot"/.test(p)) return route.fulfill(aiOk(JSON.stringify({ title: 'P', note: 'N', meals: [{ slot: '夕食', name: 'テスト飯', kcal: 600, p: 40, f: 15, c: 60, items: [] }] })));
    return route.fulfill(aiOk('了解。いい感じだよ。'));
  });

  await seed(page, {
    inbody: [{ id: 'i1', date: d1, weight: 68.2, bf: 17.4, muscle: 32.4, bmr: 1610, score: 82 }],
    routines: [{ id: 'r1', name: '胸の日', items: [{ exId: 'px01', sets: [{ w: 50, r: 10 }] }] }],
    mealFavs: [{ id: 'f1', name: 'プロテイン', kcal: 120, p: 24, f: 1, c: 3, items: [] }],
    workouts: { [d1]: { entries: [{ id: 'e1', exId: 'px01', sets: [{ w: 60, r: 10, done: true }] }], memo: '' } },
    meals: { [d0]: [{ id: 'm1', time: '08:00', name: 'オートミール', kcal: 420, p: 38, f: 8, c: 52, items: [] }] },
  });
  await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'networkidle' });

  /* 各タブが開く */
  for (const [tab, marker] of [['home', '今日の食事'], ['workout', '種目を追加'], ['meals', '食事'], ['calendar', ''], ['advisor', 'AIアドバイザー'], ['settings', '設定']]) {
    await page.click(`.tabbar button[data-tab="${tab}"]`);
    await page.waitForTimeout(350);
    const txt = await page.textContent('#screen');
    check(txt.length > 30 && (!marker || txt.includes(marker)), `${tab}タブが開く`);
  }

  /* ホーム: 状況が見える */
  await page.click('.tabbar button[data-tab="home"]');
  await page.waitForTimeout(300);
  const home = await page.textContent('#screen');
  check(/今日の筋トレ/.test(home) && /今日の食事/.test(home) && /残り\s*1,?780\s*kcal/.test(home), 'ホームに今日の筋トレと食事の集計が出る');
  check(/68\.2/.test(await page.textContent('#weight-card')), 'ホームに最新の体重が出る');

  /* 食事: 以前の記録が見える（入力はできない） */
  await page.click('.tabbar button[data-tab="meals"]');
  await page.waitForSelector('.meal-card');
  check(await page.$$eval('.meal-card', e => e.length) === 1, '以前の食事記録が一覧に出る');
  await page.click('.meal-card');
  await page.waitForSelector('#sheet-body');
  check(await page.textContent('.sheet-title') === '食事の詳細' && /オートミール/.test(await page.textContent('#sheet-body')), '食事の詳細が開く');
  await page.click('#sheet-close');

  /* 筋トレ: 種目追加 */
  await page.click('.tabbar button[data-tab="workout"]');
  await page.waitForTimeout(300);
  await page.click('#add-ex');
  await page.waitForSelector('.chip.eq');
  check(!/ホリデイ|LifeFit|ジムの種目/.test(await page.textContent('#sheet-body')), '種目の追加にジムの分けが出ない');
  const listNames = () => page.$$eval('#ex-list .ex-item-name', e => e.map(x => x.textContent));
  await page.click('.chip.eq[data-e="db"]');
  const dbs = await listNames();
  check(dbs.length >= 25 && dbs.includes('ダンベルショルダープレス') && dbs.includes('サイドレイズ') && !dbs.includes('ベンチプレス'), `ダンベルで絞れる（${dbs.length}種目）`);
  await page.click('.chip.eq[data-e="cb"]');
  const cbs = await listNames();
  check(cbs.length >= 20 && cbs.includes('フェイスプル') && cbs.includes('ケーブルプレスダウン') && !cbs.includes('ダンベルカール'), `ケーブルで絞れる（${cbs.length}種目）`);
  await page.click('#muscle-chips [data-m="arms"]');
  check((await listNames()).includes('ケーブルカール') && !(await listNames()).includes('フェイスプル'), '器具と部位を組み合わせて絞れる');
  const data = await page.evaluate(() => {
    const ids = PRESET_EXERCISES.map(e => e.id), names = PRESET_EXERCISES.map(e => e.name);
    return { uniq: new Set(ids).size === ids.length && new Set(names).size === names.length,
      noEq: PRESET_EXERCISES.filter(e => e.muscle !== 'cardio' && !EQUIPS[e.eq]).map(e => e.id),
      noArt: PRESET_EXERCISES.filter(e => exArt(e.id) === exArt('zzz')).map(e => e.id) };
  });
  check(data.uniq && !data.noEq.length && !data.noArt.length, `種目のID・名前が重ならず、器具と絵がそろっている ${data.noEq}${data.noArt}`);
  await page.evaluate(() => { state.customExercises.push({ id: 'cdup', name: 'ケーブル カール', muscle: 'arms', unit: 'kg' }); });
  await page.click('.chip.eq[data-e="cb"]');
  const dup = (await listNames()).filter(n => n.replace(' ', '') === 'ケーブルカール');
  check(dup.length === 1 && dup[0] === 'ケーブル カール', '同じ名前の自作種目があれば、そちらだけ出す');
  await page.evaluate(() => { state.customExercises = state.customExercises.filter(e => e.id !== 'cdup'); });
  await page.click('#sheet-close');

  /* 筋トレ: ルーチンを今日にセット */
  await page.waitForTimeout(200);
  await page.click('[data-rt="r1"]');
  await page.waitForSelector('#rt-apply');
  await page.click('#rt-apply');
  await page.waitForTimeout(400);
  check((await readState(page)).workouts[d0].entries.length === 1, 'ルーチンを今日にセットできる');

  /* 筋トレ: AIメニュー（Gemini） */
  await page.click('#ai-menu');
  await page.waitForSelector('#menu-gen');
  await page.click('#menu-gen');
  await page.waitForSelector('#menu-apply', { timeout: 20000 });
  check(/ベンチプレス/.test(await page.textContent('#menu-out')), 'AIメニュー作成が動く');
  await page.click('#menu-apply');
  await page.waitForTimeout(500);
  check(/ベンチプレス/.test(await page.textContent('#screen')), 'AIメニューを今日に登録できる');

  /* 相談タブ: チャット・メニュー・献立 */
  await page.click('.tabbar button[data-tab="advisor"]');
  await page.waitForSelector('#adv-in');
  await page.fill('#adv-in', '調子どう？');
  await page.press('#adv-in', 'Enter');
  await page.waitForFunction(() => !document.getElementById('adv-live') && !document.querySelector('.chat-msg.typing') && document.querySelectorAll('.chat-msg.ai').length > 0, null, { timeout: 20000 });
  const reply = await page.$$eval('.chat-msg.ai', els => els[els.length - 1].textContent);
  check(reply === '了解。いい感じだよ。', `相談チャットがストリーミングで動く（${reply}）`);
  await page.click('#adv-gen-w');
  await page.waitForSelector('.adv-card[data-card="w"]', { timeout: 20000 });
  check(true, '相談タブのメニュー提案が動く');
  await page.click('#adv-gen-m');
  await page.waitForSelector('.adv-card[data-card="m"]', { timeout: 20000 });
  check(true, '相談タブの献立提案が動く');

  /* 記録タブ */
  await page.click('.tabbar button[data-tab="calendar"]');
  await page.waitForTimeout(300);
  check(/オートミール/.test(await page.textContent('#screen')), '記録タブで今日の食事が見える');

  /* 設定: 各項目が壊れていない */
  await page.click('.tabbar button[data-tab="settings"]');
  await page.waitForTimeout(300);
  const st = await page.textContent('#screen');
  check(/v3\.5\.0/.test(st), 'バージョン表示が v3.5.0');
  check(/LINEトレーナー連携/.test(st) && /InBody連携/.test(st) && /AI設定/.test(st) && /データ/.test(st), '設定の各セクションが出る');
  await page.fill('#st-kcal', '2000');
  await page.dispatchEvent('#st-kcal', 'change');
  check((await readState(page)).settings.targets.kcal === 2000, '目標の変更が保存される');

  /* タイマー */
  await page.click('.tabbar button[data-tab="workout"]');
  await page.waitForTimeout(300);
  await page.evaluate(() => { state.settings.restSec = 60; startRestTimer(true); });
  await page.waitForTimeout(300);
  const t0 = await page.textContent('#rt-big .rtb-time');
  await page.click('#rtb-minus');
  const t1 = await page.textContent('#rt-big .rtb-time');
  check(t0 === '1:00' && /0:(30|29)/.test(t1), `タイマーの−30秒が効く（${t0}→${t1}）`);
  await page.click('#rtb-skip');

  check(page._errs.length === 0, `JSエラーなし (${page._errs.slice(0, 2).join(';').slice(0, 200)})`);

  await close();
  server.close();
  finish();
})();
