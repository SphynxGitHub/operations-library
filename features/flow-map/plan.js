// ================================================================================================
// FILE: features/flow-map/plan.js
//
// WHAT IT DOES:   Plan mode for the new flow map. You type a process as an indented outline, live with a client, and the
//                 plan is shown as cards: in order (Flow), by owner (Who does what) or by day (When). A saved plan is a
//                 draft resource of type "Planned process" that is added to a workflow from the resource picker like any other.
//
//   One step per line.   Indent two spaces to nest.   A line starting with ? is a decision; the lines under it are its
//                        branches (for example Yes and No), and the steps inside each branch are indented again.
//   @Name  who does it   (@Name With Spaces@ when the name has spaces)
//   #Name  a resource it uses (#Name With Spaces#). One that is not in the project is listed as still to build.
//   /App/  the application it happens in (/Wealthbox/); the words stay in the step name
//   *tag*  a data tag it collects or uses
//   +2d+   a time AFTER the step before it. Units m, h, d, w; add them up: +1w 2d+, +1d 4h+, +90m+. The words stay in the
//          step name, like #...# and @...@. Without the closing + it still works but is left out of the name (+2d).
//   -3d-   a time BEFORE a milestone (-3d-, -1w 2d-, -2h-); needs a !milestone! to count from
//   Steps indented under a step run side by side, on one row. Start one with & to stack it below the step above it
//          (a new column begins at the next step with no &). The top level and decision branches always go down in order.
//   !Name! first on a line, a milestone marker (add +2w+ to place it). Anywhere else on a line it ties that step's time
//          to that milestone and stays in the name: "Send reminder -3d- before !Intro call!" is 3 days before it,
//          "Follow up +2d+ after !Intro call!" is 2 days after.
//
// WHERE THE DATA GOES:  a resource { type: 'Planned process', isDraft: true, planText, planConfirmed, steps: [...] } in the
//                 project's resources. The steps are ordinary steps, so the map and the list read them like any other.
//
// This file: parsePlan() and buildSteps() are pure (no page, no database); the rest is the screen.
// ================================================================================================

const UMIN = { m: 1, h: 60, d: 1440, w: 10080 };
const UNAME = { m: 'min', h: 'h', d: 'd', w: 'wk' };
const unitKey = (u) => { u = (u || 'd').toLowerCase(); if (/^(m|mins?|minutes?)$/.test(u)) return 'm'; if (/^(h|hrs?|hours?)$/.test(u)) return 'h'; if (/^(d|days?)$/.test(u)) return 'd'; if (/^(w|wks?|weeks?)$/.test(u)) return 'w'; return ''; };
// "1w+2d", "1w-2d" or "90m" (signs and spaces between the parts are separators). Returns { min, unit, text } or null when any part is not understood.
// unit is the smallest one used (weeks count as days), so a wait can be saved on a link as one number.
function parseSpan(text) {
  const str = String(text).trim(); if (!str) return null;
  const rx = /(\d+)\s*([a-z]*)/gi; let min = 0, rank = 2, used = 0, m; const shown = [];
  while ((m = rx.exec(str))) {
    const u = unitKey(m[2]); if (!u) return null;
    min += Number(m[1]) * UMIN[u]; used += m[0].length; rank = Math.min(rank, u === 'm' ? 0 : u === 'h' ? 1 : 2); shown.push(m[1] + ' ' + UNAME[u]);
  }
  // nothing but numbers, units and joiners (+ - , and) may be left over
  if (!shown.length || str.replace(rx, '').replace(/[\s+\-,]|and/gi, '')) return null;
  return { min, unit: ['minutes', 'hours', 'days'][rank], text: shown.join(' ') };
}
// The steps indented under an ordinary step, as columns side by side. A step marked & stacks below the one above it.
import { indentKey } from './substeps.js';
export function columnsOf(kids) { const cols = []; kids.forEach((k) => { if (k.amp && cols.length) cols[cols.length - 1].push(k); else cols.push([k]); }); return cols; }
export function dayLabel(at) {
  const d = Math.floor(at / 1440), rem = Math.round(at - d * 1440), h = Math.floor(rem / 60), m = rem % 60;
  return 'Day ' + d + (rem ? ' ' + (h ? h + 'h' : '') + (m ? m + 'm' : '') : '');
}
const rand = () => Math.random().toString(36).slice(2, 10);

export const PLAN_TYPE = 'Planned process';

export function emptyPlan() {
  return { text: '', name: '', draftId: '', confirmed: {}, view: 'lanes', msg: null, openAsk: '', deleteAsk: '', clearAsk: false, people: [], tags: [], resources: [], apps: [], milestones: [], cursor: null, compareOf: '', compare: false };
}

