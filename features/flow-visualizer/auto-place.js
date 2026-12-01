// Auto-placement of resources that are not on the map yet.
// A resource goes where the resources it is connected to already sit: a step that hands off to it (post/catch webhook, "Trigger ... Zap",
// a resource reference) puts it in the same workflow as the resource that launches it; failing that it follows the resource it launches.
// Resources placed in one pass anchor the next, so a chain of hand-offs lands together. Nothing is guessed from names alone unless the
// name is long enough to be specific (a step that says "Find or Create Household" while a resource has that name).
//
// planAutoPlace({ resources, placementsOf(res) -> [{workflowId, stageId}], refSplit(str) -> index|-1 }) -> { plan: [{resId, workflowId, stageId, via, from}], left: [resId] }
const MIN_NAME = 10;
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

export function planAutoPlace({ resources, placementsOf, refSplit }) {
  if (!Array.isArray(resources)) throw new Error('planAutoPlace needs the resource list');
  if (typeof placementsOf !== 'function' || typeof refSplit !== 'function') throw new Error('planAutoPlace needs placementsOf and refSplit');
  const byId = new Map(resources.map((r) => [String(r.id), r]));
  const home = new Map();     // resId -> {workflowId, stageId}
  resources.forEach((r) => { const p = placementsOf(r) || []; const f = p.find((x) => x.workflowId) || null; if (f) home.set(String(r.id), { workflowId: String(f.workflowId), stageId: String(f.stageId || '') }); });
  const placedAnywhere = (r) => (placementsOf(r) || []).length > 0;

  const strong = [];   // {from, to}: from launches / hands off to to
  const weak = [];     // {from, to}: from mentions to by name
  const named = resources.filter((r) => norm(r.name).length >= MIN_NAME).map((r) => ({ id: String(r.id), name: norm(r.name) }));
  resources.forEach((r) => {
    (r.steps || []).forEach((st) => {
      ((st.logic && st.logic.out) || []).forEach((l) => {
        if (!l.targetId) return;
        const ix = refSplit(String(l.targetId)); if (ix < 0) return;
        const to = String(l.targetId).substring(0, ix);
        if (to !== String(r.id) && byId.has(to)) strong.push({ from: String(r.id), to });
      });
      const text = norm([st.name, st.label, st.description].filter(Boolean).join(' '));
      if (text) named.forEach((n) => { if (n.id !== String(r.id) && text.includes(n.name)) weak.push({ from: String(r.id), to: n.id }); });
    });
  });

  const candidates = resources.filter((r) => !placedAnywhere(r) && !r.archived && (r.steps || []).length > 0).map((r) => String(r.id));
  const plan = []; const planned = new Set();
  for (let pass = 0; pass < 25; pass++) {
    let grew = false;
    candidates.forEach((id) => {
      if (planned.has(id)) return;
      const tiers = [
        ['launched by', strong.filter((e) => e.to === id).map((e) => e.from)],
        ['launches', strong.filter((e) => e.from === id).map((e) => e.to)],
        ['named in', weak.filter((e) => e.to === id).map((e) => e.from)],
        ['names', weak.filter((e) => e.from === id).map((e) => e.to)],
      ];
      for (const [via, ids] of tiers) {
        const votes = new Map();
        ids.forEach((o) => { const h = home.get(o); if (h) { const k = h.workflowId; const v = votes.get(k) || { h, n: 0, from: o }; v.n++; votes.set(k, v); } });
        if (!votes.size) continue;
        const best = [...votes.values()].sort((a, b) => b.n - a.n)[0];
        plan.push({ resId: id, workflowId: best.h.workflowId, stageId: best.h.stageId, via, from: best.from });
        home.set(id, best.h); planned.add(id); grew = true; break;
      }
    });
    if (!grew) break;
  }
  return { plan, left: candidates.filter((id) => !planned.has(id)) };
}
