// ================= REFERRAL INTRODUCTIONS =================
// Finds incoming emails that introduce a new person ("I'd like to introduce you...", "I'd like you
// to meet...") and offers, on a review card in the open email, to create the lead's project plus two
// tasks with their drafts already written: send the welcome email (to the lead, copying the referrer,
// in the same thread) and thank the referrer.
//
// Nothing is created without a click on the card. Detection is two steps: your phrases narrow down
// the new mail, then the AI (task referral_detect, switched on in the AI panel as "Referral
// introductions" -> Suggest) confirms it is a real introduction and reads out the lead and referrer.
// Each incoming email is checked once (gmail_messages.referral_checked_at, claimed before the AI runs,
// so two open tabs never check the same email twice). Only mail from the last 7 days is scanned.
//
// Counts as incoming: not sent by you, and not from a Sphynx address, except arielle@ (a forward).

import { state, db, updateAndSync, uid, esc, loadFullClient } from '../core/data.js';
import { recordStatusChange } from '../core/status-kpis.js';
import { runAi, featureMode } from '../core/ai-client.js';
import { createNewClient } from './client-dashboard.js';
import { getOlSettings } from '../core/ol-settings.js';

const OL = (window.OL = window.OL || {});

export const DEFAULT_REFERRAL_PHRASES = [
    "i'd like to introduce you", "i would like to introduce you", "i'd like you to meet", "i would like you to meet",
    "wanted to introduce you", "want to introduce you", "like to connect you", "introduce you to", "introducing you to"
];

OL.DEFAULT_WELCOME_REPLY = `Hi {name},

It's so nice to make your acquaintance (Thanks, {referrer}, for the introduction)!

You can <a href="https://www.sphynxautomation.com/intro-call">use this link to book an introductory meeting</a> at your convenience. Once you book, you'll receive an email with a short questionnaire, which helps us tailor our conversation to your situation.

During the call, we'll talk about what you're working with now, how our process works, and make sure it's a mutual good fit. If yes, we'll outline the next steps for moving forward together.

To learn more in the meantime, please <a href="https://sphynxautomation.com/white-glove-automation">visit our website</a> or reply to this email with any questions.

We look forward to speaking with you!`;

OL.DEFAULT_REFERRER_THANKS = `Hi {referrer},

Thank you so much for introducing us to {name}. We've reached out and sent along a link to book an introductory meeting.

We'll keep you posted, and we really appreciate you thinking of us.`;

// Platform lead emails are recognised by their subject or sender; direct inquiries by wording in a message
// that is not tied to any project yet. The AI then decides (and can say "none").
const PLATFORM_HINTS = [
    { re: /received a new brief/i, field: 'subject' },
    { re: /mailchimp/i, field: 'sender', alsoSubject: /brief|project|request|lead/i },
    { re: /zapier/i, field: 'sender', alsoSubject: /lead|expert|project|request|proposal|quote|inquiry|enquiry/i }
];
const INQUIRY_WORDS = /\b(automat\w*|zapier|wealthbox|redtail|hubspot|crm|workflow|integration|quote|proposal|consult\w*|looking for (help|someone)|need help|can you help|your services)\b/i;
const LABEL = { referral: 'Referral introduction', mailchimp_brief: 'Mailchimp Experts brief', zapier_expert: 'Zapier Experts lead', direct_inquiry: 'Direct inquiry' };
const looksLikeLead = (m, phrases) => {
    const text = String(m.body || m.snippet || ''), lower = text.toLowerCase();
    if (phrases.some((p) => lower.includes(p))) return true;
    if (/\bintroduc(e|ed|ing|tion)\b|\bmeet (arielle|anthony|the team|sphynx)|\bconnect(ing)? you\b|\bgo-to .{0,20}partner/i.test(`${m.subject || ''} ${text.slice(0, 4000)}`)) return true;
    if (PLATFORM_HINTS.some((h) => h.re.test(String(m[h.field] || '')) && (!h.alsoSubject || h.alsoSubject.test(String(m.subject || ''))))) return true;
    return !m.linked_client_id && INQUIRY_WORDS.test(`${m.subject || ''} ${text.slice(0, 3000)}`);
};

