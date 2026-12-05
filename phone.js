// =============================================================
// Capture Light 手機拍照網頁（p5.js，雲端版）
//   QR code 網址：https://<你的網址>/?p=A&o=1
//     p = 觀測點、o = 裝置上的開口（見 config.js）
//   流程：介紹 → 同意 → 相機 → 按快門（同時記錄方向、仰角、縮放）
//        → 姿勢自評（可略過）→ 上傳到 Google 試算表＋雲端硬碟
//   ・直拿、橫拿都可以；鎖定直向時橫拿，照片也會自動轉正
//   ・兩指縮放或點 1× 2× 3×；畫面上看到的範圍＝存下來的照片
//   ・沒有網路時先存在手機，下次有網路時自動補傳
//   ・每掃一次 QR code 只能拍一張；拍完就結束（要再拍請重新掃描）
//   ・一打開網頁就通知側拍站「有人掃碼了」，側拍站才開始側拍
// =============================================================
const params = new URLSearchParams(location.search);
const POINT = (params.get('p') || 'A').slice(0, 20);
const OPENING = (params.get('o') || '').slice(0, 20);
const OPENING_INFO = (CONFIG.OPENINGS && CONFIG.OPENINGS[OPENING]) || null;
const TEST_MODE = !CONFIG.ENDPOINT || !/^https:\/\/script\.google\.com\//.test(CONFIG.ENDPOINT);
const SESSION = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
  : String(Date.now()) + Math.random().toString(16).slice(2);
const QUEUE_KEY = 'cl_upload_queue';
const DONE_KEY = 'cl_done_' + location.search;   // 這次掃碼（這個分頁）是否已經拍過
const ZOOM_PRESETS = [1, 2, 3];
const MAX_ZOOM = 5;

let videoEl = null;
let track = null;
let hwZoom = null;           // 鏡頭本身支援的光學／硬體縮放 {min, max}（Android 常有，iPhone 通常沒有）
let zoom = 1;                // 使用者看到的倍率
let lastHwApply = 0;
let camReady = false;
let busy = false;
let shots = 0;
let flashUntil = 0;
let pending = null;
let pinch = null;

// 方向感測的最新數值
const ori = { alpha: null, beta: null, gamma: null, absolute: false, compass: null, compassAcc: null, t: 0 };


