// ================================================================================================
// SLOTS AND REQUEST FORMS
//
// A "slot" is something Sphynx is waiting on for a task (a document, a login, a piece of info). It sits on the task
// (task.slots) as an empty box until it is filled. A "request form" is a private page (request-form.html) where the
// client fills every slot Sphynx is waiting on, for one request or the whole project, in one place.
//
//   task.slots = [{ id, label, hint, status: 'waiting' | 'received', value, receivedAt, receivedVia: 'staff' | 'form' | 'upload', formToken }]
//   projectData.requestForms = [{ token, requestId, title, createdAt, createdBy, slotIds, revoked }]
//
// When the client answers, the app picks the answer up (every few minutes, and from the "Check for answers" button),
// fills the slot, and closes the task once ALL of its slots are filled. Anything that fails is shown and raised; a
// slot is never marked received unless its answer was stored.
// ================================================================================================

import { state, esc, uid, db, getActiveClient, updateAndSync } from '../core/data.js';
import { requestIdsForTask } from '../core/task-links.js';

const OL = (window.OL = window.OL || {});

const newToken = () => {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');   // 43 characters
};
const pageBase = () => window.location.href.split('#')[0].split('?')[0].replace(/[^/]*$/, '');
const formLink = (token) => `${pageBase()}request-form.html?t=${token}`;

const clientOf = (id) => state.clients?.[id];
const tasksOf = (client) => (client?.projectData?.clientTasks || []).filter(Boolean);
const slotsOf = (task) => (Array.isArray(task?.slots) ? task.slots : []);
const isWaiting = (s) => s.status !== 'received';

// ---- filling a slot -------------------------------------------------------------------------------------------------
// Call inside updateAndSync. Closes the task once every one of its slots is in.
function applyAnswer(client, task, slot, value, via) {
    const text = String(value ?? '').trim();
    if (!text) throw new Error('Nothing to save: the answer is empty.');
    slot.status = 'received';
    slot.value = text;
    slot.receivedAt = new Date().toISOString();
    slot.receivedVia = via;
    const all = slotsOf(task);
    if (all.length && all.every((s) => s.status === 'received')) {
        const prev = task.status;
        if (!(OL.isClosedStatus && OL.isClosedStatus(prev))) {
            task.status = 'Done';
            if (typeof OL.handleTaskCompletionCascade === 'function') OL.handleTaskCompletionCascade(client, task, prev);
        }
        return true;
    }
    return false;
}

const findTask = (clientId, taskId) => tasksOf(clientOf(clientId)).find((t) => String(t.id) === String(taskId));

function refreshSlots(clientId, taskId) {
    const task = findTask(clientId, taskId);
    const box = document.getElementById(`task-slots-${taskId}`);
    if (box && task) { box.innerHTML = slotsInnerHtml(clientId, task); if (window.lucide) window.lucide.createIcons(); }
}

// ---- on the task ------------------------------------------------------------------------------------------------------
OL.taskSlotsBadgeHtml = function (t) {
    const s = slotsOf(t);
    if (!s.length) return '';
    const got = s.filter((x) => x.status === 'received').length;
    const done = got === s.length;
    return `<span class="pill tiny soft" title="Items needed for this task" style="font-size:10px;display:inline-flex;align-items:center;gap:3px;${done ? 'color:#22c55e;' : 'color:#f59e0b;'}"><i data-lucide="${done ? 'check-circle' : 'circle-dashed'}" style="width:10px;height:10px;"></i>${got} of ${s.length} received</span>`;
};

