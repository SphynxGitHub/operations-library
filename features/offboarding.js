// ================= OFFBOARDING =================
// Ticking "Offboarded" on a team card first looks for everything still assigned to that person. If there is anything, a window
// lists each item with a "New assignee" choice, and nothing is changed until every item has one and Reassign is pressed. Cancelling
// (or closing the window) leaves the person and their items exactly as they were.
//   - Sphynx team member: their open tasks in every project, and the projects' role defaults they hold.
//   - Client team member: their open tasks in this project, and the follow-up contact mark.
// Unticking Offboarded needs no questions.

import { state, esc, loadFullClient, updateAndSync, getActiveClient } from '../core/data.js';
import { taskAssignees } from '../core/task-assignees.js';
import { isTaskClosed } from '../core/work-status.js';

const OL = window.OL = window.OL || {};
let pending = null;   // { scope, memberId, name, rows, choices, options }

const closedNames = () => (OL.getSystemStatuses ? OL.getSystemStatuses() : []).filter((x) => x.isClosed).map((x) => x.name).concat('Done');

function replaceName(task, from, to) {
    const next = taskAssignees(task).map((n) => (n === from ? to : n));
    task.assignees = [...new Set(next)];
    task.assignee = task.assignees[0] || '';
}

function boxWide() {
    const box = document.querySelector('#modal-layer .modal-box');
    if (box) { box.style.maxWidth = '1100px'; box.style.width = '94vw'; box.style.maxHeight = '88vh'; box.style.overflow = 'auto'; }
}

function show(html) {
    OL.showOverlayModal(`<div onclick="event.stopPropagation()">${html}</div>`);
    boxWide();
    if (window.lucide) window.lucide.createIcons();
}

async function gather(scope, name) {
    const closed = closedNames();
    const rows = [];
    const roleName = (id) => ((typeof OL.getRoles === 'function' ? OL.getRoles() : []).find((r) => r.id === id) || {}).name || id;
    const take = (c) => {
        const pd = c?.projectData;
        if (!pd) return;
        const where = c.meta?.name || 'Project';
        (pd.clientTasks || []).forEach((t) => {
            if (!t || isTaskClosed(t, closed) || !taskAssignees(t).includes(name)) return;
            rows.push({ kind: 'task', clientId: c.id, where, kind_label: 'Task', label: t.title || t.name || 'Untitled task', ref: t });
        });
        if (scope === 'sphynx') {
            (pd.roleAssignments || []).forEach((a) => {
                if (a && a.memberName === name) rows.push({ kind: 'role', clientId: c.id, where, kind_label: 'Role default', label: roleName(a.roleId), ref: a });
            });
        } else {
            (pd.teamMembers || []).forEach((m) => {
                if (m && m.isFollowUpContact && m.name === name) rows.push({ kind: 'followup', clientId: c.id, where, kind_label: 'Contact', label: 'Primary point of contact for follow-ups', ref: m });
            });
        }
    };
    if (scope === 'sphynx') {
        for (const id of Object.keys(state.clients || {})) take(await loadFullClient(id));
    } else {
        take(getActiveClient());
    }
    return rows;
}

function optionsFor(scope, memberName) {
    if (scope === 'sphynx') return (state.master?.sphynxTeam || []).filter((m) => !m.offboarded && m.name && m.name !== memberName).map((m) => m.name);
    const c = getActiveClient();
    return (c?.projectData?.teamMembers || []).filter((m) => !m.offboarded && !m.isDraft && m.name && m.name !== memberName).map((m) => m.name);
}

function tableHtml() {
    const p = pending;
    const sel = (i, current) => `<select class="modal-input tiny" style="width:100%;" onchange="OL.offboardPick(${i}, this.value)">
        <option value="">Choose...</option>${p.options.map((o) => `<option value="${esc(o)}" ${current === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    const done = p.rows.every((_, i) => p.choices[i]);
    return `
        <div style="display:flex; align-items:center; gap:10px; border-bottom:1px solid var(--line); padding-bottom:12px; margin-bottom:14px;">
            <i data-lucide="user-minus" style="width:20px;height:20px;color:var(--accent);"></i>
            <h3 style="margin:0; flex:1;">Offboard ${esc(p.name)}: who takes over?</h3>
            <button class="btn tiny soft" onclick="OL.offboardCancel()">Cancel</button>
        </div>
        <div class="tiny muted" style="margin-bottom:10px;">${esc(p.name)} still has ${p.rows.length} item${p.rows.length === 1 ? '' : 's'}. Pick a new assignee for each one. Nothing changes until you press Reassign and offboard.</div>
        <div style="display:flex; align-items:center; gap:8px; margin-bottom:10px;">
            <span class="tiny bold">Give everything to</span>
            <select class="modal-input tiny" style="width:260px;" onchange="OL.offboardAll(this.value)"><option value="">Choose...</option>${p.options.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select>
        </div>
        <div style="border:1px solid var(--line); border-radius:8px; overflow:hidden;">
            <div style="display:grid; grid-template-columns: minmax(0,3fr) minmax(0,1.4fr) minmax(0,1.6fr); gap:10px; padding:8px 12px; background:rgba(255,255,255,0.04); font-size:11px; font-weight:700; text-transform:uppercase;" class="muted"><span>Item</span><span>Project</span><span>New assignee</span></div>
            ${p.rows.map((r, i) => `
            <div style="display:grid; grid-template-columns: minmax(0,3fr) minmax(0,1.4fr) minmax(0,1.6fr); gap:10px; padding:8px 12px; align-items:center; border-top:1px solid var(--line); font-size:13px;">
                <span style="overflow:hidden; text-overflow:ellipsis;"><span class="pill tiny soft" style="margin-right:6px;">${esc(r.kind_label)}</span>${esc(r.label)}</span>
                <span class="muted" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(r.where)}</span>
                ${sel(i, p.choices[i])}
            </div>`).join('')}
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:16px;">
            <button class="btn tiny soft" onclick="OL.offboardCancel()">Cancel</button>
            <button class="btn tiny primary" style="font-weight:bold;" ${done ? '' : 'disabled'} onclick="OL.offboardConfirm().catch(e => alert('Could not offboard: ' + e.message))">Reassign and offboard</button>
        </div>`;
}

