// ================================================================================================
// FILE: features/flow-map/route-hide.js
//
// WHAT IT DOES:   Works out which steps of a resource are NOT shown on one route (one resource in one workflow). Both the new
//                 flow map and the old one (and so the printout, which copies the old map) read this, so they always agree.
//
// A step is hidden on a route when:
//   - someone unticked its path:       workflow.routeHidden = { [resourceId]: [stepId, ...] }
//   - it moved to another workflow:    workflow.routeSplits = { [resourceId]: [{ stepId, toWf }] }. The step and everything that
//                                      can follow it are hidden here (they are drawn in the workflow it moved to).
//   - it is the other half of a split: in the workflow a route was moved INTO, everything that is not the move point or after it.
//
// Pure functions: no page, no saving. Pass the effective-links function and the ref splitter from the app.
// ================================================================================================

export const splitsFrom = (wf, resId) => ((wf && wf.routeSplits || {})[String(resId)] || []);

export function splitsInto(wf, resId, workflows) {
  const out = [];
  (workflows || []).forEach((w) => splitsFrom(w, resId).forEach((rec) => { if (String(rec.toWf) === String(wf.id)) out.push({ from: w, rec }); }));
  return out;
}

// { out: Map(stepId -> [stepId]), entries: [stepId], preds: Map(stepId -> count) } for the links that stay inside this resource
export function stepGraph(res, effOut, refSplit) {
  const steps = (res.steps || []).filter((x) => x && !x.isArchived); const ids = new Set(steps.map((x) => String(x.id)));
  const out = new Map(); const preds = new Map(steps.map((x) => [String(x.id), 0]));
  steps.forEach((x) => {
    const to = [];
    effOut(x, res).forEach((l) => {
      const ref = String(l.targetId); const k = refSplit(ref);
      if (k < 0 || ref.substring(0, k) !== String(res.id)) return;
      const t = ref.substring(k + 1);
      if (ids.has(t) && t !== String(x.id)) { to.push(t); preds.set(t, preds.get(t) + 1); }
    });
    out.set(String(x.id), to);
  });
  const entries = steps.filter((x) => preds.get(String(x.id)) === 0).map((x) => String(x.id));
  if (!entries.length && steps.length) entries.push(String(steps[0].id));
  return { out, entries, preds };
}

export function reachFrom(g, starts, block) {
  const seen = new Set(); const stack = starts.slice();
  while (stack.length) { const id = stack.pop(); if (seen.has(id) || id === block) continue; seen.add(id); (g.out.get(id) || []).forEach((t) => stack.push(t)); }
  return seen;
}

// stepId -> the workflow it moved to: the move point and everything that can follow it
export function movedMap(wf, res, effOut, refSplit) {
  const recs = splitsFrom(wf, res.id); const moved = new Map();
  if (!recs.length) return moved;
  const g = stepGraph(res, effOut, refSplit);
  recs.forEach((rec) => reachFrom(g, [String(rec.stepId)], null).forEach((id) => { if (!moved.has(id)) moved.set(id, String(rec.toWf)); }));
  return moved;
}

// what a split alone hides on this route
export function splitHiddenSet(wf, res, workflows, effOut, refSplit) {
  const hide = new Set(movedMap(wf, res, effOut, refSplit).keys());
  const into = splitsInto(wf, res.id, workflows);
  if (into.length) {
    const g = stepGraph(res, effOut, refSplit); const keep = new Set();
    into.forEach(({ rec }) => reachFrom(g, [String(rec.stepId)], null).forEach((id) => keep.add(id)));
    (res.steps || []).forEach((x) => { if (x && !keep.has(String(x.id))) hide.add(String(x.id)); });
  }
  return hide;
}

export const manualHiddenSet = (wf, resId) => new Set((((wf && wf.routeHidden) || {})[String(resId)] || []).map(String));

// everything hidden on this route
export function hiddenSteps(wf, res, workflows, effOut, refSplit) {
  const h = manualHiddenSet(wf, res.id);
  splitHiddenSet(wf, res, workflows, effOut, refSplit).forEach((id) => h.add(id));
  return h;
}
