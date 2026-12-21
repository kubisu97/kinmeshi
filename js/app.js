/* 筋メシ - 起動・タブ制御 */
'use strict';

const App = {
  tab: 'home',
  wDate: null,
  mDate: null,
  calMonth: null,
  calSel: null,
  photoTarget: null,
};

/* 食事タブは、設定で出すことにしているときだけ見せる */
function applyTabs() {
  const b = document.querySelector('.tabbar button[data-tab="meals"]');
  if (b) b.hidden = !mealsOn();
}

function switchTab(tab) {
  if (tab === 'meals' && !mealsOn()) tab = 'home';
  App.tab = tab;
  applyTabs();
  document.querySelectorAll('.tabbar button').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  renderCurrent();
  window.scrollTo(0, 0);
  if (typeof updateWakeLock === 'function') updateWakeLock();
}

function renderCurrent() {
  const el = document.getElementById('screen');
  if (App.tab === 'home') renderHome(el);
  else if (App.tab === 'workout') renderWorkout(el);
  else if (App.tab === 'meals') renderMeals(el);
  else if (App.tab === 'calendar') renderCalendar(el);
  else if (App.tab === 'advisor') renderAdvisor(el);
  else renderSettings(el);
}

function init() {
  loadState();
  App.wDate = todayStr();
  App.mDate = todayStr();

  // タブ
  document.querySelectorAll('.tabbar button').forEach(b => {
    b.addEventListener('click', () => switchTab(b.dataset.tab));
  });

  // 写真入力（InBodyの読み取り / 進捗写真）
  document.getElementById('photo-input').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    const target = App.photoTarget;
    App.photoTarget = null;
    if (!f) return;
    if (target === 'inbody') handleInBodyPhoto(f);
    else if (target === 'progress') handleProgressPhoto(f);
  });

  // InBody CSV読み込み
  document.getElementById('csv-input').addEventListener('change', e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) importInbodyCsvFile(f);
  });

  // バックアップ読み込み
  document.getElementById('import-input').addEventListener('change', async e => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      await importData(f);
      toast('バックアップを読み込みました');
      setTimeout(() => location.reload(), 800);
    } catch (err) {
      toast('読み込めませんでした: ' + err.message);
    }
  });

  // 日付が変わったら今日にリセット
  let lastDay = todayStr();
  setInterval(() => {
    if (todayStr() !== lastDay) {
      lastDay = todayStr();
      App.wDate = lastDay; App.mDate = lastDay;
      renderCurrent();
    }
  }, 60000);

  // ストレージの永続化を要求（iOSがデータを消しにくくなる）
  if (navigator.storage && navigator.storage.persist) {
    navigator.storage.persist().catch(() => {});
  }

  // Service Worker（更新の自動チェック＋更新バナー）
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').then(reg => {
      const check = () => { reg.update().catch(() => {}); };
      // 起動時・アプリ復帰時・1時間ごとに更新チェック
      check();
      document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
      setInterval(check, 60 * 60 * 1000);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        // 初めて開いたとき（まだ古い版が無い）は「更新」ではないので出さない
        if (!nw || !navigator.serviceWorker.controller) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'activated') showUpdateBar();
        });
      });
    }).catch(() => {});
  }

  initRestTimer();
  switchTab('home');

  // LINEトレーナーとつないでいれば、起動時に同期する
  initSync();
}

/* 新バージョン通知バナー */
function showUpdateBar() {
  if (document.getElementById('update-bar')) return;
  const bar = document.createElement('button');
  bar.id = 'update-bar';
  bar.textContent = '🎁 新しいバージョンがあります — タップで更新';
  bar.addEventListener('click', () => location.reload());
  document.body.appendChild(bar);
}

// ロック（PIN / Face ID）を通ってから起動する
document.addEventListener('DOMContentLoaded', () => lockGate(init));
