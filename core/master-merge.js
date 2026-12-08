// Record-level merge for the shared master row, so two people editing at once do not erase each other's work.
// The master row stores whole lists (apps, functions, ...). Saving a list used to replace the stored copy with this tab's
// copy, so a tab holding older data wiped out other people's newer edits. Now every save is a three-way merge:
//   baseline = what the database held when this tab last read or wrote it
//   mine     = this tab's current copy
//   live     = what the database holds right now
// A record (or a single field of a record) this tab changed since the baseline wins; everything else comes from live.

// database column -> key on state.master
export const MERGE_FIELDS = {
    apps: 'apps',
    functions: 'functions',
    resource_types: 'resourceTypes',
    datapoints: 'datapoints',
    task_blueprints: 'taskBlueprints',
    how_to_library: 'howToLibrary',
    analyses: 'analyses',
    sops: 'sops',
    automation_rules: 'automationRules',
};

const J = (v) => JSON.stringify(v === undefined ? null : v);
const hasIds = (list) => Array.isArray(list) && list.every((x) => x && typeof x === 'object' && x.id !== undefined && x.id !== null);

// id -> JSON text of each record, for one list
export function baselineOf(list) {
    const m = new Map();
    (Array.isArray(list) ? list : []).forEach((x) => { if (x && x.id !== undefined && x.id !== null) m.set(String(x.id), J(x)); });
    return m;
}

function mergeRecord(baseJson, mine, live) {
    const base = baseJson ? JSON.parse(baseJson) : {};
    const out = {};
    new Set([...Object.keys(live), ...Object.keys(mine), ...Object.keys(base)]).forEach((k) => {
        const mineChanged = J(mine[k]) !== J(base[k]);
        const src = mineChanged ? mine : live;
        if (src[k] !== undefined) out[k] = src[k];
    });
    return out;
}

// Returns the merged list. When a list cannot be merged safely (records without ids) this tab's copy is returned unchanged.
export function mergeList(baseMap, mine, live) {
    if (!Array.isArray(mine)) return live;
    if (!Array.isArray(live)) return mine;
    if (!hasIds(mine) || !hasIds(live)) return mine;
    if (!baseMap) baseMap = new Map();   // no baseline: whatever differs from the database counts as this tab's change
    const mineById = new Map(mine.map((x) => [String(x.id), x]));
    const out = [];
    const seen = new Set();
    live.forEach((l) => {
        const id = String(l.id);
        seen.add(id);
        const m = mineById.get(id);
        const bj = baseMap.get(id);
        if (m) {
            out.push(bj === undefined && !baseMap.size ? m : mergeRecord(bj, m, l));
        } else if (bj === undefined) {
            out.push(l);                      // added by someone else
        } else if (J(l) !== bj) {
            out.push(l);                      // I removed it, but someone changed it since: keep their version
        }                                     // otherwise I removed it and nobody else touched it: stays removed
    });
    mine.forEach((m) => {
        const id = String(m.id);
        if (seen.has(id)) return;
        const bj = baseMap.get(id);
        if (bj === undefined || J(m) !== bj) out.push(m);   // added by me, or changed by me after someone else removed it
    });
    return out;
}
