// Sub-steps: the flow INSIDE a step, typed by hand (for a code block: what the script does, in order). Saved on the step as plain text
// (step.subText), one sub-step per line, two spaces to nest, "?" starts a condition (shown as a yellow tag) and its indented lines are the steps that run under it:
//   Read the booking from the trigger
//   Look up the contact by email
//   ? If the contact is found
//     Update the contact
//   ? If the contact is not found
//     Create the contact
//   Return the contact id
// The map card shows a small arrow on its bottom edge to open and close them.
import { esc } from '../../core/data.js';

export function parseSub(text) {
  const rows = []; let n = 0;
  String(text || '').split('\n').forEach((raw) => {
    if (!raw.trim()) return;
    const depth = Math.floor((raw.match(/^ */)[0].length) / 2);
    let t = raw.trim(), q = false;
    if (t[0] === '?') { q = true; t = t.slice(1).trim(); }
    rows.push({ depth, q, text: t, n: 0 });
  });
  // a "?" line is a condition (the filter): it is flagged in yellow and not numbered. The indented lines under it are ordinary steps.
  rows.forEach((r) => { r.branch = false; if (!r.q) r.n = ++n; });
  return rows;
}

export const subCount = (st) => parseSub(st && st.subText).filter((r) => !r.branch).length;

// the part of a card that opens: the arrow on the bottom edge and, when open, the sub-steps
export function subCardHtml(route, st, open, ICON) {
  const rows = parseSub(st.subText), n = rows.filter((r) => !r.branch).length;
  if (!n) return '';
  // The yellow tag sits on the numbered step it gates, in the same row, so it is clear which step the filter belongs to.
  // A "?" line with nothing under it still shows on its own.
  const condOf = (i) => { const out = []; let d = rows[i].depth; for (let j = i - 1; j >= 0; j--) if (rows[j].depth < d) { d = rows[j].depth; if (rows[j].q) out.unshift(rows[j]); } return out; };
  const hasKids = (i) => rows[i + 1] && rows[i + 1].depth > rows[i].depth;
  const tag = (t) => `<span style="display:inline-block;margin-right:4px;padding:0 6px;border-radius:5px;background:#fdf0d5;color:#5c3b00;font-size:10px;font-weight:700;">${esc(t)}</span>`;
  const list = rows.map((r, i) => {
    if (r.q && hasKids(i)) return '';
    const conds = r.q ? [r] : condOf(i);
    const depth = Math.max(0, r.depth - condOf(i).length);
    const num = r.q ? '' : `<span style="flex:0 0 auto;min-width:16px;text-align:center;border-radius:99px;background:#e0eefa;color:#1f6fb5;font-size:10px;font-weight:800;">${r.n}</span>`;
    return `<div style="margin-left:${depth * 12}px;display:flex;gap:6px;align-items:flex-start;padding:2px 0;">${num}<span>${conds.map((c) => tag(c.text)).join('')}${r.q ? '' : esc(r.text)}</span></div>`;
  }).join('');
  return `${open ? `<div style="margin-top:6px;padding:6px 4px 2px 8px;border-left:2px solid #b7c3cc;font-size:11px;line-height:14px;color:#14212b;">${list}</div>` : ''}
    <button type="button" data-fm2="sub-toggle" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}" aria-expanded="${open}" aria-label="${open ? 'Hide' : 'Show'} the ${n} sub-steps" title="${open ? 'Hide' : 'Show'} the ${n} sub-steps"
      style="margin:6px -10px -7px;width:calc(100% + 20px);display:flex;align-items:center;justify-content:center;gap:4px;padding:2px 0;border:0;border-top:1px dashed #b7c3cc;border-radius:0 0 7px 7px;background:#f3f6f9;color:#4a5a68;font:inherit;font-size:10px;font-weight:700;cursor:pointer;">${ICON(open ? 'chevron-up' : 'chevron-down', 12)} ${n} sub-step${n === 1 ? '' : 's'}</button>`;
}

// the editor in the step panel
export function subEditorHtml(res, st, { ICON, FIELD, SEC, LBL }) {
  return `<div style="${SEC}">Sub-steps (the flow inside this step)</div>
    <textarea data-fm2="sub-text" data-res="${esc(res.id)}" data-step="${esc(st.id)}" rows="5" aria-label="Sub-steps" placeholder="One per line. Indent two spaces to nest.&#10;Look up the contact by email&#10;? If the contact is found&#10;  Update the contact&#10;? If the contact is not found&#10;  Create the contact" style="${FIELD}font-family:ui-monospace,Menlo,monospace;font-size:12px;resize:vertical;">${esc(st.subText || '')}</textarea>
    <div style="${LBL}">Start a line with ? for a condition (shown in yellow), then indent the steps that run under it. Shown on the card with an arrow on its bottom edge.</div>`;
}

// Tab indents the line(s) under the cursor or selection by two spaces, Shift+Tab takes two off, Enter keeps the indent (and nests
// under a ? line). A textarea otherwise moves focus on Tab, so indenting was not possible. Returns true when the key was handled.
export function indentKey(ev, { keepOnEnter = true } = {}) {
  const ta = ev.target; if (!ta || ta.tagName !== 'TEXTAREA') return false;
  const v = ta.value, a = ta.selectionStart, b = ta.selectionEnd;
  const put = (value, s, e) => { ta.value = value; ta.selectionStart = s; ta.selectionEnd = e; ta.dataset.dirty = '1'; ta.dispatchEvent(new Event('input', { bubbles: true })); };
  if (ev.key === 'Tab') {
    ev.preventDefault();
    const ls = v.lastIndexOf('\n', a - 1) + 1; let le = v.indexOf('\n', b); if (le < 0) le = v.length;
    const lines = v.slice(ls, le).split('\n');
    let firstDelta = 0, total = 0;
    const out = lines.map((l, i) => {
      if (ev.shiftKey) { const m = l.match(/^ {1,2}/); const n = m ? m[0].length : 0; if (i === 0) firstDelta = -n; total -= n; return l.slice(n); }
      if (i === 0) firstDelta = 2; total += 2; return '  ' + l;
    });
    put(v.slice(0, ls) + out.join('\n') + v.slice(le), Math.max(ls, a + firstDelta), Math.max(ls, b + total));
    return true;
  }
  if (keepOnEnter && ev.key === 'Enter' && !ev.shiftKey && a === b) {
    ev.preventDefault();
    const ls = v.lastIndexOf('\n', a - 1) + 1, line = v.slice(ls, a), indent = line.match(/^ */)[0] + (line.trim()[0] === '?' ? '  ' : '');
    put(v.slice(0, a) + '\n' + indent + v.slice(a), a + 1 + indent.length, a + 1 + indent.length);
    return true;
  }
  return false;
}
