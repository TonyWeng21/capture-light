// =============================================================
// 設定檔：只需要改這一個檔案
// =============================================================
const CONFIG = {
  // ① Google Apps Script 部署後拿到的網址（.../exec 結尾）
  //    還沒設定時，網頁會進入「測試模式」：可以拍照，但不會上傳
  ENDPOINT: 'https://script.google.com/macros/s/AKfycbwfUl04h0e0f2T5WfjYGYvi8tH5UjJuQuHcZwtn6gs9KxXKNI_TZ7QXGoRZA989RCiI/exec',

  // ② 觀測點名稱（QR code 網址的 ?p=）
  POINTS: {
    A: '滬尾漁港',
  },

  // ③ 裝置上的開口（QR code 網址的 &o=）
  //    ※ 以下高度只是範例，請改成你裝置的實際尺寸
  OPENINGS: {
    '1': { label: '站姿開口', heightCm: 150 },
    '2': { label: '坐姿開口', heightCm: 110 },
    '3': { label: '蹲姿開口', heightCm: 70 },
  },

  // ④ 拍完之後要不要問「你剛剛是站／坐／蹲／靠？」
  ASK_POSTURE: true,
  POSTURES: ['站', '坐', '蹲', '靠著', '其他'],

  // ⑤ 只允許直拿拍攝（true）；改成 false 就可以橫拿
  PORTRAIT_ONLY: true,

  // 拍攝畫面與存下的照片是正方形（true）；改成 false 就是一般長方形
  SQUARE: true,

  // ⑥ 上傳照片的長邊像素與壓縮品質（太大在戶外 4G 會傳很久）
  MAX_SIDE: 1600,
  JPEG_QUALITY: 0.82,
};
