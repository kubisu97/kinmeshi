/* 筋メシ - ロック（Face ID / Touch ID ＋ PIN）
   公開URLのアプリなので、守れるのは「この端末の画面」。記録はこれまでどおり端末の中にある。
   - PIN は PBKDF2(SHA-256) でハッシュにして保存（PIN そのものは残さない）
   - Face ID は WebAuthn（パスキー）。この端末の生体認証が通ったことだけを確かめる
   - ロックの設定はバックアップ（kinmeshi_v1）とは別のキーに置く。バックアップを読み込んでも PIN は変わらない */
'use strict';

const LOCK_KEY = 'kinmeshi_lock';
const LOCK_SESSION = 'kinmeshi_unlocked_at';
const PIN_LEN = 6;
const PIN_ITER = 150000;
const LOCK_MAX_FREE_FAILS = 5;            // ここまでは待たずにやり直せる
const RELOCK_CHOICES = [
  { sec: 0, label: 'すぐに' },
  { sec: 60, label: '1分後' },
  { sec: 300, label: '5分後' },
  { sec: 900, label: '15分後' },
  { sec: 3600, label: '1時間後' },
];

const Lock = { cfg: null, locked: false, mode: null, buf: '', first: '', step: 0, onDone: null, timer: null, watching: false };

/* ---------- 保存 ---------- */
function lockLoad() {
  try {
    const c = JSON.parse(localStorage.getItem(LOCK_KEY));
    return c && c.hash && c.salt ? c : null;
  } catch (e) { return null; }
}
function lockSave(cfg) { Lock.cfg = cfg; localStorage.setItem(LOCK_KEY, JSON.stringify(cfg)); }
function lockRelockSec() { const c = Lock.cfg || lockLoad(); return c && Number.isFinite(c.relock) ? c.relock : 300; }

/* ---------- 文字列⇔バイト ---------- */
function b64uEnc(bytes) {
  let s = '';
  new Uint8Array(bytes).forEach(b => { s += String.fromCharCode(b); });
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64uDec(str) {
  const s = atob(String(str).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4));
  return Uint8Array.from(s, c => c.charCodeAt(0));
}
function randBytes(n) { return crypto.getRandomValues(new Uint8Array(n)); }

async function pinHash(pin, salt, iter) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: b64uDec(salt), iterations: iter }, key, 256);
  return b64uEnc(bits);
}
/* 長さが同じ文字列を、途中で抜けずに比べる */
function sameStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function makePinCfg(pin, base = {}) {
  const salt = b64uEnc(randBytes(16));
  return Object.assign({ v: 1, relock: 300, fails: 0, until: 0 }, base, { salt, iter: PIN_ITER, hash: await pinHash(pin, salt, PIN_ITER) });
}
async function checkPin(pin) {
  const c = Lock.cfg;
  return !!c && sameStr(await pinHash(pin, c.salt, c.iter || PIN_ITER), c.hash);
}

/* 失敗が続いたら待ち時間（30秒から倍々、最大15分） */
function lockWaitMs() { const c = Lock.cfg; return c && c.until ? Math.max(0, c.until - Date.now()) : 0; }
function noteFail() {
  const c = Lock.cfg;
  c.fails = (c.fails || 0) + 1;
  if (c.fails >= LOCK_MAX_FREE_FAILS) {
    const n = c.fails - LOCK_MAX_FREE_FAILS;
    c.until = Date.now() + Math.min(30000 * Math.pow(2, n), 15 * 60000);
  }
  lockSave(c);
}
function clearFails() { const c = Lock.cfg; if (c.fails || c.until) { c.fails = 0; c.until = 0; lockSave(c); } }

