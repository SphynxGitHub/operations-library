//======================= FEATURES / INTRO CALL QUESTIONNAIRE =======================//
// The internal Preliminary Questionnaire, in the app. Anthony fills it in during or just after an intro call. It is saved on
// the lead's project (projectData.introQuestionnaire) as he goes; "Save and record result" then records the outcome and the
// follow-up on the project through recordIntroResult (which creates the tasks). The call guide is the wording from the form.

import { state, db, esc, updateAndSync, getCurrentUserName, loadFullClient } from '../core/data.js';
import { INTRO_OUTCOMES, recordIntroResult } from './intro-results.js';

const SITUATIONS = ['I have questions / would like additional information', "I'd like to start preparing for a project", 'I need help troubleshooting a specific issue (example: Zap not working correctly)'];
const INVOLVEMENT = ['I want to be as hands-on as possible', 'I want to do some implementation or have my team do some implementation but be able to receive assistance as-needed', 'I want to have you implement and train me or my team on how to maintain', 'I want you to implement and maintain for me'];
const FILLERS = ['Anthony Schorling', 'Arielle Minicozzi', 'Chad Rixse'];
const HEARD = ['Referred by someone', 'Mailchimp Experts', 'Zapier Experts', 'Website', 'Other'];
const YN = ['Yes', 'No'];
const ACTUAL_REQUESTS = ['Process Development', 'Service Development', 'Virtual Assisting', 'Compliance', 'IT', 'Security', "A system we don't work in", 'Other'];
// Recommended referral partner per request type, to fill in later: { 'Compliance': 'Partner name', ... }. Until a name is set the
// script tells Anthony there is no partner yet for that type.
const PARTNERS = {};

// The call guide, as written on the Jotform. Edit here to change what Anthony sees during the call.
const GUIDE = `
<p><b>Opening.</b> Thank them for their time. The purpose of the call is to decide whether we are a good fit. Confirm the information they gave when booking, ask a few questions about what they are looking for, then outline next steps. If we are not a good fit, point them to the right resource.</p>
<p><b>If it is already clear the lead is not a good fit for DIY</b> (little time, or they already have clarity on the scope), skip the note about templates.</p>
<p><b>Who we are.</b> A virtual automation consulting firm helping financial advisors and other service-based businesses set up and automate their technology, so they spend less time on data entry and admin and more time with clients.</p>
<p><b>Next steps by outcome.</b> Coaching: book a coaching call with Arielle or Chad. White Glove: they send the list of items to scope, and we return the initial proposal; we suggest working in stages of 3 to 5 items. No written workflows (under 80% followed as written): start with Chad to document workflows.</p>
<p><b>Final Outcome.</b> Default to Coaching if there are multiple options.</p>`;


