// Capture Light 側拍站
// 電腦 + USB 攝影機：一直把最近 60 秒的畫面存在記憶體裡。
// 每 3 秒問 Google 試算表有沒有新的手機拍照紀錄；有的話，
// 挑出「手機按下快門那一刻」最接近的畫面，上傳並寫回同一列。

const BUFFER_SEC = 30;        // 記憶體保留幾秒的畫面
const FPS = 15;               // 每秒存幾張（越密，快門那一格越準）
const SAVE_SEQUENCE = false;  // true：另存快門前後的骨架序列 JSON 與骨架動圖 GIF；false：只存快門那一刻
const SEQ_BEFORE_MS = 3000;   // 骨架序列：快門前幾毫秒
const SEQ_AFTER_MS = 1000;    // 骨架序列：快門後幾毫秒
const FRAME_WIDTH = 1280;     // 存下來的畫面寬度
const POLL_ACTIVE_MS = 1000;   // 有人掃碼時：多久檢查一次新紀錄
const POLL_IDLE_MS = 4000;     // 待機時：多久檢查一次有沒有人掃碼（太頻繁可能被 Google 限流）
const GRACE_MS = 8000;
const RECORD_VIDEO = true;      // 掃碼後全程錄影，直到按下快門（存到雲端 CaptureLight_side_video）
const VIDEO_BPS = 1000000;     // 影片位元率（1 Mbps：一分鐘約 7.5 MB）
const VIDEO_MAX_SEC = 240;     // 單段最長 4 分鐘，超過就重新開始         // 拍完後再多側拍幾秒才回到待機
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
// ---------- 待機／側拍中 ----------
// 有人掃 QR code（試算表回報 active > 0）才開始存畫面、跑 YOLO；沒人時待機
let activeScans = 0, remainSec = 0, graceUntil = 0, wasCapturing = null;
function capturing() { return $('alwaysOn').checked || activeScans > 0 || Date.now() < graceUntil; }
function updateMode() {
  const on = capturing();
  if (on !== wasCapturing) {
    wasCapturing = on;
    if (!on) { buf.length = 0; livePeople = []; $('sBuf').textContent = 0; drawGrid(); }
    document.querySelector('.stage').classList.toggle('idle', !on);
  }
  setStat('dMode', on ? (activeScans > 0 ? `側拍中（${activeScans} 人掃碼未拍，最多再等 ${remainSec} 秒）` : '側拍中') : '待機：等待有人掃 QR code', on ? 'ok' : '', 'sMode');
  $('stopScan').style.display = activeScans > 0 ? '' : 'none';
}

// 每一格用「攝影機實際拍下的時間」當時間戳（扣掉 USB 傳輸與瀏覽器延遲，約 0.1～0.3 秒）
let lastGrab = 0;
function grabFrame(now, meta) {
  if (!video.videoWidth || !capturing()) return;
  const perfNow = performance.now();
  const capPerf = meta && (meta.captureTime || meta.presentationTime) ? (meta.captureTime || meta.presentationTime) : perfNow;
  if (capPerf - lastGrab < 1000 / FPS - 5) return;
  lastGrab = capPerf;
  const t = Date.now() - (perfNow - capPerf);
  cap.width = FRAME_WIDTH;
  cap.height = Math.round(FRAME_WIDTH * video.videoHeight / video.videoWidth);
  cap.getContext('2d').drawImage(video, 0, 0, cap.width, cap.height);
  cap.toBlob((b) => {
    if (!b) return;
    buf.push({ t, blob: b });
    buf.sort((x, y) => x.t - y.t);
    while (buf.length && buf[0].t < Date.now() - BUFFER_SEC * 1000) buf.shift();
    $('sBuf').textContent = buf.length ? Math.round((buf[buf.length - 1].t - buf[0].t) / 1000) : 0;
  }, 'image/jpeg', 0.85);
}
// 有 requestVideoFrameCallback（Chrome／Edge）就每一格新畫面觸發一次，否則用計時器
function frameLoop() {
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const cb = (now, meta) => { grabFrame(now, meta); drawRecFrames(); video.requestVideoFrameCallback(cb); };
    video.requestVideoFrameCallback(cb);
    return null;
  }
  return setInterval(() => { grabFrame(); drawRecFrames(); }, 1000 / FPS);
}

