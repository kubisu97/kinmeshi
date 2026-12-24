/* 筋メシ - 筋トレ画面 */
'use strict';

/* AIコーチとの会話（アプリを開いている間だけ保持） */
const coachChat = { history: [], busy: false };

function openCoachChat() {
  const body = sheet('💬 AIコーチに質問', `
    <div id="chat-log" class="chat-log"></div>
    <div class="chat-input-row">
      <input type="text" class="input" id="chat-in" placeholder="例: なんでその重量なの？" autocomplete="off">
      <button class="btn primary" id="chat-send">送信</button>
    </div>
    <div class="an-note">アドバイスの根拠、別の種目への置き換え、食事の代替案など、納得いくまで聞いてください。</div>
  `);
  const log = body.querySelector('#chat-log');
  const inp = body.querySelector('#chat-in');
  const sendBtn = body.querySelector('#chat-send');
  const renderLog = () => {
    // 最初の要素（記録データ入りの長いプロンプト）は隠して、アドバイス以降を表示
    log.innerHTML = coachChat.history.slice(1).map(m =>
      `<div class="chat-msg ${m.role === 'model' ? 'ai' : 'user'}">${esc(m.text)}</div>`
    ).join('') + (coachChat.busy ? '<div class="chat-msg ai typing">考え中…</div>' : '');
    log.scrollTop = log.scrollHeight;
  };
  renderLog();
  const send = async () => {
    const q = inp.value.trim();
    if (!q || coachChat.busy) return;
    inp.value = '';
    coachChat.history.push({ role: 'user', text: q });
    coachChat.busy = true;
    sendBtn.disabled = true;
    renderLog();
    try {
      const a = await geminiChat(coachChat.history);
      coachChat.history.push({ role: 'model', text: a.trim() });
    } catch (e) {
      // 失敗したら質問を入力欄に戻して再送できるように
      coachChat.history.pop();
      inp.value = q;
      toast(e.message === 'NO_KEY' ? '設定画面でAPIキーを設定してください' : e.message, 3000);
    }
    coachChat.busy = false;
    sendBtn.disabled = false;
    renderLog();
  };
  sendBtn.addEventListener('click', send);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
  inp.focus();
}

function ensureWorkout(date) {
  if (!state.workouts[date]) state.workouts[date] = { entries: [], memo: '' };
  return state.workouts[date];
}

function unitInputsHtml(ex, s, ei, si) {
  if (ex.unit === 'kg') {
    return `
      <input type="number" inputmode="decimal" step="0.5" min="0" class="set-in w-in" value="${s.w ?? ''}" placeholder="0" data-ei="${ei}" data-si="${si}" data-k="w" aria-label="重量">
      <span class="set-x">kg ×</span>
      <input type="number" inputmode="numeric" step="1" min="0" class="set-in r-in" value="${s.r ?? ''}" placeholder="0" data-ei="${ei}" data-si="${si}" data-k="r" aria-label="回数">
      <span class="set-x">回</span>`;
  }
  if (isCardioDistance(ex)) {
    const pace = cardioPaceText(ex, s.r, s.w);
    return `
      <input type="number" inputmode="numeric" step="1" min="0" class="set-in r-in" value="${s.r ?? ''}" placeholder="0" data-ei="${ei}" data-si="${si}" data-k="r" aria-label="時間（分）">
      <span class="set-x">分</span>
      <input type="number" inputmode="decimal" step="0.1" min="0" class="set-in km-in" value="${s.w ?? ''}" placeholder="－" data-ei="${ei}" data-si="${si}" data-k="w" aria-label="距離（km）">
      <span class="set-x">km</span>
      <span class="set-pace">${pace}</span>`;
  }
  const u = ex.unit === 'min' ? '分' : '回';
  return `
      <input type="number" inputmode="numeric" step="1" min="0" class="set-in r-in wide" value="${s.r ?? ''}" placeholder="0" data-ei="${ei}" data-si="${si}" data-k="r" aria-label="${u}数">
      <span class="set-x">${u}</span>`;
}

