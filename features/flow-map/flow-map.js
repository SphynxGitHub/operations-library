// ================================================================================================
// FILE: features/flow-map/flow-map.js
//
// WHAT IT DOES:   The NEW flow map (first slice), opened from the "New map" button on the current flow map. It sits next
//                 to the current map and changes nothing about it: both read the same project data, so you can compare
//                 them and fall back at any time.
//
//   Stage buttons    Overview, All stages, or one stage (buttons, not a dropdown).
//   Routes           every resource placed in a workflow is one route. The same resource placed in two workflows is two
//                    routes. Each route shows its steps and branches as a tree.
//   Views            Steps (route cards side by side) and List (routes stacked, one row per step).
//   Fixed panel      stays put while the map scrolls. Two levels: a route level and a step level (header reads
//                    "Route > Step"; "Back to route" or a click on an empty part of the map goes back up).
//   Selecting only selects. Nothing moves or changes until a button in the panel says so.
//   Overview         a card per stage with its workflows, routes and how many resources are not on the map yet.
//
// WHAT IT CHANGES: only what the panel's buttons say (all go through persist and show an error if saving fails):
//                    - step name (steps that did not come from a Zap import), milestone, milestone name
//                    - "Remove route": takes the resource out of ONE workflow's resourceIds (the resource itself stays)
//
// LIMITS (first slice): an edit changes the step itself, so it shows everywhere that step appears. The "this route only"
//                 option, the resource picker, Timeline and Swimlanes, search, tags, plan mode and the other items on the
//                 rebuild checklist come in later slices.
//
// READS:          OL.getCurrentProjectData(): stages [{ id, name }], workflows [{ id, name, stageId, resourceIds }],
//                 resources [{ id, name, type, steps: [...] }]. Tree shape comes from flow-visualizer/list-tree.js and
//                 OL._fvGetEffectiveOut / OL._refSplitIdx, the same helpers the current List view uses.
// ================================================================================================

import { esc, state, getActiveClient } from '../../core/data.js';
import { buildListTree, nestsKid, inLine } from '../flow-visualizer/list-tree.js';
import { calloutKindForType } from '../flow-visualizer/callouts.js';
import { createPlanUI, emptyPlan, drawLaneLines } from './plan.js';
import { createViews } from './views.js';
import * as RH from './route-hide.js';
import { dataModel, dataHtml, stepKeysOf, ACTIONS as DATA_ACTIONS } from './data.js';
import { subCardHtml, subEditorHtml, indentKey } from './substeps.js';
import { itemsOf, addReply, removeReply, addItem, updateItem, removeItem, addAsset, removeAsset, collectEntries, itemsText, countChips, stepItemsHtml, stepItemsSummaryHtml, stepAssetsHtml, itemsViewHtml, assetsOf } from './items.js';
import { pathsOf, hiddenForTicked, tickedPaths, toggledTicks } from './paths.js';

const OL = () => window.OL;
const ICON = (n, s = 14) => `<i data-lucide="${n}" style="width:${s}px;height:${s}px;pointer-events:none;flex-shrink:0;"></i>`;
const ROOT_ID = 'fm2-root';
const PANEL_W = 460;
let _watch = null;   // { onResize, ro } while the map is open

const S = {
  open: false,
  stage: '__all',        // '__overview' | '__all' | a stage id
  view: 'steps',         // 'steps' | 'list' | 'timeline' | 'lanes'
  sel: null,             // null | { wfId, resId, stepId|null }
  fold: {},
  showAssets: true, showData: (() => { try { return localStorage.getItem('fm2_show_data') === '1'; } catch (e) { return false; } })(), openUI: {}, armView: '',
  recent: [], pickFilters: { type: [], app: [], start: [] }, pickMenu: '',
  recentAssets: [], subOpen: {}, condEdit: '', search: { q: '', idx: 0, n: 0 }, shape: 'auto', showFrames: false, verOpen: {}, replyOpen: '', replyDraft: '', itemPop: null, printMenu: false, optMenu: false, itemKind: 'question', itemDraft: {}, itemsFilter: 'open', itemsKind: 'all', assetForm: null, showWho: true, showNames: true, tlMode: '', tlWide: false, tlTiming: null, drag: null, focusAt: '', manageDraft: {}, manage: false, manageAsk: '', dataTab: 'data', dataPick: '', destPick: '', dataSearch: '', dataSource: '', dataDraft: '', dataError: '', follow: '', add: { res: '', step: '', action: 'Collects', name: '', to: '' },
  place: null,           // null | { mode: 'move'|'copy', wfId, resId, query, to } while the workflow chooser is open

  allViews: {},          // saved views the person chose "Update everywhere" for, this session
              // continued-route frames the person collapsed, by frame key
  confirmRemove: null,   // 'wfId|resId' waiting for the second click
  picker: null,          // null | { mode, wfId, query } while the resource picker is open
  mode: 'map',           // 'map' | 'plan'
  plan: emptyPlan(),     // the plan being typed (kept while the map stays open)
  error: '',             // shown in a banner; never swallowed
  notice: '',
};

// ---- data -------------------------------------------------------------------------------------------------------------
function project() {
  const d = OL().getCurrentProjectData();
  if (!d) throw new Error('No project is open, so there is no flow map to show.');
  return d;
}

// Everything the map draws, worked out in one place so every view agrees.
export function buildModel(d) {
  const stages = Array.isArray(d.stages) ? d.stages : [];
  const wfs = Array.isArray(d.workflows) ? d.workflows : [];
  const resources = (Array.isArray(d.resources) ? d.resources : []).filter((r) => r && !r.isDeleted && !r.isLocked);
  const byId = new Map(resources.map((r) => [String(r.id), r]));
  const placed = new Set();
  const problems = [];
  const stageList = stages.map((st) => {
    const workflows = wfs.filter((w) => String(w.stageId) === String(st.id)).map((w) => {
      const routes = [];
      (w.resourceIds || []).forEach((rid) => {
        const res = byId.get(String(rid));
        if (!res) { problems.push(`Workflow "${w.name || w.id}" lists resource ${rid}, which does not exist or was deleted.`); return; }
        if (res.isArchived === true || res.archived === true) return;   // archived resources are not on the map (core/archive-map-sync.js removes them on save)
        placed.add(String(rid));
        routes.push({ key: `${w.id}|${res.id}`, wf: w, res, stage: st });
      });
      return { wf: w, routes };
    });
    return { stage: st, workflows };
  });
  const stageIds = new Set(stages.map((s) => String(s.id)));
  wfs.forEach((w) => { if (!stageIds.has(String(w.stageId))) problems.push(`Workflow "${w.name || w.id}" belongs to a stage that does not exist, so it is not shown.`); });
  const unplaced = resources.filter((r) => !placed.has(String(r.id)));
  return { stageList, unplaced, problems, resourceCount: resources.length };
}

// resource names can be hidden (to share a map without client names): nothing is shown in their place
function resName(res) {
  if (!res) return 'A resource that no longer exists';
  return S.showNames ? (res.name || 'Untitled resource') : '';
}
const stepApp = (s) => String((s && (s.appName || (s.zap && s.zap.app))) || '').replace(/@.*$/, '').replace(/CLIAPI$/i, '');
const ownersOf = (s) => (s.assignees || []).map((a) => a && a.name).filter(Boolean);
const tagsOf = (s) => (s.datapoints || []).map((t) => String((t && (t.name || t.label)) || '').trim()).filter(Boolean);

// The steps of one route, as a tree: { info, roots, rows }.
export function routeTree(res, showArchived = false, hidden = null) {
  const rows = [];
  (res.steps || []).forEach((st, idx) => {
    if (!showArchived && st.isArchived) return;
    if (st.hideOnMap) return;
    if (hidden && hidden.has(String(st.id))) return;   // a path switched off on this route
    rows.push({ res, step: st, idx });
  });
  const tree = buildListTree(rows, {
    effOut: (st, r) => effOutKeep(st, r),
    refSplit: (t) => OL()._refSplitIdx(t),
    // the paths of a step that comes from a Zap stay in the order Zapier has them (left to right), not with the ones that hand off last
    rank: (n, e) => (n.step && n.step.zap && n.edges.length > 1 ? n.edges.indexOf(e) : 0),
  });
  tree.alwaysRuns = (k) => !!(tree.info.get(k) && tree.info.get(k).step.alwaysRuns);
  return tree;
}

// Walks the tree in reading order: [{ key, step, depth, rule }]. A step is listed once.
export function flatten(tree) {
  const out = []; const seen = new Set();
  const walk = (key, depth, rule) => {
    if (seen.has(key)) return; seen.add(key);
    const n = tree.info.get(key); if (!n) return;
    out.push({ key, step: n.step, depth, rule: rule || '' });
    const line = new Set(inLine(n, tree.alwaysRuns));
    n.kids.forEach((k) => { if (!line.has(k.key)) walk(k.key, depth + 1, k.rule); });   // branches, nested
    line.forEach((k) => {
      const kid = n.kids.find((x) => x.key === k);
      walk(k, depth, kid ? kid.rule : '');                                              // the steps that carry on in line
    });
  };
  tree.roots.forEach((k) => walk(k, 0, ''));
  return out;
}

// ---- selection ------------------------------------------------------------------------------------------------------
function findRoute(model, wfId, resId) {
  for (const sg of model.stageList) for (const w of sg.workflows) {
    if (String(w.wf.id) !== String(wfId)) continue;
    const r = w.routes.find((x) => String(x.res.id) === String(resId));
    if (r) return r;
  }
  return null;
}

// ---- drawing ----------------------------------------------------------------------------------------------------------
const BTN = 'display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--text-main);font:inherit;font-size:12px;font-weight:600;cursor:pointer;';
const BTN_ON = 'background:rgba(56,189,248,0.16);border-color:var(--accent);color:var(--accent);';
const CHIP = 'display:inline-flex;align-items:center;gap:4px;padding:1px 7px;border-radius:99px;font-size:10px;font-weight:700;background:rgba(127,127,127,0.18);color:var(--text-dim,var(--text-main));';

// Steps switched off on one route (see paths.js). The choice belongs to the workflow, so another workflow keeps its own.
// ---- split routes ---------------------------------------------------------------------------------------------------------
// "Move from here" sends one step and everything only reachable through it to another workflow:
//   workflow.routeSplits = { [resId]: [{ stepId, toWf, added }] }   on the workflow the route starts in.
// The first workflow hides those steps and shows a "Continues in ..." box; the other shows the route from that step on.
// Nothing is copied: it is one resource, so step edits show in both places.
const stepGraph = (res) => RH.stepGraph(res, effOutFn, refSplitFn);
const reachFrom = RH.reachFrom;
const splitsFrom = RH.splitsFrom;
const splitsInto = (wf, resId) => RH.splitsInto(wf, resId, project().workflows);
const wfLabel = (wfId) => { const d = project(); const w = (d.workflows || []).find((x) => String(x.id) === String(wfId)); const st = w && (d.stages || []).find((x) => String(x.id) === String(w.stageId)); return w ? `${st ? st.name : 'Stage'} > ${w.name || 'Workflow'}` : 'another workflow'; };
// Everything that can follow a step, through any number of links (what "everything after it" means for a move point).
const movedBy = (route) => RH.movedMap(route.wf, route.res, effOutFn, refSplitFn);
const splitHidden = (route) => RH.splitHiddenSet(route.wf, route.res, project().workflows, effOutFn, refSplitFn);
// manual = what the person unticked; hiddenOf also includes what a split moved elsewhere
const manualHidden = (route) => new Set(((route.wf.routeHidden || {})[String(route.res.id)] || []).map(String));
// Versions grouped together (step.stepGroup, set by Group versions): within a workflow the first member is drawn, with a "N versions" chip; the rest fold into it.
let _gAll = new Map();
// Group versions: every member of a group (across the whole map) collapses into the first one drawn, which carries tags for the versions.
function buildGroups(model) {
  _gAll = new Map();
  model.stageList.forEach((sg) => sg.workflows.forEach(({ wf, routes }) => routes.forEach((r) => (r.res.steps || []).forEach((st) => {
    if (!st.stepGroup || st.isArchived || st.hideOnMap) return;
    const g = String(st.stepGroup), key = `${r.res.id}|${st.id}`;
    const e = _gAll.get(g) || { first: key, members: new Map() };
    if (!e.members.has(key)) e.members.set(key, { res: r.res, wf });
    _gAll.set(g, e);
  }))));
}
const vGroupOf = (route, st) => {
  if (!st.stepGroup) return null;
  const e = _gAll.get(String(st.stepGroup)); if (!e || e.members.size < 2) return null;
  const key = `${route.res.id}|${st.id}`;
  return { name: String(st.stepGroup), n: e.members.size, folds: e.first !== key && e.members.has(key), members: [...e.members.values()] };
};
// A column whose every step is folded into a grouped card has nothing left to show, so it takes no space.
function collapseFolded(model) {
  model.stageList.forEach((sg) => sg.workflows.forEach((w) => {
    w.routes = w.routes.filter((r) => {
      const live = (r.res.steps || []).filter((st) => st && !st.isArchived && !st.hideOnMap);
      if (!live.length) return true;
      return !live.every((st) => { const g = vGroupOf(r, st); return g && g.folds; });
    });
  }));
}
const hiddenOf = (route) => { const h = manualHidden(route); splitHidden(route).forEach((id) => h.add(id)); (route.res.steps || []).forEach((st) => { const g = vGroupOf(route, st); if (g && g.folds) h.add(String(st.id)); }); return h; };
const routeSteps = (route) => flatten(routeTree(route.res, false, hiddenOf(route))).map((f) => f.step);

const isSel = (route, stepId) => S.sel && S.sel.wfId === String(route.wf.id) && S.sel.resId === String(route.res.id) && (stepId == null ? S.sel.stepId == null : String(S.sel.stepId) === String(stepId));

// A step card as the mock-up draws it: the app in small type above the name, the people below.
let _followKeys = null, _followName = '';
// Which steps tag out to which resource, so the target can say where it is continued from: resId -> [{ wfId, resId, step }]
let _tagIn = new Map();
function buildTagIn(model) {
  _tagIn = new Map();
  model.stageList.forEach((sg) => sg.workflows.forEach(({ wf, routes }) => routes.forEach((r) => { const hid = hiddenOf(r); (r.res.steps || []).forEach((st) => {
    // only steps actually drawn in this copy can hand off from it
    if (!st || st.isArchived || st.hideOnMap || hid.has(String(st.id))) return;
    // an old whole-step tag-out never applies where the target is already placed in this workflow: it is listed there, not handed off.
    // A tag out set on this place (tagBy) always does: the target says where it is continued from, even in the same workflow.
    outLinks(r.res, st, wf.id).filter((l) => l.cross && l.res && (l.tag ? (tagDest(l) && (l.tagHere || tagDest(l) !== String(wf.id))) : (l.merge && mDest(l, wf.id) && mDest(l, wf.id) !== String(wf.id)))).forEach((l) => {
      const k = String(l.res.id); const list = _tagIn.get(k) || [];
      if (!list.some((x) => x.wfId === String(wf.id) && x.resId === String(r.res.id) && String(x.step.id) === String(st.id))) list.push({ wfId: String(wf.id), resId: String(r.res.id), res: r.res, step: st, destWf: l.tag ? tagDest(l) : mDest(l, wf.id) });
      _tagIn.set(k, list);
    });
  }); })));
}
// Where a resource sits on the map: the first workflow that holds it
// Briefly light up a jumped-to spot, then fade it out slowly
function flash(el) {
  if (!el || !el.animate) return;
  el.animate([
    { backgroundColor: 'rgba(250,204,21,0.75)', boxShadow: '0 0 0 6px rgba(250,204,21,0.55)' },
    { backgroundColor: 'rgba(250,204,21,0.75)', boxShadow: '0 0 0 6px rgba(250,204,21,0.55)', offset: 0.35 },
    { backgroundColor: 'rgba(250,204,21,0)', boxShadow: '0 0 0 6px rgba(250,204,21,0)' }], { duration: 2600, easing: 'ease-out' });
}
function wfsOf(resId) { return (project().workflows || []).filter((x) => (x.resourceIds || []).some((i) => String(i) === String(resId))).map((x) => String(x.id)); }
// The copy of the target a tag-out points at: the one picked on the link, else the first workflow that holds it
function tagDest(l) { const ws = l.res ? wfsOf(l.res.id) : []; return l.tagWf && ws.includes(String(l.tagWf)) ? String(l.tagWf) : (ws[0] || ''); }
// The copy a merged link joins: the one picked on the link, else this workflow when it holds the target, else the first that does
function mDest(l, wfId) { const ws = l.res ? wfsOf(l.res.id) : []; if (l.mergeWf && ws.includes(String(l.mergeWf))) return String(l.mergeWf); return ws.includes(String(wfId)) ? String(wfId) : (ws[0] || ''); }
function placeOf(resId) { const w = (project().workflows || []).find((x) => (x.resourceIds || []).some((i) => String(i) === String(resId))); return w ? String(w.id) : ''; }
// The data a step handles: what is tagged on it, plus what is tagged on the forms and other library items attached to it.
function tagsWithRefs(st) {
  const d = project(); const names = new Map(tagsOf(st).map((t) => [t, '']));
  const ids = new Set(); (st.links || []).forEach((l) => l && l.id && ids.add(String(l.id))); assetsOf(st).forEach((c) => { const i = c.libId || c.id; if (i) ids.add(String(i)); });
  ids.forEach((id) => { const lib = (d.resources || []).find((r) => String(r.id) === id); if (!lib) return; (lib.steps || []).forEach((x) => tagsOf(x).forEach((t) => { if (!names.has(t)) names.set(t, lib.name || ''); })); });
  return names;   // tag -> the attached item it comes from ('' when tagged on the step itself)
}
// What a step references (forms, emails, documents saved on it) and the data it handles, drawn as small chips on its card.
function stepRefs(st) {
  const d = project(), seen = new Set(), out = [];
  const add = (id, name, kind) => {
    const key = String(id || name || ''); if (!key || seen.has(key)) return; seen.add(key);
    const lib = id ? (d.resources || []).find((r) => String(r.id) === String(id)) : null;
    const label = String(name || (lib && lib.name) || '').trim();
    if (label) out.push({ label, kind: String(kind || (lib && lib.type) || 'Reference'), lib });
  };
  (st.links || []).forEach((l) => l && add(l.id, l.name, l.type));
  assetsOf(st).forEach((c) => add(c.libId || c.id, c.name, c.kind));
  // A Zap import links a step to a "[Discovered] <file id>" card for the sheet or folder it uses. When the same step is also linked to
  // the real, named card for that file, the discovered one is just the same thing under its id, so it is not shown a second time.
  const idOf = (r) => String(r.discoveredKey || '').split('|').slice(2).join('|');
  const holds = (r, id) => !!id && ['externalUrl', 'externalId', 'url', 'link', 'sheetId', 'fileId', 'folderId', 'documentId'].some((k) => typeof r[k] === 'string' && r[k].includes(id));
  return out.filter((x) => {
    if (!x.lib || !x.lib.discoveredKey) return true;
    const id = idOf(x.lib);
    return !out.some((o) => o !== x && o.lib && !o.lib.discoveredKey && (holds(o.lib, id) || (x.lib.externalUrl && o.lib.externalUrl === x.lib.externalUrl)));
  }).map(({ label, kind }) => ({ label, kind }));
}
function cardChips(route, st) {
  const chips = []; let lim = 3;
  { const g = vGroupOf(route, st);
    if (g && !g.folds) {
      const names = g.members.map((m) => resName(m.res)).filter(Boolean);
      const open = !!(S.verOpen && S.verOpen[g.name]);
      lim = 12;
      chips.push({ t: `${g.n} versions ${open ? '\u25B4' : '\u25BE'}`, tip: `Group: ${g.name}. ${g.n} versions shown as this one card.${names.length ? ` Versions: ${names.join(', ')}. Click to ${open ? 'hide' : 'list'} them.` : ''}`, bd: '#8a5300', bg: '#fdf0d5', fg: '#5c3b00', btn: g.name });
      if (open && S.showNames) g.members.forEach((m) => chips.push({ t: resName(m.res), tip: `Version in ${m.wf.name || 'a workflow'}`, bd: '#8a5300', bg: '#fff8e6', fg: '#5c3b00' }));
    } }
  if (S.showAssets) stepRefs(st).forEach((r) => chips.push({ t: r.label, tip: `${r.kind}: ${r.label}`, bd: '#5b6fb0', bg: '#eef1fb', fg: '#26356b' }));
  countChips(st).forEach((c) => chips.push({ ...c, pop: true }));   // clicking one opens the questions / actions / notes window
  const names = new Set();
  const dataFrom = new Map(); if (S.showData) tagsWithRefs(st).forEach((from, t) => { names.add(t); dataFrom.set(t, from); });
  if (_followKeys && _followKeys.has(`${route.res.id}|${st.id}`) && _followName) names.add(_followName);
  // data tags get their own room, so references and counts cannot push them out of sight
  const dataChips = [...names].map((t) => ({ t, tip: dataFrom.get(t) ? `Data: ${t}, from ${dataFrom.get(t)}` : `Data: ${t}`, bd: '#e0b84a', bg: '#fff7d6', fg: '#6b4000' }));
  const DATA_LIM = 6;
  if (!chips.length && !dataChips.length) return '';
  const shown = chips.slice(0, lim).concat(dataChips.slice(0, DATA_LIM)), more = (chips.length - Math.min(chips.length, lim)) + Math.max(0, dataChips.length - DATA_LIM);
  return `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;">${shown.map((c) => `<${c.btn ? `button type="button" data-fm2="ver-toggle" data-g="${esc(c.btn)}"` : c.pop ? `button type="button" data-fm2="item-pop" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}" aria-label="${esc(c.tip)}. Click to open."` : 'span'} title="${esc(c.tip)}${c.pop ? '. Click to open.' : ''}" style="${c.btn || c.pop ? 'cursor:pointer;font:inherit;font-size:10px;' : ''}display:inline-flex;padding:1px 7px;border-radius:99px;font-size:10px;font-weight:700;border:1px solid ${c.bd};background:${c.bg};color:${c.fg};overflow-wrap:anywhere;max-width:100%;">${esc(c.t)}</${c.btn || c.pop ? 'button' : 'span'}>`).join('')}${more > 0 ? `<span style="font-size:10px;font-weight:700;color:#4a5a68;">+${more} more</span>` : ''}</div>`;
}
function treeCard(route, st, others, apps, owners) {
  const on = isSel(route, st.id);
  const hit = !!(_followKeys && _followKeys.has(`${route.res.id}|${st.id}`));
  return `<div role="button" tabindex="0" data-fm2="step" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}"${route.via ? ` data-via-res="${esc(route.via.resId)}" data-via-step="${esc(route.via.stepId)}" data-via-target="${esc(route.via.targetId)}"` : ''}
      style="box-sizing:border-box;cursor:pointer;padding:7px 10px;border-radius:8px;border:${on ? '2px solid var(--accent)' : hit ? '2px solid #b7791f' : '1px solid #b7c3cc'};background:${on ? '#e6f4fb' : hit ? '#fff4d6' : '#ffffff'};color:#14212b;font-size:12px;line-height:15px;overflow-wrap:anywhere;">
    ${apps.length ? `<div style="font-size:11px;color:#4a5a68;">${apps.map(esc).join(' &middot; ')}</div>` : ''}
    <div style="display:flex;gap:6px;align-items:flex-start;">${st.milestone ? msFlag(st) : ''}<span>${esc(st.name || 'Untitled step')}</span>${st.milestone ? msTag(st) : ''}</div>
    ${others.length ? `<div style="margin-top:4px;font-size:10px;font-weight:700;color:#0b6f99;display:flex;gap:4px;align-items:flex-start;">${ICON('link', 11)}<span>Same step as ${others.map((m) => `${esc(m.step.name || 'Untitled step')} (${esc(resName(m.res))})`).join('; ')}</span></div>` : ''}
    ${cardChips(route, st)}
    ${owners.length ? `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;">${owners.slice(0, 2).map((o) => `<span style="display:inline-flex;padding:1px 7px;border-radius:99px;font-size:10px;font-weight:700;background:#e0eefa;color:#1f6fb5;">${esc(o)}</span>`).join('')}${owners.length > 2 ? `<span style="font-size:10px;font-weight:700;color:#4a5a68;">+${owners.length - 2}</span>` : ''}</div>` : ''}
    ${subCardHtml(route, st, !!S.subOpen[`${route.res.id}|${st.id}`], ICON)}
  </div>`;
}

function stepRow(route, f, opt = {}) {
  const st = f.step; const on = isSel(route, st.id);
  const grp = sameMembers(route.res, st); const others = grp ? grp.filter((m) => m.step !== st) : [];
  const apps = [...new Set([stepApp(st), ...others.map((m) => stepApp(m.step))].filter(Boolean))];
  const owners = S.showWho ? ownersOf(st) : [];
  if (opt.tree) return treeCard(route, st, others, apps, owners);
  return `<div role="button" tabindex="0" data-fm2="step" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}"
      style="margin-left:${opt.tree ? 0 : Math.min(f.depth, 6) * 14}px;margin-top:${opt.tree ? 0 : 6}px;padding:7px 9px;border-radius:8px;cursor:pointer;border:1px solid ${on ? 'var(--accent)' : 'var(--line)'};background:${on ? 'rgba(56,189,248,0.12)' : 'rgba(127,127,127,0.06)'};">
    ${f.rule && !opt.tree ? `<div style="font-size:10px;font-weight:700;color:var(--accent);margin-bottom:3px;">${esc(f.rule)}</div>` : ''}
    <div style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;">
      ${st.milestone ? msFlag(st) : ''}<span style="min-width:0;overflow-wrap:anywhere;">${esc(st.name || 'Untitled step')}</span>${st.milestone ? msTag(st) : ''}
    </div>
    ${opt.tree ? '' : (() => { const cl = outLinks(route.res, f.step).filter((l) => l.cross); return cl.length ? `<div style="margin-top:4px;font-size:10px;font-weight:700;color:var(--accent);display:flex;align-items:center;gap:4px;">${ICON('corner-down-right', 11)}<span style="overflow-wrap:anywhere;">Continues to ${cl.map((c) => `${c.rule ? `${esc(c.rule)}: ` : ''}${esc(c.res ? resName(c.res) : 'a missing resource')}`).join(', ')}</span></div>` : ''; })()}
    ${others.length ? `<div style="margin-top:4px;font-size:10px;font-weight:700;color:var(--accent);display:flex;align-items:flex-start;gap:4px;">${ICON('link', 11)}<span style="overflow-wrap:anywhere;">Same step as ${others.map((m) => `${esc(m.step.name || 'Untitled step')} (${esc(resName(m.res))})`).join('; ')}</span></div>` : ''}
    ${(apps.length || owners.length) ? `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;">${apps.map((a) => `<span style="${CHIP}">${esc(a)}</span>`).join('')}${owners.slice(0, 2).map((o) => `<span style="${CHIP}">${esc(o)}</span>`).join('')}${owners.length > 2 ? `<span style="${CHIP}">+${owners.length - 2}</span>` : ''}</div>` : ''}
  </div>`;
}

function routeBody(route) {
  const flat = flatten(routeTree(route.res, false, hiddenOf(route)));
  if (!flat.length) return `<div style="font-size:11px;opacity:.7;margin-top:8px;">No steps yet.</div>`;
  return flat.map((f) => stepRow(route, f)).join('');
}

function routeHead(route, compact) {
  const on = isSel(route, null);
  return `<div role="button" tabindex="0" data-fm2="route" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}"
      style="cursor:pointer;display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;${on ? 'background:rgba(56,189,248,0.14);' : ''}">
    ${ICON('git-branch', 14)}
    <div style="min-width:0;flex:1;"><div style="font-size:13px;font-weight:800;overflow-wrap:anywhere;">${esc(resName(route.res))}</div>
    ${compact ? '' : `<div style="font-size:10px;opacity:.7;">${esc(route.res.type || 'Resource')}</div>`}</div>
  </div>`;
}

// A route drawn as a tree, top to bottom: each step above what follows it, a decision fanning out into its branches side by
// side with the condition on each, and a box at the end of a path that continues into another resource.
const TREE_LINE = '#8a9aa6';
// The hover "+" buttons are drawn as pseudo-elements of the step card (no extra elements per card, so large maps stay fast);
// a click on one is recognised by where it landed (addHit below).
const ADD_CSS = `#fm2-map .fm2-dim{opacity:.28;}
#fm2-map .fm2-hit{outline:2px solid #f2b400;outline-offset:2px;border-radius:10px;}
#fm2-map .fm2-active{outline:3px solid #e8590c;outline-offset:2px;}
#fm2-map [data-fm2="step"]{position:relative;}
#fm2-map [data-fm2="step"]::before,#fm2-map [data-fm2="step"]::after{content:"+";position:absolute;z-index:3;display:flex;align-items:center;justify-content:center;box-sizing:border-box;width:20px;height:20px;border-radius:99px;border:1px solid var(--line);background:var(--panel,#fff);color:var(--text-main);font-size:14px;font-weight:700;line-height:1;opacity:0;pointer-events:none;transition:opacity .12s;box-shadow:0 1px 3px rgba(0,0,0,.18);}
#fm2-map [data-fm2="step"]::before{top:-9px;right:24px;}
#fm2-map [data-fm2="step"]::after{right:-9px;top:50%;margin-top:-10px;}
#fm2-map [data-fm2="step"]:hover::before,#fm2-map [data-fm2="step"]:hover::after{opacity:1;pointer-events:auto;cursor:pointer;}`;
const TREE_CSS = `.fm2t-node{display:flex;flex-direction:column;align-items:center;position:relative;}
.fm2t-merge{display:flex;gap:24px;align-items:flex-start;justify-content:center;padding-top:48px;}
.fm2t-mt{position:relative;display:flex;flex-direction:column;align-items:center;}
.fm2t-msvg{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;}
.fm2t-msvg path{fill:none;stroke:${TREE_LINE};stroke-width:2;stroke-linecap:round;}
.fm2t-kids{display:flex;justify-content:center;position:relative;padding-top:16px;}
.fm2t-kids:before{display:none;}
.fm2t-kid{position:relative;padding:12px 12px 0;display:flex;flex-direction:column;align-items:center;}
.fm2t-kid:before,.fm2t-kid:after{display:none;}
.fm2t-svg{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;}
.fm2t-svg path{fill:none;stroke:${TREE_LINE};stroke-width:2;stroke-linecap:round;}
.fm2t-roots{display:flex;flex-direction:column;gap:16px;align-items:center;}
.fm2t-roots,.fm2t-kids,.fm2t-kid,.fm2t-node,.fm2t-merge,.fm2t-mt,.fm2t-node>[style*="margin-bottom:4px"],.fm2t-kid>[style*="margin-bottom:4px"]{pointer-events:none;}
.fm2t-node>[style*="margin-bottom:4px"]>*,.fm2t-kid>[style*="margin-bottom:4px"]>*{pointer-events:auto;}
#fm2-map [style*="flex:0 0 auto"][style*="padding:0 0 16px"],#fm2-map [style*="align-items:center;gap:6px;margin-bottom:4px"]{pointer-events:none;}
#fm2-map [style*="flex:0 0 auto"][style*="padding:0 0 16px"]>*:not(.fm2t-roots):not([style*="gap:6px;margin-bottom:4px"]),#fm2-map [style*="align-items:center;gap:6px;margin-bottom:4px"]>*{pointer-events:auto;}
.fm2t-kid>*:not(.fm2t-kids):not(.fm2t-node):not(.fm2t-kid):not(.fm2t-merge),.fm2t-node>*:not(.fm2t-kids):not(.fm2t-node):not(.fm2t-kid):not(.fm2t-merge),.fm2t-mt>*:not(.fm2t-kids):not(.fm2t-node):not(.fm2t-kid):not(.fm2t-merge):not(.fm2t-msvg){pointer-events:auto;}`;
const NODE_W = 200;
// The chip for a path that has no condition yet. Clicking it opens the step the path leaves, where the condition is typed.
const unnamed = (route, st) => `<button type="button" data-fm2="step" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}" title="Open this step to name each path" style="width:${NODE_W}px;box-sizing:border-box;min-height:40px;padding:4px 8px;border-radius:6px;border:1px dashed #8a5300;background:#fdf0d5;color:#5c3b00;font:inherit;font-size:12px;font-weight:600;font-style:italic;cursor:pointer;">Branch not named yet</button><div style="width:2px;height:16px;background:${TREE_LINE};"></div>`;

