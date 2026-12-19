//======================= FEATURES / CLIENT DASHBOARD =======================//
// Extracted from app.js "CLIENT DASHBOARD SECTION" +
// "BUILD CLIENT PROFILE SETTINGS / LINK / DELETE PROFILE".
// Owns: the main client/partner registry grid, the "Add Client" flow,
// the client profile modal (modules, partner assignment, share link,
// delete), and the cross-client feature-sync ("Migration") action.

import { state, esc, uid, db, getActiveClient, persist, updateAndSync, switchClient, loadFullClient, getCurrentUserName } from '../core/data.js';
import { recordStatusChange, computeStatusKpis } from '../core/status-kpis.js';
import { applyNewProjectRoles } from '../core/default-roles.js';

//======================= CLIENT DASHBOARD SECTION =======================//

// A partner has full control (status, modules, delete) over a client project
// only when that partner created it themselves. A client assigned TO their
// portfolio by an admin is "Sphynx-owned" — the partner can view it and use
// the Sphynx-defined options, but can't customize or override it.
export function isPartnerCreatedClient(client, viewer) {
    return !!client?.meta?.createdByPartner && String(client?.meta?.partnerOwner) === String(viewer?.id);
}

// 1. CLIENT DASHBOARD & CORE MODULES
export function renderClientDashboard() {
    const container = document.getElementById("mainContent");
    if (!container) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');

    const activeView = state.dashboardView || localStorage.getItem('ol_dashboard_view') || 'cards';
    state.dashboardView = activeView;

    // A partner browsing their own portfolio gets a quick "Manage Access"
    // shortcut on each client card, instead of having to switch into that
    // client's whole workspace just to toggle which tabs it can see.
    const isPartnerViewer = getActiveClient()?.meta?.status === 'Partner' && !(window.FORCE_ADMIN === true);

    // Partners can define their own pipeline stages instead of the fixed
    // Sphynx status list — stored on the partner's own client record so
    // it's scoped to that partner only. Falls back to the standard list.
    const DEFAULT_PIPELINE_STATUSES = ['New Lead', 'Discovery', 'Scoping', 'Coaching', 'White Glove', 'Review Period', 'Ongoing Maintenance', 'Ad Hoc Maintenance', 'Former Client', 'Former Prospect', 'Partner'];
    const partnerRecord = isPartnerViewer ? getActiveClient() : null;
    const pipelineStatuses = (partnerRecord?.meta?.pipelineStatuses?.length ? partnerRecord.meta.pipelineStatuses : DEFAULT_PIPELINE_STATUSES);
    // Custom statuses only apply to clients the partner created themselves.
    // A client assigned to them by an admin (Sphynx-owned) always uses the
    // real Sphynx status list, so a partner can't relabel it into something
    // the rest of the system won't recognize.
    // A partner tracks each client in its portfolio on its OWN status (meta.partnerStatus), chosen from its own
    // list. It never touches the real Sphynx status (meta.status), which only an admin changes and which
    // everything else in the app reads. Admins keep seeing and setting the real status.
    const statusOptionsFor = (client) => isPartnerViewer ? pipelineStatuses : DEFAULT_PIPELINE_STATUSES;
    const shownStatusFor = (client) => {
        if (!isPartnerViewer) return client.meta?.status;
        const own = client.meta?.partnerStatus;
        if (own && pipelineStatuses.includes(own)) return own;
        return pipelineStatuses.includes(client.meta?.status) ? client.meta.status : pipelineStatuses[0];
    };
    const setStatusCall = (client) => isPartnerViewer ? `OL.updatePartnerStatus('${client.id}', this.value)` : `OL.updateClientStatus('${client.id}', this.value)`;
    
    // 🚀 FILTER LOGIC & PARTNER ISOLATION
    const activeFilter = state.dashboardFilter || 'All';
    let clients = state.clients ? Object.values(state.clients) : [];
    
    // 🛡️ SECURITY & PORTFOLIO GUARD
    const urlParams = new URLSearchParams(window.location.search);
    const accessToken = urlParams.get('access');
    const activeClient = getActiveClient();
    const isPartnerRoute = window.location.hash.includes('partner-dashboard');

    // 🤝 Apply portfolio filtering if on partner-dashboard OR in guest/access mode
    if (isPartnerRoute || window.IS_GUEST || accessToken) {
        // A partner login always sees ITS OWN portfolio, whatever project happens to be open.
        const loginPartnerId = (window.IS_GUEST === true && state.loginIsPartner) ? state.loginClientId : null;
        if (loginPartnerId || activeClient) {
            const partnerId = loginPartnerId || (activeClient.meta?.status === "Partner" 
                ? activeClient.id 
                : activeClient.meta?.partnerOwner);

            if (partnerId) {
                // Only clients actually managed by this partner — never the
                // partner's own account record itself.
                clients = OL.getPortfolioClients(partnerId);
            } else {
                clients = clients.filter(c => String(c.id) === String(activeClient.id));
            }
        }
    }

    const scopedClients = clients;   // counts on the status cards ignore the status filter and the search box
    // Apply Status Filter
    if (activeFilter !== 'All') {
        clients = clients.filter(c => shownStatusFor(c) === activeFilter);
    }

    // Apply the search bar as an actual filter on the visible grid, not
    // just the jump-to overlay below it — previously typing here only
    // populated a small floating dropdown of clickable matches and left
    // the card/list grid untouched, which reads as "search doesn't do
    // anything" if you're expecting the list itself to narrow down.
    const dashboardSearch = (state.dashboardSearch || '').toLowerCase().trim();
    if (dashboardSearch) {
        clients = clients.filter(c => (c.meta?.name || '').toLowerCase().includes(dashboardSearch));
    }
    
    // 🛡️ THE LOADING GUARD
    if (!state.clients || Object.keys(state.clients).length === 0) {
        if (!getActiveClient()) {
            container.innerHTML = `
                <div>
                    <div class="spinner"><i data-lucide="hourglass" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></div>
                    <h3 class="muted">Connecting to Registry...</h3>
                </div>`;
            return;
        }
    }

    container.innerHTML = `
        <div class="section-header search-header">
            <div>
                <h2>Registry & Command</h2>
                <div class="small muted">Quick access to projects and master systems</div>
            </div>

            <div class="header-actions">
                <button class="btn primary" onclick="OL.onboardNewClient()">+ Add Client</button>
                ${!isPartnerViewer && state.adminMode === true ? `<button class="btn small soft" onclick="OL.openStatusKpis()" title="Where projects are and how long they stay">Pipeline KPIs</button>` : ''}
                ${!isPartnerViewer ? `<button class="btn small warn" onclick="OL.pushFeaturesToAllClients()" title="Sync System Changes">Migration</button>` : ''}
                ${isPartnerViewer ? `<button class="btn small soft" onclick="OL.editPipelineStatuses()" title="Customize your pipeline stages">Edit Statuses</button>` : ''}
                ${isPartnerViewer ? `<button class="btn small soft" onclick="OL.openOnboardingWizard()" title="Guided setup" style="display:flex;align-items:center;gap:6px;">
                    <i data-lucide="rocket" style="width:14px;height:14px;"></i> Get Started
                </button>` : ''}
                <button class="btn small soft" onclick="state.dashboardView = state.dashboardView === 'list' ? 'cards' : 'list'; 
                         localStorage.setItem('ol_dashboard_view', state.dashboardView); 
                         renderClientDashboard();"
                        style="display:flex;align-items:center;gap:6px;">
                    <i data-lucide="${activeView === 'list' ? 'layout-grid' : 'list'}" style="width:14px;height:14px;"></i>
                    ${activeView === 'list' ? 'Card View' : 'List View'}
                </button>
            </div>
        </div>

        <div class="search-map-container search-map-container--full">
            <input type="text" id="global-command-search" class="modal-input" 
                   placeholder="Search clients or apps..." 
                   value="${esc(state.dashboardSearch || '')}"
                   oninput="const v=this.value; OL.reRenderPreservingFocus(() => { state.dashboardSearch = v; renderClientDashboard(); }); OL.handleGlobalSearch(v);">
            <div id="global-search-results" class="search-results-overlay"></div>
        </div>

        ${(() => {
            // Counter cards: one per visible status, click to filter. Which ones show is a per-person setting.
            const hiddenKey = `ol_status_cards_hidden_v1:${getCurrentUserName() || 'me'}`;
            let hidden;
            try { const v = JSON.parse(localStorage.getItem(hiddenKey) || 'null'); hidden = Array.isArray(v) ? v : null; } catch (e) { hidden = null; }
            if (!hidden) hidden = isPartnerViewer ? [] : ['Ad Hoc Maintenance', 'Former Client', 'Former Prospect', 'Partner'];
            const counts = {};
            scopedClients.forEach((c) => { const st = shownStatusFor(c); counts[st] = (counts[st] || 0) + 1; });
            const shown = pipelineStatuses.filter((st) => !hidden.includes(st) || st === activeFilter);
            const card = (label, n, active, click) => `
                <button type="button" onclick="${click}" title="${esc(label)}"
                        style="min-width:112px;padding:10px 14px;border-radius:12px;text-align:left;cursor:pointer;font:inherit;color:inherit;background:var(--panel);border:1px solid ${active ? 'var(--accent)' : 'var(--line)'};${active ? 'box-shadow:0 0 0 1px var(--accent);' : ''}display:flex;flex-direction:column;gap:2px;">
                    <span style="font-size:22px;font-weight:700;line-height:1.1;">${n}</span>
                    <span class="tiny muted" style="white-space:nowrap;">${esc(label)}</span>
                </button>`;
            const panel = state.statusCardsPanelOpen ? `
                <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:8px;padding:10px 12px;border:1px solid var(--line);border-radius:10px;">
                    <span class="tiny muted" style="margin-right:4px;">Show cards for:</span>
                    ${pipelineStatuses.map((st) => `<label class="tiny" style="display:flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" ${hidden.includes(st) ? '' : 'checked'} onchange="OL.toggleStatusCard('${esc(st)}')"> ${esc(st)}</label>`).join('')}
                </div>` : '';
            return `<div class="filter-bar" style="display:flex;flex-wrap:wrap;gap:10px;align-items:stretch;">
                ${card('All', scopedClients.length, activeFilter === 'All', "OL.setDashboardFilter('All')")}
                ${shown.map((st) => card(st, counts[st] || 0, activeFilter === st, `OL.setDashboardFilter('${esc(st)}')`)).join('')}
                <button type="button" class="btn small soft" onclick="OL.toggleStatusCardsPanel()" title="Choose which status cards show" style="align-self:center;display:flex;align-items:center;gap:6px;">
                    <i data-lucide="${state.statusCardsPanelOpen ? 'eye-off' : 'eye'}" style="width:14px;height:14px;"></i> ${state.statusCardsPanelOpen ? 'Done' : 'Show / hide'}
                </button>
            </div>${panel}`;
        })()}

        ${activeView === 'list' ? `
        <div style="display:flex;flex-direction:column;gap:2px;margin-top:10px;">
    
            ${clients.map(client => {
                const tasks = (client.projectData?.clientTasks || []);
                const openTasks = tasks.filter(t => (t.status !== 'Done' && t.status !== 'Approved'));
                const doneTasks = tasks.filter(t => (t.status === 'Done' || t.status === 'Approved'));
                const isExpanded = state.dashboardExpanded?.[client.id] !== false;
            
                return `
                    <div style="margin-bottom:4px;">
                        <div style="display:flex;align-items:center;gap:10px;padding:10px 16px;
                                    background:var(--panel-soft);border:1px solid var(--panel-border);
                                    border-radius:8px;cursor:pointer;transition:border-color 0.2s;"
                             onclick="OL.switchClient('${client.id}')"
                             onmouseover="this.style.borderColor='var(--accent)'"
                             onmouseout="this.style.borderColor='var(--panel-border)'">
                            <div style="width:28px;height:28px;border-radius:6px;background:var(--accent);
                                        color:#000;display:flex;align-items:center;justify-content:center;
                                        font-weight:900;font-size:11px;flex-shrink:0;">
                                ${esc(client.meta.name.substring(0,2).toUpperCase())}
                            </div>
                            <div style="flex:1;min-width:0;">
                                <div style="font-weight:700;font-size:13px;color:var(--text-main);">
                                    ${esc(client.meta.name)}
                                </div>
                                <div style="font-size:10px;color:var(--text-dim);">
                                    ${openTasks.length} open · ${doneTasks.length} done
                                </div>
                            </div>
                            <select class="status-pill-dropdown"
                                    onclick="event.stopPropagation()"
                                    onchange="event.stopPropagation(); ${setStatusCall(client)}"
                                    style="background: var(--bg-card); color: var(--text-muted); border: 1px solid rgba(255,255,255,0.1); border-radius: 4px; font-size: 10px; cursor: pointer; outline: none;">
                                ${statusOptionsFor(client).map(status => `
                                    <option value="${status}" ${shownStatusFor(client) === status ? 'selected' : ''}>${status}</option>
                                `).join('')}
                            </select>
                            ${window.FORCE_ADMIN === true ? `
                                <button class="btn tiny soft" onclick="event.stopPropagation(); OL.startPreview('${client.id}')" title="Preview what ${esc(client.meta.name)} sees (read-only, opens a new tab)">
                                    <i data-lucide="eye" style="width:11px;height:11px;"></i>
                                </button>
                            ` : ''}
                            ${isPartnerViewer ? `
                                <button class="btn tiny soft" onclick="event.stopPropagation(); OL.openPartnerClientModulesModal('${client.id}')" title="Manage Access">
                                    <i data-lucide="sliders-horizontal" style="width:11px;height:11px;"></i>
                                </button>
                            ` : `
                                <button class="btn tiny soft" onclick="event.stopPropagation(); OL.openClientProfileModal('${client.id}')" title="Settings">
                                    <i data-lucide="settings" style="width:11px;height:11px;"></i>
                                </button>
                            `}
                            ${openTasks.length ? `
                                <span onclick="event.stopPropagation();
                                              if(!state.dashboardExpanded) state.dashboardExpanded={};
                                              state.dashboardExpanded['${client.id}'] = !${isExpanded};
                                              renderClientDashboard();"
                                      style="width:20px;height:20px;border-radius:4px;
                                             background:var(--panel-soft);border:1px solid var(--panel-border);
                                             display:flex;align-items:center;justify-content:center;
                                             font-size:11px;font-weight:700;color:var(--text-dim);cursor:pointer;">
                                    ${isExpanded ? '−' : '+'}
                                </span>
                            ` : ''}
                        </div>
            
                        ${isExpanded && openTasks.length ? `
                            <div style="padding-left:44px;margin-top:2px;display:flex;flex-direction:column;gap:2px;">
                                ${openTasks.map(task => {
                                    const statusColors = {
                                        'Pending':     '#94a3b8',
                                        'In Progress': '#3b82f6',
                                        'Blocked':     '#ef4444',
                                        'Done':        '#22c55e'
                                    };
                                    const color = statusColors[task.status || 'Pending'];
                                    return `
                                        <div style="display:flex;align-items:center;gap:8px;
                                                    padding:7px 12px;
                                                    background:var(--panel-dark);
                                                    border:1px solid var(--panel-border);
                                                    border-radius:6px;cursor:pointer;transition:border-color 0.2s;"
                                             onclick="OL.switchClient('${client.id}');
                                                      setTimeout(()=>OL.openTaskInContext('${client.id}', '${task.id}'), 200);"
                                             onmouseover="this.style.borderColor='var(--accent)'"
                                             onmouseout="this.style.borderColor='var(--panel-border)'">
                                            <div style="width:8px;height:8px;border-radius:50%;
                                                        background:${color};flex-shrink:0;"></div>
                                            <span style="font-size:11px;color:var(--text-main);flex:1;">
                                                ${esc(task.name || task.title)}
                                            </span>
                                            ${task.dueDate ? `
                                                <span style="font-size:10px;color:var(--text-dim);font-family:monospace;">
                                                    ${OL.formatDayKey(OL.localDayKey(task.dueDate), {month:'short',day:'numeric'})}
                                                </span>
                                            ` : ''}
                                        </div>
                                    `;
                                }).join('')}
                            </div>
                        ` : ''}
                    </div>
                `;
            }).join('')}
            </div>
        ` : `
            <div class="cards-grid">

            ${clients.map(client => {
                const recentTasks = (client.projectData?.clientTasks || []).slice(-3).reverse();

                return `
                <div class="card client-card is-clickable" onclick="OL.switchClient('${client.id}')">
                    <div class="card-header">
                        <div class="card-title" 
                             contenteditable="true" 
                             spellcheck="false"
                             style="outline: none; border-bottom: 1px dashed transparent; transition: border 0.2s;"
                             onfocus="this.style.borderBottom='1px dashed var(--accent)'"
                             onclick="event.stopPropagation()"
                             onblur="this.style.borderBottom='1px dashed transparent'; OL.updateClientNameInline('${client.id}', this.innerText)"
                             onkeydown="if(event.key === 'Enter') { event.preventDefault(); this.blur(); }">
                             ${esc(client.meta.name)}
                        </div>
                        <select class="status-pill-dropdown" 
                                onclick="event.stopPropagation()" 
                                onchange="${setStatusCall(client)}"
                                style="background: var(--bg-card); color: var(--text-muted); border: 1px solid rgba(255,255,255,0.1); border-radius: 4px; font-size: 10px; cursor: pointer; outline: none;">
                            ${statusOptionsFor(client).map(status => `
                                <option value="${status}" ${shownStatusFor(client) === status ? 'selected' : ''}>${status}</option>
                            `).join('')}
                        </select>
                    </div>
                    <div class="card-body">
                        <div class="hover-preview-zone" style="position:relative; display:inline-block;">
                            <div class="small muted">Onboarded: ${client.meta.onboarded}</div>
                            <div class="task-preview-tooltip">
                                <div class="bold tiny accent" style="margin-bottom:5px; border-bottom:1px solid rgba(255,255,255,0.1); padding-bottom:3px;">Open Tasks</div>
                                ${recentTasks.length ? recentTasks.map(t => `<div class="tiny muted" style="margin-bottom:2px;">• ${esc(t.name)}</div>`).join('') : '<div class="tiny muted">No recent tasks</div>'}
                            </div>
                        </div>

                        <div class="card-footer-actions" style="margin-top:20px;">
                            <button class="btn small soft flex-1">Enter Project</button>
                            ${window.FORCE_ADMIN === true ? `
                            <button class="btn tiny soft" style="margin-left:8px;"
                                    onclick="event.stopPropagation(); OL.startPreview('${client.id}')"
                                    title="Preview what ${esc(client.meta.name)} sees (read-only, opens a new tab)">
                                <i data-lucide="eye" style="width:12px;height:12px;"></i>
                            </button>` : ''}
                            <button class="btn tiny soft" style="margin-left:8px;"
                                    onclick="event.stopPropagation(); ${isPartnerViewer ? `OL.openPartnerClientModulesModal('${client.id}')` : `OL.openClientProfileModal('${client.id}')`}"
                                    title="${isPartnerViewer ? 'Manage Access' : 'Settings'}">
                                <i data-lucide="${isPartnerViewer ? 'sliders-horizontal' : 'settings'}" style="width:12px;height:12px;"></i>
                            </button>
                        </div>
                    </div>
                </div>`;
            }).join('')}
        </div>
        `}
    `;

    // 🚀 Re-render Lucide icons for whatever we just injected. The outer
    // shell (buildLayout) only re-runs this on a full route/theme change,
    // so icons added by this function alone (view toggle, list-view
    // access/settings buttons) were staying blank until the next full
    // render — e.g. switching themes, which happens to trigger buildLayout.
    if (window.lucide) window.lucide.createIcons();

    // 🚀 Backfill full data for meta-only clients
    setTimeout(() => {
        const metaOnlyClients = Object.values(state.clients).filter(c => c._metaOnly);
        if (metaOnlyClients.length > 0) {
            console.log(`📥 Backfilling ${metaOnlyClients.length} clients...`);
            Promise.all(metaOnlyClients.map(c => OL.loadFullClient(c.id)))
                .then(() => {
                    console.log('✅ All clients loaded');
                    renderClientDashboard();
                });
        }
    }, 100);
};

