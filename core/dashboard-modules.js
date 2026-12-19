//======================= CORE / DASHBOARD MODULES =======================//
// The numbers behind the optional modules on the global dashboard. Pure functions on the loaded clients, so each one
// can be checked on its own. A client that is only partly loaded (no projectData) is skipped.
//
// Modules: availability (today or the week), pending review, leads waiting on scoping, client follow-ups due,
// waiting on client by age, hours blocks nearing their limits, reviews ending soon, maintenance plans expiring.

import { isTaskClosed } from './work-status.js';

export const MODULES = [
    { key: 'availability',   label: 'Availability',             icon: 'calendar-days', team: true  },
    { key: 'pending_review', label: 'Pending client review',    icon: 'send',          team: true  },
    { key: 'new_leads',      label: 'New leads',                icon: 'user-round-plus', team: true },
    { key: 'leads',          label: 'Leads waiting on scoping', icon: 'user-plus',     team: true  },
    { key: 'follow_ups',     label: 'Client follow-ups due next 5 days', icon: 'bell',          team: false },
    { key: 'waiting_age',    label: 'Waiting on client by age', icon: 'hourglass',     team: true  },
    { key: 'hours_blocks',   label: 'Hours blocks nearing limits', icon: 'timer',      team: false },
    { key: 'reviews_ending', label: 'Currently in Review',       icon: 'calendar-clock', team: true },
    { key: 'plans_expiring', label: 'Maintenance Expiring - 60 Days', icon: 'calendar-x',   team: false },
    { key: 'app_updates',    label: 'App updates',              icon: 'radar',         team: false },
];
export const DEFAULT_ON = ['availability', 'pending_review', 'new_leads', 'leads'];
export const TEAM_PRESET = MODULES.filter((m) => m.team).map((m) => m.key);

const loaded = (clients) => (clients || []).filter((c) => c && c.projectData && !c._metaOnly);
const dayOf = (iso) => (iso ? String(iso).slice(0, 10) : '');
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const nameOf = (c) => c.meta?.name || 'Project';
const closedList = (names) => (names && names.length ? names : ['Done']);

// ---- availability ------------------------------------------------------------------------------------------------
// Monday to Friday of the week that holds `anchorDay` (YYYY-MM-DD), moved by weekOffset weeks.
export function weekDays(anchorDay, weekOffset = 0) {
    const d = new Date(`${anchorDay}T00:00:00Z`);
    const dow = (d.getUTCDay() + 6) % 7;                       // Monday = 0
    d.setUTCDate(d.getUTCDate() - dow + weekOffset * 7);
    return Array.from({ length: 5 }, (_, i) => { const x = new Date(d); x.setUTCDate(d.getUTCDate() + i); return x.toISOString().slice(0, 10); });
}

// Today's date (YYYY-MM-DD) in US Eastern time, so a day rolls over at midnight Eastern whatever the browser's own clock says.
export function easternDay(date = new Date()) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

const isWeekendUtc = (d) => { const w = d.getUTCDay(); return w === 0 || w === 6; };
function stepWeekdays(d, n) {
    const step = n < 0 ? -1 : 1;
    for (let left = Math.abs(n); left > 0;) { d.setUTCDate(d.getUTCDate() + step); if (!isWeekendUtc(d)) left--; }
    return d;
}

// A rolling run of `count` working days (Monday to Friday) that STARTS on anchorDay, or on the next Monday when
// anchorDay is a weekend. offset moves the whole run by that many runs (1 = the next `count` working days).
export function rollingDays(anchorDay, offset = 0, count = 5) {
    const d = new Date(`${anchorDay}T00:00:00Z`);
    while (isWeekendUtc(d)) d.setUTCDate(d.getUTCDate() + 1);
    if (offset) stepWeekdays(d, offset * count);
    const out = [d.toISOString().slice(0, 10)];
    while (out.length < count) { stepWeekdays(d, 1); out.push(d.toISOString().slice(0, 10)); }
    return out;
}

