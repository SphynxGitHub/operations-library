//======================= FEATURES / MAINTENANCE =======================//
// Two tabs for clients in maintenance (the logic is in core/maintenance.js):
//   Maintenance & Hours   the annual plan period (Ongoing Maintenance only) and the hours grants it holds
//   Client Requests       plain requests, no round, served first come, first served (Ongoing Maintenance only)
// Plan periods and grants are rows in the database; client requests are lines on a second, always-approved
// scoping sheet, so their tasks, statuses, tags and the dashboard work as for any request.

import { state, esc, uid, db, getActiveClient, persist, loadFullClient, updateAndSync } from '../core/data.js';
import { getRequestTypes } from '../core/requests.js';
import { deriveWorkStatus, WORK_STATUS_LABELS } from '../core/work-status.js';
import { assigneeForRole } from '../core/testing.js';
import {
    maintenanceMode, ONGOING, ADHOC, periodProgress, planStartPeriod, planEditPeriod, planClosePeriod, planUpgradeTier, planAdHocPurchase,
    ensureMaintenanceSheet, maintenanceSheetOf, isMaintenanceSheet, buildMaintenanceRequest, maintenanceRequests, requestAgeDays, REQUEST_SOURCES,
    validDate, addDaysIso, daysBetween, periodDue, maintenanceTabAllowed,
    MAINTENANCE_TIERS, tierByTitle, tierForHours, periodTierTitle, periodTimeEntries, summarizePeriodTime,
    allocateHours, entryKey, planEditGrant, adHocExpiry, GRANT_STATUSES, grantStart, latestGrant,
    planPriorPeriod, manualUsedHours, noteWithoutMarker, carryoverExpiry,
    isCoachingClient, meetingTimeEntries, MEETING_ENTRY_PREFIX, grantRank,
} from '../core/maintenance.js';
import { isClientTask, isTaskBillableForHours, stampBillableFor } from '../core/billable.js';
import { markClientDirty } from '../core/data.js';

export function todayIso(now = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
const niceDate = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '');
const hoursText = (n) => `${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 3 })} h`;
const SOURCE_LABEL = Object.fromEntries(REQUEST_SOURCES.map((s) => [s.key, s.label]));
const GRANT_LABEL = { plan_allotment: 'Plan allotment', courtesy_carryover: 'Courtesy carryover', ad_hoc_purchase: 'Ad hoc purchase' };
// A coaching client's prepaid hours are stored as ad hoc purchases (same grant, same expiry rules); only the name differs.
const syncGrantLabel = (client) => { GRANT_LABEL.ad_hoc_purchase = isCoachingClient(client) ? 'Prepaid hours' : 'Ad hoc purchase'; };

// ---------------- the database side ----------------
OL._maint = OL._maint || {};

// Meetings (calendar events linked to the client) that have started and have time logged. Staff read them from
// the calendar table; a client login cannot, so it gets null and uses the copy staff saved on the project.
const MEETING_COLS = 'id, title, start, end, all_day, assignee, assignees, billable, logged_hours, logged_hours_source';
const MEETING_COLS_BASIC = 'id, title, start, end, all_day, assignee, assignees, billable, logged_hours';
async function loadMeetingEvents(clientId) {
    if (window.IS_GUEST || (window.OL?.isClientLogin && window.OL.isClientLogin())) return null;
    const run = (cols) => db.from('calendar_events').select(cols).eq('linked_client_id', clientId).eq('all_day', false)
        .gt('logged_hours', 0).lte('start', new Date().toISOString()).order('start', { ascending: false }).limit(2000);
    let r = await run(MEETING_COLS);
    if (r.error) r = await run(MEETING_COLS_BASIC);          // logged_hours_source not added yet (migration not run)
    return r.error ? null : (r.data || []);
}

export async function loadMaintenanceData(clientId, { meetings = true } = {}) {
    const slot = OL._maint[clientId] = OL._maint[clientId] || { periods: [], grants: [], loaded: false };
    slot.loading = true;
    try {
        if (meetings) slot.events = await loadMeetingEvents(clientId);
        const [p, g] = await Promise.all([
            db.from('maintenance_plan_period').select('*').eq('client_id', clientId).order('start_date', { ascending: false }),
            db.from('hours_grant').select('*').eq('client_id', clientId).order('expires_on', { ascending: true }),
        ]);
        if (p.error) throw p.error;
        if (g.error) throw g.error;
        slot.periods = p.data || []; slot.grants = g.data || []; slot.error = '';
        slot.loadedAt = Date.now();
        // A courtesy carryover with tasks set aside for it closes once all of those tasks are done.
        try { await autoCloseSetAsideGrants(clientId, slot); } catch (e) { slot.autoCloseError = e.message || String(e); console.error('Could not auto-close a set-aside carryover:', e); }
        // Reminders as the active plan period nears its end (2 months and 2 weeks out). One per period per date.
        try { if (typeof OL.syncPeriodReminders === 'function') OL.syncPeriodReminders(clientId, slot.periods); } catch (e) { console.warn('Period reminders failed:', e); }
        runHoursAlerts(clientId, slot);
    } catch (err) {
        slot.error = err.message || 'Could not load';
    } finally {
        slot.loaded = true; slot.loading = false;
    }
    return slot;
}

// A courtesy carryover that has tasks set aside for it is held for them (see ledgerFor). When every one of those tasks is
// done, the carryover closes: its status becomes expired and the hours not used are written off, so it no longer shows
// as hours available. Time already logged stays charged to it. Staff only, and only once the meeting time is known (the
// unused hours are worked out from everything logged). Throws if the save fails.
async function autoCloseSetAsideGrants(clientId, slot) {
    if (window.IS_GUEST || !canManage() || !Array.isArray(slot.events)) return;
    const client = state.clients?.[clientId];
    if (!client || client._metaOnly || !client.projectData) return;
    const tasks = client.projectData.clientTasks || [];
    const closed = new Set(closedNames());
    const due = (slot.grants || []).filter((g) => g.source === 'courtesy_carryover' && g.status === 'active').filter((g) => {
        const set = tasks.filter((t) => t && String(t.hoursGrantId || '') === String(g.id));
        return set.length > 0 && set.every((t) => closed.has(String(t.status)));
    });
    if (!due.length) return;
    syncGrantLabel(client);
    const ledger = ledgerFor(client, slot);
    for (const g of due) {
        const unused = Math.max(0, Math.round((Number(g.hours_granted || 0) - usedHoursOf(ledger, g)) * 100) / 100);
        const { error } = await db.from('hours_grant').update({ status: 'expired', hours_expired: unused }).eq('id', g.id);
        if (error) throw new Error(`Could not close the courtesy carryover ${g.id}: ${error.message}`);
        g.status = 'expired'; g.hours_expired = unused;
    }
}

// 80 / 90 / 95 / 100% reminders for maintenance and prepaid coaching blocks (see planHoursAlerts in
// core/client-work-rules.js). Staff only, and only once the hours are known (meetings loaded).
function runHoursAlerts(clientId, slot) {
    try {
        const client = state.clients?.[clientId];
        if (!client || client._metaOnly || !client.projectData || window.IS_GUEST || !canManage()) return;
        if (!(maintenanceMode(client) !== null || isCoachingClient(client))) return;
        if (!Array.isArray(slot.events) || !slot.grants?.length || typeof OL.syncHoursAlerts !== 'function') return;
        const ledger = ledgerFor(client, slot);
        const blocks = ledger.current.map((g) => ({ id: g.id, kind: g.source === 'plan_allotment' ? 'plan' : 'prepaid', hours: Number(g.hours_granted || 0), used: usedHoursOf(ledger, g), endsOn: g.expires_on }));
        OL.syncHoursAlerts(clientId, blocks);
    } catch (e) { console.warn('Hours reminders skipped:', e); }
}

const friendly = (err) => (err && err.code === '23505' ? 'That would duplicate something that already exists (a client can have only one active plan period). Reload and try again.' : (err?.message || 'Something went wrong.'));

async function writeAll(steps) {
    for (const step of steps) {
        const { error } = await step();
        if (error) return error;
    }
    return null;
}

export async function savePeriodStart(clientId, { start, allotment, renewing }) {
    const plan = planStartPeriod({ clientId, start, allotment, renewing });
    if (plan.error) return { error: plan.error };
    const { data, error } = await db.from('maintenance_plan_period').insert(plan.period).select('id').single();
    if (error) return { error: friendly(error) };
    if (plan.grant) {
        const g = await db.from('hours_grant').insert({ ...plan.grant, period_id: data.id });
        if (g.error) return { error: friendly(g.error) };
    }
    return { ok: true };
}

// An earlier plan period recorded by hand (see planPriorPeriod in core/maintenance.js).
export async function savePriorPeriod(clientId, opts) {
    const plan = planPriorPeriod({ clientId, ...opts, today: todayIso() });
    if (plan.error) return { error: plan.error };
    const { data, error } = await db.from('maintenance_plan_period').insert(plan.period).select('id').single();
    if (error) return { error: friendly(error) };
    const a = await db.from('hours_grant').insert({ ...plan.allotment, period_id: data.id });
    if (a.error) return { error: friendly(a.error) };
    if (plan.carryover) {
        const c = await db.from('hours_grant').insert({ ...plan.carryover, period_id: data.id });
        if (c.error) return { error: friendly(c.error) };
    }
    return { ok: true };
}

export async function savePeriodEdit(period, grants, patch) {
    const plan = planEditPeriod({ period, grants, patch });
    if (plan.error) return { error: plan.error };
    const error = await writeAll([
        () => db.from('maintenance_plan_period').update(plan.periodUpdate).eq('id', period.id),
        ...plan.grantUpdates.map((u) => () => db.from('hours_grant').update(u.patch).eq('id', u.id)),
        ...(plan.newAllotment ? [() => db.from('hours_grant').insert(plan.newAllotment)] : []),
    ]);
    return error ? { error: friendly(error) } : { ok: true };
}

export async function savePeriodClose(period, opts) {
    const plan = planClosePeriod({ period, ...opts });
    const error = await writeAll([() => db.from('maintenance_plan_period').update(plan.periodUpdate).eq('id', period.id)]);
    if (error) return { error: friendly(error) };
    if (plan.carryover) { const c = await db.from('hours_grant').insert(plan.carryover); if (c.error) return { error: friendly(c.error) }; }
    if (plan.next && !plan.next.error) {
        const n = await db.from('maintenance_plan_period').insert(plan.next.period).select('id').single();
        if (n.error) return { error: friendly(n.error) };
        if (plan.next.grant) { const g = await db.from('hours_grant').insert({ ...plan.next.grant, period_id: n.data.id }); if (g.error) return { error: friendly(g.error) }; }
    } else if (plan.next && plan.next.error) return { error: plan.next.error };
    return { ok: true };
}

export async function savePeriodUpgrade(period, grants, opts) {
    const plan = planUpgradeTier({ period, grants, ...opts });
    if (plan.error) return { error: plan.error };
    const u = await db.from('maintenance_plan_period').update(plan.periodUpdate).eq('id', period.id);
    if (u.error) return { error: friendly(u.error) };
    if (plan.grantUpdate) { const g = await db.from('hours_grant').update(plan.grantUpdate.patch).eq('id', plan.grantUpdate.id); if (g.error) return { error: friendly(g.error) }; }
    const n = await db.from('maintenance_plan_period').insert(plan.next.period).select('id').single();
    if (n.error) return { error: friendly(n.error) };
    if (plan.next.grant) { const g = await db.from('hours_grant').insert({ ...plan.next.grant, period_id: n.data.id }); if (g.error) return { error: friendly(g.error) }; }
    if (plan.carryover) { const c = await db.from('hours_grant').insert(plan.carryover); if (c.error) return { error: friendly(c.error) }; }
    return { ok: true };
}

export async function saveAdHoc(clientId, opts) {
    const plan = planAdHocPurchase({ clientId, ...opts });
    if (plan.error) return { error: plan.error };
    const { error } = await db.from('hours_grant').insert(plan.grant);
    return error ? { error: friendly(error) } : { ok: true };
}

// ---------------- Maintenance & Hours ----------------
// Clients can read this page; managing periods and purchases is for Sphynx staff and partners.
const canManage = () => !(window.OL?.isClientLogin && window.OL.isClientLogin());
const slotFor = (clientId) => OL._maint[clientId] || { periods: [], grants: [], loaded: false };
const val = (id) => document.getElementById(id)?.value ?? '';
const checked = (id) => !!document.getElementById(id)?.checked;

