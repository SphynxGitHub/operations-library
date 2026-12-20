// ================================================================================================
// DEBRIEF DOCUMENT
//
// One document for a working round, made from the Scoping page: what was in scope and what was completed (with the
// price, time and change notes), the testing checklist, the common errors and how to fix them, and any extra sections
// (process flow, instructions...). Opens the print dialog, where "Save as PDF" makes the file.
//
// Stored per project: projectData.debriefs[round] = { errors: [{ message, cause, fix }], sections: [{ id, title, body }],
//   intelIds: [...], include: { scope, testing, errors, extra } }.   Change notes live on each request: item.changeNotes.
// Nothing here fails silently: a document that could not be built or saved raises and says why.
// ================================================================================================

import { state, esc, uid, getActiveClient, updateAndSync } from '../core/data.js';
import { requestIdsForTask } from '../core/task-links.js';
import { runsForItem } from '../core/testing.js';
import { requestResourceIds } from '../core/request-pricing.js';

const OL = (window.OL = window.OL || {});

const money = (n) => `$${Math.round(Number(n) || 0).toLocaleString('en-US')}`;
const hrs = (n) => `${(Math.round((Number(n) || 0) * 100) / 100)}`;
const longDate = (d) => (d instanceof Date ? d : new Date(d)).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

const sheetOf = (client) => (client?.projectData?.scopingSheets || []).find((s) => s && s.kind !== 'maintenance' && s.id !== 'maintenance') || (client?.projectData?.scopingSheets || [])[0];
const itemsOfRound = (sheet, round) => (sheet?.lineItems || []).filter((i) => i && typeof i === 'object' && Number(i.round) === Number(round) && !(i.id === undefined || i.id === null || String(i.id).trim() === ''));

function priceOf(item) {
    const res = OL.getResourceById ? OL.getResourceById(item.resourceId) : null;
    if (res && typeof OL.calculateRowFee === 'function') return OL.calculateRowFee(item, res) || 0;
    if (typeof OL.getRequestPriceBreakdown === 'function') { const b = OL.getRequestPriceBreakdown(item, res); return (b && b.gross) || 0; }
    return 0;
}
function hoursEstimated(item) {
    try { const b = OL.getRequestPriceBreakdown ? OL.getRequestPriceBreakdown(item, null) : null; if (b && b.hours) return b.hours; } catch (e) { /* fall through */ }
    return Number(item.manualHours || 0);
}
function hoursUsed(client, item) {
    return (client.projectData.clientTasks || []).filter((t) => t && requestIdsForTask(t).map(String).includes(String(item.id)))
        .reduce((n, t) => n + Number(t.loggedHours || t.hoursLogged || 0), 0);
}
const titleOf = (client, item) => (OL.requestItemTitle ? OL.requestItemTitle(client, item) : (item.name || 'Request'));
const isCompleted = (item) => ['Done', 'Approved'].includes(String(item.status || '')) || (OL.isClosedStatus && OL.isClosedStatus(item.status));

// The apps a round touches: every app named on the resources of its requests (the resource itself, its steps, and Zap step apps).
export function roundApps(client, items) {
    const names = new Set(), ids = new Set();
    const add = (n, id) => { const k = String(n || '').trim().toLowerCase(); if (k) names.add(k); if (id) ids.add(String(id)); };
    items.forEach((i) => requestResourceIds(i).forEach((rid) => {
        const res = OL.getResourceById ? OL.getResourceById(rid) : null;
        if (!res) return;
        add(res.appName, res.appId);
        if (String(res.type || '').toLowerCase() === 'zap' || (res.steps || []).some((st) => st && st.zap)) add('Zapier');   // a Zap is involved, so Zapier's own errors count
        (res.steps || []).forEach((st) => { add(st.appName, st.appId); if (st.zap) add(st.zap.app); });
    }));
    // a project app may point at a master app: count both
    (client.projectData.localApps || []).forEach((a) => { if ((ids.has(String(a.id)) || names.has(String(a.name || '').trim().toLowerCase())) && a.masterRefId) ids.add(String(a.masterRefId)); });
    return { names, ids };
}
export function intelForRound(client, items) {
    const { names, ids } = roundApps(client, items);
    return (OL.intelState?.rows || []).filter((r) => ['common_error', 'gotcha'].includes(r.kind)
        && (Array.isArray(r.apps) ? r.apps : []).some((a) => (a.id && ids.has(String(a.id))) || names.has(String(a.name || '').trim().toLowerCase())));
}

