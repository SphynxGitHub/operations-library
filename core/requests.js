//======================= CORE / REQUESTS =======================//
// Mirrors each client's scoping line items (still stored in the client's
// project_data JSON) into the `requests` and `request_target` tables created
// by 001_lifecycle_tables.sql.
//
// The JSON stays the source of truth for now, so the scoping sheet keeps working
// exactly as before. This module only copies changes across after each save.
// It never throws into the app: if the tables are missing or blocked, it logs
// once and switches itself off for the session.
//
// Called from persist() in core/data.js, after a client saves successfully.

import { deriveWorkStatus, testingPhaseFor, WORK_STATUS } from './work-status.js';
import { requestResourceIds } from './request-pricing.js';
import { isMaintenanceSheet, MAINTENANCE_SHEET_ID } from './maintenance.js';

// Shown until the editable list loads from the request_types table. Audit and Troubleshoot fold into Revise;
// Meeting isn't a type someone picks any more — a meeting request comes directly from the booked calendar
// event (see MEETING_TYPES in features/request-tasks.js and core/conclusion.js's Quickstart naming, neither of
// which depend on this list). 'revision' is kept as the stored key so existing data and SOP templates
// (core/activation.js, core/testing.js) don't need remapping — 'Revise' is just its label now.
export const DEFAULT_REQUEST_TYPES = [
    { key: 'build',        label: 'Build' },
    { key: 'revision',     label: 'Revise' },
    { key: 'training',     label: 'Training' },
];
// Old keys a request might still carry from before this consolidation, and what they fold into.
export const CONSOLIDATED_REQUEST_TYPES = { audit: 'revision', troubleshoot: 'revision', meeting: 'build' };

// Where a working round stands. Anything pre-approval collapses into Drafting — there's no separate
// "presented to the client" or "revising the scope" state to track any more.
export const SHEET_STATUSES = ['Drafting', 'Sent', 'Approved', 'Declined', 'On Hold', 'Complete'];
// Old statuses a round might still carry from before this consolidation, and what they fold into.
export const CONSOLIDATED_SHEET_STATUSES = { 'Awaiting Go-Ahead': 'Drafting', 'Presented': 'Drafting', 'Revising': 'Drafting', 'Confirming Final Scope': 'Drafting' };

// ---- Backlog is "round 0", not a client decision ---------------------------------------------------------------
// A request is in the Backlog while it has no round (round 0). The client's decision (Do Now / Do Later) is a separate
// thing and is kept while it waits there. The Backlog is still stored the way it always was - status "Backlog", round
// null - because the rest of the app (pricing, the requests table, the scoping sheet) already reads it that way; what
// changes is that the decision is remembered in item.backlogDecision and given back when the request gets a round.
export const DEFAULT_DECISION = 'Do Now';
export const isBacklogItem = (item) => !!item && String(item.status || '') === 'Backlog';

// What the editor shows for the two fields.
export function decisionAndRoundOf(item) {
    if (!item) return { decision: DEFAULT_DECISION, round: 1 };
    if (isBacklogItem(item)) return { decision: String(item.backlogDecision || DEFAULT_DECISION), round: 0 };
    const r = parseInt(item.round, 10);
    return { decision: String(item.status || DEFAULT_DECISION), round: Number.isFinite(r) && r >= 1 ? r : 1 };
}

// Sets both fields from what was typed. Round 0 puts the request in the Backlog (keeping its decision); any round of 1
// or more takes it out, with the decision it had. A blank round counts as 1, as it always has.
export function applyDecisionAndRound(item, decision, roundRaw) {
    const dec = String(decision || '').trim() || (isBacklogItem(item) ? String(item.backlogDecision || DEFAULT_DECISION) : String(item.status || DEFAULT_DECISION));
    const raw = String(roundRaw ?? '').trim();
    const n = parseInt(raw, 10);
    const toBacklog = raw !== '' && Number.isFinite(n) && n <= 0;
    if (toBacklog) {
        item.backlogDecision = dec === 'Backlog' ? DEFAULT_DECISION : dec;
        item.status = 'Backlog';
        item.round = null;
    } else {
        item.status = dec === 'Backlog' ? DEFAULT_DECISION : dec;
        item.round = Number.isFinite(n) && n >= 1 ? n : 1;
        delete item.backlogDecision;
    }
    return item;
}

// A backlog request put into a round (Add to scoping sheet): it keeps the decision it was given, Do Now if none was.
export function moveOutOfBacklog(item, round) {
    return applyDecisionAndRound(item, isBacklogItem(item) ? (item.backlogDecision || DEFAULT_DECISION) : item.status, round);
}