// The working days of the calendar month that holds anchorDay (moved by monthOffset months), grouped into Monday-to-Friday
// weeks. Returns { label: 'November 2026', weeks: [[day, ...], ...] }; the first and last week may be short.
export function monthWeeks(anchorDay, monthOffset = 0) {
    const a = new Date(`${anchorDay}T00:00:00Z`);
    const first = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + monthOffset, 1));
    const month = first.getUTCMonth();
    const weeks = [];
    let cur = [];
    for (const d = new Date(first); d.getUTCMonth() === month; d.setUTCDate(d.getUTCDate() + 1)) {
        if (isWeekendUtc(d)) continue;
        if (d.getUTCDay() === 1 && cur.length) { weeks.push(cur); cur = []; }
        cur.push(d.toISOString().slice(0, 10));
    }
    if (cur.length) weeks.push(cur);
    return { label: first.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }), weeks };
}

// people: names. capacityFor(name, day) -> hours available; loadFor(name, day) -> hours already spoken for.
// Returns [{ name, days: [{ day, free }], total }]. free is never below 0.
export function availabilityGrid({ people, days, capacityFor, loadFor }) {
    return (people || []).map((name) => {
        const cells = days.map((day) => ({ day, free: Math.max(0, Math.round(((Number(capacityFor(name, day)) || 0) - (Number(loadFor(name, day)) || 0)) * 10) / 10) }));
        return { name, days: cells, total: Math.round(cells.reduce((s, c) => s + c.free, 0) * 10) / 10 };
    });
}

// ---- pending client review ---------------------------------------------------------------------------------------
// reviews: rows from the reviews table with status 'sent'; itemsByReview: review id -> review_items rows.
export function pendingReviewRollup({ reviews, itemsByReview, clientsById, today }) {
    return (reviews || []).filter((r) => r.status === 'sent').map((r) => {
        const open = (itemsByReview?.[r.id] || []).filter((i) => i.outcome === 'pending').length;
        return { reviewId: r.id, clientId: r.client_id, client: clientsById?.[r.client_id]?.meta?.name || 'Project', open, sentBy: r.sent_by || '',
                 followUpOwner: r.follow_up_owner || '', day: dayOf(r.sent_at), age: r.sent_at ? Math.max(0, daysBetween(dayOf(r.sent_at), today)) : null };
    }).filter((x) => x.open > 0).sort((a, b) => (b.age ?? 0) - (a.age ?? 0));
}

// Closed implementation tasks not in any review for minDays or more. Which tasks count as implementation work is decided by
// isImplementation (a follow-up after an intro call, a client ask or a housekeeping task is not something the client reviews).
export function readyNotSent({ clients, reviewedTaskIds, closedNames, today, minDays = 3, isImplementation }) {
    if (typeof isImplementation !== 'function') throw new Error('readyNotSent needs isImplementation to tell implementation tasks from other tasks.');
    const out = [];
    loaded(clients).forEach((c) => {
        const names = closedList(closedNames);
        const items = (c.projectData.clientTasks || []).filter((t) => t && !t.consolidatedFollowUp && isTaskClosed(t, names) && t.status !== 'Approved'
            && isImplementation(t) && t.completedAt && !reviewedTaskIds?.has(`${c.id}:${t.id}`) && daysBetween(dayOf(t.completedAt), today) >= minDays && daysBetween(dayOf(t.completedAt), today) <= 30);
        if (items.length) out.push({ clientId: c.id, client: nameOf(c), count: items.length, age: Math.max(...items.map((t) => daysBetween(dayOf(t.completedAt), today))) });
    });
    return out.sort((a, b) => b.age - a.age);
}

// ---- new leads: projects in the New Lead status (auto-detected or made with the lead button) ----------------------
// age = days since the project entered New Lead (status history first, creation date as the fallback).
export function newLeads({ clients, today }) {
    const out = [];
    loaded(clients).filter((c) => c.meta?.status === 'New Lead').forEach((c) => {
        const hist = (c.meta.statusHistory || []).filter((e) => e && e.to === 'New Lead' && e.at).sort((a, b) => String(b.at).localeCompare(String(a.at)));
        const since = hist[0]?.at || c.meta.createdDate || '';
        out.push({ clientId: c.id, client: nameOf(c), source: c.meta.leadSource || '', age: since ? Math.max(0, daysBetween(dayOf(since), today)) : 0 });
    });
    return out.sort((a, b) => b.age - a.age);
}

