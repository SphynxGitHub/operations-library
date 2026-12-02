// ================================================================================================
// FILE: features/flow-map/data.js
//
// WHAT IT DOES:   The Data tab of the new flow map: follow one piece of data from where a Zap step makes it to every field that
//                 pulls it in, see which app fields get fed, add data by hand, and see what is not mapped.
//
// WHERE THE DATA COMES FROM:
//   - step.zap.dataRefs   saved by the Zap import: each field that pulls a value out of an earlier step (see extractDataRefs in
//                         zap-import-core.js). A Zap that was imported before this existed has none until it is re-synced.
//   - res.dataNames       approved names, { 'zapStepId|path': 'Client Email' }, kept on the resource that makes the data.
//   - step.datapoints     data entered by hand on a step ({ name, action, to }); the same tags the step panel shows.
//
// Pure model and drawing: no saving happens here. flow-map.js handles the clicks and saves.
// ================================================================================================

export const ACTIONS = ['Collects', 'Creates', 'Updates', 'Reads', 'Sends', 'Deletes'];

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function prettyField(path) {
  const t = String(path || '').split('__').map((p) => p.replace(/_/g, ' ').trim()).filter(Boolean).join(' › ');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Unknown field';
}

const live = (r) => r && !r.isArchived;
const stepsOf = (res) => (res.steps || []).filter((s) => s && !s.isArchived);