// A round's own status string (falls back to the sheet-wide legacy flag exactly like isRoundApproved does).
// Used to decide whether a round is active enough for its client tasks to feed the consolidated follow-up —
// Drafting and Approved both count; On Hold and Declined don't.
export function roundStatusOf(sheet, round) {
    const key = String(round);
    const entry = sheet?.roundApprovals?.[key];
    if (entry && entry.status) return entry.status;
    return sheet?.status === 'Approved' ? 'Approved' : (sheet?.status || 'Drafting');
}

// The current round is the first APPROVED round that still has a Do Now item open.
// isReal lets callers ignore lines that are not really on the sheet.
export function getCurrentRound(sheet, isReal = () => true) {
    let current = null;
    (sheet?.lineItems || []).forEach((item) => {
        if (!item || typeof item !== 'object' || String(item.status || '') !== 'Do Now') return;
        if (!isReal(item)) return;
        const r = parseInt(item.round, 10);
        const round = Number.isFinite(r) && r >= 1 ? r : 1;
        if (!isRoundApproved(sheet, round)) return;   // an unapproved round never becomes "current" — see isRoundApproved
        if (current === null || round < current) current = round;
    });
    return current;
}

// Approval used to be one flag for the whole sheet (sheet.status ===
// 'Approved'), which meant approving the engagement once silently unlocked
// every round as it came up — round 2 started the moment round 1's items
// were done, with no separate go-ahead for round 2's own scope/price.
// Approval is now tracked per round in sheet.roundApprovals[round].status.
// A round with no explicit entry yet falls back to the legacy sheet-wide
// status, so sheets approved before this change keep working exactly as
// they did; any round given its own status going forward is gated on that
// instead.
export function isRoundApproved(sheet, round) {
    const key = String(round);
    const entry = sheet?.roundApprovals?.[key];
    // A Complete round was approved and has been worked through, so it still counts as approved.
    if (entry && entry.status) return entry.status === 'Approved' || entry.status === 'Complete';
    return sheet?.status === 'Approved' || sheet?.status === 'Complete';
}

// True for a Do Now line in the current round of a sheet whose round is approved.
export function isActiveItem(sheet, item, isReal = () => true) {
    if (!sheet || !item || String(item.status || '') !== 'Do Now') return false;
    const r = parseInt(item.round, 10);
    const round = Number.isFinite(r) && r >= 1 ? r : 1;
    if (!isRoundApproved(sheet, round)) return false;
    const current = getCurrentRound(sheet, isReal);
    return current !== null && round === current;
}

// The round to drop a backlog item into when it's pulled onto the sheet:
// the current draft/unapproved round if one exists, else (highest existing
// round) + 1. Backlog items themselves (round left null) are excluded from
// what counts as an "existing round" here.
export function nextOpenRound(sheet) {
    const rounds = new Set();
    (sheet?.lineItems || []).forEach((item) => {
        if (!item || String(item.status || '') === 'Backlog') return;
        const r = parseInt(item.round, 10);
        if (Number.isFinite(r) && r >= 1) rounds.add(r);
    });
    const sorted = [...rounds].sort((a, b) => a - b);
    const draft = sorted.find((r) => !isRoundApproved(sheet, r));
    if (draft !== undefined) return draft;
    return (sorted.length ? sorted[sorted.length - 1] : 0) + 1;
}

let requestTypes = DEFAULT_REQUEST_TYPES;
let typesRequested = false;
let disabled = false;
const lastSignature = {};   // clientId -> signature of the last mirrored state
const queue = {};           // clientId -> promise chain, so mirrors never overlap

export function getRequestTypes() {
    return requestTypes;
}

// ---- small helpers ----
const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';

const toNum = (v) => {
    if (isBlank(v)) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

const sameValue = (a, b) => {
    const aBlank = a === undefined || a === null;
    const bBlank = b === undefined || b === null;
    if (aBlank && bBlank) return true;
    if (aBlank || bBlank) return false;
    if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
    return a === b;
};

const sameNumber = (a, b) => {
    const x = toNum(a);
    const y = toNum(b);
    if (x === null && y === null) return true;
    if (x === null || y === null) return false;
    return x === y;
};

function chunk(list, size) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
}

