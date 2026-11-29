// =============================================================
// Capture Light 手機拍照網頁（p5.js，雲端版）
//   QR code 網址：https://<你的網址>/?p=A&o=1
//     p = 觀測點、o = 裝置上的開口（見 config.js）
//   流程：介紹 → 同意 → 相機 → 按快門（同時記錄方向、仰角）
//        → 姿勢自評（可略過）→ 上傳到 Google 試算表＋雲端硬碟
//   沒有網路時：先存在手機裡，下次有網路或再拍一張時自動補傳
// =============================================================
const params = new URLSearchParams(location.search);
const POINT = (params.get('p') || 'A').slice(0, 20);
const OPENING = (params.get('o') || '').slice(0, 20);
const OPENING_INFO = (CONFIG.OPENINGS && CONFIG.OPENINGS[OPENING]) || null;
const TEST_MODE = !CONFIG.ENDPOINT || !/^https:\/\/script\.google\.com\//.test(CONFIG.ENDPOINT);
const SESSION = (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
  : String(Date.now()) + Math.random().toString(16).slice(2);
const QUEUE_KEY = 'cl_upload_queue';

let videoEl = null;
let camReady = false;
let busy = false;
let shots = 0;
let flashUntil = 0;
let pending = null;            // 已按快門、等待姿勢自評的那一筆

// 方向感測的最新數值
const ori = { alpha: null, beta: null, gamma: null, absolute: false, compass: null, compassAcc: null, t: 0 };

// ---------------------------------------------------------------
function setup() {
  const c = createCanvas(windowWidth, windowHeight);
  c.parent('cameraView');
  pixelDensity(1);
  noLoop();

  document.getElementById('pointLabel').textContent = (CONFIG.POINTS && CONFIG.POINTS[POINT]) || `觀測點 ${POINT}`;
  const ol = document.getElementById('openingLabel');
  if (OPENING_INFO) ol.textContent = OPENING_INFO.label; else ol.style.display = 'none';
  if (TEST_MODE) document.getElementById('testNote').style.display = 'block';

  // 姿勢選項
  const box = document.getElementById('choices');
  for (const label of CONFIG.POSTURES) {
    const b = document.createElement('button');
    b.textContent = label;
    b.addEventListener('click', () => finishShot(label));
    box.appendChild(b);
  }

  // 用原生 click：iPhone 只在 click 裡允許要求權限
  document.getElementById('btnStart').addEventListener('click', () => show('consent'));
  document.getElementById('btnDecline').addEventListener('click', () => show('intro'));
  document.getElementById('btnAgree').addEventListener('click', startCamera);
  document.getElementById('shutter').addEventListener('click', takePhoto);
  document.getElementById('btnSkip').addEventListener('click', () => finishShot(null));
  document.getElementById('btnBack').addEventListener('click', () => document.getElementById('result').classList.remove('on'));

  flushQueue();
  window.addEventListener('online', flushQueue);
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
  // 1. 方向權限（iPhone 必須由使用者點擊觸發）
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' &&
        typeof DeviceOrientationEvent.requestPermission === 'function') {
      const r = await DeviceOrientationEvent.requestPermission();
      if (r !== 'granted') toast('沒有方向權限：仍可拍照，但不會記錄方向', 2600);
    }
  } catch (e) { console.warn(e); }

  // Android：deviceorientationabsolute 以北為準；iPhone：webkitCompassHeading
  if ('ondeviceorientationabsolute' in window) {
    window.addEventListener('deviceorientationabsolute', (e) => onOrientation(e, true));
  }
  window.addEventListener('deviceorientation', (e) => onOrientation(e, !!e.absolute));

  // 2. 相機（後鏡頭）
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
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
    alert('打不開相機：請確認網址是 https 開頭，並允許相機權限。\n\n' + e.message);
  }
}