const CARRY_COLOR = '#BA7517', PLAN_COLOR = '#1D9E75';
const GRANT_COLOR = { plan_allotment: '#22c55e', courtesy_carryover: CARRY_COLOR, ad_hoc_purchase: '#a78bfa' };      // the carryover is the same amber on the bar above and on its card
// The plan allotment and the courtesy carryover from the old plan period are one pool of plan hours (time is charged to the
// carryover first). null when there is no carryover to fold in. Blocks held for specific tasks stay out of it.
function planMerge(ledger) {
    const pool = poolOf(ledger);
    const plans = pool.filter((g) => g.source === 'plan_allotment').sort(newestBlockFirst);   // more than one after an upgrade or downgrade mid-term
    const carries = plans.length ? pool.filter((g) => g.source === 'courtesy_carryover') : [];
    return carries.length || plans.length > 1 ? { plan: plans[0], plans, carries } : null;
}
function planMergeFigures(ledger, m) {
    const carryTotal = m.carries.reduce((t, g) => t + Number(g.hours_granted || 0), 0);
    const carryUsed = m.carries.reduce((t, g) => t + usedHoursOf(ledger, g), 0);
    const planTotal = m.plans.reduce((t, g) => t + Number(g.hours_granted || 0), 0), planUsed = m.plans.reduce((t, g) => t + usedHoursOf(ledger, g), 0);
    const total = carryTotal + planTotal, used = carryUsed + planUsed;
    const carryEnds = m.carries.map((g) => String(g.expires_on).slice(0, 10)).sort()[0] || '';
    return { carryTotal, carryUsed, planTotal, planUsed, total, used, left: Math.round((total - used) * 1000) / 1000, carryEnds, planEnds: m.plans.map((g) => String(g.expires_on).slice(0, 10)).sort().pop(), planParts: m.plans.map((g) => Number(g.hours_granted || 0)), hasCarry: m.carries.length > 0 };
}
// One bar for both: the carryover hours first (amber), then the plan hours (teal), a divider where the carryover ends.
// After a mid-term tier change: one gapped bar, a block per tier sized by its hours, each filled with the hours used from it.
function tiersBarHtml(f, height) {
    const gap = 3, usable = f.tiers.length - 1;
    const blocks = f.tiers.map((t) => {
        const share = f.total > 0 ? (t.hours / f.total) * 100 : 100 / f.tiers.length;
        const fill = t.hours > 0 ? Math.min(100, (t.used / t.hours) * 100) : 0;
        return { share, fill, t };
    });
    return `<div style="display:flex; height:${height}px; border-radius:6px; overflow:hidden; gap:${gap}px; margin-top:8px;">
            ${blocks.map((b) => `<div style="flex:${b.share} 1 0; min-width:6px; background:rgba(148,163,184,0.25); position:relative;"><div style="position:absolute; left:0; top:0; height:100%; width:${b.fill}%; background:${b.t.over ? '#ef4444' : PLAN_COLOR};"></div></div>`).join('')}</div>
        <div class="tiny muted" style="display:flex; gap:${gap}px; margin-top:6px;">
            ${blocks.map((b) => `<span style="flex:${b.share} 1 0; min-width:6px; white-space:nowrap;">${esc(hoursText(b.t.used))} of ${esc(hoursText(b.t.hours))} used</span>`).join('')}</div>`;
}
function planMergeBarHtml(f, { height = 10, label = true } = {}) {
    if (f.tiers && f.tiers.length > 1 && !f.hasCarry) return tiersBarHtml(f, height + 2);
    const w = (h) => (f.total > 0 ? Math.min(100, (h / f.total) * 100) : 0);
    const divider = w(f.carryTotal);
    return `<div style="position:relative; margin-top:${label && f.hasCarry ? 22 : 8}px;">
        ${label && f.hasCarry ? `<div style="position:absolute; left:${divider}%; top:-17px; transform:translateX(-50%); font-size:11px; white-space:nowrap;" class="muted">Carryover ends ${esc(niceDate(f.carryEnds))}*</div>` : ''}
        <div style="display:flex; height:${height}px; border-radius:6px; background:rgba(148,163,184,0.25); overflow:hidden;">
            <div style="width:${w(f.carryUsed)}%; background:${CARRY_COLOR};"></div><div style="width:${w(f.planUsed + Math.max(0, f.carryUsed - f.carryTotal))}%; background:${f.left < 0 ? '#ef4444' : PLAN_COLOR};"></div></div>
        ${f.hasCarry ? `<div style="position:absolute; left:${divider}%; top:-3px; height:${height + 6}px; border-left:1.5px solid var(--text);"></div>` : ''}</div>
        <div class="tiny muted" style="display:flex; gap:14px; flex-wrap:wrap; margin-top:8px;">
            ${f.hasCarry ? `<span><span style="display:inline-block; width:10px; height:10px; border-radius:2px; background:${CARRY_COLOR}; margin-right:5px; vertical-align:-1px;"></span>Carryover used ${esc(hoursText(f.carryUsed))} of ${esc(hoursText(f.carryTotal))}</span>` : ''}
            <span><span style="display:inline-block; width:10px; height:10px; border-radius:2px; background:${PLAN_COLOR}; margin-right:5px; vertical-align:-1px;"></span>Plan used ${esc(hoursText(f.planUsed))} of ${esc(hoursText(f.planTotal))}</span></div>`;
}
// "2 h + 20 h plan allotment + 6.39 h courtesy carryover = 28.39 h available"
const planMergeSummary = (f) => `${f.planParts.map((h) => hoursText(h)).join(' + ')} plan allotment${f.planParts.length > 1 ? 's' : ''}${f.hasCarry ? ` + ${hoursText(f.carryTotal)} courtesy carryover` : ''} = ${hoursText(f.total)} available`;
const planMergeFootnote = (f) => (f.tiers && f.tiers.length > 1 && !f.hasCarry) ? '' : !f.hasCarry ? (f.planParts.length > 1 ? `<div class="tiny muted" style="margin-top:6px;">*Hours from the plan tier before and after a mid-term change, added together.</div>` : '') : `<div class="tiny muted" style="margin-top:6px;">*Courtesy hours carried over from the old plan period. Any not used by ${esc(niceDate(f.carryEnds))} expire. The plan hours run to ${esc(niceDate(f.planEnds))}.</div>`;

