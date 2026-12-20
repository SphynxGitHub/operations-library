import { esc, uid, state, db, updateAndSync, loadFullClient, switchClient, getBusinessScopedClients } from '../../core/data.js';
import { creatorLabel } from '../../core/task-creator.js';
import { markSystemChange } from '../../core/task-history.js';
import { nextAvailableDayKey, taskEstimatedHours, memberDayHours, dailyLoadHours, taskDaySlots, taskRemainingSlots, workdayGoneHours } from '../../core/scheduling.js';
import { findRequestForTask } from '../../core/request-links.js';
import { requestIdsForTask, taskAppliesToRequest, linksForTask, addLink, removeLink, removeResourceFromLink } from '../../core/task-links.js';
import { requestResourceIds } from '../../core/request-pricing.js';
import { taskAssignees, applyTaskAssignees, toggledAssignees, isGenericAssignee } from '../../core/task-assignees.js';

//============= GLOBAL TASK & TIME MANAGER ===============//

OL.globalTaskFilterState = { 
    query: '', 
    status: 'Open',     
    assignee: 'All',   
    dateRange: 'All',  
    groupBy: 'client', 
    subGroupBy: 'none',
    layout: 'list',        // list | tree | outline
    treeG: '', treeS: '',  // the group (and sub-group) picked in the Folder tree layout
    outlineOpen: {}, outlineLvl: {}
};
// Group, Sub-Group and Layout are remembered in this browser, the same as the resource library's.
const TASK_VIEW_KEY = 'ol_task_view', TASK_VIEW_FIELDS = ['groupBy', 'subGroupBy', 'layout'];
try {
    const saved = JSON.parse(localStorage.getItem(TASK_VIEW_KEY) || '{}');
    const ok = { groupBy: ['client', 'request', 'status', 'assignee', 'date', 'type', 'resource'], subGroupBy: ['none', 'client', 'request', 'status', 'assignee', 'date', 'type', 'resource'], layout: ['list', 'tree', 'outline'] };
    TASK_VIEW_FIELDS.forEach((k) => { if (ok[k].includes(saved[k])) OL.globalTaskFilterState[k] = saved[k]; });
} catch (e) { /* nothing saved, or storage blocked: keep the defaults */ }

// Estimate column width, and the space to its right (timer 26+4+44, billable 34, avatar 56, three 10px gaps, row padding 14).
OL.EST_COL_W = 150;
OL.EST_GAP = 28;      // space between the estimate and the controls
OL.EST_CTRL_W = 190;  // the controls (timer, time used, $, assignee) sit tight, right-aligned, in a box this wide
OL.EST_COL_RIGHT = OL.EST_CTRL_W + OL.EST_GAP + 14 + 10;   // + row padding + gap before the box

// Estimated / used / left for a group of tasks, with the total sitting in the same column as each row's estimate.
// Used by every grouped task list (Task Manager, client tasks, the Daily Dashboard stream).
// opts.day (YYYY-MM-DD): the group is "the tasks due that day", so the line speaks for that day ("today" / "Tue") and, for
// today and later, adds Open: the hours of availability still free that day for the people in the assignee filter
// (the same number as the Availability table). Without it the group is just a set of tasks: "all time".
OL.taskGroupTotalHtml = function(items, opts = {}) {
    const tasks = (items || []).filter(t => !t._type || t._type === 'task');
    if (!tasks.length) return '';
    const hoursUsed = (t) => Number(t.loggedHours || t.hoursLogged || 0);
    const todayKey = OL.localDateStr();
    const day = opts.day && /^\d{4}-\d{2}-\d{2}$/.test(opts.day) ? opts.day : '';
    let est, done, remaining, carried = 0;
    const carriedList = [];
    if (day) {
        // One day's group: only the part of each task that falls on THAT day, the same split the Availability table uses
        // (a 4h task with a 2h daily limit is 2h on its first day and 2h on the next, not 4h on the first).
        const onDay = (slots) => slots.filter(x => x.date === day).reduce((n, x) => n + x.hours, 0);
        est = tasks.reduce((sum, t) => sum + onDay(taskDaySlots(t)), 0);
        // Completed = ALL time tracked on that day by the people in the assignee filter, on any task (meetings are added below). The work done on a day
        // is not limited to the tasks due that day: a task due earlier, later or with no date counts when time went into it.
        const dayKeyOf = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
        const rosterNames = (state.master?.sphynxTeam || []).map(m => m.name);
        const doneBy = (OL.dashboardTaskState?.assignees || []).filter(n => rosterNames.includes(n));
        done = Object.values(state.clients || {}).filter(c => c && c.projectData && !c._metaOnly)
            .flatMap(c => c.projectData.clientTasks || [])
            .reduce((sum, t) => sum + (Array.isArray(t?.timeLog) ? t.timeLog : []).reduce((n, e) => {
                if (!e || !(e.end || e.start)) return n;
                if (doneBy.length && e.by && !doneBy.includes(e.by)) return n;      // someone else's time; entries with no name count
                return dayKeyOf(e.end || e.start) === day ? n + (Number(e.minutes) || 0) / 60 : n;
            }, 0), 0);
        remaining = tasks.reduce((sum, t) => sum + onDay(taskRemainingSlots(t, undefined, { today: todayKey })), 0);
        // Meetings are part of the day too, for the people in the assignee filter (matched on the event's assignee, like Free).
        // A meeting that has ended counts as Completed (its logged time, the hours on the meeting row) and as Estimated (the same
        // hours, so Completed + Remaining add up). One still to come, or in progress, counts in full as Estimated and Remaining.
        const nowMs = Date.now();
        (OL._dashboardEventsCache || []).forEach((evt) => {
            if (!evt || evt.all_day || !evt.start || dayKeyOf(evt.start) !== day) return;
            if (doneBy.length && !doneBy.some(n => evt.assignee === n || (Array.isArray(evt.assignees) && evt.assignees.includes(n)))) return;
            const startMs = new Date(evt.start).getTime(), endMs = evt.end ? new Date(evt.end).getTime() : startMs;
            if (endMs <= nowMs) {
                const hrs = Number(evt.logged_hours) || 0;      // over: whatever time was logged for it
                done += hrs; est += hrs;
            } else {
                const hrs = Math.max(0, (endMs - startMs) / 3600000);      // still to come: its scheduled length
                est += hrs; remaining += hrs;
            }
        });
        // Carry-over: a task whose date is earlier (a longer one that spills over, or one not done on its day) has no row in this
        // group, but its remaining hours land on this day, and the Availability table counts them. Same people filter as Free.
        const inGroup = new Set(tasks.map(t => t.id));
        const roster0 = (state.master?.sphynxTeam || []).map(m => m.name);
        const who = (OL.dashboardTaskState?.assignees || []).filter(n => roster0.includes(n));
        Object.values(state.clients || {}).filter(c => c && c.projectData && !c._metaOnly).forEach((c) => (c.projectData.clientTasks || []).forEach((t) => {
            if (!t || inGroup.has(t.id) || t.status === 'Done' || t.status === 'Approved' || t.status === 'Completed' || t.completed) return;
            const start = String(t.dueDate || t.blockedOn?.dueDate || '').slice(0, 10);
            if (!start || start >= day) return;   // only tasks that started earlier
            if (who.length && !taskAssignees(t).some(n => who.includes(n))) return;
            const r = onDay(taskRemainingSlots(t, undefined, { today: todayKey }));
            if (r <= 0.004) return;
            est += r; remaining += r; carried += r;     // what is left of it, whatever it was planned for originally
            carriedList.push(`${t.title || t.name || 'Task'} (${c.meta?.name || 'Project'}, was due ${start}): ${r.toFixed(2)}h`);
        }));
    } else {
        est = tasks.reduce((sum, t) => sum + taskEstimatedHours(t), 0);                               // estimated work
        done = tasks.reduce((sum, t) => sum + hoursUsed(t), 0);                                        // time tracked so far
        remaining = tasks.reduce((sum, t) => sum + Math.max(0, taskEstimatedHours(t) - hoursUsed(t)), 0);   // still to do (a task past its estimate has 0 left, it does not cancel another's)
    }

    const scope = !day ? 'all time' : (day === todayKey ? 'today' : OL.formatDayKey(day, { weekday: 'short' }));

    let openCell = '';
    if (day && day >= todayKey) {
        const roster = (state.master?.sphynxTeam || []).map(m => m.name);
        const people = (OL.dashboardTaskState?.assignees || []).filter(n => roster.includes(n));
        if (people.length) {
            const events = OL._dashboardEventsCache || [];
            const allTasks = Object.values(state.clients || {}).filter(c => c && c.projectData && !c._metaOnly).flatMap(c => c.projectData.clientTasks || []);
            const perPerson = people.map(n => ({ n, h: Math.max(0, memberDayHours(n, day) - workdayGoneHours(events, n, day) - dailyLoadHours(events, allTasks, n, day)) }));
            const free = perPerson.reduce((sum, p) => sum + p.h, 0);
            const breakdown = perPerson.map(p => `${p.n}: ${(Math.round(p.h * 10) / 10).toFixed(1)}h`).join(', ');
            openCell = `<span class="muted" title="Hours still free ${day === todayKey ? 'today' : 'that day'}, after meetings and tasks, added up for ${people.length} ${people.length === 1 ? 'person' : 'people'} (${esc(breakdown)}). Same number as the Availability table.">Free ${scope}${people.length > 1 ? ` (${people.length} people)` : ''} <strong style="font-size:12px; color:${(() => { const h = Math.round(free * 10) / 10; return h <= 0 ? '#f87171' : h <= 2 ? '#f5b942' : '#2dd4bf'; })()};">${(Math.round(free * 10) / 10).toFixed(1)}h</strong></span>`;
        }
    }
    const cell = (label, value, color) => `<span class="muted">${label} ${scope} <strong style="font-size:12px; color:${color};">${value.toFixed(2)}h</strong></span>`;
    return `<div class="tiny monospace" title="${day ? "Only the hours that fall on this day: a long task is split over days by the daily limit, like the Availability table. " : ""}Tasks with no estimate count the default (1h, or the follow-up default). Remaining = estimate minus time tracked, per task." style="margin-top:12px; padding:10px ${OL.EST_COL_RIGHT}px 0 0; border-top:1px solid var(--line); display:flex; justify-content:flex-end; align-items:center; gap:18px; flex-wrap:wrap;">
        ${cell('Estimated', est, 'var(--text)')}${cell('Completed', done, 'var(--accent)')}${cell('Remaining', remaining, remaining > 0 ? '#f5b942' : '#22c55e')}${carried > 0.004 ? `<span class="muted" title="${esc('Included in Estimated and Remaining. Tasks with an earlier date that still have work left land on this day:\n' + carriedList.slice(0, 15).join('\n') + (carriedList.length > 15 ? `\n…and ${carriedList.length - 15} more` : ''))}">incl. <strong style="font-size:12px;">${carried.toFixed(2)}h</strong> carried over</span>` : ''}${openCell}</div>`;
};
OL.activeTaskTimer = { 
    clientId: null, 
    taskId: null, 
    startTime: null, 
    intervalId: null, 
    elapsedSeconds: 0 
};

// -------------------------------------------------------------
// MENTIONS IN THE TASK LIST — shared by both the master Task Manager and
// the Daily Dashboard (both render rows via OL.renderTaskRowHTML), so a
// task you were @mentioned on floats to the top with the mention shown as
// a sub-row underneath it, and the "Show/Hide Comments" toggle works the
// same in both places off one shared flag.
// -------------------------------------------------------------
OL.showTaskComments = true;

OL.toggleShowTaskComments = function() {
    OL.showTaskComments = !OL.showTaskComments;
    OL.refreshTaskView();
};

// Per-card "show every comment" expansion, toggled by clicking the 💬
// counter on a task's row — independent of the global mentions toggle
// above (that one auto-surfaces just the comments that tag you; this one
// is an explicit per-card opt-in to see the whole thread inline).
OL.expandedCommentCards = {};

OL.toggleExpandedTaskComments = function(taskId) {
    OL.expandedCommentCards[taskId] = !OL.expandedCommentCards[taskId];
    OL.refreshTaskView();
};

OL.toggleTaskBillable = function(clientId, taskId) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t =>
            String(t.id) === String(taskId) || String(t.key) === String(taskId)
        );
        if (!task) return;
        if (OL.isClientTaskForBilling && OL.isClientTaskForBilling(task, client)) { task.billable = false; alert('Client tasks are never billable.'); return; }
        task.billable = !OL.isTaskBillable(task, client);
    }, clientId);
    OL.refreshTaskView();
};

OL.getMyMentionName = function() {
    return (state.currentUser?.name || '').toLowerCase();
};

// Every comment on this task (internal only — ClickUp imports were never
// tagged by anyone here) that mentions the current logged-in person.
OL.getTaskMentionComments = function(task) {
    const myName = OL.getMyMentionName();
    if (!myName) return [];
    return (task.comments || []).filter(c => (c.mentions || []).some(m => (m.name || '').toLowerCase() === myName));
};

OL.taskHasMentionOfMe = function(task) {
    return OL.getTaskMentionComments(task).length > 0;
};

// "Checked" = the viewed box ("You were tagged — mark as viewed") ticked by me. Comments I've been tagged on but haven't
// ticked are the ones the lists surface by default; ticking one takes it off the list (the 💬 count still shows all).
OL.commentCheckedByMe = function(c) {
    const me = OL.getMyMentionName();
    return (c?.viewedBy || []).some(v => String(v.name || '').toLowerCase() === me);
};
OL.getTaskUncheckedMentionComments = function(task) {
    return OL.getTaskMentionComments(task).filter(c => !OL.commentCheckedByMe(c));
};

// Ticking the box right on the list row (stopPropagation keeps the row's click from opening the task).
OL.checkTaskCommentFromRow = async function(event, clientId, taskId, commentId) {
    event?.stopPropagation();
    await OL.markTaskCommentViewed(clientId, taskId, commentId);
    OL.refreshTaskView();
};

// Stable sort: tasks with a mention of me first (most recent mention
// first among those), everything else keeps its existing relative order.
OL.sortTasksMentionsFirst = function(tasks) {
    const withMentions = [];
    const rest = [];
    tasks.forEach(t => {
        const mentions = OL.getTaskUncheckedMentionComments(t);
        if (mentions.length) withMentions.push({ t, latest: mentions.reduce((max, c) => Math.max(max, new Date(c.date || 0).getTime()), 0) });
        else rest.push(t);
    });
    withMentions.sort((a, b) => b.latest - a.latest);
    return [...withMentions.map(x => x.t), ...rest];
};

// The row itself (unchanged) plus a sub-row underneath when either:
// (a) comments are globally visible and this task has a mention of me, or
// (b) this specific card has been expanded via its 💬 counter — in which
// case every comment on it shows, not just mentions.
OL.renderTaskRowWithMentions = function(t, todayStr, enableBulkSelect = true) {
    const rowHTML = OL.renderTaskRowHTML(t, todayStr, enableBulkSelect);   // includes the nested "waiting on" list

    const isExpanded = !!OL.expandedCommentCards[t.id];
    // By default only the comments that tag me and that I haven't checked off; the 💬 count opens the whole thread.
    const mentions = OL.showTaskComments ? OL.getTaskUncheckedMentionComments(t) : [];
    const toShow = OL.commentsForViewer(isExpanded ? (t.comments || []) : mentions);
    if (!toShow.length) return rowHTML;

    const sorted = [...toShow].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));
    const subrow = `
        <div style="margin: -2px 0 6px ${t.parentTaskId ? '48px' : '20px'}; padding:8px 12px; border-left:2px solid var(--accent); background:rgba(var(--accent-rgb),0.05); border-radius:0 6px 6px 0; cursor:pointer;"
             onclick="OL.openTaskInContext('${t.clientId}', '${t.id}')">
            ${sorted.map(c => `
                <div class="tiny" style="display:flex; gap:6px; align-items:flex-start; margin-bottom:6px;">
                    <i data-lucide="${isExpanded ? 'message-square' : 'at-sign'}" style="width:10px;height:10px; color:var(--accent); flex-shrink:0; margin-top:3px;"></i>
                    <strong style="flex-shrink:0; width:100px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(c.author || 'Someone')}</strong>
                    <span class="muted" style="font-size:10px; flex-shrink:0; width:70px;">${c.date ? esc(new Date(c.date).toLocaleDateString([], { dateStyle: 'medium' })) : ''}</span>
                    <span style="flex:1; min-width:0; white-space:normal; overflow-wrap:break-word; line-height:1.4;">${OL.renderCommentTextWithMentions ? OL.renderCommentTextWithMentions(c.text, c.html) : esc(c.text)}</span>
                    ${(c.mentions || []).some(m => String(m.name || '').toLowerCase() === OL.getMyMentionName()) && !OL.commentCheckedByMe(c) ? `
                        <label class="tiny" style="flex-shrink:0; display:inline-flex; align-items:center; gap:4px; color:var(--accent); cursor:pointer;" onclick="event.stopPropagation();" title="You were tagged — mark as viewed">
                            <input type="checkbox" style="margin:0; cursor:pointer;" onclick="OL.checkTaskCommentFromRow(event, '${t.clientId}', '${t.id}', '${c.id}')"> Checked
                        </label>` : ''}
                </div>
            `).join('')}
        </div>
    `;
    return rowHTML + subrow;
};

// -------------------------------------------------------------
// ASSIGNEE / STATUS FILTER — reusable list-building for the two filter
// dropdowns. Distinct values are pulled from whatever task set is
// currently in scope so the dropdown never offers an option with zero
// matches.
// -------------------------------------------------------------
OL.getDistinctAssignees = function(tasks) {
    const names = new Set();
    tasks.forEach(t => { taskAssignees(t).forEach(a => names.add(a)); });
    return [...names].sort();
};

OL.getDistinctStatuses = function(tasks) {
    const names = new Set();
    tasks.forEach(t => { names.add(t.status || 'Pending Sphynx Action'); });
    return [...names].sort();
};

OL.filterTasksByAssigneeStatus = function(tasks, assignee, status) {
    return tasks.filter(t => {
        const people = taskAssignees(t);
        const assigneeMatch = (assignee === 'all') || (people.length ? people : ['Sphynx Task']).includes(assignee);
        const statusMatch = (status === 'all') || (t.status || 'Pending Sphynx Action') === status;
        return assigneeMatch && statusMatch;
    });
};

// 🗂️ Bulk Task Editor selection — { taskId: clientId } so we know which
// client each selected task belongs to even when selecting across the
// master rollup (which spans many clients at once).
OL.bulkTaskSelection = OL.bulkTaskSelection || {};

// 🔌 Standardized Third-Party / Vendor Assignees
OL.thirdPartyAssignees = [
    "Zapier Support",
    "Developer / Engineering",
    "Vendor / App Support",
    "External Consultant"
];

// Master Status Pipeline Fallback
OL.getSystemStatuses = function() {
    if (Array.isArray(state.master?.taskStatuses)) {
        // The status list is saved in the database, so a status added in code has to be slotted in here or it never shows.
        let list = state.master.taskStatuses;
        if (!list.some(s => String(s?.name || '').toLowerCase() === 'developer/third party task')) {
            const at = list.findIndex(s => s?.isClosed);
            const add = { id: 'st-dev3p', name: 'Developer/Third Party Task', color: '#8b5cf6', isClosed: false };
            list = at < 0 ? [...list, add] : [...list.slice(0, at), add, ...list.slice(at)];
        }
        // Approved is its own end state, separate from Done: the client has signed off on it.
        if (!list.some(s => String(s?.name || '').toLowerCase() === 'approved')) {
            list = [...list, { id: 'st-approved', name: 'Approved', color: '#22c55e', isClosed: true }];
        }
        return list;
    }
    return [
        { id: "st-1", name: "Pending Sphynx Action", color: "#64c6a2", isClosed: false },
        { id: "st-blocked-client", name: "Pending Client Action", color: "#0880ea", isClosed: false },
        { id: "st-2", name: "Pending Client Feedback", color: "#0880ea", isClosed: false },
        { id: "st-3", name: "Pending Client Document", color: "#4a55e6", isClosed: false },
        { id: "st-4", name: "Pending Client Review", color: "#b83dba", isClosed: false },
        { id: "st-5", name: "Pending Developer Update", color: "#9e832c", isClosed: false },
        { id: "st-6", name: "Pending Third Party Support", color: "#ffca18", isClosed: false },
        { id: "st-7", name: "Needs Follow Up", color: "#ff7f27", isClosed: false },
        { id: "st-8", name: "Client Task", color: "#cb1d63", isClosed: false },
        { id: "st-dev3p", name: "Developer/Third Party Task", color: "#8b5cf6", isClosed: false },
        { id: "st-9", name: "Done", color: "#299764", isClosed: true },
        { id: "st-approved", name: "Approved", color: "#22c55e", isClosed: true }
    ];
};

// Helper: Resolve team members for a given client ID
OL.getClientTeamOptions = function(clientId) {
    const client = state.clients?.[clientId];
    const teamMembers = client?.projectData?.team || client?.projectData?.teamMembers || [];
    return teamMembers.map(m => typeof m === 'string' ? { id: m, name: m } : { id: m.id || m.name, name: m.name || m.email || 'Team Member' });
};

// Helper: Calculate Scoping Sheet totals vs Logged Hours per Client
OL.getClientReconciliationMetrics = function(clientId) {
    const client = state.clients?.[clientId];
    if (!client) return { scopedHours: 0, scopedValue: 0, loggedHours: 0, hourlyRate: 300, remainingHours: 0, remainingValue: 0, burnRate: 0 };

    const hourlyRate = state.master?.rates?.baseHourlyRate || 300;
    const sheet = client.projectData?.scopingSheets?.[0];
    const lineItems = sheet?.lineItems || [];
    let scopedHours = 0;
    let scopedValue = 0;

    lineItems.forEach(item => {
        const res = typeof OL.getResourceById === 'function' ? OL.getResourceById(item.resourceId) : null;
        const rowVal = res && typeof OL.calculateRowFee === 'function' ? OL.calculateRowFee(item, res) : (item.total || 0);
        scopedValue += rowVal;
        const itemHours = item.hours || (rowVal ? rowVal / hourlyRate : 0);
        scopedHours += itemHours;
    });

    const tasks = client.projectData?.clientTasks || [];
    const loggedHours = tasks.reduce((sum, t) => sum + Number(t.loggedHours || t.hoursLogged || 0), 0);

    const remainingHours = scopedHours - loggedHours;
    const usedValue = loggedHours * hourlyRate;
    const remainingValue = scopedValue - usedValue;
    const burnRate = scopedHours > 0 ? Math.min(Math.round((loggedHours / scopedHours) * 100), 999) : 0;

    return { scopedHours, scopedValue, loggedHours, hourlyRate, usedValue, remainingHours, remainingValue, burnRate };
};

// ================= 🗑️ TASK DELETION HANDLERS ================= //

OL.deleteTask = function(clientId, taskId, skipConfirm = false) {
    if (!skipConfirm && !confirm("Are you sure you want to delete this task? This action cannot be undone.")) {
        return;
    }

    if (OL.activeTaskTimer.taskId === taskId) {
        OL.stopLiveTaskTimer();
    }

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        if (!client || !client.projectData?.clientTasks) return;

        // Deleting the client follow-up parks it until the next follow-up would have been due, rather than the
        // rules making a new one on the very next save (core/client-work-rules.js).
        const doomed = client.projectData.clientTasks.find(t => String(t.id) === String(taskId) || String(t.key) === String(taskId));
        if (doomed?.consolidatedFollowUp && typeof OL.snoozeClientFollowUp === 'function') OL.snoozeClientFollowUp(client);

        // Deleting a status note counts as "asked": otherwise the rules make a new one on the very next save.
        if (doomed?.statusNoteFor) {
            const target = client.projectData.clientTasks.find(t => String(t.id) === String(doomed.statusNoteFor));
            if (target) target.statusNoteAt = new Date().toISOString().slice(0, 10);
        }

        client.projectData.clientTasks = client.projectData.clientTasks.filter(t => 
            String(t.id) !== String(taskId) && String(t.key) !== String(taskId)
        );
    }, clientId);

    delete OL.bulkTaskSelection[taskId];

    if (OL._activeModalTaskContext?.taskId === taskId) {
        OL.closeModal();
    }

    OL.refreshTaskView();
};

OL.bulkDeleteTasks = function() {
    const ids = Object.keys(OL.bulkTaskSelection);
    if (ids.length === 0) return;

    if (!confirm(`Are you sure you want to permanently delete these ${ids.length} tasks?`)) {
        return;
    }

    const byClient = {};
    Object.entries(OL.bulkTaskSelection).forEach(([taskId, clientId]) => {
        if (!byClient[clientId]) byClient[clientId] = [];
        byClient[clientId].push(taskId);
    });

    Object.entries(byClient).forEach(([clientId, taskIds]) => {
        updateAndSync(() => {
            const client = state.clients?.[clientId];
            if (!client?.projectData?.clientTasks) return;

            const idSet = new Set(taskIds.map(String));
            if (client.projectData.clientTasks.some(t => t.consolidatedFollowUp && (idSet.has(String(t.id)) || idSet.has(String(t.key)))) && typeof OL.snoozeClientFollowUp === 'function') {
                OL.snoozeClientFollowUp(client);   // see deleteTask
            }
            client.projectData.clientTasks.filter(t => t.statusNoteFor && (idSet.has(String(t.id)) || idSet.has(String(t.key)))).forEach(n => {
                const target = client.projectData.clientTasks.find(t => String(t.id) === String(n.statusNoteFor));
                if (target) target.statusNoteAt = new Date().toISOString().slice(0, 10);   // deleted = asked, see deleteTask
            });
            client.projectData.clientTasks = client.projectData.clientTasks.filter(t => 
                !idSet.has(String(t.id)) && !idSet.has(String(t.key))
            );
        }, clientId);
    });

    OL.bulkTaskSelection = {};
    OL.refreshTaskView();
};

// ---------------------------------------------------------------
// WHO IS AN ASSIGNEE: Sphynx staff, a partner's team, or a client's team.
// One classifier so every screen (Task Manager, dashboard, filters, quick
// creator) gives the same answer. A task is one of:
//   Sphynx Task | Client Task | {Partner name} Task | Developer / 3rd Party Task
// ---------------------------------------------------------------
const lc = (v) => String(v || '').trim().toLowerCase();

// Real Sphynx staff names. Staff read them off the team roster. A partner or client login never receives the
// roster (it holds emails and rates), only a names-only list from the database (ol_sphynx_team_names). Until
// that function exists we fall back to names already on tasks that no client or partner team member explains.
OL.getSphynxNames = function({ realOnly = false } = {}) {
    if (window.IS_GUEST !== true) {
        return (state.master?.sphynxTeam || []).map(m => m.name).filter(Boolean);
    }
    const fromDb = state.master?.sphynxTeamNames;
    if (Array.isArray(fromDb) && fromDb.length) return fromDb.map(m => m.name).filter(Boolean);
    if (realOnly) return [];
    const signature = Object.values(state.clients || {}).reduce((n, c) => n + 1 + (c.projectData?.clientTasks || []).length, 0);
    if (OL._inferredSphynxNames && OL._inferredSphynxNamesFor === signature) return OL._inferredSphynxNames;

    const generic = new Set(['sphynx task', 'sphynx', 'client task', 'client']);
    const vendors = new Set((OL.thirdPartyAssignees || []).map(lc));
    const found = new Map();
    // Anyone who is on ANY project's team is not Sphynx staff.
    const known = new Set();
    Object.values(state.clients || {}).forEach(c => {
        OL.getClientTeamOptions(c.id).forEach(m => known.add(lc(m.name)));
        if (c.meta?.status === 'Partner') known.add(lc(OL.getPartnerTaskLabel(c)));
    });
    Object.values(state.clients || {}).forEach(c => {
        (c.projectData?.clientTasks || []).forEach(t => {
            const a = String(t.assignee || '').trim();
            if (!a || generic.has(lc(a)) || vendors.has(lc(a)) || known.has(lc(a))) return;
            found.set(lc(a), a);
        });
    });
    OL._inferredSphynxNames = [...found.values()].sort();
    OL._inferredSphynxNamesFor = signature;
    return OL._inferredSphynxNames;
};

// The partner a project belongs to: the project itself if it IS a partner, else the partner that manages it.
OL.getPartnerFor = function(client) {
    if (!client) return null;
    if (client.meta?.status === 'Partner') return client;
    const owner = client.meta?.partnerOwner;
    return owner ? (state.clients?.[owner] || null) : null;
};
OL.getPartnerTaskLabel = function(partner) {
    return `${partner?.meta?.name || 'Partner'} Task`;
};

OL.classifyTask = function(task, client) {
    const SPHYNX = { key: 'sphynx', label: 'Sphynx Task' };
    const CLIENT = { key: 'client', label: 'Client Task' };
    // Status notes and the client follow-up are Sphynx's own housekeeping whoever they are assigned to (often the
    // project's Communications person, who may not be on the Sphynx team list). Never the client's: client-owned tasks
    // have no due date and drop out of the due-date views.
    if (task?.statusNoteFor || task?.consolidatedFollowUp || task?.askKind === 'follow_up') return SPHYNX;
    const a = String(task?.assignee || task?.responsibleParty || '').trim();
    const al = a.toLowerCase();
    if (!a) return task?.isClientTask === true ? CLIENT : SPHYNX;
    if (al === 'sphynx task' || al === 'sphynx') return SPHYNX;
    if ((OL.thirdPartyAssignees || []).some(x => lc(x) === al)) return { key: 'thirdparty', label: 'Developer / 3rd Party Task' };
    if (al === 'client task' || al === 'client') return CLIENT;
    if (OL.getSphynxNames({ realOnly: true }).some(n => lc(n) === al)) return SPHYNX;

    const c = client || state.clients?.[task?.clientId] || null;
    const partner = OL.getPartnerFor(c);
    if (c && partner && c.id !== partner.id && OL.getClientTeamOptions(c.id).some(m => lc(m.name) === al)) return CLIENT;
    if (partner && (lc(OL.getPartnerTaskLabel(partner)) === al || OL.getClientTeamOptions(partner.id).some(m => lc(m.name) === al))) {
        return { key: 'partner', label: OL.getPartnerTaskLabel(partner), partnerId: partner.id };
    }
    if (OL.getSphynxNames().some(n => lc(n) === al)) return SPHYNX;   // (guess used only before the database list exists)
    // A first name only one team member has ("Anthony" for "Anthony Schorling") is that Sphynx team member.
    const team = (state.master?.sphynxTeam || []).filter(m => m?.name);
    if (team.filter(m => lc(String(m.name).trim().split(/\s+/)[0]) === al).length === 1) return SPHYNX;
    return CLIENT;   // any other named person on a project is the client's
};

// A task the CLIENT owns (nobody on it is Sphynx, a partner or a vendor). Those don't have due dates of their
// own: the client follow-up chases them, so a date on one only creates noise (and false "overdue"s).
OL.taskIsClientOwned = function(task, client) {
    if (task?.statusNoteFor || task?.consolidatedFollowUp || task?.askKind === 'follow_up') return false;
    const people = taskAssignees(task);
    if (!people.length) return task?.isClientTask === true;
    return people.every(a => OL.classifyTask({ assignee: a, clientId: task?.clientId }, client || state.clients?.[task?.clientId]).key === 'client');
};

// A task a developer or third party owns (status "Developer/Third Party Task", or assigned only to developer/vendor
// people). Like client tasks: no due date of its own, the follow-up task chases it.
OL.DEV_3P_STATUS = 'Developer/Third Party Task';
OL.taskIsThirdPartyOwned = function(task, client) {
    if (!task || task.statusNoteFor || task.consolidatedFollowUp || task.askKind === 'follow_up') return false;
    if (task.status === OL.DEV_3P_STATUS) return true;
    const people = taskAssignees(task);
    if (!people.length) return false;
    return people.every(a => OL.classifyTask({ assignee: a, clientId: task.clientId }, client || state.clients?.[task.clientId]).key === 'thirdparty');
};
// Tasks with no due date of their own (client- or developer/third-party-owned).
OL.taskIsDueless = (task, client) => OL.taskIsClientOwned(task, client) || OL.taskIsThirdPartyOwned(task, client);

// Kept for callers that only need "is this Sphynx staff?"
OL.isSphynxAssignee = function(assignee) {
    if (!assignee) return true;
    return OL.classifyTask({ assignee }).key === 'sphynx';
};

// Option lists shared by the quick creator. `clientId` blank = no project chosen yet.
OL.buildQuickTaskAssigneeOptions = function(clientId) {
    const client = clientId ? state.clients?.[clientId] : null;
    const partner = client
        ? OL.getPartnerFor(client)
        : (window.IS_GUEST === true && state.loginIsPartner ? state.clients?.[state.loginClientId] : null);
    const seen = new Set(['sphynx task', 'client task']);
    const group = (label, names) => {
        const fresh = [...new Set(names.filter(Boolean))].filter(n => { const k = lc(n); if (seen.has(k)) return false; seen.add(k); return true; });
        return fresh.length ? `<optgroup label="${esc(label)}">${fresh.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</optgroup>` : '';
    };

    let html = `<option value="Sphynx Task" selected>Sphynx Task (unassigned)</option><option value="Client Task">Client Task</option>`;
    if (partner) {
        const label = OL.getPartnerTaskLabel(partner);
        seen.add(lc(label));
        html += `<option value="${esc(label)}">${esc(label)}</option>`;
    }
    html += group('Sphynx Team', OL.getSphynxNames());
    if (partner) html += group(`${partner.meta?.name || 'Partner'} Team`, OL.getClientTeamOptions(partner.id).map(m => m.name));
    if (client && (!partner || client.id !== partner.id)) html += group(`${client.meta?.name || 'Client'} Team`, OL.getClientTeamOptions(client.id).map(m => m.name));
    html += group('Third-Party / Vendors', OL.thirdPartyAssignees || []);
    return html;
};

// Assignee filter on the Task Manager: the groups of tasks, then the people.
OL.buildTaskFilterAssigneeOptions = function(tasks, selected) {
    const sel = (v) => (selected === v ? ' selected' : '');
    const opt = (v, label) => `<option value="${esc(v)}"${sel(v)}>${esc(label)}</option>`;

    // Partners in view: a partner login sees its own; staff see every partner that has clients or a team.
    const partners = (window.IS_GUEST === true && state.loginIsPartner)
        ? [state.clients?.[state.loginClientId]].filter(Boolean)
        : Object.values(state.clients || {}).filter(c => c.meta?.status === 'Partner' &&
            (OL.getClientTeamOptions(c.id).length || Object.values(state.clients).some(x => x.meta?.partnerOwner === c.id)));

    const seen = new Set();
    const group = (label, names) => {
        const fresh = [...new Set(names.filter(Boolean))].filter(n => { const k = lc(n); if (seen.has(k)) return false; seen.add(k); return true; });
        return fresh.length ? `<optgroup label="${esc(label)}">${fresh.map(n => opt(n, n)).join('')}</optgroup>` : '';
    };

    let html = opt('All', 'All Assignees') + opt('Sphynx', 'All Sphynx Tasks') + opt('Client', 'All Client Tasks');
    partners.forEach(pt => { html += opt(`partner:${pt.id}`, `All ${pt.meta?.name || 'Partner'} Tasks`); });
    html += opt('3rdParty', 'All 3rd Party / Developer Tasks');

    html += group('Sphynx Team', OL.getSphynxNames());
    partners.forEach(pt => { html += group(`${pt.meta?.name || 'Partner'} Team`, OL.getClientTeamOptions(pt.id).map(m => m.name)); });

    // Client people: only those with a task in view, grouped by project, so no option ever matches nothing.
    const byClient = new Map();
    (tasks || []).forEach(t => {
        if (t.taskClass !== 'client') return;
        (t.assignees && t.assignees.length ? t.assignees : [t.assignee]).forEach(name => {
            const a = String(name || '').trim();
            if (!a || ['client task', 'client'].includes(lc(a))) return;
            if (!byClient.has(t.clientName)) byClient.set(t.clientName, []);
            byClient.get(t.clientName).push(a);
        });
    });
    [...byClient.entries()].sort((x, y) => String(x[0]).localeCompare(String(y[0]))).forEach(([name, people]) => {
        html += group(`${name} Team`, people.sort());
    });

    html += group('3rd Party Vendors', OL.thirdPartyAssignees || []);
    return html;
};

