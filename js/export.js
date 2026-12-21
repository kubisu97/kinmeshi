/* 筋メシ - 筋トレの記録を書き出す（何を・何kg・何回・何セットやったかを全部）
   - テキスト：日ごとに種目とセットを並べた、そのまま読める形
   - CSV：1セット1行。Excel や Numbers で開いて集計できる
   完了（✓）を付けたセットだけを出す（アプリのほかの集計と同じ数え方） */
'use strict';

const EXPORT_RANGES = [
  { key: '30', label: '直近30日', days: 30 },
  { key: '90', label: '直近90日', days: 90 },
  { key: 'all', label: 'すべて', days: 0 },
];

/* 期間内の「やった日」を古い順に集める */
function exportDays(rangeKey) {
  const r = EXPORT_RANGES.find(x => x.key === rangeKey) || EXPORT_RANGES[0];
  const today = todayStr();
  const from = r.days ? addDays(today, -(r.days - 1)) : '';
  const days = [];
  for (const date of Object.keys(state.workouts).sort()) {
    if (from && date < from) continue;
    if (date > today) continue;
    const w = state.workouts[date];
    const entries = [];
    for (const e of (w && w.entries) || []) {
      const ex = exById(e.exId);
      const sets = (e.sets || []).filter(s => s.done);
      if (!sets.length) continue;
      // 消したカスタム種目の記録も落とさない（名前だけ分からない）
      entries.push({ ex: ex || { id: e.exId, name: '（削除した種目）', muscle: '', unit: 'kg' }, sets });
    }
    if (entries.length) days.push({ date, entries, memo: (w && w.memo) || '' });
  }
  return days;
}

function exportMuscleLabel(ex) { return MUSCLES[ex.muscle] ? MUSCLES[ex.muscle].label : ''; }
function exportNum(v) { return v == null || v === '' ? '' : String(num(v)); }

/* 1セットを「60kg × 10回」のように書く */
function exportSetText(ex, s) {
  if (ex.unit === 'kg') return `${num(s.w)}kg × ${num(s.r)}回`;
  if (ex.muscle === 'cardio' && isCardioDistance(ex) && num(s.w) > 0) {
    const pace = cardioPaceText(ex, s.r, s.w);
    return `${num(s.r)}分 ・ ${num(s.w)}km${pace ? `（${pace}）` : ''}`;
  }
  return ex.unit === 'min' ? `${num(s.r)}分` : `${num(s.r)}回`;
}

function exportSummary(days) {
  let sets = 0, vol = 0;
  const exs = new Set();
  for (const d of days) {
    for (const e of d.entries) {
      exs.add(e.ex.id);
      sets += e.sets.length;
      if (e.ex.unit === 'kg') for (const s of e.sets) vol += num(s.w) * num(s.r);
    }
  }
  return { days: days.length, sets, exercises: exs.size, vol };
}

/* そのまま読めるテキスト */
function exportText(days) {
  if (!days.length) return '';
  const sum = exportSummary(days);
  const L = [];
  L.push(`筋トレの記録　${fmtDateJa(days[0].date, true)} 〜 ${fmtDateJa(days[days.length - 1].date, true)}`);
  L.push(`${sum.days}日 ・ ${sum.exercises}種目 ・ ${sum.sets}セット${sum.vol > 0 ? ` ・ 総ボリューム ${Math.round(sum.vol).toLocaleString()}kg` : ''}`);
  for (const d of days) {
    const muscles = [...new Set(d.entries.map(e => exportMuscleLabel(e.ex)).filter(Boolean))];
    const dSets = d.entries.reduce((a, e) => a + e.sets.length, 0);
    const dVol = d.entries.reduce((a, e) => a + (e.ex.unit === 'kg' ? e.sets.reduce((b, s) => b + num(s.w) * num(s.r), 0) : 0), 0);
    L.push('');
    L.push(`■ ${fmtDateJa(d.date, true)}${muscles.length ? `　${muscles.join('・')}` : ''}`);
    L.push(`　${dSets}セット${dVol > 0 ? ` ・ 総ボリューム ${Math.round(dVol).toLocaleString()}kg` : ''}`);
    for (const e of d.entries) {
      L.push(`${e.ex.name}`);
      e.sets.forEach((s, i) => L.push(`　${i + 1}セット目　${exportSetText(e.ex, s)}`));
    }
    if (d.memo) L.push(`メモ: ${d.memo}`);
  }
  return L.join('\n');
}