// ---------------------------------------------------------------
// 中文／English
// ---------------------------------------------------------------
const LANG_KEY = 'cl_lang';
let LANG = 'zh';
const POINTS_EN = { A: 'Hobe Fishing Harbor' };                 // 觀測點英文名稱
const POSTURE_EN = { '站': 'Standing', '坐': 'Sitting', '蹲': 'Squatting' };   // 資料仍存中文
const I18N = {
  zh: {
    pageTitle: 'Capture Light｜觀測點',
    testNote: '測試模式：尚未設定上傳網址，照片不會被送出。',
    tag: 'CAPTURE LIGHT · 淡江建築 大四設計',
    title: '你會把鏡頭<br>對準哪裡？',
    youAreAt: '你現在在',
    introText: '<p>這個裝置可以<strong>旋轉</strong>，邀請你和它互動一下：</p><ol><li>靠近裝置，<strong>站著、坐下或蹲低</strong>都可以。</li><li>轉動裝置，透過開口拍下<strong>你最想拍的一個畫面</strong>。</li></ol><p>當然，如果你想直接拍也可以。</p><p>每次掃描只能拍一張。</p><p class="small">📹 旁邊設有攝影機，掃描後會錄下你和裝置互動、拍照的過程。</p>',
    portraitTip: '請直拿手機拍攝',
    start: '開始',
    beforeTag: '開始之前',
    recordsTitle: '這次拍攝會記錄',
    rec1: '你拍下的照片',
    rec2: '按下快門時手機朝向的方向與仰角',
    rec3: '<strong>側面錄影</strong>：旁邊的攝影機會從你掃描 QR code 開始錄影，直到你按下快門，並用程式辨識身體骨架，分析你和裝置互動、拍照的姿勢與身高',
    privacy: '資料只用於這個設計課程的研究，不會記錄你的姓名、聯絡方式或所在位置；錄影只用於研究分析，不會公開。你可以隨時關閉網頁停止參與。',
    agree: '我同意錄影，打開相機',
    decline: '先不要',
    permNote: '接下來手機會詢問「相機」與「動作與方向」的權限，請都按允許。',
    rotate: '請把手機轉成直的<br>再拍攝',
    askTitle: '剛剛拍照時，你是…',
    skip: '略過',
    resultTag: '測試模式・這筆資料沒有上傳',
    resultTitle: '會送出的內容',
    done: '完成',
    doneTitle: '已記錄，謝謝你！',
    doneNote: '你拍下的畫面已經收到了。',
    doneSmall: '每次掃描只能拍一張。如果想再拍一次，請重新掃描 QR code。',
    followText: '如果想知道這個設計後來的樣子，可以留下 Email，完成後寄給你。<br>不留也完全沒關係。',
    followPh: '你的 Email（選填）',
    followBtn: '完成後寄給我',
    followNo: '不用了，謝謝',
    followPrivacy: 'Email 只用來寄送這個設計的後續成果，不會公開，也不會和你拍的照片放在一起。',
    followThanks: '收到了，謝謝！設計完成後會寄給你。',
    followEmpty: '請輸入 Email',
    followBad: '這個 Email 格式好像不太對，再確認一下',
    followFail: '傳送失敗，請稍後再試一次',
    followSkipped: '好的，謝謝你的參與！',
    offlineNote: '網路不穩，照片已先存在手機裡，下次打開這個網頁時會自動補傳。',
    uploading: '上傳中…',
    noMotion: '沒有方向權限：仍可拍照，但不會記錄方向',
    camError: '打不開相機：請確認網址是 https 開頭，並允許相機權限。',
    pointPrefix: '觀測點',
    heading: '方向',
    elevation: '仰角',
  },
  en: {
    pageTitle: 'Capture Light | Viewpoint',
    testNote: 'Test mode: no upload address is set, so photos will not be sent.',
    tag: 'CAPTURE LIGHT · TKU ARCHITECTURE · DESIGN STUDIO',
    title: 'Where would you<br>point your camera?',
    youAreAt: 'You are at',
    introText: '<p>This installation can <strong>rotate</strong>. Feel free to interact with it:</p><ol><li>Come close. You can <strong>stand, sit or crouch</strong>.</li><li>Turn it, and through the opening take <strong>the one photo you most want to take</strong>.</li></ol><p>Of course, you can also just take the photo directly.</p><p>One photo per scan.</p><p class="small">📹 A camera nearby records how you interact with the installation and take your photo after you scan.</p>',
    portraitTip: 'Please hold your phone upright',
    start: 'Start',
    beforeTag: 'BEFORE YOU START',
    recordsTitle: 'This session records',
    rec1: 'The photo you take',
    rec2: 'The direction and tilt of your phone when you press the shutter',
    rec3: '<strong>Side-view video</strong>: a camera nearby records from when you scan the QR code until you take the photo. Software then detects your body skeleton to study how you interact with the installation, your posture and height',
    privacy: 'The data is used only for research in this design course. We do not record your name, contact details or location, and the video is used only for research analysis and will not be published. You can close this page at any time to stop.',
    agree: 'I agree to be recorded — open the camera',
    decline: 'Not now',
    permNote: 'Your phone will ask for access to the “Camera” and “Motion & Orientation”. Please allow both.',
    rotate: 'Please turn your phone upright<br>to take the photo',
    askTitle: 'When you took the photo, you were…',
    skip: 'Skip',
    resultTag: 'TEST MODE · THIS RECORD WAS NOT UPLOADED',
    resultTitle: 'Data that would be sent',
    done: 'Done',
    doneTitle: 'Recorded — thank you!',
    doneNote: 'We have received your photo.',
    doneSmall: 'One photo per scan. To take another one, please scan the QR code again.',
    followText: 'If you would like to see how this design turns out, you can leave your email and we will send it to you when it is finished.<br>It is completely fine to skip this.',
    followPh: 'Your email (optional)',
    followBtn: 'Send it to me',
    followNo: 'No thanks',
    followPrivacy: 'Your email is used only to send the outcome of this design. It will not be published or stored with your photo.',
    followThanks: 'Got it — thank you! We will email you when the design is finished.',
    followEmpty: 'Please enter your email',
    followBad: 'This email does not look right. Please check it.',
    followFail: 'Could not send. Please try again later.',
    followSkipped: 'Okay — thank you for taking part!',
    offlineNote: 'The connection is unstable. Your photo is saved on your phone and will upload automatically the next time you open this page.',
    uploading: 'Uploading…',
    noMotion: 'No motion access: you can still take a photo, but the direction will not be recorded',
    camError: 'Cannot open the camera. Make sure the address starts with https and allow camera access.',
    pointPrefix: 'Viewpoint',
    heading: 'Heading',
    elevation: 'Tilt',
  },
};
function t(k) { return (I18N[LANG] && I18N[LANG][k]) || I18N.zh[k] || k; }
function pointName() {
  if (LANG === 'en') return POINTS_EN[POINT] || `${t('pointPrefix')} ${POINT}`;
  return (CONFIG.POINTS && CONFIG.POINTS[POINT]) || `${t('pointPrefix')} ${POINT}`;
}
function setLang(l, save = true) {
  LANG = l === 'en' ? 'en' : 'zh';
  if (save) try { sessionStorage.setItem(LANG_KEY, LANG); } catch (e) {}
  document.documentElement.lang = LANG === 'en' ? 'en' : 'zh-Hant';
  document.title = t('pageTitle');
  for (const el of document.querySelectorAll('[data-i18n]')) el.innerHTML = t(el.dataset.i18n);
  for (const el of document.querySelectorAll('[data-i18n-ph]')) el.placeholder = t(el.dataset.i18nPh);
  document.getElementById('pointLabel').textContent = pointName();
  for (const b of document.querySelectorAll('#choices button')) {
    b.textContent = LANG === 'en' ? (POSTURE_EN[b.dataset.value] || b.dataset.value) : b.dataset.value;
  }
}