OL.renderBusinessTaskManager = function() {
    const main = document.getElementById("mainContent");
    if (!main) return;

    const clients = getBusinessScopedClients();
    
    // Aggregate tasks from all clients
    let masterTasks = clients.flatMap(c => 
        (c.projectData?.clientTasks || []).map(t => {
            const teamMembers = c.projectData?.team || c.projectData?.teamMembers || [];
            
            // Derived from the assignee's name (Sphynx staff / partner team / client team / vendor), never from
            // the stored t.isClientTask flag, which older tasks have stuck at the wrong value.
            const cls = OL.classifyTask(t, c);

            return {
                ...t,
                clientName: c.meta?.name || 'Unknown Client',
                clientId: c.id,
                teamMembers: teamMembers,
                assignee: t.assignee || t.responsibleParty || (t.isClientTask ? 'Client Task' : 'Sphynx Task'),
                assignees: taskAssignees({ assignee: t.assignee || t.responsibleParty || (t.isClientTask ? 'Client Task' : 'Sphynx Task'), assignees: t.assignees }),
                dueDate: OL.taskIsDueless(t, c) ? '' : t.dueDate,   // client tasks have no due dates of their own
                taskType: cls.label,
                taskClass: cls.key,
                taskPartnerId: cls.partnerId || null,
                resourceName: t.resourceName || t.category || 'General Resource',
                loggedHours: Number(t.loggedHours || t.hoursLogged || 0)
            };
        })
    );

    const totalLoggedHours = masterTasks.reduce((acc, t) => acc + t.loggedHours, 0);
    const masterStatuses = OL.getSystemStatuses();

    main.innerHTML = `
        <div class="section-header">
            <div>
                <h2><i data-lucide="check-square" style="width:24px;height:24px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Cross-Project Task & Time Engine</h2>
                <div class="small muted">Consolidated deliverables, team assignments, third-party logs, and scoping reconciliation</div>
            </div>
            <div class="header-actions" style="display:flex; gap:10px; align-items:center;">
                <button class="btn small soft" onclick="OL.toggleShowTaskComments()" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="${OL.showTaskComments ? 'eye-off' : 'eye'}" style="width:14px;height:14px;"></i> ${OL.showTaskComments ? 'Hide' : 'Show'} Comments
                </button>
                <button class="btn small soft" onclick="OL.openStatusManagerModal()" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="settings-2" style="width:14px;height:14px;"></i> Status Pipeline
                </button>
                <button class="btn small primary" onclick="OL.openTimeReportModal()" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="bar-chart-2" style="width:14px;height:14px;"></i> Reconciliation Report
                </button>
                <div class="pill tiny accent" style="font-weight: bold; display:flex; align-items:center; gap:6px;">
                    <i data-lucide="clock" style="width:14px;height:14px;"></i> Total Hours: ${totalLoggedHours.toFixed(2)}h
                </div>
                <button class="btn small soft" onclick="OL.renderBusinessTaskManager()" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="rotate-cw" style="width:14px;height:14px;"></i> Refresh
                </button>
            </div>
        </div>

        ${OL.renderBulkTaskToolbar()}

        <!-- QUICK TASK CREATOR BAR -->
        <div class="card" style="padding: 16px; margin-bottom: 20px; background: rgba(var(--accent-rgb), 0.04); border: 1px solid var(--accent); position: relative; z-index: 100; overflow: visible;">
            <div style="font-weight: 800; font-size: 11px; letter-spacing: 0.05em; text-transform: uppercase; color: var(--accent); margin-bottom: 10px; display:flex; align-items:center; gap:6px;">
                <i data-lucide="zap" style="width:14px;height:14px;"></i> Quick Task Creator
            </div>
            <form onsubmit="event.preventDefault(); OL.createGlobalQuickTask();" class="quick-task-form" style="display:flex; flex-wrap:wrap; gap:10px; align-items:center;">
                
                <!-- SEARCHABLE PROJECT/CLIENT PICKER -->
                <div class="qtf-field" style="flex:0 1 220px; min-width:200px; position:relative;">
                    <!-- Hidden input maintaining backwards compatibility for forms reading element.value -->
                    <input type="hidden" id="quick-task-client" value="">
                    
                    <div style="position:relative; display:flex; align-items:center;">
                        <i data-lucide="building" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none; z-index:2;"></i>
                        <input type="text" 
                               id="quick-task-client-search" 
                               class="modal-input tiny" 
                               style="padding-left:26px; padding-right:20px; width:100%; box-sizing:border-box;" 
                               placeholder="General / Business (no client)" 
                               autocomplete="off"
                               onfocus="OL.renderQuickTaskClientDropdown(this.value)" 
                               oninput="OL.renderQuickTaskClientDropdown(this.value)">
                        
                        <i data-lucide="chevron-down" style="position:absolute; right:6px; width:12px; height:12px; color:var(--muted); pointer-events:none;"></i>
                    </div>
        
                    <!-- Floating Overlay Results -->
                    <div id="quick-task-client-results" 
                         style="display:none; position:absolute; top:100%; left:0; right:0; z-index:99999; max-height:220px; overflow-y:auto; background:var(--panel-dark, #0f172a); border:1px solid var(--line); border-radius:6px; margin-top:4px; box-shadow:0 10px 25px rgba(0,0,0,0.5); padding:4px;">
                    </div>
                </div>
        
                <!-- REQUEST SELECTOR: links the new task to one of the picked project's requests (optional) -->
                <div class="qtf-field" style="flex:0 1 220px; min-width:180px; position:relative; display:flex; align-items:center;">
                    <i data-lucide="layers" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none;"></i>
                    <select id="quick-task-request" class="modal-input tiny" style="padding-left:26px; width:100%;" disabled title="Pick a project to choose one of its requests">
                        <option value="">Request (pick a project first)</option>
                    </select>
                </div>

                <input type="text" id="quick-task-title" class="modal-input tiny qtf-field" style="flex:2 1 260px; min-width:220px; text-align: left;" placeholder="Task title or deliverable description..." required>
        
                
        
                
        
                <div class="qtf-field add-split-btn" style="flex:0 0 auto;">
                    <button type="submit" class="btn tiny primary" style="min-width:96px; height:36px; font-weight: bold; display:flex; align-items:center; justify-content:center; gap:4px;" title="Add — defaults to Task, hover for the Request option">
                        <i data-lucide="plus" style="width:14px;height:14px;"></i> Add
                    </button>
                    <div class="add-split-menu">
                        <button type="submit" class="btn tiny soft" style="justify-content:flex-start; gap:6px; text-align:left;">
                            <i data-lucide="check-square" style="width:12px;height:12px;"></i> Create Task
                        </button>
                        <button type="button" class="btn tiny soft" style="justify-content:flex-start; gap:6px; text-align:left;"
                                onclick="OL.openQuickRequestPicker()" title="Create a Request (scoping line item) for the selected client instead of a Task">
                            <i data-lucide="layers" style="width:12px;height:12px;"></i> Create Request
                        </button>
                    </div>
                </div>
            
                <div style="flex-basis:100%;height:0;"></div>
                <div class="qtf-field" style="flex:1 1 170px; min-width:160px; position:relative; display:flex; align-items:center;">
                    <i data-lucide="user" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none;"></i>
                    <select id="quick-task-assignee" class="modal-input tiny" style="padding-left:26px; width:100%;" onchange="OL.syncQuickDueField('quick-task-assignee', 'quick-task-duedate', '', 'quick-task-status')">
                        ${OL.buildQuickTaskAssigneeOptions('')}
                    </select>
                </div>
        
                <input type="date" id="quick-task-duedate" class="modal-input tiny qtf-field" style="flex:1 1 150px; min-width:150px;" title="Due Date">

                <div class="qtf-field" style="flex:1 1 170px; min-width:160px; position:relative; display:flex; align-items:center;">
                    <i data-lucide="list-checks" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none;"></i>
                    <select id="quick-task-status" class="modal-input tiny" style="padding-left:26px; width:100%;">
                        ${masterStatuses.map(s => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')}
                    </select>
                </div>
            </form>
        </div>

        <div class="card" style="padding: 20px;">
            <!-- ADVANCED FILTER TOOLBAR -->
            <div style="display: flex; flex-wrap: wrap; gap: 12px; align-items: center; justify-content: space-between; margin-bottom: 15px; padding-bottom: 15px; border-bottom: 1px solid var(--line);">
                
                <div style="display: flex; gap: 8px; flex: 2 1 320px; min-width: 260px; align-items:center;">
                    <i data-lucide="search" style="width:16px;height:16px;color:var(--muted);"></i>
                    <input type="text" id="task-manager-search-input"
                           class="modal-input tiny" style="flex:1; width:100%;"
                           placeholder="Search deliverables or tasks..." 
                           value="${esc(OL.globalTaskFilterState.query)}"
                           oninput="const v=this.value; OL.reRenderPreservingFocus(() => OL.setGlobalTaskFilter('query', v));">
                </div>

                <div style="display: flex; gap: 6px; align-items: center;">
                    <i data-lucide="list-checks" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Status:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setGlobalTaskFilter('status', this.value)">
                        <option value="Open" ${OL.globalTaskFilterState.status === 'Open' ? 'selected' : ''}>Open Items</option>
                        <option value="Closed" ${OL.globalTaskFilterState.status === 'Closed' ? 'selected' : ''}>Closed Items</option>
                        <option value="All" ${OL.globalTaskFilterState.status === 'All' ? 'selected' : ''}>All Statuses</option>
                        <optgroup label="Specific Pipeline Status">
                            ${masterStatuses.map(s => `<option value="${esc(s.name)}" ${OL.globalTaskFilterState.status === s.name ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
                        </optgroup>
                    </select>
                </div>

               <div style="display: flex; gap: 6px; align-items: center;">
                    <i data-lucide="user-check" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Assignee:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setGlobalTaskFilter('assignee', this.value)">
                        ${OL.buildTaskFilterAssigneeOptions(masterTasks, OL.globalTaskFilterState.assignee)}
                    </select>
                </div>
                
                <div style="display: flex; gap: 6px; align-items: center;">
                    <i data-lucide="calendar" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Due:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setGlobalTaskFilter('dateRange', this.value)">
                        <option value="All" ${OL.globalTaskFilterState.dateRange === 'All' ? 'selected' : ''}>All Dates</option>
                        <option value="Overdue" ${OL.globalTaskFilterState.dateRange === 'Overdue' ? 'selected' : ''}>Overdue</option>
                        <option value="Today" ${OL.globalTaskFilterState.dateRange === 'Today' ? 'selected' : ''}>Today</option>
                        <option value="OverdueToday" ${OL.globalTaskFilterState.dateRange === 'OverdueToday' ? 'selected' : ''}>Overdue + Today</option>
                        <option value="Week" ${OL.globalTaskFilterState.dateRange === 'Week' ? 'selected' : ''}>This Week</option>
                        <option value="NextTwoWeeks" ${OL.globalTaskFilterState.dateRange === 'NextTwoWeeks' ? 'selected' : ''}>Next Two Weeks</option>
                        <option value="Month" ${OL.globalTaskFilterState.dateRange === 'Month' ? 'selected' : ''}>This Month</option>
                    </select>
                </div>

                <div style="display: flex; gap: 8px; align-items: center;">
                    <i data-lucide="layers" style="width:14px;height:14px;color:var(--muted);"></i>
                    <span class="tiny muted bold uppercase">Group:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setGlobalTaskFilter('groupBy', this.value)">
                        <option value="client" ${OL.globalTaskFilterState.groupBy === 'client' ? 'selected' : ''}>Client Workspace</option>
                        <option value="request" ${OL.globalTaskFilterState.groupBy === 'request' ? 'selected' : ''}>Request</option>
                        <option value="status" ${OL.globalTaskFilterState.groupBy === 'status' ? 'selected' : ''}>Status</option>
                        <option value="assignee" ${OL.globalTaskFilterState.groupBy === 'assignee' ? 'selected' : ''}>Assignee</option>
                        <option value="date" ${OL.globalTaskFilterState.groupBy === 'date' ? 'selected' : ''}>Due Date</option>
                        <option value="type" ${OL.globalTaskFilterState.groupBy === 'type' ? 'selected' : ''}>Task Type</option>
                        <option value="resource" ${OL.globalTaskFilterState.groupBy === 'resource' ? 'selected' : ''}>Related Resource</option>
                    </select>

                    <span class="tiny muted bold uppercase">Sub-Group:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setGlobalTaskFilter('subGroupBy', this.value)">
                        <option value="none" ${OL.globalTaskFilterState.subGroupBy === 'none' ? 'selected' : ''}>None</option>
                        ${[['client', 'Client Workspace'], ['request', 'Request'], ['status', 'Status'], ['assignee', 'Assignee'], ['date', 'Due Date'], ['type', 'Task Type'], ['resource', 'Related Resource']].map(([v, l]) => `<option value="${v}" ${OL.globalTaskFilterState.subGroupBy === v ? 'selected' : ''}>${l}</option>`).join('')}
                    </select>

                    <span class="tiny muted bold uppercase">Layout:</span>
                    <select class="modal-input tiny" style="width: auto;" onchange="OL.setGlobalTaskFilter('layout', this.value)">
                        <option value="list" ${OL.globalTaskFilterState.layout === 'list' ? 'selected' : ''}>Grouped list</option>
                        <option value="tree" ${OL.globalTaskFilterState.layout === 'tree' ? 'selected' : ''}>Folder tree + results</option>
                        <option value="outline" ${OL.globalTaskFilterState.layout === 'outline' ? 'selected' : ''}>Outline (expand in place)</option>
                    </select>
                </div>
            </div>

            <!-- TASK LIST CONTAINER -->
            <div id="global-task-table">
                ${OL.renderFilteredTaskGroups(masterTasks)}
            </div>
        </div>
    `;

    requestAnimationFrame(() => {
        if (window.lucide) lucide.createIcons();
    });

    // Pre-build the quick-task project dropdown's option list right now,
    // rather than waiting for the first focus event to build it — it stays
    // hidden (renderQuickTaskClientDropdown doesn't touch display until
    // told to) until the user actually focuses the field, but this removes
    // any dependency on that focus handler's timing relative to when
    // client data is available, which was leaving it looking empty until
    // a keystroke (oninput) re-ran the same render after data caught up.
    if (typeof OL.renderQuickTaskClientDropdown === 'function') {
        OL.renderQuickTaskClientDropdown('');
        const preBuilt = document.getElementById('quick-task-client-results');
        if (preBuilt) preBuilt.style.display = 'none';
    }
};

// Renders and filters the client search dropdown overlay
OL.renderQuickTaskClientDropdown = function(query) {
    const resultsContainer = document.getElementById('quick-task-client-results');
    if (!resultsContainer) return;

    const cleanQuery = (query || '').toLowerCase().trim();
    // Scoped (not raw state.clients) so a Partner only sees their own
    // clients here too, matching what the rest of this page shows them.
    const clients = getBusinessScopedClients().filter(c => c.meta?.name);

    const matches = cleanQuery
        ? clients.filter(c => (c.meta?.name || '').toLowerCase().includes(cleanQuery))
        : clients;

    let html = `
        <div class="tiny" 
             style="padding:6px 10px; border-radius:4px; cursor:pointer; font-weight:600; color:var(--accent); display:flex; align-items:center; gap:6px;"
             onmouseover="this.style.background='rgba(56,189,248,0.12)'"
             onmouseout="this.style.background='transparent'"
             onmousedown="OL.selectQuickTaskClient('', 'General / Business (no client)')">
            <i data-lucide="briefcase" style="width:12px;height:12px;"></i> General / Business (no client)
        </div>
    `;

    if (matches.length) {
        html += matches.map(c => `
            <div class="tiny" 
                 style="padding:6px 10px; border-radius:4px; cursor:pointer; display:flex; align-items:center; gap:6px;"
                 onmouseover="this.style.background='rgba(56,189,248,0.12)'"
                 onmouseout="this.style.background='transparent'"
                 onmousedown="OL.selectQuickTaskClient('${c.id}', '${esc(c.meta?.name || c.id).replace(/'/g, "\\'")}')">
                <i data-lucide="folder" style="width:12px;height:12px;color:#38bdf8;"></i> ${esc(c.meta?.name || c.id)}
            </div>
        `).join('');
    } else if (cleanQuery) {
        html += `<div class="tiny muted" style="padding:6px 10px;">No matching projects</div>`;
    }

    resultsContainer.innerHTML = html;
    resultsContainer.style.display = 'block';
    if (window.lucide) lucide.createIcons();
};

// Selects a project and triggers the assignee dropdown update
OL.selectQuickTaskClient = function(clientId, clientName) {
    const hiddenInput = document.getElementById('quick-task-client');
    const searchInput = document.getElementById('quick-task-client-search');
    const resultsContainer = document.getElementById('quick-task-client-results');

    if (hiddenInput) hiddenInput.value = clientId;
    if (searchInput) searchInput.value = clientId ? clientName : '';
    if (resultsContainer) resultsContainer.style.display = 'none';

    // 🚀 Trigger team update callback
    if (typeof OL.updateQuickTaskTeamDropdown === 'function') {
        OL.updateQuickTaskTeamDropdown(clientId);
    }
    OL.updateQuickTaskRequestDropdown(clientId);
};

// "+ New request..." in a quick task bar: the dropdown turns into a name box; Enter or Create adds the request to the project
// (a Build request in Do Now, round 1, the same shape the Requests page makes) and selects it for the task being added.
OL.quickRequestChange = function(select, getClientId) {
    if (select.value !== '__new__') return;
    const clientId = getClientId();
    const client = clientId ? state.clients?.[clientId] : null;
    if (!client) { select.value = ''; throw new Error('Pick a project before creating a request.'); }
    const wrap = select.parentElement;
    select.style.display = 'none';
    const box = document.createElement('div');
    box.style.cssText = 'display:flex;gap:4px;width:100%;align-items:center;';
    box.innerHTML = '<input type="text" class="modal-input tiny" style="flex:1;min-width:0;padding-left:26px;" placeholder="New request name..."><button type="button" class="btn tiny primary">Create</button><button type="button" class="btn tiny soft" title="Cancel">x</button>';
    wrap.appendChild(box);
    const input = box.querySelector('input'), [create, cancel] = box.querySelectorAll('button');
    const close = (selectId) => {
        box.remove(); select.style.display = '';
        OL.refreshQuickRequestSelect(select, client, selectId);
    };
    const save = async () => {
        const name = input.value.trim();
        if (!name) { input.focus(); return; }
        create.disabled = true;
        const sheets = client.projectData.scopingSheets || (client.projectData.scopingSheets = [{ id: 'initial', lineItems: [] }]);
        if (!sheets[0].lineItems) sheets[0].lineItems = [];
        const item = {
            id: 'li-' + Date.now(), resourceId: 'reqline-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            name, requestType: 'build', status: 'Do Now', responsibleParty: 'Sphynx', round: 1,
            teamMode: 'everyone', teamIds: [], data: {}, manualHours: 0, dependencies: [],
        };
        sheets[0].lineItems.push(item);
        try { await OL.persist(); }
        catch (e) { sheets[0].lineItems.pop(); create.disabled = false; alert('The request could not be saved: ' + (e.message || e)); throw e; }
        close(item.id);
    };
    create.onclick = save;
    cancel.onclick = () => close('');
    input.onkeydown = (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } else if (ev.key === 'Escape') close(''); };
    input.focus();
};
OL.refreshQuickRequestSelect = function(select, client, selectedId) {
    const reqs = OL.listProjectRequests(client).filter(r => !['Done', "Don't Do"].includes(String(r.status || '')))
        .map(r => ({ id: r.id, title: OL.requestItemTitle(client, r), status: r.status || '' })).sort((a, b) => a.title.localeCompare(b.title));
    select.innerHTML = `<option value="">Request (optional)</option>`
        + reqs.map(r => `<option value="${esc(String(r.id))}">${esc(r.title)}${r.status ? ` · ${esc(r.status)}` : ''}</option>`).join('')
        + '<option value="__new__">+ New request...</option>';
    select.value = selectedId || '';
};

// The request choices for the picked project: every request still in play (not Done / Don't Do), in name order. The
// General / Business project has no scoping sheet, so there the selector stays off.
OL.updateQuickTaskRequestDropdown = function(clientId) {
    const select = document.getElementById('quick-task-request');
    if (!select) return;
    const client = clientId ? state.clients?.[clientId] : null;
    const requests = client
        ? OL.listProjectRequests(client).filter(r => !['Done', "Don't Do"].includes(String(r.status || '')))
            .map(r => ({ id: r.id, title: OL.requestItemTitle(client, r), status: r.status || '' }))
            .sort((a, b) => a.title.localeCompare(b.title))
        : [];
    select.innerHTML = `<option value="">${requests.length ? 'Request (optional)' : (client ? 'No open requests' : 'Request (pick a project first)')}</option>`
        + requests.map(r => `<option value="${esc(String(r.id))}">${esc(r.title)}${r.status ? ` · ${esc(r.status)}` : ''}</option>`).join('')
        + (client ? '<option value="__new__">+ New request...</option>' : '');
    select.disabled = !client;
    select.onchange = () => OL.quickRequestChange(select, () => document.getElementById('quick-task-client')?.value);
    select.title = client ? 'Link this task to a request (optional)' : 'Pick a project to choose one of its requests';
};

// Dismiss floating dropdown when clicking outside
document.addEventListener('click', function(e) {
    const resultsContainer = document.getElementById('quick-task-client-results');
    const searchInput = document.getElementById('quick-task-client-search');
    if (resultsContainer && searchInput && !resultsContainer.contains(e.target) && !searchInput.contains(e.target)) {
        resultsContainer.style.display = 'none';
    }
});

OL.setGlobalTaskFilter = function(key, val) {
    OL.globalTaskFilterState[key] = val;
    if (TASK_VIEW_FIELDS.includes(key)) {
        try { localStorage.setItem(TASK_VIEW_KEY, JSON.stringify(Object.fromEntries(TASK_VIEW_FIELDS.map((k) => [k, OL.globalTaskFilterState[k]])))); } catch (e) { /* not remembered, still applies now */ }
    }
    OL.renderBusinessTaskManager();
};

// ---- Folder tree and Outline layouts for the Task Manager ------------------------------------------------------------------
// The same tree and outline code drives the Task Manager and a client project's Tasks page; this says which one is on screen.
OL._taskCtx = 'global';
const ctxF = () => OL._taskCtx === 'client' ? OL.clientTaskFilterState : OL.globalTaskFilterState;
const ctxRe = () => OL._taskCtx === 'client' ? OL.renderClientTaskManager() : OL.renderBusinessTaskManager();
OL.taskTreeSelect = function(gE, sE) { const f = ctxF(); f.treeG = decodeURIComponent(gE); f.treeS = decodeURIComponent(sE || ''); ctxRe(); };
OL.taskOutlineToggle = function(kE) { const o = ctxF().outlineOpen, k = decodeURIComponent(kE); o[k] = !o[k]; ctxRe(); };
OL.taskOutlineRow = function(kE, n, subsStr) {
    const f = ctxF(); n = Number(n); const k = decodeURIComponent(kE), subs = String(subsStr || '').split('§§').filter(Boolean);
    f.outlineOpen[k] = n >= 2; f.outlineLvl[k] = n;
    if (n >= 3) subs.forEach((x) => { f.outlineOpen[x] = true; });
    ctxRe();
};
OL.taskOutlineAll = function(n) {
    const f = ctxF(), K = OL._taskOutlineKeys || { groups: [], subs: [] }; n = Number(n);
    K.groups.forEach((k) => { f.outlineOpen[k] = n >= 2; f.outlineLvl[k] = n; }); K.subs.forEach((k) => { f.outlineOpen[k] = n >= 3; });
    ctxRe();
};
OL.taskDotsPaint = function(box, n) {
    n = Number(n); [...box.children].forEach((w, i) => { const d = w.firstElementChild; d.style.background = i < n ? 'var(--text-muted)' : 'transparent'; d.style.opacity = i < n ? '.7' : '.45'; });
};
OL.renderTaskTreeOutline = function(plan, layout, todayStr, ctx) {
    OL._taskCtx = ctx || 'global';
    const f = ctxF(), enc = encodeURIComponent;
    if (!plan.length) return '<div class="muted tiny" style="padding:20px;">No tasks match.</div>';
    const icn = (n, sz = 14) => `<i data-lucide="${n}" style="width:${sz}px;height:${sz}px;flex-shrink:0;"></i>`;
    const rowsOf = (tasks) => ctx === 'client' ? OL.sortTasksWithSubtasksNested(tasks).map((t) => OL.renderTaskRowHTML(t, todayStr)).join('') : OL.sortTasksMentionsFirst(OL.sortTasksWithSubtasksNested(tasks)).map((t) => OL.renderTaskRowWithMentions(t, todayStr)).join('');
    const total = plan.reduce((n, g) => n + g.tasks.length, 0);
    if (layout === 'tree') {
        const g = plan.find((x) => x.key === f.treeG), s = g ? g.subs.find((q) => q.title === f.treeS) : null;
        const row = (label, n, depth, on, click, lead) => `<div onclick="${click}" class="is-clickable" style="display:flex;align-items:center;gap:6px;padding:6px 8px 6px ${8 + depth * 16}px;border-radius:8px;font-size:12px;${on ? 'background:rgba(var(--accent-rgb),0.12);color:var(--accent);font-weight:600;' : ''}">${lead}<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(label)}</span><span class="tiny muted" style="font-weight:400;">${n}</span></div>`;
        const rows = [row('All tasks', total, 0, !g, "OL.taskTreeSelect('','')", icn('layers', 13))];
        plan.forEach((x) => {
            rows.push(row(x.title, x.tasks.length, 0, g === x && !s, `OL.taskTreeSelect('${enc(x.key)}','')`, icn('folder', 13)));
            if (g === x) x.subs.forEach((q) => rows.push(row(q.title, q.tasks.length, 1, s === q, `OL.taskTreeSelect('${enc(x.key)}','${enc(q.title)}')`, icn('folder', 13))));
        });
        const tasks = s ? s.tasks : (g ? g.tasks : plan.flatMap((x) => x.tasks));
        const crumb = ['All tasks', g && g.title, s && s.title].filter(Boolean);
        return `<div style="display:flex;gap:16px;align-items:flex-start;margin-bottom:24px;">
            <div style="width:270px;flex-shrink:0;position:sticky;top:90px;max-height:calc(100vh - 120px);overflow:auto;border:1px solid var(--line);border-radius:14px;padding:8px;display:flex;flex-direction:column;gap:2px;background:var(--panel-soft);">${rows.join('')}</div>
            <div style="flex:1;min-width:0;"><div style="display:flex;align-items:center;gap:10px;margin-bottom:12px;">${OL.renderGroupSelectCheckbox(tasks)}<span class="tiny muted">${crumb.map((c, i) => i === crumb.length - 1 ? `<b style="color:var(--text);">${esc(c)}</b>` : esc(c)).join(' / ')} &middot; ${tasks.length} task${tasks.length === 1 ? '' : 's'}</span></div>
            ${(g && !s && g.subs.length)
                ? g.subs.map((q) => `<div style="margin-bottom:16px;"><div class="tiny muted uppercase bold" style="margin-bottom:6px;display:flex;align-items:center;gap:6px;">${OL.renderGroupSelectCheckbox(q.tasks)}${icn('corner-down-right', 12)} ${esc(q.title)} (${q.tasks.length})</div><div style="display:grid;gap:8px;">${rowsOf(q.tasks)}</div></div>`).join('')
                : `<div style="display:grid;gap:8px;">${rowsOf(tasks)}</div>`}
            ${OL.taskGroupTotalHtml(tasks)}</div></div>`;
    }
    const open = f.outlineOpen, K = { groups: plan.map((x) => 'g|' + x.key), subs: plan.flatMap((x) => x.subs.map((q) => `s|${x.key}|${q.title}`)) };
    OL._taskOutlineKeys = K;
    const anyOpen = K.groups.some((k) => open[k]), allG = K.groups.length && K.groups.every((k) => open[k]);
    const level = !anyOpen ? 1 : (allG ? (K.subs.every((k) => open[k]) ? 3 : (K.subs.some((k) => open[k]) ? 0 : 2)) : 0);
    const dots = (max, val, call, label) => `<span data-val="${val}" onclick="event.stopPropagation()" onmouseleave="OL.taskDotsPaint(this, this.dataset.val)" role="group" aria-label="${esc(label)}" style="display:inline-flex;align-items:center;">${Array.from({ length: max }, (_, i) => `<span role="button" tabindex="0" aria-label="${esc(label)} ${i + 1}" onmouseenter="OL.taskDotsPaint(this.parentNode, ${i + 1})" onclick="${call(i + 1)}" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();${call(i + 1)}}" style="width:16px;height:22px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;"><span style="width:7px;height:7px;border-radius:50%;pointer-events:none;border:1px solid var(--text-muted);background:${i < val ? 'var(--text-muted)' : 'transparent'};opacity:${i < val ? .7 : .45};"></span></span>`).join('')}</span>`;
    const orow = (key, label, n, depth, lead, slider) => `<div onclick="OL.taskOutlineToggle('${enc(key)}')" class="is-clickable" style="display:flex;align-items:center;gap:8px;padding:9px 12px 9px ${12 + depth * 24}px;border-bottom:1px solid var(--line);font-size:12px;">${icn(open[key] ? 'chevron-down' : 'chevron-right', 12)}${lead}<span style="flex:1;min-width:0;">${esc(label)}</span>${slider}<span class="tiny muted" style="min-width:28px;text-align:right;">${n}</span></div>`;
    const body = plan.map((x) => {
        const gk = 'g|' + x.key, subKeys = x.subs.map((q) => `s|${x.key}|${q.title}`);
        let out = orow(gk, x.title, x.tasks.length, 0, icn('folder', 14), dots(3, !open[gk] ? 1 : Math.max(2, f.outlineLvl[gk] || 2), (n) => `OL.taskOutlineRow('${enc(gk)}', ${n}, '${esc(subKeys.join('§§')).replace(/'/g, '&#39;')}')`, `Expand ${x.title}`));
        if (open[gk]) {
            if (!x.subs.length) out += `<div style="padding:8px 12px 12px 36px;display:grid;gap:8px;">${rowsOf(x.tasks)}</div>`;
            else x.subs.forEach((q) => {
                const qk = `s|${x.key}|${q.title}`;
                out += orow(qk, q.title, q.tasks.length, 1, icn('folder', 13), dots(2, open[qk] ? 2 : 1, (n) => `OL.taskOutlineRow('${enc(qk)}', ${n}, '')`, `Expand ${q.title}`));
                if (open[qk]) out += `<div style="padding:8px 12px 12px 60px;display:grid;gap:8px;">${rowsOf(q.tasks)}</div>`;
            });
        }
        return out;
    }).join('');
    return `<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;"><span class="tiny muted">Expand all</span>${dots(3, level, (n) => `OL.taskOutlineAll(${n})`, 'Expand every level')}<span class="tiny muted">${['Mixed', 'All closed', 'Groups open', 'Groups and sub-groups open'][level]}</span></div>
        <div style="border:1px solid var(--line);border-radius:14px;overflow:hidden;margin-bottom:24px;background:var(--panel-soft);">${body}</div>`;
};

OL.renderFilteredTaskGroups = function(allTasks) {
    const { query, status, assignee, dateRange, groupBy, subGroupBy, layout } = OL.globalTaskFilterState;

    const now = new Date();
    const todayStr = OL.localDateStr(now);
    
    const startOfWeek = new Date(now);
    startOfWeek.setDate(now.getDate() - now.getDay());
    const endOfWeek = new Date(startOfWeek);
    endOfWeek.setDate(startOfWeek.getDate() + 6);

    const nextTwoWeeks = new Date(now);
    nextTwoWeeks.setDate(now.getDate() + 14);

    const masterStatuses = OL.getSystemStatuses();
    const closedStatusNames = masterStatuses.filter(s => s.isClosed).map(s => s.name);

    let filtered = allTasks.filter(t => {
        const titleMatch = (t.title || t.name || '').toLowerCase().includes(query.toLowerCase());
        const clientMatch = (t.clientName || '').toLowerCase().includes(query.toLowerCase());
        const resourceMatch = (t.resourceName || '').toLowerCase().includes(query.toLowerCase());
        
        let statusMatch = true;
        if (status === 'Open') statusMatch = !closedStatusNames.includes(t.status) && t.status !== 'Done';
        else if (status === 'Closed') statusMatch = closedStatusNames.includes(t.status) || t.status === 'Done';
        else if (status !== 'All') statusMatch = (t.status || 'Pending Sphynx Action') === status;

        let assigneeMatch = true;
        const cls = t.taskClass ? { key: t.taskClass, partnerId: t.taskPartnerId } : OL.classifyTask(t);
        // A task shared by several people matches a category or person filter if ANY of them fits.
        const people = t.assignees && t.assignees.length > 1 ? t.assignees : null;
        const classes = people ? people.map(a => OL.classifyTask({ assignee: a, clientId: t.clientId }, state.clients?.[t.clientId])) : [cls];
        if (assignee === 'Sphynx') assigneeMatch = classes.some(k => k.key === 'sphynx');
        else if (assignee === 'Client') assigneeMatch = classes.some(k => k.key === 'client');
        else if (assignee === '3rdParty') assigneeMatch = classes.some(k => k.key === 'thirdparty');
        else if (String(assignee).startsWith('partner:')) assigneeMatch = classes.some(k => k.key === 'partner' && String(k.partnerId) === String(assignee).slice(8));
        else if (assignee !== 'All') assigneeMatch = (people || [t.assignee]).includes(assignee);

        let dateMatch = true;
        if (dateRange !== 'All') {
            if (!t.dueDate) {
                dateMatch = false;
            } else {
                const taskDateStr = OL.localDayKey(t.dueDate);
                const startOfWeekStr = OL.localDateStr(startOfWeek);
                const endOfWeekStr = OL.localDateStr(endOfWeek);
                const nextTwoWeeksStr = OL.localDateStr(nextTwoWeeks);

                if (dateRange === 'Overdue') {
                    dateMatch = taskDateStr < todayStr && !closedStatusNames.includes(t.status);
                } else if (dateRange === 'Today') {
                    dateMatch = taskDateStr === todayStr;
                } else if (dateRange === 'OverdueToday') {
                    dateMatch = (taskDateStr < todayStr && !closedStatusNames.includes(t.status)) || taskDateStr === todayStr;
                } else if (dateRange === 'Week') {
                    dateMatch = taskDateStr >= startOfWeekStr && taskDateStr <= endOfWeekStr;
                } else if (dateRange === 'NextTwoWeeks') {
                    dateMatch = taskDateStr >= todayStr && taskDateStr <= nextTwoWeeksStr;
                } else if (dateRange === 'Month') {
                    dateMatch = taskDateStr.slice(0, 7) === todayStr.slice(0, 7);
                }
            }
        }

        return (titleMatch || clientMatch || resourceMatch) && statusMatch && assigneeMatch && dateMatch;
    });

    if (filtered.length === 0) {
        return `<div class="p-20 muted text-center">No matching tasks found across projects.</div>`;
    }

    const DATE_BUCKETS = ['Overdue', 'Today', 'This Week', 'Later', 'No Due Date'];
    const taskDateBucket = (task) => {
        if (!task.dueDate) return 'No Due Date';
        const dueStr = OL.localDayKey(task.dueDate);
        if (dueStr === todayStr) return 'Today';
        if (dueStr < todayStr) return 'Overdue';
        const weekOut = new Date(); weekOut.setDate(weekOut.getDate() + 7);
        return dueStr <= OL.localDateStr(weekOut) ? 'This Week' : 'Later';
    };

    // What a task is filed under for a given grouping: the same rule for Group and for Sub-Group
    const keyFor = (task, mode) => {
        if (mode === 'client') return task.clientName || 'Other';
        if (mode === 'status') return task.status || 'Pending Sphynx Action';
        if (mode === 'assignee') return task.assignee || 'Sphynx Task';
        if (mode === 'date') return taskDateBucket(task);
        if (mode === 'type') return task.taskType || 'Sphynx Task';
        if (mode === 'resource') return task.resourceName || 'No Resource';
        if (mode === 'request') {
            const client = state.clients?.[task.clientId];
            const resourceLookup = (id) => (client?.projectData?.localResources || []).find(r => r.id === id) || (state.master?.resources || []).find(r => r.id === id) || null;
            const req = client ? findRequestForTask(client, task, resourceLookup) : null;
            return req ? req.title : 'No Request';
        }
        return 'General';
    };
    const subMode = (subGroupBy === groupBy) ? 'none' : subGroupBy;   // the same thing twice adds nothing

    const groups = {};
    const groupRequestInfo = {}; // groupKey -> resolved request metadata, only set when groupBy === 'request'
    if (groupBy === 'date') DATE_BUCKETS.forEach(b => { groups[b] = []; }); // fixed order, even if a bucket ends up empty
    filtered.forEach(task => {
        let groupKey = 'Other';
        if (groupBy === 'client') groupKey = task.clientName;
        else if (groupBy === 'status') groupKey = task.status || 'Pending Sphynx Action';
        else if (groupBy === 'assignee') groupKey = task.assignee || 'Sphynx Task';
        else if (groupBy === 'date') groupKey = taskDateBucket(task);
        else if (groupBy === 'type') groupKey = task.taskType || 'Sphynx Task';
        else if (groupBy === 'resource') groupKey = task.resourceName || 'No Resource';
        else if (groupBy === 'request') {
            const client = state.clients?.[task.clientId];
            const resourceLookup = (id) => (client?.projectData?.localResources || []).find(r => r.id === id) || (state.master?.resources || []).find(r => r.id === id) || null;
            const req = client ? findRequestForTask(client, task, resourceLookup) : null;
            if (req) {
                // Keyed by client + item id (not just the request title) so
                // two different clients' requests never collide into one
                // card, and so the card header can link straight to it.
                groupKey = `req:${task.clientId}:${req.itemId}`;
                groupRequestInfo[groupKey] = req;
            } else {
                groupKey = 'No Request';
            }
        }

        if (groupBy === 'assignee' && task.assignees && task.assignees.length > 1) {
            task.assignees.forEach(a => { (groups[a] = groups[a] || []).push(task); });   // shown under each person on it
            return;
        }
        if (!groups[groupKey]) groups[groupKey] = [];
        groups[groupKey].push(task);
    });

    if (layout === 'tree' || layout === 'outline') {
        const plan = Object.entries(groups).filter(([, tasks]) => tasks.length > 0).map(([key, tasks]) => {
            const reqInfo = groupBy === 'request' ? groupRequestInfo[key] : null;
            const m = new Map();
            if (subMode !== 'none') tasks.forEach((t) => { const k = keyFor(t, subMode) || 'General'; (m.get(k) || m.set(k, []).get(k)).push(t); });
            return { key, title: reqInfo ? reqInfo.title : key, tasks, subs: [...m.entries()].map(([title, ts]) => ({ title, tasks: ts })) };
        });
        return OL.renderTaskTreeOutline(plan, layout, todayStr);
    }

    return Object.entries(groups).filter(([, tasks]) => tasks.length > 0).map(([groupTitleKey, tasks]) => {
        const groupHours = tasks.reduce((sum, t) => sum + (t.loggedHours || 0), 0);
        const sampleClientId = tasks[0]?.clientId;
        const metrics = groupBy === 'client' ? OL.getClientReconciliationMetrics(sampleClientId) : null;
        const reqInfo = groupBy === 'request' ? groupRequestInfo[groupTitleKey] : null;
        // For every other groupBy, the key IS the display title; for
        // "request" it's the req:clientId:itemId key above, so the actual
        // title comes from the resolved request (or "No Request").
        const groupTitle = reqInfo ? reqInfo.title : groupTitleKey;

        const subGroups = {};
        if (subMode !== 'none') {
            tasks.forEach(task => {
                const subKey = keyFor(task, subMode) || 'General';

                if (!subGroups[subKey]) subGroups[subKey] = [];
                subGroups[subKey].push(task);
            });
        }

        const groupFooter = OL.taskGroupTotalHtml(tasks);

        return `
        <div style="margin-bottom: 20px; padding: 16px; background: ${reqInfo ? 'rgba(100,198,162,0.05)' : 'rgba(255,255,255,0.02)'}; border: 1px solid ${reqInfo ? 'rgba(100,198,162,0.3)' : 'var(--line)'}; border-radius: 10px;">
            <div style="font-weight: 800; font-size: 13px; letter-spacing: 0.05em; text-transform: uppercase; color: ${reqInfo ? '#64c6a2' : 'var(--accent)'}; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between;">
                <div style="display:flex; align-items:center; gap:8px; ${reqInfo ? 'cursor:pointer;' : ''}" ${reqInfo ? `onclick="OL.openRequestFromTask('${esc(sampleClientId || '')}', '${esc(reqInfo.itemId)}')" title="Open this request on the scoping sheet"` : ''}>
                    ${OL.renderGroupSelectCheckbox(tasks)}
                    <i data-lucide="${reqInfo ? 'git-pull-request' : (groupBy === 'date' ? 'calendar' : (groupBy === 'status' ? 'flag' : (groupBy === 'assignee' ? 'user' : (groupBy === 'type' ? 'tag' : (groupBy === 'resource' ? 'file-text' : 'folder')))))}" style="width:14px;height:14px;"></i>
                    <span>${esc(groupTitle)}</span>
                    ${reqInfo ? `<span class="pill tiny soft" style="font-size:9px;">${esc(reqInfo.requestType.charAt(0).toUpperCase() + reqInfo.requestType.slice(1))} · Round ${reqInfo.round}</span>` : ''}
                    <span class="pill tiny soft" style="font-size: 10px;">${tasks.length} tasks</span>
                </div>
                
                <div style="display:flex; align-items:center; gap:12px;">
                    ${metrics && metrics.scopedHours > 0 ? `
                        <span class="tiny monospace" style="color:${metrics.remainingHours < 0 ? '#ef4444' : '#38bdf8'}; font-weight:bold;">
                            Paid Scoped: ${metrics.scopedHours.toFixed(2)}h (${metrics.burnRate}% Used)
                        </span>
                    ` : ''}
                    <div class="tiny muted monospace" style="font-weight: normal; display:flex; align-items:center; gap:4px;">
                        <i data-lucide="clock" style="width:12px;height:12px;"></i> Group Time: <strong style="color:var(--accent);">${groupHours.toFixed(2)}h</strong>
                    </div>
                </div>
            </div>
            
            ${subMode === 'none' ? `
                <div style="display: grid; gap: 8px;">
                    ${OL.sortTasksMentionsFirst(OL.sortTasksWithSubtasksNested(tasks)).map(t => OL.renderTaskRowWithMentions(t, todayStr)).join('')}
                </div>
            ` : `
                <div style="display: grid; gap: 16px; padding-left: 12px; border-left: 2px solid rgba(var(--accent-rgb), 0.2);">
                    ${Object.entries(subGroups).map(([subTitle, subTasks]) => `
                        <div>
                            <div class="tiny muted uppercase bold" style="margin-bottom: 6px; display:flex; align-items:center; gap:6px;">
                                ${OL.renderGroupSelectCheckbox(subTasks)}
                                <i data-lucide="corner-down-right" style="width:12px;height:12px;"></i> ${esc(subTitle)} (${subTasks.length})
                            </div>
                            <div style="display: grid; gap: 8px;">
                                ${OL.sortTasksMentionsFirst(OL.sortTasksWithSubtasksNested(subTasks)).map(t => OL.renderTaskRowWithMentions(t, todayStr)).join('')}
                            </div>
                        </div>
                    `).join('')}
                </div>
            `}
            ${groupFooter}
        </div>
        `;
    }).join('');
};

