//======================= CORE / ARCHIVED RESOURCES LEAVE THE FLOW MAP =======================//
// An archived project resource does not belong on the flow map. Whenever the app saves (persist()), every
// workflow's resourceIds loses any resource that is archived (isArchived or archived), and the resource remembers
// which workflows (and where in them) it was in. Unarchive it and the next save puts it back in those workflows.
// This covers every way a resource gets archived or unarchived: the Archive buttons, bulk archive, merging, the
// external-sync auto-archive and the zap-notification webhook.
// A project that is not open is cleaned the next time it is saved; the flow map itself also hides archived
// resources, so nothing archived shows in the meantime.
import { state, markClientDirty } from './data.js';

const isArchivedRes = (r) => !!r && (r.isArchived === true || r.archived === true);

// Edits one project's data in place. Returns how many placements were taken off the map and how many were put back.
//  - Archived resource: each workflow it sat in is remembered on the resource (archivedMapPlaces: [{ wf, index }]) and it is taken off.
//    A resource that is already off the map keeps what it remembered.
//  - Unarchived resource that remembers places: it goes back into each of those workflows, at its old position, if the
//    workflow still exists and does not already hold it. The memory is then cleared.
export function syncArchivedWithFlowMap(pd) {
    const out = { removed: 0, restored: 0 };
    if (!pd || !Array.isArray(pd.workflows) || !Array.isArray(pd.localResources)) return out;
    const wfById = new Map(pd.workflows.filter((w) => w && w.id !== undefined).map((w) => [String(w.id), w]));
    pd.localResources.forEach((res) => {
        if (!res || res.id === undefined) return;
        const rid = String(res.id);
        if (isArchivedRes(res)) {
            const places = [];
            pd.workflows.forEach((w) => {
                const ids = Array.isArray(w && w.resourceIds) ? w.resourceIds : [];
                const i = ids.findIndex((x) => String(x) === rid);
                if (i === -1) return;
                places.push({ wf: String(w.id), index: i });
                w.resourceIds = ids.filter((x) => String(x) !== rid);
                out.removed++;
            });
            if (places.length) res.archivedMapPlaces = places;
        } else if (Array.isArray(res.archivedMapPlaces)) {
            res.archivedMapPlaces.forEach((pl) => {
                const w = wfById.get(String(pl && pl.wf));
                if (!w) return;
                const ids = Array.isArray(w.resourceIds) ? w.resourceIds.slice() : [];
                if (ids.some((x) => String(x) === rid)) return;
                const at = Number.isInteger(pl.index) ? Math.min(Math.max(pl.index, 0), ids.length) : ids.length;
                ids.splice(at, 0, res.id);
                w.resourceIds = ids;
                out.restored++;
            });
            delete res.archivedMapPlaces;
        }
    });
    return out;
}

// The open project plus any project queued as dirty (the same set the save sends).
export function sweepArchivedFromFlowMap() {
    const ids = new Set([state.activeClientId, ...(state.dirtyClientIds || [])].filter(Boolean));
    let total = 0;
    ids.forEach((id) => {
        const r = syncArchivedWithFlowMap(state.clients?.[id]?.projectData);
        if (r.removed || r.restored) { total += r.removed + r.restored; markClientDirty(id); }
    });
    return total;
}
