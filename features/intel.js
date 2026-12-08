//======================= FEATURES / INTEL LIBRARY =======================//
// What Sphynx has learned about apps, common requests and common errors. When a prospect comes in with specific applications,
// the Prospect Report turns their apps into recommendations and a list of "gotchas" to avoid.
//
// One entry shape (table intel_entries, migration 2026_11i), made from several places and shown in several places:
//   - the Intel Library page (Vault)                -> add, edit, search, filter, Prospect Report
//   - an app's page (Master Apps)                   -> that app's intel, with an Add button
//   - an error in Error Tracking                    -> "Save as intel", prefilled from the error
// Every failed database call is shown to the person; nothing reports success it did not get.

import { db, state, esc, updateAndSync } from '../core/data.js';
import { runAi } from '../core/ai-client.js';

const KINDS = [
    { key: 'gotcha',         label: 'Gotcha',         icon: 'alert-triangle', color: '#f59e0b' },
    { key: 'recommendation', label: 'Recommendation', icon: 'badge-check',    color: '#22c55e' },
    { key: 'common_request', label: 'Common request', icon: 'message-square', color: '#38bdf8' },
    { key: 'common_error',   label: 'Common error',   icon: 'bug',            color: '#ef4444' },
    { key: 'note',           label: 'Note',           icon: 'sticky-note',    color: '#94a3b8' },
];
// Gotchas and common errors are the app's Limitations tab; the Details tab lists the rest.
const LIMIT_KINDS = ['gotcha', 'common_error'];
const kindOf = (k) => KINDS.find((x) => x.key === k) || KINDS[KINDS.length - 1];
const ic = (name, size = 12) => `<i data-lucide="${name}" style="width:${size}px;height:${size}px;vertical-align:-2px;"></i>`;

OL.intelState = { rows: [], loaded: false, error: '', kind: '', app: '', q: '', returnTo: null };

const masterApps = () => (state.master?.apps || []).filter((a) => a && a.name).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
const entryApps = (r) => (Array.isArray(r.apps) ? r.apps : []);
const appKey = (a) => (a.id ? `id:${a.id}` : `name:${String(a.name || '').trim().toLowerCase()}`);
const entryHasApp = (r, app) => entryApps(r).some((a) => (app.id && String(a.id) === String(app.id)) || String(a.name || '').trim().toLowerCase() === String(app.name || '').trim().toLowerCase());
const whoAmI = () => (typeof OL.getCurrentUserName === 'function' ? OL.getCurrentUserName() : '') || state.currentUser?.name || 'Sphynx Team';
const canUseIntel = () => !window.IS_GUEST && (state.adminMode === true || state.teamMemberMode === true);

OL.loadIntel = async function() {
    const { data, error } = await db.from('intel_entries').select('*').order('created_at', { ascending: false }).limit(5000);
    if (error) {
        OL.intelState.error = `Could not load the Intel Library (${error.message}). If this is the first time, run migration 2026_11i_intel_entries.sql in Supabase.`;
        OL.intelState.rows = [];
        OL.intelState.loaded = true;
        throw new Error(OL.intelState.error);
    }
    OL.intelState.error = '';
    OL.intelState.rows = data || [];
    OL.intelState.loaded = true;
    return OL.intelState.rows;
};

// ---------- library page ----------
OL.renderIntelLibrary = async function() {
    const main = document.getElementById('mainContent');
    if (!main) return;
    main.style.cssText = '';
    document.body.classList.remove('is-visualizer');
    if (!OL.intelState.loaded) {
        main.innerHTML = `<div class="section-header"><h2 style="margin:0;">Intel Library</h2></div><div class="muted" style="padding:20px;">Loading...</div>`;
        try { await OL.loadIntel(); } catch (e) { console.error(e); }
    }
    try { if (OL.loadContentIdeas && !OL.contentState.loaded) await OL.loadContentIdeas(); } catch (e) { console.error(e); }
    OL._paintIntelLibrary();
};