// ---------- 對時：電腦時鐘和 Google 伺服器差多少 ----------
// 手機的時間通常很準；電腦（尤其 Windows）常常慢或快 1 秒以上，會讓側拍抓錯格
let pcOffset = null;   // Google 時間 − 電腦時間（ms）
async function measureClock() {
  let best = null;
  for (let i = 0; i < 5; i++) {
    try {
      const t0 = Date.now();
      const j = await (await fetch(CONFIG.ENDPOINT + '?action=time&r=' + Math.random())).json();
      const t1 = Date.now();
      if (!j.ok || !j.now) continue;
      const est = { rtt: t1 - t0, off: j.now - (t0 + t1) / 2 };
      if (!best || est.rtt < best.rtt) best = est;
    } catch (e) {}
  }
  if (!best) { $('sClock').textContent = '無法對時'; return; }
  pcOffset = Math.round(best.off);
  const err = Math.round(best.rtt / 2);
  const bad = Math.abs(pcOffset) > Math.max(400, err);
  $('sClock').textContent = `電腦比標準時間${pcOffset > 0 ? '慢' : '快'} ${Math.abs(pcOffset)} ms（±${err}）` + (bad ? '　⚠️ 建議校時' : '　正常');
  $('sClock').style.color = bad ? '#f5a524' : '';
  $('applyClock').style.display = bad ? '' : 'none';
}

function nearest(t) {
  let best = null;
  for (const f of buf) if (!best || Math.abs(f.t - t) < Math.abs(best.t - t)) best = f;
  return best;
}

// ---------- 和試算表溝通 ----------
async function pollLoop() {
  await poll();
  setTimeout(pollLoop, capturing() ? POLL_ACTIVE_MS : POLL_IDLE_MS);
}
async function poll() {
  try {
    const url = CONFIG.ENDPOINT + '?action=since&after=' + (lastRow == null ? -1 : lastRow);
    const j = await (await fetch(url)).json();
    if (!j.ok) throw new Error(j.error || 'bad response');
    setStat('dNet', '正常', 'ok', 'sNet');
    $('sPoll').textContent = new Date().toLocaleTimeString();
    const prev = activeScans;
    activeScans = j.active || 0;
    remainSec = j.remainSec || 0;
    for (const sh of j.shutters || []) pinShutter(sh);
    if (prev > 0 && activeScans === 0) graceUntil = Date.now() + GRACE_MS;   // 剛拍完：保留畫面，等紀錄進來
    updateMode();
    if (lastRow == null) { lastRow = j.last; return; }   // 第一次只記住目前位置，不處理舊資料
    for (const it of j.items) {
      lastRow = Math.max(lastRow, it.row);
      if (!it.id || done.has(it.id)) continue;
      graceUntil = Date.now() + GRACE_MS;      // 處理完之前不要回到待機
      await handle(it);
      graceUntil = Date.now() + GRACE_MS;
    }
  } catch (e) {
    setStat('dNet', '連不上（會自動重試）', 'bad', 'sNet');
    console.warn(e);
  }
}