const debriefOf = (client, round) => {
    const all = client.projectData.debriefs || {};
    const d = all[String(round)] || {};
    return { errors: d.errors || [], sections: d.sections || [], intelIds: d.intelIds || [], include: { scope: true, steps: true, testing: true, errors: true, extra: true, ...(d.include || {}) } };
};

// ---- the window ---------------------------------------------------------------------------------------------------------
OL.openDebrief = async function (round) {
    const client = getActiveClient();
    if (!client) throw new Error('Open a project first.');
    const sheet = sheetOf(client);
    const items = itemsOfRound(sheet, round);
    if (!items.length) { alert(`Round ${round} has no items yet.`); return; }
    if (!OL.intelState?.loaded && typeof OL.loadIntel === 'function') { try { await OL.loadIntel(); } catch (e) { console.warn('Intel library not available for the debrief:', e.message); } }
    OL._debrief = { clientId: client.id, round: Number(round), ...debriefOf(client, round) };
    renderDebriefWindow();
};

function renderDebriefWindow() {
    const d = OL._debrief, client = state.clients[d.clientId], sheet = sheetOf(client), items = itemsOfRound(sheet, d.round);
    const intel = intelForRound(client, items);
    const appList = [...roundApps(client, items).names].sort().join(', ');
    const chk = (k, label) => `<label style="display:flex;gap:6px;align-items:center;font-size:13px;"><input type="checkbox" ${d.include[k] ? 'checked' : ''} onchange="OL._debrief.include.${k}=this.checked"> ${label}</label>`;
    OL.showOverlayModal(`
        <div style="padding:24px;width:100%;max-width:none;" onclick="event.stopPropagation()">
            <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:16px;">
                <h3 style="margin:0;">Debrief document, Round ${d.round} · ${esc(client.meta?.name || '')}</h3>
                <button class="btn tiny soft" onclick="OL.closeModal()">x</button>
            </div>
            <div style="display:flex;gap:18px;flex-wrap:wrap;margin-bottom:14px;">
                ${chk('scope', 'Scope and what was completed')}${chk('steps', 'Step view for each resource')}${chk('testing', 'Testing checklist')}${chk('errors', 'Common errors')}${chk('extra', 'Extra sections')}
            </div>

            <div class="bold tiny uppercase muted" style="margin-bottom:6px;">Scope and change notes</div>
            <div style="display:grid;gap:10px;margin-bottom:18px;">
                ${items.map((i) => `<div style="border:1px solid var(--line);border-radius:8px;padding:10px 12px;">
                    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;"><b style="flex:1;min-width:0;">${esc(titleOf(client, i))}</b>
                        <span class="pill tiny soft">${esc(isCompleted(i) ? 'Completed' : (i.status || 'Not started'))}</span>
                        <span class="tiny muted">${money(priceOf(i))} · ${hrs(hoursEstimated(i))} h estimated · ${hrs(hoursUsed(client, i))} h used</span></div>
                    <textarea class="modal-input tiny" rows="3" data-change-notes="${esc(i.id)}" style="width:100%;margin-top:8px;" placeholder="Change notes: what changed after scope was confirmed, and why (one per line)">${esc(i.changeNotes || '')}</textarea>
                </div>`).join('')}
            </div>

            <div class="bold tiny uppercase muted" style="margin-bottom:6px;">Common errors for the apps in this round (from the Intel Library)</div>
            <div class="tiny muted" style="margin-bottom:6px;">Apps found: ${esc(appList || 'none. The round\'s resources have no app set.')}</div>
            <div style="max-height:180px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px;margin-bottom:8px;">
                ${intel.length ? intel.map((r) => `<label style="display:flex;gap:8px;align-items:flex-start;font-size:12px;padding:3px 0;"><input type="checkbox" class="dbf-intel" value="${esc(r.id)}" ${d.intelIds.includes(r.id) ? 'checked' : ''}>
                    <span><b>${esc(r.title)}</b>${(r.apps || []).length ? ` <span class="tiny muted">${esc(r.apps.map((a) => a.name).join(', '))}</span>` : ''}</span></label>`).join('') : '<div class="tiny muted">The Intel Library has no common errors or gotchas for these apps yet. You can add rows by hand below.</div>'}
            </div>
            <div id="dbf-errors" style="display:grid;gap:6px;margin-bottom:6px;">${d.errors.map((e, n) => errorRowHtml(e, n)).join('')}</div>
            <button class="btn tiny soft" style="margin-bottom:18px;" onclick="OL.debriefAddError()"><i data-lucide="plus" style="width:11px;height:11px;"></i> Add an error by hand</button>

            <div class="bold tiny uppercase muted" style="margin-bottom:6px;">Extra sections (process flow, instructions, previews...)</div>
            <div id="dbf-sections" style="display:grid;gap:8px;margin-bottom:6px;">${d.sections.map((s, n) => sectionRowHtml(s, n)).join('')}</div>
            <button class="btn tiny soft" onclick="OL.debriefAddSection()"><i data-lucide="plus" style="width:11px;height:11px;"></i> Add a section</button>

            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:18px;border-top:1px solid var(--line);padding-top:14px;">
                <button class="btn soft" onclick="OL.closeModal()">Close</button>
                <button class="btn soft" onclick="OL.saveDebrief()">Save</button>
                <button class="btn primary" onclick="OL.printDebrief()"><i data-lucide="printer" style="width:12px;height:12px;"></i> Print / Save PDF</button>
            </div>
        </div>`, { wide: true });
    if (window.lucide) window.lucide.createIcons();
}

