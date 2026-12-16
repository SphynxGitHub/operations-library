//======================= FEATURES / DEPENDENCIES =======================//
// One "Dependencies" section shared by tasks, requests and resources.
// Stored on the item itself as  item.blockedBy = [{ kind, id, addedDate }]
// where kind is 'task' | 'request' | 'resource' (all within one project).
// "Blocking" (the reverse direction) is worked out on the fly, so there's
// only ever one copy of each link to keep in sync.
// An item is Blocked while anything it's blocked by isn't finished yet.
// (Resources keep their older, separate "dependencies" list untouched.)

import { state, esc, updateAndSync } from '../core/data.js';
import { isClientFacing } from '../core/request-tasks.js';
import { linksForTask } from '../core/task-links.js';

const KIND_ICON = { task: 'check-square', request: 'git-pull-request', resource: 'database' };
const KIND_LABEL = { task: 'Task', request: 'Request', resource: 'Resource' };

function project(clientId) { return state.clients?.[clientId]?.projectData || null; }

function findItem(clientId, kind, id) {
    const pd = project(clientId);
    if (!pd || id === undefined || id === null) return null;
    if (kind === 'task') return (pd.clientTasks || []).find((t) => String(t.id) === String(id)) || null;
    if (kind === 'resource') return (pd.localResources || []).find((r) => String(r.id) === String(id)) || null;
    if (kind === 'request') return OL.findRequestItem ? OL.findRequestItem(state.clients[clientId], id) : null;
    return null;
}

function titleOf(clientId, kind, item) {
    if (!item) return 'Deleted item';
    if (kind === 'request') return OL.requestItemTitle ? OL.requestItemTitle(state.clients[clientId], item) : (item.name || 'Request');
    return item.title || item.name || KIND_LABEL[kind];
}

function isDone(kind, item) {
    if (!item) return true; // a deleted dependency shouldn't block forever
    if (kind === 'task') {
        const closed = (OL.getSystemStatuses ? OL.getSystemStatuses() : []).filter((s) => s.isClosed).map((s) => s.name);
        return closed.includes(item.status) || item.status === 'Done' || item.status === 'Completed';
    }
    if (kind === 'request') return ['Done', "Don't Do"].includes(item.status);
    if (kind === 'resource') return /done|complete|live|built|launched/i.test(String(item.status || item.buildStatus || ''));
    return false;
}

function statusText(kind, item) {
    if (!item) return 'Missing';
    return item.status || (kind === 'resource' ? (item.type || 'Resource') : 'Open');
}

// Everything in the project that lists (kind,id) in its blockedBy.
function blockingList(clientId, kind, id) {
    const pd = project(clientId);
    if (!pd) return [];
    const out = [];
    const check = (k, it) => (it?.blockedBy || []).some((d) => d.kind === kind && String(d.id) === String(id)) && out.push({ kind: k, id: it.id, item: it });
    (pd.clientTasks || []).forEach((t) => check('task', t));
    (pd.localResources || []).forEach((r) => check('resource', r));
    (OL.listProjectRequests ? OL.listProjectRequests(state.clients[clientId]) : []).forEach((q) => check('request', q));
    return out;
}

