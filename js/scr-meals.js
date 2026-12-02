/* 筋メシ - 食事画面（見るだけ）
   食事の記録はLINEでトレーナーに送る（写真でも文章でも）。ここでは届いた記録と、以前この端末で付けた記録を見られる。 */
'use strict';

function renderMeals(el) {
  const date = App.mDate;
  const meals = mealsOf(date);
  const t = mealTotals(date);
  const g = state.settings.targets;
  const sugs = mealSuggestions(date);
  const linked = trainerLinked();

  const mealsHtml = meals.map((m, i) => `
    <button class="card meal-card" data-mi="${i}">
      ${m.photo ? `<img class="meal-thumb" data-photo="${m.photo}" alt="">` : `<div class="meal-thumb noimg">${m.src === 'photo' ? '📷' : '🍽'}</div>`}
      <div class="meal-info">
        <div class="meal-name">${esc(m.name)}</div>
        <div class="meal-meta">${esc(m.time || '')}${m.line ? ' ・ LINEで記録' : ''}</div>
        <div class="meal-pfc">P ${Math.round(num(m.p))} ・ F ${Math.round(num(m.f))} ・ C ${Math.round(num(m.c))}</div>
      </div>
      <div class="meal-kcal"><b>${Math.round(num(m.kcal))}</b><span>kcal</span></div>
    </button>`).join('');

  el.innerHTML = `
    <header class="screen-head"><h1 class="screen-title">食事</h1></header>
    ${dateNavHtml(date, 'md')}

    <section class="card">
      <div class="meters">
        ${pfcMeterRow('カロリー', '--c-p', t.kcal, g.kcal, 'kcal')}
        ${pfcMeterRow('P タンパク質', '--c-p', t.p, g.p, 'g')}
        ${pfcMeterRow('F 脂質', '--c-f', t.f, g.f, 'g')}
        ${pfcMeterRow('C 炭水化物', '--c-c', t.c, g.c, 'g')}
      </div>
    </section>

    <div class="line-note" id="m-line-note">
      ${linked
        ? '💬 食事はLINEでトレーナーに送ると記録されます。写真でも「ビール2杯と唐揚げ」のような文章でもOK。直したいときもLINEで伝えてください。'
        : '💬 食事の記録はLINEのトレーナーに送る形になりました。<button class="link-btn" id="m-link">設定でLINEトレーナーとつなぐ</button>'}
    </div>

    ${meals.length ? mealsHtml : `<div class="empty-note">${date === todayStr() ? 'まだ記録がありません' : 'この日の記録はありません'}</div>`}

    ${sugs.length ? `<h2 class="section-title">提案</h2>${suggestionCardsHtml(sugs)}` : ''}
  `;

  wireDateNav(el, 'md', () => App.mDate, v => { App.mDate = v; renderMeals(el); });
  const link = el.querySelector('#m-link');
  if (link) link.addEventListener('click', () => switchTab('settings'));
  el.querySelectorAll('.meal-card').forEach(c => {
    c.addEventListener('click', () => openMealDetail(meals[+c.dataset.mi]));
  });
  wireSuggestionCards(el);
  loadThumbs(el);
}

function loadThumbs(root) {
  root.querySelectorAll('img[data-photo]').forEach(async img => {
    const data = await photoGet(img.dataset.photo);
    if (data) img.src = data;
  });
}

/* 食事の詳細（見るだけ） */
function openMealDetail(m) {
  if (!m) return;
  const itemsHtml = m.items && m.items.length ? `
    <div class="an-items">${m.items.map(i => `<div class="an-item"><span>${esc(i.name)}<small> ${esc(i.amount || '')}</small></span><span>${Math.round(num(i.kcal))}kcal</span></div>`).join('')}</div>` : '';
  const body = sheet('食事の詳細', `
    ${m.photo ? `<img class="analyze-preview" data-photo="${m.photo}" alt="">` : ''}
    <div class="md-name">${esc(m.name)}</div>
    <div class="md-meta">${esc(m.time || '')}${m.line ? ' ・ LINEで記録' : ''}</div>
    <div class="md-nums">
      <div><b>${Math.round(num(m.kcal))}</b><span>kcal</span></div>
      <div><b>${round1(num(m.p))}</b><span>P (g)</span></div>
      <div><b>${round1(num(m.f))}</b><span>F (g)</span></div>
      <div><b>${round1(num(m.c))}</b><span>C (g)</span></div>
    </div>
    ${m.note ? `<div class="an-note">${esc(m.note)}</div>` : ''}
    ${itemsHtml}
    <div class="hint">${m.line ? '数値はトレーナーの見積もりです。違っていたらLINEで「さっきの唐揚げは5個だった」のように伝えると直ります。' : 'この端末で以前に付けた記録です。'}</div>
  `);
  loadThumbs(body);
}

/* 写真を縮めて dataURL にする（InBodyの読み取り・進捗写真で使う） */
function downscale(file, maxSize, quality) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(cv.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load error')); };
    img.src = url;
  });
}