// ---------------------------------------------------------------
// LINE／IG／FB 等 App 內建瀏覽器常常不能用網頁相機
// LINE 可以加上 openExternalBrowser=1 直接跳到手機預設瀏覽器；其他 App 顯示提示
const UA = navigator.userAgent || '';
const IN_APP = /\bLine\/|Instagram|FBAN|FBAV|FB_IAB|MicroMessenger|Messenger|Barcelona|Threads|KAKAOTALK|TikTok|musical_ly/i.test(UA);
if (/\bLine\//i.test(UA) && !/openExternalBrowser=1/.test(location.search)) {
  location.replace(location.href + (location.search ? '&' : '?') + 'openExternalBrowser=1');
}

// ---------------------------------------------------------------
function setup() {
  const c = createCanvas(windowWidth, windowHeight);
  c.parent('cameraView');
  pixelDensity(1);
  noLoop();

  document.getElementById('pointLabel').textContent = pointName();
  // 介紹頁只顯示觀測點名稱，不顯示開口標籤（開口仍會記錄在資料裡）
  document.getElementById('openingLabel').style.display = 'none';
  if (TEST_MODE) document.getElementById('testNote').style.display = 'block';
  if (IN_APP) document.getElementById('inappNote').style.display = 'block';
  if (!CONFIG.PORTRAIT_ONLY) document.getElementById('portraitTip').style.display = 'none';

  // 姿勢選項
  const box = document.getElementById('choices');
  for (const label of CONFIG.POSTURES) {
    const b = document.createElement('button');
    b.textContent = label;
    b.dataset.value = label;
    b.addEventListener('click', () => finishShot(label));
    box.appendChild(b);
  }

  // 縮放按鈕
  const zb = document.getElementById('zoom');
  for (const z of ZOOM_PRESETS) {
    const b = document.createElement('button');
    b.dataset.z = z;
    b.addEventListener('click', () => setZoom(z));
    zb.appendChild(b);
  }
  updateZoomButtons();

  // 兩指縮放
  c.elt.addEventListener('touchstart', onTouchStart, { passive: false });
  c.elt.addEventListener('touchmove', onTouchMove, { passive: false });
  c.elt.addEventListener('touchend', () => { pinch = null; });

  // 用原生 click：iPhone 只在 click 裡允許要求權限
  document.getElementById('btnStart').addEventListener('click', () => show('consent'));
  document.getElementById('btnFollow').addEventListener('click', sendFollowup);
  document.getElementById('btnNoFollow').addEventListener('click', () => {
    try { sessionStorage.setItem('cl_follow_sent', 'skip'); } catch (e) {}
    followSent(true);
  });
  try { const fs = sessionStorage.getItem('cl_follow_sent'); if (fs) followSent(fs === 'skip'); } catch (e) {}
  document.getElementById('btnZh').addEventListener('click', () => { setLang('zh'); show('intro'); });
  document.getElementById('btnEn').addEventListener('click', () => { setLang('en'); show('intro'); });
  setLang('zh', false);   // 先填入預設文字
  try { if (sessionStorage.getItem(LANG_KEY)) setLang(sessionStorage.getItem(LANG_KEY)); } catch (e) {}
  // 按「先不要」：通知側拍站停止錄影（這段影片會直接丟掉）
  document.getElementById('btnDecline').addEventListener('click', () => {
    if (!TEST_MODE) {
      fetch(CONFIG.ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, keepalive: true,
        body: JSON.stringify({ type: 'scanCancel', session: SESSION }),
      }).catch(() => {});
    }
    show('intro');
  });
  document.getElementById('btnAgree').addEventListener('click', startCamera);
  document.getElementById('shutter').addEventListener('click', takePhoto);
  document.getElementById('btnSkip').addEventListener('click', () => finishShot(null));
  document.getElementById('btnBack').addEventListener('click', () => showDone(true, document.getElementById('resultImg').src));

  flushQueue();
  window.addEventListener('online', flushQueue);

  // 同一次掃碼已經拍過（例如重新整理）→ 直接顯示結束畫面
  let done = false;
  // 3 分鐘內重新整理仍算同一次；有些手機重新掃碼會沿用同一個分頁，所以不永久鎖住
  try { done = Date.now() - Number(sessionStorage.getItem(DONE_KEY) || 0) < 3 * 60 * 1000; } catch (e) {}
  if (done) { showDone(false); return; }
  pingScan();
}