const FIRST_CONTACT_REPLY = `Hi {name},

Thank you for reaching out to Sphynx Automation!

You can <a href="https://www.sphynxautomation.com/intro-call">use this link to book an introductory meeting</a> at your convenience. Once you book, you'll receive an email with a short questionnaire, which helps us tailor our conversation to your situation.

During the call, we'll talk about what you're working with now, how our process works, and make sure it's a mutual good fit. If yes, we'll outline the next steps for moving forward together.

To learn more in the meantime, please <a href="https://sphynxautomation.com/white-glove-automation">visit our website</a> or reply to this email with any questions.

We look forward to speaking with you!`;
OL.DEFAULT_FIRST_CONTACT_REPLY = FIRST_CONTACT_REPLY;

const isTeamAddress = (addr) => /@sphynxautomation\.com$/i.test(String(addr || '').trim());
const emailsIn = (header) => (String(header || '').match(/[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/g) || []).map((e) => e.toLowerCase());
const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const firstWord = (n) => String(n || '').trim().split(/\s+/)[0] || '';

function incomingFromOutsideOrArielle(sender) {
    const addrs = emailsIn(sender);
    if (!addrs.length) return false;
    return addrs.some((a) => !isTeamAddress(a) || a === 'arielle@sphynxautomation.com');
}

function phraseList() {
    const custom = state.master?.referralPhrases;
    return (Array.isArray(custom) && custom.length ? custom : DEFAULT_REFERRAL_PHRASES).map((p) => String(p).toLowerCase());
}

// A found address only counts if it really appears in the email's headers or text (the AI never invents one).
function verifiedEmail(candidate, haystack) {
    const e = String(candidate || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(e) || isTeamAddress(e)) return '';
    return haystack.includes(e) ? e : '';
}


// ---- Mailchimp Experts brief: read straight from the email's fixed layout (no AI needed) ----
// Each field is an <h3> label followed by a <p> value ("Name", "Company / Organization", "Email", ...).
export function parseMailchimpBrief(html) {
    const h = String(html || '');
    const strip = (t) => t.replace(/<!--[\s\S]*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
        .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&bull;/g, '•').replace(/\s+/g, ' ').trim();
    const field = (label) => {
        const re = new RegExp('<h3[^>]*>\\s*' + label + '\\s*</h3>\\s*<p[^>]*>([\\s\\S]*?)</p>', 'i');
        const m = h.match(re);
        return m ? strip(m[1]) : '';
    };
    const email = (field('Email').match(/[\w.+'-]+@[\w-]+(?:\.[\w-]+)+/) || [''])[0].toLowerCase();
    const brief = {
        name: field('Name'), company: field('Company / Organization'), email, phone: field('Phone number'),
        timeline: field('Timeline'), budget: field('Budget'), services: field('Services needed'),
        description: field('Project description'), country: field('Country'), city: field('City'),
        industry: field('Industry'), size: field('Number of people in organization')
    };
    if (!brief.name && !brief.company) throw new Error('The Mailchimp brief layout was not recognised (no Name or Company found).');
    return brief;
}


// Asks the AI whether one email brings a new lead. Returns { referral } (null when it is not a lead) or { error }.
async function detectLead(m, text, { force = false, clientId = null } = {}) {
    const payload = { from: m.sender || '', to: m.recipient_to || '', cc: m.recipient_cc || '', subject: m.subject || '', body: text.slice(0, 6000) };
    const r = await runAi('referral_detect', payload, { clientId, sourceKind: 'gmail_message', sourceId: m.id }, { force });
    if (!r.ok) return { error: r.error || 'the AI could not answer' };
    const res = r.result || {};
    const source = ['referral', 'mailchimp_brief', 'zapier_expert', 'direct_inquiry'].includes(res.source) ? res.source : null;
    if (!res.isLead || !source) return { referral: null };
    const hay = `${payload.from} ${payload.to} ${payload.cc} ${text}`.toLowerCase();
    const person = (x) => ({ name: String(x?.name || '').slice(0, 120), email: verifiedEmail(x?.email, hay) });
    const others = (Array.isArray(res.others) ? res.others : []).slice(0, 5).map(person).filter((o) => o.name || o.email);
    return { referral: {
        status: 'detected', source, summary: String(res.summary || '').slice(0, 300),
        company: String(res.company || '').slice(0, 160), others,
        lead: person(res.lead),
        referrer: source === 'referral' ? person(res.referrer) : { name: '', email: '' },
        movingForward: res.movingForward === true && !!String(res.replyDraft || '').trim(),
        replyDraft: res.movingForward === true ? String(res.replyDraft || '').slice(0, 3000) : '',
        confidence: ['low', 'medium', 'high'].includes(res.confidence) ? res.confidence : 'low',
        quote: String(res.quote || '').slice(0, 400),
        detectedAt: new Date().toISOString()
    } };
}

// Manual check from the open email: works on old emails (stored before the scan existed) and with the AI feature off.
OL.checkEmailForLead = async function (messageId) {
    const btn = document.querySelector('#gmail-referral-card button');
    if (btn) { if (btn.disabled) return; btn.disabled = true; btn.textContent = 'Checking... (about 10 seconds)'; }
    try { await checkEmailForLeadInner(messageId); }
    catch (e) { if (btn) { btn.disabled = false; btn.textContent = 'Check this email for a new lead'; } if (typeof OL.showToast === 'function') OL.showToast(e.message || String(e)); throw e; }
};
async function checkEmailForLeadInner(messageId) {
    const { data: m, error } = await db.from('gmail_messages').select('id, thread_id, sender, recipient_to, recipient_cc, subject, body, snippet, linked_client_id').eq('id', messageId).single();
    if (error) throw new Error('Could not read the email: ' + error.message);
    const det = await detectLead(m, String(m.body || m.snippet || ''), { force: true, clientId: m.linked_client_id });
    if (det.error) throw new Error('Lead check failed: ' + det.error);
    const stamp = { referral_checked_at: new Date().toISOString() };
    if (!det.referral) {
        await db.from('gmail_messages').update(stamp).eq('id', messageId);
        if (typeof OL.showToast === 'function') OL.showToast('The AI does not read this email as a new lead.');
        return;
    }
    const { error: saveErr } = await db.from('gmail_messages').update({ ...stamp, referral: det.referral }).eq('id', messageId);
    if (saveErr) throw new Error('Could not save the result: ' + saveErr.message);
    OL.openGmailMessageModal(messageId);
}

// Checks each new incoming email once. Returns how many introductions were found. Throws on any failure.
OL.scanReferralEmails = async function () {
    const aiOn = featureMode('referral') === 'suggest';
    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    const { data: pending, error: pendErr } = await db.from('gmail_messages')
        .select('id, sender, subject').eq('is_sent', false).is('referral_checked_at', null).eq('archived', false).gte('date', since).limit(40);
    if (pendErr) throw new Error('Could not check incoming emails for referrals: ' + pendErr.message);
    // Mailchimp briefs are read without the AI, so they work even while the AI feature is off; everything else needs it on.
    const ids = (pending || []).filter((p) => incomingFromOutsideOrArielle(p.sender) && (aiOn || /received a new brief/i.test(p.subject || ''))).map((p) => p.id);
    if (!ids.length) return 0;

    const { data: claimed, error: claimErr } = await db.from('gmail_messages')
        .update({ referral_checked_at: new Date().toISOString() })
        .in('id', ids).is('referral_checked_at', null)
        .select('id, thread_id, sender, recipient_to, recipient_cc, subject, body, body_html, snippet, linked_client_id');
    if (claimErr) throw new Error('Could not claim emails for the referral check: ' + claimErr.message);

    const phrases = phraseList();
    const errors = [];
    let found = 0;
    for (const m of (claimed || [])) {
        const text = String(m.body || m.snippet || '');
        if (/received a new brief/i.test(m.subject || '') && /mailchimp/i.test(m.sender || '')) {
            let brief;
            try { brief = parseMailchimpBrief(m.body_html || m.body); }
            catch (e) { errors.push(`${m.subject || m.id}: ${e.message}`); await db.from('gmail_messages').update({ referral_checked_at: null }).eq('id', m.id); continue; }
            const referral = { status: 'detected', source: 'mailchimp_brief', lead: { name: brief.name, email: brief.email }, referrer: { name: '', email: '' },
                brief, summary: [brief.services, brief.description].filter(Boolean).join(': ').slice(0, 300), confidence: 'high', quote: '', detectedAt: new Date().toISOString() };
            const { error: bErr } = await db.from('gmail_messages').update({ referral }).eq('id', m.id);
            if (bErr) { errors.push(`${m.subject || m.id}: could not save the result (${bErr.message})`); continue; }
            found++;
            continue;
        }
        if (!aiOn) continue;
        if (!looksLikeLead(m, phrases)) continue;   // cheap checks narrow it down first
        const det = await detectLead(m, text, { clientId: m.linked_client_id });
        if (det.error) {
            // Release it so the next refresh tries again; surface why.
            await db.from('gmail_messages').update({ referral_checked_at: null }).eq('id', m.id);
            errors.push(`${m.subject || m.id}: ${det.error}`);
            continue;
        }
        if (!det.referral) continue;
        const referral = det.referral;
        const { error: saveErr } = await db.from('gmail_messages').update({ referral }).eq('id', m.id);
        if (saveErr) { errors.push(`${m.subject || m.id}: could not save the result (${saveErr.message})`); continue; }
        found++;
    }
    if (errors.length) throw new Error('Referral check: ' + errors.join(' | '));
    if (found && typeof OL.showToast === 'function') OL.showToast(`${found} new lead${found === 1 ? '' : 's'} found. Open the email to review.`);
    return found;
};

// ---- The review card, shown above the open email ----
OL.referralMount = function (m, container) {
    document.getElementById('gmail-referral-card')?.remove();
    const r = m?.referral;
    if (!r || !r.status) {
        if (m && !m.is_sent && !/@sphynxautomation\.com/i.test(String(m.sender || '').replace(/arielle@sphynxautomation\.com/i, ''))) {
            const b = document.createElement('div'); b.id = 'gmail-referral-card'; b.style.cssText = 'margin-bottom:12px; padding:10px 12px; border:1px dashed var(--accent, #64c6a2); border-radius:8px; display:flex; align-items:center; gap:12px; flex-wrap:wrap;';
            b.innerHTML = `<span class="tiny" style="flex:1; min-width:200px;">Is this email a new lead or an introduction? Have the AI read it and prepare the project and reply drafts for your review.</span><button class="btn small primary" onclick="OL.checkEmailForLead('${esc(m.id)}')"><i data-lucide="user-plus" style="width:13px;height:13px;"></i> Check this email for a new lead</button>`;
            container.insertAdjacentElement('beforebegin', b);
            try { window.lucide?.createIcons?.(); } catch (_) { /* icon only */ }
        }
        return;
    }
    const card = document.createElement('div');
    card.id = 'gmail-referral-card';
    card.style.cssText = 'border:1px solid var(--accent, #64c6a2); border-radius:8px; padding:10px 12px; margin-bottom:10px; font-size:12px;';
    const row = (label, who) => `<div style="display:flex; gap:8px; margin-top:4px;"><span class="muted" style="min-width:70px;">${label}</span><span><input id="ref-${label.toLowerCase()}-name" class="modal-input tiny" style="width:200px;" value="${esc(who.name || '')}" placeholder="Name" ${r.status === 'created' ? 'disabled' : ''}> <input id="ref-${label.toLowerCase()}-email" class="modal-input tiny" style="width:240px;" value="${esc(who.email || '')}" placeholder="Email" ${r.status === 'created' ? 'disabled' : ''}></span></div>`;
    if (r.status === 'created') {
        card.innerHTML = `<div style="font-weight:700;">Lead handled</div><div class="muted" style="margin-top:3px;">Project created for ${esc(r.lead?.name || 'the lead')}.</div>
            ${r.clientId ? `<button class="btn tiny soft" style="margin-top:6px;" onclick="location.hash='#/client-tasks'; OL.setActiveClientForReferral('${esc(r.clientId)}')">Open the project</button>` : ''}`;
    } else if (r.status === 'dismissed') {
        return;
    } else {
        card.innerHTML = `
            <div style="font-weight:700;">${esc(LABEL[r.source || 'referral'])} detected <span class="muted" style="font-weight:400;">(${esc(r.confidence)} confidence)</span></div>
            ${r.summary ? `<div style="margin:3px 0;">${esc(r.summary)}</div>` : ''}
            ${(r.company || (r.others || []).length) ? `<div class="tiny muted" style="margin:3px 0;">${esc([r.company, (r.others || []).length ? 'Also: ' + r.others.map((o) => [o.name, o.email].filter(Boolean).join(' ')).join(', ') : ''].filter(Boolean).join(' · '))}</div>` : ''}
            ${r.movingForward ? `<div class="tiny" style="margin:3px 0; color:var(--accent);">They already have a proposal and want to move forward, so the reply draft answers that instead of the intro-call text.</div>` : ''}
            ${r.brief ? `<div class="tiny muted" style="margin:3px 0;">${esc([r.brief.company, r.brief.country, r.brief.budget && 'Budget: ' + r.brief.budget, r.brief.timeline && 'Timeline: ' + r.brief.timeline].filter(Boolean).join(' · '))}</div>` : ''}
            ${r.quote ? `<div class="muted" style="margin:3px 0; font-style:italic;">"${esc(r.quote)}"</div>` : ''}
            ${row('Lead', r.lead || {})}${(r.source || 'referral') === 'referral' ? row('Referrer', r.referrer || {}) : ''}
            <div class="tiny muted" style="margin-top:6px;">Check the names above, then create. ${(r.source || 'referral') === 'referral' ? 'This makes the project, a task to send the welcome email, and a task to thank the referrer, each with its draft ready.' : 'This makes the project and a task to reply to the lead, with the draft ready.'} Nothing is sent.${(r.source === 'zapier_expert') ? ' If the lead\'s email is not in the message, leave it blank: the task still gets the draft to paste into the platform.' : ''}</div>
            <div style="display:flex; gap:8px; margin-top:8px;">
                <button class="btn tiny primary" onclick="OL.createReferralLead('${esc(m.id)}')">Create project and tasks</button>
                <button class="btn tiny soft" onclick="OL.dismissReferral('${esc(m.id)}')">Not a lead</button>
            </div>`;
    }
    container.insertAdjacentElement('beforebegin', card);
};

OL.setActiveClientForReferral = function (clientId) { state.activeClientId = clientId; };

OL.dismissReferral = async function (messageId) {
    const { data: m, error } = await db.from('gmail_messages').select('referral').eq('id', messageId).single();
    if (error) throw new Error('Could not read the email: ' + error.message);
    const { error: upErr } = await db.from('gmail_messages').update({ referral: { ...(m.referral || {}), status: 'dismissed' } }).eq('id', messageId);
    if (upErr) throw new Error('Could not dismiss: ' + upErr.message);
    document.getElementById('gmail-referral-card')?.remove();
};

function fill(template, vars) {
    // Plain text goes through escaping; the {name} / {referrer} values are escaped too. Template HTML (links) is kept.
    return String(template)
        .replace(/\{name\}/g, escHtml(vars.name)).replace(/\{referrer\}/g, escHtml(vars.referrer));
}
const toHtml = (t) => '<p>' + t.replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>') + '</p>';

OL.createReferralLead = async function (messageId) {
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const lead = { name: val('ref-lead-name'), email: val('ref-lead-email') };
    const referrer = { name: val('ref-referrer-name'), email: val('ref-referrer-email') };
    if (!lead.name) throw new Error("Enter the lead's name first.");
    const { data: prior0, error: prior0Err } = await db.from('gmail_messages').select('referral').eq('id', messageId).single();
    if (prior0Err) throw new Error('Could not read the email: ' + prior0Err.message);
    // Tasks from a lead go to Anthony. Found on the Sphynx team list before anything is created, so a missing name stops cleanly.
    const team = state.master?.sphynxTeam || [];
    const anthony = team.find((x) => String(x.name || '').trim().toLowerCase() === 'anthony') || team.find((x) => String(x.name || '').trim().split(/\s+/)[0].toLowerCase() === 'anthony');
    if (!anthony) throw new Error('Anthony is not on the Sphynx team list, so the lead tasks could not be assigned to him.');
    const taskAssignee = anthony.name;
    const source = prior0?.referral?.source || 'referral';
    const brief = prior0?.referral?.brief || null;
    const company = prior0?.referral?.company || '';
    const others = prior0?.referral?.others || [];
    const movingForward = !!prior0?.referral?.movingForward, replyDraft = prior0?.referral?.replyDraft || '';
    const platform = source === 'mailchimp_brief' || source === 'zapier_expert';
    // Platform leads often have no email in the message; the draft is then pasted into the platform, so the address is optional there.
    if (!lead.email && !platform) throw new Error("Enter the lead's email address first, so the welcome draft has someone to go to.");
    if (lead.email && !/^\S+@\S+\.\S+$/.test(lead.email)) throw new Error("The lead's email address does not look right.");
    if (referrer.email && !/^\S+@\S+\.\S+$/.test(referrer.email)) throw new Error("The referrer's email address does not look right.");

    const { data: prior, error: priorErr } = await db.from('gmail_messages').select('referral').eq('id', messageId).single();
    if (priorErr) throw new Error('Could not read the email: ' + priorErr.message);
    const priorClientId = prior?.referral?.clientId || null;

    // Claim the card so a second click or a second person cannot create the project twice.
    const { data: claimed, error: claimErr } = await db.from('gmail_messages')
        .update({ referral: { status: 'creating', source, brief, company, others, movingForward, replyDraft, summary: prior?.referral?.summary || '', lead, referrer, clientId: priorClientId } })
        .eq('id', messageId).eq('referral->>status', 'detected').select('id, thread_id, subject, referral');
    if (claimErr) throw new Error('Could not start: ' + claimErr.message);
    if (!claimed?.length) throw new Error('This referral was already handled (or is being handled).');
    const msg = claimed[0];

    let clientId = null;
    try {
        const priorId = priorClientId;
        clientId = (priorId && state.clients[priorId]) ? priorId : await createNewClient({ name: (brief?.company || company || lead.name), contact: lead.name, email: lead.email || '', status: 'New Lead', modules: ['checklist'], makeDrive: false, navigate: false });
        if (!clientId || !state.clients[clientId]) throw new Error('The project was not created.');
        const client = state.clients[clientId];

        const people = [lead, ...others].filter((p) => p.name);
        const firsts = people.map((p) => firstWord(p.name)).filter(Boolean);
        const greet = firsts.length > 1 ? firsts.slice(0, -1).join(', ') + ' and ' + firsts[firsts.length - 1] : (firsts[0] || lead.name);
        const allTo = [lead.email, ...others.map((o) => o.email)].filter(Boolean).join(', ');
        const vars = { name: greet, referrer: firstWord(referrer.name) || 'there' };
        const subject = /^re:/i.test(msg.subject || '') ? msg.subject : `Re: ${msg.subject || 'Introduction'}`;
        const welcomeTpl = source === 'referral' ? (state.master?.referralWelcomeTemplate || OL.DEFAULT_WELCOME_REPLY) : (state.master?.firstContactTemplate || (source === 'mailchimp_brief' ? FIRST_CONTACT_REPLY.replace('Thank you for reaching out to Sphynx Automation!', 'Thank you for sending your project brief through Mailchimp Experts!') : FIRST_CONTACT_REPLY));
        const thanksTpl = state.master?.referralThanksTemplate || OL.DEFAULT_REFERRER_THANKS;
        const due = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };
        const now = new Date().toISOString();
        const mkTask = (title, draft, days) => ({
            id: uid(), title, name: title, status: 'Pending Sphynx Action', assignee: taskAssignee, dueDate: due(days),
            isClientTask: false, loggedHours: 0, timeLog: [], parentTaskId: null, createdBy: 'automation', createdAt: now, replyDraft: draft
        });

        const tasks = [
            mkTask(platform ? (source === 'mailchimp_brief' && lead.email ? `Reply to ${lead.name}'s Mailchimp Experts brief` : `Reply to ${lead.name} on ${source === 'mailchimp_brief' ? 'Mailchimp Experts' : 'Zapier Experts'}`) : (movingForward ? `Reply to ${company || lead.name}: they want to move forward` : `Send welcome email to ${company || lead.name}`), {
                to: allTo, cc: source === 'referral' ? (referrer.email || '') : '',
                subject: platform ? `Your ${source === 'mailchimp_brief' ? 'Mailchimp' : 'Zapier'} project` : subject,
                bodyHtml: (movingForward && replyDraft) ? toHtml(escHtml(replyDraft)) : toHtml(fill(welcomeTpl, vars)),
                // A platform email came from the platform's own address, so a reply to it would go nowhere useful.
                threadId: platform ? null : (msg.thread_id || null), replyToMessageId: platform ? null : messageId, createdAt: now
            }, 1)
        ];
        if (source === 'referral' && referrer.email) tasks.push(mkTask(`Thank ${referrer.name || referrer.email} for the introduction`, {
            to: referrer.email, cc: '', subject: `Thank you for introducing us to ${lead.name}`, bodyHtml: toHtml(fill(thanksTpl, vars)),
            threadId: null, replyToMessageId: null, createdAt: now
        }, 1));

        let mutErr = null;
        await updateAndSync(() => {
            try {
                client.projectData.clientTasks.unshift(...tasks);
                client.meta.leadSource = source;
                if (others.length) client.projectData.teamMembers.push(...others.map((o) => ({ id: uid(), name: o.name || o.email, email: o.email, isPrimaryContact: false, roles: [] })));
                if (brief) client.meta.leadBrief = brief;
                if (source === 'referral') client.meta.referredBy = referrer.name || referrer.email || '';
                client.meta.referralSourceEmailId = messageId;
            } catch (e) { mutErr = e; }
        }, clientId);
        if (mutErr) throw mutErr;

        const { error: linkErr } = await db.from('gmail_messages').update({
            linked_client_id: clientId,
            referral: { status: 'created', lead, referrer, clientId, createdAt: now }
        }).eq('id', messageId);
        if (linkErr) throw new Error('The project was created, but linking the email failed: ' + linkErr.message);
    } catch (e) {
        // Nothing (or only part) was made: reopen the card so it can be retried, and say why.
        await db.from('gmail_messages').update({ referral: { ...(msg.referral || {}), status: 'detected', lead, referrer, clientId: clientId || msg.referral?.clientId || null } }).eq('id', messageId);
        throw e;
    }
    if (typeof OL.showToast === 'function') OL.showToast(`Project created for ${lead.name} with the reply draft task${source === 'referral' && referrer.email ? ' and the thank-you task' : ''}.`);
    if (typeof OL.openGmailMessageModal === 'function') OL.openGmailMessageModal(messageId);
};


// ================= INTRO CALL BOOKED, NO PROJECT YET =================
// When a calendar event that looks like an introductory call has an outside invitee and NO project has that
// email on its Team tab, a Discovery project is created for the invitee and the event is linked to it (so the
// intro-call review task and the other calendar automations then run as usual). Each event is checked once
// (calendar_events.lead_checked_at, claimed before anything is created), only events from the last 2 days onward
// count, and an invitee whose email is already on any project never creates a duplicate.
const BUILT_IN_INTRO_WORDS = ['introductory call', 'introductory meeting', 'intro call', 'intro meeting', 'discovery call'];

function nameFromEvent(title, email) {
    // "Introductory Call - Jane Doe" / "Intro call with Jane Doe": take what follows the separator when it looks like a name.
    const m = String(title || '').match(/(?:\s[-–—:|]\s|\swith\s|\s\/\s)([A-Z][\w'’.-]+(?:\s+[A-Z][\w'’.-]+){0,3})\s*$/);
    if (m) return m[1].trim();
    const local = String(email || '').split('@')[0].replace(/[._+-]+/g, ' ').trim();
    const generic = /^(info|contact|office|admin|hello|team|sales|support|mail)$/i.test(local);
    if (!generic && local) return local.replace(/\b\w/g, (c) => c.toUpperCase());
    const domain = String(email || '').split('@')[1] || '';
    return domain.split('.')[0].replace(/\b\w/g, (c) => c.toUpperCase()) || email;
}

OL.createLeadsFromIntroCalls = async function () {
    const cfg = getOlSettings(state.master)?.introCall || {};
    const words = [...BUILT_IN_INTRO_WORDS, ...String(cfg.titleKeywords || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)];
    const since = new Date(Date.now() - 2 * 86400000).toISOString();
    const { data: pending, error: pendErr } = await db.from('calendar_events')
        .select('id, title').is('linked_client_id', null).is('lead_checked_at', null).gte('start', since).limit(50);
    if (pendErr) throw new Error('Could not check calendar events for new leads: ' + pendErr.message);
    const ids = (pending || []).filter((e) => words.some((w) => String(e.title || '').toLowerCase().includes(w))).map((e) => e.id);
    if (!ids.length) return 0;

    const { data: claimed, error: claimErr } = await db.from('calendar_events')
        .update({ lead_checked_at: new Date().toISOString() }).in('id', ids).is('lead_checked_at', null)
        .select('id, title, start, attendee_emails, linked_client_id');
    if (claimErr) throw new Error('Could not claim calendar events for the lead check: ' + claimErr.message);
    if (!claimed?.length) return 0;

    // Every project's Team tab emails (narrow read: just the team list, not whole projects).
    const { data: teams, error: teamErr } = await db.from('workspace_clients').select('id, team:project_data->teamMembers');
    if (teamErr) {
        await db.from('calendar_events').update({ lead_checked_at: null }).in('id', claimed.map((e) => e.id));
        throw new Error('Could not read the projects\' Team tabs: ' + teamErr.message);
    }
    const known = new Map();
    (teams || []).forEach((r) => (Array.isArray(r.team) ? r.team : []).forEach((t) => { const e = String(t?.email || '').trim().toLowerCase(); if (e) known.set(e, r.id); }));

    const errors = []; let created = 0;
    for (const evt of claimed) {
        const outside = (evt.attendee_emails || []).map((e) => String(e).trim().toLowerCase())
            .filter((e) => e.includes('@') && !isTeamAddress(e) && !/calendar\.google\.com$|resource\.calendar/i.test(e));
        if (!outside.length) continue;                       // nothing to build a lead from
        const existing = outside.map((e) => known.get(e)).find(Boolean);
        if (existing) {                                      // a project already has this person: just link the event to it
            const { error: linkErr } = await db.from('calendar_events').update({ linked_client_id: existing }).eq('id', evt.id).is('linked_client_id', null);
            if (linkErr) errors.push(`${evt.title}: could not link to the existing project (${linkErr.message})`);
            continue;
        }
        const email = outside[0];
        const name = nameFromEvent(evt.title, email);
        try {
            const clientId = await createNewClient({ name, contact: name, email, status: 'Discovery', modules: ['checklist'], makeDrive: false, navigate: false });
            if (!clientId || !state.clients[clientId]) throw new Error('the project was not created');
            const client = state.clients[clientId];
            let mutErr = null;
            await updateAndSync(() => {
                try {
                    client.meta.leadSource = 'intro_call';
                    client.meta.introEventId = evt.id;
                    outside.slice(1).forEach((e2) => { if (!known.has(e2)) client.projectData.teamMembers.push({ id: uid(), name: nameFromEvent('', e2), email: e2, isPrimaryContact: false, roles: [] }); });
                } catch (e) { mutErr = e; }
            }, clientId);
            if (mutErr) throw mutErr;
            const { error: linkErr } = await db.from('calendar_events').update({ linked_client_id: clientId }).eq('id', evt.id);
            if (linkErr) throw new Error('the project was created but linking the event failed: ' + linkErr.message);
            outside.forEach((e) => known.set(e, clientId));
            created++;
        } catch (e) {
            errors.push(`${evt.title}: ${e.message || e}`);
        }
    }
    if (created && typeof OL.showToast === 'function') OL.showToast(`${created} new lead project${created === 1 ? '' : 's'} created from booked intro calls.`);
    if (errors.length) throw new Error('Intro-call leads: ' + errors.join(' | '));
    return created;
};


// A New Lead whose intro call gets booked moves to Discovery. Looks at calendar events with an intro-call title that are
// linked to a project; each event moves a project once (remembered on the project), so moving it back by hand sticks.
OL.advanceLeadsOnIntroCall = async function () {
    const cfg = getOlSettings(state.master)?.introCall || {};
    const words = [...BUILT_IN_INTRO_WORDS, ...String(cfg.titleKeywords || '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)];
    const since = new Date(Date.now() - 2 * 86400000).toISOString();
    const { data: events, error } = await db.from('calendar_events')
        .select('id, title, linked_client_id').not('linked_client_id', 'is', null).gte('start', since).limit(200);
    if (error) throw new Error('Could not check booked intro calls: ' + error.message);
    const hits = (events || []).filter((e) => words.some((w) => String(e.title || '').toLowerCase().includes(w)));
    const errors = []; let moved = 0;
    for (const evt of hits) {
        const c0 = state.clients?.[evt.linked_client_id];
        if (!c0 || c0.meta?.status !== 'New Lead') continue;
        if ((c0.meta.introMovedEvents || []).includes(evt.id)) continue;
        try {
            await loadFullClient(evt.linked_client_id);
            const client = state.clients[evt.linked_client_id];
            if (!client || client.meta?.status !== 'New Lead') continue;
            let mutErr = null;
            await updateAndSync(() => {
                try {
                    recordStatusChange(client.meta, client.meta.status, 'Discovery');
                    client.meta.status = 'Discovery';
                    client.meta.introMovedEvents = [...(client.meta.introMovedEvents || []), evt.id];
                } catch (e) { mutErr = e; }
            }, evt.linked_client_id);
            if (mutErr) throw mutErr;
            moved++;
        } catch (e) { errors.push(`${evt.title}: ${e.message || e}`); }
    }
    if (moved && typeof OL.showToast === 'function') OL.showToast(`${moved} lead${moved === 1 ? '' : 's'} moved to Discovery (intro call booked).`);
    if (errors.length) throw new Error('Moving leads to Discovery: ' + errors.join(' | '));
    return moved;
};
