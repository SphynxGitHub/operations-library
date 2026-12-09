//======================= FEATURES / APPS =======================//
// Extracted from app.js "APPS GRID SECTION" + "APP CAPABILITIES SECTION
// (TRIGGERS / ACTIONS)" + "APPS and FUNCTIONS CROSS-REFERENCE".
// Owns: the apps grid (master vault + per-client), the app detail modal,
// capability/trigger-action management on apps, master/local app
// push-pull sync, and the app<->function mapping UI.

import { state, esc, val, getActiveClient, persist, updateAndSync } from '../core/data.js';

//======================= APPS GRID SECTION =======================//

// 1. RENDER APPS GRID
export function renderAppsGrid() {
    OL.registerView(renderAppsGrid);
    const container = document.getElementById("mainContent");
    const client = getActiveClient(); 
    const hash = window.location.hash;
    const isVaultMode = hash.startsWith('#/vault');

    if (!container) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');

    if (!isVaultMode && client) reconcileProjectLibrary(client);   // partners get the whole master library; apps get their functions

    const masterApps = state.master.apps || [];
    const localApps = client ? (client.projectData.localApps || []) : [];

    let displayApps = isVaultMode ? masterApps : (client?.projectData?.localApps || []);

    displayApps = displayApps.filter(app => {
        if (isVaultMode) return true; 
        const name = (app.name || "").trim();
        const isZapUtility = name.startsWith("Zapier ") || 
                             ["Webhook", "SubZap", "Zapier Robot"].some(u => name.includes(u));
        if (name === "Zapier") return true;
        return !isZapUtility;
    });
    
    displayApps.sort((a, b) => a.name.localeCompare(b.name));

    container.innerHTML = `
      <div class="section-header" style="display:flex; align-items:center; gap:12px;">
          <i data-lucide="layout-grid" style="width:28px; height:24px; color:var(--accent);"></i>
          <div style="flex:1;">
              <h2 style="margin:0;">${isVaultMode ? 'Master App Vault' : 'Project Applications'}</h2>
              <div class="small muted subheader">${isVaultMode ? 'Global Standard Library' : `Software stack for ${esc(client.meta.name)}`}</div>
          </div>
          <div class="header-actions">
              ${isVaultMode ? `
                  <button class="btn small soft" onclick="OL.exportAppPricingList()" title="Download every master app and its current tiers">Export app list</button>
                  <button class="btn small soft" onclick="OL.openAppPricingImport()" title="Review and import researched pricing tiers">Import pricing</button>
                  <button class="btn primary" onclick="OL.createMasterAppFromGrid()">
                    <i data-lucide="plus" style="width:14px; height:14px; margin-right:6px;"></i> Create Master App
                  </button>
              ` : `
                  <button class="btn small soft" onclick="OL.promptAddApp('${client.id}')">
                    <i data-lucide="plus" style="width:14px; height:14px; margin-right:6px;"></i> Local App
                  </button>
                  <button class="btn primary" onclick="OL.openVaultDeploymentModal('${client.id}')">
                    <i data-lucide="download-cloud" style="width:14px; height:14px; margin-right:6px;"></i> Import from Master
                  </button>
              `}
              ${OL.viewToggleBtn('apps', 'renderAppsGrid')}
          </div>
      </div>
      ${renderStatusLegendHTML()}

        ${OL.getViewMode('apps') === 'list' ? `
            <div style="display:flex;flex-direction:column;gap:2px;margin-top:10px;">
                ${displayApps.map(app => `
                    <div style="display:flex;align-items:center;gap:12px;padding:10px 16px;
                                background:var(--panel-soft);border:1px solid var(--panel-border);
                                border-radius:8px;cursor:pointer;transition:border-color 0.2s;"
                         onclick="OL.openAppModal('${app.id}')"
                         onmouseover="this.style.borderColor='var(--accent)'"
                         onmouseout="this.style.borderColor='var(--panel-border)'">
                        <i data-lucide="smartphone" style="width:14px;height:14px;color:var(--accent);flex-shrink:0;"></i>
                        <span style="font-weight:600;font-size:13px;flex:1;">${esc(app.name)}</span>
                        <span class="vault-tag" style="font-size:8px;">${app.masterRefId ? 'MASTER' : 'LOCAL'}</span>
                        <div class="pills-row" style="margin:0;gap:4px;">
                            ${(app.functionIds||[]).slice(0,3).map(m => {
                                const fn = [...(state.master.functions||[]),...(client?.projectData?.localFunctions||[])].find(f=>f.id===(m.id||m));
                                return fn ? `<span class="pill tiny status-${m.status||'available'}">${esc(fn.name)}</span>` : '';
                            }).join('')}
                        </div>
                        <button class="card-delete-btn" style="position:static;" onclick="OL.universalDelete('${app.id}','apps',event)">
                            <i data-lucide="x" style="width:12px;height:12px;"></i>
                        </button>
                    </div>
                `).join('')}
            </div>
        ` : `
      <div class="cards-grid">
          ${displayApps.length > 0 ? displayApps.map(app => {
              const isMasterRef = !!app.masterRefId || String(app.id).startsWith('master-');
              const tagLabel = isMasterRef ? 'MASTER' : 'LOCAL';
              const tagColor = isMasterRef ? 'var(--accent)' : 'var(--panel-border)';
              
              let mappings = (app.functionIds || []).map(m => 
                  typeof m === 'string' ? { id: m, status: 'available' } : m
              );
              
              const rank = { 'primary': 2, 'evaluating': 1, 'available': 0 };
              mappings.sort((a, b) => (rank[b.status] || 0) - (rank[a.status] || 0));
                
              return `
                  <div class="card is-clickable" onclick="OL.openAppModal('${app.id}')">
                      <div class="card-header">
                          <div style="display:flex; align-items:center; gap:10px;">
                             <i data-lucide="smartphone" style="width:16px; height:16px; color:var(--accent);"></i>
                             <div class="card-title">${esc(app.name)}</div>
                          </div>
                          <div style="display:flex; align-items:center; gap:8px;">
                              <span class="vault-tag" style="background: ${tagColor}; border: 1px solid ${isMasterRef ? 'transparent' : 'var(--line)'}; font-size:8px;">
                                ${tagLabel}
                              </span>    
                              <button class="card-delete-btn" onclick="OL.universalDelete('${app.id}', 'apps', event)">
                                <i data-lucide="x" style="width:12px; height:12px;"></i>
                              </button>
                          </div>
                      </div>
                      <div class="card-body">
                            ${app.name === "Zapier" ? `
                                <div class="zap-utilities-summary" style="margin-bottom: 12px; padding: 8px; background: rgba(var(--accent-rgb), 0.05); border-radius: 4px; border: 1px solid rgba(var(--accent-rgb), 0.2);">
                                    <div class="tiny accent bold uppercase" style="font-size: 8px; letter-spacing: 0.5px; margin-bottom: 5px; display:flex; align-items:center; gap:4px;">
                                        <i data-lucide="cpu" style="width:10px; height:10px;"></i>
                                        ${isVaultMode ? 'Master Utility Templates' : 'Included Utilities'}
                                    </div>
                                    <div style="display: flex; flex-wrap: wrap; gap: 4px;">
                                        ${(isVaultMode ? state.master.apps : (client?.projectData?.localApps || []))
                                            .filter(a => {
                                                const n = (a.name || "").toLowerCase();
                                                const isUtil = n.includes('zapier') && n !== 'zapier';
                                                const isOther = ["webhook", "subzap", "engine"].some(u => n.includes(u));
                                                return isUtil || isOther;
                                            })
                                            .map(u => `<span class="tiny" style="font-size: 9px; background: rgba(255,255,255,0.05); color: var(--text-main); padding: 1px 4px; border-radius: 3px; border: 1px solid rgba(255,255,255,0.1);">${esc(u.name.replace('Zapier ', ''))}</span>`)
                                            .join('')}
                                    </div>
                                </div>
                            ` : ''}
                          <div class="pills-row">
                              ${mappings.map(mapping => {
                                  const targetId = mapping.id || mapping;
                                  const allFunctions = [
                                      ...(state.master.functions || []),
                                      ...(client?.projectData?.localFunctions || [])
                                  ];
                                  const fn = allFunctions.find(f => f.id === targetId);
                                  if (!fn) return '';
                                  
                                  return `
                                      <span class="pill tiny status-${mapping.status || 'available'} is-clickable" 
                                            onclick="OL.handlePillInteraction(event, '${app.id}', '${fn.id}')"
                                            oncontextmenu="OL.handlePillInteraction(event, '${app.id}', '${fn.id}'); return false;">
                                          ${esc(fn.name)}
                                      </span>`;
                              }).join('')}
                          </div>
                      </div>
                  </div>
              `;
          }).join('') : `<div class="empty-hint">No apps deployed. Use the buttons above to get started.</div>`}
      </div>
      `}
    `;

    // 🚀 Refresh Lucide
    if (window.lucide) {
        window.lucide.createIcons();
    }
    OL.mountVaultSearch('apps');
};

// ---- search bar on the Apps and Functions pages: matches app names and function names on both ----
OL._vaultSearch = '';
OL.mountVaultSearch = function (kind) {
    const container = document.getElementById('mainContent');
    const head = container && container.querySelector('.section-header');
    if (!head) return;
    const old = document.getElementById('vault-search');
    if (old) old.remove();
    const bar = document.createElement('div');
    bar.id = 'vault-search';
    bar.style.cssText = 'margin:12px 0 4px;display:flex;align-items:center;gap:10px;';
    bar.innerHTML = `<div style="position:relative;flex:1;max-width:520px;">
            <i data-lucide="search" style="width:14px;height:14px;position:absolute;left:12px;top:50%;transform:translateY(-50%);opacity:.55;pointer-events:none;"></i>
            <input id="vault-search-input" type="search" class="modal-input" autocomplete="off" placeholder="Search apps and functions..." value="${esc(OL._vaultSearch)}"
                   style="width:100%;box-sizing:border-box;text-align:left;font-size:13px;padding:9px 12px 9px 34px;border-radius:8px;"
                   oninput="OL._vaultSearch = this.value; OL.applyVaultSearch('${kind}')">
        </div>
        <span id="vault-search-count" class="tiny muted"></span>`;
    head.insertAdjacentElement('afterend', bar);
    if (window.lucide) window.lucide.createIcons();
    OL.applyVaultSearch(kind);
};
// Hides the cards that do not match every word typed. An app matches by its own name or the names of its functions;
// a function matches by its own name or the names of the apps that perform it. Works in grid and list view.
OL.applyVaultSearch = function (kind) {
    const container = document.getElementById('mainContent');
    if (!container) return;
    const terms = String(OL._vaultSearch || '').toLowerCase().split(/\s+/).filter(Boolean);
    const client = getActiveClient();
    const vault = window.location.hash.startsWith('#/vault');
    const fns = vault ? (state.master.functions || []) : [...(state.master.functions || []), ...(client?.projectData?.localFunctions || [])];
    const apps = vault ? (state.master.apps || []) : (client?.projectData?.localApps || []);
    const fnById = new Map(fns.map((f) => [String(f.id), f]));
    const appById = new Map(apps.map((a) => [String(a.id), a]));
    const fnName = (m) => { const f = fnById.get(String(m && m.id ? m.id : m)); return f ? f.name : ''; };
    const isApps = kind === 'apps';
    const rx = isApps ? /openAppModal\('([^']+)'\)/ : /openFunctionModal\('([^']+)'\)/;
    let shown = 0, total = 0;
    container.querySelectorAll(isApps ? '[onclick^="OL.openAppModal("]' : '[onclick^="OL.openFunctionModal("]').forEach((el) => {
        const id = (el.getAttribute('onclick').match(rx) || [])[1];
        let hay = '';
        if (isApps) { const a = appById.get(String(id)); if (a) { const lf = lifecycleOf(a); hay = [a.name, lf.fka, lf.successor, ...(a.functionIds || []).map(fnName)].join(' '); } }
        else { const f = fnById.get(String(id)); if (f) hay = [f.name, ...apps.filter((a) => (a.functionIds || []).some((m) => String(m && m.id ? m.id : m) === String(id))).map((a) => a.name)].join(' '); }
        hay = hay.toLowerCase();
        const ok = terms.every((t) => hay.includes(t));
        if (el.dataset.vsDisplay === undefined) el.dataset.vsDisplay = el.style.display || '';
        el.style.display = ok ? el.dataset.vsDisplay : 'none';
        total++; if (ok) shown++;
    });
    const c = document.getElementById('vault-search-count');
    if (c) c.textContent = terms.length ? `${shown} of ${total}` : '';
};