// 想知道後續：留下 Email（選填，另存一個工作表）
function followSent(skipped) {
  document.getElementById('follow').style.display = 'none';
  const d = document.getElementById('followDone');
  d.innerHTML = t(skipped ? 'followSkipped' : 'followThanks');
  d.style.display = 'block';
}
async function sendFollowup() {
  const v = document.getElementById('followInput').value.trim();
  if (!v) { toast(t('followEmpty')); return; }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { toast(t('followBad'), 2400); return; }
  const btn = document.getElementById('btnFollow');
  btn.disabled = true;
  let ok = TEST_MODE;
  if (!TEST_MODE) {
    try {
      const r = await fetch(CONFIG.ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ type: 'followup', email: v, lang: LANG, point: POINT }),
      });
      ok = (await r.json()).ok === true;
    } catch (e) { ok = false; }
  }
  btn.disabled = false;
  if (ok) { try { sessionStorage.setItem('cl_follow_sent', '1'); } catch (e) {} followSent(); }
  else toast(t('followFail'), 2600);
}

// 通知側拍站：有人掃了 QR code
function pingScan() {
  if (TEST_MODE) return;
  fetch(CONFIG.ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ type: 'scan', session: SESSION, point: POINT, opening: OPENING, clientTime: new Date().toISOString() }),
    keepalive: true,
  }).catch(() => {});
}

