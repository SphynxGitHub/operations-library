//======================= FEATURES / CLIENT HOME (the project dashboard) =======================//
// Every client login lands here. Top: the Maintenance & Hours card (maintenance clients only). Below it: the sections
// "Your open tasks", "Open requests", "Open scoping sheets" and "Favorite resources", either as square tiles that open
// below (like the global dashboard) or always open, stacked or side by side.
//
// Each person's own choices (which sections, their order, tiles or always open, stacked or side by side, which tile starts
// open) are saved per login in client_home_prefs (see supabase/migrations/2026_12a_client_home_prefs.sql). A save that fails
// is shown on screen and thrown; nothing is reported as saved unless the database accepted it.

import { state, esc, db, getActiveClient } from '../core/data.js';
import { taskAssignees } from '../core/task-assignees.js';
import { isTaskClosed } from '../core/work-status.js';
import { roundStatusOf } from '../core/requests.js';
import { analysesFor, analysisStatus, isAnalysisOpen } from '../core/analysis-status.js';

window.OL = window.OL || {};
const OL = window.OL;

const SECTIONS = [
    { key: 'tasks', label: 'Your open tasks', icon: 'clipboard-list', module: 'checklist', href: '#/client-tasks', always: true },
    { key: 'requests', label: 'Open requests', icon: 'inbox', module: 'client-requests', href: '#/client-requests', always: false },
    { key: 'scoping', label: 'Open scoping sheets', icon: 'ruler', module: 'scoping', href: '#/scoping-sheet', always: false },
    { key: 'analyses', label: 'Open analyses', icon: 'bar-chart-2', module: 'analysis', href: '#/analyze', always: false },
    { key: 'errors', label: 'Open errors', icon: 'alert-triangle', module: 'errors', href: '#/client-errors', always: false },
    { key: 'favs', label: 'Favorite resources', icon: 'star', module: 'resources', href: '#/resources', always: true },
    { key: 'guides', label: 'Favorite how-to guides', icon: 'book-open', module: 'how-to', href: '#/how-to', always: true },
];
// Count tiles that jump to a tab. They sit above the sections and follow the sidebar: a tab that is switched off has no counter.
const COUNTERS = [
    { key: 'c-apps', label: 'Apps', icon: 'layout-grid', module: 'apps', href: '#/applications' },
    { key: 'c-functions', label: 'Functions', icon: 'wrench', module: 'functions', href: '#/functions' },
    { key: 'c-resources', label: 'Resources', icon: 'database', module: 'resources', href: '#/resources' },
    { key: 'c-analyses', label: 'Analyses', icon: 'trending-up', module: 'analysis', href: '#/analyze' },
    { key: 'c-guides', label: 'Guides', icon: 'book-open', module: 'how-to', href: '#/how-to' },
    { key: 'c-team', label: 'Team members', icon: 'users', module: 'team', href: '#/team' },
];
const SKEYS = SECTIONS.map((x) => x.key);
const CKEYS = COUNTERS.map((x) => x.key);
const KEYS = [...SKEYS, ...CKEYS];
// Everything starts open and always open until a person changes it.
const DEFAULTS = { hidden: [], order: SKEYS.slice(), corder: CKEYS.slice(), start: SKEYS.slice(), display: 'open', layout: 'stacked', favGroup: 'type' };

// What is on screen right now. open === undefined means "not chosen yet this visit": the sections saved as starting open are open.
const ui = { clientId: '', prefs: null, loading: false, loadError: '', saveError: '', open: undefined, panel: false };