const durText = (min) => { const a = Math.abs(Math.round(min)); const h = Math.floor(a / 60), m = a % 60; return (min < 0 ? '−' : '') + (h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`); };
const grantShort = (g) => `${GRANT_LABEL[g.source] || g.source} · ${hoursText(g.hours_granted)}${g.source === 'plan_allotment' ? '' : ` · exp ${niceDate(g.expires_on)}`}`;

// ---------------- the hours ledger ----------------
// Every time entry on the client's own Sphynx work (client tasks excluded) across the dates any grant covers, and
// which grant each billable hour comes out of (core/maintenance.js allocateHours). Staff resolve billable status
// live; a client login uses what staff last saved on the task.
// Meetings count as time: staff read them from the calendar, a client login reads the copy staff saved on the project.
const meetingsKnown = (client, slot) => Array.isArray(slot.events) || Array.isArray(client.projectData?.meetingTimeLog);
function meetingEntriesFor(client, slot, period) {
    if (Array.isArray(slot.events)) return meetingTimeEntries(slot.events, period);
    const saved = client.projectData?.meetingTimeLog;
    return Array.isArray(saved) ? saved.filter((e) => e && (!period || (e.date >= period.start_date && e.date <= period.due_date))) : [];
}
// The time an automation rule logged when it made a meeting task was just the scheduled length; once the meeting
// itself is counted (with Zoom's real length, or what someone confirmed) those entries are left out.
const taskTimeOpts = (client, slot) => ({
    include: (t) => !isClientTask(t, client),
    isBillable: (t) => isTaskBillableForHours(t, client),
    skipSources: meetingsKnown(client, slot) ? ['automation'] : [],
});
function allEntries(client, slot, tasks, period, opts) {
    return [...periodTimeEntries(tasks, period, opts), ...meetingEntriesFor(client, slot, period)]
        .sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}
// Staff: save the client's meeting time on the project so a client login (which cannot read the calendar) counts the same hours.
function stampMeetingTime(client, slot) {
    if (window.IS_GUEST || !Array.isArray(slot.events) || !client.projectData) return false;
    const cutoff = todayIso(new Date(Date.now() - 730 * 86400000));
    const entries = meetingTimeEntries(slot.events, null).filter((e) => e.date >= cutoff);
    if (JSON.stringify(entries) === JSON.stringify(client.projectData.meetingTimeLog || [])) return false;
    client.projectData.meetingTimeLog = entries;
    return true;
}
const openEntryJs = (clientId, taskId) => String(taskId).startsWith(MEETING_ENTRY_PREFIX)
    ? `OL.openCalendarEventModal('${esc(String(taskId).slice(MEETING_ENTRY_PREFIX.length))}')`
    : `OL.openTaskInContext && OL.openTaskInContext('${esc(clientId)}', '${esc(taskId)}')`;

function ledgerFor(client, slot) {
    const today = todayIso();
    const tasks = client.projectData?.clientTasks || [];
    const grants = slot.grants || [];
    const allocations = {};
    tasks.forEach((t) => { if (t && t.hoursGrantId && grants.some((g) => String(g.id) === String(t.hoursGrantId))) allocations[t.id] = t.hoursGrantId; });
    const days = grants.flatMap((g) => [grantStart(g), String(g.expires_on).slice(0, 10)]).filter(Boolean).sort();
    const opts = taskTimeOpts(client, slot);
    const win = days.length ? { start_date: days[0], due_date: days[days.length - 1] > today ? days[days.length - 1] : today } : null;
    const entries = win ? allEntries(client, slot, tasks, win, opts) : [];
    const alloc = allocateHours({ entries, grants, allocations });
    const active = slot.periods.find((p) => p.status === 'active');
    // Hours available now: every plan allotment, carryover and purchase that hasn't expired (the old tier of a mid-period upgrade runs to the day before the new one starts).
    const current = grants.filter((g) => g.status !== 'expired' && String(g.expires_on).slice(0, 10) >= today
        && (g.source !== 'plan_allotment' || !!g.period_id))
        .sort((a, b) => grantRank(a) - grantRank(b) || String(a.expires_on).localeCompare(String(b.expires_on)));
    // A carryover or purchase with tasks set aside for it is HELD for those tasks: it can't fund other work, so it is
    // kept out of the hours available for new work (the pool) and shown on its own line. Without tasks set aside it
    // stays in the pool. That choice is made per block, from its "Set aside tasks" button.
    const heldIds = new Set(Object.values(allocations).map(String).filter((id) => { const g = grants.find((x) => String(x.id) === id); return g && g.source !== 'plan_allotment'; }));
    const held = current.filter((g) => heldIds.has(String(g.id)));
    const pool = current.filter((g) => !heldIds.has(String(g.id)));
    return { entries, alloc, allocations, current, held, pool, opts, tasks };
}
// Hours used out of a grant: time charged to it from the logs, plus any usage recorded by hand for an earlier plan period.
const usedHoursOf = (ledger, g) => Math.round((((ledger.alloc.usedMinutes[g.id] || 0) / 60) + manualUsedHours(g)) * 1000) / 1000;
// Blocks: each grant is a block of hours. A block is closed once its hours are used up; the OPEN block is the first
// one (a courtesy carryover first, then the plan hours, then any other purchase, soonest to expire first: the order time is charged in) that still has hours left. The
// paid / used / left figures describe the open block only, not every block added together.
const EPS = 1e-6;
const blockLeft = (ledger, g) => Math.round((Number(g.hours_granted || 0) - usedHoursOf(ledger, g)) * 1000) / 1000;
const isBlockClosed = (ledger, g) => Number(g.hours_granted || 0) > 0 && blockLeft(ledger, g) <= EPS;
const poolOf = (ledger) => ledger.pool || ledger.current;
const openBlockOf = (ledger) => poolOf(ledger).find((g) => !isBlockClosed(ledger, g)) || null;
// Hours used beyond every current block together (time that had nowhere left to go).
const overflowHours = (ledger) => Math.max(0, Math.round((poolOf(ledger).reduce((s, g) => s + usedHoursOf(ledger, g), 0) - poolOf(ledger).reduce((s, g) => s + Number(g.hours_granted || 0), 0)) * 1000) / 1000);
// What the bar and the summary email report: the open block, or, when every block is used up, the latest one at 100% (plus any overflow).
function currentBlockFigures(ledger) {
    const gs = poolOf(ledger); if (!gs.length) return null;
    const open = openBlockOf(ledger);
    if (open) { const total = Number(open.hours_granted || 0), used = usedHoursOf(ledger, open); return { grant: open, total, used, left: Math.round((total - used) * 1000) / 1000, open: true }; }
    const last = latestGrant(gs), total = Number(last.hours_granted || 0), over = overflowHours(ledger);
    return { grant: last, total, used: Math.round((total + over) * 1000) / 1000, left: -over, open: false };
}
const allocatedCount = (ledger, g) => Object.values(ledger.allocations).filter((id) => String(id) === String(g.id)).length;

// The tracking bar: one segment per grant available now (allotment, carryover, ad hoc), each filled by what's used.
// Per grant: the tasks whose time came out of it, and how much. A task whose time was split between grants (its
// entries ran past one grant's hours) shows in each, with only the part charged there, so nothing counts twice.
function grantTasks(ledger) {
    const entryByKey = new Map(ledger.entries.map((e) => [entryKey(e), e]));
    const out = {};           // grantId -> Map(taskId -> { title, minutes, over })
    const taskGrants = {};    // taskId -> Set(grantId)
    Object.entries(ledger.alloc.charges).forEach(([key, list]) => {
        const e = entryByKey.get(key); if (!e) return;
        list.forEach((c) => {
            const m = (out[c.grantId] = out[c.grantId] || new Map());
            const row = m.get(e.taskId) || { taskId: e.taskId, title: e.title, minutes: 0, over: false };
            row.minutes += c.minutes; row.over = row.over || !!c.over;
            m.set(e.taskId, row);
            (taskGrants[e.taskId] = taskGrants[e.taskId] || new Set()).add(String(c.grantId));
        });
    });
    return { byGrant: out, taskGrants };
}

// The headline: one line and bar per block of hours available now (courtesy carryover, plan allotment, purchases),
// newest block first. Each fills only to its own hours; any excess shows over on the most recent block alone.
function totalBarHtml(ledger, { nonBillableHours = 0, tiers = null, planYear = null } = {}) {
    const gs = ledger.current;
    if (!gs.length) return `<div class="tiny muted" style="margin-top:12px;">No hours available right now.${canManage() ? (GRANT_LABEL.ad_hoc_purchase === 'Prepaid hours' ? ' Log prepaid hours to add some.' : ' Add an ad hoc purchase or start a plan period.') : ''}</div>`;
    const allUsed = gs.every((g) => isBlockClosed(ledger, g));
    // Newest block on top (latest start, then latest expiry).
    // (A plan allotment is placed by its own start, not by an earlier covers-from date, so an upgraded period stays on top.)
    const newestFirst = gs.slice().sort(newestBlockFirst);
    // The plan allotment and the courtesy carryover from the old plan period read as ONE block of plan hours (one bar, a divider
    // where the carryover ends). Blocks held for specific tasks, and purchases, stay on their own rows.
    const merge = planYear ? null : planMerge(ledger);
    const folded = planYear ? planYear.foldIds : new Set(merge ? [...merge.carries, ...merge.plans.filter((g) => g.id !== merge.plan.id)].map((g) => String(g.id)) : []);
    const rows = newestFirst.filter((g) => !folded.has(String(g.id))).map((g) => {
        if (merge && g.id === merge.plan.id) {
            const f = { ...planMergeFigures(ledger, merge), tiers };
            const pct = f.total > 0 ? Math.round((f.used / f.total) * 100) : 0;
            const status = f.left < -EPS ? `<strong style="color:#ef4444;">${esc(hoursText(-f.left))} over</strong>` : f.left <= EPS ? 'used up' : `<strong>${esc(hoursText(f.left))} left</strong>`;
            return `<div style="margin:10px 0 0;">
                <div class="tiny" style="display:flex; justify-content:space-between; align-items:baseline; gap:10px; flex-wrap:wrap;">
                    <span style="${f.left < -EPS ? 'color:#ef4444;' : ''}"><strong>Plan hours</strong>: ${esc(hoursText(f.used))} of ${esc(hoursText(f.total))} used (${pct}%) · ${status}</span>
                    <span class="muted">Ends ${esc(niceDate(f.planEnds))}${f.tiers && f.tiers.length > 1 && !f.hasCarry ? '' : '*'}</span>
                </div>${planMergeBarHtml(f)}${planMergeFootnote(f)}</div>`;
        }
        const h = Number(g.hours_granted || 0), u = usedHoursOf(ledger, g);
        const carryNote = '';
        const left = Math.round((h - u) * 1000) / 1000, pct = h > 0 ? Math.round((u / h) * 100) : 0;
        const n = g.source !== 'plan_allotment' ? allocatedCount(ledger, g) : 0;
        const color = left < 0 ? '#ef4444' : pct >= 80 ? '#f59e0b' : GRANT_COLOR[g.source] || '#22c55e';
        const status = left < -EPS ? `<strong style="color:#ef4444;">${esc(hoursText(-left))} over</strong>` : left <= EPS ? 'used up' : `<strong>${esc(hoursText(left))} left</strong>`;
        return `<div style="margin:10px 0 0;">
            <div class="tiny" style="display:flex; justify-content:space-between; align-items:baseline; gap:10px; flex-wrap:wrap;">
                <span style="${left < -EPS ? 'color:#ef4444;' : ''}"><strong>${esc(GRANT_LABEL[g.source] || g.source)}</strong>${n ? ` <span class="pill tiny soft" title="Only the tasks set aside for it are charged to these hours">held for ${n} task${n === 1 ? '' : 's'}</span>` : ''}: ${esc(hoursText(u))} of ${esc(hoursText(h))} used (${pct}%) · ${status}</span>
                <span class="muted">${g.source === 'plan_allotment' ? 'ends' : 'expires'} ${esc(niceDate(g.expires_on))}</span>
            </div>
            <div style="height:8px; border-radius:6px; background:rgba(148,163,184,0.25); overflow:hidden; margin-top:4px;"><div style="height:100%; width:${Math.min(pct, 100)}%; background:${color};"></div></div>
            ${carryNote}
        </div>`;
    }).join('');
    return `
        <div style="margin:6px 0 4px;">${planYear ? planYear.html : ''}${rows}</div>
        ${nonBillableHours > 0 ? `<div class="tiny muted" style="margin:8px 0 4px;">${esc(hoursText(nonBillableHours))} non-billable, not counted</div>` : ''}
        ${allUsed ? `<div class="tiny" style="color:#f59e0b; margin:6px 0;">Every block of hours is used up. ${canManage() ? 'Add more hours before more billable time is logged.' : ''}</div>` : ''}
        ${ledger.alloc.unfundedMinutes > 0 ? `<div class="tiny" style="color:#f59e0b; margin-bottom:6px;">${esc(durText(ledger.alloc.unfundedMinutes))} of billable time falls outside every grant's dates.</div>` : ''}`;
}

// One card per grant: its own bar, and the tasks charged to it.
function grantCardHtml(client, g, ledger, gt) {
    const today = todayIso();
    const h = Number(g.hours_granted || 0); const u = usedHoursOf(ledger, g);
    const pct = h > 0 ? Math.round((u / h) * 100) : 0;
    const daysLeft = daysBetween(today, g.expires_on);
    const expired = g.status === 'expired' || daysLeft < 0;
    const color = u > h ? '#ef4444' : GRANT_COLOR[g.source] || '#22c55e';
    const n = allocatedCount(ledger, g);
    const tasks = [...(gt.byGrant[g.id]?.values() || [])].sort((a, b) => b.minutes - a.minutes);
    const open = OL._maintOpenGrant?.[g.id] ?? (!expired && tasks.length <= 8);
    const taskRows = tasks.map((t) => {
        const split = (gt.taskGrants[t.taskId]?.size || 0) > 1;
        const pinned = String(ledger.allocations[t.taskId] || '') === String(g.id);
        return `<div style="display:flex; justify-content:space-between; gap:10px; padding:5px 0; border-top:1px solid var(--line); cursor:pointer;" onclick="${openEntryJs(client.id, t.taskId)}">
            <span>${esc(t.title)}${pinned ? ' <span class="pill tiny soft" title="Set aside for this grant">set aside</span>' : ''}${split ? ' <span class="muted" title="Part of this task\'s time came out of another grant; only the part charged here is shown">(split)</span>' : ''}</span>
            <span style="white-space:nowrap; ${t.over ? 'color:#ef4444;' : ''}">${esc(durText(t.minutes))}</span>
        </div>`;
    }).join('');
    return `
        <div style="border:1px solid var(--line); border-left:3px solid ${GRANT_COLOR[g.source] || '#22c55e'}; border-radius:8px; padding:12px; margin-top:10px; ${expired ? 'opacity:0.7;' : ''}">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
                <div>
                    <div class="bold">${esc(GRANT_LABEL[g.source] || g.source)}${n && g.source !== 'plan_allotment' ? ` <span class="pill tiny soft" title="Only the tasks set aside for it are charged to these hours">held for ${n} task${n === 1 ? '' : 's'}</span>` : ''}${noteWithoutMarker(g.note) ? ` <span class="tiny muted" style="font-weight:400;">· ${esc(noteWithoutMarker(g.note))}</span>` : ''}</div>
                    <div class="tiny muted">${g.covers_from ? `${g.source === 'plan_allotment' ? 'Starts' : 'Purchased'} ${esc(niceDate(g.granted_on))} · covers ${esc(niceDate(g.covers_from))} to ${esc(niceDate(g.expires_on))}` : `${esc(niceDate(g.granted_on))} to ${esc(niceDate(g.expires_on))}`}${isBlockClosed(ledger, g) ? ' · <strong>closed (used up)</strong>' : ''}${!expired ? ` · <span style="${daysLeft <= 30 ? 'color:#f59e0b; font-weight:600;' : ''}">${daysLeft} day${daysLeft === 1 ? '' : 's'} left</span>` : ' · expired'}${g.status !== 'active' ? ` · ${esc(g.status.replace('_', ' '))}` : ''}${Number(g.hours_expired) > 0 ? ` · ${esc(hoursText(g.hours_expired))} written off` : ''}</div>
                </div>
                <div style="display:flex; align-items:center; gap:8px;">
                    <span class="tiny bold" style="color:${u > h ? '#ef4444' : 'var(--text)'};">${esc(hoursText(u))} of ${esc(hoursText(h))}</span>
                    ${g.source !== 'plan_allotment' && canManage() ? `<button class="btn tiny soft" onclick="OL.openGrantTasksModal('${esc(g.id)}')" title="Set tasks aside for these hours">Set aside tasks${n ? ` (${n})` : ''}…</button>
                    <button class="btn tiny soft" onclick="OL.openEditGrantModal('${esc(g.id)}')">Edit</button>` : ''}
                </div>
            </div>
            <div style="height:8px; border-radius:6px; background:rgba(148,163,184,0.25); overflow:hidden; margin:8px 0 4px;"><div style="height:100%; width:${Math.min(pct, 100)}%; background:${color};"></div></div>
            <div class="tiny muted" style="cursor:pointer; user-select:none;" onclick="OL._maintOpenGrant = OL._maintOpenGrant || {}; OL._maintOpenGrant['${esc(g.id)}'] = ${open ? 'false' : 'true'}; OL.renderMaintenancePage()">${open ? '▾' : '▸'} ${tasks.length} task${tasks.length === 1 ? '' : 's'} charged here</div>
            ${open ? `<div class="tiny" style="margin-top:4px;">${taskRows || '<div class="muted" style="padding:4px 0;">Nothing charged yet.</div>'}</div>` : ''}
        </div>`;
}

// Blocks are listed newest first, by the date each began (a purchase by its purchase date), then by expiry. A carryover begins the
// day its plan period ends, so it lands right after the period it came from.
const blockStart = (g) => String(g.granted_on || '').slice(0, 10);   // the date the block began or was bought (not an earlier covers-from date)
const newestBlockFirst = (a, b) => blockStart(b).localeCompare(blockStart(a)) || String(b.expires_on).localeCompare(String(a.expires_on));

// The plan allotment and its courtesy carryover as one card: one bar, the carryover (amber) then the plan hours (teal), and the
// tasks charged to either, tagged by which hours they came out of.
function planPeriodCardHtml(client, merge, ledger, gt) {
    const f = planMergeFigures(ledger, merge);
    const key = String(merge.plan.id);
    const pct = f.total > 0 ? Math.round((f.used / f.total) * 100) : 0;
    const daysLeft = daysBetween(todayIso(), f.planEnds);
    const carryLeft = Math.max(0, f.carryTotal - f.carryUsed);
    const carryDays = f.hasCarry ? daysBetween(todayIso(), f.carryEnds) : 0;
    const merged = [...merge.plans, ...merge.carries];
    const tag = (g) => (g.source === 'plan_allotment' ? 'Plan' : 'Carryover');
    const tasks = new Map();
    merged.forEach((g) => (gt.byGrant[g.id] ? [...gt.byGrant[g.id].values()] : []).forEach((t) => {
        const cur = tasks.get(t.taskId) || { ...t, minutes: 0, over: false, tags: new Set() };
        cur.minutes += t.minutes; cur.over = cur.over || t.over; cur.tags.add(tag(g)); tasks.set(t.taskId, cur);
    }));
    const list = [...tasks.values()].sort((a, b) => b.minutes - a.minutes);
    const open = OL._maintOpenGrant?.[key] ?? (list.length <= 8);
    const rows = list.map((t) => `<div style="display:flex; justify-content:space-between; gap:10px; padding:5px 0; border-top:1px solid var(--line); cursor:pointer;" onclick="${openEntryJs(client.id, t.taskId)}">
            <span>${esc(t.title)} ${[...t.tags].map((x) => `<span class="pill tiny soft">${x}</span>`).join(' ')}</span>
            <span style="white-space:nowrap; ${t.over ? 'color:#ef4444;' : ''}">${esc(durText(t.minutes))}</span></div>`).join('');
    return `
        <div style="border:1px solid var(--line); border-left:3px solid ${PLAN_COLOR}; border-radius:8px; padding:12px; margin-top:10px;">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap;">
                <div>
                    <div class="bold">Plan period</div>
                    <div class="tiny muted">${esc(planMergeSummary(f))} · ${daysLeft >= 0 ? `${daysLeft} day${daysLeft === 1 ? '' : 's'} left` : 'ended'}</div>
                </div>
                <span class="tiny bold" style="color:${f.left < 0 ? '#ef4444' : 'var(--text)'};">${esc(hoursText(f.used))} of ${esc(hoursText(f.total))} (${pct}%)</span>
            </div>
            ${planMergeBarHtml(f, { height: 8, label: false })}
            ${f.hasCarry ? `<div class="tiny muted" style="margin-top:6px;">Carryover ${carryLeft > EPS ? `${esc(hoursText(carryLeft))} left, ${carryDays >= 0 ? `${carryDays} day${carryDays === 1 ? '' : 's'} until it expires (${esc(niceDate(f.carryEnds))})` : 'expired'}` : 'used up'}. Plan hours run to ${esc(niceDate(f.planEnds))}.</div>` : ''}
            <div class="tiny muted" style="cursor:pointer; user-select:none; margin-top:6px;" onclick="OL._maintOpenGrant = OL._maintOpenGrant || {}; OL._maintOpenGrant['${esc(key)}'] = ${open ? 'false' : 'true'}; OL.renderMaintenancePage()">${open ? '▾' : '▸'} ${list.length} task${list.length === 1 ? '' : 's'} charged here</div>
            ${open ? `<div class="tiny" style="margin-top:4px;">${rows || '<div class="muted" style="padding:4px 0;">Nothing charged yet.</div>'}</div>` : ''}
        </div>`;
}

function grantCardsHtml(client, slot, ledger) {
    if (!slot.grants.length) return '<div class="tiny muted">No hours grants yet.</div>';
    const gt = grantTasks(ledger);
    // Every block in one list, newest first; used-up and expired ones are dimmed by their cards.
    const merge = planMerge(ledger);
    const mergedIds = new Set(merge ? [...merge.plans, ...merge.carries].map((g) => String(g.id)) : []);
    const all = slot.grants.slice().sort(newestBlockFirst);
    const cards = all.map((g) => (merge && String(g.id) === String(merge.plan.id) ? planPeriodCardHtml(client, merge, ledger, gt)
        : mergedIds.has(String(g.id)) ? '' : grantCardHtml(client, g, ledger, gt)));
    return `${cards.join('')}
        <div class="tiny muted" style="margin-top:10px;">Each hour is charged to one block only. Billable time comes out of a courtesy carryover first, then the plan allotment, then other purchases, soonest to expire first. A block closes when its hours are used up; a carryover or purchase with tasks set aside for it is held for those tasks.</div>`;
}

function hoursLogHtml(client, ledger, window, heading, { showGrants = true } = {}) {
    const entries = ledger.entries.filter((e) => e.date >= window.start_date && e.date <= window.due_date);
    // The same work on two different tasks (same name, day and time), e.g. imported from ClickUp and also
    // logged here, would be counted twice. Flag it so one copy can be removed.
    const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const seen = new Map();
    entries.forEach((e) => { const k = `${norm(e.title)}|${e.date}|${e.minutes}`; (seen.get(k) || seen.set(k, new Set()).get(k)).add(String(e.taskId)); });
    const isDup = (e) => (seen.get(`${norm(e.title)}|${e.date}|${e.minutes}`)?.size || 0) > 1;
    const dupCount = entries.filter(isDup).length;
    const filter = OL._maintLogFilter || 'billable';
    const shown = entries.filter((e) => filter === 'all' || (filter === 'billable' ? e.billable : !e.billable));
    const { billableHours, nonBillableHours } = summarizePeriodTime(entries);
    const grantsById = new Map((OL._maint[client.id]?.grants || []).map((g) => [String(g.id), g]));
    const pickable = ledger.current.filter((g) => g.source !== 'plan_allotment');
    const btn = (key, label) => `<button class="btn tiny ${filter === key ? 'primary' : 'soft'}" onclick="OL._maintLogFilter='${key}'; OL.renderMaintenancePage()">${label}</button>`;
    const countedAgainst = (e) => {
        if (!e.billable) return '<span class="muted">—</span>';
        const parts = (ledger.alloc.charges[entryKey(e)] || []).map((c) => {
            const g = grantsById.get(String(c.grantId));
            return `<span style="color:${c.over ? '#ef4444' : GRANT_COLOR[g?.source] || 'inherit'};">${esc(GRANT_LABEL[g?.source] || 'Grant')}${c.over ? ' (over)' : ''}</span>`;
        });
        const label = parts.length ? parts.join(' + ') : '<span style="color:#f59e0b;">No grant covers this date</span>';
        if (e.isMeeting || !canManage() || !pickable.length) return label;      // a meeting's hours come out of the plan like any other; they are not set aside per task
        const cur = String(ledger.allocations[e.taskId] || '');
        // Choosing a grant here sets it for the whole task, so all its time comes out of that grant.
        return `<div>${label}</div><select class="modal-input tiny" style="margin-top:3px; padding:1px 4px; width:auto; max-width:190px;" onclick="event.stopPropagation()" onchange="OL.setTaskHoursGrant('${esc(e.taskId)}', this.value)" title="Which hours this task's time comes out of">
            <option value="" ${cur ? '' : 'selected'}>Auto</option>
            ${pickable.map((g) => `<option value="${esc(g.id)}" ${cur === String(g.id) ? 'selected' : ''}>${esc(grantShort(g))}</option>`).join('')}
        </select>`;
    };
    const rows = shown.map((e) => `<tr style="border-top:1px solid var(--line); cursor:pointer; vertical-align:top;" onclick="${openEntryJs(client.id, e.taskId)}">
            <td style="white-space:nowrap; padding:6px 8px 6px 0;">${esc(niceDate(e.date))}</td>
            <td style="padding:6px 8px 6px 0;">${e.isMeeting ? '<span class="pill tiny soft" style="margin-right:4px;">Meeting</span>' : ''}${esc(e.title)}${isDup(e) ? ' <span class="pill tiny" style="border:1px solid #f59e0b; color:#f59e0b;" title="Another task has the same name, date and time">possible duplicate</span>' : ''}${e.note ? `<div class="tiny muted">${esc(e.note)}</div>` : ''}</td>
            <td style="padding:6px 8px 6px 0;" class="muted">${esc(e.by)}</td>
            <td style="text-align:right; white-space:nowrap; padding:6px 8px 6px 0;">${esc(durText(e.minutes))}<div class="tiny muted">${esc((e.minutes / 60).toFixed(3))} h</div></td>
            <td style="padding:6px 8px 6px 0;"><span class="pill tiny" style="border:1px solid ${e.billable ? '#22c55e' : '#94a3b8'}; color:${e.billable ? '#22c55e' : '#94a3b8'};">${e.billable ? 'Billable' : 'Non-billable'}</span></td>
            ${showGrants ? `<td style="padding:6px 0;" class="tiny">${countedAgainst(e)}</td>` : ''}
        </tr>`).join('');
    return `
        <div class="card" style="padding:16px; margin-top:16px;">
            <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
                <div>
                    <h3 style="margin:0;">${esc(heading)}</h3>
                    <div class="tiny muted">${esc(niceDate(window.start_date))} to ${esc(niceDate(window.due_date))} · <strong style="color:var(--text);">${esc(hoursText(billableHours))}</strong> billable (counted) · ${esc(hoursText(nonBillableHours))} non-billable</div>
                </div>
                ${dupCount ? `<div class="tiny" style="color:#f59e0b; flex-basis:100%; order:3;">${dupCount} entries look like duplicates: the same work on two tasks with the same name, date and time (for example ClickUp time that was also logged here). Both copies are counted until one is removed.</div>` : ''}
                <div style="display:flex; gap:6px;">${btn('billable', 'Billable')}${btn('non-billable', 'Non-billable')}${btn('all', `All (${entries.length})`)}</div>
            </div>
            ${shown.length ? `<div style="overflow-x:auto;"><table style="width:100%; font-size:12px; border-collapse:collapse;">
                <thead><tr style="text-align:left;" class="tiny muted uppercase"><th>Date</th><th>Task</th><th>By</th><th style="text-align:right;">Time</th><th></th>${showGrants ? '<th>Counted against</th>' : ''}</tr></thead>
                <tbody>${rows}</tbody></table></div>`
            : `<div class="tiny muted">${entries.length ? 'Nothing in this filter.' : 'No time logged in this window yet.'}</div>`}
        </div>`;
}

// The first day of the plan year the active period belongs to: after a mid-term tier change, the earlier period that ends the same day.
const planYearStart = (slot, active) => slot.periods.filter((p) => p.id !== active.id && String(p.due_date).slice(0, 10) === String(active.due_date).slice(0, 10) && String(p.start_date).slice(0, 10) < String(active.start_date).slice(0, 10))
    .map((p) => String(p.start_date).slice(0, 10)).sort()[0] || active.start_date;

// The plan year as blocks on ONE bar: any courtesy carryover first (amber), then a block per tier (teal), each sized by its hours and
// filled with the hours used from it. A carryover that is closed out (its set-aside tasks are done, or it passed its expiry) shows full:
// the used part solid, the unused part hatched and written off, with the reason. Used when the year had a mid-term tier change or a
// carryover that is held for tasks or already closed out; otherwise the plain Plan hours bar is used.
function planYearModel(client, slot, ledger, active, earlier, termStart) {
    const today = todayIso(), dueDay = (p) => String(p.due_date).slice(0, 10), startDay = (p) => String(p.start_date).slice(0, 10);
    const chain = [...earlier, active];
    const tasks = client.projectData?.clientTasks || [], closedSet = new Set(closedNames());
    const r3 = (n) => Math.round(n * 1000) / 1000;
    const tiers = chain.map((p, i) => {
        const gs = slot.grants.filter((g) => g.source === 'plan_allotment' && String(g.period_id) === String(p.id));
        const hours = gs.reduce((t, g) => t + Number(g.hours_granted || 0), 0);
        return { kind: 'tier', gs, hours, used: gs.reduce((t, g) => t + usedHoursOf(ledger, g), 0), name: periodTierTitle(p, hours) || 'Earlier tier',
                 from: startDay(p), to: i < chain.length - 1 ? addDaysIso(startDay(chain[i + 1]), -1) : dueDay(p) };
    }).filter((t) => t.hours > 0);
    const carries = slot.grants.filter((g) => g.source === 'courtesy_carryover' && String(g.expires_on).slice(0, 10) >= termStart).map((g) => {
        const hours = Number(g.hours_granted || 0), used = Math.min(hours, usedHoursOf(ledger, g));
        const set = tasks.filter((t) => t && String(t.hoursGrantId || '') === String(g.id));
        const open = set.filter((t) => !closedSet.has(String(t.status))).length;
        const expires = String(g.expires_on).slice(0, 10);
        const closedOut = g.status === 'expired' || expires < today;
        const written = closedOut ? (g.status === 'expired' && Number(g.hours_expired) > 0 ? Number(g.hours_expired) : Math.max(0, r3(hours - used))) : 0;
        const byTasks = closedOut && set.length > 0 && open === 0;
        return { kind: 'carry', g, hours, used, written, closedOut, held: !closedOut && set.length > 0, count: set.length, open, expires,
                 reason: written > EPS ? (byTasks ? 'all set-aside tasks closed' : `expired ${niceDate(expires)}`) : '', byTasks };
    });
    const heldOrClosed = carries.some((c) => c.held || c.closedOut);
    if (!(tiers.length > 1 || (carries.length && heldOrClosed))) return null;
    const blocks = [...carries, ...tiers];
    const total = blocks.reduce((t, b) => t + b.hours, 0), used = blocks.reduce((t, b) => t + b.used, 0), written = carries.reduce((t, c) => t + c.written, 0);
    const heldLeft = carries.filter((c) => c.held).reduce((t, c) => t + Math.max(0, c.hours - c.used), 0);
    const left = r3(total - used - written);
    const chip = (b) => b.kind === 'tier'
        ? `<span class="pill tiny soft"><strong>${esc(b.name)}</strong> · ${esc(niceDate(b.from))} to ${esc(niceDate(b.to))} · ${esc(hoursText(b.hours))}</span>`
        : `<span class="pill tiny soft"><strong>Rolled over</strong> · ${b.closedOut ? (b.byTasks ? `closed, ${b.count} task${b.count === 1 ? '' : 's'} done` : `expired ${esc(niceDate(b.expires))}`) : `expires ${esc(niceDate(b.expires))}${b.held ? ` · held for ${b.count} task${b.count === 1 ? '' : 's'}${b.open ? ` (${b.open} open)` : ''}` : ''}`} · ${esc(hoursText(b.hours))}</span>`;
    const header = left < -EPS ? `${esc(hoursText(used))} used · <strong style="color:#ef4444;">${esc(hoursText(-left))} over</strong> of ${esc(hoursText(total))}`
        : written > EPS ? `${esc(hoursText(used))} used · ${esc(hoursText(written))} written off · <strong>${esc(hoursText(left))} left</strong> of ${esc(hoursText(total))}`
        : `${esc(hoursText(used))} used · <strong>${esc(hoursText(left))} left</strong> of ${esc(hoursText(total))}${heldLeft > EPS ? ` <span class="muted">(${esc(hoursText(heldLeft))} of it held for tasks)</span>` : ''}`;
    const HATCH = 'repeating-linear-gradient(135deg, rgba(186,117,23,0.45) 0 4px, rgba(186,117,23,0.15) 4px 8px)';
    const bar = blocks.map((b) => {
        const fill = b.hours > 0 ? Math.min(100, (b.used / b.hours) * 100) : 0, c = b.kind === 'carry' ? CARRY_COLOR : (b.used > b.hours ? '#ef4444' : PLAN_COLOR);
        return `<div style="flex:${b.hours} 1 0; min-width:6px; position:relative; background:${b.kind === 'carry' && b.written > EPS ? HATCH : 'rgba(148,163,184,0.25)'};"><div style="position:absolute; left:0; top:0; height:100%; width:${fill}%; background:${c};"></div></div>`;
    }).join('');
    const sw = (bg) => `<span style="display:inline-block; width:10px; height:10px; border-radius:2px; background:${bg}; margin-right:5px; vertical-align:-1px;"></span>`;
    const legend = blocks.flatMap((b) => b.kind === 'tier'
        ? [`<span>${sw(PLAN_COLOR)}${esc(b.name)}: ${esc(hoursText(b.used))} of ${esc(hoursText(b.hours))} used</span>`]
        : [`<span>${sw(CARRY_COLOR)}Rolled over: ${esc(hoursText(b.used))} used</span>`, ...(b.written > EPS ? [`<span>${sw(HATCH)}${esc(hoursText(b.written))} written off: ${esc(b.reason)}</span>`] : [])]).join('');
    const html = `<div style="margin:10px 0 0;">
            <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">${blocks.map(chip).join('')}</div>
            <div class="tiny" style="display:flex; justify-content:space-between; align-items:baseline; gap:10px; flex-wrap:wrap;"><span><strong>Hours:</strong> ${header}</span><span class="muted">Ends ${esc(niceDate(dueDay(active)))}</span></div>
            <div style="display:flex; height:12px; border-radius:6px; overflow:hidden; gap:3px; margin-top:8px;">${bar}</div>
            <div class="tiny muted" style="display:flex; gap:6px 16px; flex-wrap:wrap; margin-top:10px;">${legend}</div></div>`;
    return { html, foldIds: new Set([...carries.map((c) => String(c.g.id)), ...tiers.flatMap((t) => t.gs.map((g) => String(g.id)))]) };
}

function periodCardHtml(client, slot, ledger) {
    const active = slot.periods.find((p) => p.status === 'active');
    const today = todayIso();
    if (!active) {
        return `
            <div class="card" style="padding:16px; border-left:3px solid #f59e0b;">
                <div class="bold">No active plan period</div>
                ${canManage() ? `<div class="tiny muted" style="margin:4px 0 10px;">Ongoing Maintenance runs in annual plan periods, each with its hours allotment. Start one to give the client its hours.</div>
                <button class="btn primary" onclick="OL.openStartPeriodModal()">Start a plan period</button>` : `<div class="tiny muted" style="margin-top:4px;">Your next plan period hasn't started yet.</div>`}
                ${ledger.current.length ? totalBarHtml(ledger) : ''}
            </div>`;
    }
    const pr = periodProgress(active, today);
    const allot = slot.grants.filter((g) => g.period_id === active.id && g.source === 'plan_allotment').reduce((s, g) => s + Number(g.hours_granted), 0);
    const tier = periodTierTitle(active, allot);
    // A mid-term tier change closes the old period and starts a new one that ends on the same date. Together they are one plan year:
    // show that year's dates, with each tier and when it ran, instead of only the later stretch.
    const dueDay = (p) => String(p.due_date).slice(0, 10), startDay = (p) => String(p.start_date).slice(0, 10);
    const earlier = slot.periods.filter((p) => p.id !== active.id && dueDay(p) === dueDay(active) && startDay(p) < startDay(active)).sort((a, b) => startDay(a).localeCompare(startDay(b)));
    const termStart = earlier.length ? startDay(earlier[0]) : active.start_date;
    const allotOf = (p) => slot.grants.filter((g) => g.period_id === p.id && g.source === 'plan_allotment').reduce((t, g) => t + Number(g.hours_granted || 0), 0);
    const planYear = planYearModel(client, slot, ledger, active, earlier, termStart);
    const { nonBillableHours } = summarizePeriodTime(ledger.entries.filter((e) => e.date >= termStart && e.date <= active.due_date));
    return `
        <div class="card" style="padding:16px;">
            <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px; flex-wrap:wrap;">
                <div>
                    <div class="tiny muted uppercase bold">Current plan period</div>
                    <div style="font-size:16px; font-weight:700; margin:2px 0;">${esc(niceDate(termStart))} to ${esc(niceDate(active.due_date))}</div>
                    
                    <div class="tiny muted">${tier ? `<span class="pill tiny soft" style="margin-right:6px;">${esc(tier)}</span>` : ''}${(() => { const m = planMerge(ledger); if (!m) return `${esc(hoursText(allot))} allotment`; return esc(planMergeSummary(planMergeFigures(ledger, m))); })()}</div>
                </div>
                ${canManage() ? `<div style="display:flex; gap:8px; align-items:center;">
                    <label class="tiny" style="display:flex; align-items:center; gap:6px; cursor:pointer;" title="Renewing clients get a 6 month carryover instead of 3">
                        <input type="checkbox" ${active.renewing ? 'checked' : ''} onchange="OL.setPeriodRenewing('${esc(active.id)}', this.checked)"> Renewing
                    </label>
                    <button class="btn tiny soft" onclick="OL.openEditPeriodModal('${esc(active.id)}')">Edit</button>
                    <button class="btn tiny soft" onclick="OL.openUpgradeTierModal('${esc(active.id)}')"><i data-lucide="trending-up" style="width:12px;height:12px;"></i> Change tier</button>
                    <button class="btn tiny primary" onclick="OL.openClosePeriodModal('${esc(active.id)}')">Close period…</button>
                </div>` : ''}
            </div>
            ${totalBarHtml(ledger, { nonBillableHours, planYear })}
            <div class="tiny" style="color:${pr.overdue ? '#ef4444' : 'var(--muted)'};">${pr.notStarted ? 'Starts ' + esc(niceDate(active.start_date)) : pr.overdue ? `This period ended ${-pr.daysLeft} day${pr.daysLeft === -1 ? '' : 's'} ago. Close it, and renew if the client is continuing.` : `${pr.daysLeft} day${pr.daysLeft === 1 ? '' : 's'} left in the period (ends ${esc(niceDate(active.due_date))})`}</div>
        </div>`;
}

function adHocCardHtml(ledger) {
    return `
        <div class="card" style="padding:16px;"><div class="bold">Ad Hoc Maintenance</div>
            <div class="tiny muted" style="margin-top:4px;">There are no plan periods. Hours are bought as needed and expire one year after purchase.</div>
            ${totalBarHtml(ledger, { nonBillableHours: summarizePeriodTime(ledger.entries.filter((e) => e.date >= adHocWindow(ledger).start_date)).nonBillableHours })}
        </div>`;
}
// Ad hoc clients: the log covers the life of the hours available now (earliest purchase still active, to today).
const adHocWindow = (ledger) => {
    const starts = ledger.current.map((g) => grantStart(g)).sort();
    return { start_date: starts[0] || todayIso(), due_date: todayIso() };
};

// Coaching clients have no plan periods or hours grants: just the time log, every entry (meetings included),
// with the billable and non-billable totals.
function renderCoachingTimeLog(main, client) {
    syncGrantLabel(client);
    const slot = slotFor(client.id);
    if (canManage() && !window.IS_GUEST && stampBillableFor(client)) { markClientDirty(client.id); OL.persist?.(); }
    const stale = slot.loaded && Date.now() - (slot.loadedAt || 0) > 30000;
    if ((!slot.loaded || stale) && !slot.loading) loadMaintenanceData(client.id).then(() => renderMaintenancePage());
    if (slot.loaded && canManage() && stampMeetingTime(client, slot)) { markClientDirty(client.id); OL.persist?.(); }
    const head = `<div class="section-header"><div><h2><i data-lucide="clock" style="width:24px;height:24px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Time Log</h2>
        <div class="small muted">${esc(client.meta?.name || '')} · <span class="pill tiny soft">Coaching</span></div></div>
        ${canManage() ? '<button class="btn small primary" onclick="OL.openAdHocPurchaseModal()">+ Log prepaid hours</button>' : ''}</div>`;
    if (!slot.loaded) { main.innerHTML = `${head}<div class="tiny muted">Loading...</div>`; return; }
    if (slot.error) { main.innerHTML = `${head}<div class="card" style="padding:16px; border-left:3px solid #ef4444;">Could not load the hours data: ${esc(slot.error)}</div>`; return; }
    const hasGrants = slot.grants.length > 0;
    const ledger = ledgerFor(client, slot);     // entries cover the dates the prepaid hours cover; with none, just today
    let body;
    if (hasGrants) {
        const starts = slot.grants.map((g) => grantStart(g)).sort();
        const win = { start_date: starts[0], due_date: todayIso() };
        const nonBillable = summarizePeriodTime(ledger.entries.filter((e) => e.date >= win.start_date && e.date <= win.due_date)).nonBillableHours;
        body = `<div class="card" style="padding:16px;"><div class="bold">Prepaid hours</div>
                <div class="tiny muted" style="margin-top:4px;">Hours the client paid for ahead of time. Billable time comes out of them, soonest to expire first.</div>
                ${totalBarHtml(ledger, { nonBillableHours: nonBillable })}</div>
            ${hoursLogHtml(client, ledger, win, 'Time log · since first prepaid hours')}
            <div class="card" style="padding:16px; margin-top:16px;"><h3 style="margin:0 0 10px;">Prepaid hours by purchase</h3>${grantCardsHtml(client, slot, ledger)}</div>`;
    } else {
        const tasks = client.projectData?.clientTasks || [];
        const entries = allEntries(client, slot, tasks, { start_date: '0000-01-01', due_date: '9999-12-31' }, taskTimeOpts(client, slot));
        const first = entries.length ? entries[entries.length - 1].date : todayIso();
        const plain = { entries, alloc: { charges: {}, usedMinutes: {}, unfundedMinutes: 0 }, allocations: {}, current: [], tasks };
        body = `${canManage() ? '<div class="card" style="padding:12px 16px; margin-bottom:16px;" ><span class="tiny muted">No prepaid hours logged yet. Use <strong>Log prepaid hours</strong> to track what is left.</span></div>' : ''}
            ${hoursLogHtml(client, plain, { start_date: first, due_date: todayIso() }, 'Time log · all time', { showGrants: false })}`;
    }
    main.innerHTML = head + body;
    if (window.lucide) window.lucide.createIcons();
}

export function renderMaintenancePage() {
    const main = document.getElementById('mainContent');
    const client = getActiveClient();
    if (!main) return;
    if (!client) { main.innerHTML = '<div class="card" style="padding:20px;">Pick a client first.</div>'; return; }
    syncGrantLabel(client);
    const mode = maintenanceMode(client);
    if (mode === null && isCoachingClient(client)) { renderCoachingTimeLog(main, client); return; }
    if (mode === null) {
        main.innerHTML = `<div class="section-header"><h2><i data-lucide="wrench" style="width:24px;height:24px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Maintenance &amp; Hours</h2></div>
            <div class="card" style="padding:20px;">${canManage()
                ? `This client's pipeline label is "${esc(client.meta?.status || 'not set')}". Set it to <strong>Ongoing Maintenance</strong> or <strong>Ad Hoc Maintenance</strong> to manage plan periods and hours here.`
                : 'There is no maintenance plan on this project.'}</div>`;
        if (window.lucide) window.lucide.createIcons();
        return;
    }
    const slot = slotFor(client.id);
    const activePeriod = slot.periods.find((p) => p.status === 'active');
    // Staff: save each task's current billable status so the client's view of this tab counts the same hours.
    if (canManage() && !window.IS_GUEST && stampBillableFor(client)) { markClientDirty(client.id); OL.persist?.(); }
    // Load on first view, and again when the copy on screen is over 30 s old, so hours added from
    // another login or tab show up without a full page reload.
    const stale = slot.loaded && Date.now() - (slot.loadedAt || 0) > 30000;
    if ((!slot.loaded || stale) && !slot.loading) loadMaintenanceData(client.id).then(() => renderMaintenancePage());
    if (slot.loaded && !slot.error && canManage() && stampMeetingTime(client, slot)) { markClientDirty(client.id); OL.persist?.(); }
    const periods = slot.periods;
    const history = periods.filter((p) => p.status !== 'active');
    const ledger = slot.loaded && !slot.error ? ledgerFor(client, slot) : null;
    const body = !slot.loaded ? '<div class="tiny muted">Loading...</div>' : slot.error ? `<div class="card" style="padding:16px; border-left:3px solid #ef4444;">Could not load the maintenance data: ${esc(slot.error)}</div>` : `
        ${mode === ONGOING
            ? periodCardHtml(client, slot, ledger) + (activePeriod ? hoursLogHtml(client, ledger, { ...activePeriod, start_date: planYearStart(slot, activePeriod) }, 'Hours log · this plan year') : '')
            : adHocCardHtml(ledger) + (ledger.current.length ? hoursLogHtml(client, ledger, adHocWindow(ledger), 'Hours log · active purchases') : '')}
        <div class="card" style="padding:16px; margin-top:16px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
                <h3 style="margin:0;">Hours by grant</h3>
                ${canManage() ? `<div style="display:flex; gap:6px;">${mode === ONGOING ? `<button class="btn tiny soft" onclick="OL.openPriorPeriodModal()" title="Record an earlier plan period that was never logged here: hours allotted, hours used, and what was carried forward">Record earlier period…</button>` : ''}<button class="btn tiny soft" onclick="OL.openAdHocPurchaseModal()">+ Ad hoc purchase</button></div>` : ''}
            </div>
            ${grantCardsHtml(client, slot, ledger)}
        </div>
        ${mode === ONGOING && history.length ? `
        <div class="card" style="padding:16px; margin-top:16px;"><h3 style="margin:0 0 10px;">Earlier plan periods</h3>
            ${history.map((p) => `<div style="display:flex; justify-content:space-between; padding:6px 0; border-top:1px solid var(--line);" class="tiny"><span>${esc(niceDate(p.start_date))} to ${esc(niceDate(p.due_date))}${p.tier ? ` · ${esc(p.tier)}` : ''}</span><span class="muted" style="display:flex; align-items:center; gap:8px;">${esc(p.status)}${p.renewing ? ' · renewing' : ''}${canManage() ? `<button class="btn tiny soft" onclick="OL.openEditPeriodModal('${esc(p.id)}')">Edit</button>` : ''}</span></div>`).join('')}
        </div>` : ''}`;
    main.innerHTML = `
        <div class="section-header"><div><h2><i data-lucide="wrench" style="width:24px;height:24px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Maintenance &amp; Hours</h2>
            <div class="small muted">${esc(client.meta?.name || '')} · <span class="pill tiny soft">${mode === ONGOING ? 'Ongoing Maintenance' : 'Ad Hoc Maintenance'}</span></div></div></div>
        ${body}`;
    if (window.lucide) window.lucide.createIcons();
}

// ---------------- setting tasks aside for a grant ----------------
// Stored on the task as hoursGrantId. All of the task's billable time inside the grant's dates comes out of it.
async function saveTaskGrants(client, changes) {
    const tasks = client.projectData?.clientTasks || [];
    changes.forEach(({ taskId, grantId }) => {
        const t = tasks.find((x) => String(x.id) === String(taskId));
        if (!t) return;
        if (grantId) t.hoursGrantId = grantId; else delete t.hoursGrantId;
    });
    markClientDirty(client.id);
    await persist();
}
export async function setTaskHoursGrant(taskId, grantId) {
    const client = getActiveClient(); if (!client || !canManage()) return;
    await saveTaskGrants(client, [{ taskId, grantId: grantId || null }]);
    redraw();
}
export function openGrantTasksModal(grantId) {
    const client = getActiveClient(); if (!client || !canManage()) return;
    const slot = slotFor(client.id);
    const grant = slot.grants.find((g) => String(g.id) === String(grantId)); if (!grant) return;
    syncGrantLabel(client);
    const grantsById = new Map(slot.grants.map((g) => [String(g.id), g]));
    const closed = new Set(closedNames());
    const tasks = (client.projectData?.clientTasks || []).filter((t) => t && !isClientTask(t, client))
        .sort((a, b) => (closed.has(String(a.status)) ? 1 : 0) - (closed.has(String(b.status)) ? 1 : 0) || String(a.title || a.name || '').localeCompare(String(b.title || b.name || '')));
    const rows = tasks.map((t) => {
        const other = t.hoursGrantId && String(t.hoursGrantId) !== String(grantId) ? grantsById.get(String(t.hoursGrantId)) : null;
        const title = t.title || t.name || 'Untitled task';
        return `<label class="tiny gt-row" data-q="${esc(title.toLowerCase())}" style="display:flex; align-items:center; gap:8px; padding:5px 2px; border-top:1px solid var(--line);">
            <input type="checkbox" class="gt-box" value="${esc(t.id)}" ${String(t.hoursGrantId || '') === String(grantId) ? 'checked' : ''}>
            <span style="flex:1;">${esc(title)}${closed.has(String(t.status)) ? ' <span class="muted">(done)</span>' : ''}${other ? `<div class="muted">now: ${esc(grantShort(other))}</div>` : ''}</span>
            <span class="muted">${esc(durText(Math.round(Number(t.loggedHours || t.hoursLogged || 0) * 60)))}</span>
        </label>`;
    }).join('');
    openModal(`${modalHead(`Tasks for this ${esc((GRANT_LABEL[grant.source] || 'grant').toLowerCase())}`)}<div class="modal-body" style="padding-top:14px;">
        <p class="tiny muted" style="margin-bottom:10px;">${esc(grantShort(grant))} (${esc(niceDate(grantStart(grant)))} to ${esc(niceDate(grant.expires_on))}). Billable time on the ticked tasks, logged between those dates, comes out of these hours instead of the plan allotment. A grant with tasks ticked is held for them.</p>
        <input type="text" class="modal-input" placeholder="Filter tasks…" style="margin-bottom:8px;" oninput="const q=this.value.toLowerCase(); document.querySelectorAll('.gt-row').forEach(r => r.style.display = r.dataset.q.includes(q) ? '' : 'none')">
        <div style="max-height:340px; overflow-y:auto;">${rows || '<div class="tiny muted">No tasks on this project.</div>'}</div>
        <button class="btn primary" style="width:100%; justify-content:center; margin-top:12px;" onclick="OL.submitGrantTasks('${esc(grantId)}')">Save</button></div>`);
}
export async function submitGrantTasks(grantId) {
    const client = getActiveClient(); if (!client) return;
    const changes = [];
    document.querySelectorAll('.gt-box').forEach((box) => {
        const t = (client.projectData?.clientTasks || []).find((x) => String(x.id) === box.value);
        if (!t) return;
        const mine = String(t.hoursGrantId || '') === String(grantId);
        if (box.checked && !mine) changes.push({ taskId: t.id, grantId });
        if (!box.checked && mine) changes.push({ taskId: t.id, grantId: null });
    });
    if (changes.length) await saveTaskGrants(client, changes);
    OL.closeModal(); redraw();
}

const redraw = () => { if (document.getElementById('mainContent') && String(window.location.hash).includes('maintenance')) renderMaintenancePage(); };
async function reloadAndRedraw(clientId) { await loadMaintenanceData(clientId); redraw(); }
const modalHead = (title) => `<div class="modal-head" style="display:flex; justify-content:space-between; align-items:center; padding-bottom:12px; border-bottom:1px solid var(--line);"><div class="modal-title-text" style="font-weight:700; font-size:16px;">${title}</div><button class="btn small soft" onclick="OL.closeModal()">Cancel</button></div>`;
const field = (label, inner) => `<div style="display:flex; flex-direction:column; gap:4px; margin-bottom:12px;"><label class="tiny muted" style="font-size:10px; font-weight:600;">${label}</label>${inner}</div>`;

// Tier dropdown: picking a tier fills its hours; typing hours that match a tier selects it, anything else is Custom.
function tierSelectHtml(selId, hoursId, current) {
    const opts = [`<option value="">Custom (enter hours)</option>`, ...MAINTENANCE_TIERS.map((t) =>
        `<option value="${esc(t.title)}" ${t.title === current ? 'selected' : ''}>${esc(t.title)} · ${esc(hoursText(t.hours))}</option>`)];
    return `<select id="${selId}" class="modal-input" onchange="OL.maintTierPicked('${selId}', '${hoursId}')">${opts.join('')}</select>`;
}
const hoursOnInput = (selId, hoursId) => `oninput="OL.maintHoursTyped('${selId}', '${hoursId}')"`;
export function maintTierPicked(selId, hoursId) {
    const t = tierByTitle(val(selId)); const h = document.getElementById(hoursId);
    if (t && h) h.value = t.hours;
}
export function maintHoursTyped(selId, hoursId) {
    const sel = document.getElementById(selId); if (!sel) return;
    const t = tierForHours(val(hoursId));
    // A tier sold at a custom number of hours keeps its title; only switch when the hours match a different tier.
    if (t) sel.value = t.title;
}

export function openStartPeriodModal() {
    const client = getActiveClient(); if (!client) return;
    const start = todayIso();
    openModal(`${modalHead('Start a plan period')}<div class="modal-body" style="padding-top:14px;">
        <p class="tiny muted" style="margin-bottom:14px;">A plan period lasts one calendar year. Its hours allotment becomes an hours grant that expires when the period ends.</p>
        ${field('Start date', `<input id="pp-start" type="date" class="modal-input" value="${start}" oninput="OL.ppRecalc()">`)}
        <div id="pp-due" class="tiny muted" style="margin:-6px 0 12px;">Ends ${esc(niceDate(periodDue(start)))}</div>
        ${field('Tier', tierSelectHtml('pp-tier', 'pp-allot', ''))}
        ${field('Hours allotment', `<input id="pp-allot" type="number" min="0" step="0.25" class="modal-input" placeholder="e.g. 24" ${hoursOnInput('pp-tier', 'pp-allot')}>`)}
        <label class="tiny" style="display:flex; align-items:center; gap:6px; margin-bottom:16px;"><input id="pp-renew" type="checkbox"> The client is renewing</label>
        <button class="btn primary" style="width:100%; justify-content:center;" onclick="OL.submitStartPeriod()">Start period</button></div>`);
}
export function ppRecalc() {
    const s = val('pp-start'); const el = document.getElementById('pp-due');
    if (el) el.textContent = validDate(s) ? `Ends ${niceDate(periodDue(s))}` : 'Enter a valid start date';
}
export async function submitStartPeriod() {
    const client = getActiveClient(); if (!client) return;
    const res = await savePeriodStart(client.id, { start: val('pp-start'), allotment: val('pp-allot'), renewing: checked('pp-renew'), tier: val('pp-tier') });
    if (res.error) { alert(res.error); return; }
    OL.closeModal(); await reloadAndRedraw(client.id);
}

function findPeriod(periodId) { const client = getActiveClient(); return { client, period: slotFor(client?.id).periods.find((p) => p.id === periodId), grants: slotFor(client?.id).grants }; }

// ---------------- recording an earlier plan period ----------------
// An active courtesy carryover already on file (entered by hand, with no earlier period behind it). Recording the earlier
// period must not create a second one beside it.
const existingCarryover = (client) => (slotFor(client.id).grants || []).find((g) => g.source === 'courtesy_carryover' && g.status === 'active') || null;
export function openPriorPeriodModal() {
    const client = getActiveClient(); if (!client || !canManage()) return;
    const carry = existingCarryover(client);
    openModal(`${modalHead('Record an earlier plan period')}<div class="modal-body" style="padding-top:14px;">
        <p class="tiny muted" style="margin-bottom:14px;">For a plan period from before hours were logged here. Enter what it allotted and how much was used; any hours carried forward become a courtesy carryover that counts toward the hours available now, until the date you set.</p>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
            ${field('Period started', `<input id="pr-start" type="date" class="modal-input" oninput="OL.priorRecalc()">`)}
            ${field('Period ended', `<input id="pr-due" type="date" class="modal-input" oninput="this.dataset.touched='1'; OL.priorRecalc()">`)}
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
            ${field('Hours allotted', `<input id="pr-allot" type="number" min="0" step="0.25" class="modal-input" placeholder="e.g. 24" oninput="OL.priorRecalc()">`)}
            ${field('Hours used', `<input id="pr-used" type="number" min="0" step="0.25" class="modal-input" placeholder="e.g. 18" oninput="OL.priorRecalc()">`)}
        </div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
            ${field('Hours carried forward', `<input id="pr-carry" type="number" min="0" step="0.25" class="modal-input" ${carry ? 'value="0" data-touched="1"' : ''} oninput="this.dataset.touched='1'; OL.priorRecalc()">`)}
            ${field('Carried forward until', `<input id="pr-expires" type="date" class="modal-input" oninput="this.dataset.touched='1'">`)}
        </div>
        <div id="pr-hint" class="tiny muted" style="margin:-6px 0 12px;">Hours carried forward start as the unused hours; change them if you agreed on a different amount.</div>
        ${carry ? `<div class="tiny" style="margin:0 0 12px; color:#f59e0b;">This client already has a ${esc(hoursText(carry.hours_granted))} courtesy carryover on file, so no new carryover is created. Leave "Hours carried forward" at 0.</div>` : ''}
        <button class="btn primary" style="width:100%; justify-content:center;" onclick="OL.submitPriorPeriod()">Save earlier period</button></div>`);
}
// Fills what can be worked out: the end date a year after the start, the unused hours as the carryforward, and an
// expiry six months after the period ended — each only until you type your own value in that box.
export function priorRecalc() {
    const start = val('pr-start'); const dueEl = document.getElementById('pr-due');
    if (dueEl && !dueEl.dataset.touched && validDate(start)) dueEl.value = periodDue(start);
    const due = val('pr-due');
    const allot = parseFloat(val('pr-allot')) || 0; const used = parseFloat(val('pr-used')) || 0;
    const carryEl = document.getElementById('pr-carry');
    if (carryEl && !carryEl.dataset.touched && (allot || used)) carryEl.value = Math.max(0, Math.round((allot - used) * 100) / 100) || '';
    const expEl = document.getElementById('pr-expires');
    if (expEl && !expEl.dataset.touched && validDate(due)) expEl.value = carryoverExpiry(due, true);
    const hint = document.getElementById('pr-hint');
    if (hint && allot) hint.textContent = used > allot ? `${Math.round((used - allot) * 100) / 100} h over the allotment.` : `${Math.round((allot - used) * 100) / 100} h unused.`;
}
export async function submitPriorPeriod() {
    const client = getActiveClient(); if (!client) return;
    if (existingCarryover(client) && (parseFloat(val('pr-carry')) || 0) > 0) { alert('This client already has a courtesy carryover on file. Set "Hours carried forward" to 0 so a second one is not created.'); return; }
    const res = await savePriorPeriod(client.id, { start: val('pr-start'), due: val('pr-due'), allotment: val('pr-allot'), used: val('pr-used'), carryHours: val('pr-carry'), carryExpires: val('pr-expires'), renewing: true });
    if (res.error) { alert(res.error); return; }
    OL.closeModal(); await reloadAndRedraw(client.id);
}

export function openEditPeriodModal(periodId) {
    const { period, grants } = findPeriod(periodId); if (!period) return;
    const allot = grants.filter((g) => g.period_id === period.id && g.source === 'plan_allotment').reduce((s, g) => s + Number(g.hours_granted), 0);
    const allotGrant = grants.find((g) => g.period_id === period.id && g.source === 'plan_allotment' && g.status === 'active') || grants.find((g) => g.period_id === period.id && g.source === 'plan_allotment');
    openModal(`${modalHead('Edit plan period')}<div class="modal-body" style="padding-top:14px;">
        ${field('Start date', `<input id="pe-start" type="date" class="modal-input" value="${esc(period.start_date)}">`)}
        ${field('Due date', `<input id="pe-due" type="date" class="modal-input" value="${esc(period.due_date)}">`)}
        ${field('Tier', tierSelectHtml('pe-tier', 'pe-allot', periodTierTitle(period, allot)))}
        ${field('Hours allotment', `<input id="pe-allot" type="number" min="0" step="0.25" class="modal-input" value="${allot || ''}" ${hoursOnInput('pe-tier', 'pe-allot')}>`)}
        ${field('Covers hours from (optional)', `<input id="pe-covers" type="date" class="modal-input" value="${esc(String(allotGrant?.covers_from || '').slice(0, 10))}">`)}
        <div class="tiny muted" style="margin:-6px 0 10px;">For an upgrade: the date from which these hours also take on time logged before the period starts, such as the overage from the earlier tier. Only used for those earlier dates, after every other block that covers them. Leave blank otherwise.</div>
        <div class="tiny muted" style="margin-bottom:14px;">Changing the dates or hours updates the allotment grant, and any unused carryover from this period.</div>
        <div style="display:flex; gap:10px;">
            <button class="btn primary" style="flex:1; justify-content:center;" onclick="OL.submitEditPeriod('${esc(periodId)}')">Save</button>
            <button class="btn soft" style="color:#ef4444;" onclick="OL.deletePeriod('${esc(periodId)}')">Delete period</button>
        </div></div>`);
}
// Removes a plan period that should never have existed (for example one entered at the wrong tier). Its hours grants
// (the allotment and any carryover from it) go with it, and tasks set aside for those grants go back to Auto. Time
// already logged stays on the tasks, so the hours simply fall to the remaining blocks the next time the page draws.
export async function deletePeriod(periodId) {
    const { client, period, grants } = findPeriod(periodId); if (!period || !canManage()) return;
    const mine = grants.filter((g) => String(g.period_id) === String(period.id));
    const mineIds = new Set(mine.map((g) => String(g.id)));
    const tasks = (client.projectData?.clientTasks || []).filter((t) => t && mineIds.has(String(t.hoursGrantId || '')));
    const label = `${niceDate(period.start_date)} to ${niceDate(period.due_date)}${period.tier ? ` (${period.tier})` : ''}`;
    const msg = `Delete the plan period ${label}?\n\nThis also deletes its ${mine.length} hours block${mine.length === 1 ? '' : 's'} (${hoursText(mine.reduce((s, g) => s + Number(g.hours_granted || 0), 0))}).`
        + `${tasks.length ? ` The ${tasks.length} task${tasks.length === 1 ? '' : 's'} set aside for ${tasks.length === 1 ? 'it' : 'them'} go back to Auto.` : ''}`
        + `\n\nTime already logged stays on the tasks and is charged to the remaining blocks. This cannot be undone.`
        + `${period.status === 'active' ? '\n\nThis is the ACTIVE period.' : ''}`;
    if (!confirm(msg)) return;
    // .select() returns the rows actually removed: a row-level-security policy that blocks deletes removes nothing and raises no error.
    if (mine.length) {
        const g = await db.from('hours_grant').delete().eq('period_id', period.id).select('id');
        if (g.error) { alert(friendly(g.error)); return; }
        if ((g.data || []).length < mine.length) { alert('The hours blocks could not be deleted (the database refused). Run supabase/migrations/2026_11c_delete_plan_periods.sql, then try again.'); return; }
    }
    const p = await db.from('maintenance_plan_period').delete().eq('id', period.id).select('id');
    if (p.error) { alert(friendly(p.error)); return; }
    if (!(p.data || []).length) { alert('The period could not be deleted (the database refused). Run supabase/migrations/2026_11c_delete_plan_periods.sql, then try again.'); return; }
    if (tasks.length) await saveTaskGrants(client, tasks.map((t) => ({ taskId: t.id, grantId: null })));
    OL.closeModal(); await reloadAndRedraw(client.id);
}
export async function submitEditPeriod(periodId) {
    const { client, period, grants } = findPeriod(periodId); if (!period) return;
    const patch = { start_date: val('pe-start'), due_date: val('pe-due'), tier: val('pe-tier') };
    if (val('pe-allot') !== '') patch.allotment = val('pe-allot');
    patch.coversFrom = val('pe-covers');
    const res = await savePeriodEdit(period, grants, patch);
    if (res.error) { alert(res.error); return; }
    OL.closeModal(); await reloadAndRedraw(client.id);
}
export async function setPeriodRenewing(periodId, isRenewing) {
    const { client, period, grants } = findPeriod(periodId); if (!period) return;
    const res = await savePeriodEdit(period, grants, { renewing: !!isRenewing });
    if (res.error) alert(res.error);
    await reloadAndRedraw(client.id);
}

export function openClosePeriodModal(periodId) {
    const { period } = findPeriod(periodId); if (!period) return;
    const next = addDaysIso(period.due_date, 1);
    openModal(`${modalHead('Close plan period')}<div class="modal-body" style="padding-top:14px;">
        <p class="tiny muted" style="margin-bottom:14px;">Closing ends the period ${esc(niceDate(period.start_date))} to ${esc(niceDate(period.due_date))}. Unused hours can be extended as a courtesy carryover, which expires ${period.renewing ? '6' : '3'} months after the period ends${period.renewing ? ' (the client is renewing)' : ' (not renewing)'}.</p>
        ${field('Hours to carry over (optional)', `<input id="pc-carry" type="number" min="0" step="0.25" class="modal-input" placeholder="0">`)}
        ${field('Carried over until (optional)', `<input id="pc-carry-exp" type="date" class="modal-input">`)}
        <div class="tiny muted" style="margin:-6px 0 12px;">Leave the date blank to use the standard ${period.renewing ? '6' : '3'} months.</div>
        <label class="tiny" style="display:flex; align-items:center; gap:6px; margin-bottom:10px;"><input id="pc-next" type="checkbox" onchange="document.getElementById('pc-next-box').style.display = this.checked ? 'block' : 'none'"> Start the next period on ${esc(niceDate(next))}</label>
        <div id="pc-next-box" style="display:none; margin-bottom:12px;">
            ${field('Next period tier', tierSelectHtml('pc-tier', 'pc-allot', ''))}
            ${field('Next period hours allotment', `<input id="pc-allot" type="number" min="0" step="0.25" class="modal-input" placeholder="e.g. 24" ${hoursOnInput('pc-tier', 'pc-allot')}>`)}
            <label class="tiny" style="display:flex; align-items:center; gap:6px;"><input id="pc-renew" type="checkbox"> Mark the next period as renewing</label>
        </div>
        <button class="btn primary" style="width:100%; justify-content:center;" onclick="OL.submitClosePeriod('${esc(periodId)}')">Close period</button></div>`);
}
export async function submitClosePeriod(periodId) {
    const { client, period } = findPeriod(periodId); if (!period) return;
    const res = await savePeriodClose(period, { carryoverHours: val('pc-carry'), carryoverExpires: val('pc-carry-exp'), renewNext: checked('pc-next'), nextAllotment: val('pc-allot'), nextRenewing: checked('pc-renew'), nextTier: val('pc-tier') });
    if (res.error) { alert(res.error); return; }
    OL.closeModal(); await reloadAndRedraw(client.id);
}

export function openUpgradeTierModal(periodId) {
    const { period } = findPeriod(periodId); if (!period) return;
    const opts = MAINTENANCE_TIERS.map((t) => `<option value="${esc(t.title)}">${esc(t.title)} · ${esc(hoursText(t.hours))}</option>`).join('');
    openModal(`${modalHead('Change tier')}<div class="modal-body" style="padding-top:14px;">
        <p class="tiny muted" style="margin-bottom:14px;">The current tier is prorated for the months it ran and ends the day before the change. Hours the old tier went over are covered by the new tier's hours. This works for a downgrade as well as an upgrade.</p>
        ${field('Change to', `<select id="ut-tier" class="modal-input" onchange="OL.utRecalc('${esc(periodId)}')">${opts}</select>`)}
        ${field('Change date', `<input id="ut-date" type="date" class="modal-input" value="${todayIso()}" oninput="OL.utRecalc('${esc(periodId)}')">`)}
        <label class="tiny" style="display:flex; gap:8px; align-items:flex-start; margin-bottom:8px; cursor:pointer;"><input type="radio" name="ut-mode" value="finish" checked style="width:auto !important; margin-top:2px;" onchange="OL.utRecalc('${esc(periodId)}')"><span><strong>Finish current period</strong><br><span class="muted">The new tier runs to ${esc(niceDate(period.due_date))}, with its hours prorated for the time left.</span></span></label>
        <label class="tiny" style="display:flex; gap:8px; align-items:flex-start; margin-bottom:12px; cursor:pointer;"><input type="radio" name="ut-mode" value="extend" style="width:auto !important; margin-top:2px;" onchange="OL.utRecalc('${esc(periodId)}')"><span><strong>Extend period</strong><br><span class="muted">The new tier starts on the upgrade date for a full year, with all of its hours.</span></span></label>
        <div id="ut-preview" class="card tiny" style="padding:12px; margin-bottom:12px;"></div>
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
            ${field('Carry unused hours forward (h)', `<input id="ut-carry" type="number" min="0" step="0.25" class="modal-input" oninput="this.dataset.touched='1'; OL.utRecalc('${esc(periodId)}')">`)}
            ${field('Carryover expires', `<input id="ut-carry-exp" type="date" class="modal-input" oninput="this.dataset.touched='1'">`)}
        </div>
        <div id="ut-carry-note" class="tiny muted" style="margin:-6px 0 12px;"></div>
        <button class="btn primary" style="width:100%; justify-content:center;" onclick="OL.submitUpgradeTier('${esc(periodId)}')">Change tier</button></div>`);
    utRecalc(periodId);
}
const utOpts = () => ({ newTier: val('ut-tier'), effective: val('ut-date'), mode: document.querySelector('input[name="ut-mode"]:checked')?.value || 'finish', carryHours: val('ut-carry'), carryExpires: val('ut-carry-exp') });
export function utRecalc(periodId) {
    const { period, grants } = findPeriod(periodId); const box = document.getElementById('ut-preview'); if (!period || !box) return;
    const plan = planUpgradeTier({ period, grants, ...utOpts() });
    if (plan.error) { box.innerHTML = `<span class="muted">${esc(plan.error)}</span>`; return; }
    // Suggest carrying forward what is left of the old tier's prorated hours (until the person types their own figure).
    const carryEl = document.getElementById('ut-carry'), expEl = document.getElementById('ut-carry-exp'), noteEl = document.getElementById('ut-carry-note');
    if (carryEl && expEl) {
        const client = getActiveClient(), slot = slotFor(client?.id);
        const old = (grants || []).find((g) => g.period_id === period.id && g.source === 'plan_allotment' && g.status === 'active') || (grants || []).find((g) => g.period_id === period.id && g.source === 'plan_allotment');
        let used = 0;
        try { used = old ? usedHoursOf(ledgerFor(client, slot), old) : 0; } catch (e) { console.error(e); }
        const unused = Math.max(0, Math.round((plan.oldProrated - used) * 100) / 100);
        if (!carryEl.dataset.touched) carryEl.value = unused > 0 ? String(unused) : '';
        if (!expEl.dataset.touched) expEl.value = carryoverExpiry(plan.dayBefore, !!period.renewing);
        if (noteEl) noteEl.textContent = `The old tier's prorated hours are ${hoursText(plan.oldProrated)} and ${hoursText(Math.round(used * 100) / 100)} have been used so far. Whatever you enter here stays available as a courtesy carryover; clear it (or enter 0) to let the unused hours end with the old tier.`;
    }
    const mo = (n) => `${Math.round(n * 100) / 100} month${Math.round(n * 100) / 100 === 1 ? '' : 's'}`;
    box.innerHTML = `<div><strong>${esc(periodTierTitle(period, plan.oldHours) || 'Current tier')}</strong>: ${esc(niceDate(period.start_date))} to ${esc(niceDate(plan.dayBefore))}, ${esc(mo(plan.elapsedMonths))}, <strong>${esc(hoursText(plan.oldProrated))}</strong> of ${esc(hoursText(plan.oldHours))}</div>
        <div style="margin-top:4px;"><strong>${esc(val('ut-tier'))}</strong>: ${esc(niceDate(plan.newStart))} to ${esc(niceDate(plan.newDue))}${plan.remainingMonths != null ? `, ${esc(mo(plan.remainingMonths))}` : ', full year'}, <strong>${esc(hoursText(plan.newHours))}</strong></div>`;
}
export async function submitUpgradeTier(periodId) {
    const { client, period, grants } = findPeriod(periodId); if (!period) return;
    const res = await savePeriodUpgrade(period, grants, utOpts());
    if (res.error) { alert(res.error); return; }
    OL.closeModal(); await reloadAndRedraw(client.id);
}

