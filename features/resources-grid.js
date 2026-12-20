//======================= FEATURES / RESOURCES GRID =======================//
// Extracted from app.js "RESOURCES GRID SECTION" + "RESOURCE TYPES".
// Owns: the resources grid (master + per-client), filters, resource-type
// management, hierarchy selectors, and inline SOP step editing.
// Split from features/resources-modal.js purely for file size — the two
// call into each other (renderResourceManager <-> renderResourceCard)
// and rely on the window bridge to resolve that, same as other modules.

import { state, esc, uid, getActiveClient, persist, loadFullClient, updateAndSync } from '../core/data.js';
import { RESOURCE_STATUSES } from '../core/resource-status.js';

export function renderResourceManager() {
  try {
    _renderResourceManagerImpl();
  } catch (err) {
    console.error('💥 renderResourceManager crashed:', err);
    const container = document.getElementById("mainContent");
    if (container) {
        container.innerHTML = `
            <div style="padding:40px; text-align:center;">
                <div style="font-size:14px; font-weight:700; color:#ef4444; margin-bottom:10px;">
                    The resource library hit an error while rendering.
                </div>
                <div style="font-size:12px; color:var(--text-muted); font-family:monospace; white-space:pre-wrap; text-align:left; max-width:700px; margin:0 auto; background:rgba(239,68,68,0.08); border:1px solid #ef4444; border-radius:8px; padding:16px;">${esc(err?.stack || err?.message || String(err))}</div>
                <button class="btn small soft" style="margin-top:16px;" onclick="renderResourceManager()">Try Again</button>
            </div>`;
    }
  }
}

function _renderResourceManagerImpl() {
    OL.registerView(renderResourceManager);
    const container = document.getElementById("mainContent");
    const client = getActiveClient();
    const isVaultView = window.location.hash.startsWith('#/vault');

    if (!container) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');
    
    // 🔓 FIX: Restore standard page scrolling
    document.body.classList.remove('is-visualizer', 'fs-mode-active');
    document.body.style.overflow = 'auto'; 

    const source = isVaultView ? (state.master.resources || []) : (client?.projectData?.localResources || []);
    // 🔍 DIAGNOSTIC: distinguishes "the underlying data is actually empty"
    // from "filters are hiding otherwise-present data" (the latter is
    // logged separately in syncResourceLibraryFilters). If this fires when
    // you know the project has resources, the client's projectData didn't
    // have what was expected at render time — check client?._metaOnly and
    // whether loadFullClient() had actually resolved yet.
    if (!isVaultView && source.length === 0) {
        console.warn('🔍 renderResourceManager: source array is empty.', {
            clientId: client?.id, metaOnly: client?._metaOnly, hasProjectData: !!client?.projectData
        });
    }
    
    // Data for dropdowns
    // Only what is actually listed: archived resources are left out unless "Show Archived" is on, so a type or app that only
    // exists on archived items does not appear as a choice that then shows nothing.
    const listed = source.filter(r => r && (state.showArchivedResources || !r.isArchived));
    const typeCount = {};
    listed.forEach(r => { if (r.type && r.type !== 'Workflow') typeCount[r.type] = (typeCount[r.type] || 0) + 1; });
    const types = Object.keys(typeCount).sort();
    const apps = [...new Set([
        // Direct app on resource
        ...listed.map(r => r && r.appName).filter(Boolean),
        // Apps on steps within each resource
        ...listed.flatMap(r => (r.steps || []).map(s => s && s.appName).filter(Boolean))
    ])].sort();
    const dataTags = state.master.datapoints?.filter(d => !d.isBundle) || [];
    const team = [...(state.master.teamMembers || []), ...(client?.projectData?.teamMembers || []), { name: 'Client 1' }, { name: 'Client 2' }];

    container.innerHTML = `
        <div class="lib-sticky-wrap">
        <div class="section-header" style="display:flex; align-items:center; gap:12px; margin-bottom:0;">
            <i data-lucide="database" style="width:28px; height:24px; color:var(--accent);"></i>
            <div style="flex:1;">
                <h2 style="margin:0;">${isVaultView ? 'Master Vault' : 'Project Library'}</h2>
                <div class="small muted subheader">Full technical catalog for ${esc(client?.meta.name || 'Global')}</div>
            </div>
            <div class="header-actions" style="flex:none; display:flex; flex-wrap:wrap; justify-content:flex-end; align-items:center; gap:10px;">
                ${isVaultView ? '' : `<button type="button" id="lib-q-favorites" class="btn small soft" data-quick="favorites" onclick="OL.libToggleQuick('favorites')" style="display:flex;align-items:center;gap:6px;${(state.libQuick || {}).favorites ? 'background:var(--panel-soft); border:1px solid var(--accent); color:var(--accent);' : ''}"><i data-lucide="star" style="width:14px;height:14px;"></i> Favorites <span class="pill tiny" data-quick-count="favorites" style="display:none;"></span></button>`}
                ${isVaultView ? (state.adminMode ? `
                    <button class="btn small soft" onclick="OL.openResourceTypeManager()" title="The master list of resource types and their icons" style="display:flex; align-items:center; gap:6px;">
                        <i data-lucide="settings" style="width:14px; height:14px;"></i> Types
                    </button>
                    <button class="btn small soft" onclick="OL.openVaultJotformImport()" title="Import Jotform templates into the vault, from the labels you choose" style="display:flex; align-items:center; gap:6px;">
                        <i data-lucide="file-input" style="width:14px; height:14px;"></i> Import Jotform
                    </button>` : '') : ((!window.IS_GUEST && (state.adminMode || state.teamMemberMode)) ? `
                    <button class="btn small soft" onclick="OL.openProjectTypePicker()" title="Choose which resource types this project offers under New Resource" style="display:flex; align-items:center; gap:6px;">
                        <i data-lucide="list-checks" style="width:14px; height:14px;"></i> Types
                    </button>` : '')}

                <div class="dropdown-plus">
                    <button class="btn primary" onclick="OL.universalCreate('SOP')" style="display:flex; align-items:center; gap:6px;">
                        <i data-lucide="plus" style="width:16px; height:16px;"></i> New Resource
                    </button>
                    <div class="dropdown-content" id="new-res-menu">
                        ${OL.newResourceMenuHtml()}
                    </div>
                </div>

                ${(!window.IS_GUEST && (state.adminMode || state.teamMemberMode)) ? `
                <button class="btn soft" onclick="OL.openWebhookDirectory()" title="Choose which Zap each webhook address starts" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="webhook" style="width:14px; height:14px;"></i> Webhooks
                </button>
                <button class="btn primary" onclick="${isVaultView ? 'OL.openVaultJotformImport()' : 'OL.openImportHub()'}" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="plug-2" style="width:14px; height:14px;"></i> Import Hub
                </button>` : ''}
            </div>
        </div>

        ${(() => {
            const sel = (id, label, body, onchange = 'OL.syncResourceLibraryFilters()') => `
                <div style="display:flex; flex-direction:column; gap:4px; min-width:150px; flex:1 1 150px;">
                    <span class="tiny muted">${label}</span>
                    <select id="${id}" class="modal-input tiny" style="width:100%;" onchange="${onchange}">${body}</select>
                </div>`;
            const quick = (key, label) => `<button type="button" id="lib-q-${key}" class="btn tiny soft" data-quick="${key}" onclick="OL.libToggleQuick('${key}')" style="border-radius:20px; ${(state.libQuick || {})[key] ? 'background:var(--panel-soft); border:1px solid var(--accent); color:var(--accent);' : ''}">${label} <span class="pill tiny" data-quick-count="${key}" style="display:none;"></span></button>`;
            const open = state.libPanel || '';
            return `
        <div class="card" style="padding: 14px 16px; margin: 20px 0;">
            <style>
                /* Search, Favorites, Filters and View share one height, padding and text size */
                #lib-toolbar .btn, #lib-toolbar #lib-filter-input { height:32px !important; box-sizing:border-box; }
                #lib-toolbar .btn { display:inline-flex !important; align-items:center; justify-content:center; gap:6px; padding:0 14px !important; font-size:12px !important; line-height:1 !important; border-radius:8px !important; white-space:nowrap; }
            </style>
            <div id="lib-toolbar" style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">
                <div style="display:flex; gap:8px; flex:1 1 320px; min-width:240px; align-items:center;">
                    <i data-lucide="search" style="width:16px;height:16px;color:var(--muted);"></i>
                    <input type="text" id="lib-filter-input"
                           class="modal-input tiny" style="flex:1; width:100%;"
                           placeholder="Search name, description, or notes..."
                           value="${esc(state.libSearch || '')}"
                           oninput="const v=this.value; OL.reRenderPreservingFocus(() => { state.libSearch = v; OL.syncResourceLibraryFilters(); });">
                </div>
                <button type="button" class="btn soft" id="lib-filters-btn" onclick="OL.libTogglePanel('filters')" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="sliders-horizontal" style="width:14px;height:14px;"></i> Filters <span id="lib-filter-badge" class="pill tiny" style="display:none;"></span>
                </button>
                <button type="button" class="btn soft" id="lib-view-btn" onclick="OL.libTogglePanel('view')" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="layers" style="width:14px;height:14px;"></i> View <i data-lucide="chevron-down" style="width:12px;height:12px;"></i>
                </button>
            </div>

            <div id="lib-filters-panel" style="display:${open === 'filters' ? 'block' : 'none'}; margin-top:14px; padding-top:14px; border-top:1px solid var(--line);">
                <div style="display:flex; gap:12px; flex-wrap:wrap; margin-bottom:12px;">
                    ${sel('lib-filter-type', 'Type', `<option value="">All Types</option>${types.map(t => `<option value="${esc(t)}">${esc(t)} (${typeCount[t]})</option>`).join('')}`)}
                    ${(() => {
                        // folders with their sub-groups, each with how many resources it holds
                        const tree = new Map(); let none = 0;
                        source.forEach((r) => {
                            if (!r || (!state.showArchivedResources && r.isArchived)) return;
                            const f = String(r.folder || '').trim(), g = String(r.subGroup || '').trim();
                            if (!f) { none++; return; }
                            if (!tree.has(f)) tree.set(f, { n: 0, subs: new Map() });
                            const node = tree.get(f); node.n++;
                            if (g) node.subs.set(g, (node.subs.get(g) || 0) + 1);
                        });
                        const byName = (a, b) => String(a).localeCompare(String(b));
                        const opts = [...tree.keys()].sort(byName).map((f) => `<option value="${esc(f)}">${esc(f)} (${tree.get(f).n})</option>${[...tree.get(f).subs.keys()].sort(byName).map((g) => `<option value="${esc(f)}||${esc(g)}">${esc(f)} / ${esc(g)} (${tree.get(f).subs.get(g)})</option>`).join('')}`).join('');
                        return sel('lib-filter-folder', 'Folder / sub-group', `<option value="">All folders</option>${opts}${none ? `<option value="__none__">No folder (${none})</option>` : ''}`);
                    })()}
                    ${sel('lib-filter-app', 'App', `<option value="">All Apps</option>${apps.map(a => `<option value="${a}">${a}</option>`).join('')}`)}
                    ${sel('lib-filter-assignee', 'Owner', `<option value="">All Owners</option>${team.map(m => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}`)}
                    ${sel('lib-filter-updated', 'Updated', `<option value="">Any time</option><option value="1">Today</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="older90">Older than 90 days</option><option value="none">No edit date yet</option>`)}
                </div>
                <details style="margin-bottom:10px;">
                    <summary class="tiny muted" style="cursor:pointer;">More: needs attention, scoping, party, logic, updated since</summary>
                    <div class="tiny muted bold uppercase" style="margin:10px 0 6px;">Needs attention</div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:12px;">
                        ${quick('notOnMap', 'Not on map')}${quick('needsReview', 'Needs review')}${quick('sameName', 'Same name')}${quick('orphan', 'Nothing uses it')}${quick('noSteps', 'No steps')}${quick('synced', 'Synced from app')}
                    </div>
                    <div style="display:flex; gap:12px; flex-wrap:wrap; margin-top:10px;">
                        ${sel('lib-filter-scoped', 'Scoping', `<option value="">All Scoping</option><option value="scoped">Scoped ($)</option><option value="unscoped">Unscoped</option>`)}
                        ${sel('lib-filter-party', 'Party', `<option value="">All Parties</option><option value="Sphynx">Sphynx</option><option value="Client">Client</option><option value="Joint">Joint</option>`)}
                        ${sel('lib-filter-logic', 'Logic', `<option value="">Any Logic</option><option value="has">With λ Logic</option>`)}
                        <div style="display:flex; flex-direction:column; gap:4px; min-width:150px; flex:1 1 150px;">
                            <span class="tiny muted">Updated since</span>
                            <input type="date" id="lib-filter-updated-since" class="modal-input tiny" style="width:100%;" title="Only resources updated on or after this date" onchange="OL.syncResourceLibraryFilters()">
                        </div>
                    </div>
                </details>
                <div style="display:flex; justify-content:flex-end; gap:8px;">
                    <button type="button" class="btn tiny danger soft" onclick="OL.clearResourceFilters()" style="display:flex; align-items:center; gap:4px;"><i data-lucide="filter-x" style="width:12px; height:12px;"></i> Clear all</button>
                    <button type="button" class="btn tiny primary" onclick="OL.libTogglePanel('')">Done</button>
                </div>
            </div>

            <div id="lib-view-panel" style="display:${open === 'view' ? 'block' : 'none'}; margin-top:14px; padding-top:14px; border-top:1px solid var(--line);">
                <div style="display:flex; gap:12px; flex-wrap:wrap;">
                    ${sel('lib-group-by', 'Group by', RESOURCE_GROUP_MODES.map(m => `<option value="${m.key}" ${OL.getResourceGroupBy() === m.key ? 'selected' : ''}>${m.label}</option>`).join(''), 'OL.setResourceGroupBy(this.value)')}
                    ${sel('lib-subgroup-by', 'Then by', RESOURCE_SUBGROUP_MODES.map(m => `<option value="${m.key}" ${OL.getResourceSubGroupBy() === m.key ? 'selected' : ''}>${m.label}</option>`).join(''), 'OL.setResourceSubGroupBy(this.value)')}
                    ${sel('lib-versions', 'Same-name versions', `<option value="stack" ${state.libStack === false ? '' : 'selected'}>Stack into one</option><option value="each" ${state.libStack === false ? 'selected' : ''}>Show each</option>`, `OL.setLibToggle('libStack', this.value !== 'each');`)}
                    ${sel('lib-archived', 'Archived', `<option value="hide" ${state.showArchivedResources ? '' : 'selected'}>Hide archived</option><option value="show" ${state.showArchivedResources ? 'selected' : ''}>Show archived</option>`, `state.showArchivedResources = this.value === 'show'; renderResourceManager();`)}
                    ${sel('lib-layout', 'Layout', `<option value="cards" ${['list', 'tree', 'outline'].includes(OL.getViewMode('resources')) ? '' : 'selected'}>Cards</option><option value="list" ${OL.getViewMode('resources') === 'list' ? 'selected' : ''}>List</option><option value="tree" ${OL.getViewMode('resources') === 'tree' ? 'selected' : ''}>Folder tree + results</option><option value="outline" ${OL.getViewMode('resources') === 'outline' ? 'selected' : ''}>Outline (expand in place)</option>`, `OL.setViewMode('resources', this.value); renderResourceManager();`)}
                    ${sel('lib-sort', 'Sort', RESOURCE_SORTS.map(m => `<option value="${m.key}" ${OL.getResourceSort() === m.key ? 'selected' : ''}>${m.label}</option>`).join(''), 'OL.setResourceSort(this.value)')}
                </div>
            </div>

            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center; margin-top:10px; min-height:22px;">
                <div id="lib-active-chips" style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;"></div>
                <span id="lib-count" class="tiny muted" style="margin-left:auto;"></span>
            </div>
        </div>`;
        })()}
        <div id="lib-tiles"></div>
        </div>

        <div id="resource-library-results"></div>
    `;

    // 🚀 THE REPAINT: Convert all tags to SVGs
    if (window.lucide) {
        window.lucide.createIcons();
    }

    OL.syncResourceLibraryFilters();
};

export function syncResourceLibraryFilters() {
  try {
    _syncResourceLibraryFiltersImpl();
  } catch (err) {
    console.error('💥 syncResourceLibraryFilters crashed:', err);
    const container = document.getElementById('resource-library-results');
    if (container) {
        container.innerHTML = `
            <div style="padding:40px; text-align:center;">
                <div style="font-size:14px; font-weight:700; color:#ef4444; margin-bottom:10px;">
                    The resource library hit an error while filtering.
                </div>
                <div style="font-size:12px; color:var(--text-muted); font-family:monospace; white-space:pre-wrap; text-align:left; max-width:700px; margin:0 auto; background:rgba(239,68,68,0.08); border:1px solid #ef4444; border-radius:8px; padding:16px;">${esc(err?.stack || err?.message || String(err))}</div>
            </div>`;
    }
  }
}

function _syncResourceLibraryFiltersImpl() {
    const container = document.getElementById('resource-library-results');
    if (!container) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');

    const query = document.getElementById('lib-filter-input')?.value.toLowerCase().trim() || "";
    const typeF = document.getElementById('lib-filter-type')?.value || "";
    const appF = document.getElementById('lib-filter-app')?.value || "";
    const dataTagF = document.getElementById('lib-filter-data-tag')?.value || "";
    const assigneeF = document.getElementById('lib-filter-assignee')?.value || "";
    const statusF = document.getElementById('lib-filter-scoped')?.value || "";
    const logicF = document.getElementById('lib-filter-logic')?.value || "";
    const scopeStatusF = document.getElementById('lib-filter-scoping-status')?.value || "";
    const partyF = document.getElementById('lib-filter-party')?.value || "";
    const folderF = document.getElementById('lib-filter-folder')?.value || "";
    const updatedF = document.getElementById('lib-filter-updated')?.value || "";
    const sinceRaw = document.getElementById('lib-filter-updated-since')?.value || "";
    const sinceMs = sinceRaw ? new Date(`${sinceRaw}T00:00:00`).getTime() : 0;

    const client = getActiveClient();
    const isVault = window.location.hash.includes('vault');
    const source = isVault ? (state.master.resources || []) : (client?.projectData?.localResources || []);

    const quickOn = state.libQuick || {};
    const facts = libQuickFacts(source, client);
    const filtered = source.filter(res => {
         if (!state.showArchivedResources && res.isArchived) return false;
        if (!isVault && typeof OL.favoritesOnlyForMe === 'function' && OL.favoritesOnlyForMe() && !facts.sets.favorites.has(String(res.id))) return false;   // this person is limited to favorites
        for (const k of Object.keys(quickOn)) { if (quickOn[k] && !(facts.sets[k] && facts.sets[k].has(String(res.id)))) return false; }
        //if (res.type === 'Workflow') return false;

        const matchesQuery = !query || res.name.toLowerCase().includes(query) || (res.description || "").toLowerCase().includes(query);
        const matchesType = !typeF || res.type === typeF;
        const matchesFolder = (() => {
            if (!folderF) return true;
            const f = String(res.folder || '').trim();
            if (folderF === '__none__') return !f;
            const [wantF, wantG] = folderF.split('||');
            return (!wantF || f === wantF) && (!wantG || String(res.subGroup || '').trim() === wantG);
        })();
        const matchesApp = !appF || res.appName === appF || (res.steps || []).some(s => s.appName === appF);
        const matchesDataTag = !dataTagF || (res.steps || []).some(s => (s.datapoints || []).some(d => String(d.id) === String(dataTagF)));
        
        // Logic Filter
        const matchesLogic = !logicF || (res.steps || []).some(s => (s.logic?.in?.length > 0 || s.logic?.out?.length > 0));

        // Assignee Filter (Multi-select aware)
        const matchesAssignee = !assigneeF || (res.steps || []).some(s => 
            s.assigneeName === assigneeF || (s.assignees || []).some(a => (a.name || a) === assigneeF)
        );

        // Scoping Filter
        let matchesStatus = true;
        const isInScope = !!OL.isResourceInScope(res.id);
        if (statusF === "scoped") matchesStatus = isInScope;
        if (statusF === "unscoped") matchesStatus = !isInScope;

        const scopeData = OL.getScopingDataForResource(res.id);
        const matchesScopeStatus = !scopeStatusF || (scopeData && scopeData.status === scopeStatusF);
        const matchesParty = !partyF || (scopeData && scopeData.responsibleParty === partyF);

        // Last-updated filter (resource date, which also moves when one of its steps is edited)
        const upd = updatedMs(res);
        const age = upd ? (Date.now() - upd) / 86400000 : null;
        let matchesUpdated = true;
        if (updatedF === 'none') matchesUpdated = !upd;
        else if (updatedF === 'older90') matchesUpdated = age !== null && age >= 90;
        else if (updatedF) matchesUpdated = age !== null && age <= Number(updatedF);
        if (sinceMs) matchesUpdated = matchesUpdated && !!upd && upd >= sinceMs;

        return matchesQuery && matchesType && matchesFolder && matchesApp && matchesDataTag && matchesAssignee && matchesStatus && matchesLogic && matchesScopeStatus && matchesParty && matchesUpdated;
    });

    // 🔍 DIAGNOSTIC: if filters have wiped out an otherwise non-empty
    // library, log exactly which active filter is responsible instead of
    // just silently showing "No resources matching your filters." — makes
    // this reproducible/debuggable from the console instead of guesswork.
    if (source.length > 0 && filtered.length === 0) {
        console.warn('🔍 Resource library filtered to zero results. Active filters:', {
            query, typeF, appF, dataTagF, assigneeF, statusF, logicF, scopeStatusF, partyF, updatedF, sinceRaw,
            sourceCount: source.length,
            showArchived: state.showArchivedResources
        });
    }

    OL.renderResourceGroups(container, filtered);
    paintLibraryChips(filtered.length, source.filter(r => state.showArchivedResources || !r.isArchived).length, facts);
};