export function openVaultDeploymentModal(clientId) {
    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Deploy Master App</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        </div>
        <div class="modal-body">
            <div class="search-map-container">
                <input type="text" class="modal-input" 
                       placeholder="Click to view library or search apps..." 
                       onfocus="OL.filterMasterAppImport('${clientId}', '')"
                       oninput="OL.filterMasterAppImport('${clientId}', this.value)" 
                       autofocus>
                <div id="master-app-import-results" class="search-results-overlay"></div>
            </div>
        </div>
    `;
    openModal(html);
};

export function filterMasterAppImport(clientId, query) {
    const listEl = document.getElementById("master-app-import-results");
    if (!listEl) return;

    const q = (query || "").toLowerCase().trim();
    const client = state.clients[clientId];
    
    // 🛡️ Filter out apps already in the project
    const existingMasterIds = (client.projectData.localApps || []).map(a => String(a.masterRefId));
    
    const available = (state.master.apps || [])
        .filter(app => !existingMasterIds.includes(String(app.id)) && app.name.toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name));

    listEl.innerHTML = available.map(app => {
        // Resolve the specific icon for this app from the registry
        const iconName = OL.getRegistryIcon(app.type);

        return `
            <div class="search-result-item" style="display:flex; align-items:center; gap:10px;" 
                 onmousedown="OL.pushAppToClient('${app.id}', '${clientId}'); OL.closeModal();">
                <i data-lucide="${iconName}" style="width:14px; height:14px; color:var(--accent); opacity:0.7;"></i>
                <span style="font-size: 13px;">${esc(app.name)}</span>
            </div>
        `;
    }).join('') || `<div class="search-result-item muted">No new apps found.</div>`;

    // 🚀 THE TRIGGER: Since this list updates as you type, 
    // we must tell Lucide to scan the new HTML immediately.
    if (window.lucide) {
        window.lucide.createIcons();
    }
};

// CREATE NEW APP
export function promptAddApp(clientId) {
    const draftId = 'draft-app-' + Date.now();
    const draftApp = {
        id: draftId,
        name: "",
        notes: "",
        functionIds: [],
        capabilities: [],
        isDraft: true,
        originContext: 'project',
        clientId: clientId
    };
    OL.openAppModal(draftId, draftApp);
};

export function createMasterAppFromGrid() {
    const draftId = 'draft-vlt-' + Date.now();
    const draftApp = {
        id: draftId,
        name: "",
        notes: "",
        functionIds: [],
        capabilities: [],
        isDraft: true,
        originContext: 'vault'
    };
    OL.openAppModal(draftId, draftApp);
};

// 🚀 THE FIX: Added 'field' parameter (defaults to 'name' for the header input)
export function handleAppSave(id, value, field = 'name') {
    const cleanValue = value.trim();
    if (!cleanValue && field === 'name') return; 

    const isDraft = id.startsWith('draft-');
    const client = getActiveClient();

    if (isDraft) {
        const isVault = id.includes('-vlt-');
        const newId = (isVault ? 'master-app-' : 'local-app-') + Date.now();
        
        const newApp = {
            id: newId,
            name: field === 'name' ? cleanValue : "New App", 
            category: "", 
            monthlyCost: 0,
            // 🚀 Logic to handle if notes are entered before the name
            notes: field === 'notes' ? cleanValue : "",
            description: "",
            functionIds: [],
            capabilities: [],
            createdDate: new Date().toISOString()
        };

        if (isVault) {
            if (!state.master.apps) state.master.apps = [];
            state.master.apps.push(newApp);
        } else if (client) {
            if (!client.projectData.localApps) client.projectData.localApps = [];
            client.projectData.localApps.push(newApp);
        }

        OL.persist();
        OL.openAppModal(newId);
        OL.refreshActiveView(); 
        
    } else {
        // 🚀 THE CRITICAL CHANGE: Use the dynamic 'field' variable 
        // instead of the hardcoded string 'name'
        OL.updateAppMeta(id, field, cleanValue);
    }
};

// One collapsible section in the app window; the same look as the Features and Automation tabs.
const CHEV = '<i data-lucide="chevron-down" class="app-sec-chev" style="width:16px;height:16px;margin-left:auto;"></i>';
const appSec = (title, body, { open = true, right = '' } = {}) => `<details class="app-sec" ${open ? 'open' : ''}><summary><span class="app-sec-title">${title}</span>${right}${CHEV}</summary><div class="app-sec-body">${body}</div></details>`;
// ---- App lifecycle: closed, acquired, renamed (FKA). Kept on the master app; project copies read it from there. ----
const LIFE_LABEL = { closed: 'Closed', acquired: 'Acquired', renamed: 'Renamed' };
function lifecycleOf(app) {
    const own = app && app.lifecycle;
    if (own && own.status && own.status !== 'active') return own;
    const m = app && app.masterRefId ? (state.master.apps || []).find((a) => a.id === app.masterRefId) : null;
    return (m && m.lifecycle) || own || { status: 'active' };
}
function lifecyclePillHtml(app) {
    const l = lifecycleOf(app);
    if (!LIFE_LABEL[l.status]) return '';
    const extra = l.status === 'acquired' && l.successor ? ` by ${esc(l.successor)}` : l.status === 'renamed' && l.successor ? ` to ${esc(l.successor)}` : '';
    return `<span class="pill tiny" style="border:none;background:rgba(245,158,11,.18);color:#d97706;white-space:nowrap;">${LIFE_LABEL[l.status]}${extra}</span>`;
}
OL.saveAppLifecycle = function (appId, field, value) {
    const a = (state.master.apps || []).find((x) => String(x.id) === String(appId));
    if (!a) { alert('Only Master Vault apps can have a status. Open this app from the Master Vault.'); return; }
    a.lifecycle = { status: 'active', ...(a.lifecycle || {}) };
    a.lifecycle[field] = String(value || '').trim();
    OL.persist();
    openAppModal(appId);
};
function lifecycleSectionHtml(app) {
    const l = lifecycleOf(app);
    const vault = window.location.hash.startsWith('#/vault');
    if (!vault) {
        if (!LIFE_LABEL[l.status] && !l.fka) return '';
        return `<div class="card" style="padding:10px 14px;margin-bottom:12px;border-left:3px solid #d97706;"><div style="font-weight:700;font-size:13px;">${lifecyclePillHtml(app) || 'Status'}</div>
            ${l.fka ? `<div class="tiny muted" style="margin-top:4px;">Formerly known as ${esc(l.fka)}</div>` : ''}${l.date ? `<div class="tiny muted">${esc(l.date)}</div>` : ''}${l.note ? `<div class="tiny" style="margin-top:4px;white-space:pre-wrap;">${esc(l.note)}</div>` : ''}</div>`;
    }
    const f = (label, field, ph) => `<div style="flex:1;min-width:200px;"><div class="tiny muted" style="margin-bottom:3px;">${label}</div><input type="text" class="modal-input tiny" style="width:100%;box-sizing:border-box;text-align:left;" placeholder="${ph}" value="${esc(l[field] || '')}" onchange="OL.saveAppLifecycle('${esc(String(app.id))}', '${field}', this.value)"></div>`;
    return appSec('App Status', `
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
            <div style="flex:1;min-width:200px;"><div class="tiny muted" style="margin-bottom:3px;">Status</div>
                <select class="modal-input tiny" style="width:100%;" onchange="OL.saveAppLifecycle('${esc(String(app.id))}', 'status', this.value)">
                    ${[['active', 'Active'], ['closed', 'Closed (no longer exists)'], ['acquired', 'Acquired'], ['renamed', 'Renamed']].map(([v, t]) => `<option value="${v}" ${(l.status || 'active') === v ? 'selected' : ''}>${t}</option>`).join('')}
                </select></div>
            ${f('Acquired by / now called', 'successor', 'e.g. a company or new name')}
            ${f('Formerly known as (FKA)', 'fka', 'Previous name')}
            ${f('When', 'date', 'e.g. March 2025')}
        </div>
        <div class="tiny muted" style="margin-bottom:3px;">Notes</div>
        <textarea class="modal-textarea" rows="2" style="width:100%;box-sizing:border-box;" onblur="OL.saveAppLifecycle('${esc(String(app.id))}', 'note', this.value)">${esc(l.note || '')}</textarea>`, { open: l.status && l.status !== 'active' });
}
// The app's link: its own, or the linked master app's.
function appLinkOf(app) {
    if (app.loginUrl) return app.loginUrl;
    if (app.masterRefId) { const m = (state.master.apps || []).find((a) => a.id === app.masterRefId); if (m && m.loginUrl) return m.loginUrl; }
    return '';
}
function appHeadLinkHtml(app) {
    const url = appLinkOf(app);
    if (!url) return '';
    const safe = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    return `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer" class="btn tiny soft" title="Open ${esc(app.name || 'the app')} in a new tab" style="display:inline-flex;align-items:center;padding:6px 8px;"><i data-lucide="square-arrow-out-up-right" style="width:15px;height:15px;"></i></a>
        <button type="button" class="btn tiny soft" title="Edit the link" style="padding:6px 8px;" onclick="OL.editAppLink('${esc(String(app.id))}')"><i data-lucide="pencil" style="width:13px;height:13px;"></i></button>`;
}
OL.editAppLink = function (appId) {
    const app = appForFeatures(appId);
    const cur = app.loginUrl || appLinkOf(app);
    const v = window.prompt('App link (leave empty to remove it):', cur);
    if (v === null) return;
    const val = v.trim();
    if (val && !/^https?:\/\/\S+\.\S+/i.test(val)) { alert('That does not look like a web address. Start it with https://'); return; }
    app.loginUrl = val;
    OL.persist();
    openAppModal(appId);
};
export function updateAppMeta(appId, field, value) {
    const client = getActiveClient();
    let app = state.master.apps.find(a => String(a.id) === String(appId));
    
    if (!app && client) {
        app = client.projectData.localApps.find(a => String(a.id) === String(appId));
    }

    if (app) {
        const cleanValue = value.trim();
        
        // 1. Only update if the value actually changed
        if (app[field] === cleanValue) return;

        // 2. Update the data
        app[field] = (field === 'monthlyCost') ? parseFloat(cleanValue) || 0 : cleanValue;
        
        // 3. Persist to Firebase (Silent)
        OL.persist();
        if (field === 'loginUrl' && cleanValue) { openAppModal(appId); return; }   // the box gives way to the header icon
        
        // 🚀 THE SURGICAL FIX: 
        // Manually update the card title in the background grid if the name changed.
        // We DO NOT call OL.refreshActiveView() here.
        if (field === 'name') {
            const cardTitles = document.querySelectorAll(`.app-card-title-${appId}`);
            cardTitles.forEach(el => el.innerText = cleanValue);
        }
        
        console.log(`✅ App ${field} updated for: ${app.name}`);
    }
};

// RENDER APPS MODAL
// The app window has two tabs: Details (everything it always showed) and Features (what the app can do, in the same
// name / category / description form as the Analysis matrix features).
const appTabOf = (id, canTab = true) => { const t = canTab && OL._appTabs ? OL._appTabs[id] : ''; return t === 'features' || t === 'capabilities' || t === 'limitations' || t === 'howto' || (t === 'errors' && !window.IS_GUEST && window.location.hash.startsWith('#/vault')) ? t : 'details'; };
// The app's intel (and, in a project, system access) belong to the Details tab only.
// System access and credentials are for a client's project only, never the Master Vault view.
const appModalTail = (app, appId) => {
    if (appTabOf(appId, !String(appId).startsWith('draft-')) !== 'details') return '';
    const access = window.location.hash.startsWith('#/vault') ? '' : OL.renderAccessSection(appId, 'app');
    return `${access}\n            <div id="app-intel-section"></div>`;
};
export function renderAppModalInnerContent(app, client) {
    const canTab = !String(app.id).startsWith('draft-');
    const tab = appTabOf(app.id, canTab);
    const strip = canTab ? `<div style="display:flex;gap:20px;border-bottom:1px solid var(--line);margin-bottom:16px;">
        ${[['details', 'Details'], ['capabilities', 'Automation'], ['features', 'Features'], ['limitations', 'Limitations'], ['howto', 'How-To Guides'], ...(window.IS_GUEST || !window.location.hash.startsWith('#/vault') ? [] : [['errors', 'Errors']])].map(([k, label]) => `<div onclick="OL.appTab('${esc(String(app.id))}','${k}')"
            style="padding:8px 2px;font-size:13px;cursor:pointer;border-bottom:2px solid ${tab === k ? 'var(--accent)' : 'transparent'};color:${tab === k ? 'var(--accent)' : 'var(--text-muted)'};font-weight:${tab === k ? '600' : '400'};">${label}</div>`).join('')}</div>` : '';
    return strip + (tab === 'features' ? renderAppFeaturesPane(app) : tab === 'capabilities' ? renderAppCapabilitiesPane(app) : tab === 'limitations' ? `${APP_SEC_CSS}<div id="app-limits"></div>` : tab === 'errors' ? `${APP_SEC_CSS}<div id="app-errors"></div>` : tab === 'howto' ? renderAppGuidesPane(app, client) : renderAppDetailsContent(app, client));
}
OL.appTab = function (appId, tab) {
    OL._appTabs = OL._appTabs || {};
    OL._appTabs[appId] = tab;
    openAppModal(appId);
};

// The features list belongs to the master app. A project's copy shows the master's list and cannot change it.
function featureOwner(app) {
    if (app.masterRefId) {
        const m = (state.master.apps || []).find((a) => a.id === app.masterRefId);
        if (!m) throw new Error('The master app this one is linked to could not be found.');
        return { owner: m, readOnly: true };
    }
    return { owner: app, readOnly: false };
}
// Which price tiers a feature comes with. No tiers ticked (or none on the feature) means every tier.
const tierNames = (owner) => (owner.pricingTiers || []).map((t) => t && t.name).filter(Boolean);
function tierChips(owner, f, readOnly) {
    const names = tierNames(owner);
    if (!names.length) return '';
    const on = Array.isArray(f.tiers) && f.tiers.length ? f.tiers : null;
    if (readOnly) return `<div class="tiny muted" style="margin-top:2px;">${on ? `Tiers: ${esc(on.join(', '))}` : 'All tiers'}</div>`;
    return `<div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;margin-top:3px;"><span class="tiny muted">${on ? 'Tiers:' : 'All tiers:'}</span>${names.map((n) => {
        const included = !on || on.includes(n);
        return `<span class="pill tiny ${on && included ? '' : 'soft'}" style="cursor:pointer;${on && included ? 'background:var(--accent);color:#fff;' : on ? 'opacity:.55;' : ''}" onclick="OL.toggleFeatureTier('${esc(String(owner.id))}','${esc(String(f.id))}','${esc(n).replace(/'/g, "\\'")}')">${esc(n)}</span>`;
    }).join('')}</div>`;
}
OL.toggleFeatureTier = async function (ownerId, featId, tier) {
    const owner = (state.master.apps || []).find((a) => String(a.id) === String(ownerId)) || (getActiveClient()?.projectData?.localApps || []).find((a) => String(a.id) === String(ownerId));
    const f = owner && (owner.features || []).find((x) => String(x.id) === String(featId));
    if (!f) throw new Error('That feature could not be found.');
    const all = tierNames(owner);
    await updateAndSync(() => {
        // Clicking a tier on an "all tiers" feature narrows it to that tier alone; clicking again adds or removes tiers.
        let cur = Array.isArray(f.tiers) && f.tiers.length ? f.tiers.slice() : null;
        if (!cur) cur = [tier];
        else cur = cur.includes(tier) ? cur.filter((t) => t !== tier) : [...cur, tier];
        f.tiers = cur.length === 0 || all.every((t) => cur.includes(t)) ? [] : cur;
    });
    openAppModal(ownerId);
};
function renderAppFeaturesPane(app) {
    const { owner, readOnly } = featureOwner(app);
    const list = Array.isArray(owner.features) ? owner.features : [];
    const aid = esc(String(app.id));
    // Intel that was promoted to a feature is shown under it. Load the library once if some feature points at an entry.
    const linked = list.some((f) => (f.intelIds || []).length);
    if (linked && OL.intelState && !OL.intelState.loaded && !OL._featIntelLoading && typeof OL.loadIntel === 'function') {
        OL._featIntelLoading = true;
        OL.loadIntel().then(() => { OL._featIntelLoading = false; if (appTabOf(app.id) === 'features') openAppModal(app.id); }, (e) => { OL._featIntelLoading = false; console.error('Intel load failed:', e); });
    }
    const intelFor = (f) => (f.intelIds || []).map((id) => (OL.intelState?.rows || []).find((r) => String(r.id) === String(id))).filter(Boolean);
    // Categories in the order of the master functions list (then the analysis-only ones); features A to Z inside each.
    const order = OL.featureCategoryOptions().map((c) => c.toLowerCase());
    const rank = (c) => { const i = order.indexOf(String(c).toLowerCase()); return i < 0 ? 9999 : i; };
    const cats = [...new Set(list.map((f) => f.category || 'General'))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const closed = (OL._featClosed = OL._featClosed || new Set());
    const rows = cats.map((c) => {
        const items = list.filter((f) => (f.category || 'General') === c).sort((x, y) => String(x.name).localeCompare(String(y.name)));
        const key = `${app.id}|${c}`;
        return `
        <details class="app-sec" ${closed.has(key) ? '' : 'open'} ontoggle="OL._featToggle(this, '${esc(key).replace(/'/g, "\\'")}')">
            <summary>
                <span class="app-sec-title">${esc(c)}</span><span class="pill tiny soft">${items.length}</span>
                <i data-lucide="chevron-down" class="app-sec-chev" style="width:16px;height:16px;margin-left:auto;"></i>
            </summary>
            <div style="padding:2px 14px 8px;">
            ${items.map((f) => `
                <div style="padding:9px 0;border-top:1px solid var(--line);">
                    <div style="display:flex;gap:10px;align-items:flex-start;">
                        <div style="flex:1;min-width:0;"><div style="font-size:14px;font-weight:600;">${esc(f.name)}${f.addOn ? ` <span class="pill tiny" style="font-size:10px;vertical-align:middle;color:#b45309;border:1px solid #f59e0b;background:rgba(245,158,11,0.10);">Add-on${f.addOnNote ? ' · ' + esc(f.addOnNote) : ''}</span>` : ''}</div>${f.description ? `<div class="tiny muted">${esc(f.description)}</div>` : ''}</div>
                        ${readOnly ? '' : `<button class="btn tiny soft" onclick="OL.removeAppFeature('${aid}','${esc(String(f.id))}')" title="Remove"><i data-lucide="x" style="width:11px;height:11px;"></i></button>`}
                    </div>
                    ${readOnly ? '' : `<div style="margin-top:6px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
                        <label style="display:inline-flex !important;align-items:center;gap:6px;margin:0 !important;font-size:12px;cursor:pointer;"><input type="checkbox" ${f.addOn ? 'checked' : ''} style="width:auto !important;" onchange="OL.setFeatureAddOn('${aid}','${esc(String(f.id))}', this.checked)"> Add-on (costs extra, not part of the plan)</label>
                        ${f.addOn ? `<input class="modal-input tiny" style="width:220px;" aria-label="Add-on price or note" placeholder="Price or note, e.g. $10/user/mo" value="${esc(f.addOnNote || '')}" onchange="OL.setFeatureAddOnNote('${aid}','${esc(String(f.id))}', this.value)">` : ''}</div>`}
                    ${tierChips(owner, f, readOnly) ? `<div style="margin-top:6px;">${tierChips(owner, f, readOnly)}</div>` : ''}
                    ${intelFor(f).length ? `<details style="margin:8px 0 2px 14px;"><summary class="tiny muted bold" style="cursor:pointer;">Intel (${intelFor(f).length})</summary><div style="margin-top:6px;display:grid;gap:8px;">${intelFor(f).map((r) => OL.renderIntelCard(r, { readOnly: true })).join('')}</div></details>` : ''}
                </div>`).join('')}
            </div>
        </details>`;
    }).join('');
    const addForm = readOnly ? '' : `
        <details class="app-sec" style="border-style:dashed;" open>
            <summary><span class="app-sec-title">+ Add a feature</span><i data-lucide="chevron-down" class="app-sec-chev" style="width:16px;height:16px;margin-left:auto;"></i></summary>
            <div style="padding:4px 14px 14px;">
                <div style="display:grid;grid-template-columns:2fr 1fr;gap:8px;">
                    <input id="app-feat-name" class="modal-input tiny" style="width:100%;box-sizing:border-box;" placeholder="Feature name">
                    ${OL.featureCategorySelect('app-feat-cat', '')}
                </div>
                <div style="text-align:right;margin-top:4px;"><a class="tiny" style="cursor:pointer;color:var(--accent);" onclick="OL.openMergeCategories()">Merge similar categories</a></div>
                <textarea id="app-feat-desc" class="modal-input tiny" rows="2" style="width:100%;box-sizing:border-box;margin-top:8px;" placeholder="Description (optional)"></textarea>
                <div style="margin-top:8px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                    <label style="display:inline-flex !important;align-items:center;gap:6px;margin:0 !important;font-size:12px;cursor:pointer;"><input type="checkbox" id="app-feat-addon" style="width:auto !important;"> Add-on (costs extra, not part of the plan)</label>
                    <input id="app-feat-addon-note" class="modal-input tiny" style="width:220px;" aria-label="Add-on price or note" placeholder="Price or note, e.g. $10/user/mo">
                </div>
                ${tierNames(owner).length ? `<div style="margin-top:8px;" class="tiny muted">Included in (tick none for all tiers): ${tierNames(owner).map((n) => `<label style="display:inline-flex !important;align-items:center;gap:4px;margin:0 10px 0 6px !important;"><input type="checkbox" class="app-feat-tier" value="${esc(n)}">${esc(n)}</label>`).join('')}</div>` : ''}
                <div style="display:flex;justify-content:flex-end;margin-top:8px;"><button class="btn small primary" onclick="OL.addAppFeature('${aid}')">Add feature</button></div>
            </div>
        </details>`;
    // The comparison matrices this app is scored in, as small cards that open the matrix.
    const matrices = (state.master.analyses || []).filter((m) => (m.apps || []).some((a) => String(a.id) === String(owner.id) || String(a.id) === String(app.id) || a.name === owner.name));
    const matrixCards = `<div style="margin-bottom:16px;">
        <div class="app-sec-title" style="margin-bottom:8px;">Featured In Analysis Matrices</div>
        ${matrices.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px;">${matrices.map((m) => `
            <div class="card is-clickable" style="padding:10px 12px;" onclick="OL.openAnalysisMatrix('${esc(String(m.id))}')">
                <div style="display:flex;align-items:center;gap:8px;"><i data-lucide="table-2" style="width:14px;height:14px;color:var(--accent);flex-shrink:0;"></i><div style="font-size:13px;font-weight:600;min-width:0;overflow-wrap:anywhere;">${esc(m.name)}</div></div>
                <div class="tiny muted" style="margin-top:4px;">${(m.apps || []).length} apps &middot; ${(m.features || []).length} features</div>
            </div>`).join('')}</div>` : '<div class="tiny muted italic">Not in any analysis matrix yet.</div>'}
    </div>`;
    return `${APP_SEC_CSS}
        ${matrixCards}
        ${readOnly ? '<div class="tiny muted" style="margin-bottom:10px;">These come from the Master Vault app. Edit them there.</div>' : ''}
        ${addForm}
        ${rows || '<div class="tiny muted" style="margin-bottom:12px;">No features listed yet.</div>'}`;
}
// Collapsible section headers shared by the Features and Capabilities tabs.
const APP_SEC_CSS = '';   // the section styles live in style.css
// ---- Capabilities tab: Triggers and Actions, each marked Native, Zapier, MCP or Other (a name you type) ----
const CAP_PLATFORMS = ['Native', 'Zapier', 'MCP', 'Other'];
const capKind = (c) => (c && c.type === 'Trigger' ? 'Trigger' : 'Action');
// A project's copy of a master app shows the master's list (read-only) and its own local list (editable).
function capLists(app) {
    if (app.masterRefId) {
        const m = (state.master.apps || []).find((a) => a.id === app.masterRefId);
        if (!m) throw new Error('The master app this one is linked to could not be found.');
        return [{ label: 'From the Master Vault', list: m.capabilities || [], editable: false }, { label: 'Local to this project', list: app.capabilities || [], editable: true }];
    }
    return [{ label: '', list: app.capabilities || [], editable: true }];
}
function capRow(app, c, idx, editable) {
    const aid = esc(String(app.id));
    const plat = CAP_PLATFORMS.includes(c.platform) ? c.platform : '';
    const where = plat === 'Other' && c.platformOther ? `Other: ${c.platformOther}` : plat;
    if (!editable) return `<div style="display:flex;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--line);"><div style="flex:1;font-size:14px;">${esc(c.name)}</div><span class="pill tiny soft">${esc(where || 'Platform not set')}</span></div>`;
    return `<div style="display:flex;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--line);">
        <div style="flex:1;min-width:0;font-size:14px;">${esc(c.name)}</div>
        <select class="modal-input tiny" style="width:130px;" onchange="OL.setCapPlatform('${aid}', ${idx}, this.value)">
            <option value="" ${plat ? '' : 'selected'}>Platform?</option>${CAP_PLATFORMS.map((p) => `<option ${plat === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
        ${plat === 'Other' ? `<input class="modal-input tiny" style="width:150px;" placeholder="Which platform?" value="${esc(c.platformOther || '')}" onchange="OL.setCapOther('${aid}', ${idx}, this.value)">` : ''}
        <button class="btn tiny soft" onclick="OL.removeAppCap('${aid}', ${idx})" title="Remove"><i data-lucide="x" style="width:11px;height:11px;"></i></button>
    </div>`;
}
function renderAppGuidesPane(app, client) {
    const guides = (OL.masterGuidesFor ? OL.masterGuidesFor(client) : (state.master.howToLibrary || [])).filter((ht) => (ht.appIds || []).includes(app.id));
    if (!guides.length) return '<div class="tiny muted italic">No how-to guides are linked to this app.</div>';
    return `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px;">${guides.map((g) => `
        <div class="card is-clickable" style="padding:12px 14px;" onclick="OL.openGuideEditor('${esc(String(g.id))}')">
            <div style="display:flex;align-items:center;gap:8px;"><i data-lucide="book-open" style="width:14px;height:14px;color:var(--accent);flex-shrink:0;"></i><div style="font-size:13px;font-weight:600;min-width:0;overflow-wrap:anywhere;">${esc(g.name)}</div></div>
            ${g.description ? `<div class="tiny muted" style="margin-top:4px;">${esc(String(g.description).slice(0, 140))}</div>` : ''}
        </div>`).join('')}</div>`;
}
function renderAppCapabilitiesPane(app) {
    const lists = capLists(app);
    const editable = lists.find((l) => l.editable);
    const section = (title, kind) => {
        const body = lists.map((l) => {
            const items = l.list.map((c, idx) => ({ c, idx })).filter((x) => capKind(x.c) === kind);
            if (!items.length) return '';
            return `${l.label ? `<div class="tiny muted bold" style="margin:6px 0 0;">${esc(l.label)}</div>` : ''}${items.map((x) => capRow(app, x.c, x.idx, l.editable)).join('')}`;
        }).join('');
        const n = lists.reduce((t, l) => t + l.list.filter((c) => capKind(c) === kind).length, 0);
        return `<details class="app-sec" open><summary><span class="app-sec-title">${title}</span><span class="pill tiny soft">${n}</span><i data-lucide="chevron-down" class="app-sec-chev" style="width:16px;height:16px;margin-left:auto;"></i></summary>
            <div style="padding:2px 14px 8px;">${body || `<div class="tiny muted" style="padding:8px 0;">None listed.</div>`}</div></details>`;
    };
    const aid = esc(String(app.id));
    const form = editable ? `
        <details class="app-sec" style="border-style:dashed;" open><summary><span class="app-sec-title">+ Add a trigger or action</span><i data-lucide="chevron-down" class="app-sec-chev" style="width:16px;height:16px;margin-left:auto;"></i></summary>
            <div style="padding:4px 14px 14px;">
                <div style="display:grid;grid-template-columns:2fr 1fr 1fr;gap:8px;">
                    <input id="app-cap-name" class="modal-input tiny" style="width:100%;box-sizing:border-box;" placeholder="Name, e.g. New Contact">
                    <select id="app-cap-type" class="modal-input tiny"><option>Trigger</option><option>Action</option></select>
                    <select id="app-cap-plat" class="modal-input tiny" onchange="document.getElementById('app-cap-other').style.display = this.value === 'Other' ? '' : 'none'">${CAP_PLATFORMS.map((p) => `<option>${p}</option>`).join('')}</select>
                </div>
                <input id="app-cap-other" class="modal-input tiny" style="display:none;width:100%;box-sizing:border-box;margin-top:8px;" placeholder="Which platform?">
                <div style="display:flex;justify-content:flex-end;margin-top:8px;"><button class="btn small primary" onclick="OL.addAppCap('${aid}')">Add</button></div>
            </div></details>` : '';
    return `${APP_SEC_CSS}${form}${section('Triggers', 'Trigger')}${section('Actions', 'Action')}`;
}
function localCaps(appId) {
    const app = appForFeatures(appId);
    if (!Array.isArray(app.capabilities)) app.capabilities = [];
    return app;
}
OL.addAppCap = async function (appId) {
    const name = document.getElementById('app-cap-name')?.value.trim();
    if (!name) { alert('Give it a name.'); return; }
    const type = document.getElementById('app-cap-type')?.value === 'Trigger' ? 'Trigger' : 'Action';
    const platform = document.getElementById('app-cap-plat')?.value || '';
    const other = document.getElementById('app-cap-other')?.value.trim() || '';
    if (platform === 'Other' && !other) { alert('Say which platform "Other" is.'); return; }
    const app = localCaps(appId);
    if (app.capabilities.some((c) => String(c.name).toLowerCase() === name.toLowerCase() && capKind(c) === type)) { alert('That is already listed.'); return; }
    await updateAndSync(() => { app.capabilities.push({ name, type, platform, ...(platform === 'Other' ? { platformOther: other } : {}) }); });
    openAppModal(appId);
};
OL.setCapPlatform = async function (appId, idx, value) {
    const app = localCaps(appId); const c = app.capabilities[idx];
    if (!c) throw new Error('That capability could not be found.');
    await updateAndSync(() => { c.platform = value; if (value !== 'Other') delete c.platformOther; });
    openAppModal(appId);
};
OL.setCapOther = async function (appId, idx, value) {
    const app = localCaps(appId); const c = app.capabilities[idx];
    if (!c) throw new Error('That capability could not be found.');
    await updateAndSync(() => { c.platformOther = String(value || '').trim(); });
};
OL.removeAppCap = async function (appId, idx) {
    const app = localCaps(appId);
    if (!app.capabilities[idx]) throw new Error('That capability could not be found.');
    await updateAndSync(() => { app.capabilities.splice(idx, 1); });
    openAppModal(appId);
};
OL._featToggle = function (el, key) {
    const closed = (OL._featClosed = OL._featClosed || new Set());
    if (el.open) closed.delete(key); else closed.add(key);
};
// Categories for a feature: every master function first, then any other category used in the analysis sheets.
OL.featureCategoryOptions = function () {
    const seen = new Set(), out = [];
    const add = (n) => { const t = String(n || '').trim(), k = t.toLowerCase(); if (t && !seen.has(k)) { seen.add(k); out.push(t); } };
    (state.master.functions || []).forEach((f) => add(f.name));
    const client = getActiveClient();
    const analyses = [...(state.master.analyses || []), ...(client?.projectData?.localAnalyses || [])];
    const extra = [];
    analyses.forEach((a) => (a.features || []).forEach((f) => { if (f && f.category) extra.push(f.category); }));
    extra.sort((a, b) => a.localeCompare(b)).forEach(add);
    return out;
};
OL.featureCategorySelect = function (id, current, onchange, style) {
    const opts = OL.featureCategoryOptions();
    const cur = String(current || '').trim();
    if (cur && !opts.some((o) => o.toLowerCase() === cur.toLowerCase())) opts.push(cur);
    return `<select ${id ? `id="${id}"` : ''} class="modal-input tiny" style="${style || 'width:100%;box-sizing:border-box;'}" ${onchange ? `onchange="${onchange}"` : ''}>
        <option value="" ${cur ? '' : 'selected'}>Choose a category</option>
        ${opts.map((o) => `<option value="${esc(o)}" ${o.toLowerCase() === cur.toLowerCase() ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
};
// ---- Merge categories: every feature in the master vault, master analyses and this project's local copies moves to one name ----
function categoryHolders() {
    const client = getActiveClient();
    return [...(state.master.apps || []), ...(client?.projectData?.localApps || []), ...(state.master.analyses || []), ...(client?.projectData?.localAnalyses || [])];
}
function categoryCounts() {
    const counts = new Map();
    categoryHolders().forEach((h) => (h.features || []).forEach((f) => { const c = String(f.category || '').trim(); if (c) counts.set(c, (counts.get(c) || 0) + 1); }));
    OL.featureCategoryOptions().forEach((c) => { if (!counts.has(c)) counts.set(c, 0); });
    return counts;
}
// Categories that look like the same thing: same words once punctuation, "and" and plurals are ignored, or one contains the other's words.
function similarCategories(names) {
    const key = (n) => featureKey(n).split(' ').filter(Boolean);
    const out = [];
    for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) {
        const a = key(names[i]), b = key(names[j]);
        if (!a.length || !b.length) continue;
        const shared = a.filter((w) => b.includes(w)).length;
        if (shared && shared >= Math.min(a.length, b.length)) out.push([names[i], names[j]]);
    }
    return out;
}
OL.openMergeCategories = function () {
    const counts = categoryCounts();
    const names = [...counts.keys()].sort((a, b) => a.localeCompare(b));
    const opt = (n) => `<option value="${esc(n)}">${esc(n)} (${counts.get(n)} feature${counts.get(n) === 1 ? '' : 's'})</option>`;
    const pairs = similarCategories(names);
    window.openModal(`
        <div class="modal-head">
            <div class="modal-title-text">Merge categories</div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body" style="width:100%;max-width:none;box-sizing:border-box;">
            <div class="tiny muted" style="margin-bottom:10px;">Every feature in the Master Vault, the analysis matrices and this project's own apps moves from the first category to the second. The first name disappears from the list.</div>
            ${pairs.length ? `<div style="margin-bottom:12px;"><div class="tiny muted bold" style="margin-bottom:6px;">These look alike (click to fill in)</div><div style="display:flex;flex-wrap:wrap;gap:6px;">${pairs.map(([a, b]) => `<button class="btn small soft" onclick="OL.fillMerge(this.dataset.a, this.dataset.b)" data-a="${esc(a)}" data-b="${esc(b)}">${esc(a)} &rarr; ${esc(b)}</button>`).join('')}</div></div>` : '<div class="tiny muted" style="margin-bottom:12px;">No categories look alike right now.</div>'}
            <div style="display:grid;grid-template-columns:1fr auto 1fr;gap:10px;align-items:center;">
                <select id="cat-merge-from" class="modal-input tiny" style="width:100%;box-sizing:border-box;"><option value="">Merge this category</option>${names.map(opt).join('')}</select>
                <span class="muted">into</span>
                <select id="cat-merge-into" class="modal-input tiny" style="width:100%;box-sizing:border-box;"><option value="">This category</option>${names.map(opt).join('')}</select>
            </div>
            <div style="display:flex;justify-content:flex-end;margin-top:12px;"><button class="btn small primary" onclick="OL.mergeCategories()">Merge</button></div>
        </div>`);
};
OL.fillMerge = function (from, into) {
    document.getElementById('cat-merge-from').value = from;
    document.getElementById('cat-merge-into').value = into;
};
OL.mergeCategories = async function () {
    const from = document.getElementById('cat-merge-from')?.value;
    const into = document.getElementById('cat-merge-into')?.value;
    if (!from || !into) { alert('Choose both categories.'); return; }
    if (from === into) { alert('Choose two different categories.'); return; }
    const hit = categoryHolders().flatMap((h) => (h.features || []).filter((f) => String(f.category || '').trim() === from));
    // A master function with this name keeps showing in the list; only feature data can move.
    const isFunction = (state.master.functions || []).some((f) => String(f.name || '').trim() === from);
    if (!hit.length && !isFunction) throw new Error(`No features use "${from}".`);
    if (!confirm(`Move ${hit.length} feature${hit.length === 1 ? '' : 's'} from "${from}" to "${into}"?${isFunction ? `\n\n"${from}" is also a master function name, so it will still appear in the category list.` : ''}`)) return;
    await updateAndSync(() => { hit.forEach((f) => { f.category = into; }); });
    const left = categoryHolders().flatMap((h) => (h.features || []).filter((f) => String(f.category || '').trim() === from)).length;
    if (left) throw new Error(`${left} feature(s) could not be moved. Nothing was reported as done; try again.`);
    OL.closeModal();
    alert(`Moved ${hit.length} feature${hit.length === 1 ? '' : 's'} to "${into}". Reopen the app to see it.`);
};
function appForFeatures(appId) {
    const client = getActiveClient();
    const app = (state.master.apps || []).find((a) => String(a.id) === String(appId)) || (client?.projectData?.localApps || []).find((a) => String(a.id) === String(appId));
    if (!app) throw new Error('That app could not be found.');
    return app;
}
OL.addAppFeature = async function (appId) {
    const name = document.getElementById('app-feat-name')?.value.trim();
    if (!name) { alert('Give the feature a name.'); return; }
    const category = document.getElementById('app-feat-cat')?.value.trim();
    if (!category) { alert('Choose a category.'); return; }
    const description = document.getElementById('app-feat-desc')?.value.trim() || '';
    const { owner, readOnly } = featureOwner(appForFeatures(appId));
    if (readOnly) { alert('Edit this in the Master Vault.'); return; }
    // Same feature under a different spelling or category counts as a duplicate (case, punctuation, "&" vs "and", plurals).
    const same = (owner.features || []).find((f) => featureKey(f.name) === featureKey(name));
    if (same) { alert(`"${same.name}" is already listed under ${same.category || 'General'}. Edit that one instead of adding it again.`); return; }
    const addOn = !!document.getElementById('app-feat-addon')?.checked;
    const addOnNote = addOn ? (document.getElementById('app-feat-addon-note')?.value.trim() || '') : '';
    const ticked = [...document.querySelectorAll('.app-feat-tier:checked')].map((b) => b.value);
    const tiers = ticked.length === tierNames(owner).length ? [] : ticked;
    await updateAndSync(() => {
        if (!Array.isArray(owner.features)) owner.features = [];
        owner.features.push({ id: 'feat-' + Date.now() + Math.random().toString(36).slice(2, 7), name, category, description, tiers, ...(addOn ? { addOn: true, ...(addOnNote ? { addOnNote } : {}) } : {}) });
    });
    openAppModal(appId);
};
// A name reduced to its meaning, so "Email & SMS", "email and sms" and "Emails/SMS" compare equal.
export const featureKey = (s) => String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\b(and|the|of|for)\b/g, ' ')
    .split(/\s+/).filter(Boolean).map((w) => w.replace(/ies$/, 'y').replace(/s$/, '')).sort().join(' ');