const errorRowHtml = (e, n) => `<div style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:6px;" data-dbf-error="${n}">
    <input class="modal-input tiny" placeholder="Message you may receive" value="${esc(e.message || '')}"><input class="modal-input tiny" placeholder="Likely cause" value="${esc(e.cause || '')}"><input class="modal-input tiny" placeholder="Fix" value="${esc(e.fix || '')}">
    <button class="btn tiny soft" onclick="OL.debriefRemove('errors',${n})">x</button></div>`;
const sectionRowHtml = (s, n) => `<div style="border:1px solid var(--line);border-radius:8px;padding:8px;" data-dbf-section="${n}">
    <div style="display:flex;gap:6px;"><input class="modal-input tiny" style="flex:1;" placeholder="Section title, e.g. Process flow" value="${esc(s.title || '')}"><button class="btn tiny soft" onclick="OL.debriefRemove('sections',${n})">x</button></div>
    <textarea class="modal-input tiny" rows="5" style="width:100%;margin-top:6px;" placeholder="Text. A line starting with - becomes a bullet.">${esc(s.body || '')}</textarea></div>`;

// pull what is typed in the window back into OL._debrief
function collect() {
    const d = OL._debrief;
    d.intelIds = [...document.querySelectorAll('.dbf-intel:checked')].map((c) => c.value);
    d.errors = [...document.querySelectorAll('[data-dbf-error]')].map((row) => { const [m, c, f] = row.querySelectorAll('input'); return { message: m.value.trim(), cause: c.value.trim(), fix: f.value.trim() }; }).filter((e) => e.message || e.cause || e.fix);
    d.sections = [...document.querySelectorAll('[data-dbf-section]')].map((row, n) => ({ id: (d.sections[n] && d.sections[n].id) || uid(), title: row.querySelector('input').value.trim(), body: row.querySelector('textarea').value.trim() })).filter((s) => s.title || s.body);
    d.notes = Object.fromEntries([...document.querySelectorAll('[data-change-notes]')].map((t) => [t.getAttribute('data-change-notes'), t.value.trim()]));
}
OL.debriefAddError = function () { collect(); OL._debrief.errors.push({ message: '', cause: '', fix: '' }); renderDebriefWindow(); };
OL.debriefAddSection = function () { collect(); OL._debrief.sections.push({ id: uid(), title: '', body: '' }); renderDebriefWindow(); };
OL.debriefRemove = function (kind, n) { collect(); OL._debrief[kind].splice(n, 1); renderDebriefWindow(); };