function renderWorkout(el) {
  const date = App.wDate;
  const w = workoutOf(date) || { entries: [] };
  const vol = workoutVolume(date);
  const doneSets = workoutDoneSets(date);

  const entriesHtml = w.entries.map((entry, ei) => {
    const ex = exById(entry.exId);
    if (!ex) return '';
    const last = lastSessionOf(entry.exId, date);
    const target = nextTarget(entry.exId, date);
    const setsHtml = entry.sets.map((s, si) => `
      <div class="set-row ${s.done ? 'done' : ''} ${isCardioDistance(ex) ? 'cardio' : ''}">
        <span class="set-no">${si + 1}</span>
        ${unitInputsHtml(ex, s, ei, si)}
        <button class="set-check" data-ei="${ei}" data-si="${si}" aria-label="完了">${s.done ? '✓' : ''}</button>
        <button class="set-del" data-ei="${ei}" data-si="${si}" aria-label="セット削除">✕</button>
      </div>`).join('');
    return `
    <div class="card ex-card">
      <div class="ex-head">
        <div class="ex-head-l">
          <button class="ex-card-art" data-info="${ex.id}" aria-label="${esc(ex.name)}の説明">${exArt(ex.id)}</button>
          <div>
            <button class="ex-name" data-info="${ex.id}">${esc(ex.name)}<span class="ex-name-i" aria-hidden="true">${ICONS.info}</span></button>
            <div class="ex-meta">
              <span class="chip">${MUSCLES[ex.muscle].label}</span>
              ${last ? `<span class="ex-last">前回 ${fmtDateJa(last.date)}: ${esc(fmtSets(last.sets, ex.unit, ex))}</span>` : '<span class="ex-last">はじめての種目</span>'}
            </div>
          </div>
        </div>
        <div class="ex-head-btns">
          <button class="icon-btn" data-trend="${ex.id}" aria-label="成長グラフ">${ICONS.chart}</button>
          <button class="icon-btn" data-del-entry="${ei}" aria-label="種目を削除">${ICONS.xmark}</button>
        </div>
      </div>
      ${target ? `<div class="ex-target">📈 次の目標: ${esc(target.text)}</div>` : ''}
      <div class="sets">${setsHtml}</div>
      <div class="btn-row">
        <button class="btn ghost small" data-add-set="${ei}">＋ セット追加</button>
        ${last && entry.sets.every(s => !s.done) ? `<button class="btn ghost small" data-copy-last="${ei}">前回をコピー</button>` : ''}
      </div>
    </div>`;
  }).join('');

  // 直近7日ボリューム
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = addDays(todayStr(), -i);
    days.push({ label: fmtDateJa(d).slice(0, fmtDateJa(d).indexOf('(')), value: workoutVolume(d), today: d === todayStr(), tip: `${fmtDateJa(d)} ${Math.round(workoutVolume(d)).toLocaleString()}kg` });
  }
  const hasVol = days.some(x => x.value > 0);

  // 部位バランス（直近7日 完了セット数）
  const counts = {};
  for (let i = 0; i < 7; i++) {
    const d = addDays(todayStr(), -i);
    const wd = workoutOf(d);
    if (!wd) continue;
    for (const e of wd.entries) {
      const ex = exById(e.exId);
      if (!ex) continue;
      counts[ex.muscle] = (counts[ex.muscle] || 0) + e.sets.filter(s => s.done).length;
    }
  }

  const cMin = cardioMinutes(date);
  const allSets = w.entries.reduce((a, e) => a + e.sets.length, 0);
  el.innerHTML = `
    <header class="screen-head"><h1 class="screen-title">筋トレ</h1></header>
    ${dateNavHtml(date, 'wd')}
    ${trainerCardHtml(date, { compact: true })}
    ${allSets ? `<div class="prog day-prog" role="img" aria-label="${allSets}セット中${doneSets}セット完了"><i style="width:${Math.round(doneSets / allSets * 100)}%"></i></div>` : ''}
    ${doneSets > 0 ? `<div class="day-summary">${doneSets}セット完了${vol > 0 ? ` ・ 総ボリューム <b>${Math.round(vol).toLocaleString()}</b> kg` : ''}${cMin > 0 ? ` ・ 有酸素 <b>${cMin}</b>分` : ''}</div>` : ''}
    ${w.entries.length >= 2 ? `<div class="ex-list-head"><span>${w.entries.length}種目</span><button class="ex-reorder" id="reorder-ex" type="button">↕ 順番を変える</button></div>` : ''}
    ${entriesHtml || `<div class="empty-note">「＋ 種目を追加」からトレーニングを記録しましょう</div>`}
    <button class="btn primary big" id="add-ex">＋ 種目を追加</button>
    <button class="btn ghost big" id="ai-menu" style="margin-top:8px">🤖 AIとメニューを作る</button>
    ${state.routines.length ? `
    <h2 class="section-title">マイルーチン</h2>
    <div class="chip-row">${state.routines.map(r => `<button class="chip" data-rt="${r.id}">⭐ ${esc(r.name)}</button>`).join('')}</div>` : ''}
    ${w.entries.length ? `<button class="btn ghost small" id="save-routine" style="margin-top:10px">⭐ 今日の内容をルーチンに保存</button>` : ''}

    <h2 class="section-title">直近7日のボリューム</h2>
    <section class="card">
      ${hasVol ? weekBars({ data: days, unit: 'kg' }) : '<div class="empty-note small">記録がたまるとグラフが表示されます</div>'}
    </section>

    <h2 class="section-title">部位バランス（直近7日）</h2>
    <section class="card">${muscleBalanceBars(counts)}</section>

    <section class="card coach-card">
      <h2 class="card-title">🤖 AIコーチ</h2>
      <div class="sug-body" id="coach-out">最近の記録をもとに、次のトレーニングと食事のアドバイスをもらえます。</div>
      <div class="btn-row">
        <button class="btn ghost small" id="coach-btn">アドバイスをもらう</button>
        <button class="btn ghost small" id="coach-chat-btn" style="display:none">💬 続けて質問する</button>
      </div>
    </section>
  `;

  wireDateNav(el, 'wd', () => App.wDate, v => { App.wDate = v; renderWorkout(el); });
  wireTrainerCard(el, date, () => renderWorkout(el));

  el.querySelector('#add-ex').addEventListener('click', () => openAddExercise(date, el));
  const ro = el.querySelector('#reorder-ex');
  if (ro) ro.addEventListener('click', () => openReorderSheet({
    title: '種目の順番を変える',
    items: ensureWorkout(date).entries,
    render: reorderEntryHtml,
    onDone: () => renderWorkout(el),
  }));
  el.querySelector('#ai-menu').addEventListener('click', () => openAiMenu(date, el));
  el.querySelectorAll('[data-rt]').forEach(c => c.addEventListener('click', () => openRoutine(c.dataset.rt, date, el)));
  const sr = el.querySelector('#save-routine');
  if (sr) sr.addEventListener('click', () => saveRoutineFromToday(date));
  el.querySelectorAll('[data-trend]').forEach(b => b.addEventListener('click', () => openExerciseTrend(b.dataset.trend)));
  el.querySelectorAll('[data-info]').forEach(b => b.addEventListener('click', () => openExerciseInfo(b.dataset.info)));

  // セット入力
  el.querySelectorAll('.set-in').forEach(inp => {
    inp.addEventListener('change', () => {
      const { ei, si, k } = inp.dataset;
      const entry = ensureWorkout(date).entries[+ei];
      if (!entry) return;
      entry.sets[+si][k] = inp.value === '' ? null : Number(inp.value);
      // 値を入れたら、下のまだ空のセットにも同じ値を自動コピー
      const v = entry.sets[+si][k];
      if (v != null) {
        for (let j = +si + 1; j < entry.sets.length; j++) {
          const t = entry.sets[j];
          if (t.done || t[k] != null) continue;
          t[k] = v;
          const sib = el.querySelector(`.set-in[data-ei="${ei}"][data-si="${j}"][data-k="${k}"]`);
          if (sib) sib.value = v;
        }
      }
      saveState();
      // 有酸素はペース表示をその場で更新
      const ex = exById(entry.exId);
      if (ex && isCardioDistance(ex)) {
        const paceEl = inp.closest('.set-row')?.querySelector('.set-pace');
        if (paceEl) paceEl.textContent = cardioPaceText(ex, entry.sets[+si].r, entry.sets[+si].w);
      }
    });
  });
  // 完了チェック
  el.querySelectorAll('.set-check').forEach(btn => {
    btn.addEventListener('click', () => {
      const { ei, si } = btn.dataset;
      const entry = ensureWorkout(date).entries[+ei];
      const s = entry.sets[+si];
      // 値が空なら前のセットから推測して埋める
      if (!s.done && (s.w == null || s.r == null)) {
        const prev = entry.sets[+si - 1];
        if (prev) { s.w = s.w ?? prev.w; s.r = s.r ?? prev.r; }
      }
      s.done = !s.done;
      saveState();
      if (s.done) startRestTimer(true); // ✓でレストタイマー開始（ドデカ表示）
      renderWorkout(el);
    });
  });
  // セット削除
  el.querySelectorAll('.set-del').forEach(btn => {
    btn.addEventListener('click', () => {
      const { ei, si } = btn.dataset;
      ensureWorkout(date).entries[+ei].sets.splice(+si, 1);
      saveState();
      renderWorkout(el);
    });
  });
  // セット追加
  el.querySelectorAll('[data-add-set]').forEach(btn => {
    btn.addEventListener('click', () => {
      const entry = ensureWorkout(date).entries[+btn.dataset.addSet];
      const prev = entry.sets[entry.sets.length - 1];
      entry.sets.push(prev ? { w: prev.w, r: prev.r, done: false } : { w: null, r: null, done: false });
      saveState();
      renderWorkout(el);
    });
  });
  // 前回コピー
  el.querySelectorAll('[data-copy-last]').forEach(btn => {
    btn.addEventListener('click', () => {
      const entry = ensureWorkout(date).entries[+btn.dataset.copyLast];
      const last = lastSessionOf(entry.exId, date);
      if (last) {
        entry.sets = last.sets.map(s => ({ w: s.w ?? null, r: s.r ?? null, done: false }));
        saveState();
        renderWorkout(el);
      }
    });
  });
  // 種目削除
  el.querySelectorAll('[data-del-entry]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const ei = +btn.dataset.delEntry;
      const ex = exById(ensureWorkout(date).entries[ei].exId);
      if (await confirmDlg(`「${ex ? ex.name : '種目'}」を今日の記録から削除しますか？`)) {
        ensureWorkout(date).entries.splice(ei, 1);
        saveState();
        renderWorkout(el);
      }
    });
  });

  // AIコーチ
  const chatBtn = el.querySelector('#coach-chat-btn');
  // 直前のアドバイスがあれば復元（タブ切替や日付移動で消えないように）
  if (coachChat.history.length >= 2) {
    el.querySelector('#coach-out').textContent = coachChat.history.filter(m => m.role === 'model').slice(-1)[0].text;
    el.querySelector('#coach-btn').textContent = 'もう一度きく';
    chatBtn.style.display = '';
  }
  chatBtn.addEventListener('click', openCoachChat);
  el.querySelector('#coach-btn').addEventListener('click', async () => {
    const out = el.querySelector('#coach-out');
    if (!state.settings.apiKey) {
      out.textContent = 'AIコーチを使うには、設定画面でGemini APIキー（無料）を設定してください。';
      return;
    }
    const btn = el.querySelector('#coach-btn');
    btn.disabled = true; btn.textContent = '考え中…';
    out.textContent = '記録を分析しています…';
    try {
      const summary = buildCoachSummary();
      const advice = await aiCoachAdvice(summary);
      out.textContent = advice.trim();
      // 会話の土台をセット（続けて質問できるように）
      coachChat.history = [
        { role: 'user', text: coachPromptText(summary) },
        { role: 'model', text: advice.trim() },
      ];
      chatBtn.style.display = '';
    } catch (e) {
      out.textContent = e.message === 'NO_KEY' ? '設定画面でAPIキーを設定してください。' : `エラー: ${e.message}`;
    }
    btn.disabled = false; btn.textContent = 'もう一度きく';
  });

  initChartTips(el);
}

