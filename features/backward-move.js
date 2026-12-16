//======================= FEATURES / BACKWARD MOVE PROMPT =======================//
// Shown whenever something moves backward (a resource back to In Process, a closed task reopened, a review marked
// Change requested). Asks what is changing, why, and, for "we caused it", the pattern behind it. When the move came
// from an email or a meeting recap, the answers are pre-filled from it and the quote is shown beside the form.
//
//   OL.openBackwardMovePrompt({
//       clientId, itemType, itemId, itemName, fromStatus, toStatus,
//       prefill: { what, whyCategory, askedBy, quote, date, sourceNoteId },
//       onSaved: (move) => {...}            // called after the move is saved; the caller then changes the status
//   })

import { esc, getCurrentUserName, state, db } from '../core/data.js';
import { saveNote } from '../core/captures.js';
import { WHY_CATEGORIES, PATTERN_TAGS, buildMovePrefill, validateMove, saveMove, REOPEN_REASONS, REOPEN_BILLING, validateReopen, reopenSummary, minorAdjustmentCounts } from '../core/status-moves.js';

let ctx = null;

// The people in the task assignee dropdown: the Sphynx team, this project's client team, and third parties.
function peopleOptions(clientId) {
    const client = state.clients?.[clientId];
    const group = (label, names) => {
        const list = [...new Set((names || []).map((n) => String(n || '').trim()).filter(Boolean))];
        return list.length ? `<optgroup label="${label}">${list.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</optgroup>` : '';
    };
    return group('Sphynx Team', (state.master?.sphynxTeam || []).map((m) => m.name))
        + group('Client Team', (client?.projectData?.teamMembers || []).map((m) => m.name))
        + group('Third-Party / Vendors', window.OL?.thirdPartyAssignees || []);
}
function appOptions(clientId) {
    const client = state.clients?.[clientId];
    const apps = [...(state.master?.apps || []), ...(client?.projectData?.localApps || [])].filter((a) => a && a.name);
    const seen = new Set();
    return apps.filter((a) => { const k = String(a.name).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; })
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .map((a) => `<option value="${esc(String(a.masterRefId || a.id))}::${esc(a.name)}">${esc(a.name)}</option>`).join('');
}

