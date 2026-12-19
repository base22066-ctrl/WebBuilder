// Attached files: read in the browser and turned into text the AI can read.
// The AI behind Sage reads text only, so:
//   text, code, CSV, JSON, HTML  → read as they are
//   PDF                          → its text (scanned pages are read with OCR)
//   Word, Excel, PowerPoint      → their text (.docx, .xlsx, .pptx)
//   photos                       → the words in the picture, read with OCR
// Used by the chat composer and by the Website Wizard.
import { t } from "./i18n.js";
import { esc, toast, openDialog } from "./ui.js";

export const MAX_FILES = 6;
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_CHARS_FILE = 60000;     // one file
export const MAX_CHARS_TOTAL = 120000; // all files of one message
const OCR_PDF_PAGES = 10;
const TESSERACT = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const PDFJS_CDN = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/";

export const ACCEPT = [
  "image/*", ".pdf", ".docx", ".xlsx", ".pptx",
  ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".css", ".js", ".mjs", ".ts",
  ".py", ".sql", ".yml", ".yaml", ".ini", ".log", ".srt", ".vtt", ".rtf", ".svg",
].join(",");

const TEXT_EXT = new Set(["txt", "md", "markdown", "csv", "tsv", "json", "xml", "html", "htm", "css", "js", "mjs", "cjs", "ts", "tsx", "jsx",
  "py", "sql", "yml", "yaml", "ini", "toml", "log", "srt", "vtt", "rtf", "svg", "sh", "bat", "c", "h", "cpp", "java", "cs", "php", "rb", "go", "rs", "kt", "swift", "dart", "vue", "env", "conf"]);
const IMG_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif", "tif", "tiff", "avif"]);
const OLD_OFFICE = { doc: "docx", xls: "xlsx", ppt: "pptx" };

export const clip = '<svg viewBox="0 0 24 24"><path d="M20.5 11.5l-8.3 8.3a5 5 0 0 1-7.1-7.1l8.3-8.3a3.3 3.3 0 0 1 4.7 4.7l-8.3 8.3a1.7 1.7 0 0 1-2.4-2.4l7.6-7.6"/></svg>';
const kindIcon = {
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9 9"/></svg>',
  pdf: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
  sheet: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16M10 3v18"/></svg>',
  slides: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>',
};
const iconFor = (kind) => kind === "image" ? kindIcon.image : kind === "pdf" ? kindIcon.pdf : kind === "xlsx" ? kindIcon.sheet : kind === "pptx" ? kindIcon.slides : kindIcon.file;

