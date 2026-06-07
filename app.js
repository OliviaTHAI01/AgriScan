"use strict";

/* ============================================================
   AgriScan — frontend logic
   - Camera capture + image upload
   - Sends image to backend /api/analyze (if available)
   - Falls back to a local heuristic analyzer when offline
   ============================================================ */

const API_ENDPOINT = "/api/analyze"; // backend proxy (keeps any API key server-side)

const el = (id) => document.getElementById(id);

const ui = {
  statusPill: el("statusPill"),
  modeLabel: el("modeLabel"),
  viewport: el("viewport"),
  video: el("video"),
  preview: el("preview"),
  viewportEmpty: el("viewportEmpty"),
  scanOverlay: el("scanOverlay"),
  canvas: el("canvas"),
  btnCamera: el("btnCamera"),
  btnShoot: el("btnShoot"),
  btnUpload: el("btnUpload"),
  btnAnalyze: el("btnAnalyze"),
  fileInput: el("fileInput"),
  resultEmpty: el("resultEmpty"),
  resultBody: el("resultBody"),
  loadingBox: el("loadingBox"),
  resultTime: el("resultTime"),
  gauge: el("gauge"),
  gaugeFill: el("gaugeFill"),
  gaugeValue: el("gaugeValue"),
  resultBadge: el("resultBadge"),
  speciesChip: el("speciesChip"),
  resultTitle: el("resultTitle"),
  resultDesc: el("resultDesc"),
  metricList: el("metricList"),
  adviceList: el("adviceList"),
  historyList: el("historyList"),
  btnClearHistory: el("btnClearHistory"),
  toast: el("toast"),
};

const state = {
  mode: "plant", // 'plant' | 'soil'
  stream: null,
  hasImage: false,
  imageData: null, // dataURL
};

const MODE_TEXT = { plant: "โรคพืช", soil: "สภาพดิน/พื้น" };
const HISTORY_KEY = "agriscan_history";

/* ---------------- Status + toast ---------------- */
function setStatus(text, kind = "ok") {
  ui.statusPill.className = "status-pill" + (kind === "ok" ? "" : " " + kind);
  ui.statusPill.innerHTML = '<span class="dot"></span> ' + text;
}
let toastTimer;
function toast(msg, isError = false) {
  ui.toast.textContent = msg;
  ui.toast.className = "toast show" + (isError ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (ui.toast.className = "toast"), 3200);
}

/* ---------------- Mode tabs ---------------- */
document.querySelectorAll(".mode-tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".mode-tab").forEach((t) => {
      t.classList.remove("is-active");
      t.setAttribute("aria-selected", "false");
    });
    tab.classList.add("is-active");
    tab.setAttribute("aria-selected", "true");
    state.mode = tab.dataset.mode;
    ui.modeLabel.textContent = "โหมด: " + MODE_TEXT[state.mode];
  });
});

/* ---------------- Camera ---------------- */
async function toggleCamera() {
  if (state.stream) return stopCamera();
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast("อุปกรณ์นี้ไม่รองรับการเปิดกล้อง", true);
    return;
  }
  try {
    setStatus("กำลังเปิดกล้อง…", "busy");
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } },
      audio: false,
    });
    ui.video.srcObject = state.stream;
    ui.video.hidden = false;
    ui.preview.hidden = true;
    ui.viewportEmpty.hidden = true;
    ui.btnShoot.disabled = false;
    ui.btnCamera.innerHTML = cameraOffIcon() + " ปิดกล้อง";
    setStatus("กล้องพร้อม", "ok");
  } catch (err) {
    setStatus("เปิดกล้องไม่สำเร็จ", "error");
    toast("ไม่สามารถเข้าถึงกล้องได้ ตรวจสอบสิทธิ์การใช้งาน", true);
  }
}

function stopCamera() {
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop());
    state.stream = null;
  }
  ui.video.hidden = true;
  ui.btnShoot.disabled = true;
  ui.btnCamera.innerHTML = cameraIcon() + " เปิดกล้อง";
  if (!state.hasImage) ui.viewportEmpty.hidden = false;
  setStatus("พร้อมใช้งาน", "ok");
}

function shoot() {
  if (!state.stream) return;
  const v = ui.video;
  const c = ui.canvas;
  c.width = v.videoWidth;
  c.height = v.videoHeight;
  c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
  state.imageData = c.toDataURL("image/jpeg", 0.85);
  showPreview(state.imageData);
  stopCamera();
  toast("ถ่ายภาพเรียบร้อย");
}

/* ---------------- Upload ---------------- */
ui.fileInput.addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (!file.type.startsWith("image/")) {
    toast("กรุณาเลือกไฟล์รูปภาพ", true);
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    state.imageData = reader.result;
    showPreview(state.imageData);
    if (state.stream) stopCamera();
    toast("อัปโหลดภาพเรียบร้อย");
  };
  reader.readAsDataURL(file);
});

