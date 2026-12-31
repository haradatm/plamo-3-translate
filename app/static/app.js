/* PDF Viewer (Text Selection + Region OCR) + Local MLX Translation Controller */

import * as pdfjsLib from "/static/vendor/pdfjs/pdf.min.mjs";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/static/vendor/pdfjs/pdf.worker.min.mjs";

const MAX_CHARS = 50000;

const state = {
  languages: [],
  sourceLang: "en",
  targetLang: "ja",
  models: [],
  activeModel: null,
  isTranslating: false,
  isSwitchingModel: false,
  abortController: null,

  // PDF state
  pdfDoc: null,
  pdfScale: 1.25,
  pdfPageCount: 0,
  currentPage: 1,
  pdfMode: "ocr", // "text" | "ocr"
  pendingSelectedText: "",
  pendingOcrOverlay: null,
  renderToken: 0,
};

const els = {
  openModelModalBtn: document.getElementById("openModelModalBtn"),
  statusDot: document.getElementById("statusDot"),
  statusLabel: document.getElementById("statusLabel"),
  modelSelect: document.getElementById("modelSelect"),
  refreshModelsBtn: document.getElementById("refreshModelsBtn"),
  themeButtons: document.querySelectorAll(".theme-btn"),

  // PDF elements
  workspace: document.getElementById("workspace"),
  pdfPane: document.getElementById("pdfPane"),
  splitDivider: document.getElementById("splitDivider"),
  pdfUrlForm: document.getElementById("pdfUrlForm"),
  pdfUrlInput: document.getElementById("pdfUrlInput"),
  loadPdfUrlBtn: document.getElementById("loadPdfUrlBtn"),
  pdfFileInput: document.getElementById("pdfFileInput"),
  emptyUploadBtn: document.getElementById("emptyUploadBtn"),
  modeTextBtn: document.getElementById("modeTextBtn"),
  modeOcrBtn: document.getElementById("modeOcrBtn"),
  joinLinesCheck: document.getElementById("joinLinesCheck"),
  appendModeCheck: document.getElementById("appendModeCheck"),
  autoTranslateCheck: document.getElementById("autoTranslateCheck"),
  prevPageBtn: document.getElementById("prevPageBtn"),
  nextPageBtn: document.getElementById("nextPageBtn"),
  pageIndicator: document.getElementById("pageIndicator"),
  zoomOutBtn: document.getElementById("zoomOutBtn"),
  zoomInBtn: document.getElementById("zoomInBtn"),
  zoomFitBtn: document.getElementById("zoomFitBtn"),
  zoomIndicator: document.getElementById("zoomIndicator"),
  pdfStatusBar: document.getElementById("pdfStatusBar"),
  arxivResultsPanel: document.getElementById("arxivResultsPanel"),
  arxivResultsTitle: document.getElementById("arxivResultsTitle"),
  arxivResultsList: document.getElementById("arxivResultsList"),
  closeArxivResultsBtn: document.getElementById("closeArxivResultsBtn"),
  pdfViewport: document.getElementById("pdfViewport"),
  pdfEmptyState: document.getElementById("pdfEmptyState"),
  pdfPages: document.getElementById("pdfPages"),
  selectionPopover: document.getElementById("selectionPopover"),
  appendSelectionBtn: document.getElementById("appendSelectionBtn"),
  replaceSelectionBtn: document.getElementById("replaceSelectionBtn"),

  // Translation elements
  sourceLangTrigger: document.getElementById("sourceLangTrigger"),
  sourceLangLabel: document.getElementById("sourceLangLabel"),
  sourceLangPopover: document.getElementById("sourceLangPopover"),
  sourceLangSearch: document.getElementById("sourceLangSearch"),
  sourceLangList: document.getElementById("sourceLangList"),

  targetLangTrigger: document.getElementById("targetLangTrigger"),
  targetLangLabel: document.getElementById("targetLangLabel"),
  targetLangPopover: document.getElementById("targetLangPopover"),
  targetLangSearch: document.getElementById("targetLangSearch"),
  targetLangList: document.getElementById("targetLangList"),

  englishVariantGroup: document.getElementById("englishVariantGroup"),
  englishVariantSelect: document.getElementById("englishVariantSelect"),
  japaneseFormGroup: document.getElementById("japaneseFormGroup"),
  japaneseFormSelect: document.getElementById("japaneseFormSelect"),

  sourceText: document.getElementById("sourceText"),
  targetText: document.getElementById("targetText"),
  clearBtn: document.getElementById("clearBtn"),
  copySourceBtn: document.getElementById("copySourceBtn"),
  charCounter: document.getElementById("charCounter"),
  translateBtn: document.getElementById("translateBtn"),
  translateBtnText: document.getElementById("translateBtnText"),
  swapBtn: document.getElementById("swapBtn"),

  targetActions: document.getElementById("targetActions"),
  copyBtn: document.getElementById("copyBtn"),
  copyBtnLabel: document.getElementById("copyBtnLabel"),
  loadingDots: document.getElementById("loadingDots"),
  metricsText: document.getElementById("metricsText"),
  footerMemoryMeta: document.getElementById("footerMemoryMeta"),

  advancedToggle: document.getElementById("advancedToggle"),
  advancedBody: document.getElementById("advancedBody"),
  advancedCountBadge: document.getElementById("advancedCountBadge"),
  contextInput: document.getElementById("contextInput"),
  addGlossaryBtn: document.getElementById("addGlossaryBtn"),
  glossaryList: document.getElementById("glossaryList"),

  errorBanner: document.getElementById("errorBanner"),

  // Modal
  modelModalBackdrop: document.getElementById("modelModalBackdrop"),
  closeModelModalBtn: document.getElementById("closeModelModalBtn"),
  cacheDirPath: document.getElementById("cacheDirPath"),
  modalModelList: document.getElementById("modalModelList"),
  customModelInput: document.getElementById("customModelInput"),
  loadCustomModelBtn: document.getElementById("loadCustomModelBtn"),
};

