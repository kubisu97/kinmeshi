/* 筋メシ - ホーム画面（今日の状況を見る） */
'use strict';

/* 体重のカード: 最新の値と、約1週間前からの変化 */
function weightCardHtml() {
  const recs = bodyRecords();
  if (!recs.length) return '';
  const last = recs[recs.length - 1];
  const weekAgo = addDays(last.date, -5);
  const base = [...recs].reverse().find(r => r.date <= weekAgo && daysBetween(r.date, last.date) <= 14) || null;
  const diff = base ? round1(last.weight - base.weight) : null;
  const pts = recs.slice(-14).map(r => ({ v: r.weight, label: fmtDateJa(r.date) }));
  return `
    <section class="card" id="weight-card">
      <h2 class="card-title">体重</h2>
      <div class="wt-row">
        <div class="wt-now"><b>${last.weight}</b><span>kg</span></div>
        <div class="wt-side">
          <div class="muted">${fmtDateJa(last.date)}${last.bf != null ? ` ・ 体脂肪 ${last.bf}%` : ''}</div>
          ${diff != null ? `<div class="wt-diff">${daysBetween(base.date, last.date)}日前より <b>${diff > 0 ? '+' : ''}${diff}</b> kg</div>` : ''}
        </div>
      </div>
      ${pts.length >= 2 ? lineChart({ points: pts, unit: 'kg' }) : ''}
    </section>`;
}

function renderHome(el) {
  const d = todayStr();
  const t = mealTotals(d);
  const g = state.settings.targets;
  const remain = g.kcal - t.kcal;
  const over = t.kcal > g.kcal * 1.05;
  const streak = streakDays();
  const muscles = workoutMuscles(d);
  const vol = workoutVolume(d);
  const doneSets = workoutDoneSets(d);
  const meals = mealsOn();
  const sugs = [...workoutSuggestions(d), ...(meals ? mealSuggestions(d) : [])].slice(0, 3);
  const linked = trainerLinked();
  const hasMeals = mealsOf(d).length > 0;

  el.innerHTML = `
    <header class="screen-head">
      <div>
        <div class="app-sub">${fmtDateJa(d)}</div>
        <h1 class="app-title">筋メシ</h1>
      </div>
      ${streak > 0 ? `<span class="streak-chip">🔥 ${streak}日連続</span>` : ''}
    </header>

    ${trainerCardHtml(d)}

    <section class="card">
      <h2 class="card-title">今日の筋トレ</h2>
      ${doneSets > 0 ? `
        <div class="today-workout">
          <div class="tw-main">${muscles.map(m => `<span class="chip">${MUSCLES[m].label}</span>`).join('')}</div>
          <div class="tw-stats">${doneSets}セット${vol > 0 ? ` ・ 総ボリューム <b>${Math.round(vol).toLocaleString()}</b>kg` : ''}${cardioMinutes(d) > 0 ? ` ・ 有酸素 <b>${cardioMinutes(d)}</b>分` : ''}</div>
          <button class="btn ghost small" id="tw-open">記録を見る</button>
        </div>` : `
        <div class="today-workout empty">
          <div class="tw-stats muted">まだ記録がありません</div>
          <button class="btn ${planFor(d) && planUsableItems(planFor(d)).length ? 'ghost' : 'primary'} small" id="tw-open">筋トレの記録を開く</button>
        </div>`}
    </section>

    ${!meals ? '' : `<section class="card">
      <h2 class="card-title">今日の食事</h2>
      <div class="kcal-panel">
        ${donutMeter({ value: t.kcal, goal: g.kcal, over })}
        <div class="kcal-side">
          <div class="kcal-remain">${over
            ? `<span class="over-chip">⚠ ${Math.round(t.kcal - g.kcal)}kcal 超過</span>`
            : `残り <b>${Math.max(0, Math.round(remain))}</b> kcal`}</div>
          <div class="meters">
            ${pfcMeterRow('P', '--c-p', t.p, g.p, 'g')}
            ${pfcMeterRow('F', '--c-f', t.f, g.f, 'g')}
            ${pfcMeterRow('C', '--c-c', t.c, g.c, 'g')}
          </div>
        </div>
      </div>
      ${hasMeals ? '' : `<div class="hint" style="margin-top:8px">${linked ? '食べたものをLINEでトレーナーに送ると、ここに出ます。' : 'LINEトレーナーとつなぐと、LINEで送った食事がここに出ます。'}</div>`}
    </section>`}

    ${weightCardHtml()}

    ${sugs.length ? `<h2 class="section-title">今日の提案</h2>${suggestionCardsHtml(sugs)}` : ''}

    ${linked ? `<div class="sync-line" id="sync-line">${syncStatusText()}</div>` : ''}
  `;

  el.querySelector('#tw-open').addEventListener('click', () => switchTab('workout'));
  wireTrainerCard(el, d, () => switchTab('workout'));
  wireSuggestionCards(el);
  initChartTips(el);
}

/* 「最終同期 12:34」などの一行 */
function syncStatusText() {
  const r = state.remote || {};
  if (Sync.lastErr) return `⚠ 同期できていません: ${esc(Sync.lastErr)}`;
  if (!r.syncedAt) return 'トレーナーと同期しています…';
  const dt = new Date(r.syncedAt);
  const same = dateToStr(dt) === todayStr();
  const hm = `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
  return `トレーナーと同期済み（${same ? '' : fmtDateJa(dateToStr(dt)) + ' '}${hm}）`;
}
