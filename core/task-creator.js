//======================= CORE / WHO CREATED A TASK =======================//
// task.createdBy already says HOW some tasks were made ('maintenance', 'testing', 'request-window', ...) and other
// code depends on it, so the person's name is kept separately in task.createdByName.

// Made by the app's own rules, never by the person whose tab happened to run them.
const AUTOMATIC = {
    automation: 'automation', blueprint: 'blueprint', maintenance: 'maintenance rules', followup: 'follow-up rules',
    'drafting-followup': 'working round follow-up', testing: 'testing', conclusion: 'review and wrap-up rules',
    'lead-rules': 'lead rules', 'zoom-sync': 'Zoom sync',
};
export function automaticSource(task) {
    if (AUTOMATIC[task.createdBy]) return AUTOMATIC[task.createdBy];
    if (task.recurrencePrevId) return 'repeating task';
    if (task.source === 'zoom_summary') return 'Zoom sync';
    if (task.meetingSummaryEventId) return 'meeting follow-through';
    return '';
}

// Called just before a project is saved. A task that is not in the copy last read from (or saved to) the database was
// made in this tab; if a person made it (during this session), their name and the time are recorded on it.
export function stampNewTasks(tasks, savedIds, who, now, sessionStart) {
    (tasks || []).forEach((t) => {
        if (!t || savedIds.has(String(t.id)) || t.createdByName || automaticSource(t)) return;
        if (t.createdAt && String(t.createdAt) < sessionStart) return;   // an older task being brought back
        if (!t.createdAt) t.createdAt = now;
        t.createdByName = who;
    });
}

export function creatorLabel(task) {
    if (task.createdByName) return task.createdByName;
    const auto = automaticSource(task);
    return auto ? `Automatic (${auto})` : 'Not recorded';
}