function setFlag(scope, memberId, on) {
    if (scope === 'sphynx') {
        const m = (state.master?.sphynxTeam || []).find((x) => x.id === memberId);
        if (!m) throw new Error('Team member not found');
        m.offboarded = !!on;
    } else {
        const m = (getActiveClient()?.projectData?.teamMembers || []).find((x) => x.id === memberId);
        if (!m) throw new Error('Team member not found');
        m.offboarded = !!on;
        if (on) m.isFollowUpContact = false;
    }
}

const rerender = (scope) => { if (scope === 'sphynx') OL.renderSphynxTeamPage?.(); else OL.renderTeamManager?.(); };

// The checkbox calls this. Ticking asks the questions; unticking just clears the flag.
OL.requestOffboard = async function(scope, memberId, on) {
    const list = scope === 'sphynx' ? (state.master?.sphynxTeam || []) : (getActiveClient()?.projectData?.teamMembers || []);
    const member = list.find((x) => x.id === memberId);
    if (!member) throw new Error('Team member not found');
    if (!on) {
        await updateAndSync(() => setFlag(scope, memberId, false), scope === 'sphynx' ? undefined : getActiveClient()?.id);
        return rerender(scope);
    }
    if (scope === 'sphynx') show('<div style="padding:24px;">Looking through every project for items assigned to ' + esc(member.name) + '...</div>');
    const rows = await gather(scope, member.name);
    if (!rows.length) {
        OL.closeModal();
        await updateAndSync(() => setFlag(scope, memberId, true), scope === 'sphynx' ? undefined : getActiveClient()?.id);
        return rerender(scope);
    }
    const options = optionsFor(scope, member.name);
    if (!options.length) {
        OL.closeModal();
        rerender(scope);
        throw new Error(`${member.name} still has ${rows.length} item${rows.length === 1 ? '' : 's'} and there is nobody else on the team to give them to`);
    }
    pending = { scope, memberId, name: member.name, rows, choices: rows.map(() => ''), options };
    show(tableHtml());
};

OL.offboardPick = function(i, value) { if (pending) { pending.choices[i] = value; show(tableHtml()); } };
OL.offboardAll = function(value) { if (pending && value) { pending.choices = pending.rows.map(() => value); show(tableHtml()); } };
OL.offboardCancel = function() { const scope = pending?.scope; pending = null; OL.closeModal(); if (scope) rerender(scope); };

OL.offboardConfirm = async function() {
    const p = pending;
    if (!p) throw new Error('Nothing to reassign');
    if (!p.rows.every((_, i) => p.choices[i])) throw new Error('Choose a new assignee for every item');
    const byClient = new Map();
    p.rows.forEach((r, i) => { (byClient.get(r.clientId) || byClient.set(r.clientId, []).get(r.clientId)).push([r, p.choices[i]]); });
    for (const [clientId, pairs] of byClient) {
        await updateAndSync(() => {
            pairs.forEach(([r, to]) => {
                if (r.kind === 'task') replaceName(r.ref, p.name, to);
                else if (r.kind === 'role') r.ref.memberName = to;
                else if (r.kind === 'followup') {
                    const target = (state.clients[clientId]?.projectData?.teamMembers || []).find((m) => m.name === to);
                    if (!target) throw new Error(`${to} was not found on this project`);
                    r.ref.isFollowUpContact = false;
                    target.isFollowUpContact = true;
                }
            });
        }, clientId);
    }
    await updateAndSync(() => setFlag(p.scope, p.memberId, true), p.scope === 'sphynx' ? undefined : getActiveClient()?.id);
    pending = null;
    OL.closeModal();
    rerender(p.scope);
};
