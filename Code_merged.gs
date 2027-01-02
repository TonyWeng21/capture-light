/* Capture Light 收資料程式（合併版）
   上半是原本的程式，只在 doPost、doGet 開頭各加一行；下半是新網頁「暗箱」的紀錄。

   1. 在 Apps Script 全選原本的內容，用這整份蓋掉，存檔
   2. 上方函式選 clSetup → 執行，試算表會多出「暗箱_」開頭的 5 張表
   3. 部署 → 管理部署作業 → 鉛筆 → 版本選「新版本」→ 部署（不要按「新增部署作業」，網址才不會變）

   暗箱的紀錄不存照片，也不存姓名。想拿掉某一座暗箱：在「暗箱_資料」把那一列的「顯示」改成 0。 */

/**
 * Capture Light｜Google Apps Script 收資料程式
 *
 * 用法（詳見 README）：
 *   1. 新增一個 Google 試算表 → 擴充功能 → Apps Script
 *   2. 把這整個檔案貼上，取代原本的內容，按儲存
 *   3. 部署 → 新增部署作業 → 類型選「網頁應用程式」
 *      執行身分：我　／　誰可以存取：所有人
 *   4. 把拿到的 .../exec 網址貼到 config.js 的 ENDPOINT
 *
 * 每拍一張：照片存到雲端硬碟資料夾 PHOTO_FOLDER，資料寫進工作表 SHEET_NAME 的一列。
 */
const SHEET_NAME = 'records';
const PHOTO_FOLDER = 'CaptureLight_photos';
const SIDE_FOLDER = 'CaptureLight_side';   // 側拍照片（原始）
const SIDE_YOLO_FOLDER = 'CaptureLight_side_yolo';   // 側拍照片（畫上 YOLO 骨架）
const SIDE_SKEL_FOLDER = 'CaptureLight_side_skeleton';   // 只有骨架（黑底、無文字）
const SIDE_VIDEO_FOLDER = 'CaptureLight_side_video';     // 掃碼到快門的全程側拍影片

const HEADERS = [
  '紀錄ID', '拍攝時間', '觀測點', '觀測點名稱', '開口', '開口名稱', '開口高度(cm)',
  '自評姿勢', '拍攝方向(°,北=0順時針)', '仰角(°,上為正)', '傾斜(°)', '方向來源',
  '縮放倍率', '照片方向',
  '使用者session', '第幾張', '照片連結', '照片寬', '照片高', '裝置', '原始感測(JSON)', '收到時間',
  '側拍照片連結', '側拍時間差(ms)',
  '側拍姿態(YOLO)', '膝角(°)', '髖角(°)', '軀幹前傾(°)', '手腕離地(cm)', '眼睛離地(cm)', '偵測信心', '骨架點(JSON)', '側拍骨架圖連結', '純骨架圖連結', '側拍影片連結', '影片長度(秒)', '快門在影片第幾秒', '骨架影片連結', '純骨架影片連結',
];
const COL_SIDE = HEADERS.indexOf('側拍照片連結') + 1;
const SCAN_ACTIVE_MS = 2 * 60 * 1000;   // 掃 QR code 後，側拍站最多等幾分鐘（沒拍就自動回到待機）

// ---------- 掃碼紀錄（暫存在快取，不寫進試算表）----------
function readScans_() {
  try { return JSON.parse(CacheService.getScriptCache().get('cl_scans') || '{}'); } catch (e) { return {}; }
}
function writeScans_(s) {
  const now = Date.now();
  for (const k in s) if (now - s[k] > SCAN_ACTIVE_MS) delete s[k];
  CacheService.getScriptCache().put('cl_scans', JSON.stringify(s), 600);
  return Object.keys(s).length;
}
// 快門訊號：手機按下快門的瞬間就送來（照片稍後才上傳），側拍站馬上鎖定那一格畫面
function readShutters_() {
  try { return JSON.parse(CacheService.getScriptCache().get('cl_shutters') || '{}'); } catch (e) { return {}; }
}
function recentShutters_() {
  const s = readShutters_(), now = Date.now();
  return Object.keys(s).filter((k) => now - s[k].r < 120000).map((k) => ({ id: k, clientTime: s[k].t }));
}
function activeScans_() {   // 只讀不寫（doGet 沒有上鎖）
  const s = readScans_(), now = Date.now();
  return Object.keys(s).filter((k) => now - s[k] <= SCAN_ACTIVE_MS).length;
}
function scanRemainSec_() {  // 最晚那一筆還要等幾秒
  const s = readScans_(), now = Date.now();
  let m = 0;
  for (const k in s) m = Math.max(m, SCAN_ACTIVE_MS - (now - s[k]));
  return Math.max(0, Math.round(m / 1000));
}