OL.setFeatureAddOn = async function (appId, featId, on) {
    const { owner, readOnly } = featureOwner(appForFeatures(appId));
    if (readOnly) throw new Error('Edit this in the Master Vault.');
    const f = (owner.features || []).find((x) => String(x.id) === String(featId));
    if (!f) throw new Error('That feature could not be found.');
    await updateAndSync(() => { if (on) f.addOn = true; else { delete f.addOn; delete f.addOnNote; } });
    openAppModal(appId);
};
OL.setFeatureAddOnNote = async function (appId, featId, value) {
    const { owner, readOnly } = featureOwner(appForFeatures(appId));
    if (readOnly) throw new Error('Edit this in the Master Vault.');
    const f = (owner.features || []).find((x) => String(x.id) === String(featId));
    if (!f || !f.addOn) throw new Error('Mark the feature as an add-on first.');
    const v = String(value || '').trim();
    await updateAndSync(() => { if (v) f.addOnNote = v; else delete f.addOnNote; });
    openAppModal(appId);
};
OL.removeAppFeature = async function (appId, featId) {
    const { owner, readOnly } = featureOwner(appForFeatures(appId));
    if (readOnly) { alert('Edit this in the Master Vault.'); return; }
    await updateAndSync(() => { owner.features = (owner.features || []).filter((f) => String(f.id) !== String(featId)); });
    openAppModal(appId);
};

