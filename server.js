"use strict";

/* ============================================================
   AgriScan — backend proxy (optional)
   ทำหน้าที่:
   - เสิร์ฟไฟล์หน้าเว็บ (index.html, styles.css, app.js)
   - รับภาพจาก frontend แล้วส่งต่อให้ AI Vision API
   - เก็บ API key ไว้ฝั่งเซิร์ฟเวอร์ (.env) ไม่หลุดไปที่เบราว์เซอร์

   ใช้ได้กับ Node.js 18+ (มี fetch ในตัว) โดยไม่ต้องลง dependency ใดๆ
   ============================================================ */

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = process.env.PORT || 3000;
// รองรับชื่อ env หลายแบบ (ANTHROPIC_*) เพื่อความสะดวก
const AI_API_KEY = process.env.AI_API_KEY || process.env.ANTHROPIC_API_KEY || "";
const AI_API_URL = process.env.AI_API_URL || process.env.ANTHROPIC_BASE_URL || "https://api.maxplus-ai.cc";
const AI_MODEL = process.env.AI_MODEL || "claude-3-5-sonnet-20241022";

// Gemini (ตัวสำรอง)
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || "";
const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-1.5-flash";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
};

const server = http.createServer(async (req, res) => {
  // ---- API: analyze ----
  if (req.method === "POST" && req.url === "/api/analyze") {
    return handleAnalyze(req, res);
  }

  // ---- Static files ----
  let filePath = req.url === "/" ? "/index.html" : decodeURIComponent(req.url.split("?")[0]);
  filePath = path.join(__dirname, path.normalize(filePath).replace(/^(\.\.[/\\])+/, ""));

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("404 Not Found");
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(filePath)] || "application/octet-stream" });
    res.end(data);
  });
});

function handleAnalyze(req, res) {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
    if (body.length > 12 * 1024 * 1024) req.destroy(); // จำกัด 12MB กันภาพใหญ่เกินไป
  });
  req.on("end", async () => {
    try {
      const { image, mode } = JSON.parse(body);
      if (!image) throw new Error("missing image");

      const hasClaude = AI_API_KEY && AI_API_URL;
      if (!hasClaude && !GEMINI_API_KEY) {
        res.writeHead(501, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ error: "AI API not configured" }));
      }

      // ลำดับผู้ให้บริการ (ปรับได้ผ่าน env AI_PROVIDER_ORDER เช่น "gemini,claude")
      const order = (process.env.AI_PROVIDER_ORDER || "gemini,claude")
        .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      const available = order.filter((p) =>
        (p === "claude" && hasClaude) || (p === "gemini" && GEMINI_API_KEY));

      const errors = [];
      let result = null;
      for (let i = 0; i < available.length; i++) {
        const provider = available[i];
        // ตัวหลัก (ตัวแรก) retry ได้ ; ตัวสำรองยิงครั้งเดียวแล้วข้ามเพื่อความเร็ว
        const allowRetry = i === 0;
        try {
          result = provider === "claude"
            ? await callClaude(image, mode, allowRetry)
            : await callGemini(image, mode, allowRetry);
          if (result) break;
        } catch (e) {
          errors.push(provider + ": " + (e.message || e));
        }
      }

      if (!result) {
        // ผู้ให้บริการทั้งหมดล่ม -> ให้ frontend ใช้ fallback ในเครื่อง
        res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
        return res.end(JSON.stringify({ error: "ผู้ให้บริการ AI ไม่พร้อมใช้งาน", detail: errors }));
      }

      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: String(err.message || err) }));
    }
  });
}