function normalize(raw) {
    const p = raw && typeof raw === 'object' ? raw : {};
    const fix = (list, all) => { const out = (Array.isArray(list) ? list : []).filter((k) => all.includes(k)); all.forEach((k) => { if (!out.includes(k)) out.push(k); }); return out; };
    return {
        hidden: (Array.isArray(p.hidden) ? p.hidden : []).filter((k) => KEYS.includes(k)),
        order: fix(p.order, SKEYS),
        corder: fix(p.corder, CKEYS),
        start: Array.isArray(p.start) ? p.start.filter((k) => SKEYS.includes(k))   // which sections start open
            : SKEYS.includes(p.start) ? [p.start]                                   // an older single choice
            : p.start === '' ? [] : SKEYS.slice(),
        display: p.display === 'tiles' ? 'tiles' : 'open',
        layout: p.layout === 'side' ? 'side' : 'stacked',
        favGroup: ['type', 'app', 'none'].includes(p.favGroup) ? p.favGroup : 'type',   // how Favorite resources are grouped
    };
}

async function userId() {
    const { data, error } = await db.auth.getSession();
    if (error) throw error;
    const id = data?.session?.user?.id;
    if (!id) throw new Error('You are not signed in');
    return id;
}

async function loadPrefs(clientId) {
    ui.loading = true; ui.clientId = clientId;
    try {
        const uid = await userId();
        const { data, error } = await db.from('client_home_prefs').select('prefs').eq('client_id', clientId).eq('user_id', uid).maybeSingle();
        if (error) throw error;
        ui.prefs = normalize(data?.prefs);
        ui.loadError = '';
    } catch (e) {
        console.error('Dashboard layout could not be loaded:', e);
        ui.prefs = normalize(null);
        ui.loadError = e.message || String(e);
    } finally {
        ui.loading = false;
    }
    repaint();
}

// Save the whole layout. On failure the screen keeps the last saved layout, says why, and the error is thrown.
async function savePrefs(next) {
    const clientId = ui.clientId;
    try {
        const uid = await userId();
        const { error } = await db.from('client_home_prefs').upsert({ user_id: uid, client_id: clientId, prefs: next }, { onConflict: 'user_id,client_id' });
        if (error) throw error;
        ui.prefs = next; ui.saveError = '';
    } catch (e) {
        console.error('Dashboard layout was not saved:', e);
        ui.saveError = `Could not save your layout: ${e.message || e}`;
        repaint();
        throw e;
    }
    repaint();
}

const onThisPage = () => String(window.location.hash || '').includes('client-home');
function repaint() { if (onThisPage()) renderClientHome(); }