// ---- parsing -------------------------------------------------------------------------------------------------------------
// known: { lowercased resource name: real name } for the resources already in the project.
export function parsePlan(text, confirmed = {}, known = {}) {
  const rows = [], problems = [], stack = [];
  let prevDepth = -1;
  String(text || '').split('\n').forEach((line, li) => {
    if (!line.trim()) return;
    const lead = line.match(/^[ \t]*/)[0].replace(/\t/g, '  ').length;
    let depth = Math.floor(lead / 2), clamped = false;
    if (depth > prevDepth + 1) { depth = prevDepth + 1; clamped = true; }
    prevDepth = depth;
    let body = line.trim(), q = false;
    let amp = false;
    if (body[0] === '&') { amp = true; body = body.slice(1).trim(); }   // & = stacked below the step above it, instead of beside it
    if (body[0] === '?') { q = true; body = body.slice(1).trim(); }
    // Text wrapped in #...#, @...@ or *...* stays in the step name and is also recorded.
    const closed = [], closedWho = [], tagged = [], texts = [];
    const hold = (inner) => { texts.push(inner.trim()); return '\u0001' + (texts.length - 1) + '\u0001'; };
    body = body.replace(/(^|\s)#([^#]*[^#\s][^#]*)#(?=\s|$)/g, (all, l, inner) => { closed.push(inner.trim()); return l + hold(inner); });
    body = body.replace(/(^|\s)@([^@]*[^@\s][^@]*)@(?=\s|$)/g, (all, l, inner) => { closedWho.push(inner.trim()); return l + hold(inner); }).replace(/\s+/g, ' ');
    const apps = [];   // /Wealthbox/ the application it happens in; the words stay in the step name
    body = body.replace(/(^|\s)\/([^/]*[^/\s][^/]*)\/(?=\s|$)/g, (all, l, inner) => { apps.push(inner.trim()); return l + hold(inner); });
    body = body.replace(/\*([^*]*[^*\s][^*]*)\*/g, (all, inner) => { tagged.push(inner.trim()); return hold(inner); }).replace(/\s+/g, ' ').trim();
    const restore = (str) => str.replace(/\u0001(\d+)\u0001/g, (all, i) => texts[Number(i)]);
    // +2 days+ (after) and -3 days- (before) wrap a time and keep the words in the step name
    const plusW = [], negW = [], timeIdx = new Set();
    body = body.replace(/(^|\s)\+(\d.*?)\+(?=\s|$)/g, (all, l, inner) => { plusW.push(inner.trim()); const h = hold(inner); timeIdx.add(texts.length - 1); return l + h; });
    body = body.replace(/(^|\s)-(\d.*?)-(?=\s|$)/g, (all, l, inner) => { negW.push(inner.trim()); const h = hold(inner); timeIdx.add(texts.length - 1); return l + h; }).replace(/\s+/g, ' ');
    // !Name! first on the line is a milestone marker; !Name! later on the line ties this step's time to that milestone.
    let ms = false;
    const refs = [], negs = [], refIdx = new Set();
    const msMatch = body.match(/^!([^!]*[^!\s][^!]*)!(?=\s|$)/);
    let msName = '';
    if (msMatch) { ms = true; msName = msMatch[1].trim(); body = hold(msMatch[1]) + body.slice(msMatch[0].length); }
    body = body.replace(/(^|\s)!([^!]*[^!\s][^!]*)!(?=\s|$)/g, (all, l, inner) => { refs.push(inner.trim()); const h = hold(inner); refIdx.add(texts.length - 1); return l + h; });
    body = body.replace(/\s+/g, ' ').trim();
    const parts = body.split(/\s(?=[@#+][^\s])/);
    let name = parts[0], rest = parts.slice(1);
    if (/^[@#+][^\s]/.test(name)) { rest = parts; name = ''; }
    if (ms) name = name.replace(/\u0001(\d+)\u0001/g, (m, i) => (timeIdx.has(Number(i)) ? '' : m)).replace(/\s+/g, ' ').trim();
    if (ms) name = msName;   // a milestone is called just what is between its !...!
    name = restore(name); rest = rest.map((x) => restore(x.replace(/\u0001(\d+)\u0001/g, (m, i) => (refIdx.has(Number(i)) ? '' : m)).trim()));
    const row = { line: li, depth, q, ms, amp, par: false, name: name.trim(), who: '', app: '', delay: null, delayText: '', delayMin: null, delayUnit: 'days', dir: '', ref: '', refName: '', resList: [], tags: tagged, needed: false, bad: [], clamped };
    const plus = [];
    closed.forEach((c) => row.resList.push({ t: c }));
    apps.forEach((a) => { if (row.app) row.bad.push('more than one application'); else row.app = a; });
    closedWho.forEach((w) => { if (row.who) row.bad.push('more than one person'); else row.who = w; });
    rest.forEach((x) => {
      const t = x.slice(1).trim();
      if (x[0] === '@') { if (row.who) row.bad.push('more than one person'); else row.who = t; }
      else if (x[0] === '#') row.resList.push({ t });
      else plus.push(t);
    });
    // the time: +... counts after (the step before, or the milestone named on the line); -...- counts before the milestone
    const spans = [];
    plusW.forEach((t) => plus.push(t));
    negW.forEach((t) => negs.push(t));
    plus.forEach((t) => { const sp = parseSpan(t); if (sp) spans.push({ ...sp, sign: 1 }); else row.bad.push('the time "+' + t + '+" (use +2d+, +1w+, +3h+, +30m+, or add them: +1w 2d+)'); });
    negs.forEach((t) => { const sp = parseSpan(t); if (sp) spans.push({ ...sp, sign: -1 }); else row.bad.push('the time "-' + t + '-" (use -2d-, -1w-, -3h-)'); });
    if (refs.length > 1) row.bad.push('more than one milestone');
    if (refs.length) { row.refName = refs[0]; row.ref = refs[0].toLowerCase(); }
    if (spans.length) {
      const before = spans.some((x) => x.sign < 0), after = spans.some((x) => x.sign > 0);
      if (before && after) row.bad.push('a time both before and after (use one: +2d+ or -2d-)');
      else {
        const tot = spans.reduce((n, x) => n + x.min, 0), rank = (u) => ['minutes', 'hours', 'days'].indexOf(u);
        row.delayMin = tot; row.delayUnit = spans.reduce((u, x) => (rank(x.unit) < rank(u) ? x.unit : u), 'days');
        row.dir = before ? 'before' : 'after';
        row.delayText = spans.map((x) => x.text).join(' ');
        if (!before && !row.ref) row.delay = tot / 1440;
      }
    }
    if (row.ref && !row.dir) row.dir = 'at';
    row.resList = row.resList.filter((x) => x.t).map((x) => { const k = known[x.t.toLowerCase()]; return k ? { t: k, needed: false } : { t: x.t, needed: true }; });
    row.needed = row.resList.some((x) => x.needed);
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    row.parent = stack.length ? stack[stack.length - 1] : null;
    row.kids = [];
    if (row.parent) row.parent.kids.push(row);
    row.branch = !!(row.parent && row.parent.q);
    row.key = row.name.toLowerCase();
    row.ok = !!confirmed[row.key];
    stack.push(row);
    rows.push(row);
  });
  rows.forEach((r, i) => { r.n = i + 1; });
  // "?Contact found" with no branches of its own, followed by an & step, is a condition for that column: the steps stacked under it
  // only happen when it is true. It is a label, not a decision of its own.
  rows.forEach((r) => {
    if (!r.q || r.kids.length || !r.parent || r.parent.q || r.parent.branch) return;
    const sibs = r.parent.kids, nx = sibs[sibs.indexOf(r) + 1];
    if (nx && nx.amp) { r.cond = true; r.q = false; r.branch = true; }
  });
  // Indented steps under an ordinary step sit side by side on one row; one marked & stacks below the step above it.
  rows.forEach((r) => { r.sub = !!(r.parent && !r.parent.q && !r.parent.branch); r.par = r.sub && !r.amp && r.parent.kids.indexOf(r) > 0; });
  // milestones: tie a step to the only milestone when none is named; a name that is not a milestone is a problem
  const msRows = rows.filter((r) => r.ms), msKey = new Set(msRows.map((r) => r.key));
  rows.forEach((r) => {
    if (r.ref && !msKey.has(r.ref)) { r.bad.push('the milestone "!' + r.refName + '!" (add a line that starts with !' + r.refName + '!)'); r.ref = ''; r.dir = r.dir === 'at' ? '' : r.dir; if (r.dir === 'after') r.delay = r.delayMin / 1440; }
    if (!r.ref && r.dir === 'before') {
      if (msRows.length === 1 && msRows[0] !== r) { r.ref = msRows[0].key; r.refName = msRows[0].name; }
      else { r.bad.push('the time "-' + r.delayText + '-" (it needs a !milestone! to count from)'); r.dir = ''; r.delayMin = null; r.delayText = ''; }
    }
  });
  // running time in minutes: a step starts after the one before it, or at the milestone it is tied to
  const msAt = {};
  const kidsEnd = (r, at) => (r.q || r.branch ? walk(r.kids, at) : Math.max(at, ...columnsOf(r.kids).map((col) => walk(col, at))));
  const walk = (list, start) => {
    let t = start;
    list.forEach((r) => {
      const off = r.delayMin || 0;
      const at = r.ref && msAt[r.ref] != null ? msAt[r.ref] + (r.dir === 'before' ? -off : r.dir === 'at' ? 0 : off) : t + (r.dir === 'before' ? 0 : off);
      r.at = at;
      const end = r.q ? Math.max(at, ...r.kids.map((k) => walk([k], at))) : r.kids.length ? kidsEnd(r, at) : at;
      t = r.ref ? Math.max(t, end) : end;   // a step tied to a milestone never pulls the running time back, so a milestone does not drift
    });
    return t;
  };
  for (let pass = 0; pass <= msRows.length + 1; pass++) {
    walk(rows.filter((r) => !r.parent), 0);
    let moved = false;
    msRows.forEach((m) => { if (msAt[m.key] !== m.at) { msAt[m.key] = m.at; moved = true; } });
    if (!moved) break;
  }
  rows.forEach((r) => { r.day = Math.floor(r.at / 1440); r.dayText = dayLabel(r.at); });
  rows.forEach((r) => {
    const label = '"' + (r.name || 'Line ' + (r.line + 1)) + '"';
    if (!r.name) problems.push({ t: 'Line ' + (r.line + 1) + ' has no step name', kind: 'name', row: r });
    if (r.amp && !r.sub) problems.push({ t: label + ' starts with &, which only applies to steps indented under another step', kind: 'indent', row: r });
    if (r.clamped) problems.push({ t: label + ' is indented too far, so it is placed one level in', kind: 'indent', row: r });
    r.bad.forEach((b) => problems.push({ t: label + ' has ' + b + ' that was not understood', kind: 'detail', row: r }));
    if (r.q && r.kids.length < 2) problems.push({ t: label + ' is a decision with ' + (r.kids.length ? 'one branch' : 'no branches'), kind: 'branches', row: r });
    if (r.branch && !r.cond && !r.kids.length) problems.push({ t: 'Branch ' + label + ' has no steps yet', kind: 'next', row: r });
    if (!r.q && !r.branch && !r.ms && !r.who) problems.push({ t: label + ' has no owner', kind: 'owner', row: r });
    if (!r.q && !r.branch && !r.ms && !r.ok) problems.push({ t: label + ' is not confirmed yet', kind: 'confirm', row: r });
  });
  return { rows, problems, needed: rows.filter((r) => r.needed) };
}

// ---- turning a plan into steps --------------------------------------------------------------------------------------------
// Returns real steps with their links written out. A decision links to the first step of each branch, with the branch name
// ("Yes", "No") as the condition. What follows a decision joins after every branch.
export function buildSteps(parsed, resId, makeId = rand) {
  const steps = [];
  const mk = (r) => {
    const s = {
      id: `ps-${makeId()}`, name: r.q && r.name && !/\?$/.test(r.name) ? `${r.name}?` : (r.name || `Line ${r.line + 1}`),
      appName: r.app || '', draft: true, kind: r.q ? 'decision' : 'step',
      assignees: r.who ? [{ id: `plan-${r.who.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: r.who, type: 'role' }] : [],
      logic: { in: [], out: [] }, links: [],
      datapoints: r.tags.map((t) => ({ name: t })),
      planConfirmed: !!r.ok, planDelayDays: r.delay, planDay: r.day, planMilestone: !!r.ms, planResources: r.resList.map((x) => ({ name: x.t, needed: !!x.needed })),
    };
    steps.push(s);
    return s;
  };
  const link = (from, to, rule, row) => {
    const l = { targetId: `${resId}-${to.id}`, type: rule ? 'condition' : 'next', types: [rule ? 'condition' : 'next'], rule: rule || '' };
    // the wait before a step sits on the link into it; a time tied to a milestone is saved as "N before/after <milestone>"
    const per = { minutes: 1, hours: 60, days: 1440 }[row.delayUnit] || 1440, n = row.delayMin ? row.delayMin / per : 0;
    if (n > 0) { l.delayValue = String(n); l.delayUnit = row.delayUnit; }
    if (row.ref) { l.delayAnchor = row.dir === 'before' ? 'before' : 'after'; l.delayAnchorName = row.refName; }
    from.logic.out.push(l);
  };
  // build(rows, prev): prev is the list of { step, rule } that should lead into the first step here.
  const build = (list, prev) => {
    let tails = prev;
    list.forEach((r) => {
      const s = mk(r);
      tails.forEach((t) => link(t.step, s, t.rule, r));
      if (r.q) {
        const ends = [];
        r.kids.forEach((b) => {
          const inner = build(b.kids, [{ step: s, rule: b.name || 'Branch' }]);
          if (inner.length) inner.forEach((e) => ends.push(e)); else ends.push({ step: s, rule: b.name || 'Branch', empty: true });
        });
        tails = ends.filter((e) => !e.empty).length ? ends.filter((e) => !e.empty).map((e) => ({ step: e.step, rule: '' })) : [{ step: s, rule: '' }];
      } else if (!r.kids.length) {
        tails = [{ step: s, rule: '' }];
      } else if (r.branch) {
        tails = build(r.kids, [{ step: s, rule: '' }]);
      } else {
        // side by side: every column leads in from this step, and all of them lead on
        tails = columnsOf(r.kids).flatMap((col) => { const h = col[0].cond ? col[0] : null; return build(h ? col.slice(1) : col, [{ step: s, rule: h ? h.name : '' }]); });
      }
    });
    return tails;
  };
  build(parsed.rows.filter((r) => !r.parent), []);
  // the steps are in drawing order; links are all explicit, so no next step is implied after the last one
  steps.forEach((s) => { s.noAutoNext = true; });
  return steps;
}

// ---- saved drafts ----------------------------------------------------------------------------------------------------------
export function knownResources(d, exceptId) {
  const k = {};
  (d.resources || []).forEach((r) => { if (r && r.name && !r.isArchived && String(r.id) !== String(exceptId)) k[String(r.name).toLowerCase()] = r.name; });
  return k;
}

export function draftsOf(d) { return (d.resources || []).filter((r) => r && r.source === 'plan' && r.type === PLAN_TYPE); }
export function placedCount(d, resId) { return (d.workflows || []).filter((w) => (w.resourceIds || []).some((id) => String(id) === String(resId))).length; }

// Writes the typed plan to a draft resource: updates the open draft, or makes a new one (also for "save as a copy").
// Throws with a plain message on any problem, and puts everything back if the save fails.
export async function saveDraft(d, plan, { asNew, save }) {
  const name = String(plan.name || '').trim();
  if (!name) throw new Error('Not saved. Give the draft a name first.');
  const parsed0 = parsePlan(plan.text, plan.confirmed, {});
  if (!parsed0.rows.length) throw new Error('Not saved. Type at least one step first.');
  const list = d.resources = d.resources || [];
  const open = !asNew && plan.draftId ? list.find((r) => String(r.id) === String(plan.draftId)) : null;
  if (!asNew && plan.draftId && !open) throw new Error('Not saved. The draft that was open no longer exists. Use "Save as a copy" to keep this one.');
  if (list.some((r) => r && !r.isArchived && String(r.name || '').trim().toLowerCase() === name.toLowerCase() && (!open || String(r.id) !== String(open.id)))) throw new Error('Not saved. Another resource or draft already has that name.');
  const id = open ? open.id : `plan-${rand()}`;
  const parsed = parsePlan(plan.text, plan.confirmed, knownResources(d, id));
  const steps = buildSteps(parsed, id);
  const before = open ? JSON.parse(JSON.stringify(open)) : null;
  if (open) {
    Object.assign(open, { name, planText: plan.text, planConfirmed: { ...plan.confirmed }, steps });
  } else {
    list.push({ id, type: PLAN_TYPE, archetype: 'Multi-Step', name, source: 'plan', isDraft: true, status: 'Pending', isExpanded: true, visible: true,
      planText: plan.text, planConfirmed: { ...plan.confirmed }, steps, createdDate: new Date().toISOString(), ...(plan.compareOf ? { draftOf: String(plan.compareOf) } : {}) });
  }
  try { await save(); } catch (e) {
    if (before) { const cur = list.find((r) => String(r.id) === String(id)); if (cur) { Object.keys(cur).forEach((k) => delete cur[k]); Object.assign(cur, before); } }
    else { const at = list.findIndex((r) => String(r.id) === String(id)); if (at >= 0) list.splice(at, 1); }   // in place: the app's resources list is the same array as localResources, so a new array would not stick
    throw e;
  }
  return { id, name, updated: !!open };
}

export async function deleteDraft(d, id, save) {
  const list = d.resources || [];
  const r = list.find((x) => String(x.id) === String(id));
  if (!r || r.source !== 'plan') throw new Error('Not deleted. That draft was not found.');
  const n = placedCount(d, id);
  if (n) throw new Error(`Not deleted. "${r.name}" is on the map in ${n} ${n === 1 ? 'place' : 'places'}. Remove it from the map first.`);
  // Take it out of the SAME array (in place). The project's resources list is a link to localResources, which is what gets saved;
  // putting a new array on d.resources left the draft in localResources, so it came back and the delete was never saved.
  const at = list.indexOf(r);
  list.splice(at, 1);
  try { await save(); } catch (e) { list.splice(at, 0, r); throw e; }
  return r.name;
}

// ---- a draft version of an existing process ---------------------------------------------------------------------------------
// The steps of a process written out as plan text, one line per step in the order they run, with @who and /app/. Branches and
// loops are written as plain steps in order (the plan text has no way to say where a Zap's paths join), so the draft is a
// starting point to edit, and the current process is left exactly as it was.
const plainName = (n) => String(n || '').replace(/[@#*!\/+]/g, ' ').replace(/^[\s?&-]+/, '').replace(/\s+/g, ' ').trim();
export function outlineFromSteps(steps) {
  const list = (steps || []).filter((x) => x && !x.isArchived);
  if (!list.length) throw new Error('That process has no steps to draft from.');
  return list.map((st) => {
    const name = plainName(st.name || st.title) || 'Step';
    const who = (st.assignees || []).map((a) => a && a.name).filter(Boolean)[0];
    const app = plainName(st.appName);
    return `${name}${who ? ` @${plainName(who)}@` : ''}${app ? ` /${app}/` : ''}`;
  }).join('\n');
}
// Makes the draft (saved at once, linked to the original by draftOf) and returns what the screen needs to open it.
export async function startDraftFrom(d, src, save) {
  if (!src) throw new Error('That process could not be found, so no draft was made.');
  if (src.isDraft) throw new Error('That is already a draft. Open it from Saved drafts.');
  const text = outlineFromSteps(src.steps);
  const taken = new Set((d.resources || []).filter((r) => r && !r.isArchived).map((r) => String(r.name || '').trim().toLowerCase()));
  const base = `${src.name || 'Process'} (draft)`;
  let name = base, n = 2;
  while (taken.has(name.toLowerCase())) name = `${base} ${n++}`;
  const plan = { name, text, confirmed: {}, draftId: '', compareOf: String(src.id) };
  const r = await saveDraft(d, plan, { asNew: true, save });
  return { id: r.id, name: r.name, text, compareOf: String(src.id) };
}

// ---- the screen ------------------------------------------------------------------------------------------------------------
const EXAMPLE = 'Send intake form @Jen #Client intake form\nAdvisor reviews responses @Advisor +2d\n? Needs a second meeting\n  Yes\n    Book follow-up @Jen +1d\n  No\n    Send summary email @Advisor #Summary email\nClose out the file @Jen *File closed date*';

export function createPlanUI(deps) {
  const { esc, ICON, BTN, CHIP, project, save, redraw, getPlan } = deps;
  const appsOf = deps.apps || (() => []), peopleOf = deps.people || (() => []), tagsOfApp = deps.tags || (() => []);
  const FIELD = 'width:100%;box-sizing:border-box;background:transparent;border:1px solid var(--line);border-radius:8px;padding:8px 10px;color:var(--text-main);font:inherit;font-size:13px;';
  const parsedNow = () => { const p = getPlan(); const d = project(); return parsePlan(p.text, p.confirmed, knownResources(d, p.draftId)); };

  function card(r) {
    const bg = r.ms ? 'rgba(99,102,241,0.12)' : r.q ? 'rgba(245,184,0,0.14)' : r.branch ? 'rgba(127,127,127,0.10)' : 'rgba(127,127,127,0.05)';
    const border = r.ok || r.q || r.branch || r.ms ? '1px solid var(--line)' : '1px dashed var(--line)';
    return `<div style="margin-left:${r.depth * 22}px;margin-top:6px;padding:8px 10px;border-radius:8px;border:${border};background:${bg};">
      <div style="display:flex;align-items:flex-start;gap:8px;font-size:13px;font-weight:700;">
        <div style="display:flex;flex-direction:column;align-items:center;gap:4px;min-width:18px;">
          <span style="opacity:.6;font-size:11px;">${r.n}</span>
          ${!r.q && !r.branch && !r.ms && r.name ? `<button type="button" data-fm2="plan-confirm" data-key="${esc(r.key)}" aria-pressed="${r.ok}" aria-label="${r.ok ? 'Confirmed' : 'Not confirmed'}" title="${r.ok ? 'Confirmed (click to undo)' : 'Not confirmed (click to confirm)'}" style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border-radius:6px;border:1px solid var(--line);background:transparent;cursor:pointer;color:inherit;opacity:.7;${r.ok ? 'background:rgba(56,189,248,0.16);border-color:var(--accent);color:var(--accent);opacity:1;' : ''}">${ICON(r.ok ? 'square-check' : 'square', 14)}</button>` : ''}
        </div>
        <span style="min-width:0;flex:1;overflow-wrap:break-word;word-break:normal;">${r.q ? '? ' : ''}${r.ms ? ICON('flag', 12) + ' ' : ''}${esc(r.name || '(no name yet)')}${r.cond ? ' (condition)' : r.branch ? ' (branch)' : ''}</span>
      </div>
      <div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;">
        ${r.who ? `<span style="${CHIP}">${ICON('user', 10)} ${esc(r.who)}</span>` : ''}
        ${r.app ? `<span style="${CHIP}">${ICON('app-window', 10)} ${esc(r.app)}</span>` : ''}
        ${r.delayMin && !r.ref && r.dir === 'after' ? `<span style="${CHIP}">after ${esc(r.delayText)}</span>` : ''}
        ${r.ref ? `<span style="${CHIP}background:#e8f0ff;color:#1a3f8f;">${ICON('flag', 10)} ${r.delayMin ? esc(r.delayText) + ' ' + (r.dir === 'before' ? 'before' : 'after') : 'at'} ${esc(r.refName)}</span>` : ''}
        <span style="${CHIP}">${esc(r.dayText)}</span>
        ${r.resList.map((x) => `<span style="${CHIP}${x.needed ? 'background:#ffe39a;color:#3d2700;' : ''}">${x.needed ? 'Needed: ' : ''}${esc(x.t)}</span>`).join('')}
        ${r.tags.map((t) => `<span style="${CHIP}background:#fff7d6;color:#6b4000;">${esc(t)}</span>`).join('')}
      </div></div>`;
  }

  function previewHtml() {
    const p = getPlan(); const parsed = parsedNow(); const rows = parsed.rows;
    if (!rows.length) return `<div style="padding:18px;font-size:12px;opacity:.75;">Nothing typed yet. Type a step on each line, or use "Fill in an example".</div>`;
    let body = '';
    if (p.view === 'steps') {
      // the plan as a flow: each step under the one before it, a decision splitting into its branches side by side
      const stem = '<div style="width:2px;height:14px;background:var(--line);"></div>';
      const one = (r) => `<div style="display:flex;flex-direction:column;align-items:center;"><div style="width:250px;">${card({ ...r, depth: 0 })}</div>${r.q ? `${stem}<div style="display:flex;gap:18px;align-items:flex-start;">${r.kids.map((k) => `<div style="display:flex;flex-direction:column;align-items:center;"><div style="width:250px;box-sizing:border-box;padding:5px 8px;border-radius:6px;background:#fdf0d5;color:#5c3b00;font-size:12px;font-weight:700;text-align:center;overflow-wrap:anywhere;">${esc(k.name || '(no name yet)')}</div>${k.kids.length ? stem + seq(k.kids) : ''}</div>`).join('')}</div>` : r.kids.length ? `<div style="display:flex;flex-direction:column;align-items:flex-start;margin-left:56px;padding-left:12px;border-left:2px solid var(--line);margin-top:6px;">${cols(r.kids)}</div>` : ''}</div>`;
      const seq = (list) => `<div style="display:flex;flex-direction:column;align-items:center;">${list.filter((r) => !r.branch).map((r, i) => `${i ? stem : ''}${one(r)}`).join('')}</div>`;
      // steps indented under a step sit side by side; one marked & stacks below the step above it
      const cols = (kids) => `<div style="display:flex;gap:18px;align-items:flex-start;">${columnsOf(kids).map((col) => `<div style="display:flex;flex-direction:column;align-items:center;">${col.map((r, i) => r.cond ? `<div style="width:250px;box-sizing:border-box;padding:5px 8px;border-radius:6px;background:#fdf0d5;color:#5c3b00;font-size:12px;font-weight:700;text-align:center;overflow-wrap:anywhere;">${esc(r.name || '(no name yet)')}</div>` : `${i ? stem : ''}${one(r)}`).join('')}</div>`).join('')}</div>`;
      body = `<div style="overflow-x:auto;padding:4px 0 10px;"><div style="width:max-content;min-width:100%;display:flex;justify-content:center;">${seq(rows.filter((r) => !r.parent))}</div></div>`;
    } else if (p.view === 'lanes') {
      // swimlanes: the steps in the order they happen, each in the lane of whoever does it. Rows by default; flip for columns.
      const seqRows = rows.filter((r) => !r.branch);
      const laneOf = (r) => (r.ms ? 'Milestones' : r.who || 'No owner yet');
      const lanes = []; seqRows.forEach((r) => { const l = laneOf(r); if (!lanes.includes(l)) lanes.push(l); });
      const note = (r, i) => {
        const prev = i > 0 ? laneOf(seqRows[i - 1]) : null;
        const parts = [];
        if (r.parent && r.parent.branch) parts.push(`${ICON('git-branch', 10)} ${esc(r.parent.name)}`);
        if (prev !== null && prev !== laneOf(r)) parts.push(`${ICON('arrow-right-left', 10)} from ${esc(prev)}`);
        return parts.length ? `<div style="font-size:10px;opacity:.7;margin-top:6px;">${parts.join(' &middot; ')}</div>` : '';
      };
      const cw = 210;
      if (!p.flip) {
        const labels = lanes.map((l, i) => `<div style="grid-column:1;grid-row:${i + 1};font-size:12px;font-weight:800;overflow-wrap:anywhere;padding-top:6px;position:sticky;left:0;">${esc(l)}</div>`).join('');
        const bands = lanes.map((l, i) => `<div style="grid-column:1 / -1;grid-row:${i + 1};border-top:1px solid var(--line);pointer-events:none;"></div>`).join('');
        const cells = seqRows.map((r, i) => `<div data-lane-n="${i}" data-lane-l="${lanes.indexOf(laneOf(r))}" style="grid-column:${i + 2};grid-row:${lanes.indexOf(laneOf(r)) + 1};min-width:0;">${note(r, i)}${card({ ...r, depth: 0 })}</div>`).join('');
        body = `<div style="overflow-x:auto;"><div id="fm2-plan-lanes" data-flip="0" style="position:relative;display:grid;grid-template-columns:130px repeat(${seqRows.length},${cw}px);grid-auto-rows:minmax(48px,auto);gap:0 12px;width:max-content;">${bands}${labels}${cells}</div></div>`;
      } else {
        const heads = lanes.map((l, i) => `<div style="grid-column:${i + 1};grid-row:1;font-size:12px;font-weight:800;overflow-wrap:anywhere;padding:0 0 6px;border-bottom:1px solid var(--line);position:sticky;top:0;">${esc(l)}</div>`).join('');
        const bands = lanes.map((l, i) => `<div style="grid-column:${i + 1};grid-row:1 / -1;border-left:1px solid var(--line);pointer-events:none;"></div>`).join('');
        const cells = seqRows.map((r, i) => `<div data-lane-n="${i}" style="grid-column:${lanes.indexOf(laneOf(r)) + 1};grid-row:${i + 2};min-width:0;padding:0 8px;">${note(r, i)}${card({ ...r, depth: 0 })}</div>`).join('');
        body = `<div style="overflow-x:auto;"><div id="fm2-plan-lanes" data-flip="1" style="position:relative;display:grid;grid-template-columns:repeat(${lanes.length},${cw + 30}px);grid-auto-rows:min-content;gap:0;width:max-content;">${bands}${heads}${cells}</div></div>`;
      }
    } else if (p.view === 'time') {
      const days = [...new Set(rows.filter((r) => !r.branch).map((r) => r.day))].sort((a, b) => a - b);
      body = `<div style="display:flex;gap:12px;align-items:flex-start;width:max-content;">${days.map((dd) => `<div style="flex:0 0 240px;"><div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.8;">${dd === 0 ? 'Start' : 'Day ' + dd}</div>
        ${rows.filter((r) => r.day === dd && !r.branch).map((r) => card({ ...r, depth: 0 })).join('')}</div>`).join('')}</div>`;
    } else {
      body = rows.map(card).join('');
    }
    const groups = [['owner', 'No owner'], ['branches', 'Decisions without enough branches'], ['next', 'Branches with no steps'], ['confirm', 'Not confirmed'], ['detail', 'Not understood'], ['indent', 'Indentation'], ['name', 'Missing names']]
      .map(([k, t]) => ({ t, rows: parsed.problems.filter((x) => x.kind === k) })).filter((g) => g.rows.length);
    const build = {};
    parsed.needed.forEach((r) => r.resList.filter((x) => x.needed).forEach((x) => { (build[x.t.toLowerCase()] = build[x.t.toLowerCase()] || { t: x.t, steps: [] }).steps.push(r.name || 'Line ' + (r.line + 1)); }));
    return `${body}
      ${Object.keys(build).length ? `<div style="margin-top:16px;"><div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;">Still to build</div>${Object.values(build).map((b) => `<div style="font-size:12px;margin-top:4px;"><b>${esc(b.t)}</b> <span style="opacity:.75;">used in ${esc(b.steps.join(', '))}</span></div>`).join('')}</div>` : ''}
      ${groups.length ? `<div style="margin-top:16px;"><div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;">Open items (${parsed.problems.length})</div>${groups.map((g) => `<div style="margin-top:8px;font-size:12px;font-weight:700;">${esc(g.t)}</div>${g.rows.map((x) => `<div style="font-size:12px;opacity:.85;">${esc(x.t)}</div>`).join('')}`).join('')}</div>` : ''}`;
  }

  function draftsHtml() {
    const p = getPlan(); const d = project();
    const list = draftsOf(d);
    if (!list.length) return `<div style="font-size:12px;opacity:.7;">No saved drafts yet.</div>`;
    return list.map((r) => {
      const n = placedCount(d, r.id); const rows = parsePlan(r.planText, r.planConfirmed, {}).rows.length;
      const asking = p.openAsk === r.id, deleting = p.deleteAsk === r.id;
      return `<div style="display:flex;align-items:center;gap:8px;padding:8px;border:1px solid var(--line);border-radius:8px;margin-bottom:6px;">
        <div style="min-width:0;flex:1;"><div style="font-size:13px;font-weight:700;overflow-wrap:anywhere;">${esc(r.name)}</div>
          <div style="font-size:11px;opacity:.7;">${rows} ${rows === 1 ? 'line' : 'lines'}, ${n ? `on the map in ${n} ${n === 1 ? 'place' : 'places'}` : 'not on the map yet'}${p.draftId === r.id ? ', open now' : ''}</div></div>
        <button type="button" data-fm2="plan-open" data-id="${esc(r.id)}" style="${BTN}">${asking ? 'Click again to replace what is typed' : 'Open'}</button>
        <button type="button" data-fm2="plan-delete" data-id="${esc(r.id)}" style="${BTN}">${deleting ? 'Click again to delete' : 'Delete'}</button></div>`;
    }).join('');
  }

  // ---- typing help: @ people, # resources, * data tags (as in the mock-up) -----------------------------------------------------
  const SYM = {
    '@': { rx: /(^|\s)@([^@#+*]*)$/, key: 'people', ask: 'Who?', add: 'Saved for this plan' },
    '#': { rx: /(^|\s)#([^#@+*]*)$/, key: 'resources', ask: 'Resource?', add: 'Goes on the still-to-build list' },
    '*': { rx: /(^|[\s,])\*([^*@#+]*)$/, key: 'tags', ask: 'Data tag?', add: 'New data tag' },
    '/': { rx: /(^|\s)\/([^/@#+*!]*)$/, key: 'apps', ask: 'Application?', add: 'Saved for this plan' },
    '!': { rx: /(^|\s)!([^!@#+*/]*)$/, key: 'milestones', ask: 'Milestone?', add: 'New milestone' },
  };
  // what is being typed at the cursor: { sym, typed, at (where the symbol is), pos }, or null
  function typingAt(p) {
    const v = String(p.text || ''); const pos = p.cursor == null ? v.length : Math.min(p.cursor, v.length);
    const ls = v.lastIndexOf('\n', pos - 1) + 1, before = v.slice(ls, pos);
    for (const sym of ['@', '#', '*', '/', '!']) {
      const m = SYM[sym].rx.exec(before);
      if (m) return { sym, typed: m[2].replace(/^\s+/, '').replace(/\s+$/, ''), at: ls + m.index + m[1].length, pos, line: v.slice(0, pos).split('\n').length - 1 };
    }
    return null;
  }
  function suggestions(p, t) {
    const d = project(), parsed = parsePlan(p.text, p.confirmed, knownResources(d, p.draftId));
    const pool = []; const addPool = (name, sub) => { if (name && !pool.some((x) => x.t.toLowerCase() === name.toLowerCase())) pool.push({ t: name, sub }); };
    const others = parsed.rows.filter((r) => r.line !== t.line);
    if (t.sym === '@') { others.forEach((r) => addPool(r.who, 'Used in this plan')); (p.people || []).forEach((w) => addPool(w, 'Added by you')); peopleOf().forEach((w) => addPool(w, 'Owner on a step in the app')); }
    else if (t.sym === '/') { others.forEach((r) => addPool(r.app, 'Used in this plan')); (p.apps || []).forEach((w) => addPool(w, 'Added by you')); appsOf().forEach((w) => addPool(w, 'Application on a step in the app')); }
    else if (t.sym === '!') { others.forEach((r) => { if (r.ms) addPool(r.name, 'Milestone in this plan'); }); (p.milestones || []).forEach((w) => addPool(w, 'Added by you')); }
    else if (t.sym === '*') { others.forEach((r) => r.tags.forEach((x) => addPool(x, 'Used in this plan'))); (p.tags || []).forEach((w) => addPool(w, 'Added by you')); tagsOfApp().forEach((w) => addPool(w, 'Data tag in the app')); }
    else { others.forEach((r) => r.resList.forEach((x) => addPool(x.t, 'Used in this plan'))); (p.resources || []).forEach((w) => addPool(w, 'Added by you, still to build')); Object.values(knownResources(d, p.draftId)).forEach((w) => addPool(w, 'Resource in the app')); }
    const q = t.typed.toLowerCase();
    return { pool, matches: pool.filter((w) => w.t.toLowerCase().includes(q)) };
  }
  function suggestHtml() {
    const p = getPlan(); const t = typingAt(p);
    if (!t || p.closedAt === t.at) return '';
    const { pool, matches } = suggestions(p, t);
    const btn = (name, sub, add) => `<button type="button" data-fm2="plan-pick" data-name="${esc(name)}" data-add="${add ? '1' : ''}" style="${BTN}justify-content:flex-start;text-align:left;${add ? 'background:var(--accent);border-color:var(--accent);color:#ffffff;' : ''}"><span style="min-width:0;overflow-wrap:anywhere;">${add ? 'Add new: ' : ''}${esc(name)}</span>${sub ? `<span style="font-size:11px;opacity:.75;margin-left:8px;">${esc(sub)}</span>` : ''}</button>`;
    const rows = matches.slice(0, 12).map((w) => btn(w.t, w.sub, false));
    const more = matches.length > 12 ? `<div style="font-size:12px;opacity:.75;">${matches.length - 12} more. Keep typing to narrow.</div>` : '';
    const addNew = t.typed && !pool.some((w) => w.t.toLowerCase() === t.typed.toLowerCase()) ? btn(t.typed, SYM[t.sym].add, true) : '';
    if (!rows.length && !addNew) return '';
    return `<div role="group" aria-label="${SYM[t.sym].ask}" style="display:flex;flex-direction:column;gap:6px;padding:10px;border:1px solid var(--line);border-radius:8px;"><div style="font-size:12px;font-weight:700;">${SYM[t.sym].ask}</div>${rows.join('')}${more}${addNew}</div>`;
  }
  function refreshSuggest() { const box = document.getElementById('fm2-plan-suggest'); if (box) box.innerHTML = suggestHtml(); }
  function pickSuggestion(name, add) {
    const p = getPlan(); const t = typingAt(p); const ta = document.getElementById('fm2-plan-text');
    if (!t || !ta) return;
    const close = /\s/.test(name) || t.sym !== '@' ? t.sym : '';
    const ins = `${t.sym}${name}${close} `;
    if (add) { const key = SYM[t.sym].key; p[key] = (p[key] || []).concat(name); }
    const text = p.text.slice(0, t.at) + ins + p.text.slice(t.pos);
    const at = t.at + ins.length;
    ta.value = text; ta.focus(); ta.setSelectionRange(at, at);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    p.closedAt = t.at; refreshSuggest();
  }
  function onCursor(ev) {
    const ta = ev.target;
    if (!ta || ta.id !== 'fm2-plan-text') return false;
    const p = getPlan(); p.cursor = ta.selectionStart; refreshSuggest();
    return true;
  }

  // Current and proposed side by side, full width. Steps are matched by name: green is new in the draft, red is in the current
  // process but not the draft.
  const normName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  // The plan text keeps the @who@ and /app/ words in a step's name, so "Lead books @Any Client@ /Calendly/" is named "Lead books Any Client
  // Calendly". Those trailing words are taken off before steps are matched or shown, or every step with an owner would look changed.
  const baseName = (r) => {
    let n = String(r.name || '').trim();
    [r.app, r.who].forEach((w) => { w = String(w || '').trim(); if (w && n.toLowerCase().endsWith(' ' + w.toLowerCase())) n = n.slice(0, n.length - w.length).trim(); });
    return n;
  };
  function compareBody() {
    const p = getPlan(); const d = project();
    const orig = (d.resources || []).find((r) => r && String(r.id) === String(p.compareOf));
    if (!orig) throw new Error('The process this draft was made from is no longer in the project, so there is nothing to compare with.');
    const cur = (orig.steps || []).filter((x) => x && !x.isArchived);
    const prop = parsePlan(p.text, p.confirmed, knownResources(d, p.draftId)).rows.filter((r) => !r.branch);
    const curNames = new Set(cur.map((x) => normName(x.name || x.title))), propNames = new Set(prop.map((x) => normName(baseName(x))));
    const row = (nm, who, app, st, i) => {
      const bg = st === 'added' ? 'rgba(34,197,94,.16)' : st === 'removed' ? 'rgba(239,68,68,.16)' : 'rgba(127,127,127,.05)';
      const tag = st === 'added' ? `<span style="font-size:10px;font-weight:800;color:#16a34a;">NEW </span>` : st === 'removed' ? `<span style="font-size:10px;font-weight:800;color:#dc2626;">NOT IN DRAFT </span>` : '';
      return `<div style="display:flex;gap:10px;align-items:flex-start;margin-top:6px;padding:8px 10px;border-radius:8px;border:1px solid var(--line);background:${bg};">
        <span style="opacity:.6;font-size:11px;min-width:18px;">${i + 1}</span>
        <div style="min-width:0;flex:1;"><div style="font-size:13px;font-weight:700;overflow-wrap:anywhere;">${tag}${esc(nm || '(no name yet)')}</div>
          <div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;">${who ? `<span style="${CHIP}">${ICON('user', 10)} ${esc(who)}</span>` : ''}${app ? `<span style="${CHIP}">${ICON('app-window', 10)} ${esc(app)}</span>` : ''}</div></div></div>`;
    };
    const left = cur.map((x, i) => row(x.name || x.title, (x.assignees || []).map((a) => a && a.name).filter(Boolean).join(', '), x.appName, propNames.has(normName(x.name || x.title)) ? 'same' : 'removed', i)).join('');
    const right = prop.map((x, i) => row(baseName(x), x.who, x.app, curNames.has(normName(baseName(x))) ? 'added-no' : 'added', i)).join('').replace(/added-no/g, 'same');
    const added = prop.filter((x) => !curNames.has(normName(baseName(x)))).length, removed = cur.filter((x) => !propNames.has(normName(x.name || x.title))).length;
    const col = (t, sub, body) => `<div style="flex:1 1 0;min-width:0;"><div style="font-size:14px;font-weight:800;overflow-wrap:anywhere;">${t}</div><div style="font-size:12px;opacity:.7;margin-bottom:6px;">${sub}</div>${body || '<div style="font-size:12px;opacity:.7;">No steps</div>'}</div>`;
    return `<div style="flex:1;min-height:0;overflow:auto;padding:16px 22px;"><div style="display:flex;gap:28px;align-items:flex-start;">
      ${col(`Current: ${esc(orig.name || 'Process')}`, `${cur.length} step${cur.length === 1 ? '' : 's'}. Not changed by the draft.`, left)}
      ${col(`Proposed: ${esc(p.name || 'Draft')}`, `${prop.length} step${prop.length === 1 ? '' : 's'}: ${added} new, ${removed} removed.`, right)}
    </div></div>`;
  }

  function screen() {
    const p = getPlan();
    if (p.compare && p.compareOf) {
      let body; try { body = compareBody(); } catch (e) { p.compare = false; p.msg = { ok: false, text: e.message }; body = null; }
      if (body) return `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 18px;border-bottom:1px solid var(--line);">
        <button type="button" data-fm2="plan-compare-off" style="${BTN}">${ICON('arrow-left', 13)} Back to editing</button>
        <span style="font-size:13px;font-weight:700;">Current and proposed</span></div>${body}`;
    }
    const open = p.draftId ? draftsOf(project()).find((r) => String(r.id) === String(p.draftId)) : null;
    const views = [['flow', 'Flow'], ['steps', 'Steps'], ['lanes', 'Swimlanes'], ['time', 'When']].map(([id, t]) => `<button type="button" data-fm2="plan-view" data-view="${id}" style="${BTN}${p.view === id ? 'background:rgba(56,189,248,0.16);border-color:var(--accent);color:var(--accent);' : ''}">${t}</button>`).join('');
    const flip = p.view === 'lanes' ? `<button type="button" data-fm2="plan-flip" aria-pressed="${!!p.flip}" title="Switch between lanes as rows and lanes as columns" style="${BTN}">${ICON('arrow-left-right', 13)} Lanes as ${p.flip ? 'columns' : 'rows'}</button>` : '';
    return `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 18px;border-bottom:1px solid var(--line);">
        <button type="button" data-fm2="plan-exit" style="${BTN}">${ICON('arrow-left', 13)} Back to the map</button>
        <input id="fm2-plan-name" type="text" value="${esc(p.name)}" placeholder="Name this plan" aria-label="Plan name" style="${FIELD}max-width:280px;">
        <button type="button" data-fm2="plan-save" style="${BTN}">${open ? 'Update draft' : 'Save as draft'}</button>
        ${open ? `<button type="button" data-fm2="plan-save-copy" style="${BTN}">Save as a copy</button>` : ''}
        ${p.compareOf ? `<button type="button" data-fm2="plan-compare-on" style="${BTN}">${ICON('columns-2', 13)} Compare with current</button>` : ''}
        <span style="flex:1"></span>${flip}${views}</div>
      ${p.msg ? `<div role="alert" style="margin:10px 18px 0;padding:10px 12px;border-radius:8px;font-size:12px;background:${p.msg.ok ? 'rgba(56,189,248,0.14)' : 'rgba(239,68,68,0.14)'};${p.msg.ok ? '' : 'color:#ef4444;'}">${esc(p.msg.text)}</div>` : ''}
      <div style="flex:1;min-height:0;display:flex;gap:0;">
        <div style="flex:0 0 42%;min-width:0;display:flex;flex-direction:column;gap:10px;padding:14px 18px;overflow-y:auto;border-right:1px solid var(--line);">
          <div style="font-size:12px;opacity:.8;line-height:1.5;">One step per line. Indent two spaces to nest. Start a line with <b>?</b> for a decision, then indent its branches (Yes, No). Steps indented under a step sit side by side; start one with <b>&amp;</b> to stack it below the step above it. <b>@Name</b> who does it, <b>#Name</b> a resource it uses, <b>/App/</b> the application, <b>*tag*</b> a data tag, <b>+2d+</b> a wait after the step before (m, h, d, w; add them: <b>+1w 2d+</b>), <b>-3d-</b> a time before a milestone, <b>!Name!</b> at the start of a line is a milestone, and <b>!Name!</b> in a step ties its time to it (<b>Send reminder -3d- before !Intro call!</b>). Wrap names that have spaces: <b>@Jen Smith@</b>.</div>
          <textarea id="fm2-plan-text" spellcheck="false" aria-label="Plan text" placeholder="Send intake form @Jen" style="${FIELD}min-height:240px;flex:1;font-family:ui-monospace,Menlo,Consolas,monospace;line-height:1.5;resize:vertical;">${esc(p.text)}</textarea>
          <div id="fm2-plan-suggest">${suggestHtml()}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" data-fm2="plan-example" style="${BTN}">Fill in an example</button>
            <button type="button" data-fm2="plan-clear" style="${BTN}">${p.clearAsk ? 'Click again to clear everything typed' : 'Clear this plan'}</button></div>
          <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;margin-top:8px;">Saved drafts</div>
          <div id="fm2-plan-drafts">${draftsHtml()}</div>
        </div>
        <div id="fm2-plan-preview" style="flex:1;min-width:0;padding:14px 18px;overflow:auto;">${previewHtml()}</div>
      </div>`;
  }

  const say = (ok, text) => { getPlan().msg = { ok, text }; };
  async function run(fn) { try { await fn(); } catch (e) { console.error('Plan:', e); say(false, e.message || String(e)); } redraw(); }

  // returns true when the click was a plan action
  function onClick(kind, el) {
    const p = getPlan();
    if (kind === 'plan-pick') { pickSuggestion(el.dataset.name, !!el.dataset.add); return true; }
    if (kind === 'plan-compare-on') { p.compare = true; p.msg = null; redraw(); return true; }
    if (kind === 'plan-compare-off') { p.compare = false; redraw(); return true; }
    if (kind === 'plan-flip') { p.flip = !p.flip; redraw(); return true; }
    if (kind === 'plan-view') { p.view = el.dataset.view; redraw(); return true; }
    if (kind === 'plan-confirm') { const k = el.dataset.key; if (!k) return true; if (p.confirmed[k]) delete p.confirmed[k]; else p.confirmed[k] = true; redraw(); return true; }
    if (kind === 'plan-example') { p.text = EXAMPLE; redraw(); return true; }
    if (kind === 'plan-clear') { if (!p.clearAsk) { p.clearAsk = true; redraw(); return true; } Object.assign(p, { text: '', confirmed: {}, clearAsk: false, msg: null, draftId: '', name: '', compareOf: '', compare: false }); redraw(); return true; }
    if (kind === 'plan-save' || kind === 'plan-save-copy') {
      run(async () => { const r = await saveDraft(project(), p, { asNew: kind === 'plan-save-copy', save }); p.draftId = r.id; p.name = r.name; p.msg = { ok: true, text: `${r.updated ? 'Draft updated' : 'Saved as a draft'}: ${r.name}. Add it to a workflow with Add route, as type ${PLAN_TYPE}.` }; });
      return true;
    }
    if (kind === 'plan-open') {
      const r = draftsOf(project()).find((x) => String(x.id) === String(el.dataset.id));
      if (!r) { say(false, 'That draft no longer exists.'); redraw(); return true; }
      const dirty = !!p.text.trim() && !(p.draftId === r.id && p.text === r.planText);
      if (dirty && p.openAsk !== r.id) { p.openAsk = r.id; p.deleteAsk = ''; redraw(); return true; }
      Object.assign(p, { text: r.planText || '', confirmed: { ...(r.planConfirmed || {}) }, name: r.name, draftId: r.id, openAsk: '', msg: null, compareOf: r.draftOf || '', compare: false });
      redraw(); return true;
    }
    if (kind === 'plan-delete') {
      const id = el.dataset.id;
      if (p.deleteAsk !== id) { p.deleteAsk = id; p.openAsk = ''; redraw(); return true; }
      run(async () => { const name = await deleteDraft(project(), id, save); p.deleteAsk = ''; if (p.draftId === id) p.draftId = ''; p.msg = { ok: true, text: `Deleted the draft ${name}.` }; });
      return true;
    }
    return false;
  }

  // typing updates the text and the preview only, so the cursor stays where it is
  function onInput(ev) {
    const t = ev.target; const p = getPlan();
    if (t.id === 'fm2-plan-text') {
      p.text = t.value; p.clearAsk = false;
      p.cursor = t.selectionStart; p.closedAt = null;
      const box = document.getElementById('fm2-plan-preview'); if (box) box.innerHTML = previewHtml();
      refreshSuggest();
      return true;
    }
    if (t.id === 'fm2-plan-name') { p.name = t.value; return true; }
    return false;
  }

  // Tab indents, Shift+Tab outdents, Enter keeps the indent (and nests under a ? line)
  function onKey(ev) {
    const ta = ev.target;
    if (!ta || ta.id !== 'fm2-plan-text') return false;
    const v = ta.value, pos = ta.selectionStart, ls = v.lastIndexOf('\n', pos - 1) + 1;
    const put = (value, at) => { ta.value = value; ta.selectionStart = ta.selectionEnd = at; ta.dispatchEvent(new Event('input', { bubbles: true })); };
    if (ev.key === 'Tab') return indentKey(ev, { keepOnEnter: false });   // all selected lines, not just the one the cursor is on
    if (ev.key === 'Enter' && !ev.shiftKey && ta.selectionStart === ta.selectionEnd) {
      ev.preventDefault();
      const line = v.slice(ls, pos), indent = line.match(/^ */)[0] + (line.trim()[0] === '?' ? '  ' : '');
      put(v.slice(0, pos) + '\n' + indent + v.slice(pos), pos + 1 + indent.length);
      return true;
    }
    return false;
  }

  return { screen, startDraftFrom: (src) => startDraftFrom(project(), src, save), onClick, onInput, onKey, onCursor, previewHtml, suggestHtml };
}

// Arrows from each step to the next in the swimlane view, measured from where the cards ended up on screen.
export function drawLaneLines(root) {
  const g = root.querySelector('#fm2-plan-lanes'); if (!g) return;
  const old = g.querySelector(':scope > .fm2-lane-svg'); if (old) old.remove();
  const cells = [...g.querySelectorAll('[data-lane-n]')].sort((a, b) => a.dataset.laneN - b.dataset.laneN);
  if (cells.length < 2) return;
  const gr = g.getBoundingClientRect(), cols = g.dataset.flip === '1', NS = 'http://www.w3.org/2000/svg';
  const segs = [];
  for (let i = 0; i < cells.length - 1; i++) {
    const a = cells[i].lastElementChild.getBoundingClientRect(), b = cells[i + 1].lastElementChild.getBoundingClientRect();
    if (cols) {
      // columns: out of the right side of this step, straight across, then a 90 degree bend down into the next step
      const x1 = a.right - gr.left, y1 = a.top + a.height / 2 - gr.top, x2 = b.left + b.width / 2 - gr.left, y2 = b.top - gr.top, y2b = b.bottom - gr.top;
      const sameCol = Math.abs((a.left + a.width / 2) - (b.left + b.width / 2)) < 2;
      segs.push(sameCol ? `M${x2},${a.bottom - gr.top} L${x2},${y2}` : y2 >= y1 ? `M${x1},${y1} L${x2},${y1} L${x2},${y2}` : `M${x1},${y1} L${x2},${y1} L${x2},${y2b}`);
    } else if (cells[i].dataset.laneL === cells[i + 1].dataset.laneL) {
      // rows, same lane: out of the right side, a small elbow, into the left side of the next step
      const x1 = a.right - gr.left, y1 = a.top + a.height / 2 - gr.top, x2 = b.left - gr.left, y2 = b.top + b.height / 2 - gr.top, m = (x1 + x2) / 2;
      segs.push(Math.abs(y2 - y1) < 2 ? `M${x1},${y1} L${x2},${y2}` : `M${x1},${y1} L${m},${y1} L${m},${y2} L${x2},${y2}`);
    } else {
      // rows, another lane: straight down (or up) out of this step, then a 90 degree bend right into the next step's left side
      const x1 = a.left + a.width / 2 - gr.left, y2 = b.top + b.height / 2 - gr.top, x2 = b.left - gr.left, y1 = (y2 >= a.top + a.height / 2 - gr.top ? a.bottom : a.top) - gr.top;
      segs.push(`M${x1},${y1} L${x1},${y2} L${x2},${y2}`);
    }
  }
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'fm2-lane-svg'); svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('style', `position:absolute;left:0;top:0;width:${g.scrollWidth}px;height:${g.scrollHeight}px;pointer-events:none;overflow:visible;`);
  segs.forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'var(--accent)'); p.setAttribute('stroke-width', '1.6'); svg.appendChild(p); });
  g.appendChild(svg);
}