// Render Individual Task Row (ClickUp-Style 2-Line Layout)
// Reorders a flat task array so each sub-task (t.parentTaskId set) sits
// immediately after its parent, for visually nested rendering. Orphaned
// sub-tasks (parent filtered out of this list, e.g. by a status filter)
// just render in place, unindented.
// ================= 🔗 RELATIONAL DUE DATES =================
// A task can be due N days after another task in the same client
// completes, instead of a fixed calendar date:
//   task.dueRelativeTo = { taskId: '<predecessor task id>', offsetDays: 3 }
// While waiting on its predecessor, task.dueDate stays blank. The moment
// the predecessor's status flips to a closed status, its completedAt gets
// stamped and every task relative to it gets its dueDate computed and set.

OL.isClosedStatus = function(statusName) {
    const s = (OL.getSystemStatuses() || []).find(x => x.name === statusName);
    return !!s?.isClosed;
};

// Call right after a task's status is mutated (before persisting). Stamps
// completedAt the moment a task first becomes closed, and cascades the due
// date to anything waiting on it. Safe to call unconditionally — it's a
// no-op unless the status actually just became closed.
OL.handleTaskCompletionCascade = function(client, task, previousStatus) {
    const wasClosed = OL.isClosedStatus(previousStatus);
    const isClosed = OL.isClosedStatus(task.status);
    if (!isClosed || wasClosed) return; // only fires on the transition INTO closed

    task.completedAt = new Date().toISOString();

    // A task created from an error just closed: the error returns to the Dashboard feed and the person is
    // asked whether to complete it too (see ERROR → TASK in features/business/error-log.js).
    if (task.errorId && typeof OL.onErrorTaskClosed === 'function') OL.onErrorTaskClosed(client.id, task);

    // A task set aside for a courtesy carryover: reloading the hours closes that carryover once all its tasks are done.
    if (task.hoursGrantId && typeof OL.loadMaintenanceData === 'function') OL.loadMaintenanceData(client.id).catch((e) => console.error('Could not refresh the hours after closing a set-aside task:', e));

    // Maintenance clients: if that finished a request's steps, ask whether it needs a test (features/testing.js).
    if (typeof OL.onImplementationTaskClosed === 'function') OL.onImplementationTaskClosed(client.id, task);

    const tasks = client.projectData?.clientTasks || [];
    tasks.forEach(other => {
        if (other.dueRelativeTo?.taskId === task.id) {
            const d = new Date(task.completedAt);
            d.setDate(d.getDate() + Number(other.dueRelativeTo.offsetDays || 0));
            other.dueDate = nextAvailableDayKey(other, d.toISOString().slice(0, 10));   // never on a day the assignee is off
            markSystemChange(other, 'dueDate', `Set when "${task.title || task.name || 'a task'}" was completed`);
        }
    });
};

// Sets (or clears, if predecessorTaskId is falsy) a task's relational due
// date. If the predecessor is already closed, resolves the due date
// immediately instead of waiting for a future status change.
OL.setRelativeTaskDueDate = function(clientId, taskId, predecessorTaskId, offsetDays) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);
        if (!task) return;

        if (!predecessorTaskId) {
            task.dueRelativeTo = null;
            return;
        }

        const predecessor = client.projectData.clientTasks.find(t => t.id === predecessorTaskId);

        task.dueRelativeTo = { taskId: predecessorTaskId, offsetDays: Number(offsetDays) || 0, predecessorTitle: predecessor?.title || predecessor?.name || '' };
        task.dueDate = ''; // unresolved until the predecessor completes

        if (predecessor?.completedAt) {
            const d = new Date(predecessor.completedAt);
            d.setDate(d.getDate() + (Number(offsetDays) || 0));
            task.dueDate = d.toISOString().slice(0, 10);
        }
    }, clientId);
    OL.closePopoverDropdown();
    OL.refreshTaskView();
};

// Sets a plain fixed due date, clearing any relational link that was
// previously set on this task (fixed and relative are mutually exclusive).
OL.setFixedTaskDueDate = function(clientId, taskId, newDueDate) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);
        if (!task) return;
        task.dueRelativeTo = null;
        task.dueDate = newDueDate;
    }, clientId);
    OL.closePopoverDropdown();
    OL.refreshTaskView();
};

OL.openDueDateDropdown = function(event, clientId, taskId) {
    const popover = OL.createPopoverContainer(event);
    const client = state.clients?.[clientId];
    const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);
    if (!task) return;

    const otherTasks = (client.projectData?.clientTasks || []).filter(t => t.id !== taskId);

    popover.innerHTML = `
        <div class="tiny bold uppercase muted" style="margin-bottom:6px; padding:2px 4px;">Due Date</div>
        <div style="display:grid; gap:6px; min-width:240px;">
            <div>
                <label class="tiny muted">Fixed date</label>
                <input type="date" class="modal-input tiny" value="${task.dueRelativeTo ? '' : (task.dueDate ? task.dueDate.slice(0,10) : '')}"
                       onchange="OL.setFixedTaskDueDate('${clientId}', '${taskId}', this.value)">
            </div>
            <div style="border-top:1px solid var(--line); padding-top:6px;">
                <label class="tiny muted">— or — due after another task completes</label>
                <select id="due-rel-predecessor" class="modal-input tiny" style="margin-top:4px;">
                    <option value="">Select a task...</option>
                    ${otherTasks.map(t => `<option value="${t.id}" ${task.dueRelativeTo?.taskId === t.id ? 'selected' : ''}>${esc(t.title || t.name)}</option>`).join('')}
                </select>
                <div style="display:flex; align-items:center; gap:6px; margin-top:6px;">
                    <span class="tiny">Due</span>
                    <input type="number" id="due-rel-offset" class="modal-input tiny" style="width:60px;" value="${task.dueRelativeTo?.offsetDays ?? 3}" min="0">
                    <span class="tiny">days after it's completed</span>
                </div>
                <button class="btn tiny primary" style="width:100%; margin-top:8px;"
                        onclick="OL.setRelativeTaskDueDate('${clientId}', '${taskId}', document.getElementById('due-rel-predecessor').value, document.getElementById('due-rel-offset').value)">
                    Set Relative Due Date
                </button>
                ${task.dueRelativeTo ? `<button class="btn tiny soft" style="width:100%; margin-top:4px;" onclick="OL.setRelativeTaskDueDate('${clientId}', '${taskId}', null, 0)">Clear (use fixed date)</button>` : ''}
            </div>
        </div>
    `;
    if (window.lucide) lucide.createIcons();
};

OL.sortTasksWithSubtasksNested = function(tasks) {
    const byId = {};
    tasks.forEach(t => { byId[t.id] = t; });

    const topLevel = tasks.filter(t => !t.parentTaskId || !byId[t.parentTaskId]);
    const childrenOf = {};
    tasks.forEach(t => {
        if (t.parentTaskId && byId[t.parentTaskId]) {
            if (!childrenOf[t.parentTaskId]) childrenOf[t.parentTaskId] = [];
            childrenOf[t.parentTaskId].push(t);
        }
    });

    const ordered = [];
    topLevel.forEach(t => {
        ordered.push(t);
        (childrenOf[t.id] || []).forEach(child => ordered.push(child));
    });
    return ordered;
};

// 🎨 Shared assignee avatar styling — used by both task rows and event
// rows (features/business/calendar.js OL.renderEventRowHTML) so the two
// card types look consistent.
OL.computeAssigneeAvatar = function(assignee) {
    const is3rdParty = (OL.thirdPartyAssignees || []).includes(assignee);
    const isGenericSphynx = assignee === 'Sphynx Task' || assignee === 'Sphynx';
    const isGenericClient = assignee === 'Client Task' || assignee === 'Client';
    const isSphynxTeamMember = (state.master?.sphynxTeam || []).some(m => m.name === assignee);
    const isNamedPerson = !isGenericSphynx && !isGenericClient && !is3rdParty;

    let avatarBg = 'rgba(56, 189, 248, 0.15)';
    let avatarColor = '#38bdf8';
    let avatarContent = '';
    let avatarBorder = '';

    if (is3rdParty) {
        avatarBg = 'rgba(234, 179, 8, 0.15)';
        avatarColor = '#eab308';
        avatarContent = `<i data-lucide="wrench" style="width:12px;height:12px; pointer-events:none;"></i>`;
    } else if (isGenericSphynx) {
        avatarBg = 'rgba(56, 189, 248, 0.15)';
        avatarColor = '#38bdf8';
        avatarContent = `<i data-lucide="zap" style="width:12px;height:12px; pointer-events:none;"></i>`;
    } else if (isGenericClient) {
        avatarBg = 'rgba(236, 72, 153, 0.15)';
        avatarColor = '#ec4899';
        avatarContent = `<i data-lucide="user" style="width:12px;height:12px; pointer-events:none;"></i>`;
    } else if (isNamedPerson && isSphynxTeamMember) {
        // Per-person fill (team card's avatarColor, else the defaults below),
        // always with the Sphynx turquoise ring so it still reads as "Sphynx".
        const card = (state.master?.sphynxTeam || []).find(m => m.name === assignee);
        avatarBg = card?.avatarColor || OL.TEAM_AVATAR_COLORS[String(assignee || '').trim().split(/\s+/)[0].toLowerCase()] || '#2dd4bf';
        avatarBorder = '#2dd4bf';
        avatarColor = '#ffffff';
        const nameParts = (assignee || 'SP').trim().split(' ');
        avatarContent = nameParts.length >= 2
            ? `${nameParts[0][0]}${nameParts[nameParts.length - 1][0]}`.toUpperCase()
            : nameParts[0].substring(0, 2).toUpperCase();
    } else if (isNamedPerson) {
        avatarBg = '#ec4899';
        avatarColor = '#ffffff';
        const nameParts = (assignee || 'CL').trim().split(' ');
        avatarContent = nameParts.length >= 2
            ? `${nameParts[0][0]}${nameParts[nameParts.length - 1][0]}`.toUpperCase()
            : nameParts[0].substring(0, 2).toUpperCase();
    } else if (!assignee) {
        avatarContent = `<i data-lucide="user" style="width:12px;height:12px; pointer-events:none; opacity:0.5;"></i>`;
    }

    return { avatarBg, avatarColor, avatarContent, isNamedPerson, avatarBorder };
};

// Default avatar fills for Sphynx team members (by first name). A team card
// can override with its own avatarColor.
OL.TEAM_AVATAR_COLORS = { chad: '#3b82f6', anthony: '#8b5cf6' };

// Several people on one task: up to three overlapping avatars and a "+N" for the rest. Click opens the picker.
OL.renderMultiAssigneeAvatars = function(t) {
    const people = taskAssignees(t);
    const shown = people.slice(0, 3);
    const dot = (name, i) => {
        const a = OL.computeAssigneeAvatar(name);
        const named = !isGenericAssignee(name) && !(OL.thirdPartyAssignees || []).includes(name);
        return `<div style="width:24px; height:24px; border-radius:50%; background:${a.avatarBg}; color:${a.avatarColor}; ${a.avatarBorder ? `border:2px solid ${a.avatarBorder}; box-sizing:border-box;` : (named ? 'border:none;' : `border:1px solid ${a.avatarColor};`)} box-shadow:0 0 0 2px var(--bg-card, #1e293b); font-size:10px; font-weight:bold; display:flex; align-items:center; justify-content:center; margin-left:${i ? '-8px' : '0'}; position:relative; z-index:${10 - i};">${a.avatarContent}</div>`;
    };
    const more = people.length > shown.length
        ? `<div style="width:24px; height:24px; border-radius:50%; background:rgba(148,163,184,0.25); color:var(--text); font-size:10px; font-weight:bold; display:flex; align-items:center; justify-content:center; margin-left:-8px; box-shadow:0 0 0 2px var(--bg-card, #1e293b); position:relative;">+${people.length - shown.length}</div>` : '';
    return `<div title="Assignees: ${esc(people.join(', '))}" style="display:flex; align-items:center; cursor:pointer;" onclick="OL.openEditTaskAssigneeDropdown(event, '${t.clientId}', '${t.id}')">${shown.map(dot).join('')}${more}</div>`;
};

// The client follow-up task, once marked done, stays out of the way until the next follow-up is due.
OL.renderFollowUpDonePill = function(t) {
    if (!t?.consolidatedFollowUp || !t.nextFollowUpDue || !OL.isClosedStatus(t.status)) return '';
    const when = OL.formatDayKey ? OL.formatDayKey(t.nextFollowUpDue, { month: 'short', day: 'numeric' }) : t.nextFollowUpDue;
    return `<span class="pill tiny soft" title="Marked done — it comes back on ${esc(t.nextFollowUpDue)} if the client still has items open" style="font-size:10px; display:inline-flex; align-items:center; gap:3px; flex-shrink:0; color:#22c55e;"><i data-lucide="check-circle" style="width:10px;height:10px;pointer-events:none;"></i> Followed up · next ${esc(when)}</span>`;
};

OL.renderTaskRowHTML = function(t, todayStr, enableBulkSelect = true) {
    const is3rdParty = (OL.thirdPartyAssignees || []).includes(t.assignee);
    const isGenericSphynx = t.assignee === 'Sphynx Task' || t.assignee === 'Sphynx';
    const isGenericClient = t.assignee === 'Client Task' || t.assignee === 'Client';
    const isSphynxTeamMember = (state.master?.sphynxTeam || []).some(m => m.name === t.assignee);
    const isNamedPerson = !isGenericSphynx && !isGenericClient && !is3rdParty;

    const isTimerRunning = OL.activeTaskTimer.taskId === t.id;

    const masterStatuses = OL.getSystemStatuses();
    const activeStatusObj = masterStatuses.find(s => s.name === t.status) || { color: '#94a3b8', isClosed: false };
    const dotColor = activeStatusObj.color;
    // Client tasks have no due dates of their own (the client follow-up chases them), so no date and never "overdue".
    const dueless = OL.taskIsDueless(t, state.clients?.[t.clientId]);
    const isOverdue = !dueless && !!t.dueDate && OL.localDayKey(t.dueDate) < (todayStr || OL.localDateStr()) && !activeStatusObj.isClosed && t.status !== 'Done';

    const { avatarBg, avatarColor, avatarContent, avatarBorder } = OL.computeAssigneeAvatar(t.assignee);

    // The client tasks this task is waiting on (by request/resource or a Dependency — the Dependencies section
    // on the task itself is the authoritative list; this is the same thing shown inline so it doesn't take an
    // extra click to see). For the one consolidated follow-up task, only ones on a request that's active right
    // now (Do Now, current, approved round), so it doesn't repeat the whole backlog.
    let openItemsHTML = '';
    if (typeof OL.openClientTasksForId === 'function' && !(OL.taskIsClientOwned ? OL.taskIsClientOwned(t, state.clients?.[t.clientId]) : t.isClientTask) && !t.askKind) {
        if (t.consolidatedFollowUp) {
            const all = OL.openClientTasksForId(t.clientId, t.id);
            const active = all.filter((x) => typeof OL.isActiveRequestTask !== 'function' || OL.isActiveRequestTask(state.clients?.[t.clientId], x));
            openItemsHTML = OL.renderOpenClientTasksList(t.clientId, active, { indent: t.parentTaskId ? 48 : 20, label: 'Active-round items waiting on the client' });
        } else {
            openItemsHTML = OL.renderOpenClientTasksList(t.clientId, OL.openClientTasksForId(t.clientId, t.id), { indent: t.parentTaskId ? 48 : 20 });
        }
    }

    // The Blocked pill says THAT something is outstanding; this says WHAT, on the row itself. Anything already listed
    // by the client-tasks block above (same ids) is not repeated.
    let blockedByHTML = '';
    if (typeof OL.renderBlockedByList === 'function' && (t.blockedBy || []).length) {
        let alreadyListed = [];
        if (typeof OL.openClientTasksForId === 'function' && !(OL.taskIsClientOwned ? OL.taskIsClientOwned(t, state.clients?.[t.clientId]) : t.isClientTask) && !t.askKind) {
            try { alreadyListed = OL.openClientTasksForId(t.clientId, t.id).map((x) => x.id); } catch (e) { /* the list is only a de-dupe */ }
        }
        blockedByHTML = OL.renderBlockedByList(t.clientId, t, { indent: t.parentTaskId ? 48 : 20, skipIds: alreadyListed });
    }

    const html = `
    <div class="task-row-card" 
         style="min-width:0; max-width:100%; box-sizing:border-box; display:flex; flex-direction:column; gap:6px; padding:10px 14px; margin-left:${t.parentTaskId ? '28px' : '0'}; background:${isTimerRunning ? 'rgba(56, 189, 248, 0.08)' : 'rgba(255,255,255,0.01)'}; border-bottom:1px solid var(--line); border-radius:4px; cursor:pointer; ${t.parentTaskId ? 'border-left:2px solid var(--accent);' : ''}"
         onclick="OL.handleTaskRowClick(event, '${t.clientId}', '${t.id}')">
        ${t.parentTaskId ? `<div class="tiny muted" style="display:flex; align-items:center; gap:4px;"><i data-lucide="corner-down-right" style="width:11px;height:11px;"></i> Sub-task${t.automationRuleId ? ' · auto-created' : ''}</div>` : ''}
        ${t.replyDraft ? `<div><button class="btn tiny ${t.replyDraft.sentAt ? 'soft' : 'primary'}" onclick="event.stopPropagation(); OL.openReplyDraft('${t.clientId}', '${t.id}')"><i data-lucide="mail" style="width:11px;height:11px;"></i> ${t.replyDraft.sentAt ? 'Reply sent - open again' : 'Open reply draft'}</button></div>` : ''}
        <!-- LINE 1: Status Dot + Expanded Task Title + Workspace Badge -->
        <div style="display:flex; align-items:center; gap:10px; width:100%;">
            <!-- Bulk Select Checkbox — only on views that actually have the
                 bulk-action toolbar (Task Manager / Client Tasks). The
                 Daily Dashboard reuses this same row template for its
                 "Open Action Items" list but has no bulk-action bar, so
                 showing a checkbox there did nothing when checked. -->
            ${enableBulkSelect ? `
                <input type="checkbox" 
                       onclick="event.stopPropagation();"
                       onchange="OL.toggleBulkTaskSelection('${t.id}', '${t.clientId}')"
                       ${OL.bulkTaskSelection[t.id] ? 'checked' : ''}
                       style="width:14px;height:14px;flex-shrink:0;cursor:pointer;">
            ` : ''}
            <!-- Status Dot -->
            <div onclick="event.stopPropagation();" style="display:flex; align-items:center;">
                <span title="Status: ${esc(t.status || 'Pending')}" data-status="${esc(t.status || 'Pending')}"
                      style="--st:${dotColor}; width:10px; height:10px; border-radius:50%; background-color:${dotColor}; display:inline-block; cursor:pointer;"
                      onclick="OL.openEditTaskStatusQuickDropdown(event, '${t.clientId}', '${t.id}')">
                </span>
            </div>

            <!-- Full-Width Task Title -->
            <div class="task-title-cell"
                 id="task-title-display-${t.id}"
                 style="font-weight:600; font-size:13px; color:var(--text); cursor:pointer; flex:1; min-width:0; max-width:100%; overflow:hidden; word-break:break-word; overflow-wrap:break-word; display:flex; align-items:center; gap:6px; line-height:1.3;"
                 title="${esc(t.title || t.name)}"
                 onclick="OL.openTaskInContext('${t.clientId}', '${t.id}')">
                <span style="display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${esc(t.title || t.name)}</span>
                <i data-lucide="pencil" style="width:11px;height:11px; flex-shrink:0; opacity:0.5; cursor:pointer;"
                   onclick="event.stopPropagation(); OL.startInlineTaskTitleEdit('${t.clientId}', '${t.id}')"></i>
                ${(t.comments && t.comments.length) ? `
                    <span class="pill tiny soft" style="cursor:pointer; font-size:10px; display:inline-flex; align-items:center; gap:3px; flex-shrink:0;"
                          onclick="event.stopPropagation(); OL.toggleExpandedTaskComments('${t.id}')"
                          title="${OL.expandedCommentCards[t.id] ? 'Hide comments' : 'Show all comments'}">
                        <i data-lucide="message-square" style="width:10px;height:10px; pointer-events:none;"></i> ${t.comments.length}
                    </span>
                ` : ''}
                ${OL.renderFollowUpDonePill(t)}
                ${typeof OL.renderWaitingDetailsPill === 'function' ? OL.renderWaitingDetailsPill(t) : ''}
            </div>

            <!-- Workspace Tag -->
            <div style="flex-shrink:0;">
                ${OL.renderProjectPill(t.clientId, t.clientName, { extraClass: 'client-link-badge' })}
            </div>
        </div>

        <!-- LINE 2: Linked Resource | Due Date | Time Logging | Assignee Badge -->
        <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px 10px; padding-top:4px; border-top:1px dashed rgba(255,255,255,0.04); min-width:0;">
            
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px 12px; min-width:0;">
                <!-- Linked Resource -->
                <span class="pill tiny soft" style="font-size:10px; color:var(--accent); background:rgba(var(--accent-rgb), 0.06); border:1px solid rgba(var(--accent-rgb), 0.15); display:inline-flex; align-items:center; gap:4px;">
                    <i data-lucide="database" style="width:11px;height:11px; pointer-events:none;"></i>
                    ${esc(typeof OL.taskResourceLabel === 'function' ? OL.taskResourceLabel(t) : (t.resourceName || t.category || 'General Resource'))}
                </span>
                ${typeof OL.renderRequestTagHTML === 'function' ? OL.renderRequestTagHTML(t) : ''}
                ${t.recurrence?.freq ? `<span class="pill tiny soft" title="Repeats: ${esc(OL.describeRecurrence ? OL.describeRecurrence(t.recurrence) : '')}" style="font-size:10px; display:inline-flex; align-items:center; gap:3px;"><i data-lucide="repeat" style="width:10px;height:10px;"></i></span>` : ''}
                ${typeof OL.taskSlotsBadgeHtml === 'function' ? OL.taskSlotsBadgeHtml(t) : ''}
                ${t.needsEstimate ? `<span class="pill tiny" title="A major adjustment was reopened as needing an estimate. Click to clear it once the estimate is agreed." style="font-size:10px; color:#f5b942; border:1px solid #f5b942; cursor:pointer;" onclick="event.stopPropagation(); OL.clearNeedsEstimate('${esc(String(t.clientId))}','${esc(String(t.id))}')">Needs estimate</span>` : ''}
                ${(t.blockedBy || []).length && OL.isBlocked && OL.isBlocked(t.clientId, t) ? `<span class="pill tiny" title="Blocked — a dependency isn't finished yet" style="font-size:10px; color:#f59e0b; border:1px solid #f59e0b; display:inline-flex; align-items:center; gap:3px;"><i data-lucide="lock" style="width:10px;height:10px;"></i> Blocked</span>` : ''}

                ${(t.clickupComments && t.clickupComments.length) ? `
                <span class="pill tiny soft" title="Imported from ClickUp" style="font-size:10px; display:inline-flex; align-items:center; gap:4px;">
                    <i data-lucide="message-square" style="width:11px;height:11px; pointer-events:none;"></i>
                    ${t.clickupComments.length}
                </span>` : ''}

                <!-- Due Date (not for client tasks) -->
                ${dueless ? '' : `<div onclick="event.stopPropagation();" style="position:relative; display:flex; align-items:center;">
                    ${t.dueRelativeTo ? `
                        <span class="pill tiny soft ${isOverdue ? 'due-overdue' : ''}" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px; font-size:10px;" onclick="OL.openDueDateDropdown(event, '${t.clientId}', '${t.id}')" title="Due ${t.dueRelativeTo.offsetDays}d after '${esc(t.dueRelativeTo.predecessorTitle)}' completes">
                            <i data-lucide="link" style="width:10px;height:10px;"></i>
                            ${t.dueDate ? esc(t.dueDate.slice(0,10)) : `+${t.dueRelativeTo.offsetDays}d after predecessor`}
                        </span>
                    ` : `
                        <i data-lucide="calendar" style="position:absolute; left:6px; width:12px; height:12px; color:${isOverdue ? '#ef4444' : 'var(--muted)'}; pointer-events:none; cursor:pointer;" onclick="OL.openDueDateDropdown(event, '${t.clientId}', '${t.id}')"></i>
                        <input type="date" 
                               class="modal-input tiny monospace ${isOverdue ? 'due-overdue' : ''}"
                               title="${isOverdue ? 'Overdue' : 'Due date'}" 
                               value="${t.dueDate ? t.dueDate.slice(0,10) : ''}"
                               style="width:125px; padding-left:22px; border:none; background:transparent; font-size:11px; color:${isOverdue ? '#ef4444' : 'inherit'}; font-weight:${isOverdue ? 'bold' : 'normal'};"
                               onchange="OL.updateGlobalTaskDueDate('${t.clientId}', '${t.id}', this.value)">
                    `}
                </div>`}
            </div>

            <div style="display:flex; align-items:center; gap:10px; flex:none;">
                <!-- Estimate column: fixed width and right-aligned, so it lines up on every row (the footer total uses the same column) -->
                ${(() => {
                    const est = taskEstimatedHours(t);
                    const used = Number(t.loggedHours || t.hoursLogged || 0);
                    const over = used > est + 1e-9;
                    const own = Number.isFinite(parseFloat(t.estimatedHours));
                    return `<div class="tiny monospace" title="${own ? 'Estimated' : 'Default estimate (no estimate set on this task)'}: ${est}h · Used: ${used.toFixed(2)}h" style="width:${OL.EST_COL_W}px; flex:none; margin-right:${OL.EST_GAP}px; text-align:right; font-size:11px; color:${over ? '#ef4444' : 'var(--muted)'}; white-space:nowrap;">
                        ${over ? '<span aria-label="over estimate" title="Over estimate">&#9650;</span> ' : ''}${used.toFixed(2)}h / ${est}h est${own ? '' : '*'}
                    </div>`;
                })()}
                <!-- Controls: tight and right-aligned inside a fixed-width box, so the estimate column stays put -->
                <div style="width:${OL.EST_CTRL_W}px; flex:none; display:flex; align-items:center; justify-content:flex-end; gap:10px;">
                <!-- Time Controls -->
                <div onclick="event.stopPropagation();" style="display:flex; align-items:center; gap:4px;">
                    <button class="btn tiny ${isTimerRunning ? 'danger' : 'primary'}" 
                            id="timer-btn-${t.id}"
                            title="Timer & Logging Options"
                            style="font-weight:bold; width:26px; height:24px; padding:0; display:inline-flex; align-items:center; justify-content:center;" 
                            onclick="OL.openTaskTimerDropdown(event, '${t.clientId}', '${t.id}')">
                        <i data-lucide="${isTimerRunning ? 'square' : 'timer'}" style="width:12px;height:12px; pointer-events:none;"></i>
                    </button>

                    <span id="timer-display-${t.id}" class="tiny monospace bold" style="min-width:38px; text-align:right; color:${isTimerRunning ? '#38bdf8' : 'var(--accent)'}; font-size:11px;">
                        ${isTimerRunning ? OL.formatSecondsDisplay(OL.activeTaskTimer.elapsedSeconds) : `${t.loggedHours.toFixed(2)}h`}
                    </span>
                </div>

                <!-- Billable Toggle -->
                <div onclick="event.stopPropagation();" style="display:flex; align-items:center;">
                    ${(() => {
                        const isBill = OL.isTaskBillable(t, state.clients?.[t.clientId]);
                        const locked = OL.isClientTaskForBilling(t, state.clients?.[t.clientId]);
                        const why = OL.billableReason(t, state.clients?.[t.clientId]);
                        return `<span title="${esc((isBill ? 'Billable' : 'Non-billable') + ' · ' + why + (locked ? '' : ' — click to change'))}"
                          style="cursor:${locked ? 'not-allowed' : 'pointer'}; font-size:10px; font-weight:bold; padding:2px 6px; border-radius:10px; ${!isBill ? 'background:rgba(148,163,184,0.15); color:var(--muted);' : 'background:rgba(34,197,94,0.15); color:#22c55e;'}"
                          ${locked ? '' : `onclick="OL.toggleTaskBillable('${t.clientId}', '${t.id}')"`}>
                        ${!isBill ? '⊘ $' : '$'}
                    </span>`;
                    })()}
                </div>

                <!-- Assignee Avatar -->
                <div onclick="event.stopPropagation();" style="display:flex; justify-content:center; position:relative;">
                    ${taskAssignees(t).length > 1 ? OL.renderMultiAssigneeAvatars(t) : `<div title="Assignee: ${esc(t.assignee)}" 
                         style="width:24px; height:24px; border-radius:50%; background:${avatarBg}; color:${avatarColor}; ${avatarBorder ? `border:2px solid ${avatarBorder}; box-sizing:border-box;` : (isNamedPerson ? 'border:none;' : `border:1px solid ${avatarColor};`)} font-size:10px; font-weight:bold; display:flex; align-items:center; justify-content:center; cursor:pointer;"
                         onclick="OL.openEditTaskAssigneeDropdown(event, '${t.clientId}', '${t.id}')">
                        ${avatarContent}
                    </div>`}
                </div>
                </div>
            </div>
        </div>
    </div>
    `;
    return html + blockedByHTML + openItemsHTML;
};

// ================= 🗂️ BULK TASK EDITOR =================

OL.toggleBulkTaskSelection = function(taskId, clientId) {
    if (OL.bulkTaskSelection[taskId]) {
        delete OL.bulkTaskSelection[taskId];
    } else {
        OL.bulkTaskSelection[taskId] = clientId;
    }
    OL.refreshTaskView();
};

OL.clearBulkTaskSelection = function() {
    OL.bulkTaskSelection = {};
    OL.refreshTaskView();
};

// Select/deselect every task in a group at once. pairsStr is
// "taskId:clientId,taskId:clientId,..." (built by renderGroupSelectCheckbox)
// since a group can span multiple clients (e.g. grouped by status/assignee
// in the master rollup).
OL.toggleBulkSelectGroup = function(pairsStr, checked) {
    pairsStr.split(',').filter(Boolean).forEach(pair => {
        const [taskId, clientId] = pair.split(':');
        if (checked) {
            OL.bulkTaskSelection[taskId] = clientId;
        } else {
            delete OL.bulkTaskSelection[taskId];
        }
    });
    OL.refreshTaskView();
};

// Renders the "select all in this group" checkbox for a group header.
// Checked when every task in the group is currently selected.
OL.renderGroupSelectCheckbox = function(tasks) {
    if (!tasks || tasks.length === 0) return '';
    const pairs = tasks.map(t => `${t.id}:${t.clientId}`).join(',');
    const allSelected = tasks.every(t => OL.bulkTaskSelection[t.id]);
    return `
        <input type="checkbox"
               title="Select all in this group"
               onclick="event.stopPropagation();"
               onchange="OL.toggleBulkSelectGroup('${pairs}', this.checked)"
               ${allSelected ? 'checked' : ''}
               style="width:13px;height:13px;cursor:pointer;">
    `;
};