// A link into a version that was folded into a grouped card goes to the card's lead route, so one linked hook links the whole group.
function resolveLinkTarget(ctx, c) {
  if (!ctx || !c.res) return { target: null, res: c.res, step: c.step };
  const direct = ctx.routes.find((x) => String(x.res.id) === String(c.res.id));
  if (direct) return { target: direct, res: c.res, step: c.step };
  if (c.step && c.step.stepGroup) {
    const g = vGroupOf({ res: c.res }, c.step);
    const e = _gAll.get(String(c.step.stepGroup));
    if (g && g.folds && e) {
      const [leadRes, leadStep] = String(e.first).split('|');
      const target = ctx.routes.find((x) => String(x.res.id) === leadRes);
      if (target) return { target, res: target.res, step: (target.res.steps || []).find((x) => String(x.id) === leadStep) || null };
    }
  }
  return { target: null, res: c.res, step: c.step };
}
function treeBody(route, ctx) {
  const hide = hiddenOf(route);
  if (route.extraHide) route.extraHide.forEach((id) => hide.add(String(id)));
  if (route.scope) (route.res.steps || []).forEach((x) => { if (x && !route.scope.has(String(x.id))) hide.add(String(x.id)); });   // a link that enters partway shows only from there
  const tree = routeTree(route.res, false, hide);
  if (!tree.roots.length) return `<div style="font-size:11px;opacity:.7;margin-top:8px;">No steps yet.</div>`;
  const seen = new Set();
  // a step that splits into paths where every path is left off this route, so nothing follows it
  const stopPts = new Set();
  if (!route.extraHide && !route.scope) {
    const byStep = new Map();
    pathsOf(route.res, effOutFn, refSplitFn).forEach((p) => { if (!byStep.has(p.parentId)) byStep.set(p.parentId, []); byStep.get(p.parentId).push(p); });
    byStep.forEach((ps, sid) => { if (!hide.has(sid) && ps.every((p) => [...p.steps].every((x) => hide.has(String(x))))) stopPts.add(sid); });
  }
  const condKey = (st, target) => `${route.res.id}|${st.id}|${target}`;
  const STEM = `<div style="width:2px;height:16px;background:${TREE_LINE};"></div>`;
  const editor = (st, target, rule) => `<div style="width:${NODE_W}px;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;padding:8px;border-radius:8px;background:#fdf0d5;border:1px solid #8a5300;"><textarea id="fm2-cond-input" rows="2" aria-label="Condition wording" placeholder="For example: Moving forward" style="width:100%;box-sizing:border-box;resize:vertical;border:1px solid #c9a96a;border-radius:6px;padding:6px 8px;font:inherit;font-size:12px;color:#14212b;background:#fff;">${esc(rule)}</textarea><div style="display:flex;gap:6px;justify-content:flex-end;"><button type="button" data-fm2="cond-cancel" style="${BTN}padding:3px 8px;font-size:11px;color:#14212b;">Cancel</button><button type="button" data-fm2="cond-save" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}" data-target="${esc(target)}" style="${BTN}padding:3px 10px;font-size:11px;background:#0a7bbd;border-color:#0a7bbd;color:#fff;font-weight:700;">Save</button></div></div>${STEM}`;
  const label = (t, st, target) => `<button type="button" data-fm2="cond-edit" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}" data-target="${esc(target)}" title="Click to edit the wording" style="width:${NODE_W}px;box-sizing:border-box;min-height:40px;padding:4px 8px;border:0;border-radius:6px;background:#fdf0d5;color:#5c3b00;font:inherit;font-size:12px;font-weight:700;display:flex;align-items:center;justify-content:center;text-align:center;overflow-wrap:anywhere;cursor:pointer;">${esc(t)}</button>${STEM}`;
  const unnamedBtn = (st, target) => `<button type="button" data-fm2="cond-edit" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}" data-target="${esc(target)}" title="Click to name this path" style="width:${NODE_W}px;box-sizing:border-box;min-height:40px;padding:4px 8px;border-radius:6px;border:1px dashed #8a5300;background:#fdf0d5;color:#5c3b00;font:inherit;font-size:12px;font-weight:600;font-style:italic;cursor:pointer;">Branch not named yet</button>${STEM}`;

  // Paths whose steps and everything after them are the same are drawn once, however far apart they sit
  const sigMemo = new Map(); const norm = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const sig = (key, depth) => {
    const m = tree.info.get(key); if (!m || depth > 8) return `ref:${key}`;
    if (sigMemo.has(key)) return sigMemo.get(key);
    sigMemo.set(key, `loop:${key}`);
    const kidKeys = new Set(m.kids.map((x) => x.key));
    const parts = (m.edges || []).slice().map((e) => ({ ...e, nm: norm(((tree.info.get(e.key) || {}).step || {}).name) })).sort((a, b) => (`${a.rule}${a.nm}` < `${b.rule}${b.nm}` ? -1 : 1)).map((e) => `${norm(e.rule)}>${kidKeys.has(e.key) ? sig(e.key, depth + 1) : `ref:${norm(((tree.info.get(e.key) || {}).step || {}).name) || e.key}`}`);
    const cross = outLinks(route.res, m.step, route.wf.id).filter((l) => l.cross).map((l) => `x:${l.targetId}:${l.tag ? 't' : ''}${l.merge ? 'm' : ''}:${norm(l.rule)}:${l.delayValue || ''}${l.delayUnit || ''}`).sort();
    const out = [norm(m.step.name), norm(m.step.appName), (m.step.assignees || []).map((a) => a.name).join(','), parts.join('|'), cross.join('|')].join('~');
    sigMemo.set(key, out); return out;
  };
  const drawnSigs = new Map();
  const node = (key) => {
    seen.add(key);
    const n = tree.info.get(key);
    if (!n) return '';
    const kids = [];
    // A step that splits into two or more paths shows a chip on every path, like the mock-up. A path with no condition yet gets a
    // chip that opens this step, where each link's condition is set.
    const crossHere = outLinks(route.res, n.step, route.wf.id).filter((l) => l.cross).length;
    const movedHere = splitsFrom(route.wf, route.res.id).length ? effOutFn(n.step, route.res).filter((l) => { const ref = String(l.targetId); const k2 = refSplitFn(ref); return k2 >= 0 && ref.substring(0, k2) === String(route.res.id) && movedBy(route).has(ref.substring(k2 + 1)); }).length : 0;
    const lateEdges = (n.edges || []).filter((e) => !n.kids.some((k) => k.key === e.key) && tree.info.get(e.key)).length;
    const forks = n.kids.length + lateEdges + crossHere + movedHere > 1;
    // Two or more paths that each end by continuing into the same resource: draw that resource once, centred under them, and join
    // the last step of every path to it, instead of repeating it or tagging it out.
    const own = new Map(); let merged = false; const seenTargets = new Set();
    if (forks && n.kids.length > 1) {
      const found = new Map();   // target key -> { target, gk, entry link, branches:Set, tails:[{stepId, targetId}] }
      n.kids.forEach((k, bi) => {
        const seenB = new Set();
        const walk = (key) => {
          if (seenB.has(key)) return; seenB.add(key);
          const info = tree.info.get(key); if (!info) return;
          const cl = outLinks(route.res, info.step, route.wf.id).filter((l) => l.cross);
          if (!info.kids.length && cl.length === 1) {
            const c = cl[0]; const rt = resolveLinkTarget(ctx, c); const tg = rt.target;
            if (tg && c.merge && mDest(c, route.wf.id) === String(route.wf.id) && !c.tag && !(c.off || []).length && !ctx.drawn.has(tg.key) && !(ctx.merge && ctx.merge.has(tg.key))) {
              const entryId = rt.step ? String(rt.step.id) : '';
              const live = rt.res ? (rt.res.steps || []).filter((x) => x && !x.isArchived) : [];
              const firstShown = live.find((x) => !x.hideOnMap);
              const partial = !!(entryId && firstShown && live.findIndex((x) => String(x.id) === entryId) > live.indexOf(firstShown));
              if (!partial && !ctx.active.has(`${tg.key}>${entryId}`)) {
                const e = found.get(tg.key) || { target: tg, gk: `${tg.key}>${entryId}`, branches: new Set(), tails: [] };
                e.branches.add(bi); e.tails.push({ stepId: String(info.step.id), targetId: String(c.targetId) }); found.set(tg.key, e);
              }
            }
          }
          info.kids.forEach((kk) => walk(kk.key));
        };
        walk(k.key);
      });
      found.forEach((e, key) => { if (e.branches.size > 1) own.set(key, e); });
      if (own.size) { ctx.merge = ctx.merge || new Map(); own.forEach((e, key) => ctx.merge.set(key, { tails: new Set(e.tails.map((t) => t.stepId)) })); }
    }
    const lab = (rule, target) => (S.condEdit === condKey(n.step, target) ? editor(n.step, target, String(rule || '')) : String(rule || '').trim() ? label(rule, n.step, target) : forks ? unnamedBtn(n.step, target) : '');
    // Sibling paths whose steps and everything after them are the same are drawn once, with their names joined
    const groups = [];
    n.kids.forEach((k) => {
      const g = flattenOn() && !seen.has(k.key) ? groups.find((x) => x.sig === sig(k.key, 0) && x.sig.indexOf('loop:') < 0) : null;
      if (g) { g.rules.push(k.rule); g.others.push(k.key); } else groups.push({ k, rules: [k.rule], others: [], sig: seen.has(k.key) ? `seen:${k.key}` : sig(k.key, 0) });
    });
    groups.forEach(({ k: k0, rules, others }) => {
      const k = { ...k0, rule: [...new Set(rules.map((r) => String(r || '').trim()).filter(Boolean))].join(' / ') };
      others.forEach((o) => seen.add(o));
      if (flattenOn() && !seen.has(k.key) && (tree.info.get(k.key).edges || []).length) {
        const sg = sig(k.key, 0);
        const prev = sg.indexOf('loop:') < 0 ? drawnSigs.get(sg) : null;
        if (prev && prev !== k.key) {   // the same path was already drawn: point at it, and leave this copy's steps off the map
          const gone = (key) => { if (seen.has(key)) return; seen.add(key); (tree.info.get(key).kids || []).forEach((c) => gone(c.key)); (tree.info.get(key).after || []).forEach((c) => gone(c)); };
          gone(k.key);
          const t0 = tree.info.get(prev);
          kids.push(`<div class="fm2t-kid">${lab(k.rule, k.key)}<div style="font-size:10px;opacity:.7;max-width:${NODE_W}px;text-align:center;">${ICON('corner-down-left', 10)} same as ${esc(t0 ? (t0.step.name || 'Untitled step') : 'the path above')}, shown once</div></div>`);
          return;
        }
        if (sg.indexOf('loop:') < 0) drawnSigs.set(sg, k.key);
      }
      if (seen.has(k.key)) {
        const t = tree.info.get(k.key);
        kids.push(`<div class="fm2t-kid">${lab(k.rule, k.key)}<div style="font-size:10px;opacity:.7;max-width:${NODE_W}px;text-align:center;">${ICON('corner-down-left', 10)} carries on at ${esc(t ? (t.step.name || 'Untitled step') : 'an earlier step')}</div></div>`);
        return;
      }
      const wl = effOutFn(n.step, route.res).find((l) => String(l.targetId) === String(k.key));
      kids.push(`<div class="fm2t-kid">${lab(k.rule, k.key)}${waitTag(waitText(wl))}${node(k.key)}</div>`);
    });
    // A path that goes to a step the branches meet at (drawn further down) still shows here, saying where it carries on
    (n.edges || []).filter((e) => !n.kids.some((k) => k.key === e.key) && tree.info.get(e.key)).forEach((e) => {
      const t = tree.info.get(e.key);
      kids.push(`<div class="fm2t-kid">${lab(e.rule, e.key)}<div style="font-size:10px;opacity:.7;max-width:${NODE_W}px;text-align:center;">${ICON('corner-down-left', 10)} carries on at ${esc(t.step.name || 'Untitled step')}</div></div>`);
    });
    // Every path of this split is left off the route: ask whether the route really stops here, as the mock-up does.
    if (stopPts.has(String(n.step.id))) {
      const sure = ((route.wf.routeStops || {})[String(route.res.id)] || []).map(String).includes(String(n.step.id));
      if (!(sure && kids.length)) kids.push(sure   // a confirmed stop is only worth saying when no other path carries on from this step
        ? `<div class="fm2t-kid"><div style="width:${NODE_W}px;box-sizing:border-box;text-align:center;font-size:12px;font-weight:600;color:#4a5a68;">This route stops here</div></div>`
        : `<div class="fm2t-kid"><div style="width:${NODE_W}px;box-sizing:border-box;padding:8px;border:2px dashed #8a5300;border-radius:8px;background:#ffffff;color:#6b4000;font-size:12px;display:flex;flex-direction:column;gap:6px;">No path is selected here. Does this route stop here?
          <button type="button" data-fm2="stop-here" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-step="${esc(n.step.id)}" style="min-height:44px;border:1px solid #8a5300;border-radius:6px;background:#ffffff;color:#6b4000;font-weight:600;cursor:pointer;font:inherit;font-size:12px;">Yes, stop here</button></div></div>`);
    }
    const moved = splitsFrom(route.wf, route.res.id).length ? movedBy(route) : null;
    if (moved) effOutFn(n.step, route.res).forEach((l) => {   // a link into a step that moved to another workflow
      const ref = String(l.targetId); const k = refSplitFn(ref); if (k < 0 || ref.substring(0, k) !== String(route.res.id)) return;
      const to = moved.get(ref.substring(k + 1)); if (!to) return;
      const rl = String(l.rule || '').trim();
      kids.push(`<div class="fm2t-kid">${lab(rl, l.targetId)}<button type="button" data-fm2="jump" data-wf="${esc(to)}" data-splitout="${esc(`${route.wf.id}|${route.res.id}`)}" style="width:${NODE_W}px;box-sizing:border-box;padding:6px 8px;border-radius:8px;border:2px solid #8a5300;background:#fdf0d5;color:#5c3b00;font:inherit;font-size:12px;font-weight:700;cursor:pointer;">Continues in ${esc(wfLabel(to))}</button></div>`);
    });
    outLinks(route.res, n.step, route.wf.id).filter((l) => l.cross).forEach((c) => {
      // when the other resource is a route in this same workflow, it is drawn right below, joined by the line
      // Each link into a route draws its own copy when it enters partway or has its own path choice, or when another link already
      // drew the route, so two links into one route can follow different paths of it.
      const rt = resolveLinkTarget(ctx, c);
      const target = rt.target;
      const entryId = rt.step ? String(rt.step.id) : '';
      // Entering partway means entering after the first step that is drawn. A hidden Catch Hook is not drawn, so entering at it (or
      // at the first step drawn) is entering at the start of the route.
      const live = rt.res ? (rt.res.steps || []).filter((x) => x && !x.isArchived) : [];
      const firstShown = live.find((x) => !x.hideOnMap);
      const partial = !!(entryId && firstShown && live.findIndex((x) => String(x.id) === entryId) > live.indexOf(firstShown));
      const off = new Set((c.off || []).map(String));
      const gk = target ? `${target.key}>${entryId}` : '';
      // two links from one step into the same place (one of them through a step hidden on the map) draw it once
      const dk = target ? `${target.key}|${partial ? entryId : ''}|${c.tag ? 't' : ''}` : '';
      if (dk) { if (seenTargets.has(dk)) return; seenTargets.add(dk); }
      const mdest = target ? mDest(c, route.wf.id) : ''; const mg = target && ctx.merge && ctx.merge.get(mdest === String(route.wf.id) ? target.key : `${target.key}|${mdest}`);
      if (mg && !partial && !off.size && !c.tag && ((mg.tails && mg.tails.has(String(n.step.id))) || (mg.tailKeys && mg.tailKeys.has(`${route.res.id}|${n.step.id}`)))) {
        merged = true;   // keep the path's name under the step, then the lines join below it
        const lb = lab(c.rule, c.targetId) + waitTag(waitText(c)); if (lb) kids.push(`<div class="fm2t-kid" data-mtail="${esc(route.res.id)}|${esc(n.step.id)}">${lb}</div>`);
        return;
      }   // joined to the merged resource below
      let next = null;
      // a target that other paths merge into is drawn once, below them; a path that is not part of that merge just points to it
      if (target && !c.tag && !mg && !ctx.active.has(gk)) {
        if (!partial && !off.size && !ctx.drawn.has(target.key)) { next = { ...target, via: { resId: String(route.res.id), stepId: String(n.step.id), targetId: String(c.targetId) } }; ctx.drawn.add(target.key); }
        else {
          next = { ...target, key: `${gk}>${route.key}>${n.step.id}`, extraHide: off, via: { resId: String(route.res.id), stepId: String(n.step.id), targetId: String(c.targetId) } };
          if (partial) { next.scope = new Set([entryId, ...stepsAfter(rt.res, entryId)]); next.entry = rt.step; }
          ctx.touched.add(target.key);
        }
      }
      let nextHtml = '';
      if (next) { ctx.active.add(gk); nextHtml = routeFrame(next, ctx, true); ctx.active.delete(gk); }
      const dest = c.res ? tagDest(c) : '';
      const inner = c.tag && dest ? `${ICON('corner-down-right', 12)}<span style="overflow-wrap:anywhere;text-align:left;">Continues in ${esc(wfLabel(dest))}</span>` : `${ICON('corner-down-right', 12)}<span style="overflow-wrap:anywhere;text-align:left;">Continues to ${esc(c.res ? resName(c.res) : 'a resource that no longer exists')}${c.step ? ` &rsaquo; ${esc(c.step.name || 'Untitled step')}` : ''}${c.tag ? '<span style="display:block;font-size:11px;font-weight:600;margin-top:2px;">Not on the map yet.</span>' : ''}</span>`;
      const boxCss = `width:${NODE_W}px;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:2px solid #8a5300;background:#fdf0d5;font:inherit;font-size:12px;font-weight:700;color:#5c3b00;display:flex;gap:6px;align-items:flex-start;`;
      const box = c.tag && dest && c.res ? `<button type="button" data-fm2="jump-route" data-wf="${esc(dest)}" data-res="${esc(c.res.id)}" data-tagout="${esc(`${route.wf.id}|${route.res.id}|${n.step.id}`)}" style="${boxCss}cursor:pointer;">${inner}</button>` : `<div style="${boxCss}">${inner}</div>`;
      // joined by a line to the route below: no "Continues to" box, just the line (and the condition, if any)
      kids.push(next
        ? `<div class="fm2t-kid">${lab(c.rule, c.targetId)}${waitTag(waitText(c))}<div style="width:2px;height:16px;background:${TREE_LINE};"></div>${nextHtml}</div>`
        : `<div class="fm2t-kid">${lab(c.rule, c.targetId)}${waitTag(waitText(c))}${box}</div>`);
    });
    // The end of a path with nothing after it: a dashed box offers to continue into another resource.
    if (!kids.length && !merged) {
      kids.push(`<div class="fm2t-kid"><button type="button" data-fm2="add-link" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-step="${esc(n.step.id)}" style="width:${NODE_W}px;box-sizing:border-box;min-height:44px;border:2px dashed #0f6f68;border-radius:8px;background:#ffffff;color:#0f6f68;font:inherit;font-size:12px;font-weight:600;cursor:pointer;">+ Continue</button></div>`);
    }
    let mergeHtml = '';
    // Steps that several branches of this fork meet at are listed under the fork, after the branches: draw them there, joined to the last step of each branch
    const afterHtml = (n.after || []).filter((v) => !seen.has(v)).map((v) => {
      seen.add(v);
      const tails = []; tree.info.forEach((m) => { if (m.key !== v && m.kids.length === 0 && m.edges.some((e) => e.key === v)) tails.push(String(m.step.id)); });
      const html = node(v);
      return `<div class="fm2t-mt" ${tails.length ? `data-tails="${esc(tails.join(','))}"` : ''}>${html}</div>`;
    });
    if (afterHtml.length) mergeHtml += `<div class="fm2t-merge">${afterHtml.join('')}</div>`;
    if (own.size) {
      mergeHtml += `<div class="fm2t-merge">${[...own.values()].map((e) => {
        ctx.drawn.add(e.target.key); ctx.active.add(e.gk);
        const html = routeFrame({ ...e.target, via: { resId: String(route.res.id), stepId: e.tails[0].stepId, targetId: e.tails[0].targetId } }, ctx, true);
        ctx.active.delete(e.gk);
        return `<div class="fm2t-mt" data-tails="${esc([...new Set(e.tails.map((t) => t.stepId))].join(','))}">${html}</div>`;
      }).join('')}</div>`;
      own.forEach((e, key) => ctx.merge.delete(key));
    }
    return `<div class="fm2t-node"><div style="width:${NODE_W}px;">${stepRow(route, { step: n.step, depth: 0, rule: '' }, { tree: true })}</div>${kids.length ? `<div class="fm2t-kids">${kids.join('')}</div>` : ''}${mergeHtml}</div>`;
  };
  return `<div class="fm2t-roots" style="margin-top:10px;">${tree.roots.map((k) => (seen.has(k) ? '' : node(k))).join('')}</div>`;
}

