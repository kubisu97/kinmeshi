/* 筋メシ - MoveKit の種目データ（697種目・CC BY 4.0）
   - 使うのはデータ（名前・筋肉・器具・説明）だけ。3D動画はアプリに埋め込まない
     （無料プレビューは「本番のアプリに載せないこと」が条件のため。フォームは MoveKit のページを開いて見る）
   - データは jsDelivr から版を固定して1回だけ取り、端末に覚えておく */
'use strict';

const MK_VER = '1.0.20261210';
const MK_BASE = `https://cdn.jsdelivr.net/gh/movekit-dev/exercise-database@${MK_VER}/data/`;
const MK_CACHE_KEY = 'kinmeshi_movekit';
const MK_ATTRIBUTION_HTML = '種目データ: <a href="https://movekit.com" target="_blank" rel="noopener">MoveKit</a>（<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>）';

/* 英語名 → 日本語（データに日本語が無いときの予備） */
const MK_MUSCLE_JA = {
  Chest: '胸', Back: '背中', 'Lower Back': '腰', Trapezius: '僧帽筋', Shoulders: '肩', Biceps: '上腕二頭筋',
  Triceps: '上腕三頭筋', Forearms: '前腕', Core: '体幹', Glutes: '臀筋', Quadriceps: '大腿四頭筋',
  Hamstrings: 'ハムストリングス', Adductors: '内転筋', Calves: 'ふくらはぎ', Tibialis: '前脛骨筋', Neck: '首',
};
const MK_DIFF_JA = { beginner: '初級', intermediate: '中級', advanced: '上級' };
/* MoveKit の筋肉 → アプリの部位 */
const MK_TO_APP = {
  Chest: 'chest', Back: 'back', 'Lower Back': 'back', Trapezius: 'back', Neck: 'back',
  Shoulders: 'shoulders', Biceps: 'arms', Triceps: 'arms', Forearms: 'arms', Core: 'core',
  Glutes: 'legs', Quadriceps: 'legs', Hamstrings: 'legs', Adductors: 'legs', Calves: 'legs', Tibialis: 'legs',
};
/* アプリの部位 → 筋肉マップで光らせる場所（MoveKit に対応が無い種目用） */
const APP_TO_MK = {
  chest: { pm: ['Chest'], sm: ['Triceps', 'Shoulders'] },
  back: { pm: ['Back'], sm: ['Biceps', 'Trapezius'] },
  legs: { pm: ['Quadriceps', 'Glutes'], sm: ['Hamstrings'] },
  shoulders: { pm: ['Shoulders'], sm: ['Trapezius', 'Triceps'] },
  arms: { pm: ['Biceps', 'Triceps'], sm: ['Forearms'] },
  core: { pm: ['Core'], sm: [] },
  cardio: { pm: [], sm: [] },
};
/* 定番種目の対応（データにその slug があるときだけ使う。無ければ名前で探す） */
const MK_HINTS = {
  px01: 'barbell-bench-press', px02: 'dumbbell-bench-press', px03: 'barbell-incline-bench-press',
  px10: 'barbell-deadlift', px12: 'lat-pulldown', px13: 'barbell-bent-over-row', px20: 'barbell-squat',
  px31: 'dumbbell-lateral-raise', px40: 'barbell-curl', px41: 'dumbbell-curl', px42: 'alternating-hammer-curl',
  px86: 'barbell-hack-squat',
};

const MK = { list: null, bySlug: null, loading: null, error: null };

