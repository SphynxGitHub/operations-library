//======================= CORE / TASK CHANGE HISTORY =======================//
// Every task keeps a short list of who changed what and when (task.history), so the task window can answer
// "who completed this?" and "who moved the due date?".
//
// It works the way "who created a task" does (core/task-creator.js): no edit screen has to be touched. Just before a
// project is saved, each task is compared with the copy last read from or saved to the database, and every tracked
// field that differs becomes one history entry: { at, by, field, from, to, why? }.
//
// - "by" is the logged-in person, unless the app's own rules made the change. Code that does that calls
//   markSystemChange(task, field, why) right where it changes the field; the entry is then recorded as "System" with
//   the reason. (Anything done outside the app, for example by a Zap, can't be told apart from the person whose tab
//   saves next, so it shows under that person.)
// - A task the database has not seen yet has no history; its creation is shown from createdByName / createdAt.
// - Only the newest MAX_ENTRIES are kept on a task.
import { taskAssignees } from './task-assignees.js';

export const MAX_ENTRIES = 100;
export const SYSTEM = 'System';

export const TRACKED = {
    status:   { label: 'Status',   read: (t) => String(t?.status || '') },
    dueDate:  { label: 'Due date', read: (t) => String(t?.dueDate || '').slice(0, 10) },
    assignee: { label: 'Assigned to', read: (t) => taskAssignees(t).join(', ') },
    title:    { label: 'Title',    read: (t) => String(t?.title || t?.name || '') },
};

// Called by code that changes a task on the app's behalf. The note is picked up (and removed) by the next save.
export function markSystemChange(task, field, why) {
    if (!task || typeof task !== 'object') return;
    if (!task._sys || typeof task._sys !== 'object') task._sys = {};
    task._sys[field] = String(why || 'Automatic change');
}

// Compares each task with its saved copy and appends entries. `baseTasks` is the task list from the last-saved copy.
// Returns how many entries were added.
export function recordTaskChanges(tasks, baseTasks, who, nowIso = new Date().toISOString()) {
    if (!Array.isArray(tasks) || !Array.isArray(baseTasks)) return 0;
    const before = new Map(baseTasks.filter((t) => t && t.id != null).map((t) => [String(t.id), t]));
    let added = 0;
    tasks.forEach((task) => {
        if (!task || typeof task !== 'object') return;
        const sys = task._sys && typeof task._sys === 'object' ? task._sys : null;
        if (task._sys !== undefined) delete task._sys;   // a note only ever covers one save
        const old = before.get(String(task.id));
        if (!old) return;                                  // not saved before: nothing to compare with
        Object.entries(TRACKED).forEach(([field, def]) => {
            const from = def.read(old);
            const to = def.read(task);
            if (from === to) return;
            const entry = { at: nowIso, by: sys && sys[field] ? SYSTEM : (who || 'Unknown'), field, from, to };
            if (sys && sys[field]) entry.why = sys[field];
            if (!Array.isArray(task.history)) task.history = [];
            task.history.push(entry);
            added++;
        });
        if (Array.isArray(task.history) && task.history.length > MAX_ENTRIES) task.history = task.history.slice(-MAX_ENTRIES);
    });
    return added;
}