const KIND_LABEL = { image: "Photo", pdf: "PDF", docx: "Word", xlsx: "Excel", pptx: "PowerPoint", text: "Text" };
export const fmtBytes = (n) => n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`;
const extOf = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";

function kindOf(file) {
  const ext = extOf(file.name);
  const type = file.type || "";
  if (type.startsWith("image/") && type !== "image/svg+xml") return "image";
  if (IMG_EXT.has(ext)) return "image";
  if (ext === "pdf" || type === "application/pdf") return "pdf";
  if (ext === "docx" || ext === "xlsx" || ext === "pptx") return ext;
  if (OLD_OFFICE[ext]) return "old:" + ext;
  if (TEXT_EXT.has(ext) || type.startsWith("text/") || /json|xml|javascript/.test(type)) return "text";
  return "unknown";
}

/* ---------------- loading the helpers (only when needed) ---------------- */
const loaded = new Map();
function loadScript(src) {
  if (!loaded.has(src)) {
    loaded.set(src, new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.onload = resolve;
      s.onerror = () => { loaded.delete(src); reject(new Error(t("Couldn't load the file reader. Check your connection and try again."))); };
      document.head.appendChild(s);
    }));
  }
  return loaded.get(src);
}
let pdfjsP = null;
function pdfjs() {
  if (!pdfjsP) {
    pdfjsP = import("../vendor/pdfjs/pdf.min.mjs").then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
      return lib;
    }).catch((e) => { pdfjsP = null; throw e; });
  }
  return pdfjsP;
}
async function jszip() {
  await loadScript(new URL("../vendor/jszip.min.js", import.meta.url).href);
  return window.JSZip;
}

// One OCR worker for English + Arabic, made on first use and kept.
let ocrP = null;
let ocrProgress = null;
function ocrWorker() {
  if (!ocrP) {
    ocrP = (async () => {
      await loadScript(TESSERACT);
      return window.Tesseract.createWorker(["eng", "ara"], 1, {
        logger: (m) => { if (m.status === "recognizing text" && ocrProgress) ocrProgress(m.progress); },
      });
    })().catch((e) => { ocrP = null; throw e; });
  }
  return ocrP;
}
async function ocr(canvas, onProgress) {
  const w = await ocrWorker();
  ocrProgress = onProgress;
  try {
    const { data } = await w.recognize(canvas);
    return (data.text || "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  } finally { ocrProgress = null; }
}

/* ---------------- reading each kind ---------------- */
async function decodeText(buf) {
  const bytes = new Uint8Array(buf);
  if (bytes.subarray(0, 4096).includes(0)) throw new Error(t("This file isn't text, so it can't be read."));
  let s = new TextDecoder("utf-8").decode(bytes);
  const bad = (s.match(/\uFFFD/g) || []).length;
  if (bad > 3 && bad > s.length / 200) {
    // Older Arabic files are often saved as Windows-1256.
    try { s = new TextDecoder("windows-1256").decode(bytes); } catch { /* keep UTF-8 */ }
  }
  return s.replace(/^\uFEFF/, "");
}

async function imageCanvas(file, maxSide) {
  let src;
  try { src = await createImageBitmap(file); }
  catch {
    src = await new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(t("This picture couldn't be opened. Try a JPG or PNG."))); };
      img.src = url;
    });
  }
  const w0 = src.width, h0 = src.height;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w0 * scale));
  c.height = Math.max(1, Math.round(h0 * scale));
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0, c.width, c.height);
  src.close?.();
  return c;
}
function thumbOf(canvas) {
  const s = 120 / Math.max(canvas.width, canvas.height);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(canvas.width * Math.min(1, s)));
  c.height = Math.max(1, Math.round(canvas.height * Math.min(1, s)));
  c.getContext("2d").drawImage(canvas, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.7);
}

async function readImage(file, item, report) {
  report(t("Opening the picture…"));
  const canvas = await imageCanvas(file, 2200);
  item.thumb = thumbOf(canvas);
  report(t("Reading the words in the picture…"));
  const text = await ocr(canvas, (p) => report(t("Reading the words in the picture… {n}%", { n: Math.round(p * 100) })));
  return text;
}

async function readPdf(file, item, report) {
  report(t("Opening the PDF…"));
  const lib = await pdfjs();
  const task = lib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    cMapUrl: PDFJS_CDN + "cmaps/", cMapPacked: true,
    standardFontDataUrl: PDFJS_CDN + "standard_fonts/", wasmUrl: PDFJS_CDN + "wasm/",
    isEvalSupported: false,
  });
  const doc = await task.promise;
  item.pages = doc.numPages;
  const out = [];
  let chars = 0;
  for (let i = 1; i <= doc.numPages && chars < MAX_CHARS_FILE; i++) {
    report(t("Reading page {n} of {of}…", { n: i, of: doc.numPages }));
    const page = await doc.getPage(i);
    const tc = await page.getTextContent();
    let s = "";
    for (const it of tc.items) {
      if (typeof it.str !== "string") continue;
      s += it.str + (it.hasEOL ? "\n" : " ");
    }
    s = s.replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").trim();
    out.push(s);
    chars += s.length;
  }
  // Most pages without text: probably scanned. Read the first pages with OCR.
  const empty = out.filter((x) => x.replace(/\s/g, "").length < 15).length;
  if (empty > out.length / 2) try {
    const n = Math.min(doc.numPages, OCR_PDF_PAGES);
    const ocrd = [];
    for (let i = 1; i <= n; i++) {
      report(t("Scanned page: reading page {n} of {of}…", { n: i, of: n }));
      const page = await doc.getPage(i);
      const vp0 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(3, 1800 / vp0.width) });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const g = c.getContext("2d");
      g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, canvas: c, viewport: vp }).promise;
      if (i === 1) item.thumb = thumbOf(c);
      ocrd.push(await ocr(c, (p) => report(t("Scanned page: reading page {n} of {of}… {p}%", { n: i, of: n, p: Math.round(p * 100) }))));
    }
    item.ocr = true;
    if (doc.numPages > n) item.note = t("Only the first {n} pages were read (scanned PDF).", { n });
    task.destroy();
    return ocrd.map((s, i) => `--- Page ${i + 1} ---\n${s}`).join("\n\n");
  } catch (e) {
    // OCR not available: keep whatever text there was.
    if (!out.join("").trim()) throw e;
    item.ocr = false;
  }
  task.destroy();
  return out.map((s, i) => `--- Page ${i + 1} ---\n${s}`).join("\n\n");
}

const xml = (s) => new DOMParser().parseFromString(s, "application/xml");
const kids = (n) => Array.from(n?.children || []);
const ln = (n) => n.localName;

function docxText(docXml) {
  const body = docXml.getElementsByTagNameNS("*", "body")[0];
  if (!body) return "";
  const para = (p) => {
    let s = "";
    const walk = (n) => {
      for (const c of kids(n)) {
        const name = ln(c);
        if (name === "t") s += c.textContent;
        else if (name === "tab") s += "\t";
        else if (name === "br" || name === "cr") s += "\n";
        else if (name !== "rPr" && name !== "pPr" && name !== "instrText" && name !== "delText") walk(c);
      }
    };
    walk(p);
    return s;
  };
  const lines = [];
  const block = (n) => {
    for (const c of kids(n)) {
      if (ln(c) === "p") lines.push(para(c));
      else if (ln(c) === "tbl") {
        for (const tr of kids(c).filter((x) => ln(x) === "tr")) {
          const cells = kids(tr).filter((x) => ln(x) === "tc").map((tc) => kids(tc).filter((x) => ln(x) === "p").map(para).join(" ").trim());
          lines.push("| " + cells.join(" | ") + " |");
        }
        lines.push("");
      } else if (ln(c) === "sdt" || ln(c) === "sdtContent" || ln(c) === "customXml") block(c);
    }
  };
  block(body);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

async function readDocx(file, item, report) {
  report(t("Reading the document…"));
  const zip = await (await jszip()).loadAsync(await file.arrayBuffer());
  const main = zip.file("word/document.xml");
  if (!main) throw new Error(t("This Word file couldn't be read."));
  return docxText(xml(await main.async("string")));
}

const colNo = (ref) => { let n = 0; for (const ch of String(ref).replace(/[0-9]/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
const csvCell = (v) => /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;

async function readXlsx(file, item, report) {
  report(t("Reading the spreadsheet…"));
  const zip = await (await jszip()).loadAsync(await file.arrayBuffer());
  const shared = [];
  const ss = zip.file("xl/sharedStrings.xml");
  if (ss) for (const si of xml(await ss.async("string")).getElementsByTagNameNS("*", "si")) {
    shared.push(Array.from(si.getElementsByTagNameNS("*", "t")).filter((x) => ln(x.parentNode) !== "rPh").map((x) => x.textContent).join(""));
  }
  const wb = zip.file("xl/workbook.xml");
  if (!wb) throw new Error(t("This Excel file couldn't be read."));
  const rels = {};
  const relFile = zip.file("xl/_rels/workbook.xml.rels");
  if (relFile) for (const r of xml(await relFile.async("string")).getElementsByTagNameNS("*", "Relationship")) rels[r.getAttribute("Id")] = r.getAttribute("Target");
  const sheets = Array.from(xml(await wb.async("string")).getElementsByTagNameNS("*", "sheet"));
  const out = [];
  let chars = 0;
  for (let i = 0; i < sheets.length && chars < MAX_CHARS_FILE; i++) {
    const sh = sheets[i];
    const rid = sh.getAttribute("r:id") || sh.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
    let target = rels[rid] || `worksheets/sheet${i + 1}.xml`;
    target = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
    const f = zip.file(target);
    if (!f) continue;
    report(t("Reading sheet {n} of {of}…", { n: i + 1, of: sheets.length }));
    const doc = xml(await f.async("string"));
    const rows = [];
    for (const row of doc.getElementsByTagNameNS("*", "row")) {
      const vals = [];
      let next = 0;
      for (const c of kids(row).filter((x) => ln(x) === "c")) {
        const at = c.getAttribute("r") ? colNo(c.getAttribute("r")) : next;
        while (vals.length < at) vals.push("");
        const type = c.getAttribute("t");
        const v = kids(c).find((x) => ln(x) === "v")?.textContent ?? "";
        let s;
        if (type === "s") s = shared[Number(v)] ?? "";
        else if (type === "inlineStr") s = Array.from(c.getElementsByTagNameNS("*", "t")).map((x) => x.textContent).join("");
        else if (type === "b") s = v === "1" ? "TRUE" : "FALSE";
        else s = v;
        vals.push(String(s).trim());
        next = at + 1;
      }
      while (vals.length && !vals[vals.length - 1]) vals.pop();
      if (vals.length) { rows.push(vals.map(csvCell).join(",")); chars += rows[rows.length - 1].length; }
      if (chars > MAX_CHARS_FILE) break;
    }
    if (rows.length) out.push(`--- Sheet: ${sh.getAttribute("name") || i + 1} ---\n${rows.join("\n")}`);
  }
  return out.join("\n\n");
}

async function readPptx(file, item, report) {
  report(t("Reading the slides…"));
  const zip = await (await jszip()).loadAsync(await file.arrayBuffer());
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));
  item.pages = names.length;
  const out = [];
  for (let i = 0; i < names.length; i++) {
    const doc = xml(await zip.file(names[i]).async("string"));
    const paras = Array.from(doc.getElementsByTagNameNS("*", "p"))
      .map((p) => Array.from(p.getElementsByTagNameNS("*", "t")).map((x) => x.textContent).join("").trim())
      .filter(Boolean);
    out.push(`--- Slide ${i + 1} ---\n${paras.join("\n")}`);
  }
  return out.join("\n\n");
}

/* ---------------- one file ---------------- */
let seq = 0;
// Reads a file into an attachment: { id, name, size, kind, status, text, ... }.
// onUpdate(item) is called as it goes (status "reading" → "ready" or "error").
export async function readAttachment(file, onUpdate) {
  const item = { id: `f${Date.now().toString(36)}${++seq}`, name: file.name || "file", size: file.size, kind: kindOf(file), status: "reading", progress: t("Waiting…"), text: "" };
  const report = (p) => { if (item.status === "reading") { item.progress = p; onUpdate?.(item); } };
  onUpdate?.(item);
  try {
    if (item.kind.startsWith("old:")) {
      const ext = item.kind.slice(4);
      throw new Error(t("Old .{ext} files can't be read. Save it as .{to} first.", { ext, to: OLD_OFFICE[ext] }));
    }
    if (item.kind === "unknown") throw new Error(t("This kind of file can't be read. Try PDF, Word, Excel, PowerPoint, a photo or a text file."));
    if (file.size > MAX_BYTES) throw new Error(t("This file is too big (more than {n}).", { n: fmtBytes(MAX_BYTES) }));
    let text;
    if (item.kind === "image") text = await readImage(file, item, report);
    else if (item.kind === "pdf") text = await readPdf(file, item, report);
    else if (item.kind === "docx") text = await readDocx(file, item, report);
    else if (item.kind === "xlsx") text = await readXlsx(file, item, report);
    else if (item.kind === "pptx") text = await readPptx(file, item, report);
    else text = await decodeText(await file.arrayBuffer());
    text = String(text || "").trim();
    if (text.length > MAX_CHARS_FILE) { text = text.slice(0, MAX_CHARS_FILE); item.truncated = true; }
    if (!text && item.kind !== "image") throw new Error(t("No text was found in this file."));
    item.text = text;
    item.status = "ready";
  } catch (e) {
    console.warn("attachment", e);
    item.status = "error";
    item.error = e?.message || t("This file couldn't be read.");
  }
  delete item.progress;
  onUpdate?.(item);
  return item;
}

// What is kept with a message (no live state).
export const savedFile = (f) => {
  const o = { name: f.name, size: f.size, kind: f.kind, text: f.text };
  for (const k of ["pages", "thumb", "truncated", "ocr", "note"]) if (f[k]) o[k] = f[k];
  return o;
};

/* ---------------- text for the AI ---------------- */
function describe(f) {
  const bits = [KIND_LABEL[f.kind] || "File"];
  if (f.pages) bits.push(f.kind === "pptx" ? `${f.pages} slides` : `${f.pages} pages`);
  if (f.kind === "image") bits.push("only the words in the picture were read with OCR, so there may be mistakes; you can't see the picture itself");
  else if (f.ocr) bits.push("scanned, read with OCR, so there may be mistakes");
  if (f.truncated) bits.push("too long, only the first part is included");
  return bits.join("; ");
}
export function filesBlock(files) {
  const list = (files || []).filter((f) => f && typeof f.text === "string");
  if (!list.length) return "";
  const parts = [`The user attached ${list.length === 1 ? "a file" : `${list.length} files`}. ${list.length === 1 ? "Its" : "Their"} content was turned into text:`];
  for (const f of list) {
    parts.push(`\n=== File: ${f.name} (${describe(f)}) ===\n${f.text || "(No readable text was found in this picture.)"}\n=== End of ${f.name} ===`);
  }
  return parts.join("\n");
}
// The user's message with its files, as the AI should see it.
export function withFiles(text, files) {
  const block = filesBlock(files);
  if (!block) return text;
  return `${block}\n\n${text && text.trim() ? text : "(The user sent the file without a message. Say briefly what it is and ask what they would like to do with it.)"}`;
}

/* ---------------- chips ---------------- */
export function chipHtml(f, { removable = false, index = 0 } = {}) {
  const state = f.status === "reading" ? " reading" : f.status === "error" ? " error" : "";
  const sub = f.status === "reading" ? (f.progress || t("Reading…"))
    : f.status === "error" ? f.error
    : [t(KIND_LABEL[f.kind] || "File"), f.pages ? (f.kind === "pptx" ? t(f.pages === 1 ? "1 slide" : "{n} slides", { n: f.pages }) : t(f.pages === 1 ? "1 page" : "{n} pages", { n: f.pages })) : fmtBytes(f.size || 0)].join(" · ");
  const pic = f.thumb ? `<img class="att-thumb" src="${esc(f.thumb)}" alt="">` : `<span class="att-ic">${f.status === "reading" ? '<span class="spin"></span>' : iconFor(f.kind)}</span>`;
  return `<div class="att-chip${state}${removable ? " rm" : ""}" data-att="${index}">
      <button type="button" class="att-main" data-att-open="${index}" title="${esc(f.name)}">${pic}<span class="att-text"><b dir="auto">${esc(f.name)}</b><small dir="auto">${esc(sub)}</small></span></button>
      ${removable ? `<button type="button" class="att-x" data-att-x="${index}" aria-label="${esc(t("Remove"))}"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>` : ""}
    </div>`;
}

// Shows what was read from a file, so the person can check it.
export function showFileText(f) {
  if (f.status === "reading") { toast(t("Still reading this file…")); return; }
  if (f.status === "error") { toast(f.error, 4000); return; }
  const notes = [];
  if (f.kind === "image") notes.push(t("Only the words in a picture can be read. The AI can't see the picture itself."));
  if (f.ocr) notes.push(t("This was read from scanned pages, so some words may be wrong."));
  if (f.truncated) notes.push(t("The file is long, so only the first part is used."));
  if (f.note) notes.push(f.note);
  openDialog({
    title: f.name,
    wide: true,
    html: `${notes.map((n) => `<p class="dlg-sub">${esc(n)}</p>`).join("")}
      <pre class="att-preview" dir="auto">${esc(f.text || t("(No readable text was found in this picture.)"))}</pre>`,
    actions: [{ label: t("Close"), value: null }],
  });
}

// A list of attachments shown as chips in a container, with an "add" and a "remove".
export class AttachList {
  constructor({ row, onChange, max = MAX_FILES }) {
    this.row = row;
    this.items = [];
    this.onChange = onChange || (() => {});
    this.max = max;
    row.addEventListener("click", (e) => {
      const x = e.target.closest("[data-att-x]");
      if (x) { e.preventDefault(); this.remove(Number(x.dataset.attX)); return; }
      const o = e.target.closest("[data-att-open]");
      if (o) { e.preventDefault(); const f = this.items[Number(o.dataset.attOpen)]; if (f) showFileText(f); }
    });
  }
  get reading() { return this.items.some((f) => f.status === "reading"); }
  get ready() { return this.items.filter((f) => f.status === "ready"); }
  set(list) { this.items = (list || []).map((f) => ({ ...f, status: f.status || "ready" })); this.render(); }
  clear() { this.items = []; this.render(); this.onChange(); }
  remove(i) { const f = this.items[i]; if (!f) return; f.removed = true; this.items.splice(i, 1); this.render(); this.onChange(); }
  render() {
    this.row.innerHTML = this.items.map((f, i) => chipHtml(f, { removable: true, index: i })).join("");
    this.row.hidden = !this.items.length;
  }
  totalChars(except) { return this.items.reduce((n, f) => n + (f === except || f.status !== "ready" ? 0 : (f.text || "").length), 0); }
  add(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    const room = this.max - this.items.length;
    if (room <= 0) { toast(t("You can attach up to {n} files.", { n: this.max })); return; }
    if (files.length > room) toast(t("You can attach up to {n} files.", { n: this.max }));
    for (const file of files.slice(0, room)) {
      const slot = { name: file.name, size: file.size, kind: kindOf(file), status: "reading", progress: t("Waiting…") };
      this.items.push(slot);
      readAttachment(file, (item) => {
        if (slot.removed) return;
        Object.assign(slot, item);
        if (item.status === "ready") {
          const left = MAX_CHARS_TOTAL - this.totalChars(slot);
          if ((slot.text || "").length > left) {
            if (left < 500) { slot.status = "error"; slot.error = t("Too much text in the files together. Remove a file first."); }
            else { slot.text = slot.text.slice(0, left); slot.truncated = true; }
          }
        }
        this.render();
        if (item.status !== "reading") this.onChange();
      });
    }
    this.render();
    this.onChange();
  }
}

// Opens the file picker. onFiles(FileList)
export function pickFiles(onFiles) {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = ACCEPT;
  input.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  input.addEventListener("change", () => { onFiles(input.files); input.remove(); }, { once: true });
  document.body.appendChild(input);
  input.click();
  // Some browsers never fire "change" when cancelled; clean up later.
  setTimeout(() => input.isConnected && !input.files?.length && input.remove(), 120000);
}