// ---------------- what each section lists ----------------
const today = () => (OL.localDateStr ? OL.localDateStr() : new Date().toISOString().slice(0, 10));
const niceDay = (iso) => { const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`); return isNaN(d) ? String(iso) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };

function myOpenTasks(client) {
    const closed = (OL.getSystemStatuses ? OL.getSystemStatuses() : []).filter((x) => x.isClosed).map((x) => x.name);
    const me = String(state.currentUser?.name || '').trim();
    return (client.projectData?.clientTasks || []).filter((t) => {
        if (!t || isTaskClosed(t, closed)) return false;
        const names = taskAssignees(t);
        return (me && names.includes(me)) || names.some((n) => /^client/i.test(String(n).trim()));
    }).sort((a, b) => (a.dueDate ? 0 : 1) - (b.dueDate ? 0 : 1) || String(a.dueDate || '').localeCompare(String(b.dueDate || '')));
}

function openScopingRounds(client) {
    const out = [];
    (client.projectData?.scopingSheets || []).forEach((sheet) => {
        if (!sheet || sheet.kind === 'maintenance' || sheet.id === 'maintenance') return;
        const rounds = new Map();
        (sheet.lineItems || []).forEach((i) => { const r = String(i.round || 1); rounds.set(r, (rounds.get(r) || 0) + 1); });
        rounds.forEach((count, round) => {
            const rs = roundStatusOf(sheet, round);
            if (rs === 'Drafting' || rs === 'Sent') out.push({ name: sheet.name || sheet.title || 'Scoping sheet', round, count, status: rs });
        });
    });
    return out;
}

function favoriteResources() {
    const ids = typeof OL.resFavSet === 'function' ? OL.resFavSet(true) : new Set();
    const all = (OL.getCurrentProjectData && OL.getCurrentProjectData() || {}).resources || [];
    return all.filter((r) => r && ids.has(String(r.id)) && !r.isArchived).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
}

const rowShell = (inner, click) => `<div ${click ? `onclick="${click}" style="cursor:pointer;` : 'style="'}display:flex;align-items:center;gap:10px;padding:9px 0;border-top:1px solid var(--line);">${inner}</div>`;
const pill = (text, color) => `<span class="pill tiny" style="background:${color}22;color:${color};border:1px solid ${color}55;white-space:nowrap;">${esc(text)}</span>`;
const nameBlock = (name, sub) => `<div style="flex:1;min-width:0;"><div style="font-size:13px;overflow-wrap:anywhere;">${esc(name)}</div>${sub ? `<div class="tiny muted">${esc(sub)}</div>` : ''}</div>`;
const none = (text) => `<div class="tiny muted" style="padding:6px 0;">${esc(text)}</div>`;

// Open errors live in the database, not the project data, so they are read separately (newest first) the first time and
// again once the copy is a minute old.
const errs = { clientId: '', loading: false, loaded: false, stamp: 0, count: 0, rows: [], error: '' };
function loadErrors(clientId) {
    if (errs.loading) return;
    errs.loading = true; errs.clientId = clientId;
    db.from('error_log').select('id,title,message,service,resource_name,occurred_at,status', { count: 'exact' })
        .eq('client_id', clientId).or('status.is.null,status.neq.resolved').order('occurred_at', { ascending: false }).limit(8)
        .then(({ data, count, error }) => {
            if (error) throw error;
            errs.rows = data || []; errs.count = count == null ? errs.rows.length : count; errs.error = '';
        })
        .catch((e) => { console.error('Open errors could not be loaded:', e); errs.error = e.message || String(e); errs.rows = []; errs.count = 0; })
        .finally(() => { errs.loading = false; errs.loaded = true; errs.stamp = Date.now(); repaint(); });
}

const counterCount = (key, client) => {
    const pd = client.projectData || {};
    if (key === 'c-apps') return (pd.localApps || []).length;
    if (key === 'c-functions') return (pd.localFunctions || []).length + (state.master.functions || []).filter((f) => (client.sharedMasterIds || []).includes(f.id)).length;
    if (key === 'c-resources') return (pd.localResources || []).filter((r) => r && !r.isArchived).length;
    if (key === 'c-analyses') return analysesFor(client, state.master.analyses).length;
    if (key === 'c-guides') return typeof OL.guidesForClient === 'function' ? OL.guidesForClient(client).length : 0;
    if (key === 'c-team') return (pd.teamMembers || []).filter((m) => m && !m.offboarded).length;
    throw new Error(`Unknown dashboard counter: ${key}`);
};

function sectionData(key, client) {
    if (key === 'tasks') {
        const list = myOpenTasks(client), t = today();
        return { count: list.length, rows: list.slice(0, 8).map((x) => rowShell(
            `<span style="width:14px;height:14px;border:1.5px solid var(--text-muted);border-radius:4px;flex-shrink:0;"></span>${nameBlock(x.title || x.name || 'Untitled task', x.resourceName || x.category || '')}${x.dueDate ? pill(x.dueDate < t ? `Overdue ${niceDay(x.dueDate)}` : `Due ${niceDay(x.dueDate)}`, x.dueDate < t ? '#ef4444' : '#38bdf8') : ''}`)).join('') || none('Nothing is waiting on you.'), more: Math.max(0, list.length - 8) };
    }
    if (key === 'requests') {
        const list = typeof OL.clientOpenRequests === 'function' ? OL.clientOpenRequests(client) : [];
        return { count: list.length, rows: list.slice(0, 8).map((x) => rowShell(`${nameBlock(x.name || x.title || 'Request', x.requestType || '')}${x.status ? pill(x.status, '#94a3b8') : ''}`)).join('') || none('No open requests.'), more: Math.max(0, list.length - 8) };
    }
    if (key === 'scoping') {
        const list = openScopingRounds(client);
        return { count: list.length, rows: list.map((x) => rowShell(`${nameBlock(`${x.name} - Round ${x.round}`, `${x.count} item${x.count === 1 ? '' : 's'}`)}${pill(x.status || 'Drafting', '#fbbf24')}`)).join('') || none('No scoping sheets are open.'), more: 0 };
    }
    if (key === 'analyses') {
        const list = analysesFor(client, state.master.analyses).filter((a) => isAnalysisOpen(client, a.id));
        return { count: list.length, rows: list.map((a) => rowShell(`${nameBlock(a.name || 'Untitled analysis', `${(a.features || []).length} features`)}${pill(analysisStatus(client, a.id), analysisStatus(client, a.id) === 'Sent' ? '#38bdf8' : '#fbbf24')}`, `window.location.hash='#/analyze'`)).join('') || none('No analyses are waiting on a decision.'), more: 0 };
    }
    if (key === 'errors') {
        if (errs.clientId !== client.id) { errs.clientId = client.id; errs.loaded = false; errs.rows = []; errs.count = 0; errs.error = ''; }
        if (!errs.loading && (!errs.loaded || Date.now() - errs.stamp > 60000)) loadErrors(client.id);
        if (errs.error) return { count: 0, force: true, rows: `<div class="tiny" style="color:#ef4444;padding:6px 0;">Could not load open errors: ${esc(errs.error)}</div>`, more: 0 };
        return { count: errs.count, rows: errs.rows.map((e) => rowShell(`${nameBlock(e.title || String(e.message || 'Untitled error').slice(0, 120), [e.service, e.resource_name, e.occurred_at ? niceDay(e.occurred_at) : ''].filter(Boolean).join(' - '))}${pill('Open', '#ef4444')}`)).join('') || none(errs.loaded ? 'No open errors.' : 'Loading...'), more: Math.max(0, errs.count - errs.rows.length) };
    }
    if (key === 'guides') {
        const favs = typeof OL.guideFavSet === 'function' ? OL.guideFavSet(true) : new Set();
        const list = (typeof OL.guidesForClient === 'function' ? OL.guidesForClient(client) : []).filter((g) => favs.has(String(g.id))).sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
        return { count: list.length, rows: list.slice(0, 8).map((g) => rowShell(
            `<i data-lucide="star" style="width:13px;height:13px;color:#fbbf24;flex-shrink:0;"></i>${nameBlock(g.name || 'Untitled guide', g.category || '')}`, `window.location.hash='#/how-to'; setTimeout(() => OL.openGuideEditor('${esc(String(g.id))}'), 150)`)).join('') || none('No favorite guides yet. Star a guide in the How-To Library and it shows up here.'), more: Math.max(0, list.length - 8) };
    }
    const list = favoriteResources();
    // grouped the way this person chose (type by default), every favorite shown
    const mode = ui.prefs?.favGroup || 'type';
    const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
    const row = (r) => rowShell(
        `<i data-lucide="star" style="width:13px;height:13px;color:#fbbf24;flex-shrink:0;"></i>${nameBlock(r.name || 'Untitled', mode === 'type' ? (r.appName || '') : mode === 'app' ? (r.type || '') : [r.appName, r.type].filter(Boolean).join(' - '))}<span onclick="event.stopPropagation()" style="flex-shrink:0;margin-left:auto;display:inline-flex;">${OL.resNewTabButtonHtml ? OL.resNewTabButtonHtml(r, 14) : ''}</span>`, `OL.openResourceModal('${esc(String(r.id))}')`);
    let groupsHtml;
    if (mode === 'none') {
        groupsHtml = list.slice().sort(byName).map(row).join('');
    } else {
        const groups = new Map();
        list.forEach((r) => { const k = mode === 'app' ? (r.appName || 'No app') : (r.type || 'Other'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); });
        groupsHtml = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, items]) => `
        <div style="margin-top:10px;">
            <div style="display:flex;align-items:center;gap:6px;padding-bottom:2px;"><i data-lucide="${esc(mode === 'app' ? 'plug-2' : OL.getRegistryIcon(label))}" style="width:13px;height:13px;color:var(--accent);"></i><span class="tiny bold uppercase muted" style="letter-spacing:.04em;">${esc(label)}</span><span class="pill tiny soft">${items.length}</span></div>
            ${items.sort(byName).map(row).join('')}
        </div>`).join('');
    }
    return { count: list.length, rows: groupsHtml|| none('No favorites yet. Star a resource in the library and it shows up here.'), more: 0 };
}

