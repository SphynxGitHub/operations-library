//======================= FEATURES / SCOPING =======================//
// Extracted from app.js "SCOPING AND PRICING SECTION" + "SCOPING-TASKS
// OVERLAP" (no clean boundary between them, so combined into one module
// same as with analysis.js earlier).
// Owns: the scoping sheet (line items, rounds, team multipliers,
// discounts), the pricing-rate "folder" modal, and scoping-item
// dependency management.

import { baseRateFor, currentBaseRate, lockRateOnStatus } from '../core/base-rate.js';
import { state, esc, uid, getActiveClient, persist, loadFullClient, updateAndSync, db } from '../core/data.js';
import { addLink, taskAppliesToRequest } from '../core/task-links.js';
import { applyDecisionAndRound, moveOutOfBacklog, decisionAndRoundOf, getRequestTypes, getCurrentRound, isActiveItem, isRoundApproved, nextOpenRound, SHEET_STATUSES, CONSOLIDATED_REQUEST_TYPES, CONSOLIDATED_SHEET_STATUSES } from '../core/requests.js';
import { deriveWorkStatus, testingPhaseFor, WORK_STATUS_LABELS, ASK_KINDS } from '../core/work-status.js';
import { requestResourceIds, teamMultiplier, priceRequest } from '../core/request-pricing.js';
import { backfillClientRequests } from '../core/request-backfill.js';
import { syncResourceStatuses } from '../core/resource-status.js';
import { isClientFacing } from '../core/request-tasks.js';
import { syncPendingTasks } from '../core/pending-tasks.js';
import { DEFAULT_ASK_TEMPLATES } from '../core/activation.js';

// Names of task statuses that count as finished (falls back to Done).
function closedStatusNames() {
    const names = (typeof OL.getSystemStatuses === 'function' ? OL.getSystemStatuses() : [])
        .filter(st => st.isClosed).map(st => st.name);
    return names.length ? names : ['Done'];
}

export function getScopingDataForResource(resId) {
    const client = getActiveClient();
    if (!client?.projectData?.scopingSheets?.[0]) return null;
    const sheet = client.projectData.scopingSheets[0];
    // Requests are the unit on the sheet; a resource is in scope when a request covers it.
    return sheet.lineItems.find(item => requestResourceIds(item).includes(String(resId)));
}

export function isResourceInScope(resId) {
    return getScopingDataForResource(resId);
}

export function getScopingWorkflowContext() {
    const workflowId = state.focusedWorkflowId;
    if (!workflowId) return null;

    const workflow = OL.getResourceById(workflowId);
    if (!workflow) return null;

    const stepCount = (workflow.steps || []).length;
    const assets = (workflow.steps || []).map(s => OL.getResourceById(s.resourceLinkId)).filter(Boolean);
    
    const typeCounts = assets.reduce((acc, a) => {
        acc[a.type] = (acc[a.type] || 0) + 1;
        return acc;
    }, {});

    const typeSummary = Object.entries(typeCounts)
        .map(([type, count]) => `${count} ${type}${count > 1 ? 's' : ''}`)
        .join(', ');

    return {
        name: workflow.name,
        summary: typeSummary || "No assets mapped yet",
        count: stepCount
    };
};

// 1. RENDER SCOPING SHEET TABLE
// Requests that just became Do Now in an approved round and haven't had
// their activation plan reviewed yet (core/requests.js listNewActivations,
// via OL.pendingRequestActivations). Admin-only — this is where
// OL.openActivationReview gets its entry point; see BUILD_NOTES.
// Sphynx staff (admins AND team members/employees) can add requests and set the sheet's round status. Pricing
// adjustments, removing/moving requests and activation review stay admin-only (state.adminMode).
const isStaffUser = () => !window.IS_GUEST && (state.adminMode === true || state.teamMemberMode === true || window.FORCE_ADMIN === true);

function renderPendingActivationsBanner(client) {
    if (state.adminMode !== true) return '';
    if (typeof OL.pendingRequestActivations !== 'function') return '';

    const pending = OL.pendingRequestActivations(client, state.master?.resources || []);
    if (!pending.length) return '';

    return `
        <div class="filter-banner"
             style="background: rgba(245, 158, 11, 0.08); border: 1px solid #f59e0b; padding: 12px 20px; border-radius: 8px; margin-bottom: 20px;">
            <div style="display:flex; align-items:center; gap:8px; margin-bottom: ${pending.length ? '10px' : '0'};">
                <i data-lucide="rocket" style="width:16px; height:16px; color:#f59e0b;"></i>
                <span style="color: white; font-weight: bold;">
                    ${pending.length} request${pending.length === 1 ? '' : 's'} awaiting activation review
                </span>
            </div>
            <div style="display:flex; flex-direction:column; gap:6px;">
                ${pending.map(({ item, title, round }) => `
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; background: rgba(0,0,0,0.15); padding:6px 10px; border-radius:6px;">
                        <span class="tiny">${esc(title)} <span class="muted">· Round ${round}</span></span>
                        <button class="btn tiny primary" onclick="OL.openActivationReview('${client.id}', '${item.id}')">
                            Review &amp; Activate
                        </button>
                    </div>
                `).join('')}
            </div>
        </div>
    `;
}

// Requests worth tracking but not scheduled into a round yet — a new
// explicit status ('Backlog') rather than just a blank round, since a blank
// round would otherwise fall through getCurrentRound/buildDesired's
// round-1 fallback and get silently swept into Round 1's pricing/approval
// math as if already scheduled. See core/requests.js's buildDesired and
// nextOpenRound.
const tasksLinked = (client, item) => (client?.projectData?.clientTasks || []).filter((t) => t && taskAppliesToRequest(t, item.id)).length;
// ---- Client-facing parts of a scoping row ------------------------------------------------------------------------
// "What you requested" shows the excerpt linked to the request straight from the email (read live, so an updated
// excerpt shows its latest text), or the wording edited on the request ("Client's words"), else its Notes.
const requestedCache = {};   // request id -> { text, source }
let requestedLoadedAt = 0;
async function loadRequestedWords(sheet) {
    if (!sheet || Date.now() - requestedLoadedAt < 30000) return;
    requestedLoadedAt = Date.now();
    const ids = (sheet.lineItems || []).filter((i) => i && i.id != null).map((i) => String(i.id));
    if (!ids.length) return;
    try {
        const ors = [];
        ids.forEach((id) => {
            ors.push(`piece_links.cs.${JSON.stringify([{ targetId: id }])}`);
            if (/^\d+$/.test(id)) ors.push(`piece_links.cs.${JSON.stringify([{ targetId: Number(id) }])}`);
        });
        let { data, error } = await db.from('gmail_messages').select('id, sender, subject, date, piece_links').or(ors.join(',')).order('date', { ascending: false }).limit(300);
        if (error || !data || !data.length) {
            const fb = await db.from('gmail_messages').select('id, sender, subject, date, piece_links').not('piece_links', 'is', null).order('date', { ascending: false }).limit(400);
            data = fb.data || [];
        }
        const found = {};
        (data || []).forEach((m) => (Array.isArray(m.piece_links) ? m.piece_links : []).forEach((l) => {
            if (!l || l.targetType !== 'request' || l.kind === 'attachment' || l.kind === 'email' || !String(l.text || '').trim()) return;
            const id = String(l.targetId);
            if (!ids.includes(id)) return;
            (found[id] = found[id] || []).push({ text: String(l.text).trim(), at: l.createdAt || m.date || '', source: `${(m.sender || '').replace(/<.*>/, '').trim() || 'Email'}${m.date ? ' · ' + new Date(m.date).toLocaleDateString() : ''}` });
        }));
        Object.keys(found).forEach((id) => {
            const list = found[id].sort((a, b) => String(a.at).localeCompare(String(b.at)));
            requestedCache[id] = { text: list.map((x) => x.text).join('\n\n'), source: `Linked excerpt from email · ${list[list.length - 1].source}` };
            const words = document.querySelector(`[data-req-words="${CSS.escape(id)}"]`);
            const src = document.querySelector(`[data-req-src="${CSS.escape(id)}"]`);
            const item = (sheet.lineItems || []).find((i) => String(i.id) === id);
            if (words && !String(item?.clientWords || '').trim()) { words.textContent = requestedCache[id].text; words.style.display = ''; }
            if (src && !String(item?.clientWords || '').trim()) { src.textContent = requestedCache[id].source; src.style.display = ''; }
        });
    } catch (e) { console.warn('Could not load the linked excerpts for the sheet:', e); }
}

// "Items needed from you": the client asks that complete a request, closed by default. Done ones stay, struck through.
function needStripHtml(client, item, isAdmin) {
    const sphynxCtx = { sphynxNames: (state.master?.sphynxTeam || []).map((m) => m.name).concat(OL.thirdPartyAssignees || []) };
    const closed = closedStatusNames();
    const all = client?.projectData?.clientTasks || [];
    const asks = all.filter((t) => t && taskAppliesToRequest(t, item.id) && isClientFacing(t, sphynxCtx));
    if (!asks.length && !isAdmin) return '';
    const isDone = (t) => closed.includes(t.status);
    const open = asks.filter((t) => !isDone(t));
    const blocks = (t) => all.some((x) => x && !isDone(x) && ((x.blockedBy || []).some((d) => d && d.kind === 'task' && String(d.id) === String(t.id)) || (x.blockedOn?.taskIds || []).map(String).includes(String(t.id))));
    const blocking = open.filter(blocks).length;
    const ordered = [...open, ...asks.filter(isDone)];
    return `
        <details class="need-strip" onclick="event.stopPropagation()">
            <summary>
                Items needed from you
                ${blocking ? `<span class="need-tag">${blocking} block${blocking === 1 ? 's' : ''} work</span>` : ''}
                <span style="text-transform:none; letter-spacing:0; font-weight:400; color:var(--muted); margin-left:auto;">${asks.length ? `${open.length} open${asks.length - open.length ? ` · ${asks.length - open.length} done` : ''}` : 'None yet'}</span>
                ${isAdmin ? `<button type="button" class="btn tiny soft" style="margin-left:8px;" onclick="event.preventDefault(); event.stopPropagation(); OL.openAskModal('${esc(String(item.id))}')">+ Add new</button>` : ''}
            </summary>
            ${ordered.map((t) => `
                <div class="need-item ${isDone(t) ? 'done' : ''}">
                    <span class="nbox"></span>
                    <span class="ntitle" onclick="OL.openTaskInContext('${esc(client.id)}','${esc(String(t.id))}')">${esc(t.title || t.name || 'Item')}</span>
                    ${!isDone(t) && blocks(t) ? '<span class="need-tag">blocks build</span>' : ''}
                    ${t.dueDate ? `<span class="tiny muted">${isDone(t) ? 'done' : 'due'} ${esc(String(t.dueDate).slice(0, 10))}</span>` : ''}
                </div>`).join('') || '<div class="tiny muted" style="padding:3px 0;">Nothing is needed from the client yet.</div>'}
        </details>`;
}

// ---- Pending requests (round 0): tasks prepared ahead of time --------------------------------------------------
// Each pending request carries item.pendingTasks (core/pending-tasks.js): the template tasks, kept current with the
// templates, plus any custom tasks and client asks added by hand, with dependencies between them. They are not real
// tasks until the request is activated, so nothing else in the app sees them.
function pendingCtx(client, item) {
    const lookup = (id) => (client?.projectData?.localResources || []).find((r) => r.id === id) || (state.master?.resources || []).find((r) => r.id === id) || null;
    const resources = requestResourceIds(item).map(lookup).filter(Boolean);
    const askTemplates = (state.master?.askTemplates && state.master.askTemplates.length) ? state.master.askTemplates : DEFAULT_ASK_TEMPLATES;
    return { resources, requestType: item.requestType || 'build', resourceType: resources[0]?.type || '', askTemplates };
}

// Brings every pending request's prepared tasks up to date with the templates. Cheap to call on every render: it only
// writes (and re-renders once) when something actually differs.
let pendingSyncBusy = false;
function ensurePendingTasks(client, sheet) {
    if (pendingSyncBusy || !client || !sheet || !isStaffUser()) return;
    const items = (sheet.lineItems || []).filter((i) => i && String(i.status || '') === 'Backlog' && !i.activatedAt);
    const stale = items.filter((i) => {
        const copy = JSON.parse(JSON.stringify(i));
        let n = 0;
        return syncPendingTasks(copy, pendingCtx(client, i), () => 'probe-' + (++n));
    });
    if (!stale.length) return;
    pendingSyncBusy = true;
    Promise.resolve(OL.updateAndSync(() => {
        stale.forEach((i) => syncPendingTasks(i, pendingCtx(client, i), uid));
    })).finally(() => { pendingSyncBusy = false; renderScopingSheet(); });
}

// Requests whose round is approved (and Do Now) are activated automatically: their prepared tasks become real tasks,
// with no review screen. Requests that already have tasks linked and nothing prepared are only marked activated.
let autoActivating = false;
async function autoActivateRequests(client) {
    if (autoActivating || !isStaffUser() || typeof OL.pendingRequestActivations !== 'function' || typeof OL.openActivationReview !== 'function') return;
    const tried = (autoActivateRequests.tried = autoActivateRequests.tried || new Set());
    const waiting = OL.pendingRequestActivations(client, state.master?.resources || []).filter(({ item }) => !tried.has(item.id));
    if (!waiting.length) return;
    autoActivating = true;
    try {
        for (const { item } of waiting) tried.add(item.id);
        for (const { item } of waiting) await OL.openActivationReview(client.id, item.id, { silent: true });
    } catch (e) { console.warn('Automatic activation failed:', e); }
    finally { autoActivating = false; }
    renderScopingSheet();
}

function renderPendingTotals(sheet) {
    const area = document.getElementById('pending-totals-area');
    if (!area) return;
    const items = (sheet.lineItems || []).filter((i) => i && String(i.status || '') === 'Backlog');
    if (!items.length) { area.innerHTML = ''; return; }
    let gross = 0, net = 0;
    items.forEach((item) => {
        const res = OL.getResourceById(item.resourceId);
        if (!res) return;
        gross += OL.calculateBaseFeeWithMultiplier(item, res);
        const party = String(item.responsibleParty || '').toLowerCase();
        if (party === 'sphynx' || party === 'joint') net += OL.calculateRowFee(item, res);
    });
    area.innerHTML = `
    <div class="grand-totals-bar" style="border-style:dashed; opacity:0.92;">
      <div class="grand-actions"><span class="tiny muted uppercase bold">Pending requests total</span></div>
      <div class="total-item-gross"><div class="tiny muted uppercase bold">Gross Value</div><div style="font-size:14px; font-weight:600;">$${gross.toLocaleString()}</div></div>
      <div class="total-item-net"><div class="tiny muted uppercase bold">If all added</div><div style="font-size:22px; font-weight:900; line-height:1;">$${net.toLocaleString()}</div></div>
    </div>`;
}

function pendingTaskRowHtml(item, p, all) {
    const waits = (p.blockedBy || []).map((d) => all.find((x) => x.id === d.id)).filter(Boolean);
    const options = all.filter((x) => x.id !== p.id && !(p.blockedBy || []).some((d) => d.id === x.id));
    const isAsk = p.kind === 'ask';
    return `
        <div style="display:flex; flex-wrap:wrap; align-items:center; gap:4px 8px; padding:4px 0; min-width:0;">
            <i data-lucide="${isAsk ? 'user-round' : 'wrench'}" style="width:11px;height:11px;flex-shrink:0;color:${isAsk ? '#f59e0b' : 'var(--muted)'};"></i>
            <span class="tiny" style="flex:1 1 220px; min-width:0; overflow-wrap:anywhere;">${esc(p.title)}</span>
            <span class="pill tiny soft" style="font-size:9px;">${isAsk ? 'Client ask' : 'Sphynx task'}${p.custom ? ' · custom' : ' · template'}</span>
            ${waits.map((w) => `<span class="pill tiny" style="font-size:9px; color:#f59e0b; border:1px solid #f59e0b;">waits on: ${esc(String(w.title).slice(0, 40))} <a style="cursor:pointer;" title="Remove" onclick="OL.removePendingDep('${esc(item.id)}','${esc(p.id)}','${esc(w.id)}')">&times;</a></span>`).join('')}
            ${options.length ? `<select class="tiny-select" style="max-width:150px;" onchange="if(this.value){OL.addPendingDep('${esc(item.id)}','${esc(p.id)}',this.value);}"><option value="">+ waits on…</option>${options.map((o) => `<option value="${esc(o.id)}">${esc(String(o.title).slice(0, 50))}</option>`).join('')}</select>` : ''}
            ${p.custom ? `<button class="btn tiny soft" style="padding:1px 6px; color:#ef4444;" title="Remove" onclick="OL.removePendingTask('${esc(item.id)}','${esc(p.id)}')">&times;</button>` : ''}
        </div>`;
}

