//======================= CORE / FLOW MAPS (more than one map per project) =======================//
// A project can have several flow maps, for example "Client Lifecycle" and "Business Processes". Each map has its own stages
// (stage.mapId), and workflows sit under stages, so a workflow, and the resources in it, belong to the map of its stage.
//   project_data.maps    = [{ id, name }]   (absent = one map, "Client Lifecycle")
//   stage.mapId          = which map the stage is on (absent = the first map, so all existing stages stay on Client Lifecycle)
// The flow map shows one map at a time; the choice is remembered per project in this browser. A resource that is in no
// workflow shows on every map's drawer; one placed only on another map is hidden from this one.
// The Master Vault has no maps: everything there is shown as before.
import { getActiveClient } from './data.js';
const OL = () => window.OL;
const pdata = () => OL().getCurrentProjectData();
const inVault = () => (window.location.hash || '').includes('vault');
export const DEFAULT_MAP = { id: 'lifecycle', name: 'Client Lifecycle' };

export function fvMaps(pd) {
    pd = pd || pdata();
    return Array.isArray(pd.maps) && pd.maps.length ? pd.maps : [DEFAULT_MAP];
}
export function fvHasManyMaps(pd) { return !inVault() && fvMaps(pd).length > 1; }
export function fvStageMapId(stage, pd) {
    const maps = fvMaps(pd);
    return stage && stage.mapId && maps.some((m) => m.id === stage.mapId) ? stage.mapId : maps[0].id;
}
function clientKey() { const c = getActiveClient(); return `fv_map_${c ? c.id : ''}`; }
export function fvActiveMapId(pd) {
    pd = pd || pdata();
    const maps = fvMaps(pd);
    let want = OL()._fvMapId;
    if (!want) { try { want = localStorage.getItem(clientKey()); } catch (e) { /* not remembered */ } }
    return maps.some((m) => m.id === want) ? want : maps[0].id;
}
export function fvMapStages(pd) {
    pd = pd || pdata();
    const stages = pd.stages || [];
    if (!fvHasManyMaps(pd)) return stages;
    const id = fvActiveMapId(pd);
    return stages.filter((s) => fvStageMapId(s, pd) === id);
}
export function fvMapWorkflows(pd) {
    pd = pd || pdata();
    const wfs = OL().getWorkflows() || [];
    if (!fvHasManyMaps(pd)) return wfs;
    const ids = new Set(fvMapStages(pd).map((s) => String(s.id)));
    return wfs.filter((w) => ids.has(String(w.stageId)));
}
// Is this resource shown on the active map? Unplaced resources are shown on every map.
export function fvResourceOnMap(res, pd) {
    pd = pd || pdata();
    if (!fvHasManyMaps(pd)) return true;
    const mapOfStage = new Map((pd.stages || []).map((s) => [String(s.id), fvStageMapId(s, pd)]));
    const wfStage = new Map((pd.workflows || []).map((w) => [String(w.id), String(w.stageId)]));
    const maps = new Set();
    (pd.workflows || []).forEach((w) => { if ((w.resourceIds || []).map(String).includes(String(res.id)) && mapOfStage.has(String(w.stageId))) maps.add(mapOfStage.get(String(w.stageId))); });
    (Array.isArray(res.placements) ? res.placements : []).forEach((p) => {
        const sid = p.stageId || wfStage.get(String(p.workflowId));
        if (sid && mapOfStage.has(String(sid))) maps.add(mapOfStage.get(String(sid)));
    });
    if (res.stageId && mapOfStage.has(String(res.stageId))) maps.add(mapOfStage.get(String(res.stageId)));
    return maps.size === 0 || maps.has(fvActiveMapId(pd));
}