// Pricing tiers as read-only text, with a way to tell us what differs. Only the Master Vault edits the tiers themselves.
function tiersReadOnlyHtml(app, tiers) {
    const aid = esc(String(app.id));
    return `<div style="margin-top:6px;">
        ${tiers.length ? tiers.map((t) => `<div style="display:flex;gap:10px;align-items:baseline;padding:5px 0;border-bottom:1px solid var(--line);"><div style="flex:1;font-size:13px;">${esc(t.name)}</div><div style="font-size:13px;font-weight:600;">$${esc(String(t.price))}</div>${t.notes ? `<div class="tiny muted" style="flex:2;">${esc(t.notes)}</div>` : ''}</div>`).join('') : '<div class="tiny muted italic">No pricing tiers listed yet.</div>'}
        <button type="button" class="btn tiny soft full-width" style="border-style:dashed;margin-top:10px;" onclick="OL.suggestPricingUpdate('${aid}')">Suggest an update</button></div>`;
}
// "Suggest an update" on a project's pricing: the person describes what differs; it becomes a task for Anthony, due tomorrow.
OL.suggestPricingUpdate = function (appId) {
    const app = appForFeatures(appId);
    OL._pricingSuggestApp = appId;
    window.openModal(`
        <div class="modal-head">
            <div class="modal-title-text">Suggest a pricing update: ${esc(app.name || 'App')}</div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body" style="width:100%;max-width:none;box-sizing:border-box;">
            <label class="tiny muted bold" style="display:block;margin-bottom:4px;">What is different from the pricing we have? *</label>
            <textarea id="pricing-suggest-note" class="modal-input" rows="8" style="display:block;width:100%;box-sizing:border-box;text-align:left;font-size:13px;padding:8px 10px;border-radius:8px;line-height:1.45;font-family:inherit;resize:vertical;" placeholder="For example: their Pro plan is $24 a month on annual billing, and there is a new Business tier at $40."></textarea>
            <div class="tiny muted" style="margin-top:6px;">This creates a task for Anthony, due tomorrow, to review it. The tiers shown here are not changed until we accept it.</div>
            <div style="display:flex;justify-content:flex-end;margin-top:12px;"><button id="pricing-suggest-save" class="btn small primary" onclick="OL.savePricingSuggestion()" style="font-weight:bold;padding:8px 18px;">Send suggestion</button></div>
        </div>`);
    setTimeout(() => document.getElementById('pricing-suggest-note')?.focus(), 0);
};
OL.savePricingSuggestion = async function () {
    const note = document.getElementById('pricing-suggest-note')?.value.trim();
    if (!note) { alert('Describe what is different.'); return; }
    const btn = document.getElementById('pricing-suggest-save');
    if (btn) btn.disabled = true;
    try {
        const app = appForFeatures(OL._pricingSuggestApp);
        const team = state.master?.sphynxTeam || [];
        const anthony = team.find((m) => String(m.name || '').trim().toLowerCase() === 'anthony') || team.find((m) => String(m.name || '').trim().split(/\s+/)[0].toLowerCase() === 'anthony');
        if (!anthony) throw new Error('Anthony is not on the Sphynx team list, so the task could not be assigned to him.');
        const client = getActiveClient();
        const home = (client && client.projectData && !window.location.hash.startsWith('#/vault')) ? client : OL.ensureGeneralProject();
        if (!home || !home.id) throw new Error('There is no project to put the task in.');
        const d = new Date(); d.setDate(d.getDate() + 1);
        const title = 'Review Pricing Update Request';
        const description = [`App: ${app.name}`, client && home === client ? `Project: ${client.meta?.name || 'Unnamed'}` : '', '', note].filter((x, i) => x || i === 2).join('\n');
        let made = false;
        await updateAndSync(() => {
            const c = state.clients[home.id];
            if (!c) throw new Error('The project could not be found.');
            if (!c.projectData) c.projectData = {};
            if (!c.projectData.clientTasks) c.projectData.clientTasks = [];
            c.projectData.clientTasks.unshift({
                id: 'id_' + Math.random().toString(36).slice(2, 10), title, name: title, description,
                status: 'Pending Sphynx Action', assignee: anthony.name, dueDate: OL.localDateStr(d),
                isClientTask: OL.computeIsClientTask(anthony.name), loggedHours: 0,
                createdAt: new Date().toISOString(), createdBy: 'pricing-suggestion', relatedAppId: String(app.id),
            });
            made = true;
        }, home.id);
        if (!made) throw new Error('The task was not created.');
        OL.closeModal();
        if (typeof OL.showToast === 'function') OL.showToast('Sent to Anthony for review');
    } catch (err) {
        if (btn) btn.disabled = false;
        alert(`Could not send the suggestion: ${err.message || err}`);
    }
};