// Renders the sticky bulk-action bar. Returns '' (renders nothing) when
// nothing is selected, so callers can just drop this above their task list
// unconditionally.
OL.renderBulkTaskToolbar = function() {
    const ids = Object.keys(OL.bulkTaskSelection);
    if (ids.length === 0) return '';

    const masterStatuses = OL.getSystemStatuses();

    const clientIds = [...new Set(Object.values(OL.bulkTaskSelection))];
    const seenNames = new Set();
    const clientTeamOptions = [];
    clientIds.forEach(cid => {
        (OL.getClientTeamOptions ? OL.getClientTeamOptions(cid) : []).forEach(m => {
            if (m.name && !seenNames.has(m.name)) {
                seenNames.add(m.name);
                clientTeamOptions.push(m);
            }
        });
    });

    return `
        <div style="position:fixed; bottom:20px; left:50%; transform:translateX(-50%); z-index:500; padding:10px 16px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; justify-content:center; border:1px solid var(--accent); background:var(--panel-dark, #111); box-shadow:0 8px 24px rgba(0,0,0,0.4); border-radius:10px; max-width:92vw;">
            <strong class="tiny" style="white-space:nowrap;">${ids.length} task${ids.length === 1 ? '' : 's'} selected</strong>

            <select id="bulk-set-status" class="modal-input tiny" style="width:auto;">
                <option value="">Set Status...</option>
                ${masterStatuses.map(s => `<option value="${esc(s.name)}">${esc(s.name)}</option>`).join('')}
            </select>

            <select id="bulk-set-assignee" class="modal-input tiny" style="width:180px;">
                <option value="">Set Assignee...</option>
                <option value="Sphynx Task">Sphynx Task</option>
                <option value="Client Task">Client Task</option>
                ${OL.getSphynxNames().length ? `
                    <optgroup label="Sphynx Team">
                        ${OL.getSphynxNames().map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}
                    </optgroup>
                ` : ''}
                ${clientTeamOptions.length ? `
                    <optgroup label="Client Team">
                        ${clientTeamOptions.map(m => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}
                    </optgroup>
                ` : ''}
                <optgroup label="Vendors / 3rd Party">
                    ${(OL.thirdPartyAssignees || []).map(tp => `<option value="${esc(tp)}">${esc(tp)}</option>`).join('')}
                </optgroup>
            </select>

            <select id="bulk-set-billable" class="modal-input tiny" style="width:auto;">
                <option value="">Billable...</option>
                <option value="true">Billable ($)</option>
                <option value="false">Non-Billable (⊘)</option>
            </select>

            <input type="date" id="bulk-set-duedate" class="modal-input tiny" style="width:auto;">

            <button class="btn tiny primary" onclick="OL.applyBulkTaskEdit()">Apply to Selected</button>
            ${clientIds.length === 1 ? `<button class="btn tiny soft" onclick="OL.openBulkLinkRequestModal()" style="display:flex; align-items:center; gap:4px;"><i data-lucide="link" style="width:12px;height:12px;"></i> Add to request</button>` : ''}
            ${ids.length === 2 && clientIds.length === 1 ? `<button class="btn tiny soft" onclick="OL.openMergeTasksModal()" style="display:flex; align-items:center; gap:4px;"><i data-lucide="git-merge" style="width:12px;height:12px;"></i> Merge</button>` : ''}
            <button class="btn tiny danger soft" onclick="OL.bulkDeleteTasks()" style="display:flex; align-items:center; gap:4px;">
                <i data-lucide="trash-2" style="width:12px;height:12px;"></i> Delete
            </button>
            <button class="btn tiny soft" onclick="OL.clearBulkTaskSelection()">Clear Selection</button>
        </div>
    `;
};

// ---------------------------------------------------------------
// MERGE TWO TASKS
// Select exactly two tasks on the same project, press Merge, pick the one to keep. Everything on the other one is
// folded into it: comments, time log and hours, request/resource links, assignees, description, and anything else
// that pointed at it (parent / dependency / status-note references, and emails linked to it). Then it is removed.
// ---------------------------------------------------------------
OL.openMergeTasksModal = function() {
    const entries = Object.entries(OL.bulkTaskSelection || {});
    if (entries.length !== 2 || new Set(entries.map(([, c]) => c)).size !== 1) { alert('Select exactly two tasks on the same project to merge.'); return; }
    const clientId = entries[0][1];
    const tasks = state.clients?.[clientId]?.projectData?.clientTasks || [];
    const pair = entries.map(([id]) => tasks.find(t => String(t.id) === String(id))).filter(Boolean);
    if (pair.length !== 2) { alert('Could not find both tasks.'); return; }
    OL._mergeTasksState = { clientId, ids: pair.map(t => String(t.id)), keep: String(pair[0].id) };
    OL.renderMergeTasksModal();
};

OL.setMergeKeep = function(id) { OL._mergeTasksState.keep = String(id); OL.renderMergeTasksModal(); };

OL.renderMergeTasksModal = function() {
    const st = OL._mergeTasksState; if (!st) return;
    const tasks = state.clients?.[st.clientId]?.projectData?.clientTasks || [];
    const card = (id) => {
        const t = tasks.find(x => String(x.id) === id) || {};
        const on = st.keep === id;
        return `
        <label style="display:block; cursor:pointer; padding:12px; border-radius:8px; border:1px solid ${on ? 'var(--accent)' : 'var(--line)'}; ${on ? 'background:rgba(56,189,248,0.08);' : ''}">
            <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
                <input type="radio" name="merge-keep" ${on ? 'checked' : ''} onchange="OL.setMergeKeep('${esc(id)}')">
                <strong class="small">${on ? 'Keep this one' : 'Merge into the other'}</strong>
            </div>
            <div class="small bold" style="overflow-wrap:anywhere;">${esc(t.title || t.name || 'Untitled')}</div>
            <div class="tiny muted" style="margin-top:4px;">${esc(t.status || '')} · ${esc(t.assignee || 'Unassigned')} · ${t.dueDate ? 'Due ' + esc(String(t.dueDate).slice(0, 10)) : 'No due date'}</div>
            <div class="tiny muted" style="margin-top:4px;">${(t.comments || []).length} comment(s) · ${Number(t.loggedHours || 0)}h logged</div>
            ${t.description ? `<div class="tiny" style="margin-top:6px; white-space:pre-wrap; max-height:90px; overflow:auto;">${esc(String(t.description).slice(0, 400))}</div>` : ''}
        </label>`;
    };
    openModal(`
        <div class="modal-head">
            <div class="modal-title-text"><i data-lucide="git-merge" style="width:16px;height:16px;vertical-align:sub;margin-right:6px;"></i>Merge tasks</div>
            <button class="btn small soft" onclick="OL.closeModal()">✕</button>
        </div>
        <div class="modal-body" style="width:100%; max-width:none; box-sizing:border-box;">
            <div class="tiny muted" style="margin-bottom:12px;">Pick the task to keep. The other one's comments, time, links, assignees and description are added to it, then it is deleted. This cannot be undone.</div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">${st.ids.map(card).join('')}</div>
            <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
                <button class="btn tiny soft" onclick="OL.closeModal()">Cancel</button>
                <button class="btn tiny primary" onclick="OL.confirmMergeTasks()">Merge</button>
            </div>
        </div>`);
    if (window.lucide) lucide.createIcons();
};

OL.confirmMergeTasks = async function() {
    const st = OL._mergeTasksState; if (!st) return;
    const keepId = st.keep, dropId = st.ids.find(i => i !== keepId);
    const idKeys = /^(parentTaskId|statusNoteFor|taskId|blockedBy|dependsOn|predecessorTaskId)$/;
    const idListKeys = /^(taskIds|blockedBy|dependsOn)$/;
    updateAndSync(() => {
        const client = state.clients?.[st.clientId];
        const list = client?.projectData?.clientTasks || [];
        const keep = list.find(t => String(t.id) === keepId), drop = list.find(t => String(t.id) === dropId);
        if (!keep || !drop) return;
        const now = new Date().toISOString();
        const dropTitle = drop.title || drop.name || 'Untitled';
        // description: keep both when they differ
        const kd = String(keep.description || '').trim(), dd = String(drop.description || '').trim();
        if (dd && dd !== kd) keep.description = kd ? `${kd}\n\n--- Merged from "${dropTitle}" ---\n${dd}` : dd;
        // comments, oldest first, with a note of the merge
        const seen = new Set((keep.comments || []).map(c => c.id));
        const extra = (drop.comments || []).filter(c => !seen.has(c.id));
        keep.comments = [...(keep.comments || []), ...extra].sort((a, b) => String(a.createdAt || a.timestamp || a.at || '').localeCompare(String(b.createdAt || b.timestamp || b.at || '')));
        keep.comments.push({ id: uid(), text: `Merged with task "${dropTitle}".`, createdAt: now, timestamp: now, author: 'System', system: true });
        // time
        if (Array.isArray(drop.timeLog) && drop.timeLog.length) keep.timeLog = [...(keep.timeLog || []), ...drop.timeLog];
        keep.loggedHours = Math.round(((Number(keep.loggedHours) || 0) + (Number(drop.loggedHours) || 0)) * 100) / 100;
        // request / resource links
        linksForTask(drop).forEach(l => addLink(keep, l.requestId, l.resourceIds || []));
        // people
        const people = [...new Set([...taskAssignees(keep), ...taskAssignees(drop)].filter(a => a && !isGenericAssignee(a)))];
        if (people.length > 1) { keep.assignees = people; }
        // files and anything else list-like the kept task lacks
        ['files', 'attachments'].forEach(k => { if (Array.isArray(drop[k]) && drop[k].length) keep[k] = [...(keep[k] || []), ...drop[k]]; });
        if (!keep.dueDate && drop.dueDate) keep.dueDate = drop.dueDate;
        else if (keep.dueDate && drop.dueDate && String(drop.dueDate) < String(keep.dueDate)) keep.dueDate = drop.dueDate;   // the earlier deadline wins
        // everything else that pointed at the removed task now points at the kept one
        const repoint = (o, depth = 0) => {
            if (!o || typeof o !== 'object' || depth > 4) return;
            Object.keys(o).forEach(k => {
                const v = o[k];
                if (typeof v === 'string' || typeof v === 'number') { if (idKeys.test(k) && String(v) === dropId) o[k] = keepId; }
                else if (Array.isArray(v)) { if (idListKeys.test(k)) { const m = v.map(x => (typeof x === 'string' || typeof x === 'number') && String(x) === dropId ? keepId : x); o[k] = [...new Set(m)]; } else v.forEach(x => repoint(x, depth + 1)); }
                else repoint(v, depth + 1);
            });
        };
        list.forEach(t => { if (t !== drop) repoint(t); });
        keep.mergedFrom = [...(keep.mergedFrom || []), { id: dropId, title: dropTitle, at: now }];
        client.projectData.clientTasks = list.filter(t => t !== drop);
    }, st.clientId);
    try { await db.from('gmail_messages').update({ linked_task_id: keepId }).eq('linked_task_id', dropId); } catch (e) { console.warn('Could not move email links to the merged task:', e); }
    delete OL.bulkTaskSelection[dropId];
    OL.bulkTaskSelection = {};
    OL._mergeTasksState = null;
    OL.closeModal();
    OL.refreshTaskView();
};

// ADD SELECTED TASKS TO A REQUEST
// Works when every selected task is on the same project. A task can be on several requests, so this only adds links.
OL.openBulkLinkRequestModal = function() {
    const ids = Object.keys(OL.bulkTaskSelection || {});
    const clientIds = [...new Set(Object.values(OL.bulkTaskSelection || {}))];
    if (!ids.length) { alert('Select at least one task first.'); return; }
    if (clientIds.length !== 1) { alert('Select tasks from one project to add them to a request.'); return; }
    const client = state.clients?.[clientIds[0]];
    const items = (client?.projectData?.scopingSheets || []).flatMap(sh => sh?.lineItems || []).filter(Boolean);
    if (!items.length) { alert('This project has no requests yet.'); return; }
    const nameOf = (i) => (i.name && String(i.name).trim()) || (typeof OL.getResourceById === 'function' ? OL.getResourceById(i.resourceId)?.name : '') || 'Request';
    const rows = items.map(i => ({ id: String(i.id), label: nameOf(i) + (String(i.status || '') === 'Backlog' ? ' (Pending)' : '') })).sort((x, y) => x.label.localeCompare(y.label));
    OL._bulkLinkClient = clientIds[0];
    OL.showOverlayModal(`
        <div class="modal-head"><div class="modal-title-text">Add ${ids.length} task${ids.length === 1 ? '' : 's'} to a request</div><div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button></div>
        <div class="modal-body" style="width:100%; box-sizing:border-box;">
            <div class="tiny muted" style="margin-bottom:8px;">${esc(client?.meta?.name || 'Project')}. The tasks keep any requests they are already on.</div>
            <select id="bulk-link-request" class="modal-input" style="width:100%;">
                <option value="">Choose a request...</option>
                ${rows.map(r => `<option value="${esc(r.id)}">${esc(r.label)}</option>`).join('')}
            </select>
            <div style="display:flex; justify-content:flex-end; margin-top:14px;"><button class="btn primary" onclick="OL.applyBulkLinkRequest()">Add to request</button></div>
        </div>`, { wide: true });
};

OL.applyBulkLinkRequest = async function() {
    try {
        const requestId = document.getElementById('bulk-link-request')?.value || '';
        if (!requestId) throw new Error('Choose a request first.');
        const clientId = OL._bulkLinkClient;
        const taskIds = Object.keys(OL.bulkTaskSelection || {});
        let mutErr = null, count = 0;
        await updateAndSync(() => {
            try {
                const client = state.clients?.[clientId];
                const list = client?.projectData?.clientTasks;
                if (!list) throw new Error('The project could not be loaded.');
                if (!(client.projectData.scopingSheets || []).some(sh => (sh?.lineItems || []).some(i => i && String(i.id) === String(requestId)))) throw new Error('That request no longer exists.');
                taskIds.forEach(id => {
                    const t = list.find(x => String(x.id) === String(id) || String(x.key) === String(id));
                    if (!t) throw new Error('A selected task could not be found.');
                    addLink(t, requestId, []);
                    count++;
                });
            } catch (e) { mutErr = e; }
        }, clientId);
        if (mutErr) throw mutErr;
        OL.closeModal();
        OL.showToast?.(`Added ${count} task${count === 1 ? '' : 's'} to the request.`);
        OL.bulkTaskSelection = {};
        OL.refreshTaskView();
    } catch (e) { OL.showToast?.(e.message || String(e)); throw e; }
};

OL.applyBulkTaskEdit = function() {
    const newStatus = document.getElementById('bulk-set-status')?.value || '';
    const newAssignee = document.getElementById('bulk-set-assignee')?.value?.trim() || '';
    const newBillableVal = document.getElementById('bulk-set-billable')?.value || '';
    const newDueDate = document.getElementById('bulk-set-duedate')?.value || '';

    if (!newStatus && !newAssignee && !newDueDate && newBillableVal === '') {
        alert('Set at least one field (status, assignee, billable, or due date) before applying.');
        return;
    }

    const byClient = {};
    Object.entries(OL.bulkTaskSelection).forEach(([taskId, clientId]) => {
        if (!byClient[clientId]) byClient[clientId] = [];
        byClient[clientId].push(taskId);
    });

    Object.entries(byClient).forEach(([clientId, taskIds]) => {
        updateAndSync(() => {
            const client = state.clients?.[clientId];
            if (!client?.projectData?.clientTasks) return;

            taskIds.forEach(taskId => {
                const task = client.projectData.clientTasks.find(t =>
                    String(t.id) === String(taskId) || String(t.key) === String(taskId)
                );
                if (!task) return;

                if (newStatus) {
                    const previousStatus = task.status;
                    task.status = newStatus;
                    OL.handleTaskCompletionCascade(client, task, previousStatus);
                    if (typeof OL.runAutomationRules === 'function') {
                        OL.runAutomationRules('task_status_change', {
                            clientId, client, task,
                            previousStatus, newStatus,
                            assignee: task.assignee,
                            title: task.title || task.name,
                            resourceName: task.resourceName || task.category || ''
                        });
                    }
                }
                if (newAssignee) {
                    // Bulk assign gives the task to that one person (replacing everyone who was on it).
                    const { added } = applyTaskAssignees(task, [newAssignee], OL.computeIsClientTask);
                    if (added.length && typeof OL.notifyEvent === 'function') {
                        OL.notifyEvent('newAssignment', newAssignee, {
                            subject: `You were assigned "${task.title || task.name}"`,
                            body: `Assigned on ${client?.meta?.name || 'a project'}.`
                        });
                    }
                }
                if (newBillableVal !== '') {
                    task.billable = (OL.isClientTaskForBilling && OL.isClientTaskForBilling(task, client)) ? false : newBillableVal === 'true';
                }
                if (newDueDate && !OL.taskIsDueless(task, client)) {   // client tasks have no due dates of their own
                    task.dueDate = newDueDate;
                }
            });
        }, clientId);
    });

    OL.bulkTaskSelection = {};
    OL.refreshTaskView();
};

OL.setTaskEstimate = function(clientId, taskId, value) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => String(t.id) === String(taskId));
        if (!task) return;
        const n = parseFloat(value);
        task.estimatedHours = Number.isFinite(n) && n >= 0 ? n : null;   // blank = back to the default (0.25h follow-up, 1h otherwise)
    }, clientId);
};

OL.closePopoverDropdown = function(e) {
    const existing = document.getElementById('task-popover-dropdown');
    if (!existing) return;
    // The document-level "click outside to close" listener below passes
    // its click event through here -- if that click actually landed
    // INSIDE the popover (e.g. typing into the Quick Time Add "Custom
    // Entry" H/M inputs, or any other input this popover ever grows),
    // leave it open. This used to close on every single click anywhere,
    // popover-interior clicks included, since nothing checked the target
    // at all -- typing into a field inside a popover closed the popover
    // before you could finish. Explicit "action just happened, now close"
    // calls elsewhere (onclick="...; OL.closePopoverDropdown();") pass no
    // event and always close, same as before.
    if (e && existing.contains(e.target)) return;
    existing.remove();
    document.removeEventListener('click', OL.closePopoverDropdown);
};

OL.createPopoverContainer = function(event) {
    OL.closePopoverDropdown();
    event.stopPropagation();

    const popover = document.createElement('div');
    popover.id = 'task-popover-dropdown';
    popover.style.cssText = `
        position: fixed;
        z-index: 10000;
        background: var(--bg-card, #1e293b);
        border: 1px solid var(--line, #334155);
        border-radius: 6px;
        box-shadow: 0 10px 25px -5px rgba(0,0,0,0.5);
        padding: 8px;
        min-width: 180px;
        max-height: 60vh;
        overflow-y: auto;
        font-size: 12px;
        visibility: hidden;
    `;

    const rect = event.currentTarget.getBoundingClientRect();
    document.body.appendChild(popover);

    // Positioning has to wait until the caller (right after this returns)
    // fills in the popover's actual contents -- its real height isn't known
    // yet at this point, so this used to just always drop straight below
    // the trigger regardless of whether that fit, which is exactly what
    // was cutting status/user list dropdowns off at the bottom (or top,
    // near the edges of a modal). Deferring one tick lets the content
    // settle first, then this clamps to the viewport on every edge —
    // flipping above the trigger if there's no room below, and pulling in
    // from the sides if it would run off either edge. Also: getBoundingClientRect()
    // is already viewport-relative, so this fixed-position element must NOT
    // add window.scrollY on top of it (the previous version did, which
    // double-counted scroll and could push it further off-screen on any
    // page that was scrolled).
    setTimeout(() => {
        const popRect = popover.getBoundingClientRect();
        const margin = 8;

        let top = rect.bottom + 4;
        if (top + popRect.height > window.innerHeight - margin) {
            const aboveTop = rect.top - popRect.height - 4;
            top = aboveTop >= margin ? aboveTop : Math.max(margin, window.innerHeight - popRect.height - margin);
        }

        let left = rect.left;
        if (left + popRect.width > window.innerWidth - margin) {
            left = window.innerWidth - popRect.width - margin;
        }
        left = Math.max(margin, left);

        popover.style.top = `${top}px`;
        popover.style.left = `${left}px`;
        popover.style.visibility = 'visible';
    }, 0);

    setTimeout(() => document.addEventListener('click', OL.closePopoverDropdown), 10);
    return popover;
};

// 🎯 Status Selection Popover
OL.openEditTaskStatusQuickDropdown = function(event, clientId, taskId) {
    const popover = OL.createPopoverContainer(event);
    const client = state.clients?.[clientId];
    const task = client?.projectData?.clientTasks?.find(t => String(t.id) === String(taskId) || String(t.key) === String(taskId));
    const statuses = OL.getSystemStatuses();

    popover.innerHTML = `
        <div class="tiny bold uppercase muted" style="margin-bottom:6px; padding:2px 4px;">Update Status</div>
        <div style="display:grid; gap:4px; max-height:260px; overflow-y:auto;">
            ${statuses.map(s => `
                <button class="btn tiny soft" 
                        style="display:flex; align-items:center; gap:8px; width:100%; text-align:left; justify-content:flex-start; padding:6px 8px; ${task?.status === s.name ? 'border:1px solid var(--accent); background:rgba(var(--accent-rgb),0.1);' : ''}"
                        onclick="OL.closePopoverDropdown(); OL.updateGlobalTaskStatus('${clientId}', '${taskId}', '${esc(s.name)}');">
                    <span style="width:8px; height:8px; border-radius:50%; background:${s.color}; flex-shrink:0;"></span>
                    <span style="flex:1;">${esc(s.name)}</span>
                    ${task?.status === s.name ? '<i data-lucide="check" style="width:12px;height:12px;color:var(--accent);"></i>' : ''}
                </button>
            `).join('')}
        </div>
    `;
    if (window.lucide) lucide.createIcons();
};

// 👥 Assignee Selection Popover — several people can be picked (a checkmark shows who is on the task).
OL._taskAssigneePopoverHTML = function(clientId, taskId) {
    const client = state.clients?.[clientId];
    const task = (client?.projectData?.clientTasks || []).find(t => String(t.id) === String(taskId) || String(t.key) === String(taskId));
    const on = new Set(taskAssignees(task).map(a => a.toLowerCase()));
    const teamOptions = OL.getClientTeamOptions(clientId);
    const btn = (name, icon, color) => {
        const picked = on.has(String(name).trim().toLowerCase());
        return `
            <button class="btn tiny ${picked ? 'primary' : 'soft'}" style="display:flex; align-items:center; gap:6px; text-align:left;" data-name="${esc(name)}"
                    onclick="event.stopPropagation(); OL.toggleTaskAssignee('${clientId}', '${taskId}', this.dataset.name);">
                <i data-lucide="${picked ? 'check' : icon}" style="width:12px;height:12px;${picked ? '' : `color:${color};`}"></i> ${esc(name)}
            </button>`;
    };
    // Names already on this task that match nobody in the lists below (a typo, a person removed from a team, an old
    // import). They stay shown, checked, so they can be clicked off the task: otherwise there is nothing to remove.
    const known = new Set(['sphynx task', 'client task',
        ...(state.master?.sphynxTeam || []).map(m => String(m.name || '').trim().toLowerCase()),
        ...teamOptions.map(m => String(m.name || '').trim().toLowerCase()),
        ...(OL.thirdPartyAssignees || []).map(x => String(x).trim().toLowerCase())]);
    const strays = taskAssignees(task).filter(a => !known.has(String(a).trim().toLowerCase()));
    return `
        <div class="tiny bold uppercase muted" style="padding:2px 4px;">Assign Task</div>
        <div class="tiny muted" style="margin-bottom:6px; padding:0 4px;">Pick more than one to share it.</div>
        ${strays.length ? `
            <div class="tiny" style="color:#f59e0b; padding:2px 4px;">Not on any team: click to remove</div>
            <div style="display:grid; gap:4px; margin-bottom:6px;">${strays.map(n => btn(n, 'triangle-alert', '#f59e0b')).join('')}</div>` : ''}
        <div style="display:grid; gap:4px; max-height:260px; overflow-y:auto;">
            ${btn('Sphynx Task', 'zap', 'var(--accent)')}
            ${btn('Client Task', 'user', '#ec4899')}
            ${(state.master?.sphynxTeam || []).length > 0 ? `
                <div class="tiny muted uppercase bold" style="margin-top:6px; padding:2px 4px;">Sphynx Team</div>
                ${state.master.sphynxTeam.map(m => btn(m.name, 'shield-check', 'var(--accent)')).join('')}
            ` : ''}
            ${teamOptions.length > 0 ? `
                <div class="tiny muted uppercase bold" style="margin-top:6px; padding:2px 4px;">Client Team</div>
                ${teamOptions.map(m => btn(m.name, 'user', '#ec4899')).join('')}
            ` : ''}
            <div class="tiny muted uppercase bold" style="margin-top:6px; padding:2px 4px;">Vendors / 3rd Party</div>
            ${(OL.thirdPartyAssignees || []).map(tp => btn(tp, 'wrench', '#a855f7')).join('')}
        </div>
        <button class="btn tiny soft" style="width:100%; margin-top:8px;" onclick="OL.closePopoverDropdown()">Done</button>
    `;
};

OL.openEditTaskAssigneeDropdown = function(event, clientId, taskId) {
    const popover = OL.createPopoverContainer(event);
    popover.innerHTML = OL._taskAssigneePopoverHTML(clientId, taskId);
    if (window.lucide) lucide.createIcons();
};

// ⏱ Timer & Quick Time Logging Dropdown
OL.openTaskTimerDropdown = function(event, clientId, taskId) {
    const popover = OL.createPopoverContainer(event);
    const isTimerRunning = OL.activeTaskTimer.taskId === taskId;

    popover.innerHTML = `
        <div class="tiny bold uppercase muted" style="margin-bottom:6px; padding:2px 4px;">Timer & Time Log</div>
        <div style="display:grid; gap:4px;">
            <button class="btn tiny ${isTimerRunning ? 'danger' : 'primary'}" style="display:flex; align-items:center; gap:6px; justify-content:center; font-weight:bold;" onclick="OL.closePopoverDropdown(); OL.toggleLiveTaskTimer('${clientId}', '${taskId}');">
                <i data-lucide="${isTimerRunning ? 'square' : 'play'}" style="width:12px;height:12px;"></i>
                ${isTimerRunning ? 'Stop Timer' : 'Start Live Timer'}
            </button>
            <div class="tiny muted uppercase bold" style="margin-top:6px; padding:2px 4px;">Quick Time Add</div>
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:4px;">
                <button class="btn tiny soft" onclick="OL.closePopoverDropdown(); OL.logTaskHours('${clientId}', '${taskId}', 0.08);">+5 mins</button>
                <button class="btn tiny soft" onclick="OL.closePopoverDropdown(); OL.logTaskHours('${clientId}', '${taskId}', 0.17);">+10 mins</button>
                <button class="btn tiny soft" onclick="OL.closePopoverDropdown(); OL.logTaskHours('${clientId}', '${taskId}', 0.25);">+15 mins</button>
                <button class="btn tiny soft" onclick="OL.closePopoverDropdown(); OL.logTaskHours('${clientId}', '${taskId}', 0.50);">+30 mins</button>
                <button class="btn tiny soft" style="grid-column: span 2;" onclick="OL.closePopoverDropdown(); OL.logTaskHours('${clientId}', '${taskId}', 1.00);">+60 mins (+1h)</button>
            </div>
            <div style="margin-top:6px; padding-top:6px; border-top:1px solid var(--line);">
                <div class="tiny muted uppercase bold" style="margin-bottom:4px; padding:2px 4px;">Custom Entry (adds to total)</div>
                <div style="display:flex; gap:4px; align-items:center;">
                    <input type="number" min="0" step="1" id="quick-log-custom-h" placeholder="H" class="modal-input tiny" style="width:100%;">
                    <input type="number" min="0" max="59" step="1" id="quick-log-custom-m" placeholder="M" class="modal-input tiny" style="width:100%;">
                    <button class="btn tiny primary" style="flex-shrink:0; font-weight:bold;" onclick="OL.logCustomTaskTime('${clientId}', '${taskId}')">Add</button>
                </div>
            </div>
            <div style="margin-top:6px; padding-top:6px; border-top:1px solid var(--line);">
                <button class="btn tiny soft" style="display:flex; align-items:center; gap:6px; width:100%; justify-content:center;" onclick="OL.closePopoverDropdown(); OL.openEditTaskTimeModal('${clientId}', '${taskId}');">
                    <i data-lucide="pencil" style="width:11px;height:11px;"></i> Edit Total (Override)
                </button>
            </div>
        </div>
    `;
    if (window.lucide) lucide.createIcons();
};

// ================= DATA MUTATION & AUTO-RE-RENDER HANDLERS ================= //

// This shared task row (OL.renderTaskRowHTML) is used by both the master/global
// Business Manager task list AND the per-client workspace task list. Mutation
// handlers below must refresh whichever one is actually on screen, not always
// force-navigate back to the master rollup.
OL.refreshTaskView = function() {
    const hash = window.location.hash || '';
    const onDashboard = hash.includes('/business/dashboard') || hash === '#/' || hash === '';
    if (hash.includes('client-tasks') && typeof window.renderClientTaskManager === 'function') {
        window.renderClientTaskManager();
    } else if (hash.includes('/business/calendar') && typeof OL.renderBusinessCalendar === 'function') {
        OL.renderBusinessCalendar();
    } else if (onDashboard && typeof OL.renderDailyDashboard === 'function') {
        OL.renderDailyDashboard();
    } else if (typeof OL.renderBusinessTaskManager === 'function') {
        OL.renderBusinessTaskManager();
    }

    // If the task detail modal is currently open (opened from the dashboard,
    // master task manager, or a client workspace), re-render it too so field
    // edits (status/assignee/due date/title) made via its controls — or via
    // a row elsewhere while the modal happens to be open — show up live
    // instead of only updating the page underneath.
    const ctx = OL._activeModalTaskContext;
    if (ctx) {
        const client = state.clients?.[ctx.clientId];
        const task = client?.projectData?.clientTasks?.find(t =>
            String(t.id) === String(ctx.taskId) || String(t.key) === String(ctx.taskId)
        );
        if (client && task) OL.renderInContextTaskModal(client, task);
    }
};

OL.updateGlobalTaskDueDate = function(clientId, taskId, newDueDate) {
    updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client || !client.projectData?.clientTasks) return;
        
        const task = client.projectData.clientTasks.find(t => t.id === taskId);
        if (task) {
            task.dueDate = newDueDate;
        }
    }, clientId);
    // Deferred one tick: this input's own onchange is still firing when we
    // get here, and the browser is mid-way through closing its native date
    // picker for it. Rebuilding the row (and thus this very input) inside
    // that same synchronous handler was cutting that close animation off
    // partway through, leaving the picker visually stuck open. Letting the
    // browser finish first, then re-rendering, fixes that without changing
    // anything else about the flow.
    setTimeout(() => OL.refreshTaskView(), 0);
};

// 🚦 Persist Status Change to Supabase State
OL.updateGlobalTaskStatus = function(clientId, taskId, newStatus) {
    console.log(`📡 Updating Status for Task [${taskId}] in Client [${clientId}] -> ${newStatus}`);

    // What it was before this change, so the "waiting on the client" window only opens on an actual flip.
    const statusBefore = (state.clients?.[clientId]?.projectData?.clientTasks || [])
        .find(t => String(t.id) === String(taskId) || String(t.key) === String(taskId))?.status;

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        if (!client) {
            console.error("❌ Client not found in state:", clientId);
            return;
        }

        if (!client.projectData) client.projectData = {};
        if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

        // Flexible ID/Key match (handles both string & number representations)
        const task = client.projectData.clientTasks.find(t => 
            String(t.id) === String(taskId) || String(t.key) === String(taskId)
        );

        if (task) {
            const previousStatus = task.status;
            task.status = newStatus;
            console.log(`✅ Status updated successfully for [${taskId}] -> ${newStatus}`);

            // The due-date removal for a waiting status (and the rest of the work rules) normally runs inside the delayed
            // save, after the screen has already redrawn - so the old date stayed on screen. Run them now, then the redraw is right.
            try { if (typeof OL.runClientWorkRulesFor === 'function') OL.runClientWorkRulesFor(client); } catch (e) { console.warn('Work rules after status change failed:', e); }

            OL.handleTaskCompletionCascade(client, task, previousStatus);

            if (typeof OL.runAutomationRules === 'function') {
                OL.runAutomationRules('task_status_change', {
                    clientId, client, task,
                    previousStatus, newStatus,
                    assignee: task.assignee,
                    title: task.title || task.name,
                    resourceName: task.resourceName || task.category || ''
                });
            }
        } else {
            console.error("❌ Task not found in client workspace:", taskId);
        }
    }, clientId);

    // Re-render immediately to reflect state
    OL.refreshTaskView();

    // Flipped to Pending Client Feedback / Document / Review: ask what it's waiting on and for a note
    // (features/business/waiting-prompt.js).
    if (statusBefore !== newStatus && typeof OL.waitingKindForStatus === 'function' && OL.waitingKindForStatus(newStatus) && typeof OL.promptClientWaiting === 'function') {
        OL.promptClientWaiting(clientId, taskId, newStatus);
    }
};

// 👥 Persist Assignee Change to Supabase State
// `newAssignee` is one name, or a list of names when several people share the task (core/task-assignees.js).
OL.updateGlobalTaskAssignee = function(clientId, taskId, newAssignee) {
    console.log(`📡 Updating Assignee for Task [${taskId}] in Client [${clientId}] -> ${[].concat(newAssignee).join(', ')}`);

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        if (!client) {
            console.error("❌ Client not found in state:", clientId);
            return;
        }

        if (!client.projectData) client.projectData = {};
        if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

        // Flexible ID/Key match
        const task = client.projectData.clientTasks.find(t => 
            String(t.id) === String(taskId) || String(t.key) === String(taskId)
        );

        if (task) {
            const { list, added } = applyTaskAssignees(task, newAssignee, OL.computeIsClientTask);
            console.log(`✅ Assignee updated successfully for [${taskId}] -> ${list.join(', ')}`);
            if (typeof OL.notifyEvent === 'function') {
                added.forEach(name => OL.notifyEvent('newAssignment', name, {
                    subject: `You were assigned "${task.title || task.name}"`,
                    body: `Assigned on ${client?.meta?.name || 'a project'}.`
                }));
            }
        } else {
            console.error("❌ Task not found in client workspace:", taskId);
        }
    }, clientId);

    // Re-render immediately to reflect state
    OL.refreshTaskView();
};

// Clicking a name in the picker adds or removes that person; the picker stays open so several can be chosen.
OL.toggleTaskAssignee = function(clientId, taskId, name) {
    const client = state.clients?.[clientId];
    const task = (client?.projectData?.clientTasks || []).find(t => String(t.id) === String(taskId) || String(t.key) === String(taskId));
    if (!task) return;
    OL.updateGlobalTaskAssignee(clientId, taskId, toggledAssignees(taskAssignees(task), name));
    const pop = document.getElementById('task-popover-dropdown');
    if (pop) { pop.innerHTML = OL._taskAssigneePopoverHTML(clientId, taskId); if (window.lucide) lucide.createIcons(); }
};

// Every change to a task's time also records an itemized entry in task.timeLog
// ({ id, by, minutes, start, end, note, source }), which the task modal lists for clients and staff.
OL.recordTaskTimeEntry = function(task, hours, meta = {}) {
    if (!task || !Number(hours)) return;
    if (!Array.isArray(task.timeLog)) task.timeLog = [];
    const end = meta.end || new Date().toISOString();
    task.timeLog.push({
        id: 'tl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        by: meta.by || (OL.getCurrentUserName ? OL.getCurrentUserName() : 'Sphynx Team'),
        minutes: Math.round(Number(hours) * 60),
        start: meta.start || null,
        end,
        note: meta.note || '',
        source: meta.source || 'manual'
    });
};

OL.logTaskHours = function(clientId, taskId, additionalHours, meta = {}) {
    updateAndSync(() => {
        const client = state.clients[clientId];
        if (!client || !client.projectData?.clientTasks) return;
        
        const task = client.projectData.clientTasks.find(t => t.id === taskId);
        if (task) {
            const current = Number(task.loggedHours || task.hoursLogged || 0);
            task.loggedHours = current + Number(additionalHours);
            task.hoursLogged = task.loggedHours;
            OL.recordTaskTimeEntry(task, additionalHours, meta);
        }
    }, clientId);
    OL.refreshTaskView();
};

// One-off additive entry (e.g. "add 1h 23m") — distinct from both the fixed
// Quick Time Add presets and Edit Total, which overwrites the running total.
OL.logCustomTaskTime = function(clientId, taskId) {
    const hInput = document.getElementById('quick-log-custom-h');
    const mInput = document.getElementById('quick-log-custom-m');
    const h = parseInt(hInput?.value, 10) || 0;
    const m = parseInt(mInput?.value, 10) || 0;

    if (h < 0 || m < 0 || m > 59) {
        alert('Minutes must be between 0 and 59.');
        return;
    }
    if (h === 0 && m === 0) {
        alert('Enter an hours and/or minutes value greater than 0.');
        return;
    }

    OL.logTaskHours(clientId, taskId, OL.hmToDecimalHours(h, m));
    if (typeof OL.closePopoverDropdown === 'function') OL.closePopoverDropdown();
};

OL.toggleLiveTaskTimer = function(clientId, taskId) {
    const timer = OL.activeTaskTimer;

    if (timer.taskId === taskId) {
        OL.stopLiveTaskTimer();
        return;
    }

    if (timer.taskId) {
        OL.stopLiveTaskTimer();
    }

    timer.clientId = clientId;
    timer.taskId = taskId;
    timer.startTime = Date.now();
    timer.elapsedSeconds = 0;
    OL._persistActiveTimer();
    OL._runTaskTimerTick(taskId);

    OL.refreshTaskView();
};

// Recomputes elapsed time from the wall-clock startTime rather than
// counting "+1 per tick". A plain counter undercounts badly in a
// background/minimized tab, since browsers throttle setInterval there
// (often to once a minute, sometimes fully paused) — so a tab left
// unfocused looked like the timer had "stopped". Deriving elapsed time
// from Date.now() - startTime instead means it always self-corrects to
// the true value the moment the tab wakes back up, tick throttling or not.
OL._runTaskTimerTick = function(taskId) {
    const timer = OL.activeTaskTimer;
    clearInterval(timer.intervalId);
    timer.intervalId = setInterval(() => {
        if (timer.taskId !== taskId || !timer.startTime) return;
        timer.elapsedSeconds = Math.floor((Date.now() - timer.startTime) / 1000);
        const displayEl = document.getElementById(`timer-display-${taskId}`);
        if (displayEl) {
            displayEl.innerText = OL.formatSecondsDisplay(timer.elapsedSeconds);
        }
    }, 1000);
};