OL._paintIntelLibrary = function() {
    const main = document.getElementById('mainContent');
    if (!main) return;
    const st = OL.intelState;
    const q = st.q.trim().toLowerCase();
    const rows = st.rows.filter((r) => {
        if (st.kind && r.kind !== st.kind) return false;
        if (st.app && !entryApps(r).some((a) => appKey(a) === st.app)) return false;
        if (q && ![r.title, r.details, r.how_to_avoid, ...entryApps(r).map((a) => a.name)].some((t) => String(t || '').toLowerCase().includes(q))) return false;
        return true;
    });
    const appOptions = new Map();
    st.rows.forEach((r) => entryApps(r).forEach((a) => { if (a.name) appOptions.set(appKey(a), a.name); }));
    const sortedApps = [...appOptions.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    const counts = Object.fromEntries(KINDS.map((k) => [k.key, st.rows.filter((r) => r.kind === k.key).length]));

    main.innerHTML = `
        <div class="section-header" style="display:flex; align-items:center; gap:12px;">
            ${ic('lightbulb', 24)}
            <div style="flex:1;">
                <h2 style="margin:0;">Intel Library</h2>
                <div class="small muted subheader">Gotchas, recommendations, common requests and common errors by app. ${st.rows.length} entr${st.rows.length === 1 ? 'y' : 'ies'}.</div>
            </div>
            <div class="header-actions" style="display:flex; gap:8px;">
                <button class="btn soft" onclick="OL.openIntelReport()">${ic('file-text')} Prospect report</button>
                <button class="btn primary" onclick="OL.openIntelModal()">${ic('plus')} Add intel</button>
            </div>
        </div>
        ${st.error ? `<div class="card" style="padding:12px 14px; margin:10px 0; border-color:#ef4444; color:#ef4444;">${esc(st.error)}</div>` : ''}
        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin:12px 0;">
            <input type="text" id="intel-search" class="modal-input tiny" style="flex:1; min-width:200px; max-width:360px;" placeholder="Search intel..." value="${esc(st.q)}" oninput="OL.setIntelFilter('q', this.value)">
            <select class="modal-input tiny" style="width:auto;" onchange="OL.setIntelFilter('kind', this.value)">
                <option value="">All types</option>
                ${KINDS.map((k) => `<option value="${k.key}" ${st.kind === k.key ? 'selected' : ''}>${k.label} (${counts[k.key]})</option>`).join('')}
            </select>
            <select class="modal-input tiny" style="width:auto;" onchange="OL.setIntelFilter('app', this.value)">
                <option value="">All apps</option>
                ${sortedApps.map(([k, n]) => `<option value="${esc(k)}" ${st.app === k ? 'selected' : ''}>${esc(n)}</option>`).join('')}
            </select>
        </div>
        <div id="intel-list" style="display:grid; gap:10px; grid-template-columns:minmax(0,1fr);">
            ${rows.length ? rows.map((r) => OL.renderIntelCard(r)).join('') : `<div class="muted" style="padding:24px; text-align:center;">${st.rows.length ? 'Nothing matches these filters.' : 'No intel yet. Add the first entry, or use "Save as intel" on an error or an app.'}</div>`}
        </div>`;
    if (window.lucide) lucide.createIcons();
};

OL.setIntelFilter = function(key, value) {
    OL.intelState[key] = value;
    if (key === 'q') {
        // repaint only the list so the search box keeps focus while typing
        const list = document.getElementById('intel-list');
        if (list) { OL._paintIntelLibrary(); const el = document.getElementById('intel-search'); if (el) { el.focus(); el.setSelectionRange(value.length, value.length); } return; }
    }
    OL._paintIntelLibrary();
};

OL.renderIntelCard = function(r, opts = {}) {
    const k = kindOf(r.kind);
    const apps = entryApps(r);
    const source = r.source_type === 'error' && r.source_id
        ? `<a href="javascript:void(0)" class="tiny" style="color:var(--accent);" onclick="OL.openErrorDetailModal('${esc(r.source_id)}')">${ic('bug', 11)} From an error</a>`
        : r.source_type === 'app' ? `<span class="tiny muted">From an app page</span>` : '';
    return `
        <div class="card" style="padding:12px 14px;">
            <div style="display:flex; align-items:flex-start; gap:10px;">
                <div style="color:${k.color}; margin-top:2px;">${ic(k.icon, 16)}</div>
                <div style="flex:1; min-width:0;">
                    <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                        <span style="font-weight:700; font-size:14px;">${esc(r.title)}</span>
                        <span class="tiny" style="color:${k.color}; font-weight:600;">${k.label}</span>
                        ${apps.map((a) => `<span class="tiny" style="padding:1px 7px; border-radius:999px; border:1px solid var(--line);">${esc(a.name)}</span>`).join('')}
                    </div>
                    ${r.details ? `<div style="margin-top:6px; font-size:13px; white-space:pre-wrap; line-height:1.45;">${esc(r.details)}</div>` : ''}
                    ${r.how_to_avoid ? `<div style="margin-top:6px; font-size:13px; white-space:pre-wrap; line-height:1.45;"><span class="tiny muted bold">How to avoid or fix: </span>${esc(r.how_to_avoid)}</div>` : ''}
                    <div style="margin-top:6px; display:flex; gap:12px; align-items:center;">
                        ${source}
                        <span class="tiny muted">${esc(r.created_by || '')}${r.created_at ? ` · ${esc(new Date(r.created_at).toLocaleDateString([], { dateStyle: 'medium' }))}` : ''}</span>
                    </div>
                </div>
                ${opts.readOnly ? '' : `<div style="display:flex; gap:6px;">
                    ${typeof OL.starButton === 'function' ? OL.starButton({ type: 'intel', key: String(r.id), title: r.title, details: [r.details, r.how_to_avoid ? `How to avoid or fix: ${r.how_to_avoid}` : ''].filter(Boolean).join('\n\n'), apps: entryApps(r).map((a) => a.name) }) : ''}
                    <button class="btn tiny soft" onclick="OL.openIntelModal('${esc(r.id)}')">Edit</button>
                    <button class="btn tiny soft" onclick="OL.deleteIntel('${esc(r.id)}')">Delete</button>
                </div>`}
            </div>
        </div>`;
};

// ---------- add / edit ----------
// prefill: { kind, title, details, how_to_avoid, apps, source_type, source_id }. returnTo: function called after the modal closes
// (save or cancel), so a modal opened from an app page or an error goes back to where it came from.
OL.openIntelModal = async function(idOrNull, prefill = null, returnTo = null) {
    if (!canUseIntel()) { alert('Only Sphynx team members can use the Intel Library.'); return; }
    OL._intelTargets = null;
    if (!OL.intelState.loaded) { try { await OL.loadIntel(); } catch (e) { alert(e.message); return; } }
    const existing = idOrNull ? OL.intelState.rows.find((r) => String(r.id) === String(idOrNull)) : null;
    if (idOrNull && !existing) { alert('That intel entry could not be found. Reload the page and try again.'); return; }
    const e = existing || prefill || {};
    OL.intelState.returnTo = returnTo;
    OL._intelEditId = existing ? existing.id : null;
    OL._intelSource = existing ? { source_type: existing.source_type, source_id: existing.source_id } : { source_type: e.source_type || 'manual', source_id: e.source_id || null };
    const picked = entryApps(e);
    const pickedKeys = new Set(picked.map(appKey));
    const library = masterApps();
    const libKeys = new Set(library.map((a) => `id:${a.id}`));
    const others = picked.filter((a) => !a.id || !libKeys.has(`id:${a.id}`)).map((a) => a.name).filter(Boolean);

    const html = `
        <div class="modal-head">
            <div class="modal-title-text">${ic('lightbulb', 16)} ${existing ? 'Edit intel' : 'Add intel'}</div>
            <button class="btn small soft" onclick="OL.closeIntelModal()">Close</button>
        </div>
        <div class="modal-body" style="width:100%; max-width:none; box-sizing:border-box;">
            <div style="display:grid; grid-template-columns:${existing ? 'minmax(0,1.2fr) minmax(0,1fr)' : 'minmax(0,1.2fr) minmax(0,.9fr) minmax(0,1.1fr)'}; gap:20px; align-items:start;">
                <div style="display:flex; flex-direction:column; gap:10px;">
                    <div>
                        <label class="tiny muted bold">Type</label>
                        <select id="intel-kind" class="modal-input tiny" style="width:100%;">${KINDS.map((k) => `<option value="${k.key}" ${(e.kind || 'gotcha') === k.key ? 'selected' : ''}>${k.label}</option>`).join('')}</select>
                    </div>
                    <div>
                        <label class="tiny muted bold">Title *</label>
                        <input type="text" id="intel-title" class="modal-input tiny" style="width:100%; box-sizing:border-box;" placeholder="Short, e.g. Wealthbox workflows can't be triggered by API" value="${esc(e.title || '')}">
                    </div>
                    <div>
                        <label class="tiny muted bold">What to know</label>
                        <textarea id="intel-details" class="modal-input tiny" rows="13" style="width:100%; box-sizing:border-box;" placeholder="What happens, when it comes up, why it matters.">${esc(e.details || '')}</textarea>
                    </div>
                    <div>
                        <label class="tiny muted bold">How to avoid or fix it</label>
                        <textarea id="intel-avoid" class="modal-input tiny" rows="8" style="width:100%; box-sizing:border-box;" placeholder="What to do, or what to recommend instead.">${esc(e.how_to_avoid || '')}</textarea>
                    </div>
                </div>
                <div>
                    <label class="tiny muted bold">Apps this applies to</label>
                    <div class="tiny muted" style="margin-bottom:4px;">Tick more than one for something that only matters when apps are used together.</div>
                    <input type="text" class="modal-input tiny" style="width:100%; box-sizing:border-box; margin-bottom:6px;" placeholder="Filter apps..." oninput="OL.filterIntelApps(this.value)">
                    <div id="intel-app-list" style="max-height:min(52vh, 480px); overflow-y:auto; border:1px solid var(--line); border-radius:6px; padding:6px;">
                        ${library.length ? library.map((a, idx) => `
                            <label data-name="${esc(String(a.name).toLowerCase())}" data-idx="${idx}" style="display:flex !important; align-items:center; gap:8px; padding:3px 4px; margin:0 !important; cursor:pointer; font-size:12px;">
                                <input type="checkbox" class="intel-app-box" onchange="OL.intelAppTicked()" data-id="${esc(a.id)}" data-name="${esc(a.name)}" ${pickedKeys.has(`id:${a.id}`) || pickedKeys.has(`name:${String(a.name).trim().toLowerCase()}`) ? 'checked' : ''}>
                                ${esc(a.name)}
                            </label>`).join('') : `<div class="tiny muted">No apps in the Master Apps library yet.</div>`}
                    </div>
                    <div style="margin-top:8px;">
                        <label class="tiny muted bold">Other apps (not in the library), comma separated</label>
                        <input type="text" id="intel-other-apps" class="modal-input tiny" style="width:100%; box-sizing:border-box;" value="${esc(others.join(', '))}" placeholder="e.g. Orion, Practifi">
                    </div>
                </div>
                ${existing ? '' : '<div id="intel-extra" style="max-height:min(72vh, 620px); overflow-y:auto; padding-right:4px;"></div>'}
            </div>
            <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
                <button class="btn small soft" onclick="OL.closeIntelModal()">Cancel</button>
                <button class="btn small primary" style="font-weight:bold;" onclick="OL.saveIntel()">${existing ? 'Save changes' : 'Add intel'}</button>
            </div>
        </div>`;
    window.openModal(html);
    document.getElementById('active-modal-box')?.classList.add('modal-wide');
    if (window.lucide) lucide.createIcons();
    OL.sortIntelApps();
    if (!existing) OL.startIntelExtra(e);
};

// ---------- Features and Automation Capabilities suggested from an app update ----------
// Shown for a new entry. When it comes from an app update the AI reads the update and ticks what it finds; the person edits, then
// the ticked ones are added to the chosen Master app when the intel is saved.
const CAP_TYPES = ['Trigger', 'Action'];
const CAP_PLATFORMS = ['Native', 'Zapier', 'MCP', 'Other'];
OL.startIntelExtra = async function(prefill) {
    OL._intelExtra = { features: [], caps: [], appId: '', off: [], status: '' };
    const primary = entryApps(prefill || {}).map((a) => (a.id ? (state.master?.apps || []).find((m) => String(m.id) === String(a.id)) : null)).find(Boolean);
    if (primary) OL._intelExtra.appId = primary.id;
    if (prefill && prefill.extract && primary) {
        OL._intelExtra.status = 'Reading the update for features and automation capabilities...';
        OL.renderIntelExtra();
        const r = await runAi('app_intel_extract', {
            app: primary.name,
            update: [prefill.title, prefill.details].filter(Boolean).join('\n\n'),
            categories: OL.featureCategoryOptions(),
            existingFeatures: (primary.features || []).map((f) => f.name),
            existingCapabilities: (primary.capabilities || []).map((c) => c.name),
        }, { sourceKind: 'app_update', sourceId: String(OL._intelSource?.source_id || '') });
        if (!document.getElementById('intel-extra')) return;   // the window was closed while it worked
        const st = OL._intelExtra;
        if (r.off) st.status = 'Turn on "App update features" in the AI panel to have these suggested for you. You can still add them by hand.';
        else if (!r.ok || r.shadow) st.status = `The AI could not suggest any (${r.error || 'it is in shadow mode'}). You can add them by hand.`;
        else {
            st.status = '';
            (Array.isArray(r.result?.features) ? r.result.features : []).forEach((f) => { if (f && f.name) st.features.push({ on: true, name: String(f.name), category: (OL.featureCategoryOptions().find((o) => o.toLowerCase() === String(f.category || '').trim().toLowerCase())) || '', description: String(f.description || '') }); });
            (Array.isArray(r.result?.capabilities) ? r.result.capabilities : []).forEach((c) => { if (c && c.name) st.caps.push({ on: true, name: String(c.name), type: CAP_TYPES.includes(c.type) ? c.type : 'Action', platform: CAP_PLATFORMS.includes(c.platform) ? c.platform : '', platformOther: '' }); });
            if (!st.features.length && !st.caps.length) st.status = 'Nothing new to add to the app from this update.';
        }
    }
    OL.renderIntelExtra();
};
OL.renderIntelExtra = function() {
    const el = document.getElementById('intel-extra');
    const st = OL._intelExtra;
    if (!el || !st) return;
    const apps = masterApps();
    const targets = intelTargetApps();
    const target = targets.length ? targets[0] : null;
    const tiers = [...new Set(targets.flatMap((a) => (a.pricingTiers || []).map((t) => t && t.name).filter(Boolean)))];
    const tierPick = (f, i) => tiers.length ? `<div class="tiny muted" style="margin:0 0 6px 22px;">Tiers (none = all): ${tiers.map((n) => `<label style="display:inline-flex !important;align-items:center;gap:3px;margin:0 8px 0 4px !important;"><input type="checkbox" ${(f.tiers || []).includes(n) ? 'checked' : ''} onchange="OL.setIntelFeatTier(${i}, this.dataset.t, this.checked)" data-t="${esc(n)}">${esc(n)}</label>`).join('')}</div>` : '';
    const featRow = (f, i) => `<div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;">
        <input type="checkbox" ${f.on ? 'checked' : ''} onchange="OL._intelExtra.features[${i}].on=this.checked">
        <input class="modal-input tiny" style="flex:2;min-width:0;" value="${esc(f.name)}" onchange="OL._intelExtra.features[${i}].name=this.value" title="${esc(f.description)}">
        ${OL.featureCategorySelect('', f.category, `OL._intelExtra.features[${i}].category=this.value`, 'flex:1;min-width:0;')}</div>${tierPick(f, i)}`;
    const capRow = (c, i) => `<div style="display:flex;gap:6px;align-items:center;margin-bottom:4px;flex-wrap:wrap;">
        <input type="checkbox" ${c.on ? 'checked' : ''} onchange="OL._intelExtra.caps[${i}].on=this.checked">
        <input class="modal-input tiny" style="flex:2;min-width:120px;" value="${esc(c.name)}" onchange="OL._intelExtra.caps[${i}].name=this.value">
        <select class="modal-input tiny" style="flex:1;min-width:80px;" onchange="OL._intelExtra.caps[${i}].type=this.value">${CAP_TYPES.map((t) => `<option ${c.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
        <select class="modal-input tiny" style="flex:1;min-width:90px;" onchange="OL._intelExtra.caps[${i}].platform=this.value; OL.renderIntelExtra()"><option value="" ${c.platform ? '' : 'selected'}>Platform?</option>${CAP_PLATFORMS.map((p) => `<option ${c.platform === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
        ${c.platform === 'Other' ? `<input class="modal-input tiny" style="flex:1;min-width:100px;" placeholder="Which platform?" value="${esc(c.platformOther || '')}" onchange="OL._intelExtra.caps[${i}].platformOther=this.value">` : ''}</div>`;
    el.innerHTML = `
        <label class="tiny muted bold">Add to the app's Features and Automation Capabilities</label>
        <div class="tiny muted" style="margin:4px 0 6px;">Added to every app ticked in the list. Untick here to leave one out.</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px 12px;margin-bottom:8px;">${tickedMasterApps().map((a) => `<label style="display:inline-flex !important;align-items:center;gap:4px;margin:0 !important;font-size:12px;"><input type="checkbox" ${(st.off || []).includes(String(a.id)) ? '' : 'checked'} onchange="OL.toggleIntelTarget('${esc(String(a.id))}', this.checked)">${esc(a.name)}</label>`).join('') || '<span class="tiny muted">Tick an app from the Master Apps list first.</span>'}</div>
        ${st.status ? `<div class="tiny muted" style="margin-bottom:6px;">${esc(st.status)}</div>` : ''}
        <div class="tiny muted bold" style="margin-top:4px;">Features</div>
        ${st.features.map(featRow).join('') || '<div class="tiny muted">None.</div>'}
        <div style="display:flex;gap:6px;margin:4px 0 8px;"><input id="intel-new-feat" class="modal-input tiny" style="flex:2;min-width:0;" placeholder="Add a feature">${OL.featureCategorySelect('intel-new-feat-cat', '', '', 'flex:1;min-width:0;')}<button type="button" class="btn tiny soft" onclick="OL.addIntelExtra('feat')">Add</button></div>
        ${tiers.length ? `<div class="tiny muted" style="margin:0 0 8px;">Included in (tick none for all tiers): ${tiers.map((n) => `<label style="display:inline-flex !important;align-items:center;gap:3px;margin:0 8px 0 4px !important;"><input type="checkbox" class="intel-new-feat-tier" value="${esc(n)}">${esc(n)}</label>`).join('')}</div>` : (target ? '<div class="tiny muted" style="margin:0 0 8px;">This app has no price tiers set, so every feature counts as in all tiers.</div>' : '')}
        <div class="tiny muted bold">Automation capabilities</div>
        ${st.caps.map(capRow).join('') || '<div class="tiny muted">None.</div>'}
        <div style="display:flex;gap:6px;margin-top:4px;"><input id="intel-new-cap" class="modal-input tiny" style="flex:3;min-width:0;" placeholder="Add a trigger or action"><select id="intel-new-cap-type" class="modal-input tiny" style="flex:1;min-width:0;">${CAP_TYPES.map((t) => `<option>${t}</option>`).join('')}</select><select id="intel-new-cap-plat" class="modal-input tiny" style="flex:1;min-width:0;"><option value="">Platform?</option>${CAP_PLATFORMS.map((p) => `<option>${p}</option>`).join('')}</select><button type="button" class="btn tiny soft" onclick="OL.addIntelExtra('cap')">Add</button></div>`;
};
// The Master apps ticked in the list on the left, in the order they appear there.
function tickedMasterApps() {
    // Promoting an existing intel entry from an app's page has no app list: it goes to the app it was opened from.
    if (Array.isArray(OL._intelTargets)) return OL._intelTargets.map((id) => (state.master?.apps || []).find((a) => String(a.id) === String(id))).filter(Boolean);
    return [...document.querySelectorAll('.intel-app-box:checked')]
        .map((b) => (state.master?.apps || []).find((a) => String(a.id) === String(b.dataset.id)))
        .filter(Boolean);
}
function intelTargetApps() {
    const off = (OL._intelExtra && OL._intelExtra.off) || [];
    return tickedMasterApps().filter((a) => !off.includes(String(a.id)));
}
OL.toggleIntelTarget = function(id, on) {
    const st = OL._intelExtra; if (!st) return;
    st.off = (st.off || []).filter((x) => x !== String(id));
    if (!on) st.off.push(String(id));
    OL.renderIntelExtra();
};
OL.intelAppTicked = function() { OL.sortIntelApps(); OL.renderIntelExtra(); };
OL.setIntelFeatTier = function(i, tier, on) {
    const f = OL._intelExtra && OL._intelExtra.features[i]; if (!f) return;
    f.tiers = (f.tiers || []).filter((t) => t !== tier);
    if (on) f.tiers.push(tier);
};
OL.addIntelExtra = function(kind) {
    const st = OL._intelExtra; if (!st) return;
    if (kind === 'feat') {
        const n = document.getElementById('intel-new-feat')?.value.trim(); if (!n) return;
        st.features.push({ on: true, name: n, category: document.getElementById('intel-new-feat-cat')?.value.trim() || '', description: '', tiers: [...document.querySelectorAll('.intel-new-feat-tier:checked')].map((b) => b.value) });
    } else {
        const n = document.getElementById('intel-new-cap')?.value.trim(); if (!n) return;
        st.caps.push({ on: true, name: n, type: document.getElementById('intel-new-cap-type')?.value === 'Trigger' ? 'Trigger' : 'Action', platform: document.getElementById('intel-new-cap-plat')?.value || '', platformOther: '' });
    }
    OL.renderIntelExtra();
};
// Adds the ticked features and capabilities to every chosen Master app, skipping any an app already has. Throws if a category is missing.
async function applyIntelExtra(intelId) {
    const st = OL._intelExtra;
    if (!st) return 0;
    const feats = st.features.filter((f) => f.on && String(f.name).trim());
    const caps = st.caps.filter((c) => c.on && String(c.name).trim());
    const targets = intelTargetApps();
    if (!targets.length || (!feats.length && !caps.length)) return 0;
    feats.forEach((f) => { if (!String(f.category || '').trim()) throw new Error(`Choose a category for the feature "${f.name.trim()}".`); });
    let added = 0;
    await updateAndSync(() => {
        targets.forEach((app) => {
            if (!Array.isArray(app.features)) app.features = [];
            if (!Array.isArray(app.capabilities)) app.capabilities = [];
            const own = (app.pricingTiers || []).map((t) => t && t.name).filter(Boolean);
            feats.forEach((f) => {
                const name = f.name.trim(), category = String(f.category).trim();
                if (app.features.some((x) => String(x.name).toLowerCase() === name.toLowerCase() && (x.category || 'General') === category)) return;
                const mine = (f.tiers || []).filter((t) => own.includes(t));   // only the tiers this app actually has
                const tiers = mine.length === own.length ? [] : mine;
                app.features.push({ id: 'feat-' + Date.now() + Math.random().toString(36).slice(2, 7), name, category, description: f.description || '', tiers, intelIds: intelId ? [String(intelId)] : [] });
                added++;
            });
            caps.forEach((c) => {
                const name = c.name.trim();
                if (app.capabilities.some((x) => String(x.name).toLowerCase() === name.toLowerCase() && x.type === c.type)) return;
                app.capabilities.push({ name, type: c.type, platform: c.platform || '', ...(c.platform === 'Other' ? { platformOther: String(c.platformOther).trim() } : {}) });
                added++;
            });
        });
    });
    return added;
}

// Ticked apps first (so they are easy to see and untick), the rest alphabetical as in the library.
OL.sortIntelApps = function() {
    const list = document.getElementById('intel-app-list');
    if (!list) return;
    const labels = [...list.querySelectorAll('label[data-idx]')];
    labels.sort((a, b) => {
        const ca = a.querySelector('.intel-app-box')?.checked ? 0 : 1, cb = b.querySelector('.intel-app-box')?.checked ? 0 : 1;
        return ca - cb || Number(a.dataset.idx) - Number(b.dataset.idx);
    });
    labels.forEach((l) => list.appendChild(l));
    list.scrollTop = 0;
};

OL.filterIntelApps = function(q) {
    const t = String(q || '').trim().toLowerCase();
    document.querySelectorAll('#intel-app-list label').forEach((l) => { l.style.display = !t || (l.dataset.name || '').includes(t) ? 'flex' : 'none'; });
};

OL.closeIntelModal = function() {
    const back = OL.intelState.returnTo;
    OL.intelState.returnTo = null;
    OL.closeModal();
    if (typeof back === 'function') back();
};

// Anything typed in the add boxes but not added with their Add button still counts, so it is never dropped silently.
// Returns false (after telling the person why) when something needed is missing.
function flushIntelExtra() {
    const st = OL._intelExtra;
    if (!st) return true;
    const pf = document.getElementById('intel-new-feat')?.value.trim();
    if (pf) {
        const pc = document.getElementById('intel-new-feat-cat')?.value.trim();
        if (!pc) { alert(`Choose a category for the feature "${pf}", or clear it.`); return false; }
        st.features.push({ on: true, name: pf, category: pc, description: '', tiers: [...document.querySelectorAll('.intel-new-feat-tier:checked')].map((b) => b.value) });
    }
    const pk = document.getElementById('intel-new-cap')?.value.trim();
    if (pk) st.caps.push({ on: true, name: pk, type: document.getElementById('intel-new-cap-type')?.value === 'Trigger' ? 'Trigger' : 'Action', platform: document.getElementById('intel-new-cap-plat')?.value || '', platformOther: '' });
    const noOther = st.caps.find((c) => c.on && c.platform === 'Other' && !String(c.platformOther || '').trim());
    if (noOther) { alert(`Say which platform "Other" is for "${noOther.name}", or pick another.`); return false; }
    const bad = st.features.find((f) => f.on && String(f.name).trim() && !String(f.category || '').trim());
    if (bad) { alert(`Choose a category for the feature "${bad.name}", or untick it.`); return false; }
    const wanted = st.features.some((f) => f.on && String(f.name).trim()) || st.caps.some((c) => c.on && String(c.name).trim());
    if (wanted && !intelTargetApps().length) { alert('Tick the app these features or capabilities belong to in the Apps list, or untick them.'); return false; }
    return true;
}

// ---------- promote an intel entry to features / automation, from an app's page ----------
OL.promoteIntel = async function(intelId, appId) {
    if (!canUseIntel()) { alert('Only Sphynx team members can use the Intel Library.'); return; }
    try { if (!OL.intelState.loaded) await OL.loadIntel(); } catch (e) { alert(e.message); return; }
    const row = OL.intelState.rows.find((r) => String(r.id) === String(intelId));
    if (!row) { alert('That intel entry could not be found. Reload the page and try again.'); return; }
    const ctx = OL._intelAppCtx;
    const masterId = ctx && String(ctx.appId) === String(appId) ? ctx.masterId : null;
    const target = (state.master?.apps || []).find((a) => String(a.id) === String(masterId));
    if (!target) { alert('Only Master Vault apps can receive features and automation. Open this app from the Master Vault.'); return; }
    OL._intelEditId = null;
    OL._intelTargets = [target.id];
    OL._intelSource = { source_type: 'intel', source_id: String(row.id) };
    OL._promoteCtx = { intelId: String(row.id), appId: String(appId) };
    window.openModal(`
        <div class="modal-head">
            <div class="modal-title-text">${ic('arrow-up-circle', 16)} Promote to features and automation: ${esc(target.name)}</div>
            <button class="btn small soft" onclick="OL.closePromote()">Close</button>
        </div>
        <div class="modal-body" style="width:100%; max-width:none; box-sizing:border-box;">
            <div class="card" style="padding:10px 14px; margin-bottom:12px;"><div style="font-weight:700; font-size:13px;">${esc(row.title)}</div>${row.details ? `<div class="tiny muted" style="margin-top:4px; white-space:pre-wrap;">${esc(String(row.details).slice(0, 400))}</div>` : ''}</div>
            <div id="intel-extra"></div>
            <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">
                <button class="btn small soft" onclick="OL.closePromote()">Cancel</button>
                <button class="btn small primary" style="font-weight:bold;" onclick="OL.savePromote()">Add to ${esc(target.name)}</button>
            </div>
        </div>`);
    document.getElementById('active-modal-box')?.classList.add('modal-wide');
    if (window.lucide) lucide.createIcons();
    OL.startIntelExtra({ apps: [{ id: target.id, name: target.name }], title: row.title, details: row.details || '', extract: true });
};
OL.closePromote = function() {
    const ctx = OL._promoteCtx;
    OL._intelTargets = null; OL._promoteCtx = null;
    OL.closeModal();
    if (ctx) OL.openAppModal(ctx.appId);
};
OL.savePromote = async function() {
    const ctx = OL._promoteCtx;
    if (!ctx) return;
    if (!flushIntelExtra()) return;
    try {
        const n = await applyIntelExtra(ctx.intelId);
        if (!n) { alert('Nothing new to add: tick at least one feature or capability the app does not already have.'); return; }
        if (typeof OL.showToast === 'function') OL.showToast(`${n} added to the app`);
        OL._appTabs = OL._appTabs || {}; OL._appTabs[ctx.appId] = 'features';
        OL.closePromote();
    } catch (e) { console.error(e); alert(`Could not add them: ${e.message}`); }
};

OL.saveIntel = async function() {
    const title = document.getElementById('intel-title')?.value.trim();
    if (!title) { alert('A title is required.'); return; }
    const apps = [...document.querySelectorAll('.intel-app-box:checked')].map((b) => ({ id: b.dataset.id, name: b.dataset.name }));
    String(document.getElementById('intel-other-apps')?.value || '').split(',').map((s) => s.trim()).filter(Boolean).forEach((name) => {
        if (!apps.some((a) => a.name.toLowerCase() === name.toLowerCase())) apps.push({ id: null, name });
    });
    const row = {
        kind: document.getElementById('intel-kind')?.value || 'gotcha',
        title,
        details: document.getElementById('intel-details')?.value.trim() || null,
        how_to_avoid: document.getElementById('intel-avoid')?.value.trim() || null,
        apps,
    };
    if (!OL._intelEditId && OL._intelExtra && !flushIntelExtra()) return;
    let saved, error;
    if (OL._intelEditId) {
        ({ data: saved, error } = await db.from('intel_entries').update(row).eq('id', OL._intelEditId).select('*'));
        if (!error && (!saved || !saved.length)) error = new Error('The entry was not updated (it may have been deleted, or you do not have permission).');
    } else {
        ({ data: saved, error } = await db.from('intel_entries').insert({ ...row, ...OL._intelSource, created_by: whoAmI() }).select('*'));
        if (!error && (!saved || !saved.length)) error = new Error('The entry was not saved (you may not have permission).');
    }
    if (error) { console.error('Intel save failed:', error); alert(`Could not save the intel: ${error.message}`); return; }
    const row2 = saved[0];
    const rows = OL.intelState.rows;
    const i = rows.findIndex((r) => String(r.id) === String(row2.id));
    if (i >= 0) rows[i] = row2; else rows.unshift(row2);
    if (typeof OL.showToast === 'function') OL.showToast(OL._intelEditId ? 'Intel updated' : 'Intel added');
    if (!OL._intelEditId) {
        try { const n = await applyIntelExtra(row2.id); if (n && typeof OL.showToast === 'function') OL.showToast(`${n} added to the app`); }
        catch (e) { console.error(e); alert(`The intel was saved, but adding to the app failed: ${e.message}`); }
    }
    if (!OL._intelEditId && typeof OL.onIntelSaved === 'function') { try { await OL.onIntelSaved(row2, OL._intelSource); } catch (e) { console.error(e); } }
    OL.closeIntelModal();
    if (location.hash.startsWith('#/business/intel')) OL._paintIntelLibrary();
};

OL.deleteIntel = async function(id) {
    const r = OL.intelState.rows.find((x) => String(x.id) === String(id));
    if (!r || !confirm(`Delete "${r.title}"?`)) return;
    const { data, error } = await db.from('intel_entries').delete().eq('id', id).select('id');
    if (error || !data || !data.length) { alert(`Could not delete the intel${error ? `: ${error.message}` : ' (you may not have permission).'}`); return; }
    OL.intelState.rows = OL.intelState.rows.filter((x) => String(x.id) !== String(id));
    if (location.hash.startsWith('#/business/intel')) OL._paintIntelLibrary();
};

// ---------- an app's page ----------
// Fills the empty #app-intel-section in the app modal with that app's intel. Only for apps in the Master library (or linked to one).
OL.fillAppIntelSection = async function(app) {
    const el = document.getElementById('app-intel-section');
    if (!el) return;
    if (!canUseIntel() || !app) { el.innerHTML = ''; return; }
    const masterId = app.masterRefId || (state.master?.apps || []).find((a) => String(a.id) === String(app.id))?.id || null;
    const target = { id: masterId, name: app.name };
    OL._intelAppCtx = { appId: app.id, masterId, name: app.name };
    try { if (!OL.intelState.loaded) await OL.loadIntel(); }
    catch (e) { el.innerHTML = `<div class="tiny" style="color:#ef4444;">${esc(e.message)}</div>`; return; }
    // Intel that was promoted to a feature is shown under that feature on the Features tab instead.
    const owner = (state.master?.apps || []).find((a) => String(a.id) === String(masterId)) || app;
    const promoted = new Set((owner.features || []).flatMap((f) => (f.intelIds || []).map(String)));
    const rows = OL.intelState.rows.filter((r) => entryHasApp(r, target) && !promoted.has(String(r.id)) && !LIMIT_KINDS.includes(r.kind));
    const appId = app.id;
    el.innerHTML = `
        <details class="app-sec" open>
            <summary><span class="app-sec-title">Intel</span><span class="pill tiny soft">${rows.length}</span>
                <button type="button" class="btn tiny soft" style="margin-left:auto;" onclick="event.preventDefault(); event.stopPropagation(); OL.addIntelForApp('${esc(appId)}')">${ic('plus', 11)} Add intel</button>
                <i data-lucide="chevron-down" class="app-sec-chev" style="width:16px;height:16px;"></i></summary>
            <div class="app-sec-body" style="display:grid; gap:8px; grid-template-columns:minmax(0,1fr);">
                ${rows.length ? rows.map((r) => `<div>${OL.renderIntelCard(r, { readOnly: true })}<div style="margin:4px 0 0 4px;"><a href="javascript:void(0)" class="tiny" style="color:var(--accent);" onclick="OL.promoteIntel('${esc(String(r.id))}', '${esc(String(appId))}')">Promote to feature or automation</a>&nbsp;&nbsp;<a href="javascript:void(0)" class="tiny" style="color:var(--accent);" onclick="OL.openIntelMove('${esc(String(r.id))}', '${esc(String(appId))}')">Move or add to another app</a>&nbsp;&nbsp;<a href="javascript:void(0)" class="tiny" style="color:#ef4444;" onclick="OL.removeIntelFromApp('${esc(String(r.id))}', '${esc(String(appId))}')">Remove from this app</a></div></div>`).join('') : `<div class="tiny muted">Nothing logged for this app yet.</div>`}
            </div>
        </details>`;
    if (window.lucide) lucide.createIcons();
};

OL.fillAppLimitations = async function(app) {
    const el = document.getElementById('app-limits');
    if (!el) return;
    if (!canUseIntel() || !app) { el.innerHTML = ''; return; }
    const masterId = app.masterRefId || (state.master?.apps || []).find((a) => String(a.id) === String(app.id))?.id || null;
    OL._intelAppCtx = { appId: app.id, masterId, name: app.name };
    try { if (!OL.intelState.loaded) await OL.loadIntel(); }
    catch (e) { el.innerHTML = `<div class="tiny" style="color:#ef4444;">${esc(e.message)}</div>`; return; }
    const target = { id: masterId, name: app.name };
    const mine = OL.intelState.rows.filter((r) => entryHasApp(r, target));
    const section = (kind, title, empty) => {
        const rows = mine.filter((r) => r.kind === kind);
        return `<details class="app-sec" open>
            <summary><span class="app-sec-title">${title}</span><span class="pill tiny soft">${rows.length}</span>
                <button type="button" class="btn tiny soft" style="margin-left:auto;" onclick="event.preventDefault(); event.stopPropagation(); OL.addIntelForApp('${esc(String(app.id))}', '${kind}')">${ic('plus', 11)} Add</button>
                <i data-lucide="chevron-down" class="app-sec-chev" style="width:16px;height:16px;"></i></summary>
            <div style="padding:10px 14px; display:grid; gap:10px; grid-template-columns:minmax(0,1fr);">
                ${rows.length ? rows.map((r) => `<div>${OL.renderIntelCard(r, { readOnly: true })}<div style="margin:4px 0 0 4px; display:flex; gap:10px;"><a href="javascript:void(0)" class="tiny" style="color:var(--accent);" onclick="OL.openIntelModal('${esc(String(r.id))}', null, () => OL.openAppModal('${esc(String(app.id))}'))">Edit</a><a href="javascript:void(0)" class="tiny" style="color:var(--accent);" onclick="OL.promoteIntel('${esc(String(r.id))}', '${esc(String(app.id))}')">Promote to feature or automation</a><a href="javascript:void(0)" class="tiny" style="color:var(--accent);" onclick="OL.openIntelMove('${esc(String(r.id))}', '${esc(String(app.id))}')">Move or add to another app</a><a href="javascript:void(0)" class="tiny" style="color:#ef4444;" onclick="OL.removeIntelFromApp('${esc(String(r.id))}', '${esc(String(app.id))}')">Remove from this app</a></div></div>`).join('') : `<div class="tiny muted">${empty}</div>`}
            </div></details>`;
    };
    el.innerHTML = section('gotcha', 'Gotchas', 'No gotchas logged for this app yet.') + section('common_error', 'Common errors', 'No common errors logged for this app yet.');
    if (window.lucide) lucide.createIcons();
};

// ---------- fix an intel entry that was added to the wrong app ----------
async function setEntryApps(row, apps) {
    const { data, error } = await db.from('intel_entries').update({ apps }).eq('id', row.id).select('id');
    if (error || !data || !data.length) throw new Error(error ? error.message : 'the change was not saved (you may not have permission)');
    row.apps = apps;
}
const intelRowAndTarget = (intelId, appId) => {
    const row = OL.intelState.rows.find((r) => String(r.id) === String(intelId));
    const ctx = OL._intelAppCtx;
    if (!row) throw new Error('That intel entry could not be found. Reload the page and try again.');
    if (!ctx || String(ctx.appId) !== String(appId)) throw new Error('Could not tell which app this is for. Close and reopen the app and try again.');
    return { row, here: { id: ctx.masterId, name: ctx.name } };
};
const sameApp = (a, b) => (a.id && b.id && String(a.id) === String(b.id)) || String(a.name || '').trim().toLowerCase() === String(b.name || '').trim().toLowerCase();
OL.removeIntelFromApp = async function(intelId, appId) {
    try {
        const { row, here } = intelRowAndTarget(intelId, appId);
        const rest = entryApps(row).filter((a) => !sameApp(a, here));
        const msg = rest.length
            ? `Remove "${row.title}" from ${here.name}? It stays on ${rest.map((a) => a.name).join(', ')}.`
            : `Remove "${row.title}" from ${here.name}? It will not be on any app afterwards (it stays in the Intel Library, where you can add it to another app or delete it).`;
        if (!confirm(msg)) return;
        await setEntryApps(row, rest);
        OL.openAppModal(appId);
    } catch (e) { console.error(e); alert(`Could not remove it: ${e.message}`); }
};
OL.openIntelMove = function(intelId, appId) {
    try {
        const { row, here } = intelRowAndTarget(intelId, appId);
        const apps = (state.master?.apps || []).filter((a) => !sameApp({ id: a.id, name: a.name }, here)).sort((a, b) => String(a.name).localeCompare(String(b.name)));
        OL._intelMove = { intelId, appId };
        window.openModal(`
            <div class="modal-head"><div class="modal-title-text">Move or add intel to another app</div><button class="btn small soft" onclick="OL.closeModal(); OL.openAppModal('${esc(String(appId))}')">Close</button></div>
            <div class="modal-body" style="width:100%; max-width:none; box-sizing:border-box;">
                <div class="card" style="padding:10px 14px; margin-bottom:12px;"><div style="font-weight:700; font-size:13px;">${esc(row.title)}</div><div class="tiny muted">Currently on ${esc(entryApps(row).map((a) => a.name).join(', ') || 'no app')}</div></div>
                <div class="tiny muted" style="margin-bottom:4px;">Which app should it go to?</div>
                <select id="intel-move-target" class="modal-input" style="width:100%; text-align:left;">
                    <option value="">Choose an app</option>
                    ${apps.map((a) => `<option value="${esc(String(a.id))}">${esc(a.name)}</option>`).join('')}
                </select>
                <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:14px;">
                    <button class="btn small soft" onclick="OL.doIntelMove(false)">Also add to that app</button>
                    <button class="btn small primary" style="font-weight:bold;" onclick="OL.doIntelMove(true)">Move to that app (remove from ${esc(here.name)})</button>
                </div>
            </div>`);
        document.getElementById('active-modal-box')?.classList.add('modal-wide');
    } catch (e) { console.error(e); alert(e.message); }
};
OL.doIntelMove = async function(removeHere) {
    const m = OL._intelMove;
    const id = document.getElementById('intel-move-target')?.value;
    if (!m) return;
    if (!id) { alert('Choose the app to move it to.'); return; }
    try {
        const { row, here } = intelRowAndTarget(m.intelId, m.appId);
        const target = (state.master?.apps || []).find((a) => String(a.id) === String(id));
        if (!target) throw new Error('That app could not be found.');
        let apps = entryApps(row).slice();
        if (removeHere) apps = apps.filter((a) => !sameApp(a, here));
        if (!apps.some((a) => sameApp(a, { id: target.id, name: target.name }))) apps.push({ id: target.id, name: target.name });
        await setEntryApps(row, apps);
        OL._intelMove = null;
        OL.closeModal();
        OL.openAppModal(m.appId);
    } catch (e) { console.error(e); alert(`Could not change the app: ${e.message}`); }
};

OL.addIntelForApp = function(appId, kind) {
    const ctx = OL._intelAppCtx;
    if (!ctx || String(ctx.appId) !== String(appId)) { alert('Could not tell which app this is for. Close and reopen the app and try again.'); return; }
    OL.openIntelModal(null, { kind: kind || 'gotcha', apps: [{ id: ctx.masterId, name: ctx.name }], source_type: 'app', source_id: String(appId) }, () => OL.openAppModal(appId));
};

// ---------- from an error ----------
OL.saveErrorAsIntel = function(errorId, appOverride = null, returnTo = null) {
    const r = (OL.errorLogState?.rows || []).find((x) => String(x.id) === String(errorId));
    if (!r) { alert('Could not find that error. Reload the page and try again.'); return; }
    const svc = String(r.service || '').trim();
    const match = svc ? masterApps().find((a) => String(a.name).trim().toLowerCase() === svc.toLowerCase()) : null;
    const apps = appOverride ? [appOverride] : (svc ? [{ id: match ? match.id : null, name: match ? match.name : svc }] : []);
    const details = [r.message, r.cause ? `Cause: ${r.cause}` : ''].filter(Boolean).join('\n\n');
    OL.openIntelModal(null, {
        kind: 'common_error', title: r.title || (r.message || '').split('\n')[0].slice(0, 120), details, how_to_avoid: r.resolution || '',
        apps, source_type: 'error', source_id: String(r.id),
    }, returnTo || (() => OL.openErrorDetailModal(errorId)));
};

// From an app's Errors tab: a grouped error becomes a "Common error" under that app's Limitations.
OL.promoteErrorToLimitations = function(errorId, appId) {
    const app = (state.master?.apps || []).find((a) => String(a.id) === String(appId))
        || (state.master?.apps || []).find((a) => String(a.id) === String((OL._errAppCtx || {}).masterId));
    const ctx = OL._errAppCtx;
    const target = app ? { id: app.id, name: app.name } : (ctx && String(ctx.appId) === String(appId) ? { id: ctx.masterId, name: ctx.name } : null);
    if (!target || !target.id) { alert('Only Master Vault apps have Limitations. Open this app from the Master Vault.'); return; }
    OL.saveErrorAsIntel(errorId, target, () => { OL._appTabs = OL._appTabs || {}; OL._appTabs[appId] = 'limitations'; OL.openAppModal(appId); });
};

// ---------- prospect report ----------
OL.openIntelReport = async function() {
    if (!canUseIntel()) { alert('Only Sphynx team members can use the Intel Library.'); return; }
    if (!OL.intelState.loaded) { try { await OL.loadIntel(); } catch (e) { alert(e.message); return; } }
    const library = masterApps();
    // apps that have intel but are not in the library still need to be pickable
    const extra = new Map();
    OL.intelState.rows.forEach((r) => entryApps(r).forEach((a) => { if (!a.id && a.name) extra.set(a.name.trim().toLowerCase(), a.name); }));
    const choices = [...library.map((a) => ({ id: a.id, name: a.name })), ...[...extra.values()].filter((n) => !library.some((a) => String(a.name).trim().toLowerCase() === n.trim().toLowerCase())).map((n) => ({ id: null, name: n }))]
        .sort((a, b) => a.name.localeCompare(b.name));
    const withIntel = new Set();
    OL.intelState.rows.forEach((r) => entryApps(r).forEach((a) => withIntel.add(appKey(a))));
    OL._intelReportChoices = choices;
    const html = `
        <div class="modal-head">
            <div class="modal-title-text">${ic('file-text', 16)} Prospect report</div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body" style="width:100%; max-width:none; box-sizing:border-box;">
            <div style="display:grid; grid-template-columns:minmax(0,320px) minmax(0,1fr); gap:18px; align-items:start;">
                <div>
                    <label class="tiny muted bold">Apps the prospect uses</label>
                    <input type="text" class="modal-input tiny" style="width:100%; box-sizing:border-box; margin:4px 0 6px;" placeholder="Filter apps..." oninput="OL.filterIntelReportApps(this.value)">
                    <div id="intel-report-apps" style="max-height:420px; overflow-y:auto; border:1px solid var(--line); border-radius:6px; padding:6px;">
                        ${choices.map((a, i) => `
                            <label data-name="${esc(a.name.toLowerCase())}" style="display:flex !important; align-items:center; gap:8px; padding:3px 4px; margin:0 !important; cursor:pointer; font-size:12px;">
                                <input type="checkbox" class="intel-report-box" data-i="${i}" onchange="OL.buildIntelReport()">
                                <span style="flex:1;">${esc(a.name)}</span>
                                ${withIntel.has(appKey(a)) || [...withIntel].some((k) => k === `name:${a.name.trim().toLowerCase()}`) ? `<span class="tiny muted">intel</span>` : ''}
                            </label>`).join('') || '<div class="tiny muted">No apps yet.</div>'}
                    </div>
                </div>
                <div>
                    <div style="display:flex; gap:8px; margin-bottom:8px;">
                        <button class="btn tiny soft" onclick="OL.copyIntelReport()">${ic('copy', 11)} Copy text</button>
                        <button class="btn tiny soft" onclick="OL.printIntelReport()">${ic('printer', 11)} Print</button>
                    </div>
                    <div id="intel-report-out" style="border:1px solid var(--line); border-radius:6px; padding:12px 14px; min-height:200px; font-size:13px; line-height:1.5;"><span class="muted">Tick the apps the prospect uses to see recommendations and gotchas.</span></div>
                </div>
            </div>
        </div>`;
    window.openModal(html);
    if (window.lucide) lucide.createIcons();
};

OL.filterIntelReportApps = function(q) {
    const t = String(q || '').trim().toLowerCase();
    document.querySelectorAll('#intel-report-apps label').forEach((l) => { l.style.display = !t || (l.dataset.name || '').includes(t) ? 'flex' : 'none'; });
};

// Sections: one per selected app (recommendations first, then gotchas, common requests, common errors, notes), then a section for
// entries that tie two or more of the selected apps together. An entry tied to several selected apps appears only in that last section.
OL._intelReportModel = function() {
    const chosen = [...document.querySelectorAll('.intel-report-box:checked')].map((b) => OL._intelReportChoices[Number(b.dataset.i)]).filter(Boolean);
    const rows = OL.intelState.rows;
    const order = ['recommendation', 'gotcha', 'common_request', 'common_error', 'note'];
    const byKind = (list) => order.flatMap((k) => list.filter((r) => r.kind === k));
    const matchedApps = (r) => chosen.filter((c) => entryHasApp(r, c));
    const combos = rows.filter((r) => matchedApps(r).length >= 2);
    const comboIds = new Set(combos.map((r) => r.id));
    const sections = chosen.map((c) => ({ app: c.name, rows: byKind(rows.filter((r) => entryHasApp(r, c) && !comboIds.has(r.id))) }));
    return { chosen, sections, combos: byKind(combos).map((r) => ({ r, apps: matchedApps(r).map((a) => a.name) })) };
};

OL.buildIntelReport = function() {
    const out = document.getElementById('intel-report-out');
    if (!out) return;
    const m = OL._intelReportModel();
    if (!m.chosen.length) { out.innerHTML = `<span class="muted">Tick the apps the prospect uses to see recommendations and gotchas.</span>`; return; }
    const item = (r, tag) => {
        const k = kindOf(r.kind);
        return `<div style="margin:0 0 10px; padding-left:10px; border-left:3px solid ${k.color};">
            <div><span style="font-weight:700;">${esc(r.title)}</span> <span class="tiny" style="color:${k.color}; font-weight:600;">${k.label}</span>${tag ? ` <span class="tiny muted">${esc(tag)}</span>` : ''}</div>
            ${r.details ? `<div style="white-space:pre-wrap;">${esc(r.details)}</div>` : ''}
            ${r.how_to_avoid ? `<div style="white-space:pre-wrap;"><span class="tiny muted bold">How to avoid or fix: </span>${esc(r.how_to_avoid)}</div>` : ''}
        </div>`;
    };
    out.innerHTML = `
        ${m.combos.length ? `<h3 style="margin:0 0 8px; font-size:15px;">Using these apps together</h3>${m.combos.map((c) => item(c.r, c.apps.join(' + '))).join('')}` : ''}
        ${m.sections.map((s) => `<h3 style="margin:14px 0 8px; font-size:15px;">${esc(s.app)}</h3>${s.rows.length ? s.rows.map((r) => item(r)).join('') : `<div class="tiny muted" style="margin-bottom:8px;">No intel logged for this app yet.</div>`}`).join('')}`;
};

OL._intelReportText = function() {
    const m = OL._intelReportModel();
    const line = (r, tag) => [`- ${r.title} (${kindOf(r.kind).label}${tag ? `; ${tag}` : ''})`, r.details ? `  ${String(r.details).replace(/\n/g, '\n  ')}` : '', r.how_to_avoid ? `  How to avoid or fix: ${String(r.how_to_avoid).replace(/\n/g, '\n  ')}` : ''].filter(Boolean).join('\n');
    return [
        m.combos.length ? `USING THESE APPS TOGETHER\n${m.combos.map((c) => line(c.r, c.apps.join(' + '))).join('\n')}` : '',
        ...m.sections.map((s) => `${s.app.toUpperCase()}\n${s.rows.length ? s.rows.map((r) => line(r)).join('\n') : '- No intel logged for this app yet.'}`),
    ].filter(Boolean).join('\n\n');
};

OL.copyIntelReport = async function() {
    const text = OL._intelReportText();
    if (!text) { alert('Tick at least one app first.'); return; }
    try { await navigator.clipboard.writeText(text); } catch (e) { alert(`Could not copy to the clipboard: ${e.message}`); return; }
    if (typeof OL.showToast === 'function') OL.showToast('Report copied');
};

OL.printIntelReport = function() {
    const out = document.getElementById('intel-report-out');
    if (!out || !document.querySelector('.intel-report-box:checked')) { alert('Tick at least one app first.'); return; }
    const w = window.open('', '_blank');
    if (!w) { alert('The print window was blocked. Allow pop-ups for this site and try again.'); return; }
    w.document.write(`<!doctype html><title>Prospect report</title><body style="font-family:system-ui,sans-serif; max-width:760px; margin:24px auto; line-height:1.5; font-size:14px;"><h1 style="font-size:20px;">Prospect report</h1>${out.innerHTML}</body>`);
    w.document.close();
    w.focus();
    w.print();
};