function doPost(e) {
  const cl = clPost(e); if (cl) return cl;   // 新網頁「暗箱」的紀錄，在檔案最下面
  // 影片檔案大，先存檔（不佔鎖），寫試算表時才上鎖
  let pre = null;
  try { pre = JSON.parse(e.postData.contents); } catch (err) {}
  if (pre && pre.type === 'sideVideo') return saveSideVideo_(pre);
  if (pre && pre.type === 'focus') return saveFocus_(pre);       // 新網頁：第一眼聚焦（focus.html / focus_live.html）
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.type === 'side') return saveSide_(d);
    if (d.type === 'followup') return saveFollowup_(d);
    if (d.type === 'shutter') {
      const s = readShutters_(), now = Date.now();
      for (const k in s) if (now - s[k].r > 120000) delete s[k];
      if (d.id && d.clientTime) s[String(d.id).slice(0, 80)] = { t: d.clientTime, r: now };
      CacheService.getScriptCache().put('cl_shutters', JSON.stringify(s), 600);
      return json_({ ok: true });
    }
    if (d.type === 'scanCancel') {               // 使用者按「先不要」：從等待名單移除
      const s = readScans_();
      if (d.session && s[d.session]) { delete s[d.session]; writeScans_(s); }
      return json_({ ok: true });
    }
    if (d.type === 'clearScans') {               // 側拍站按「結束側拍」
      CacheService.getScriptCache().remove('cl_scans');
      return json_({ ok: true, active: 0 });
    }
    if (d.type === 'scan') {                     // 有人掃了 QR code → 通知側拍站開始側拍
      const s = readScans_();
      if (d.session) s[String(d.session).slice(0, 64)] = Date.now();
      return json_({ ok: true, active: writeScans_(s) });
    }
    if (!d.id || !d.image) return json_({ ok: false, error: 'missing id or image' });

    const sheet = getSheet_();

    // 同一筆重送時不要重複寫入
    const last = sheet.getLastRow();
    if (last > 1) {
      const ids = sheet.getRange(2, 1, last - 1, 1).getValues().flat();
      if (ids.indexOf(d.id) !== -1) return json_({ ok: true, id: d.id, duplicate: true });
    }

    // 照片 → 雲端硬碟
    const base64 = String(d.image).split(',')[1];
    const blob = Utilities.newBlob(Utilities.base64Decode(base64), 'image/jpeg', d.id + '.jpg');
    const file = getFolder_().createFile(blob);

    const o = d.orientation || {};
    CacheService.getScriptCache().put('cl_last', String(last + 1), 21600);   // 給側拍站快速判斷有沒有新紀錄
    sheet.appendRow([
      d.id,
      d.clientTime ? new Date(d.clientTime) : '',
      d.point || '', d.pointName || '',
      d.opening || '', d.openingLabel || '', d.openingHeightCm == null ? '' : d.openingHeightCm,
      d.posture || '',
      num_(o.heading), num_(o.elevation), num_(o.roll), o.source || '',
      d.zoom || 1, ({ square: '正方形', landscape: '橫', portrait: '直' })[d.photoOrientation] || '',
      d.session || '', d.shot || '',
      file.getUrl(), d.width || '', d.height || '',
      String(d.userAgent || '').slice(0, 200),
      JSON.stringify({ orientation: o, screen: d.screen || null, zoomMode: d.zoomMode, photoRotated: d.photoRotated }),
      new Date(),
    ]);
    // 這個人拍完了 → 從「等待拍照」名單移除
    const s = readScans_();
    if (d.session && s[d.session]) { delete s[d.session]; writeScans_(s); }
    return json_({ ok: true, id: d.id });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// 側拍站（side.html）送來的照片：存到 SIDE_FOLDER，連結寫回同一筆紀錄那一列
function saveSide_(d) {
  if (!d.recordId || !d.image) return json_({ ok: false, error: 'missing recordId or image' });
  const sheet = getSheet_();
  const last = sheet.getLastRow();
  if (last < 2) return json_({ ok: false, error: 'no records' });
  const ids = sheet.getRange(2, 1, last - 1, 1).getValues().flat();
  const i = ids.indexOf(d.recordId);
  if (i === -1) return json_({ ok: false, error: 'record not found' });
  const row = i + 2;
  if (sheet.getRange(row, COL_SIDE).getValue()) return json_({ ok: true, duplicate: true });
  const base64 = String(d.image).split(',')[1];
  const blob = Utilities.newBlob(Utilities.base64Decode(base64), 'image/jpeg', d.recordId + '_side.jpg');
  const file = getFolder_(SIDE_FOLDER).createFile(blob);
  let yoloUrl = '';
  if (d.imageYolo) {
    const yb = Utilities.newBlob(Utilities.base64Decode(String(d.imageYolo).split(',')[1]), 'image/jpeg', d.recordId + '_side_yolo.jpg');
    yoloUrl = getFolder_(SIDE_YOLO_FOLDER).createFile(yb).getUrl();
  }
  let skelUrl = '';
  if (d.imageSkeleton) {
    const sb = Utilities.newBlob(Utilities.base64Decode(String(d.imageSkeleton).split(',')[1]), 'image/png', d.recordId + '_skeleton.png');
    skelUrl = getFolder_(SIDE_SKEL_FOLDER).createFile(sb).getUrl();
  }
  const p = d.pose || {};
  sheet.getRange(row, COL_SIDE, 1, 12).setValues([[
    file.getUrl(), d.dtMs == null ? '' : d.dtMs,
    p.posture || (d.pose ? '' : '未偵測到人'),
    num_(p.kneeAngle), num_(p.hipAngle), num_(p.torsoLean),
    num_(p.wristCm), num_(p.eyeCm), num_(p.score),
    p.keypoints ? JSON.stringify(p.keypoints) : '',
    yoloUrl, skelUrl,
  ]]);
  return json_({ ok: true, recordId: d.recordId });
}