// ── QUICK "NEEDS ATTENTION" FILTERS + ACTIVE CHIPS ───────────────────────────────────────────────────────────────
// case, spacing and hyphens do not make a different name ("In-Person" and "In Person" are one event)
const libNorm = (v) => String(v || '').replace(/\[discovered\]/i, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
function libQuickFacts(source, client) {
    const pd = (client && client.projectData) || {};
    const live = source.filter(r => r && !r.isArchived && !r.isManual);   // one-off manual steps live on the flow map only
    const wfIds = new Set();
    (pd.workflows || []).forEach(w => (w.resourceIds || []).forEach(id => wfIds.add(String(id))));
    const used = new Set(); const usedN = {};
    const add = (id) => { if (id !== undefined && id !== null && id !== '') { used.add(String(id)); usedN[String(id)] = (usedN[String(id)] || 0) + 1; } };
    live.forEach(r => {
        (r.callouts || []).forEach(c => add(c && c.libId));
        (r.emailAttachments || []).forEach(a => add(a && a.libId));
        (r.dependencies || []).forEach(d => d && (d.type === 'resource' || !d.type) && add(d.id));
        (r.steps || []).forEach(st => {
            if (!st) return;
            (st.links || []).forEach(l => add(l && l.id));
            (st.callouts || []).forEach(c => add(c && c.libId));
            (Array.isArray(st.jumps) ? st.jumps : []).forEach(j => add(j && j.resId));
            add(st.refResId);
        });
    });
    const names = {};
    live.forEach(r => { const k = `${r.type}|${libNorm(r.name)}`; names[k] = (names[k] || 0) + 1; });
    let review = new Set();
    try { review = new Set((OL.rmReviewItems ? OL.rmReviewItems() : []).map(i => String(i.res.id))); } catch (e) { /* review list unavailable */ }
    const onMap = (r) => !!(r.stageId || wfIds.has(String(r.id)) || (typeof OL.getPlacements === 'function' && OL.getPlacements(r).length));
    const favs = typeof OL.resFavSet === 'function' ? OL.resFavSet(true) : new Set();
    const sets = { favorites: new Set(), notOnMap: new Set(), needsReview: new Set(), sameName: new Set(), orphan: new Set(), noSteps: new Set(), synced: new Set() };
    live.forEach(r => {
        const id = String(r.id);
        const placed = onMap(r);
        if (favs.has(id)) sets.favorites.add(id);
        if (r.type !== 'Workflow' && !placed) sets.notOnMap.add(id);
        if (review.has(id)) sets.needsReview.add(id);
        if (names[`${r.type}|${libNorm(r.name)}`] > 1) sets.sameName.add(id);
        if (r.type !== 'Workflow' && !placed && !used.has(id)) sets.orphan.add(id);
        if (!(r.steps || []).length) sets.noSteps.add(id);
        if (r.source || r.originalZapId || r.externalId) sets.synced.add(id);
    });
    // Same type + name = versions of one thing (one per team member). Labelled from the booking link when every copy has one.
    const byId = {}; live.forEach(r => { byId[String(r.id)] = r; });
    const slugOf = (r) => {
        // a booking form or email belongs to one event type, so the person comes from that event's link first
        const m = /^cal-(?:form-|confirm-|reminder-)?([A-Za-z0-9-]+)$/.exec(String(r.id)); const ev = m && byId[`cal-${m[1]}`];
        const url = (ev && ev.externalUrl) || r.externalUrl;
        try { return url ? (new URL(url).pathname.split('/')[1] || '').toLowerCase() : ''; } catch (e) { return ''; }
    };
    const groupsByKey = {};
    live.forEach(r => { const k = `${r.type}|${libNorm(r.name)}`; if (names[k] > 1) (groupsByKey[k] = groupsByKey[k] || []).push(r); });
    const versionOf = {};
    Object.entries(groupsByKey).forEach(([k, members]) => {
        // Every copy joins the stack. A distinguishing word from the booking link ("Tommy") is the label when there is one;
        // otherwise the whole link name ("Tblackburn"), and copies that still match get a number so each chip is unique.
        const slugs = members.map(slugOf);
        if (slugs.some(x => !x)) return; // only copies that each come from a booking link are stacked
        const toks = slugs.map(x => x.split('-').filter(Boolean));
        const count = {}; toks.forEach(t => new Set(t).forEach(w => { count[w] = (count[w] || 0) + 1; }));
        const nice = (x) => { const t = String(x).replace(/[-_]+/g, ' ').trim(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Other'; };
        const used = {};
        members.forEach((m, i) => {
            const uniq = toks[i].find(w => count[w] === 1 && w.length > 1);
            let label = uniq ? nice(uniq) : nice(slugs[i]);
            used[label] = (used[label] || 0) + 1;
            if (used[label] > 1) label += ' ' + used[label];
            versionOf[String(m.id)] = { key: k, label };
        });
    });
    const stages = pd.stages || [];
    const info = new Map();
    const wfOf = {};
    (pd.workflows || []).forEach(w => (w.resourceIds || []).forEach(id => { (wfOf[String(id)] = wfOf[String(id)] || []).push(w.name); }));
    live.forEach(r => {
        const id = String(r.id); const st = r.stageId ? stages.find(x => String(x.id) === String(r.stageId)) : null;
        info.set(id, { placed: onMap(r), stage: st ? st.name : '', workflows: wfOf[id] || [], usedBy: usedN[id] || 0,
            sameName: names[`${r.type}|${libNorm(r.name)}`] || 1, steps: (r.steps || []).length,
            versionKey: (versionOf[id] || {}).key || '', versionLabel: (versionOf[id] || {}).label || '' });
    });
    return { sets, info };
}

const relTime = (ms) => {
    if (!ms) return '';
    const d = Math.floor((Date.now() - ms) / 86400000);
    if (d <= 0) return 'Updated today'; if (d === 1) return 'Updated yesterday'; if (d < 30) return `Updated ${d}d ago`;
    if (d < 365) return `Updated ${Math.floor(d / 30)}mo ago`; return `Updated ${Math.floor(d / 365)}y ago`;
};
const initialsOf = (n) => String(n || '').split(/\s+/).filter(Boolean).slice(0, 2).map(x => x[0].toUpperCase()).join('');

// One lookup of everything a row or card shows about a resource; built once per paint (cleared next tick).
OL.resourceInfo = function(res) {
    if (!OL._resInfoCache) {
        const client = getActiveClient();
        const isVault = window.location.hash.includes('vault');
        const source = isVault ? (state.master.resources || []) : (client?.projectData?.localResources || []);
        OL._resInfoCache = libQuickFacts(source, isVault ? null : client);
        setTimeout(() => { OL._resInfoCache = null; }, 0);
    }
    const base = OL._resInfoCache.info.get(String(res.id)) || { placed: true, stage: '', workflows: [], usedBy: 0, sameName: 1, steps: (res.steps || []).length };
    const ref = typeof OL.isReferenceResource === 'function' ? OL.isReferenceResource(res) : false;
    const flags = [];
    if (!ref && res.type !== 'Workflow') {
        if (!base.placed) flags.push({ icon: 'map-pin-off', text: 'Not on map', tone: 'warn' });
        if (base.versionLabel) flags.push({ icon: 'user', text: base.versionLabel, tone: '' });
        else if (base.sameName > 1) flags.push({ icon: 'copy', text: `Same name x${base.sameName}`, tone: 'warn' });
        if (!base.placed && !base.usedBy) flags.push({ icon: 'unlink', text: 'Nothing uses it', tone: 'bad' });
    }
    return { ...base, flags, ref, updatedText: relTime(updatedMs(res)), initials: initialsOf(res.updatedBy), editor: res.updatedBy || '' };
};

const TYPE_TONE = (type) => {
    const t = String(type || '').toLowerCase();
    if (/zap/.test(t)) return '#f59e0b';
    if (/form|questionnaire/.test(t)) return 'var(--accent)';
    if (/event|schedul|calendar/.test(t)) return '#22c55e';
    if (/sheet|spreadsheet/.test(t)) return '#14b8a6';
    if (/folder|document|doc/.test(t)) return '#a78bfa';
    return 'var(--text-muted)';
};
OL.resourceTypeTile = function(res, size = 30) {
    const c = TYPE_TONE(res.type);
    return `<span style="width:${size}px;height:${size}px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;color:${c};background:color-mix(in srgb, ${c} 14%, transparent);">${OL.getLucideSVG ? OL.getLucideSVG(OL.getRegistryIcon(res.type), Math.round(size * 0.55), 'currentColor') : ''}</span>`;
};
const rpill = (inner, tone) => {
    const c = tone === 'warn' ? '#d97706' : tone === 'bad' ? '#ef4444' : 'var(--text-muted)';
    const bd = tone === 'warn' ? '#d9770655' : tone === 'bad' ? '#ef444455' : 'var(--line)';
    return `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;padding:2px 8px;border-radius:20px;border:1px solid ${bd};color:${c};white-space:nowrap;line-height:1.4;max-width:100%;min-width:0;overflow:hidden;text-overflow:ellipsis;box-sizing:border-box;">${inner}</span>`;
};
const rIcon = (n, s = 11) => `<i data-lucide="${n}" style="width:${s}px;height:${s}px;"></i>`;
// The workflow, stage and "Not on map" pills open a small placement menu right on the card or row, instead of the full resource
// window. Not offered for archived resources, references, workflows or the Master Vault (no flow map there).
const canPlaceFromCard = (res, info) => !(res.isArchived || res.archived) && !info.ref && res.type !== 'Workflow' && !window.location.hash.includes('vault');
OL.resourcePillsHtml = function(res, info) {
    const out = [];
    const pick = canPlaceFromCard(res, info);
    const place = (inner, tone) => pick
        ? `<span title="Click to choose where this goes on the map" style="cursor:pointer;" onclick="event.stopPropagation();OL.openResourcePlaceMenu(event, '${esc(res.id)}')">${rpill(`${inner}${rIcon('chevron-down', 10)}`, tone)}</span>`
        : rpill(inner, tone);
    (info.workflows || []).slice(0, 1).forEach(w => out.push(place(`${rIcon('route')}${esc(w)}`)));
    if (info.stage) out.push(place(esc(info.stage)));
    if (res.folder) out.push(rpill(`${rIcon('folder')}${esc(res.subGroup ? `${res.folder} / ${res.subGroup}` : res.folder)}`));
    info.flags.forEach(f => out.push(f.icon === 'map-pin-off' ? place(`${rIcon(f.icon)}${f.text}`, f.tone) : rpill(`${rIcon(f.icon)}${f.text}`, f.tone)));
    return out.join('');
};

// ── PLACEMENT MENU ───────────────────────────────────────────────────────────────────────────────────────────────
// Every workflow, grouped by its stage. A tick means the resource is in that workflow; clicking a workflow adds or removes it
// (a resource can sit in several). Clicking a stage name puts the resource in that stage only, with no workflow.
function closeResourcePlaceMenu() {
    const m = document.getElementById('res-place-menu');
    if (m) m.remove();
    document.removeEventListener('mousedown', OL._resPlaceOutside, true);
    document.removeEventListener('keydown', OL._resPlaceKey, true);
}
OL.openResourcePlaceMenu = function(ev, resId) {
    closeResourcePlaceMenu();
    const data = OL.getCurrentProjectData();
    const res = (data.resources || []).find(r => String(r.id) === String(resId));
    if (!res) throw new Error(`Resource ${resId} was not found in this project.`);
    if (typeof OL.getPlacements !== 'function' || typeof OL.setResourcePlacements !== 'function') throw new Error('The flow map placement tools are not loaded yet.');
    const wfs = data.workflows || [];
    // stages grouped by map (in the order the maps are listed), keeping each map's own stage order
    const mapOrder = typeof OL.fvMaps === 'function' ? OL.fvMaps(data).map(m => m.id) : [];
    const mapIdx = st => Math.max(0, mapOrder.indexOf(typeof OL.fvStageMapId === 'function' ? OL.fvStageMapId(st, data) : ''));
    const stages = [...(data.stages || [])].map((st, i) => ({ st, i })).sort((a, b) => mapIdx(a.st) - mapIdx(b.st) || a.i - b.i).map(x => x.st);
    const here = OL.getPlacements(res);
    const inWf = new Set(here.map(p => String(p.workflowId || '')).filter(Boolean));
    const stageOnly = here.find(p => !p.workflowId && p.stageId);
    const row = (label, on, js, indent) => `<div class="res-place-row" data-label="${esc(String(label).toLowerCase())}" data-stage="${indent ? '' : '1'}" style="display:flex;align-items:center;gap:8px;padding:5px 12px 5px ${indent ? 26 : 12}px;cursor:pointer;font-size:12px;${on ? 'color:var(--accent);font-weight:600;' : ''}" onmouseover="this.style.background='var(--panel-soft)'" onmouseout="this.style.background=''" onclick="${js}"><span style="width:12px;display:inline-flex;">${on ? rIcon('check', 12) : ''}</span>${esc(label)}</div>`;
    const manyMaps = typeof OL.fvHasManyMaps === 'function' && OL.fvHasManyMaps(data);
    const mapHead = (st) => manyMaps ? `<div class="tiny muted" style="padding:4px 12px 0;font-weight:700;text-transform:uppercase;letter-spacing:.04em;">${esc((OL.fvMaps(data).find(m => m.id === OL.fvStageMapId(st, data)) || {}).name || '')}</div>` : '';
    const stageBlocks = stages.map(st => {
        const list = wfs.filter(w => String(w.stageId) === String(st.id));
        return `<div data-place-group style="padding:6px 0 2px;border-top:1px solid var(--line);">
            ${mapHead(st)}
            ${row(st.name || 'Stage', !!(stageOnly && String(stageOnly.stageId) === String(st.id)), `OL.placeResourceFromCard('${esc(res.id)}','stage','${esc(st.id)}')`, false)}
            ${list.map(w => row(w.name || 'Workflow', inWf.has(String(w.id)), `OL.placeResourceFromCard('${esc(res.id)}','wf','${esc(w.id)}')`, true)).join('')}
        </div>`;
    });
    const loose = wfs.filter(w => !stages.some(st => String(st.id) === String(w.stageId)));
    if (loose.length) stageBlocks.push(`<div data-place-group style="padding:6px 0 2px;border-top:1px solid var(--line);"><div class="tiny muted" style="padding:2px 12px;">No stage</div>${loose.map(w => row(w.name || 'Workflow', inWf.has(String(w.id)), `OL.placeResourceFromCard('${esc(res.id)}','wf','${esc(w.id)}')`, true)).join('')}</div>`);
    const menu = document.createElement('div');
    menu.id = 'res-place-menu';
    menu.style.cssText = 'position:fixed;z-index:100000;min-width:240px;max-width:340px;max-height:min(420px,70vh);overflow:auto;background:var(--panel);border:1px solid var(--line);border-radius:10px;box-shadow:0 10px 30px rgba(0,0,0,.35);padding:4px 0;';
    menu.innerHTML = `<div class="tiny muted" style="padding:6px 12px 2px;">Place "${esc(res.name)}" on the map</div>
        <div style="padding:4px 10px 6px;position:sticky;top:0;background:var(--panel);z-index:1;"><input id="res-place-search" type="text" autocomplete="off" placeholder="Search stages and workflows..." style="width:100%;box-sizing:border-box;font-size:12px;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--panel-soft);color:inherit;" oninput="OL.filterResourcePlaceMenu(this.value)"></div>
        ${stageBlocks.join('') || '<div class="tiny muted" style="padding:8px 12px;">This project has no stages or workflows yet. Add them on the flow map first.</div>'}
        <div id="res-place-none" class="tiny muted" style="display:none;padding:8px 12px;">No stage or workflow matches.</div>
        ${here.length ? `<div style="padding:4px 0;border-top:1px solid var(--line);">${row('Take off the map', false, `OL.placeResourceFromCard('${esc(res.id)}','none','')`, false)}</div>` : ''}
        <div style="padding:4px 0;border-top:1px solid var(--line);">${row('Open full resource...', false, `OL.closeResourcePlaceMenu();OL.openResourceModal('${esc(res.id)}')`, false)}</div>`;
    document.body.appendChild(menu);
    const r = (ev.currentTarget || ev.target).getBoundingClientRect();
    const mw = menu.offsetWidth, mh = menu.offsetHeight;
    menu.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - mw - 8))}px`;
    menu.style.top = `${r.bottom + 6 + mh > window.innerHeight ? Math.max(8, r.top - mh - 6) : r.bottom + 6}px`;
    const si = document.getElementById('res-place-search');
    if (si) si.focus();
    OL._resPlaceOutside = (e) => { if (!menu.contains(e.target)) closeResourcePlaceMenu(); };
    OL._resPlaceKey = (e) => { if (e.key === 'Escape') closeResourcePlaceMenu(); };
    document.addEventListener('mousedown', OL._resPlaceOutside, true);
    document.addEventListener('keydown', OL._resPlaceKey, true);
    if (window.lucide) lucide.createIcons();
};
OL.closeResourcePlaceMenu = closeResourcePlaceMenu;
// Typing narrows the list: a workflow shows when its own name matches; a stage group stays when the stage name matches (then
// all its workflows show) or when any of its workflows match.
OL.filterResourcePlaceMenu = function(q) {
    const menu = document.getElementById('res-place-menu');
    if (!menu) return;
    const needle = String(q || '').trim().toLowerCase();
    menu.querySelectorAll('[data-place-group]').forEach(g => {
        const rows = [...g.querySelectorAll('.res-place-row')];
        const stageRow = rows.find(r => r.dataset.stage === '1');
        const stageHit = !needle || (stageRow && stageRow.dataset.label.includes(needle));
        let any = stageHit;
        rows.forEach(r => {
            if (r === stageRow) { r.style.display = ''; return; }
            const hit = stageHit || r.dataset.label.includes(needle);
            r.style.display = hit ? '' : 'none';
            if (hit) any = true;
        });
        g.style.display = any ? '' : 'none';
    });
    const none = menu.querySelector('#res-place-none');
    if (none) none.style.display = [...menu.querySelectorAll('[data-place-group]')].some(g => g.style.display !== 'none') ? 'none' : '';
};
OL.placeResourceFromCard = function(resId, kind, targetId) {
    const data = OL.getCurrentProjectData();
    const res = (data.resources || []).find(r => String(r.id) === String(resId));
    if (!res) throw new Error(`Resource ${resId} was not found in this project.`);
    let next = OL.getPlacements(res).map(p => ({ ...p }));
    if (kind === 'none') next = [];
    else if (kind === 'stage') {
        if (!(data.stages || []).some(st => String(st.id) === String(targetId))) throw new Error(`Stage ${targetId} was not found.`);
        next = [{ workflowId: '', stageId: String(targetId), label: '', when: null }];
    } else if (kind === 'wf') {
        const w = (data.workflows || []).find(x => String(x.id) === String(targetId));
        if (!w) throw new Error(`Workflow ${targetId} was not found.`);
        next = next.filter(p => p.workflowId);                        // a stage-only placement gives way to a workflow
        const at = next.findIndex(p => String(p.workflowId) === String(targetId));
        if (at >= 0) next.splice(at, 1); else next.push({ workflowId: String(targetId), stageId: String(w.stageId || ''), label: '', when: null });
    } else throw new Error(`Unknown placement choice: ${kind}`);
    OL.setResourcePlacements(resId, next);
    closeResourcePlaceMenu();
    OL.persist();
    if (typeof OL.showToast === 'function') OL.showToast(next.length ? 'Placement updated.' : 'Taken off the map.');
};
// Same-name versions (one per team member) show as one row or card with a chip per version; nothing is hidden or merged.
// Option: a Calendly event's booking form and two emails sit inside the event's card instead of being listed on their own.
// Remembered across refreshes (per browser): stacking same-name versions and tucking Calendly forms/emails into events.
const LIB_TOGGLE_KEY = 'ol-library-toggles';
(() => { try { const t = JSON.parse(localStorage.getItem(LIB_TOGGLE_KEY) || '{}') || {}; ['libStack'].forEach(k => { if (typeof t[k] === 'boolean') state[k] = t[k]; }); } catch (e) { /* storage blocked: defaults */ } })();
// Emails sit inside their form or event unless someone chose "Own cards" (remembered per browser).
// A form's or event's own emails are part of it, never separate resources in the library, so this is always on (the old "Own cards"
// choice, which an earlier version remembered in the browser, is ignored).
state.libTuck = true;
OL.setLibToggle = function(key, value) {
    if (key === 'libTuck') return;   // not a choice any more: related emails always stay inside their form or event
    state[key] = value;
    try { const t = JSON.parse(localStorage.getItem(LIB_TOGGLE_KEY) || '{}') || {}; t[key] = value; localStorage.setItem(LIB_TOGGLE_KEY, JSON.stringify(t)); } catch (e) { /* not remembered, still applies now */ }
    OL.syncResourceLibraryFilters();
};
const TUCK_RE = /^cal-(form|confirm|reminder)-([A-Za-z0-9-]+)$/;
// the card a booking form / notification email belongs to: a Calendly event, a Jotform form (jf-jfemail-<form id>-<key>), or a Mailchimp/MailerLite automation (mc-email-/ml-email-<automation id>-<email id>)
const tuckParent = (id) => { id = String(id); const c = TUCK_RE.exec(id); if (c) return `cal-${c[2]}`; const j = /^jf-jfemail-(\d+)-[^-]+$/.exec(id); if (j) return `jf-${j[1]}`; const m = /^(mc|ml)-email-([A-Za-z0-9]+)-[A-Za-z0-9]+$/.exec(id); return m ? `${m[1]}-${m[2]}` : ''; };
OL._tuckOpen = OL._tuckOpen || new Set();
OL._tuckedParts = {};
OL.tuckParts = function(list) {
    OL._tuckedParts = {};
    if (!state.libTuck) return list;
    // Looking for forms or emails (type picked) or searching: show every one as its own card, not folded inside its event.
    // Their events still list them as chips when the filter is off.
    const pickedType = String((document.getElementById('lib-filter-type') || {}).value || state.libTypeFilter || '');
    if (/form|email/i.test(pickedType) || String(state.libSearch || '').trim()) return list;
    // the parent and its parts usually sit in different groups (grouped by type, say), so look at the whole project
    const all = (OL.getCurrentProjectData() || {}).resources || [];
    const show = (r) => state.showArchivedResources || !r.isArchived;
    const parents = new Set(all.filter(r => r && show(r)).map(r => String(r.id)));
    all.forEach(r => {
        const par = r && tuckParent(r.id);
        if (par && parents.has(par) && show(r)) (OL._tuckedParts[par] = OL._tuckedParts[par] || []).push(r);
    });
    // Beyond the id patterns above: any email the project links from a form or an event (a step link, a callout on the map, or a set
    // parent) is kept inside that form or event too. Only a form, questionnaire or event is a parent here; an email used by a Zap
    // or a campaign stays its own card.
    const tucked = new Set();
    Object.values(OL._tuckedParts).forEach(parts => parts.forEach(r => tucked.add(String(r.id))));
    const live = all.filter(r => r && show(r));
    const idx = buildParentIndex(live);
    const isEventKind = (r) => /event|schedul|calendar|booking/i.test(String(r.type || ''));
    const hostOf = new Map();   // a form tucked into an event -> that event, so its own emails follow it there
    live.slice().sort((a, b) => (isFormKind(b) - isFormKind(a))).forEach(r => {
        if (!(isEmailKind(r) || isFormKind(r)) || tucked.has(String(r.id))) return;
        // the form or event first, then whatever else links to it (a Zap, a campaign): an email always sits under something that uses it
        const ps = idx.parentsOf.get(String(r.id)) || [];
        // a booking form belongs to an event only; any other form stays its own card
        const par = isFormKind(r) ? ps.find(isEventKind) : (ps.find(p => isFormKind(p) || isEventKind(p)) || ps[0]);
        if (!par) return;
        // a form that is itself tucked into an event has no card of its own, so its emails go inside the event
        const host = String(hostOf.get(String(par.id)) || (tuckParent(par.id) && parents.has(tuckParent(par.id)) ? tuckParent(par.id) : par.id));
        if (isFormKind(r)) hostOf.set(String(r.id), host);
        (OL._tuckedParts[host] = OL._tuckedParts[host] || []).push(r);
        tucked.add(String(r.id));
    });
    return list.filter(r => { const par = tuckParent(r.id); return !((par && OL._tuckedParts[par]) || tucked.has(String(r.id))); });
};
OL.tuckedPartsHtml = function(res, members) {
    if (!state.libTuck) return '';
    const ev = (members && members[0]) || res; const parts = OL._tuckedParts[String(ev.id)];
    if (!parts || !parts.length) return '';
    const word = (r) => (/^cal-form-/.test(r.id) ? 'Booking form' : /^cal-confirm-/.test(r.id) ? 'Confirmation email' : /^cal-reminder-/.test(r.id) ? 'Reminder email' : (r.name || 'Email'));
    // One small icon with a count, not a tag per part. Hover lists them; clicking opens the resource on its Collateral tab.
    const names = parts.map(word).join('\n');
    const evId = esc(String(ev.id));
    // The parent's name is already the row's title, so drop it from the front of each collateral name ("Event: Booking Form" -> "Booking Form").
    const shortName = (r) => {
        const full = String(r.name || '').trim(); const parent = String(ev.name || '').trim();
        if (parent && full.toLowerCase().startsWith(parent.toLowerCase())) {
            const rest = full.slice(parent.length).replace(/^[\s:\-\u2013\u2014|]+/, '').trim();
            if (rest) return rest;
        }
        return full || word(r);
    };
    const groups = new Map();
    parts.forEach(r => { const t = String(r.type || (isEmailKind(r) ? 'Email' : 'Form')); if (!groups.has(t)) groups.set(t, []); groups.get(t).push(r); });
    const panel = `<div id="tuck-exp-${evId}" data-tuck-exp style="display:${OL._tuckOpen.has(String(ev.id)) ? 'block' : 'none'};flex-basis:calc(100% - 7px);width:calc(100% - 7px);margin:2px 0 0 7px;box-sizing:border-box;padding:6px 8px;border:1px solid var(--panel-border);border-radius:8px;background:var(--bg);cursor:default;" onclick="event.stopPropagation()">
        ${[...groups.entries()].map(([type, items]) => `
            <div style="margin-bottom:4px;">
                <div style="font-size:10px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px;">${esc(type)} (${items.length})</div>
                ${items.map(r => `<div style="display:flex;align-items:center;gap:6px;padding:2px 0;font-size:11px;cursor:pointer;" onclick="event.stopPropagation();OL.selectResourceCard('${esc(String(r.id))}')" onmouseover="this.style.color='var(--accent)'" onmouseout="this.style.color=''"><i data-lucide="${isEmailKind(r) ? 'mail' : 'file-text'}" style="width:11px;height:11px;flex-shrink:0;"></i><span style="min-width:0;word-break:break-word;">${esc(shortName(r))}</span></div>`).join('')}
            </div>`).join('')}
    </div>`;
    const btn = `<button type="button" class="btn tiny soft" title="${esc(names)}" style="display:inline-flex;align-items:center;gap:3px;border-radius:20px;padding:1px 6px;font-size:10px;flex-shrink:0;" onclick="event.stopPropagation();OL.toggleTuckExpand('${evId}')">${[...groups.entries()].map(([t, items]) => `<span style="display:inline-flex;align-items:center;gap:2px;"><i data-lucide="${esc((typeof OL.getRegistryIcon === 'function' && OL.getRegistryIcon(t)) || (t === 'Email' ? 'mail' : 'file-text'))}" style="width:10px;height:10px;"></i>${items.length}</span>`).join('<span style="opacity:.35;">·</span>')}</button>`;
    return btn + panel;
};
// Remembered across re-renders so a background repaint of the list doesn't snap an opened list shut.
OL._tuckOpen = OL._tuckOpen || new Set();
OL.toggleTuckExpand = function(id) {
    const el = document.getElementById('tuck-exp-' + id);
    if (!el) throw new Error('Expanded list not found for ' + id);
    const open = el.style.display === 'none';
    el.style.display = open ? 'block' : 'none';
    if (open) OL._tuckOpen.add(String(id)); else OL._tuckOpen.delete(String(id));
};
// Data tags on a resource (the fields a form collects, an email's merge fields, ...) as one icon + count that expands a list grouped by category.
OL.dataTagsHtml = function(res) {
    const seen = new Map();
    (res.steps || []).forEach(st => (st.datapoints || []).forEach(d => { if (d && d.id != null && !seen.has(String(d.id))) seen.set(String(d.id), d); }));
    if (!seen.size) return '';
    const id = esc(String(res.id));
    const groups = new Map();
    [...seen.values()].forEach(d => { const c = String(d.category || 'Other'); if (!groups.has(c)) groups.set(c, []); groups.get(c).push(d); });
    const open = OL._tuckOpen.has('tag:' + String(res.id));
    const names = [...seen.values()].map(d => d.name || d.key || d.id).join('\n');
    const btn = `<button type="button" class="btn tiny soft" title="${esc(names)}" style="display:inline-flex;align-items:center;gap:3px;border-radius:20px;padding:1px 6px;font-size:10px;flex-shrink:0;" onclick="event.stopPropagation();OL.toggleTagExpand('${id}')"><i data-lucide="tags" style="width:10px;height:10px;"></i>${seen.size}</button>`;
    const panel = `<div id="tag-exp-${id}" style="display:${open ? 'block' : 'none'};flex-basis:calc(100% - 7px);width:calc(100% - 7px);margin:2px 0 0 7px;box-sizing:border-box;padding:6px 8px;border:1px solid var(--panel-border);border-radius:8px;background:var(--bg);cursor:default;" onclick="event.stopPropagation()">
        ${[...groups.entries()].map(([cat, items]) => `
            <div style="margin-bottom:4px;">
                <div style="font-size:10px;font-weight:600;color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:2px;">${esc(cat)} (${items.length})</div>
                ${items.map(d => `<div style="display:flex;align-items:center;gap:6px;padding:2px 0;font-size:11px;"><i data-lucide="tag" style="width:11px;height:11px;flex-shrink:0;color:#a78bfa;"></i><span style="min-width:0;word-break:break-word;">${esc(d.name || d.key || String(d.id))}</span></div>`).join('')}
            </div>`).join('')}
    </div>`;
    return btn + panel;
};
OL.toggleTagExpand = function(id) {
    const el = document.getElementById('tag-exp-' + id);
    if (!el) throw new Error('Data tag list not found for ' + id);
    const open = el.style.display === 'none';
    el.style.display = open ? 'block' : 'none';
    if (open) OL._tuckOpen.add('tag:' + String(id)); else OL._tuckOpen.delete('tag:' + String(id));
};
OL.collapseVersions = function(list) {
    list = OL.tuckParts(list);
    if (state.libStack === false || !list.length) return list.map(res => ({ res, members: null }));
    OL.resourceInfo(list[0]);
    const infoOf = (r) => OL._resInfoCache && OL._resInfoCache.info.get(String(r.id));
    const seen = new Set(); const out = [];
    list.forEach(res => {
        const k = (infoOf(res) || {}).versionKey;
        if (!k) { out.push({ res, members: null }); return; }
        if (seen.has(k)) return; seen.add(k);
        const members = list.filter(r => (infoOf(r) || {}).versionKey === k);
        out.push(members.length > 1 ? { res: members[0], members } : { res, members: null });
    });
    return out;
};
OL.versionChipsHtml = function(members) {
    if (!members || members.length < 2) return '';
    // collapsed to one small line by default so stacked cards stay short; the button opens the chips
    const chips = members.map(m => `<button type="button" class="btn tiny soft" style="border-radius:20px;padding:1px 10px;font-size:11px;" onclick="event.stopPropagation();OL.selectResourceCard('${esc(m.id)}')" title="Open ${esc(OL.resourceInfo(m).versionLabel)}'s version">${esc(OL.resourceInfo(m).versionLabel)}</button>`).join('');
    return `<div style="margin-top:4px;"><button type="button" aria-expanded="false" class="btn tiny soft" style="border-radius:20px;padding:0 10px;font-size:11px;" onclick="event.stopPropagation();const w=this.nextElementSibling;const o=w.style.display==='none';w.style.display=o?'flex':'none';this.setAttribute('aria-expanded',o);this.querySelector('span').textContent=o?'\u25B4':'\u25BE';">${members.length} versions <span>\u25BE</span></button><div style="display:none;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px;">${chips}</div></div>`;
};
OL.resourceStatusDot = function(res) {
    if (typeof OL.isReferenceResource === 'function' && OL.isReferenceResource(res)) return '';
    const pill = typeof OL.renderResourceStatusPill === 'function' ? OL.renderResourceStatusPill(res) : '';
    const m = /color:\s*([^;]+);/.exec(pill); const label = />([^<]+)<\/span>\s*$/.exec(pill);
    if (!label) return pill;
    const c = m ? m[1].trim() : 'var(--accent)';
    return `<span style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--text-dim);white-space:nowrap;cursor:pointer;" title="Click to change status"
        onclick="event.stopPropagation(); OL.openEditResourceStatusDropdown(event, '${esc(res.id)}')"><span style="width:7px;height:7px;border-radius:50%;background:${c};"></span>${label[1]}</span>`;
};
if (!document.getElementById('res-row-style')) {
    const st = document.createElement('style'); st.id = 'res-row-style';
    st.textContent = '.res-hover-acts{opacity:0;transition:opacity .15s}.res-hoverable:hover .res-hover-acts,.res-hoverable:focus-within .res-hover-acts{opacity:1}';
    document.head.appendChild(st);
}

const LIB_CONTROLS = [
    ['lib-filter-type', 'Type'], ['lib-filter-folder', 'Folder'], ['lib-filter-app', 'App'], ['lib-filter-assignee', 'Owner'], ['lib-filter-updated', 'Updated'],
    ['lib-filter-scoped', 'Scoping'], ['lib-filter-party', 'Party'], ['lib-filter-logic', 'Logic'], ['lib-filter-updated-since', 'Since']
];
const LIB_QUICK_LABELS = { favorites: 'Favorites', notOnMap: 'Not on map', needsReview: 'Needs review', sameName: 'Same name', orphan: 'Nothing uses it', noSteps: 'No steps', synced: 'Synced from app' };

function paintLibraryChips(shown, total, facts) {
    const chips = [];
    const chip = (label, onclick) => `<span class="pill tiny" style="display:inline-flex;align-items:center;gap:5px;background:var(--panel-soft);border:1px solid var(--accent);color:var(--accent);">${esc(label)} <a href="javascript:void(0)" onclick="${onclick}" aria-label="Remove filter" style="display:inline-flex;color:inherit;"><i data-lucide="x" style="width:11px;height:11px;"></i></a></span>`;
    let n = 0;
    LIB_CONTROLS.forEach(([id, name]) => {
        const el = document.getElementById(id);
        if (!el || !el.value) return;
        const text = el.tagName === 'SELECT' ? (el.selectedOptions[0] ? el.selectedOptions[0].text : el.value) : el.value;
        chips.push(chip(`${name}: ${text}`, `OL.libClearFilter('${id}')`)); n++;
    });
    Object.keys(state.libQuick || {}).forEach(k => { if (state.libQuick[k]) { chips.push(chip(LIB_QUICK_LABELS[k] || k, `OL.libToggleQuick('${k}')`)); n++; } });
    const box = document.getElementById('lib-active-chips'); if (box) box.innerHTML = chips.join('');
    const badge = document.getElementById('lib-filter-badge'); if (badge) { badge.textContent = String(n); badge.style.display = n ? 'inline-block' : 'none'; }
    const count = document.getElementById('lib-count'); if (count) count.textContent = shown === total ? `${total} resources` : `${shown} of ${total}`;
    Object.keys(LIB_QUICK_LABELS).forEach(k => { const c = document.querySelector(`[data-quick-count="${k}"]`); if (c) { const n = facts.sets[k] ? facts.sets[k].size : 0; c.textContent = n ? String(n) : ''; c.style.display = n ? 'inline-block' : 'none'; } });   // same pill as the Filters count
    if (window.lucide) window.lucide.createIcons();
}

export function libTogglePanel(name) {
    state.libPanel = state.libPanel === name ? '' : (name || '');
    const f = document.getElementById('lib-filters-panel'), v = document.getElementById('lib-view-panel');
    if (f) f.style.display = state.libPanel === 'filters' ? 'block' : 'none';
    if (v) v.style.display = state.libPanel === 'view' ? 'block' : 'none';
}
export function libToggleQuick(key) {
    state.libQuick = state.libQuick || {};
    state.libQuick[key] = !state.libQuick[key];
    state.libQuickChosen = true;   // see resources-filter-memory.js: the person's own choice replaces the Favorites default
    const b = document.getElementById(`lib-q-${key}`);
    if (b) b.style.cssText = `border-radius:20px; ${state.libQuick[key] ? 'background:var(--panel-soft); border:1px solid var(--accent); color:var(--accent);' : ''}`;
    OL.syncResourceLibraryFilters();
    // Favorites is a short list, so show it open: every group expanded as soon as the filter goes on.
    if (key === 'favorites' && state.libQuick[key]) setAllResourceGroups(true);
}
export function libClearFilter(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Filter control ${id} not found`);
    if (el.tagName === 'SELECT') el.selectedIndex = 0; else el.value = '';
    OL.syncResourceLibraryFilters();
}