async function handle(it) {
  handling = true;
  try { await handleInner(it); } finally { handling = false; }
}
// ---------- 全程錄影：有人掃碼就開始錄，收到快門訊號就停 ----------
// 同時錄三支：raw＝原始畫面、yolo＝畫面＋骨架（旁觀者臉打馬賽克）、skeleton＝黑底＋拍攝者骨架
const VIDEO_KINDS = ['raw', 'yolo', 'skeleton'];
const VW = 1280;   // 骨架影片的寬度
const cvYolo = document.createElement('canvas'), cvSkel = document.createElement('canvas');
let rec = null;    // { start, mime, tracks: { kind: { mr, chunks } } }
function videoMime() {
  for (const m of ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) {
    if (window.MediaRecorder && MediaRecorder.isTypeSupported(m)) return m;
  }
  return '';
}
// 每一格新畫面：畫出兩張骨架影片的畫面（用最新一次 YOLO 結果）
function drawRecFrames() {
  if (!rec || !video.videoWidth) return;
  const W = VW, H = Math.round(VW * video.videoHeight / video.videoWidth);
  for (const c of [cvYolo, cvSkel]) if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const shooter = pickShooter(livePeople, video.videoWidth / video.videoHeight);
  const gy = cvYolo.getContext('2d');
  gy.drawImage(video, 0, 0, W, H);
  pixelateFaces(gy, video, livePeople, shooter);
  for (const p of livePeople) if (p !== shooter) drawSkeleton(gy, p, W, H, 'rgba(255,255,255,.55)');
  if (shooter) drawSkeleton(gy, shooter, W, H, '#3ecf8e');
  const gs = cvSkel.getContext('2d');
  gs.fillStyle = '#000'; gs.fillRect(0, 0, W, H);
  if (shooter) drawSkeleton(gs, shooter, W, H, '#3ecf8e');
}
function startRecording() {
  if (!RECORD_VIDEO || rec || !stream || !window.MediaRecorder || !video.videoWidth) return;
  const mime = videoMime();
  const r = { start: Date.now(), mime: mime || 'video/webm', tracks: {} };
  rec = r;
  drawRecFrames();
  const sources = { raw: stream, yolo: cvYolo.captureStream(15), skeleton: cvSkel.captureStream(15) };
  const bps = { raw: VIDEO_BPS, yolo: VIDEO_BPS, skeleton: 300000 };
  for (const k of VIDEO_KINDS) {
    try {
      const mr = new MediaRecorder(sources[k], mime ? { mimeType: mime, videoBitsPerSecond: bps[k] } : { videoBitsPerSecond: bps[k] });
      const t = { mr, chunks: [] };
      mr.ondataavailable = (e) => { if (e.data && e.data.size) t.chunks.push(e.data); };
      mr.start(1000);
      r.tracks[k] = t;
      if (mr.mimeType) r.mime = mr.mimeType;
    } catch (e) { console.warn('recorder', k, e); }
  }
  $('sRec').textContent = '● 錄影中'; $('sRec').style.color = '#ef4444';
}
// 停止並回傳三支影片（discard=true 時直接丟掉）
function stopRecording(discard) {
  const r = rec;
  rec = null;
  $('sRec').textContent = '—'; $('sRec').style.color = '';
  if (!r) return Promise.resolve(null);
  const end = Date.now();
  const stops = Object.entries(r.tracks).map(([k, t]) => new Promise((res) => {
    t.mr.onstop = () => res([k, discard ? null : new Blob(t.chunks, { type: r.mime })]);
    try { t.mr.stop(); } catch (e) { res([k, null]); }
  }));
  return Promise.all(stops).then((list) => {
    if (discard) return null;
    const blobs = {};
    for (const [k, b] of list) if (b && b.size) blobs[k] = b;
    return { blobs, start: r.start, end, mime: r.mime };
  });
}
function recordingTick() {
  if (!RECORD_VIDEO) return;
  if (activeScans > 0 && !rec) startRecording();
  if (rec && Date.now() - rec.start > VIDEO_MAX_SEC * 1000) { stopRecording(true); startRecording(); }   // 太長：重新開始
  if (rec && !capturing()) stopRecording(true);   // 沒人拍就結束：丟掉
}

async function uploadVideo(recordId, v, shutterT) {
  const ext = v.mime.includes('mp4') ? 'mp4' : 'webm';
  let okAll = true;
  for (const k of VIDEO_KINDS) {
    const b = v.blobs[k];
    if (!b) continue;
    try {
      if (b.size > 30 * 1024 * 1024) { console.warn('video too large', k); okAll = false; continue; }
      const dataUrl = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
      $('sRec').textContent = `上傳影片 ${VIDEO_KINDS.indexOf(k) + 1}/3（${(b.size / 1048576).toFixed(1)} MB）…`;
      const r = await fetch(CONFIG.ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          type: 'sideVideo', kind: k, recordId, video: dataUrl, ext,
          durationSec: Math.round((v.end - v.start) / 100) / 10, shutterAtSec: Math.round((shutterT - v.start) / 100) / 10,
        }),
      });
      okAll = (await r.json()).ok === true && okAll;
    } catch (e) { okAll = false; console.warn(e); }
  }
  $('sRec').textContent = okAll ? '影片已上傳（3 支）' : '部分影片上傳失敗';
}

