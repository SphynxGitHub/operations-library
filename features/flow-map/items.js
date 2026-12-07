// ================================================================================================
// FILE: features/flow-map/items.js
//
// WHAT IT DOES:   Two things the new flow map needs on every step, kept in the same data the old map uses:
//
//   Questions, actions and notes   step.items = [{ id, kind: 'question' | 'action' | 'note', text, done, who, due, createdAt,
//                                  doneAt, author }]. A question typed in Frame-out (step.question) is read as a question
//                                  too. Same shape as features/flow-visualizer/step-items.js, so either map shows the other's items.
//   Assets                         step.callouts = [{ id, kind, name, url, note, libId? }] (the old map's "Collateral"): a form,
//                                  email template, sheet, document or folder someone needs for the step. Picked from the library
//                                  (libId) or added by hand with a name and a link.
//
//   The pure builders (html strings) and the writers live here; flow-map.js wires the clicks. Every writer saves through the
//   function it is handed, and puts the step back as it was if the save fails (then throws, so the error shows).
// ================================================================================================

import { esc, uid } from '../../core/data.js';
import { CALLOUT_KINDS, calloutKindForType, isFlowType } from '../flow-visualizer/callouts.js';

export const KINDS = [
  { key: 'question', label: 'Question', plural: 'Questions', sym: '?', prefix: 'Q', color: '#F5B800' },
  { key: 'action', label: 'Action', plural: 'Action items', sym: '☐', prefix: 'A', color: '#3DD9C5' },
  { key: 'note', label: 'Note', plural: 'Notes', sym: '✎', prefix: 'N', color: '#9fb0c4' },
];
const KIND = Object.fromEntries(KINDS.map((k) => [k.key, k]));

// ---- reading ---------------------------------------------------------------------------------------------------
export function itemsOf(step) {
  if (!step) return [];
  const own = Array.isArray(step.items) ? step.items.filter(Boolean) : [];
  const legacy = step.question && step.question.text ? [{ id: 'legacy', kind: 'question', text: step.question.text, done: !!step.question.done, legacy: true }] : [];
  return legacy.concat(own);
}
export function countsOf(step) {
  const c = { question: 0, action: 0, note: 0, open: 0, total: 0 };
  itemsOf(step).forEach((i) => { c.total++; if (!i.done) { c[i.kind] = (c[i.kind] || 0) + 1; c.open++; } });
  return c;
}
// every item on the map, in map order, numbered Q1.. A1.. N1..: [{ kind, item, res, step, stepNo, workflow, no, label }]
export function collectEntries(model) {
  const seen = new Set(); const entries = [];
  model.stageList.forEach((sg) => sg.workflows.forEach((w) => w.routes.forEach((r) => {
    if (seen.has(String(r.res.id))) return; seen.add(String(r.res.id));
    (r.res.steps || []).forEach((step, idx) => {
      if (!step || step.isArchived) return;
      itemsOf(step).forEach((item) => entries.push({ kind: KIND[item.kind] ? item.kind : 'note', item, res: r.res, step, stepNo: idx + 1, workflow: w.wf.name || '' }));
    });
  })));
  const n = { question: 0, action: 0, note: 0 };
  entries.forEach((e) => { e.no = ++n[e.kind]; e.label = `${KIND[e.kind].prefix}${e.no}`; });
  return entries;
}
export function assetsOf(step) {
  return (step && Array.isArray(step.callouts) ? step.callouts : []).filter((c) => c && (c.name || c.libId));
}
const fmtDue = (d) => { if (!d) return ''; const x = new Date(`${d}T00:00:00`); return Number.isNaN(x.getTime()) ? String(d) : x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };
export function itemsText(entries, title = 'Questions and Action Items') {
  const lines = [title, ''];
  KINDS.forEach((k) => {
    const group = entries.filter((e) => e.kind === k.key); if (!group.length) return;
    lines.push(k.plural);
    group.forEach((e) => {
      const meta = e.kind === 'action' ? [e.item.who || '', e.item.due ? `due ${fmtDue(e.item.due)}` : ''].filter(Boolean).join(', ') : '';
      lines.push(`${e.label}. ${e.item.done ? '[done] ' : ''}${e.item.text}${meta ? ` (${meta})` : ''}  [${e.res.name || 'Untitled resource'} > ${e.step.name || 'step'}]`);
    });
    lines.push('');
  });
  return lines.join('\n').trim();
}