function handleError(where, err) {
    const msg = String(err?.message || err || '');
    console.warn(`⚠️ Requests sync (${where}):`, msg);
    // Tables missing, or policies not applied yet: stop trying this session.
    if (/permission denied|row-level security|does not exist|42501|42P01/i.test(msg) ||
        ['42501', '42P01'].includes(err?.code)) {
        if (!disabled) {
            disabled = true;
            console.warn('⚠️ Requests sync switched off for this session. Run 001, 002 and 003 in Supabase, then reload.');
        }
    }
}

// ---- mapping: scoping line item -> request row ----
function mapDecision(status) {
    const s = String(status || '');
    if (s === 'Do Now') return 'do_now';
    if (s === 'Do Later') return 'do_later';
    if (/^Don.t Do$/i.test(s)) return 'dont_do';
    if (s === 'Done') return 'do_now';
    return null;
}

function mapParty(party) {
    const p = String(party || '').trim();
    if (!p || p === 'Sphynx') return 'sphynx';
    if (p === 'Joint') return 'joint';
    return 'client_team';   // any other value is the client's own company name
}

function findResource(client, masterResources, resourceId) {
    if (isBlank(resourceId)) return null;
    const local = (client.projectData?.localResources || []).find(r => r.id === resourceId);
    if (local) return local;
    return (masterResources || []).find(r => r.id === resourceId) || null;
}

// Requests that have just become active and have not yet had their activation rules run:
// Do Now lines in the current round of an approved sheet with no activatedAt stamp.
// The caller stamps activatedAt after firing, so each request activates once.
export function listNewActivations(client, masterResources) {
    const out = [];
    (client?.projectData?.scopingSheets || []).forEach((sheet) => {
        if (!sheet) return;

        const real = [];
        (sheet.lineItems || []).forEach((item) => {
            if (!item || typeof item !== 'object' || isBlank(item.id)) return;
            const resource = findResource(client, masterResources, item.resourceId);
            const title = !isBlank(item.name) ? String(item.name).trim() : (resource?.name || '');
            if (title) real.push({ item, title });
        });

        // Carries roundApprovals/status along so getCurrentRound's per-round
        // approval check (isRoundApproved) has what it needs — a bare
        // {lineItems} object here would make every round look unapproved.
        const current = getCurrentRound({ lineItems: real.map(r => r.item), roundApprovals: sheet.roundApprovals, status: sheet.status });
        if (current === null) return;

        real.forEach(({ item, title }) => {
            const r = parseInt(item.round, 10);
            const round = Number.isFinite(r) && r >= 1 ? r : 1;
            if (String(item.status || '') === 'Do Now' && round === current && !item.activatedAt) {
                out.push({ sheet, item, title, round });
            }
        });
    });
    return out;
}

// Where a client request came from, as the requests table allows it.
const REQUEST_SOURCES = ['meeting', 'email', 'portal', 'manual'];
function mapSource(v) { return REQUEST_SOURCES.includes(String(v || '')) ? String(v) : 'manual'; }

// Role ids by name, for the role that currently holds a request.
function roleIdFor(roles, kind) {
    const pattern = kind === 'communication' ? /communicat/i : kind === 'testing' ? /test/i : /implement/i;
    return (roles || []).find(r => pattern.test(String(r?.name || '')))?.id || null;
}