// The call script. It adapts to the situation they picked when booking and to how much they told us. Anthony's own opener is
// kept as he says it. Bracketed text is filled from the booking answers; empty ones are left out rather than shown blank.
const clip = (t, n = 220) => { const x = String(t || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '...' : x; };
function chadOnCall(evt) { return eventAssignees(evt).some((n) => /chad/i.test(n)); }
// Arielle is assumed to be on the call until the internal attendees say otherwise
function arielleOnCall(evt) { const l = eventAssignees(evt); return !l.length || l.some((n) => /arielle/i.test(n)); }

// Inline answer controls inside the script. They carry data-iq like the form fields, so they save with the rest, and the
// script re-renders on each change to show or hide the next piece (same idea as Jotform conditional logic).
const ESTIMATES = [
    ['adhoc', 'Ad-hoc hourly troubleshooting', '$350/hr, starting with one coaching session'],
    ['small', 'Small, defined-scope project', '1 hour at $350 = $350'],
    ['documented', 'Workflows documented', '3 hours, $1,000 (a small discount on $1,050)'],
    ['undocumented', 'Workflows not documented', '6 hours, $2,000 (a small discount on $2,100)']];
// A small, clearly defined troubleshooting call that we can help with and that has no other areas: ad-hoc hourly, no estimate questions
export const quickTroubleshoot = (a) => /troubleshoot/i.test(a.situation || '') && a.canAssist === 'Yes' && a.otherAreas === 'No';
// Documented and confident, or documented, not confident and not wanting help: ask about their vision before the estimate
export const needsVision = (a) => a.writtenWorkflows === 'Yes' && (a.processConfident === 'Yes' || (a.processConfident === 'No' && a.wantsProcessHelp === 'No'));
// A clear vision on a documented path leads to one more question: is it a small-scope project
export const needsSmallScope = (a) => needsVision(a) && a.visionClarity === 'Clearly-defined vision';
const VISION_OPTS = ['Clearly-defined vision', 'Looking for feedback on areas of opportunity'];
function suggestEstimate(a) {
    if (quickTroubleshoot(a)) return 'adhoc';
    if (needsVision(a) && !a.visionClarity) return '';
    if (needsSmallScope(a)) return a.smallScope === 'Yes' ? 'small' : a.smallScope === 'No' ? 'documented' : '';
    // Documented and confident = 3 hours. Not documented, or not confident and wanting help = 6 hours.
    // Not written down, not confident and no help wanted: no estimate, they finish documenting first.
    if (a.writtenWorkflows === 'Yes') return (a.processConfident === 'No' && a.wantsProcessHelp === 'Yes') ? 'undocumented' : 'documented';
    if (a.writtenWorkflows === 'No') return (a.processConfident === 'No' && a.wantsProcessHelp === 'No') ? '' : 'undocumented';
    return '';
}
const inlineSel = (key, label, opts, v) => `<label style="display:flex;flex-direction:column;gap:3px;margin:6px 0;"><span class="muted">${esc(label)}</span>
    <select class="modal-input" data-iq="${key}" onchange="OL.introQSave(this)"><option value=""></option>${opts.map((o) => { const [val, text] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(val)}"${v === val ? ' selected' : ''}>${esc(text)}</option>`; }).join('')}</select></label>`;
export function scriptSteps(a, evt) {
    const sit = a.situation || '';
    const topics = clip(a.systems), extra = clip(a.bookingExtra), company = clip(a.company, 60);
    const amount = (topics ? 1 : 0) + (extra ? 1 : 0) + ((topics + extra).length > 140 ? 1 : 0); // 0 none, 1 a little, 2+ a lot
    const withMe = (() => {
        const ar = arielleOnCall(evt), ch = chadOnCall(evt);
        if (ar && ch) return 'With me on the call today is our founder and CEO, Arielle, and our automation specialist, Chad.';
        if (ar) return 'With me on the call today is our founder and CEO, Arielle.';
        if (ch) return 'With me on the call today is our automation specialist, Chad.';
        return '';
    })();
    const say = (t) => `<p style="margin:0 0 6px;padding-left:8px;border-left:2px solid var(--line);">${t}</p>`;
    const h = (t) => `<div style="font-weight:700;margin:12px 0 4px;">${esc(t)}</div>`;
    const note = (t) => `<p class="muted" style="margin:0 0 6px;">${t}</p>`;
    const rawExtra = String(a.bookingExtra || '').replace(/\s+/g, ' ').trim();
    const longExtra = rawExtra.length > 160 || (rawExtra.match(/[.!?](\s|$)/g) || []).length > 2;
    let ref;
    if (longExtra) {
        // They wrote a lot: do not read the situation and topics back, just say what they asked for help with, in Anthony's words
        ref = [say('"When you booked, you mentioned you were looking for help with [say it back in a sentence]."'), note('They wrote: ' + esc(rawExtra))];
    } else if (!sit && !topics && !extra) {
        ref = [note('They did not answer the booking questions, so skip the recap.'), say('"I don\'t have much on what brought you to book, so I\'d love to start there. What made you want to talk with us, and what are you hoping to get out of today?"')];
    } else if (/question|additional information/i.test(sit)) {
        ref = [say(`"When you booked, you said you were looking for additional information${topics ? ` about <b>${esc(topics)}</b>` : ''}${extra ? ` and mentioned <b>${esc(extra)}</b>` : ''}."`)];
    } else if (/troubleshoot/i.test(sit)) {
        ref = [say(`"When you booked, you said you needed help troubleshooting${topics ? ` <b>${esc(topics)}</b>` : ' something'}${extra ? `, and mentioned <b>${esc(extra)}</b>` : ''}."`)];
    } else if (/preparing for a project/i.test(sit)) {
        ref = [say(`"When you booked, you said you want to start preparing for a project${topics ? ` involving <b>${esc(topics)}</b>` : ''}${extra ? `, and mentioned <b>${esc(extra)}</b>` : ''}."`)];
    } else {
        ref = [say(`"When you booked, you mentioned${topics ? ` <b>${esc(topics)}</b>` : ' what you were looking for'}${extra ? ` and <b>${esc(extra)}</b>` : ''}."`)];
    }
    const lead = longExtra ? note('They wrote a lot, so give the gist in your own words instead of reading it all back.') : amount >= 2
        ? note('They gave a lot of detail. Say it back briefly, then skip ahead to what they have tried, and do not re-ask what they already told us.')
        : amount === 1 ? note('They gave a little. Say it back, then ask them to fill in the rest.') : '';
    const invite = /troubleshoot/i.test(sit)
        ? '"Can you tell me more about the issue you\'re experiencing vs. what you\'re wanting to happen?"'
        : /preparing for a project/i.test(sit)
            ? '"I\'d love to hear a little more information about your vision."'
            : /question|additional information/i.test(sit)
                ? '"I\'d love to know how I can provide more information and answer your questions."'
                : '"I\'d love to hear a little more detail about what you\'re looking for."';
    const ask = /troubleshoot/i.test(sit)
        ? ['"Was it working before and now it\'s giving you an error, or have you not been able to get it to work yet?"', '"What have you tried so far and where are you getting stuck?"', '"Have you made any recent changes that may have caused or contributed to the issue?"']
        : /preparing for a project/i.test(sit)
            ? ['"What would a good result look like for you, and what is driving the timing?"', '"What have you tried or put in place so far, and where are you getting stuck?"']
            : ['"What have you tried so far, and where are you getting stuck?"', '"What would be most helpful to walk away with today?"'];
    const proj = /preparing for a project/i.test(sit);
    let n = 1; const H = (t) => h((n++) + '. ' + t);
    const steps = [];
    steps.push({ key: 'open', html: H('Open')
        + say('"Can you hear us ok?" Wait for a yes.')
        + say(`"Thanks so much for booking the time. I'm Anthony, project coordinator here at Sphynx.${withMe ? ' ' + withMe : ''}"`)
        + (chadOnCall(evt) ? '' : note('Chad is not marked as attending. Add him on the right if he joins.'))
        + H('Purpose') + say('"The purpose of this meeting is to make sure we are a good fit on both sides and to determine next steps."') });
    // For "questions / more information" calls, "can we assist" is only asked once they name other areas (in the other-areas step)
    const isQ = /question|additional information/i.test(sit);
    const ca = (isQ && a.otherAreas !== 'Yes') ? '' : a.canAssist;
    const partner = PARTNERS[a.actualRequest || ''] || '';
    const decline = ca !== 'No' ? '' : say('"Understood. What you\'re describing is not our area of expertise."')
        + (!a.actualRequest ? note('Choose what it is actually a request for on the right.')
            : partner ? say('"But we have a great referral for you, ' + esc(partner) + '. As soon as we hop off the call I\'ll send you a recap email including that information."')
                : note('No recommended partner is set yet for ' + esc(a.actualRequest) + '.') + say('"Unfortunately we don\'t yet have a partner for this particular area that we can refer you to, but if anyone comes our way we\'ll send their information to you."'));
const bookedHtml3 = H('What they booked for' + (company ? ' (' + company + ')' : '')) + lead + ref.join('') + say(invite) + (isQ ? '' : decline);
    const no0 = ca === 'No' && !isQ;
    const listenHtml = no0 ? '' : H('Listen, then ask clarifying questions like:') + ask.map(say).join('');
    steps.push({ key: 'booked', html: bookedHtml3 + listenHtml });
    const no = ca === 'No', hideOther = proj || (no && !isQ);
    steps.push({ key: 'other', hidden: hideOther, html: hideOther ? '' : H('Other areas') + say(isQ ? '"Now that we\'ve addressed your questions, are there any other areas you wanted us to look at as far as your workflows or automation?"' : '"Are there any other areas you wanted us to look at as far as your workflows or automation?"')
        + (a.otherAreas === 'Yes' ? say('"Can you tell me a little more detail about those other items?"') + note('Wait for their answer and write it on the right.')
            + (isQ ? (ca === 'No' ? decline : note('Does this sound like something we can assist with? Answer on the right.')) : '') : '') });
    const sug = suggestEstimate(a), chosen = ESTIMATES.find((e) => e[0] === (a.estimate || ''));
    steps.push({ key: 'estimate', hidden: no, html: no ? '' : quickTroubleshoot(a) ? H('Upfront estimate') + note('Suggested from the answers: Ad-hoc hourly troubleshooting.') + say('"Because this is a clearly-defined, small scope troubleshooting project, our recommendation is to do this as an ad-hoc hourly engagement. Arielle will meet with you over Zoom and help you do hands-on troubleshooting during the call. Our hourly rate is $350 and after that first call if it seems like more time is needed you\'ll have a clear idea and can discuss next steps at that time. When we wrap up I\'ll send you a recap email with the link to book a coaching session included."') : (() => {
        const wf = a.writtenWorkflows, finishFirst = wf === 'No' && a.processConfident === 'No' && a.wantsProcessHelp === 'No';
        return H('Upfront estimate')
            + say('"Thank you for that information. At a high level, it sounds like something we can assist you with. I have a few more questions for you and that\'ll give us an answer as far as the best next step."')
            + say('"What is the current state of your workflows and standard operating procedures? Are they written down and documented in a way that you follow consistently?"')
            + (wf === 'Yes' ? say('"Great! Can you tell me where they are currently stored?"') + say('"And do you feel confident in those processes as they stand, or are you looking for assistance improving them?"') : '')
            + (wf === 'No' ? say('"Ok, understood. Do you feel confident in your processes as they stand, even though they\'re not currently documented, or are you looking for assistance with process development in addition to documentation?"') : '')
            + (needsVision(a) ? say('"Do you have a clearly-defined vision for the project you want help implementing or are you looking for feedback on areas of opportunity?"') : '')
            + (needsSmallScope(a) ? say('"Would you say this is a small-scope project?"') : '')
            + (finishFirst ? say('"Given that information, our recommendation is to complete that project first and then come back to us. We need your documented workflows in order to review and suggest areas of opportunity and implement those recommendations. If you\'d like we can set a follow up date to touch base with you or we can leave the ball in your court and you can reach out when you\'re ready."') + note('No estimate for this path. Set a follow-up date on the next row if they want one.')
                : (sug ? note('Suggested from the answers: ' + esc(ESTIMATES.find((e) => e[0] === sug)[1]) + '.') : note(needsVision(a) && !a.visionClarity ? 'Ask the vision question first, then answer it on the right to get a suggestion.' : needsSmallScope(a) ? 'Ask whether it is a small-scope project, then answer it on the right to get a suggestion.' : 'Answer the questions on the right to get a suggestion.'))
                    + (chosen && (chosen[0] === 'documented' && a.visionClarity !== 'Clearly-defined vision') ? say('"Our process is broken into two stages, an Initial Planning stage and an Implementation stage. The Initial Planning stage is a one-time fee of $1,000 and covers reviewing your documented workflows for areas of opportunity and creating a Scoping Sheet that outlines each opportunity, a cost and a timeline for implementation."') + say('"The Implementation phase is a six-month engagement with the price based on the complexity of the project. We have three tiers: $600, $1,000 and $1,400 per month. Our vision is to implement the majority of your requests in months 1 through 3, and the remaining time is used for monitoring and making refinements if needed. After that initial six-month timeframe, you\'ll have the option to enroll in an Ongoing Maintenance plan for a 12-month term at the same rate, or move to self-maintenance at that point if you prefer."')
                    : chosen && chosen[0] === 'undocumented' ? say('"Our process is broken into two stages, an Initial Planning stage and an Implementation stage. The Initial Planning stage is a one-time fee of $2,000 and covers a series of 2 to 4 meetings with Chad to document and refine your workflows and processes. From there, Arielle will take those workflows and create a Scoping Sheet that outlines each opportunity, a cost and a timeline for implementation."') + say('"The Implementation phase is a six-month engagement with the price based on the complexity of the project. We have three tiers: $600, $1,000 and $1,400 per month. Our vision is to implement the majority of your requests in months 1 through 3, and the remaining time is used for monitoring and making refinements if needed. After that initial six-month timeframe, you\'ll have the option to enroll in an Ongoing Maintenance plan for a 12-month term at the same rate, or move to self-maintenance at that point if you prefer."')
                    : chosen && chosen[0] === 'small' ? say('"Since this is a pretty well-defined project, we\'ll start off with an initial fee of $350. That will cover discovery and creating a fully-detailed proposal and project needs list."') + say('"The Implementation phase is a six-month engagement with the price based on the complexity of the project. We have three tiers: $600, $1,000 and $1,400 per month. Our vision is to implement the majority of your requests in months 1 through 3, and the remaining time is used for monitoring and making refinements if needed. After that initial six-month timeframe, you\'ll have the option to enroll in an Ongoing Maintenance plan for a 12-month term at the same rate, or move to self-maintenance at that point if you prefer."')
                    : chosen ? say('"Based on what you\'ve told me, the first step is ' + esc(chosen[2]) + '. That covers workflow review, workflow creation and scoping time, and collecting API keys or workflow documents from you, and from there we\'ll know what the build looks like."') : note('Choose the estimate on the right to see the line.')));
    })() });
    const ff = a.writtenWorkflows === 'No' && a.processConfident === 'No' && a.wantsProcessHelp === 'No';
    steps.push({ key: 'close', hidden: no, html: no ? '' : ff ? note('No next-step question on this path. If they want a follow-up date, set it on the right, then go to Close out.') : H('Next step and close') + say('"Does that feel like a good next step for you?" Then agree who sends what and when.') });
    steps.push({ key: 'closeout', html: H('Close out')
        + say('"Before we wrap up, do you have any other questions we can answer?"')
        + note('If yes, answer them. If no:')
        + say('"Thank you so much for taking the time to meet with us. I\'ll send a recap email shortly."') });
    return steps;
}
function refreshScript(a, evt) {
    scriptSteps(a, evt).forEach((st) => {
        const box = document.getElementById('iq-sc-' + st.key), row = document.getElementById('iq-row-' + st.key);
        if (!box || !row) throw new Error('Script step missing from the page: ' + st.key);
        box.innerHTML = st.html; row.style.display = st.hidden ? 'none' : '';
    });
}

// Apps they use: pick from the master library. Picks are only held on the form while it is open. When the form is closed or
// recorded, OL.introQApplyApps adds the new picks to the project's Apps tab and removes the ones taken off that this form added.
const appIdList = (a) => String(a.appIds || '').split(',').map((x) => x.trim()).filter(Boolean);
function appChips(ids) {
    const apps = state.master?.apps || [];
    return ids.map((id) => { const m = apps.find((x) => String(x.id) === String(id)); return m
        ? `<span class="pill tiny" style="display:inline-flex;align-items:center;gap:6px;padding:3px 8px;">${esc(m.name)}<span style="cursor:pointer;opacity:.7;" onclick="OL.introQAppRemove('${esc(String(id))}')">&times;</span></span>` : ''; }).join(' ');
}
function appPickerHtml(a) {
    return `<div class="iq-f" style="margin-top:6px;"><span class="tiny muted">Apps they use (added to the project's Apps tab when you close)</span>
      <input type="hidden" data-iq="appIds" value="${esc(appIdList(a).join(','))}"><input type="hidden" data-iq="appsApplied" value="${esc(String(a.appsApplied !== undefined ? a.appsApplied : (a.appIds || '')))}">
      <div id="iq-app-chips" style="display:flex;flex-wrap:wrap;gap:6px;min-height:8px;">${appChips(appIdList(a))}</div>
      <div style="position:relative;"><input class="modal-input" id="iq-app-q" placeholder="Search the app library..." autocomplete="off" oninput="OL.introQAppSearch(this.value)" onfocus="OL.introQAppSearch(this.value)" onblur="setTimeout(()=>{const r=document.getElementById('iq-app-res');if(r)r.style.display='none';},150)">
        <div id="iq-app-res" style="display:none;position:absolute;left:0;right:0;top:100%;z-index:50;max-height:220px;overflow:auto;background:var(--panel,#1b1f27);border:1px solid var(--line);border-radius:8px;"></div></div></div>`;
}

// Internal attendees: who from the team was on the call. These tick boxes edit the calendar event's own assignees list (the
// same one the calendar uses), straight away, so the event is right for whatever reads it afterwards.
const eventAssignees = (evt) => (evt?.assignees?.length ? evt.assignees : (evt?.assignee ? [evt.assignee] : []));
function attendeesHtml(evt) {
    const team = (state.master?.sphynxTeam || []).filter((m) => m?.name);
    if (!evt?.id) return '<p class="tiny muted" style="margin:0;">No calendar event is linked to this call, so internal attendees cannot be set here.</p>';
    if (!team.length) return '<p class="tiny muted" style="margin:0;">The team roster is empty.</p>';
    const on = new Set(eventAssignees(evt));
    return `<div class="iq-f"><span class="tiny muted">Internal attendees (untick anyone who was not on the call)</span><div id="iq-att" style="display:flex;flex-direction:column;gap:4px;">${team.map((m) =>
        `<label style="display:flex;align-items:center;gap:8px;font-size:13px;"><input type="checkbox" data-name="${esc(m.name)}" ${on.has(m.name) ? 'checked' : ''} onchange="OL.introQAttendee(this)">${esc(m.name)}</label>`).join('')}</div></div>`;
}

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
        const { data, error } = await db.from('calendar_events').select('id, title, start, description, call_type, assignee, assignees, attendee_emails').eq('id', eventId).maybeSingle();
        if (error) throw new Error('Could not read the calendar event: ' + error.message);
        return data || null;
    }
    const { data, error } = await db.from('calendar_events').select('id, start, description, title, call_type, assignee, assignees, attendee_emails').eq('linked_client_id', clientId).order('start', { ascending: false }).limit(15);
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
    iqEvt = evt;
    const booked = parseBooking(evt?.description);
    const a = prefill(client, saved, bookingToAnswers(booked));
    if (evt?.start && !a.meetingDate) a.meetingDate = new Date(evt.start).toISOString().slice(0, 16);
    const done = saved?.completedAt ? `<span class="pill tiny" style="background:#2dd4bf22;color:#2dd4bf;">Recorded ${esc(new Date(saved.completedAt).toLocaleDateString())}</span>` : '';
    const isQ0 = /question|additional information/i.test(a.situation || '');
    const caHtml = `<div id="iq-ca"><div class="iq-g">${sel('canAssist', 'Does this sound like something we can assist with?', YN, a.canAssist)}</div>
        <div id="iq-actual-wrap" style="${a.canAssist === 'No' ? '' : 'display:none;'}"><div class="iq-g">${sel('actualRequest', 'This is actually a request for...', ACTUAL_REQUESTS, a.actualRequest)}</div></div></div>`;
    const right = {
        open: attendeesHtml(evt),
        booked: `<div id="iq-ca-slot-booked">${isQ0 ? '' : caHtml}</div>
            ${area('notesAnthony', "Anthony's notes", a.notesAnthony, 6)}
            ${area('notesArielle', "Arielle's notes", a.notesArielle, 6)}`,

        other: `<div class="iq-g">${sel('otherAreas', 'Any other areas they want us to look at?', YN, a.otherAreas)}</div>
            <div id="iq-other-wrap" style="${a.otherAreas === 'Yes' ? '' : 'display:none;'}">${area('otherAreasDetail', 'More detail on those other items', a.otherAreasDetail, 3)}</div>
            <div id="iq-ca-slot-other" style="${isQ0 && a.otherAreas === 'Yes' ? '' : 'display:none;'}">${isQ0 ? caHtml : ''}</div>`,
        closeout: `<div class="iq-g">${sel('outcome', 'Outcome (default to Coaching if multiple options)', INTRO_OUTCOMES, a.outcome)}</div>`,
        estimate: `<div id="iq-est-fields" style="${quickTroubleshoot(a) ? 'display:none;' : ''}"><div class="iq-g">${sel('writtenWorkflows', 'Workflows and SOPs written down and followed consistently?', YN, a.writtenWorkflows)}</div>
            <div id="iq-w-stored" style="${a.writtenWorkflows === 'Yes' ? '' : 'display:none;'}">${txt('workflowsStored', 'Where are they stored?', a.workflowsStored)}</div>
            <div id="iq-w-nodoc" style="${a.writtenWorkflows === 'Yes' || a.writtenWorkflows === 'No' ? '' : 'display:none;'}"><div class="iq-g">${sel('processConfident', 'Confident in their processes as they stand?', YN, a.processConfident)}</div>
              <div id="iq-w-help" style="${a.processConfident === 'No' ? '' : 'display:none;'}"><div class="iq-g">${sel('wantsProcessHelp', 'Looking for assistance with process development, in addition to documentation?', YN, a.wantsProcessHelp)}</div>
                <div id="iq-w-reason" style="${a.processConfident === 'No' && a.wantsProcessHelp === 'No' ? '' : 'display:none;'}"><div class="iq-g">${sel('noHelpReason', 'Reason', ['DIYing it', 'Already working with an outside consultant', 'Other'], a.noHelpReason)}</div></div></div></div>
            <div id="iq-w-vision" style="${needsVision(a) ? '' : 'display:none;'}"><div class="iq-g">${sel('visionClarity', 'Clearly-defined vision, or looking for feedback on areas of opportunity?', VISION_OPTS, a.visionClarity)}</div><div id="iq-w-small" style="${needsSmallScope(a) ? '' : 'display:none;'}"><div class="iq-g">${sel('smallScope', 'Small-scope project?', YN, a.smallScope)}</div></div></div>
            <div class="iq-g">${sel('changes', 'Planning changes to tech stack or processes in the next 6-12 months?', ['No', 'Yes'], a.changes)}</div>
            ${sel('involvement', 'Preference for how involved they want to be', INVOLVEMENT, a.involvement)}
            ${area('scopeOutline', 'Project scope outline', a.scopeOutline)}</div>
            ${inlineSel('estimate', 'Estimate to give', ESTIMATES.map((e) => [e[0], e[1] + ': ' + e[2]]), a.estimate || '')}`,
        close: `<div class="iq-g"><div id="iq-w-gns" style="${a.writtenWorkflows === 'No' && a.processConfident === 'No' && a.wantsProcessHelp === 'No' ? 'display:none;' : ''}">${sel('goodNextStep', 'Does that feel like a good next step for you?', YN, a.goodNextStep)}</div>
            ${sel('followUp', 'Set a date to follow up and check in?', YN, a.followUp)}
            <label class="iq-f" id="iq-date-wrap" style="${a.followUp === 'Yes' ? '' : 'display:none;'}"><span class="tiny muted">Follow up on (blank = in 3 days)</span><input class="modal-input" type="date" data-iq="followUpDate" value="${esc(a.followUpDate || '')}" onchange="OL.introQSave(this)"></label></div>
            ${area('internalNotes', 'Internal notes', a.internalNotes, 5)}`,
    };
    const rowsHtml = scriptSteps(a, evt).map((st) => `<div class="iq-row" id="iq-row-${st.key}" style="${st.hidden ? 'display:none;' : ''}"><div class="iq-sc" id="iq-sc-${st.key}">${st.html}</div><div>${right[st.key] || ''}</div></div>`).join('');
    const html = `
    <style>.iq-f{display:flex;flex-direction:column;gap:3px;margin-bottom:10px;min-width:0}.iq-g{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 14px}</style>
    <div class="modal-head" style="display:flex;align-items:center;gap:10px;"><div class="modal-title-text">Intro call: ${esc(client.meta?.name || 'lead')}</div>${done}<div class="spacer" style="flex:1"></div>
        <button class="btn small soft" onclick="OL.introQClose()">Close</button></div>
    <div class="modal-body" style="width:100%;box-sizing:border-box;" id="iq-root" data-client="${ids(clientId)}" data-event="${ids(eventId || saved?.eventId || '')}">
      <style>.iq-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px;align-items:start;padding:12px 0;border-top:1px solid var(--line)}.iq-sc{font-size:12.5px;line-height:1.5}</style>
      <details style="margin-bottom:10px;"><summary class="tiny muted" style="cursor:pointer;">Call guide</summary><div class="tiny" style="line-height:1.5;border:1px solid var(--line);border-radius:10px;padding:12px;margin-top:6px;">${GUIDE}</div></details>
      <div class="iq-g">${txt('firstName', 'First name', a.firstName)}${txt('lastName', 'Last name', a.lastName)}${txt('email', 'Email', a.email, 'email')}${txt('company', 'Company', a.company)}${txt('website', 'Website', a.website)}
        ${txt('meetingDate', 'Meeting date and time', a.meetingDate || '', 'datetime-local')}${sel('filler', 'Form filler', FILLERS, a.filler)}${sel('heard', 'How did they hear about us?', HEARD, a.heard)}
        ${txt('referrer', "Referring person's name", a.referrer)}${sel('situation', 'Which best describes your situation?', SITUATIONS, a.situation)}</div>
      ${area('systems', 'Which systems are you looking for help with?', a.systems, 2)}
      ${area('bookingExtra', 'Anything else we should know? (from the booking form)', a.bookingExtra, 2)}
      ${appPickerHtml(a)}
      ${rowsHtml}
      <div style="display:flex;gap:10px;justify-content:flex-end;margin-top:12px;align-items:center;">
        <span class="tiny muted" id="iq-status">${saved?.updatedAt ? 'Saved ' + esc(new Date(saved.updatedAt).toLocaleTimeString()) : 'Answers save as you go'}</span>
        <button class="btn primary" onclick="OL.introQComplete()">Save and record result</button></div>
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