/* ---------- Face ID / Touch ID（WebAuthn） ---------- */
function bioLabel() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'Face ID';
  if (/Macintosh/.test(ua)) return 'Touch ID';
  return '生体認証';
}
async function bioAvailable() {
  try {
    return !!(window.PublicKeyCredential && window.isSecureContext &&
      await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable());
  } catch (e) { return false; }
}
async function bioRegister() {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: randBytes(32),
      rp: { name: '筋メシ', id: location.hostname },
      user: { id: randBytes(16), name: '筋メシ', displayName: '筋メシ' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60000,
      attestation: 'none',
    },
  });
  if (!cred) throw new Error('登録できませんでした');
  return b64uEnc(cred.rawId);
}
/* 生体認証が通ったら true。キャンセル・失敗は false */
async function bioVerify() {
  const c = Lock.cfg;
  if (!c || !c.credId) return false;
  try {
    const a = await navigator.credentials.get({
      publicKey: {
        challenge: randBytes(32),
        rpId: location.hostname,
        allowCredentials: [{ type: 'public-key', id: b64uDec(c.credId), transports: ['internal'] }],
        userVerification: 'required',
        timeout: 60000,
      },
    });
    if (!a || b64uEnc(a.rawId) !== c.credId) return false;
    const flags = new Uint8Array(a.response.authenticatorData)[32];
    return (flags & 0x04) === 0x04; // UV（本人確認済み）のフラグ
  } catch (e) {
    return false;
  }
}

/* ---------- セッション（しばらくはロックしない） ---------- */
function markActive() { try { sessionStorage.setItem(LOCK_SESSION, String(Date.now())); } catch (e) { /* noop */ } }
function sessionValid() {
  const at = Number(sessionStorage.getItem(LOCK_SESSION) || 0);
  return at > 0 && Date.now() - at <= lockRelockSec() * 1000;
}
function watchLock() {
  if (Lock.watching) return;
  Lock.watching = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (!Lock.locked) markActive(); return; }
    if (!Lock.locked && !sessionValid()) lockNow();
  });
  window.addEventListener('pagehide', () => { if (!Lock.locked) markActive(); });
}

/* ---------- 画面 ---------- */
const LOCK_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'bio', '0', 'del'];
const LOCK_IC = {
  face: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M9 9.5v1M15 9.5v1M12 9.5v3.5h-1"/><path d="M9.5 16a3.5 3.5 0 0 0 5 0"/></svg>',
  del: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z"/><path d="M16 9.5l-5 5M11 9.5l5 5"/></svg>',
};

function lockEl() {
  let el = document.getElementById('lock-screen');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'lock-screen';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.innerHTML = `
    <div class="lk-top">
      <img class="lk-icon" src="./icons/icon-180.png" alt="">
      <div class="lk-title" id="lk-title"></div>
      <div class="lk-sub" id="lk-sub"></div>
      <div class="lk-dots" id="lk-dots" aria-hidden="true">${'<i></i>'.repeat(PIN_LEN)}</div>
      <div class="lk-msg" id="lk-msg" role="status"></div>
    </div>
    <div class="lk-pad" id="lk-pad">
      ${LOCK_KEYS.map(k => k === 'bio'
        ? `<button type="button" class="lk-key lk-fn" data-k="bio" id="lk-bio" aria-label="${bioLabel()}で開く">${LOCK_IC.face}</button>`
        : k === 'del'
          ? `<button type="button" class="lk-key lk-fn" data-k="del" aria-label="1文字消す">${LOCK_IC.del}</button>`
          : `<button type="button" class="lk-key" data-k="${k}">${k}</button>`).join('')}
    </div>
    <div class="lk-bottom" id="lk-bottom"></div>
    <div class="lk-panel" id="lk-panel" hidden></div>`;
  document.body.appendChild(el);
  el.querySelector('#lk-pad').addEventListener('click', e => {
    const b = e.target.closest('.lk-key');
    if (b) lockPress(b.dataset.k);
  });
  document.addEventListener('keydown', e => {
    if (!Lock.mode || !document.getElementById('lock-screen').classList.contains('show')) return;
    if (!document.getElementById('lk-panel').hidden) return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); lockPress(e.key); }
    else if (e.key === 'Backspace') { e.preventDefault(); lockPress('del'); }
  });
  return el;
}

function lockSetText(title, sub) {
  document.getElementById('lk-title').textContent = title;
  document.getElementById('lk-sub').textContent = sub || '';
}
function lockMsg(msg, err) {
  const m = document.getElementById('lk-msg');
  m.textContent = msg || '';
  m.classList.toggle('err', !!err);
}
function lockDots() {
  document.querySelectorAll('#lk-dots i').forEach((d, i) => d.classList.toggle('on', i < Lock.buf.length));
}
function lockShake() {
  const d = document.getElementById('lk-dots');
  d.classList.remove('shake');
  void d.offsetWidth;
  d.classList.add('shake');
  if (navigator.vibrate) navigator.vibrate(80);
}
function lockShowBio(show) {
  const b = document.getElementById('lk-bio');
  b.style.visibility = show ? 'visible' : 'hidden';
}

