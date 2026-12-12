// Website helpers for the Wizard: reading the AI's answer, the live preview,
// the data helper (data.js) and downloads. No screens here.

/* ---------------- names ---------------- */
export function slugify(name) {
  return String(name || "")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 30)
    .replace(/-+$/, "");
}
export const validSlug = (s) => /^[a-z][a-z0-9-]{1,29}$/.test(s);
export const tablePrefix = (slug) => slug.replace(/-/g, "_") + "_";

/* ---------------- the AI's plan ---------------- */
export function parsePlan(text) {
  let title = "", spec = null, specError = "";
  const t = text.match(/<<<TITLE>>>([\s\S]*?)<<<END>>>/);
  if (t) title = t[1].trim().replace(/^["']|["']$/g, "").slice(0, 80);
  const s = text.match(/<<<TABLES>>>([\s\S]*?)(<<<END>>>|$)/);
  if (s) {
    const raw = s[1].trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try { spec = JSON.parse(raw); } catch { specError = "bad"; }
  }
  const plan = text.replace(/<<<TITLE>>>[\s\S]*?(<<<END>>>|$)/, "").replace(/<<<TABLES>>>[\s\S]*?(<<<END>>>|$)/, "").trim();
  return { plan, title, spec, specError, complete: !text.includes("<<<TABLES>>>") || /<<<TABLES>>>[\s\S]*<<<END>>>/.test(text) };
}

/* ---------------- the AI's files ---------------- */
// Returns { files: {path: content}, edits: [{path, find, replace}], deletes: [], summary, complete, writing }
export function parseBuild(text) {
  const out = { files: {}, edits: [], deletes: [], summary: "", complete: false, writing: "" };
  const re = /<<<(FILE|EDIT|DELETE)\s+([^>\n]+?)>>>/g;
  let m;
  const marks = [];
  while ((m = re.exec(text))) marks.push({ kind: m[1], path: m[2].trim(), start: m.index, bodyStart: m.index + m[0].length });
  for (let i = 0; i < marks.length; i++) {
    const k = marks[i];
    const until = i + 1 < marks.length ? marks[i + 1].start : text.length;
    const body = text.slice(k.bodyStart, until);
    if (k.kind === "DELETE") { out.deletes.push(k.path); continue; }
    if (k.kind === "FILE") {
      const end = body.indexOf("<<<END FILE>>>");
      if (end < 0) { out.writing = k.path; continue; }
      out.files[k.path] = stripFence(body.slice(0, end));
    } else {
      const end = body.indexOf("<<<END EDIT>>>");
      if (end < 0) { out.writing = k.path; continue; }
      const inner = body.slice(0, end);
      const f = inner.indexOf("<<<FIND>>>"), r = inner.indexOf("<<<REPLACE>>>");
      if (f < 0 || r < f) continue;
      out.edits.push({ path: k.path, find: trimNl(inner.slice(f + 10, r)), replace: trimNl(inner.slice(r + 13)) });
    }
  }
  const s = text.match(/<<<SUMMARY>>>([\s\S]*?)(<<<END>>>|$)/);
  if (s) { out.summary = s[1].trim(); out.complete = /<<<SUMMARY>>>[\s\S]*<<<END>>>/.test(text) && !out.writing; }
  return out;
}
const trimNl = (s) => s.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
function stripFence(s) {
  let x = trimNl(s);
  x = x.replace(/^```[a-z]*\r?\n/i, "").replace(/\r?\n```\s*$/, "");
  return x.endsWith("\n") ? x : x + "\n";
}

// Applies edits to a copy of the files. Returns { files, failed: [path] }.
export function applyBuild(current, build) {
  const files = { ...current };
  const failed = [];
  for (const [p, c] of Object.entries(build.files)) files[p] = c;
  for (const e of build.edits) {
    const src = files[e.path];
    if (src == null) { failed.push(e.path); continue; }
    let at = src.indexOf(e.find);
    let find = e.find;
    if (at < 0) {
      // Forgive differences in spaces at line ends and line breaks.
      const norm = (x) => x.replace(/[ \t]+$/gm, "").replace(/\r\n/g, "\n");
      const ns = norm(src), nf = norm(e.find);
      const j = ns.indexOf(nf);
      if (j < 0 || !nf.trim()) { failed.push(e.path); continue; }
      files[e.path] = ns.slice(0, j) + e.replace + ns.slice(j + nf.length);
      continue;
    }
    if (src.indexOf(find, at + 1) >= 0) { failed.push(e.path); continue; }
    files[e.path] = src.slice(0, at) + e.replace + src.slice(at + find.length);
  }
  for (const p of build.deletes) delete files[p];
  return { files, failed };
}

/* ---------------- data.js ---------------- */
export function dataJs(url, key, slug) {
  return `// Made by the Wizard: saves and reads this website's data.
(function () {
  var BASE = ${JSON.stringify(url.replace(/\/+$/, "") + "/rest/v1/")};
  var KEY = ${JSON.stringify(key)};
  var PREFIX = ${JSON.stringify(tablePrefix(slug))};
  function name(t) { return PREFIX + String(t).toLowerCase().replace(/[^a-z0-9_]/g, ""); }
  function headers(extra) {
    var h = { apikey: KEY, "Content-Type": "application/json" };
    for (var k in extra || {}) h[k] = extra[k];
    return h;
  }
  async function fail(res) {
    var msg = "";
    try { msg = (await res.json()).message || ""; } catch (e) { /* no details */ }
    throw new Error("Sorry, that didn't work (" + res.status + "). " + msg);
  }
  window.SiteData = {
    add: async function (table, row) {
      var res = await fetch(BASE + name(table), { method: "POST", headers: headers({ Prefer: "return=minimal" }), body: JSON.stringify(row || {}) });
      if (!res.ok) await fail(res);
    },
    list: async function (table, o) {
      o = o || {};
      var order = String(o.order || "created_at").replace(/[^a-z0-9_]/gi, "");
      var q = "?select=*&order=" + order + "." + (o.desc ? "desc" : "asc") + "&limit=" + Math.min(Number(o.limit) || 100, 1000);
      var res = await fetch(BASE + name(table) + q, { headers: headers() });
      if (!res.ok) await fail(res);
      return res.json();
    },
  };
})();
`;
}

// The preview's pretend data.js: nothing leaves the preview.
export function dataStub(spec, tables) {
  const seed = {};
  const rows = (spec && spec.rows) || {};
  for (const t of tables || []) seed[t.name] = [];
  for (const [t, list] of Object.entries(rows)) {
    seed[t] = (list || []).map((r, i) => ({ id: i + 1, created_at: new Date(Date.now() - (list.length - i) * 60000).toISOString(), ...r }));
  }
  return `(function () {
  var db = ${JSON.stringify(seed).replace(/</g, "\\u003c")};
  window.SiteData = {
    add: async function (t, row) { await new Promise(function (r) { setTimeout(r, 300); }); (db[t] = db[t] || []).push(Object.assign({ id: (db[t] || []).length + 1, created_at: new Date().toISOString() }, row)); },
    list: async function (t, o) { o = o || {}; var k = o.order || "created_at"; var a = (db[t] || []).slice(); a.sort(function (x, y) { return (x[k] > y[k] ? 1 : x[k] < y[k] ? -1 : 0) * (o.desc ? -1 : 1); }); return a.slice(0, o.limit || 100); },
  };
})();`;
}

/* ---------------- preview & single-file download ---------------- */
const NAV_SCRIPT = `<script>(function(){document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a");if(!a)return;var h=a.getAttribute("href")||"";if(/^(https?:|mailto:|tel:)/i.test(h)){a.target="_blank";a.rel="noopener";return;}if(!h||h.charAt(0)==="#")return;e.preventDefault();parent.postMessage({sagePreviewNav:h},"*");},true);document.addEventListener("submit",function(e){var f=e.target;if(f.getAttribute("action")&&!/^#/.test(f.getAttribute("action"))){e.preventDefault();}},true);})();<\/script>`;

export function resolvePath(from, href) {
  const clean = href.split("#")[0].split("?")[0];
  if (!clean) return from;
  const parts = from.split("/").slice(0, -1);
  for (const seg of clean.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== "." && seg !== "") parts.push(seg);
  }
  let p = parts.join("/");
  if (!p || clean.endsWith("/")) p = (p ? p + "/" : "") + "index.html";
  return p;
}

// One self-contained HTML page: CSS, scripts and SVG pictures from the
// website's own files are put inside it. extra: { dataScript, preview }
export function inlinePage(files, page, extra = {}) {
  const html = files[page];
  if (html == null) return `<!DOCTYPE html><p style="font-family:sans-serif;padding:20px">Page not found: ${page}</p>`;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const local = (u) => u && !/^([a-z]+:|\/\/|#)/i.test(u);
  doc.querySelectorAll('link[rel~="stylesheet"][href]').forEach((l) => {
    const href = l.getAttribute("href");
    if (!local(href)) return;
    const css = files[resolvePath(page, href)];
    if (css == null) return;
    const st = doc.createElement("style");
    st.textContent = css;
    l.replaceWith(st);
  });
  doc.querySelectorAll("script[src]").forEach((s) => {
    const src = s.getAttribute("src");
    if (!local(src)) return;
    const path = resolvePath(page, src);
    const code = path === "data.js" && extra.dataScript != null ? extra.dataScript : files[path];
    if (code == null) return;
    const n = doc.createElement("script");
    for (const a of s.attributes) if (a.name !== "src") n.setAttribute(a.name, a.value);
    n.textContent = code.replace(/<\/script/gi, "<\\/script");
    s.replaceWith(n);
  });
  doc.querySelectorAll("img[src]").forEach((img) => {
    const src = img.getAttribute("src");
    if (!local(src)) return;
    const svg = files[resolvePath(page, src)];
    if (svg != null && /\.svg$/i.test(src)) img.setAttribute("src", "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg));
  });
  if (extra.preview) doc.head.insertAdjacentHTML("afterbegin", NAV_SCRIPT);
  return "<!DOCTYPE html>\n" + doc.documentElement.outerHTML;
}

export const pagesOf = (files) => Object.keys(files).filter((p) => /\.html?$/i.test(p)).sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b)));