// Saved to localStorage (not just held in memory) so a running timer
// survives the app being closed, refreshed, or crashing mid-session.
// OL.restoreActiveTaskTimer (called on app boot) picks this back up and
// recovers the real elapsed time from the saved startTime, instead of the
// old behavior where closing the app while a timer ran lost that time
// with no record of it at all.
OL._TIMER_STORAGE_KEY = 'ol_active_task_timer';

OL._persistActiveTimer = function() {
    const timer = OL.activeTaskTimer;
    try {
        localStorage.setItem(OL._TIMER_STORAGE_KEY, JSON.stringify({
            clientId: timer.clientId, taskId: timer.taskId, startTime: timer.startTime
        }));
    } catch (e) { console.warn('Could not persist active timer:', e); }
};

OL._clearPersistedTimer = function() {
    try { localStorage.removeItem(OL._TIMER_STORAGE_KEY); } catch (e) { /* ignore */ }
};

// Called once on app load. If a timer was left running when the app last
// closed (tab closed, browser crashed, laptop slept), this picks it back
// up: elapsed time is recomputed from the saved startTime to now, so
// nothing is lost, and the live timer resumes ticking for that task as if
// it had never stopped.
OL.restoreActiveTaskTimer = function() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(OL._TIMER_STORAGE_KEY) || 'null'); } catch (e) { /* ignore */ }
    if (!saved || !saved.taskId || !saved.startTime) return;

    const client = state.clients?.[saved.clientId];
    const task = client?.projectData?.clientTasks?.find(t => t.id === saved.taskId);
    if (!task) { OL._clearPersistedTimer(); return; } // task no longer exists — nothing to resume

    OL.activeTaskTimer.clientId = saved.clientId;
    OL.activeTaskTimer.taskId = saved.taskId;
    OL.activeTaskTimer.startTime = saved.startTime;
    OL.activeTaskTimer.elapsedSeconds = Math.floor((Date.now() - saved.startTime) / 1000);
    OL._runTaskTimerTick(saved.taskId);
};

OL.stopLiveTaskTimer = function() {
    const timer = OL.activeTaskTimer;
    if (!timer.taskId) return;

    clearInterval(timer.intervalId);
    // Final read from wall-clock time, same reasoning as the tick above —
    // whatever the throttled interval last managed to write, this corrects
    // it to the true elapsed time before it's logged.
    timer.elapsedSeconds = Math.floor((Date.now() - timer.startTime) / 1000);
    const hoursEarned = Number((timer.elapsedSeconds / 3600).toFixed(3));

    if (hoursEarned > 0) {
        OL.logTaskHours(timer.clientId, timer.taskId, hoursEarned, { start: new Date(timer.startTime).toISOString(), source: 'timer' });
    }

    OL._clearPersistedTimer();
    OL.activeTaskTimer = {
        clientId: null,
        taskId: null,
        startTime: null,
        intervalId: null,
        elapsedSeconds: 0
    };

    OL.refreshTaskView();
};

OL.formatSecondsDisplay = function(totalSeconds) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m}:${s < 10 ? '0' : ''}${s}`;
};

OL.updateQuickTaskTeamDropdown = function(clientId) {
    const assigneeSelect = document.getElementById('quick-task-assignee');
    if (!assigneeSelect) return;
    // Picking a project first adds that project's own team (and its partner's) to the list.
    assigneeSelect.innerHTML = OL.buildQuickTaskAssigneeOptions(clientId);
    OL.syncQuickDueField('quick-task-assignee', 'quick-task-duedate');
};

// Client tasks don't have due dates, so the date box is hidden while a client assignee is picked.
// A developer or vendor as the assignee (the project is passed when it is known, so people on its team are recognised).
OL.quickAssigneeIsThirdParty = function(a, clientId) {
    if (!a) return false;
    return (OL.thirdPartyAssignees || []).includes(a) || OL.classifyTask({ assignee: a, clientId }, clientId ? state.clients?.[clientId] : undefined).key === 'thirdparty';
};
OL.syncQuickDueField = function(assigneeId, dueId, wrapId, statusId) {
    const a = document.getElementById(assigneeId)?.value || 'Sphynx Task';
    const due = document.getElementById(dueId);
    if (!due) return;
    const clientId = document.getElementById('quick-task-client')?.value || (typeof getActiveClient === 'function' ? getActiveClient()?.id : '') || '';
    const isClient = OL.computeIsClientTask(a), isThirdParty = !isClient && OL.quickAssigneeIsThirdParty(a, clientId);
    const hide = isClient || isThirdParty;   // neither has a due date of its own: the follow-up task chases them
    if (statusId) {
        const st = document.getElementById(statusId);
        const want = isClient ? 'Client Task' : isThirdParty ? OL.DEV_3P_STATUS : '';
        if (want && st && [...st.options].some((o) => o.value === want)) st.value = want;
    }
    const box = (wrapId && document.getElementById(wrapId)) || due;   // hide the label too when there is one
    box.style.display = hide ? 'none' : '';
    if (hide) due.value = '';
};

OL.navigateToClientProject = function(clientId) {
    // Always close whatever modal happens to be open first — this pill
    // shows up inside modals (the calendar event detail modal, notably),
    // and switching the whole page's client context out from under an
    // open modal left it stuck on screen over the newly rendered project.
    if (typeof OL.closeModal === 'function') OL.closeModal();
    if (typeof switchClient === 'function') switchClient(clientId);
    else if (typeof OL.switchClient === 'function') OL.switchClient(clientId);
};

// ---------------------------------------------------------------
// UNIFIED PILLS — one look, one click behavior, used everywhere a project
// name or a team member's name shows up as a small tag (task rows,
// resource cards, financials/time reports, blueprints, etc). Building the
// HTML in one place means every page that adopts these gets the same
// style automatically, and the "go to X" behavior only has to be right
// once.
// ---------------------------------------------------------------

// clientId + display name -> a clickable pill that jumps to that project's
// workspace. Falls back to a plain (non-clickable) pill if no clientId is
// resolvable, so callers don't have to branch themselves.
OL.renderProjectPill = function(clientId, name, opts = {}) {
    const label = esc(name || (clientId && state.clients?.[clientId]?.meta?.name) || 'Unknown Project');
    const extraClass = opts.extraClass ? ` ${opts.extraClass}` : '';
    if (!clientId) {
        return `<span class="pill tiny project-pill is-static${extraClass}">${label}</span>`;
    }
    const stop = opts.stopPropagation !== false ? "event.stopPropagation();" : "";
    return `<span class="pill tiny project-pill${extraClass}" onclick="${stop} OL.navigateToClientProject('${clientId}')" title="Jump to ${label}">${label}</span>`;
};

// name + the clientId whose roster it should resolve against -> a
// clickable pill that opens that person's card. Client team members open
// via the existing team-member modal; Sphynx team members currently have
// no card view to link to, so their pill renders as a plain (non-clickable)
// tag rather than silently going nowhere.
OL.renderTeamPill = function(name, clientId, opts = {}) {
    const label = esc(name || 'Unassigned');
    if (!name) return `<span class="pill tiny team-pill is-static"> ${label}</span>`;

    const client = clientId ? state.clients?.[clientId] : null;
    const member = client?.projectData?.teamMembers?.find(m => m.name === name);
    if (member) {
        const stop = opts.stopPropagation !== false ? "event.stopPropagation();" : "";
        return `<span class="pill tiny team-pill" onclick="${stop} OL.openTeamMemberModal('${member.id}')" title="Open ${label}'s card"> ${label}</span>`;
    }
    // Sphynx-side assignee (or unresolved name) — no card to open yet.
    return `<span class="pill tiny team-pill is-static"> ${label}</span>`;
};

// ================= HARDENED ROW CLICK HANDLER ================= //

OL.handleTaskRowClick = function(event, clientId, taskId) {
    const isInteractive = event.target.closest('select, input, button, a, .client-link-badge, #task-popover-dropdown');
    if (isInteractive) return;

    event.preventDefault();
    event.stopPropagation();

    OL.openTaskInContext(clientId, taskId);
};

// 📝 Standalone Generic Modal Overlay Helper
OL.showOverlayModal = function(htmlContent, opts = {}) {
    let layer = document.getElementById("modal-layer");
    if (!layer) {
        layer = document.createElement("div");
        layer.id = "modal-layer";
        layer.style.cssText = "position:fixed; top:0; left:0; width:100vw; height:100vh; background:rgba(0,0,0,0.7); display:flex; align-items:center; justify-content:center; z-index:9999; backdrop-filter:blur(3px);";
        document.body.appendChild(layer);
    }
    layer.style.display = "flex";
    layer.innerHTML = `
        <div class="modal-box${opts.wide ? ' modal-wide' : ''}" style="background:var(--bg-card, #1e293b); border:1px solid var(--line, #334155); border-radius:8px; max-width:650px; width:90%; padding:20px; box-shadow:0 20px 25px -5px rgba(0,0,0,0.5); color:inherit;" onclick="event.stopPropagation()">
            ${htmlContent}
        </div>
    `;
    layer.onclick = function() { OL.closeModal(); };
    if (window.lucide) lucide.createIcons();
};

OL.closeModal = function() {
    OL._activeModalTaskContext = null;
    // A popover opened from inside a modal (e.g. the notifications "Type"
    // filter) is appended directly to document.body, not nested inside
    // #modal-layer — closing the modal never touched it, so it could be
    // left orphaned and still visibly floating on screen after the modal
    // behind it was gone. That read as "click-off didn't close it" since
    // one click closed the modal but left the popover behind requiring a
    // second click. closePopoverDropdown() is a no-op if none is open.
    if (typeof OL.closePopoverDropdown === 'function') OL.closePopoverDropdown();
    const layer = document.getElementById("modal-layer");
    if (layer) {
        layer.style.display = "none";
        layer.innerHTML = "";
    }
    const overlay = document.getElementById("modal-overlay");
    if (overlay) {
        overlay.style.display = "none";
        overlay.innerHTML = "";
    }
    // The flow map is not redrawn by the automatic page refresh, so anything changed in a window opened from it
    // (an email or resource edited in full, roles, a tag) is drawn when that window closes.
    if (String(window.location.hash).includes('visualizer') && typeof OL.renderVisualizer === 'function') {
        const host = document.getElementById('mainContent'); const top = host ? host.scrollTop : 0;
        try { OL.renderVisualizer(); } catch (e) { console.warn('Could not redraw the flow map:', e); }
        requestAnimationFrame(() => { const h = document.getElementById('mainContent'); if (h) h.scrollTop = top; });
    }
};

// 🔍 In-Context Task Launcher
OL.openTaskInContext = async function(clientId, taskId) {
    try {
        if (typeof loadFullClient === 'function') {
            await loadFullClient(clientId);
        } else if (typeof OL.loadFullClient === 'function') {
            await OL.loadFullClient(clientId);
        }

        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => t.id === taskId || t.key === taskId);

        if (!task) {
            console.error("❌ Could not resolve task in state:", taskId);
            return;
        }

        // The one consolidated client follow-up task opens as its own compose window (draft email + a checklist
        // of what's actually open), not the generic task detail modal.
        if (task.consolidatedFollowUp && typeof OL.openClientFollowUpEmail === 'function') {
            OL.openClientFollowUpEmail(clientId, taskId);
            return;
        }

        // The Monthly hours check-in opens as a drafted email with the plan's hours filled in.
        if (task.recurrenceTag === 'monthly-touch-base' && typeof OL.openHoursCheckInEmail === 'function') {
            OL.openHoursCheckInEmail(clientId, taskId);
            return;
        }

        if (typeof window.openTaskModal === 'function') {
            window.openTaskModal(taskId, false, clientId);
            return;
        }

        OL.renderInContextTaskModal(client, task);
    } catch (err) {
        console.error("❌ Error launching task modal:", err);
    }
};

OL.renderInContextTaskModal = function(client, task) {
    OL._activeModalTaskContext = { clientId: client?.id, taskId: task.id };
    const is3rdParty = (OL.thirdPartyAssignees || []).includes(task.assignee);
    const isClientAssigned = task.assignee !== 'Sphynx Task' && !is3rdParty;

    // Ensure driveFiles array exists (with fallback to legacy single driveFileUrl if present)
    const attachedFiles = task.driveFiles || (task.driveFileUrl ? [{ name: task.driveFileName || 'Attached Drive File', url: task.driveFileUrl }] : []);

    const content = `
        <div style="padding: 24px; max-width: 920px; width: 100%;" onclick="event.stopPropagation()">
            <div class="modal-header" style="display:flex; justify-content:space-between; align-items:center; border-bottom: 1px solid var(--line); padding-bottom: 14px; margin-bottom: 20px;">
                <div style="display:flex; align-items:center; gap:10px; flex:1; min-width:0;">
                    <i data-lucide="check-square" style="width:22px;height:22px;color:var(--accent); flex-shrink:0;"></i>
                    <input type="text" class="modal-input" id="task-title-input-${task.id}"
                           value="${esc(task.title || task.name || '')}"
                           style="font-size:18px; font-weight:bold; border:none; background:transparent; padding:2px 4px; width:100%;"
                           onblur="OL.updateTaskTitle('${client?.id}', '${task.id}', this.value)"
                           onkeydown="if(event.key==='Enter'){ this.blur(); }">
                </div>
                <div style="display:flex; align-items:center; gap:8px;">
                    <button class="btn tiny soft" onclick="OL.deleteTask('${client?.id}', '${task.id}')" style="color:#ef4444; font-weight:bold; display:flex; align-items:center; gap:4px;" title="Delete Task">
                        <i data-lucide="trash-2" style="width:14px;height:14px;"></i> Delete
                    </button>
<button class="btn tiny soft" onclick="OL.openContextCompose({ kind: 'task', clientId: '${client?.id}', id: '${task.id}' })" title="New email about this task (opens docked; this window stays open)" style="flex-shrink:0;">Email</button>
                                        <button class="btn tiny soft" onclick="OL.closeModal()" style="font-weight:bold; font-size:14px; flex-shrink:0;">✕</button>
                </div>
            </div>

            ${typeof OL.renderTaskErrorBanner === 'function' ? OL.renderTaskErrorBanner(task) : ''}
            ${OL.renderTaskParentRequestBanner(client, task)}

            <div class="modal-body" style="display:grid; grid-template-columns: 1.6fr 1fr; gap:24px; align-items:start; max-height:none; overflow:visible;">
                <div style="min-width:0;">
                    
                    <!-- REARRANGED HEADER TAGS -->
                    <div style="display:flex; flex-direction:column; gap:8px; margin-bottom: 20px;">
                        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                            <span class="client-link-badge pill tiny soft" style="font-weight:600; display:inline-flex; align-items:center; gap:4px; cursor:pointer;"
                                  onclick="OL.closeModal(); OL.navigateToClientProject('${client?.id}')" title="Jump to Workspace">
                                <i data-lucide="folder" style="width:12px;height:12px; pointer-events:none;"></i> ${esc(client?.meta?.name || 'Workspace')}
                            </span>
                        </div>

                        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                            <span class="pill tiny accent" style="font-weight:bold; cursor:pointer; display:inline-flex; align-items:center; gap:4px;"
                                  onclick="OL.openEditTaskStatusQuickDropdown(event, '${client?.id}', '${task.id}')">
                                <i data-lucide="pencil" style="width:10px;height:10px;"></i> Status: ${esc(task.status || 'Pending Sphynx Action')}
                            </span>
                            <span class="pill tiny soft" style="font-weight:bold; cursor:pointer; display:inline-flex; align-items:center; gap:4px; color:${is3rdParty ? '#38bdf8' : (isClientAssigned ? '#fbbf24' : 'var(--accent)')}"
                                  onclick="OL.openEditTaskAssigneeDropdown(event, '${client?.id}', '${task.id}')">
                                <i data-lucide="pencil" style="width:10px;height:10px;"></i> Assignee${taskAssignees(task).length > 1 ? 's' : ''}: ${esc(taskAssignees(task).join(', ') || 'Sphynx Task')}
                            </span>
                        </div>
                    </div>

                    <!-- CONVERT DELIVERABLE SECTION -->
                    <div style="margin-bottom: 20px; background: rgba(255,255,255,0.02); padding: 12px 14px; border-radius: 6px; border:1px solid var(--line); display:flex; flex-direction:column; gap:10px;">
                        <div>
                            <strong class="tiny muted uppercase" style="display:block;">Convert Deliverable:</strong>
                            <span class="tiny dim" style="display:block; margin-top:2px;">Transform this task into an SOP asset or request client input.</span>
                        </div>
                        <div style="display:flex; gap:8px;">
                            <button class="btn tiny soft" onclick="OL.convertTaskToResource('${client?.id}', '${task.id}')" style="display:inline-flex; align-items:center; gap:4px;">
                                <i data-lucide="workflow" style="width:11px;height:11px;color:var(--accent);"></i> To Resource
                            </button>
                            <button class="btn tiny soft" onclick="OL.convertTaskToRequirement('${client?.id}', '${task.id}')" style="display:inline-flex; align-items:center; gap:4px;">
                                <i data-lucide="help-circle" style="width:11px;height:11px;color:var(--accent);"></i> To Client Request
                            </button>
                        </div>
                    </div>

                    <!-- DELIVERABLE DETAILS, DESCRIPTION & MULTI-FILE DRIVE ATTACHMENTS -->
                    <div style="margin-bottom: 20px; background: rgba(255,255,255,0.02); padding: 14px; border-radius: 6px; border:1px solid var(--line);">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                            <label class="bold tiny uppercase muted" style="margin:0;">Deliverable Details & Description:</label>
                            
                            <!-- UPLOAD BUTTON (ALWAYS ACCEPTS NEW FILES) -->
                            <label class="btn tiny soft" style="cursor:pointer; display:inline-flex; align-items:left; gap:4px; font-size:10px;">
                                <i data-lucide="upload-cloud" style="width:11px;height:11px;color:var(--accent);"></i> Upload File to Drive
                                <input type="file" style="display:none;" onchange="OL.uploadTaskFile('${client?.id}', '${task.id}', this.files[0], ''); this.value='';">
                            </label>
                        </div>
                        
                        ${OL.renderRichTextField({
                            id: `task-desc-${task.id}`,
                            html: OL.richHtmlFor(task.descriptionHtml, task.description),
                            placeholder: 'Add deliverable details / notes for this task...',
                            onBlur: `OL.updateTaskDescriptionRich('${client?.id}', '${task.id}', this.innerHTML)`
                        })}

                        <!-- LIST OF ALL ATTACHED DRIVE FILES: newest version of each file first, earlier versions in its history -->
                        <div id="task-files-${task.id}">${OL.renderTaskFilesHTML(client?.id, task)}</div>
                    </div>

                    ${typeof OL.renderTaskSlotsHTML === 'function' ? OL.renderTaskSlotsHTML(client?.id, task) : ''}

                    <div style="margin-bottom: 20px; background: rgba(255,255,255,0.02); padding: 14px; border-radius: 6px; border:1px solid var(--line);">
                        <label class="bold tiny uppercase muted" style="display:block; margin-bottom:8px;">
                            <i data-lucide="book-open" style="width:12px;height:12px;vertical-align:sub;"></i> Linked How-To Guides
                        </label>
                         ${(task.howToIds && task.howToIds.length) ? `
                            <div style="display:grid; gap:8px; margin-bottom:10px;">
                                ${task.howToIds.map(htId => {
                                    const guide = OL.findGuide ? OL.findGuide(htId, client) : (state.master.howToLibrary || []).find(g => g.id === htId);
                                    if (!guide) return '';
                                    // Internal-only guides show to the team, but never on the client's side, even if linked.
                                    if (window.IS_GUEST === true && OL.isGuideVisibleInProject && !OL.isGuideVisibleInProject(guide, client)) return '';
                                    const textBlock = (guide.blocks || []).find(b => b.type === 'text');
                                    const preview = textBlock?.data?.html ? textBlock.data.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
                                    return `
                                        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; padding:8px 10px; background:rgba(255,255,255,0.02); border:1px solid var(--line); border-radius:6px; cursor:pointer;" onclick="OL.openGuideEditor('${guide.id}')">
                                            <div style="min-width:0; overflow:hidden;">
                                                <strong class="tiny">${esc(guide.name)}</strong>
                                                ${preview ? `<div class="tiny muted" style="margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(preview.slice(0, 140))}</div>` : ''}
                                            </div>
                                            <button class="btn tiny soft" style="flex-shrink:0;" title="Unlink" onclick="event.stopPropagation(); OL.toggleTaskHowTo(event, '${task.id}', '${guide.id}', false, '${client?.id}');">✕</button>
                                        </div>
                                    `;
                                }).join('')}
                            </div>
                        ` : ''}
                        <input type="text" class="modal-input tiny" placeholder="Search guides to link..." oninput="OL.filterTaskHowToSearch('${task.id}', this.value, false, '${client?.id}')">
                        <div id="task-howto-results" style="max-height:140px; overflow:auto; margin-top:4px;"></div>
                    </div>

                    ${typeof OL.renderTaskSharedProjects === 'function' ? OL.renderTaskSharedProjects(task, client?.id) : ''}
                    <div style="display:grid; grid-template-columns: repeat(2, 1fr); gap: 12px; margin-bottom: 20px; background:rgba(0,0,0,0.15); padding:14px; border-radius:6px; border:1px solid var(--line);" class="tiny">
                        ${OL.taskIsDueless(task, client) ? `
                        <div title="The client follow-up chases client tasks, so they don't need a date">
                            <strong class="muted">Due Date:</strong> <span class="muted">Not needed: the follow-up task chases this</span>
                        </div>` : `
                        <div style="cursor:pointer;" onclick="OL.openDueDateDropdown(event, '${client?.id}', '${task.id}')">
                            <strong class="muted">Due Date:</strong> ${task.dueDate ? OL.formatDayKey(OL.localDayKey(task.dueDate), {}) : (task.dueRelativeTo ? 'Relative (see below)' : 'Unscheduled')}
                            <i data-lucide="pencil" style="width:10px;height:10px; opacity:0.5; margin-left:4px;"></i>
                        </div>`}
                        <div>
                            <strong class="muted">Repeats:</strong>
                            <select class="modal-input tiny" style="width:auto; display:inline-block; padding:2px 6px;" onchange="OL.onTaskRecurrenceSelect('${client?.id}', '${task.id}', this.value)">
                                ${Object.entries(OL.RECURRENCE_PRESETS || {}).map(([k, p]) => `<option value="${k}" ${OL.recurrencePresetKey(task.recurrence) === k ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
                                ${OL.recurrencePresetKey(task.recurrence) === 'custom' ? `<option value="custom" selected>${esc(OL.describeRecurrence(task.recurrence))}</option>` : '<option value="custom">Custom...</option>'}
                            </select>
                            ${OL.recurrencePresetKey(task.recurrence) === 'custom' ? `<a href="#" class="tiny" style="margin-left:6px;" onclick="event.preventDefault(); OL.toggleCustomRecurrence('${task.id}')">Edit</a>` : ''}
                            <div id="rec-custom-${task.id}" style="display:none; margin-top:6px; padding:8px; border:1px solid var(--line); border-radius:6px;">
                                ${(() => {
                                    const r = task.recurrence || {};
                                    const endKind = r.count ? 'count' : r.until ? 'date' : 'never';
                                    const sel = new Set((r.days || []).map(Number));
                                    return `
                                <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap;">
                                    <span class="tiny muted">Every</span>
                                    <input type="number" min="1" max="365" step="1" id="rec-n-${task.id}" class="modal-input tiny" style="width:64px;" value="${Number(r.interval) || 1}">
                                    <select id="rec-f-${task.id}" class="modal-input tiny" style="width:auto;">
                                        ${[['daily', 'day(s)'], ['weekdays', 'weekday(s)'], ['weekly', 'week(s)'], ['monthly', 'month(s)'], ['yearly', 'year(s)']].map(([v, l]) => `<option value="${v}" ${(r.freq || 'weekly') === v ? 'selected' : ''}>${l}</option>`).join('')}
                                    </select>
                                </div>
                                <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-top:6px;">
                                    <select id="rec-m-${task.id}" class="modal-input tiny" style="width:auto;" title="Only on: weekly repeats land on the checked days. Not on: those days are skipped.">
                                        <option value="include" ${r.dayMode !== 'exclude' ? 'selected' : ''}>Only on</option>
                                        <option value="exclude" ${r.dayMode === 'exclude' ? 'selected' : ''}>Not on</option>
                                    </select>
                                    ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((n, d) => `<label class="tiny" style="display:inline-flex; gap:2px; align-items:center; cursor:pointer;"><input type="checkbox" class="rec-d-${task.id}" value="${d}" ${sel.has(d) ? 'checked' : ''}>${n}</label>`).join('')}
                                    <span class="tiny muted">(leave all unchecked for any day)</span>
                                </div>
                                <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; margin-top:6px;">
                                    <span class="tiny muted">Ends</span>
                                    <select id="rec-e-${task.id}" class="modal-input tiny" style="width:auto;" onchange="OL.syncCustomRecurrenceEnd('${task.id}')">
                                        <option value="never" ${endKind === 'never' ? 'selected' : ''}>Never</option>
                                        <option value="date" ${endKind === 'date' ? 'selected' : ''}>On date</option>
                                        <option value="count" ${endKind === 'count' ? 'selected' : ''}>After number of times</option>
                                    </select>
                                    <input type="date" id="rec-u-${task.id}" class="modal-input tiny" style="width:auto; display:${endKind === 'date' ? 'inline-block' : 'none'};" value="${esc(String(r.until || '').slice(0, 10))}">
                                    <span id="rec-c-wrap-${task.id}" style="display:${endKind === 'count' ? 'inline-flex' : 'none'}; gap:4px; align-items:center;">
                                        <input type="number" min="2" max="999" step="1" id="rec-c-${task.id}" class="modal-input tiny" style="width:64px;" value="${Number(r.count) || 5}">
                                        <span class="tiny muted">times, counting this task</span>
                                    </span>
                                    <button type="button" class="btn tiny primary" style="margin-left:auto;" onclick="OL.applyCustomRecurrence('${client?.id}', '${task.id}')">Apply</button>
                                </div>`;
                                })()}
                            </div>
                            ${task.recurrence?.freq ? `<div class="tiny muted" style="margin-top:3px;">Next one is created when this is closed${task.dueDate ? `, due ${esc(OL.formatDayKey(OL.nextRecurrenceDueDate(OL.localDayKey(task.dueDate), task.recurrence, OL.localDateStr())))}` : ''}.</div>` : ''}
                        </div>
                        ${task.autoRolls?.length ? (() => { const r = task.autoRolls[task.autoRolls.length - 1]; return `<div class="tiny muted" style="grid-column:1 / -1;">Moved automatically from ${esc(String(r.from || '').slice(0, 10))} to ${esc(String(r.to || '').slice(0, 10))}: that day reached the daily limit.</div>`; })() : ''}
                        <div title="How long this task will take. Counts toward the day's load in scheduling and the Calendar Availability view. Blank counts as the default: 0.25h for a follow-up task, 1h for anything else.">
                            <strong class="muted">Est. hours:</strong>
                            <input type="number" min="0" step="0.05" class="modal-input tiny" style="width:70px; display:inline-block; padding:2px 6px;" value="${task.estimatedHours ?? ''}" placeholder="${taskEstimatedHours({ ...task, estimatedHours: null })}" onchange="OL.setTaskEstimate('${client?.id}', '${task.id}', this.value)">
                        </div>
                        <div><strong class="muted">Total Logged Time:</strong> <span style="color:var(--accent); font-weight:bold;">${Number(task.loggedHours || 0).toFixed(2)}h</span></div>
                        <div><strong class="muted">Deliverable Category:</strong> ${esc(task.category || 'General')}</div>
                        <div><strong class="muted">Task ID:</strong> <span class="monospace">${esc(task.id)}</span></div>
                        <div><strong class="muted">Task Created:</strong> ${task.createdAt && !isNaN(new Date(task.createdAt)) ? esc(new Date(task.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })) : 'Not recorded'}</div>
                        <div><strong class="muted">Created By:</strong> ${esc(creatorLabel(task))}</div>
                    </div>

                    ${OL.renderTaskTimeLogHTML ? OL.renderTaskTimeLogHTML(task) : ''}

                    ${OL.taskHistoryHtml ? OL.taskHistoryHtml(task, (OL.getSystemStatuses() || []).filter(s => s.isClosed).map(s => s.name)) : ''}

                    ${task.timeAuditNote ? `
                        <div style="margin-bottom: 20px; padding:10px; background:rgba(251, 191, 36, 0.08); border:1px solid #fbbf24; border-radius:6px;" class="tiny">
                            <strong>Retroactive Time Audit Note:</strong> ${esc(task.timeAuditNote)}
                        </div>
                    ` : ''}

                    ${OL.renderDependencySection ? OL.renderDependencySection(client?.id, 'task', task.id) : ''}
                    ${OL.renderRollupSection ? OL.renderRollupSection(client?.id, 'task', task.id) : ''}

                    <!-- LINKED EMAILS SECTION WITH ENFORCED CONSTRAINTS -->
                    <div style="margin-bottom: 20px; min-width: 0; width: 100%; overflow-x: hidden;">
                        <label class="bold tiny uppercase muted" style="display:block; margin-bottom:8px;">
                            <i data-lucide="mail" style="width:12px;height:12px;vertical-align:sub;"></i> Linked Emails
                        </label>
                        <div id="linked-emails-list" class="tiny muted" style="min-width:0; width:100%; box-sizing:border-box; overflow-x:hidden;">Loading…</div>
                    </div>

                    <div style="display:flex; justify-content:space-between; align-items:center; margin-top:20px; border-top:1px solid var(--line); padding-top:16px;">
                        <button class="btn tiny soft" onclick="OL.openEditTaskTimeModal('${client?.id}', '${task.id}')" style="display:inline-flex; align-items:center; gap:6px;">
                            <i data-lucide="pencil" style="width:12px;height:12px;"></i> Adjust Logged Time
                        </button>
                        <button class="btn primary tiny" onclick="OL.closeModal()" style="font-weight:bold;">Close Window</button>
                    </div>
                </div>

                <div id="task-comments-sidebar-${task.id}" style="border-left:1px solid var(--line); padding-left:20px; min-width:0;">
                    ${OL.renderTaskCommentsSidebarHTML(client, task)}
                </div>
            </div>
        </div>
    `;

    OL.showOverlayModal(content);
    OL.setComposeContext?.({ kind: 'task', clientId: client?.id, id: task.id });
    OL.loadLinkedEmailsForTask(task.id);
    if (OL.hydrateRollupSection) OL.hydrateRollupSection(client?.id, 'task', task.id);
    if (window.lucide) lucide.createIcons();
};

// -------------------------------------------------------------
// COMMENTS SIDEBAR — internal comments (task.comments, stored with the
// task) merged with any imported ClickUp comments (task.clickupComments,
// read-only, kept separate from the source data). Newest first.
// -------------------------------------------------------------
// ---- Task attachments with versions ------------------------------------------------------
// task.driveFiles = [{ id, name, url, addedAt, addedBy, group? }]. Files that share a name (or an explicit group, set by
// "Upload new version") are versions of one attachment: the newest is the current one and the rest are its history.
// "Remove" only takes the file off the task; the file stays in Drive.
OL._taskFiles = function(task, create = false) {
    if (!Array.isArray(task.driveFiles)) {
        const legacy = task.driveFileUrl ? [{ name: task.driveFileName || 'Attached Drive File', url: task.driveFileUrl }] : [];
        if (!create && !legacy.length) return [];
        task.driveFiles = legacy;
    }
    task.driveFiles.forEach((f) => { if (!f.id) f.id = uid(); });
    return task.driveFiles;
};

OL.groupTaskFiles = function(files) {
    const groups = new Map();
    (files || []).forEach((f, i) => {
        const key = f.group || String(f.name || '').trim().toLowerCase() || f.id;
        if (!groups.has(key)) groups.set(key, { key, versions: [] });
        groups.get(key).versions.push({ ...f, _order: i });
    });
    groups.forEach((g) => g.versions.sort((a, b) => (new Date(b.addedAt || 0) - new Date(a.addedAt || 0)) || (b._order - a._order)));
    return [...groups.values()].sort((a, b) => (new Date(b.versions[0].addedAt || 0) - new Date(a.versions[0].addedAt || 0)) || (b.versions[0]._order - a.versions[0]._order));
};

OL.renderTaskFilesHTML = function(clientId, task) {
    const files = OL._taskFiles(task);
    if (!files.length) return '';
    const groups = OL.groupTaskFiles(files);
    const when = (f) => f.addedAt ? new Date(f.addedAt).toLocaleDateString([], { dateStyle: 'medium' }) : '';
    const open = OL._openFileHistory || (OL._openFileHistory = {});
    const rm = (f) => `<button class="btn tiny soft" style="padding:2px 6px; color:#ef4444; flex-shrink:0;" title="Remove from this task (the file stays in Drive)" onclick="OL.removeTaskFile('${clientId}', '${task.id}', '${f.id}')"><i data-lucide="trash-2" style="width:11px;height:11px;"></i></button>`;
    const openBtn = (f) => `<a href="${esc(f.url)}" target="_blank" rel="noopener noreferrer" class="btn tiny primary" style="display:inline-flex; align-items:center; gap:4px; text-decoration:none; flex-shrink:0;"><i data-lucide="external-link" style="width:11px;height:11px;"></i> Open</a>`;
    return `
        <div style="margin-top:10px; padding-top:10px; border-top:1px dashed var(--line); display:flex; flex-direction:column; gap:6px;">
            <label class="bold tiny uppercase muted">Attached Drive Files (${groups.length}${files.length !== groups.length ? `, ${files.length} versions` : ''}):</label>
            ${groups.map((g) => {
                const cur = g.versions[0];
                const older = g.versions.slice(1);
                const isOpen = !!open[task.id + ':' + g.key];
                return `
                <div style="background:rgba(0,0,0,0.15); border-radius:4px; padding:6px 10px;">
                    <div style="display:flex; align-items:flex-start; gap:6px; margin-bottom:6px; min-width:0;">
                        <i data-lucide="file-text" style="width:14px;height:14px;color:var(--accent); flex-shrink:0; margin-top:2px;"></i>
                        <span class="tiny" style="font-weight:700; font-size:12px; overflow-wrap:anywhere; line-height:1.4;">${esc(cur.name)}</span>
                    </div>
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                        <div style="display:flex; align-items:center; gap:6px; min-width:0; flex-wrap:wrap;">
                            ${older.length ? `<span class="pill tiny soft" style="font-size:9px; flex-shrink:0;">v${g.versions.length}</span>` : ''}
                            <span class="tiny muted">${esc(when(cur))}${cur.addedBy ? ' · ' + esc(cur.addedBy) : ''}</span>
                        </div>
                        <div style="display:flex; gap:6px; align-items:center;">
                            <label class="btn tiny soft" style="cursor:pointer; font-size:10px; display:inline-flex; align-items:center; gap:4px; margin:0; white-space:nowrap;" title="Upload a new version of this file">
                                <i data-lucide="file-up" style="width:11px;height:11px;"></i> New version
                                <input type="file" style="display:none;" onchange="OL.uploadTaskFile('${clientId}', '${task.id}', this.files[0], '${esc(g.key)}'); this.value='';">
                            </label>
                            ${openBtn(cur)}${rm(cur)}
                        </div>
                    </div>
                    ${older.length ? `
                        <button class="btn tiny ghost" style="font-size:10px; margin-top:4px; padding:0 2px; display:inline-flex; align-items:center; gap:4px;" onclick="OL.toggleTaskFileHistory('${clientId}', '${task.id}', '${esc(g.key)}')">
                            <i data-lucide="${isOpen ? 'chevron-down' : 'chevron-right'}" style="width:11px;height:11px;"></i> ${older.length} earlier version${older.length === 1 ? '' : 's'}
                        </button>
                        ${isOpen ? `<div style="display:grid; gap:4px; margin-top:4px; padding-left:14px; border-left:2px solid var(--line);">
                            ${older.map((f, i) => `
                                <div style="opacity:0.85;">
                                    <div class="tiny" style="font-weight:700; overflow-wrap:anywhere; line-height:1.4;">${esc(f.name)}</div>
                                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-top:3px;">
                                        <span class="tiny muted"><span class="pill tiny soft" style="font-size:9px;">v${older.length - i}</span> ${esc(when(f))}${f.addedBy ? ' · ' + esc(f.addedBy) : ''}</span>
                                        <span style="display:flex; gap:6px;">${openBtn(f)}${rm(f)}</span>
                                    </div>
                                </div>`).join('')}
                        </div>` : ''}` : ''}
                </div>`;
            }).join('')}
        </div>`;
};

OL._refreshTaskFiles = function(clientId, taskId) {
    const client = state.clients?.[clientId];
    const task = client?.projectData?.clientTasks?.find((t) => String(t.id) === String(taskId));
    const box = document.getElementById(`task-files-${taskId}`);
    if (box && task) { box.innerHTML = OL.renderTaskFilesHTML(clientId, task); if (window.lucide) lucide.createIcons(); }
};

OL.toggleTaskFileHistory = function(clientId, taskId, key) {
    const k = taskId + ':' + key;
    OL._openFileHistory = OL._openFileHistory || {};
    OL._openFileHistory[k] = !OL._openFileHistory[k];
    OL._refreshTaskFiles(clientId, taskId);
};