// 2. CREATE CLIENT INCLUDING PROFILE ID & AUTO-CREATE DRIVE WORKSPACE
// Guided setup for a new client project: name, main contact, starting status, which tabs they see, and whether
// to make the Drive folder now. Everything is filled in and created in one step (createNewClient below).
const WIZARD_MODULES = [
    { id: 'checklist', label: 'Tasks' }, { id: 'intake', label: 'Intake' }, { id: 'apps', label: 'Apps' }, { id: 'functions', label: 'Functions' },
    { id: 'resources', label: 'Resources' }, { id: 'scoping', label: 'Scoping' }, { id: 'analysis', label: 'Analysis' },
    { id: 'how-to', label: 'How-To' }, { id: 'team', label: 'Team' },
];
export function onboardNewClient() {
    const statuses = ['New Lead', 'Discovery', 'Scoping', 'Coaching', 'White Glove', 'Review Period', 'Ongoing Maintenance', 'Ad Hoc Maintenance'];
    const field = (label, inner) => `<div style="display:flex; flex-direction:column; gap:4px; margin-bottom:12px;"><label class="tiny muted" style="font-size:10px; font-weight:600;">${label}</label>${inner}</div>`;
    openModal(`
        <div class="modal-head"><div class="modal-title-text">New client</div><div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button></div>
        <div class="modal-body" style="max-width:560px;">
            <p class="tiny muted" style="margin-bottom:14px;">Set up the basics now. Everything here can be changed later from the client's profile.</p>
            ${field('Client name', '<input id="nc-name" type="text" class="modal-input" placeholder="e.g. Harris & Harris Wealth" autofocus>')}
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
                ${field('Main contact name', '<input id="nc-contact" type="text" class="modal-input" placeholder="Optional">')}
                ${field('Main contact email', '<input id="nc-email" type="email" class="modal-input" placeholder="Optional. Used to match their emails and meetings">')}
            </div>
            ${field('Starting status', `<select id="nc-status" class="modal-input">${statuses.map((x) => `<option value="${x}">${x}</option>`).join('')}</select>`)}
            ${field('Tabs they can see', `<div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px;">${WIZARD_MODULES.map((m) => `
                <label style="display:flex; align-items:center; gap:6px; font-size:12px;"><input type="checkbox" class="nc-mod" value="${m.id}" ${m.id === 'checklist' ? 'checked' : ''}> ${m.label}</label>`).join('')}</div>
                <div class="tiny muted">Client Requests and Maintenance & Hours are on by default. Add or remove any of these later.</div>`)}
            <label style="display:flex; align-items:center; gap:6px; font-size:12px; margin-bottom:14px;"><input id="nc-drive" type="checkbox" checked> Create their Google Drive folder now</label>
            <div style="display:flex; justify-content:flex-end; gap:10px;">
                <button class="btn soft" onclick="OL.closeModal()">Cancel</button>
                <button class="btn primary" onclick="OL.submitNewClientWizard()">Create client</button>
            </div>
        </div>`);
}

export async function submitNewClientWizard() {
    const name = (document.getElementById('nc-name')?.value || '').trim();
    if (!name) { alert('Enter the client\'s name.'); return; }
    const contact = (document.getElementById('nc-contact')?.value || '').trim();
    const email = (document.getElementById('nc-email')?.value || '').trim();
    if (email && !/^\S+@\S+\.\S+$/.test(email)) { alert('That email address does not look right.'); return; }
    const status = document.getElementById('nc-status')?.value || 'Discovery';
    const modules = Array.from(document.querySelectorAll('.nc-mod')).filter((c) => c.checked).map((c) => c.value);
    const makeDrive = document.getElementById('nc-drive')?.checked !== false;
    OL.closeModal();
    await createNewClient({ name, contact, email, status, modules, makeDrive });
}

export async function createNewClient({ name, contact = '', email = '', status = 'Discovery', modules = ['checklist'], makeDrive = true, navigate = true } = {}) {
  if (!name) return null;
  
  const clientId = "c-" + Date.now();
  const newClientObj = {
    id: clientId,
    publicToken: "access_" + Math.random().toString(36).slice(2, 12),
    googleDriveFolderId: null,
    driveSubfolders: {},
    meta: {
      name,
      onboarded: new Date().toLocaleDateString(),
      createdDate: new Date().toISOString(),
      status,
    },
    modules: Object.fromEntries(['checklist', 'intake', 'apps', 'functions', 'resources', 'scoping', 'analysis', 'how-to', 'team'].map((id) => [id, modules.includes(id)])),
    permissions: {
      apps: "full",
      functions: "full",
      resources: "full",
      scoping: "full",
      checklist: "full",
      team: "full",
      "how-to": "full",
      analysis: "full"
    },
    projectData: {
      localApps: [],
      localFunctions: [],
      localAnalyses: [],
      localResources: [],
      localHowTo: [],
      scopingSheets: [{ id: "initial", lineItems: [] }],
      clientTasks: [],
      teamMembers: (contact || email) ? [{ id: uid(), name: contact || name, email, isPrimaryContact: true, roles: [] }] : [],
      stages: [],
      workflows: [],
    },
    sharedMasterIds: [],
  };

  applyNewProjectRoles(newClientObj);   // the default person for each role (Templates & settings)

  // 1. Assign to local state & provision templates
  state.clients[clientId] = newClientObj;
  OL.provisionSphynxTemplates(clientId);
  if (status === 'Ongoing Maintenance' && typeof OL.onClientBecameOngoing === 'function') OL.onClientBecameOngoing(newClientObj);
  state.activeClientId = clientId;

  // 2. Persist initial state to Supabase
  await OL.persist();

  // 3. Auto-create Google Drive folder & subfolders
  let driveFolderId = null;
  if (makeDrive && typeof OL.resolveClientDriveFolder === "function") {
    try {
      console.log(`📁 Creating Google Drive workspace for ${name}...`);
      const driveResult = await OL.resolveClientDriveFolder(clientId);
      if (driveResult?.folderId) {
        driveFolderId = driveResult.folderId;
        state.clients[clientId].googleDriveFolderId = driveResult.folderId;
        state.clients[clientId].driveSubfolders = driveResult.subfolders;
        await OL.persist();
      }
    } catch (err) {
      console.warn("Automated Drive creation skipped or failed:", err);
    }
  }

  // 4. Create App Notification for Sphynx Team Members
  const notificationId = "notif-" + Date.now();
  const driveUrl = driveFolderId 
    ? `https://drive.google.com/drive/folders/${driveFolderId}`
    : null;

  const teamNotification = {
    id: notificationId,
    type: "client_onboarded",
    title: "New Client Onboarded",
    message: `${name} has been onboarded to Operations Library.`,
    clientId: clientId,
    clientName: name,
    driveUrl: driveUrl,
    createdByName: state.currentUser?.name || "Team Member",
    createdAt: new Date().toISOString(),
    readBy: [state.currentUser?.id].filter(Boolean),
  };

  state.notifications = state.notifications || [];
  state.notifications.unshift(teamNotification);

  await OL.persist();

  if (typeof OL.renderNotifications === "function") {
    OL.renderNotifications();
  }
  if (typeof OL.showToast === "function") {
    OL.showToast(`Notification sent to Sphynx Team for ${name}`);
  }

  // 5. Navigate to client view
  if (navigate) location.hash = "#/client-tasks";
  return clientId;
}