// Everything the requests table should hold for this client, from the JSON.
function buildDesired(client, masterResources, opts = {}) {
    const desired = [];
    const sheets = client.projectData?.scopingSheets || [];
    const tasks = client.projectData?.clientTasks || [];

    sheets.forEach((sheet) => {
        // Real lines only: a title (own name or its resource's) is required.
        const real = [];
        (sheet?.lineItems || []).forEach((item, idx) => {
            if (!item || typeof item !== 'object' || isBlank(item.id)) return;
            const resource = findResource(client, masterResources, item.resourceId);
            const title = !isBlank(item.name) ? String(item.name).trim() : (resource?.name || '');
            if (!title) return;   // empty shell: no name and the resource is gone
            real.push({ item, idx, resource, title });
        });

        // Active round = the first round, among this sheet's approved rounds,
        // that still has a Do Now line open (see isRoundApproved).
        const currentRound = getCurrentRound({ lineItems: real.map(r => r.item), roundApprovals: sheet.roundApprovals, status: sheet.status });

        real.forEach(({ item, idx, resource, title }) => {
            const status = String(item.status || '');
            const round = parseInt(item.round, 10);
            // A backlog item has no round yet — must stay null, not fall
            // back to 1, or it gets silently swept into Round 1's pricing/
            // approval aggregation as if it were already scheduled. See
            // BUILD_NOTES on why this has to be an explicit status check,
            // not just "round is blank" (a scheduled item can also have a
            // temporarily-blank round mid-edit).
            const roundNumber = status === 'Backlog' ? null : (Number.isFinite(round) && round >= 1 ? round : 1);

            const isMaint = isMaintenanceSheet(sheet);         // client requests in maintenance: no round, not from scoping
            const isActive = currentRound !== null && status === 'Do Now' && roundNumber === currentRound;
            // Work status only means something once a request is active.
            const phase = isActive ? testingPhaseFor(client.projectData, sheet.id, item, roundNumber) : null;
            const derived = isActive ? deriveWorkStatus(item, tasks, { closedNames: opts.closedNames, phase }) : null;

            desired.push({
                legacy: String(item.id),
                targetResourceId: resource ? String(item.resourceId) : null,
                // every real resource the request covers (the main one and any others), for the request's targets
                targetResourceIds: requestResourceIds(item).filter(id => findResource(client, masterResources, id)),
                explicitType: isBlank(item.requestType) ? null : String(item.requestType),
                sourceType: isMaint ? mapSource(item.source) : 'scoping_import',
                isActive,
                workStatus: derived ? derived.status : null,
                roleId: derived && derived.role ? roleIdFor(opts.roles, derived.role) : null,
                row: {
                    title,
                    client_decision: mapDecision(status),
                    responsible_party: mapParty(item.responsibleParty),
                    sheet_id: isBlank(sheet.id) ? null : String(sheet.id),
                    round_number: isMaint ? null : roundNumber,
                    position: idx + 1,
                    estimated_hours: toNum(item.manualHours),
                    rate: toNum(item.rate),
                    units: toNum(item.units),
                    total: toNum(item.total),
                    discount_value: toNum(item.discountValue),
                    notes: isBlank(item.notes) ? null : String(item.notes),
                },
                status,
            });
        });
    });

    return desired;
}

// Fields the mirror owns. Anything else on a request (targets added later,
// assignments, derived work status set by the app) is left alone.
const NUMERIC_KEYS = new Set([
    'round_number', 'position', 'estimated_hours', 'rate', 'units', 'total', 'discount_value',
]);

const OWNED = [
    'request_type', 'title', 'client_decision', 'responsible_party', 'lifecycle',
    'work_status', 'current_role_id', 'sheet_id', 'round_number', 'position', 'estimated_hours',
    'rate', 'units', 'total', 'discount_value', 'notes',
];

function computeRow(d, existing) {
    const row = { ...d.row };

    // Type: an explicit choice on the sheet wins; otherwise keep what the row has.
    row.request_type = d.explicitType || existing?.request_type || 'build';

    // Lifecycle comes straight from the sheet: Done, Don't Do, active (a Do Now line in
    // the current round of an approved sheet), or otherwise scoped.
    if (d.status === 'Done') row.lifecycle = 'done';
    else if (/^Don.t Do$/i.test(d.status)) row.lifecycle = 'declined';
    else row.lifecycle = d.isActive ? 'active' : 'scoped';

    // Work status is derived from the tasks linked to the request, for active requests.
    if (d.status === 'Done') row.work_status = WORK_STATUS.DONE;
    else if (d.isActive && d.workStatus) row.work_status = d.workStatus;
    else row.work_status = WORK_STATUS.PENDING;
    row.current_role_id = d.isActive ? d.roleId : null;

    return row;
}

async function runInBatches(items, size, fn) {
    for (const group of chunk(items, size)) {
        await Promise.all(group.map(fn));
    }
}

async function loadTypesOnce(db) {
    if (typesRequested) return;
    typesRequested = true;
    try {
        const { data, error } = await db
            .from('request_types')
            .select('key, label, sort_order')
            .order('sort_order', { ascending: true });
        if (error) throw error;
        if (Array.isArray(data) && data.length) {
            requestTypes = data.map(t => ({ key: t.key, label: t.label }));
            if (typeof window !== 'undefined' && window.OL) window.OL.requestTypes = requestTypes;
        }
    } catch (e) {
        handleError('load request types', e);
    }
}