// groupKey '' = a plain upload (becomes a new version automatically if a file with the same name is already attached).
OL.uploadTaskFile = async function(clientId, taskId, file, groupKey) {
    if (!file) return;
    const res = await OL.uploadFileToDrive(clientId, file, 'Task Attachments');
    if (!res?.webViewLink) return;
    const author = (OL.getCurrentUserName ? OL.getCurrentUserName() : '') || '';
    await updateAndSync(() => {
        const task = state.clients?.[clientId]?.projectData?.clientTasks?.find((t) => String(t.id) === String(taskId));
        if (!task) return;
        const files = OL._taskFiles(task, true);
        const entry = { id: uid(), name: file.name, url: res.webViewLink, addedAt: new Date().toISOString(), addedBy: author };
        if (groupKey) entry.group = groupKey;
        files.push(entry);
    }, clientId);
    OL._refreshTaskFiles(clientId, taskId);
};

OL.removeTaskFile = async function(clientId, taskId, fileId) {
    if (!confirm('Remove this file from the task? It stays in Drive.')) return;
    await updateAndSync(() => {
        const task = state.clients?.[clientId]?.projectData?.clientTasks?.find((t) => String(t.id) === String(taskId));
        if (!task) return;
        const files = OL._taskFiles(task, true);
        task.driveFiles = files.filter((f) => f.id !== fileId);
        if (!task.driveFiles.length) { delete task.driveFileUrl; delete task.driveFileName; }   // the old single-file fields would bring it back
    }, clientId);
    OL._refreshTaskFiles(clientId, taskId);
};

// ---- Comment hosts and client visibility -------------------------------------------------
// The same comment box serves tasks, requests (scoping lines) and resources. The comment functions below find the
// record that owns the comments by id instead of assuming it is a task.
// Each comment can carry clientVisible: true ("Client can view"). A client login sees only those comments plus the ones
// the client wrote themselves (byClient). Staff see everything.
OL.isClientViewer = function() {
    return window.IS_GUEST === true && !!state.loginClientId && !state.loginIsPartner;
};

OL.commentsForViewer = function(list) {
    const all = Array.isArray(list) ? list : [];
    return OL.isClientViewer() ? all.filter(c => c && (c.clientVisible === true || c.isClientFacing === true || c.byClient === true)) : all;
};

OL._findCommentHost = function(clientOrId, id) {
    const client = (clientOrId && typeof clientOrId === 'object') ? clientOrId : state.clients?.[clientOrId];
    const pd = client?.projectData;
    const same = (x) => x && (String(x.id) === String(id) || (x.key !== undefined && String(x.key) === String(id)));
    let host = (pd?.clientTasks || []).find(same)
        || (pd?.scopingSheets || []).flatMap(sh => sh?.lineItems || []).find(same)
        || (pd?.clientRequests || []).find(same)
        || (pd?.localResources || []).find(same)
        || (state.master?.resources || []).find(same)
        || null;
    // Comments written before resources shared this box have no id and use "timestamp" / "isClientFacing".
    if (host && Array.isArray(host.comments)) {
        host.comments.forEach(c => {
            if (!c.id) c.id = uid();
            if (!c.date && c.timestamp) c.date = c.timestamp;
            if (c.isClientFacing && c.clientVisible === undefined) c.clientVisible = true;
        });
    }
    return host;
};

OL.toggleCommentClientVisible = function(clientId, hostId, commentId, checked) {
    updateAndSync(() => {
        const host = OL._findCommentHost(clientId, hostId);
        const comment = host?.comments?.find(c => c.id === commentId);
        if (comment) { comment.clientVisible = !!checked; if (!checked) delete comment.isClientFacing; }
    }, clientId);
    OL._refreshCommentSidebar(clientId, hostId);
};

OL._refreshCommentSidebar = function(clientId, hostId) {
    const client = state.clients?.[clientId];
    const host = OL._findCommentHost(client, hostId);
    const sidebar = document.getElementById(`task-comments-sidebar-${hostId}`);
    if (sidebar && host) {
        sidebar.innerHTML = OL.renderTaskCommentsSidebarHTML(client, host);
        if (window.lucide) lucide.createIcons();
    }
};

OL.renderTaskCommentsSidebarHTML = function(client, task) {
    const clientViewer = OL.isClientViewer();
    const internal = OL.commentsForViewer(task.comments || []).map(c => ({ ...c, _source: 'internal' }));
    const imported = clientViewer ? [] : (task.clickupComments || []).map(c => ({ ...c, _source: 'clickup' }));
    const all = [...internal, ...imported].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0));

    let parentLinkHTML = '';
    if (task.parentResourceId) {
        const res = client?.projectData?.localResources?.find(r => r.id === task.parentResourceId);
        if (res) {
            parentLinkHTML = `<div class="tiny muted" style="margin-bottom:8px; cursor:pointer;" onclick="OL.closeModal(); OL.openResourceModal('${res.id}')"><i data-lucide="corner-left-up" style="width:10px;height:10px;vertical-align:sub;"></i> Part of resource <strong>${esc(res.name)}</strong> — comments here also show on its thread</div>`;
        }
    } else if (task.parentEventId) {
        const evt = OL._taskParentEventCache?.[task.parentEventId];
        parentLinkHTML = `<div class="tiny muted" style="margin-bottom:8px; cursor:pointer;" onclick="OL.closeModal(); OL.openCalendarEventModal('${task.parentEventId}')"><i data-lucide="corner-left-up" style="width:10px;height:10px;vertical-align:sub;"></i> Part of event <strong>${esc(evt ? evt.title : 'event')}</strong> — comments here also show on its thread</div>`;
        if (task.meetingSummaryEventId) {
            parentLinkHTML += `<button class="btn tiny primary" style="margin-bottom:8px;" onclick="OL.closeModal(); OL.openMeetingSummaryEmail('${task.meetingSummaryEventId}')">Prepare summary email</button>`;
        }
    }

    if (task.requestLineItemId && typeof OL.renderRequestTagHTML === 'function') {
        parentLinkHTML += `<div style="margin-bottom:8px;">${OL.renderRequestTagHTML({ ...task, clientId: client?.id || task.clientId })}</div>`;
        if (typeof OL.taskPhaseSelectHtml === 'function') parentLinkHTML += OL.taskPhaseSelectHtml(client, task);
    }

    if (task.reviewNotifyKey) {
        parentLinkHTML += `<button class="btn tiny primary" style="margin-bottom:8px;" onclick="OL.closeModal(); OL.openReviewNotification('${task.reviewNotifyKey}', '${client?.id || ''}')">Open the notification</button>`;
    }

    if (task.testRunId) {
        parentLinkHTML += `<button class="btn tiny primary" style="margin-bottom:8px;" onclick="OL.closeModal(); OL.openTestRun('${task.testRunId}', '${client?.id || ''}')">Open checklist</button>`;
    }

    return `
        <label class="bold tiny uppercase muted" style="display:block; margin-bottom:8px;">
            <i data-lucide="message-square" style="width:12px;height:12px;vertical-align:sub;"></i> Comments
        </label>
        ${parentLinkHTML}

        <div style="display:flex; flex-direction:column; gap:0; margin-bottom:12px; position:relative;">
            <div class="tiny muted" style="margin-bottom:6px;">Posting as <strong>${esc(OL.getCurrentUserName ? OL.getCurrentUserName() : 'Sphynx Team')}</strong></div>
            
            <!-- Toolbar -->
            <div style="display:flex; align-items:center; gap:2px; background:rgba(0,0,0,0.2); padding:4px 6px; border:1px solid var(--line); border-bottom:none; border-radius:6px 6px 0 0;">
                <button type="button" class="btn tiny soft" style="padding:2px 6px; font-weight:bold;" title="Bold" onmousedown="event.preventDefault()" onclick="OL.execCommentCommand('bold')">B</button>
                <button type="button" class="btn tiny soft" style="padding:2px 6px; font-style:italic;" title="Italic" onmousedown="event.preventDefault()" onclick="OL.execCommentCommand('italic')">I</button>
                <button type="button" class="btn tiny soft" style="padding:2px 6px;" title="Bullet List" onmousedown="event.preventDefault()" onclick="OL.execCommentCommand('insertUnorderedList')">• List</button>
                <button type="button" class="btn tiny soft" style="padding:2px 6px;" title="Numbered List" onmousedown="event.preventDefault()" onclick="OL.execCommentCommand('insertOrderedList')">1. List</button>
                <button type="button" class="btn tiny soft" style="padding:2px 6px; display:inline-flex; align-items:center;" title="Outdent bullet" onmousedown="event.preventDefault()" onclick="OL.execCommentCommand('outdent')"><i data-lucide="indent-decrease" style="width:12px;height:12px;"></i></button>
                <button type="button" class="btn tiny soft" style="padding:2px 6px; display:inline-flex; align-items:center;" title="Indent bullet" onmousedown="event.preventDefault()" onclick="OL.execCommentCommand('indent')"><i data-lucide="indent-increase" style="width:12px;height:12px;"></i></button>
                <button type="button" class="btn tiny soft" style="padding:2px 6px; display:inline-flex; align-items:center;" title="Insert Link" onmousedown="event.preventDefault()" onclick="OL.toggleInlineLinkPopover('${task.id}')">
                    <i data-lucide="link" style="width:12px;height:12px;"></i>
                </button>
            </div>

            <!-- Inline Link Input Popover -->
            <div id="inline-link-popover-${task.id}" style="display:none; padding:6px; background:var(--bg-card-header, #0f172a); border:1px solid var(--line); border-bottom:none; gap:6px; align-items:center;">
                <input type="url" id="inline-link-input-${task.id}" class="modal-input tiny" placeholder="Paste URL (e.g. https://...)" style="flex:1;" onkeydown="OL.handleInlineLinkKeydown(event, '${task.id}')">
                <button type="button" class="btn tiny primary" style="padding:2px 8px;" onclick="OL.applyInlineLink('${task.id}')">Apply</button>
                <button type="button" class="btn tiny soft" style="padding:2px 6px;" onclick="OL.hideInlineLinkPopover('${task.id}')">✕</button>
            </div>

            <!-- Editor Box -->
            <div id="task-comment-editor-${task.id}" 
                 contenteditable="true" 
                 class="modal-input tiny" 
                 style="min-height:70px; max-height:160px; overflow-y:auto; border-radius:0 0 6px 6px; 
                 background:var(--bg-card, #1e293b); padding:8px; line-height:1.4; text-align:left;"
                 placeholder="Add a comment... use @ to tag someone"
                 oninput="OL.handleCommentMentionInput(this, '${task.id}')"
                 onkeydown="OL.handleCommentMentionKeydown(event, '${task.id}')"></div>

            <div id="comment-mention-dropdown-${task.id}"></div>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; margin-top:6px;">
                ${clientViewer ? '<span></span>' : `
                <label class="tiny" style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;" title="Clients see this comment in their view. Comments left unchecked stay internal.">
                    <input type="checkbox" id="task-comment-client-${task.id}" style="margin:0; cursor:pointer;"> Client can view
                </label>`}
                <button class="btn tiny primary" onclick="OL.addTaskComment('${client?.id}', '${task.id}')">
                    <i data-lucide="send" style="width:12px;height:12px;"></i> Post
                </button>
            </div>
        </div>

        <div style="display:grid; gap:8px; max-height:420px; overflow:auto;">
            ${all.length ? all.map(c => {
                const isEditing = OL._editingTaskCommentId === c.id;
                const isEditable = c._source === 'internal';

                if (isEditing) {
                    return `
                    <div style="background: rgba(255,255,255,0.02); padding:10px; border-radius:6px; border:1px solid var(--accent);">
                        <div class="tiny muted bold" style="margin-bottom:4px;">Editing comment</div>
                        <div id="task-comment-edit-editor-${c.id}" contenteditable="true" class="modal-input tiny"
                             style="min-height:60px; max-height:200px; overflow-y:auto; padding:6px; line-height:1.4; 
                             background:var(--bg-card, #1e293b); text-align:left;">${c.html || esc(c.text || '')}</div>
                        <div style="display:flex; justify-content:flex-end; gap:6px; margin-top:6px;">
                            <button class="btn tiny soft" onclick="OL.cancelEditTaskComment('${client?.id}', '${task.id}')">Cancel</button>
                            <button class="btn tiny primary" onclick="OL.saveEditedTaskComment('${client?.id}', '${task.id}', '${c.id}')">Save</button>
                        </div>
                    </div>
                    `;
                }

                const currentUserName = OL.getCurrentUserName ? OL.getCurrentUserName() : 'Sphynx Team';
                const isMentioned = (c.mentions || []).some(m => m.name === currentUserName);
                const alreadyViewed = (c.viewedBy || []).some(v => v.name === currentUserName);
                const viewedNames = (c.viewedBy || []).map(v => v.name);

                return `
                <div style="background: rgba(255,255,255,0.02); padding:10px; border-radius:6px; border:1px solid var(--line);">
                    <!-- COMMENT HEADER: Author on Line 1, Date & Actions on Line 2 -->
                    <div class="tiny muted bold" style="margin-bottom:6px;">
                        <div style="font-size:12px; color:var(--text-main, #f8fafc); font-weight:700;">
                            ${esc(c.author || 'Unknown')}${c._source === 'clickup' ? ' <span class="pill tiny soft" style="font-size:9px; margin-left:4px;">ClickUp</span>' : ''}${c.editedDate ? ' <span class="tiny muted" style="font-style:italic; font-weight:normal;">(edited)</span>' : ''}
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:2px; font-weight:normal; opacity:0.8;">
                            <span>${c.date ? esc(new Date(c.date).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })) : ''}</span>
                            ${isEditable ? `
                                <div style="display:flex; gap:4px; align-items:center;">
                                    ${clientViewer ? '' : (c.byClient
                                        ? `<span class="pill tiny soft" style="font-size:9px;" title="Written by the client">Client</span>`
                                        : `<button class="btn tiny ${c.clientVisible ? 'primary' : 'soft'}" style="padding:2px 4px;" aria-label="${c.clientVisible ? 'Clients can view this comment' : 'Internal only'}" title="${c.clientVisible ? 'Clients can see this comment. Click to make it internal.' : 'Internal only. Click to let clients see this comment.'}" onclick="OL.toggleCommentClientVisible('${client?.id}', '${task.id}', '${c.id}', ${!c.clientVisible})"><i data-lucide="${c.clientVisible ? 'eye' : 'eye-off'}" style="width:10px;height:10px;"></i></button>`)}
                                    <button class="btn tiny soft" style="padding:2px 4px;" title="Edit comment" onclick="OL.startEditTaskComment('${client?.id}', '${task.id}', '${c.id}')"><i data-lucide="pencil" style="width:10px;height:10px;"></i></button>
                                    <button class="btn tiny soft" style="padding:2px 4px; color:#ef4444;" title="Delete comment" onclick="OL.deleteTaskComment('${client?.id}', '${task.id}', '${c.id}')"><i data-lucide="trash-2" style="width:10px;height:10px;"></i></button>
                                </div>
                            ` : ''}
                        </div>
                    </div>
                    <div class="tiny" style="line-height:1.5; overflow-wrap:break-word;">${OL.renderCommentTextWithMentions(c.text, c.html)}</div>
                    ${isMentioned && !alreadyViewed ? `
                        <label class="tiny" style="display:flex; align-items:center; gap:5px; margin-top:6px; cursor:pointer; color:var(--accent);">
                            <input type="checkbox" onclick="OL.markTaskCommentViewed('${client?.id}', '${task.id}', '${c.id}')" style="cursor:pointer; margin:0;">
                            You were tagged — mark as viewed
                        </label>
                    ` : ''}
                    ${viewedNames.length ? `
                        <div class="tiny muted" style="margin-top:4px; font-style:italic;">${esc(viewedNames.join(', '))} ${viewedNames.length > 1 ? 'viewed' : 'viewed'} this comment</div>
                    ` : ''}
                </div>
                `;
            }).join('') : `<div class="tiny muted">No comments yet.</div>`}
        </div>
    `;
};

// Stores text selection range per task so prompt-less linking works reliably
OL._savedCommentSelections = {};

OL.toggleInlineLinkPopover = function(taskId) {
    const popover = document.getElementById(`inline-link-popover-${taskId}`);
    const input = document.getElementById(`inline-link-input-${taskId}`);
    const editor = document.getElementById(`task-comment-editor-${taskId}`);
    if (!popover || !input || !editor) return;

    if (popover.style.display === 'flex') {
        OL.hideInlineLinkPopover(taskId);
        return;
    }

    // Ensure editor maintains focus and clone the selection
    editor.focus();
    const selection = window.getSelection();
    if (selection.rangeCount > 0) {
        OL._savedCommentSelections[taskId] = selection.getRangeAt(0).cloneRange();
    }

    popover.style.display = 'flex';
    input.value = '';
    setTimeout(() => input.focus(), 50);
};

OL.hideInlineLinkPopover = function(taskId) {
    const popover = document.getElementById(`inline-link-popover-${taskId}`);
    if (popover) popover.style.display = 'none';
    delete OL._savedCommentSelections[taskId];
};

OL.handleInlineLinkKeydown = function(event, taskId) {
    // Stop event propagation so app.js global keydown listeners don't blur/close
    event.stopPropagation();

    if (event.key === 'Enter') {
        event.preventDefault();
        OL.applyInlineLink(taskId);
    } else if (event.key === 'Escape') {
        event.preventDefault();
        OL.hideInlineLinkPopover(taskId);
    }
};

OL.applyInlineLink = function(taskId) {
    const input = document.getElementById(`inline-link-input-${taskId}`);
    const editor = document.getElementById(`task-comment-editor-${taskId}`);
    if (!input || !editor) return;

    let url = input.value.trim();
    if (!url) {
        OL.hideInlineLinkPopover(taskId);
        return;
    }

    if (!/^https?:\/\//i.test(url)) {
        url = `https://${url}`;
    }

    editor.focus();
    const selection = window.getSelection();
    selection.removeAllRanges();

    const range = OL._savedCommentSelections[taskId];
    if (range) {
        selection.addRange(range);
    }

    // If text was selected, format it as a link.
    // If no text was selected, insert the raw URL as an anchor element.
    if (selection.toString().length > 0) {
        document.execCommand('createLink', false, url);
    } else {
        const a = document.createElement('a');
        a.href = url;
        a.textContent = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        
        if (range) {
            range.insertNode(a);
        } else {
            editor.appendChild(a);
        }
    }

    OL.hideInlineLinkPopover(taskId);
};

// -------------------------------------------------------------
// @MENTIONS — tag a Sphynx team member in a comment. Typing "@" opens a
// small dropdown of roster names filtered as you keep typing; picking one
// (click or Enter/Tab) inserts "@Full Name " at the cursor. On post, the
// final text is scanned against the roster to record structured mentions
// (comment.mentions = [{id, name}]) — that's what the dashboard and Task
// Manager use to surface "tasks where you were tagged" and what renders
// the highlighted @Name styling in the comment thread.
// -------------------------------------------------------------
OL.getMentionRoster = function() {
    return (state.master?.sphynxTeam || []).map(m => ({ id: m.id, name: m.name })).filter(m => m.name);
};

// Finds an in-progress "@partial" right before the cursor, if any.
OL._findMentionQuery = function(text, caretPos) {
    const upToCaret = text.slice(0, caretPos);
    const at = upToCaret.lastIndexOf('@');
    if (at === -1) return null;
    const between = upToCaret.slice(at + 1);
    if (/[\n@]/.test(between)) return null; // a newline or another @ closes the mention attempt
    if (between.length > 40) return null; // way too long to still be a name — give up
    return { start: at, query: between.toLowerCase() };
};

// The comment box is a contenteditable div, not a <textarea> — it has no
// .value/.selectionStart. These two helpers do the equivalent character-
// offset math against element.textContent using the Selection/Range APIs.
OL._getCaretOffset = function(element) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return 0;
    const range = sel.getRangeAt(0);
    if (!element.contains(range.startContainer)) return 0;
    const preRange = range.cloneRange();
    preRange.selectNodeContents(element);
    preRange.setEnd(range.endContainer, range.endOffset);
    return preRange.toString().length;
};

OL._setCaretOffset = function(element, offset) {
    const range = document.createRange();
    const sel = window.getSelection();
    let remaining = offset;
    let node = null;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, null);
    while (walker.nextNode()) {
        const len = walker.currentNode.length;
        if (remaining <= len) { node = walker.currentNode; break; }
        remaining -= len;
    }
    if (node) {
        range.setStart(node, remaining);
    } else {
        range.selectNodeContents(element);
        range.collapse(false);
    }
    if (node) range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    return range;
};

// Positioned with `position:fixed` from the editor's live screen rect rather
// than CSS `position:absolute`, because absolute positioning here nests
// inside .modal-body / .modal-box, both of which set overflow-y:auto /
// overflow:hidden — the list was getting silently clipped by that scroll
// box any time it had less than ~160px of room above the editor. `fixed`
// escapes that clipping entirely. It's re-anchored on every keystroke (via
// this function) and closed on modal scroll/resize so it never drifts from
// the editor it belongs to.
OL.handleCommentMentionInput = function(editor, taskId) {
    const dropdown = document.getElementById(`comment-mention-dropdown-${taskId}`);
    if (!dropdown) return;

    const match = OL._findMentionQuery(editor.textContent || '', OL._getCaretOffset(editor));
    if (!match) { dropdown.innerHTML = ''; OL._teardownMentionDropdownReposition(taskId); return; }

    const roster = OL.getMentionRoster().filter(m => m.name.toLowerCase().includes(match.query));
    if (!roster.length) { dropdown.innerHTML = ''; OL._teardownMentionDropdownReposition(taskId); return; }

    const rect = editor.getBoundingClientRect();

    dropdown.innerHTML = `
        <div style="position:fixed; z-index:2000; left:${rect.left}px; width:${rect.width}px; bottom:${window.innerHeight - rect.top + 4}px; background:var(--bg-card, #1e293b); border:1px solid var(--line); border-radius:6px; box-shadow:0 10px 25px -5px rgba(0,0,0,0.5); max-height:160px; overflow:auto;">
            ${roster.map((m, i) => `
                <div class="tiny mention-suggestion" data-idx="${i}"
                     style="padding:7px 10px; cursor:pointer; ${i === 0 ? 'background:rgba(var(--accent-rgb),0.12);' : ''}"
                     onmousedown="event.preventDefault(); OL.insertMention('${taskId}', '${esc(m.name)}', ${match.start})">
                    ${esc(m.name)}
                </div>
            `).join('')}
        </div>
    `;

    OL._setupMentionDropdownReposition(taskId, editor);
};

// Keeps the fixed-position dropdown glued to the editor while its scroll
// ancestor (.modal-body) scrolls, and closes it if the editor scrolls out
// of view or the window resizes. One listener pair per task, replaced
// (not stacked) on every call.
OL._setupMentionDropdownReposition = function(taskId, editor) {
    OL._teardownMentionDropdownReposition(taskId);
    const reposition = () => {
        const dropdown = document.getElementById(`comment-mention-dropdown-${taskId}`);
        const box = dropdown && dropdown.firstElementChild;
        if (!dropdown || !box || !document.body.contains(editor)) {
            OL._teardownMentionDropdownReposition(taskId);
            return;
        }
        const rect = editor.getBoundingClientRect();
        const modalBody = editor.closest('.modal-body');
        const modalRect = modalBody ? modalBody.getBoundingClientRect() : null;
        if (modalRect && (rect.bottom < modalRect.top || rect.top > modalRect.bottom)) {
            dropdown.innerHTML = '';
            OL._teardownMentionDropdownReposition(taskId);
            return;
        }
        box.style.left = rect.left + 'px';
        box.style.width = rect.width + 'px';
        box.style.bottom = (window.innerHeight - rect.top + 4) + 'px';
    };
    OL._mentionRepositionHandlers = OL._mentionRepositionHandlers || {};
    OL._mentionRepositionHandlers[taskId] = reposition;
    window.addEventListener('scroll', reposition, true);
    window.addEventListener('resize', reposition, true);
};

OL._teardownMentionDropdownReposition = function(taskId) {
    const handlers = OL._mentionRepositionHandlers;
    if (!handlers || !handlers[taskId]) return;
    window.removeEventListener('scroll', handlers[taskId], true);
    window.removeEventListener('resize', handlers[taskId], true);
    delete handlers[taskId];
};

OL.handleCommentMentionKeydown = function(event, taskId) {
    // Ctrl+Enter (Cmd+Enter on a Mac) posts the comment, the same as clicking Post. Works in task and event comment boxes.
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        let box = event.target;
        while (box && box !== document.body) {
            const post = box.querySelector && box.querySelector('button[onclick*="addTaskComment("], button[onclick*="addEventComment("]');
            if (post) { event.preventDefault(); post.click(); return; }
            box = box.parentElement;
        }
        return;
    }
    const dropdown = document.getElementById(`comment-mention-dropdown-${taskId}`);
    if (!dropdown || !dropdown.innerHTML.trim()) return;

    if (event.key === 'Escape') {
        dropdown.innerHTML = '';
        OL._teardownMentionDropdownReposition(taskId);
        return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
        const first = dropdown.querySelector('.mention-suggestion');
        if (first) {
            event.preventDefault();
            first.dispatchEvent(new Event('mousedown'));
        }
    }
};

OL.insertMention = function(taskId, name, atPosition) {
    const editor = document.getElementById(`task-comment-editor-${taskId}`);
    const dropdown = document.getElementById(`comment-mention-dropdown-${taskId}`);
    if (!editor) return;

    editor.focus();
    const caret = OL._getCaretOffset(editor);

    // Build a Range spanning the typed "@partial" text (atPosition..caret)
    // by placing the caret at each boundary and reading back where the
    // Selection API actually put it.
    const startRange = OL._setCaretOffset(editor, atPosition);
    const startContainer = startRange.startContainer, startOffset = startRange.startOffset;
    const endRange = OL._setCaretOffset(editor, caret);

    const replaceRange = document.createRange();
    replaceRange.setStart(startContainer, startOffset);
    replaceRange.setEnd(endRange.startContainer, endRange.startOffset);
    replaceRange.deleteContents();

    const insertion = document.createTextNode(`@${name} `);
    replaceRange.insertNode(insertion);

    const caretRange = document.createRange();
    caretRange.setStartAfter(insertion);
    caretRange.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(caretRange);

    if (dropdown) dropdown.innerHTML = '';
    OL._teardownMentionDropdownReposition(taskId);
};