// The reopen form for a closed task: who asked, why, and the details each reason needs.
function paintReopen() {
    const f = ctx.form;
    const lbl = 'display:block;margin-bottom:6px;';
    const field = (label, inner) => `<div><label class="tiny bold uppercase muted" style="${lbl}">${label}</label>${inner}</div>`;
    const sel = (id, key, options, ph) => `<select id="${id}" class="modal-input" style="width:100%;box-sizing:border-box;" onchange="OL._bmSet('${key}', this.value, true)"><option value="">${ph}</option>${options}</select>`;
    const pick = (html, value) => html.replace(`value="${esc(value)}"`, `value="${esc(value)}" selected`);
    const text = (id, key, value, rows, ph) => `<textarea id="${id}" class="modal-input" rows="${rows}" placeholder="${esc(ph || '')}" style="width:100%;box-sizing:border-box;" oninput="OL._bmSet('${key}', this.value, true)">${esc(value || '')}</textarea>`;
    const check = (key, label, on) => `<label style="display:inline-flex !important;align-items:center;gap:8px;margin:0 !important;font-size:13px;cursor:pointer;"><input type="checkbox" style="width:auto !important;" ${on ? 'checked' : ''} onchange="OL._bmSet('${key}', this.checked)"> ${label}</label>`;
    const why = REOPEN_REASONS.map((c) => {
        const on = f.reason === c.key;
        return `<div onclick="OL._bmSet('reason','${c.key}')" style="display:flex;gap:12px;align-items:flex-start;padding:10px 14px;border:1px solid ${on ? '#2dd4bf' : 'var(--line)'};background:${on ? 'rgba(45,212,191,.10)' : 'transparent'};border-radius:10px;cursor:pointer;">
            <span style="width:16px;height:16px;border-radius:50%;flex:none;margin-top:2px;box-sizing:border-box;border:${on ? '5px solid #2dd4bf' : '2px solid #5b6b86'};"></span>
            <div><div style="font-weight:600;font-size:13.5px;">${esc(c.label)}</div><div class="muted" style="font-size:12.5px;">${esc(c.hint)}</div></div></div>`;
    }).join('');
    const apps = appOptions(ctx.clientId);
    let extra = '';
    if (f.reason === 'fix_error') {
        extra = field('Cause', text('bm-cause', 'cause', f.cause, 3, 'What went wrong?'))
            + field('App', pick(sel('bm-app', 'app', apps, 'Choose an app'), f.app))
            + check('promote', 'Promote to Common Error', f.promote);
    } else if (f.reason === 'technical_limitation') {
        extra = check('promote', 'Promote to limitation', f.promote)
            + (f.promote ? field('App', pick(sel('bm-app', 'app', apps, 'Choose an app'), f.app)) + field('The limitation', text('bm-limitation', 'limitation', f.limitation, 3, 'What can the app not do?')) : '');
    } else if (f.reason === 'client_clarification' || f.reason === 'minor_adjustment' || f.reason === 'major_adjustment') {
        extra = field('What is changing', text('bm-what', 'what', f.what, 3, ''));
        if (f.reason === 'minor_adjustment') {
            const pd = state.clients?.[ctx.clientId]?.projectData || {};
            const tasks = pd.clientTasks || [], resources = pd.resources || pd.localResources || [];
            const isRes = ctx.itemType === 'resource';
            const c = minorAdjustmentCounts(isRes ? resources : tasks, ctx.itemId, isRes ? tasks : resources);
            const noun = isRes ? 'resource' : 'task';
            extra += `<div class="tiny muted">Minor adjustments so far: ${c.task} on this ${noun}, ${c.project} on this project. This one will be number ${c.task + 1} on the ${noun} and ${c.project + 1} on the project.</div>`;
        } else if (f.reason === 'major_adjustment') {
            extra += field('Billing', `<select id="bm-billing" class="modal-input" style="width:100%;box-sizing:border-box;" onchange="OL._bmSet('billing', this.value, true)"><option value="">Choose how this is billed</option>${REOPEN_BILLING.map((b) => `<option value="${b.key}" ${f.billing === b.key ? 'selected' : ''}>${esc(b.label)}</option>`).join('')}</select>`);
            const al = window.OL?.allowanceInfo ? window.OL.allowanceInfo(ctx.clientId) : null;
            if (al) {
                const spent = al.expired || al.leftHours <= 0;
                extra += `<div class="tiny ${spent ? '' : 'muted'}" style="${spent ? 'color:#f5b942;' : ''}">Tweak allowance: ${al.usedHours.toFixed(1)} of ${al.totalHours.toFixed(1)} h used${al.expired ? ' (expired)' : `, ${Math.max(0, al.leftHours).toFixed(1)} h left`}.${spent ? ' It is used up, so this change needs an estimate.' : ''}</div>`;
            } else extra += `<div class="tiny muted">No approved round with a tweak allowance on this project yet.</div>`;
        }
    }
    const html = `
    <div class="modal-head">
        <div class="modal-title-text"><i data-lucide="undo-2" style="width:16px;height:16px;vertical-align:sub;margin-right:6px;"></i>${ctx.itemType === 'task' ? 'Reopen' : 'Move back'}: ${esc(ctx.itemName || '')}</div>
        <button class="btn small soft" onclick="OL.closeModal()">✕</button>
    </div>
    <div class="modal-body" style="width:100%;box-sizing:border-box;">
        <div class="muted" style="font-size:13px;margin-bottom:14px;">${esc(ctx.fromStatus || '')}${ctx.fromStatus && ctx.toStatus ? ' → ' : ''}<b>${esc(ctx.toStatus || '')}</b></div>
        <div style="display:flex;flex-direction:column;gap:14px;">
            ${field('Who asked', pick(sel('bm-asked', 'askedBy', peopleOptions(ctx.clientId), 'Choose who asked'), f.askedBy))}
            ${field('Why', `<div style="display:flex;flex-direction:column;gap:8px;">${why}</div>`)}
            ${extra}
        </div>
        <div id="bm-problems" class="tiny" style="color:#f87171;margin-top:12px;min-height:16px;"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
            <button class="btn soft" onclick="OL.closeModal()">Cancel</button>
            <button class="btn primary" onclick="OL._bmSave()">${ctx.itemType === 'task' ? 'Reopen' : 'Move back'} and save note</button>
        </div>
    </div>`;
    if (document.querySelector('.modal-box.modal-wide')) document.querySelector('.modal-box.modal-wide').innerHTML = html;
    else OL.showOverlayModal(html, { wide: true });
    if (window.lucide) window.lucide.createIcons();
}