function openLockScreen(mode, onDone) {
  Lock.cfg = lockLoad();
  Lock.mode = mode;
  Lock.onDone = onDone || null;
  Lock.buf = ''; Lock.first = ''; Lock.step = 0;
  const el = lockEl();
  el.classList.toggle('setup', mode !== 'unlock');
  document.getElementById('lk-panel').hidden = true;
  const app = document.getElementById('app');
  if (app) app.inert = true;
  el.classList.add('show');
  document.documentElement.classList.add('locked-view');
  lockDots(); lockMsg('');
  const bottom = document.getElementById('lk-bottom');
  if (mode === 'unlock') {
    lockSetText('筋メシ', 'PINを入力');
    bottom.innerHTML = '<button type="button" class="lk-link" id="lk-forgot">PINを忘れた</button>';
    bottom.querySelector('#lk-forgot').addEventListener('click', openForgotPanel);
    lockShowBio(!!(Lock.cfg && Lock.cfg.credId));
    lockTick();
  } else if (mode === 'setup') {
    lockSetText('PINを決める', `筋メシを開くときの${PIN_LEN}桁の数字`);
    bottom.innerHTML = '';
    lockShowBio(false);
  } else if (mode === 'change') {
    lockSetText('いまのPIN', '変更の前に、いまのPINを入力');
    bottom.innerHTML = '<button type="button" class="lk-link" id="lk-cancel">キャンセル</button>';
    bottom.querySelector('#lk-cancel').addEventListener('click', () => closeLockScreen(false));
    lockShowBio(false);
  }
}
function closeLockScreen(ok) {
  const el = document.getElementById('lock-screen');
  if (el) el.classList.remove('show');
  document.documentElement.classList.remove('locked-view');
  const app = document.getElementById('app');
  if (app) app.inert = false;
  clearInterval(Lock.timer);
  const cb = Lock.onDone;
  Lock.mode = null; Lock.onDone = null; Lock.buf = '';
  if (cb) cb(ok);
}

/* 待ち時間の表示 */
function lockTick() {
  clearInterval(Lock.timer);
  const upd = () => {
    const ms = lockWaitMs();
    document.getElementById('lk-pad').classList.toggle('wait', ms > 0);
    if (ms > 0) {
      const s = Math.ceil(ms / 1000);
      lockMsg(`まちがいが続いたので、${s >= 60 ? Math.ceil(s / 60) + '分' : s + '秒'}待ってください`, true);
    } else if (Lock.cfg && Lock.cfg.until) {
      lockMsg('');
      Lock.cfg.until = 0; lockSave(Lock.cfg);
    }
    return ms;
  };
  if (upd() > 0) Lock.timer = setInterval(() => { if (upd() <= 0) clearInterval(Lock.timer); }, 1000);
}

async function lockPress(k) {
  if (!Lock.mode || Lock.busy) return;
  if (k === 'bio') { tryBioUnlock(); return; }
  if (k === 'del') { Lock.buf = Lock.buf.slice(0, -1); lockDots(); return; }
  if ((Lock.mode === 'unlock' || (Lock.mode === 'change' && Lock.step === 0)) && lockWaitMs() > 0) { lockTick(); return; }
  if (Lock.buf.length >= PIN_LEN) return;
  Lock.buf += k;
  lockDots();
  if (Lock.buf.length < PIN_LEN) return;
  const pin = Lock.buf;
  Lock.busy = true;
  try {
    await lockSubmit(pin);
  } finally {
    Lock.busy = false;
  }
}

