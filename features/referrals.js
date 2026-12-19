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

import { state, db, updateAndSync, uid, esc } from '../core/data.js';
import { runAi, featureMode } from '../core/ai-client.js';
import { createNewClient } from './client-dashboard.js';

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
        const payload = { from: m.sender || '', to: m.recipient_to || '', cc: m.recipient_cc || '', subject: m.subject || '', body: text.slice(0, 6000) };
        const r = await runAi('referral_detect', payload, { clientId: m.linked_client_id, sourceKind: 'gmail_message', sourceId: m.id });
        if (!r.ok) {
            // Release it so the next refresh tries again; surface why.
            await db.from('gmail_messages').update({ referral_checked_at: null }).eq('id', m.id);
            errors.push(`${m.subject || m.id}: ${r.error || 'the AI could not answer'}`);
            continue;
        }
        const res = r.result || {};
        const source = ['referral', 'mailchimp_brief', 'zapier_expert', 'direct_inquiry'].includes(res.source) ? res.source : null;
        if (!res.isLead || !source) continue;
        const hay = `${payload.from} ${payload.to} ${payload.cc} ${text}`.toLowerCase();
        const referral = {
            status: 'detected', source, summary: String(res.summary || '').slice(0, 300),
            lead: { name: String(res.lead?.name || '').slice(0, 120), email: verifiedEmail(res.lead?.email, hay) },
            referrer: source === 'referral' ? { name: String(res.referrer?.name || '').slice(0, 120), email: verifiedEmail(res.referrer?.email, hay) } : { name: '', email: '' },
            confidence: ['low', 'medium', 'high'].includes(res.confidence) ? res.confidence : 'low',
            quote: String(res.quote || '').slice(0, 400),
            detectedAt: new Date().toISOString()
        };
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
    if (!r || !r.status) return;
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
    const source = prior0?.referral?.source || 'referral';
    const brief = prior0?.referral?.brief || null;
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
        .update({ referral: { status: 'creating', source, brief, summary: prior?.referral?.summary || '', lead, referrer, clientId: priorClientId } })
        .eq('id', messageId).eq('referral->>status', 'detected').select('id, thread_id, subject, referral');
    if (claimErr) throw new Error('Could not start: ' + claimErr.message);
    if (!claimed?.length) throw new Error('This referral was already handled (or is being handled).');
    const msg = claimed[0];

    let clientId = null;
    try {
        const priorId = priorClientId;
        clientId = (priorId && state.clients[priorId]) ? priorId : await createNewClient({ name: (brief?.company || lead.name), contact: lead.name, email: lead.email || '', status: 'Discovery', modules: ['checklist'], makeDrive: false, navigate: false });
        if (!clientId || !state.clients[clientId]) throw new Error('The project was not created.');
        const client = state.clients[clientId];

        const vars = { name: firstWord(lead.name) || lead.name, referrer: firstWord(referrer.name) || 'there' };
        const subject = /^re:/i.test(msg.subject || '') ? msg.subject : `Re: ${msg.subject || 'Introduction'}`;
        const welcomeTpl = source === 'referral' ? (state.master?.referralWelcomeTemplate || OL.DEFAULT_WELCOME_REPLY) : (state.master?.firstContactTemplate || (source === 'mailchimp_brief' ? FIRST_CONTACT_REPLY.replace('Thank you for reaching out to Sphynx Automation!', 'Thank you for sending your project brief through Mailchimp Experts!') : FIRST_CONTACT_REPLY));
        const thanksTpl = state.master?.referralThanksTemplate || OL.DEFAULT_REFERRER_THANKS;
        const due = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); };
        const now = new Date().toISOString();
        const mkTask = (title, draft, days) => ({
            id: uid(), title, name: title, status: 'Pending Sphynx Action', assignee: 'Sphynx Task', dueDate: due(days),
            isClientTask: false, loggedHours: 0, timeLog: [], parentTaskId: null, createdBy: 'automation', createdAt: now, replyDraft: draft
        });

        const tasks = [
            mkTask(platform ? (source === 'mailchimp_brief' && lead.email ? `Reply to ${lead.name}'s Mailchimp Experts brief` : `Reply to ${lead.name} on ${source === 'mailchimp_brief' ? 'Mailchimp Experts' : 'Zapier Experts'}`) : `Send welcome email to ${lead.name}`, {
                to: lead.email || '', cc: source === 'referral' ? (referrer.email || '') : '',
                subject: platform ? `Your ${source === 'mailchimp_brief' ? 'Mailchimp' : 'Zapier'} project` : subject,
                bodyHtml: toHtml(fill(welcomeTpl, vars)),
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