// ---------- 快門瞬間：一收到快門訊號就把那一格畫面鎖住 ----------
// 不受使用者選姿勢花多久影響（緩衝只留 30 秒，鎖住的畫面不會被清掉）
const pinned = new Map();   // 紀錄ID → { f, target }
function pinShutter(sh) {
  if (!sh.id || pinned.has(sh.id) || done.has(sh.id)) return;
  const target = new Date(sh.clientTime).getTime() + (Number($('offset').value) || 0);
  if (Date.now() - target < 600) return;           // 快門後的畫面還沒存進來，下一輪再鎖
  const f = nearest(target);
  if (!f || Math.abs(f.t - target) > MAX_GAP_MS) return;
  const pin = { f, target, videoP: null };
  pinned.set(sh.id, pin);
  graceUntil = Math.max(graceUntil, Date.now() + 60000);   // 等照片上傳（最多 1 分鐘）
  // 錄影停在這裡；如果還有其他人掃碼未拍，馬上開始下一段
  if (rec) pin.videoP = stopRecording(false).then((v) => { if (activeScans > 0) startRecording(); return v; });
  $('sPose').textContent = '已鎖定快門畫面，等待照片上傳…';
}

async function handleInner(it) {
  const offset = Number($('offset').value) || 0;
  const pin = pinned.get(it.id);
  pinned.delete(it.id);
  const target = pin ? pin.target : new Date(it.clientTime).getTime() + offset;
  const f = pin ? pin.f : nearest(target);
  const dt = f ? Math.round(f.t - target) : null;
  if (!f || Math.abs(dt) > MAX_GAP_MS) {
    addLog(it, null, dt, buf.length && target < buf[0].t ? '太久以前，已不在緩衝內' : '找不到對應畫面（檢查時間校正）');
    remember(it.id);
    return;
  }
  // YOLO 骨架偵測
  const bmp = await createImageBitmap(f.blob);
  let person = null, pose = null, people = [];
  try {
    people = await runPose(() => detectPeople(bmp, bmp.width, bmp.height));
    person = pickShooter(people, bmp.width / bmp.height);
    if (person) pose = analyzePose(person, bmp.width / bmp.height, getCalib());
  } catch (e) { console.warn('pose failed', e); }
  // 上傳前把「不是拍攝者」的人臉打馬賽克（旁觀路人沒有同意被拍）
  const dataUrl = anonymized(bmp, people, person);
  const yoloUrl = annotate(bmp, person, pose, people);
  const skelUrl = skeletonOnly(bmp, person);
  // 快門前後的骨架序列 ＋ 骨架動圖
  let seq = null, gif = null;
  if (SAVE_SEQUENCE) try {
    $('sPose').textContent = '計算骨架序列中…';
    seq = await buildSequence(it.id, target, person, bmp.width / bmp.height);
    gif = await sequenceGif(seq);
  } catch (e) { console.warn('sequence failed', e); }
  let ok = false;
  for (let k = 0; k < 3 && !ok; k++) {
    try {
      const r = await fetch(CONFIG.ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ type: 'side', recordId: it.id, image: dataUrl, dtMs: dt, frameTime: new Date(f.t).toISOString(), pose, imageYolo: yoloUrl, imageSkeleton: skelUrl, sequence: seq, gif }),
      });
      ok = (await r.json()).ok === true;
    } catch (e) { await new Promise((r) => setTimeout(r, 1500)); }
  }
  addLog(it, { bmp, person, pose }, dt, ok ? null : '上傳失敗');
  // 全程錄影（照片紀錄進來後才上傳，才找得到要寫入的那一列）
  let video = pin && pin.videoP ? await pin.videoP : null;
  if (!video && rec && RECORD_VIDEO) video = await stopRecording(false);   // 沒收到快門訊號時的備案
  if (video && ok) uploadVideo(it.id, video, target);
  if (ok) { remember(it.id); $('sCount').textContent = ++count; }
}