function paint() {
    if (ctx.reopen) return paintReopen();
    const p = ctx.form;
    const why = WHY_CATEGORIES.map((c) => {
        const on = p.whyCategory === c.key;
        return `<div onclick="OL._bmSet('whyCategory','${c.key}')" style="display:flex;gap:12px;align-items:flex-start;padding:11px 14px;border:1px solid ${on ? '#2dd4bf' : 'var(--line)'};background:${on ? 'rgba(45,212,191,.10)' : 'transparent'};border-radius:10px;cursor:pointer;">
            <span style="width:16px;height:16px;border-radius:50%;flex:none;margin-top:2px;box-sizing:border-box;border:${on ? '5px solid #2dd4bf' : '2px solid #5b6b86'};"></span>
            <div><div style="font-weight:600;font-size:13.5px;">${esc(c.label)}</div><div class="muted" style="font-size:12.5px;">${esc(c.hint)}</div></div>
        </div>`;
    }).join('');
    const tags = p.whyCategory === 'we_caused_it' ? `
        <div>
            <label class="tiny bold uppercase muted" style="display:block;margin-bottom:6px;">Pattern</label>
            <div style="display:flex;flex-wrap:wrap;gap:6px;">${PATTERN_TAGS.map((t) =>
                `<span class="pill tiny ${p.patternTag === t ? '' : 'soft'}" onclick="OL._bmSet('patternTag','${esc(t).replace(/'/g, '&#39;')}')" style="${p.patternTag === t ? 'background:rgba(45,212,191,.14);color:#2dd4bf;' : ''}">${esc(t)}</span>`).join('')}</div>
        </div>` : '';
    const source = p.quote ? `
        <div style="flex:.8;min-width:0;display:flex;flex-direction:column;gap:8px;">
            <label class="tiny bold uppercase muted">From the ${esc(ctx.sourceLabel)}</label>
            <div style="border:1px solid var(--line);border-radius:10px;padding:12px 14px;font-style:italic;font-size:13.5px;line-height:1.6;">"${esc(p.quote)}"</div>
            <div class="tiny muted">${p.askedBy ? `Asked by ${esc(p.askedBy)}` : ''}${p.askedBy && p.date ? ' · ' : ''}${esc(p.date || '')}</div>
            <div class="tiny muted">The fields on the left were filled in from this. Change anything that is wrong.</div>
        </div>` : '';
    const html = `
    <div class="modal-head">
        <div class="modal-title-text"><i data-lucide="undo-2" style="width:16px;height:16px;vertical-align:sub;margin-right:6px;"></i>Move back: ${esc(ctx.itemName || '')}</div>
        <button class="btn small soft" onclick="OL.closeModal()">✕</button>
    </div>
    <div class="modal-body" style="width:100%;box-sizing:border-box;">
        <div class="muted" style="font-size:13px;margin-bottom:14px;">${esc(ctx.fromStatus || '')}${ctx.fromStatus && ctx.toStatus ? ' → ' : ''}<b>${esc(ctx.toStatus || '')}</b></div>
        <div style="display:flex;gap:24px;align-items:flex-start;">
            <div style="flex:1.2;min-width:0;display:flex;flex-direction:column;gap:14px;">
                <div>
                    <label class="tiny bold uppercase muted" style="display:block;margin-bottom:6px;">What is changing</label>
                    <textarea id="bm-what" class="modal-input" rows="3" style="width:100%;box-sizing:border-box;" oninput="OL._bmSet('what', this.value, true)">${esc(p.what)}</textarea>
                </div>
                <div>
                    <label class="tiny bold uppercase muted" style="display:block;margin-bottom:6px;">Why</label>
                    <div style="display:flex;flex-direction:column;gap:8px;">${why}</div>
                </div>
                ${tags}
                <div>
                    <label class="tiny bold uppercase muted" style="display:block;margin-bottom:6px;">Who asked</label>
                    <input id="bm-asked" class="modal-input" style="width:100%;box-sizing:border-box;" value="${esc(p.askedBy)}" oninput="OL._bmSet('askedBy', this.value, true)">
                </div>
            </div>
            ${source}
        </div>
        <div id="bm-problems" class="tiny" style="color:#f87171;margin-top:12px;min-height:16px;"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
            <button class="btn soft" onclick="OL.closeModal()">Cancel</button>
            <button class="btn primary" onclick="OL._bmSave()">Move back and save note</button>
        </div>
    </div>`;
    if (document.querySelector('.modal-box.modal-wide')) document.querySelector('.modal-box.modal-wide').innerHTML = html;
    else OL.showOverlayModal(html, { wide: true });
    if (window.lucide) window.lucide.createIcons();
}