// Wires the Bold/Italic/List/Link toolbar buttons to the comment editor.
// Buttons use onmousedown="event.preventDefault()" so clicking them doesn't
// blur the contenteditable div first (which would collapse the selection
// execCommand needs to act on).
OL.execCommentCommand = function(command) {
    if (command === 'createLink') {
        // 1. Save current selection before prompt() takes focus away
        const selection = window.getSelection();
        if (!selection.rangeCount) return;
        const range = selection.getRangeAt(0);

        const url = prompt('Link URL:');
        if (!url) return;

        // 2. Restore the saved selection
        selection.removeAllRanges();
        selection.addRange(range);

        // 3. Format link with protocol fallback
        const formattedUrl = url.match(/^https?:\/\//i) ? url : `https://${url}`;
        if (range.collapsed) {
            // Nothing highlighted: insert the address itself as the link text
            document.execCommand('insertHTML', false, `<a href="${esc(formattedUrl)}" target="_blank" rel="noopener noreferrer">${esc(formattedUrl)}</a>&nbsp;`);
        } else {
            document.execCommand('createLink', false, formattedUrl);
        }
        return;
    }
    document.execCommand(command, false, null);
};

// Strips a comment editor's HTML down to a small safe allowlist before it
// gets stored/rendered for other people. Unwraps (keeps the text/children
// of, but discards the tag itself) anything not on the list, and strips
// every attribute except a validated href on <a> — this is what lets the
// Bold/Italic/List/Link toolbar's output persist without also letting a
// paste from somewhere else smuggle in a <script>, an onerror handler, or
// a javascript: link.
OL._ALLOWED_COMMENT_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'UL', 'OL', 'LI', 'BR', 'A', 'DIV', 'SPAN', 'P']);
// Colors are allowed everywhere (a text color can't run anything). Images
// only when the caller asks for them ({ images: true }: the email message
// and signature), and only as an uploaded picture (data:image/png|jpeg|gif|
// webp;base64) or an https:// address.
OL._SAFE_COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+\s*)?\)|[a-z]{3,20})$/i;
// Text pasted from Outlook/Word/Gmail/etc. almost always carries an explicit near-black color on every run —
// the source's own "default" text color, not a deliberate choice. Kept as an inline style, it hardcodes black
// text that becomes unreadable in dark mode. Anything this dark is treated as "no color" instead, so it
// follows the app's own theme like untouched text does. A genuine deliberate color pick from the toolbar is
// essentially never this dark, so this doesn't take away the ability to actually choose black on purpose in
// any way that matters.
OL._isNearBlack = function(color) {
    const c = String(color || '').trim().toLowerCase();
    if (!c) return false;
    if (c === 'black' || c === '#000' || c === '#000000') return true;
    const hex = c.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
    if (hex) {
        const h = hex[1].length === 3 ? hex[1].split('').map((x) => x + x).join('') : hex[1];
        const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
        return r <= 30 && g <= 30 && b <= 30;
    }
    const rgb = c.match(/^rgba?\(\s*(\d+)\D+(\d+)\D+(\d+)/);
    if (rgb) return Number(rgb[1]) <= 30 && Number(rgb[2]) <= 30 && Number(rgb[3]) <= 30;
    return false;
};

OL._SAFE_IMG_SRC_RE = /^(data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+|https:\/\/[^\s"'<>]+)$/i;
OL._ALIGNABLE_TAGS = new Set(['DIV', 'P', 'H3', 'H4', 'LI', 'BLOCKQUOTE', 'UL', 'OL']);
OL.sanitizeCommentHtml = function(html, opts = {}) {
    const allowImages = opts.images === true;
    const container = document.createElement('div');
    container.innerHTML = html || '';

    const walk = (node) => {
        Array.from(node.childNodes).forEach((child) => {
            if (child.nodeType === 1) { // element
                // <font color="red"> (what some browsers produce for text color) -> <span style="color:red">
                if (child.tagName === 'FONT') {
                    const span = document.createElement('span');
                    const c = (child.getAttribute('color') || '').trim();
                    if (c && OL._SAFE_COLOR_RE.test(c) && !OL._isNearBlack(c)) span.style.color = c;
                    while (child.firstChild) span.appendChild(child.firstChild);
                    node.replaceChild(span, child);
                    child = span;
                }
                if (child.tagName === 'IMG') {
                    const src = (child.getAttribute('src') || '').trim();
                    if (!allowImages || !OL._SAFE_IMG_SRC_RE.test(src)) { node.removeChild(child); return; }
                    const width = parseInt(child.getAttribute('width') || child.style.width || '', 10);
                    const alt = child.getAttribute('alt') || '';
                    Array.from(child.attributes).forEach(a => child.removeAttribute(a.name));
                    child.setAttribute('src', src.replace(/\s+/g, ''));
                    if (width > 0 && width <= 1200) child.setAttribute('width', String(width));
                    if (alt) child.setAttribute('alt', alt.slice(0, 200));
                    child.setAttribute('style', 'max-width:100%; height:auto;');
                    return;
                }
                if (!OL._ALLOWED_COMMENT_TAGS.has(child.tagName)) {
                    // Unwrap: keep its contents, drop the tag itself
                    while (child.firstChild) node.insertBefore(child.firstChild, child);
                    node.removeChild(child);
                    return;
                }
                const color = child.style?.color || '';
                // Alignment (left/center/right/justify) on block elements, from either
                // style="text-align:…" or the old align="…" attribute.
                const alignRaw = (child.style?.textAlign || child.getAttribute('align') || '').toLowerCase().trim();
                const align = OL._ALIGNABLE_TAGS.has(child.tagName) && /^(left|center|right|justify)$/.test(alignRaw) ? alignRaw : '';
                Array.from(child.attributes).forEach((attr) => {
                    if (child.tagName === 'A' && attr.name === 'href') {
                        const val = attr.value.trim();
                        if (/^\s*(javascript|data|vbscript):/i.test(val)) {
                            child.removeAttribute('href');
                        } else {
                            child.setAttribute('target', '_blank');
                            child.setAttribute('rel', 'noopener noreferrer');
                        }
                    } else if (!(child.tagName === 'A' && (attr.name === 'target' || attr.name === 'rel'))) {
                        child.removeAttribute(attr.name);
                    }
                });
                // Keep only a text color, nothing else from style.
                if (color && OL._SAFE_COLOR_RE.test(color.replace(/\s+/g, ' ').trim()) && !OL._isNearBlack(color)) child.style.color = color;
                if (align && align !== 'left') child.style.textAlign = align;
                walk(child);
            } else if (child.nodeType !== 3) { // not an element, not plain text (comments, etc.)
                node.removeChild(child);
            }
        });
    };
    walk(container);
    return container.innerHTML;
};

// -------------------------------------------------------------
// RICH TEXT FIELD — shared toolbar + contenteditable used by the task
// description and linked-email notes. Output goes through the same
// sanitizeCommentHtml allowlist as comments (plus headings), and a plain
// text copy is always kept alongside so search, previews and anything that
// expects text keep working.
// -------------------------------------------------------------
['H3', 'H4', 'BLOCKQUOTE', 'S', 'STRIKE', 'CODE', 'PRE'].forEach(t => OL._ALLOWED_COMMENT_TAGS.add(t));

OL.plainTextToHtml = function(text) {
    return esc(text || '').replace(/\n/g, '<br>');
};

OL.htmlToPlainText = function(html) {
    const d = document.createElement('div');
    d.innerHTML = (html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h3|h4|blockquote)>/gi, '\n');
    return (d.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
};

// Like htmlToPlainText, but a link keeps its address: "Here is the recording (https://…)".
// For the plain-text copy of an HTML email.
OL.htmlToPlainTextWithLinks = function(html) {
    const d = document.createElement('div');
    d.innerHTML = html || '';
    d.querySelectorAll('a[href]').forEach(a => {
        const href = a.getAttribute('href') || '';
        const label = (a.textContent || '').trim();
        if (/^https?:/i.test(href) && label && label !== href) a.textContent = `${label} (${href})`;
    });
    d.querySelectorAll('img').forEach(img => img.replaceWith(document.createTextNode(img.getAttribute('alt') ? `[image: ${img.getAttribute('alt')}]` : '[image]')));
    return OL.htmlToPlainText(d.innerHTML);
};

// Plain text -> editor HTML, with bare web addresses turned into links.
OL.plainTextToLinkedHtml = function(text) {
    return esc(text || '')
        .replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)'"])/g, (u) => `<a href="${u}">${u}</a>`)
        .replace(/\n/g, '<br>');
};

// opts: { id, html, placeholder, minHeight, onBlur, extraToolbarHtml } — onBlur is a JS
// string run with `this` = the editor element. extraToolbarHtml: extra buttons at the end of the format menu
// (the how-to guide's HTML button), so they sit in the toolbar's own flow instead of under anything floating over a block.
OL.renderRichTextField = function(opts) {
    const btn = (cmd, label, title, style = '') => `<button type="button" class="btn tiny soft" style="padding:2px 6px; ${style}" title="${title}" onmousedown="event.preventDefault()" onclick="OL.execCommentCommand('${cmd}')">${label}</button>`;
    return `
        <div class="ol-richtext">
            <div style="display:flex; align-items:center; gap:2px; flex-wrap:wrap; background:rgba(0,0,0,0.2); padding:4px 6px; border:1px solid var(--line); border-bottom:none; border-radius:6px 6px 0 0;">
                ${btn('bold', 'B', 'Bold', 'font-weight:bold;')}
                ${btn('italic', 'I', 'Italic', 'font-style:italic;')}
                ${btn('underline', 'U', 'Underline', 'text-decoration:underline;')}
                ${btn('strikeThrough', 'S', 'Strikethrough', 'text-decoration:line-through;')}
                <button type="button" class="btn tiny soft" style="padding:2px 6px;" title="Heading" onmousedown="event.preventDefault()" onclick="document.execCommand('formatBlock', false, 'h4')">H</button>
                ${btn('insertUnorderedList', '• List', 'Bullet list')}
                ${btn('insertOrderedList', '1. List', 'Numbered list')}
                ${btn('outdent', '<i data-lucide="indent-decrease" style="width:11px;height:11px;"></i>', 'Outdent bullet')}
                ${btn('indent', '<i data-lucide="indent-increase" style="width:11px;height:11px;"></i>', 'Indent bullet')}
                <button type="button" class="btn tiny soft" style="padding:2px 6px;" title="Quote" onmousedown="event.preventDefault()" onclick="document.execCommand('formatBlock', false, 'blockquote')"></button>
                ${btn('createLink', '<i data-lucide="link" style="width:11px;height:11px;"></i>', 'Link')}
                <span style="width:1px; height:16px; background:var(--line); margin:0 4px;"></span>
                ${btn('justifyLeft', '<i data-lucide="align-left" style="width:11px;height:11px;"></i>', 'Align left')}
                ${btn('justifyCenter', '<i data-lucide="align-center" style="width:11px;height:11px;"></i>', 'Align center')}
                ${btn('justifyRight', '<i data-lucide="align-right" style="width:11px;height:11px;"></i>', 'Align right')}
                ${btn('removeFormat', '<i data-lucide="remove-formatting" style="width:11px;height:11px;"></i>', 'Clear formatting')}
                ${opts.extraToolbarHtml ? `<span style="width:1px; height:16px; background:var(--line); margin:0 4px;"></span>${opts.extraToolbarHtml}` : ''}
                ${opts.emailTools ? `
                <span style="width:1px; height:16px; background:var(--line); margin:0 4px;"></span>
                <span style="position:relative; display:inline-block;">
                    <button type="button" class="btn tiny soft" style="padding:2px 6px;" title="Text color"
                            onmousedown="event.preventDefault(); OL.richSaveSelection('${opts.id}')"
                            onclick="OL.toggleRichColorPalette('${opts.id}', this)">
                        <span style="font-weight:bold; border-bottom:3px solid #e11d48; padding:0 2px;">A</span> ▾
                    </button>
                </span>
                <button type="button" class="btn tiny soft" style="padding:2px 6px;" title="Insert image"
                        onmousedown="event.preventDefault(); OL.richSaveSelection('${opts.id}')"
                        onclick="OL.richInsertImage('${opts.id}', ${Number(opts.imageMaxWidth) || 600})">
                    <i data-lucide="image" style="width:11px;height:11px;"></i>
                </button>` : ''}
            </div>
            <div id="${opts.id}" contenteditable="true" class="modal-input tiny ol-richtext-body"
                 data-placeholder="${esc(opts.placeholder || '')}"
                 style="min-height:${opts.minHeight || 90}px; max-height:${opts.grow ? 'none' : '520px'}; overflow-y:${opts.grow ? 'visible' : 'auto'}; border-radius:0 0 6px 6px; padding:8px 10px; line-height:1.5; text-align:left; font-size:13px; white-space:normal;"
                 ${opts.emailTools ? `onpaste="OL.richHandlePaste(event, '${opts.id}', ${Number(opts.imageMaxWidth) || 600})"
                 ondragover="OL.richHandleDragOver(event)"
                 ondrop="OL.richHandleDrop(event, '${opts.id}', ${Number(opts.imageMaxWidth) || 600})"
                 onclick="OL.richHandleEditorClick(event, '${opts.id}', ${Number(opts.imageMaxWidth) || 600})"` : ''}
                 onblur="${opts.onBlur || ''}">${opts.html || ''}</div>
        </div>`;
};

// ---- Email editor tools: text color + inline images ----
// The color palette and file picker take focus away from the editor, so the
// cursor/selection is saved on mousedown and put back before applying.
OL._richSaved = {};
OL.richSaveSelection = function(editorId) {
    const ed = document.getElementById(editorId);
    const sel = window.getSelection();
    if (!ed || !sel || !sel.rangeCount) return;
    const r = sel.getRangeAt(0);
    if (ed.contains(r.commonAncestorContainer)) OL._richSaved[editorId] = r.cloneRange();
};
OL.richRestoreSelection = function(editorId) {
    const ed = document.getElementById(editorId);
    if (!ed) return null;
    ed.focus();
    const sel = window.getSelection();
    let r = OL._richSaved[editorId];
    if (!r || !ed.contains(r.commonAncestorContainer)) {
        r = document.createRange();
        r.selectNodeContents(ed);
        r.collapse(false); // end of the editor
    }
    sel.removeAllRanges();
    sel.addRange(r);
    return ed;
};

OL.RICH_TEXT_COLORS = ['#111827', '#6b7280', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0d9488', '#2563eb', '#7c3aed', '#db2777'];
OL.toggleRichColorPalette = function(editorId, btn) {
    const existing = document.getElementById('rich-color-palette');
    if (existing) { existing.remove(); if (existing.dataset.for === editorId) return; }
    const pal = document.createElement('div');
    pal.id = 'rich-color-palette';
    pal.dataset.for = editorId;
    pal.style.cssText = 'position:absolute; top:100%; left:0; z-index:1000; margin-top:4px; padding:6px; background:var(--panel-dark, #1a1a1a); border:1px solid var(--line); border-radius:6px; box-shadow:0 6px 20px rgba(0,0,0,.4); display:grid; grid-template-columns:repeat(5, 20px); gap:5px; width:max-content;';
    pal.innerHTML = OL.RICH_TEXT_COLORS.map(c =>
        `<button type="button" title="${c}" onmousedown="event.preventDefault()" onclick="OL.applyRichColor('${editorId}', '${c}')" style="width:20px; height:20px; border-radius:4px; border:1px solid rgba(255,255,255,.25); background:${c}; cursor:pointer; padding:0;"></button>`
    ).join('') + `
        <label title="Custom color" style="grid-column:1 / -1; display:flex; align-items:center; gap:6px; font-size:11px; cursor:pointer; margin-top:2px;">
            <input type="color" value="#2563eb" style="width:26px; height:20px; padding:0; border:none; background:none; cursor:pointer;" onchange="OL.applyRichColor('${editorId}', this.value)"> Custom…
        </label>`;
    btn.parentElement.appendChild(pal);
    setTimeout(() => {
        const close = (e) => { if (!pal.contains(e.target) && e.target !== btn && !btn.contains(e.target)) { pal.remove(); document.removeEventListener('mousedown', close); } };
        document.addEventListener('mousedown', close);
    }, 0);
};
OL.applyRichColor = function(editorId, color) {
    if (!OL._SAFE_COLOR_RE.test(color)) return;
    OL.richRestoreSelection(editorId);
    document.execCommand('styleWithCSS', false, true);
    document.execCommand('foreColor', false, color);
    document.execCommand('styleWithCSS', false, false);
    OL.richSaveSelection(editorId);
    document.getElementById('rich-color-palette')?.remove();
};

// Picks an image from the computer, shrinks it to maxWidth (keeps emails
// light), and inserts it at the cursor. Stored as a data: URL in the editor;
// the send function turns each one into a real inline attachment (cid:), which
// is what Gmail and Outlook need to show it.
// Picks an image from the computer and inserts it at the cursor.
OL.richInsertImage = function(editorId, maxWidth = 600) {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp';
    input.multiple = true;
    input.onchange = () => {
        const files = Array.from(input.files || []);
        if (files.length) OL._richInsertImageFiles(editorId, files, maxWidth, null);
    };
    input.click();
};

// Shared by the image button, paste and drag-and-drop. `range` is where to put
// them (a drop point); null means the saved cursor position.
OL._richInsertImageFiles = async function(editorId, files, maxWidth, range) {
    const images = files.filter(f => /^image\/(png|jpeg|gif|webp)$/.test(f.type));
    if (!images.length) return;
    let html = '';
    for (const file of images) {
        if (file.size > 15 * 1024 * 1024) { alert(`"${file.name}" is over 15 MB. Pick a smaller image.`); continue; }
        try {
            const dataUrl = await OL._shrinkImageFile(file, maxWidth);
            html += `<img src="${dataUrl}" alt="${esc(file.name || 'image')}" style="max-width:100%; height:auto;">`;
        } catch (e) {
            alert(`Could not read "${file.name || 'that image'}": ${e?.message || e}`);
        }
    }
    if (!html) return;
    const ed = document.getElementById(editorId);
    if (!ed) return;
    if (range && ed.contains(range.commonAncestorContainer)) {
        ed.focus();
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    } else {
        OL.richRestoreSelection(editorId);
    }
    document.execCommand('insertHTML', false, html);
    OL.richSaveSelection(editorId);
};

// Paste: screenshots and copied image files come in as files. If the clipboard
// also carries text (copying a whole section of a web page), the browser's own
// paste handles it, and web images in it are kept as links.
OL.richHandlePaste = function(e, editorId, maxWidth) {
    const dt = e.clipboardData;
    if (!dt) return;
    const files = Array.from(dt.items || [])
        .filter(it => it.kind === 'file' && /^image\//.test(it.type))
        .map(it => it.getAsFile()).filter(Boolean);
    if (!files.length) return;
    if ((dt.getData('text/plain') || '').trim()) return;
    e.preventDefault();
    OL.richSaveSelection(editorId);
    OL._richInsertImageFiles(editorId, files, maxWidth, null);
};

OL.richHandleDragOver = function(e) {
    if (Array.from(e.dataTransfer?.types || []).includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }
};
OL.richHandleDrop = function(e, editorId, maxWidth) {
    const files = Array.from(e.dataTransfer?.files || []).filter(f => /^image\//.test(f.type));
    if (!files.length) return; // not an image drop: let the browser handle it
    e.preventDefault();
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(e.clientX, e.clientY);
    else if (document.caretPositionFromPoint) {
        const p = document.caretPositionFromPoint(e.clientX, e.clientY);
        if (p) { range = document.createRange(); range.setStart(p.offsetNode, p.offset); range.collapse(true); }
    }
    OL._richInsertImageFiles(editorId, files, maxWidth, range);
};

// ---- Resizing: click an image to get size buttons, a slider and a corner drag handle ----
// The controls sit on document.body above every window: modals use z-index 10000, and the
// first version put these at 2000, so they opened hidden BEHIND the compose window.
(function addRichImageStyles() {
    if (document.getElementById('rich-img-style')) return;
    const st = document.createElement('style');
    st.id = 'rich-img-style';
    st.textContent = '.ol-richtext-body img { cursor: pointer; } .ol-richtext-body img:hover { outline: 2px dashed rgba(56,189,248,.7); outline-offset: 2px; }';
    document.head.appendChild(st);
})();
OL.richHandleEditorClick = function(e, editorId, maxWidth) {
    const img = e.target && e.target.tagName === 'IMG' ? e.target : null;
    if (img) OL._richShowImageTools(img, editorId, maxWidth);
    else OL._richHideImageTools();
};
OL._richHideImageTools = function() {
    document.getElementById('rich-img-tools')?.remove();
    document.getElementById('rich-img-handle')?.remove();
    document.querySelectorAll('.ol-richtext-body img[data-selected]').forEach(i => { i.removeAttribute('data-selected'); i.style.outline = ''; });
    if (OL._richImgToolsCleanup) { OL._richImgToolsCleanup(); OL._richImgToolsCleanup = null; }
};
OL._richSetImageWidth = function(img, w) {
    if (w == null) { img.removeAttribute('width'); img.style.width = ''; }
    else { w = Math.max(24, Math.round(w)); img.setAttribute('width', String(w)); img.style.width = w + 'px'; }
    img.style.maxWidth = '100%';
    img.style.height = 'auto';
};
OL._richShowImageTools = function(img, editorId, maxWidth) {
    OL._richHideImageTools();
    const ed = document.getElementById(editorId);
    if (!ed) return;
    img.setAttribute('data-selected', '1');
    img.style.outline = '2px solid var(--accent, #38bdf8)';
    const natural = img.naturalWidth || maxWidth;
    const limit = Math.max(24, Math.min(maxWidth, natural));
    const current = () => Math.round(img.getBoundingClientRect().width);

    const tools = document.createElement('div');
    tools.id = 'rich-img-tools';
    tools.style.cssText = 'position:fixed; z-index:100050; display:flex; align-items:center; gap:4px; flex-wrap:wrap; padding:5px 6px; background:var(--panel-dark, #1a1a1a); border:1px solid var(--line); border-radius:6px; box-shadow:0 6px 20px rgba(0,0,0,.45); font-size:11px;';
    const presets = [['S', 0.25], ['M', 0.5], ['L', 0.75], ['Full', 1]];
    tools.innerHTML = presets.map(([label, f]) =>
        `<button type="button" class="btn tiny soft" data-f="${f}" style="padding:2px 7px;" title="${Math.round(limit * f)}px wide">${label}</button>`).join('') +
        `<input type="range" min="24" max="${limit}" value="${Math.min(current(), limit)}" style="width:110px;" title="Drag to resize">
         <span class="rich-img-w" style="min-width:42px; opacity:.75;">${current()}px</span>
         <button type="button" class="btn tiny soft" data-remove="1" title="Remove image" style="padding:2px 6px; color:#ef4444;">✕</button>`;
    document.body.appendChild(tools);

    const handle = document.createElement('div');
    handle.id = 'rich-img-handle';
    handle.title = 'Drag to resize';
    handle.style.cssText = 'position:fixed; z-index:100051; width:12px; height:12px; background:var(--accent, #38bdf8); border:2px solid #fff; border-radius:3px; cursor:nwse-resize;';
    document.body.appendChild(handle);

    const slider = tools.querySelector('input[type=range]');
    const label = tools.querySelector('.rich-img-w');
    const place = () => {
        const r = img.getBoundingClientRect();
        const er = ed.getBoundingClientRect();
        // hide the tools if the picture has scrolled out of the editor
        const visible = r.bottom > er.top && r.top < er.bottom;
        tools.style.display = handle.style.display = visible ? '' : 'none';
        tools.style.left = Math.max(4, Math.min(r.left, window.innerWidth - tools.offsetWidth - 4)) + 'px';
        tools.style.top = (r.bottom + 6 + tools.offsetHeight > window.innerHeight ? Math.max(4, r.top - tools.offsetHeight - 6) : r.bottom + 6) + 'px';
        handle.style.left = (r.right - 7) + 'px';
        handle.style.top = (r.bottom - 7) + 'px';
        label.textContent = current() + 'px';
        slider.value = String(Math.min(current(), limit));
    };
    place();

    tools.addEventListener('mousedown', ev => { if (ev.target !== slider) ev.preventDefault(); });
    tools.addEventListener('click', ev => {
        const b = ev.target.closest('button');
        if (!b) return;
        if (b.dataset.remove) { img.remove(); OL._richHideImageTools(); return; }
        const f = Number(b.dataset.f);
        OL._richSetImageWidth(img, f >= 1 ? limit : limit * f);
        place();
    });
    slider.addEventListener('input', () => { OL._richSetImageWidth(img, Number(slider.value)); place(); });

    handle.addEventListener('mousedown', ev => {
        ev.preventDefault();
        const startX = ev.clientX, startW = current();
        const move = (m) => { OL._richSetImageWidth(img, Math.min(limit, Math.max(24, startW + (m.clientX - startX)))); place(); };
        const up = () => { document.removeEventListener('mousemove', move); document.removeEventListener('mouseup', up); };
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
    });

    const onScroll = () => place();
    const onDocDown = (ev) => {
        if (tools.contains(ev.target) || ev.target === handle || ev.target === img) return;
        OL._richHideImageTools();
    };
    const onKey = (ev) => {
        if ((ev.key === 'Delete' || ev.key === 'Backspace') && document.activeElement !== slider && img.isConnected && img.hasAttribute('data-selected')) {
            ev.preventDefault(); img.remove(); OL._richHideImageTools();
        } else if (ev.key === 'Escape') OL._richHideImageTools();
    };
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onScroll);
    document.addEventListener('mousedown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    // If the editor is closed or re-rendered, drop the tools too.
    const watch = setInterval(() => { if (!img.isConnected || !ed.isConnected) OL._richHideImageTools(); }, 500);
    OL._richImgToolsCleanup = () => {
        window.removeEventListener('scroll', onScroll, true);
        window.removeEventListener('resize', onScroll);
        document.removeEventListener('mousedown', onDocDown, true);
        document.removeEventListener('keydown', onKey, true);
        clearInterval(watch);
    };
};

OL._shrinkImageFile = function(file, maxWidth) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('read failed'));
        reader.onload = () => {
            const src = String(reader.result);
            // GIFs keep their animation, so they aren't redrawn (just size-checked).
            if (file.type === 'image/gif') {
                if (file.size > 2 * 1024 * 1024) return reject(new Error('animated GIFs must be under 2 MB'));
                return resolve(src);
            }
            const img = new Image();
            img.onerror = () => reject(new Error('not a readable image'));
            img.onload = () => {
                const scale = Math.min(1, maxWidth / img.naturalWidth);
                const w = Math.max(1, Math.round(img.naturalWidth * scale));
                const h = Math.max(1, Math.round(img.naturalHeight * scale));
                const canvas = document.createElement('canvas');
                canvas.width = w; canvas.height = h;
                canvas.getContext('2d').drawImage(img, 0, 0, w, h);
                // PNG keeps transparency (logos); photos go to JPEG to stay small.
                resolve(file.type === 'image/png' ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85));
            };
            img.src = src;
        };
        reader.readAsDataURL(file);
    });
};

// Stored HTML if present, otherwise the old plain text converted.
OL.richHtmlFor = function(html, text) {
    return OL.linkifyHtml(html ? OL.sanitizeCommentHtml(html) : OL.plainTextToHtml(text));
};

// Turns bare http(s):// addresses in text into real links. Works on DOM text nodes (never on the raw HTML string)
// and skips anything already inside a link.
OL.linkifyHtml = function(html) {
    if (!html) return html;
    const container = document.createElement('div');
    container.innerHTML = html;
    const re = /https?:\/\/[^\s<>"']+/gi;
    const walk = (node) => {
        Array.from(node.childNodes).forEach(child => {
            if (child.nodeType === 1) {
                if (child.tagName !== 'A') walk(child);
                return;
            }
            if (child.nodeType !== 3 || !/https?:\/\//i.test(child.nodeValue)) return;
            const text = child.nodeValue;
            const frag = document.createDocumentFragment();
            let last = 0, m;
            re.lastIndex = 0;
            while ((m = re.exec(text))) {
                let url = m[0];
                const trail = url.match(/[.,;:!?)\]]+$/);
                if (trail) url = url.slice(0, -trail[0].length);
                if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
                const a = document.createElement('a');
                a.href = url;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.textContent = url;
                frag.appendChild(a);
                last = m.index + url.length;
                re.lastIndex = last;
            }
            if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
            node.replaceChild(frag, child);
        });
    };
    walk(container);
    return container.innerHTML;
};

// Ctrl/Cmd+K in any editable rich field opens the same link prompt as the toolbar link button.
if (!window._olRichLinkKey) {
    window._olRichLinkKey = true;
    document.addEventListener('keydown', (e) => {
        if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || String(e.key).toLowerCase() !== 'k') return;
        const field = e.target.closest && e.target.closest('[contenteditable="true"]');
        if (!field) return;
        e.preventDefault();
        OL.execCommentCommand('createLink');
    }, true);
}

// Links inside an editable field only place the cursor on click, so open them ourselves.
if (!window._olRichLinkClick) {
    window._olRichLinkClick = true;
    // Capture phase: runs before any other click/mousedown handler on the page can swallow the click.
    document.addEventListener('click', (e) => {
        const a = e.target.closest && e.target.closest('.ol-richtext-body a[href], .ol-richtext-view a[href]');
        if (!a) return;
        const href = a.getAttribute('href') || '';
        if (!/^(https?:|mailto:)/i.test(href)) return;
        e.preventDefault();
        e.stopPropagation();
        window.open(href, '_blank', 'noopener,noreferrer');
    }, true);
}

// Wraps every "@Name" match with a highlighted span, operating on actual
// DOM text nodes (not a regex over the raw HTML string) so it can't
// corrupt tag structure or match text sitting inside an attribute.
OL._highlightMentionsInHtml = function(html) {
    const roster = OL.getMentionRoster().sort((a, b) => b.name.length - a.name.length);
    if (!roster.length) return html;
    const pattern = roster.map(m => `@${m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).join('|');
    if (!pattern) return html;
    const re = new RegExp(`(${pattern})`, 'g');

    const container = document.createElement('div');
    container.innerHTML = html || '';

    const walk = (node) => {
        Array.from(node.childNodes).forEach((child) => {
            if (child.nodeType === 3) { // text node
                const parts = child.textContent.split(re);
                if (parts.length <= 1) return;
                const frag = document.createDocumentFragment();
                parts.forEach((part) => {
                    if (roster.some(m => part === `@${m.name}`)) {
                        const span = document.createElement('span');
                        span.className = 'pill tiny accent';
                        span.style.cssText = 'padding:1px 6px; font-weight:bold;';
                        span.textContent = part;
                        frag.appendChild(span);
                    } else if (part) {
                        frag.appendChild(document.createTextNode(part));
                    }
                });
                node.replaceChild(frag, child);
            } else if (child.nodeType === 1) {
                walk(child);
            }
        });
    };
    walk(container);
    return container.innerHTML;
};

// Scans final comment text for "@Full Name" against the roster. Longest
// names are matched first so "@Karen Smith" doesn't get short-matched as
// just "@Karen" when both exist.
OL.extractMentions = function(text) {
    const roster = OL.getMentionRoster().sort((a, b) => b.name.length - a.name.length);
    const found = [];
    roster.forEach(m => {
        const needle = `@${m.name}`;
        if (text.toLowerCase().includes(needle.toLowerCase()) && !found.some(f => f.id === m.id)) {
            found.push({ id: m.id, name: m.name });
        }
    });
    return found;
};

// Renders comment text with "@Name" spans highlighted. If the comment has
// a saved `html` (the rich-text version from the toolbar), that's rendered
// — already sanitized at save time, but re-sanitized here too as
// defense-in-depth against any old row that predates that check. Comments
// that only have plain `text` (either posted before rich text was
// supported, or from an external source like ClickUp) fall back to
// escaping it and turning line breaks into real <br> tags — the escaped
// text alone would just collapse every line break to a single space in
// HTML, which is why multi-line comments looked like line breaks weren't
// being saved even though they were.
OL.renderCommentTextWithMentions = function(text, html) {
    if (html) {
        return OL._highlightMentionsInHtml(OL.sanitizeCommentHtml(html));
    }

    const raw = text || '';
    const roster = OL.getMentionRoster().sort((a, b) => b.name.length - a.name.length);
    const withBreaks = (s) => esc(s).replace(/\n/g, '<br>');
    if (!roster.length) return withBreaks(raw);

    const pattern = roster.map(m => `@${m.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).join('|');
    if (!pattern) return withBreaks(raw);

    const re = new RegExp(`(${pattern})`, 'g');
    return raw.split(re).map(part =>
        roster.some(m => part === `@${m.name}`)
            ? `<span class="pill tiny accent" style="padding:1px 6px; font-weight:bold;">${esc(part)}</span>`
            : withBreaks(part)
    ).join('');
};

// -------------------------------------------------------------
// PARENT LINKING — most tasks should hang off a Resource or a Calendar
// Event (personal/internal events are the exception). This just supports
// setting that link; nothing enforces it. A task's own comments roll up
// into its parent's merged comment thread at render time (read-only
// aggregation — see OL.getRolledUpResourceComments in
// features/resources-modal.js and the event modal in calendar.js), so
// nothing needs to be copied or kept in sync — the task remains the
// single source of truth for its own comments.
// -------------------------------------------------------------
// Prominent "Request (parent) > Task" banner at the top of the task
// detail modal — this used to be paired with a separate "Parent: ..." pencil
// pill elsewhere in the header row, which duplicated what's shown here; that
// pill is gone now and this section's own "Parent Requests" header + pencil
// is the one entry point into Manage Links. A task can belong to more than
// one request (task.links[]), so this renders one row per link — each
// collapsed by default (just the title/type/round), expanding in place on
// click to show its sibling tasks, so a task linked to several requests
// doesn't turn into a wall of expanded sibling lists.
OL.renderTaskParentRequestBanner = function(client, task) {
    const pd = client?.projectData;
    const requestIds = requestIdsForTask(task);
    const clientId = esc(client?.id || '');
    const pencilBtn = `<button class="btn tiny soft" style="padding:2px 6px; display:inline-flex; align-items:center;" title="Manage links" onclick="OL.openTaskParentPicker('${clientId}', '${esc(task.id)}')"><i data-lucide="pencil" style="width:10px;height:10px;"></i></button>`;
    const header = `<div style="display:flex; align-items:center; gap:6px; margin:0 24px 8px 24px;"><span class="tiny bold uppercase muted">Parent Requests</span>${pencilBtn}</div>`;

    if (!pd || !requestIds.length) {
        return `${header}<div style="margin:0 24px 8px 24px;" class="tiny muted">No request linked yet.</div>`;
    }

    const masterStatuses = OL.getSystemStatuses ? OL.getSystemStatuses() : [];
    const dotColorFor = (statusName) => (masterStatuses.find(s => s.name === statusName) || {}).color || '#94a3b8';

    const rows = requestIds.map((requestId) => {
        const item = OL.findRequestItem(client, requestId);
        if (!item) return '';

        const resourceLookup = (id) => (pd.localResources || []).find(r => r.id === id) || (state.master?.resources || []).find(r => r.id === id) || null;
        const resource = item.resourceId ? resourceLookup(item.resourceId) : null;
        const title = (item.name && String(item.name).trim()) || resource?.name || 'Request';
        const requestType = item.requestType || 'build';
        const round = Math.max(parseInt(item.round, 10) || 1, 1);

        const siblingTasks = (pd.clientTasks || []).filter(t => taskAppliesToRequest(t, requestId));
        const bodyId = 'reqbanner-' + esc(String(item.id)) + '-' + esc(String(task.id));

        return `
            <div style="margin:0 24px 8px 24px; border:1px solid rgba(100,198,162,0.25); border-radius:8px; overflow:hidden;">
                <div style="display:flex; align-items:center; gap:8px; cursor:pointer; padding:12px 14px; background:rgba(100,198,162,0.06);"
                     onclick="const b=document.getElementById('${bodyId}'); const open=b.style.display!=='none'; b.style.display=open?'none':'block'; this.querySelector('.chev').style.transform=open?'rotate(-90deg)':'rotate(0deg)';">
                    <i class="chev" data-lucide="chevron-down" style="width:12px;height:12px;color:#64c6a2; flex-shrink:0; transition:transform .15s; transform:rotate(-90deg);"></i>
                    <span style="display:flex; align-items:center; gap:8px;" onclick="event.stopPropagation(); OL.openRequestFromTask('${clientId}', '${esc(item.id)}')" title="Open this request on the scoping sheet">
                        <i data-lucide="git-pull-request" style="width:14px;height:14px;color:#64c6a2; flex-shrink:0;"></i>
                        <span style="font-weight:700; color:#64c6a2;">${esc(title)}</span>
                    </span>
                    <span class="pill tiny soft" style="font-size:9px;">${esc(requestType.charAt(0).toUpperCase() + requestType.slice(1))} · Round ${round}</span>
                </div>
                <div id="${bodyId}" style="display:none; padding:12px 14px; background:rgba(100,198,162,0.06); border-top:1px solid rgba(100,198,162,0.2);">
                    ${siblingTasks.length ? `
                        <div style="display:grid; gap:4px;">
                            <span class="tiny muted uppercase bold" style="margin-bottom:2px;">Tasks under this request (${siblingTasks.length})</span>
                            ${siblingTasks.map(t => `
                                <div style="display:flex; align-items:center; gap:6px; padding:3px 4px; border-radius:4px; cursor:pointer; ${String(t.id) === String(task.id) ? 'background:rgba(100,198,162,0.12);' : ''}"
                                     onclick="event.stopPropagation(); ${String(t.id) === String(task.id) ? '' : `OL.openTaskInContext('${clientId}', '${esc(t.id)}')`}">
                                    <span style="width:8px; height:8px; border-radius:50%; background:${dotColorFor(t.status)}; flex-shrink:0;"></span>
                                    <span class="tiny" style="${String(t.id) === String(task.id) ? 'font-weight:700;' : ''}">${esc(t.title || t.name)}</span>
                                    ${String(t.id) === String(task.id) ? '<span class="tiny muted">(this task)</span>' : ''}
                                </div>
                            `).join('')}
                        </div>
                    ` : '<span class="tiny muted">No other tasks under this request yet.</span>'}
                </div>
            </div>
        `;
    }).join('');

    return header + rows;
};

// A request can live on a scoping sheet or in the standalone client
// requests list; looks in both.
OL.findRequestItem = function(client, requestId) {
    const pd = client?.projectData;
    if (!pd || requestId === undefined || requestId === null || requestId === '') return null;
    for (const sheet of pd.scopingSheets || []) {
        const hit = (sheet?.lineItems || []).find(i => i && String(i.id) === String(requestId));
        if (hit) return hit;
    }
    return (pd.clientRequests || []).find(r => r && String(r.id) === String(requestId)) || null;
};

OL.requestItemTitle = function(client, item) {
    if (!item) return 'Request';
    const res = item.resourceId ? ((client?.projectData?.localResources || []).find(r => r.id === item.resourceId) || (state.master?.resources || []).find(r => r.id === item.resourceId)) : null;
    return (item.name && String(item.name).trim()) || item.title || res?.name || 'Request';
};

// Every request on the project, for pickers.
OL.listProjectRequests = function(client) {
    const pd = client?.projectData || {};
    const out = [];
    (pd.scopingSheets || []).forEach(sh => (sh?.lineItems || []).forEach(i => {
        if (i && i.id !== undefined && i.id !== null && String(i.id).trim() !== '') out.push(i);
    }));
    (pd.clientRequests || []).forEach(r => { if (r && r.id && !out.some(o => String(o.id) === String(r.id))) out.push(r); });
    return out;
};

OL.getTaskParentLabel = function(client, task) {
    // A request is the task's real parent in the lifecycle model, so it wins.
    const requestIds = requestIdsForTask(task);
    if (requestIds.length) {
        const titles = requestIds.map((id) => {
            const item = OL.findRequestItem(client, id);
            return item ? OL.requestItemTitle(client, item) : null;
        }).filter(Boolean);
        if (titles.length === 1) return 'Request · ' + esc(titles[0]);
        if (titles.length > 1) return 'Requests (' + titles.length + ') · ' + esc(titles.join(', '));
    }
    if (task.parentResourceId) {
        const res = client?.projectData?.localResources?.find(r => r.id === task.parentResourceId);
        return esc(res ? res.name : 'Resource');
    }
    if (task.parentEventId) {
        const evt = OL._taskParentEventCache?.[task.parentEventId];
        return esc(evt ? evt.title : 'Event');
    }
    return 'None';
};

OL.openTaskParentPicker = async function(clientId, taskId) {
    const client = state.clients?.[clientId];
    const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);
    if (!client || !task) return;

    // Fetch this project's events fresh each time the picker opens — cheap,
    // and keeps the list current without a standing subscription.
    const { data: events } = await db.from('calendar_events')
        .select('id, title, start')
        .eq('linked_client_id', clientId)
        .order('start', { ascending: false })
        .limit(100);

    OL._taskParentEventCache = OL._taskParentEventCache || {};
    (events || []).forEach(e => { OL._taskParentEventCache[e.id] = e; });

    OL._taskParentPickerState = { clientId, taskId, query: '', events: events || [] };
    OL.renderTaskParentPickerStep();
};

OL.renderTaskParentPickerStep = function() {
    const st = OL._taskParentPickerState;
    if (!st) return;
    const client = state.clients?.[st.clientId];
    const task = client?.projectData?.clientTasks?.find(t => t.id === st.taskId);
    if (!client || !task) return;

    const query = (st.query || '').trim().toLowerCase();
    const resources = (client.projectData?.localResources || []).filter(r => (r.name || '').toLowerCase().includes(query));
    const events = (st.events || []).filter(e => (e.title || '').toLowerCase().includes(query));
    const linkedRequestIds = requestIdsForTask(task);
    const requests = OL.listProjectRequests(client)
        .filter(i => !['Done', "Don't Do"].includes(i.status) || linkedRequestIds.includes(String(i.id)))
        .filter(i => OL.requestItemTitle(client, i).toLowerCase().includes(query));

    const content = `
        <div style="padding: 24px 36px 24px 24px; box-sizing: border-box; max-width: 900px; width: 90vw;" onclick="event.stopPropagation()">
            <div class="modal-header" style="display:flex; justify-content:space-between; align-items:flex-start; border-bottom: 1px solid var(--line); padding-bottom: 10px; margin-bottom: 14px;">
                <div>
                    <h3 style="margin:0; font-size:15px;">Manage Links</h3>
                    <div class="tiny muted" style="margin-top:2px;">For <strong>${esc(task.title || task.name || 'this task')}</strong> · ${esc(client?.meta?.name || 'Workspace')}</div>
                </div>
                <button class="btn tiny soft" onclick="OL.closeModal(); OL.openTaskInContext('${st.clientId}', '${st.taskId}')">✕</button>
            </div>
            <input type="text" class="modal-input tiny" placeholder="Search resources or events..." value="${esc(st.query)}" style="width:100%; margin-bottom:14px;"
                   oninput="const v=this.value; OL.reRenderPreservingFocus(() => { OL._taskParentPickerState.query = v; OL.renderTaskParentPickerStep(); })" id="task-parent-search">
            <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:20px;">
                <div>
                    <div class="tiny bold uppercase muted" style="margin-bottom:2px;">Requests</div>
                    <div class="tiny muted" style="margin-bottom:6px;">A task can apply to more than one — check every request it belongs to.</div>
                    <div style="display:grid; gap:4px; max-height:320px; overflow:auto;">
                        ${requests.length ? requests.map(r => {
                            const checked = linkedRequestIds.includes(String(r.id));
                            const resIds = requestResourceIds(r);
                            const linkedResourceIds = (linksForTask(task).find(l => l.requestId === String(r.id))?.resourceIds || []).map(String);
                            const showResourceScoping = checked && resIds.length > 1;
                            const resourceLookup = (id) => (client.projectData?.localResources || []).find(res => res.id === id) || (state.master?.resources || []).find(res => res.id === id) || null;

                            return `
                            <div>
                                <div class="tiny" style="display:flex; align-items:center; gap:6px; padding:7px 10px; border:1px solid var(--line); border-radius:6px; cursor:pointer; color:#64c6a2; ${checked ? 'border-color:#64c6a2; background:rgba(100,198,162,0.1);' : ''}" onclick="OL.toggleTaskRequestLink('${st.clientId}', '${st.taskId}', '${esc(String(r.id))}')">
                                    <input type="checkbox" ${checked ? 'checked' : ''} style="pointer-events:none;" tabindex="-1">
                                    <i data-lucide="git-pull-request" style="width:10px;height:10px;"></i> ${esc(OL.requestItemTitle(client, r))}
                                </div>
                                ${showResourceScoping ? `
                                    <div style="margin:4px 0 2px 20px; padding-left:8px; border-left:2px solid rgba(100,198,162,0.25); display:grid; gap:3px;">
                                        <span class="tiny muted" style="font-size:9px;">Scope to specific resource(s) — leave unchecked for the whole request</span>
                                        ${resIds.map(resId => {
                                            const res = resourceLookup(resId);
                                            const resChecked = linkedResourceIds.includes(String(resId));
                                            return `
                                            <div class="tiny" style="display:flex; align-items:center; gap:6px; padding:4px 8px; border-radius:5px; cursor:pointer; ${resChecked ? 'background:rgba(100,198,162,0.08);' : ''}" onclick="event.stopPropagation(); OL.toggleTaskResourceLink('${st.clientId}', '${st.taskId}', '${esc(String(r.id))}', '${esc(String(resId))}')">
                                                <input type="checkbox" ${resChecked ? 'checked' : ''} style="pointer-events:none;" tabindex="-1">
                                                ${esc(res?.name || 'Resource')}
                                            </div>`;
                                        }).join('')}
                                    </div>
                                ` : ''}
                            </div>`;
                        }).join('') : `<div class="tiny muted">No open requests.</div>`}
                    </div>
                </div>
                <div>
                    <div class="tiny bold uppercase muted" style="margin-bottom:6px;">Resources</div>
                    <button class="btn tiny soft" style="width:100%; margin-bottom:6px;" onclick="OL.setTaskParent('${st.clientId}', '${st.taskId}', null, null)">Clear resource / event</button>
                    <div style="display:grid; gap:4px; max-height:320px; overflow:auto;">
                        ${resources.length ? resources.map(r => `
                            <div class="tiny" style="padding:7px 10px; border:1px solid var(--line); border-radius:6px; cursor:pointer; ${task.parentResourceId === r.id ? 'border-color:var(--accent); background:rgba(var(--accent-rgb),0.08);' : ''}" onclick="OL.setTaskParent('${st.clientId}', '${st.taskId}', 'resource', '${r.id}')">${esc(r.name)}</div>
                        `).join('') : `<div class="tiny muted">No resources.</div>`}
                    </div>
                </div>
                <div>
                    <div class="tiny bold uppercase muted" style="margin-bottom:6px;">Events</div>
                    <div style="display:grid; gap:4px; max-height:320px; overflow:auto;">
                        ${events.length ? events.map(e => `
                            <div class="tiny" style="padding:7px 10px; border:1px solid var(--line); border-radius:6px; cursor:pointer; ${task.parentEventId === e.id ? 'border-color:var(--accent); background:rgba(var(--accent-rgb),0.08);' : ''}" onclick="OL.setTaskParent('${st.clientId}', '${st.taskId}', 'event', '${e.id}')">${esc(e.title)} <span class="muted">${e.start ? new Date(e.start).toLocaleDateString() : ''}</span></div>
                        `).join('') : `<div class="tiny muted">No events for this project yet.</div>`}
                    </div>
                </div>
            </div>
            </div>
        </div>
    `;
    OL.showOverlayModal(content);
    if (window.lucide) lucide.createIcons();
    document.getElementById('task-parent-search')?.focus();
};

// Toggles this task's link to a request on/off — resourceIds stays empty
// (request-level) here; scoping a link to specific resources within a
// multi-resource request isn't exposed in this picker yet (see BUILD_NOTES).
// Re-renders the picker in place rather than closing it, so several requests
// can be checked in one sitting.
OL.toggleTaskRequestLink = function(clientId, taskId, requestId) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);
        if (!task) return;
        if (requestIdsForTask(task).includes(String(requestId))) removeLink(task, requestId);
        else addLink(task, requestId, []);
    }, clientId);
    OL.reRenderPreservingFocus(() => OL.renderTaskParentPickerStep());
};

