// ================================================================================================
// FILE: features/flow-visualizer/paths.js
//
// WHAT IT DOES:   The "Paths" section of the step editor: ONE list for everything that can happen after a step.
//                 Each path reads as a sentence:   WHEN [trigger]  ->  THEN go to [destination]  AFTER [wait]
//
//   Trigger       Always (when the step is done) | Meeting booked | Form completed | Email link clicked | Email opened |
//                 Document signed | Payment received | No response | Segment | Custom condition.
//                 The "something they do" triggers can point at a piece of this step's Collateral (a scheduling page,
//                 a form, an email template, a document), so the path knows which asset it is about.
//   Destination   a step of this process (a line on the map), "this step again" (a loop), or a step / the top of
//                 ANOTHER process (a row on the card, with the Back button and the "entered from" row).
//   Wait          a number and minutes / hours / days / weeks / months, on any path.
//
// STORED AS:      Nothing new is needed to keep the map working. A path to a step of this process stays a logic.out entry
//                 (what draws the lines and the layout); a path to another process stays a jump (step.jumps, see
//                 references.js). Both carry two extra fields: trig = { kind, assetId, libId, segmentId, text } and the
//                 existing delayValue / delayUnit. The older "rule" text and "types" are kept in step, so the map, the
//                 steps list and the printout read them as before. Picking a destination on the other side converts the
//                 path (a logic.out entry <-> a jump) and keeps its trigger and wait.
//
// SEGMENTS:       project-level named conditions in projectData.segments = [{ id, name, description }]; a path can use
//                 one as its trigger, and "Segments" (a button in the section) lists, renames and deletes them.
//
// ALSO:           OL.fvPathSummary(res, step) = the read-only lines under each step in the resource's Steps list.
// ================================================================================================

import { esc, uid } from '../../core/data.js';
import { jumpsOf, targetsFor, redrawAfterRefEdit, rawAddJump, rawRemoveJump, rawFindJump } from './references.js';
import { mapSectionParts } from '../zap-layout.js';

const OL = () => window.OL;
const project = () => (OL().getCurrentProjectData ? OL().getCurrentProjectData() : { resources: [] }) || { resources: [] };
const allRes = () => (project().resources || []).filter((r) => r && !r.isDeleted);
const resById = (id) => allRes().find((r) => String(r.id) === String(id));
const stepOf = (res, id) => ((res && res.steps) || []).find((s) => String(s.id) === String(id));
const icon = (name, size = 12) => `<i data-lucide="${name}" style="width:${size}px;height:${size}px;"></i>`;
const split = (full) => { const s = String(full || ''); const i = OL()._refSplitIdx ? OL()._refSplitIdx(s) : s.lastIndexOf('-'); return i < 0 ? ['', ''] : [s.slice(0, i), s.slice(i + 1)]; };

// ---- the vocabulary ---------------------------------------------------------------------------------------------
const TRIGGERS = [
  { key: 'always',     label: 'Always (when this step is done)', short: 'Always', icon: 'check',                group: 'Always' },
  { key: 'meeting',    label: 'Meeting booked',         icon: 'calendar',            group: 'Something they do', asset: 'event',    assetLabel: 'scheduling page' },
  { key: 'form',       label: 'Form completed',         icon: 'file-text',           group: 'Something they do', asset: 'form',     assetLabel: 'form' },
  { key: 'link',       label: 'Email link clicked',     icon: 'mouse-pointer-click', group: 'Something they do', asset: 'email',    assetLabel: 'email template' },
  { key: 'open',       label: 'Email opened',           icon: 'mail-open',           group: 'Something they do', asset: 'email',    assetLabel: 'email template' },
  { key: 'signed',     label: 'Document signed',        icon: 'pen-line',            group: 'Something they do', asset: 'document', assetLabel: 'document' },
  { key: 'answer',     label: 'Form answer is...',      icon: 'list-checks',         group: 'Something they do' },
  { key: 'payment',    label: 'Payment received',       icon: 'credit-card',         group: 'Something they do' },
  { key: 'noresponse', label: 'No response',            icon: 'clock',               group: 'Time' },
  { key: 'segment',    label: 'Segment',                icon: 'users',               group: 'Who they are' },
  { key: 'custom',     label: 'Custom condition',       icon: 'text-cursor-input',   group: 'Other' },
];
const TRIG = Object.fromEntries(TRIGGERS.map((t) => [t.key, t]));
const UNITS = ['minutes', 'hours', 'days', 'weeks', 'months'];

// ---- segments ---------------------------------------------------------------------------------------------------
const segList = () => { const pd = project(); return Array.isArray(pd.segments) ? pd.segments.filter((x) => x && x.id) : []; };
const segById = (id) => segList().find((x) => String(x.id) === String(id));
function segAdd(name) {
  const pd = project(); const n = String(name || '').trim().slice(0, 80); if (!n) return null;
  if (!Array.isArray(pd.segments)) pd.segments = [];
  const hit = pd.segments.find((x) => String(x.name).toLowerCase() === n.toLowerCase()); if (hit) return hit;
  const seg = { id: `seg-${uid()}`, name: n, description: '' }; pd.segments.push(seg); return seg;
}

// ---- reading the paths on a step --------------------------------------------------------------------------------
function calloutsOnStep(step) { try { return (OL().fvStepCalloutsOf ? OL().fvStepCalloutsOf(step) : []) || []; } catch { return []; } }

// the words for a trigger ("Meeting booked: 20 minute call page")
function trigText(trig, step) {
  const t = trig || { kind: 'always' };
  if (t.kind === 'always') return '';
  if (t.kind === 'custom') return String(t.text || '').trim();
  if (t.kind === 'answer') return t.field ? `${t.field} is ${t.value || '...'}` : 'Form answer';
  if (t.kind === 'segment') { const s = segById(t.segmentId); return s ? `Segment: ${s.name}` : 'Segment'; }
  const base = (TRIG[t.kind] || {}).label || '';
  const a = t.assetId ? calloutsOnStep(step).find((c) => String(c.id) === String(t.assetId)) : null;
  return a ? `${base}: ${a.name}` : base;
}
// ---- form answers: forms that know their fields (formFields, kept by the importers) --------------------------------
const formsWithFields = () => allRes().filter((r) => Array.isArray(r.formFields) && r.formFields.length);
function formsOnStep(step) {
  const ids = new Set();
  calloutsOnStep(step).forEach((c) => { if (c.libId) ids.add(String(c.libId)); });
  (step.links || []).forEach((l) => { if (l && l.id) ids.add(String(l.id)); });
  return ids;
}
const fieldOf = (trig) => { const f = resById(trig && trig.formId); const fld = f && (f.formFields || []).find((x) => String(x.tagId) === String(trig.tagId)); return { form: f || null, field: fld || null }; };
// a wait can be measured from the meeting instead of from the previous step: 'N days before the Introductory Phone Call'. N may be left blank when it varies.
const anchorText = (ref) => { if (!ref || !ref.delayAnchor) return ''; const n = Number(ref.delayValue); const u = String(ref.delayUnit || 'days'); return `${n > 0 ? n + ' ' + (n === 1 ? u.replace(/s$/, '') : u) + ' ' : ''}${ref.delayAnchor === 'after' ? 'after' : 'before'} ${ref.delayAnchorName ? ref.delayAnchorName : 'the meeting'}`; };
const waitText = (v, u) => (Number(v) > 0 ? `after ${Number(v)} ${Number(v) === 1 ? String(u || 'days').replace(/s$/, '') : (u || 'days')}` : '');

// a step's paths as one list: logic.out entries first (lines on the map), then jumps (rows on the card)
function pathsOf(resId, step) {
  const out = [];
  const own = `${resId}-${step.id}`;
  ((step.logic && step.logic.out) || []).forEach((l, idx) => {
    if (!l) return;
    const types = l.types || [l.type || 'next'];
    const trig = l.trig && l.trig.kind ? l.trig : (types.includes('condition') ? { kind: 'custom', text: l.rule || '' } : { kind: 'always' });
    const [dr, ds] = l.targetId ? split(l.targetId) : ['', ''];
    const loop = !!l.targetId && String(l.targetId) === own;
    out.push({ key: `o:${idx}`, src: 'out', ref: l, trig, wait: { v: l.delayValue, u: l.delayUnit || 'days' }, destRes: dr, destStep: ds, loop, limit: l.loopLimit || '' });
  });
  jumpsOf(step).forEach((j) => {
    const trig = j.trig && j.trig.kind ? j.trig : (j.label ? { kind: 'custom', text: j.label } : { kind: 'always' });
    out.push({ key: `j:${j.id}`, src: 'jump', ref: j, trig, wait: { v: j.delayValue, u: j.delayUnit || 'days' }, destRes: j.resId || '', destStep: j.stepId || '', loop: false, limit: '' });
  });
  return out;
}
// for edits: a jump that only exists as the older single link is stored as a real jump first, so the change is kept
const pathByKey = (resId, step, key) => {
  const p = pathsOf(resId, step).find((x) => x.key === key) || null;
  if (p && p.src === 'jump') { const real = rawFindJump(step, p.ref.id); if (real) p.ref = real; }
  if (p && !p.ref.trig) p.ref.trig = p.trig;   // an older path: keep what it says (its condition text) when anything else is edited
  return p;
};