function remember(id) {
  done.add(id);
  localStorage.setItem('cl_side_done', JSON.stringify([...done].slice(-500)));
}

function addLog(it, shot, dt, err) {
  const d = document.createElement('div');
  d.className = 'item';
  const p = shot && shot.pose;
  const fmt = (v, u) => (v == null ? '—' : Math.round(v) + u);
  d.innerHTML = `<div>${new Date(it.clientTime).toLocaleTimeString()}<br>` +
    (err ? `<span class="bad">${err}</span>` : `<span class="ok">已配對</span> 誤差 ${dt} ms`) +
    (shot ? `<br><b>${p ? p.posture : '未偵測到人'}</b>` + (p ? `<br>膝 ${fmt(p.kneeAngle, '°')}　髖 ${fmt(p.hipAngle, '°')}<br>手腕 ${fmt(p.wristCm, 'cm')}　眼 ${fmt(p.eyeCm, 'cm')}` : '') : '') +
    '</div>';
  if (shot && shot.bmp) {
    const c = document.createElement('canvas');
    c.width = 360; c.height = Math.round(360 * shot.bmp.height / shot.bmp.width);
    const g = c.getContext('2d'); g.drawImage(shot.bmp, 0, 0, c.width, c.height);
    if (shot.person) drawSkeleton(g, shot.person, c.width, c.height, '#3ecf8e');
    d.prepend(c);
  }
  $('log').prepend(d);
}

// 畫上骨架與數據的側拍圖（另存一份到雲端）
// 只有拍攝者的綠色骨架、黑色背景、沒有文字（同樣大小，方便疊圖）
function skeletonOnly(bmp, person) {
  if (!person) return null;
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height);
  drawSkeleton(g, person, c.width, c.height, '#3ecf8e');
  return c.toDataURL('image/png');
}

// ---------- 旁觀者人臉馬賽克 ----------
function faceBox(p, W, H) {
  const K = p.kps, pts = [0, 1, 2, 3, 4].filter((i) => K[i][2] > 0.3).map((i) => [K[i][0] * W, K[i][1] * H]);
  const bw = (p.box[2] - p.box[0]) * W, bh = (p.box[3] - p.box[1]) * H;
  let cx, cy, s;
  if (pts.length) {
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    cx = (Math.min(...xs) + Math.max(...xs)) / 2; cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    const sh = K[5][2] > 0.3 && K[6][2] > 0.3 ? Math.hypot((K[5][0] - K[6][0]) * W, (K[5][1] - K[6][1]) * H) : 0;
    s = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), sh * 0.75, bw * 0.35) * 1.6;
  } else {      // 沒抓到臉部關節：用人框上方
    cx = (p.box[0] + p.box[2]) / 2 * W; s = Math.min(bw * 0.6, bh * 0.25); cy = p.box[1] * H + s * 0.5;
  }
  return [cx - s / 2, cy - s * 0.6, s, s * 1.2];
}
function pixelateFaces(g, bmp, people, keep) {
  const W = g.canvas.width, H = g.canvas.height;
  const SW = bmp.videoWidth || bmp.width, SH = bmp.videoHeight || bmp.height;
  const tmp = document.createElement('canvas'), tg = tmp.getContext('2d');
  for (const p of people || []) {
    if (p === keep) continue;
    let [x, y, w, h] = faceBox(p, W, H);
    x = Math.max(0, x); y = Math.max(0, y); w = Math.min(W - x, w); h = Math.min(H - y, h);
    if (w < 4 || h < 4) continue;
    tmp.width = 8; tmp.height = Math.max(2, Math.round(8 * h / w));   // 臉縮成 8 格寬再放大＝馬賽克
    tg.drawImage(bmp, x * SW / W, y * SH / H, w * SW / W, h * SH / H, 0, 0, tmp.width, tmp.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(tmp, 0, 0, tmp.width, tmp.height, x, y, w, h);
    g.imageSmoothingEnabled = true;
  }
}
function anonymized(bmp, people, keep) {
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  pixelateFaces(g, bmp, people, keep);
  return c.toDataURL('image/jpeg', 0.9);
}

function annotate(bmp, person, pose, people) {
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const g = c.getContext('2d');
  g.drawImage(bmp, 0, 0);
  pixelateFaces(g, bmp, people, person);
  const cal = getCalib();
  if (cal) { g.strokeStyle = '#f5a524'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, cal.groundY * c.height); g.lineTo(c.width, cal.groundY * c.height); g.stroke(); }
  for (const p of people || []) if (p !== person) drawSkeleton(g, p, c.width, c.height, 'rgba(255,255,255,.55)');
  if (person) drawSkeleton(g, person, c.width, c.height, '#3ecf8e');
  const f = (v, u) => (v == null ? '—' : Math.round(v) + u);
  const lines = pose
    ? [pose.posture, `膝角 ${f(pose.kneeAngle, '°')}　髖角 ${f(pose.hipAngle, '°')}　前傾 ${f(pose.torsoLean, '°')}`, `手腕離地 ${f(pose.wristCm, ' cm')}　眼睛離地 ${f(pose.eyeCm, ' cm')}`]
    : ['未偵測到人'];
  const fs = Math.round(c.width / 45);
  g.font = `bold ${fs}px sans-serif`;
  const w = Math.max(...lines.map((t) => g.measureText(t).width)) + fs;
  g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(fs / 2, fs / 2, w, lines.length * fs * 1.4 + fs / 2);
  g.fillStyle = '#3ecf8e';
  lines.forEach((t, i) => g.fillText(t, fs, fs * 1.6 + i * fs * 1.4));
  return c.toDataURL('image/jpeg', 0.85);
}

