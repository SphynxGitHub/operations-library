//======================= FEATURES / INTRO CALL QUESTIONNAIRE =======================//
// The internal Preliminary Questionnaire, in the app. Anthony fills it in during or just after an intro call. It is saved on
// the lead's project (projectData.introQuestionnaire) as he goes; "Save and record result" then records the outcome and the
// follow-up on the project through recordIntroResult (which creates the tasks). The call guide is the wording from the form.

import { state, db, esc, updateAndSync, getCurrentUserName, loadFullClient } from '../core/data.js';
import { INTRO_OUTCOMES, recordIntroResult } from './intro-results.js';

const SITUATIONS = ['I have questions / would like additional information', "I'd like to start preparing for a project", 'I need help troubleshooting a specific issue (example: Zap not working correctly)'];
const CLEAR_IDEA = ['Yes - I have a clear idea', 'No - I would like a review'];
const INVOLVEMENT = ['I want to be as hands-on as possible', 'I want to do some implementation or have my team do some implementation but be able to receive assistance as-needed', 'I want to have you implement and train me or my team on how to maintain', 'I want you to implement and maintain for me'];
const CRMS = ['Redtail', 'Wealthbox', 'Hubspot', 'Copper', 'Salesforce', 'Other'];
const FILLERS = ['Anthony Schorling', 'Arielle Minicozzi', 'Chad Rixse'];
const HEARD = ['Referred by someone', 'Mailchimp Experts', 'Zapier Experts', 'Website', 'Other'];
const YN = ['Yes', 'No'];

// The call guide, as written on the Jotform. Edit here to change what Anthony sees during the call.
const GUIDE = `
<p><b>Opening.</b> Thank them for their time. The purpose of the call is to decide whether we are a good fit. Confirm the information they gave when booking, ask a few questions about what they are looking for, then outline next steps. If we are not a good fit, point them to the right resource.</p>
<p><b>If it is already clear the lead is not a good fit for DIY</b> (little time, or they already have clarity on the scope), skip the note about templates.</p>
<p><b>Who we are.</b> A virtual automation consulting firm helping financial advisors and other service-based businesses set up and automate their technology, so they spend less time on data entry and admin and more time with clients.</p>
<p><b>Services, from most to least hands-on for us:</b></p>
<ul style="margin:0 0 8px 18px;padding:0;">
<li><b>Courses &amp; Templates</b>, for people with tech skills or the time to DIY. Includes the QuickStart projects, a templated done-for-you project. Most are $1,000 or less.</li>
<li><b>Automation Coaching</b>, for those who want to start on their own with some hand-holding. $300/hr, or blocks of 5 hours at $240/hr, as many or few hours as needed.</li>
<li><b>White Glove Automation</b>, our done-for-you service: we scope, build and automate. Priced per project by scope and complexity, and it begins with a paid Scoping Session that produces a custom proposal.</li>
</ul>
<p><b>Next steps by outcome.</b> Coaching: book a coaching call with Arielle or Chad. White Glove: they send the list of items to scope, and we return the initial proposal; we suggest working in stages of 3 to 5 items. No written workflows (under 80% followed as written): start with Chad to document workflows.</p>
<p><b>Final Outcome.</b> Default to Coaching if there are multiple options.</p>`;

const ids = (clientId) => esc(String(clientId));

function primaryContact(client) {
    const tm = client?.projectData?.teamMembers || [];
    return tm.find((m) => m && m.isPrimaryContact) || tm[0] || null;
}