/* -------------------- Theme -------------------- */
function applyTheme(pref) {
  localStorage.setItem("pdf_translate_theme", pref);
  let resolved = pref;
  if (pref === "system") {
    resolved = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  document.documentElement.setAttribute("data-theme", resolved);
  els.themeButtons.forEach((btn) => {
    btn.setAttribute("aria-checked", btn.dataset.themeValue === pref ? "true" : "false");
  });
}

function initTheme() {
  const saved = localStorage.getItem("pdf_translate_theme") || "light";
  applyTheme(saved);
  els.themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => applyTheme(btn.dataset.themeValue));
  });
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if ((localStorage.getItem("pdf_translate_theme") || "light") === "system") {
      applyTheme("system");
    }
  });
}

/* -------------------- Status & Helpers -------------------- */
function showError(msg) {
  if (!msg) {
    els.errorBanner.hidden = true;
    els.errorBanner.textContent = "";
    return;
  }
  els.errorBanner.textContent = msg;
  els.errorBanner.hidden = false;
}

function setPdfStatus(msg, isError = false) {
  if (!msg) {
    els.pdfStatusBar.hidden = true;
    els.pdfStatusBar.textContent = "";
    els.pdfStatusBar.classList.remove("error");
    return;
  }
  els.pdfStatusBar.textContent = msg;
  els.pdfStatusBar.classList.toggle("error", isError);
  els.pdfStatusBar.hidden = false;
}

function cleanAcademicText(raw) {
  if (!raw) return "";
  let text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  // Join hyphenated words across line breaks
  text = text.replace(/([A-Za-z])-\n([A-Za-z])/g, "$1$2");
  const paragraphs = text.split(/\n{2,}/);
  const cleaned = [];
  for (const para of paragraphs) {
    const lines = para
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    let joined = lines[0];
    for (let i = 1; i < lines.length; i++) {
      const nxt = lines[i];
      const endsCJK = /[\u3000-\u9fff\uff00-\uffef]$/.test(joined);
      const startsCJK = /^[\u3000-\u9fff\uff00-\uffef]/.test(nxt);
      joined += endsCJK && startsCJK ? nxt : " " + nxt;
    }
    cleaned.push(joined);
  }
  return cleaned.join(" ").trim();
}

function insertIntoSource(text, mode = "auto") {
  const value = text.trim();
  if (!value) return;

  const shouldAppend =
    mode === "append" || (mode === "auto" && els.appendModeCheck.checked);

  if (shouldAppend && els.sourceText.value.trim()) {
    const existing = els.sourceText.value.trimEnd();
    const singleLine = value.replace(/\s*\n+\s*/g, " ").trim();
    if (existing.endsWith("-")) {
      els.sourceText.value = `${existing.slice(0, -1)}${singleLine}`;
    } else {
      els.sourceText.value = `${existing} ${singleLine}`;
    }
  } else {
    els.sourceText.value = value;
  }
  updateCharCounter();
  els.sourceText.scrollTop = els.sourceText.scrollHeight;

  if (els.autoTranslateCheck.checked) {
    runTranslate();
  }
}

function hideSelectionPopover() {
  els.selectionPopover.hidden = true;
  state.pendingSelectedText = "";
  if (state.pendingOcrOverlay) {
    state.pendingOcrOverlay.innerHTML = "";
    state.pendingOcrOverlay = null;
  }
}

function showSelectionPopover(text, anchorX, anchorY, ocrOverlay = null) {
  state.pendingSelectedText = text;
  if (state.pendingOcrOverlay && state.pendingOcrOverlay !== ocrOverlay) {
    state.pendingOcrOverlay.innerHTML = "";
  }
  state.pendingOcrOverlay = ocrOverlay;

  const defaultAppend = els.appendModeCheck.checked;
  els.appendSelectionBtn.classList.toggle("primary", defaultAppend);
  els.replaceSelectionBtn.classList.toggle("primary", !defaultAppend);

  const top = Math.max(60, Math.min(window.innerHeight - 52, anchorY));
  const left = Math.max(12, Math.min(window.innerWidth - 260, anchorX));

  els.selectionPopover.style.top = `${top}px`;
  els.selectionPopover.style.left = `${left}px`;
  els.selectionPopover.hidden = false;
}

/* -------------------- Split Divider Resize -------------------- */
function initSplitResizer() {
  let isDragging = false;
  els.splitDivider.addEventListener("mousedown", (e) => {
    e.preventDefault();
    isDragging = true;
    els.splitDivider.classList.add("dragging");
    document.body.style.cursor = "col-resize";
  });

  window.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    const rect = els.workspace.getBoundingClientRect();
    const minPx = 320;
    const maxPx = rect.width - 300;
    const nextWidth = Math.max(minPx, Math.min(maxPx, e.clientX - rect.left));
    els.pdfPane.style.width = `${nextWidth}px`;
  });

  window.addEventListener("mouseup", () => {
    if (!isDragging) return;
    isDragging = false;
    els.splitDivider.classList.remove("dragging");
    document.body.style.cursor = "";
  });
}

