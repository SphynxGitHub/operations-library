//======================= FEATURES / HOW-TO =======================//
// Extracted from app.js "HOW TO SECTION" + "HOW-TO RESOURCES OVERLAP" +
// "HOW-TO TASKS OVERLAP" + "HOW TO SCOPING OVERLAP" (all combined, no
// clean boundaries between them — same pattern as analysis.js/scoping.js).
// Owns: the How-To/SOP library grid, the block-based guide editor (text,
// checklist, image, and resource-link blocks), and How-To's overlap
// points with apps, resources, tasks, and scoping requirements.

import { state, esc, getActiveClient, persist } from '../core/data.js';
import { evaluateCondition, renderConditionEditor } from '../core/field-schema.js';
import { RESOURCE_STATUSES as RES_STATUSES, RESOURCE_STATUS_COLORS as RES_STATUS_COLORS } from '../core/resource-status.js';
// Guides use the resource statuses, except that the finished state is called Final (a guide is written, not built).
const GUIDE_STATUSES = RES_STATUSES.map((x) => x === 'Built' ? 'Final' : x);
const GUIDE_STATUS_COLORS = Object.fromEntries(Object.entries(RES_STATUS_COLORS).map(([k, v]) => [k === 'Built' ? 'Final' : k, v]));

// ---- search ------------------------------------------------------------------------------------------------------------
// Kept while the person moves around the app; matches every word typed against the name, summary, category and the text inside
// the guide's blocks (steps, notes, checklists), so a word from the middle of a guide finds it.
let howToQuery = '';
function plainText(v, out = []) {
    if (v == null) return out;
    if (typeof v === 'string') { out.push(v.replace(/<[^>]*>/g, ' ')); return out; }
    if (Array.isArray(v)) { v.forEach((x) => plainText(x, out)); return out; }
    if (typeof v === 'object') Object.keys(v).forEach((k) => { if (!/^(id|type|condition)$/i.test(k)) plainText(v[k], out); });
    return out;
}
function guideHaystack(ht) {
    return [ht.name, ht.summary, ht.category, ...plainText(ht.blocks)].filter(Boolean).join(' ').toLowerCase();
}
let howToFavsOnly = false;
let howToVisibility = '';   // Master Vault only: '' (all) or who can see the guide (internal | clients | partners | both). The Internal Only button sets it to 'internal'.
let howToStatusFilter = '';  // Master Vault only: '' (all), one of GUIDE_STATUSES, or 'none' (no status set)
// A master guide's own status uses the same four as project resources (Pending, In Process, Built, In Review). Not set until someone picks one.
const guideStatus = (ht) => { const v = ht && ht.status === 'Built' ? 'Final' : (ht && ht.status); return GUIDE_STATUSES.includes(v) ? v : ''; };   // guides saved as Built read as Final
// Clickable on a card or row (Master Vault): opens the same status menu as a resource's status pill.
const statusPill = (ht) => {
    const st = guideStatus(ht), color = st ? GUIDE_STATUS_COLORS[st] : 'var(--text-muted)';
    return `<span class="pill tiny" title="Click to change status" onclick="event.stopPropagation(); OL.openGuideStatusMenu(event, '${esc(ht.id)}')" style="background:${st ? color + '22' : 'transparent'}; color:${color}; border:1px solid ${st ? color + '44' : 'var(--line)'}; font-size:8px; font-weight:bold; padding:2px 6px; cursor:pointer; white-space:nowrap; display:inline-flex; align-items:center; gap:4px;"><span style="width:7px;height:7px;border-radius:50%;background:${color};"></span>${esc(st || 'No status')}</span>`;
};
// The status dot and name. In the Vault, and on a project's own guides, it opens the status menu; on a master guide shown in a
// project it is the master's status, read-only (change it in the Vault).
const guideStatusHtml = (ht, editable) => {
    const st = guideStatus(ht), c = st ? GUIDE_STATUS_COLORS[st] : 'var(--text-muted)';
    return `<span style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-dim);white-space:nowrap;${editable ? 'cursor:pointer;' : ''}" title="${editable ? 'Click to change status' : 'Status set on the master guide'}"
        data-guide-status="${esc(ht.id)}" ${editable ? `onclick="event.stopPropagation(); OL.openGuideStatusMenu(event, '${esc(ht.id)}')"` : ''}>${guideStatusInner(ht)}</span>`;
};
export function openGuideStatusMenu(event, htId) {
    const ht = (state.master.howToLibrary || []).find((h) => String(h.id) === String(htId))
        || ((getActiveClient()?.projectData?.localHowTo) || []).find((h) => String(h.id) === String(htId));
    if (!ht) throw new Error(`Guide ${htId} not found.`);
    const cur = guideStatus(ht), popover = OL.createPopoverContainer(event);
    const btn = (value, label, color) => `<button class="btn tiny soft" style="display:flex; align-items:center; gap:8px; width:100%; text-align:left; justify-content:flex-start; padding:6px 8px; ${cur === value ? 'border:1px solid var(--accent); background:rgba(var(--accent-rgb),0.1);' : ''}" onclick="OL.setGuideStatus('${esc(htId)}', '${esc(value)}'); OL.closePopoverDropdown();"><span style="width:8px; height:8px; border-radius:50%; background:${color}; flex-shrink:0;"></span><span style="flex:1;">${esc(label)}</span>${cur === value ? '<i data-lucide="check" style="width:12px;height:12px;color:var(--accent);"></i>' : ''}</button>`;
    popover.innerHTML = `<div class="tiny bold uppercase muted" style="margin-bottom:6px; padding:2px 4px;">Update Status</div><div style="display:grid; gap:4px; max-height:260px; overflow-y:auto;">${btn('', 'No status', 'var(--text-muted)')}${GUIDE_STATUSES.map((n) => btn(n, n, GUIDE_STATUS_COLORS[n])).join('')}</div>`;
    if (window.lucide) window.lucide.createIcons();
}
// The label inside a status dot (the dot and the name), so it can be redrawn in place.
// The folder tag, same look as the folder tag on a resource: the category, then the sub-category.
const guideFolderTag = (ht) => {
    const cat = String(ht.category || '').trim(), sub = String(ht.subCategory || '').trim();
    if (!cat && !sub) return '';
    return `<span title="Category${sub ? ' / sub-category' : ''}" style="display:inline-flex;align-items:center;gap:4px;font-size:11px;padding:2px 8px;border-radius:20px;border:1px solid var(--line);color:var(--text-muted);white-space:nowrap;line-height:1.4;max-width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;"><i data-lucide="folder" style="width:11px;height:11px;"></i>${esc([cat, sub].filter(Boolean).join(' / '))}</span>`;
};
const guideStatusInner = (ht) => { const st = guideStatus(ht), c = st ? GUIDE_STATUS_COLORS[st] : 'var(--text-muted)'; return `<span style="width:7px;height:7px;border-radius:50%;background:${c};"></span>${esc(st || 'No status')}`; };
function repaintGuideStatus(ht) {
    document.querySelectorAll('[data-guide-status]').forEach((el) => { if (el.getAttribute('data-guide-status') === String(ht.id)) el.innerHTML = guideStatusInner(ht); });
}
// Changes the status right on the card or row (instant), then saves in the background. If the save fails the old status comes
// back and the error is shown and raised, so the screen never claims a status that was not stored.
export async function setGuideStatus(htId, value) {
    if (value && !GUIDE_STATUSES.includes(value)) throw new Error(`Unknown status: ${value}`);
    const client = getActiveClient();
    const ht = (state.master.howToLibrary || []).find((h) => String(h.id) === String(htId))
        || ((client && client.projectData && client.projectData.localHowTo) || []).find((h) => String(h.id) === String(htId));
    if (!ht) throw new Error(`Guide ${htId} not found.`);
    const prev = { status: ht.status, updatedAt: ht.updatedAt, updatedBy: ht.updatedBy };
    ht.status = value;
    ht.updatedAt = new Date().toISOString();
    ht.updatedBy = OL.getCurrentUserName ? OL.getCurrentUserName() : 'Sphynx Team';
    repaintGuideStatus(ht);
    // the list only needs redrawing when what is shown depends on the status
    if (howToGroup === 'status' || howToThen === 'status' || howToStatusFilter) rerunHowToSearch();
    try {
        await OL.persist();
    } catch (e) {
        Object.assign(ht, prev);
        repaintGuideStatus(ht);
        alert(`The status could not be saved: ${e.message || e}`);
        throw e;
    }
}
// Filters / View panel state (matches the resource library): kept while the person moves around the app
let howToCategory = '', howToSource = '', howToGroup = (() => { try { const v = localStorage.getItem('ol_howto_group'); return ['category', 'subcategory', 'visibility', 'status', 'none'].includes(v) ? v : 'category'; } catch (e) { return 'category'; } })(), howToPanel = '';
let howToShowArchived = false;   // archived guides are hidden from the library unless this is on
const listedGuides = (guides) => (howToShowArchived ? guides : guides.filter((ht) => !ht.isArchived));
const isLocalGuide = (ht) => String(ht.id).includes('local');
const guideCategory = (ht) => ht.category || 'General';
function filterGuides(guides) {
    if (howToCategory) guides = guides.filter((ht) => guideCategory(ht) === howToCategory);
    if (howToSource) guides = guides.filter((ht) => (howToSource === 'local') === isLocalGuide(ht));
    if (window.location.hash.startsWith('#/vault')) {
        if (howToVisibility) guides = guides.filter((ht) => guideAudience(ht) === howToVisibility);
    }
    if (howToStatusFilter) guides = guides.filter((ht) => (howToStatusFilter === 'none' ? !guideStatus(ht) : guideStatus(ht) === howToStatusFilter));
    if (howToFavsOnly && typeof OL.guideFavSet === 'function') { const favs = OL.guideFavSet(true); guides = guides.filter((ht) => favs.has(String(ht.id))); }
    const words = howToQuery.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return guides;
    return guides.filter((ht) => { const h = guideHaystack(ht); return words.every((w) => h.includes(w)); });
}
// Count tiles for the pinned bar: one per category in what is currently shown. The grouped renderer fills this in.
let howToTilesHtml = '';
let howToThen = (() => { try { const v = localStorage.getItem('ol_howto_then'); return ['none', 'category', 'subcategory', 'visibility', 'status'].includes(v) ? v : 'none'; } catch (e) { return 'none'; } })();       // second grouping level: none | subcategory | visibility | status
let howToNodeSub = '';
let howToOutlineLvl = {};
let howToNode = '';           // the group picked in the Folder tree layout
let howToOutlineOpen = {};    // which groups are open in the Outline layout
function syncHowToTiles() {
    const el = document.getElementById('howto-tiles');
    if (el) el.innerHTML = howToTilesHtml;
    if (window.lucide) window.lucide.createIcons();
}

function howToResultsHtml(all, client, isVaultView) {
    howToTilesHtml = '';
    all = listedGuides(all);
    if (!all.length) return '<div class="empty-hint" style="text-align: center; padding: 60px; opacity: 0.5;">No guides found in this library.</div>';
    const shown = filterGuides(all);
    const filtered = howToQuery.trim() || howToCategory || howToSource || howToFavsOnly || howToVisibility || howToStatusFilter || howToShowArchived;
    const count = filtered ? `<div class="small muted" style="margin-top:14px;">${shown.length} of ${all.length} guide${all.length === 1 ? '' : 's'} shown${howToQuery.trim() ? ` for "${esc(howToQuery.trim())}"` : ''}</div>` : '';
    if (!shown.length) return `${count}<div class="empty-hint" style="text-align: center; padding: 60px; opacity: 0.6;">No guides match. Try fewer filters or different words.</div>`;
    return count + renderHowToGroupedByCategory(shown, client, isVaultView);
}
function currentHowToGuides() {
    const client = getActiveClient();
    const isVaultView = window.location.hash.startsWith('#/vault');
    const master = state.master.howToLibrary || [];
    const local = (client && client.projectData.localHowTo) || [];
    return { client, isVaultView, all: isVaultView ? master : [...master.filter((ht) => isGuideVisibleInProject(ht, client)), ...local] };
}
const rerunHowToSearch = () => searchHowTo(document.getElementById('howto-search')?.value ?? howToQuery);
function paintHowToFilterBadge() {
    const n = (howToCategory ? 1 : 0) + (howToSource ? 1 : 0) + (howToVisibility ? 1 : 0) + (howToStatusFilter ? 1 : 0);
    const b = document.getElementById('howto-filter-badge');
    if (b) { b.textContent = String(n); b.style.display = n ? '' : 'none'; }
}
export function howToTogglePanel(name) {
    howToPanel = howToPanel === name ? '' : name;
    const f = document.getElementById('howto-filters-panel'), v = document.getElementById('howto-view-panel');
    if (!f || !v) throw new Error('The how-to library is not on screen.');
    f.style.display = howToPanel === 'filters' ? 'block' : 'none';
    v.style.display = howToPanel === 'view' ? 'block' : 'none';
}
export function setHowToFilter(key, value) {
    if (key === 'category') howToCategory = String(value || '');
    else if (key === 'source') howToSource = ['master', 'local'].includes(value) ? value : '';
    else if (key === 'visibility') {
        if (value && !GUIDE_AUDIENCES[value]) throw new Error(`Unknown guide visibility: ${value}`);
        howToVisibility = String(value || '');
    }
    else if (key === 'status') {
        if (value && value !== 'none' && !GUIDE_STATUSES.includes(value)) throw new Error(`Unknown guide status: ${value}`);
        howToStatusFilter = String(value || '');
    }
    else if (key === 'archived') howToShowArchived = value === 'show';
    else throw new Error(`Unknown how-to filter: ${key}`);
    paintHowToFilterBadge();
    rerunHowToSearch();
}
export function clearHowToFilters() {
    howToCategory = ''; howToSource = ''; howToVisibility = ''; howToStatusFilter = '';
    renderHowToLibrary();
}
export function setHowToLayout(mode) {
    if (!['cards', 'list', 'tree', 'outline'].includes(mode)) throw new Error(`Unknown layout: ${mode}`);
    OL.setViewMode('howto', mode);
    renderHowToLibrary();
}
export function setHowToThen(mode) {
    if (!['none', 'category', 'subcategory', 'visibility', 'status'].includes(mode)) throw new Error(`Unknown second grouping: ${mode}`);
    howToThen = mode; howToNodeSub = '';
    try { localStorage.setItem('ol_howto_then', mode); } catch (e) { /* not remembered, still applies now */ }
    renderHowToLibrary();
}
export function howToTreeSelect(cE, sE) { howToNode = decodeURIComponent(cE); howToNodeSub = decodeURIComponent(sE || ''); rerunHowToSearch(); }
export function howToOutlineToggle(cE) { const c = decodeURIComponent(cE); howToOutlineOpen[c] = !howToOutlineOpen[c]; rerunHowToSearch(); }
export function howToOutlineRow(kE, n, subsStr) {
    n = Number(n); const k = decodeURIComponent(kE), subs = String(subsStr || '').split('§§').filter(Boolean);
    howToOutlineOpen[k] = n >= 2; howToOutlineLvl[k] = n;
    if (n >= 3) subs.forEach((x) => { howToOutlineOpen[x] = true; });
    rerunHowToSearch();
}
export function howToOutlineAll(n) {
    n = Number(n); const k = OL._howToKeys || { groups: [], subs: []};
    k.groups.forEach((c) => { howToOutlineOpen[c] = n >= 2; howToOutlineLvl[c] = n; }); k.subs.forEach((c) => { howToOutlineOpen[c] = n >= 3; });
    rerunHowToSearch();
}
export function howToDotsPaint(box, n) {
    n = Number(n); [...box.children].forEach((w, i) => { const d = w.firstElementChild; d.style.background = i < n ? 'var(--text-muted)' : 'transparent'; d.style.opacity = i < n ? '.7' : '.45'; });
}
export function setHowToGroup(mode) {
    if (!['category', 'subcategory', 'visibility', 'status', 'none'].includes(mode)) throw new Error(`Unknown grouping: ${mode}`);
    howToGroup = mode;
    try { localStorage.setItem('ol_howto_group', mode); } catch (e) { /* not remembered, still applies now */ }
    renderHowToLibrary();
}
export function setHowToInternalOnly(on) {
    howToVisibility = on ? 'internal' : '';
    renderHowToLibrary();
}
export function setHowToFavsOnly(on) {
    howToFavsOnly = !!on;
    renderHowToLibrary();
}
// Every guide a project shows: the master guides shared with it plus its own.
export function guidesForClient(client) {
    const master = state.master.howToLibrary || [];
    return [...master.filter((ht) => isGuideVisibleInProject(ht, client)), ...((client && client.projectData.localHowTo) || [])];
}
export function searchHowTo(value) {
    howToQuery = String(value || '');
    const box = document.getElementById('howto-results');
    if (!box) throw new Error('The how-to library is not on screen, so the search could not run.');
    const { client, isVaultView, all } = currentHowToGuides();
    box.innerHTML = howToResultsHtml(all, client, isVaultView);
    syncHowToTiles();
    if (window.lucide) window.lucide.createIcons();
}