// The three standard "Reference" section resources every project should
// have (Naming Conventions, Folder Hierarchy, Compliance Documents) —
// shared by provisionSphynxTemplates (new clients) and
// backfillReferenceResources (existing clients missing them). A function,
// not a static array, since Folder Hierarchy's tree ids and Compliance
// Documents' file ids need to be fresh each time this is provisioned.
function referenceTemplates() {
    return [
        { name: "Naming Conventions", type: "Reference", adminPinned: true,
          // Pre-loaded with the standard patterns; edit per client.
          data: {
            household: { individual: 'Last, First', jointSame: 'Last, First & Spouse First', jointDiff: 'Last, First & Spouse Last, Spouse First' },
            folders:   { individual: 'Last, First', jointSame: 'Last, First & Spouse First', jointDiff: 'Last & Spouse Last' }
          }
        },
        // The folder tree belongs to Folder Hierarchy (it used to be put on
        // Naming Conventions, which has its own form and never showed it).
        { name: "Folder Hierarchy", type: "Reference", adminPinned: true,
            tree: [
                { 
                    id: "root-clients", 
                    name: "Clients", 
                    children: [
                        { 
                            id: "naming-bridge", 
                            name: "{folderNamingConventions}", 
                            children: [
                                { id: "tax-" + Date.now(), name: "Tax", children: [] },
                                { id: "estate-" + Date.now(), name: "Estate", children: [] },
                                { id: "ins-" + Date.now(), name: "Insurance", children: [] }
                            ] 
                        }
                    ] 
                }
            ]
        },
        { name: "Compliance Documents", type: "Compliance", adminPinned: true, 
          isContainer: true, // Custom flag for specific UI
          files: [
              { name: "ADV", url: "", id: uid() },
              { name: "CRS", url: "", id: uid() },
              { name: "Privacy Policy", url: "", id: uid() }
          ] 
        }
    ];
}