function showPreview(dataUrl) {
  ui.preview.src = dataUrl;
  ui.preview.hidden = false;
  ui.video.hidden = true;
  ui.viewportEmpty.hidden = true;
  state.hasImage = true;
  ui.btnAnalyze.disabled = false;
}

/* ---------------- Analyze ---------------- */
async function analyze() {
  if (!state.imageData) return;
  ui.resultEmpty.hidden = true;
  ui.resultBody.hidden = true;
  ui.loadingBox.hidden = false;
  ui.scanOverlay.hidden = false;
  ui.btnAnalyze.disabled = true;
  setStatus("กำลังวิเคราะห์…", "busy");

  let result;
  try {
    result = await callBackend(state.imageData, state.mode);
  } catch (err) {
    // Backend unavailable -> local fallback
    result = await localAnalyze(state.imageData, state.mode);
    toast("ใช้การวิเคราะห์ในเครื่อง (ไม่พบเซิร์ฟเวอร์ AI)");
  }

  ui.loadingBox.hidden = true;
  ui.scanOverlay.hidden = true;
  ui.btnAnalyze.disabled = false;
  renderResult(result);
  saveHistory(result, state.imageData);
  setStatus("เสร็จสิ้น", "ok");
}

async function callBackend(imageData, mode) {
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(API_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: imageData, mode }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error("HTTP " + res.status);
    return await res.json();
  } finally {
    clearTimeout(timeout);
  }
}

/* ---------------- Local heuristic fallback ----------------
   Samples average color of the image and derives simple metrics.
   This keeps the app fully usable without any server/API key. */
function localAnalyze(dataUrl, mode) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = ui.canvas;
      const w = (c.width = 64), h = (c.height = 48);
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      const px = ctx.getImageData(0, 0, w, h).data;
      let r = 0, g = 0, b = 0, n = 0, brownish = 0, yellowish = 0, dark = 0;
      for (let i = 0; i < px.length; i += 4) {
        r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
        const R = px[i], G = px[i + 1], B = px[i + 2];
        if (R > 90 && R > B + 25 && G > B && Math.abs(R - G) < 70) brownish++;
        if (R > 150 && G > 140 && B < 110) yellowish++;
        if (R + G + B < 150) dark++;
      }
      r = r / n; g = g / n; b = b / n;
      const greenRatio = g / (r + g + b + 1);
      const brownRatio = brownish / n;
      const yellowRatio = yellowish / n;
      const darkRatio = dark / n;

      let out;
      if (mode === "soil") {
        out = analyzeSoil({ r, g, b, brownRatio, darkRatio, greenRatio });
      } else {
        out = analyzePlant({ greenRatio, yellowRatio, brownRatio, g });
      }
      // small delay to feel like processing
      setTimeout(() => resolve(out), 700);
    };
    img.onerror = () => resolve(fallbackResult(mode));
    img.src = dataUrl;
  });
}

function analyzePlant({ greenRatio, yellowRatio, brownRatio }) {
  let status, level, conf, title, desc, advice;
  if (greenRatio > 0.38 && yellowRatio < 0.06 && brownRatio < 0.12) {
    level = "ok";
    title = "พืชสุขภาพดี";
    desc = "ใบมีสีเขียวสม่ำเสมอ ไม่พบสัญญาณความผิดปกติที่ชัดเจน";
    conf = 78 + Math.round(greenRatio * 30);
    advice = [
      "รักษาการให้น้ำสม่ำเสมอ หลีกเลี่ยงน้ำขัง",
      "ตรวจใต้ใบเป็นระยะเพื่อเฝ้าระวังแมลงศัตรูพืช",
      "ให้ปุ๋ยตามรอบปกติของชนิดพืช",
    ];
  } else if (yellowRatio > 0.12) {
    level = "warning";
    title = "พบใบเหลือง (อาการขาดธาตุอาหาร)";
    desc = "พื้นที่ใบมีโทนเหลืองมากผิดปกติ อาจเกิดจากการขาดไนโตรเจนหรือธาตุเหล็ก";
    conf = 64 + Math.round(yellowRatio * 40);
    advice = [
      "ตรวจสอบการให้ปุ๋ยไนโตรเจนและธาตุรอง",
      "ตรวจค่า pH ของดิน ควรอยู่ช่วง 6.0–7.0",
      "ลดการให้น้ำหากดินแฉะเกินไป",
    ];
  } else {
    level = "danger";
    title = "พบจุด/รอยโรคบนใบ";
    desc = "พบบริเวณสีน้ำตาลหรือจุดที่อาจเกิดจากเชื้อราหรือโรคใบจุด ควรตรวจสอบเพิ่มเติม";
    conf = 60 + Math.round(brownRatio * 60);
    advice = [
      "แยกต้นที่มีอาการออกเพื่อลดการแพร่กระจาย",
      "ตัดแต่งใบที่เป็นโรคและทำลายอย่างถูกวิธี",
      "พิจารณาใช้สารชีวภัณฑ์หรือสารกำจัดเชื้อราตามคำแนะนำ",
    ];
  }
  conf = Math.min(96, Math.max(55, conf));
  return {
    source: "local",
    mode: "plant",
    level,
    title,
    description: desc,
    confidence: conf,
    metrics: [
      { label: "ความเขียวของใบ", value: pct(greenRatio * 2.4) },
      { label: "พื้นที่ใบเหลือง", value: pct(yellowRatio * 4) },
      { label: "จุด/รอยผิดปกติ", value: pct(brownRatio * 4) },
    ],
    advice,
  };
}

