// YOLO 推論放在背景執行緒，讓主畫面（擷取攝影機畫面）不會被卡住
// 電腦有支援 WebGPU（多數 Windows + Chrome/Edge）就用顯示卡算，否則用 CPU（WASM）
importScripts('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.webgpu.min.js');
ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
let SIZE = 416;
let session = null, ep = '';
let cv = null, g = null;

async function createSession(model) {
  if (self.navigator && navigator.gpu) {
    try {
      const s = await ort.InferenceSession.create(model, { executionProviders: ['webgpu'] });
      // 先跑一次確認真的能用
      await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', new Float32Array(3 * SIZE * SIZE), [1, 3, SIZE, SIZE]) });
      ep = 'webgpu';
      return s;
    } catch (e) { /* 顯示卡不支援 → 改用 CPU */ }
  }
  ep = 'wasm';
  return ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}

onmessage = async (e) => {
  const { id, type, model, size, bitmap, w: sw, h: sh } = e.data;
  try {
    if (type === 'load') {
      if (!session) {
        SIZE = size || SIZE;
        cv = new OffscreenCanvas(SIZE, SIZE);
        g = cv.getContext('2d', { willReadFrequently: true });
        session = await createSession(model);
      }
      postMessage({ id, ok: true, ep });
      return;
    }
    const sc = Math.min(SIZE / sw, SIZE / sh);
    const w = Math.round(sw * sc), h = Math.round(sh * sc);
    const px = (SIZE - w) / 2, py = (SIZE - h) / 2;
    g.fillStyle = '#727272'; g.fillRect(0, 0, SIZE, SIZE);
    g.drawImage(bitmap, px, py, w, h);
    bitmap.close();
    const d = g.getImageData(0, 0, SIZE, SIZE).data, N = SIZE * SIZE;
    const inp = new Float32Array(3 * N);
    for (let i = 0; i < N; i++) { inp[i] = d[i * 4] / 255; inp[N + i] = d[i * 4 + 1] / 255; inp[2 * N + i] = d[i * 4 + 2] / 255; }
    const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', inp, [1, 3, SIZE, SIZE]) });
    const t = out[session.outputNames[0]];
    const data = t.location && t.location !== 'cpu' ? await t.getData() : t.data;
    postMessage({ id, ok: true, data, dims: t.dims, sc, px, py });
  } catch (err) {
    postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
};