export function renderHowToLibrary() {
    OL.registerView(renderHowToLibrary);
    const container = document.getElementById("mainContent");
    const client = getActiveClient();
    const hash = window.location.hash;

    if (!container) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');

    const isAdmin = window.FORCE_ADMIN === true;
    const isVaultView = hash.startsWith('#/vault');

    // 1. Data Selection (Master + Project Local)
    const masterLibrary = state.master.howToLibrary || [];
    const localLibrary = (client && client.projectData.localHowTo) || [];
    
    const visibleGuides = listedGuides(isVaultView 
        ? masterLibrary 
        : [...masterLibrary.filter(ht => isGuideVisibleInProject(ht, client)), ...localLibrary]);

    const favIds = (typeof OL.guideFavSet === 'function') ? OL.guideFavSet(true) : new Set();
    const favCount = visibleGuides.filter((ht) => favIds.has(String(ht.id))).length;
    const internalCount = visibleGuides.filter((ht) => guideAudience(ht) === 'internal').length;
    const quickOn = 'background:var(--panel-soft); border:1px solid var(--accent); color:var(--accent);';
    const categories = [...new Set(visibleGuides.map(guideCategory))].sort((x, y) => x === 'General' ? 1 : y === 'General' ? -1 : x.localeCompare(y));
    const sel = (id, label, body, onchange) => `
        <div style="display:flex; flex-direction:column; gap:4px; min-width:150px; flex:1 1 150px;">
            <span class="tiny muted">${label}</span>
            <select id="${id}" class="modal-input tiny" style="width:100%;" onchange="${onchange}">${body}</select>
        </div>`;
    const filterCount = (howToCategory ? 1 : 0) + (howToSource ? 1 : 0) + (howToVisibility ? 1 : 0) + (howToStatusFilter ? 1 : 0);
    container.innerHTML = `
        <div class="lib-sticky-wrap">
        <div class="section-header" style="display: flex !important; align-items: center; gap: 12px; visibility: visible !important; opacity: 1 !important; margin-bottom:0;">
            <i data-lucide="library" style="width: 28px; height: 24px; color: var(--accent);"></i>
            <div style="flex: 1;">
                <h2 style="margin:0;">${isVaultView ? 'Master Guide Vault' : 'Project Instructions'}</h2>
                <div class="small muted">${isVaultView ? 'Global Standards' : `Custom guides for ${esc(client?.meta?.name)}`}</div>
            </div>
            
            <div class="header-actions" style="display: flex !important; gap: 10px !important; align-items: center; flex: none;">
                ${isVaultView ? `<button type="button" id="howto-internal-btn" class="btn small soft" title="Show only guides that are Internal Only" onclick="OL.setHowToInternalOnly(${howToVisibility !== 'internal'})" style="display:flex;align-items:center;gap:6px;${howToVisibility === 'internal' ? quickOn : ''}"><i data-lucide="lock" style="width:14px;height:14px;"></i> Internal Only ${internalCount ? `<span class="pill tiny">${internalCount}</span>` : ''}</button>` : ''}
                <button type="button" id="howto-favs-btn" class="btn small soft" onclick="OL.setHowToFavsOnly(!${howToFavsOnly})" style="display:flex;align-items:center;gap:6px;${howToFavsOnly ? quickOn : ''}"><i data-lucide="star" style="width:14px;height:14px;"></i> Favorites ${favCount ? `<span class="pill tiny">${favCount}</span>` : ''}</button>
                ${isVaultView && isAdmin ? `
                    <button class="btn primary" style="background: var(--accent) !important; color: black !important; font-weight: bold; display: flex; align-items: center; gap: 6px;" 
                            onclick="OL.openHowToEditorModal()">
                        <i data-lucide="plus" style="width: 14px; height: 14px;"></i> Create Master Guide
                    </button>
                ` : ''}

                ${!isVaultView ? `
                    <button class="btn small soft" style="display: flex; align-items: center; gap: 6px;" 
                            onclick="OL.openLocalHowToEditor()">
                        <i data-lucide="plus" style="width: 14px; height: 14px;"></i> Local Guide
                    </button>
                    ${isAdmin ? `
                        <button class="btn primary" style="background: var(--accent) !important; color: black !important; display: flex; align-items: center; gap: 6px;" 
                                onclick="OL.importHowToToProject()">
                            <i data-lucide="download-cloud" style="width: 14px; height: 14px;"></i> Import Master
                        </button>` : ''}
                ` : ''}
            </div>
        </div>
        <div class="card" style="padding: 14px 16px;">
            <style>
                /* Search, Filters and View share one height, padding and text size (same as the resource library) */
                #howto-toolbar .btn, #howto-toolbar #howto-search { height:32px !important; box-sizing:border-box; }
                #howto-toolbar .btn { display:inline-flex !important; align-items:center; justify-content:center; gap:6px; padding:0 14px !important; font-size:12px !important; line-height:1 !important; border-radius:8px !important; white-space:nowrap; }
            </style>
            <div id="howto-toolbar" style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                <div style="display:flex; gap:8px; flex:1 1 320px; min-width:240px; align-items:center;">
                    <i data-lucide="search" style="width:16px;height:16px;color:var(--muted);"></i>
                    <input id="howto-search" type="search" class="modal-input tiny" value="${esc(howToQuery)}" placeholder="Search guides by name, category or anything inside them" aria-label="Search guides"
                           oninput="OL.searchHowTo(this.value)" style="flex:1; width:100%;">
                </div>
                <button type="button" class="btn soft" id="howto-filters-btn" onclick="OL.howToTogglePanel('filters')">
                    <i data-lucide="sliders-horizontal" style="width:14px;height:14px;"></i> Filters <span id="howto-filter-badge" class="pill tiny" style="${filterCount ? '' : 'display:none;'}">${filterCount}</span>
                </button>
                <button type="button" class="btn soft" id="howto-view-btn" onclick="OL.howToTogglePanel('view')">
                    <i data-lucide="layers" style="width:14px;height:14px;"></i> View <i data-lucide="chevron-down" style="width:12px;height:12px;"></i>
                </button>
            </div>
            <div id="howto-filters-panel" style="display:${howToPanel === 'filters' ? 'block' : 'none'}; margin-top:14px; padding-top:14px; border-top:1px solid var(--line);">
                <div style="display:flex; gap:12px; flex-wrap:wrap; margin-bottom:12px;">
                    ${sel('howto-filter-category', 'Category', `<option value="">All categories</option>${categories.map(c => `<option value="${esc(c)}" ${howToCategory === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}`, "OL.setHowToFilter('category', this.value)")}
                    ${isVaultView ? sel('howto-filter-visibility', 'Visibility', `<option value="">All visibility</option>${Object.keys(GUIDE_AUDIENCES).map(k => `<option value="${k}" ${howToVisibility === k ? 'selected' : ''}>${GUIDE_AUDIENCES[k].label}</option>`).join('')}`, "OL.setHowToFilter('visibility', this.value)") : ''}
                    ${sel('howto-filter-status', 'Status', `<option value="">All statuses</option>${GUIDE_STATUSES.map(k => `<option value="${k}" ${howToStatusFilter === k ? 'selected' : ''}>${k}</option>`).join('')}<option value="none" ${howToStatusFilter === 'none' ? 'selected' : ''}>No status set</option>`, "OL.setHowToFilter('status', this.value)") : ''}
                    ${isVaultView ? '' : sel('howto-filter-source', 'Source', `<option value="">Master and local</option><option value="master" ${howToSource === 'master' ? 'selected' : ''}>Master guides</option><option value="local" ${howToSource === 'local' ? 'selected' : ''}>Local guides</option>`, "OL.setHowToFilter('source', this.value)")}
                </div>
                <div style="display:flex; justify-content:flex-end; gap:8px;">
                    <button type="button" class="btn tiny danger soft" onclick="OL.clearHowToFilters()" style="display:flex; align-items:center; gap:4px;"><i data-lucide="filter-x" style="width:12px; height:12px;"></i> Clear all</button>
                    <button type="button" class="btn tiny primary" onclick="OL.howToTogglePanel('')">Done</button>
                </div>
            </div>
            <div id="howto-view-panel" style="display:${howToPanel === 'view' ? 'block' : 'none'}; margin-top:14px; padding-top:14px; border-top:1px solid var(--line);">
                <div style="display:flex; gap:12px; flex-wrap:wrap;">
                    ${sel('howto-group', 'Group by', `${[['category', 'Category'], ['subcategory', 'Sub-category'], ...(isVaultView ? [['visibility', 'Visibility']] : []), ['status', 'Status'], ['none', 'No grouping']].map(([v, l]) => `<option value="${v}" ${howToGroup === v ? 'selected' : ''}>${l}</option>`).join('')}`, "OL.setHowToGroup(this.value)")}
                    ${sel('howto-then', 'Then by', `${[['none', 'Nothing'], ['category', 'Category'], ['subcategory', 'Sub-category'], ...(isVaultView ? [['visibility', 'Visibility']] : []), ['status', 'Status']].map(([v, l]) => `<option value="${v}" ${howToThen === v ? 'selected' : ''}>${l}</option>`).join('')}`, "OL.setHowToThen(this.value)")}
                    ${sel('howto-archived', 'Archived', `<option value="hide" ${howToShowArchived ? '' : 'selected'}>Hide archived</option><option value="show" ${howToShowArchived ? 'selected' : ''}>Show archived</option>`, "OL.setHowToFilter('archived', this.value)")}
                    ${sel('howto-layout', 'Layout', `<option value="cards" ${['list', 'tree', 'outline'].includes(OL.getViewMode('howto')) ? '' : 'selected'}>Cards</option><option value="list" ${OL.getViewMode('howto') === 'list' ? 'selected' : ''}>List</option><option value="tree" ${OL.getViewMode('howto') === 'tree' ? 'selected' : ''}>Folder tree + results</option><option value="outline" ${OL.getViewMode('howto') === 'outline' ? 'selected' : ''}>Outline (expand in place)</option>`, "OL.setHowToLayout(this.value)")}
                </div>
            </div>
        </div>
        <div id="howto-tiles"></div>
        </div>
        <div id="howto-results">${howToResultsHtml(visibleGuides, client, isVaultView)}</div>
    `;
    syncHowToTiles();

    // 🚀 THE REPAINT
    if (window.lucide) {
        window.lucide.createIcons();
    }
};

// Groups the how-to grid/list by ht.category (defaulting to "General" for
// anything uncategorized), sorted alphabetically with "General" last so the
// named categories lead.
function renderHowToGroupedByCategory(guides, client, isVaultView) {
    // What a guide is filed under for a given grouping: the same rule for Group by and for Then by
    const keyOf = (ht, mode) => mode === 'none' ? 'All guides'
        : mode === 'subcategory' ? (String(ht.subCategory || '').trim() || 'No sub-category')
        : (mode === 'visibility' && isVaultView) ? GUIDE_AUDIENCES[guideAudience(ht)].label
        : (mode === 'status') ? (guideStatus(ht) || 'No status')
        : (ht.category || 'General');
    const grouped = guides.reduce((acc, ht) => {
        const cat = keyOf(ht, howToGroup);
        if (!acc[cat]) acc[cat] = [];
        acc[cat].push(ht);
        return acc;
    }, {});

    const visibilityOrder = Object.values(GUIDE_AUDIENCES).map((a) => a.label);
    const statusOrder = [...GUIDE_STATUSES, 'No status'];
    const sortedCats = Object.keys(grouped).sort((a, b) => {
        if (howToGroup === 'visibility' && isVaultView) return visibilityOrder.indexOf(a) - visibilityOrder.indexOf(b);
        if (howToGroup === 'status') return statusOrder.indexOf(a) - statusOrder.indexOf(b);
        const tail = (x) => (x === 'General' || /^No /.test(x)) ? 1 : 0;
        if (tail(a) !== tail(b)) return tail(a) - tail(b);
        return a.localeCompare(b);
    });

    OL._howToCats = sortedCats;
    const isList = OL.getViewMode('howto') === 'list';
    // Same markup and sizes as a resource list row: title (11px) and sub-title (10px) on the first row with the status
    // dot at its right, the tags on the row below, and the favorite / archive / delete buttons showing on hover.
    const guideStatusDot = (ht) => guideStatusHtml(ht, isVaultView || String(ht.id).includes('local'));
    const listRow = (ht) => {
        const isLocal = String(ht.id).includes('local');
        const showStatus = !isVaultView || !isLocal;
        return `
        <div class="res-hoverable" style="position:relative;display:flex;align-items:center;gap:12px;padding:10px 34px 10px 14px;
                    background:var(--panel-soft);border:1px solid var(--panel-border);
                    border-radius:10px;cursor:pointer;transition:border-color 0.2s;
                    opacity:${ht.isArchived ? '0.5' : '1'};"
             onclick="OL.openGuideEditor('${ht.id}')"
             onmouseover="this.style.borderColor='var(--accent)'"
             onmouseout="this.style.borderColor='var(--panel-border)'">
            <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;">
                <div style="display:flex;align-items:center;gap:12px;">
                    <div style="flex:1;min-width:0;">
                        <div style="font-weight:600;font-size:11px;line-height:1.3;word-break:break-word;">${esc(ht.name||'Untitled Guide')}</div>
                        ${ht.summary ? `<div style="font-size:10px;color:var(--text-muted);margin-top:2px;">${esc(ht.summary)}</div>` : ''}
                    </div>
                    ${showStatus ? guideStatusDot(ht) : ''}
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <i data-lucide="book-open" style="width:13px;height:13px;color:var(--accent);flex-shrink:0;" title="How-to guide"></i>
                    <span class="pill tiny ${isLocal ? 'soft' : 'vault'}" style="font-size:8px;">${isLocal ? 'LOCAL' : 'MASTER'}</span>
                    ${guideFolderTag(ht)}
                    ${isVaultView && showStatus ? guideScopePill(ht) : ''}
                    ${ht.isArchived ? '<span class="pill tiny danger" style="font-size:8px;">ARCHIVED</span>' : ''}
                </div>
            </div>
            <span class="res-hover-acts" style="position:absolute;right:6px;top:0;bottom:0;display:flex;flex-direction:column;align-items:center;justify-content:space-evenly;gap:0;">
                ${OL.guideFavButtonHtml ? OL.guideFavButtonHtml(ht, 12) : ''}
                ${guideActionButtons(ht, 12)}
                <button class="card-delete-btn" style="position:static;" onclick="event.stopPropagation();OL.deleteSOP('${client?.id}','${ht.id}')">
                    <i data-lucide="x" style="width:12px;height:12px;"></i>
                </button>
            </span>
        </div>`;
    };
    const layout = OL.getViewMode('howto');
    // Second grouping level inside each group (sub-category, or visibility / status in the vault)
    const subLabel = (ht) => howToThen === 'none' ? '' : keyOf(ht, howToThen);
    const subsOf = (cat) => {
        if (howToThen === 'none' || howToThen === howToGroup) return [];
        const m = new Map(); grouped[cat].forEach((ht) => { const k = subLabel(ht); if (!k) return; (m.get(k) || m.set(k, []).get(k)).push(ht); });
        const last = (l) => /^No /.test(l) ? 1 : 0;
        const list = [...m.entries()].sort(([x], [y]) => (last(x) - last(y)) || x.localeCompare(y)).map(([label, items]) => ({ label, items }));
        return (list.length === 1 && /^No /.test(list[0].label)) ? [] : list;
    };
    OL._howToKeys = { groups: sortedCats.map((c) => 'g|' + c), subs: sortedCats.flatMap((c) => subsOf(c).map((q) => `s|${c}|${q.label}`)) };
    const itemsHtml = (items) => isList
        ? `<div style="display:flex;flex-direction:column;gap:2px;">${items.map(listRow).join('')}</div>`
        : `<div class="cards-grid">${items.map(ht => renderHowToCard(client?.id, ht, !isVaultView)).join('')}</div>`;
    const bodyHtml = (cat) => {
        const subs = subsOf(cat);
        if (!subs.length) return itemsHtml(grouped[cat]);
        return subs.map((q) => `<div style="margin-bottom:18px;"><div class="tiny muted" style="display:flex;align-items:center;gap:6px;margin-bottom:8px;"><i data-lucide="folder" style="width:12px;height:12px;"></i>${esc(q.label)} <span class="pill tiny soft" style="font-size:9px;">${q.items.length}</span></div>${itemsHtml(q.items)}</div>`).join('');
    };
    if (layout === 'tree' || layout === 'outline') {
        howToTilesHtml = '';   // the tree and the outline already show the counts
        const enc = encodeURIComponent;
        const icn = (n, sz = 14) => `<i data-lucide="${n}" style="width:${sz}px;height:${sz}px;flex-shrink:0;"></i>`;
        const dots = (max, val, call, label) => `<span data-val="${val}" onclick="event.stopPropagation()" onmouseleave="OL.howToDotsPaint(this, this.dataset.val)" role="group" aria-label="${esc(label)}" style="display:inline-flex;align-items:center;">${Array.from({ length: max }, (_, i) => `<span role="button" tabindex="0" aria-label="${esc(label)} ${i + 1}" onmouseenter="OL.howToDotsPaint(this.parentNode, ${i + 1})" onclick="${call(i + 1)}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();${call(i + 1)}}" style="width:16px;height:22px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;"><span style="width:7px;height:7px;border-radius:50%;pointer-events:none;border:1px solid var(--text-muted);background:${i < val ? 'var(--text-muted)' : 'transparent'};opacity:${i < val ? .7 : .45};"></span></span>`).join('')}</span>`;
        if (layout === 'tree') {
            const cur = sortedCats.includes(howToNode) ? howToNode : '';
            const subs = cur ? subsOf(cur) : [];
            const curSub = subs.some((q) => q.label === howToNodeSub) ? howToNodeSub : '';
            const row = (label, n, depth, on, click, lead) => `<div onclick="${click}" class="is-clickable" style="display:flex;align-items:center;gap:6px;padding:6px 8px 6px ${8 + depth * 16}px;border-radius:8px;font-size:12px;${on ? 'background:rgba(var(--accent-rgb),0.12);color:var(--accent);font-weight:600;' : ''}">${lead}<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(label)}</span><span class="tiny muted" style="font-weight:400;">${n}</span></div>`;
            const rows = [row('All guides', guides.length, 0, !cur, "OL.howToTreeSelect('','')", icn('layers', 13))];
            sortedCats.forEach((c) => {
                rows.push(row(c, grouped[c].length, 0, cur === c && !curSub, `OL.howToTreeSelect('${enc(c)}','')`, icn('folder', 13)));
                if (c === cur) subs.forEach((q) => rows.push(row(q.label, q.items.length, 1, curSub === q.label, `OL.howToTreeSelect('${enc(c)}','${enc(q.label)}')`, icn('folder', 13))));
            });
            const items = cur ? (curSub ? subs.find((q) => q.label === curSub).items : grouped[cur]) : sortedCats.flatMap((c) => grouped[c]);
            const crumb = ['All guides', cur, curSub].filter(Boolean);
            return `<div style="display:flex;gap:16px;align-items:flex-start;margin-top:20px;margin-bottom:24px;">
                <div style="width:270px;flex-shrink:0;position:sticky;top:90px;max-height:calc(100vh - 120px);overflow:auto;border:1px solid var(--line);border-radius:14px;padding:8px;display:flex;flex-direction:column;gap:2px;background:var(--panel-soft);">${rows.join('')}</div>
                <div style="flex:1;min-width:0;"><div class="tiny muted" style="margin-bottom:12px;">${crumb.map((x, i) => i === crumb.length - 1 ? `<b style="color:var(--text);">${esc(x)}</b>` : esc(x)).join(' / ')} &middot; ${items.length} guide${items.length === 1 ? '' : 's'}</div>
                <div style="display:flex;flex-direction:column;gap:2px;">${items.map(listRow).join('')}</div></div></div>`;
        }
        const open = howToOutlineOpen, K = OL._howToKeys;
        const anyOpen = K.groups.some((k) => open[k]), allG = K.groups.length && K.groups.every((k) => open[k]);
        const level = !anyOpen ? 1 : (allG ? (K.subs.every((k) => open[k]) ? 3 : (K.subs.some((k) => open[k]) ? 0 : 2)) : 0);
        const orow = (key, label, n, depth, lead, slider) => `<div onclick="OL.howToOutlineToggle('${enc(key)}')" class="is-clickable" style="display:flex;align-items:center;gap:8px;padding:9px 12px 9px ${12 + depth * 24}px;border-bottom:1px solid var(--line);font-size:12px;">${icn(open[key] ? 'chevron-down' : 'chevron-right', 12)}${lead}<span style="flex:1;min-width:0;">${esc(label)}</span>${slider}<span class="tiny muted" style="min-width:28px;text-align:right;">${n}</span></div>`;
        const rowsHtml = sortedCats.map((c) => {
            const gk = 'g|' + c, subs = subsOf(c), subKeys = subs.map((q) => `s|${c}|${q.label}`);
            let out = orow(gk, c, grouped[c].length, 0, icn('folder', 14), dots(3, !open[gk] ? 1 : Math.max(2, howToOutlineLvl[gk] || 2), (n) => `OL.howToOutlineRow('${enc(gk)}', ${n}, '${esc(subKeys.join('§§')).replace(/'/g, '&#39;')}')`, `Expand ${c}`));
            if (open[gk]) {
                if (!subs.length) out += `<div style="padding:4px 12px 8px 36px;display:flex;flex-direction:column;gap:2px;">${grouped[c].map(listRow).join('')}</div>`;
                else subs.forEach((q) => {
                    const qk = `s|${c}|${q.label}`;
                    out += orow(qk, q.label, q.items.length, 1, icn('folder', 13), dots(2, open[qk] ? 2 : 1, (n) => `OL.howToOutlineRow('${enc(qk)}', ${n}, '')`, `Expand ${q.label}`));
                    if (open[qk]) out += `<div style="padding:4px 12px 8px 60px;display:flex;flex-direction:column;gap:2px;">${q.items.map(listRow).join('')}</div>`;
                });
            }
            return out;
        }).join('');
        return `<div style="margin-top:20px;">
            <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;"><span class="tiny muted">Expand all</span>${dots(3, level, (n) => `OL.howToOutlineAll(${n})`, 'Expand every level')}<span class="tiny muted">${['Mixed', 'All closed', 'Groups open', 'Groups and sub-groups open'][level]}</span></div>
            <div style="border:1px solid var(--line);border-radius:14px;overflow:hidden;margin-bottom:24px;background:var(--panel-soft);">${rowsHtml}</div></div>`;
    }
    return `
        <div class="howto-categories-wrapper" style="margin-top:20px;">
            ${sortedCats.map((cat, ci) => `
                <div id="howto-cat-${ci}" class="resource-group" style="margin-bottom: 32px; scroll-margin-top: 90px;">
                    <div style="display:flex; align-items:center; gap:8px; border-bottom: 1px solid var(--accent); padding-bottom: 8px; margin-bottom:15px;">
                        <i data-lucide="folder" style="width:16px; height:16px; color: var(--accent);"></i>
                        <h3 style="margin:0; font-size: 13px; text-transform: uppercase; color: var(--accent); letter-spacing: 0.1em;">${esc(cat)}</h3>
                        <span class="pill tiny soft" style="font-size:9px;">${grouped[cat].length}</span>
                    </div>
                    ${bodyHtml(cat)}
                </div>
            `).join('')}
        </div>
    `;
}