/* -------------------- PDF Viewer & Extraction -------------------- */
function updatePdfControls() {
  const loaded = Boolean(state.pdfDoc);
  els.prevPageBtn.disabled = !loaded || state.currentPage <= 1;
  els.nextPageBtn.disabled = !loaded || state.currentPage >= state.pdfPageCount;
  els.zoomOutBtn.disabled = !loaded;
  els.zoomInBtn.disabled = !loaded;
  els.zoomFitBtn.disabled = !loaded;
  els.pageIndicator.textContent = loaded ? `${state.currentPage} / ${state.pdfPageCount}` : "- / -";
  els.zoomIndicator.textContent = `${Math.round(state.pdfScale * 100)}%`;
}

function setPdfMode(mode) {
  state.pdfMode = mode;
  els.modeTextBtn.classList.toggle("active", mode === "text");
  els.modeOcrBtn.classList.toggle("active", mode === "ocr");
  hideSelectionPopover();

  document.querySelectorAll(".pdf-page-wrapper").forEach((el) => {
    el.classList.toggle("ocr-mode", mode === "ocr");
  });

  if (state.pdfDoc) {
    setPdfStatus(
      mode === "ocr"
        ? "範囲 OCR モード: PDF 上で読み取りたい領域をドラッグして選択してください。"
        : ""
    );
  }
}

async function loadPdfFromBytes(arrayBuffer, label = "") {
  setPdfStatus("PDF を読み込み中...");
  hideSelectionPopover();

  try {
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
    const pdfDoc = await loadingTask.promise;
    state.pdfDoc = pdfDoc;
    state.pdfPageCount = pdfDoc.numPages;
    state.currentPage = 1;
    els.pdfEmptyState.hidden = true;

    // Fit width automatically on first load
    await fitPdfToWidth(false);
    await renderAllPages();
    setPdfStatus(label ? `読み込み完了: ${label}（全 ${pdfDoc.numPages} ページ）` : "");
    setTimeout(() => {
      if (state.pdfMode === "text" && !els.pdfStatusBar.classList.contains("error")) {
        setPdfStatus("");
      }
    }, 3000);
  } catch (err) {
    setPdfStatus("PDF の読み込みに失敗しました: " + err.message, true);
  }
}

async function loadPdfFromUrl(url) {
  const trimmed = url.trim();
  if (!trimmed) return;
  els.arxivResultsPanel.hidden = true;
  setPdfStatus("URL から PDF を取得中...");
  els.loadPdfUrlBtn.disabled = true;
  try {
    const res = await fetch(`/api/pdf/fetch?url=${encodeURIComponent(trimmed)}`);
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    const resolved = res.headers.get("X-Resolved-PDF-URL") || trimmed;
    await loadPdfFromBytes(buf, resolved);
  } catch (err) {
    setPdfStatus("URL 取得エラー: " + err.message, true);
  } finally {
    els.loadPdfUrlBtn.disabled = false;
  }
}

async function searchArxivAndShow(query) {
  const trimmed = query.trim();
  setPdfStatus(trimmed ? `arXiv を検索中: "${trimmed}" ...` : "arXiv の最新論文を取得中...");
  els.loadPdfUrlBtn.disabled = true;
  try {
    const res = await fetch(`/api/pdf/search?q=${encodeURIComponent(trimmed)}`);
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `HTTP ${res.status}`);
    }
    const items = data.results || [];
    els.arxivResultsTitle.textContent = trimmed
      ? `arXiv 検索結果: "${trimmed}"（${items.length} 件）`
      : `arXiv 最新論文（${items.length} 件）`;
    els.arxivResultsList.innerHTML = "";

    if (!items.length) {
      els.arxivResultsList.innerHTML = '<div class="arxiv-item-meta">該当する論文が見つかりませんでした。</div>';
    } else {
      for (const item of items) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "arxiv-item";
        const authorText =
          item.authors.join(", ") + (item.author_count > item.authors.length ? " et al." : "");
        btn.innerHTML = `
          <div class="arxiv-item-body">
            <div class="arxiv-item-title"></div>
            <div class="arxiv-item-meta"></div>
            <div class="arxiv-item-summary"></div>
          </div>
          <span class="arxiv-load-badge">PDF 読込</span>
        `;
        btn.querySelector(".arxiv-item-title").textContent = item.title;
        btn.querySelector(".arxiv-item-meta").textContent = `${item.id} · ${item.published} · ${authorText}`;
        btn.querySelector(".arxiv-item-summary").textContent = item.summary;
        btn.addEventListener("click", () => {
          els.pdfUrlInput.value = item.pdf_url;
          loadPdfFromUrl(item.pdf_url);
        });
        els.arxivResultsList.appendChild(btn);
      }
    }

    els.arxivResultsPanel.hidden = false;
    setPdfStatus("");
  } catch (err) {
    setPdfStatus("arXiv 検索エラー: " + err.message, true);
  } finally {
    els.loadPdfUrlBtn.disabled = false;
  }
}