// 拍完一張就結束：關掉相機、顯示感謝畫面
function stopCamera() {
  camReady = false;
  try { if (videoEl && videoEl.srcObject) videoEl.srcObject.getTracks().forEach((t) => t.stop()); } catch (e) {}
}
function showDone(withThumb, thumb, note) {
  stopCamera();
  try { if (withThumb) sessionStorage.setItem(DONE_KEY, String(Date.now())); } catch (e) {}
  if (withThumb && thumb) { const im = document.getElementById('doneThumb'); im.src = thumb; im.style.display = 'block'; }
  if (note) document.getElementById('doneNote').textContent = note;
  document.getElementById('result').classList.remove('on');
  document.getElementById('ask').classList.remove('on');
  show('done');
  noLoop();
}

function windowResized() { resizeCanvas(windowWidth, windowHeight); }

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.classList.toggle('on', s.id === id);
}

function toast(msg, ms = 1800) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.style.display = 'none'; }, ms);
}

// ---------------------------------------------------------------
// 權限：方向感測 + 相機
// ---------------------------------------------------------------
async function startCamera() {
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' &&
        typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') toast(t('noMotion'), 2600);
    }
  } catch (e) { console.warn(e); }

  if ('ondeviceorientationabsolute' in window) {
    window.addEventListener('deviceorientationabsolute', (e) => onOrientation(e, true));
  }
  window.addEventListener('deviceorientation', (e) => onOrientation(e, !!e.absolute));

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
    });
    track = stream.getVideoTracks()[0];
    try {
      const cap = track.getCapabilities ? track.getCapabilities() : {};
      if (cap.zoom && cap.zoom.max > cap.zoom.min) hwZoom = { min: cap.zoom.min, max: cap.zoom.max };
    } catch (e) { /* 不支援 */ }

    videoEl = document.createElement('video');
    videoEl.setAttribute('playsinline', '');
    videoEl.muted = true;
    videoEl.srcObject = stream;
    await videoEl.play();
    camReady = true;
    show('camera');
    resizeCanvas(windowWidth, windowHeight);
    loop();
  } catch (e) {
    console.error(e);
    alert(t('camError') + '\n\n' + e.message);
  }
}

function onOrientation(e, isAbsolute) {
  if (e.beta == null) return;
  if (ori.absolute && !isAbsolute && e.webkitCompassHeading == null) return;
  ori.alpha = e.alpha;
  ori.beta = e.beta;
  ori.gamma = e.gamma;
  ori.absolute = isAbsolute;
  if (e.webkitCompassHeading != null) {
    ori.compass = e.webkitCompassHeading;
    ori.compassAcc = e.webkitCompassAccuracy;
  }
  ori.t = Date.now();
}

function screenAngle() {
  const a = (screen.orientation && typeof screen.orientation.angle === 'number')
    ? screen.orientation.angle : (window.orientation || 0);
  return ((a % 360) + 360) % 360;
}