// 直接打開 .../exec：確認部署成功
// .../exec?action=since&after=列號：側拍站用來查詢有沒有新的拍照紀錄
function doGet(e) {
  const cl = clGet(e); if (cl) return cl;     // 新網頁「暗箱」來讀資料
  const p = (e && e.parameter) || {};
  if (p.action === 'time') return json_({ ok: true, now: Date.now() });   // 對時用
  if (p.action === 'since') {
    const after0 = Number(p.after);
    const cachedLast = Number(CacheService.getScriptCache().get('cl_last') || 0);
    // 沒有新紀錄時不讀試算表，只回報掃碼狀態（側拍站每幾秒就問一次）
    if (after0 >= 1 && cachedLast && cachedLast <= after0) {
      return json_({ ok: true, last: after0, items: [], active: activeScans_(), remainSec: scanRemainSec_(), shutters: recentShutters_() });
    }
    const sheet = getSheet_();
    const last = sheet.getLastRow();
    const after = Number(p.after);
    if (!(after >= 1)) return json_({ ok: true, last: last, items: [], active: activeScans_(), remainSec: scanRemainSec_(), shutters: recentShutters_() });   // 第一次：只回傳目前最後一列
    const items = [];
    if (last > after) {
      const from = Math.max(after + 1, last - 19);
      const vals = sheet.getRange(from, 1, last - from + 1, 2).getValues();
      vals.forEach((v, k) => items.push({
        row: from + k, id: v[0],
        clientTime: v[1] instanceof Date ? v[1].toISOString() : String(v[1]),
      }));
    }
    return json_({ ok: true, last: last, items: items, active: activeScans_(), remainSec: scanRemainSec_(), shutters: recentShutters_() });
  }
  return json_({ ok: true, message: 'Capture Light 收資料程式運作中' });
}

function saveSideVideo_(d) {
  if (!d.recordId || !d.video) return json_({ ok: false, error: 'missing' });
  const ext = d.ext === 'mp4' ? 'mp4' : 'webm';
  const kind = d.kind === 'yolo' || d.kind === 'skeleton' ? d.kind : 'raw';
  const suffix = { raw: '_side', yolo: '_side_yolo', skeleton: '_side_skeleton' }[kind];
  const blob = Utilities.newBlob(Utilities.base64Decode(String(d.video).split(',')[1]), ext === 'mp4' ? 'video/mp4' : 'video/webm', d.recordId + suffix + '.' + ext);
  const url = getFolder_(SIDE_VIDEO_FOLDER).createFile(blob).getUrl();
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const sheet = getSheet_();
    const last = sheet.getLastRow();
    const ids = last > 1 ? sheet.getRange(2, 1, last - 1, 1).getValues().flat() : [];
    const i = ids.indexOf(d.recordId);
    if (i === -1) return json_({ ok: false, error: 'record not found', url: url });
    if (kind === 'raw') {
      const col = HEADERS.indexOf('側拍影片連結') + 1;
      sheet.getRange(i + 2, col, 1, 3).setValues([[url, d.durationSec == null ? '' : d.durationSec, d.shutterAtSec == null ? '' : d.shutterAtSec]]);
    } else {
      sheet.getRange(i + 2, HEADERS.indexOf(kind === 'yolo' ? '骨架影片連結' : '純骨架影片連結') + 1).setValue(url);
    }
    return json_({ ok: true });
  } finally {
    lock.releaseLock();
  }
}