function slotRowHtml(clientId, task, s) {
    const t = esc(task.id), c = esc(clientId), sid = esc(s.id);
    if (s.status === 'received') {
        const isLink = /^https?:\/\//i.test(s.value || '');
        const via = s.receivedVia === 'form' ? 'from the client form' : s.receivedVia === 'upload' ? 'uploaded' : 'added by us';
        return `<div style="display:flex;align-items:center;gap:10px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font-size:13px;">
            <i data-lucide="check-circle" style="width:15px;height:15px;color:#22c55e;flex-shrink:0;"></i>
            <span style="flex:1;min-width:0;"><b>${esc(s.label)}</b><br><span class="tiny muted">${isLink ? `<a href="${esc(s.value)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${esc(s.value)}</a>` : esc(s.value)}</span></span>
            <span class="pill tiny soft" style="font-size:10px;color:#22c55e;">Received ${esc(via)}</span>
            <button class="btn tiny soft" title="Mark it as still waiting" onclick="OL.reopenTaskSlot('${c}','${t}','${sid}')"><i data-lucide="rotate-ccw" style="width:11px;height:11px;"></i></button>
        </div>`;
    }
    return `<div style="padding:8px 10px;border:1px dashed var(--line);border-radius:8px;font-size:13px;">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
            <i data-lucide="circle-dashed" style="width:15px;height:15px;color:#f59e0b;flex-shrink:0;"></i>
            <b style="flex:1;min-width:0;">${esc(s.label)}</b>
            <span class="pill tiny" style="font-size:10px;color:#f59e0b;border:1px solid rgba(245,158,11,0.4);">Waiting${s.formToken ? ' · on a form' : ''}</span>
            <button class="btn tiny soft" title="Remove this slot" onclick="OL.removeTaskSlot('${c}','${t}','${sid}')"><i data-lucide="x" style="width:11px;height:11px;"></i></button>
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
            <input type="text" id="slot-val-${sid}" class="modal-input tiny" style="flex:1;" placeholder="Paste a link or type the answer we received..." onkeydown="if(event.key==='Enter'){event.preventDefault();OL.fillTaskSlot('${c}','${t}','${sid}');}">
            <button class="btn tiny primary" onclick="OL.fillTaskSlot('${c}','${t}','${sid}')">Mark received</button>
            <label class="btn tiny soft" style="cursor:pointer;" title="Upload a file to Drive and use its link"><i data-lucide="upload-cloud" style="width:11px;height:11px;"></i>
                <input type="file" style="display:none;" onchange="OL.uploadTaskSlot('${c}','${t}','${sid}', this.files[0]); this.value='';"></label>
        </div>
    </div>`;
}

function slotsInnerHtml(clientId, task) {
    const slots = slotsOf(task);
    const got = slots.filter((s) => s.status === 'received').length;
    return `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
            <label class="bold tiny uppercase muted" style="margin:0;"><i data-lucide="circle-dashed" style="width:12px;height:12px;vertical-align:sub;"></i> Items we are waiting on ${slots.length ? `<span style="text-transform:none;letter-spacing:0;font-weight:500;">(${got} of ${slots.length} received)</span>` : ''}</label>
            ${slots.some(isWaiting) ? `<button class="btn tiny soft" onclick="OL.openRequestFormModal('${esc(clientId)}', '', '${esc(task.id)}')"><i data-lucide="send" style="width:11px;height:11px;"></i> Send request form</button>` : ''}
        </div>
        ${slots.length ? `<div style="display:grid;gap:6px;margin-bottom:8px;">${slots.map((s) => slotRowHtml(clientId, task, s)).join('')}</div>` : '<div class="tiny muted" style="margin-bottom:8px;">Nothing yet. Add what you need from the client (a document, a login, a piece of info) and each one shows here until it arrives. The task completes when every item is in.</div>'}
        <div style="display:flex;gap:6px;">
            <input type="text" id="task-slot-new-${esc(task.id)}" class="modal-input tiny" style="flex:1;" placeholder="Add an item we need, e.g. Most recent custodian statement" onkeydown="if(event.key==='Enter'){event.preventDefault();OL.addTaskSlot('${esc(clientId)}','${esc(task.id)}');}">
            <button class="btn tiny soft" onclick="OL.addTaskSlot('${esc(clientId)}','${esc(task.id)}')"><i data-lucide="plus" style="width:11px;height:11px;"></i> Add item</button>
        </div>`;
}

OL.renderTaskSlotsHTML = function (clientId, task) {
    return `<div style="margin-bottom:20px;background:rgba(255,255,255,0.02);padding:14px;border-radius:6px;border:1px solid var(--line);"><div id="task-slots-${esc(task.id)}">${slotsInnerHtml(clientId, task)}</div></div>`;
};

OL.addTaskSlot = async function (clientId, taskId) {
    const input = document.getElementById(`task-slot-new-${taskId}`);
    const label = String(input?.value || '').trim();
    if (!label) { input?.focus(); return; }
    await updateAndSync(() => {
        const task = findTask(clientId, taskId);
        if (!task) throw new Error('That task was not found.');
        if (!Array.isArray(task.slots)) task.slots = [];
        task.slots.push({ id: uid(), label, status: 'waiting' });
        if (OL.isClosedStatus && OL.isClosedStatus(task.status)) task.status = 'Pending Client Action';   // new item means it is open again
    }, clientId);
    refreshSlots(clientId, taskId);
};

OL.fillTaskSlot = async function (clientId, taskId, slotId, valueOverride, via) {
    const value = valueOverride !== undefined ? valueOverride : document.getElementById(`slot-val-${slotId}`)?.value;
    if (!String(value || '').trim()) { document.getElementById(`slot-val-${slotId}`)?.focus(); return; }
    await updateAndSync(() => {
        const client = clientOf(clientId), task = findTask(clientId, taskId);
        const slot = slotsOf(task).find((s) => s.id === slotId);
        if (!slot) throw new Error('That slot was not found.');
        applyAnswer(client, task, slot, value, via || 'staff');
    }, clientId);
    refreshSlots(clientId, taskId);
    if (typeof OL.renderClientTaskManager === 'function' && document.getElementById('client-task-table')) OL.renderClientTaskManager();
};

OL.uploadTaskSlot = async function (clientId, taskId, slotId, file) {
    if (!file) return;
    const res = await OL.uploadFileToDrive(clientId, file, 'Task Attachments');
    if (!res?.webViewLink) throw new Error('The file could not be uploaded to Drive, so the slot was not filled.');
    await OL.fillTaskSlot(clientId, taskId, slotId, res.webViewLink, 'upload');
};

OL.reopenTaskSlot = async function (clientId, taskId, slotId) {
    await updateAndSync(() => {
        const task = findTask(clientId, taskId);
        const slot = slotsOf(task).find((s) => s.id === slotId);
        if (!slot) throw new Error('That slot was not found.');
        slot.status = 'waiting'; delete slot.value; delete slot.receivedAt; delete slot.receivedVia;
        if (OL.isClosedStatus && OL.isClosedStatus(task.status)) { task.status = 'Pending Client Action'; delete task.completedAt; }
    }, clientId);
    refreshSlots(clientId, taskId);
};

OL.removeTaskSlot = async function (clientId, taskId, slotId) {
    await updateAndSync(() => {
        const task = findTask(clientId, taskId);
        if (!task) throw new Error('That task was not found.');
        task.slots = slotsOf(task).filter((s) => s.id !== slotId);
    }, clientId);
    refreshSlots(clientId, taskId);
};

// ---- the request form -------------------------------------------------------------------------------------------------
const requestTitleFor = (client, task) => {
    const item = requestIdsForTask(task).map((id) => OL.findRequestItem(client, id)).filter(Boolean)[0];
    return item ? OL.requestItemTitle(client, item) : '';
};

function waitingSlots(client, { requestId = '', taskId = '' } = {}) {
    const out = [];
    tasksOf(client).forEach((task) => {
        if (taskId && String(task.id) !== String(taskId)) return;
        if (requestId && !requestIdsForTask(task).map(String).includes(String(requestId))) return;
        slotsOf(task).filter(isWaiting).forEach((s) => out.push({ task, slot: s, group: requestTitleFor(client, task) || 'Other items' }));
    });
    return out;
}

OL.openRequestFormModal = function (clientId, requestId = '', taskId = '') {
    const client = clientOf(clientId);
    if (!client) throw new Error('That project was not found.');
    const rows = waitingSlots(client, { requestId, taskId });
    if (!rows.length) { alert('Nothing is waiting yet. Add items (slots) to a task first, and they will show up here.'); return; }
    const groups = [...new Set(rows.map((r) => r.group))];
    const body = groups.map((g) => `<div style="margin-bottom:12px;"><div class="tiny muted uppercase bold" style="margin-bottom:6px;">${esc(g)}</div>${rows.filter((r) => r.group === g).map((r) => `
        <label style="display:flex;gap:8px;align-items:center;padding:6px 8px;border:1px solid var(--line);border-radius:8px;margin-bottom:4px;font-size:13px;cursor:pointer;">
            <input type="checkbox" class="rf-item" value="${esc(r.slot.id)}" checked>
            <span style="flex:1;"><b>${esc(r.slot.label)}</b> <span class="tiny muted">for ${esc(r.task.title || r.task.name || 'task')}</span></span>
            ${r.slot.formToken ? '<span class="pill tiny soft" style="font-size:10px;">already on a form</span>' : ''}
        </label>`).join('')}</div>`).join('');
    const defaultIntro = `Hi,\n\nTo keep things moving we need a few items from you. You can fill everything in on one page: paste a link (Drive, Dropbox...) or type the answer. Each answer saves as you go, so you can come back to finish.\n\nThank you!`;
    OL.showOverlayModal(`
        <div style="padding:24px;width:100%;max-width:none;" onclick="event.stopPropagation()">
            <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:16px;">
                <h3 style="margin:0;">Send a request form to ${esc(client.meta?.name || 'the client')}</h3>
                <button class="btn tiny soft" onclick="OL.closeModal()">x</button>
            </div>
            <div id="rf-body">
                <label class="tiny muted bold uppercase">Form title</label>
                <input type="text" id="rf-title" class="modal-input" value="What we need from you" style="margin-bottom:10px;">
                <label class="tiny muted bold uppercase">Message the client sees at the top</label>
                <textarea id="rf-intro" class="modal-input" rows="5" style="margin-bottom:12px;">${esc(defaultIntro)}</textarea>
                <label class="tiny muted bold uppercase">Items on the form</label>
                <div style="margin-top:6px;">${body}</div>
                <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:12px;">
                    <button class="btn soft" onclick="OL.closeModal()">Cancel</button>
                    <button class="btn primary" id="rf-create" onclick="OL.createRequestForm('${esc(clientId)}','${esc(requestId)}')">Create link</button>
                </div>
            </div>
        </div>`, { wide: true });
};

OL.createRequestForm = async function (clientId, requestId) {
    const client = clientOf(clientId);
    const slotIds = [...document.querySelectorAll('.rf-item:checked')].map((c) => c.value);
    if (!slotIds.length) { alert('Tick at least one item for the form.'); return; }
    const title = String(document.getElementById('rf-title')?.value || '').trim() || 'What we need from you';
    const intro = String(document.getElementById('rf-intro')?.value || '').trim();
    const rows = waitingSlots(client).filter((r) => slotIds.includes(r.slot.id));
    if (rows.length !== slotIds.length) throw new Error('One of the ticked items is no longer waiting. Close this window and open it again.');
    const btn = document.getElementById('rf-create');
    if (btn) { btn.disabled = true; btn.textContent = 'Creating...'; }
    const token = newToken();
    const sender = (OL.getCurrentUserName ? OL.getCurrentUserName() : '') || '';
    const senderEmail = ((state.master?.sphynxTeam || []).find((m) => m.name === sender) || {}).email || state.master?.communications?.gmail?.email || '';
    // single request across the form? tie the form to it
    const reqIds = [...new Set(rows.flatMap((r) => requestIdsForTask(r.task).map(String)))];
    const tiedRequest = requestId || (reqIds.length === 1 ? reqIds[0] : '');
    const { error } = await db.from('client_request_forms').insert({
        token, client_id: client.id, client_name: client.meta?.name || '', request_id: tiedRequest || null, title, intro,
        contact_email: senderEmail || null, created_by: sender,
        items: rows.map((r) => ({ id: r.slot.id, label: r.slot.label, hint: r.slot.hint || '', group: r.group === 'Other items' ? '' : r.group })),
    });
    if (error) {
        if (btn) { btn.disabled = false; btn.textContent = 'Create link'; }
        alert(`The form page could not be published (${error.message}). Run 2026_12e_request_forms.sql in Supabase, then try again. Nothing was created.`);
        throw new Error(`Request form insert failed: ${error.message}`);
    }
    try {
        await updateAndSync(() => {
            if (!Array.isArray(client.projectData.requestForms)) client.projectData.requestForms = [];
            client.projectData.requestForms.unshift({ token, requestId: tiedRequest, title, createdAt: new Date().toISOString(), createdBy: sender, slotIds, revoked: false });
            rows.forEach((r) => { r.slot.formToken = token; });
        }, clientId);
    } catch (e) {
        await db.from('client_request_forms').update({ revoked: true }).eq('token', token);   // never leave a live form the app does not know about
        throw e;
    }
    const link = formLink(token);
    const subject = `${title} - ${client.meta?.name || ''}`.trim();
    const mail = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(`${intro}\n\n${link}`)}`;
    const holder = document.getElementById('rf-body');
    if (holder) holder.innerHTML = `
        <div style="padding:6px 0;">
            <p>The form is ready. Send this private link to the client:</p>
            <input type="text" id="rf-link" class="modal-input" readonly value="${esc(link)}" onclick="this.select()">
            <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;">
                <button class="btn primary" onclick="OL.copyRequestFormLink()">Copy link</button>
                <a class="btn soft" href="${esc(mail)}">Start an email</a>
                <button class="btn soft" onclick="OL.closeModal()">Done</button>
            </div>
            <p class="tiny muted" style="margin-top:10px;">As the client fills it in, the slots fill and each task completes once all of its items are in. Answers are picked up every few minutes, or use "Check for answers".</p>
        </div>`;
    if (typeof OL.renderClientTaskManager === 'function' && document.getElementById('client-task-table')) OL.renderClientTaskManager();
};

OL.copyRequestFormLink = async function () {
    const v = document.getElementById('rf-link')?.value || '';
    try { await navigator.clipboard.writeText(v); } catch (e) { document.getElementById('rf-link')?.select(); throw new Error('Could not copy automatically. The link is selected: press Ctrl+C.'); }
};
OL.copyRequestFormLinkFor = async function (token) {
    try { await navigator.clipboard.writeText(formLink(token)); } catch (e) { prompt('Copy this link:', formLink(token)); }
};

OL.revokeRequestForm = async function (clientId, token) {
    if (!confirm('Turn this form off? The client will no longer be able to open the link.')) return;
    const { error } = await db.from('client_request_forms').update({ revoked: true }).eq('token', token);
    if (error) { alert(`Could not turn the form off: ${error.message}`); throw new Error(error.message); }
    await updateAndSync(() => {
        const f = (clientOf(clientId).projectData.requestForms || []).find((x) => x.token === token);
        if (f) f.revoked = true;
        tasksOf(clientOf(clientId)).forEach((t) => slotsOf(t).forEach((s) => { if (s.formToken === token) delete s.formToken; }));
    }, clientId);
    if (typeof OL.renderClientTaskManager === 'function') OL.renderClientTaskManager();
};

// The strip above the project's task list: the Send button and each live form with its progress.
OL.requestFormsPanelHtml = function (client) {
    const forms = (client?.projectData?.requestForms || []).filter((f) => f && !f.revoked);
    const waiting = waitingSlots(client).length;
    const rows = forms.map((f) => {
        const ids = f.slotIds || [];
        const all = tasksOf(client).flatMap(slotsOf).filter((s) => ids.includes(s.id));
        const got = all.filter((s) => s.status === 'received').length;
        const req = f.requestId ? OL.findRequestItem(client, f.requestId) : null;
        return `<div style="display:flex;align-items:center;gap:10px;font-size:12px;padding:4px 0;flex-wrap:wrap;">
            <i data-lucide="clipboard-list" style="width:13px;height:13px;"></i>
            <b>${esc(f.title)}</b>${req ? `<span class="tiny muted">for ${esc(OL.requestItemTitle(client, req))}</span>` : ''}
            <span class="pill tiny soft" style="font-size:10px;${got === all.length && all.length ? 'color:#22c55e;' : ''}">${got} of ${all.length} received</span>
            <button class="btn tiny soft" onclick="OL.copyRequestFormLinkFor('${esc(f.token)}')">Copy link</button>
            <button class="btn tiny soft" onclick="OL.revokeRequestForm('${esc(client.id)}','${esc(f.token)}')">Turn off</button>
        </div>`;
    }).join('');
    return `<div class="card" style="padding:12px 16px;margin-bottom:12px;">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <b style="font-size:13px;"><i data-lucide="circle-dashed" style="width:13px;height:13px;vertical-align:sub;"></i> Waiting on the client: ${waiting} item${waiting === 1 ? '' : 's'}</b>
            <span style="flex:1;"></span>
            <button class="btn tiny soft" onclick="OL.checkRequestFormAnswers(true)"><i data-lucide="refresh-cw" style="width:11px;height:11px;"></i> Check for answers</button>
            <button class="btn tiny primary" onclick="OL.openRequestFormModal('${esc(client.id)}')"><i data-lucide="send" style="width:11px;height:11px;"></i> Send request form</button>
        </div>
        ${rows}
    </div>`;
};

// ---- the client's answers ---------------------------------------------------------------------------------------------
let pulling = false;
OL.checkRequestFormAnswers = async function (manual = false) {
    const result = { filled: 0, completed: 0 };
    if (pulling || !(state.adminMode === true || state.teamMemberMode === true)) return result;
    const withForms = Object.values(state.clients || {}).filter((c) => (c?.projectData?.requestForms || []).some((f) => f && !f.revoked));
    if (!withForms.length) { if (manual) alert('No request forms are out yet.'); return result; }
    pulling = true;
    try {
        const tokens = withForms.flatMap((c) => c.projectData.requestForms.filter((f) => f && !f.revoked).map((f) => f.token));
        const { data: rows, error } = await db.from('client_request_form_answers').select('*').in('token', tokens).is('ingested_at', null);
        if (error) { if (manual) alert(`Could not read the answers: ${error.message}`); console.warn('Request form answers could not be read:', error.message); return result; }
        const handled = [];
        for (const client of withForms) {
            const mine = (rows || []).filter((r) => client.projectData.requestForms.some((f) => f.token === r.token));
            if (!mine.length) continue;
            await updateAndSync(() => {
                mine.forEach((r) => {
                    const task = tasksOf(client).find((t) => slotsOf(t).some((s) => s.id === r.item_id));
                    const slot = task && slotsOf(task).find((s) => s.id === r.item_id);
                    if (!slot) { handled.push(r); return; }      // the slot was removed since: nothing to fill, but it is done with
                    if (applyAnswer(client, task, slot, r.value, 'form')) result.completed++;
                    result.filled++; handled.push(r);
                });
            }, client.id);
        }
        for (const r of handled) {
            const { error: upErr } = await db.from('client_request_form_answers').update({ ingested_at: new Date().toISOString() }).eq('token', r.token).eq('item_id', r.item_id);
            if (upErr) console.warn('Could not mark an answer as picked up:', upErr.message);
        }
        if (result.filled) {
            if (typeof OL.renderClientTaskManager === 'function' && document.getElementById('client-task-table')) OL.renderClientTaskManager();
            if (manual) alert(`${result.filled} item${result.filled === 1 ? '' : 's'} received${result.completed ? `, ${result.completed} task${result.completed === 1 ? '' : 's'} completed` : ''}.`);
        } else if (manual) alert('No new answers yet.');
    } catch (err) {
        console.warn('Request form check failed:', err);
        if (manual) alert(`Could not check for answers: ${err.message || err}`);
    } finally {
        pulling = false;
    }
    return result;
};

if (typeof window !== 'undefined' && typeof setTimeout === 'function' && !window.__OL_NO_TIMERS__) {
    setTimeout(() => OL.checkRequestFormAnswers(false), 30 * 1000);
    setInterval(() => OL.checkRequestFormAnswers(false), 5 * 60 * 1000);
}
