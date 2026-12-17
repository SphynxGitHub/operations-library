// One-time bulk change of a resource type across the master vault and every project
// (e.g. "Email" -> "Email Template"). Admin only. Always run with { dryRun: true } first: it changes nothing and
// returns the counts. The real run loads every project in full, changes the type on each matching resource,
// then waits until every project has actually been saved; if any project has not saved it throws, never reports success.
import { state, loadFullClient, updateAndSync } from '../core/data.js';

const OL = window.OL = window.OL || {};
const keyOf = (name) => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '');
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

async function waitForSaves(timeoutMs = 120000) {
    const start = Date.now();
    for (;;) {
        const pending = window.saveTimeout || window._persistRetryTimer || state.persistInFlight
            || (state.dirtyClientIds && state.dirtyClientIds.size > 0);
        if (!pending) return;
        if (Date.now() - start > timeoutMs) throw new Error(`Some changes have not been saved yet (${[...(state.dirtyClientIds || [])].join(', ') || 'master library'}). Do not close the page; check the sync warning and run this again.`);
        await new Promise(r => setTimeout(r, 500));
    }
}

OL.moveResourceTypeEverywhere = async function (fromType, toType, { dryRun = false } = {}) {
    if (!state.adminMode) throw new Error('Only an admin can move a type across every project.');
    if (!fromType || !toType || same(fromType, toType)) throw new Error('Give two different type names.');

    const registry = state.master.resourceTypes || [];
    const fromEntry = registry.find(t => same(t.type, fromType));
    let toEntry = registry.find(t => same(t.type, toType));
    const result = { from: fromType, to: toType, dryRun, createdTargetType: false, master: 0, projects: {}, total: 0 };

    const count = (list) => (list || []).filter(r => same(r.type, fromType)).length;
    result.master = count(state.master.resources);

    // every project, loaded in full
    const ids = Object.keys(state.clients || {});
    for (const id of ids) {
        const c = await loadFullClient(id);
        if (!c || c._metaOnly || !c.projectData) throw new Error(`Project ${state.clients[id]?.meta?.name || id} could not be loaded, so nothing was moved. Try again.`);
        const n = count(c.projectData.localResources);
        if (n) result.projects[c.meta?.name || id] = n;
    }
    result.total = result.master + Object.values(result.projects).reduce((a, b) => a + b, 0);
    if (dryRun) { result.targetTypeExists = !!toEntry; return result; }

    if (!toEntry) {
        // the target type has to exist in the master list or the resources would point at nothing
        await updateAndSync(() => {
            if (!state.master.resourceTypes) state.master.resourceTypes = [];
            state.master.resourceTypes.push({ type: toType, typeKey: keyOf(toType), lucideIcon: fromEntry?.lucideIcon || 'mail' });
        });
        toEntry = (state.master.resourceTypes || []).find(t => same(t.type, toType));
        if (!toEntry) throw new Error(`Could not add the "${toType}" type to the master list.`);
        result.createdTargetType = true;
    }
    const retype = (list) => (list || []).forEach(r => { if (same(r.type, fromType)) { r.type = toEntry.type; r.typeKey = toEntry.typeKey || keyOf(toEntry.type); } });

    if (result.master) await updateAndSync(() => retype(state.master.resources));
    for (const id of ids) {
        const c = state.clients[id];
        if (!count(c.projectData?.localResources)) continue;
        await updateAndSync(() => retype(c.projectData.localResources), id);
        if (count(c.projectData.localResources)) throw new Error(`Project ${c.meta?.name || id} still has ${fromType} resources after the change.`);
    }
    await waitForSaves();
    OL.persist?.();
    await waitForSaves();
    if (typeof window.renderResourceManager === 'function' && document.getElementById('resource-library-results')) window.renderResourceManager();
    return result;
};