function renderBacklogSection(client, sheet, showUnits) {
    const items = (sheet.lineItems || []).filter((i) => i && String(i.status || '') === 'Backlog');
    if (!items.length) return '';
    const open = state.ui?.pendingOpen || {};
    return `
        <div style="margin-top:34px; border:1.5px dashed var(--muted); border-radius:8px; overflow:hidden;">
            <div style="display:flex; align-items:center; gap:10px; width:100%; padding:10px 16px; background:rgba(148,163,184,0.1); border-bottom:1px dashed var(--muted);">
                <i data-lucide="inbox" style="width:14px;height:14px;color:var(--muted);"></i>
                <strong style="text-transform:uppercase; font-size:11px; color:var(--muted);">Pending Requests</strong>
                <span class="pill tiny soft">Round 0</span>
                <span class="tiny muted">${items.length} request${items.length === 1 ? '' : 's'} · tasks are prepared but not scheduled</span>
            </div>
            ${items.map((item, idx) => {
                const tasks = Array.isArray(item.pendingTasks) ? item.pendingTasks : [];
                const asks = tasks.filter((t) => t.kind === 'ask').length;
                const isOpen = !!open[item.id] && isStaffUser();
                return `
                <div style="border-bottom:1px solid var(--line);">
                    ${renderScopingRow(item, idx, showUnits)}
                    <div style="display:flex; align-items:center; gap:8px; padding:4px 14px 8px 34px; flex-wrap:wrap;">
                        ${isStaffUser() ? `<button class="btn tiny soft" onclick="OL.togglePendingTasks('${esc(item.id)}')"><i data-lucide="${isOpen ? 'chevron-down' : 'chevron-right'}" style="width:11px;height:11px;"></i> Prepared tasks (${tasks.length - asks} + ${asks} client ask${asks === 1 ? '' : 's'})</button>` : ''}
                        <button class="btn tiny soft" title="Paste or type several tasks, one per line" onclick="OL.openBulkTasksModal('${esc(item.id)}')">Add several tasks</button>
                        <button class="btn tiny soft" title="Link existing tasks (including client tasks) to this request" onclick="OL.openLinkTasksModal('${esc(item.id)}')">Link tasks${tasksLinked(client, item) ? ` (${tasksLinked(client, item)})` : ''}</button>
                        ${isStaffUser() ? `<button class="btn tiny primary" style="margin-left:auto;" onclick="OL.addBacklogItemToSheet('${esc(item.id)}')">Add to scoping sheet</button>` : ''}
                    </div>
                    ${isOpen ? `
                    <div style="padding:6px 14px 12px 34px; background:rgba(148,163,184,0.04);">
                        <div class="tiny muted" style="margin-bottom:4px;">Template tasks follow the templates automatically. Add anything specific to this request below.</div>
                        ${tasks.length ? tasks.map((p) => pendingTaskRowHtml(item, p, tasks)).join('') : '<span class="tiny muted">No prepared tasks.</span>'}
                        <div style="display:flex; gap:6px; margin-top:8px; flex-wrap:wrap;">
                            <input id="pending-new-${esc(item.id)}" class="modal-input tiny" style="flex:1 1 260px;" placeholder="New task or client ask title…" onkeydown="if(event.key==='Enter'){OL.addPendingTask('${esc(item.id)}','task');}">
                            <button class="btn tiny soft" onclick="OL.addPendingTask('${esc(item.id)}','ask')">+ Client ask</button>
                            <button class="btn tiny soft" onclick="OL.addPendingTask('${esc(item.id)}','task')">+ Custom task</button>
                        </div>
                    </div>` : ''}
                </div>`;
            }).join('')}
        </div>
    `;
}

OL.togglePendingTasks = function (itemId) {
    if (!state.ui) state.ui = {};
    state.ui.pendingOpen = { ...(state.ui.pendingOpen || {}), [itemId]: !(state.ui.pendingOpen || {})[itemId] };
    renderScopingSheet();
};
function pendingItem(itemId) {
    return getActiveClient()?.projectData?.scopingSheets?.[0]?.lineItems?.find((i) => String(i.id) === String(itemId));
}
OL.addPendingTask = async function (itemId, kind) {
    const input = document.getElementById(`pending-new-${itemId}`);
    const title = (input?.value || '').trim();
    if (!title) { input?.focus(); return; }
    await OL.updateAndSync(() => {
        const item = pendingItem(itemId);
        if (!item) return;
        if (!Array.isArray(item.pendingTasks)) item.pendingTasks = [];
        item.pendingTasks.push({ id: uid(), key: '', kind: kind === 'ask' ? 'ask' : 'implementation', templateId: null, custom: true, title, instructions: '', askKind: kind === 'ask' ? 'document' : null, resourceId: null, resourceName: '', blockedBy: [] });
    });
    renderScopingSheet();
};
OL.removePendingTask = async function (itemId, taskId) {
    await OL.updateAndSync(() => {
        const item = pendingItem(itemId);
        if (!item?.pendingTasks) return;
        item.pendingTasks = item.pendingTasks.filter((p) => p.id !== taskId);
        item.pendingTasks.forEach((p) => { p.blockedBy = (p.blockedBy || []).filter((d) => d.id !== taskId); });
    });
    renderScopingSheet();
};
OL.addPendingDep = async function (itemId, taskId, depId) {
    await OL.updateAndSync(() => {
        const p = pendingItem(itemId)?.pendingTasks?.find((x) => x.id === taskId);
        if (p && !(p.blockedBy || []).some((d) => d.id === depId)) p.blockedBy = [...(p.blockedBy || []), { id: depId }];
    });
    renderScopingSheet();
};
OL.removePendingDep = async function (itemId, taskId, depId) {
    await OL.updateAndSync(() => {
        const p = pendingItem(itemId)?.pendingTasks?.find((x) => x.id === taskId);
        if (p) p.blockedBy = (p.blockedBy || []).filter((d) => d.id !== depId);
    });
    renderScopingSheet();
};

