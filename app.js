import * as OLData from './core/data.js';
import * as OLFieldSchema from './core/field-schema.js';
import * as OLAuth from './core/auth.js';
import { esc, val, num, uid } from './core/data.js';
import * as OLClientDashboard from './features/client-dashboard.js';
import * as OLOnboarding from './features/onboarding.js';
import * as OLNotifications from './features/notifications.js';
import * as OLRoles from './features/roles.js';
import * as OLApps from './features/apps.js';
import * as OLFunctions from './features/functions.js';
import * as OLTasks from './features/tasks.js';
import * as OLResourcesGrid from './features/resources-grid.js';
import * as OLResourcesModal from './features/resources-modal.js';
import * as OLFieldTypeManager from './features/field-type-manager.js';
import * as OLWorkflows from './features/flow-visualizer/workflows.js';
import * as OLTeam from './features/team.js';
import './features/offboarding.js';
import './features/how-to-favorites.js';
import './features/request-forms.js';
import './features/debrief.js';
import './features/client-home.js';
import './features/type-migrate.js';
import './features/referrals.js';
import './features/intro-results.js';
import './features/intro-questionnaire.js';
import './features/request-bulk-tasks.js';
import * as OLCredentials from './features/credentials.js';
import * as OLDataManager from './features/data-manager.js';
import * as OLScoping from './features/scoping.js';
import * as OLIntegrations from './features/integrations.js';
import * as OLHowTo from './features/how-to.js';
import * as OLAnalysis from './features/analysis.js';
import * as OLFlowCore from './features/flow-visualizer/core.js';
import * as OLFlowCallouts from './features/flow-visualizer/callouts.js';
import * as OLFlowReferences from './features/flow-visualizer/references.js';
import * as OLFlowTrace from './features/flow-visualizer/trace.js';
import * as OLFlowStepSchedule from './features/flow-visualizer/step-schedule.js';
import * as OLFlowPaths from './features/flow-visualizer/paths.js';
import * as OLFlowStepItems from './features/flow-visualizer/step-items.js';
import * as OLFlowStepCallouts from './features/flow-visualizer/step-callouts.js';
import * as OLFlowDuplicate from './features/flow-visualizer/duplicate.js';
import * as OLFlowMaps from './core/flow-maps.js';
import * as OLMilestoneTypes from './core/milestone-types.js';
import * as OLFlowStageManager from './features/flow-visualizer/stage-manager.js';
import * as OLFlowMap2 from './features/flow-map/flow-map.js';
import * as OLFlowRename from './features/flow-visualizer/rename.js';
import * as OLFlowVersions from './features/flow-visualizer/versions.js';
import * as OLFlowViews2 from './features/flow-visualizer/views2.js';
import * as OLWebhookDirectory from './features/webhook-directory.js';
import * as OLTailMerge from './features/tail-merge.js';
import * as OLGroupVersions from './features/group-versions.js';
import * as OLResourceUsedBy from './features/resource-usedby.js';
import * as OLJotformLogic from './features/jotform-logic.js';
import * as OLFormBuilder from './features/form-builder.js';
import * as OLFrameOut from './features/frameout.js';
import * as OLBusinessManager from './features/business/index.js';
import * as OLTaskBlueprints from './features/task-blueprints.js';
import * as OLTesting from './features/testing.js';
import * as OLReview from './features/review.js';
import * as OLRequestTag from './features/request-tag.js';
import * as OLSuggestionCard from './features/suggestion-card.js';
import * as OLBackwardMove from './features/backward-move.js';
import * as OLClientReview from './features/client-review.js';
import * as OLTimeBilling from './features/time-billing.js';
import * as OLDashboardModules from './features/dashboard-modules.js';
import * as OLAiFeatures from './features/ai-features.js';
import * as OLAiSearch from './features/ai-search.js';
import * as OLResourceKey from './features/resource-key.js';
import * as OLRequestTasks from './features/request-tasks.js';
import * as OLRequestResources from './features/request-resources.js';
import * as OLMaintenance from './features/maintenance.js';
import './features/intel.js';
import './features/resource-favorites.js';
import './features/resource-link.js';
import './features/content-ideas.js';
import './features/app-pricing-import.js';
import './features/resource-merge.js';
import './core/billable.js';
import './core/recurrence.js';
import './core/client-work-rules.js';
import './features/dependencies.js';
import './features/intake.js';
import './features/rollup.js';
import './core/live-refresh.js';
import './core/contact-email-backfill.js';
import './core/step-app-link.js';
import './features/resources-filter-memory.js';

window.isMatrixActive = false;

window.isMatrixActive = false;