/* 種目追加シート */
function openAddExercise(date, screenEl, opts = {}) {
  let eqF = 'all';
  let filter = 'all';
  let q = '';
  const body = sheet('種目を追加', `
    <div class="seg" role="tablist" id="add-seg">
      <button role="tab" class="${opts.mode === 'mk' ? '' : 'sel'}" data-mode="std">定番の種目</button>
      <button role="tab" class="${opts.mode === 'mk' ? 'sel' : ''}" data-mode="mk">MoveKitで探す</button>
    </div>
    <div id="add-mk" ${opts.mode === 'mk' ? '' : 'hidden'}></div>
    <div id="add-std" ${opts.mode === 'mk' ? 'hidden' : ''}>
    <input type="search" class="input" id="ex-search" placeholder="種目名・マシン名で検索">
    <div class="chip-row" id="eq-chips">
      <button class="chip eq sel" data-e="all">全器具</button>
      ${Object.keys(EQUIPS).map(k => `<button class="chip eq" data-e="${k}">${EQUIPS[k]}</button>`).join('')}
    </div>
    <div class="chip-row" id="muscle-chips">
      <button class="chip sel" data-m="all">全部位</button>
      ${Object.keys(MUSCLES).map(k => `<button class="chip" data-m="${k}">${MUSCLES[k].label}</button>`).join('')}
    </div>
    <div class="ex-list" id="ex-list"></div>
    <details class="custom-ex">
      <summary>＋ カスタム種目を作る</summary>
      <div class="form-grid">
        <input type="text" class="input" id="cx-name" placeholder="種目名（例: ペックフライ）">
        <select class="input" id="cx-muscle">
          ${Object.keys(MUSCLES).map(k => `<option value="${k}">${MUSCLES[k].label}</option>`).join('')}
        </select>
        <select class="input" id="cx-unit">
          <option value="kg">重量×回数で記録</option>
          <option value="bw">回数だけで記録（自重）</option>
          <option value="min">分で記録</option>
        </select>
        <button class="btn primary" id="cx-add">作成して追加</button>
      </div>
    </details>
    </div>
  `);

  // MoveKit で探す（697種目）
  let mkReady = false;
  const showMk = (initial) => {
    if (mkReady) return;
    mkReady = true;
    mkListPanel(body.querySelector('#add-mk'), {
      initial: initial || '',
      onPick: (slug) => openMkPreview(slug, {
        onAdd: (exId) => addExerciseToDay(exId),
        onBack: () => openAddExercise(date, screenEl, { mode: 'mk', q: body.querySelector('#mk-q') ? body.querySelector('#mk-q').value : '' }),
      }),
    });
  };
  body.querySelectorAll('#add-seg button').forEach(b => b.addEventListener('click', () => {
    body.querySelectorAll('#add-seg button').forEach(x => x.classList.toggle('sel', x === b));
    const mk = b.dataset.mode === 'mk';
    body.querySelector('#add-mk').hidden = !mk;
    body.querySelector('#add-std').hidden = mk;
    if (mk) showMk(q);
  }));
  if (opts.mode === 'mk') showMk(opts.q);

  const listEl = body.querySelector('#ex-list');
  const renderList = () => {
    const w = workoutOf(date);
    const inToday = new Set(w ? w.entries.map(e => e.exId) : []);
    // 同じ名前の種目を自分で作っていたら、まだ使っていない定番のほうは出さない（記録が2つに分かれないように）
    const mine = new Set(state.customExercises.map(e => mkNorm(e.name)));
    const items = allExercises()
      .filter(e => state.customExercises.includes(e) || !mine.has(mkNorm(e.name)) || lastSessionOf(e.id, date))
      .filter(e => eqF === 'all' || exEquip(e) === eqF)
      .filter(e => filter === 'all' || e.muscle === filter)
      .filter(e => !q || e.name.toLowerCase().includes(q.toLowerCase()) || (e.desc || '').includes(q));

    // 部位ごとにグループ表示
    let html = '';
    for (const mk of Object.keys(MUSCLES)) {
      const group = items.filter(e => e.muscle === mk);
      if (!group.length) continue;
      if (!(filter !== 'all')) html += `<div class="ex-group">${MUSCLES[mk].label}</div>`;
      html += group.map(e => {
        const last = lastSessionOf(e.id, date);
        return `
        <button class="ex-item ${inToday.has(e.id) ? 'added' : ''}" data-id="${e.id}">
          <span class="ex-item-art">${exArt(e.id)}</span>
          <span class="ex-item-name">${esc(e.name)}</span>
          <span class="ex-item-desc">${esc(e.desc || MUSCLES[e.muscle].label)}</span>
          ${last ? `<span class="ex-item-last">前回 ${esc(fmtSets(last.sets, e.unit, e))}</span>` : ''}
          <span class="ex-item-add">${inToday.has(e.id) ? '追加済' : '＋'}</span>
        </button>`;
      }).join('');
    }
    listEl.innerHTML = html || '<div class="empty-note small">見つかりません。下からカスタム種目を作れます。</div>';
    listEl.querySelectorAll('.ex-item').forEach(btn => {
      btn.addEventListener('click', () => addExerciseToDay(btn.dataset.id));
    });
  };

  const addExerciseToDay = (exId) => {
    const w = ensureWorkout(date);
    if (w.entries.some(e => e.exId === exId)) { toast('すでに追加されています'); return; }
    const last = lastSessionOf(exId, date);
    const sets = last
      ? last.sets.map(s => ({ w: s.w ?? null, r: s.r ?? null, done: false }))
      : [{ w: null, r: null, done: false }, { w: null, r: null, done: false }, { w: null, r: null, done: false }];
    w.entries.push({ id: uid(), exId, sets });
    saveState();
    closeSheet();
    renderWorkout(screenEl);
    toast('種目を追加しました');
  };

  body.querySelector('#ex-search').addEventListener('input', e => { q = e.target.value; renderList(); });
  body.querySelectorAll('#eq-chips .chip').forEach(c => {
    c.addEventListener('click', () => {
      body.querySelectorAll('#eq-chips .chip').forEach(x => x.classList.remove('sel'));
      c.classList.add('sel');
      eqF = c.dataset.e;
      renderList();
    });
  });
  body.querySelectorAll('#muscle-chips .chip').forEach(c => {
    c.addEventListener('click', () => {
      body.querySelectorAll('#muscle-chips .chip').forEach(x => x.classList.remove('sel'));
      c.classList.add('sel');
      filter = c.dataset.m;
      renderList();
    });
  });
  body.querySelector('#cx-add').addEventListener('click', () => {
    const name = body.querySelector('#cx-name').value.trim();
    if (!name) { toast('種目名を入力してください'); return; }
    const ex = { id: 'c' + uid(), name, muscle: body.querySelector('#cx-muscle').value, unit: body.querySelector('#cx-unit').value };
    state.customExercises.push(ex);
    saveState();
    addExerciseToDay(ex.id);
  });

  renderList();
}