// 想知道後續設計的人留下的 Email（另一個工作表，不和照片紀錄放在一起）
function saveFollowup_(d) {
  const email = String(d.email || '').trim().slice(0, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json_({ ok: false, error: 'bad email' });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName('followup');
  if (!sh) {
    sh = ss.insertSheet('followup');
    sh.appendRow(['留下時間', 'Email', '語言', '觀測點']);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, 4).setFontWeight('bold').setBackground('#f3f3f3');
  }
  sh.appendRow([new Date(), email, d.lang || '', d.point || '']);
  return json_({ ok: true });
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);
  if (sh.getLastRow() === 0) {
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
  }
  // 舊的工作表：補上新增的欄位標題（例如側拍欄位）
  const head = sh.getRange(1, 1, 1, HEADERS.length);
  const cur = head.getValues()[0];
  if (cur.some((v, i) => v !== HEADERS[i])) {   // 只有標題不對時才寫入（側拍站常常讀取，不要每次都寫）
    head.setValues([HEADERS]);
    head.setFontWeight('bold').setBackground('#f3f3f3');
  }
  return sh;
}

function getFolder_(name) {
  name = name || PHOTO_FOLDER;
  const it = DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : DriveApp.createFolder(name);
}

function num_(v) {
  return typeof v === 'number' && isFinite(v) ? Math.round(v * 10) / 10 : '';
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// 部署前可以先在編輯器裡執行這個函式：會要求授權，並建立工作表與資料夾
function setup() {
  getSheet_();
  getFolder_();
  getFolder_(SIDE_FOLDER);
  getFolder_(SIDE_YOLO_FOLDER);
  getFolder_(SIDE_SKEL_FOLDER);
  getFolder_(SIDE_VIDEO_FOLDER);
}

// ===== 第一眼聚焦（focus.html）：獨立工作表 focus + 資料夾 CaptureLight_focus =====
const FOCUS_HEADERS = ['收到時間', '手機時間', 'session', '第幾張', '觀測點', '姿態', '手機仰角β', '手機側傾γ',
  '第一眼X', '第一眼Y', '範圍半徑', '第一次點擊(ms)', '完成時間(ms)', '預測X', '預測Y', '預測半徑',
  '一致', '距離', '程式評分百分位', '主體醒目度', '色彩飽和度', '明暗對比', '構圖線條', '權重(JSON)', '預測圖24x24(JSON)', '照片連結', 'UA', '模式', '第一眼與程式一致', '預測框(JSON)', '畫面顯示框(JSON)', '引導方式', '快門時接近程度'];
function saveFocus_(d) {
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sh = ss.getSheetByName('focus');
    if (!sh) { sh = ss.insertSheet('focus'); sh.appendRow(FOCUS_HEADERS); sh.setFrozenRows(1); }
    else if (sh.getLastColumn() < FOCUS_HEADERS.length || sh.getRange(1, FOCUS_HEADERS.length).getValue() !== FOCUS_HEADERS[FOCUS_HEADERS.length - 1]) {
      sh.getRange(1, 1, 1, FOCUS_HEADERS.length).setValues([FOCUS_HEADERS]);   // 舊的 focus 工作表：補上新欄位標題
    }
    let url = '';
    if (d.image) {
      const b = Utilities.newBlob(Utilities.base64Decode(d.image.split(',')[1]), 'image/jpeg',
        'focus_' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyyMMdd_HHmmss') + '_' + d.session + '_' + d.shot + '.jpg');
      url = focusFolder_().createFile(b).getUrl();
    }
    const cue = (k) => { const c = (d.cues || []).filter(x => x.key === k)[0]; return c ? c.raw : ''; };
    sh.appendRow([new Date(), d.clientTime, d.session, d.shot, d.point, d.posture, focusNum_(d.tiltBeta), focusNum_(d.tiltGamma),
      d.userX, d.userY, d.userR, d.firstTapMs, d.adjustMs, d.predX, d.predY, d.predR,
      d.hit === true ? '是' : d.hit === false ? '否' : '', d.dist, d.pct, cue('subject'), cue('color'), cue('light'), cue('line'),
      JSON.stringify(d.weights || {}), JSON.stringify(d.predGrid || []), url, d.ua,
      d.mode || 'mark', d.agree === true ? '是' : d.agree === false ? '否' : '', JSON.stringify(d.predBox || ''), JSON.stringify(d.shownBox || ''),
      ({ frame: '框景・紅框', stars: '點綴・星星', shake: '遮擋・震動模糊', mosaic: '遮擋・馬賽克', spot: '遮擋・聚光', critters: '點綴・小精靈', none: '無引導' })[d.fx] || '', d.nearAtShot == null ? '' : d.nearAtShot]);
    return focusJson_({ ok: true });
  } catch (err) { return focusJson_({ ok: false, error: String(err) }); }
  finally { lock.releaseLock(); }
}

function focusFolder_() {
  const it = DriveApp.getFoldersByName('CaptureLight_focus');
  return it.hasNext() ? it.next() : DriveApp.createFolder('CaptureLight_focus');
}
function focusNum_(v) { return typeof v === 'number' && isFinite(v) ? Math.round(v * 10) / 10 : ''; }
function focusJson_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }


