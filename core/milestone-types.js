//======================= CORE / MILESTONE TYPES =======================//
// A step flagged as a milestone (step.milestone) can also be given a TYPE and, for some types, a more specific SUB-VALUE:
//   step.milestoneType = type id        (for example "event-booked")
//   step.milestoneSub  = sub-value text (for example "Referral" on a Funnel Entry, or "Offboarded - Graduated" on a Funnel Exit)
// The list of types lives in the shared organization settings (olSettings.milestoneTypes) so every project uses the same words.
// Until someone edits it, the built-in list below is used. Editing the list never changes steps: a step keeps its type id, and a
// type that was later deleted shows as "(removed type)" until it is changed.
//   type = { id, name, family, subs: [text] }
import { state, updateAndSync, esc } from './data.js';

const T = (id, name, family, subs = []) => ({ id, name, family, subs });
export const DEFAULT_MILESTONE_TYPES = [
    T('funnel-entry', 'Funnel Entry', 'Funnel', ['Direct Outreach', 'Referral', 'Meeting Booked', 'Event or Webinar', 'Web Form', 'Other']),
    T('qualified', 'Qualified', 'Funnel'),
    T('disqualified', 'Disqualified', 'Funnel'),
    T('client-conversion', 'Client Conversion', 'Funnel'),
    T('funnel-exit', 'Funnel Exit', 'Funnel', ['Not Converted', 'Opted Out', 'Offboarded - Left', 'Offboarded - Graduated', 'Offboarded - Deceased', 'Offboarded - Moved or Transferred', 'Offboarded - Other']),
    T('event-invited', 'Event Invited', 'Event'),
    T('event-booked', 'Event Booked', 'Event'),
    T('event-rescheduled', 'Event Rescheduled', 'Event'),
    T('event-reminder-sent', 'Event Reminder Sent', 'Event'),
    T('event-occurred', 'Event Occurred', 'Event'),
    T('event-canceled', 'Event Canceled', 'Event'),
    T('event-no-show', 'Event No-Show', 'Event'),
    T('task-requested', 'Task Requested', 'Task'),
    T('task-completed', 'Task Completed', 'Task'),
    T('task-overdue', 'Task Overdue', 'Task'),
    T('form-sent', 'Form Sent', 'Documents'),
    T('form-submitted', 'Form Submitted', 'Documents'),
    T('document-sent', 'Document Sent', 'Documents'),
    T('document-signed', 'Document Signed', 'Documents'),
    T('invoice-sent', 'Invoice Sent', 'Money'),
    T('payment-received', 'Payment Received', 'Money'),
    T('follow-up', 'Follow Up', 'Communication'),
    T('notification-sent', 'Notification Sent', 'Communication'),
    T('handoff', 'Handoff', 'Communication'),
    T('onboarding-complete', 'Onboarding Complete', 'Outcome'),
];
const FAMILY_COLORS = { Funnel: '#38bdf8', Event: '#a78bfa', Task: '#f59e0b', Documents: '#10b981', Money: '#22c55e', Communication: '#f472b6', Outcome: '#f43f5e' };
const FALLBACK_COLORS = ['#14b8a6', '#eab308', '#6366f1', '#ec4899', '#84cc16', '#06b6d4'];

export function milestoneTypes() {
    const own = state.master && state.master.olSettings && state.master.olSettings.milestoneTypes;
    return Array.isArray(own) && own.length ? own : DEFAULT_MILESTONE_TYPES;
}
export function milestoneTypeOf(step) {
    if (!step || !step.milestoneType) return null;
    return milestoneTypes().find((t) => t.id === step.milestoneType) || { id: step.milestoneType, name: '(removed type)', family: '', subs: [], removed: true };
}
export function milestoneFamilies() { return [...new Set(milestoneTypes().map((t) => t.family || 'Other'))]; }
export function milestoneColor(typeOrFamily) {
    const fam = typeof typeOrFamily === 'string' ? typeOrFamily : ((typeOrFamily && typeOrFamily.family) || 'Other');
    if (FAMILY_COLORS[fam]) return FAMILY_COLORS[fam];
    let h = 0; for (const c of fam) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return fam === 'Other' ? '#94a3b8' : FALLBACK_COLORS[h % FALLBACK_COLORS.length];
}
// "Funnel Entry: Referral", or just the type name.
export function milestoneTypeLabel(step) {
    const t = milestoneTypeOf(step);
    if (!t) return '';
    return step.milestoneSub ? `${t.name}: ${step.milestoneSub}` : t.name;
}

