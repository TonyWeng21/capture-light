// Capture Light 側拍站｜YOLO 骨架偵測（YOLOv8n-pose，瀏覽器內執行，不需安裝）
// 偵測側拍畫面裡的人，算出姿態（站／坐／蹲／彎腰）、膝角、髖角、軀幹前傾，
// 以及校正後的手腕離地、眼睛離地高度（cm）。

const POSE_MODEL = 'yolov8n-pose-416.onnx';   // 416×416：比 640 快約 3 倍，人在畫面裡夠大時準確度差不多
const POSE_SIZE = 416;
const KP = ['鼻', '左眼', '右眼', '左耳', '右耳', '左肩', '右肩', '左肘', '右肘', '左腕', '右腕', '左髖', '右髖', '左膝', '右膝', '左踝', '右踝'];
const BONES = [[5, 6], [5, 7], [7, 9], [6, 8], [8, 10], [5, 11], [6, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [0, 5], [0, 6]];

let poseSession = null, poseBusy = false;

// 推論在背景執行緒（pose-worker.js）
let poseWorker = null, poseSeq = 0;
const poseWait = new Map();
function poseCall(msg, transfer) {
  if (!poseWorker) {
    poseWorker = new Worker('pose-worker.js?v=18');
    poseWorker.onmessage = (e) => { const r = poseWait.get(e.data.id); if (r) { poseWait.delete(e.data.id); e.data.ok ? r[0](e.data) : r[1](new Error(e.data.error)); } };
  }
  return new Promise((res, rej) => { const id = ++poseSeq; poseWait.set(id, [res, rej]); poseWorker.postMessage({ ...msg, id }, transfer || []); });
}
async function loadPose() {
  if (!poseSession) poseSession = poseCall({ type: 'load', model: new URL(POSE_MODEL, location.href).href, size: POSE_SIZE }).then((r) => { poseEP = r.ep; return r; });
  return poseSession;
}
let poseEP = '';
function poseBackend() { return poseEP === 'webgpu' ? 'GPU' : poseEP === 'wasm' ? 'CPU' : ''; }

// src：video / canvas / ImageBitmap。回傳畫面中所有人（座標以 0~1 表示）
async function detectPeople(src, srcW, srcH) {
  await loadPose();
  const bitmap = await createImageBitmap(src);
  const r = await poseCall({ type: 'run', bitmap, w: srcW, h: srcH }, [bitmap]);
  const scale = r.sc, px = r.px, py = r.py;
  const o = r.data, A = r.dims[2];   // [1, 56, 錨點數]
  const cand = [];
  for (let a = 0; a < A; a++) {
    const sc = o[4 * A + a];
    if (sc < 0.35) continue;
    const cx = o[a], cy = o[A + a], bw = o[2 * A + a], bh = o[3 * A + a];
    const kps = [];
    for (let k = 0; k < 17; k++) {
      kps.push([((o[(5 + k * 3) * A + a] - px) / scale) / srcW, ((o[(6 + k * 3) * A + a] - py) / scale) / srcH, o[(7 + k * 3) * A + a]]);
    }
    cand.push({ score: sc, box: [((cx - bw / 2 - px) / scale) / srcW, ((cy - bh / 2 - py) / scale) / srcH, ((cx + bw / 2 - px) / scale) / srcW, ((cy + bh / 2 - py) / scale) / srcH], kps });
  }
  cand.sort((p, q) => q.score - p.score);
  const keep = [];
  for (const c of cand) if (keep.every((k) => iou(k.box, c.box) < 0.45)) keep.push(c);
  return keep;
}

function iou(a, b) {
  const x0 = Math.max(a[0], b[0]), y0 = Math.max(a[1], b[1]), x1 = Math.min(a[2], b[2]), y1 = Math.min(a[3], b[3]);
  const i = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
}

// 拍照的人：畫面中最大的那個人（最靠近攝影機的）
function mainPerson(people) {
  let best = null, ba = 0;
  for (const p of people) { const a = (p.box[2] - p.box[0]) * (p.box[3] - p.box[1]); if (a > ba) { ba = a; best = p; } }
  return best;
}

// ---------- 姿態分析 ----------
// aspect = 畫面寬/高（角度要在真實比例下計算）
function analyzePose(p, aspect, calib) {
  const K = p.kps, ok = (i) => K[i][2] > 0.4;
  const P = (i) => [K[i][0] * aspect, K[i][1]];
  const ang = (a, b, c) => {   // b 點的夾角
    const v1 = [a[0] - b[0], a[1] - b[1]], v2 = [c[0] - b[0], c[1] - b[1]];
    const cos = (v1[0] * v2[0] + v1[1] * v2[1]) / (Math.hypot(...v1) * Math.hypot(...v2) + 1e-9);
    return Math.acos(Math.max(-1, Math.min(1, cos))) * 180 / Math.PI;
  };
  // 左右兩側取信心較高的那一側（側拍時常常只看得到一邊）
  const side = (l, r) => (K[l][2] >= K[r][2] ? l : r);
  const sh = side(5, 6), hp = side(11, 12), kn = side(13, 14);
  const r = { score: +p.score.toFixed(2) };
  // 膝角：兩腳都看得到就取平均（走路時單腳彎曲不會被誤判），否則用看得到的那一腳
  const knees = [[11, 13, 15], [12, 14, 16]].filter(([h, k, a]) => ok(h) && ok(k) && ok(a)).map(([h, k, a]) => ang(P(h), P(k), P(a)));
  if (knees.length) r.kneeAngle = knees.reduce((x, y) => x + y) / knees.length;
  if (ok(sh) && ok(hp) && ok(kn)) r.hipAngle = ang(P(sh), P(hp), P(kn));
  if (ok(sh) && ok(hp)) {
    const v = [P(sh)[0] - P(hp)[0], P(sh)[1] - P(hp)[1]];
    r.torsoLean = Math.abs(Math.atan2(v[0], -v[1]) * 180 / Math.PI);
  }

  // 站／坐／蹲／彎腰
  if (r.kneeAngle == null) r.posture = ok(sh) && ok(hp) ? '下半身被遮住' : '無法判斷';
  else if (r.kneeAngle < 85) r.posture = '蹲';
  else if (r.kneeAngle < 145 && (r.hipAngle == null || r.hipAngle < 145)) r.posture = '坐';
  else if (r.torsoLean > 30) r.posture = '彎腰';
  else r.posture = '站';

  // 離地高度（需要先校正）：取手腕中較高的那一隻（通常是拿手機的手）
  if (calib) {
    const cm = (y) => (calib.groundY - y) * calib.cmPerUnit;
    const wr = [9, 10].filter(ok).map((i) => K[i][1]);
    if (wr.length) r.wristCm = cm(Math.min(...wr));
    const ey = [1, 2].filter(ok).map((i) => K[i][1]);
    if (ey.length) r.eyeCm = cm(Math.min(...ey));
    else if (ok(0)) r.eyeCm = cm(K[0][1]);
  }
  r.keypoints = K.map((k) => [+k[0].toFixed(4), +k[1].toFixed(4), +k[2].toFixed(2)]);
  return r;
}

// ---------- 畫骨架 ----------
function drawSkeleton(g, p, W, H, color) {
  g.lineWidth = Math.max(2, W / 400); g.strokeStyle = color; g.fillStyle = color;
  for (const [a, b] of BONES) {
    if (p.kps[a][2] < 0.4 || p.kps[b][2] < 0.4) continue;
    g.beginPath(); g.moveTo(p.kps[a][0] * W, p.kps[a][1] * H); g.lineTo(p.kps[b][0] * W, p.kps[b][1] * H); g.stroke();
  }
  for (const k of p.kps) if (k[2] >= 0.4) { g.beginPath(); g.arc(k[0] * W, k[1] * H, g.lineWidth * 1.6, 0, 7); g.fill(); }
}

// ---------- 多人時：判斷誰是拍攝者 ----------
// 只看「誰把手機舉近臉」：手腕高於手肘 +0.5、手腕靠近臉 +0.5、雙手一起拿著 +0.3
// 分數相同（例如都沒舉手機）時，選比較大、比較靠近鏡頭的人
function phoneScore(p, aspect) {
  const K = p.kps, ok = (i) => K[i][2] > 0.4, P = (i) => [K[i][0] * aspect, K[i][1]];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  if (!ok(5) || !ok(6)) return 0;
  const shW = Math.max(dist(P(5), P(6)), 0.02);
  const face = ok(0) ? P(0) : [1, 2].some(ok) ? P(ok(1) ? 1 : 2) : null;
  let best = 0;
  for (const [w, e] of [[9, 7], [10, 8]]) {
    if (!ok(w)) continue;
    let s = 0;
    if (ok(e) && K[w][1] < K[e][1]) s += 0.5;            // 手腕高於手肘
    if (face && dist(P(w), face) < 1.3 * shW) s += 0.5;   // 手靠近臉
    best = Math.max(best, s);
  }
  if (ok(9) && ok(10) && dist(P(9), P(10)) < 0.6 * shW && best >= 0.5) best += 0.3;   // 雙手一起拿著
  return best;
}

function pickShooter(people, aspect) {
  if (!people.length) return null;
  if (people.length === 1) return people[0];
  const maxA = Math.max(...people.map((p) => (p.box[2] - p.box[0]) * (p.box[3] - p.box[1])));
  let best = null, bs = -1;
  for (const p of people) {
    const sz = ((p.box[2] - p.box[0]) * (p.box[3] - p.box[1])) / maxA;
    const s = phoneScore(p, aspect) + 0.2 * sz;
    if (s > bs) { bs = s; best = p; }
  }
  return best;
}