OL.saveDebrief = async function () {
    collect();
    const d = OL._debrief;
    await updateAndSync(() => {
        const client = state.clients[d.clientId];
        if (!client.projectData.debriefs) client.projectData.debriefs = {};
        client.projectData.debriefs[String(d.round)] = { errors: d.errors, sections: d.sections, intelIds: d.intelIds, include: d.include, savedAt: new Date().toISOString() };
        itemsOfRound(sheetOf(client), d.round).forEach((i) => { const t = d.notes[i.id]; if (t !== undefined) { if (t) i.changeNotes = t; else delete i.changeNotes; } });
    }, d.clientId);
};

// ---- the document ---------------------------------------------------------------------------------------------------------
const PRINT_CSS = `
body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;padding:36px 44px;font-size:13px;line-height:1.45}
.head{display:flex;justify-content:space-between;align-items:flex-end;border-bottom:1px solid #999;padding-bottom:12px;margin-bottom:22px}
.head h1{margin:0;font-size:24px}.head .sub{font-size:13px;margin-top:6px}.head .upd{color:#777;text-align:right;font-size:13px}
h2{font-size:18px;font-weight:400;margin:26px 0 8px}h3{font-size:15px;margin:0}
.round{border-left:4px solid #2e9bd6;padding-left:8px;font-weight:bold;color:#2e9bd6;font-size:14px;margin:16px 0 4px}
.item{border-top:1px solid #bbb;padding:12px 0;page-break-inside:avoid}.row{display:flex;justify-content:space-between;gap:20px}
.price{font-weight:bold;white-space:nowrap}.pill{display:inline-block;font-size:11px;background:#d8f0d8;color:#25702e;border-radius:10px;padding:2px 10px;margin-top:6px}
.pill.open{background:#eee;color:#555}
ul{margin:4px 0 4px 22px;padding:0}li{margin:2px 0}.meta{color:#444;margin:6px 0}
.total{text-align:right;font-weight:bold;font-size:20px;color:#1f8a3b;border-top:1px solid #999;padding-top:10px;margin-top:6px}
table{border-collapse:collapse;width:100%;margin:8px 0}th,td{border:1px solid #333;padding:7px 9px;vertical-align:top;text-align:left}th{text-align:center}
.steps{max-width:520px}.sc{display:flex;gap:10px;border:1px solid #bbb;border-radius:8px;padding:8px 10px;page-break-inside:avoid}
.sno{flex:none;width:22px;height:22px;border-radius:50%;background:#2e9bd6;color:#fff;font-size:11px;font-weight:bold;display:flex;align-items:center;justify-content:center}
.sb{flex:1;min-width:0}.sa{color:#0284c7;font-size:11px;margin-top:1px}.sd{margin-top:4px;color:#333;white-space:pre-wrap}.sn{color:#7c3aed;font-size:11px;margin-top:3px}
.sarrow{text-align:center;color:#999;font-size:11px;line-height:16px;page-break-inside:avoid}
.pg{page-break-before:always}.foot{margin-top:30px;color:#777;font-size:11px}
@media print{body{padding:0}}`;

const bullets = (text) => {
    const lines = String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return '';
    const items = lines.map((l) => `<li>${esc(l.replace(/^[-*\u2022]\s*/, ''))}</li>`).join('');
    return `<ul>${items}</ul>`;
};