async function lockSubmit(pin) {
  const reset = (msg, err) => { Lock.buf = ''; setTimeout(lockDots, err ? 260 : 0); lockMsg(msg, err); if (err) lockShake(); };
  if (Lock.mode === 'unlock') {
    if (await checkPin(pin)) { clearFails(); unlockDone(); return; }
    noteFail();
    const left = LOCK_MAX_FREE_FAILS - Lock.cfg.fails;
    reset(left > 0 ? `PINが違います（あと${left}回）` : 'PINが違います', true);
    lockTick();
    return;
  }
  if (Lock.mode === 'change' && Lock.step === 0) {
    if (await checkPin(pin)) {
      clearFails();
      Lock.step = 1;
      lockSetText('新しいPIN', `${PIN_LEN}桁の数字`);
      reset('');
    } else {
      noteFail();
      reset('PINが違います', true);
    }
    return;
  }
  // setup / change: 新しいPINを2回
  if (!Lock.first) {
    if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
      reset('推測されやすい並びです。別の数字にしてください', true);
      return;
    }
    Lock.first = pin;
    lockSetText(Lock.mode === 'setup' ? 'もう一度入力' : '新しいPINをもう一度', '確認のため同じ数字を入力');
    reset('');
    return;
  }
  if (Lock.first !== pin) {
    Lock.first = '';
    lockSetText(Lock.mode === 'setup' ? 'PINを決める' : '新しいPIN', `${PIN_LEN}桁の数字`);
    reset('1回目と違いました。最初からどうぞ', true);
    return;
  }
  const prev = Lock.cfg || {};
  const cfg = await makePinCfg(pin, { relock: Number.isFinite(prev.relock) ? prev.relock : 300, credId: prev.credId || undefined });
  lockSave(cfg);
  if (Lock.mode === 'change') {
    closeLockScreen(true);
    if (typeof toast === 'function') toast('PINを変更しました');
    return;
  }
  // はじめての設定：Face ID を勧める
  if (await bioAvailable()) openBioOffer();
  else unlockDone();
}

function openBioOffer() {
  const label = bioLabel();
  const p = document.getElementById('lk-panel');
  p.hidden = false;
  p.innerHTML = `
    <div class="lk-card">
      <div class="lk-card-ic">${LOCK_IC.face}</div>
      <div class="lk-card-t">${label}で開けるようにしますか？</div>
      <div class="lk-card-b">次からはPINを打たずに、${label}だけで開けます。${label}が使えないときはPINで開けます。</div>
      <button type="button" class="btn primary big" id="lk-bio-yes">${label}を使う</button>
      <button type="button" class="btn plain big" id="lk-bio-no">あとで（設定からいつでも）</button>
    </div>`;
  p.querySelector('#lk-bio-yes').addEventListener('click', async () => {
    const ok = await enableBio();
    if (ok) unlockDone();
  });
  p.querySelector('#lk-bio-no').addEventListener('click', unlockDone);
}

/* Face ID を登録する（設定画面からも使う） */
async function enableBio() {
  try {
    const credId = await bioRegister();
    Lock.cfg = lockLoad();
    Lock.cfg.credId = credId;
    lockSave(Lock.cfg);
    if (typeof toast === 'function') toast(`${bioLabel()}をオンにしました`);
    return true;
  } catch (e) {
    if (typeof toast === 'function') toast(`${bioLabel()}を登録できませんでした`);
    return false;
  }
}
function disableBio() {
  Lock.cfg = lockLoad();
  if (!Lock.cfg) return;
  delete Lock.cfg.credId;
  lockSave(Lock.cfg);
}

async function tryBioUnlock() {
  if (Lock.mode !== 'unlock' || !Lock.cfg || !Lock.cfg.credId || Lock.bioBusy) return;
  Lock.bioBusy = true;
  try {
    if (await bioVerify()) { clearFails(); unlockDone(); }
    else lockMsg('PINで開けます');
  } finally {
    Lock.bioBusy = false;
  }
}

function unlockDone() {
  Lock.locked = false;
  markActive();
  closeLockScreen(true);
}

function lockNow() {
  if (!lockLoad()) return;
  Lock.locked = true;
  try { sessionStorage.removeItem(LOCK_SESSION); } catch (e) { /* noop */ }
  if (typeof closeSheet === 'function') closeSheet();
  openLockScreen('unlock', null);
  // 戻ってきたときは Face ID をすぐ出す（使えなければ PIN）
  if (Lock.cfg && Lock.cfg.credId && !document.hidden) tryBioUnlock();
}