/* ---------- 読み込み ---------- */
function mkSlim(ex, ja) {
  const j = (ja && ja.exercises && ja.exercises[ex.slug]) || {};
  const url = typeof ex.url === 'string' && /^https:\/\/movekit\.com\//.test(ex.url) ? ex.url : `https://movekit.com/exercises/${encodeURIComponent(ex.slug)}`;
  return {
    slug: String(ex.slug),
    ja: j.name || '',
    en: ex.name || ex.slug,
    al: [].concat(Array.isArray(j.aliases) ? j.aliases : [], Array.isArray(ex.aliases) ? ex.aliases : []).slice(0, 12),
    pm: Array.isArray(ex.primaryMuscles) ? ex.primaryMuscles : [],
    sm: Array.isArray(ex.secondaryMuscles) ? ex.secondaryMuscles : [],
    eq: Array.isArray(ex.equipment) ? ex.equipment : [],
    pat: Array.isArray(ex.movementPattern) ? ex.movementPattern : [],
    diff: ex.difficulty || '',
    desc: typeof j.description === 'string' ? j.description.slice(0, 400) : '',
    url,
  };
}
function mkIndex(list, names) {
  MK.list = list;
  MK.bySlug = new Map(list.map(x => [x.slug, x]));
  MK.names = names || { muscles: {}, equipment: {} };
}
async function mkFetchJson(path) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(MK_BASE + path, { signal: ctl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}
/* 種目データを用意する（2回目からは端末に覚えたものを使う） */
function mkEnsure() {
  if (MK.list) return Promise.resolve(MK.list);
  if (MK.loading) return MK.loading;
  try {
    const c = JSON.parse(localStorage.getItem(MK_CACHE_KEY) || 'null');
    if (c && c.ver === MK_VER && Array.isArray(c.list) && c.list.length) {
      mkIndex(c.list, c.names);
      return Promise.resolve(MK.list);
    }
  } catch (e) { /* 読み直す */ }
  MK.error = null;
  MK.loading = Promise.all([mkFetchJson('exercises.json'), mkFetchJson('i18n/ja.json').catch(() => null)])
    .then(([en, ja]) => {
      const arr = en && Array.isArray(en.exercises) ? en.exercises : [];
      if (!arr.length) throw new Error('種目データが空でした');
      const list = arr.filter(x => x && x.slug).map(x => mkSlim(x, ja));
      const names = { muscles: (ja && ja.muscles) || {}, equipment: (ja && ja.equipment) || {} };
      mkIndex(list, names);
      try { localStorage.setItem(MK_CACHE_KEY, JSON.stringify({ ver: MK_VER, at: Date.now(), list, names })); } catch (e) { /* 容量不足なら覚えない */ }
      return list;
    })
    .catch(e => { MK.error = e; throw e; })
    .finally(() => { MK.loading = null; });
  return MK.loading;
}

/* ---------- 名前 ---------- */
function mkName(x) { return x.ja || x.en; }
function mkMuscleJa(m) { return (MK.names && MK.names.muscles && MK.names.muscles[m]) || MK_MUSCLE_JA[m] || m; }
function mkEquipJa(e) { return (MK.names && MK.names.equipment && MK.names.equipment[e]) || e; }

/* 比べるための正規化：全角半角・ひらがな/カタカナ・長音・記号の違いをならす */
function mkNorm(s) {
  return String(s || '').normalize('NFKC').toLowerCase()
    .replace(/[\u3041-\u3096]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[\s・･\-‐ー－_（）()［］[\]「」、,.。/]/g, '');
}
/* 「懸垂（チンニング）」→ ['懸垂（チンニング）', '懸垂', 'チンニング'] */
function mkNameParts(name) {
  const out = [name];
  const m = /^(.*?)[（(](.+?)[）)]\s*$/.exec(name);
  if (m) out.push(m[1], m[2]);
  return out.map(mkNorm).filter(Boolean);
}

/* アプリの種目 → MoveKit の種目（無ければ null） */
function mkMatch(ex) {
  if (!ex || !MK.list) return null;
  const links = state.mkLinks || {};
  if (Object.prototype.hasOwnProperty.call(links, ex.id)) return links[ex.id] ? (MK.bySlug.get(links[ex.id]) || null) : null;
  if (ex.mk && MK.bySlug.has(ex.mk)) return MK.bySlug.get(ex.mk);
  if (MK_HINTS[ex.id] && MK.bySlug.has(MK_HINTS[ex.id])) return MK.bySlug.get(MK_HINTS[ex.id]);
  if (ex.muscle === 'cardio') return null;
  const parts = mkNameParts(ex.name);
  if (!parts.length) return null;
  let best = null, bestScore = 0;
  for (const x of MK.list) {
    const names = [x.ja, x.en].concat(x.al).map(mkNorm).filter(Boolean);
    let score = 0;
    for (const p of parts) {
      for (const n of names) {
        if (n === p) score = Math.max(score, 100);
        else if (p.length >= 3 && n.endsWith(p)) score = Math.max(score, 60 - Math.min(n.length - p.length, 30));
        else if (p.length >= 4 && n.includes(p)) score = Math.max(score, 30 - Math.min(n.length - p.length, 20));
      }
    }
    // 部位が合っていれば少しだけ上げる
    if (score > 0 && x.pm.some(m => MK_TO_APP[m] === ex.muscle)) score += 5;
    if (score > bestScore) { best = x; bestScore = score; }
  }
  return bestScore >= 20 ? best : null;
}

/* MoveKit の種目から、アプリの記録のしかた（重量×回数・回数・分）を決める */
function mkUnit(x) {
  if (x.pat.includes('Cardio')) return 'min';
  const loads = ['Barbell', 'Dumbbell', 'Kettlebell', 'Cable Machine', 'Machine', 'Weight Plate', 'Landmine', 'Medicine Ball', 'Sled', 'Backpack'];
  return x.eq.some(e => loads.includes(e)) ? 'kg' : 'bw';
}
function mkAppMuscle(x) {
  if (x.pat.includes('Cardio')) return 'cardio';
  return MK_TO_APP[x.pm[0]] || 'core';
}

/* ---------- 筋肉マップ（前・後ろ） ---------- */
const BODY_FRONT = [
  ['base', '<circle cx="60" cy="20" r="12"/>'],
  ['Neck', '<rect x="54" y="31" width="12" height="11" rx="4"/>'],
  ['Trapezius', '<path d="M45 46 Q52 40 55 38 L65 38 Q68 40 75 46 Q60 44 45 46Z"/>'],
  ['Shoulders', '<ellipse cx="38" cy="54" rx="9.5" ry="10"/><ellipse cx="82" cy="54" rx="9.5" ry="10"/>'],
  ['Chest', '<path d="M58.5 48 L46 48 Q41 52 42 62 Q46 71 58.5 69Z"/><path d="M61.5 48 L74 48 Q79 52 78 62 Q74 71 61.5 69Z"/>'],
  ['Biceps', '<ellipse cx="32" cy="77" rx="6.5" ry="13"/><ellipse cx="88" cy="77" rx="6.5" ry="13"/>'],
  ['Forearms', '<ellipse cx="28" cy="105" rx="5.5" ry="14" transform="rotate(8 28 105)"/><ellipse cx="92" cy="105" rx="5.5" ry="14" transform="rotate(-8 92 105)"/>'],
  ['base', '<circle cx="25" cy="125" r="4.5"/><circle cx="95" cy="125" r="4.5"/>'],
  ['Core', '<rect x="48" y="72" width="24" height="40" rx="8"/>'],
  ['base', '<path d="M47 114 L73 114 L71 124 L60 128 L49 124Z"/>'],
  ['Quadriceps', '<ellipse cx="49" cy="150" rx="9.5" ry="25"/><ellipse cx="71" cy="150" rx="9.5" ry="25"/>'],
  ['Adductors', '<ellipse cx="56.5" cy="140" rx="3.6" ry="13"/><ellipse cx="63.5" cy="140" rx="3.6" ry="13"/>'],
  ['base', '<circle cx="49" cy="178" r="5"/><circle cx="71" cy="178" r="5"/>'],
  ['Tibialis', '<ellipse cx="48" cy="200" rx="5.5" ry="16"/><ellipse cx="72" cy="200" rx="5.5" ry="16"/>'],
  ['base', '<ellipse cx="47" cy="222" rx="6" ry="3.5"/><ellipse cx="73" cy="222" rx="6" ry="3.5"/>'],
];
const BODY_BACK = [
  ['base', '<circle cx="60" cy="20" r="12"/>'],
  ['Neck', '<rect x="54" y="31" width="12" height="9" rx="4"/>'],
  ['Shoulders', '<ellipse cx="38" cy="54" rx="9.5" ry="10"/><ellipse cx="82" cy="54" rx="9.5" ry="10"/>'],
  ['Trapezius', '<path d="M60 37 L74 46 Q66 50 60 68 Q54 50 46 46Z"/>'],
  ['Back', '<path d="M46.5 50 Q55 53 58.5 70 L58.5 92 L50 97 Q40 78 46.5 50Z"/><path d="M73.5 50 Q65 53 61.5 70 L61.5 92 L70 97 Q80 78 73.5 50Z"/>'],
  ['Lower Back', '<rect x="51" y="94" width="18" height="18" rx="5"/>'],
  ['Triceps', '<ellipse cx="32" cy="77" rx="6.5" ry="13"/><ellipse cx="88" cy="77" rx="6.5" ry="13"/>'],
  ['Forearms', '<ellipse cx="28" cy="105" rx="5.5" ry="14" transform="rotate(8 28 105)"/><ellipse cx="92" cy="105" rx="5.5" ry="14" transform="rotate(-8 92 105)"/>'],
  ['base', '<circle cx="25" cy="125" r="4.5"/><circle cx="95" cy="125" r="4.5"/>'],
  ['Glutes', '<ellipse cx="51.5" cy="124" rx="9.5" ry="10.5"/><ellipse cx="68.5" cy="124" rx="9.5" ry="10.5"/>'],
  ['Hamstrings', '<ellipse cx="50" cy="157" rx="8.5" ry="21"/><ellipse cx="70" cy="157" rx="8.5" ry="21"/>'],
  ['base', '<circle cx="49" cy="180" r="4.5"/><circle cx="71" cy="180" r="4.5"/>'],
  ['Calves', '<ellipse cx="48.5" cy="198" rx="6.5" ry="15"/><ellipse cx="71.5" cy="198" rx="6.5" ry="15"/>'],
  ['base', '<ellipse cx="48" cy="222" rx="6" ry="3.5"/><ellipse cx="72" cy="222" rx="6" ry="3.5"/>'],
];
function bodyMapSvg(pm, sm) {
  const cls = (k) => k === 'base' ? 'bm-base' : pm.includes(k) ? 'bm-on' : sm.includes(k) ? 'bm-sub' : 'bm-off';
  const fig = (parts, x) => `<g transform="translate(${x} 0)">${parts.map(([k, d]) => `<g class="${cls(k)}" data-m="${k}">${d}</g>`).join('')}</g>`;
  return `<svg class="bodymap" viewBox="0 0 240 236" role="img" aria-label="鍛える筋肉">
    ${fig(BODY_FRONT, 0)}${fig(BODY_BACK, 120)}
    <text x="60" y="235" text-anchor="middle" class="bm-cap">前</text>
    <text x="180" y="235" text-anchor="middle" class="bm-cap">後ろ</text>
  </svg>`;
}
/* 行の右に置く小さい筋肉マップ（飾り。部位名は文字でも出す） */
function bodyMapMini(muscles) {
  const pick = (k) => [...new Set(muscles.flatMap(m => (APP_TO_MK[m] || { pm: [], sm: [] })[k]))];
  const pm = pick('pm'), sm = pick('sm');
  if (!pm.length) return '';
  const cls = (p) => p === 'base' ? 'bm-base' : pm.includes(p) ? 'bm-on' : sm.includes(p) ? 'bm-sub' : 'bm-off';
  const fig = (parts, x) => `<g transform="translate(${x} 0)">${parts.map(([p, d]) => `<g class="${cls(p)}">${d}</g>`).join('')}</g>`;
  return `<svg class="bodymap-mini" viewBox="18 6 184 222" aria-hidden="true">${fig(BODY_FRONT, 0)}${fig(BODY_BACK, 100)}</svg>`;
}
function muscleChipsHtml(pm, sm) {
  const c = (arr, k) => arr.map(m => `<span class="mchip ${k}">${esc(mkMuscleJa(m))}</span>`).join('');
  return `<div class="mchips">${pm.length ? `<span class="mlab">メイン</span>${c(pm, 'on')}` : ''}${sm.length ? `<span class="mlab">サブ</span>${c(sm, 'sub')}` : ''}</div>`;
}

/* ---------- 種目の詳細シート ---------- */
function openExerciseInfo(exId, { onAdd } = {}) {
  const ex = exById(exId);
  if (!ex) return;
  const body = sheet(ex.name, `<div id="xi"></div>`);
  const box = body.querySelector('#xi');
  const draw = () => {
    const x = mkMatch(ex);
    const fb = APP_TO_MK[ex.muscle] || { pm: [], sm: [] };
    const pm = x ? x.pm : fb.pm, sm = x ? x.sm.filter(m => !x.pm.includes(m)) : fb.sm;
    const loading = !MK.list && !MK.error;
    box.innerHTML = `
      <div class="xi-head">
        <span class="xi-art">${exArt(ex.id)}</span>
        <div class="xi-t">
          <div class="xi-cat">${MUSCLES[ex.muscle] ? MUSCLES[ex.muscle].label : ''}</div>
          ${ex.desc ? `<div class="xi-desc">${esc(ex.desc)}</div>` : ''}
        </div>
      </div>
      ${pm.length ? `
      <div class="xi-sec">
        <div class="xi-h">鍛える筋肉</div>
        ${bodyMapSvg(pm, sm)}
        ${muscleChipsHtml(pm, sm)}
      </div>` : ''}
      <div class="xi-sec">
        <div class="xi-h">フォーム</div>
        ${loading ? '<div class="analyze-status"><span class="spinner"></span>種目データを読み込んでいます…</div>'
          : MK.error && !MK.list ? `<div class="hint">種目データを読み込めませんでした（電波の届くところでもう一度開いてください）。</div><button class="btn tinted small" id="xi-retry">もう一度読み込む</button>`
            : x ? `
          <div class="xi-mk">
            <div class="xi-mk-name">${esc(mkName(x))}${x.ja && x.en ? `<span>${esc(x.en)}</span>` : ''}</div>
            <div class="xi-mk-meta">${x.eq.map(e => esc(mkEquipJa(e))).join('・')}${x.diff ? ` ・ ${esc(MK_DIFF_JA[x.diff] || x.diff)}` : ''}</div>
            ${x.desc ? `<div class="xi-mk-desc">${esc(x.desc)}</div>` : ''}
            <a class="btn primary big xi-video" href="${esc(x.url)}" target="_blank" rel="noopener">3Dの動きを見る（MoveKit）<span aria-hidden="true">↗</span></a>
          </div>`
              : '<div class="hint">MoveKit に同じ種目が見つかりませんでした。下の「選び直す」から近い種目を選べます。</div>'}
        ${MK.list ? `<button class="link-btn xi-relink" id="xi-relink">${x ? '違う種目なら選び直す' : 'MoveKit の種目から選ぶ'}</button>` : ''}
      </div>
      ${onAdd ? '<button class="btn primary big" id="xi-add">この種目を追加</button>' : `<button class="btn tinted big" id="xi-trend">成長グラフを見る</button>`}
      <div class="xi-credit">${MK_ATTRIBUTION_HTML}</div>`;
    const retry = box.querySelector('#xi-retry');
    if (retry) retry.addEventListener('click', () => { MK.error = null; draw(); mkEnsure().then(draw, draw); });
    const rl = box.querySelector('#xi-relink');
    if (rl) rl.addEventListener('click', () => openMkPicker({
      title: `「${ex.name}」に近い種目`,
      initial: ex.name.replace(/[（(].*$/, ''),
      allowNone: true,
      onPick: (slug) => {
        state.mkLinks = Object.assign({}, state.mkLinks || {}, { [ex.id]: slug });
        saveState();
        openExerciseInfo(ex.id, { onAdd });
      },
    }));
    const add = box.querySelector('#xi-add');
    if (add) add.addEventListener('click', () => onAdd(ex.id));
    const tr = box.querySelector('#xi-trend');
    if (tr) tr.addEventListener('click', () => openExerciseTrend(ex.id));
  };
  draw();
  if (!MK.list) mkEnsure().then(draw, draw);
}

/* ---------- MoveKit の種目を探す ---------- */
function mkSearch(q, muscle) {
  const nq = mkNorm(q);
  let items = MK.list || [];
  if (muscle) items = items.filter(x => x.pm.includes(muscle));
  if (nq) {
    items = items.map(x => {
      const names = [x.ja, x.en].concat(x.al).map(mkNorm);
      const s = names.some(n => n === nq) ? 3 : names.some(n => n.startsWith(nq)) ? 2 : names.some(n => n.includes(nq)) ? 1 : 0;
      return [s, x];
    }).filter(([s]) => s > 0).sort((a, b) => b[0] - a[0] || mkName(a[1]).length - mkName(b[1]).length).map(([, x]) => x);
  }
  return items;
}
function mkRowHtml(x, extra = '') {
  return `
    <button class="mk-row" data-slug="${esc(x.slug)}">
      <span class="mk-row-t">
        <b>${esc(mkName(x))}</b>
        <span>${x.pm.map(m => esc(mkMuscleJa(m))).join('・')}${x.eq.length ? ' ／ ' + x.eq.slice(0, 3).map(e => esc(mkEquipJa(e))).join('・') : ''}</span>
      </span>
      ${extra}
    </button>`;
}
/* 検索リストを描く（種目追加シートとリンク選び直しで共用） */
function mkListPanel(root, { initial = '', onPick, allowNone } = {}) {
  let q = initial, mus = '';
  const muscles = Object.keys(MK_MUSCLE_JA);
  root.innerHTML = `
    <input type="search" class="input" id="mk-q" placeholder="MoveKit の697種目から探す（例: ベンチ、カール）" value="${esc(q)}">
    <div class="chip-row" id="mk-m">
      <button class="chip sel" data-m="">すべて</button>
      ${muscles.map(m => `<button class="chip" data-m="${esc(m)}">${esc(mkMuscleJa(m))}</button>`).join('')}
    </div>
    <div class="mk-list" id="mk-list"><div class="analyze-status"><span class="spinner"></span>種目データを読み込んでいます…</div></div>
    ${allowNone ? '<button class="btn plain small" id="mk-none" style="width:100%;margin-top:8px">対応する種目なし（内蔵の筋肉表示を使う）</button>' : ''}
    <div class="xi-credit">${MK_ATTRIBUTION_HTML}</div>`;
  const listEl = root.querySelector('#mk-list');
  const render = () => {
    if (!MK.list) return;
    const items = mkSearch(q, mus);
    const shown = items.slice(0, 60);
    listEl.innerHTML = shown.length
      ? shown.map(x => mkRowHtml(x, '<span class="list-chev">›</span>')).join('') + (items.length > shown.length ? `<div class="empty-note small">ほか${items.length - shown.length}件。言葉をしぼると見つけやすくなります</div>` : '')
      : '<div class="empty-note small">見つかりません。別の言い方（英語名でも可）で探してください</div>';
    listEl.querySelectorAll('.mk-row').forEach(b => b.addEventListener('click', () => onPick(b.dataset.slug)));
  };
  root.querySelector('#mk-q').addEventListener('input', e => { q = e.target.value; render(); });
  root.querySelectorAll('#mk-m .chip').forEach(c => c.addEventListener('click', () => {
    root.querySelectorAll('#mk-m .chip').forEach(x => x.classList.remove('sel'));
    c.classList.add('sel');
    mus = c.dataset.m;
    render();
  }));
  const none = root.querySelector('#mk-none');
  if (none) none.addEventListener('click', () => onPick(null));
  mkEnsure().then(render, () => {
    listEl.innerHTML = '<div class="hint">種目データを読み込めませんでした。電波の届くところでもう一度開いてください。</div>';
  });
}
function openMkPicker({ title, initial, onPick, allowNone }) {
  const body = sheet(title, '<div id="mkp"></div>');
  mkListPanel(body.querySelector('#mkp'), { initial, allowNone, onPick });
}

/* MoveKit の種目をアプリの種目にする（すでにあればそれを返す） */
function mkToExercise(slug) {
  const x = MK.bySlug && MK.bySlug.get(slug);
  if (!x) return null;
  const have = allExercises().find(e => e.mk === slug || mkMatch(e) === x);
  if (have) return have;
  const desc = (x.desc.split(/(?<=。)/)[0] || '').slice(0, 60);
  const ex = { id: 'c' + uid(), name: mkName(x), muscle: mkAppMuscle(x), unit: mkUnit(x), mk: slug, desc };
  const eq = { Dumbbell: 'db', 'Cable Machine': 'cb', Barbell: 'bb', Machine: 'mc' };
  const hit = Object.keys(eq).find(k => x.eq.includes(k));
  if (hit) ex.eq = eq[hit];
  state.customExercises.push(ex);
  saveState();
  return ex;
}

/* MoveKit の種目を追加する前に見る */
function openMkPreview(slug, { onAdd, onBack } = {}) {
  const x = MK.bySlug && MK.bySlug.get(slug);
  if (!x) return;
  const sm = x.sm.filter(m => !x.pm.includes(m));
  const body = sheet(mkName(x), `
    <div class="xi-mk-meta">${x.ja && x.en ? esc(x.en) + ' ・ ' : ''}${x.eq.map(e => esc(mkEquipJa(e))).join('・')}${x.diff ? ` ・ ${esc(MK_DIFF_JA[x.diff] || x.diff)}` : ''}</div>
    ${x.desc ? `<div class="xi-mk-desc">${esc(x.desc)}</div>` : ''}
    ${x.pm.length ? `<div class="xi-sec"><div class="xi-h">鍛える筋肉</div>${bodyMapSvg(x.pm, sm)}${muscleChipsHtml(x.pm, sm)}</div>` : ''}
    <a class="btn tinted big xi-video" href="${esc(x.url)}" target="_blank" rel="noopener">3Dの動きを見る（MoveKit）<span aria-hidden="true">↗</span></a>
    <button class="btn primary big" id="mkp-add" style="margin-top:8px">この種目を追加</button>
    ${onBack ? '<button class="btn plain big" id="mkp-back">一覧に戻る</button>' : ''}
    <div class="xi-credit">${MK_ATTRIBUTION_HTML}</div>`);
  body.querySelector('#mkp-add').addEventListener('click', () => {
    const ex = mkToExercise(slug);
    if (ex && onAdd) onAdd(ex.id);
  });
  const back = body.querySelector('#mkp-back');
  if (back) back.addEventListener('click', onBack);
}