// Print what is on the map right now, from a hidden frame so a popup blocker can't stop it.
const flattenOn = () => { try { return localStorage.getItem('fm2_flatten') !== '0'; } catch (e) { return true; } };
const mergeOn = () => { try { return localStorage.getItem('fv_merge_tails') !== '0'; } catch (e) { return true; } };
function printMap(orientation = 'landscape') {
  const map = document.getElementById('fm2-map');
  if (!map) throw new Error('There is no map on screen to print.');
  const rootEl = document.getElementById(ROOT_ID);
  if (!rootEl) throw new Error('The map is not open, so there is nothing to print.');
  const cs = window.getComputedStyle ? window.getComputedStyle(rootEl) : null;
  const css = [...document.querySelectorAll('style')].map((s) => s.textContent).filter((t) => /fm2/.test(t)).join('\n');
  const vars = '--text-main:#14212b;--text-dim:#55616c;--line:#c8d1d9;--panel:#ffffff;--accent:#0f6f68;--bg:#ffffff;';
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Flow map</title><style>${css}
    :root{${vars}} html,body{margin:0;background:#fff;color:#14212b;font-family:${(cs && cs.fontFamily) || 'system-ui,sans-serif'};-webkit-print-color-adjust:exact;print-color-adjust:exact;}
    #fm2-print{padding:12px;} #fm2-print *{overflow:visible !important;max-height:none !important;} @page{size:${orientation};margin:10mm;}
    #fm2-print [data-fm2="step"]::before,#fm2-print [data-fm2="step"]::after{display:none !important;} button{cursor:default;}</style></head><body><div id="fm2-print">${map.innerHTML}</div></body></html>`;
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true'); frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const doc = frame.contentWindow.document; doc.open(); doc.write(html); doc.close();
  setTimeout(() => { try {
    const el = doc.getElementById('fm2-print'), avail = (orientation === 'portrait' ? 794 : 1123) - 76;
    if (el && el.scrollWidth > avail) el.style.zoom = String(Math.max(0.2, avail / el.scrollWidth));   // shrink to the page width
    frame.contentWindow.focus(); frame.contentWindow.print(); } finally { setTimeout(() => frame.remove(), 60000); } }, 400);
}

// Board, List and Steps print through the library's own printout (the same one the old map used).
function printOld(view) {
  const fn = window.OL && window.OL.printFlowMap;
  if (typeof fn !== 'function') throw new Error('The printout is not loaded, so it cannot be printed. Refresh the page and try again.');
  fn(view);
}

// Export the steps on screen (the chosen stage, or all) as a CSV file.
function exportCsv(model) {
  const list = S.stage === '__all' || S.stage === '__overview' ? model.stageList : model.stageList.filter((sg) => String(sg.stage.id) === String(S.stage));
  const rows = [['Stage', 'Workflow', 'Resource', 'Step number', 'Step', 'App', 'Assigned to', 'Questions, actions and notes', 'Assets']];
  list.forEach((sg) => sg.workflows.forEach(({ wf, routes }) => routes.forEach((r) => (r.res.steps || []).forEach((st, i) => {
    const items = itemsOf(st).map((it) => `${it.kind}${it.done ? ' (done)' : ''}: ${it.text}${it.who ? ` [${it.who}${it.due ? `, due ${it.due}` : ''}]` : ''}`).join(' | ');
    rows.push([sg.stage.name || '', wf.name || '', resName(r.res), i + 1, st.name || '', stepApp(st), S.showWho ? ownersOf(st).join(', ') : '', items, assetsOf(st).map((a) => a.name || 'Untitled').join(' | ')]);
  }))));
  if (rows.length === 1) throw new Error('There are no steps to export here.');
  const q = (v) => { let s = String(v == null ? '' : v); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = '\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n');
  const url = window.URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `flow-map-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => window.URL.revokeObjectURL(url), 5000);
  S.notice = `Exported ${rows.length - 1} steps to a CSV file.`; draw();
}

// The hover box for questions, actions and notes: sits beside the step card it belongs to.
function itemPopHtml() {
  const p = S.itemPop; if (!p) return '';
  const res = (project().resources || []).find((r) => String(r.id) === String(p.resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(p.stepId)); if (!st) return '';
  const FIELD = 'width:100%;box-sizing:border-box;min-height:40px;background:transparent;border:1px solid var(--line);border-radius:8px;padding:9px 11px;color:var(--text-main);font:inherit;font-size:13px;', SEC = '', LBL = '';
  return `<div id="fm2-itempop" role="dialog" aria-label="Questions, actions and notes" style="position:fixed;z-index:60;width:380px;max-width:calc(100vw - 16px);box-sizing:border-box;background:var(--panel);color:inherit;border:1px solid var(--line);border-radius:14px;box-shadow:0 12px 36px rgba(20,33,43,.28);">
    <div style="display:flex;align-items:flex-start;gap:8px;padding:14px 16px;border-bottom:1px solid var(--line);"><div style="flex:1;min-width:0;"><div style="font-size:15px;font-weight:800;overflow-wrap:anywhere;">${esc(st.name || 'Untitled step')}</div><div style="font-size:12px;opacity:.7;overflow-wrap:anywhere;">${esc(resName(res))}</div></div>
      <button type="button" data-fm2="item-pop-close" aria-label="Close" style="${BTN}padding:3px 6px;">${ICON('x', 14)}</button></div>
    ${stepItemsHtml(res, st, S, { ICON, BTN, CHIP, FIELD, SEC, LBL })}</div>`;
}
function placeItemPop() {
  const pop = document.getElementById('fm2-itempop'); const p = S.itemPop; if (!pop || !p) return;
  const card = [...document.querySelectorAll('#fm2-map [data-fm2="step"]')].find((c) => c.dataset.res === String(p.resId) && c.dataset.step === String(p.stepId));
  const vw = window.innerWidth || 1200, vh = window.innerHeight || 800, w = pop.offsetWidth || 380, h = pop.offsetHeight || 300;
  const r = card ? card.getBoundingClientRect() : { left: 40, right: 40, top: 80, width: 0 };
  let left = r.right + 8; if (left + w > vw - 8) left = Math.max(8, r.left - w - 8);
  let top = Math.min(Math.max(8, r.top), Math.max(8, vh - h - 8));
  pop.style.left = left + 'px'; pop.style.top = top + 'px';
}

// The head of a route in the tree: its name centred, with Collapse / Expand on a route that continues from another.
function treeHead(r, nested, folded) {
  const on = isSel(r, null);
  return `<div id="fm2-route-${esc(r.wf.id)}-${esc(r.res.id)}" style="scroll-margin-top:110px;display:flex;flex-direction:column;align-items:center;gap:6px;margin-bottom:4px;">
    <div role="button" tabindex="0" data-fm2="route" data-wf="${esc(r.wf.id)}" data-res="${esc(r.res.id)}" style="cursor:pointer;max-width:240px;text-align:center;padding:4px 10px;border-radius:8px;${on ? 'background:rgba(56,189,248,0.18);' : ''}">
      <div style="font-size:12px;font-weight:700;line-height:17px;overflow-wrap:anywhere;color:${nested ? '#0a4f4a' : 'var(--text-main)'};">${esc(resName(r.res))}</div>
      <div style="font-size:11px;color:${nested ? '#4a5a68' : 'inherit'};opacity:${nested ? 1 : 0.7};">${esc(r.res.type || 'Resource')}</div></div>
    ${splitsInto(r.wf, r.res.id).map(({ from }) => `<button type="button" data-fm2="jump" data-wf="${esc(from.id)}" data-splitin="${esc(`${from.id}|${r.res.id}`)}" style="padding:6px 10px;border-radius:8px;border:2px solid #8a5300;background:#fdf0d5;color:#5c3b00;font:inherit;font-size:12px;font-weight:700;cursor:pointer;">Continued from ${esc(wfLabel(from.id))}</button>`).join('')}
    ${nested || splitsInto(r.wf, r.res.id).length ? '' : (_tagIn.get(String(r.res.id)) || []).filter((x) => x.destWf === String(r.wf.id)).map((x, i, a) => `<button type="button" data-fm2="jump-route" data-wf="${esc(x.wfId)}" data-res="${esc(x.resId)}" data-tagin="${esc(`${x.wfId}|${x.resId}|${x.step.id}`)}" title="Jump to where this is tagged out" style="max-width:240px;padding:6px 10px;border-radius:8px;border:2px solid #8a5300;background:#fdf0d5;color:#5c3b00;font:inherit;font-size:12px;font-weight:700;cursor:pointer;overflow-wrap:anywhere;">Continued from ${esc(wfLabel(x.wfId))}${a.filter((y) => y.wfId === x.wfId).length > 1 ? ` &rsaquo; ${esc(resName(x.res))} &rsaquo; ${esc(x.step.name || 'Untitled step')}` : ''}</button>`).join('')}
    ${!r.res.isDraft && (r.res.steps || []).some(Boolean) ? `<button type="button" data-fm2="draft" data-res="${esc(r.res.id)}" title="Make an editable draft copy in Frame-out. The original is not changed." style="${BTN}padding:3px 10px;background:#ffffff;color:#14212b;border-color:#b7c3cc;">Draft a version</button>` : ''}
    ${r.entry ? `<div style="font-size:11px;font-weight:700;color:#0b6f99;">Enters at ${esc(r.entry.name || 'Untitled step')}</div>` : ''}
    ${nested ? `<button type="button" data-fm2="fold" data-key="${esc(r.key)}" style="${BTN}padding:3px 10px;background:#ffffff;color:#14212b;border-color:#b7c3cc;">${folded ? 'Expand' : 'Collapse'}</button>` : ''}</div>`;
}

// Only a route that continues from another is framed, as in the mock-up; a route that starts a workflow stands without a frame.
function routeFrame(r, ctx, nested = false) {
  const folded = nested && !!S.fold[r.key];
  return `<div style="flex:0 0 auto;box-sizing:border-box;${nested && S.showFrames ? 'border:2px solid #0f6f68;border-radius:12px;background:#f3faf9;color:#14212b;padding:16px;' : 'padding:0 0 16px;'}min-width:${NODE_W + (nested && S.showFrames ? 32 : 0)}px;">${treeHead(r, nested, folded)}${folded ? '' : treeBody(r, ctx)}</div>`;
}

function workflowBlock(stage, w, view) {
  const head = `<div id="fm2-wf-${esc(w.wf.id)}" style="position:sticky;top:44px;z-index:6;display:flex;align-items:center;gap:12px;min-height:44px;margin:8px 0 14px;padding:0 12px;border-radius:8px;background:#e1f1ef;color:#0a4f4a;"><div style="position:sticky;left:12px;display:flex;align-items:center;gap:12px;">
      <span style="font-size:14px;font-weight:700;">${esc(w.wf.name || 'Workflow')}</span>
      <span style="font-size:11px;font-weight:700;padding:1px 8px;border-radius:99px;background:#ffffff;">${w.routes.length} ${w.routes.length === 1 ? 'route' : 'routes'}</span>
      <button type="button" data-fm2="add-route" data-wf="${esc(w.wf.id)}" style="min-height:32px;border:0;background:transparent;color:#0a4f4a;font:inherit;font-size:12px;font-weight:600;text-decoration:underline;cursor:pointer;">+ Add route</button></div></div>`;
  if (!w.routes.length) return head + `<div style="font-size:12px;opacity:.65;">No routes in this workflow yet.</div>`;
  if (view === 'list') {
    return head + w.routes.map((r) => `<div style="margin:0 0 14px 6px;padding-left:10px;border-left:2px solid var(--accent);">${routeHead(r, true)}${routeBody(r)}</div>`).join('');
  }
  // A route that another route in this workflow continues into is drawn under that route, not beside it.
  const ctx = { routes: w.routes, drawn: new Set(), touched: new Set(), active: new Set() };
  const drawBase = (r) => { const f0 = (r.res.steps || []).find((x) => x && !x.isArchived); const g = `${r.key}>${f0 ? f0.id : ''}`; ctx.active.add(g); const h = routeFrame(r, ctx); ctx.active.delete(g); return h; };
  const targeted = new Set();
  w.routes.forEach((r) => (r.res.steps || []).forEach((st) => {
    if (!st || st.isArchived || hiddenOf(r).has(String(st.id))) return;
    outLinks(r.res, st, w.wf.id).filter((l) => l.cross && l.res && !l.tag).forEach((l) => { const t = resolveLinkTarget({ routes: w.routes }, l).target; if (t && t !== r) targeted.add(String(t.res.id)); });
  }));
  // Routes that end by continuing into the same route, from different routes: draw it once, centred under all of them
  const wfMerge = new Map();
  w.routes.forEach((r) => (r.res.steps || []).forEach((st) => {
    if (!st || st.isArchived || st.hideOnMap || hiddenOf(r).has(String(st.id))) return;
    const ol = outLinks(r.res, st, w.wf.id); const cl = ol.filter((l) => l.cross);
    if (cl.length !== 1 || ol.length !== 1) return;
    const c = cl[0]; const rt = resolveLinkTarget({ routes: w.routes }, c); const tg = rt.target;
    if (!tg || tg === r || !c.merge || c.tag || (c.off || []).length || !c.res) return;
    const entryId = rt.step ? String(rt.step.id) : '';
    const live = rt.res ? (rt.res.steps || []).filter((x) => x && !x.isArchived) : [];
    const firstShown = live.find((x) => !x.hideOnMap);
    if (entryId && firstShown && live.findIndex((x) => String(x.id) === entryId) > live.indexOf(firstShown)) return;
    const dest = mDest(c, w.wf.id); const mk = dest === String(w.wf.id) ? tg.key : `${tg.key}|${dest}`;
    const e = wfMerge.get(mk) || { target: tg, dest, mk, gk: `${tg.key}>${entryId}`, routes: new Set(), tails: [] };
    e.routes.add(r.key); e.tails.push({ resId: String(r.res.id), stepId: String(st.id), targetId: String(c.targetId) }); wfMerge.set(mk, e);
  }));
  const mergedTargets = [...wfMerge.values()].filter((e) => e.routes.size > 1);
  mergedTargets.forEach((e) => { if (e.dest === String(w.wf.id)) ctx.drawn.add(e.target.key); ctx.merge = ctx.merge || new Map(); ctx.merge.set(e.mk, { tailKeys: new Set(e.tails.map((t) => `${t.resId}|${t.stepId}`)) }); });
  const frames = [];
  w.routes.forEach((r) => {
    if (targeted.has(String(r.res.id)) || ctx.drawn.has(r.key)) return;
    ctx.drawn.add(r.key); frames.push(drawBase(r));
  });
  // drawn before the loop-only routes below, so a route they continue into is drawn under them and not again on its own
  const wmHtml = mergedTargets.length ? `<div class="fm2t-wm" style="display:flex;gap:40px;justify-content:center;align-items:flex-start;padding-top:56px;">${mergedTargets.map((e) => {
    let html;
    if (e.dest === String(w.wf.id)) {
      ctx.active.add(e.gk);
      html = routeFrame({ ...e.target, via: { resId: e.tails[0].resId, stepId: e.tails[0].stepId, targetId: e.tails[0].targetId } }, ctx, true);
      ctx.active.delete(e.gk);
    } else {   // merging into a copy in another workflow: one shared box that jumps there
      html = `<button type="button" data-fm2="jump-route" data-wf="${esc(e.dest)}" data-res="${esc(e.target.res.id)}" style="width:${NODE_W}px;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:2px solid #8a5300;background:#fdf0d5;font:inherit;font-size:12px;font-weight:700;color:#5c3b00;display:flex;gap:6px;align-items:flex-start;cursor:pointer;">${ICON('corner-down-right', 12)}<span style="overflow-wrap:anywhere;text-align:left;">Continues in ${esc(wfLabel(e.dest))}</span></button>`;
    }
    return `<div class="fm2t-mt" data-wtails="${esc(e.tails.map((t) => `${t.resId}|${t.stepId}`).join(','))}">${html}</div>`;
  }).join('')}</div>` : '';
  w.routes.forEach((r) => { if (!ctx.drawn.has(r.key) && !ctx.touched.has(r.key)) { ctx.drawn.add(r.key); frames.push(drawBase(r)); } });   // routes that continue into each other in a loop
  const wrap = (inner) => (wmHtml ? `<div class="fm2t-wbody" style="position:relative;">${inner}${wmHtml}</div>` : inner);
  const shape = S.shape;
  if (typeof shape === 'number' && shape >= 1) {   // up to N routes in a row; the rest drop to the next row
    const rows = []; for (let i = 0; i < frames.length; i += shape) rows.push(frames.slice(i, i + shape));
    return head + wrap(rows.map((row) => `<div style="display:flex;gap:40px;align-items:flex-start;width:max-content;min-width:100%;padding-bottom:18px;">${row.join('')}</div>`).join(''));
  }
  if (shape === 'auto') return head + wrap(`<div style="display:flex;flex-wrap:wrap;gap:24px 40px;align-items:flex-start;padding-bottom:10px;">${frames.join('')}</div>`);   // as many as fit the window, then wrap
  return head + wrap(`<div style="display:flex;gap:40px;align-items:flex-start;width:max-content;min-width:100%;padding-bottom:10px;">${frames.join('')}</div>`);
}

function overview(model) {
  const cards = model.stageList.map((sg) => {
    const routes = sg.workflows.reduce((n, w) => n + w.routes.length, 0);
    return `<button type="button" data-fm2="stage" data-stage="${esc(sg.stage.id)}" style="${BTN}flex-direction:column;align-items:flex-start;padding:14px 16px;width:100%;height:100%;box-sizing:border-box;justify-content:flex-start;text-align:left;">
      <span style="font-size:14px;font-weight:800;">${esc(sg.stage.name)}</span>
      <span style="font-size:11px;opacity:.75;">${sg.workflows.length} ${sg.workflows.length === 1 ? 'workflow' : 'workflows'}, ${routes} ${routes === 1 ? 'route' : 'routes'}</span>
      ${sg.workflows.map((w) => `<span style="font-size:11px;opacity:.9;">${esc(w.wf.name || 'Workflow')} (${w.routes.length})</span>`).join('')}
    </button>`;
  }).join('');
  return `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));grid-auto-rows:1fr;gap:14px;margin-top:14px;">${cards || '<div style="font-size:12px;">No stages yet. Add them with Stages &amp; workflows on the current map.</div>'}</div>
    <div style="margin-top:18px;font-size:12px;"><b>${model.unplaced.length}</b> ${model.unplaced.length === 1 ? 'resource is' : 'resources are'} not on the map yet.</div>`;
}

let _views = null;
const views = () => _views || (_views = createViews({ resName, showWho: () => S.showWho, esc, ICON, CHIP, isSel, stepApp, ownersOf, routeTree, flatten, effOut: (st, r) => effOutKeep(st, r), stepsOf: routeSteps, refSplit: (r) => OL()._refSplitIdx(r) }));

// ---- Timeline controls: mark milestones, set timings, width --------------------------------------------------------------------
function timelineBar(list) {
  const pill = (kind, text, on) => `<button type="button" data-fm2="${kind}" aria-pressed="${on}" style="${BTN}${on ? BTN_ON : ''}">${text}</button>`;
  const marked = [];
  list.forEach((sg) => sg.workflows.forEach((w) => w.routes.forEach((r) => routeSteps(r).forEach((st) => { if (st.milestone && !marked.some((m) => m.res === r.res && m.st === st)) marked.push({ res: r.res, st }); }))));
  const help = S.tlMode === 'time' ? 'Click a step to set, change or remove the wait before it.' : S.tlMode === 'mark' ? 'Click any step to make it a milestone. Click it again to remove it.' : 'Each column holds what happens from that milestone until the next one.';
  return `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:12px;">
      <span role="group" aria-label="Timeline width" style="display:inline-flex;gap:6px;">${pill('tl-wide-off', 'Collapsed', !S.tlWide)}${pill('tl-wide-on', 'Expanded', !!S.tlWide)}</span>
      ${pill('tl-mark', S.tlMode === 'mark' ? 'Done marking milestones' : 'Mark milestones', S.tlMode === 'mark')}
      ${pill('tl-time', S.tlMode === 'time' ? 'Done setting timings' : 'Set timings', S.tlMode === 'time')}</div>
    <div style="margin-top:6px;font-size:12px;opacity:.8;">${help}</div>
    ${S.tlMode === 'mark' && marked.length ? `<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:10px;">${marked.map((m) => `<div style="flex:1 1 280px;display:flex;flex-direction:column;gap:4px;font-size:12px;"><div style="opacity:.75;">${esc(m.st.name || 'Untitled step')}</div>
      <div style="display:flex;gap:6px;"><input type="text" data-fm2="tl-mname" data-res="${esc(m.res.id)}" data-step="${esc(m.st.id)}" value="${esc(m.st.milestoneName || m.st.name || '')}" placeholder="Short milestone name" aria-label="Milestone name for ${esc(m.st.name || 'this step')}" style="flex:1;min-width:0;box-sizing:border-box;background:transparent;border:1px solid var(--line);border-radius:8px;padding:8px 10px;color:var(--text-main);font:inherit;font-size:13px;">
      <button type="button" data-fm2="tl-mremove" data-res="${esc(m.res.id)}" data-step="${esc(m.st.id)}" style="${BTN}">Remove</button></div></div>`).join('')}</div>` : ''}`;
}
// every link that leads into a step of the same resource: [{ fromId, fromName, targetId, link }]
function incomingLinks(res, st) {
  const out = []; const me = `${res.id}-${st.id}`;
  (res.steps || []).forEach((p) => { if (!p || p.isArchived || String(p.id) === String(st.id)) return;
    effOutKeep(p, res).forEach((l) => { if (String(l.targetId) === me) out.push({ fromId: p.id, fromName: p.name || 'Untitled step', targetId: l.targetId, link: l }); }); });
  return out;
}
function timingHtml() {
  const t = S.tlTiming; const res = (project().resources || []).find((r) => String(r.id) === String(t.resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(t.stepId));
  const ins = st ? incomingLinks(res, st) : [];
  const rows = ins.map((x) => `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:10px;border:1px solid var(--line);border-radius:8px;">
      <div style="flex:1 1 220px;font-size:13px;font-weight:600;overflow-wrap:anywhere;">After ${esc(x.fromName)}</div>
      <input type="text" inputmode="decimal" data-fm2="tl-amount" data-res="${esc(res.id)}" data-from="${esc(x.fromId)}" data-target="${esc(x.targetId)}" value="${esc(x.link.delayValue == null ? '' : x.link.delayValue)}" placeholder="No set length" aria-label="Wait length" style="width:120px;box-sizing:border-box;background:transparent;border:1px solid var(--line);border-radius:8px;padding:8px 10px;color:var(--text-main);font:inherit;font-size:13px;">
      <select data-fm2="tl-unit" data-res="${esc(res.id)}" data-from="${esc(x.fromId)}" data-target="${esc(x.targetId)}" aria-label="Wait unit" style="${BTN}">${WAIT_UNITS.map((u) => `<option value="${u}"${(x.link.delayUnit || 'days') === u ? ' selected' : ''}>${u}</option>`).join('')}</select>
      <button type="button" data-fm2="tl-amount-clear" data-res="${esc(res.id)}" data-from="${esc(x.fromId)}" data-target="${esc(x.targetId)}" style="${BTN}">Remove timing</button></div>`).join('');
  return `<div data-fm2="tl-time-bg" style="position:absolute;inset:0;z-index:5;background:rgba(0,0,0,0.5);padding:24px;box-sizing:border-box;display:flex;justify-content:center;align-items:flex-start;">
    <div role="dialog" aria-label="Set timing" style="width:100%;max-height:100%;overflow:auto;box-sizing:border-box;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:18px;display:flex;flex-direction:column;gap:10px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;"><div style="font-size:16px;font-weight:800;">Timing before &ldquo;${esc(st ? st.name || 'this step' : 'this step')}&rdquo;</div><button type="button" data-fm2="tl-time-close" style="${BTN}">${ICON('x', 13)} Done</button></div>
      <div style="font-size:12px;opacity:.8;">The wait sits on the link into this step. Change it and click away to save.</div>
      ${S.error ? `<div role="alert" style="padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#ef4444;font-size:12px;">${esc(S.error)}</div>` : ''}
      ${rows || '<div style="font-size:12px;">Nothing leads into this step in its own resource, so there is no wait to set. Link a step to it first.</div>'}</div></div>`;
}

function mapHtml(model) {
  if (S.view === 'items') return itemsViewHtml(model, S, { ICON, BTN });
  if (S.view === 'data') return dataHtml(dataModel(project()), S);
  if (S.stage === '__overview') return overview(model);
  const list = S.stage === '__all' ? model.stageList : model.stageList.filter((sg) => String(sg.stage.id) === String(S.stage));
  if (S.view === 'timeline') return timelineBar(list) + views().timelineHtml(list, { wide: S.tlWide });
  if (S.view === 'lanes') return views().lanesHtml(list);
  // The stage header stays at the top of the map until the next stage starts, and the workflow header stays under it until the next workflow.
  const html = list.map((sg) => `<div><div style="position:sticky;top:0;z-index:7;display:flex;align-items:center;box-sizing:border-box;height:44px;margin:18px 0 8px;padding:0 12px;border-radius:8px;background:#14212b;color:#ffffff;font-size:14px;font-weight:700;"><span style="position:sticky;left:12px;">${esc(sg.stage.name)}</span></div>` + sg.workflows.map((w) => `<div>${workflowBlock(sg.stage, w, S.view)}</div>`).join('') + `</div>`).join('');
  return html || `<div style="margin-top:24px;font-size:12px;">Nothing to show here yet.</div>`;
}

function panelHtml(model) {
  if (!S.sel) return `<div style="padding:18px;font-size:12px;opacity:.75;">Select a route or a step to see it here.</div>`;
  const route = findRoute(model, S.sel.wfId, S.sel.resId);
  if (!route) return `<div style="padding:18px;font-size:12px;color:#ef4444;">That route is no longer on the map.</div>`;
  const res = route.res;
  const crumb = (stepName) => `<div style="display:flex;align-items:center;gap:6px;font-size:11px;font-weight:700;opacity:.8;flex-wrap:wrap;">
      <span>Route</span>${stepName != null ? `${ICON('chevron-right', 11)}<span style="overflow-wrap:anywhere;">Step</span>` : ''}
      <span style="flex:1"></span><button type="button" data-fm2="close-panel" aria-label="Close panel" style="${BTN}padding:3px 7px;">${ICON('x', 12)}</button></div>`;

  if (S.sel.stepId == null) {
    const flat = flatten(routeTree(res, false, hiddenOf(route)));
    const key = `${route.wf.id}|${res.id}`;
    const armed = S.confirmRemove === key;
    return `<div style="padding:16px;display:flex;flex-direction:column;gap:12px;">
      ${crumb(null)}
      <div style="font-size:16px;font-weight:800;overflow-wrap:anywhere;">${esc(resName(res))}</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;"><span style="${CHIP}">${esc(res.type || 'Resource')}</span><span style="${CHIP}">${esc(route.stage.name)}</span><span style="${CHIP}">${esc(route.wf.name || 'Workflow')}</span><span style="${CHIP}">${(res.steps || []).length} steps</span></div>
      <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;">Steps</div>
      <div>${flat.map((f) => `<div role="button" tabindex="0" data-fm2="step" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" data-step="${esc(f.step.id)}" style="margin-left:${Math.min(f.depth, 6) * 12}px;padding:5px 8px;font-size:12px;cursor:pointer;border-radius:6px;">${esc(f.step.name || 'Untitled step')}</div>`).join('') || '<div style="font-size:12px;opacity:.7;">No steps yet.</div>'}</div>
      ${(() => {
        const nm = (id) => { const x = (res.steps || []).find((y) => String(y.id) === String(id)); return x ? (x.name || 'Untitled step') : 'a step'; };
        const outs = splitsFrom(route.wf, res.id).map((r) => `<div style="display:flex;align-items:center;gap:8px;font-size:12px;"><span style="flex:1;min-width:0;overflow-wrap:anywhere;">From &ldquo;${esc(nm(r.stepId))}&rdquo; onward continues in ${esc(wfLabel(r.toWf))}</span><button type="button" data-fm2="unsplit" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" data-step="${esc(r.stepId)}" style="${BTN}">Remove this move point</button></div>`);
        const ins = splitsInto(route.wf, res.id).map(({ from, rec }) => `<div style="display:flex;align-items:center;gap:8px;font-size:12px;"><span style="flex:1;min-width:0;overflow-wrap:anywhere;">Continued from ${esc(wfLabel(from.id))}, from &ldquo;${esc(nm(rec.stepId))}&rdquo;</span><button type="button" data-fm2="unsplit" data-wf="${esc(from.id)}" data-res="${esc(res.id)}" data-step="${esc(rec.stepId)}" style="${BTN}">Remove this move point</button></div>`);
        return outs.length || ins.length ? `<div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;">Split across workflows</div>${outs.join('')}${ins.join('')}` : `<div style="font-size:12px;opacity:.75;">To split this route across workflows, click a step and choose Move from here.</div>`;
      })()}
      ${pathsPanel(route)}
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        <button type="button" data-fm2="open-resource" data-res="${esc(res.id)}" style="${BTN}">${ICON('external-link', 13)} Open full resource</button>
        <button type="button" data-fm2="swap-start" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" style="${BTN}">${ICON('replace', 13)} Change starting resource</button>
        <button type="button" data-fm2="place-move" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" style="${BTN}">${ICON('move-right', 13)} Move route</button>
        <button type="button" data-fm2="place-copy" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" style="${BTN}">${ICON('copy', 13)} Copy to workflow</button>
        <button type="button" data-fm2="remove-route" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" style="${BTN}${armed ? 'background:#ef4444;border-color:#ef4444;color:#fff;' : ''}">${ICON('trash-2', 13)} ${armed ? 'Click again to remove from this workflow' : 'Remove route from the map'}</button>
      </div>
      <div style="font-size:11px;opacity:.7;">Removing only takes the resource out of ${esc(route.wf.name || 'this workflow')}. The resource and its steps stay in the library.</div>
    </div>`;
  }

  const st = (res.steps || []).find((x) => String(x.id) === String(S.sel.stepId));
  if (!st) return `<div style="padding:18px;font-size:12px;color:#ef4444;">That step no longer exists.</div>`;
  const fromZap = !!st.zap;   // Zapier-owned settings stay read-only
  const FIELD = 'width:100%;box-sizing:border-box;min-height:40px;background:transparent;border:1px solid var(--line);border-radius:8px;padding:9px 11px;color:var(--text-main);font:inherit;font-size:13px;';
  const SEC = 'margin-top:10px;padding-top:14px;border-top:1px solid var(--line);font-size:13px;font-weight:800;';
  const LBL = 'font-size:12px;font-weight:700;opacity:.9;';
  return `<div style="padding:20px;display:flex;flex-direction:column;gap:14px;font-size:13px;">
    ${crumb(st.name || '')}
    <div style="font-size:11px;opacity:.75;overflow-wrap:anywhere;">${esc(resName(res))}</div>
    <button type="button" data-fm2="back" style="${BTN}align-self:flex-start;">${ICON('arrow-left', 13)} Back to route</button>
    ${(() => { const v = S.sel.via; if (!v) return ''; const vr = (project().resources || []).find((r) => String(r.id) === String(v.resId)); const vs = vr && (vr.steps || []).find((x) => String(x.id) === String(v.stepId)); if (!vs) return '';
      return `<div style="padding:12px;border:1px solid #b7791f;border-radius:10px;background:#fff4d6;color:#4a3000;display:flex;flex-direction:column;gap:8px;font-size:12px;"><div>This step is drawn through the link from <b>${esc(resName(vr))} &rsaquo; ${esc(vs.name || 'Untitled step')}</b>. Which paths show here is set on that link, so each place this route appears can show different paths.</div><button type="button" data-fm2="via-open" style="${BTN}align-self:flex-start;">Choose the paths shown here</button></div>`; })()}
    <label for="fm2-name" style="${LBL}">Name${fromZap ? ' (set by Zapier, read-only)' : ''}</label>
    <input id="fm2-name" type="text" value="${esc(st.name || '')}" ${fromZap ? 'readonly' : ''} style="${FIELD}${fromZap ? 'opacity:.7;' : ''}">
    ${res.isManual ? `<label for="fm2-manual-edit-notes" style="${LBL}">Notes</label>
    <textarea id="fm2-manual-edit-notes" rows="3" placeholder="What the person does, and anything they should know" style="${FIELD}resize:vertical;">${esc(st.description || '')}</textarea>` : ''}
    <label for="fm2-owners" style="${LBL}">Responsible party</label>
    <input id="fm2-owners" type="text" list="fm2-people" value="${esc(ownersOf(st).join(', '))}" placeholder="Who does this step? Separate several with commas" style="${FIELD}">
    <datalist id="fm2-people">${(() => { const o = []; (project().resources || []).forEach((r) => (r.steps || []).forEach((x) => ownersOf(x).forEach((n) => { if (!o.includes(n)) o.push(n); }))); return o.map((n) => `<option value="${esc(n)}"></option>`).join(''); })()}</datalist>
    <label for="fm2-app" style="${LBL}">Application${fromZap ? ' (taken from the Zap unless you change it)' : ''}</label>
    <input id="fm2-app" type="text" list="fm2-apps" value="${esc(stepApp(st))}" placeholder="Which app is this step in?" style="${FIELD}">
    <datalist id="fm2-apps">${(() => { const o = []; (project().resources || []).forEach((r) => (r.steps || []).forEach((x) => { const a = stepApp(x); if (a && !o.includes(a)) o.push(a); })); return o.sort().map((n) => `<option value="${esc(n)}"></option>`).join(''); })()}</datalist>
    ${actionsHtml(route, res, st, { FIELD, SEC, LBL })}
    ${stepAssetsHtml(res, st, S, project, { ICON, BTN, CHIP, FIELD, SEC, LBL })}
    ${subEditorHtml(res, st, { ICON, FIELD, SEC, LBL })}
    ${tagsOf(st).length ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">${tagsOf(st).map((t) => `<span style="${CHIP}background:#fff7d6;color:#6b4000;">${esc(t)}</span>`).join('')}</div>` : ''}
    <div style="${SEC}">What happens next</div>
    ${outLinks(res, st, S.sel.wfId).map((l) => {
      const ok = (k) => `${k}|${st.id}|${l.targetId}`;
      const isOpen = (k) => !!S.openUI[ok(k)];
      const toggle = (k, t) => `<button type="button" data-fm2="open-toggle" data-key="${esc(ok(k))}" aria-expanded="${isOpen(k)}" style="${BTN}padding:5px 10px;flex-shrink:0;">${isOpen(k) ? 'Done' : t}</button>`;
      const label = l.cross ? `${esc(resName(l.res))}${l.step ? ` &rsaquo; ${esc(l.step.name || 'Untitled step')}` : ''}` : esc(l.step ? (l.step.name || 'Untitled step') : l.targetId);
      const locked = false;   // the wording can always be edited by hand
      return `<div style="display:flex;flex-direction:column;gap:12px;padding:14px;border:1px solid var(--line);border-radius:10px;background:rgba(127,127,127,0.05);">
        <div style="display:flex;align-items:flex-start;gap:8px;font-size:13px;font-weight:700;line-height:1.35;">${l.cross ? ICON('corner-down-right', 12) : ICON('arrow-right', 12)}<span style="min-width:0;flex:1;overflow-wrap:anywhere;">${label}</span>
          ${l.cross ? `<button type="button" data-fm2="remove-link" data-target="${esc(l.targetId)}" aria-label="Remove this link" style="${BTN}padding:3px 7px;">${ICON('x', 12)}</button>` : ''}</div>
        <div style="display:flex;flex-direction:column;gap:5px;"><label for="fm2-rule-${esc(l.targetId)}" style="${LBL}">Condition (optional)</label>
          <input id="fm2-rule-${esc(l.targetId)}" type="text" data-fm2="link-rule" data-target="${esc(l.targetId)}" value="${esc(l.rule || '')}" ${locked ? 'readonly' : ''} placeholder="${locked ? 'Set by Zapier' : 'For example: Moving forward'}" style="${FIELD}${locked ? 'opacity:.7;' : ''}"></div>
        ${l.cross || !l.step ? '' : (() => {
          // Inside a copy of a route, what shows is also cut by the link that draws the copy, so the box reads and sets that link's paths.
          const v = S.sel && S.sel.via; const vr = v && (project().resources || []).find((r) => String(r.id) === String(v.resId)); const vs = vr && (vr.steps || []).find((x) => String(x.id) === String(v.stepId));
          const vl = vs && outLinks(vr, vs).find((x) => String(x.targetId) === String(v.targetId));
          if (vl) {
            const off = new Set((vl.off || []).map(String)); const on = !off.has(String(l.step.id)) && !manualHidden(route).has(String(l.step.id));
            return `<label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;"><input type="checkbox" data-fm2="link-cut-via" data-src-res="${esc(v.resId)}" data-src-step="${esc(v.stepId)}" data-via-target="${esc(v.targetId)}" data-path="${esc(`${st.id}>${l.step.id}`)}" ${on ? 'checked' : ''}> Show what follows in this copy</label>`;
          }
          return `<label style="display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;"><input type="checkbox" data-fm2="link-cut" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" data-target="${esc(l.targetId)}" ${manualHidden(route).has(String(l.step.id)) ? '' : 'checked'}> Show what follows on this route</label>`;
        })()}
        ${(() => {
          const anchored = !!l.delayAnchor;
          const sel = (field, opts, cur, label) => `<select data-fm2="link-wait" data-field="${field}" data-target="${esc(l.targetId)}" aria-label="${label}" style="${FIELD}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
          const sum = waitText(l) || 'No wait';
          return `<div role="group" aria-label="Wait on this link" style="display:flex;flex-direction:column;gap:10px;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;"><div style="min-width:0;overflow-wrap:anywhere;"><span style="${LBL}">Wait: </span><span>${esc(sum)}</span></div>${toggle('wait', 'Edit wait')}</div>
            ${isOpen('wait') ? `<div style="display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:8px;border:1px solid var(--line);">
              <div style="display:flex;flex-direction:column;gap:5px;"><span style="${LBL}">Counts from</span>${sel('when', [['next', 'After the previous step'], ['before', 'Before an event'], ['after', 'After an event']], anchored ? l.delayAnchor : 'next', 'When the wait counts from')}</div>
              <div style="display:flex;gap:10px;align-items:flex-end;">
                <div style="display:flex;flex-direction:column;gap:5px;flex:1 1 50%;min-width:0;"><label for="fm2-wv-${esc(l.targetId)}" style="${LBL}">How long</label><input id="fm2-wv-${esc(l.targetId)}" type="text" inputmode="decimal" data-fm2="link-wait" data-field="value" data-target="${esc(l.targetId)}" value="${esc(l.delayValue || '')}" placeholder="Blank = no set length" style="${FIELD}"></div>
                <div style="display:flex;flex-direction:column;gap:5px;flex:1 1 50%;min-width:0;"><span style="${LBL}">Unit</span>${sel('unit', WAIT_UNITS.map((u) => [u, u]), l.delayUnit || 'days', 'Unit')}</div></div>
              ${anchored ? `<div style="display:flex;flex-direction:column;gap:5px;"><label for="fm2-we-${esc(l.targetId)}" style="${LBL}">Event name</label><input id="fm2-we-${esc(l.targetId)}" type="text" list="fm2-events" autocomplete="off" data-fm2="link-wait" data-field="event" data-target="${esc(l.targetId)}" value="${esc(l.delayAnchorName || '')}" placeholder="Pick an event or type its name" style="${FIELD}"><datalist id="fm2-events">${eventOptions()}</datalist><span style="font-size:11px;opacity:.7;">Events on this map come first. Type to search by name, or enter any name.</span></div>` : ''}</div>` : ''}</div>`;
        })()}
        ${l.cross && l.res ? (() => {
          const live = (l.res.steps || []).filter((x) => x && !x.isArchived);
          const paths = pathsOf(l.res, effOutFn, refSplitFn);
          const startId = live[0] ? String(live[0].id) : '';
          // the start of the resource and its first step are the same place: only the "start" line shows as chosen
          const opt = (id, t, isStart) => `<option value="${esc(id)}" ${l.step && String(l.step.id) === String(id) && (isStart || String(id) !== startId) ? 'selected' : ''}>${esc(t)}</option>`;
          const curView = (l.res.views || []).find((v) => String(v.id) === l.viewId);
          const hiddenN = (l.off || []).length;
          const sum = `Enters at "${l.step ? (l.step.name || 'Untitled step') : 'the start'}". ${curView ? `View: ${curView.name}.` : 'This link only.'} ${hiddenN ? `${hiddenN} ${hiddenN === 1 ? 'step' : 'steps'} left out.` : 'All paths run.'}`;
          return `<div style="display:flex;flex-direction:column;gap:10px;">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;"><div style="min-width:0;overflow-wrap:anywhere;"><span style="${LBL}">Where it enters and which paths run: </span><span>${esc(sum)}</span></div>${toggle('more', 'Change')}</div>
            ${isOpen('more') ? `<div style="display:flex;flex-direction:column;gap:12px;padding:12px;border-radius:8px;border:1px solid var(--line);">
              <label style="display:flex;flex-direction:column;gap:5px;${LBL}">Enters ${esc(resName(l.res))} at
                <select data-fm2="link-entry" data-target="${esc(l.targetId)}" aria-label="Where this link enters the other resource" style="${FIELD}font-weight:400;">
                  ${live[0] ? `<optgroup label="Start">${opt(live[0].id, 'The start of the resource', true)}</optgroup>` : ''}
                  ${paths.length ? `<optgroup label="A path">${paths.map((p) => opt(p.targetId, `${'  '.repeat(p.depth)}${p.name}`)).join('')}</optgroup>` : ''}
                  <optgroup label="A specific step">${live.map((x, i) => opt(x.id, `${i + 1}. ${x.name || 'Untitled step'}`)).join('')}</optgroup>
                </select></label>
              ${viewBlock(res, st, l)}
              ${pathsPanel({ wf: route.wf, res: l.res }, { srcRes: res.id, srcStep: st.id, targetRef: l.targetId, off: new Set((l.off || []).map(String)), locked: viewLocked(l) })}</div>` : ''}</div>`;
        })() : ''}
        ${wfsOf(res.id).length > 1 ? `<label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;cursor:pointer;"><input type="checkbox" data-fm2="link-scope" data-target="${esc(l.targetId)}" ${l.onlyWf ? 'checked' : ''} style="margin-top:2px;"> <span>Only in this copy<span style="display:block;font-size:11px;opacity:.75;">This step is repeated on the map. Tick to keep this next step out of its other copies.</span></span></label>` : ''}
        ${l.cross ? `<label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;cursor:pointer;"><input type="checkbox" data-fm2="link-merge" data-target="${esc(l.targetId)}" ${l.merge ? 'checked' : ''} style="margin-top:2px;"> <span>Merge branches<span style="display:block;font-size:11px;opacity:.75;">Draw ${esc(resName(l.res))} once, centred under every path that ends by continuing into it with this ticked. Joins the last step of each path to it. Ticking it turns Tag out only off for this place.</span></span></label>${l.cross && l.merge && wfsOf(l.res.id).length > 1 ? `<label style="display:flex;flex-direction:column;gap:4px;font-size:13px;">Which copy does it merge into?<select data-fm2="link-mergewf" data-target="${esc(l.targetId)}" style="padding:6px 8px;border-radius:8px;border:1px solid #b7c3cc;font:inherit;">${wfsOf(l.res.id).map((w) => `<option value="${esc(w)}" ${w === mDest(l, S.sel.wfId) ? 'selected' : ''}>${esc(wfLabel(w))}</option>`).join('')}</select></label>` : ''}` : ''}
        ${l.cross ? `<label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;cursor:pointer;"><input type="checkbox" data-fm2="link-tag" data-target="${esc(l.targetId)}" ${l.tag ? 'checked' : ''} style="margin-top:2px;"> <span>Tag out only: point to ${esc(resName(l.res))} without drawing its steps here<span style="display:block;font-size:11px;opacity:.75;">Use this for a hand-off to a resource in another stage. Unticked, its steps are drawn under this one.</span></span></label>` : ''}${l.cross && l.tag && wfsOf(l.res.id).length > 1 ? `<label style="display:flex;flex-direction:column;gap:4px;font-size:13px;">Which copy does it point to?<select data-fm2="link-tagwf" data-target="${esc(l.targetId)}" style="padding:6px 8px;border-radius:8px;border:1px solid #b7c3cc;font:inherit;">${wfsOf(l.res.id).map((w) => `<option value="${esc(w)}" ${w === tagDest(l) ? 'selected' : ''}>${esc(wfLabel(w))}</option>`).join('')}</select></label>` : ''}
      </div>`;
    }).join('') || '<div style="font-size:12px;opacity:.7;">Nothing yet. This step ends here.</div>'}
    ${addNextHtml(route, res, st, { FIELD, LBL })}
    <div style="font-size:11px;opacity:.7;">An edit here changes the step itself, so it shows everywhere this step appears.</div>
  </div>`;
}


// ---- named groups of the same step in several systems ---------------------------------------------------------------------
// A group is still the set of steps joined by step.sameAs. Its name is kept on the step that leads it (step.sameName); a group
// that has a name but only one step so far is a group that other steps can join.
const groupLabel = (root) => String(root.step.sameName || '').trim() || (root.step.name || 'Untitled step');
function groupsAll() {
  const ix = sameIndex(), out = [];
  ix.members.forEach((m, rk) => out.push({ ref: rk, root: m[0], count: m.length, name: groupLabel(m[0]) }));
  (project().resources || []).forEach((r) => (r.steps || []).forEach((st) => {
    if (st && !st.isArchived && st.sameName && !st.sameAs && !ix.members.has(stepRef(r, st))) out.push({ ref: stepRef(r, st), root: { res: r, step: st }, count: 1, name: groupLabel({ res: r, step: st }) });
  }));
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
function groupOf(res, st) {
  const ix = sameIndex(); const rk = ix.of.get(stepRef(res, st));
  if (rk) return groupsAll().find((g) => g.ref === rk) || null;
  return st.sameName && !st.sameAs ? groupsAll().find((g) => g.ref === stepRef(res, st)) || null : null;
}
async function joinGroup(resId, stepId, rootRef) {
  const t = stepAt(rootRef), me = stepAt(`${resId}-${stepId}`);
  if (!t) throw new Error('Could not join: that group no longer exists.');
  if (!me) throw new Error('Could not join: this step no longer exists.');
  const had = me.step.sameName;
  await setSame(resId, stepId, t.res.id, t.step.id);
  if (had !== undefined && me.step.sameAs) { delete me.step.sameName; try { await save(); } catch (e) { me.step.sameName = had; throw e; } }
}
async function createGroup(resId, stepId, name) {
  const me = stepAt(`${resId}-${stepId}`);
  if (!me) throw new Error('Could not create the group: this step no longer exists.');
  const text = String(name || '').trim().slice(0, 80);
  if (!text) throw new Error('Type a name for the new group first.');
  if (me.step.sameAs) throw new Error('This step is already in a group. Leave that group first.');
  if (groupsAll().some((g) => g.name.toLowerCase() === text.toLowerCase())) throw new Error('A group with that name already exists. Choose it from the list instead.');
  const before = me.step.sameName;
  me.step.sameName = text;
  try { await save(); } catch (e) { if (before === undefined) delete me.step.sameName; else me.step.sameName = before; _same = null; throw e; }
  _same = null;
}
async function leaveGroup(resId, stepId) {
  const me = stepAt(`${resId}-${stepId}`); if (!me) throw new Error('Could not leave the group: this step no longer exists.');
  const grp = sameMembers(me.res, me.step);
  const named = !me.step.sameAs && !grp && me.step.sameName;
  if (!grp && !me.step.sameAs && !named) throw new Error('This step is not in a group.');
  const touched = []; const snap = (st) => { if (!touched.some((x) => x[0] === st)) touched.push([st, st.sameAs, st.sameName]); };
  if (named) { snap(me.step); delete me.step.sameName; }
  else if (me.step.sameAs) { snap(me.step); delete me.step.sameAs; }
  else {   // I lead the group: the next step takes over, and the name goes with it
    const rest = grp.filter((m) => m.step !== me.step), lead = rest[0];
    snap(lead.step); rest.slice(1).forEach((m) => snap(m.step)); snap(me.step);
    if (me.step.sameName) { lead.step.sameName = me.step.sameName; delete me.step.sameName; }
    delete lead.step.sameAs; rest.slice(1).forEach((m) => { m.step.sameAs = stepRef(lead.res, lead.step); });
  }
  try { await save(); } catch (e) { touched.reverse().forEach(([st, a, n]) => { if (a === undefined) delete st.sameAs; else st.sameAs = a; if (n === undefined) delete st.sameName; else st.sameName = n; }); _same = null; throw e; }
  _same = null;
}

// ---- milestones ----------------------------------------------------------------------------------------------------------
// The milestone flag takes its family's color, and a small tag names the type (and detail) when one is set.
const msFlag = (st) => { const t = window.OL.milestoneTypeOf && window.OL.milestoneTypeOf(st); return t ? `<span style="color:${window.OL.milestoneColor(t)};display:inline-flex;">${ICON('flag', 12)}</span>` : ICON('flag', 12); };
const msTag = (st) => (window.OL.milestoneTagHtml ? window.OL.milestoneTagHtml(st) : '');
const milestoneNames = () => [...new Set((project().resources || []).flatMap((r) => (r.steps || []).filter((x) => x && !x.isArchived && x.milestone).map((x) => String(x.milestoneName || x.name || '').trim())).filter(Boolean))].sort((a, b) => a.localeCompare(b));
async function setMilestone(resId, stepId, name) {   // name = null removes it
  const res = (project().resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not save the milestone: that step was not found.');
  const before = [st.milestone, st.milestoneName];
  const beforeType = [st.milestoneType, st.milestoneSub];
  if (name === null) { st.milestone = false; delete st.milestoneName; delete st.milestoneType; delete st.milestoneSub; }
  else {
    const text = String(name || '').trim();
    if (!text) throw new Error('Type a name for the milestone first.');
    st.milestone = true; if (text === (st.name || '')) delete st.milestoneName; else st.milestoneName = text;
  }
  try { await save(); } catch (e) {
    st.milestone = before[0]; if (before[1] === undefined) delete st.milestoneName; else st.milestoneName = before[1];
    if (beforeType[0] === undefined) delete st.milestoneType; else st.milestoneType = beforeType[0];
    if (beforeType[1] === undefined) delete st.milestoneSub; else st.milestoneSub = beforeType[1];
    throw e;
  }
}
async function setMilestoneType(resId, stepId, typeId, sub) {
  const res = (project().resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not save the milestone type: that step was not found.');
  if (!st.milestone) throw new Error('Make this step a milestone first.');
  const before = [st.milestoneType, st.milestoneSub];
  if (typeId !== undefined) { if (typeId) st.milestoneType = typeId; else delete st.milestoneType; delete st.milestoneSub; }
  if (sub !== undefined) { if (sub) st.milestoneSub = sub; else delete st.milestoneSub; }
  try { await save(); } catch (e) {
    if (before[0] === undefined) delete st.milestoneType; else st.milestoneType = before[0];
    if (before[1] === undefined) delete st.milestoneSub; else st.milestoneSub = before[1];
    throw e;
  }
}

// ---- the Actions and "What happens next" blocks of the step panel ---------------------------------------------------------------
function actionsHtml(route, res, st, { FIELD, SEC, LBL }) {
  const k = (n) => `${n}|${res.id}|${st.id}`;
  const open = (n) => !!S.openUI[k(n)];
  const pill = (n, icon, text, on) => `<button type="button" data-fm2="open-toggle" data-key="${esc(k(n))}" aria-expanded="${open(n)}" aria-pressed="${on}" style="${BTN}${open(n) ? 'border-color:var(--accent);' : ''}${on ? 'background:rgba(56,189,248,0.14);' : ''}">${ICON(icon, 13)} ${text}</button>`;
  const grp = groupOf(res, st), others = (sameMembers(res, st) || []).filter((m) => m.step !== st);
  const g = stepGraph(res), sid = String(st.id);
  const moved = splitsFrom(route.wf, res.id).find((r) => String(r.stepId) === sid);
  const canSplit = !g.entries.includes(sid) && g.preds.get(sid) && !moved && !splitsInto(route.wf, res.id).length;
  const groups = groupsAll();
  const ms = milestoneNames();
  const box = 'display:flex;flex-direction:column;gap:10px;padding:12px;border-radius:8px;border:1px solid var(--line);';
  const sel = (id, cur, first, opts, extra) => `<select id="${id}" aria-label="${esc(first)}" style="${FIELD}"><option value="">${esc(first)}</option>${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}${extra || ''}</select>`;
  const creating = (n) => !!S.openUI[`${n}-new|${res.id}|${st.id}`];
  const groupBox = open('group') ? `<div style="${box}">
      ${grp ? `<div style="font-size:13px;overflow-wrap:anywhere;"><span style="${LBL}">In group: </span><b>${esc(grp.name)}</b> (${grp.count} ${grp.count === 1 ? 'step' : 'steps'})</div>
        ${others.map((m) => `<div style="padding:6px 8px;border:1px solid var(--line);border-radius:8px;font-size:12px;overflow-wrap:anywhere;"><b>${esc(m.step.name || 'Untitled step')}</b><div style="opacity:.75;">${esc(resName(m.res))}${stepApp(m.step) ? ` &middot; ${esc(stepApp(m.step))}` : ''}</div></div>`).join('')}
        <button type="button" data-fm2="same-remove" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}align-self:flex-start;">${ICON('unlink', 13)} Leave group</button>` : ''}
      <label style="display:flex;flex-direction:column;gap:5px;${LBL}">${grp ? 'Move to another group' : 'Add to a group'}
        ${sel('fm2-group-pick', grp ? grp.ref : '', 'Choose a group', groups.filter((x) => !grp || x.ref !== grp.ref).map((x) => [x.ref, `${x.name} (${x.count} ${x.count === 1 ? 'step' : 'steps'})`]), '<option value="__new">+ New group...</option>')}</label>
      ${creating('group') ? `<div style="display:flex;gap:8px;"><input id="fm2-group-new" type="text" maxlength="80" placeholder="New group name" aria-label="New group name" style="${FIELD}"><button type="button" data-fm2="group-create" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}flex-shrink:0;">Create group</button></div>` : ''}</div>` : '';
  const msBox = open('ms') ? `<div style="${box}">
      ${st.milestone ? `<div style="font-size:13px;overflow-wrap:anywhere;"><span style="${LBL}">Milestone: </span><b>${esc(st.milestoneName || st.name || 'Untitled step')}</b> (shown on the Timeline)</div>
        <label style="display:flex;flex-direction:column;gap:5px;${LBL}">Milestone type
          <select id="fm2-ms-type" aria-label="Milestone type" style="${FIELD}">${window.OL.milestoneTypeOptionsHtml(st)}</select></label>
        ${window.OL.milestoneSubOptionsHtml(st) ? `<select id="fm2-ms-sub" aria-label="Milestone detail" style="${FIELD}">${window.OL.milestoneSubOptionsHtml(st)}</select>` : ''}
        <button type="button" data-fm2="ms-types" style="${BTN}align-self:flex-start;">Edit milestone types</button>
        <button type="button" data-fm2="ms-remove" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}align-self:flex-start;">${ICON('x', 13)} Remove milestone</button>` : ''}
      <label style="display:flex;flex-direction:column;gap:5px;${LBL}">${st.milestone ? 'Use another milestone name' : 'Set as a milestone'}
        ${sel('fm2-ms-pick', '', 'Choose a milestone', ms.filter((n) => !st.milestone || n !== (st.milestoneName || st.name)).map((n) => [n, n]), '<option value="__new">+ New milestone...</option>')}</label>
      ${creating('ms') ? `<div style="display:flex;gap:8px;"><input id="fm2-ms-new" type="text" maxlength="80" placeholder="Milestone name" aria-label="Milestone name" value="${esc(st.name || '')}" style="${FIELD}"><button type="button" data-fm2="ms-create" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}flex-shrink:0;">Save milestone</button></div>` : ''}</div>` : '';
  return `<div style="${SEC}">Actions</div>
    <div style="display:flex;flex-wrap:wrap;gap:8px;">
      ${pill('group', 'link', 'Group with Another Step', !!grp)}
      ${canSplit ? `<button type="button" data-fm2="split-start" data-wf="${esc(route.wf.id)}" data-res="${esc(res.id)}" data-step="${esc(st.id)}" data-name="${esc(st.name || '')}" style="${BTN}">${ICON('split', 13)} Move to Another Workflow</button>` : `<button type="button" disabled title="The first step of a route cannot be a move point, and a route that is already split cannot be split again here." style="${BTN}opacity:.5;cursor:default;">${ICON('split', 13)} Move to Another Workflow</button>`}
      ${pill('ms', 'flag', st.milestone ? 'Milestone' : 'Set as Milestone', !!st.milestone)}</div>
    ${groupBox}${msBox}`;
}

function addNextHtml(route, res, st, { FIELD, LBL }) {
  const k = (n) => `${n}|${res.id}|${st.id}`;
  const open = !!S.openUI[k('next')], same = !!S.openUI[k('next-same')];
  const have = new Set(outLinks(res, st).filter((l) => !l.cross).map((l) => String(l.step && l.step.id)));
  const opts = (res.steps || []).filter((x) => x && !x.isArchived && String(x.id) !== String(st.id) && !have.has(String(x.id)));
  return `<div style="display:flex;flex-direction:column;gap:10px;">
    <button type="button" data-fm2="open-toggle" data-key="${esc(k('next'))}" aria-expanded="${open}" aria-label="Add a next step" title="Add a next step" style="${BTN}align-self:flex-start;min-width:44px;min-height:44px;justify-content:center;">${ICON(open ? 'x' : 'plus', 16)}</button>
    ${open ? `<div style="display:flex;flex-wrap:wrap;gap:8px;">
      <button type="button" data-fm2="open-toggle" data-key="${esc(k('next-same'))}" aria-expanded="${same}" ${opts.length ? '' : 'disabled'} style="${BTN}${same ? 'border-color:var(--accent);' : ''}${opts.length ? '' : 'opacity:.5;cursor:default;'}">${ICON('arrow-right', 13)} Step in Same Resource</button>
      <button type="button" data-fm2="add-link" data-wf="${esc(S.sel.wfId)}" data-res="${esc(res.id)}" data-step="${esc(st.id)}" style="${BTN}">${ICON('corner-down-right', 13)} Another Resource</button></div>
      ${same && opts.length ? `<label style="display:flex;flex-direction:column;gap:5px;${LBL}">Which step in this resource?
        <select data-fm2="link-same" aria-label="Add another next step in this resource" style="${FIELD}font-weight:400;"><option value="">Choose a step</option>${opts.map((x) => `<option value="${esc(x.id)}">${esc(x.name || 'Untitled step')}</option>`).join('')}</select></label>` : ''}` : ''}</div>`;
}

const viewLocked = (l) => !!(l.viewId && l.res && viewUsers(l.res, l.viewId).length > 1 && !S.allViews[l.viewId]);

// The view of the other resource this link uses: pick a saved one, save the current choice as one, or (when several links share
// it) choose how to edit it.
function viewBlock(res, st, l) {
  const views = l.res.views || [];
  const A = `data-src-res="${esc(res.id)}" data-src-step="${esc(st.id)}" data-target="${esc(l.targetId)}"`;
  const cur = views.find((v) => String(v.id) === l.viewId);
  const users = cur ? viewUsers(l.res, cur.id) : [];
  const locked = viewLocked(l);
  const dup = cur && views.filter((v) => v.name === cur.name).length > 1;
  const FIELD2 = 'box-sizing:border-box;background:transparent;border:1px solid var(--line);border-radius:8px;padding:7px 9px;color:var(--text-main);font:inherit;font-size:12px;';
  return `<div style="display:flex;flex-direction:column;gap:6px;">
    <label style="display:flex;flex-direction:column;gap:3px;font-size:11px;font-weight:700;opacity:.85;">View of ${esc(resName(l.res))}
      <select data-fm2="link-view" ${A} aria-label="View of the other resource" style="${FIELD2}width:100%;"><option value="">This link only</option>${views.map((v) => `<option value="${esc(v.id)}" ${String(v.id) === l.viewId ? 'selected' : ''}>${esc(v.name)}</option>`).join('')}</select></label>
    ${dup ? '<div style="font-size:11px;color:#8a5300;">Another view of this resource has the same name.</div>' : ''}
    ${views.length ? `<button type="button" data-fm2="open-toggle" data-key="${esc(`views|${l.res.id}`)}" aria-expanded="${!!S.openUI[`views|${l.res.id}`]}" style="${BTN}align-self:flex-start;">${S.openUI[`views|${l.res.id}`] ? 'Done' : 'Rename or delete views'}</button>${S.openUI[`views|${l.res.id}`] ? viewManagerHtml(l.res) : ''}` : ''}
    ${cur ? '' : `<div style="display:flex;gap:6px;"><input type="text" data-fm2="view-name" placeholder="Name these paths as a view" aria-label="View name" style="${FIELD2}flex:1;min-width:0;"><button type="button" data-fm2="view-save" ${A} style="${BTN}">Save view</button></div>`}
    ${locked ? `<div style="padding:8px;border:2px dashed #8a5300;border-radius:8px;font-size:12px;color:#6b4000;display:flex;flex-direction:column;gap:6px;">
        <div style="font-weight:700;">This view is used in more than one place:</div>
        ${users.map((u) => `<div style="overflow-wrap:anywhere;">${esc(resName(u.res))} &rsaquo; ${esc(u.step.name || 'Untitled step')}</div>`).join('')}
        <div>Choose how to edit it.</div>
        <div style="display:flex;flex-wrap:wrap;gap:6px;"><button type="button" data-fm2="view-all" data-view="${esc(l.viewId)}" style="${BTN}">Update everywhere</button><button type="button" data-fm2="view-copy" ${A} style="${BTN}">Save as a new view</button></div></div>` : (cur && users.length > 1 ? '<div style="font-size:11px;color:#8a5300;">Editing: changes apply everywhere this view is used.</div>' : '')}
  </div>`;
}

// ---- paths on a route ---------------------------------------------------------------------------------------------------
// The lines out of a step, as the current List view reads them, except that the wording a person typed on a line is kept. The shared
// helper drops the wording (and the "condition" type) of any line into a step marked "runs every time", so a path named in the panel
// showed an empty box and came back as "Branch not named yet" even though it was stored. Saving from that view would also have
// written the blanks back over the stored wording of every such line.
function effOutKeep(st, res) {
  const out = OL()._fvGetEffectiveOut(st, res);
  const raw = (st.logic && st.logic.out) || [];
  if (!raw.length) return out;
  return out.map((l) => {
    const r = raw.find((x) => x && String(x.targetId) === String(l.targetId));
    if (!r || (l.rule === r.rule && l.type === r.type)) return l;
    return { ...l, rule: r.rule, type: r.type, types: r.types };
  });
}
const effOutFn = (st, r) => effOutKeep(st, r);
const refSplitFn = (r) => OL()._refSplitIdx(r);

function pathsPanel(route, lk = null) {
  const inLink = !!lk;
  const paths = pathsOf(route.res, effOutFn, refSplitFn);
  if (!paths.length) return inLink ? '' : `<div style="font-size:11px;opacity:.7;">This route has no paths that split on a condition, so there is nothing to switch on or off.</div>`;
  const ticked = tickedPaths(paths, lk ? lk.off : manualHidden(route));
  const A = lk ? `data-src-res="${esc(lk.srcRes)}" data-src-step="${esc(lk.srcStep)}" data-target="${esc(lk.targetRef)}"` : `data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}"`;
  const K = lk ? 'link-path-' : 'path-';
  const rowsHtml = paths.map((p) => {
    const on = ticked.has(p.key);
    const leaf = !p.nested.length;
    const links = [];
    if (on && leaf && !lk) {
      const seen = new Set();
      p.ends.forEach((id) => {
        const st = (route.res.steps || []).find((x) => String(x.id) === id);
        if (st) crossLinks(route.res, st).forEach((c) => { if (!seen.has(c.targetId)) { seen.add(c.targetId); links.push(c); } });
      });
    }
    return `<div style="padding-left:${p.depth * 18}px;display:flex;flex-direction:column;">
      <label style="display:flex;gap:8px;align-items:center;min-height:30px;font-size:13px;cursor:pointer;">
        <input type="checkbox" data-fm2="${K}toggle" ${A} data-path="${esc(p.key)}" ${on ? 'checked' : ''} ${lk && lk.locked ? 'disabled' : ''}>
        <span title="${esc(p.name)}" style="min-width:0;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;">${esc(p.name)}</span><span style="${CHIP}flex-shrink:0;">${p.steps.size} ${p.steps.size === 1 ? 'step' : 'steps'}</span></label>
      ${p.nested.length ? `<button type="button" data-fm2="${K}all" ${A} data-path="${esc(p.key)}" ${lk && lk.locked ? 'disabled' : ''} style="${BTN}align-self:flex-start;margin-left:24px;border:0;padding:2px 4px;color:var(--accent);">Select all below</button>` : ''}
      ${on && leaf && !lk && p.ends.length ? `<div style="margin-left:24px;display:flex;flex-direction:column;gap:4px;font-size:12px;opacity:.95;">
        ${links.map((c) => `<div style="display:flex;align-items:center;gap:6px;"><span style="min-width:0;flex:1;overflow-wrap:anywhere;">Continues to: ${esc(c.res ? resName(c.res) : 'a resource that no longer exists')}</span><button type="button" data-fm2="path-unlink" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-path="${esc(p.key)}" data-target="${esc(c.targetId)}" aria-label="Remove this link" style="${BTN}padding:3px 7px;">${ICON('x', 12)}</button></div>`).join('')}
        <button type="button" data-fm2="path-continue" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-path="${esc(p.key)}" style="${BTN}align-self:flex-start;">${ICON('plus', 13)} Continue</button></div>` : ''}
    </div>`;
  }).join('');
  return `<div style="font-size:12px;font-weight:700;">${inLink ? `Which paths of ${esc(resName(route.res))} this link runs` : 'Paths on this route'}</div>
    <div style="font-size:12px;opacity:.8;">${inLink ? 'Untick a path to leave it out of what this link runs. Another link into the same resource keeps its own choice.' : 'Untick a path to leave it off this route. The resource itself is not changed, and other workflows keep their own choice.'}</div>
    ${ticked.size < paths.length ? `<div style="display:flex;align-items:center;gap:8px;font-size:12px;"><span>${ticked.size} of ${paths.length} paths shown on this route.</span><button type="button" data-fm2="${K}show-all" ${A} style="${BTN}">Show all paths</button></div>` : ''}
    <div>${rowsHtml}</div>
    ${inLink ? '' : routeViewsHtml(route)}`;
}

// On a route: save its paths as a view, apply a saved view to it, or manage the views of this resource.
function routeViewsHtml(route) {
  const views = route.res.views || [], key = `views|${route.res.id}`;
  const F = 'box-sizing:border-box;min-height:40px;background:transparent;border:1px solid var(--line);border-radius:8px;padding:8px 10px;color:var(--text-main);font:inherit;font-size:13px;';
  return `<div style="display:flex;flex-direction:column;gap:10px;margin-top:10px;padding-top:12px;border-top:1px solid var(--line);">
    <div style="font-size:12px;font-weight:700;">Views of this resource</div>
    ${views.length ? `<label style="display:flex;flex-direction:column;gap:5px;font-size:12px;font-weight:700;">Apply a saved view to this route<select data-fm2="rview-pick" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" aria-label="Apply a saved view to this route" style="${F}width:100%;font-weight:400;"><option value="">Choose a view</option>${views.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('')}</select></label><div style="font-size:11px;opacity:.75;">This copies the view's paths onto the route. The route keeps its own choice afterwards.</div>` : ''}
    <div style="display:flex;gap:8px;"><input id="fm2-rview-name" type="text" maxlength="80" placeholder="Name these paths as a view" aria-label="View name" style="${F}flex:1;min-width:0;"><button type="button" data-fm2="rview-save" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" style="${BTN}flex-shrink:0;">Save view</button></div>
    ${views.length ? `<button type="button" data-fm2="open-toggle" data-key="${esc(key)}" aria-expanded="${!!S.openUI[key]}" style="${BTN}align-self:flex-start;">${S.openUI[key] ? 'Done' : 'Rename or delete views'}</button>${S.openUI[key] ? viewManagerHtml(route.res) : ''}` : ''}</div>`;
}

// Every step that can follow a step in this resource, through any number of links (the step itself is not included).
function stepsAfter(res, startId) {
  const ids = new Set((res.steps || []).filter((x) => x && !x.isArchived).map((x) => String(x.id)));
  const seen = new Set(); const stack = [String(startId)];
  while (stack.length) {
    const id = stack.pop(); if (seen.has(id)) continue; seen.add(id);
    const st = (res.steps || []).find((x) => String(x.id) === id);
    if (!st) continue;
    effOutFn(st, res).forEach((l) => {
      const ref = String(l.targetId); const k = refSplitFn(ref);
      if (k < 0 || ref.substring(0, k) !== String(res.id)) return;
      const to = ref.substring(k + 1);
      if (ids.has(to)) stack.push(to);
    });
  }
  return seen;
}

// Switch what follows one link on or off for this route: the step it leads to and everything after it.
async function setLinkIncluded(wfId, resId, targetRef, include) {
  const { wf, res } = routeOf(wfId, resId);
  const k = refSplitFn(String(targetRef));
  if (k < 0 || String(targetRef).substring(0, k) !== String(res.id)) throw new Error('That link leaves this resource, so it cannot be cut here.');
  const reach = stepsAfter(res, String(targetRef).substring(k + 1));
  const cur = new Set(((wf.routeHidden || {})[String(res.id)] || []).map(String));
  reach.forEach((id) => { if (include) cur.delete(id); else cur.add(id); });
  const before = wf.routeHidden ? JSON.parse(JSON.stringify(wf.routeHidden)) : undefined;
  const map = { ...(wf.routeHidden || {}) };
  if (cur.size) map[String(res.id)] = [...cur]; else delete map[String(res.id)];
  if (Object.keys(map).length) wf.routeHidden = map; else delete wf.routeHidden;
  try { await save(); } catch (e) { if (before === undefined) delete wf.routeHidden; else wf.routeHidden = before; throw e; }
}

function pathOf(route, key) { return pathsOf(route.res, effOutFn, refSplitFn).find((p) => p.key === key) || null; }

function routeOf(wfId, resId) {
  const d = project();
  const wf = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  if (!wf || !res) throw new Error('That route no longer exists.');
  return { wf, res };
}

async function setPaths(wfId, resId, nextTicked) {
  const { wf, res } = routeOf(wfId, resId);
  const paths = pathsOf(res, effOutFn, refSplitFn);
  const hidden = hiddenForTicked(paths, nextTicked);
  const before = wf.routeHidden ? JSON.parse(JSON.stringify(wf.routeHidden)) : undefined;
  const map = { ...(wf.routeHidden || {}) };
  if (hidden.length) map[String(res.id)] = hidden; else delete map[String(res.id)];
  if (Object.keys(map).length) wf.routeHidden = map; else delete wf.routeHidden;
  try { await save(); } catch (e) { if (before === undefined) delete wf.routeHidden; else wf.routeHidden = before; throw e; }
}

// Search: marks the cards whose step, app or resource name matches, dims the rest, and steps through the matches.
function applySearch(activate) {
  const sq = S.search; const q = String(sq.q || '').trim().toLowerCase();
  const cards = [...document.querySelectorAll('#fm2-map [data-fm2="step"]')];
  cards.forEach((c) => c.classList.remove('fm2-hit', 'fm2-dim', 'fm2-active'));
  const nav = document.getElementById('fm2-search-nav'), count = document.getElementById('fm2-search-count');
  if (!q) { sq.n = 0; sq.idx = 0; if (nav) nav.style.display = 'none'; return; }
  const resById = new Map((project().resources || []).map((r) => [String(r.id), r]));
  const keys = [], hitKeys = new Set();
  cards.forEach((c) => {
    const r = resById.get(String(c.dataset.res || '')); const st = r && (r.steps || []).find((x) => String(x.id) === String(c.dataset.step));
    const hay = `${(st && st.name) || ''} ${(st && st.appName) || ''} ${(r && r.name) || ''}`.toLowerCase();
    const key = `${c.dataset.res}|${c.dataset.step}`;
    if (hay.includes(q)) { c.classList.add('fm2-hit'); if (!hitKeys.has(key)) { hitKeys.add(key); keys.push(key); } } else c.classList.add('fm2-dim');
  });
  sq.n = keys.length; if (!(sq.idx >= 0 && sq.idx < sq.n)) sq.idx = 0;
  if (nav) nav.style.display = sq.n ? 'inline-flex' : 'none';
  if (count) count.textContent = sq.n ? `${sq.idx + 1}/${sq.n}` : '0/0';
  if (nav && !sq.n) { nav.style.display = 'inline-flex'; nav.querySelectorAll('button').forEach((b) => { if (b.dataset.fm2 !== 'search-clear') b.style.display = 'none'; }); } else if (nav) nav.querySelectorAll('button').forEach((b) => { b.style.display = ''; });
  const key = keys[sq.idx]; if (!key) return;
  const cur = cards.filter((c) => `${c.dataset.res}|${c.dataset.step}` === key);
  cur.forEach((c) => c.classList.add('fm2-active'));
  if (activate && cur[0] && cur[0].scrollIntoView) cur[0].scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
}
function stepSearch(by) { const sq = S.search; if (!sq.n) return; sq.idx = (sq.idx + by + sq.n) % sq.n; applySearch(true); }
let _searchT = null;

// Soft connectors: a curved line from the bottom of each step to the top of what follows, drawn over the tree (measured after layout).
// The thing a merge line starts from: the path's name chip under the last step when it has one, else the step itself
function tailEl(body, sid) {
  const esc2 = (window.CSS && CSS.escape) ? CSS.escape(sid) : sid;
  const chip = body.querySelector(`[data-mtail$="|${sid}"]`);
  return (chip && chip.firstElementChild) || body.querySelector(`[data-fm2="step"][data-step="${esc2}"]`);
}
// Saves width: the paths of a fork are packed like a tree. Each path moves toward the ones before it until the nearest boxes (at the same
// height) are a gap apart, so a short path sits beside the long path next to it instead of beside the widest thing hanging under it.
// Every pass starts from the plain layout. Paths inside a fork are packed first, so the fork above them measures the packed result.
const PACK_BOXES = '[data-fm2="step"], [data-fm2="cond-edit"], [data-fm2="add-link"], [style*="width:200px"], [data-fm2="route"], [data-fm2="fold"], [style*="margin-bottom:4px"] > *';
// Measuring every fork takes seconds on a big map, so the result is kept: while the map has the same shape (the same forks with the same
// text, size and frame setting) the saved shifts are applied straight away. Selecting a step, or any change that only restyles, does not remeasure.
let _packCache = { sig: '', shifts: [] };
function packForks() {
  const GAP = 32, CLEAR = 24;
  const rows = [...document.querySelectorAll('#fm2-map .fm2t-kids')];
  const kidsOf = (row) => [...row.children].filter((c) => c.classList && c.classList.contains('fm2t-kid'));
  const mapEl = document.getElementById('fm2-map');
  const sig = `${rows.length}|${rows.map((r) => r.children.length).join('.')}|${mapEl ? mapEl.textContent.length : 0}|${S.shape}|${S.showFrames ? 1 : 0}|${S.showData ? 1 : 0}|${S.showNames ? 1 : 0}|${S.showWho ? 1 : 0}|${S.showAssets ? 1 : 0}|${S.stage}|${S.view}`;
  rows.forEach((row) => kidsOf(row).forEach((k) => { if (k.style.marginLeft) k.style.marginLeft = ''; }));
  if (_packCache.sig === sig) { _packCache.shifts.forEach(([ri, ki, px]) => { const k = kidsOf(rows[ri])[ki]; if (k) k.style.marginLeft = `-${px}px`; }); return; }
  const shifts = [];
  const index = new Map(rows.map((r, i) => [r, i]));
  const boxes = (k) => [...k.querySelectorAll(PACK_BOXES)].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 20 && r.width <= 340 && r.height > 0);   // route headers and fold buttons count as boxes too   // cards and chips only, not the wide wrappers around a whole route
  rows.reverse().forEach((row) => {
    const kids = [...row.children].filter((c) => c.classList && c.classList.contains('fm2t-kid'));
    if (kids.length < 2) return;
    let placed = boxes(kids[0]);
    for (let i = 1; i < kids.length; i++) {
      let cur = boxes(kids[i]);
      if (!cur.length || !placed.length) { placed = placed.concat(cur); continue; }
      let shift = Infinity;
      for (const c of cur) for (const p of placed) if (p.top < c.bottom + CLEAR && p.bottom > c.top - CLEAR) shift = Math.min(shift, c.left - p.right - GAP);
      if (shift !== Infinity && shift > 0) {
        kids[i].style.marginLeft = `-${Math.round(shift)}px`;
        shifts.push([index.get(row), i, Math.round(shift)]);
        cur = cur.map((r) => ({ left: r.left - shift, right: r.right - shift, top: r.top, bottom: r.bottom }));
      }
      placed = placed.concat(cur);
    }
  });
  _packCache = { sig, shifts };
}
function drawCurves() {
  packForks();
  const kidsEls = [...document.querySelectorAll('#fm2-map .fm2t-kids')];
  const plans = kidsEls.map((k) => {
    const kr = k.getBoundingClientRect(); if (!kr.width) return null;
    const x0 = kr.width / 2;
    const ends = [...k.children].filter((c) => c.classList.contains('fm2t-kid')).map((c) => { const t = (c.firstElementChild || c).getBoundingClientRect(); return { x: t.left + t.width / 2 - kr.left, y: Math.max(8, t.top - kr.top) }; });
    return { k, x0, ends };
  }).filter(Boolean);
  plans.forEach(({ k, x0, ends }) => {
    const d = ends.map((e) => { const m = e.y / 2; return `M${x0},0 C${x0},${m} ${e.x},${m} ${e.x},${e.y}`; }).join(' ');
    let svg = k.querySelector(':scope > .fm2t-svg');
    if (!svg) { svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'fm2t-svg'); svg.setAttribute('aria-hidden', 'true'); svg.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'path')); k.insertBefore(svg, k.firstChild); }
    svg.firstChild.setAttribute('d', d);
  });
  // Pull each merged resource up so it sits just under the lowest path that joins it, as far below as the fork is above: the fork upside down
  const rowsDone = new Set();
  document.querySelectorAll('#fm2-map .fm2t-merge, #fm2-map .fm2t-wm').forEach((row) => { row.style.marginTop = ''; });
  document.querySelectorAll('#fm2-map .fm2t-mt').forEach((mt) => { mt.style.left = ''; });
  document.querySelectorAll('#fm2-map .fm2t-mt').forEach((mt) => {
    const row = mt.parentElement; const body = mt.closest('.fm2t-wbody') || mt.closest('.fm2t-node'); const head = mt.firstElementChild; if (!row || !body || !head) return;
    const tails = (mt.dataset.wtails ? mt.dataset.wtails.split(',').map((k) => k.split('|').pop()) : (mt.dataset.tails || '').split(',')).map((sid) => tailEl(body, sid)).filter(Boolean);
    const bottoms = tails.map((el) => el.getBoundingClientRect().bottom);
    if (!bottoms.length) return;
    // centre it under, and between, the paths that join it (the row centres it in the whole map, which can be far from them)
    const mids = tails.map((el) => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; });
    const hr = head.getBoundingClientRect();
    mt.style.left = `${Math.round((Math.min(...mids) + Math.max(...mids)) / 2 - (hr.left + hr.width / 2))}px`;
    const want = Math.max(...bottoms) + 64 - head.getBoundingClientRect().top;
    const cur = rowsDone.has(row) ? parseFloat(row.style.marginTop) || 0 : null;
    if (cur === null || want > cur) row.style.marginTop = `${Math.round(want)}px`;
    rowsDone.add(row);
  });
  // Merge lines: from the last step of each path down into the resource they share, drawn once under all of them
  document.querySelectorAll('#fm2-map .fm2t-msvg').forEach((x) => x.remove());
  document.querySelectorAll('#fm2-map .fm2t-mt[data-tails]').forEach((mt) => {
    const node = mt.closest('.fm2t-node'); const kidsEl = node && node.querySelector(':scope > .fm2t-kids'); const head = mt.firstElementChild;
    if (!node || !kidsEl || !head) return;
    const nr = node.getBoundingClientRect(); const hr = head.getBoundingClientRect();
    const xc = hr.left + hr.width / 2 - nr.left, yt = hr.top - nr.top;
    const tr = mt.dataset.tails.split(',').map((id) => tailEl(kidsEl, id)).filter(Boolean).map((el) => el.getBoundingClientRect());
    // straight down from the shorter paths to the bottom of the longest, then the same curve as the fork, mirrored
    const yb = Math.max(...tr.map((r) => r.bottom)) - nr.top, ym = (yb + yt) / 2;
    const d = tr.map((r) => { const x1 = r.left + r.width / 2 - nr.left, y1 = r.bottom - nr.top; return `M${x1},${y1} L${x1},${yb} C${x1},${ym} ${xc},${ym} ${xc},${yt}`; }).join(' ');
    if (!d.trim()) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'fm2t-msvg'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.appendChild(path); node.insertBefore(svg, node.firstChild);
  });
  // Routes of one workflow that all continue into the same route: centre it under the last step of each, and join them
  document.querySelectorAll('#fm2-map .fm2t-mt[data-wtails]').forEach((mt) => {
    const body = mt.closest('.fm2t-wbody'); const head = mt.firstElementChild; if (!body || !head) return;
    const els = mt.dataset.wtails.split(',').map((k) => { const [rid, sid] = k.split('|'); return body.querySelector(`[data-mtail="${rid}|${sid}"]`)?.firstElementChild || body.querySelector(`[data-fm2="step"][data-res="${rid}"][data-step="${sid}"]`); }).filter(Boolean);
    if (!els.length) return;
    mt.style.transform = '';
    const br = body.getBoundingClientRect(); const rects = els.map((e) => e.getBoundingClientRect());
    const mean = rects.reduce((a, r) => a + r.left + r.width / 2, 0) / rects.length;
    const hr0 = head.getBoundingClientRect(); mt.style.transform = `translateX(${Math.round(mean - (hr0.left + hr0.width / 2))}px)`;
    const hr = head.getBoundingClientRect(); const xc = hr.left + hr.width / 2 - br.left, yt = hr.top - br.top;
    const yb = Math.max(...rects.map((r) => r.bottom)) - br.top, ym = (yb + yt) / 2;
    const d = rects.map((r) => { const x1 = r.left + r.width / 2 - br.left, y1 = r.bottom - br.top; return `M${x1},${y1} L${x1},${yb} C${x1},${ym} ${xc},${ym} ${xc},${yt}`; }).join(' ');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('class', 'fm2t-msvg'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path'); path.setAttribute('d', d); svg.appendChild(path); body.insertBefore(svg, body.firstChild);
  });
}

let _panelKey = '';
function draw() {
  _same = null;
  try { const dm = S.follow ? dataModel(project()) : null; const fe = dm && dm.catalog.find((x) => x.id === S.follow); _followKeys = fe ? stepKeysOf(dm, fe) : null; if (fe && _followKeys) (project().resources || []).forEach((r) => (r.steps || []).forEach((x) => { if (x && !x.isArchived && tagsWithRefs(x).has(fe.name)) _followKeys.add(`${r.id}|${x.id}`); })); _followName = fe ? fe.name : ''; } catch (e) { _followKeys = null; }
  const root = document.getElementById(ROOT_ID);
  if (!root) return;
  let model;
  try { if (typeof OL().fvMergeTails === 'function') OL().fvMergeTails(project().resources || []); model = buildModel(project()); buildGroups(model); collapseFolded(model); buildTagIn(model); } catch (e) { S.error = e.message || String(e); root.innerHTML = shell(`<div style="padding:24px;color:#ef4444;font-size:13px;">${esc(S.error)}</div>`, ''); return; }
  if (S.mode === 'plan') {
    const ta = root.querySelector('#fm2-plan-text');
    const had = ta && document.activeElement === ta; const a = had ? ta.selectionStart : 0, b = had ? ta.selectionEnd : 0;
    root.innerHTML = planShell(planUI.screen());
    if (had) { const t2 = root.querySelector('#fm2-plan-text'); if (t2) { t2.focus(); try { t2.setSelectionRange(a, b); } catch (e) { /* not a text field */ } } }
    if (window.lucide) window.lucide.createIcons();
    try { drawLaneLines(root); } catch (e) { S.error = `Could not draw the step arrows: ${e.message || e}`; }
    return;
  }
  const mapScroll = root.querySelector('#fm2-map');
  const top = mapScroll ? mapScroll.scrollTop : 0;
  // the side panel keeps its place when the same step is still open (a choice made in it must not throw it back to the top)
  const panelOld = root.querySelector('#fm2-panel');
  const panelKey = JSON.stringify(S.sel || null);
  const panelTop = panelOld && _panelKey === panelKey ? panelOld.scrollTop : 0;
  _panelKey = panelKey;
  const leftPos = mapScroll ? mapScroll.scrollLeft : 0;
  const dlgOld = root.querySelector('[data-fm2="manage-bg"] [role="dialog"], [data-fm2="tl-time-bg"] [role="dialog"]'); const dlgTop = dlgOld ? dlgOld.scrollTop : 0;   // an open editor keeps its place when it redraws
  const stageBtn = ([id, label]) => `<button type="button" data-fm2="stage" data-stage="${esc(id)}" style="${BTN}${String(S.stage) === id ? BTN_ON : ''}">${esc(label)}</button>`;
  // a few stages stay as buttons; many collapse into one dropdown so the toolbar does not wrap
  const stageOpts = model.stageList.map((sg) => [String(sg.stage.id), sg.stage.name]);
  const stageBtns = [['__overview', 'Overview'], ['__all', 'All stages']].map(stageBtn).join('')
    + (stageOpts.length > 4
      ? `<select data-fm2="stage-pick" aria-label="Pick a stage" style="${BTN}${stageOpts.some(([id]) => String(S.stage) === id) ? BTN_ON : ''}max-width:260px;"><option value="">Pick a stage</option>${model.stageList.map((sg) => `<option value="${esc(String(sg.stage.id))}"${String(S.stage) === String(sg.stage.id) ? ' selected' : ''}>${esc(sg.stage.name)}</option>${sg.workflows.map(({ wf }) => `<option value="wf:${esc(String(wf.id))}">&nbsp;&nbsp;&nbsp;&nbsp;${esc(wf.name || 'Workflow')}</option>`).join('')}`).join('')}</select>`
      : stageOpts.map(stageBtn).join(''));
  const viewBtns = [['steps', 'Steps', 'hexagon'], ['list', 'List', 'list'], ['timeline', 'Timeline', 'calendar-range'], ['lanes', 'Swimlanes', 'rows-3'], ['items', 'Questions & actions', 'list-checks'], ['data', 'Data', 'database']]
    .map(([id, label, icon]) => `<button type="button" data-fm2="view" data-view="${id}" style="${BTN}${S.view === id ? BTN_ON : ''}">${ICON(icon, 13)} ${label}</button>`).join('');
  const printBtn = `<span style="position:relative;display:inline-flex;margin-left:8px;"><button type="button" data-fm2="print-menu" aria-haspopup="menu" aria-expanded="${!!S.printMenu}" style="${BTN}">${ICON('printer', 13)} Print / Export</button>${S.printMenu ? `<div role="menu" style="position:absolute;top:calc(100% + 6px);right:0;z-index:70;min-width:230px;padding:6px;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.3);">${[['flowchart', 'columns-3', 'Board View'], ['list', 'list', 'List View'], ['steps', 'hexagon', 'Steps View'], ['diagram-portrait', 'workflow', 'Flow diagram (portrait)'], ['diagram-landscape', 'workflow', 'Flow diagram (landscape)']].map(([v, ic, lb]) => `<button type="button" role="menuitem" data-fm2="print-go" data-v="${v}" style="display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;border:0;border-radius:7px;background:transparent;color:var(--text-main);font:inherit;font-size:12px;font-weight:600;cursor:pointer;text-align:left;">${ICON(ic, 13)}<span>${lb}</span></button>`).join('')}<div style="height:1px;background:var(--line);margin:4px 6px;"></div><button type="button" role="menuitem" data-fm2="export-map" style="display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;border:0;border-radius:7px;background:transparent;color:var(--text-main);font:inherit;font-size:12px;font-weight:600;cursor:pointer;text-align:left;">${ICON('download', 13)}<span>Export steps (CSV)</span></button></div>` : ''}</span>`;
  const shapeSel = `<select data-fm2="shape" aria-label="Map size" title="How many routes sit side by side" style="${BTN}padding:5px 8px;margin-left:8px;"><option value="auto" ${S.shape === 'auto' ? 'selected' : ''}>Fit window</option><option value="wide" ${S.shape === 'wide' ? 'selected' : ''}>All in one row</option>${[6, 5, 4, 3, 2, 1].map((n) => `<option value="${n}" ${S.shape === n ? 'selected' : ''}>Up to ${n} column${n === 1 ? '' : 's'}</option>`).join('')}</select>`;
  const followSel = (() => { let cat = []; try { cat = dataModel(project()).catalog; } catch (e) { cat = []; } if (!cat.length) return '';
    return `<select data-fm2="follow-pick" aria-label="Show one data tag's flow on the map" title="Highlight every step that makes, uses or collects one piece of data" style="${BTN}padding:5px 8px;margin-left:8px;max-width:220px;${S.follow ? BTN_ON : ''}"><option value="">Follow a data tag</option>${cat.map((e) => `<option value="${esc(e.id)}"${S.follow === e.id ? ' selected' : ''}>${esc(e.name)} (${e.uses.length + e.manual.length})</option>`).join('')}</select>`; })();
  const mergeBtns = `<button type="button" data-fm2="merge-repeats" aria-pressed="${mergeOn()}" title="Draw the copies of the same steps that follow each fallback once" style="${BTN}margin-left:8px;${mergeOn() ? BTN_ON : ''}">${ICON('merge', 13)} Merge repeats</button><button type="button" data-fm2="flatten-branches" aria-pressed="${flattenOn()}" title="Draw sibling paths whose steps and what follows are identical once, with their names joined" style="${BTN}${flattenOn() ? BTN_ON : ''}">${ICON('rows-3', 13)} Flatten matching paths</button><button type="button" data-fm2="group-versions" title="Combine the matching steps of several versions of one flow" style="${BTN}">${ICON('git-merge', 13)} Group versions</button>`;
  const manageBtn = `<button type="button" data-fm2="manage-open" style="${BTN}margin-left:8px;">${ICON('list-ordered', 13)} Edit stages</button>`;
  const planBtn = `<button type="button" data-fm2="plan-enter" style="${BTN}">${ICON('pencil-line', 13)} Plan a process</button>`;
  const shows = [['showData', 'data tags'], ['showNames', 'resource names'], ['showWho', 'assignments'], ['showAssets', 'references'], ['showFrames', 'resource boxes']]
    .map(([k, t]) => `<button type="button" data-fm2="show-toggle" data-key="${k}" aria-pressed="${!!S[k]}" style="${BTN}${S[k] ? BTN_ON : ''}">${ICON(S[k] ? 'eye' : 'eye-off', 13)} ${S[k] ? 'Hide' : 'Show'} ${t}</button>`).join('');
  const optMenu = `<span style="position:relative;display:inline-flex;"><button type="button" data-fm2="opt-menu" aria-haspopup="menu" aria-expanded="${!!S.optMenu}" style="${BTN}${S.optMenu ? BTN_ON : ''}">${ICON('sliders-horizontal', 13)} Display</button>${S.optMenu ? `<div role="menu" style="position:absolute;top:calc(100% + 6px);left:0;z-index:70;min-width:250px;padding:8px;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,0.25);display:flex;flex-direction:column;align-items:stretch;gap:6px;"><div style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.6;">Layout</div>${mergeBtns.replace(/margin-left:8px;/g, '')}<div style="font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.6;margin-top:4px;">On the cards</div>${shows}</div>` : ''}</span>`;
  const sq = S.search || { q: '', n: 0, idx: 0 };
  const searchBox = `<span style="display:inline-flex;align-items:center;gap:6px;margin-right:4px;"><span style="position:relative;display:inline-flex;align-items:center;"><span style="position:absolute;left:9px;display:inline-flex;opacity:.6;pointer-events:none;">${ICON('search', 13)}</span><input id="fm2-search" type="search" value="${esc(sq.q)}" placeholder="Search steps" aria-label="Search steps" autocomplete="off" style="min-height:34px;box-sizing:border-box;width:200px;padding:6px 10px 6px 30px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:12px;"></span><span id="fm2-search-nav" style="display:${sq.q && sq.n ? 'inline-flex' : 'none'};align-items:center;gap:4px;"><button type="button" data-fm2="search-prev" aria-label="Previous match" style="${BTN}padding:4px 6px;">${ICON('chevron-left', 13)}</button><span id="fm2-search-count" style="font-size:11px;min-width:34px;text-align:center;">${sq.n ? `${(sq.idx || 0) + 1}/${sq.n}` : ''}</span><button type="button" data-fm2="search-next" aria-label="Next match" style="${BTN}padding:4px 6px;">${ICON('chevron-right', 13)}</button><button type="button" data-fm2="search-clear" aria-label="Clear search" style="${BTN}padding:4px 6px;">${ICON('x', 13)}</button></span></span>`;
  const banners = [S.error && `<div style="margin:10px 0;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#ef4444;font-size:12px;">${esc(S.error)}</div>`,
    S.notice && `<div style="margin:10px 0;padding:10px 12px;border-radius:8px;background:rgba(56,189,248,0.14);font-size:12px;">${esc(S.notice)}</div>`,
    model.problems.length && `<div style="margin:10px 0;padding:10px 12px;border-radius:8px;background:rgba(245,158,11,0.16);font-size:12px;"><b>Some data did not line up:</b><br>${model.problems.slice(0, 5).map(esc).join('<br>')}${model.problems.length > 5 ? `<br>and ${model.problems.length - 5} more` : ''}</div>`].filter(Boolean).join('');
  root.innerHTML = shell(`<div id="fm2-mapbody"${S.view === 'steps' && S.stage !== '__overview' && S.shape !== 'auto' ? ' style="width:max-content;min-width:100%;"' : ''}>${mapHtml(model)}</div>`, panelHtml(model), `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">${stageBtns}<span style="flex:1"></span>${viewBtns}</div><div role="group" aria-label="Map tools" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px;">${searchBox}${shapeSel.replace('margin-left:8px;', '')}${followSel}${optMenu}<span style="flex:1"></span>${printBtn.replace('margin-left:8px;', '')}${manageBtn.replace('margin-left:8px;', '')}${planBtn}</div>${banners}`);
  const m2 = root.querySelector('#fm2-map'); if (m2) { m2.scrollTop = top; m2.scrollLeft = leftPos; }
  const p2 = root.querySelector('#fm2-panel'); if (p2 && panelTop) p2.scrollTop = panelTop;
  if (S.tlTiming && S.view === 'timeline') { root.insertAdjacentHTML('beforeend', timingHtml()); const dg = root.querySelector('[data-fm2="tl-time-bg"] [role="dialog"]'); if (dg && dlgOld) dg.scrollTop = dlgTop; }
  if (S.manage) { root.insertAdjacentHTML('beforeend', manageHtml(model)); const dg = root.querySelector('[data-fm2="manage-bg"] [role="dialog"]'); if (dg && dlgOld) dg.scrollTop = dlgTop; }
  if (S.place) {
    root.insertAdjacentHTML('beforeend', placeHtml());
    const q = root.querySelector('#fm2-place-q'); if (q) { q.focus(); try { q.setSelectionRange(q.value.length, q.value.length); } catch (e) { /* not a text field in this browser */ } }
  }
  if (S.picker) {
    root.insertAdjacentHTML('beforeend', pickerHtml(model));
    const q = root.querySelector('#fm2-pick-q'); if (q) { q.focus(); try { q.setSelectionRange(q.value.length, q.value.length); } catch (e) { /* not a text field in this browser */ } }
  }
  if (S.itemPop && !(S.sel && String(S.sel.stepId) === String(S.itemPop.stepId) && String(S.sel.resId) === String(S.itemPop.resId))) S.itemPop = null;
  try { const cl = getActiveClient ? getActiveClient() : null; S.whoSphynx = (state && state.master && state.master.sphynxTeam) || []; S.whoClient = (project().teamMembers) || (cl && cl.projectData && cl.projectData.teamMembers) || []; S.whoClientLabel = (cl && cl.meta && cl.meta.name) || 'Client'; S.whoThird = OL().thirdPartyAssignees || []; } catch (e) { S.whoSphynx = []; S.whoClient = []; S.whoThird = []; }
  if (S.itemPop) { const ph = itemPopHtml(); if (ph) { root.insertAdjacentHTML('beforeend', ph); placeItemPop(); } else S.itemPop = null; }
  root.querySelectorAll('textarea[data-fm2="item-text"]').forEach((t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; });
  if (S.focusAt) { const id = S.focusAt; S.focusAt = ''; const f = document.getElementById(id); if (f) { f.focus(); if (f.scrollIntoView) f.scrollIntoView({ block: 'center' }); } }
  if (window.lucide) window.lucide.createIcons();
  try { drawCurves(); } catch (e) { S.error = `Could not draw the connector lines: ${e.message || e}`; }
  if (S.search && S.search.q) applySearch(false);
}

// Scroll bars that stay visible, so it is clear the map can be scrolled across and down.
const SCROLL_CSS = `#fm2-map::-webkit-scrollbar{width:14px;height:14px}#fm2-map::-webkit-scrollbar-track{background:rgba(127,127,127,0.12)}#fm2-map::-webkit-scrollbar-thumb{background:rgba(127,127,127,0.55);border-radius:8px;border:3px solid transparent;background-clip:content-box}#fm2-map{scrollbar-width:auto;cursor:grab}`;

function headerHtml() {
  return `<div style="display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line);">
      ${ICON('map', 16)}<div style="font-size:14px;font-weight:800;">New map</div><span style="flex:1"></span>
      ${oldMapOff() ? '' : `<button type="button" data-fm2="old-map" title="Go back to the old map for this visit. The new map opens by default next time." style="${BTN}">${ICON('history', 13)} Old map</button>`}
      <button type="button" data-fm2="close" style="${BTN}">${ICON('x', 13)} Close map</button></div>`;
}

function shell(mapInner, panelInner, bar = '') {
  return `<style>${SCROLL_CSS}${TREE_CSS}${ADD_CSS}</style>${headerHtml()}${bar ? `<div id="fm2-bar" style="flex:0 0 auto;padding:10px 18px;border-bottom:1px solid var(--line);background:var(--bg);position:relative;z-index:4;">${bar}</div>` : ''}
    <div style="flex:1;min-height:0;display:flex;">
      <div id="fm2-map" data-fm2="empty" style="isolation:isolate;flex:1;min-width:0;min-height:0;overflow:scroll;padding:4px 18px 40px;">${mapInner}</div>
      ${S.sel ? `<aside id="fm2-panel" style="flex:0 0 ${PANEL_W}px;width:${PANEL_W}px;border-left:1px solid var(--line);overflow-y:auto;background:var(--panel);">${panelInner}</aside>` : ''}
    </div>`;
}

function planShell(inner) {
  return `<style>${SCROLL_CSS}</style>${headerHtml()}<div style="flex:1;min-height:0;display:flex;flex-direction:column;">${inner}</div>`;
}

const planUI = createPlanUI({
  esc, ICON, BTN, CHIP, project, save: () => save(), redraw: () => draw(), getPlan: () => S.plan,
  people: () => { const o = []; (project().resources || []).forEach((r) => (r.steps || []).forEach((s) => ownersOf(s).forEach((n) => { if (!o.includes(n)) o.push(n); }))); return o; },
  apps: () => { const o = []; (project().resources || []).forEach((r) => (r.steps || []).forEach((s) => { const n = String(s.appName || '').trim(); if (n && !o.includes(n)) o.push(n); })); return o; },
  tags: () => { try { return dataModel(project()).catalog.filter((e) => e.status !== 'unnamed').map((e) => e.name); } catch (e) { return []; } },
});

// ---- links to another resource ------------------------------------------------------------------------------------------
function firstStep(res) { return (res.steps || []).find((x) => !x.isArchived) || null; }

// Every link out of this step, in order: [{ targetId, rule, cross, res, step }]
function outLinks(res, st, wfId) {
  const d = project();
  return effOutKeep(st, res).filter((l) => wfId == null || !l.onlyWf || String(l.onlyWf) === String(wfId)).map((l) => {
    // Tag-out is set per place on the map: an entry for this workflow wins, else the older whole-step flag applies
    const tb = wfId != null && l.tagBy && l.tagBy[String(wfId)];
    const ref = String(l.targetId);
    const k = OL()._refSplitIdx(ref);
    const rid = ref.substring(0, k), sid = ref.substring(k + 1);
    const tr = String(rid) === String(res.id) ? res : (d.resources || []).find((r) => String(r.id) === rid);
    const ts = tr && (tr.steps || []).find((x) => String(x.id) === sid);
    const view = l.viewId && tr ? (tr.views || []).find((v) => String(v.id) === String(l.viewId)) : null;
    return { targetId: ref, delayValue: l.delayValue, delayUnit: l.delayUnit, delayAnchor: l.delayAnchor, delayAnchorName: l.delayAnchorName, rule: l.rule || '', onlyWf: l.onlyWf ? String(l.onlyWf) : '', merge: !!(wfId != null && l.mergeBy && l.mergeBy[String(wfId)]), mergeWf: (wfId != null && l.mergeBy && l.mergeBy[String(wfId)] && l.mergeBy[String(wfId)].dest) ? String(l.mergeBy[String(wfId)].dest) : '', tag: !(wfId != null && l.mergeBy && l.mergeBy[String(wfId)]) && (tb ? !!tb.on : (!!l.tagOut && !(wfId != null && tr && wfsOf(tr.id).includes(String(wfId))))), tagHere: !!(tb && tb.on), tagWf: tb ? (tb.dest ? String(tb.dest) : '') : (l.tagWf ? String(l.tagWf) : ''), viewId: view ? String(view.id) : '', off: view ? (view.hidden || []) : (Array.isArray(l.pathsOff) ? l.pathsOff : []), cross: String(rid) !== String(res.id), res: tr || null, step: ts || null };
  });
}

// Links from this step that leave its resource: [{ targetId, res, step }]
// ---- the same step in two systems ----------------------------------------------------------------------------------------
// A step can say "I am the same step as <resId-stepId>" (step.sameAs). Every step in the group then shows the systems of all
// of them and a note naming the others. Nothing is merged or deleted: each resource keeps its own step and its own links.
let _same = null;   // { members: Map(rootRef -> [{res, step}]), of: Map(stepRef -> rootRef) }, rebuilt on every draw
const stepRef = (res, st) => `${res.id}-${st.id}`;
function stepAt(ref) {
  const d = project(); const s = String(ref); const k = OL()._refSplitIdx(s);
  const res = (d.resources || []).find((r) => String(r.id) === s.substring(0, k));
  const step = res && (res.steps || []).find((x) => String(x.id) === s.substring(k + 1));
  return step ? { res, step } : null;
}
function sameRoot(res, st) {   // follows sameAs to the step that does not point further (loops and missing steps stop it)
  let cur = { res, step: st }; const seen = new Set();
  while (cur.step.sameAs) {
    const k = stepRef(cur.res, cur.step); if (seen.has(k)) break; seen.add(k);
    const nx = stepAt(cur.step.sameAs); if (!nx) break; cur = nx;
  }
  return cur;
}
function sameIndex() {
  if (_same) return _same;
  const members = new Map(), of = new Map();
  (project().resources || []).forEach((r) => (r.steps || []).forEach((st) => {
    if (!st || !st.sameAs) return;
    const root = sameRoot(r, st); if (root.step === st) return;   // points at nothing that exists
    const rk = stepRef(root.res, root.step);
    if (!members.has(rk)) { members.set(rk, [root]); of.set(rk, rk); }
    members.get(rk).push({ res: r, step: st }); of.set(stepRef(r, st), rk);
  }));
  return (_same = { members, of });
}
// The steps grouped with this one, this one included, or null when it stands alone.
function sameMembers(res, st) { const ix = sameIndex(); const rk = ix.of.get(stepRef(res, st)); return rk ? ix.members.get(rk) : null; }

async function setSame(resId, stepId, targetResId, targetStepId) {
  const me = stepAt(`${resId}-${stepId}`), tgt = stepAt(`${targetResId}-${targetStepId}`);
  if (!me) throw new Error('Could not group: this step no longer exists.');
  if (!tgt) throw new Error('Could not group: the step you chose no longer exists.');
  if (me.step === tgt.step) throw new Error('A step cannot be grouped with itself.');
  const root = sameRoot(tgt.res, tgt.step), myRoot = sameRoot(me.res, me.step);
  if (root.step === myRoot.step) throw new Error('These two steps are already grouped.');
  const rootRef = stepRef(root.res, root.step);
  const mine = myRoot.step === me.step ? (sameMembers(me.res, me.step) || []).filter((m) => m.step !== me.step) : [];   // if I lead a group, it comes along
  const undo = []; const set = (s2) => { undo.push([s2, s2.sameAs]); s2.sameAs = rootRef; };
  mine.forEach((m) => set(m.step)); set(me.step);
  try { await save(); } catch (e) { undo.reverse().forEach(([s2, p]) => { if (p == null) delete s2.sameAs; else s2.sameAs = p; }); _same = null; throw e; }
  _same = null;
}

async function ungroup(resId, stepId) {
  const me = stepAt(`${resId}-${stepId}`); if (!me) throw new Error('Could not ungroup: this step no longer exists.');
  const grp = sameMembers(me.res, me.step);
  if (!grp && !me.step.sameAs) throw new Error('This step is not grouped with another.');
  const undo = []; const put = (s2, v) => { undo.push([s2, s2.sameAs]); if (v == null) delete s2.sameAs; else s2.sameAs = v; };
  if (me.step.sameAs) put(me.step, null);
  else {   // I lead the group: the next step takes over
    const rest = grp.filter((m) => m.step !== me.step); const lead = rest[0];
    put(lead.step, null); rest.slice(1).forEach((m) => put(m.step, stepRef(lead.res, lead.step)));
  }
  try { await save(); } catch (e) { undo.reverse().forEach(([s2, p]) => { if (p == null) delete s2.sameAs; else s2.sameAs = p; }); _same = null; throw e; }
  _same = null;
}

function crossLinks(res, st, wfId) {
  const d = project();
  const out = [];
  effOutKeep(st, res).forEach((l) => {
    if (wfId !== undefined && l.onlyWf && String(l.onlyWf) !== String(wfId)) return;   // a link kept for another workflow is not a link here
    const ref = String(l.targetId);
    const k = OL()._refSplitIdx(ref);
    const rid = ref.substring(0, k), sid = ref.substring(k + 1);
    if (String(rid) === String(res.id)) return;
    const tr = (d.resources || []).find((r) => String(r.id) === rid);
    const ts = tr && (tr.steps || []).find((x) => String(x.id) === sid);
    out.push({ targetId: ref, res: tr || null, step: ts || null });
  });
  return out;
}

// Adds "this step continues to that resource". Keeps the step's existing next-step link, which is only implied until it is written out.
async function addLink(resId, stepId, targetResId, wfId, entryId) { return addLinks(resId, [stepId], targetResId, wfId, entryId); }

// entryId: the step in the other resource where the flow picks up; the first step when not given.
async function addLinks(resId, stepIds, targetResId, wfId, entryId, viewId, opts = {}) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  if (!res) throw new Error('Could not add the link: that resource was not found.');
  const sts = (stepIds || []).map((id) => (res.steps || []).find((x) => String(x.id) === String(id)));
  if (!sts.length || sts.some((x) => !x)) throw new Error('Could not add the link: that step was not found.');
  const target = (d.resources || []).find((r) => String(r.id) === String(targetResId));
  if (!target) throw new Error('Could not add the link: that resource was not found.');
  if (String(target.id) === String(res.id)) throw new Error('A step cannot continue to its own resource here.');
  const first = entryId != null && entryId !== '' ? (target.steps || []).find((x) => x && !x.isArchived && String(x.id) === String(entryId)) : firstStep(target);
  if (!first) throw new Error(entryId != null && entryId !== '' ? 'That step no longer exists in the other resource.' : 'That resource has no steps yet, so there is nothing to continue to.');
  const ref = `${target.id}-${first.id}`;
  const wf = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  if (!wf) throw new Error(`Could not add the link: workflow ${wfId} was not found.`);
  const todo = sts.filter((st) => !effOutKeep(st, res).some((l) => String(l.targetId) === ref && (!l.onlyWf || String(l.onlyWf) === String(wf.id))));
  if (!todo.length) throw new Error(sts.length === 1 ? 'This step already continues to that resource.' : 'These steps already continue to that resource.');
  const snap = todo.map((st) => ({ st, logic: st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, noAuto: st.noAutoNext }));
  const beforeIds = (wf.resourceIds || []).slice();
  todo.forEach((st) => {
    const existing = effOutKeep(st, res).map((l) => ({ ...l }));   // keep the next step, which is only implied until it is written out
    existing.forEach((l) => { delete l._implicit; });
    st.logic = { ...(st.logic || {}), out: existing.concat([{ targetId: ref, type: 'next', types: ['next'], rule: '', ...(viewId ? { viewId } : {}), ...(wfsOf(res.id).length > 1 ? { onlyWf: String(wf.id) } : {}),
      // chosen when the link is made, so it does not have to be set again afterwards: point to the resource, or draw it once under every path that continues into it
      ...(opts.tag ? { tagBy: { [String(wf.id)]: { on: true, dest: '' } } } : {}),
      ...(opts.merge ? { mergeBy: { [String(wf.id)]: { on: true, dest: '' } }, tagBy: { [String(wf.id)]: { on: false } } } : {}) }]) };
  });
  // a tag out only points at the resource, so it is not drawn here; it is added to this workflow only when it is on no map at all
  const addToWf = opts.tag ? wfsOf(target.id).length === 0 : true;
  if (addToWf && !(wf.resourceIds || []).some((id) => String(id) === String(target.id))) wf.resourceIds = (wf.resourceIds || []).concat(target.id);
  try { await save(); } catch (e) { snap.forEach((x) => { x.st.logic = x.logic; x.st.noAutoNext = x.noAuto; }); wf.resourceIds = beforeIds; throw e; }
}

// Sets or clears the condition on one link. Writes out the step's links first, since a plain next step is only implied.
// Another next step in the SAME resource, so a step can fork into two or more of its own steps.
async function addSameLink(resId, stepId, toStepId, wfId) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  const to = res && (res.steps || []).find((x) => String(x.id) === String(toStepId) && !x.isArchived);
  if (!st || !to) throw new Error('Could not add the next step: that step was not found.');
  if (String(to.id) === String(st.id)) throw new Error('A step cannot lead to itself.');
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  out.forEach((l) => { delete l._implicit; });
  const targetId = `${res.id}-${to.id}`;
  if (out.some((l) => String(l.targetId) === targetId)) throw new Error('That step is already a next step.');
  out.push({ targetId, type: 'next', types: ['next'], rule: '', ...(wfId && wfsOf(res.id).length > 1 ? { onlyWf: String(wfId) } : {}) });
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; throw e; }
}

// ---- waits on a link ----------------------------------------------------------------------------------------------------
// Stored the way the old map stores them: delayValue / delayUnit, plus delayAnchor ('before' | 'after') and delayAnchorName when the
// time is tied to an event (for example 2 days before the intro call) instead of following the previous step.
const WAIT_UNITS = ['minutes', 'hours', 'days', 'weeks', 'months'];
// The events in the library (its Event cards: Calendly event types and the like), those already on the map first, then the rest by name.
function eventOptions() {
  const d = project();
  const onMap = new Set((d.workflows || []).flatMap((w) => (w.resourceIds || []).map(String)));
  const evs = (d.resources || []).filter((r) => r && String(r.type || '').toLowerCase() === 'event' && !r.isArchived && String(r.name || '').trim());
  const seen = new Set();
  const uniq = evs.filter((r) => { const k = String(r.name).trim().toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  const by = (a, b) => String(a.name).localeCompare(String(b.name));
  const first = uniq.filter((r) => onMap.has(String(r.id))).sort(by), rest = uniq.filter((r) => !onMap.has(String(r.id))).sort(by);
  return first.map((r) => `<option value="${esc(r.name)}" label="On the map"></option>`).concat(rest.map((r) => `<option value="${esc(r.name)}" label="In the library"></option>`)).join('');
}
function waitText(l) {
  if (!l) return '';
  const n = Number(l.delayValue);
  const len = n > 0 ? `${n} ${n === 1 ? String(l.delayUnit || 'days').replace(/s$/, '') : (l.delayUnit || 'days')}` : '';
  if (l.delayAnchor) return `${len ? len + ' ' : ''}${l.delayAnchor === 'after' ? 'after' : 'before'} ${l.delayAnchorName || 'the meeting'}`;
  return len ? `${len} later` : '';
}
const waitTag = (t) => (t ? `<div style="max-width:${NODE_W}px;margin-bottom:4px;padding:1px 8px;border-radius:99px;background:#e6f4fb;color:#0b6f99;font-size:11px;font-weight:700;text-align:center;">${ICON('clock', 11)} ${esc(t)}</div>` : '');
async function stopHere(wfId, resId, stepId) {
  const wf = (project().workflows || []).find((w) => String(w.id) === String(wfId));
  if (!wf) throw new Error('Could not save: that workflow was not found.');
  const before = wf.routeStops ? JSON.parse(JSON.stringify(wf.routeStops)) : undefined;
  const map = { ...(wf.routeStops || {}) }, list = new Set((map[String(resId)] || []).map(String));
  list.add(String(stepId)); map[String(resId)] = [...list];
  wf.routeStops = map;
  try { await save(); } catch (e) { if (before === undefined) delete wf.routeStops; else wf.routeStops = before; throw e; }
}
async function setLinkWait(resId, stepId, targetId, field, value) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not save the wait: that step was not found.');
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === String(targetId));
  if (!link) throw new Error('Could not save the wait: that link was not found on this step.');
  out.forEach((l) => { delete l._implicit; });
  const text = String(value == null ? '' : value).trim();
  if (field === 'value') {
    const n = text === '' ? 0 : Number(text);
    if (!Number.isFinite(n) || n < 0 || (text !== '' && n === 0)) throw new Error('Not saved. Enter a number above zero, or leave it blank if there is no set length.');
    link.delayValue = text === '' ? '' : String(n);
  } else if (field === 'unit') {
    if (!WAIT_UNITS.includes(text)) throw new Error('Not saved. Pick minutes, hours, days, weeks or months.');
    link.delayUnit = text;
  } else if (field === 'when') {
    if (!['next', 'before', 'after'].includes(text)) throw new Error('Not saved. Pick when the time counts from.');
    if (text === 'next') { delete link.delayAnchor; delete link.delayAnchorName; } else link.delayAnchor = text;
  } else if (field === 'event') {
    if (!link.delayAnchor) throw new Error('Not saved. Choose before or after an event first.');
    link.delayAnchorName = text;
  } else throw new Error('Could not save the wait: unknown field.');
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; throw e; }
}