// Sub-groups inside a folder: items without one come first (unlabelled), then each sub-group A-Z.
function splitSubGroups(items) {
    const map = new Map();
    items.forEach(r => { const k = String(r.subGroup || '').trim(); if (!map.has(k)) map.set(k, []); map.get(k).push(r); });
    return [...map.entries()].sort(([a], [b]) => (!!b - !!a) || a.localeCompare(b)).map(([label, list]) => ({ label, items: list }));
}

// ── TAGS: process stage, folder and sub-group shown as small pills on cards and list rows ────────────────────────
OL.resourceTagsHtml = function(res) {
    const data = (typeof OL.getCurrentProjectData === 'function' ? OL.getCurrentProjectData() : null) || {};
    const stage = res.stageId ? (data.stages || []).find(s => String(s.id) === String(res.stageId)) : null;
    const pill = (icon, text, color) => `<span class="pill tiny" style="display:inline-flex;align-items:center;gap:3px;background:${color}1a;color:${color};border:1px solid ${color}44;font-size:8px;padding:1px 5px;white-space:nowrap;"><i data-lucide="${icon}" style="width:8px;height:8px;"></i>${esc(text)}</span>`;
    return [
        stage ? pill('milestone', stage.name, '#a78bfa') : '',
        res.folder ? pill('folder', res.subGroup ? `${res.folder} / ${res.subGroup}` : res.folder, '#64c6a2') : '',
    ].join('');
};

// ── BULK UPDATE ───────────────────────────────────────────────────────────────────────────────────────────────────
// Tick resources (cards, list rows, or a whole group) and a bar appears with Type, Status, Process stage, Folder,
// Sub-group and Archive, the same idea as the task bar. Nothing is written until "Apply to Selected".
OL.bulkResourceSelection = OL.bulkResourceSelection || {};