export function provisionSphynxTemplates(clientId) {
    const client = state.clients[clientId];
    if (!client) return;

    if (!client.projectData.localResources) client.projectData.localResources = [];
    const currentResources = client.projectData.localResources;

    // 🏛️ System Level
    const systemTemplates = [
        { name: "Sphynx Client Agreement", type: "Legal", systemPinned: true },
    ];

    if (client.meta.status === 'Ongoing Maintenance') {
        systemTemplates.push({ name: "Maintenance Time Tracker and Zapier Error Log", type: "Reference", systemPinned: true });
    }

    const allToProvision = [...systemTemplates, ...referenceTemplates()];

    allToProvision.forEach(temp => {
        const exists = currentResources.some(r => r.name === temp.name);
        if (!exists) {
            currentResources.push({
                ...temp,
                id: 'sys-' + uid(),
                isLocked: true,
                description: "Standard Sphynx Asset.",
                createdDate: new Date().toISOString(),
                steps: [],
                data: temp.data || {}
            });
        }
    });
};

// ---- ONE-TIME BACKFILL: add any missing "Reference" section resources
// (Naming Conventions, Folder Hierarchy, Compliance Documents) to older
// projects that predate them. Console-only, not wired to any button:
//   OL.backfillReferenceResources()                    // every client
//   OL.backfillReferenceResources(['c-1', 'c-2', ...])  // just these
// Shares referenceTemplates() with provisionSphynxTemplates (the new-client
// path), so a client is only ever missing exactly what's genuinely absent
// — same by-name existence check, nothing duplicated for a client that
// already has all three. Never touches "Sphynx Client Agreement" or the
// Ongoing-Maintenance-only time tracker — this is scoped to the Reference
// section specifically, not a full re-provision.
export async function backfillReferenceResources(clientIds) {
    const results = [];
    const ids = (clientIds && clientIds.length) ? clientIds : Object.keys(state.clients || {});
    for (const clientId of ids) {
        await loadFullClient(clientId).catch(() => null);
        const client = state.clients?.[clientId];
        if (!client) { results.push({ clientId, error: 'Client not found' }); continue; }

        const added = [];
        await updateAndSync(() => {
            if (!client.projectData) client.projectData = {};
            if (!client.projectData.localResources) client.projectData.localResources = [];
            const currentResources = client.projectData.localResources;

            referenceTemplates().forEach(temp => {
                const exists = currentResources.some(r => r.name === temp.name);
                if (exists) return;
                currentResources.push({
                    ...temp,
                    id: 'sys-' + uid(),
                    isLocked: true,
                    description: "Standard Sphynx Asset.",
                    createdDate: new Date().toISOString(),
                    steps: [],
                    data: temp.data || {}
                });
                added.push(temp.name);
            });
        }, clientId);

        if (added.length) results.push({ clientId, clientName: client.meta?.name, added });
    }
    console.log('Reference backfill complete —', results.length, 'client(s) needed something:', results);
    return results;
}

//=======BUILD CLIENT PROFILE SETTINGS / LINK / DELETE PROFILE ===========//

export function getDynamicPartners() {
    return Object.values(state.clients)
        .filter(c => c.meta.status === "Partner")
        .map(c => ({
            id: c.id,
            name: c.meta.name,
            logo: ""
        }));
};

OL.resolveClientDriveFolder = async function(clientId) {
    const client = state.clients?.[clientId];
    if (!client) return;

    const clientName = client.meta?.name || 'Unnamed Client';

    try {
        const { data, error } = await db.functions.invoke('google-drive-sync', {
            body: { action: 'get_or_create_client_folder', clientName, clientId }
        });

        if (error) {
            console.error('Drive Sync Edge Function Error:', error);

            // Extract the JSON payload returned from the Edge Function
            let errorDetails = error.message || 'Unknown Edge Function Error';
            try {
                const responseBody = await error.context.json();
                errorDetails = responseBody.message || responseBody.error || JSON.stringify(responseBody);
            } catch (e) {
                // Response context couldn't be parsed as JSON
            }

            alert(`Drive Sync Error (${error.name}):\n${errorDetails}`);
            return;
        }

        if (data?.folderId) {
            client.googleDriveFolderId = data.folderId;
            client.driveSubfolders = data.subfolders;

            // Save folder ID to workspace_clients
            await db.from('workspace_clients')
                .update({ google_drive_folder_id: data.folderId })
                .eq('id', clientId);

            OL.persist();
            
            // Re-render modal if open
            if (typeof OL.openClientProfileModal === 'function') {
                OL.openClientProfileModal(clientId);
            }
            return data;
        }
    } catch (err) {
        console.error('Network / Execution Error during Drive lookup:', err);
        alert('Failed to connect to Google Drive sync service.');
    }
};

window.OL = window.OL || {};
window.OL.resolveClientDriveFolder = OL.resolveClientDriveFolder;

// Define and attach directly to the OL namespace
OL.renderClientDriveCard = function(clientId) {
    const client = state.clients?.[clientId];
    if (!client) return '';

    const folderId = client.googleDriveFolderId || client.meta?.googleDriveFolderId;

    return `
        <div class="card-section" style="margin-top: 12px;">
            <div style="display: flex; justify-content: space-between; align-items: center;">
                <div style="display: flex; align-items: center; gap: 8px;">
                    <i data-lucide="folder-git-2" style="width: 16px; height: 16px; color: var(--accent);"></i>
                    <div>
                        <strong style="font-size: 12px; display: block;">Google Drive Folder</strong>
                        <span class="tiny muted">Sync recordings, task attachments, and snapshots</span>
                    </div>
                </div>
                <div>
                    ${folderId ? `
                        <a href="https://drive.google.com/drive/folders/${folderId}" target="_blank" class="btn tiny soft" style="display: inline-flex; align-items: center; gap: 4px; text-decoration: none;">
                            <i data-lucide="external-link" style="width: 11px; height: 11px;"></i> Open Drive
                        </a>
                    ` : `
                        <button class="btn tiny primary" onclick="OL.resolveClientDriveFolder('${clientId}').then(() => OL.openClientProfileModal('${clientId}'))">
                            <i data-lucide="folder-plus" style="width: 11px; height: 11px;"></i> Link Drive Folder
                        </button>
                    `}
                </div>
            </div>

            ${folderId ? `
                <div class="tiny muted monospace" style="margin-top: 8px; background: rgba(0,0,0,0.15); padding: 4px 6px; border-radius: 4px; word-break: break-all;">
                    Folder ID: ${esc(folderId)}
                </div>
            ` : ''}
        </div>
    `;
};

// Expose explicitly to window to prevent ReferenceErrors in template string evaluation
window.renderClientDriveCard = OL.renderClientDriveCard;
window.OL.renderClientDriveCard = OL.renderClientDriveCard;