// ---- display ----
const isClosedName = (name, closedNames) => !!name && closedNames.includes(name);
const stamp = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const dayText = (key) => {
    if (!key) return 'no date';
    const d = new Date(`${key}T12:00:00`);
    return Number.isNaN(d.getTime()) ? key : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

// One readable line for an entry, e.g. "Marked Done", "Due date: Dec 3, 2026 to Dec 10, 2026".
export function describeChange(e, closedNames = []) {
    if (e.field === 'status') {
        if (isClosedName(e.to, closedNames) && !isClosedName(e.from, closedNames)) return `Completed (status ${e.from ? `${e.from} to ` : 'set to '}${e.to})`;
        if (isClosedName(e.from, closedNames) && !isClosedName(e.to, closedNames)) return `Reopened (status ${e.from} to ${e.to || 'blank'})`;
        return `Status: ${e.from || 'blank'} to ${e.to || 'blank'}`;
    }
    if (e.field === 'dueDate') return `Due date: ${dayText(e.from)} to ${dayText(e.to)}`;
    if (e.field === 'assignee') return `Assigned to: ${e.from || 'no one'} to ${e.to || 'no one'}`;
    if (e.field === 'title') return `Title: "${e.from}" to "${e.to}"`;
    return `${TRACKED[e.field]?.label || e.field}: ${e.from || 'blank'} to ${e.to || 'blank'}`;
}

// Everything known about a task, newest first. Older tasks have no recorded history, so what the task itself still
// holds (creator, completion time, automatic day roll-overs, notes logged by name) is shown too.
export function historyEntries(task, closedNames = []) {
    const out = [];
    const rec = Array.isArray(task?.history) ? task.history : [];
    rec.forEach((e) => out.push({ at: e.at, by: e.by || 'Unknown', text: describeChange(e, closedNames), why: e.why || '', recorded: true }));

    const near = (iso, field) => rec.some((e) => e.field === field && Math.abs(Date.parse(e.at) - Date.parse(iso)) < 5 * 60000);
    if (task?.completedAt && !near(task.completedAt, 'status')) out.push({ at: task.completedAt, by: '', text: 'Completed', why: 'Who completed it was not recorded', recorded: false });
    (Array.isArray(task?.autoRolls) ? task.autoRolls : []).forEach((r) => {
        if (r?.at && !near(r.at, 'dueDate')) out.push({ at: r.at, by: SYSTEM, text: `Due date: ${dayText(String(r.from || '').slice(0, 10))} to ${dayText(String(r.to || '').slice(0, 10))}`, why: 'Moved automatically: that day reached the daily limit', recorded: false });
    });
    (Array.isArray(task?.activityLog) ? task.activityLog : []).forEach((a) => {
        if (a?.ts) out.push({ at: new Date(a.ts).toISOString(), by: a.user || 'Sphynx Team', text: String(a.text || ''), why: '', recorded: true });
    });
    if (task?.createdAt) out.push({ at: task.createdAt, by: task.createdByName || '', text: 'Task created', why: task.createdByName ? '' : 'Who created it was not recorded', recorded: true });

    return out.filter((x) => x.at && !Number.isNaN(Date.parse(x.at))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function taskHistoryHtml(task, closedNames = []) {
    const rows = historyEntries(task, closedNames);
    const body = rows.length ? rows.map((r) => {
        const who = r.by === SYSTEM
            ? `<span style="color:#a78bfa;font-weight:700;">System</span>`
            : r.by ? `<strong>${esc(r.by)}</strong>` : `<span class="muted">Unknown</span>`;
        return `<div style="display:grid;grid-template-columns:150px 150px minmax(0,1fr);gap:10px;padding:6px 0;border-bottom:1px solid var(--line);align-items:baseline;">
            <span class="muted">${esc(stamp(r.at))}</span>
            <span>${who}</span>
            <span>${esc(r.text)}${r.why ? ` <span class="muted">(${esc(r.why)})</span>` : ''}</span>
        </div>`;
    }).join('') : `<div class="muted" style="padding:6px 0;">No changes recorded yet.</div>`;
    return `<details style="margin-bottom:20px;width:100%;">
        <summary class="bold tiny uppercase muted" style="cursor:pointer;display:flex;align-items:center;gap:6px;"><i data-lucide="history" style="width:12px;height:12px;"></i> History (${rows.length})</summary>
        <div class="tiny" style="margin-top:8px;max-height:260px;overflow:auto;width:100%;">${body}
            <div class="muted" style="padding-top:8px;">Changes to status, due date, assignee and title are recorded from now on. Older tasks show only what the task itself still holds.</div>
        </div>
    </details>`;
}

if (typeof OL !== 'undefined') {
    OL.markSystemChange = markSystemChange;
    OL.taskHistoryHtml = taskHistoryHtml;
}