function after() {
    OL().persist();
    if (typeof OL().renderVisualizer === 'function' && (window.location.hash || '').includes('visualizer')) OL().renderVisualizer();
}
export function fvSetMap(id) {
    const maps = fvMaps();
    if (!maps.some((m) => m.id === id)) throw new Error(`Map ${id} does not exist.`);
    OL()._fvMapId = id;
    try { localStorage.setItem(clientKey(), id); } catch (e) { /* not remembered */ }
    if (OL()._fv) OL()._fv.stageFilter = OL()._fv.layout === 'steps' ? '__overview' : '';
    if (typeof OL().renderVisualizer === 'function') OL().renderVisualizer();
}
export function fvAddMap() {
    const name = (window.prompt('Name for the new map (for example, Business Processes):') || '').trim();
    if (!name) return;
    const pd = pdata();
    const maps = fvMaps(pd);
    if (maps.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new Error(`A map named "${name}" already exists.`);
    if (!Array.isArray(pd.maps) || !pd.maps.length) pd.maps = [{ ...DEFAULT_MAP }];
    const id = `map-${Date.now().toString(36)}`;
    pd.maps.push({ id, name });
    OL()._fvMapId = id;
    try { localStorage.setItem(clientKey(), id); } catch (e) { /* not remembered */ }
    if (OL()._fv) OL()._fv.stageFilter = '';
    after();
}
export function fvRenameMap() {
    const pd = pdata();
    const id = fvActiveMapId(pd);
    const cur = fvMaps(pd).find((m) => m.id === id);
    const name = (window.prompt('Rename this map:', cur.name) || '').trim();
    if (!name || name === cur.name) return;
    if (fvMaps(pd).some((m) => m.id !== id && m.name.toLowerCase() === name.toLowerCase())) throw new Error(`A map named "${name}" already exists.`);
    if (!Array.isArray(pd.maps) || !pd.maps.length) pd.maps = [{ ...DEFAULT_MAP }];
    pd.maps.find((m) => m.id === id).name = name;
    after();
}
export function fvDeleteMap() {
    const pd = pdata();
    const maps = fvMaps(pd);
    if (maps.length < 2) throw new Error('A project needs at least one map.');
    const id = fvActiveMapId(pd);
    const cur = maps.find((m) => m.id === id);
    const mine = (pd.stages || []).filter((s) => fvStageMapId(s, pd) === id);
    if (mine.length) throw new Error(`"${cur.name}" still has ${mine.length} stage${mine.length === 1 ? '' : 's'}. Delete or move them first, then delete the map.`);
    if (!window.confirm(`Delete the map "${cur.name}"?`)) return;
    pd.maps = maps.filter((m) => m.id !== id);
    OL()._fvMapId = pd.maps[0].id;
    try { localStorage.setItem(clientKey(), pd.maps[0].id); } catch (e) { /* not remembered */ }
    after();
}
// Move a stage (with its workflows and resources) to another map.
export function fvMoveStageToMap(stageId, mapId) {
    const pd = pdata();
    if (!fvMaps(pd).some((m) => m.id === mapId)) throw new Error(`Map ${mapId} does not exist.`);
    const st = (pd.stages || []).find((s) => String(s.id) === String(stageId));
    if (!st) throw new Error(`Stage ${stageId} was not found.`);
    if (!Array.isArray(pd.maps) || !pd.maps.length) pd.maps = [{ ...DEFAULT_MAP }];
    st.mapId = mapId;
    after();
}
// Toolbar control for the flow map.
export function fvMapPickerHtml() {
    if (inVault()) return '';
    const pd = pdata();
    const maps = fvMaps(pd);
    const cur = fvActiveMapId(pd);
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const btn = 'display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border:1px solid var(--line);border-radius:6px;background:transparent;color:var(--text-muted);cursor:pointer;padding:0;';
    return `<span style="display:inline-flex;align-items:center;gap:4px;">
        <select class="fv-select" title="Which flow map to show" style="max-width:190px;font-weight:600;" onchange="OL.fvSetMap(this.value)">
          ${maps.map((m) => `<option value="${esc(m.id)}" ${m.id === cur ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
        </select>
        <button type="button" style="${btn}" title="Add a map" onclick="OL.fvAddMap()"><i data-lucide="plus" style="width:13px;height:13px;pointer-events:none;"></i></button>
        <button type="button" style="${btn}" title="Rename this map" onclick="OL.fvRenameMap()"><i data-lucide="pencil" style="width:12px;height:12px;pointer-events:none;"></i></button>
        ${maps.length > 1 ? `<button type="button" style="${btn}" title="Delete this map (it must have no stages)" onclick="OL.fvDeleteMap()"><i data-lucide="trash-2" style="width:12px;height:12px;pointer-events:none;"></i></button>` : ''}
      </span><div class="fv-divider"></div>`;
}

window.OL = window.OL || {};
Object.assign(window.OL, { fvMaps, fvHasManyMaps, fvActiveMapId, fvMapStages, fvMapWorkflows, fvResourceOnMap, fvSetMap, fvAddMap, fvRenameMap, fvDeleteMap, fvMoveStageToMap, fvMapPickerHtml, fvStageMapId });