// One resource's steps, drawn like the flow map's Steps view: numbered cards joined by arrows, with branches and delays noted.
function stepsHtml(client, res) {
    const steps = (res.steps || []).filter((st) => st && !st.isArchived);
    if (!steps.length) return '';
    const nameOfTarget = (ref) => {
        const k = OL._refSplitIdx ? OL._refSplitIdx(String(ref || '')) : -1;
        if (k === -1) return '';
        const rid = String(ref).substring(0, k), sid = String(ref).substring(k + 1);
        const r = rid === String(res.id) ? res : (OL.getResourceById ? OL.getResourceById(rid) : null);
        const st = r && (r.steps || []).find((x) => String(x.id) === sid);
        if (!st) return '';
        return rid === String(res.id) ? `step ${steps.findIndex((x) => String(x.id) === sid) + 1}` : `${r.name}: ${st.name || 'step'}`;
    };
    const card = (st, i) => {
        const outs = (st.logic?.out || []).filter((l) => l && (l.targetId || l.type === 'delay') && !l._implicit);
        const notes = outs.map((l) => {
            const types = l.types || [l.type || 'next'];
            const kind = types.includes('condition') ? 'If' : types.includes('loop') ? 'Repeat to' : types.includes('delay') ? 'Wait, then' : 'Then';
            const to = nameOfTarget(l.targetId);
            return `<div class="sn">${esc(kind)}${l.rule ? ` <i>${esc(l.rule)}</i>` : ''}${to ? ` &rarr; ${esc(to)}` : ''}</div>`;
        }).join('');
        const detail = String(st.description || st.notes || st.details || '').trim();
        return `<div class="sc"><div class="sno">${i + 1}</div><div class="sb"><b>${esc(st.name || 'Step')}</b>${st.appName ? `<div class="sa">${esc(st.appName)}</div>` : ''}${detail ? `<div class="sd">${esc(detail)}</div>` : ''}${notes}</div></div>`;
    };
    return `<div class="steps">${steps.map((st, i) => card(st, i)).join('<div class="sarrow">&#9660;</div>')}</div>`;
}