// ---------------------------------------------------------------
// 後鏡頭朝向
//   heading   ：水平方向，北 = 0°、東 = 90°（順時針）
//   elevation ：仰角，水平 = 0°、往上為正、往下為負
//   roll      ：畫面相對水平線的傾斜（右邊抬高為正），直拿、橫拿都適用
//   holdAngle ：手機實際被拿成直的（0）或橫的（±90），用來把照片轉正
// ---------------------------------------------------------------
function cameraDirection() {
  const { alpha, beta, gamma, absolute, compass } = ori;
  const out = {
    heading: null, elevation: null, roll: null, holdAngle: 0, source: 'none',
    alpha, beta, gamma, absolute, compass, compassAccuracy: ori.compassAcc,
    screenAngle: screenAngle(),
    sensorAgeMs: ori.t ? Date.now() - ori.t : null,
  };
  if (beta == null || gamma == null) return out;

  const d = Math.PI / 180;
  const b = beta * d, g = gamma * d;
  const cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);

  // 仰角：後鏡頭（手機 -Z 軸）與水平面的夾角
  out.elevation = Math.asin(Math.max(-1, Math.min(1, -cB * cG))) / d;

  // 手機 X 軸（右）、Y 軸（上）在世界「向上」方向的分量
  const xUp = -cB * sG, yUp = sB;
  // 相對「螢幕」的傾斜：考慮網頁目前是直向還是橫向顯示
  const t = out.screenAngle * d;
  const upAlongScreenUp = Math.sin(t) * xUp + Math.cos(t) * yUp;
  const upAlongScreenRight = Math.cos(t) * xUp - Math.sin(t) * yUp;
  out.roll = Math.atan2(upAlongScreenRight, upAlongScreenUp) / d;
  // 螢幕鎖定直向但手機橫拿時 → 照片要轉 ±90°
  if (Math.abs(out.elevation) < 65) {
    if (out.roll > 50 && out.roll < 130) out.holdAngle = 90;
    else if (out.roll < -50 && out.roll > -130) out.holdAngle = -90;
  }

  if (compass != null) {
    out.heading = compass;                 // iPhone：系統指南針
    out.source = 'ios-compass';
  } else if (absolute && alpha != null) {
    const a = alpha * d;
    const vE = -(Math.cos(a) * sG + Math.sin(a) * sB * cG);
    const vN = -(Math.sin(a) * sG - Math.cos(a) * sB * cG);
    out.heading = (Math.atan2(vE, vN) / d + 360) % 360;
    out.source = 'android-absolute';
  } else {
    out.source = 'relative-only';
  }
  return out;
}

// ---------------------------------------------------------------
// 縮放
// ---------------------------------------------------------------
function setZoom(z) {
  zoom = Math.max(1, Math.min(MAX_ZOOM, z));
  updateZoomButtons();
  applyHwZoom();
}

// 和 iPhone 相機一樣：目前所在的那一顆顯示實際倍率（例如 2.4×），並變黃
function updateZoomButtons() {
  let active = ZOOM_PRESETS[0];
  for (const z of ZOOM_PRESETS) if (zoom >= z - 0.05) active = z;
  for (const b of document.querySelectorAll('#zoom button')) {
    const z = Number(b.dataset.z);
    const on = z === active;
    b.classList.toggle('on', on);
    const v = Math.round(zoom * 10) / 10;
    b.textContent = on ? `${v % 1 ? v.toFixed(1) : v}×` : `${z}×`;
  }
}

// 鏡頭支援硬體縮放時用硬體縮放（畫質較好），否則用裁切
function hwFactor() {
  if (!hwZoom) return 1;
  return Math.max(hwZoom.min, Math.min(hwZoom.max, zoom));
}
function digitalFactor() { return zoom / hwFactor(); }

function applyHwZoom() {
  if (!hwZoom || !track) return;
  const now = Date.now();
  if (now - lastHwApply < 80) return;
  lastHwApply = now;
  track.applyConstraints({ advanced: [{ zoom: hwFactor() }] }).catch(() => { hwZoom = null; });
}

function onTouchStart(e) {
  if (e.touches.length === 2) {
    e.preventDefault();
    pinch = { d0: touchDist(e.touches), z0: zoom };
  }
}
function onTouchMove(e) {
  if (pinch && e.touches.length === 2) {
    e.preventDefault();
    setZoom(pinch.z0 * touchDist(e.touches) / pinch.d0);
  }
}
function touchDist(t) {
  return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
}

// ---------------------------------------------------------------
// 畫面：預覽範圍 = 存下來的照片範圍
// ---------------------------------------------------------------
function previewArea() {
  const bar = document.getElementById('bar').getBoundingClientRect();
  if (bar.left > 0) return { x: 0, y: 0, w: bar.left, h: height };     // 橫向：快門在右
  return { x: 0, y: 0, w: width, h: bar.top };                         // 直向：快門在下
}

