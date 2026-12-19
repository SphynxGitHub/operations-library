//======================= CORE / DATA LAYER =======================//

import { MERGE_FIELDS, baselineOf, mergeList } from './master-merge.js';
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js/+esm';
import { mirrorClientRequests } from './requests.js';
import { isMaintenanceSheet } from './maintenance.js';
import { realFetch, previewFetchGuard, isPreviewActive, notifyPreviewBlocked } from './preview.js';
import { stampChangedResources } from './change-stamps.js';
import { sweepArchivedFromFlowMap } from './archive-map-sync.js';
import { BLOB_FIELDS, splitBlobs } from './resource-blobs.js';
import { merge3 } from './merge3.js';
import { stampNewTasks } from './task-creator.js';
import { recordTaskChanges } from './task-history.js';

const SESSION_START = new Date().toISOString();

// ---- small value helpers used throughout the data layer ----
export const val = (v) => (v === undefined || v === null) ? "" : v;
export const num = (v) => (v === undefined || v === null || v === 0) ? "" : v;
// Gmail hands back message snippets already HTML-escaped ("shouldn&#39;t"). Run those through this before esc(), or the
// raw entities show up on screen. Only the common entities are handled, and only text, never markup.
export const decodeEntities = (s) => String(s ?? "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const uid = () => "id_" + Math.random().toString(36).slice(2, 10);

// ---- Supabase client ----
const SUPABASE_URL = 'https://kexnnpwjerrnsmifauuo.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImtleG5ucHdqZXJybnNtaWZhdXVvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODc1MDcxNTEsImV4cCI6MjEwMzA4MzE1MX0.BAgC5wN4SKqfqKn0Gt7a53sGvigh_YlaMcQLdaovc08';
// Every request goes through the preview guard. Outside a preview tab it does nothing and passes straight
// through; inside one (an admin viewing as a client/partner) it refuses writes. See core/preview.js.
export const db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { fetch: (input, init) => previewFetchGuard(realFetch, input, init) }
});

// ---- state ----
export const state = {
    activeClientId: null,
    isCloudSynced: false,
    viewMode: localStorage.getItem('ol_preferred_view_mode') || 'global',
    ui: {
        showCompleted: false,
        zenMode: localStorage.getItem('ol_preferred_view_mode') === 'global'
    },
    master: {
        apps: [], functions: [], resources: [], taskBlueprints: [], howToLibrary: [],
        automationRules: [],
        sops: [], // Standard Operating Procedures — named groups of taskBlueprints applied together
        testTemplates: [], // The steps a tester works through for each kind of request (see features/testing.js)
        askTemplates: [], // Client-ask templates used at request activation (see core/activation.js) — default empty until an org saves its own (DEFAULT_ASK_TEMPLATES is the fallback)
        askTemplateOverrides: [], // Log of activation-time deviations from the ask-template SOP defaults, for periodic fold-back review (core/activation.js's recordAskTemplateOverrides)
        assigneeByType: {}, // Flat { [requestType]: assigneeName } lookup, checked before role-based assignment (core/activation.js's suggestAssignee)
        reviewDefaults: { days: 30, followUpEveryDays: 10 }, // Client review length and check-in spacing (see features/review.js)
        datapoints: [
            { id: 'dp-house', name: 'Household Name', key: '{householdName}', category: 'Identity', linkToResource: 'Naming Conventions' },
            { id: 'dp-folder', name: 'Folder Name', key: '{folderName}', category: 'Architecture', linkToResource: 'Naming Conventions' },
            { id: 'dp-hierarchy', name: 'Folder Location', key: '{folderPath}', category: 'Architecture', linkToResource: 'Folder Hierarchy' },
            { id: 'dp-fname', name: 'First Name', key: '{firstName}', category: 'Identity' },
            { id: 'dp-lname', name: 'Last Name', key: '{lastName}', category: 'Identity' },
            { id: 'dp-email', name: 'Email Address', key: '{email}', category: 'Contact' },
            { id: 'dp-phone', name: 'Phone Number', key: '{phone}', category: 'Contact' },
            { id: 'dp-ptype', name: 'Phone Type', key: '{phoneType}', category: 'Contact' },
            { id: 'dp-haddr', name: 'Home Address', key: '{homeAddress}', category: 'Location' },
            { id: 'dp-maddr', name: 'Mailing Address', key: '{mailingAddress}', category: 'Location' },
            {
                id: 'bundle-onboarding',
                name: 'Standard Client Info',
                isBundle: true,
                childIds: ['dp-house', 'dp-fname', 'dp-lname', 'dp-email', 'dp-phone'],
                category: 'Identity'
            }
        ],
        rates: { baseHourlyRate: 300, teamMultiplier: 1.1, variables: {} },
        resourceTypes: [
            { type: "Zap", typeKey: "zap", archetype: "Multi-Step" },
            { type: "Form", typeKey: "form", archetype: "Base" },
            { type: "Workflow", typeKey: "workflow", archetype: "Multi-Level" }
        ],
        analyses: []
    },
    clients: {}
};

// ---- visible save-failure notice ----
// persist() previously only logged failures to console — invisible unless
// you happened to have DevTools open. This surfaces the same failures as
// an on-screen toast so a broken save is never silent again.
export function showSyncErrorToast(message) {
    if (typeof document === 'undefined') return;
    let el = document.getElementById('ol-sync-error-toast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'ol-sync-error-toast';
        el.style.cssText = `
            position:fixed; bottom:20px; right:20px; z-index:99999;
            background:#7f1d1d; color:#fecaca; border:1px solid #ef4444;
            padding:12px 16px; border-radius:8px; max-width:360px;
            font-size:12px; line-height:1.5; box-shadow:0 10px 25px -5px rgba(0,0,0,0.5);
            display:flex; align-items:flex-start; gap:10px;
        `;
        document.body.appendChild(el);
    }
    el.innerHTML = `
        <div style="flex:1;">
            <strong style="display:block; margin-bottom:2px;">Save failed</strong>
            <span>${message}</span>
        </div>
        <button onclick="document.getElementById('ol-sync-error-toast')?.remove()"
                style="background:none;border:none;color:#fecaca;cursor:pointer;font-size:14px;line-height:1;">✕</button>
    `;
    clearTimeout(window._olSyncErrorToastTimer);
    window._olSyncErrorToastTimer = setTimeout(() => { el.remove(); }, 12000);
}

// Projects saved before some lists existed (or created another way) can be missing them, and much of the app
// calls .find/.push on them directly. Every load path runs the project through this so they are always there —
// the same lists a brand-new project is created with (see below where new clients are made). Only ever ADDS a
// missing list; an existing one (even empty) is left exactly as it is.
export function ensureProjectLists(pd) {
    if (!pd || typeof pd !== 'object') return pd;
    ['localResources', 'localApps', 'localAnalyses', 'localFunctions', 'localHowTo'].forEach((k) => { if (!Array.isArray(pd[k])) pd[k] = []; });
    return pd;
}

// Same JSON text regardless of key order. Postgres jsonb hands rows back with keys re-ordered, so a plain
// JSON.stringify can never match a row we just wrote against the copy in memory.
export function canonicalJson(v) {
    const norm = (x) => {
        if (Array.isArray(x)) return x.map(norm);
        if (x && typeof x === 'object') { const o = {}; Object.keys(x).sort().forEach((k) => { o[k] = norm(x[k]); }); return o; }
        return x;
    };
    return JSON.stringify(norm(v));
}

// The last few project_data payloads this tab wrote, per client. Realtime/poll rows that match one of them are
// echoes of our own earlier saves (possibly stale by now) and must never overwrite newer in-memory edits.
const RECENT_SAVED_KEEP = 6;
export function rememberSavedProject(clientId, projectData) {
    try {
        if (!state.recentSavedProjects) state.recentSavedProjects = {};
        const list = state.recentSavedProjects[clientId] || (state.recentSavedProjects[clientId] = []);
        list.push(canonicalJson(projectData));
        while (list.length > RECENT_SAVED_KEEP) list.shift();
    } catch (e) { /* never block a save */ }
}
export function isEchoOfOwnSave(clientId, projectData) {
    try {
        const list = state.recentSavedProjects?.[clientId];
        return !!(list && list.length && list.includes(canonicalJson(projectData)));
    } catch (e) { return false; }
}

// ---- shared master row: merge instead of overwrite (see core/master-merge.js) ----
// What the database held for each list the last time this tab read or wrote it.
export function noteMasterBaseline(row) {
    if (!row) return;
    state._masterBase = state._masterBase || {};
    Object.keys(MERGE_FIELDS).forEach((col) => { if (Array.isArray(row[col])) state._masterBase[col] = baselineOf(row[col]); });
}
// Fold the lists in a freshly read database row into this tab's copy, keeping anything this tab changed.
export function mergeMasterLists(row) {
    let changed = false;
    Object.entries(MERGE_FIELDS).forEach(([col, key]) => {
        if (!Array.isArray(row[col])) return;
        const merged = mergeList((state._masterBase || {})[col], state.master[key], row[col]);
        if (JSON.stringify(merged) !== JSON.stringify(state.master[key])) { state.master[key] = merged; changed = true; }
    });
    noteMasterBaseline(row);
    return changed;
}
// Writes the master row without erasing other people's edits: read the current row, merge, then update only if the row has
// not changed in between (retrying a few times), so two saves at the same moment cannot overwrite each other.
// Throws when it cannot save, so a failure is never reported as success.
async function saveMasterMerged(payload, masterCopy) {
    for (let attempt = 1; attempt <= 5; attempt++) {
        const { data: live, error: readErr } = await db.from('workspace_masters').select('*').eq('id', 'main_state').maybeSingle();
        if (readErr) throw readErr;
        if (!live) {
            const { error } = await db.from('workspace_masters').upsert(payload, { onConflict: 'id' });
            if (error) throw error;
            noteMasterBaseline(payload);
            return;
        }
        const merged = {};
        Object.entries(MERGE_FIELDS).forEach(([col, key]) => {
            merged[col] = mergeList((state._masterBase || {})[col], masterCopy[key] || [], Array.isArray(live[col]) ? live[col] : []);
            payload[col] = merged[col];
        });
        let q = db.from('workspace_masters').update(payload).eq('id', 'main_state');
        q = live.exported_at ? q.eq('exported_at', live.exported_at) : q.is('exported_at', null);
        const { data: done, error } = await q.select('id');
        if (error) throw error;
        if (done && done.length) {
            noteMasterBaseline(payload);
            // Show what other people changed, unless this tab changed the lists again while the save was running.
            Object.entries(MERGE_FIELDS).forEach(([col, key]) => {
                if (JSON.stringify(state.master[key]) === JSON.stringify(masterCopy[key])) state.master[key] = merged[col];
            });
            return;
        }
        await new Promise((r) => setTimeout(r, 150 * attempt));
    }
    throw new Error('The shared library was being changed by someone else and your edit could not be merged. Try again in a moment.');
}

// ---- persist: debounced write of master + active client to Supabase ----
// Wrapper: notices contact emails that are new on a project (core/contact-email-backfill.js) so their already-imported
// emails get linked once the save below has gone through. Never blocks or fails a save.
export function persist() {
    let newContacts = null;
    try { if (!isPreviewActive()) newContacts = window.OL?.takeNewContactEmails?.() || null; } catch (e) { /* never block a save */ }
    const saved = persistNow();
    if (newContacts) saved.then(() => window.OL?.backfillForNewContacts?.(newContacts)).catch(() => {});
    return saved;
}

// Retry a failed save with a growing delay (3s, 6s, 12s ... capped at 30s). persistNow() picks up every
// project still in dirtyClientIds, so the retry sends exactly what failed.
function scheduleSaveRetry() {
    if (window.saveTimeout || window._persistRetryTimer) return;
    const attempt = (window._persistRetryAttempt = (window._persistRetryAttempt || 0) + 1);
    const delay = Math.min(30000, 3000 * Math.pow(2, attempt - 1));
    window._persistRetryTimer = setTimeout(() => {
        window._persistRetryTimer = null;
        persistNow();
    }, delay);
}

// Warn before closing or refreshing the tab while edits have not reached the database yet.
if (typeof window !== 'undefined' && !window._olUnsavedGuard) {
    window._olUnsavedGuard = true;
    window.addEventListener('beforeunload', (e) => {
        const unsaved = window.saveTimeout || window._persistRetryTimer || state.persistInFlight ||
            (state.dirtyClientIds && state.dirtyClientIds.size > 0);
        if (unsaved) { e.preventDefault(); e.returnValue = ''; return ''; }
    });
}

