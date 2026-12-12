// English / Arabic for the app's own words. t("English text", {name}) returns
// the Arabic text when Arabic is on (falls back to English when missing).
import { AR } from "./i18n-ar.js";

const KEY = "sage-lang";
export let lang = (() => {
  try { return localStorage.getItem(KEY) === "ar" ? "ar" : "en"; } catch { return "en"; }
})();
export const isAr = () => lang === "ar";

export function t(s, vars) {
  let out = lang === "ar" && AR[s] ? AR[s] : s;
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return out;
}

export function setLang(next) {
  try { localStorage.setItem(KEY, next); } catch { /* private mode */ }
  location.reload();
}

// Static text in index.html: data-i18n (text), data-i18n-ph (placeholder), data-i18n-label (aria-label).
export function translatePage(root = document) {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  root.querySelectorAll("[data-i18n]").forEach((n) => { n.textContent = t(n.dataset.i18n || n.textContent.trim()); });
  root.querySelectorAll("[data-i18n-ph]").forEach((n) => { n.placeholder = t(n.dataset.i18nPh); });
  root.querySelectorAll("[data-i18n-label]").forEach((n) => { n.setAttribute("aria-label", t(n.dataset.i18nLabel)); });
}

// Dates and numbers in the chosen language.
export const dateFmt = (opts) => new Intl.DateTimeFormat(lang === "ar" ? "ar" : undefined, opts);