export function openAdHocPurchaseModal() {
    const client = getActiveClient(); if (!client) return;
    syncGrantLabel(client);
    const coaching = isCoachingClient(client);
    openModal(`${modalHead(coaching ? 'Log prepaid hours' : 'Ad hoc purchase')}<div class="modal-body" style="padding-top:14px;">
        <p class="tiny muted" style="margin-bottom:14px;">${coaching ? 'Hours the client has paid for ahead of time. Billable time on their coaching calls and tasks comes out of these hours. They expire one year after the date paid unless you set a different date.' : 'Hours bought as needed. They expire one year after the purchase date.'}</p>
        ${field('Hours', `<input id="ah-hours" type="number" min="0" step="0.25" class="modal-input" placeholder="e.g. 10">`)}
        ${field(coaching ? 'Date paid' : 'Purchase date', `<input id="ah-date" type="date" class="modal-input" value="${todayIso()}">`)}
        ${coaching ? field('Expires (optional)', `<input id="ah-exp" type="date" class="modal-input">`) : ''}
        ${field('Covers hours from (optional)', `<input id="ah-covers" type="date" class="modal-input">`)}
        <div class="tiny muted" style="margin:-6px 0 12px;">Leave blank to cover time from the purchase date on. Set an earlier date when the purchase pays for hours already used, such as overage on the plan period: time logged from that date on, after the plan hours run out, is charged to it. The expiry still follows the purchase date.</div>
        ${field('Note (optional)', `<input id="ah-note" type="text" class="modal-input" placeholder="e.g. Invoice 1042">`)}
        <button class="btn primary" style="width:100%; justify-content:center;" onclick="OL.submitAdHocPurchase()">${coaching ? 'Log prepaid hours' : 'Add hours'}</button></div>`);
}
export async function submitAdHocPurchase() {
    const client = getActiveClient(); if (!client) return;
    const res = await saveAdHoc(client.id, { hours: val('ah-hours'), purchasedOn: val('ah-date'), note: val('ah-note'), expiresOn: val('ah-exp'), coversFrom: val('ah-covers') });
    if (res.error) { alert(res.error); return; }
    OL.closeModal(); await reloadAndRedraw(client.id);
}