function renderAppDetailsContent(app, client) {
    const isVaultRoute = window.location.hash.startsWith('#/vault');
    const isLinkedToMaster = !!app.masterRefId;
    const linkedGuides = (OL.masterGuidesFor ? OL.masterGuidesFor(client) : (state.master.howToLibrary || [])).filter(ht => (ht.appIds || []).includes(app.id));

    const isMasterCard = isVaultRoute || app.id.startsWith('master-');
    const showAddButton = !isVaultRoute || (isVaultRoute && app.id.startsWith('master-'));

    const allFunctions = client 
    ? [...(state.master.functions || []), ...(client.projectData.localFunctions || [])]
    : (state.master.functions || []);

    const projectSharedIds = client ? (client.sharedMasterIds || []) : [];
    const projectLocalIds = client ? (client.projectData.localFunctions || []).map(f => String(f.id)) : [];

    const sortedMappings = OL.sortMappings(app.functionIds || []);
    const seenIds = new Set();
    const finalUniqueMappings = sortedMappings.filter(m => {
        const id = String(m.id || m);
        if (client && !isVaultRoute) {
            const isVisibleInProject = projectSharedIds.includes(id) || projectLocalIds.includes(id);
            if (!isVisibleInProject) return false;
        }
        if (seenIds.has(id)) return false;
        seenIds.add(id);
        return true;
    });

    const source = isVaultRoute ? state.master.analyses : (client?.projectData?.localAnalyses || []);

    // 📊 NEW: Find Analyses this app is part of
    const linkedAnalyses = (state.master.analyses || []).filter(anly => 
        (anly.apps || []).some(a => a.id === app.id || a.name === app.name)
    );

    // 💰 TIER RESOLUTION ENGINE
    // 1. Check if the app itself has tiers (Direct Registry Data)
    // 🔍 DIAGNOSTIC LOGGING
    console.group(`🕵️ Modal QA: ${app.name} (${app.id})`);
    console.log("1. Object Passed to Function:", app);
    console.log("2. Is Vault Route?", isVaultRoute);
    console.log("3. App.pricingTiers length:", (app.pricingTiers || []).length);

    // Identify the Registry Entry (Source of Truth)
    const masterRegistryApp = state.master.apps.find(a => 
        String(a.id) === String(app.id) || 
        String(a.id) === String(app.masterRefId) || 
        a.name === app.name
    );
    console.log("4. Found in Master Registry?:", masterRegistryApp ? "✅ Yes" : "❌ No");

    // 🔍 UNIVERSAL SYNC LOOKUP
    const masterAnlyWithApp = (state.master.analyses || []).find(anly => {
        return (anly.apps || []).some(a => {
            const matrixAppId = String(a.appId || "");
            const currentAppId = String(app.id || "");
            const currentRefId = String(app.masterRefId || "");
            const searchName = String(app.name || "").toLowerCase().trim();
            const matrixName = String(a.name || "").toLowerCase().trim();

            // Match if ID matches OR Name matches
            return (matrixAppId.length > 0 && (matrixAppId === currentAppId || matrixAppId === currentRefId)) ||
                   (matrixName.length > 0 && matrixName === searchName);
        });
    });

    // 🎯 TIER RESOLUTION
    let availableTiers = app.pricingTiers || [];
    
    if (availableTiers.length === 0 && masterAnlyWithApp) {
        const matrixApp = masterAnlyWithApp.apps.find(a => 
            String(a.appId) === String(app.id) || 
            String(a.appId) === String(app.masterRefId) ||
            String(a.name || "").toLowerCase().trim() === String(app.name).toLowerCase().trim()
        );
        
        availableTiers = matrixApp?.pricingTiers || [];
        
        // 🚑 AUTO-REPAIR: Save these tiers to the Master App Registry Card
        if (availableTiers.length > 0 && isVaultRoute) {
            app.pricingTiers = JSON.parse(JSON.stringify(availableTiers));
            OL.persist();
        }
    }

    console.log("6. Final Tiers used for Render:", availableTiers);
    console.log("7. Final Source:", source);
    console.groupEnd();

    // Once a link is set it lives in the window header (launch icon plus a small edit pencil); the entry box only shows while empty.
    const externalLinkHtml = appLinkOf(app) ? '' : appSec('App Link', `
            <div style="display: flex; gap: 10px;">
                <input type="text" class="modal-input tiny" 
                      style="flex: 1;"
                      placeholder="https://app.slack.com..." 
                      value="${esc(app.loginUrl || '')}" 
                      onblur="OL.updateAppMeta('${app.id}', 'loginUrl', this.value)">
                
                ${app.loginUrl ? `
                    <a href="${app.loginUrl}" target="_blank" class="btn primary tiny" 
                      style="display: flex; align-items: center; gap: 6px; text-decoration: none; background: var(--accent); color: black; font-weight: bold; padding: 0 15px;">
                      LAUNCH
                    </a>
                ` : `
                    <button class="btn tiny soft" disabled style="opacity: 0.5; cursor: not-allowed;">LAUNCH</button>
                `}
            </div>
            <div class="tiny muted" style="margin-top: 5px;">The app's homepage or dashboard. Once saved it appears as a launch icon beside the name.</div>`);

    return `
        ${isLinkedToMaster && !isVaultRoute ? `
            <div class="banner info" style="margin-bottom:20px; padding:10px; background:rgba(var(--accent-rgb), 0.05); border: 1px solid var(--accent); border-radius:6px; font-size:11px;">
                This app is linked to the <b>Master Vault</b>. Automation capabilities are synced globally, while notes and categories remain private to this project.
            </div>
        ` : ''}

        ${lifecycleSectionHtml(app)}

        ${externalLinkHtml}

        <details class="app-sec" open><summary><span class="app-sec-title">${isMasterCard ? 'Pricing Tiers' : 'Client Subscription'}</span>${CHEV}</summary><div class="app-sec-body">
            
            ${isMasterCard && !isVaultRoute ? `
                ${tiersReadOnlyHtml(app, availableTiers)}
            ` : isMasterCard ? `
                <div class="stacked-tiers-list" style="margin-top:10px;">
                    ${availableTiers.length > 0 ? availableTiers.map((t, idx) => `
                        <div class="subscription-grid" style="margin-bottom:8px; display: flex; align-items: center; gap: 10px;">
                            <div class="input-group" style="flex: 2; display: flex; flex-direction: column; gap: 4px;">
                                <input type="text" class="modal-input tiny" value="${esc(t.name)}" placeholder="Tier Name (e.g. Pro)"
                                       onblur="OL.updateMasterAppTier('${app.id}', ${idx}, 'name', this.value)">
                            </div>
                            <div class="input-group" style="flex: 1; display: flex; flex-direction: column; gap: 4px;">
                                <div class="fee-input-wrapper" style="display: flex; align-items: center; gap: 5px; border: 1px solid var(--line); padding: 0 8px; border-radius: 4px; height: 32px; background: rgba(255,255,255,0.05);">
                                    <span class="tiny muted">$</span>
                                    <input type="number" class="modal-input tiny" value="${t.price}" 
                                           style="border:none; background:transparent; width:100%;"
                                           onblur="OL.updateMasterAppTier('${app.id}', ${idx}, 'price', this.value)">
                                </div>
                            </div>
                            <button class="card-delete-btn" style="position:static; margin-left: 5px;" onclick="OL.removeMasterAppTier('${app.id}', ${idx})">×</button>
                        </div>
                    `).join('') : '<div class="tiny muted italic p-10">No tiers defined yet. Click below to add.</div>'}
                    
                    <button class="btn tiny soft full-width" style="border-style:dashed; margin-top: 10px;" onclick="OL.addMasterAppTier('${app.id}')">
                        + Add Tier Definition
                    </button>
                </div>
            ` : `
                <div class="subscription-grid" style="display: flex; align-items: flex-end; gap: 15px; margin-top: 10px; width: 100%;">
                    <div class="input-group" style="flex: 1; display: flex; flex-direction: column; gap: 5px;">
                        <label class="tiny muted bold uppercase" style="font-size: 9px; margin:0; line-height:1;">Selected Tier / Plan</label>
                        <select class="modal-input tiny" style="width: 100%; height: 32px; margin: 0;" onchange="OL.handleAppTierSelection('${app.id}', this.value)">
                            <option value="">-- Select Plan --</option>
                            ${availableTiers.map(t => `
                                <option value="${t.name}|${t.price}" ${app.clientTier === t.name ? 'selected' : ''}>
                                    ${esc(t.name)} ($${t.price}/mo)
                                </option>
                            `).join('')}
                            <option value="Custom" ${app.clientTier === 'Custom' ? 'selected' : ''}>Custom / Other</option>
                        </select>
                    </div>
                    <div class="input-group" style="flex: 1; display: flex; flex-direction: column; gap: 5px;">
                        <label class="tiny muted bold uppercase" style="font-size: 9px; margin:0; line-height:1;">Actual Monthly Fee</label>
                        <div class="fee-input-wrapper" style="display: flex; align-items: center; gap: 5px; height: 32px; padding: 0 10px; border: 1px solid var(--line); border-radius: 4px; ${app.clientTier && app.clientTier !== 'Custom' ? 'opacity:0.6; background:rgba(255,255,255,0.03);' : 'background:rgba(0,0,0,0.2);'}">
                            <span class="tiny muted" style="font-weight: bold; opacity: 0.5;">$</span>
                            <input type="number" id="app-cost-input-${app.id}" 
                                   style="border:none; background:transparent; width:100%; outline:none; font-size:12px; padding:0;"
                                   value="${app.monthlyCost || 0}" 
                                   ${app.clientTier && app.clientTier !== 'Custom' ? 'readonly' : ''}
                                   onblur="OL.handleAppSave('${app.id}', this.value, 'monthlyCost')">
                        </div>
                    </div>
                </div>
                ${availableTiers.length || isLinkedToMaster ? `<div style="margin-top:14px; border-top:1px solid var(--line); padding-top:10px;"><div class="tiny muted bold uppercase" style="font-size:9px; margin-bottom:4px;">Pricing tiers</div>${tiersReadOnlyHtml(app, availableTiers)}</div>` : ''}
            `}
        </div></details>

        <details class="app-sec" open><summary><span class="app-sec-title">Functional Categories</span>${CHEV}</summary><div class="app-sec-body">
            <div style="margin-bottom:10px;">${renderStatusLegendHTML()}</div>
            <div class="pills-row">
                ${finalUniqueMappings.map(mapping => {
                    const targetId = mapping.id || mapping;
                    const fn = allFunctions.find(f => String(f.id) === String(targetId));
                    if (!fn) return '';
                    
                    return `
                        <span class="pill tiny status-${mapping.status || 'available'} is-clickable" 
                            onclick="OL.handlePillInteraction(event, '${app.id}', '${fn.id}')"
                            oncontextmenu="OL.handlePillInteraction(event, '${app.id}', '${fn.id}'); return false;"
                            title="Left Click: Jump | Right Click: Cycle | Cmd/Ctrl+Click: Unmap">
                            ${esc(fn.name)}
                        </span>`;
                }).join('')}
            </div>
            <div class="search-map-container" style="margin-top: 15px;">
                <input type="text" class="modal-input" 
                      placeholder="Click to view categories..." 
                      onfocus="OL.filterMapList('', 'functions')"
                      oninput="OL.filterMapList(this.value, 'functions')">
                
                <div id="search-results-list" class="search-results-overlay"></div>
            </div>
        </div></details>

        ${appSec('App Notes & Project Instructions', `<textarea class="modal-textarea" rows="3" style="width:100%;box-sizing:border-box;" onblur="OL.handleAppSave('${app.id}', this.value, 'notes')">${esc(app.notes || '')}</textarea>`)}
    `;
}

let modalPillOrder = [];
export function openAppModal(appId, draftObj = null) {
    OL.currentOpenModalId = appId;
    const client = getActiveClient();
    const hash = window.location.hash;
    const isVaultRoute = hash.startsWith('#/vault');

    // 1. Resolve Data: Context-Aware Lookup
    let app = draftObj;
    if (!app) {
        if (isVaultRoute) {
            app = (state.master.apps || []).find(a => a.id === appId);
        } else {
            app = (client?.projectData?.localApps || []).find(a => 
                a.id === appId || a.masterRefId === appId
            );
            if (!app) {
                app = (state.master.apps || []).find(a => a.id === appId);
            }
        }
    }

    if (!app) {
        console.error("❌ Modal Error: App object not found for ID:", appId);
        return; 
    }

    // 🎯 Resolve the Lucide icon for this app
    const iconName = OL.getRegistryIcon(app.type);

    // 2. Identify Modal Shell for Soft Refresh
    const modalLayer = document.getElementById("modal-layer");
    const isModalVisible = modalLayer && modalLayer.style.display === "flex";
    const modalBody = document.querySelector('.modal-body');

    // Soft Refresh Logic
    if (isModalVisible && modalBody && document.querySelector('.modal-title-text')) {
        modalBody.innerHTML = `
            ${renderAppModalInnerContent(app, client)}
            ${appModalTail(app, appId)}
        `;
        // Trigger repaint for dynamic content
        if (window.lucide) window.lucide.createIcons();
        if (typeof OL.fillAppIntelSection === 'function') OL.fillAppIntelSection(app);
        if (typeof OL.fillAppLimitations === 'function') OL.fillAppLimitations(app);
    if (typeof OL.fillAppErrors === 'function') OL.fillAppErrors(app);
        return;
    }

    const isAdmin = state.adminMode === true;
    const isLinkedToMaster = !!app.masterRefId;
    const canPushToMaster = isAdmin && !isVaultRoute && !isLinkedToMaster;

    // 3. Generate Full HTML
    const html = `
        <div class="modal-head" style="gap:15px; display:flex; align-items:center;">
            <div style="display:flex; align-items:center; gap:10px; flex:1;">
                <i data-lucide="${iconName}" style="width:20px; height:20px; color:var(--accent);"></i>
                <input type="text" class="header-editable-input" 
                       value="${esc(val(app.name))}" 
                       placeholder="App Name (e.g. Slack)..."
                       style="background:transparent; border:none; color:inherit; font-size:18px; font-weight:bold; width:100%; outline:none;"
                       onblur="OL.handleAppSave('${app.id}', this.value)">
            </div>
            <div style="display:flex;align-items:center;gap:6px;">${lifecyclePillHtml(app)}${appHeadLinkHtml(app)}</div>
            ${canPushToMaster ? `
                <button class="btn tiny primary" 
                        onclick="OL.pushLocalAppToMaster('${app.id}')"
                        style="background: var(--accent); color: var(--main-text); font-weight: bold; border:none; display:flex; align-items:center; gap:6px;">
                    <i data-lucide="arrow-up-circle" style="width:12px; height:12px;"></i>
                    PUSH TO MASTER
                </button>
            ` : ''}
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body">
            ${renderAppModalInnerContent(app, client)}
            ${appModalTail(app, appId)}
        </div>
    `;
    
    window.openModal(html);

    // 🚀 THE REPAINT: Convert all data-lucide to SVGs
    if (window.lucide) {
        window.lucide.createIcons();
    }
    if (typeof OL.fillAppIntelSection === 'function') OL.fillAppIntelSection(app);
    if (typeof OL.fillAppLimitations === 'function') OL.fillAppLimitations(app);
    if (typeof OL.fillAppErrors === 'function') OL.fillAppErrors(app);

    // Auto-focus the name field
    setTimeout(() => {
        const input = document.getElementById('modal-app-name-input');
        if (input) input.focus();
    }, 100);
};