// ---- writing ---------------------------------------------------------------------------------------------------
// replies under an item, and the reply box when it is open
function repliesHtml(i, res, st, S, { ICON, BTN, FIELD }) {
  const list = (i.replies || []).map((r) => `<div style="display:flex;gap:6px;align-items:flex-start;padding:6px 8px;border-left:3px solid var(--line);background:rgba(127,127,127,0.07);border-radius:0 6px 6px 0;">
      <div style="min-width:0;flex:1;"><div style="font-size:12px;overflow-wrap:anywhere;white-space:pre-wrap;">${esc(r.text)}</div><div style="font-size:11px;opacity:.65;">${esc(addedBy(r) || '')}</div></div>
      <button type="button" data-fm2="reply-remove" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(i.id)}" data-reply="${esc(r.id)}" aria-label="Remove reply" style="${BTN}padding:1px 5px;">${ICON('x', 11)}</button></div>`).join('');
  const open = S.replyOpen && S.replyOpen === `${res.id}|${st.id}|${i.id}`;
  const box = open ? `<div style="display:flex;gap:6px;align-items:flex-start;"><textarea id="fm2-reply-text" rows="2" placeholder="Write a reply" aria-label="Reply" style="${FIELD}flex:1;min-width:0;resize:vertical;">${esc(S.replyDraft || '')}</textarea>
      <div style="display:flex;flex-direction:column;gap:4px;"><button type="button" data-fm2="reply-add" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(i.id)}" style="${BTN}background:#0a7bbd;border-color:#0a7bbd;color:#fff;font-weight:700;">Reply</button><button type="button" data-fm2="reply-cancel" style="${BTN}">Cancel</button></div></div>` : '';
  return list || box ? `<div style="display:flex;flex-direction:column;gap:6px;margin:2px 0 0 26px;">${list}${box}</div>` : '';
}
// the same people the task menus offer: Sphynx team, the client's team, third parties
function whoOptions(S, current) {
  const opt = (v, label) => `<option value="${esc(v)}" ${v === current ? 'selected' : ''}>${esc(label || v)}</option>`;
  const names = (a) => (a || []).map((m) => (m && m.name) || '').filter(Boolean);
  const team = names(S.whoSphynx), client = names(S.whoClient), third = (S.whoThird || []).filter(Boolean);
  const known = new Set([...team, ...client, ...third]);
  return `<option value="">Who (anyone)</option>${team.length ? `<optgroup label="Sphynx">${team.map((n) => opt(n)).join('')}</optgroup>` : ''}${client.length ? `<optgroup label="${esc(S.whoClientLabel || 'Client')}">${client.map((n) => opt(n)).join('')}</optgroup>` : ''}${third.length ? `<optgroup label="Third parties">${third.map((n) => opt(n)).join('')}</optgroup>` : ''}${current && !known.has(current) ? `<optgroup label="Current">${opt(current)}</optgroup>` : ''}`;
}
const addedBy = (i) => { const d = fmtDue(String(i.createdAt || '').slice(0, 10)); const who = i.author ? `Added by ${i.author}` : 'Added'; return i.author || d ? `${who}${d ? `${i.author ? ', ' : ' '}${d}` : ''}` : ''; };
const today = () => new Date().toISOString().slice(0, 10);
function find(project, resId, stepId) {
  const res = (project().resources || []).find((r) => String(r.id) === String(resId));
  const step = res && (res.steps || []).find((s) => String(s.id) === String(stepId));
  if (!step) throw new Error('Could not save: that step no longer exists.');
  return { res, step };
}
// run fn on the step, save, and put the step back as it was if the save fails
async function change(project, save, resId, stepId, fn) {
  const { step } = find(project, resId, stepId);
  const snap = { items: step.items === undefined ? undefined : JSON.parse(JSON.stringify(step.items)), question: step.question === undefined ? undefined : JSON.parse(JSON.stringify(step.question)), callouts: step.callouts === undefined ? undefined : JSON.parse(JSON.stringify(step.callouts)) };
  const out = fn(step);
  try { await save(); } catch (e) {
    ['items', 'question', 'callouts'].forEach((k) => { if (snap[k] === undefined) delete step[k]; else step[k] = snap[k]; });
    throw e;
  }
  return out;
}
export function addItem(project, save, resId, stepId, { kind = 'question', text = '', who = '', due = '' } = {}) {
  const t = String(text).trim();
  if (!t) throw new Error('Type the question, action or note first.');
  if (!KIND[kind]) throw new Error('Pick question, action or note.');
  return change(project, save, resId, stepId, (step) => {
    if (!Array.isArray(step.items)) step.items = [];
    const it = { id: uid(), kind, text: t, done: false, createdAt: today() };
    const by = window.OL && window.OL.getCurrentUserName ? window.OL.getCurrentUserName() : ''; if (by) it.author = by;
    if (kind === 'action') { if (String(who).trim()) it.who = String(who).trim(); if (due) it.due = due; }
    step.items.push(it);
    return it;
  });
}
export function updateItem(project, save, resId, stepId, itemId, patch) {
  return change(project, save, resId, stepId, (step) => {
    if (itemId === 'legacy') {
      if (!step.question) throw new Error('That question no longer exists.');
      if ('done' in patch) step.question.done = !!patch.done;
      if ('text' in patch) { const v = String(patch.text).trim(); if (!v) throw new Error('A question needs some text.'); step.question.text = v; }
      return;
    }
    const it = (step.items || []).find((i) => i.id === itemId);
    if (!it) throw new Error('That item no longer exists.');
    Object.keys(patch).forEach((k) => {
      if (k === 'text') { const v = String(patch.text).trim(); if (!v) throw new Error('An item needs some text.'); it.text = v; }
      else if (k === 'done') { it.done = !!patch.done; if (it.done) it.doneAt = today(); else delete it.doneAt; }
      else if (patch[k] === '' || patch[k] == null) delete it[k];
      else it[k] = patch[k];
    });
  });
}
export function addReply(project, save, resId, stepId, itemId, text) {
  const t = String(text || '').trim();
  if (!t) throw new Error('Type your reply first.');
  if (itemId === 'legacy') throw new Error('This is an older question, so it cannot take replies. Add a new question instead.');
  return change(project, save, resId, stepId, (step) => {
    const it = (step.items || []).find((i) => i.id === itemId);
    if (!it) throw new Error('That item no longer exists.');
    if (!Array.isArray(it.replies)) it.replies = [];
    const r = { id: uid(), text: t, createdAt: today() };
    const by = window.OL && window.OL.getCurrentUserName ? window.OL.getCurrentUserName() : ''; if (by) r.author = by;
    it.replies.push(r);
  });
}
export function removeReply(project, save, resId, stepId, itemId, replyId) {
  return change(project, save, resId, stepId, (step) => {
    const it = (step.items || []).find((i) => i.id === itemId);
    if (!it || !(it.replies || []).some((r) => r.id === replyId)) throw new Error('That reply no longer exists.');
    it.replies = it.replies.filter((r) => r.id !== replyId);
    if (!it.replies.length) delete it.replies;
  });
}
export function removeItem(project, save, resId, stepId, itemId) {
  return change(project, save, resId, stepId, (step) => {
    if (itemId === 'legacy') { delete step.question; return; }
    step.items = (step.items || []).filter((i) => i.id !== itemId);
    if (!step.items.length) delete step.items;
  });
}
const safeUrl = (u) => { const v = String(u || '').trim(); return /^https?:\/\//i.test(v) ? v : ''; };
export function addAsset(project, save, resId, stepId, { libId = '', kind = 'other', name = '', url = '', note = '' } = {}) {
  const nm = String(name).trim();
  if (!libId && !nm) throw new Error('Give the asset a name.');
  if (String(url).trim() && !safeUrl(url)) throw new Error('A link has to start with http:// or https://.');
  if (!CALLOUT_KINDS.some((k) => k.key === kind)) throw new Error('Pick what kind of asset this is.');
  return change(project, save, resId, stepId, (step) => {
    if (!Array.isArray(step.callouts)) step.callouts = [];
    if (libId && step.callouts.some((c) => c && String(c.libId) === String(libId))) throw new Error('That asset is already on this step.');
    const c = { id: uid(), kind, name: nm };
    if (libId) c.libId = String(libId);
    if (safeUrl(url)) c.url = safeUrl(url);
    if (String(note).trim()) c.note = String(note).trim();
    step.callouts.push(c);
    return c;
  });
}
export function removeAsset(project, save, resId, stepId, calloutId) {
  return change(project, save, resId, stepId, (step) => {
    if (!(step.callouts || []).some((c) => c && String(c.id) === String(calloutId))) throw new Error('That asset is no longer on this step.');
    step.callouts = step.callouts.filter((c) => !(c && String(c.id) === String(calloutId)));
    if (!step.callouts.length) delete step.callouts;
  });
}
// library resources that can be attached to a step (anything that is not itself a flow). `types` narrows by resource type.
export function libraryAssets(project, query = '', step = null, types = []) {
  const have = new Set(assetsOf(step).map((c) => String(c.libId || '')));
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const want = new Set((types || []).map((t) => String(t).toLowerCase()));
  return (project().resources || []).filter((r) => r && !r.isDeleted && !r.isArchived && r.name && !isFlowType(r.type) && !have.has(String(r.id)))
    .filter((r) => words.every((w) => `${r.name} ${r.type || ''}`.toLowerCase().includes(w)))
    .filter((r) => !want.size || want.has(String(r.type || 'Resource').toLowerCase()))
    .map((r) => ({ id: r.id, name: r.name, type: r.type || 'Resource', kind: calloutKindForType(r.type) || 'other' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
// how many library resources there are of each type for the current words (the numbers in the Type menu)
export function assetTypeTotals(project, query = '', step = null) {
  const totals = {};
  libraryAssets(project, query, step, []).forEach((r) => { totals[r.type] = (totals[r.type] || 0) + 1; });
  return totals;
}

// ---- html ------------------------------------------------------------------------------------------------------
const kindChip = (k) => `<span style="display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:20px;border-radius:99px;font-size:11px;font-weight:800;background:${k.color};color:#14212b;">${k.sym}</span>`;

// the small count chips on a map card: [{ t, tip, bd, bg, fg }]
export function countChips(step) {
  const c = countsOf(step);
  return KINDS.filter((k) => c[k.key]).map((k) => ({ t: `${k.sym} ${c[k.key]}`, tip: `${c[k.key]} open ${(c[k.key] === 1 ? k.label : k.plural).toLowerCase()}`, bd: k.color, bg: '#ffffff', fg: '#14212b' }));
}

// the step panel: what is open on this step and a quick add
export function stepItemsHtml(res, st, S, { ICON, BTN, CHIP, FIELD, SEC, LBL }) {
  const list = itemsOf(st);
  const kind = KIND[S.itemKind] ? S.itemKind : 'question';
  const row = (i) => `<div style="padding:8px;border:1px solid var(--line);border-radius:8px;display:flex;flex-direction:column;gap:6px;${i.done ? 'opacity:.6;' : ''}"><div style="display:flex;align-items:flex-start;gap:8px;">
      <button type="button" data-fm2="item-done" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(i.id)}" aria-pressed="${!!i.done}" aria-label="${i.done ? 'Mark open again' : 'Mark done'}" style="${BTN}padding:3px 6px;">${ICON(i.done ? 'check-square' : 'square', 14)}</button>
      <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:4px;">
        <div style="display:flex;align-items:flex-start;gap:6px;">${kindChip(KIND[i.kind] || KIND.note)}<textarea rows="1" data-fm2="item-text" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(i.id)}" aria-label="${esc((KIND[i.kind] || KIND.note).label)} text" style="${FIELD}padding:5px 8px;min-height:0;resize:none;overflow:hidden;line-height:1.35;${i.done ? 'text-decoration:line-through;' : ''}">${esc(i.text)}</textarea></div>
        ${addedBy(i) ? `<div style="font-size:11px;opacity:.65;padding-left:26px;">${esc(addedBy(i))}</div>` : ''}
        ${i.kind === 'action' && (i.who || i.due) ? `<div style="font-size:11px;opacity:.8;">${esc([i.who || '', i.due ? `due ${fmtDue(i.due)}` : ''].filter(Boolean).join(', '))}</div>` : ''}</div>
      <div style="display:flex;flex-direction:column;align-items:stretch;gap:4px;"><button type="button" data-fm2="item-remove" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(i.id)}" aria-label="Remove" style="${BTN}padding:3px 6px;justify-content:center;">${ICON('x', 13)}</button>
      ${i.legacy ? '' : `<button type="button" data-fm2="reply-open" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(i.id)}" aria-label="Reply" style="${BTN}padding:3px 6px;font-size:11px;">${ICON('corner-up-left', 11)} Reply</button>`}</div></div>
      ${repliesHtml(i, res, st, S, { ICON, BTN, FIELD })}</div>`;
  const chip = (t) => `<button type="button" data-fm2="item-suggest" data-text="${esc(t)}" style="padding:3px 8px;border:1px dashed var(--line);border-radius:99px;background:transparent;color:inherit;font:inherit;font-size:11px;opacity:.85;cursor:pointer;">${esc(t)}</button>`;
  return `<div style="padding:12px 16px;display:flex;flex-direction:column;gap:8px;max-height:220px;overflow:auto;border-bottom:1px solid var(--line);">
    ${list.length ? list.map(row).join('') : '<div style="font-size:12px;opacity:.7;padding:6px 0;">Nothing yet. Add a question to ask, an action to assign, or a note.</div>'}</div>
    <div style="padding:12px 16px;display:flex;flex-direction:column;gap:8px;">
    <div style="display:flex;flex-wrap:wrap;gap:6px;" role="group" aria-label="What to add">${KINDS.map((k) => `<button type="button" data-fm2="item-kind" data-kind="${k.key}" aria-pressed="${kind === k.key}" style="${BTN}border-radius:99px;font-weight:700;${kind === k.key ? 'background:#f2b400;border-color:#f2b400;color:#14212b;' : ''}">${k.label}</button>`).join('')}</div>
    ${kind === 'question' ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">${['Who completes this step?', 'What tool is used for this?', 'What triggers this?', 'How often does this happen?', 'What does done look like?'].map(chip).join('')}</div>` : ''}
    ${kind === 'action' ? `<div style="display:flex;flex-wrap:wrap;gap:6px;"><select id="fm2-item-who" aria-label="Who owns the action" style="${FIELD}flex:1 1 120px;">${whoOptions(S, (S.itemDraft || {}).who || '')}</select><input id="fm2-item-due" type="date" value="${esc((S.itemDraft || {}).due || '')}" aria-label="Due date" style="${FIELD}flex:1 1 120px;"></div>` : ''}
    <div style="display:flex;gap:8px;"><input id="fm2-item-text" type="text" value="${esc((S.itemDraft || {}).text || '')}" placeholder="${kind === 'question' ? 'Ask it the way you would in the session' : kind === 'action' ? 'What needs to be done' : 'Jot a note'}" aria-label="New ${kind}" style="${FIELD}flex:1;min-width:0;">
    <button type="button" data-fm2="item-add" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}background:#0a7bbd;border-color:#0a7bbd;color:#fff;font-weight:700;padding:6px 16px;">Add</button></div></div>`;
}

// the step panel: a short summary with a button that opens the hover editor
export function stepItemsSummaryHtml(res, st, { ICON, BTN, SEC }) {
  const n = itemsOf(st).length, open = itemsOf(st).filter((i) => !i.done).length;
  return `<div style="${SEC}">Questions, actions and notes</div>
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><span style="font-size:12px;opacity:.8;">${n ? `${n} on this step, ${open} open` : 'Nothing on this step yet.'}</span>
    <button type="button" data-fm2="item-pop" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}">${ICON('message-square-plus', 13)} ${n ? 'Open' : 'Add'}</button></div>`;
}

// the step panel: assets on this step and the buttons to add one
export function stepAssetsHtml(res, st, S, project, { ICON, BTN, CHIP, FIELD, SEC, LBL }) {
  const list = assetsOf(st);
  const form = S.assetForm && String(S.assetForm.resId) === String(res.id) && String(S.assetForm.stepId) === String(st.id) ? S.assetForm : null;
  const kindIcon = (k) => (CALLOUT_KINDS.find((x) => x.key === k) || {}).icon || 'paperclip';
  const row = (c) => `<div style="display:flex;align-items:center;gap:8px;padding:8px;border:1px solid var(--line);border-radius:8px;">
      <span style="display:inline-flex;">${ICON(kindIcon(c.kind), 14)}</span>
      <div style="min-width:0;flex:1;overflow-wrap:anywhere;"><div style="font-size:12px;font-weight:700;">${c.libId ? `<button type="button" data-fm2="asset-edit" data-id="${esc(c.libId)}" title="Open this asset in the editor" style="all:unset;cursor:pointer;text-decoration:underline;color:var(--accent);">${esc(c.name || 'Untitled')}</button>` : esc(c.name || 'Untitled')}</div>
        <div style="font-size:11px;opacity:.75;">${esc((CALLOUT_KINDS.find((x) => x.key === c.kind) || {}).label || 'Asset')}${c.libId ? ', from the library' : ''}</div>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer" style="font-size:11px;color:var(--accent);">Open</a>` : ''}</div>
      <button type="button" data-fm2="asset-remove" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(c.id)}" aria-label="Remove ${esc(c.name || 'asset')}" style="${BTN}padding:3px 6px;">${ICON('x', 13)}</button></div>`;
  let body = '';
  if (form) {
    const mode = form.mode === 'hand' ? 'hand' : 'library';
    const tab = (id, text) => `<button type="button" data-fm2="asset-mode" data-mode="${id}" aria-pressed="${mode === id}" style="${BTN}${mode === id ? 'background:rgba(56,189,248,0.16);border-color:var(--accent);color:var(--accent);' : ''}">${text}</button>`;
    let inner;
    if (mode === 'library') {
      const types = form.types || [];
      const found = libraryAssets(project, form.q, st, types);
      const narrowing = !!String(form.q || '').trim() || types.length > 0;
      const recent = (S.recentAssets || []).map((id) => libraryAssets(project, '', st, []).find((r) => String(r.id) === String(id))).filter(Boolean);
      const list = !narrowing && recent.length ? recent : found;
      const LIMIT = 40;
      let menu = '';
      if (form.menu) {
        const totals = assetTypeTotals(project, form.q, st); types.forEach((t) => { totals[t] = totals[t] || 0; });
        menu = `<div style="border:1px solid var(--line);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px;"><div style="font-size:12px;opacity:.8;">Show only these kinds of asset.</div><div style="display:flex;flex-wrap:wrap;gap:6px;max-height:190px;overflow:auto;">${Object.keys(totals).sort().map((v) => { const on = types.includes(v); return `<button type="button" data-fm2="asset-type" data-value="${esc(v)}" aria-pressed="${on}" style="${BTN}${on ? 'background:var(--accent);color:#ffffff;' : ''}font-size:12px;">${esc(v)} (${totals[v]})</button>`; }).join('')}</div></div>`;
      }
      const label = !narrowing && recent.length ? 'Recently used' : !list.length ? 'Nothing matches. Try fewer words or clear a filter.' : list.length > LIMIT ? `Showing ${LIMIT} of ${list.length}. Add words or a filter to narrow.` : `${list.length} ${list.length === 1 ? 'match' : 'matches'}`;
      inner = `<input id="fm2-asset-q" type="text" value="${esc(form.q || '')}" placeholder="Search forms, email templates, sheets, documents, folders" aria-label="Search the library" style="${FIELD}">
        <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;"><button type="button" data-fm2="asset-type-menu" aria-expanded="${!!form.menu}" style="${BTN}${form.menu ? 'background:var(--accent);color:#ffffff;' : ''}">Type${types.length ? ` (${types.length})` : ''}</button>${types.map((v) => `<button type="button" data-fm2="asset-type" data-value="${esc(v)}" aria-label="Remove filter ${esc(v)}" style="${CHIP}cursor:pointer;">${esc(v)} ${ICON('x', 11)}</button>`).join('')}${types.length ? `<button type="button" data-fm2="asset-type-clear" style="${BTN}border:0;background:transparent;color:var(--accent);">Clear filters</button>` : ''}</div>${menu}
        <div style="font-size:12px;opacity:.8;">${esc(label)}</div>
        <div style="display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto;">${list.slice(0, LIMIT).map((r) => `<button type="button" data-fm2="asset-pick" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-id="${esc(r.id)}" style="${BTN}justify-content:space-between;text-align:left;"><span style="min-width:0;overflow-wrap:anywhere;">${esc(r.name)}</span><span style="font-size:11px;opacity:.7;margin-left:8px;">${esc(r.type)}</span></button>`).join('') || '<div style="font-size:12px;opacity:.7;">Nothing in the library matches. Use "Add by hand" for a link that is not in the library.</div>'}</div>`;
    } else {
      inner = `<select id="fm2-asset-kind" aria-label="What kind of asset" style="${FIELD}">${CALLOUT_KINDS.map((k) => `<option value="${k.key}"${((form.hand || {}).kind || 'email') === k.key ? ' selected' : ''}>${esc(k.label)}</option>`).join('')}</select>
        <input id="fm2-asset-name" type="text" value="${esc((form.hand || {}).name || '')}" placeholder="Name" aria-label="Asset name" style="${FIELD}">
        <input id="fm2-asset-url" type="text" value="${esc((form.hand || {}).url || '')}" placeholder="Link (https://...)" aria-label="Asset link" style="${FIELD}">
        <input id="fm2-asset-note" type="text" value="${esc((form.hand || {}).note || '')}" placeholder="Note (optional)" aria-label="Asset note" style="${FIELD}">
        <button type="button" data-fm2="asset-add-hand" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}align-self:flex-start;">${ICON('plus', 13)} Add asset</button>`;
    }
    body = `<div style="display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--line);border-radius:8px;">
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">${tab('library', 'From the library')}${tab('hand', 'Add by hand')}<span style="flex:1"></span><button type="button" data-fm2="asset-close" style="${BTN}">${ICON('x', 13)} Close</button></div>${inner}</div>`;
  } else {
    body = `<button type="button" data-fm2="asset-open" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}align-self:flex-start;">${ICON('paperclip', 13)} Add an asset</button>`;
  }
  return `<div style="${SEC}">Assets</div>
    ${list.length ? `<div style="display:flex;flex-direction:column;gap:6px;">${list.map(row).join('')}</div>` : '<div style="font-size:12px;opacity:.7;">No forms, templates, sheets, documents or folders on this step yet.</div>'}${body}`;
}

// the view that lists everything in one place
export function itemsViewHtml(model, S, { ICON, BTN }) {
  const all = collectEntries(model);
  const fil = S.itemsFilter || 'open', kf = S.itemsKind || 'all';
  const shown = all.filter((e) => (fil === 'all' || (fil === 'done' ? e.item.done : !e.item.done)) && (kf === 'all' || e.kind === kf));
  const chip = (attr, val, on, text) => `<button type="button" data-fm2="${attr}" data-val="${val}" aria-pressed="${on}" style="${BTN}${on ? 'background:rgba(56,189,248,0.16);border-color:var(--accent);color:var(--accent);' : ''}">${text}</button>`;
  const open = all.filter((e) => !e.item.done);
  const count = (k) => open.filter((e) => e.kind === k).length;
  const groups = KINDS.map((k) => ({ k, rows: shown.filter((e) => e.kind === k.key) })).filter((g) => g.rows.length);
  const row = (e) => `<div style="display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;${e.item.done ? 'opacity:.6;' : ''}">
      <button type="button" data-fm2="item-done" data-res="${esc(e.res.id)}" data-step="${esc(e.step.id)}" data-id="${esc(e.item.id)}" aria-pressed="${!!e.item.done}" aria-label="${e.item.done ? 'Mark open again' : 'Mark done'}" style="${BTN}padding:3px 6px;">${ICON(e.item.done ? 'check-square' : 'square', 14)}</button>
      <span style="min-width:28px;font-size:11px;font-weight:800;opacity:.7;padding-top:6px;">${esc(e.label)}</span>
      <div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:4px;">
        <textarea rows="1" data-fm2="item-text" data-res="${esc(e.res.id)}" data-step="${esc(e.step.id)}" data-id="${esc(e.item.id)}" aria-label="${esc(e.label)} text" style="resize:none;overflow:hidden;line-height:1.35;width:100%;box-sizing:border-box;background:transparent;border:1px solid var(--line);border-radius:8px;padding:6px 8px;color:var(--text-main);font:inherit;font-size:13px;${e.item.done ? 'text-decoration:line-through;' : ''}">${esc(e.item.text)}</textarea>
        ${addedBy(e.item) ? `<div style="font-size:11px;opacity:.65;">${esc(addedBy(e.item))}</div>` : ''}
        <div style="font-size:11px;opacity:.75;display:flex;flex-wrap:wrap;gap:8px;"><span>${esc(e.res.name || 'Untitled resource')} &rsaquo; ${esc(e.step.name || 'Untitled step')}</span>${e.workflow ? `<span>${esc(e.workflow)}</span>` : ''}${e.kind === 'action' && (e.item.who || e.item.due) ? `<span>${esc([e.item.who || '', e.item.due ? `due ${fmtDue(e.item.due)}` : ''].filter(Boolean).join(', '))}</span>` : ''}</div></div>
      <button type="button" data-fm2="item-jump" data-wf="" data-res="${esc(e.res.id)}" data-step="${esc(e.step.id)}" style="${BTN}">Go to step</button>
      <button type="button" data-fm2="item-remove" data-res="${esc(e.res.id)}" data-step="${esc(e.step.id)}" data-id="${esc(e.item.id)}" aria-label="Remove ${esc(e.label)}" style="${BTN}padding:3px 6px;">${ICON('x', 13)}</button></div>`;
  return `<div style="margin-top:12px;display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
      <span role="group" aria-label="Show" style="display:inline-flex;gap:6px;">${chip('items-filter', 'open', fil === 'open', `Open (${open.length})`)}${chip('items-filter', 'done', fil === 'done', `Done (${all.length - open.length})`)}${chip('items-filter', 'all', fil === 'all', 'All')}</span>
      <span role="group" aria-label="Type" style="display:inline-flex;gap:6px;">${chip('items-kind', 'all', kf === 'all', 'Everything')}${KINDS.map((k) => chip('items-kind', k.key, kf === k.key, `${k.sym} ${k.plural} (${count(k.key)})`)).join('')}</span>
      <span style="flex:1"></span><button type="button" data-fm2="items-copy" style="${BTN}">${ICON('copy', 13)} Copy as text</button></div>
    <div style="margin-top:8px;font-size:12px;opacity:.8;">To add one, open a step and use "Questions, actions and notes" in its panel. Everything on the map shows up here.</div>
    ${groups.map((g) => `<div style="margin-top:18px;"><div style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;">${kindChip(g.k)} ${esc(g.k.plural)} <span style="opacity:.6;">${g.rows.length}</span></div><div style="display:flex;flex-direction:column;gap:6px;margin-top:8px;">${g.rows.map(row).join('')}</div></div>`).join('') || `<div style="margin-top:24px;font-size:12px;">${all.length ? 'Nothing matches these filters.' : 'No questions, actions or notes yet.'}</div>`}`;
}