/* ---------- AIメニュー作成 ---------- */
function inbodyInsightText() {
  const r = latestInbody();
  if (!r) return '';
  const L = [];
  L.push(`体重${r.weight}kg${r.bf != null ? ` / 体脂肪率${r.bf}%` : ''}${r.muscle != null ? ` / 骨格筋量${r.muscle}kg` : ''}${r.score != null ? ` / InBody点数${r.score}` : ''}（測定日 ${r.date}）`);
  if (r.seg) {
    const s = r.seg;
    const segs = [];
    if (s.armR != null) segs.push(`右腕${s.armR}`);
    if (s.armL != null) segs.push(`左腕${s.armL}`);
    if (s.trunk != null) segs.push(`体幹${s.trunk}`);
    if (s.legR != null) segs.push(`右脚${s.legR}`);
    if (s.legL != null) segs.push(`左脚${s.legL}`);
    if (segs.length) L.push(`部位別筋肉量(kg): ${segs.join(' / ')}`);
    if (s.armR != null && s.armL != null) {
      const d = round1(Math.abs(s.armR - s.armL) / Math.max(s.armR, s.armL) * 100);
      if (d >= 3) L.push(`腕の左右差: ${d}%（${s.armR > s.armL ? '左' : '右'}が弱い）`);
    }
    if (s.legR != null && s.legL != null) {
      const d = round1(Math.abs(s.legR - s.legL) / Math.max(s.legR, s.legL) * 100);
      if (d >= 3) L.push(`脚の左右差: ${d}%（${s.legR > s.legL ? '左' : '右'}が弱い）`);
    }
  }
  return L.join('\n');
}

