// ================================================================================================
// FILE: features/flow-map/paths.js
//
// WHAT IT DOES:   The "paths" of a resource: every place its steps split into conditions (Found / Not found, Yes / No, a
//                 Zapier path). A route can show all of them or only some. This works out the paths as a tree, which steps
//                 sit only on each path, and where each path ends, so the side panel can offer a tick box for each path,
//                 "Select all below", and "Continue to another resource" at the end of a path.
//
// WHERE THE DATA GOES:  workflow.routeHidden = { [resourceId]: [stepId, ...] }. The steps listed are not drawn on that route.
//                 It belongs to the workflow, so the same resource in another workflow keeps its own choice. The steps
//                 themselves are never changed, and a step added later is shown until someone hides it.
//
// Pure functions: no page, no saving.
// ================================================================================================

// effOut(step, res) -> links, as in the rest of the app. Returns the paths in reading order:
// [{ key, parentId, targetId, name, depth, steps: Set<stepId>, ends: [stepId], nested: [key] }]
// refSplit(ref) -> where the resource id ends in a link target (ids can contain hyphens, so a plain split is wrong).
export function pathsOf(res, effOut, refSplit) {
  const steps = (res.steps || []).filter((s) => s && !s.isArchived);
  const ids = new Set(steps.map((s) => String(s.id)));
  const rid = String(res.id);
  const out = new Map(); // stepId -> [{ to, rule }]  (links that stay inside this resource)
  const preds = new Map(steps.map((s) => [String(s.id), 0]));
  steps.forEach((s) => {
    const list = [];
    effOut(s, res).forEach((l) => {
      const ref = String(l.targetId); const k = refSplit(ref);
      if (k < 0 || ref.substring(0, k) !== rid) return;
      const to = ref.substring(k + 1);
      if (!ids.has(to) || to === String(s.id)) return;
      list.push({ to, rule: String(l.rule || '').trim(), conditional: !!(l.rule || l.type === 'condition' || (l.types || []).includes('condition')) });
      preds.set(to, preds.get(to) + 1);
    });
    out.set(String(s.id), list);
  });
  const entries = steps.filter((s) => preds.get(String(s.id)) === 0).map((s) => String(s.id));
  if (!entries.length && steps.length) entries.push(String(steps[0].id));

  const reach = (from, skip) => {
    const seen = new Set(); const stack = from.slice();
    while (stack.length) {
      const id = stack.pop(); if (seen.has(id)) continue; seen.add(id);
      (out.get(id) || []).forEach((e) => { if (skip && skip.from === id && skip.to === e.to) return; stack.push(e.to); });
    }
    return seen;
  };
  const nameOf = new Map(steps.map((s) => [String(s.id), s.name || 'Untitled step']));

  const found = [];
  steps.forEach((s) => {
    const edges = out.get(String(s.id)) || [];
    if (edges.length < 2 && !edges.some((e) => e.conditional)) return;
    edges.forEach((e) => {
      if (!e.conditional && edges.length < 2) return;
      const reachable = reach(entries, { from: String(s.id), to: e.to });
      const below = reach([e.to], null);
      const mine = new Set([...below].filter((x) => !reachable.has(x)));
      if (!mine.size) return;            // a join: the step is reached another way too, so there is nothing to hide
      found.push({ key: `${s.id}>${e.to}`, parentId: String(s.id), targetId: e.to, name: e.rule || nameOf.get(e.to), steps: mine });
    });
  });
  const order = new Map(steps.map((s, i) => [String(s.id), i]));
  found.sort((a, b) => order.get(a.parentId) - order.get(b.parentId) || order.get(a.targetId) - order.get(b.targetId));
  // nesting: a path sits inside the smallest other path that holds its parent step
  found.forEach((p) => {
    const holders = found.filter((q) => q !== p && q.steps.has(p.parentId));
    holders.sort((a, b) => a.steps.size - b.steps.size);
    p.parent = holders[0] || null;
  });
  found.forEach((p) => { let d = 0; for (let q = p.parent; q; q = q.parent) d++; p.depth = d; p.nested = found.filter((q) => q.parent === p).map((q) => q.key); });
  // where a path ends: its steps that lead nowhere further inside this resource
  found.forEach((p) => {
    p.ends = [...p.steps].filter((id) => !(out.get(id) || []).some((e) => ids.has(e.to))).sort((a, b) => order.get(a) - order.get(b));
  });
  // reading order that keeps nested paths under their parent
  const ordered = [];
  const place = (p) => { ordered.push(p); found.filter((q) => q.parent === p).forEach(place); };
  found.filter((p) => !p.parent).forEach(place);
  return ordered;
}

// The steps to hide so that exactly the ticked paths show. ticked: Set of path keys.
export function hiddenForTicked(paths, ticked) {
  const hide = new Set();
  paths.forEach((p) => { if (!ticked.has(p.key)) p.steps.forEach((id) => hide.add(id)); });
  return [...hide];
}

// Which paths are ticked, given the hidden steps: a path is ticked when its first step is shown.
export function tickedPaths(paths, hidden) {
  const h = hidden instanceof Set ? hidden : new Set((hidden || []).map(String));
  return new Set(paths.filter((p) => !h.has(String(p.targetId))).map((p) => p.key));
}

// Ticking a path ticks the paths it sits in; unticking one unticks the paths below it. all=true also ticks everything below.
export function toggledTicks(paths, ticked, key, { all = false } = {}) {
  const next = new Set(ticked);
  const byKey = new Map(paths.map((p) => [p.key, p]));
  const below = (p) => paths.filter((q) => { for (let x = q.parent; x; x = x.parent) if (x === p) return true; return false; });
  const p = byKey.get(key); if (!p) return next;
  if (all) { next.add(p.key); for (let x = p.parent; x; x = x.parent) next.add(x.key); below(p).forEach((q) => next.add(q.key)); return next; }
  if (next.has(p.key)) { next.delete(p.key); below(p).forEach((q) => next.delete(q.key)); }
  else { next.add(p.key); for (let x = p.parent; x; x = x.parent) next.add(x.key); }
  return next;
}