// ---- Data tab: names and hand entries ------------------------------------------------------------------------------------
async function nameSources(srcIds, name) {
  const text = String(name || '').trim();
  if (!text) throw new Error('Type a name first.');
  const model = dataModel(project());
  const same = model.catalog.find((c) => c.name.toLowerCase() === text.toLowerCase() && c.status === 'approved');
  const use = same ? same.name : text;
  const snap = [];
  srcIds.forEach((sid) => {
    const s = model.sources[sid];
    if (!s) throw new Error('Could not name it: that source was not found.');
    snap.push([s.res, s.res.dataNames ? JSON.parse(JSON.stringify(s.res.dataNames)) : undefined]);
    s.res.dataNames = { ...(s.res.dataNames || {}), [`${s.step.zap.stepId}|${s.path}`]: use };
  });
  try { await save(); } catch (e) { snap.forEach(([r, v]) => { if (v === undefined) delete r.dataNames; else r.dataNames = v; }); throw e; }
  return use;
}
async function clearName(srcId) {
  const s = dataModel(project()).sources[srcId];
  if (!s) throw new Error('Could not remove the name: that source was not found.');
  const before = s.res.dataNames ? JSON.parse(JSON.stringify(s.res.dataNames)) : undefined;
  const next = { ...(s.res.dataNames || {}) }; delete next[`${s.step.zap.stepId}|${s.path}`];
  s.res.dataNames = next;
  try { await save(); } catch (e) { if (before === undefined) delete s.res.dataNames; else s.res.dataNames = before; throw e; }
}
async function addHandEntry(a) {
  const name = String(a.name || '').trim();
  const res = (project().resources || []).find((r) => String(r.id) === String(a.res));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(a.step));
  if (!st || !name) throw new Error('Pick a step and type the data name.');
  const model = dataModel(project());
  const same = model.catalog.find((c) => c.name.toLowerCase() === name.toLowerCase() && c.status !== 'unnamed');
  const before = st.datapoints ? JSON.parse(JSON.stringify(st.datapoints)) : undefined;
  st.datapoints = [...(st.datapoints || []), { name: same ? same.name : name, action: DATA_ACTIONS.includes(a.action) ? a.action : 'Collects', to: String(a.to || '').trim(), byMap: true }];
  try { await save(); } catch (e) { if (before === undefined) delete st.datapoints; else st.datapoints = before; throw e; }
}
async function removeHandEntry(resId, stepId, index) {
  const res = (project().resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st || !st.datapoints || !st.datapoints[index]) throw new Error('Could not remove it: that entry was not found.');
  const before = JSON.parse(JSON.stringify(st.datapoints));
  st.datapoints = st.datapoints.filter((_, i) => i !== index);
  try { await save(); } catch (e) { st.datapoints = before; throw e; }
}