// ---- leads waiting on scoping ------------------------------------------------------------------------------------
// Pre-client projects (Discovery) with something owed. "us" = a lead task is open; "client" = the quote went out and the
// sheet is in Drafting.
export function leadsWaiting({ clients, closedNames, today, roundStatusOf }) {
    const names = closedList(closedNames);
    const out = [];
    loaded(clients).filter((c) => ['New Lead', 'Discovery', 'Scoping'].includes(c.meta?.status)).forEach((c) => {
        const open = (c.projectData.clientTasks || []).filter((t) => t && t.leadTaskKind && !isTaskClosed(t, names));
        if (open.length) {
            const t = open.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))[0];
            out.push({ clientId: c.id, client: nameOf(c), waitingOn: 'us', what: ({ prepare_quote: 'Prepare quote', scope_project: 'Scope project', follow_up_intro: 'Follow up with lead' })[t.leadTaskKind] || 'Offer paid scoping',
                       age: t.createdAt ? Math.max(0, daysBetween(dayOf(t.createdAt), today)) : 0, late: !!(t.dueDate && t.dueDate < today) });
            return;
        }
        const drafting = (c.projectData.scopingSheets || []).some((s) => s && s.kind !== 'maintenance' && s.id !== 'maintenance'
            && [...new Set((s.lineItems || []).map((i) => i && i.round).filter((r) => r !== undefined && r !== null && r !== ''))].some((r) => ['Drafting', 'Sent'].includes(roundStatusOf(s, String(r)))));
        if (drafting) {
            const sent = (c.projectData.scopingSheets || []).some((s) => s && s.kind !== 'maintenance' && s.id !== 'maintenance'
                && [...new Set((s.lineItems || []).map((i) => i && i.round).filter((r) => r !== undefined && r !== null && r !== ''))].some((r) => roundStatusOf(s, String(r)) === 'Sent'));
            out.push({ clientId: c.id, client: nameOf(c), waitingOn: 'client', what: sent ? 'Quote sent' : 'Quote in Drafting', age: 0, late: false });
        }
    });
    return out.sort((a, b) => (a.waitingOn === b.waitingOn ? b.age - a.age : a.waitingOn === 'us' ? -1 : 1));
}

// ---- client follow-ups due ---------------------------------------------------------------------------------------
export function followUpsDue({ clients, closedNames, today, withinDays = 5 }) {
    const names = closedList(closedNames);
    const out = [];
    loaded(clients).forEach((c) => {
        const t = (c.projectData.clientTasks || []).find((x) => x && x.consolidatedFollowUp && !isTaskClosed(x, names));
        if (!t || !t.dueDate) return;
        const due = dayOf(t.dueDate);
        if (daysBetween(today, due) > withinDays) return;
        out.push({ clientId: c.id, client: nameOf(c), owner: t.assignee || '', due, overdueDays: due < today ? daysBetween(due, today) : 0 });
    });
    return out.sort((a, b) => a.due.localeCompare(b.due));
}

// ---- waiting on client by age ------------------------------------------------------------------------------------
export function waitingByAge({ clients, closedNames, today, isClientWaiting, minDays = 3 }) {
    const names = closedList(closedNames);
    const out = [];
    loaded(clients).forEach((c) => {
        const waiting = (c.projectData.clientTasks || []).filter((t) => t && !t.consolidatedFollowUp && !isTaskClosed(t, names) && isClientWaiting(t.status) && (t.statusChangedAt || t.createdAt));
        const ages = waiting.map((t) => Math.max(0, daysBetween(dayOf(t.statusChangedAt || t.createdAt), today))).filter((a) => a >= minDays);
        if (ages.length) out.push({ clientId: c.id, client: nameOf(c), count: ages.length, oldest: Math.max(...ages) });
    });
    return out.sort((a, b) => b.oldest - a.oldest);
}

