# pdf.js（PDF 工程圖顯示）

工程圖頁面以 pdf.js 在瀏覽器把 PDF 工程圖第 1 頁轉成圖片，沿用圖片的設備點位檢視（construction-drawings.js 的 pdfDrawingImage）。

- 版本：pdfjs-dist 5.6.205（build ada343803），授權 Apache-2.0（LICENSE）。
- 檔案：build/pdf.min.mjs → pdf.min.mjs、build/pdf.worker.min.mjs → pdf.worker.min.mjs、cmaps/*.bcmap（CJK 等字元對照表，授權見 cmaps/LICENSE）。
- SHA-256：
  - pdf.min.mjs 2221020ea508479dcc1221f36f2731656339230097c69ba1f78802832c0ad685
  - pdf.worker.min.mjs 51a2fd1ea47f1a9b0814e65e0c336c739c54957795ee774e8f93cb81e8028dd1
- 只在開啟 PDF 工程圖時才載入；不使用 eval（isEvalSupported:false）與 WebAssembly（useWasm:false），符合網站的 Content-Security-Policy。
- 升級時整組替換上述檔案並更新本說明與 SHA-256。