// ---------------- editing an ad hoc purchase or carryover ----------------
const STATUS_LABEL = { active: 'Active', used_up: 'Used up', expired: 'Expired' };
function findGrant(grantId) { const client = getActiveClient(); return { client, grant: slotFor(client?.id).grants.find((g) => String(g.id) === String(grantId)) }; }

export function openEditGrantModal(grantId) {
    const { client: gc, grant } = findGrant(grantId); if (!grant || !canManage()) return;
    syncGrantLabel(gc);
    const adHoc = grant.source === 'ad_hoc_purchase';
    const d = (v) => esc(String(v || '').slice(0, 10));
    openModal(`${modalHead(`Edit ${esc((GRANT_LABEL[grant.source] || 'grant').toLowerCase())}`)}<div class="modal-body" style="padding-top:14px;">
        ${field('Hours', `<input id="eg-hours" type="number" min="0" step="0.25" class="modal-input" value="${esc(grant.hours_granted)}">`)}
        <div style="display:grid; grid-template-columns:1fr 1fr; gap:12px;">
            ${field(adHoc ? 'Purchase date' : 'Starts', `<input id="eg-granted" type="date" class="modal-input" value="${d(grant.granted_on)}" ${adHoc ? 'oninput="OL.egRecalc()"' : ''}>`)}
            ${field('Expires', `<input id="eg-expires" type="date" class="modal-input" value="${d(grant.expires_on)}" oninput="this.dataset.touched='1'">`)}
        </div>
        ${adHoc ? '<div class="tiny muted" style="margin:-6px 0 12px;">Changing the purchase date moves the expiry to a year later, unless you set the expiry yourself.</div>' : ''}
        ${adHoc ? field('Covers hours from (optional)', `<input id="eg-covers" type="date" class="modal-input" value="${d(grant.covers_from)}">`) + '<div class="tiny muted" style="margin:-6px 0 12px;">An earlier date than the purchase date lets this purchase absorb hours already used (for example plan period overage). Clear it to cover time from the purchase date on.</div>' : ''}
        ${field('Status', `<select id="eg-status" class="modal-input">${GRANT_STATUSES.map((st) => `<option value="${st}" ${grant.status === st ? 'selected' : ''}>${STATUS_LABEL[st]}</option>`).join('')}</select>`)}
        ${field('Note (optional)', `<input id="eg-note" type="text" class="modal-input" value="${esc(grant.note || '')}" placeholder="e.g. Invoice 1042">`)}
        <div style="display:flex; gap:10px;">
            <button class="btn primary" style="flex:1; justify-content:center;" onclick="OL.submitEditGrant('${esc(grant.id)}')">Save</button>
            <button class="btn soft" style="color:#ef4444;" onclick="OL.deleteGrant('${esc(grant.id)}')">Delete</button>
        </div></div>`);
}
export function egRecalc() {
    const s = val('eg-granted'); const exp = document.getElementById('eg-expires');
    if (exp && !exp.dataset.touched && validDate(s)) exp.value = adHocExpiry(s);
}
export async function submitEditGrant(grantId) {
    const { client, grant } = findGrant(grantId); if (!grant) return;
    const plan = planEditGrant({ grant, patch: { hours: val('eg-hours'), granted_on: val('eg-granted'), expires_on: val('eg-expires'), status: val('eg-status'), note: val('eg-note'), ...(document.getElementById('eg-covers') ? { covers_from: val('eg-covers') } : {}) } });
    if (plan.error) { alert(plan.error); return; }
    const { error } = await db.from('hours_grant').update(plan.update).eq('id', grant.id);
    if (error) { alert(friendly(error)); return; }
    OL.closeModal(); await reloadAndRedraw(client.id);
}
export async function deleteGrant(grantId) {
    const { client, grant } = findGrant(grantId); if (!grant) return;
    const tasks = (client.projectData?.clientTasks || []).filter((t) => String(t.hoursGrantId || '') === String(grant.id));
    if (!confirm(`Delete this ${(GRANT_LABEL[grant.source] || 'grant').toLowerCase()} (${hoursText(grant.hours_granted)})?${tasks.length ? ` The ${tasks.length} task${tasks.length === 1 ? '' : 's'} set aside for it go back to Auto.` : ''} Time already logged stays on the tasks.`)) return;
    const { error } = await db.from('hours_grant').delete().eq('id', grant.id);
    if (error) { alert(friendly(error)); return; }
    if (tasks.length) await saveTaskGrants(client, tasks.map((t) => ({ taskId: t.id, grantId: null })));
    OL.closeModal(); await reloadAndRedraw(client.id);
}