function handlePdfUrlOrSearchSubmit(rawInput) {
  const input = rawInput.trim();
  if (/^https?:\/\//i.test(input)) {
    loadPdfFromUrl(input);
    return;
  }
  // Direct arXiv ID pattern (e.g. 1706.03762, arXiv:2401.12345v2)
  const arxivMatch = input.match(/^(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
  if (arxivMatch) {
    const pdfUrl = `https://arxiv.org/pdf/${arxivMatch[1]}.pdf`;
    els.pdfUrlInput.value = pdfUrl;
    loadPdfFromUrl(pdfUrl);
    return;
  }
  searchArxivAndShow(input);
}

async function loadPdfFromFile(file) {
  if (!file) return;
  if (!file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
    setPdfStatus("PDF ファイルを選択してください。", true);
    return;
  }
  const buf = await file.arrayBuffer();
  await loadPdfFromBytes(buf, file.name);
}

async function fitPdfToWidth(shouldRender = true) {
  if (!state.pdfDoc) return;
  const page = await state.pdfDoc.getPage(1);
  const baseViewport = page.getViewport({ scale: 1.0 });
  const availWidth = Math.max(280, els.pdfViewport.clientWidth - 40);
  state.pdfScale = Math.max(0.5, Math.min(2.5, availWidth / baseViewport.width));
  updatePdfControls();
  if (shouldRender) {
    await renderAllPages();
  }
}

async function renderAllPages() {
  if (!state.pdfDoc) return;
  const token = ++state.renderToken;
  els.pdfPages.innerHTML = "";
  updatePdfControls();

  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  for (let pageNum = 1; pageNum <= state.pdfPageCount; pageNum++) {
    if (token !== state.renderToken) return;
    const page = await state.pdfDoc.getPage(pageNum);
    const viewport = page.getViewport({ scale: state.pdfScale });

    const wrapper = document.createElement("div");
    wrapper.className = "pdf-page-wrapper" + (state.pdfMode === "ocr" ? " ocr-mode" : "");
    wrapper.dataset.pageNumber = String(pageNum);
    wrapper.style.width = `${viewport.width}px`;
    wrapper.style.height = `${viewport.height}px`;
    wrapper.style.setProperty("--scale-factor", String(state.pdfScale));

    const canvas = document.createElement("canvas");
    canvas.className = "pdf-page-canvas";
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;

    const textLayerDiv = document.createElement("div");
    textLayerDiv.className = "pdf-text-layer";

    const ocrOverlay = document.createElement("div");
    ocrOverlay.className = "ocr-overlay";

    wrapper.appendChild(canvas);
    wrapper.appendChild(textLayerDiv);
    wrapper.appendChild(ocrOverlay);
    els.pdfPages.appendChild(wrapper);

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    await page.render({
      canvasContext: ctx,
      viewport,
    }).promise;

    if (token !== state.renderToken) return;

    // Render selectable TextLayer using PDF.js v4 TextLayer
    try {
      const textContent = await page.getTextContent();
      if (pdfjsLib.TextLayer) {
        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        await textLayer.render();
      }
    } catch (err) {
      console.warn("TextLayer render warning:", err);
    }

    bindOcrOverlay(ocrOverlay, canvas, viewport, dpr);
  }
}

function bindOcrOverlay(overlay, canvas, viewport, dpr) {
  let startX = 0;
  let startY = 0;
  let rectEl = null;

  overlay.addEventListener("mousedown", (e) => {
    if (state.pdfMode !== "ocr" || e.button !== 0) return;
    e.preventDefault();
    const bounds = overlay.getBoundingClientRect();
    startX = e.clientX - bounds.left;
    startY = e.clientY - bounds.top;

    rectEl = document.createElement("div");
    rectEl.className = "ocr-rect";
    rectEl.style.left = `${startX}px`;
    rectEl.style.top = `${startY}px`;
    rectEl.style.width = "0px";
    rectEl.style.height = "0px";
    overlay.innerHTML = "";
    overlay.appendChild(rectEl);

    const onMove = (moveEvent) => {
      const curX = Math.max(0, Math.min(bounds.width, moveEvent.clientX - bounds.left));
      const curY = Math.max(0, Math.min(bounds.height, moveEvent.clientY - bounds.top));
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const width = Math.abs(curX - startX);
      const height = Math.abs(curY - startY);
      rectEl.style.left = `${left}px`;
      rectEl.style.top = `${top}px`;
      rectEl.style.width = `${width}px`;
      rectEl.style.height = `${height}px`;
    };

    const onUp = async (upEvent) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);

      const curX = Math.max(0, Math.min(bounds.width, upEvent.clientX - bounds.left));
      const curY = Math.max(0, Math.min(bounds.height, upEvent.clientY - bounds.top));
      const left = Math.min(startX, curX);
      const top = Math.min(startY, curY);
      const width = Math.abs(curX - startX);
      const height = Math.abs(curY - startY);

      if (width < 12 || height < 12) {
        overlay.innerHTML = "";
        return;
      }

      const anchorX = bounds.left + left + width / 2 - 110;
      const anchorY = bounds.top + top - 42;
      await runRegionOcr(canvas, left, top, width, height, viewport, dpr, overlay, anchorX, anchorY);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });
}

async function runRegionOcr(
  sourceCanvas,
  left,
  top,
  width,
  height,
  viewport,
  dpr,
  overlay,
  anchorX,
  anchorY
) {
  setPdfStatus("選択範囲を OCR 認識中...");
  try {
    const scaleX = sourceCanvas.width / viewport.width;
    const scaleY = sourceCanvas.height / viewport.height;

    const sx = Math.max(0, Math.floor(left * scaleX));
    const sy = Math.max(0, Math.floor(top * scaleY));
    const sw = Math.min(sourceCanvas.width - sx, Math.ceil(width * scaleX));
    const sh = Math.min(sourceCanvas.height - sy, Math.ceil(height * scaleY));

    // Upscale small crops slightly for sharper OCR recognition
    const upscale = sw < 400 ? 2 : 1;
    const cropCanvas = document.createElement("canvas");
    cropCanvas.width = sw * upscale;
    cropCanvas.height = sh * upscale;
    const cropCtx = cropCanvas.getContext("2d");
    cropCtx.fillStyle = "#ffffff";
    cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
    cropCtx.drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, cropCanvas.width, cropCanvas.height);

    const dataUrl = cropCanvas.toDataURL("image/png");
    const res = await fetch("/api/ocr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        image: dataUrl,
        languages: ["en-US", "ja-JP"],
        join_lines: els.joinLinesCheck.checked,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || `HTTP ${res.status}`);
    }

    if (!data.text || !data.text.trim()) {
      overlay.innerHTML = "";
      setPdfStatus("選択範囲からテキストを検出できませんでした。", true);
      return;
    }

    const hasExistingSource = Boolean(els.sourceText.value.trim());
    if (els.appendModeCheck.checked && hasExistingSource) {
      setPdfStatus(`OCR 完了（${data.text.length} 文字）— 「原文に追加」または「原文をクリア」を選択してください`);
      showSelectionPopover(data.text, anchorX, anchorY, overlay);
    } else {
      insertIntoSource(data.text, "replace");
      setPdfStatus(`OCR 完了（${data.text.length} 文字を原文へ挿入しました）`);
      setTimeout(() => {
        overlay.innerHTML = "";
      }, 450);
    }
  } catch (err) {
    overlay.innerHTML = "";
    const msg = err.message || String(err);
    setPdfStatus(msg.startsWith("OCR エラー") ? msg : "OCR エラー: " + msg, true);
  }
}