function sectionCard(def, data) {
    return `<div class="card" style="padding:16px;min-width:0;">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap;">
            <i data-lucide="${def.icon}" style="width:15px;height:15px;color:var(--accent);"></i><b style="font-size:14px;">${esc(def.label)}</b><span class="pill tiny soft">${data.count}</span>${def.key === 'favs' ? `
            <select class="modal-input tiny" title="Group favorites by" style="width:auto;height:24px;padding:0 6px;font-size:11px;" onchange="OL.homeSet('favGroup', this.value)">
                ${[['type', 'Group by type'], ['app', 'Group by app'], ['none', 'No grouping']].map(([v, l]) => `<option value="${v}" ${(ui.prefs?.favGroup || 'type') === v ? 'selected' : ''}>${l}</option>`).join('')}
            </select>` : ''}
            <a href="${def.href}" style="margin-left:auto;font-size:12px;">View all</a></div>
        ${data.rows}${data.more ? `<div class="tiny muted" style="padding-top:8px;border-top:1px solid var(--line);">and ${data.more} more</div>` : ''}</div>`;
}

function tile(def, data, open) {
    const hot = data.count > 0 && def.key !== 'favs';
    return `<button type="button" onclick="OL.homeTile('${def.key}')" title="${esc(def.label)}" aria-expanded="${open}"
        style="width:128px;height:112px;flex:none;padding:10px 10px 8px;border-radius:12px;cursor:pointer;text-align:left;display:flex;flex-direction:column;justify-content:space-between;background:var(--panel);color:inherit;font:inherit;border:1px solid ${open ? 'var(--accent)' : 'var(--line)'};${open ? 'box-shadow:0 0 0 1px var(--accent);' : ''}">
        <span style="display:flex;align-items:center;justify-content:space-between;"><i data-lucide="${def.icon}" style="width:16px;height:16px;color:var(--accent);"></i><i data-lucide="${open ? 'chevron-up' : 'chevron-down'}" style="width:13px;height:13px;opacity:.6;"></i></span>
        <span style="font-size:30px;font-weight:700;line-height:1;color:${hot ? '#f5b942' : 'inherit'};">${data.count}</span>
        <span style="font-size:11px;line-height:1.2;opacity:.8;">${esc(def.label)}</span></button>`;
}