// ---- GUIDE VISIBILITY ----------------------------------------------------
// Who can see a master guide. Two independent switches, shown as one status:
//   Internal Only          scope 'internal', not partner-shared   (the default for every new guide)
//   Visible to Clients     scope 'global'                         every client project, including a partner's clients
//   Shared with Partners   partnerShared: true                    partner projects only
//   Clients & Partners     both of the above
// Partners are NOT covered by "Visible to Clients": a guide only reaches a partner when it is marked Shared
// with Partners. (Guides from before scope existed, shared straight to a project through sharedMasterIds,
// stay visible in that project until someone sets their audience.)
export function isGuideClientFacing(guide) {
    return guide?.scope === 'global';
}
export function isGuideSharedWithPartners(guide) {
    return guide?.partnerShared === true;
}
export function isGuideVisibleInProject(guide, client) {
    if (!guide) return false;
    if (guide.isArchived) return false;   // archived guides are not shown in any project (the Vault library can still list them)
    if ((client?.projectData?.localHowTo || []).some(h => h.id === guide.id)) return true;

    // A partner logged in sees Shared-with-Partners guides everywhere they work, including their clients' projects.
    if (window.IS_GUEST === true && state.loginIsPartner === true && guide.partnerShared === true) return true;

    // A partner's own project only gets guides shared with partners.
    if (client?.meta?.status === 'Partner') {
        if (guide.partnerShared === true) return true;
        if (guide.scope === undefined || guide.scope === null) return (client.sharedMasterIds || []).includes(guide.id);
        return false;
    }

    if (guide.scope === 'global') return true;
    if (guide.scope === 'internal') return false;
    return (client?.sharedMasterIds || []).includes(guide.id);
}
// Master guides for the current context: all of them in the Vault, only visible ones in a project.
export function masterGuidesFor(client) {
    const all = (state.master.howToLibrary || []).filter(g => !g.isArchived);
    if (window.location.hash.startsWith('#/vault')) return all;
    return all.filter(g => isGuideVisibleInProject(g, client));
}
// Any guide by id, master or this project's local ones.
export function findGuide(id, client) {
    return (state.master.howToLibrary || []).find(g => g.id === id)
        || (client?.projectData?.localHowTo || []).find(g => g.id === id) || null;
}

const GUIDE_AUDIENCES = {
    internal: { icon: 'lock',      label: 'Internal Only',      help: 'Only Sphynx staff can see it.' },
    clients:  { icon: 'globe',     label: 'Visible to Clients', help: 'Every client project, including the clients of partners. Partners themselves do not see it.' },
    partners: { icon: 'handshake', label: 'Shared with Partners', help: 'Partner projects only. Clients do not see it.' },
    both:     { icon: 'users',     label: 'Clients & Partners', help: 'Everyone above.' }
};
function guideAudience(ht) {
    const c = isGuideClientFacing(ht), p = isGuideSharedWithPartners(ht);
    return c && p ? 'both' : c ? 'clients' : p ? 'partners' : 'internal';
}

// Click the status pill: choose who can see a master guide (affects every project).
export function toggleGuideScope(htId, event) {
    if (event) event.stopPropagation();
    if (!(window.FORCE_ADMIN === true || state.adminMode === true || state.teamMemberMode === true)) return;
    const ht = (state.master.howToLibrary || []).find(g => g.id === htId);
    if (!ht) return;
    const cur = guideAudience(ht);

    openModal(`
        <div class="modal-head">
            <div class="modal-title-text">Who can see "${esc(ht.name || 'this guide')}"?</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        </div>
        <div class="modal-body" style="display:flex; flex-direction:column; gap:8px;">
            ${Object.entries(GUIDE_AUDIENCES).map(([key, a]) => `
                <button class="btn ${key === cur ? 'primary' : 'soft'}" style="text-align:left; display:flex; align-items:flex-start; gap:10px; padding:10px 12px;"
                        onclick="OL.setGuideAudience('${esc(htId)}', '${key}')">
                    <i data-lucide="${a.icon}" style="width:16px;height:16px;flex-shrink:0;margin-top:2px;"></i>
                    <span><b>${a.label}</b>${key === cur ? ' (current)' : ''}<br><span class="tiny muted">${a.help}</span></span>
                </button>`).join('')}
            <p class="tiny muted" style="margin:4px 0 0;">Taking a guide away from a group also removes it from any project of theirs it was shared to directly. Existing links on tasks stay saved but are hidden.</p>
        </div>`);
    if (window.lucide) window.lucide.createIcons();
}

export function setGuideAudience(htId, audience) {
    if (!(window.FORCE_ADMIN === true || state.adminMode === true || state.teamMemberMode === true)) return;
    const ht = (state.master.howToLibrary || []).find(g => g.id === htId);
    if (!ht || !GUIDE_AUDIENCES[audience]) return;

    const toClients = audience === 'clients' || audience === 'both';
    const toPartners = audience === 'partners' || audience === 'both';

    ht.scope = toClients ? 'global' : 'internal';
    if (toPartners) ht.partnerShared = true; else delete ht.partnerShared;

    // A group that no longer sees the guide also loses any direct share of it to their projects.
    Object.values(state.clients || {}).forEach(c => {
        const isPartnerProject = c.meta?.status === 'Partner';
        const stillSees = isPartnerProject ? toPartners : toClients;
        if (!stillSees && (c.sharedMasterIds || []).includes(htId)) {
            c.sharedMasterIds = c.sharedMasterIds.filter(id => id !== htId);
            if (OL.markClientDirty) OL.markClientDirty(c.id);
        }
    });

    persist();
    if (typeof OL.closeModal === 'function') OL.closeModal();
    if (document.getElementById('ge-shell')) openGuideEditor(htId);
    else renderHowToLibrary();
}

function guideScopePill(ht, { clickable = true } = {}) {
    const key = guideAudience(ht);
    const a = GUIDE_AUDIENCES[key];
    return `<span class="pill tiny ${key === 'internal' ? 'soft' : 'accent'}"
                  style="font-size:8px; display:inline-flex; align-items:center; gap:4px; ${clickable ? 'cursor:pointer;' : ''}"
                  ${clickable ? `title="Click to change who can see this guide" onclick="OL.toggleGuideScope('${ht.id}', event)"` : ''}>
                <i data-lucide="${a.icon}" style="width:10px; height:10px;"></i>
                ${a.label}
            </span>`;
}