/* fetch พร้อม timeout กัน hang */
async function fetchWithTimeout(url, opts, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

/* ---------- prompt ที่ใช้ร่วมกันทุกผู้ให้บริการ ---------- */
function buildPrompt(mode) {
  const task =
    mode === "soil"
      ? "วิเคราะห์สภาพดิน/พื้นในภาพ: ประเมินความชื้น อินทรียวัตถุ และความเหมาะสมต่อการเพาะปลูก"
      : "วิเคราะห์พืชในภาพ: ระบุว่าเป็นพืช/ผัก/ผลไม้ชนิดอะไร แล้ววิเคราะห์โรคหรือความผิดปกติ อาการที่พบ ความรุนแรง และสาเหตุที่เป็นไปได้";
  const schema =
    "ตอบกลับเป็น JSON เท่านั้น ห้ามมีข้อความอื่นนอก JSON โครงสร้าง: " +
    '{"species":"ชื่อพืช/ผัก/ผลไม้ที่ระบุได้ เช่น มะเขือเทศ, ข้าว, มะม่วง (ถ้าเป็นดินให้ใส่ \\"-\\")",' +
    '"level":"ok|warning|danger","title":"สั้นกระชับ","description":"คำอธิบาย 1-2 ประโยค",' +
    '"confidence":<ตัวเลข 0-100>,"metrics":[{"label":"ชื่อตัวชี้วัด","value":<0-100>}],' +
    '"advice":["คำแนะนำ"]} ' +
    'level="ok" เมื่อปกติ, "warning" เมื่อควรเฝ้าระวัง, "danger" เมื่อต้องรีบจัดการ. ' +
    "ระบุ species ให้เจาะจงที่สุดเท่าที่เห็นในภาพ ถ้าระบุชนิดไม่ได้ให้ใส่ \"ไม่สามารถระบุได้\". " +
    "ใส่ metrics 2-3 รายการ และ advice 2-4 ข้อ ตอบเป็นภาษาไทย";
  return { task, schema };
}

/* แยก data URL -> { mediaType, base64 } */
function parseDataUrl(imageDataUrl) {
  const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/.exec(imageDataUrl || "");
  if (!m) throw new Error("invalid image data");
  return { mediaType: m[1], base64: m[2] };
}

/* เรียก Anthropic-compatible Vision API (Claude) ผ่าน base URL ที่ตั้งไว้ */
async function callClaude(imageDataUrl, mode, allowRetry = true) {
  const { mediaType, base64 } = parseDataUrl(imageDataUrl);
  const { task, schema } = buildPrompt(mode);

  const body = JSON.stringify({
    model: AI_MODEL,
    max_tokens: 1024,
    system: "คุณเป็นผู้เชี่ยวชาญด้านการเกษตร " + schema,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: base64 } },
          { type: "text", text: task + " ตอบกลับเป็น JSON ตามรูปแบบที่กำหนดเท่านั้น" },
        ],
      },
    ],
  });

  const endpoint = AI_API_URL.replace(/\/$/, "") + "/v1/messages";
  const headers = {
    "Content-Type": "application/json",
    "x-api-key": AI_API_KEY,
    "anthropic-version": "2023-06-01",
  };

  // ลองครั้งเดียวถ้ามีตัวสำรอง (เร็ว) ; retry เฉพาะเมื่อเป็นตัวสุดท้าย
  const maxAttempts = allowRetry ? 3 : 1;
  let resp, lastDetail = "";
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      resp = await fetchWithTimeout(endpoint, { method: "POST", headers, body }, 12000);
    } catch (e) {
      lastDetail = e.name === "AbortError" ? "timeout" : String(e.message || e);
      if (attempt === maxAttempts) throw new Error("API " + lastDetail);
      continue;
    }
    if (resp.ok) break;
    lastDetail = await resp.text().catch(() => "");
    if (![429, 503, 529].includes(resp.status) || attempt === maxAttempts) break;
    await new Promise((r) => setTimeout(r, attempt * 1200)); // backoff
  }

  if (!resp.ok) {
    throw new Error("API error " + resp.status + " " + lastDetail.slice(0, 200));
  }

  const data = await resp.json();
  const text = (data.content || []).map((c) => c.text || "").join("").trim();
  return normalizeResult(text, mode);
}

