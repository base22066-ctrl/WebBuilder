// Markdown to safe HTML, with code highlighting, copy buttons, and
// automatic text direction (Arabic / English) per block.

const { marked, DOMPurify, hljs } = window;
marked.setOptions({ gfm: true, breaks: false });

const COPY_ICON = '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/></svg>';
const DIR_BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th";

export function renderMarkdown(el, text, { highlight = true } = {}) {
  const html = DOMPurify.sanitize(marked.parse(text || ""), { USE_PROFILES: { html: true } });
  el.innerHTML = html;

  el.querySelectorAll(DIR_BLOCKS).forEach((b) => b.setAttribute("dir", "auto"));
  el.querySelectorAll("a[href]").forEach((a) => { a.target = "_blank"; a.rel = "noopener noreferrer"; });
  el.querySelectorAll("table").forEach((t) => {
    const wrap = document.createElement("div");
    wrap.className = "table-wrap";
    t.replaceWith(wrap);
    wrap.appendChild(t);
  });
  el.querySelectorAll("pre > code").forEach((code) => {
    const pre = code.parentElement;
    const lang = ((code.className.match(/language-([\w+#.-]+)/) || [])[1] || "").toLowerCase();
    const box = document.createElement("div");
    box.className = "code-block";
    const head = document.createElement("div");
    head.className = "code-head";
    const label = document.createElement("span");
    label.textContent = lang || "code";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "code-copy";
    btn.innerHTML = COPY_ICON + "<span>Copy</span>";
    head.append(label, btn);
    pre.replaceWith(box);
    box.append(head, pre);
    if (highlight && hljs) {
      try {
        if (lang && hljs.getLanguage(lang)) {
          code.innerHTML = hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value;
        } else if (code.textContent.length < 20000) {
          code.innerHTML = hljs.highlightAuto(code.textContent).value;
        }
        code.classList.add("hljs");
      } catch { /* leave plain */ }
    }
  });
}