// Limits one next step to the place on the map it was drawn in, so a repeated step does not grow that branch in every copy
async function setLinkScope(resId, stepId, targetId, on, wfId) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not save: that step was not found.');
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === String(targetId));
  if (!link) throw new Error('Could not save: that link was not found on this step.');
  out.forEach((l) => { delete l._implicit; });
  if (on) link.onlyWf = String(wfId); else delete link.onlyWf;
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; throw e; }
}
// Opt a link in to merging: the paths that continue into the same resource draw it once, centred under them (per place on the map)
async function setLinkMerge(resId, stepId, targetId, on, wfId, destWf) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not save: that step was not found.');
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === String(targetId));
  if (!link) throw new Error('Could not save: that link was not found on this step.');
  out.forEach((l) => { delete l._implicit; });
  const mb = { ...(link.mergeBy || {}) };
  if (on) { const prev = mb[String(wfId)]; mb[String(wfId)] = { on: true, dest: destWf !== undefined ? String(destWf || '') : ((prev && prev.dest) || '') }; link.tagBy = { ...(link.tagBy || {}), [String(wfId)]: { on: false } }; } else delete mb[String(wfId)];
  if (Object.keys(mb).length) link.mergeBy = mb; else delete link.mergeBy;
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; throw e; }
}
async function setLinkTag(resId, stepId, targetId, on, wfId, destWf) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not save: that step was not found.');
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === String(targetId));
  if (!link) throw new Error('Could not save: that link was not found on this step.');
  out.forEach((l) => { delete l._implicit; });
  // Stored per workflow, so the same step drawn in another place keeps its own choice
  const tb = { ...(link.tagBy || {}) };
  const prev = tb[String(wfId)] || {};
  tb[String(wfId)] = on ? { on: true, dest: destWf !== undefined ? String(destWf || '') : (prev.dest || '') } : { on: false };
  link.tagBy = tb;
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; throw e; }
}
async function setLinkRule(resId, stepId, targetId, rule) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not save the condition: that step was not found.');
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null;
  const beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === String(targetId));
  if (!link) throw new Error('Could not save the condition: that link was not found on this step.');
  const text = String(rule || '').trim();
  out.forEach((l) => { delete l._implicit; });
  // A line the import drew keeps the wording the import gave it, so a re-import can tell a rename of yours from Zapier's own wording.
  if (link._auto) {
    if (link.autoRule === undefined) link.autoRule = String(link.rule || '');
    if (text === link.autoRule) delete link.ruleEdited; else link.ruleEdited = true;
  }
  link.rule = text;
  link.type = text ? 'condition' : 'next';
  link.types = text ? ['condition'] : ['next'];
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; throw e; }
}

// Which paths of the other resource ONE link runs. Stored on the link (pathsOff = steps left out), so two links into the same
// resource can follow different paths of it.
// ---- views of a resource ------------------------------------------------------------------------------------------------
// A view is a saved choice of paths for one resource: res.views = [{ id, name, hidden: [stepIds left out] }]. A link can use a
// view (link.viewId) or keep its own choice (link.pathsOff). A view used by more than one link is locked until the person picks
// "Update everywhere" or "Save as a new view".
function viewUsers(target, viewId) {
  const out = [];
  (project().resources || []).forEach((r) => (r.steps || []).forEach((st) => {
    ((st.logic && st.logic.out) || []).forEach((l) => {
      if (String(l.viewId || '') !== String(viewId)) return;
      const ref = String(l.targetId); const k = OL()._refSplitIdx(ref);
      if (ref.substring(0, k) === String(target.id)) out.push({ res: r, step: st });
    });
  }));
  return out;
}
const newViewId = () => 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function linkCtx(srcResId, srcStepId, targetRef, what) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(srcResId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(srcStepId));
  if (!st) throw new Error(`Could not ${what}: that step was not found.`);
  const ref = String(targetRef); const k = OL()._refSplitIdx(ref);
  const target = (d.resources || []).find((r) => String(r.id) === ref.substring(0, k));
  if (!target) throw new Error(`Could not ${what}: the other resource no longer exists.`);
  const snap = { logic: st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, noAuto: st.noAutoNext, views: target.views ? JSON.parse(JSON.stringify(target.views)) : undefined };
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === ref);
  if (!link) throw new Error(`Could not ${what}: that link was not found on this step.`);
  out.forEach((l) => { delete l._implicit; });
  const commit = async () => {
    st.logic = { ...(st.logic || {}), out };
    try { await save(); } catch (e) { st.logic = snap.logic; st.noAutoNext = snap.noAuto; if (snap.views === undefined) delete target.views; else target.views = snap.views; throw e; }
  };
  return { res, st, target, link, commit };
}
// Gives this link a saved view: a name, and the paths it has now.
async function saveView(srcResId, srcStepId, targetRef, name) {
  const nm = String(name || '').trim();
  if (!nm) throw new Error('Type a name for the view first.');
  const c = linkCtx(srcResId, srcStepId, targetRef, 'save the view');
  const v = { id: newViewId(), name: nm, hidden: (c.link.pathsOff || []).slice() };
  c.target.views = (c.target.views || []).concat(v);
  c.link.viewId = v.id; delete c.link.pathsOff;
  await c.commit();
}
async function setLinkView(srcResId, srcStepId, targetRef, viewId) {
  const c = linkCtx(srcResId, srcStepId, targetRef, 'change the view');
  const cur = c.link.viewId ? (c.target.views || []).find((v) => String(v.id) === String(c.link.viewId)) : null;
  if (viewId) {
    if (!(c.target.views || []).some((v) => String(v.id) === String(viewId))) throw new Error('Could not change the view: that view no longer exists.');
    c.link.viewId = viewId; delete c.link.pathsOff;
  } else {   // back to this link's own choice, starting from what the view had
    const h = cur ? (cur.hidden || []).slice() : [];
    delete c.link.viewId; if (h.length) c.link.pathsOff = h; else delete c.link.pathsOff;
  }
  await c.commit();
}
async function copyView(srcResId, srcStepId, targetRef) {
  const c = linkCtx(srcResId, srcStepId, targetRef, 'copy the view');
  const cur = (c.target.views || []).find((v) => String(v.id) === String(c.link.viewId));
  if (!cur) throw new Error('Could not copy: this link does not use a saved view.');
  let n = 1; while ((c.target.views || []).some((v) => v.name === `${cur.name} (copy ${n})`)) n++;
  const v = { id: newViewId(), name: `${cur.name} (copy ${n})`, hidden: (cur.hidden || []).slice() };
  c.target.views = c.target.views.concat(v); c.link.viewId = v.id;
  await c.commit();
}