export function dataModel(d) {
  const resources = (d.resources || []).filter(live);
  const zapStep = new Map();
  resources.forEach((res) => stepsOf(res).forEach((st) => { if (st.zap && st.zap.stepId) zapStep.set(`${res.id}|${st.zap.stepId}`, { res, step: st }); }));
  const uses = [], sources = {}, hand = [];
  resources.forEach((res) => stepsOf(res).forEach((st) => {
    ((st.zap && st.zap.dataRefs) || []).forEach((r) => {
      const src = zapStep.get(`${res.id}|${r.from}`) || null;
      const id = src ? `${res.id}|${r.from}|${r.path}` : null;
      const u = { res, step: st, field: r.field, check: !!r.check, from: r.from, path: r.path, source: id, app: st.appName || 'Step' };
      uses.push(u);
      if (id && !sources[id]) {
        const named = (src.res.dataNames || {})[`${r.from}|${r.path}`];
        sources[id] = { id, res: src.res, step: src.step, path: r.path, raw: prettyField(r.path), approved: named ? String(named) : '' };
      }
    });
    (st.datapoints || []).forEach((t, index) => {
      const name = t && typeof t === 'object' ? String(t.name || t.label || '').trim() : '';
      if (name) hand.push({ res, step: st, name, action: t.action || 'Collects', to: t.to || '', index, byMap: !!t.byMap });
    });
  }));
  const found = {};
  const entry = (id, name, status) => (found[id] = found[id] || { id, name, status, sources: [], uses: [], manual: [] });
  const named = {};
  Object.values(sources).forEach((s) => {
    const id = s.approved ? `n:${s.approved.toLowerCase()}` : `s:${s.id}`;
    const e = entry(id, s.approved || s.raw, s.approved ? 'approved' : 'unnamed');
    if (s.approved) named[s.approved.toLowerCase()] = id;
    e.sources.push(s.id);
    e.uses.push(...uses.filter((u) => u.source === s.id));
  });
  hand.forEach((m) => {
    const low = m.name.toLowerCase(), id = named[low] || `n:${low}`;
    named[low] = id;
    const e = entry(id, m.name, 'hand');
    e.manual.push(m);
  });
  Object.values(found).forEach((e) => { e.status = e.sources.length ? (sources[e.sources[0]].approved ? 'approved' : 'unnamed') : 'hand'; });
  const rank = { approved: 0, hand: 1, unnamed: 2 };
  const catalog = Object.values(found).sort((a, b) => rank[a.status] - rank[b.status] || (b.uses.length + b.manual.length) - (a.uses.length + a.manual.length) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { resources, uses, sources, hand, catalog, zapStep, withRefs: resources.filter((r) => stepsOf(r).some((s) => s.zap && s.zap.dataRefs)).length, zaps: resources.filter((r) => r.source === 'zapier' || stepsOf(r).some((s) => s.zap)) };
}

// Direct: fields that take this data. Possible: later fields that use a result of a step the data went into.
export function reach(model, e) {
  const direct = e.uses, seen = new Set(direct), seenSteps = new Set(), possible = [];
  const queue = direct.filter((u) => !u.check).map((u) => u.step);
  while (queue.length) {
    const st = queue.shift();
    const key = `${st.id}`;
    if (seenSteps.has(key)) continue;
    seenSteps.add(key);
    model.uses.forEach((u) => {
      const src = model.zapStep.get(`${u.res.id}|${u.from}`);
      if (!src || src.step !== st || seen.has(u)) return;
      seen.add(u); possible.push(u);
      if (!u.check) queue.push(u.step);
    });
  }
  return { direct, possible };
}

export const placeText = (res, st) => `${res.name || 'Untitled resource'} › ${st.name || 'Untitled step'}`;

// the steps a piece of data touches, so the map can highlight them
export function stepKeysOf(model, e) {
  const keys = new Set();
  e.sources.forEach((sid) => { const s = model.sources[sid]; if (s) keys.add(`${s.res.id}|${s.step.id}`); });
  const { direct, possible } = reach(model, e);
  direct.concat(possible).forEach((u) => keys.add(`${u.res.id}|${u.step.id}`));
  e.manual.forEach((m) => keys.add(`${m.res.id}|${m.step.id}`));
  return keys;
}

// ---- drawing ----------------------------------------------------------------------------------------------------------
const GREEN = '#0f6f68';
const BOX = 'padding:8px 12px;border:1px solid #d5dde3;border-radius:8px;font-size:13px;overflow-wrap:anywhere;background:#ffffff;color:#14212b;';
const SUB = 'font-size:12px;color:#4a5a68;';
const FIELD = 'min-height:44px;box-sizing:border-box;width:100%;padding:6px 10px;border:1px solid #7d8d99;border-radius:8px;font-size:13px;color:#14212b;background:#ffffff;';
const OUT = 'min-height:44px;padding:6px 12px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid #b7c3cc;background:#ffffff;color:#14212b;';
const SOLID = `min-height:44px;padding:6px 12px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;border:1px solid ${GREEN};background:${GREEN};color:#ffffff;`;
const chip = (on) => `border:2px solid ${GREEN};background:${on ? GREEN : '#ffffff'};color:${on ? '#ffffff' : '#14212b'};`;
const pickBtn = (attrs, on, inner, extra = '') => `<button type="button" ${attrs} aria-pressed="${on ? 'true' : 'false'}" style="min-height:44px;padding:6px 12px;border-radius:8px;font-size:12px;font-weight:600;cursor:pointer;text-align:left;overflow-wrap:anywhere;${chip(on)}${extra}">${inner}</button>`;
const STATUS = { approved: 'Approved name', unnamed: 'Not named yet', hand: 'Added by hand' };

export const DATA_TABS = [['data', 'Follow data and changes'], ['dest', 'Destination fields'], ['add', 'Add by hand'], ['gaps', 'What is not mapped']];

function useRows(rows) {
  return rows.map((u) => `<div style="${BOX}"><b>${esc(placeText(u.res, u.step))}</b><div style="${SUB}">${esc(u.check ? `Checked in a condition` : `${u.app} › ${u.field}`)}</div></div>`).join('');
}

function followTab(model, st) {
  const words = String(st.dataSearch || '').trim().toLowerCase();
  const list = model.catalog.filter((e) => !words || (`${e.name} ${e.sources.map((i) => `${model.sources[i].raw} ${model.sources[i].path} ${model.sources[i].step.name || ''}`).join(' ')}`).toLowerCase().includes(words));
  const e = model.catalog.find((x) => x.id === st.dataPick);
  const rows = list.slice(0, 40).map((x) => pickBtn(`data-fm2="d-pick" data-id="${esc(x.id)}"`, st.dataPick === x.id,
    `<b>${esc(x.name)}</b><div style="font-size:11px;">${STATUS[x.status]}${x.status === 'unnamed' ? ` · from "${esc(model.sources[x.sources[0]].step.name || 'Untitled step')}"` : ''} · ${x.uses.length + x.manual.length} uses</div>`, 'width:100%;border-radius:8px;'));
  let detail = '';
  if (e) {
    const { direct, possible } = reach(model, e);
    const following = st.follow === e.id;
    const src = e.sources.map((sid) => {
      const x = model.sources[sid], editing = st.dataSource === sid;
      const twins = Object.values(model.sources).filter((o) => o.id !== sid && o.path === x.path && !o.approved);
      return `<div style="${BOX}"><b>${esc(x.step.name || 'Untitled step')}</b><div style="${SUB}">${esc(`${x.res.name || 'Untitled resource'} · Field: ${x.raw} · ${x.approved ? 'Approved name' : 'Not named yet'}`)}</div>
        ${editing ? `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
          <input id="fm2-data-name" type="text" aria-label="Data name" placeholder="Data name, such as Client Email" value="${esc(st.dataDraft || '')}" style="${FIELD}" data-src="${esc(sid)}">
          <button type="button" data-fm2="d-approve" data-src="${esc(sid)}" style="${SOLID}">Approve name</button>
          ${twins.length ? `<button type="button" data-fm2="d-approve-twins" data-src="${esc(sid)}" style="${OUT}">Also name ${twins.length} other unnamed "${esc(x.raw)}" ${twins.length === 1 ? 'field' : 'fields'}, only if they mean the same thing</button>` : ''}
          ${st.dataError ? `<div role="alert" style="width:100%;font-size:13px;color:#8a1c1c;">${esc(st.dataError)}</div>` : ''}
          <button type="button" data-fm2="d-cancel" style="${OUT}">Cancel</button></div>`
        : `<button type="button" data-fm2="d-rename" data-src="${esc(sid)}" style="${OUT}margin-top:6px;">Rename or link to a tag name</button>${x.approved ? `<button type="button" data-fm2="d-clear" data-src="${esc(sid)}" style="${OUT}margin:6px 0 0 6px;">Remove approved name</button>` : ''}`}</div>`;
    }).join('');
    detail = `<div style="display:flex;flex-direction:column;gap:8px;min-width:0;flex:999 1 380px;">
      <div><h2 style="margin:0;font-size:18px;overflow-wrap:anywhere;">${esc(e.name)}</h2><div style="${SUB}">${STATUS[e.status]}</div></div>
      <div><button type="button" data-fm2="d-follow" data-id="${esc(e.id)}" style="${SOLID}">${following ? 'Stop highlighting' : 'Highlight on the map'}</button></div>
      <h3 style="margin:6px 0 0;font-size:14px;">Where it comes from</h3>
      ${e.sources.length ? src : `<div style="${SUB}">No source is mapped. These entries were added by hand.</div>`}
      <h3 style="margin:6px 0 0;font-size:14px;">Known direct uses (${direct.length} places)</h3>
      ${direct.length ? useRows(direct) : `<div style="${SUB}">No Zap links mapped. This does not mean a change is safe.</div>`}
      ${possible.length ? `<h3 style="margin:6px 0 0;font-size:14px;">May also be affected (${possible.length} places)</h3>${useRows(possible)}` : ''}
      ${e.manual.length ? `<h3 style="margin:6px 0 0;font-size:14px;">Added by hand</h3>${e.manual.map((m) => `<div style="${BOX}"><b>${esc(`${m.action}: ${placeText(m.res, m.step)}`)}</b><div style="${SUB}">${esc(m.to ? `To ${m.to}` : 'Added by hand')}</div></div>`).join('')}` : ''}
      <div style="${SUB}">These are known impacts only. Check What is not mapped before changing a field.</div></div>`;
  }
  return `<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start;">
    <div style="display:flex;flex-direction:column;gap:8px;min-width:0;flex:1 1 240px;">
      <input id="fm2-data-q" type="text" aria-label="Search data" placeholder="Search" value="${esc(st.dataSearch || '')}" style="${FIELD}">
      <div style="${SUB}">${list.length} ${list.length === 1 ? 'item' : 'items'}${list.length > 40 ? ', first 40 shown. Search to narrow the list.' : ''}</div>
      ${rows.join('')}</div>${detail}</div>`;
}

function destTab(model, st) {
  const words = String(st.dataSearch || '').trim().toLowerCase();
  const found = {};
  model.uses.forEach((u) => { if (u.check) return; (found[`${u.app} › ${u.field}`] = found[`${u.app} › ${u.field}`] || []).push(u); });
  const ids = Object.keys(found).sort().filter((id) => !words || id.toLowerCase().includes(words));
  let detail = '';
  if (found[st.destPick]) {
    const byPlace = new Map();
    found[st.destPick].forEach((u) => { const k = `${u.res.id}|${u.step.id}`; if (!byPlace.has(k)) byPlace.set(k, []); byPlace.get(k).push(u); });
    detail = `<div style="display:flex;flex-direction:column;gap:8px;min-width:0;flex:999 1 380px;"><h2 style="margin:0;font-size:18px;overflow-wrap:anywhere;">${esc(st.destPick)}</h2>
      <div style="${SUB}">Zap fields here that pull in earlier data, including searches and code inputs. Later reads of this field are not linked automatically.</div>
      ${[...byPlace.values()].map((us) => `<div style="${BOX}"><b>${esc(placeText(us[0].res, us[0].step))}</b><div style="${SUB}">Fed by: ${esc([...new Set(us.map((u) => { const s = u.source && model.sources[u.source]; return s ? (s.approved || s.raw) : `${prettyField(u.path)} (source missing)`; }))].join(', '))}</div></div>`).join('')}</div>`;
  }
  return `<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:flex-start;"><div style="display:flex;flex-direction:column;gap:8px;min-width:0;flex:1 1 240px;">
    <input id="fm2-data-q" type="text" aria-label="Search data" placeholder="Search" value="${esc(st.dataSearch || '')}" style="${FIELD}">
    <div style="${SUB}">${ids.length} app fields</div>
    <div style="display:flex;flex-direction:column;gap:6px;">${ids.map((id) => pickBtn(`data-fm2="d-dest" data-id="${esc(id)}"`, st.destPick === id, esc(id))).join('')}</div></div>${detail}</div>`;
}

function addTab(model, st) {
  const add = st.add || {};
  const res = model.resources.find((r) => String(r.id) === String(add.res));
  const step = res && stepsOf(res).find((s) => String(s.id) === String(add.step));
  const hand = model.hand;
  return `<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
    <div style="font-size:13px;font-weight:700;">1. Resource</div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;">${model.resources.map((r) => pickBtn(`data-fm2="d-add-res" data-id="${esc(r.id)}"`, String(add.res) === String(r.id), esc(r.name || 'Untitled resource'))).join('') || `<div style="${SUB}">No resources yet.</div>`}</div>
    ${res ? `<div style="font-size:13px;font-weight:700;">2. Step or branch</div><div style="display:flex;flex-direction:column;gap:6px;">${stepsOf(res).map((s) => pickBtn(`data-fm2="d-add-step" data-id="${esc(s.id)}"`, String(add.step) === String(s.id), esc(s.name || 'Untitled step'))).join('')}</div>` : ''}
    ${step ? `<div style="font-size:13px;font-weight:700;">3. What it does with the data</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">${ACTIONS.map((a) => pickBtn(`data-fm2="d-add-action" data-id="${esc(a)}"`, (add.action || 'Collects') === a, esc(a))).join('')}</div>
      <input id="fm2-add-name" type="text" aria-label="Data name" placeholder="Data name, such as Client Email" value="${esc(add.name || '')}" style="${FIELD}">
      <input id="fm2-add-to" type="text" aria-label="Destination" placeholder="Destination, optional: app, or app and field" value="${esc(add.to || '')}" style="${FIELD}">
      ${st.dataError ? `<div role="alert" style="font-size:13px;color:#8a1c1c;">${esc(st.dataError)}</div>` : ''}
      <button type="button" data-fm2="d-add-save" style="${SOLID}align-self:flex-start;">Add entry</button>` : ''}
    <h3 style="margin:6px 0 0;font-size:14px;">Entries added by hand</h3>
    ${hand.length ? hand.map((m) => `<div style="${BOX}display:flex;justify-content:space-between;gap:10px;align-items:center;"><div style="min-width:0;"><b>${esc(`${m.action}: ${m.name}`)}</b><div style="${SUB}">${esc(placeText(m.res, m.step) + (m.to ? ` · To ${m.to}` : ''))}</div></div>
      <button type="button" data-fm2="d-hand-remove" data-res="${esc(m.res.id)}" data-step="${esc(m.step.id)}" data-index="${m.index}" style="${OUT}">Remove</button></div>`).join('') : `<div style="${SUB}">Nothing added yet.</div>`}</div>`;
}

function gapsTab(model) {
  const missing = model.uses.filter((u) => !u.source);
  const codes = model.uses.filter((u) => /code/i.test(u.app) && !u.check);
  const codeSteps = [...new Map(codes.map((u) => [`${u.res.id}|${u.step.id}`, u])).values()];
  const unnamed = model.catalog.filter((e) => e.status === 'unnamed').length;
  const none = model.zaps.filter((r) => !stepsOf(r).some((s) => s.zap && s.zap.dataRefs));
  const line = (t, rows) => `<div style="${BOX}"><b>${esc(t)}</b>${rows.map((x) => `<div style="${SUB}">${esc(x)}</div>`).join('')}</div>`;
  return `<div style="display:flex;flex-direction:column;gap:8px;min-width:0;">
    ${line(`${unnamed} source fields are not named`, [])}
    ${line(`${missing.length} links point to a step that is missing from the saved import`, [...new Set(missing.map((u) => placeText(u.res, u.step)))])}
    ${line(`${codeSteps.length} code steps: the links do not show which input produces which result`, codeSteps.map((u) => placeText(u.res, u.step)))}
    ${line(`${none.length} Zaps have no saved field connections yet`, none.length ? ['Re-sync them from Zapier to read their field connections.'].concat(none.map((r) => r.name || 'Untitled Zap')) : [])}
    ${line('Handoffs between Zaps are not matched. Webhook values were copied as one "data" field, without the name each value arrives under. The same data name in two Zaps is the only connection shown between them.', [])}
    ${line('Typed values were not copied. Anything typed straight into a field, rather than pulled from an earlier step, is not shown. Changes made outside these Zaps are not shown either.', [])}</div>`;
}

export function dataHtml(model, st) {
  const tabs = DATA_TABS.map(([id, t]) => pickBtn(`data-fm2="d-tab" data-tab="${id}"`, (st.dataTab || 'data') === id, esc(t))).join('');
  const none = !model.withRefs && (st.dataTab || 'data') !== 'add' && (st.dataTab || 'data') !== 'gaps'
    ? `<div style="${BOX}background:#fdf0d5;border-color:#e0b861;"><b>No field connections are saved yet.</b><div style="${SUB}">Re-sync a Zap from Zapier and its fields appear here. Data added by hand shows already.</div></div>` : '';
  const body = { data: followTab, dest: destTab, add: addTab, gaps: gapsTab }[st.dataTab || 'data'](model, st);
  const shows = [['showData', 'All data tags'], ['showAssets', 'References']].map(([k, t]) => pickBtn(`data-fm2="d-show" data-key="${k}"`, !!st[k], `${st[k] ? 'Hide' : 'Show'} ${t.toLowerCase()} on cards`)).join('');
  return `<div style="display:flex;flex-direction:column;gap:12px;min-width:0;padding:4px 0;"><div style="display:flex;flex-wrap:wrap;gap:6px;">${tabs}</div><div style="display:flex;flex-wrap:wrap;gap:6px;">${shows}</div>${none}${body}</div>`;
}