// The booking form answers Calendly writes into the calendar event description ("Label: answer" runs, newlines or not).
const BOOKING_LABELS = ['Company Name', 'Website', 'Referral Source', 'Which best describes your situation?', 'Which topic(s) are you looking for help with?'];
const ANYTHING_ELSE = 'Is there anything else we should know?';
const BOOKING_END = /Need to make changes to this event\?/i;
export function parseBooking(desc) {
    const text = String(desc || '').replace(/<[^>]*>/g, ' ');
    if (!text.trim()) return {};
    const endAt = (() => { const m = text.search(BOOKING_END); return m === -1 ? text.length : m; })();
    const hits = BOOKING_LABELS.map((l) => ({ l, i: text.indexOf(l + ':'), len: l.length + 1 })).filter((h) => h.i !== -1 && h.i < endAt);
    // "Is there anything else we should know ...?": the wording after "should" can vary, so match the start of it
    const extra = text.slice(0, endAt).match(/Is there anything else we sho[^:]*:/i);
    if (extra) hits.push({ l: ANYTHING_ELSE, i: extra.index, len: extra[0].length });
    hits.sort((a, b) => a.i - b.i);
    const out = {};
    hits.forEach((h, n) => {
        const from = h.i + h.len, to = n + 1 < hits.length ? hits[n + 1].i : endAt;
        out[h.l] = text.slice(from, to).replace(/[ \t]*\r?\n[ \t]*/g, '\n').trim();
    });
    return out;
}
function bookingToAnswers(b) {
    const a = {};
    const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (b['Company Name']) a.company = b['Company Name'];
    if (b['Website']) a.website = b['Website'];
    if (b['Referral Source']) { a.referrer = b['Referral Source']; a.heard = 'Referred by someone'; }
    const sit = SITUATIONS.find((o) => norm(o) === norm(b['Which best describes your situation?']));
    if (sit) a.situation = sit;
    const topics = b['Which topic(s) are you looking for help with?'];
    if (b[ANYTHING_ELSE]) a.bookingExtra = b[ANYTHING_ELSE];
    if (topics) a.systems = topics.split('\n').map((t) => t.trim()).filter(Boolean).join(', ');
    return a;
}
// The intro-call event for this lead: the one opened from, else the latest linked event that looks like an intro call.
async function findIntroEvent(clientId, eventId) {
    if (eventId) {
        const { data, error } = await db.from('calendar_events').select('id, start, description').eq('id', eventId).maybeSingle();
        if (error) throw new Error('Could not read the calendar event: ' + error.message);
        return data || null;
    }
    const { data, error } = await db.from('calendar_events').select('id, start, description, title, call_type').eq('linked_client_id', clientId).order('start', { ascending: false }).limit(15);
    if (error) throw new Error('Could not look for the intro call event: ' + error.message);
    return (data || []).find((e) => /intro(ductory)?\s+(call|meeting)|discovery call/i.test(`${e.call_type || ''} ${e.title || ''} ${String(e.description || '').slice(0, 200)}`)) || null;
}

function prefill(client, saved, booking = {}) {
    const p = primaryContact(client);
    const parts = String(p?.name || client?.meta?.contact || '').trim().split(/\s+/);
    const me = String(getCurrentUserName() || '').trim().toLowerCase();
    const filler = FILLERS.find((f) => me && f.toLowerCase().split(' ')[0] === me.split(' ')[0]) || '';
    return {
        firstName: parts[0] || '', lastName: parts.slice(1).join(' '), email: p?.email || client?.meta?.email || '', company: client?.meta?.name || '',
        filler, heard: client?.meta?.leadSource === 'referral' ? 'Referred by someone' : client?.meta?.leadSource === 'mailchimp_brief' ? 'Mailchimp Experts' : client?.meta?.leadSource === 'zapier_expert' ? 'Zapier Experts' : '',
        referrer: client?.meta?.referredBy?.name || '',
        ...booking,
        ...(saved?.answers || {}),
    };
}

