/* v3.4.0 記録タブの「種目ごとの伸び」のテスト */
const path = require('path');
const { startServer, makeChecker, dayKey, seed, launch } = require('./test-helpers.cjs');

const PORT = 4336;
const { check, finish } = makeChecker();

(async () => {
  const server = await startServer(PORT);
  const { freshPage, close } = await launch();
  const open = async (workouts, scheme = 'dark') => {
    const page = await freshPage();
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize({ width: 320, height: 844 });
    await seed(page, { workouts, settings: { showMeals: false } });
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'networkidle' });
    await page.click('.tabbar button[data-tab="calendar"]');
    return page;
  };
  const day = (...es) => ({ memo: '', entries: es.map(([exId, w, r, done = true], i) => ({ id: 'e' + i, exId, sets: [{ w, r, done }] })) });
  const row = (page, id) => page.$eval(`[data-growth="${id}"]`, e => e.textContent.replace(/\s+/g, ' '));

  const page = await open({
    [dayKey(20)]: day(['px01', 60, 30], ['px20', 80, 1]),
    [dayKey(10)]: day(['px01', 65, 30], ['px50', null, 2]),
    [dayKey(3)]: day(['px01', 70, 30], ['px20', 70, 1], ['px12', 40, 10, false]),
  });
  // 推定MAX（Epley）= 重量 × (1 + 30/30) = 2倍
  check(/140kg/.test(await row(page, 'px01')) && /\+20kg/.test(await row(page, 'px01')) && /3回/.test(await row(page, 'px01')), '最新の推定MAXと、最初の記録からの伸びが出る');
  check(/−\d/.test(await row(page, 'px20')) && !(await page.$('[data-growth="px20"] .up')), '下がった種目はマイナスで出る（伸びの色は付けない）');
  check(/まだ1回/.test(await row(page, 'px50')) && /2分/.test(await row(page, 'px50')), '1回だけの種目は差を出さない');
  check(await page.$('[data-growth="px12"]') === null, '完了していないセットだけの種目は出さない');
  check(await page.$eval('.gr-row', e => e.dataset.growth) === 'px01', '最近やった種目が上');
  check(await page.$('#gr-more') === null, '少ないうちは「すべて見る」を出さない');
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '幅320pxでも横にはみ出さない');
  await page.$eval('.gr-card', e => e.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: path.join(__dirname, 'shots', 'v34-growth-dark.png') });
  await page.click('[data-growth="px01"]');
  check(/ベンチプレスの成長/.test(await page.textContent('.sheet-title')) && /140kg/.test(await page.textContent('.trend-best')), 'タップで成長グラフが開く');

  const many = await open({ [dayKey(1)]: day(...['px01', 'px10', 'px12', 'px20', 'px30', 'px50', 'px62'].map(id => [id, 10, 10])) }, 'light');
  const shown = () => many.$$eval('.gr-row', rs => rs.filter(r => r.offsetParent).length);
  check(await shown() === 6 && /7種目/.test(await many.textContent('#gr-more')), '7種目以上は6つまで出す');
  await many.click('#gr-more');
  check(await shown() === 7 && await many.$('#gr-more') === null, '「すべて見る」で全部出る');

  const empty = await open({});
  check(/種目ごとの伸びがここに出ます/.test(await empty.textContent('.gr-card')), '記録が無いときは案内を出す');
  check([page, many, empty].every(p => p._errs.length === 0), 'JSエラーなし');

  await close();
  server.close();
  finish();
})();