function persistNow() {
    // NOTE: window.IS_GUEST is set to true for any non-admin session —
    // including a real logged-in partner/client and the legacy
    // ?access=token flow (see core/auth.js). Those users legitimately
    // need to save their own project's data (e.g. team member card
    // edits), so IS_GUEST can no longer be used as a blanket "read-only"
    // gate here. Per-tab write access is enforced separately via
    // checkPermission(); this function just performs the save.
    // Stamp resources/steps whose content changed (updatedAt / updatedBy) before the save is queued. See core/change-stamps.js.
    stampChangedResources();
    // Archived project resources come off the flow map (core/archive-map-sync.js).
    sweepArchivedFromFlowMap();
    if (window.saveTimeout) clearTimeout(window.saveTimeout);
    window.lastSyncHash = null;
    // Redraw the current page so the change shows everywhere right away
    // (see core/live-refresh.js — waits if you're typing in a field).
    try { window.OL?.scheduleViewRefresh?.(); } catch (e) { /* never block a save */ }
    // Previewing as a client/partner is read-only: the screen still updates, nothing is written.
    if (isPreviewActive()) {
        notifyPreviewBlocked();
        return Promise.resolve();
    }
    // Always return a real Promise — several callers chain `.then()`
    // off this (e.g. features/apps.js handleAppTierSelection), which
    // previously crashed with "Cannot read properties of undefined
    // (reading 'then')" because this function never returned anything.
    //
    // 🐛 FIX: persist() debounces by clearing any pending save timer and
    // starting a new one. That's fine for the save itself, but every call
    // used to hand back its OWN promise tied to ITS OWN timer — and
    // clearTimeout()'ing an earlier timer meant that timer's resolve()
    // never ran, so any caller who did `OL.persist().then(cb)` on an
    // earlier call in the same debounce window had its `cb` silently
    // dropped forever. In practice that showed up as things like a
    // resource modal auto-save's "refresh whatever's showing after the
    // save completes" callback firing 1.5s late — often well after the
    // user had already closed the modal and moved on — instead of not
    // firing at all when a second save call landed before the first
    // fired (or, elsewhere, of legitimate follow-up work never running).
    // Now every call's resolver is queued and ALL of them get resolved
    // together when the (single, still-debounced) save actually runs.
    if (!window._pendingPersistResolvers) window._pendingPersistResolvers = [];
    return new Promise((resolve) => {
        window._pendingPersistResolvers.push(resolve);
        window.saveTimeout = setTimeout(async () => {
            window.saveTimeout = null;
            // The save below awaits several network calls before it snapshots the project. Until it finishes, live
            // refresh must not swap an older database copy over what is in memory (that undid deleted steps).
            state.persistInFlight = true;
            let claimedIds = new Set();
            try {
            console.log("☁️ Background Sync Starting...");

            const masterCopy = JSON.parse(JSON.stringify(state.master));

            const masterPayload = {
                id: 'main_state',
                exported_at: new Date().toISOString(),
                rates: masterCopy.rates || {},
                apps: masterCopy.apps || [],
                functions: masterCopy.functions || [],
                resource_types: masterCopy.resourceTypes || [],
                datapoints: masterCopy.datapoints || [],
                task_blueprints: masterCopy.taskBlueprints || [],
                how_to_library: masterCopy.howToLibrary || [],
                analyses: masterCopy.analyses || [],
                sphynx_team: masterCopy.sphynxTeam || [],
                automation_rules: masterCopy.automationRules || [],
                sops: masterCopy.sops || [],
                synced_calendar_ids: masterCopy.syncedCalendarIds || [],
                roles: masterCopy.roles || [],
                team_prompt_suppressions: masterCopy.teamPromptSuppressions || []
            };
            if (state.masterHasTestTemplates) masterPayload.test_templates = masterCopy.testTemplates || [];
            // ask_templates/ask_template_overrides come from ask_templates.sql. Same
            // gating as test_templates — do not save until the column exists.
            if (state.masterHasAskTemplates) masterPayload.ask_templates = masterCopy.askTemplates || [];
            if (state.masterHasAskTemplateOverrides) masterPayload.ask_template_overrides = masterCopy.askTemplateOverrides || [];
            // assignee_by_type comes from assignee_by_type.sql.
            if (state.masterHasAssigneeByType) masterPayload.assignee_by_type = masterCopy.assigneeByType || {};
            // billable_rules comes from migrations/billable_rules.sql; only saved once the column exists.
            if (state.masterHasBillableRules) masterPayload.billable_rules = masterCopy.billableRules || [];
            if (state.masterHasEmailTemplates) masterPayload.email_templates = masterCopy.emailTemplates || [];
            if (state.masterHasReviewDefaults) masterPayload.review_defaults = masterCopy.reviewDefaults || { days: 30, followUpEveryDays: 10 };
            // ol_settings comes from migrations/2026_10_ol_settings.sql (email wording, follow-up and scheduling settings) — only saved once the column exists.
            if (state.masterHasOlSettings) masterPayload.ol_settings = masterCopy.olSettings || {};
            // Vault resources go with the master row only when they changed since they were loaded or last saved, so a tab that
            // never touched them cannot overwrite another tab's additions with its older copy.
            let masterResourcesJson = null;
            if (state.masterHasResources) {
                const json = JSON.stringify(masterCopy.resources || []);
                if (json !== state._masterResourcesSaved) { masterPayload.resources = masterCopy.resources || []; masterResourcesJson = json; }
            }

            // Only staff write the master row. A partner's or client's copy of it is a limited,
            // read-only view (see sync), and saving it back would overwrite the team roster,
            // automation rules and SOPs with blanks.
            // A team member who claims their setup link writes their login onto the roster in the database.
            // This browser's copy of the roster doesn't have it until the next live refresh, so saving it as-is
            // would erase that login (and the next person's signup would appear to knock out the last one).
            // Keep any login claimed in the database since this copy was loaded.
            if (!window.IS_GUEST) {
                try {
                    const { data: live } = await db.from('workspace_masters').select('sphynx_team').eq('id', 'main_state').maybeSingle();
                    const merged = keepClaimedTeamLogins(masterPayload.sphynx_team, live?.sphynx_team);
                    if (merged.changed) {
                        masterPayload.sphynx_team = merged.team;
                        state.master.sphynxTeam = JSON.parse(JSON.stringify(merged.team));
                    }
                } catch (rosterErr) {
                    console.warn('Could not check the team roster before saving:', rosterErr);
                }
            }

            let masterErr = null;
            if (!window.IS_GUEST) {
                try { await saveMasterMerged(masterPayload, masterCopy); } catch (e) { masterErr = e; }
            }

            if (!masterErr && masterResourcesJson !== null) state._masterResourcesSaved = masterResourcesJson;
            if (masterErr) {
                console.error("❌ Master Persist Error:", masterErr.message);
                showSyncErrorToast(`Some changes couldn't be saved (${masterErr.message}). Your latest edits may not have synced.`);
            }

            let rulesChangedSomething = false;
            const idsToSave = new Set(state.dirtyClientIds || []);
            if (state.activeClientId) idsToSave.add(state.activeClientId);
            claimedIds = new Set(idsToSave);
            state.dirtyClientIds = new Set(); // claimed for this cycle; re-added below on failure

            for (const activeId of idsToSave) {
                const client = state.clients[activeId];
                if (!client) continue;

                // Requests that just became active get their automation rules run once,
                // before this save captures the client, so any tasks they create are saved too.
                try {
                    if (window.OL && typeof window.OL.fireRequestActivations === 'function') {
                        window.OL.fireRequestActivations(client, masterCopy.resources || []);
                    }
                } catch (activationErr) {
                    console.warn('Request activation rules failed:', activationErr);
                }

                // Resource statuses follow the rounds and tasks (Pending -> In Process -> Built -> In Review), so
                // they are brought up to date before this save captures the client.
                try {
                    if (window.OL && typeof window.OL.syncResourceStatuses === 'function') window.OL.syncResourceStatuses(client);
                } catch (statusErr) {
                    console.warn('Resource status sync failed:', statusErr);
                }

                // Staff save each task's resolved billable status with it, so client logins count the
                // same maintenance hours without needing the billing rules.
                try {
                    if (!window.IS_GUEST && window.OL && typeof window.OL.stampBillableFor === 'function') {
                        window.OL.stampBillableFor(client);
                    }
                } catch (stampErr) {
                    console.warn('Billable stamp failed:', stampErr);
                }

                // A repeating task that was just closed gets its next occurrence
                // before this save captures the client.
                try {
                    if (!window.IS_GUEST && window.OL && typeof window.OL.spawnRecurringTasksFor === 'function') {
                        window.OL.spawnRecurringTasksFor(client);
                    }
                } catch (recurErr) {
                    console.warn('Recurring task spawn failed:', recurErr);
                }

                // Blocked tasks, the consolidated client follow-up, stale-work status notes, quarterly and
                // Ongoing Maintenance touch-points (core/client-work-rules.js).
                try {
                    if (!window.IS_GUEST && window.OL && typeof window.OL.runClientWorkRulesFor === 'function') {
                        const ruleResult = window.OL.runClientWorkRulesFor(client);
                        // These rules run after the screen was redrawn for the edit; if they changed something (a removed
                        // due date, a new follow-up task), redraw again so the screen matches what is being saved.
                        const anyChange = (v) => Array.isArray(v) ? v.length > 0 : (v && typeof v === 'object' ? Object.values(v).some(anyChange) : false);
                        if (anyChange(ruleResult)) rulesChangedSomething = true;
                    }
                } catch (rulesErr) {
                    console.warn('Client work rules failed:', rulesErr);
                }

                // A request whose steps are now done gets its testing checklist (and a fix task for any failed
                // step) before this save captures the client, so they are saved with it.
                try {
                    if (!window.IS_GUEST && window.OL && typeof window.OL.updateTestRunsFor === 'function') {
                        window.OL.updateTestRunsFor(client);
                    }
                    // once every request in the round has passed, the review is set up and the client notification is due
                    if (!window.IS_GUEST && window.OL && typeof window.OL.updateRoundStatesFor === 'function') {
                        window.OL.updateRoundStatesFor(client);
                    }
                } catch (testingErr) {
                    console.warn('Testing checklist update failed:', testingErr);
                }

                // Make sure this project's heavy resource fields (edit history, email bodies, form details) are loaded before saving, so
                // an unloaded copy can never be written over what is stored. (Normally already done when the project was opened.)
                try { await hydrateClientBlobs(activeId); } catch (e) { /* falls back to saving everything on the project row */ }

                // Record who made any new task, by comparing with the copy last read from or saved to the database.
                try {
                    const base = rowBases.get(activeId);
                    if (base) {
                        const savedIds = new Set((JSON.parse(base).project_data?.clientTasks || []).map((t) => String(t?.id)));
                        stampNewTasks(client.projectData?.clientTasks, savedIds, getCurrentUserName(), new Date().toISOString(), SESSION_START);
                        // Record who changed a task's status, due date, assignee or title (see core/task-history.js).
                        const changeStamp = new Date().toISOString();
                        recordTaskChanges(client.projectData?.clientTasks, JSON.parse(base).project_data?.clientTasks, getCurrentUserName(), changeStamp);
                        // A task that just closed gets an automatic history entry on its resource (when the AI history feature is on).
                        try { window.OL?.queueClosedTaskHistory?.(activeId, client.projectData?.clientTasks, changeStamp); } catch (histErr) { console.error('Could not queue the automatic history entry:', histErr); }
                    }
                } catch (creatorErr) {
                    console.error('Could not record who created a new task:', creatorErr);
                    showSyncErrorToast('A new task was saved without recording who created it.');
                }

                const clientCopy = JSON.parse(JSON.stringify(client));
                if (clientCopy.projectData) {
                    delete clientCopy.projectData.resources;
                }

                if (!clientCopy.projectData || !clientCopy.projectData.localResources) {
                    console.error(`🛑 PERSIST SKIPPED for ${activeId}: Incomplete client object`);
                    showSyncErrorToast(`A project's data looked incomplete, so its save was skipped to avoid overwriting anything. Refresh and try again.`);
                    continue;
                }

                // Heavy resource fields go to their own table (resource_blobs); the project row keeps the slim copy. Only for a project
                // whose heavy fields were loaded in this tab, and only the resources whose heavy fields changed are written. They are
                // written FIRST: if that fails, the project row is saved with everything still inside it, so nothing can be lost.
                let projectDataToSave = clientCopy.projectData;
                if (client._blobsHydrated === true) {
                    const { slim, rows } = splitBlobs(clientCopy.projectData);
                    const hashes = client._blobHashes || (client._blobHashes = {});
                    const changed = rows
                        .map((r) => ({ id: r.id, blobs: r.blobs, hash: canonicalJson(r.blobs) }))
                        .filter((r) => hashes[r.id] !== r.hash);
                    // a resource that had heavy fields before and has none now: store an empty set so they do not come back
                    const nowIds = new Set(rows.map((r) => r.id));
                    Object.keys(hashes).forEach((rid) => {
                        if (!nowIds.has(rid) && hashes[rid] !== '{}') changed.push({ id: rid, blobs: {}, hash: '{}' });
                    });
                    let blobsOk = true;
                    for (let i = 0; i < changed.length && blobsOk; i += 20) {
                        const chunk = changed.slice(i, i + 20);
                        const { error: blobErr } = await db.from('resource_blobs')
                            .upsert(chunk.map((r) => ({ client_id: activeId, resource_id: r.id, blobs: r.blobs })), { onConflict: 'client_id,resource_id' });
                        if (blobErr) { blobsOk = false; console.warn(`Could not save resource details for ${activeId}; saving them on the project row instead:`, blobErr.message); }
                        else chunk.forEach((r) => { hashes[r.id] = r.hash; });
                    }
                    if (blobsOk) projectDataToSave = slim;
                }

                rememberSavedProject(activeId, projectDataToSave || {});
                const clientPayload = {
                    id: activeId,
                    public_token: clientCopy.publicToken || null,
                    meta: clientCopy.meta || {},
                    modules: clientCopy.modules || {},
                    permissions: clientCopy.permissions || {},
                    project_data: projectDataToSave || {},
                    shared_master_ids: clientCopy.sharedMasterIds || []
                };
                // The partner Business Manager tab settings. Staff only, and only once the column exists
                // (migrations/2026_09d_business_modules.sql), so a save can never fail on an unknown column.
                if (!window.IS_GUEST && state.clientsHaveBusinessModules) {
                    clientPayload.business_modules = clientCopy.businessModules || {};
                }

                // Ask for just the new updated_at back (a few bytes). It is recorded below so this tab can tell that the live-update
                // message about this save is its own, and does not download the whole project again to "catch up" with itself.
                const { error: clientErr, merged: mergedRow } = await saveClientRowSafely(activeId, clientPayload);

                if (!clientErr && mergedRow) {
                    // Someone else saved this project since this tab read it, and their changes were merged in. Bring this tab up to date
                    // too: the merge is applied on top of any edits made while the save ran, so nothing typed in the meantime is lost.
                    try {
                        const live = state.clients[activeId];
                        if (live) {
                            live.projectData = ensureProjectLists(merge3(clientPayload.project_data, live.projectData, mergedRow.project_data));
                            live.meta = merge3(clientPayload.meta, live.meta, mergedRow.meta) || live.meta;
                            live.modules = merge3(clientPayload.modules, live.modules, mergedRow.modules) || live.modules;
                            live.permissions = merge3(clientPayload.permissions, live.permissions, mergedRow.permissions) || live.permissions;
                            live.sharedMasterIds = merge3(clientPayload.shared_master_ids, live.sharedMasterIds, mergedRow.shared_master_ids) || live.sharedMasterIds;
                        }
                        rememberSavedProject(activeId, mergedRow.project_data || {});
                        if (typeof window.OL?.showToast === 'function') window.OL.showToast("Saved, and merged in changes someone else made to this project while you were working.");
                        window.OL?.scheduleViewRefresh?.(300);
                    } catch (mergeApplyErr) {
                        console.error(`Merged ${activeId} saved, but this tab could not be updated with it:`, mergeApplyErr);
                        showSyncErrorToast(`Your changes were saved and merged with someone else's, but this page could not refresh itself. Reload to see the latest.`);
                    }
                }

                if (clientErr) {
                    console.error(`❌ Client Persist Error [${activeId}]:`, clientErr.message);
                    showSyncErrorToast(`Couldn't save changes for a client project (${clientErr.message}). Will retry automatically.`);
                    // Keep it marked dirty so the next debounced cycle retries it.
                    if (!state.dirtyClientIds) state.dirtyClientIds = new Set();
                    state.dirtyClientIds.add(activeId);
                } else {
                    // Copy scoping line items into the requests tables. Fire and
                    // forget: it never throws and never blocks or fails a save.
                    mirrorClientRequests(db, clientCopy, {
                        masterResources: masterCopy.resources || [],
                        roles: masterCopy.roles || [],
                        closedNames: (state.master?.taskStatuses || []).filter(st => st.isClosed).map(st => st.name),   // empty falls back to Done
                        staff: state.adminMode === true || state.teamMemberMode === true,
                    });
                }
            }

            window.lastLocalSave = Date.now();
            // The error toast promises "Will retry automatically", but nothing used to schedule that retry: failed
            // projects stayed marked dirty and waited for the NEXT edit. Retry on our own with a growing delay.
            if ((state.dirtyClientIds && state.dirtyClientIds.size > 0) || masterErr) {
                scheduleSaveRetry();
            } else {
                window._persistRetryAttempt = 0;
                clearTimeout(window._persistRetryTimer);
                window._persistRetryTimer = null;
            }
            console.log("✅ Background Sync Complete.");
            if (rulesChangedSomething) { try { window.OL?.scheduleViewRefresh?.(100); } catch (e) { /* never block a save */ } }
        } catch (error) {
            console.error("💀 Persistence Error:", error);
            // Put the projects this cycle claimed back so they are not forgotten, and try again.
            if (!state.dirtyClientIds) state.dirtyClientIds = new Set();
            claimedIds.forEach((id) => state.dirtyClientIds.add(id));
            scheduleSaveRetry();
            showSyncErrorToast(`Save failed unexpectedly (${error?.message || error}). Check your connection and try again.`);
            } finally {
                state.persistInFlight = false;
                const resolvers = window._pendingPersistResolvers || [];
                window._pendingPersistResolvers = [];
                resolvers.forEach(r => r());
            }
        }, 1500);
    });
}