// A count that jumps to its tab: no chevron and an arrow-out icon, so it does not read as a section that opens in place.
function counterTile(def, n) {
    return `<a href="${def.href}" title="Go to ${esc(def.label)}" style="width:128px;height:84px;flex:none;padding:10px 10px 8px;border-radius:12px;display:flex;flex-direction:column;justify-content:space-between;background:var(--panel);color:inherit;text-decoration:none;border:1px solid var(--line);box-sizing:border-box;">
        <span style="display:flex;align-items:center;justify-content:space-between;"><i data-lucide="${def.icon}" style="width:16px;height:16px;color:var(--accent);"></i><i data-lucide="arrow-up-right" style="width:13px;height:13px;opacity:.6;"></i></span>
        <span style="font-size:24px;font-weight:700;line-height:1;">${n}</span>
        <span style="font-size:11px;line-height:1.2;opacity:.8;">${esc(def.label)}</span></a>`;
}

// ---------------- the Customize panel ----------------
function panelHtml(prefs, defs, cdefs) {
    const orderOf = (k) => prefs.order.indexOf(k);
    const sorted = defs.slice().sort((a, b) => orderOf(a.key) - orderOf(b.key));
    const csorted = cdefs.slice().sort((a, b) => prefs.corder.indexOf(a.key) - prefs.corder.indexOf(b.key));
    const always = prefs.display === 'open';
    const btn = 'class="btn tiny soft" style="padding:2px 8px;"';
    const rows = sorted.map((d, i) => `<div style="display:flex;align-items:center;gap:12px;padding:9px 0;border-top:1px solid var(--line);flex-wrap:wrap;">
            <label style="display:flex;align-items:center;gap:10px;flex:1;min-width:180px;font-size:13px;cursor:pointer;"><input type="checkbox" ${prefs.hidden.includes(d.key) ? '' : 'checked'} onchange="OL.homeToggle('${d.key}')"> ${esc(d.label)}${d.always ? '' : ' <span class="tiny muted">(only when something is open)</span>'}</label>
            <label class="tiny muted" style="display:flex;align-items:center;gap:6px;${always ? 'opacity:.4;' : 'cursor:pointer;'}" title="${always ? 'Everything is open when sections are always open' : ''}"><input type="checkbox" ${prefs.start.includes(d.key) ? 'checked' : ''} ${always ? 'disabled' : ''} onchange="OL.homeStart('${d.key}')"> Starts open</label>
            <span style="display:flex;gap:4px;"><button type="button" ${btn} aria-label="Move ${esc(d.label)} up" ${i === 0 ? 'disabled' : ''} onclick="OL.homeMove('${d.key}', -1)"><i data-lucide="arrow-up" style="width:12px;height:12px;"></i></button>
            <button type="button" ${btn} aria-label="Move ${esc(d.label)} down" ${i === sorted.length - 1 ? 'disabled' : ''} onclick="OL.homeMove('${d.key}', 1)"><i data-lucide="arrow-down" style="width:12px;height:12px;"></i></button></span></div>`).join('');
    return `<div class="card" style="padding:16px;border:1px solid var(--accent);">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;flex-wrap:wrap;"><b style="font-size:14px;">Customize your dashboard</b><span class="tiny muted">Only you see these choices, on any device you sign in from.</span></div>
        <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:10px;">
            <label class="tiny" style="display:flex;flex-direction:column;gap:4px;">Show sections as
                <select class="modal-input tiny" style="width:220px;" onchange="OL.homeSet('display', this.value)">
                    <option value="tiles" ${always ? '' : 'selected'}>Square tiles that open below</option><option value="open" ${always ? 'selected' : ''}>Always open</option></select></label>
            <label class="tiny" style="display:flex;flex-direction:column;gap:4px;">Layout when open
                <select class="modal-input tiny" style="width:220px;" onchange="OL.homeSet('layout', this.value)">
                    <option value="stacked" ${prefs.layout === 'side' ? '' : 'selected'}>Stacked</option><option value="side" ${prefs.layout === 'side' ? 'selected' : ''}>Side by side</option></select></label></div>
        ${rows}
        <div class="tiny bold uppercase muted" style="padding:12px 0 2px;border-top:1px solid var(--line);">Count tiles (jump to a tab)</div>
        ${csorted.map((c, i) => `<div style="display:flex;align-items:center;gap:12px;padding:7px 0;border-top:1px solid var(--line);">
            <label style="display:flex;align-items:center;gap:10px;flex:1;font-size:13px;cursor:pointer;"><input type="checkbox" ${prefs.hidden.includes(c.key) ? '' : 'checked'} onchange="OL.homeToggle('${c.key}')"> ${esc(c.label)}</label>
            <span style="display:flex;gap:4px;"><button type="button" ${btn} aria-label="Move ${esc(c.label)} up" ${i === 0 ? 'disabled' : ''} onclick="OL.homeMove('${c.key}', -1)"><i data-lucide="arrow-up" style="width:12px;height:12px;"></i></button>
            <button type="button" ${btn} aria-label="Move ${esc(c.label)} down" ${i === csorted.length - 1 ? 'disabled' : ''} onclick="OL.homeMove('${c.key}', 1)"><i data-lucide="arrow-down" style="width:12px;height:12px;"></i></button></span></div>`).join('')}
        <div style="display:flex;align-items:center;gap:10px;padding-top:12px;border-top:1px solid var(--line);flex-wrap:wrap;">
            <button type="button" class="btn tiny soft" onclick="OL.homeReset()">Reset to default</button>
            ${ui.saveError ? `<span class="tiny" style="color:#ef4444;">${esc(ui.saveError)}</span>` : ''}
            ${ui.loadError ? `<span class="tiny" style="color:#f59e0b;">Your saved layout could not be loaded (${esc(ui.loadError)}). Showing the default.</span>` : ''}
            <button type="button" class="btn tiny primary" style="margin-left:auto;" onclick="OL.homeCustomize()">Done</button></div></div>`;
}