async function doMirror(db, client, opts) {
    await loadTypesOnce(db);
    if (disabled) return;

    const desired = buildDesired(client, opts.masterResources, opts);
    const signature = JSON.stringify(desired.map(d => [d.legacy, d.row, d.explicitType, d.sourceType, d.status, d.isActive, d.workStatus, d.roleId, d.targetResourceId, d.targetResourceIds]));
    if (lastSignature[client.id] === signature) return;

    // 1. What exists already for this client (line-item requests only)
    const { data: existingRows, error: exErr } = await db
        .from('requests')
        .select(['id', 'legacy_line_item_id', 'source_type', ...OWNED].join(', '))
        .eq('client_id', client.id)
        .not('legacy_line_item_id', 'is', null)
        .range(0, 4999);
    if (exErr) throw exErr;

    const existingByLegacy = new Map((existingRows || []).map(r => [r.legacy_line_item_id, r]));
    const desiredLegacy = new Set(desired.map(d => d.legacy));

    // 2. Work out inserts, updates and deletes
    const toInsert = [];
    const toUpdate = [];
    for (const d of desired) {
        const existing = existingByLegacy.get(d.legacy);
        const row = computeRow(d, existing);
        if (!existing) {
            toInsert.push({
                client_id: client.id,
                legacy_line_item_id: d.legacy,
                source_type: d.sourceType || 'scoping_import',
                ...row,
            });
        } else {
            const patch = {};
            for (const key of OWNED) {
                const equal = NUMERIC_KEYS.has(key)
                    ? sameNumber(existing[key], row[key])
                    : sameValue(existing[key], row[key]);
                if (!equal) patch[key] = row[key];
            }
            if (Object.keys(patch).length) toUpdate.push({ id: existing.id, patch });
        }
    }

    // Removed from the sheet. Guard: an empty sheet never wipes existing requests,
    // in case the client loaded incompletely.
    const toDelete = desired.length === 0 ? [] : (existingRows || [])
        .filter(r => (r.source_type === 'scoping_import' || r.sheet_id === MAINTENANCE_SHEET_ID) && !desiredLegacy.has(r.legacy_line_item_id))
        .map(r => r.id);

    // 3. Apply
    const idByLegacy = new Map((existingRows || []).map(r => [r.legacy_line_item_id, r.id]));

    for (const group of chunk(toInsert, 100)) {
        const { data, error } = await db
            .from('requests')
            .insert(group)
            .select('id, legacy_line_item_id');
        if (error && error.code !== '23505') throw error;   // 23505 = already there (a parallel save)
        (data || []).forEach(r => idByLegacy.set(r.legacy_line_item_id, r.id));
    }

    await runInBatches(toUpdate, 10, async ({ id, patch }) => {
        const { error } = await db.from('requests').update(patch).eq('id', id);
        if (error) throw error;
    });

    for (const group of chunk(toDelete, 100)) {
        const { error } = await db.from('requests').delete().in('id', group);
        if (error) throw error;
    }

    // 4. Make sure each request points at its resource (adds only; never removes,
    //    so extra targets added elsewhere are safe)
    const wanted = desired
        .filter(d => idByLegacy.get(d.legacy))
        .flatMap(d => [...new Set([...(d.targetResourceId ? [d.targetResourceId] : []), ...(d.targetResourceIds || [])])]
            .map(id => ({ request_id: idByLegacy.get(d.legacy), target_type: 'resource', target_id: id })));

    if (wanted.length) {
        const have = new Set();
        for (const group of chunk([...new Set(wanted.map(w => w.request_id))], 100)) {
            const { data, error } = await db
                .from('request_target')
                .select('request_id, target_id')
                .eq('target_type', 'resource')
                .in('request_id', group);
            if (error) throw error;
            (data || []).forEach(t => have.add(`${t.request_id}|${t.target_id}`));
        }
        const missing = wanted.filter(w => !have.has(`${w.request_id}|${w.target_id}`));
        for (const group of chunk(missing, 100)) {
            const { error } = await db.from('request_target').insert(group);
            if (error && error.code !== '23505') throw error;
        }
    }

    lastSignature[client.id] = signature;
    if (toInsert.length || toUpdate.length || toDelete.length) {
        console.log(`🔁 Requests synced for ${client.id}: +${toInsert.length} ~${toUpdate.length} -${toDelete.length}`);
    }
}

// Public entry point. Safe to call without awaiting.
export function mirrorClientRequests(db, client, opts = {}) {
    if (disabled || !db || !client || !client.id) return Promise.resolve();
    if (opts.staff === false) return Promise.resolve();   // partners and clients do not write these tables
    if (!Array.isArray(client.projectData?.scopingSheets)) return Promise.resolve();

    const previous = queue[client.id] || Promise.resolve();
    const run = previous
        .then(() => doMirror(db, client, opts))
        .catch(err => handleError('mirror', err));
    queue[client.id] = run;
    return run;
}