// what a path points at, in words
function destText(resId, stepId, p) {
  if (p.loop) return 'This step again (loop)';
  if (!p.destRes) return '';
  const r = resById(p.destRes); if (!r) return 'A process that was removed';
  const s = p.destStep ? stepOf(r, p.destStep) : null;
  if (String(p.destRes) === String(resId)) return s ? `Step ${((r.steps || []).indexOf(s)) + 1}: ${s.name || 'Unnamed step'}` : 'Choose where';
  return s ? `${r.name || 'Process'} › ${s.name || 'a step'}` : `${r.name || 'Process'} (top)`;
}

// ---- writing -----------------------------------------------------------------------------------------------------
function ctx(resId, stepId) { const res = resById(resId); const step = stepOf(res, stepId); return step ? { res, step } : null; }

// keep the older fields (types, type, rule) equal to what the path now says, so the map and printout read it as before
function syncOut(l, resId, step) {
  const t = l.trig || { kind: 'always' };
  const loop = !!l.targetId && String(l.targetId) === `${resId}-${step.id}`;
  const types = [];
  if (t.kind !== 'always') types.push('condition');
  if (loop) types.push('loop');
  if (Number(l.delayValue) > 0) types.push('delay');
  if (!types.length) types.push('next');
  l.types = types; l.type = types[0];
  l.rule = trigText(t, step);
}
// a jump has one line of text for the row on the card: its trigger and its wait
function syncJump(j, step) {
  const t = j.trig || { kind: 'always' };
  j.label = [trigText(t, step), waitText(j.delayValue, j.delayUnit)].filter(Boolean).join(', ').slice(0, 120);
}

function commit(resId, stepId) {
  if (OL().syncLogicPorts) OL().syncLogicPorts();
  redrawAfterRefEdit(resId, stepId);
}

function edit(resId, stepId, key, fn) {
  const c = ctx(resId, stepId); if (!c) return;
  const p = pathByKey(resId, c.step, key); if (!p) return;
  fn(p, c.step, c.res);
  if (p.src === 'out') syncOut(p.ref, resId, c.step); else syncJump(p.ref, c.step);
  commit(resId, stepId);
}

function addPath(resId, stepId) {
  const c = ctx(resId, stepId); if (!c) return;
  if (!c.step.logic) c.step.logic = { in: [], out: [] };
  if (!Array.isArray(c.step.logic.out)) c.step.logic.out = [];
  c.step.logic.out.push({ type: 'next', types: ['next'], rule: '', targetId: null, trig: { kind: 'always' }, loopLimit: '', delayValue: '', delayUnit: 'days' });
  c.step.noAutoNext = true;
  commit(resId, stepId);
}

function removePath(resId, stepId, key, confirmed) {
  const c = ctx(resId, stepId); if (!c) return;
  const p = pathByKey(resId, c.step, key); if (!p) return;
  if (!confirmed && !confirm('Remove this path?')) return;
  if (p.src === 'out') { if (p.ref._launch && p.ref.targetId) purgeChain(chainTag(resId, stepId, p.ref.targetId)); c.step.logic.out.splice(Number(key.slice(2)), 1); c.step.noAutoNext = true; }
  else rawRemoveJump(c.step, p.ref.id);
  commit(resId, stepId);
}

function setTrigger(resId, stepId, key, kind) {
  edit(resId, stepId, key, (p, step) => {
    const prev = p.trig || {};
    const next = { kind };
    if (kind === 'custom') next.text = prev.text || (prev.kind && prev.kind !== 'always' ? trigText(prev, step) : '');
    const def = TRIG[kind] || {};
    if (def.asset) {
      const fit = calloutsOnStep(step).filter((c) => c.kind === def.asset);
      if (fit.length === 1) { next.assetId = fit[0].id; if (fit[0].libId) next.libId = fit[0].libId; }
    }
    p.ref.trig = next; p.trig = next;
  });
}
const setAsset = (resId, stepId, key, calloutId) => edit(resId, stepId, key, (p, step) => {
  const a = calloutsOnStep(step).find((c) => String(c.id) === String(calloutId));
  p.ref.trig = { ...p.trig, assetId: a ? a.id : '', libId: a && a.libId ? a.libId : '' };
});
const setSegment = (resId, stepId, key, segId) => edit(resId, stepId, key, (p) => { p.ref.trig = { kind: 'segment', segmentId: segId }; });
const setAnswerField = (resId, stepId, key, formId, idx) => edit(resId, stepId, key, (p) => {
  const f = resById(formId); const fld = f && (f.formFields || [])[Number(idx)]; if (!fld) return;
  p.ref.trig = { kind: 'answer', formId: String(formId), tagId: fld.tagId, field: fld.label, value: '' };
});
const setAnswerValue = (resId, stepId, key, value, idx) => edit(resId, stepId, key, (p) => {
  const { field } = fieldOf(p.trig); const opts = (field && field.options) || [];
  const v = idx !== '' && idx != null && opts[Number(idx)] != null ? opts[Number(idx)] : value;
  p.ref.trig = { ...p.trig, kind: 'answer', value: String(v || '').trim().slice(0, 120) };
});
const setCustom = (resId, stepId, key, text) => edit(resId, stepId, key, (p) => { p.ref.trig = { kind: 'custom', text: String(text || '').trim().slice(0, 120) }; });
const setAnchor = (resId, stepId, key, mode, name) => edit(resId, stepId, key, (p) => { p.ref.delayAnchor = mode === 'before' || mode === 'after' ? mode : ''; p.ref.delayAnchorName = String(name || '').trim().slice(0, 60); });
const setAlways = (resId, stepId, on) => { const c = ctx(resId, stepId); if (!c) throw new Error('Step not found'); c.step.alwaysRuns = !!on; commit(resId, stepId); };
// The order of a step's paths is the order they are listed in on every view. It is kept on the step (pathOrder) as well, so a re-import that
// rebuilds the automatic paths keeps the order a person chose.
function movePath(resId, stepId, key, dir) {
  const c = ctx(resId, stepId); if (!c) throw new Error('Step not found');
  const m = /^o:(\d+)$/.exec(String(key)); if (!m) return;
  const out = (c.step.logic && c.step.logic.out) || []; const i = Number(m[1]); const j = i + Number(dir);
  if (j < 0 || j >= out.length) return;
  [out[i], out[j]] = [out[j], out[i]];
  c.step.pathOrder = out.filter((l) => l && l.targetId).map((l) => `${l.targetId}|${l.rule || ''}`);
  commit(resId, stepId);
}
const setListUnder = (resId, stepId, v) => { const c = ctx(resId, stepId); if (!c) throw new Error('Step not found'); if (v) c.step.listUnder = String(v); else delete c.step.listUnder; commit(resId, stepId); };
function setWait(resId, stepId, key, v, u) {
  edit(resId, stepId, key, (p) => {
    const n = Math.max(0, Math.floor(Number(v) || 0));
    p.ref.delayValue = n ? String(n) : ''; p.ref.delayUnit = UNITS.includes(u) ? u : (p.wait.u || 'days');
  });
}
const setContinue = (resId, stepId, key, on) => edit(resId, stepId, key, (p) => { if (p.src === 'jump') { p.ref.continues = on === true || on === 'true'; if (!p.ref.continues) p.ref.continueStepId = ''; } });
const setContinueStep = (resId, stepId, key, v) => edit(resId, stepId, key, (p) => { if (p.src === 'jump') p.ref.continueStepId = v ? String(v) : ''; });
const setLimit = (resId, stepId, key, v) => edit(resId, stepId, key, (p) => { if (p.src === 'out') p.ref.loopLimit = String(v || '').trim(); });

// the destination: a step of this process stays a line (logic.out), another process is a row (jump); crossing over converts the path
function setDest(resId, stepId, key, destRes, destStep) {
  const c = ctx(resId, stepId); if (!c) return;
  const p = pathByKey(resId, c.step, key); if (!p) return;
  const sameProc = String(destRes) === String(resId);
  const extras = { trig: p.trig, delayValue: p.ref.delayValue || '', delayUnit: p.ref.delayUnit || 'days' };
  if (p.src === 'out' && sameProc) {
    p.ref.targetId = destStep === '__self__' ? `${resId}-${stepId}` : `${resId}-${destStep}`;
    c.step.noAutoNext = true;
    syncOut(p.ref, resId, c.step);
  } else if (p.src === 'out') {
    c.step.logic.out.splice(Number(key.slice(2)), 1); c.step.noAutoNext = true;
    const j = rawAddJump(c.step, { resId: String(destRes), stepId: destStep || '', ...extras });
    syncJump(j, c.step);
  } else if (sameProc) {
    rawRemoveJump(c.step, p.ref.id);
    if (!c.step.logic) c.step.logic = { in: [], out: [] };
    if (!Array.isArray(c.step.logic.out)) c.step.logic.out = [];
    const l = { type: 'next', types: ['next'], rule: '', targetId: destStep === '__self__' ? `${resId}-${stepId}` : `${resId}-${destStep}`, loopLimit: '', ...extras };
    syncOut(l, resId, c.step); c.step.logic.out.push(l); c.step.noAutoNext = true;
  } else {
    p.ref.resId = String(destRes); p.ref.stepId = destStep || '';
    syncJump(p.ref, c.step);
  }
  commit(resId, stepId);
}