export function openClientProfileModal(clientId) {
    if (window.OL?.isClientLogin?.()) return;   // clients never open project settings
    const client = state.clients[clientId];
    if (!client) return;

    // A partner can't be linked to its own portal (that is how a partner ended up in its own portfolio).
    const dynamicPartners = OL.getDynamicPartners().filter(p => String(p.id) !== String(client.id));
    const currentPartnerId = client.meta.partnerOwner || "";

    const partnerDropdownHtml = `
        <div class="card-section" style="margin-top: 20px; padding: 15px; background: rgba(var(--accent-rgb), 0.05); border: 1px solid var(--accent); border-radius: 8px;">
            <label class="modal-section-label" style="color: var(--accent);">LINK TO PARTNER PORTAL</label>
            <div style="margin-top: 10px;">
                <select class="modal-input tiny" 
                        style="width: 100%; cursor: pointer;"
                        onchange="OL.handlePartnerAssignment('${client.id}', this.value)">
                    <option value="">-- No Partner (Direct Sphynx Client) --</option>
                    ${dynamicPartners.map(p => `
                        <option value="${p.id}" ${currentPartnerId === p.id ? 'selected' : ''}>
                            ${p.logo}${esc(p.name)}
                        </option>
                    `).join('')}
                </select>
                <p class="tiny muted" style="margin-top: 8px;">
                    ${currentPartnerId ? `This project is managed under the <b>${state.clients[currentPartnerId]?.meta.name}</b> portfolio.` : 'This is a standalone project.'}
                </p>
            </div>
        </div>
    `;

    const folderId = client.googleDriveFolderId || client.meta?.googleDriveFolderId;

    const html = `
        <div class="modal-head" style="display:flex; align-items:center; gap:8px;">
            <span class="modal-title-text" style="white-space:nowrap;">Client Profile:</span>
            <input type="text" 
                   class="modal-input tiny bold" 
                   style="font-size:16px; font-weight:bold; flex:1; min-width:180px;" 
                   value="${esc(client.meta.name || '')}" 
                   onchange="OL.updateClientNameInline('${client.id}', this.value)"
                   placeholder="Project Name">
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body" style="max-width:820px;">
            ${window.FORCE_ADMIN === true ? `
            <div style="display:flex; align-items:center; gap:12px; margin-bottom:14px;">
                <button class="btn small primary" style="white-space:nowrap;" onclick="OL.startPreview('${client.id}')">
                    <i data-lucide="eye" style="width:13px;height:13px;"></i> Preview what they see
                </button>
                <span class="tiny muted">Opens this ${client.meta.status === 'Partner' ? "partner's" : "client's"} portal in a new tab, the way their own login shows it. Read-only: nothing you click there is saved.</span>
            </div>` : ''}
            ${partnerDropdownHtml}
            <label class="modal-section-label">Active Modules (Client Access)</label>
            <div id="module-selection" class="card-section" style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px 16px;">
                ${[
                    { id: 'checklist', label: 'Tasks' },
                    { id: 'intake', label: 'Intake Questionnaire' },
                    { id: 'apps', label: 'Apps' },
                    { id: 'functions', label: 'Functions' },
                    { id: 'resources', label: 'Resources' },
                    { id: 'visualizer', label: 'Flow Map' },
                    { id: 'scoping', label: 'Scoping' },
                    { id: 'analysis', label: 'Analysis' },
                    { id: 'how-to', label: 'How-To' },
                    { id: 'team', label: 'Team' },
                    { id: 'data', label: 'Data' },
                    { id: 'errors', label: 'Error Tracking' },
                    { id: 'client-requests', label: 'Client Requests' },
                    { id: 'maintenance', label: 'Maintenance & Hours' }
                ].map(m => `
                    <label style="display:flex; align-items:center; gap:8px; font-size:11px; cursor:pointer;">
                        <input type="checkbox" 
                            ${isClientModuleOn(client, m.id) ? 'checked' : ''} 
                            onchange="OL.toggleClientModule('${clientId}', '${m.id}')">
                        ${m.label}
                    </label>
                `).join('')}
            </div>
            
            ${client.meta.status === 'Partner' ? `
            <label class="modal-section-label">Business Manager Access (Partner)</label>
            <div id="business-module-selection" class="card-section" style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px 16px;">
                <p class="tiny muted" style="margin:0 0 4px; grid-column:1/-1;">Controls which of THIS partner's own Business Manager tabs they can see. Data shown is automatically limited to clients assigned to them above.</p>
                ${[
                    { id: 'tasks', label: 'Task Manager' },
                    { id: 'financials', label: 'Financials' },
                    { id: 'communications', label: 'Communications' },
                    { id: 'time-reports', label: 'Time Reports' },
                    { id: 'calendar', label: 'Calendar' }
                ].map(m => `
                    <label style="display:flex; align-items:center; gap:8px; font-size:11px; cursor:pointer;">
                        <input type="checkbox" 
                            ${client.businessModules?.[m.id] ? 'checked' : ''} 
                            onchange="OL.toggleClientBusinessModule('${clientId}', '${m.id}')">
                        ${m.label}
                    </label>
                `).join('')}
            </div>
            ` : ''}

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px; align-items:start;">
                <div>
                    <label class="modal-section-label">Project Metadata</label>
                    <div class="card-section">
                        <div class="small" style="display:flex; align-items:center; gap:8px;">
                            Status:
                            <select class="modal-input tiny" style="width:auto; flex:1;" onchange="OL.updateClientStatus('${clientId}', this.value)">
                                ${['New Lead', 'Discovery', 'Scoping', 'Coaching', 'White Glove', 'Review Period', 'Ongoing Maintenance', 'Ad Hoc Maintenance', 'Former Client', 'Former Prospect', 'Partner'].map(s => `
                                    <option value="${s}" ${client.meta.status === s ? 'selected' : ''}>${s}</option>
                                `).join('')}
                            </select>
                        </div>
                        <div class="small" style="margin-top:6px;">Onboarded: ${client.meta.onboarded}</div>
                    </div>
                </div>

                <div>
                    <label class="modal-section-label">Role Defaults</label>
                    <div class="card-section">
                        <p class="tiny muted" style="margin:0;">
                            Who this project auto-suggests for each role's work (e.g. client follow-ups). Comp and
                            actual task assignments are tracked per working round instead — see that round's
                            Role Assignments & Comp button on the Scoping tab.
                        </p>
                        <button class="btn tiny soft full-width" style="margin-top:8px;" onclick="OL.closeModal(); OL.openRoleDefaultsModal('${clientId}')">
                            <i data-lucide="percent" style="width:12px;height:12px;"></i> Open Role Defaults
                        </button>
                    </div>
                </div>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px; align-items:start;">
                <div>
                    <label class="modal-section-label">Partner / Client Login</label>
                    <div class="card-section">
                        <p class="tiny muted" style="margin:0;">Generate a one-time setup link so they can create their own login.</p>
                        <input type="email" id="setupEmail-${clientId}" class="modal-input small" style="margin-top:8px;"
                               placeholder="their@email.com" value="${client.meta.setupEmail || ''}">
                        <button class="btn tiny primary" style="margin-top:8px; width:100%;" onclick="OL.copySetupLink('${clientId}')">Generate & Copy Setup Link</button>
                    </div>
                </div>

                <!-- GOOGLE DRIVE WORKSPACE FOLDER INTEGRATION -->
                <div>
                    <label class="modal-section-label">Google Drive Folder</label>
                    <div class="card-section">
                        <p class="tiny muted" style="margin:0 0 8px 0;">Root folder for Zoom recordings, task attachments, and app snapshots.</p>
                        ${folderId ? `
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
                                <input type="text" class="modal-input small monospace" value="${esc(folderId)}" readonly style="flex:1;">
                                <a href="https://drive.google.com/drive/folders/${esc(folderId)}" target="_blank" class="btn tiny soft" style="display:inline-flex; align-items:center; gap:4px; text-decoration:none;">
                                    <i data-lucide="external-link" style="width:12px;height:12px;"></i> Drive
                                </a>
                            </div>
                        ` : `
                            <button class="btn tiny primary" style="width:100%; display:inline-flex; align-items:center; justify-content:center; gap:6px;" onclick="OL.resolveClientDriveFolder('${clientId}').then(() => OL.openClientProfileModal('${clientId}'))">
                                <i data-lucide="folder-plus" style="width:12px;height:12px;"></i> Find / Create Drive Folder
                            </button>
                        `}
                    </div>
                </div>
            </div>

            <div style="display:grid; grid-template-columns:1fr 1fr; gap:16px; align-items:start;">
                <div>
                    <label class="modal-section-label">Gmail Auto-Labeling</label>
                    <div class="card-section">
                        <label style="display:flex; align-items:center; gap:8px; font-size:11px; cursor:pointer;">
                            <input type="checkbox" ${client.meta.gmailLabelEnabled ? 'checked' : ''} onchange="OL.toggleGmailLabelForClient('${clientId}', this.checked)">
                            Auto-label incoming emails for this project
                        </label>
                        <p class="tiny muted" style="margin:4px 0 8px 0;">
                            Matches each synced email's sender/recipients against this project's Team tab addresses.
                        </p>
                        <input type="text" id="gmail-label-input-${clientId}" class="modal-input small"
                               placeholder="Label name"
                               value="${esc(client.meta.gmailLabel || client.meta.name || '')}"
                               ${client.meta.gmailLabelEnabled ? '' : 'disabled'}
                               onchange="OL.updateGmailLabelName('${clientId}', this.value)">
                    </div>
                </div>

                <div>
                    <label class="modal-section-label">Error Tracking</label>
                    <div class="card-section">
                        <p class="tiny muted" style="margin:0 0 6px 0;">
                            Send this project's ID as <code>client_id</code> in the Zap payload for direct matching.
                        </p>
                        <div style="display:flex; gap:8px; margin-bottom:8px;">
                            <input type="text" class="modal-input small monospace" value="${esc(clientId)}" readonly style="flex:1;">
                            <button class="btn tiny soft" onclick="navigator.clipboard.writeText('${esc(clientId)}'); alert('Project ID copied!');">Copy</button>
                        </div>
                        <input type="text" class="modal-input small"
                               placeholder="Tracking Sheet ID (optional, legacy)"
                               value="${esc(client.meta.errorSheetId || '')}"
                               onchange="OL.updateErrorSheetId('${clientId}', this.value)">
                    </div>
                </div>
            </div>

            <label class="modal-section-label">Danger Zone</label>
            <div class="card-section">
                <p class="tiny muted" style="margin-bottom: 12px; padding-left: 8px;">Permanently delete this client and all associated project data. This cannot be undone.</p>
                <button class="btn small" 
                        style="background: #ef4444; color: white; width: 100%;" 
                        onclick="OL.deleteClient('${clientId}')">
                    Delete Project
                </button>
            </div>
        </div>
    `;
    openModal(html);
    if (window.lucide) lucide.createIcons();
};