function handlePdfTextSelection(e) {
  if (state.pdfMode !== "text") return;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) {
    hideSelectionPopover();
    return;
  }

  const anchorNode = sel.anchorNode;
  if (!anchorNode || !els.pdfPages.contains(anchorNode)) {
    hideSelectionPopover();
    return;
  }

  const rawText = sel.toString().trim();
  if (!rawText) {
    hideSelectionPopover();
    return;
  }

  const cleaned = els.joinLinesCheck.checked ? cleanAcademicText(rawText) : rawText;
  if (!els.sourceText.value.trim()) {
    hideSelectionPopover();
    insertIntoSource(cleaned, "replace");
    setPdfStatus(`原文へ挿入しました（${cleaned.length} 文字）`);
    return;
  }

  const range = sel.getRangeAt(0);
  const rect = range.getBoundingClientRect();
  showSelectionPopover(cleaned, rect.left + rect.width / 2 - 110, rect.top - 42, null);
}

function scrollToPage(pageNum) {
  if (!state.pdfDoc) return;
  const clamped = Math.max(1, Math.min(state.pdfPageCount, pageNum));
  state.currentPage = clamped;
  updatePdfControls();
  const el = els.pdfPages.querySelector(`[data-page-number="${clamped}"]`);
  if (el) {
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function syncCurrentPageOnScroll() {
  if (!state.pdfDoc) return;
  const wrappers = els.pdfPages.querySelectorAll(".pdf-page-wrapper");
  const vpTop = els.pdfViewport.getBoundingClientRect().top;
  let closestPage = 1;
  let closestDist = Infinity;
  wrappers.forEach((w) => {
    const dist = Math.abs(w.getBoundingClientRect().top - vpTop - 20);
    if (dist < closestDist) {
      closestDist = dist;
      closestPage = Number(w.dataset.pageNumber);
    }
  });
  if (closestPage !== state.currentPage) {
    state.currentPage = closestPage;
    updatePdfControls();
  }
}

/* -------------------- Languages -------------------- */
async function loadLanguages() {
  try {
    const res = await fetch("/api/languages");
    const data = await res.json();
    state.languages = data.languages || [];
    renderLanguageList("source");
    renderLanguageList("target");
    updateLanguageLabels();
  } catch (err) {
    showError("言語一覧の取得に失敗しました: " + err.message);
  }
}

function getLanguageLabel(code) {
  const item = state.languages.find((l) => l.code === code);
  return item ? item.label : code;
}

function updateLanguageLabels() {
  els.sourceLangLabel.textContent = getLanguageLabel(state.sourceLang);
  els.targetLangLabel.textContent = getLanguageLabel(state.targetLang);
  els.englishVariantGroup.hidden = state.targetLang !== "en";
  els.japaneseFormGroup.hidden = state.targetLang !== "ja";
}

function renderLanguageList(side, filter = "") {
  const listEl = side === "source" ? els.sourceLangList : els.targetLangList;
  const currentCode = side === "source" ? state.sourceLang : state.targetLang;
  const query = filter.trim().toLowerCase();

  listEl.innerHTML = "";
  const filtered = state.languages.filter((lang) => {
    if (side === "source" && !lang.source_supported) return false;
    if (side === "target" && !lang.target_supported) return false;
    if (!query) return true;
    return (
      lang.label.toLowerCase().includes(query) ||
      lang.english_name.toLowerCase().includes(query) ||
      lang.code.toLowerCase().includes(query)
    );
  });

  for (const lang of filtered) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lang-option" + (lang.code === currentCode ? " selected" : "");
    btn.innerHTML = `<span>${lang.label}</span><span class="lang-code-tag">${lang.code}</span>`;
    btn.addEventListener("click", () => {
      const prevCode = side === "source" ? state.sourceLang : state.targetLang;
      if (side === "source") state.sourceLang = lang.code;
      else state.targetLang = lang.code;
      updateLanguageLabels();
      closeAllPopovers();
      if (prevCode !== lang.code && els.sourceText.value.trim()) {
        runTranslate();
      }
    });
    li.appendChild(btn);
    listEl.appendChild(li);
  }
}

function closeAllPopovers() {
  els.sourceLangPopover.hidden = true;
  els.targetLangPopover.hidden = true;
  els.sourceLangTrigger.setAttribute("aria-expanded", "false");
  els.targetLangTrigger.setAttribute("aria-expanded", "false");
}

function togglePopover(side) {
  const popover = side === "source" ? els.sourceLangPopover : els.targetLangPopover;
  const trigger = side === "source" ? els.sourceLangTrigger : els.targetLangTrigger;
  const search = side === "source" ? els.sourceLangSearch : els.targetLangSearch;
  const wasHidden = popover.hidden;

  closeAllPopovers();
  if (wasHidden) {
    search.value = "";
    renderLanguageList(side, "");
    popover.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    setTimeout(() => search.focus(), 0);
  }
}

/* -------------------- Models -------------------- */
function renderModels(status) {
  state.models = status.models || [];
  state.activeModel = status.active_model || status.default_model;

  els.statusDot.className = "status-dot";
  if (status.loading || state.isSwitchingModel) {
    els.statusDot.classList.add("loading");
    els.statusLabel.textContent = "読込中...";
  } else if (status.loaded) {
    els.statusDot.classList.add("ready");
    els.statusLabel.textContent = "準備完了";
  } else if (status.last_error) {
    els.statusDot.classList.add("error");
    els.statusLabel.textContent = "エラー";
  } else {
    els.statusLabel.textContent = "未読込";
  }

  if (status.memory && status.memory.active_human) {
    els.footerMemoryMeta.textContent = `MLX Memory: ${status.memory.active_human} (Peak: ${status.memory.peak_human})`;
  }
  if (status.cache_dir) {
    els.cacheDirPath.textContent = status.cache_dir;
  }

  els.modelSelect.innerHTML = "";
  for (const m of state.models) {
    const opt = document.createElement("option");
    opt.value = m.id;
    const suffix = m.is_downloaded ? (m.size_human !== "-" ? ` (${m.size_human})` : "") : " (未取得)";
    opt.textContent = `${m.id}${suffix}`;
    if (m.id === state.activeModel) opt.selected = true;
    els.modelSelect.appendChild(opt);
  }
  els.modelSelect.disabled = status.loading || state.isSwitchingModel;

  els.modalModelList.innerHTML = "";
  for (const m of state.models) {
    const item = document.createElement("div");
    item.className = "modal-model-item" + (m.is_active ? " active" : "");

    const tags = [];
    if (m.is_active) tags.push('<span class="tag-pill active-tag">使用中</span>');
    if (m.is_mlx) tags.push('<span class="tag-pill">MLX</span>');
    if (m.size_human && m.size_human !== "-") tags.push(`<span>${m.size_human}</span>`);
    if (m.revision) tags.push(`<span>rev: ${m.revision}</span>`);

    item.innerHTML = `
      <div class="modal-model-info">
        <div class="modal-model-name">${m.id}</div>
        <div class="modal-model-meta">${tags.join("")}</div>
      </div>
      <button type="button" class="primary-dark-btn" ${m.is_active || state.isSwitchingModel ? "disabled" : ""}>
        ${m.is_active ? "読込済み" : "切り替え"}
      </button>
    `;
    item.querySelector("button").addEventListener("click", () => switchModel(m.id));
    els.modalModelList.appendChild(item);
  }
}

async function fetchModels(isRefresh = false) {
  if (isRefresh) els.refreshModelsBtn.classList.add("spinning");
  try {
    const endpoint = isRefresh ? "/api/models/refresh" : "/api/models";
    const res = await fetch(endpoint, { method: isRefresh ? "POST" : "GET" });
    const status = await res.json();
    renderModels(status);
    if (status.loading) setTimeout(() => fetchModels(false), 1500);
  } catch (err) {
    showError("モデル一覧の取得に失敗しました: " + err.message);
  } finally {
    if (isRefresh) els.refreshModelsBtn.classList.remove("spinning");
  }
}

async function switchModel(modelId) {
  if (!modelId || state.isSwitchingModel) return;
  state.isSwitchingModel = true;
  showError("");
  els.statusDot.className = "status-dot loading";
  els.statusLabel.textContent = "切替中...";
  els.modelSelect.disabled = true;

  try {
    const res = await fetch("/api/models/select", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model_id: modelId }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "モデルの読み込みに失敗しました");
    renderModels(data);
  } catch (err) {
    showError("モデル切替エラー: " + err.message);
    await fetchModels(false);
  } finally {
    state.isSwitchingModel = false;
    els.modelSelect.disabled = false;
  }
}