// 影像中要保留的範圍：正方形時取中間最大的正方形，數位縮放時再往中間裁
function sourceRect() {
  const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
  const f = digitalFactor();
  const baseW = CONFIG.SQUARE ? Math.min(vw, vh) : vw;
  const baseH = CONFIG.SQUARE ? Math.min(vw, vh) : vh;
  const sw = baseW / f, sh = baseH / f;
  return { sx: (vw - sw) / 2, sy: (vh - sh) / 2, sw, sh };
}

// 手機是否被橫拿：網頁轉成橫向，或螢幕鎖定直向但感測到橫拿
function isHeldLandscape(dir) {
  const a = screenAngle();
  return a === 90 || a === 270 || (dir && dir.holdAngle !== 0);
}

function updateRotateHint(dir) {
  const block = !!CONFIG.PORTRAIT_ONLY && isHeldLandscape(dir);
  document.getElementById('rotateHint').classList.toggle('on', block);
  document.getElementById('shutter').disabled = block;
  return block;
}

function draw() {
  background(0);
  if (!camReady || !videoEl.videoWidth) return;
  updateRotateHint(cameraDirection());

  const area = previewArea();
  const src = sourceRect();
  const s = Math.min(area.w / src.sw, area.h / src.sh);
  const dw = src.sw * s, dh = src.sh * s;
  const dx = area.x + (area.w - dw) / 2, dy = area.y + (area.h - dh) / 2;
  drawingContext.drawImage(videoEl, src.sx, src.sy, src.sw, src.sh, dx, dy, dw, dh);

  // 水平參考線（對齊時變黃）
  const dir = cameraDirection();
  if (dir.roll != null && Math.abs(dir.elevation) < 65) {
    const r = dir.holdAngle ? dir.roll - dir.holdAngle : dir.roll;
    push();
    translate(dx + dw / 2, dy + dh / 2);
    rotate(radians(r));
    const level = Math.abs(r) < 1.5;
    stroke(level ? color(255, 214, 10) : color(255, 255, 255, 150));
    strokeWeight(level ? 2.5 : 1.5);
    line(-70, 0, -20, 0);
    line(20, 0, 70, 0);
    pop();
  }

  if (millis() < flashUntil) {
    noStroke();
    fill(255, 255, 255, map(flashUntil - millis(), 0, 250, 0, 200));
    rect(dx, dy, dw, dh);
  }

  const h = dir.heading == null ? '—' : `${dir.heading.toFixed(0)}°`;
  const e = dir.elevation == null ? '—' : `${dir.elevation >= 0 ? '+' : ''}${dir.elevation.toFixed(0)}°`;
  document.getElementById('hud').textContent = `${pointName()}　${t('heading')} ${h}　${t('elevation')} ${e}`;
}