function buildMenuPrompt(prefs, prevMenu, tweak) {
  const g = state.settings;
  const goalJa = { cut: '減量', keep: '維持', gain: '増量' }[g.profile.goal] || '維持';
  const last = lastTrainedByMuscle();
  const L = [];
  L.push('あなたは優秀なパーソナルトレーナーです。今日のトレーニングメニューを作ってください。');
  L.push('', '## 私の情報');
  L.push(`目的: ${goalJa} / 体重: ${g.profile.weight}kg`);
  const ib = inbodyInsightText();
  if (ib) L.push('', '## InBody測定（体組成）', ib, '※部位別データから弱点や左右差が見えたら、それを補う種目選びをして、rationaleで理由に触れること。');
  L.push('', '## 部位ごとの最終トレーニング日');
  for (const k of Object.keys(MUSCLES)) {
    if (k === 'cardio') continue;
    const d = last[k];
    L.push(`${MUSCLES[k].label}: ${d ? `${daysBetween(d, todayStr())}日前` : '記録なし'}`);
  }
  // 直近のセッション内容（昨日何をやったかを具体的に見せる）
  const sessDates = Object.keys(state.workouts)
    .filter(d => d <= todayStr() && (state.workouts[d].entries || []).some(e => e.sets.some(s => s.done)))
    .sort().reverse().slice(0, 3);
  if (sessDates.length) {
    L.push('', '## 直近のセッション内容（この続きとして自然な構成に）');
    for (const d of sessDates) {
      const names = (state.workouts[d].entries || [])
        .filter(e => e.sets.some(s => s.done))
        .map(e => { const ex = exById(e.exId); return ex ? ex.name : null; })
        .filter(Boolean);
      if (names.length) L.push(`${daysBetween(d, todayStr())}日前（${fmtDateJa(d)}）: ${names.join('、')}`);
    }
  }
  // 直近7日の部位バランス（完了セット数）
  const bal = {};
  for (let i = 0; i < 7; i++) {
    const wd = state.workouts[addDays(todayStr(), -i)];
    if (!wd) continue;
    for (const e of (wd.entries || [])) {
      const ex = exById(e.exId);
      if (!ex) continue;
      bal[ex.muscle] = (bal[ex.muscle] || 0) + e.sets.filter(s => s.done).length;
    }
  }
  L.push('', '## 直近7日の部位別セット数（偏りの参考）');
  L.push(Object.keys(MUSCLES).filter(k => k !== 'cardio').map(k => `${MUSCLES[k].label}${bal[k] || 0}`).join(' / '));
  L.push('', '## 直近の種目実績（重量の参考）');
  const dates = Object.keys(state.workouts).sort().reverse().slice(0, 8);
  const seen = new Set(); const recs = [];
  for (const d of dates) {
    for (const e of (state.workouts[d].entries || [])) {
      if (seen.has(e.exId) || recs.length >= 10) continue;
      const ex = exById(e.exId);
      const done = e.sets.filter(s => s.done);
      if (!ex || !done.length) continue;
      seen.add(e.exId);
      recs.push(`${ex.name}: ${fmtSets(done, ex.unit, ex)}（${fmtDateJa(d)}）`);
    }
  }
  L.push(recs.length ? recs.join('\n') : '（まだ記録が少ない。初心者向けの控えめな重量で）');
  L.push('', '## 今日の希望');
  L.push(`部位: ${prefs.muscles.length ? prefs.muscles.map(k => MUSCLES[k].label).join('・') : 'おまかせ'} / 時間: 約${prefs.time}分 / 強度: ${prefs.intensity}`);
  if (prefs.memo) L.push(`メモ: ${prefs.memo}`);
  L.push('', '## 使える種目（必ずこの中のexIdを使うこと）');
  for (const e of allExercises()) {
    L.push(`${e.id}: ${e.name}（${MUSCLES[e.muscle].label}・${e.unit === 'kg' ? '重量kg×回数' : e.unit === 'min' ? '分（wは任意でkm）' : '自重・回数のみ'}${exEquip(e) ? `・${EQUIPS[exEquip(e)]}` : ''}）`);
  }
  if (prevMenu && tweak) {
    L.push('', '## さっき提案してくれたメニュー', JSON.stringify(prevMenu));
    L.push('', '## 修正の希望', tweak, '※この希望を反映して作り直すこと。');
  }
  L.push('', `ルール:
- 種目数は時間に収める（筋トレ1種目3セット≒10分、有酸素はr=分をそのまま計上）
- 数日空いている部位を優先。ただし希望部位があれば最優先
- 直近のセッションと同じ部位・種目の連続は避ける（同部位は中2〜3日で回復を確保）。偏りが見えたら弱い部位を組み込み、rationaleで直近の内容に触れること
- 重量(w)は実績を基準に漸進的に。自重種目はwを省略。有酸素はrに分
- 必ず次のJSONだけで回答:
{"title":"メニューの短い名前","rationale":"この構成にした理由（120字以内。InBodyや履歴に触れる）","items":[{"exId":"px01","sets":[{"w":60,"r":10},{"w":60,"r":10},{"w":60,"r":8}]}],"advice":"一言アドバイス（60字以内）"}`);
  return L.join('\n');
}

function menuItemsHtml(menu) {
  const rows = [];
  for (const it of menu.items) {
    const ex = exById(it.exId);
    if (!ex || !Array.isArray(it.sets) || !it.sets.length) continue;
    rows.push(`
      <div class="menu-item">
        ${exArt(ex.id)}
        <div class="menu-item-t">
          <b>${esc(ex.name)}</b>
          <span>${esc(fmtSets(it.sets, ex.unit, ex))}</span>
        </div>
      </div>`);
  }
  return rows.join('');
}