// Partner-facing version of the Client Profile modal for one of THEIR OWN
// managed clients (client.meta.partnerOwner === them) — module access
// checklist + login setup, same as the admin modal, minus the admin-only
// sections (partner re-assignment, Sphynx business config, error tracking
// IDs). Delete only shows for clients the partner created themselves
// (meta.createdByPartner) — not ones an admin assigned to their portfolio.
export function openPartnerClientModulesModal(clientId) {
    if (window.OL?.isClientLogin?.()) return;   // clients never open project settings
    const client = state.clients[clientId];
    if (!client) return;

    const viewer = getActiveClient();
    const canDelete = isPartnerCreatedClient(client, viewer);
    const ownedBySphynx = !canDelete;

    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Client Access: ${esc(client.meta.name)}</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body">
            <p class="tiny muted" style="margin-bottom:10px;">Choose which tabs ${esc(client.meta.name)} can see in their project workspace.</p>
            <label class="modal-section-label">Active Modules (Client Access)</label>
            ${ownedBySphynx ? `<p class="tiny muted" style="margin:0 0 8px;">This client is managed by Sphynx — Sphynx's tab selections apply here and can't be changed from your portfolio. You have full control over the modules for clients you create yourself.</p>` : ''}
            <div class="card-section">
                ${[
                    { id: 'checklist', label: 'Tasks' },
                    { id: 'intake', label: 'Intake Questionnaire' },
                    { id: 'apps', label: 'Apps' },
                    { id: 'functions', label: 'Functions' },
                    { id: 'resources', label: 'Resources' },
                    { id: 'visualizer', label: 'Flow Map' },
                    { id: 'scoping', label: 'Scoping' },
                    { id: 'analysis', label: 'Analysis' },
                    { id: 'how-to', label: 'How-To' },
                    { id: 'team', label: 'Team' },
                    { id: 'data', label: 'Data' },
                    { id: 'client-requests', label: 'Client Requests' },
                    { id: 'maintenance', label: 'Maintenance & Hours' }
                ].map(m => `
                    <label style="display:flex; align-items:center; gap:8px; font-size:11px; cursor:${ownedBySphynx ? 'default' : 'pointer'}; ${ownedBySphynx ? 'opacity:0.6;' : ''}">
                        <input type="checkbox" 
                            ${isClientModuleOn(client, m.id) ? 'checked' : ''} 
                            ${ownedBySphynx ? 'disabled' : `onchange="OL.toggleClientModule('${clientId}', '${m.id}')"`}>
                        ${m.label}
                    </label>
                `).join('')}
            </div>

            <label class="modal-section-label">Login Setup</label>
            <div class="card-section">
                <p class="tiny muted">Generate a one-time setup link so ${esc(client.meta.name)} can create their own login.</p>
                <input type="email" id="setupEmail-${clientId}" class="modal-input small"
                       placeholder="their@email.com" value="${client.meta.setupEmail || ''}">
                <div style="display:flex; gap:8px; margin-top:8px;">
                    <button class="btn tiny primary" onclick="OL.copySetupLink('${clientId}')">Generate & Copy Setup Link</button>
                </div>
            </div>

            ${canDelete ? `
            <label class="modal-section-label">Danger Zone</label>
            <div class="card-section">
                <p class="tiny muted" style="margin-bottom: 12px; padding-left: 8px;">Permanently delete this client and all associated project data. This cannot be undone.</p>
                <button class="btn small" 
                        style="background: #ef4444; color: white; width: 100%;" 
                        onclick="OL.deleteClient('${clientId}')">
                    Delete Project
                </button>
            </div>
            ` : ''}
        </div>
    `;
    openModal(html);
};

// ================= PARTNER TEMPLATE LIBRARY: PUSH TO A MANAGED CLIENT =================
// Lets a Partner push one of their own local resources/analyses/how-to
// guides down into one of the clients they manage. Complements the
// existing admin-only "Promote to Master" actions already on each of
// those items (that stays as-is — this is the other direction).

const SOP_ITEM_TYPE_CONFIG = {
    resource: { arrayKey: 'localResources', label: 'Resource' },
    analysis: { arrayKey: 'localAnalyses', label: 'Analysis' },
    howto: { arrayKey: 'localHowTo', label: 'How-To Guide' }
};

export function openPushLocalItemToClientModal(itemType, itemId) {
    const config = SOP_ITEM_TYPE_CONFIG[itemType];
    if (!config) return;

    const sourceClient = getActiveClient();
    const item = sourceClient?.projectData?.[config.arrayKey]?.find(x => x.id === itemId);
    if (!item) { alert(`Couldn't find that ${config.label.toLowerCase()}.`); return; }

    // Only the partner's own managed clients are valid push targets.
    const managedClients = Object.values(state.clients || {})
        .filter(c => String(c.meta?.partnerOwner) === String(sourceClient.id))
        .sort((a, b) => (a.meta?.name || '').localeCompare(b.meta?.name || ''));

    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Push "${esc(item.name || item.title)}" to a Client</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body">
            ${managedClients.length === 0 ? `
                <p class="tiny muted">You don't have any clients assigned to you yet.</p>
            ` : `
                <label class="modal-section-label">Client</label>
                <select id="push-item-client" class="modal-input">
                    <option value="">Select a client...</option>
                    ${managedClients.map(c => `<option value="${c.id}">${esc(c.meta?.name || c.id)}</option>`).join('')}
                </select>
                <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:20px;">
                    <button class="btn soft" onclick="OL.closeModal()">Cancel</button>
                    <button class="btn primary" onclick="OL.pushLocalItemToClient('${itemType}', '${itemId}', document.getElementById('push-item-client').value)">Push</button>
                </div>
            `}
        </div>
    `;
    openModal(html);
};

export function pushLocalItemToClient(itemType, itemId, targetClientId) {
    const config = SOP_ITEM_TYPE_CONFIG[itemType];
    if (!config) return;
    if (!targetClientId) { alert('Pick a client first.'); return; }

    const sourceClient = getActiveClient();
    const item = sourceClient?.projectData?.[config.arrayKey]?.find(x => x.id === itemId);
    if (!item) return;

    updateAndSync(() => {
        const targetClient = state.clients[targetClientId];
        if (!targetClient) return;
        if (!targetClient.projectData) targetClient.projectData = {};
        if (!targetClient.projectData[config.arrayKey]) targetClient.projectData[config.arrayKey] = [];

        const copy = JSON.parse(JSON.stringify(item));
        copy.id = uid();
        copy.pushedFrom = { partnerId: sourceClient.id, originalId: item.id };
        copy.createdAt = new Date().toISOString();

        targetClient.projectData[config.arrayKey].push(copy);
    }, targetClientId);

    OL.closeModal();
    alert(`"${item.name || item.title}" pushed to ${state.clients[targetClientId]?.meta?.name || targetClientId}.`);
};

// Modules clients see unless they are switched off (every other module is off until switched on).
// Client Requests was always visible before it had a checkbox, so existing projects keep it.
// Maintenance & Hours still only appears for Ongoing / Ad Hoc Maintenance projects.
const DEFAULT_ON_MODULES = ['client-requests', 'maintenance'];
export function isClientModuleOn(client, moduleId) {
    const v = client?.modules?.[moduleId];
    return DEFAULT_ON_MODULES.includes(moduleId) ? v !== false : v === true;
}

// ---- Where a client lands ----
// Everyone lands on the project dashboard (features/client-home.js); there is no per-project home page to pick any more.
export function clientHomeHref() {
    return '#/client-home';
}

export function toggleClientModule(clientId, moduleId) {
    const client = state.clients[clientId];
    const viewer = getActiveClient();
    const isPartnerViewer = viewer?.meta?.status === 'Partner' && !(window.FORCE_ADMIN === true);
    if (isPartnerViewer && !isPartnerCreatedClient(client, viewer)) {
        // Sphynx-owned client: Sphynx's module selection overrides — a
        // partner can see it, but can't change it. Re-render so the
        // checkbox snaps back if it was optimistically toggled in the DOM.
        alert("This client's tabs are managed by Sphynx. You can only turn modules on or off for clients you created yourself.");
        openPartnerClientModulesModal(clientId);
        return;
    }
    OL.updateAndSync(() => {
        const wasOn = isClientModuleOn(client, moduleId);
        if (!client.modules) client.modules = {};
        client.modules[moduleId] = !wasOn;
    }, clientId);
};

export function toggleClientBusinessModule(clientId, moduleId) {
    OL.updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client.businessModules) client.businessModules = {};
        client.businessModules[moduleId] = !client.businessModules[moduleId];
    }, clientId);
};

export function copyShareLink(token) {
    const url = `${window.location.origin}${window.location.pathname}?access=${token}#/client-tasks`;
    navigator.clipboard.writeText(url);
    alert("Share link copied to clipboard!");
};