// 2. RENDER HOW TO CARDS
export function renderHowToCard(clientId, ht, isClientView) {
    const client = state.clients[clientId];
    const isAdmin = window.FORCE_ADMIN === true;
    const isVaultView = window.location.hash.includes('vault');
    const isLocal = String(ht.id).includes('local');
    const isMaster = !isLocal;
    const canDelete = isAdmin || isLocal;
    const isShared = client?.sharedMasterIds?.includes(ht.id);
    const st = guideStatus(ht), stColor = st ? GUIDE_STATUS_COLORS[st] : 'var(--text-muted)';
    // Same build as a resource card: title on its own row, tags under it, a footer row with the status dot, and the
    // favorite / duplicate / archive / delete buttons in a small menu at the top right that shows on hover.
    return `
        <div class="card is-clickable res-hoverable hover-trigger ${isMaster ? (isShared ? 'is-shared' : 'is-private') : 'is-local'}"
             style="opacity:${ht.isArchived ? '0.5' : '1'}; padding:12px; position:relative; display:flex; flex-direction:column; justify-content:space-between; gap:10px;"
             onclick="OL.openGuideEditor('${ht.id}')">
            <div class="card-header" style="display:flex; flex-direction:column; align-items:stretch; gap:6px;">
                <div style="display:flex; align-items:center; gap:8px; min-width:0; padding-right:26px;">
                    <span style="font-size:10px; color:var(--text-muted);">${isMaster ? 'Master' : 'Local'}</span>
                </div>
                <div style="min-width:0; padding-right:26px;">
                    <div class="card-title ht-card-title-${ht.id}" style="font-family:inherit !important; font-weight:600 !important; font-size:11px !important; line-height:1.35; word-break:break-word; white-space:normal;">${esc(ht.name || 'Untitled Guide')}</div>
                </div>
                <div class="card-actions res-hover-acts" style="display:flex; flex-direction:column; align-items:center; gap:3px; position:absolute; top:6px; right:6px; padding:4px 3px; border-radius:8px; background:var(--panel-soft); border:1px solid var(--line); z-index:2;">
                    ${(isLocal && client?.meta?.status === 'Partner') ? `<button class="card-delete-btn" style="position:static; padding:2px;" title="Push to a client" onclick="event.stopPropagation(); OL.openPushLocalItemToClientModal('howto', '${ht.id}')"><i data-lucide="send" style="width:12px;height:12px;"></i></button>` : ''}
                    ${OL.guideFavButtonHtml ? OL.guideFavButtonHtml(ht, 12) : ''}
                    ${canDelete ? guideActionButtons(ht, 12) : ''}
                    ${canDelete ? `<button class="card-delete-btn" style="position:static; padding:2px;" title="${isVaultView ? 'Delete Master Source' : (isMaster ? 'Remove from Client View' : 'Delete Permanently')}" onclick="event.stopPropagation(); OL.deleteSOP('${clientId}', '${ht.id}')"><i data-lucide="x" style="width:12px;height:12px;"></i></button>` : ''}
                </div>
            </div>
            <div class="card-badges" style="display:flex; flex-wrap:wrap; align-items:center; gap:6px;">
                ${ht.isArchived ? '<span style="font-size:11px;padding:2px 8px;border-radius:20px;background:rgba(239,68,68,0.1);color:#ef4444;border:1px solid rgba(239,68,68,0.3);">Archived</span>' : ''}
                ${guideFolderTag(ht)}
                ${!isClientView && isMaster ? guideScopePill(ht) : ''}
            </div>
            ${ht.summary ? `<div style="font-size:10px; color:var(--text-muted); display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${esc(ht.summary)}</div>` : ''}
            <div class="card-body" style="margin-top:auto; padding-top:8px; border-top:1px solid var(--line); display:flex; flex-wrap:wrap; align-items:center; gap:6px 12px; font-size:11px; color:var(--text-muted);">
                <i data-lucide="book-open" style="width:14px;height:14px;color:var(--accent);" title="How-to guide"></i>
                ${(!isVaultView || isMaster) ? guideStatusHtml(ht, isVaultView || isLocal) : ''}
            </div>
        </div>
    `;
}

export function openGuideEditor(htId, draftObj = null) {
    const mainArea = document.getElementById('mainContent');
    if (!mainArea) return;

    document.body.classList.add('is-visualizer');
    mainArea.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;padding:0;';

    const hash = window.location.hash;
    const isVaultMode = hash.includes('vault');
    const client = getActiveClient();

    // 1. Resolve guide
    let ht = draftObj;
    if (!ht) ht = (state.master.howToLibrary || []).find(h => h.id === htId);
    if (!ht && client) ht = (client.projectData.localHowTo || []).find(h => h.id === htId);
    if (!ht) return;

    // 2. Migrate legacy content to blocks
    if (!ht.blocks) {
        ht.blocks = [];
        if (ht.content && ht.content.trim()) {
            ht.blocks.push({
                id: 'blk-' + Date.now(),
                type: 'text',
                data: { html: ht.content }
            });
        }
        // don't delete ht.content yet — keep as fallback
    }

    const isAdmin = window.FORCE_ADMIN === true;
    const isLocal = String(ht.id).includes('local');
    const canEdit = isAdmin || isLocal || String(htId).startsWith('draft');

    OL._ge = { htId: ht.id, canEdit };

    mainArea.innerHTML = `
        <div id="ge-shell" style="display:flex;flex-direction:column;height:100%;overflow:hidden;background:var(--bg);">

            <!-- TOPBAR -->
            <div id="ge-topbar" style="
                display:flex;align-items:center;gap:10px;
                padding:10px 20px;flex-shrink:0;
                background:var(--panel);border-bottom:1px solid var(--panel-border);
                min-height:56px;">

                <button class="fv-btn" onclick="OL.closeGuideEditor()" style="gap:6px;">
                    <i data-lucide="arrow-left" style="width:13px;height:13px;"></i>
                    Back
                </button>

                <div style="width:1px;height:20px;background:var(--panel-border);"></div>

                <i data-lucide="book-open" style="width:16px;height:16px;color:var(--accent);flex-shrink:0;"></i>
                <input type="text"
                       id="ge-title-input"
                       value="${esc(ht.name || '')}"
                       placeholder="Guide title..."
                       ${!canEdit ? 'readonly' : ''}
                       style="background:transparent;border:none;outline:none;font-size:16px;
                              font-weight:700;color:var(--text-main);flex:1;font-family:inherit;"
                       onblur="OL._geSaveField('name', this.value)">

                <div style="flex:1;"></div>

                ${!isLocal && !String(ht.id).startsWith('draft') && (isAdmin || state.adminMode === true || state.teamMemberMode === true)
                    ? `<select class="fvi-input" title="Guide status" style="width:auto; padding:4px 8px; font-size:11px;" onchange="OL.handleHowToSave('${ht.id}', 'status', this.value)">
                           <option value="" ${guideStatus(ht) ? '' : 'selected'}>No status</option>
                           ${GUIDE_STATUSES.map((st) => `<option value="${st}" ${guideStatus(ht) === st ? 'selected' : ''}>${st}</option>`).join('')}
                       </select>` + guideScopePill(ht) : ''}

                ${canEdit && !String(ht.id).startsWith('draft') ? `
                    ${ht.isArchived ? '<span class="pill tiny danger" style="font-size:9px;">ARCHIVED</span>' : ''}
                    <button class="fv-btn" onclick="OL.duplicateGuide('${ht.id}')" title="Make a copy of this guide" style="gap:6px;">
                        <i data-lucide="copy" style="width:13px;height:13px;"></i> Duplicate
                    </button>
                    <button class="fv-btn" onclick="OL.toggleArchiveGuide('${ht.id}')" title="${ht.isArchived ? 'Bring this guide back' : 'Hide this guide without deleting it'}" style="gap:6px;">
                        <i data-lucide="${ht.isArchived ? 'archive-restore' : 'archive'}" style="width:13px;height:13px;"></i> ${ht.isArchived ? 'Unarchive' : 'Archive'}
                    </button>
                ` : ''}

                ${canEdit ? `
                    <div style="position:relative;">
                        <button class="fv-btn" id="ge-add-block-btn"
                                onclick="OL._geToggleBlockMenu()"
                                style="gap:6px;background:var(--accent);color:#000;border-color:var(--accent);font-weight:700;">
                            <i data-lucide="plus" style="width:13px;height:13px;"></i>
                            Add Block
                        </button>
                        <div id="ge-block-menu" style="
                            display:none;position:absolute;top:calc(100% + 6px);right:0;
                            background:var(--panel);border:1px solid var(--panel-border);
                            border-radius:10px;padding:6px;z-index:100;min-width:180px;
                            box-shadow:0 8px 24px rgba(0,0,0,0.3);">
                            ${[
                                { type:'header',    icon:'heading',      label:'Header' },
                                { type:'text',      icon:'align-left',   label:'Text / HTML' },
                                { type:'checklist', icon:'check-square', label:'Checklist' },
                                { type:'image',     icon:'image',        label:'Image' },
                                { type:'resource',  icon:'link',         label:'Resource Link' },
                                { type:'howto-link',icon:'book-open',    label:'Link to How-To Guide' },
                            ].map(b => `
                                <div onclick="OL._geAddBlock('${b.type}'); OL._geToggleBlockMenu();"
                                     style="display:flex;align-items:center;gap:10px;padding:9px 12px;
                                            border-radius:7px;cursor:pointer;transition:background 0.12s;"
                                     onmouseover="this.style.background='var(--panel-soft)'"
                                     onmouseout="this.style.background='transparent'">
                                    <i data-lucide="${b.icon}" style="width:13px;height:13px;color:var(--accent);flex-shrink:0;"></i>
                                    <span style="font-size:12px;font-weight:600;color:var(--text-main);">${b.label}</span>
                                </div>
                            `).join('')}
                        </div>
                    </div>
                ` : ''}

                <button class="fv-btn" onclick="OL._gePrintGuide()" style="gap:6px;">
                    <i data-lucide="printer" style="width:13px;height:13px;"></i>
                    Print
                </button>

                <button class="fv-btn" onclick="OL.closeGuideEditor()"
                        style="background:var(--panel-soft);color:var(--text-dim);">
                    <i data-lucide="x" style="width:13px;height:13px;"></i>
                </button>
            </div>

            <!-- BODY -->
            <div id="ge-body" style="display:flex;flex:1;overflow:hidden;">

                <!-- EDITOR COLUMN -->
                <div id="ge-editor" style="
                    flex:1;overflow-y:auto;padding:40px;
                    display:flex;flex-direction:column;gap:12px;
                    max-width:860px;margin:0 auto;width:100%;">

                    <!-- Summary -->
                    <input type="text"
                           placeholder="One-sentence summary..."
                           value="${esc(ht.summary || '')}"
                           ${!canEdit ? 'readonly' : ''}
                           style="background:transparent;border:none;border-bottom:1px solid var(--panel-border);
                                  outline:none;font-size:13px;color:var(--text-dim);padding:4px 0;
                                  font-family:inherit;width:100%;"
                           onblur="OL._geSaveField('summary', this.value)">

                    <div style="height:1px;background:var(--panel-border);margin:8px 0;"></div>

                    <!-- BLOCKS -->
                    <div id="ge-blocks-container" ondragover="OL._geContainerDragOver(event)" ondrop="OL._geContainerDrop(event)">
                        ${OL._geRenderAllBlocks(ht)}
                    </div>

                    ${canEdit ? `
                        <div style="position:relative;margin-top:8px;">
                            <div onmousedown="event.preventDefault(); 
                                             const m=this.nextElementSibling; 
                                             m.style.display=m.style.display==='block'?'none':'block';"
                                 style="border:1px dashed var(--panel-border);border-radius:10px;
                                        padding:20px;text-align:center;cursor:pointer;
                                        color:var(--text-muted);font-size:12px;transition:all 0.15s;"
                                 onmouseover="this.style.borderColor='var(--accent)';this.style.color='var(--accent)'"
                                 onmouseout="this.style.borderColor='var(--panel-border)';this.style.color='var(--text-muted)'">
                                <i data-lucide="plus-circle" style="width:16px;height:16px;display:block;margin:0 auto 6px;"></i>
                                Add a block
                            </div>
                            <div style="display:none;position:absolute;top:calc(100% + 6px);left:50%;
                                        transform:translateX(-50%);background:var(--panel);
                                        border:1px solid var(--panel-border);border-radius:10px;
                                        padding:6px;z-index:100;min-width:180px;
                                        box-shadow:0 8px 24px rgba(0,0,0,0.3);">
                                ${[
                                    { type:'header',    icon:'heading',      label:'Header' },
                                    { type:'text',      icon:'align-left',   label:'Text / HTML' },
                                    { type:'checklist', icon:'check-square', label:'Checklist' },
                                    { type:'image',     icon:'image',        label:'Image' },
                                    { type:'resource',  icon:'link',         label:'Resource Link' },
                                    { type:'howto-link',icon:'book-open',    label:'Link to How-To Guide' },
                                ].map(b => `
                                    <div onmousedown="event.preventDefault(); OL._geAddBlock('${b.type}'); this.closest('[style*=position]').style.display='none';"
                                         style="display:flex;align-items:center;gap:10px;padding:9px 12px;
                                                border-radius:7px;cursor:pointer;transition:background 0.12s;"
                                         onmouseover="this.style.background='var(--panel-soft)'"
                                         onmouseout="this.style.background='transparent'">
                                        <i data-lucide="${b.icon}" style="width:13px;height:13px;color:var(--accent);flex-shrink:0;"></i>
                                        <span style="font-size:12px;font-weight:600;color:var(--text-main);">${b.label}</span>
                                    </div>
                                `).join('')}
                            </div>
                        </div>
                    ` : ''}
                </div>

                <!-- RIGHT SIDEBAR (metadata) -->
                <div id="ge-sidebar" style="
                    width:260px;flex-shrink:0;
                    border-left:1px solid var(--panel-border);
                    background:var(--panel-soft);
                    overflow-y:auto;padding:20px;
                    display:flex;flex-direction:column;gap:16px;">

                    <!-- Video -->
                    <div>
                        <div style="font-size:9px;font-weight:700;text-transform:uppercase;
                                    letter-spacing:0.1em;color:var(--text-muted);margin-bottom:6px;
                                    display:flex;align-items:center;gap:5px;">
                            <i data-lucide="video" style="width:11px;height:11px;"></i> Training Video
                        </div>
                        <input type="text" class="fvi-input"
                               placeholder="Google Drive / YouTube / Loom / Vimeo URL"
                               value="${esc(ht.videoUrl || '')}"
                               ${!canEdit ? 'readonly' : ''}
                               onblur="OL._geSaveField('videoUrl', this.value); OL._geRefreshVideoPreview(this.value);">
                        <div id="ge-video-preview" style="margin-top:8px;">
                            ${ht.videoUrl ? OL.parseVideoEmbed(ht.videoUrl) : ''}
                        </div>
                    </div>

                    <!-- Category -->
                    <div>
                        <div style="font-size:9px;font-weight:700;text-transform:uppercase;
                                    letter-spacing:0.1em;color:var(--text-muted);margin-bottom:6px;
                                    display:flex;align-items:center;gap:5px;">
                            <i data-lucide="folder" style="width:11px;height:11px;"></i> Category
                        </div>
                        <div id="ge-category-wrap">${guideCategorySelectHtml(ht.category || 'General', canEdit)}</div>
                        <input type="text" id="ge-subcategory" class="fvi-input" list="ge-subcategory-list" style="width:100%;box-sizing:border-box;margin-top:6px;" placeholder="Sub-category (optional)" value="${esc(ht.subCategory || '')}" ${canEdit ? '' : 'disabled'} onchange="OL._geSaveField('subCategory', this.value.trim())">
                        <datalist id="ge-subcategory-list">${[...new Set(guidesInScope().map((g) => String(g.subCategory || '').trim()).filter(Boolean))].sort().map((x) => `<option value="${esc(x)}"></option>`).join('')}</datalist>
                    </div>

                    <!-- Related Apps -->
                    <div>
                        <div style="font-size:9px;font-weight:700;text-transform:uppercase;
                                    letter-spacing:0.1em;color:var(--text-muted);margin-bottom:6px;
                                    display:flex;align-items:center;gap:5px;">
                            <i data-lucide="smartphone" style="width:11px;height:11px;"></i> Related Apps
                        </div>
                        <div id="ge-app-pills" style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;">
                            ${OL._geRenderAppPills(ht)}
                        </div>
                        ${canEdit ? `
                            <div style="position:relative;">
                                <input type="text" class="fvi-input" placeholder="Search apps..."
                                       onfocus="OL._geFilterAppSearch('${ht.id}','')"
                                       oninput="OL._geFilterAppSearch('${ht.id}',this.value)">
                                <div id="ge-app-results" class="search-results-overlay" style="position:absolute;z-index:50;width:100%;"></div>
                            </div>
                        ` : ''}
                    </div>

                    <!-- Activity -->
                    <div style="border-top:1px solid var(--panel-border); padding-top:14px;">
                        <div style="font-size:9px;font-weight:700;text-transform:uppercase;
                                    letter-spacing:0.1em;color:var(--text-muted);margin-bottom:8px;
                                    display:flex;align-items:center;gap:5px;">
                            <i data-lucide="history" style="width:11px;height:11px;"></i> Activity
                        </div>
                        <div style="font-size:11px; color:var(--text-dim); display:flex; flex-direction:column; gap:6px;">
                            <div>
                                <div class="tiny muted" style="text-transform:uppercase; font-size:9px; letter-spacing:0.05em;">Created</div>
                                <div>${ht.createdAt ? `${esc(new Date(ht.createdAt).toLocaleDateString())} by ${esc(ht.createdBy || 'Unknown')}` : 'Not tracked yet — edit to start tracking'}</div>
                            </div>
                            <div>
                                <div class="tiny muted" style="text-transform:uppercase; font-size:9px; letter-spacing:0.05em;">Last Edited</div>
                                <div>${ht.updatedAt ? `${esc(new Date(ht.updatedAt).toLocaleDateString())} by ${esc(ht.updatedBy || 'Unknown')}` : 'Not tracked yet — edit to start tracking'}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `;

    if (window.lucide) lucide.createIcons();

    // Close block menu on outside click
    document.addEventListener('click', OL._geOutsideClick);
};

export function _geOutsideClick(e) {
    const menu = document.getElementById('ge-block-menu');
    const btn  = document.getElementById('ge-add-block-btn');
    if (menu && !menu.contains(e.target) && btn && !btn.contains(e.target)) {
        menu.style.display = 'none';
    }
};

export function closeGuideEditor() {
    document.removeEventListener('click', OL._geOutsideClick);
    document.body.classList.remove('is-visualizer');
    const mainArea = document.getElementById('mainContent');
    if (mainArea) mainArea.style.cssText = '';
    renderHowToLibrary();
};

// ── BLOCK MENU TOGGLE ──────────────────────────────
export function _geToggleBlockMenu() {
    const menu = document.getElementById('ge-block-menu');
    if (!menu) return;
    menu.style.display = menu.style.display === 'none' ? 'block' : 'none';
};

// ── SAVE FIELD ─────────────────────────────────────
// ── CATEGORY PICKER (a dropdown of the categories already in use, plus "Add new category") ──────────────
// The guides whose categories can be offered: in the Vault all of them; in a client project only that project's own guides
// and the master guides actually imported into it, so a master category does not show up until one of its guides is.
function guidesInScope() {
    const client = getActiveClient();
    const master = state.master.howToLibrary || [];
    const inVault = window.location.hash.startsWith('#/vault') || !client;
    return inVault ? master : [...master.filter((ht) => isGuideVisibleInProject(ht, client)), ...((client.projectData && client.projectData.localHowTo) || [])];
}
function guideCategoryChoices(current) {
    const all = guidesInScope().map(guideCategory);
    const seen = new Map();
    ['General', ...all, current].filter(Boolean).forEach((c) => { const k = String(c).trim().toLowerCase(); if (k && !seen.has(k)) seen.set(k, String(c).trim()); });
    return [...seen.values()].sort((a, b) => a === 'General' ? -1 : b === 'General' ? 1 : a.localeCompare(b));
}
function guideCategorySelectHtml(current, canEdit) {
    return `<select id="ge-category" class="fvi-input" style="width:100%;" ${canEdit ? '' : 'disabled'} onchange="OL.geCategoryChange(this)">
        ${guideCategoryChoices(current).map((c) => `<option value="${esc(c)}" ${c.toLowerCase() === String(current).toLowerCase() ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        ${canEdit ? '<option value="__new__">+ Add new category...</option>' : ''}
    </select>`;
}
export function geCategoryChange(selectEl) {
    if (selectEl.value !== '__new__') { OL._geSaveField('category', selectEl.value); return; }
    const wrap = document.getElementById('ge-category-wrap');
    if (!wrap) throw new Error('The guide editor is not on screen.');
    wrap.innerHTML = `<div style="display:flex; gap:6px;">
        <input type="text" id="ge-category-new" class="fvi-input" style="flex:1;" placeholder="New category name"
               onkeydown="if(event.key==='Enter'){event.preventDefault();OL.geCategoryAdd();} if(event.key==='Escape'){OL.geCategoryCancel();}">
        <button type="button" class="btn tiny primary" onclick="OL.geCategoryAdd()">Add</button>
        <button type="button" class="btn tiny soft" onclick="OL.geCategoryCancel()">Cancel</button>
    </div>`;
    document.getElementById('ge-category-new')?.focus();
}
export function geCategoryAdd() {
    const raw = String(document.getElementById('ge-category-new')?.value || '').trim();
    if (!raw) throw new Error('Type a name for the new category first.');
    const existing = guideCategoryChoices('').find((c) => c.toLowerCase() === raw.toLowerCase());
    const name = existing || raw;           // an existing spelling wins, so "billing" does not become a second "Billing"
    OL._geSaveField('category', name);
    const wrap = document.getElementById('ge-category-wrap');
    if (wrap) wrap.innerHTML = guideCategorySelectHtml(name, true);
}
export function geCategoryCancel() {
    const wrap = document.getElementById('ge-category-wrap');
    const ht = OL._geGetHt();
    if (wrap) wrap.innerHTML = guideCategorySelectHtml(ht?.category || 'General', true);
}

export function _geSaveField(field, value) {
    const { htId } = OL._ge;
    OL.handleHowToSave(htId, field, value);
};

// ── RESOLVE GUIDE ──────────────────────────────────
export function _geGetHt() {
    const { htId } = OL._ge;
    const client = getActiveClient();
    return (state.master.howToLibrary || []).find(h => h.id === htId)
        || (client?.projectData?.localHowTo || []).find(h => h.id === htId);
};

// Stamps created/last-edited metadata on the guide, then persists. Used by
// every content-editing mutation (blocks, checklist items, field edits) so
// the sidebar can show who touched it and when. createdAt/createdBy get
// backfilled retroactively on first edit for any guide that predates this.
export function _gePersist() {
    const ht = OL._geGetHt();
    if (ht) {
        const who = OL.getCurrentUserName ? OL.getCurrentUserName() : 'Sphynx Team';
        const now = new Date().toISOString();
        if (!ht.createdAt) { ht.createdAt = now; ht.createdBy = who; }
        ht.updatedAt = now;
        ht.updatedBy = who;
    }
    OL.persist();
};

// ── SAVE BLOCKS ────────────────────────────────────
export function _geSaveBlocks() {
    const ht = OL._geGetHt();
    if (!ht) return;
    OL._gePersist();
};

// ── ADD BLOCK ──────────────────────────────────────
export function _geAddBlock(type) {
    const ht = OL._geGetHt();
    if (!ht) return;
    if (!ht.blocks) ht.blocks = [];

    const id = 'blk-' + Date.now();
    const defaults = {
        text:      { html: '' },
        header:    { text: '' },
        checklist: { items: [] },
        image:     { url: '', caption: '' },
        resource:  { resourceId: null, resourceName: '', note: '' },
        'howto-link': { howToId: null, howToName: '', note: '' },
    };

    ht.blocks.push({ id, type, data: defaults[type] || {} });
    OL._gePersist();

    // Re-render just the blocks container
    const container = document.getElementById('ge-blocks-container');
    if (container) {
        container.innerHTML = OL._geRenderAllBlocks(ht);
        if (window.lucide) lucide.createIcons();
        // Focus new block
        requestAnimationFrame(() => {
            const newBlock = document.getElementById(`ge-blk-${id}`);
            if (newBlock) {
                newBlock.scrollIntoView({ behavior: 'smooth', block: 'center' });
                const input = newBlock.querySelector('textarea, input[type="text"]');
                if (input) input.focus();
            }
        });
    }
};

// ── DELETE BLOCK ───────────────────────────────────
export function _geDeleteBlock(blockId) {
    const ht = OL._geGetHt();
    if (!ht) return;
    ht.blocks = (ht.blocks || []).filter(b => b.id !== blockId);
    OL._gePersist();
    const container = document.getElementById('ge-blocks-container');
    if (container) {
        container.innerHTML = OL._geRenderAllBlocks(ht);
        if (window.lucide) lucide.createIcons();
    }
};

// ── TEXT BLOCKS: rich text, with an HTML view for anything the rich editor can't hold ──
// The rich editor keeps a small safe set of formatting (bold, italic, underline, lists, headings, quotes, links, alignment,
// text color). A guide written earlier with a table, custom styling and the like opens in the HTML view so nothing is lost.
const RICH_TAGS = new Set(['B','STRONG','I','EM','U','UL','OL','LI','BR','A','DIV','SPAN','P','H3','H4','BLOCKQUOTE','S','STRIKE','CODE','PRE']);
export function _geHtmlNeedsSource(html) {
    const raw = String(html || '');
    if (!raw.trim()) return false;
    const d = document.createElement('div');
    d.innerHTML = raw;
    return [...d.querySelectorAll('*')].some((el) => {
        if (!RICH_TAGS.has(el.tagName)) return true;
        const styles = (el.getAttribute('style') || '').split(';').map((p) => p.split(':')[0].trim().toLowerCase()).filter(Boolean);
        return styles.some((p) => p !== 'color' && p !== 'text-align');
    });
}
export function _geTextSourceMode(block) {
    const ge = (OL._ge = OL._ge || {});
    if (ge.forceRich && ge.forceRich.has(block.id)) return false;
    if (ge.forceSource && ge.forceSource.has(block.id)) return true;
    return _geHtmlNeedsSource(block.data?.html);
}
// Saves what is in a rich editor (cleaned to the safe set) - only when the person actually changed something, so merely
// clicking in and out of a block never rewrites it.
export function _geRichBlur(blockId, el) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block || !el) return;
    const before = document.createElement('div');
    before.innerHTML = block.data.html || '';
    if (before.innerHTML === el.innerHTML) return;
    const clean = typeof OL.sanitizeCommentHtml === 'function' ? OL.sanitizeCommentHtml(el.innerHTML) : el.innerHTML;
    block.data.html = clean;
    OL._gePersist();
}
export function _geToggleTextMode(blockId) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block) return;
    const ge = (OL._ge = OL._ge || {});
    ge.forceSource = ge.forceSource || new Set(); ge.forceRich = ge.forceRich || new Set();
    const goingToRich = _geTextSourceMode(block);
    // Take whatever is on screen first, so nothing typed is lost by switching.
    const srcEl = document.getElementById(`ge-src-${blockId}`);
    const richEl = document.getElementById(`ge-rt-${blockId}`);
    if (srcEl) block.data.html = srcEl.value;
    else if (richEl) _geRichBlur(blockId, richEl);
    if (goingToRich && _geHtmlNeedsSource(block.data.html)
        && !confirm("This block has HTML the rich text editor can't show, like tables or custom styling. Switching drops what it can't show. Switch anyway?")) return;
    if (goingToRich) {
        block.data.html = typeof OL.sanitizeCommentHtml === 'function' ? OL.sanitizeCommentHtml(block.data.html || '') : block.data.html;
        ge.forceSource.delete(blockId); ge.forceRich.add(blockId);
    } else {
        ge.forceRich.delete(blockId); ge.forceSource.add(blockId);
    }
    OL._gePersist();
    const container = document.getElementById('ge-blocks-container');
    if (container) { container.innerHTML = OL._geRenderAllBlocks(ht); if (window.lucide) lucide.createIcons(); }
}

// ── DRAG AND DROP: rearrange blocks by their grip ──
let _geDraggedBlockId = null;
OL._geDraggedBlockId = null;
const _geClearDropMarks = () => document.querySelectorAll('.ge-block').forEach((el) => { el.style.boxShadow = ''; });
export function _geBlockDragStart(event, blockId) {
    _geDraggedBlockId = blockId; OL._geDraggedBlockId = blockId;
    event.dataTransfer.effectAllowed = 'move';
    try { event.dataTransfer.setData('text/plain', `ge-block:${blockId}`); } catch (e) { /* some browsers need data to start a drag */ }
    const el = document.getElementById(`ge-blk-${blockId}`);
    if (el) { try { event.dataTransfer.setDragImage(el, 24, 16); } catch (e) { /* decoration only */ } setTimeout(() => { el.style.opacity = '0.45'; }, 0); }
}
export function _geBlockDragOver(event, blockId) {
    if (!_geDraggedBlockId) return;           // not a block drag (a checklist item, a file...)
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    _geClearDropMarks();
    if (blockId === _geDraggedBlockId) return;
    const el = document.getElementById(`ge-blk-${blockId}`);
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const after = (event.clientY - rect.top) > rect.height / 2;
    el.style.boxShadow = after ? '0 3px 0 0 var(--accent)' : '0 -3px 0 0 var(--accent)';
}
export function _geBlockDragLeave(event, blockId) {
    const el = document.getElementById(`ge-blk-${blockId}`);
    if (el && !el.contains(event.relatedTarget)) el.style.boxShadow = '';
}
export function _geBlockDrop(event, targetId) {
    if (!_geDraggedBlockId) return;
    event.preventDefault();
    event.stopPropagation();
    const draggedId = _geDraggedBlockId;
    const el = document.getElementById(`ge-blk-${targetId}`);
    let after = false;
    if (el) { const rect = el.getBoundingClientRect(); after = (event.clientY - rect.top) > rect.height / 2; }
    _geBlockDragEnd();
    if (!draggedId || draggedId === targetId) return;
    const ht = OL._geGetHt();
    if (!ht || !ht.blocks) return;
    const from = ht.blocks.findIndex(b => b.id === draggedId);
    if (from === -1) return;
    const [moved] = ht.blocks.splice(from, 1);
    const to = ht.blocks.findIndex(b => b.id === targetId);
    ht.blocks.splice(to === -1 ? ht.blocks.length : (after ? to + 1 : to), 0, moved);
    OL._gePersist();
    const container = document.getElementById('ge-blocks-container');
    if (container) { container.innerHTML = OL._geRenderAllBlocks(ht); if (window.lucide) lucide.createIcons(); }
}
// Dropping in the gaps between blocks, above the first or below the last still lands on the nearest block, and the
// guide scrolls when a block is dragged near the top or bottom edge of its window.
function _geNearestBlockId(event) {
    let best = null, bestD = Infinity;
    document.querySelectorAll('#ge-blocks-container .ge-block').forEach((el) => {
        const r = el.getBoundingClientRect();
        const d = event.clientY < r.top ? r.top - event.clientY : event.clientY > r.bottom ? event.clientY - r.bottom : 0;
        if (d < bestD) { bestD = d; best = el.id.replace(/^ge-blk-/, ''); }
    });
    return best;
}
function _geAutoScroll(event) {
    let el = document.getElementById('ge-blocks-container');
    while (el && el !== document.body) {
        const oy = getComputedStyle(el).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight) break;
        el = el.parentElement;
    }
    if (!el || el === document.body) return;
    const r = el.getBoundingClientRect(), edge = 60;
    if (event.clientY < r.top + edge) el.scrollTop -= 14;
    else if (event.clientY > r.bottom - edge) el.scrollTop += 14;
}
export function _geContainerDragOver(event) {
    if (!_geDraggedBlockId) return;
    _geAutoScroll(event);
    const id = _geNearestBlockId(event);
    if (id) OL._geBlockDragOver(event, id);
}
export function _geContainerDrop(event) {
    if (!_geDraggedBlockId) return;
    const id = _geNearestBlockId(event);
    if (id) OL._geBlockDrop(event, id);
}
export function _geBlockDragEnd() {
    _geDraggedBlockId = null; OL._geDraggedBlockId = null;
    _geClearDropMarks();
    document.querySelectorAll('.ge-block').forEach((el) => { el.style.opacity = ''; });
}

