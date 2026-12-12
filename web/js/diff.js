// Line-by-line file changes, shown side by side on wide screens and as one
// column on phones. Unchanged stretches are folded away.
import { esc } from "./ui.js";

const CONTEXT = 3;          // unchanged lines kept around each change
const MAX_EDITS = 4000;     // past this, show the file as fully replaced

// Myers' diff. Returns [{op: " " | "-" | "+", a?: lineNo, b?: lineNo, text}]
export function diffLines(before, after) {
  const A = splitLines(before), B = splitLines(after);
  // Trim the shared start and end first: most edits are small.
  let s = 0;
  while (s < A.length && s < B.length && A[s] === B[s]) s++;
  let ea = A.length, eb = B.length;
  while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
  const mid = myers(A.slice(s, ea), B.slice(s, eb));
  const out = [];
  for (let i = 0; i < s; i++) out.push({ op: " ", a: i + 1, b: i + 1, text: A[i] });
  let ai = s, bi = s;
  for (const op of mid) {
    if (op === " ") { out.push({ op, a: ai + 1, b: bi + 1, text: A[ai] }); ai++; bi++; }
    else if (op === "-") { out.push({ op, a: ai + 1, text: A[ai] }); ai++; }
    else { out.push({ op, b: bi + 1, text: B[bi] }); bi++; }
  }
  for (; ai < A.length; ai++, bi++) out.push({ op: " ", a: ai + 1, b: bi + 1, text: A[ai] });
  return out;
}

function splitLines(t) {
  if (t == null || t === "") return [];
  const lines = String(t).split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function myers(a, b) {
  const n = a.length, m = b.length;
  if (!n) return Array(m).fill("+");
  if (!m) return Array(n).fill("-");
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = true; break; }
    }
  }
  if (!found) return [...Array(n).fill("-"), ...Array(m).fill("+")];
  // Walk back through the saved rounds.
  const ops = [];
  let x = n, y = m;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d];
    const k = x - y;
    const prevK = (k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1])) ? k + 1 : k - 1;
    const px = vv[off + prevK], py = px - prevK;
    while (x > px && y > py) { ops.push(" "); x--; y--; }
    if (d > 0) ops.push(x === px ? "+" : "-");
    x = px; y = py;
  }
  return ops.reverse();
}

// Group lines into hunks: changes plus a few lines around them.
function hunks(lines) {
  const keep = new Array(lines.length).fill(false);
  lines.forEach((l, i) => {
    if (l.op === " ") return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(lines.length - 1, i + CONTEXT); j++) keep[j] = true;
  });
  const out = [];
  let skip = 0;
  lines.forEach((l, i) => {
    if (keep[i]) {
      if (skip) out.push({ fold: skip });
      skip = 0;
      out.push(l);
    } else skip++;
  });
  if (skip) out.push({ fold: skip });
  return out;
}

export function diffStats(lines) {
  let add = 0, del = 0;
  for (const l of lines) { if (l.op === "+") add++; else if (l.op === "-") del++; }
  return { add, del };
}

const fold = (n, cols) => `<tr class="d-fold"><td colspan="${cols}">⋯ ${n} unchanged line${n === 1 ? "" : "s"}</td></tr>`;
const cell = (t) => `<td class="d-text">${t === undefined ? "" : esc(t) || " "}</td>`;
const num = (n) => `<td class="d-num">${n ?? ""}</td>`;

// One column: - and + lines one after the other.
function unifiedHtml(rows) {
  return rows.map((r) => {
    if (r.fold) return fold(r.fold, 3);
    const cls = r.op === "+" ? "d-add" : r.op === "-" ? "d-del" : "";
    return `<tr class="${cls}">${num(r.op === "+" ? r.b : r.a)}<td class="d-op">${r.op === " " ? "" : r.op}</td>${cell(r.text)}</tr>`;
  }).join("");
}

// Two columns: before on the left, after on the right.
function splitHtml(rows) {
  const out = [];
  let i = 0;
  while (i < rows.length) {
    const r = rows[i];
    if (r.fold) { out.push(fold(r.fold, 4)); i++; continue; }
    if (r.op === " ") {
      out.push(`<tr>${num(r.a)}${cell(r.text)}${num(r.b)}${cell(r.text)}</tr>`);
      i++; continue;
    }
    const dels = [], adds = [];
    while (i < rows.length && rows[i].op === "-") dels.push(rows[i++]);
    while (i < rows.length && rows[i].op === "+") adds.push(rows[i++]);
    for (let j = 0; j < Math.max(dels.length, adds.length); j++) {
      const d = dels[j], a = adds[j];
      out.push(`<tr>${num(d?.a)}<td class="d-text ${d ? "d-del" : "d-none"}">${d ? esc(d.text) || " " : ""}</td>` +
        `${num(a?.b)}<td class="d-text ${a ? "d-add" : "d-none"}">${a ? esc(a.text) || " " : ""}</td></tr>`);
    }
  }
  return out.join("");
}

// files: [{path, status, before, after, tooBig}]
export function filesPreviewHtml(files, { split = false } = {}) {
  return files.map((f) => {
    const badge = { added: "New file", deleted: "Deleted", modified: "Changed" }[f.status] || f.status;
    if (f.tooBig) {
      return `<div class="d-file"><div class="d-head"><span class="d-path" dir="ltr">${esc(f.path)}</span><span class="d-badge">${badge}</span></div>
        <div class="d-big">This file is too large to show here.</div></div>`;
    }
    const lines = diffLines(f.before ?? "", f.after ?? "");
    const { add, del } = diffStats(lines);
    const rows = hunks(lines);
    const body = rows.length
      ? `<div class="d-scroll"><table class="d-table ${split ? "split" : "unified"}">${split ? splitHtml(rows) : unifiedHtml(rows)}</table></div>`
      : `<div class="d-big">No changes in this file.</div>`;
    return `<div class="d-file"><div class="d-head"><span class="d-path" dir="ltr">${esc(f.path)}</span>
      <span class="d-badge">${badge}</span><span class="d-stat"><b class="plus">+${add}</b> <b class="minus">−${del}</b></span></div>${body}</div>`;
  }).join("");
}