// ---------- 骨架序列：快門前 3 秒～後 1 秒，每一格都跑 YOLO ----------
async function buildSequence(recordId, target, refPerson, aspect) {
  const frames = buf.filter((f) => f.t >= target - SEQ_BEFORE_MS && f.t <= target + SEQ_AFTER_MS);
  const out = [];
  // 從快門那一格開始，分別往前、往後一格一格追蹤同一個人（和上一格框重疊最多的）
  const res = new Array(frames.length).fill(null);
  if (!frames.length) return null;
  let k0 = 0;
  frames.forEach((f, i) => { if (Math.abs(f.t - target) < Math.abs(frames[k0].t - target)) k0 = i; });
  const pick = (ppl, ref) => {
    if (!ppl.length) return null;
    if (!ref) return mainPerson(ppl);
    let best = null, bi = 0.05;
    for (const p of ppl) { const v = iou(ref.box, p.box); if (v > bi) { bi = v; best = p; } }
    return best || (ppl.length === 1 ? ppl[0] : null);
  };
  const run = async (i) => {
    const bmp = await createImageBitmap(frames[i].blob);
    const ppl = await runPose(() => detectPeople(bmp, bmp.width, bmp.height));
    bmp.close && bmp.close();
    return ppl;
  };
  for (const dir of [1, -1]) {
    let ref = refPerson;
    for (let i = dir === 1 ? k0 : k0 - 1; i >= 0 && i < frames.length; i += dir) {
      res[i] = pick(await run(i), ref);
      if (res[i]) ref = res[i];
    }
  }
  frames.forEach((f, i) => {
    const p = res[i];
    out.push({
      t: f.t - target,
      person: p ? { score: +p.score.toFixed(2), box: p.box.map((v) => +v.toFixed(4)), kps: p.kps.map((k) => [+k[0].toFixed(4), +k[1].toFixed(4), +k[2].toFixed(2)]) } : null,
      posture: p ? analyzePose(p, aspect, getCalib()).posture : null,
    });
  });
  return { recordId, fps: FPS, aspect: +aspect.toFixed(4), shutterTime: new Date(target).toISOString(), beforeMs: SEQ_BEFORE_MS, afterMs: SEQ_AFTER_MS, calib: getCalib(), frames: out };
}