// ── MOVE BLOCK ─────────────────────────────────────
export function _geMoveBlock(blockId, dir) {
    const ht = OL._geGetHt();
    if (!ht || !ht.blocks) return;
    const idx = ht.blocks.findIndex(b => b.id === blockId);
    if (idx === -1) return;
    const newIdx = idx + dir;
    if (newIdx < 0 || newIdx >= ht.blocks.length) return;
    const tmp = ht.blocks[idx];
    ht.blocks[idx] = ht.blocks[newIdx];
    ht.blocks[newIdx] = tmp;
    OL._gePersist();
    const container = document.getElementById('ge-blocks-container');
    if (container) {
        container.innerHTML = OL._geRenderAllBlocks(ht);
        if (window.lucide) lucide.createIcons();
    }
};

// ── RENDER ALL BLOCKS ──────────────────────────────
export function _geRenderAllBlocks(ht) {
    const blocks = ht.blocks || [];
    if (!blocks.length) {
        return `<div style="text-align:center;padding:60px 20px;color:var(--text-muted);font-size:12px;opacity:0.6;">
            No blocks yet — click <strong>Add Block</strong> above to get started.
        </div>`;
    }
    const { canEdit } = OL._ge || {};
    const values = OL._geGuideChecklistValues(ht);
    // Editors always see every block (with a "hidden unless..." indicator
    // on conditional ones); a real viewer only ever sees blocks whose
    // condition currently evaluates true.
    const visible = canEdit ? blocks : blocks.filter(b => evaluateCondition(b.condition, values));
    return visible.map((b, i) => OL._geRenderBlock(b, i, visible.length, ht, values)).join('');
};

// Checklist blocks are the only block type with a meaningful "value" right
// now (which items are checked) — text/header/image/link blocks don't hold
// data a condition could sensibly key off of, so they're targets only, not
// sources. Keyed by block id, same shape evaluateCondition expects.
export function _geGuideChecklistValues(ht) {
    const values = {};
    (ht?.blocks || []).forEach(b => {
        if (b.type === 'checklist') {
            values[b.id] = (b.data?.items || []).filter(i => i.checked).map(i => i.id);
        }
    });
    return values;
};

// Friendly label for a checklist block when it shows up as a condition's
// "source field" option — first item's text, since blocks don't have their
// own name/title.
export function _geChecklistBlockLabel(block) {
    return (block.data?.items?.[0]?.text || 'Checklist block').slice(0, 40);
};

// ── RENDER SINGLE BLOCK ────────────────────────────
export function _geRenderBlock(block, idx, total, ht, values) {
    const { canEdit } = OL._ge || {};
    const isHiddenForViewers = block.condition && !evaluateCondition(block.condition, values || {});

    // Only checklist blocks other than this one are valid condition sources
    const possibleSources = canEdit
        ? (ht?.blocks || []).filter(b => b.type === 'checklist' && b.id !== block.id).map(b => ({ id: b.id, label: OL._geChecklistBlockLabel(b) }))
        : [];
    const hasConditionSetup = !!block.condition?.fieldId;

    const controls = canEdit ? `
        <div class="ge-block-controls" style="
            position:absolute;top:10px;right:10px;
            display:none;align-items:center;gap:4px;z-index:10;">
            
            ${possibleSources.length ? `
            <!-- Gear Icon: Opens block condition modal -->
            <button onclick="OL.openHowToBlockConditionModal('${block.id}')"
                    title="${hasConditionSetup ? 'Edit visibility condition (Active)' : 'Configure visibility condition'}"
                    style="width:24px;height:24px;border:1px solid ${hasConditionSetup ? 'var(--accent)' : 'var(--panel-border)'};
                           background:${hasConditionSetup ? 'rgba(var(--accent-rgb),0.12)' : 'var(--panel-soft)'};border-radius:5px;cursor:pointer;
                           color:${hasConditionSetup ? 'var(--accent)' : 'var(--text-dim)'};display:flex;align-items:center;justify-content:center;">
                <i data-lucide="settings" style="width:11px;height:11px;pointer-events:none;"></i>
            </button>
            ` : ''}

            <button onclick="OL._geMoveBlock('${block.id}', -1)"
                    title="Move up" ${idx === 0 ? 'disabled' : ''}
                    style="width:24px;height:24px;border:1px solid var(--panel-border);
                           background:var(--panel-soft);border-radius:5px;cursor:pointer;
                           color:var(--text-dim);display:flex;align-items:center;justify-content:center;
                           opacity:${idx === 0 ? '0.3' : '1'};">
                <i data-lucide="chevron-up" style="width:11px;height:11px;pointer-events:none;"></i>
            </button>
            <button onclick="OL._geMoveBlock('${block.id}', 1)"
                    title="Move down" ${idx === total-1 ? 'disabled' : ''}
                    style="width:24px;height:24px;border:1px solid var(--panel-border);
                           background:var(--panel-soft);border-radius:5px;cursor:pointer;
                           color:var(--text-dim);display:flex;align-items:center;justify-content:center;
                           opacity:${idx === total-1 ? '0.3' : '1'};">
                <i data-lucide="chevron-down" style="width:11px;height:11px;pointer-events:none;"></i>
            </button>
            <button onclick="OL._geDeleteBlock('${block.id}')"
                    title="Delete block"
                    style="width:24px;height:24px;border:1px solid rgba(239,68,68,0.3);
                           background:rgba(239,68,68,0.06);border-radius:5px;cursor:pointer;
                           color:#ef4444;display:flex;align-items:center;justify-content:center;">
                <i data-lucide="trash-2" style="width:11px;height:11px;pointer-events:none;"></i>
            </button>
        </div>
    ` : '';

    const inner = OL._geRenderBlockInner(block, canEdit);

    return `
        <div id="ge-blk-${block.id}"
             class="ge-block"
             style="position:relative;background:var(--panel);border:1px ${isHiddenForViewers ? 'dashed rgba(var(--accent-rgb),0.4)' : 'solid var(--panel-border)'};
                    border-radius:10px;padding:18px 20px;transition:border-color 0.15s;${isHiddenForViewers ? 'opacity:0.75;' : ''}"
             ${canEdit ? `ondragover="OL._geBlockDragOver(event,'${block.id}')" ondragleave="OL._geBlockDragLeave(event,'${block.id}')" ondrop="OL._geBlockDrop(event,'${block.id}')"` : ''}
             onmouseenter="const c=this.querySelector('.ge-block-controls'); if(c) c.style.display='flex';"
             onmouseleave="if(OL._geDraggedBlockId) return; const c=this.querySelector('.ge-block-controls'); if(c) c.style.display='none';">
            ${canEdit ? `
            <span class="ge-block-grip" draggable="true" title="Drag to reorder this block"
                  ondragstart="OL._geBlockDragStart(event,'${block.id}')" ondragend="OL._geBlockDragEnd(event)"
                  style="position:absolute;left:2px;top:10px;width:18px;height:28px;display:flex;align-items:center;justify-content:center;
                         cursor:grab;color:var(--text-muted);opacity:0.6;transition:opacity .15s;border-radius:4px;"
                  onmouseenter="this.style.opacity='1';this.style.background='var(--panel-soft)'" onmouseleave="this.style.opacity='0.6';this.style.background=''">
                <i data-lucide="grip-vertical" style="width:14px;height:14px;pointer-events:none;"></i>
            </span>` : ''}
            ${controls}
            ${isHiddenForViewers ? `<div class="tiny" style="color:var(--accent); margin-bottom:8px; display:flex; align-items:center; gap:5px;"><i data-lucide="eye-off" style="width:11px;height:11px;"></i> Hidden from viewers right now (condition not met)</div>` : ''}
            ${inner}
        </div>
    `;
};

// ── BLOCK CONDITION SETTINGS MODAL ────────────────
export function openHowToBlockConditionModal(blockId) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block) return;

    const possibleSources = (ht?.blocks || [])
        .filter(b => b.type === 'checklist' && b.id !== block.id)
        .map(b => ({ id: b.id, label: OL._geChecklistBlockLabel(b) }));

    if (!possibleSources.length) {
        alert("Add a checklist block to this guide first to set up conditional rules.");
        return;
    }

    const html = `
        <div class="modal-head" style="display:flex; justify-content:space-between; align-items:center; padding-bottom:12px; border-bottom:1px solid var(--line);">
            <div class="modal-title-text" style="font-weight:700; font-size:15px; display:flex; align-items:center; gap:8px;">
                <i data-lucide="settings" style="width:16px;height:16px;color:var(--accent);"></i>
                Block Visibility Conditions
            </div>
            <button class="btn tiny soft" onclick="OL.closeModal()">Done</button>
        </div>
        <div class="modal-body" style="padding-top:16px; min-width:320px;">
            <p class="tiny muted" style="margin-bottom:14px; line-height:1.4;">
                Show or hide this block based on whether specific checklist items in this guide are checked.
            </p>
            
            <div style="background:var(--panel-soft); padding:14px; border-radius:8px; border:1px solid var(--panel-border);">
                ${renderConditionEditor(block.condition, possibleSources, `OL._geUpdateBlockCondition('${block.id}', __PART__)`)}
            </div>
        </div>
    `;

    openModal(html);
    if (window.lucide) lucide.createIcons();
}

// ── RENDER BLOCK INNER BY TYPE ─────────────────────
export function _geRenderBlockInner(block, canEdit) {
    switch (block.type) {

        case 'text': {
            if (!canEdit) {
                return `
                    <div class="ol-richtext-view" style="font-size:13px;line-height:1.7;color:var(--text-main);">
                        ${block.data.html || '<em style="opacity:0.4;">Empty text block</em>'}
                    </div>`;
            }
            const asSource = OL._geTextSourceMode(block);
            const richOk = typeof OL.renderRichTextField === 'function';
            // The HTML / Rich text switch is part of the format menu, not floating above it: the block's hover
            // controls (settings, move, delete) sit in the block's top-right corner and used to cover it.
            const modeBtn = (label, title) => `<button type="button" class="btn tiny soft" style="padding:2px 8px;font-size:10px;font-weight:600;" title="${title}"
                    onmousedown="event.preventDefault(); OL._geToggleTextMode('${block.id}')">${label}</button>`;
            const needsSourceNote = asSource && OL._geHtmlNeedsSource(block.data.html)
                ? `<span style="font-size:10px;color:var(--text-muted);">Has HTML the rich editor can't show (tables, custom styles), so it opens as HTML.</span>` : '';
            if (asSource || !richOk) {
                return `
                    ${richOk ? `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:rgba(0,0,0,0.2);padding:4px 6px;border:1px solid var(--line);border-bottom:none;border-radius:6px 6px 0 0;">
                        ${modeBtn('Rich text', 'Back to the formatted editor')}${needsSourceNote}
                    </div>` : ''}
                    <textarea id="ge-src-${block.id}"
                        style="width:100%;min-height:100px;background:var(--panel-soft);
                               border:1px solid var(--panel-border);border-radius:${richOk ? '0 0 8px 8px' : '8px'};
                               color:var(--text-main);font-size:13px;line-height:1.6;
                               padding:10px 12px;font-family:inherit;resize:vertical;outline:none;
                               transition:border-color 0.15s;box-sizing:border-box;"
                        onfocus="this.style.borderColor='var(--accent)'"
                        onblur="this.style.borderColor='var(--panel-border)';
                                OL._geUpdateBlockData('${block.id}', {html: this.value})"
                        placeholder="Type text or paste HTML..."
                    >${esc(block.data.html || '')}</textarea>
                    <div style="font-size:9px;color:var(--text-muted);margin-top:4px;opacity:0.6;">
                        HTML view: anything is kept exactly as typed.
                    </div>`;
            }
            return OL.renderRichTextField({
                id: `ge-rt-${block.id}`, html: block.data.html || '', placeholder: 'Type your instructions...',
                minHeight: 100, grow: true, onBlur: `OL._geRichBlur('${block.id}', this)`,
                extraToolbarHtml: modeBtn('HTML', 'Edit as HTML'),
            });
        }

        case 'header':
            return `
                ${canEdit ? `
                    <input type="text"
                           value="${esc(block.data.text || '')}"
                           placeholder="Section heading..."
                           style="width:100%;background:transparent;border:none;outline:none;
                                  font-size:20px;font-weight:800;color:var(--text-main);
                                  font-family:inherit;padding:4px 0;box-sizing:border-box;"
                           onblur="OL._geUpdateBlockData('${block.id}', {text: this.value})">
                ` : `
                    <div style="font-size:20px;font-weight:800;color:var(--text-main);">
                        ${esc(block.data.text || '')}
                    </div>
                `}
            `;

        case 'checklist':
            const items = block.data.items || [];
            return `
                <div id="ge-cl-${block.id}" style="display:flex;flex-direction:column;gap:4px;">
                    ${items.map((item, i) => OL._geRenderChecklistItem(block.id, item, i)).join('')}
                </div>
                ${canEdit ? `
                    <button onclick="OL._geAddChecklistItem('${block.id}')"
                            style="display:flex;align-items:center;gap:6px;margin-top:8px;
                                   background:none;border:1px dashed var(--panel-border);
                                   border-radius:7px;padding:6px 12px;cursor:pointer;
                                   color:var(--text-muted);font-size:11px;font-family:inherit;
                                   width:100%;transition:all 0.15s;"
                            onmouseover="this.style.borderColor='var(--accent)';this.style.color='var(--accent)'"
                            onmouseout="this.style.borderColor='var(--panel-border)';this.style.color='var(--text-muted)'">
                        <i data-lucide="plus" style="width:11px;height:11px;pointer-events:none;"></i>
                        Add item
                    </button>
                ` : ''}
            `;

        case 'image':
            return `
                ${canEdit ? `
                    <div style="display:flex; gap:8px; align-items:center; margin-bottom:8px;">
                        <input type="text" class="fvi-input" id="ge-img-url-input-${block.id}" style="flex:1;"
                               placeholder="Google Drive Image URL..."
                               value="${esc(block.data.url || '')}"
                               onblur="OL._geUpdateBlockData('${block.id}', {url: this.value, caption: document.getElementById('ge-img-cap-${block.id}')?.value || ''});
                                       OL._geRefreshImageBlock('${block.id}', this.value)">
                        
                        <label class="btn tiny primary" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px; white-space:nowrap;">
                            <i data-lucide="upload-cloud" style="width:12px; height:12px;"></i> Upload to Drive
                            <input type="file" accept="image/*" style="display:none;" onchange="
                                const file = this.files[0];
                                if (file) {
                                    OL.uploadGlobalSnapshotToDrive(file).then(driveUrl => {
                                        if (driveUrl) {
                                            const input = document.getElementById('ge-img-url-input-${block.id}');
                                            if (input) input.value = driveUrl;
                                            OL._geUpdateBlockData('${block.id}', { url: driveUrl, caption: document.getElementById('ge-img-cap-${block.id}')?.value || '' });
                                            OL._geRefreshImageBlock('${block.id}', driveUrl);
                                        }
                                    });
                                }
                            ">
                        </label>
                    </div>
                ` : ''}
                <div id="ge-img-preview-${block.id}">
                    ${block.data.url ? `
                        <img src="${esc(block.data.url)}" alt=""
                             style="width:100%;border-radius:8px;border:1px solid var(--panel-border);display:block;">
                    ` : `
                        <div style="background:var(--panel-soft);border:1px dashed var(--panel-border);
                                    border-radius:8px;padding:30px;text-align:center;
                                    color:var(--text-muted);font-size:12px;">
                            <i data-lucide="image" style="width:24px;height:24px;margin-bottom:8px;display:block;margin:0 auto 8px;opacity:0.4;"></i>
                            No image URL set
                        </div>
                    `}
                </div>
                <input type="text" id="ge-img-cap-${block.id}"
                       class="fvi-input" style="margin-top:8px;"
                       placeholder="Caption (optional)..."
                       value="${esc(block.data.caption || '')}"
                       ${!canEdit ? 'readonly' : ''}
                       onblur="OL._geUpdateBlockData('${block.id}', {url: document.getElementById('ge-img-url-input-${block.id}')?.value || '${esc(block.data.url || '')}', caption: this.value})">
                ${block.data.caption ? `
                    <div style="font-size:11px;color:var(--text-muted);margin-top:4px;font-style:italic;">
                        ${esc(block.data.caption)}
                    </div>
                ` : ''}
            `;

        case 'resource':
            return `
                ${block.data.resourceId ? `
                    <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;
                                background:var(--panel-soft);border:1px solid var(--panel-border);
                                border-radius:8px;cursor:pointer;"
                         onclick="OL.openResourceModal('${block.data.resourceId}')">
                        <i data-lucide="workflow" style="width:14px;height:14px;color:var(--accent);flex-shrink:0;"></i>
                        <div style="flex:1;">
                            <div style="font-weight:600;font-size:12px;color:var(--text-main);">
                                ${esc(block.data.resourceName || 'Linked Resource')}
                            </div>
                            ${block.data.note ? `
                                <div style="font-size:10px;color:var(--text-muted);margin-top:2px;">
                                    ${esc(block.data.note)}
                                </div>
                            ` : ''}
                        </div>
                        <i data-lucide="chevron-right" style="width:13px;height:13px;color:var(--text-muted);"></i>
                        ${canEdit ? `
                            <button onclick="event.stopPropagation();OL._geUpdateBlockData('${block.id}',{resourceId:null,resourceName:'',note:''})"
                                    style="background:none;border:none;color:var(--text-muted);cursor:pointer;padding:2px;">
                                <i data-lucide="x" style="width:12px;height:12px;pointer-events:none;"></i>
                            </button>
                        ` : ''}
                    </div>
                ` : (canEdit ? `
                    <div style="position:relative;">
                        <input type="text" class="fvi-input"
                               placeholder="Search resources..."
                               onfocus="OL._geFilterResourceSearch('${block.id}', '')"
                               oninput="OL._geFilterResourceSearch('${block.id}', this.value)">
                        <div id="ge-res-results-${block.id}"
                             class="search-results-overlay"
                             style="position:absolute;z-index:50;width:100%;"></div>
                    </div>
                    <input type="text" class="fvi-input" style="margin-top:6px;"
                           placeholder="Note about this resource (optional)..."
                           id="ge-res-note-${block.id}"
                           onblur="OL._geUpdateBlockData('${block.id}', {note: this.value})">
                ` : `
                    <div style="color:var(--text-muted);font-size:12px;font-style:italic;">No resource linked.</div>
                `)}
            `;

        case 'howto-link':
            return `
                ${block.data.howToId ? `
                    <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;
                                background:var(--panel-soft);border:1px solid var(--panel-border);
                                border-radius:8px;cursor:pointer;"
                         onclick="OL.openGuideEditor('${block.data.howToId}')">
                        <i data-lucide="book-open" style="width:14px;height:14px;color:var(--accent);flex-shrink:0;"></i>
                        <div style="flex:1;">
                            <div style="font-weight:600;font-size:12px;color:var(--text-main);">
                                ${esc(block.data.howToName || 'Linked Guide')}
                            </div>
                            ${block.data.note ? `
                                <div style="font-size:10px;color:var(--text-muted);margin-top:2px;">
                                    ${esc(block.data.note)}
                                </div>
                            ` : ''}
                        </div>
                        <i data-lucide="chevron-right" style="width:13px;height:13px;color:var(--text-muted);"></i>
                        ${canEdit ? `
                            <button onclick="event.stopPropagation();OL._geUpdateBlockData('${block.id}',{howToId:null,howToName:'',note:''})"
                                    style="background:none;border:none;color:var(--text-muted);cursor:pointer;padding:2px;">
                                <i data-lucide="x" style="width:12px;height:12px;pointer-events:none;"></i>
                            </button>
                        ` : ''}
                    </div>
                ` : (canEdit ? `
                    <div style="position:relative;">
                        <input type="text" class="fvi-input"
                               placeholder="Search how-to guides..."
                               onfocus="OL._geFilterHowToLinkSearch('${block.id}', '')"
                               oninput="OL._geFilterHowToLinkSearch('${block.id}', this.value)">
                        <div id="ge-howto-link-results-${block.id}"
                             class="search-results-overlay"
                             style="position:absolute;z-index:50;width:100%;"></div>
                    </div>
                    <input type="text" class="fvi-input" style="margin-top:6px;"
                           placeholder="Note about this guide (optional)..."
                           id="ge-howto-link-note-${block.id}"
                           onblur="OL._geUpdateBlockData('${block.id}', {note: this.value})">
                ` : `
                    <div style="color:var(--text-muted);font-size:12px;font-style:italic;">No guide linked.</div>
                `)}
            `;

        default:
            return `<div style="color:var(--text-muted);font-size:12px;">Unknown block type: ${block.type}</div>`;
    }
};