// Pulls a backlog item onto the sheet: gives it the next open round
// (core/requests.js nextOpenRound — the current draft round, or a new one
// after the last existing round) and moves it to 'Considering', the normal
// starting status for a manually entered request. From here it behaves
// exactly like any other line — Do Now, round approval, activation.
export async function addBacklogItemToSheet(itemId) {
    const client = getActiveClient();
    const sheet = client?.projectData?.scopingSheets?.[0];
    if (!client || !sheet) return;
    const item = sheet.lineItems.find((i) => String(i.id) === String(itemId));
    if (!item) return;

    await OL.updateAndSync(() => {
        // Heal request-only lines created before they were given a
        // synthetic resourceId (e.g. from an email excerpt) — without one the
        // sheet can't resolve the line and hides it.
        if (!item.resourceId && item.name) {
            item.resourceId = 'reqline-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        }
        const target = nextOpenRound(sheet);
        // Backlog is round 0: giving it a round takes it out, with the decision it already had (Do Now if none).
        moveOutOfBacklog(item, target);
        // On a sheet still carrying the old sheet-wide 'Approved' flag, a
        // round with no entry of its own counts as approved AND starts
        // collapsed — so a brand-new round would swallow the request out of
        // view. Give the new round its own draft entry, expanded.
        if (!sheet.roundApprovals) sheet.roundApprovals = {};
        const entry = sheet.roundApprovals[String(target)];
        if (!entry || !entry.status) {
            sheet.roundApprovals[String(target)] = {
                ...(entry || {}),
                status: 'Drafting',
                statusChangedAt: new Date().toISOString(),
                approvedAt: null,
                collapsed: false,
            };
        }
    });

    renderScopingSheet();
}

// Nudges a line item into an earlier/later round without opening the edit
// modal. Blocked from moving into an already-approved round — this would
// let someone retroactively reopen finished work by relabeling it as a
// different, unapproved round.
export async function moveItemRound(itemId, delta) {
    const client = getActiveClient();
    const sheet = client?.projectData?.scopingSheets?.[0];
    if (!client || !sheet) return;
    const item = sheet.lineItems.find((i) => String(i.id) === String(itemId));
    if (!item) return;

    const current = Math.max(parseInt(item.round, 10) || 1, 1);
    const target = current + delta;
    if (target < 1) return;
    if (isRoundApproved(sheet, target)) return;   // UI already disables this case; guard against a stale click

    await OL.updateAndSync(() => { item.round = target; });
    renderScopingSheet();
}

// Whether a round is currently shown collapsed — explicit state wins if
// set; otherwise an approved round defaults to collapsed (see
// toggleRoundCollapse) and everything else defaults open. The current/
// active round never auto-collapses from the legacy sheet-wide status
// fallback below, even if the whole sheet was once marked Approved —
// that fallback exists for old rounds predating per-round approval, not
// to hide the round where new work (e.g. a just-added backlog item) just
// landed. An explicit collapse the user set by hand still wins either way.
function isRoundCollapsed(sheet, round, isCurrent = false) {
    const entry = sheet.roundApprovals?.[String(round)] || {};
    if (entry.collapsed === true) return true;
    if (entry.collapsed === false) return false;
    if (isCurrent) return false;
    return (entry.status || sheet.status || '') === 'Approved';
}

// Closed/approved rounds collapse out of the default view once done — not
// deleted, just visually tucked away; pricing/totals still compute over
// their line items either way (see renderRoundGroup), only the row list
// itself is hidden.
export async function toggleRoundCollapse(round) {
    const client = getActiveClient();
    const sheet = client?.projectData?.scopingSheets?.[0];
    if (!client || !sheet) return;
    const key = String(round);
    const isCurrent = getCurrentRound(sheet, i => !!OL.getResourceById(i.resourceId)) === Number(round);
    const nowCollapsed = isRoundCollapsed(sheet, round, isCurrent);

    await OL.updateAndSync(() => {
        if (!sheet.roundApprovals) sheet.roundApprovals = {};
        sheet.roundApprovals[key] = { ...(sheet.roundApprovals[key] || {}), collapsed: !nowCollapsed };
    });

    renderScopingSheet();
}

export function renderScopingSheet() {
    if (typeof OL.registerView === 'function') {
        OL.registerView(() => renderScopingSheet());
    }

    OL.registerView(renderScopingSheet);

    const urlParams = new URLSearchParams(window.location.hash.split('?')[1]);
    const focusId = urlParams.get('focus');
    
    if (focusId) {
        state.scopingFilterActive = true;
        state.scopingTargetId = focusId;
    }

    const container = document.getElementById("mainContent");
    const client = getActiveClient();
    const isAdmin = state.adminMode === true;
    
    if (!container || !client) return;
    container.style.cssText = '';
    document.body.classList.remove('is-visualizer');

    if (!client.projectData) client.projectData = {};
    if (!client.projectData.localResources) client.projectData.localResources = [];
    if (!client.projectData.scopingSheets) {
        client.projectData.scopingSheets = [{ id: "initial", lineItems: [] }];
    }

    const sheet = client.projectData.scopingSheets[0];
    const baseRate = client.projectData.customBaseRate || state.master.rates.baseHourlyRate || 300;
    const showUnits = !!state.ui?.showScopingUnits;
    const wfContext = OL.getScopingWorkflowContext();
    
    const q = (state.scopingSearch || "").toLowerCase();
    const typeF = state.scopingTypeFilter || "All";
    const statusF = state.scopingStatusFilter || "All";
    const partyF = state.scopingPartyFilter || "All";

    const filteredItems = sheet.lineItems.filter(item => {
        if (state.scopingFilterActive && state.scopingTargetId) {
            return String(item.resourceId) === String(state.scopingTargetId);
        }

        const res = OL.getResourceById(item.resourceId);
        if (!res) return false;

        const matchesSearch = res.name.toLowerCase().includes(q) || (res.description || "").toLowerCase().includes(q);
        const matchesType = typeF === "All" || (item.requestType || 'build') === typeF;
        const matchesStatus = statusF === "All" || item.status === statusF;
        const matchesParty = partyF === "All" || item.responsibleParty === partyF;

        return matchesSearch && matchesType;
    });

    const availableTypes = [...new Set(sheet.lineItems.map(i => i.requestType || 'build'))].sort();
    const availableParties = [...new Set(sheet.lineItems.map(i => i.responsibleParty))].filter(Boolean).sort();

    const roundGroups = {};
    filteredItems.filter((item) => String(item.status || '') !== 'Backlog').forEach((item) => {
        const r = parseInt(item.round, 10) || 1;
        if (!roundGroups[r]) roundGroups[r] = [];
        roundGroups[r].push(item);
    });

    const sortedRoundKeys = Object.keys(roundGroups)
        .map((n) => parseInt(n, 10))
        .sort((a, b) => a - b);

    container.innerHTML = `
    <div class="section-header" style="display:flex; align-items:center; gap:12px;">
        <i data-lucide="table-properties" style="width:28px; height:24px; color:var(--accent);"></i>
        <div style="flex:1;">
            <h2 style="margin:0;">${esc(client.meta.name)} Scoping Sheet</h2>
        </div>
        <div class="header-actions">
            <button class="btn small soft" onclick="OL.toggleScopingUnits()" style="display:flex; align-items:center; gap:6px;">
                <i data-lucide="${showUnits ? "eye-off" : "eye"}" style="width:14px; height:14px;"></i>
                ${showUnits ? "Hide Units" : "Show Units"}
            </button>
            
            ${isStaffUser() ? `
                <button class="btn primary" onclick="OL.openRequestLineModal()" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="plus" style="width:14px; height:14px;"></i> Add Request
                </button>
            ` : ''}
        </div>
    </div>

    ${state.scopingFilterActive ? `
        <div style="display: flex; gap: 10px; margin-bottom: 20px;">
            <button class="btn primary" style="display:flex; align-items:center; gap:6px;"
                    onclick="state.scopingFilterActive = false; state.scopingTargetId = null; location.hash='#/scoping-sheet';">
                <i data-lucide="arrow-left" style="width:14px; height:14px;"></i> Show Full Scoping Sheet
            </button>
            <button class="btn soft" style="display:flex; align-items:center; gap:6px;"
                    onclick="state.scopingFilterActive = false; state.scopingTargetId = null; location.hash='#/visualizer';">
                <i data-lucide="map" style="width:14px; height:14px;"></i> Back to Flow Map
            </button>
        </div>
    ` : ''}

    ${wfContext ? `
        <div class="workflow-context-widget" 
             style="background: rgba(56, 189, 248, 0.05); border: 1px solid rgba(56, 189, 248, 0.2); padding: 12px 15px; border-radius: 8px; margin-bottom: 25px; display: flex; align-items: center; gap: 15px;">
            <i data-lucide="workflow" style="width:24px; height:24px; color:var(--accent);"></i>
            <div style="flex: 1;">
                <div class="tiny accent bold uppercase" style="font-size: 9px; letter-spacing: 0.05em;">Active Mapping Context</div>
                <div style="font-weight: bold; color: white; font-size: 14px;">${esc(wfContext.name)}</div>
                <div class="tiny muted">${wfContext.summary}</div>
            </div>
            <button class="btn tiny primary" onclick="location.hash='#/visualizer'" style="display:flex; align-items:center; gap:6px;">
                View Map <i data-lucide="chevron-right" style="width:12px; height:12px;"></i>
            </button>
        </div>
    ` : ''}

    ${state.scopingFilterActive ? `
        <div class="filter-banner" 
             style="background: rgba(16, 185, 129, 0.1); border: 1px solid #10b981; padding: 12px 20px; border-radius: 8px; margin-bottom: 20px; display: flex; justify-content: space-between; align-items: center;">
            <div>
                <span class="tiny accent bold uppercase" style="display:block; font-size:9px;">Surgical View Active</span>
                <span style="color: white; font-weight: bold;">Showing scoped details for linked resource</span>
            </div>
            <button class="btn tiny primary" 
                    onclick="state.scopingFilterActive = false; state.scopingTargetId = null; renderScopingSheet()">
                Show Full Sheet
            </button>
        </div>
    ` : ''}
    
    <div class="toolbar" style="display:grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap:10px; margin-bottom: 20px; background: rgba(255,255,255,0.03); padding: 12px; border-radius: 8px; border: 1px solid var(--line);">
        <input type="text" id="scoping-search-input" class="modal-input tiny" 
               placeholder="Search..." value="${state.scopingSearch || ''}"
               oninput="state.scopingSearch = this.value; renderScopingSheet(); OL.refocus('scoping-search-input')">
        
        <select class="modal-input tiny" onchange="state.scopingTypeFilter = this.value; renderScopingSheet()">
            <option value="All">All Types</option>
            ${availableTypes.map(t => `<option value="${esc(t)}" ${typeF === t ? 'selected' : ''}>${esc((getRequestTypes().find((x) => x.key === t) || {}).label || t)}</option>`).join('')}
        </select>

        <select class="modal-input tiny" onchange="state.scopingStatusFilter = this.value; renderScopingSheet()">
            <option value="All">All Statuses</option>
            ${['Do Now', 'Do Later', 'Done'].map(s => `<option value="${s}" ${statusF === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>

        <select class="modal-input tiny" onchange="state.scopingPartyFilter = this.value; renderScopingSheet()">
            <option value="All">All Parties</option>
            ${availableParties.map(p => `<option value="${p}" ${partyF === p ? 'selected' : ''}>${p}</option>`).join('')}
        </select>
    </div>

    <div class="scoping-grid">
        <div class="grid-row grid-header">
            <div class="col-requested">What you requested</div>
            <div class="col-expand">What we will deliver</div>
            <div class="col-status">Status / Responsible party</div>
            <div class="col-price" style="text-align:right;">Price</div>
            <div class="col-actions"></div>
        </div>
    </div>

    <div class="rounds-container">
        ${sortedRoundKeys.length > 0 
            ? sortedRoundKeys.map((r) =>
                renderRoundGroup(
                    `Round ${r}`,
                    roundGroups[r],
                    baseRate,
                    showUnits,
                    client.meta.name,
                    r
                )
            ).join("")
            : `<div class="p-40 muted italic text-center">No items match your current filters.</div>`
        }
    </div>

    <div id="grand-totals-area"></div>

    ${renderBacklogSection(client, sheet, showUnits)}
    <div id="pending-totals-area"></div>
    `;

    ensurePendingTasks(client, sheet);
    autoActivateRequests(client);
    renderPendingTotals(sheet);
    loadRequestedWords(sheet);
    // Pending requests aren't in a round yet, so they are not part of the sheet's totals.
    renderGrandTotals(sheet.lineItems.filter((i) => String(i?.status || '') !== 'Backlog'), baseRate);
    
    if (window.lucide) {
        window.lucide.createIcons();
    }
};

// 2. RENDER ROUND GROUPS
export function renderRoundGroup(roundName, items, baseRate, showUnits, clientName, roundNum) {
    const client = getActiveClient();
    const sheet = client.projectData.scopingSheets[0];
    
    let roundGrossValue = 0;
    let billableSubtotal = 0;
    let roundDeductionAmt = 0;
    let finalRoundNet = 0;
    let totalRoundSavings = 0;

    items.forEach(item => {
        const res = OL.getResourceById(item.resourceId);
        if (!res) return;

        const itemStickerPrice = OL.calculateBaseFeeWithMultiplier(item, res) || 0;
        roundGrossValue += itemStickerPrice;

        const status = String(item.status || "").toLowerCase().trim();
        const party = String(item.responsibleParty || "").toLowerCase().trim();
        
        if (status === 'do now' && (party === 'sphynx' || party === 'joint')) {
            billableSubtotal += (OL.calculateRowFee(item, res) || 0);
        }
    });

    const rKey = String(roundNum);
    if (sheet.roundDiscounts && sheet.roundDiscounts[rKey]) {
        const rDisc = sheet.roundDiscounts[rKey];
        const discVal = parseFloat(rDisc.value) || 0;
        
        roundDeductionAmt = (rDisc.type === '%') 
            ? Math.round(billableSubtotal * (discVal / 100)) 
            : discVal;
    }

    finalRoundNet = billableSubtotal - roundDeductionAmt;
    totalRoundSavings = roundGrossValue - finalRoundNet;

    // getCurrentRound now gates on each round's own approval (isRoundApproved)
    // internally, so the old "&& sheet.status === 'Approved'" prefix here
    // would double-gate against the legacy sheet-wide flag specifically —
    // dropped in favor of letting each round's own status decide.
    const isCurrentRound = getCurrentRound(sheet, i => !!OL.getResourceById(i.resourceId)) === Number(roundNum);
    const collapsed = isRoundCollapsed(sheet, roundNum, isCurrentRound);
    const rows = collapsed ? '' : items.map((item, idx) => renderScopingRow(item, idx, showUnits)).join("");

    const roundApprovalStatus = sheet.roundApprovals?.[String(roundNum)]?.status || sheet.status || '';
    const roundIsAdmin = isStaffUser();

    return `
        <div class="round-outer">
            <div class="round-gutter">
                <div class="round-gutter-toggle" onclick="OL.toggleRoundCollapse(${Number(roundNum)})" title="${collapsed ? 'Show this round\'s items' : 'Tuck this round away'}">${collapsed ? '+' : '\u2212'}</div>
                ${collapsed ? '' : '<div class="round-gutter-line"></div>'}
            </div>
            <div class="round-section" style="border: 1px solid var(--panel-border); border-radius: 8px; overflow: hidden;">
            <div class="grid-row round-header-row" style="background: rgba(56, 189, 248, 0.1); border-bottom: 1px solid var(--accent);">
                <div class="col-requested">
                    <div style="display:flex; align-items:center; gap:8px;">
                        <strong style="color: var(--accent); text-transform: uppercase; font-size: 11px;">${esc(roundName)}</strong>
                        ${isCurrentRound ? '<span class="pill tiny accent">Current</span>' : ''}
                    </div>
                    ${typeof OL.roundStatusHtml === 'function' ? `<div style="margin-top:2px;">${OL.roundStatusHtml(client, sheet, roundNum, isCurrentRound)}</div>` : ''}
                </div>
                <div class="col-expand tiny muted">${items.length} request${items.length === 1 ? '' : 's'}</div>
                <div class="col-status">
                    ${roundIsAdmin ? `
                        <select class="tiny-select" title="Approval status for this round"
                                onchange="OL.setRoundApprovalStatus(${Number(roundNum)}, this.value)">
                            <option value="">Round status…</option>
                            ${SHEET_STATUSES.map(st => `<option value="${esc(st)}" ${roundApprovalStatus === st ? 'selected' : ''}>${esc(st)}</option>`).join('')}
                        </select>
                    ` : (roundApprovalStatus ? `<span class="pill tiny ${roundApprovalStatus === 'Approved' ? 'accent' : 'soft'}">${esc(roundApprovalStatus)}</span>` : '')}
                </div>
                <div class="col-price">
                    <div class="price-net">$${finalRoundNet.toLocaleString()}</div>
                    <div class="price-sub">Gross $${roundGrossValue.toLocaleString()}${totalRoundSavings > 0 ? ` · -$${totalRoundSavings.toLocaleString()}` : ''}</div>
                </div>
                <div class="col-actions" style="flex-direction:column !important; align-items:flex-end; gap:4px;">
                    <button class="btn tiny soft" onclick="OL.openDebrief(${Number(roundNum)})" title="Debrief document for this round: scope, what was completed, change notes, testing checklist, common errors">
                        <i data-lucide="file-text" style="width:11px;height:11px;"></i>
                    </button>
                    <button class="btn tiny soft" onclick="OL.openRoundRoleAssignmentsModal('${client.id}', '${sheet.id}', ${Number(roundNum)})" title="Role Assignments & Comp for this round">
                        <i data-lucide="percent" style="width:11px;height:11px;"></i>
                    </button>
                </div>
            </div>
            <div class="round-grid">${rows}</div>
            </div>
        </div>
    `;
    if (window.lucide) {
        window.lucide.createIcons();
    }
};

function resolveResourceForItem(item, id) {
    const owner = Object.values(state.clients || {}).find(c => (c?.projectData?.scopingSheets || []).some(sh => (sh?.lineItems || []).includes(item))) || getActiveClient();
    return (owner?.projectData?.localResources || []).find(r => String(r.id) === String(id))
        || (state.master?.resources || []).find(r => String(r.id) === String(id))
        || OL.getResourceById(id) || null;
}

export function getRequestPriceBreakdown(item, primary) {
    const client = getActiveClient();
    const rates = state.master.rates || {};
    const resources = requestResourceIds(item).map((id, i) => (i === 0 ? (primary || OL.getResourceById(id)) : resolveResourceForItem(item, id)));
    return priceRequest(item, resources, {
        vars: rates.variables || {},
        baseRate: baseRateFor(client, state.master, item),
        multiplier: teamMultiplier(item, { rate: rates.teamMultiplier, teamCount: (client?.projectData?.teamMembers || []).length || 1 }),
    });
}

export function calculateBaseFeeWithMultiplier(item, resource) {
    if (!item) return 0;
    if (requestResourceIds(item).length > 1) return getRequestPriceBreakdown(item, resource).gross;
    const vars = state.master.rates.variables || {};
    
    let calcData = { ...(resource?.data || {}), ...(item.data || {}) };
    
    let baseAmount = 0;
    let hasTechnicalData = false;

    Object.entries(calcData).forEach(([varId, count]) => {
        const v = vars[varId];
        const numCount = parseFloat(count) || 0;
        if (v && numCount > 0 && v.applyTo === resource?.type) {
            baseAmount += numCount * (parseFloat(v.value) || 0);
            hasTechnicalData = true;
        }
    });

    if (!hasTechnicalData) {
        const client = getActiveClient();
        const baseRate = baseRateFor(client, state.master, item);
        baseAmount = (parseFloat(item.manualHours) || 0) * baseRate;
    }

    let multiplier = 1.0;
    const mode = (item.teamMode || 'everyone').toLowerCase();
    if (mode !== 'global') {
        const rate = parseFloat(state.master.rates.teamMultiplier) || 1.1;
        const inc = rate - 1;
        const count = mode === 'individual' ? (item.teamIds || []).length : (getActiveClient()?.projectData?.teamMembers || []).length || 1;
        multiplier = 1 + (Math.max(0, count - 1) * inc);
    }

    return Math.round(baseAmount * multiplier);
};

export function renderScopingRow(item, idx, showUnits) {
    // Internal tasks aren't shown on the scoping sheet (they live on the Tasks page); only the client-facing
    // "Items needed from you" strip is, inside the row itself.
    return renderScopingRowBase(item, idx, showUnits);
}

function renderScopingRowBase(item, idx, showUnits) {
    const client = getActiveClient();
    const res = OL.getResourceById(item.resourceId);
    const isAdmin = state.adminMode === true;

    if (!res) {
        return `
            <div class="grid-row" style="opacity: 0.6; background: rgba(255,0,0,0.05); padding: 8px 10px;">
                <div class="col-requested"></div>
                <div class="col-expand">
                    <div class="row-title text-danger" style="display:flex; align-items:center; gap:6px;">
                        <i data-lucide="alert-triangle" style="width:14px; height:14px; color:#ef4444;"></i>
                        Missing Resource
                    </div>
                    <div class="tiny muted">Item: ${item.id}</div>
                </div>
                <div class="col-status">N/A</div>
                <div class="col-price"><div class="price-net">$0</div></div>
                <div class="col-actions">
                    ${isAdmin ? `
                        <button class="card-delete-btn" style="opacity: 0.3; display:flex; align-items:center; justify-center;" onclick="OL.removeFromScopeByID('${item.id}')">
                            <i data-lucide="x" style="width:14px; height:14px;"></i>
                        </button>
                    ` : ''}
                </div>
            </div>
        `;
    }

    const typeIcon = OL.getRegistryIcon(res.type);

    const status = (item.status || "").toLowerCase();
    const party = (item.responsibleParty || "").toLowerCase();

    const isBillable = party === 'sphynx' || party === 'joint';
    const isCounted = status === 'do now' && isBillable;

    const gross = OL.calculateBaseFeeWithMultiplier(item, res);
    const net = isCounted ? OL.calculateRowFee(item, res) : gross; 
    const discountAmt = gross - net;

    const combinedData = { ...(res.data || {}), ...(item.data || {}) };
    const unitsHtml = showUnits ? OL.renderUnitBadges(combinedData, res) : "";
    const requestHoursHtml = (res.isRequestLine && (parseFloat(item.manualHours) || 0) > 0)
        ? `<div class="tiny muted">${parseFloat(item.manualHours) || 0}h estimated</div>`
        : "";
    // The resources this request covers, each with its own status (Pending / In Process / Built / In Review) and
    // its description underneath.
    const coveredHtml = requestResourceIds(item)
        .filter((id) => !String(id).startsWith('reqline-'))
        .map((id) => OL.getResourceById(id))
        .filter(Boolean)
        .map((r) => `<div style="margin-top:4px;">
            <span style="display:inline-flex; align-items:center; gap:5px;">
                <span class="tiny is-clickable" style="cursor:pointer;" onclick="OL.openResourceModal('${esc(String(r.id))}')">${OL.getLucideSVG(OL.getRegistryIcon(r.type), 11, 'var(--accent)')} ${esc(r.name || 'Untitled')}</span>${OL.renderResourceStatusPill ? OL.renderResourceStatusPill(r) : ''}
            </span>
            ${String(r.description || '').trim() ? `<div class="row-note">${OL.resourceDescriptionHtml(r.description)}</div>` : ''}
        </div>`).join('');

    const sheetForStatus = client?.projectData?.scopingSheets?.[0];
    const currentRoundNum = Math.max(parseInt(item.round, 10) || 1, 1);
    const upBlocked = currentRoundNum <= 1 || isRoundApproved(sheetForStatus, currentRoundNum - 1);
    const downBlocked = isRoundApproved(sheetForStatus, currentRoundNum + 1);
    const isActiveRow = isActiveItem(sheetForStatus, item, i => !!OL.getResourceById(i.resourceId));
    // staffWorkHtml (internal status pill, steps/asks counts, "Ask
    // client…") is Sphynx-only — folded into the staff-only summary row
    // below, alongside Build/estimated hours. clientTestHtml is kept
    // separate and shown to everyone: testBadgeHtml already shows real
    // test-run progress to a client once testing has started, only
    // gating its own "Ready for testing" starter button to admins — that
    // existing self-gating is left as-is, not hidden further.
    let staffWorkHtml = '';
    let clientTestHtml = '';
    // Ask client only needs the request to be Do Now — asking for something doesn't require the round to be
    // approved yet, so this no longer waits on isActiveRow the way the rest of this block does.
    const askButtonHtml = (isAdmin && status === 'do now') ? `<button class="btn tiny soft" onclick="OL.openAskModal('${item.id}')">Ask client…</button>` : '';
    if (isActiveRow) {
        const round = Math.max(parseInt(item.round, 10) || 1, 1);
        const phase = testingPhaseFor(client?.projectData, sheetForStatus.id, item, round);
        const w = deriveWorkStatus(item, client?.projectData?.clientTasks || [], { closedNames: closedStatusNames(), phase });
        const waiting = w.status !== 'pending_sphynx_action';
        const color = w.status === 'in_testing' ? '#38bdf8' : waiting ? '#f59e0b' : '#64c6a2';
        staffWorkHtml = `
            <span class="pill tiny" style="border:1px solid ${color}; color:${color};">${esc(WORK_STATUS_LABELS[w.status] || w.status)}</span>
            ${w.stepsTotal ? `<span class="muted">${w.stepsDone}/${w.stepsTotal} steps</span>` : ''}
            ${w.openAsks ? `<span class="muted">${w.openAsks} open ask${w.openAsks === 1 ? '' : 's'}</span>` : ''}
            ${askButtonHtml}
        `;
        clientTestHtml = typeof OL.testBadgeHtml === 'function' ? OL.testBadgeHtml(client, item, isAdmin) : '';
    } else if (askButtonHtml) {
        // Not the active round (not approved / not current) — still Do Now, so asking is still useful; just
        // without the steps/status pill, which needs an active round to mean anything.
        staffWorkHtml = askButtonHtml;
    }
    const typeSelectHtml = `
        <select class="tiny-select" style="width:auto; max-width:120px;" title="Request type"
                onchange="OL.updateLineItem('${item.id}', 'requestType', this.value)">
            ${getRequestTypes().map(t => `<option value="${esc(t.key)}" ${(item.requestType || 'build') === t.key ? "selected" : ""}>${esc(t.label)}</option>`).join('')}
        </select>`;
    const titleClick = res.isRequestLine
        ? `OL.openRequestLineModal('${item.id}')`
        : `OL.openResourceModal('${item.id}')`;

    const projectTeam = client?.projectData?.teamMembers || [];
    const mode = (item.teamMode || 'everyone').toLowerCase();

    let hoverText = '';
    let teamLabel = '';
    let btnIcon = `<i data-lucide="users" style="width:14px; height:14px;"></i>`;
    let btnClass = 'soft';
    const multiplierHtml = `<span class="multiplier-tag">${OL.getMultiplierDisplay(item)}</span>`;

    if (mode === 'global') {
        teamLabel = '<span class="tiny muted italic">Global Item</span>';
        hoverText = "Applies to the entire project scope";
        btnIcon = `<i data-lucide="globe" style="width:14px; height:14px;"></i>`;
        btnClass = 'accent';
    } else if (mode === 'individual') {
        const selectedIds = item.teamIds || []; 
        const selectedCount = selectedIds.length;
        btnIcon = `<i data-lucide="user" style="width:14px; height:14px;"></i>`;
        btnClass = 'primary';
        const names = selectedIds
            .map(id => projectTeam.find(tm => tm.id === id)?.name || "Unknown")
            .filter(n => n !== "Unknown");

        if (selectedCount > 0) {
            teamLabel = `<span class="tiny muted">Individuals (${selectedCount})</span>`;
            hoverText = names.join(", ");
        } else {
            teamLabel = '<span class="tiny danger">No members!</span>';
            hoverText = "Click to assign team members";
        }
    } else {
        const totalCount = projectTeam.length;
        teamLabel = `<span class="tiny muted">Everyone (${totalCount})</span>`;
        hoverText = projectTeam.map(tm => tm.name).join(", ");
    }

    const teamBtnAttr = isAdmin 
    ? `onclick="OL.openTeamAssignmentModal('${item.id}')" class="btn tiny ${btnClass}" style="display:inline-flex; align-items:center; justify-content:center; padding: 4px 6px;"` 
    : `class="btn tiny ${btnClass}" style="cursor: default; pointer-events: none; opacity: 0.9; display:inline-flex; align-items:center; justify-content:center; padding: 4px 6px;"`;

    const isTarget = state.scopingFilterActive && String(item.resourceId) === String(state.scopingTargetId);

    setTimeout(() => { if (window.lucide) window.lucide.createIcons(); }, 0);

    const isBacklogRow = String(item.status || '') === 'Backlog';
    const norm = (t) => String(t || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    const wordsForDup = String(item.clientWords || '').trim() || (requestedCache[item.id]?.text || '') || String(item.notes || '').trim();
    const descIsDup = !!res.description && norm(res.description) === norm(wordsForDup);   // same text as the "What you requested" column: show it once
    const deliverHtml = ((res.description && !descIsDup) || coveredHtml || unitsHtml)
        ? `${res.description && !descIsDup ? `<div class="row-note" style="margin-top:0;">${OL.resourceDescriptionHtml(res.description)}</div>` : ''}${coveredHtml}${unitsHtml}`
        : (descIsDup ? '' : '<div class="tiny muted">Scope to be confirmed.</div>');
    const wordsText = String(item.clientWords || '').trim() || (requestedCache[item.id]?.text || '') || String(item.notes || '').trim();
    const wordsSrc = String(item.clientWords || '').trim() ? 'Edited wording' : (requestedCache[item.id]?.source || '');

    return `
        <div class="grid-row ${isTarget ? 'surgical-focus-row' : ''}" style="border-bottom: 1px solid var(--line); padding: 8px 10px;">
        <div class="col-requested">
            <div class="row-title is-clickable" style="display:flex; align-items:center; gap:6px;" onclick="${titleClick}">
                <span style="display:inline-flex; flex-shrink:0;">${OL.getLucideSVG(OL.getRegistryIcon(res.type), 13, 'var(--accent)')}</span>
                ${esc(res.name || "Manual Item")}
            </div>
            <div class="req-words" data-req-words="${esc(String(item.id))}" ${wordsText ? '' : 'style="display:none;"'}>${esc(wordsText)}</div>
            <div class="req-src" data-req-src="${esc(String(item.id))}" ${wordsSrc ? '' : 'style="display:none;"'}>${esc(wordsSrc)}</div>
        </div>

        <div class="col-expand">
            ${deliverHtml}
        </div>

        <div class="col-status">
            ${isBacklogRow ? '' : `<div class="col-sub-label">When</div>
            <select class="tiny-select" onchange="OL.updateLineItem('${item.id}', 'status', this.value)">
            <option value="Do Now" ${item.status === "Do Now" ? "selected" : ""}>Do Now</option>
            <option value="Do Later" ${item.status === "Do Later" ? "selected" : ""}>Do Later</option>
            <option value="Don't Do" ${item.status === "Don't Do" ? "selected" : ""}>Don't Do</option>
            <option value="Done" ${item.status === "Done" ? "selected" : ""}>Done</option>
            </select>`}
            <div class="col-sub-label" style="margin-top:4px;">Who</div>
            <select class="tiny-select" onchange="OL.updateLineItem('${item.id}', 'responsibleParty', this.value)">
            <option value="Sphynx" ${item.responsibleParty === "Sphynx" ? "selected" : ""}>Sphynx</option>
            <option value="${esc(client.meta.name)}" ${item.responsibleParty === client.meta.name ? "selected" : ""}>${esc(client.meta.name)}</option>
            <option value="Joint" ${item.responsibleParty === "Joint" ? "selected" : ""}>Joint</option>
            </select>
        </div>

        <div class="col-price" title="${esc(hoverText)}">
            <div class="price-net">$${net.toLocaleString()}</div>
            <div class="price-sub">Gross $${gross.toLocaleString()}${discountAmt > 0 ? ` · <span class="is-clickable" style="cursor:pointer;" onclick="OL.openDiscountManager()">-$${discountAmt.toLocaleString()}</span>` : ''}</div>
            <div style="display:flex; align-items:center; justify-content:flex-end; gap:6px; margin-top:4px;">
                <div class="pills-row" ${isAdmin ? `onclick="OL.openTeamAssignmentModal('${item.id}')" style="cursor:pointer;"` : `style="cursor:default;"`}>${teamLabel}</div>
                <button ${teamBtnAttr}>${btnIcon}</button>
            </div>
            <div style="margin-top:2px;">${multiplierHtml}</div>
        </div>

        <div class="col-actions">
            ${isAdmin ? `
                <button class="card-delete-btn" style="opacity:${upBlocked ? '0.15' : '0.6'}; display:flex; align-items:center; justify-content:center;" title="${currentRoundNum <= 1 ? "Already in the first round" : upBlocked ? "Can't move into an already-approved round" : 'Move to the previous round'}" ${upBlocked ? 'disabled' : `onclick="OL.moveItemRound('${item.id}', -1)"`}>
                    <i data-lucide="chevron-up" style="width:12px; height:12px;"></i>
                </button>
                <button class="card-delete-btn" style="opacity:${downBlocked ? '0.15' : '0.6'}; display:flex; align-items:center; justify-content:center;" title="${downBlocked ? "Can't move into an already-approved round" : 'Move to the next round'}" ${downBlocked ? 'disabled' : `onclick="OL.moveItemRound('${item.id}', 1)"`}>
                    <i data-lucide="chevron-down" style="width:12px; height:12px;"></i>
                </button>
                <button class="card-delete-btn" style="opacity: 0.3; display:flex; align-items:center; justify-content:center;" onclick="OL.removeFromScopeByID('${item.id}')">
                    <i data-lucide="x" style="width:14px; height:14px;"></i>
                </button>
            ` : ''}
        </div>

        ${needStripHtml(client, item, isAdmin)}

        ${isAdmin ? `
            <div class="col-staff-row tiny" style="grid-column: 1 / -1; margin-top:6px; padding-top:6px; border-top:1px dashed var(--line); display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap;">
                ${typeSelectHtml}
                ${requestHoursHtml}
                ${askButtonHtml}
            </div>
        ` : ''}
    </div>
  `;
}

export function openTeamAssignmentModal(itemId) {
    const client = getActiveClient();
    const item = client.projectData.scopingSheets[0].lineItems.find(i => i.id === itemId);
    const team = client.projectData.teamMembers || [];

    if (!item.teamIds) item.teamIds = [];

    let html = `
        <div class="modal-head">
            <div class="modal-title-text">Assign Team to Item</div>
            <button class="btn small soft" onclick="OL.closeModal()">Done</button>
        </div>
        <div class="modal-body">
            <p class="tiny muted" style="margin-bottom:15px;">
                Selecting individual members will apply a multiplier based on the group size.
            </p>
            <div class="dp-manager-list">
                ${team.map(m => {
                    const isAssigned = item.teamIds.includes(m.id);
                    return `
                        <div class="dp-manager-row is-clickable" 
                             style="display:flex; justify-content:space-between; align-items:center; padding:10px; border-bottom:1px solid var(--line);"
                             onclick="OL.toggleTeamAssignment('${itemId}', '${m.id}')">
                            <div style="display:flex; align-items:center; gap:10px;">
                                <span>${isAssigned ? '✓' : '☐'}</span>
                                <span style="${isAssigned ? 'font-weight:bold; color:var(--accent);' : ''}">${esc(m.name)}</span>
                            </div>
                            <span class="tiny muted uppercase">${esc(m.roles?.[0] || 'Member')}</span>
                        </div>
                    `;
                }).join('')}
                ${team.length === 0 ? '<div class="empty-hint">No project team members found. Add them in the Team tab first.</div>' : ''}
            </div>
            
            <div style="margin-top:20px; padding-top:15px; border-top:1px solid var(--line); display:flex; gap:10px;">
                <button class="btn tiny soft flex-1" onclick="OL.setTeamMode('${itemId}', 'everyone')">Apply to Everyone</button>
                <button class="btn tiny soft flex-1" onclick="OL.setTeamMode('${itemId}', 'global')">Mark as Global (1x)</button>
            </div>
        </div>
    `;
    openModal(html);
};

export function setTeamMode(itemId, mode) {
    const client = getActiveClient();
    const item = client.projectData.scopingSheets[0].lineItems.find(i => i.id === itemId);
    if (item) {
        item.teamMode = mode;
        if (mode === 'everyone') item.teamIds = []; 
        OL.persist();
        OL.closeModal();
        renderScopingSheet();
    }
};

const isBacklogLike = (item) => String(item?.status || '') === 'Backlog';
export function updateLineItem(itemId, field, value) {
    const client = getActiveClient();
    const sheet = client.projectData.scopingSheets[0];
    
    let item = sheet.lineItems.find(i => String(i.id) === String(itemId));

    if (!item) {
        console.warn("⚠️ li-ID not found, searching via Resource ID:", itemId);
        item = sheet.lineItems.find(i => String(i.resourceId) === String(itemId));
    }

    if (item) {
        const previousValue = item[field];

        if (field === 'round') {
            // 0 sends it to the Backlog, 1 or more takes it out (see core/requests.js applyDecisionAndRound)
            applyDecisionAndRound(item, isBacklogLike(item) ? (item.backlogDecision || 'Do Now') : item.status, String(value ?? '').trim() === '' ? '1' : value);
        } else {
            item[field] = value;
        }

        if ((field === 'status' || field === 'responsibleParty') && typeof OL.runAutomationRules === 'function') {
            const resource = typeof OL.getResourceById === 'function' ? OL.getResourceById(item.resourceId) : null;
            OL.runAutomationRules('scoping_status_change', {
                clientId: client.id, client,
                field,
                newValue: value,
                previousValue,
                status: item.status,
                party: item.responsibleParty,
                resourceName: resource?.name || ''
            });
        }

        OL.persist(); 
        window.renderScopingSheet();
        // A request marked Done opens the close-out window (resources, then anything still unfiled).
        if (field === 'status' && value === 'Done' && previousValue !== 'Done' && typeof OL.openCloseOut === 'function') OL.openCloseOut(client.id, item.id);
    }
};

export function toggleScopingUnits() {
  if (!state.ui) state.ui = {};
  state.ui.showScopingUnits = !state.ui.showScopingUnits;

  OL.persist();
  renderScopingSheet();
};

export function renderUnitBadges(dataObject, res) {
    if (!state.ui?.showScopingUnits) return "";
    if (!dataObject || Object.keys(dataObject).length === 0) return "";

    const vars = state.master.rates.variables || {};
    const normalize = (s) => String(s || "").toLowerCase().replace(/\s+/g, "").trim();
    const resTypeKey = normalize(res?.type);

    const badges = Object.entries(dataObject)
        .filter(([varId, count]) => {
            const v = vars[varId];
            return v && count > 0 && normalize(v.applyTo) === resTypeKey;
        })
        .map(([varId, count]) => {
            const v = vars[varId];
            return `<span class="unit-tag">${count} ${esc(v.label)}</span>`;
        })
        .join("");

    return badges ? `<div class="unit-badge-container">${badges}</div>` : "";
};

export function addResourceToScope() {
    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Add Resource to Scope</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        </div>
        <div class="modal-body">
            <div class="search-map-container">
                <input type="text" class="modal-input" 
                       placeholder="Click to view library or search..." 
                       onfocus="OL.filterResourceForScope('')" 
                       oninput="OL.filterResourceForScope(this.value)" 
                       autofocus>
                <div id="scope-search-results" class="search-results-overlay" style="margin-top:15px;"></div>
            </div>
        </div>
    `;
    openModal(html);
};

export async function removeFromScope(indexStr) {
    if (!confirm("Remove this item from project scope?")) return;
    
    const client = getActiveClient();
    if (!client || !client.projectData.scopingSheets) return;

    const index = parseInt(indexStr, 10);
    const sheet = client.projectData.scopingSheets[0];

    await OL.updateAndSync(() => {
        if (index > -1 && index < sheet.lineItems.length) {
            sheet.lineItems.splice(index, 1);
        }
    });

    renderScopingSheet();
};

export async function removeFromScopeByID(lineItemId) {
    if (!confirm("Remove this specific item from project scope?")) return;
    
    const client = getActiveClient();
    if (!client || !client.projectData.scopingSheets) return;

    const sheet = client.projectData.scopingSheets[0];
    const actualIndex = sheet.lineItems.findIndex(i => String(i.id) === String(lineItemId));

    if (actualIndex > -1) {
        await OL.updateAndSync(() => {
            sheet.lineItems.splice(actualIndex, 1);
        });

        renderScopingSheet();
    }
};

export function filterResourceForScope(query) {
    const listEl = document.getElementById("scope-search-results");
    if (!listEl) return;

    const q = (query || "").toLowerCase().trim();
    const client = getActiveClient();
    
    const existingIds = (client?.projectData?.scopingSheets?.[0]?.lineItems || []).map(i => i.resourceId);

    const masterSource = (state.master.resources || []).map(r => ({ ...r, origin: 'Master' }));
    const localSource = (client?.projectData?.localResources || []).map(r => ({ ...r, origin: 'Local' }));
    
    const localMasterRefs = localSource.map(r => r.masterRefId);
    const filteredMaster = masterSource.filter(m => !localMasterRefs.includes(m.id));

    const combined = [...localSource, ...filteredMaster];

    const matches = combined.filter((res) => {
        if (state.scopingFilterActive && state.scopingTargetId) {
            return String(res.id) === String(state.scopingTargetId);
        }

        const nameMatch = res.name.toLowerCase().includes(q);
        const alreadyInScope = existingIds.includes(res.id);
        return nameMatch && !alreadyInScope;
    });

    const masterMatches = matches.filter(m => m.origin === 'Master').sort((a,b) => a.name.localeCompare(b.name));
    const localMatches = matches.filter(m => m.origin === 'Local').sort((a,b) => a.name.localeCompare(b.name));

    let html = "";

    if (localMatches.length > 0) {
        html += `<div class="search-group-header">Available in Project</div>`;
        html += localMatches.map(res => renderResourceSearchResult(res, 'local')).join('');
    }

    if (masterMatches.length > 0) {
        html += `<div class="search-group-header" style="margin-top:10px;">Master Vault Standards</div>`;
        html += masterMatches.map(res => renderResourceSearchResult(res, 'vault')).join('');
    }

    if (matches.length === 0) {
        html = `<div class="search-result-item muted">No unlinked resources match "${esc(query)}"</div>`;
    }

    listEl.innerHTML = html;
};

export function renderResourceSearchResult(res, tagClass) {
    return `
        <div class="search-result-item" onmousedown="OL.executeScopeAdd('${res.id}')">
            <div style="display:flex; justify-content:space-between; align-items:center; width: 100%;">
                <div style="display:flex; align-items:center; gap:8px;">
                    <span><i data-lucide="wrench" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></span>
                    <div>
                        <div style="font-size: 13px; font-weight: 500;">${esc(res.name)}</div>
                        <div class="tiny muted">${esc(res.type || "General")}</div>
                    </div>
                </div>
                <span class="pill tiny ${tagClass}">${tagClass.toUpperCase()}</span>
            </div>
        </div>
    `;
}

export async function executeScopeAdd(resId) {
    const client = getActiveClient();
    if (!client) return;

    let finalResourceId = resId;

    if (resId.startsWith('res-vlt-')) {
        const template = state.master.resources.find(r => r.id === resId);
        if (template) {
            const existingLocal = (client.projectData.localResources || [])
                .find(r => r.masterRefId === resId);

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

    if (!client.projectData.scopingSheets) client.projectData.scopingSheets = [{id: 'initial', lineItems: []}];
    client.projectData.scopingSheets[0].lineItems.push(newItem);

    await OL.persist();
    
    OL.closeModal();
    renderScopingSheet(); 
};

export function cycleTeamMode(itemId) {
    const client = getActiveClient();
    const item = client.projectData.scopingSheets[0].lineItems.find(i => i.id === itemId);
    if (!item) return;

    const modes = ['everyone', 'individual', 'global'];
    let currentIdx = modes.indexOf(item.teamMode || 'everyone');
    item.teamMode = modes[(currentIdx + 1) % modes.length];

    OL.persist();
    renderScopingSheet();
};

export function getMultiplierDisplay(item) {
  const client = getActiveClient();
  const rate = parseFloat(state.master.rates.teamMultiplier) || 1.1;
  
  const mode = (item.teamMode || "everyone").toLowerCase();

  if (mode === "global") {
    return `<span class="text-dim">1.00x</span>`;
  }

  let count = 0;
  if (mode === "individual" || (item.teamIds && item.teamIds.length > 0)) {
    count = (item.teamIds || []).length;
  } else {
    count = (client?.projectData?.teamMembers || []).length || 1;
  }
  
  const incrementalRate = rate - 1;
  const additionalMembers = Math.max(0, count - 1);
  const displayMult = 1 + additionalMembers * incrementalRate;
  const isIncremented = additionalMembers > 0;
  const color = isIncremented ? "var(--accent)" : "var(--text-dim)";

  return `
    <span style="color: ${color}; font-weight: ${isIncremented ? "600" : "400"};">
        ${displayMult.toFixed(2)}x
    </span>
  `;
};

export function calculateRowFee(item, resource) {
    const gross = OL.calculateBaseFeeWithMultiplier(item, resource);
    return OL.applyDiscount(gross, item.discountValue, item.discountType);
};

export function renderGrandTotals(lineItems, baseRate) {
    const area = document.getElementById("grand-totals-area");
    const client = getActiveClient();
    const sheet = client?.projectData?.scopingSheets?.[0];
    const isAdmin = state.adminMode === true;

    if (!area || !client || !sheet) return;

    let totalGross = 0;
    let netAfterLineItems = 0;

    lineItems.forEach(item => {
        const res = OL.getResourceById(item.resourceId);
        if (!res) return;

        const itemGross = OL.calculateBaseFeeWithMultiplier(item, res);
        totalGross += itemGross

        const status = (item.status || "").toLowerCase();
        const party = (item.responsibleParty || "").toLowerCase();
        
        const isDoNow = status === 'do now';
        const isBillable = party === 'sphynx' || party === 'joint';

        if (isDoNow && isBillable) {
            netAfterLineItems += OL.calculateRowFee(item, res);
        }
    });

   let netAfterRounds = netAfterLineItems;
    if (sheet.roundDiscounts) {
        Object.keys(sheet.roundDiscounts).forEach(rNum => {
            const rDisc = sheet.roundDiscounts[rNum];
            const roundItems = lineItems.filter(i => 
                String(i.round) === String(rNum) && 
                (i.status || "").toLowerCase() === 'do now'
            );
            
            const roundSubtotal = roundItems.reduce((s, i) => {
                const r = OL.getResourceById(i.resourceId);
                return s + (r ? OL.calculateRowFee(i, r) : 0);
            }, 0);
            
            const rDeduct = rDisc.type === '%' 
                ? Math.round(roundSubtotal * (parseFloat(rDisc.value) / 100)) 
                : parseFloat(rDisc.value) || 0;
            netAfterRounds -= rDeduct;
        });
    }

    const gVal = client.projectData.totalDiscountValue || 0;
    const gType = client.projectData.totalDiscountType || '$';
    const globalAdjustment = gType === '%' ? Math.round(netAfterRounds * (gVal / 100)) : Math.min(netAfterRounds, gVal);
    const finalApproved = netAfterRounds - globalAdjustment;

    const totalAdjustments = totalGross - finalApproved;

    area.innerHTML = `
    <div class="grand-totals-bar">
      <div class="grand-actions">
        <button class="btn tiny soft" onclick="OL.printScopingSheet()">PDF</button>
        ${isAdmin ? `<button class="btn tiny accent" onclick="OL.openDiscountManager()">Adjustments</button>` : ''}
      </div>

      <div class="total-item-gross">
        <div class="tiny muted uppercase bold">Gross Value</div>
        <div style="font-size: 14px; font-weight: 600;">$${totalGross.toLocaleString()}</div>
      </div>

      <div class="total-item-disc">
        <div class="tiny accent uppercase bold">Adjustments</div>
        <div class="accent" style="font-size: 14px; font-weight: 600;">-$${totalAdjustments.toLocaleString()}</div>
      </div>

      <div class="total-item-net">
        <div class="tiny muted uppercase bold" style="color: var(--accent);">Final Approved</div>
        <div style="font-size: 22px; font-weight: 900; line-height: 1;">$${finalApproved.toLocaleString()}</div>
      </div>
    </div>`;
};

export function renderDiscountInput(level, id, value, type) {
  return `
    <div class="discount-control" data-discount="${level}:${id}">
      <input type="number" class="tiny-input"
        value="${Number(value) || 0}"
        oninput="OL.updateDiscount('${level}', '${id}', 'value', this.value)">
      <div class="toggle-group">
        <button class="toggle-btn ${type === "$" ? "active" : ""}"
          onclick="OL.updateDiscount('${level}', '${id}', 'type', '$')">$</button>
        <button class="toggle-btn ${type === "%" ? "active" : ""}"
          onclick="OL.updateDiscount('${level}', '${id}', 'type', '%')">%</button>
      </div>
    </div>
  `;
};

export function openDiscountManager() {
  const client = getActiveClient();
  const sheet = client?.projectData?.scopingSheets?.[0];
  if (!client || !sheet) return;

  const allRes = [
    ...(state.master.resources || []),
    ...(client.projectData.localResources || []),
  ];

  const rounds = {};
  sheet.lineItems.forEach((item) => {
    if (
      item.status === "Do Now" &&
      (item.responsibleParty === "Sphynx" || item.responsibleParty === "Joint")
    ) {
      const r = item.round || 1;
      if (!rounds[r]) rounds[r] = [];
      rounds[r].push(item);
    }
  });

  let html = `
    <div class="modal-head">
      <div class="modal-title-text">Financial Adjustments</div>
      <button class="btn tiny soft"
        onclick="if(confirm('Clear all discounts?')) OL.clearAllDiscounts()">
        Reset
      </button>
    </div>

    <div class="modal-body" style="max-height:75vh; overflow:auto;">
  `;

  Object.keys(rounds)
    .sort((a, b) => a - b)
    .forEach((rNum) => {
      const items = rounds[rNum];
      let roundGross = 0;
      let itemDeductions = 0;

      html += `
      <div class="card-section" style="margin-bottom:25px;">
        <label class="modal-section-label">ROUND ${rNum}</label>
    `;

      items.forEach((item) => {
        const res = allRes.find((r) => r.id === item.resourceId);
        const gross = OL.calculateBaseFeeWithMultiplier(item, res);
        const net = OL.calculateRowFee(item, res);
        const deduct = gross - net;

        roundGross += gross;
        itemDeductions += deduct;

        html += `
        <div class="discount-row">
          <div class="tiny">${esc(res?.name || "Manual Item")}</div>
          <div class="tiny muted">$${gross.toLocaleString()}</div>
          ${renderDiscountInput(
            "item",
            item.id,
            item.discountValue || 0,
            item.discountType || "$",
          )}
        </div>
      `;
      });

      const rDisc = sheet.roundDiscounts?.[rNum] || { value: 0, type: "$" };
      const netAfterItems = roundGross - itemDeductions;

      html += `
        <div class="divider"></div>

        <div class="discount-row">
          <span class="tiny muted">Item Discounts</span>
          <span class="tiny accent">-$${itemDeductions.toLocaleString()}</span>
        </div>

        <div class="discount-row">
          <span class="tiny muted">Round Discount</span>
          ${renderDiscountInput("round", rNum, rDisc.value, rDisc.type)}
        </div>
      </div>
    `;
    });

  const gVal = client.projectData.totalDiscountValue || 0;
  const gType = client.projectData.totalDiscountType || "$";

  html += `
      <div class="card-section">
        <label class="modal-section-label">GLOBAL DISCOUNT</label>
        ${renderDiscountInput("total", "global", gVal, gType)}
      </div>
    </div>

    <div class="modal-foot">
      <button class="btn primary full"
        onclick="OL.closeModal(); renderScopingSheet();">
        Apply Adjustments
      </button>
    </div>
  `;

  openModal(html);
};

export function updateDiscount(level, id, field, value) {
  const client = getActiveClient();
  const sheet = client?.projectData?.scopingSheets?.[0];
  if (!client || !sheet) return;

  if (level === "item") {
    const item = sheet.lineItems.find((i) => i.id === id);
    if (!item) return;
    if (field === "value") item.discountValue = parseFloat(value) || 0;
    if (field === "type") item.discountType = value;
  }

  if (level === "round") {
    if (!sheet.roundDiscounts) sheet.roundDiscounts = {};
    const rKey = String(id);
    if (!sheet.roundDiscounts[rKey]) {
        sheet.roundDiscounts[rKey] = { value: 0, type: "$" };
    }
    if (field === "value")
      sheet.roundDiscounts[id].value = parseFloat(value) || 0;
    if (field === "type") sheet.roundDiscounts[id].type = value;
  }

  if (level === "total") {
    if (field === "value")
      client.projectData.totalDiscountValue = parseFloat(value) || 0;
    if (field === "type") client.projectData.totalDiscountType = value;
  }

  OL.persist();

  // The modal is not re-rendered, so redraw the $/% control that changed or the toggle looks stuck until reload.
  if (field === "type") {
    let curVal = 0;
    if (level === "item") curVal = sheet.lineItems.find((i) => i.id === id)?.discountValue || 0;
    if (level === "round") curVal = sheet.roundDiscounts?.[String(id)]?.value || 0;
    if (level === "total") curVal = client.projectData.totalDiscountValue || 0;
    const ctl = Array.from(document.querySelectorAll("[data-discount]"))
      .find((el) => el.dataset.discount === `${level}:${id}`);
    if (ctl) ctl.outerHTML = renderDiscountInput(level, id, curVal, value);
  }

  OL.refreshDiscountManagerUI();
  renderScopingSheet();
};

export function refreshDiscountManagerUI() {
  const client = getActiveClient();
  const sheet = client?.projectData?.scopingSheets?.[0];
  if (!client || !sheet) return;

  const allRes = [
    ...(state.master.resources || []),
    ...(client.projectData.localResources || []),
  ];

  let gross = 0;
  let deductions = 0;

  sheet.lineItems.forEach((item) => {
    if (
      item.status !== "Do Now" ||
      (item.responsibleParty !== "Sphynx" && item.responsibleParty !== "Joint")
    )
      return;

    const res = allRes.find((r) => r.id === item.resourceId);
    const g = OL.calculateBaseFeeWithMultiplier(item, res);
    const n = OL.calculateRowFee(item, res);

    gross += g;
    deductions += g - n;
  });

  const netPreGlobal = gross - deductions;
  const gVal = client.projectData.totalDiscountValue || 0;
  const gType = client.projectData.totalDiscountType || "$";
  const gDeduct =
    gType === "%"
      ? Math.round(netPreGlobal * (gVal / 100))
      : Math.min(netPreGlobal, gVal);

  const final = gross - deductions - gDeduct;

  const elGross = document.getElementById("summary-gross-total");
  const elDeduct = document.getElementById("summary-total-deductions");
  const elFinal = document.getElementById("summary-final-total");

  if (elGross) elGross.textContent = `$${gross.toLocaleString()}`;
  if (elDeduct)
    elDeduct.textContent = `-$${(deductions + gDeduct).toLocaleString()}`;
  if (elFinal) elFinal.textContent = `$${final.toLocaleString()}`;
};

export function applyDiscount(amount, value, type) {
  const v = parseFloat(value) || 0;
  if (v <= 0) return amount;

  if (type === "%") {
    return Math.round(amount * (1 - v / 100));
  }

  return Math.max(0, Math.round(amount - v));
};

export function clearAllDiscounts() {
  const client = getActiveClient();
  const sheet = client?.projectData?.scopingSheets?.[0];
  if (!client || !sheet) return;

  client.projectData.totalDiscountValue = 0;
  client.projectData.totalDiscountType = "$";
  sheet.roundDiscounts = {};

  sheet.lineItems.forEach((item) => {
    delete item.discountValue;
    delete item.discountType;
  });

  OL.persist();
  renderScopingSheet();
};

// 13. PRICING FOLDER MODAL
export function openTypeDetailModal(typeKey) {
  const registry = state.master.resourceTypes || [];
  const typeData = registry.find(
    (r) => r.type === typeKey || r.typeKey === typeKey,
  );
  const variables = state.master.rates.variables || {};
  const relevantVars = Object.entries(variables).filter(
    ([_, v]) => v.applyTo === typeKey,
  );

  const html = `
        <div class="modal-head">
            <div class="modal-title-text">Pricing Folder: ${esc(typeData?.type || typeKey)}</div>
        </div>
        <div class="modal-body">
            <label class="modal-section-label">Active Rates</label>
            <div class="dp-manager-list" style="margin-bottom: 25px;">
                ${relevantVars.map(([key, v]) => `
                    <div class="dp-manager-row" style="display:flex; align-items:center; gap:12px; padding: 10px 10px; border-bottom: 1px solid var(--line);">
                        <div style="flex:1">
                            <div contenteditable="true" 
                                class="bold" 
                                style="cursor: text; outline:none;"
                                onblur="OL.updateVarRate('${key}', 'label', this.innerText)">
                                ${esc(v.label)}
                            </div>
                            <div class="tiny muted" style="font-family: monospace; opacity: 0.5;">ID: ${key}</div>
                        </div>
                        
                        <div style="display:flex; align-items:center; gap:8px;">
                            <div style="display:flex; align-items:center; background: rgba(255,255,255,0.05); padding: 2px 8px; border-radius: 4px; border: 1px solid var(--line);">
                                <span class="tiny muted" style="margin-right:4px;">$</span>
                                <input type="number" class="modal-input tiny" value="${v.value}" 
                                      style="width:60px; border:none; background:transparent; color: white; text-align:right;"
                                      onblur="OL.updateVarRate('${key}', 'value', this.value)">
                            </div>
                            
                            <button class="card-delete-btn" 
                                    style="position:static; opacity: 0.3;" 
                                    onmouseover="this.style.opacity=1" 
                                    onmouseout="this.style.opacity=0.3"
                                    onclick="OL.removeScopingVariable('${key}', '${typeKey}')">
                                ×
                            </button>
                        </div>
                    </div>
                `).join("")}
                ${relevantVars.length === 0 ? '<div class="empty-hint">No variables yet.</div>' : ""}
            </div>

            <label class="modal-section-label">Create New Variable</label>
            <div class="search-map-container">
                <input type="text" class="modal-input" placeholder="Enter label (e.g. Per Segment)..." 
                       onkeydown="if(event.key==='Enter'){ OL.createNewVarForType(this.value, '${typeKey}'); this.value=''; }">
                <div class="tiny muted" style="margin-top:5px;">Press Enter to save.</div>
            </div>
        </div>
    `;
  openModal(html);
};

export function createNewVarForType(label, typeKey) {
    const safeTypeKey = (typeKey || "general").toLowerCase().trim();
    const varKey = label.toLowerCase().replace(/[^a-z0-9]+/g, "") + "_" + Date.now().toString().slice(-4);
    
    if (!state.master.rates.variables) state.master.rates.variables = {};

    state.master.rates.variables[varKey] = {
        label,
        value: 0,
        applyTo: typeKey,
        archetype: "Base",
    };

    OL.persist();
    OL.openTypeDetailModal(typeKey); 
    renderVaultRatesPage(); 
};

export async function updateVarRate(key, field, val) {
    if (!state.master.rates.variables[key]) return;
 
    state.master.rates.variables[key][field] = field === 'value' ? parseFloat(val) || 0 : val.trim();
 
    const { error } = await window.db
        .from('workspace_masters')
        .update({ rates: state.master.rates })
        .eq('id', 'main_state');
 
    if (error) {
        console.error('❌ Rate save failed:', error.message);
        return;
    }
};

export function removeScopingVariable(varKey, typeKey) {
    if (!confirm("Are you sure you want to delete this pricing variable? This will remove it from all resources using this type.")) return;

    if (state.master.rates.variables && state.master.rates.variables[varKey]) {
        delete state.master.rates.variables[varKey];
        OL.persist();

        if (window.location.hash.includes('vault/rates')) {
            renderVaultRatesPage();
        }

        OL.openTypeDetailModal(typeKey);
    }
};

//======================= SCOPING-TASKS OVERLAP ========================//

export function renderDependencyRow(dep, parentId) {
    const client = getActiveClient();
    const isTask = dep.type === 'task';
    
    let obj = isTask 
        ? (client?.projectData?.clientTasks || []).find(t => t.id === dep.id)
        : OL.getResourceById(dep.id);

    const icon = isTask ? OL.getLucideSVG('clipboard-list', 14, 'currentColor') : OL.getLucideSVG(OL.getRegistryIcon(obj?.type), 14, 'currentColor');
    
    const clickAction = isTask
        ? `OL.openTaskInContext('${client?.id}', '${dep.id}')`
        : `OL.openResourceModal('${dep.id}')`;

    return `
        <div class="dp-manager-row" style="display:flex; justify-content:space-between; align-items:center; padding: 6px 0; border-bottom: 1px solid rgba(255,255,255,0.03);">
            <div style="display:flex; align-items:center; gap:8px; cursor:pointer; flex:1;" onclick="${clickAction}">
                <span style="font-size:12px;">${icon}</span>
                <div style="display:flex; flex-direction:column;">
                    <span style="font-size:11px; font-weight:bold; color: ${isTask ? 'var(--text-main)' : 'var(--accent)'}">${esc(obj?.name || "Deleted Item")}</span>
                    <span style="font-size:8px; opacity:0.5; text-transform:uppercase;">${isTask ? (obj?.status || 'Pending') : (obj?.type || 'Resource')}</span>
                </div>
            </div>
            ${isTask ? '' : `<button class="btn tiny soft" style="margin-right:8px; display:flex; align-items:center; gap:6px;" title="Swap this for another resource" onclick="OL.openReplaceCollateral('${dep.id}', '${parentId}')"><i data-lucide="replace" style="width:12px;height:12px;"></i> Replace</button>`}
            <button class="card-delete-btn" style="position:static; opacity:0.4;" onclick="OL.removeDependencyById('${parentId}', '${dep.id}')">×</button>
        </div>
    `;
}

export function getDependencyStatus(item, allItems) {
    if (!item.dependencies || item.dependencies.length === 0) return 'ready';
    
    const blockedBy = [];
    item.dependencies.forEach(depId => {
        const depItem = allItems.find(i => i.id === depId);
        if (depItem && depItem.status !== 'Done') {
            const res = OL.getResourceById(depItem.resourceId);
            blockedBy.push(res?.name || "Required Task");
        }
    });

    return blockedBy.length > 0 ? { status: 'blocked', list: blockedBy } : { status: 'ready' };
};

export function openDependencyManager(lineItemId) {
    const client = getActiveClient();
    const sheet = client.projectData.scopingSheets[0];
    const targetItem = sheet.lineItems.find(i => i.id === lineItemId);
    const targetRes = OL.getResourceById(targetItem.resourceId);

    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Manage Dependencies for: ${esc(targetRes?.name)}</div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body">
            <label class="modal-section-label">Active Dependencies</label>
            <div class="dp-manager-list" style="margin-bottom: 20px;">
                ${(targetItem.dependencies || []).map(depId => {
                    const depItem = sheet.lineItems.find(i => i.id === depId);
                    const depRes = OL.getResourceById(depItem?.resourceId);
                    return `
                        <div class="dp-manager-row" style="display:flex; justify-content:space-between; align-items:center;">
                            <span>${esc(depRes?.name || "Unknown Item")}</span>
                            <button class="btn-icon-tiny" onclick="OL.toggleDependency('${lineItemId}', '${depId}')">×</button>
                        </div>
                    `;
                }).join('') || '<div class="tiny muted">No dependencies set.</div>'}
            </div>

            <label class="modal-section-label">Add Dependency (Search project items)</label>
            <div class="search-map-container">
                <input type="text" class="modal-input" placeholder="Search other scoped items..."
                       oninput="OL.filterDependencySearch('${lineItemId}', this.value)">
                <div id="dep-search-results" class="search-results-overlay"></div>
            </div>
        </div>
    `;
    openModal(html);
};

export function filterDependencySearch(currentResId, mode, query) {
    const targetElId = mode === 'task' ? "task-dep-results" : "res-dep-results";
    const listEl = document.getElementById(targetElId);
    if (!listEl) return;

    const q = (query || "").toLowerCase().trim();
    const client = getActiveClient();
    const currentRes = OL.getResourceById(currentResId);
    const existingIds = (currentRes.dependencies || []).map(d => d.id);

    let matches = [];
    let html = "";

    if (mode === 'task') {
        matches = (client?.projectData?.clientTasks || []).filter(t => 
            !existingIds.includes(t.id) && t.name.toLowerCase().includes(q)
        );
        html = matches.map(t => `
            <div class="search-result-item" onmousedown="OL.addDependency('${currentResId}', '${t.id}', 'task')">
                <span>${esc(t.name)}</span>
            </div>
        `).join('');

        if (q.length > 0 && !matches.some(m => m.name.toLowerCase() === q)) {
            html += `<div class="search-result-item create-action" onmousedown="OL.createAndLinkTaskDependency('${currentResId}', '${esc(query)}')">
                <span class="pill tiny accent">+ CREATE TASK</span> "${esc(query)}"
            </div>`;
        }
    } else {
        const data = OL.getCurrentProjectData();
        matches = (data.resources || []).filter(r => 
            r && !r.isArchived && !r.archived && !r.isDeleted && String(r.id) !== String(currentResId) && !existingIds.includes(r.id) && String(r.name || '').toLowerCase().includes(q)
        );
        html = matches.map(r => `
            <div class="search-result-item" onmousedown="OL.addDependency('${currentResId}', '${r.id}', 'resource')">
                <span style="display:flex; align-items:center; gap:6px;">
                    ${OL.getLucideSVG(OL.getRegistryIcon(r.type), 13, 'var(--accent)')}
                    ${esc(r.name)}
                </span>
            </div>
        `).join('');
    }

    listEl.innerHTML = html || '<div class="search-result-item muted">No matches found.</div>';
    listEl.style.display = 'block';
};

export async function createAndLinkTaskDependency(resId, taskName) {
    const client = getActiveClient();
    if (!client) return;

    const taskId = 'tk-' + Date.now();
    const newTask = {
        id: taskId,
        name: taskName,
        status: "Pending",
        description: "",
        appIds: [],
        howToIds: [],
        assigneeIds: [],
        createdDate: new Date().toISOString()
    };

    await OL.updateAndSync(() => {
        if (!client.projectData.clientTasks) client.projectData.clientTasks = [];
        client.projectData.clientTasks.push(newTask);

        const res = OL.getResourceById(resId);
        if (res) {
            if (!res.dependencies) res.dependencies = [];
            res.dependencies.push({
                id: taskId,
                type: 'task',
                addedDate: new Date().toISOString()
            });
        }
    });

    OL.openTaskInContext(client.id, taskId);
    
    if (typeof renderClientTaskManager === 'function') renderClientTaskManager();
};

export async function addDependency(resId, depId, type) {
    const res = OL.getResourceById(resId);
    if (!res) return;

    if (!res.dependencies) res.dependencies = [];
    
    const depTarget = OL.getResourceById(depId);
    if (depTarget?.dependencies?.some(d => d.id === resId)) {
        alert("Circular Dependency detected! This item already depends on the current one.");
        return;
    }

    res.dependencies.push({
        id: depId,
        type: type,
        addedDate: new Date().toISOString()
    });

    await OL.persist();
    OL.openResourceModal(resId);
};

export async function removeDependencyById(resId, depId) {
    const res = OL.getResourceById(resId);
    if (res && res.dependencies) {
        res.dependencies = res.dependencies.filter(d => d.id !== depId);
        await OL.persist();
        OL.openResourceModal(resId);
    }
};

export function getScopingLineItemById(itemId) {
    const client = getActiveClient();
    const sheet = client?.projectData?.scopingSheets?.[0];
    return sheet?.lineItems?.find(i => String(i.id) === String(itemId)) || null;
}

export function openRequestDetailDrawer(client, req) {
  if (!client || !req) return;
  
  const attachedFiles = req.driveFiles || [];

  const html = `
    <div class="modal-head" style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid var(--line); padding-bottom:12px;">
      <div class="modal-title-text" style="font-weight:700; font-size:16px;">Request Details: ${esc(req.actionName || 'Scoping Item')}</div>
      <button class="btn tiny soft" onclick="OL.closeModal()">✕</button>
    </div>

    <div class="modal-body" style="padding-top:16px; max-width:820px; width:100%;">
      
      <!-- DESCRIPTION / SCOPING NOTES -->
      <div style="margin-bottom: 20px; background: rgba(255,255,255,0.02); padding: 14px; border-radius: 6px; border:1px solid var(--line);">
        <label class="bold tiny uppercase muted" style="display:block; margin-bottom:6px;">Scoping Details & Instructions:</label>
        <textarea class="modal-input tiny" style="width: 100%; box-sizing:border-box; font-size:13px; line-height:1.5; resize:vertical;" rows="3"
                  placeholder="Add details for client request..."
                  onblur="OL.updateRequestDescription('${client.id}', '${req.id}', this.value)">${esc(req.description || '')}</textarea>
      </div>

      <!-- DRIVE ATTACHMENTS -->
      <div style="margin-bottom: 20px; background: rgba(255,255,255,0.02); padding: 14px; border-radius: 6px; border:1px solid var(--line);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <label class="bold tiny uppercase muted" style="margin:0;">Attached Drive Files (${attachedFiles.length}):</label>
          <label class="btn tiny soft" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px; font-size:10px;">
            <i data-lucide="upload-cloud" style="width:11px;height:11px;color:var(--accent);"></i> Upload File to Drive
            <input type="file" style="display:none;" onchange="
              const file = this.files[0];
              if (file) {
                OL.uploadFileToDrive('${client.id}', file, 'Task Attachments').then(res => {
                  if (res?.webViewLink) {
                    OL.updateAndSync(() => {
                      const sheet = state.clients['${client.id}']?.projectData?.scopingSheets?.[0];
                      const item = sheet?.lineItems?.find(i => i.id === '${req.id}');
                      if (item) {
                        if (!item.driveFiles) item.driveFiles = [];
                        item.driveFiles.push({ name: file.name, url: res.webViewLink });
                      }
                    }, '${client.id}');
                    OL.openRequestDetailDrawer(state.clients['${client.id}'], OL.getScopingLineItemById('${req.id}'));
                  }
                });
              }
            ">
          </label>
        </div>

        ${attachedFiles.length ? `
          <div style="display:flex; flex-direction:column; gap:6px;">
            ${attachedFiles.map(fileObj => `
              <div style="display:flex; justify-content:space-between; align-items:center; background:rgba(0,0,0,0.15); padding:6px 10px; border-radius:4px;">
                <span class="tiny bold" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(fileObj.name)}</span>
                <a href="${esc(fileObj.url)}" target="_blank" rel="noopener noreferrer" class="btn tiny primary" style="display:inline-flex; align-items:center; gap:4px; text-decoration:none; font-weight:bold;">
                  <i data-lucide="external-link" style="width:11px;height:11px;"></i> Open in Drive
                </a>
              </div>
            `).join('')}
          </div>
        ` : `<div class="tiny muted">No files attached to this request yet.</div>`}
      </div>

      ${OL.renderDependencySection ? OL.renderDependencySection(client.id, 'request', req.id) : ''}

      ${OL.renderRollupSection ? OL.renderRollupSection(client.id, 'request', req.id) : ''}

      <!-- COMMENTS SIDEBAR / THREAD -->
      <div id="task-comments-sidebar-${req.id}" style="min-width:0;">
        ${OL.renderTaskCommentsSidebarHTML(client, req)}
      </div>
    </div>
  `;

  openModal(html);
  OL.setComposeContext?.({ kind: 'request', clientId: client.id, id: req.id });
  if (OL.hydrateRollupSection) OL.hydrateRollupSection(client.id, 'request', req.id);
  if (window.lucide) lucide.createIcons();
};

export function updateRequestDescription(clientId, reqId, newDesc) {
    const client = state.clients[clientId];
    const sheet = client?.projectData?.scopingSheets?.[0];
    const item = sheet?.lineItems?.find(i => String(i.id) === String(reqId));
    if (item) {
        OL.updateAndSync(() => {
            item.description = newDesc.trim();
        }, clientId);
    }
}

export async function loadLinkedEmailsForRequest(requestId) {
  const container = document.getElementById('linked-request-emails-list');
  if (!container) return;
  const client = getActiveClient();
  if (client && typeof OL.renderEmailLinksInto === 'function') await OL.renderEmailLinksInto(container, client.id, 'request', requestId);
}

export function openRequestLineModal(itemId) {
    const client = getActiveClient();
    if (!client) return;

    const sheet = client.projectData?.scopingSheets?.[0];
    const item = itemId ? (client.projectData?.scopingSheets || []).flatMap(sh => sh?.lineItems || []).find(i => String(i.id) === String(itemId)) || null : null;
    const isEdit = !!item;
    const clientName = client.meta?.name || 'Client';

    const isReqLine = !item || String(item.resourceId || '').startsWith('reqline-');
    const typeKey = item?.requestType || 'build';   // 'meeting' is no longer a pickable default — it isn't a request type any more
    const shownTitle = item?.name || (!isReqLine ? (OL.getResourceById(item.resourceId)?.name || '') : '');
    // Backlog is "round 0": the decision shown is the client's (Do Now / Do Later), the round field carries the backlog.
    const { decision: status, round: shownRound } = decisionAndRoundOf(item);
    const party = item?.responsibleParty || 'Sphynx';

    const opt = (value, label, current) =>
        `<option value="${esc(value)}" ${String(current) === String(value) ? 'selected' : ''}>${esc(label)}</option>`;

    const html = `
        <div class="modal-head" style="display:flex; justify-content:space-between; align-items:center; padding-bottom:12px; border-bottom:1px solid var(--line);">
            <div class="modal-title-text" style="font-weight:700; font-size:16px;">${isEdit ? 'Edit Request' : 'Add Request'}</div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        </div>
        <div class="modal-body" style="padding-top:14px;">
            <p class="tiny muted" style="margin-bottom:16px; font-size:11px; line-height:1.4;">
                ${isEdit && requestResourceIds(item).filter(id => !String(id).startsWith('reqline-')).length
                    ? 'A request can cover one or more resources. Its fee is the total of what it covers; set the units on each resource.'
                    : 'For work with no library resource, like a training session, an audit or a working meeting. Its fee is estimated hours x your base rate, or plan the resources it will cover once it is saved.'}
            </p>

            <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:12px;">
                <label class="tiny muted" style="font-size:10px; font-weight:600;">Title</label>
                <input id="rq-title" type="text" class="modal-input" 
                       placeholder="e.g. Calendly audit" value="${esc(shownTitle)}" autofocus>
            </div>

            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:12px; margin-bottom:12px;">
                <div style="display:flex; flex-direction:column; gap:4px;">
                    <label class="tiny muted" style="font-size:10px; font-weight:600;">Type</label>
                    <select id="rq-type" class="modal-input">
                        ${getRequestTypes().map(t => opt(t.key, t.label, typeKey)).join('')}
                    </select>
                </div>
                <div style="display:flex; flex-direction:column; gap:4px;">
                    <label class="tiny muted" style="font-size:10px; font-weight:600;">Estimated hours</label>
                    <input id="rq-hours" type="number" min="0" step="0.25" class="modal-input"
                           value="${item ? (parseFloat(item.manualHours) || 0) : ''}" placeholder="0">
                </div>
                <div style="display:flex; flex-direction:column; gap:4px;">
                    <label class="tiny muted" style="font-size:10px; font-weight:600;">Client decision</label>
                    <select id="rq-status" class="modal-input">
                        ${['Do Now', 'Do Later'].map(s => opt(s, s, status)).join('')}
                        ${['Done', "Don't Do", 'Considering'].includes(status) ? opt(status, status, status) : ''}
                    </select>
                </div>
                <div style="display:flex; flex-direction:column; gap:4px;">
                    <label class="tiny muted" style="font-size:10px; font-weight:600;">Responsible party</label>
                    <select id="rq-party" class="modal-input">
                        ${opt('Sphynx', 'Sphynx', party)}
                        ${opt(clientName, clientName, party)}
                        ${opt('Joint', 'Joint', party)}
                    </select>
                </div>
                <div style="display:flex; flex-direction:column; gap:4px;">
                    <label class="tiny muted" style="font-size:10px; font-weight:600;">Round <span style="font-weight:400;">(0 = Backlog)</span></label>
                    <input id="rq-round" type="number" min="0" step="1" class="modal-input" value="${shownRound}">
                </div>
            </div>

            ${isEdit && typeof OL.requestResourcesSectionHtml === 'function' ? OL.requestResourcesSectionHtml(client, item) : ''}

            ${requestRolesSectionHtml(client, item)}

            <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:16px;">
                <label class="tiny muted" style="font-size:10px; font-weight:600;">What the client requested <span style="font-weight:400;">(shown on the scoping sheet; leave blank to use the excerpt linked from their email)</span></label>
                <textarea id="rq-words" class="modal-input" rows="3">${esc(item?.clientWords || '')}</textarea>
            </div>
            <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:16px;">
                <label class="tiny muted" style="font-size:10px; font-weight:600;">Notes (optional)</label>
                <textarea id="rq-notes" class="modal-input" rows="3">${esc(item?.notes || '')}</textarea>
            </div>

            ${isEdit && typeof OL.requestTasksPanelHtml === 'function' ? `
                <div style="display:flex; flex-direction:column; gap:4px; margin-bottom:16px;">
                    <label class="tiny muted" style="font-size:10px; font-weight:600;">Tasks</label>
                    ${OL.requestTasksPanelHtml(client, item) || '<div class="tiny muted">No tasks yet.</div>'}
                    <div style="display:flex; gap:6px; align-items:center; margin-top:6px;">
                        <input id="rq-task-title" type="text" class="modal-input tiny" style="flex:1; min-width:0;" placeholder="Add a task for this request...">
                        <select id="rq-task-assignee" class="modal-input tiny" style="width:auto;">
                            <option value="">Default assignee</option>
                            ${(state.master?.sphynxTeam || []).map((m) => `<option value="${esc(m.name)}">${esc(m.name)}</option>`).join('')}
                        </select>
                        <input id="rq-task-due" type="date" class="modal-input tiny" style="width:auto;">
                        <button type="button" class="btn tiny soft" onclick="OL.rqAddTask('${esc(String(item.id))}')">Add task</button>
                        <button type="button" class="btn tiny soft" title="Paste or type several tasks, one per line" onclick="OL.openBulkTasksModal('${esc(String(item.id))}')">Add several…</button>
                        <button type="button" class="btn tiny soft" title="Link tasks that already exist, including the client's" onclick="OL.rqLinkExisting('${esc(String(item.id))}')">Link existing…</button>
                    </div>
                </div>` : ''}

            ${isEdit && typeof OL.requestEmailsSectionHtml === 'function' ? OL.requestEmailsSectionHtml(client.id, item.id) : ''}

            <div style="display:flex; gap:10px;">
                <button class="btn primary" style="width:100%; justify-content:center;" onclick="OL.saveRequestLine(${itemId ? `'${itemId}'` : 'null'})">
                    ${isEdit ? 'Save' : 'Add to sheet'}
                </button>
            </div>
        </div>
    `;
    openModal(html);
    if (isEdit && typeof OL.hydrateRequestEmailsSection === 'function') OL.hydrateRequestEmailsSection(client.id, item.id);
}

// The Roles section of the request window: who covers each role on THIS request. Each dropdown starts on the
// project's default for that role (Role Defaults) and only stores a person when it's changed. It's a starting
// point for who gets the work (activation, testing tasks) and the source for Sales/Scoping on the round's comp
// view; Implementation/Testing/Communication comp still follows who tasks are actually assigned to.
function requestRolesSectionHtml(client, item) {
    const roles = typeof OL.getRoles === 'function' ? OL.getRoles() : [];
    if (!roles.length) return '';
    const team = state.master?.sphynxTeam || [];
    const defaults = client?.projectData?.roleAssignments || [];
    const own = item?.roleAssignments || {};
    return `
        <div style="margin-bottom:16px;">
            <label class="tiny muted" style="font-size:10px; font-weight:600;">Roles on this request</label>
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; margin-top:4px;">
                ${roles.map((r) => {
                    const def = (defaults.find((a) => a.roleId === r.id) || {}).memberName || '';
                    return `
                    <div style="display:flex; flex-direction:column; gap:2px;">
                        <span class="tiny muted" style="font-size:10px;">${esc(r.name)}</span>
                        <select id="rq-role-${esc(r.id)}" class="modal-input tiny">
                            <option value="">${def ? `Project default (${esc(def)})` : 'Unassigned'}</option>
                            ${team.map((m) => `<option value="${esc(m.name)}" ${own[r.id] === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
                        </select>
                    </div>`;
                }).join('')}
            </div>
        </div>`;
}

// Opens the link-existing-tasks picker from the request window, keeping anything typed in the window first.
export function rqLinkExisting(itemId) {
    const client = getActiveClient();
    const item = (client?.projectData?.scopingSheets || []).flatMap((sh) => sh?.lineItems || []).find((i) => i && String(i.id) === String(itemId));
    if (!item) return;
    applyRequestFormToItem(item);
    OL.openLinkTasksModal(String(item.id));
}

// Adds an internal (Sphynx) task straight from the request window. It is linked to this request, sits under
// During, and goes to the chosen person, else the request's Implementation person, else the project default.
export async function rqAddTask(itemId) {
    const client = getActiveClient();
    const item = (client?.projectData?.scopingSheets || []).flatMap((sh) => sh?.lineItems || []).find((i) => i && String(i.id) === String(itemId));
    if (!client || !item) return;
    const title = (document.getElementById('rq-task-title')?.value || '').trim();
    if (!title) { alert('Give the task a title.'); return; }
    const chosen = document.getElementById('rq-task-assignee')?.value || '';
    const due = document.getElementById('rq-task-due')?.value || '';
    const roles = typeof OL.getRoles === 'function' ? OL.getRoles() : [];
    const implRole = roles.find((r) => /implement/i.test(String(r?.name || '')));
    const own = implRole && item.roleAssignments ? String(item.roleAssignments[implRole.id] || '').trim() : '';
    const fallback = implRole ? ((client.projectData.roleAssignments || []).find((a) => a.roleId === implRole.id) || {}).memberName : '';
    const task = {
        id: uid(), title, name: title, status: 'Pending Sphynx Action', assignee: chosen || own || fallback || 'Sphynx Task',
        dueDate: due, isClientTask: false, loggedHours: 0, parentTaskId: null, createdBy: 'request-window',
        createdAt: new Date().toISOString(), phase: 'implementation', links: [],
    };
    addLink(task, item.id, []);
    if (applyRequestFormToItem) applyRequestFormToItem(item);   // keep anything typed in the window
    await OL.updateAndSync(() => { client.projectData.clientTasks.unshift(task); }, client.id);
    OL.openRequestLineModal(String(item.id));
}

export function applyRequestFormToItem(item) {
    if (!document.getElementById('rq-title')) return item;
    const read = (id) => document.getElementById(id)?.value ?? '';
    const title = read('rq-title').trim();
    Object.assign(item, {
        ...(title ? { name: title } : {}),
        requestType: read('rq-type') || item.requestType || 'build',
        notes: read('rq-notes').trim(),
        clientWords: read('rq-words').trim(),
        responsibleParty: read('rq-party') || item.responsibleParty || 'Sphynx',
        manualHours: Math.max(0, parseFloat(read('rq-hours')) || 0),
    });
    // Decision and round together: round 0 is the Backlog (the decision is kept for when it gets a round);
    // see core/requests.js applyDecisionAndRound.
    applyDecisionAndRound(item, read('rq-status'), read('rq-round'));
    // Per-request role picks: only overrides are stored; blank means "use the project default".
    if (typeof OL.getRoles === 'function') {
        const picked = {};
        OL.getRoles().forEach((r) => {
            const v = (document.getElementById('rq-role-' + r.id)?.value || '').trim();
            if (v) picked[r.id] = v;
        });
        if (document.getElementById('rq-title')) {
            if (Object.keys(picked).length) item.roleAssignments = picked; else delete item.roleAssignments;
        }
    }
    return item;
}

export async function saveRequestLine(itemId) {
    const client = getActiveClient();
    if (!client) return;

    if (!client.projectData.scopingSheets) {
        client.projectData.scopingSheets = [{ id: 'initial', lineItems: [] }];
    }
    const sheet = client.projectData.scopingSheets[0];
    if (!sheet.lineItems) sheet.lineItems = [];

    const title = (document.getElementById('rq-title')?.value ?? '').trim();
    if (!title) {
        alert('Give the request a title.');
        return;
    }

    let item = itemId ? sheet.lineItems.find(i => String(i.id) === String(itemId)) : null;
    if (!item) {
        item = {
            id: 'li-' + Date.now(),
            resourceId: 'reqline-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            teamMode: 'everyone',
            teamIds: [],
            data: {},
            dependencies: [],
        };
        sheet.lineItems.push(item);
    }

    applyRequestFormToItem(item);

    await OL.persist();
    OL.closeModal();
    renderScopingSheet();
}

export async function setSheetStatus(newStatus) {
    const client = getActiveClient();
    const sheet = client?.projectData?.scopingSheets?.[0];
    if (!client || !sheet) return;

    const previous = sheet.status || '';
    const next = newStatus || '';
    if (next === previous) return;

    await OL.updateAndSync(() => {
        const now = new Date().toISOString();
        sheet.status = next;
        sheet.statusChangedAt = now;
        if (next === 'Approved') sheet.approvedAt = now;
        lockRateOnStatus(client, state.master, sheet, previous, next);

        if (typeof OL.runAutomationRules === 'function') {
            OL.runAutomationRules('scoping_sheet_status_change', {
                clientId: client.id,
                client,
                sheetStatus: next,
                previousSheetStatus: previous,
                resourceName: '',
                title: ''
            });
        }
    });

    renderScopingSheet();
}

// ---- ONE-TIME MIGRATION: consolidated request types and round statuses ----
// Request types: Audit and Troubleshoot fold into Revise; Meeting is no longer a type at all (a meeting
// request now comes straight from the booked calendar event) and folds into Build. Round statuses: everything
// before Approved (Awaiting Go-Ahead, Presented, Revising, Confirming Final Scope) folds into Drafting.
// Rewrites every scoping line item's requestType and every round's status/sheet-wide status in place — nothing
// about which requests exist, their rounds, or their approval changes; only the labels on old data move to
// where they now live. Console-only, same shape as clearLegacySheetStatus:
//   OL.consolidateTypesAndStatuses()                      // dry run, all clients
//   OL.consolidateTypesAndStatuses(null, { apply: true }) // do it, all clients
//   OL.consolidateTypesAndStatuses(['c-123'], { apply: true })
export async function consolidateTypesAndStatuses(clientIds, { apply = false } = {}) {
    const results = [];
    const ids = (clientIds && clientIds.length) ? clientIds : Object.keys(state.clients || {});
    for (const clientId of ids) {
        if (typeof OL.loadFullClient === 'function') await OL.loadFullClient(clientId).catch(() => null);
        const client = state.clients?.[clientId];
        if (!client?.projectData) continue;

        const plan = { clientId, clientName: client.meta?.name, typesChanged: [], statusesChanged: [] };
        const run = () => {
            (client.projectData.scopingSheets || []).forEach((sheet) => {
                if (!sheet) return;
                (sheet.lineItems || []).forEach((item) => {
                    const from = CONSOLIDATED_REQUEST_TYPES[item?.requestType];
                    if (from) { plan.typesChanged.push({ item: item.id, from: item.requestType, to: from }); item.requestType = from; }
                });
                if (CONSOLIDATED_SHEET_STATUSES[sheet.status]) {
                    plan.statusesChanged.push({ sheetId: sheet.id, scope: 'sheet-wide', from: sheet.status, to: CONSOLIDATED_SHEET_STATUSES[sheet.status] });
                    sheet.status = CONSOLIDATED_SHEET_STATUSES[sheet.status];
                }
                Object.entries(sheet.roundApprovals || {}).forEach(([round, entry]) => {
                    const to = CONSOLIDATED_SHEET_STATUSES[entry?.status];
                    if (to) { plan.statusesChanged.push({ sheetId: sheet.id, scope: 'round ' + round, from: entry.status, to }); entry.status = to; }
                });
            });
        };

        if (apply) await OL.updateAndSync(run, clientId);
        else {
            const backup = JSON.parse(JSON.stringify(client.projectData.scopingSheets || []));
            run();
            client.projectData.scopingSheets = backup;
        }
        if (plan.typesChanged.length || plan.statusesChanged.length) results.push(plan);
    }
    console.log(apply ? 'Consolidated:' : 'DRY RUN — nothing changed. Re-run with { apply: true }:', results);
    return results;
}

// ---- ONE-TIME MIGRATION: retire the legacy sheet-wide approval status ----
// Approval used to be one flag for the whole sheet (sheet.status). Any round
// without its own roundApprovals entry still inherits it, which is how a
// brand-new round could show up already "Approved" and collapsed. This copies
// the sheet-wide status onto every existing round that has no entry of its
// own (so nothing that is approved today changes), then clears the
// sheet-wide fields so future rounds start clean. The maintenance sheet is
// left alone (its status is what keeps Client Requests always-open).
// Console-only:
//   OL.clearLegacySheetStatus()                      // dry run, all clients
//   OL.clearLegacySheetStatus(null, { apply: true }) // do it, all clients
//   OL.clearLegacySheetStatus(['c-123'], { apply: true })
export async function clearLegacySheetStatus(clientIds, { apply = false } = {}) {
    const results = [];
    const ids = (clientIds && clientIds.length) ? clientIds : Object.keys(state.clients || {});
    for (const clientId of ids) {
        if (typeof OL.loadFullClient === 'function') await OL.loadFullClient(clientId).catch(() => null);
        const client = state.clients?.[clientId];
        if (!client?.projectData) continue;

        const plan = [];
        const run = () => {
            (client.projectData.scopingSheets || []).forEach((sheet) => {
                if (!sheet || sheet.kind === 'maintenance' || sheet.id === 'maintenance') return;
                const legacy = String(sheet.status || '').trim();
                if (!legacy) return;
                const rounds = new Set(Object.keys(sheet.roundApprovals || {}));
                (sheet.lineItems || []).forEach((item) => {
                    if (!item || String(item.status || '') === 'Backlog') return;
                    rounds.add(String(Math.max(1, parseInt(item.round, 10) || 1)));
                });
                const stamped = [];
                if (!sheet.roundApprovals) sheet.roundApprovals = {};
                rounds.forEach((r) => {
                    const entry = sheet.roundApprovals[r];
                    if (entry && entry.status) return;
                    sheet.roundApprovals[r] = {
                        ...(entry || {}),
                        status: legacy,
                        statusChangedAt: sheet.statusChangedAt || null,
                        approvedAt: legacy === 'Approved' ? (sheet.approvedAt || sheet.statusChangedAt || null) : (entry?.approvedAt || null),
                    };
                    stamped.push(r);
                });
                plan.push({ sheetId: sheet.id, was: legacy, roundsStamped: stamped.sort((a, b) => a - b) });
                sheet.status = '';
                delete sheet.statusChangedAt;
                delete sheet.approvedAt;
            });
        };

        if (apply) await OL.updateAndSync(run, clientId);
        else {
            // dry run: work on a throwaway copy so nothing is touched
            const backup = JSON.parse(JSON.stringify(client.projectData.scopingSheets || []));
            run();
            client.projectData.scopingSheets = backup;
        }
        if (plan.length) results.push({ clientId, clientName: client.meta?.name, sheets: plan });
    }
    console.log(apply ? 'Legacy sheet status cleared:' : 'DRY RUN — nothing changed. Re-run with { apply: true }:', results);
    return results;
}

// Approval, per round — see core/requests.js isRoundApproved for why this
// exists separately from setSheetStatus: a round with no explicit entry of
// its own inherits the legacy sheet-wide status, so existing approved
// sheets keep behaving the same; setting a round's status here from now on
// is what actually gates whether Sphynx work on that round is unlocked.
export async function setRoundApprovalStatus(round, newStatus) {
    const client = getActiveClient();
    const sheet = client?.projectData?.scopingSheets?.[0];
    if (!client || !sheet) return;

    const key = String(round);
    const previous = sheet.roundApprovals?.[key]?.status || sheet.status || '';
    const next = newStatus || '';
    if (next === previous) return;

    if (next === 'Complete') {
        const stillOpen = (sheet.lineItems || []).filter((i) => i && (parseInt(i.round, 10) || 1) === Number(round) && String(i.status || '') === 'Do Now');
        if (stillOpen.length && !confirm(`Round ${round} still has ${stillOpen.length} request${stillOpen.length === 1 ? '' : 's'} marked Do Now. Mark the round Complete anyway?`)) { renderScopingSheet(); return; }
    }

    await OL.updateAndSync(() => {
        const now = new Date().toISOString();
        if (!sheet.roundApprovals) sheet.roundApprovals = {};
        const priorEntry = sheet.roundApprovals[key] || {};
        sheet.roundApprovals[key] = {
            lockedRate: priorEntry.lockedRate ?? null,
            status: next,
            statusChangedAt: now,
            approvedAt: next === 'Approved' ? now : (sheet.roundApprovals[key]?.approvedAt || null),
        };
        lockRateOnStatus(client, state.master, sheet.roundApprovals[key], previous, next);

        if (typeof OL.runAutomationRules === 'function') {
            OL.runAutomationRules('scoping_round_status_change', {
                clientId: client.id,
                client,
                round: Number(round),
                roundStatus: next,
                previousRoundStatus: previous,
                resourceName: '',
                title: ''
            });
        }
    });

    renderScopingSheet();

    // Approving a round makes its Do Now requests ready for activation, but tasks are only created once someone
    // reviews the plan (Review & Activate, at the top of the sheet). Say what happened, so "nothing happened" is never the answer.
    if (next === 'Approved') {
        // An admin goes straight into the activation review for the round's ready requests (one after another);
        // anyone else, or a round with nothing ready, is told what happened and why.
        const ready = state.adminMode === true && typeof OL.startActivationQueue === 'function' ? OL.startActivationQueue(client.id, Number(round), sheet.id) : 0;
        if (!ready) {
            const note = explainRoundActivation(client, sheet, Number(round));
            if (note) { if (typeof OL.showToast === 'function') OL.showToast(note); else alert(note); }
        }
    }
}

// What approving a round did, in plain words: how many of its requests are waiting for activation review, or why none are.
function explainRoundActivation(client, sheet, round) {
    const inRound = (sheet.lineItems || []).filter((i) => i && String(i.status || '') !== 'Backlog' && (parseInt(i.round, 10) || 1) === round);
    const backlog = (sheet.lineItems || []).filter((i) => i && String(i.status || '') === 'Backlog').length;
    if (!inRound.length) return `Round ${round} is approved, but it has no requests yet.${backlog ? ` ${backlog} request${backlog === 1 ? ' is' : 's are'} in the Backlog (round 0); give ${backlog === 1 ? 'it' : 'them'} a round to activate.` : ''}`;
    const doNow = inRound.filter((i) => String(i.status || '') === 'Do Now');
    // A request only counts once it has a name, or a resource that can still be found.
    const lookup = (id) => (client.projectData?.localResources || []).find((r) => r.id === id) || (state.master?.resources || []).find((r) => r.id === id);
    const unnamed = doNow.filter((i) => !String(i.name || '').trim() && !(i.resourceId && lookup(i.resourceId)));
    if (doNow.length && unnamed.length === doNow.length) return `Round ${round} is approved, but its Do Now request${doNow.length === 1 ? ' has' : 's have'} no name and no resource that can be found, so ${doNow.length === 1 ? 'it' : 'they'} can't be activated. Open ${doNow.length === 1 ? 'it' : 'each'} and give ${doNow.length === 1 ? 'it' : 'them'} a name or pick a resource.`;
    if (!doNow.length) {
        const counts = {}; inRound.forEach((i) => { const k = String(i.status || 'no status'); counts[k] = (counts[k] || 0) + 1; });
        return `Round ${round} is approved, but none of its requests are marked Do Now (${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')}). Only Do Now requests are activated.`;
    }
    const ready = typeof OL.pendingRequestActivations === 'function' ? OL.pendingRequestActivations(client, state.master?.resources || []).filter((p) => p.round === round && p.sheet === sheet).length : 0;
    if (ready) return state.adminMode === true
        ? `Round ${round} approved. ${ready} request${ready === 1 ? ' is' : 's are'} ready: use Review & Activate at the top of the sheet to create the tasks.`
        : `Round ${round} approved. ${ready} request${ready === 1 ? ' is' : 's are'} ready, and an admin needs to Review & Activate ${ready === 1 ? 'it' : 'them'} to create the tasks.`;
    if (doNow.every((i) => i.activatedAt)) return `Round ${round} is approved. Its Do Now requests were already activated, so no new tasks were made.`;
    const current = getCurrentRound(sheet);
    if (current !== null && current !== round) return `Round ${round} is approved, but Round ${current} still has Do Now requests open, and rounds go in order. Round ${round} starts once those are done.`;
    return `Round ${round} is approved, but none of its requests could be activated. Run OL.explainActivations() in the browser console for the reason for each request.`;
}

function communicationAssignee(client) {
    const role = (state.master?.roles || []).find(r => /communicat/i.test(String(r?.name || '')));
    const assignment = role ? (client.projectData?.roleAssignments || []).find(a => a.roleId === role.id) : null;
    return (assignment && assignment.memberName) || 'Sphynx Task';
}

function askAssigneeOptions(client, kind) {
    if (kind === 'third_party') {
        const list = OL.thirdPartyAssignees || [];
        return list.length ? list : ['Third party'];
    }
    const team = (client.projectData?.teamMembers || []).map(m => m.name).filter(Boolean);
    return ['Client Task', ...team];
}

// Client tasks have no due dates of their own (the client follow-up chases them), so the date boxes only show
// for a third-party ask, where the date schedules Sphynx's own follow-up.
function syncAskDueFields() {
    const kind = document.getElementById('ask-kind')?.value || 'review';
    const showDue = (ASK_KINDS[kind] || ASK_KINDS.review).owner === 'third_party';
    document.querySelectorAll('#ask-lines .ask-line').forEach((row) => {
        const due = row.querySelector('.ask-due');
        if (due) { due.style.display = showDue ? '' : 'none'; if (!showDue) due.value = ''; }
        row.style.gridTemplateColumns = showDue ? '1fr 130px auto' : '1fr auto';
    });
}

function askLineHtml() {
    return `
        <div class="ask-line" style="display:grid; grid-template-columns: 1fr 130px auto; gap:8px; align-items:center; margin-bottom:8px;">
            <input type="text" class="modal-input tiny ask-title" placeholder="What do you need? e.g. Logo file">
            <input type="date" class="modal-input tiny ask-due">
            <button type="button" class="btn tiny soft" onclick="this.closest('.ask-line').remove()">✕</button>
        </div>`;
}

// Tasks that already exist for this client and are not on this request yet, for linking instead of creating new.
// The client's own tasks come first, then Sphynx's; finished ones are left out.
function linkableTasksFor(client, item) {
    const closed = closedStatusNames();
    const ctx = { sphynxNames: (state.master?.sphynxTeam || []).map((m) => m.name).concat(OL.thirdPartyAssignees || []) };
    return (client.projectData?.clientTasks || [])
        .filter((t) => t && !t.consolidatedFollowUp && t.askKind !== 'follow_up' && !closed.includes(String(t.status || '')) && !taskAppliesToRequest(t, item.id))
        .map((t) => ({ task: t, client: isClientFacing(t, ctx) }))
        .sort((a, b) => (Number(b.client) - Number(a.client)) || String(a.task.title || a.task.name || '').localeCompare(String(b.task.title || b.task.name || '')));
}

function existingTasksPickerHtml(client, item) {
    const list = linkableTasksFor(client, item);
    if (!list.length) return '';
    return `
        <div style="margin-top:16px; padding-top:12px; border-top:1px solid var(--line);">
            <div class="tiny bold uppercase muted" style="margin-bottom:6px;">Or link tasks you've already created</div>
            <div style="max-height:180px; overflow:auto; border:1px solid var(--line); border-radius:6px; padding:4px;">
                ${list.map(({ task, client: isClient }) => `
                    <label class="tiny" style="display:flex; align-items:center; gap:8px; padding:4px 6px; cursor:pointer;">
                        <input type="checkbox" class="ask-link-existing" value="${esc(String(task.id))}">
                        <span style="flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(task.title || task.name || 'Task')}</span>
                        <span class="pill tiny soft" style="font-size:9px;">${isClient ? 'Client' : 'Sphynx'}</span>
                    </label>`).join('')}
            </div>
        </div>`;
}

// The project an Ask client window belongs to. Opened from a task's Dependencies section it can be a project that
// is NOT the one currently open (the master Task Manager, the dashboard), so the caller's clientId wins over
// getActiveClient() — otherwise the window silently did nothing.
function askClient() {
    const id = OL._askModalClientId;
    return (id && state.clients?.[id]) || getActiveClient();
}

export function openAskModal(itemId, blockFor = null) {
    OL._askModalClientId = blockFor?.clientId || null;
    const client = askClient();
    // Any sheet (or the standalone list), not just the first one: the Requests tab lists all of them.
    const item = client && OL.findRequestItem ? OL.findRequestItem(client, itemId) : null;
    if (!client || !item) return;
    // If opened from a Dependencies picker ("Ask the client for something new…"), the new ask task(s) also get
    // added as what that task/request/resource is waiting on — see saveAsks.
    OL._askModalBlockFor = blockFor;

    const label = item.name || OL.getResourceById(item.resourceId)?.name || 'this item';
    const kindOptions = Object.entries(ASK_KINDS)
        .map(([key, k]) => `<option value="${key}">${esc(k.label)}</option>`).join('');
    const assigneeOptions = askAssigneeOptions(client, 'review')
        .map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');

    const html = `
        <div class="modal-head">
            <div class="modal-title-text">Ask client</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Cancel</button>
        </div>
        <div class="modal-body">
            <p class="tiny muted" style="margin-bottom:12px;">
                What is <b>${esc(label)}</b> waiting on? Each line becomes a task linked to this request, and
                it is added to the client follow-up. If the work can't continue without it, set the
                implementation task to <b>Pending Client Action</b> (or another Pending Client status).
            </p>

            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-bottom:12px;">
                <div>
                    <label class="tiny muted">Kind of ask</label>
                    <select id="ask-kind" class="modal-input" onchange="OL.refreshAskAssignees()">${kindOptions}</select>
                </div>
                <div>
                    <label class="tiny muted">Assign to</label>
                    <select id="ask-assignee" class="modal-input">${assigneeOptions}</select>
                </div>
            </div>

            <div id="ask-lines">${askLineHtml()}${askLineHtml()}</div>
            <button type="button" class="btn tiny soft" onclick="OL.addAskLine()">+ Add another</button>
            ${existingTasksPickerHtml(client, item)}

            <div style="display:flex; gap:10px; margin-top:16px;">
                <button class="btn primary flex-1" onclick="OL.saveAsks('${item.id}')">Save</button>
            </div>
        </div>
    `;
    openModal(html);
    syncAskDueFields();
}

export function addAskLine() {
    const box = document.getElementById('ask-lines');
    if (!box) return;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = askLineHtml();
    box.appendChild(wrapper.firstElementChild);
    syncAskDueFields();
}

export function refreshAskAssignees() {
    const client = askClient();
    const kind = document.getElementById('ask-kind')?.value || 'review';
    const select = document.getElementById('ask-assignee');
    if (!client || !select) return;
    select.innerHTML = askAssigneeOptions(client, kind)
        .map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
    syncAskDueFields();
}

export async function saveAsks(itemId) {
    const client = askClient();
    const item = client && OL.findRequestItem ? OL.findRequestItem(client, itemId) : null;
    if (!client || !item) return;
    const blockFor = OL._askModalBlockFor;

    const kind = document.getElementById('ask-kind')?.value || 'review';
    const kindInfo = ASK_KINDS[kind] || ASK_KINDS.review;
    const assignee = document.getElementById('ask-assignee')?.value || (kind === 'third_party' ? 'Third party' : 'Client Task');

    const lines = Array.from(document.querySelectorAll('.ask-line')).map(row => ({
        title: (row.querySelector('.ask-title')?.value || '').trim(),
        due: row.querySelector('.ask-due')?.value || '',
    })).filter(l => l.title);

    const linkIds = Array.from(document.querySelectorAll('.ask-link-existing:checked')).map((el) => el.value);
    if (!lines.length && !linkIds.length) {
        alert('Add at least one thing you need, or pick a task to link.');
        return;
    }

    const label = item.name || OL.getResourceById(item.resourceId)?.name || 'this item';
    const isThirdParty = kindInfo.owner === 'third_party';
    const now = new Date().toISOString();
    const dueDates = lines.map(l => l.due).filter(Boolean).sort();

    await OL.updateAndSync(() => {
        if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

        // Tasks that already exist are linked to the request rather than copied. A client task with no phase yet
        // goes under "Before", like every other ask.
        linkIds.forEach((id) => {
            const t = client.projectData.clientTasks.find((x) => String(x.id) === String(id));
            if (!t) return;
            addLink(t, item.id, []);
            if (!t.phase && (t.askKind || t.isClientTask || t.assignee === 'Client Task')) t.phase = 'before';
        });

        const asks = lines.map(l => ({
            id: uid(),
            title: l.title,
            name: l.title,
            description: `For: ${label}`,
            status: kindInfo.taskStatus,
            assignee,
            dueDate: isThirdParty ? l.due : '',   // client tasks have no due dates of their own
            isClientTask: !isThirdParty,
            loggedHours: 0,
            parentTaskId: null,
            createdBy: 'request-ask',
            createdAt: now,
            requestLineItemId: item.id,
            askKind: kind,
        }));

        // Client asks feed the project's ONE consolidated follow-up task (core/client-work-rules.js), which the save
        // creates or updates — no separate follow-up per batch. Third-party asks still get their own follow-up.
        if (isThirdParty && asks.length) {
            const followUpTitle = `Follow up with ${assignee}: ${label}`;
            const followUp = {
                id: uid(), title: followUpTitle, name: followUpTitle,
                description: `Waiting on ${lines.length} item${lines.length === 1 ? '' : 's'}: ${lines.map(l => l.title).join('; ')}`,
                status: 'Needs Follow Up', assignee: communicationAssignee(client), dueDate: dueDates[0] || '',
                isClientTask: false, loggedHours: 0, parentTaskId: null, createdBy: 'request-ask', createdAt: now,
                requestLineItemId: item.id, askKind: 'follow_up',
            };
            client.projectData.clientTasks.unshift(followUp, ...asks);
        } else {
            client.projectData.clientTasks.unshift(...asks);
        }

        if (blockFor && asks.length) {
            const target = blockFor.kind === 'task' ? (client.projectData.clientTasks || []).find((t) => String(t.id) === String(blockFor.id))
                : blockFor.kind === 'resource' ? (client.projectData.localResources || []).find((r) => String(r.id) === String(blockFor.id))
                : (OL.findRequestItem ? OL.findRequestItem(client, blockFor.id) : null);
            if (target) {
                if (!target.blockedBy) target.blockedBy = [];
                asks.forEach((a) => target.blockedBy.push({ kind: 'task', id: a.id, addedDate: now }));
            }
        }
    });

    OL._askModalBlockFor = null;
    OL._askModalClientId = null;
    OL.closeModal();
    const sameProjectOpen = !blockFor?.clientId || state.activeClientId === blockFor.clientId;
    // Started from a task opened outside its own project (Task Manager, dashboard): put the task window back
    // rather than redrawing a page that belongs to a different project.
    if (!sameProjectOpen && blockFor.kind === 'task' && typeof OL.openTaskInContext === 'function') {
        OL.openTaskInContext(blockFor.clientId, blockFor.id);
        return;
    }
    // Redraw whichever page the ask was started from (the Requests tab or the scoping sheet).
    if (String(window.location.hash || '').includes('client-requests') && typeof OL.renderClientRequests === 'function') OL.renderClientRequests();
    else renderScopingSheet();
    if (blockFor && typeof OL._refreshDependencySection === 'function') OL._refreshDependencySection(client.id, blockFor.kind, blockFor.id);
}

// ---- ONE-TIME REPAIR: fix any line item created with the "reqline-"
// marker on id instead of resourceId (the confirmExcerptCreateRequest bug
// — see BUILD_NOTES). Those items have no resource to resolve, so they're
// invisible on the round-grouped scoping view the moment they leave the
// Backlog section (or were never in it to begin with). Console-only:
//   OL.repairBrokenReqlineRequests()                      // scans every client
//   OL.repairBrokenReqlineRequests(['c-1', 'c-2', ...])    // just these
// Only ever ADDS the missing resourceId — never touches an item that
// already has one. Also normalizes status/round back to Backlog, but only
// when status is still exactly 'Considering' (the broken code's default);
// anything already moved further along (Do Now, Done, etc.) is left as-is,
// since that reflects a real decision someone made, however they got to
// it.
export async function repairBrokenReqlineRequests(clientIds) {
    const ids = (clientIds && clientIds.length) ? clientIds : Object.keys(state.clients || {});
    const results = [];
    for (const clientId of ids) {
        await loadFullClient(clientId).catch(() => null);
        const client = state.clients?.[clientId];
        if (!client) continue;

        const fixed = [];
        await updateAndSync(() => {
            (client.projectData?.scopingSheets || []).forEach((sheet) => {
                (sheet?.lineItems || []).forEach((item) => {
                    const isBroken = item && String(item.id).startsWith('reqline-') && !item.resourceId;
                    if (!isBroken) return;
                    item.resourceId = 'reqline-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
                    if (String(item.status || '') === 'Considering') {
                        item.status = 'Backlog';
                        item.round = null;
                    }
                    fixed.push(item.name || item.id);
                });
            });
        }, clientId);

        if (fixed.length) results.push({ clientId, clientName: client.meta?.name, fixed });
    }
    console.log('Repair complete —', results.length, 'client(s) had broken items:', results);
    return results;
}

// ---- ONE-TIME REPAIR: bring sheets built from resources up to the request model ----
// Every line in a working round that is not Complete becomes a request (titled from its resource, typed, with the
// resource added to it, dated), the client tasks that already exist for its resources are linked to it, and resource
// statuses are brought in line with the rules in core/resource-status.js. No tasks are created (that happens at
// activation). Safe to run twice. Console-only:
//   OL.backfillRequestsFromResources()                            // dry run, all clients
//   OL.backfillRequestsFromResources(null, { apply: true })       // do it, all clients
//   OL.backfillRequestsFromResources(['c-123'], { apply: true })  // just these
// The report lists, per client: normalized (requests fixed), linked / ambiguous (tasks), unresolved (lines with no name
// and no resource), resourceStatuses (what changed), and maintenanceOpen (requests still kept on the old Client
// Requests / maintenance sheet, which need OL.migrateClientRequestsToBacklog before that tab goes away).
export function statusCtx() {
    const closed = (typeof OL.getSystemStatuses === 'function' ? OL.getSystemStatuses() : []).filter((st) => st.isClosed).map((st) => st.name);
    return { closedNames: closed.length ? closed : ['Done'], sphynxNames: (state.master?.sphynxTeam || []).map((m) => m.name).concat(OL.thirdPartyAssignees || []) };
}

export async function backfillRequestsFromResources(clientIds, { apply = false } = {}) {
    const ids = (clientIds && clientIds.length) ? clientIds : Object.keys(state.clients || {});
    const results = [];
    for (const clientId of ids) {
        await loadFullClient(clientId).catch(() => null);
        const client = state.clients?.[clientId];
        if (!client?.projectData) continue;
        const lookup = (id) => (client.projectData.localResources || []).find((r) => r.id === id) || (state.master?.resources || []).find((r) => r.id === id) || null;
        const ctx = { ...statusCtx(), lookupResource: lookup };
        let report;
        if (apply) {
            await updateAndSync(() => { report = backfillClientRequests(client, ctx); }, clientId);
        } else {
            // Dry run: same code on a throwaway copy, so nothing real is touched.
            report = backfillClientRequests({ ...client, projectData: JSON.parse(JSON.stringify(client.projectData)) }, ctx);
        }
        if (report && (report.normalized.length || report.linked.length || report.ambiguous.length || report.unresolved.length || report.resourceStatuses.length || report.maintenanceOpen)) results.push(report);
    }
    console.log(apply ? 'Backfill applied:' : 'DRY RUN — nothing changed. Re-run with { apply: true }:', results);
    return results;
}

// Called from persist() (core/data.js) just before a client saves, so resource statuses follow the rounds and tasks.
OL.syncResourceStatuses = function(client) { return syncResourceStatuses(client, statusCtx()); };

window.OL = window.OL || {};
Object.assign(window.OL, {
    getScopingDataForResource, isResourceInScope, getScopingWorkflowContext, renderRoundGroup, calculateBaseFeeWithMultiplier,
    openTeamAssignmentModal, setTeamMode, updateLineItem, toggleScopingUnits,
    renderUnitBadges, addResourceToScope, removeFromScope, removeFromScopeByID,
    filterResourceForScope, executeScopeAdd, cycleTeamMode, getMultiplierDisplay,
    calculateRowFee, renderGrandTotals, renderDiscountInput, openDiscountManager,
    updateDiscount, refreshDiscountManagerUI, applyDiscount, clearAllDiscounts,
    openTypeDetailModal, createNewVarForType, updateVarRate, removeScopingVariable,
    getDependencyStatus, openDependencyManager, filterDependencySearch,
    createAndLinkTaskDependency, addDependency, removeDependencyById,
    openRequestLineModal, saveRequestLine, applyRequestFormToItem, getRequestPriceBreakdown, setSheetStatus, clearLegacySheetStatus, consolidateTypesAndStatuses, rqAddTask,
    setRoundApprovalStatus, addBacklogItemToSheet, moveItemRound, toggleRoundCollapse, rqLinkExisting,
    openAskModal, addAskLine, refreshAskAssignees, saveAsks,
    getScopingLineItemById, openRequestDetailDrawer, updateRequestDescription, loadLinkedEmailsForRequest,
    repairBrokenReqlineRequests, backfillRequestsFromResources, statusCtx
});

window.renderScopingSheet = renderScopingSheet;