export function openBackwardMovePrompt(opts = {}) {
    ctx = {
        clientId: opts.clientId, itemType: opts.itemType || 'resource', itemId: opts.itemId, itemName: opts.itemName,
        fromStatus: opts.fromStatus, toStatus: opts.toStatus, onSaved: opts.onSaved,
        sourceLabel: opts.sourceLabel || 'email', form: buildMovePrefill(opts.prefill || {}),
        reopen: !!opts.reopen,
    };
    if (ctx.reopen) ctx.form = { askedBy: (opts.prefill || {}).askedBy || '', reason: '', what: '', cause: '', app: '', promote: false, limitation: '', billing: '' };
    paint();
}

// text fields update in place (no repaint, so typing keeps its place); choices repaint to show the selection.
export function _bmSet(key, value, quiet) {
    if (!ctx) return;
    ctx.form[key] = value;
    if (key === 'whyCategory' && value !== 'we_caused_it') ctx.form.patternTag = '';
    if (ctx.reopen && key === 'reason') ctx.form.promote = value === 'technical_limitation';   // limitations are added by default; untick to skip
    if (!quiet) paint();
}

// Promotes a reopened task's error or limitation into the Intel Library. Throws if it could not be saved.
async function promoteToIntel(f, kind) {
    const [appId, ...nameParts] = String(f.app).split('::');
    const appName = nameParts.join('::');
    const task = (state.clients?.[ctx.clientId]?.projectData?.clientTasks || []).find((t) => String(t.id) === String(ctx.itemId));
    const taskTitle = task ? (task.title || task.name || '') : ctx.itemName || '';
    const text = String(kind === 'common_error' ? f.cause : f.limitation).trim();
    const row = {
        kind, title: text.split('\n')[0].slice(0, 120), details: `${text}\n\nFrom reopening the task "${taskTitle}".`, how_to_avoid: null,
        apps: [{ id: appId && appId !== appName ? appId : null, name: appName }],
        source_type: 'task', source_id: String(ctx.itemId), created_by: getCurrentUserName?.() || 'Sphynx Team',
    };
    const { data, error } = await db.from('intel_entries').insert(row).select('id');
    if (error) throw new Error(`Could not add this to the Intel Library: ${error.message}`);
    if (!data || !data.length) throw new Error('Could not add this to the Intel Library (you may not have permission).');
    if (window.OL?.intelState) window.OL.intelState.loaded = false;   // reload next time it is opened
}