// ---- managing saved views: rename, delete, and views made from a route's own path choice ---------------------------------------
async function renameView(targetResId, viewId, name) {
  const target = (project().resources || []).find((r) => String(r.id) === String(targetResId));
  const v = target && (target.views || []).find((x) => String(x.id) === String(viewId));
  if (!v) throw new Error('Could not rename: that view no longer exists.');
  const text = String(name || '').trim();
  if (!text) throw new Error('A view needs a name.');
  if ((target.views || []).some((x) => x !== v && x.name.toLowerCase() === text.toLowerCase())) throw new Error('Another view of this resource already has that name.');
  const before = v.name; v.name = text;
  try { await save(); } catch (e) { v.name = before; throw e; }
}
// Deleting a view does not change what any link runs: each link that used it keeps the same paths as a choice of its own.
async function deleteView(targetResId, viewId) {
  const d = project();
  const target = (d.resources || []).find((r) => String(r.id) === String(targetResId));
  const v = target && (target.views || []).find((x) => String(x.id) === String(viewId));
  if (!v) throw new Error('Could not delete: that view no longer exists.');
  const touched = [];
  (d.resources || []).forEach((r) => (r.steps || []).forEach((st) => {
    const out = st.logic && st.logic.out; if (!Array.isArray(out)) return;
    out.forEach((l) => {
      if (String(l.viewId || '') !== String(v.id)) return;
      const ref = String(l.targetId); const k = OL()._refSplitIdx(ref);
      if (ref.substring(0, k) !== String(target.id)) return;
      touched.push([l, l.pathsOff]);
      delete l.viewId; if ((v.hidden || []).length) l.pathsOff = (v.hidden || []).slice(); else delete l.pathsOff;
    });
  }));
  const before = target.views;
  target.views = (target.views || []).filter((x) => x !== v);
  if (!target.views.length) delete target.views;
  delete S.allViews[v.id];
  try { await save(); } catch (e) { target.views = before; touched.forEach(([l, off]) => { l.viewId = v.id; if (off === undefined) delete l.pathsOff; else l.pathsOff = off; }); throw e; }
}
async function saveRouteView(wfId, resId, name) {
  const d = project();
  const wf = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  if (!wf || !res) throw new Error('Could not save the view: the route was not found.');
  const text = String(name || '').trim();
  if (!text) throw new Error('Type a name for the view first.');
  if ((res.views || []).some((x) => x.name.toLowerCase() === text.toLowerCase())) throw new Error('Another view of this resource already has that name.');
  const before = res.views;
  res.views = (res.views || []).concat({ id: newViewId(), name: text, hidden: [...manualHidden({ wf, res })] });
  try { await save(); } catch (e) { if (before === undefined) delete res.views; else res.views = before; throw e; }
}
// Copies a view's paths onto this route. The route keeps its own choice afterwards; it is not tied to the view.
async function applyRouteView(wfId, resId, viewId) {
  const d = project();
  const wf = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const v = res && (res.views || []).find((x) => String(x.id) === String(viewId));
  if (!wf || !v) throw new Error('Could not apply the view: it no longer exists.');
  const before = wf.routeHidden ? JSON.parse(JSON.stringify(wf.routeHidden)) : undefined;
  const map = { ...(wf.routeHidden || {}) };
  if ((v.hidden || []).length) map[String(res.id)] = v.hidden.slice(); else delete map[String(res.id)];
  if (Object.keys(map).length) wf.routeHidden = map; else delete wf.routeHidden;
  try { await save(); } catch (e) { if (before === undefined) delete wf.routeHidden; else wf.routeHidden = before; throw e; }
}
// Lists a resource's saved views with a name box (saves on change) and a Delete that asks twice.
function viewManagerHtml(target) {
  const views = target.views || [];
  if (!views.length) return '<div style="font-size:12px;opacity:.8;">No saved views of this resource yet.</div>';
  return views.map((v) => {
    const n = viewUsers(target, v.id).length, armed = S.armView === String(v.id);
    return `<div style="display:flex;flex-direction:column;gap:6px;padding:10px;border:1px solid var(--line);border-radius:8px;">
      <div style="display:flex;gap:8px;align-items:center;"><input type="text" data-fm2="view-rename" data-res="${esc(target.id)}" data-view="${esc(v.id)}" value="${esc(v.name)}" maxlength="80" aria-label="View name" style="box-sizing:border-box;flex:1;min-width:0;min-height:40px;background:transparent;border:1px solid var(--line);border-radius:8px;padding:8px 10px;color:var(--text-main);font:inherit;font-size:13px;">
        <button type="button" data-fm2="view-delete" data-res="${esc(target.id)}" data-view="${esc(v.id)}" style="${BTN}flex-shrink:0;${armed ? 'background:#ef4444;border-color:#ef4444;color:#fff;' : ''}">${ICON('trash-2', 13)} ${armed ? 'Click again to delete' : 'Delete'}</button></div>
      <div style="font-size:12px;opacity:.8;">${n ? `Used by ${n} ${n === 1 ? 'link' : 'links'}. ${armed ? 'Each keeps the paths it runs now as its own choice.' : ''}` : 'Not used by any link.'}</div></div>`;
  }).join('');
}

async function setLinkPaths(srcResId, srcStepId, targetRef, key, mode) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(srcResId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(srcStepId));
  if (!st) throw new Error('Could not save the paths: that step was not found.');
  const ref = String(targetRef); const k = OL()._refSplitIdx(ref);
  const target = (d.resources || []).find((r) => String(r.id) === ref.substring(0, k));
  if (!target) throw new Error('Could not save the paths: the other resource no longer exists.');
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === ref);
  if (!link) throw new Error('Could not save the paths: that link was not found on this step.');
  const paths = pathsOf(target, effOutFn, refSplitFn);
  const view = link.viewId ? (target.views || []).find((v) => String(v.id) === String(link.viewId)) : null;
  if (view && viewUsers(target, view.id).length > 1 && !S.allViews[view.id]) throw new Error('This view is used in more than one place. Choose "Update everywhere" or "Save as a new view" first.');
  const ticked = tickedPaths(paths, new Set(((view ? view.hidden : link.pathsOff) || []).map(String)));
  const next = mode === 'show-all' ? new Set(paths.map((p) => p.key)) : toggledTicks(paths, ticked, key, { all: mode === 'all' });
  const hidden = hiddenForTicked(paths, next);
  out.forEach((l) => { delete l._implicit; });
  const beforeHidden = view ? (view.hidden || []).slice() : null;
  if (view) view.hidden = hidden;
  else if (hidden.length) link.pathsOff = hidden; else delete link.pathsOff;
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; if (view) view.hidden = beforeHidden; throw e; }
}

// Re-points a link into another resource at a different step of that resource (the start, a path, or any step).
async function setLinkEntry(resId, stepId, targetRef, entryId) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
  if (!st) throw new Error('Could not change where the link enters: that step was not found.');
  const old = String(targetRef); const k = OL()._refSplitIdx(old);
  const target = (d.resources || []).find((r) => String(r.id) === old.substring(0, k));
  if (!target) throw new Error('Could not change where the link enters: the other resource no longer exists.');
  const entry = (target.steps || []).find((x) => x && !x.isArchived && String(x.id) === String(entryId));
  if (!entry) throw new Error('Could not change where the link enters: that step no longer exists in the other resource.');
  const ref = `${target.id}-${entry.id}`;
  if (ref === old) return;
  const beforeLogic = st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, beforeNoAuto = st.noAutoNext;
  const out = effOutKeep(st, res).map((l) => ({ ...l }));
  const link = out.find((l) => String(l.targetId) === old);
  if (!link) throw new Error('Could not change where the link enters: that link was not found on this step.');
  if (out.some((l) => String(l.targetId) === ref)) throw new Error('This step already continues to that step.');
  out.forEach((l) => { delete l._implicit; });
  link.targetId = ref;
  st.logic = { ...(st.logic || {}), out };
  try { await save(); } catch (e) { st.logic = beforeLogic; st.noAutoNext = beforeNoAuto; throw e; }
}

async function removeLink(resId, stepId, targetId) { return removeLinks(resId, [stepId], targetId); }

async function removeLinks(resId, stepIds, targetId) {
  const d = project();
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  const sts = (stepIds || []).map((id) => res && (res.steps || []).find((x) => String(x.id) === String(id)));
  if (!sts.length || sts.some((x) => !x)) throw new Error('Could not remove the link: that step was not found.');
  const hit = sts.filter((st) => effOutKeep(st, res).some((l) => String(l.targetId) === String(targetId)));
  if (!hit.length) throw new Error('Could not remove the link: it was not found.');
  const snap = hit.map((st) => ({ st, logic: st.logic ? JSON.parse(JSON.stringify(st.logic)) : null, noAuto: st.noAutoNext }));
  hit.forEach((st) => {
    const kept = effOutKeep(st, res).map((l) => ({ ...l })).filter((l) => String(l.targetId) !== String(targetId));
    kept.forEach((l) => { delete l._implicit; });
    st.logic = { ...(st.logic || {}), out: kept };
    if (!kept.length) st.noAutoNext = true;   // removed on purpose, so no next step is implied
  });
  try { await save(); } catch (e) { snap.forEach((x) => { x.st.logic = x.logic; x.st.noAutoNext = x.noAuto; }); throw e; }
}

// ---- resource picker ----------------------------------------------------------------------------------------------------
const PICK_LIMIT = 60;

const liveSteps = (r) => (r.steps || []).filter((x) => x && !x.isArchived);
const triggerOf = (r) => { const f = liveSteps(r)[0]; return f ? `${stepApp(f) ? stepApp(f) + ': ' : ''}${f.name || 'Untitled step'}` : 'No steps yet'; };
function resourceText(r) {
  const apps = liveSteps(r).map((st) => stepApp(st)).join(' ');
  return `${r.name || ''} ${r.type || ''} ${apps} ${triggerOf(r)}`.toLowerCase();
}
// The filters in the resource picker, as in the mock-up: type and trigger match any pick, apps must all be used.
const PICK_FILTERS = [
  { id: 'type', label: 'Resource type', hint: 'Shows any of the types you pick.', values: (r) => [r.type || 'Resource'], all: false },
  { id: 'app', label: 'Apps used', hint: 'Shows only resources that use every app you pick.', values: (r) => [...new Set(liveSteps(r).map(stepApp).filter(Boolean))], all: true },
  { id: 'start', label: 'Trigger', hint: 'Shows any of the triggers you pick.', values: (r) => [triggerOf(r)], all: false },
];
const passesFilters = (r, skip) => PICK_FILTERS.every((f) => {
  const want = S.pickFilters[f.id];
  if (f.id === skip || !want.length) return true;
  const has = f.values(r);
  return f.all ? want.every((w) => has.includes(w)) : want.some((w) => has.includes(w));
});
function pickFilterBar(base, words) {
  const any = PICK_FILTERS.some((f) => S.pickFilters[f.id].length);
  const open = PICK_FILTERS.find((f) => f.id === S.pickMenu);
  const btn = (f) => { const n = S.pickFilters[f.id].length, on = S.pickMenu === f.id; return `<button type="button" data-fm2="pf-toggle" data-filter="${f.id}" aria-expanded="${on}" style="${BTN}${on ? 'background:var(--accent);color:#ffffff;' : ''}">${esc(f.label + (n ? ` (${n})` : ''))}</button>`; };
  const chips = PICK_FILTERS.flatMap((f) => S.pickFilters[f.id].map((v) => `<button type="button" data-fm2="pf-pick" data-filter="${f.id}" data-value="${esc(v)}" aria-label="Remove filter ${esc(v)}" style="${CHIP}cursor:pointer;">${esc(v)} ${ICON('x', 11)}</button>`));
  let menu = '';
  if (open) {
    const totals = {};
    base.filter((r) => words.every((w) => resourceText(r).includes(w)) && passesFilters(r, open.all ? null : open.id)).forEach((r) => open.values(r).forEach((v) => { totals[v] = (totals[v] || 0) + 1; }));
    S.pickFilters[open.id].forEach((v) => { totals[v] = totals[v] || 0; });
    menu = `<div style="border:1px solid var(--line);border-radius:8px;padding:10px;display:flex;flex-direction:column;gap:6px;"><div style="font-size:12px;opacity:.8;">${esc(open.hint)}</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;max-height:190px;overflow:auto;">${Object.keys(totals).sort().map((v) => { const on = S.pickFilters[open.id].includes(v); return `<button type="button" data-fm2="pf-pick" data-filter="${open.id}" data-value="${esc(v)}" aria-pressed="${on}" style="${BTN}${on ? 'background:var(--accent);color:#ffffff;' : ''}font-size:12px;">${esc(v)} (${totals[v]})</button>`; }).join('')}</div></div>`;
  }
  return `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0;">${PICK_FILTERS.map(btn).join('')}${chips.join('')}${any ? `<button type="button" data-fm2="pf-clear" style="${BTN}border:0;background:transparent;color:var(--accent);">Clear filters</button>` : ''}</div>${menu}`;
}

function pickerResults() {
  const d = project();
  const link = S.picker.mode === 'link' || S.picker.mode === 'same';
  const wf = (d.workflows || []).find((w) => String(w.id) === String(S.picker.wfId));
  const here = new Set(((wf && wf.resourceIds) || []).map(String));
  let linked = new Set(), partial = new Map(), pathTotal = 0;
  if (S.picker.mode === 'link') {
    const cr = (d.resources || []).find((r) => String(r.id) === String(S.picker.resId));
    const ids = (S.picker.stepIds && S.picker.stepIds.length ? S.picker.stepIds : [S.picker.stepId]).map(String);
    const sts = cr ? ids.map((id) => (cr.steps || []).find((x) => String(x.id) === id)).filter(Boolean) : [];
    // a resource counts as linked only when EVERY end step of the path already continues into it; the ones that do not are added
    const per = sts.map((x) => new Set(crossLinks(cr, x, S.picker.wfId).map((c) => String(c.res && c.res.id))));
    if (per.length) linked = new Set([...per[0]].filter((id) => per.every((set) => set.has(id))));
    partial = new Map(); (d.resources || []).forEach((r) => { const n = per.filter((set) => set.has(String(r.id))).length; if (n && n < per.length) partial.set(String(r.id), n); });
    pathTotal = per.length;
  }
  const used = new Map();
  (d.workflows || []).forEach((w) => (w.resourceIds || []).forEach((id) => used.set(String(id), (used.get(String(id)) || 0) + 1)));
  const words = (S.picker.query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const base = (d.resources || []).filter((r) => !r.isArchived && !r.isManual && !(link && String(r.id) === String(S.picker.resId)));
  const narrowing = words.length > 0 || PICK_FILTERS.some((f) => S.pickFilters[f.id].length);
  const recent = S.picker.mode === 'link' ? [] : S.recent.map((id) => base.find((r) => String(r.id) === String(id))).filter(Boolean);
  let all = !narrowing && recent.length ? recent : base.filter((r) => words.every((w) => resourceText(r).includes(w)) && passesFilters(r));
  // when continuing to another resource, the ones already on the map come first
  if (S.picker.mode === 'link' && (narrowing || !recent.length)) all = all.map((r, i) => ({ r, i, rank: here.has(String(r.id)) ? 0 : used.get(String(r.id)) ? 1 : 2 })).sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.r);
  const rows = all.slice(0, PICK_LIMIT).map((r) => {
    const already = link ? linked.has(String(r.id)) : here.has(String(r.id));
    const n = used.get(String(r.id)) || 0;
    const tag = S.picker.mode === 'same' ? (n ? `on the map in ${n} ${n === 1 ? 'workflow' : 'workflows'}` : 'not on the map') : link ? (already ? (pathTotal > 1 ? 'already linked from every end of this path' : 'already linked from this step') : partial.has(String(r.id)) ? `linked from ${partial.get(String(r.id))} of ${pathTotal} ends, the rest will be added` : here.has(String(r.id)) ? 'in this workflow' : n ? `on the map in ${n} ${n === 1 ? 'workflow' : 'workflows'}, will be added here` : 'not on the map, will be added here')
      : (already ? 'already in this workflow' : n ? `in ${n} ${n === 1 ? 'workflow' : 'workflows'}` : 'not on the map');
    return `<button type="button" data-fm2="pick" data-res="${esc(r.id)}" ${already ? 'disabled' : ''} style="${BTN}width:100%;justify-content:space-between;padding:10px 12px;text-align:left;${already ? 'opacity:.5;cursor:default;' : ''}">
      <span style="min-width:0;overflow-wrap:anywhere;font-size:13px;">${esc(r.name || 'Untitled resource')}</span>
      <span style="display:flex;gap:6px;flex-shrink:0;"><span style="${CHIP}">${esc(r.type || 'Resource')}</span><span style="${CHIP}">${esc(tag)}</span></span></button>`;
  }).join('');
  const label = !narrowing && recent.length ? 'Recently used' : !all.length ? 'Nothing matches. Try fewer words or clear a filter.' : all.length > PICK_LIMIT ? `Showing ${PICK_LIMIT} of ${all.length}. Add a word to narrow the list.` : !narrowing ? `All ${all.length} resources` : `${all.length} found`;
  return `${pickFilterBar(base, words)}<div style="font-size:12px;opacity:.75;margin-bottom:8px;">${esc(label)}</div><div style="display:flex;flex-direction:column;gap:6px;">${rows}</div>`;
}

// Second step of continuing to another resource: where in that resource the flow picks up.
function viewChoiceHtml() {
  const target = (project().resources || []).find((r) => String(r.id) === String(S.picker.target));
  if (!target) return `<div style="font-size:12px;color:#ef4444;">That resource no longer exists.</div>`;
  const btn = (id, title, sub) => `<button type="button" data-fm2="pick-view" data-view="${esc(id)}" style="${BTN}width:100%;justify-content:space-between;padding:10px 12px;text-align:left;"><span style="min-width:0;overflow-wrap:anywhere;font-size:13px;">${esc(title)}</span><span style="${CHIP}flex-shrink:0;">${esc(sub)}</span></button>`;
  return `<div style="font-size:12px;opacity:.8;">Choose a view of <b>${esc(target.name || 'Untitled resource')}</b>.</div>
    <button type="button" data-fm2="pick-back" style="${BTN}align-self:flex-start;">${ICON('arrow-left', 13)} Choose a different resource</button>
    ${linkOptsHtml()}
    <div style="display:flex;flex-direction:column;gap:6px;">${(target.views || []).map((v) => { const n = viewUsers(target, v.id).length; return btn(v.id, v.name, `${n} ${n === 1 ? 'place' : 'places'}`); }).join('')}${btn('', 'New view', 'all paths, this link only')}</div>`;
}

// The two choices for a link to another resource, made here so the link does not have to be edited afterwards.
function linkOptsHtml() {
  const pk = S.picker; if (!pk || pk.mode !== 'link') return '';
  const box = (opt, title, sub) => `<label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;cursor:pointer;"><input type="checkbox" data-fm2="pick-opt" data-opt="${opt}" ${pk[opt] ? 'checked' : ''} style="margin-top:2px;"> <span>${title}<span style="display:block;font-size:11px;opacity:.75;">${sub}</span></span></label>`;
  return `<div style="display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid var(--line);border-radius:10px;">
    ${box('tag', 'Tag out only', 'Point to this resource without drawing its steps here. Use it for a hand-off to a resource in another stage.')}
    ${box('merge', 'Merge branches', 'Draw this resource once, centred under every path that ends by continuing into it.')}</div>`;
}