// ── CHECKLIST ITEM ─────────────────────────────────
export function _geRenderChecklistItem(blockId, item, idx) {
    const { canEdit } = OL._ge || {};
    return `
        <div id="ge-cli-${item.id}" style="display:flex;align-items:center;gap:8px;
             padding:6px 8px;border-radius:7px;transition:background 0.12s;"
             ondragover="OL._geChecklistDragOver(event, '${blockId}', '${item.id}')"
             ondragleave="OL._geChecklistDragLeave(event, '${item.id}')"
             ondrop="OL._geChecklistDrop(event, '${blockId}', '${item.id}')"
             onmouseover="this.style.background='var(--panel-soft)'"
             onmouseout="this.style.background='transparent'">
            <input type="checkbox"
                   ${item.checked ? 'checked' : ''}
                   onchange="OL._geToggleChecklistItem('${blockId}', '${item.id}', this.checked)"
                   style="width:15px;height:15px;cursor:pointer;flex-shrink:0;accent-color:var(--accent);">
            ${canEdit ? `
                <span draggable="true" class="ge-cli-drag-handle" title="Drag to reorder"
                      style="cursor:grab; color:var(--text-muted); flex-shrink:0; display:flex; align-items:center;"
                      ondragstart="OL._geChecklistDragStart(event, '${blockId}', '${item.id}')">
                    <i data-lucide="grip-vertical" style="width:13px;height:13px; pointer-events:none;"></i>
                </span>
                <input type="text"
                       value="${esc(item.text || '')}"
                       placeholder="Checklist item..."
                       style="flex:1;background:transparent;border:none;outline:none;
                              font-size:13px;color:${item.checked ? 'var(--text-muted)' : 'var(--text-main)'};
                              font-family:inherit;text-decoration:${item.checked ? 'line-through' : 'none'};"
                       onblur="OL._geUpdateChecklistItem('${blockId}', '${item.id}', 'text', this.value)"
                       onkeydown="if(event.key==='Enter'){event.preventDefault();OL._geUpdateChecklistItem('${blockId}','${item.id}','text',this.value);OL._geAddChecklistItem('${blockId}');}
                                  if(event.key==='Backspace'&&this.value===''){event.preventDefault();OL._geDeleteChecklistItem('${blockId}','${item.id}');}">
                <button onclick="OL._geDeleteChecklistItem('${blockId}', '${item.id}')"
                        style="background:none;border:none;cursor:pointer;
                               color:var(--text-muted);padding:2px;opacity:0;transition:opacity 0.15s;"
                        onmouseenter="this.style.opacity='1';this.style.color='#ef4444'"
                        onmouseleave="this.style.opacity='0'">
                    <i data-lucide="x" style="width:11px;height:11px;pointer-events:none;"></i>
                </button>
            ` : `
                <span style="flex:1;font-size:13px;
                             color:${item.checked ? 'var(--text-muted)' : 'var(--text-main)'};
                             text-decoration:${item.checked ? 'line-through' : 'none'};">
                    ${esc(item.text || '')}
                </span>
            `}
        </div>
    `;
};

// ── CHECKLIST OPERATIONS ───────────────────────────
export function _geAddChecklistItem(blockId) {
    const ht = OL._geGetHt();
    if (!ht) return;
    const block = (ht.blocks || []).find(b => b.id === blockId);
    if (!block) return;
    if (!block.data.items) block.data.items = [];
    const newItem = { id: 'cli-' + Date.now(), text: '', checked: false };
    block.data.items.push(newItem);
    OL._gePersist();

    const container = document.getElementById(`ge-cl-${blockId}`);
    if (container) {
        container.innerHTML = (block.data.items || [])
            .map((item, i) => OL._geRenderChecklistItem(blockId, item, i))
            .join('');
        if (window.lucide) lucide.createIcons();
        requestAnimationFrame(() => {
            const newInput = document.getElementById(`ge-cli-${newItem.id}`)
                ?.querySelector('input[type=text]');
            if (newInput) newInput.focus();
        });
    }
};

export function _geToggleChecklistItem(blockId, itemId, checked) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    const item = (block?.data?.items || []).find(i => i.id === itemId);
    if (item) { item.checked = checked; OL._gePersist(); }

    // If anything in this guide has a condition, some other block's
    // visibility may depend on this checklist's state — full re-render to
    // reflect that. Otherwise the cheap inline style update below is enough.
    const hasConditions = (ht?.blocks || []).some(b => b.condition);
    if (hasConditions) {
        const container = document.getElementById('ge-blocks-container');
        if (container) {
            container.innerHTML = OL._geRenderAllBlocks(ht);
            if (window.lucide) lucide.createIcons();
            return;
        }
    }

    // Update styling without full re-render
    const row = document.getElementById(`ge-cli-${itemId}`);
    if (row) {
        const input = row.querySelector('input[type=text]');
        const span  = row.querySelector('span');
        const el = input || span;
        if (el) {
            el.style.color = checked ? 'var(--text-muted)' : 'var(--text-main)';
            el.style.textDecoration = checked ? 'line-through' : 'none';
        }
    }
};

export function _geUpdateChecklistItem(blockId, itemId, field, value) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    const item = (block?.data?.items || []).find(i => i.id === itemId);
    if (item) { item[field] = value; OL._gePersist(); }
};

let _geDraggedChecklistItemId = null;

export function _geChecklistDragStart(event, blockId, itemId) {
    _geDraggedChecklistItemId = itemId;
    event.dataTransfer.effectAllowed = 'move';
}

// Highlights the top or bottom edge of the row under the cursor, depending
// on which half of it you're hovering, so you can see exactly where the
// dragged item will land before you drop it.
export function _geChecklistDragOver(event, blockId, itemId) {
    event.preventDefault();
    if (!_geDraggedChecklistItemId) return;   // a whole block is being dragged, not a checklist item
    const row = document.getElementById(`ge-cli-${itemId}`);
    if (!row || itemId === _geDraggedChecklistItemId) return;
    const rect = row.getBoundingClientRect();
    const insertAfter = (event.clientY - rect.top) > rect.height / 2;
    row.style.borderTop = insertAfter ? '2px solid transparent' : '2px solid var(--accent)';
    row.style.borderBottom = insertAfter ? '2px solid var(--accent)' : '2px solid transparent';
}

export function _geChecklistDragLeave(event, itemId) {
    const row = document.getElementById(`ge-cli-${itemId}`);
    if (row) { row.style.borderTop = ''; row.style.borderBottom = ''; }
}

export function _geChecklistDrop(event, blockId, targetItemId) {
    event.preventDefault();
    const draggedId = _geDraggedChecklistItemId;
    _geDraggedChecklistItemId = null;

    const targetRow = document.getElementById(`ge-cli-${targetItemId}`);
    let insertAfter = false;
    if (targetRow) {
        const rect = targetRow.getBoundingClientRect();
        insertAfter = (event.clientY - rect.top) > rect.height / 2;
        targetRow.style.borderTop = '';
        targetRow.style.borderBottom = '';
    }

    if (!draggedId || draggedId === targetItemId) return;

    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block || !block.data.items) return;

    const items = block.data.items;
    const fromIdx = items.findIndex(i => i.id === draggedId);
    if (fromIdx === -1) return;

    const [moved] = items.splice(fromIdx, 1);
    const toIdx = items.findIndex(i => i.id === targetItemId); // recompute — may have shifted after removal
    const insertIdx = toIdx === -1 ? items.length : (insertAfter ? toIdx + 1 : toIdx);
    items.splice(insertIdx, 0, moved);
    OL._gePersist();

    const container = document.getElementById(`ge-cl-${blockId}`);
    if (container) {
        container.innerHTML = items.map((item, i) => OL._geRenderChecklistItem(blockId, item, i)).join('');
        if (window.lucide) lucide.createIcons();
    }
}

export function _geDeleteChecklistItem(blockId, itemId) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block) return;
    block.data.items = (block.data.items || []).filter(i => i.id !== itemId);
    OL._gePersist();

    const container = document.getElementById(`ge-cl-${blockId}`);
    if (container) {
        container.innerHTML = (block.data.items || [])
            .map((item, i) => OL._geRenderChecklistItem(blockId, item, i))
            .join('');
        if (window.lucide) lucide.createIcons();
    }
};

// ── UPDATE BLOCK DATA ──────────────────────────────
export function _geUpdateBlockData(blockId, newData) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block) return;
    Object.assign(block.data, newData);
    OL._gePersist();

    // Re-render just this block's inner content
    const blockEl = document.getElementById(`ge-blk-${blockId}`);
    if (blockEl) {
        const inner = blockEl.querySelector('.ge-block-inner');
        if (inner) {
            inner.innerHTML = OL._geRenderBlockInner(block, OL._ge?.canEdit);
            if (window.lucide) lucide.createIcons();
        }
    }
};

// Conditional visibility for a block — see renderConditionEditor in
// core/field-schema.js for the { fieldId, op, value } shape. A full
// re-render is needed here (not just this block) since changing which
// checklist a block depends on can change whether OTHER blocks are shown.
export function _geUpdateBlockCondition(blockId, part, value) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block) return;

    if (!block.condition) block.condition = { fieldId: '', op: 'equals', value: '' };
    block.condition[part] = value;
    if (part === 'fieldId' && !value) block.condition = null; // "(always show)" clears it entirely

    OL._gePersist();

    const container = document.getElementById('ge-blocks-container');
    if (container) {
        container.innerHTML = OL._geRenderAllBlocks(ht);
        if (window.lucide) lucide.createIcons();
    }
};

// ── IMAGE PREVIEW REFRESH ──────────────────────────
export function _geRefreshImageBlock(blockId, url) {
    const preview = document.getElementById(`ge-img-preview-${blockId}`);
    if (!preview) return;
    preview.innerHTML = url
        ? `<img src="${esc(url)}" alt="" style="width:100%;border-radius:8px;border:1px solid var(--panel-border);display:block;">`
        : `<div style="background:var(--panel-soft);border:1px dashed var(--panel-border);border-radius:8px;padding:30px;text-align:center;color:var(--text-muted);font-size:12px;">No image URL set</div>`;
};

// ── VIDEO PREVIEW REFRESH ──────────────────────────
export function _geRefreshVideoPreview(url) {
    const preview = document.getElementById('ge-video-preview');
    if (!preview) return;
    preview.innerHTML = url ? OL.parseVideoEmbed(url) : '';
};

// ── APP PILLS ──────────────────────────────────────
export function _geRenderAppPills(ht) {
    const client = getActiveClient();
    const allApps = [...(state.master.apps || []), ...(client?.projectData?.localApps || [])];
    return (ht.appIds || []).map(appId => {
        const app = allApps.find(a => a.id === appId);
        if (!app) return '';
        return `
            <span style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;
                         border-radius:99px;font-size:10px;font-weight:600;
                         background:var(--accent-glow);color:var(--accent);
                         border:1px solid rgba(56,189,248,0.3);">
                ${esc(app.name)}
                <span onclick="OL.toggleHTApp('${ht.id}','${appId}');
                               document.getElementById('ge-app-pills').innerHTML=OL._geRenderAppPills(OL._geGetHt());
                               if(window.lucide)lucide.createIcons();"
                      style="opacity:0.5;cursor:pointer;font-size:12px;line-height:1;">×</span>
            </span>
        `;
    }).join('');
};

export function _geFilterAppSearch(htId, query) {
    const listEl = document.getElementById('ge-app-results');
    if (!listEl) return;
    const q = (query || '').toLowerCase();
    const client = getActiveClient();
    const ht = OL._geGetHt();
    const currentIds = ht?.appIds || [];
    const allApps = [...(state.master.apps || []), ...(client?.projectData?.localApps || [])];
    const matches = allApps.filter(a => a.name.toLowerCase().includes(q) && !currentIds.includes(a.id));

    listEl.innerHTML = matches.slice(0, 8).map(app => `
        <div class="search-result-item"
             onmousedown="OL.toggleHTApp('${htId}','${app.id}');
                          document.getElementById('ge-app-pills').innerHTML=OL._geRenderAppPills(OL._geGetHt());
                          if(window.lucide)lucide.createIcons();
                          document.getElementById('ge-app-results').innerHTML='';">
            ${esc(app.name)}
        </div>
    `).join('') || '<div class="search-result-item" style="opacity:0.5;">No matches</div>';
};

// ── RESOURCE SEARCH ────────────────────────────────
export function _geFilterResourceSearch(blockId, query) {
    const listEl = document.getElementById(`ge-res-results-${blockId}`);
    if (!listEl) return;
    const q = (query || '').toLowerCase();
    const client = getActiveClient();
    const resources = (client?.projectData?.resources || []).filter(r =>
        !r.isArchived && r.name.toLowerCase().includes(q)
    );

    listEl.innerHTML = resources.slice(0, 8).map(res => `
        <div class="search-result-item"
             onmousedown="OL._geSetResourceBlock('${blockId}', '${res.id}', '${esc(res.name)}')">
            ${esc(res.name)}
            <span style="font-size:9px;color:var(--text-muted);margin-left:6px;">${esc(res.type || '')}</span>
        </div>
    `).join('') || '<div class="search-result-item" style="opacity:0.5;">No resources found</div>';
};

export function _geSetResourceBlock(blockId, resId, resName) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block) return;

    const note = document.getElementById(`ge-res-note-${blockId}`)?.value || '';
    block.data = { resourceId: resId, resourceName: resName, note };
    OL._gePersist();

    // Re-render just this block
    const blockEl = document.getElementById(`ge-blk-${blockId}`);
    if (blockEl) {
        blockEl.innerHTML = (OL._ge?.canEdit ? `
            <div class="ge-block-controls" style="position:absolute;top:10px;right:10px;display:none;align-items:center;gap:4px;z-index:10;">
                <button onclick="OL._geDeleteBlock('${blockId}')"
                        style="width:24px;height:24px;border:1px solid rgba(239,68,68,0.3);background:rgba(239,68,68,0.06);border-radius:5px;cursor:pointer;color:#ef4444;display:flex;align-items:center;justify-content:center;">
                    <i data-lucide="trash-2" style="width:11px;height:11px;pointer-events:none;"></i>
                </button>
            </div>
        ` : '') + OL._geRenderBlockInner(block, OL._ge?.canEdit);
        if (window.lucide) lucide.createIcons();
    }
};

// ── LINK TO ANOTHER HOW-TO GUIDE (block type: howto-link) ──
export function _geFilterHowToLinkSearch(blockId, query) {
    const listEl = document.getElementById(`ge-howto-link-results-${blockId}`);
    if (!listEl) return;
    const q = (query || '').toLowerCase();
    const currentHt = OL._geGetHt();

    const guides = (state.master.howToLibrary || []).filter(g =>
        (g.name || '').toLowerCase().includes(q) && g.id !== currentHt?.id && !g.isArchived // a guide can't link to itself
    );

    listEl.innerHTML = guides.slice(0, 8).map(g => `
        <div class="search-result-item"
             onmousedown="OL._geSetHowToLinkBlock('${blockId}', '${g.id}', '${esc(g.name)}')">
            ${esc(g.name)}
        </div>
    `).join('') || '<div class="search-result-item" style="opacity:0.5;">No guides found</div>';
};

export function _geSetHowToLinkBlock(blockId, howToId, howToName) {
    const ht = OL._geGetHt();
    const block = (ht?.blocks || []).find(b => b.id === blockId);
    if (!block) return;

    const note = document.getElementById(`ge-howto-link-note-${blockId}`)?.value || '';
    block.data = { howToId, howToName, note };
    OL._gePersist();

    const blockEl = document.getElementById(`ge-blk-${blockId}`);
    if (blockEl) {
        blockEl.innerHTML = (OL._ge?.canEdit ? `
            <div class="ge-block-controls" style="position:absolute;top:10px;right:10px;display:none;align-items:center;gap:4px;z-index:10;">
                <button onclick="OL._geDeleteBlock('${blockId}')"
                        style="width:24px;height:24px;border:1px solid rgba(239,68,68,0.3);background:rgba(239,68,68,0.06);border-radius:5px;cursor:pointer;color:#ef4444;display:flex;align-items:center;justify-content:center;">
                    <i data-lucide="trash-2" style="width:11px;height:11px;pointer-events:none;"></i>
                </button>
            </div>
        ` : '') + OL._geRenderBlockInner(block, OL._ge?.canEdit);
        if (window.lucide) lucide.createIcons();
    }
};

