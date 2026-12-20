import { esc, uid, state, updateAndSync, getActiveClient, db } from '../core/data.js';
import { taskAssignees } from '../core/task-assignees.js';
import { requestIdsForTask, addLink } from '../core/task-links.js';

// ---- recent meetings tag (top of the project task list) ----
// Calendar events linked to this project that happened in the last 30 days, shown as dates beside the other header tags.
const MEETING_LOOKBACK_DAYS = 30;
// The task list header is rebuilt every time the page redraws (every save and sync). The tags are drawn straight from
// the last result so they never blank out and flash; the database is asked again at most once a minute per project.
const meetingPillCache = {};   // clientId -> { recent, next, at }
const MEETING_PILL_REFRESH_MS = 60000;
function paintPill(host, st) {
    if (!host || !st) return;
    if (host.dataset.sig === st.sig) return;             // already showing exactly this
    host.dataset.sig = st.sig;
    host.style.display = st.show ? 'flex' : 'none';
    host.style.color = st.color || 'var(--accent)';
    host.title = st.title || '';
    host.innerHTML = st.html || '';
    if (window.lucide) lucide.createIcons();
}
OL.recentMeetingsPillHtml = function (client) {
    if (!client?.id) return '';
    const cached = meetingPillCache[client.id] || {};
    const fresh = cached.at && Date.now() - cached.at < MEETING_PILL_REFRESH_MS;
    setTimeout(() => {
        // Put the last known result back at once, then ask again only if it is old.
        paintPill(document.getElementById('recent-meetings-pill'), cached.recent);
        paintPill(document.getElementById('next-meeting-pill'), cached.next);
        if (window.lucide) lucide.createIcons();
        if (!fresh) { OL.fillRecentMeetingsPill(client.id); OL.fillNextMeetingPill(client.id); }
    }, 0);
    const cid = esc(String(client.id));
    const initial = (st) => st && st.show
        ? `display:flex;color:${st.color || 'var(--accent)'};` : 'display:none;';
    const inner = (st) => (st && st.show ? st.html : '');
    return `<div id="recent-meetings-pill" data-sig="${cached.recent ? esc(cached.recent.sig) : ''}" class="pill tiny soft" title="${esc(cached.recent?.title || 'Open these meetings in the calendar')}" onclick="OL.openCalendarForProject('${cid}','past')" style="${initial(cached.recent)}font-weight:bold;align-items:center;gap:6px;cursor:pointer;">${inner(cached.recent)}</div>
        <div id="next-meeting-pill" data-sig="${cached.next ? esc(cached.next.sig) : ''}" class="pill tiny soft" title="${esc(cached.next?.title || 'Open upcoming meetings in the calendar')}" onclick="OL.openCalendarForProject('${cid}','upcoming')" style="${initial(cached.next)}font-weight:bold;align-items:center;gap:6px;cursor:pointer;">${inner(cached.next)}</div>`;
};
// The next meeting linked to this project, as "Next meeting in 3 days". Hidden when none is on the calendar.
OL.fillNextMeetingPill = async function (clientId) {
    const el = document.getElementById('next-meeting-pill');
    if (!el) return;
    const { data, error } = await db.from('calendar_events').select('id, title, start')
        .eq('linked_client_id', clientId).gt('start', new Date().toISOString()).order('start', { ascending: true }).limit(1);
    const host = document.getElementById('next-meeting-pill');
    if (!host) return;
    const slot = (meetingPillCache[clientId] = meetingPillCache[clientId] || {});
    if (error) {
        const st = { sig: 'err:' + error.message, show: true, color: '#f87171', title: error.message, html: '<i data-lucide="alert-triangle" style="width:14px;height:14px;"></i> Next meeting could not be loaded' };
        slot.next = st; paintPill(host, st);
        throw new Error(`Could not load the next meeting: ${error.message}`);
    }
    const next = (data || [])[0];
    slot.at = Date.now();
    if (!next) { slot.next = { sig: 'none', show: false }; paintPill(host, slot.next); return; }
    const start = new Date(next.start);
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const startDay = new Date(start); startDay.setHours(0, 0, 0, 0);
    const days = Math.round((startDay - today) / 86400000);
    const when = days <= 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
    const title = `${start.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}: ${next.title || 'Meeting'}`;
    const html = `<i data-lucide="calendar-clock" style="width:14px;height:14px;"></i> Next meeting ${when} (${esc(start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))})`;
    slot.next = { sig: title + '|' + html, show: true, title, html };
    paintPill(host, slot.next);
};
OL.fillRecentMeetingsPill = async function (clientId) {
    const el = document.getElementById('recent-meetings-pill');
    if (!el) return;
    const now = new Date();
    const since = new Date(now.getTime() - MEETING_LOOKBACK_DAYS * 86400000);
    const { data, error } = await db.from('calendar_events').select('id, title, start')
        .eq('linked_client_id', clientId).gte('start', since.toISOString()).lte('start', now.toISOString()).order('start', { ascending: false }).limit(20);
    const host = document.getElementById('recent-meetings-pill');
    if (!host) return;                                   // the page changed while this loaded
    const slot = (meetingPillCache[clientId] = meetingPillCache[clientId] || {});
    if (error) {
        const st = { sig: 'err:' + error.message, show: true, color: '#f87171', title: error.message, html: '<i data-lucide="alert-triangle" style="width:14px;height:14px;"></i> Meetings could not be loaded' };
        slot.recent = st; paintPill(host, st);
        throw new Error(`Could not load recent meetings: ${error.message}`);
    }
    const rows = data || [];
    slot.at = Date.now();
    if (!rows.length) { slot.recent = { sig: 'none', show: false }; paintPill(host, slot.recent); return; }
    const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const shown = rows.slice(0, 4).map((r) => day(r.start));
    const more = rows.length > 4 ? ` +${rows.length - 4} more` : '';
    const title = `Meetings in the last ${MEETING_LOOKBACK_DAYS} days:\n` + rows.map((r) => `${day(r.start)}: ${r.title || 'Meeting'}`).join('\n');
    const html = `<i data-lucide="calendar-check" style="width:14px;height:14px;"></i> Met ${esc(shown.join(', '))}${more}`;
    slot.recent = { sig: title + '|' + html, show: true, title, html };
    paintPill(host, slot.recent);
};