// ---------------- Client Requests ----------------
function closedNames() {
    const names = (typeof OL.getSystemStatuses === 'function' ? OL.getSystemStatuses() : []).filter((s) => s.isClosed).map((s) => s.name);
    return names.length ? names : ['Done'];
}

function requestRowHtml(client, item, position, today) {
    const w = deriveWorkStatus(item, client.projectData.clientTasks || [], { closedNames: closedNames() });
    const holder = w.role ? assigneeForRole(client, state.master?.roles || [], w.role === 'communication' ? /communicat/i : w.role === 'testing' ? /test/i : /implement/i, '') : '';
    const done = String(item.status || '') === 'Done';
    const color = done ? '#94a3b8' : w.status === 'pending_sphynx_action' ? '#64c6a2' : '#f59e0b';
    const age = requestAgeDays(item, today);
    const type = String(item.requestType || 'revision');
    const bar = typeof OL.requestTasksRowHtml === 'function' ? OL.requestTasksRowHtml(client, item, { editAction: 'OL.openMaintenanceRequestModal' }) : '';
    return `
        <div style="border-bottom:1px solid var(--line); ${done ? 'opacity:0.65;' : ''}">
            <div style="display:flex; align-items:center; gap:10px; padding:10px 12px; cursor:pointer;" onclick="OL.openMaintenanceRequestModal('${esc(item.id)}')">
                <div style="width:22px; text-align:center; color:var(--muted); font-weight:700;" title="${done ? 'Finished' : 'Place in the queue'}">${done ? '✓' : position}</div>
                <div style="flex:1; min-width:0;">
                    <strong style="display:block; font-size:13px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${esc(item.name || 'Request')}</strong>
                    <div class="tiny muted">${esc(type.charAt(0).toUpperCase() + type.slice(1))} · ${esc(SOURCE_LABEL[item.source] || 'Other')}${item.reporter ? ' · ' + esc(item.reporter) : ''} · received ${esc(niceDate(item.receivedAt))}${done ? '' : ` (${age} day${age === 1 ? '' : 's'} ago)`}</div>
                </div>
                ${holder ? `<span class="tiny muted" style="flex-shrink:0;">${esc(holder)}</span>` : ''}
                <span class="pill tiny" style="flex-shrink:0; border:1px solid ${color}; color:${color};">${esc(WORK_STATUS_LABELS[w.status] || w.status)}</span>
            </div>
            ${bar}
        </div>`;
}