export function buildDebriefHtml(client, round, d, notes = {}) {
    const sheet = sheetOf(client), items = itemsOfRound(sheet, round);
    const name = client.meta?.name || '';
    const approval = sheet?.roundApprovals?.[String(round)] || {};
    const approvedOn = approval.approvedAt || approval.at || approval.date || '';
    const total = items.reduce((n, i) => n + priceOf(i), 0);
    const parts = [];
    const head = (sub, extra = '') => `<div class="head"><div><h1>${esc(name)}</h1><div class="sub">${esc(sub)}</div></div><div class="upd">Updated ${esc(longDate(new Date()))}${extra}</div></div>`;

    if (d.include.scope) {
        parts.push(head('Debrief Document', `<br>${items.length} item${items.length === 1 ? '' : 's'}`) + `
        <div class="row"><div class="round">ROUND ${Number(round)}</div><div style="text-align:right;font-weight:bold;color:#555;font-size:12px;">${esc(approval.status || sheet?.status || '')}${approvedOn ? `<br>${esc(String(approvedOn).slice(0, 10))}` : ''}</div></div>
        ${items.map((i) => {
            const done = isCompleted(i);
            const scope = String(i.clientWords || i.notes || '').trim();
            const cn = notes[i.id] !== undefined ? notes[i.id] : i.changeNotes;
            return `<div class="item"><div class="row"><h3>${esc(titleOf(client, i))}</h3><div class="price">${money(priceOf(i))}</div></div>
                ${scope ? `<div class="meta" style="white-space:pre-wrap;">${esc(scope)}</div>` : ''}
                <div class="meta">Time estimated: ${hrs(hoursEstimated(i))} hours &middot; Time used: ${hrs(hoursUsed(client, i))} hours</div>
                ${cn ? `<div style="margin-top:8px;"><b>Change notes:</b>${bullets(cn)}</div>` : ''}
                <span class="pill ${done ? '' : 'open'}">${esc(done ? 'Completed' : (i.status || 'Not started'))}</span></div>`;
        }).join('')}
        <div class="total">${money(total)}</div>`);
    }

    if (d.include.steps) {
        const seen = new Set();
        items.forEach((i) => requestResourceIds(i).forEach((rid) => {
            if (seen.has(rid)) return; seen.add(rid);
            const res = OL.getResourceById ? OL.getResourceById(rid) : null;
            const body = res ? stepsHtml(client, res) : '';
            if (!body) return;
            parts.push(`<div class="${parts.length ? 'pg' : ''}">${head('Step View')}<h2>${esc(res.name || 'Resource')}${res.appName ? ` <span style="color:#777;font-size:13px;">${esc(res.appName)}</span>` : ''}</h2>${body}</div>`);
        }));
    }

    if (d.include.testing) {
        const runs = items.flatMap((i) => runsForItem(client, i.id, sheet.id));
        if (runs.length) {
            let n = 0;
            parts.push(`<div class="${parts.length ? 'pg' : ''}">${head('Testing Checklist')}
                <p>Run each scenario, then confirm the result. Mark the Result column Pass or Fail and note anything unexpected.</p>
                ${runs.map((r) => `<h2>${esc(r.title || r.resourceName || 'Checks')}</h2>
                <table><tr><th style="width:34px;">#</th><th>Scenario</th><th>How to test</th><th>Expected result</th><th style="width:70px;">Result</th></tr>
                ${(r.steps || []).map((s) => `<tr><td style="text-align:center;">${++n}</td><td>${esc(s.title)}</td><td>${esc(s.how || '')}</td><td>${esc(s.expected || '')}</td><td></td></tr>`).join('')}</table>`).join('')}</div>`);
        }
    }

    if (d.include.errors) {
        const allowed = new Set(intelForRound(client, items).map((r) => r.id));
        const fromIntel = (OL.intelState?.rows || []).filter((r) => d.intelIds.includes(r.id) && allowed.has(r.id)).map((r) => ({ message: r.title, cause: r.details || '', fix: r.how_to_avoid || '' }));
        const rows = [...fromIntel, ...d.errors];
        if (rows.length) parts.push(`<div class="${parts.length ? 'pg' : ''}">${head('Troubleshooting')}<h2>Common errors and how to fix them</h2>
            <table><tr><th>Message you may receive</th><th>Likely cause</th><th>Fix</th></tr>
            ${rows.map((e) => `<tr><td>${esc(e.message)}</td><td>${esc(e.cause)}</td><td style="white-space:pre-wrap;">${esc(e.fix)}</td></tr>`).join('')}</table></div>`);
    }

    if (d.include.extra) {
        d.sections.filter((s) => s.title || s.body).forEach((s) => {
            const lines = String(s.body || '').split('\n');
            const html = lines.map((l) => (/^\s*[-*]\s+/.test(l) ? `<li>${esc(l.replace(/^\s*[-*]\s+/, ''))}</li>` : (l.trim() ? `</ul><p>${esc(l)}</p><ul>` : ''))).join('');
            parts.push(`<div class="${parts.length ? 'pg' : ''}">${head(s.title || 'Notes')}<ul>${html}</ul></div>`.replace(/<ul><\/ul>/g, '').replace(/<ul>(<\/ul>)+/g, ''));
        });
    }
    if (!parts.length) throw new Error('Nothing is ticked, so there is nothing to put in the document.');
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(`${name} - Debrief - Round ${round}`)}</title><style>${PRINT_CSS}</style></head><body>${parts.join('')}<div class="foot">${esc(name)} · Debrief · Round ${Number(round)} · Sphynx Automation</div></body></html>`;
}

OL.printDebrief = async function () {
    await OL.saveDebrief();
    const d = OL._debrief, client = state.clients[d.clientId];
    const html = buildDebriefHtml(client, d.round, d, d.notes);
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed; right:0; bottom:0; width:0; height:0; border:0;';
    document.body.appendChild(frame);
    const doc = frame.contentWindow.document;
    doc.open(); doc.write(html); doc.close();
    setTimeout(() => { try { frame.contentWindow.focus(); frame.contentWindow.print(); } finally { setTimeout(() => frame.remove(), 60000); } }, 400);
};
