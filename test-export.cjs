/* v3.2.0 食事を隠す（既定）・筋トレの記録を書き出す（テキスト／CSV）のテスト */
const fs = require('fs');
const path = require('path');
const { startServer, makeChecker, dayKey, seed, launch, readState } = require('./test-helpers.cjs');

const PORT = 4335;
const URL0 = `http://localhost:${PORT}/index.html`;
const tab = async (page, t) => { await page.click(`.tabbar button[data-tab="${t}"]`); await page.waitForTimeout(300); };
const text = (page) => page.textContent('#screen');

(async () => {
  const { check, finish } = makeChecker();
  const server = await startServer(PORT);
  const { freshPage, close } = await launch();
  const shots = path.join(__dirname, 'shots');
  const d0 = dayKey(0), d2 = dayKey(2), d40 = dayKey(40), d100 = dayKey(100);

  const data = {
    customExercises: [
      { id: 'cX1', name: '=HYPERLINK("http://x","押して")', muscle: 'arms', unit: 'kg' },
      { id: 'cX2', name: 'ケーブル,クランチ "重め"', muscle: 'core', unit: 'kg' },
    ],
    workouts: {
      [d0]: { memo: '肩が少し重い', entries: [
        { id: 'e1', exId: 'px01', sets: [{ w: 60, r: 10, done: true }, { w: 62.5, r: 8, done: true }, { w: 62.5, r: 6, done: false }] },
        { id: 'e2', exId: 'px07', sets: [{ w: null, r: 20, done: true }] },                 // 腕立て（回数だけ）
        { id: 'e3', exId: 'px60', sets: [{ w: 3, r: 20, done: true }] },                    // ランニング 20分 3km
        { id: 'e4', exId: 'px50', sets: [{ w: null, r: 2, done: true }] },                  // プランク 2分
        { id: 'e5', exId: 'px12', sets: [{ w: 40, r: 10, done: false }] },                  // 1つも完了していない種目
      ] },
      [d2]: { memo: '', entries: [
        { id: 'e6', exId: 'cX1', sets: [{ w: 10, r: 12, done: true }] },
        { id: 'e7', exId: 'cX2', sets: [{ w: 25, r: 15, done: true }] },
        { id: 'e8', exId: 'cGONE', sets: [{ w: 30, r: 5, done: true }] },                   // 消した種目
      ] },
      [d40]: { memo: '', entries: [{ id: 'e9', exId: 'px20', sets: [{ w: 80, r: 5, done: true }] }] },
      [d100]: { memo: '', entries: [{ id: 'e10', exId: 'px10', sets: [{ w: 100, r: 3, done: true }] }] },
    },
    meals: { [d0]: [{ id: 'm1', time: '08:00', name: 'オートミール', kcal: 420, p: 38, f: 8, c: 52, items: [] }] },
  };

  /* ===== 1. 食事は既定で隠す ===== */
  {
    const page = await freshPage();
    await seed(page, { ...data, settings: { showMeals: false } });
    await page.goto(URL0, { waitUntil: 'networkidle' });
    check(!(await page.isVisible('.tabbar button[data-tab="meals"]')), '食事タブが出ない');
    check(await page.$$eval('.tabbar button', bs => bs.filter(b => b.offsetParent !== null).length) === 5, 'タブは5つ（ホーム・筋トレ・記録・相談・設定）');
    const home = await text(page);
    check(/今日の筋トレ/.test(home) && !/今日の食事/.test(home) && !/kcal/.test(home), 'ホームに食事・カロリーが出ない');
    check(!/食事/.test(home), `ホームの提案やLINEの案内にも「食事」が出ない`);
    await page.screenshot({ path: path.join(shots, 'v32-home.png') });

    await tab(page, 'calendar');
    const cal = await text(page);
    check(!/食事/.test(cal) && !/オートミール/.test(cal) && await page.$('.cd.m') === null, '記録タブに食事（点・一覧・凡例）が出ない');
    check(/ベンチプレス/.test(cal) && /2セット/.test(cal) && /60kg×10, 62\.5kg×8/.test(cal), '記録タブの日ごとの欄に、種目ごとのセット数と重さ×回数が出る');

    await tab(page, 'advisor');
    check(!(await page.isVisible('#adv-gen-m')) && await page.isVisible('#adv-gen-w'), '相談タブ：献立ボタンは出ず、メニューボタンは出る');

    await tab(page, 'settings');
    const st = await text(page);
    check(!(await page.$('#st-kcal')) && !(await page.$('#ib-calc')) && !/目標カロリー/.test(st), '設定：カロリー・PFCの目標と InBody からの目標計算が出ない');
    check(await page.$('#st-weight') !== null && await page.$('#ib-photo') !== null, '設定：体重と InBody の取り込みは残る');
    await page.fill('#st-weight', '70');
    await page.dispatchEvent('#st-weight', 'change');
    const s1 = await readState(page);
    check(s1.settings.profile.weight === 70 && s1.settings.targets.kcal === 2200, '体重を変えても、隠している目標の値は壊れない');
    check(s1.meals[d0].length === 1, '食事の記録そのものは消えない');

    // 設定のスイッチで戻せる
    await page.click('#st-show-meals');
    await page.waitForTimeout(300);
    check(await page.isVisible('.tabbar button[data-tab="meals"]') && await page.$('#st-kcal') !== null, 'スイッチをオンにすると食事タブと目標が戻る');
    await tab(page, 'home');
    check(/今日の食事/.test(await text(page)), 'オンならホームに今日の食事が出る');
    await tab(page, 'meals');
    check(/オートミール/.test(await text(page)), 'オンなら以前の食事の記録がそのまま見える');
    await tab(page, 'settings');
    await page.click('#st-show-meals');
    await page.waitForTimeout(300);
    check(!(await page.isVisible('.tabbar button[data-tab="meals"]')), 'オフにするとまた隠れる');
    check((page._errs || []).length === 0, `食事を隠す流れでエラーが出ない ${(page._errs || []).join(' | ')}`);
  }

  /* ===== 2. 設定が無い（これまで使っていた端末）も既定は隠す ===== */
  {
    const page = await freshPage();
    await page.addInitScript(([d]) => {
      if (sessionStorage.getItem('__s')) return;
      sessionStorage.setItem('__s', '1');
      sessionStorage.setItem('kinmeshi_unlocked_at', String(Date.now()));
      localStorage.setItem('kinmeshi_lock', JSON.stringify({ v: 1, salt: 'YQ', iter: 1000, hash: 'x', relock: 300 }));
      // v3.1.0 までの保存データ（showMeals が無い）
      localStorage.setItem('kinmeshi_v1', JSON.stringify({ ver: 1, settings: { apiKey: '', model: 'm', targets: { kcal: 2000, p: 120, f: 50, c: 250 }, profile: { weight: 65, goal: 'keep' } }, workouts: {}, meals: { [d]: [{ id: 'm', name: 'カレー', kcal: 700 }] } }));
    }, [d0]);
    await page.goto(URL0, { waitUntil: 'networkidle' });
    check(!(await page.isVisible('.tabbar button[data-tab="meals"]')) && !/今日の食事/.test(await text(page)), 'これまでの保存データで開いても、食事は隠れている');
    check((await readState(page)).meals[d0][0].name === 'カレー', '以前の食事の記録は保存データに残っている');
  }

  /* ===== 3. 書き出し ===== */
  {
    const page = await freshPage();
    await seed(page, { ...data, settings: { showMeals: false } });
    await page.goto(URL0, { waitUntil: 'networkidle' });
    await tab(page, 'calendar');
    check(await page.isVisible('#cal-export'), '記録タブに「筋トレの記録を書き出す」がある');
    await page.click('#cal-export');
    await page.waitForTimeout(300);
    const sum30 = await page.textContent('#xp-sum');
    check(/^2日 ・ 7種目 ・ 8セット/.test(sum30), `直近30日：日数・種目数・セット数が出る（${sum30}）`);
    const pre = await page.textContent('#xp-pre');
    check(/ベンチプレス\n　1セット目　60kg × 10回\n　2セット目　62\.5kg × 8回\n腕立て伏せ/.test(pre), '種目ごとに、何セット目に何kgを何回やったかが並ぶ');
    check(!/62\.5kg × 6回/.test(pre) && !/ラットプルダウン/.test(pre), '完了していないセット・種目は出さない');
    check(/腕立て伏せ\n　1セット目　20回/.test(pre), '自重は回数');
    check(/ランニング\n　1セット目　20分 ・ 3km（6'40"\/km）/.test(pre), '有酸素は時間・距離・ペース');
    check(/プランク\n　1セット目　2分/.test(pre), '時間で測る種目は分');
    check(/メモ: 肩が少し重い/.test(pre), 'その日のメモも出る');
    check(/（削除した種目）\n　1セット目　30kg × 5回/.test(pre), '消した種目の記録も落とさない');
    check(pre.indexOf('■') < pre.lastIndexOf('■') && pre.indexOf('押して') < pre.indexOf('ベンチプレス'), '古い日から順に並ぶ');
    check(/総ボリューム 1,100kg/.test(pre), `その日の総ボリュームが出る（60×10＋62.5×8＝1,100）`);
    check(!/オートミール/.test(pre) && !/kcal/.test(pre), '食事は書き出さない');
    check(await page.evaluate(() => !document.querySelector('#xp-pre a, #xp-pre img')), '種目名は文字として出す（HTMLにしない）');
    await page.screenshot({ path: path.join(shots, 'v32-export.png') });

    // 期間
    await page.click('#xp-seg button[data-r="90"]');
    await page.waitForTimeout(150);
    check(/^3日 ・ 8種目 ・ 9セット/.test(await page.textContent('#xp-sum')) && /スクワット\n　1セット目　80kg × 5回/.test(await page.textContent('#xp-pre')), '直近90日にすると40日前の記録が入る');
    await page.click('#xp-seg button[data-r="all"]');
    await page.waitForTimeout(150);
    check(/^4日 ・ 9種目 ・ 10セット/.test(await page.textContent('#xp-sum')) && /デッドリフト\n　1セット目　100kg × 3回/.test(await page.textContent('#xp-pre')), 'すべてにすると100日前の記録も入る');

    // CSV
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#xp-csv')]);
    const p = path.join(shots, 'v32-export.csv');
    await dl.saveAs(p);
    const raw = fs.readFileSync(p);
    check(raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF, 'CSVはBOM付き（Excelで文字化けしない）');
    const csv = raw.toString('utf8').replace(/^\ufeff/, '');
    const lines = csv.trim().split('\r\n');
    const fn = dl.suggestedFilename();
    check(/^kinmeshi_workout_\d{8}-\d{8}\.csv$/.test(fn), `ファイル名に期間が入る（${fn}）`);
    check(lines[0] === '日付,曜日,種目,部位,セット,重量(kg),回数,時間(分),距離(km),ボリューム(kg),メモ', 'CSVの見出し');
    check(lines.length === 11, `CSVは1セット1行（見出し＋10行）: ${lines.length}`);
    const dow = ['日', '月', '火', '水', '木', '金', '土'][new Date().getDay()];
    check(lines.includes(`${d0},${dow},ベンチプレス,胸,1,60,10,,,600,肩が少し重い`), 'ベンチプレス1セット目の行（重量・回数・ボリューム・メモ）');
    check(lines.includes(`${d0},${dow},ベンチプレス,胸,2,62.5,8,,,500,`), 'ベンチプレス2セット目の行（メモはその日の最初の行だけ）');
    check(lines.includes(`${d0},${dow},腕立て伏せ,胸,1,,20,,,,`), '自重の行は回数だけ');
    check(lines.includes(`${d0},${dow},ランニング,有酸素,1,,,20,3,,`), '有酸素の行は時間と距離');
    check(lines.includes(`${d0},${dow},プランク,腹・体幹,1,,,2,,,`), 'プランクの行は時間');
    check(csv.includes(`"'=HYPERLINK(""http://x"",""押して"")"`), '= で始まる種目名は数式として動かないようにする');
    check(csv.includes(`"ケーブル,クランチ ""重め"""`), 'カンマや " を含む種目名は正しく囲む');
    check(lines[1].startsWith(d100) && lines[lines.length - 1].startsWith(d0), 'CSVも古い日から順');

    // テキスト保存
    const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#xp-txt')]);
    const p2 = path.join(shots, 'v32-export.txt');
    await dl2.saveAs(p2);
    const txt = fs.readFileSync(p2, 'utf8');
    check(/\.txt$/.test(dl2.suggestedFilename()) && /筋トレの記録/.test(txt) && /4日 ・ 9種目 ・ 10セット/.test(txt) && /2セット目　62\.5kg × 8回/.test(txt), 'テキストで保存できる（画面の見本と同じ内容）');

    // コピー
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.click('#xp-copy');
    await page.waitForTimeout(200);
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    check(/1セット目　60kg × 10回/.test(clip), 'コピーできる');

    // 設定からも開ける
    await page.click('#sheet-close');
    await tab(page, 'settings');
    await page.click('#st-export-log');
    await page.waitForTimeout(200);
    check(await page.textContent('.sheet-title') === '筋トレの記録を書き出す', '設定の「データ」からも開ける');
    check((page._errs || []).length === 0, `書き出しの流れでエラーが出ない ${(page._errs || []).join(' | ')}`);
  }

  /* ===== 4. 記録が無いとき ===== */
  {
    const page = await freshPage();
    await seed(page, { settings: { showMeals: false } });
    await page.goto(URL0, { waitUntil: 'networkidle' });
    await tab(page, 'calendar');
    await page.click('#cal-export');
    await page.waitForTimeout(200);
    check(/完了したセットはありません/.test(await page.textContent('#xp-sum')) && !(await page.isVisible('#xp-csv')), '記録が無いときはその旨を出し、保存ボタンは出さない');
  }

  await close();
  server.close();
  finish();
})().catch(e => { console.error(e); process.exit(1); });