// =====================================================================
// 新網頁「暗箱」（demo_attention.html）：使用紀錄、看的東西、使用時間、統計
// =====================================================================
var CL_ID = '1MYhzQKjVh2CgVPtPpWQKCd9JgAZ13UZJlaydmr7R8Tg';   // 你的試算表
var CL_KIND = ["船", "橋", "招牌", "房子", "山", "樹", "人", "水面", "太陽、燈", "桅杆、燈塔", "堤防", "天空", "其他"];
var CL_TAB = {
  use: ['暗箱_使用紀錄', ["編號", "日期時間", "QR點", "做到最後", "第一眼（封住）", "第二眼主體", "第二眼其他", "暗箱外觀", "醒目度", "推出幾塊", "退入幾塊", "切幾刀", "屋頂斜度", "主色", "轉身角度", "眼睛高度", "蹲低公分", "海報構圖", "海報配色", "有存海報", "總秒數"]],
  see: ['暗箱_看的東西', ["編號", "日期時間", "QR點", "哪一眼", "AI猜的", "AI把握", "AI第二猜", "AI第三猜", "AI看到的細項", "人的答案", "怎麼確認", "AI猜對", "照片左右位置", "照片上下位置", "那裡的顏色"]],
  time: ['暗箱_使用時間', ["編號", "日期時間", "QR點", "做到最後", "停在哪一步", "總秒數", "開場", "拍第一眼", "第一眼：點一個", "在暗箱裡", "第二眼：點想看的", "你看的是什麼", "3D 暗箱", "依據", "海報", "看結果", "看大家看到哪裡"]]
};
var CL_BOX = ['時間', '顯示', '顏色', '看的是什麼', '暗箱資料'], CL_HEX = /^#[0-9a-f]{6}$/i;