// ── PRINT GUIDE (styled to match printAnalysisMatrix / printScopingSheet) ──
export function _gePrintGuide() {
    const ht = OL._geGetHt ? OL._geGetHt() : null;
    if (!ht) return;

    const date = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
    const fmtStamp = (iso, who) => iso ? `${new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}${who ? ' by ' + esc(who) : ''}` : '—';

    const blockHtml = (block) => {
        switch (block.type) {
            case 'header':
                return `<div class="print-block-header">${esc(block.data.text || '')}</div>`;
            case 'text':
                return `<div class="print-block-text">${block.data.html || ''}</div>`;
            case 'checklist':
                return `<div class="print-checklist">${(block.data.items || []).map(i => `
                    <div class="print-cl-item"><span class="print-cl-box">${i.checked ? '☑' : '☐'}</span> ${esc(i.text || '')}</div>
                `).join('')}</div>`;
            case 'image':
                return `<div class="print-block-image">
                    ${block.data.url ? `<img src="${esc(block.data.url)}" alt="">` : ''}
                    ${block.data.caption ? `<div class="print-caption">${esc(block.data.caption)}</div>` : ''}
                </div>`;
            case 'resource':
                return `<div class="print-link-block"><strong>Resource:</strong> ${esc(block.data.resourceName || 'Linked Resource')}${block.data.note ? ` — ${esc(block.data.note)}` : ''}</div>`;
            case 'howto-link':
                return `<div class="print-link-block"><strong>Related Guide:</strong> ${esc(block.data.howToName || 'Linked Guide')}${block.data.note ? ` — ${esc(block.data.note)}` : ''}</div>`;
            default:
                return '';
        }
    };

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8">
<title>${esc(ht.name || 'How-To Guide')}</title>
<style>
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: 'Inter', -apple-system, sans-serif; font-size: 12px;
       color: #0f172a; background: #fff; padding: 28px 32px; }
@page { size: auto portrait; margin: 14mm 12mm; }

.print-header { display: flex; justify-content: space-between; align-items: flex-end;
                border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 20px; }
.ph-title { font-size: 22px; font-weight: 800; }
.ph-sub { font-size: 11px; color: #64748b; margin-top: 3px; }
.ph-meta { text-align: right; font-size: 10px; color: #94a3b8; }

.print-meta-bar { display: flex; gap: 24px; font-size: 9.5px; color: #64748b;
                   border-bottom: 1px solid #e2e8f0; padding-bottom: 10px; margin-bottom: 20px; }
.print-meta-bar b { color: #334155; }

.print-summary { font-size: 12px; color: #334155; font-style: italic; margin-bottom: 20px; }

.print-block-header { font-size: 17px; font-weight: 800; margin: 18px 0 8px; break-inside: avoid; }
.print-block-text { font-size: 12px; line-height: 1.65; color: #1e293b; margin-bottom: 14px; }
.print-checklist { margin-bottom: 14px; }
.print-cl-item { font-size: 12px; padding: 3px 0; display: flex; gap: 8px; }
.print-cl-box { flex-shrink: 0; }
.print-block-image { margin-bottom: 14px; break-inside: avoid; }
.print-block-image img { max-width: 100%; border: 1px solid #e2e8f0; border-radius: 6px; }
.print-caption { font-size: 10px; color: #64748b; font-style: italic; margin-top: 4px; }
.print-link-block { font-size: 11px; color: #334155; background: #f8fafc; border-left: 3px solid #0ea5e9;
                     border-radius: 0 4px 4px 0; padding: 8px 10px; margin-bottom: 14px; }
</style></head><body>
<div class="print-header">
  <div><div class="ph-title">${esc(ht.name || 'Untitled Guide')}</div><div class="ph-sub">How-To Guide${ht.category ? ' · ' + esc(ht.category) : ''}</div></div>
  <div class="ph-meta">Generated ${date}</div>
</div>
<div class="print-meta-bar">
  <div><b>Created:</b> ${fmtStamp(ht.createdAt, ht.createdBy)}</div>
  <div><b>Last Edited:</b> ${fmtStamp(ht.updatedAt, ht.updatedBy)}</div>
</div>
${ht.summary ? `<div class="print-summary">${esc(ht.summary)}</div>` : ''}
${(ht.blocks || []).map(blockHtml).join('')}
</body></html>`;

    const win = window.open('', '_blank', 'width=900,height=850');
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 600);
}

export function getProjectsSharingSOP(sopId) {
    return Object.values(state.clients || {}).filter(client => 
        (client.sharedMasterIds || []).includes(sopId)
    ).map(client => ({
        id: client.id,
        name: client.meta?.name || 'Unnamed Client'
    }));
};

export function openLocalHowToEditor() {
    const client = getActiveClient();
    if (!client) return;
    const draftId = 'draft-local-ht-' + Date.now();
    const draftHowTo = { id: draftId, name: '', summary: '', content: '', blocks: [], isDraft: true, isLocal: true };
    // Save draft first
    if (!client.projectData.localHowTo) client.projectData.localHowTo = [];
    client.projectData.localHowTo.push(draftHowTo);
    OL.openGuideEditor(draftId);
};

export function openHowToEditorModal() {
    const draftId = 'draft-ht-' + Date.now();
    const draftHowTo = { id: draftId, name: '', summary: '', content: '', blocks: [], isDraft: true };
    if (!state.master.howToLibrary) state.master.howToLibrary = [];
    state.master.howToLibrary.push(draftHowTo);
    OL.openGuideEditor(draftId);
};

export function promoteLocalSOPToMaster(localId) {
    const client = getActiveClient();
    const localSOP = client?.projectData?.localHowTo?.find(h => h.id === localId);

    if (!localSOP) return;
    if (!confirm(`Standardize "${localSOP.name}"? This will add it to the Global Vault for all future projects.`)) return;

    // 1. Create the Master Copy
    const masterId = 'ht-vlt-' + Date.now();
    const masterCopy = {
        ...JSON.parse(JSON.stringify(localSOP)), 
        id: masterId,
        scope: 'global',
        createdDate: new Date().toISOString()
    };

    // 2. Add to Global Library
    if (!state.master.howToLibrary) state.master.howToLibrary = [];
    state.master.howToLibrary.push(masterCopy);

    // 3. Remove Local copy and replace with Shared Master link
    client.projectData.localHowTo = client.projectData.localHowTo.filter(h => h.id !== localId);
    if (!client.sharedMasterIds) client.sharedMasterIds = [];
    client.sharedMasterIds.push(masterId);

    OL.persist();
    OL.closeModal();
    renderHowToLibrary(); // Refresh grid to show new status
    
    alert(`"${localSOP.name}" is now a Master Template!`);
};

export function renderHTRequirements(ht) {
    const requirements = ht.requirements || [];
    const masterFunctions = (state.master?.functions || []);
    const allGuides = (state.master.howToLibrary || []);

    return requirements.map((req, idx) => `
        <div class="dp-manager-row" style="flex-direction:column; gap:8px; background:rgba(var(--accent-rgb), 0.05); padding:12px; margin-bottom:10px; border-left:3px solid var(--accent);">
            <div style="display:flex; gap:10px; align-items:center;">
                <input type="text" class="modal-input tiny" style="flex:2;" placeholder="Action Name (e.g. Provide Login)" 
                       value="${esc(req.actionName || '')}" onblur="OL.updateHTReq('${ht.id}', ${idx}, 'actionName', this.value)">
                
                <select class="tiny-select" style="flex:1;" onchange="OL.updateHTReq('${ht.id}', ${idx}, 'targetId', this.value)">
                    <option value="">-- Target Function --</option>
                    ${masterFunctions.map(f => `<option value="${f.id}" ${req.targetId === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}
                </select>
                <button class="card-delete-btn" style="position:static;" onclick="OL.removeHTRequirement('${ht.id}', ${idx})">×</button>
            </div>
            
            <div style="display:flex; gap:10px; align-items:center;">
                <select class="tiny-select" style="flex:1;" onchange="OL.updateHTReq('${ht.id}', ${idx}, 'clientGuideId', this.value)">
                    <option value="">-- Client Helper Guide --</option>
                    ${allGuides.filter(g => g.id !== ht.id).map(g => `<option value="${g.id}" ${req.clientGuideId === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}
                </select>
                <input type="text" class="modal-input tiny" style="flex:1;" placeholder="Instructions for client..." 
                       value="${esc(req.description || '')}" onblur="OL.updateHTReq('${ht.id}', ${idx}, 'description', this.value)">
            </div>
        </div>
    `).join('') || '<div class="empty-hint">No structured requirements defined.</div>';
}

// HOW TO AND APP OVERLAP
export function toggleHTApp(htId, appId) {
    const client = getActiveClient();
    let ht = state.master.howToLibrary.find(h => h.id === htId);
    
    if (!ht && client && client.projectData.localHowTo) {
        ht = client.projectData.localHowTo.find(h => h.id === htId);
    }

    if (!ht) return;
    
    if (!ht.appIds) ht.appIds = [];
    const idx = ht.appIds.indexOf(appId);
    
    if (idx === -1) ht.appIds.push(appId);
    else ht.appIds.splice(idx, 1);
    
    OL.persist();
    OL.openGuideEditor(htId);
};

export function filterHTAppSearch(htId, query) {
    const listEl = document.getElementById("ht-app-search-results");
    if (!listEl) return;
    const q = (query || "").toLowerCase();
    const client = getActiveClient();
    
    // 1. Resolve current guide (to avoid linking to itself)
    let currentHt = state.master.howToLibrary.find(h => h.id === htId) || 
                   (client?.projectData?.localHowTo || []).find(h => h.id === htId);

    const currentAppIds = currentHt ? (currentHt.appIds || []) : [];

    // 🚀 2. THE MERGE: Combine Global Master Apps/SOPs with Local Project Apps/SOPs
    const masterApps = state.master.apps || [];
    const localApps = client?.projectData?.localApps || [];
    const allAvailableApps = [...masterApps, ...localApps];

    // 3. Filter based on query and exclude what's already linked
    const matches = allAvailableApps.filter(a => 
        a.name.toLowerCase().includes(q) && 
        !currentAppIds.includes(a.id)
    );
    
    // 4. Render results
    listEl.innerHTML = matches.map(app => `
        <div class="search-result-item" onmousedown="OL.toggleHTApp('${htId}', '${app.id}')">
            ${esc(app.name)} <span class="tiny muted">(${String(app.id).includes('local') ? 'local' : 'master'})</span>
        </div>
    `).join('') || '<div class="search-result-item muted">No matching items found</div>';
};

export function parseVideoEmbed(url) {
    if (!url) return "";
    
    // YouTube logic
    const ytMatch = url.match(/(?:https?:\/\/)?(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
    if (ytMatch) return `<iframe width="100%" height="315" src="https://www.youtube.com/embed/${ytMatch[1]}" frameborder="0" allowfullscreen></iframe>`;
    
    // Loom logic
    const loomMatch = url.match(/(?:https?:\/\/)?(?:www\.)?loom\.com\/share\/([a-zA-Z0-9]+)/);
    if (loomMatch) return `<div style="position: relative; padding-bottom: 56.25%; height: 0;"><iframe src="https://www.loom.com/embed/${loomMatch[1]}" frameborder="0" webkitallowfullscreen mozallowfullscreen allowfullscreen style="position: absolute; top: 0; left: 0; width: 100%; height: 100%;"></iframe></div>`;

    // Vimeo logic
    const vimeoMatch = url.match(/(?:https?:\/\/)?(?:www\.)?vimeo\.com\/(\d+)/);
    if (vimeoMatch) return `<iframe src="https://player.vimeo.com/video/${vimeoMatch[1]}" width="100%" height="315" frameborder="0" allow="autoplay; fullscreen" allowfullscreen></iframe>`;

    // Google Drive logic: a shared Drive video (.../file/d/ID/view, open?id=ID, uc?id=ID) plays through Drive's own /preview player.
    // The file has to be shared so the people watching can open it (for clients: "Anyone with the link" or their own access).
    const driveMatch = url.match(/drive\.google\.com\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]{10,})/)
        || url.match(/drive\.google\.com\/(?:open|uc)\?(?:[^#]*&)?id=([a-zA-Z0-9_-]{10,})/)
        || url.match(/docs\.google\.com\/file\/d\/([a-zA-Z0-9_-]{10,})/);
    if (driveMatch) return `<div style="position: relative; padding-bottom: 56.25%; height: 0;"><iframe src="https://drive.google.com/file/d/${driveMatch[1]}/preview" frameborder="0" allow="autoplay; fullscreen" allowfullscreen style="position: absolute; top: 0; left: 0; width: 100%; height: 100%;"></iframe></div>
        <div class="tiny muted" style="margin-top:6px;">If it does not play, share the file in Drive with "Anyone with the link" (or give the viewer access).</div>`;

    return `<div class="p-10 tiny warn">Unrecognized video format. Please use a Google Drive, Loom, YouTube, or Vimeo link.</div>`;
};

// Toggle a resource ID in the guide's resourceIds array
export function toggleHTResource(htId, resId) {
    const client = getActiveClient();
    
    // 🚀 THE FIX: Find the target SOP in Master OR Local
    let ht = (state.master.howToLibrary || []).find(h => h.id === htId);
    if (!ht && client && client.projectData.localHowTo) {
        ht = client.projectData.localHowTo.find(h => h.id === htId);
    }

    if (!ht) return;
    
    if (!ht.resourceIds) ht.resourceIds = [];
    const idx = ht.resourceIds.indexOf(resId);
    
    if (idx === -1) {
        ht.resourceIds.push(resId);
    } else {
        ht.resourceIds.splice(idx, 1);
    }
    
    OL.persist(); // This will now save the modified object in whichever array it lives in
    OL.openGuideEditor(htId); 
};

// Filter the master resource library for the search dropdown
export function filterHTResourceSearch(htId, query) {
    const listEl = document.getElementById("ht-resource-search-results");
    if (!listEl) return;
    const q = (query || "").toLowerCase();
    const ht = (state.master.howToLibrary || []).find(h => h.id === htId);
    
    const availableResources = (state.master.resources || []).filter(res => 
        res.name.toLowerCase().includes(q) && 
        !(ht.resourceIds || []).includes(res.id)
    );
    
    listEl.innerHTML = availableResources.map(res => `
        <div class="search-result-item" onmousedown="OL.toggleHTResource('${htId}', '${res.id}')">
            ${esc(res.name)}
        </div>
    `).join('') || '<div class="search-result-item muted">No resources found</div>';
};

// 4. HANDLE STATUS / EDITING
export function toggleSOPSharing(clientId, htId) {
    const client = state.clients[clientId];
    if (!client) return;

    const idx = client.sharedMasterIds.indexOf(htId);
    if (idx === -1) {
        client.sharedMasterIds.push(htId);
    } else {
        client.sharedMasterIds.splice(idx, 1);
    }

    OL.persist();
    renderResourceLibrary(); // Refresh view
};

// 5. HANDLE EDIT or REMOVE HOW TO

// 🚀 REAL-TIME SURGICAL SYNC
export function syncHowToName(htId, newName) {
    const cardTitles = document.querySelectorAll(`.ht-card-title-${htId}`);
    cardTitles.forEach(el => {
        el.innerText = newName;
    });
};

// UPDATED SAVE LOGIC
export function handleHowToSave(id, field, value) {
    const client = getActiveClient();
    const cleanVal = (typeof value === 'string') ? value.trim() : value;
    const isVaultMode = window.location.hash.includes('vault');
    
    // 1. Resolve Target
    let ht = state.master.howToLibrary.find(h => h.id === id);
    if (!ht && client) {
        ht = (client.projectData.localHowTo || []).find(h => h.id === id);
    }

    // 🚀 NEW: Initialize MASTER SOP if it's a new draft in the Vault
    if (!ht && isVaultMode && (id.startsWith('draft') || id.startsWith('vlt'))) {
        const newMaster = { 
            id: id, 
            name: "", 
            content: "", 
            category: "General",
            scope: "internal", // Default to internal/private
            appIds: [],
            resourceIds: []
        };
        state.master.howToLibrary.push(newMaster);
        ht = newMaster;
        renderHowToLibrary();
        console.log("🏛️ New Master SOP Initialized in Vault");
    }

    // 🚀 EXISTING: Initialize LOCAL SOP if it's a new local draft
    if (!ht && id.includes('local') && client) {
        if (!client.projectData.localHowTo) client.projectData.localHowTo = [];
        const newLocal = { 
            id: id, 
            name: "", 
            content: "", 
            category: "General",
            appIds: [],
            resourceIds: []
        };
        client.projectData.localHowTo.push(newLocal);
        ht = newLocal;
        renderHowToLibrary();
        console.log("📍 New Local SOP Initialized in Project Data");
    }

    if (ht) {
        ht[field] = cleanVal;

        // 🔒 TERMINOLOGY SYNC: If scope becomes internal, revoke client sharing
        if (field === 'scope' && cleanVal === 'internal') {
            Object.values(state.clients).forEach(c => {
                if (c.sharedMasterIds) {
                    c.sharedMasterIds = c.sharedMasterIds.filter(mid => mid !== id);
                }
            });
            console.log("🔒 Revoked sharing for internal guide.");
        }

        OL._gePersist();
        
        // 🔄 Surgical UI Sync for name
        if (field === 'name') {
            document.querySelectorAll(`.ht-card-title-${id}`).forEach(el => el.innerText = cleanVal || "New Guide");
        }
    } else {
        console.error("❌ SAVE FAILED: No SOP or Client Context found for ID:", id);
    }
};

// ---- ARCHIVE / DUPLICATE -------------------------------------------------
// Archiving hides a guide (flag ht.isArchived) without deleting it: it leaves the library unless "Show archived" is on,
// every picker, and every project. Links already made to it, and its sharing settings, are kept, so unarchiving restores it.
// Master guides are shared by every project, so only the team can archive or copy them; a project's own guide is open to
// whoever works in that project.
const canManageGuide = (ht) => String(ht.id).includes('local') || window.FORCE_ADMIN === true || state.adminMode === true || state.teamMemberMode === true;

function guideActionButtons(ht, size) {
    if (!canManageGuide(ht)) return '';
    return `
        <button class="card-delete-btn" style="position:static;" title="Duplicate" onclick="event.stopPropagation(); OL.duplicateGuide('${ht.id}')">
            <i data-lucide="copy" style="width:${size}px; height:${size}px;"></i>
        </button>
        <button class="card-delete-btn" style="position:static;" title="${ht.isArchived ? 'Unarchive' : 'Archive'}" onclick="event.stopPropagation(); OL.toggleArchiveGuide('${ht.id}')">
            <i data-lucide="${ht.isArchived ? 'archive-restore' : 'archive'}" style="width:${size}px; height:${size}px;"></i>
        </button>`;
}

// Where a guide lives, so a copy can be put in the same place.
function guideHome(htId, client) {
    const master = state.master.howToLibrary || [];
    if (master.some((g) => g.id === htId)) return { list: master, local: false };
    const local = client && client.projectData && client.projectData.localHowTo;
    if (local && local.some((g) => g.id === htId)) return { list: local, local: true };
    throw new Error(`Guide ${htId} was not found in the master library or this project.`);
}
function afterGuideChange(htId) {
    OL.persist();
    if (document.getElementById('ge-title-input') && htId) OL.openGuideEditor(htId); else renderHowToLibrary();
}

export function toggleArchiveGuide(htId) {
    const client = getActiveClient();
    const { list } = guideHome(htId, client);
    const ht = list.find((g) => g.id === htId);
    if (!canManageGuide(ht)) throw new Error('Only the team can archive a master guide.');
    if (ht.isArchived) { delete ht.isArchived; delete ht.archivedAt; }
    else { ht.isArchived = true; ht.archivedAt = new Date().toISOString(); }
    afterGuideChange(htId);
    if (typeof OL.showToast === 'function') OL.showToast(ht.isArchived ? 'Guide archived.' : 'Guide unarchived.');
}

export function duplicateGuide(htId) {
    const client = getActiveClient();
    const { list, local } = guideHome(htId, client);
    const src = list.find((g) => g.id === htId);
    if (!canManageGuide(src)) throw new Error('Only the team can copy a master guide.');
    const copy = JSON.parse(JSON.stringify(src));
    const stamp = Date.now();
    copy.id = local ? `ht-local-${stamp}` : `ht-vlt-${stamp}`;   // 'local' in the id is what marks a project's own guide
    copy.name = `${src.name || 'Untitled Guide'} (copy)`;
    delete copy.isArchived; delete copy.archivedAt; delete copy.isDraft;
    copy.createdDate = new Date().toISOString();
    // A copy starts private and unlinked: it is not shared with anyone, and the resources and apps it points to
    // do not list it until someone links it on purpose.
    if (!local) { copy.scope = 'internal'; copy.partnerShared = false; }
    if (!Array.isArray(src.blocks)) copy.blocks = [];
    // Block ids are kept: they only mean something inside their own guide, and block conditions point at them.
    list.push(copy);
    OL.persist();
    OL.openGuideEditor(copy.id);
    if (typeof OL.showToast === 'function') OL.showToast('Copy created. Rename it as needed.');
}

export function deleteSOP(clientId, htId) {
    const isVaultView = window.location.hash.includes('vault');
    const isLocal = String(htId).includes('local');
    const client = state.clients[clientId];
    
    // 1. Backlink Check (Only for permanent deletes)
    if (isVaultView || isLocal) {
        const backlinks = OL.getSOPBacklinks(htId);
        if (backlinks.length > 0) {
            const resNames = [...new Set(backlinks.map(b => b.resName))].join(', ');
            if (!confirm(`WARNING: This guide is mapped to: ${resNames}.\n\nDeleting the SOURCE will break these links. Proceed?`)) return;
        }
    }

    // 2. Resolve Guide Name
    let guide;
    if (isLocal && client) {
        guide = (client.projectData.localHowTo || []).find(h => h.id === htId);
    } else {
        guide = (state.master.howToLibrary || []).find(h => h.id === htId);
    }
    if (!guide) return;

    // 3. Contextual Execution
    if (isVaultView) {
        // --- MASTER VAULT DELETE ---
        if (!confirm(`PERMANENT VAULT DELETE: "${guide.name}"\n\nThis removes the source file for ALL projects. This cannot be undone.`)) return;
        
        state.master.howToLibrary = (state.master.howToLibrary || []).filter(h => h.id !== htId);
        // Scrub the ID from every single client's shared list
        Object.values(state.clients).forEach(c => {
            if (c.sharedMasterIds) c.sharedMasterIds = c.sharedMasterIds.filter(id => id !== htId);
        });
        console.log("🗑️ Master Source Deleted:", htId);

    } else if (isLocal) {
        // --- LOCAL PROJECT DELETE ---
        if (!confirm(`Delete local guide "${guide.name}"?`)) return;
        if (client) {
            client.projectData.localHowTo = client.projectData.localHowTo.filter(h => h.id !== htId);
        }
        console.log("🗑️ Local SOP Deleted:", htId);

    } else {
        // --- MASTER UNLINK (Revoke Access) ---
        if (!confirm(`Remove "${guide.name}" from this project?\n\nThe guide will remain safe in your Master Vault.`)) return;
        if (client && client.sharedMasterIds) {
            client.sharedMasterIds = client.sharedMasterIds.filter(id => id !== htId);
        }
        console.log("🔒 Master SOP Unlinked from Client:", clientId);
    }

    // 4. Finalize
    OL.persist();
    renderHowToLibrary();
};

// 6. HANDLE SYNCING TO MASTER AND VICE VERSA
export function importHowToToProject() {
    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Link Master Guide</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        </div>
        <div class="modal-body">
            <div class="search-map-container">
                <input type="text" class="modal-input" 
                       placeholder="Click to view guides..." 
                       onfocus="OL.filterMasterHowToImport('')"
                       oninput="OL.filterMasterHowToImport(this.value)" 
                       autofocus>
                <div id="master-howto-import-results" class="search-results-overlay" style="margin-top:10px;"></div>
            </div>
        </div>
    `;
    openModal(html);
};

export function filterMasterHowToImport(query) {
    const listEl = document.getElementById("master-howto-import-results");
    if (!listEl) return;

    const q = (query || "").toLowerCase().trim();
    const client = getActiveClient();
    const alreadyShared = client?.sharedMasterIds || [];

    const available = (state.master.howToLibrary || []).filter(ht => 
        ht.name.toLowerCase().includes(q) && !alreadyShared.includes(ht.id) && !ht.isArchived
    );

    listEl.innerHTML = available.map(ht => `
        <div class="search-result-item" onmousedown="OL.toggleSOPSharing('${client.id}', '${ht.id}'); OL.closeModal();">
            ${esc(ht.name)}
        </div>
    `).join('') || `<div class="search-result-item muted">No unlinked guides found.</div>`;
};

//=======================HOW-TO RESOURCES OVERLAP ====================//
export function getSOPBacklinks(sopId) {
    const client = getActiveClient();
    const allResources = [...(state.master.resources || []), ...(client?.projectData?.localResources || [])];
    const links = [];

    allResources.forEach(res => {
        // Check Triggers
        (res.triggers || []).forEach((trig, idx) => {
            if ((trig.links || []).some(l => String(l.id) === String(sopId))) {
                links.push({ resId: res.id, resName: res.name, context: 'Trigger', detail: trig.name });
            }
        });
        // Check Steps
        (res.steps || []).forEach(step => {
            if ((step.links || []).some(l => String(l.id) === String(sopId))) {
                links.push({ resId: res.id, resName: res.name, context: 'Step', detail: step.text });
            }
        });
    });
    return links;
};

//======================= HOW-TO TASKS OVERLAP ========================//

export function filterTaskHowToSearch(taskId, query, isVault, clientId) {
    const container = document.getElementById('task-howto-results');
    if (!container) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');

    // 🚀 THE FIX: resolve the task's OWNING client by id, not by whatever
    // happens to be "active." The global cross-client Business Task Manager
    // never sets state.activeClientId when you open a task from it, so
    // getActiveClient() here would silently resolve to the wrong client
    // (or none) and the task would never be found.
    const client = clientId ? state.clients[clientId] : getActiveClient();
    const q = (query || "").toLowerCase().trim();
    
    // 1. Resolve current task to find existing links
    const task = isVault 
        ? state.master.taskBlueprints.find(t => t.id === taskId)
        : client?.projectData?.clientTasks.find(t => t.id === taskId);
    
    const existingIds = task?.howToIds || [];

    // 2. Filter available guides (exclude existing). Team members can link ANY guide, internal-only included, to
    // any task — including one the client sees. What keeps an internal guide from the client is the client's own
    // view of the task, which leaves it out (see the Linked How-To Guides list in features/business/tasks.js).
    // Client and partner logins only ever get guides shared with their project.
    const isStaff = window.IS_GUEST !== true;
    const pool = isVault || isStaff
        ? [...(state.master.howToLibrary || []), ...(isVault ? [] : (client?.projectData?.localHowTo || []))]
        : [...(state.master.howToLibrary || []).filter(g => isGuideVisibleInProject(g, client)), ...(client?.projectData?.localHowTo || [])];
    const results = pool.filter(guide => {
        // Typing matches the guide's name or its category, so "billing" finds every guide in a Billing category.
        const matches = (guide.name || "").toLowerCase().includes(q) || (guide.category || 'General').toLowerCase().includes(q);
        const alreadyLinked = existingIds.includes(guide.id);
        return matches && !alreadyLinked && !guide.isArchived;
    });

    if (results.length === 0) {
        container.innerHTML = `<div class="search-result-item muted">No unlinked guides found.</div>`;
        return;
    }

    // Grouped by category (General last), guides A to Z inside each group.
    const byCategory = {};
    results.forEach(guide => { (byCategory[guide.category || 'General'] = byCategory[guide.category || 'General'] || []).push(guide); });
    const categories = Object.keys(byCategory).sort((x, y) => (x === 'General') - (y === 'General') || x.localeCompare(y));
    container.innerHTML = categories.map(cat => `
        <div class="small muted" style="padding:6px 10px 2px; font-size:10px; font-weight:700; letter-spacing:.05em; text-transform:uppercase; cursor:default;">${esc(cat)}</div>
        ${byCategory[cat].sort((x, y) => (x.name || '').localeCompare(y.name || '')).map(guide => `
        <div class="search-result-item is-clickable" 
             onmousedown="OL.toggleTaskHowTo(event, '${taskId}', '${guide.id}', ${isVault}, '${clientId || ''}')">
            ${esc(guide.name)}
        </div>`).join('')}
    `).join('');
};

export function toggleTaskHowTo(event, taskId, howToId, isVault, clientId) {
    if (event) event.stopPropagation();
    // 🚀 THE FIX: same as filterTaskHowToSearch above — resolve by the
    // explicit owning clientId when we have one, instead of getActiveClient().
    const client = clientId ? state.clients[clientId] : getActiveClient();
    
    let task = isVault 
        ? state.master.taskBlueprints.find(t => t.id === taskId)
        : client?.projectData?.clientTasks.find(t => t.id === taskId);

    const guide = isVault ? (state.master.howToLibrary || []).find(g => g.id === howToId) : findGuide(howToId, client);
    // Team members can link any guide, internal-only included; the client's view of the task leaves internal
    // guides out. A client or partner login can only link guides shared with their project.
    const linking = !(task?.howToIds || []).includes(howToId);
    if (window.IS_GUEST === true && linking && guide && !isGuideVisibleInProject(guide, client)) return;

    if (task && guide) {
        if (!task.howToIds) task.howToIds = [];
        const idx = task.howToIds.indexOf(howToId);
        let activityNote = null;
        
        if (idx === -1) {
            // 🚀 LINKING
            task.howToIds.push(howToId);

            // 🚀 THE FIX: this used to get appended directly into
            // task.description, which turned the description into a
            // growing changelog instead of an editable field. Log it as
            // activity instead; items needed/prework are still visible on
            // the guide itself via the Linked How-To Guides list.
            activityNote = `Linked how-to guide "${guide.name}"`;
        } else {
            // UNLINKING: Remove ID
            task.howToIds.splice(idx, 1);
            activityNote = `Unlinked how-to guide "${guide.name}"`;
        }
        
        // Mark the owning client dirty explicitly — it may not be
        // state.activeClientId, and persist() only ever saves activeClientId
        // plus whatever's in dirtyClientIds (see markClientDirty in core/data.js).
        // Without this, a link made from the global Task Manager was silently
        // dropped on the next debounced save.
        if (!isVault && client && OL.markClientDirty) {
            OL.markClientDirty(client.id);
        }

        if (!isVault && client && activityNote && OL.logTaskActivity) {
            OL.logTaskActivity(client.id, taskId, activityNote);
        }

        OL.persist();
        // openTaskModal was never actually defined anywhere in the app —
        // openTaskInContext is the real, working modal launcher. Vault
        // (blueprint) tasks aren't real client tasks, so there's no modal
        // to reopen for those.
        if (!isVault && client) {
            OL.openTaskInContext(client.id, taskId);
        }
    }
};

// Add a new empty requirement object to a guide
export function addHTRequirement(htId) {
    const ht = (state.master.howToLibrary || []).find(h => h.id === htId);
    if (!ht) return;

    // Initialize the requirements array if it doesn't exist
    if (!ht.requirements) ht.requirements = [];

    // Push a new requirement structure
    ht.requirements.push({
        actionName: "",
        targetType: "function", // Default to function-based resolution
        targetId: "",           // Will hold the Function ID
        clientGuideId: "",      // Will hold the Helper SOP ID
        description: ""
    });

    OL.persist(); // Sync to storage
    OL.openGuideEditor(htId); // Refresh the modal to show the new row
};

export function updateHTReq(htId, index, field, value) {
    const ht = (state.master.howToLibrary || []).find(h => h.id === htId);
    if (!ht || !ht.requirements || !ht.requirements[index]) return;

    ht.requirements[index][field] = value;

    // We persist, but we don't necessarily need to re-open the modal 
    // for text inputs to avoid losing focus, unless it's a dropdown change.
    OL.persist();
    
    if (field === 'targetId' || field === 'clientGuideId') {
        OL.openGuideEditor(htId);
    }
};

// Remove a requirement from the list
export function removeHTRequirement(htId, index) {
    const ht = (state.master.howToLibrary || []).find(h => h.id === htId);
    if (!ht || !ht.requirements) return;

    ht.requirements.splice(index, 1);
    
    OL.persist();
    OL.openGuideEditor(htId);
};

// =========================HOW TO SCOPING OVERLAP=====================================
export function resolveRequirementTarget(requirement) {
    const client = getActiveClient();
    if (requirement.targetType === 'app') return requirement.targetId;

    if (requirement.targetType === 'function') {
        // Find the client's app that is the "Primary" for this function
        const localApps = client.projectData.localApps || [];
        const primaryApp = localApps.find(app => 
            app.functionIds?.some(m => (m.id === requirement.targetId && m.status === 'primary'))
        );
        return primaryApp ? primaryApp.id : null;
    }
    return null;
};

export function deployRequirementsFromResource(resourceId) {
    const client = getActiveClient();
    // Find the Master Guide linked to this Resource
    const guide = (state.master.howToLibrary || []).find(ht => (ht.resourceIds || []).includes(resourceId));
    
    if (!guide || !guide.requirements || guide.requirements.length === 0) return;

    guide.requirements.forEach(req => {
        // Resolve the target App by looking for the "Primary" mapping for the Function
        const targetAppId = OL.resolveRequirementTarget(req);
        const allApps = [...state.master.apps, ...(client.projectData.localApps || [])];
        const targetAppName = allApps.find(a => a.id === targetAppId)?.name || "System";

        const newTask = {
            id: 'tm-' + Date.now() + Math.random().toString(36).substr(2, 5),
            name: `${req.actionName || 'Requirement'} (${targetAppName})`,
            description: req.description || `Required for ${guide.name} implementation.`,
            status: "Pending",
            appIds: targetAppId ? [targetAppId] : [],
            howToIds: req.clientGuideId ? [req.clientGuideId] : [], // Attach the Helper Guide
            createdDate: new Date().toISOString()
        };

        if (!client.projectData.clientTasks) client.projectData.clientTasks = [];
        client.projectData.clientTasks.push(newTask);
    });
    
    OL.persist();
};


// ---- appended from "TASK RESOURCE OVERLAP" (never extracted the first
// time around) — SOP-to-resource linking, misnamed section header
// notwithstanding. The third function that used to live in this section,
// deployRequirementsFromResource, is NOT re-added here: it's a dead
// duplicate of the copy already above (the one that actually ran, being
// the later definition in the original file) — see the note near the
// top of this file's history for the same pattern as openImportHub.

export function filterResourceSOPLinker(resId, query) {
    const listEl = document.getElementById("res-sop-linker-results");
    if (!listEl) return;
    const q = (query || "").toLowerCase();

    const availableSOPs = masterGuidesFor(getActiveClient()).filter(ht => {
        const isMatch = ht.name.toLowerCase().includes(q);
        const isNotLinked = !(ht.resourceIds || []).includes(resId);
        return isMatch && isNotLinked;
    });

    listEl.innerHTML = availableSOPs.map(sop => `
        <div class="search-result-item" onmousedown="OL.toggleSOPToResource('${sop.id}', '${resId}')">
            ${esc(sop.name)}
        </div>
    `).join('') || '<div class="search-result-item muted">No unlinked guides found</div>';
}

export function toggleSOPToResource(sopId, resId) {
    const sop = state.master.howToLibrary.find(h => h.id === sopId);
    if (!sop) return;

    if (!sop.resourceIds) sop.resourceIds = [];
    const idx = sop.resourceIds.indexOf(resId);

    if (idx === -1) {
        sop.resourceIds.push(resId);
    } else {
        sop.resourceIds.splice(idx, 1);
    }

    persist();
    OL.openResourceModal(resId);
}

// ---- bridge: keep OL.*/window.* calls working until callers import directly ----
window.OL = window.OL || {};
Object.assign(window.OL, {
    searchHowTo, setHowToFavsOnly, setHowToInternalOnly, howToTogglePanel, setHowToFilter, clearHowToFilters, setHowToLayout, setHowToGroup, setHowToThen, openGuideStatusMenu, setGuideStatus, howToTreeSelect, howToOutlineToggle, howToOutlineRow, howToOutlineAll, howToDotsPaint, guidesForClient, filterResourceSOPLinker, toggleSOPToResource,
    openGuideEditor, closeGuideEditor, getProjectsSharingSOP, openLocalHowToEditor,
    openHowToEditorModal, promoteLocalSOPToMaster, toggleHTApp, filterHTAppSearch,
    parseVideoEmbed, toggleHTResource, filterHTResourceSearch, toggleSOPSharing,
    syncHowToName, handleHowToSave, deleteSOP, toggleArchiveGuide, duplicateGuide, importHowToToProject,
    isGuideClientFacing, isGuideSharedWithPartners, isGuideVisibleInProject, masterGuidesFor, findGuide, toggleGuideScope, setGuideAudience,
    filterMasterHowToImport, getSOPBacklinks, filterTaskHowToSearch, toggleTaskHowTo,
    addHTRequirement, updateHTReq, removeHTRequirement, resolveRequirementTarget,
    deployRequirementsFromResource,
    _geOutsideClick, _geToggleBlockMenu, _geSaveField, geCategoryChange, geCategoryAdd, geCategoryCancel, _geGetHt, _geSaveBlocks, _gePersist,
    _geAddBlock, _geDeleteBlock, _geMoveBlock, _geRenderAllBlocks, _geRenderBlock,
    _geRenderBlockInner, _geRenderChecklistItem, _geAddChecklistItem,
    _geToggleChecklistItem, _geUpdateChecklistItem, _geDeleteChecklistItem,
    _geChecklistDragStart, _geChecklistDragOver, _geChecklistDragLeave, _geChecklistDrop,
    _geUpdateBlockData, _geUpdateBlockCondition, _geGuideChecklistValues, _geChecklistBlockLabel,
    _geRefreshImageBlock, _geRefreshVideoPreview,
    _geHtmlNeedsSource, _geTextSourceMode, _geRichBlur, _geToggleTextMode,
    _geBlockDragStart, _geBlockDragOver, _geBlockDragLeave, _geBlockDrop, _geBlockDragEnd, _geContainerDragOver, _geContainerDrop,
    _geRenderAppPills, _geFilterAppSearch, _geFilterResourceSearch, _geSetResourceBlock,
    _geFilterHowToLinkSearch, _geSetHowToLinkBlock, _gePrintGuide, openHowToBlockConditionModal
});
// Called bare from sections still living in app.js — bridge onto window.
window.renderHowToLibrary = renderHowToLibrary;