/* -------------------- Context & Glossary -------------------- */
function updateAdvancedBadge() {
  let count = 0;
  if (els.contextInput.value.trim()) count += 1;
  count += getGlossaryPairs().length;
  els.advancedCountBadge.textContent = String(count);
  els.advancedCountBadge.hidden = count === 0;
}

function addGlossaryRow(source = "", target = "") {
  const row = document.createElement("div");
  row.className = "glossary-row";
  row.innerHTML = `
    <input type="text" class="glossary-input glossary-source" placeholder="原文の用語" value="${source.replace(/"/g, "&quot;")}" />
    <span class="glossary-arrow">→</span>
    <input type="text" class="glossary-input glossary-target" placeholder="指定する訳語" value="${target.replace(/"/g, "&quot;")}" />
    <button type="button" class="glossary-remove-btn" aria-label="削除">×</button>
  `;
  row.querySelectorAll("input").forEach((inp) => inp.addEventListener("input", updateAdvancedBadge));
  row.querySelector(".glossary-remove-btn").addEventListener("click", () => {
    row.remove();
    updateAdvancedBadge();
  });
  els.glossaryList.appendChild(row);
  updateAdvancedBadge();
}

function getGlossaryPairs() {
  const pairs = [];
  els.glossaryList.querySelectorAll(".glossary-row").forEach((row) => {
    const s = row.querySelector(".glossary-source").value.trim();
    const t = row.querySelector(".glossary-target").value.trim();
    if (s && t) pairs.push({ source: s, target: t });
  });
  return pairs;
}

