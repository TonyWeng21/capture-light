// Capture Light 側拍站
// 電腦 + USB 攝影機：一直把最近 60 秒的畫面存在記憶體裡。
// 每 3 秒問 Google 試算表有沒有新的手機拍照紀錄；有的話，
// 挑出「手機按下快門那一刻」最接近的畫面，上傳並寫回同一列。

const BUFFER_SEC = 60;        // 記憶體保留幾秒的畫面
const FPS = 4;                // 每秒存幾張
const FRAME_WIDTH = 1280;     // 存下來的畫面寬度
const POLL_MS = 3000;         // 多久檢查一次新紀錄
const MAX_GAP_MS = 2000;      // 找不到 2 秒內的畫面就當作沒拍到

const $ = (id) => document.getElementById(id);
const video = $('video');
const buf = [];               // { t, blob }
const done = new Set(JSON.parse(localStorage.getItem('cl_side_done') || '[]'));
let stream = null, lastRow = null, count = 0, timers = [], wakeLock = null;

function setStat(dot, txt, cls, el) {
  $(dot).className = 'dot ' + (cls || '');
  $(el).textContent = txt;
}
function showErr(msg) { $('err').textContent = msg || ''; }

// ---------- 攝影機 ----------
async function listCams(selectId) {
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const sel = $('cam');
  sel.innerHTML = '';
  devs.forEach((d, i) => {
    const o = document.createElement('option');
    o.value = d.deviceId;
    o.textContent = d.label || `攝影機 ${i + 1}`;
    sel.appendChild(o);
  });
  // 預設選外接的 USB 攝影機（Mac 內建叫 FaceTime，Windows 筆電內建常叫 Integrated／HD Webcam）
  const saved = localStorage.getItem('cl_side_cam');
  const internal = /facetime|built-in|integrated|內建|virtual|obs|ir camera/i;
  const ext = devs.find((d) => /usb|jinpei|uvc/i.test(d.label) && !internal.test(d.label))
           || devs.find((d) => !internal.test(d.label));
  sel.value = selectId || (devs.some((d) => d.deviceId === saved) ? saved : (ext || devs[0] || {}).deviceId);
}

async function openCam(deviceId) {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      width: { ideal: 1920 }, height: { ideal: 1080 },
    },
  });
  video.srcObject = stream;
  await video.play();
  const s = stream.getVideoTracks()[0].getSettings();
  setStat('dCam', `${s.width}×${s.height}`, 'ok', 'sCam');
  if (deviceId) localStorage.setItem('cl_side_cam', deviceId);
  drawGrid();
}

// ---------- 畫面緩衝 ----------
const cap = document.createElement('canvas');
function grabFrame() {
  if (!video.videoWidth) return;
  const t = Date.now();
  cap.width = FRAME_WIDTH;
  cap.height = Math.round(FRAME_WIDTH * video.videoHeight / video.videoWidth);
  cap.getContext('2d').drawImage(video, 0, 0, cap.width, cap.height);
  cap.toBlob((b) => {
    if (!b) return;
    buf.push({ t, blob: b });
    while (buf.length && buf[0].t < Date.now() - BUFFER_SEC * 1000) buf.shift();
    $('sBuf').textContent = buf.length ? Math.round((buf[buf.length - 1].t - buf[0].t) / 1000) : 0;
  }, 'image/jpeg', 0.85);
}

function nearest(t) {
  let best = null;
  for (const f of buf) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
  return best;
}

// ---------- 和試算表溝通 ----------
async function poll() {
  try {
    const url = CONFIG.ENDPOINT + '?action=since&after=' + (lastRow == null ? -1 : lastRow);
    const j = await (await fetch(url)).json();
    if (!j.ok) throw new Error(j.error || 'bad response');
    setStat('dNet', '正常', 'ok', 'sNet');
    $('sPoll').textContent = new Date().toLocaleTimeString();
    if (lastRow == null) { lastRow = j.last; return; }   // 第一次只記住目前位置，不處理舊資料
    for (const it of j.items) {
      lastRow = Math.max(lastRow, it.row);
      if (!it.id || done.has(it.id)) continue;
      await handle(it);
    }
  } catch (e) {
    setStat('dNet', '連不上（會自動重試）', 'bad', 'sNet');
    console.warn(e);
  }
}