const sel = (key, label, options, v) => `<label class="iq-f"><span class="tiny muted">${esc(label)}</span>
    <select class="modal-input" data-iq="${key}" onchange="OL.introQSave(this)"><option value=""></option>${options.map((o) => `<option value="${esc(o)}" ${v === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
const txt = (key, label, v, type = 'text') => `<label class="iq-f"><span class="tiny muted">${esc(label)}</span>
    <input class="modal-input" type="${type}" data-iq="${key}" value="${esc(v || '')}" onchange="OL.introQSave(this)"></label>`;
const area = (key, label, v, rows = 3) => `<label class="iq-f"><span class="tiny muted">${esc(label)}</span>
    <textarea class="modal-input" rows="${rows}" data-iq="${key}" style="resize:vertical;" onchange="OL.introQSave(this)">${esc(v || '')}</textarea></label>`;
const head = (t) => `<div style="font-weight:700;font-size:13px;margin:18px 0 6px;padding-top:12px;border-top:1px solid var(--line);">${esc(t)}</div>`;

OL.openIntroQuestionnaire = async function (clientId, eventId) {
    await loadFullClient(clientId);
    const client = state.clients?.[clientId];
    if (!client?.projectData) throw new Error('The project could not be loaded.');
    const saved = client.projectData.introQuestionnaire || null;
    const evt = await findIntroEvent(clientId, eventId);
    const booked = parseBooking(evt?.description);
    const a = prefill(client, saved, bookingToAnswers(booked));
    if (evt?.start && !a.meetingDate) a.meetingDate = new Date(evt.start).toISOString().slice(0, 16);
    const bookedHtml = Object.keys(booked).length
        ? `<div class="tiny" style="border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-bottom:8px;line-height:1.5;"><div class="muted" style="margin-bottom:3px;">What they entered when booking</div>${[...BOOKING_LABELS, ANYTHING_ELSE].filter((l) => booked[l]).map((l) => `<div><b>${esc(l.replace(/:$/, ''))}</b> ${esc(booked[l].replace(/\n/g, ', '))}</div>`).join('')}</div>`
        : '';
    const done = saved?.completedAt ? `<span class="pill tiny" style="background:#2dd4bf22;color:#2dd4bf;">Recorded ${esc(new Date(saved.completedAt).toLocaleDateString())}</span>` : '';
    const html = `
    <style>.iq-f{display:flex;flex-direction:column;gap:3px;margin-bottom:10px;min-width:0}.iq-g{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 14px}</style>
    <div class="modal-head" style="display:flex;align-items:center;gap:10px;"><div class="modal-title-text">Intro call: ${esc(client.meta?.name || 'lead')}</div>${done}<div class="spacer" style="flex:1"></div>
        <button class="btn small soft" onclick="OL.closeModal()">Close</button></div>
    <div class="modal-body" style="width:100%;box-sizing:border-box;" id="iq-root" data-client="${ids(clientId)}" data-event="${ids(eventId || saved?.eventId || '')}">
      <div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:28px;align-items:start;">
        <div>
          <div class="iq-g">${txt('firstName', 'First name', a.firstName)}${txt('lastName', 'Last name', a.lastName)}${txt('email', 'Email', a.email, 'email')}${txt('company', 'Company', a.company)}${txt('website', 'Website', a.website)}
            ${txt('meetingDate', 'Meeting date and time', a.meetingDate || '', 'datetime-local')}${sel('filler', 'Form filler', FILLERS, a.filler)}${sel('crm', 'CRM', CRMS, a.crm)}${sel('heard', 'How did they hear about us?', HEARD, a.heard)}
            ${txt('referrer', "Referring person's name", a.referrer)}${sel('situation', 'Which best describes your situation?', SITUATIONS, a.situation)}</div>
          ${head('Confirm what they told us when booking')}
          ${bookedHtml}
          ${area('bookingExtra', 'Anything else we should know? (from the booking form)', a.bookingExtra, 2)}
          <div class="iq-g">${sel('infoCorrect', 'Does the booking information sound correct?', YN, a.infoCorrect)}</div>
          <div id="iq-fix-wrap" style="${a.infoCorrect === 'No' ? '' : 'display:none;'}">${area('infoFix', 'What needs to be fixed?', a.infoFix, 2)}</div>
          ${head('What they are looking for')}
          ${area('lookingFor', 'Tell me a bit more about what you are looking for', a.lookingFor)}
          ${area('systems', 'Which systems are you looking for help with?', a.systems, 2)}
          <div class="iq-g">${sel('changes', 'Planning changes to tech stack or processes in the next 6-12 months?', ['No', 'Yes'], a.changes)}${sel('clearIdea', 'Clear idea of what they want, or looking for a review?', CLEAR_IDEA, a.clearIdea)}</div>
          ${sel('involvement', 'Preference for how involved they want to be', INVOLVEMENT, a.involvement)}
          ${head('Workflows and scope')}
          <div class="iq-g">${sel('writtenWorkflows', 'Written workflows or SOPs followed as written at least 80% of the time?', YN, a.writtenWorkflows)}</div>
          ${area('workflowsExplain', 'Please explain', a.workflowsExplain, 2)}
          ${area('vision', 'Their vision for what they want to do', a.vision)}
          ${area('scopeOutline', 'Project scope outline', a.scopeOutline)}
          <div class="iq-g">${sel('goodNextStep', 'Does that feel like a good next step for you?', YN, a.goodNextStep)}</div>
          ${head('Result')}
          <div class="iq-g">${sel('outcome', 'Final outcome (default to Coaching if multiple options)', INTRO_OUTCOMES, a.outcome)}
            ${sel('followUp', 'Set a date to follow up and check in?', YN, a.followUp)}
            <label class="iq-f" id="iq-date-wrap" style="${a.followUp === 'Yes' ? '' : 'display:none;'}"><span class="tiny muted">Follow up on (blank = in 3 days)</span><input class="modal-input" type="date" data-iq="followUpDate" value="${esc(a.followUpDate || '')}" onchange="OL.introQSave(this)"></label></div>
          ${area('internalNotes', 'Internal notes', a.internalNotes, 5)}
          <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:12px;align-items:center;">
            <span class="tiny muted" id="iq-status">${saved?.updatedAt ? 'Saved ' + esc(new Date(saved.updatedAt).toLocaleTimeString()) : 'Answers save as you go'}</span>
            <button class="btn primary" onclick="OL.introQComplete()">Save and record result</button></div>
        </div>
        <div class="tiny" style="position:sticky;top:0;border:1px solid var(--line);border-radius:10px;padding:14px;line-height:1.5;max-height:75vh;overflow:auto;"><div style="font-weight:700;margin-bottom:6px;font-size:13px;">Call guide</div>${GUIDE}</div>
      </div>
    </div>`;
    OL.showOverlayModal(html, { wide: true });
};

function collect() {
    const out = {};
    document.querySelectorAll('#iq-root [data-iq]').forEach((el) => { out[el.getAttribute('data-iq')] = el.type === 'checkbox' ? el.checked : el.value; });
    return out;
}

async function persist(final) {
    const root = document.getElementById('iq-root');
    if (!root) throw new Error('The questionnaire is not open.');
    const clientId = root.dataset.client, eventId = root.dataset.event || '';
    const answers = collect();
    const client = state.clients?.[clientId];
    if (!client?.projectData) throw new Error('The project could not be loaded.');
    let mutErr = null;
    await updateAndSync(() => {
        try {
            const prev = client.projectData.introQuestionnaire || {};
            client.projectData.introQuestionnaire = { ...prev, answers, eventId: eventId || prev.eventId || '', updatedAt: new Date().toISOString(), updatedBy: getCurrentUserName() || '', ...(final ? { completedAt: new Date().toISOString() } : {}) };
        } catch (e) { mutErr = e; }
    }, clientId);
    if (mutErr) throw mutErr;
    const st = document.getElementById('iq-status'); if (st) st.textContent = 'Saved ' + new Date().toLocaleTimeString();
    return { clientId, answers };
}

window.OL.introQSave = async function (el) {
    if (el?.getAttribute?.('data-iq') === 'infoCorrect') { const w = document.getElementById('iq-fix-wrap'); if (w) w.style.display = el.value === 'No' ? '' : 'none'; }
    if (el?.getAttribute?.('data-iq') === 'followUp') { const w = document.getElementById('iq-date-wrap'); if (w) w.style.display = el.value === 'Yes' ? '' : 'none'; }
    try { await persist(false); }
    catch (e) { window.OL.showToast?.('Could not save the questionnaire: ' + (e.message || e)); throw e; }
};

window.OL.introQComplete = async function () {
    try {
        const { clientId, answers } = await persist(true);
        if (!answers.outcome) throw new Error('Choose the final outcome first.');
        const made = await recordIntroResult(clientId, { outcome: answers.outcome, followUp: answers.followUp === 'Yes', followUpDate: answers.followUpDate || '', source: 'questionnaire' });
        window.OL.showToast?.(made.length ? `Result recorded. Created: ${made.join(', ')}.` : 'Result recorded.');
        window.OL.closeModal?.();
        window.renderClientTaskManager?.();
    } catch (e) { window.OL.showToast?.(e.message || String(e)); throw e; }
};