function openAiMenu(date, screenEl) {
  if (!state.settings.apiKey) {
    const body = sheet('AIメニューの準備', `
      <p class="confirm-msg">AIメニュー作成には、無料のGemini APIキーが必要です（設定タブから5分で設定できます）。</p>
      <div class="btn-row"><button class="btn primary" id="am-go">設定へ</button></div>`);
    body.querySelector('#am-go').addEventListener('click', () => { closeSheet(); switchTab('settings'); });
    return;
  }

  let currentMenu = null;
  const body = sheet('🤖 AIとメニューを作る', `
    <div class="qf-label">今日やりたい部位（複数OK・未選択＝おまかせ）</div>
    <div class="chip-row" id="am-muscles">
      ${Object.keys(MUSCLES).map(k => `<button class="chip" data-m="${k}">${MUSCLES[k].label}</button>`).join('')}
    </div>
    <div class="grid2">
      <label class="f-label">時間
        <select class="input" id="am-time">
          <option value="30">30分</option>
          <option value="45">45分</option>
          <option value="60" selected>60分</option>
          <option value="90">90分</option>
        </select>
      </label>
      <label class="f-label">きつさ
        <select class="input" id="am-int">
          <option value="軽め">軽め</option>
          <option value="普通" selected>普通</option>
          <option value="追い込む">追い込む</option>
        </select>
      </label>
    </div>
    <label class="f-label" style="margin-top:8px">メモ（任意）
      <input type="text" class="input" id="am-memo" placeholder="例: ダンベル中心で、腰にやさしく">
    </label>
    <button class="btn primary big" id="menu-gen" style="margin-top:12px">メニューを作ってもらう</button>
    <div id="menu-out"></div>
  `);

  body.querySelectorAll('#am-muscles .chip').forEach(c => {
    c.addEventListener('click', () => c.classList.toggle('sel'));
  });

  const getPrefs = () => ({
    muscles: [...body.querySelectorAll('#am-muscles .chip.sel')].map(c => c.dataset.m),
    time: body.querySelector('#am-time').value,
    intensity: body.querySelector('#am-int').value,
    memo: body.querySelector('#am-memo').value.trim(),
  });

  const generate = async (tweak) => {
    const genBtn = body.querySelector('#menu-gen');
    const out = body.querySelector('#menu-out');
    genBtn.disabled = true; genBtn.textContent = 'AIが考え中…';
    out.innerHTML = '<div class="analyze-status"><span class="spinner"></span> あなたの記録とInBodyを分析しています…</div>';
    try {
      const menu = await aiWorkoutMenu(buildMenuPrompt(getPrefs(), tweak ? currentMenu : null, tweak));
      menu.items = (menu.items || []).filter(it => exById(it.exId) && Array.isArray(it.sets) && it.sets.length);
      if (!menu.items.length) throw new Error('使える種目でメニューを作れませんでした。条件を変えてみてください。');
      currentMenu = menu;
      out.innerHTML = `
        <div class="menu-title">${esc(menu.title || '今日のメニュー')}</div>
        ${menu.rationale ? `<div class="an-note">${esc(menu.rationale)}</div>` : ''}
        <div class="menu-list">${menuItemsHtml(menu)}</div>
        ${menu.advice ? `<div class="hint">💡 ${esc(menu.advice)}</div>` : ''}
        <div class="btn-row">
          <button class="btn ghost" id="menu-tweak-btn">✎ 修正を頼む</button>
          <button class="btn primary" id="menu-apply">このメニューで始める</button>
        </div>
        <div id="menu-tweak-box" style="display:none; margin-top:8px">
          <input type="text" class="input" id="menu-tweak-text" placeholder="例: スクワットを抜いて、腹筋を足して">
          <button class="btn ghost small" id="menu-regen" style="margin-top:8px">この希望で作り直す</button>
        </div>`;
      out.querySelector('#menu-apply').addEventListener('click', () => {
        const w = ensureWorkout(date);
        const already = new Set(w.entries.map(e => e.exId));
        let added = 0;
        for (const it of currentMenu.items) {
          if (already.has(it.exId)) continue;
          w.entries.push({
            id: uid(), exId: it.exId,
            sets: it.sets.map(s => ({ w: s.w != null ? num(s.w) : null, r: s.r != null ? num(s.r) : null, done: false })),
          });
          added++;
        }
        saveState();
        closeSheet();
        renderWorkout(screenEl);
        toast(added ? `メニューを追加しました（${added}種目）🔥` : 'すべて追加済みの種目でした');
      });
      out.querySelector('#menu-tweak-btn').addEventListener('click', () => {
        out.querySelector('#menu-tweak-box').style.display = 'block';
        out.querySelector('#menu-tweak-text').focus();
      });
      out.querySelector('#menu-regen').addEventListener('click', () => {
        const t = out.querySelector('#menu-tweak-text').value.trim();
        if (!t) { toast('修正の希望を入力してください'); return; }
        generate(t);
      });
    } catch (e) {
      out.innerHTML = `<div class="an-note err">${esc(e.message === 'NO_KEY' ? '設定タブでAPIキーを設定してください' : e.message)}</div>`;
    }
    genBtn.disabled = false;
    genBtn.textContent = currentMenu ? '条件を変えて作り直す' : 'メニューを作ってもらう';
  };

  body.querySelector('#menu-gen').addEventListener('click', () => generate(null));
}

/* ---------- レストタイマー ---------- */
const restTimer = { end: 0, iv: null };
let _audioCtx = null;
let _rtKeep = null; // 無音キープアライブ（iOSがAudioContextを止めるのを防ぐ）
function _beepNow() {
  const t0 = _audioCtx.currentTime;
  for (let i = 0; i < 3; i++) {
    const o = _audioCtx.createOscillator();
    const g = _audioCtx.createGain();
    o.connect(g); g.connect(_audioCtx.destination);
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.001, t0 + i * 0.25);
    g.gain.exponentialRampToValueAtTime(0.25, t0 + i * 0.25 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + i * 0.25 + 0.2);
    o.start(t0 + i * 0.25); o.stop(t0 + i * 0.25 + 0.22);
  }
}
function restBeep() {
  try {
    _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    // 待機中にiOSがコンテキストを止めていたら、鳴らす直前に起こす
    if (_audioCtx.state !== 'running') {
      _audioCtx.resume().then(() => { try { _beepNow(); } catch (e) { /* noop */ } }).catch(() => {});
    } else {
      _beepNow();
    }
  } catch (e) { /* noop */ }
}
function startKeepAlive() {
  try {
    if (_rtKeep || !_audioCtx) return;
    const o = _audioCtx.createOscillator();
    const g = _audioCtx.createGain();
    g.gain.value = 0.0001; // 実質無音。音を流し続けることでiOSの自動サスペンドを防ぐ
    o.connect(g); g.connect(_audioCtx.destination);
    o.frequency.value = 40;
    o.start();
    _rtKeep = o;
  } catch (e) { _rtKeep = null; }
}
function stopKeepAlive() {
  if (_rtKeep) { try { _rtKeep.stop(); } catch (e) { /* noop */ } _rtKeep = null; }
}
function startRestTimer(showBig) {
  try { _audioCtx = _audioCtx || new (window.AudioContext || window.webkitAudioContext)(); if (_audioCtx.state === 'suspended') _audioCtx.resume(); } catch (e) { /* noop */ }
  startKeepAlive();
  const el = document.getElementById('rest-timer');
  if (!el) return;
  const sec = Math.max(15, num(state.settings.restSec) || 90);
  restTimer.end = Date.now() + sec * 1000;
  el.style.display = 'flex';
  el.querySelector('#rt-sec').value = String(sec);
  const big = document.getElementById('rt-big');
  if (big) {
    big.classList.remove('rtb-over');
    big.querySelector('.rtb-label').textContent = '☕ 休憩';
    if (showBig) big.style.display = 'flex';
  }
  clearInterval(restTimer.iv);
  restTimer.iv = setInterval(tickRestTimer, 250);
  tickRestTimer();
}
function stopRestTimer() {
  clearInterval(restTimer.iv);
  restTimer.iv = null;
  stopKeepAlive();
  const el = document.getElementById('rest-timer');
  if (el) el.style.display = 'none';
  const big = document.getElementById('rt-big');
  if (big) {
    big.style.display = 'none';
    big.classList.remove('rtb-over');
    big.querySelector('.rtb-label').textContent = '☕ 休憩';
  }
}
function tickRestTimer() {
  const el = document.getElementById('rest-timer');
  if (!el) return;
  const remain = Math.max(0, Math.ceil((restTimer.end - Date.now()) / 1000));
  const txt = `${Math.floor(remain / 60)}:${String(remain % 60).padStart(2, '0')}`;
  el.querySelector('.rt-time').textContent = txt;
  const big = document.getElementById('rt-big');
  const bigShown = big && big.style.display !== 'none';
  if (bigShown) big.querySelector('.rtb-time').textContent = txt;
  if (remain <= 0) {
    restBeep(); // 先に鳴らす（キープアライブでコンテキストは起きている）
    toast('☕ 休憩おわり！次のセット🔥');
    if (bigShown) {
      // 消音モードでも分かるように、ドデカ画面で2.5秒「おわり」演出してから閉じる
      clearInterval(restTimer.iv);
      restTimer.iv = null;
      big.classList.add('rtb-over');
      big.querySelector('.rtb-label').textContent = '🔥 休憩おわり！';
      big.querySelector('.rtb-time').textContent = '0:00';
      if (el) el.style.display = 'none';
      setTimeout(() => {
        if (!restTimer.iv) stopRestTimer(); // 新しいタイマーが始まっていたら閉じない
        else { big.classList.remove('rtb-over'); }
      }, 2500);
    } else {
      stopRestTimer();
    }
  }
}
function initRestTimer() {
  const el = document.getElementById('rest-timer');
  if (!el) return;
  const minus30 = () => { restTimer.end = Math.max(Date.now(), restTimer.end - 30000); tickRestTimer(); };
  el.querySelector('#rt-plus').addEventListener('click', () => { restTimer.end += 30000; tickRestTimer(); });
  el.querySelector('#rt-minus').addEventListener('click', minus30);
  el.querySelector('#rt-skip').addEventListener('click', stopRestTimer);
  el.querySelector('#rt-sec').addEventListener('change', e => {
    state.settings.restSec = num(e.target.value) || 90;
    saveState();
  });
  // 数字タップでドデカ表示（ベンチに置いても見える）
  const big = document.getElementById('rt-big');
  el.querySelector('.rt-time').addEventListener('click', () => {
    big.style.display = 'flex';
    tickRestTimer();
  });
  big.addEventListener('click', (ev) => {
    if (ev.target.closest('button')) return;
    big.style.display = 'none';
  });
  big.querySelector('#rtb-plus').addEventListener('click', () => { restTimer.end += 30000; tickRestTimer(); });
  big.querySelector('#rtb-minus').addEventListener('click', minus30);
  big.querySelector('#rtb-skip').addEventListener('click', stopRestTimer);
}

