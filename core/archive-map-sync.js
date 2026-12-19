//======================= CORE / ARCHIVED RESOURCES LEAVE THE FLOW MAP =======================//
// An archived project resource does not belong on the flow map. Whenever the app saves (persist()), every
// workflow's resourceIds loses any resource that is archived (isArchived or archived). This covers every way a
// resource gets archived: the Archive buttons, bulk archive, merging, the external-sync auto-archive and the
// zap-notification webhook. Unarchiving does not put it back; place it on the map again by hand.
// A project that is not open is cleaned the next time it is saved; the flow map itself also hides archived
// resources, so nothing archived shows in the meantime.
import { state, markClientDirty } from './data.js';

const isArchivedRes = (r) => !!r && (r.isArchived === true || r.archived === true);

// Edits one project's data in place. Returns how many placements were removed.
export function removeArchivedFromWorkflows(pd) {
    if (!pd || !Array.isArray(pd.workflows)) return 0;
    const archived = new Set((Array.isArray(pd.localResources) ? pd.localResources : []).filter(isArchivedRes).map((r) => String(r.id)));
    if (!archived.size) return 0;
    let removed = 0;
    pd.workflows.forEach((w) => {
        const ids = Array.isArray(w && w.resourceIds) ? w.resourceIds : [];
        const next = ids.filter((id) => !archived.has(String(id)));
        if (next.length !== ids.length) { removed += ids.length - next.length; w.resourceIds = next; }
    });
    return removed;
}

// The open project plus any project queued as dirty (the same set the save sends).
export function sweepArchivedFromFlowMap() {
    const ids = new Set([state.activeClientId, ...(state.dirtyClientIds || [])].filter(Boolean));
    let total = 0;
    ids.forEach((id) => {
        const n = removeArchivedFromWorkflows(state.clients?.[id]?.projectData);
        if (n) { total += n; markClientDirty(id); }
    });
    return total;
}