// What a blocked item is still waiting on, as a compact list for task rows: every unfinished thing in its blockedBy,
// whatever kind (a Sphynx task, a client ask, a request, a resource). `skipIds` leaves out tasks already listed
// by the open-client-tasks block under the same row, so nothing shows twice. Empty when nothing is outstanding.
export function renderBlockedByList(clientId, item, { indent = 20, skipIds = [] } = {}) {
    const skip = new Set((skipIds || []).map(String));
    const open = (item?.blockedBy || [])
        .map((d) => ({ ...d, item: findItem(clientId, d.kind, d.id) }))
        .filter((d) => !isDone(d.kind, d.item) && !(d.kind === 'task' && skip.has(String(d.id))));
    if (!open.length) return '';
    return `
        <div style="margin: 2px 0 6px ${indent}px; padding:6px 10px; border-left:2px dashed rgba(245,158,11,0.5); background:rgba(245,158,11,0.04); border-radius:0 6px 6px 0; min-width:0;">
            <div class="tiny muted" style="margin-bottom:3px;">Waiting on:</div>
            ${open.map((d) => `
                <div class="tiny" style="display:flex; align-items:flex-start; gap:6px; padding:2px 0; cursor:pointer; min-width:0;" onclick="event.stopPropagation(); OL.openDependencyTarget('${esc(clientId)}', '${d.kind}', '${esc(String(d.id))}')">
                    <i data-lucide="${KIND_ICON[d.kind] || 'lock'}" style="width:10px;height:10px; color:#f59e0b; flex-shrink:0; margin-top:2px;"></i>
                    <span style="flex:1; min-width:0; overflow-wrap:anywhere;">${esc(titleOf(clientId, d.kind, d.item))}</span>
                    <span class="pill tiny soft" style="font-size:9px; flex-shrink:0; white-space:nowrap;">${esc(KIND_LABEL[d.kind] || '')} · ${esc(statusText(d.kind, d.item))}</span>
                </div>`).join('')}
        </div>`;
}

export function isBlocked(clientId, item) {
    return (item?.blockedBy || []).some((d) => !isDone(d.kind, findItem(clientId, d.kind, d.id)));
}

// Would making A blocked by B create a loop (B already waits on A somewhere)?
function createsCycle(clientId, aKind, aId, bKind, bId) {
    const seen = new Set();
    const stack = [[bKind, bId]];
    while (stack.length) {
        const [k, i] = stack.pop();
        if (k === aKind && String(i) === String(aId)) return true;
        const key = k + ':' + i;
        if (seen.has(key)) continue;
        seen.add(key);
        (findItem(clientId, k, i)?.blockedBy || []).forEach((d) => stack.push([d.kind, d.id]));
    }
    return false;
}

OL._depSearch = {};
OL._depNewForm = {};   // sections showing the new-task form
OL._depOpen = {};   // which section's picker list is showing