export function toggleStatusCardsPanel() { state.statusCardsPanelOpen = !state.statusCardsPanelOpen; window.renderClientDashboard(); }
export function toggleStatusCard(status) {
    const hiddenKey = `ol_status_cards_hidden_v1:${getCurrentUserName() || 'me'}`;
    let hidden = null;
    try { const v = JSON.parse(localStorage.getItem(hiddenKey) || 'null'); hidden = Array.isArray(v) ? v : null; } catch (e) { hidden = null; }
    if (!hidden) hidden = ['Ad Hoc Maintenance', 'Former Client', 'Former Prospect', 'Partner'];
    const next = hidden.includes(status) ? hidden.filter((x) => x !== status) : [...hidden, status];
    try { localStorage.setItem(hiddenKey, JSON.stringify(next)); }
    catch (e) { throw new Error('Could not save which status cards to show: ' + e.message); }
    window.renderClientDashboard();
}

export function setDashboardFilter(filterName) {
    state.dashboardFilter = filterName;
    // We don't necessarily need to persist this to Firebase (local session is fine)
    window.renderClientDashboard();
};

const DEFAULT_PIPELINE_STATUSES = ['New Lead', 'Discovery', 'Scoping', 'Coaching', 'White Glove', 'Review Period', 'Ongoing Maintenance', 'Ad Hoc Maintenance', 'Former Client', 'Former Prospect', 'Partner'];

// Pipeline KPIs (admins): where projects are now, how long they usually stay in each status, and how many that
// started in Discovery became paying clients. Built from the status history logged on each project.
export function openStatusKpis() {
    const k = computeStatusKpis(Object.values(state.clients || {}));
    const order = ['New Lead', 'Discovery', 'Scoping', 'Coaching', 'White Glove', 'Review Period', 'Ongoing Maintenance', 'Ad Hoc Maintenance', 'Former Client', 'Former Prospect'];
    const statuses = [...new Set([...order, ...Object.keys(k.current)])].filter((s) => k.current[s] || k.averageDays[s]);
    const rows = statuses.map((s) => `
        <tr><td style="padding:6px 8px;">${esc(s)}</td>
            <td style="padding:6px 8px; text-align:right;">${k.current[s] || 0}</td>
            <td style="padding:6px 8px; text-align:right;">${k.averageDays[s] ? `${k.averageDays[s].days} days <span class="muted tiny">(${k.averageDays[s].stays})</span>` : '<span class="muted">not enough history yet</span>'}</td></tr>`).join('');
    const moves = Object.entries(k.transitions).sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([t, n]) => `<div class="tiny" style="display:flex; justify-content:space-between;"><span>${esc(t)}</span><span class="muted">${n}</span></div>`).join('');
    const c = k.discoveryConversion;
    openModal(`
        <div class="modal-head"><div class="modal-title-text">Pipeline KPIs</div><div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button></div>
        <div class="modal-body" style="max-width:640px;">
            <p class="tiny muted" style="margin-bottom:12px;">From the status changes logged on each project. Only changes made from now on are logged, so averages fill in over time.</p>
            <div style="display:grid; grid-template-columns:1fr 1fr 1fr; gap:10px; margin-bottom:14px;">
                <div class="card-section"><div class="tiny muted">Projects</div><div style="font-size:22px; font-weight:700;">${k.total}</div></div>
                <div class="card-section"><div class="tiny muted">Discovery to paying</div><div style="font-size:22px; font-weight:700;">${c.rate === null ? 'n/a' : c.rate + '%'}</div><div class="tiny muted">${c.converted} of ${c.started}</div></div>
                <div class="card-section"><div class="tiny muted">Status changes, last ${k.windowDays} days</div><div style="font-size:22px; font-weight:700;">${k.changesInWindow}</div></div>
            </div>
            <table style="width:100%; border-collapse:collapse; font-size:13px;">
                <thead><tr class="tiny muted" style="text-align:left;"><th style="padding:6px 8px;">Status</th><th style="padding:6px 8px; text-align:right;">Now</th><th style="padding:6px 8px; text-align:right;">Average stay</th></tr></thead>
                <tbody>${rows}</tbody>
            </table>
            ${moves ? `<div style="margin-top:14px;"><div class="tiny muted" style="margin-bottom:4px;">Most common moves</div>${moves}</div>` : ''}
        </div>`);
}

// A partner's own tracking status for a client in its portfolio. Stored separately from the real status, so it can
// say anything the partner likes without affecting templates, maintenance or anything else that reads meta.status.
export function updatePartnerStatus(clientId, newStatus) {
    const client = state.clients[clientId];
    if (!client) return;
    const viewer = getActiveClient();
    const isPartnerViewer = viewer?.meta?.status === 'Partner' && !(window.FORCE_ADMIN === true);
    if (!isPartnerViewer) return;   // admins set the real status
    if (!client.meta) client.meta = {};
    client.meta.partnerStatus = newStatus;
    OL.markClientDirty(clientId);
    OL.persist().then(() => { renderClientDashboard(); });
}

export function updateClientStatus(clientId, newStatus) {
    const client = state.clients[clientId];
    if (!client) return;

    const viewer = getActiveClient();
    const isPartnerViewer = viewer?.meta?.status === 'Partner' && !(window.FORCE_ADMIN === true);
    if (isPartnerViewer && !isPartnerCreatedClient(client, viewer) && !DEFAULT_PIPELINE_STATUSES.includes(newStatus)) {
        alert("This client is managed by Sphynx — only Sphynx's standard statuses can be used here. Custom statuses are only available on clients you created yourself.");
        renderClientDashboard();
        return;
    }

    const wasOngoing = client.meta.status === 'Ongoing Maintenance';
    recordStatusChange(client.meta, client.meta.status, newStatus);
    client.meta.status = newStatus;
    
    OL.provisionSphynxTemplates(clientId);
    // Becoming Ongoing Maintenance: a setup task and a monthly touch base appear, and any quarterly check-in stops.
    if (newStatus === 'Ongoing Maintenance' && !wasOngoing && typeof OL.onClientBecameOngoing === 'function') OL.onClientBecameOngoing(client);
    OL.markClientDirty(clientId);
    OL.persist().then(() => {
        window.handleRoute();
    });
    
    console.log(`📡 Status updated for ${client.meta.name}: ${newStatus}`);
    
    // The sync engine will automatically refresh the UI across all tabs
};

// Lets a partner define their own pipeline stage list for their portfolio
// view, instead of the fixed Sphynx status set. Stored on the partner's
// own client record (meta.pipelineStatuses) so it only affects them.
export function editPipelineStatuses() {
    const partner = getActiveClient();
    if (!partner || partner.meta?.status !== 'Partner') return;

    const current = (partner.meta.pipelineStatuses && partner.meta.pipelineStatuses.length)
        ? partner.meta.pipelineStatuses
        : ['New Lead', 'Discovery', 'Scoping', 'Coaching', 'White Glove', 'Review Period', 'Ongoing Maintenance', 'Ad Hoc Maintenance', 'Former Client', 'Former Prospect', 'Partner'];

    const input = prompt("Edit your pipeline stages (comma-separated):", current.join(', '));
    if (input === null) return;

    const parsed = input.split(',').map(s => s.trim()).filter(Boolean);
    if (!parsed.length) return;

    partner.meta.pipelineStatuses = parsed;
    OL.markClientDirty(partner.id);
    OL.persist().then(() => {
        renderClientDashboard();
    });
};

export function updateClientNameInline(clientId, newName) {
    const client = state.clients[clientId];
    if (!client) return;
    
    const cleanName = newName.trim();
    if (!cleanName || cleanName === client.meta.name) return;

    // Update the local state
    client.meta.name = cleanName;

    // Persist to Firebase
    OL.markClientDirty(clientId);
    OL.persist();
    
    console.log(`✅ Client renamed to: ${cleanName}`);
    
    // Note: buildLayout() will be triggered by your OL.sync engine 
    // when the Firestore write completes.
};