// ---- hours blocks nearing limits ---------------------------------------------------------------------------------
// The open 80 / 90 / 95 / 100% reminder tasks (made by core/client-work-rules.js) are the record of a block that needs
// attention, so this lists them.
export function hoursBlocksNearing({ clients, closedNames }) {
    const names = closedList(closedNames);
    const out = [];
    loaded(clients).forEach((c) => {
        (c.projectData.clientTasks || []).filter((t) => t && t.createdBy === 'maintenance' && !isTaskClosed(t, names)
            && /(\d+)% of (?:plan|prepaid) hours used|hours used up/i.test(String(t.title || ''))).forEach((t) => {
            const m = /(\d+)% of/i.exec(t.title || '');
            out.push({ clientId: c.id, client: nameOf(c), pct: m ? Number(m[1]) : 100, taskId: t.id });
        });
    });
    return out.sort((a, b) => b.pct - a.pct);
}

// ---- currently in review (soonest to end first) -----------------------------------------------------------------------------------------
export function reviewsEnding({ clients, today }) {
    const out = [];
    loaded(clients).forEach((c) => {
        Object.values(c.projectData.roundStates || {}).forEach((st) => {
            if (!st || st.status !== 'in_review' || !st.reviewEnd) return;
            const left = daysBetween(today, dayOf(st.reviewEnd));
            if (left < 0) return;   // every round in review is listed; it is gone the day after its end date
            out.push({ clientId: c.id, client: nameOf(c), round: st.round, ends: dayOf(st.reviewEnd), daysLeft: left });
        });
    });
    return out.sort((a, b) => a.daysLeft - b.daysLeft);
}

// ---- maintenance plans expiring ----------------------------------------------------------------------------------
// Ongoing Maintenance clients whose active plan period ends within the next `withinDays` days (today counts), plus OVERDUE
// renewals: the client's latest period has already ended, is marked Renewing, and no later period has been added. periods are
// the rows of maintenance_plan_period (they live in the database, not the project JSON). A client whose next period has
// already been started (one beginning after this one ends) is left out, since it has been renewed. Overdue first (longest
// overdue at the top), then soonest to end.
export function plansExpiring({ clients, periods, today, withinDays = 60, isOngoing }) {
    const byClient = new Map();
    (periods || []).forEach((p) => { if (p && p.client_id && p.due_date) (byClient.get(String(p.client_id)) || byClient.set(String(p.client_id), []).get(String(p.client_id))).push(p); });
    const out = [];
    (clients || []).filter((c) => c && !c._metaOnly && isOngoing(c)).forEach((c) => {
        const mine = byClient.get(String(c.id)) || [];
        const renewed = (p) => mine.some((q) => q !== p && dayOf(q.start_date) > dayOf(p.due_date));
        const row = (p, left) => ({ clientId: c.id, client: nameOf(c), ends: dayOf(p.due_date), daysLeft: left, overdueDays: left < 0 ? -left : 0, overdue: left < 0, renewing: !!p.renewing, tier: p.tier || '' });
        mine.filter((p) => p.status === 'active').forEach((p) => {
            const left = daysBetween(today, dayOf(p.due_date));
            if (left >= 0 && left <= withinDays && !renewed(p)) out.push(row(p, left));
        });
        // Overdue renewal: only the latest period counts, whatever its status (a closed one with nothing after it still counts).
        const latest = [...mine].sort((a, b) => dayOf(b.start_date).localeCompare(dayOf(a.start_date)))[0];
        if (latest && latest.renewing && dayOf(latest.due_date) < today && !renewed(latest)) out.push(row(latest, daysBetween(today, dayOf(latest.due_date))));
    });
    return out.sort((a, b) => (a.overdue === b.overdue ? 0 : a.overdue ? -1 : 1) || a.daysLeft - b.daysLeft || a.client.localeCompare(b.client));
}