window.addEventListener("load", async () => {
    // 1. Security Check FIRST
    const allowed = await OL.initializeSecurityContext();
    if (!allowed) return;

    // 2. Recall Client (a client login always stays on its own project)
    const savedClientId = sessionStorage.getItem('lastActiveClientId');
    if (OL.isClientLogin()) {
        state.activeClientId = state.loginClientId;
        sessionStorage.setItem('lastActiveClientId', state.loginClientId);
    } else if (savedClientId) {
        state.activeClientId = savedClientId;
    }

    // 3. Recall Visualizer depth
    state.focusedWorkflowId = sessionStorage.getItem('active_workflow_id');
    state.focusedResourceId = sessionStorage.getItem('active_resource_id');

    const currentHash = location.hash;
    const isDashboard = currentHash === "" || currentHash === "#/";
    const isVisualizer = currentHash.includes('visualizer');

    if ((state.focusedWorkflowId || state.focusedResourceId) &&
        (isDashboard || isVisualizer) &&
        !currentHash.includes('scoping')) {
        console.log("♻️ Resuming Flow Map depth");
        const isVault = currentHash.includes('vault');
        location.hash = isVault ? "#/vault/visualizer" : "#/visualizer";
    }

    if (typeof window.buildLayout === 'function') window.buildLayout();
    const mainEl = document.getElementById('mainContent');
    if (mainEl) {
        mainEl.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:center;height:60vh;flex-direction:column;gap:16px;opacity:0.4;">
                <div class="fv-spinner"></div>
                <div style="font-size:13px;letter-spacing:0.05em;">Connecting to Registry...</div>
            </div>`;
    }

    OL.sync().then(() => {
        // Only safe to look up client/task data (needed to resume a
        // timer's task) once sync() has actually populated state — this
        // runs after that finishes rather than racing it.
        if (typeof OL.restoreActiveTaskTimer === 'function') OL.restoreActiveTaskTimer();
        if (!window.IS_GUEST && typeof OL.startLiveRefresh === 'function') OL.startLiveRefresh();
    });

    // Desktop/email notification polling — only meaningful for a real
    // Sphynx Team login (state.currentUser), not guest/public token views.
    if (state.currentUser && !window.IS_GUEST && typeof OL.startNotificationPolling === 'function') {
        OL.startNotificationPolling();
    }
});

OL.goToDashboard = function(hash) {
    // A partner or client login stays anchored to its own project. "My Portfolio" is the partner project's
    // own dashboard, not "no project": clearing it left the sidebar with nothing to show (just a bare Home
    // link) and Home could not bring it back. Staff have no project of their own, so for them this clears.
    const anchorId = window.IS_GUEST === true ? (state.loginClientId || null) : null;
    state.activeClientId = anchorId;
    if (anchorId) sessionStorage.setItem('lastActiveClientId', anchorId);
    else sessionStorage.removeItem('lastActiveClientId');
    const params = new URLSearchParams(window.location.search);
    params.delete('client');
    const newSearch = params.toString();
    window.history.pushState({}, '', `${window.location.pathname}${newSearch ? '?' + newSearch : ''}${hash}`);
    if (typeof window.buildLayout === 'function') window.buildLayout();
    if (typeof window.handleRoute === 'function') window.handleRoute();
};

OL.getRegistryIcon = function(type) {
    if (!type) return "file-text"; 
    
    const registry = state.master.resourceTypes || [];
    const entry = registry.find(t => 
        String(t.type).toLowerCase() === String(type).toLowerCase()
    );

    if (entry && entry.lucideIcon) return entry.lucideIcon;

    const defaults = {
        zap: "zap",
        form: "file-text",
        email: "mail",
        event: "calendar",
        sop: "book-open",
        guide: "book-open",
        workflow: "workflow",
        process: "workflow",
        checklist: "clipboard-list",
        signature: "pen-tool",
        spreadsheet: "table",
        folder: "folder",
        other: "settings"
    };
    
    return defaults[type.toLowerCase()] || "file-text";
};

OL.toggleSidebar = function() {
    const sidebar = document.querySelector('.sidebar');
    const innerContent = document.querySelector('.sidebar-inner-content');
    const toggleIcon = document.querySelector('.toggle-icon');
    if (!sidebar) return;

    const isCollapsed = sidebar.classList.toggle('collapsed');
    if (innerContent) innerContent.style.display = isCollapsed ? 'none' : 'flex';
    if (toggleIcon) toggleIcon.innerText = isCollapsed ? '▶' : '◀';
    localStorage.setItem('sidebarCollapsed', isCollapsed);

    // 🚀 Sync the grid — check if inspector is currently open
    const panel = document.getElementById('v2-inspector-panel') 
               || document.getElementById('inspector-panel');
    const inspectorOpen = panel && panel.classList.contains('open');
    const layout = document.querySelector('.three-pane-layout');

    if (layout) {
        const leftCol = isCollapsed ? '65px' : '240px';
        const rightCol = inspectorOpen ? '380px' : '0px';
        layout.style.gridTemplateColumns = `${leftCol} 1fr ${rightCol}`;
    }

    window.dispatchEvent(new Event('resize'));
};

// Run this on page load to restore state
window.addEventListener('load', () => {
    const sidebar = document.querySelector('.sidebar');
    if (sidebar && localStorage.getItem('sidebarCollapsed') === 'true') {
        sidebar.classList.add('collapsed');
    }
});

// Recalculate visualizer layout when sidebar collapses/expands
window.addEventListener('resize', () => {
  if (!window.location.hash.includes('visualizer')) return;

  const body = document.getElementById('fv-body');
  if (!body) return;

  // Force flex to recalculate available width
  body.style.display = 'none';
  body.offsetHeight; // trigger reflow
  body.style.display = 'flex';

  // Re-sync rail heights since available width may have changed
  if (typeof OL._fvSyncRailHeights === 'function') {
    OL._fvSyncRailHeights();
  }
});


// ================= UTILITY CONTROLS ================= //

// 🌓 Theme switcher: dark -> light -> accessible (high contrast) -> dark
OL.THEMES = ['dark', 'light', 'accessible'];
OL.applyTheme = function(theme) {
    if (!OL.THEMES.includes(theme)) theme = 'dark';
    document.body.classList.toggle('light-mode', theme === 'light');
    document.body.classList.toggle('theme-accessible', theme === 'accessible');
    // accessible is built on the dark variables, so the root attribute says "dark" for any code that only knows dark/light
    document.documentElement.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
    document.documentElement.setAttribute('data-ol-theme', theme);
};
OL.getTheme = function() {
    const t = localStorage.getItem('theme') || 'dark';
    return OL.THEMES.includes(t) ? t : 'dark';
};
OL.setTheme = function(theme) {
    if (!OL.THEMES.includes(theme)) throw new Error(`Unknown theme: ${theme}`);
    OL.applyTheme(theme);
    localStorage.setItem('theme', theme);
    if (typeof window.buildLayout === 'function') window.buildLayout();
};
OL.toggleTheme = function() {
    const next = OL.THEMES[(OL.THEMES.indexOf(OL.getTheme()) + 1) % OL.THEMES.length];
    OL.setTheme(next);
};

// Auto-initialize theme on boot
OL.applyTheme(OL.getTheme());

// 📥 Export JSON Backup
OL.exportDatabaseBackup = function() {
    if (!state) return alert("System state unavailable for export.");
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(state, null, 2));
    const dlAnchor = document.createElement('a');
    dlAnchor.setAttribute("href", dataStr);
    dlAnchor.setAttribute("download", `AgencyOS_Backup_${new Date().toISOString().slice(0,10)}.json`);
    document.body.appendChild(dlAnchor);
    dlAnchor.click();
    dlAnchor.remove();
};

// 📤 Import JSON Backup
OL.importDatabaseBackup = function() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const importedData = JSON.parse(evt.target.result);
                if (confirm("Are you sure you want to restore from backup? This will overwrite your current workspace data.")) {
                    updateAndSync(() => {
                        Object.assign(state, importedData);
                    });
                    alert("System state restored successfully!");
                    window.location.reload();
                }
            } catch (err) {
                alert("Invalid JSON backup file.");
            }
        };
        reader.readAsText(file);
    };
    input.click();
};

// ---------------------------------------------------------------
// SHARED SEARCHABLE PROJECT PICKER — a type-to-filter client/project
// dropdown, factored out of the Quick Task Creator's version so it can be
// reused anywhere a plain <select> of every client is unwieldy (currently:
// Communications' project filter, Error Tracking's client filter/assign).
// Config per instance is kept on OL._searchablePickers[idPrefix] since the
// inline onmousedown/onfocus handlers can only pass strings, not closures.
// ---------------------------------------------------------------
OL._searchablePickers = {};

// idPrefix: unique string per instance (becomes element ids).
// clients: array of client objects to offer.
// selectedId/selectedLabel: current value, if any (pre-fills the input).
// allOptionLabel: label for the "clear" option (e.g. "All Projects"); pass
//   null to omit it (e.g. for an assign-to picker with no "all" concept).
// onSelect: name of a global OL.* function to call with (clientId, label)
//   when an option is picked.
OL.renderSearchableProjectPicker = function({ idPrefix, clients, selectedId = "", selectedLabel = "", allOptionLabel = "All Projects", extraOptions = [], onSelect, placeholder = "Search projects..." }) {
    OL._searchablePickers[idPrefix] = { clients, allOptionLabel, extraOptions, onSelect };
    return `
        <div class="qtf-field" style="position:relative; min-width:200px;">
            <input type="hidden" id="${idPrefix}-value" value="${esc(selectedId)}">
            <div style="position:relative; display:flex; align-items:center;">
                <i data-lucide="search" style="position:absolute; left:8px; width:12px; height:12px; color:var(--muted); pointer-events:none;"></i>
                <input type="text" id="${idPrefix}-search" class="modal-input tiny"
                       style="padding-left:24px; width:100%; box-sizing:border-box;"
                       placeholder="${esc(placeholder)}" autocomplete="off"
                       value="${esc(selectedLabel)}"
                       onfocus="OL.populateSearchableProjectPicker('${idPrefix}', this.value)"
                       oninput="OL.populateSearchableProjectPicker('${idPrefix}', this.value)">
            </div>
            <div id="${idPrefix}-results"
                 style="display:none; position:absolute; top:100%; left:0; right:0; z-index:9999; max-height:220px; overflow-y:auto; background:var(--panel-dark, #0f172a); border:1px solid var(--line); border-radius:6px; margin-top:4px; box-shadow:0 10px 25px rgba(0,0,0,0.5); padding:4px;">
            </div>
        </div>
    `;
};

OL.populateSearchableProjectPicker = function(idPrefix, query) {
    const resultsContainer = document.getElementById(`${idPrefix}-results`);
    const config = OL._searchablePickers[idPrefix];
    if (!resultsContainer || !config) return;

    const cleanQuery = (query || "").toLowerCase().trim();
    const matches = cleanQuery
        ? config.clients.filter(c => (c.meta?.name || "").toLowerCase().includes(cleanQuery))
        : config.clients;

    let html = config.allOptionLabel ? `
        <div class="tiny" style="padding:6px 10px; border-radius:4px; cursor:pointer; font-weight:600; color:var(--accent);"
             onmouseover="this.style.background='rgba(56,189,248,0.12)'" onmouseout="this.style.background='transparent'"
             onmousedown="OL.selectSearchableProjectPicker('${idPrefix}', '', '${esc(config.allOptionLabel).replace(/'/g, "\\'")}')">
            ${esc(config.allOptionLabel)}
        </div>
    ` : "";

    html += (config.extraOptions || []).map(opt => `
        <div class="tiny" style="padding:6px 10px; border-radius:4px; cursor:pointer;"
             onmouseover="this.style.background='rgba(56,189,248,0.12)'" onmouseout="this.style.background='transparent'"
             onmousedown="OL.selectSearchableProjectPicker('${idPrefix}', '${opt.value}', '${esc(opt.label).replace(/'/g, "\\'")}')">
            ${esc(opt.label)}
        </div>
    `).join('');

    html += matches.length
        ? matches.map(c => `
            <div class="tiny" style="padding:6px 10px; border-radius:4px; cursor:pointer; display:flex; align-items:center; gap:6px;"
                 onmouseover="this.style.background='rgba(56,189,248,0.12)'" onmouseout="this.style.background='transparent'"
                 onmousedown="OL.selectSearchableProjectPicker('${idPrefix}', '${c.id}', '${esc(c.meta?.name || c.id).replace(/'/g, "\\'")}')">
                <i data-lucide="folder" style="width:12px;height:12px;color:#38bdf8;"></i> ${esc(c.meta?.name || c.id)}
            </div>
        `).join("")
        : (cleanQuery ? `<div class="tiny muted" style="padding:6px 10px;">No matching projects</div>` : "");

    resultsContainer.innerHTML = html;
    resultsContainer.style.display = "block";
    if (window.lucide) window.lucide.createIcons();
};

OL.selectSearchableProjectPicker = function(idPrefix, clientId, label) {
    const config = OL._searchablePickers[idPrefix];
    const hiddenInput = document.getElementById(`${idPrefix}-value`);
    const searchInput = document.getElementById(`${idPrefix}-search`);
    const resultsContainer = document.getElementById(`${idPrefix}-results`);

    if (hiddenInput) hiddenInput.value = clientId;
    if (searchInput) searchInput.value = clientId ? label : "";
    if (resultsContainer) resultsContainer.style.display = "none";

    if (config?.onSelect && typeof OL[config.onSelect] === "function") {
        OL[config.onSelect](clientId, label);
    }
};

document.addEventListener("click", function(e) {
    Object.keys(OL._searchablePickers || {}).forEach(idPrefix => {
        const resultsContainer = document.getElementById(`${idPrefix}-results`);
        const searchInput = document.getElementById(`${idPrefix}-search`);
        if (resultsContainer && searchInput && !resultsContainer.contains(e.target) && !searchInput.contains(e.target)) {
            resultsContainer.style.display = "none";
        }
    });
});

// 🎨 Utility Control Bar Renderer (Place in header/sidebar)
OL.renderSystemUtilityBar = function() {
    return `
        <div class="system-utility-bar" style="display:flex; align-items:center; gap:8px;">
            <button class="btn tiny soft" onclick="OL.toggleTheme()" title="Switch theme: Dark, Light, Accessible" style="display:inline-flex; align-items:center; gap:4px;">
                <i data-lucide="sun-moon" style="width:13px;height:13px;"></i> Theme
            </button>
            <button class="btn tiny soft" onclick="OL.exportDatabaseBackup()" title="Export JSON Backup" style="display:inline-flex; align-items:center; gap:4px;">
                <i data-lucide="download" style="width:13px;height:13px;"></i> Backup
            </button>
            <button class="btn tiny soft" onclick="OL.importDatabaseBackup()" title="Restore JSON Backup" style="display:inline-flex; align-items:center; gap:4px;">
                <i data-lucide="upload" style="width:13px;height:13px;"></i> Restore
            </button>
        </div>
    `;
};

// 📥 Export JSON Backup
// Backup/Restore work on the whole workspace, so they are for Sphynx staff (admins and team members) only.
function isStaffSession() {
    return window.FORCE_ADMIN === true || state.adminMode === true || state.teamMemberMode === true;
}

OL.exportDatabaseBackup = function() {
    if (!isStaffSession()) return;
    if (!state) return alert("System state unavailable for export.");
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(state, null, 2));
    const dlAnchor = document.createElement('a');
    dlAnchor.setAttribute("href", dataStr);
    dlAnchor.setAttribute("download", `AgencyOS_Backup_${new Date().toISOString().slice(0,10)}.json`);
    document.body.appendChild(dlAnchor);
    dlAnchor.click();
    dlAnchor.remove();
};

// 📤 Import JSON Backup
OL.importDatabaseBackup = function() {
    if (!isStaffSession()) return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (evt) => {
            try {
                const importedData = JSON.parse(evt.target.result);
                if (confirm("Are you sure you want to restore from backup? This will overwrite your current workspace data.")) {
                    updateAndSync(() => {
                        Object.assign(state, importedData);
                    });
                    alert("System state restored successfully!");
                    window.location.reload();
                }
            } catch (err) {
                alert("Invalid JSON backup file.");
            }
        };
        reader.readAsText(file);
    };
    input.click();
};

// 🎨 Utility Control Bar Renderer (Place in header/sidebar)
OL.renderSystemUtilityBar = function() {
    return `
        <div class="system-utility-bar" style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <button class="btn tiny soft" onclick="OL.toggleTheme()" title="Switch theme: Dark, Light, Accessible" style="display:inline-flex; align-items:center; gap:4px;">
                <i data-lucide="sun-moon" style="width:13px;height:13px;"></i> Theme
            </button>
            ${isStaffSession() ? `
            <button class="btn tiny soft" onclick="OL.exportDatabaseBackup()" title="Export JSON Backup" style="display:inline-flex; align-items:center; gap:4px;">
                <i data-lucide="download" style="width:13px;height:13px;"></i> Backup
            </button>
            <button class="btn tiny soft" onclick="OL.importDatabaseBackup()" title="Restore JSON Backup" style="display:inline-flex; align-items:center; gap:4px;">
                <i data-lucide="upload" style="width:13px;height:13px;"></i> Restore
            </button>` : ''}
            <button class="btn tiny soft" onclick="if(confirm('Sign out?')) OL.signOut()" title="Sign Out" style="display:inline-flex; align-items:center; gap:4px; color:#ef4444;">
                <i data-lucide="log-out" style="width:13px;height:13px;"></i> Sign Out
            </button>
        </div>
    `;
};

OL.getViewMode = function(pageKey) {
    if (!state.viewModes) state.viewModes = {};
    return state.viewModes[pageKey] || localStorage.getItem(`ol_view_${pageKey}`) || 'cards';
};

OL.setViewMode = function(pageKey, mode) {
    if (!state.viewModes) state.viewModes = {};
    state.viewModes[pageKey] = mode;
    localStorage.setItem(`ol_view_${pageKey}`, mode);
};

OL.viewToggleBtn = function(pageKey, refreshFn) {
    const mode = OL.getViewMode(pageKey);
    return `<button class="btn small soft" 
                    onclick="OL.setViewMode('${pageKey}', '${mode === 'list' ? 'cards' : 'list'}'); ${refreshFn}();"
                    style="display:flex;align-items:center;gap:6px;">
                <i data-lucide="${mode === 'list' ? 'layout-grid' : 'list'}" style="width:14px;height:14px;"></i>
                ${mode === 'list' ? 'Card View' : 'List View'}
            </button>`;
};

window.buildLayout = function () {
    const root = document.getElementById("app-root");
    if (!root) {
        console.error("❌ ERROR: Could not find 'app-root' in your index.html!");
        return; 
    }

    // Safety net: a partner/client login can never be "in no project". If something cleared it, put it back
    // so the menu is always built (otherwise the sidebar collapses to a bare Home link and stays that way).
    if (window.IS_GUEST === true && state.loginClientId && !state.activeClientId && state.clients[state.loginClientId]) {
        state.activeClientId = state.loginClientId;
    }

    const mainEl = document.getElementById('mainContent');
    if (mainEl && !window.location.hash.includes('visualizer')) {
        mainEl.style.cssText = '';
    }

    const client = getActiveClient();
    const hash = location.hash || "#/";
    const urlParams = new URLSearchParams(window.location.search);
    const isAdmin = window.FORCE_ADMIN === true;
    const isPublic = urlParams.has("access");
    const isPartnerProject = client && client.meta?.status === "Partner";
    const isPartnerMode = isPartnerProject || (client && !!client.meta?.partnerOwner);
    const isMaster = hash.startsWith("#/vault") && !window.IS_GUEST;

    // Default Home Button Config -> Points to Daily Command Dashboard
    let homeLabel = "Home";
    let homeAction = `OL.goToDashboard('#/business/dashboard')`;
    let showHome = true;

    const clientLogin = OL.isClientLogin();
    // A partner looking at its OWN project: its name in the sidebar is a way home, not a profile to open.
    const isOwnPartnerLogin = window.IS_GUEST === true && state.loginIsPartner === true &&
        !!client && String(client.id) === String(state.loginClientId);

    if (isAdmin) {
        homeLabel = "Global Registry";
        homeAction = `OL.goToDashboard('#/business/dashboard')`;
    } else if (clientLogin) {
        // A client's home is their own project, never a dashboard or a partner's portfolio.
        homeLabel = "Home";
        homeAction = `window.location.hash='${OL.clientHomeHref(client)}'`;
    } else if (client && client.meta?.status === "Partner") {
        homeLabel = "My Portfolio";
        homeAction = `OL.goToDashboard('#/partner-dashboard')`;
    } else if (client && client.meta?.partnerOwner) {
        homeLabel = window.IS_GUEST ? "My Portfolio" : "Partner Home";
        homeAction = `OL.goToDashboard('#/partner-dashboard')`;
    } else if (isPublic) {
        showHome = false;
    }

    // 1. Dashboard/Non-Context Shell View
    if (!client && !isMaster && !isPublic && !isPartnerMode && !isAdmin && !state.teamMemberMode) {
        root.innerHTML = `
            <div class="three-pane-layout zen-mode-active">
                <aside class="sidebar">
                    <nav class="menu">
                        <a href="#/business/dashboard" class="active">
                            <i data-lucide="home" style="width:16px;height:16px;"></i> 
                            <span>Home</span>
                        </a>
                    </nav>
                </aside>
                <main id="mainContent"></main>
                <aside id="inspector-panel" class="pane-inspector">
                    <div class="sidebar-resizer right-side-handle"></div>
                    <div class="inspector-scroll-content">
                        <div id="inspector-content"></div>
                    </div>
                </aside>
            </div>`;
        if (window.lucide) window.lucide.createIcons();
        return;
    }  

    const effectiveAdminMode = isPublic ? false : state.adminMode;

    const masterTabs = [
        { key: "vault-apps", label: "Master Apps", icon: "layout-grid", href: "#/vault/apps" },
        { key: "vault-functions", label: "Master Functions", icon: "wrench", href: "#/vault/functions" },
        { key: "vault-resources", label: "Master Resources", icon: "database", href: "#/vault/resources" },
        { key: "vault-visualizer", label: "Flow Map", icon: "workflow", href: "#/vault/visualizer" },
        { key: "vault-how-to", label: "Master How-To Guides", icon: "book-open", href: "#/vault/how-to" },
        { key: "vault-tasks", label: "Master Tasks", icon: "clipboard-list", href: "#/vault/tasks" },
        { key: "vault-analyses", label: "Master Analyses", icon: "trending-up", href: "#/vault/analyses" },
        { key: "vault-rates", label: "Scoping Rates", icon: "circle-dollar-sign", href: "#/vault/rates" },
        { key: "vault-data", label: "Master Data Tags", icon: "tag", href: "#/vault/data" },
        { key: "vault-automations", label: "Automation Rules", icon: "zap", href: "#/vault/automations" },
        { key: "vault-client-access", label: "Client Logins", icon: "key-round", href: "#/vault/client-access" }
    ];

    const businessTabs = [
        { key: "communications", label: "Communications", icon: "mail", href: "#/business/communications" },
        { key: "calendar", label: "Calendar", icon: "calendar", href: "#/business/calendar" },
        { key: "errors", label: "Error Tracking", icon: "alert-triangle", href: "#/business/errors" },
        { key: "intel", label: "Intel Library", icon: "lightbulb", href: "#/business/intel" },
        { key: "content-ideas", label: "Content Ideas", icon: "star", href: "#/business/content-ideas" },
        { key: "to-file", label: "To File", icon: "folder-input", href: "#/business/to-file" },
        { key: "tasks", label: "Task Manager", icon: "check-square", href: "#/business/tasks" },
        { key: "time-reports", label: "Time Reports", icon: "bar-chart-2", href: "#/business/time-reports" },
        { key: "financials", label: "Financials", icon: "circle-dollar-sign", href: "#/business/financials" },
        { key: "team", label: "Sphynx Team", icon: "shield-check", href: "#/business/team" }, // 👈 Added Sphynx Team
        { key: "clients", label: "Clients", icon: "users", href: "#/business/clients" }
    ];

    // Partner sidebar, in two groups.
    //   Partner Portal: their own work.     Templates: the library they draw from (every master app and function).
    const partnerPortalTabs = [
        { key: "tasks", label: "Tasks", icon: "check-square", href: "#/business/tasks" },
        { key: "time-reports", label: "Time Reports", icon: "bar-chart-2", href: "#/business/time-reports", business: true },
        { key: "team", label: "Team Members", icon: "users", href: "#/team" }
    ];
    const partnerTemplateTabs = [
        { key: "resources", label: "Resources", icon: "database", href: "#/resources" },
        { key: "analysis", label: "Analysis", icon: "trending-up", href: "#/analyze" },
        { key: "how-to", label: "How-To Library", icon: "book-open", href: "#/how-to" },
        { key: "apps", label: "Applications", icon: "layout-grid", href: "#/applications" },
        { key: "functions", label: "Functions", icon: "wrench", href: "#/functions" }
    ];
    // Other business tabs a partner can be given (Business Manager Access in their profile), shown after the main three.
    const partnerExtraBusinessTabs = [
        { key: "communications", label: "Communications", icon: "mail", href: "#/business/communications" },
        { key: "calendar", label: "Calendar", icon: "calendar", href: "#/business/calendar" },
        { key: "financials", label: "Financials", icon: "circle-dollar-sign", href: "#/business/financials" }
    ];

    const clientTabs = [
        { key: "checklist", label: "Tasks", icon: "clipboard-list", href: "#/client-tasks" },
        { key: "intake", label: "Intake Questionnaire", icon: "file-text", href: "#/intake" },
        { key: "maintenance", label: "Maintenance & Hours", icon: "hourglass", href: "#/maintenance" },
        { key: "apps", label: "Applications", icon: "layout-grid", href: "#/applications" },
        { key: "functions", label: "Functions", icon: "wrench", href: "#/functions" },
        { key: "resources", label: "Project Resources", icon: "database", href: "#/resources" },
        { key: "visualizer", label: "Flow Map", icon: "workflow", href: "#/visualizer" },
        { key: "scoping", label: "Scoping & Pricing", icon: "bar-chart-2", href: "#/scoping-sheet" },
        { key: "analysis", label: "Weighted Analysis", icon: "trending-up", href: "#/analyze" },
        { key: "how-to", label: "How-To Library", icon: "book-open", href: "#/how-to" },
        { key: "errors", label: "Error Tracking", icon: "alert-triangle", href: "#/client-errors" },
        { key: "team", label: "Team Members", icon: "users", href: "#/team" },
        { key: "data", label: "Data Tags", icon: "tag", href: "#/data" }
    ];

    const isSidebarCollapsed = localStorage.getItem('sidebarCollapsed') === 'true';
    const toggleArrow = isSidebarCollapsed ? '▶' : '◀';

   //================ SIDEBAR CONTENT HTML =================//
    const permittedBusinessTabs = businessTabs.filter(item => 
        (isAdmin || effectiveAdminMode) || (typeof OL.hasTeamPermission === 'function' && OL.hasTeamPermission(item.key))
    );

    const permittedMasterTabs = masterTabs.filter(item => 
        (isAdmin || effectiveAdminMode) || (typeof OL.hasTeamPermission === 'function' && OL.hasTeamPermission(item.key))
    );

    const sidebarContent = `
        <button class="sidebar-toggle" onclick="OL.toggleSidebar()" title="Toggle Menu">
            <span class="toggle-icon">${toggleArrow}</span>
        </button>        

        <div class="sidebar-inner-content" style="${isSidebarCollapsed ? 'display:none;' : 'display:flex; flex-direction:column; justify-content:space-between; height:100%;'}">
            <div class="sidebar-padding" style="padding: 10px; flex:1;">
        
                ${showHome ? `
                <div class="admin-nav-zone" style="display:flex; align-items:center; gap:8px;">
                    <nav class="menu" style="flex:1; padding:0; margin:0;">
                        <a href="javascript:void(0)" 
                            onclick="${homeAction}" 
                            class="${(hash === '#/' || hash === '#/business/dashboard' || hash === '#/partner-dashboard') ? 'active' : ''}"
                            style="${isAdmin ? 'border-left: 3px solid var(--accent);' : 'background: rgba(var(--accent-rgb), 0.1); font-weight: bold;'}">
                            <i data-lucide="home" style="width:16px;height:16px;"></i> 
                            <span>${homeLabel.toUpperCase()}</span>
                        </a>
                    </nav>
                    <span id="ol-notification-bell-slot">${typeof OL.renderNotificationBell === 'function' ? OL.renderNotificationBell() : ''}</span>
                </div>
                <div class="divider" style="margin: 10px 0;"></div>
                ` : ''}

                ${(isAdmin || effectiveAdminMode || state.teamMemberMode) && !state.activeClientId ? `
                    <!-- BUSINESS MANAGER MENU -->
                    <div class="client-nav-zone admin-workspace">
                        <div class="menu-category-label">Business Manager</div>
                        <nav class="menu">
                            ${permittedBusinessTabs.map(item => `
                                <a href="${item.href}" class="${hash === item.href ? 'active' : ''}">
                                    <i data-lucide="${item.icon}" style="width:16px;height:16px;flex-shrink:0;"></i> 
                                    <span class="menu-item">${item.label}</span>
                                </a>
                            `).join('')}
                        </nav>
                        
                        <!-- TEMPLATE VAULT / BUILDER MENU -->
                        ${permittedMasterTabs.length > 0 ? `
                            <div class="divider" style="margin: 15px 0;"></div>
                            <div class="menu-category-label">Template Vault</div>
                            <nav class="menu">
                                ${permittedMasterTabs.map(item => `
                                    <a href="${item.href}" class="${hash === item.href ? 'active' : ''}">
                                        <i data-lucide="${item.icon}" style="width:16px;height:16px;flex-shrink:0;"></i> 
                                        <span class="menu-item">${item.label}</span>
                                    </a>
                                `).join('')}
                            </nav>
                        ` : ''}
                    </div>
                ` : client ? `
                    <!-- CLIENT PROJECT WORKSPACE MENU -->
                    <div class="client-nav-zone">
                        <div class="menu-category-label">Project Workspace</div>
                        <div class="client-profile-trigger" 
                            ${isOwnPartnerLogin
                                ? `onclick="OL.goToDashboard('#/partner-dashboard')" style="cursor:pointer;" title="Back to your dashboard"`
                                : (isAdmin || effectiveAdminMode || state.teamMemberMode)
                                ? `onclick="OL.openClientProfileModal('${client.id}')" style="cursor:pointer;"`
                                : (!isPublic && !clientLogin && client.meta?.partnerOwner)
                                    ? `onclick="OL.openPartnerClientModulesModal('${client.id}')" style="cursor:pointer;"`
                                    : `style="cursor:default;"`}>
                            <div class="client-avatar">${esc(client.meta.name.substring(0,2).toUpperCase())}</div>
                            <div class="client-info">
                                <div class="client-name">${esc(client.meta.name)}</div>
                                <div class="client-meta">${isOwnPartnerLogin ? 'Partner Portal' : (!isPublic && !clientLogin) ? 'View Profile ' : 'Project Portal'}</div>
                            </div>
                        </div>

                        ${isAdmin && isPartnerProject ? `
                            <button class="btn tiny primary" 
                                    style="margin: 10px 0; width: 100%; background: #fbbf24; color: black; font-weight: bold; border: none;"
                                    onclick="window.location.hash='#/partner-dashboard'">
                                VIEW AS PORTFOLIO
                            </button>
                        ` : ''}

                        ${isPartnerProject ? (() => {
                            const link = (item) => `
                                        <a href="${item.href}" class="${hash.startsWith(item.href) ? 'active' : ''}">
                                            <i data-lucide="${item.icon}" style="width:16px;height:16px;flex-shrink:0;"></i>
                                            <span class="menu-item">${item.label}</span>
                                        </a>`;
                            const businessOn = (item) => !!(client.businessModules && client.businessModules[item.key] === true);
                            const taken = new Set([...partnerPortalTabs, ...partnerTemplateTabs].map(t => t.key));
                            // Any other project tab an admin has switched on for this partner (Flow Map, Scoping, Data...).
                            const otherModuleTabs = clientTabs.filter(item => !taken.has(item.key) && item.key !== 'checklist').filter(item => {
                                if (typeof OL.maintenanceTabAllowed === 'function' && !OL.maintenanceTabAllowed(client, item.key)) return false;   // maintenance tabs only for maintenance clients
                                return effectiveAdminMode || (client.modules && client.modules[item.key] === true);
                            });
                            return `
                            <div class="menu-category-label" style="margin-top:14px;">Partner Portal</div>
                            <nav class="menu">
                                ${partnerPortalTabs.filter(item => !item.business || businessOn(item)).map(link).join('')}
                                ${partnerExtraBusinessTabs.filter(businessOn).map(link).join('')}
                                ${otherModuleTabs.map(link).join('')}
                            </nav>

                            <div class="menu-category-label" style="margin-top:6px;">Templates</div>
                            <nav class="menu">
                                ${partnerTemplateTabs.map(link).join('')}
                            </nav>
                            <div class="divider" style="margin: 15px 0;"></div>`;
                        })() : ''}

                       ${!isPartnerProject ? `
                        <nav class="menu" style="margin-top:10px;">
                            ${clientTabs.map(item => {
                                // 0. Maintenance & Hours and Error Tracking only show for clients in maintenance
                                if (item.key !== 'client-requests' && typeof OL.maintenanceTabAllowed === 'function' && !OL.maintenanceTabAllowed(client, item.key)) return '';
                        
                                // 1. Always allow Client Requests OR check module flag
                                const isModuleEnabled = effectiveAdminMode || state.teamMemberMode || OL.isClientModuleOn(client, item.key);
                                if (!isModuleEnabled) return '';
                        
                                // 2. Read-only / permission level check (view vs full edit)
                                const perm = OL.checkPermission(item.key);
                                const isActive = hash.startsWith(item.href);
                        
                                return `
                                    <a href="${item.href}" class="${isActive ? 'active' : ''}">
                                        <i data-lucide="${item.icon}" style="width:16px;height:16px;flex-shrink:0;"></i> 
                                        <span class="menu-item">${item.label}</span>${perm === 'view' ? '<i data-lucide="lock" class="lock-icon" title="Read Only" style="width:12px;height:12px;"></i>' : ''}
                                    </a>
                                `;
                            }).join('')}
                        </nav>
                        ` : ''}
                    </div>
                ` : `
                    <div class="empty-context-hint"><p>Select a Client or enter Global Vault.</p></div>
                `}
            </div>

            <!-- SYSTEM UTILITY BAR (Fixed Footer) -->
            <div class="sidebar-footer" style="padding: 12px; border-top: 1px solid var(--line);">
                <div class="tiny muted uppercase bold" style="margin-bottom:6px; font-size:9px; letter-spacing:0.05em;">System Controls</div>
                ${typeof OL.renderSystemUtilityBar === 'function' ? OL.renderSystemUtilityBar() : ''}
            </div>
        </div>
    `;

    // 2. HARDENED SHELL STRUCTURE
    let shell = root.querySelector('.three-pane-layout');
    
    if (!shell) {
        root.innerHTML = `
            <div class="three-pane-layout zen-mode-active">
                <aside class="sidebar"></aside>
                <main id="mainContent"></main>
                <aside id="inspector-panel" class="pane-inspector">
                    <div class="sidebar-resizer right-side-handle"></div>
                    <div class="inspector-scroll-content">
                        <div id="inspector-content"></div>
                    </div>
                </aside>
            </div>
        `;
        shell = root.querySelector('.three-pane-layout');
    }

    // 3. SURGICAL DOM UPDATES
    const sidebar = shell.querySelector('.sidebar');
    if (sidebar) {
        sidebar.innerHTML = sidebarContent;
        // The menu content is drawn hidden when the saved setting says collapsed, so the sidebar's own "collapsed" class
        // must agree on every rebuild. It used to be set only once at page load, before the layout was (re)built, and
        // a mismatch left a full-width sidebar with its menu hidden: an empty menu until it was collapsed and reopened.
        sidebar.classList.toggle('collapsed', isSidebarCollapsed);
    }

    const main = shell.querySelector('main');
    if (main && main.id !== 'mainContent') main.id = 'mainContent';

    const inspector = document.getElementById('inspector-panel');
    if (inspector && !inspector.querySelector('.inspector-scroll-content')) {
        inspector.innerHTML = `<div class="sidebar-resizer right-side-handle"></div><div class="inspector-scroll-content"></div>`;
        if (typeof OL.initSideResizers === 'function') OL.initSideResizers();
    }

    // 4. LAYOUT GRID RE-CALCULATION
    const layout = document.querySelector('.three-pane-layout');
    if (layout) {
        const isCollapsed = localStorage.getItem('sidebarCollapsed') === 'true';
        const leftCol = isCollapsed ? '65px' : '240px';
        const isVisualizer = window.location.hash.includes('visualizer');
        
        const panel = document.getElementById('v2-inspector-panel') || document.getElementById('inspector-panel');
        const inspectorOpen = isVisualizer && panel && panel.classList.contains('open');
        const rightCol = inspectorOpen ? '380px' : '0px';
        
        layout.style.gridTemplateColumns = `${leftCol} 1fr ${rightCol}`;
    }
    
    if (window.lucide) window.lucide.createIcons();
};

window.handleRoute = function () {
    // A client login only ever sees its own project workspace.
    if (OL.isClientLogin()) {
        state.activeClientId = state.loginClientId;
        const h = window.location.hash || "#/";
        const staffOnly = h === "#/" || h === "#" || h === "#/clients" ||
            h.includes("partner-dashboard") || h.startsWith("#/business") || h.startsWith("#/vault");
        // A tab switched off in the project's profile can't be reached by URL either.
        const own = state.clients[state.loginClientId];
        const hiddenRequests = h.includes("client-requests") && !OL.isClientModuleOn(own, 'client-requests');
        // Tasks switched off: a link to it lands on their home page instead.
        const tasksOff = h.includes("client-tasks") && !OL.isClientModuleOn(own, 'checklist');
        if (staffOnly || hiddenRequests || tasksOff) {
            // replaceState so Back doesn't bounce them straight into the redirect again
            history.replaceState(null, '', `${window.location.pathname}${window.location.search}${OL.clientHomeHref(own)}`);
        }
        // First page of a login: a link straight to Tasks (the usual share link) still lands on their chosen home page.
        if (own && !window.__clientLanded) {
            window.__clientLanded = true;
            const home = OL.clientHomeHref(own);
            if (h === "#/client-tasks" || h === "#/client-tasks/") {
                history.replaceState(null, '', `${window.location.pathname}${window.location.search}${home}`);
            }
        }
    }

    // The open project's heavy resource fields (edit history, email bodies, form details) are stored in their own table and
    // loaded here, once, the first time the project is shown; the screen is then drawn with them in place.
    {
        const ac = state.activeClientId && state.clients?.[state.activeClientId];
        if (ac && ac.projectData && !ac._blobsHydrated && !ac._blobHydrateFailed && typeof OL.hydrateClientBlobs === 'function') {
            OL.hydrateClientBlobs(state.activeClientId).then(() => window.handleRoute());
            return;
        }
    }

    const hash = window.location.hash || "#/";
    const isVisualizer = hash.includes('visualizer');
    
    // 🛡️ ALWAYS RESET INSPECTOR PANEL & GRID WHEN NOT ON VISUALIZER
    if (!isVisualizer) {
        document.body.classList.remove('is-visualizer', 'fs-mode-active');
        
        // 1. Close both Inspector panel IDs
        ['inspector-panel', 'v2-inspector-panel'].forEach(id => {
            const panel = document.getElementById(id);
            if (panel) {
                panel.classList.remove('open');
                panel.style.width = '0px';
                panel.style.minWidth = '0px';
                panel.style.display = 'none';
            }
        });

        // 2. Clear Inspector DOM content
        const inspectorContent = document.getElementById('inspector-content');
        if (inspectorContent) inspectorContent.innerHTML = '';
        if (window.OL?._fv) window.OL._fv._lastInspectorResId = null;

        // 3. Force Grid back to 2 Columns (Sidebar + Main Content Only)
        const layout = document.querySelector('.three-pane-layout');
        if (layout) {
            const sidebarCollapsed = localStorage.getItem('sidebarCollapsed') === 'true';
            const leftCol = sidebarCollapsed ? '65px' : '240px';
            layout.style.gridTemplateColumns = `${leftCol} 1fr 0px`;
        }
    } else {
        document.body.classList.add('is-visualizer');
    }

    // Build sidebar & layout shell
    window.buildLayout();

    const main = document.getElementById("mainContent");
    if (!main) return; 

    const client = getActiveClient();
    const isVault = hash.startsWith('#/vault');
    const ol = window.OL || {};

    // If ?client=xyz is in the URL but that client only exists locally as a
    // lightweight stub (e.g. from the client list) rather than the fully
    // loaded record, render against it anyway and you get an empty
    // resources/tasks list, plus newly-created items that vanish — the
    // stub's projectData doesn't reflect what's actually on the server.
    // This happens for anyone who lands on a client's workspace URL
    // without going through switchClient() first (a bookmark, a refresh,
    // a shared link) — switchClient() itself already loads fully, so this
    // only fires for the paths that skip it.
    const clientIdParam = new URLSearchParams(window.location.search).get('client');
    if (clientIdParam && client && (client._metaOnly || !client.projectData)) {
        if (main) {
            main.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:0.5;">
                    <div style="text-align:center;">
                        <div style="font-size:24px;margin-bottom:10px;"><i data-lucide="hourglass" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></div>
                        <div>Loading project...</div>
                    </div>
                </div>`;
        }
        OL.loadFullClient(clientIdParam).then(() => window.handleRoute());
        return;
    }

    // Scope Business Manager data (Tasks/Financials/Comms/Time Reports) to a
    // Partner's own managed clients when browsing inside a Partner's context.
    // Null/cleared for the real Sphynx admin view, which still sees everything.
    state.businessScopePartnerId = (client && client.meta?.status === 'Partner') ? client.id : null;

    // A partner's library is the whole master library (every master app and function), wherever they are in it.
    if (client && client.meta?.status === 'Partner' && !isVault && typeof OL.reconcileProjectLibrary === 'function') {
        OL.reconcileProjectLibrary(client);
    }

    // 1. Root / Default Home Landing -> Daily Dashboard
    if (hash === "#/" || hash === "" || hash === "#/business/dashboard" || hash === "#/business") {
        document.body.classList.remove('is-visualizer', 'fs-mode-active');
        if (typeof OL.renderDailyDashboard === 'function') {
            OL.renderDailyDashboard();
        }
        return;
    }

    // 2. Global Client Registry / Partner Dashboard Route
    if (hash === "#/clients" || hash.includes("partner-dashboard")) {
        document.body.classList.remove('is-visualizer', 'fs-mode-active');
        renderClientDashboard();
        return;
    }

    // 3. Global Business Suite Routes
    if (hash.startsWith('#/business')) {
        document.body.classList.remove('is-visualizer', 'fs-mode-active');

        // Team members only get in if the roster grants that specific tab
        // (admins always pass). Route guard mirrors the nav filter above —
        // without this, an unpermitted person could still reach a page by
        // typing/pasting its hash directly, even with no nav link shown.
        const isFullAdmin = window.FORCE_ADMIN === true || (!new URLSearchParams(window.location.search).has('access') && state.adminMode);
        const routeKeyMatch = hash.match(/^#\/business\/([a-z-]+)/);
        const routeKey = routeKeyMatch ? routeKeyMatch[1] : '';
        if (!isFullAdmin && state.teamMemberMode && routeKey && routeKey !== 'dashboard' &&
            typeof OL.hasTeamPermission === 'function' && !OL.hasTeamPermission(routeKey)) {
            const main = document.getElementById('mainContent');
            if (main) main.innerHTML = `<div class="p-20 muted text-center">You don't have access to this section. Ask an admin to grant it from the Sphynx Team page.</div>`;
            return;
        }

        if (hash.includes('/communications') && typeof OL.renderBusinessCommunications === 'function') OL.renderBusinessCommunications();
        else if (hash.includes('/calendar') && typeof OL.renderBusinessCalendar === 'function') OL.renderBusinessCalendar();
        else if (hash.includes('/to-file') && typeof OL.renderToFileQueue === 'function') { OL.toFileState.rendered = false; OL.renderToFileQueue(); }
        else if (hash.includes('/content-ideas') && typeof OL.renderContentIdeas === 'function') OL.renderContentIdeas();
        else if (hash.includes('/intel') && typeof OL.renderIntelLibrary === 'function') OL.renderIntelLibrary();
        else if (hash.includes('/errors') && typeof OL.renderBusinessErrorLog === 'function') OL.renderBusinessErrorLog();
        else if (hash.includes('/tasks') && typeof OL.renderBusinessTaskManager === 'function') OL.renderBusinessTaskManager();
        else if (hash.includes('/time-reports') && typeof OL.renderBusinessTimeReports === 'function') OL.renderBusinessTimeReports();
        else if (hash.includes('/financials') && typeof OL.renderBusinessFinancials === 'function') OL.renderBusinessFinancials();
        else if (hash.includes('/team')) { // 👈 Added Team Page Route
            if (typeof OL.renderSphynxTeamPage === 'function') OL.renderSphynxTeamPage();
            else if (typeof OL.openSphynxTeamManagerModal === 'function') OL.openSphynxTeamManagerModal();
        }
        else if (hash.includes('/clients')) renderClientDashboard();
        return;
    }

    // 4. Vault / Master Routes
    if (isVault) {
        document.body.classList.remove('is-visualizer', 'fs-mode-active');

        // Extract the path key (e.g., "#/vault/apps" -> "vault-apps")
        const routeKeyMatch = hash.match(/^#\/vault\/([a-z-]+)/);
        const vaultKey = routeKeyMatch ? `vault-${routeKeyMatch[1]}` : '';

        const isFullAdmin = window.FORCE_ADMIN === true || (!new URLSearchParams(window.location.search).has('access') && state.adminMode);

        // 🛡️ SECURITY GUARD: Block guests and team members who lack permission for this specific Vault tab
        const hasAccess = isFullAdmin || (state.teamMemberMode && typeof OL.hasTeamPermission === 'function' && OL.hasTeamPermission(vaultKey));

        if (!hasAccess) {
            const main = document.getElementById('mainContent');
            if (main) {
                main.innerHTML = `
                    <div style="padding:40px; text-align:center; color:var(--muted);">
                        <h3>Access Denied</h3>
                        <p style="margin-top:8px;">You do not have permission to view this Template Vault section.</p>
                        <p class="tiny" style="margin-top:4px;">Ask a Master Admin to grant access from the Sphynx Team page.</p>
                    </div>`;
            }
            return;
        }

        // Render Permitted Route
        if (hash.includes("/apps")) renderAppsGrid();
        else if (hash.includes("/functions")) renderFunctionsGrid();
        else if (hash.includes("/resources")) renderResourceManager();
        else if (hash.includes("/visualizer")) {
            state.viewMode = 'graph';
            document.body.classList.add('is-visualizer');
            if (typeof renderVisualizer === 'function') renderVisualizer();
            else if (typeof ol.renderVisualizer === 'function') ol.renderVisualizer();
            if (typeof ol.fm2AutoOpen === 'function') ol.fm2AutoOpen();
        }
        else if (hash.includes("/how-to")) {
            if (typeof renderHowToLibrary === 'function') renderHowToLibrary();
            else if (typeof ol.renderHowToLibrary === 'function') ol.renderHowToLibrary();
        }
        else if (hash.includes("/tasks")) {
            if (typeof OL.renderMasterTaskBlueprints === 'function') OL.renderMasterTaskBlueprints();
            else console.warn('Master Tasks (vault) view has no renderer wired up yet.');
        }
        else if (hash.includes("/analyses")) renderAnalysisModule(true);
        else if (hash.includes("/rates")) renderVaultRatesPage();
        else if (hash.includes("/data")) {
            if (typeof ol.renderGlobalDataManager === 'function') ol.renderGlobalDataManager();
        }
        else if (hash.includes("/automations") && typeof OL.renderAutomationBuilder === 'function') OL.renderAutomationBuilder();
        else if (hash.includes("/client-access") && typeof OL.renderClientAccessList === 'function') OL.renderClientAccessList();
        return;
    }

    // 5. Client Project Workspace Routes
    if (client) {
        if (hash.includes("client-home") && typeof OL.renderClientHome === 'function') OL.renderClientHome();
        else if (hash.includes("client-requests") && typeof OL.renderClientRequests === 'function') OL.renderClientRequests();
        else if (hash.includes("#/maintenance") && typeof OL.renderMaintenancePage === 'function') OL.renderMaintenancePage();
        else if (hash.includes("client-tasks")) renderClientTaskManager();
        else if (hash.includes("resources")) renderResourceManager();
        else if (hash.includes("applications")) renderAppsGrid();
        else if (hash.includes("functions")) renderFunctionsGrid();
        else if (hash.includes("visualizer")) {
            state.viewMode = 'graph';
            document.body.classList.add('is-visualizer');
            if (typeof renderVisualizer === 'function') renderVisualizer();
            else if (typeof ol.renderVisualizer === 'function') ol.renderVisualizer();
            if (typeof ol.fm2AutoOpen === 'function') ol.fm2AutoOpen();
        }
        else if (hash.includes("scoping-sheet") || hash.includes("scoping")) {
            if (typeof renderScopingSheet === 'function') renderScopingSheet();
            else if (typeof ol.renderScopingSheet === 'function') ol.renderScopingSheet();
        }
        else if (hash.includes("analyze")) renderAnalysisModule();
        else if (hash.includes("how-to")) {
            if (typeof renderHowToLibrary === 'function') renderHowToLibrary();
            else if (typeof ol.renderHowToLibrary === 'function') ol.renderHowToLibrary();
        }
        else if (hash.includes("intake") && typeof OL.renderIntakePage === 'function') OL.renderIntakePage();
        else if (hash.includes("team")) renderTeamManager();
        else if (hash.includes("client-errors") && typeof OL.renderClientErrorLog === 'function') OL.renderClientErrorLog();
        else if (hash.includes("data")) {
            if (typeof ol.renderGlobalDataManager === 'function') ol.renderGlobalDataManager();
        }
    } else {
        renderClientDashboard();
    }
};

window.addEventListener("hashchange", handleRoute);

// The meeting summary page and the flow map sit over the content area, so going to another tab has to close them: a changed
// address closes the summary, and a click on a left-navigation tab closes both, even when it is the tab already showing.
(function () {
    const closeOverlays = (keepMap) => {
        if (document.getElementById('ol-fullpage') && typeof OL.closeFullPage === 'function') OL.closeFullPage();
        if (!keepMap && document.getElementById('fm2-root') && typeof OL.closeFlowMap2 === 'function') OL.closeFlowMap2();
    };
    window.addEventListener('hashchange', () => closeOverlays(/visualizer/.test(window.location.hash || '')));
    document.addEventListener('click', (e) => {
        const tab = e.target && e.target.closest && e.target.closest('.sidebar a, .sidebar [data-nav], .sidebar .nav-item');
        if (tab) closeOverlays(false);
    }, true);
})();

// 4b. HANDLE GLOBAL SEARCH BAR
OL.handleGlobalSearch = function(query) {
    const resultsEl = document.getElementById("global-search-results");
    if (!resultsEl) return;

    const q = (query || "").toLowerCase().trim();
    // A partner searches its own portfolio: its clients, not its own project.
    const clients = (window.IS_GUEST === true && state.loginIsPartner)
        ? OL.getPortfolioClients(state.loginClientId)
        : Object.values(state.clients);
    const apps = state.master.apps || [];

    // 🐛 FIX: .name could be missing on a client stub or an app record
    // (e.g. mid-creation, or an older record from before a field existed).
    // Calling .toLowerCase() straight on it threw on the very first bad
    // record and aborted the whole filter — silently breaking search for
    // every client, not just the one missing a name.
    const matchedClients = clients.filter(c => (c.meta?.name || "").toLowerCase().includes(q));
    const matchedApps = apps.filter(a => (a.name || "").toLowerCase().includes(q));

    let html = "";

    if (matchedClients.length > 0) {
        html += `<div class="search-category-label">Projects</div>`;
        html += matchedClients.map(c => `
            <div class="search-result-item" onclick="OL.switchClient('${c.id}')">
                <span>${esc(c.meta?.name || 'Unnamed')}</span>
                <span class="tiny muted">${esc(c.meta?.status || '')}</span>
            </div>
        `).join('');
    }

    if (matchedApps.length > 0) {
        html += `<div class="search-category-label">Master Apps</div>`;
        html += matchedApps.map(a => `
            <div class="search-result-item" onclick="OL.openAppModal('${a.id}')">
                <span>${esc(a.name || 'Unnamed')}</span>
                <span class="tiny muted">Master Vault</span>
            </div>
        `).join('');
    }

    if (html === "") {
        html = `<div class="search-result-item muted">No results found for "${esc(query)}"</div>`;
    }

    resultsEl.innerHTML = html;
};

OL.refocus = function(id) {
    requestAnimationFrame(() => {
        const el = document.getElementById(id);
        if (el) {
            el.focus();
            // Move cursor to the end
            const val = el.value;
            el.value = '';
            el.value = val;
        }
    });
};

// 🛡️ UNIVERSAL SEARCH OVERLAY CLOSER
document.addEventListener('mousedown', (e) => {
    // 1. Find every element currently on the screen that acts as an overlay
    const activeOverlays = document.querySelectorAll('.search-results-overlay');

    activeOverlays.forEach(overlay => {
        // 2. Resolve the container (parent with .search-map-container or fallback to parent)
        const container = overlay.closest('.search-map-container') || overlay.parentElement;
        
        // 3. Logic: If the click was NOT inside the overlay 
        // AND NOT inside the container/input that holds it...
        if (!overlay.contains(e.target) && !container.contains(e.target)) {
            overlay.innerHTML = ""; // Wipe the results
        }
    });
});

// ⌨ GLOBAL ESCAPE-TO-CLOSE LISTENER
document.addEventListener('keydown', (e) => {
    // 1. ESCAPE: Clear overlays
    if (e.key === 'Escape') {
        document.querySelectorAll('.search-results-overlay').forEach(ov => ov.innerHTML = "");
    }

    // 2. ENTER: Save and Refresh
    if (e.key === 'Enter') {
        // 🛡️ THE SHIELD: If we are in the Power Add input, STOP
        if (e.target.id === 'quick-step-input' || document.getElementById('slash-menu')?.style.display === 'block') {
            return; 
        }

        // Exclude inline link inputs
        if (e.target.id && e.target.id.startsWith('inline-link-input-')) {
            return;
        }

        // Exlude textboxes and comment box
        if (e.target.tagName === 'TEXTAREA' || e.target.isContentEditable || e.target.getAttribute('contenteditable') === 'true') {
            return; // Exit here and let the browser add the line break
        }
    
        const isInput = e.target.classList.contains('modal-input') || 
                        e.target.classList.contains('header-editable-input') ||
                        e.target.tagName === 'INPUT';
        
        if (isInput) {
            e.target.blur(); 
            console.log("⌨ Entry saved via Enter");
        }
    }
});

// 4a. REFRESH VIEW
OL.currentRenderer = null;

OL.getCurrentContext = function() {
    const hash = window.location.hash || "#/";
    const isVaultView = hash.startsWith('#/vault') || hash.includes('resource-manager');
    const client = getActiveClient();

    if (isVaultView) {
        return {
            data: state.master || {}, // Fallback to empty object
            isMaster: true,
            namespace: 'res-vlt-',
            label: 'GLOBAL VAULT'
        };
    }
    
    // 🚀 THE FIX: Ensure projectData actually exists before returning
    if (client && client.projectData) {
        return {
            data: client.projectData,
            isMaster: false,
            namespace: 'local-prj-',
            label: `PROJECT: ${client.meta.name}`
        };
    }

    // Ultimate fallback to prevent "undefined" errors
    return { 
        data: { localResources: [], resources: [] }, 
        isMaster: false, 
        label: 'NO CONTEXT' 
    };
};

// 🚀 Register current view so modals know what to refresh
OL.registerView = function(renderFn) {
    if (window.isMatrixActive) return;
    // 🛡️ THE LOCK: If the matrix is on screen, we update the logic but ABORT the render
    if (document.querySelector('.matrix-table-container')) {
        OL.currentRenderer = renderFn;
        console.log(`🛡️ View Context Updated Silently (Matrix Active): ${renderFn.name}`);
        return; // Stop the process here!
    }

    OL.currentRenderer = renderFn;
    const viewName = renderFn.name || window.location.hash;
    console.log(`📍 View Context Set: ${renderFn.name}`);
};

// 🚀 Dynamic Refresh function to be used in all updateHandlers
OL.refreshActiveView = function() {
    if (typeof OL.currentRenderer === 'function') {
        OL.currentRenderer();
    } else {
        // Fallback to your hash-based logic if no renderer is registered
        const context = OL.getCurrentContext();
        console.warn("Reverting to hash-based refresh for context:", context.label);
        // ... (your existing if/else hash logic)
    }
};

// 5. MODAL ENGINE
let activeOnClose = null;

window.openModal = function (contentHTML) {
  const layer = document.getElementById("modal-layer");
  if (!layer) return;

  layer.innerHTML = `
      <div id="modal-overlay" class="modal-overlay">
          <div class="modal-box modal-content" id="active-modal-box" onclick="event.stopPropagation()">
              ${contentHTML}
          </div>
      </div>
  `;
  layer.style.display = "flex";

  // 🎯 ENSURE THIS CALLS OL.closeModal() specifically
  const overlay = document.getElementById("modal-overlay");
  overlay.onclick = () => {
      if (typeof OL.closeModal === 'function') OL.closeModal();
      else {
          layer.style.display = "none";
          layer.innerHTML = "";
      }
  };
};

OL.handlePillInteraction = function(event, appId, fnId) {
    if (event) {
        event.preventDefault(); // Prevents standard context menu
        event.stopPropagation();
    }

    // 1. REMOVE LOGIC: Cmd/Ctrl + Click
    if (event.metaKey || event.ctrlKey) {
        OL.toggleAppFunction(appId, fnId, { button: 2, stopPropagation: () => {} });
        return;
    }

    // 2. CYCLE LOGIC: Right Click
    if (event.button === 2) {
        OL.toggleAppFunction(appId, fnId, { button: 0, stopPropagation: () => {} });
        return;
    }

    // 3. JUMP LOGIC: Standard Left Click
    // 🚀 THE FIX: Check the current modal's title OR the URL hash to decide where to jump
    const modalTitle = document.querySelector('.modal-title-text')?.textContent || "";
    const hash = window.location.hash;

    // If we are in the Functions grid OR a Function Modal, jump to the App
    if (hash.includes('functions') || modalTitle.includes('Function') || modalTitle.includes('Function')) {
        OL.openAppModal(appId);
    } 
    // Otherwise (Apps grid or App Modal), jump to the Function
    else {
        OL.openFunctionModal(fnId);
    }
};


// Icons written as <i data-lucide="..."> anywhere in the app (modals, menus, cards) are drawn as soon as they are added to the page.
(function watchForIcons() {
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
    let queued = false;
    const draw = () => { queued = false; try { if (window.lucide) window.lucide.createIcons(); } catch (e) { /* icons are decoration */ } };
    const start = () => new MutationObserver((muts) => {
        if (queued) return;
        if (!muts.some((m) => [...m.addedNodes].some((n) => n.nodeType === 1 && (n.matches?.('i[data-lucide]') || n.querySelector?.('i[data-lucide]'))))) return;
        queued = true; setTimeout(draw, 30);
    }).observe(document.body, { childList: true, subtree: true });
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