//============= CLIENT WORKSPACE TASK MANAGER ===============//

OL.clientTaskFilterState = {
    query: '',
    status: 'Open',     // 'Open' | 'Closed' | 'All' | Specific Status
    assignee: 'All',   // 'All' | 'Sphynx' | 'Client' | '3rdParty' | Member Name
    dateRange: 'All',  // 'All' | 'Overdue' | 'Today' | 'Week' | 'Month'
    groupBy: 'request', // 'request' | 'status' | 'assignee' | 'date' | 'type' | 'resource' | 'none'
    subGroupBy: 'none', // a second level inside each group; same choices as groupBy
    layout: 'list',     // list | tree | outline
    treeG: '', treeS: '',
    outlineOpen: {}, outlineLvl: {},
    // Tasks the client owns are gathered into one "Waiting on <client>" group, whatever the grouping above:
    // 'bottom' | 'top' | 'off' (mixed in with the rest). A per-browser preference.
    clientGroup: (() => { try { const v = localStorage.getItem('ol_client_task_group_v1'); return ['top', 'bottom', 'off'].includes(v) ? v : 'bottom'; } catch (e) { return 'bottom'; } })()
};

// Group, Sub-Group and Layout are remembered in this browser.
const CLIENT_VIEW_KEY = 'ol_client_task_view', CLIENT_VIEW_FIELDS = ['groupBy', 'subGroupBy', 'layout'];
try {
    const saved = JSON.parse(localStorage.getItem(CLIENT_VIEW_KEY) || '{}');
    const ok = { groupBy: ['request', 'status', 'assignee', 'date', 'type', 'resource', 'none'], subGroupBy: ['none', 'request', 'status', 'assignee', 'date', 'type', 'resource'], layout: ['list', 'tree', 'outline'] };
    CLIENT_VIEW_FIELDS.forEach((k) => { if (ok[k].includes(saved[k])) OL.clientTaskFilterState[k] = saved[k]; });
} catch (e) { /* nothing saved, or storage blocked: keep the defaults */ }