/* 筋トレ中は画面をスリープさせない（Wake Lock） */
let _wakeLock = null;
async function updateWakeLock() {
  try {
    const want = App.tab === 'workout' && !document.hidden && 'wakeLock' in navigator;
    if (want && !_wakeLock) {
      _wakeLock = await navigator.wakeLock.request('screen');
      _wakeLock.addEventListener('release', () => { _wakeLock = null; });
    } else if (!want && _wakeLock) {
      const wl = _wakeLock; _wakeLock = null;
      await wl.release();
    }
  } catch (e) { _wakeLock = null; }
}
document.addEventListener('visibilitychange', () => { updateWakeLock(); });

/* ---------- 種目の並べ替え（今日のメニュー・マイルーチン共通） ----------
   items（配列）をその場で並べ替えて保存する。≡ をつかんでドラッグ、または ▲▼ で1つずつ */
function openReorderSheet({ title, items, render, onDone }) {
  const body = sheet(title, `
    <div class="hint">右の <b>≡</b> をつかんで上下に動かすか、▲▼で1つずつ動かせます</div>
    <div class="ro-list" id="ro-list"></div>
    <button class="btn primary ro-done" id="ro-done" type="button">完了</button>`, { onClose: onDone });
  const list = body.querySelector('#ro-list');
  const paint = (moved = -1) => {
    list.innerHTML = items.map((it, i) => `
      <div class="ro-row${i === moved ? ' moved' : ''}">
        <span class="ro-no">${i + 1}</span>
        <span class="ro-main">${render(it)}</span>
        <button class="ro-btn" type="button" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="上へ">▲</button>
        <button class="ro-btn" type="button" data-down="${i}" ${i === items.length - 1 ? 'disabled' : ''} aria-label="下へ">▼</button>
        <span class="ro-handle" role="button" aria-label="ドラッグで動かす">≡</span>
      </div>`).join('');
  };
  const move = (from, to) => {
    if (to < 0 || to >= items.length || from === to) return;
    const [x] = items.splice(from, 1);
    items.splice(to, 0, x);
    saveState();
    paint(to);
  };
  paint();
  list.addEventListener('click', (ev) => {
    const up = ev.target.closest('[data-up]');
    if (up) { move(+up.dataset.up, +up.dataset.up - 1); return; }
    const down = ev.target.closest('[data-down]');
    if (down) move(+down.dataset.down, +down.dataset.down + 1);
  });
  makeSortable(list, move);
  body.querySelector('#ro-done').addEventListener('click', () => { closeSheet(); if (onDone) onDone(); });
}

function reorderEntryHtml(e) {
  const ex = exById(e.exId);
  const sets = (e.sets || []).length;
  const done = (e.sets || []).filter(s => s.done).length;
  return `${ex ? exArt(ex.id) : ''}<span class="ro-t"><b>${esc(ex ? ex.name : '不明な種目')}</b><span>${sets}セット${done ? ` ・ ${done}完了` : ''}</span></span>`;
}
function reorderRoutineItemHtml(it) {
  const ex = exById(it.exId);
  return `${ex ? exArt(ex.id) : ''}<span class="ro-t"><b>${esc(ex ? ex.name : '不明な種目')}</b><span>${ex ? esc(fmtSets(it.sets || [], ex.unit, ex)) : ''}</span></span>`;
}

/* ---------- マイルーチン ---------- */
function todayRoutineItems(w) {
  return w.entries.map(e => ({ exId: e.exId, sets: e.sets.map(s => ({ w: s.w ?? null, r: s.r ?? null })) }));
}

