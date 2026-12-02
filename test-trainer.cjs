/* LINEトレーナー連携（アプリ側）のテスト。
   トレーナーのサーバー（Google Apps Script）はモックするので、接続先もAPIキーも不要。 */
const { startServer, makeChecker, dayKey, seed, launch, readState } = require('./test-helpers.cjs');

const PORT = 4331;
const GAS_URL = 'https://script.google.com/macros/s/TESTDEPLOY/exec';
const code = (u, t) => 'KM1.' + Buffer.from(JSON.stringify({ u, t }), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
const GOOD_CODE = code(GAS_URL, 'tok123');

(async () => {
  const server = await startServer(PORT);
  const { check, finish } = makeChecker();
  const { freshPage, close } = await launch();
  const d0 = dayKey(0), d1 = dayKey(1), d3 = dayKey(3), d8 = dayKey(8), d200 = dayKey(200);

  /* サーバーのモック: 返す中身は remote を書き換えて切り替える */
  const makeRemote = () => ({
    ok: true, serverTime: 'x', today: d0, lineLinked: true,
    meals: {
      [d0]: [{ id: 'L1', time: '12:30', name: '鶏むね定食', kcal: 650, p: 50, f: 12, c: 80, note: '一人前で見積もり', src: 'photo' }],
      [d1]: [{ id: 'L0', time: '20:00', name: '唐揚げ、ビール2杯', kcal: 900, p: 35, f: 40, c: 60, note: '', src: 'text' }],
    },
    weights: [{ date: d8, kg: 68.4, bf: null }, { date: d3, kg: 68.0, bf: 17.5 }, { date: d0, kg: 67.6, bf: null }],
    plans: {
      [d0]: {
        date: d0, type: 'training', title: '胸・三頭', minutes: 50, status: 'proposed', updatedAt: 'v1',
        opening: 'おはよう', rationale: '胸は4日あいているので今日やろう。', advice: '肩甲骨を寄せて。', question: 'これでいく？',
        items: [
          { exId: 'px01', name: 'ベンチプレス', unit: 'kg', sets: [{ w: 62.5, r: 8 }, { w: 62.5, r: 8 }, { w: 62.5, r: 8 }], note: '前回より2.5kg上げる' },
          { exId: 'px04', name: 'チェストプレス', unit: 'kg', sets: [{ w: 40, r: 12 }, { w: 40, r: 12 }], note: '' },
          { exId: null, name: '胸のストレッチ', unit: '', sets: [], note: '終わりに1分' },
        ],
      },
    },
  });
  const mock = async (page, state) => {
    await page.route('https://script.google.com/**', async route => {
      const req = route.request();
      const body = JSON.parse(req.postData() || '{}');
      state.requests.push({ body, contentType: req.headers()['content-type'] });
      const headers = { 'Access-Control-Allow-Origin': '*' };
      if (state.status && state.status !== 200) return route.fulfill({ status: state.status, headers, body: 'error' });
      if (body.token !== 'tok123') return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'auth' }) });
      return route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(state.remote) });
    });
  };
  const open = async (page) => { await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: 'networkidle' }); };
  const tab = async (page, t) => { await page.click(`.tabbar button[data-tab="${t}"]`); await page.waitForTimeout(250); };
  const screenText = (page) => page.textContent('#screen');

  const SEED = {
    settings: { apiKey: '' },
    customExercises: [{ id: 'cx1', name: 'マイ種目', muscle: 'arms', unit: 'kg' }],
    workouts: {
      [d3]: { entries: [{ id: 'e1', exId: 'px01', sets: [{ w: 60, r: 8, done: true }, { w: 60, r: 7, done: true }, { w: 60, r: null, done: false }] }], memo: '肩が少し重い' },
      [d200]: { entries: [{ id: 'e0', exId: 'px20', sets: [{ w: 70, r: 5, done: true }] }], memo: '' },
    },
    meals: { [d1]: [{ id: 'm1', time: '08:00', name: 'オートミール', kcal: 420, p: 38, f: 8, c: 52, items: [{ name: 'オートミール', amount: '60g', kcal: 230 }] }] },
    inbody: [{ id: 'i1', date: d8, weight: 68.9, bf: 18.1, muscle: 32.4, bmr: 1610 }],
  };

  /* ============ つなぐ前 ============ */
  {
    const page = await freshPage();
    const st = { requests: [], remote: makeRemote() };
    await mock(page, st);
    await seed(page, SEED);
    await open(page);
    check(/LINEトレーナー/.test(await screenText(page)) && await page.isVisible('#trainer-card [data-tr="link"]'), 'つなぐ前: ホームに「設定でつなぐ」の案内が出る');
    check(!(await page.$('#q-photo')) && !/AI写真解析をはじめる/.test(await screenText(page)), 'ホームから写真記録のボタンとGeminiキーの案内が消えている');
    check(st.requests.length === 0, 'つなぐ前は何も送らない');

    await tab(page, 'meals');
    check(!(await page.$('#m-photo')) && !(await page.$('#m-manual')) && !(await page.$('#m-bulk')), '食事タブ: 入力ボタン（写真・手動・まとめて）が無い');
    check(/LINEのトレーナーに送る形になりました/.test(await screenText(page)), '食事タブ: LINEで送る案内が出る');
    await page.click('#md-prev');
    await page.waitForSelector('.meal-card');
    check(/オートミール/.test(await screenText(page)), '以前この端末で付けた食事は残って見える');
    await page.click('.meal-card');
    await page.waitForSelector('#sheet-body');
    check(await page.$$eval('#sheet-body input, #sheet-body button', e => e.length) === 0 && /オートミール/.test(await page.textContent('#sheet-body')) && /420/.test(await page.textContent('#sheet-body')), '食事の詳細は見るだけ（入力欄・ボタンなし）');
    await page.click('#sheet-close');

    /* 設定: 接続コード */
    await tab(page, 'settings');
    check(!/毎日の通知/.test(await screenText(page)) && !(await page.$('#st-meal-csv')), '設定: 食事の通知とCSV取り込みが消えている');
    await page.fill('#tr-code', 'でたらめ');
    await page.click('#tr-link');
    check(/接続コードを読めませんでした/.test(await page.textContent('#tr-out')) && st.requests.length === 0, '読めないコードは弾く（送信しない）');
    await page.fill('#tr-code', code('https://evil.example.com/exec', 'tok123'));
    await page.click('#tr-link');
    check(/接続コードを読めませんでした/.test(await page.textContent('#tr-out')) && st.requests.length === 0, '送り先が Google Apps Script 以外のコードは弾く');
    await page.fill('#tr-code', code(GAS_URL, 'wrong'));
    await page.click('#tr-link');
    await page.waitForFunction(() => /貼り直して/.test(document.querySelector('#tr-out').textContent));
    check(await page.evaluate(() => state.settings.trainer.token === '' && state.settings.trainer.url === '') && !((await readState(page)).settings.trainer || {}).token, 'トークンが違うとつながらず、コードも残さない');

    await page.fill('#tr-code', `これです→ ${GOOD_CODE}`);
    await page.click('#tr-link');
    await page.waitForSelector('#tr-status');
    check(/つながっています/.test(await page.textContent('#tr-status')) && /同期済み/.test(await page.textContent('#tr-status')), '正しいコードでつながり、同期時刻が出る');
    const s1 = await readState(page);
    check(s1.settings.trainer.url === GAS_URL && s1.settings.trainer.token === 'tok123', '接続先とトークンが保存される');

    /* 送った中身 */
    const req = st.requests[st.requests.length - 1];
    check(/^text\/plain/.test(req.contentType), 'text/plain で送る（事前確認のリクエストを出さない）');
    check(req.body.action === 'sync' && req.body.today === d0 && req.body.profile.goal === 'cut' && req.body.profile.targets.kcal === 2200 && req.body.profile.gym === 'LifeFit（全店）', 'プロフィール・目標・ジムを送る');
    check(/体重68\.9kg/.test(req.body.profile.body), '最新の体組成（InBody）を送る');
    const ids = req.body.catalog.map(e => e.id);
    check(ids.includes('px01') && ids.includes('cx1') && !ids.includes('px77') && ids.includes('px85'), '種目の一覧はLifeFitで使えるもの＋自分で足した種目（ホリデイ専用は除く）');
    check(JSON.stringify(Object.keys(req.body.catalog[0]).sort()) === JSON.stringify(['id', 'muscle', 'name', 'unit']), '種目の一覧は必要な項目だけ');
    const w = req.body.workouts.days[d3];
    check(w && w.entries[0].name === 'ベンチプレス' && w.entries[0].muscle === 'chest' && w.entries[0].sets.length === 3 && w.entries[0].sets[2].done === false && w.memo === '肩が少し重い', '筋トレの記録を種目名・完了フラグ・メモつきで送る');
    check(req.body.workouts.from === dayKey(180) && !req.body.workouts.days[d200], '初回は直近180日分を送る（それより前は送らない）');
    check(!('meals' in req.body), '端末の古い食事記録は送らない');

    /* 2回目以降は35日分 */
    await page.click('#tr-sync');
    await page.waitForFunction(() => document.querySelector('#tr-sync') && !document.querySelector('#tr-sync').disabled);
    check(st.requests[st.requests.length - 1].body.workouts.from === dayKey(35), '2回目以降は直近35日分を送り直す');

    /* ============ つないだ後の表示 ============ */
    await tab(page, 'home');
    const home = await screenText(page);
    check(/胸・三頭/.test(home) && /約50分/.test(home) && /ベンチプレス/.test(home) && /62\.5kg/.test(home) && /胸のストレッチ/.test(home) && /胸は4日あいている/.test(home), 'ホームに今日のメニュー（種目・重量・理由）が出る');
    check(/残り\s*1550\s*kcal/.test(home.replace(/,/g, '')), `ホームの食事はLINEの記録で集計される`);
    const wc = await page.textContent('#weight-card');
    check(/67\.6/.test(wc) && /-0\.8/.test(wc), `体重カードに最新値と1週間ほど前からの変化が出る（${wc.replace(/\s+/g, ' ').slice(0, 60)}）`);
    check(await page.$$eval('#weight-card svg', e => e.length) === 1, '体重の推移グラフが出る（InBody＋LINEの記録）');

    await tab(page, 'meals');
    await page.click('#md-today'); // さっき前日を開いたので今日に戻す
    await page.waitForTimeout(250);
    const meals = await screenText(page);
    check(/鶏むね定食/.test(meals) && /LINEで記録/.test(meals) && /食事はLINEでトレーナーに送ると記録されます/.test(meals), '食事タブにLINEの記録が出る');
    await page.click('.meal-card');
    await page.waitForSelector('#sheet-body');
    check(/一人前で見積もり/.test(await page.textContent('#sheet-body')) && /LINEで/.test(await page.textContent('#sheet-body')), 'LINEの記録の詳細に見積もりの前提が出る');
    await page.click('#sheet-close');
    await page.click('#md-prev');
    await page.waitForTimeout(250);
    const names = await page.$$eval('.meal-name', e => e.map(x => x.textContent));
    check(JSON.stringify(names) === JSON.stringify(['オートミール', '唐揚げ、ビール2杯']), `同じ日の端末の記録とLINEの記録が時刻順に並ぶ（${names.join('／')}）`);

    await tab(page, 'calendar');
    check((await page.$$eval('.trend-label', e => e.map(x => x.textContent))).includes('体重'), '記録タブの体重推移にLINEの体重が入る');

    /* ============ メニューを始める ============ */
    await tab(page, 'workout');
    check(/トレーナーのメニュー/.test(await screenText(page)) && await page.isVisible('#trainer-card [data-tr="apply"]'), '筋トレタブにもメニューと「このメニューで始める」が出る');
    await page.click('#trainer-card [data-tr="apply"]');
    await page.waitForTimeout(350);
    let s2 = await readState(page);
    let ent = s2.workouts[d0].entries;
    check(ent.length === 2 && ent[0].exId === 'px01' && ent[0].sets.length === 3 && ent[0].sets[0].w === 62.5 && ent[0].sets[0].r === 8 && ent[0].sets[0].done === false && ent[0].fromPlan === true, 'メニューが今日の記録に入る（重量・回数つき、未完了）');
    check(s2.workouts[d0].planAt === 'v1' && /セット済み/.test(await page.textContent('#trainer-card')) && !(await page.$('#trainer-card [data-tr="apply"]')), 'セット済みの表示に変わる');
    check(await page.inputValue('.set-in[data-ei="0"][data-si="0"][data-k="w"]') === '62.5', '入力欄に重量が入っている');

    /* 1種目だけ始めてから、LINEでメニューが変わる */
    await page.click('.set-check[data-ei="0"][data-si="0"]');
    await page.waitForTimeout(200);
    if (await page.isVisible('#rtb-skip')) await page.click('#rtb-skip'); // 休憩タイマーの全画面表示を閉じる
    check(await page.evaluate(() => !!Sync.timer), '記録を変えると同期が予約される');
    st.remote.plans[d0] = Object.assign({}, st.remote.plans[d0], {
      updatedAt: 'v2', title: '胸（軽め）',
      items: [
        { exId: 'px01', name: 'ベンチプレス', unit: 'kg', sets: [{ w: 50, r: 10 }], note: '' },
        { exId: 'px05', name: 'ダンベルフライ', unit: 'kg', sets: [{ w: 10, r: 12 }, { w: 10, r: 12 }], note: '' },
      ],
    });
    await page.evaluate(() => trainerSync());
    await page.waitForFunction(() => /胸（軽め）/.test(document.querySelector('#screen').textContent));
    const sent = st.requests[st.requests.length - 1].body.workouts.days[d0];
    check(sent.entries[0].sets[0].done === true && sent.entries[0].sets[0].w === 62.5, '今日やったセットがトレーナーに送られる');
    s2 = await readState(page);
    ent = s2.workouts[d0].entries;
    check(ent.length === 2 && ent[0].exId === 'px01' && ent[0].sets.length === 3 && ent[0].sets[0].done === true, 'メニューが変わっても、始めた種目の記録はそのまま');
    check(ent[1].exId === 'px05' && ent[1].sets.length === 2 && !ent.some(e => e.exId === 'px04'), '手をつけていない種目は新しいメニューに入れ替わる');
    check(s2.workouts[d0].planAt === 'v2' && /セット済み/.test(await page.textContent('#trainer-card')), '入れ替え後もセット済みのまま');

    /* 休養日に変わったら、手をつけていない種目だけ外す */
    st.remote.plans[d0] = { date: d0, type: 'rest', title: '休養日', minutes: 0, items: [], rationale: '疲れが溜まっている。', advice: '早く寝よう。', status: 'confirmed', updatedAt: 'v3' };
    await page.evaluate(() => trainerSync());
    await page.waitForFunction(() => /休養日/.test(document.querySelector('#screen').textContent));
    ent = (await readState(page)).workouts[d0].entries;
    check(ent.length === 1 && ent[0].exId === 'px01', '休養日に変わると、未着手の種目だけ外れる');
    check(/✓ 決定/.test(await page.textContent('#trainer-card')), '確定したメニューには「決定」が付く');

    /* 入力の途中は描き直さない */
    await page.focus('.set-in[data-ei="0"][data-si="1"][data-k="r"]');
    st.remote.plans[d0] = Object.assign({}, st.remote.plans[d0], { updatedAt: 'v4', title: '完全休養' });
    await page.evaluate(() => trainerSync());
    await page.waitForFunction(() => state.remote.plans[todayStr()].title === '完全休養');
    check(await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('set-in')) && !/完全休養/.test(await screenText(page)), '入力の途中は画面を描き直さない（打っている欄が消えない）');
    await page.evaluate(() => document.activeElement.blur());

    /* 同期の失敗 */
    st.status = 500;
    await page.evaluate(() => trainerSync());
    await tab(page, 'home');
    check(/同期できていません/.test(await page.textContent('#sync-line')), '同期に失敗したらホームに出る');
    check(/残り\s*1550/.test((await screenText(page)).replace(/,/g, '')), '失敗しても前に届いたデータは残る');
    st.status = 200;
    await page.evaluate(() => trainerSync());
    await tab(page, 'home');
    check(/同期済み/.test(await page.textContent('#sync-line')), '次に成功すれば表示が戻る');

    /* 開き直しても残り、起動時に同期する */
    const n = st.requests.length;
    await page.reload({ waitUntil: 'networkidle' });
    check(st.requests.length === n + 1 && /完全休養/.test(await screenText(page)), '開き直すと起動時に同期し、届いたデータも残っている');

    /* バックアップに接続コードを入れない */
    const backup = await page.evaluate(async () => {
      let text = '';
      const orig = URL.createObjectURL, click = HTMLAnchorElement.prototype.click;
      URL.createObjectURL = (b) => { b.text().then(t => { text = t; }); return '#'; };
      HTMLAnchorElement.prototype.click = () => {}; // 実際のダウンロードはしない
      await exportData();
      await new Promise(r => setTimeout(r, 100));
      URL.createObjectURL = orig; HTMLAnchorElement.prototype.click = click;
      return JSON.parse(text).state.settings.trainer;
    });
    check(backup.url === '' && backup.token === '', 'バックアップに接続先とトークンを含めない');

    /* 解除 */
    await tab(page, 'settings');
    await page.selectOption('#tr-gym', 'h');
    await page.click('#tr-unlink');
    await page.click('#cf-yes');
    await page.waitForSelector('#tr-code');
    const s3 = await readState(page);
    check(s3.settings.trainer.token === '' && s3.settings.trainer.gym === 'h' && Object.keys(s3.remote.meals).length === 0 && Object.keys(s3.remote.plans).length === 0, '解除すると接続と届いたデータを消す（ジムの選択は残す）');
    check(s3.workouts[d0].entries.length === 1, '解除しても筋トレの記録は残る');
    const m = st.requests.length;
    await page.evaluate(() => trainerSync());
    check(st.requests.length === m, '解除後は送らない');

    check(page._errs.length === 0, `JSエラーなし (${page._errs.slice(0, 2).join(';').slice(0, 200)})`);
  }

  /* ============ ジムの絞り込み・未連携のLINE ============ */
  {
    const page = await freshPage();
    const st = { requests: [], remote: Object.assign(makeRemote(), { lineLinked: false, plans: {}, meals: {}, weights: [] }) };
    await mock(page, st);
    await seed(page, Object.assign({}, SEED, { settings: { apiKey: '', trainer: { url: GAS_URL, token: 'tok123', gym: 'h' } } }));
    await open(page);
    await page.waitForFunction(() => state.remote.syncedAt > 0);
    const ids = st.requests[0].body.catalog.map(e => e.id);
    check(ids.includes('px77') && !ids.includes('px85'), 'ジムをホリデイにすると、種目の一覧もホリデイのものになる');
    check(/まだ届いていません/.test(await screenText(page)), 'メニューが無い日は、LINEで頼めることを案内する');
    check(!(await page.$('#weight-card svg')), '体重が1件だけならグラフは出さない');
    await tab(page, 'settings');
    check(/LINE側がまだ未登録/.test(await page.textContent('#tr-status')), 'LINE側が未登録なら、その旨を出す');
    check(page._errs.length === 0, `JSエラーなし (${page._errs.slice(0, 2).join(';').slice(0, 200)})`);
  }

  await close();
  server.close();
  finish();
})();