export function handleAppTierSelection(appId, value) {
    const [tierName, tierPrice] = value.split('|');
    const client = getActiveClient();
    if (!client) return;

    const appCard = client.projectData.localApps.find(a => String(a.id) === String(appId));
    if (!appCard) return;

    // 1. Update the data
    if (value === "Custom") {
        appCard.clientTier = "Custom";
    } else {
        appCard.clientTier = tierName;
        appCard.monthlyCost = parseFloat(tierPrice) || 0;
    }

    // 2. Persist to Cloud
    OL.persist().then(() => {
        console.log(`✅ Tier updated for ${appCard.name}. Refreshing modal...`);
        
        // 🚀 THE FIX: Re-open the modal with the current client context
        // This ensures the modal renderer finds the local app object again.
        OL.openAppModal(appId); 
    });
};

export function addMasterAppTier(appId) {
    // Force finding the app in the MASTER registry
    let app = state.master.apps.find(a => String(a.id) === String(appId));
    
    // Fallback: If we passed a local ID, find the master it points to
    if (!app) {
        const client = getActiveClient();
        const localApp = client?.projectData?.localApps.find(la => la.id === appId);
        if (localApp?.masterRefId) {
            app = state.master.apps.find(ma => ma.id === localApp.masterRefId);
        }
    }

    if (app) {
        if (!app.pricingTiers) app.pricingTiers = [];
        app.pricingTiers.push({ name: "New Tier", price: 0 });
        
        OL.persist().then(() => {
            // Re-open with the resolved app object to ensure the UI sees the new array
            OL.openAppModal(app.id); 
        });
    } else {
        console.error("❌ Could not find Master App to add tier to.");
    }
};

export function updateMasterAppTier(appId, idx, field, value) {
    const app = state.master.apps.find(a => String(a.id) === String(appId));
    if (app && app.pricingTiers[idx]) {
        app.pricingTiers[idx][field] = (field === 'price') ? parseFloat(value) || 0 : value;
        OL.persist(); 
        // No modal refresh here to keep focus while typing name
    }
};

export function removeMasterAppTier(appId, idx) {
    const app = state.master.apps.find(a => String(a.id) === String(appId));
    if (app && app.pricingTiers) {
        app.pricingTiers.splice(idx, 1);
        OL.persist().then(() => OL.openAppModal(appId));
    }
};

export function pushLocalAppToMaster(appId) {
    if (!state.adminMode) return;
    
    const client = getActiveClient();
    const localApp = (client?.projectData?.localApps || []).find(a => String(a.id) === String(appId));
    
    if (!localApp) return;

    if (!confirm(`Promote "${localApp.name}" to Master? This will clear local overrides and link this app to the new Vault template.`)) return;

    // 1. Create the Master Clone
    const masterApp = JSON.parse(JSON.stringify(localApp));
    masterApp.id = 'master-app-' + Date.now();
    masterApp.notes = ""; 
    delete masterApp.masterRefId; 

    // 2. Push to Vault
    if (!state.master.apps) state.master.apps = [];
    state.master.apps.push(masterApp);

    // 3. 🚀 THE CLEANUP: Link local to master and WIPE local capabilities
    localApp.masterRefId = masterApp.id;
    localApp.capabilities = []; // Clear local list to prevent duplicates

    console.log("🚀 App promoted and local capabilities cleared.");
    OL.persist();
    
    alert(`"${localApp.name}" is now a Master Template. Local overrides have been removed.`);
    OL.openAppModal(appId);
};

export function renderStatusLegendHTML() {
    return `
        <div class="status-legend">
            <div style="display:flex; gap:15px; align-items:center;">
                <div style="display:flex; align-items:center; gap:6px;">
                    <span class="status-dot primary"></span>
                    <span class="tiny muted uppercase bold" style="letter-spacing:0.5px;">Primary</span>
                </div>
                <div style="display:flex; align-items:center; gap:6px;">
                    <span class="status-dot evaluating"></span>
                    <span class="tiny muted uppercase bold" style="letter-spacing:0.5px;">Evaluating</span>
                </div>
                <div style="display:flex; align-items:center; gap:6px;">
                    <span class="status-dot available"></span>
                    <span class="tiny muted uppercase bold" style="letter-spacing:0.5px;">Available</span>
                </div>
            </div>

            <div style="text-align: right; opacity: 0.7;">
                <span class="tiny muted uppercase bold" style="letter-spacing:0.5px; font-size: 0.75em;">
                    Right click pill to cycle. Left click pill to jump. Ctrl/Cmd click pill to unmap.
                </span>
            </div>
        </div>
    `;
}

// SYNC MASTER APPS TO CLIENT AND VICE VERSA
export function updateMasterApp(id, field, value) {
    const hash = window.location.hash;
    const isVaultMode = hash.startsWith('#/vault');
    const client = getActiveClient();

    let targetApp = null;

    if (isVaultMode || id.startsWith('master-')) {
        targetApp = state.master.apps.find(a => a.id === id);
    } else if (client) {
        targetApp = client.projectData.localApps.find(a => a.id === id);
    }

    if (targetApp) {
        targetApp[field] = value;
        OL.persist();
        console.log(`✅ Saved ${field} to ${isVaultMode ? 'Master' : 'Local'} app.`);
    }
};

export function promoteAppToMaster(clientId, localAppId) {
    const client = state.clients[clientId];
    const localApp = client.projectData.localApps.find(a => a.id === localAppId);
    
    if (!localApp) return;
    if (!confirm(`Promote "${localApp.name}" to the Global Master Vault?`)) return;

    // Create a clean master copy
    const masterCopy = JSON.parse(JSON.stringify(localApp));
    masterCopy.id = 'master-app-' + Date.now();
    masterCopy.isMasterTemplate = true;
    
    state.master.apps.push(masterCopy);
    OL.persist();
    alert("App promoted to Master Vault.");
    renderAppsGrid();
};

// Adds a master app to a project and shares the master functions it performs, so the project's Functions tab
// has them too. No saving and no screen refresh here: callers (the Import button, the partner library, the
// onboarding wizard) do that. Returns the new local copy of the app.
export function provisionMasterAppInto(client, masterApp) {
    if (!client.projectData) client.projectData = {};
    if (!client.projectData.localApps) client.projectData.localApps = [];
    if (!client.sharedMasterIds) client.sharedMasterIds = [];

    // 1. Standard Provisioning for the selected App
    const localMappings = (masterApp.functionIds || []).map(m => {
        const fnId = String(typeof m === 'string' ? m : m.id);
        if (!client.sharedMasterIds.includes(fnId)) client.sharedMasterIds.push(fnId);
        return { id: fnId, status: 'available' };
    });

    const localInstance = {
        id: 'local-app-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
        masterRefId: masterApp.id,
        name: masterApp.name,
        notes: masterApp.notes || "",
        functionIds: localMappings,
        capabilities: []
    };
    client.projectData.localApps.push(localInstance);

    // 2. THE ZAPIER SUITE AUTO-PROVISIONER
    // If the app being added is "Zapier", automatically add the utilities as hidden
    if (masterApp.name === "Zapier") {
        const utilities = [
            { name: "Zapier Filter", key: "filter" },
            { name: "Zapier Formatter", key: "formatter" },
            { name: "Zapier Code", key: "code" },
            { name: "Zapier Delay", key: "delay" },
            { name: "Zapier Manager", key: "manager" },
            { name: "Zapier Looping", key: "looping" },
            { name: "Zapier Webhooks", key: "webhook" },
            { name: "Zapier Email", key: "mail" },
            { name: "Zapier Scheduler", key: "scheduler" },
            { name: "Zapier Storage", key: "storage" },
            { name: "Zapier Table", key: "table" },
            { name: "Zapier SMS", key: "sms" },
            { name: "Zapier Engine", key: "engine" },
            { name: "Zapier AI", key: "ai" },
            { name: "Webhook", key: "webhook" },
            { name: "SubZap", key: "subzap" },
        ];

        utilities.forEach((util, i) => {
            // Check if already exists to prevent duplicates
            const exists = client.projectData.localApps.some(a => a.name === util.name);
            if (!exists) {
                client.projectData.localApps.push({
                    id: `local-util-${util.key}-${Date.now()}-${i}`,
                    name: util.name,
                    isHidden: true, // THE SECRET FLAG
                    notes: "System Utility (Auto-added with Zapier)",
                    functionIds: [],
                    capabilities: []
                });
            }
        });
    }
    return localInstance;
}

export async function pushAppToClient(appId, clientId) {
    const client = state.clients[clientId];
    const masterApp = state.master.apps.find(a => String(a.id) === String(appId));
    if (!client || !masterApp) return;

    provisionMasterAppInto(client, masterApp);

    await OL.persist();
    buildLayout();
    renderAppsGrid();
    
    setTimeout(() => {
        const modal = document.getElementById("modal-layer");
        if (modal) modal.style.display = "none";
    }, 50);
};

// ---- Keep a project's Functions in step with its Apps ----------------------------------------------------
// An app "performs" master functions (the master app's functionIds). A project that has the app should have
// those functions in its library, and the app should show them as mapped. Several paths used to add an app
// without doing that (template imports, older projects, functions added to a master app later), leaving
// apps with no matching functions. This is safe to run any number of times: it only ever ADDS what is missing,
// and never changes an existing mapping's status.
function findMasterAppFor(localApp) {
    const apps = state.master.apps || [];
    if (localApp.masterRefId) return apps.find(ma => String(ma.id) === String(localApp.masterRefId)) || null;
    if (localApp.originMasterId) return null;   // a private clone: it no longer follows the master
    const name = String(localApp.name || '').trim().toLowerCase();
    return name ? (apps.find(ma => String(ma.name || '').trim().toLowerCase() === name) || null) : null;
}

export function syncProjectFunctionsFromApps(client) {
    const result = { shares: 0, mappings: 0 };
    if (!client) return result;
    const masterFnIds = new Set((state.master.functions || []).map(f => String(f.id)));
    if (!client.sharedMasterIds) client.sharedMasterIds = [];
    const shared = new Set(client.sharedMasterIds.map(String));
    const share = (fnId) => {
        if (!masterFnIds.has(fnId) || shared.has(fnId)) return;
        client.sharedMasterIds.push(fnId); shared.add(fnId); result.shares++;
    };

    (client.projectData?.localApps || []).forEach(localApp => {
        if (localApp.isHidden) return;
        if (!localApp.functionIds) localApp.functionIds = [];

        // What this app already maps to must be in the project's library.
        localApp.functionIds.forEach(m => share(String(typeof m === 'string' ? m : m.id)));

        // What the master says this app performs.
        const source = findMasterAppFor(localApp);
        (source?.functionIds || []).forEach(m => {
            const fnId = String(typeof m === 'string' ? m : m.id);
            if (!masterFnIds.has(fnId)) return;
            share(fnId);
            const mapped = localApp.functionIds.some(x => String(typeof x === 'string' ? x : x.id) === fnId);
            if (!mapped) { localApp.functionIds.push({ id: fnId, status: 'available' }); result.mappings++; }
        });
    });
    return result;
}

// A partner's library is the whole master library: every master app and every master function.
const partnerLibrarySeen = new Map();
export function ensurePartnerLibrary(client) {
    if (!client || client.meta?.status !== 'Partner') return { apps: 0, functions: 0 };
    const masterApps = state.master.apps || [];
    const masterFns = state.master.functions || [];
    const signature = `${masterApps.length}:${masterFns.length}:${(client.projectData?.localApps || []).length}`;
    if (partnerLibrarySeen.get(client.id) === signature) return { apps: 0, functions: 0 };

    if (!client.projectData) client.projectData = {};
    if (!client.projectData.localApps) client.projectData.localApps = [];
    if (!client.sharedMasterIds) client.sharedMasterIds = [];

    const haveRef = new Set(client.projectData.localApps.map(a => String(a.masterRefId)).filter(Boolean));
    const haveName = new Set(client.projectData.localApps.map(a => String(a.name || '').trim().toLowerCase()));
    let apps = 0;
    masterApps.forEach(ma => {
        if (haveRef.has(String(ma.id)) || haveName.has(String(ma.name || '').trim().toLowerCase())) return;
        provisionMasterAppInto(client, ma);
        apps++;
    });

    const shared = new Set(client.sharedMasterIds.map(String));
    let functions = 0;
    masterFns.forEach(f => {
        if (!shared.has(String(f.id))) { client.sharedMasterIds.push(String(f.id)); functions++; }
    });

    syncProjectFunctionsFromApps(client);
    partnerLibrarySeen.set(client.id, `${masterApps.length}:${masterFns.length}:${client.projectData.localApps.length}`);
    return { apps, functions };
}

// Run by the Apps and Functions tabs (and anything else that opens a project's library).
// Saves only when something was actually added.
export function reconcileProjectLibrary(client) {
    if (!client || !client.projectData) return false;
    const partner = ensurePartnerLibrary(client);
    const fromApps = syncProjectFunctionsFromApps(client);
    const changed = partner.apps + partner.functions + fromApps.shares + fromApps.mappings > 0;
    if (changed) {
        if (OL.markClientDirty) OL.markClientDirty(client.id);
        OL.persist();
    }
    return changed;
}