// The sections open under the tiles: what the person clicked this visit, otherwise the ones saved as starting open.
function openSet(shown, prefs) {
    const keys = ui.open === undefined ? prefs.start : [...ui.open];
    return new Set(keys.filter((k) => shown.some((d) => d.key === k)));
}

// ---------------- the page ----------------
export function renderClientHome() {
    const main = document.getElementById('mainContent');
    const client = getActiveClient();
    if (!main || !client) return;
    if (ui.clientId !== client.id) { ui.prefs = null; ui.open = undefined; ui.panel = false; ui.saveError = ''; ui.loadError = ''; ui.clientId = client.id; ui.loading = false; }
    if (!ui.prefs && !ui.loading) loadPrefs(client.id);

    const header = `<div class="section-header"><div><h2><i data-lucide="layout-dashboard" style="width:24px;height:24px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Dashboard</h2>
        <div class="small muted">${esc(client.meta?.name || '')}</div></div></div>`;
    if (!ui.prefs) { main.innerHTML = `${header}<div class="tiny muted">Loading...</div>`; if (window.lucide) window.lucide.createIcons(); return; }

    const prefs = ui.prefs;
    // sections this project has switched on; requests and scoping only when something is open
    const defs = SECTIONS.filter((d) => OL.isClientModuleOn(client, d.module) && (typeof OL.maintenanceTabAllowed !== 'function' || OL.maintenanceTabAllowed(client, d.module))).sort((a, b) => prefs.order.indexOf(a.key) - prefs.order.indexOf(b.key));
    const data = {}; defs.forEach((d) => { data[d.key] = sectionData(d.key, client); });
    const shown = defs.filter((d) => !prefs.hidden.includes(d.key) && (d.always || data[d.key].count > 0 || data[d.key].force));
    const cdefs = COUNTERS.filter((c) => OL.isClientModuleOn(client, c.module));
    const cshown = cdefs.filter((c) => !prefs.hidden.includes(c.key)).sort((a, b) => prefs.corder.indexOf(a.key) - prefs.corder.indexOf(b.key));

    const maint = typeof OL.maintenanceSummaryHtml === 'function' ? OL.maintenanceSummaryHtml(client, repaint) : null;
    const custom = `<button type="button" class="btn tiny soft" style="margin-left:auto;display:inline-flex;align-items:center;gap:6px;" onclick="OL.homeCustomize()"><i data-lucide="layout-grid" style="width:12px;height:12px;"></i>Customize</button>`;

    const wrap = prefs.layout === 'side' ? 'display:grid;grid-template-columns:repeat(auto-fit,minmax(380px,1fr));gap:16px;align-items:start;' : 'display:flex;flex-direction:column;gap:16px;';
    let body = '';
    if (prefs.display === 'open') {
        body = shown.length ? `<div style="${wrap}">${shown.map((d) => sectionCard(d, data[d.key])).join('')}</div>` : '<div class="tiny muted">Nothing to show. Use Customize to bring a section back.</div>';
    } else {
        const openKeys = openSet(shown, prefs);
        const opened = shown.filter((d) => openKeys.has(d.key));
        body = `<div style="display:flex;flex-wrap:wrap;gap:10px;">${shown.map((d) => tile(d, data[d.key], openKeys.has(d.key))).join('')}</div>
            ${opened.length ? `<div style="${wrap}">${opened.map((d) => sectionCard(d, data[d.key])).join('')}</div>` : ''}`;
    }

    main.innerHTML = `${header}
        <div style="display:flex;flex-direction:column;gap:16px;">
            ${maint || ''}
            ${cshown.length ? `<div style="display:flex;flex-wrap:wrap;gap:10px;">${cshown.map((c) => counterTile(c, counterCount(c.key, client))).join('')}</div>` : ''}
            <div style="display:flex;align-items:center;gap:8px;"><b style="font-size:14px;">Your project</b>${prefs.display === 'open' ? '' : '<span class="tiny muted">Click a square to open it.</span>'}${custom}</div>
            ${ui.panel ? panelHtml(prefs, defs, cdefs) : ''}
            ${body}
        </div>`;
    if (window.lucide) window.lucide.createIcons();
}