window.OL.introQAppSearch = function (q) {
    const res = document.getElementById('iq-app-res'), hid = document.querySelector('#iq-root [data-iq="appIds"]');
    if (!res || !hid) throw new Error('The app picker is not open.');
    const have = new Set(appIdList({ appIds: hid.value }).map(String)), t = String(q || '').toLowerCase().trim();
    const list = (state.master?.apps || []).filter((x) => x?.name && !have.has(String(x.id)) && x.name.toLowerCase().includes(t))
        .sort((x, y) => x.name.localeCompare(y.name)).slice(0, 30);
    res.innerHTML = list.map((x) => `<div class="search-result-item" style="padding:7px 10px;cursor:pointer;font-size:13px;" onmousedown="OL.introQAppAdd('${esc(String(x.id))}')">${esc(x.name)}</div>`).join('')
        || '<div class="search-result-item muted" style="padding:7px 10px;">No matching apps.</div>';
    res.style.display = '';
};
window.OL.introQAppAdd = async function (appId) {
    try {
        const hid = document.querySelector('#iq-root [data-iq="appIds"]');
        if (!hid) throw new Error('The questionnaire is not open.');
        const master = (state.master?.apps || []).find((x) => String(x.id) === String(appId));
        if (!master) throw new Error('That app is not in the library.');
        const ids = appIdList({ appIds: hid.value }); if (!ids.includes(String(master.id))) ids.push(String(master.id));
        hid.value = ids.join(',');
        document.getElementById('iq-app-chips').innerHTML = appChips(ids);
        const q = document.getElementById('iq-app-q'); if (q) q.value = '';
        const res = document.getElementById('iq-app-res'); if (res) res.style.display = 'none';
        await window.OL.introQSave(hid);
    } catch (e) { window.OL.showToast?.('Could not add the app: ' + (e.message || e)); throw e; }
};
// Makes the project's Apps tab match the picks. Only apps this form added (the "applied" list) can be removed by it.
window.OL.introQApplyApps = async function () {
    const root = document.getElementById('iq-root');
    if (!root) return;
    const hid = root.querySelector('[data-iq="appIds"]'), done = root.querySelector('[data-iq="appsApplied"]');
    if (!hid || !done) throw new Error('The app picker is missing from the form.');
    const clientId = root.dataset.client, client = state.clients?.[clientId];
    if (!client?.projectData) throw new Error('The project could not be loaded.');
    const want = appIdList({ appIds: hid.value }).map(String), had = appIdList({ appIds: done.value }).map(String);
    const toAdd = want.filter((x) => !had.includes(x)), toRemove = had.filter((x) => !want.includes(x));
    if (!toAdd.length && !toRemove.length) return;
    if (toAdd.length && typeof window.OL.provisionMasterAppInto !== 'function') throw new Error('Adding apps is not available yet. Reload the page.');
    let mutErr = null;
    await updateAndSync(() => {
        try {
            const pd = client.projectData; if (!pd.localApps) pd.localApps = [];
            toAdd.forEach((id) => {
                const m = (state.master?.apps || []).find((x) => String(x.id) === id);
                if (!m) throw new Error('App ' + id + ' is no longer in the library.');
                if (!pd.localApps.some((x) => String(x.masterRefId) === id || x.name === m.name)) window.OL.provisionMasterAppInto(client, m);
            });
            if (toRemove.length) pd.localApps = pd.localApps.filter((x) => !toRemove.includes(String(x.masterRefId)));
        } catch (e) { mutErr = e; }
    }, clientId);
    if (mutErr) throw mutErr;
    done.value = want.join(',');
    await persist(false);
    window.OL.showToast?.(`Apps tab updated: ${toAdd.length} added, ${toRemove.length} removed`);
};
window.OL.introQClose = async function () {
    try { await window.OL.introQApplyApps(); }
    catch (e) { window.OL.showToast?.('Could not update the Apps tab: ' + (e.message || e)); throw e; }
    window.OL.closeModal();
};
window.OL.introQAppRemove = async function (appId) {
    const hid = document.querySelector('#iq-root [data-iq="appIds"]');
    if (!hid) throw new Error('The questionnaire is not open.');
    const ids = appIdList({ appIds: hid.value }).filter((x) => String(x) !== String(appId));
    hid.value = ids.join(',');
    document.getElementById('iq-app-chips').innerHTML = appChips(ids);
    await window.OL.introQSave(hid);
};