/* 是新網頁送來的才處理，其他的回傳 null，交給你原本的程式 */
function clPost(e) {
  var t = e && e.postData && e.postData.contents, q;
  if (!t || t.length > 12000) return null;
  try { q = JSON.parse(t); } catch (x) { return null; }
  if (!q || !((q.k === 'time' && q.rows) || q.v === 3)) return null;
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    if (q.k === 'time') clRecord_(q);
    else { var r = clClean_(q); clTab_('暗箱_資料', CL_BOX).appendRow([new Date(), 1, r.c, r.o.map(function (k) { return CL_KIND[k]; }).join('、'), JSON.stringify(r)]); }
    return clOut_({ ok: true });
  } catch (x) { console.error(x); return clOut_({ ok: false }); } finally { lock.releaseLock(); }
}
function clGet(e) {
  var k = e && e.parameter && e.parameter.k;
  if (k === 'time') {
    var H = CL_TAB.time[1], t = clTab_(CL_TAB.time[0], H), m = t.getLastRow(), a = Math.max(2, m - 1999);
    if (m < 2) return clOut_([]);
    return clOut_(t.getRange(a, 1, m - a + 1, H.length).getValues().filter(function (r) { return typeof r[2] === 'number'; }).map(function (r) {
      var st = {}; H.slice(6).forEach(function (s, i) { if (r[6 + i] !== '') st[s] = Number(r[6 + i]); });
      return { d: r[1], qr: r[2], done: Number(r[3]), end: r[4], total: Number(r[5]), st: st };
    }));
  }
  if (k === 'box') {
    var h = clTab_('暗箱_資料', CL_BOX), n = h.getLastRow(), from = Math.max(2, n - 299);
    if (n < 2) return clOut_([]);
    return clOut_(h.getRange(from, 1, n - from + 1, 5).getValues().filter(function (r) { return String(r[1]) !== '0' && r[4]; }).map(function (r) { return JSON.parse(r[4]); }).slice(-200));
  }
  return null;
}
function clOut_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function clBook_() { var s = SpreadsheetApp.getActiveSpreadsheet(); return s && s.getId() === CL_ID ? s : SpreadsheetApp.openById(CL_ID); }
function clTab_(name, head) {
  var s = clBook_(), h = s.getSheetByName(name);
  if (!h) { h = s.insertSheet(name); h.appendRow(head); h.setFrozenRows(1); }
  return h;
}
function clN_(v, a, b) { v = Number(v); if (!isFinite(v)) throw new Error('bad'); return Math.max(a, Math.min(b, v)); }
function clHex_(c, d) { if (CL_HEX.test(c)) return c; if (d) return d; throw new Error('bad'); }
function clCell_(v, i) {
  if (i === 1) { var d = new Date(v); return isNaN(d) ? new Date() : d; }
  if (typeof v === 'number' && isFinite(v)) return v;
  v = String(v == null ? '' : v).slice(0, 60);
  return /^[=+\-@\t]/.test(v) ? "'" + v : v;
}
function clPut_(k, id, rows) {
  var head = CL_TAB[k][1], h = clTab_(CL_TAB[k][0], head), n = h.getLastRow(), at = [];
  rows = rows.slice(0, 4).map(function (r) { if (!Array.isArray(r) || r.length !== head.length || r[0] !== id) throw new Error('bad'); return r.map(clCell_); });
  if (n > 1) { var from = Math.max(2, n - 1199), ids = h.getRange(from, 1, n - from + 1, 1).getValues(); ids.forEach(function (q, i) { if (q[0] === id) at.push(from + i); }); }
  rows.forEach(function (r, i) { if (at[i]) h.getRange(at[i], 1, 1, r.length).setValues([r]); else h.appendRow(r); });
}
function clRecord_(q) {
  if (!/^[a-z0-9]{8,24}$/.test(q.id)) throw new Error('bad');
  clPut_('use', q.id, [q.rows.use]); clPut_('time', q.id, [q.rows.time]); if (q.rows.see.length) clPut_('see', q.id, q.rows.see);
}
function clClean_(r) {
  var c = clHex_(r.c);
  return {
    v: 3, c: c, f: clN_(r.f, 0, 1), rf: clN_(r.rf || 0, -.45, .45),
    k: (r.k || []).slice(0, 3).map(function (x) { return clHex_(x, c); }),
    q: (r.q || []).slice(0, 14).map(function (q) { return [clN_(q[0], -3, 3), clN_(q[1], -3, 3), clN_(q[2], -3, 3), clN_(q[3], -3, 3), clN_(q[4], -.5, .7), clHex_(q[5], c)]; }),
    l: (r.l || []).slice(0, 4).map(function (q) { return [clN_(q[0], -1, 1), clN_(q[1], -1, 1), clN_(q[2], -1, 1)]; }),
    b: (r.b || []).slice(0, 4).map(function (x) { return clN_(x, -1, 1); }),
    o: r.o.slice(0, 4).map(function (x) { return Math.floor(clN_(x, 0, CL_KIND.length - 1)); }),
    a: clN_(r.a, -3.2, 3.2), p: r.p.slice(0, 3).map(function (q) { return [clN_(q[0], -3.2, 3.2), clN_(q[1], -1, 1.4)]; }),
    h: clN_(r.h, .35, 1.6), ps: ['me', 'stand', 'sit', 'squat', 'lie'].indexOf(r.ps) < 0 ? 'me' : r.ps,
    y: clN_(r.y, -7, 7), s: Math.floor(clN_(r.s, -2147483648, 2147483647)),
    m: (r.m || []).slice(0, 3).map(function (q) { return [Math.floor(clN_(q[0], 0, 6)), clHex_(q[1])]; }),
    x: clN_(r.x, -49, 96), z: clN_(r.z, -140, 62), t: clN_(r.t, 0, 180), d: clN_(r.d, 0, 120), qr: clN_(r.qr || 1, 1, 3)
  };
}