function onOrientation(e, isAbsolute) {
  if (e.beta == null) return;
  if (ori.absolute && !isAbsolute && e.webkitCompassHeading == null) return;   // 不讓相對值蓋掉絕對值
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

// ---------------------------------------------------------------
// 後鏡頭朝向
//   heading   ：水平方向，北 = 0°、東 = 90°（順時針）
//   elevation ：仰角，水平 = 0°、往上為正、往下為負
//   roll      ：手機左右傾斜（原始 gamma）
// ---------------------------------------------------------------
function cameraDirection() {
  const { alpha, beta, gamma, absolute, compass } = ori;
  const out = {
    heading: null, elevation: null, roll: null, source: 'none',
    alpha, beta, gamma, absolute, compass, compassAccuracy: ori.compassAcc,
    sensorAgeMs: ori.t ? Date.now() - ori.t : null,
  };
  if (beta == null || gamma == null) return out;

  const d = Math.PI / 180;
  const b = beta * d, g = gamma * d;
  // 後鏡頭方向 = 手機 -Z 軸在世界座標（東、北、上）中的方向
  out.elevation = Math.asin(Math.max(-1, Math.min(1, -Math.cos(b) * Math.cos(g)))) / d;
  out.roll = gamma;

  if (compass != null) {
    out.heading = compass;                 // iPhone：系統已做傾斜補償的指南針
    out.source = 'ios-compass';
  } else if (absolute && alpha != null) {
    const a = alpha * d;
    const vE = -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g));
    const vN = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.sin(b) * Math.cos(g));
    out.heading = (Math.atan2(vE, vN) / d + 360) % 360;
    out.source = 'android-absolute';
  } else {
    out.source = 'relative-only';          // 只有相對角度，無法對到北方
  }
  return out;
}

// ---------------------------------------------------------------
// 畫面
// ---------------------------------------------------------------
function draw() {
  background(0);
  if (!camReady || !videoEl.videoWidth) return;

  const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
  const s = Math.max(width / vw, height / vh);
  const dw = vw * s, dh = vh * s;
  drawingContext.drawImage(videoEl, (width - dw) / 2, (height - dh) / 2, dw, dh);

  // 水平參考線
  const dir = cameraDirection();
  if (dir.roll != null) {
    push();
    translate(width / 2, height / 2 - 40);
    rotate(radians(-dir.roll));
    stroke(255, 255, 255, 120);
    strokeWeight(1.5);
    line(-60, 0, -18, 0);
    line(18, 0, 60, 0);
    pop();
  }

  if (millis() < flashUntil) {
    noStroke();
    fill(255, 255, 255, map(flashUntil - millis(), 0, 250, 0, 200));
    rect(0, 0, width, height);
  }

  const h = dir.heading == null ? '—' : `${dir.heading.toFixed(0)}°`;
  const e = dir.elevation == null ? '—' : `${dir.elevation >= 0 ? '+' : ''}${dir.elevation.toFixed(0)}°`;
  const where = OPENING_INFO ? `${POINT}・${OPENING_INFO.label}` : `觀測點 ${POINT}`;
  document.getElementById('hud').textContent = `${where}　方向 ${h}　仰角 ${e}`;
}

// ---------------------------------------------------------------
// 拍照：先把「按下那一瞬間」的畫面與方向存起來
// ---------------------------------------------------------------
function takePhoto() {
  if (busy || !camReady) return;
  busy = true;
  flashUntil = millis() + 250;

  const vw = videoEl.videoWidth, vh = videoEl.videoHeight;
  const k = Math.min(1, CONFIG.MAX_SIDE / Math.max(vw, vh));
  const cv = document.createElement('canvas');
  cv.width = Math.round(vw * k);
  cv.height = Math.round(vh * k);
  cv.getContext('2d').drawImage(videoEl, 0, 0, cv.width, cv.height);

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
    orientation: cameraDirection(),
    screen: {
      w: window.innerWidth, h: window.innerHeight,
      angle: (screen.orientation && screen.orientation.angle) || window.orientation || 0,
      videoW: vw, videoH: vh,
    },
    userAgent: navigator.userAgent,
    width: cv.width,
    height: cv.height,
    image: cv.toDataURL('image/jpeg', CONFIG.JPEG_QUALITY),
  };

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
  document.getElementById('count').textContent = `已拍 ${shots} 張`;

  if (TEST_MODE) {
    const preview = { ...rec, image: `(JPEG ${Math.round(rec.image.length * 0.75 / 1024)} KB)` };
    document.getElementById('resultImg').src = rec.image;
    document.getElementById('resultJson').textContent = JSON.stringify(preview, null, 2);
    document.getElementById('result').classList.add('on');
    busy = false;
    return;
  }

  toast('上傳中…', 10000);
  const ok = await upload(rec);
  if (ok) {
    toast('已記錄，謝謝！可以再拍一張');
    flushQueue();
  } else {
    enqueue(rec);
    toast('網路不穩，已先存在手機，稍後會自動補傳', 3000);
  }
  busy = false;
}

async function upload(rec) {
  try {
    // text/plain：Google Apps Script 不需要額外的跨網域設定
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
  while (q.length && !writeQueue(q)) q.shift();   // 空間不夠就丟最舊的
}
let flushing = false;
async function flushQueue() {
  if (TEST_MODE || flushing) return;
  flushing = true;
  let q = readQueue();
  while (q.length) {
    if (!(await upload(q[0]))) break;
    q.shift();
    writeQueue(q);
  }
  flushing = false;
}