const libraryResources = () => (window.location.hash.includes('vault') ? (state.master.resources || []) : (getActiveClient()?.projectData?.localResources || []));
const distinct = (key) => [...new Set(libraryResources().map(r => String(r[key] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));

OL.toggleResourceSelect = function(id, on) {
    if (on) OL.bulkResourceSelection[id] = true; else delete OL.bulkResourceSelection[id];
    OL.refreshBulkResourceBar();
};
OL.toggleResourceGroupSelect = function(idsCsv, on) {
    String(idsCsv || '').split(',').filter(Boolean).forEach(id => { if (on) OL.bulkResourceSelection[id] = true; else delete OL.bulkResourceSelection[id]; });
    document.querySelectorAll('input[data-res-sel]').forEach(cb => { cb.checked = !!OL.bulkResourceSelection[cb.getAttribute('data-res-sel')]; });
    OL.refreshBulkResourceBar();
};
OL.clearResourceSelection = function() {
    OL.bulkResourceSelection = {};
    document.querySelectorAll('input[data-res-sel], input[data-res-group]').forEach(cb => { cb.checked = false; });
    OL.refreshBulkResourceBar();
};
OL.selectAllShownResources = function() {
    document.querySelectorAll('input[data-res-sel]').forEach(cb => { cb.checked = true; OL.bulkResourceSelection[cb.getAttribute('data-res-sel')] = true; });
    OL.refreshBulkResourceBar();
};

// "+ New folder…" in the bulk bar's Folder / Sub-group lists asks for a name and adds it as the chosen option.
OL.bulkResourceNewOption = function(sel) {
    if (sel.value !== '__new__') return;
    const label = sel.id === 'bulk-res-folder' ? 'Folder name' : 'Sub-group name';
    const name = (prompt(`${label}:`) || '').trim();
    if (!name) { sel.value = ''; return; }
    const opt = document.createElement('option');
    opt.value = name; opt.textContent = name;
    sel.insertBefore(opt, sel.querySelector('option[value="__new__"]'));
    sel.value = name;
};

OL.refreshBulkResourceBar = function() {
    let bar = document.getElementById('bulk-resource-bar');
    const ids = Object.keys(OL.bulkResourceSelection);
    // Only on the library screen, and only while something is ticked.
    if (!ids.length || !document.getElementById('resource-library-results')) { if (bar) bar.remove(); return; }
    const keepState = bar ? ['bulk-res-type', 'bulk-res-status', 'bulk-res-stage', 'bulk-res-app', 'bulk-res-folder', 'bulk-res-subgroup'].map(id => [id, document.getElementById(id)?.value || '']) : [];
    if (!bar) { bar = document.createElement('div'); bar.id = 'bulk-resource-bar'; document.body.appendChild(bar); }
    bar.style.cssText = 'position:fixed; bottom:20px; left:50%; transform:translateX(-50%); z-index:500; padding:10px 16px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; justify-content:center; border:1px solid var(--accent); background:var(--panel-dark, #111); box-shadow:0 8px 24px rgba(0,0,0,0.4); border-radius:10px; max-width:94vw;';

    const types = [...new Set([...(state.master.resourceTypes || []).map(t => t.type), 'General'])].filter(Boolean);
    const data = (typeof OL.getCurrentProjectData === 'function' ? OL.getCurrentProjectData() : null) || {};
    const stages = data.stages || [];
    const folders = distinct('folder'), subGroups = distinct('subGroup');
    const opts = (list) => list.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    // apps: this project's own first, then the master list; one entry per name
    const apps = []; const seenApps = new Set();
    [...(getActiveClient()?.projectData?.localApps || []), ...(state.master.apps || [])].forEach(a => {
        const k = String(a?.name || '').trim().toLowerCase();
        if (k && !seenApps.has(k)) { seenApps.add(k); apps.push(a); }
    });
    apps.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const sel = (id, first, body, w = 'auto') => `<select id="${id}" class="modal-input tiny" style="width:${w};">${`<option value="">${first}</option>`}${body}</select>`;

    bar.innerHTML = `
        <strong class="tiny" style="white-space:nowrap;">${ids.length} resource${ids.length === 1 ? '' : 's'} selected</strong>
        ${sel('bulk-res-type', 'Set Type...', opts(types))}
        ${sel('bulk-res-status', 'Set Status...', opts(RESOURCE_STATUSES))}
        ${sel('bulk-res-stage', 'Set Process Stage...', `<option value="__none__">— No stage —</option>${stages.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}`)}
        ${sel('bulk-res-app', 'Set App...', `<option value="__none__">— No app —</option>${apps.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}`)}
        <select id="bulk-res-folder" class="modal-input tiny" style="width:auto;" onchange="OL.bulkResourceNewOption(this)"><option value="">Set Folder...</option><option value="__none__">— No folder —</option>${opts(folders)}<option value="__new__">+ New folder…</option></select>
        <select id="bulk-res-subgroup" class="modal-input tiny" style="width:auto;" onchange="OL.bulkResourceNewOption(this)"><option value="">Set Sub-group...</option><option value="__none__">— No sub-group —</option>${opts(subGroups)}<option value="__new__">+ New sub-group…</option></select>
        <button class="btn tiny primary" onclick="OL.applyBulkResourceEdit()">Apply to Selected</button>
        <button class="btn tiny soft" onclick="OL.bulkArchiveResources(true)" style="display:flex; align-items:center; gap:4px;"><i data-lucide="archive" style="width:12px;height:12px;"></i> Archive</button>
        <button class="btn tiny soft" onclick="OL.bulkArchiveResources(false)" style="display:flex; align-items:center; gap:4px;"><i data-lucide="archive-restore" style="width:12px;height:12px;"></i> Unarchive</button>
        <button class="btn tiny soft" onclick="OL.selectAllShownResources()">Select all shown</button>
        <button class="btn tiny soft" onclick="OL.clearResourceSelection()">Clear</button>`;
    // Keep what was picked while ticking more boxes (the bar is redrawn on every tick).
    keepState.forEach(([id, v]) => {
        const el = document.getElementById(id);
        if (!el || !v) return;
        if (![...el.options].some(o => o.value === v)) { const o = document.createElement('option'); o.value = v; o.textContent = v; el.insertBefore(o, el.querySelector('option[value="__new__"]')); }
        el.value = v;
    });
    if (window.lucide) window.lucide.createIcons();
};
window.addEventListener('hashchange', () => { if (!document.getElementById('resource-library-results')) document.getElementById('bulk-resource-bar')?.remove(); });

const selectedResources = () => {
    const ids = new Set(Object.keys(OL.bulkResourceSelection));
    return libraryResources().filter(r => ids.has(String(r.id)));
};
const afterBulkResourceChange = () => {
    OL.persist();
    OL.bulkResourceSelection = {};
    document.getElementById('bulk-resource-bar')?.remove();
    renderResourceManager();
};

OL.applyBulkResourceEdit = function() {
    const v = (id) => document.getElementById(id)?.value || '';
    const type = v('bulk-res-type'), status = v('bulk-res-status'), stage = v('bulk-res-stage'), app = v('bulk-res-app'), folder = v('bulk-res-folder'), sub = v('bulk-res-subgroup');
    if (!type && !status && !stage && !app && !folder && !sub) { alert('Choose at least one thing to change (type, status, process stage, app, folder or sub-group), or use Archive.'); return; }
    const appPick = app && app !== '__none__' ? [...(getActiveClient()?.projectData?.localApps || []), ...(state.master.apps || [])].find(a => String(a.id) === app) : null;
    if (app && app !== '__none__' && !appPick) { alert('That app is no longer in the library.'); return; }
    const list = selectedResources();
    if (!list.length) { alert('None of the selected resources are in this library any more.'); return; }

    let stepsChanged = 0;
    list.forEach(res => {
        if (type) {
            res.type = type;
            res.typeKey = type.toLowerCase().replace(/[^a-z0-9]+/g, '');
            const entry = (state.master.resourceTypes || []).find(t => t.type === type);
            if (entry) res.archetype = entry.archetype || 'Base';
        }
        if (status) res.status = status;
        if (stage) res.stageId = stage === '__none__' ? '' : stage;
        if (app) {
            const prevAppId = res.appId;
            const isZap = String(res.type || '').toLowerCase() === 'zap';   // a Zap is several apps by design: its steps keep their own
            if (appPick) {
                res.appId = appPick.id; res.appName = appPick.name;
                // the steps use it too where they have no app of their own
                if (!isZap) (res.steps || []).forEach((st) => { if (st && !st.appId) { st.appId = appPick.id; st.appName = appPick.name; stepsChanged++; } });
            } else {
                res.appId = ''; res.appName = '';   // no app: grouping falls back to the apps its steps use
                // steps that used the app this resource had are cleared with it; steps with another app keep it
                if (!isZap && prevAppId) (res.steps || []).forEach((st) => { if (st && String(st.appId) === String(prevAppId)) { st.appId = ''; st.appName = ''; stepsChanged++; } });
            }
        }
        if (folder) {
            res.folder = folder === '__none__' ? '' : folder;
            if (folder === '__none__') res.subGroup = '';   // a sub-group lives inside a folder
        }
        if (sub) res.subGroup = sub === '__none__' ? '' : sub;
    });
    afterBulkResourceChange();
    if (typeof OL.showToast === 'function') OL.showToast(`Updated ${list.length} resource${list.length === 1 ? '' : 's'}${stepsChanged ? ` and ${stepsChanged} step${stepsChanged === 1 ? '' : 's'}` : ''}.`);
};

OL.bulkArchiveResources = function(archive) {
    const list = selectedResources();
    if (!list.length) return;
    if (archive && list.length > 5 && !confirm(`Archive ${list.length} resources? They are hidden from the library (not deleted) and can be unarchived.`)) return;
    list.forEach(res => { res.isArchived = !!archive; });
    afterBulkResourceChange();
    if (typeof OL.showToast === 'function') OL.showToast(`${archive ? 'Archived' : 'Unarchived'} ${list.length} resource${list.length === 1 ? '' : 's'}.`);
};

// The Archive / Unarchive button on a single resource row (it was wired up but never defined).
OL.toggleArchiveResource = function(resId) {
    const res = libraryResources().find(r => String(r.id) === String(resId));
    if (!res) return;
    res.isArchived = !(res.isArchived || res.archived);
    res.archived = res.isArchived;   // the row reads either flag
    OL.persist();
    renderResourceManager();
    if (typeof OL.showToast === 'function') OL.showToast(res.isArchived ? 'Archived.' : 'Unarchived.');
};

// ── GROUPING ─────────────────────────────────────────────────────────────────────────────────────────────────────
// The Resources tab used to be one flat list of types. Now that the Swimlanes view is gone there was no way to see
// resources by where they sit in the process, so the tab can group by Type (the default), Process stage, Parent
// workflow, App, Scoping status or Responsible party. The choice is remembered on this device.
export const RESOURCE_GROUP_MODES = [
    { key: 'type', label: 'Type' },
    { key: 'folder', label: 'Folder / sub-group' },
    { key: 'stage', label: 'Process stage' },
    { key: 'workflow', label: 'Parent workflow' },
    { key: 'parent', label: 'Parent resource (forms and emails under what uses them)' },
    { key: 'app', label: 'App' },
    { key: 'scope', label: 'Scoping status' },
    { key: 'party', label: 'Responsible party' },
    { key: 'updated', label: 'Last updated' },
    { key: 'none', label: 'No grouping' },
];
const GROUP_BY_KEY = 'ol_resource_group_by';
// A second level inside each group. "Automatic" keeps the old behaviour (a folder's own sub-groups); "None" is one flat group.
const SUBGROUP_BY_KEY = 'ol_resource_subgroup_by';
export const RESOURCE_SUBGROUP_MODES = [
    { key: 'auto', label: 'Automatic' },
    { key: 'none', label: 'Nothing (one level)' },
    ...RESOURCE_GROUP_MODES.filter((m) => m.key !== 'none').map((m) => ({ key: m.key, label: m.key === 'parent' ? 'Parent resource' : m.label })),
    { key: 'subgroup', label: 'Sub-group (inside a folder)' },
];

// Which group sections are open survives re-renders (every save redraws the page) and reloads. Stored per grouping
// mode + group name on this device; a section nobody has touched falls back to the "short list opens" default.
const GROUP_OPEN_KEY = 'ol_resource_group_open';
const readGroupOpen = () => { try { return JSON.parse(localStorage.getItem(GROUP_OPEN_KEY) || '{}') || {}; } catch (e) { return {}; } };
const writeGroupOpen = (m) => { try { localStorage.setItem(GROUP_OPEN_KEY, JSON.stringify(m)); } catch (e) { /* not remembered */ } };
export function rememberResourceGroup(summaryEl) {
    // the click toggles <details> after this handler runs, so read the state on the next tick
    setTimeout(() => {
        const d = summaryEl?.closest?.('details.res-group');
        const key = d?.getAttribute('data-group-key');
        if (!key) return;
        const m = readGroupOpen(); m[key] = d.open; writeGroupOpen(m);
    }, 0);
}
export function jumpToResourceGroup(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Section ${id} is not on the page`);
    if (el.tagName === 'DETAILS' && !el.open) {
        el.open = true;
        const k = el.getAttribute('data-group-key');
        if (k) { const m = readGroupOpen(); m[k] = true; writeGroupOpen(m); }
    }
    // land just under the pinned bar, whatever its height is right now (tiles can wrap onto extra rows)
    const scroller = document.getElementById('mainContent');
    const bar = document.querySelector('.lib-sticky-wrap');
    if (!scroller) throw new Error('The page scroller was not found.');
    const barBottom = bar ? bar.getBoundingClientRect().bottom : scroller.getBoundingClientRect().top;
    const delta = el.getBoundingClientRect().top - barBottom - 12;
    scroller.scrollBy({ top: delta, behavior: 'smooth' });
}
export function setAllResourceGroups(open) {
    const m = readGroupOpen();
    document.querySelectorAll('details.res-group').forEach((d) => { d.open = open; const k = d.getAttribute('data-group-key'); if (k) m[k] = open; });
    writeGroupOpen(m);
}

// ── SORT + LAST-UPDATED HELPERS ──────────────────────────────────────────────────────────────────────────────────
export const RESOURCE_SORTS = [
    { key: 'name', label: 'Name A-Z' },
    { key: 'recent', label: 'Recently updated' },
    { key: 'oldest', label: 'Least recently updated' },
];
const SORT_KEY = 'ol_resource_sort';
export function getResourceSort() {
    let v = '';
    try { v = localStorage.getItem(SORT_KEY) || ''; } catch (e) { /* storage blocked: fall back to name */ }
    return RESOURCE_SORTS.some(m => m.key === v) ? v : 'name';
}
export function setResourceSort(value) {
    try { localStorage.setItem(SORT_KEY, value); } catch (e) { /* not remembered, still applies now */ }
    OL.syncResourceLibraryFilters();
}
const updatedMs = (res) => { const t = Date.parse(res?.updatedAt || ''); return Number.isNaN(t) ? 0 : t; };
// Age buckets for the "Last updated" grouping, newest first. Resources never edited since stamping began go last.
const UPDATED_BUCKETS = [
    { label: 'Today', max: 1 }, { label: 'Yesterday', max: 2 }, { label: 'Earlier this week', max: 7 },
    { label: 'Last 30 days', max: 30 }, { label: '1 to 3 months ago', max: 90 }, { label: 'More than 3 months ago', max: Infinity },
];
function updatedBucket(res) {
    const t = updatedMs(res);
    if (!t) return null;
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const days = Math.floor((startToday.getTime() - new Date(t).setHours(0, 0, 0, 0)) / 86400000) + 1;   // today = 1
    return UPDATED_BUCKETS.findIndex(b => days <= b.max);
}
export function getResourceGroupBy() {
    let v = '';
    try { v = localStorage.getItem(GROUP_BY_KEY) || ''; } catch (e) { /* storage blocked: fall back to Type */ }
    return RESOURCE_GROUP_MODES.some(m => m.key === v) ? v : 'type';
}
export function getResourceSubGroupBy() {
    let v = '';
    try { v = localStorage.getItem(SUBGROUP_BY_KEY) || ''; } catch (e) { /* storage blocked: automatic */ }
    return RESOURCE_SUBGROUP_MODES.some(m => m.key === v) ? v : 'auto';
}
export function setResourceSubGroupBy(value) {
    try { localStorage.setItem(SUBGROUP_BY_KEY, value); } catch (e) { /* not remembered, still applies now */ }
    OL.syncResourceLibraryFilters();
}
export function setResourceGroupBy(value) {
    try { localStorage.setItem(GROUP_BY_KEY, value); } catch (e) { /* not remembered, still applies now */ }
    OL.syncResourceLibraryFilters();
}

// ── PARENT INDEX ─────────────────────────────────────────────────────────────────────────────────────────────────
// "Parent resource" grouping: a form or email template sits under the resource that uses it (a scheduling event, an email
// campaign, a Zap...). A resource uses another when one of its steps links to it, when a step's logic points at it, or when
// it is the form's / email's parent in the process map. Emails are never parents; a form can be the parent of its own
// emails (autoresponders), and then it heads its own group instead of sitting under the event or Zap.
// Same idea as the flow map's collateral: any type that reads as a form or an email (Email Template, Welcome Email, Intake Form...),
// except the types that run a flow of their own (Email Campaign, Email Sequence, Workflow...), which are parents.
const FLOW_KINDS = new Set(['zap', 'workflow', 'email campaign', 'process', 'decision', 'checklist', 'task']);
const isChildKind = (r) => {
    const t = String(r?.type || '').trim().toLowerCase();
    if (!t || FLOW_KINDS.has(t) || /campaign|sequence|series|drip|automation|workflow|journey/.test(t)) return false;
    return /\b(forms?|questionnaires?|emails?|signatures?|letters?)\b/.test(t);
};
const isEmailKind = (r) => isChildKind(r) && /\bemails?\b|letters?/.test(String(r?.type || '').toLowerCase());
const isFormKind = (r) => isChildKind(r) && !isEmailKind(r);
function buildParentIndex(all) {
    const byId = new Map(all.map((r) => [String(r.id), r]));
    // a logic target looks like "<resourceId>-<stepId>"; take the longest prefix that is a real resource
    const resolve = (tid) => {
        const t = String(tid || '');
        if (byId.has(t)) return byId.get(t);
        for (let i = t.lastIndexOf('-'); i > 0; i = t.lastIndexOf('-', i - 1)) {
            const hit = byId.get(t.slice(0, i));
            if (hit) return hit;
        }
        return null;
    };
    const parentsOf = new Map();   // child id -> [parent resource]
    const kids = new Set();        // ids of resources that have at least one form/email under them
    const add = (parent, child) => {
        if (!parent || !child || parent === child || !isChildKind(child)) return;
        // a form can parent its own emails; nothing else that reads as a form/email can be a parent
        if (isChildKind(parent) && !(isFormKind(parent) && isEmailKind(child))) return;
        const key = String(child.id);
        const list = parentsOf.get(key) || [];
        if (!list.includes(parent)) { list.push(parent); parentsOf.set(key, list); }
        kids.add(String(parent.id));
    };
    all.forEach((p) => {
        (p.steps || []).forEach((st) => {
            (st.links || []).forEach((l) => add(p, byId.get(String(l.id))));
            // collateral attached on the flow map ("+" on a step): an email template or form picked from the library
            (st.callouts || []).forEach((c) => { if (c && c.libId) add(p, byId.get(String(c.libId))); });
            ((st.logic && st.logic.out) || []).forEach((o) => add(p, resolve(o.targetId)));
        });
    });
    all.forEach((p) => (p.callouts || []).forEach((c) => { if (c && c.libId) add(p, byId.get(String(c.libId))); }));
    all.forEach((c) => { if (c.parentId && isChildKind(c)) add(byId.get(String(c.parentId)), c); });
    return { parentsOf, kids };
}

// items -> [{ label, icon, items, typeKey? }]. Named groups run A-Z; the "none of these" group always runs last.
function buildResourceGroups(items, mode) {
    const data = (typeof OL.getCurrentProjectData === 'function' ? OL.getCurrentProjectData() : null) || {};
    const stages = data.stages || [];
    const all = data.resources || items;
    const sortMode = mode === 'updated' && getResourceSort() === 'name' ? 'recent' : getResourceSort();
    const byName = sortMode === 'recent' ? (a, b) => (updatedMs(b) - updatedMs(a)) || String(a.name || '').localeCompare(String(b.name || ''))
        : sortMode === 'oldest' ? (a, b) => ((updatedMs(a) || Infinity) - (updatedMs(b) || Infinity)) || String(a.name || '').localeCompare(String(b.name || ''))
        : (a, b) => String(a.name || '').localeCompare(String(b.name || ''));
    const parentIdx = mode === 'parent' ? buildParentIndex(all) : null;
    const parentLabels = new Map();   // parent id -> its group label (two parents with one name stay separate)
    const labelFor = (p) => {
        const k = String(p.id);
        if (!parentLabels.has(k)) {
            const base = p.name || 'Untitled';
            const taken = new Set(parentLabels.values());
            parentLabels.set(k, taken.has(base) ? `${base} (${p.type || 'resource'})` : base);
        }
        return parentLabels.get(k);
    };
    const buckets = new Map();   // label -> { icon, items, order, last, typeKey }
    const put = (label, item, extra = {}) => {
        if (!buckets.has(label)) buckets.set(label, { label, icon: 'folder', items: [], order: 0, last: false, ...extra });
        buckets.get(label).items.push(item);
    };

    items.forEach(res => {
       const scope = OL.getScopingDataForResource ? OL.getScopingDataForResource(res.id) : null;
       if (mode === 'none') put('All resources', res, { icon: 'layers' });
       else if (mode === 'parent') {
           // a form that has its own emails (autoresponders) heads its own group instead of sitting under the event/Zap
           const formWithKids = isFormKind(res) && parentIdx.kids.has(String(res.id));
           if (isChildKind(res) && !formWithKids) {
               const ps = parentIdx.parentsOf.get(String(res.id)) || [];
               if (ps.length) ps.forEach((p) => put(labelFor(p), res, { icon: OL.getRegistryIcon ? OL.getRegistryIcon(p.type) : 'folder', pin: String(p.id) }));
               else put('Forms and emails with no parent', res, { icon: 'circle-dashed', last: true });
           } else if (parentIdx.kids.has(String(res.id))) {
               put(labelFor(res), res, { icon: OL.getRegistryIcon ? OL.getRegistryIcon(res.type) : 'folder', pin: String(res.id) });
           } else {
               put('Other resources', res, { icon: 'layers', last: true });
           }
       }
        else if (mode === 'updated') {
            const bi = updatedBucket(res);
            bi === null ? put('No edit date yet', res, { icon: 'circle-dashed', last: true }) : put(UPDATED_BUCKETS[bi].label, res, { icon: 'clock', order: bi });
        }
        else if (mode === 'subgroup') {
            const sg = String(res.subGroup || '').trim();
            sg ? put(sg, res, { icon: 'corner-down-right' }) : put('No sub-group', res, { icon: 'circle-dashed', last: true });
        }
        else if (mode === 'folder') {
            const f = String(res.folder || '').trim();
            f ? put(f, res, { icon: 'folder' }) : put('No folder', res, { icon: 'folder-x', last: true });
        } else if (mode === 'stage') {
            const st = stages.find(s => String(s.id) === String(res.stageId));
            st ? put(st.name, res, { icon: 'milestone', order: stages.indexOf(st) }) : put('No stage', res, { icon: 'circle-dashed', last: true });
        } else if (mode === 'workflow') {
            const wf = res.parentId ? all.find(r => String(r.id) === String(res.parentId)) : null;
            wf ? put(wf.name, res, { icon: 'workflow' }) : put('Not in a workflow', res, { icon: 'circle-dashed', last: true });
        } else if (mode === 'app') {
            const app = res.appName || (res.steps || []).map(s => s.appName).find(Boolean);
            app ? put(app, res, { icon: 'grid-2x2' }) : put('No app', res, { icon: 'circle-dashed', last: true });
        } else if (mode === 'scope') {
            scope ? put(scope.status || 'Scoped', res, { icon: 'dollar-sign' }) : put('Not scoped', res, { icon: 'circle-dashed', last: true });
        } else if (mode === 'party') {
            scope && scope.responsibleParty ? put(scope.responsibleParty, res, { icon: 'users' }) : put('Not scoped', res, { icon: 'circle-dashed', last: true });
        } else {
            const type = res.type || 'General';
            put(type, res, { icon: OL.getRegistryIcon(type), typeKey: type });
        }
    });

    const list = [...buckets.values()];
    const rank = (r) => (/\b(form|questionnaire)s?\b/i.test(r.type || '') ? 0 : 1);
    list.forEach(g => g.items.sort(g.pin
        ? (a, b) => ((String(b.id) === g.pin) - (String(a.id) === g.pin)) || (rank(a) - rank(b)) || byName(a, b)   // the parent first, then its forms, then its emails
        : byName));
    // Stages follow their order on the process map; everything else is A-Z.
    return list.sort((a, b) => (a.last - b.last) || ((mode === 'stage' || mode === 'updated') ? a.order - b.order : 0) || a.label.localeCompare(b.label));
}

export function renderResourceGroups(container, items) {
  try {
    _renderResourceGroupsImpl(container, items);
  } catch (err) {
    console.error('💥 renderResourceGroups crashed:', err);
    if (container) {
        container.innerHTML = `
            <div style="padding:40px; text-align:center;">
                <div style="font-size:14px; font-weight:700; color:#ef4444; margin-bottom:10px;">
                    The resource library hit an error while rendering the grid.
                </div>
                <div style="font-size:12px; color:var(--text-muted); font-family:monospace; white-space:pre-wrap; text-align:left; max-width:700px; margin:0 auto; background:rgba(239,68,68,0.08); border:1px solid #ef4444; border-radius:8px; padding:16px;">${esc(err?.stack || err?.message || String(err))}</div>
            </div>`;
    }
  }
}

function _renderResourceGroupsImpl(container, items) {
    if (!state.showArchivedResources) {
        items = items.filter(r => !r.isArchived);
    }
    
    if (items.length === 0) {
        const staleTiles = document.getElementById('lib-tiles'); if (staleTiles) staleTiles.innerHTML = '';
        container.innerHTML = `<div class="empty-hint" style="padding: 100px; text-align: center; opacity: 0.5;">No resources matching your filters.</div>`;
        return;
    }

    // References are no longer pinned to the top (Favorites covers that): they sit in the list like any other
    // resource and group by their type, folder or whatever Group by is set to.
    const references = [];
    const standardItems = items;

    const mode = OL.getResourceGroupBy();
    const groups = buildResourceGroups(standardItems, mode);
    const listMode = OL.getViewMode('resources') === 'list';
    const layoutMode = OL.getViewMode('resources');
    const treeMode = layoutMode === 'tree', outlineMode = layoutMode === 'outline';
    const summaryMode = false;   // (the old "Folders only" layout is replaced by the tree and the outline)
    // Sections start open when the list is short or there is only one; otherwise a long library opens collapsed-by-choice
    // from the "Expand all / Collapse all" buttons, and each section remembers nothing between renders on purpose.
    const startOpen = groups.length <= 1 || standardItems.length <= 24;
    // Drilling down: after a group's card is opened, only that group is shown (its sub-group cards, then its resources).
    const drillG = state.libDrill && state.libDrill.group ? state.libDrill.group : null;
    const shownGroups = drillG ? groups.filter((g) => g.label === drillG.label) : groups;
    const subPlanOf = (g) => {
        const pick = OL.getResourceSubGroupBy();
        const sub = pick === 'auto' ? (mode === 'folder' ? 'subgroup' : 'none') : (pick === mode ? 'none' : pick);
        const parts = sub === 'none' ? [] : sub === 'subgroup' ? splitSubGroups(g.items) : buildResourceGroups(g.items, sub);
        return { sub, labelled: parts.filter((x) => x.label).length };
    };
    const enc = encodeURIComponent;
    const partsOf = (g) => {
        const pick = OL.getResourceSubGroupBy();
        const sub = pick === 'auto' ? (mode === 'folder' ? 'subgroup' : 'none') : (pick === mode ? 'none' : pick);
        const parts = sub === 'none' ? [] : sub === 'subgroup' ? splitSubGroups(g.items) : buildResourceGroups(g.items, sub);
        return (parts.length === 1 && !parts[0].label) ? [] : parts.map((x) => ({ ...x, label: x.label || 'No sub-group' }));
    };
    const ls = (k) => state[k] || (state[k] = {});
    // In the tree and the outline you pick a folder to see what is in it, so nothing is folded inside its parent form here
    const flat = (items) => { const t = state.libTuck; state.libTuck = false; try { return OL.collapseVersions(items); } finally { state.libTuck = t; } };
    const icn = (n, sz = 14, st = '') => `<i data-lucide="${n}" style="width:${sz}px;height:${sz}px;flex-shrink:0;${st}"></i>`;
    const selIds = (items) => esc(items.map((r) => r.id).join(','));
    const tick = (items) => `<input type="checkbox" data-res-group="${selIds(items)}" title="Select every resource here" onclick="event.stopPropagation()" onchange="OL.toggleResourceGroupSelect(this.getAttribute('data-res-group'), this.checked)" style="margin:0;flex-shrink:0;">`;
    let treeHtml = '', outlineHtml = '';
    if (treeMode || outlineMode) {
        const plan = groups.map((g) => ({ g, parts: partsOf(g) }));
        if (treeMode) {
            const sel = state.libNode || { g: '', s: '' };
            const found = plan.find((x) => x.g.label === sel.g);
            const cur = found ? { g: sel.g, s: found.parts.some((q) => q.label === sel.s) ? sel.s : '' } : { g: '', s: '' };
            const open = ls('libTreeOpen');
            const row = (label, n, depth, on, click, lead, extra = '') => `<div onclick="${click}" class="is-clickable" style="display:flex;align-items:center;gap:6px;padding:6px 8px 6px ${8 + depth * 16}px;border-radius:8px;font-size:12px;${on ? 'background:rgba(var(--accent-rgb),0.12);color:var(--accent);font-weight:600;' : ''}">${lead}<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(label)}</span><span class="tiny muted" style="font-weight:400;">${n}</span>${extra}</div>`;
            const rows = [row('All resources', standardItems.length, 0, !cur.g, "OL.treeSelect('','')", icn('layers', 13))];
            plan.forEach(({ g, parts }) => {
                const isOpen = parts.length && (open[g.label] !== undefined ? open[g.label] : cur.g === g.label);
                const lead = parts.length ? `<span onclick="event.stopPropagation();OL.treeToggle('${enc(g.label)}')" style="display:inline-flex;">${icn(isOpen ? 'chevron-down' : 'chevron-right', 12)}</span>` : '<span style="width:12px;display:inline-block;"></span>';
                rows.push(row(g.label, g.items.length, 0, cur.g === g.label && !cur.s, `OL.treeSelect('${enc(g.label)}','')`, lead + icn(g.icon || 'folder', 13)));
                if (isOpen) parts.forEach((q) => rows.push(row(q.label, q.items.length, 1, cur.g === g.label && cur.s === q.label, `OL.treeSelect('${enc(g.label)}','${enc(q.label)}')`, '<span style="width:12px;display:inline-block;"></span>' + icn('folder', 13))));
            });
            const node = found ? (cur.s ? found.parts.find((q) => q.label === cur.s) : found.g) : null;
            const items = node ? node.items : standardItems;
            const crumb = ['All resources', cur.g, cur.s].filter(Boolean);
            const list = flat(items);
            treeHtml = `<div style="display:flex;gap:16px;align-items:flex-start;margin-bottom:24px;">
                <div style="width:270px;flex-shrink:0;position:sticky;top:90px;max-height:calc(100vh - 120px);overflow:auto;border:1px solid var(--line);border-radius:14px;padding:8px;display:flex;flex-direction:column;gap:2px;background:var(--panel-soft);">${rows.join('')}</div>
                <div style="flex:1;min-width:0;">
                    <div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">${tick(items)}<span class="tiny muted">${crumb.map((c, i) => i === crumb.length - 1 ? `<b style="color:var(--text);">${esc(c)}</b>` : esc(c)).join(' / ')} &middot; ${items.length} resource${items.length === 1 ? '' : 's'}</span></div>
                    ${list.length ? `<div style="display:flex;flex-direction:column;gap:2px;">${list.map(({ res, members }) => OL._renderResourceListRow(res, members)).join('')}</div>` : '<div class="muted tiny" style="padding:20px;">Nothing here.</div>'}
                </div></div>`;
        } else {
            const open = ls('libOutlineOpen');
            const dots = (max, val, call, tip, label) => `<span class="ol-dots" data-val="${val}" onclick="event.stopPropagation()" onmouseleave="OL.dotsPaint(this, this.dataset.val)" title="${esc(tip)}" role="group" aria-label="${esc(label)}" style="display:inline-flex;align-items:center;">${Array.from({ length: max }, (_, i) => `<span role="button" tabindex="0" aria-label="${esc(label)} ${i + 1}" onmouseenter="OL.dotsPaint(this.parentNode, ${i + 1})" onclick="${call(i + 1)}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();${call(i + 1)}}" style="width:16px;height:22px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;"><span style="width:7px;height:7px;border-radius:50%;pointer-events:none;border:1px solid var(--text-muted);background:${i < val ? 'var(--text-muted)' : 'transparent'};opacity:${i < val ? .7 : .45};"></span></span>`).join('')}</span>`;
            const mini = (key, max, val, subs) => dots(max, val, (n) => `OL.outlineRowLevel('${enc(key)}', ${n}, '${esc(subs.join('§§')).replace(/'/g, '&#39;')}')`, max === 3 ? '1 closed, 2 open, 3 open with everything below' : '1 closed, 2 open', `Expand ${key}`);
            const orow = (key, label, n, depth, lead, items, bold, slider = '') => `<div onclick="OL.outlineToggle('${enc(key)}')" class="is-clickable" style="display:flex;align-items:center;gap:8px;padding:9px 12px 9px ${12 + depth * 24}px;border-bottom:1px solid var(--line);font-size:12px;${bold ? 'font-weight:600;' : ''}">${icn(open[key] ? 'chevron-down' : 'chevron-right', 12)}${tick(items)}${lead}<span style="flex:1;min-width:0;">${esc(label)}</span>${slider}<span class="tiny muted" style="font-weight:400;min-width:28px;text-align:right;">${n}</span></div>`;
            const allKeys = { groups: [], subs: [] };
            plan.forEach(({ g, parts }) => { allKeys.groups.push(`g|${g.label}`); parts.forEach((q) => allKeys.subs.push(`s|${g.label}|${q.label}`)); });
            state.libOutlineKeys = allKeys;
            // the top control always reflects what is actually open: 1 none, 2 every group, 3 every group and sub-group, none lit if it is mixed
            const anyOpen = allKeys.groups.some((k) => open[k]), allG = allKeys.groups.length && allKeys.groups.every((k) => open[k]);
            const gLevel = !anyOpen ? 1 : (allG ? (allKeys.subs.every((k) => open[k]) ? 3 : (allKeys.subs.some((k) => open[k]) ? 0 : 2)) : 0);
            const resRows = (items, depth) => `<div style="padding-left:${depth * 24}px;display:flex;flex-direction:column;gap:2px;padding-top:4px;padding-bottom:6px;">${flat(items).map(({ res, members }) => OL._renderResourceListRow(res, members)).join('')}</div>`;
            outlineHtml = `<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;"><span class="tiny muted">Expand all</span>${dots(3, gLevel, (n) => `OL.outlineLevel(${n})`, '1 all closed, 2 groups open, 3 groups and sub-groups open', 'Expand every level')}<span class="tiny muted">${['Mixed', 'All closed', 'Groups open', 'Groups and sub-groups open'][gLevel]}</span></div>
            <div style="border:1px solid var(--line);border-radius:14px;overflow:hidden;margin-bottom:24px;background:var(--panel-soft);">${plan.map(({ g, parts }) => {
                const gk = `g|${g.label}`;
                const subKeys = parts.map((q) => `s|${g.label}|${q.label}`);
                const lv = ls('libOutlineLvl');
                const gv = !open[gk] ? 1 : Math.max(2, lv[gk] || 2);
                let out = orow(gk, g.label, g.items.length, 0, icn(g.icon || 'folder', 14, 'color:var(--text-muted);'), g.items, false, mini(g.label, 3, gv, subKeys));
                if (open[gk]) {
                    if (!parts.length) out += resRows(g.items, 1);
                    else parts.forEach((q) => {
                        const qk = `s|${g.label}|${q.label}`;
                        out += orow(qk, q.label, q.items.length, 1, icn('folder', 13, 'color:var(--text-muted);'), q.items, false, mini(q.label, 2, open[qk] ? 2 : 1, ['@' + qk]));
                        if (open[qk]) out += resRows(q.items, 2);
                    });
                }
                return out;
            }).join('')}</div>`;
        }
    }
    const groupCardsHtml = `<div class="cards-grid compact" style="margin-bottom:6px;">${groups.map((g) => `
        <div class="card is-clickable" onclick="OL.drillGroup('${encodeURIComponent(mode)}', '${encodeURIComponent(g.label)}', '${encodeURIComponent(g.typeKey || '')}', ${subPlanOf(g).labelled ? 1 : 0})" title="Open this group" style="padding:12px; display:flex; flex-direction:column; gap:10px;">
            <div style="display:flex; align-items:center; gap:8px;"><input type="checkbox" data-res-group="${esc(g.items.map(r => r.id).join(','))}" title="Select every resource in this group" onclick="event.stopPropagation()" onchange="OL.toggleResourceGroupSelect(this.getAttribute('data-res-group'), this.checked)" style="margin:0; flex-shrink:0;"></div>
            <div style="font-weight:600; font-size:11px; line-height:1.35; word-break:break-word;">${esc(g.label)}</div>
            <div style="margin-top:auto; padding-top:8px; border-top:1px solid var(--line); display:flex; align-items:center; gap:8px; font-size:11px; color:var(--text-muted);">
                <span style="width:20px;height:20px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;background:color-mix(in srgb, var(--text-muted) 14%, transparent);"><i data-lucide="${g.icon || 'folder'}" style="width:11px;height:11px;"></i></span>
                <span>${g.items.length} resource${g.items.length === 1 ? '' : 's'}${subPlanOf(g).labelled ? `, ${subPlanOf(g).labelled} sub-group${subPlanOf(g).labelled === 1 ? '' : 's'}` : ''}</span>
                <i data-lucide="chevron-right" style="width:12px;height:12px;margin-left:auto;"></i>
            </div>
        </div>`).join('')}</div>`;

    // Count tiles: one per section (follows the current grouping and filters); a click opens that section and scrolls to it.
    // The References section wears the icon the master list gives the Reference type (gem only if the master has none)
    const refIcon = ((state.master.resourceTypes || []).find(t => String(t.type).toLowerCase() === 'reference') || {}).lucideIcon || 'gem';
    const tileList = [
        ...(references.length ? [{ id: 'res-grp-refs', label: 'References', icon: refIcon, n: references.length }] : []),
        ...groups.map((g, i) => ({ id: `res-grp-${i}`, label: g.label, icon: g.icon, n: g.items.length }))
    ];
    const tilesHtml = tileList.length > 1 ? `
        <div style="display:flex; flex-wrap:wrap; gap:10px; margin-bottom:14px;">
            ${tileList.map(t => `<button type="button" onclick="OL.jumpToResourceGroup('${t.id}')" title="Jump to ${esc(t.label)}"
                style="width:128px; height:62px; padding:9px 10px 8px; border-radius:12px; cursor:pointer; text-align:left; display:flex; flex-direction:column; justify-content:space-between; background:var(--panel); color:inherit; border:1px solid var(--line);">
                <span style="display:flex; align-items:center; gap:7px;"><i data-lucide="${t.icon || 'folder'}" style="width:15px;height:15px;color:var(--accent);flex:none;"></i><span style="font-size:17px; font-weight:700; line-height:1;">${t.n}</span><i data-lucide="arrow-down" style="width:12px;height:12px;opacity:.5;margin-left:auto;flex:none;"></i></span>
                <span style="font-size:11px; line-height:1.2; opacity:.8; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(t.label)}</span>
            </button>`).join('')}
        </div>` : '';

    // the tiles live in the pinned bar (built once with the page), so they are filled in here as the list changes
    const tilesEl = document.getElementById('lib-tiles');
    if (tilesEl) tilesEl.innerHTML = (treeMode || outlineMode) ? '' : tilesHtml;   // the tree and the outline already show the counts

    container.innerHTML = `
        <div class="resource-sections-wrapper">
            ${references.length ? `
            <div id="res-grp-refs" class="resource-group" style="margin-bottom: 30px; scroll-margin-top: 90px;">
                <div style="border-bottom: 2px solid var(--accent); padding: 8px; background: rgba(var(--accent-rgb), 0.05); margin-bottom:12px; display:flex; align-items:center; gap:8px;">
                    <i data-lucide="${esc(refIcon)}" style="width:16px; height:16px; color: var(--accent);"></i>
                    <h3 style="margin:0; font-size:12px; color: var(--accent); letter-spacing:0.05em;">REFERENCES</h3>
                </div>
                ${listMode ? `
                    <div style="display:flex;flex-direction:column;gap:2px;">
                        ${references.map(res => OL._renderResourceListRow(res)).join('')}
                    </div>
                ` : `
                    <div class="cards-grid compact">${references.map(r => renderResourceCard(r, { compact: true, selectable: true })).join('')}</div>
                `}
            </div>` : ''}

            ${state.libDrill && state.libDrill.group ? `
            <div style="display:flex; align-items:center; gap:10px; margin-bottom:12px;">
                <button class="btn tiny soft" onclick="OL.closeFolderDrill()" style="display:inline-flex;align-items:center;gap:4px;"><i data-lucide="arrow-left" style="width:12px;height:12px;"></i> ${summaryMode ? 'All folders' : (state.libDrill.hasSubs ? 'Back to sub-groups' : 'All folders')}</button>
                <span class="tiny muted">${esc(state.libDrill.path || '')}</span>
            </div>` : ''}

            ${treeHtml}${outlineHtml}
            ${shownGroups.length > 1 && !(treeMode || outlineMode) ? `
            <div style="display:flex; justify-content:flex-end; gap:6px; margin-bottom:8px;">
                <button class="btn tiny soft" onclick="OL.setAllResourceGroups(true)">Expand all</button>
                <button class="btn tiny soft" onclick="OL.setAllResourceGroups(false)">Collapse all</button>
            </div>` : ''}

            ${(treeMode || outlineMode) ? '' : shownGroups.map((g, gi) => {
                const gKey = `${mode}|${g.label}`;
                const saved = readGroupOpen()[gKey];
                const isOpen = (summaryMode || state.libDrill) ? true : (typeof saved === 'boolean' ? saved : startOpen);
                return `
                <details id="res-grp-${gi}" class="resource-group res-group" data-group-key="${esc(gKey)}" ${isOpen ? 'open' : ''} style="margin-bottom: 24px; scroll-margin-top: 90px;">
                    <summary onclick="OL.rememberResourceGroup(this)" style="display:flex; justify-content:space-between; align-items:center; border-bottom: 1px solid var(--accent); padding-bottom: 8px; margin-bottom:15px; cursor:pointer; list-style:none;">
                        <div style="display:flex; align-items:center; gap:10px;">
                            <input type="checkbox" data-res-group="${esc(g.items.map(r => r.id).join(','))}" title="Select every resource in this group"
                                   onclick="event.stopPropagation()" onchange="OL.toggleResourceGroupSelect(this.getAttribute('data-res-group'), this.checked)">
                            <i data-lucide="${g.icon}" style="width:18px; height:18px; color: var(--accent);"></i>
                            <h3 style="margin:0; font-size: 13px; text-transform: uppercase; color: var(--accent); letter-spacing: 0.1em;">${esc(g.label)}</h3>
                            <span class="pill tiny soft">${g.items.length}</span>
                        </div>
                        ${mode === 'type' && g.typeKey ? `<button class="btn tiny soft" onclick="event.preventDefault(); event.stopPropagation(); OL.promptBulkReclassify('${esc(g.typeKey)}')">Bulk Move</button>` : ''}
                    </summary>
                    ${(() => {
                        const pick = OL.getResourceSubGroupBy();
                        const sub = pick === 'auto' ? (mode === 'folder' ? 'subgroup' : 'none') : (pick === mode ? 'none' : pick);
                        const parts = sub === 'none' ? [{ label: '', items: g.items }]
                            : sub === 'subgroup' ? splitSubGroups(g.items)
                            : buildResourceGroups(g.items, sub);
                        const cards = (list) => summaryMode ? '' : listMode ? `
                            <div style="display:flex;flex-direction:column;gap:2px;">
                                ${OL.collapseVersions(list).map(({ res, members }) => OL._renderResourceListRow(res, members)).join('')}
                            </div>` : `
                            <div class="cards-grid">
                                ${OL.collapseVersions(list).map(({ res, members }) => renderResourceCard(res, { selectable: true, members })).join('')}
                            </div>`;
                        // Folders only: each sub-group is a small card with its count; a group with no sub-groups is one card itself.
                        // A card drills down: it opens that group's resources as cards, with a way back to the folders.
                        if (summaryMode) {
                            const labelled = parts.filter((x) => x.label);
                            const tiles = labelled.length ? labelled.map((sg) => ({ label: sg.label, items: sg.items, icon: sg.icon, sub: sg.label })) : [{ label: g.label, items: g.items, icon: g.icon, sub: '' }];
                            const drill = (t) => `OL.openFolderTile('${encodeURIComponent(mode)}', '${encodeURIComponent(g.label)}', '${encodeURIComponent(g.typeKey || '')}', '${encodeURIComponent(t.sub)}', '${encodeURIComponent(sub)}')`;
                            return `<div class="cards-grid compact" style="margin-bottom:6px;">${tiles.map((t) => `
                                <div class="card is-clickable" onclick="${drill(t)}" title="Open these resources" style="padding:12px; display:flex; flex-direction:column; gap:10px;">
                                    <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                                        <input type="checkbox" data-res-group="${esc(t.items.map(r => r.id).join(','))}" title="Select every resource in this group" onclick="event.stopPropagation()" onchange="OL.toggleResourceGroupSelect(this.getAttribute('data-res-group'), this.checked)" style="margin:0; flex-shrink:0;">
                                    </div>
                                    <div style="font-weight:600; font-size:11px; line-height:1.35; word-break:break-word;">${esc(t.label)}</div>
                                    <div style="margin-top:auto; padding-top:8px; border-top:1px solid var(--line); display:flex; align-items:center; gap:8px; font-size:11px; color:var(--text-muted);">
                                        <span style="width:20px;height:20px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;color:var(--text-muted);background:color-mix(in srgb, var(--text-muted) 14%, transparent);"><i data-lucide="${t.icon || 'folder'}" style="width:11px;height:11px;"></i></span>
                                        <span>${t.items.length} resource${t.items.length === 1 ? '' : 's'}</span>
                                        <i data-lucide="chevron-right" style="width:12px;height:12px;margin-left:auto;"></i>
                                    </div>
                                </div>`).join('')}</div>`;
                        }
                        // a lone unlabelled part (nothing to split by) is drawn as before
                        if (parts.length === 1 && !parts[0].label) return cards(parts[0].items);
                        if (sub === 'subgroup') return parts.map(sg => `
                            ${sg.label ? `<div class="tiny bold uppercase muted" style="margin:10px 0 6px 2px; display:flex; align-items:center; gap:6px;"><i data-lucide="corner-down-right" style="width:12px;height:12px;"></i>${esc(sg.label)} <span class="pill tiny soft">${sg.items.length}</span></div>` : ''}
                            ${cards(sg.items)}`).join('');
                        // a second level of grouping: each part is its own collapsible section inside the group
                        return parts.map(sg => {
                            const sKey = `${mode}|${g.label}|${sub}|${sg.label}`;
                            const savedSub = readGroupOpen()[sKey];
                            return `
                            <details class="res-group" data-group-key="${esc(sKey)}" ${(summaryMode || state.libDrill) ? 'open' : typeof savedSub === 'boolean' ? (savedSub ? 'open' : '') : 'open'} style="margin:0 0 14px 14px;">
                                <summary onclick="OL.rememberResourceGroup(this)" style="display:flex; align-items:center; gap:8px; padding:4px 0 6px; margin-bottom:8px; border-bottom:1px solid var(--line); cursor:pointer; list-style:none;">
                                    <input type="checkbox" data-res-group="${esc(sg.items.map(r => r.id).join(','))}" title="Select every resource in this section"
                                           onclick="event.stopPropagation()" onchange="OL.toggleResourceGroupSelect(this.getAttribute('data-res-group'), this.checked)">
                                    <i data-lucide="${sg.icon || 'corner-down-right'}" style="width:14px;height:14px;color:var(--text-muted);"></i>
                                    <span style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:var(--text-muted);">${esc(sg.label)}</span>
                                    <span class="pill tiny soft">${sg.items.length}</span>
                                </summary>
                                ${cards(sg.items)}
                            </details>`;
                        }).join('');
                    })()}
                </details>
            `; }).join('')}
        </div>
    `;

    if (window.lucide) window.lucide.createIcons();
    OL.refreshBulkResourceBar();
};