/* PINを忘れたとき */
function openForgotPanel() {
  const label = bioLabel();
  const hasBio = !!(Lock.cfg && Lock.cfg.credId);
  const p = document.getElementById('lk-panel');
  p.hidden = false;
  p.innerHTML = `
    <div class="lk-card">
      <div class="lk-card-t">PINを忘れたとき</div>
      <div class="lk-card-b">${hasBio ? `${label}で開いてから、設定の「ロック」でPINを変えられます。<br><br>` : ''}
        PINも${label}も使えないときは、この端末の記録を消して最初からやり直すしかありません。LINEトレーナーとつないでいれば、筋トレ・食事・体重はつなぎ直すと戻ります。</div>
      ${hasBio ? `<button type="button" class="btn primary big" id="lk-fg-bio">${label}で開く</button>` : ''}
      <details class="lk-reset">
        <summary>この端末の記録を消してやり直す</summary>
        <div class="lk-card-b">消すと元に戻せません。よければ下に「消去」と入力してください。</div>
        <input type="text" class="input" id="lk-reset-in" autocomplete="off" placeholder="消去">
        <button type="button" class="btn danger big" id="lk-reset-go" disabled>記録を消してやり直す</button>
      </details>
      <button type="button" class="btn plain big" id="lk-fg-back">戻る</button>
    </div>`;
  const back = () => { p.hidden = true; };
  p.querySelector('#lk-fg-back').addEventListener('click', back);
  const fb = p.querySelector('#lk-fg-bio');
  if (fb) fb.addEventListener('click', () => { back(); tryBioUnlock(); });
  const inp = p.querySelector('#lk-reset-in');
  const go = p.querySelector('#lk-reset-go');
  inp.addEventListener('input', () => { go.disabled = inp.value.trim() !== '消去'; });
  go.addEventListener('click', async () => {
    if (inp.value.trim() !== '消去') return;
    go.disabled = true;
    Object.keys(localStorage).filter(k => k.startsWith('kinmeshi')).forEach(k => localStorage.removeItem(k));
    try { sessionStorage.clear(); } catch (e) { /* noop */ }
    try { indexedDB.deleteDatabase('kinmeshi-photos'); } catch (e) { /* noop */ }
    location.reload();
  });
}

/* ---------- 入口：ロックを通ってから cb を呼ぶ ---------- */
function lockGate(cb) {
  Lock.cfg = lockLoad();
  watchLock();
  if (!Lock.cfg) {
    // はじめて：PINを決めるまで入れない
    Lock.locked = true;
    openLockScreen('setup', ok => { if (ok) cb(); });
    return;
  }
  if (sessionValid()) { Lock.locked = false; markActive(); cb(); return; }
  Lock.locked = true;
  openLockScreen('unlock', ok => { if (ok) cb(); });
  if (Lock.cfg.credId) tryBioUnlock();
}

/* ---------- 設定画面のロック欄 ---------- */
function lockSettingsHtml() {
  const c = lockLoad() || {};
  const label = bioLabel();
  return `
    <h2 class="section-title">ロック</h2>
    <section class="card list-card">
      <div class="list-row">
        <span class="list-label">${label}で開く</span>
        <label class="switch"><input type="checkbox" id="lk-st-bio" ${c.credId ? 'checked' : ''}><span></span></label>
      </div>
      <div class="list-row">
        <span class="list-label">自動でロック</span>
        <select class="list-select" id="lk-st-relock" aria-label="自動でロックするまでの時間">
          ${RELOCK_CHOICES.map(o => `<option value="${o.sec}" ${lockRelockSec() === o.sec ? 'selected' : ''}>${o.label}</option>`).join('')}
        </select>
      </div>
      <button type="button" class="list-row list-btn" id="lk-st-change"><span class="list-label">PINを変更</span><span class="list-chev">›</span></button>
      <button type="button" class="list-row list-btn" id="lk-st-now"><span class="list-label accent">今すぐロック</span></button>
    </section>
    <div class="list-foot">アプリを閉じたり別のアプリに切り替えて、この時間がたつとロックします。</div>`;
}
function wireLockSettings(el, rerender) {
  const bio = el.querySelector('#lk-st-bio');
  if (!bio) return;
  bioAvailable().then(ok => {
    if (!ok && !bio.checked) {
      bio.disabled = true;
      bio.closest('.list-row').classList.add('disabled');
    }
  });
  bio.addEventListener('change', async () => {
    if (bio.checked) {
      if (!(await enableBio())) bio.checked = false;
    } else {
      disableBio();
      if (typeof toast === 'function') toast(`${bioLabel()}をオフにしました`);
    }
  });
  el.querySelector('#lk-st-relock').addEventListener('change', e => {
    const c = lockLoad();
    if (!c) return;
    c.relock = Number(e.target.value);
    lockSave(c);
    markActive();
  });
  el.querySelector('#lk-st-change').addEventListener('click', () => openLockScreen('change', () => { if (rerender) rerender(); }));
  el.querySelector('#lk-st-now').addEventListener('click', lockNow);
}