function entryHtml() {
  const d = project();
  const target = (d.resources || []).find((r) => String(r.id) === String(S.picker.target));
  if (!target) return `<div style="font-size:12px;color:#ef4444;">That resource no longer exists.</div>`;
  const live = (target.steps || []).filter((x) => x && !x.isArchived);
  const first = live[0];
  const same = S.picker.mode === 'same';
  const btn = (id, title, sub) => `<button type="button" data-fm2="pick-entry" data-step="${esc(id)}" style="${BTN}width:100%;justify-content:space-between;padding:10px 12px;text-align:left;"><span style="min-width:0;overflow-wrap:anywhere;font-size:13px;">${title}</span><span style="${CHIP}flex-shrink:0;">${esc(sub)}</span></button>`;
  const stepName = (id) => { const x = live.find((y) => String(y.id) === String(id)); return x ? (x.name || 'Untitled step') : ''; };
  const paths = same ? [] : pathsOf(target, effOutFn, refSplitFn);
  if (same) return `<div style="font-size:12px;opacity:.8;">Which step in <b>${esc(target.name || 'Untitled resource')}</b> is the same as this one?</div>
    <button type="button" data-fm2="pick-back" style="${BTN}align-self:flex-start;">${ICON('arrow-left', 13)} Choose a different resource</button>
    <div style="display:flex;flex-direction:column;gap:6px;">${live.map((x, i) => btn(x.id, esc(x.name || 'Untitled step'), (stepApp(x) ? stepApp(x) + ' &middot; ' : '') + 'step ' + (i + 1))).join('') || '<div style="font-size:12px;">This resource has no steps yet.</div>'}</div>`;
  return `<div style="font-size:12px;opacity:.8;">Choose where the flow picks up in <b>${esc(target.name || 'Untitled resource')}</b>.</div>
    <button type="button" data-fm2="pick-back" style="${BTN}align-self:flex-start;">${ICON('arrow-left', 13)} Choose a different resource</button>
    ${linkOptsHtml()}
    ${first ? `<div style="display:flex;flex-direction:column;gap:6px;">${btn(first.id, 'The start of the resource', first.name || 'Untitled step')}</div>` : '<div style="font-size:12px;">This resource has no steps yet.</div>'}
    ${paths.length ? `<div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;">A path</div><div style="display:flex;flex-direction:column;gap:6px;">${paths.map((p) => `<div style="padding-left:${p.depth * 18}px;">${btn(p.targetId, esc(p.name), 'starts at ' + stepName(p.targetId))}</div>`).join('')}</div>` : ''}
    <div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;">Or a specific step</div>
    <div style="display:flex;flex-direction:column;gap:6px;">${live.map((x, i) => btn(x.id, esc(x.name || 'Untitled step'), 'step ' + (i + 1))).join('')}</div>`;
}

function pickerHtml(model) {
  if (!S.picker) return '';
  let wfName = 'workflow', stageName = '';
  model.stageList.forEach((sg) => sg.workflows.forEach((w) => { if (String(w.wf.id) === String(S.picker.wfId)) { wfName = w.wf.name || 'Workflow'; stageName = sg.stage.name; } }));
  return `<div data-fm2="picker-bg" style="position:absolute;inset:0;z-index:5;background:rgba(0,0,0,0.5);padding:24px;box-sizing:border-box;display:flex;justify-content:center;align-items:flex-start;">
    <div role="dialog" aria-label="${S.picker.mode === 'link' ? 'Continue to another resource' : S.picker.mode === 'same' ? 'Group with the same step' : S.picker.mode === 'swap' ? 'Change starting resource' : 'Add a route'}" style="width:100%;max-height:100%;overflow:auto;box-sizing:border-box;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;">
        <div><div style="font-size:16px;font-weight:800;">${S.picker.mode === 'link' ? 'Continue to another resource' : S.picker.mode === 'same' ? 'Group with the same step in another resource' : S.picker.mode === 'swap' ? `Change the starting resource in ${esc(wfName)}` : `Add a route to ${esc(wfName)}`}</div>${stageName ? `<div style="font-size:11px;opacity:.7;">${esc(stageName)}</div>` : ''}</div>
        <button type="button" data-fm2="picker-close" style="${BTN}">${ICON('x', 13)} Cancel</button></div>
      ${S.error ? `<div style="padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#ef4444;font-size:12px;">${esc(S.error)}</div>` : ''}
      ${S.picker.chooseView ? viewChoiceHtml() : (S.picker.mode === 'link' || S.picker.mode === 'same') && S.picker.target ? entryHtml() : `${manualFormHtml()}<input id="fm2-pick-q" data-fm2="pick-q" type="text" placeholder="Search by name, type, app or trigger" value="${esc(S.picker.query || '')}" autocomplete="off" style="padding:12px 14px;border-radius:8px;border:2px solid var(--accent);background:transparent;color:var(--text-main);font:inherit;font-size:14px;">
      <div id="fm2-pick-results">${pickerResults()}</div>`}
    </div></div>`;
}

// A one-off manual step: something a person does that is not a form, email, Zap or other resource. It is stored as a
// single-step card marked isManual, so it sits on the map like any other route but is kept out of the resource library.
function manualFormHtml() {
  if (!S.picker || (S.picker.mode !== 'link' && S.picker.mode !== 'route')) return '';
  const after = S.picker.mode === 'link' ? 'after this step' : 'at the end of this workflow';
  return `<div style="display:flex;flex-direction:column;gap:8px;padding:12px;border:1px dashed var(--line);border-radius:10px;margin-bottom:6px;">
    <div style="font-size:13px;font-weight:700;">Or add a one-off manual step ${after}</div>
    <input id="fm2-manual-name" type="text" aria-label="Manual step name" placeholder="What happens, for example: Advisor calls the client" autocomplete="off" style="padding:10px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--text-main);font:inherit;font-size:13px;">
    <textarea id="fm2-manual-notes" aria-label="Manual step notes" rows="2" placeholder="Notes, optional" style="padding:10px 12px;border-radius:8px;border:1px solid var(--line);background:transparent;color:var(--text-main);font:inherit;font-size:13px;resize:vertical;"></textarea>
    <button type="button" data-fm2="manual-add" style="${BTN}align-self:flex-start;">${ICON('plus', 13)} Add manual step</button></div>`;
}

async function addManualStep(pk, name, notes) {
  const d = project();
  const title = String(name || '').trim();
  if (!title) throw new Error('Type what happens in this step first.');
  const uid = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const res = { id: `manual-${uid}`, name: title, type: 'General', isManual: true, description: String(notes || '').trim(), createdAt: new Date().toISOString(),
    steps: [{ id: `step_${uid}`, name: title, appName: '', description: String(notes || '').trim() }] };
  if (!Array.isArray(d.resources)) throw new Error('Could not add the step: this project has no resource list.');
  d.resources.push(res);
  try {
    if (pk.mode === 'link') await addLinks(pk.resId, pk.stepIds && pk.stepIds.length ? pk.stepIds : [pk.stepId], res.id, pk.wfId);
    else await addRoute(pk.wfId, res.id);
  } catch (e) {
    const i = d.resources.indexOf(res); if (i >= 0) d.resources.splice(i, 1);
    throw e;
  }
}

async function addRoute(wfId, resId) {
  const d = project();
  const wf = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  if (!wf) throw new Error(`Could not add the route: workflow ${wfId} was not found.`);
  if (!(d.resources || []).some((r) => String(r.id) === String(resId))) throw new Error('Could not add the route: that resource was not found.');
  wf.resourceIds = wf.resourceIds || [];
  if (wf.resourceIds.some((id) => String(id) === String(resId))) throw new Error('That resource is already in this workflow.');
  wf.resourceIds.push(resId);
  try { await save(); } catch (e) { wf.resourceIds = wf.resourceIds.filter((id) => String(id) !== String(resId)); throw e; }
}

// ---- actions ------------------------------------------------------------------------------------------------------------
// Callers change the data first and then save, so the screen is redrawn BEFORE the (slow) save finishes. Otherwise the boxes show
// the old state for a few seconds, and a click in that gap flips the new state back.
async function save() {
  draw();
  const p = OL().persist();
  if (p && typeof p.then === 'function') await p;
}

async function setStepField(resId, stepId, field, value) {
  const res = (project().resources || []).find((r) => String(r.id) === String(resId));
  if (!res) throw new Error(`Could not save: resource ${resId} was not found.`);
  const st = (res.steps || []).find((s) => String(s.id) === String(stepId));
  if (!st) throw new Error(`Could not save: step ${stepId} was not found.`);
  if (field === 'name' && st.zap) throw new Error('This step comes from a Zap import, so its name is set by Zapier.');
  const before = st[field], had = Object.prototype.hasOwnProperty.call(st, field);
  st[field] = value;
  try { await save(); } catch (e) { if (had) st[field] = before; else delete st[field]; throw e; }
}

// Where a route goes: the workflow list, as "Stage > Workflow".
function workflowChoices(d) {
  const stages = new Map((d.stages || []).map((st) => [String(st.id), st.name || 'Stage']));
  return (d.workflows || []).filter((w) => stages.has(String(w.stageId))).map((w) => ({ wf: w, label: `${stages.get(String(w.stageId))} > ${w.name || 'Workflow'}` }));
}

// Moves or copies a route to another workflow. The paths switched off on it (routeHidden) go with it.
async function placeRoute(mode, fromWfId, resId, toWfId) {
  const d = project();
  const from = (d.workflows || []).find((w) => String(w.id) === String(fromWfId));
  const to = (d.workflows || []).find((w) => String(w.id) === String(toWfId));
  if (!from) throw new Error(`Could not ${mode} the route: its workflow was not found.`);
  if (!to) throw new Error(`Could not ${mode} the route: the workflow you chose was not found.`);
  if (String(from.id) === String(to.id)) throw new Error('That route is already in this workflow.');
  if (!(from.resourceIds || []).some((id) => String(id) === String(resId))) throw new Error('That resource is not in the workflow you are moving it from.');
  if ((to.resourceIds || []).some((id) => String(id) === String(resId))) throw new Error('That resource is already in the workflow you chose.');
  const snap = { f: (from.resourceIds || []).slice(), t: (to.resourceIds || []).slice(), fh: from.routeHidden ? JSON.parse(JSON.stringify(from.routeHidden)) : undefined, th: to.routeHidden ? JSON.parse(JSON.stringify(to.routeHidden)) : undefined };
  const hid = (from.routeHidden || {})[String(resId)];
  to.resourceIds = (to.resourceIds || []).concat(resId);
  if (hid && hid.length) to.routeHidden = { ...(to.routeHidden || {}), [String(resId)]: hid.slice() };
  if (mode === 'move') {
    from.resourceIds = (from.resourceIds || []).filter((id) => String(id) !== String(resId));
    if (from.routeHidden) { const m = { ...from.routeHidden }; delete m[String(resId)]; if (Object.keys(m).length) from.routeHidden = m; else delete from.routeHidden; }
  }
  const undo = () => { from.resourceIds = snap.f; to.resourceIds = snap.t; if (snap.fh === undefined) delete from.routeHidden; else from.routeHidden = snap.fh; if (snap.th === undefined) delete to.routeHidden; else to.routeHidden = snap.th; };
  S.sel = { wfId: String(to.id), resId: String(resId), stepId: null };
  try { await save(); } catch (e) { undo(); S.sel = { wfId: String(from.id), resId: String(resId), stepId: null }; throw e; }
}

// Moves a step, and everything only reachable through it, to another workflow.
async function splitRoute(wfId, resId, stepId, toWfId) {
  const d = project();
  const from = (d.workflows || []).find((w) => String(w.id) === String(wfId)), to = (d.workflows || []).find((w) => String(w.id) === String(toWfId));
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  if (!from || !to || !res) throw new Error('Could not move from here: the route or the workflow was not found.');
  if (String(from.id) === String(to.id)) throw new Error('Choose a different workflow.');
  const g = stepGraph(res); const sid = String(stepId);
  if (!g.out.has(sid)) throw new Error('Could not move from here: that step no longer exists.');
  if (g.entries.includes(sid) || !g.preds.get(sid)) throw new Error('The first step of a route cannot be a move point. Use Move route for that.');
  if (splitsFrom(from, res.id).some((r) => String(r.stepId) === sid)) throw new Error('This step is already a move point.');
  const has = (to.resourceIds || []).some((id) => String(id) === String(res.id));
  const already = splitsInto(to, res.id).length > 0;
  if (has && !already) throw new Error('That workflow already has this resource as its own route. Choose another, or remove that route first.');
  const before = { s: from.routeSplits ? JSON.parse(JSON.stringify(from.routeSplits)) : undefined, ids: (to.resourceIds || []).slice() };
  from.routeSplits = { ...(from.routeSplits || {}), [String(res.id)]: splitsFrom(from, res.id).concat({ stepId: sid, toWf: String(to.id), added: !has }) };
  if (!has) to.resourceIds = (to.resourceIds || []).concat(res.id);
  try { await save(); } catch (e) { if (before.s === undefined) delete from.routeSplits; else from.routeSplits = before.s; to.resourceIds = before.ids; throw e; }
}
async function unsplitRoute(wfId, resId, stepId) {
  const d = project();
  const from = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  const rec = from && splitsFrom(from, resId).find((r) => String(r.stepId) === String(stepId));
  if (!rec) throw new Error('That move point no longer exists.');
  const to = (d.workflows || []).find((w) => String(w.id) === String(rec.toWf));
  const before = { s: JSON.parse(JSON.stringify(from.routeSplits)), ids: to ? (to.resourceIds || []).slice() : null };
  const rest = splitsFrom(from, resId).filter((r) => r !== rec);
  const map = { ...from.routeSplits }; if (rest.length) map[String(resId)] = rest; else delete map[String(resId)];
  if (Object.keys(map).length) from.routeSplits = map; else delete from.routeSplits;
  if (to && rec.added && !splitsInto(to, resId).length) to.resourceIds = (to.resourceIds || []).filter((id) => String(id) !== String(resId));   // the route only existed for this move
  try { await save(); } catch (e) { from.routeSplits = before.s; if (to) to.resourceIds = before.ids; throw e; }
}

// Swaps the resource a route starts from for another one, in the same place in the workflow.
async function swapResource(wfId, oldResId, newResId) {
  const d = project();
  const wf = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  if (!wf) throw new Error('Could not change the resource: the workflow was not found.');
  if (!(d.resources || []).some((r) => String(r.id) === String(newResId))) throw new Error('Could not change the resource: the one you chose was not found.');
  const ids = (wf.resourceIds || []).slice(); const at = ids.findIndex((id) => String(id) === String(oldResId));
  if (at < 0) throw new Error('Could not change the resource: the route is no longer in this workflow.');
  if (ids.some((id) => String(id) === String(newResId))) throw new Error('That resource is already in this workflow.');
  const beforeH = wf.routeHidden ? JSON.parse(JSON.stringify(wf.routeHidden)) : undefined;
  wf.resourceIds = ids.map((id, i) => (i === at ? newResId : id));
  if (wf.routeHidden) { const m = { ...wf.routeHidden }; delete m[String(oldResId)]; if (Object.keys(m).length) wf.routeHidden = m; else delete wf.routeHidden; }
  const prevSel = S.sel; S.sel = { wfId: String(wf.id), resId: String(newResId), stepId: null };
  try { await save(); } catch (e) { wf.resourceIds = ids; if (beforeH === undefined) delete wf.routeHidden; else wf.routeHidden = beforeH; S.sel = prevSel; throw e; }
}

// ---- rename and reorder stages and workflows ---------------------------------------------------------------------------------
async function renameItem(kind, id, name) {
  const d = project(); const list = kind === 'stage' ? d.stages : d.workflows;
  const it = (list || []).find((x) => String(x.id) === String(id));
  if (!it) throw new Error(`Could not rename: that ${kind} no longer exists.`);
  const text = String(name || '').trim();
  if (!text) throw new Error(`A ${kind} needs a name.`);
  if (text === it.name) return;
  const before = it.name; it.name = text;
  try { await save(); } catch (e) { it.name = before; throw e; }
}
// Drag and drop: the dragged item takes the place of the one it is dropped on (a stage among stages; a workflow among workflows,
// joining the stage of the workflow it lands on). A workflow dropped on a stage's own row goes to the end of that stage.
async function dropItem(kind, id, onKind, onId) {
  const d = project(); if (String(id) === String(onId) && kind === onKind) return;
  if (kind === 'stage') {
    if (onKind !== 'stage') return;
    const list = d.stages || []; const from = list.findIndex((x) => String(x.id) === String(id)), to = list.findIndex((x) => String(x.id) === String(onId));
    if (from < 0 || to < 0) throw new Error('Could not move: that stage no longer exists.');
    const before = list.slice(); const [it] = list.splice(from, 1); list.splice(to, 0, it);
    try { await save(); } catch (e) { list.splice(0, list.length, ...before); throw e; }
    return;
  }
  const list = d.workflows || []; const from = list.findIndex((x) => String(x.id) === String(id));
  if (from < 0) throw new Error('Could not move: that workflow no longer exists.');
  const w = list[from]; const before = list.slice(), stageBefore = w.stageId;
  if (onKind === 'stage') {
    if (!(d.stages || []).some((x) => String(x.id) === String(onId))) throw new Error('Could not move: that stage no longer exists.');
    list.splice(from, 1);
    let last = -1; list.forEach((x, k) => { if (String(x.stageId) === String(onId)) last = k; });
    w.stageId = onId; list.splice(last < 0 ? list.length : last + 1, 0, w);
  } else {
    const to = list.findIndex((x) => String(x.id) === String(onId));
    if (to < 0) throw new Error('Could not move: that workflow no longer exists.');
    const target = list[to]; list.splice(from, 1); w.stageId = target.stageId; list.splice(to, 0, w);
  }
  try { await save(); } catch (e) { list.splice(0, list.length, ...before); w.stageId = stageBefore; throw e; }
}
// Removes a workflow, or a stage with all its workflows. The resources stay in the library (they just are not placed any more).
// Steps that had been moved into a removed workflow come back to the route they were moved from.
async function deleteItem(kind, id) {
  const d = project();
  if (!Array.isArray(d.workflows)) d.workflows = [];
  const gone = new Set();
  if (kind === 'workflow') { if (!d.workflows.some((w) => String(w.id) === String(id))) throw new Error('Could not delete: that workflow no longer exists.'); gone.add(String(id)); }
  else {
    if (!(d.stages || []).some((x) => String(x.id) === String(id))) throw new Error('Could not delete: that stage no longer exists.');
    d.workflows.filter((w) => String(w.stageId) === String(id)).forEach((w) => gone.add(String(w.id)));
  }
  const snap = { stages: (d.stages || []).slice(), workflows: d.workflows.slice(), splits: new Map(d.workflows.map((w) => [w, w.routeSplits === undefined ? undefined : JSON.parse(JSON.stringify(w.routeSplits))])) };
  if (kind === 'stage') d.stages.splice(0, d.stages.length, ...d.stages.filter((x) => String(x.id) !== String(id)));
  d.workflows.splice(0, d.workflows.length, ...d.workflows.filter((w) => !gone.has(String(w.id))));
  d.workflows.forEach((w) => {
    if (!w.routeSplits) return;
    const next = {};
    Object.keys(w.routeSplits).forEach((rid) => { const keep = (w.routeSplits[rid] || []).filter((x) => !gone.has(String(x.toWf))); if (keep.length) next[rid] = keep; });
    if (Object.keys(next).length) w.routeSplits = next; else delete w.routeSplits;
  });
  try { await save(); } catch (e) {
    if (kind === 'stage') d.stages.splice(0, d.stages.length, ...snap.stages);
    d.workflows.splice(0, d.workflows.length, ...snap.workflows);
    snap.splits.forEach((v, w) => { if (v === undefined) delete w.routeSplits; else w.routeSplits = v; });
    throw e;
  }
  if (S.sel && gone.has(String(S.sel.wfId))) S.sel = null;
  if (kind === 'stage' && String(S.stage) === String(id)) S.stage = '__all';
}
// ---- add a stage or a workflow -------------------------------------------------------------------------------------------------
async function addStageOrWorkflow(kind, stageId, name) {
  const text = String(name || '').trim();
  if (!text) throw new Error(`Type a name for the ${kind} first.`);
  const d = project();
  const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  if (kind === 'stage') {
    if (!Array.isArray(d.stages)) d.stages = [];
    const item = { id: `stage-${stamp}`, name: text, width: 400 }; d.stages.push(item);
    try { await save(); } catch (e) { d.stages.splice(d.stages.indexOf(item), 1); throw e; }
  } else {
    if (!(d.stages || []).some((x) => String(x.id) === String(stageId))) throw new Error('Could not add: that stage no longer exists.');
    if (!Array.isArray(d.workflows)) d.workflows = [];
    const item = { id: `wf-${stamp}`, name: text, stageId, color: '#3dd9c5', resourceIds: [], description: '' }; d.workflows.push(item);
    try { await save(); } catch (e) { d.workflows.splice(d.workflows.indexOf(item), 1); throw e; }
  }
}
function manageHtml(model) {
  const d = project();
  const draft = S.manageDraft || {};
  const grip = (kind) => `<span draggable="true" data-fm2="manage-grip" title="Drag to rearrange" aria-label="Drag to rearrange this ${kind}" style="display:inline-flex;align-items:center;padding:4px 2px;cursor:grab;opacity:.6;">${ICON('grip-vertical', 15)}</span>`;
  const SQ = 'display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:26px;border-radius:6px;border:1px solid var(--line);background:transparent;cursor:pointer;padding:0 6px;flex-shrink:0;font:inherit;font-size:11px;font-weight:700;';
  const del = (kind, id, extra) => { const on = S.manageAsk === `${kind}|${id}`; return `<button type="button" data-fm2="manage-delete" data-kind="${kind}" data-id="${esc(id)}" aria-label="Delete ${kind}" title="Delete ${kind}" style="${SQ}color:#ef4444;${on ? 'background:#ef4444;border-color:#ef4444;color:#ffffff;padding:0 10px;' : ''}">${on ? `Click again to delete${extra ? ` (${extra})` : ''}` : ICON('x', 14)}</button>`; };
  const INPUT = 'flex:1;min-width:0;box-sizing:border-box;background:transparent;border:1px solid transparent;border-radius:6px;padding:5px 8px;color:var(--text-main);font:inherit;font-size:13px;';
  const wfRow = (w, routes) => `<div data-fm2="manage-row" data-kind="workflow" data-id="${esc(w.id)}" style="display:flex;align-items:center;gap:8px;padding:6px 8px;margin-left:34px;border:1px solid var(--line);border-radius:8px;background:var(--panel);">
      ${grip('workflow')}<input type="text" data-fm2="manage-name" data-kind="workflow" data-id="${esc(w.id)}" value="${esc(w.name || '')}" placeholder="Workflow name" aria-label="Workflow name" style="${INPUT}">
      <span style="font-size:11px;opacity:.7;white-space:nowrap;">${(w.resourceIds || []).length} ${(w.resourceIds || []).length === 1 ? 'resource' : 'resources'}</span>${del('workflow', w.id, `${routes} ${routes === 1 ? 'route comes' : 'routes come'} off the map`)}</div>`;
  const addWf = (sid) => `<div style="display:flex;align-items:center;gap:8px;margin-left:34px;"><input type="text" id="fm2-newwf-${esc(sid)}" value="${esc(draft['newwf-' + sid] || '')}" placeholder="Add a workflow to this stage, then press Enter" aria-label="New workflow name" style="${INPUT}border-color:var(--line);">
      <button type="button" data-fm2="manage-add-wf" data-id="${esc(sid)}" aria-label="Add workflow" title="Add workflow" style="${SQ}">${ICON('plus', 14)}</button></div>`;
  const card = (sg, si) => `<div data-fm2="manage-row" data-kind="stage" data-id="${esc(sg.stage.id)}" style="border:1px solid var(--line);border-radius:12px;padding:10px;background:rgba(127,127,127,0.06);display:flex;flex-direction:column;gap:6px;">
      <div style="display:flex;align-items:center;gap:8px;">${grip('stage')}<span style="width:22px;height:22px;border-radius:6px;background:#3dd9c5;color:#06201c;font-size:11px;font-weight:700;display:flex;align-items:center;justify-content:center;flex-shrink:0;">${si + 1}</span>
        <input type="text" data-fm2="manage-name" data-kind="stage" data-id="${esc(sg.stage.id)}" value="${esc(sg.stage.name || '')}" placeholder="Stage name" aria-label="Stage name" style="${INPUT}font-weight:700;">
        <span style="font-size:11px;opacity:.7;white-space:nowrap;">${sg.workflows.length} ${sg.workflows.length === 1 ? 'workflow' : 'workflows'}</span>${del('stage', sg.stage.id, `its ${sg.workflows.length} ${sg.workflows.length === 1 ? 'workflow' : 'workflows'} too`)}</div>
      ${sg.workflows.map((w) => wfRow(w.wf, w.routes.length)).join('')}${addWf(sg.stage.id)}</div>`;
  const ids = new Set((d.stages || []).map((x) => String(x.id)));
  const orphans = (d.workflows || []).filter((w) => !ids.has(String(w.stageId)));
  return `<div data-fm2="manage-bg" style="position:absolute;inset:0;z-index:5;background:rgba(0,0,0,0.5);padding:24px;box-sizing:border-box;display:flex;justify-content:center;align-items:flex-start;">
    <div role="dialog" aria-label="Edit stages and workflows" style="width:100%;max-height:100%;overflow:auto;box-sizing:border-box;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:0 18px 18px;">
      <div style="position:sticky;top:0;z-index:1;background:var(--panel);display:flex;justify-content:space-between;align-items:center;gap:12px;padding:16px 0 12px;border-bottom:1px solid var(--line);margin-bottom:12px;"><div style="font-size:18px;font-weight:800;">Stages and workflows</div><button type="button" data-fm2="manage-close" style="${BTN}">Close</button></div>
      <p style="margin:0 0 12px;font-size:12px;opacity:.75;">Drag the handle to rearrange. Drop a workflow on another workflow to put it there, or on a stage to move it to the end of that stage. Change a name and click away to save it. Deleting only takes things off the map: the resources and their steps stay in the library. The map follows this order.</p>
      ${S.error ? `<div role="alert" style="margin-bottom:12px;padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#ef4444;font-size:12px;">${esc(S.error)}</div>` : ''}
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(420px,1fr));gap:14px;align-items:start;">
        ${model.stageList.map(card).join('') || '<div style="font-size:12px;">No stages yet.</div>'}
        ${orphans.length ? `<div style="border:1px dashed var(--line);border-radius:12px;padding:10px;display:flex;flex-direction:column;gap:6px;"><div style="font-size:11px;font-weight:800;opacity:.7;">WORKFLOWS WITHOUT A STAGE: drag one onto a stage</div>${orphans.map((w) => wfRow(w, 0)).join('')}</div>` : ''}</div>
      <div style="display:flex;align-items:center;gap:8px;margin-top:14px;"><input type="text" id="fm2-newstage" value="${esc(draft.newstage || '')}" placeholder="Add a stage at the end, then press Enter" aria-label="New stage name" style="${INPUT}border:1px solid var(--line);max-width:420px;">
        <button type="button" data-fm2="manage-add-stage" style="${BTN}background:#3dd9c5;border-color:#3dd9c5;color:#06201c;">${ICON('plus', 13)} Add stage</button></div></div></div>`;
}

function placeHtml() {
  const d = project(); const pl = S.place;
  const here = new Set(); (d.workflows || []).forEach((w) => { if ((w.resourceIds || []).some((id) => String(id) === String(pl.resId))) here.add(String(w.id)); });
  if (pl.mode === 'split') { const ok = new Set(); const cur = (d.workflows || []).find((w) => String(w.id) === String(pl.wfId)); (d.workflows || []).forEach((w) => { if (cur && splitsFrom(cur, pl.resId).some((r) => String(r.toWf) === String(w.id))) ok.add(String(w.id)); }); ok.forEach((id) => here.delete(id)); here.add(String(pl.wfId)); }
  const words = (pl.query || '').toLowerCase().split(/\s+/).filter(Boolean);
  const choices = workflowChoices(d).filter((c) => words.every((x) => c.label.toLowerCase().includes(x)));
  const res = (d.resources || []).find((r) => String(r.id) === String(pl.resId));
  const chosen = choices.find((c) => String(c.wf.id) === String(pl.to));
  const rows = choices.map((c) => { const there = here.has(String(c.wf.id)); const on = String(pl.to) === String(c.wf.id);
    return `<button type="button" data-fm2="place-pick" data-wf="${esc(c.wf.id)}" ${there ? 'disabled' : ''} aria-pressed="${on}" style="${BTN}${on ? BTN_ON : ''}width:100%;justify-content:space-between;padding:10px 12px;text-align:left;${there ? 'opacity:.5;cursor:default;' : ''}"><span style="min-width:0;overflow-wrap:anywhere;">${esc(c.label)}</span>${there ? `<span style="${CHIP}">${String(c.wf.id) === String(pl.wfId) ? 'this workflow' : 'already has this route'}</span>` : ''}</button>`; }).join('');
  return `<div data-fm2="place-bg" style="position:absolute;inset:0;z-index:5;background:rgba(0,0,0,0.5);padding:24px;box-sizing:border-box;display:flex;justify-content:center;align-items:flex-start;">
    <div role="dialog" aria-label="${pl.mode === 'copy' ? 'Copy route to a workflow' : pl.mode === 'split' ? 'Move from here to another workflow' : 'Move route to another workflow'}" style="width:100%;max-height:100%;overflow:auto;box-sizing:border-box;background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:12px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;"><div style="font-size:16px;font-weight:800;">${pl.mode === 'copy' ? 'Copy route to a workflow' : pl.mode === 'split' ? `Move from &ldquo;${esc(pl.stepName || 'this step')}&rdquo; onward` : 'Move route to another workflow'}</div>
        <button type="button" data-fm2="place-close" style="${BTN}">${ICON('x', 13)} Cancel</button></div>
      <div style="font-size:12px;opacity:.8;">${esc(res ? (resName(res)) : 'This route')}</div>
      ${S.error ? `<div style="padding:10px 12px;border-radius:8px;background:rgba(239,68,68,0.14);color:#ef4444;font-size:12px;">${esc(S.error)}</div>` : ''}
      <input id="fm2-place-q" type="text" placeholder="Search stages and workflows" value="${esc(pl.query || '')}" autocomplete="off" style="padding:12px 14px;border-radius:8px;border:2px solid var(--accent);background:transparent;color:var(--text-main);font:inherit;font-size:14px;">
      <div id="fm2-place-results" style="display:flex;flex-direction:column;gap:6px;">${rows || '<div style="font-size:12px;">No workflows match.</div>'}</div>
      <button type="button" data-fm2="place-confirm" ${chosen ? '' : 'disabled'} style="${BTN}${chosen ? BTN_ON : 'opacity:.5;cursor:default;'}align-self:flex-start;">${chosen ? `${pl.mode === 'copy' ? 'Copy to' : 'Move to'} ${esc(chosen.label)}` : 'Choose a workflow above'}</button>
    </div></div>`;
}

async function removeRoute(wfId, resId) {
  const d = project();
  const wf = (d.workflows || []).find((w) => String(w.id) === String(wfId));
  if (!wf) throw new Error(`Could not remove the route: workflow ${wfId} was not found.`);
  const before = (wf.resourceIds || []).length;
  wf.resourceIds = (wf.resourceIds || []).filter((id) => String(id) !== String(resId));
  if (wf.resourceIds.length === before) throw new Error('Could not remove the route: that resource is not in this workflow.');
  // A manual step has no library entry, so removing it from its last workflow deletes it (and the links that led to it).
  const res = (d.resources || []).find((r) => String(r.id) === String(resId));
  let gone = null;
  if (res && res.isManual && !(d.workflows || []).some((w) => (w.resourceIds || []).some((id) => String(id) === String(res.id)))) {
    const idx = d.resources.indexOf(res), cut = [];
    d.resources.forEach((r) => (r.steps || []).forEach((st) => {
      const out = st.logic && Array.isArray(st.logic.out) ? st.logic.out : null;
      if (out && out.some((l) => String(l.targetId).startsWith(`${res.id}-`))) { cut.push({ st, out: out.slice() }); st.logic = { ...st.logic, out: out.filter((l) => !String(l.targetId).startsWith(`${res.id}-`)) }; }
    }));
    d.resources.splice(idx, 1); gone = { res, idx, cut };
  }
  try { await save(); } catch (e) {
    wf.resourceIds = (wf.resourceIds || []).concat(resId);
    if (gone) { d.resources.splice(gone.idx, 0, gone.res); gone.cut.forEach((c) => { c.st.logic = { ...c.st.logic, out: c.out }; }); }
    throw e;
  }
}

async function run(fn) {
  S.error = '';
  try { await fn(); } catch (e) { console.error('New map:', e); S.error = e.message || String(e); }
  draw();
}

// which hover "+" a click landed on: 'item' (top edge, near the right), 'asset' (middle of the right edge), or ''
function addHit(ev, card) {
  if (ev.clientX === 0 && ev.clientY === 0) return '';   // a keyboard "click" has no position
  const r = card.getBoundingClientRect(); if (!r.width) return '';
  const x = ev.clientX - r.left, y = ev.clientY - r.top, w = r.width, h = r.height;
  if (x >= w - 46 && x <= w - 22 && y >= -11 && y <= 13) return 'item';
  if (x >= w - 13 && x <= w + 11 && y >= h / 2 - 12 && y <= h / 2 + 12) return 'asset';
  return '';
}

function onClick(ev) {
  const el = ev.target.closest('[data-fm2]');
  if (!el) { if (S.printMenu || S.optMenu) { S.printMenu = false; S.optMenu = false; draw(); } return; }
  const kind = el.dataset.fm2;
  if (S.optMenu && !['opt-menu', 'show-toggle', 'merge-repeats', 'group-versions'].includes(kind)) S.optMenu = false;
  if (S.printMenu && kind !== 'print-menu' && kind !== 'print-go') S.printMenu = false;   // export-map closes it too
  if (kind === 'close') {
    if (oldMapOff()) { closeFlowMap2(); window.location.hash = '#/client-dashboard/' + window.state.activeClientId; return; }   // no old map to fall back to
    _dismissed = true; return closeFlowMap2();
  }
  if (kind === 'plan-enter') { S.mode = 'plan'; S.picker = null; S.sel = null; S.notice = ''; return draw(); }
  if (kind === 'plan-exit') { S.mode = 'map'; return draw(); }
  if (kind.startsWith('plan-') && planUI.onClick(kind, el)) return;
  if (kind === 'close-panel') { S.sel = null; S.confirmRemove = null; return draw(); }
  if (kind === 'add-route') { S.picker = { mode: 'route', wfId: el.dataset.wf, query: '' }; S.notice = ''; return draw(); }
  if (kind === 'same-add') { S.picker = { mode: 'same', wfId: el.dataset.wf, resId: el.dataset.res, stepId: el.dataset.step, query: '' }; S.notice = ''; return draw(); }
  if (kind === 'same-remove') return run(async () => { await leaveGroup(el.dataset.res, el.dataset.step); S.notice = 'Left the group.'; });
  if (kind === 'view-save') {
    const name = (el.parentElement.querySelector('input[data-fm2="view-name"]') || {}).value;
    return run(async () => { await saveView(el.dataset.srcRes, el.dataset.srcStep, el.dataset.target, name); S.notice = 'View saved.'; });
  }
  if (kind === 'view-delete') {
    const id = String(el.dataset.view);
    if (S.armView !== id) { S.armView = id; return draw(); }
    S.armView = '';
    return run(async () => { await deleteView(el.dataset.res, id); S.notice = 'View deleted. Links that used it keep their paths.'; });
  }
  if (kind === 'rview-save') return run(async () => { const v = (document.getElementById('fm2-rview-name') || {}).value; await saveRouteView(el.dataset.wf, el.dataset.res, v); S.notice = 'View saved.'; });
  if (kind === 'view-all') { S.allViews[el.dataset.view] = true; return draw(); }
  if (kind === 'view-copy') return run(async () => { await copyView(el.dataset.srcRes, el.dataset.srcStep, el.dataset.target); S.notice = 'Saved as a new view.'; });
  if (kind === 'pick-view') {
    const pk = S.picker; if (!pk || !pk.target || !pk.chooseView) return;
    return run(async () => {
      const wasHere = ((project().workflows || []).find((w) => String(w.id) === String(pk.wfId)) || {}).resourceIds || [];
      const added = !wasHere.some((id) => String(id) === String(pk.target));
      await addLinks(pk.resId, pk.stepIds || [pk.stepId], pk.target, pk.wfId, pk.entry, el.dataset.view || '', { tag: !!pk.tag, merge: !!pk.merge });
      S.picker = null; S.notice = added && !pk.tag ? 'Link added. The resource was also added to this workflow.' : 'Link added.';
    });
  }
  if (kind === 'swap-start') { S.picker = { mode: 'swap', wfId: el.dataset.wf, resId: el.dataset.res, query: '' }; S.notice = ''; return draw(); }
  if (kind === 'place-move' || kind === 'place-copy') { S.place = { mode: kind === 'place-copy' ? 'copy' : 'move', wfId: el.dataset.wf, resId: el.dataset.res, query: '', to: '' }; S.notice = ''; S.error = ''; return draw(); }
  if (kind === 'split-start') { S.place = { mode: 'split', wfId: el.dataset.wf, resId: el.dataset.res, stepId: el.dataset.step, stepName: el.dataset.name, query: '', to: '' }; S.notice = ''; S.error = ''; return draw(); }
  if (kind === 'unsplit') return run(async () => { await unsplitRoute(el.dataset.wf, el.dataset.res, el.dataset.step); S.notice = 'Move point removed.'; });
  if (kind === 'jump-route') {
    const w = (project().workflows || []).find((x) => String(x.id) === String(el.dataset.wf)); if (!w) return;
    S.stage = String(w.stageId); S.sel = null; if (S.view !== 'steps') S.view = 'steps'; draw();
    const a = document.getElementById(`fm2-route-${el.dataset.wf}-${el.dataset.res}`) || document.getElementById('fm2-wf-' + el.dataset.wf);
    // land on the matching tag-out marker at the other end, not on the stage or resource header
    const q = (attr, v) => Array.from(document.querySelectorAll(`[${attr}]`)).find((n) => n.getAttribute(attr) === v);
    const mark = el.dataset.tagout ? q('data-tagin', el.dataset.tagout) : el.dataset.tagin ? q('data-tagout', el.dataset.tagin) : null;
    const goal = mark || a;
    if (goal && goal.scrollIntoView) goal.scrollIntoView({ block: mark ? 'center' : 'start', inline: 'center' });
    flash(goal);
    return;
  }
  if (kind === 'jump') {
    const w = (project().workflows || []).find((x) => String(x.id) === String(el.dataset.wf)); if (!w) return;
    S.stage = String(w.stageId); S.sel = null; draw();
    const q = (attr, v) => Array.from(document.querySelectorAll(`[${attr}]`)).find((n) => n.getAttribute(attr) === v);
    const mark = el.dataset.splitout ? q('data-splitin', el.dataset.splitout) : el.dataset.splitin ? q('data-splitout', el.dataset.splitin) : null;
    const a = mark || document.getElementById('fm2-wf-' + el.dataset.wf);
    if (a && a.scrollIntoView) a.scrollIntoView({ block: mark ? 'center' : 'start', inline: 'center' });
    flash(a);
    return;
  }
  if (kind === 'show-toggle') { const k = el.dataset.key; if (!['showData', 'showNames', 'showWho', 'showAssets', 'showFrames'].includes(k)) return; S[k] = !S[k]; try { if (k === 'showData') localStorage.setItem('fm2_show_data', S[k] ? '1' : '0'); } catch (e) { /* kept for this visit only */ } return draw(); }
  if (kind === 'flatten-branches') { try { localStorage.setItem('fm2_flatten', flattenOn() ? '0' : '1'); } catch (e) { throw new Error('This browser would not remember the setting.'); } return draw(); }
  if (kind === 'merge-repeats') { try { localStorage.setItem('fv_merge_tails', mergeOn() ? '0' : '1'); } catch (e) { throw new Error('This browser would not remember the setting.'); } return draw(); }
  if (kind === 'group-versions') { if (typeof OL().openGroupVersions !== 'function') { S.error = 'Group versions is not loaded. Refresh the page and try again.'; return draw(); } return OL().openGroupVersions(); }
  if (kind === 'old-map') { _oldNow = true; try { sessionStorage.setItem(PREF_OLD, '1'); } catch (e) { /* kept in memory for this page */ } closeFlowMap2(); return; }
  if (kind === 'cond-edit') { S.condEdit = `${el.dataset.res}|${el.dataset.step}|${el.dataset.target}`; S.focusAt = 'fm2-cond-input'; return draw(); }
  if (kind === 'cond-cancel') { S.condEdit = ''; return draw(); }
  if (kind === 'cond-save') return run(async () => { const t = document.getElementById('fm2-cond-input'); await setLinkRule(el.dataset.res, el.dataset.step, el.dataset.target, t ? t.value : ''); S.condEdit = ''; });
  if (kind === 'search-next') return stepSearch(1);
  if (kind === 'search-prev') return stepSearch(-1);
  if (kind === 'search-clear') { S.search = { q: '', idx: 0, n: 0 }; const i = document.getElementById('fm2-search'); if (i) i.value = ''; return applySearch(false); }
  if (kind === 'ver-toggle') { const g = el.dataset.g; S.verOpen = { ...(S.verOpen || {}), [g]: !(S.verOpen || {})[g] }; return draw(); }
  if (kind === 'print-menu') { S.printMenu = !S.printMenu; S.optMenu = false; return draw(); }
  if (kind === 'opt-menu') { S.optMenu = !S.optMenu; S.printMenu = false; return draw(); }
  if (kind === 'print-go') {
    const v = el.dataset.v; S.printMenu = false;
    return run(async () => {
      if (v === 'diagram-portrait' || v === 'diagram-landscape') { S.view = 'steps'; S.sel = null; S.itemPop = null; draw(); printMap(v === 'diagram-portrait' ? 'portrait' : 'landscape'); }
      else { draw(); printOld(v); }
    });
  }
  if (kind === 'export-map') return run(async () => { exportCsv(buildModel(project())); });
  if (kind === 'reply-open') { S.replyOpen = `${el.dataset.res}|${el.dataset.step}|${el.dataset.id}`; S.replyDraft = ''; S.focusAt = 'fm2-reply-text'; return draw(); }
  if (kind === 'reply-cancel') { S.replyOpen = ''; S.replyDraft = ''; return draw(); }
  if (kind === 'reply-add') return run(async () => { const t = document.getElementById('fm2-reply-text'); await addReply(project, save, el.dataset.res, el.dataset.step, el.dataset.id, t ? t.value : ''); S.replyOpen = ''; S.replyDraft = ''; });
  if (kind === 'reply-remove') return run(() => removeReply(project, save, el.dataset.res, el.dataset.step, el.dataset.id, el.dataset.reply));
  if (kind === 'item-pop') {
    if (el.dataset.wf) { S.sel = { wfId: el.dataset.wf, resId: el.dataset.res, stepId: el.dataset.step }; S.confirmRemove = null; S.notice = ''; }   // the window belongs to the selected step
    S.itemPop = { resId: el.dataset.res, stepId: el.dataset.step }; S.focusAt = 'fm2-item-text'; return draw();
  }
  if (kind === 'item-pop-close') { S.itemPop = null; return draw(); }
  if (kind === 'sub-toggle') { const k = `${el.dataset.res}|${el.dataset.step}`; S.subOpen[k] = !S.subOpen[k]; return draw(); }
  if (kind === 'item-suggest') { S.itemKind = 'question'; S.itemDraft = { ...(S.itemDraft || {}), text: el.dataset.text }; S.focusAt = 'fm2-item-text'; return draw(); }
  if (kind === 'item-kind') { S.itemKind = el.dataset.kind; return draw(); }
  if (kind === 'item-add') {
    return run(async () => {
      const g = (id) => { const e = document.getElementById(id); return e ? e.value : ''; };
      await addItem(project, save, el.dataset.res, el.dataset.step, { kind: S.itemKind, text: g('fm2-item-text'), who: g('fm2-item-who'), due: g('fm2-item-due') });
      S.itemDraft = {};
    });
  }
  if (kind === 'item-done') return run(async () => { const st = ((project().resources || []).find((r) => String(r.id) === String(el.dataset.res)) || {}).steps; const step = (st || []).find((x) => String(x.id) === String(el.dataset.step));
    const it = step && [].concat(step.question && step.question.text ? [{ id: 'legacy', done: !!step.question.done }] : [], step.items || []).find((i) => i.id === el.dataset.id);
    if (!it) throw new Error('That item no longer exists.'); await updateItem(project, save, el.dataset.res, el.dataset.step, el.dataset.id, { done: !it.done }); });
  if (kind === 'item-remove') return run(() => removeItem(project, save, el.dataset.res, el.dataset.step, el.dataset.id));
  if (kind === 'items-filter') { S.itemsFilter = el.dataset.val; return draw(); }
  if (kind === 'items-kind') { S.itemsKind = el.dataset.val; return draw(); }
  if (kind === 'items-copy') {
    return run(async () => { const text = itemsText(collectEntries(buildModel(project()))); if (!navigator.clipboard || !navigator.clipboard.writeText) throw new Error('Copying is not available in this browser.'); await navigator.clipboard.writeText(text); S.notice = 'Copied the list.'; });
  }
  if (kind === 'item-jump') {
    const wf = (project().workflows || []).find((w) => (w.resourceIds || []).some((id) => String(id) === String(el.dataset.res)));
    S.view = 'steps'; S.stage = '__all'; S.sel = { wfId: wf ? String(wf.id) : '', resId: el.dataset.res, stepId: el.dataset.step }; S.notice = ''; return draw();
  }
  if (kind === 'asset-open') { S.assetForm = { resId: el.dataset.res, stepId: el.dataset.step, mode: 'library', q: '' }; return draw(); }
  if (kind === 'asset-type-menu') { if (S.assetForm) S.assetForm.menu = !S.assetForm.menu; return draw(); }
  if (kind === 'asset-type') { if (S.assetForm) { const l = S.assetForm.types || [], v = el.dataset.value; S.assetForm.types = l.includes(v) ? l.filter((x) => x !== v) : l.concat(v); } return draw(); }
  if (kind === 'asset-type-clear') { if (S.assetForm) { S.assetForm.types = []; S.assetForm.menu = false; } return draw(); }
  if (kind === 'asset-close') { S.assetForm = null; return draw(); }
  if (kind === 'asset-mode') { if (S.assetForm) S.assetForm.mode = el.dataset.mode; return draw(); }
  if (kind === 'asset-pick') {
    return run(async () => { const r = (project().resources || []).find((x) => String(x.id) === String(el.dataset.id)); if (!r) throw new Error('That library item no longer exists.');
      await addAsset(project, save, el.dataset.res, el.dataset.step, { libId: r.id, name: r.name, kind: calloutKindForType(r.type) || 'other' }); S.recentAssets = [String(r.id)].concat((S.recentAssets || []).filter((x) => String(x) !== String(r.id))).slice(0, 5); S.assetForm = null; });
  }
  if (kind === 'asset-add-hand') {
    return run(async () => { const g = (id) => { const e = document.getElementById(id); return e ? e.value : ''; };
      await addAsset(project, save, el.dataset.res, el.dataset.step, { kind: g('fm2-asset-kind') || 'other', name: g('fm2-asset-name'), url: g('fm2-asset-url'), note: g('fm2-asset-note') }); S.assetForm = null; });
  }
  if (kind === 'asset-edit') { if (typeof OL().openResourceModal !== 'function') throw new Error('The asset editor is not loaded. Refresh the page and try again.'); return OL().openResourceModal(el.dataset.id); }
  if (kind === 'asset-remove') return run(() => removeAsset(project, save, el.dataset.res, el.dataset.step, el.dataset.id));
  if (kind === 'manage-open') { S.manage = true; S.error = ''; return draw(); }
  if (kind === 'manage-close') { S.manage = false; S.manageAsk = ''; S.manageDraft = {}; S.error = ''; return draw(); }
  if (kind === 'manage-bg') { if (ev.target === el) { S.manage = false; draw(); } return; }
  if (kind === 'manage-add-stage' || kind === 'manage-add-wf') {
    const isStage = kind === 'manage-add-stage'; const fid = isStage ? 'fm2-newstage' : `fm2-newwf-${el.dataset.id}`; const f = document.getElementById(fid);
    return run(async () => { await addStageOrWorkflow(isStage ? 'stage' : 'workflow', el.dataset.id, f ? f.value : ''); S.manageDraft = {}; });
  }
  if (kind === 'manage-delete') {
    const key = `${el.dataset.kind}|${el.dataset.id}`;
    if (S.manageAsk !== key) { S.manageAsk = key; return draw(); }
    S.manageAsk = '';
    return run(() => deleteItem(el.dataset.kind, el.dataset.id));
  }
  if (kind === 'place-close') { S.place = null; return draw(); }
  if (kind === 'place-bg') { if (ev.target === el) { S.place = null; draw(); } return; }
  if (kind === 'place-pick') { if (S.place) S.place.to = el.dataset.wf; return draw(); }
  if (kind === 'place-confirm') {
    const pl = S.place; if (!pl || !pl.to) return;
    if (pl.mode === 'split') return run(async () => { await splitRoute(pl.wfId, pl.resId, pl.stepId, pl.to); const lab = wfLabel(pl.to); S.place = null; S.notice = `Moved from here onward to ${lab}.`; });
    return run(async () => { await placeRoute(pl.mode, pl.wfId, pl.resId, pl.to); const lab = (workflowChoices(project()).find((c) => String(c.wf.id) === String(pl.to)) || {}).label || 'the workflow'; S.place = null; S.notice = `${pl.mode === 'copy' ? 'Copied' : 'Moved'} to ${lab}.`; });
  }
  if (kind === 'draft') {
    return run(async () => {
      const src = (project().resources || []).find((x) => x && String(x.id) === String(el.dataset.res));
      const made = await planUI.startDraftFrom(src);
      Object.assign(S.plan, emptyPlan(), { text: made.text, name: made.name, draftId: made.id, compareOf: made.compareOf, compare: true });
      S.mode = 'plan'; S.picker = null; S.sel = null; S.notice = '';
    });
  }
  if (kind === 'fold') { S.fold[el.dataset.key] = !S.fold[el.dataset.key]; return draw(); }
  if (kind === 'picker-close') { S.picker = null; return draw(); }
  if (kind === 'add-link') { S.picker = { mode: 'link', wfId: el.dataset.wf, resId: el.dataset.res, stepId: el.dataset.step, query: '' }; S.notice = ''; return draw(); }
  if (kind === 'via-open') {   // from a step inside a copy to the link that draws this copy, where its paths are chosen
    const v = S.sel && S.sel.via; if (!v) return;
    S.sel = { wfId: S.sel.wfId, resId: v.resId, stepId: v.stepId, via: null }; S.openUI = { ...(S.openUI || {}), [`more|${v.stepId}|${v.targetId}`]: true }; return draw();
  }
  if (kind === 'link-cut-via') { const d = el.dataset; return run(() => setLinkPaths(d.srcRes, d.srcStep, d.viaTarget, d.path, 'toggle')); }
  if (kind === 'link-cut') {
    const { wf: wfId, res: resId, target } = el.dataset; const include = !!el.checked;
    return run(async () => { await setLinkIncluded(wfId, resId, target, include); });
  }
  if (kind === 'link-path-toggle' || kind === 'link-path-all' || kind === 'link-path-show-all') {
    const dsx = el.dataset; const mode = kind === 'link-path-all' ? 'all' : kind === 'link-path-show-all' ? 'show-all' : 'toggle';
    return run(() => setLinkPaths(dsx.srcRes, dsx.srcStep, dsx.target, dsx.path, mode));
  }
  if (kind === 'path-show-all') {
    const { wf: wfId, res: resId } = el.dataset;
    return run(async () => { const { res } = routeOf(wfId, resId); await setPaths(wfId, resId, new Set(pathsOf(res, effOutFn, refSplitFn).map((p) => p.key))); });
  }
  if (kind === 'path-toggle' || kind === 'path-all') {
    const { wf: wfId, res: resId, path: key } = el.dataset;
    return run(async () => {
      const { res } = routeOf(wfId, resId); const wf = routeOf(wfId, resId).wf;
      const paths = pathsOf(res, effOutFn, refSplitFn);
      const hidden = new Set(((wf.routeHidden || {})[String(res.id)] || []).map(String));
      await setPaths(wfId, resId, toggledTicks(paths, tickedPaths(paths, hidden), key, { all: kind === 'path-all' }));
    });
  }
  if (kind === 'path-continue') {
    const route = (() => { try { return { wf: routeOf(el.dataset.wf, el.dataset.res).wf, res: routeOf(el.dataset.wf, el.dataset.res).res }; } catch (e) { return null; } })();
    const p = route && pathOf(route, el.dataset.path);
    if (!p || !p.ends.length) return run(async () => { throw new Error('That path has no end step to continue from.'); });
    S.picker = { mode: 'link', wfId: el.dataset.wf, resId: el.dataset.res, stepId: p.ends[0], stepIds: p.ends, query: '' }; S.notice = ''; return draw();
  }
  if (kind === 'path-unlink') {
    const { wf: wfId, res: resId, path: key, target } = el.dataset;
    return run(async () => {
      const r = routeOf(wfId, resId); const p = pathOf(r, key);
      if (!p) throw new Error('That path no longer exists.');
      await removeLinks(resId, p.ends, target); S.notice = 'Link removed.';
    });
  }
  if (kind === 'remove-link') { const sel = S.sel; if (!sel || sel.stepId == null) return; return run(async () => { await removeLink(sel.resId, sel.stepId, el.dataset.target); S.notice = 'Link removed.'; }); }
  if (kind === 'picker-bg') { if (ev.target === el) { S.picker = null; draw(); } return; }
  if (kind === 'pick-q') return;
  if (kind === 'manual-add') {
    const pk = S.picker; if (!pk) return;
    const nm = document.getElementById('fm2-manual-name'), nt = document.getElementById('fm2-manual-notes');
    return run(async () => { await addManualStep(pk, nm && nm.value, nt && nt.value); S.picker = null; S.notice = 'Manual step added.'; });
  }
  if (kind === 'pick-opt') { const pk = S.picker; if (!pk) return; const on = !!el.checked; pk.tag = el.dataset.opt === 'tag' ? on : (on ? false : pk.tag); pk.merge = el.dataset.opt === 'merge' ? on : (on ? false : pk.merge); return draw(); }
  if (kind === 'pick-back') { if (S.picker) { S.picker.target = ''; S.picker.query = ''; S.picker.chooseView = false; } return draw(); }
  if (kind === 'pick-entry') {
    const pk = S.picker; if (!pk || !pk.target) return;
    if (pk.mode === 'link' && !pk.chooseView) {
      const tg = (project().resources || []).find((r) => String(r.id) === String(pk.target));
      if (tg && (tg.views || []).length) { pk.entry = el.dataset.step; pk.chooseView = true; return draw(); }   // saved views exist: choose one
    }
    if (pk.mode === 'same') return run(async () => { await setSame(pk.resId, pk.stepId, pk.target, el.dataset.step); S.picker = null; S.notice = 'Grouped. Both steps now show the same systems.'; });
    return run(async () => {
      const wasHere = ((project().workflows || []).find((w) => String(w.id) === String(pk.wfId)) || {}).resourceIds || [];
      const added = !wasHere.some((id) => String(id) === String(pk.target));
      await addLinks(pk.resId, pk.stepIds || [pk.stepId], pk.target, pk.wfId, el.dataset.step, undefined, { tag: !!pk.tag, merge: !!pk.merge });
      S.picker = null; S.notice = added && !pk.tag ? 'Link added. The resource was also added to this workflow.' : 'Link added.';
    });
  }
  if (kind === 'group-create') return run(async () => { const v = (document.getElementById('fm2-group-new') || {}).value; await createGroup(el.dataset.res, el.dataset.step, v); delete S.openUI[`group-new|${el.dataset.res}|${el.dataset.step}`]; });
  if (kind === 'ms-create') return run(async () => { const v = (document.getElementById('fm2-ms-new') || {}).value; await setMilestone(el.dataset.res, el.dataset.step, v); delete S.openUI[`ms-new|${el.dataset.res}|${el.dataset.step}`]; });
  if (kind === 'ms-types') return window.OL.openMilestoneTypeManager();
  if (kind === 'ms-remove') return run(() => setMilestone(el.dataset.res, el.dataset.step, null));
  if (kind === 'open-toggle') { S.openUI[el.dataset.key] = !S.openUI[el.dataset.key]; return draw(); }
  if (kind === 'stop-here') return run(() => stopHere(el.dataset.wf, el.dataset.res, el.dataset.step));
  if (kind === 'pf-toggle') { S.pickMenu = S.pickMenu === el.dataset.filter ? '' : el.dataset.filter; return draw(); }
  if (kind === 'pf-pick') { const l = S.pickFilters[el.dataset.filter], v = el.dataset.value; S.pickFilters[el.dataset.filter] = l.includes(v) ? l.filter((x) => x !== v) : l.concat(v); return draw(); }
  if (kind === 'pf-clear') { S.pickFilters = { type: [], app: [], start: [] }; return draw(); }
  if (kind === 'pick') {
    S.recent = [el.dataset.res].concat(S.recent.filter((x) => String(x) !== String(el.dataset.res))).slice(0, 5);
    const pk = S.picker; if (!pk) return;
    if (pk.mode === 'link' || pk.mode === 'same') { pk.target = el.dataset.res; return draw(); }   // next: where in that resource
    if (pk.mode === 'swap') return run(async () => { await swapResource(pk.wfId, pk.resId, el.dataset.res); S.picker = null; S.notice = 'Starting resource changed.'; });
    return run(async () => { await addRoute(pk.wfId, el.dataset.res); S.picker = null; S.notice = 'Route added to this workflow.'; });
  }
  if (kind === 'stage') { S.stage = el.dataset.stage; S.sel = null; S.confirmRemove = null; S.notice = ''; return draw(); }
  if (kind === 'd-show') { S[el.dataset.key] = !S[el.dataset.key]; return draw(); }
  if (kind === 'd-tab') { S.dataTab = el.dataset.tab; S.dataError = ''; return draw(); }
  if (kind === 'd-pick') { S.dataPick = el.dataset.id; S.dataSource = ''; S.dataDraft = ''; S.dataError = ''; return draw(); }
  if (kind === 'd-dest') { S.destPick = el.dataset.id; return draw(); }
  if (kind === 'd-follow') { S.follow = S.follow === el.dataset.id ? '' : el.dataset.id; if (S.follow) { S.view = 'steps'; } return draw(); }
  if (kind === 'd-rename') { const s = dataModel(project()).sources[el.dataset.src]; S.dataSource = el.dataset.src; S.dataDraft = s && s.approved ? s.approved : ''; S.dataError = ''; return draw(); }
  if (kind === 'd-cancel') { S.dataSource = ''; S.dataError = ''; return draw(); }
  if (kind === 'd-approve' || kind === 'd-approve-twins') {
    const m0 = dataModel(project()); const s0 = m0.sources[el.dataset.src];
    const ids = [el.dataset.src].concat(kind === 'd-approve-twins' && s0 ? Object.values(m0.sources).filter((o) => o.id !== s0.id && o.path === s0.path && !o.approved).map((o) => o.id) : []);
    return run(async () => {
      try { const use = await nameSources(ids, S.dataDraft); S.dataSource = ''; S.dataError = ''; S.dataPick = `n:${use.toLowerCase()}`; if (S.follow) S.follow = S.dataPick; draw(); }
      catch (e) { S.dataError = e.message || String(e); draw(); }
    });
  }
  if (kind === 'd-clear') return run(async () => { await clearName(el.dataset.src); S.dataPick = ''; S.follow = ''; S.dataSource = ''; draw(); });
  if (kind === 'd-add-res') { S.add = { ...S.add, res: el.dataset.id, step: '' }; S.dataError = ''; return draw(); }
  if (kind === 'd-add-step') { S.add = { ...S.add, step: el.dataset.id }; S.dataError = ''; return draw(); }
  if (kind === 'd-add-action') { S.add = { ...S.add, action: el.dataset.id }; return draw(); }
  if (kind === 'd-add-save') {
    return run(async () => {
      try { await addHandEntry(S.add); S.add = { ...S.add, name: '', to: '' }; S.dataError = ''; draw(); }
      catch (e) { S.dataError = e.message || String(e); draw(); }
    });
  }
  if (kind === 'd-hand-remove') return run(async () => { await removeHandEntry(el.dataset.res, el.dataset.step, Number(el.dataset.index)); S.follow = ''; draw(); });
  if (kind === 'view') { S.view = el.dataset.view; return draw(); }
  if (kind === 'route') { S.sel = { wfId: el.dataset.wf, resId: el.dataset.res, stepId: null }; S.confirmRemove = null; S.notice = ''; return draw(); }
  if (kind === 'step') {   // a click on one of the hover "+" buttons (drawn on the card edge) opens the matching editor
    const hit = addHit(ev, el);
    if (hit) {
      S.sel = { wfId: el.dataset.wf, resId: el.dataset.res, stepId: el.dataset.step }; S.confirmRemove = null; S.notice = '';
      if (hit === 'item') { S.itemPop = { resId: el.dataset.res, stepId: el.dataset.step }; S.focusAt = 'fm2-item-text'; }
      else { S.assetForm = { resId: el.dataset.res, stepId: el.dataset.step, mode: 'library', q: '' }; S.focusAt = 'fm2-asset-q'; }
      return draw();
    }
  }
  if (kind === 'step' && S.view === 'timeline' && S.tlMode === 'mark') {
    return run(async () => { const res = (project().resources || []).find((r) => String(r.id) === String(el.dataset.res)); const st = res && (res.steps || []).find((x) => String(x.id) === String(el.dataset.step));
      if (!st) throw new Error('That step no longer exists.'); await setMilestone(res.id, st.id, st.milestone ? null : (st.name || 'Milestone')); });
  }
  if (kind === 'step' && S.view === 'timeline' && S.tlMode === 'time') { S.tlTiming = { resId: el.dataset.res, stepId: el.dataset.step }; S.error = ''; return draw(); }
  if (kind === 'tl-wide-on' || kind === 'tl-wide-off') { S.tlWide = kind === 'tl-wide-on'; return draw(); }
  if (kind === 'tl-mark' || kind === 'tl-time') { const m = kind === 'tl-mark' ? 'mark' : 'time'; S.tlMode = S.tlMode === m ? '' : m; return draw(); }
  if (kind === 'tl-mremove') return run(() => setMilestone(el.dataset.res, el.dataset.step, null));
  if (kind === 'tl-time-close') { S.tlTiming = null; S.error = ''; return draw(); }
  if (kind === 'tl-time-bg') { if (ev.target === el) { S.tlTiming = null; draw(); } return; }
  if (kind === 'tl-amount-clear') return run(() => setLinkWait(el.dataset.res, el.dataset.from, el.dataset.target, 'value', ''));
  if (kind === 'step') { S.sel = { wfId: el.dataset.wf, resId: el.dataset.res, stepId: el.dataset.step, via: el.dataset.viaRes ? { resId: el.dataset.viaRes, stepId: el.dataset.viaStep, targetId: el.dataset.viaTarget } : null }; S.confirmRemove = null; S.notice = ''; return draw(); }
  if (kind === 'back') { if (S.sel) S.sel.stepId = null; return draw(); }
  if (kind === 'empty') { if (ev.target && ev.target.closest && ev.target.closest('#fm2-itempop')) return; if (S.sel) { S.sel = null; S.confirmRemove = null; draw(); } return; }   // a click anywhere on the map that is not a route, step or button closes the panel
  if (kind === 'open-resource') { const f = OL().openResourceModal; if (typeof f !== 'function') return run(async () => { throw new Error('The full resource view is not available.'); }); return f(el.dataset.res); }
  if (kind === 'remove-route') {
    const key = `${el.dataset.wf}|${el.dataset.res}`;
    if (S.confirmRemove !== key) { S.confirmRemove = key; return draw(); }
    return run(async () => { await removeRoute(el.dataset.wf, el.dataset.res); S.sel = null; S.confirmRemove = null; S.notice = 'Route removed from this workflow. The resource is still in the library.'; });
  }
}

function onInput(ev) {
  if (ev.target && ev.target.id === 'fm2-search') { const v = ev.target.value; clearTimeout(_searchT); _searchT = setTimeout(() => { S.search = { q: v, idx: 0, n: 0 }; applySearch(true); }, 160); return; }
  if (ev.target && ev.target.id === 'fm2-reply-text') { S.replyDraft = ev.target.value; return; }
  if (ev.target && ev.target.tagName === 'TEXTAREA' && ev.target.dataset && ev.target.dataset.fm2 === 'item-text') { ev.target.style.height = 'auto'; ev.target.style.height = ev.target.scrollHeight + 'px'; }
  if (S.mode === 'plan') { planUI.onInput(ev); return; }
  const t = ev.target;
  if (t && /^fm2-(newstage|newwf-.+)$/.test(t.id || '')) { S.manageDraft = { ...(S.manageDraft || {}), [t.id.slice(4)]: t.value }; return; }
  if (t && /^fm2-(item-(text|who|due)|asset-(name|url|note|kind))$/.test(t.id || '')) {   // keep what was typed, so an error does not wipe it
    if (t.id.startsWith('fm2-item')) { S.itemDraft = { ...(S.itemDraft || {}), [t.id.slice(9)]: t.value }; } else if (S.assetForm) { S.assetForm.hand = { ...(S.assetForm.hand || {}), [t.id.slice(10)]: t.value }; }
    return;
  }
  if (S.assetForm && t && t.id === 'fm2-asset-q') { S.assetForm.q = t.value; draw(); const q = document.getElementById('fm2-asset-q'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } return; }
  if (S.place && t && t.id === 'fm2-place-q') {   // refresh only the list and the button, so the search box keeps focus
    S.place.query = t.value; S.place.to = '';
    const tmp = document.createElement('div'); tmp.innerHTML = placeHtml();
    const list = document.getElementById('fm2-place-results'), nl = tmp.querySelector('#fm2-place-results'); if (list && nl) list.innerHTML = nl.innerHTML;
    const btn = document.querySelector('[data-fm2="place-confirm"]'), nb = tmp.querySelector('[data-fm2="place-confirm"]'); if (btn && nb) btn.replaceWith(nb);
    return;
  }
  if (t && t.id === 'fm2-data-name') { S.dataDraft = t.value; return; }
  if (t && t.id === 'fm2-add-name') { S.add.name = t.value; return; }
  if (t && t.id === 'fm2-add-to') { S.add.to = t.value; return; }
  if (t && t.id === 'fm2-data-q') {   // redraw the tab, then put the cursor back in the search box
    S.dataSearch = t.value; const at = t.selectionStart; draw();
    const q = document.getElementById('fm2-data-q'); if (q) { q.focus(); try { q.setSelectionRange(at, at); } catch (e) { /* not a text field */ } }
    return;
  }
  if (!S.picker || !t || t.id !== 'fm2-pick-q') return;
  S.picker.query = t.value;
  const box = document.getElementById('fm2-pick-results');
  if (box) box.innerHTML = pickerResults();
}

function onChange(ev) {
  const t = ev.target;
  if (t.dataset && t.dataset.fm2 === 'shape') { const v = t.value; S.shape = v === 'auto' || v === 'wide' ? v : Number(v); return draw(); }
  if (t.dataset && t.dataset.fm2 === 'sub-text') return run(() => setStepField(t.dataset.res, t.dataset.step, 'subText', t.value.replace(/\s+$/, '')));
  if (t.dataset && t.dataset.fm2 === 'item-text') return run(() => updateItem(project, save, t.dataset.res, t.dataset.step, t.dataset.id, { text: t.value }));
  if (t.dataset && t.dataset.fm2 === 'tl-mname') return run(() => setMilestone(t.dataset.res, t.dataset.step, t.value));
  if (t.dataset && t.dataset.fm2 === 'tl-amount') return run(() => setLinkWait(t.dataset.res, t.dataset.from, t.dataset.target, 'value', t.value));
  if (t.dataset && t.dataset.fm2 === 'tl-unit') return run(() => setLinkWait(t.dataset.res, t.dataset.from, t.dataset.target, 'unit', t.value));
  if (t.dataset && t.dataset.fm2 === 'manage-name') return run(() => renameItem(t.dataset.kind, t.dataset.id, t.value));
  if (t.dataset && t.dataset.fm2 === 'follow-pick') { S.follow = t.value || ''; if (S.follow) S.view = 'steps'; return draw(); }
  if (t.dataset && t.dataset.fm2 === 'stage-pick') { if (!t.value) return; if (t.value.startsWith('wf:')) { const wid = t.value.slice(3); const w = (project().workflows || []).find((x) => String(x.id) === wid); if (!w) return; S.stage = String(w.stageId); S.sel = null; S.confirmRemove = null; S.notice = ''; draw(); const a = document.getElementById('fm2-wf-' + wid); if (a && a.scrollIntoView) a.scrollIntoView({ block: 'start' }); return; } S.stage = t.value; S.sel = null; S.confirmRemove = null; S.notice = ''; return draw(); }
  if (t.dataset && t.dataset.fm2 === 'view-rename') return run(() => renameView(t.dataset.res, t.dataset.view, t.value));
  if (t.dataset && t.dataset.fm2 === 'rview-pick') return t.value ? run(async () => { await applyRouteView(t.dataset.wf, t.dataset.res, t.value); S.notice = 'View applied to this route.'; }) : undefined;
  if (!S.sel || S.sel.stepId == null) return;
  const { resId, stepId } = S.sel;
  if (t.dataset && t.dataset.fm2 === 'link-view') return run(() => setLinkView(t.dataset.srcRes, t.dataset.srcStep, t.dataset.target, t.value));
  if (t.dataset && t.dataset.fm2 === 'link-wait') return run(() => setLinkWait(resId, stepId, t.dataset.target, t.dataset.field, t.value));
  if (t.dataset && t.dataset.fm2 === 'link-same') { if (!t.value) return undefined; delete S.openUI[`next|${resId}|${stepId}`]; delete S.openUI[`next-same|${resId}|${stepId}`]; return run(() => addSameLink(resId, stepId, t.value, S.sel.wfId)); }
  if (t.dataset && t.dataset.fm2 === 'link-entry') return run(() => setLinkEntry(resId, stepId, t.dataset.target, t.value));
  if (t.dataset && t.dataset.fm2 === 'link-tag') return run(() => setLinkTag(resId, stepId, t.dataset.target, !!t.checked, S.sel.wfId));
  if (t.dataset && t.dataset.fm2 === 'link-mergewf') return run(() => setLinkMerge(resId, stepId, t.dataset.target, true, S.sel.wfId, t.value));
  if (t.dataset && t.dataset.fm2 === 'link-merge') return run(() => setLinkMerge(resId, stepId, t.dataset.target, !!t.checked, S.sel.wfId));
  if (t.dataset && t.dataset.fm2 === 'link-scope') return run(() => setLinkScope(resId, stepId, t.dataset.target, !!t.checked, S.sel.wfId));
  if (t.dataset && t.dataset.fm2 === 'link-tagwf') return run(() => setLinkTag(resId, stepId, t.dataset.target, true, S.sel.wfId, t.value));
  if (t.dataset && t.dataset.fm2 === 'link-rule') return run(() => setLinkRule(resId, stepId, t.dataset.target, t.value));
  if (t.id === 'fm2-owners') return run(() => {
    const res = (project().resources || []).find((r) => String(r.id) === String(resId)); const st = res && (res.steps || []).find((x) => String(x.id) === String(stepId));
    if (!st) throw new Error('Could not save: that step was not found.');
    const names = [...new Set(t.value.split(',').map((x) => x.trim()).filter(Boolean))];
    const keep = new Map((st.assignees || []).filter((a) => a && a.name).map((a) => [a.name, a]));
    return setStepField(resId, stepId, 'assignees', names.map((n) => keep.get(n) || { id: 'person-' + n.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: n, type: 'person' }));
  });
  if (t.id === 'fm2-app') return run(() => setStepField(resId, stepId, 'appName', t.value.trim()));
  if (t.id === 'fm2-name') return run(async () => {
    const nm = t.value.trim() || 'Untitled step';
    await setStepField(resId, stepId, 'name', nm);
    const r = (project().resources || []).find((x) => String(x.id) === String(resId));
    if (r && r.isManual && r.name !== nm) { const old = r.name; r.name = nm; try { await save(); } catch (e) { r.name = old; throw e; } }   // a manual step's card is named after its step
  });
  if (t.id === 'fm2-manual-edit-notes') return run(async () => {
    const r = (project().resources || []).find((x) => String(x.id) === String(resId));
    if (!r || !r.isManual) throw new Error('Notes can only be edited here on a manual step.');
    const v = t.value.trim(); const oldR = r.description;
    await setStepField(resId, stepId, 'description', v);
    r.description = v; try { await save(); } catch (e) { r.description = oldR; throw e; }
  });
  if (t.id === 'fm2-group-pick') {
    if (t.value === '__new') { S.openUI[`group-new|${resId}|${stepId}`] = true; return draw(); }
    return t.value ? run(() => joinGroup(resId, stepId, t.value)) : undefined;
  }
  if (t.id === 'fm2-ms-type') return run(() => setMilestoneType(resId, stepId, t.value, undefined));
  if (t.id === 'fm2-ms-sub') return run(() => setMilestoneType(resId, stepId, undefined, t.value));
  if (t.id === 'fm2-ms-pick') {
    if (t.value === '__new') { S.openUI[`ms-new|${resId}|${stepId}`] = true; return draw(); }
    return t.value ? run(() => setMilestone(resId, stepId, t.value)) : undefined;
  }
}

// ---- drag and drop in the stage editor ----------------------------------------------------------------------------------------
const dropRow = (ev) => { const r = ev.target && ev.target.closest ? ev.target.closest('[data-fm2="manage-row"]') : null; return r && S.drag && (S.drag.kind === r.dataset.kind || (S.drag.kind === 'workflow' && r.dataset.kind === 'stage')) ? r : null; };
function onDragStart(ev) {
  const g = ev.target && ev.target.closest ? ev.target.closest('[data-fm2="manage-grip"]') : null; if (!g) return;
  const row = g.closest('[data-fm2="manage-row"]'); if (!row) return;
  S.drag = { kind: row.dataset.kind, id: row.dataset.id };
  if (ev.dataTransfer) { ev.dataTransfer.effectAllowed = 'move'; try { ev.dataTransfer.setData('text/plain', row.dataset.id); if (ev.dataTransfer.setDragImage) ev.dataTransfer.setDragImage(row, 10, 10); } catch (e) { /* some browsers refuse; the drag still works */ } }
  row.style.opacity = '.5';
}
function onDragOver(ev) { const r = dropRow(ev); if (!r) return; ev.preventDefault(); if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move'; r.style.outline = '2px solid var(--accent)'; }
function onDragLeave(ev) { const r = ev.target && ev.target.closest ? ev.target.closest('[data-fm2="manage-row"]') : null; if (r) r.style.outline = ''; }
function onDrop(ev) {
  const r = dropRow(ev); if (!r) return; ev.preventDefault(); r.style.outline = '';
  const d = S.drag; S.drag = null;
  run(() => dropItem(d.kind, d.id, r.dataset.kind, r.dataset.id));
}
function onDragEnd() { S.drag = null; document.querySelectorAll('[data-fm2="manage-row"]').forEach((r) => { r.style.opacity = ''; r.style.outline = ''; }); }

function onKey(ev) {
  if (ev.target && ev.target.dataset && ev.target.dataset.fm2 === 'sub-text' && indentKey(ev)) return;
  if (ev.target && ev.target.id === 'fm2-cond-input') {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); const b = document.querySelector('[data-fm2="cond-save"]'); if (b) b.click(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); S.condEdit = ''; draw(); }
    return;
  }
  if (ev.target && ev.target.id === 'fm2-search') {
    if (ev.key === 'Enter') { ev.preventDefault(); clearTimeout(_searchT); const v = ev.target.value; if (v !== S.search.q) { S.search = { q: v, idx: 0, n: 0 }; applySearch(true); } else stepSearch(ev.shiftKey ? -1 : 1); }
    else if (ev.key === 'Escape') { ev.preventDefault(); S.search = { q: '', idx: 0, n: 0 }; ev.target.value = ''; applySearch(false); }
    return;
  }
  if (S.mode === 'plan') { if (planUI.onKey(ev)) return; if (ev.key === 'Escape') return; }
  if (ev.key === 'Enter' && ev.target && /^fm2-(newstage|newwf-.+)$/.test(ev.target.id || '')) { ev.preventDefault(); const b = ev.target.id === 'fm2-newstage' ? document.querySelector('[data-fm2="manage-add-stage"]') : ev.target.parentElement.querySelector('[data-fm2="manage-add-wf"]'); if (b) b.click(); return; }
  if (ev.key === 'Enter' && !ev.shiftKey && ev.target && ev.target.dataset && ev.target.dataset.fm2 === 'item-text') { ev.preventDefault(); ev.target.blur(); return; }
  if (ev.key === 'Enter' && ev.target && ev.target.id === 'fm2-item-text') { ev.preventDefault(); const b = document.querySelector('[data-fm2="item-add"]'); if (b) b.click(); return; }
  if (ev.key === 'Escape') { if (S.printMenu || S.optMenu) { S.printMenu = false; S.optMenu = false; draw(); } else if (S.itemPop) { S.itemPop = null; draw(); } else if (S.place) { S.place = null; draw(); } else if (S.picker) { S.picker = null; draw(); } else closeFlowMap2(); return; }
  if ((ev.key === 'Enter' || ev.key === ' ') && ev.target && ev.target.matches && ev.target.matches('[role="button"][data-fm2]')) { ev.preventDefault(); ev.target.click(); }
}

// The map fills the page to the right of the sidebar, so the sidebar and its menu stay usable.
function placeRoot() {
  const root = document.getElementById(ROOT_ID);
  if (!root) return;
  const sb = document.querySelector('.sidebar');
  const left = sb ? Math.max(0, Math.round(sb.getBoundingClientRect().right)) : 0;
  root.style.left = `${left}px`;
}

// Drag the map to pan it. A drag of a few pixels or more is not a click, so cards are not opened by accident.
let _drag = null;
function onDown(ev) {
  if (ev.button !== 0) return;
  const t = ev.target;
  const map = document.getElementById('fm2-map');
  if (!map || !t || !map.contains(t) || (t.closest && t.closest('input,textarea,select,a'))) return;
  _drag = { x: ev.clientX, y: ev.clientY, left: map.scrollLeft, top: map.scrollTop, moved: false };
}
function onMove(ev) {
  if (!_drag) return;
  const map = document.getElementById('fm2-map');
  if (!map) { _drag = null; return; }
  const dx = ev.clientX - _drag.x, dy = ev.clientY - _drag.y;
  if (!_drag.moved && Math.abs(dx) + Math.abs(dy) < 5) return;
  if (!_drag.moved) { _drag.moved = true; map.style.cursor = 'grabbing'; map.style.userSelect = 'none'; }
  map.scrollLeft = _drag.left - dx;
  map.scrollTop = _drag.top - dy;
  ev.preventDefault();
}
function onUp() {
  if (!_drag) return;
  const map = document.getElementById('fm2-map');
  if (map) { map.style.cursor = ''; map.style.userSelect = ''; }
  if (_drag.moved) { _swallowClick = true; setTimeout(() => { _swallowClick = false; }, 0); }
  _drag = null;
}
let _swallowClick = false;
function onClickCapture(ev) { if (_swallowClick) { ev.stopPropagation(); ev.preventDefault(); _swallowClick = false; } }

// ---- open / close -------------------------------------------------------------------------------------------------------
export function openFlowMap2() {
  if (document.getElementById(ROOT_ID)) return;
  const root = document.createElement('div');
  root.id = ROOT_ID;
  root.style.cssText = 'position:fixed;top:0;right:0;bottom:0;left:0;z-index:5000;display:flex;flex-direction:column;background:var(--bg);color:var(--text-main);font-family:var(--font-main,inherit);';
  root.addEventListener('click', onClickCapture, true);
  root.addEventListener('mousedown', onDown);
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  root.addEventListener('click', onClick);
  root.addEventListener('change', onChange);
  root.addEventListener('input', onInput);
  root.addEventListener('keydown', onKey);
  // text changed by Tab / Shift+Tab is not seen as an edit by the browser, so saving is done when the box is left
  root.addEventListener('focusout', (ev) => { const t = ev.target; if (t && t.dataset && t.dataset.fm2 === 'sub-text' && t.dataset.dirty) { delete t.dataset.dirty; t.dispatchEvent(new Event('change', { bubbles: true })); } });
  root.addEventListener('dragstart', onDragStart); root.addEventListener('dragover', onDragOver); root.addEventListener('dragleave', onDragLeave); root.addEventListener('drop', onDrop); root.addEventListener('dragend', onDragEnd);
  ['keyup', 'mouseup', 'focusin'].forEach((t) => root.addEventListener(t, (ev) => { if (S.mode === 'plan') planUI.onCursor(ev); }));
  document.body.appendChild(root);
  placeRoot();
  // A ResizeObserver always reports once as soon as it starts watching; that report is skipped (draw() has just drawn the lines), and a
  // burst of resizes is drawn once per frame, since each redraw of the lines measures the whole map.
  let rafId = 0;
  const onResize = () => { if (rafId) return; rafId = requestAnimationFrame(() => { rafId = 0; placeRoot(); try { drawCurves(); } catch (e) { /* redrawn on the next change */ } }); };
  window.addEventListener('resize', onResize);
  let ro = null;
  const sb = document.querySelector('.sidebar');
  if (sb && typeof window.ResizeObserver === 'function') { let first = true; ro = new window.ResizeObserver(() => { if (first) { first = false; return; } onResize(); }); ro.observe(sb); }   // the sidebar collapses and expands
  _watch = { onResize, ro };
  S.open = true; S.error = ''; S.notice = ''; S.picker = null; S.mode = 'map';
  draw();
}

// The new map is the default every time the map page is opened. Choosing "Old map" lasts for this browser tab only (an older version
// remembered it for good, so that saved choice is cleared here), and "Close map" keeps it closed until you leave the page and return.
const PREF_OLD = 'fv_use_old_map';
try { localStorage.removeItem(PREF_OLD); } catch (e) { /* nothing was saved */ }
let _dismissed = false;
// Projects where the old map is switched off entirely: only the new map is available there (the old one is too heavy to draw).
const NO_OLD_MAP_CLIENTS = ['c-1767926894241'];   // Mason LLC
const oldMapOff = () => { const id = window.state && window.state.activeClientId; return !!id && NO_OLD_MAP_CLIENTS.includes(id); };
const wantsOld = () => { if (oldMapOff()) return false; try { return sessionStorage.getItem(PREF_OLD) === '1'; } catch (e) { return _oldNow; } };
let _oldNow = false;
function useNewMap() { _oldNow = false; _dismissed = false; try { sessionStorage.removeItem(PREF_OLD); } catch (e) { /* the map still opens this time */ } openFlowMap2(); }
// The old map is not drawn while the new map is about to open over it: drawing it first cost several seconds (with the browser frozen) on
// a big project, all hidden behind the new map. Its draw is kept here and run only if the new map is closed or switched off.
let _pendingOld = null;
const willAutoOpen = () => !wantsOld() && !_dismissed && /visualizer/.test(window.location.hash || '');
function drawPendingOld() {
  const run = _pendingOld; _pendingOld = null;
  if (oldMapOff()) return;   // never drawn here; the new map is the only map
  if (run) run();
}
function fm2AutoOpen() { if (!wantsOld() && !_dismissed && /visualizer/.test(window.location.hash || '')) openFlowMap2(); }
// However the map page gets drawn (the sidebar link, a project tab, a refresh), drawing the old map also opens the new one on top, so
// the default does not depend on which route handler ran. The wrappers are put on as soon as the old map's functions exist.
function installAutoOpen() {
  let tries = 0;
  const wrap = (holder, key) => {
    const f = holder && holder[key];
    if (typeof f !== 'function' || f._fm2Auto) return typeof f === 'function';
    const w = function (...args) {
      if (willAutoOpen()) {
        _pendingOld = () => f.apply(this, args);
        if (window.OL) window.OL.currentRenderer = w;   // saves refresh this page through here, which only keeps the new map open
        try { fm2AutoOpen(); } catch (e) { _pendingOld = null; console.error('New map did not open by default:', e); return f.apply(this, args); }
        return undefined;
      }
      const r = f.apply(this, args); try { fm2AutoOpen(); } catch (e) { console.error('New map did not open by default:', e); } return r;
    };
    w._fm2Auto = true; holder[key] = w; return true;
  };
  const timer = setInterval(() => {
    tries++;
    const a = wrap(window.OL, 'renderVisualizer'), b = wrap(window, 'renderVisualizer');
    if ((a && b) || tries > 100) clearInterval(timer);
  }, 100);
}
installAutoOpen();
window.addEventListener('hashchange', () => { _dismissed = false; if (document.getElementById(ROOT_ID) && !/visualizer/.test(window.location.hash || '')) closeFlowMap2(); });

export function closeFlowMap2() {
  const root = document.getElementById(ROOT_ID);
  if (root) root.remove();
  window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); _drag = null;
  if (_watch) { window.removeEventListener('resize', _watch.onResize); if (_watch.ro) _watch.ro.disconnect(); _watch = null; }
  S.open = false;
  // closed on purpose (Close map, Old map): now the old map page underneath is needed. Leaving the page needs nothing.
  if (/visualizer/.test(window.location.hash || '')) drawPendingOld();
  else _pendingOld = null;
}

window.OL = window.OL || {};
Object.assign(window.OL, { openFlowMap2, closeFlowMap2, useNewMap, fm2AutoOpen, fm2Redraw: () => { if (document.getElementById(ROOT_ID)) draw(); } });