// ---------------------------------------------------------------
// 拍照：保存「按下那一瞬間」看到的畫面與方向
// ---------------------------------------------------------------
function takePhoto() {
  if (busy || !camReady || shots > 0) return;
  if (updateRotateHint(cameraDirection())) return;     // 只允許直拿時，橫拿不能拍
  busy = true;
  flashUntil = millis() + 250;

  const src = sourceRect();
  const dir = cameraDirection();
  const k = Math.min(1, CONFIG.MAX_SIDE / Math.max(src.sw, src.sh));
  const w = Math.round(src.sw * k), h = Math.round(src.sh * k);

  // 螢幕鎖定直向但手機橫拿 → 轉正
  const rot = dir.holdAngle;          // 0 / 90 / -90
  const cv = document.createElement('canvas');
  cv.width = rot ? h : w;
  cv.height = rot ? w : h;
  const ctx = cv.getContext('2d');
  ctx.translate(cv.width / 2, cv.height / 2);
  ctx.rotate(-rot * Math.PI / 180);
  ctx.drawImage(videoEl, src.sx, src.sy, src.sw, src.sh, -w / 2, -h / 2, w, h);

  const now = new Date();
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);   // 20261129130512（UTC）
  pending = {
    id: `${POINT}${OPENING ? '-' + OPENING : ''}-${stamp}-${Math.random().toString(36).slice(2, 6)}`,
    clientTime: now.toISOString(),
    point: POINT,
    pointName: (CONFIG.POINTS && CONFIG.POINTS[POINT]) || '',
    opening: OPENING,
    openingLabel: OPENING_INFO ? OPENING_INFO.label : '',
    openingHeightCm: OPENING_INFO ? OPENING_INFO.heightCm : null,
    session: SESSION,
    shot: shots + 1,
    orientation: dir,
    zoom: +zoom.toFixed(2),
    zoomMode: hwZoom ? (digitalFactor() > 1.01 ? 'hardware+crop' : 'hardware') : (zoom > 1.01 ? 'crop' : 'none'),
    photoOrientation: cv.width === cv.height ? 'square' : (cv.width > cv.height ? 'landscape' : 'portrait'),
    photoRotated: rot,
    screen: {
      w: window.innerWidth, h: window.innerHeight, angle: screenAngle(),
      videoW: videoEl.videoWidth, videoH: videoEl.videoHeight,
      lang: LANG,
    },
    lang: LANG,
    userAgent: navigator.userAgent,
    width: cv.width,
    height: cv.height,
    image: cv.toDataURL('image/jpeg', CONFIG.JPEG_QUALITY),
  };

  // 按下快門的瞬間就通知側拍站（照片要等選完姿勢才上傳，會晚幾秒）
  if (!TEST_MODE) {
    fetch(CONFIG.ENDPOINT, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, keepalive: true,
      body: JSON.stringify({ type: 'shutter', id: pending.id, session: SESSION, clientTime: pending.clientTime }),
    }).catch(() => {});
  }

  if (CONFIG.ASK_POSTURE) {
    document.getElementById('toast').style.display = 'none';
    document.getElementById('askThumb').src = pending.image;
    document.getElementById('ask').classList.add('on');
  } else {
    finishShot(null);
  }
}

// ---------------------------------------------------------------
// 自評完成 → 上傳
// ---------------------------------------------------------------
async function finishShot(posture) {
  document.getElementById('ask').classList.remove('on');
  if (!pending) { busy = false; return; }
  const rec = pending;
  pending = null;
  rec.posture = posture;
  shots++;
  stopCamera();

  if (TEST_MODE) {
    const preview = { ...rec, image: `(JPEG ${Math.round(rec.image.length * 0.75 / 1024)} KB)` };
    document.getElementById('resultImg').src = rec.image;
    document.getElementById('resultJson').textContent = JSON.stringify(preview, null, 2);
    document.getElementById('result').classList.add('on');
    busy = false;
    return;
  }

  toast(t('uploading'), 15000);
  const ok = await upload(rec);
  document.getElementById('toast').style.display = 'none';
  if (ok) {
    flushQueue();
    showDone(true, rec.image);
  } else {
    enqueue(rec);
    showDone(true, rec.image, t('offlineNote'));
  }
  busy = false;
}

async function upload(rec) {
  try {
    const r = await fetch(CONFIG.ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(rec),
    });
    if (!r.ok) return false;
    const j = await r.json().catch(() => ({}));
    return j.ok === true;
  } catch (e) {
    console.warn('upload failed', e);
    return false;
  }
}

// ---------------------------------------------------------------
// 斷線暫存：最多存 4 筆在手機裡
// ---------------------------------------------------------------
function readQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch (e) { return []; }
}
function writeQueue(q) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); return true; } catch (e) { return false; }
}
function enqueue(rec) {
  const q = readQueue();
  q.push(rec);
  while (q.length > 4) q.shift();
  while (q.length && !writeQueue(q)) q.shift();
}
let flushing = false;
async function flushQueue() {
  if (TEST_MODE || flushing) return;
  flushing = true;
  const q = readQueue();
  while (q.length) {
    if (!(await upload(q[0]))) break;
    q.shift();
    writeQueue(q);
  }
  flushing = false;
}
