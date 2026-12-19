// ================================================================================================
// FILE: features/flow-map/views.js
//
// WHAT IT DOES:   The Timeline and Swimlanes views of the new flow map. Both read the same routes as the Steps view and
//                 draw them differently; clicking a step opens it in the side panel like everywhere else.
//
//   Timeline    A column for each milestone (a step with Milestone turned on), a row for each workflow. A step sits in the
//               column of the latest milestone before it on its route. Days come from the wait set on each link between
//               steps (delayValue / delayUnit); a step with no wait counts as the same day as the step before it.
//   Swimlanes   For each workflow, a lane for each person or role, with the steps in the order they happen. A step that
//               moves to another lane is a handoff.
//
// Pure drawing: no saving happens here. Everything it needs comes in through deps, so it can be tested on its own.
// ================================================================================================

const UNIT_DAYS = { minute: 1 / 1440, hour: 1 / 24, day: 1, week: 7, month: 30 };

export function waitDays(link) {
  if (link && link.delayAnchor) return 0;   // a time tied to an event does not add to the days along the route
  const n = Number(link && link.delayValue);
  if (!(n > 0)) return 0;
  const u = String((link && link.delayUnit) || 'days').toLowerCase().replace(/s$/, '');
  return n * (UNIT_DAYS[u] || 1);
}

export function dayText(d) {
  if (!(d > 0)) return 'Day 0';
  const r = Math.round(d * 10) / 10;
  return `Day ${r}`;
}

// For one resource: { stepId: { day, wait } }. day is counted from the start of the route; wait is the longest wait into the step.
export function stepDays(res, effOut, refSplit) {
  const steps = (res.steps || []).filter((s) => s && !s.isArchived);
  const info = new Map(steps.map((s) => [String(s.id), { day: 0, wait: 0 }]));
  for (let pass = 0; pass <= steps.length; pass++) {
    let changed = false;
    steps.forEach((s) => {
      const from = info.get(String(s.id));
      effOut(s, res).forEach((l) => {
        const ref = String(l.targetId);
        const k = refSplit(ref);
        if (k < 0 || ref.substring(0, k) !== String(res.id)) return;
        const to = info.get(ref.substring(k + 1));
        if (!to) return;
        const w = waitDays(l);
        if (from.day + w > to.day + 1e-9 && pass < steps.length) { to.day = from.day + w; changed = true; }
        if (w > to.wait) to.wait = w;
      });
    });
    if (!changed) break;
  }
  return info;
}

