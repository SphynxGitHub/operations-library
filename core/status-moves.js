//======================= CORE / STATUS MOVES =======================//
// Moving something backward (a resource back to In Process, a closed task reopened) asks three things:
//   what changed, why, and, when "we caused it", a pattern tag. The answers are kept so they can show up in the
// resource history and so repeat causes can be spotted and prevented.
//
// WHY_CATEGORIES decide treatment: "we caused it" is rework (not billed, not allowance), "they are asking for more"
// draws on the tweak allowance or needs an estimate, "the world changed" is its own bucket.

import { db, uid } from './data.js';

export const WHY_CATEGORIES = [
    { key: 'we_caused_it',    label: 'We caused it',            hint: 'A mistake or a missed step on our side. Not billed and not taken from the tweak allowance.' },
    { key: 'asking_for_more', label: 'They are asking for more', hint: 'A new wish or a bigger scope. Draws on the tweak allowance, or needs an estimate first.' },
    { key: 'world_changed',   label: 'The world changed',        hint: 'A tool, a rule or a person changed outside our control.' },
];

// Why a closed task is reopened. Each reason can ask for more detail (see REOPEN_FIELDS).
export const REOPEN_REASONS = [
    { key: 'accidentally_closed',   label: 'Accidentally closed',               hint: 'It was closed by mistake. Nothing is changing.' },
    { key: 'fix_error',             label: 'Fix an error',                       hint: 'Something we built is wrong. Record the cause and the app.' },
    { key: 'client_clarification',  label: 'Client clarification',               hint: 'The client clarified what they wanted. Say what is changing.' },
    { key: 'technical_limitation',  label: 'Unexpected technical limitation',    hint: 'An app or platform cannot do what we expected. Added to the app\'s limitations unless you untick it.' },
    { key: 'minor_adjustment',      label: 'Minor adjustment',                   hint: 'A small tweak. Counted per task and per project.' },
    { key: 'major_adjustment',      label: 'Major adjustment',                   hint: 'A bigger change. Billed from the tweak allowance or estimated first.' },
];
export const REOPEN_BILLING = [
    { key: 'tweak_allowance', label: 'Draw from the tweak allowance' },
    { key: 'needs_estimate',  label: 'Needs an estimate' },
];

export const PATTERN_TAGS = [
    'Missed an edge case', 'Did not test a path', 'Misread the request', 'Wrong or missing access',
    'Changed something else by accident', 'Sample data did not match real data', 'Handoff gap', 'Other',
];

// Prefill from the email or recap that triggered the move (the suggestion card has all of these):
//   { what, whyCategory, askedBy, sourceNoteId, quote, date }
// Anything the prefill does not know stays blank for the person to fill in.
export function buildMovePrefill(s = {}) {
    return {
        what: s.what || '',
        whyCategory: WHY_CATEGORIES.some((c) => c.key === s.whyCategory) ? s.whyCategory : '',
        patternTag: '',
        askedBy: s.askedBy || '',
        quote: s.quote || '',
        date: s.date || '',
        sourceNoteId: s.sourceNoteId || null,
        fromSource: !!(s.what || s.quote || s.askedBy),
    };
}

// Returns a list of problems; empty means it can be saved.
export function validateMove(m = {}) {
    const problems = [];
    if (!String(m.what || '').trim()) problems.push('Say what is changing.');
    if (!WHY_CATEGORIES.some((c) => c.key === m.whyCategory)) problems.push('Choose why it is moving back.');
    if (m.whyCategory === 'we_caused_it' && !String(m.patternTag || '').trim()) problems.push('Choose the pattern behind it.');
    return problems;
}

// Validates the reopen form (see REOPEN_REASONS). Returns a list of problems; empty means it can be saved.
export function validateReopen(f = {}) {
    const p = [];
    const has = (v) => !!String(v || '').trim();
    if (!has(f.askedBy)) p.push('Choose who asked.');
    if (!REOPEN_REASONS.some((r) => r.key === f.reason)) { p.push('Choose why it is being reopened.'); return p; }
    if (f.reason === 'fix_error') {
        if (!has(f.cause)) p.push('Describe the cause.');
        if (f.promote && !has(f.app)) p.push('Choose the app to promote the error to.');
    }
    if (f.reason === 'technical_limitation' && f.promote) {
        if (!has(f.app)) p.push('Choose the app the limitation belongs to.');
        if (!has(f.limitation)) p.push('Describe the limitation.');
    }
    if (f.reason === 'client_clarification' || f.reason === 'minor_adjustment' || f.reason === 'major_adjustment') {
        if (!has(f.what)) p.push('Say what is changing.');
    }
    if (f.reason === 'major_adjustment' && !REOPEN_BILLING.some((b) => b.key === f.billing)) p.push('Choose how this is billed.');
    return p;
}

// One line describing the reopen, used as the saved "what" and in the task note.
export function reopenSummary(f = {}) {
    const r = REOPEN_REASONS.find((x) => x.key === f.reason);
    const label = r ? r.label : 'Reopened';
    const detail = f.reason === 'fix_error' ? f.cause : f.reason === 'technical_limitation' ? (f.limitation || '') : (f.what || '');
    return `${label}${String(detail || '').trim() ? `: ${String(detail).trim()}` : ''}`;
}

// Minor adjustments recorded on a task (task.reopens) and across the project.
// items: the list the item belongs to (tasks or resources); others: the other list, counted only toward the project total.
export function minorAdjustmentCounts(items, itemId, others = []) {
    const isMinor = (e) => e && e.reason === 'minor_adjustment';
    const count = (x) => (Array.isArray(x?.reopens) ? x.reopens : []).filter(isMinor).length;
    let task = 0, project = 0;
    (items || []).forEach((t) => { const n = count(t); project += n; if (String(t?.id) === String(itemId)) task = n; });
    (others || []).forEach((t) => { project += count(t); });
    return { task, project };
}

// Where time logged after a reopen should be counted (the buckets the tweak allowance meter reads). '' = leave as is.
export function reopenTimeBucket(reason, billing) {
    if (reason === 'fix_error') return 'rework';                        // we caused it: not billed, not taken from the allowance
    if (reason === 'minor_adjustment') return 'allowance';
    if (reason === 'major_adjustment') return billing === 'tweak_allowance' ? 'allowance' : billing === 'needs_estimate' ? 'billable' : '';
    return '';
}

let tableOk = true;
const off = (e) => { if (tableOk) console.warn('Move history is switched off for this session:', e?.message || e); tableOk = false; };

export async function saveMove({ clientId, itemType, itemId, fromStatus, toStatus, what, whyCategory, patternTag, askedBy, sourceNoteId, movedBy } = {}) {
    if (!tableOk || !clientId || !itemId) return null;
    const row = {
        id: 'mv_' + uid().slice(3), client_id: String(clientId), item_type: itemType || 'resource', item_id: String(itemId),
        from_status: fromStatus || null, to_status: toStatus || null, what: String(what || '').trim() || null,
        why_category: whyCategory || null, pattern_tag: whyCategory === 'we_caused_it' ? (patternTag || null) : null,
        asked_by: askedBy || null, source_note_id: sourceNoteId || null, moved_by: movedBy || null,
    };
    try {
        const { error } = await db.from('status_moves').insert(row);
        if (error) { off(error); return null; }
        return row;
    } catch (e) { off(e); return null; }
}