// ---- segments: create / manage ----------------------------------------------------------------------------------
function newSegmentFor(resId, stepId, key) {
  const name = window.prompt('Name this segment (for example: Prospect, no meeting yet)');
  const seg = segAdd(name); if (!seg) return;
  setSegment(resId, stepId, key, seg.id);
}
function segUsage(segId) {
  const uses = [];
  allRes().forEach((r) => (r.steps || []).forEach((s) => {
    pathsOf(r.id, s).forEach((p) => { if (p.trig && p.trig.kind === 'segment' && String(p.trig.segmentId) === String(segId)) uses.push({ res: r, step: s, p }); });
  }));
  return uses;
}
function retextSegment(segId) {
  allRes().forEach((r) => (r.steps || []).forEach((s) => pathsOf(r.id, s).forEach((p) => {
    if (p.trig && p.trig.kind === 'segment' && String(p.trig.segmentId) === String(segId)) { if (p.src === 'out') syncOut(p.ref, r.id, s); else syncJump(p.ref, s); }
  })));
}
function segmentsModal() {
  const rows = segList().map((g) => {
    const uses = segUsage(g.id);
    const where = uses.length ? uses.map((u) => `<div class="fvp-use">${esc(u.res.name || 'Process')} &rsaquo; ${esc(u.step.name || 'Step')}</div>`).join('') : '<div class="tiny muted">Not used yet.</div>';
    return `<div class="fvp-seg-row">
      <div style="display:flex;align-items:center;gap:8px;"><span style="color:var(--accent);">${icon('users', 13)}</span><b style="flex:1;min-width:0;">${esc(g.name)}</b>
        <span class="tiny muted">${uses.length} path${uses.length === 1 ? '' : 's'}</span>
        <button type="button" class="btn tiny soft" onclick="OL.fvSegRename('${esc(g.id)}')">Rename</button>
        <button type="button" class="btn tiny soft" onclick="OL.fvSegDelete('${esc(g.id)}')">Delete</button></div>
      <input class="modal-input tiny" style="margin-top:6px;" placeholder="What it means (optional), e.g. Tagged Prospect in the CRM and no booking" value="${esc(g.description || '')}" onchange="OL.fvSegDescribe('${esc(g.id)}', this.value)">
      <div style="margin-top:6px;">${where}</div></div>`;
  }).join('') || '<div class="tiny muted" style="padding:10px 0;">No segments yet. A segment is a named group of people, such as &ldquo;Client over $1M&rdquo;, that a path can use as its trigger.</div>';
  window.openModal(`
    <div class="modal-head"><div class="modal-title-text">Segments</div><button class="btn small soft" style="margin-left:auto;" onclick="OL.closeModal()">Close</button></div>
    <div class="modal-body" style="width:100%;box-sizing:border-box;">
      <p class="tiny muted" style="margin-top:0;">Named conditions that are not tied to an asset. Use one as the trigger of a path; renaming it here updates every path that uses it.</p>
      <div style="display:flex;gap:8px;margin-bottom:12px;"><input id="fvp-seg-new" class="modal-input" style="flex:1;margin:0;" placeholder="New segment name" onkeydown="if(event.key==='Enter'){OL.fvSegCreate();}"><button class="btn primary" onclick="OL.fvSegCreate()">Add</button></div>
      ${rows}
    </div>`);
  if (window.lucide) window.lucide.createIcons();
}
function segSave() { OL().persist(); segmentsModal(); }
function segCreate() { const el = document.getElementById('fvp-seg-new'); const seg = segAdd(el && el.value); if (seg) segSave(); }
function segRename(id) {
  const g = segById(id); if (!g) return;
  const name = window.prompt('Rename segment', g.name); if (name == null || !name.trim()) return;
  g.name = name.trim().slice(0, 80); retextSegment(id); segSave();
}
function segDescribe(id, text) { const g = segById(id); if (!g) return; g.description = String(text || '').trim().slice(0, 300); OL().persist(); }
function segDelete(id) {
  const g = segById(id); if (!g) return;
  const uses = segUsage(id);
  if (!confirm(uses.length ? `Delete "${g.name}"? ${uses.length} path${uses.length === 1 ? '' : 's'} use it and will be left with a blank Segment trigger.` : `Delete "${g.name}"?`)) return;
  const pd = project(); pd.segments = (pd.segments || []).filter((x) => x !== g);
  retextSegment(id); segSave();
  if (document.querySelector('.inspector-scroll-content') && OL()._fvRefreshInspector) { /* the editor behind the dialog is redrawn when it closes */ }
}

// ---- menus -------------------------------------------------------------------------------------------------------
const group = (label) => `<div class="fvp-group">${esc(label)}</div>`;
const item = (ic, text, click, { on = false, right = '', q = text, cls = '' } = {}) =>
  `<div class="fvp-item${on ? ' on' : ''} ${cls}" data-q="${esc(String(q).toLowerCase())}" onclick="event.stopPropagation(); ${click}">${ic ? icon(ic, 12) : ''}<span class="fvp-item-t">${esc(text)}</span>${right ? `<span class="fvp-item-r">${esc(right)}</span>` : ''}</div>`;
function menu(id, labelHtml, items, { search = false, placeholder = '' } = {}) {
  return `<div class="fvp-wrap"><button type="button" class="fvp-btn${placeholder ? ' is-empty' : ''}" onclick="OL.fvpToggle('${id}', event)"><span class="fvp-btn-t">${labelHtml}</span>${icon('chevron-down', 12)}</button>
    <div class="fvp-menu" id="${id}" onclick="event.stopPropagation()">${search ? '<input type="text" class="fvp-search" placeholder="Search..." oninput="OL.fvpFilter(this)" onclick="event.stopPropagation()">' : ''}<div class="fvp-list">${items}</div></div></div>`;
}
function toggleMenu(id, ev) {
  if (ev) ev.stopPropagation();
  const el = document.getElementById(id); if (!el) return;
  const was = el.classList.contains('open');
  document.querySelectorAll('.fvp-menu.open').forEach((m) => m.classList.remove('open'));
  if (was) return;
  el.classList.add('open');
  // The menu is drawn fixed to the window (not inside the scrolling side panel), so it is never cut off at the bottom:
  // it opens below the button when there is room, otherwise above it, and the list scrolls within the space available.
  const wrap = el.parentElement; const rect = wrap.getBoundingClientRect();
  const below = window.innerHeight - rect.bottom - 12, above = rect.top - 12;
  const up = below < 240 && above > below;
  const room = Math.max(140, (up ? above : below));
  const list = el.querySelector('.fvp-list');
  const searchH = el.querySelector('.fvp-search') ? 44 : 0;
  if (list) list.style.maxHeight = Math.min(320, room - searchH - 8) + 'px';
  el.style.left = rect.left + 'px'; el.style.width = rect.width + 'px';
  if (up) { el.style.top = ''; el.style.bottom = (window.innerHeight - rect.top + 4) + 'px'; }
  else { el.style.bottom = ''; el.style.top = (rect.bottom + 4) + 'px'; }
  const s = el.querySelector('.fvp-search'); if (s) setTimeout(() => s.focus({ preventScroll: true }), 30);
}
function filterMenu(input) {
  const q = String(input.value || '').toLowerCase().trim();
  const list = input.parentElement.querySelector('.fvp-list'); if (!list) return;
  let lastGroup = null; let any = false;
  Array.from(list.children).forEach((el) => {
    if (el.classList.contains('fvp-group')) { lastGroup = el; el.style.display = q ? 'none' : ''; return; }
    const hit = !q || (el.getAttribute('data-q') || '').includes(q) || (el.classList.contains('fvp-always') );
    el.style.display = hit ? '' : 'none';
    if (hit && q && lastGroup) lastGroup.style.display = '';
    if (hit) any = true;
  });
  let none = list.querySelector('.fvp-none');
  if (!any && q) { if (!none) { none = document.createElement('div'); none.className = 'fvp-none'; none.textContent = 'Nothing matches.'; list.appendChild(none); } none.style.display = ''; }
  else if (none) none.style.display = 'none';
}
if (!window.__fvpDocClose) { window.__fvpDocClose = true; window.addEventListener('scroll', (e) => { if (e.target && e.target.closest && e.target.closest('.fvp-menu')) return; document.querySelectorAll('.fvp-menu.open').forEach((m) => m.classList.remove('open')); }, true); window.addEventListener('resize', () => document.querySelectorAll('.fvp-menu.open').forEach((m) => m.classList.remove('open'))); document.addEventListener('click', (e) => { if (!e.target.closest || !e.target.closest('.fvp-wrap')) document.querySelectorAll('.fvp-menu.open').forEach((m) => m.classList.remove('open')); }); }

// ---- the editor --------------------------------------------------------------------------------------------------
function destMenu(resId, step, p, mid) {
  const r = esc(resId), s = esc(step.id), k = esc(p.key);
  const label = destText(resId, step.id, p);
  let body = '';
  const procs = targetsFor(resId);
  const ordered = procs.filter((x) => x.id === String(resId)).concat(procs.filter((x) => x.id !== String(resId)));
  ordered.forEach((pr) => {
    const res = resById(pr.id); if (!res) return;
    const mine = pr.id === String(resId);
    body += group(mine ? `${res.name || 'This process'} (this process)` : `${res.name || 'Process'}${pr.workflow ? '  ·  ' + pr.workflow : ''}`);
    if (mine) body += item('repeat', 'This step again (loop)', `OL.fvPathDest('${r}','${s}','${k}','${esc(pr.id)}','__self__')`, { on: p.loop, q: 'this step again loop repeat' });
    else body += item('corner-up-right', 'Top of the process', `OL.fvPathDest('${r}','${s}','${k}','${esc(pr.id)}','')`, { on: String(p.destRes) === pr.id && !p.destStep, q: `${res.name} top of the process` });
    (res.steps || []).forEach((x, i) => {
      if (!x || x.isArchived || (mine && String(x.id) === String(step.id))) return;
      body += item(mine ? 'corner-down-right' : 'arrow-right', `${i + 1}. ${x.name || 'Unnamed step'}`, `OL.fvPathDest('${r}','${s}','${k}','${esc(pr.id)}','${esc(x.id)}')`,
        { on: !p.loop && String(p.destRes) === pr.id && String(p.destStep) === String(x.id), q: `${res.name} ${x.name || ''} ${i + 1}` });
    });
  });
  return menu(mid, label ? esc(label) : 'Choose where...', body, { search: true, placeholder: label ? '' : 'x' });
}