// One request for every project, as it always was. If it fails (timeout or network blip) it is tried again rather than
// leaving the app with no projects loaded.
async function fetchAllClientRowsFull() {
    let res = null;
    for (let attempt = 0; attempt < 3; attempt++) {
        res = await db.from('workspace_clients').select('*');
        if (!res.error) break;
        console.warn(`Clients load failed (attempt ${attempt + 1}/3): ${res.error.message}`);
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
    return res;
}

// ---- project cache (staff only) ----
// Loading the app used to download every project in full, every time, for every person (this was most of the REST egress).
// Now each staff browser keeps the last copy of each project it downloaded (IndexedDB, one store per signed-in user) and the
// load first asks only "id + updated_at" for every project (a few KB), then downloads just the projects that changed since.
// Needs workspace_clients.updated_at (migrations/2026_11e). Without it, or if anything here fails, the full download below runs as before.
// Partners and clients never use the cache, and signing out clears it (clearProjectCache, called from core/auth.js signOut).
const CACHE_DB = 'ol-project-cache';
function openCacheDb() {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
        const req = indexedDB.open(CACHE_DB, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore('rows'); };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}
function idbDo(dbh, mode, fn) {
    return new Promise((resolve, reject) => {
        const tx = dbh.transaction('rows', mode);
        const store = tx.objectStore('rows');
        let out;
        try { out = fn(store); } catch (e) { return reject(e); }
        tx.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
    });
}
export async function clearProjectCache() {
    try {
        const dbh = await openCacheDb();
        await idbDo(dbh, 'readwrite', (s) => s.clear());
        dbh.close();
    } catch (e) { /* nothing cached */ }
}

async function fetchAllClientRows() {
    // Guests (partners, clients) and the admin preview of them always read live, never from the cache.
    if (window.IS_GUEST || isPreviewActive()) return fetchAllClientRowsFull();
    let dbh = null;
    try {
        const sess = await db.auth.getSession();
        const uid = sess?.data?.session?.user?.id;
        if (!uid) return fetchAllClientRowsFull();

        // 1. cheap: which projects exist and when did each last change
        const stamps = [];
        for (let from = 0; ; from += 1000) {
            const { data, error } = await db.from('workspace_clients').select('id, updated_at').order('id').range(from, from + 999);
            if (error) return fetchAllClientRowsFull();
            stamps.push(...(data || []));
            if (!data || data.length < 1000) break;
        }
        if (!stamps.length || stamps.some((r) => !r.updated_at)) return fetchAllClientRowsFull();   // column missing: old behaviour

        // 2. what this browser already has (a different signed-in user starts from nothing)
        dbh = await openCacheDb();
        const cached = new Map();
        await idbDo(dbh, 'readonly', (s) => {
            const req = s.openCursor();
            req.onsuccess = () => {
                const cur = req.result;
                if (!cur) return;
                if (cur.value && cur.value.uid === uid) cached.set(cur.key, cur.value);
                cur.continue();
            };
            return {};
        });

        const liveIds = new Set(stamps.map((r) => r.id));
        const need = stamps.filter((r) => !cached.has(r.id) || cached.get(r.id).updated_at !== r.updated_at).map((r) => r.id);

        // 3. download only what changed
        const fresh = new Map();
        for (let i = 0; i < need.length; i += 10) {
            const { data, error } = await db.from('workspace_clients').select('*').in('id', need.slice(i, i + 10));
            if (error) { dbh.close(); return fetchAllClientRowsFull(); }
            (data || []).forEach((row) => fresh.set(row.id, row));
        }

        // 4. keep the cache in step: new/changed rows in, deleted projects out
        await idbDo(dbh, 'readwrite', (s) => {
            fresh.forEach((row, id) => s.put({ uid, updated_at: row.updated_at, row }, id));
            cached.forEach((_v, id) => { if (!liveIds.has(id)) s.delete(id); });
            return {};
        });
        dbh.close();

        const rows = stamps.map((r) => fresh.get(r.id) || cached.get(r.id)?.row).filter(Boolean);
        console.log(`📦 Projects: ${fresh.size} downloaded, ${rows.length - fresh.size} from this browser's copy.`);
        return { data: rows, error: null };
    } catch (e) {
        console.warn('Project cache unavailable, loading everything:', e?.message || e);
        try { dbh?.close(); } catch (_e) { /* already closed */ }
        return fetchAllClientRowsFull();
    }
}

// ---- sync: initial fetch of master registry + client list ----
export async function sync() {
    if (window.isSyncInitialized) return;
    window.isSyncInitialized = true;
    console.log("📡 Initializing Supabase Unified Workspace Sync...");

    try {
        // Staff read the whole master row. Partners and clients only get the shared registry (apps,
        // functions, resource types, datapoints, rates, templates), never the team roster, automation
        // rules or SOPs. Until the database lockdown is applied that function does not exist yet, so
        // fall back to the plain read.
        let masterData = null;
        let masterErr = null;
        if (window.IS_GUEST) {
            const viaRpc = await db.rpc('ol_master_for_clients');
            if (!viaRpc.error && viaRpc.data) {
                masterData = viaRpc.data;
            } else {
                const plain = await db.from('workspace_masters').select('*').maybeSingle();
                masterData = plain.data;
                masterErr = plain.error;
            }
        } else {
            const staffRead = await db.from('workspace_masters').select('*').maybeSingle();
            masterData = staffRead.data;
            masterErr = staffRead.error;
        }

        // Previewing as a client/partner: give them the same limited registry a real login gets, even if the
        // admin's own access made the read above return the whole row.
        if (isPreviewActive() && masterData) {
            masterData = { ...masterData, sphynx_team: [], automation_rules: [], sops: [] };
        }

        if (masterErr) {
            console.error("❌ Master Fetch Error:", masterErr.message);
        } else if (masterData) {
            state.master.rates = masterData.rates || state.master.rates;
            if (Array.isArray(masterData.apps) && masterData.apps.length > 0) state.master.apps = masterData.apps;
            if (Array.isArray(masterData.functions) && masterData.functions.length > 0) state.master.functions = masterData.functions;
            if (Array.isArray(masterData.resource_types) && masterData.resource_types.length > 0) state.master.resourceTypes = masterData.resource_types;
            if (Array.isArray(masterData.datapoints) && masterData.datapoints.length > 0) state.master.datapoints = masterData.datapoints;
            if (Array.isArray(masterData.task_blueprints) && masterData.task_blueprints.length > 0) state.master.taskBlueprints = masterData.task_blueprints;
            if (Array.isArray(masterData.how_to_library) && masterData.how_to_library.length > 0) state.master.howToLibrary = masterData.how_to_library;
            if (Array.isArray(masterData.analyses) && masterData.analyses.length > 0) state.master.analyses = masterData.analyses;
            if (Array.isArray(masterData.sphynx_team) && masterData.sphynx_team.length > 0) state.master.sphynxTeam = masterData.sphynx_team;
            if (Array.isArray(masterData.automation_rules)) state.master.automationRules = masterData.automation_rules;
            if (Array.isArray(masterData.sops)) state.master.sops = masterData.sops;
            if (Array.isArray(masterData.synced_calendar_ids)) state.master.syncedCalendarIds = masterData.synced_calendar_ids;
            if (Array.isArray(masterData.roles)) state.master.roles = masterData.roles;
            if (Array.isArray(masterData.team_prompt_suppressions)) state.master.teamPromptSuppressions = masterData.team_prompt_suppressions;
            noteMasterBaseline(masterData);
            state.masterHasBillableRules = Object.prototype.hasOwnProperty.call(masterData, 'billable_rules');
            if (Array.isArray(masterData.billable_rules)) state.master.billableRules = masterData.billable_rules;
            state.masterHasEmailTemplates = Object.prototype.hasOwnProperty.call(masterData, 'email_templates');
            if (Array.isArray(masterData.email_templates)) state.master.emailTemplates = masterData.email_templates;
            // The test_templates column comes from 013_test_templates.sql. Until it exists, do not try to save it
            // (an unknown column would make every master save fail).
            state.masterHasTestTemplates = Object.prototype.hasOwnProperty.call(masterData, 'test_templates');
            if (Array.isArray(masterData.test_templates)) state.master.testTemplates = masterData.test_templates;
            // ask_templates/ask_template_overrides come from ask_templates.sql. Until they
            // exist, do not try to save them (an unknown column would fail every master save).
            state.masterHasAskTemplates = Object.prototype.hasOwnProperty.call(masterData, 'ask_templates');
            if (Array.isArray(masterData.ask_templates)) state.master.askTemplates = masterData.ask_templates;
            state.masterHasAskTemplateOverrides = Object.prototype.hasOwnProperty.call(masterData, 'ask_template_overrides');
            if (Array.isArray(masterData.ask_template_overrides)) state.master.askTemplateOverrides = masterData.ask_template_overrides;
            // assignee_by_type comes from assignee_by_type.sql — same gating.
            state.masterHasAssigneeByType = Object.prototype.hasOwnProperty.call(masterData, 'assignee_by_type');
            if (masterData.assignee_by_type && typeof masterData.assignee_by_type === 'object' && !Array.isArray(masterData.assignee_by_type)) state.master.assigneeByType = masterData.assignee_by_type;
            state.masterHasOlSettings = Object.prototype.hasOwnProperty.call(masterData, 'ol_settings');
            if (masterData.ol_settings && typeof masterData.ol_settings === 'object' && !Array.isArray(masterData.ol_settings)) state.master.olSettings = masterData.ol_settings;
            // The Master Vault's resources (state.master.resources). They were never part of this row, so a resource made in the vault
            // lived only in memory and was gone on refresh. The column comes from migrations/2026_11h_master_resources.sql; until it
            // exists they are not saved (an unknown column would make every master save fail).
            state.masterHasResources = Object.prototype.hasOwnProperty.call(masterData, 'resources');
            if (Array.isArray(masterData.resources)) {
                state.master.resources = masterData.resources;
                state._masterResourcesSaved = JSON.stringify(masterData.resources);
            }
            state.masterHasReviewDefaults = Object.prototype.hasOwnProperty.call(masterData, 'review_defaults');
            if (masterData.review_defaults && typeof masterData.review_defaults === 'object' && !Array.isArray(masterData.review_defaults)) state.master.reviewDefaults = masterData.review_defaults;
            console.log(`🏛️ Master Registry Loaded: ${state.master.apps.length} Apps, ${state.master.functions.length} Functions.`);

            // A logged-in team member's menu permissions are a snapshot
            // taken at login — refresh them from the roster we just pulled
            // so an admin granting access post-signup takes effect without
            // requiring that person to log out and back in.
            if (typeof OL.reconcileCurrentUserPermissions === 'function' && OL.reconcileCurrentUserPermissions()) {
                if (typeof window.buildLayout === 'function') window.buildLayout();
            }
        }

        // Sphynx staff roster: make sure it's populated even if this is the
        // first load and the Team page hasn't been opened yet this session.
        if (!state.master.sphynxTeam || state.master.sphynxTeam.length === 0) {
            state.master.sphynxTeam = [
                { id: "tm-1", name: "Admin Owner", email: "admin@sphynx.agency", phone: "", role: "Master Admin", signature: "Admin Owner | Sphynx Agency", rate: 300 },
                { id: "tm-2", name: "Lead Developer", email: "dev@sphynx.agency", phone: "", role: "Developer", signature: "Development Team | Sphynx Agency", rate: 150 }
            ];
        }

        const { data: clientsData, error: clientsErr } = await fetchAllClientRows();

        if (clientsErr) {
            console.error("❌ Clients Fetch Error:", clientsErr.message);
        } else if (clientsData && clientsData.length > 0) {
            state.clientsHaveBusinessModules = Object.prototype.hasOwnProperty.call(clientsData[0], 'business_modules');
            clientsData.forEach(c => {
                const clientId = c.id || c.client_id;
                if (!clientId) return;

                state.clients[clientId] = {
                    id: clientId,
                    publicToken: c.public_token || c.publicToken || c.access_token,
                    meta: c.meta || { name: clientId, status: 'Discovery' },
                    modules: c.modules || { checklist: true, apps: true, functions: true, resources: true },
                    permissions: c.permissions || {},
                    projectData: ensureProjectLists(c.project_data || c.projectData || { localResources: [], clientTasks: [] }),
                    sharedMasterIds: c.shared_master_ids || c.sharedMasterIds || [],
                    businessModules: c.business_modules || {},
                    authUserId: c.auth_user_id || null
                };
                noteRowVersion(clientId, c.updated_at, c);
            });
            console.log(`📋 Successfully Loaded ${clientsData.length} clients from Supabase.`);
        }

        // A client login keeps only its own project in memory, so no screen can list anyone else's.
        // (UI only: the database still returns every row until the security pass locks it down.)
        if (window.OL?.isClientLogin?.()) {
            Object.keys(state.clients).forEach((id) => {
                if (String(id) !== String(state.loginClientId)) delete state.clients[id];
            });
        }

        // Previewing as a client/partner: an admin's read returns every project, but a real login only ever
        // gets its own project plus (for a partner) the clients it manages. Match that, so no screen or search
        // in the preview can show anyone else.
        if (isPreviewActive() && state.loginClientId) {
            Object.keys(state.clients).forEach((id) => {
                const mine = String(id) === String(state.loginClientId);
                const managed = state.loginIsPartner &&
                    String(state.clients[id].meta?.partnerOwner) === String(state.loginClientId);
                if (!mine && !managed) delete state.clients[id];
            });
        }

        // Partners and clients never receive the Sphynx team roster (emails, rates). They do get a names-only list
        // so tasks can be told apart (Sphynx / partner / client) and assignee lists show real names.
        // Until migrations/2026_09f_sphynx_team_names.sql is run the call fails quietly and the app falls back.
        if (window.IS_GUEST) {
            try {
                const { data: teamNames, error: teamNamesErr } = await db.rpc('ol_sphynx_team_names');
                if (!teamNamesErr && Array.isArray(teamNames)) state.master.sphynxTeamNames = teamNames;
            } catch (e) { /* function not installed yet */ }
        }

        // Google connection status was previously only ever set in-memory
        // right after the OAuth redirect, so it reset to "disconnected" on
        // every page load/reload even though the tokens were still valid
        // server-side. Check for a real stored token instead, so the UI
        // reflects the actual connection state.
        const { data: googleTokenRow, error: googleTokenErr } = window.IS_GUEST
            ? { data: null, error: null }     // partners and clients do not see the company Google connection
            : await db
                .from('google_auth_tokens')
                .select('email')
                .limit(1)
                .maybeSingle();

        if (googleTokenErr) {
            console.error("❌ Google Token Check Error (RLS on google_auth_tokens likely blocking anon reads — connection status will keep resetting on reload until this is fixed):", googleTokenErr.message);
        } else if (googleTokenRow) {
            console.log("✅ Google Token Found — restoring Connected status:", googleTokenRow.email);
            state.master.googleConnected = true;
            if (!state.master.communications) state.master.communications = {};
            if (!state.master.communications.gmail) state.master.communications.gmail = {};
            state.master.communications.gmail.connected = true;
            state.master.communications.gmail.email = googleTokenRow.email || '';
        } else if (!window.IS_GUEST) {
            console.warn("⚠️ No row found in google_auth_tokens — Google will show as disconnected until you reconnect.");
        }
    } catch (error) {
        console.error("❌ Sync Error:", error);
    } finally {
        state.isCloudSynced = true;
        if (typeof window.handleRoute === 'function') {
            window.handleRoute();
        }
    }
}

// ---- loadFullClient: lazy-load one client's full project data ----
// The last-changed time each project had when this tab last read it (workspace_clients.updated_at, from the 2026_11e migration).
// The background check compares against it so it only downloads projects that changed. Empty until the column exists.
// Also remembers the copy of the project that went with that version (the "base"): when a save finds that someone else saved the
// project since, the base is what lets the two copies be merged instead of one overwriting the other (core/merge3.js).
// Only ever moves forward, so a late echo of an old save cannot send the version (and base) back in time.
const rowBases = new Map();
const BASE_FIELDS = ['project_data', 'meta', 'modules', 'permissions', 'shared_master_ids'];
export function getRowBase(id) { return rowBases.get(id) || null; }
function versionIsNewer(next, prev) {
    if (!prev) return true;
    if (next === prev) return false;
    if (next.length === prev.length) return next > prev;
    return Date.parse(next) > Date.parse(prev);
}
export function noteRowVersion(id, updatedAt, row) {
    if (!id || !updatedAt) return;
    const g = (typeof window !== 'undefined' ? window : globalThis);
    g.OL = g.OL || {};
    g.OL._rowVersions = g.OL._rowVersions || {};
    if (!versionIsNewer(updatedAt, g.OL._rowVersions[id])) return;
    g.OL._rowVersions[id] = updatedAt;
    if (row && row.project_data) {
        const snap = {};
        BASE_FIELDS.forEach((f) => { snap[f] = row[f] === undefined ? null : row[f]; });
        rowBases.set(id, JSON.stringify(snap));
    } else {
        rowBases.delete(id);   // a version without its data: a save then falls back to the old whole-row write rather than merging against a wrong base
    }
}

// Writes a project row without overwriting someone else's save. If the row is still at the version this tab last read, the write goes
// through. If someone else saved since, their copy is fetched, merged with this one using the base, and the write is retried against
// the new version (up to 3 times). Returns { error, merged }: merged is the combined row when a merge was needed, else null.
async function saveClientRowSafely(id, payload) {
    const known = (typeof window !== 'undefined' && window.OL?._rowVersions?.[id]) || null;
    const baseJson = getRowBase(id);
    if (!known || !baseJson) {
        // No version or base to compare against (the updated_at migration is missing, or this is a new project): the old whole-row write.
        const { data, error } = await db.from('workspace_clients').upsert(payload, { onConflict: 'id' }).select('updated_at');
        if (!error) noteRowVersion(id, data?.[0]?.updated_at, payload);
        return { error, merged: null };
    }
    let base = JSON.parse(baseJson);
    let current = payload;
    let knownNow = known;
    let mergedAny = false;
    for (let attempt = 0; attempt < 4; attempt++) {
        const { data, error } = await db.from('workspace_clients').update(current).eq('id', id).eq('updated_at', knownNow).select('updated_at');
        if (error) return { error, merged: null };
        if (data && data.length) {
            noteRowVersion(id, data[0].updated_at, current);
            return { error: null, merged: mergedAny ? current : null };
        }
        // Nothing matched: the row changed since this tab read it (or was removed). Get the current copy and merge.
        const { data: theirs, error: fetchErr } = await db.from('workspace_clients')
            .select('updated_at, meta, modules, permissions, project_data, shared_master_ids').eq('id', id).maybeSingle();
        if (fetchErr) return { error: fetchErr, merged: null };
        if (!theirs) {
            const { data: ins, error: insErr } = await db.from('workspace_clients').upsert(current, { onConflict: 'id' }).select('updated_at');
            if (!insErr) noteRowVersion(id, ins?.[0]?.updated_at, current);
            return { error: insErr, merged: null };
        }
        let unmergeable = false;
        const onUnmergeable = () => { unmergeable = true; };
        const next = { ...current };
        BASE_FIELDS.forEach((f) => { next[f] = merge3(base[f] ?? undefined, current[f], theirs[f] ?? undefined, onUnmergeable); });
        if (unmergeable) console.warn(`Merging ${id}: a list without item ids could not be combined; this tab's copy of it was kept.`);
        current = next;
        base = {}; BASE_FIELDS.forEach((f) => { base[f] = theirs[f] === undefined ? null : theirs[f]; });
        knownNow = theirs.updated_at;
        mergedAny = true;
    }
    return { error: new Error('Someone else kept saving this project while this save was being merged. It will retry.'), merged: null };
}

// ---- heavy resource fields (resource_blobs) ----
// Edit history, email bodies and form details are stored in their own table, one row per resource (migrations/2026_11f), so the
// project row stays small. They are loaded the first time a project is opened (see window.handleRoute) and put back onto its
// resources, so every screen reads them exactly as before. A field already on the resource wins (a copy not moved yet, or an edit
// made before loading finished). If the table can't be read, the project is simply used as it is and is never saved in slim form.
export async function hydrateClientBlobs(clientId) {
    const c = state.clients?.[clientId];
    if (!c || !c.projectData || c._blobsHydrated || c._blobHydrateFailed) return c;
    if (c._blobHydrating) return c._blobHydrating;
    c._blobHydrating = (async () => {
        try {
            const rows = [];
            for (let from = 0; ; from += 500) {
                const { data, error } = await db.from('resource_blobs').select('resource_id, blobs')
                    .eq('client_id', clientId).order('resource_id').range(from, from + 499);
                if (error) throw error;
                rows.push(...(data || []));
                if (!data || data.length < 500) break;
            }
            const byId = new Map(rows.map((r) => [String(r.resource_id), r.blobs || {}]));
            const hashes = {};
            (c.projectData.localResources || []).forEach((res) => {
                if (!res || res.id == null) return;
                const b = byId.get(String(res.id));
                if (!b) return;
                BLOB_FIELDS.forEach((f) => { if (b[f] !== undefined && res[f] === undefined) res[f] = b[f]; });
                hashes[String(res.id)] = canonicalJson(b);
            });
            c._blobHashes = hashes;
            c._blobsHydrated = true;
        } catch (e) {
            c._blobHydrateFailed = true;   // table missing or unreachable: carry on with what the project row holds
            console.warn('Resource details not loaded separately:', e?.message || e);
        } finally {
            delete c._blobHydrating;
        }
        return c;
    })();
    return c._blobHydrating;
}

export async function loadFullClient(clientId) {
    if (state.clients[clientId] && !state.clients[clientId]._metaOnly && state.clients[clientId].projectData) {
        return state.clients[clientId];
    }

    console.log(`📥 Loading full client data: ${clientId}`);
    const { data, error } = await db
        .from('workspace_clients')
        .select('*')
        .eq('id', clientId)
        .maybeSingle();

    if (error) {
        console.error(`❌ Error loading client ${clientId}:`, error.message);
        return state.clients[clientId] || null;
    }

    if (data) {
        state.clients[clientId] = {
            id: data.id,
            publicToken: data.public_token || data.publicToken,
            meta: data.meta || { name: data.id, status: 'Active' },
            modules: data.modules,
            permissions: data.permissions,
            projectData: ensureProjectLists(data.project_data || data.projectData || { localResources: [], clientTasks: [] }),
            sharedMasterIds: data.shared_master_ids || data.sharedMasterIds || [],
            businessModules: data.business_modules || state.clients[clientId]?.businessModules || {}
        };
        delete state.clients[clientId]._metaOnly;
        noteRowVersion(clientId, data.updated_at, data);

        // Cards saved before the emoji clean-up carry names like "Cal: Intro Call"; strip them in memory (saved with the next write).
        try { if (typeof window !== 'undefined' && typeof window.OL?.cleanLegacyResourceNames === 'function') window.OL.cleanLegacyResourceNames(state.clients[clientId]); } catch (e) { console.warn('Name clean-up skipped:', e); }

        // Opening a project: refresh the outside services it has already pulled (Calendly, Wealthbox, Redtail...) if they are
        // out of date. Quiet, once per project per visit; features/integrations.js autoPullIntegrations has the rules.
        try {
            const c = state.clients[clientId];
            if (typeof window !== 'undefined' && !c._autoPullQueued && typeof window.OL?.autoPullActiveClient === 'function') {
                c._autoPullQueued = true;
                setTimeout(() => { if (state.activeClientId === clientId) window.OL.autoPullActiveClient(); }, 5000);
            }
        } catch (e) { /* never block opening a project */ }

        // Repair: everywhere else in the app hardcodes scopingSheets[0] as
        // the main (non-maintenance) sheet. A client whose very first-ever
        // request came in through Client Requests/Maintenance before the
        // normal scoping sheet existed could end up with the maintenance
        // sheet sitting at [0] instead — silently breaking every one of
        // those lookups (e.g. Edit Request opening blank instead of
        // populated). ensureMaintenanceSheet no longer lets this happen
        // going forward; this reorders it back for any client already in
        // that state, in memory only — saved back to the DB the next time
        // this client's projectData is written by anything else.
        const sheets = state.clients[clientId].projectData?.scopingSheets;
        if (Array.isArray(sheets) && sheets.length > 1 && isMaintenanceSheet(sheets[0]) && sheets.some((s) => !isMaintenanceSheet(s))) {
            const mainIdx = sheets.findIndex((s) => !isMaintenanceSheet(s));
            const [mainSheet] = sheets.splice(mainIdx, 1);
            sheets.unshift(mainSheet);
        }
    }
    return state.clients[clientId];
}

// ---- switchClient: set active client, update URL, re-route ----
export async function switchClient(id) {
    state.activeClientId = id;
    sessionStorage.setItem('lastActiveClientId', id);

    const main = document.getElementById('mainContent');
    if (main) {
        main.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:center;height:100%;opacity:0.5;">
                <div style="text-align:center;">
                    <div style="font-size:24px;margin-bottom:10px;"><i data-lucide="hourglass" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></div>
                    <div>Opening project...</div>
                </div>
            </div>`;
    }

    await loadFullClient(id);
    // Switching to a project: refresh its outside services if they are out of date (cheap when they are not).
    try { setTimeout(() => { if (state.activeClientId === id) window.OL?.autoPullActiveClient?.(); }, 5000); } catch (e) { /* never block switching */ }

    const urlParams = new URLSearchParams(window.location.search);
    urlParams.set('client', id);

    const newSearch = `?${urlParams.toString()}`;
    const newUrl = `${window.location.origin}${window.location.pathname}${newSearch}#/client-tasks`;

    window.history.pushState({}, '', newUrl);

    if (typeof window.buildLayout === 'function') window.buildLayout();
    if (typeof window.handleRoute === 'function') window.handleRoute();
}

// ---- keepClaimedTeamLogins: don't let a stale roster erase a claimed login ----
// claim_team_setup (run by the new team member's browser) sets authUserId + setupUsed and removes the
// setupToken on that card. A local copy loaded before that still shows the card unclaimed; carry the claim over.
export function keepClaimedTeamLogins(localTeam, liveTeam) {
    const team = Array.isArray(localTeam) ? localTeam : [];
    const liveById = new Map((Array.isArray(liveTeam) ? liveTeam : []).filter((m) => m && m.id).map((m) => [String(m.id), m]));
    let changed = false;
    const out = team.map((m) => {
        const l = m && liveById.get(String(m.id));
        if (!l || !l.authUserId || l.setupUsed !== true || m.authUserId || m.setupUsed === true) return m;
        changed = true;
        const next = { ...m, authUserId: l.authUserId, setupUsed: true };
        delete next.setupToken;
        return next;
    });
    return { team: out, changed };
}

// ---- markClientDirty: flag a client for the next persist() cycle ----
// For code paths that mutate state.clients[id] directly and call persist()
// themselves rather than going through updateAndSync (e.g. status/name/
// permission edits from the global client registry, where id often isn't
// state.activeClientId). Call this before persist() or the write is silently
// dropped — persist() only ever saves activeClientId plus whatever's here.
export function markClientDirty(clientId) {
    if (!clientId) return;
    if (!state.dirtyClientIds) state.dirtyClientIds = new Set();
    state.dirtyClientIds.add(clientId);
}

// ---- updateAndSync: run a local mutation, then queue a persist ----
export async function updateAndSync(mutationFn, targetClientId) {
    state.isSaving = true;
    try {
        await mutationFn();
        // Most mutations happen against state.activeClientId (the workspace
        // you're currently inside), which persist() already covers. But some
        // callers — e.g. the master Task Manager rollup — mutate an arbitrary
        // client by id while activeClientId is unset or points elsewhere.
        // Track those explicitly so persist() knows to save them too.
        if (targetClientId) {
            if (!state.dirtyClientIds) state.dirtyClientIds = new Set();
            state.dirtyClientIds.add(targetClientId);
        }
        persist();
        console.log("📥 Local State Updated. Sync Queued...");
    } catch (error) {
        console.error("❌ Local Mutation Failed:", error);
    } finally {
        setTimeout(() => { state.isSaving = false; }, 2000);
    }
}

// ---- getActiveClient: resolve the "current" client from URL/state ----
export function getActiveClient() {
    const urlParams = new URLSearchParams(window.location.search);
    const accessToken = urlParams.get('access');
    const clientIdParam = urlParams.get('client');

    if (!state.clients) return null;

    if (clientIdParam && state.clients[clientIdParam]) {
        state.activeClientId = clientIdParam;
        return state.clients[clientIdParam];
    }

    if (state.activeClientId && state.clients[state.activeClientId]) {
        return state.clients[state.activeClientId];
    }

    if (accessToken) {
        const foundClient = Object.values(state.clients).find(c =>
            c.publicToken === accessToken || c.id === accessToken || c.meta?.accessCode === accessToken
        );
        if (foundClient) {
            state.activeClientId = foundClient.id;
            return foundClient;
        }
    }

    return null;
}

// ---- getBusinessScopedClients: clients visible in Business Manager views ----
// Admin (state.businessScopePartnerId unset) sees every client.
// A Partner viewing their own Business Manager tabs only sees clients they manage
// (client.meta.partnerOwner === that partner's client id).
export function getBusinessScopedClients() {
    const all = Object.values(state.clients || {});
    const ids = getBusinessScopeClientIds();
    return ids === null ? all : all.filter(c => ids.has(String(c.id)));
}

// A partner's portfolio is the clients it manages: never the partner's own project, even if that record
// was (mistakenly) assigned to itself.
export function getPortfolioClients(partnerId) {
    return Object.values(state.clients || {}).filter(c =>
        String(c.id) !== String(partnerId) && String(c.meta?.partnerOwner) === String(partnerId));
}

// Which projects' business data (emails, calendar events, errors, tasks...) this session may see.
//   null      -> no limit (Sphynx staff)
//   a Set     -> only these project ids (a partner's managed clients; empty for a plain client login)
// It follows who is LOGGED IN, not which page is open, so a partner can never widen it by navigating.
export function getBusinessScopeClientIds() {
    const guest = window.IS_GUEST === true;
    const partnerId = state.businessScopePartnerId || (guest && state.loginIsPartner ? state.loginClientId : null);
    if (partnerId) {
        return new Set(getPortfolioClients(partnerId).map(c => String(c.id)));
    }
    return guest ? new Set() : null;
}

// True if an item linked to this project (or to none) may be shown. Unlinked items are staff-only.
export function isInBusinessScope(clientId) {
    const ids = getBusinessScopeClientIds();
    return ids === null || (clientId != null && clientId !== '' && ids.has(String(clientId)));
}

// Narrows a Supabase query to the projects this session may see, so other clients' rows are never
// even downloaded. `column` is the project-id column of the table being read.
export function scopeQueryToBusinessClients(query, column) {
    const ids = getBusinessScopeClientIds();
    if (ids === null) return query;
    return query.in(column, ids.size ? [...ids] : ['__none__']);
}

// Was referenced in a couple of places (task comments, and now how-to guide
// edit-tracking) but never actually defined anywhere — always silently fell
// back to "Sphynx Team" regardless of who's logged in. Best-effort here
// across a few plausible property names, since this app's per-member login
// identity may live somewhere this file doesn't know about yet — correct
// the property name if it's tracked differently.
export function getCurrentUserName() {
    return state.currentUser?.name
        || state.currentMember?.name
        || window.CURRENT_USER_NAME
        || window.LOGGED_IN_MEMBER_NAME
        || (window.FORCE_ADMIN ? 'Admin' : '')
        || 'Sphynx Team';
}

// ---- backup export / import ----
export async function exportMasterBackup() {
    try {
        const { data: clientRows, error } = await db
            .from('workspace_clients')
            .select('*');

        if (error) throw error;

        // Put each resource's heavy fields (resource_blobs) back in, so the backup is complete whether or not they are still on the row.
        try {
            const blobRows = [];
            for (let from = 0; ; from += 1000) {
                const { data: part, error: blobErr } = await db.from('resource_blobs').select('client_id, resource_id, blobs')
                    .order('client_id').order('resource_id').range(from, from + 999);
                if (blobErr) throw blobErr;
                blobRows.push(...(part || []));
                if (!part || part.length < 1000) break;
            }
            const byKey = new Map(blobRows.map((b) => [`${b.client_id}\u0001${b.resource_id}`, b.blobs || {}]));
            (clientRows || []).forEach((row) => {
                (row.project_data?.localResources || []).forEach((res) => {
                    const b = res && res.id != null ? byKey.get(`${row.id}\u0001${res.id}`) : null;
                    if (b) BLOB_FIELDS.forEach((f) => { if (b[f] !== undefined && res[f] === undefined) res[f] = b[f]; });
                });
            });
        } catch (e) { console.warn('Backup: resource details table not included:', e?.message || e); }

        const clients = (clientRows || []).map(row => ({
            _id: row.id,
            public_token: row.public_token,
            meta: row.meta,
            modules: row.modules,
            permissions: row.permissions,
            project_data: row.project_data,
            shared_master_ids: row.shared_master_ids || [],
            business_modules: row.business_modules || {}
        }));

        const payload = {
            _version: 1,
            _exportedAt: new Date().toISOString(),
            master: JSON.parse(JSON.stringify(state.master)),
            clients
        };

        const ts = new Date().toISOString().replace(/[:.]/g, '').slice(0, 15);
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ol_backup_${ts}.json`;
        a.click();
        URL.revokeObjectURL(a.href);
        console.log(`✅ Backup exported: master + ${clients.length} clients`);
    } catch (e) {
        alert('Export failed: ' + e.message);
        console.error(e);
    }
}

export async function importMasterBackup(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';

    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { alert('Invalid JSON file'); return; }

    const isCombined = data._version === 1 && data.master && Array.isArray(data.clients);

    const masterData = isCombined ? data.master : (() => {
        const d = { ...data };
        if (d.master && !d.rates) { Object.assign(d, d.master); }
        delete d.master;
        return d;
    })();
    const clients = isCombined ? data.clients : [];

    const fnCount = (masterData.functions || []).length;
    const appCount = (masterData.apps || []).length;
    const varCount = Object.keys(masterData.rates?.variables || {}).length;
    const clientCount = clients.length;
    const exportedAt = data._exportedAt ? new Date(data._exportedAt).toLocaleString() : 'unknown date';

    if (!confirm(
        `Restore "${file.name}"?\n` +
        (data._exportedAt ? `Exported: ${exportedAt}\n` : '') +
        `\n• ${fnCount} functions\n• ${appCount} apps\n• ${varCount} rate variables` +
        (clientCount ? `\n• ${clientCount} client projects` : '\n• Master library only (no client data)') +
        `\n\nThis will overwrite your current data. Cannot be undone.`
    )) return;

    try {
        const masterPayload = {
            id: 'main_state',
            exported_at: new Date().toISOString(),
            rates: masterData.rates || {},
            apps: masterData.apps || [],
            functions: masterData.functions || [],
            resource_types: masterData.resourceTypes || [],
            datapoints: masterData.datapoints || [],
            task_blueprints: masterData.taskBlueprints || [],
            how_to_library: masterData.howToLibrary || [],
            analyses: masterData.analyses || []
        };

        const { error: masterErr } = await db
            .from('workspace_masters')
            .upsert(masterPayload, { onConflict: 'id' });

        if (masterErr) throw masterErr;
        state.master = masterData;

        if (clients.length) {
            const clientPayloads = clients.map(c => {
                const { _id, ...clientData } = c;
                return {
                    id: _id,
                    public_token: clientData.public_token ?? clientData.publicToken ?? null,
                    meta: clientData.meta || {},
                    modules: clientData.modules || {},
                    permissions: clientData.permissions || {},
                    project_data: clientData.project_data ?? clientData.projectData ?? {},
                    shared_master_ids: clientData.shared_master_ids ?? clientData.sharedMasterIds ?? [],
                    // only once the column exists, so an older database still restores
                    ...(state.clientsHaveBusinessModules ? { business_modules: clientData.business_modules ?? clientData.businessModules ?? {} } : {})
                };
            });

            const { error: clientErr } = await db
                .from('workspace_clients')
                .upsert(clientPayloads, { onConflict: 'id' });

            if (clientErr) throw clientErr;

            clients.forEach(c => {
                const { _id, ...clientData } = c;
                state.clients[_id] = {
                    id: _id,
                    publicToken: clientData.public_token ?? clientData.publicToken,
                    meta: clientData.meta || { name: _id, status: 'Active' },
                    modules: clientData.modules,
                    permissions: clientData.permissions,
                    projectData: ensureProjectLists(clientData.project_data ?? clientData.projectData ?? { localResources: [], clientTasks: [] }),
                    sharedMasterIds: clientData.shared_master_ids ?? clientData.sharedMasterIds ?? [],
                    businessModules: clientData.business_modules ?? clientData.businessModules ?? {}
                };
            });
        }

        console.log(`✅ Restored: master + ${clients.length} clients`);
        alert(`Backup restored!\n\n• Master library\n${clients.length ? `• ${clients.length} client projects` : ''}`);
        if (typeof window.handleRoute === 'function') window.handleRoute();
    } catch (e) {
        alert('Restore failed: ' + e.message);
        console.error(e);
    }
}

// ---- Global OL namespace declaration ----
window.OL = window.OL || {};
const OL = window.OL;

// Local-timezone "YYYY-MM-DD" for a given Date (defaults to now). Due dates
// are stored as plain YYYY-MM-DD strings with no time/zone component, so
// "today" must be computed the same way — using the browser's local
// calendar day — and compared as strings. Using Date().toISOString(), or
// parsing a YYYY-MM-DD string back into a Date object, both go through UTC
// internally and roll over to the next/previous calendar day for part of
// the evening/morning in any timezone behind/ahead of UTC (e.g. it reads
// as "tomorrow" every evening for US timezones). Do not reintroduce
// toISOString()/new Date(dueDateStr) for "today" or due-date comparisons —
// use this helper and plain string comparisons instead.
OL.localDateStr = function(d) {
    d = d || new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

// Local calendar day ("YYYY-MM-DD") for any stored date value. A bare
// "YYYY-MM-DD" due date is already a calendar day and is returned as-is
// (never run through new Date(), which parses it as UTC midnight and shows
// the previous day in US timezones). A full timestamp (event start, email
// date) is converted to the viewer's local day.
OL.localDayKey = function(value) {
    if (!value) return '';
    const s = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    const d = new Date(s);
    return isNaN(d) ? s.slice(0, 10) : OL.localDateStr(d);
};

// Display label for a "YYYY-MM-DD" day key, built from local parts so it
// never shifts a day.
OL.formatDayKey = function(key, opts = { dateStyle: 'medium' }) {
    if (!key) return '';
    const [y, m, d] = String(key).split('-').map(Number);
    if (!y || !m || !d) return String(key);
    return new Date(y, m - 1, d).toLocaleDateString([], opts);
};

// Resolves an email address against Sphynx staff and Client Team rosters.
// Returns an interactive, clickable pill with display name if matched,
// or an interactive '+' prompt button if unrecognized.
OL.renderContactPillOrPrompt = function(emailStr, options = {}) {
    const clean = (emailStr || '').toLowerCase().trim();
    if (!clean) return '';

    const roster = state.master?.sphynxTeam || [];
    const staff = roster.find(m => (m.email || '').toLowerCase().trim() === clean);
    
    // 1. Check Sphynx Team — Clickable to open Sphynx Team tab/modal
    if (staff) {
        return `<span class="pill tiny soft" 
                      style="font-size:10px; font-weight:600; padding:2px 8px; border-radius:10px; display:inline-flex; align-items:center; gap:4px; cursor:pointer;"
                      onclick="event.stopPropagation(); if(typeof OL.openTeamMemberModal === 'function') OL.openTeamMemberModal('${staff.id}'); else window.location.hash='#/business/team';"
                      title="Sphynx Team Member — Click to view profile">
            <i data-lucide="user" style="width:10px;height:10px; color:var(--accent); pointer-events:none;"></i> ${esc(staff.name)}
        </span>`;
    }

    // 2. Check Client Team Members — Clickable to jump directly into the Project Workspace
    let matchedClientContact = null;
    let matchedClientId = '';
    let matchedClientName = '';

    Object.values(state.clients || {}).forEach(c => {
        const found = (c.projectData?.teamMembers || []).find(tm => (tm.email || '').toLowerCase().trim() === clean);
        if (found) {
            matchedClientContact = found;
            matchedClientId = c.id;
            matchedClientName = c.meta?.name || 'Project';
        }
    });

    if (matchedClientContact) {
        return `<span class="client-link-badge pill tiny soft" 
                      style="font-size:10px; font-weight:600; padding:2px 8px; border-radius:10px; display:inline-flex; align-items:center; gap:4px; cursor:pointer;"
                      onclick="event.stopPropagation(); if(typeof OL.closeModal === 'function') OL.closeModal(); OL.switchClient('${matchedClientId}');"
                      title="Jump to ${esc(matchedClientName)} Workspace">
            <i data-lucide="folder" style="width:10px;height:10px; color:#38bdf8; pointer-events:none;"></i> ${esc(matchedClientContact.name || clean)} <span class="muted" style="font-size:9px;">(${esc(matchedClientName)})</span>
        </span>`;
    }

    // 3. Unrecognized Email — Render Email with '+' Add Contact Prompt
    const clickHandler = options.clientId 
        ? `OL._maybePromptAddSenderToTeam('${options.clientId}', '${esc(clean)}')` 
        : `OL.promptCreateClientFromUnrecognizedEmail('${esc(clean)}')`;

    return `<span style="display:inline-flex; align-items:center; gap:4px; font-size:11px;">
        <span class="muted">${esc(clean)}</span>
        <button class="btn tiny soft" 
                style="padding:1px 5px; font-size:10px; font-weight:bold; color:var(--accent);" 
                onclick="event.stopPropagation(); ${clickHandler}" 
                title="Unrecognized contact — click to create client or add to team">
            <i data-lucide="user-plus" style="width:10px;height:10px; pointer-events:none;"></i> +
        </button>
    </span>`;
};

// 1. CONVERT TASK TO RESOURCE
OL.convertTaskToResource = function(clientId, taskId) {
  const client = state.clients?.[clientId];
  const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);

  if (!task) {
    alert("Task not found.");
    return;
  }

  if (!confirm(`Convert task "${task.name || task.title}" into a Resource?`)) return;

  OL.updateAndSync(() => {
    if (!client.projectData.localResources) client.projectData.localResources = [];

    // Transform Task into Resource object structure
    const newResource = {
      id: "sys-" + uid(),
      name: task.name || task.title,
      type: "Reference",
      description: task.description || "Converted from client task.",
      createdDate: new Date().toISOString(),
      isLocked: false,
      steps: [],
      data: {
        originalTaskId: taskId,
        source: "task_conversion"
      }
    };

    client.projectData.localResources.push(newResource);

    // Remove task from clientTasks
    client.projectData.clientTasks = client.projectData.clientTasks.filter(t => t.id !== taskId);
  }, clientId);

  if (typeof OL.showToast === "function") {
    OL.showToast(`Converted task to Resource: "${task.name || task.title}"`);
  }

  // Refresh UI / Close Modal
  if (typeof OL.closeModal === "function") OL.closeModal();
  if (typeof window.handleRoute === "function") window.handleRoute();
};


// 2. CONVERT TASK TO REQUEST / SCOPING REQUIREMENT
OL.convertTaskToRequirement = function(clientId, taskId) {
  const client = state.clients?.[clientId];
  const task = client?.projectData?.clientTasks?.find(t => t.id === taskId);

  if (!task) {
    alert("Task not found.");
    return;
  }

  if (!confirm(`Convert task "${task.name || task.title}" into a Client Request/Requirement?`)) return;

  OL.updateAndSync(async () => {
    if (!client.projectData.scopingSheets) {
      client.projectData.scopingSheets = [{ id: "initial", lineItems: [] }];
    }
    if (!client.projectData.localResources) {
      client.projectData.localResources = [];
    }

    const activeSheet = client.projectData.scopingSheets[0];
    const newReqId = "req-" + Date.now();
    const taskTitle = task.name || task.title || "Converted Request";

    // 1. Create a placeholder Local Resource so the Scoping Sheet can render the row title
    const newResourceId = "reqline-" + Date.now().toString(36);
    const newResource = {
      id: newResourceId,
      name: taskTitle,
      type: "Reference",
      description: task.description || "Converted from client task.",
      createdDate: new Date().toISOString(),
      isRequestLine: true
    };
    client.projectData.localResources.push(newResource);

    // 2. Map task Drive files (or legacy driveFileUrl)
    const migratedDriveFiles = task.driveFiles || (task.driveFileUrl ? [{ name: task.driveFileName || 'Attached Drive File', url: task.driveFileUrl }] : []);

    // 3. Transform Task into Scoping/Requirement Line Item with resourceId attached
    const newRequirement = {
      id: "li-" + Date.now(),
      resourceId: newResourceId,
      actionName: taskTitle,
      name: taskTitle,
      description: task.description || "Action required from client.",
      targetType: "function",
      targetId: "",
      clientGuideId: task.howToIds?.[0] || "",
      howToIds: task.howToIds || [],
      status: "Do Now",
      responsibleParty: "Sphynx",
      round: 1,
      teamMode: "everyone",
      teamIds: [],
      comments: task.comments || [],
      clickupComments: task.clickupComments || [],
      driveFiles: migratedDriveFiles,
      createdDate: new Date().toISOString(),
      originalTaskId: taskId
    };

    activeSheet.lineItems.push(newRequirement);

    // 4. Re-link any linked Gmail messages to the new Request ID in Supabase
    try {
      await db
        .from('gmail_messages')
        .update({ linked_request_id: newRequirement.id })
        .eq('linked_task_id', taskId);
    } catch (err) {
      console.warn("Could not re-link emails to request ID:", err);
    }

    // 5. Remove converted task from clientTasks
    client.projectData.clientTasks = client.projectData.clientTasks.filter(t => t.id !== taskId);
  }, clientId);

  if (typeof OL.showToast === "function") {
    OL.showToast(`Converted task to Client Request: "${task.name || task.title}"`);
  }

  if (typeof OL.closeModal === "function") OL.closeModal();
  if (typeof window.handleRoute === "function") window.handleRoute();
};

OL.convertRequirementToTask = function(clientId, reqId) {
  const client = state.clients?.[clientId];
  const sheet = client?.projectData?.scopingSheets?.[0];
  const item = sheet?.lineItems?.find(i => String(i.id) === String(reqId));

  if (!item) return alert("Item not found on scoping sheet.");
  if (!confirm(`Move "${item.actionName || item.name}" back into active Tasks?`)) return;

  const res = OL.getResourceById(item.resourceId);

  const recoveredTask = {
    id: item.originalTaskId || "tk-" + Date.now(),
    name: item.actionName || item.name || res?.name || "Converted Task",
    title: item.actionName || item.name || res?.name || "Converted Task",
    description: item.description || res?.description || "",
    status: "Pending",
    assignee: "Sphynx Task",
    comments: item.comments || [],
    clickupComments: item.clickupComments || [],
    driveFiles: item.driveFiles || [],
    howToIds: item.howToIds || [],
    createdDate: item.createdDate || new Date().toISOString()
  };

  OL.updateAndSync(() => {
    // 1. Add back to task list
    if (!client.projectData.clientTasks) client.projectData.clientTasks = [];
    client.projectData.clientTasks.unshift(recoveredTask);

    // 2. Remove line item & local resource from scoping sheet
    sheet.lineItems = sheet.lineItems.filter(i => String(i.id) !== String(reqId));
    if (item.resourceId) {
      client.projectData.localResources = (client.projectData.localResources || [])
        .filter(r => r.id !== item.resourceId);
    }
  }, clientId);

  if (typeof OL.showToast === "function") OL.showToast(`Moved back to tasks!`);
  if (typeof OL.closeModal === "function") OL.closeModal();
  OL.openTaskInContext(clientId, recoveredTask.id);
};

// Interactive modal prompt when clicking '+' on an unrecognized email
OL.promptCreateClientFromUnrecognizedEmail = function(email) {
    const cleanEmail = (email || '').toLowerCase().trim();
    if (!cleanEmail) return;

    const clients = Object.values(state.clients || {}).filter(c => c.meta?.name);
    const defaultName = cleanEmail.split('@')[0];

    const html = `
        <div class="modal-head">
            <div class="modal-title-text"><i data-lucide="user-plus" style="width:16px;height:16px;vertical-align:sub;margin-right:6px;"></i>Add Contact: ${esc(cleanEmail)}</div>
            <button class="btn small soft" onclick="OL.closeModal()">✕</button>
        </div>
        <div class="modal-body" style="max-width:500px; width:100%;">
            <!-- STEP 1: SELECT OR CREATE PROJECT -->
            <div style="margin-bottom:16px;">
                <label class="tiny bold uppercase muted" style="display:block; margin-bottom:6px;">1. Select Project / Client</label>
                <!-- Searchable project picker. The hidden input keeps the id the save code reads (.value is the project id,
                     or __new__), so nothing downstream changed. -->
                <div style="position:relative; margin-bottom:8px;">
                    <input type="hidden" id="contact-assign-project-select" value="__new__">
                    <i data-lucide="search" style="position:absolute; left:9px; top:50%; transform:translateY(-50%); width:12px; height:12px; color:var(--text-dim); pointer-events:none;"></i>
                    <input type="text" id="contact-project-search" class="modal-input tiny" style="width:100%; padding-left:28px;" autocomplete="off"
                           placeholder="Search projects..." value="+ Create New Project..."
                           onfocus="this.select(); OL._contactProjectList(true, '')"
                           oninput="OL._contactProjectList(true, this.value)"
                           onkeydown="OL._contactProjectKey(event)">
                    <div id="contact-project-list" style="display:none; position:absolute; z-index:10; left:0; right:0; top:100%; margin-top:2px; max-height:220px; overflow-y:auto; background:var(--bg-panel, #0f172a); border:1px solid var(--line); border-radius:6px; padding:4px;"></div>
                </div>

                <div id="contact-new-project-input-container">
                    <input type="text" id="contact-new-project-name" class="modal-input tiny" placeholder="New project name (not the contact's name)..." value="" style="width:100%;">
                </div>
            </div>

            <!-- STEP 2: SELECT EXISTING CONTACT OR CREATE NEW -->
            <div style="margin-bottom:20px;">
                <label class="tiny bold uppercase muted" style="display:block; margin-bottom:6px;">2. Assign to Contact Card</label>
                <div id="contact-member-picker-container">
                    <!-- Populated dynamically when a project is selected -->
                    <div class="tiny muted" style="padding:8px; background:rgba(255,255,255,0.02); border:1px solid var(--line); border-radius:6px;">
                        Will create a new contact card on the new project.
                    </div>
                </div>
            </div>

            <div style="display:flex; justify-content:flex-end; gap:8px;">
                <button class="btn tiny soft" onclick="OL.closeModal()">Cancel</button>
                <button class="btn tiny primary" onclick="OL._saveContactFromUnrecognizedModal('${esc(cleanEmail)}')" style="font-weight:bold;">
                    <i data-lucide="check" style="width:12px;height:12px;"></i> Save Contact
                </button>
            </div>
        </div>
    `;

    OL._contactProjectState = { email: cleanEmail, options: [...clients].sort((a, b) => String(a.meta?.name || '').localeCompare(String(b.meta?.name || ''))).map(c => ({ id: c.id, name: c.meta?.name || 'Unnamed' })), active: 0 };
    openModal(html);
    if (window.lucide) lucide.createIcons();
    // Click anywhere outside the picker closes its list (put the chosen name back in the box).
    const closeOnOutside = (e) => {
        const box = document.getElementById('contact-project-list');
        if (!box) { document.removeEventListener('mousedown', closeOnOutside); return; }
        if (e.target.closest('#contact-project-list') || e.target.id === 'contact-project-search') return;
        OL._contactProjectList(false);
    };
    document.addEventListener('mousedown', closeOnOutside);
};

// ---- searchable project picker for the Add Contact window ----
// The text box filters as you type; the list shows "+ Create New Project..." first, then matching projects.
OL._contactProjectItems = function(query) {
    const q = String(query || '').trim().toLowerCase();
    const items = [{ id: '__new__', name: '+ Create New Project...' }];
    (OL._contactProjectState?.options || []).forEach(o => { if (!q || o.name.toLowerCase().includes(q)) items.push(o); });
    return items;
};

OL._contactProjectList = function(open, query, keepActive = false) {
    const box = document.getElementById('contact-project-list');
    const st = OL._contactProjectState;
    if (!box || !st) return;
    if (!open) {
        box.style.display = 'none';
        // Show the current choice again, discarding half-typed search text.
        const cur = document.getElementById('contact-assign-project-select')?.value || '__new__';
        const input = document.getElementById('contact-project-search');
        if (input) input.value = cur === '__new__' ? '+ Create New Project...' : (st.options.find(o => String(o.id) === String(cur))?.name || '');
        return;
    }
    // Typing the text that is already shown ("+ Create New Project...") shouldn't filter on it.
    const q = query === '+ Create New Project...' ? '' : query;
    const items = OL._contactProjectItems(q);
    st.shown = items;
    st.active = Math.max(0, Math.min(st.active || 0, items.length - 1));
    if (!keepActive) st.active = q && items.length > 1 ? 1 : 0;   // with a search typed, highlight the first real match
    box.innerHTML = items.map((o, i) => `
        <div data-pid="${esc(String(o.id))}" onmousedown="event.preventDefault(); OL._contactProjectPick('${esc(String(o.id))}')"
             style="padding:6px 8px; border-radius:4px; cursor:pointer; font-size:12px; ${i === st.active ? 'background:rgba(56,189,248,0.15);' : ''} ${o.id === '__new__' ? 'color:var(--accent);' : ''}">${esc(o.name)}</div>`).join('')
        + (items.length === 1 && q ? '<div class="tiny muted" style="padding:6px 8px;">No projects match.</div>' : '');
    box.style.display = 'block';
};

OL._contactProjectPick = function(id) {
    const st = OL._contactProjectState;
    if (!st) return;
    const hidden = document.getElementById('contact-assign-project-select');
    if (hidden) hidden.value = id;
    OL._contactProjectList(false);
    OL._onContactProjectSelectChange(id, st.email);
};

OL._contactProjectKey = function(e) {
    const st = OL._contactProjectState;
    const box = document.getElementById('contact-project-list');
    if (!st || !box) return;
    const input = document.getElementById('contact-project-search');
    const query = input?.value || '';
    const redraw = () => OL._contactProjectList(true, query, true);
    if (box.style.display === 'none' && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { OL._contactProjectList(true, query); }
    const n = (st.shown || []).length;
    if (e.key === 'ArrowDown') { e.preventDefault(); st.active = Math.min(n - 1, (st.active || 0) + 1); redraw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); st.active = Math.max(0, (st.active || 0) - 1); redraw(); }
    else if (e.key === 'Enter') { e.preventDefault(); const it = (st.shown || [])[st.active || 0]; if (it) OL._contactProjectPick(String(it.id)); }
    else if (e.key === 'Escape') { e.stopPropagation(); OL._contactProjectList(false); }
};

// Updates Step 2 options when changing the selected project in Step 1
OL._onContactProjectSelectChange = function(selectedVal, email) {
    const inputContainer = document.getElementById('contact-new-project-input-container');
    const memberPickerContainer = document.getElementById('contact-member-picker-container');
    if (!memberPickerContainer) return;

    if (selectedVal === '__new__') {
        if (inputContainer) inputContainer.style.display = 'block';
        memberPickerContainer.innerHTML = `
            <div class="tiny muted" style="padding:8px; background:rgba(255,255,255,0.02); border:1px solid var(--line); border-radius:6px;">
                Will create a new primary contact card on the new project.
            </div>
            <input type="text" id="contact-new-member-name" class="modal-input tiny" placeholder="Contact person name..." value="${esc(String(email || '').split('@')[0])}" style="width:100%; margin-top:8px;">
        `;
        return;
    }

    if (inputContainer) inputContainer.style.display = 'none';

    const client = state.clients[selectedVal];
    const members = client?.projectData?.teamMembers || [];

    memberPickerContainer.innerHTML = `
        <select id="contact-assign-member-select" class="modal-input tiny" style="width:100%; margin-bottom:8px;" onchange="OL._onContactMemberSelectChange(this.value)">
            <option value="__new__">+ Create New Contact Card on ${esc(client?.meta?.name || 'Project')}...</option>
            ${members.map(m => `<option value="${m.id}">${esc(m.name || m.email || 'Contact')} (${esc(m.email || 'No email')})</option>`).join('')}
        </select>
        <div id="contact-new-member-name-container">
            <input type="text" id="contact-new-member-name" class="modal-input tiny" placeholder="Contact Person Name..." value="${esc(email.split('@')[0])}" style="width:100%;">
        </div>
    `;
};

OL._onContactMemberSelectChange = function(selectedMemberVal) {
    const inputContainer = document.getElementById('contact-new-member-name-container');
    if (inputContainer) {
        inputContainer.style.display = selectedMemberVal === '__new__' ? 'block' : 'none';
    }
};

// Saves the contact and syncs state
OL._saveContactFromUnrecognizedModal = async function(email) {
    const projectSelect = document.getElementById('contact-assign-project-select');
    if (!projectSelect) return;

    const projectVal = projectSelect.value;
    let targetClientId = projectVal;
    let newProjectCreated = false;

    // 1. Create new project if selected
    if (projectVal === '__new__') {
        const newProjectInput = document.getElementById('contact-new-project-name');
        const projectName = (newProjectInput?.value || '').trim();
        if (!projectName) { alert('Enter the project name first. It is separate from the contact person\'s name.'); newProjectInput?.focus(); return; }
        const contactName = (document.getElementById('contact-new-member-name')?.value || '').trim() || email.split('@')[0];

        targetClientId = 'c-' + uid();
        // Same starting point as Add Client (onboardNewClient in features/client-dashboard.js): a
        // login token, default modules and permissions, and the empty project data every screen
        // expects — then the SOP templates and Drive folder below. Status starts at Discovery.
        state.clients[targetClientId] = {
            id: targetClientId,
            publicToken: 'access_' + Math.random().toString(36).slice(2, 12),
            googleDriveFolderId: null,
            driveSubfolders: {},
            meta: { name: projectName, onboarded: new Date().toLocaleDateString(), status: 'Discovery', createdDate: new Date().toISOString() },
            modules: { checklist: true, apps: false, functions: false, resources: false, scoping: false, analysis: false, 'how-to': false, team: false },
            permissions: { apps: 'full', functions: 'full', resources: 'full', scoping: 'full', checklist: 'full', team: 'full', 'how-to': 'full', analysis: 'full' },
            projectData: {
                teamMembers: [{ id: uid(), name: contactName, email: email, isPrimaryContact: true, roles: [] }],
                backfilledContactEmails: [],   // empty on purpose: persist() then treats this first address as new and links the existing emails
                localResources: [], localApps: [], localAnalyses: [], localFunctions: [], localHowTo: [],
                clientTasks: [], stages: [], workflows: [],
                scopingSheets: [{ id: 'initial', lineItems: [] }]
            },
            sharedMasterIds: []
        };
        if (typeof OL !== 'undefined' && typeof OL.applyNewProjectRoles === 'function') OL.applyNewProjectRoles(state.clients[targetClientId]);   // default people per role
        newProjectCreated = true;
    } else {
        // 2. Attach to existing project
        const client = state.clients[targetClientId];
        if (!client) return;
        if (!client.projectData) client.projectData = {};
        if (!client.projectData.teamMembers) client.projectData.teamMembers = [];

        const memberSelect = document.getElementById('contact-assign-member-select');
        const memberVal = memberSelect?.value || '__new__';

        if (memberVal === '__new__') {
            const memberNameInput = document.getElementById('contact-new-member-name');
            const memberName = (memberNameInput?.value || '').trim() || email.split('@')[0];

            client.projectData.teamMembers.push({
                id: uid(),
                name: memberName,
                email: email,
                roles: [],
                createdDate: new Date().toISOString()
            });
        } else {
            // Add email to existing team member card if not present
            const targetMember = client.projectData.teamMembers.find(m => m.id === memberVal);
            if (targetMember) {
                targetMember.email = email;
            }
        }
    }

    if (newProjectCreated) {
        // SOP/task templates, then the Drive folder tree — the same two steps Add Client runs.
        try { if (typeof OL.provisionSphynxTemplates === 'function') OL.provisionSphynxTemplates(targetClientId); } catch (e) { console.warn('Template setup failed:', e); }
    }
    OL.markClientDirty(targetClientId);
    await OL.persist();
    if (newProjectCreated && typeof OL.resolveClientDriveFolder === 'function') {
        try {
            const drive = await OL.resolveClientDriveFolder(targetClientId);
            if (drive?.folderId) {
                state.clients[targetClientId].googleDriveFolderId = drive.folderId;
                state.clients[targetClientId].driveSubfolders = drive.subfolders;
                OL.markClientDirty(targetClientId);
                await OL.persist();
            }
        } catch (e) { console.warn('Drive folder setup failed:', e); }
    }
    OL.closeModal();

    // Refresh whichever view you actually triggered this from -- NOT both
    // unconditionally. renderBusinessCalendar() and renderBusinessCommunications()
    // both write directly to the same #mainContent, so calling them back to
    // back always left you on whichever one ran last (Communications), even
    // if you started on Calendar. OL._activeEventModalId is only ever set
    // while a calendar event modal is open, so it's a reliable signal for
    // "this came from Calendar" -- everything else (currently just the Gmail
    // unrecognized-sender flow) falls back to Communications, matching this
    // function's original single-purpose behavior before it was reused here.
    if (OL._activeEventModalId && typeof OL.openCalendarEventModal === 'function') {
        if (typeof OL.renderBusinessCalendar === 'function') OL.renderBusinessCalendar();
        OL.openCalendarEventModal(OL._activeEventModalId);
    } else if (typeof OL.renderBusinessCommunications === 'function') {
        OL.renderBusinessCommunications();
    }
};

// Universal Searchable Project/Client Picker Generator
OL.renderSearchableClientPicker = function(options = {}) {
    const {
        id = 'searchable-client-select',
        value = '',
        placeholder = 'Search or pick a project...',
        onSelectFn = 'OL._onSearchableClientSelected',
        includeGeneral = false,
        style = ''
    } = options;

    const currentClient = value ? state.clients[value] : null;
    const initialText = currentClient 
        ? (currentClient.meta?.name || value) 
        : (includeGeneral ? 'General / Business (no client)' : '');

    return `
        <div class="searchable-client-picker-wrapper" style="position:relative; min-width:200px; z-index:100; ${style}">
            <input type="hidden" id="${id}" value="${esc(value)}">
            <div style="position:relative; display:flex; align-items:center;">
                <i data-lucide="building" style="position:absolute; left:8px; width:13px; height:13px; color:var(--muted); pointer-events:none; z-index:2;"></i>
                <input type="text" 
                       id="${id}-search" 
                       class="modal-input tiny" 
                       style="padding-left:26px; padding-right:20px; width:100%; box-sizing:border-box;" 
                       placeholder="${esc(placeholder)}" 
                       value="${esc(initialText)}"
                       autocomplete="off"
                       onfocus="OL._renderPickerDropdown('${id}', this.value, ${includeGeneral}, '${onSelectFn}')" 
                       oninput="OL._renderPickerDropdown('${id}', this.value, ${includeGeneral}, '${onSelectFn}')">
                <i data-lucide="chevron-down" style="position:absolute; right:6px; width:12px; height:12px; color:var(--muted); pointer-events:none;"></i>
            </div>
            <div id="${id}-results" 
                 style="display:none; position:absolute; top:100%; left:0; right:0; z-index:99999; max-height:220px; overflow-y:auto; background:var(--panel-dark, #0f172a); border:1px solid var(--line); border-radius:6px; margin-top:4px; box-shadow:0 10px 25px rgba(0,0,0,0.5); padding:4px;">
            </div>
        </div>
    `;
};

OL.uploadFileToDrive = async function(clientId, file, subfolderName = "Task Attachments") {
  const client = state.clients?.[clientId];
  if (!client) {
    alert("No active client found for file upload.");
    return null;
  }

  // The file goes straight from the browser to Google Drive. Sending it through the edge function (base64 inside the request)
  // ran the function out of memory on large files (a 21.9 MB video came back as status 546). The function only starts the
  // upload and hands back a one-time upload link.
  try {
    console.log(`Uploading ${file.name} to ${subfolderName}...`);
    const { data: start, error: startError } = await db.functions.invoke("google-drive-sync", {
      body: {
        action: "start_client_file_upload",
        clientId: clientId,
        clientName: client.meta?.name || "Client Workspace",
        fileName: file.name,
        fileType: file.type || "application/octet-stream",
        fileSize: file.size,
        subfolderName: subfolderName // "App Snapshots" or "Task Attachments"
      }
    });
    if (startError || !start?.success || !start.uploadUrl) {
      let detail = startError?.message || "Drive did not start the upload";
      try { const b = await startError?.context?.json(); detail = b?.error || b?.message || detail; } catch (_e) { /* keep the generic message */ }
      throw new Error(detail);
    }

    const putRes = await fetch(start.uploadUrl, { method: "PUT", body: file });
    if (!putRes.ok) throw new Error(`Google Drive rejected the file (status ${putRes.status}).`);
    const uploaded = await putRes.json();
    if (!uploaded?.id) throw new Error("Google Drive did not return the uploaded file's id.");

    const data = { success: true, fileId: uploaded.id, webViewLink: uploaded.webViewLink };
    if (typeof OL.showToast === "function") {
      OL.showToast(`Uploaded ${file.name} to ${subfolderName}`);
    }
    return data; // { success, fileId, webViewLink }
  } catch (err) {
    console.error("Drive upload error:", err);
    alert(`Failed to upload file to Drive: ${err.message}`);
    throw err;
  }
};

OL.uploadGlobalSnapshotToDrive = async function(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);

    reader.onload = async () => {
      try {
        console.log(`📤 Uploading global snapshot "${file.name}" to Google Drive...`);
        
        const { data, error } = await db.functions.invoke("google-drive-sync", {
          body: {
            action: "upload_global_snapshot",
            fileName: `${Date.now()}_${file.name}`,
            fileType: file.type,
            fileData: reader.result
          }
        });

        if (error || !data?.success) {
          throw new Error(error?.message || "Drive upload failed");
        }

        if (typeof OL.showToast === "function") {
          OL.showToast(`Image uploaded to Global Drive Snapshots!`);
        }

        resolve(data.url); // Returns direct rendering Drive URL
      } catch (err) {
        console.error("Global Drive snapshot upload error:", err);
        alert(`Failed to upload snapshot to Google Drive: ${err.message}`);
        reject(err);
      }
    };
  });
};

// Internal Dropdown Renderer
OL._renderPickerDropdown = function(pickerId, query, includeGeneral, onSelectFn) {
    const resultsContainer = document.getElementById(`${pickerId}-results`);
    if (!resultsContainer) return;

    const cleanQuery = (query || '').toLowerCase().trim();
    const clients = Object.values(state.clients || {}).filter(c => c.meta?.name);
    const matches = cleanQuery
        ? clients.filter(c => (c.meta?.name || '').toLowerCase().includes(cleanQuery))
        : clients;

    let html = '';
    if (includeGeneral) {
        html += `
            <div class="tiny" 
                 style="padding:6px 10px; border-radius:4px; cursor:pointer; font-weight:600; color:var(--accent); display:flex; align-items:center; gap:6px;"
                 onmouseover="this.style.background='rgba(56,189,248,0.12)'"
                 onmouseout="this.style.background='transparent'"
                 onmousedown="${onSelectFn}('${pickerId}', '', 'General / Business (no client)')">
                <i data-lucide="briefcase" style="width:12px;height:12px;"></i> General / Business (no client)
            </div>
        `;
    }

    if (matches.length) {
        html += matches.map(c => `
            <div class="tiny" 
                 style="padding:6px 10px; border-radius:4px; cursor:pointer; display:flex; align-items:center; gap:6px;"
                 onmouseover="this.style.background='rgba(56,189,248,0.12)'"
                 onmouseout="this.style.background='transparent'"
                 onmousedown="${onSelectFn}('${pickerId}', '${c.id}', '${esc(c.meta?.name || c.id).replace(/'/g, "\\'")}')">
                <i data-lucide="folder" style="width:12px;height:12px;color:#38bdf8;"></i> ${esc(c.meta?.name || c.id)}
            </div>
        `).join('');
    } else if (cleanQuery) {
        html += `<div class="tiny muted" style="padding:6px 10px;">No matching projects</div>`;
    }

    resultsContainer.innerHTML = html;
    resultsContainer.style.display = 'block';
    if (window.lucide) lucide.createIcons();
};

// Default Selection Callback
OL._onSearchableClientSelected = function(pickerId, clientId, clientName) {
    const hiddenInput = document.getElementById(pickerId);
    const searchInput = document.getElementById(`${pickerId}-search`);
    const resultsContainer = document.getElementById(`${pickerId}-results`);

    if (hiddenInput) {
        hiddenInput.value = clientId;
        hiddenInput.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (searchInput) searchInput.value = clientId ? clientName : (searchInput.placeholder.includes('General') ? 'General / Business (no client)' : '');
    if (resultsContainer) resultsContainer.style.display = 'none';
};

// Global Click-Outside Dismiss
// 🐛 FIX: this was querying `[id$="-results"]` site-wide — matching ANY
// element whose id happens to end in "-results", not just this picker's
// own dropdown. That included #resource-library-results (the whole
// resources page's results grid) and #global-search-results, so clicking
// literally anywhere outside a picker — any button, a view-toggle, a
// resource card — silently set display:none on the resources grid. Scoped
// to just the dropdown results that actually belong to a
// .searchable-client-picker-wrapper instance.
document.addEventListener('click', function(e) {
    if (!e.target.closest('.searchable-client-picker-wrapper')) {
        document.querySelectorAll('.searchable-client-picker-wrapper [id$="-results"]').forEach(el => el.style.display = 'none');
    }
});

// ---- bridge: keep every not-yet-extracted OL.* / window.* call working ----
window.db = db;
window.state = state;
window.getActiveClient = getActiveClient;
window.getBusinessScopedClients = getBusinessScopedClients;
window.markClientDirty = markClientDirty;

Object.assign(window.OL, {
    getBusinessScopedClients,
    getPortfolioClients,
    getCurrentUserName,
    markClientDirty,
    state, persist, sync, loadFullClient, hydrateClientBlobs, switchClient, updateAndSync,
    exportMasterBackup, importMasterBackup, convertTaskToResource: OL.convertTaskToResource,
  convertTaskToRequirement: OL.convertTaskToRequirement
});