// 只有骨架、看不到臉的動圖（GIF）
let gifenc = null;
async function sequenceGif(seq) {
  if (!seq || !seq.frames.some((f) => f.person)) return null;
  if (!gifenc) gifenc = await import('https://cdn.jsdelivr.net/npm/gifenc@1.0.3/dist/gifenc.esm.js');
  const W = 480, H = Math.round(W / seq.aspect);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  const palette = [[17, 17, 17], [62, 207, 142], [245, 165, 36], [235, 235, 235], [90, 90, 90]];
  const enc = gifenc.GIFEncoder();
  for (const f of seq.frames) {
    g.fillStyle = '#111'; g.fillRect(0, 0, W, H);
    if (seq.calib) { g.strokeStyle = '#f5a524'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, seq.calib.groundY * H); g.lineTo(W, seq.calib.groundY * H); g.stroke(); }
    if (f.person) drawSkeleton(g, f.person, W, H, '#3ecf8e');
    g.fillStyle = f.t >= 0 && f.t < 1000 / seq.fps ? '#f5a524' : '#ebebeb';
    g.font = 'bold 16px sans-serif';
    g.fillText(`${(f.t / 1000).toFixed(1)} s　${f.posture || ''}${Math.abs(f.t) < 1000 / seq.fps / 2 + 1 ? '　● 快門' : ''}`, 10, 24);
    const px = g.getImageData(0, 0, W, H).data;
    enc.writeFrame(gifenc.applyPalette(px, palette), W, H, { palette, delay: Math.round(1000 / seq.fps) });
  }
  enc.finish();
  const bytes = enc.bytes();
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return 'data:image/gif;base64,' + btoa(bin);
}

// ---------- YOLO：同一時間只跑一個 ----------
let poseChain = Promise.resolve();
function runPose(fn) { const p = poseChain.then(fn, fn); poseChain = p.catch(() => {}); return p; }

// 即時骨架：方便架設時確認人有沒有完整入鏡
let liveBusy = false, livePeople = [], handling = false;
let lastLive = 0;
async function liveTick() {
  if (performance.now() - lastLive < (rec ? 0 : 500)) return;   // 錄影時盡量跑快一點，骨架影片比較順
  if ((!$('livePose').checked && !rec) || !video.videoWidth || liveBusy || handling || document.hidden || !capturing()) return;
  lastLive = performance.now();
  liveBusy = true;
  try {
    const t0 = performance.now();
    livePeople = await runPose(() => detectPeople(video, video.videoWidth, video.videoHeight));
    $('sPose').textContent = `${poseBackend()}・${Math.round(performance.now() - t0)} ms`;
  } catch (e) { $('sPose').textContent = '載入失敗：' + e.message; }
  liveBusy = false;
  drawGrid();
}

// ---------- 高度校正 ----------
// 在拍照位置立一支已知高度的竿子：先點竿子底部（地面），再點竿子頂端
function getCalib() { try { return JSON.parse(localStorage.getItem('cl_side_calib')); } catch (e) { return null; } }
let calibStep = 0, calibGround = null;
function showCalib() {
  const c = getCalib();
  $('calibInfo').textContent = calibStep === 1 ? '① 點竿子底部（地面）' : calibStep === 2 ? '② 點竿子頂端' : (c ? `已校正（${c.refCm} cm 參考）` : '尚未校正高度');
}