export function renderClientRequests() {
    const main = document.getElementById('mainContent');
    const client = getActiveClient();
    if (!main) return;
    if (!client) { main.innerHTML = '<div class="card" style="padding:20px;">Pick a client first.</div>'; return; }

    const pd = client.projectData || {};

    // 1. All items across all scoping sheets
    const scopedItems = (pd.scopingSheets || []).flatMap(s => s?.lineItems || []);
    const scopedIds = new Set(scopedItems.map(i => String(i.id)));
    const scopedResourceIds = new Set(scopedItems.map(i => String(i.resourceId)).filter(Boolean));

    // 2. Standalone requests not on a scoping sheet
    const standaloneRequests = (pd.clientRequests || []).filter(r => !scopedIds.has(String(r.id)));

   // 3. Local resources not yet on a scoping sheet (always marked as Done)
    const unscopedResources = (pd.localResources || [])
        .filter(r => !scopedResourceIds.has(String(r.id)))
        .map(r => ({
            id: r.id,
            resourceId: r.id,
            name: r.name,
            requestType: r.type || 'build',
            status: 'Done'
        }));

    const allItems = [...scopedItems, ...standaloneRequests, ...unscopedResources];

    const openItems = allItems.filter(i => String(i.status || '') !== 'Done');
    const doneItems = allItems.filter(i => String(i.status || '') === 'Done');

    const today = todayIso();
    const showDone = !!OL._showDoneClientRequests;

    main.innerHTML = `
        <div class="section-header" style="display:flex; justify-content:space-between; align-items:flex-start;">
            <div><h2><i data-lucide="inbox" style="width:24px;height:24px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Client Requests</h2><div class="small muted">${esc(client.meta?.name || '')} · served first come, first served</div></div>
            <button class="btn primary" onclick="OL.openMaintenanceRequestModal()">+ Add request</button>
        </div>
        <div class="card" style="padding:0; overflow:hidden;">
            <div class="tiny bold uppercase muted" style="padding:10px 12px; border-bottom:1px solid var(--line);">Open (${openItems.length})</div>
            ${openItems.length ? openItems.map((item, i) => requestRowHtml(client, item, i + 1, today)).join('') : '<div class="tiny muted" style="padding:16px;">Nothing waiting. New requests from email, the portal, a meeting or a call go here.</div>'}
        </div>
        ${doneItems.length ? `
        <div class="card" style="padding:0; overflow:hidden; margin-top:16px;">
            <div class="tiny bold uppercase muted" style="padding:10px 12px; cursor:pointer;" onclick="OL._showDoneClientRequests = !OL._showDoneClientRequests; OL.renderClientRequests()">${showDone ? '▾' : '▸'} Finished (${doneItems.length})</div>${showDone ? doneItems.map((item) => requestRowHtml(client, item, '', today)).join('') : ''}
        </div>` : ''}`;

    if (window.lucide) window.lucide.createIcons();
}