async function saveReopen() {
    const f = ctx.form;
    const problems = validateReopen(f);
    const box = document.getElementById('bm-problems');
    if (problems.length) { if (box) box.textContent = problems.join(' '); return; }
    const btn = document.querySelector('.modal-body .btn.primary');
    if (btn) btn.disabled = true;
    try {
        let promoted = '';
        if (f.reason === 'fix_error' && f.promote) { await promoteToIntel(f, 'common_error'); promoted = 'Common Error'; }
        if (f.reason === 'technical_limitation' && f.promote) { await promoteToIntel(f, 'gotcha'); promoted = 'limitation'; }
        const what = reopenSummary(f);
        const move = await saveMove({
            clientId: ctx.clientId, itemType: ctx.itemType, itemId: ctx.itemId, fromStatus: ctx.fromStatus, toStatus: ctx.toStatus,
            what, whyCategory: f.reason, patternTag: '', askedBy: f.askedBy, movedBy: getCurrentUserName?.(),
        });
        if (!move) console.warn('The reopen was not recorded in the move history.');
        // A resource has no task note of its own, so the reason is pinned to it (shown under Key changes on the resource).
        if (ctx.itemType === 'resource') {
            const billing = f.billing === 'tweak_allowance' ? ' Billing: tweak allowance.' : f.billing === 'needs_estimate' ? ' Billing: needs an estimate.' : '';
            const res = await saveNote({ clientId: ctx.clientId, resourceId: String(ctx.itemId), author: getCurrentUserName?.(), type: 'system', visibility: 'team', sourceKind: 'manual',
                body: `Moved back to ${ctx.toStatus} at the request of ${f.askedBy}: ${what}.${billing}${promoted ? ` Added to the Intel Library as a ${promoted}.` : ''}` });
            if (!res.note) throw new Error('The reason could not be saved on the resource, so it was not moved back. Try again.');
        }
        const done = ctx.onSaved;
        const saved = { what, why_category: f.reason, pattern_tag: '', asked_by: f.askedBy, reopen: { ...f, promoted } };
        ctx = null;
        OL.closeModal();
        if (typeof done === 'function') done(saved);
    } catch (e) {
        if (btn) btn.disabled = false;
        if (box) box.textContent = e.message;
        throw e;
    }
}

export async function _bmSave() {
    if (!ctx) return;
    if (ctx.reopen) return saveReopen();
    const problems = validateMove(ctx.form);
    const box = document.getElementById('bm-problems');
    if (problems.length) { if (box) box.textContent = problems.join(' '); return; }
    const move = await saveMove({
        clientId: ctx.clientId, itemType: ctx.itemType, itemId: ctx.itemId, fromStatus: ctx.fromStatus, toStatus: ctx.toStatus,
        what: ctx.form.what, whyCategory: ctx.form.whyCategory, patternTag: ctx.form.patternTag, askedBy: ctx.form.askedBy,
        sourceNoteId: ctx.form.sourceNoteId, movedBy: getCurrentUserName?.(),
    });
    // A failed save (table missing) must not trap the person: the move still goes ahead, with a warning.
    if (!move) console.warn('The move was not recorded in the history.');
    const done = ctx.onSaved;
    const saved = move || { what: ctx.form.what, why_category: ctx.form.whyCategory, pattern_tag: ctx.form.patternTag };
    ctx = null;
    OL.closeModal();
    if (typeof done === 'function') done(saved);
}

window.OL = window.OL || {};
Object.assign(window.OL, { openBackwardMovePrompt, _bmSet, _bmSave });