/* เรียก Google Gemini Vision API (ตัวสำรอง) — ลองหลายโมเดลถ้าตัวแรกโดน 429 */
async function callGemini(imageDataUrl, mode, allowRetry = true) {
  const { mediaType, base64 } = parseDataUrl(imageDataUrl);
  const { task, schema } = buildPrompt(mode);

  const body = JSON.stringify({
    contents: [
      {
        role: "user",
        parts: [
          { text: "คุณเป็นผู้เชี่ยวชาญด้านการเกษตร " + task + " " + schema },
          { inline_data: { mime_type: mediaType, data: base64 } },
        ],
      },
    ],
    generationConfig: { temperature: 0.4, responseMimeType: "application/json" },
  });

  // รายการโมเดล (คั่นด้วย ,) — ถ้าตัวแรกเต็มโควต้าจะสลับไปตัวถัดไป
  const models = GEMINI_MODEL.split(",").map((s) => s.trim()).filter(Boolean);
  let lastDetail = "";

  for (let mi = 0; mi < models.length; mi++) {
    const model = models[mi];
    const endpoint =
      "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(GEMINI_API_KEY);

    // retry เฉพาะโมเดลสุดท้ายในรายการ (ตัวอื่นโดน 429 ก็สลับเลย เร็วกว่า)
    const maxAttempts = allowRetry && mi === models.length - 1 ? 2 : 1;
    let resp = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        resp = await fetchWithTimeout(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        }, 12000);
      } catch (e) {
        lastDetail = e.name === "AbortError" ? "timeout" : String(e.message || e);
        resp = null;
        break;
      }
      if (resp.ok) break;
      lastDetail = model + ": " + (await resp.text().catch(() => "")).slice(0, 120);
      if (![429, 500, 503].includes(resp.status) || attempt === maxAttempts) break;
      await new Promise((r) => setTimeout(r, 1000));
    }

    if (resp && resp.ok) {
      const data = await resp.json();
      const parts = data?.candidates?.[0]?.content?.parts || [];
      const text = parts.map((p) => p.text || "").join("").trim();
      return normalizeResult(text, mode);
    }
    // ไม่ผ่าน -> ลองโมเดลถัดไป
  }

  throw new Error("API error " + lastDetail.slice(0, 200));
}

/* แปลงข้อความ JSON จากโมเดลให้เป็นโครงสร้างที่ frontend ใช้ */
function normalizeResult(text, mode) {
  let parsed;
  try {
    // ตัดเอาเฉพาะส่วน JSON เผื่อโมเดลใส่ข้อความหุ้ม
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("ไม่สามารถอ่านผลลัพธ์จาก AI ได้");
  }
  const levels = ["ok", "warning", "danger"];
  return {
    source: "ai",
    mode,
    species: parsed.species ? String(parsed.species) : "",
    level: levels.includes(parsed.level) ? parsed.level : "warning",
    title: String(parsed.title || "ผลการวิเคราะห์"),
    description: String(parsed.description || ""),
    confidence: Math.max(0, Math.min(100, Number(parsed.confidence) || 0)),
    metrics: Array.isArray(parsed.metrics)
      ? parsed.metrics.slice(0, 4).map((x) => ({
          label: String(x.label || ""),
          value: Math.max(0, Math.min(100, Number(x.value) || 0)),
        }))
      : [],
    advice: Array.isArray(parsed.advice) ? parsed.advice.slice(0, 5).map(String) : [],
  };
}

server.listen(PORT, () => {
  console.log(`AgriScan running at http://localhost:${PORT}`);
  const providers = [];
  if (AI_API_KEY && AI_API_URL) providers.push("Claude (" + AI_MODEL + ")");
  if (GEMINI_API_KEY) providers.push("Gemini (" + GEMINI_MODEL + ")");
  if (providers.length) {
    console.log("✅ ผู้ให้บริการ AI ที่ตั้งค่าไว้:", providers.join(" → "));
  } else {
    console.log("ℹ️  ยังไม่ได้ตั้งค่า AI — หน้าเว็บจะใช้การวิเคราะห์ในเครื่องแทน");
  }
});