function newTaskFormHtml(clientId, id, key) {
    const statuses = (OL.getSystemStatuses ? OL.getSystemStatuses() : []).filter((st) => !st.isClosed).map((st) => st.name);
    const team = (state.master?.sphynxTeam || []).map((m) => m.name);
    const f = OL._depNewForm[key] || {};
    const lbl = 'display:block;margin:6px 0 2px;';
    return `<div style="margin-top:6px;padding:10px;border:1px solid var(--accent);border-radius:6px;">
        <div class="tiny bold" style="margin-bottom:4px;">New task this waits on</div>
        <label class="tiny muted" style="${lbl}">Task name</label>
        <input id="depnew-title-${esc(key)}" class="modal-input tiny" style="width:100%;box-sizing:border-box;" value="${esc(f.title || '')}">
        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;">
            <div><label class="tiny muted" style="${lbl}">Status</label><select id="depnew-status-${esc(key)}" class="modal-input tiny" style="width:100%;">${statuses.map((n) => `<option value="${esc(n)}" ${n === (f.status || 'Pending Sphynx Action') ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
            <div><label class="tiny muted" style="${lbl}">Due date</label><input id="depnew-due-${esc(key)}" type="date" class="modal-input tiny" style="width:100%;box-sizing:border-box;" value="${esc(f.due || '')}"></div>
            <div><label class="tiny muted" style="${lbl}">Assignee</label><select id="depnew-assignee-${esc(key)}" class="modal-input tiny" style="width:100%;"><option value="">Unassigned</option>${team.map((n) => `<option value="${esc(n)}" ${n === f.assignee ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>
            <div><label class="tiny muted" style="${lbl}">Est. hours</label><input id="depnew-hours-${esc(key)}" type="number" min="0" step="0.05" class="modal-input tiny" style="width:100%;box-sizing:border-box;" value="${esc(f.hours || '')}"></div>
        </div>
        <label class="tiny muted" style="${lbl}">Instructions (optional)</label>
        <textarea id="depnew-notes-${esc(key)}" class="modal-input tiny" rows="2" style="width:100%;box-sizing:border-box;">${esc(f.notes || '')}</textarea>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
            <button type="button" class="btn tiny soft" onmousedown="OL.hideNewDepForm('${esc(clientId)}', '${esc(String(id))}')">Cancel</button>
            <button type="button" class="btn tiny primary" onmousedown="OL.createBlockingTask('${esc(clientId)}', '${esc(String(id))}')">Create and wait on it</button>
        </div>
    </div>`;
}

export function renderDependencySection(clientId, kind, id) {
    const item = findItem(clientId, kind, id);
    if (!item) return '';
    const key = `${kind}-${id}`;
    const blockedBy = (item.blockedBy || []).map((d) => ({ ...d, item: findItem(clientId, d.kind, d.id) }));
    const blocking = blockingList(clientId, kind, id);
    const blocked = isBlocked(clientId, item);

    const row = (d, removable) => `
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; padding:5px 6px; border-radius:4px; background:rgba(255,255,255,0.02); min-width:0;">
            <i data-lucide="${KIND_ICON[d.kind]}" style="width:12px;height:12px; flex-shrink:0; color:${d.kind === 'request' ? '#64c6a2' : 'var(--accent)'};"></i>
            <span class="tiny" style="flex:1 1 140px; min-width:0; cursor:pointer; white-space:normal; overflow-wrap:anywhere; ${isDone(d.kind, d.item) ? 'text-decoration:line-through; opacity:0.6;' : ''}"
                  onclick="OL.openDependencyTarget('${esc(clientId)}', '${d.kind}', '${esc(String(d.id))}')">${esc(titleOf(clientId, d.kind, d.item))}</span>
            <span class="pill tiny soft" style="font-size:9px; flex-shrink:0; white-space:nowrap; margin-left:auto;">${esc(KIND_LABEL[d.kind])} · ${esc(statusText(d.kind, d.item))}</span>
            ${removable ? `<button class="btn tiny soft" style="padding:1px 5px; flex-shrink:0;" title="Remove" onclick="OL.removeBlockedBy('${esc(clientId)}', '${kind}', '${esc(String(id))}', '${d.kind}', '${esc(String(d.id))}')">✕</button>` : ''}
        </div>`;

    const q = (OL._depSearch[key] || '').trim().toLowerCase();
    const open = !!OL._depOpen[key] || !!q;
    let results = [];
    if (open) {
        const pd = project(clientId) || {};
        const pool = [
            ...(pd.clientTasks || []).map((t) => ({ kind: 'task', id: t.id, item: t })),
            ...(OL.listProjectRequests ? OL.listProjectRequests(state.clients[clientId]) : []).map((r) => ({ kind: 'request', id: r.id, item: r })),
            ...(pd.localResources || []).filter((r) => !r.systemPinned && !r.adminPinned).map((r) => ({ kind: 'resource', id: r.id, item: r }))
        ];
        results = pool
            .filter((p) => !(p.kind === kind && String(p.id) === String(id)))
            .filter((p) => !(item.blockedBy || []).some((d) => d.kind === p.kind && String(d.id) === String(p.id)))
            .filter((p) => !q || titleOf(clientId, p.kind, p.item).toLowerCase().includes(q))
            // with nothing typed: open work first, most useful kinds first
            .sort((a, b) => (isDone(a.kind, a.item) - isDone(b.kind, b.item)) || (['task', 'request', 'resource'].indexOf(a.kind) - ['task', 'request', 'resource'].indexOf(b.kind)))
            .slice(0, q ? 20 : 30);
    }

    // On a client task: the client's open Sphynx tasks, so one can be marked as waiting on this.
    let holdsUpHtml = '';
    const sphynxCtx = { sphynxNames: (state.master?.sphynxTeam || []).map((m) => m.name).concat(OL.thirdPartyAssignees || []) };
    if (kind === 'task' && isClientFacing(item, sphynxCtx)) {
        const already = new Set(blocking.filter((b) => b.kind === 'task').map((b) => String(b.id)));
        const sphynxTasks = (project(clientId)?.clientTasks || [])
            .filter((t) => t && String(t.id) !== String(id) && !isClientFacing(t, sphynxCtx) && !t.consolidatedFollowUp && t.askKind !== 'follow_up' && !isDone('task', t) && !already.has(String(t.id)))
            .sort((a, b) => String(a.title || a.name || '').localeCompare(String(b.title || b.name || '')));
        holdsUpHtml = `
            <div class="tiny muted" style="margin:10px 0 4px;">Sphynx tasks waiting on this</div>
            <select class="modal-input tiny" style="width:100%;" onchange="if (this.value) OL.addBlockingTask('${esc(clientId)}', '${esc(String(id))}', this.value)">
                <option value="">${sphynxTasks.length ? '+ Pick a Sphynx task that can\'t move until the client does this…' : 'No open Sphynx tasks for this client'}</option>
                ${sphynxTasks.map((t) => `<option value="${esc(String(t.id))}">${esc(t.title || t.name || 'Task')}</option>`).join('')}
            </select>`;
    }

    // On a Sphynx task: open client asks on the same request that aren't holding it up yet (request-level asks are
    // queued until applied to the task(s) they really block).
    let queuedHtml = '';
    if (kind === 'task' && !isClientFacing(item, sphynxCtx) && OL.queuedRequestAsksForId) {
        const queued = OL.queuedRequestAsksForId(clientId, id);
        if (queued.length) queuedHtml = `
            <div class="tiny muted" style="margin:10px 0 4px;">Queued client asks on this request (not blocking this task yet)</div>
            <div style="display:grid; gap:3px;">
                ${queued.map((t) => `
                <div class="tiny" style="display:flex; align-items:center; gap:6px; padding:5px 6px; border-radius:4px; background:rgba(255,255,255,0.02); min-width:0;">
                    <i data-lucide="clock" style="width:11px;height:11px;flex-shrink:0;"></i>
                    <span style="flex:1; min-width:0; overflow-wrap:anywhere;">${esc(t.title || t.name || 'Client task')}</span>
                    <button type="button" class="btn tiny soft" style="flex-shrink:0;" onclick="OL.addBlockedBy('${esc(clientId)}', 'task', '${esc(String(id))}', 'task', '${esc(String(t.id))}')">Apply to this task</button>
                </div>`).join('')}
            </div>`;
    }

    return `
    <div id="deps-${esc(key)}" style="margin-bottom:20px; background:rgba(255,255,255,0.02); padding:14px; border-radius:6px; border:1px solid ${blocked ? '#f59e0b' : 'var(--line)'};">
        <div style="display:flex; align-items:center; gap:8px; margin-bottom:8px;">
            <i data-lucide="git-merge" style="width:12px;height:12px;"></i>
            <label class="bold tiny uppercase muted" style="margin:0;">Dependencies</label>
            ${blocked ? `<span class="pill tiny" style="font-size:9px; color:#f59e0b; border:1px solid #f59e0b;"><i data-lucide="lock" style="width:9px;height:9px;"></i> Blocked</span>` : ''}
        </div>
        <div class="tiny muted" style="margin-bottom:4px;">Waiting on</div>
        <div style="display:grid; grid-template-columns:minmax(0,1fr); gap:3px; margin-bottom:8px;">
            ${blockedBy.length ? blockedBy.map((d) => row(d, true)).join('') : '<span class="tiny muted">Nothing — ready to work.</span>'}
            ${blockedBy.some((d) => d.kind === 'task' && d.item?.askKind && !isDone('task', d.item))
                ? `<div class="tiny muted" style="padding:3px 6px;"><i data-lucide="clock" style="width:10px;height:10px;"></i> Waiting on the client for one of these — this is treated the same as flipping the task to a "Pending Client ..." status.</div>` : ''}
        </div>
        ${(kind === 'task' || kind === 'request') ? `<button type="button" class="btn tiny soft" style="margin-bottom:6px; width:100%; justify-content:center;" onclick="OL.askClientAsDependency('${esc(clientId)}', '${kind}', '${esc(String(id))}')"> Ask the client for something new…</button>` : ''}
        <div class="dep-picker" data-dep-key="${esc(key)}">
        <input type="text" id="dep-search-${esc(key)}" class="modal-input tiny" placeholder="+ Add something this waits on (task, request, resource)…" value="${esc(OL._depSearch[key] || '')}" autocomplete="off"
               style="width:100%;" onfocus="OL.openDependencyPicker('${esc(clientId)}', '${kind}', '${esc(String(id))}')"
               onclick="OL.openDependencyPicker('${esc(clientId)}', '${kind}', '${esc(String(id))}')"
               onkeydown="if(event.key==='Escape'){ OL.closeDependencyPickers(); this.blur(); }"
               oninput="OL.setDependencySearch('${esc(clientId)}', '${kind}', '${esc(String(id))}', this.value)">
        ${OL._depNewForm[key] ? newTaskFormHtml(clientId, id, key) : ''}
        ${open && !OL._depNewForm[key] ? `<div style="display:grid; gap:3px; margin-top:4px; max-height:200px; overflow:auto; border:1px solid var(--line); border-radius:6px; padding:4px;">
            ${kind === 'task' ? `<div class="tiny" style="padding:5px 8px; border:1px dashed var(--accent); border-radius:4px; cursor:pointer; display:flex; gap:6px; align-items:center;"
                 onmousedown="OL.showNewDepForm('${esc(clientId)}', '${esc(String(id))}')">
                <i data-lucide="plus" style="width:11px;height:11px;"></i>
                <span style="flex:1;">${q ? `Create new task &ldquo;${esc((OL._depSearch[key] || '').trim())}&rdquo; and wait on it` : 'Type a name above, then pick this to create a new task to wait on'}</span>
            </div>` : ''}
            ${results.length ? results.map((p) => `
                <div class="tiny" style="padding:5px 8px; border:1px solid var(--line); border-radius:4px; cursor:pointer; display:flex; gap:6px; align-items:center;"
                     onmousedown="OL.addBlockedBy('${esc(clientId)}', '${kind}', '${esc(String(id))}', '${p.kind}', '${esc(String(p.id))}')">
                    <i data-lucide="${KIND_ICON[p.kind]}" style="width:11px;height:11px;"></i>
                    <span style="flex:1;">${esc(titleOf(clientId, p.kind, p.item))}</span>
                    <span class="muted" style="font-size:9px;">${KIND_LABEL[p.kind]}</span>
                </div>`).join('') : '<span class="tiny muted">No matches in this project.</span>'}
        </div>` : ''}
        </div>
        ${holdsUpHtml}
        ${queuedHtml}
        ${blocking.length ? `
            <div class="tiny muted" style="margin:10px 0 4px;">Blocking</div>
            <div style="display:grid; grid-template-columns:minmax(0,1fr); gap:3px;">${blocking.map((d) => row(d, false)).join('')}</div>` : ''}
    </div>`;
}

OL._refreshDependencySection = (clientId, kind, id) => refresh(clientId, kind, id);

// The scoping request a new client ask should be attributed to and billed against — this item if it already
// is one, else the first request a task is linked to. Resources aren't tied to one request, so there's nothing
// to attribute a resource-triggered ask to; that case gets a plain client task with no request link instead.
function requestIdFor(clientId, kind, id, item) {
    if (kind === 'request') return id;
    if (kind === 'task') {
        const links = linksForTask(item);   // also reads the older requestLineItemId field (OL.linksForTask was never defined, so tasks without links[] looked unlinked)
        return links[0]?.requestId || null;
    }
    return null;
}

function refresh(clientId, kind, id) {
    const el = document.getElementById(`deps-${kind}-${id}`);
    if (!el) return;
    el.outerHTML = renderDependencySection(clientId, kind, id);
    if (window.lucide) lucide.createIcons();
}

OL.openDependencyPicker = function (clientId, kind, id) {
    const key = `${kind}-${id}`;
    if (OL._depOpen[key]) return;
    if (OL._depOpenCtx) OL.closeDependencyPickers();
    OL._depOpen[key] = true;
    OL._depOpenCtx = { clientId, kind, id };
    OL.reRenderPreservingFocus ? OL.reRenderPreservingFocus(() => refresh(clientId, kind, id)) : refresh(clientId, kind, id);
};

OL.closeDependencyPickers = function () {
    const ctx = OL._depOpenCtx;
    Object.keys(OL._depOpen).forEach(k => { OL._depOpen[k] = false; });
    if (ctx) refresh(ctx.clientId, ctx.kind, ctx.id);
    OL._depOpenCtx = null;
};

// Click anywhere outside the picker closes it.
document.addEventListener('mousedown', (e) => {
    if (!OL._depOpenCtx) return;
    const t = e.target;
    if (!t || !document.body.contains(t)) return;
    if (t.closest('.dep-picker')) return;
    OL._depSearch[`${OL._depOpenCtx.kind}-${OL._depOpenCtx.id}`] = '';
    OL.closeDependencyPickers();
});

OL.setDependencySearch = function (clientId, kind, id, value) {
    OL._depSearch[`${kind}-${id}`] = value;
    OL.reRenderPreservingFocus ? OL.reRenderPreservingFocus(() => refresh(clientId, kind, id)) : refresh(clientId, kind, id);
};

// From a client task: mark a Sphynx task as waiting on it. The link lives on the Sphynx task (its "Waiting on"
// list), so this adds the client task there and redraws the client task's own Dependencies section.
OL.addBlockingTask = function (clientId, clientTaskId, sphynxTaskId) {
    if (createsCycle(clientId, 'task', sphynxTaskId, 'task', clientTaskId)) {
        alert('That would create a loop — this client task is already waiting on that Sphynx task.');
        return;
    }
    updateAndSync(() => {
        const t = findItem(clientId, 'task', sphynxTaskId);
        if (!t) return;
        if (!t.blockedBy) t.blockedBy = [];
        if (!t.blockedBy.some((d) => d.kind === 'task' && String(d.id) === String(clientTaskId))) {
            t.blockedBy.push({ kind: 'task', id: clientTaskId, addedDate: new Date().toISOString() });
        }
    }, clientId);
    refresh(clientId, 'task', clientTaskId);
};

// Make a brand-new Sphynx task from the name typed in the picker and make this task wait on it.
OL.showNewDepForm = function (clientId, id) {
    const key = `task-${id}`;
    const title = (OL._depSearch[key] || '').trim();
    if (!title) { alert('Type a name for the new task in the box first, then pick this option.'); return; }
    OL._depNewForm[key] = { title };
    refresh(clientId, 'task', id);
};
OL.hideNewDepForm = function (clientId, id) {
    delete OL._depNewForm[`task-${id}`];
    refresh(clientId, 'task', id);
};
OL.createBlockingTask = function (clientId, id) {
    const key = `task-${id}`;
    const g = (n) => document.getElementById(`depnew-${n}-${key}`);
    if (!g('title')) throw new Error('The new-task form is not open.');
    const title = g('title').value.trim();
    if (!title) { alert('Give the new task a name.'); return; }
    const status = g('status').value, dueDate = g('due').value, assignee = g('assignee').value || null;
    const hrs = g('hours').value.trim();
    if (hrs !== '' && !(Number.isFinite(Number(hrs)) && Number(hrs) >= 0)) { alert('Est. hours must be a number.'); return; }
    const instructions = g('notes').value.trim();
    const parent = findItem(clientId, 'task', id);
    if (!parent) {
        const msg = 'Could not create the task: the task you are working in was not found. Reload the page and try again.';
        alert(msg);
        throw new Error(msg);
    }
    const newId = 'tk-' + Date.now() + Math.random().toString(36).slice(2, 6);
    const now = new Date().toISOString();
    updateAndSync(() => {
        const pd = project(clientId);
        const target = findItem(clientId, 'task', id);
        if (!pd || !target) throw new Error('Task disappeared before the new dependency could be saved.');
        if (!Array.isArray(pd.clientTasks)) pd.clientTasks = [];
        pd.clientTasks.push({
            id: newId, title, status, createdAt: now, phase: target.phase || 'implementation',
            askKind: null, instructions, assignee, estimatedHours: hrs === '' ? null : Number(hrs), dueDate,
            links: Array.isArray(target.links) ? target.links.map((l) => ({ ...l })) : []
        });
        if (!target.blockedBy) target.blockedBy = [];
        target.blockedBy.push({ kind: 'task', id: newId, addedDate: now });
    }, clientId);
    if (!findItem(clientId, 'task', newId)) throw new Error('The new task was not saved.');
    OL._depSearch[key] = '';
    OL._depOpen[key] = false;
    delete OL._depNewForm[key];
    OL._depOpenCtx = null;
    refresh(clientId, 'task', id);
};

OL.addBlockedBy = function (clientId, kind, id, depKind, depId) {
    if (createsCycle(clientId, kind, id, depKind, depId)) {
        alert('That would create a loop — the item you picked is already waiting on this one.');
        return;
    }
    // A missing item used to make this silently do nothing (the picker just closed). Say so instead.
    if (!findItem(clientId, kind, id)) {
        const msg = `Could not add the dependency: this ${KIND_LABEL[kind] || 'item'} was not found in project "${clientId}". Reload the page and try again; if it still fails, tell Arielle.`;
        alert(msg);
        throw new Error(msg);
    }
    updateAndSync(() => {
        const item = findItem(clientId, kind, id);
        if (!item) throw new Error('Dependency target disappeared before it could be saved.');
        if (!item.blockedBy) item.blockedBy = [];
        if (!item.blockedBy.some((d) => d.kind === depKind && String(d.id) === String(depId))) {
            item.blockedBy.push({ kind: depKind, id: depId, addedDate: new Date().toISOString() });
        }
    }, clientId);
    OL._depSearch[`${kind}-${id}`] = '';
    OL._depOpen[`${kind}-${id}`] = false;
    OL._depOpenCtx = null;
    refresh(clientId, kind, id);
};

// "Ask the client for something new…" from the Dependencies section: opens the same Ask client form used on
// the Scoping Sheet, attributed to the request this item belongs to, and links whatever gets created as this
// item's dependency in one step — this is the proxy the request/resource windows use instead of their own
// separate "add client task" control.
OL.askClientAsDependency = function (clientId, kind, id) {
    const item = findItem(clientId, kind, id);
    const requestId = requestIdFor(clientId, kind, id, item);
    if (!requestId) { alert("This isn't linked to a request yet, so there's nothing to attribute a client ask to. Link it to a request first."); return; }
    OL.closeDependencyPickers();
    if (typeof OL.openAskModal === 'function') OL.openAskModal(requestId, { kind, id, clientId });
};

OL.removeBlockedBy = function (clientId, kind, id, depKind, depId) {
    updateAndSync(() => {
        const item = findItem(clientId, kind, id);
        if (item?.blockedBy) item.blockedBy = item.blockedBy.filter((d) => !(d.kind === depKind && String(d.id) === String(depId)));
    }, clientId);
    refresh(clientId, kind, id);
};

OL.openDependencyTarget = function (clientId, kind, id) {
    if (kind === 'task') return OL.openTaskInContext(clientId, id);
    if (kind === 'request') return OL.openRequestFromTask(clientId, id);
    if (kind === 'resource') { OL.closeModal?.(); return OL.openResourceModal?.(id); }
};

Object.assign(window.OL, { renderDependencySection, renderBlockedByList, isBlocked, askClientAsDependency: OL.askClientAsDependency });