// ---------- 參考格線（方便對準地面與身高） ----------
function drawGrid() {
  const c = $('grid'), r = video.getBoundingClientRect();
  c.width = r.width; c.height = r.height;
  const g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.strokeStyle = $('showGrid').checked ? 'rgba(255,255,255,.35)' : 'transparent';
  g.setLineDash([6, 6]);
  for (let i = 1; i < 10; i++) { const y = c.height * i / 10; g.beginPath(); g.moveTo(0, y); g.lineTo(c.width, y); g.stroke(); }
  g.beginPath(); g.moveTo(c.width / 2, 0); g.lineTo(c.width / 2, c.height); g.stroke();
  g.setLineDash([]);
  const cal = getCalib();
  if (cal) {
    g.strokeStyle = '#f5a524'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(0, cal.groundY * c.height); g.lineTo(c.width, cal.groundY * c.height); g.stroke();
    g.fillStyle = '#f5a524'; g.font = '13px sans-serif'; g.fillText('地面（校正）', 8, cal.groundY * c.height - 6);
  }
  if (!$('livePose').checked) return;
  const main = pickShooter(livePeople, video.videoWidth / video.videoHeight);
  for (const p of livePeople) {
    drawSkeleton(g, p, c.width, c.height, p === main ? '#3ecf8e' : 'rgba(255,255,255,.5)');
    if (p !== main) continue;
    const a = analyzePose(p, video.videoWidth / video.videoHeight, cal);
    const txt = a.posture + (a.wristCm != null ? `　手腕 ${Math.round(a.wristCm)} cm` : '') + (a.eyeCm != null ? `　眼 ${Math.round(a.eyeCm)} cm` : '');
    g.font = 'bold 18px sans-serif'; const w = g.measureText(txt).width;
    g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(p.box[0] * c.width, p.box[1] * c.height - 28, w + 12, 26);
    g.fillStyle = '#3ecf8e'; g.fillText(txt, p.box[0] * c.width + 6, p.box[1] * c.height - 9);
  }
}

// ---------- 啟動 ----------
let pollStarted = false, frameLoopStarted = false;
$('alwaysOn').onchange = updateMode;
// 一鍵補正：把電腦和標準時間的差，填進「時間校正」
$('applyClock').onclick = () => { if (pcOffset != null) { $('offset').value = -pcOffset; localStorage.setItem('cl_side_offset', String(-pcOffset)); } };
$('offset').onchange = () => localStorage.setItem('cl_side_offset', $('offset').value);
if (localStorage.getItem('cl_side_offset')) $('offset').value = localStorage.getItem('cl_side_offset');
$('stopScan').onclick = async () => {   // 有人掃了碼卻沒拍：手動結束，回到待機
  try {
    await fetch(CONFIG.ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ type: 'clearScans' }) });
  } catch (e) {}
  activeScans = 0; graceUntil = 0; $('alwaysOn').checked = false; updateMode();
};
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
  timers = [setInterval(liveTick, 100), setInterval(updateMode, 1000), setInterval(recordingTick, 500), setInterval(measureClock, 10 * 60 * 1000)];
  if (!frameLoopStarted) { frameLoopStarted = true; const tm = frameLoop(); if (tm) timers.push(tm); }
  measureClock();
  $('sPose').textContent = '載入模型中…';
  loadPose().then(() => { $('sPose').textContent = '已載入'; }).catch((e) => { $('sPose').textContent = '載入失敗：' + e.message; });
  if (!pollStarted) { pollStarted = true; pollLoop(); }
  $('start').textContent = '運作中';
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
};
$('cam').onchange = () => openCam($('cam').value).catch((e) => showErr(e.message));
$('showGrid').onchange = drawGrid;
$('livePose').onchange = () => { livePeople = []; drawGrid(); };
$('calib').onclick = () => { calibStep = 1; document.querySelector('.stage').classList.add('calibrating'); showCalib(); };
document.querySelector('.stage').addEventListener('click', (e) => {
  const r = video.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  if (!calibStep) return;
  if (calibStep === 1) { calibGround = y; calibStep = 2; showCalib(); return; }
  const cmTxt = prompt('竿子（參考物）的高度是幾公分？', '100');
  calibStep = 0; document.querySelector('.stage').classList.remove('calibrating');
  const refCm = Number(cmTxt);
  if (refCm > 0 && calibGround > y) {
    localStorage.setItem('cl_side_calib', JSON.stringify({ groundY: calibGround, cmPerUnit: refCm / (calibGround - y), refCm }));
  }
  showCalib(); drawGrid();
});
showCalib();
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

// 攝影機插拔時自動更新清單；新插上的 USB 攝影機會直接切換過去
navigator.mediaDevices.addEventListener('devicechange', async () => {
  if (!stream) return;
  const before = [...$('cam').options].map((o) => o.value);
  await listCams($('cam').value);
  const added = [...$('cam').options].find((o) => !before.includes(o.value) && !/integrated|facetime|built-in/i.test(o.textContent));
  if (added) { $('cam').value = added.value; openCam(added.value).catch((e) => showErr(e.message)); }
});