// ---------------- handlers ----------------
const need = () => { if (!ui.prefs) throw new Error('Your dashboard layout has not loaded yet'); return ui.prefs; };
export function homeTile(key) {
    const client = getActiveClient();
    const shown = projectSections(client).filter((d) => !need().hidden.includes(d.key));
    const now = openSet(shown, need());
    if (now.has(key)) now.delete(key); else now.add(key);
    ui.open = now;
    repaint();
}
export function homeCustomize() { ui.panel = !ui.panel; ui.saveError = ''; repaint(); }
export async function homeSet(field, value) {
    const p = need();
    if (!['display', 'layout', 'favGroup'].includes(field)) throw new Error(`Unknown dashboard setting: ${field}`);
    await savePrefs(normalize({ ...p, [field]: value }));
    if (field !== 'favGroup') ui.open = undefined;   // grouping the favorites should not collapse the other sections
}
export async function homeToggle(key) {
    const p = need();
    if (!KEYS.includes(key)) throw new Error(`Unknown dashboard section: ${key}`);
    const hidden = p.hidden.includes(key) ? p.hidden.filter((k) => k !== key) : [...p.hidden, key];
    await savePrefs(normalize({ ...p, hidden }));
}
export async function homeStart(key) {
    const p = need();
    if (!SKEYS.includes(key)) throw new Error(`Unknown dashboard section: ${key}`);
    const start = p.start.includes(key) ? p.start.filter((k) => k !== key) : [...p.start, key];
    await savePrefs(normalize({ ...p, start, hidden: start.includes(key) ? p.hidden.filter((k) => k !== key) : p.hidden }));
    ui.open = undefined;
    repaint();
}
// The sections this project has switched on (the rows in Customize), and the count tiles it has.
const projectSections = (client) => SECTIONS.filter((d) => OL.isClientModuleOn(client, d.module) && (typeof OL.maintenanceTabAllowed !== 'function' || OL.maintenanceTabAllowed(client, d.module)));
const projectCounters = (client) => COUNTERS.filter((c) => OL.isClientModuleOn(client, c.module));
export async function homeMove(key, dir) {
    const p = need();
    const client = getActiveClient();
    const isCounter = CKEYS.includes(key);
    if (!isCounter && !SKEYS.includes(key)) throw new Error(`Unknown dashboard item: ${key}`);
    const field = isCounter ? 'corder' : 'order';
    const seen = new Set((isCounter ? projectCounters(client) : projectSections(client)).map((d) => d.key));
    const keys = p[field].filter((k) => seen.has(k));   // the rows the person sees
    const i = keys.indexOf(key), j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= keys.length) return;
    const order = p[field].slice();
    const a = order.indexOf(keys[i]), b = order.indexOf(keys[j]);
    [order[a], order[b]] = [order[b], order[a]];
    await savePrefs(normalize({ ...p, [field]: order }));
}
export async function homeReset() {
    need();
    await savePrefs(normalize(null));
    ui.open = undefined;
    repaint();
}

Object.assign(OL, { renderClientHome, homeTile, homeCustomize, homeSet, homeToggle, homeStart, homeMove, homeReset });
