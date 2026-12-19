// ================= 🤖 AUTOMATION ENGINE + BUILDER =================
// Generic trigger -> condition(s) -> action rule engine.
//
// Rule shape (stored in state.master.automationRules):
// {
//   id, name, enabled: true,
//   trigger: 'task_status_change' | 'scoping_status_change' | 'scoping_sheet_status_change',
//   conditions: [ { field, op: 'equals'|'not_equals', value } ],  // AND'd
//   action: {
//     type: 'create_task',
//     titleTemplate: 'Implementation: {resourceName}',
//     assignee: 'Sphynx Task',
//     status: 'Pending Sphynx Action',
//     dueInDays: null | number,
//     asSubtask: false
//   }
// }
//
// Context fields available to conditions/templates, by trigger:
//   task_status_change:    newStatus, previousStatus, assignee, title, resourceName
//   scoping_status_change:  field, newValue, previousValue, status, party, resourceName
//   scoping_sheet_status_change: sheetStatus, previousSheetStatus
//
// RETIRED: 'scoping_request_activated' no longer fires here — a request
// activating now goes through the activation-review screen and
// core/activation.js's commitActivationPlan (see OL.commitRequestActivation
// below) instead of automation rules. Any existing rule still configured
// with this trigger (including ones installed by installStarterRequestSops)
// is now dead — it will never match again. See BUILD_NOTES.

import { esc, uid, state, updateAndSync, persist, db } from '../../core/data.js';
import { SHEET_STATUSES, getRequestTypes, listNewActivations } from '../../core/requests.js';
import { commitActivationPlan, recordAskTemplateOverrides, DEFAULT_ASK_TEMPLATES } from '../../core/activation.js';
import './meeting-summary.js';   // registers the meeting summary email feature
import './ol-settings-panel.js'; // Templates & settings tab

const TASK_STATUS_FIELDS = [
    { key: 'newStatus', label: 'New Status' },
    { key: 'previousStatus', label: 'Previous Status' },
    { key: 'assignee', label: 'Assignee' }
];

const SCOPING_STATUS_FIELDS = [
    { key: 'field', label: 'Field Changed (status / party)' },
    { key: 'newValue', label: 'New Value' },
    { key: 'previousValue', label: 'Previous Value' },
    { key: 'status', label: 'Line Item Status' },
    { key: 'party', label: 'Billable Party' }
];

const SHEET_STATUS_FIELDS = [
    { key: 'sheetStatus', label: 'New Scoping Sheet Status' },
    { key: 'previousSheetStatus', label: 'Previous Scoping Sheet Status' }
];

const REQUEST_ACTIVATED_FIELDS = [
    { key: 'requestType', label: 'Request Type' },
    { key: 'requestTitle', label: 'Request Title' },
    { key: 'round', label: 'Round' }
];

const EMAIL_SENT_FIELDS = [
    { key: 'emailSubject', label: 'Email Subject' },
    { key: 'emailNewText', label: 'Email Body (new text only, quoted replies removed)' },
    { key: 'emailBody', label: 'Email Body (everything, including quoted replies)' },
    { key: 'emailFrom', label: 'Sent From' },
    { key: 'emailTo', label: 'Sent To (To / Cc)' }
];

const CALENDAR_EVENT_FIELDS = [
    { key: 'eventTitle', label: 'Event Title' }
];

OL.getAutomationConditionFields = function(trigger) {
    if (trigger === 'scoping_request_activated') return REQUEST_ACTIVATED_FIELDS;
    if (trigger === 'scoping_sheet_status_change') return SHEET_STATUS_FIELDS;
    if (trigger === 'scoping_status_change') return SCOPING_STATUS_FIELDS;
    if (trigger === 'calendar_event_synced') return CALENDAR_EVENT_FIELDS;
    if (trigger === 'email_sent') return EMAIL_SENT_FIELDS;
    return TASK_STATUS_FIELDS;
};

// Fields whose value is a known, enumerable set get a dropdown instead of
// free text — mainly status fields (pulled from the real status pipeline)
// and assignee. Everything else (responsibleParty, arbitrary field names)
// stays free text since it isn't reliably enumerable at the master level.
OL.getAutomationConditionValueOptions = function(field) {
    if (field === 'requestType') return getRequestTypes().map(t => t.key);
    if (['sheetStatus', 'previousSheetStatus'].includes(field)) return SHEET_STATUSES;
    if (['newStatus', 'previousStatus', 'status'].includes(field)) {
        return (OL.getSystemStatuses ? OL.getSystemStatuses() : []).map(s => s.name);
    }
    if (field === 'assignee') {
        const opts = ['Sphynx Task', 'Client Task'];
        (state.master?.sphynxTeam || []).forEach(m => opts.push(m.name));
        (OL.thirdPartyAssignees || []).forEach(tp => opts.push(tp));
        return opts;
    }
    return null; // signals free text
};