/* CSVの1マス。カンマ・改行・" を含むときは " で囲む。
   = + - @ で始まる文字は表計算ソフトが数式として実行することがあるので、先頭に ' を付ける */
function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/* 1セット1行のCSV */
function exportCsv(days) {
  const head = ['日付', '曜日', '種目', '部位', 'セット', '重量(kg)', '回数', '時間(分)', '距離(km)', 'ボリューム(kg)', 'メモ'];
  const rows = [head];
  for (const d of days) {
    const dow = WEEKDAYS_JA[strToDate(d.date).getDay()];
    let first = true;
    for (const e of d.entries) {
      e.sets.forEach((s, i) => {
        const ex = e.ex;
        const isKg = ex.unit === 'kg', isMin = ex.unit === 'min';
        rows.push([
          d.date, dow, ex.name, exportMuscleLabel(ex), i + 1,
          isKg ? exportNum(s.w) : '',
          isMin ? '' : exportNum(s.r),
          isMin ? exportNum(s.r) : '',
          isMin && ex.muscle === 'cardio' && isCardioDistance(ex) && num(s.w) > 0 ? exportNum(s.w) : '',
          isKg ? String(round1(num(s.w) * num(s.r))) : '',
          first ? d.memo : '',
        ]);
        first = false;
      });
    }
  }
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function exportFileName(days, ext) {
  const a = days[0].date.replace(/-/g, ''), b = days[days.length - 1].date.replace(/-/g, '');
  return `kinmeshi_workout_${a}-${b}.${ext}`;
}

/* 書き出しシート */
function openWorkoutExport() {
  let range = '30';
  const body = sheet('筋トレの記録を書き出す', `
    <div class="seg" id="xp-seg">
      ${EXPORT_RANGES.map(r => `<button data-r="${r.key}" class="${r.key === range ? 'sel' : ''}">${r.label}</button>`).join('')}
    </div>
    <div class="xp-sum" id="xp-sum"></div>
    <pre class="xp-pre" id="xp-pre" tabindex="0"></pre>
    <div id="xp-btns">
      <button class="btn primary big" id="xp-txt">テキストで保存（そのまま読める）</button>
      <button class="btn tinted big" id="xp-csv" style="margin-top:8px">CSVで保存（Excel・Numbers用）</button>
      <button class="btn plain big" id="xp-copy">コピーする</button>
    </div>
    <div class="hint" style="margin-top:6px">完了（✓）を付けたセットを、種目・重さ・回数まですべて書き出します。CSVは1セットが1行です。</div>
  `);
  const $ = id => body.querySelector(id);
  let days = [];
  const draw = () => {
    days = exportDays(range);
    const sum = exportSummary(days);
    $('#xp-sum').textContent = days.length
      ? `${sum.days}日 ・ ${sum.exercises}種目 ・ ${sum.sets}セット${sum.vol > 0 ? ` ・ ${Math.round(sum.vol).toLocaleString()}kg` : ''}`
      : 'この期間に完了したセットはありません';
    $('#xp-pre').textContent = exportText(days);
    $('#xp-pre').hidden = !days.length;
    $('#xp-btns').hidden = !days.length;
  };
  body.querySelectorAll('#xp-seg button').forEach(b => b.addEventListener('click', () => {
    range = b.dataset.r;
    body.querySelectorAll('#xp-seg button').forEach(x => x.classList.toggle('sel', x === b));
    draw();
  }));
  const save = async (ext) => {
    if (!days.length) return;
    const text = ext === 'csv' ? exportCsv(days) : exportText(days) + '\n';
    const res = await saveTextFile(exportFileName(days, ext), text, ext === 'csv' ? 'text/csv' : 'text/plain');
    if (res === 'downloaded') toast('書き出しました');
  };
  $('#xp-txt').addEventListener('click', () => save('txt'));
  $('#xp-csv').addEventListener('click', () => save('csv'));
  $('#xp-copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(exportText(days));
      toast('コピーしました');
    } catch (e) {
      toast('コピーできませんでした。「テキストで保存」を使ってください');
    }
  });
  draw();
}