/* 執行一次就好：建立幾張表和統計。再執行也不會動到收到的資料，只會重寫統計 */
function clSetup() {
  for (var k in CL_TAB) { var t = clTab_(CL_TAB[k][0], CL_TAB[k][1]); clHead_(t.getRange(1, 1, 1, CL_TAB[k][1].length)); t.getRange('B2:B').setNumberFormat('yyyy/mm/dd hh:mm'); }
  clHead_(clTab_('暗箱_資料', CL_BOX).getRange(1, 1, 1, 5));
  var b = clBook_(), s = b.getSheetByName('暗箱_統計') || b.insertSheet('暗箱_統計'), R = CL_STAT.length;
  s.clear(); s.getRange(1, 1, R, 8).setNumberFormats(CL_FMT.map(function (r) { return r.map(function (f) { return f || 'General'; }); })).setValues(CL_STAT);
  s.getRange(1, 1).setFontSize(18).setFontWeight('bold');
  CL_HEADS.forEach(function (r) { clHead_(s.getRange(r, 1, 1, CL_STAT[r - 1].filter(String).length)); });
  s.getRange(1, 2, R, 7).setHorizontalAlignment('right'); s.setColumnWidth(1, 220);
}
function clHead_(g) { g.setBackground('#1f1f1f').setFontColor('#ffffff').setFontWeight('bold').setWrap(true); }
var CL_HEADS = [4, 16, 33, 47];
var CL_FMT = [["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "0", "", "", "", "", "", ""], ["", "0", "", "", "", "", "", ""], ["", "0%", "", "", "", "", "", ""], ["", "0", "", "", "", "", "", ""], ["", "0", "", "", "", "", "", ""], ["", "0", "", "", "", "", "", ""], ["", "0", "", "", "", "", "", ""], ["", "0%", "", "", "", "", "", ""], ["", "0%", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "0", "0", "0", "0%"], ["", "0", "0", "0", "", "0", "0", "0%"], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "0", "0.0", "0.0", "0", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "", "", "", "", "", "", ""], ["", "0", "0%", "0", "0", "0", "", ""], ["", "0", "0%", "0", "0", "0", "", ""], ["", "0", "0%", "0", "0", "0", "", ""]];
var CL_STAT = [
  ["Capture Light 使用統計", "", "", "", "", "", "", ""],
  ["自動計算，不用填。只算從 QR 點 1、2、3 進來的人。", "", "", "", "", "", "", ""],
  ["", "", "", "", "", "", "", ""],
  ["整體", "數字", "", "", "", "", "", ""],
  ["使用次數", "=COUNT('暗箱_使用紀錄'!$C$2:$C)", "", "", "", "", "", ""],
  ["做到最後", "=COUNTIFS('暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$D$2:$D,1)", "", "", "", "", "", ""],
  ["完成率", "=IF(B5=0,\"\",B6/B5)", "", "", "", "", "", ""],
  ["一次用多久（中位數，秒）", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF(ISNUMBER('暗箱_使用時間'!$F$2:$F),'暗箱_使用時間'!$F$2:$F))),\"\"))", "", "", "", "", "", ""],
  ["一次用多久（平均，秒）", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$F$2:$F,'暗箱_使用時間'!$C$2:$C,\">0\"),\"\")", "", "", "", "", "", ""],
  ["平均轉身（度）", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\"),\"\")", "", "", "", "", "", ""],
  ["平均蹲低（公分）", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$Q$2:$Q,'暗箱_使用紀錄'!$C$2:$C,\">0\"),\"\")", "", "", "", "", "", ""],
  ["存了海報的比例", "=IF(B5=0,\"\",COUNTIFS('暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$T$2:$T,1)/B5)", "", "", "", "", "", ""],
  ["AI 第一次就猜對", "=IFERROR(COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$L$2:$L,1)/COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$L$2:$L,\">=0\"),\"\")", "", "", "", "", "", ""],
  ["", "", "", "", "", "", "", ""],
  ["大家看到什麼", "", "", "", "", "", "", ""],
  ["東西", "第一眼\n（被封住）", "第二眼\n主體", "第二眼\n全部", "看它時\n平均轉身", "AI 猜過\n幾次", "AI 猜對\n幾次", "AI 準確率"],
  ["船", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A17)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A17)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A17)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A17),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A17)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A17,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F17=0,\"\",G17/F17)"],
  ["橋", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A18)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A18)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A18)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A18),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A18)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A18,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F18=0,\"\",G18/F18)"],
  ["招牌", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A19)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A19)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A19)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A19),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A19)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A19,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F19=0,\"\",G19/F19)"],
  ["房子", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A20)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A20)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A20)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A20),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A20)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A20,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F20=0,\"\",G20/F20)"],
  ["山", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A21)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A21)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A21)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A21),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A21)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A21,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F21=0,\"\",G21/F21)"],
  ["樹", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A22)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A22)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A22)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A22),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A22)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A22,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F22=0,\"\",G22/F22)"],
  ["人", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A23)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A23)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A23)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A23),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A23)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A23,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F23=0,\"\",G23/F23)"],
  ["水面", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A24)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A24)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A24)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A24),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A24)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A24,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F24=0,\"\",G24/F24)"],
  ["太陽、燈", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A25)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A25)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A25)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A25),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A25)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A25,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F25=0,\"\",G25/F25)"],
  ["桅杆、燈塔", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A26)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A26)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A26)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A26),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A26)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A26,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F26=0,\"\",G26/F26)"],
  ["堤防", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A27)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A27)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A27)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A27),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A27)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A27,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F27=0,\"\",G27/F27)"],
  ["天空", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A28)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A28)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A28)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A28),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A28)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A28,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F28=0,\"\",G28/F28)"],
  ["其他", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第一眼\",'暗箱_看的東西'!$J$2:$J,$A29)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼主體\",'暗箱_看的東西'!$J$2:$J,$A29)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$D$2:$D,\"第二眼*\",'暗箱_看的東西'!$J$2:$J,$A29)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,\">0\",'暗箱_使用紀錄'!$F$2:$F,$A29),\"\")", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A29)", "=COUNTIFS('暗箱_看的東西'!$C$2:$C,\">0\",'暗箱_看的東西'!$E$2:$E,$A29,'暗箱_看的東西'!$L$2:$L,1)", "=IF(F29=0,\"\",G29/F29)"],
  ["合計", "=SUM(B17:B29)", "=SUM(C17:C29)", "=SUM(D17:D29)", "", "=SUM(F17:F29)", "=SUM(G17:G29)", "=IF(F30=0,\"\",G30/F30)"],
  ["", "", "", "", "", "", "", ""],
  ["每一步花多久", "", "", "", "", "", "", ""],
  ["步驟", "走到的人", "中位數（秒）", "平均（秒）", "停在這裡\n沒做完", "", "", ""],
  ["開場", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$G$2:$G,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$G$2:$G>0,'暗箱_使用時間'!$G$2:$G))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$G$2:$G,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$G$2:$G,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A34,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["拍第一眼", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$H$2:$H,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$H$2:$H>0,'暗箱_使用時間'!$H$2:$H))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$H$2:$H,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$H$2:$H,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A35,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["第一眼：點一個", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$I$2:$I,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$I$2:$I>0,'暗箱_使用時間'!$I$2:$I))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$I$2:$I,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$I$2:$I,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A36,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["在暗箱裡", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$J$2:$J,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$J$2:$J>0,'暗箱_使用時間'!$J$2:$J))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$J$2:$J,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$J$2:$J,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A37,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["第二眼：點想看的", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$K$2:$K,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$K$2:$K>0,'暗箱_使用時間'!$K$2:$K))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$K$2:$K,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$K$2:$K,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A38,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["你看的是什麼", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$L$2:$L,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$L$2:$L>0,'暗箱_使用時間'!$L$2:$L))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$L$2:$L,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$L$2:$L,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A39,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["3D 暗箱", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$M$2:$M,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$M$2:$M>0,'暗箱_使用時間'!$M$2:$M))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$M$2:$M,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$M$2:$M,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A40,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["依據", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$N$2:$N,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$N$2:$N>0,'暗箱_使用時間'!$N$2:$N))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$N$2:$N,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$N$2:$N,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A41,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["海報", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$O$2:$O,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$O$2:$O>0,'暗箱_使用時間'!$O$2:$O))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$O$2:$O,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$O$2:$O,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A42,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["看結果", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$P$2:$P,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$P$2:$P>0,'暗箱_使用時間'!$P$2:$P))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$P$2:$P,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$P$2:$P,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A43,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["看大家看到哪裡", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$Q$2:$Q,\">0\")", "=ARRAYFORMULA(IFERROR(MEDIAN(IF(ISNUMBER('暗箱_使用時間'!$C$2:$C),IF('暗箱_使用時間'!$Q$2:$Q>0,'暗箱_使用時間'!$Q$2:$Q))),\"\"))", "=IFERROR(AVERAGEIFS('暗箱_使用時間'!$Q$2:$Q,'暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$Q$2:$Q,\">0\"),\"\")", "=COUNTIFS('暗箱_使用時間'!$C$2:$C,\">0\",'暗箱_使用時間'!$E$2:$E,$A44,'暗箱_使用時間'!$D$2:$D,0)", "", "", ""],
  ["", "", "", "", "", "", "", ""],
  ["三個地點", "", "", "", "", "", "", ""],
  ["QR 點", "使用次數", "完成率", "平均秒數", "平均轉身", "平均蹲低", "", ""],
  [1, "=COUNTIFS('暗箱_使用紀錄'!$C$2:$C,$A48)", "=IF(B48=0,\"\",COUNTIFS('暗箱_使用紀錄'!$C$2:$C,$A48,'暗箱_使用紀錄'!$D$2:$D,1)/B48)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$U$2:$U,'暗箱_使用紀錄'!$C$2:$C,$A48),\"\")", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,$A48),\"\")", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$Q$2:$Q,'暗箱_使用紀錄'!$C$2:$C,$A48),\"\")", "", ""],
  [2, "=COUNTIFS('暗箱_使用紀錄'!$C$2:$C,$A49)", "=IF(B49=0,\"\",COUNTIFS('暗箱_使用紀錄'!$C$2:$C,$A49,'暗箱_使用紀錄'!$D$2:$D,1)/B49)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$U$2:$U,'暗箱_使用紀錄'!$C$2:$C,$A49),\"\")", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,$A49),\"\")", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$Q$2:$Q,'暗箱_使用紀錄'!$C$2:$C,$A49),\"\")", "", ""],
  [3, "=COUNTIFS('暗箱_使用紀錄'!$C$2:$C,$A50)", "=IF(B50=0,\"\",COUNTIFS('暗箱_使用紀錄'!$C$2:$C,$A50,'暗箱_使用紀錄'!$D$2:$D,1)/B50)", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$U$2:$U,'暗箱_使用紀錄'!$C$2:$C,$A50),\"\")", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$O$2:$O,'暗箱_使用紀錄'!$C$2:$C,$A50),\"\")", "=IFERROR(AVERAGEIFS('暗箱_使用紀錄'!$Q$2:$Q,'暗箱_使用紀錄'!$C$2:$C,$A50),\"\")", "", ""]
];