// Folder tree layout: pick what the results show, and open or close a folder in the tree.
OL.treeSelect = function(gE, sE) { state.libNode = { g: decodeURIComponent(gE), s: decodeURIComponent(sE) }; syncResourceLibraryFilters(); };
OL.treeToggle = function(gE) {
    const g = decodeURIComponent(gE), open = state.libTreeOpen || (state.libTreeOpen = {});
    const cur = state.libNode && state.libNode.g === g;
    open[g] = open[g] === undefined ? !cur : !open[g];
    syncResourceLibraryFilters();
};
// Outline layout: open or close a row in place.
OL.outlineToggle = function(kE) { const o = state.libOutlineOpen || (state.libOutlineOpen = {}), k = decodeURIComponent(kE); o[k] = !o[k]; syncResourceLibraryFilters(); };
// Outline sliders: the top one sets every row (1 closed, 2 groups open, 3 groups and sub-groups open); a row's own slider
// sets what is below it (group: 1 closed, 2 open with sub-groups closed, 3 everything below open; sub-group: 1 closed, 2 open).
// Dot steppers: hovering dot N fills every dot up to it, clicking sets that level.
OL.dotsPaint = function(box, n) {
    n = Number(n); [...box.children].forEach((w, i) => { const d = w.firstElementChild; d.style.background = i < n ? 'var(--text-muted)' : 'transparent'; d.style.opacity = i < n ? '.7' : '.45'; });
};
OL.outlineLevel = function(v) {
    v = Number(v); state.libOutlineAll = v;
    const k = state.libOutlineKeys || { groups: [], subs: [] }, o = state.libOutlineOpen || (state.libOutlineOpen = {}), lv = state.libOutlineLvl || (state.libOutlineLvl = {});
    k.groups.forEach((x) => { o[x] = v >= 2; lv[x] = v; }); k.subs.forEach((x) => { o[x] = v >= 3; });
    syncResourceLibraryFilters();
};
// A row's slider only controls that row and what is below it; it never moves any other row's slider.
OL.outlineRowLevel = function(keyE, v, subsStr) {
    v = Number(v); const key = decodeURIComponent(keyE), o = state.libOutlineOpen || (state.libOutlineOpen = {}), lv = state.libOutlineLvl || (state.libOutlineLvl = {});
    const subs = String(subsStr || '').split('§§').filter(Boolean);
    if (subs[0] && subs[0].startsWith('@')) o[subs[0].slice(1)] = v >= 2;
    else { o[`g|${key}`] = v >= 2; lv[`g|${key}`] = v; if (v >= 3) subs.forEach((x) => { o[x] = true; }); }
    syncResourceLibraryFilters();
};
// (older) Folders-only layout, level 1: a card per group (folder, type...). Opening one shows that group's sub-group cards, or its
// resources straight away if it has no sub-groups.
OL.drillGroup = function(modeE, groupE, typeKeyE, hasSubs) {
    const d = decodeURIComponent;
    state.libDrill = { group: { mode: d(modeE), label: d(groupE), typeKey: d(typeKeyE) }, sub: '', hasSubs: !!hasSubs, path: d(groupE) };
    if (!hasSubs) { OL.setViewMode('resources', 'cards'); const lay = document.getElementById('lib-layout'); if (lay) lay.value = 'cards'; }
    syncResourceLibraryFilters();
};
// Level 2: a sub-group card opens that sub-group's resources (as cards).
OL.openFolderTile = function(modeE, groupE, typeKeyE, subE, subModeE) {
    const d = decodeURIComponent, mode = d(modeE), group = d(groupE), subLabel = d(subE), subMode = d(subModeE);
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    const had = state.libDrill && state.libDrill.group ? state.libDrill : null;
    state.libDrill = { group: had ? had.group : { mode, label: group, typeKey: d(typeKeyE) }, sub: subLabel, hasSubs: !!subLabel, path: [group, subLabel].filter(Boolean).join(' / ') };
    if (subLabel && subMode === 'subgroup') set('lib-filter-folder', mode === 'folder' ? `${group}||${subLabel}` : `||${subLabel}`);
    OL.setViewMode('resources', 'cards');
    const lay = document.getElementById('lib-layout'); if (lay) lay.value = 'cards';
    syncResourceLibraryFilters();   // repaints the results only, so the filters just set are kept
};
// One step back: resources -> that group's sub-group cards -> every group.
OL.closeFolderDrill = function() {
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.selectedIndex = v; };
    set('lib-filter-folder', 0);
    const dr = state.libDrill;
    const lay = document.getElementById('lib-layout');
    if (dr && dr.group && dr.hasSubs && OL.getViewMode('resources') !== 'summary') { state.libDrill = { ...dr, sub: '', path: dr.group.label }; }
    else state.libDrill = null;
    OL.setViewMode('resources', 'summary');
    if (lay) lay.value = 'summary';
    syncResourceLibraryFilters();
};

