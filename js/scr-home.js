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

/* 今週の帯（日曜はじまり。記録タブのカレンダーと同じ）と、今日の筋トレの行 */
function weekCardHtml(d) {
  const start = addDays(d, -strToDate(d).getDay());
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const trained = days.filter(x => workoutDoneSets(x) > 0).length;
  const strip = days.map((x, i) => {
    const done = workoutDoneSets(x) > 0;
    return `
        <button class="wk-day${done ? ' done' : ''}${x === d ? ' today' : ''}" data-d="${x}" aria-label="${fmtDateJa(x)}${done ? ' 筋トレ済み' : ''}" ${x > d ? 'disabled' : ''}>
          <small>${WEEKDAYS_JA[i]}</small><b>${strToDate(x).getDate()}</b><i></i>
        </button>`;
  }).join('');

  // 今日の部位：記録に入れた種目 → 無ければトレーナーのメニュー
  const w = workoutOf(d);
  const entries = w ? w.entries : [];
  const planItems = planUsableItems(planFor(d));
  const exs = (entries.length ? entries : planItems).map(e => exById(e.exId)).filter(Boolean);
  const muscles = Object.keys(MUSCLES).filter(m => exs.some(ex => ex.muscle === m));
  const total = entries.reduce((a, e) => a + e.sets.length, 0);
  const done = workoutDoneSets(d);
  const vol = workoutVolume(d), cMin = cardioMinutes(d);
  const amount = [vol > 0 ? `${Math.round(vol).toLocaleString()}kg` : '', cMin > 0 ? `有酸素${cMin}分` : ''].filter(Boolean).join(' ・ ');
  const sub = total
    ? `${done} / ${total}セット`
    : exs.length ? `${exs.length}種目の予定` : 'まだ記録がありません';
  const label = !total ? '開く' : done === 0 ? '始める' : done < total ? '続ける' : '見る';
  // 目立つボタンは1画面に1つ。トレーナーの「このメニューで始める」が出るときは譲る
  const waiting = planItems.length > 0 && !planIsApplied(d, planFor(d));
  const strong = !waiting && (!total || done < total);
  return `
    <section class="card week-card">
      <div class="wk-head"><span>今週</span><span>筋トレ <b>${trained}</b>日</span></div>
      <div class="wk-strip">${strip}</div>
      <div class="td-row">
        <span class="td-ic" aria-hidden="true">${ICONS.workout}</span>
        <div class="td-t">
          <h2 class="td-label">今日の筋トレ</h2>
          ${muscles.length ? `<div class="td-name">${muscles.map((m, i) => `<span class="nw">${MUSCLES[m].label}${i < muscles.length - 1 ? '・' : ''}</span>`).join('')}</div>` : ''}
          <div class="td-sub">${sub}</div>
        </div>
        ${bodyMapMini(muscles)}
        <button class="btn ${strong ? 'primary' : 'ghost'} small" id="tw-open">${label}</button>
      </div>
      ${total ? `<div class="td-prog"><div class="prog" aria-hidden="true"><i style="width:${Math.round(done / total * 100)}%"></i></div>${amount ? `<span>${amount}</span>` : ''}</div>` : ''}
    </section>`;
}

function renderHome(el) {
  const d = todayStr();
  const t = mealTotals(d);
  const g = state.settings.targets;
  const remain = g.kcal - t.kcal;
  const over = t.kcal > g.kcal * 1.05;
  const streak = streakDays();
  const meals = mealsOn();
  const sugs = [...workoutSuggestions(d), ...(meals ? mealSuggestions(d) : [])].slice(0, 3);
  const linked = trainerLinked();
  const hasMeals = mealsOf(d).length > 0;

  el.innerHTML = `
    <header class="screen-head">
      <div>
        <h1 class="app-title">筋メシ</h1>
        <div class="app-sub">${fmtDateJa(d)}</div>
      </div>
      ${streak > 0 ? `<span class="streak-chip">🔥 ${streak}日連続</span>` : ''}
    </header>

    ${weekCardHtml(d)}

    ${trainerCardHtml(d)}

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
  el.querySelectorAll('.wk-day').forEach(b => b.addEventListener('click', () => {
    App.calSel = b.dataset.d;
    App.calMonth = b.dataset.d.slice(0, 7);
    switchTab('calendar');
  }));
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