function analyzeSoil({ brownRatio, darkRatio, greenRatio }) {
  let level, title, desc, advice, conf;
  const moisture = Math.min(95, Math.round(darkRatio * 120 + 20));
  const organic = Math.min(95, Math.round(brownRatio * 90 + darkRatio * 40));

  if (darkRatio > 0.45) {
    level = "ok";
    title = "ดินชื้นและมีอินทรียวัตถุดี";
    desc = "ดินมีโทนเข้ม บ่งชี้ความชื้นและอินทรียวัตถุในระดับที่เหมาะสมต่อการเพาะปลูก";
    conf = 80;
    advice = [
      "เหมาะสำหรับการเพาะปลูกพืชทั่วไป",
      "รักษาการคลุมดินเพื่อกักเก็บความชื้น",
      "เติมปุ๋ยหมักเป็นระยะเพื่อคงคุณภาพดิน",
    ];
  } else if (greenRatio > 0.36) {
    level = "warning";
    title = "พบวัชพืช/พืชคลุมดินบนพื้นที่";
    desc = "ตรวจพบพื้นที่สีเขียวบนผิวดิน อาจเป็นวัชพืชที่ควรจัดการก่อนเพาะปลูก";
    conf = 68;
    advice = [
      "กำจัดวัชพืชก่อนเตรียมแปลง",
      "ไถพรวนเพื่อเพิ่มการระบายอากาศของดิน",
      "ตรวจค่าความชื้นก่อนหว่านเมล็ด",
    ];
  } else {
    level = "warning";
    title = "ดินค่อนข้างแห้ง";
    desc = "ดินมีโทนสว่างและแห้ง อาจต้องเพิ่มความชื้นและอินทรียวัตถุก่อนเพาะปลูก";
    conf = 72;
    advice = [
      "เพิ่มการให้น้ำหรือระบบน้ำหยด",
      "เติมปุ๋ยหมัก/อินทรียวัตถุเพื่อปรับปรุงโครงสร้างดิน",
      "คลุมดินด้วยฟางเพื่อลดการระเหยของน้ำ",
    ];
  }
  return {
    source: "local",
    mode: "soil",
    level,
    title,
    description: desc,
    confidence: conf,
    metrics: [
      { label: "ความชื้นโดยประมาณ", value: moisture },
      { label: "อินทรียวัตถุ", value: organic },
      { label: "พื้นที่พืชคลุมดิน", value: pct(greenRatio * 2.4) },
    ],
    advice,
  };
}

function fallbackResult(mode) {
  return {
    source: "local", mode, level: "warning",
    title: "ไม่สามารถประมวลผลภาพได้",
    description: "กรุณาลองถ่ายภาพใหม่ในที่ที่มีแสงเพียงพอ",
    confidence: 50, metrics: [], advice: ["ถ่ายภาพให้ชัดและมีแสงสว่างเพียงพอ"],
  };
}

const pct = (x) => Math.min(99, Math.max(2, Math.round(x * 100)));

/* ---------------- Render ---------------- */
const LEVEL_BADGE = {
  ok: { cls: "", text: "ปกติ" },
  warning: { cls: "warning", text: "ควรเฝ้าระวัง" },
  danger: { cls: "danger", text: "ต้องดำเนินการ" },
};
const LEVEL_COLOR = { ok: "#16a34a", warning: "#d97706", danger: "#dc2626" };