/* ---------------- zip (stored, no compression) ---------------- */
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function makeZip(files, folder = "") {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const [path, content] of Object.entries(files)) {
    const name = enc.encode((folder ? folder + "/" : "") + path);
    const data = typeof content === "string" ? enc.encode(content) : content;
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true); local.setUint16(10, dosTime, true); local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true); local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true); cen.setUint16(12, dosTime, true); cen.setUint16(14, dosDate, true);
    cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true); cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, Object.keys(files).length, true); end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: "application/zip" });
}

export function downloadBlob(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

// One page: a single ready-to-open HTML file. Several pages: a zip.
export function downloadSite(slug, files, dataScript) {
  const pages = pagesOf(files);
  const others = Object.keys(files).filter((p) => !/\.html?$/i.test(p) && p !== "data.js");
  if (pages.length === 1 && pages[0] === "index.html" && !others.some((p) => !/\.(css|js|svg)$/i.test(p))) {
    const html = inlinePage(files, "index.html", { dataScript });
    downloadBlob(new Blob([html], { type: "text/html" }), `${slug}.html`);
    return "html";
  }
  const all = { ...files };
  if (dataScript) all["data.js"] = dataScript;
  downloadBlob(makeZip(all, slug), `${slug}.zip`);
  return "zip";
}