export function _renderResourceListRow(res, members) {
    const scopeData = OL.getScopingDataForResource(res.id);
    const statusColors = {'Do Now':'#38bdf8','Done':'#22c55e','Do Later':'#fbbf24',"Don't Do":'#ef4444'};
    const statusColor = scopeData ? (statusColors[scopeData.status]||'var(--accent)') : 'transparent';
    const isArchived = res.isArchived || res.archived || false;
    const info = OL.resourceInfo(res);
    const sub = [res.appName, res.type && !res.appName ? res.type : '', info.steps ? `${info.steps} step${info.steps === 1 ? '' : 's'}` : '', info.usedBy ? `Used by ${info.usedBy} step${info.usedBy === 1 ? '' : 's'}` : '', info.updatedText ? (info.editor ? `${info.updatedText} by ${info.editor}` : info.updatedText) : ''].filter(Boolean).map(esc).join(' \u00b7 ');   // who last edited it sits right after the updated date

    const tagsHtml = `
                ${OL.tuckedPartsHtml(res, members)}
                ${OL.dataTagsHtml((members && members[0]) || res)}
                ${OL.resourcePillsHtml(res, members ? { ...info, flags: info.flags.filter(f => f.icon !== 'user') } : info)}
                ${isArchived ? rpill('Archived') : ''}
                ${scopeData ? `<span style="font-size:11px;padding:2px 8px;border-radius:20px;background:${statusColor}22;color:${statusColor};border:1px solid ${statusColor}44;">${esc(scopeData.status)}</span>` : ''}
`;

    return `
        <div class="res-hoverable" style="position:relative;display:flex;align-items:center;gap:12px;padding:10px 34px 10px 14px;
                    background:var(--panel-soft);border:1px solid var(--panel-border);
                    border-left:3px solid ${statusColor};
                    border-radius:10px;cursor:pointer;transition:border-color 0.2s;
                    opacity:${isArchived ? '0.5' : '1'};"
             onclick="OL.selectResourceCard('${res.id}')"
             onmouseover="this.style.borderColor='var(--accent)'"
             onmouseout="this.style.borderColor='var(--panel-border)'">
            <input type="checkbox" data-res-sel="${esc(res.id)}" ${OL.bulkResourceSelection?.[res.id] ? 'checked' : ''} style="flex-shrink:0;"
                   onclick="event.stopPropagation()" onchange="${members ? `OL.toggleResourceGroupSelect('${esc(members.map(m => m.id).join(','))}', this.checked)` : `OL.toggleResourceSelect('${esc(res.id)}', this.checked)`}" title="${members ? 'Select all versions' : 'Select for bulk update'}">
            ${OL.resourceTypeTile(res, 30)}
            <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:6px;">
                <div style="display:flex;align-items:center;gap:12px;">
            <div style="flex:1;min-width:0;">
                <div style="font-weight:600;font-size:11px;line-height:1.3;word-break:break-word;">${OL.resFavMarkHtml ? OL.resFavMarkHtml(res) : ''}${esc(res.name)}</div>
                ${sub ? `<div style="font-size:10px;color:var(--text-muted);margin-top:2px;">${sub}</div>` : ''}
                ${OL.versionChipsHtml(members)}
            </div>

            ${OL.resourceStatusDot(res)}
            ${OL.resNewTabButtonHtml ? OL.resNewTabButtonHtml(res, 14) : ''}
                </div>
                ${tagsHtml.trim() ? `<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">${tagsHtml}</div>` : ''}
            </div>
            <span class="res-hover-acts" style="position:absolute;right:6px;top:0;bottom:0;display:flex;flex-direction:column;align-items:center;justify-content:space-evenly;gap:0;">
                ${OL.resFavButtonHtml ? OL.resFavButtonHtml(res, 12) : ''}
                <button class="card-action-btn" style="position:static;background:none;border:none;cursor:pointer;padding:2px;color:var(--text-muted);"
                        title="${isArchived ? 'Unarchive' : 'Archive'}"
                        onclick="event.stopPropagation();OL.toggleArchiveResource('${res.id}')">
                    <i data-lucide="${isArchived ? 'archive-restore' : 'archive'}" style="width:12px;height:12px;"></i>
                </button>
                ${!res.isLocked ? `
                    <button class="card-delete-btn" style="position:static;"
                            onclick="event.stopPropagation();OL.universalDelete('${res.id}','resources')">
                        <i data-lucide="x" style="width:12px;height:12px;"></i>
                    </button>` : ''}
            </span>
        </div>
    `;
};

export function clearResourceFilters() {
    state.libSearch = "";
    state.libQuick = {};
    state.libQuickChosen = true;
    document.querySelectorAll('[data-quick]').forEach(b => { b.style.cssText = 'border-radius:20px;'; });
    state.libTypeFilter = "";
    state.libDrill = null;
    // Reset every filter control in the toolbar back to "All" — not just
    // search/type/app/data-tag. Previously assignee/scoped/party/logic were
    // left as-is, so "Clear" didn't actually clear the whole filter set.
    const filterIds = [
        'lib-filter-input', 'lib-filter-type', 'lib-filter-folder', 'lib-filter-app', 'lib-filter-data-tag',
        'lib-filter-assignee', 'lib-filter-scoped', 'lib-filter-party',
        'lib-filter-logic', 'lib-filter-scoping-status', 'lib-filter-updated', 'lib-filter-updated-since'
    ];
    filterIds.forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        if (el.tagName === 'SELECT') el.selectedIndex = 0;
        else el.value = "";
    });
    OL.syncResourceLibraryFilters();
};

export async function universalCreate(type, options = {}) {
    const { name: predefinedName, linkToWfId, insertIdx } = options;
    
    const name = predefinedName || prompt(`Enter ${type} Name:`);
    if (!name) return null;

    const context = OL.getCurrentContext();
    const client = getActiveClient();
    const timestamp = Date.now();
    const newId = context.isMaster ? `res-vlt-${timestamp}` : `local-prj-${timestamp}`;

    const registry = state.master.resourceTypes || [];
    const typeInfo = registry.find(t => t.type === type);
    const archetype = typeInfo?.archetype || "Base";

    const newRes = {
        id: newId,
        name: name,
        type: type || "SOP",
        archetype: archetype,
        // a form starts with the same three steps as an imported one
        steps: /\b(forms?|questionnaires?)\b/i.test(String(type || '')) ? [
            { id: `step_${timestamp}_1`, name: 'Lead/Client submits form', appName: '' },
            { id: `step_${timestamp}_2`, name: 'Send confirmation email to account holder', appName: '' },
            { id: `step_${timestamp}_3`, name: 'Send confirmation email to lead/client', appName: '' },
        ] : [],
        triggers: [],
        data: {},
        description: options.description || "",
        createdDate: new Date().toISOString()
    };

    await OL.updateAndSync(() => {
        // 🛡️ Always push to the correct array directly
        if (context.isMaster) {
            if (!state.master.resources) state.master.resources = [];
            state.master.resources.push(newRes);
        } else if (client) {
            if (!client.projectData.localResources) client.projectData.localResources = [];
            client.projectData.localResources.push(newRes);
            // Keep the bridge in sync
            client.projectData.resources = client.projectData.localResources;
        }

        if (linkToWfId) {
            const wf = (context.isMaster ? state.master : client.projectData)
                .workflows?.find(w => String(w.id) === String(linkToWfId));
            if (wf) {
                if (!wf.steps) wf.steps = [];
                wf.steps.splice(insertIdx ?? wf.steps.length, 0, {
                    id: uid(),
                    resourceLinkId: newId
                });
            }
        }
    });

    if (linkToWfId) {
        OL.refreshMap();
        setTimeout(() => OL.openInspector(newId, linkToWfId), 100);
    } else {
        renderResourceManager();
        OL.openResourceModal(newId);
    }
    // Pending placeholders that look like this new resource are offered for matching (never matched automatically).
    if (!context.isMaster && client && typeof OL.offerPlaceholderMatch === 'function') setTimeout(() => OL.offerPlaceholderMatch(client.id, newId), 350);

    return newId;
};

// 📦 2. BULK RECLASSIFY
const bulkSource = () => (location.hash.includes('vault') ? state.master.resources : getActiveClient()?.projectData?.localResources) || [];

// "Bulk Move": pick the new type from the master list (no free typing, so a typo can't invent a type).
export function promptBulkReclassify(oldType) {
    const count = bulkSource().filter(r => r.type === oldType).length;
    const options = (state.master.resourceTypes || []).map(t => t.type).filter(t => t && t !== oldType);
    if (!options.length) throw new Error('There is no other resource type to move these to.');
    OL.showOverlayModal(`<div style="width:100%;">
        <div class="modal-head" style="display:flex; align-items:center; gap:12px;">
            <i data-lucide="arrow-right-left" style="width:20px; height:20px; color:var(--accent);"></i>
            <div class="modal-title-text">Move ${count} ${esc(oldType)} resource${count === 1 ? '' : 's'}</div>
        </div>
        <div class="modal-body">
            <label class="tiny muted" for="bulk-move-type">Move all "${esc(oldType)}" resources to</label>
            <select id="bulk-move-type" class="modal-input" style="width:100%; margin-top:6px;">
                ${options.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('')}
            </select>
        </div>
        <div class="modal-foot" style="display:flex; justify-content:flex-end; gap:8px; padding:12px 16px;">
            <button class="btn soft" onclick="OL.closeModal()">Cancel</button>
            <button class="btn primary" onclick="OL.confirmBulkReclassify('${esc(oldType).replace(/'/g, "\\'")}')">Move</button>
        </div>
    </div>`, { wide: true });
    if (window.lucide) window.lucide.createIcons();
}

export async function confirmBulkReclassify(oldType) {
    const newType = document.getElementById('bulk-move-type')?.value;
    if (!newType) throw new Error('Pick a type to move these resources to.');
    if (newType === oldType) throw new Error('Pick a different type than the one they are already in.');
    if (!(state.master.resourceTypes || []).some(t => t.type === newType)) throw new Error(`"${newType}" is not in the master list of types.`);
    const client = getActiveClient();
    let count = 0;
    try {
        await updateAndSync(() => {
            bulkSource().forEach(res => {
                if (res.type === oldType) {
                    res.type = newType;
                    res.typeKey = newType.toLowerCase().replace(/[^a-z0-9]+/g, "");
                    count++;
                }
            });
        }, client?.id);
    } catch (e) { alert(`Nothing was confirmed saved: ${e.message}`); throw e; }
    OL.closeModal();
    renderResourceManager();
    alert(count ? `Moved ${count} item${count === 1 ? '' : 's'} to ${newType}.` : `No "${oldType}" resources were found to move.`);
}

//================ RESOURCE TYPES ========================//

export function openResourceTypeManager() {
    const registry = state.master.resourceTypes || [];
    const masterFunctions = state.master.functions || [];
    // (the choices live in TYPE_ICON_CHOICES; the dropdown picker reads them)

    let html = `
        <div class="modal-head" style="display:flex; align-items:center; gap:12px;">
            <i data-lucide="settings" style="width:20px; height:20px; color:var(--accent);"></i>
            <div class="modal-title-text">Manage Resource Types</div>
        </div>
        <div class="modal-body">
            <p class="tiny muted" style="margin-bottom:20px;">
                Click a type\'s icon to pick a new one from the dropdown. Changes pull through to all resource cards immediately.
            </p>
            
            <div class="dp-manager-list" style="max-height:400px; overflow-y:auto;">
                ${registry.map(t => {
                    const encType = btoa(t.type);
                    const currentIcon = t.lucideIcon || 'settings';
                    return `
                    <div class="dp-manager-row type-editor-row" 
                         id="type-row-${t.typeKey}"
                         style="display:flex; align-items:center; gap:10px; padding:10px 0; border-bottom:1px solid var(--line);">
                        
                        <div id="type-icon-preview-${t.typeKey}"
                             title="Change icon"
                             style="height:32px; padding:0 8px; display:flex; align-items:center; justify-content:center; gap:4px;
                                    background:rgba(var(--accent-rgb),0.1); border:1px solid var(--accent);
                                    border-radius:6px; flex-shrink:0; cursor:pointer;"
                             onclick="OL.openTypeIconDropdown(this, '${t.typeKey}')">
                            <i data-lucide="${currentIcon}" style="width:16px; height:16px; color:var(--accent);"></i><i data-lucide="chevron-down" style="width:12px; height:12px; color:var(--accent);"></i>
                        </div>

                        <span contenteditable="true" 
                              style="flex:1; font-weight:600; outline:none; font-size:13px;"
                              onblur="OL.renameResourceTypeFlat('${encType}', this.innerText)">
                            ${esc(t.type)}
                        </span>
                        
                        <select class="modal-input tiny" style="width:140px;"
                                onchange="OL.updateResourceTypeProp('${t.typeKey}', 'matchedFunctionId', this.value)">
                            <option value="">-- No Auto-Lock --</option>
                            ${masterFunctions.map(f => `
                                <option value="${f.id}" ${t.matchedFunctionId === f.id ? 'selected' : ''}>
                                    ${esc(f.name)}
                                </option>
                            `).join('')}
                        </select>

                        <button class="card-delete-btn" style="position:static; color:var(--accent); border-color:var(--accent);" 
                                title="Custom Fields"
                                onclick="OL.openResourceTypeFieldsDetail('${esc(t.type)}')">
                            <i data-lucide="sliders-horizontal" style="width:14px; height:14px;"></i>
                        </button>

                        <button class="card-delete-btn" style="position:static;" 
                                onclick="OL.removeRegistryTypeByKey('${t.typeKey}')">
                            <i data-lucide="x" style="width:14px; height:14px;"></i>
                        </button>
                    </div>`;
                }).join('')}
            </div>

            <div style="margin-top:20px; padding-top:20px; border-top:1px solid var(--line);">
                <label class="modal-section-label">Add New Type</label>
                <div style="display:flex; gap:10px; margin-bottom:15px;">
                    <button type="button" id="new-type-icon-btn" class="btn soft" title="Pick an icon" style="height:34px; padding:0 10px; display:flex; align-items:center; gap:4px;" onclick="OL.openTypeIconDropdown(this, '__new__')"><i data-lucide="settings" style="width:16px;height:16px;color:var(--accent);"></i><i data-lucide="chevron-down" style="width:12px;height:12px;"></i></button>
                    <input type="text" id="new-type-icon" class="modal-input tiny" style="width:100px;" placeholder="Icon (e.g. zap)">
                    <input type="text" id="new-type-input" class="modal-input" style="flex:1;" placeholder="New Type Name...">
                    <button class="btn primary" onclick="OL.addNewResourceTypeFlat()">Add Type</button>
                </div>
                
            </div>
        </div>`;
    openModal(html);
    if (window.lucide) window.lucide.createIcons();
};

// ---- Which resource types a project offers under "New Resource" ----------------------------------------------------
// The master list (names + icons) is edited once, at master level. A project only stores the types it has switched OFF
// (client.projectData.resourceTypesOff, typeKeys), so a type added to the master later shows up everywhere by default.
const typeOffSet = () => new Set((getActiveClient()?.projectData?.resourceTypesOff) || []);

export function newResourceMenuHtml() {
    const off = typeOffSet();
    const shown = (state.master.resourceTypes || []).filter(t => !off.has(t.typeKey || t.type));
    return `${shown.map(t => `
        <a href="javascript:void(0)" onclick="OL.universalCreate('${t.type}')" style="display:flex; align-items:center; gap:8px;">
            <i data-lucide="${OL.getRegistryIcon(t.type)}" style="width:14px; height:14px; opacity:0.7;"></i>
            <span>New ${esc(t.type)}</span>
        </a>`).join('')}
        <div class="divider"></div>
        <a href="javascript:void(0)" onclick="OL.universalCreate('General')" style="display:flex; align-items:center; gap:8px;">
            <i data-lucide="component" style="width:14px; height:14px; opacity:0.7;"></i>
            <span>New General Resource</span>
        </a>`;
}

function refreshNewResourceMenu() {
    const menu = document.getElementById('new-res-menu');
    if (!menu) return;
    menu.innerHTML = OL.newResourceMenuHtml();
    if (window.lucide) window.lucide.createIcons();
}

export function openProjectTypePicker() {
    const client = getActiveClient();
    if (!client) throw new Error('Open a project first: the type list is saved per project.');
    const off = typeOffSet();
    const types = state.master.resourceTypes || [];
    const rows = types.map(t => {
        const key = t.typeKey || t.type;
        return `<label style="display:flex; align-items:center; gap:12px; padding:10px 4px; border-bottom:1px solid var(--line); cursor:pointer;">
            <input type="checkbox" data-type-key="${esc(key)}" ${off.has(key) ? '' : 'checked'} onchange="OL.toggleProjectResourceType('${esc(key)}', this.checked)">
            <i data-lucide="${esc(OL.getRegistryIcon(t.type))}" style="width:16px; height:16px; color:var(--accent);"></i>
            <span style="font-size:13px; font-weight:600;">${esc(t.type)}</span>
        </label>`;
    }).join('');
    const html = `<div style="width:100%;">
        <div class="modal-head" style="display:flex; align-items:center; gap:12px;">
            <i data-lucide="list-checks" style="width:20px; height:20px; color:var(--accent);"></i>
            <div class="modal-title-text">Resource types for ${esc(client.meta?.name || 'this project')}</div>
            <div style="margin-left:auto; display:flex; gap:8px;">
                <button class="btn tiny soft" onclick="OL.setAllProjectResourceTypes(true)">Select all</button>
                <button class="btn tiny soft" onclick="OL.setAllProjectResourceTypes(false)">Select none</button>
                ${state.adminMode ? `<button class="btn tiny soft" onclick="OL.closeModal(); OL.openResourceTypeManager()" title="Names and icons are edited once, for every project">Edit master list</button>` : ''}
            </div>
        </div>
        <div class="modal-body">
            <p class="tiny muted" style="margin:0 0 14px;">Checked types appear under New Resource in this project. The master list of types and icons is shared by every project; resources already created are not affected.</p>
            ${rows || '<div class="muted tiny">There are no resource types yet.</div>'}
        </div>
        <div class="modal-foot" style="display:flex; justify-content:flex-end; padding:12px 16px;"><button class="btn primary" onclick="OL.closeModal()">Done</button></div>
    </div>`;
    OL.showOverlayModal(html, { wide: true });
    if (window.lucide) window.lucide.createIcons();
}

async function saveProjectTypesOff(nextOff) {
    const client = getActiveClient();
    if (!client) throw new Error('No active project, so the type list was not saved.');
    await updateAndSync(() => {
        if (!client.projectData) client.projectData = {};
        client.projectData.resourceTypesOff = [...nextOff];
    }, client.id);
    refreshNewResourceMenu();
}

export async function toggleProjectResourceType(typeKey, on) {
    const off = typeOffSet();
    if (on) off.delete(typeKey); else off.add(typeKey);
    try { await saveProjectTypesOff(off); }
    catch (e) {
        // put the checkbox back so the screen never claims something that was not saved
        const box = document.querySelector(`input[data-type-key="${CSS.escape(typeKey)}"]`);
        if (box) box.checked = !on;
        alert(`Could not save the type list: ${e.message}`);
        throw e;
    }
}

export async function setAllProjectResourceTypes(on) {
    const keys = (state.master.resourceTypes || []).map(t => t.typeKey || t.type);
    try { await saveProjectTypesOff(on ? new Set() : new Set(keys)); }
    catch (e) { alert(`Could not save the type list: ${e.message}`); throw e; }
    document.querySelectorAll('input[data-type-key]').forEach(b => { b.checked = on; });
}

// Icon choices for resource types (lucide names). Any other lucide name can be typed in the picker.
const TYPE_ICON_CHOICES = ["zap", "file-text", "mail", "calendar", "plug-2", "book-open", "home", "message-square", "wrench", "target", "bot", "trending-up", "folder", "table-2", "pen-tool", "clipboard-list", "database", "users", "star", "flag",
    "check", "check-circle", "check-square", "badge-check", "list-checks", "clipboard-check", "file-check", "shield-check"];

export function closeTypeIconDropdown() {
    document.getElementById('type-icon-pop')?.remove();
    document.removeEventListener('mousedown', closeTypeIconDropdown._outside, true);
}

// Dropdown picker for a type's icon. typeKey '__new__' fills the Add New Type row instead of saving a type.
export function openTypeIconDropdown(anchor, typeKey) {
    const reopen = document.getElementById('type-icon-pop')?.getAttribute('data-for') === typeKey;
    closeTypeIconDropdown();
    if (reopen) return;
    const r = anchor.getBoundingClientRect();
    const pop = document.createElement('div');
    pop.id = 'type-icon-pop';
    pop.setAttribute('data-for', typeKey);
    const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
    const placeBelow = below >= 220 || below >= above;
    const maxH = Math.max(160, Math.min(380, placeBelow ? below : above));
    pop.style.cssText = `position:fixed; z-index:100000; left:${Math.max(8, Math.min(r.left, window.innerWidth - 308))}px; ${placeBelow ? `top:${r.bottom + 4}px` : `bottom:${window.innerHeight - r.top + 4}px`}; width:300px; max-height:${maxH}px; overflow-y:auto; padding:10px; background:var(--panel); border:1px solid var(--accent); border-radius:10px; box-shadow:0 12px 32px rgba(0,0,0,.5);`;
    pop.innerHTML = `
        <div style="display:flex; flex-wrap:wrap; gap:6px;">
            ${TYPE_ICON_CHOICES.map(icon => `<button type="button" title="${icon}" onclick="OL.pickTypeIcon('${typeKey}','${icon}')"
                style="cursor:pointer; padding:8px; background:var(--bg-card); border:1px solid var(--line); border-radius:6px; display:flex; align-items:center; justify-content:center; color:inherit;"
                onmouseover="this.style.borderColor='var(--accent)'" onmouseout="this.style.borderColor='var(--line)'"><i data-lucide="${icon}" style="width:14px;height:14px;"></i></button>`).join('')}
        </div>
        <div style="display:flex; gap:6px; margin-top:10px; padding-top:10px; border-top:1px solid var(--line);">
            <input type="text" id="type-icon-pop-input" class="modal-input tiny" style="flex:1;" placeholder="Other icon name (e.g. rocket)"
                   onkeydown="if(event.key==='Enter'){event.preventDefault();OL.pickTypeIcon('${typeKey}', this.value);}">
            <button type="button" class="btn tiny primary" onclick="OL.pickTypeIcon('${typeKey}', document.getElementById('type-icon-pop-input').value)">Use</button>
        </div>`;
    document.body.appendChild(pop);
    if (window.lucide) window.lucide.createIcons();
    closeTypeIconDropdown._outside = (e) => { if (!pop.contains(e.target) && !anchor.contains(e.target)) closeTypeIconDropdown(); };
    document.addEventListener('mousedown', closeTypeIconDropdown._outside, true);
}

export function pickTypeIcon(typeKey, icon) {
    const name = String(icon || '').trim().toLowerCase();
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name)) throw new Error(`"${icon}" is not a valid icon name (use lucide names like "check-circle").`);
    if (typeKey === '__new__') {
        const input = document.getElementById('new-type-icon');
        if (!input) throw new Error('The Add New Type row is not on screen.');
        input.value = name;
        const btn = document.getElementById('new-type-icon-btn');
        if (btn) { btn.innerHTML = `<i data-lucide="${name}" style="width:16px;height:16px;color:var(--accent);"></i><i data-lucide="chevron-down" style="width:12px;height:12px;"></i>`; if (window.lucide) window.lucide.createIcons(); }
    } else {
        OL.updateResourceTypeProp(typeKey, 'lucideIcon', name);
    }
    closeTypeIconDropdown();
}

export function _openIconPicker(typeKey) {
    // Deactivate all rows
    document.querySelectorAll('.type-editor-row').forEach(r => r.classList.remove('icon-picker-active'));
    
    // Activate this row
    const row = document.getElementById(`type-row-${typeKey}`);
    if (row) {
        row.classList.add('icon-picker-active');
        row.style.background = 'rgba(var(--accent-rgb), 0.05)';
        row.style.borderRadius = '6px';
    }
};

export function renderHierarchySelectors(res, isVault) {
    const data = OL.getCurrentProjectData();
    const stages = data.stages || [];
    
    // Find any workflows (Resources typed as 'Workflow') 
    // to populate the parent workflow dropdown
    const workflows = (data.resources || []).filter(r => 
        String(r.type).toLowerCase() === 'workflow' && r.id !== res.id
    );

    return `
        <div class="hierarchy-selectors">
            <div class="form-group">
                <label class="tiny-label">Folder ${String(res.type).toLowerCase() === 'zap' ? '(group your Zaps)' : ''}</label>
                <input type="text" class="modal-input tiny" list="res-folder-list" placeholder="e.g. Onboarding Zaps" value="${esc(res.folder || '')}"
                       onchange="OL.updateResourceMeta('${res.id}', 'folder', this.value.trim())">
                <datalist id="res-folder-list">${[...new Set((data.resources || []).map(r => String(r.folder || '').trim()).filter(Boolean))].map(f => `<option value="${esc(f)}">`).join('')}</datalist>
            </div>
            <div class="form-group">
                <label class="tiny-label">Sub-group</label>
                <input type="text" class="modal-input tiny" list="res-subgroup-list" placeholder="e.g. Lead intake" value="${esc(res.subGroup || '')}"
                       onchange="OL.updateResourceMeta('${res.id}', 'subGroup', this.value.trim())">
                <datalist id="res-subgroup-list">${[...new Set((data.resources || []).filter(r => !res.folder || r.folder === res.folder).map(r => String(r.subGroup || '').trim()).filter(Boolean))].map(f => `<option value="${esc(f)}">`).join('')}</datalist>
            </div>
            <div class="form-group">
                <label class="tiny-label">Process Stage</label>
                <select class="modal-input tiny" 
                        onchange="OL.updateResourceMeta('${res.id}', 'stageId', this.value)">
                    <option value="">-- No Stage --</option>
                    ${stages.map(s => `
                        <option value="${s.id}" ${res.stageId === s.id ? "selected" : ""}>
                            ${esc(s.name)}
                        </option>
                    `).join("")}
                </select>
            </div>

            <div class="form-group">
                <label class="tiny-label">Parent Workflow</label>
                <select class="modal-input tiny" 
                        onchange="OL.updateResourceMeta('${res.id}', 'parentId', this.value)">
                    <option value="">-- Standalone --</option>
                    ${workflows.map(w => `
                        <option value="${w.id}" ${res.parentId === w.id ? "selected" : ""}>
                            ${esc(w.name)}
                        </option>
                    `).join("")}
                </select>
            </div>
        </div>
    `;
};

export function getAllIncomingLinks(targetResId, allResources) {
    const links = [];
    const targetIdStr = String(targetResId);

    allResources.forEach(res => {
        // 1. Check Step-Level Logic (Level 3)
        if (res.steps) {
            res.steps.forEach((step, sIdx) => {
                if (step.logic && step.logic.out) {
                    step.logic.out.forEach(outbound => {
                        // Check if the targetId starts with our resource ID
                        if (outbound.targetId && String(outbound.targetId).startsWith(targetIdStr)) {
                            links.push({
                                id: res.id,
                                name: res.name,
                                type: res.type || 'Resource',
                                context: 'Logic Link',
                                rule: outbound.rule || 'Direct'
                            });
                        }
                    });
                }
            });
        }

        // 2. Check Outcome-Level Links (Level 2)
        if (res.outcomes) {
            res.outcomes.forEach(outcome => {
                const tid = outcome.targetId || outcome.toId;
                if (String(tid) === targetIdStr) {
                    links.push({
                        id: res.id,
                        name: res.name,
                        type: res.type || 'Resource',
                        context: 'Flow Outcome',
                        rule: outcome.label || 'Next Step'
                    });
                }
            });
        }

        // 3. Check Parent/Child Leash Links
        if (String(res.parentId) === targetIdStr) {
            links.push({
                id: res.id,
                name: res.name,
                type: res.type || 'Resource',
                context: 'Sub-Process',
                rule: 'Child of'
            });
        }
    });

    // Deduplicate: If multiple steps link to the same card, just show the card once
    const uniqueLinks = [];
    const seen = new Set();
    links.forEach(l => {
        if (!seen.has(l.id)) {
            uniqueLinks.push(l);
            seen.add(l.id);
        }
    });

    return uniqueLinks;
};

export function renderSopStepList(res) {
    const steps = res.steps || [];
    
    let html = `
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
            <label class="tiny muted bold uppercase" style="letter-spacing:1px; font-size:10px;">Step Sequence</label>
            <span class="tiny muted" style="font-size:9px; opacity:0.6;">Drag items to re-order steps instantly</span>
        </div>
    `;

    if (steps.length === 0) {
        return html + `<div class="empty-hint p-10" style="text-align:center; opacity:0.5; font-size:11px; padding:20px;">No steps defined. Click Add Step to build your sequence.</div>`;
    }

    html += steps.map((step, idx) => {
        const outRules = (step.logic?.out || []).filter(l => l.targetId);
        const hasLinks = step.links?.length > 0;

        const icons = [];
        if (outRules.some(l => l.type === 'loop'))      icons.push('↺');
        if (outRules.some(l => l.type === 'delay'))     icons.push('◷');
        if (outRules.some(l => l.type === 'condition') || outRules.length > 1) icons.push('◆');
        else if (outRules.length === 1 && !icons.length) icons.push('→');
        
        const logicIcon = icons.map(ic =>
            `<span class="pill tiny accent" style="font-size:8px; padding:1px 5px; background:rgba(61,217,197,0.1); color:#3dd9c5; border:1px solid rgba(61,217,197,0.2); font-weight:bold;">${ic}</span>`
        ).join('');

        return `
            <div style="margin-bottom:6px; border:1px solid var(--line); border-radius:6px; overflow:hidden;">
                <div class="v2-step-item sop-step-row"
                     draggable="true"
                     ondragstart="OL.handleStepDragStart(event, '${res.id}', ${idx})"
                     ondragover="event.preventDefault(); event.stopPropagation(); this.classList.add('drag-over')"
                     ondragleave="this.classList.remove('drag-over')"
                     ondrop="this.classList.remove('drag-over'); OL.handleStepDrop(event, '${res.id}', ${idx})"
                     style="display:flex; align-items:center; gap:10px; padding:10px 12px; user-select:none;">
                    
                    <span class="drag-handle" style="cursor:grab; opacity:0.3; font-size:14px;">⠿</span>
                    <div class="step-number-circle" style="width:20px; height:20px; font-size:10px; flex-shrink:0;
                         background:rgba(255,255,255,0.05); border:1px solid var(--line); color:var(--text-muted);
                         display:flex; align-items:center; justify-content:center; border-radius:50%; font-weight:bold;">
                        ${idx + 1}
                    </div>
                    
                    <div style="flex:1; min-width:0; cursor:pointer;"
                         onclick="event.stopPropagation(); OL.toggleInlineStepEditor('${res.id}', '${step.id}')">
                        <div class="bold" style="font-size:12px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                            ${esc(step.name || 'Untitled Step')}
                        </div>
                        <div style="display:flex; gap:4px; align-items:center; margin-top:2px; flex-wrap:wrap;">
                            ${step.appName ? `<span class="tiny accent" style="font-size:9px;">${esc(step.appName)}</span>` : ''}
                            ${logicIcon}
                            ${hasLinks ? `<span class="pill tiny soft" style="font-size:7px; padding:0 3px;">
                                <i data-lucide="link-2" style="width:8px; height:8px;"></i>
                            </span>` : ''}
                        </div>
                    </div>
                    
                    <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                        <button class="btn tiny soft" onclick="event.stopPropagation(); OL.toggleInlineStepEditor('${res.id}', '${step.id}')"
                                style="font-size:10px; padding:3px 8px; display:flex; align-items:center; gap:4px;">
                            <i data-lucide="sliders-horizontal" style="width:11px; height:11px; opacity:0.6;"></i> Configure
                        </button>
                        <button class="btn tiny soft" onclick="event.stopPropagation(); OL.duplicateStep('${res.id}','${step.id}')" style="font-size:10px; padding:3px 8px;" title="Insert a copy right below">Duplicate</button>
                        <button class="btn tiny soft" onclick="event.stopPropagation(); OL.openCopyStepsDialog('${res.id}','${step.id}')" style="font-size:10px; padding:3px 8px;" title="Copy into another resource">Copy to…</button>
                        <button onclick="event.stopPropagation(); OL.deleteStep('${res.id}','${step.id}')"
                                style="width:20px; height:20px; border:none; background:none; cursor:pointer;
                                       color:var(--text-muted); display:flex; align-items:center; justify-content:center;
                                       border-radius:4px; transition:all 0.15s;"
                                onmouseover="this.style.color='#ef4444'; this.style.background='rgba(239,68,68,0.05)';"
                                onmouseout="this.style.color='var(--text-muted)'; this.style.background='none';">
                            <i data-lucide="trash-2" style="width:12px; height:12px;"></i>
                        </button>
                    </div>
                </div>
                
                <div id="fvi-inline-step-editor-${step.id}" 
                     style="display:none; border-top:1px solid var(--line); padding:15px;"></div>
            </div>
        `;
    }).join('');

    return html;
};
export function toggleInlineStepEditor(resId, stepId) {
    const drawer = document.getElementById(`fvi-inline-step-editor-${stepId}`);
    if (!drawer) return;

    const isOpen = drawer.style.display === 'block';

    document.querySelectorAll('.inline-step-sub-drawer, [id^="fvi-inline-step-editor-"]').forEach(el => {
        if (el.id !== `fvi-inline-step-editor-${stepId}`) {
            el.style.display = 'none';
            el.innerHTML = '';
        }
    });

    if (isOpen) {
        drawer.style.display = 'none';
        drawer.innerHTML = '';
        return;
    }

    const data = OL.getCurrentProjectData();
    const res  = (data.resources || []).find(r => String(r.id) === String(resId));
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    if (!step) return;

    if (!step.logic) step.logic = { in: [], out: [] };
    if (!Array.isArray(step.logic.in)) step.logic.in = [];
    if (!Array.isArray(step.logic.out)) step.logic.out = [];
    if (!step.assignees) step.assignees = [];
    // An imported step that has an app name but no app link gets linked now (e.g. "Code by Zapier" -> "Zapier Code").
    if (!step.appId && step.appName && typeof OL.autoLinkStepApps === 'function' && OL.autoLinkStepApps(getActiveClient(), res)) persist();

    drawer.innerHTML = `
        <div style="display:flex; flex-direction:column; gap:12px;">
            <div>
                <label class="modal-section-label">Move to resource</label>
                <select class="modal-input tiny" style="width:100%;"
                        onchange="if(this.value) OL.executeStepMove('${resId}', '${stepId}', this.value); this.value='';">
                    <option value="">— Keep in ${esc(res?.name || 'current resource')} —</option>
                    <optgroup label="Same stage">
                        ${(OL.getCurrentProjectData().resources || [])
                            .filter(r => String(r.id) !== String(resId) && r.stageId === res?.stageId)
                            .sort((a,b) => a.name.localeCompare(b.name))
                            .map(r => `<option value="${r.id}">${esc(r.name)} (${(r.steps||[]).length} steps)</option>`)
                            .join('')}
                    </optgroup>
                    <optgroup label="All resources">
                        ${(OL.getCurrentProjectData().resources || [])
                            .filter(r => String(r.id) !== String(resId) && r.stageId !== res?.stageId)
                            .sort((a,b) => a.name.localeCompare(b.name))
                            .map(r => `<option value="${r.id}">${esc(r.name)} (${(r.steps||[]).length} steps)</option>`)
                            .join('')}
                    </optgroup>
                </select>
            </div>
            <div>
                <label class="modal-section-label">Primary App</label>
                ${step.appId ? `
                    <div style="display:flex; align-items:center; justify-content:space-between; padding:6px 10px;
                                background:rgba(255,255,255,0.04); border:1px solid var(--line); border-radius:6px;">
                        <span style="font-size:12px;">
                            <i data-lucide="smartphone"
                           style="width:10px; height:10px;"></i>
                        ${esc(step.appName || 'App')}</span>
                        <i data-lucide="x" class="is-clickable" style="width:12px; height:12px; opacity:0.4;"
                           onclick="event.stopPropagation(); OL.updateAppMetadataInline('${resId}', '${stepId}', null, null)"></i>
                    </div>
                ` : `
                    <div style="position:relative;">
                        <input type="text" class="modal-input tiny" style="width:100%; box-sizing:border-box; margin:0;"
                               placeholder="Search apps..."
                               onfocus="OL.filterInlineAppSearch('${resId}', '${stepId}', '')"
                               oninput="OL.filterInlineAppSearch('${resId}', '${stepId}', this.value)">
                        <div id="inline-app-results-${stepId}" class="search-results-overlay"></div>
                    </div>
                `}
            </div>
    
            <div>
                <label class="modal-section-label">Assigned To</label>
                <div style="display:flex; flex-wrap:wrap; gap:4px; margin-bottom:6px;">
                    ${step.assignees.length > 0 ? step.assignees.map((a, i) => `
                        <span class="pill tiny soft" style="display:inline-flex; align-items:center; gap:4px;">
                            ${esc(a.name)}
                            <b style="cursor:pointer; opacity:0.5;"
                               onclick="event.stopPropagation(); OL.removeInlineAssignee('${resId}', '${stepId}', ${i})">×</b>
                        </span>
                    `).join('') : ''}
                </div>
                <div style="position:relative;">
                    <input type="text" class="modal-input tiny" style="width:100%; box-sizing:border-box; margin:0;"
                           placeholder="Add assignee..."
                           onfocus="OL.filterInlineAssignmentSearch('${resId}', '${stepId}', '')"
                           oninput="OL.filterInlineAssignmentSearch('${resId}', '${stepId}', this.value)">
                    <div id="inline-assign-results-${stepId}" class="search-results-overlay"></div>
                </div>
            </div>
    
            <div>
                <label class="modal-section-label">Outbound logic</label>
                <div style="display:flex; flex-direction:column; gap:6px;">
                    ${(step.logic.out || []).map((l, i) => OL.renderLogicBlock(resId, stepId, 'out', i, l, [])).join('')}
                </div>
                <button class="btn tiny soft" style="margin-top:6px; display:inline-flex; align-items:center; gap:4px;"
                        onclick="event.stopPropagation(); OL.addInlineStepLogic('${resId}', '${stepId}', 'out')">
                    <i data-lucide="plus" style="width:11px; height:11px;"></i> Add output path
                </button>
            </div>
    
        </div>
    `;
    drawer.style.display = 'block';
    if (window.lucide) lucide.createIcons();
};

export function filterInlineAppSearch(resId, stepId, query) {
    const overlay = document.getElementById(`inline-app-results-${stepId}`);
    if (!overlay) return;
    const q = (query || '').toLowerCase().trim();
    const client = getActiveClient();
    const matches = (client?.projectData?.localApps || []).filter(a => a.name.toLowerCase().includes(q));
    overlay.innerHTML = matches.length 
        ? matches.map(app => `
            <div class="search-result-item"
                 onmousedown="event.preventDefault(); OL.updateAppMetadataInline('${resId}', '${stepId}', '${app.id}', '${esc(app.name)}')">
                ${esc(app.name)}
            </div>`).join('')
        : '<div class="p-10 tiny muted">No tools found.</div>';
    overlay.style.display = 'block';
};

export function filterInlineAssignmentSearch(resId, stepId, query) {
    const overlay = document.getElementById(`inline-assign-results-${stepId}`);
    if (!overlay) return;
    const q = (query || '').toLowerCase().trim();
    const matches = OL.getFilteredAssigneeOptions(q);
    overlay.innerHTML = matches.length
        ? matches.map(item => `
            <div class="search-result-item"
                 onmousedown="event.preventDefault(); OL.addInlineAssignee('${resId}', '${stepId}', '${item.id}', '${esc(item.name)}', '${item.type}')">
                ${item.icon} ${esc(item.name)}
            </div>`).join('')
        : '<div class="p-10 tiny muted">No matches found.</div>';
    overlay.style.display = 'block';
};

export function updateAppMetadataInline(resId, stepId, appId, appName) {
    const data = OL.getCurrentProjectData();
    const res  = (data.resources || []).find(r => String(r.id) === String(resId));
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    if (!step) return;
    step.appId   = appId;
    step.appName = appName;
    OL.persist();
    OL.toggleInlineStepEditor(resId, stepId);
    OL.toggleInlineStepEditor(resId, stepId);
};

export function addInlineAssignee(resId, stepId, assigneeId, assigneeName, type) {
    const data = OL.getCurrentProjectData();
    const res  = (data.resources || []).find(r => String(r.id) === String(resId));
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    if (!step) return;
    if (!step.assignees) step.assignees = [];
    if (!step.assignees.some(a => a.id === assigneeId)) {
        step.assignees.push({ id: assigneeId, name: assigneeName, type });
        OL.persist();
    }
    OL.toggleInlineStepEditor(resId, stepId);
    OL.toggleInlineStepEditor(resId, stepId);
};

export function removeInlineAssignee(resId, stepId, idx) {
    const data = OL.getCurrentProjectData();
    const res  = (data.resources || []).find(r => String(r.id) === String(resId));
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    if (!step?.assignees) return;
    step.assignees.splice(idx, 1);
    OL.persist();
    OL.toggleInlineStepEditor(resId, stepId);
    OL.toggleInlineStepEditor(resId, stepId);
};

export function addInlineStepLogic(resId, stepId, direction) {
    const data = OL.getCurrentProjectData();
    const res  = (data.resources || []).find(r => String(r.id) === String(resId));
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    if (!step) return;
    if (!step.logic) step.logic = { in: [], out: [] };
    if (!Array.isArray(step.logic.in)) step.logic.in = [];
    if (!Array.isArray(step.logic.out)) step.logic.out = [];
    step.logic[direction].push({ type: 'next', targetId: null, rule: '' });
    if (direction === 'out') step.noAutoNext = true;   // hand-added: don't also auto-add the default next link
    OL.persist();
    OL.toggleInlineStepEditor(resId, stepId);
    OL.toggleInlineStepEditor(resId, stepId);
};
        
export function deleteStep(resId, stepId) {
    if (!confirm('Delete this step?')) return;
    const data = OL.getCurrentProjectData();
    // Try both keys since your app uses localResources in some places
    const allRes = [...(data.resources || []), ...(data.localResources || [])];
    const res = allRes.find(r => String(r.id) === String(resId));
    if (!res) { console.error('Resource not found:', resId); return; }
    const before = res.steps?.length;
    res.steps = (res.steps || []).filter(s => String(s.id) !== String(stepId));
    console.log(`Deleted step ${stepId} from ${res.name}: ${before} → ${res.steps.length}`);
    OL.persist();
    OL.openResourceModal(resId);
};

export function addStepLogic(resId, stepId, dir) {
    const data = OL.getCurrentProjectData();
    const res  = (data.resources || []).find(r => String(r.id) === String(resId));
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    if (!step) return;
    if (!step.logic) step.logic = { in: [], out: [] };
    if (!step.logic[dir]) step.logic[dir] = [];

    // Auto-fill next sequential step as default target
    let defaultTargetId = '';
    if (dir === 'out') {
        const stepIdx = res.steps.indexOf(step);
        const nextStep = res.steps[stepIdx + 1];
        if (nextStep) defaultTargetId = `${resId}-${nextStep.id}`;
    }

    step.logic[dir].push({
        type: 'next',
        targetId: defaultTargetId,
        rule: '',
        loopLimit: '',
        delayValue: '',
        delayUnit: 'days'
    });

    OL.persist();
    OL._fvRefreshInspector(resId, stepId);
};

export function goToStepFromLibrary(resId, stepId) {
    // 1. Detect if we are currently in the Vault/Master view
    const isVaultMode = window.location.hash.includes('vault');
    
    // 2. Close the current Modal
    OL.closeModal();

    // 3. Set the Map focus in memory
    state.focusedResourceId = resId;
    sessionStorage.setItem('active_resource_id', resId);
    
    // 4. Save the return path so the "Back" button works later
    sessionStorage.setItem('map_return_path', window.location.hash.split('?')[0]);

    // 5. Navigate to the CORRECT Map based on context
    if (isVaultMode) {
        window.location.hash = '#/vault/visualizer';
    } else {
        window.location.hash = '#/visualizer';
    }

    // 6. Wait for the map to render, then snap to node and open sidebar
    setTimeout(() => {
        // Ensure the visualizer renders the correct context
        if (typeof OL.renderVisualizer === 'function') {
            OL.renderVisualizer(isVaultMode);
        }

        if (typeof OL.centerCanvasNode === 'function') {
            OL.centerCanvasNode(resId);
        }
        
        // Open the Inspector for the specific step
        OL.openInspector(resId, stepId);
    }, 150);
};

// 1. Add New Type
export function addNewResourceTypeFlat() {
    const input = document.getElementById('new-type-input');
    const iconInput = document.getElementById('new-type-icon'); // Capture the emoji input
    
    const val = (input.value || "").trim();
    const iconVal = (iconInput.value || "⚙️").trim(); // Fallback to gear (stored icon value, kept as it was)

    if (!val || val.toLowerCase() === "general") return;

    const typeKey = val.toLowerCase().replace(/[^a-z0-9]+/g, "");
    if (!state.master.resourceTypes) state.master.resourceTypes = [];
    
    // Check for duplicates
    if (state.master.resourceTypes.some(t => t.typeKey === typeKey)) {
        return alert("Type already exists.");
    }

    // 1. Add to Registry with Icon
    state.master.resourceTypes.push({ 
        type: val, 
        typeKey: typeKey,
        icon: iconVal // 🚀 Save the icon here
    });

    // 2. Create default base rate in Pricing Library
    const safeKey = typeKey + "_" + Date.now().toString().slice(-4);
    if (!state.master.rates.variables) state.master.rates.variables = {};
    state.master.rates.variables[safeKey] = {
        id: safeKey,
        label: `${val} Base Rate`,
        value: 150,
        applyTo: val,
        category: "Resource Rates"
    };

    // 3. Persist and Refresh
    OL.persist();
    OL.openResourceTypeManager(); // Keep the modal open
    OL.renderVisualizer(location.hash.includes('vault')); // Update the Sidebar icons
};

// 2. Rename Type System-Wide
export function renameResourceTypeFlat(oldNameEncoded, newName) {
    const oldName = atob(oldNameEncoded);
    const cleanNewName = (newName || "").trim();
    if (!cleanNewName || oldName === cleanNewName) return;

    const newKey = cleanNewName.toLowerCase().replace(/[^a-z0-9]+/g, "");

    // Update Registry
    state.master.resourceTypes.forEach(t => {
        if (t.type === oldName) {
            t.type = cleanNewName;
            t.typeKey = newKey;
        }
    });

    // Update all matching Variables in Rates
    if (state.master.rates?.variables) {
        Object.values(state.master.rates.variables).forEach(v => {
            if (v.applyTo === oldName) v.applyTo = cleanNewName;
        });
    }

    // Update all matching Resources (Vault + Clients)
    const allResources = [
        ...(state.master.resources || []),
        ...Object.values(state.clients).flatMap(c => c.projectData?.localResources || [])
    ];
    allResources.forEach(r => {
        if (r.type === oldName) {
            r.type = cleanNewName;
            r.typeKey = newKey;
        }
    });

    OL.persist();
    console.log(`✅ Renamed type: ${oldName} -> ${cleanNewName}`);
};

// 3. Add Icon
export function updateResourceTypeProp(typeKey, prop, value) {
    const registry = state.master.resourceTypes || [];
    const entry = registry.find(t => t.typeKey === typeKey);
    if (entry) {
        entry[prop] = value;
        OL.persist();

        // Live update the icon preview in the modal if it's open
        if (prop === 'lucideIcon') {
            const preview = document.getElementById(`type-icon-preview-${typeKey}`);
            if (preview) {
                preview.innerHTML = `<i data-lucide="${value}" style="width:16px; height:16px; color:var(--accent);"></i><i data-lucide="chevron-down" style="width:12px; height:12px; color:var(--accent);"></i>`;
                if (window.lucide) lucide.createIcons();
            }
            // Deactivate picker state
            document.querySelectorAll('.type-editor-row').forEach(r => {
                r.classList.remove('icon-picker-active');
                r.style.background = '';
                r.style.borderRadius = '';
            });
        }
    }
};

//4. Remove Type
export function removeRegistryTypeByKey(typeKey) {
  if (!confirm(`Delete "${typeKey}" type? Resources will reset to "General".`))
    return;

  if (state.master.resourceTypes) {
    state.master.resourceTypes = state.master.resourceTypes.filter(
      (r) => r.typeKey !== typeKey,
    );
  }

  const resources = window.location.hash.includes("vault")
    ? state.master.resources
    : getActiveClient()?.projectData?.localResources;
  (resources || []).forEach((r) => {
    if (
      r.typeKey === typeKey ||
      r.type?.toLowerCase().replace(/[^a-z0-9]+/g, "") === typeKey
    ) {
      r.type = "General";
      r.typeKey = "general";
    }
  });

  if (state.master.rates?.variables) {
    Object.keys(state.master.rates.variables).forEach((id) => {
      if (
        state.master.rates.variables[id].applyTo
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "") === typeKey
      )
        delete state.master.rates.variables[id];
    });
  }
  OL.persist();
  OL.openResourceTypeManager();
};

export function closeResourceTypeManager() {
    OL.closeModal(); // Closes the Type Manager modal layer
    
    // Check if a Resource Modal was open underneath
    const modalBox = document.getElementById('active-modal-box');
    if (modalBox) {
        const activeId = modalBox.dataset.activeId; // From Piece 117
        if (activeId) {
            console.log("♻️ Refreshing type list for resource:", activeId);
            OL.openResourceModal(activeId); // Refresh the modal to show new types
        }
    }
};

// ---- ONE-TIME BULK UPDATE: mark every local resource NOT referenced by
// any scoping sheet line item (on any sheet, including the maintenance
// one) as status "Done". Console-only, not wired to any button:
//   OL.bulkMarkUnscopedResourcesDone()                    // every client
//   OL.bulkMarkUnscopedResourcesDone(['c-1', 'c-2', ...])  // just these
// "On a scoping sheet" uses the exact same check the Client Requests page
// already uses for its own "unscoped" bucket (scopedResourceIds — every
// lineItem.resourceId across every sheet) — same definition of "scoped",
// just persisted onto the resource itself here instead of computed live
// for one page's display. Skips Reference/Admin/pinned resources (Naming
// Conventions, Compliance Documents, etc.) — those never show a status
// pill at all (OL.isReferenceResource), so setting one would be a no-op;
// also skips anything already status "Done".
export async function bulkMarkUnscopedResourcesDone(clientIds) {
    const results = [];
    const ids = (clientIds && clientIds.length) ? clientIds : Object.keys(state.clients || {});
    for (const clientId of ids) {
        await loadFullClient(clientId).catch(() => null);
        const client = state.clients?.[clientId];
        if (!client) { results.push({ clientId, error: 'Client not found' }); continue; }

        const marked = [];
        await updateAndSync(() => {
            const pd = client.projectData;
            if (!pd) return;
            const scopedResourceIds = new Set(
                (pd.scopingSheets || []).flatMap((s) => s?.lineItems || []).map((i) => String(i.resourceId)).filter(Boolean)
            );
            (pd.localResources || []).forEach((r) => {
                if (!r || scopedResourceIds.has(String(r.id))) return;
                if (typeof OL.isReferenceResource === 'function' && OL.isReferenceResource(r)) return;
                if (r.status === 'Built') return;
                r.status = 'Built';   // resource statuses are Pending / In Process / Built / In Review
                marked.push(r.name || r.id);
            });
        }, clientId);

        if (marked.length) results.push({ clientId, clientName: client.meta?.name, marked });
    }
    console.log('Bulk "unscoped → Done" complete —', results.length, 'client(s) had items marked:', results);
    return results;
}

//================RESOURCE CARD AND MODAL===================//

// 2. RESOURCE CARD AND MODAL

// ---- bridge: keep OL.*/window.* calls working until callers import directly ----
window.OL = window.OL || {};
Object.assign(window.OL, {
    syncResourceLibraryFilters, renderResourceGroups, _renderResourceListRow,
    clearResourceFilters, libTogglePanel, libToggleQuick, libClearFilter, universalCreate, promptBulkReclassify, confirmBulkReclassify, getResourceGroupBy, setResourceGroupBy, getResourceSubGroupBy, setResourceSubGroupBy, getResourceSort, setResourceSort, rememberResourceGroup, setAllResourceGroups, jumpToResourceGroup,
    openResourceTypeManager, _openIconPicker, renderHierarchySelectors,
    toggleInlineStepEditor, filterInlineAppSearch, filterInlineAssignmentSearch,
    updateAppMetadataInline, addInlineAssignee, removeInlineAssignee,
    addInlineStepLogic, deleteStep, goToStepFromLibrary,
    bulkMarkUnscopedResourcesDone,
    addNewResourceTypeFlat, renameResourceTypeFlat, updateResourceTypeProp, openTypeIconDropdown, closeTypeIconDropdown, pickTypeIcon, newResourceMenuHtml, openProjectTypePicker, toggleProjectResourceType, setAllProjectResourceTypes,
    removeRegistryTypeByKey, closeResourceTypeManager
});
// Called bare from sections still living in app.js (and from
// features/resources-modal.js) — bridge onto window directly.
window.renderResourceManager = renderResourceManager;
window.getAllIncomingLinks = getAllIncomingLinks;
window.renderSopStepList = renderSopStepList;