export function cloneMasterToLocal(masterAppId, clientId) {
    const client = state.clients[clientId];
    const masterApp = state.master.apps.find(a => a.id === masterAppId);

    if (!client || !masterApp) return;

    if (!confirm(`Clone "${masterApp.name}" to Local? \n\nThis will create a private copy for this project. You will no longer receive global updates for this specific app instance.`)) return;

    // 1. Create the Local Clone
    const localClone = JSON.parse(JSON.stringify(masterApp));
    localClone.id = 'local-app-' + Date.now();
    localClone.originMasterId = masterAppId; // Track lineage
    localClone.notes += `\n(Cloned from Master on ${new Date().toLocaleDateString()})`;

    // 2. Add to Client's Local Apps
    if (!client.projectData.localApps) client.projectData.localApps = [];
    client.projectData.localApps.push(localClone);

    // 3. Detach the Master Reference
    client.sharedMasterIds = client.sharedMasterIds.filter(id => id !== masterAppId);
    OL.persist();
    OL.closeModal();
    renderAppsGrid();
    
    console.log(`📋 Cloned "${masterApp.name}" to Local Project Stack.`);
};

//======================= APP CAPABILITIES SECTION (TRIGGERS / ACTIONS) =======================//

export function renderCapabilitiesList(app, isReadOnlyView) {
    const isVaultRoute = window.location.hash.startsWith('#/vault');
    const client = getActiveClient();
    const isAdmin = state.adminMode === true;
    
    // 1. Get Master Specs
    let masterSpecs = [];
    if (app.masterRefId) {
        const masterSource = state.master.apps.find(ma => ma.id === app.masterRefId);
        masterSpecs = masterSource ? (masterSource.capabilities || []) : [];
    } else if (isVaultRoute) {
        masterSpecs = app.capabilities || [];
    }

    // 2. Get Local Specs
    const localSpecs = isVaultRoute ? [] : (app.capabilities || []);

    // --- RENDER MASTER SPECS ---
    let html = masterSpecs.map((cap, idx) => `
        <div class="dp-manager-row master-spec" style="display:flex; align-items:center; padding: 6px 0; border-bottom: 1px solid rgba(255,255,255,0.03);">
            <div style="display:flex; gap:10px; align-items:center; flex:1;">
                <span class="pill tiny soft" style="display:flex; align-items:center; gap:4px; font-size:9px;">
                    <i data-lucide="${cap.type === 'Trigger' ? 'zap' : 'play'}" style="width:10px; height:10px;"></i>
                    ${cap.type}
                </span>
                <div class="dp-name-cell muted" style="cursor: default; font-size:12px;">${esc(cap.name)}</div>
            </div>
            <div style="display:flex; align-items:center; gap:8px;">
                ${isAdmin ? `
                    <button class="card-delete-btn" style="position:static; opacity:0.4;" 
                            onclick="event.stopPropagation(); OL.removeMasterCapabilityFromApp('${app.id}', ${idx})">
                        <i data-lucide="x" style="width:14px; height:14px;"></i>
                    </button>
                ` : `
                    <i data-lucide="lock" style="width:12px; height:12px; margin-right:10px; opacity:0.3;"></i>
                `}
            </div>
        </div>
    `).join('');

    // --- RENDER LOCAL SPECS ---
    html += localSpecs.map((cap, idx) => {
        const isAdmin = state.adminMode === true;
        const isPushed = !!cap.masterRefId;
        const canEdit = (!isPushed || isAdmin);

        return `
        <div class="dp-manager-row local-spec" style="display:flex; align-items:center; padding: 6px 0; border-bottom: 1px solid rgba(255,255,255,0.03);">
            <div style="display:flex; gap:10px; align-items:center; flex:1;">
                <span class="pill tiny ${cap.type === 'Trigger' ? 'accent' : 'soft'} is-clickable" 
                    style="display:flex; align-items:center; gap:4px; min-width: 75px; justify-content: center; user-select: none; font-size:9px;"
                    onmousedown="if(${canEdit}) { event.stopPropagation(); OL.toggleCapabilityType(event, '${app.id}', ${idx}); }">
                    <i data-lucide="${cap.type === 'Trigger' ? 'zap' : 'play'}" style="width:10px; height:10px;"></i>
                    ${cap.type || 'Action'}
                </span>

                <div class="dp-name-cell" 
                    contenteditable="${canEdit ? 'true' : 'false'}" 
                    style="flex: 1; cursor: ${canEdit ? 'text' : 'default'}; padding: 4px; outline: none; font-size:12px; color: var(--text-main);"
                    onmousedown="event.stopPropagation();"
                    onblur="OL.updateLocalCapability('${app.id}', ${idx}, 'name', this.textContent)">
                    ${esc(cap.name)}
                </div>
            </div>

            <div style="display:flex; gap:8px; align-items:center;">
                ${isAdmin && !isPushed && !!app.masterRefId ? `
                    <button class="btn tiny primary" style="font-size:8px; padding: 2px 6px; display:flex; align-items:center; gap:4px;" 
                            onclick="OL.pushSpecToMaster('${app.id}', ${idx})">
                        <i data-lucide="arrow-up-circle" style="width:10px; height:10px;"></i> PUSH
                    </button>
                ` : ''}
                
                ${canEdit ? `
                    <button class="card-delete-btn" style="position:static; opacity:0.4;"
                            onmousedown="event.stopPropagation(); OL.removeLocalCapability('${app.id}', ${idx})">
                        <i data-lucide="x" style="width:14px; height:14px;"></i>
                    </button>
                ` : `
                    <i data-lucide="lock" style="width:12px; height:12px; margin-right:10px; opacity:0.3;"></i>
                `}
            </div>
        </div>`;
    }).join('');

    // 🚀 Trigger icon generation for dynamic content
    setTimeout(() => { if (window.lucide) window.lucide.createIcons(); }, 0);

    return html || '<div class="empty-hint" style="padding:20px; text-align:center; opacity:0.5; font-size:11px;">No capabilities defined.</div>';
}

export function addAppCapability(appId) {
    const client = getActiveClient();
    const isVaultRoute = window.location.hash.startsWith('#/vault');
    
    let app = isVaultRoute 
        ? state.master.apps.find(a => String(a.id) === String(appId))
        : client?.projectData?.localApps?.find(a => String(a.id) === String(appId));

    if (!app) return;
    if (!app.capabilities) app.capabilities = [];
    
    app.capabilities.push({ name: "", type: 'Action' });
    OL.persist();

    // 🚀 SURGICAL REFRESH (No Flash)
    const listEl = document.getElementById('capabilities-list');
    if (listEl) {
        listEl.innerHTML = renderCapabilitiesList(app);
        
        // Auto-focus the last added row
        const rows = listEl.querySelectorAll('.local-spec .dp-name-cell');
        if (rows.length > 0) rows[rows.length - 1].focus();
    }
};

export function getEffectiveCapabilities(app) {
    // 1. If it's a Master Template, just return its own list
    if (app.id.startsWith('master-')) return app.capabilities || [];

    // 2. If it's a Local App, start with its private local list
    let localList = (app.capabilities || []).map(c => ({ ...c, isLocalOnly: true }));

    // 3. If linked to a Master, fetch the Master list and merge them
    if (app.masterRefId) {
        const masterSource = state.master.apps.find(ma => ma.id === app.masterRefId);
        const masterList = masterSource ? (masterSource.capabilities || []) : [];
        // Combined: Master standards first, then local custom ones
        return [...masterList, ...localList];
    }

    return localList;
};

export function sortMappings(mappingArray) {
    if (!Array.isArray(mappingArray)) return [];
    
    const rank = { 'primary': 3, 'evaluating': 2, 'available': 1 };
    
    return [...mappingArray].sort((a, b) => {
        // Handle both object {id, status} and string "id" formats
        const statusA = (typeof a === 'string' ? 'available' : a.status) || 'available';
        const statusB = (typeof b === 'string' ? 'available' : b.status) || 'available';
        
        const scoreA = rank[statusA] || 0;
        const scoreB = rank[statusB] || 0;
        
        return scoreB - scoreA;
    });
};

export function toggleCapabilityType(event, appId, idx) {
    if (event) { event.preventDefault(); event.stopPropagation(); }
    
    const client = getActiveClient();
    const hash = window.location.hash;
    const isVaultRoute = hash.startsWith('#/vault');
    
    let app = isVaultRoute 
        ? state.master.apps.find(a => String(a.id) === String(appId))
        : client?.projectData?.localApps?.find(a => String(a.id) === String(appId));

    if (app && app.capabilities && app.capabilities[idx]) {
        const current = app.capabilities[idx].type;
        app.capabilities[idx].type = (current === 'Action') ? 'Trigger' : 'Action';
        
        OL.persist();

        // 🚀 SURGICAL REFRESH (No Flash)
        const listEl = document.getElementById('capabilities-list');
        if (listEl) {
            listEl.innerHTML = renderCapabilitiesList(app);
        }

        // Keep the background grid in sync
        OL.refreshActiveView();
    }
};

export function updateAppCapability(appId, idx, field, value) {
    const isVaultRoute = window.location.hash.startsWith('#/vault');
    
    // 🛡️ SECURITY GUARD
    if (!isVaultRoute) return; 

    const app = state.master.apps.find(a => a.id === appId);
    if (app && app.capabilities && app.capabilities[idx]) {
        app.capabilities[idx][field] = value.trim();
        OL.persist();
    }
};

// Also update the local text editor
export function updateLocalCapability(appId, idx, field, value) {
    // 🛡️ Remove the "admin-only" check here so clients can save their drafts
    const client = getActiveClient();
    const app = (client?.projectData?.localApps || []).find(a => String(a.id) === String(appId));
    
    if (app && app.capabilities && app.capabilities[idx]) {
        const isPushed = !!app.capabilities[idx].masterRefId;
        
        // 🔒 Final Security Check: If it IS pushed, only Admin can save
        if (isPushed && !state.adminMode) {
            console.error("❌ Action denied: This capability is locked.");
            return;
        }

        app.capabilities[idx][field] = value.trim();
        OL.persist();
        console.log(`✅ Saved ${field} for ${app.name}`);
    }
};

export function removeAppCapability(appId, idx) {
    const hash = window.location.hash;
    const isVaultRoute = hash.startsWith('#/vault');

    // 🛡️ SECURITY GUARD
    if (!isVaultRoute) {
        console.warn("🚫 Cannot delete global technical specs from a project profile.");
        return;
    }

    const app = state.master.apps.find(a => a.id === appId);
    if (app && app.capabilities) {
        app.capabilities.splice(idx, 1);
        OL.persist();
        OL.openAppModal(appId);
    }
};

export function removeLocalCapability(appId, idx) {
    const client = getActiveClient();
    if (!client) return;

    const app = client.projectData.localApps.find(a => a.id === appId);
    
    if (app && app.capabilities) {
        if (confirm("Delete this local capability? Global master specs will not be affected.")) {
            app.capabilities.splice(idx, 1);
            OL.persist();
            OL.openAppModal(appId); // Refresh modal
        }
    }
};

export function removeMasterCapabilityFromApp(appId, idx) {
    if (!state.adminMode) return;

    const client = getActiveClient();
    const app = (client?.projectData?.localApps || []).find(a => String(a.id) === String(appId));

    if (!app) return;

    if (!confirm("Remove this Master Capability from this project?")) return;

    // If the capability is in the local array (standard behavior)
    if (app.capabilities && app.capabilities[idx]) {
        app.capabilities.splice(idx, 1);
        OL.persist();
        console.log("✅ Master capability removed from local instance.");
        OL.openAppModal(appId);
    }
};

// ENABLE SYNC CAPABILITY TO MASTER TEMPLATE
export function pushSpecToMaster(appId, localIdx) {
    const client = getActiveClient();
    const localApp = client?.projectData?.localApps?.find(a => a.id === appId);
    
    if (!localApp || !localApp.masterRefId) {
        return alert("This app must be linked to a Master App before pushing capabilities.");
    }

    const masterApp = state.master.apps.find(ma => ma.id === localApp.masterRefId);
    if (!masterApp) return;

    const specToPush = localApp.capabilities[localIdx];

    // 🛡️ Guard: Check if a capability with the same name already exists in Master
    const exists = masterApp.capabilities?.some(c => 
        c.name.toLowerCase() === specToPush.name.toLowerCase() && c.type === specToPush.type
    );

    if (exists) {
        return alert(`The Master App "${masterApp.name}" already has a ${specToPush.type} named "${specToPush.name}".`);
    }

    if (!confirm(`Standardize "${specToPush.name}"? This will add it to the Vault for ALL clients.`)) return;

    // 1. Add to Master Vault (using a clean copy)
    if (!masterApp.capabilities) masterApp.capabilities = [];
    masterApp.capabilities.push({ 
        name: specToPush.name, 
        type: specToPush.type 
        // Add description or other fields here if you expand your specs later
    });

    // 2. Remove from Local (it will now appear in the "Synced" section of your modal)
    localApp.capabilities.splice(localIdx, 1);

    OL.persist();
    
    // 3. UI Refresh: Re-open the modal to show the capability has moved from "Local" to "Master"
    OL.openAppModal(appId); 
    console.log("🚀 Spec pushed to Master Vault.");
};