export function openMaintenanceRequestModal(itemId) {
    const client = getActiveClient(); if (!client) return;
    const sheet = maintenanceSheetOf(client.projectData);
    const item = itemId ? sheet?.lineItems?.find((i) => String(i.id) === String(itemId)) : null;
    // This tab lists requests from every sheet, but this editor only knows the
    // maintenance sheet. A request that lives on the main scoping sheet
    // belongs in the scoping request editor — otherwise it opens as a blank
    // "Add client request" form.
    if (itemId && !item) {
        const onMain = (client.projectData?.scopingSheets || []).some((sh) => sh && (sh.lineItems || []).some((i) => String(i?.id) === String(itemId)));
        if (onMain && typeof OL.openRequestLineModal === 'function') { OL.openRequestLineModal(itemId); return; }
    }
    const isEdit = !!item;
    const done = String(item?.status || '') === 'Done';
    const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
    const covered = new Set((item?.resourceIds || []).map(String));
    const resources = (client.projectData?.localResources || []).filter((r) => r && !String(r.id).startsWith('step-'));
    openModal(`${modalHead(isEdit ? 'Edit client request' : 'Add client request')}
        <div class="modal-body" style="padding-top:14px;">
            ${field('Title', `<input id="mr-title" type="text" class="modal-input" placeholder="e.g. Intake form redirect loops" value="${esc(item?.name || '')}" autofocus>`)}
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap:12px;">
                ${field('Type', `<select id="mr-type" class="modal-input">${getRequestTypes().map((t) => opt(t.key, t.label, item?.requestType || 'revision')).join('')}</select>`)}
                ${field('Came in by', `<select id="mr-source" class="modal-input">${REQUEST_SOURCES.map((s) => opt(s.key, s.label, item?.source || 'email')).join('')}</select>`)}
                ${field('Reported by', `<input id="mr-reporter" type="text" class="modal-input" placeholder="Name or email" value="${esc(item?.reporter || '')}">`)}
                ${field('Received', `<input id="mr-received" type="date" class="modal-input" value="${esc(item?.receivedAt || todayIso())}">`)}
            </div>
            ${resources.length ? field('Resources it touches (optional)', `<div style="max-height:130px; overflow-y:auto; border:1px solid var(--line); border-radius:6px; padding:6px 8px;">
                ${resources.map((r) => `<label class="tiny" style="display:flex; align-items:center; gap:6px; padding:2px 0;"><input type="checkbox" class="mr-res" value="${esc(r.id)}" ${covered.has(String(r.id)) ? 'checked' : ''}> ${esc(r.name || 'Untitled')}${r.type ? ` <span class="muted">(${esc(r.type)})</span>` : ''}</label>`).join('')}</div>`) : ''}
            ${field('Notes (optional)', `<textarea id="mr-notes" class="modal-input" rows="3">${esc(item?.notes || '')}</textarea>`)}
            ${isEdit && OL.renderDependencySection ? OL.renderDependencySection(client.id, 'request', item.id) : ''}
            ${isEdit && OL.renderRollupSection ? OL.renderRollupSection(client.id, 'request', item.id) : ''}
            <div style="display:flex; gap:10px; flex-wrap:wrap;">
                <button class="btn primary" style="flex:1; justify-content:center;" onclick="OL.saveMaintenanceRequest(${itemId ? `'${esc(itemId)}'` : 'null'})">${isEdit ? 'Save' : 'Add to the queue'}</button>
                ${isEdit ? `<button class="btn soft" onclick="OL.setMaintenanceRequestDone('${esc(itemId)}', ${done ? 'false' : 'true'})">${done ? 'Reopen' : 'Mark done'}</button>
                <button class="btn soft" style="color:#ef4444;" onclick="OL.deleteMaintenanceRequest('${esc(itemId)}')">Delete</button>` : ''}
            </div>
        </div>`);
    if (isEdit && OL.hydrateRollupSection) OL.hydrateRollupSection(client.id, 'request', item.id);
    if (isEdit) OL.setComposeContext?.({ kind: 'request', clientId: client.id, id: item.id });
}

function readRequestForm() {
    return {
        title: val('mr-title'), requestType: val('mr-type') || 'revision', source: val('mr-source') || 'manual', reporter: val('mr-reporter'),
        receivedAt: val('mr-received'), notes: val('mr-notes'),
        resourceIds: Array.from(document.querySelectorAll('.mr-res')).filter((c) => c.checked).map((c) => c.value),
    };
}

export async function saveMaintenanceRequest(itemId) {
    const client = getActiveClient(); if (!client) return;
    const form = readRequestForm();
    if (!form.title.trim()) { alert('Give the request a title.'); return; }
    const sheet = ensureMaintenanceSheet(client.projectData);
    const existing = itemId ? sheet.lineItems.find((i) => String(i.id) === String(itemId)) : null;
    const built = buildMaintenanceRequest({ ...form, id: existing?.id, resourceId: existing?.resourceId, status: existing?.status }, { uid, now: new Date().toISOString() });
    if (existing) {
        Object.assign(existing, { name: built.name, requestType: built.requestType, source: built.source, reporter: built.reporter, notes: built.notes, receivedAt: built.receivedAt });
        if (built.resourceIds) existing.resourceIds = built.resourceIds; else delete existing.resourceIds;
    } else {
        sheet.lineItems.push(built);
    }
    await persist();
    OL.closeModal();
    renderClientRequests();
}

export async function setMaintenanceRequestDone(itemId, isDone) {
    const client = getActiveClient();
    const item = maintenanceSheetOf(client?.projectData)?.lineItems?.find((i) => String(i.id) === String(itemId));
    if (!item) return;
    if (isDone) { item.status = 'Done'; item.doneAt = todayIso(); } else { item.status = 'Do Now'; delete item.doneAt; }
    await persist();
    OL.closeModal();
    renderClientRequests();
}

export async function deleteMaintenanceRequest(itemId) {
    const client = getActiveClient();
    const sheet = maintenanceSheetOf(client?.projectData);
    if (!sheet || !confirm('Delete this request? Its tasks stay, but they are no longer linked to a request.')) return;
    sheet.lineItems = sheet.lineItems.filter((i) => String(i.id) !== String(itemId));
    await persist();
    OL.closeModal();
    renderClientRequests();
}

// ---- ONE-TIME MIGRATION: move a client's open Client Requests items onto
// the real scoping sheet (Backlog if they had no status yet, otherwise
// wherever their existing status/round already put them). Console-only, not wired to any
// button — run once per affected client:
//   OL.migrateClientRequestsToBacklog(['client-id-1', 'client-id-2'])
// Pulls from BOTH places an open request can currently live: the
// maintenance-kind sheet's lineItems (the current model), and the legacy
// standalone projectData.clientRequests array (pre-dates the sheet model —
// same fallback renderClientRequests/findRequestItem already read from).
// Only moves items whose status isn't Done/Don't Do; preserves each item's
// id (so any task already linked to it via requestLineItemId/links[] keeps
// working — findRequestItem/findRequestsForTask search every sheet, so the
// link doesn't care which sheet the item lives on). PRESERVES status/round
// as-is — this is a relocation, not a reclassification; an item already
// "Do Now" and being actively worked stays "Do Now". Only an item with no
// status at all defaults to Backlog/no round. Also preserves resourceId —
// the field the round view and pricing actually key off — generating a
// fresh "reqline-" placeholder only if the item had none at all; any
// resourceId it already had (real or reqline-placeholder) is kept as
// resourceId itself, not folded into the separate resourceIds (extra
// resources) array. Leaves the maintenance sheet's plan/hours tracking
// (grants, periods) completely untouched — this only moves the request
// line items.
// Second argument { includeClosed = true }: Done / Don't Do requests move too (as-is, status and round kept) so the
// tasks still linked to them have a parent on a real sheet. Every field on the request is carried over, not just a
// fixed list (Drive files, comments and anything else stay on it); only the fields below are set or defaulted.
export async function migrateClientRequestsToBacklog(clientIds, { includeClosed = true } = {}) {
    const results = [];
    const ids = (clientIds && clientIds.length) ? clientIds : Object.keys(state.clients || {});
    for (const clientId of ids) {
        await loadFullClient(clientId).catch(() => null);
        const client = state.clients?.[clientId];
        if (!client) { results.push({ clientId, error: 'Client not found' }); continue; }

        await updateAndSync(() => {
            const pd = client.projectData;
            if (!pd) return;
            if (!Array.isArray(pd.scopingSheets)) pd.scopingSheets = [{ id: 'initial', lineItems: [] }];
            const mSheet = maintenanceSheetOf(pd);
            const mainSheet = pd.scopingSheets.find((s) => !isMaintenanceSheet(s));
            if (!mainSheet) { results.push({ clientId, clientName: client.meta?.name, moved: [] }); return; }

            const isOpen = (i) => !!i && (includeClosed || (String(i.status || '') !== 'Done' && !/^Don.t Do$/i.test(String(i.status || ''))));
            const mainIds = new Set((mainSheet.lineItems || []).map((i) => String(i?.id)));
            const fromSheet = (mSheet?.lineItems || []).filter((i) => isOpen(i) && !mainIds.has(String(i.id)));
            // Same de-dupe renderClientRequests already does: a standalone
            // item whose id also shows up on some scoping sheet is the
            // same request, not a second one.
            const scopedIds = new Set((pd.scopingSheets || []).flatMap((s) => s?.lineItems || []).map((i) => String(i.id)));
            const fromStandalone = (pd.clientRequests || []).filter((i) => isOpen(i) && !scopedIds.has(String(i.id)));
            const moving = [...fromSheet, ...fromStandalone];

            moving.forEach((item) => {
                const extras = [
                    item.source ? `Source: ${item.source}` : '',
                    item.reporter ? `Reported by: ${item.reporter}` : '',
                    item.receivedAt ? `Received: ${item.receivedAt}` : '',
                ].filter(Boolean).join(' · ');
                const resourceId = item.resourceId || ('reqline-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
                const hasStatus = !!String(item.status || '').trim();
                if (!Array.isArray(mainSheet.lineItems)) mainSheet.lineItems = [];
                const isClosed = String(item.status || '') === 'Done' || /^Don.t Do$/i.test(String(item.status || ''));
                mainSheet.lineItems.push({
                    ...item,
                    id: item.id,
                    resourceId,
                    ...(Array.isArray(item.resourceIds) && item.resourceIds.length ? { resourceIds: item.resourceIds } : {}),
                    name: item.name,
                    requestType: item.requestType || 'build',
                    status: hasStatus ? item.status : 'Backlog',
                    responsibleParty: item.responsibleParty || 'Sphynx',
                    round: hasStatus ? (item.round ?? (isClosed ? null : 1)) : null,
                    teamMode: item.teamMode || 'everyone',
                    teamIds: item.teamIds || [],
                    data: item.data || {},
                    manualHours: item.manualHours || 0,
                    dependencies: item.dependencies || [],
                    notes: [item.notes, extras].filter(Boolean).join('\n\n'),
                });
            });

            if (mSheet) mSheet.lineItems = (mSheet.lineItems || []).filter((i) => !isOpen(i));
            if (Array.isArray(pd.clientRequests)) {
                const movingIds = new Set(fromStandalone.map((i) => String(i.id)));
                pd.clientRequests = pd.clientRequests.filter((i) => !movingIds.has(String(i?.id)));
            }
            results.push({ clientId, clientName: client.meta?.name, moved: moving.map((i) => i.name || i.id) });
        }, clientId);
    }
    console.log('Migration complete:', results);
    return results;
}

// Maintenance clients: the active plan period and the hours picture the monthly check-in email reports (the open block
// only, the same figures as the tracking bar). Throws if the hours cannot be loaded; null when there is no plan period or
// no hours block yet.
export async function maintenanceHoursSummary(client) {
    if (!client) throw new Error('Hours summary: no project given.');
    const slot = await loadMaintenanceData(client.id);
    if (slot.error) throw new Error(`Could not load the maintenance hours: ${slot.error}`);
    if (!slot.grants.length) return null;
    syncGrantLabel(client);
    const ledger = ledgerFor(client, slot);
    const pool = poolOf(ledger);                 // every block available for new work: plan allotment, carryover, purchases
    if (!pool.length) return null;
    const r = (n) => Math.round(n * 1000) / 1000;
    const total = pool.reduce((sum, g) => sum + Number(g.hours_granted || 0), 0);
    const used = pool.reduce((sum, g) => sum + usedHoursOf(ledger, g), 0);
    const carry = pool.filter((g) => g.source === 'courtesy_carryover');
    const plan = pool.find((g) => g.source === 'plan_allotment') || null;
    const active = slot.periods.find((p) => p.status === 'active') || null;
    const planHours = plan ? Number(plan.hours_granted || 0) : 0;
    const expires = pool.map((g) => String(g.expires_on || '').slice(0, 10)).filter(Boolean).sort();
    return {
        coaching: isCoachingClient(client),
        tier: active ? periodTierTitle(active, planHours) : '',
        total: r(total), used: r(used), remaining: r(total - used),
        carryoverHours: r(carry.reduce((sum, g) => sum + Number(g.hours_granted || 0), 0)),
        carryoverUsed: r(carry.reduce((sum, g) => sum + usedHoursOf(ledger, g), 0)),
        carryoverExpires: carry.map((g) => String(g.expires_on || '').slice(0, 10)).filter(Boolean).sort()[0] || '',
        periodStart: active ? String(active.start_date).slice(0, 10) : '', periodEnd: active ? String(active.due_date).slice(0, 10) : '',
        lastExpires: expires.length ? expires[expires.length - 1] : '',
    };
}

// Coaching clients with prepaid hours: how many were paid for, used and are left, counting the same hours the Time Log
// shows (unexpired prepaid hours only). null for anyone else, or when no prepaid hours are logged.
export async function prepaidHoursSummary(client) {
    if (!client || !isCoachingClient(client)) return null;
    const slot = await loadMaintenanceData(client.id);
    if (slot.error || !slot.grants.length) return null;
    syncGrantLabel(client);
    const ledger = ledgerFor(client, slot);
    const f = currentBlockFigures(ledger);        // the open block only, never every block added together
    if (!f) return null;
    return { total: Math.round(f.total * 1000) / 1000, used: Math.round(f.used * 1000) / 1000, remaining: Math.round(f.left * 1000) / 1000 };
}

// The top card of the Maintenance & Hours page, for the client dashboard. null when the project has no maintenance plan.
// Loads the plan data the first time (and when the copy is over 30 s old) and calls onLoaded once it arrives.
export function maintenanceSummaryHtml(client, onLoaded) {
    if (!client || typeof OL.maintenanceTabAllowed === 'function' && !OL.maintenanceTabAllowed(client, 'maintenance')) return null;
    const mode = maintenanceMode(client);
    if (mode === null) return null;
    syncGrantLabel(client);
    const slot = slotFor(client.id);
    const stale = slot.loaded && Date.now() - (slot.loadedAt || 0) > 30000;
    if ((!slot.loaded || stale) && !slot.loading) {
        loadMaintenanceData(client.id).then(() => { if (typeof onLoaded === 'function') onLoaded(); });
    }
    if (slot.error) return `<div class="card" style="padding:16px; border-left:3px solid #ef4444;">Could not load the maintenance data: ${esc(slot.error)}</div>`;
    if (!slot.loaded) return '<div class="card" style="padding:16px;"><div class="tiny muted">Loading maintenance hours...</div></div>';
    const ledger = ledgerFor(client, slot);
    return mode === ONGOING ? periodCardHtml(client, slot, ledger) : adHocCardHtml(ledger);
}

// Requests still open on the project (the "Open" list of the Client Requests page).
export function clientOpenRequests(client) {
    const pd = client?.projectData || {};
    const scopedItems = (pd.scopingSheets || []).flatMap((s) => s?.lineItems || []);
    const scopedIds = new Set(scopedItems.map((i) => String(i.id)));
    const standalone = (pd.clientRequests || []).filter((r) => !scopedIds.has(String(r.id)));
    return [...scopedItems, ...standalone].filter((i) => String(i.status || '') !== 'Done');
}

window.OL = window.OL || {};
Object.assign(window.OL, {
    maintenanceSummaryHtml, clientOpenRequests, prepaidHoursSummary, maintenanceHoursSummary, renderMaintenancePage, renderClientRequests, loadMaintenanceData,
    openStartPeriodModal, ppRecalc, maintTierPicked, maintHoursTyped, setTaskHoursGrant, openGrantTasksModal, submitGrantTasks,
    openEditGrantModal, egRecalc, submitEditGrant, deleteGrant, submitStartPeriod, openEditPeriodModal, submitEditPeriod, setPeriodRenewing, deletePeriod,
    openClosePeriodModal, submitClosePeriod, openUpgradeTierModal, utRecalc, submitUpgradeTier, openAdHocPurchaseModal, submitAdHocPurchase, openPriorPeriodModal, priorRecalc, submitPriorPeriod,
    openMaintenanceRequestModal, saveMaintenanceRequest, setMaintenanceRequestDone, deleteMaintenanceRequest,
    maintenanceTabAllowed, migrateClientRequestsToBacklog,
});