export function createViews(deps) {
  const { esc, ICON, CHIP, isSel, stepApp, ownersOf, effOut, stepsOf, refSplit } = deps;
  const resName = deps.resName || ((r) => r.name || 'Untitled resource'); const showWho = deps.showWho || (() => true);

  const dataAttrs = (route, st) => `data-fm2="step" data-wf="${esc(route.wf.id)}" data-res="${esc(route.res.id)}" data-step="${esc(st.id)}"`;

  function card(route, st, extra = {}) {
    const on = isSel(route, st.id);
    const owners = showWho() ? ownersOf(st) : [], app = stepApp(st);
    return `<div role="button" tabindex="0" ${dataAttrs(route, st)}
        style="margin-top:6px;padding:7px 9px;border-radius:8px;cursor:pointer;border:${st.milestone ? '2px solid var(--accent)' : `1px solid ${on ? 'var(--accent)' : 'var(--line)'}`};background:${on ? 'rgba(56,189,248,0.12)' : st.milestone ? 'rgba(56,189,248,0.07)' : 'rgba(127,127,127,0.06)'};">
      <div style="display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;">${st.milestone ? (() => { const t = window.OL.milestoneTypeOf && window.OL.milestoneTypeOf(st); return t ? `<span style="color:${window.OL.milestoneColor(t)};display:inline-flex;">${ICON('flag', 12)}</span>` : ICON('flag', 12); })() : ''}<span style="min-width:0;overflow-wrap:anywhere;">${esc(st.name || 'Untitled step')}</span>${st.milestone && window.OL.milestoneTagHtml ? window.OL.milestoneTagHtml(st) : ''}</div>
      ${(extra.day !== undefined || extra.wait || app || owners.length) ? `<div style="margin-top:4px;display:flex;flex-wrap:wrap;gap:4px;">
        ${extra.day !== undefined ? `<span style="${CHIP}">${esc(dayText(extra.day))}</span>` : ''}
        ${extra.wait ? `<span style="${CHIP}">after ${esc(String(Math.round(extra.wait * 10) / 10))} ${extra.wait === 1 ? 'day' : 'days'}</span>` : ''}
        ${app ? `<span style="${CHIP}">${esc(app)}</span>` : ''}
        ${owners.slice(0, 2).map((o) => `<span style="${CHIP}">${esc(o)}</span>`).join('')}${owners.length > 2 ? `<span style="${CHIP}">+${owners.length - 2}</span>` : ''}</div>` : ''}
    </div>`;
  }

  // the steps of one route in reading order, without the paths switched off on it
  const flatOf = (route) => stepsOf(route);

  // ---- Timeline ----
  function timelineHtml(list, opts = {}) {
    const cols = [{ id: 'start', name: 'Start' }];
    list.forEach((sg) => sg.workflows.forEach((w) => w.routes.forEach((r) => flatOf(r).forEach((st) => {
      if (st.milestone) { const id = `${r.res.id}-${st.id}`; if (!cols.some((c) => c.id === id)) cols.push({ id, name: st.milestoneName || st.name || 'Milestone' }); }
    }))));
    const anyMilestone = cols.length > 1;
    const rows = [];
    list.forEach((sg) => sg.workflows.forEach((w) => {
      if (!w.routes.length) return;
      const cells = new Map(cols.map((c) => [c.id, []]));
      w.routes.forEach((r) => {
        const days = stepDays(r.res, effOut, refSplit);
        const timed = [...days.values()].some((x) => x.day > 0);
        let cur = 'start'; let first = true;
        flatOf(r).forEach((st) => {
          if (st.milestone) cur = `${r.res.id}-${st.id}`;
          const cell = cells.get(cur); if (!cell) return;
          const d = days.get(String(st.id)) || { day: 0, wait: 0 };
          cell.push(`${first || cell._lastRoute !== r.res.id ? `<div style="margin-top:8px;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.65;overflow-wrap:anywhere;">${esc(resName(r.res))}</div>` : ''}${card(r, st, { day: timed ? d.day : undefined, wait: d.wait })}`);
          cell._lastRoute = r.res.id; first = false;
        });
      });
      rows.push({ stage: sg.stage, w, cells });
    }));
    if (!rows.length) return `<div style="margin-top:24px;font-size:12px;">Nothing with steps here yet.</div>`;
    const cw = opts.wide ? 520 : 250;
    const head = `<div style="font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.7;">Workflow</div>${cols.map((c) => `<div style="font-size:12px;font-weight:800;display:flex;align-items:center;gap:6px;">${c.id === 'start' ? '' : ICON('flag', 12)}<span style="overflow-wrap:anywhere;">${esc(c.name)}</span></div>`).join('')}`;
    const body = rows.map((row) => `<div style="padding-top:8px;border-top:1px solid var(--line);"><div style="font-size:13px;font-weight:800;overflow-wrap:anywhere;">${esc(row.w.wf.name || 'Workflow')}</div><div style="font-size:10px;opacity:.65;">${esc(row.stage.name)}</div></div>${cols.map((c) => {
      const items = row.cells.get(c.id);
      return `<div style="padding-top:2px;border-top:1px solid var(--line);min-width:0;">${items.length && opts.wide ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:0 10px;">${items.join('')}</div>` : items.join('') || `<div style="font-size:11px;opacity:.45;padding-top:8px;">Nothing here</div>`}</div>`;
    }).join('')}`).join('');
    return `${anyMilestone ? '' : `<div style="margin:10px 0;padding:10px 12px;border-radius:8px;background:rgba(56,189,248,0.14);font-size:12px;">No milestones marked yet. Open a step and turn on Milestone to start a column here.</div>`}
      <div style="margin-top:14px;display:grid;grid-template-columns:200px repeat(${cols.length},${cw}px);gap:8px 14px;width:max-content;">${head}${body}</div>`;
  }

  // ---- Swimlanes ----
  function lanesHtml(list) {
    const blocks = [];
    list.forEach((sg) => sg.workflows.forEach((w) => {
      if (!w.routes.length) return;
      // the steps in the order they happen, route after route
      const seq = []; const spans = [];
      w.routes.forEach((r) => {
        const start = seq.length;
        flatOf(r).forEach((st) => seq.push({ route: r, st }));
        if (seq.length > start) spans.push({ r, start, n: seq.length - start });
      });
      if (!seq.length) return;
      const lanes = [];
      const laneOf = (st) => ownersOf(st)[0] || 'No owner yet';
      seq.forEach((x) => { const l = laneOf(x.st); if (!lanes.includes(l)) lanes.push(l); });
      const cw = 190;
      const routeRow = spans.map((sp) => `<div style="grid-column:${sp.start + 2} / span ${sp.n};grid-row:1;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;opacity:.65;border-bottom:1px solid var(--line);padding-bottom:3px;overflow-wrap:anywhere;">${esc(resName(sp.r.res))}</div>`).join('');
      const laneLabels = lanes.map((l, i) => `<div style="grid-column:1;grid-row:${i + 2};font-size:12px;font-weight:800;overflow-wrap:anywhere;padding-top:6px;">${esc(l)}</div>`).join('');
      const cells = seq.map((x, i) => {
        const lane = lanes.indexOf(laneOf(x.st));
        const prev = i > 0 ? laneOf(seq[i - 1].st) : null;
        const hand = prev !== null && prev !== laneOf(x.st) && seq[i - 1].route === x.route;
        return `<div style="grid-column:${i + 2};grid-row:${lane + 2};min-width:0;">${hand ? `<div style="font-size:10px;opacity:.65;margin-top:6px;">${ICON('arrow-right-left', 10)} from ${esc(prev)}</div>` : ''}${card(x.route, x.st)}</div>`;
      }).join('');
      const bands = lanes.map((l, i) => `<div style="grid-column:1 / -1;grid-row:${i + 2};border-top:1px solid var(--line);pointer-events:none;"></div>`).join('');
      blocks.push(`<div style="margin-top:22px;"><div style="font-size:12px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px;">${esc(sg.stage.name)} / ${esc(w.wf.name || 'Workflow')}</div>
        <div style="display:grid;grid-template-columns:150px repeat(${seq.length},${cw}px);grid-auto-rows:minmax(48px,auto);gap:0 12px;width:max-content;">${routeRow}${bands}${laneLabels}${cells}</div></div>`);
    }));
    return blocks.join('') || `<div style="margin-top:24px;font-size:12px;">Nothing with steps here yet.</div>`;
  }

  return { timelineHtml, lanesHtml, card };
}
