// The List view's shape, taken from the same idea as the Steps map: start at the steps nothing leads to, follow the links down, and give each
// step the first step that reaches it as its parent. A step that several branches lead to is listed once, after them, under the step where
// they split. Nothing here is drawn: it only says which step comes next, which steps sit under which branch, and what the branch is called.
//
// rows:   [{ res, step }] in flow order (the order is used to break ties)
// opts:   effOut(step, res) -> links, refSplit(targetId) -> index, alias(key) -> key (a step folded into a group stands for its head)
//         rank(key, link) -> number (lower first), used to put the paths of one step in order
// result: { info: Map key -> { key, res, step, kids: [{ key, rule, cond }], after: [key], parent, merged }, roots: [key] }

const keyOf = (res, step) => `${res.id}-${step.id}`;

export function buildListTree(rows, opts) {
  const { effOut, refSplit } = opts;
  const alias = opts.alias || ((k) => k);
  const rank = opts.rank || (() => 0);
  const info = new Map();
  rows.forEach((r, i) => info.set(keyOf(r.res, r.step), { key: keyOf(r.res, r.step), res: r.res, step: r.step, pos: i, edges: [], kids: [], after: [], parent: null, merged: false }));
  // links between the listed steps
  info.forEach((n) => {
    const seen = new Set();
    (effOut(n.step, n.res) || []).forEach((l) => {
      if (!l || !l.targetId || l._implicit) return;
      const k = refSplit(String(l.targetId)); if (k < 0) return;
      const t = alias(String(l.targetId));
      if (t === n.key || !info.has(t) || seen.has(t)) return;
      seen.add(t);
      const cond = l.type === 'condition' || (Array.isArray(l.types) && l.types.includes('condition')) || !!String(l.rule || '').trim();
      n.edges.push({ key: t, rule: String(l.rule || '').trim(), cond, link: l });
    });
  });
  // does a branch go on to somewhere else (another resource or workflow) rather than end where it is
  const memo = new Map();
  const exits = (n, trail = new Set()) => {
    if (memo.has(n.key)) return memo.get(n.key);
    if (trail.has(n.key)) return false; trail.add(n.key);
    let r = (effOut(n.step, n.res) || []).some((l) => { if (!l || !l.targetId || l._implicit) return false; const t = alias(String(l.targetId)); const m = info.get(t); return !m || String(m.res.id) !== String(n.res.id); })
      || n.edges.some((e) => exits(info.get(e.key), trail));
    memo.set(n.key, r); return r;
  };
  const order = (n) => n.edges.slice().sort((a, b) => {
    const ra = rank(n, a), rb = rank(n, b); if (ra !== rb) return ra - rb;
    const ea = exits(info.get(a.key)) ? 1 : 0, eb = exits(info.get(b.key)) ? 1 : 0;
    return ea - eb || info.get(a.key).pos - info.get(b.key).pos;
  });
  // the tree: breadth first from the steps nothing leads to
  const hasIn = new Set(); info.forEach((n) => n.edges.forEach((e) => hasIn.add(e.key)));
  const byPos = Array.from(info.values()).sort((a, b) => a.pos - b.pos);
  const roots = []; const seen = new Set(); const queue = [];
  const begin = (n) => { seen.add(n.key); roots.push(n.key); queue.push(n); };
  byPos.filter((n) => !hasIn.has(n.key)).forEach(begin);
  for (;;) {
    while (queue.length) {
      const n = queue.shift();
      order(n).forEach((e) => { if (seen.has(e.key)) return; seen.add(e.key); const c = info.get(e.key); c.parent = n.key; n.kids.push({ key: e.key, rule: e.rule, cond: e.cond }); queue.push(c); });
    }
    const rest = byPos.find((n) => !seen.has(n.key)); if (!rest) break; begin(rest);
  }
  // a step reached from several branches belongs after them, under the step where they split
  const ancestors = (k) => { const a = []; for (let c = info.get(k); c; c = c.parent ? info.get(c.parent) : null) a.push(c.key); return a; };
  const incoming = new Map(); info.forEach((n) => n.edges.forEach((e) => { if (!incoming.has(e.key)) incoming.set(e.key, []); incoming.get(e.key).push(n.key); }));
  incoming.forEach((from, v) => {
    const down = new Set(); const collect = (k) => { info.get(k).kids.forEach((c) => { if (!down.has(c.key)) { down.add(c.key); collect(c.key); } }); }; collect(v);   // a link back up from below is a loop, not a meeting point
    const ps = [...new Set(from)].filter((p) => p !== v && !down.has(p));
    if (ps.length < 2) return;
    let common = ancestors(ps[0]); ps.slice(1).forEach((p) => { const a = new Set(ancestors(p)); common = common.filter((x) => a.has(x)); });
    const lca = common[0]; if (!lca || ps.includes(lca) || lca === v || down.has(lca)) return;
    const node = info.get(v); const old = node.parent && info.get(node.parent);
    if (old) old.kids = old.kids.filter((c) => c.key !== v);
    node.parent = lca; node.merged = true; info.get(lca).after.push(v);
  });
  return { info, roots };
}

// The steps that are listed one after another at the same level, starting from n: a plain single next step carries on in line, and so do the
// steps a split's branches meet at. A branch (a step with several paths, or a conditional one) is nested under its parent instead.
export function nestsKid(n, kid, alwaysRuns) {
  if (alwaysRuns(kid.key)) return false;   // marked "runs every time": listed in line, never as a branch
  return n.kids.length > 1 || !!kid.cond;
}
export function inLine(n, alwaysRuns) {
  const out = [];
  n.kids.forEach((k) => { if (!nestsKid(n, k, alwaysRuns)) out.push(k.key); });
  n.after.forEach((k) => out.push(k));
  return out;
}
