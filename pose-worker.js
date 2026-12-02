// YOLO 推論放在背景執行緒，讓主畫面（擷取攝影機畫面）不會被卡住
importScripts('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/ort.min.js');
ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
const SIZE = 640;
let session = null;
const cv = new OffscreenCanvas(SIZE, SIZE);
const g = cv.getContext('2d', { willReadFrequently: true });

onmessage = async (e) => {
  const { id, type, model, bitmap, w: sw, h: sh } = e.data;
  try {
    if (type === 'load') {
      if (!session) session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      postMessage({ id, ok: true });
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
    postMessage({ id, ok: true, data: out[session.outputNames[0]].data, sc, px, py });
  } catch (err) {
    postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
