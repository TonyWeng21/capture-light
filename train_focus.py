#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Capture Light — 聚焦判斷的夜間訓練（會持續累積、越學越多）

每次執行會：
  1. 收新資料：
     - inbox/            丟照片進來。同名的 .png 標記（白色＝第一眼）會一起讀；沒有標記的照片先排隊
     - labels/           train.html「匯出訓練資料」的 JSON 丟進來
     - crowd/            網站上傳的紀錄（JSON）：有「使用者選的聚焦圈」或「全景＋拍攝方向」的都會變成標記
     （選用）--teacher deepgaze：用人眼注視資料訓練過的模型，替沒有標記的照片自動標記
  2. 全部資料重新訓練：四種線索的權重、門檻、平滑度（和網頁「連續區域」完全同一套算法）
  3. 用交叉驗證算出「沒看過的照片」上的準確度；比上一版好（或一樣）才發布
  4. 輸出 out/weights.json、out/history.csv、out/report.html；加 --push 會自動推到 GitHub

用法：
  python3 train_focus.py --data ~/CaptureLight-train --repo ~/Project/capture-light [--push] [--teacher deepgaze]
"""
import argparse, base64, csv, datetime as dt, glob, hashlib, io, json, math, os, random, shutil, subprocess, sys, time
import numpy as np
from PIL import Image, ImageDraw

CUES = ['subject', 'color', 'light', 'line', 'center']
CUE_ZH = {'subject': '主體醒目度', 'color': '色彩飽和度', 'light': '明暗對比', 'line': '構圖線條'}
DEFAULT = {'w': {'subject': 1.2, 'color': 1.0, 'light': 1.0, 'line': 0.6, 'center': 0.0}, 'thr': 0.6, 'smooth': 6}
FEAT = 133                                   # 特徵圖長邊：和網頁一致（約每度 2 像素）
SMOOTHS = [0, 2, 4, 6, 8, 10, 12]
THRS = np.round(np.arange(0.30, 0.901, 0.05), 2)
WSTEPS = np.round(np.arange(0, 2.001, 0.1), 1)
IMG_EXT = ('.jpg', '.jpeg', '.png', '.heic', '.webp')
SOURCE_WEIGHT = {'manual': 1.0, 'crowd-circle': 1.0, 'crowd-shot': 0.5, 'teacher': 0.6}   # 越可信的標記，訓練時份量越重


def log(*a):
    print(time.strftime('%H:%M:%S'), *a, flush=True)


def jsround(x):                              # JavaScript 的 Math.round（.5 進位）
    return int(math.floor(x + 0.5))


# ---------------- 特徵：與 focus_live.html / train.html 完全相同 ----------------
def box_blur(a, r):
    """和網頁的 boxBlur 相同：先橫後直，邊緣只平均存在的像素。"""
    if r <= 0:
        return a.astype(np.float32).copy()
    def blur1(x, axis):
        x = np.moveaxis(x, axis, -1)
        n = x.shape[-1]
        c = np.concatenate([np.zeros(x.shape[:-1] + (1,), np.float64), np.cumsum(x, axis=-1, dtype=np.float64)], axis=-1)
        idx = np.arange(n)
        lo, hi = np.clip(idx - r, 0, n), np.clip(idx + r + 1, 0, n)
        out = (c[..., hi] - c[..., lo]) / (hi - lo)
        return np.moveaxis(out, -1, axis)
    return blur1(blur1(a.astype(np.float64), 1), 0).astype(np.float32)


def norm(a):
    mn, mx = float(a.min()), float(a.max())
    return ((a - mn) / ((mx - mn) or 1)).astype(np.float32)


def cs(ch):
    o = np.zeros_like(ch)
    for c, s in [(1, 6), (2, 12), (3, 18)]:
        o += np.abs(box_blur(ch, c) - box_blur(ch, s))
    return o


def feat_size(W, H):
    k = FEAT / max(W, H)
    return max(8, jsround(W * k)), max(8, jsround(H * k))


def color_cue(px):
    # 色彩 v2（MIT1003 1003 張測試後換的）：Lab 顏色對比 + 0.5 × 整張照片裡少見的顏色
    px = px.astype(np.float64)
    lin = np.where(px > 0.04045, ((px + 0.055) / 1.055) ** 2.4, px / 12.92)
    X = (lin @ np.array([0.4124, 0.3576, 0.1805])) / 0.9505
    Y = lin @ np.array([0.2126, 0.7152, 0.0722])
    Z = (lin @ np.array([0.0193, 0.1192, 0.9505])) / 1.089
    f = lambda t: np.where(t > 0.008856, np.cbrt(t), 7.787 * t + 16 / 116)
    fx, fy, fz = f(X), f(Y), f(Z)
    a, b = 500 * (fx - fy), 200 * (fy - fz)
    mx, mn = px.max(-1), px.min(-1); d = mx - mn
    R, G, B = px[..., 0], px[..., 1], px[..., 2]
    hue = np.where(d == 0, 0, np.where(mx == R, ((G - B) / np.maximum(d, 1e-6)) % 6,
          np.where(mx == G, (B - R) / np.maximum(d, 1e-6) + 2, (R - G) / np.maximum(d, 1e-6) + 4))) * 60
    sv = np.where(mx > 0, d / np.maximum(mx, 1e-6), 0)
    q = (np.floor(hue / 30 + 1e-6).astype(int) % 12) * 12 + np.minimum(3, (sv * 4 + 1e-6).astype(int)) * 3 + np.minimum(2, (mx * 3 + 1e-6).astype(int))
    p = np.bincount(q.ravel(), minlength=144) / q.size
    rare = -np.log(p[q] + 1e-4)
    return norm(norm(cs(a)) + norm(cs(b))) + 0.5 * norm(rare)


def center_cue(w, h):
    # 畫面中央：人看照片時習慣先看中間（拍照才用；360 環景沒有中間，App 會關掉）
    x = ((np.arange(w) + .5) / w - .5) / .25
    y = ((np.arange(h) + .5) / h - .5) / .25
    return np.exp(-(y[:, None] ** 2 + x[None, :] ** 2)).astype(np.float32)


def compute_feats(img):
    img = img.convert('RGB')
    w, h = feat_size(*img.size)
    px = np.asarray(img.resize((w, h), Image.BILINEAR), np.float32) / 255
    R, G, B = px[..., 0], px[..., 1], px[..., 2]
    L = (R + G + B) / 3
    med = np.sort(L.ravel())[L.size >> 1]
    csL = norm(cs(L))
    mr, mg, mb = box_blur(R, 30), box_blur(G, 30), box_blur(B, 30)
    light = csL + 0.4 * np.abs(L - med)
    color = color_cue(px)
    subject = np.sqrt((R - mr) ** 2 + (G - mg) ** 2 + (B - mb) ** 2)
    line = np.zeros_like(L)
    line[1:-1, 1:-1] = np.hypot(L[1:-1, 2:] - L[1:-1, :-2], L[2:, 1:-1] - L[:-2, 1:-1])
    F = {'light': norm(box_blur(light, 2)), 'color': norm(box_blur(color, 2)),
         'subject': norm(box_blur(subject, 2)), 'line': norm(box_blur(line, 3)), 'center': center_cue(w, h)}
    # 平滑是線性的：先把每種線索在每個平滑度下算好，訓練時只要相加
    FS = np.stack([np.stack([box_blur(F[k], s).ravel() for k in CUES]) for s in SMOOTHS]).astype(np.float32)   # (平滑, 線索, 像素)
    return w, h, FS


# ---------------- 資料集 ----------------
class Dataset:
    def __init__(self, root):
        self.root = root
        for d in ['inbox', 'labels', 'crowd', 'dataset', 'out', 'done']:
            os.makedirs(os.path.join(root, d), exist_ok=True)
        self.dir = os.path.join(root, 'dataset')

    def has(self, key):
        return os.path.exists(os.path.join(self.dir, key + '.npz'))

    def add(self, key, img, mask_img_or_arr, source, note=''):
        """mask：PIL 圖（白＝第一眼）或已是特徵解析度的 0/1 陣列。同一張照片新的標記會蓋掉舊的。"""
        w, h, FS = compute_feats(img)
        if isinstance(mask_img_or_arr, np.ndarray):
            m = mask_img_or_arr.reshape(h, w)
        else:
            m = np.asarray(mask_img_or_arr.convert('L').resize((w, h), Image.BILINEAR)) > 100
        m = m.astype(np.uint8)
        if m.sum() == 0 or m.sum() == m.size:
            return False
        thumb = img.convert('RGB'); thumb.thumbnail((240, 240))
        buf = io.BytesIO(); thumb.save(buf, 'JPEG', quality=70)
        np.savez_compressed(os.path.join(self.dir, key + '.npz'), FS=FS, mask=m.ravel(), w=w, h=h, source=source,
                            note=note, thumb=np.frombuffer(buf.getvalue(), np.uint8), added=dt.datetime.now().isoformat())
        return True

    def load(self):
        items = []
        for f in sorted(glob.glob(os.path.join(self.dir, '*.npz'))):
            z = np.load(f, allow_pickle=False)
            items.append({'key': os.path.basename(f)[:-4], 'FS': z['FS'], 'mask': z['mask'].astype(bool), 'w': int(z['w']), 'h': int(z['h']),
                          'source': str(z['source']), 'thumb': bytes(z['thumb']), 'added': str(z['added'])})
        return items


def key_of(data):
    return hashlib.sha1(data).hexdigest()[:16]


def decode_dataurl(s):
    return base64.b64decode(s.split(',', 1)[1])


def ingest_inbox(ds, teacher):
    """inbox/ 的照片：有同名 .png 標記就收；沒有的交給 teacher；都沒有就留著等標記。"""
    added = waiting = 0
    inbox = os.path.join(ds.root, 'inbox')
    for f in sorted(os.listdir(inbox)):
        p = os.path.join(inbox, f)
        stem, ext = os.path.splitext(f)
        if ext.lower() not in IMG_EXT or stem.endswith('_mask'):
            continue
        mask_p = next((os.path.join(inbox, stem + s) for s in ['_mask.png', '.mask.png'] if os.path.exists(os.path.join(inbox, stem + s))), None)
        raw = open(p, 'rb').read()
        try:
            img = Image.open(io.BytesIO(raw)); img.load()
        except Exception as e:
            log('  無法讀取', f, e); continue
        k = 'in-' + key_of(raw)
        ok = False
        if mask_p:
            ok = ds.add(k, img, Image.open(mask_p), 'manual', f)
        elif teacher:
            m = teacher(img)
            ok = m is not None and ds.add(k, img, m, 'teacher', f)
        else:
            waiting += 1
            continue
        if ok:
            added += 1
            for q in [p] + ([mask_p] if mask_p else []):
                shutil.move(q, os.path.join(ds.root, 'done', os.path.basename(q)))
    return added, waiting


def ingest_labels(ds):
    """train.html 匯出的 JSON：每張照片＋你塗的第一眼。"""
    added = 0
    for f in sorted(glob.glob(os.path.join(ds.root, 'labels', '*.json'))):
        try:
            j = json.load(open(f, encoding='utf-8'))
        except Exception as e:
            log('  無法讀取', f, e); continue
        for it in j.get('items', []):
            if not it.get('mask'):
                continue
            raw = decode_dataurl(it['img'])
            img = Image.open(io.BytesIO(raw)); img.load()
            w, h = feat_size(*img.size)
            m = np.frombuffer(it['mask'].encode(), np.uint8) - 48
            if (w, h) != (it.get('fw'), it.get('fh')) or m.size != w * h:      # 解析度對不上就重新縮放標記
                m = np.asarray(Image.fromarray((m.reshape(it['fh'], it['fw']) * 255).astype(np.uint8)).resize((w, h), Image.NEAREST)) > 0
            # 同一張照片重新標過：key 包含標記內容，舊的保留、新的也收（之後以新的為主）
            k = 'tr-' + key_of(raw)
            if ds.add(k, img, np.asarray(m, np.uint8), 'manual', it.get('id', '')):
                added += 1
        shutil.move(f, os.path.join(ds.root, 'done', os.path.basename(f)))
    return added


def ingest_crowd(ds):
    """網站上傳的紀錄（每筆一個 JSON，或一個 JSON 陣列）。
       - 有 image 與 userX/userY/userR：使用者自己選的聚焦圈 → 標記
       - 有 space.panorama 與 shotSwept：全景中使用者拍的那一格 → 標記（較不精確，份量減半）"""
    added = 0
    for f in sorted(glob.glob(os.path.join(ds.root, 'crowd', '*.json'))):
        try:
            data = json.load(open(f, encoding='utf-8'))
        except Exception as e:
            log('  無法讀取', f, e); continue
        for rec in (data if isinstance(data, list) else [data]):
            try:
                if rec.get('image') and rec.get('userX') is not None and rec.get('userR'):
                    raw = decode_dataurl(rec['image']); img = Image.open(io.BytesIO(raw)); img.load()
                    W, H = img.size; m = Image.new('L', (W, H), 0)
                    r = rec['userR'] * min(W, H); cx, cy = rec['userX'] * W, rec['userY'] * H
                    ImageDraw.Draw(m).ellipse([cx - r, cy - r, cx + r, cy + r], fill=255)
                    if ds.add('cc-' + key_of(raw), img, m, 'crowd-circle', rec.get('session', '')):
                        added += 1
                sp = rec.get('space') or {}
                if sp.get('panorama') and sp.get('shotSwept') is not None:
                    raw = decode_dataurl(sp['panorama']); img = Image.open(io.BytesIO(raw)); img.load()
                    W, H = img.size; deg = len(sp.get('sectors', [])) * 30 or 360
                    ppd = W / deg; side = (sp.get('hfov') or 50) * ppd
                    cx = W - sp['shotSwept'] * ppd
                    if 0 <= cx <= W:
                        m = Image.new('L', (W, H), 0)
                        ImageDraw.Draw(m).rectangle([cx - side / 2, H / 2 - side / 2, cx + side / 2, H / 2 + side / 2], fill=255)
                        if ds.add('cs-' + key_of(raw), img, m, 'crowd-shot', rec.get('session', '')):
                            added += 1
            except Exception as e:
                log('  略過一筆紀錄：', e)
        shutil.move(f, os.path.join(ds.root, 'done', os.path.basename(f)))
    return added


# ---------------- 選用：人眼注視模型（teacher） ----------------
def make_teacher(name, top=0.15):
    """回傳 function(PIL.Image) -> PIL mask。top＝最可能被看的前 15% 面積當作第一眼。
       這一段需要你自己安裝模型（見 README），沒有安裝時會直接跳過。"""
    if name != 'deepgaze':
        return None
    try:
        import torch, torch.hub
        torch.hub._validate_not_a_forked_repo = lambda *a, **k: None   # 避免 GitHub API 次數限制擋住下載
        from scipy.special import logsumexp
        from deepgaze_pytorch.deepgaze2e import DeepGazeIIE
    except Exception as e:
        log('  找不到 DeepGaze，略過自動標記：', e)
        return None
    log('  載入 DeepGaze IIE（第一次會下載模型）…')
    model = DeepGazeIIE(pretrained=True).eval()

    def teacher(img):
        im = img.convert('RGB'); im.thumbnail((768, 768))
        a = np.asarray(im, np.float32)
        cb = np.zeros(a.shape[:2]); cb -= logsumexp(cb)
        with torch.no_grad():
            d = model(torch.tensor([a.transpose(2, 0, 1)]), torch.tensor([cb], dtype=torch.float32))[0, 0].numpy()
        d = np.exp(d); t = np.quantile(d, 1 - top)
        return Image.fromarray(((d >= t) * 255).astype(np.uint8))
    return teacher


# ---------------- 評分與訓練 ----------------
class Scorer:
    def __init__(self, items):
        self.items = items
        self.wts = np.array([SOURCE_WEIGHT.get(it['source'], 1.0) for it in items])

    def per_item(self, idx, w, si):
        """回傳每張照片在每個門檻下的 IoU（形狀：照片 × 門檻）與最醒目點是否命中。"""
        wv = np.array([w[k] for k in CUES], np.float32)
        ious, hits = [], []
        for i in idx:
            it = self.items[i]
            sal = wv @ it['FS'][si]
            mn, mx = sal.min(), sal.max()
            s01 = (sal - mn) / ((mx - mn) or 1)
            M = it['mask']
            hits.append(bool(M[int(np.argmax(sal))]))
            P = M.sum()
            # 分成 40 格的直方圖，一次算完所有門檻（和網頁 train.html 相同）
            b = np.minimum(39, (s01 * 40).astype(np.int32))
            pos = np.bincount(b[M], minlength=40)[::-1].cumsum()[::-1]
            neg = np.bincount(b[~M], minlength=40)[::-1].cumsum()[::-1]
            b0 = np.minimum(39, np.ceil(THRS * 40 - 1e-9).astype(np.int32))
            tp, fp = pos[b0], neg[b0]
            ious.append(tp / np.maximum(1, P + fp))
        return np.array(ious), np.array(hits)

    def score(self, idx, w, si, thr=None):
        if sum(w.values()) <= 0:
            return -1, None, 0
        ious, hits = self.per_item(idx, w, si)
        ww = self.wts[idx]
        mean = (ious * ww[:, None]).sum(0) / ww.sum()
        j = int(np.argmax(mean)) if thr is None else int(np.argmin(np.abs(THRS - thr)))
        return float(mean[j]), float(THRS[j]), float((hits * ww).sum() / ww.sum())


def fit(scorer, idx, restarts=12, rounds=6, seed=0):
    rnd = random.Random(seed)
    best = None
    starts = [dict(DEFAULT['w']), {k: 1.0 for k in CUES}] + [{k: rnd.choice(list(WSTEPS[1:])) for k in CUES} for _ in range(restarts)]
    prev = os.environ.get('CL_START')   # 從上一版權重接著練（可省時間）
    if prev and os.path.exists(prev):
        pw = json.load(open(prev))['w']; starts = [{k: float(pw.get(k, 0)) for k in CUES}]
    for si, s in enumerate(SMOOTHS):
        for st in starts:
            w = {k: float(v) for k, v in st.items()}
            cur, thr, hit = scorer.score(idx, w, si)
            for _ in range(rounds):
                improved = False
                for k in CUES:
                    for v in WSTEPS:
                        if v == w[k]:
                            continue
                        w2 = dict(w, **{k: float(v)})
                        sc, t2, h2 = scorer.score(idx, w2, si)
                        if sc > cur + 1e-4:
                            w, cur, thr, hit, improved = w2, sc, t2, h2, True
                if not improved:
                    break
            if best is None or cur > best['iou']:
                best = {'w': w, 'smooth': s, 'si': si, 'thr': thr, 'iou': cur, 'hit': hit}
    return best


def cross_val(scorer, n, k=5, **kw):
    """把照片分 k 份，每次留一份不給它看，算它在沒看過的照片上的準確度。"""
    if n < 10:
        return None
    order = list(range(n)); random.Random(42).shuffle(order)
    folds = [order[i::k] for i in range(k)]
    tot_iou = tot_hit = 0
    for f in folds:
        train = [i for i in order if i not in f]
        b = fit(scorer, train, **kw)
        iou, _, hit = scorer.score(f, b['w'], b['si'], b['thr'])
        tot_iou += iou * len(f); tot_hit += hit * len(f)
    return tot_iou / n, tot_hit / n


# ---------------- 報告 ----------------
def write_report(out_dir, history, items, model, scorer):
    rows = ''.join(f"<tr><td>{h['version']}</td><td>{h['date'][:16].replace('T', ' ')}</td><td>{h['n']}</td><td>{pct(h['val_iou'])}</td><td>{pct(h['train_iou'])}</td><td>{pct(h['hit'])}</td><td>{'✓' if h['published'] == 'True' else '—'}</td><td>{h['w_subject']}／{h['w_color']}／{h['w_light']}／{h['w_line']}</td></tr>" for h in reversed(history))
    pts = [(i, float(h['val_iou'] or h['train_iou'] or 0)) for i, h in enumerate(history)]
    W, H = 640, 200
    poly = ' '.join(f"{40 + i * (W - 60) / max(1, len(pts) - 1):.1f},{H - 30 - v * (H - 50):.1f}" for i, v in pts)
    thumbs = ''
    ious, _ = scorer.per_item(range(len(items)), model['w'], model['si'])
    j = int(np.argmin(np.abs(THRS - model['thr'])))
    for it, row in sorted(zip(items, ious), key=lambda p: p[1][j])[:24]:
        thumbs += f"<figure><img src='data:image/jpeg;base64,{base64.b64encode(it['thumb']).decode()}'><figcaption>{it['source']}・IoU {pct(row[j])}</figcaption></figure>"
    html = f"""<!DOCTYPE html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Capture Light 訓練報告</title><style>body{{font-family:-apple-system,"PingFang TC",sans-serif;background:#0b0b0b;color:#eee;max-width:760px;margin:auto;padding:20px}}
h1{{color:#e3161b}}table{{width:100%;border-collapse:collapse;font-size:13px}}td,th{{padding:6px;border-bottom:1px solid #333;text-align:right}}td:first-child,th:first-child{{text-align:left}}
figure{{display:inline-block;margin:4px;width:110px;font-size:11px;color:#aaa}}figure img{{width:110px}}svg{{background:#151515;border-radius:6px}}</style>
<h1>Capture Light 聚焦訓練報告</h1><p>目前發布的版本：第 {model['version']} 版（{model['n']} 張照片）。準確度＝「程式的紅色聚焦區」和「標記的第一眼」重疊程度（IoU），驗證準確度是在訓練時沒看過的照片上算的。</p>
<svg width="{W}" height="{H}"><polyline fill="none" stroke="#e3161b" stroke-width="3" points="{poly}"/><text x="40" y="18" fill="#999" font-size="12">驗證準確度（每一版）</text></svg>
<h2>歷次訓練</h2><table><tr><th>版</th><th>時間</th><th>照片數</th><th>驗證準確度</th><th>訓練準確度</th><th>命中率</th><th>發布</th><th>權重 主體／色彩／明暗／線條</th></tr>{rows}</table>
<h2>目前最不準的照片（優先檢查或補標記）</h2>{thumbs}</html>"""
    open(os.path.join(out_dir, 'report.html'), 'w', encoding='utf-8').write(html)


def pct(v):
    try:
        return f"{float(v) * 100:.0f}%"
    except Exception:
        return '—'


# ---------------- 主流程 ----------------
def main():
    ap = argparse.ArgumentParser(description='Capture Light 聚焦判斷夜間訓練')
    ap.add_argument('--data', default=os.path.expanduser('~/CaptureLight-train'), help='訓練資料夾')
    ap.add_argument('--repo', default='', help='capture-light 網站的本機資料夾；有給就把 weights.json 複製進去')
    ap.add_argument('--push', action='store_true', help='複製後自動 git commit + push（需要先在這台電腦登入 GitHub）')
    ap.add_argument('--teacher', default='', help='deepgaze：用人眼注視模型自動標記沒有標記的照片（需另外安裝）')
    ap.add_argument('--restarts', type=int, default=12, help='每個平滑度的隨機起點數；越多越慢、越不會卡在局部最好')
    args = ap.parse_args()

    ds = Dataset(args.data)
    log('資料夾：', args.data)
    teacher = make_teacher(args.teacher) if args.teacher else None
    a1, waiting = ingest_inbox(ds, teacher)
    a2 = ingest_labels(ds)
    a3 = ingest_crowd(ds)
    log(f'新增：照片 {a1}、手動標記 {a2}、網站紀錄 {a3}；inbox 還有 {waiting} 張沒有標記')

    items = ds.load()
    if len(items) < 3:
        log('標記過的照片少於 3 張，先不訓練。'); return
    scorer = Scorer(items)
    allidx = list(range(len(items)))
    log(f'開始訓練：{len(items)} 張')
    t0 = time.time()
    cv = cross_val(scorer, len(items), restarts=max(4, args.restarts // 2))
    best = fit(scorer, allidx, restarts=args.restarts)
    log(f'完成（{time.time() - t0:.0f} 秒）：訓練準確度 {pct(best["iou"])}，驗證準確度 {pct(cv[0]) if cv else "—（少於 10 張不驗證）"}')

    out = os.path.join(args.data, 'out')
    hist_p = os.path.join(out, 'history.csv')
    history = list(csv.DictReader(open(hist_p, encoding='utf-8'))) if os.path.exists(hist_p) else []
    prev_p = os.path.join(out, 'weights.json')
    prev = json.load(open(prev_p, encoding='utf-8')) if os.path.exists(prev_p) else None

    # 和上一版比：上一版的參數放到「現在的全部資料」上算，新的用交叉驗證的分數，比較公平
    publish, reason = True, '第一版'
    new_score = cv[0] if cv else best['iou']
    if prev:
        si = SMOOTHS.index(prev['smooth']) if prev['smooth'] in SMOOTHS else SMOOTHS.index(6)
        prev_score, _, _ = scorer.score(allidx, prev['w'], si, prev['thr'])
        grew = len(items) > int(prev.get('n', 0))
        publish = grew and new_score >= prev_score - 0.02       # 有新資料、而且沒有明顯變差才發布（舊版看過大部分照片，分數會偏高，所以留 2% 空間）
        reason = f'新 {pct(new_score)} vs 上一版 {pct(prev_score)}'
    version = (int(history[-1]['version']) + 1) if history else 1
    rec = {'version': version, 'date': dt.datetime.now().isoformat(timespec='seconds'), 'n': len(items),
           'val_iou': round(cv[0], 4) if cv else '', 'train_iou': round(best['iou'], 4), 'hit': round(cv[1] if cv else best['hit'], 4),
           'thr': best['thr'], 'smooth': best['smooth'], 'published': str(publish), **{f'w_{k}': best['w'][k] for k in CUES}}
    history.append({k: str(v) for k, v in rec.items()})
    with open(hist_p, 'w', newline='', encoding='utf-8') as f:
        wr = csv.DictWriter(f, fieldnames=list(rec.keys())); wr.writeheader(); wr.writerows(history)

    model = {'w': best['w'], 'thr': best['thr'], 'smooth': best['smooth'], 'n': len(items), 'version': version,
             'iou': round(new_score, 3), 'hit': round(rec['hit'], 3), 'date': rec['date'], 'source': 'nightly',
             'sources': {s: sum(1 for it in items if it['source'] == s) for s in SOURCE_WEIGHT}}
    if publish:
        json.dump(model, open(prev_p, 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
        log('發布新版本 ✓', reason)
    else:
        log('這一版沒有比較好，保留上一版：', reason)
        model = prev; model['version'] = prev.get('version', version - 1)
    best['version'] = model['version']; best['n'] = len(items)
    write_report(out, history, items, {**best, 'version': model['version'], 'n': len(items)}, scorer)
    log('報告：', os.path.join(out, 'report.html'))

    if args.repo and publish:
        dst = os.path.join(os.path.expanduser(args.repo), 'weights.json')
        shutil.copy(prev_p, dst); log('已複製到網站資料夾：', dst)
        if args.push:
            try:
                repo = os.path.expanduser(args.repo)
                subprocess.run(['git', '-C', repo, 'add', 'weights.json'], check=True)
                subprocess.run(['git', '-C', repo, 'commit', '-m', f'nightly weights v{version} ({len(items)} photos, IoU {pct(new_score)})'], check=True)
                subprocess.run(['git', '-C', repo, 'push'], check=True)
                log('已推上 GitHub ✓')
            except Exception as e:
                log('推上 GitHub 失敗：', e)


if __name__ == '__main__':
    main()
