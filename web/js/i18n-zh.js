// 繁體中文介面層（taiwanciv）。
// The engine (from EarthCiv / usaciv) writes its UI in English. Rather than fork every module's strings, this layer
// rewrites visible text nodes and a few attributes after the engine renders them: exact matches from EXACT, then the
// regex rules in RULES. Strategy-game terms keep the original English beside the Chinese ("金幣 Gold") so the
// civilization vocabulary stays recognisable. Canvas text is not touched (map labels come from the data, in Chinese).
import { EXACT, RULES } from "./i18n-zh-dict.js";

const ATTRS = ["placeholder", "title", "aria-label", "data-tip"];
const SKIP = new Set(["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE"]);
const done = new WeakMap(); // text node -> the translated string we wrote (so we don't re-translate our own output)

export function tr(s) {
  if (!s) return s;
  const trimmed = s.trim();
  if (!trimmed || !/[A-Za-z]/.test(trimmed)) return s;
  const hit = EXACT.get(trimmed);
  if (hit !== undefined) return s.replace(trimmed, hit);
  let out = trimmed;
  for (const [re, rep] of RULES) out = out.replace(re, rep);
  return out === trimmed ? s : s.replace(trimmed, out);
}

function textNode(n) {
  if (done.get(n) === n.nodeValue) return;
  const t = tr(n.nodeValue);
  if (t !== n.nodeValue) n.nodeValue = t;
  done.set(n, n.nodeValue);
}

function element(el) {
  for (const a of ATTRS) {
    const v = el.getAttribute && el.getAttribute(a);
    if (v) {
      const t = tr(v);
      if (t !== v) el.setAttribute(a, t);
    }
  }
}

function walk(root) {
  if (root.nodeType === 3) return textNode(root);
  if (root.nodeType !== 1 || SKIP.has(root.tagName)) return;
  element(root);
  const it = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 && SKIP.has(n.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = it.nextNode(); n; n = it.nextNode()) (n.nodeType === 3 ? textNode(n) : element(n));
}

let pending = new Set();
let scheduled = false;
function flush() {
  scheduled = false;
  const roots = pending;
  pending = new Set();
  for (const r of roots) if (r.isConnected || r.nodeType === 3) walk(r);
}

export function startI18n() {
  walk(document.body);
  document.title = tr(document.title);
  new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === "characterData") pending.add(m.target);
      else if (m.type === "attributes") pending.add(m.target);
      else for (const n of m.addedNodes) pending.add(n);
    }
    if (!scheduled) {
      scheduled = true;
      queueMicrotask(flush);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

startI18n();