// Narrows (or widens) an already-checked request link to specific
// resource(s) within it — only shown/reachable for requests with more than
// one resource (see the "Scope to specific resource(s)" sub-list above).
// Unchecking the last scoped resource falls back to request-level
// (resourceIds: []) rather than deleting the link, since the request itself
// is still checked — dropToRequestLevel:true on removeResourceFromLink.
OL.toggleTaskResourceLink = function(clientId, taskId, requestId, resourceId) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);
        if (!task) return;
        const link = linksForTask(task).find((l) => l.requestId === String(requestId));
        const alreadyScoped = (link?.resourceIds || []).map(String).includes(String(resourceId));
        if (alreadyScoped) removeResourceFromLink(task, requestId, resourceId, true);
        else addLink(task, requestId, [resourceId]);
    }, clientId);
    OL.reRenderPreservingFocus(() => OL.renderTaskParentPickerStep());
};

OL.setTaskParent = function(clientId, taskId, type, id) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);
        if (!task) return;
        // Request links are handled by toggleTaskRequestLink above — this
        // function now only ever touches the resource/event axes, which
        // stay single-select (a task is about at most one resource or
        // event at a time, unlike requests).
        task.parentResourceId = type === 'resource' ? id : null;
        task.parentEventId = type === 'event' ? id : null;
    }, clientId);

    OL.reRenderPreservingFocus(() => OL.renderTaskParentPickerStep());
};

OL.toggleCustomRecurrence = function(taskId) {
    const el = document.getElementById(`rec-custom-${taskId}`);
    if (!el) throw new Error('Custom repeat editor not found on this task.');
    el.style.display = el.style.display === 'none' ? 'block' : 'none';
};

OL.onTaskRecurrenceSelect = function(clientId, taskId, key) {
    if (key === 'custom') { OL.toggleCustomRecurrence(taskId); return; }
    OL.setTaskRecurrence(clientId, taskId, key);
};

OL.syncCustomRecurrenceEnd = function(taskId) {
    const kind = document.getElementById(`rec-e-${taskId}`)?.value;
    const u = document.getElementById(`rec-u-${taskId}`), c = document.getElementById(`rec-c-wrap-${taskId}`);
    if (!u || !c) throw new Error('Custom repeat editor not found on this task.');
    u.style.display = kind === 'date' ? 'inline-block' : 'none';
    c.style.display = kind === 'count' ? 'inline-flex' : 'none';
};

OL.applyCustomRecurrence = async function(clientId, taskId) {
    const fail = (msg) => { alert(msg); throw new Error(`Custom repeat: ${msg}`); };
    const n = Number(document.getElementById(`rec-n-${taskId}`)?.value);
    const freq = document.getElementById(`rec-f-${taskId}`)?.value;
    const endKind = document.getElementById(`rec-e-${taskId}`)?.value;
    const dayMode = document.getElementById(`rec-m-${taskId}`)?.value === 'exclude' ? 'exclude' : 'include';
    const days = Array.from(document.querySelectorAll(`.rec-d-${taskId}:checked`)).map(el => Number(el.value));
    if (!Number.isInteger(n) || n < 1 || n > 365) fail('Enter a whole number from 1 to 365.');
    if (!['daily', 'weekdays', 'weekly', 'monthly', 'yearly'].includes(freq)) fail(`Unknown frequency "${freq}".`);
    if (dayMode === 'exclude' && days.length === 7) fail('Every day is excluded. Uncheck at least one day.');
    let until = '', count = 0;
    if (endKind === 'date') {
        until = document.getElementById(`rec-u-${taskId}`)?.value || '';
        if (!until) fail('Pick an end date, or choose Never.');
        if (until < OL.localDateStr()) fail('The end date is already past.');
    } else if (endKind === 'count') {
        count = Number(document.getElementById(`rec-c-${taskId}`)?.value);
        if (!Number.isInteger(count) || count < 2 || count > 999) fail('Enter a whole number of times from 2 to 999.');
    }
    let found = false;
    await updateAndSync(() => {
        const task = state.clients?.[clientId]?.projectData?.clientTasks?.find(t => t.id === taskId);
        if (!task) return;
        found = true;
        task.recurrence = { freq, interval: n, ...(days.length ? { days, dayMode } : {}), ...(until ? { until } : {}), ...(count ? { count } : {}) };
        task.recurrenceIndex = 1; // the count starts at this task
        delete task.recurrenceNextId; // re-arm if it was set on an already-closed task
    }, clientId);
    if (!found) throw new Error('Custom repeat: task not found, nothing was saved.');
    OL.openTaskInContext(clientId, taskId);
};

OL.setTaskRecurrence = function(clientId, taskId, presetKey) {
    if (presetKey === 'custom') return;
    const preset = (OL.RECURRENCE_PRESETS || {})[presetKey];
    updateAndSync(() => {
        const task = state.clients?.[clientId]?.projectData?.clientTasks?.find(t => t.id === taskId);
        if (!task) return;
        if (!preset || !preset.freq) { delete task.recurrence; return; }
        task.recurrence = { freq: preset.freq, interval: preset.interval || 1 };
        delete task.recurrenceNextId; // re-arm if it was set on an already-closed task
    }, clientId);
    OL.openTaskInContext(clientId, taskId);
};

OL.updateTaskTitle = function(clientId, taskId, newTitle) {
    const trimmed = (newTitle || '').trim();
    if (!trimmed) return; // don't allow blanking the title out

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t =>
            String(t.id) === String(taskId) || String(t.key) === String(taskId)
        );
        if (task) {
            task.title = trimmed;
            task.name = trimmed;
        }
    }, clientId);

    OL.refreshTaskView();
};

OL.updateTaskDescriptionRich = function(clientId, taskId, rawHtml) {
    const html = OL.linkifyHtml(OL.sanitizeCommentHtml(rawHtml || ''));
    const text = OL.htmlToPlainText(html);
    const task = state.clients?.[clientId]?.projectData?.clientTasks?.find(t => String(t.id) === String(taskId) || String(t.key) === String(taskId));
    if (!task || ((task.descriptionHtml || '') === html && (task.description || '') === text)) return;
    updateAndSync(() => {
        task.descriptionHtml = html;
        task.description = text;
    }, clientId);
};

OL.updateTaskDescription = function(clientId, taskId, newDescription) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t =>
            String(t.id) === String(taskId) || String(t.key) === String(taskId)
        );
        if (task) { task.description = newDescription; delete task.descriptionHtml; }
    }, clientId);
};

// Appends a structured entry to a task's activity log rather than into its
// description — anything that used to narrate itself into the description
// (guide links, etc.) should call this instead. Not yet wired into status/
// assignee/due-date changes; just the how-to guide linking for now.
// Itemized time on a task: who, when, how long. Shown to clients and staff.
// Time logged before itemizing existed has no entries; it shows as one "earlier time" line.
OL.renderTaskTimeLogHTML = function(task) {
    const entries = (Array.isArray(task.timeLog) ? task.timeLog : []).slice()
        .sort((a, b) => new Date(b.end || b.start || 0) - new Date(a.end || a.start || 0));
    const totalMin = Math.round(Number(task.loggedHours || task.hoursLogged || 0) * 60);
    const itemizedMin = entries.reduce((s, e) => s + Number(e.minutes || 0), 0);
    const earlierMin = totalMin - itemizedMin;
    if (!entries.length && totalMin <= 0) return '';

    const dur = (m) => {
        const sign = m < 0 ? '−' : '';
        const a = Math.abs(Math.round(m));
        const h = Math.floor(a / 60), mm = a % 60;
        return sign + (h ? `${h}h ${String(mm).padStart(2, '0')}m` : `${mm}m`);
    };
    const when = (e) => {
        if (!e.end && !e.start) return 'No date';
        const d = new Date(e.end || e.start);
        if (isNaN(d)) return '';
        const day = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
        const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        return e.start && e.end ? `${day}, ${time(e.start)} – ${time(e.end)}` : day;
    };
    const SOURCE = { timer: 'Timer', manual: 'Added', adjustment: 'Adjusted', automation: 'From meeting', chrome_extension: 'Timer (extension)' };
    const row = (left, sub, right, muted) => `
        <div style="display:flex; justify-content:space-between; gap:10px; padding:6px 0; border-top:1px solid var(--line);${muted ? ' opacity:0.75;' : ''}">
            <div style="min-width:0;">
                <div class="tiny" style="font-weight:600;">${left}</div>
                ${sub ? `<div class="tiny muted" style="overflow:hidden; text-overflow:ellipsis;">${sub}</div>` : ''}
            </div>
            <div class="tiny monospace bold" style="flex-shrink:0; color:var(--accent);">${right}</div>
        </div>`;

    return `
        <div style="margin-bottom:20px; background:rgba(255,255,255,0.02); padding:14px; border-radius:6px; border:1px solid var(--line);">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                <label class="bold tiny uppercase muted" style="margin:0;">
                    <i data-lucide="clock" style="width:12px;height:12px;vertical-align:sub;"></i> Time Log
                </label>
                <span class="tiny bold" style="color:var(--accent);">Total ${dur(totalMin)}</span>
            </div>
            <div style="max-height:220px; overflow:auto;">
                ${entries.map(e => row(
                    `${esc(e.by || 'Sphynx Team')} <span class="muted" style="font-weight:400;">· ${esc(SOURCE[e.source] || 'Logged')}</span>`,
                    [esc(when(e)), e.note ? esc(e.note) : ''].filter(Boolean).join(' · '),
                    dur(e.minutes)
                )).join('')}
                ${earlierMin > 0 ? row('Earlier time', 'Logged before itemized entries were recorded', dur(earlierMin), true) : ''}
            </div>
        </div>`;
};

OL.logTaskActivity = function(clientId, taskId, text) {
    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t =>
            String(t.id) === String(taskId) || String(t.key) === String(taskId)
        );
        if (task) {
            if (!task.activityLog) task.activityLog = [];
            task.activityLog.push({
                text,
                user: OL.getCurrentUserName ? OL.getCurrentUserName() : 'Sphynx Team',
                ts: Date.now()
            });
        }
    }, clientId);
};

// -------------------------------------------------------------
// INLINE ROW TITLE EDIT — swaps the title cell (wherever it's rendered:
// master task manager, client workspace list, etc.) into a text input
// without opening the full task modal. Saves on blur/Enter via the same
// OL.updateTaskTitle used by the modal.
// -------------------------------------------------------------
OL.startInlineTaskTitleEdit = function(clientId, taskId) {
    const cell = document.getElementById(`task-title-display-${taskId}`);
    if (!cell) return;

    const client = state.clients?.[clientId];
    const task = client?.projectData?.clientTasks?.find(t =>
        String(t.id) === String(taskId) || String(t.key) === String(taskId)
    );
    if (!task) return;

    cell.outerHTML = `
        <div class="task-title-cell" id="task-title-display-${taskId}" style="flex:1; min-width:0; max-width:100%;" onclick="event.stopPropagation();">
            <input type="text" id="task-title-inline-input-${taskId}" class="modal-input tiny"
                   value="${esc(task.title || task.name || '')}"
                   style="width:100%; box-sizing:border-box; font-weight:600; font-size:13px;"
                   onblur="OL.saveInlineTaskTitleEdit('${clientId}', '${taskId}')"
                   onkeydown="if(event.key==='Enter'){ this.blur(); } if(event.key==='Escape'){ OL.refreshTaskView(); }">
        </div>
    `;
    const input = document.getElementById(`task-title-inline-input-${taskId}`);
    if (input) { input.focus(); input.select(); }
};

OL.saveInlineTaskTitleEdit = function(clientId, taskId) {
    const input = document.getElementById(`task-title-inline-input-${taskId}`);
    if (!input) return;
    OL.updateTaskTitle(clientId, taskId, input.value);
};

OL.addTaskComment = function(clientId, taskId) {
    const editor = document.getElementById(`task-comment-editor-${taskId}`);
    const text = (editor?.innerText || '').trim();
    if (!text) return;
    // The toolbar above the editor (Bold/Italic/Lists/Link) runs
    // document.execCommand on this contenteditable, which produces real
    // HTML — but this used to only ever save `.innerText`, throwing all of
    // that formatting away on Post even though it displayed correctly
    // while typing. `html` now captures the sanitized rich version;
    // `text` stays as the plain-text fallback (also still used for mention
    // detection and search, and for rendering any comment posted before
    // this change, which only ever has `text`).
    const html = OL.sanitizeCommentHtml(editor.innerHTML);
    const author = (OL.getCurrentUserName ? OL.getCurrentUserName() : '') || 'Sphynx Team';
    const mentions = OL.extractMentions(text);
    // A client's own comments are always visible to them; staff choose with the "Client can view" checkbox.
    const byClient = OL.isClientViewer();
    const clientVisible = byClient || !!document.getElementById(`task-comment-client-${taskId}`)?.checked;

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = OL._findCommentHost(clientId, taskId);
        if (task) {
            if (!task.comments) task.comments = [];
            task.comments.push({ id: uid(), author, text, html, mentions, date: new Date().toISOString(), ...(clientVisible ? { clientVisible: true } : {}), ...(byClient ? { byClient: true } : {}) });
        }
    }, clientId);

    // Notify anyone @mentioned (email only — in-app is computed on demand
    // from this same comment data, see features/notifications.js).
    if (typeof OL.notifyEvent === 'function') {
        const client = state.clients?.[clientId];
        const task = OL._findCommentHost(clientId, taskId);
        (mentions || []).forEach(m => {
            OL.notifyEvent('newComment', m.name, {
                subject: `${author} mentioned you on "${task?.title || task?.name || 'a task'}"`,
                body: text
            });
        });
    }

    if (editor) editor.innerHTML = '';

    const client = state.clients?.[clientId];
    const task = OL._findCommentHost(clientId, taskId);
    const sidebar = document.getElementById(`task-comments-sidebar-${taskId}`);
    if (sidebar && task) {
        sidebar.innerHTML = OL.renderTaskCommentsSidebarHTML(client, task);
        if (window.lucide) lucide.createIcons();
    }
};

OL.markTaskCommentViewed = function(clientId, taskId, commentId) {
    const currentUserName = OL.getCurrentUserName ? OL.getCurrentUserName() : 'Sphynx Team';

    const saved = updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = OL._findCommentHost(clientId, taskId);
        const comment = task?.comments?.find(c => c.id === commentId);
        if (comment) {
            if (!comment.viewedBy) comment.viewedBy = [];
            if (!comment.viewedBy.some(v => v.name === currentUserName)) {
                comment.viewedBy.push({ name: currentUserName, date: new Date().toISOString() });
            }
        }
    }, clientId);

    const client = state.clients?.[clientId];
    const task = OL._findCommentHost(clientId, taskId);
    const sidebar = document.getElementById(`task-comments-sidebar-${taskId}`);
    if (sidebar && task) {
        sidebar.innerHTML = OL.renderTaskCommentsSidebarHTML(client, task);
        if (window.lucide) lucide.createIcons();
    }
    return saved;
};

OL._editingTaskCommentId = null;

OL.startEditTaskComment = function(clientId, taskId, commentId) {
    OL._editingTaskCommentId = commentId;
    const client = state.clients?.[clientId];
    const task = OL._findCommentHost(clientId, taskId);
    const sidebar = document.getElementById(`task-comments-sidebar-${taskId}`);
    if (sidebar && task) {
        sidebar.innerHTML = OL.renderTaskCommentsSidebarHTML(client, task);
        if (window.lucide) lucide.createIcons();
        const editor = document.getElementById(`task-comment-edit-editor-${commentId}`);
        if (editor) { editor.focus(); document.execCommand && document.execCommand('selectAll', false, null); }
    }
};

OL.cancelEditTaskComment = function(clientId, taskId) {
    OL._editingTaskCommentId = null;
    const client = state.clients?.[clientId];
    const task = OL._findCommentHost(clientId, taskId);
    const sidebar = document.getElementById(`task-comments-sidebar-${taskId}`);
    if (sidebar && task) {
        sidebar.innerHTML = OL.renderTaskCommentsSidebarHTML(client, task);
        if (window.lucide) lucide.createIcons();
    }
};

OL.saveEditedTaskComment = function(clientId, taskId, commentId) {
    const editor = document.getElementById(`task-comment-edit-editor-${commentId}`);
    if (!editor) return;
    const text = (editor.innerText || '').trim();
    if (!text) { alert('Comment can\'t be empty — delete it instead if you want it gone.'); return; }
    const html = OL.sanitizeCommentHtml(editor.innerHTML);
    const mentions = OL.extractMentions(text);

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = OL._findCommentHost(clientId, taskId);
        const comment = task?.comments?.find(c => c.id === commentId);
        if (comment) {
            comment.text = text;
            comment.html = html;
            comment.mentions = mentions;
            comment.editedDate = new Date().toISOString();
        }
    }, clientId);

    OL._editingTaskCommentId = null;
    const client = state.clients?.[clientId];
    const task = OL._findCommentHost(clientId, taskId);
    const sidebar = document.getElementById(`task-comments-sidebar-${taskId}`);
    if (sidebar && task) {
        sidebar.innerHTML = OL.renderTaskCommentsSidebarHTML(client, task);
        if (window.lucide) lucide.createIcons();
    }
};

OL.deleteTaskComment = function(clientId, taskId, commentId) {
    if (!confirm('Delete this comment? This can\'t be undone.')) return;

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = OL._findCommentHost(clientId, taskId);
        if (task?.comments) {
            task.comments = task.comments.filter(c => c.id !== commentId);
        }
    }, clientId);

    const client = state.clients?.[clientId];
    const task = OL._findCommentHost(clientId, taskId);
    const sidebar = document.getElementById(`task-comments-sidebar-${taskId}`);
    if (sidebar && task) {
        sidebar.innerHTML = OL.renderTaskCommentsSidebarHTML(client, task);
        if (window.lucide) lucide.createIcons();
    }
};

OL._editingLinkedEmailNoteId = null;

OL.loadLinkedEmailsForTask = async function(taskId) {
    const container = document.getElementById('linked-emails-list');
    let { data, error } = await db
        .from('gmail_messages')
        .select('id, sender, subject, snippet, date, note, note_html, body')
        .eq('linked_task_id', taskId)
        .order('date', { ascending: false });
    if (error && /note_html/.test(error.message || '')) {
        ({ data, error } = await db.from('gmail_messages').select('id, sender, subject, snippet, date, note, body').eq('linked_task_id', taskId).order('date', { ascending: false }));
    }

    if (!container) return; // modal already closed before this resolved

    if (error) {
        container.innerHTML = `<span style="color:#ef4444;">Failed to load linked emails.</span>`;
        return;
    }
    if (!data || !data.length) {
        container.innerHTML = `No emails linked yet — use the icon on an email in Communications to link one here.`;
        return;
    }

    container.innerHTML = `
        <div style="display:grid; gap:6px; min-width:0; width:100%; box-sizing:border-box;">
            ${data.map(m => {
                const isEditing = OL._editingLinkedEmailNoteId === m.id;
                const displayText = m.note || m.body || m.snippet || '';

                return `
                <div style="padding:8px; background:rgba(255,255,255,0.02); border:1px solid var(--line); border-radius:6px; min-width:0; width:100%; box-sizing:border-box; overflow-x:hidden;">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px; cursor:pointer;" onclick="OL.openGmailMessageModal('${m.id}')" title="Open full email">
                        <div style="min-width:0; flex:1; overflow-wrap:anywhere; word-break:break-word;">
                            <strong style="display:block; overflow-wrap:anywhere; word-break:break-word;">${esc(m.subject || 'No Subject')}</strong>
                            <div class="muted" style="overflow-wrap:anywhere; word-break:break-word;">${esc(m.sender)}${m.date ? ` · ${new Date(m.date).toLocaleDateString()}` : ''}</div>
                        </div>
                        <div style="display:flex; gap:4px; flex-shrink:0;">
                            <button class="btn tiny soft" style="padding:2px 5px;" title="Unlink this email from the task" onclick="event.stopPropagation(); OL.unlinkEmailFromTask('${taskId}', '${m.id}')"><i data-lucide="unlink" style="width:10px;height:10px;"></i></button>
                            <i data-lucide="external-link" style="width:12px;height:12px; margin-top:4px; color:var(--muted);"></i>
                        </div>
                    </div>
                    ${isEditing ? `
                        <div style="margin-top:6px; min-width:0; width:100%;" onclick="event.stopPropagation();">
                            ${OL.renderRichTextField({ id: `linked-email-note-${m.id}`, html: OL.richHtmlFor(m.note_html, displayText), minHeight: 160 })}
                            <div style="display:flex; justify-content:flex-end; gap:6px; margin-top:4px;">
                                <button class="btn tiny soft" onclick="OL.cancelEditLinkedEmailNote('${taskId}')">Cancel</button>
                                <button class="btn tiny primary" onclick="OL.saveLinkedEmailNote('${taskId}', '${m.id}')">Save Note</button>
                            </div>
                        </div>
                    ` : (displayText ? `
                        <div style="margin-top:6px; padding-top:6px; border-top:1px dashed rgba(255,255,255,0.06); display:flex; justify-content:space-between; align-items:flex-start; gap:8px; min-width:0; width:100%;" onclick="event.stopPropagation();">
                            <div class="muted ol-richtext-view" style="${m.note_html ? '' : 'white-space:pre-wrap;'} overflow-wrap:anywhere; word-break:break-word; line-height:1.4; flex:1; min-width:0;">${m.note_html ? OL.sanitizeCommentHtml(m.note_html) : esc(displayText)}</div>
                            <button class="btn tiny soft" style="flex-shrink:0; padding:2px 5px;" title="Edit note" onclick="OL.startEditLinkedEmailNote('${taskId}', '${m.id}')"><i data-lucide="pencil" style="width:10px;height:10px;"></i></button>
                        </div>
                    ` : `
                        <div style="margin-top:6px; padding-top:6px; border-top:1px dashed rgba(255,255,255,0.06); display:flex; justify-content:flex-end;" onclick="event.stopPropagation();">
                            <button class="btn tiny soft" onclick="OL.startEditLinkedEmailNote('${taskId}', '${m.id}')"><i data-lucide="pencil" style="width:10px;height:10px;"></i> Add note</button>
                        </div>
                    `)}
                </div>
                `;
            }).join('')}
        </div>
    `;
    if (window.lucide) lucide.createIcons();
};

// Removes just the task link (project/resource links stay). link_locked
// keeps auto-link from putting it straight back.
OL.unlinkEmailFromTask = async function(taskId, messageId) {
    if (!confirm('Unlink this email from the task?')) return;
    const { error } = await db.from('gmail_messages').update({ linked_task_id: null, link_locked: true }).eq('id', messageId);
    if (error) { alert('Failed to unlink: ' + error.message); return; }
    OL.loadLinkedEmailsForTask(taskId);
};

OL.startEditLinkedEmailNote = function(taskId, messageId) {
    OL._editingLinkedEmailNoteId = messageId;
    OL.loadLinkedEmailsForTask(taskId);
};

OL.cancelEditLinkedEmailNote = function(taskId) {
    OL._editingLinkedEmailNoteId = null;
    OL.loadLinkedEmailsForTask(taskId);
};

OL.saveLinkedEmailNote = async function(taskId, messageId) {
    const editor = document.getElementById(`linked-email-note-${messageId}`);
    if (!editor) return;
    // Intentionally allows saving back to empty — clearing it out is a valid edit.
    const note_html = OL.sanitizeCommentHtml(editor.innerHTML || '');
    const note = OL.htmlToPlainText(note_html);

    let { error } = await db.from('gmail_messages').update({ note, note_html }).eq('id', messageId);
    // note_html arrives with this release's migration; until it's run, keep saving the text.
    if (error && /note_html/.test(error.message || '')) ({ error } = await db.from('gmail_messages').update({ note }).eq('id', messageId));
    if (error) { alert('Failed to save note: ' + error.message); return; }

    OL._editingLinkedEmailNoteId = null;
    OL.loadLinkedEmailsForTask(taskId);
};

// Converts a decimal-hours value (as stored on the task) to whole hours +
// minutes for display in H/M input pairs, and back again when saving.
OL.decimalHoursToHM = function(decimalHours) {
    const total = Math.max(0, Number(decimalHours) || 0);
    const h = Math.floor(total);
    const m = Math.round((total - h) * 60);
    // Rounding minutes up to 60 (e.g. 1.999h) should roll into the next hour
    return m >= 60 ? { h: h + 1, m: 0 } : { h, m };
};
OL.hmToDecimalHours = function(h, m) {
    return (Number(h) || 0) + (Number(m) || 0) / 60;
};

OL.openEditTaskTimeModal = function(clientId, taskId) {
    const client = state.clients?.[clientId];
    const task = client?.projectData?.clientTasks?.find(t => t.id === taskId || t.key === taskId);
    if (!task) return;

    const currentHours = Number(task.loggedHours || task.hoursLogged || 0);
    const { h: currentH, m: currentM } = OL.decimalHoursToHM(currentHours);

    const content = `
        <div style="padding: 20px; max-width: 500px; width: 100%;" onclick="event.stopPropagation()">
            <div class="modal-header" style="display:flex; justify-content:space-between; align-items:center; border-bottom: 1px solid var(--line); padding-bottom: 12px; margin-bottom: 15px;">
                <h3 style="margin:0; display:flex; align-items:center; gap:8px;">
                    <i data-lucide="pencil" style="width:18px;height:18px;color:var(--accent);"></i>
                    Retroactive Time Adjustment
                </h3>
                <button class="btn tiny soft" onclick="OL.closeModal()">✕</button>
            </div>

            <div class="modal-body">
                <div style="margin-bottom: 15px; background: rgba(255,255,255,0.02); padding: 10px; border-radius: 6px; border: 1px solid var(--line);">
                    <strong style="display:block; font-size:13px;">${esc(task.title || task.name)}</strong>
                    <div class="tiny muted" style="margin-top:2px;">${esc(client.meta?.name || clientId)}</div>
                </div>

                <form onsubmit="event.preventDefault(); OL.saveTaskTimeEdit('${clientId}', '${taskId}');">
                    <div style="margin-bottom: 15px;">
                        <label class="bold tiny uppercase muted" style="display:block; margin-bottom:5px;">Total Time Logged (this is the running total of every entry on this task):</label>
                        <div style="display:flex; gap:8px; align-items:center;">
                            <input type="number" step="1" min="0" id="edit-task-hours-h" class="modal-input" value="${currentH}" required style="width:100%;" placeholder="Hours">
                            <span class="tiny muted">h</span>
                            <input type="number" step="1" min="0" max="59" id="edit-task-hours-m" class="modal-input" value="${currentM}" required style="width:100%;" placeholder="Minutes">
                            <span class="tiny muted">m</span>
                        </div>
                    </div>

                    <div style="margin-bottom: 20px;">
                        <label class="bold tiny uppercase muted" style="display:block; margin-bottom:5px;">Audit Note / Reason for Change:</label>
                        <textarea id="edit-task-note" class="modal-input" placeholder="e.g. Corrected extra stopwatch run time, added offline call time..." style="height: 70px; width:100%; font-size:12px;">${esc(task.timeAuditNote || '')}</textarea>
                    </div>

                    <div style="display:flex; justify-content:flex-end; gap: 10px;">
                        <button type="button" class="btn soft tiny" onclick="OL.closeModal()">Cancel</button>
                        <button type="submit" class="btn primary tiny" style="font-weight:bold;">Save Adjustments</button>
                    </div>
                </form>
            </div>
        </div>
    `;

    OL.showOverlayModal(content);
};

OL.saveTaskTimeEdit = function(clientId, taskId) {
    const hoursPart = parseInt(document.getElementById('edit-task-hours-h')?.value, 10);
    const minsPart = parseInt(document.getElementById('edit-task-hours-m')?.value, 10);
    const noteVal = document.getElementById('edit-task-note')?.value;

    if (isNaN(hoursPart) || hoursPart < 0 || isNaN(minsPart) || minsPart < 0 || minsPart > 59) {
        alert("Please enter a valid number of hours and minutes (0-59).");
        return;
    }

    const hoursVal = OL.hmToDecimalHours(hoursPart, minsPart);

    updateAndSync(() => {
        const client = state.clients?.[clientId];
        const task = client?.projectData?.clientTasks?.find(t => t.id === taskId || t.key === taskId);
        if (task) {
            const before = Number(task.loggedHours || task.hoursLogged || 0);
            task.loggedHours = hoursVal;
            task.hoursLogged = hoursVal;
            task.timeAuditNote = noteVal || '';
            if (Math.round((hoursVal - before) * 60) !== 0) {
                OL.recordTaskTimeEntry(task, hoursVal - before, { source: 'adjustment', note: noteVal || 'Total adjusted' });
            }
        }
    }, clientId);

    if (typeof OL.closeModal === 'function') OL.closeModal();
    OL.refreshTaskView();
};

// A stable, always-findable "no specific client" home for tasks that
// don't belong to one project — created lazily on first use, then reused
// (never duplicated) since it's keyed by a fixed id rather than name match.
OL.GENERAL_PROJECT_ID = 'general-business-ops';

OL.ensureGeneralProject = function() {
    if (state.clients[OL.GENERAL_PROJECT_ID]) return state.clients[OL.GENERAL_PROJECT_ID];

    state.clients[OL.GENERAL_PROJECT_ID] = {
        id: OL.GENERAL_PROJECT_ID,
        publicToken: "access_" + Math.random().toString(36).slice(2, 12),
        meta: {
            name: "General / Business Ops",
            onboarded: new Date().toLocaleDateString(),
            status: "Active"
        },
        modules: {
            checklist: true, apps: false, functions: false, resources: false,
            scoping: false, analysis: false, "how-to": false, team: false, errors: true
        },
        permissions: {
            apps: "full", functions: "full", resources: "full", scoping: "full",
            checklist: "full", team: "full", "how-to": "full", analysis: "full"
        },
        projectData: {
            localApps: [], localFunctions: [], localAnalyses: [], localResources: [],
            localHowTo: [], scopingSheets: [{ id: "initial", lineItems: [] }],
            clientTasks: [], teamMembers: [], stages: [], workflows: []
        },
        sharedMasterIds: []
    };
    return state.clients[OL.GENERAL_PROJECT_ID];
};

OL.createGlobalQuickTask = function() {
    let clientId = document.getElementById('quick-task-client')?.value;
    const title = document.getElementById('quick-task-title')?.value;
    const assignee = document.getElementById('quick-task-assignee')?.value || 'Sphynx Task';
    const status = document.getElementById('quick-task-status')?.value || 'Pending Sphynx Action';
    // Client tasks have no due date of their own.
    const dueDate = (OL.computeIsClientTask(assignee) || OL.quickAssigneeIsThirdParty(assignee, clientId)) ? '' : (document.getElementById('quick-task-duedate')?.value || '');
    const requestId = (document.getElementById('quick-task-request')?.value || '').replace(/^__new__$/, '');

    if (!title) {
        alert("Please provide a task title.");
        return;
    }

    // No client picked — home it in the General / Business project instead
    // of forcing a pick. Created on first use, reused every time after.
    if (!clientId) clientId = OL.ensureGeneralProject().id;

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
            isClientTask: OL.computeIsClientTask(assignee),
            loggedHours: 0,
            createdAt: new Date().toISOString()
        };

        if (requestId) addLink(newTask, requestId, []);   // a request-level link, the same as ticking it in the task's Requests list
        client.projectData.clientTasks.unshift(newTask);
    }, clientId);

    const inputTitle = document.getElementById('quick-task-title');
    if (inputTitle) inputTitle.value = '';
    const requestSel = document.getElementById('quick-task-request');
    if (requestSel) requestSel.value = '';

    OL.renderBusinessTaskManager();
};

// -------------------------------------------------------------
// "+ Request" — the Add button's alternative to "+ Task". A Request is a
// scoping-sheet line item (it needs a Resource, not just a title), so
// this can't reuse the quick-task form directly — it opens a small
// resource picker instead, scoped to whichever client is currently
// selected in that same form. Deliberately a self-contained copy of the
// core of features/scoping.js's addResourceToScope/executeScopeAdd rather
// than calling those directly: those operate on getActiveClient()
// (state.activeClientId) and finish by calling renderScopingSheet(), both
// of which assume you're already on that client's Scoping tab — calling
// them from here would either silently target the wrong client or blow
// away the Task Manager view they were called from. This version takes
// clientId explicitly and returns to the Task Manager when done.
// -------------------------------------------------------------
OL.openQuickRequestPicker = function() {
    const clientId = document.getElementById('quick-task-client')?.value;
    if (!clientId) {
        alert("Pick a client in the field above first — a Request is a scoping-sheet line item for one client, so it needs one selected (General/Business tasks don't have a scoping sheet).");
        return;
    }
    const client = state.clients[clientId];
    if (!client) return;

    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Add Request — ${esc(client.meta?.name || clientId)}</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        </div>
        <div class="modal-body">
            <div class="search-map-container">
                <input type="text" class="modal-input"
                       placeholder="Click to view library or search..."
                       onfocus="OL.filterQuickRequestResources('', '${clientId}')"
                       oninput="OL.filterQuickRequestResources(this.value, '${clientId}')"
                       autofocus>
                <div id="quick-request-search-results" class="search-results-overlay" style="margin-top:15px;"></div>
            </div>
        </div>
    `;
    openModal(html);
};

OL.filterQuickRequestResources = function(query, clientId) {
    const listEl = document.getElementById("quick-request-search-results");
    if (!listEl) return;

    const q = (query || "").toLowerCase().trim();
    const client = state.clients[clientId];
    const existingIds = (client?.projectData?.scopingSheets?.[0]?.lineItems || []).map(i => i.resourceId);

    const masterSource = (state.master.resources || []).map(r => ({ ...r, origin: 'Master' }));
    const localSource = (client?.projectData?.localResources || []).map(r => ({ ...r, origin: 'Local' }));
    const localMasterRefs = localSource.map(r => r.masterRefId);
    const filteredMaster = masterSource.filter(m => !localMasterRefs.includes(m.id));
    const combined = [...localSource, ...filteredMaster];

    const matches = combined.filter(res => res.name.toLowerCase().includes(q) && !existingIds.includes(res.id));
    const masterMatches = matches.filter(m => m.origin === 'Master').sort((a, b) => a.name.localeCompare(b.name));
    const localMatches = matches.filter(m => m.origin === 'Local').sort((a, b) => a.name.localeCompare(b.name));

    let html = "";
    if (localMatches.length > 0) {
        html += `<div class="search-group-header">Available in Project</div>`;
        html += localMatches.map(res => `
            <div class="search-result-item" onmousedown="OL.executeQuickRequestAdd('${res.id}', '${clientId}')">
                <div style="display:flex; justify-content:space-between; align-items:center; width: 100%;">
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span><i data-lucide="wrench" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></span>
                        <div>
                            <div style="font-size: 13px; font-weight: 500;">${esc(res.name)}</div>
                            <div class="tiny muted">${esc(res.type || "General")}</div>
                        </div>
                    </div>
                    <span class="pill tiny local">LOCAL</span>
                </div>
            </div>
        `).join('');
    }
    if (masterMatches.length > 0) {
        html += `<div class="search-group-header" style="margin-top:10px;">Master Vault Standards</div>`;
        html += masterMatches.map(res => `
            <div class="search-result-item" onmousedown="OL.executeQuickRequestAdd('${res.id}', '${clientId}')">
                <div style="display:flex; justify-content:space-between; align-items:center; width: 100%;">
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span><i data-lucide="wrench" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></span>
                        <div>
                            <div style="font-size: 13px; font-weight: 500;">${esc(res.name)}</div>
                            <div class="tiny muted">${esc(res.type || "General")}</div>
                        </div>
                    </div>
                    <span class="pill tiny vault">VAULT</span>
                </div>
            </div>
        `).join('');
    }
    if (matches.length === 0) {
        html = `<div class="search-result-item muted">No unlinked resources match "${esc(query)}"</div>`;
    }
    listEl.innerHTML = html;
};

OL.executeQuickRequestAdd = async function(resId, clientId) {
    const client = state.clients[clientId];
    if (!client) return;

    let finalResourceId = resId;
    if (resId.startsWith('res-vlt-')) {
        const template = state.master.resources.find(r => r.id === resId);
        if (template) {
            const existingLocal = (client.projectData.localResources || []).find(r => r.masterRefId === resId);
            if (existingLocal) {
                finalResourceId = existingLocal.id;
            } else {
                const newRes = JSON.parse(JSON.stringify(template));
                newRes.id = 'local-prj-' + Date.now() + Math.random().toString(36).substr(2, 5);
                newRes.masterRefId = resId;
                if (!client.projectData.localResources) client.projectData.localResources = [];
                client.projectData.localResources.push(newRes);
                finalResourceId = newRes.id;
            }
        }
    }

    const addedRes = (client.projectData.localResources || []).find(r => r.id === finalResourceId)
        || (state.master.resources || []).find(r => r.id === finalResourceId);
    const isEventType = String(addedRes?.type || '').toLowerCase() === 'event';

    const newItem = {
        id: 'li-' + Date.now(),
        resourceId: finalResourceId,
        status: "Do Now",
        responsibleParty: isEventType ? (client.meta?.name || "Client") : "Sphynx",
        round: 1,
        teamMode: "everyone",
        teamIds: [],
        data: {},
        manualHours: 0,
        dependencies: [],
    };

    if (!client.projectData.scopingSheets) client.projectData.scopingSheets = [{ id: 'initial', lineItems: [] }];
    client.projectData.scopingSheets[0].lineItems.push(newItem);

    await OL.persist();

    OL.closeModal();
    OL.renderBusinessTaskManager();
};
