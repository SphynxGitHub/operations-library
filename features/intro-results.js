//======================= FEATURES / INTRO CALL RESULT =======================//
// The result of an introductory call, recorded on the lead's project: the outcome (same choices as the internal
// Preliminary Questionnaire's "Final Outcome") and, separately, whether a follow-up call is needed.
//   outcome White Glove      -> a "Scope project" task
//   follow-up call needed    -> a "Follow up with the lead" task for Anthony (due on the date given, else in 3 days)
// Nothing else is created or moved: the project stays where it is until a scoping sheet round exists.
// One function does the recording, so the form in the app and anything that feeds results in later use the same rules.

import { state, esc, updateAndSync, loadFullClient } from '../core/data.js';

export const INTRO_OUTCOMES = ['White Glove', 'Coaching', 'Courses / Templates', 'Free Resources', 'VA or Paraplanner', 'Not a Good Fit'];
const FOLLOW_UP_DEFAULT_DAYS = 3;

function followUpAssignee() {
    const team = state.master?.sphynxTeam || [];
    const m = team.find((x) => String(x.name || '').trim().toLowerCase() === 'anthony') || team.find((x) => String(x.name || '').trim().split(/\s+/)[0].toLowerCase() === 'anthony');
    if (!m) throw new Error('Anthony is not on the Sphynx team list, so the follow-up task could not be assigned to him.');
    return m.name;
}

// r: { outcome, followUp (boolean), followUpDate ('YYYY-MM-DD' or ''), source ('app' | ...), submissionId? }
export async function recordIntroResult(clientId, r) {
    if (!INTRO_OUTCOMES.includes(r?.outcome)) throw new Error('Choose the intro call outcome first.');
    if (r.followUpDate && !/^\d{4}-\d{2}-\d{2}$/.test(r.followUpDate)) throw new Error('The follow-up date is not a valid date.');
    const assignee = r.followUp ? followUpAssignee() : '';
    await loadFullClient(clientId);
    const client = state.clients?.[clientId];
    if (!client?.projectData) throw new Error('The project could not be loaded.');
    const made = [];
    let mutErr = null;
    await updateAndSync(() => {
        try {
            const rec = { outcome: r.outcome, followUp: !!r.followUp, followUpDate: r.followUpDate || '', recordedAt: new Date().toISOString(), source: r.source || 'app', submissionId: r.submissionId || '' };
            client.meta.introResult = rec;
            client.meta.introResultHistory = [...(client.meta.introResultHistory || []), rec];
            if (r.outcome === 'White Glove') {
                const t = window.OL.createLeadTaskFor(clientId, 'scope_project', { dueInDays: 2 });
                if (t) made.push('Scope project');
            }
            if (r.followUp) {
                const t = window.OL.createLeadTaskFor(clientId, 'follow_up_intro', { dueInDays: FOLLOW_UP_DEFAULT_DAYS });
                if (t) { t.assignee = assignee; if (r.followUpDate) t.dueDate = r.followUpDate; made.push('Follow-up'); }
            }
        } catch (e) { mutErr = e; }
    }, clientId);
    if (mutErr) throw mutErr;
    return made;
}

// The block shown on the lead strip of a project page.
export function introResultHtml(client) {
    const id = esc(client.id);
    const cur = client.meta?.introResult;
    const opt = (o) => `<option value="${esc(o)}" ${cur?.outcome === o ? 'selected' : ''}>${esc(o)}</option>`;
    const when = cur?.recordedAt ? new Date(cur.recordedAt).toLocaleDateString() : '';
    const qDone = client.projectData?.introQuestionnaire?.completedAt;
    return `<span style="display:inline-flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <button class="btn tiny primary" onclick="OL.openIntroQuestionnaire('${id}')">${qDone ? 'Open Preliminary Questionnaire' : 'Preliminary Questionnaire'}</button>
        <select id="ir-outcome-${id}" class="modal-input tiny" style="width:auto;" title="Intro call outcome">
            <option value="">Intro call outcome...</option>${INTRO_OUTCOMES.map(opt).join('')}
        </select>
        <label class="tiny" style="display:flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="ir-follow-${id}" ${cur?.followUp ? 'checked' : ''}> Follow-up call needed</label>
        <input type="date" id="ir-date-${id}" class="modal-input tiny" style="width:auto;" value="${esc(cur?.followUpDate || '')}" title="Follow up on (optional)">
        <button class="btn tiny soft" onclick="OL.recordIntroResultFromForm('${id}')">${cur ? 'Update result' : 'Record result'}</button>
        ${cur ? `<span class="tiny muted">Recorded ${esc(when)}: ${esc(cur.outcome)}${cur.followUp ? ', follow-up needed' : ''}</span>` : ''}
    </span>`;
}

window.OL = window.OL || {};
window.OL.recordIntroResultFromForm = async function (clientId) {
    const outcome = document.getElementById(`ir-outcome-${clientId}`)?.value || '';
    const followUp = !!document.getElementById(`ir-follow-${clientId}`)?.checked;
    const followUpDate = document.getElementById(`ir-date-${clientId}`)?.value || '';
    try {
        const made = await recordIntroResult(clientId, { outcome, followUp, followUpDate, source: 'app' });
        window.OL.showToast?.(made.length ? `Result recorded. Created: ${made.join(', ')}.` : 'Result recorded.');
        window.renderClientTaskManager?.();
    } catch (e) {
        window.OL.showToast?.(e.message || String(e));
        throw e;
    }
};
window.OL.recordIntroResult = recordIntroResult;