async function handle(it) {
  const offset = Number($('offset').value) || 0;
  const target = new Date(it.clientTime).getTime() + offset;
  const f = nearest(target);
  const dt = f ? f.t - target : null;
  if (!f || Math.abs(dt) > MAX_GAP_MS) {
    addLog(it, null, dt, buf.length && target < buf[0].t ? '太久以前，已不在緩衝內' : '找不到對應畫面（檢查時間校正）');
    remember(it.id);
    return;
  }
  const dataUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(f.blob); });
  let ok = false;
  for (let k = 0; k < 3 && !ok; k++) {
    try {
      const r = await fetch(CONFIG.ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ type: 'side', recordId: it.id, image: dataUrl, dtMs: dt, frameTime: new Date(f.t).toISOString() }),
      });
      ok = (await r.json()).ok === true;
    } catch (e) { await new Promise((r) => setTimeout(r, 1500)); }
  }
  addLog(it, URL.createObjectURL(f.blob), dt, ok ? null : '上傳失敗');
  if (ok) { remember(it.id); $('sCount').textContent = ++count; }
}

function remember(id) {
  done.add(id);
  localStorage.setItem('cl_side_done', JSON.stringify([...done].slice(-500)));
}

function addLog(it, img, dt, err) {
  const d = document.createElement('div');
  d.className = 'item';
  d.innerHTML = (img ? `<img src="${img}">` : '') +
    `<div>${new Date(it.clientTime).toLocaleTimeString()}<br>${it.id}<br>` +
    (err ? `<span class="bad">${err}</span>` : `<span class="ok">已配對</span> 誤差 ${dt} ms`) + '</div>';
  $('log').prepend(d);
}

// ---------- 參考格線（方便對準地面與身高） ----------
function drawGrid() {
  const c = $('grid'), r = video.getBoundingClientRect();
  c.width = r.width; c.height = r.height;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (!$('showGrid').checked) return;
  g.strokeStyle = 'rgba(255,255,255,.35)'; g.setLineDash([6, 6]);
  for (let i = 1; i < 10; i++) { const y = c.height * i / 10; g.beginPath(); g.moveTo(0, y); g.lineTo(c.width, y); g.stroke(); }
  g.beginPath(); g.moveTo(c.width / 2, 0); g.lineTo(c.width / 2, c.height); g.stroke();
}

// ---------- 啟動 ----------
$('start').onclick = async () => {
  showErr('');
  if (!CONFIG.ENDPOINT) { showErr('config.js 裡的 ENDPOINT 是空的，側拍站需要上傳網址才能運作。'); return; }
  try {
    if (!stream) {   // 第一次：先取得權限，才看得到攝影機名稱
      const s = await navigator.mediaDevices.getUserMedia({ video: true });
      s.getTracks().forEach((t) => t.stop());
      await listCams();
    }
    await openCam($('cam').value);
  } catch (e) { showErr('打不開攝影機：' + e.message + '（請允許瀏覽器使用攝影機）'); return; }
  timers.forEach(clearInterval);
  timers = [setInterval(grabFrame, 1000 / FPS), setInterval(poll, POLL_MS)];
  poll();
  $('start').textContent = '運作中';
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
};
$('cam').onchange = () => openCam($('cam').value).catch((e) => showErr(e.message));
$('showGrid').onchange = drawGrid;
window.onresize = drawGrid;
$('test').onclick = () => {
  if (!video.videoWidth) return;
  const c = document.createElement('canvas');
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext('2d').drawImage(video, 0, 0);
  const a = document.createElement('a');
  a.href = c.toDataURL('image/jpeg', 0.9);
  a.download = '側拍測試_' + new Date().toISOString().replace(/[:.]/g, '-') + '.jpg';
  a.click();
};
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) showErr('⚠️ 這個分頁被縮小或切走時，瀏覽器可能會暫停擷取畫面。請讓這個視窗保持在前面。');
  else { showErr(''); try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {} }
});

// 網址加 ?auto=1 時自動開始（Windows／Mac 啟動檔會用到）
if (new URLSearchParams(location.search).get('auto') === '1') window.addEventListener('load', () => $('start').click());