export function renderClientTaskManager() {
    const main = document.getElementById("mainContent");
    const client = getActiveClient();
    if (!main || !client) return;

    if (!client.projectData) client.projectData = {};
    if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

    const tasks = client.projectData.clientTasks.map(t => ({
        ...t,
        clientId: client.id,
        clientName: client.meta?.name || 'Workspace',
        resourceName: t.resourceName || t.category || 'General Resource',
        loggedHours: Number(t.loggedHours || t.hoursLogged || 0),
        assignees: taskAssignees(t),
        dueDate: OL.taskIsDueless(t, client) ? '' : t.dueDate   // client tasks have no due dates of their own
    }));

    // Once the client follow-up is marked done it stays done until the next one is due; say so up here, since the
    // finished task itself is hidden by the default "Open Items" filter.
    const closedNamesNow = (OL.getSystemStatuses ? OL.getSystemStatuses() : []).filter(x => x.isClosed).map(x => x.name);
    const fuTask = tasks.find(t => t.consolidatedFollowUp);
    const fuWaitUntil = (fuTask && closedNamesNow.concat('Done').includes(fuTask.status) && fuTask.nextFollowUpDue) || client.projectData.followUpSnoozeUntil || '';
    const fuWaiting = fuWaitUntil && OL.localDateStr() < fuWaitUntil;

    const totalLoggedHours = tasks.reduce((sum, t) => sum + t.loggedHours, 0);
    const masterStatuses = OL.getSystemStatuses ? OL.getSystemStatuses() : [];

    main.innerHTML = `
        <div class="section-header" style="display:flex; justify-content:space-between; align-items:center;">
            <div>
                <h2><i data-lucide="check-square" style="width:24px;height:24px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Workspace Deliverables & Tasks</h2>
                <div class="small muted">Deliverable tracking, status updates, and time logs for ${esc(client.meta?.name)}</div>
            </div>
            <div class="header-actions" style="display:flex; gap:10px; align-items:center;">
                ${fuWaiting ? `<div class="pill tiny soft" title="The client follow-up was marked done. It comes back on this date if the client still has items open." style="font-weight:bold; display:flex; align-items:center; gap:6px; color:#22c55e;">
                    <i data-lucide="check-circle" style="width:14px;height:14px;"></i> Followed up · next ${esc(OL.formatDayKey ? OL.formatDayKey(fuWaitUntil, { month: 'short', day: 'numeric' }) : fuWaitUntil)}
                </div>` : ''}
                ${typeof OL.recentMeetingsPillHtml === 'function' ? OL.recentMeetingsPillHtml(client) : ''}
                ${typeof OL.allowancePillHtml === 'function' ? OL.allowancePillHtml(client) : ''}
                <div class="pill tiny accent" style="font-weight: bold; display:flex; align-items:center; gap:6px;">
                    <i data-lucide="clock" style="width:14px;height:14px;"></i> Logged: ${totalLoggedHours.toFixed(2)}h
                </div>
            </div>
        </div>

        <div id="task-availability" style="margin-bottom:14px;">${typeof OL.taskPageAvailabilityHtml === 'function' ? OL.taskPageAvailabilityHtml() : ''}</div>

        ${typeof OL.renderBulkTaskToolbar === 'function' ? OL.renderBulkTaskToolbar() : ''}

        <!-- QUICK TASK CREATOR BAR (PRE-SET TO CURRENT CLIENT) -->
        <div class="card" style="padding: 14px 16px; margin-bottom: 20px; background: rgba(var(--accent-rgb), 0.04); border: 1px solid var(--accent);">
            <form onsubmit="event.preventDefault(); OL.createClientQuickTask('${client.id}');" class="quick-task-form">
                
                <input type="text" id="client-quick-task-title" class="modal-input tiny qtf-field" style="flex:2 1 260px; min-width:220px;" placeholder="New task title or deliverable description..." required>

                <div class="qtf-field" style="flex:0 1 220px; min-width:180px; position:relative; display:flex; align-items:center;">
                    <i data-lucide="layers" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none;"></i>
                    <select id="client-quick-task-request" class="modal-input tiny" style="padding-left:26px; width:100%;" title="Link this task to a request (optional)" onchange="OL.quickRequestChange(this, () => '${client.id}')">
                        ${(() => {
                            const reqs = (OL.listProjectRequests ? OL.listProjectRequests(client) : []).filter(r => !['Done', "Don't Do"].includes(String(r.status || '')))
                                .map(r => ({ id: r.id, title: OL.requestItemTitle(client, r), status: r.status || '' })).sort((a, b) => a.title.localeCompare(b.title));
                            return `<option value="">${reqs.length ? 'Request (optional)' : 'No open requests'}</option>`
                                + reqs.map(r => `<option value="${esc(String(r.id))}">${esc(r.title)}${r.status ? ` · ${esc(r.status)}` : ''}</option>`).join('')
                                + '<option value="__new__">+ New request...</option>';
                        })()}
                    </select>
                </div>

                

                

                <button type="submit" class="btn tiny primary qtf-field" style="flex:0 0 110px; min-width:100px; height:36px; font-weight: bold; display:flex; align-items:center; justify-content:center; gap:4px;">
                    <i data-lucide="plus" style="width:14px;height:14px;"></i> Add
                </button>
            
                <div style="flex-basis:100%;height:0;"></div>
                <div class="qtf-field" style="flex:1 1 170px; min-width:160px; position:relative; display:flex; align-items:center;">
                    <i data-lucide="user" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none;"></i>
                    <select id="client-quick-task-assignee" class="modal-input tiny" style="padding-left:26px; width:100%;" onchange="OL.syncQuickDueField('client-quick-task-assignee', 'client-quick-task-duedate', '', 'client-quick-task-status')">
                        <option value="Sphynx Task" selected>Sphynx Task</option>
                        <option value="Client Task">Client Task</option>
                        ${(state.master?.sphynxTeam || []).length ? `
                            <optgroup label="Sphynx Team">
                                ${state.master.sphynxTeam.map(m => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}
                            </optgroup>
                        ` : ''}
                        ${(client.projectData.teamMembers || []).length ? `
                            <optgroup label="Client Team">
                                ${client.projectData.teamMembers.map(m => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}
                            </optgroup>
                        ` : ''}
                        <optgroup label="Third-Party / Vendors">
                            ${(OL.thirdPartyAssignees || []).map(tp => `<option value="${esc(tp)}">${esc(tp)}</option>`).join('')}
                        </optgroup>
                    </select>
                </div>

                <input type="date" id="client-quick-task-duedate" class="modal-input tiny qtf-field" style="flex:1 1 150px; min-width:150px;" title="Due Date">

                <div class="qtf-field" style="flex:1 1 170px; min-width:160px; position:relative; display:flex; align-items:center;">
                    <i data-lucide="list-checks" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none;"></i>
                    <select id="client-quick-task-status" class="modal-input tiny" style="padding-left:26px; width:100%;">
                        ${masterStatuses.map(s => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')}
                    </select>
                </div>
            </form>
        </div>

        <!-- RECENTLY CLOSED + PENDING CLIENT REVIEW (pinned, so a late change does not mean flipping to Closed) -->
        ${typeof OL.requestFormsPanelHtml === 'function' ? OL.requestFormsPanelHtml(client) : ''}
        <div id="client-review-panel">${OL.clientTaskFilterState.status === 'Open' && typeof OL.clientReviewPanelHtml === 'function' ? OL.clientReviewPanelHtml(client) : ''}</div>

        <div class="card" style="padding: 20px;">
            <!-- WORKSPACE FILTER TOOLBAR -->
            <div style="display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 15px; padding-bottom: 15px; border-bottom: 1px solid var(--line);">
                
                <div style="display: flex; gap: 8px; flex: 1; min-width: 200px; align-items:center;">
                    <i data-lucide="search" style="width:16px;height:16px;color:var(--muted);"></i>
                    <input type="text" 
                           class="modal-input tiny" 
                           placeholder="Search deliverables in this project..." 
                           value="${esc(OL.clientTaskFilterState.query)}"
                           oninput="OL.setClientTaskFilter('query', this.value)">
                </div>

                <div style="display: flex; gap: 6px; align-items: center;">
                    <i data-lucide="list-checks" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Status:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setClientTaskFilter('status', this.value)">
                        <option value="Open" ${OL.clientTaskFilterState.status === 'Open' ? 'selected' : ''}>Open Items</option>
                        <option value="Closed" ${OL.clientTaskFilterState.status === 'Closed' ? 'selected' : ''}>Closed Items</option>
                        <option value="All" ${OL.clientTaskFilterState.status === 'All' ? 'selected' : ''}>All Statuses</option>
                        <optgroup label="Specific Pipeline Status">
                            ${masterStatuses.map(s => `<option value="${esc(s.name)}" ${OL.clientTaskFilterState.status === s.name ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
                        </optgroup>
                    </select>
                </div>

                <div style="display: flex; gap: 6px; align-items: center;">
                    <i data-lucide="user-check" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Assignee:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setClientTaskFilter('assignee', this.value)">
                        <option value="All" ${OL.clientTaskFilterState.assignee === 'All' ? 'selected' : ''}>All Assignees</option>
                        <option value="Sphynx" ${OL.clientTaskFilterState.assignee === 'Sphynx' ? 'selected' : ''}>Sphynx Tasks</option>
                        <option value="Client" ${OL.clientTaskFilterState.assignee === 'Client' ? 'selected' : ''}>Client Tasks</option>
                        ${(client.projectData.teamMembers || []).map(m => `<option value="${esc(m.name)}" ${OL.clientTaskFilterState.assignee === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
                    </select>
                </div>

                <div style="display: flex; gap: 8px; align-items: center;">
                    <i data-lucide="layers" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Group:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setClientTaskFilter('groupBy', this.value)">
                        <option value="request" ${OL.clientTaskFilterState.groupBy === 'request' ? 'selected' : ''}>Request (parent)</option>
                        ${[['status', 'Status'], ['assignee', 'Assignee'], ['date', 'Due Date'], ['type', 'Task Type'], ['resource', 'Related Resource']].map(([v, l]) => `<option value="${v}" ${OL.clientTaskFilterState.groupBy === v ? 'selected' : ''}>${l}</option>`).join('')}
                        <option value="none" ${OL.clientTaskFilterState.groupBy === 'none' ? 'selected' : ''}>Flat List</option>
                    </select>
                </div>

                <div style="display: flex; gap: 8px; align-items: center;">
                    <span class="tiny muted bold uppercase">Sub-Group:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setClientTaskFilter('subGroupBy', this.value)">
                        <option value="none" ${OL.clientTaskFilterState.subGroupBy === 'none' ? 'selected' : ''}>None</option>
                        ${[['request', 'Request'], ['status', 'Status'], ['assignee', 'Assignee'], ['date', 'Due Date'], ['type', 'Task Type'], ['resource', 'Related Resource']].map(([v, l]) => `<option value="${v}" ${OL.clientTaskFilterState.subGroupBy === v ? 'selected' : ''}>${l}</option>`).join('')}
                    </select>
                    <span class="tiny muted bold uppercase">Layout:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setClientTaskFilter('layout', this.value)">
                        <option value="list" ${OL.clientTaskFilterState.layout === 'list' ? 'selected' : ''}>Grouped list</option>
                        <option value="tree" ${OL.clientTaskFilterState.layout === 'tree' ? 'selected' : ''}>Folder tree + results</option>
                        <option value="outline" ${OL.clientTaskFilterState.layout === 'outline' ? 'selected' : ''}>Outline (expand in place)</option>
                    </select>
                </div>

                <div style="display: flex; gap: 8px; align-items: center;" title="Tasks the client owns are gathered into one group">
                    <i data-lucide="user" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Client tasks:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setClientTaskFilter('clientGroup', this.value)">
                        <option value="bottom" ${OL.clientTaskFilterState.clientGroup === 'bottom' ? 'selected' : ''}>Group at bottom</option>
                        <option value="top" ${OL.clientTaskFilterState.clientGroup === 'top' ? 'selected' : ''}>Group at top</option>
                        <option value="off" ${OL.clientTaskFilterState.clientGroup === 'off' ? 'selected' : ''}>Don't group</option>
                    </select>
                </div>
            </div>

            <!-- TASK LIST CONTAINER (REUSES 2-LINE ROW RENDERER) -->
            <div id="client-task-table">
                ${OL.renderFilteredClientTaskGroups(tasks)}
            </div>
        </div>
    `;

    requestAnimationFrame(() => {
        if (window.lucide) lucide.createIcons();
        if (OL.clientTaskFilterState.status === 'Open') OL.loadClientReviewPanel?.(client.id);
        if (typeof OL.loadTaskPageAvailability === 'function') OL.loadTaskPageAvailability().catch(e => console.error(e));
    });
}

OL.renderClientTaskManager = renderClientTaskManager;
OL.setClientTaskFilter = function(key, val) {
    OL.clientTaskFilterState[key] = val;
    if (CLIENT_VIEW_FIELDS.includes(key)) { try { localStorage.setItem(CLIENT_VIEW_KEY, JSON.stringify(Object.fromEntries(CLIENT_VIEW_FIELDS.map((k) => [k, OL.clientTaskFilterState[k]])))); } catch (e) { /* not remembered, still applies now */ } }
    if (key === 'clientGroup') { try { localStorage.setItem('ol_client_task_group_v1', val); } catch (e) { /* preference only */ } }
    renderClientTaskManager();
};

// Closes out any request from the Tasks tab (scoping sheet or client/maintenance request): status Done.
OL.markRequestDoneFromTasks = async function(itemId) {
    const client = getActiveClient();
    if (!client) throw new Error('Mark done: no project is open.');
    const item = OL.findRequestItem(client, itemId);
    if (!item) throw new Error('Mark done: that request was not found on this project.');
    await updateAndSync(() => { item.status = 'Done'; item.doneAt = OL.localDateStr(new Date()); });
    renderClientTaskManager();
};
OL.markMaintenanceRequestDoneFromTasks = OL.markRequestDoneFromTasks;

OL.renderFilteredClientTaskGroups = function(tasks) {
    const { query, status, assignee, groupBy, clientGroup, subGroupBy, layout } = OL.clientTaskFilterState;
    const now = new Date();
    const todayStr = OL.localDateStr(now);
    const masterStatuses = OL.getSystemStatuses ? OL.getSystemStatuses() : [];
    const closedStatusNames = masterStatuses.filter(s => s.isClosed).map(s => s.name);
    const client = getActiveClient();

    let filtered = tasks.filter(t => {
        const titleMatch = (t.title || t.name || '').toLowerCase().includes(query.toLowerCase());
        const resourceMatch = (t.resourceName || '').toLowerCase().includes(query.toLowerCase());

        let statusMatch = true;
        if (status === 'Open') statusMatch = !closedStatusNames.includes(t.status) && t.status !== 'Done';
        else if (status === 'Closed') statusMatch = closedStatusNames.includes(t.status) || t.status === 'Done';
        else if (status !== 'All') statusMatch = (t.status || 'Pending Sphynx Action') === status;

        // A task shared by several people matches if ANY of them fits.
        let assigneeMatch = true;
        const people = t.assignees && t.assignees.length ? t.assignees : [t.assignee];
        if (assignee === 'Sphynx') assigneeMatch = people.some(a => OL.isSphynxAssignee(a));
        else if (assignee === 'Client') assigneeMatch = people.some(a => OL.computeIsClientTask(a));
        else if (assignee === '3rdParty') assigneeMatch = people.some(a => (OL.thirdPartyAssignees || []).includes(a));
        else if (assignee !== 'All') assigneeMatch = people.includes(assignee);

        return (titleMatch || resourceMatch) && statusMatch && assigneeMatch;
    });

    // Open client (maintenance) requests with no task showing yet still get a group, so the request itself can be opened
    // and closed out from here. Only when the list is not narrowed by a search or an assignee.
    const sheets = (client?.projectData?.scopingSheets || []).filter(Boolean);
    const isMaintSheet = (sh) => sh.kind === 'maintenance' || sh.id === 'maintenance';
    const allReqs = sheets.flatMap(sh => (sh.lineItems || []).map(i => ({ i, maint: isMaintSheet(sh) })))
        .filter(({ i }) => i && typeof i === 'object' && i.id !== undefined && i.id !== null && String(i.id).trim() !== '');
    const maintIds = new Set(allReqs.filter(x => x.maint).map(x => String(x.i.id)));
    const showEmptyReqs = groupBy === 'request' && !String(query || '').trim() && assignee === 'All' && (status === 'Open' || status === 'All');
    // Open = not finished, not parked: Done, Don't Do, Backlog and Do Later are left out.
    const isOpenReq = (i) => !['Done', 'Backlog', 'Do Later'].includes(String(i.status || '')) && !/^Don.t Do$/i.test(String(i.status || ''));
    const emptyReqs = showEmptyReqs ? allReqs.map(x => x.i).filter(isOpenReq).filter(i => !filtered.some(t => requestIdsForTask(t).map(String).includes(String(i.id)))) : [];

    if (filtered.length === 0 && !emptyReqs.length) {
        return `<div class="p-20 muted text-center">No matching tasks in this workspace.</div>`;
    }

    // Tasks the client owns are pulled out into their own group, pinned to the top or bottom, whatever the
    // grouping below is. "Don't group" leaves them mixed in.
    const pinned = clientGroup === 'top' || clientGroup === 'bottom';
    const clientOwned = pinned ? filtered.filter(t => OL.taskIsClientOwned(t, client)) : [];
    const clientIds = new Set(clientOwned.map(t => t.id));
    const devOwned = pinned ? filtered.filter(t => !clientIds.has(t.id) && OL.taskIsThirdPartyOwned(t, client)) : [];
    const devIds = new Set(devOwned.map(t => t.id));
    const rest = pinned ? filtered.filter(t => !clientIds.has(t.id) && !devIds.has(t.id)) : filtered;

    // What a task is filed under for a given grouping: the same rule for Group and for Sub-Group
    const dateBucket = (t) => {
        if (!t.dueDate) return 'No Due Date';
        const d = OL.localDayKey(t.dueDate);
        if (d === todayStr) return 'Today';
        if (d < todayStr) return 'Overdue';
        const w = new Date(); w.setDate(w.getDate() + 7);
        return d <= OL.localDateStr(w) ? 'This Week' : 'Later';
    };
    const keyFor = (t, mode) => {
        if (mode === 'status') return t.status || 'Pending Sphynx Action';
        if (mode === 'assignee') return t.assignee || 'Sphynx Task';
        if (mode === 'date') return dateBucket(t);
        if (mode === 'type') return t.taskType || 'Sphynx Task';
        if (mode === 'resource') return t.resourceName || 'No Resource';
        if (mode === 'request') {
            const it = requestIdsForTask(t).map(id => OL.findRequestItem(client, id)).filter(Boolean)[0];
            return it ? OL.requestItemTitle(client, it) : 'No Request';
        }
        return 'General';
    };
    const subMode = (subGroupBy === groupBy) ? 'none' : subGroupBy;

    const renderRest = () => {
        if (!rest.length && !emptyReqs.length) return '';
        if (groupBy === 'none') {
            return `<div style="display:grid; gap:8px; margin-bottom:20px;">${OL.sortTasksWithSubtasksNested(rest).map(t => OL.renderTaskRowHTML(t, todayStr)).join('')}</div>`;
        }

        const groups = {};
        const reqMeta = {};
        rest.forEach(task => {
            let groupKey = 'Other';
            if (groupBy === 'status') groupKey = task.status || 'Pending Sphynx Action';
            else if (groupBy === 'date' || groupBy === 'type' || groupBy === 'resource') groupKey = keyFor(task, groupBy);
            else if (groupBy === 'assignee') {
                if (task.assignees && task.assignees.length > 1) {
                    task.assignees.forEach(a => { (groups[a] = groups[a] || []).push(task); });   // shown under each person on it
                    return;
                }
                groupKey = task.assignee || 'Sphynx Task';
            }
            else if (groupBy === 'request') {
                // Read links[] (falling back to the legacy requestLineItemId), the same way the rest of the app does.
                // A task linked to several requests is shown under each of them.
                const items = requestIdsForTask(task).map(id => OL.findRequestItem(client, id)).filter(Boolean);
                if (items.length) {
                    items.forEach(item => {
                        const key = 'req:' + item.id;
                        reqMeta[key] = { id: String(item.id), title: OL.requestItemTitle(client, item), type: item.requestType || 'build', round: Math.max(parseInt(item.round, 10) || 1, 1), status: item.status || '' };
                        if (!groups[key]) groups[key] = [];
                        if (!groups[key].includes(task)) groups[key].push(task);
                    });
                    return;
                }
                groupKey = 'No Request';
            }

            if (!groups[groupKey]) groups[groupKey] = [];
            groups[groupKey].push(task);
        });

        emptyReqs.forEach(item => {
            const key = 'req:' + item.id;
            if (groups[key]) return;
            reqMeta[key] = { id: String(item.id), title: OL.requestItemTitle(client, item), type: item.requestType || 'build', round: Math.max(parseInt(item.round, 10) || 1, 1), status: item.status || '' };
            groups[key] = [];
        });

        // Requests first (as parents), loose tasks last.
        const entries = Object.entries(groups).sort(([a], [b]) => (a === 'No Request') - (b === 'No Request'));

        if (layout === 'tree' || layout === 'outline') {
            const plan = entries.filter(([, ts]) => ts.length > 0).map(([key, ts]) => {
                const m = new Map();
                if (subMode !== 'none') ts.forEach((t) => { const k = keyFor(t, subMode) || 'General'; (m.get(k) || m.set(k, []).get(k)).push(t); });
                return { key, title: reqMeta[key] ? reqMeta[key].title : key, tasks: ts, subs: [...m.entries()].map(([title, tasks]) => ({ title, tasks })) };
            });
            return OL.renderTaskTreeOutline(plan, layout, todayStr, 'client');
        }

        return entries.map(([groupKey, groupTasks]) => {
            const req = reqMeta[groupKey];
            const groupTitle = req ? req.title : groupKey;
            return `
        <div style="margin-bottom: 20px; padding: 14px; background: ${req ? 'rgba(100,198,162,0.05)' : 'rgba(255,255,255,0.02)'}; border: 1px solid ${req ? 'rgba(100,198,162,0.3)' : 'var(--line)'}; border-radius: 10px;">
            <div style="font-weight: 800; font-size: 12px; letter-spacing: 0.05em; text-transform: uppercase; color: ${req ? '#64c6a2' : 'var(--accent)'}; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between;">
                <div style="display:flex; align-items:center; gap:8px; ${req ? 'cursor:pointer;' : ''}" ${req ? `onclick="OL.openRequestFromTask('${esc(client?.id || '')}', '${esc(req.id)}')" title="Open this request"` : ''}>
                    <span onclick="event.stopPropagation();">${OL.renderGroupSelectCheckbox(groupTasks)}</span>
                    <i data-lucide="${req ? 'git-pull-request' : 'folder'}" style="width:13px;height:13px;"></i>
                    <span>${esc(groupTitle)}</span>
                    ${req ? `<span class="pill tiny soft" style="font-size:9px;">${esc(req.type.charAt(0).toUpperCase() + req.type.slice(1))}${maintIds.has(req.id) ? ' · Maintenance' : ' · Round ' + req.round}${req.status ? ' · ' + esc(req.status) : ''}</span>` : ''}
                    <span class="pill tiny soft" style="font-size:10px;">${groupTasks.length}</span>
                </div>
                ${req && !['Done', "Don't Do"].includes(String(req.status || '')) ? `<button class="btn tiny soft" style="text-transform:none; letter-spacing:0;" onclick="event.stopPropagation(); OL.markRequestDoneFromTasks('${esc(req.id)}')" title="Close out this request">Mark done</button>` : ''}
            </div>
            <div style="display: grid; gap: 8px; ${req ? 'padding-left:14px; border-left:2px solid rgba(100,198,162,0.3);' : ''}">
                ${!groupTasks.length ? '<div class="tiny muted">No tasks on this request yet.</div>' : subMode === 'none' ? OL.sortTasksWithSubtasksNested(groupTasks).map(t => OL.renderTaskRowHTML(t, todayStr)).join('') : (() => {
                    const m = new Map();
                    groupTasks.forEach((t) => { const k = keyFor(t, subMode) || 'General'; (m.get(k) || m.set(k, []).get(k)).push(t); });
                    return [...m.entries()].map(([title, ts]) => `<div class="tiny muted uppercase bold" style="margin:6px 0 2px;">${esc(title)} <span class="pill tiny soft" style="font-size:10px;">${ts.length}</span></div>` + OL.sortTasksWithSubtasksNested(ts).map(t => OL.renderTaskRowHTML(t, todayStr)).join('')).join('');
                })()}
            </div>
            ${groupTasks.length ? OL.taskGroupTotalHtml(groupTasks) : ''}
        </div>
    `;
        }).join('');
    };

    const clientBlock = !clientOwned.length ? '' : `
        <div style="margin-bottom: 20px; padding: 14px; background: rgba(251,191,36,0.05); border: 1px solid rgba(251,191,36,0.3); border-radius: 10px;">
            <div style="font-weight: 800; font-size: 12px; letter-spacing: 0.05em; text-transform: uppercase; color: #fbbf24; margin-bottom: 10px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span onclick="event.stopPropagation();">${OL.renderGroupSelectCheckbox(clientOwned)}</span>
                <i data-lucide="user" style="width:13px;height:13px;"></i>
                <span>Waiting on ${esc(client?.meta?.name || 'the client')}</span>
                <span class="pill tiny soft" style="font-size:10px;">${clientOwned.length}</span>
                <span class="muted" style="text-transform:none; letter-spacing:0; font-weight:500; font-size:11px;">No due dates. The client follow-up chases these.</span>
            </div>
            <div style="display: grid; gap: 8px;">
                ${OL.sortTasksWithSubtasksNested(clientOwned).map(t => OL.renderTaskRowHTML(t, todayStr)).join('')}
            </div>
        </div>
    `;

    const devBlock = !devOwned.length ? '' : `
        <div style="margin-bottom: 20px; padding: 14px; background: rgba(139,92,246,0.05); border: 1px solid rgba(139,92,246,0.3); border-radius: 10px;">
            <div style="font-weight: 800; font-size: 12px; letter-spacing: 0.05em; text-transform: uppercase; color: #8b5cf6; margin-bottom: 10px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <span onclick="event.stopPropagation();">${OL.renderGroupSelectCheckbox(devOwned)}</span>
                <i data-lucide="code-2" style="width:13px;height:13px;"></i>
                <span>Developer / Third Party Tasks</span>
                <span class="pill tiny soft" style="font-size:10px;">${devOwned.length}</span>
                <span class="muted" style="text-transform:none; letter-spacing:0; font-weight:500; font-size:11px;">No due dates. The follow-up task chases these.</span>
            </div>
            <div style="display: grid; gap: 8px;">
                ${OL.sortTasksWithSubtasksNested(devOwned).map(t => OL.renderTaskRowHTML(t, todayStr)).join('')}
            </div>
        </div>
    `;

    return clientGroup === 'top' ? clientBlock + devBlock + renderRest() : renderRest() + clientBlock + devBlock;
};

OL.isSphynxAssignee = function(assignee) {
    if (!assignee) return true;
    if (assignee === 'Sphynx Task' || assignee === 'Sphynx') return true;
    const sphynxTeam = state.master?.sphynxTeam || [];
    return sphynxTeam.some(m => m.name === assignee);
};

OL.computeIsClientTask = function(assignee) {
    if (!assignee) return false;
    if ((OL.thirdPartyAssignees || []).includes(assignee)) return false;
    return !OL.isSphynxAssignee(assignee);
};

OL.createClientQuickTask = function(clientId) {
    const title = document.getElementById('client-quick-task-title')?.value;
    const assignee = document.getElementById('client-quick-task-assignee')?.value || 'Sphynx Task';
    const status = document.getElementById('client-quick-task-status')?.value || 'Pending Sphynx Action';
    // Client tasks have no due date of their own.
    const dueDate = (OL.computeIsClientTask(assignee) || OL.quickAssigneeIsThirdParty(assignee, clientId)) ? '' : (document.getElementById('client-quick-task-duedate')?.value || '');
    const requestId = (document.getElementById('client-quick-task-request')?.value || '').replace(/^__new__$/, '');

    if (!title) return;

    updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client) return;
        if (!client.projectData) client.projectData = {};
        if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

        const newTask = {
            id: uid(),
            title: title,
            name: title,
            status: status,
            assignee: assignee,
            dueDate: dueDate,
            isClientTask: (assignee !== 'Sphynx Task' && !(OL.thirdPartyAssignees || []).includes(assignee)),
            loggedHours: 0,
            createdAt: new Date().toISOString()
        };
        if (requestId) addLink(newTask, requestId, []);   // request-level link, same as ticking it in the task's Requests list
        client.projectData.clientTasks.unshift(newTask);
    });

    renderClientTaskManager();
};

window.renderClientTaskManager = renderClientTaskManager;

// -------------------------------------------------------------
// "Add Deliverable" modal — was calling OL.openClientCreateTaskModal,
// which was never actually defined anywhere (the button silently did
// nothing / threw). This is the real implementation. Always auto-linked
// to the client you're viewing — no client picker needed here, unlike the
// global cross-client quick-creator.
// -------------------------------------------------------------
OL.openClientCreateTaskModal = function(clientId) {
    const client = state.clients[clientId];
    if (!client) return;
    const masterStatuses = OL.getSystemStatuses ? OL.getSystemStatuses() : [];

    const html = `
        <div class="modal-head">
            <div class="modal-title-text"><i data-lucide="plus-circle" style="width:16px;height:16px;vertical-align:-2px;margin-right:6px;"></i>Add Deliverable — ${esc(client.meta?.name || 'Project')}</div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body" style="max-width:480px; width:100%;">
            <div style="display:flex; flex-direction:column; gap:10px;">
                <div>
                    <label class="tiny muted bold">Title *</label>
                    <input type="text" id="new-deliverable-title" class="modal-input tiny" placeholder="Task or deliverable description">
                </div>
                <div>
                    <label class="tiny muted bold">Description</label>
                    <textarea id="new-deliverable-desc" class="modal-input tiny" rows="3" placeholder="Optional details"></textarea>
                </div>
                <div style="display:grid; grid-template-columns:1fr 1fr; gap:10px;">
                    <div>
                        <label class="tiny muted bold">Assignee</label>
                        <select id="new-deliverable-assignee" class="modal-input tiny" onchange="OL.syncQuickDueField('new-deliverable-assignee', 'new-deliverable-duedate', 'new-deliverable-due-wrap')">
                            <option value="Sphynx Task" selected>Sphynx Task</option>
                            <option value="Client Task">Client Task</option>
                            ${(client.projectData?.teamMembers || []).map(m => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}
                            <optgroup label="Third-Party / Vendors">
                                ${(OL.thirdPartyAssignees || []).map(tp => `<option value="${esc(tp)}">${esc(tp)}</option>`).join('')}
                            </optgroup>
                        </select>
                    </div>
                    <div>
                        <label class="tiny muted bold">Status</label>
                        <select id="new-deliverable-status" class="modal-input tiny">
                            ${masterStatuses.map(s => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div id="new-deliverable-due-wrap">
                    <label class="tiny muted bold">Due Date</label>
                    <input type="date" id="new-deliverable-duedate" class="modal-input tiny">
                </div>
            </div>
            <div style="display:flex; justify-content:flex-end; margin-top:16px;">
                <button class="btn small primary" onclick="OL.saveClientCreateTask('${clientId}')" style="font-weight:bold;">Create Deliverable</button>
            </div>
        </div>
    `;
    openModal(html);
    if (window.lucide) lucide.createIcons();
};

OL.saveClientCreateTask = function(clientId) {
    const title = document.getElementById('new-deliverable-title')?.value.trim();
    if (!title) { alert('Title is required.'); return; }

    const description = document.getElementById('new-deliverable-desc')?.value.trim() || '';
    const assignee = document.getElementById('new-deliverable-assignee')?.value || 'Sphynx Task';
    const status = document.getElementById('new-deliverable-status')?.value || 'Pending Sphynx Action';
    // Client tasks have no due date of their own.
    const dueDate = OL.computeIsClientTask(assignee) ? '' : (document.getElementById('new-deliverable-duedate')?.value || '');

    updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client) return;
        if (!client.projectData) client.projectData = {};
        if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

        client.projectData.clientTasks.unshift({
            id: uid(),
            title, name: title,
            description,
            status, assignee, dueDate,
            isClientTask: OL.computeIsClientTask(assignee),
            loggedHours: 0,
            createdAt: new Date().toISOString()
        });
    }, clientId);

    OL.closeModal();
    renderClientTaskManager();
};