function saveRoutineFromToday(date) {
  const w = workoutOf(date);
  if (!w || !w.entries.length) { toast('保存する種目がありません'); return; }
  const body = sheet('ルーチンとして保存', `
    ${state.routines.length ? `
    <div class="qf-label">既存のルーチンに上書き保存</div>
    <div class="chip-row">
      ${state.routines.map(r => `<button class="chip" data-rt-ow="${r.id}">⭐ ${esc(r.name)}</button>`).join('')}
    </div>
    <div class="qf-label" style="margin-top:12px">または新しく保存</div>` : ''}
    <label class="f-label">ルーチン名
      <input type="text" class="input" id="rt-name" placeholder="例: 胸の日A / ホリデイ60分">
    </label>
    <div class="an-note">今日の${w.entries.length}種目（セット・重量ごと）をテンプレとして保存します。</div>
    <div class="btn-row">
      <button class="btn ghost" id="rt-cancel">キャンセル</button>
      <button class="btn primary" id="rt-save">保存する</button>
    </div>`);
  body.querySelectorAll('[data-rt-ow]').forEach(chip => {
    chip.addEventListener('click', async () => {
      const rt = state.routines.find(r => r.id === chip.dataset.rtOw);
      if (!rt) return;
      if (await confirmDlg(`「${rt.name}」を今日の内容（${w.entries.length}種目）で上書きしますか？`, '上書きする')) {
        rt.items = todayRoutineItems(w);
        saveState();
        renderCurrent();
        toast(`⭐「${rt.name}」を更新しました`);
      }
    });
  });
  body.querySelector('#rt-cancel').addEventListener('click', closeSheet);
  body.querySelector('#rt-save').addEventListener('click', () => {
    const name = body.querySelector('#rt-name').value.trim();
    if (!name) { toast('名前を入力してください'); return; }
    state.routines.push({ id: uid(), name, items: todayRoutineItems(w) });
    saveState();
    closeSheet();
    renderCurrent();
    toast(`「${name}」を保存しました ⭐`);
  });
}

function openRoutine(rid, date, screenEl) {
  const rt = state.routines.find(r => r.id === rid);
  if (!rt) return;
  const menu = { items: rt.items };
  const today = workoutOf(date);
  const canOverwrite = today && today.entries.length > 0;
  const body = sheet(`⭐ ${rt.name}`, `
    ${rt.items.length >= 2 ? '<div class="ex-list-head"><span>' + rt.items.length + '種目</span><button class="ex-reorder" id="rt-reorder" type="button">↕ 順番を変える</button></div>' : ''}
    <div class="menu-list">${menuItemsHtml(menu)}</div>
    <div class="btn-row">
      <button class="btn danger ghost" id="rt-del">🗑 削除</button>
      ${canOverwrite ? '<button class="btn ghost" id="rt-update">今日の内容で上書き</button>' : ''}
      <button class="btn primary" id="rt-apply">今日にセット</button>
    </div>`);
  const roBtn = body.querySelector('#rt-reorder');
  if (roBtn) roBtn.addEventListener('click', () => openReorderSheet({
    title: `⭐ ${rt.name} の順番`,
    items: rt.items,
    render: reorderRoutineItemHtml,
    onDone: () => { renderCurrent(); openRoutine(rid, date, screenEl); },
  }));
  const upBtn = body.querySelector('#rt-update');
  if (upBtn) upBtn.addEventListener('click', async () => {
    if (await confirmDlg(`「${rt.name}」を今日の内容（${today.entries.length}種目）で上書きしますか？`, '上書きする')) {
      rt.items = todayRoutineItems(today);
      saveState();
      renderCurrent();
      toast(`⭐「${rt.name}」を更新しました`);
    }
  });
  body.querySelector('#rt-apply').addEventListener('click', () => {
    const w = ensureWorkout(date);
    const already = new Set(w.entries.map(e => e.exId));
    let added = 0;
    for (const it of rt.items) {
      if (already.has(it.exId) || !exById(it.exId)) continue;
      w.entries.push({ id: uid(), exId: it.exId, sets: it.sets.map(s => ({ w: s.w ?? null, r: s.r ?? null, done: false })) });
      added++;
    }
    saveState();
    closeSheet();
    renderWorkout(screenEl);
    toast(added ? `「${rt.name}」をセットしました（${added}種目）` : 'すべて追加済みでした');
  });
  body.querySelector('#rt-del').addEventListener('click', async () => {
    if (await confirmDlg(`ルーチン「${rt.name}」を削除しますか？`)) {
      state.routines = state.routines.filter(r => r.id !== rid);
      saveState();
      renderCurrent();
      toast(`「${rt.name}」を削除しました`);
    }
  });
}

/* ---------- 種目の成長グラフ（推定1RM） ---------- */
function epley1rm(w, r) { return r > 1 ? w * (1 + r / 30) : w; }

/* その種目の日ごとの成績（重量種目はその日の推定MAX、ほかは回数・分の最大） */
function exerciseSessions(ex) {
  const exId = ex.id;
  const sessions = [];
  for (const d of Object.keys(state.workouts).sort()) {
    const entry = (state.workouts[d].entries || []).find(e => e.exId === exId && e.sets.some(s => s.done));
    if (!entry) continue;
    const done = entry.sets.filter(s => s.done);
    if (ex.unit === 'kg') {
      const best = Math.max(...done.map(s => epley1rm(num(s.w), num(s.r))));
      const topW = Math.max(...done.map(s => num(s.w)));
      sessions.push({ d, v: round1(best), sub: fmtSets(done, ex.unit, ex), topW });
    } else {
      const best = Math.max(...done.map(s => num(s.r)));
      sessions.push({ d, v: best, sub: fmtSets(done, ex.unit, ex) });
    }
  }
  return sessions;
}
function trendUnit(ex) { return ex.unit === 'kg' ? 'kg' : ex.unit === 'min' ? '分' : '回'; }

function openExerciseTrend(exId) {
  const ex = exById(exId);
  if (!ex) return;
  const sessions = exerciseSessions(ex);
  const isKg = ex.unit === 'kg';
  const unitLabel = trendUnit(ex);
  const best = sessions.length ? Math.max(...sessions.map(s => s.v)) : 0;
  const body = sheet(`📈 ${ex.name}の成長`, `
    ${sessions.length ? `
      <div class="trend-best">これまでのベスト${isKg ? '（推定MAX）' : ''}: <b>${best}${unitLabel}</b></div>
      ${lineChart({ points: sessions.slice(-15).map(s => ({ v: s.v, label: fmtDateJa(s.d) })), unit: unitLabel })}
      <div class="hint" style="margin-top:6px">${isKg ? '推定MAX＝その日のベストセットから計算（Epley式）。' : ''}</div>
      <div class="an-items" style="margin-top:8px">
        ${sessions.slice(-6).reverse().map(s => `<div class="an-item"><span>${fmtDateJa(s.d)}</span><span>${esc(s.sub)}</span></div>`).join('')}
      </div>` : '<div class="empty-note">この種目の記録がまだありません</div>'}
  `);
  initChartTips(body);
}