OL.renderAutomationConditionValueControl = function(field, currentValue) {
    const options = OL.getAutomationConditionValueOptions(field);
    if (options) {
        return `<select class="modal-input tiny cond-value">
            <option value="">Select...</option>
            ${options.map(v => `<option value="${esc(v)}" ${currentValue === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}
        </select>`;
    }
    return `<input type="text" class="modal-input tiny cond-value" placeholder="value" value="${esc(currentValue || '')}">`;
};

// Fired when a condition row's field selector changes — swaps the value
// cell between a dropdown and free text as appropriate for the new field.
OL.onAutomationConditionFieldChange = function(selectEl) {
    const row = selectEl.closest('.automation-condition-row');
    const valueCell = row?.querySelector('.cond-value-cell');
    if (valueCell) valueCell.innerHTML = OL.renderAutomationConditionValueControl(selectEl.value, '');
};

// ---- ENGINE: called from the hook points in tasks.js / scoping.js ----
// IMPORTANT: this must be called from *inside* an updateAndSync mutationFn
// so any tasks it creates are captured in the same dirty/persist cycle.
OL.runAutomationRules = function(triggerType, ctx, opts = {}) {
    const rules = (state.master.automationRules || []).filter(r => r.enabled && r.trigger === triggerType);
    const failures = [];

    rules.forEach(rule => {
        const conditions = rule.conditions || [];
        const matches = conditions.every(c => {
            const actual = ctx[c.field];
            const actualStr = (actual === undefined || actual === null) ? '' : String(actual);
            const expected = String(c.value ?? '');
            if (c.op === 'not_equals') return actualStr !== expected;
            if (c.op === 'contains') return actualStr.toLowerCase().includes(expected.toLowerCase());
            if (c.op === 'not_contains') return !actualStr.toLowerCase().includes(expected.toLowerCase());
            if (c.op === 'contains_any') {
                const words = expected.split(',').map(w => w.trim().toLowerCase()).filter(Boolean);
                return words.some(w => actualStr.toLowerCase().includes(w));
            }
            return actualStr === expected;
        });

        if (matches) {
            try {
                OL.executeAutomationAction(rule, ctx);
            } catch (e) {
                console.error(`🤖 Automation "${rule.name}" failed to run:`, e);
                failures.push(`"${rule.name}": ${e.message || e}`);
            }
        }
    });
    // Callers that must not report false success (the sent-email runner) ask for failures to be thrown.
    if (opts.throwOnError && failures.length) throw new Error('Automation failed: ' + failures.join('; '));
};

OL.executeAutomationAction = function(rule, ctx) {
    const action = rule.action || {};
    const client = ctx.client;
    if (!client) return;
    if (!client.projectData) client.projectData = {};
    if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

    if (action.type === 'apply_blueprint') {
        const blueprint = (state.master.taskBlueprints || []).find(b => b.id === action.blueprintId);
        if (!blueprint) {
            console.warn(`🤖 Automation "${rule.name}" references a blueprint that no longer exists.`);
            return;
        }
        if (typeof OL.buildTaskFromBlueprint !== 'function') return;

        const newTask = OL.buildTaskFromBlueprint(blueprint, client, {
            resourceName: ctx.resourceName,
            title: ctx.title,
            asSubtask: action.asSubtask,
            task: ctx.task,
            dueInDaysOverride: (action.dueInDays === undefined || action.dueInDays === null || action.dueInDays === '') ? undefined : action.dueInDays,
            automationRuleId: rule.id,
            requestLineItemId: ctx.requestLineItemId
        });

        client.projectData.clientTasks.unshift(newTask);
        console.log(`🤖 Automation "${rule.name}" applied blueprint "${blueprint.title}" for ${client.meta?.name || client.id}`);
        return;
    }

    if (action.type === 'apply_sop') {
        const sop = (state.master.sops || []).find(s => s.id === action.sopId);
        if (!sop) {
            console.warn(`🤖 Automation "${rule.name}" references an SOP that no longer exists.`);
            return;
        }
        if (typeof OL.createTasksFromSop !== 'function') return;

        const itemCount = (typeof OL.resolveSopItems === 'function' ? OL.resolveSopItems(sop) : []).length;
        if (itemCount === 0) {
            console.warn(`🤖 Automation "${rule.name}" fired an empty SOP "${sop.name}" — nothing to create.`);
            return;
        }

        const createdTasks = OL.createTasksFromSop(sop, client, {
            resourceName: ctx.resourceName,
            title: ctx.title,
            asSubtask: action.asSubtask,
            task: ctx.task,
            dueInDaysOverride: (action.dueInDays === undefined || action.dueInDays === null || action.dueInDays === '') ? undefined : action.dueInDays,
            automationRuleId: rule.id,
            requestLineItemId: ctx.requestLineItemId
        });

        console.log(`🤖 Automation "${rule.name}" applied SOP "${sop.name}" (${createdTasks.length} tasks) for ${client.meta?.name || client.id}`);
        return;
    }

    if (action.type !== 'create_task' && action.type !== 'draft_reply') return;
    if (action.type === 'draft_reply' && !ctx.email) throw new Error('Draft reply needs a sent email, but none was passed.');

    const fill = (str) => String(str || '')
        .replace(/\{resourceName\}/g, ctx.resourceName || '')
        .replace(/\{taskTitle\}/g, ctx.title || '')
        .replace(/\{clientName\}/g, client.meta?.name || '')
        .replace(/\{eventTitle\}/g, ctx.eventTitle || '')
        .replace(/\{emailSubject\}/g, ctx.emailSubject || '')
        .replace(/\{recipient\}/g, ctx.emailTo || '')
        .replace(/\{sheetStatus\}/g, ctx.sheetStatus || '')
        .replace(/\{requestTitle\}/g, ctx.requestTitle || '');

    let dueDate = '';
    if (action.dueInDays !== undefined && action.dueInDays !== null && action.dueInDays !== '') {
        const d = new Date();
        d.setDate(d.getDate() + Number(action.dueInDays));
        dueDate = d.toISOString().slice(0, 10);
    }

    const assignee = action.assignee || 'Sphynx Task';
    const title = fill(action.titleTemplate) || 'Automated Task';
    const loggedHours = (action.logDurationAsHours && typeof ctx.durationHours === 'number') ? ctx.durationHours : 0;

    const newTask = {
        id: uid(),
        title,
        name: title,
        status: action.status || 'Pending Sphynx Action',
        assignee,
        dueDate,
        isClientTask: OL.computeIsClientTask(assignee),
        loggedHours,
        timeLog: loggedHours > 0 ? [{ id: 'tl-' + uid(), by: 'Automation', minutes: Math.round(loggedHours * 60), start: null, end: new Date().toISOString(), note: rule.name || '', source: 'automation' }] : [],
        parentTaskId: (action.asSubtask && ctx.task) ? ctx.task.id : null,
        requestLineItemId: ctx.requestLineItemId || undefined,
        createdBy: 'automation',
        replyDraft: action.type === 'draft_reply' ? OL.buildIntroReplyDraft(ctx.email, action.replyTemplate || OL.DEFAULT_INTRO_REPLY_TEMPLATE) : undefined,
        automationRuleId: rule.id,
        createdAt: new Date().toISOString()
    };

    client.projectData.clientTasks.unshift(newTask);
    console.log(`🤖 Automation "${rule.name}" created task "${title}" for ${client.meta?.name || client.id}`);
};

// ---- ACTIVATION: requests that just became active, awaiting review ----
// Called from persist() just before a client saves — same call site as
// before, but this no longer creates anything or stamps activatedAt. A
// request activating (round approved + Do Now, see core/requests.js
// listNewActivations) now surfaces for the activation-review screen instead
// of silently firing automation rules; task creation happens only once a
// human commits the plan, via OL.commitRequestActivation below.
//
// REPLACED: this used to auto-fire 'scoping_request_activated' automation
// rules (apply_blueprint / apply_sop / create_task) with zero review. That
// trigger no longer fires from here — see BUILD_NOTES for what that means
// for any automation rules already built on it.
OL.fireRequestActivations = function(client, masterResources) {
    const pending = listNewActivations(client, masterResources);
    return pending.length;   // count only, for a "N requests awaiting activation review" badge — nothing is created or stamped here anymore
};

// The list itself, for the activation-review screen / a badge to render from.
OL.pendingRequestActivations = function(client, masterResources) {
    return listNewActivations(client, masterResources);
};

// ---- ACTIVATION: commit a reviewed plan (called by the activation-review screen) ----
// plan = whatever core/activation.js's buildActivationPlan produced, after a human has
// edited it (toggled rows, added/removed asks). Creates the real tasks, stamps
// item.activatedAt so it never activates twice, and logs any SOP deviations for the
// periodic ask_templates review. Must run inside an updateAndSync mutationFn, same as
// every other function on this page that touches client.projectData.
OL.commitRequestActivation = function(client, item, plan, { requestType, resourceType, round } = {}) {
    if (!client || !item || item.activatedAt) return null;   // already activated — never fire twice
    if (!client.projectData) client.projectData = {};
    if (!client.projectData.clientTasks) client.projectData.clientTasks = [];

    const now = new Date().toISOString();
    const result = commitActivationPlan(plan, {
        requestId: item.id,
        requestType: requestType || item.requestType || 'build',
        resourceType,
        askTemplates: (state.master.askTemplates && state.master.askTemplates.length) ? state.master.askTemplates : DEFAULT_ASK_TEMPLATES,
        uid, now,
        clientTasks: client.projectData.clientTasks,
    });

    item.activatedAt = now;
    delete item.pendingTasks;   // the prepared tasks became real tasks above

    if (result.overrides.length) {
        if (!state.master.askTemplateOverrides) state.master.askTemplateOverrides = [];
        recordAskTemplateOverrides(state.master.askTemplateOverrides, result.overrides, {
            requestType: requestType || item.requestType || 'build', resourceType, requestId: item.id, uid, now,
        });
    }

    console.log(`✅ Activated "${item.name || item.id}" — ${result.createdTaskIds.length} task(s) created for ${client.meta?.name || client.id}`);
    return result;
};

// ---- STARTER SOPs: a draft set of steps per request type, editable afterwards ----
// Audit and Troubleshoot are folded into Revise, whose steps now cover both what they used to (diagnose/audit
// the issue as part of confirming the change, fix it, confirm/review with the client). Meeting isn't a request
// type any more — see core/requests.js.
const STARTER_REQUEST_SOPS = [
    { type: 'build',        label: 'Build',   steps: ['Confirm requirements', 'Build', 'Internal review', 'Deliver and hand off'] },
    { type: 'revision',     label: 'Revise',  steps: ['Diagnose or confirm the change', 'Make the change', 'Deliver and confirm with client'] },
    { type: 'training',     label: 'Training', steps: ['Prepare', 'Deliver session', 'Send recap'] }
];

OL.installStarterRequestSops = function() {
    // NOTE: this used to also install a 'scoping_request_activated' rule per
    // type, so the SOP applied itself automatically when a request went
    // live. That trigger is retired (see the header note) — request
    // activation now goes through core/activation.js's askTemplates and the
    // activation-review screen instead. This still seeds Task Templates and
    // SOPs, which remain useful to apply manually or from other triggers.
    if (!confirm('Install starter steps for each request type?\n\nThis adds Task Templates and one SOP per request type, which you can apply manually or wire to other automation triggers. Nothing existing is changed, and you can edit or delete all of it afterwards.')) return;

    const summary = { templates: 0, sops: 0 };
    updateAndSync(() => {
        if (!state.master.taskBlueprints) state.master.taskBlueprints = [];
        if (!state.master.sops) state.master.sops = [];
        const now = new Date().toISOString();

        STARTER_REQUEST_SOPS.forEach(def => {
            const items = def.steps.map(step => {
                const title = `${step}: {resourceName}`;
                let bp = state.master.taskBlueprints.find(b => b.title === title);
                if (!bp) {
                    bp = { id: uid(), title, description: '', defaultAssignee: 'Sphynx Task',
                           defaultStatus: 'Pending Sphynx Action', dueInDays: null, howToIds: [], createdAt: now };
                    state.master.taskBlueprints.push(bp);
                    summary.templates++;
                }
                return { blueprintId: bp.id, dueMode: 'default' };
            });

            const sopName = `Request: ${def.label}`;
            let sop = state.master.sops.find(x => x.name === sopName);
            if (!sop) {
                sop = { id: uid(), name: sopName, description: `Starter steps for a ${def.label.toLowerCase()} request`,
                        items, blueprintIds: items.map(i => i.blueprintId), createdAt: now };
                state.master.sops.push(sop);
                summary.sops++;
            }
        });
    });

    alert(`Installed ${summary.templates} Task Templates and ${summary.sops} SOPs.` +
          (summary.templates + summary.sops === 0 ? ' (They were already there.)' : ''));
    OL.renderAutomationBuilder();
};

// ---- BUILDER UI ----
OL.renderAutomationBuilder = function() {
    const main = document.getElementById("mainContent");
    if (!main) return;

    const rules = state.master.automationRules || [];
    const tab = OL.automationTab || 'tasks';
    const tabBtn = (key, label, icon) => `<button class="btn small ${tab === key ? 'primary' : 'soft'}" onclick="OL.automationTab='${key}'; OL.renderAutomationBuilder();" style="display:inline-flex; align-items:center; gap:6px;"><i data-lucide="${icon}" style="width:13px;height:13px;"></i> ${label}</button>`;

    if (tab === 'settings') {
        main.innerHTML = `
            <div class="section-header" style="display:flex; justify-content:space-between; align-items:center;">
                <div>
                    <h2><i data-lucide="settings" style="width:22px;height:22px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Templates &amp; settings</h2>
                    <div class="small muted">The wording and numbers behind the automatic emails, follow-ups and scheduling.</div>
                </div>
            </div>
            <div style="display:flex; gap:6px; margin:12px 0;">${tabBtn('tasks', 'Task rules', 'list-checks')}${tabBtn('billable', 'Billable rules', 'badge-dollar-sign')}${tabBtn('settings', 'Templates & settings', 'settings')}</div>
            ${OL.renderOlSettingsPanel()}`;
        if (window.lucide) lucide.createIcons();
        return;
    }

    if (tab === 'billable') {
        main.innerHTML = `
            <div class="section-header" style="display:flex; justify-content:space-between; align-items:center;">
                <div>
                    <h2><i data-lucide="zap" style="width:22px;height:22px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Automations</h2>
                    <div class="small muted">Rules that decide which time is billable.</div>
                </div>
            </div>
            <div style="display:flex; gap:6px; margin-top:12px;">${tabBtn('tasks', 'Task rules', 'list-checks')}${tabBtn('billable', 'Billable rules', 'badge-dollar-sign')}${tabBtn('settings', 'Templates & settings', 'settings')}</div>
            ${OL.renderBillableRulesPanel ? OL.renderBillableRulesPanel() : ''}`;
        if (window.lucide) lucide.createIcons();
        return;
    }

    main.innerHTML = `
        <div style="display:flex; gap:6px; margin-bottom:12px;">${tabBtn('tasks', 'Task rules', 'list-checks')}${tabBtn('billable', 'Billable rules', 'badge-dollar-sign')}${tabBtn('settings', 'Templates & settings', 'settings')}</div>
        <div class="section-header" style="display:flex; justify-content:space-between; align-items:center;">
            <div>
                <h2><i data-lucide="zap" style="width:22px;height:22px;vertical-align:sub;margin-right:8px;color:var(--accent);"></i>Automation Rules</h2>
                <div class="small muted">When something happens, automatically create a follow-up task.</div>
            </div>
            <div style="display:flex; gap:8px;">
                <button class="btn small soft" onclick="OL.openTestTemplates()" title="The steps a tester works through for each kind of request">
                    Test templates
                </button>
                <button class="btn small soft" onclick="OL.openAssigneeDefaults()" title="Default implementation-task assignee per request type, suggested when reviewing an activation">
                    Assignee defaults
                </button>
                <button class="btn small soft" onclick="OL.installStarterRequestSops()" title="Adds a draft set of steps for each request type">
                    Install starter SOPs
                </button>
                <button class="btn small primary" onclick="OL.openAutomationRuleModal()" style="display:flex; align-items:center; gap:6px;">
                    <i data-lucide="plus" style="width:14px;height:14px;"></i> New Rule
                </button>
            </div>
        </div>

        <div style="display:flex; flex-direction:column; gap:10px; margin-top:16px;">
            ${rules.length === 0 ? `
                <div class="card" style="padding:24px; text-align:center;">
                    <p class="muted small">No automation rules yet. Click "New Rule" to create one — e.g. "When a scoping item is set to Do Now + Sphynx, create an Implementation task."</p>
                </div>
            ` : rules.map(rule => `
                <div class="card" style="padding:14px 16px; display:flex; justify-content:space-between; align-items:center; gap:12px;">
                    <div style="flex:1; min-width:0;">
                        <div style="display:flex; align-items:center; gap:8px;">
                            <span class="pill tiny ${rule.enabled ? 'accent' : 'soft'}">${rule.enabled ? 'ON' : 'OFF'}</span>
                            <strong style="font-size:13px;">${esc(rule.name || 'Untitled Rule')}</strong>
                        </div>
                        <div class="tiny muted" style="margin-top:4px;">
                            When <b>${rule.trigger === 'scoping_request_activated' ? 'a request becomes active (retired — no longer fires)' : rule.trigger === 'scoping_sheet_status_change' ? 'the scoping sheet status changes' : (rule.trigger === 'scoping_status_change' ? 'a scoping item changes' : (rule.trigger === 'calendar_event_synced' ? 'a calendar event syncs' : (rule.trigger === 'email_sent' ? 'an email you sent is linked to this project' : 'a task status changes')))}</b>
                            ${(rule.conditions || []).length ? ' and ' + rule.conditions.map(c => `<code>${esc(c.field)} ${c.op === 'not_equals' ? '≠' : (c.op === 'contains' ? 'contains' : '=')} ${esc(c.value)}</code>`).join(' and ') : ''}
                            → ${rule.action?.type === 'apply_blueprint'
                                ? `apply blueprint <code>${esc((state.master.taskBlueprints || []).find(b => b.id === rule.action.blueprintId)?.title || '(deleted blueprint)')}</code>`
                                : rule.action?.type === 'apply_sop'
                                    ? `apply SOP <code>${esc((state.master.sops || []).find(s => s.id === rule.action.sopId)?.name || '(deleted SOP)')}</code>`
                                    : `create task <code>${esc(rule.action?.titleTemplate || '')}</code>`}
                            ${rule.action?.asSubtask ? ' <span class="tiny">(as sub-task)</span>' : ''}
                        </div>
                    </div>
                    <div style="display:flex; gap:6px; flex-shrink:0;">
                        <button class="btn tiny soft" onclick="OL.toggleAutomationRule('${rule.id}')">${rule.enabled ? 'Disable' : 'Enable'}</button>
                        <button class="btn tiny soft" onclick="OL.openAutomationRuleModal('${rule.id}')">Edit</button>
                        <button class="btn tiny" style="background:#ef4444;color:white;" onclick="OL.deleteAutomationRule('${rule.id}')">Delete</button>
                    </div>
                </div>
            `).join('')}
        </div>
    `;
    if (window.lucide) lucide.createIcons();
};

OL.openAutomationRuleModal = function(ruleId) {
    const rules = state.master.automationRules || [];
    const rule = ruleId ? rules.find(r => r.id === ruleId) : null;

    const trigger = rule?.trigger || 'task_status_change';
    const conditions = rule?.conditions || [];
    const action = rule?.action || { type: 'create_task', titleTemplate: '', assignee: 'Sphynx Task', status: 'Pending Sphynx Action', dueInDays: '', asSubtask: false };

    const fieldOptions = (selectedField, trig) => OL.getAutomationConditionFields(trig).map(f =>
        `<option value="${f.key}" ${selectedField === f.key ? 'selected' : ''}>${f.label}</option>`
    ).join('');

    const conditionRowHtml = (c = { field: '', op: 'equals', value: '' }, idx) => `
        <div class="automation-condition-row" data-idx="${idx}" style="display:grid; grid-template-columns: 1fr 190px 1fr auto; gap:6px; margin-bottom:6px; align-items:center;">
            <select class="modal-input tiny cond-field" onchange="OL.onAutomationConditionFieldChange(this)">${fieldOptions(c.field, trigger)}</select>
            <select class="modal-input tiny cond-op">
                <option value="equals" ${(!c.op || c.op === 'equals') ? 'selected' : ''}>is</option>
                <option value="not_equals" ${c.op === 'not_equals' ? 'selected' : ''}>is not</option>
                <option value="contains" ${c.op === 'contains' ? 'selected' : ''}>contains</option>
                <option value="not_contains" ${c.op === 'not_contains' ? 'selected' : ''}>does not contain</option>
                <option value="contains_any" ${c.op === 'contains_any' ? 'selected' : ''}>contains any of (comma separated)</option>
            </select>
            <span class="cond-value-cell">${OL.renderAutomationConditionValueControl(c.field, c.value)}</span>
            <button type="button" class="btn tiny soft" onclick="this.closest('.automation-condition-row').remove()">✕</button>
        </div>
    `;

    const html = `
        <div class="modal-head">
            <div class="modal-title-text">${rule ? 'Edit' : 'New'} Automation Rule</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body">
            <label class="modal-section-label">Rule Name</label>
            <input type="text" id="auto-rule-name" class="modal-input" value="${esc(rule?.name || '')}" placeholder="e.g. Kick off implementation on Do Now + Sphynx">

            <label class="modal-section-label">Trigger</label>
            <select id="auto-rule-trigger" class="modal-input" onchange="OL.refreshAutomationConditionFields()">
                <option value="task_status_change" ${trigger === 'task_status_change' ? 'selected' : ''}>Task status changes</option>
                <option value="scoping_status_change" ${trigger === 'scoping_status_change' ? 'selected' : ''}>Scoping line item status/party changes</option>
                <option value="scoping_sheet_status_change" ${trigger === 'scoping_sheet_status_change' ? 'selected' : ''}>Scoping sheet status changes</option>
                <option value="scoping_request_activated" disabled ${trigger === 'scoping_request_activated' ? 'selected' : ''}>A request becomes active — retired, no longer fires</option>
                <option value="calendar_event_synced" ${trigger === 'calendar_event_synced' ? 'selected' : ''}>Calendar event syncs</option>
                <option value="email_sent" ${trigger === 'email_sent' ? 'selected' : ''}>Email sent (matched to a project)</option>
            </select>

            <label class="modal-section-label">Conditions (all must match)</label>
            <div id="auto-rule-conditions">
                ${conditions.length ? conditions.map((c, i) => conditionRowHtml(c, i)).join('') : conditionRowHtml(undefined, 0)}
            </div>
            <button type="button" class="btn tiny soft" onclick="OL.addAutomationConditionRow()">+ Add Condition</button>

            <label class="modal-section-label" style="margin-top:16px;">Action</label>
            <div class="card-section">
                <label class="tiny muted uppercase bold">Action Type</label>
                <select id="auto-action-type" class="modal-input tiny" style="margin-bottom:10px;" onchange="OL.refreshAutomationActionFields()">
                    <option value="create_task" ${!action.type || action.type === 'create_task' ? 'selected' : ''}>Create a freeform task</option>
                    <option value="apply_blueprint" ${action.type === 'apply_blueprint' ? 'selected' : ''}>Apply a Master Task blueprint</option>
                    <option value="apply_sop" ${action.type === 'apply_sop' ? 'selected' : ''}>Apply an SOP (multiple blueprints)</option>
                    <option value="draft_reply" ${action.type === 'draft_reply' ? 'selected' : ''}>Draft a reply to the sent email (email triggers only)</option>
                </select>

                <div id="auto-action-reply" style="${action.type === 'draft_reply' ? '' : 'display:none;'} margin-bottom:12px;">
                    <label class="tiny muted uppercase bold">Reply draft (use {salutation}, {referrerFirst}, {nextStep}, {firstName}, {lastName})</label>
                    <textarea id="auto-action-reply-template" class="modal-input" rows="9" style="width:100%; margin-bottom:6px; font-size:12px;">${esc(action.replyTemplate || OL.DEFAULT_INTRO_REPLY_TEMPLATE)}</textarea>
                    <div class="tiny muted">Creates a task on the project with the reply ready to review and send. Nothing is sent automatically. The draft is addressed to the people you sent to (your own team addresses removed), copies the referrer, and replies in the same thread. {nextStep} says what the person still needs to do, based on whether your email mentioned the questionnaire or the intro call.</div>
                </div>

                <div id="auto-action-freeform" style="${action.type === 'apply_blueprint' || action.type === 'apply_sop' ? 'display:none;' : ''}">
                    <label class="tiny muted uppercase bold">Title (use {resourceName}, {taskTitle}, {clientName}, {eventTitle}, {sheetStatus}, {requestTitle})</label>
                    <input type="text" id="auto-action-title" class="modal-input tiny" value="${esc(action.titleTemplate || '')}" placeholder="Implementation: {resourceName}" style="margin-bottom:8px;">

                    <div style="display:grid; grid-template-columns: 1fr 1fr 1fr; gap:8px;">
                        <div>
                            <label class="tiny muted uppercase bold">Assignee</label>
                            <select id="auto-action-assignee" class="modal-input tiny">
                                <option value="Sphynx Task" ${(!action.assignee || action.assignee === 'Sphynx Task') ? 'selected' : ''}>Sphynx Task</option>
                                <option value="Client Task" ${action.assignee === 'Client Task' ? 'selected' : ''}>Client Task</option>
                                ${(state.master?.sphynxTeam || []).length ? `
                                    <optgroup label="Sphynx Team">
                                        ${state.master.sphynxTeam.map(m => `<option value="${esc(m.name)}" ${action.assignee === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
                                    </optgroup>
                                ` : ''}
                                <optgroup label="Vendors / 3rd Party">
                                    ${(OL.thirdPartyAssignees || []).map(tp => `<option value="${esc(tp)}" ${action.assignee === tp ? 'selected' : ''}>${esc(tp)}</option>`).join('')}
                                </optgroup>
                            </select>
                        </div>
                        <div>
                            <label class="tiny muted uppercase bold">Status</label>
                            <select id="auto-action-status" class="modal-input tiny">
                                ${(OL.getSystemStatuses ? OL.getSystemStatuses() : []).map(s => `<option value="${esc(s.name)}" ${(action.status === s.name || (!action.status && s.name === 'Pending Sphynx Action')) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="tiny muted uppercase bold">Due In (days)</label>
                            <input type="number" id="auto-action-due" class="modal-input tiny" value="${esc(action.dueInDays ?? '')}" placeholder="e.g. 3">
                        </div>
                    </div>

                    <label style="display:flex; align-items:center; gap:8px; font-size:11px; margin-top:10px; cursor:pointer;">
                        <input type="checkbox" id="auto-action-log-duration" ${action.logDurationAsHours ? 'checked' : ''}>
                        Log the calendar event's duration as time worked on this task (syncs to the client's timesheet — calendar triggers only)
                    </label>
                </div>

                <div id="auto-action-blueprint" style="${action.type === 'apply_blueprint' ? '' : 'display:none;'}">
                    <label class="tiny muted uppercase bold">Blueprint</label>
                    <select id="auto-action-blueprint-id" class="modal-input tiny" style="margin-bottom:8px;">
                        <option value="">Select a Master Task blueprint...</option>
                        ${(state.master.taskBlueprints || []).map(bp => `<option value="${bp.id}" ${action.blueprintId === bp.id ? 'selected' : ''}>${esc(bp.title)}</option>`).join('')}
                    </select>
                    <label class="tiny muted uppercase bold">Due In (days) — leave blank to use the blueprint's own default</label>
                    <input type="number" id="auto-action-blueprint-due" class="modal-input tiny" value="${esc(action.type === 'apply_blueprint' ? (action.dueInDays ?? '') : '')}" placeholder="optional override">
                </div>

                <div id="auto-action-sop" style="${action.type === 'apply_sop' ? '' : 'display:none;'}">
                    <label class="tiny muted uppercase bold">SOP</label>
                    <select id="auto-action-sop-id" class="modal-input tiny" style="margin-bottom:8px;">
                        <option value="">Select an SOP...</option>
                        ${(state.master.sops || []).map(sop => `<option value="${sop.id}" ${action.sopId === sop.id ? 'selected' : ''}>${esc(sop.name)} (${(sop.blueprintIds || []).length} tasks)</option>`).join('')}
                    </select>
                    <label class="tiny muted uppercase bold">Due In (days) override — applies to every task in the SOP; leave blank to use each blueprint's own default</label>
                    <input type="number" id="auto-action-sop-due" class="modal-input tiny" value="${esc(action.type === 'apply_sop' ? (action.dueInDays ?? '') : '')}" placeholder="optional override">
                </div>

                <label style="display:flex; align-items:center; gap:8px; font-size:11px; margin-top:10px; cursor:pointer;">
                    <input type="checkbox" id="auto-action-subtask" ${action.asSubtask ? 'checked' : ''}>
                    Create as a sub-task nested under the task that triggered this rule (task triggers only)
                </label>
            </div>

            <label style="display:flex; align-items:center; gap:8px; font-size:12px; margin-top:14px; cursor:pointer;">
                <input type="checkbox" id="auto-rule-enabled" ${rule?.enabled !== false ? 'checked' : ''}>
                Rule enabled
            </label>

            <div style="display:flex; justify-content:flex-end; gap:10px; margin-top:20px;">
                <button class="btn soft" onclick="OL.closeModal()">Cancel</button>
                <button class="btn primary" onclick="OL.saveAutomationRule('${rule?.id || ''}')">Save Rule</button>
            </div>
        </div>
    `;
    openModal(html);
    window._automationRuleTrigger = trigger;
};

OL.addAutomationConditionRow = function() {
    const container = document.getElementById('auto-rule-conditions');
    if (!container) return;
    const idx = container.children.length;
    const trigger = document.getElementById('auto-rule-trigger')?.value || 'task_status_change';
    const wrapper = document.createElement('div');
    wrapper.innerHTML = `
        <div class="automation-condition-row" data-idx="${idx}" style="display:grid; grid-template-columns: 1fr 90px 1fr auto; gap:6px; margin-bottom:6px; align-items:center;">
            <select class="modal-input tiny cond-field" onchange="OL.onAutomationConditionFieldChange(this)">${OL.getAutomationConditionFields(trigger).map(f => `<option value="${f.key}">${f.label}</option>`).join('')}</select>
            <select class="modal-input tiny cond-op">
                <option value="equals">is</option>
                <option value="not_equals">is not</option>
                <option value="contains">contains</option>
            </select>
            <span class="cond-value-cell">${OL.renderAutomationConditionValueControl('', '')}</span>
            <button type="button" class="btn tiny soft" onclick="this.closest('.automation-condition-row').remove()">✕</button>
        </div>
    `;
    container.appendChild(wrapper.firstElementChild);
};

OL.refreshAutomationConditionFields = function() {
    const trigger = document.getElementById('auto-rule-trigger')?.value || 'task_status_change';
    document.querySelectorAll('#auto-rule-conditions .automation-condition-row').forEach(row => {
        const sel = row.querySelector('.cond-field');
        if (!sel) return;
        const current = sel.value;
        sel.innerHTML = OL.getAutomationConditionFields(trigger).map(f => `<option value="${f.key}">${f.label}</option>`).join('');
        sel.value = current; // keep selection if the new trigger happens to share that field name
        OL.onAutomationConditionFieldChange(sel); // field set may differ per trigger — refresh the value control too
    });
};

OL.refreshAutomationActionFields = function() {
    const type = document.getElementById('auto-action-type')?.value || 'create_task';
    const freeformEl = document.getElementById('auto-action-freeform');
    const blueprintEl = document.getElementById('auto-action-blueprint');
    const sopEl = document.getElementById('auto-action-sop');
    if (freeformEl) freeformEl.style.display = (type === 'create_task' || type === 'draft_reply') ? '' : 'none';
    const replyEl = document.getElementById('auto-action-reply');
    if (replyEl) replyEl.style.display = type === 'draft_reply' ? '' : 'none';
    if (blueprintEl) blueprintEl.style.display = type === 'apply_blueprint' ? '' : 'none';
    if (sopEl) sopEl.style.display = type === 'apply_sop' ? '' : 'none';
};

OL.saveAutomationRule = function(ruleId) {
    const name = document.getElementById('auto-rule-name')?.value?.trim();
    const trigger = document.getElementById('auto-rule-trigger')?.value || 'task_status_change';
    const enabled = document.getElementById('auto-rule-enabled')?.checked !== false;

    if (!name) { alert('Give the rule a name first.'); return; }

    const conditions = Array.from(document.querySelectorAll('#auto-rule-conditions .automation-condition-row')).map(row => ({
        field: row.querySelector('.cond-field')?.value,
        op: row.querySelector('.cond-op')?.value || 'equals',
        value: row.querySelector('.cond-value')?.value || ''
    })).filter(c => c.field);

    const actionType = document.getElementById('auto-action-type')?.value || 'create_task';
    const asSubtask = !!document.getElementById('auto-action-subtask')?.checked;

    let action;
    if (actionType === 'apply_blueprint') {
        const blueprintId = document.getElementById('auto-action-blueprint-id')?.value || '';
        if (!blueprintId) { alert('Pick a Master Task blueprint for this action.'); return; }
        const dueRaw = document.getElementById('auto-action-blueprint-due')?.value;
        action = {
            type: 'apply_blueprint',
            blueprintId,
            dueInDays: dueRaw === '' || dueRaw === undefined ? null : Number(dueRaw),
            asSubtask
        };
    } else if (actionType === 'apply_sop') {
        const sopId = document.getElementById('auto-action-sop-id')?.value || '';
        if (!sopId) { alert('Pick an SOP for this action.'); return; }
        const dueRaw = document.getElementById('auto-action-sop-due')?.value;
        action = {
            type: 'apply_sop',
            sopId,
            dueInDays: dueRaw === '' || dueRaw === undefined ? null : Number(dueRaw),
            asSubtask
        };
    } else if (actionType === 'draft_reply' && trigger !== 'email_sent') {
        alert('"Draft a reply" only works with the "Email sent" trigger.'); return;
    } else {
        action = {
            type: actionType === 'draft_reply' ? 'draft_reply' : 'create_task',
            replyTemplate: actionType === 'draft_reply' ? (document.getElementById('auto-action-reply-template')?.value || '') : undefined,
            titleTemplate: document.getElementById('auto-action-title')?.value || '',
            assignee: document.getElementById('auto-action-assignee')?.value || 'Sphynx Task',
            status: document.getElementById('auto-action-status')?.value || 'Pending Sphynx Action',
            dueInDays: document.getElementById('auto-action-due')?.value === '' ? null : Number(document.getElementById('auto-action-due')?.value),
            asSubtask,
            logDurationAsHours: !!document.getElementById('auto-action-log-duration')?.checked
        };
    }

    updateAndSync(() => {
        if (!state.master.automationRules) state.master.automationRules = [];
        if (ruleId) {
            const existing = state.master.automationRules.find(r => r.id === ruleId);
            if (existing) {
                Object.assign(existing, { name, trigger, conditions, action, enabled });
            }
        } else {
            state.master.automationRules.push({
                id: uid(),
                name, trigger, conditions, action, enabled,
                createdAt: new Date().toISOString()
            });
        }
    });

    OL.closeModal();
    OL.renderAutomationBuilder();
};

OL.toggleAutomationRule = function(ruleId) {
    updateAndSync(() => {
        const rule = (state.master.automationRules || []).find(r => r.id === ruleId);
        if (rule) rule.enabled = !rule.enabled;
    });
    OL.renderAutomationBuilder();
};

OL.deleteAutomationRule = function(ruleId) {
    if (!confirm('Delete this automation rule? Tasks it already created will stay in place.')) return;
    updateAndSync(() => {
        state.master.automationRules = (state.master.automationRules || []).filter(r => r.id !== ruleId);
    });
    OL.renderAutomationBuilder();
};

// ---- ASSIGNEE DEFAULTS: assignee_by_type.sql-backed settings screen ----
// A flat { [requestType]: assigneeName } lookup, checked by
// core/activation.js's suggestAssignee before falling back to role-based
// assignment. One row per known request type (getRequestTypes), plus any
// extra keys already saved that aren't in that list (a since-removed or
// custom type) so editing never silently drops them.
OL.openAssigneeDefaults = function() {
    const known = getRequestTypes().map((t) => t.key);
    const saved = state.master.assigneeByType || {};
    const extraKeys = Object.keys(saved).filter((k) => !known.includes(k));
    const rows = [...known, ...extraKeys];
    const canSave = state.masterHasAssigneeByType !== false;

    const rowHtml = (key, label) => `
        <div class="ad-row" data-key="${esc(key)}" style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; align-items:center; margin-bottom:6px;">
            <span class="tiny">${esc(label || key)}</span>
            <input type="text" class="modal-input tiny ad-assignee" placeholder="No default — falls back to role" value="${esc(saved[key] || '')}">
        </div>`;

    window.openModal(`
        <div class="modal-head">
            <div class="modal-title-text">Assignee defaults</div>
            <div class="spacer"></div>
            <button class="btn small soft" onclick="OL.closeModal()">Close</button>
        </div>
        <div class="modal-body" style="max-width:520px; box-sizing:border-box;">
            <div class="tiny muted" style="margin-bottom:12px;">
                Who an implementation task is suggested to on the activation-review screen, by request type.
                Leave a row blank to fall back to role-based assignment instead.
                ${canSave ? '' : '<br><strong style="color:#ef4444;">These cannot be saved yet: run assignee_by_type.sql in Supabase, then reload.</strong>'}
            </div>
            <div id="ad-list">
                ${rows.map((key) => rowHtml(key, known.includes(key) ? getRequestTypes().find((t) => t.key === key)?.label : null)).join('')}
            </div>
            <div style="display:flex; justify-content:flex-end; margin-top:10px;">
                <button class="btn primary" ${canSave ? '' : 'disabled'} onclick="OL.saveAssigneeDefaults()">Save</button>
            </div>
        </div>`);
};

OL.saveAssigneeDefaults = function() {
    if (state.masterHasAssigneeByType === false) { alert('Run assignee_by_type.sql in Supabase first, then reload.'); return; }
    const next = {};
    document.querySelectorAll('#ad-list .ad-row').forEach((row) => {
        const key = row.getAttribute('data-key');
        const value = row.querySelector('.ad-assignee').value.trim();
        if (key && value) next[key] = value;
    });
    state.master.assigneeByType = next;
    persist();
    OL.closeModal();
};


window.OL = window.OL || {};
Object.assign(window.OL, {
    getAutomationConditionFields: OL.getAutomationConditionFields,
    runAutomationRules: OL.runAutomationRules,
    executeAutomationAction: OL.executeAutomationAction,
    renderAutomationBuilder: OL.renderAutomationBuilder,
    openAutomationRuleModal: OL.openAutomationRuleModal,
    addAutomationConditionRow: OL.addAutomationConditionRow,
    refreshAutomationConditionFields: OL.refreshAutomationConditionFields,
    saveAutomationRule: OL.saveAutomationRule,
    toggleAutomationRule: OL.toggleAutomationRule,
    deleteAutomationRule: OL.deleteAutomationRule,
    openAssigneeDefaults: OL.openAssigneeDefaults,
    saveAssigneeDefaults: OL.saveAssigneeDefaults
});


// ---- SENT EMAIL TRIGGER ----------------------------------------------------
// Runs the 'email_sent' rules once for each email YOU sent (Gmail SENT label)
// that has been matched to a project. The sync (get-gmail-messages) stores
// is_sent; this claims each pending message atomically (automations_run_at)
// so two open tabs or two people never fire the same email twice. Only mail
// from the last 7 days is considered, and every message found is claimed even
// when no rule exists, so a rule created later never replays old mail.
// Throws on any failure; a message whose project could not be loaded is
// released so the next run retries it.
OL.runSentEmailAutomations = async function() {
    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    const { data: pending, error: pendErr } = await db.from('gmail_messages')
        .select('id')
        .eq('is_sent', true).is('automations_run_at', null)
        .not('linked_client_id', 'is', null)
        .gte('date', since)
        .limit(50);
    if (pendErr) throw new Error('Could not check sent emails for automations: ' + pendErr.message);
    if (!pending?.length) return 0;

    const { data: claimed, error: claimErr } = await db.from('gmail_messages')
        .update({ automations_run_at: new Date().toISOString() })
        .in('id', pending.map(p => p.id)).is('automations_run_at', null)
        .select('id, thread_id, sender, subject, body, snippet, recipient_to, recipient_cc, linked_client_id');
    if (claimErr) throw new Error('Could not claim sent emails for automations: ' + claimErr.message);
    if (!claimed?.length) return 0;

    const hasRules = (state.master?.automationRules || []).some(r => r.enabled && r.trigger === 'email_sent');
    if (!hasRules) return 0;

    const errors = [];
    let fired = 0;
    for (const m of claimed) {
        try {
            const client = await OL.loadFullClient(m.linked_client_id);
            if (!client || client._metaOnly) throw new Error('project could not be loaded');
            let ruleError = null;
            await updateAndSync(() => {
                try {
                    OL.runAutomationRules('email_sent', {
                        client,
                        emailSubject: m.subject || '',
                        emailFrom: m.sender || '',
                        emailBody: m.body || m.snippet || '',
                        emailNewText: OL.stripQuotedEmailText(m.body || m.snippet || ''),
                        emailTo: [m.recipient_to, m.recipient_cc].filter(Boolean).join(', '),
                        title: m.subject || '',
                        resourceName: m.subject || '',
                        email: m
                    }, { throwOnError: true });
                } catch (e) { ruleError = e; }
            }, client.id);
            if (ruleError) throw ruleError;
            fired++;
        } catch (e) {
            errors.push(`${m.subject || m.id}: ${e.message || e}`);
            // Nothing ran for this message, so release it for the next attempt.
            if (/could not be loaded/.test(String(e.message))) {
                await db.from('gmail_messages').update({ automations_run_at: null }).eq('id', m.id);
            }
        }
    }
    if (errors.length) throw new Error('Sent-email automations: ' + errors.join(' | '));
    return fired;
};


// Returns only what the sender newly wrote: cuts everything from the first
// reply marker ("On <date> ... wrote:", "-----Original Message-----", a
// "From:/Sent:" header block, Outlook's "________") and drops any quoted
// ">" lines. A reply that merely sits under an earlier invite no longer
// matches that invite's wording; a reply that newly retypes it still does.
OL.stripQuotedEmailText = function(body) {
    const text = String(body || '').replace(/\r\n/g, '\n');
    const lines = text.split('\n');
    const out = [];
    for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        const t = l.trim();
        if (/^On .{5,200}wrote:\s*$/i.test(t)) break;
        if (/^On .{5,200}$/i.test(t) && /wrote:\s*$/i.test((lines[i + 1] || '').trim())) break;
        if (/^-{2,}\s*(original message|forwarded message)\s*-{2,}$/i.test(t)) break;
        if (/^_{10,}$/.test(t)) break;
        if (/^From:\s.+/i.test(t) && /^(Sent|Date):\s/i.test((lines[i + 1] || '').trim())) break;
        if (t.startsWith('>')) continue;
        out.push(l);
    }
    return out.join('\n').trim();
};


// ---- DRAFT A REPLY TO A SENT INTRO EMAIL -----------------------------------
// Ported from the Zap's Code step: pulls the salutation, To / Cc addresses,
// the referral partner and what the person still has to do out of the email
// you sent, and fills a reply template. Fixed while porting: "Hi" is matched
// as a whole word at the start of a line (it used to match inside any word);
// every non-team Cc is kept (only the last one used to survive); the Cc names
// are matched to their own addresses; the referrer typo is gone.
OL.DEFAULT_INTRO_REPLY_TEMPLATE = `Hi {salutation},

Thank you for reaching out, and thank you {referrerFirst} for the introduction.

When you're ready, please let me know once you've {nextStep}

I look forward to learning more about your practice.`;

OL.INTRO_QUESTIONNAIRE_URL = 'https://form.jotform.com/202160550895050';
OL.INTRO_CALL_URL = 'https://www.sphynxautomation.com/intro-call';

OL.parseEmailAddressList = function(header) {
    // Splits "Name <a@x.com>, b@y.com" on commas outside quotes/angle brackets.
    const parts = []; let cur = '', q = false, a = false;
    for (const ch of String(header || '')) {
        if (ch === '"') q = !q;
        else if (ch === '<' && !q) a = true;
        else if (ch === '>' && !q) a = false;
        if (ch === ',' && !q && !a) { parts.push(cur); cur = ''; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur);
    return parts.map(p => {
        const t = p.trim();
        const m = t.match(/^(.*?)<([^>]+)>\s*$/);
        const email = (m ? m[2] : t).trim();
        const name = m ? m[1].replace(/^["'\s]+|["'\s]+$/g, '').trim() : '';
        return { email, name: name && !name.includes('@') ? name : '' };
    }).filter(x => x.email.includes('@'));
};

OL.buildIntroReplyDraft = function(m, template) {
    const isTeam = (e) => /@sphynxautomation\.com$/i.test(e.email);
    const newText = OL.stripQuotedEmailText(m.body || m.snippet || '');
    const to = OL.parseEmailAddressList(m.recipient_to).filter(e => !isTeam(e));
    const cc = OL.parseEmailAddressList(m.recipient_cc).filter(e => !isTeam(e));
    if (!to.length) throw new Error(`Draft reply: no outside recipient found in the To line of "${m.subject || m.id}".`);

    // Salutation: the name after a line-leading "Hi " / "Hello " / "Dear " up to the comma.
    const sal = newText.match(/^\s*(?:hi|hello|dear)\s+([^,\n]{1,60}),/im);
    const salutation = (sal ? sal[1] : (to[0].name.split(' ')[0] || '')).trim();
    const lastName = to[0].name && salutation && to[0].name.startsWith(salutation) ? to[0].name.slice(salutation.length).trim() : '';

    // Referrer: a Cc'd outside person (first one's first name), else "Thanks, <Name>, for the introduction".
    let referrerFirst = '';
    if (cc.length) {
        referrerFirst = (cc[0].name || cc[0].email.split('@')[0]).split(' ')[0];
    } else {
        const r = newText.match(/thanks,?\s+([^,\n]{1,40}),\s*for the introduction/i);
        if (r) referrerFirst = r[1].trim();
    }
    if (!referrerFirst) throw new Error(`Draft reply: could not find the referral partner in "${m.subject || m.id}" (no Cc and no "for the introduction" line).`);

    // What the person still needs to do.
    const lower = newText.toLowerCase();
    let nextStep;
    if (lower.includes('preliminary questionnaire')) nextStep = `completed your Preliminary Questionnaire. <a href="${OL.INTRO_QUESTIONNAIRE_URL}">Here's the link again for your convenience</a>.`;
    else if (lower.includes('introductory call') || lower.includes('introductory meeting')) nextStep = `booked your introductory meeting. <a href="${OL.INTRO_CALL_URL}">Here's the link again for your convenience</a>.`;
    else throw new Error(`Draft reply: "${m.subject || m.id}" mentions neither the questionnaire nor the intro call.`);

    const fill = (str) => String(str)
        .replace(/\{salutation\}/g, salutation).replace(/\{firstName\}/g, salutation)
        .replace(/\{lastName\}/g, lastName).replace(/\{referrerFirst\}/g, referrerFirst)
        .replace(/\{nextStep\}/g, '\u0000NEXT\u0000');
    const escHtml = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const bodyHtml = escHtml(fill(template)).split('\u0000NEXT\u0000').join(nextStep).replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>');

    const subj = String(m.subject || '');
    return {
        to: to.map(x => x.email).join(', '),
        cc: cc.map(x => x.email).join(', '),
        subject: /^re:/i.test(subj) ? subj : `Re: ${subj}`,
        bodyHtml: `<p>${bodyHtml}</p>`,
        threadId: m.thread_id || null,
        replyToMessageId: m.id,
        salutation, lastName, referrerFirst,
        createdAt: new Date().toISOString()
    };
};

OL.openReplyDraft = function(clientId, taskId) {
    const t = (state.clients?.[clientId]?.projectData?.clientTasks || []).find(x => x.id === taskId);
    const d = t?.replyDraft;
    if (!d) throw new Error('This task has no reply draft.');
    OL.openComposeEmailModal({
        title: 'Reply draft', to: d.to, cc: d.cc, subject: d.subject, bodyHtml: d.bodyHtml,
        threadId: d.threadId, replyToMessageId: d.replyToMessageId,
        linked_client_id: clientId, linked_task_id: taskId,
        onSent: () => {
            updateAndSync(() => { t.replyDraft.sentAt = new Date().toISOString(); }, clientId);
            if (typeof OL.fetchLiveGmailMessages === 'function') OL.fetchLiveGmailMessages();
        }
    });
};
