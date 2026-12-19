//======================= FEATURES / REQUEST BULK TASKS =======================//
// Add several tasks to a request at once: one title per line, with a shared phase, assignee and due date.
// Each task is linked to the request the same way a single task from the request window is.

import { state, esc, uid, getActiveClient, updateAndSync } from '../core/data.js';
import { addLink } from '../core/task-links.js';
import { PHASES, PHASE_LABELS } from '../core/request-tasks.js';

const findItem = (client, id) => (client?.projectData?.scopingSheets || []).flatMap((s) => s?.lineItems || []).find((i) => i && String(i.id) === String(id));

// One task per line. Leading bullets and numbering ("- ", "* ", "1. ", "2)") are dropped, blank lines skipped.
export function parseTaskLines(text) {
    return String(text || '').split(/\r?\n/)
        .map((l) => l.replace(/^\s*(?:[-*\u2022]|\d+[.)])\s+/, '').trim())
        .filter(Boolean);
}

function defaultAssignee(client, item) {
    const roles = typeof OL.getRoles === 'function' ? OL.getRoles() : [];
    const implRole = roles.find((r) => /implement/i.test(String(r?.name || '')));
    const own = implRole && item.roleAssignments ? String(item.roleAssignments[implRole.id] || '').trim() : '';
    const fallback = implRole ? ((client.projectData.roleAssignments || []).find((a) => a.roleId === implRole.id) || {}).memberName : '';
    return own || fallback || 'Sphynx Task';
}

export function openBulkTasksModal(itemId) {
    const client = getActiveClient();
    const item = findItem(client, itemId);
    if (!client || !item) throw new Error('That request could not be found.');
    OL._bulkFromRq = !!document.getElementById('rq-title');
    const name = (item.name && String(item.name).trim()) || 'Request';
    const html = `
        <div class="modal-head"><div class="modal-title-text">Add tasks to: ${esc(name)}</div><div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button></div>
        <div class="modal-body" style="width:100%; box-sizing:border-box;" id="bt-root" data-item="${esc(String(itemId))}">
            <div class="tiny muted" style="margin-bottom:6px;">One task per line. Bullets and numbers at the start of a line are removed.</div>
            <textarea id="bt-text" class="modal-input" rows="12" style="width:100%; box-sizing:border-box; resize:vertical;" placeholder="Pull the current Zap list&#10;Map fields from the form to the CRM&#10;Test with three sample submissions" oninput="OL.bulkTasksCount()"></textarea>
            <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:10px; margin-top:10px;">
                <label style="display:flex; flex-direction:column; gap:3px;"><span class="tiny muted">Group</span>
                    <select id="bt-phase" class="modal-input">${PHASES.map((p) => `<option value="${p}" ${p === 'implementation' ? 'selected' : ''}>${esc(PHASE_LABELS[p])}</option>`).join('')}</select></label>
                <label style="display:flex; flex-direction:column; gap:3px;"><span class="tiny muted">Assign to</span>
                    <select id="bt-assignee" class="modal-input"><option value="">Default (${esc(defaultAssignee(client, item))})</option>
                    ${(state.master?.sphynxTeam || []).map((m) => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}</select></label>
                <label style="display:flex; flex-direction:column; gap:3px;"><span class="tiny muted">Due date (optional)</span>
                    <input id="bt-due" type="date" class="modal-input"></label>
            </div>
            <div style="display:flex; align-items:center; gap:10px; justify-content:flex-end; margin-top:14px;">
                <span class="tiny muted" id="bt-count">0 tasks</span>
                <button class="btn primary" onclick="OL.bulkTasksCreate()">Add tasks</button>
            </div>
        </div>`;
    OL.showOverlayModal(html, { wide: true });
}

export function bulkTasksCount() {
    const n = parseTaskLines(document.getElementById('bt-text')?.value).length;
    const el = document.getElementById('bt-count'); if (el) el.textContent = `${n} task${n === 1 ? '' : 's'}`;
}

export async function bulkTasksCreate() {
    try {
        const root = document.getElementById('bt-root');
        if (!root) throw new Error('The window is not open.');
        const client = getActiveClient();
        const item = findItem(client, root.dataset.item);
        if (!client || !item) throw new Error('That request could not be found.');
        const titles = parseTaskLines(document.getElementById('bt-text')?.value);
        if (!titles.length) throw new Error('Type at least one task, one per line.');
        const phase = document.getElementById('bt-phase')?.value;
        if (!PHASES.includes(phase)) throw new Error('Choose a group for the tasks.');
        const assignee = document.getElementById('bt-assignee')?.value || defaultAssignee(client, item);
        const due = document.getElementById('bt-due')?.value || '';
        const now = Date.now();
        const tasks = titles.map((title, i) => {
            const t = {
                id: uid(), title, name: title, status: 'Pending Sphynx Action', assignee, dueDate: due, isClientTask: false, loggedHours: 0,
                parentTaskId: null, createdBy: 'request-bulk-add', createdAt: new Date(now + i).toISOString(), phase, links: [],
            };
            addLink(t, item.id, []);
            return t;
        });
        let mutErr = null;
        await updateAndSync(() => {
            try {
                if (!client.projectData.clientTasks) client.projectData.clientTasks = [];
                client.projectData.clientTasks.unshift(...tasks);
            } catch (e) { mutErr = e; }
        }, client.id);
        if (mutErr) throw mutErr;
        OL.closeModal();
        OL.showToast?.(`Added ${tasks.length} task${tasks.length === 1 ? '' : 's'}.`);
        if (OL._bulkFromRq && typeof OL.openRequestLineModal === 'function') OL.openRequestLineModal(String(item.id));
        else if (document.getElementById('scoping-search-input') && typeof window.renderScopingSheet === 'function') window.renderScopingSheet();
    } catch (e) { OL.showToast?.(e.message || String(e)); throw e; }
}

window.OL = window.OL || {};
Object.assign(window.OL, { openBulkTasksModal, bulkTasksCount, bulkTasksCreate });