// ---- pickers ---------------------------------------------------------------------------------------------------------------
// Options for the type select, grouped by family. `onchange` is code run with `this` as the select.
export function milestoneTypeOptionsHtml(step) {
    const cur = step && step.milestoneType;
    const types = milestoneTypes();
    const fams = milestoneFamilies();
    const known = types.some((t) => t.id === cur);
    return `<option value="">No type</option>${!known && cur ? `<option value="${esc(cur)}" selected>(removed type)</option>` : ''}` +
        fams.map((f) => `<optgroup label="${esc(f)}">${types.filter((t) => (t.family || 'Other') === f).map((t) => `<option value="${esc(t.id)}" ${t.id === cur ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>`).join('');
}
export function milestoneSubOptionsHtml(step) {
    const t = milestoneTypeOf(step);
    if (!t || !t.subs || !t.subs.length) return '';
    const cur = step.milestoneSub || '';
    return `<option value="">${esc(t.name)} detail...</option>${t.subs.map((s) => `<option value="${esc(s)}" ${s === cur ? 'selected' : ''}>${esc(s)}</option>`).join('')}${cur && !t.subs.includes(cur) ? `<option value="${esc(cur)}" selected>${esc(cur)}</option>` : ''}`;
}
// Small colored tag shown next to a milestone's name.
export function milestoneTagHtml(step) {
    const t = milestoneTypeOf(step);
    if (!t) return '';
    const c = milestoneColor(t);
    return `<span title="${esc(milestoneTypeLabel(step))}" style="display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:700;border:1px solid ${c};color:${c};white-space:nowrap;">${esc(milestoneTypeLabel(step))}</span>`;
}

// ---- manager ---------------------------------------------------------------------------------------------------------------
const INPUT = 'width:100%;box-sizing:border-box;background:transparent;border:1px solid var(--panel-border);border-radius:6px;padding:6px 8px;color:var(--text-main);font:inherit;font-size:12px;';
let draft = null;
function slug(name, taken) {
    const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'type';
    let id = base, n = 2; while (taken.has(id)) id = `${base}-${n++}`;
    return id;
}
function usage() {
    const counts = {};
    ((window.OL.getCurrentProjectData() || {}).resources || []).forEach((r) => (r.steps || []).forEach((s) => { if (s && s.milestone && s.milestoneType) counts[s.milestoneType] = (counts[s.milestoneType] || 0) + 1; }));
    return counts;
}
function managerBody() {
    const used = usage();
    const fams = [...new Set(draft.map((t) => t.family || 'Other'))];
    return `<p class="tiny muted" style="margin-top:0;">These types are shared by every project. Change a name and steps keep their type. A type's details (one per line) appear as a second choice when it is picked, for example where a Funnel Entry came from.</p>
      <datalist id="mt-fams">${fams.map((f) => `<option value="${esc(f)}">`).join('')}</datalist>
      <div style="display:grid;grid-template-columns:minmax(150px,1.2fr) minmax(110px,.8fr) minmax(200px,2fr) 70px 32px;gap:8px;align-items:start;font-size:11px;font-weight:700;color:var(--text-muted);padding:0 2px 4px;"><span>Type</span><span>Family</span><span>Details (one per line)</span><span>In use</span><span></span></div>
      ${draft.map((t, i) => `<div style="display:grid;grid-template-columns:minmax(150px,1.2fr) minmax(110px,.8fr) minmax(200px,2fr) 70px 32px;gap:8px;align-items:start;margin-bottom:6px;">
        <input style="${INPUT}" value="${esc(t.name)}" onchange="OL.mtEdit(${i},'name',this.value)">
        <input style="${INPUT}" list="mt-fams" value="${esc(t.family || '')}" onchange="OL.mtEdit(${i},'family',this.value)">
        <textarea rows="${Math.max(1, (t.subs || []).length)}" style="${INPUT}resize:vertical;" onchange="OL.mtEdit(${i},'subs',this.value)">${esc((t.subs || []).join('\n'))}</textarea>
        <span class="tiny muted" style="padding-top:7px;">${used[t.id] ? `${used[t.id]} step${used[t.id] === 1 ? '' : 's'}` : ''}</span>
        <button type="button" class="btn small soft" style="color:#ef4444;padding:5px;" title="Delete type" onclick="OL.mtDelete(${i})"><i data-lucide="trash-2" style="width:13px;height:13px;pointer-events:none;"></i></button>
      </div>`).join('')}
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
        <button type="button" class="btn small soft" onclick="OL.mtAdd()">Add a type</button>
        <button type="button" class="btn small soft" onclick="OL.mtReset()">Reset to the built-in list</button>
        <span style="flex:1"></span>
        <button type="button" class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        <button type="button" class="btn small primary" onclick="OL.mtSave()">Save types</button>
      </div>`;
}
function draw() { const h = document.getElementById('mt-body'); if (h) { h.innerHTML = managerBody(); if (window.lucide) window.lucide.createIcons(); } }
export function openMilestoneTypeManager() {
    draft = JSON.parse(JSON.stringify(milestoneTypes()));
    window.openModal(`<div class="modal-head"><div class="modal-title-text">Milestone types</div></div><div class="modal-body" style="width:100%;box-sizing:border-box;"><div id="mt-body"></div></div>`);
    draw();
}
function mtEdit(i, field, value) {
    const t = draft[i]; if (!t) throw new Error('That type no longer exists.');
    if (field === 'subs') t.subs = String(value).split('\n').map((x) => x.trim()).filter(Boolean);
    else if (field === 'name') { const v = String(value).trim(); if (!v) throw new Error('A type needs a name.'); t.name = v; }
    else t.family = String(value).trim();
    draw();
}
function mtAdd() { draft.push({ id: slug('new type', new Set(draft.map((t) => t.id))), name: 'New type', family: 'Other', subs: [] }); draw(); }
function mtDelete(i) {
    const t = draft[i]; if (!t) return;
    const n = usage()[t.id] || 0;
    if (!window.confirm(n ? `"${t.name}" is on ${n} step${n === 1 ? '' : 's'} in this project. They will show "(removed type)" until changed. Delete it?` : `Delete "${t.name}"?`)) return;
    draft.splice(i, 1); draw();
}
function mtReset() { if (window.confirm('Replace the list with the built-in types? Steps keep their type ids.')) { draft = JSON.parse(JSON.stringify(DEFAULT_MILESTONE_TYPES)); draw(); } }
function mtSave() {
    if (!state.masterHasOlSettings) throw new Error('The shared settings column is not available yet, so the milestone types cannot be saved.');
    if (!draft.length) throw new Error('Keep at least one type.');
    const names = new Set();
    draft.forEach((t) => { const k = t.name.toLowerCase(); if (names.has(k)) throw new Error(`Two types are named "${t.name}".`); names.add(k); });
    const next = JSON.parse(JSON.stringify(draft)).map((t) => ({ ...t, family: t.family || 'Other' }));
    updateAndSync(() => { state.master.olSettings = { ...(state.master.olSettings || {}), milestoneTypes: next }; });
    window.OL.closeModal();
    if (typeof window.OL.renderVisualizer === 'function' && (window.location.hash || '').includes('visualizer')) window.OL.renderVisualizer();
}

window.OL = window.OL || {};
Object.assign(window.OL, { milestoneTypes, milestoneTypeOf, milestoneTypeLabel, milestoneColor, milestoneFamilies, milestoneTypeOptionsHtml, milestoneSubOptionsHtml, milestoneTagHtml, openMilestoneTypeManager, mtEdit, mtAdd, mtDelete, mtReset, mtSave });