function renderResult(r) {
  ui.resultBody.hidden = false;
  ui.resultEmpty.hidden = true;
  ui.resultTime.textContent = new Date().toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" });

  const badge = LEVEL_BADGE[r.level] || LEVEL_BADGE.warning;
  ui.resultBadge.textContent = badge.text;
  ui.resultBadge.className = "badge " + badge.cls;

  // ชนิดพืช/ผัก/ผลไม้ (แสดงเฉพาะเมื่อระบุได้และไม่ใช่โหมดดิน)
  const sp = (r.species || "").trim();
  if (sp && sp !== "-" && sp !== "ไม่สามารถระบุได้") {
    ui.speciesChip.textContent = sp;
    ui.speciesChip.hidden = false;
  } else {
    ui.speciesChip.hidden = true;
  }

  ui.resultTitle.textContent = r.title;
  ui.resultDesc.textContent = r.description;

  const conf = Math.round(r.confidence || 0);
  animateGauge(conf, r.level);

  ui.metricList.innerHTML = (r.metrics || []).map((m) => `
    <li>
      <div class="metric-row"><span>${escapeHtml(m.label)}</span><span>${m.value}%</span></div>
      <div class="metric-bar"><i style="width:${m.value}%;background:${LEVEL_COLOR[r.level] || "#16a34a"}"></i></div>
    </li>`).join("");

  ui.adviceList.innerHTML = (r.advice || []).map((a) => `<li>${escapeHtml(a)}</li>`).join("");
}

/* วงแหวนความเชื่อมั่น: วิ่งเส้น + นับเลขขึ้น */
const GAUGE_CIRC = 2 * Math.PI * 52; // ≈ 326.7
const GAUGE_GRAD = {
  ok: ["#22c55e", "#38bdf8"],
  warning: ["#fbbf24", "#f59e0b"],
  danger: ["#f87171", "#ef4444"],
};
function animateGauge(target, level) {
  const fill = ui.gaugeFill;
  const [c1, c2] = GAUGE_GRAD[level] || GAUGE_GRAD.ok;
  const grad = document.getElementById("gaugeGrad");
  if (grad) {
    grad.children[0].setAttribute("stop-color", c1);
    grad.children[1].setAttribute("stop-color", c2);
  }
  if (!fill) { ui.gaugeValue.textContent = target + "%"; return; }
  fill.style.filter = "drop-shadow(0 0 6px " + c1 + "88)";
  // reset แล้วค่อยตั้งค่าใหม่เพื่อให้ transition เล่นทุกครั้ง
  fill.style.strokeDashoffset = GAUGE_CIRC;
  requestAnimationFrame(() => {
    fill.style.strokeDashoffset = GAUGE_CIRC * (1 - target / 100);
  });
  // นับเลขขึ้น
  const start = performance.now(), dur = 1000;
  function tick(now) {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    ui.gaugeValue.textContent = Math.round(target * eased) + "%";
    if (p < 1) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------------- History (localStorage) ---------------- */
function loadHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; }
  catch { return []; }
}
function saveHistory(result, thumb) {
  const list = loadHistory();
  list.unshift({
    title: result.title,
    level: result.level,
    mode: MODE_TEXT[result.mode] || result.mode,
    time: new Date().toISOString(),
    thumb,
  });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, 12)));
  renderHistory();
}
function renderHistory() {
  const list = loadHistory();
  if (!list.length) {
    ui.historyList.innerHTML = '<p class="muted history-empty">ยังไม่มีประวัติการใช้งาน</p>';
    return;
  }
  ui.historyList.innerHTML = list.map((h) => {
    const badge = LEVEL_BADGE[h.level] || LEVEL_BADGE.warning;
    const t = new Date(h.time).toLocaleString("th-TH", { dateStyle: "short", timeStyle: "short" });
    return `
      <div class="history-item">
        <img src="${h.thumb}" alt="" />
        <div class="history-meta">
          <strong>${escapeHtml(h.title)}</strong>
          <span>${escapeHtml(h.mode)} · ${t}</span>
        </div>
        <span class="badge ${badge.cls}">${badge.text}</span>
      </div>`;
  }).join("");
}
ui.btnClearHistory.addEventListener("click", () => {
  localStorage.removeItem(HISTORY_KEY);
  renderHistory();
  toast("ล้างประวัติแล้ว");
});

/* ---------------- Icons ---------------- */
function cameraIcon() {
  return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3Z"/><circle cx="12" cy="13" r="3.5"/></svg>';
}
function cameraOffIcon() {
  return '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 2l20 20M7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h13M9.5 4h5L17 7h3a2 2 0 0 1 2 2v8"/></svg>';
}

/* ---------------- Wire up ---------------- */
ui.btnCamera.addEventListener("click", toggleCamera);
ui.btnShoot.addEventListener("click", shoot);
ui.btnUpload.addEventListener("click", () => ui.fileInput.click());
ui.btnAnalyze.addEventListener("click", analyze);
window.addEventListener("beforeunload", stopCamera);

renderHistory();