function pathRow(resId, step, p, n) {
  const r = esc(resId), s = esc(step.id), k = esc(p.key);
  const id = (slot) => `fvpm-${step.id}-${p.key.replace(/[^a-z0-9]/gi, '')}-${slot}`;
  const t = TRIG[p.trig.kind] || TRIG.always;
  // trigger menu
  let tb = ''; let lastG = '';
  TRIGGERS.forEach((x) => { if (x.group !== lastG) { tb += group(x.group); lastG = x.group; } tb += item(x.icon, x.label, `OL.fvPathTrigger('${r}','${s}','${k}','${x.key}')`, { on: x.key === t.key }); });
  const trigMenu = menu(id('t'), `${icon(t.icon, 12)} ${esc(t.label)}`, tb);
  // second control for the trigger: asset, segment or custom text
  let extra = '';
  if (t.asset) {
    const fit = calloutsOnStep(step).filter((c) => c.kind === t.asset);
    const cur = fit.find((c) => String(c.id) === String(p.trig.assetId));
    let ab = group(`${t.assetLabel}s on this step`);
    ab += fit.length ? fit.map((c) => item(c.kind === 'event' ? 'calendar' : (c.kind === 'form' ? 'file-text' : (c.kind === 'email' ? 'mail' : 'file')), c.name, `OL.fvPathAsset('${r}','${s}','${k}','${esc(c.id)}')`, { on: cur && cur.id === c.id })).join('') : `<div class="fvp-none">None on this step yet.</div>`;
    ab += `<div class="fvp-item fvp-add fvp-always" onclick="event.stopPropagation(); OL.fvEditStepCallout('${r}','${s}')">${icon('plus', 12)}<span class="fvp-item-t">Add a ${esc(t.assetLabel)} to this step</span></div>`;
    extra = menu(id('a'), cur ? esc(cur.name) : `Which ${esc(t.assetLabel)}?`, ab, { placeholder: cur ? '' : 'x' });
  } else if (t.key === 'answer') {
    const onStep = formsOnStep(step);
    const forms = formsWithFields().sort((a, b) => (onStep.has(String(b.id)) ? 1 : 0) - (onStep.has(String(a.id)) ? 1 : 0));
    const cur = fieldOf(p.trig);
    let fb = '';
    forms.forEach((f) => {
      fb += group(`${f.name || 'Form'}${onStep.has(String(f.id)) ? '  ·  on this step' : ''}`);
      fb += (f.formFields || []).map((fld, i) => item('list', fld.label, `OL.fvPathAnswerField('${r}','${s}','${k}','${esc(f.id)}',${i})`, { on: cur.form && String(cur.form.id) === String(f.id) && String(p.trig.tagId) === String(fld.tagId), right: (fld.options || []).length ? `${fld.options.length} options` : '', q: `${f.name || ''} ${fld.label}` })).join('');
    });
    if (!forms.length) fb = '<div class="fvp-none">No form with known fields yet. Pull a Calendly or Jotform form first.</div>';
    extra = menu(id('f'), cur.field ? `${esc(cur.form && cur.form.name || 'Form')} › ${esc(cur.field.label)}` : 'Which form field?', fb, { search: true, placeholder: cur.field ? '' : 'x' });
    if (cur.field) {
      const opts = cur.field.options || [];
      if (opts.length) {
        const vb = group(`Answers to "${cur.field.label}"`) + opts.map((o, i) => item('check', o, `OL.fvPathAnswerValue('${r}','${s}','${k}','',${i})`, { on: p.trig.value === o })).join('');
        extra += menu(id('v'), p.trig.value ? `is ${esc(p.trig.value)}` : 'is which answer?', vb, { placeholder: p.trig.value ? '' : 'x' });
      } else {
        extra += `<input type="text" class="modal-input tiny fvp-text" maxlength="120" placeholder="Answer, e.g. Yes" value="${esc(p.trig.value || '')}" onchange="OL.fvPathAnswerValue('${r}','${s}','${k}', this.value, '')">`;
      }
    }
  } else if (t.key === 'segment') {
    const cur = segById(p.trig.segmentId);
    let sb = group('Segments') + (segList().length ? segList().map((g) => item('users', g.name, `OL.fvPathSegment('${r}','${s}','${k}','${esc(g.id)}')`, { on: cur && cur.id === g.id, right: `${segUsage(g.id).length} paths` })).join('') : '<div class="fvp-none">No segments yet.</div>');
    sb += `<div class="fvp-item fvp-add fvp-always" onclick="event.stopPropagation(); OL.fvPathNewSegment('${r}','${s}','${k}')">${icon('plus', 12)}<span class="fvp-item-t">Create a new segment</span></div>`;
    extra = menu(id('g'), cur ? esc(cur.name) : 'Choose a segment', sb, { search: true, placeholder: cur ? '' : 'x' });
  } else if (t.key === 'custom') {
    extra = `<input type="text" class="modal-input tiny fvp-text" maxlength="120" placeholder="e.g. If the client asks to pause" value="${esc(p.trig.text || '')}" onchange="OL.fvPathCustom('${r}','${s}','${k}', this.value)">`;
  }
  const wait = `<div class="fvp-wait"><span class="fvp-lab">after</span>
    <input type="number" min="0" class="modal-input tiny fvp-num" placeholder="0" value="${esc(String(p.wait.v || ''))}" onchange="OL.fvPathWait('${r}','${s}','${k}', this.value, document.getElementById('${id('u')}').value)">
    <select id="${id('u')}" class="modal-input tiny fvp-unit" onchange="OL.fvPathWait('${r}','${s}','${k}', this.previousElementSibling.value, this.value)">${UNITS.map((u) => `<option value="${u}" ${String(p.wait.u || 'days') === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div>`;
  const anch = `<div class="fvp-wait"><span class="fvp-lab">timed</span>
    <select id="${id('am')}" class="modal-input tiny" onchange="OL.fvPathAnchor('${r}','${s}','${k}', this.value, document.getElementById('${id('an')}').value)"><option value="" ${!p.ref.delayAnchor ? 'selected' : ''}>from the previous step</option><option value="before" ${p.ref.delayAnchor === 'before' ? 'selected' : ''}>before the meeting</option><option value="after" ${p.ref.delayAnchor === 'after' ? 'selected' : ''}>after the meeting</option></select>
    ${p.ref.delayAnchor ? `<input id="${id('an')}" type="text" maxlength="60" class="modal-input tiny" placeholder="meeting name, e.g. Introductory Phone Call" value="${esc(p.ref.delayAnchorName || '')}" onchange="OL.fvPathAnchor('${r}','${s}','${k}', document.getElementById('${id('am')}').value, this.value)">` : `<input id="${id('an')}" type="hidden" value="">`}</div>`;
  const loopBox = p.loop ? `<div class="fvp-wait"><span class="fvp-lab">limit</span><input type="text" class="modal-input tiny" maxlength="40" placeholder="e.g. 3 times, or blank for no limit" value="${esc(p.limit)}" onchange="OL.fvPathLimit('${r}','${s}','${k}', this.value)"></div>` : '';
  const contOpts = (res0) => ((res0 && res0.steps) || []).filter((x) => x && !x.isArchived && String(x.id) !== String(step.id)).map((x, i) => `<option value="${esc(x.id)}" ${String(p.ref.continueStepId || '') === String(x.id) ? 'selected' : ''}>${i + 1}. ${esc(x.name || 'Unnamed step')}</option>`).join('');
  const contBox = p.src === 'jump' ? `<div class="fvp-line"><span class="fvp-lab"></span><div class="fvp-ctl"><label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;"><input type="checkbox" ${p.ref.continues ? 'checked' : ''} onchange="OL.fvPathContinue('${r}','${s}','${k}', this.checked)"> Continue original flow after this</label>${p.ref.continues ? `<select class="modal-input tiny" onchange="OL.fvPathContinueStep('${r}','${s}','${k}', this.value)"><option value="">Next step (default)</option>${contOpts(resById(resId))}</select>` : ''}</div></div>` : '';
  const kindChip = p.loop ? `${icon('repeat', 11)} repeats` : (p.src === 'jump' ? `${icon('corner-up-right', 11)} row on the card` : (p.destRes && String(p.destRes) === String(resId) ? `${icon('git-commit-horizontal', 11)} line on the map` : ''));
  return `<div class="fvp-row">
    <div class="fvp-head"><span class="fvp-n">Path ${n}</span>${kindChip ? `<span class="fvp-kind">${kindChip}</span>` : ''}${p.src === 'out' ? `<button type="button" class="fvp-x" title="Move this path earlier" onclick="OL.fvPathMove('${r}','${s}','${k}',-1)">${icon('arrow-up', 12)}</button><button type="button" class="fvp-x" title="Move this path later" onclick="OL.fvPathMove('${r}','${s}','${k}',1)">${icon('arrow-down', 12)}</button>` : ''}<button type="button" class="fvp-x" title="Remove this path" onclick="OL.fvPathRemove('${r}','${s}','${k}')">${icon('x', 12)}</button></div>
    <div class="fvp-line"><span class="fvp-lab">when</span><div class="fvp-ctl">${trigMenu}${extra}</div></div>
    <div class="fvp-line"><span class="fvp-lab fvp-arrowlab">${icon('arrow-right', 13)}</span><div class="fvp-ctl">${destMenu(resId, step, p, id('d'))}</div></div>
    ${wait}${anch}${contBox}${loopBox}
  </div>`;
}

// The paths that lead INTO this step, with their waiting. It is the same wait as on the other step's path: set it from either end.
let _inN = 0;
function incomingEditor(resId, step) {
  const target = `${resId}-${step.id}`; const rows = [];
  allRes().forEach((r) => (r.steps || []).forEach((st) => {
    if (!st || st.isArchived) return;
    ((st.logic && st.logic.out) || []).forEach((l, idx) => {
      if (!l || !l.targetId || String(l.targetId) !== target || (String(r.id) === String(resId) && String(st.id) === String(step.id))) return;
      const n = ++_inN; const rr = esc(r.id), ss = esc(st.id), kk = `o:${idx}`; const u = `fvin-u-${n}`, am = `fvin-am-${n}`, an = `fvin-an-${n}`;
      const same = String(r.id) === String(resId);
      rows.push(`<div class="fvp-row"><div class="fvp-head"><span class="fvp-n">From ${esc(same ? '' : (r.name || '') + ' \u203a ')}${esc(st.name || 'a step')}</span></div>
        <div class="fvp-wait"><span class="fvp-lab">waiting</span>
          <input type="number" min="0" class="modal-input tiny fvp-num" placeholder="0" value="${esc(String(l.delayValue || ''))}" onchange="OL.fvPathWait('${rr}','${ss}','${kk}', this.value, document.getElementById('${u}').value)">
          <select id="${u}" class="modal-input tiny fvp-unit" onchange="OL.fvPathWait('${rr}','${ss}','${kk}', this.previousElementSibling.value, this.value)">${UNITS.map((x) => `<option value="${x}" ${String(l.delayUnit || 'days') === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div>
        <div class="fvp-wait"><span class="fvp-lab">timed</span>
          <select id="${am}" class="modal-input tiny" onchange="OL.fvPathAnchor('${rr}','${ss}','${kk}', this.value, document.getElementById('${an}').value)"><option value="" ${!l.delayAnchor ? 'selected' : ''}>from the previous step</option><option value="before" ${l.delayAnchor === 'before' ? 'selected' : ''}>before the meeting</option><option value="after" ${l.delayAnchor === 'after' ? 'selected' : ''}>after the meeting</option></select>
          ${l.delayAnchor ? `<input id="${an}" type="text" maxlength="60" class="modal-input tiny" placeholder="meeting name, e.g. Introductory Phone Call" value="${esc(l.delayAnchorName || '')}" onchange="OL.fvPathAnchor('${rr}','${ss}','${kk}', document.getElementById('${am}').value, this.value)">` : `<input id="${an}" type="hidden" value="">`}</div></div>`);
    });
  }));
  if (!rows.length) return '';
  const always = `<label class="tiny" style="display:flex;gap:6px;align-items:center;margin-top:6px;"><input type="checkbox" ${step.alwaysRuns ? 'checked' : ''} onchange="OL.fvStepAlways('${esc(resId)}','${esc(step.id)}', this.checked)"> Runs every time at this point (list view shows it in line, not as an &ldquo;if&rdquo; branch)</label>`;
  return `<div class="fvp-lab" style="margin:12px 0 6px;font-weight:600;">Entered from</div>${rows.join('')}${always}<div class="tiny muted" style="margin-top:4px;">Waiting set here is the same wait as on the path of the step it comes from.</div>`;
}
// "List this step under ...": where the lists show this step and the steps that follow it, when that is not where its links put it
function listUnderEditor(resId, step) {
  const wfIds = new Set((project().workflows || []).filter((w) => (w.resourceIds || []).map(String).includes(String(resId))).flatMap((w) => (w.resourceIds || []).map(String)));
  const opts = allRes().filter((r) => wfIds.has(String(r.id)) || String(r.id) === String(resId)).map((r) => {
    const o = (r.steps || []).filter((st) => st && !st.isArchived && !(String(r.id) === String(resId) && String(st.id) === String(step.id))).map((st) => { const v = `${r.id}-${st.id}`; return `<option value="${esc(v)}" ${step.listUnder === v ? 'selected' : ''}>${esc((st.name || 'Step').slice(0, 70))}</option>`; }).join('');
    return o ? `<optgroup label="${esc((r.name || '').slice(0, 50))}">${o}</optgroup>` : '';
  }).join('');
  return `<div class="fvp-lab" style="margin:12px 0 6px;font-weight:600;">List this step under</div><select class="modal-input tiny" style="width:100%;" onchange="OL.fvStepListUnder('${esc(resId)}','${esc(step.id)}', this.value)"><option value="">Where its links put it</option>${opts}</select><div class="tiny muted" style="margin-top:4px;">In the lists this step, and the steps that simply follow it, sit under the step chosen here as one of its branches.</div>`;
}

export function pathsEditor(resId, step) {
  const list = pathsOf(resId, step);
  const r = esc(resId), s = esc(step.id);
  const rows = list.map((p, i) => pathRow(resId, step, p, i + 1)).join('')
    || '<div class="tiny muted" style="margin-bottom:8px;">No paths yet. A step with none continues to the next step in its process.</div>';
  return `${rows}${listUnderEditor(resId, step)}<div style="display:flex;gap:8px;align-items:center;margin-top:8px;">
    <button type="button" class="btn tiny primary" onclick="OL.fvPathAdd('${r}','${s}')">${icon('plus', 11)} Add path</button>
    <button type="button" class="btn tiny soft" onclick="OL.fvSegmentsManage()">${icon('users', 11)} Segments</button></div>
    <div class="tiny muted" style="margin-top:6px;">A path to a step of this process is a line on the map. A path to another process is a row on the card, with a Back button and an &ldquo;entered from&rdquo; row on the other side.</div>${incomingEditor(resId, step)}`;
}

// ---- the lines under each step in the resource's Steps list -------------------------------------------------------
export function pathSummary(res, step) {
  if (!res || !step) return '';
  const list = pathsOf(res.id, step).filter((p) => p.destRes || p.loop || p.trig.kind !== 'always');
  let lines = list.map((p) => {
    const ic = p.loop ? 'repeat' : (p.src === 'jump' || (p.destRes && String(p.destRes) !== String(res.id)) ? 'corner-up-right' : 'arrow-right');
    const when = trigText(p.trig, step) || 'Always';
    const to = destText(res.id, step.id, p) || 'no destination yet';
    const w = waitText(p.wait.v, p.wait.u);
    return `<div class="fvp-sum">${icon(ic, 11)}<span class="fvp-sum-when">${esc(when)}</span><span class="fvp-sum-to">${esc(to)}</span>${w ? `<span class="fvp-sum-w">${esc(w)}</span>` : ''}${p.ref && p.ref.reviewFrom ? `<span class="pill tiny soft" title="Moved here from ${esc(p.ref.reviewFrom.resName)} \u203a ${esc(p.ref.reviewFrom.stepName)}. Approve or remove it on the new resource.">Needs review</span>` : ''}</div>`;
  });
  if (!lines.length && !step.noAutoNext) {
    const steps = (res.steps || []).filter((x) => x && !x.isArchived); const i = steps.indexOf(step);
    if (i > -1 && i < steps.length - 1) lines = [`<div class="fvp-sum fvp-sum-auto">${icon('arrow-right', 11)}<span class="fvp-sum-when">Always</span><span class="fvp-sum-to">Next step</span></div>`];
  }
  return lines.length ? `<div class="fvp-sums">${lines.join('')}</div>` : '';
}


// ---- consolidation groups: pick an existing group, or start a new one ---------------------------------------------
// A resource placed in several workflows is drawn once per workflow (see fvInstanceOf in core.js). While the side panel is editing
// one of those copies, a group choice is kept on that placement only: placement.stepGroups = { stepId: groupName }, '' = no group.
function instOf(resId, stepId) {
  const c = window.OL && window.OL._fv && window.OL._fv._instCtx;
  return c && c.inst && String(c.resId) === String(resId) && String(c.stepId) === String(stepId) ? String(c.inst) : '';
}
function placementOf(res, inst, create) {
  if (!res || !inst) return null;
  let list = res.placements;
  if (!Array.isArray(list) && create && typeof window.OL.getPlacements === 'function') list = res.placements = window.OL.getPlacements(res).map((p) => ({ ...p }));
  return (list || []).find((p) => String(p.workflowId) === inst) || null;
}
function effectiveGroup(resId, step) {
  const inst = instOf(resId, step.id);
  const pl = inst ? placementOf(resById(resId), inst, false) : null;
  if (pl && pl.stepGroups && Object.prototype.hasOwnProperty.call(pl.stepGroups, String(step.id))) return String(pl.stepGroups[String(step.id)] || '').trim();
  return step.stepGroup ? String(step.stepGroup).trim() : '';
}
function groupsInUse() {
  const m = new Map();
  const bump = (g, r) => { const e = m.get(g) || { name: g, count: 0, procs: new Set() }; e.count += 1; e.procs.add(r.name || 'Process'); m.set(g, e); };
  allRes().forEach((r) => (r.steps || []).forEach((st) => {
    const g = st && !st.isArchived && st.stepGroup && String(st.stepGroup).trim(); if (!g) return;
    bump(g, r);
  }));
  allRes().forEach((r) => (r.placements || []).forEach((p) => Object.values(p.stepGroups || {}).forEach((v) => { const g = String(v || '').trim(); if (g) bump(g, r); })));
  return Array.from(m.values()).sort((a, b) => a.name.localeCompare(b.name));
}
function setGroup(resId, stepId, name) {
  const c = ctx(resId, stepId); if (!c) return;
  const n = String(name || '').trim().slice(0, 80);
  const inst = instOf(resId, stepId);
  const pl = inst ? placementOf(c.res, inst, true) : null;
  if (pl) {
    // only this copy: remember the choice on the placement ('' = deliberately no group)
    pl.stepGroups = pl.stepGroups || {};
    pl.stepGroups[String(stepId)] = n;
    if (window.OL.persist) window.OL.persist();
  } else if (n) c.step.stepGroup = n; else delete c.step.stepGroup;
  redrawAfterRefEdit(resId, stepId);
}
function renameGroup(resId, stepId) {
  const c = ctx(resId, stepId); if (!c) return;
  const old = effectiveGroup(resId, c.step); if (!old) return;
  const hits = [];
  allRes().forEach((r) => (r.steps || []).forEach((st) => { if (st && st.stepGroup === old) hits.push({ set: (v) => { st.stepGroup = v; } }); }));
  allRes().forEach((r) => (r.placements || []).forEach((p) => Object.keys(p.stepGroups || {}).forEach((k) => { if (String(p.stepGroups[k]).trim() === old) hits.push({ set: (v) => { p.stepGroups[k] = v; } }); })));
  const name = window.prompt(`Rename "${old}" (changes all ${hits.length} step${hits.length === 1 ? '' : 's'} in this group)`, old);
  if (name == null || !name.trim()) return;
  hits.forEach((h) => h.set(name.trim().slice(0, 80)));
  if (window.OL.persist) window.OL.persist();
  redrawAfterRefEdit(resId, stepId);
}
export function groupEditor(resId, step) {
  const r = esc(resId), s = esc(step.id);
  const groups = groupsInUse(); const cur = effectiveGroup(resId, step);
  const inst = instOf(resId, step.id);
  const instWf = inst ? ((window.OL.getWorkflows && window.OL.getWorkflows()) || []).find((w) => String(w.id) === inst) : null;
  const curInfo = groups.find((g) => g.name === cur);
  let body = groups.length ? group('Existing groups') + groups.map((g) => item('git-merge', g.name, `OL.fvGroupSet('${r}','${s}','${esc(g.name).replace(/'/g, '&#39;')}')`, { on: g.name === cur, right: `${g.count} step${g.count === 1 ? '' : 's'}`, q: g.name })).join('') : '<div class="fvp-none">No groups yet. Type a name below to start one.</div>';
  body += `<div class="fvp-newgroup fvp-always" onclick="event.stopPropagation()">${group('Start a new group')}<div style="padding:6px;"><input type="text" class="modal-input tiny" maxlength="80" placeholder="New group name, then Enter" onkeydown="if(event.key==='Enter'){event.preventDefault(); OL.fvGroupSet('${r}','${s}', this.value);}"></div></div>`;
  const pick = menu(`fvpm-grp-${step.id}`, cur ? `${icon('git-merge', 12)} Move to another group` : `${icon('git-merge', 12)} Add to a group`, body, { search: true });
  const chip = cur ? `<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
      <span class="chip-grp">${icon('git-merge', 11)} ${esc(cur)}${curInfo ? ` <span class="tiny muted">(${curInfo.count} step${curInfo.count === 1 ? '' : 's'})</span>` : ''}</span>
      <button type="button" class="btn tiny soft" onclick="OL.fvGroupRename('${r}','${s}')">Rename group</button>
      <button type="button" class="btn tiny soft" onclick="OL.fvGroupSet('${r}','${s}','')">Remove from group</button></div>`
    : '<div class="tiny muted" style="margin-bottom:6px;">Not grouped</div>';
  const note = inst
    ? `<div class="tiny" style="margin-top:6px;color:#7c3aed;">This is the copy in ${esc(instWf ? instWf.name : 'another workflow')}. A group you choose here applies to this copy only; the original and other copies keep theirs.</div>`
    : '';
  return `${chip}${pick}${note}<div class="tiny muted" style="margin-top:6px;">Steps with the same group name, in any process, are shown as one card on the map.</div>`;
}


// ---- the (+) under a card: pick or add where this step goes next, with its condition and timing -----------------------------------
const NP_ID = 'fvp-next-pop';
function closeNextPop() { const e = document.getElementById(NP_ID); if (e) e.remove(); document.removeEventListener('keydown', npKey, true); document.removeEventListener('mousedown', npOutside, true); }
function npKey(e) { if (e.key === 'Escape') closeNextPop(); }
function npOutside(e) { const p = document.getElementById(NP_ID); if (p && !p.contains(e.target) && !(e.target.closest && e.target.closest('.fv-next-add'))) closeNextPop(); }
export function openNextPop(resId, stepId, ev) {
  const c = ctx(resId, stepId); if (!c) throw new Error('Step not found for the next-step menu');
  closeNextPop();
  const res = c.res;
  const live = (res.steps || []).filter((x) => x && !x.isArchived && String(x.id) !== String(stepId));
  const parts = res.type === 'Zap' ? mapSectionParts(res) : [];
  // only processes (multi-step Zaps and Workflows), not the assets (emails, forms, scheduling pages) that also have steps
  const procs = targetsFor(resId).filter((x) => { if (x.id === String(resId)) return false; const r = resById(x.id); return r && (r.type === 'Zap' || r.type === 'Workflow') && (r.steps || []).length >= 2; });
  // the choices, kept as data so the search box can filter them
  const choices = [];
  const add = (g, v, t) => choices.push({ g, v, t: String(t) });
  add('Add new', 'new:step', 'A new step after this one'); add('Add new', 'new:section', 'A new section after this one'); add('Add new', 'new:process', 'A new process (top)');
  if (parts.length >= 2) parts.forEach((pt) => add('Sections of this process', 'sec:' + pt.startId, 'Section: ' + (pt.name || 'Start')));
  live.forEach((x) => add('Steps of this process', 'step:' + x.id, `${(res.steps || []).indexOf(x) + 1}. ${x.name || 'Unnamed step'}`));
  add('This step', 'loop:', 'This step again (loop)');
  procs.forEach((x) => {
    const pr = resById(x.id); const nm = String(x.name).replace(/\s*\(this process\)$/, '');
    add('Other processes: top', 'proc:' + x.id, `${nm}${x.workflow ? '  ·  ' + x.workflow : ''}`);
    const pp = pr && pr.type === 'Zap' ? mapSectionParts(pr) : [];
    if (pp.length >= 2) pp.forEach((pt) => add('Other processes: sections', 'psec:' + x.id + '|' + pt.startId, `${nm} › Section: ${pt.name || 'Start'}`));
    (pr.steps || []).forEach((st, i) => { if (st && !st.isArchived) add('Other processes: steps', 'pstep:' + x.id + '|' + st.id, `${nm} › ${i + 1}. ${st.name || 'Unnamed step'}`); });
  });
  const optHtml = (list, sel) => { let out = '', g = null; list.forEach((o) => { if (o.g !== g) { if (g !== null) out += '</optgroup>'; out += `<optgroup label="${esc(o.g)}">`; g = o.g; } out += `<option value="${esc(o.v)}" title="${esc(o.t)}"${o.v === sel ? ' selected' : ''}>${esc(o.t)}</option>`; }); return out + (g !== null ? '</optgroup>' : ''); };
  const shown = (w) => (w ? choices.filter((o) => (o.t + ' ' + o.g).toLowerCase().includes(w)) : choices.filter((o) => o.g !== 'Other processes: steps'));   // the steps of every other process appear once you search
  const dest = optHtml(shown(''), 'new:step');
  const opt = (v, t) => `<option value="${esc(v)}">${esc(String(t).slice(0, 80))}</option>`;
  const trigs = TRIGGERS.filter((t) => !['segment', 'answer', 'custom'].includes(t.key));
  const when = trigs.map((t) => opt(t.key, t.key === 'always' ? 'Always (when this step is done)' : t.label)).join('') + opt('custom', 'A condition I describe...');
  const existing = pathsOf(resId, c.step).filter((x) => x.destRes || x.loop);
  const exRows = existing.map((x) => `<div style="display:flex;gap:6px;align-items:center;padding:5px 0;border-bottom:1px solid var(--line);" data-np-key="${esc(x.key)}"><div style="flex:1;min-width:0;"><div class="tiny muted">${esc(trigText(x.trig, c.step) || 'Always')}${waitText(x.wait.v, x.wait.u) ? ' · ' + esc(waitText(x.wait.v, x.wait.u)) : ''}</div><div style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600;">${esc(destText(resId, stepId, x))}</div></div><button type="button" class="btn tiny soft" data-np-replace="${esc(x.key)}">Replace</button><button type="button" class="btn tiny soft" data-np-remove="${esc(x.key)}">Remove</button></div>`).join('');
  // a combined card stands for several steps: say which one this menu is for
  let grp = [];
  try { const card = ev && ev.target && ev.target.closest && ev.target.closest('[data-np]'); if (card) grp = JSON.parse(card.getAttribute('data-np')) || []; } catch (e) { throw new Error('Could not read the steps of this group: ' + e.message); }
  const grpSel = grp.length > 1 ? `<label style="display:block;margin:6px 0 4px;font-weight:600;font-size:11.5px;color:var(--text-muted);">This group has ${grp.length} steps. The menu is for</label><select id="${NP_ID}-for" class="modal-input tiny" style="width:100%;">${grp.map((g) => `<option value="${esc(g.r)}|${esc(g.s)}" ${String(g.s) === String(stepId) && String(g.r) === String(resId) ? 'selected' : ''}>${esc(g.p ? g.p + ' › ' : '')}${esc(g.n)}</option>`).join('')}</select>` : '';
  const pop = document.createElement('div'); pop.id = NP_ID;
  pop.style.cssText = 'position:fixed;z-index:10070;width:640px;max-width:94vw;padding:16px;border-radius:12px;background:var(--panel);border:1px solid var(--line);box-shadow:0 16px 40px rgba(0,0,0,.55);color:var(--text-main);font-size:12.5px;';
  const lab = 'display:block;margin:10px 0 4px;font-weight:600;font-size:11.5px;color:var(--text-muted);';
  const inp = 'width:100%;';
  pop.innerHTML = `<div style="font-weight:700;margin-bottom:2px;">Where it goes next</div><div class="tiny muted" style="margin-bottom:4px;">${esc(String(c.step.name || 'This step').slice(0, 60))}</div>
    ${grpSel}
    ${exRows ? `<div class="tiny muted" style="margin:6px 0 2px;font-weight:600;">Already goes to</div>${exRows}<div id="${NP_ID}-mode" style="margin:10px 0 0;font-weight:700;">Add a parallel branch</div>` : ''}
    <label style="${lab}">Go to</label><input id="${NP_ID}-find" type="search" class="modal-input tiny" style="${inp};margin-bottom:6px;" placeholder="Search steps, sections and processes..." autocomplete="off"><select id="${NP_ID}-dest" size="7" class="modal-input tiny" style="${inp}">${dest}</select>
    <div id="${NP_ID}-thenwrap" style="display:none;margin-top:8px;"><div class="tiny muted" style="font-weight:600;margin-bottom:4px;">Then run, in this order</div><div id="${NP_ID}-then"></div><button type="button" class="btn tiny soft" id="${NP_ID}-thenadd">Add another section after it</button></div>
    <div id="${NP_ID}-full" class="tiny" style="margin-top:6px;font-weight:600;word-break:break-word;min-height:16px;"></div>
    <div id="${NP_ID}-namewrap" style="display:none;"><label style="${lab}" id="${NP_ID}-namelab">Name</label><input id="${NP_ID}-name" type="text" class="modal-input tiny" style="${inp}" maxlength="80" placeholder="Name"></div>
    <label style="${lab}">When</label><select id="${NP_ID}-when" class="modal-input tiny" style="${inp}">${when}</select>
    <input id="${NP_ID}-text" type="text" class="modal-input tiny" style="${inp};display:none;margin-top:6px;" maxlength="120" placeholder="e.g. Household not found">
    <label style="${lab}">After (timing)</label><div style="display:flex;gap:6px;"><input id="${NP_ID}-n" type="number" min="0" class="modal-input tiny" style="width:80px;" placeholder="0"><select id="${NP_ID}-u" class="modal-input tiny" style="flex:1;">${UNITS.map((u) => `<option value="${u}" ${u === 'days' ? 'selected' : ''}>${u}</option>`).join('')}</select></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;"><button type="button" class="btn tiny soft" id="${NP_ID}-x">Cancel</button><button type="button" class="btn tiny primary" id="${NP_ID}-ok">Add path</button></div>`;
  document.body.appendChild(pop);
  const q = (k) => document.getElementById(`${NP_ID}-${k}`);
  const syncDest = () => { const v = q('dest').value; const so = q('dest').selectedOptions[0]; q('full').textContent = so ? so.textContent : ''; const isNew = v.startsWith('new:'); q('namewrap').style.display = isNew ? '' : 'none'; if (isNew) { q('namelab').textContent = v === 'new:step' ? 'Name of the new step' : v === 'new:section' ? 'Name of the new section' : 'Name of the new process'; } };
  const secChoices = choices.filter((o) => o.v.startsWith('psec:'));
  const thenRows = () => [...q('then').children];
  const thenSync = () => { const v = q('dest').value; q('thenwrap').style.display = (v.startsWith('psec:') || v.startsWith('pstep:')) ? '' : 'none'; };
  const thenAdd = () => {
    if (!secChoices.length) throw new Error('No other process has sections to chain');
    const row = document.createElement('div'); row.style.cssText = 'display:flex;gap:6px;align-items:center;margin-bottom:4px;';
    row.innerHTML = `<select class="modal-input tiny" style="flex:1;min-width:0;">${optHtml(secChoices, secChoices[0].v)}</select><button type="button" class="btn tiny soft" data-mv="-1" title="Earlier">${icon('arrow-up', 12)}</button><button type="button" class="btn tiny soft" data-mv="1" title="Later">${icon('arrow-down', 12)}</button><button type="button" class="btn tiny soft" data-mv="0" title="Remove">${icon('x', 12)}</button>`;
    row.querySelectorAll('[data-mv]').forEach((b) => { b.onclick = () => { const d = Number(b.getAttribute('data-mv')); if (d === 0) { row.remove(); return; } const sib = d < 0 ? row.previousElementSibling : row.nextElementSibling; if (!sib) return; if (d < 0) q('then').insertBefore(row, sib); else q('then').insertBefore(sib, row); }; });
    q('then').appendChild(row);
  };
  q('thenadd').onclick = () => { try { thenAdd(); } catch (err) { alert(err.message); throw err; } };
  q('dest').onchange = () => { syncDest(); thenSync(); };
  q('find').oninput = () => {
    const w = q('find').value.trim().toLowerCase(); const keep = q('dest').value;
    const list = shown(w);
    q('dest').innerHTML = list.length ? optHtml(list, list.some((o) => o.v === keep) ? keep : list[0].v) : '<option value="" disabled selected>Nothing matches</option>';
    syncDest(); thenSync();
  };
  q('when').onchange = () => { q('text').style.display = q('when').value === 'custom' ? '' : 'none'; };
  q('x').onclick = closeNextPop;
  const forSel = q('for');
  if (forSel) forSel.onchange = () => { const [r2, s2] = forSel.value.split('|'); const fake = { target: ev.target }; openNextPop(r2, s2, fake); };
  let replaceKey = '';
  pop.querySelectorAll('[data-np-replace]').forEach((b) => { b.onclick = () => {
    replaceKey = b.getAttribute('data-np-replace'); const ex = existing.find((x) => x.key === replaceKey); if (!ex) throw new Error('Path not found');
    const m = q('mode'); if (m) m.textContent = 'Replace this path'; q('ok').textContent = 'Replace path';
    q('when').value = ex.trig.kind === 'custom' ? 'custom' : (trigs.some((t) => t.key === ex.trig.kind) ? ex.trig.kind : 'always'); q('when').onchange();
    if (ex.trig.kind === 'custom') q('text').value = ex.trig.text || '';
    q('n').value = Number(ex.wait.v) > 0 ? ex.wait.v : ''; if (UNITS.includes(ex.wait.u)) q('u').value = ex.wait.u;
    pop.querySelectorAll('[data-np-key]').forEach((r) => { r.style.background = r.getAttribute('data-np-key') === replaceKey ? 'rgba(61,217,197,.12)' : ''; });
  }; });
  pop.querySelectorAll('[data-np-remove]').forEach((b) => { b.onclick = () => { const k = b.getAttribute('data-np-remove'); const ex = existing.find((x) => x.key === k); if (ex && confirm('Remove the path to ' + destText(resId, stepId, ex) + '?')) { removePath(resId, stepId, k, true); closeNextPop(); } }; });
  q('ok').onclick = () => { try { applyNextPop(resId, stepId, { key: replaceKey, dest: q('dest').value, then: q('thenwrap').style.display === 'none' ? [] : thenRows().map((r) => r.querySelector('select').value), name: q('name').value, when: q('when').value, text: q('text').value, n: q('n').value, u: q('u').value }); closeNextPop(); } catch (err) { alert(err.message); throw err; } };
  const r = (ev && ev.target && ev.target.getBoundingClientRect) ? ev.target.getBoundingClientRect() : { left: 200, bottom: 200 };
  pop.style.left = Math.max(8, Math.min(window.innerWidth - 656, r.left - 250)) + 'px';
  pop.style.top = Math.max(8, Math.min(window.innerHeight - 440, r.bottom + 8)) + 'px';
  document.addEventListener('keydown', npKey, true); setTimeout(() => document.addEventListener('mousedown', npOutside, true), 0);
  syncDest(); thenSync();
}

// Several sections run in order on one path: the last step of each section hands off to the first step of the next.
// Those hand-offs are tagged with the path they belong to, so replacing or removing that path removes them too.
const chainTag = (resId, stepId, firstTarget) => `${resId}-${stepId}>${firstTarget}`;
function purgeChain(tag) {
  const pd = project(); if (!Array.isArray(pd.resources)) throw new Error('This project has no resource list');
  pd.resources.forEach((r) => (r.steps || []).forEach((st) => {
    const out = st && st.logic && st.logic.out; if (!Array.isArray(out)) return;
    const gone = out.filter((l) => l && l._chain === tag); if (!gone.length) return;
    st.logic.out = out.filter((l) => !(l && l._chain === tag));
    if (gone.some((l) => l._chainNoAuto)) delete st.noAutoNext;
  }));
}
function sectionEnd(destRes, destStep) {
  const dr = resById(destRes); if (!dr) throw new Error('A section in the chain was not found');
  const part = dr.type === 'Zap' ? mapSectionParts(dr) : [];
  const pt = part.find((x) => x.ids.has(String(destStep)));
  if (!pt) return { res: dr, step: (dr.steps || []).find((x) => x && String(x.id) === String(destStep)) };
  const mine = (dr.steps || []).filter((x) => x && !x.isArchived && !x.hideOnMap && pt.ids.has(String(x.id)));   // the last step you can see on the map
  return { res: dr, step: mine[mine.length - 1] };
}
function buildChain(callerRes, callerStep, firstRes, firstStep, thenList) {
  const tag = chainTag(callerRes, callerStep, `${firstRes}-${firstStep}`);
  let prev = sectionEnd(firstRes, firstStep);
  thenList.forEach((d) => {
    const [r2, s2] = String(d).slice(String(d).indexOf(':') + 1).split('|');
    if (!r2 || !s2) throw new Error('A section in the chain is missing its step');
    if (!prev.step) throw new Error('A section in the chain has no steps to continue from');
    if (String(prev.res.id) === String(r2) && String(prev.step.id) === String(s2)) throw new Error('A section cannot follow itself');
    if (!prev.step.logic) prev.step.logic = { in: [], out: [] };
    if (!Array.isArray(prev.step.logic.out)) prev.step.logic.out = [];
    const l = { type: 'next', types: ['next'], rule: '', targetId: `${r2}-${s2}`, trig: { kind: 'always' }, loopLimit: '', delayValue: '', delayUnit: 'days', _launch: true, _chain: tag, _chainNoAuto: !prev.step.noAutoNext };
    syncOut(l, prev.res.id, prev.step);
    prev.step.logic.out.push(l); prev.step.noAutoNext = true;
    showSectionHere(callerRes, r2, s2);
    prev = sectionEnd(r2, s2);
  });
}
// Show the section that holds `destStep` (of process `destRes`) in the workflow the calling process is drawn in.
function showSectionHere(callerId, destRes, destStep) {
  const pd = project(); const dr = resById(destRes); if (!dr) throw new Error('The process this path goes to was not found');
  const parts = dr.type === 'Zap' ? mapSectionParts(dr) : [];
  const part = parts.find((pt) => pt.ids.has(String(destStep)));
  const wfs = pd.workflows || [];
  const holds = (w, rid) => (w.resourceIds || []).map(String).includes(String(rid));
  const stage = String((window.OL._fv && window.OL._fv.stageFilter) || '');
  const mine = wfs.filter((w) => holds(w, callerId) || Object.values((resById(callerId) || {}).sectionWf || {}).some((v) => (Array.isArray(v) ? v : [v]).map(String).includes(String(w.id))));
  const wf = mine.find((w) => stage && (String(w.id) === stage || String(w.stageId) === stage || `stage-${w.stageId}` === stage)) || mine[0];
  if (!wf) throw new Error('Could not tell which workflow this step is drawn in');
  if (!part) { if (!holds(wf, destRes)) { if (!Array.isArray(wf.resourceIds)) throw new Error('That workflow has no process list'); wf.resourceIds.push(destRes); } return; }   // a process without sections is drawn whole, so it joins the workflow
  const home = wfs.find((w) => holds(w, destRes));
  const cur = (dr.sectionWf || {})[String(part.startId)];
  const list = (Array.isArray(cur) ? cur : (cur ? [cur] : [])).map(String).filter(Boolean);
  if (!list.length && home) list.push(String(home.id));
  if (!list.includes(String(wf.id))) list.push(String(wf.id));
  dr.sectionWf = Object.assign({}, dr.sectionWf || {}, { [String(part.startId)]: list });
}
function applyNextPop(resId, stepId, o) {
  const c = ctx(resId, stepId); if (!c) throw new Error('Step not found');
  const pd = project();
  let destRes = String(resId), destStep = '';
  const name = String(o.name || '').trim();
  if (o.dest.startsWith('new:')) {
    if (!name) throw new Error('Give the new ' + o.dest.slice(4) + ' a name');
    if (o.dest === 'new:process') {
      const id = `local-${uid()}`; const sid = `s_${uid()}`;
      const nr = { id, name, type: 'Workflow', category: 'Flows', archetype: 'Multi-Level', steps: [{ id: sid, name: 'Start', logic: { in: [], out: [] } }] };
      if (!Array.isArray(pd.resources)) throw new Error('This project has no resource list to add the process to');
      pd.resources.push(nr);
      const wf = (pd.workflows || []).find((w) => (w.resourceIds || []).map(String).includes(String(resId)));
      if (wf) wf.resourceIds.push(id);
      destRes = id; destStep = '';
    } else {
      const ns = { id: `s_${uid()}`, name, logic: { in: [], out: [] } };
      if (o.dest === 'new:section') ns.mapSection = name;
      const i = (c.res.steps || []).indexOf(c.step);
      c.res.steps.splice(i + 1, 0, ns);
      destStep = ns.id;
    }
  } else if (o.dest.startsWith('sec:') || o.dest.startsWith('step:')) destStep = o.dest.slice(o.dest.indexOf(':') + 1);
  else if (o.dest.startsWith('proc:')) { destRes = o.dest.slice(5); destStep = ''; }
  else if (o.dest.startsWith('psec:') || o.dest.startsWith('pstep:')) { const [r2, s2] = o.dest.slice(o.dest.indexOf(':') + 1).split('|'); if (!r2 || !s2) throw new Error('That choice is missing its step'); destRes = r2; destStep = s2; }
  else if (o.dest === 'loop:') destStep = '__self__';
  else throw new Error('Choose where this step goes next');
  const thenList = (Array.isArray(o.then) ? o.then : []).filter(Boolean);
  thenList.forEach((d) => { if (!String(d).startsWith('psec:') && !String(d).startsWith('pstep:')) throw new Error('Each section in the order must be a section of another process'); });
  const trig = o.when === 'custom' ? { kind: 'custom', text: String(o.text || '').trim().slice(0, 120) } : { kind: o.when || 'always' };
  if (trig.kind === 'custom' && !trig.text) throw new Error('Describe the condition, or choose another');
  const nv = Math.max(0, Math.floor(Number(o.n) || 0));
  if (!c.step.logic) c.step.logic = { in: [], out: [] };
  if (!Array.isArray(c.step.logic.out)) c.step.logic.out = [];
  const dv = nv ? String(nv) : '', du = UNITS.includes(o.u) ? o.u : 'days';
  let key = o.key;
  // a path to a section or step of ANOTHER process is drawn in place: that section's steps stand under this one with a line to it,
  // and the section is added to the workflow this step is shown in (so it is drawn there even when it lives in another workflow)
  if ((o.dest.startsWith('psec:') || o.dest.startsWith('pstep:')) && String(destRes) !== String(resId) && destStep) {
    if (key) {
      const old = pathByKey(resId, c.step, key); if (!old) throw new Error('The path to replace was not found');
      if (old.src === 'out' && old.ref._launch && old.ref.targetId) purgeChain(chainTag(resId, stepId, old.ref.targetId));
      if (old.src === 'out') c.step.logic.out.splice(Number(key.slice(2)), 1); else rawRemoveJump(c.step, old.ref.id);
    }
    const l = { type: 'next', types: ['next'], rule: '', targetId: `${destRes}-${destStep}`, trig, loopLimit: '', delayValue: dv, delayUnit: du, _launch: true };
    syncOut(l, resId, c.step); c.step.logic.out.push(l); c.step.noAutoNext = true;
    showSectionHere(resId, destRes, destStep);
    if (thenList.length) buildChain(resId, stepId, destRes, destStep, thenList);
    commit(resId, stepId);
    return;
  }
  if (thenList.length) throw new Error('Running sections in order needs the first one to be a section or step of another process');
  if (!key) {
    c.step.logic.out.push({ type: 'next', types: ['next'], rule: '', targetId: null, trig, loopLimit: '', delayValue: dv, delayUnit: du });
    c.step.noAutoNext = true;
    key = `o:${c.step.logic.out.length - 1}`;
  }
  edit(resId, stepId, key, (p) => { p.ref.trig = trig; p.ref.delayValue = dv; p.ref.delayUnit = du; });   // the condition and the timing on the path
  setDest(resId, stepId, key, destRes, destStep);
}

Object.assign(window.OL = window.OL || {}, {
  fvGroupEditor: groupEditor, fvGroupSet: setGroup, fvGroupRename: renameGroup,
  fvPathsEditor: pathsEditor, fvPathSummary: pathSummary,
  fvPathAdd: addPath, fvPathRemove: removePath, fvPathTrigger: setTrigger, fvPathAsset: setAsset, fvPathSegment: setSegment,
  fvPathCustom: setCustom, fvPathAnswerField: setAnswerField, fvPathAnswerValue: setAnswerValue, fvPathWait: setWait, fvPathMove: movePath, fvStepListUnder: setListUnder, fvStepAlways: setAlways, fvPathAnchor: setAnchor, fvPathLimit: setLimit, fvPathContinue: setContinue, fvPathContinueStep: setContinueStep, fvPathDest: setDest, fvPathNewSegment: newSegmentFor,
  fvNextPop: openNextPop, fvpToggle: toggleMenu, fvpFilter: filterMenu,
  fvSegmentsManage: segmentsModal, fvSegCreate: segCreate, fvSegRename: segRename, fvSegDelete: segDelete, fvSegDescribe: segDescribe,
  fvSegmentsOf: segList, fvSegmentUsage: segUsage,
});