//======================== APPS and FUNCTIONS CROSS-REFERENCE=================//
export function filterMapList(query, mode) {
    const listEl = document.getElementById("search-results-list");
    if (!listEl) return;

    const q = (query || "").toLowerCase().trim();
    const client = getActiveClient();
    const hash = window.location.hash;
    const isVaultMode = hash.startsWith('#/vault');
    const contextId = OL.currentOpenModalId; 

    // 1. Resolve current item to find existing mappings
    let currentItem = null;
    if (isVaultMode) {
        currentItem = ((mode === 'functions' ? state.master?.apps : state.master?.functions) || []).find(i => i.id === contextId);
    } else {
        currentItem = ((mode === 'functions' ? client?.projectData?.localApps : client?.projectData?.localFunctions) || []).find(i => i.id === contextId || i.masterRefId === contextId);
    }

    const mappedIds = (currentItem?.functionIds || currentItem?.appIds || []).map(m => String(m.id || m));

    // 2. Identify source list
    let source = [];
    if (isVaultMode) {
        source = (mode === 'functions' ? state.master.functions : state.master.apps);
    } else {
        const localItems = mode === 'functions' ? (client?.projectData?.localFunctions || []) : (client?.projectData?.localApps || []);
        const masterItems = mode === 'functions' ? state.master.functions : state.master.apps;
        source = [...masterItems, ...localItems];
    }

    // 3. Filter results
    const matches = source.filter(item => {
        const nameMatch = item.name.toLowerCase().includes(q);
        const alreadyMapped = mappedIds.includes(String(item.id)) || (item.masterRefId && mappedIds.includes(String(item.masterRefId)));
        return nameMatch && !alreadyMapped;
    });

    // 4. Render HTML
    let html = matches.map(item => `
        <div class="search-result-item" onmousedown="OL.executeMap('${item.id}', '${mode}')">
            <div style="display:flex; justify-content:space-between; width:100%; align-items:center;">
                <span>${esc(item.name)}</span>
                <span class="tiny-tag ${String(item.id).startsWith('local') ? 'local' : 'vault'}">
                    ${String(item.id).startsWith('local') ? 'LOCAL' : 'MASTER'}
                </span>
            </div>
        </div>
    `).join('');

    // 🚀 ADD "QUICK CREATE" OPTION (Uses your existing executeCreateAndMap logic)
    if (q.length > 0 && !matches.some(m => m.name.toLowerCase() === q)) {
        html += `
            <div class="search-result-item create-action" onmousedown="OL.executeCreateAndMap('${esc(query)}', '${mode}')">
                <span class="pill tiny accent">+ New</span> Create ${mode === 'apps' ? 'App' : 'Function'} "${esc(query)}"
            </div>`;
    }

    listEl.innerHTML = html || `<div class="search-result-item muted">No unmapped ${mode} found.</div>`;
};

export function executeMap(targetId, mode) {
    const contextId = OL.currentOpenModalId; 
    const hash = window.location.hash;
    const isVaultMode = hash.startsWith('#/vault');
    const client = getActiveClient();
    const searchInput = document.querySelector('.search-map-container input');
    const currentQuery = searchInput ? searchInput.value : "";

    if (!contextId) return;

    // --- 🏛️ SCENARIO 1: MASTER VAULT MAPPING ---
    if (isVaultMode) {
        // In the Vault, we map IDs directly within state.master.apps
        const appId = (mode === 'functions') ? contextId : targetId;
        const fnId = (mode === 'functions') ? targetId : contextId;
        
        const masterApp = state.master.apps.find(a => a.id === appId);
        if (masterApp) {
            OL.executeMappingToggle(masterApp, fnId); // Use internal helper directly
            OL.persist();
        }
    } 
    // --- 💻 SCENARIO 2: PROJECT MAPPING ---
    else if (client) {
        const fnId = (mode === 'functions') ? targetId : contextId;
        
        // 🚀 THE AUTO-UNLOCK: If mapping a master function, share it with the project
        if (fnId.startsWith('fn-') || fnId.startsWith('master-')) {
            if (!client.sharedMasterIds.includes(fnId)) {
                client.sharedMasterIds.push(fnId);
            }
        }

        if (mode === 'apps') {
            let app = client.projectData.localApps?.find(a => a.id === targetId || a.masterRefId === targetId);
            OL.toggleAppFunction(app ? app.id : targetId, contextId);
        } else {
            let localApp = client.projectData.localApps?.find(a => a.id === contextId || a.masterRefId === contextId);
            OL.toggleAppFunction(localApp ? localApp.id : contextId, targetId);
        }
    }

    // Surgical UI Refresh: Redraw the modal and the search results
    const modalTitle = document.querySelector('.modal-title-text')?.textContent || "";
    if (modalTitle.includes('Function')) OL.openFunctionModal(contextId);
    else OL.openAppModal(contextId);

    if (currentQuery) {
        OL.filterMapList(currentQuery, mode);
    }
};

export async function executeCreateAndMap(name, mode, analysisId = null) {
    const client = getActiveClient();
    const contextId = OL.currentOpenModalId;
    const isVault = window.location.hash.startsWith('#/vault');

    // 🚀 THE SHIELD: Wrap everything in one sync event
    await OL.updateAndSync(() => {
        // --- SCENARIO 1: Adding a Brand New App to an Analysis Matrix ---
        if (mode === 'analysis-app') {
            const newId = (isVault ? 'master-app-' : 'local-app-') + Date.now();
            const newApp = {
                id: newId,
                name: name,
                functionIds: [],
                capabilities: [],
                createdDate: new Date().toISOString()
            };

            // Save to Library
            if (isVault) state.master.apps.push(newApp);
            else if (client) (client.projectData.localApps ||= []).push(newApp);

            // Link to the Matrix
            const source = (isVault ? state.master.analyses : (client.projectData.localAnalyses ||= [])) || [];
            const anly = source.find(a => a.id === (analysisId || state.activeMatrixId));
            if (anly) {
                if (!anly.apps) anly.apps = [];
                anly.apps.push({ appId: newId, scores: {} });
            }
        } 
        // --- SCENARIO 2: Original 'apps' mode (Create App from Function Modal) ---
        else if (mode === 'apps') {
            const newId = (isVault ? 'master-app-' : 'local-app-') + Date.now();
            const newApp = {
                id: newId,
                name: name,
                functionIds: [{ id: contextId, status: 'available' }],
                capabilities: []
            };
            if (isVault) state.master.apps.push(newApp);
            else if (client) (client.projectData.localApps ||= []).push(newApp);
        } 
        // --- SCENARIO 3: Original 'functions' mode (Create Function from App Modal) ---
        else {
            const newId = (isVault ? 'fn-' : 'local-fn-') + Date.now();
            const newFn = { id: newId, name: name, description: "" };
            if (isVault) state.master.functions.push(newFn);
            else if (client) (client.projectData.localFunctions ||= []).push(newFn);
            
            OL.toggleAppFunction(contextId, newId);
        }
    });

    // 🔄 UI Cleanup & Refresh
    OL.closeModal();
    
    if (mode === 'analysis-app') {
        OL.openAnalysisMatrix(analysisId || state.activeMatrixId, isVault);
    } else {
        OL.refreshActiveView();
        if (mode === 'apps') OL.openFunctionModal(contextId);
        else OL.openAppModal(contextId);
    }
};

export function toggleAppFunction(appId, fnId, event) {
    if (event) event.stopPropagation();
    
    const client = getActiveClient();
    const hash = window.location.hash;
    const isVaultRoute = hash.startsWith('#/vault');
    
    console.log("🔄 Toggle Triggered:", { appId, fnId, isVaultRoute });

    // 1. DATA UPDATE LOGIC
    if (isVaultRoute) {
        // Only touch state.master
        const masterApp = state.master.apps.find(a => a.id === appId);
        if (masterApp) OL.executeMappingToggle(masterApp, fnId, event);
    } else if (client) {
        // 🚀 THE FIX: Only look for the LOCAL app instance.
        // Do NOT search state.master.apps here.
        let localApp = client.projectData.localApps?.find(a => a.id === appId);
        
        if (localApp) {
            OL.executeMappingToggle(localApp, fnId, event);
        } else {
            console.error("Attempted to toggle a Master App directly in Project View. Use 'Import' first.");
        }
    }

    OL.persist();

    // 2. REFRESH BACKGROUND GRIDS
    if (hash.includes('functions')) renderFunctionsGrid();
    if (hash.includes('applications') || hash.includes('apps')) renderAppsGrid();

    // 🚀 3. THE HARDENED MODAL REFRESH
    const modalLayer = document.getElementById("modal-layer");
    if (modalLayer && modalLayer.style.display === "flex") {
        // 1. Get the current active modal body
        const modalBody = modalLayer.querySelector('.modal-body');
        
        // 2. Identify the title to determine context
        const titleEl = modalLayer.querySelector('.modal-title-text') || modalLayer.querySelector('.header-editable-input');
        const modalTitle = titleEl ? (titleEl.textContent || titleEl.value || "").toLowerCase() : "";
        
        const safeClient = isVaultRoute ? null : client;

        // 🚀 TARGET: FUNCTION / PILLAR / PILLAR MODAL
        if (modalTitle.includes('function') || modalTitle.includes('function') || modalTitle.includes('group') || (titleEl && titleEl.placeholder && titleEl.placeholder.includes('Function'))) {
            
            // Find the object using the fnId passed to the toggle
            const fn = [...(state.master.functions || []), ...(client?.projectData?.localFunctions || [])]
                      .find(f => f.id === fnId);
            
            if (fn && modalBody) {
                // Force the specific Function Modal renderer to run
                modalBody.innerHTML = renderFunctionModalInnerContent(fn, safeClient);
                console.log("✅ Function Modal Surgically Refreshed");
            }
        }
        // CHECK 2: Is this an App Modal?
        else if (modalTitle.toLowerCase().includes('app') || 
                 modalTitle.toLowerCase().includes('configure') ||
                 (titleEl && titleEl.placeholder && titleEl.placeholder.includes('App'))) {
            
            const app = isVaultRoute 
                ? state.master.apps.find(a => a.id === appId)
                : client?.projectData?.localApps?.find(a => a.id === appId || a.masterRefId === appId);
            
            if (app && modalBody) {
                console.log("✨ Repainting App Modal...");
                modalBody.innerHTML = `
                    ${renderAppModalInnerContent(app, safeClient)}
                    ${OL.renderAccessSection(app.id, 'app')}
                `;
            }
        }
    }
};

// Internal helper to handle the actual array logic
export function executeMappingToggle(appObj, fnId, event) {
    if (!appObj.functionIds) appObj.functionIds = [];
    
    const existingIdx = appObj.functionIds.findIndex(m => 
        (typeof m === 'string' ? m : m.id) === fnId
    );

    if (event && event.button === 2) { // Right Click
        if (existingIdx > -1) appObj.functionIds.splice(existingIdx, 1);
    } else {
        if (existingIdx === -1) {
            appObj.functionIds.push({ id: fnId, status: 'available' });
        } else {
            const m = appObj.functionIds[existingIdx];
            const stages = ['available', 'evaluating', 'primary'];
            const curIdx = stages.indexOf(m.status || 'available');
            m.status = stages[(curIdx + 1) % stages.length];
        }
    }
};

export function syncMasterRelationships(clientId) {
    const client = state.clients[clientId];
    if (!client) return;

    const localApps = client.projectData.localApps || [];
    const sharedMasterFns = client.sharedMasterIds || [];

    localApps.forEach(app => {
        // Find the original Master version of this app
        const masterApp = state.master.apps.find(ma => ma.id === app.masterRefId);
        if (!masterApp || !masterApp.functionIds) return;

        masterApp.functionIds.forEach(m => {
            const masterFnId = typeof m === 'string' ? m : m.id;

            // 🚀 THE CONDITION: If this function is already in the project's library...
            const isFnInProject = sharedMasterFns.includes(masterFnId) || 
                                 (client.projectData.localFunctions || []).some(lf => lf.id === masterFnId);

            if (isFnInProject) {
                // ...and the relationship doesn't exist locally yet
                const alreadyMapped = app.functionIds.some(localM => (localM.id || localM) === masterFnId);
                
                if (!alreadyMapped) {
                    // Set to 'available' as the default local relationship
                    app.functionIds.push({ id: masterFnId, status: 'available' });
                    console.log(`🔗 Auto-detected relationship: ${app.name} is now Available for ${masterFnId}`);
                }
            }
        });
    });
};

//======================= FUNCTIONS GRID  SECTION =======================//

// 1. RENDER FUNCTIONS GRID
export function openGlobalFunctionManager() {
    const fns = state.master.functions || [];

    const html = `
        <div class="modal-head" style="display:flex; align-items:center; gap:12px;">
            <i data-lucide="settings-2" style="width:20px; height:20px; color:var(--accent);"></i>
            <div class="modal-title-text">Master Function Groups</div>
            <div class="spacer"></div>
            <button class="btn small primary" onclick="OL.addNewMasterFunction()">
                <i data-lucide="plus" style="width:14px; height:14px; margin-right:6px;"></i> New Group
            </button>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body">
            <p class="small muted" style="margin-bottom: 20px;">
                Define global categories (e.g., 'CRM', 'Billing', 'Custodian') to organize your App Library and enable Benchmarking.
            </p>
            <div class="dp-manager-list">
                ${fns.map(fn => `
                    <div class="dp-manager-row" style="display:flex; align-items:center; justify-content:space-between; padding: 8px 0; border-bottom: 1px solid rgba(255,255,255,0.05);">
                        <div class="dp-name-cell" contenteditable="true" 
                             style="flex:1; cursor:text; outline:none; font-size:13px;"
                             onblur="OL.updateMasterFunction('${fn.id}', 'name', this.textContent); OL.persist();">
                            ${esc(fn.name)}
                        </div>
                        <div class="dp-action-cell">
                            <button class="card-delete-btn" style="position:static; opacity:0.4;" onclick="OL.deleteMasterFunction('${fn.id}')">
                                <i data-lucide="x" style="width:14px; height:14px;"></i>
                            </button>
                        </div>
                    </div>
                `).join('')}
                ${fns.length === 0 ? '<div class="empty-hint" style="padding: 20px; text-align: center;">No function groups defined yet.</div>' : ''}
            </div>
        </div>
    `;
    openModal(html);
    if (window.lucide) window.lucide.createIcons();
};


// ---- bridge: keep OL.*/window.* calls working until callers import directly ----
window.OL = window.OL || {};
Object.assign(window.OL, {
    openVaultDeploymentModal, filterMasterAppImport, promptAddApp,
    createMasterAppFromGrid, handleAppSave, updateAppMeta, openAppModal,
    handleAppTierSelection, addMasterAppTier, updateMasterAppTier,
    removeMasterAppTier, pushLocalAppToMaster, updateMasterApp,
    promoteAppToMaster, pushAppToClient, cloneMasterToLocal,
    provisionMasterAppInto, syncProjectFunctionsFromApps, ensurePartnerLibrary, reconcileProjectLibrary,
    addAppCapability, getEffectiveCapabilities, sortMappings,
    toggleCapabilityType, updateAppCapability, updateLocalCapability,
    removeAppCapability, removeLocalCapability, removeMasterCapabilityFromApp,
    pushSpecToMaster, filterMapList, executeMap, executeCreateAndMap,
    toggleAppFunction, executeMappingToggle, syncMasterRelationships,
    openGlobalFunctionManager
});
// These two are called bare (no OL./window. prefix) from sections still
// living in app.js (Functions Grid and beyond) — bridge onto window
// directly so those calls keep resolving after this module moves out.
window.renderAppsGrid = renderAppsGrid;
window.renderStatusLegendHTML = renderStatusLegendHTML;