window.OL.introQAttendee = async function (box) {
    const name = box.getAttribute('data-name'), want = box.checked;
    try {
        if (!iqEvt?.id) throw new Error('No calendar event is linked to this call.');
        const cur = eventAssignees(iqEvt), next = want ? [...new Set([...cur, name])] : cur.filter((n) => n !== name);
        const { error } = await db.from('calendar_events').update({ assignees: next, assignee: next[0] || null }).eq('id', iqEvt.id);
        if (error) throw new Error(error.message);
        iqEvt.assignees = next; iqEvt.assignee = next[0] || null;
        [state.master?.googleCalendarEvents, window.OL._calendarGridEvents, window.OL._dashboardEventsCache].forEach((list) => {
            const e = (list || []).find((x) => x.id === iqEvt.id); if (e) { e.assignees = next; e.assignee = next[0] || null; }
        });
        refreshScript(collect(), iqEvt);
        window.OL.showToast?.(`${name} ${want ? 'added to' : 'removed from'} the call`);
    } catch (e) {
        box.checked = !want;
        window.OL.showToast?.('Could not update attendees: ' + (e.message || e));
        throw e;
    }
};

let iqEvt = null;
window.OL.introQSave = async function (el) {
    try {
        const cur = collect(), isQ = /question|additional information/i.test(cur.situation || '');
        const ca = document.getElementById('iq-ca'), sb = document.getElementById('iq-ca-slot-booked'), so = document.getElementById('iq-ca-slot-other');
        if (ca && sb && so) { (isQ ? so : sb).appendChild(ca); so.style.display = isQ && cur.otherAreas === 'Yes' ? '' : 'none'; }
    } catch (e) { console.error('assist question move failed', e); }
    try {
        const c = collect(), show = (id, on) => { const e = document.getElementById(id); if (e) e.style.display = on ? '' : 'none'; };
        show('iq-w-stored', c.writtenWorkflows === 'Yes'); show('iq-w-nodoc', c.writtenWorkflows === 'Yes' || c.writtenWorkflows === 'No');
        show('iq-w-vision', needsVision(c));
        show('iq-w-small', needsSmallScope(c));
        show('iq-w-gns', !(c.writtenWorkflows === 'No' && c.processConfident === 'No' && c.wantsProcessHelp === 'No'));
        show('iq-w-help', c.processConfident === 'No');
        show('iq-w-reason', c.processConfident === 'No' && c.wantsProcessHelp === 'No');
    } catch (e) { console.error('estimate questions toggle failed', e); }
    try { const f = document.getElementById('iq-est-fields'); if (f) f.style.display = quickTroubleshoot(collect()) ? 'none' : ''; } catch (e) { console.error('estimate fields toggle failed', e); }
    try {
        // Keep the Estimate dropdown on the suggestion until someone picks a different one by hand
        const est = document.querySelector('#iq-root [data-iq="estimate"]');
        if (est && el !== est) {
            const sug = suggestEstimate(collect());
            if (est.dataset.auto === undefined) est.dataset.auto = est.value === sug ? sug : '';
            if (!est.value || est.value === est.dataset.auto) { est.value = sug; est.dataset.auto = sug; }
        } else if (est && el === est) est.dataset.auto = '';
    } catch (e) { console.error('estimate auto-select failed', e); }
    try { refreshScript(collect(), iqEvt); } catch (e) { console.error('script refresh failed', e); window.OL.showToast?.('Could not update the script: ' + (e.message || e)); }
    if (el?.getAttribute?.('data-iq') === 'otherAreas') { const w = document.getElementById('iq-other-wrap'); if (w) w.style.display = el.value === 'Yes' ? '' : 'none'; }
    if (el?.getAttribute?.('data-iq') === 'canAssist') { const w = document.getElementById('iq-actual-wrap'); if (w) w.style.display = el.value === 'No' ? '' : 'none'; }
    if (el?.getAttribute?.('data-iq') === 'followUp') { const w = document.getElementById('iq-date-wrap'); if (w) w.style.display = el.value === 'Yes' ? '' : 'none'; }
    try { await persist(false); }
    catch (e) { window.OL.showToast?.('Could not save the questionnaire: ' + (e.message || e)); throw e; }
};

window.OL.introQComplete = async function () {
    try {
        await window.OL.introQApplyApps();
        const { clientId, answers } = await persist(true);
        if (!answers.outcome) throw new Error('Choose the final outcome first.');
        const made = await recordIntroResult(clientId, { outcome: answers.outcome, followUp: answers.followUp === 'Yes', followUpDate: answers.followUpDate || '', source: 'questionnaire' });
        window.OL.showToast?.(made.length ? `Result recorded. Created: ${made.join(', ')}.` : 'Result recorded.');
        window.OL.closeModal?.();
        window.renderClientTaskManager?.();
    } catch (e) { window.OL.showToast?.(e.message || String(e)); throw e; }
};