export async function deleteClient(clientId) {
    const client = state.clients[clientId];
    if (!client) return;

    // 1. Confirmation Guard
    const confirmName = prompt(`Type "${client.meta.name}" to confirm deletion of this project:`);
    if (confirmName !== client.meta.name) {
        alert("Deletion cancelled. Name did not match.");
        return;
    }

    // 2. Delete it from the database FIRST. Removing it only from the in-memory state (what this used to do)
    // looked like it worked, but the next load read the row straight back from workspace_clients.
    // .select() returns the rows actually removed, so a delete the database refused (no permission) is caught
    // instead of silently doing nothing.
    const { data: removed, error } = await db.from('workspace_clients').delete().eq('id', clientId).select('id');
    if (error) {
        console.error('❌ Delete project failed:', error.message);
        alert(`Couldn't delete this project: ${error.message}`);
        return;
    }
    if (!removed || removed.length === 0) {
        alert("The database didn't delete this project (no row was removed — most likely a permissions rule on workspace_clients doesn't allow deletes for this login). Nothing was changed.");
        return;
    }

    // Its mirrored request rows go with it (best effort — the project row is already gone).
    try { await db.from('requests').delete().eq('client_id', clientId); } catch (e) { console.warn('Could not remove mirrored requests:', e); }

    // 3. Remove from state, and make sure nothing queued will save it back.
    delete state.clients[clientId];
    if (state.dirtyClientIds) state.dirtyClientIds.delete(clientId);

    // 4. Clear active client if we just deleted the one we were viewing
    if (state.activeClientId === clientId) {
        state.activeClientId = null;
    }

    // 5. Save (master data) and redirect
    OL.persist();
    OL.closeModal();
    window.location.hash = "#/"; // Return to registry
    handleRoute();
};

// 4. PUSH FEATURES TO CLIENT

export function pushFeaturesToAllClients() {
    const clientIds = Object.keys(state.clients);
    clientIds.forEach(id => {
        const client = state.clients[id];
        
        // 1. If modules don't exist at all, create the default object
        if (!client.modules) {
            client.modules = { 
                checklist: true, apps: true, functions: true, resources: true, 
                visualizer: false, // New module defaults to OFF
                scoping: true, analysis: true, "how-to": true, team: true 
            };
        } else {
            // 2. Fix naming migration if 'tasks' was used instead of 'checklist'
            if (client.modules.tasks !== undefined) {
                client.modules.checklist = client.modules.tasks;
                delete client.modules.tasks;
            }

            // 3. Ensure the 'visualizer' key exists for the checkbox to work
            if (client.modules.visualizer === undefined) {
                client.modules.visualizer = false;
            }
        }
    });

    // Every project: partners get the whole master library, and every app gets the functions it performs.
    let fnShares = 0, fnMappings = 0, partnerApps = 0, touched = 0;
    clientIds.forEach(id => {
        const client = state.clients[id];
        if (!client?.projectData) return;
        const partner = OL.ensurePartnerLibrary ? OL.ensurePartnerLibrary(client) : { apps: 0, functions: 0 };
        const r = OL.syncProjectFunctionsFromApps ? OL.syncProjectFunctionsFromApps(client) : { shares: 0, mappings: 0 };
        partnerApps += partner.apps;
        fnShares += partner.functions + r.shares;
        fnMappings += r.mappings;
        if (partner.apps + partner.functions + r.shares + r.mappings > 0) { touched++; OL.markClientDirty(id); }
    });

    OL.persist();
    alert(`System Migration Complete. You can now enable 'Flow Map' in individual Client Profiles.\n\nApps & functions: ${fnShares} functions added to project libraries, ${fnMappings} app-to-function links added, ${partnerApps} master apps added to partner libraries (${touched} projects updated).`);
    location.reload();
};

//======================= APPS GRID SECTION =======================//

// ---- appended: partner dashboard + creation (was living in the old
// "PARTNER ACCESS" block in app.js, mixed in with the dead link-based
// access functions we dropped — these three are still live and used) ----

export function renderPartnerDashboard(leadProject, container) {
    if (!container || !leadProject) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');

    const subClients = Object.values(state.clients).filter(c =>
        String(c.meta?.partnerOwner) === String(leadProject.id)
    );

    container.innerHTML = `
        <div class="partner-portal-header" style="padding: 30px; background: var(--panel-dark); border-bottom: 2px solid var(--accent);">
            <div style="display:flex; justify-content:space-between; align-items:center;">
                <div>
                    <h1 style="margin:0;">${esc(leadProject.meta.name)} Portfolio</h1>
                    <p class="tiny accent bold uppercase" style="letter-spacing:1px; margin-top:5px;">Partner Command Center</p>
                </div>
                ${(!window.IS_GUEST || window.location.search.includes('access=')) ? `
                    <button class="btn primary" onclick="OL.partnerCreateClient('${leadProject.id}')">+ Onboard New Client</button>` : ''
                }
            </div>
        </div>

        <div class="partner-grid" style="display:grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap:20px; padding:30px;">
            ${subClients.length > 0 ? subClients.map(c => `
                <div class="card is-clickable" onclick="OL.switchClient('${c.id}')">
                    <div style="font-size: 10px; color: var(--accent); font-weight: bold; margin-bottom: 5px;">SUB-CLIENT</div>
                    <h3 style="margin:0; font-size: 16px;">${esc(c.meta.name)}</h3>
                    <div style="margin-top: 15px; display: flex; justify-content: space-between; align-items: center;">
                        <span class="pill tiny soft">${esc(c.meta.status)}</span>
                        <span style="font-size: 10px; opacity: 0.5;">Open Project ➔</span>
                    </div>
                </div>
            `).join('') : `
                <div style="grid-column: 1/-1; padding: 100px; text-align: center; opacity: 0.5;">
                    <div style="font-size: 40px; margin-bottom: 20px;"><i data-lucide="folder-open" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></div>
                    <h3>No clients assigned yet.</h3>
                    <p class="small">Assign clients to this partner in their Profile Settings.</p>
                </div>
            `}
        </div>
    `;
}

export function partnerCreateClient(partnerKey) {
    const name = prompt("Enter Client Name (Family or Business):");
    if (!name) return;

    const clientId = 'c-' + Math.random().toString(36).slice(2, 9);

    const newClient = {
        id: clientId,
        meta: {
            name: name,
            status: "Discovery",
            partnerOwner: partnerKey,
            createdDate: new Date().toISOString(),
            // Distinguishes clients the partner made themselves (delete-able
            // by them) from clients assigned to their portfolio by an admin.
            createdByPartner: true
        },
        projectData: {
            localResources: [],
            localApps: [],
            scopingSheets: [{ id: 'sheet-' + uid(), lineItems: [] }],
            localFunctions: [],
            stages: [],
            workflows: [],
            clientTasks: [],
        }
    };

    state.clients[clientId] = newClient;

    OL.provisionSphynxTemplates(clientId);

    persist().then(() => {
        renderPartnerDashboard();
    });
}

export function handlePartnerAssignment(clientId, partnerKey) {
    const client = state.clients[clientId];
    if (!client) {
        console.error("❌ Assignment Failed: Client ID not found.");
        return;
    }

    client.meta.partnerOwner = partnerKey;

    if (!client.meta.activityLog) client.meta.activityLog = [];
    client.meta.activityLog.push({
        action: partnerKey ? `Assigned to Partner: ${partnerKey}` : "Set to Internal Project",
        timestamp: new Date().toISOString()
    });

    console.log(`🎯 Client "${client.meta.name}" ownership updated to: ${partnerKey || 'None'}`);

    OL.markClientDirty(clientId);
    persist().then(() => {
        if (typeof OL.openClientProfileModal === 'function') {
            OL.openClientProfileModal(clientId);
        } else {
            window.handleRoute();
        }
    });
}

// ---- Gmail auto-labeling config (per client) ----
export function toggleGmailLabelForClient(clientId, enabled) {
    updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client) return;
        if (!client.meta.gmailLabel) client.meta.gmailLabel = client.meta.name;
        client.meta.gmailLabelEnabled = enabled;
    }, clientId);
    openClientProfileModal(clientId); // re-render so the label input enables/disables
}

export function updateGmailLabelName(clientId, value) {
    updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client) return;
        client.meta.gmailLabel = value.trim() || client.meta.name;
    }, clientId);
}

export function updateErrorSheetId(clientId, value) {
    updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client) return;
        client.meta.errorSheetId = value.trim() || null;
    }, clientId);
}

// ---- bridge: keep OL.*/window.* calls working until callers import directly ----
window.OL = window.OL || {};
Object.assign(window.OL, {
    renderPartnerDashboard, partnerCreateClient, handlePartnerAssignment,
    onboardNewClient, provisionSphynxTemplates, backfillReferenceResources, getDynamicPartners,
    openClientProfileModal, toggleClientModule, isClientModuleOn, clientHomeHref, toggleClientBusinessModule, copyShareLink,
    openPartnerClientModulesModal, openPushLocalItemToClientModal, pushLocalItemToClient,
    setDashboardFilter, toggleStatusCardsPanel, toggleStatusCard, updateClientStatus, updateClientNameInline,
    deleteClient, pushFeaturesToAllClients, updatePartnerStatus, openStatusKpis, submitNewClientWizard, createNewClient,
    toggleGmailLabelForClient, updateGmailLabelName, updateErrorSheetId,
    editPipelineStatuses
});
window.renderClientDashboard = renderClientDashboard;
window.OL.resolveClientDriveFolder = OL.resolveClientDriveFolder;
window.OL.renderClientDriveCard = renderClientDriveCard;