/* -------------------- Streaming Translation -------------------- */
function updateCharCounter() {
  const len = els.sourceText.value.length;
  els.charCounter.textContent = `文字数: ${len.toLocaleString()} / ${MAX_CHARS.toLocaleString()}`;
  els.clearBtn.hidden = len === 0;
  els.copySourceBtn.hidden = len === 0;
}

function setTranslatingUI(active) {
  state.isTranslating = active;
  els.translateBtn.disabled = active;
  els.translateBtnText.textContent = active ? "翻訳中..." : "翻訳する";
  els.loadingDots.hidden = !active;
}

async function runTranslate() {
  const text = els.sourceText.value;
  if (!text.trim()) return;

  if (state.abortController) state.abortController.abort();
  state.abortController = new AbortController();

  showError("");
  els.targetText.value = "";
  els.targetActions.hidden = true;
  els.metricsText.textContent = "";
  setTranslatingUI(true);

  const payload = {
    text,
    source_lang: state.sourceLang,
    target_lang: state.targetLang,
    english_variant: els.englishVariantSelect.value,
    japanese_form: els.japaneseFormSelect.value,
    context: els.contextInput.value,
    glossary: getGlossaryPairs(),
  };

  try {
    const res = await fetch("/api/translate-stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: state.abortController.signal,
    });

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.detail || `HTTP ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let receivedFirstToken = false;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split("\n\n");
      buffer = lines.pop() || "";

      for (const chunk of lines) {
        const dataLine = chunk.split("\n").find((line) => line.startsWith("data: "));
        if (!dataLine) continue;
        const event = JSON.parse(dataLine.slice(6));

        if (event.type === "delta") {
          if (!receivedFirstToken) {
            receivedFirstToken = true;
            els.loadingDots.hidden = true;
          }
          els.targetText.value += event.delta;
          if (event.tps) {
            els.metricsText.textContent = `${event.tokens} tok · ${event.tps} tok/s`;
          }
        } else if (event.type === "done") {
          els.loadingDots.hidden = true;
          if (event.text !== undefined) els.targetText.value = event.text;
          if (els.targetText.value.length > 0) els.targetActions.hidden = false;
          if (event.elapsed !== undefined) {
            els.metricsText.textContent = `${event.tokens} tok · ${event.tps} tok/s · ${event.elapsed}s`;
          }
          fetchModels(false);
        } else if (event.type === "error") {
          throw new Error(event.message || "翻訳中にエラーが発生しました");
        }
      }
    }
  } catch (err) {
    if (err.name !== "AbortError") {
      showError("翻訳エラー: " + err.message);
    }
  } finally {
    setTranslatingUI(false);
  }
}

/* -------------------- Events -------------------- */
function bindEvents() {
  // PDF loading & arXiv search
  els.pdfUrlForm.addEventListener("submit", (e) => {
    e.preventDefault();
    handlePdfUrlOrSearchSubmit(els.pdfUrlInput.value);
  });

  els.closeArxivResultsBtn.addEventListener("click", () => {
    els.arxivResultsPanel.hidden = true;
  });

  els.pdfFileInput.addEventListener("change", (e) => {
    if (e.target.files && e.target.files[0]) {
      loadPdfFromFile(e.target.files[0]);
      e.target.value = "";
    }
  });

  els.emptyUploadBtn.addEventListener("click", () => els.pdfFileInput.click());

  // Drag & drop PDF onto left pane
  ["dragenter", "dragover"].forEach((ev) => {
    els.pdfViewport.addEventListener(ev, (e) => {
      e.preventDefault();
      els.pdfViewport.classList.add("drag-over");
    });
  });
  ["dragleave", "drop"].forEach((ev) => {
    els.pdfViewport.addEventListener(ev, (e) => {
      e.preventDefault();
      els.pdfViewport.classList.remove("drag-over");
    });
  });
  els.pdfViewport.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) loadPdfFromFile(file);
  });

  // PDF modes & navigation
  els.modeTextBtn.addEventListener("click", () => setPdfMode("text"));
  els.modeOcrBtn.addEventListener("click", () => setPdfMode("ocr"));

  els.prevPageBtn.addEventListener("click", () => scrollToPage(state.currentPage - 1));
  els.nextPageBtn.addEventListener("click", () => scrollToPage(state.currentPage + 1));
  els.zoomOutBtn.addEventListener("click", () => {
    state.pdfScale = Math.max(0.5, +(state.pdfScale - 0.15).toFixed(2));
    renderAllPages();
  });
  els.zoomInBtn.addEventListener("click", () => {
    state.pdfScale = Math.min(3.0, +(state.pdfScale + 0.15).toFixed(2));
    renderAllPages();
  });
  els.zoomFitBtn.addEventListener("click", () => fitPdfToWidth(true));
  els.pdfViewport.addEventListener("scroll", syncCurrentPageOnScroll);

  // Text selection popover inside PDF
  els.pdfPages.addEventListener("mouseup", (e) => {
    setTimeout(() => handlePdfTextSelection(e), 10);
  });

  els.appendSelectionBtn.addEventListener("click", () => {
    const text = state.pendingSelectedText;
    hideSelectionPopover();
    window.getSelection()?.removeAllRanges();
    insertIntoSource(text, "append");
    setPdfStatus(`原文へ追加しました（${text.length} 文字）`);
  });

  els.replaceSelectionBtn.addEventListener("click", () => {
    const text = state.pendingSelectedText;
    hideSelectionPopover();
    window.getSelection()?.removeAllRanges();
    insertIntoSource(text, "replace");
    setPdfStatus(`原文をクリアして挿入しました（${text.length} 文字）`);
  });

  document.addEventListener("keydown", (e) => {
    if (els.selectionPopover.hidden) return;
    if (e.key === "Escape") {
      hideSelectionPopover();
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (els.appendModeCheck.checked) {
        els.appendSelectionBtn.click();
      } else {
        els.replaceSelectionBtn.click();
      }
    }
  });

  document.addEventListener("mousedown", (e) => {
    if (!e.target.closest(".selection-popover")) {
      hideSelectionPopover();
    }
    if (!e.target.closest(".lang-combobox")) {
      closeAllPopovers();
    }
  });

  // Languages & Translation
  els.sourceLangTrigger.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover("source");
  });
  els.targetLangTrigger.addEventListener("click", (e) => {
    e.stopPropagation();
    togglePopover("target");
  });
  els.sourceLangSearch.addEventListener("input", (e) => renderLanguageList("source", e.target.value));
  els.targetLangSearch.addEventListener("input", (e) => renderLanguageList("target", e.target.value));

  els.japaneseFormSelect.addEventListener("change", () => {
    if (els.sourceText.value.trim()) runTranslate();
  });
  els.englishVariantSelect.addEventListener("change", () => {
    if (els.sourceText.value.trim()) runTranslate();
  });

  els.sourceText.addEventListener("input", updateCharCounter);
  els.sourceText.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      runTranslate();
    }
  });

  els.clearBtn.addEventListener("click", () => {
    els.sourceText.value = "";
    els.targetText.value = "";
    els.targetActions.hidden = true;
    els.metricsText.textContent = "";
    showError("");
    updateCharCounter();
    els.sourceText.focus();
  });

  els.translateBtn.addEventListener("click", runTranslate);

  els.swapBtn.addEventListener("click", () => {
    const prevSource = state.sourceLang;
    const prevTarget = state.targetLang;
    state.sourceLang = prevTarget === "ja-easy" ? "ja" : prevTarget;
    state.targetLang = prevSource === "auto" ? (state.sourceLang === "ja" ? "en" : "ja") : prevSource;

    const prevTargetText = els.targetText.value;
    if (prevTargetText.trim()) {
      els.sourceText.value = prevTargetText;
      els.targetText.value = "";
      els.targetActions.hidden = true;
      els.metricsText.textContent = "";
      updateCharCounter();
    }
    updateLanguageLabels();
  });

  els.copySourceBtn.addEventListener("click", async () => {
    if (!els.sourceText.value) return;
    try {
      await navigator.clipboard.writeText(els.sourceText.value);
    } catch {
      els.sourceText.select();
      document.execCommand("copy");
    }
    els.copySourceBtn.classList.add("copied");
    els.copySourceBtn.title = "コピーしました";
    setTimeout(() => {
      els.copySourceBtn.classList.remove("copied");
      els.copySourceBtn.title = "原文をコピー";
    }, 1500);
  });

  els.copyBtn.addEventListener("click", async () => {
    if (!els.targetText.value) return;
    try {
      await navigator.clipboard.writeText(els.targetText.value);
      els.copyBtnLabel.textContent = "コピー済";
      setTimeout(() => {
        els.copyBtnLabel.textContent = "コピー";
      }, 1500);
    } catch {
      els.targetText.select();
      document.execCommand("copy");
    }
  });

  // Advanced options
  els.advancedToggle.addEventListener("click", () => {
    const expanded = els.advancedToggle.getAttribute("aria-expanded") === "true";
    els.advancedToggle.setAttribute("aria-expanded", String(!expanded));
    els.advancedBody.hidden = expanded;
  });
  els.contextInput.addEventListener("input", updateAdvancedBadge);
  els.addGlossaryBtn.addEventListener("click", () => addGlossaryRow());

  // Model switching & modal
  els.modelSelect.addEventListener("change", (e) => switchModel(e.target.value));
  els.refreshModelsBtn.addEventListener("click", () => fetchModels(true));
  els.openModelModalBtn.addEventListener("click", () => {
    fetchModels(true);
    els.modelModalBackdrop.hidden = false;
  });
  els.closeModelModalBtn.addEventListener("click", () => {
    els.modelModalBackdrop.hidden = true;
  });
  els.modelModalBackdrop.addEventListener("click", (e) => {
    if (e.target === els.modelModalBackdrop) els.modelModalBackdrop.hidden = true;
  });
  els.loadCustomModelBtn.addEventListener("click", async () => {
    const customId = els.customModelInput.value.trim();
    if (!customId) return;
    await switchModel(customId);
    els.customModelInput.value = "";
  });
}

/* -------------------- Init -------------------- */
initTheme();
initSplitResizer();
bindEvents();
addGlossaryRow();
updateCharCounter();
updatePdfControls();
loadLanguages();
fetchModels(false);
