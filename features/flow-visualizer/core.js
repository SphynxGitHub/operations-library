//======================= FEATURES / FLOW VISUALIZER / CORE =======================//
// Extracted from app.js "INFINITE GRID (V2 CONSOLIDATED)" section — the
// entire remaining flow-map subsystem after workflows.js was split out
// earlier (workflow/stage CRUD). This one module covers rendering
// (flowchart/list/steps views, card builder), drag-and-drop, SVG
// connections, the docked inspector panel (step/logic/assignment
// editing — the single largest piece), and the "Power Add" quick-add
// slash-command system.
//
// Given the size (156 functions), this was pulled as one verified,
// contiguous module rather than several scattered ones — the code here
// is too internally interlinked (rendering calls drag handlers calls
// inspector calls connections...) to split cleanly without much higher
// risk of missing a cross-reference. Can be split further later if
// wanted, now that it's a known-working baseline.
//
// A few things intentionally left untouched rather than converted to
// exports, since nothing outside this module ever references them
// without the OL. prefix: OL._fvTypes, OL._fvGetType, OL.quickAddState,
// OL.isSavingStep, OL.state.v2.viewDepth. These still work exactly as
// before — they just remain plain assignments onto the global OL object.

import { shortRule } from './rule-short.js';
import { state, esc, val, uid, getActiveClient, persist } from '../../core/data.js';
import { isLaneResource, layoutLanes, isLaneLayout, stackColumns, mapSectionParts } from '../zap-layout.js';
import { buildListTree, nestsKid, inLine } from './list-tree.js';
import { planAutoPlace } from './auto-place.js';
import { layoutDraft, routeDraftLink, edgesOf } from '../../core/frameout.js';
const isDraftLayoutResource = (res) => !!(res && res.isDraft && res.source === 'frameout' && (res.steps || []).length);
import { chooseCols, printFlowDiagram as _printFlowDiagram } from '../flow-print.js?v=20261107e';

//===========================INFINITE GRID (V2 CONSOLIDATED)===========================
state.v2 = {
    zoom: 1,
    pan: { x: 0, y: 0 },
    activeDragId: null,
    selectedNodes: new Set(),
    expandedNodes: new Set(),
    isDraggingNode: false,
    trayTypeFilter: 'All'
};

// Simple global listener to clear selection when clicking the background
document.addEventListener('mousedown', (e) => {
    if (e.target.id === 'v2-canvas' || e.target.id === 'v2-node-layer'|| e.target.id === 'v2-canvas-scroll-wrap') {
        state.v2.selectedNodes.clear();
        OL.renderVisualizer(); // Re-render to clear blue borders
        OL.closeInspector();
    }
});

document.addEventListener('mousedown', (e) => {
    // Only fire on the flowchart canvas background or swimlane empty space
    const isCanvasBg = e.target.id === 'fv-canvas-wrap' 
                    || e.target.id === 'fv-canvas'
                    || e.target.classList.contains('fv-swimlane')
                    || e.target.id === 'fv-lanes-container';
    
    if (isCanvasBg) {
        OL.closeInspectorPanel();
        document.querySelectorAll('.fv-card.selected, .fv-step-card.selected')
            .forEach(el => el.classList.remove('selected'));
    }
});

const FLOW_COLUMN_VW = 22;   // Width of one card (22% of viewport)
const FLOW_GAP_VW = 3;      // Gap between columns (3% of viewport)
const FLOW_SPINE_X_VW = 50;  // The center of the screen

export function initWBMotion(e, id) {
    const canvas = document.getElementById('v2-canvas');
    const zoom = OL.state.v2.zoom || 1;
    const data = OL.getCurrentProjectData(); 
    const resources = data.resources; 
    const stages = data.stages;
    
    const res = resources.find(r => String(r.id) === String(id));
    if (!res) return;

    let isResizingLane = false; 
    let pendingWidthChange = null;
    let pendingStageIdx = null;

    let indicator = document.getElementById('drag-indicator');
    if (!indicator) {
        indicator = document.createElement('div');
        indicator.id = 'drag-indicator';
        document.body.appendChild(indicator);
    }
    
    indicator.style.display = 'block';
    indicator.style.zIndex = '99999'; 
    indicator.style.opacity = '1';

    const el = document.getElementById(`v2-node-${id}`);
    if (el) el.classList.add('is-dragging-ghost');

    const onMove = (mE) => {
        indicator.style.left = `${mE.clientX - 7}px`;
        indicator.style.top = `${mE.clientY - 7}px`;
        indicator.style.position = 'fixed';

        const rect = canvas.getBoundingClientRect();
        const mouseCanvasX = (mE.clientX - rect.left) / zoom;

        // Legacy lane resizing logic (Optional: keep or remove)
        if (mE.clientY < 150) { 
            let accX = 40; 
            const laneElements = document.querySelectorAll('.v2-lane-section:not(.start-trigger)');
            
            laneElements.forEach((laneEl, idx) => {
                const stage = stages[idx];
                if (!stage) return;
                const w = stage.width || 320;
                const isNearLine = mouseCanvasX > (accX + w - 30) && mouseCanvasX < (accX + w + 30);
                
                if (isNearLine) {
                    isResizingLane = true;
                    pendingStageIdx = idx;
                    const newWidth = Math.max(300, mouseCanvasX - accX);
                    pendingWidthChange = newWidth;
                    laneEl.style.width = `${newWidth}px`;
                }
                accX += w;
            });
        }
    };

    const onUp = async (uE) => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        
        indicator.style.display = 'none';
        if (el) el.classList.remove('is-dragging-ghost');

        if (isResizingLane && pendingStageIdx !== null) {
            await OL.updateAndSync(() => {
                stages[pendingStageIdx].width = pendingWidthChange;
            });
            isResizingLane = false;
            OL.renderVisualizer();
            return;
        }

        el.style.display = 'none';
        const dropPointEl = document.elementFromPoint(uE.clientX, uE.clientY);
        el.style.display = 'block';

        const stepRow = dropPointEl?.closest('.v2-step-item');
        const targetCardEl = dropPointEl?.closest('.v2-node-card');
        const isOverTopShelf = dropPointEl?.closest('#global-shelf');
        const isOverWorkbench = dropPointEl?.closest('#v2-workbench-sidebar');
        const vw = window.innerWidth / 100;
        const rect = canvas.getBoundingClientRect();
        const canvasX = (uE.clientX - rect.left) / zoom;
        const canvasY = (uE.clientY - rect.top) / zoom;
        
        // 🧲 Magnetic Column Snap
        const droppedXvw = canvasX / vw;
        const colStep = FLOW_COLUMN_VW + FLOW_GAP_VW;
        res.layoutCol = Math.round((droppedXvw - FLOW_SPINE_X_VW) / colStep);

        // --- Step Linking ---
        if (stepRow && targetCardEl && targetCardEl.id !== `v2-node-${res.id}`) {
            const targetId = targetCardEl.id.replace('v2-node-', '');
            const targetRes = resources.find(r => String(r.id) === String(targetId));
            const stepIdAttr = stepRow.getAttribute('data-step-id');
            const stepUniqueId = stepIdAttr ? stepIdAttr.split('-').pop() : null;
            const step = (targetRes.steps || []).find(s => String(s.id) === String(stepUniqueId));

            if (step) {
                if (!step.links) step.links = [];
                step.links.push({ id: res.id, name: res.name, type: res.type });
                await OL.persist();
                OL.renderVisualizer();
                return;
            }
        }

        // --- Merge Logic ---
        if (targetCardEl && targetCardEl.id !== `v2-node-${res.id}` && !isOverTopShelf && !isOverWorkbench) {
            const targetId = targetCardEl.id.replace('v2-node-', '');
            const targetRes = resources.find(r => String(r.id) === String(targetId));

            if (targetRes && confirm(`Merge steps from "${res.name}" into "${targetRes.name}"?`)) {
                await OL.updateAndSync(() => {
                    const stepsToMove = JSON.parse(JSON.stringify(res.steps || []));
                    targetRes.steps = [...(targetRes.steps || []), ...stepsToMove].filter(Boolean);
                    const resIdx = resources.findIndex(r => String(r.id) === String(res.id));
                    if (resIdx > -1) resources.splice(resIdx, 1);
                    OL.refreshFamilyNaming(targetRes, resources);
                    OL.syncLogicPorts();
                });
                OL.renderVisualizer();
                return;
            }
        }

        // --- Shelf / Workspace or Stage Drop ---
        if (isOverTopShelf || isOverWorkbench) {
            await OL.updateAndSync(() => {
                res.isGlobal = true;
                res.isTopShelf = !!isOverTopShelf;
                res.stageId = null;
                delete res.coords;
            });
        } else {
            // 📍 Vertical Stage Detection
            const sortedStages = [...stages].sort((a, b) => (b.yPos || 0) - (a.yPos || 0));
            const targetStage = sortedStages.find(s => canvasY >= (s.yPos || 0)) || stages[0];

            res.stageId = targetStage.id;
            res.coords = { x: Math.round(canvasX), y: Math.round(canvasY) };
            res.isGlobal = false;
            res.isTopShelf = false;
        }

        await OL.updateAndSync(() => { 
            OL.autoAlignNodes(); 
            if (OL.drawConnections) OL.drawConnections();
        });

        OL.renderVisualizer();
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
};
    
// Add this near your other event listeners
// Resizing only moves things on screen, so it redraws once the resize settles. It used to save the
// whole workspace and rebuild the map on EVERY resize event (the debounce timer name had a typo, so
// nothing was ever cancelled): dragging a window edge or opening DevTools queued dozens of full
// saves + redraws and froze the page.
window.addEventListener('resize', () => {
    if (!window.location.hash.includes('visualizer')) return;
    clearTimeout(window.resizeSnapTimer);
    window.resizeSnapTimer = setTimeout(() => {
        if (typeof OL.renderVisualizer === 'function') OL.renderVisualizer();
        if (typeof OL.drawConnections === 'function') OL.drawConnections();
    }, 250);
});

export async function handleCanvasDrop(e) {
    // 🛑 STOP BOTH BROWSER ACTIONS AND ELEMENT OVERLAPS FROM FIRING MULTIPLE DROPS
    e.preventDefault();
    e.stopPropagation();
    
    const canvas = document.getElementById('v2-canvas') || document.getElementById('fv-canvas');
    if (!canvas) return;
    
    const zoom = (state.v2 && state.v2.zoom) || (OL._fv && OL._fv.zoom) || 1;
    const rect = canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) / zoom;
    const y = (e.clientY - rect.top) / zoom;

    const dragId = e.dataTransfer.getData('application/fv-resource') || e.dataTransfer.getData('text/plain');
    if (!dragId) return;

    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(dragId));
    if (!res) return;

    // 🎯 1. FIND THE TARGET WORKFLOW AND STAGE DIRECTLY BENEATH THE MOUSE CURSOR
    let targetStageId = null;
    let targetWorkflowId = null;

    const elementsUnderCursor = document.elementsFromPoint(e.clientX, e.clientY);
    for (const el of elementsUnderCursor) {
        const wfGroup = el.closest('.fv-list-workflow-group');
        const stageLane = el.closest('.fv-list-stage') || el.closest('[data-stage-id]');
        
        if (wfGroup && wfGroup.id) {
            targetWorkflowId = wfGroup.id.replace('fv-workflow-group-', ''); 
        }
        if (stageLane) {
            targetStageId = stageLane.id ? stageLane.id.replace('fv-list-stage-', '') : stageLane.getAttribute('data-stage-id');
        }
        if (targetStageId || targetWorkflowId) break;
    }

    if (targetWorkflowId && !targetStageId) {
        const matchingWf = (data.workflows || []).find(w => String(w.id) === String(targetWorkflowId));
        if (matchingWf) targetStageId = matchingWf.stageId;
    }

    // Capture the origin workflow context that we bundled during DragStart
    const sourceWfId = e.dataTransfer.getData('application/fv-context-wf') || OL._fv._draggingContextWfId;

    // 🎯 2. PROCESS ENGINES BASED ON GLOBAL BLUEPRINT STATUS
    if (res.isGlobal === true) {
        // 🌐 GLOBAL ARTIFACT RULES: ABSOLUTELY ZERO ROOT PROPERTY MUTATIONS ALLOWED
        // We do NOT write to res.stageId or res.workflowId. This leaves old map copies alone!
        
        if (targetWorkflowId) {
            const targetWf = (data.workflows || []).find(w => String(w.id) === String(targetWorkflowId));
            if (targetWf) {
                if (!targetWf.resourceIds) targetWf.resourceIds = [];
                
                // Add to the new workflow sequence array
                if (!targetWf.resourceIds.includes(String(res.id))) {
                    targetWf.resourceIds.push(String(res.id));
                }
            }
            console.log(`🌐 Global stamped safely onto Workflow Array: ${targetWorkflowId}`);
        }
    } else {
        // 🏠 LOCAL ARTIFACT RULES: STANDARD SINGLE-INSTANCE MOVE
        // Clean out its tracking reference from its old workflow array lane
        if (sourceWfId && String(sourceWfId) !== String(targetWorkflowId)) {
            const oldWf = (data.workflows || []).find(w => String(w.id) === String(sourceWfId));
            if (oldWf && oldWf.resourceIds) {
                oldWf.resourceIds = oldWf.resourceIds.filter(id => String(id) !== String(res.id));
            }
        }

        // Standard root property mutations for local files
        res.stageId = targetStageId || res.stageId || null;
        res.workflowId = targetWorkflowId || null;
        res.coords = { x: Math.round(x - 110), y: Math.round(y - 20) };

        if (targetWorkflowId) {
            const targetWf = (data.workflows || []).find(w => String(w.id) === String(targetWorkflowId));
            if (targetWf) {
                if (!targetWf.resourceIds) targetWf.resourceIds = [];
                if (!targetWf.resourceIds.includes(String(res.id))) {
                    targetWf.resourceIds.push(String(res.id));
                }
            }
        }
    }

    res.isTopShelf = false;
    res.isDeleted = false;

    await OL.persist();
    OL.renderVisualizer(); 
};

export async function autoAlignNodes() {
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];
    const stages = data.stages || [];
    const vw = window.innerWidth / 100;
    const depth = OL.state.v2.viewDepth;
    
    const VERTICAL_GAP = 40;
    let currentY = 100; // Starting point at the top of the map

    stages.forEach((stage) => {
        stage.yPos = currentY;
        currentY += 80;

        // 🚀 THE BIG SWITCH: Get either Resources or individual Steps
        let nodesToAlign = [];
        const stageResources = resources.filter(r => String(r.stageId) === String(stage.id) && !r.isGlobal);

        if (depth === 'step') {
            // Flatten all steps into a single list for this stage
            stageResources.forEach(res => {
                (res.steps || []).forEach((step, idx) => {
                    nodesToAlign.push({
                        ...step,
                        parentId: res.id,
                        parentName: res.name,
                        parentType: res.type,
                        stepIdx: idx,
                        // Maintain the user's manual vertical preference
                        sortY: (res.coords?.y || 0) + (idx * 50) 
                    });
                });
            });
        } else {
            nodesToAlign = stageResources.map(r => ({ ...r, sortY: r.coords?.y || 0 }));
        }

        nodesToAlign.sort((a, b) => a.sortY - b.sortY);

        let stageHeightAccumulator = 0;
        nodesToAlign.forEach(node => {
            // Logic to calculate xPosPx based on node.layoutCol or parent's layoutCol...
            // Logic to calculate yPos based on currentY + stageHeightAccumulator...
            
            // If it's a step, we save its coords to a temp state for drawing lines
            // If it's a resource, we update res.coords directly.
        });
        
        currentY += Math.max(stageHeightAccumulator, 150) + 100;
    });
    await OL.persist();
    OL.renderVisualizer();
     if (OL.drawConnections) OL.drawConnections();
};

// Splits a "resourceId-stepId" reference at the hyphen that really separates the two. Ids can contain hyphens
// themselves (resource "kp-268", step "kp-268-s1" -> "kp-268-kp-268-s1"), so splitting at the LAST hyphen picked the wrong
// resource, and syncLogicPorts then dropped the link as "resource deleted". This checks the real resources
// and steps. Returns the index of that hyphen, or the last hyphen when nothing matches (the old behaviour).
let _refCache = { arr: null, len: -1, map: null };
export function _refSplitIdx(ref) {
    const s = String(ref ?? '');
    const fallback = s.lastIndexOf('-');
    if (fallback === -1) return -1;
    try {
        const arr = OL.getCurrentProjectData()?.resources || [];
        if (_refCache.arr !== arr || _refCache.len !== arr.length) {
            const map = new Map();
            arr.forEach(r => map.set(String(r.id), r));
            _refCache = { arr, len: arr.length, map };
        }
        let legacy = -1;
        for (let i = fallback; i > 0; i = s.lastIndexOf('-', i - 1)) {
            const res = _refCache.map.get(s.slice(0, i));
            if (!res) continue;
            const rest = s.slice(i + 1);
            if ((res.steps || []).some(st => String(st.id) === rest)) return i;
            if (legacy === -1 && /^\d+$/.test(rest)) legacy = i;   // old index-based step refs
        }
        if (legacy !== -1) return legacy;
    } catch (e) { /* fall back below */ }
    return fallback;
}

// Empty entries in a resource's steps list (a hole left by an old sync or edit) crash every screen that reads steps; drop them as data is read.
function healEmptySteps(list) {
    (list || []).forEach((r) => { if (r && Array.isArray(r.steps) && r.steps.some((s) => !s)) r.steps = r.steps.filter(Boolean); });
}

export function getCurrentProjectData() {
    const hash = window.location.hash || "#/";
    const isVault = hash.startsWith('#/vault');
    
    if (isVault) {
        if (!state.master.stages) state.master.stages = [];
        if (!state.master.resources) state.master.resources = [];
        if (!state.master.workflows) state.master.workflows = [];
        healEmptySteps(state.master.resources);
        return state.master; 
    } else {
        const client = getActiveClient();
        if (!client || !client.projectData) return { stages: [], resources: [], workflows: [] };

        const pd = client.projectData;

        // 🩺 AUTOMATIC SANITIZATION: Force proper arrays on the LIVE reference
        if (!pd.stages) pd.stages = [];
        if (!pd.localResources) pd.localResources = [];
        healEmptySteps(pd.localResources);
        
        // 🚑 THE TYPO BRIDGE: Heal 'workfows' vs 'workflows' on the fly
        if (pd.workfows && !pd.workflows) {
            pd.workflows = pd.workfows;
        }
        if (!pd.workflows) pd.workflows = [];

        // 🎯 THE COMPATIBILITY BRIDGE
        // We attach a live reference link of .localResources to .resources 
        // so the layout engine finds exactly what it's hunting for.
        pd.resources = pd.localResources;

        // 🏗️ DAFUALT WORKFLOW GEN: If they have stages but no workflows, 
        // auto-build a placeholder workflow so their cards don't vanish from Swimlanes
        if (pd.stages.length > 0 && pd.workflows.length === 0) {
            pd.stages.forEach(stage => {
                const hasWf = pd.workflows.some(w => w.stageId === stage.id);
                if (!hasWf) {
                    pd.workflows.push({
                        id: 'wf-auto-' + stage.id,
                        name: `Main ${stage.name} Process`,
                        stageId: stage.id,
                        resourceIds: pd.localResources
                            .filter(r => r.stageId === stage.id)
                            .map(r => String(r.id))
                    });
                }
            });
        }

        return pd; // Return the exact reference object so background edits persist!
    }
};

// 🛡️ Global Logic Menu Closer
document.addEventListener('mousedown', (e) => {
    // If the click is NOT on a logic badge or inside a logic menu, hide all menus
    if (!e.target.closest('.v2-logic-badge') && !e.target.closest('.v2-logic-menu')) {
        document.querySelectorAll('.v2-logic-menu').forEach(m => m.style.display = 'none');
    }
});

OL.state.v2.viewDepth = 'resource'; // Options: 'resource' (current) or 'step' (broken out)

// ── TYPE CONFIG ───────────────────────────────────────────
OL._fvTypes = {
  'Workflow':       { color: '#1b2d3f', abbr: 'WF' },
  'Zap':            { color: '#ff4a00', abbr: 'ZP' },
  'Email Campaign': { color: '#3dd9c5', abbr: 'EM' },
  'Form':           { color: '#f5b800', abbr: 'FO' },
  'Task':           { color: '#6b7280', abbr: 'TK' },
  'Calendar':       { color: '#7c3aed', abbr: 'CA' },
  'Decision':       { color: '#f5b800', abbr: '?' },
  'Process':        { color: '#e8a83a', abbr: 'PR' },
  'General':        { color: '#6b7280', abbr: '•' },
};
OL._fvSourceLabels = { zapier: 'Zapier', wealthbox: 'Wealthbox', redtail: 'Redtail', jotform: 'Jotform', calendly: 'Calendly', ycbm: 'YouCanBook.me', activecampaign: 'ActiveCampaign', mailerlite: 'MailerLite', mailchimp: 'Mailchimp', slant: 'Slant', keap: 'Keap', processstreet: 'Process Street' };
OL._fvGetType = t => OL._fvTypes[t] || { color: '#6b7280', abbr: (t||'?').substring(0,2).toUpperCase() };

export function _fvNormalizeStepCoords() {
    const data = OL.getCurrentProjectData();
    (data.resources || []).forEach(res => {
        (res.steps || []).forEach(step => {
            // Don't set 0,0 — leave null so _fvComputeLayout handles it
            if (!step.coords) step.coords = null;
        });
    });
};

// Returns explicit logic.out links if any targetId is set; otherwise a synthetic
// implicit link to the next sequential step in the same resource.
export function _fvGetEffectiveOut(step, res) {
    // a step marked "runs every time" is reached by a plain line: the IF on the path into it is not drawn
    const _plain = (l) => {
        if (!(l.type === 'condition' || l.rule || (l.types || []).includes('condition'))) return l;
        const k = OL._refSplitIdx(String(l.targetId)); const rid = String(l.targetId).substring(0, k), sid = String(l.targetId).substring(k + 1);
        const tr = String(rid) === String(res.id) ? res : ((OL.getCurrentProjectData?.().resources) || []).find(r => String(r.id) === rid);
        const ts = tr && (tr.steps || []).find(x => String(x.id) === sid);
        return ts && ts.alwaysRuns ? { ...l, type: 'next', types: ['next'], rule: '' } : l;
    };
    const _hid = new Set((Array.isArray(step.hideLinks) ? step.hideLinks : []).map(String));   // lines a person chose not to draw (kept on the step, so a re-import keeps them)
    const explicit = (step.logic?.out || []).filter(l => l.targetId && !_hid.has(String(l.targetId))).map(_plain);
    if (explicit.length > 0) return explicit;
    if (_hid.size && (step.logic?.out || []).some(l => l.targetId)) return [];   // every line of this step is hidden: no implied next step either
    if (step.noAutoNext) return [];   // outputs were removed on purpose; no implied "next step"
    const steps = res.steps || [];
    const idx = steps.indexOf(step);
    if (idx === -1 || idx >= steps.length - 1) return [];
    const nextStep = steps[idx + 1];
    return [{ type: 'next', types: ['next'], targetId: `${res.id}-${nextStep.id}`, _implicit: true }];
};


// Puts a workflow's process columns in the order that keeps the lines between them short, so they don't cross over other columns.
// Every link between steps (and to a grouped card, which sits over its members' columns) counts its horizontal length; the
// order with the least total length wins. Only a clear improvement changes the saved order, so columns that are not connected
// stay where they are.
function fvOrderColumns(wfRes) {
  const n = wfRes.length;
  if (n < 2 || n > 12) return wfRes;
  const layouts = wfRes.map(r => { try { return OL._fvLayoutResource(r) || {}; } catch (e) { return {}; } });
  const width = layouts.map(l => 1 + Math.ceil(Math.max(0, ...Object.values(l).map(v => v.colOffset || 0))));
  // which step is in which column, and the groups that span several columns
  const where = new Map();                       // "resId-stepId" -> { ri, off }
  const groups = {};                             // group name -> Set of column indexes
  wfRes.forEach((r, ri) => (r.steps || []).forEach(st => {
    where.set(`${r.id}-${st.id}`, { ri, off: ((layouts[ri][st.id] || {}).colOffset) || 0, group: st.stepGroup || '' });
    if (st.stepGroup) (groups[st.stepGroup] = groups[st.stepGroup] || new Set()).add(ri);
  }));
  const spanning = new Set(Object.keys(groups).filter(g => groups[g].size > 1));
  const edges = [];
  wfRes.forEach((r, ri) => (r.steps || []).forEach(st => ((st.logic && st.logic.out) || []).forEach(l => {
    const a = where.get(`${r.id}-${st.id}`), b = l.targetId ? where.get(String(l.targetId)) : null;
    if (!a || !b) return;
    const grouped = (a.group && spanning.has(a.group)) || (b.group && spanning.has(b.group));
    if (a.ri === b.ri && !grouped) return;       // inside one column: its position does not matter
    edges.push([a, b]);
  })));
  if (!edges.length) return wfRes;
  const cost = (order) => {                      // order[k] = index of the column in slot k
    const base = new Array(n); let cum = 0;
    order.forEach(ri => { base[ri] = cum; cum += width[ri] + 0.15; });
    const gx = {};
    Object.keys(groups).forEach(g => { if (!spanning.has(g)) return; const xs = [...groups[g]].map(i => base[i]); gx[g] = (Math.min(...xs) + Math.max(...xs)) / 2; });
    const xOf = (p) => (p.group && spanning.has(p.group)) ? gx[p.group] : base[p.ri] + p.off;
    let c = 0;
    edges.forEach(([a, b]) => { c += Math.abs(xOf(a) - xOf(b)); });
    order.forEach((ri, k) => { c += Math.abs(k - ri) * 0.001; });   // prefer the existing order when it is as good
    return c;
  };
  const start = wfRes.map((_, i) => i);
  let best = start, bestCost = cost(start);
  if (n <= 7) {
    const perm = (arr, k) => {
      if (k === arr.length) { const c = cost(arr); if (c < bestCost - 1e-9) { bestCost = c; best = arr.slice(); } return; }
      for (let i = k; i < arr.length; i++) { [arr[k], arr[i]] = [arr[i], arr[k]]; perm(arr, k + 1); [arr[k], arr[i]] = [arr[i], arr[k]]; }
    };
    perm(start.slice(), 0);
  } else {
    let improved = true, guard = 0;
    while (improved && guard++ < 50) {
      improved = false;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const t = best.slice(); [t[i], t[j]] = [t[j], t[i]];
        const c = cost(t); if (c < bestCost - 1e-9) { best = t; bestCost = c; improved = true; }
      }
    }
  }
  return best.map(i => wfRes[i]);
}

// Computes per-step layout info for a single resource.
// Main-path steps (not branch targets): colOffset=0, sequential rows.
// Branch targets (reached via condition/loop/delay): colOffset≥1, same row as parent.
// A map section is a copy of its Zap that shows only some steps, but the layout is worked out for the whole Zap, so the section kept the
// columns it had there (far to the right, with empty columns between). Pull it back: the first shown column becomes column 0 and gaps
// between shown columns shrink to one column.
export function _fvLayoutResource(res, opts) {
    const lay = _fvLayoutResourceRaw(res, opts);
    if (!res || !res._secStart || !lay) return lay;
    const hidden = new Set((res.steps || []).filter((st) => st.hideOnMap).map((st) => String(st.id)));
    const vals = [...new Set(Object.entries(lay).filter(([id]) => !hidden.has(id)).map(([, l]) => Number(l.colOffset) || 0))].sort((m, n) => m - n);
    if (!vals.length) return lay;
    const to = new Map(); vals.forEach((v, i) => to.set(v, i === 0 ? 0 : to.get(vals[i - 1]) + Math.min(1, v - vals[i - 1])));
    const out = {};
    Object.entries(lay).forEach(([id, l]) => { out[id] = Object.assign({}, l, { colOffset: hidden.has(id) ? 0 : (to.get(Number(l.colOffset) || 0) || 0) }); });
    return out;
}
function _fvLayoutResourceRaw(res, opts) {
    // Imported Zaps lay their paths out as side-by-side lanes (see features/zap-layout.js)
    if (isLaneResource(res)) return layoutLanes(res, { maxCols: OL._fv._laneCols, collapse: opts && opts.collapse });
    // Processes made in Frame-out: the Yes and No paths run down their own columns beside the main line
    if (isDraftLayoutResource(res)) return layoutDraft(res.steps, { maxCols: OL._fv._laneCols });
    const steps = res.steps || [];

    // A step "continues the flow" when something leaves it for a LATER step (or another resource): it has an in line
    // and an out line, so it belongs below its parent. Only a dead end (nothing leaves it, or it only loops back)
    // is worth moving off to the side.
    const stepIdx = new Map(steps.map((s, i) => [String(s.id), i]));
    const continuesFlow = (step) => _fvGetEffectiveOut(step, res).some(l => {
        if (!l.targetId) return false;
        const k = OL._refSplitIdx(l.targetId);
        if (String(l.targetId.substring(0, k)) !== String(res.id)) return true;   // leaves this resource
        const ti = stepIdx.get(String(l.targetId.substring(k + 1)));
        return ti !== undefined && ti > stepIdx.get(String(step.id));
    });

    // Find which steps are branch targets and who their parent is
    const branchOf = {}; // stepId → parentStepId
    steps.forEach(step => {
        (step.logic?.out || []).forEach(link => {
            if (!link.targetId) return;
            const lastH  = OL._refSplitIdx(link.targetId);
            const tResId = link.targetId.substring(0, lastH);
            if (String(tResId) !== String(res.id)) return;
            const tStepId = link.targetId.substring(lastH + 1);
            const types   = link.types || [link.type || 'next'];
            if (types.some(t => ['condition', 'loop', 'delay'].includes(t)) && !branchOf[tStepId] && !(steps[stepIdx.get(String(tStepId))] || {}).alwaysRuns) {
                const target = steps[stepIdx.get(String(tStepId))];
                if (target && continuesFlow(target)) return;   // it carries on to a later step: keep it in the main column, below its parent
                branchOf[tStepId] = step.id;
            }
        });
    });

    const layout   = {};   // stepId → {colOffset, row, parentId}
    const parentRow = {};  // stepId → row index (for branch alignment)
    let mainRow = 0;

    // Main-path steps in array order
    steps.forEach(step => {
        if (branchOf[step.id]) return;
        layout[step.id]    = { colOffset: 0, row: mainRow, parentId: null };
        parentRow[step.id] = mainRow;
        mainRow++;
    });

    // Branch steps: same row as parent, colOffset > 0
    const rowBranchCount = {};
    // (a branch whose parent is itself a branch sits on its parent's row; one whose parent is not laid out yet waits, and
    // as a last resort takes the row of the main step before it. It used to fall back to row 0 and fly to the top.)
    let pending = steps.filter(s => branchOf[s.id]);
    for (let guard = 0; pending.length && guard <= steps.length; guard++) {
        const last = guard === steps.length;
        const rest = [];
        pending.forEach(step => {
            const parentId = branchOf[step.id];
            let pRow = parentRow[parentId];
            if (pRow === undefined) {
                if (!last) { rest.push(step); return; }
                let i = stepIdx.get(String(step.id)) - 1;
                while (i >= 0 && (branchOf[steps[i].id] || parentRow[steps[i].id] === undefined)) i--;
                pRow = i >= 0 ? parentRow[steps[i].id] : 0;
            }
            rowBranchCount[pRow] = (rowBranchCount[pRow] || 0) + 1;
            layout[step.id] = { colOffset: rowBranchCount[pRow], row: pRow, parentId };
            parentRow[step.id] = pRow;
        });
        pending = rest;
    }

    // A decision: a step that leaves for two or more LATER steps of this process (say "New Client" / "Existing Client").
    // The path that carries on furthest stays in the main column; each of the others runs down a column of its own beside
    // it until the two meet, so the paths have room to breathe instead of all stacking in one flat column.
    const fwdTargets = (step) => {
        const seen = new Set(); const found = [];
        _fvGetEffectiveOut(step, res).forEach(l => {
            if (!l.targetId || l._implicit) return;
            const k = OL._refSplitIdx(l.targetId);
            if (String(l.targetId.substring(0, k)) !== String(res.id)) return;
            const id = String(l.targetId.substring(k + 1));
            const ti = stepIdx.get(id);
            if (ti === undefined || ti <= stepIdx.get(String(step.id)) || seen.has(id)) return;
            if (steps[ti] && steps[ti].hideOnMap && !OL._fv.showHiddenSteps) return;   // a hidden step is not a path of its own
            seen.add(id); found.push(ti);
        });
        return found.sort((a, b) => a - b);
    };
    steps.forEach(d => {
        const targets = fwdTargets(d);
        if (targets.length < 2) return;
        const mainIdx = targets[targets.length - 1];
        targets.slice(0, -1).forEach((ti, n) => {
            const seen = new Set();
            let cur = steps[ti];
            while (cur && !seen.has(String(cur.id)) && stepIdx.get(String(cur.id)) < mainIdx) {
                seen.add(String(cur.id));
                const lay = layout[cur.id];
                if (lay && lay.colOffset === 0) layout[cur.id] = { ...lay, colOffset: 1 + n };
                const nexts = fwdTargets(cur);
                cur = nexts.length === 1 ? steps[nexts[0]] : null;   // a decision inside a path is laid out by its own turn
            }
        });
    });

    return layout;
};

// Persist sequential next-step links for any step that has no outbound link defined.
// Safe to call on every render — skips steps that already have logic.out set.
export function _fvAutoLinkSteps(resources) {
    let changed = false;
    (resources || []).forEach(res => {
        // A process made in Frame-out has its lines worked out from the steps (see core/frameout.js), and the end of a
        // Yes or No path is meant to have no line out. So no "next step" line is added to it; and one that an earlier
        // version added (the end of the Yes path joined to the first No step) is taken off again.
        if (isDraftLayoutResource(res)) {
            const wanted = new Set(edgesOf(res.steps || []).map(e => `${e.from}>${e.to}`));
            (res.steps || []).forEach((step, idx) => {
                const next = (res.steps || [])[idx + 1];
                if (!next || !step.logic || !Array.isArray(step.logic.out)) return;
                const bad = step.logic.out.filter(l => !l._draft && l.targetId === `${res.id}-${next.id}` && !(l.rule || '').trim()
                    && !(l.loopLimit || '').toString().trim() && !(l.delayValue || '').toString().trim() && !wanted.has(`${step.id}>${next.id}`));
                if (bad.length) { step.logic.out = step.logic.out.filter(l => !bad.includes(l)); changed = true; }
            });
            return;
        }
        (res.steps || []).forEach((step, idx) => {
            if (!step.logic) step.logic = { in: [], out: [] };
            if (!step.logic.out) step.logic.out = [];
            if (!step.logic.in)  step.logic.in  = [];
            if (step.noAutoNext) return;   // someone edited this step's outputs by hand; don't put the default link back
            const hasOut = step.logic.out.some(l => l.targetId);
            if (hasOut) return;
            const nextStep = (res.steps || [])[idx + 1];
            if (!nextStep) return;
            step.logic.out.push({
                type: 'next', types: ['next'],
                targetId: `${res.id}-${nextStep.id}`,
                rule: '', loopLimit: '', delayValue: '', delayUnit: 'days'
            });
            changed = true;
        });
    });
    if (changed) OL.persist();
    return changed;
};
// ── SHARED STATE ─────────────────────────────────────────
// The Swimlanes tab is hidden: the flow map opens on Steps, and a "flowchart" choice saved by an earlier session
// (or a link that asks for it) opens on Steps too. The Swimlanes drawing code is still here for the Board export.
const fvStartLayout = () => { const v = sessionStorage.getItem('fv_layout'); return v === 'list' || v === 'steps' || v === 'timeline' || v === 'swimlanes' ? v : 'steps'; };
if (!OL._fv) OL._fv = {
    layout: fvStartLayout(),
    zoom: 1,
    showConnections: true,
    stageFilter: '',
    globalsExpanded: false,
    searchMatches: [], searchIdx: -1,
    _searchQuery: '',
    railCollapsed: sessionStorage.getItem('fv_rail_collapsed') === 'true',
};

// Arrangement of the Steps view: 'auto' (fit the window), 'wide' (side by side) or 'tall' (one column)
// 'auto' (fit the window) | 'wide' (no limit) | 'tall' (one column) | a number: the most columns allowed across a row
const fvShapeFrom = (v) => (['auto', 'wide', 'tall'].includes(v) ? v : (Number(v) >= 1 ? Math.floor(Number(v)) : 'auto'));
// Width the Steps view lays itself out against: the whole visible screen, not the map area. The map area gets narrower
// whenever the inspector or a side panel is open, and every edit redraws the map, so measuring it made the diagram
// shrink to one column the moment a step was selected. (Printing passes its own exact column count instead.)
// It still ignores the inspector (so selecting a step never reflows the map), but it does take off the left sidebar
// and the scrollbar, which sit beside the map whatever else is open; without that the right-most column ran off the edge.
const fvLayoutWidth = () => {
    const wrap = document.getElementById('fv-canvas-wrap');
    const side = document.querySelector('.sidebar');
    const left = wrap ? wrap.getBoundingClientRect().left : (side ? side.getBoundingClientRect().right : 0);
    const SCROLLBAR = 20;
    return Math.max(320, (window.innerWidth - Math.max(0, left) - SCROLLBAR) / (OL._fv.zoom || 1));
};
if (!OL._fv.flowShape) OL._fv.flowShape = fvShapeFrom(sessionStorage.getItem('fv_flow_shape') || 'auto');
// When the window is resized in Auto, re-flow the Steps view if the number of columns that fit has changed
if (!OL._fv._resizeBound) {
    OL._fv._resizeBound = true;
    let _fvResizeTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(_fvResizeTimer);
       _fvResizeTimer = setTimeout(() => {
            if (!['steps','timeline','swimlanes'].includes(OL._fv.layout) || OL._fv.flowShape === 'wide' || OL._fv.flowShape === 'tall' || OL._fv._colsOverride) return;
            if (!document.getElementById('fv-content')) return;
            const wrap = document.getElementById('fv-canvas-wrap');
            const w = fvLayoutWidth();
            const fit = chooseCols('auto', w);
            const want = typeof OL._fv.flowShape === 'number' ? Math.min(OL._fv.flowShape, fit) : fit;
            if (want !== OL._fv._renderedCols) OL.renderVisualizer();
        }, 250);
   });
}

// ── MAIN ENTRY ────────────────────────────────────────────
// ── REMEMBERED SCROLL POSITION ───────────────────────────────────────────────
// The flow map's scroll area is rebuilt on every render (a reload, a layout switch, and now every edit made in the
// inspector), which dropped you back at the top. The position is saved per project and per view (Steps / List) and put
// back after each render. Saved in this browser only.
const FV_SCROLL_HOSTS = { canvas: 'fv-canvas-wrap', list: 'fv-list-wrap' };
const fvScrollKey = () => `fv_scroll:${getActiveClient()?.id || 'workspace'}`;
function fvReadScrollStore() { try { return JSON.parse(localStorage.getItem(fvScrollKey()) || '{}') || {}; } catch (e) { return {}; } }
function fvWriteScroll(layout, which, top, left) {
    try {
        const all = fvReadScrollStore();
        all[`${layout}:${which}`] = { top: Math.round(top), left: Math.round(left) };
        localStorage.setItem(fvScrollKey(), JSON.stringify(all));
    } catch (e) { /* storage blocked: the position just isn't remembered */ }
}
// Called right before the page is rebuilt: write down where each scroll area is now.
function fvFlushScroll() {
    Object.entries(FV_SCROLL_HOSTS).forEach(([which, id]) => {
        const el = document.getElementById(id);
        if (el && el._fvLayout && !el._fvRestoring) fvWriteScroll(el._fvLayout, which, el.scrollTop, el.scrollLeft);
    });
}
// Called after a render: start saving this (new) scroll area's position as it moves.
function fvWatchScroll() {
    const layout = OL._fv.layout;
    Object.entries(FV_SCROLL_HOSTS).forEach(([which, id]) => {
        const el = document.getElementById(id);
        if (!el || el._fvScrollWatched) return;
        el._fvScrollWatched = true;
        el._fvLayout = layout;
        let t = null;
        el.addEventListener('scroll', () => {
            if (el._fvRestoring) return;   // the page is still putting the saved position back; don't overwrite it
            clearTimeout(t);
            t = setTimeout(() => fvWriteScroll(layout, which, el.scrollTop, el.scrollLeft), 120);
        }, { passive: true });
    });
}
// Called after a render: put the saved position back. The map's height is settled by a later measuring pass, so the
// position is re-applied a few times; any scroll, click or key press by you stops that straight away.
function fvRestoreScroll() {
    const saved = fvReadScrollStore();
    Object.entries(FV_SCROLL_HOSTS).forEach(([which, id]) => {
        const el = document.getElementById(id);
        const pos = el && saved[`${OL._fv.layout}:${which}`];
        if (!pos) return;
        el._fvRestoring = true;
        let stopped = false;
        const done = () => { el._fvRestoring = false; };
        const stop = () => { stopped = true; done(); };
        ['wheel', 'pointerdown', 'keydown', 'touchstart'].forEach(ev => el.addEventListener(ev, stop, { once: true, passive: true }));
        // The map's full height arrives late on a big project (cards are measured and placed after the first draw), and a scroll position
        // beyond the height so far is clamped to the top. So the position is re-applied until the map is tall enough to hold it, then
        // for half a second more; it gives up after about 9 seconds. Until then nothing is saved over it.
        let tries = 0, reachedAt = 0;
        const iv = setInterval(() => {
            if (stopped || !document.body.contains(el)) { clearInterval(iv); done(); return; }
            el.scrollTop = pos.top; el.scrollLeft = pos.left;
            if (el.scrollHeight - el.clientHeight >= pos.top - 1) { if (!reachedAt) reachedAt = Date.now(); else if (Date.now() - reachedAt > 500) { clearInterval(iv); done(); } }
            if (++tries > 60) { clearInterval(iv); done(); }
        }, 150);
    });
}

// How far right the drawn Steps map actually reaches (canvas pixels, before zoom), counting every placed card.
function fvContentRight() {
  let right = 0;
  document.querySelectorAll('#fv-content .fv-step-card, #fv-content .fv-jump-card, #fv-content [id^="fv-reshead-"]').forEach(el => {
    const l = parseFloat(el.style.left);
    if (!Number.isFinite(l)) return;
    const w = parseFloat(el.style.width) || el.offsetWidth || 0;
    right = Math.max(right, l + w);
  });
  return right;
}

// "Fit window" finds how many columns fit by drawing the whole map, then drawing it again with one column fewer until it fits. On a big
// project that is several full draws every time the map is opened or edited. The column count it settles on is kept per project and
// window width, so the next draw starts there and normally needs one pass. If the map still runs past the edge, the search carries on
// downward as before. A kept count is not searched again until the window width, zoom or layout shape changes, or the page is reloaded.
const fvFitKey = () => `${getActiveClient()?.id || ''}|${Math.round(window.innerWidth / 40)}|${OL._fv?.zoom || 1}|${String(OL._fv?.flowShape)}`;
// Kept in this browser (localStorage) so the first draw after a reload is one pass too. A cache that cannot be read or saved only costs the extra passes.
const FV_FIT_LS = 'fv_fit_cols_v1';
function fvFitStore() {
    if (!OL._fv._fitCache) { try { OL._fv._fitCache = JSON.parse(localStorage.getItem(FV_FIT_LS) || '{}') || {}; } catch (e) { OL._fv._fitCache = {}; } }
    return new Proxy(OL._fv._fitCache, { set(t, k, v) { t[k] = v; try { localStorage.setItem(FV_FIT_LS, JSON.stringify(t)); } catch (e) { /* storage full or blocked: keep it in memory */ } return true; } });
}

export function renderVisualizer() {
  if (OL._fv) OL._fv._hadUnder = false;
  if (OL._fv && !OL._fv._fitRetry) { OL._fv._fitTries = 0; OL._fv._clampExtra = 0; OL._fv._clampTries = 0; OL._fv._gapShrink = 0; OL._fv._fitCapCols = undefined; OL._fv._fitPrevNeed = undefined; OL._fv._fitDone = false; }
  if (OL._fv && !OL._fv._fitRetry && OL._fv.layout === 'steps' && !OL._fv._colsOverride) {
    const kept = fvFitStore()[fvFitKey()];
    if (kept && kept.extra !== undefined && Number.isFinite(kept.cols) && kept.cols > 0) { OL._fv._fitCapCols = kept.cols; OL._fv._clampExtra = kept.extra || 0; OL._fv._gapShrink = kept.shrink || 0; OL._fv._fitDone = true; }      // the last fit ended here: draw it once (see fvFitKey)
  }
  if (OL._fv) OL._fv._fitRetry = false;
  const wasOpen = OL._fv._lastInspectorResId;
  const mainArea = document.getElementById('mainContent');
  if (!mainArea) return;
  fvFlushScroll();   // remember where the map is scrolled to before it is rebuilt

  document.body.classList.add('is-visualizer');
  mainArea.style.cssText = 'display:flex;flex-direction:column;height:100%;overflow:hidden;padding:0;';

  const client    = getActiveClient();
  const data      = OL.getCurrentProjectData();
  const stages    = data.stages || [];
  if (typeof OL.fvWrapCardBuilder === 'function') OL.fvWrapCardBuilder();
  fvAutoSplitAll(data.resources || []);
  const resources = (data.resources || []).filter(r => !r.isDeleted && !r.isLocked);
  if (typeof OL.fvBuildVersionLabels === 'function') OL.fvBuildVersionLabels(resources);   // person tags on version cards

  if (!OL._fv) OL._fv = {
        layout: fvStartLayout(), zoom: 1,
        showConnections: true, stageFilter: '',
        globalsExpanded: false,
        searchMatches: [], searchIdx: -1,
        _searchQuery: '',
    };

  if (OL._fv && !['steps','timeline','swimlanes'].includes(OL._fv.layout) && OL._fv.stageFilter === '__overview') OL._fv.stageFilter = '';
  // A big project opens on the stage overview (drawing every card at once took many seconds and locked the page). The choice is
  // remembered per project: "All stages & workflows" in the filter turns it off.
  if (OL._fv && !OL._fv._defaultFilterDone && client) {
    OL._fv._defaultFilterDone = true;
    let saved = null; try { saved = localStorage.getItem(`fv_stage_filter_${client.id}`); } catch (e) { /* not remembered */ }
    if (saved !== null) { if (saved && !OL._fv.stageFilter) OL._fv.stageFilter = saved; }
    else if (!OL._fv.stageFilter) {
      const wfs = data.workflows || [];
      const placedCards = wfs.reduce((n, w) => n + (w.resourceIds || []).length, 0);
      if (placedCards > 150) {
        if (OL._fv.layout === 'steps') OL._fv.stageFilter = '__overview';
      }
    }
  }
    
  // Run DAG layout for flowchart view only — steps view does its own positioning
  if (!['steps','timeline','swimlanes'].includes(OL._fv.layout)) {
    OL._fvNormalizeStepCoords();
    OL._fvComputeLayout(resources, OL._fv.stageFilter);
  }

  mainArea.innerHTML = `
    <div id="fv-shell">

      <!-- TOPBAR -->
      <div id="fv-topbar">
        <div class="fv-breadcrumb">
          <span>${client ? esc(client.meta.name) : 'Workspace'}</span>
          <span class="fv-sep">/</span>
          <span class="fv-current">Flow Map</span>
        </div>
        <div class="fv-spacer"></div>

        <button class="fv-btn fv-icon"
                onclick="OL._fv.railCollapsed = !OL._fv.railCollapsed; 
                 sessionStorage.setItem('fv_rail_collapsed', OL._fv.railCollapsed); 
                 OL.renderVisualizer();"
                title="${OL._fv.railCollapsed ? 'Expand panel' : 'Collapse panel'}">
            <i data-lucide="${OL._fv.railCollapsed ? 'panel-left-open' : 'panel-left-close'}"></i>
        </button>

        <div class="fv-search-wrap">
          <i data-lucide="search" style="width:13px;height:13px;color:var(--text-muted);flex-shrink:0;"></i>
          <input id="fv-search" type="text"
                 placeholder="Search steps…"
                 value="${esc(OL._fv._searchQuery || '')}"
                 oninput="const v=this.value;clearTimeout(OL._fvSearchT);OL._fvSearchT=setTimeout(()=>OL.fvSearch(v),180)"
                 autocomplete="off">
        </div>
        <div id="fv-search-nav"
             style="display:${OL._fv.searchMatches?.length ? 'flex' : 'none'};align-items:center;gap:4px;">
          <button class="fv-btn fv-icon" onclick="OL.fvPrevMatch()">
            <i data-lucide="chevron-left"></i>
          </button>
          <span id="fv-match-count"
                style="font-size:11px;color:var(--text-muted);min-width:32px;text-align:center;"></span>
          <button class="fv-btn fv-icon" onclick="OL.fvNextMatch()">
            <i data-lucide="chevron-right"></i>
          </button>
          <button class="fv-btn fv-icon" onclick="OL.fvClearSearch()">
            <i data-lucide="x"></i>
          </button>
          <button class="fv-toggle-btn ${OL._fv.showArchived ? 'on' : ''}"
                    onclick="OL._fv.showArchived = !OL._fv.showArchived; OL.renderVisualizer();">
              ${OL._fv.showArchived ? 'Hide Archived' : 'Show Archived'}
            </button>
        </div>

        <button id="fv-questions-btn" class="fv-toggle-btn ${OL._fv._traceOpen ? 'on' : ''}" onclick="OL.fvTraceToggle()" title="What happens when something occurs, where a form or sheet is used, where data goes">
          <i data-lucide="compass" style="width:12px;height:12px;"></i> Questions
        </button>

        <button class="fv-toggle-btn" onclick="OL.openStageManager()" title="Add, re-arrange, rename and delete stages and workflows">
          <i data-lucide="layers" style="width:12px;height:12px;"></i> Stages &amp; workflows
        </button>

        <div class="fv-divider"></div>

        <!-- Layout switcher -->
        <div class="fv-layout-toggle-group" style="display: inline-flex; background: rgba(255,255,255,0.03); border: 1px solid var(--line); border-radius: 8px; padding: 2px; gap: 2px;">
            <button class="fv-layout-btn ${OL._fv.layout === 'steps' ? 'active' : ''}" 
                    style="display: flex; align-items: center; gap: 6px; padding: 5px 10px; border: none; font-size: 11px; font-weight: 600; font-family: inherit; border-radius: 6px; cursor: pointer; transition: all 0.15s; 
                           background: ${OL._fv.layout === 'steps' ? 'rgba(61,217,197,0.15)' : 'transparent'}; 
                           color: ${OL._fv.layout === 'steps' ? 'var(--accent)' : 'var(--text-muted)'};"
                    onclick="OL._fv.layout = 'steps'; sessionStorage.setItem('fv_layout', 'steps'); OL.renderVisualizer();"
                    title="Steps View">
                <i data-lucide="hexagon" style="width: 13px; height: 13px;"></i>
                <span>Steps</span>
            </button>
        
            <button class="fv-layout-btn ${OL._fv.layout === 'list' ? 'active' : ''}" 
                    style="display: flex; align-items: center; gap: 6px; padding: 5px 10px; border: none; font-size: 11px; font-weight: 600; font-family: inherit; border-radius: 6px; cursor: pointer; transition: all 0.15s; 
                           background: ${OL._fv.layout === 'list' ? 'rgba(61,217,197,0.15)' : 'transparent'}; 
                           color: ${OL._fv.layout === 'list' ? 'var(--accent)' : 'var(--text-muted)'};"
                    onclick="OL._fv.layout = 'list'; sessionStorage.setItem('fv_layout', 'list'); OL.renderVisualizer();"
                    title="List View">
                <i data-lucide="list" style="width: 13px; height: 13px;"></i>
                <span>List</span>
            </button> 
            <button class="fv-layout-btn ${OL._fv.layout === 'timeline' ? 'active' : ''}" 
                    style="display: flex; align-items: center; gap: 6px; padding: 5px 10px; border: none; font-size: 11px; font-weight: 600; font-family: inherit; border-radius: 6px; cursor: pointer;
                           background: ${OL._fv.layout === 'timeline' ? 'rgba(61,217,197,0.15)' : 'transparent'}; 
                           color: ${OL._fv.layout === 'timeline' ? 'var(--accent)' : 'var(--text-muted)'};"
                    onclick="OL._fv.layout = 'timeline'; sessionStorage.setItem('fv_layout', 'timeline'); OL.renderVisualizer();"
                    title="Timeline view">
                <i data-lucide="calendar-range" style="width: 13px; height: 13px;"></i>
                <span>Timeline</span>
            </button>
            <button class="fv-layout-btn ${OL._fv.layout === 'swimlanes' ? 'active' : ''}" 
                    style="display: flex; align-items: center; gap: 6px; padding: 5px 10px; border: none; font-size: 11px; font-weight: 600; font-family: inherit; border-radius: 6px; cursor: pointer;
                           background: ${OL._fv.layout === 'swimlanes' ? 'rgba(61,217,197,0.15)' : 'transparent'}; 
                           color: ${OL._fv.layout === 'swimlanes' ? 'var(--accent)' : 'var(--text-muted)'};"
                    onclick="OL._fv.layout = 'swimlanes'; sessionStorage.setItem('fv_layout', 'swimlanes'); OL.renderVisualizer();"
                    title="Swimlanes view">
                <i data-lucide="rows-3" style="width: 13px; height: 13px;"></i>
                <span>Swimlanes</span>
            </button>
        </div>

        <button class="fv-layout-btn" title="Show or hide the resource names above each column"
                style="display:flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--line);font-size:11px;font-weight:600;font-family:inherit;border-radius:8px;cursor:pointer;background:transparent;color:${OL.fvShowResNames() ? 'var(--accent)' : 'var(--text-muted)'};"
                onclick="OL.fvToggleResNames()">
            <i data-lucide="${OL.fvShowResNames() ? 'eye' : 'eye-off'}" style="width:13px;height:13px;"></i><span>Column names</span>
        </button>

        <button class="fv-layout-btn" title="Draw the copies of the same steps that follow each fallback (search by name, then email, then phone) once"
                style="display:flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--line);font-size:11px;font-weight:600;font-family:inherit;border-radius:8px;cursor:pointer;background:transparent;color:${OL.fvMergeTailsOn && OL.fvMergeTailsOn() ? 'var(--accent)' : 'var(--text-muted)'};"
                onclick="OL.fvToggleMergeTails()">
            <i data-lucide="merge" style="width:13px;height:13px;"></i><span>Merge repeats</span>
        </button>

        <button class="fv-toggle-btn" onclick="OL.openGroupVersions()" title="Combine the matching steps of several versions of one flow (one per advisor, account...)">
          <i data-lucide="git-merge" style="width:12px;height:12px;"></i> Group versions
        </button>

        ${OL._fv.onlyRes ? `<button class="fv-toggle-btn on" title="Back to the whole map" onclick="OL._fv.onlyRes=''; OL.renderVisualizer();"><i data-lucide="x"></i><span>Only: ${esc(String(((OL.getCurrentProjectData && OL.getCurrentProjectData().resources) || []).find(r => String(r.id) === String(OL._fv.onlyRes))?.name || 'this Zap').slice(0, 30))}</span></button>` : ''}
        <!-- Stage filter -->
        <select id="fv-stage-filter" class="fv-select"
                onchange="OL._fv.stageFilter = this.value; try{localStorage.setItem('fv_stage_filter_${client ? esc(client.id) : ''}', this.value)}catch(e){} OL.renderVisualizer();">
          <option value="__overview" ${OL._fv.stageFilter === '__overview' ? 'selected' : ''}>Stage overview</option>
          <option value="" ${!OL._fv.stageFilter ? 'selected' : ''}>All stages & workflows</option>
          ${stages.map(s => {
            const stageWorkflows = (OL.getWorkflows() || []).filter(w => w.stageId === s.id);
            const stageSelected  = OL._fv.stageFilter === `stage-${s.id}`;
            return `
              <option value="stage-${esc(s.id)}" ${stageSelected ? 'selected' : ''}>
                ${esc(s.name)}
              </option>
              ${stageWorkflows.map(wf => `
                <option value="${esc(wf.id)}" ${OL._fv.stageFilter === wf.id ? 'selected' : ''}>
                  &nbsp;&nbsp;↳ ${esc(wf.name)}
                </option>
              `).join('')}
            `;
          }).join('')}
        </select>

        <!-- Globals toggle (flowchart only) -->
        ${OL._fv.layout === 'flowchart' ? `
          <button class="fv-toggle-btn ${OL._fv.globalsExpanded ? 'on' : ''}"
                  onclick="OL._fv.globalsExpanded=!OL._fv.globalsExpanded; OL.renderVisualizer();">
            <i data-lucide="globe"></i>
            Globals ${OL._fv.globalsExpanded ? 'On' : 'Off'}
          </button>
        ` : ''}

        <!-- Steps view controls -->
        ${OL._fv.layout === 'steps' ? `
          <!-- Arrangement: fit the window, or force side by side / one column -->
          <select class="fv-select" style="max-width:140px;" title="How the diagram is arranged: fit the window, or the most columns allowed across a row"
                  onchange="OL.fvSetFlowShape(this.value)">
            <option value="auto" ${OL._fv.flowShape === 'auto' ? 'selected' : ''}>Fit window</option>
            <option value="wide" ${OL._fv.flowShape === 'wide' ? 'selected' : ''}>Side by side</option>
            ${[6, 5, 4, 3, 2].map((n) => `<option value="${n}" ${OL._fv.flowShape === n ? 'selected' : ''}>Up to ${n} columns</option>`).join('')}
            <option value="tall" ${OL._fv.flowShape === 'tall' ? 'selected' : ''}>One column</option>
          </select>
        ` : ''}

        <div class="fv-divider"></div>

        <!-- Step Expand button-->
        ${OL._fv.layout === 'flowchart' ? `
          <button class="fv-toggle-btn ${OL._fv.stepsExpanded ? 'on' : ''}"
                  onclick="OL._fv.stepsExpanded=!OL._fv.stepsExpanded; OL.renderVisualizer();"
                  title="Show steps inside cards">
            <i data-lucide="list"></i>
            Steps ${OL._fv.stepsExpanded ? 'On' : 'Off'}
          </button>
        ` : ''}

        <!-- Zoom -->
        <button class="fv-btn fv-icon" onclick="OL.fvZoom(-0.12)">
          <i data-lucide="minus"></i>
        </button>
        <span id="fv-zoom-label"
              style="font-size:11px;font-weight:600;color:var(--text-dim);min-width:38px;text-align:center;">
          ${Math.round((OL._fv.zoom||1)*100)}%
        </span>
        <button class="fv-btn fv-icon" onclick="OL.fvZoom(0.12)">
          <i data-lucide="plus"></i>
        </button>
      </div>

        <div class="fv-divider"></div>
        <button class="fv-btn" style="gap:6px;" title="Frame out a process quickly: type steps, see the chain" onclick="OL.openFrameOut()">
            <i data-lucide="pen-line" style="width:13px;height:13px;"></i>
            Frame out
        </button>
        <button class="fv-btn" style="gap:6px;" title="Every question, action item and note from your review sessions" onclick="OL.fvToggleItemsDrawer()">
            <i data-lucide="flag" style="width:13px;height:13px;"></i>
            Questions &amp; actions
            <span id="fv-items-count" class="fv-items-count" style="display:${(typeof OL.fvItemsOpenCount === 'function' && OL.fvItemsOpenCount()) ? 'inline-block' : 'none'};">${typeof OL.fvItemsOpenCount === 'function' ? OL.fvItemsOpenCount() : 0}</span>
        </button>
        <div style="position:relative;display:inline-flex;">
            <button class="fv-btn" style="gap:6px;"
                    id="fv-print-btn"
                    onclick="OL._fvTogglePrintMenu()">
                <i data-lucide="printer" style="width:13px;height:13px;"></i>
                Export PDF
            </button>
            <div id="fv-print-menu" style="
                display:none;position:absolute;top:calc(100% + 6px);right:0;
                background:var(--panel);border:1px solid var(--panel-border);
                border-radius:10px;padding:6px;z-index:100;min-width:160px;
                box-shadow:0 8px 24px rgba(0,0,0,0.3);">
                ${[
                    { view:'flowchart', icon:'columns-3',   label:'Board View' },
                    { view:'list',      icon:'list',         label:'List View' },
                    { view:'steps',     icon:'hexagon',      label:'Steps View' },
                    { view:'diagram-portrait',  icon:'workflow', label:'Flow diagram (portrait)',  call:"OL.printFlowDiagram('portrait')" },
                    { view:'diagram-landscape', icon:'workflow', label:'Flow diagram (landscape)', call:"OL.printFlowDiagram('landscape')" },
                 ].map(v => `
                    <div onmousedown="event.preventDefault();${v.call || `OL.printFlowMap('${v.view}')`};document.getElementById('fv-print-menu').style.display='none';"
                          style="display:flex;align-items:center;gap:10px;padding:9px 12px;
                                 border-radius:7px;cursor:pointer;transition:background 0.12s;"
                          onmouseover="this.style.background='var(--panel-soft)'"
                         onmouseout="this.style.background='transparent'">
                        <i data-lucide="${v.icon}" style="width:13px;height:13px;color:var(--accent);flex-shrink:0;"></i>
                        <span style="font-size:12px;font-weight:600;color:var(--text-main);">${v.label}</span>
                    </div>
                `).join('')}
            </div>
        </div>

      <!-- BODY -->
      <div id="fv-body">

        <!-- Workbench icon rail -->
        <div id="fv-wb-rail"
             ondragover="event.preventDefault(); this.style.background='rgba(61,217,197,0.15)';"
             ondragleave="this.style.background='';"
             ondrop="event.preventDefault(); this.style.background=''; 
                     const id=event.dataTransfer.getData('application/fv-resource'); 
                     if(id) OL._fvUnmapResource(id);">
        
            <div class="fv-wb-icon ${OL._fv._wbTab==='unplaced' ?'active':''}"
                  onclick="OL._fvToggleWb('unplaced')" title="Unplaced">
              <i data-lucide="inbox"></i>
            </div>
            <div class="fv-wb-icon ${OL._fv._wbTab==='flows' ?'active':''}"
                  onclick="OL._fvToggleWb('flows')" title="Flows">
              <i data-lucide="workflow"></i>
            </div>
            <div class="fv-wb-icon ${OL._fv._wbTab==='assets' ?'active':''}"
                  onclick="OL._fvToggleWb('assets')" title="Assets">
              <i data-lucide="database"></i>
            </div>
            <div class="fv-wb-icon ${OL._fv._wbTab==='guides' ?'active':''}"
                  onclick="OL._fvToggleWb('guides')" title="Guides">
              <i data-lucide="book-open"></i>
            </div>
            <div class="fv-wb-icon ${OL._fv._wbTab==='data' ?'active':''}"
                  onclick="OL._fvToggleWb('data')" title="Data">
              <i data-lucide="tag"></i>
            </div>
        </div>
        <!-- Workbench drawer -->
        <div id="fv-wb-drawer" class="${OL._fv._wbTab ? 'open' : ''}"
             ondragover="event.preventDefault(); event.stopPropagation(); this.style.background='rgba(61,217,197,0.08)';"
             ondragleave="if(!this.contains(event.relatedTarget)){this.style.background='';}"
             ondrop="OL._fvHandleDrawerDrop(event)"">
          <div class="fv-wb-header">
            <span class="fv-wb-title">${OL._fv._wbTab ? OL._fv._wbTab.charAt(0).toUpperCase() + OL._fv._wbTab.slice(1) : ''}</span>
            <button class="fv-btn fv-icon" onclick="OL._fvToggleWb(null)">
              <i data-lucide="x"></i>
            </button>
          </div>
          <div id="fv-wb-content"></div>
        </div>

        <!-- Lane rail (flowchart + list only) -->
        ${!['steps','timeline','swimlanes'].includes(OL._fv.layout) ? `
          <div id="fv-lane-rail"></div>
        ` : ''}

        <!-- Main canvas -->
        <div id="fv-canvas-wrap"
             onclick="OL._fvHandleCanvasClick(event)">
          <div id="fv-canvas">
            <svg id="fv-svg-layer"></svg>
            <div id="fv-content"></div>
          </div>
        </div>

      </div>
    </div>
  `;
    
   const realInspector = document.getElementById('inspector-panel');
    if (realInspector) {
      realInspector.id = 'v2-inspector-panel';
      // Ensure inspector-content exists inside it
      if (!document.getElementById('inspector-content')) {
        const scrollContent = realInspector.querySelector('.inspector-scroll-content');
        if (scrollContent) {
          scrollContent.innerHTML = '<div id="inspector-content"></div>';
        }
      }
    }

  if (window.lucide) lucide.createIcons();

  // Render content based on layout
  if (OL._fv.layout === 'flowchart') {
    OL._fvRenderFlowchart(stages, resources);
  } else if (OL._fv.layout === 'timeline') {
    OL.fvRenderTimeline(resources);
  } else if (OL._fv.layout === 'swimlanes') {
    OL.fvRenderSwimlanes(resources);
  } else if (OL._fv.layout === 'steps') {
    OL._fvRenderSteps(resources);
  } else {
    OL._fvRenderList(stages, resources);
  }

  // Fit window: if the drawn map still reaches past the visible width, take a column off and draw again.
  // If taking a column off does not make the map any narrower, the overflow is not about columns: go back and stop.
  if (OL._fv.layout === 'steps' && !OL._fv._colsOverride && OL._fv.flowShape !== 'wide' && OL._fv.flowShape !== 'tall' && !OL._fv._fitDone) {
    const need = fvContentRight() + 48;   // 48 = the map's right padding (PAD_X)
    const have = fvLayoutWidth();
    const cols = OL._fv._renderedCols;
    const prev = OL._fv._fitPrevNeed;
    // still over the edge: narrow the gutters between columns a little (the over-hang is spread across about four columns), up to 32px
    if (need > have + 2 && (OL._fv._gapShrink || 0) < 32) {
      OL._fv._gapShrink = Math.min(32, (OL._fv._gapShrink || 0) + Math.ceil((need - have) / 4) + 1);
      OL._fv._fitRetry = true;
      return OL.renderVisualizer();
    }
    // a process stacked under its caller (see _fvRenderSteps) slides left by what is still over, up to three times, before columns are taken off
    if (need > have + 2 && OL._fv._hadUnder && (OL._fv._clampTries || 0) < 3) {
      OL._fv._clampTries = (OL._fv._clampTries || 0) + 1;
      OL._fv._clampExtra = (OL._fv._clampExtra || 0) + (need - have);
      OL._fv._fitRetry = true;
      return OL.renderVisualizer();
    }
    if (prev !== undefined && need >= prev - 1) {
      OL._fv._fitCapCols = cols + 1; OL._fv._fitDone = true; OL._fv._fitRetry = true; OL._fv._fitPrevNeed = undefined;
      fvFitStore()[fvFitKey()] = { cols: cols + 1 };
      return OL.renderVisualizer();
    }
    if (need > have + 2 && Number.isFinite(cols) && cols > 1) {
      if ((OL._fv._fitTries || 0) >= 8) throw new Error('Flow map Fit window: the diagram still runs past the visible width after 8 attempts.');
      OL._fv._fitTries = (OL._fv._fitTries || 0) + 1;
      OL._fv._fitPrevNeed = need;
      OL._fv._fitCapCols = cols - 1;
      OL._fv._fitRetry = true;
      return OL.renderVisualizer();
    }
    OL._fv._fitPrevNeed = undefined;
    if (Number.isFinite(cols) && cols > 0) fvFitStore()[fvFitKey()] = { cols, extra: OL._fv._clampExtra || 0, shrink: OL._fv._gapShrink || 0 };       // it fits: keep this count for the next draw
  }

  // Populate workbench if open
  if (OL._fv._wbTab) OL._fvPopulateWb(OL._fv._wbTab, resources);
  if (typeof OL.fvShowBackPill === 'function') OL.fvShowBackPill();      // the Back pill from a "See ..." jump survives a redraw

  // Setup interactions
  OL._fvSetupZoom();
  if (!['steps','timeline','swimlanes'].includes(OL._fv.layout)) {
    OL._fvSyncRailHeights();
    OL._fvSetupRailScroll();
  }

 if (wasOpen) {
    requestAnimationFrame(() => {
        OL._fvOpenStepsList(wasOpen);
    });
  }

  fvWatchScroll();
  fvRestoreScroll();
  if (OL._fv._traceOpen && typeof OL.fvTraceRender === 'function') OL.fvTraceRender();      // the Questions panel survives a redraw of the map
};

export function _fvTogglePrintMenu() {
    const menu = document.getElementById('fv-print-menu');
    if (!menu) return;
    const isOpen = menu.style.display === 'block';
    menu.style.display = isOpen ? 'none' : 'block';
    if (!isOpen) {
        setTimeout(() => {
            document.addEventListener('click', function closePrintMenu(e) {
                const btn = document.getElementById('fv-print-btn');
                if (!menu.contains(e.target) && btn && !btn.contains(e.target)) {
                    menu.style.display = 'none';
                    document.removeEventListener('click', closePrintMenu);
                }
            });
        }, 50);
    }
};

export function _fvHandleDrawerDrop(event) {
    event.preventDefault();
    event.stopPropagation();
    const drawer = event.currentTarget;
    drawer.style.background = '';
    const resId = event.dataTransfer.getData('application/fv-resource') 
               || event.dataTransfer.getData('text/plain');
    if (resId) OL._fvUnmapResource(resId);
};

export function _fvRenderFlowchart(stages, resources) {
  const body = document.getElementById('fv-body');
  if (!body) return;

  // Remove any previous rail/canvas before injecting fresh ones
  ['fv-lane-rail', 'fv-canvas-wrap'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.remove();
  });

  const html = OL._fvBuildFlowchartShell(stages, resources);
  const temp = document.createElement('div');
  temp.innerHTML = html;

  // Just append — inspector is now in the grid, not in fv-body
  while (temp.firstChild) {
    body.appendChild(temp.firstChild);
  }

  if (window.lucide) lucide.createIcons();
  OL._fvSyncRailHeights();
  OL._fvSetupRailScroll();
};

// A resource's heading in the List view: its name, with its callouts (templates, sheets, docs, folders) under it.
function _fvListResHead(res) {
  const tc = OL._fvGetType ? OL._fvGetType(res.type) : { color: 'var(--accent)' };
  return `<div class="fv-list-res-head fv-callout-host" id="fv-list-res-${res.id}" data-res-id="${res.id}" onclick="event.stopPropagation()">
    <div class="fv-list-res-title"><span class="fv-list-res-dot" style="background:${tc.color};"></span><span class="fv-rename-target" data-fv-rename="resource" data-id="${esc(res.id)}" title="Double-click to rename">${esc(res.name)}</span>${typeof OL.fvUsedChip === 'function' ? OL.fvUsedChip(res) : ''}</div>
    ${typeof OL.fvCalloutStrip === 'function' ? OL.fvCalloutStrip(res) : ''}
  </div>`;
}

export function _fvRenderList(stages, resources) {
  const body = document.getElementById('fv-body');
  if (!body) return;

  // Remove previous content
  ['fv-list-wrap', 'fv-lane-rail', 'fv-canvas-wrap'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.remove();
  });

  const html = OL._fvBuildListShell(stages, resources);
  const temp = document.createElement('div');
  temp.innerHTML = html;

  while (temp.firstChild) {
    body.appendChild(temp.firstChild);
  }

  if (window.lucide) lucide.createIcons();
};

// ══════════════════════════════════════════════
// FLOWCHART VIEW
// ══════════════════════════════════════════════

export function _fvBuildFlowchartShell(stages, resources) {
  const data      = OL.getCurrentProjectData();
  if (!data.workflows) data.workflows = [];
  const workflows = data.workflows;
  const filter    = OL._fv.stageFilter || '';
  const expanded  = OL._fv.globalsExpanded || false;

  const globalResources = resources.filter(r => r.isGlobal);
  const globalIds       = new Set(globalResources.map(r => String(r.id)));

  // Build global stage count map
  const globalStageCount = {};
  globalResources.forEach(gr => {
    globalStageCount[String(gr.id)] = 0;
    stages.forEach(s => {
      const stageRes = resources.filter(r => r.stageId === s.id && !globalIds.has(String(r.id)));
      const referenced = stageRes.some(r =>
        (r.steps||[]).some(step =>
          (step.logic?.out||[]).some(out => {
            const lastH = OL._refSplitIdx(String(out.targetId||''));
            return lastH !== -1 && out.targetId.substring(0, lastH) === String(gr.id);
          })
        )
      );
      if (referenced) globalStageCount[String(gr.id)]++;
    });
  });

  // Determine which stages/workflows to show based on filter
  // filter can be 'stage-{id}' or 'wf-{id}' or ''
  const isWfFilter    = filter.startsWith('wf-');
  const isStageFilter = filter.startsWith('stage-');
  const filteredWfId  = isWfFilter ? filter : null;
  const filteredStageId = isStageFilter ? filter.replace('stage-', '') : null;

  let railHtml  = '';
  let lanesHtml = '';
  let globalCardNum = 0;

  // ── COLORS for workflows ─────────────────────────────
  const WF_COLORS = [
    '#3dd9c5','#7c3aed','#f97316','#38bdf8',
    '#a78bfa','#fb923c','#10b981','#f43f5e'
  ];

  const displayStages = [...stages];

  displayStages.forEach((stage, si) => {
    if (filteredStageId && stage.id !== filteredStageId) return;

    // Get workflows for this stage
    const stageWorkflows = workflows.filter(w => w.stageId === stage.id);

    // Get unassigned resources for this stage
    const assignedResIds = new Set(
      stageWorkflows.flatMap(w => w.resourceIds || [])
    );
    const unassignedRes = resources.filter(r =>
      r.stageId === stage.id &&
      !globalIds.has(String(r.id)) &&
      !assignedResIds.has(String(r.id))
    );

    // Skip stage if wf filter and no matching workflow
    if (filteredWfId) {
      const hasMatchingWf = stageWorkflows.some(w => w.id === filteredWfId);
      if (!hasMatchingWf) return;
    }

    // ── RAIL: Stage header ───────────────────────────────
    railHtml += `
      <div class="fv-rail-stage-group"
           draggable="true"
           ondragstart="OL._fvRailDragStart(event, 'stage', '${stage.id}')"
           ondragover="event.preventDefault(); this.classList.add('fv-rail-drag-over')"
           ondragleave="this.classList.remove('fv-rail-drag-over')"
           ondrop="this.classList.remove('fv-rail-drag-over'); OL._fvRailDrop(event, 'stage', '${stage.id}')">
        <div style="padding:8px 10px 3px;display:flex;align-items:center;gap:6px;cursor:grab;">
          <span style="opacity:0.2;font-size:12px;">⠿</span>
          <span contenteditable="true"
                style="font-size:9px;font-weight:700;text-transform:uppercase;
                       letter-spacing:0.1em;color:rgba(255,255,255,0.25);
                       outline:none;flex:1;"
                onblur="OL._fvEditStageName('${stage.id}', this.innerText.trim())">
            ${esc(stage.name)}
          </span>
        </div>
    `;
    // ── RAIL: Workflow entries ───────────────────────────
    stageWorkflows.forEach((wf, wfi) => {
      if (filteredWfId && wf.id !== filteredWfId) return;
      const wfColor  = wf.color || WF_COLORS[wfi % WF_COLORS.length];
      const isActive = OL._fv.stageFilter === wf.id;
      const wfRes    = (wf.resourceIds || [])
        .map(id => resources.find(r => String(r.id) === id))
        .filter(Boolean);
        
        railHtml += `
          <div class="fv-rail-wf-item"
               draggable="true"
               ondragstart="OL._fvRailDragStart(event, 'workflow', '${wf.id}', '${stage.id}')"
               ondragover="event.preventDefault(); event.stopPropagation(); this.classList.add('fv-rail-drag-over')"
               ondragleave="this.classList.remove('fv-rail-drag-over')"
               ondrop="event.stopPropagation(); this.classList.remove('fv-rail-drag-over'); OL._fvRailDrop(event, 'workflow', '${wf.id}', '${stage.id}')"
               style="padding:5px 10px 5px 16px;display:flex;align-items:center;gap:6px;cursor:grab;
                      border-left:3px solid ${isActive ? wfColor : 'transparent'};
                      background:${isActive ? `${wfColor}15` : 'transparent'};">
            <span style="opacity:0.2;font-size:11px;">⠿</span>
            <div style="width:8px;height:8px;border-radius:50%;background:${wfColor};flex-shrink:0;"></div>
            <span style="font-size:10px;font-weight:500;color:${isActive ? wfColor : 'rgba(255,255,255,0.5)'};flex:1;
                         white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"
                  onclick="OL._fv.stageFilter='${wf.id}';OL.renderVisualizer();">
              ${esc(wf.name)}
            </span>
            <span style="font-size:9px;color:rgba(255,255,255,0.2);">${wfRes.length}</span>
          </div>
        `;

      // Rail: resources within workflow
      wfRes.forEach(res => {
        const tc = OL._fvGetType(res.type);
        railHtml += `
          <div style="padding:3px 10px 3px 22px;display:flex;align-items:center;gap:5px;
                      cursor:pointer;transition:background 0.12s;"
               onclick="OL._fvOpenStepsList('${res.id}')"
               onmouseover="this.style.background='rgba(255,255,255,0.03)'"
               onmouseout="this.style.background='transparent'">
            <div style="width:5px;height:5px;border-radius:50%;
                        background:${tc.color};flex-shrink:0;"></div>
            <span style="font-size:10px;color:rgba(255,255,255,0.3);
                         white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
              ${esc(res.name.substring(0, 18))}
            </span>
          </div>
        `;
      });
    });

    // Rail: unassigned
    if (unassignedRes.length > 0 && !filteredWfId) {
      railHtml += `
        <div style="padding:5px 10px;display:flex;align-items:center;gap:6px;opacity:0.5;">
          <div style="width:8px;height:8px;border-radius:50%;
                      background:#6b7280;flex-shrink:0;"></div>
          <span style="font-size:10px;color:rgba(255,255,255,0.3);">
            Unassigned
          </span>
          <span style="font-size:9px;color:rgba(255,255,255,0.2);">
            ${unassignedRes.length}
          </span>
        </div>
      `;
    }
    railHtml += `</div>`; // close fv-rail-stage-group
      
    // ── CANVAS: Stage header ─────────────────────────────
    lanesHtml += `
      <div style="padding:8px 16px;background:var(--panel);
                  border-bottom:0.5px solid var(--panel-border);
                  display:flex;align-items:center;gap:8px;
                  position:sticky;top:0;z-index:10;">
        <div style="width:20px;height:20px;border-radius:5px;
                    background:#3dd9c5;color:var(--panel);font-size:9px;
                    font-weight:700;display:flex;align-items:center;
                    justify-content:center;flex-shrink:0;">
          ${si + 1}
        </div>
        <span contenteditable="true"
              style="font-size:12px;font-weight:500;color:var(--text-main);outline:none;
                     border-bottom:1px dashed transparent;transition:border-color 0.2s;"
              onfocus="this.style.borderColor='#3dd9c5'"
              onblur="this.style.borderColor='transparent';OL._fvEditStageName('${stage.id}', this.innerText.trim())">
          ${esc(stage.name)}
        </span>
        <div style="display:flex;align-items:center;gap:4px;margin-left:auto;">
          <button onclick="OL._fvCreateWorkflow('${stage.id}')"
                  style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px;
                         border-radius:6px;border:0.5px solid var(--panel-border);background:var(--panel-soft);
                         color:var(--text-dim);font-size:10px;cursor:pointer;">
            <i data-lucide="plus" style="width:10px;height:10px;"></i> Workflow
          </button>
          <button onclick="OL.addStageBetween(${si})"
                  style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px;
                         border-radius:6px;border:0.5px solid var(--panel-border);background:var(--panel-soft);
                         color:var(--text-dim);font-size:10px;cursor:pointer;"
                  title="Add stage before">
            <i data-lucide="plus-circle" style="width:10px;height:10px;"></i>
          </button>

          <button onclick="OL._fvDeleteStage('${stage.id}')"
                  style="display:inline-flex;align-items:center;gap:4px;padding:4px 8px;
                         border-radius:6px;border:0.5px solid rgba(239,68,68,0.3);
                         background:rgba(239,68,68,0.06);
                         color:#ef4444;font-size:10px;cursor:pointer;"
                  title="Delete stage">
            <i data-lucide="trash-2" style="width:10px;height:10px;"></i>
          </button>
        </div>
      </div>
    `;

    // ── CANVAS: Workflow swimlanes ───────────────────────
    stageWorkflows.forEach((wf, wfi) => {
      if (filteredWfId && wf.id !== filteredWfId) return;
      const wfColor = wf.color || WF_COLORS[wfi % WF_COLORS.length];
      const wfRes   = (wf.resourceIds || [])
        .map(id => resources.find(r => String(r.id) === id))
        .filter(Boolean);

      // Build globals for this workflow's resources
      const wfGlobals = globalResources.filter(gr =>
        wfRes.some(r =>
          (r.steps||[]).some(step =>
            (step.logic?.out||[]).some(out => {
              const lastH = OL._refSplitIdx(String(out.targetId||''));
              return lastH !== -1 && out.targetId.substring(0, lastH) === String(gr.id);
            })
          )
        )
      );

      const cardsHtml = wfRes.map((res, idx) => {
            globalCardNum++;
            return `
                <div class="fv-card-slot"
                     ondragover="event.preventDefault(); event.stopPropagation();
                                 this.classList.add('fv-insert-before');"
                     ondragleave="this.classList.remove('fv-insert-before')"
                     ondrop="this.classList.remove('fv-insert-before');
                             OL._fvDropAtIndex(event, '${stage.id}', '${wf.id}', ${idx});"
                     style="position:relative;">
                    ${OL._fvBuildCard(res, globalCardNum, false, 0)}
                </div>
            `;
        }).join('') + `
            <div class="fv-card-slot"
                 ondragover="event.preventDefault(); event.stopPropagation();
                             this.classList.add('fv-insert-before');"
                 ondragleave="this.classList.remove('fv-insert-before')"
                 ondrop="this.classList.remove('fv-insert-before');
                         OL._fvDropAtIndex(event, '${stage.id}', '${wf.id}', ${wfRes.length});"
                 style="position:relative;min-width:20px;min-height:80px;flex-shrink:0;">
            </div>
        `;

      const globalsHtml = expanded ? wfGlobals.map(gr => {
        globalCardNum++;
        return OL._fvBuildCard(gr, globalCardNum, true, globalStageCount[String(gr.id)] || 1);
      }).join('') : wfGlobals.map(gr => {
        const tc = OL._fvGetType(gr.type);
        const stageCount = globalStageCount[String(gr.id)] || 1;
        return `
          <div class="fv-global-chip"
               onclick="OL.openInspector('${gr.id}', null, 'cards')"
               title="${esc(gr.name)} — used in ${stageCount} workflow${stageCount !== 1 ? 's' : ''}">
            <div class="fv-global-chip-icon" style="background:${tc.color};">${tc.abbr}</div>
            <span>${esc(gr.name.substring(0, 20))}</span>
            <span class="fv-global-chip-count">×${stageCount}</span>
          </div>
        `;
      }).join('');

      lanesHtml += `
        <div class="fv-swimlane" id="fv-lane-${wf.id}"
             data-stage-id="${stage.id}"
             data-wf-id="${wf.id}"
             onclick="OL._fvHandleCanvasClick(event)"
             ondragover="OL._fvLaneDragOver(event)"
             ondragleave="OL._fvLaneDragLeave(event)"
             ondrop="OL._fvLaneDrop(event, '${stage.id}', '${wf.id}')">
            <div style="display:flex;align-items:center;gap:8px;width:100%;
                        margin-bottom:10px;padding-bottom:8px;
                        border-bottom:0.5px solid var(--line);">
                <div style="width:10px;height:10px;border-radius:50%;
                            background:${wfColor};flex-shrink:0;"></div>
                <span contenteditable="true"
                      style="font-size:11px;font-weight:500;color:var(--text-dim);outline:none;"
                      onblur="OL.renameWorkflow('${wf.id}', this.innerText.trim())">
                    ${esc(wf.name)}
                </span>
                <span style="font-size:10px;color:var(--text-muted);">
                    ${wfRes.length} resource${wfRes.length !== 1 ? 's' : ''}
                </span>
                <button class="fv-btn" style="margin-left:auto;font-size:9px;padding:2px 6px;"
                        onclick="event.stopPropagation(); OL._fvAddResourceToWorkflow('${wf.id}')">
                    <i data-lucide="plus" style="width:10px;height:10px;"></i> Add Resource
                </button>
                <button class="fv-btn" style="font-size:9px;padding:2px 6px;color:#ef4444;"
                        onclick="event.stopPropagation(); OL.deleteWorkflow('${wf.id}')">
                    <i data-lucide="trash-2" style="width:10px;height:10px;"></i>
                </button>
            </div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-start;">
                ${cardsHtml}
                ${globalsHtml}
            </div>
            ${(wfRes.length === 0 && wfGlobals.length === 0) ? `
                <div style="font-size:11px;color:var(--text-muted);font-style:italic;
                            border:1px dashed var(--panel-border);border-radius:8px;
                            text-align:center;padding:20px;
                            pointer-events:none;">
                    Drag resources here or click + Add
                </div>
            ` : ''}
        </div>
    `;
    });

    // ── CANVAS: Unassigned resources ─────────────────────
    if (unassignedRes.length > 0 && !filteredWfId) {
      lanesHtml += `
        <div class="fv-swimlane" id="fv-lane-unassigned-${stage.id}"
             data-stage-id="${stage.id}"
             style="opacity:0.7;"
             ondragover="OL._fvLaneDragOver(event)"
             ondragleave="OL._fvLaneDragLeave(event)"
             ondrop="OL._fvLaneDrop(event, '${stage.id}', null)">
          <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px;">
            <div style="width:8px;height:8px;border-radius:50%;
                        background:var(--text-muted);flex-shrink:0;"></div>
            <span style="font-size:11px;color:var(--text-muted);">Unassigned</span>
            <span style="font-size:10px;color:var(--line);">
              ${unassignedRes.length} resource${unassignedRes.length !== 1 ? 's' : ''}
            </span>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            ${unassignedRes.map(res => {
              globalCardNum++;
              return OL._fvBuildCard(res, globalCardNum, false, 0);
            }).join('')}
          </div>
        </div>
      `;
    }
  });

  // ── ADD STAGE AT END ─────────────────────────────────
  const railCollapsed = OL._fv.railCollapsed;

  return `
    <div id="fv-lane-rail"
         style="width:${railCollapsed ? '32px' : '140px'};
                min-width:${railCollapsed ? '32px' : '140px'};
                transition:width 0.25s ease, min-width 0.25s ease;
                overflow:hidden;">
        ${railCollapsed ? `
            <div style="display:flex;flex-direction:column;align-items:center;
                        padding:8px 0;gap:4px;">
                <button onclick="OL._fv.railCollapsed=false;OL.renderVisualizer();"
                        style="width:24px;height:24px;border:none;
                               background:rgba(255,255,255,0.08);
                               border-radius:6px;cursor:pointer;
                               color:rgba(255,255,255,0.4);
                               display:flex;align-items:center;justify-content:center;
                               margin-bottom:6px;">
                    <i data-lucide="panel-left-open" style="width:13px;height:13px;"></i>
                </button>
                ${displayStages.flatMap(stage => {
                    const stageWorkflows = workflows.filter(w => w.stageId === stage.id);
                    return stageWorkflows.map((wf, wfi) => {
                        const wfColor = wf.color || WF_COLORS[wfi % WF_COLORS.length];
                        return `
                            <div title="${esc(wf.name)}"
                                 onclick="OL._fv.stageFilter='${wf.id}';OL._fv.railCollapsed=false;OL.renderVisualizer();"
                                 style="width:10px;height:10px;border-radius:50%;
                                        background:${wfColor};cursor:pointer;flex-shrink:0;
                                        transition:transform 0.15s;"
                                 onmouseover="this.style.transform='scale(1.4)'"
                                 onmouseout="this.style.transform='scale(1)'">
                            </div>
                        `;
                    });
                }).join('')}
                <div title="Unassigned"
                     style="width:8px;height:8px;border-radius:50%;
                            background:#6b7280;opacity:0.4;margin-top:4px;">
                </div>
            </div>
        ` : `
            ${railHtml}
            <div style="padding:8px 10px;">
                <button class="fv-lane-action-btn"
                        style="width:100%;justify-content:center;opacity:0.5;"
                        onclick="OL.addStageBetween(${displayStages.length})"
                        title="Add stage at end">
                    <i data-lucide="plus"></i>
                </button>
            </div>
        `}
    </div>
    <div id="fv-canvas-wrap"
         onclick="OL._fvHandleCanvasClick(event)">
        <div id="fv-canvas">
            <svg id="fv-svg-layer"></svg>
            <div id="fv-lanes-container">${lanesHtml}</div>
        </div>
    </div>
  `;
};

    OL._fvRailDragStart = function(e, type, id, parentId) {
    e.stopPropagation();
    e.dataTransfer.setData('fv-rail-type', type);
    e.dataTransfer.setData('fv-rail-id', id);
    if (parentId) e.dataTransfer.setData('fv-rail-parent', parentId);
    e.dataTransfer.effectAllowed = 'move';
};

export async function _fvDropAtIndex(e, targetStageId, targetWfId, targetIndex) {
    if (e) {
        e.preventDefault();
        e.stopPropagation();
    }

    const dragId = e.dataTransfer.getData('application/fv-resource') || e.dataTransfer.getData('text/plain');
    if (!dragId) return;

    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(dragId));
    if (!res) return;

    // Grab the origin workflow context that we bundled during DragStart
    const sourceWfId = e.dataTransfer.getData('application/fv-context-wf') || OL._fv._draggingContextWfId;

    // 🎯 THE GLOBAL SAFETY SHIELD:
    if (res.isGlobal === true) {
        // 🌐 GLOBAL BLUEPRINT CLONE RULES:
        // Absolute zero root property mutations allowed. We don't touch res.workflowId.
        
        // 1. Remove the instance link from the old workflow array it was dragged out of
        if (sourceWfId && String(sourceWfId) !== String(targetWfId)) {
            const oldWf = (data.workflows || []).find(w => String(w.id) === String(sourceWfId));
            if (oldWf && oldWf.resourceIds) {
                oldWf.resourceIds = oldWf.resourceIds.filter(id => String(id) !== String(res.id));
            }
        }

        // 2. Inject it into the new workflow array index cleanly
        const targetWf = (data.workflows || []).find(w => String(w.id) === String(targetWfId));
        if (targetWf) {
            if (!targetWf.resourceIds) targetWf.resourceIds = [];
            
            // Remove it first if it somehow exists to prevent internal dupes in the same list
            targetWf.resourceIds = targetWf.resourceIds.filter(id => String(id) !== String(res.id));
            
            // Insert it precisely at the specific index it was dropped onto in the lane sequence!
            targetWf.resourceIds.splice(targetIndex, 0, String(res.id));
        }
        
        console.log(`🌐 Global instance safely spliced into Workflow ${targetWfId} at index ${targetIndex}`);
    } else {
        // 🏠 LOCAL ASSET behavior (Original Physical Move Logic)
        if (sourceWfId && String(sourceWfId) !== String(targetWfId)) {
            const oldWf = (data.workflows || []).find(w => String(w.id) === String(sourceWfId));
            if (oldWf && oldWf.resourceIds) {
                oldWf.resourceIds = oldWf.resourceIds.filter(id => String(id) !== String(res.id));
            }
        }

        // Standard local assignment shifts
        res.workflowId = targetWfId;
        res.stageId = targetStageId;

        const targetWf = (data.workflows || []).find(w => String(w.id) === String(targetWfId));
        if (targetWf) {
            if (!targetWf.resourceIds) targetWf.resourceIds = [];
            targetWf.resourceIds = targetWf.resourceIds.filter(id => String(id) !== String(res.id));
            targetWf.resourceIds.splice(targetIndex, 0, String(res.id));
        }
    }

    await OL.persist();
    OL.renderVisualizer();
};

export function _fvRailDrop(e, targetType, targetId, targetParentId) {
    e.preventDefault();
    e.stopPropagation();
    { const part = e.dataTransfer.getData('application/fv-part'); if (part) return fvDropPart(part, targetType === 'workflow' ? targetId : ''); }

    const type     = e.dataTransfer.getData('fv-rail-type');
    const dragId   = e.dataTransfer.getData('fv-rail-id');
    const parentId = e.dataTransfer.getData('fv-rail-parent');

    if (dragId === targetId) return;

    const data = OL.getCurrentProjectData();

    if (type === 'stage' && targetType === 'stage') {
        // Reorder stages
        const stages = data.stages;
        const fromIdx = stages.findIndex(s => s.id === dragId);
        const toIdx   = stages.findIndex(s => s.id === targetId);
        if (fromIdx === -1 || toIdx === -1) return;
        const [moved] = stages.splice(fromIdx, 1);
        stages.splice(toIdx, 0, moved);
    } 
    else if (type === 'workflow' && targetType === 'workflow') {
        // Reorder workflows within same stage
        if (parentId !== targetParentId) {
            // Move workflow to different stage
            const wf = data.workflows.find(w => w.id === dragId);
            if (wf) wf.stageId = targetParentId;
        }
        const workflows = data.workflows.filter(w => w.stageId === (targetParentId || parentId));
        const fromIdx = workflows.findIndex(w => w.id === dragId);
        const toIdx   = workflows.findIndex(w => w.id === targetId);
        if (fromIdx === -1 || toIdx === -1) return;
        // Apply reorder to the main array
        const allWfs = data.workflows;
        const fromGlobal = allWfs.findIndex(w => w.id === dragId);
        const toGlobal   = allWfs.findIndex(w => w.id === targetId);
        const [moved] = allWfs.splice(fromGlobal, 1);
        allWfs.splice(toGlobal, 0, moved);
    }

    OL.persist();
    OL.renderVisualizer();
};

export function _fvLaneDragOver(e) {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const lane = e.currentTarget;
    lane.style.background = 'rgba(61,217,197,0.06)';
    lane.style.outline = '2px dashed #3dd9c5';
    lane.style.outlineOffset = '-4px';
};

export function _fvLaneDragLeave(e) {
    e.stopPropagation();
    const lane = e.currentTarget;
    if (!lane.contains(e.relatedTarget)) {
        lane.style.background = '';
        lane.style.outline = '';
    }
};

// A section or a single step dragged from the side panel onto a workflow. A single step becomes a one-step section (it and the step(s)
// after it are marked as section starts, so the section stops after it) and is then placed exactly like any other section.
export function fvDropPart(payload, wfId) {
  const p = typeof payload === 'string' ? JSON.parse(payload) : payload;
  if (!p || !p.resId || !p.id || (p.kind !== 'section' && p.kind !== 'step')) throw new Error('Drop did not carry a section or step');
  if (!wfId) throw new Error('Drop a section or step onto a workflow, not onto a stage');
  OL.updateAndSync(() => {
    const d = OL.getCurrentProjectData();
    const live = (d.resources || d.localResources || []).find((r) => String(r.id) === String(p.resId));
    if (!live) throw new Error('Resource not found for the drop');
    if (!(d.workflows || []).some((w) => String(w.id) === String(wfId))) throw new Error('Workflow not found for the drop');
    const all = live.steps || [];
    const st = all.find((x) => String(x.id) === String(p.id));
    if (!st) throw new Error('Step not found for the drop');
    if (p.kind === 'step') {
      const ids = new Set(all.map((x) => String(x.id)));
      const nameOf = (x) => String(x.name || x.label || 'Step').trim() || 'Step';
      const i = all.indexOf(st);
      const outs = ((st.logic && st.logic.out) || []).map((l) => { const ix = l && l.targetId ? OL._refSplitIdx(String(l.targetId)) : -1; return ix >= 0 && String(l.targetId).substring(0, ix) === String(live.id) ? String(l.targetId).substring(ix + 1) : null; }).filter((t) => t && ids.has(t) && t !== String(st.id));
      const next = outs.length ? outs : (!st.noAutoNext && all[i + 1] ? [String(all[i + 1].id)] : []);
      if (!(typeof st.mapSection === 'string' && st.mapSection.trim())) st.mapSection = nameOf(st);
      next.forEach((t) => { const ns = all.find((x) => String(x.id) === t); if (ns && !(typeof ns.mapSection === 'string' && ns.mapSection.trim())) ns.mapSection = nameOf(ns); });
    }
    const key = String(p.id);
    const c = (live.sectionWf || {})[key];
    const list = (Array.isArray(c) ? c : (c ? [c] : [])).map(String);
    if (!list.includes(String(wfId))) list.push(String(wfId));
    live.sectionWf = Object.assign({}, live.sectionWf || {});
    live.sectionWf[key] = list.length === 1 ? list[0] : list;
  });
  OL.persist();
  OL.renderVisualizer();
}

export function _fvLaneDrop(event, stageId, wfId) {
    event.preventDefault();
    event.stopPropagation();
    { const part = event.dataTransfer.getData('application/fv-part'); if (part) { document.querySelectorAll('.fv-swimlane').forEach(el => { el.style.background = ''; el.style.outline = ''; }); return fvDropPart(part, wfId && wfId !== 'null' ? wfId : ''); } }

    // Clear highlights
    document.querySelectorAll('.fv-swimlane').forEach(el => {
        el.style.background = '';
        el.style.outline = '';
    });

    // Try both data keys — canvas cards use application/fv-resource,
    // workbench items also use application/fv-resource
    const resId = event.dataTransfer.getData('application/fv-resource') ||
                  event.dataTransfer.getData('text/plain');

    if (!resId) { console.warn('No resId in drop'); return; }

    const data = OL.getCurrentProjectData();
    const res  = (data.resources||[]).find(r => String(r.id) === String(resId));
    if (!res) { console.warn('Resource not found:', resId); return; }

    const wrap       = document.getElementById('fv-canvas-wrap');
    const scrollTop  = wrap?.scrollTop  || 0;
    const scrollLeft = wrap?.scrollLeft || 0;

    // Assign stage
    res.stageId = stageId;

    // Assign workflow
    if (wfId && wfId !== 'null') {
        OL.addResourceToWorkflow(wfId, resId);
    } else {
        // Dropped on unassigned — remove from any existing workflow
        const prevWf = (data.workflows||[]).find(w =>
            (w.resourceIds||[]).includes(String(resId))
        );
        if (prevWf) OL.removeResourceFromWorkflow(prevWf.id, resId);
    }

    OL.persist();
    OL.renderVisualizer();

    requestAnimationFrame(() => {
        const newWrap = document.getElementById('fv-canvas-wrap');
        if (newWrap) {
            newWrap.scrollTop  = scrollTop;
            newWrap.scrollLeft = scrollLeft;
        }
    });
};

export function _fvComputeLayout(resources, stageFilter) {
  const allSteps = [];
  const stepMap  = {};

  const workflows = OL.getWorkflows() || [];
  const orderedIds = workflows.flatMap(w => w.resourceIds || []);

  const resById = new Map(resources.map(r => [String(r.id), r]));
  const orderedSet = new Set(orderedIds.map(String));
  const sortedResources = [
    ...[...orderedSet].map(id => resById.get(id)).filter(Boolean),
    ...resources.filter(r => !orderedSet.has(String(r.id)))
  ];

  sortedResources.forEach(res => {
    if (stageFilter && res.stageId !== stageFilter) return;
    (res.steps || []).forEach((step, idx) => {
      const fullId = `${res.id}-${step.id}`;
      const entry  = { step, res, fullId, col: -1, row: -1 };
      allSteps.push(entry);
      stepMap[fullId] = entry;
    });
  });
    
  if (allSteps.length === 0) return;

  // Build adjacency from logic.out
  const outEdges = {}; // fullId → [fullId]
  const inDegree = {}; // fullId → count
  allSteps.forEach(e => {
    outEdges[e.fullId] = [];
    inDegree[e.fullId] = 0;
  });

  allSteps.forEach(({ step, res }) => {
    const fromId = `${res.id}-${step.id}`;
    OL._fvGetEffectiveOut(step, res).forEach(out => {
      if (!out.targetId) return;
      const lastH = OL._refSplitIdx(String(out.targetId));
      if (lastH === -1) return;
      const tResId  = out.targetId.substring(0, lastH);
      const tStepId = out.targetId.substring(lastH + 1);
      // Find matching step (map lookup; scanning every step for every link was O(steps x links))
      const toEntry = stepMap[`${tResId}-${tStepId}`];
      if (toEntry && outEdges[fromId]) {
        outEdges[fromId].push(toEntry.fullId);
        inDegree[toEntry.fullId] = (inDegree[toEntry.fullId] || 0) + 1;
      }
    });
  });

  // Kahn's algorithm — assign columns (depth layers)
  const queue = allSteps
    .filter(e => (inDegree[e.fullId] || 0) === 0)
    .map(e => ({ id: e.fullId, col: 0 }));

  const visited = new Set();
  for (let qi = 0; qi < queue.length; qi++) {   // index walk: shift() re-copies the whole queue each time
    const { id, col } = queue[qi];
    if (visited.has(id)) continue;
    visited.add(id);
    const entry = stepMap[id];
    if (entry) entry.col = Math.max(entry.col, col);
    (outEdges[id] || []).forEach(toId => {
      queue.push({ id: toId, col: col + 1 });
    });
  }

  // Any steps not reached (disconnected) get their own columns
  // grouped by resource
  let maxCol = Math.max(...allSteps.map(e => e.col), 0);
  const resColMap = {};
  allSteps.forEach(e => {
    if (e.col === -1) {
      if (resColMap[e.res.id] === undefined) {
        resColMap[e.res.id] = ++maxCol;
      }
      e.col = resColMap[e.res.id];
    }
  });
    
  // Assign rows within each column
  const colRows = {};
  allSteps
      .sort((a, b) => {
          if (a.col !== b.col) return a.col - b.col;
          if (a.res.id !== b.res.id) return String(a.res.id).localeCompare(String(b.res.id));
          return (a.res.steps||[]).indexOf(a.step) - (b.res.steps||[]).indexOf(b.step);
      })
      .forEach(e => {
          const key = String(e.col);
          if (colRows[key] === undefined) colRows[key] = 0;
          e.row = colRows[key]++;
      });

  // Convert col/row to pixel coords
  const COL_W = 200; // horizontal spacing between columns
  const ROW_H = 200; // vertical spacing between rows
  const PAD_X = 60;
  const PAD_Y = 60;

  allSteps.forEach(({ step, col, row }) => {
    step.coords = {
      x: PAD_X + col * COL_W,
      y: PAD_Y + row * ROW_H,
    };
  });
};

export function getLucideSVG(name, size = 12, color = 'currentColor') {
    const icons = {
        'zap':        `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
        'file-text':  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>`,
        'mail':       `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>`,
        'calendar':   `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>`,
        'book-open':  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
        'pen-tool':   `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 19 7-7 3 3-7 7-3-3z"/><path d="m18 13-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/><path d="m2 2 7.586 7.586"/><circle cx="11" cy="11" r="2"/></svg>`,
        'folder':     `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>`,
        'table-2':    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18"/><path d="M3 15h18"/><path d="M9 3v18"/></svg>`,
        'link-2':     `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 7h3a5 5 0 0 1 5 5 5 5 0 0 1-5 5h-3m-6 0H6a5 5 0 0 1-5-5 5 5 0 0 1 5-5h3"/><line x1="8" y1="12" x2="16" y2="12"/></svg>`,
        'settings':   `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
        'globe':      `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
        'clipboard-list': `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><line x1="12" y1="11" x2="16" y2="11"/><line x1="12" y1="16" x2="16" y2="16"/><line x1="8" y1="11" x2="8.01" y2="11"/><line x1="8" y1="16" x2="8.01" y2="16"/></svg>`,
        'chevron-up':   `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>`,
        'chevron-down': `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>`,
        'user':         `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`,
        'users':        `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>`,
        'smartphone':   `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
        'target':       `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>`,
        'database':     `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>`,
        'archive':      `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="21 8 21 21 3 21 3 8"/><rect x="1" y="3" width="22" height="5"/><line x1="10" y1="12" x2="14" y2="12"/></svg>`,
        'corner-right-up': `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="10 9 15 4 20 9"/><path d="M4 20h7a4 4 0 0 0 4-4V4"/></svg>`,
        'circle-dollar-sign': `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 18V6"/></svg>`,
    };
    return icons[name] || icons['settings'];
};

// ── CARD BUILDER (shared between regular + expanded globals) ──
export function _fvBuildCard(res, num, isGlobal, globalStageCount) {
  const tc = OL._fvGetType(res.type);
  const stepCount = (res.steps || []).length;
  const hasLogic = (res.steps || []).some(s => (s.logic?.out || []).some(l => l.targetId));
  const isExpanded = OL._fv.stepsExpanded || OL._fv._expandedCards?.has(res.id);
    
  const tags = (res.steps || []).slice(0, 2)
    .map(s => `<span class="fv-card-tag">${esc((s.name||'').substring(0,16))}</span>`)
    .join('');
    
  const relTypeConfig = {
    triggers:   '#f59e0b',
    requires:   '#38bdf8',
    produces:   '#10b981',
    references: '#a78bfa',
  };

  // Reference items (templates, sheets, docs, folders) are drawn as callouts below; only flow-related links stay as icons here.
  const calloutIds = typeof OL.fvCalloutLinkIds === 'function' ? OL.fvCalloutLinkIds(res) : new Set();
  const linkedAssets = (res.steps || [])
    .flatMap(s => s.links || [])
    .filter((l, i, arr) => arr.findIndex(x => x.id === l.id) === i)
    .filter(l => !calloutIds.has(String(l.id)));

  const assetIconsHtml = linkedAssets.length > 0 ? `
    <div style="display:flex; gap:4px; flex-wrap:wrap; margin-top:6px;">
        ${linkedAssets.map(link => {
            const color = relTypeConfig[link.relType] || 'var(--accent)';
            return `
                <div title="${esc(link.relType ? link.relType + ': ' : '')}${esc(link.name)}"
                     onclick="event.stopPropagation(); OL.openInspector('${link.id}', null, 'cards')"
                     style="width:22px; height:22px; border-radius:4px; cursor:pointer;
                            background:${color}18; border:1px solid ${color}44;
                            display:flex; align-items:center; justify-content:center;
                            transition:all 0.15s;"
                     onmouseover="this.style.borderColor='${color}'; this.style.background='${color}30';"
                     onmouseout="this.style.borderColor='${color}44'; this.style.background='${color}18';">
                    ${OL.getLucideSVG(OL.getRegistryIcon(link.type), 12, color)}
                </div>
            `;
        }).join('')}
    </div>
  ` : '';
    
  const logicTypes = new Set((res.steps || []).flatMap(s => 
    (s.logic?.out || []).filter(l => l.targetId).map(l => l.type || 'next')
  ));
  const logicBadge = logicTypes.size === 0 ? '' :
    logicTypes.has('loop')      ? '↺' :
    logicTypes.has('delay')     ? '◷' :
    logicTypes.has('condition') ? '◆' :
    logicTypes.size > 0          ? '→' : '';

  const stepsPreview = (isExpanded && stepCount > 0) ? `
    <div class="fv-card-steps-preview">
      ${(res.steps || []).map((s, i) => {
        const appLabel  = s.appName
          ? `<span class="fv-card-step-app">${esc(s.appName.substring(0,10))}</span>`
          : '';
        const stepOut = (s.logic?.out || []).filter(l => l.targetId);
        const stepLogicIcon = stepOut.length === 0 ? '' :
            stepOut.some(l => l.type === 'loop')      ? '↺' :
            stepOut.some(l => l.type === 'delay')     ? '◷' :
            stepOut.some(l => l.type === 'condition') ? '◆' :
            stepOut.length > 1                         ? '◆' : '→';
        const logicIcon = stepLogicIcon 
          ? `<span style="color:var(--accent);font-size:9px;font-weight:700;">${stepLogicIcon}</span>` 
          : '';
        return `
          <div class="fv-card-step-row${s.draft ? ' is-draft-step' : ''}"
               onclick="event.stopPropagation(); OL.openInspector('${res.id}','${s.id}');">
            <span class="fv-card-step-num-sm">${i+1}</span>
            <span class="fv-card-step-name">${esc(s.name || 'Unnamed')}</span>
            ${s.draft && typeof OL.foDraftStepBadges === 'function' ? OL.foDraftStepBadges(s) : ''}
            ${appLabel}
            ${logicIcon}
          </div>
        `;
      }).join('')}
      ${res.isDraft && typeof OL.foInlineAddRow === 'function' ? OL.foInlineAddRow(res.id) : ''}
    </div>
  ` : '';

  const scopeData = OL.isResourceInScope(res.id);
  const scopeColors = {
      'Do Now':    '#38bdf8',
      'Done':      '#22c55e', 
      'Do Later':  '#fbbf24',
      "Don't Do":  '#ef4444'
  };
  const scopeColor = scopeData ? (scopeColors[scopeData.status] || 'var(--accent)') : null;

  const renderAsGlobalCard = isGlobal === true || res.isGlobal === true;
    
  return `
    <div class="fv-card ${renderAsGlobalCard ? 'is-global' : ''}${res.isDraft ? ' is-draft' : ''}"
         id="fv-card-${res.id}-${res.workflowId || 'unassigned'}"
         data-res-id="${res.id}"
         data-stage-id="${res.stageId || '__none__'}"
         data-workflow-id="${res.workflowId || ''}"
         draggable="true"
         ondragstart="OL._fvCardDragStart(event, '${res.id}')"
         ondragend="OL._fvCardDragEnd(event)"
         onclick="event.stopPropagation();
                  document.querySelectorAll('.fv-card.selected').forEach(e=>e.classList.remove('selected'));
                  this.classList.add('selected');
                  OL._fvOpenStepsList('${res.id}');">

      <div class="fv-card-accent" style="background:${tc.color};"></div>

      <div class="fv-card-body">
        <div class="fv-card-type-row">
          <div class="fv-card-type-icon" style="background:${tc.color};">
                ${OL.getLucideSVG(OL.getRegistryIcon(res.type), 11, 'var(--panel)')}
            </div>
          <span class="fv-card-type-label" style="color:${tc.color};">${esc(res.type||'General')}</span>${res.source && OL._fvSourceLabels[res.source] ? `<span class="fv-card-source">${esc(OL._fvSourceLabels[res.source])}</span>` : ''}
          ${res.isDraft ? `<span class="fo-draft-chip fo-draft-chip-link" role="button" tabindex="0" title="Open in Frame-out" onclick="event.stopPropagation(); OL.openFrameOut('${res.id}')" onkeydown="if(event.key==='Enter'){event.stopPropagation(); OL.openFrameOut('${res.id}')}">DRAFT · Open</span>` : ''}
          ${res.missingUpstream ? `<span class="fv-card-warn" title="No longer returned by ${esc(OL._fvSourceLabels[res.source] || 'the service')} (since ${esc(String(res.missingUpstream.since || '').slice(0, 10))}). It may have been deleted or renamed there.">${OL.getLucideSVG('triangle-alert', 9, 'currentColor')} Removed upstream</span>` : ''}
          ${res.zapMeta && res.zapMeta.externalIssues && res.zapMeta.externalIssues.length ? `<span class="fv-card-warn" title="${esc(res.zapMeta.externalIssues.map(i => `${i.step}: ${i.label} (${i.state === 'removed_upstream' ? 'removed from the service' : i.state === 'not_pulled' ? 'service not pulled yet' : 'not found in the last pull'})`).join('\n'))}">${OL.getLucideSVG('triangle-alert', 9, 'currentColor')} ${res.zapMeta.externalIssues.length} to check</span>` : ''}
          <span class="fv-card-step-num">${num}</span>
        </div>
        <div class="fv-card-name">${esc(res.name)}</div>
        ${res.placementLabel || res.placementWhen ? `<div class="fv-card-placement" style="font-size:10px;color:var(--text-muted);margin:-2px 0 4px;">${res.placementLabel ? `<b style="font-weight:600;">${esc(res.placementLabel)}</b>` : ''}${res.placementLabel && res.placementWhen ? ' · ' : ''}${res.placementWhen ? esc(res.placementWhen) : ''}</div>` : ''}
        ${tags ? `<div class="fv-card-tags" style="margin-bottom:4px;">${tags}</div>` : ''}
        ${assetIconsHtml}
        ${typeof OL.fvCalloutStrip === 'function' ? OL.fvCalloutStrip(res) : ''}
      </div>

      <div class="fv-card-footer">
            <span class="fv-step-count-btn"
                  onclick="event.stopPropagation(); OL._fvToggleCardSteps('${res.id}');"
                  title="Toggle steps">
                ${OL.getLucideSVG(isExpanded ? 'chevron-up' : 'chevron-down', 10, 'currentColor')}
                ${stepCount} step${stepCount!==1?'s':''}
            </span>
            <div style="display:flex;gap:4px;align-items:center;">
                ${scopeColor ? `
                    <div title="${esc(scopeData.status)} · ${esc(scopeData.responsibleParty || 'TBD')}"
                         onclick="event.stopPropagation(); 
                                  state.scopingFilterActive = true; 
                                  state.scopingTargetId = '${res.id}';
                                  window.location.hash = '#/scoping-sheet';"
                         style="display:flex; align-items:center; justify-content:center;
                                width:18px; height:18px; border-radius:4px; cursor:pointer;
                                background:${scopeColor}18; border:1px solid ${scopeColor}44;
                                transition:all 0.15s;"
                         onmouseover="this.style.borderColor='${scopeColor}'; this.style.background='${scopeColor}30';"
                         onmouseout="this.style.borderColor='${scopeColor}44'; this.style.background='${scopeColor}18';">
                        ${OL.getLucideSVG('circle-dollar-sign', 10, scopeColor)}
                    </div>
                ` : ''}
                ${renderAsGlobalCard ? `<span class="fv-global-card-badge">×${globalStageCount}</span>` : ''}
                    <button onclick="event.stopPropagation();
                                     OL.handleResourceSave('${res.id}','isGlobal',${!renderAsGlobalCard});
                                     OL.renderVisualizer();"
                            title="${renderAsGlobalCard ? 'Remove global' : 'Set as global'}"
                            style="width:18px;height:18px;border:none;background:none;cursor:pointer;
                                   display:flex;align-items:center;justify-content:center;border-radius:4px;
                                   color:${renderAsGlobalCard ? '#7c3aed' : 'var(--text-muted)'};transition:color 0.15s;"
                            onmouseover="this.style.color='#7c3aed'"
                            onmouseout="this.style.color='${renderAsGlobalCard ? '#7c3aed' : '#d1d5db'}'">
                        ${OL.getLucideSVG('globe', 10, renderAsGlobalCard ? '#7c3aed' : 'var(--text-muted)')}
                    </button>
                ${logicBadge ? `
                    <span style="font-size:9px;padding:2px 5px;border-radius:99px;
                                 background:var(--accent-glow);color:var(--accent);
                                 font-weight:700;">${logicBadge}</span>
                ` : ''}
            </div>
        </div>
      ${stepsPreview}
    </div>
  `;
};

export function _fvCardDragStart(e, resId) {
    if (!e || !e.dataTransfer) return;

    // 🎯 Captures the exact, unique card element instance sitting under your mouse cursor
    const cardElement = e.target.closest('.fv-card');
    
    // Read the true workflow lane context string straight out of the HTML dataset we stamped
    const contextWfId = cardElement ? (cardElement.getAttribute('data-workflow-id') || '') : '';

    // Bind data layers to the drag event payload securely
    e.dataTransfer.clearData();
    e.dataTransfer.setData('text/plain', String(resId));
    e.dataTransfer.setData('application/fv-resource', String(resId));
    e.dataTransfer.setData('application/fv-source', 'canvas'); 
    
    // 🚀 THE FIX: This transfers the correct container context to the workbench drop area cleanly!
    e.dataTransfer.setData('application/fv-context-wf', String(contextWfId));
    e.dataTransfer.effectAllowed = 'move';

    // Apply visual fade classes targeting the correct clicked instance copy
    requestAnimationFrame(() => {
        if (cardElement) cardElement.classList.add('fv-dragging');
    });

    OL._fv._draggingResId = resId;
    OL._fv._draggingContextWfId = contextWfId;
    console.log(`🧲 Drag started for resource ${resId} out of lane context: "${contextWfId}"`);
};

export function _fvCardDragEnd(e) {
    // 🎯 THE FIX: Query via class selectors so it doesn't crash on multi-instance global cards!
    document.querySelectorAll('.fv-card.fv-dragging').forEach(el => {
        el.classList.remove('fv-dragging');
    });

    OL._fv._draggingResId = null;
    OL._fv._draggingContextWfId = null;

    // Clear all swimlane tracking styles safely
    document.querySelectorAll('.fv-swimlane').forEach(el => {
        if (el && el.style) {
            el.style.background = '';
            el.style.outline = '';
        }
    });
};

export function _fvToggleCardSteps(resId) {
  if (!OL._fv._expandedCards) OL._fv._expandedCards = new Set();

  if (OL._fv._expandedCards.has(resId)) {
    OL._fv._expandedCards.delete(resId);
  } else {
    OL._fv._expandedCards.add(resId);
  }

  // Surgical re-render of just this card
  const data = OL.getCurrentProjectData();
  const resources = (data.resources || []).filter(r => !r.isDeleted && !r.isLocked  && (OL._fv.showArchived || !r.isArchived));
  const res = resources.find(r => String(r.id) === resId);
  if (!res) return;

  const cardEl = document.getElementById(`fv-card-${resId}`);
  if (!cardEl) return;

  const isExpanded = OL._fv._expandedCards.has(resId);
  const tc = OL._fvGetType(res.type);

  // Just update the steps preview section
  let preview = cardEl.querySelector('.fv-card-steps-preview');
  if (isExpanded && (res.steps || []).length > 0) {
    if (!preview) {
      preview = document.createElement('div');
      preview.className = 'fv-card-steps-preview';
      cardEl.querySelector('.fv-card-body').appendChild(preview);
    }
    preview.innerHTML = (res.steps || []).map((s, i) => {
      const appLabel  = s.appName ? `<span class="fv-card-step-app">${esc(s.appName.substring(0,10))}</span>` : '';
      const logicIcon = (s.logic?.out||[]).some(l=>l.targetId)
        ? `<span style="color:#3dd9c5;font-size:9px;font-weight:700;">λ</span>` : '';
      return `
        <div class="fv-card-step-row"
             onclick="event.stopPropagation(); OL.openInspector('${res.id}','${s.id}');">
          <span class="fv-card-step-num-sm">${i+1}</span>
          <span class="fv-card-step-name">${esc(s.name||'Unnamed')}</span>
          ${appLabel}${logicIcon}
        </div>
      `;
    }).join('');
  } else if (preview) {
    preview.remove();
  }

  // Update chevron
  const countBtn = cardEl.querySelector('.fv-step-count-btn');
  if (countBtn) {
    const icon = countBtn.querySelector('i');
    if (icon) {
      icon.setAttribute('data-lucide', isExpanded ? 'chevron-up' : 'chevron-down');
      if (window.lucide) lucide.createIcons();
    }
  }

  // Re-sync rail heights since card height changed
  OL._fvSyncRailHeights();
};

// Heights of step cards, measured once per render. Card positions are set by the code itself (style
// left/top), so lines can be placed from these numbers without asking the browser to lay the page out.
const _fvStepHeights = new WeakMap();
 
// Arrangement choice for the Steps view
export function fvSetFlowShape(shape) {
  OL._fv.flowShape = fvShapeFrom(shape);
  sessionStorage.setItem('fv_flow_shape', OL._fv.flowShape);
  OL.renderVisualizer();
}

// Print the real diagram (see features/flow-print.js)
export function printFlowDiagram(orientation) {
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem('fv_print_inc') || '{}'); } catch (e) { /* ignore */ }
  const inc = { diagram: true, items: true, collateral: true, snapshots: false, ...saved };
  document.getElementById('fv-print-dlg')?.remove();
  const row = (k, t, d) => `<label style="display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border:1px solid var(--panel-border);border-radius:10px;cursor:pointer;">
      <input type="checkbox" data-k="${k}" ${inc[k] ? 'checked' : ''} style="margin-top:3px;">
      <span><b style="font-size:14px;">${t}</b><br><span style="font-size:12px;opacity:.75;">${d}</span></span></label>`;
  const el = document.createElement('div');
  el.id = 'fv-print-dlg';
  el.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;';
  el.innerHTML = `<div style="background:var(--panel);color:var(--text);border:1px solid var(--panel-border);border-radius:14px;width:min(760px,94vw);padding:22px;box-shadow:0 20px 60px rgba(0,0,0,.5);">
    <div style="font-size:17px;font-weight:800;margin-bottom:4px;">Print the flow map</div>
    <div style="font-size:12px;opacity:.7;margin-bottom:14px;">Choose what goes in this printout. Print the parts together or one at a time.<br>To save a PDF, pick <b>Save as PDF</b> as the destination in the print window. Do not use <b>Microsoft Print to PDF</b>: it turns every page into a large picture and the file often will not open.</div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
      ${row('diagram', 'Flow diagram', 'The step cards and arrows (' + orientation + ').')}
      ${row('items', 'Questions, action items and notes', 'Numbered flags on the cards plus the list at the end.')}
      ${row('collateral', 'Collateral and templates', 'Numbered tags on the cards plus a list with names and links.')}
      ${row('snapshots', 'Snapshots of email templates', 'Include each email as written. Links only when off; much smaller file.')}
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:18px;">
      <button type="button" data-a="cancel" class="btn btn-secondary" style="padding:8px 16px;">Cancel</button>
      <button type="button" data-a="go" class="btn btn-primary" style="padding:8px 18px;">Print</button>
    </div></div>`;
  document.body.appendChild(el);
  const snap = el.querySelector('[data-k="snapshots"]'); const col = el.querySelector('[data-k="collateral"]');
  const sync = () => { snap.disabled = !col.checked; snap.parentElement.style.opacity = col.checked ? '1' : '.45'; };
  col.addEventListener('change', sync); sync();
  el.addEventListener('click', (ev) => {
    const a = ev.target.closest && ev.target.closest('[data-a]');
    if (ev.target === el || (a && a.dataset.a === 'cancel')) { el.remove(); return; }
    if (!a) return;
    const out = {};
    el.querySelectorAll('input[data-k]').forEach((i) => { out[i.dataset.k] = i.checked; });
    if (!out.diagram && !out.items && !out.collateral) { alert('Choose at least one part to print.'); return; }
    try { sessionStorage.setItem('fv_print_inc', JSON.stringify(out)); } catch (e) { /* ignore */ }
    el.remove();
    const client = getActiveClient();
    _printFlowDiagram({ OL, document, window }, { orientation, include: out, title: (client && client.meta && client.meta.name) || 'Flow map' });
  });
}

// A resource placed in several workflows is drawn once per workflow. The extra copies are lightweight views of the real resource
// (they read everything through the prototype, so edits to the real one show in every copy) with their own step objects, so each
// copy keeps its own position on the map. Their DOM ids carry the workflow id so the copies never collide.
function fvInstanceOf(res, wfId) {
  const inst = Object.create(res);
  Object.defineProperty(inst, '_inst', { value: String(wfId), enumerable: true });
  // per-copy group assignments (set from the step panel while a copy's step is selected) override the step's own group
  const pl = (typeof getPlacements === 'function' ? getPlacements(res) : (res.placements || [])).find(p => String(p.workflowId) === String(wfId));
  const over = (pl && pl.stepGroups) || {};
  Object.defineProperty(inst, 'steps', { value: (res.steps || []).map(st => {
    const c = Object.create(st);
    if (Object.prototype.hasOwnProperty.call(over, String(st.id))) {
      const g = String(over[String(st.id)] || '').trim();
      Object.defineProperty(c, 'stepGroup', { value: g || undefined, enumerable: true, writable: true, configurable: true });
    }
    return c;
  }), enumerable: true, writable: true });
  return inst;
}
// MAP SECTIONS: a Zap whose steps carry section names is drawn as one column group per section, each a light copy of the real Zap that
// shows only that section's steps (the others are hidden in the copy). The Zap itself is untouched. A section can be shown in another
// workflow (res.sectionWf[firstStepId] = workflow id). Copies share the real id, so selecting, editing and the step panel work as usual.
function fvSectionInstance(res, part, k, wfKey) {
  const inst = Object.create(res);
  Object.defineProperty(inst, '_inst', { value: wfKey ? `sec${k}~${wfKey}` : `sec${k}`, enumerable: true });
  Object.defineProperty(inst, '_secStart', { value: String(part.startId), enumerable: true });
  Object.defineProperty(inst, 'name', { value: part.marked ? `${res.name} — ${part.name}` : res.name, enumerable: true, writable: true });
  Object.defineProperty(inst, 'steps', { value: (res.steps || []).map((st) => {
    const c = Object.create(st);
    if (!part.ids.has(String(st.id)) && !st.hideOnMap) Object.defineProperty(c, 'hideOnMap', { value: true, enumerable: true, writable: true, configurable: true });
    Object.defineProperty(c, 'mapSection', { value: undefined, enumerable: true, writable: true, configurable: true });   // the copy is already one section: no stacking inside it
    return c;
  }), enumerable: true, writable: true });
  return inst;
}
// the workflow a section is shown in: the one chosen for it, else the workflow that holds the Zap
// the workflows a section is shown in: one id, or a list when the same section stands in several stages (a Zap that several processes call)
const fvSectionHomes = (res, part, homeWf) => { const w = (res.sectionWf || {})[String(part.startId)]; const l = (Array.isArray(w) ? w : (w ? [w] : [])).map(String).filter(Boolean); return l.length ? l : [String(homeWf)]; };
const fvSectionHome = (res, part, homeWf) => fvSectionHomes(res, part, homeWf)[0];

const fvDomKey = (res) => (res && res._inst ? `${res.id}~${res._inst}` : String(res.id));
// The workflow a multi-placement resource is drawn in on the steps map: its first placement, else the first workflow that holds it.
function fvFirstHome(res, workflows) {
  const first = (res.placements || []).find(p => p.workflowId && workflows.some(w => String(w.id) === String(p.workflowId)));
  if (first) return String(first.workflowId);
  const home = workflows.find(w => (w.resourceIds || []).map(String).includes(String(res.id)));
  return home ? String(home.id) : '';
}
// The zoomed-out start page: one tile per stage with its workflows and how much is in each. Click a workflow (or the stage name)
// to open just that part of the map. Nothing is drawn per card here, so it opens at once however big the project is.
function fvRenderOverview(canvas, svg, resources) {
  OL._fvRenderOverview = fvRenderOverview;
  const data = OL.getCurrentProjectData();
  const stages = data.stages || []; const wfs = (OL.getWorkflows() || []);
  const byId = new Map((resources || []).map(r => [String(r.id), r]));
  const TYPE_ORDER = ['Zap', 'Event', 'Form', 'Email', 'Spreadsheet', 'Workflow'];
  const counts = (wf) => {
    const c = {}; let n = 0;
    (wf.resourceIds || []).forEach(id => { const r = byId.get(String(id)); if (!r || !(r.steps || []).length) return; n++; c[r.type] = (c[r.type] || 0) + 1; });
    return { n, c };
  };
  const chips = (c) => TYPE_ORDER.filter(t => c[t]).map(t => `<span style="font-size:11px;color:var(--text-muted);">${c[t]} ${esc(t)}${c[t] === 1 ? '' : 's'}</span>`).join('<span style="color:var(--line);">·</span>');
  const tiles = stages.map(stage => {
    const sw = wfs.filter(w => String(w.stageId) === String(stage.id));
    const total = sw.reduce((a, w) => a + counts(w).n, 0);
    const rows = sw.map((wf, i) => { const k = counts(wf); return `${i ? '<i data-lucide="arrow-right" style="width:14px;height:14px;color:var(--text-muted);flex:0 0 auto;align-self:center;"></i>' : ''}<button type="button" onclick="OL.fvOpenStage('${esc(wf.id)}')" style="display:flex;flex-direction:column;gap:3px;align-items:flex-start;text-align:left;flex:0 0 200px;position:relative;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit;cursor:pointer;font-family:inherit;">
        <span style="display:flex;align-items:center;gap:6px;width:100%;"><span style="font-weight:600;font-size:13px;flex:1;">${esc(wf.name)}</span><span class="pill tiny soft">${k.n}</span></span>
        <span style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">${chips(k.c) || '<span style="font-size:11px;color:var(--text-muted);">Empty</span>'}</span>
      </button>`; }).join('');
    return `
      <div style="display:flex;flex-direction:column;gap:10px;padding:14px;border:1px solid var(--line);border-radius:12px;background:var(--bg-card, transparent);">
        <button type="button" onclick="OL.fvOpenStage('stage-${esc(stage.id)}')" style="display:flex;align-items:center;gap:8px;background:transparent;border:0;color:inherit;cursor:pointer;padding:0;text-align:left;font-family:inherit;">
          <i data-lucide="layers" style="width:16px;height:16px;color:var(--accent);"></i>
          <span style="font-weight:700;font-size:14px;">${esc(stage.name)}</span>
          <span class="pill tiny soft">${total}</span>
        </button>
        <div style="display:flex;gap:8px;align-items:stretch;flex-wrap:wrap;flex:1;min-width:0;">${rows || '<div style="font-size:12px;color:var(--text-muted);align-self:center;">No workflows yet.</div>'}</div>
      </div>`;
  }).join('');
  svg.innerHTML = ''; svg.style.width = '0px'; svg.style.height = '0px';
  canvas.style.width = 'auto'; canvas.style.height = 'auto';
  canvas.innerHTML = `<div style="padding:24px;display:flex;flex-direction:column;gap:14px;">
      <div style="font-size:12px;color:var(--text-muted);">Click a stage or a workflow to open it. Pick "All stages &amp; workflows" in the filter to draw everything at once.</div>
      <div style="display:flex;flex-direction:column;gap:12px;">${tiles || '<div style="color:var(--text-muted);">No stages yet.</div>'}</div>
    </div>`;
  if (window.lucide) lucide.createIcons();
}
// Resource names above each column on the Steps map: hidden unless turned on (remembered)
export const fvShortRule = shortRule;
// A gentle S-curve between two points (leaves and arrives along `axis`), plus points sampled along it so a tag can sit on the curve.
function fvSCurve(x1, y1, x2, y2, axis) {
  const v = axis === 'v';
  const stub = Math.min(18, Math.abs(v ? y2 - y1 : x2 - x1) * 0.25);   // a straight run into the target so the arrowhead sits flat
  const ex = v ? x2 : x2 - Math.sign(x2 - x1) * stub, ey = v ? y2 - Math.sign(y2 - y1) * stub : y2;
  const mx = (x1 + ex) / 2, my = (y1 + ey) / 2;
  const c1 = v ? [x1, my] : [mx, y1], c2 = v ? [ex, my] : [mx, ey];
  const pts = [];
  for (let i = 0; i <= 16; i++) { const t = i / 16, u = 1 - t; pts.push([u*u*u*x1 + 3*u*u*t*c1[0] + 3*u*t*t*c2[0] + t*t*t*ex, u*u*u*y1 + 3*u*u*t*c1[1] + 3*u*t*t*c2[1] + t*t*t*ey]); }
  pts.push([x2, y2]);
  return { d: `M ${x1} ${y1} C ${c1[0]} ${c1[1]}, ${c2[0]} ${c2[1]}, ${ex} ${ey} L ${x2} ${y2}`, pts };
}

export function fvShowResNames() { try { return localStorage.getItem('fv_show_res_names') === '1'; } catch (e) { return false; } }
export function fvToggleResNames() { try { localStorage.setItem('fv_show_res_names', fvShowResNames() ? '0' : '1'); } catch (e) { /* not remembered */ } OL.renderVisualizer(); }
export function fvOpenStage(value) {
  OL._fv.stageFilter = value || '';
  try { const c = getActiveClient(); if (c) localStorage.setItem(`fv_stage_filter_${c.id}`, OL._fv.stageFilter); } catch (e) { /* not remembered */ }
  OL.renderVisualizer();
}
// One flow, laid out as a tree: start in the middle, go down until a step branches, spread its branches out from the middle (centred
// under it, each as wide as it needs), and tuck short dead-end branches in as a row beside it. A branch that will not fit across the
// window starts a new shelf below. A link that is not part of the tree (to a different section) is drawn as a jump-out tag.
// Lays out the cards of one workflow (resList) from startY down and returns the bottom of the lowest card, or null if it did nothing.
function fvTreeLayoutWf(scope, resList, startY, PAD_X, CARD_W, SIDE_W, SIDE_GAP, hOf) {
  const byId = new Map(); scope.querySelectorAll('[id^="fv-step-"]').forEach((e) => byId.set(e.id, e));
  const cardOf = (e) => (e && e.dataset.consolCardId && (e._consolEl || scope.querySelector('[id="' + e.dataset.consolCardId + '"]'))) || e;   // (the combined card may not be on the page yet, so the stand-in keeps a reference to it)
  const lf = (el) => parseFloat(el.style.left) || 0, tp = (el) => parseFloat(el.style.top) || 0;
  const nodes = new Map();
  const mk = (el) => { if (!nodes.has(el)) nodes.set(el, { el, kids: [], parent: null, tgts: [], w: CARD_W, h: hOf(el), side: 0, jumps: [], strip: null, x: 0, ds: 0 }); return nodes.get(el); };
  const copies = new Map(); resList.forEach((r) => { const k = String(r.id); if (!copies.has(k)) copies.set(k, []); copies.get(k).push(r); });
  resList.forEach((sres) => {
    const myKey = fvDomKey(sres);
    (sres.steps || []).forEach((sst) => {
      const fe = cardOf(byId.get(`fv-step-${myKey}-${sst.id}`)); if (!fe) return;
      const n = mk(fe);
      OL._fvGetEffectiveOut(sst, sres).forEach((o) => {
        if (!o.targetId || o._implicit) return;
        const k = OL._refSplitIdx(String(o.targetId)); if (k === -1) return;
        const tr = o.targetId.substring(0, k), ts = o.targetId.substring(k + 1);
        let te = null;
        if (String(tr) === String(sres.id)) te = byId.get(`fv-step-${myKey}-${ts}`);
        if (!te) for (const c of (copies.get(String(tr)) || [])) { const e = byId.get(`fv-step-${fvDomKey(c)}-${ts}`); if (e) { te = e; break; } }
        te = cardOf(te); if (!te || te === fe) return;
        if (!n.tgts.includes(te)) n.tgts.push(te);
      });
    });
  });
  nodes.forEach((n) => n.tgts.forEach((t) => { if (!nodes.has(t)) mk(t); }));
  // small cards beside a step travel with it
  const jc = Array.from(scope.querySelectorAll('.fv-jump-card'));
  jc.forEach((j) => {
    const jl = lf(j), jt = tp(j); let best = null, bd = 1e9;
    nodes.forEach((n) => { const nl = lf(n.el), nt = tp(n.el); if (jl >= nl + CARD_W - 20 && jl <= nl + CARD_W + SIDE_W + SIDE_GAP + 60 && jt >= nt - 14 && jt <= nt + n.h) { const d = Math.abs(jt - nt) + (jl - nl); if (d < bd) { bd = d; best = n; } } });
    if (best) { best.jumps.push(j); best.side = Math.max(best.side, lf(j) + (parseFloat(j.style.width) || SIDE_W) - (lf(best.el) + CARD_W)); }
  });
  nodes.forEach((n) => { n.w = CARD_W + n.side; });
  const hasIn = new Set(); nodes.forEach((n) => n.tgts.forEach((t) => hasIn.add(t)));
  const all = Array.from(nodes.values());
  const roots0 = all.filter((n) => !hasIn.has(n.el)).sort((a, b) => tp(a.el) - tp(b.el) || lf(a.el) - lf(b.el));
  const seen = new Set(), q = [];
  const begin = (n) => { seen.add(n.el); q.push(n); };
  roots0.forEach(begin);
  for (;;) {
    while (q.length) { const n = q.shift(); n.tgts.slice().sort((a, b) => lf(a) - lf(b) || tp(a) - tp(b)).forEach((t) => { const c = nodes.get(t); if (seen.has(t)) { OL._fv._nonTree.add(n.el.id + '>' + t.id); return; } seen.add(t); c.parent = n; n.kids.push(c); q.push(c); }); }
    const rest = all.find((n) => !seen.has(n.el)); if (!rest) break; begin(rest);
  }
  const roots = all.filter((n) => !n.parent);
  // a short dead-end branch beside others becomes a row of its own
  all.forEach((n) => {
    if (n.kids.length < 2) return;
    n.kids.forEach((k) => {
      const chain = [k]; let c = k;
      while (c.kids.length === 1 && chain.length < 4) { c = c.kids[0]; chain.push(c); }
      // rows of dead-end steps are off: a short branch stacks down beside the trunk instead
      if (false && chain.length >= 2 && chain.length <= 3 && c.kids.length === 0) { k.strip = chain; chain.slice(1).forEach((m) => { m.parent = k; }); k.kids = []; }
    });
  });
  const GAP = 56, ROW = 84;
  const availW = Math.max(320, fvLayoutWidth() - 2 * PAD_X);
  if (!all.length) return null;
  const wOf = (n) => (n.strip ? n.strip.reduce((sum, m) => sum + m.w, 0) + (n.strip.length - 1) * GAP : n.w);
  const NEG = -1e9, POS = 1e9;
  const lay = (n) => {
    const w = wOf(n);
    if (!n.kids.length) return { L: [-w / 2], R: [w / 2] };
    const subs = n.kids.map((k) => lay(k));
    // shelves of branches across the available width
    const shelves = []; let cur = null;
    n.kids.forEach((k, i) => {
      const sub = subs[i];
      if (cur) {
        let sh = NEG; for (let d = 0; d < Math.min(cur.R.length, sub.L.length); d++) sh = Math.max(sh, cur.R[d] - sub.L[d] + GAP);
        const x = sh === NEG ? cur.R[0] + GAP - sub.L[0] : sh;
        const extent = Math.max(...cur.R, ...sub.R.map((r) => r + x)) - Math.min(...cur.L, ...sub.L.map((l) => l + x));
        if (extent <= availW || n.kids.length < 3) {   // only a real fan-out wraps onto shelves; two branches always share a row, so a row of dead-end steps never sits across the trunk
          cur.kids.push({ k, x }); sub.R.forEach((r, d) => { cur.R[d] = Math.max(cur.R[d] === undefined ? NEG : cur.R[d], r + x); }); sub.L.forEach((l, d) => { cur.L[d] = Math.min(cur.L[d] === undefined ? POS : cur.L[d], l + x); });
          return;
        }
      }
      cur = { kids: [{ k, x: 0 }], L: sub.L.slice(), R: sub.R.slice() }; shelves.push(cur);
    });
    const L = [-w / 2], R = [w / 2]; let dOff = 1;
    shelves.forEach((sh) => {
      const xs = sh.kids.map((e) => e.x);
      // two branches: the bigger one (the trunk) runs straight down under the step and the small one stacks beside it
      const _size = (m) => 1 + m.kids.reduce((t, c2) => t + _size(c2), 0);
      const _trunk = n.kids.length === 2 ? (_size(n.kids[0]) >= _size(n.kids[1]) ? n.kids[0] : n.kids[1]) : null;
      const _te = _trunk && sh.kids.find((e) => e.k === _trunk);
      const mid = _te ? _te.x : (Math.min(...xs) + Math.max(...xs)) / 2;
      sh.kids.forEach((e) => { e.k.x = e.x - mid; e.k.ds = dOff - 1; });
      for (let d = 0; d < sh.L.length; d++) { L[dOff + d] = Math.min(L[dOff + d] === undefined ? POS : L[dOff + d], sh.L[d] - mid); R[dOff + d] = Math.max(R[dOff + d] === undefined ? NEG : R[dOff + d], sh.R[d] - mid); }
      dOff += sh.L.length;
    });
    return { L, R };
  };
  const place = (n, cx, depth, out) => { n.cx = cx; n.depth = depth; out.push(n); n.kids.forEach((k) => place(k, cx + k.x, depth + 1 + k.ds, out)); };
  let blockTop = startY;
  let blockLeft = PAD_X;
  const moves = [];
  roots.forEach((root) => {
    const c = lay(root);
    const out = []; place(root, 0, 0, out);
    const minX = Math.min(...c.L), maxX = Math.max(...c.R);
    const rowH = []; out.forEach((n) => { const hs = n.strip ? n.strip.map((m) => m.h) : [n.h]; rowH[n.depth] = Math.max(rowH[n.depth] || 0, ...hs); });
    const rowTop = []; let y = blockTop; for (let d = 0; d < rowH.length; d++) { rowTop[d] = y; y += (rowH[d] || 0) + ROW; }
    out.forEach((n) => {
      if (n.strip) { let x = blockLeft + (n.cx - wOf(n) / 2 - minX); n.strip.forEach((m) => { moves.push({ n: m, left: x, top: rowTop[n.depth] }); x += m.w + GAP; }); }
      else moves.push({ n, left: blockLeft + (n.cx - n.w / 2 - minX), top: rowTop[n.depth] });
    });
    blockTop = y + 20;
  });
  const titles = Array.from(scope.querySelectorAll('.fv-map-section-title'));
  moves.forEach(({ n, left, top }) => {
    const ol = lf(n.el), ot = tp(n.el), dx = left - ol, dy = top - ot;
    titles.forEach((t) => { const tl = parseFloat(t.style.left) || 0, tt = parseFloat(t.style.top) || 0; if (Math.abs(tl - ol) < 2 && Math.abs(tt - (ot - 28)) < 4) { t.style.left = (tl + dx) + 'px'; t.style.top = (tt + dy) + 'px'; } });
    n.jumps.forEach((j) => { j.style.left = ((parseFloat(j.style.left) || 0) + dx) + 'px'; j.style.top = ((parseFloat(j.style.top) || 0) + dy) + 'px'; });
    n.el.style.left = left + 'px'; n.el.style.top = top + 'px';
  });
  return Math.max(...moves.map(({ n, top }) => top + n.h));
}

export function _fvRenderSteps(resources) {
  try { if (typeof OL.fvMergeTails === 'function') OL.fvMergeTails(resources); } catch (e) { console.warn('Repeated-tail merge skipped:', e); }
  const canvas    = document.getElementById('fv-content');
  const svg       = document.getElementById('fv-svg-layer');
  const data      = OL.getCurrentProjectData();
  const stages    = data.stages || [];
  const wfAll     = OL.getWorkflows() || [];
  const STEP_GAP  = 28;
  const LANE_GAP  = 60;   // imported Zaps: room between stacked cards for the arrow and the branch / filter label pill that sits on it
  const DRAFT_GAP = 56;   // processes made in Frame-out get more room between cards, so the arrows and the Yes / No words fit
  // gapFor is only used for lane (imported Zap / Frame-out) stacking; classic columns keep STEP_GAP
  const gapFor    = (res) => (res && res.isDraft && res.source === 'frameout' ? DRAFT_GAP : LANE_GAP);

  if (!canvas || !svg) return;
  OL._fv._nonTree = new Set();
  canvas.innerHTML = '';
  if (OL._fv.stageFilter === '__overview' && !OL._fv._printing) { fvRenderOverview(canvas, svg, resources); return; }
  // Everything is built off-page and added in one step just before measuring.
  const frag = document.createDocumentFragment();

  // Persist which consolidated cards are open across re-renders
  if (!OL._fv.expandedGroups) OL._fv.expandedGroups = new Set();

  const stageFilter = OL._fv.stageFilter === '__overview' ? '' : (OL._fv.stageFilter || '');
  // The filter is a stage id, the drop-down's "stage-<id>", or a workflow id (from the side panel). Work out which stage it names,
  // and the one workflow when it names a workflow.
  const _rawF = String(stageFilter);
  const _fStage = !_rawF ? '' : (stages.find(st => String(st.id) === _rawF) || stages.find(st => `stage-${st.id}` === _rawF) || {}).id
    || ((wfAll.find(w => String(w.id) === _rawF) || {}).stageId) || '';
  const _fWf = _rawF && wfAll.some(w => String(w.id) === _rawF) ? _rawF : '';

  // ── Stage → Workflow → Resources (unassigned resources not shown) ────────────
  const stageGroups = [];
  stages.forEach(stage => {
    if (stageFilter && String(stage.id) !== String(_fStage)) return;
    const stageWfs = wfAll.filter(w => String(w.stageId) === String(stage.id) && (!_fWf || String(w.id) === _fWf));
    const wfGroups = [];
    stageWfs.forEach(wf => {
      const _only = OL._fv.onlyRes ? String(OL._fv.onlyRes) : '';   // set from a "part of ..." tag: show just that Zap, every path
      // In the all-stages view a shared (global) resource is drawn once, in its first home; every other workflow gets a jump chip
      // in its heading instead of another full copy. Filter to a stage or workflow and the copies come back (see fvInstanceOf).
      const collapseShared = !stageFilter && !_only && !(OL._fv && OL._fv._printing);
      // A process another process of this workflow calls out to ("See NEW Find or Create Contact...") is drawn in full only when this
      // one workflow is open; on a stage or All stages it is just the teal callout beside the step that calls it.
      const calledIds = new Set();
      if (!_fWf && !(OL._fv && OL._fv._printing) && typeof OL.fvJumpsOf === 'function') {
        const inWf = new Set((wf.resourceIds || []).map(String));
        (wf.resourceIds || []).forEach(id => { const cr = resources.find(r => String(r.id) === String(id)); if (!cr) return;
          (cr.steps || []).forEach(st => OL.fvJumpsOf(st).forEach(j => { if (j && j.resId && String(j.resId) !== String(cr.id) && inWf.has(String(j.resId))) calledIds.add(String(j.resId)); })); });
      }
      const shared = [];
      const _secOf = (r) => (r && r.type === 'Zap' && !r._inst) ? mapSectionParts(r) : [];
      const _homeOf = (r) => { const w = wfAll.find(x => (x.resourceIds || []).map(String).includes(String(r.id))); return w ? String(w.id) : ''; };
      const wfRes0 = [...new Set((wf.resourceIds || []).map(String))]   // a Zap listed twice would draw twice under one id
        .map(id => resources.find(r => String(r.id) === String(id)))
        // A resource placed in several workflows is drawn in each of them (see fvInstanceOf).
        .filter(r => r && (r.steps || []).length > 0)
        .filter(r => _only || !calledIds.has(String(r.id)))
        .filter(r => { if (collapseShared && r.isGlobal && fvFirstHome(r, wfAll) !== String(wf.id)) { shared.push(r); return false; } return true; })
        .map(r => (r.isGlobal && fvFirstHome(r, wfAll) !== String(wf.id)) ? fvInstanceOf(r, wf.id) : r);
      // a Zap with map sections stands here as the sections that belong in this workflow; sections chosen for this workflow from a Zap that lives elsewhere join the end
      const wfRes = [];
      wfRes0.forEach(r => {
        const parts = _secOf(r);
        if (!parts.length) { wfRes.push(r); return; }
        parts.forEach((pt, k) => { const hs = fvSectionHomes(r, pt, _homeOf(r) || wf.id); if (hs.includes(String(wf.id))) wfRes.push(fvSectionInstance(r, pt, k, hs.length > 1 ? wf.id : '')); });
      });
      resources.forEach(r => {
        const parts = _secOf(r); if (!parts.length) return;
        const home = _homeOf(r); if (home === String(wf.id)) return;
        parts.forEach((pt, k) => { const hs = fvSectionHomes(r, pt, home); if (hs.includes(String(wf.id)) && (r.sectionWf || {})[String(pt.startId)]) {
          const inst = fvSectionInstance(r, pt, k, hs.length > 1 ? wf.id : ''); const hw = wfAll.find(x => String(x.id) === home);
          if (hw) inst.name = `${inst.name} (from ${hw.name || 'another workflow'})`;     // so a section moved here says where it came from
          if (wfRes.some(x => fvDomKey(x) === fvDomKey(inst))) return;   // this workflow already holds that section: drawing it again gave two cards under one id
          wfRes.push(inst);
        } });
      });
      // A step that launches another resource shows the part of that resource it starts, in place, instead of a "launches ..." tag: the steps
      // reachable from the launched step, and for a resource split into map sections only that section (a hand-off from one section to
      // another section of the same Zap keeps its tag, so the sections you placed elsewhere stay where you put them).
      {
        const _showH = !!OL._fv.showHiddenSteps; let _sig = '';
        for (let _pass = 0; _pass < 8; _pass++) {
          const need = new Map();
          wfRes.forEach(inst => (inst.steps || []).forEach(st => {
            if (st.hideOnMap && !_showH) return;
            const _jl = (typeof OL.fvJumpsOf === 'function' ? OL.fvJumpsOf(st) : []).filter(j => j && j.resId && j.stepId && String(j.resId) !== String(inst.id)).map(j => ({ targetId: `${j.resId}-${j.stepId}` }));   // a "See ..." card that points at a step or section draws it here; the top of a process stays a card
            (((st.logic && st.logic.out) || []).filter(l => !(Array.isArray(st.hideLinks) && st.hideLinks.map(String).includes(String(l.targetId))))).concat(_jl).forEach(l => {
              if (!l.targetId) return;
              const ix = OL._refSplitIdx(String(l.targetId)); if (ix < 0) return;
              const rid = String(l.targetId).substring(0, ix), tid = String(l.targetId).substring(ix + 1);
              const _same = rid === String(inst.id);   // a path to another section of the same Zap draws a copy of that section here (one level: a copy does not pull more copies)
              if (_same && (inst._hand || !inst._secStart)) return;
              const r2 = resources.find(r => String(r.id) === rid); if (!r2 || !(r2.steps || []).length) return;
              const parts = (r2.type === 'Zap' && !r2._inst) ? mapSectionParts(r2, true) : []; const part = parts.length >= 2 ? parts.find(pt => pt.ids.has(tid)) : null;
              if (parts.length >= 2 && !part) return;
              if (_same && (!part || String(part.startId) === String(inst._secStart))) return;
              // already drawn in this workflow: a step you placed still gets a copy beside the step that launches it (the line used to run to the far one and became a tag); a copy does not pull more copies of what is already drawn
              if (inst._hand && wfRes.some(x => !x._hand && String(x.id) === rid && (!part || !x._secStart || String(x._secStart) === String(part.startId)))) return;
              const byId = new Map(r2.steps.map(x => [String(x.id), x])); if (!byId.has(tid)) return;
              const key = rid + ':' + (part ? part.startId : 'all');
              const slot = need.get(key) || { r2, part, starts: [], ids: new Set(), from: inst }; need.set(key, slot);
              if (!slot.starts.includes(tid)) slot.starts.push(tid);
              // a line that lands on the first step of a map section brings the whole section in; any other step brings its run up to where the paths split
              if (part && String(part.startId) === tid) part.ids.forEach(x => slot.ids.add(String(x)));
              const q = (part && String(part.startId) === tid) ? [] : [tid];
              while (q.length) {
                const x = q.shift(); if (slot.ids.has(x) || (part && !part.ids.has(x))) continue; slot.ids.add(x);
                const sx = byId.get(x); const i = r2.steps.indexOf(sx);
                const outs = ((sx.logic && sx.logic.out) || []).map(o => { const k2 = o && o.targetId ? OL._refSplitIdx(String(o.targetId)) : -1; return k2 >= 0 && String(o.targetId).substring(0, k2) === rid ? String(o.targetId).substring(k2 + 1) : null; }).filter(t => t && byId.has(t) && t !== x);
                const nxt = outs.length ? outs : (!sx.noAutoNext && r2.steps[i + 1] ? [String(r2.steps[i + 1].id)] : []);
                // a picked step brings the steps that follow it; sections end where the paths split, so that stops at the section's edge
                nxt.forEach(t => q.push(t));
              }
            });
          }));
          const sig = [...need.entries()].map(([k, v]) => k + ':' + [...v.ids].sort().join(',')).sort().join('|');
          if (sig === _sig) break;
          _sig = sig;
          for (let i = wfRes.length - 1; i >= 0; i--) if (wfRes[i]._hand) wfRes.splice(i, 1);
          need.forEach((v) => {
            const inst = fvSectionInstance(v.r2, { startId: v.part ? v.part.startId : v.starts[0], marked: !!(v.part && v.part.marked), name: v.part ? v.part.name : '', ids: v.ids }, 'h' + (v.part ? v.part.startId : v.starts[0]), wf.id);
            Object.defineProperty(inst, '_hand', { value: true, enumerable: true });
            Object.defineProperty(inst, '_handWf', { value: String(wf.id), enumerable: true });
            Object.defineProperty(inst, '_handFrom', { value: fvDomKey(v.from), enumerable: true });
            wfRes.push(inst);
          });
        }
      }
      if (OL._fv.flowOrder !== false) { const _fo = fvFlowOrder(wfRes); wfRes.splice(0, wfRes.length, ..._fo); }
      // a copy drawn for a link stands directly after the resource that links to it
      for (let i = wfRes.length - 1; i >= 0; i--) {
        const h = wfRes[i]; if (!h._hand || !h._handFrom) continue;
        const src = wfRes.findIndex(x => !x._hand && fvDomKey(x) === h._handFrom); if (src < 0 || src === i - 1) continue;
        wfRes.splice(i, 1); wfRes.splice(src < i ? src + 1 : src, 0, h);
      }   // resources in the order the flow runs: a Zap that hands off to another comes first
      if (_only) { for (let i = wfRes.length - 1; i >= 0; i--) if (String(wfRes[i].id) !== _only) wfRes.splice(i, 1); if (!wfRes.length) return; }
      // Empty workflows and stages are kept on screen (not in print) so they can be renamed, deleted or added to.
      if (wfRes.length > 0 || !(OL._fv && OL._fv._printing)) { const ordered = wf.lockColumnOrder ? wfRes : fvOrderColumns(wfRes); (OL._fv._shown = OL._fv._shown || {})[wf.id] = ordered.map(r => String(r.id)); wfGroups.push({ workflow: wf, resources: ordered, shared }); }
    });
    if (wfGroups.length > 0 || !(OL._fv && OL._fv._printing)) stageGroups.push({ stage, wfGroups });
  });

  OL._fvAutoLinkSteps(resources);

  const CARD_W    = 180;
  const COL_GAP   = 76 - (OL._fv._gapShrink || 0);   // the fit check narrows the gutters (down to 44px) when the columns still run past the edge
  const SIDE_W    = 150;  // a step's jumps are drawn as small cards beside it (width) ...
  const SIDE_GAP  = 30;   // ... with room for the arrow between the step and them
  const ZONE_PAD  = 20;
  // While the printout is being drawn the layout is tightened: no stage label when there is only one stage, and a short
  // process heading (the draft chip is not printed, so its room is given back).
  const PRINTING  = !!(OL._fv && OL._fv._printing);
  const SHOW_STAGE_LBL = !PRINTING || stageGroups.filter(g => g.stage).length > 1;
  const ZONE_HDR  = SHOW_STAGE_LBL ? 22 : 0;   // stage label height
  const WF_PAD    = 22;   // padding inside workflow sub-zone
  const WF_HDR    = 26;   // workflow sub-zone label height
  // resource column header height: the name, then (for a draft) its Open chip, then the callout chips
  const _hasCallouts = typeof OL.fvCalloutsFor === 'function' && (resources || []).some((r) => { try { return OL.fvCalloutsFor(r).some((c) => c.source !== 'logic'); } catch (e) { return false; } });
  // Resource titles wrap instead of being cut off (they print in full). Room for the longest one is reserved under every
  // heading so the rows stay level: lines are counted greedily at roughly 21 characters across a one-column heading.
  const HDR_LINE_H = 13;
  const _hdrLines = (name) => { let lines = 1, cur = 0; String(name || '').split(/\s+/).filter(Boolean).forEach((w) => { if (cur && cur + 1 + w.length > 21) { lines++; cur = w.length; } else cur += (cur ? 1 : 0) + w.length; }); return lines; };
  const EXTRA_HDR = (Math.min(3, Math.max(1, ...(resources || []).filter((r) => r && (r.steps || []).length).map((r) => _hdrLines(r.name)))) - 1) * HDR_LINE_H;
  // a multi-placement resource also has its label / condition text and a link chip per other placement under its title
  const _plcRows = Math.min(4, Math.max(0, ...(resources || []).filter((r) => r && r.isGlobal && (r.steps || []).length).map((r) => {
    const pl = typeof OL.getPlacements === 'function' ? OL.getPlacements(r) : (r.placements || []);
    const txt = Math.max(0, ...pl.map((p) => String([p.label, typeof OL.placementWhenText === 'function' ? OL.placementWhenText(r, p) : ''].filter(Boolean).join(' · ')).length));
    return Math.ceil(txt / 34) + Math.max(0, pl.filter((p) => p.workflowId).length - 1);
  })));
  const EXTRA_PLC = _plcRows * 12;
  const RES_HDR   = EXTRA_HDR + EXTRA_PLC + (PRINTING ? 30 + (_hasCallouts ? 26 : 0) : ((resources || []).some((r) => r && r.isDraft) ? 70 : 50))
    + (typeof OL.fvRefUsers === 'function' && (resources || []).some((r) => r && OL.fvRefUsers(r.id).length) ? 22 : 0);
  const STAGE_GAP = 48;
  const WF_GAP    = 20;
  const PAD_X     = 48;
  const PAD_Y     = 36;
  const EST_STEP  = 100;
  const CONSOL_H  = 44;   // estimated collapsed consolidated card height

  // -- Responsive arrangement: how many card columns fit the window (or the paper, when printing) -----
  {
    const wrapEl = document.getElementById('fv-canvas-wrap');
    const availW = fvLayoutWidth();
    const colBox = { cardW: CARD_W, colGap: COL_GAP, padX: PAD_X };
    // A number is a cap on columns across a row, never more than fit the window (printing passes its own exact count)
    const maxColsRaw = OL._fv._colsOverride ? chooseCols(OL._fv._colsOverride, availW, colBox)
      : typeof OL._fv.flowShape === 'number' ? Math.min(OL._fv.flowShape, chooseCols('auto', availW, colBox))
      : chooseCols(OL._fv.flowShape || 'auto', availW, colBox);
    // A cap set by the fit check after a first draw that ran past the edge (see renderVisualizer)
    const maxCols = OL._fv._fitCapCols ? Math.min(maxColsRaw, OL._fv._fitCapCols) : maxColsRaw;
    OL._fv._laneCols = Number.isFinite(maxCols) ? maxCols : undefined;   // read by _fvLayoutResource (paths wrap into rows)
    OL._fv._renderedCols = maxCols;
    if (Number.isFinite(maxCols)) {
      // Zaps that sit side by side in a workflow wrap onto further rows when they would not fit the width
      stageGroups.forEach(sg => {
      sg.wfGroups = sg.wfGroups.flatMap(g => {
          const rows = []; let cur = []; let used = 0;
          g.resources.forEach(r => {
            const lay = OL._fvLayoutResource(r);
            const _side = (r.steps || []).some((st) => typeof OL.fvJumpCardsOf === 'function' && OL.fvJumpCardsOf(st, r).length) ? Math.ceil((SIDE_W + SIDE_GAP) / (CARD_W + COL_GAP)) : 0;   // a process whose steps have small jump cards beside them is wider than its columns
            const w = 1 + _side + Math.ceil(Math.max(0, ...Object.values(lay).map(l => l.colOffset)));
            // a Zap that a step in this row starts (a webhook hand-off) stays in the row, beside the Zap that starts it, so it reads as the
            // next step of that flow rather than being sent to a row of its own below
            const _calledHere = cur.some((c) => String(c.id) !== String(r.id) && (c.steps || []).some((st) => ((st.logic && st.logic.out) || []).some((l) => l && l._hookdir && l.targetId && String(l.targetId).startsWith(String(r.id) + '-'))));
            if (cur.length && used + w > maxCols && !_calledHere && !(OL._fv.timeRows !== false && OL._fv.treeLayout !== false && !PRINTING)) { rows.push(cur); cur = []; used = 0; }   // the tree lays a whole workflow out at once, so it is not cut into rows
            cur.push(r); used += w;
          });
          if (cur.length) rows.push(cur);
          if (!rows.length) return [g];
          return rows.map((rs, i) => ({ workflow: i === 0 ? g.workflow : { ...g.workflow, name: `${g.workflow.name} (cont.)`, _isCont: true }, resources: rs, shared: i === 0 ? (g.shared || []) : [] }));
        });
      });
    }
  }

  const allActiveResources = [];
  const stageMeta = [];
  let currentY = PAD_Y;

  // ── Helper: build merged flow sequence for a workflow group ──────────────────
  // Returns [{type:'columns', sections:[{res,steps:[]}]}, {type:'consolidated', groupName, members:[{res,step}]}, ...]
  // two steps of one process are siblings when a single step sends people to both (the branches of a decision)
  function areSiblings(res, a, b) {
    if (!a || !b) return false;
    const ida = `${res.id}-${a.id}`, idb = `${res.id}-${b.id}`;
    return (res.steps || []).some(p => {
      const outs = ((p.logic && p.logic.out) || []).map(l => l.targetId);
      return outs.includes(ida) && outs.includes(idb);
    });
  }
  function buildMergedFlow(wfRes) {
    // Find consolidated groups (stepGroup appearing in >1 resource)
    const groupMap = {};
    wfRes.forEach(res => {
      (res.steps || []).forEach(step => {
        if (!step.stepGroup) return;
        if (!groupMap[step.stepGroup]) groupMap[step.stepGroup] = [];
        groupMap[step.stepGroup].push({ res, step });
      });
    });
    const consolidatedGroups = {};
    Object.entries(groupMap).forEach(([g, members]) => {
      if (members.length > 1) consolidatedGroups[g] = members;
    });
    // A group whose steps all belong to ONE imported Zap is a combined card inside that Zap's lanes: it takes a place in the lane
    // grid like any step (see layoutLanes' `collapse`), instead of being a card in the stack of the workflow, which pulled the
    // lanes apart and left a card between every stretch of steps.
    const laneGroupSet = new Map();   // resource -> the names of its combined groups
    const laneItems = [];
    const laneSkip = new Set();       // "resId-stepId" of the steps that are drawn inside those cards
    Object.entries(consolidatedGroups).forEach(([g, members]) => {
      const r0 = members[0].res;
      if (!isLaneResource(r0) || !members.every(m => m.res === r0)) return;
      if (!laneGroupSet.has(r0)) laneGroupSet.set(r0, new Set());
      laneGroupSet.get(r0).add(g);
      laneItems.push({ type: 'consolidated', lane: true, laneRes: r0, groupName: g, members, continuing: [] });
      members.forEach(m => laneSkip.add(`${m.res.id}-${m.step.id}`));
      delete consolidatedGroups[g];
    });
    const isSkipped = (res, st) => laneSkip.has(`${res.id}-${st.id}`) || (st.hideOnMap && !OL._fv.showHiddenSteps);
    const consolidatedIds = new Set(
      Object.values(consolidatedGroups).flat().map(m => String(m.step.id))
    );

    if (Object.keys(consolidatedGroups).length === 0) {
      // No consolidation — single columns section
      return {
        consolidatedGroups, laneGroupSet,
        sequence: [...laneItems, { type: 'columns', sections: wfRes.map(res => ({ res, steps: (res.steps || []).filter(st => !isSkipped(res, st)) })) }]
      };
    }

    // Build per-resource annotated flow
    const perResFlow = wfRes.map(res => {
      const flow = [];
      const seenGroups = new Set();
      (res.steps || []).forEach(step => {
        if (consolidatedIds.has(String(step.id))) {
          const g = Object.entries(consolidatedGroups).find(([, ms]) =>
            ms.some(m => String(m.step.id) === String(step.id))
          )?.[0];
          if (g && !seenGroups.has(g)) { seenGroups.add(g); flow.push({ type: 'consolidated', group: g }); }
        } else if (!isSkipped(res, step)) {
          flow.push({ type: 'step', step });
        }
      });
      return flow;
    });

    // Determine group ordering. Each process lists its groups in its own order, so a group has to come after any group
    // that comes before it in some process (a group that is step 1 of one process and step 12 of another sits at the top,
    // above the groups that process reaches later). Among the groups that are free to go next, the one nearest the start
    // of any process goes first. (Sorting by that nearest position alone put groups that tie at "step 1" in a process of
    // their own ahead of a group they come after, and the cards then ran against the order of the steps.)
    const posOf = (g) => Math.min(...perResFlow.map(f => { const i = f.findIndex(x => x.type === 'consolidated' && x.group === g); return i === -1 ? Infinity : i; }));
    const names = Object.keys(consolidatedGroups);
    const before = new Map(names.map(g => [g, new Set()]));
    perResFlow.forEach(f => {
      const seq = f.filter(x => x.type === 'consolidated').map(x => x.group);
      for (let i = 1; i < seq.length; i++) before.get(seq[i]).add(seq[i - 1]);
    });
    const groupOrder = [];
    const placed = new Set();
    while (groupOrder.length < names.length) {
      const left = names.filter(g => !placed.has(g));
      let ready = left.filter(g => [...before.get(g)].every(p => placed.has(p) || p === g));
      if (!ready.length) ready = left;   // two processes disagree about the order: fall back to the nearest-to-the-start rule
      ready.sort((x, y) => posOf(x) - posOf(y) || names.indexOf(x) - names.indexOf(y));
      groupOrder.push(ready[0]); placed.add(ready[0]);
    }

    // Build merged sequence
    const sequence = [];
    const doneIds = new Set();   // "resId-stepId" of the steps already placed in a row above
    let afterPrev = new Set();   // the processes that had a step in the card just above
    const sourcesOf = wfRes.map(res => {   // the steps of the other processes that lead into this one
      const ids = [];
      wfRes.forEach(o => { if (o === res) return; (o.steps || []).forEach(st => ((st.logic && st.logic.out) || []).forEach(l => {
        if (l.targetId && String(l.targetId).startsWith(`${res.id}-`)) ids.push(`${o.id}-${st.id}`);
      })); });
      return ids;
    });
    const ptrs = wfRes.map(() => 0);

    groupOrder.forEach(group => {
      // Collect steps before this group from each resource
      const sections = wfRes.map((res, ri) => {
        const steps = [];
        // A process that does not have a step in this group has nothing "before" it: its steps are not held above the group
        // (that pushed the group down below the tallest unrelated column). They are drawn after it, with the rest.
        const hasGroup = perResFlow[ri].some(x => x.type === 'consolidated' && x.group === group);
        if (!hasGroup) return { res, steps };
        while (ptrs[ri] < perResFlow[ri].length &&
               !(perResFlow[ri][ptrs[ri]].type === 'consolidated' && perResFlow[ri][ptrs[ri]].group === group)) {
          if (perResFlow[ri][ptrs[ri]].type === 'step') steps.push(perResFlow[ri][ptrs[ri]].step);
          ptrs[ri]++;
        }
        if (ptrs[ri] < perResFlow[ri].length) ptrs[ri]++; // skip the group marker
        // Branches that run side by side (the targets of one decision, e.g. In Person / Online) belong in the SAME row. A group
        // card between them would push the second branch below the first one's card and tangle the lines, so a step that
        // is a sibling of the last step collected here is taken into this row too.
        while (steps.length && ptrs[ri] < perResFlow[ri].length && perResFlow[ri][ptrs[ri]].type === 'step'
               && areSiblings(res, steps[steps.length - 1], perResFlow[ri][ptrs[ri]].step)) {
          steps.push(perResFlow[ri][ptrs[ri]].step);
          ptrs[ri]++;
        }
        return { res, steps };
      });
      // A process that has no step in this group starts level with the step that leads into it (not after every group),
      // so the line into it stays short.
      sections.forEach(sec => sec.steps.forEach(st => doneIds.add(`${sec.res.id}-${st.id}`)));
      const memberIdx = new Set(wfRes.map((r, ri) => perResFlow[ri].some(x => x.type === 'consolidated' && x.group === group) ? ri : -1).filter(i => i >= 0));
      // Nothing comes before this card (its steps start the flow right under the card above): stack it straight under that
      // card instead of waiting for the columns that carry on from it, so the line into it stays short.
      if (!sections.some(s => s.steps.length > 0)) {
        const cont = wfRes.filter((res, ri) => {
          const at = perResFlow[ri].findIndex(x => x.type === 'consolidated' && x.group === group);
          return at !== -1 && at < perResFlow[ri].length - 1;
        });
        sequence.push({ type: 'consolidated', groupName: group, members: consolidatedGroups[group], continuing: cont });
        consolidatedGroups[group].forEach(m => doneIds.add(`${m.res.id}-${m.step.id}`));
        memberIdx.forEach(i => afterPrev.add(i));
        return;
      }
      wfRes.forEach((res, ri) => {
        if (perResFlow[ri].some(x => x.type === 'consolidated' && x.group === group)) return;
        if (!afterPrev.has(ri) && !sourcesOf[ri].some(id => doneIds.has(id))) return;   // (what carries on from the card above starts right under it too)
        const take = [];
        while (ptrs[ri] < perResFlow[ri].length && perResFlow[ri][ptrs[ri]].type === 'step') { take.push(perResFlow[ri][ptrs[ri]].step); ptrs[ri]++; }
        take.forEach(st => doneIds.add(`${res.id}-${st.id}`));
        sections[ri] = { res, steps: take };
      });
      if (sections.some(s => s.steps.length > 0)) sequence.push({ type: 'columns', sections });
      // the processes that carry on after this group: the card is lined up over them, so the flow reads straight down
      const continuing = wfRes.filter((res, ri) => {
        const at = perResFlow[ri].findIndex(x => x.type === 'consolidated' && x.group === group);
        return at !== -1 && at < perResFlow[ri].length - 1;
      });
      sequence.push({ type: 'consolidated', groupName: group, members: consolidatedGroups[group], continuing });
      // what the card leads into can start in the row right under it
      consolidatedGroups[group].forEach(m => doneIds.add(`${m.res.id}-${m.step.id}`));
      afterPrev = new Set(wfRes.map((r, ri) => perResFlow[ri].some(x => x.type === 'consolidated' && x.group === group) ? ri : -1).filter(i => i >= 0));
    });

    // Remaining steps after last group
    const trailing = wfRes.map((res, ri) => {
      const steps = [];
      while (ptrs[ri] < perResFlow[ri].length) {
        if (perResFlow[ri][ptrs[ri]].type === 'step') steps.push(perResFlow[ri][ptrs[ri]].step);
        ptrs[ri]++;
      }
      return { res, steps };
    });
    if (trailing.some(s => s.steps.length > 0)) sequence.push({ type: 'columns', sections: trailing });

    return { consolidatedGroups, laneGroupSet, sequence: [...laneItems, ...sequence] };
  }

  // ── Render ───────────────────────────────────────────────────────────────────
  stageGroups.forEach(({ stage, wfGroups }) => {
    const stageTop = currentY;
    let stageBgEl = null, stageLblEl = null;

    if (stage) {
      stageBgEl = document.createElement('div');
      stageBgEl.style.cssText = `position:absolute;left:${PAD_X - 32}px;top:${stageTop}px;
        width:200px;height:100px;border-radius:14px;
        background:rgba(255,255,255,0.016);border:1px solid rgba(255,255,255,0.05);
        pointer-events:none;`;
      frag.appendChild(stageBgEl);

      const stageLbl = document.createElement('div');
      stageLbl.style.cssText = `font-size:10px;font-weight:800;letter-spacing:0.11em;text-transform:uppercase;
        color:var(--text-muted);opacity:0.8;white-space:nowrap;overflow:hidden;
        text-overflow:ellipsis;max-width:260px;cursor:text;`;
      stageLbl.textContent = stage.name;
      stageLbl.title = `${stage.name} (double-click to rename)`;
      stageLbl.className = 'fv-rename-target';
      stageLbl.dataset.fvRename = 'stage'; stageLbl.dataset.id = stage.id;
      // wrapper holds the name plus add / rename / delete buttons (not in print)
      stageLblEl = document.createElement('div');
      stageLblEl.style.cssText = `position:absolute;left:${PAD_X}px;top:${stageTop + 10}px;display:flex;align-items:center;gap:6px;z-index:5;`;
      stageLblEl.addEventListener('mousedown', (e) => e.stopPropagation());
      stageLblEl.appendChild(stageLbl);
      if (!PRINTING) {
        const sid = String(stage.id).replace(/'/g, "\\'");
        const idxOf = () => ((OL.getCurrentProjectData() || {}).stages || []).findIndex(x => String(x.id) === String(stage.id));
        const mk = (label, title, fn, danger) => {
          const bt = document.createElement('button'); bt.type = 'button'; bt.title = title; if (label === 'trash') bt.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;pointer-events:none;"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>'; else bt.textContent = label;
          bt.style.cssText = `padding:1px 6px;font-size:10px;line-height:14px;border-radius:5px;cursor:pointer;background:var(--panel-soft);border:0.5px solid var(--panel-border);color:${danger ? '#ef4444' : 'var(--text-dim)'};`;
          bt.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
          stageLblEl.appendChild(bt);
        };
        mk('+', 'Add a stage after this one', () => OL.addStageBetween(idxOf() + 1));
        mk('trash', 'Delete stage', () => OL._fvDeleteStage(stage.id), true);
      }
      if (SHOW_STAGE_LBL) frag.appendChild(stageLblEl);
    }

    const stageContentTop = stageTop + ZONE_PAD + (stage ? ZONE_HDR : 0);
    let wfY = stageContentTop;
    const wfMetaList = [];

    wfGroups.forEach(({ workflow, resources: wfRes, shared: sharedHere }) => {
      const { sequence, laneGroupSet, consolidatedGroups: _cgs } = buildMergedFlow(wfRes);

      // Compute x positions for each resource
      const resLayouts = new Map();
      const resBaseX   = new Map();
      // Room between a process's side-by-side columns. A line that runs sideways carrying a condition ("Contact Not Found")
      // needs its tag to fit in the gap, or the tag lands on top of the next card; so such a process gets a wider gap.
      const resGap = new Map();
      const gapFor = (res, layout) => {
        let need = COL_GAP;
        // An imported Zap's lines run across the rows and down the gutters, and their tags sit anywhere along them clear of the cards, so its
        // columns need only room for the lines, not for a tag beside each other column. Without this the columns were a tag and a half apart.
        if (isLaneLayout(layout)) return COL_GAP + 12;
        (res.steps || []).forEach((st) => _fvGetEffectiveOut(st, res).forEach((l) => {
          if (!l.targetId || l._implicit) return;
          const rule = String(l.rule || '').trim();
          if (!rule) return;
          const k = OL._refSplitIdx(l.targetId);
          if (String(l.targetId.substring(0, k)) !== String(res.id)) return;
          const from = layout[st.id], to = layout[l.targetId.substring(k + 1)];
          if (!from || !to || from.colOffset === to.colOffset) return;
          const types = l.types || [l.type || 'next'];
          const marks = 1 + (types.includes('loop') || l.type === 'loop' ? 1 : 0) + (types.includes('delay') || l.type === 'delay' ? 1 : 0);
          const labelW = marks * 17 + 7 + 4 + Math.min(34, rule.length) * 5.8 + 14;
          need = Math.max(need, Math.ceil(labelW + 28));
        }));
        return Math.min(need, 300);
      };
      // a process with jumps keeps a lane for their cards to the right of each of its columns
      const sideOfRes = (res) => ((res.steps || []).some((st) => typeof OL.fvJumpCardsOf === 'function' && OL.fvJumpCardsOf(st, res).length) ? SIDE_W + SIDE_GAP : 0);
      let cumX = PAD_X;
      wfRes.forEach(r => {
        const rLayout = OL._fvLayoutResource(r, { collapse: laneGroupSet.get(r) });
        resLayouts.set(r, rLayout);
        // a process whose every card is hidden or drawn inside a combined card takes no column of its own: it shares its neighbour's
        const _inCg = new Set(Object.values(_cgs || {}).flat().map(m => `${m.res.id}-${m.step.id}`));
        const _empty = (r.steps || []).length > 0 && (r.steps || []).every(st => (st.hideOnMap && !OL._fv.showHiddenSteps) || _inCg.has(`${r.id}-${st.id}`));
        if (_empty && cumX > PAD_X) {
          const prevR = wfRes[wfRes.indexOf(r) - 1];
          resBaseX.set(r, prevR && resBaseX.has(prevR) ? resBaseX.get(prevR) : cumX);
          resGap.set(r, COL_GAP);
          return;
        }
        // A process that a step of an earlier process hands off to (a webhook call) starts straight below that step, in its column,
        // instead of in a new column to the right.
        let _baseX = cumX, _under = false;
        if (OL._fv.timeRows !== false && !PRINTING) {
          for (const c of wfRes) {
            if (c === r || !resBaseX.has(c) || String(c.id) === String(r.id)) continue;
            const hit = (c.steps || []).find((st) => ((st.logic && st.logic.out) || []).some((l) => l && l._hookdir && l.targetId && String(l.targetId).startsWith(String(r.id) + '-')
              && (r.steps || []).some((ts) => String(ts.id) === String(l.targetId).slice(String(r.id).length + 1) && !(ts.hideOnMap && !OL._fv.showHiddenSteps))));
            if (hit) { _baseX = resBaseX.get(c) + (((resLayouts.get(c) || {})[hit.id] || {}).colOffset || 0) * (CARD_W + (resGap.get(c) || COL_GAP)); _under = true; break; }
          }
        }
        // a copy drawn for a pick (a line or a "See ..." card that points at a section or step) starts straight below the step that leads to it
        if (!_under && r._hand && r._handFrom && OL._fv.timeRows !== false && !PRINTING) {
          const c = wfRes.find(x => fvDomKey(x) === r._handFrom && resBaseX.has(x));
          if (c) {
            const mine = new Set((r.steps || []).map(ts => String(ts.id)));
            const hit = (c.steps || []).find((st) => ((st.logic && st.logic.out) || []).some((l) => { const k = l && l.targetId ? OL._refSplitIdx(String(l.targetId)) : -1; return k > 0 && String(l.targetId).substring(0, k) === String(r.id) && mine.has(String(l.targetId).substring(k + 1)); })
              || (typeof OL.fvJumpsOf === 'function' ? OL.fvJumpsOf(st) : []).some((j) => j && String(j.resId) === String(r.id) && j.stepId && mine.has(String(j.stepId))));
            if (hit) { _baseX = resBaseX.get(c) + (((resLayouts.get(c) || {})[hit.id] || {}).colOffset || 0) * (CARD_W + (resGap.get(c) || COL_GAP)); _under = true; }
          }
        }
        const maxOff = Math.max(0, ...Object.values(rLayout).map(l => l.colOffset));
        const g = gapFor(r, rLayout) + sideOfRes(r);
        const _span = maxOff * (CARD_W + g) + CARD_W + COL_GAP + sideOfRes(r);
        // a process stacked under its caller must still end inside the visible width: slide it left just enough, never past the left padding
        if (_under && !r._hand && !OL._fv._colsOverride && OL._fv.flowShape !== 'wide') {
          const _room = fvLayoutWidth() - PAD_X - (_span - COL_GAP - (r._hand ? sideOfRes(r) : 0)) - (OL._fv._clampExtra || 0);
          OL._fv._hadUnder = true;
          _baseX = Math.max(PAD_X, Math.min(_baseX, _room));
        }
        resBaseX.set(r, _baseX);
        resGap.set(r, g);
        if (_under) cumX = Math.max(cumX, _baseX + _span); else cumX += _span;
      });
      const wfWidth = Math.max(cumX - PAD_X - COL_GAP + 28, 60);
      const wfRight = PAD_X + wfWidth;

      // Workflow sub-zone background
      const wfBgEl = document.createElement('div');
      wfBgEl.style.cssText = `position:absolute;left:${PAD_X - 24}px;top:${wfY}px;
        width:${wfWidth + 20}px;height:100px;border-radius:12px;
        background:rgba(255,255,255,0.01);border:1px solid rgba(255,255,255,0.038);
        pointer-events:none;`;
      frag.appendChild(wfBgEl);

      const wfName = document.createElement('div');
      wfName.style.cssText = `font-size:10px;font-weight:700;letter-spacing:0.07em;text-transform:uppercase;
        color:var(--accent);opacity:0.85;white-space:nowrap;overflow:hidden;
        text-overflow:ellipsis;max-width:${Math.max(wfWidth - 10, 80)}px;cursor:text;`;
      wfName.textContent = workflow.name;
      wfName.title = `${workflow.name} (double-click to rename)`;
      wfName.className = 'fv-rename-target';
      wfName.dataset.fvRename = 'workflow'; wfName.dataset.id = workflow.id;
      const wfLblEl = document.createElement('div');
      wfLblEl.style.cssText = `position:absolute;left:${PAD_X}px;top:${wfY + 9}px;display:flex;align-items:center;gap:6px;z-index:5;`;
      wfLblEl.addEventListener('mousedown', (e) => e.stopPropagation());
      wfLblEl.appendChild(wfName);
      if (workflow._isCont && !OL.fvShowResNames()) wfName.style.display = 'none';
      if ((sharedHere || []).length) {
        const homeName = (r) => { const h = (OL.getWorkflows() || []).find(w => String(w.id) === fvFirstHome(r, OL.getWorkflows() || [])); return h ? h.name : 'its first workflow'; };
        const shown = sharedHere.slice(0, 3);
        shown.forEach(r => {
          const ch = document.createElement('button'); ch.type = 'button';
          ch.title = `Shared: ${r.name} is drawn once, in ${homeName(r)}. Click to jump to it. Pick just this workflow in the filter to see its steps here too.`;
          ch.textContent = `↗ ${r.name.length > 30 ? r.name.slice(0, 29) + '…' : r.name}`;
          ch.style.cssText = 'padding:1px 8px;font-size:10px;line-height:14px;border-radius:99px;cursor:pointer;background:var(--panel-soft);border:1px solid #7c3aed;color:var(--text-main);white-space:nowrap;';
          ch.addEventListener('click', (e) => { e.stopPropagation(); OL.fvJumpToPlacement(r.id, fvFirstHome(r, OL.getWorkflows() || [])); });
          wfLblEl.appendChild(ch);
        });
        if (sharedHere.length > shown.length) { const more = document.createElement('span'); more.className = 'tiny muted'; more.textContent = `+${sharedHere.length - shown.length} more shared`; more.title = sharedHere.slice(3).map(r => r.name).join('\n'); wfLblEl.appendChild(more); }
      }
      if (!PRINTING && OL.fvShowResNames() && ((OL.getCurrentProjectData() || {}).workflows || []).some(w => String(w.id) === String(workflow.id))) {
        const mk = (label, title, fn, danger) => {
          const bt = document.createElement('button'); bt.type = 'button'; bt.title = title; if (label === 'trash') bt.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="display:block;pointer-events:none;"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>'; else bt.textContent = label;
          bt.style.cssText = `padding:1px 6px;font-size:10px;line-height:14px;border-radius:5px;cursor:pointer;background:var(--panel-soft);border:0.5px solid var(--panel-border);color:${danger ? '#ef4444' : 'var(--text-dim)'};`;
          bt.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
          wfLblEl.appendChild(bt);
        };
        if (stage) mk('+', 'Add another workflow to this stage', () => OL._fvCreateWorkflow(stage.id));
        mk('trash', 'Delete workflow', () => OL.deleteWorkflow(workflow.id), true);
      }
      frag.appendChild(wfLblEl);

      const wfContentTop = wfY + WF_PAD + WF_HDR;

      // Resource headers
      const resMeta = [];
      wfRes.forEach(res => {
        allActiveResources.push(res);
        const tc   = OL._fvGetType(res.type);
        const colX = resBaseX.get(res);
        const hdrEl = document.createElement('div');
        hdrEl.className = 'fv-callout-host fv-steps-res-head';
        hdrEl.id = `fv-reshead-${fvDomKey(res)}`;
        hdrEl.dataset.resId = res.id;
        const _lay = resLayouts.get(res) || {};
        const _maxOff = Math.max(0, ...Object.values(_lay).map(l => l.colOffset));
        const headW = Math.max(CARD_W, CARD_W + _maxOff * (CARD_W + (resGap.get(res) || COL_GAP)));
        hdrEl.style.cssText = `position:absolute;left:${colX}px;top:${wfContentTop + 2}px;
          width:${headW}px;z-index:6;`;
        hdrEl.innerHTML = `
          <div style="display:flex;align-items:flex-start;gap:5px;flex-wrap:wrap;">
            <div style="${OL.fvShowResNames() ? '' : 'display:none;'}width:7px;height:7px;border-radius:50%;background:${tc.color};flex-shrink:0;margin-top:3px;"></div>
            <span title="${esc(res.name)} (double-click to rename)" class="fv-rename-target" data-fv-rename="resource" data-id="${esc(res.id)}"
                  style="${OL.fvShowResNames() ? '' : 'display:none;'}font-size:10px;font-weight:700;color:${tc.color};text-transform:uppercase;
                         letter-spacing:0.06em;white-space:normal;overflow-wrap:anywhere;line-height:1.25;
                         max-width:${headW - 20}px;">${esc(res.name)}</span>${(() => {
              if (!res.isGlobal) return '';
              const pl = typeof OL.getPlacements === 'function' ? OL.getPlacements(res) : (res.placements || []);
              const mine = pl.find(p => String(p.workflowId) === String(workflow.id)) || {};
              const when = typeof OL.placementWhenText === 'function' ? OL.placementWhenText(res, mine) : '';
              const bits = [mine.label, when].filter(Boolean).join(' · ');
              const chip = (w, label, p) => `<span role="button" tabindex="0" title="Jump to this resource in ${esc(w ? w.name : 'that workflow')}" onclick="event.stopPropagation();OL.fvJumpToPlacement('${esc(String(res.id))}','${esc(String(p.workflowId))}')" style="cursor:pointer;font-size:9px;line-height:1.3;color:#7c3aed;white-space:normal;overflow-wrap:anywhere;border:1px solid #7c3aed55;border-radius:10px;padding:0 6px;">${esc(label)}</span>`;
              return (bits ? `<span style="flex:1 1 100%;font-size:9px;line-height:1.3;color:var(--text-muted);white-space:normal;overflow-wrap:anywhere;">${esc(bits)}</span>` : '')
                + pl.filter(p => p.workflowId && String(p.workflowId) !== String(workflow.id)).map(p => {
                  const w = wfAll.find(x => String(x.id) === String(p.workflowId));
                  return chip(w, `↗ ${w ? w.name : 'workflow'}${p.label ? ' · ' + p.label : ''}`, p);
                }).join('');
            })()}
          </div>
          ${res.isDraft ? `<div style="margin-top:4px;"><span class="fo-draft-chip fo-draft-chip-link" role="button" tabindex="0" title="Open in Frame-out" style="display:inline-block;margin:0;white-space:nowrap;" onclick="event.stopPropagation(); OL.openFrameOut('${res.id}')" onkeydown="if(event.key==='Enter'){event.stopPropagation(); OL.openFrameOut('${res.id}')}">DRAFT · Open in Frame-out</span></div>` : ''}
          ${typeof OL.fvCalloutStrip === 'function' ? OL.fvCalloutStrip(res) : ''}`;
        {
          const _ic = (d) => `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
          const _rid = esc(String(res.id)), _wid = esc(String(workflow.id));
          hdrEl.insertAdjacentHTML('beforeend', `<span class="fv-col-ctl" onclick="event.stopPropagation()" onmousedown="event.stopPropagation()">
            <button type="button" class="fv-col-btn" title="Move this process left" aria-label="Move this process left" onclick="OL.fvMoveColumn('${_wid}','${_rid}',-1)">${_ic('<path d="m15 18-6-6 6-6"/>')}</button>
            <button type="button" class="fv-col-btn" title="Move this process right" aria-label="Move this process right" onclick="OL.fvMoveColumn('${_wid}','${_rid}',1)">${_ic('<path d="m9 18 6-6-6-6"/>')}</button>
            ${workflow.lockColumnOrder ? `<button type="button" class="fv-col-btn" title="Back to automatic order" aria-label="Back to automatic order" onclick="OL.fvAutoColumns('${_wid}')">${_ic('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>')}</button>` : ''}
          </span>`);
        }
        frag.appendChild(hdrEl);
        resMeta.push({ res, hdrEl, layout: resLayouts.get(res), colX });
      });

      const colY0 = wfContentTop + RES_HDR;

      // Render each sequence item
      const seqMeta = []; // for measurement pass
      let estY = colY0;

      sequence.forEach((item, seqIdx) => {
        if (item.type === 'columns') {
          const sectionCards = [];
          item.sections.forEach(({ res, steps }) => {
            const tc     = OL._fvGetType(res.type);
            const layout = resLayouts.get(res);
            const colX   = resBaseX.get(res);
            steps.forEach((step, idx) => {
              const li = layout[step.id] || { colOffset: 0, row: idx };
              const x  = colX + li.colOffset * (CARD_W + (resGap.get(res) || COL_GAP));
              const y  = estY + idx * (EST_STEP + STEP_GAP);
              step.coords = { x, y };

              const appBadge = step.appName
                ? `<span class="fv-step-badge" style="background:var(--accent-glow);color:var(--accent);">${esc(step.appName.substring(0,12))}</span>`
                : '';
              const assigneeBadges = (step.assignees || []).slice(0, 2).map(a => a.type === 'role'
                ? `<span class="fv-step-badge" title="${esc(fvRoleTip(a))}" style="background:var(--accent-glow);color:var(--accent);"><i data-lucide="users" style="width:9px;height:9px;display:inline-block;vertical-align:-1px;margin-right:2px;"></i>${esc((a.name||'').substring(0,12))}</span>`
                : `<span class="fv-step-badge" title="${esc(a.name || '')}" style="background:rgba(255,255,255,0.06);color:var(--text-dim);">${esc((a.name||'').substring(0,12))}</span>`
              ).join('') + ((step.assignees || []).length > 2 ? `<span class="fv-step-badge" title="${esc((step.assignees || []).slice(2).map(a => a.name).join(', '))}" style="background:rgba(255,255,255,0.06);color:var(--text-dim);">+${(step.assignees || []).length - 2}</span>` : '');
              const groupTag = step.stepGroup
                ? `<span class="fv-step-group-tag">${esc(step.stepGroup)}</span>`
                : '';

              const div = document.createElement('div');
              div.className = 'fv-step-card';
              div.id = `fv-step-${fvDomKey(res)}-${step.id}`;
              if (res._inst) div.dataset.inst = res._inst;
              div.dataset.resId  = res.id;
              div.dataset.stepId = step.id;
              div.style.left = x + 'px';
              div.style.top  = y + 'px';
              div.innerHTML = `
                
                ${typeof OL.fvFlagHtml === 'function' ? OL.fvFlagHtml(step, res) : ''}
                <button type="button" class="fv-next-add" title="Where this step goes next: a step, a section or another process" aria-label="Where this step goes next" onclick="event.stopPropagation(); OL.fvNextPop('${res.id}','${step.id}', event)">+</button>
                <div class="fv-step-card-accent" style="background:${tc.color};"></div>
                ${typeof OL.fvJumpRowsIn === 'function' ? OL.fvJumpRowsIn(step, res) : ''}
                <div class="fv-step-card-body" onclick="event.stopPropagation();OL._fvSelectStep('${res.id}','${step.id}','${res._inst || ''}')">
                  <div style="display:flex;align-items:flex-start;gap:7px;">
                    <span style="flex-shrink:0;width:18px;height:18px;border-radius:50%;
                                 background:${tc.color}22;color:${tc.color};border:1px solid ${tc.color}44;
                                 font-size:9px;font-weight:800;display:flex;
                                 align-items:center;justify-content:center;margin-top:1px;">${(() => { const n = (res.steps || []).findIndex(x => String(x.id) === String(step.id)); return (n >= 0 ? n : idx) + 1; })()}</span>
                    <div style="min-width:0;flex:1;">
                      <div class="fv-step-name">${esc(step.name||'Unnamed Step')}</div>
                      <div class="fv-step-badges" style="margin-top:4px;">${appBadge}${assigneeBadges}${groupTag}${typeof OL.updatedPillHtml === 'function' ? OL.updatedPillHtml(step) : ''}</div>
                    </div>
                  </div>
                  ${typeof OL.fvStepCalloutStrip === 'function' ? OL.fvStepCalloutStrip(step, res, 'card') : ''}
                </div>
                <!-- the ways out are drawn as small cards beside this one (see sideInfo in _fvRenderSteps), not as rows here -->
                <!-- Connection ports removed: their handler (OL._fvStartConnection) never existed, so they only
                     showed dots that threw an error when pressed, and added ~5,000 elements to big maps. -->`;
              frag.appendChild(div);
              sectionCards.push({ res, step, el: div, idx });
            });
          });
          const estH = Math.max(...item.sections.map(s => s.steps.length), 1) * (EST_STEP + STEP_GAP);
          seqMeta.push({ type: 'columns', sectionCards, estH });
          estY += estH;

        } else if (item.type === 'consolidated') {
          const { groupName, members } = item;
          // Center a standard-width card under the member resource columns
          const memberResources = [...new Set(members.map(m => m.res))];
          // line the card up over the columns that continue after it (so what follows sits straight below it);
          // when none continue, centre it over all the member columns as before
          const carryOn = (item.continuing || []).filter(r => memberResources.includes(r));
          const memberXs = (carryOn.length ? carryOn : memberResources).map(r => resBaseX.get(r)).filter(x => x !== undefined);
          const spanLeft  = memberXs.length ? Math.min(...memberXs) : PAD_X;
          const spanRight = memberXs.length ? Math.max(...memberXs) + CARD_W : PAD_X + wfWidth;
          const consolCenterX = (spanLeft + spanRight) / 2;
          const cardW   = CARD_W;
          let cardX   = Math.round(consolCenterX - cardW / 2);
          const cardY   = estY;
          if (item.lane) {   // inside an imported Zap: the card stands in the grid cell of the group's first member
            const lr = item.laneRes; const li = (resLayouts.get(lr) || {})[String(members[0].step.id)] || { colOffset: 0 };
            cardX = Math.round(resBaseX.get(lr) + li.colOffset * (CARD_W + (resGap.get(lr) || COL_GAP)));
            item.laneX = cardX;
          }

          // Use first member's type color and step name — all members share the same step
          // the step marked as the group's title (button on each step when the card is open) names the card; otherwise the first
          const titleM     = members.find(m => m.step.groupTitle) || members[0];
          const consolTc   = OL._fvGetType(titleM.res.type);
          const consolName = titleM.step.name || 'Unnamed Step';
          const consolApp  = titleM.step.appName || '';

          const consolEl = document.createElement('div');
          consolEl.className = 'fv-step-card';
          consolEl.id = `fv-consol-${String(groupName).replace(/\W+/g,'-')}`;
          consolEl.style.cssText = `left:${cardX}px;top:${cardY}px;width:${cardW}px;`;
          const isExpanded = OL._fv.expandedGroups.has(groupName);
          consolEl.dataset.np = JSON.stringify(members.map(m => ({ r: String(m.res.id), s: String(m.step.id), n: String(m.step.name || 'Unnamed step').slice(0, 60), p: String(m.res.name || '').slice(0, 40) })));   // the steps the (+) can act on
          consolEl.innerHTML = `
            <button type="button" class="fv-next-add" title="Where this group goes next" aria-label="Where this group goes next" onclick="event.stopPropagation(); OL.fvNextPop('${titleM.res.id}','${titleM.step.id}', event)">+</button>
            <div class="fv-step-card-accent" style="background:${consolTc.color};"></div>
            <div class="fv-step-card-body fv-consol-header" data-group="${esc(groupName)}"
                 onclick="OL._fvToggleConsolidated(this)" style="cursor:pointer;">
              <div style="display:flex;align-items:flex-start;gap:7px;">
                <span style="flex-shrink:0;width:18px;height:18px;border-radius:50%;
                             background:${consolTc.color}22;color:${consolTc.color};
                             border:1px solid ${consolTc.color}44;
                             font-size:9px;display:flex;align-items:center;
                             justify-content:center;margin-top:1px;">
                  ${OL.getLucideSVG('git-merge',9,'currentColor')}
                </span>
                <div style="min-width:0;flex:1;">
                  <div class="fv-step-name">${esc(consolName)}</div>
                  <div class="fv-step-badges" style="margin-top:4px;">
                    ${consolApp ? `<span class="fv-step-badge" style="background:var(--accent-glow);color:var(--accent);">${esc(consolApp.substring(0,12))}</span>` : ''}
                    <span class="fv-step-badge" style="background:${consolTc.color}22;color:${consolTc.color};">×${members.length}</span>
                    ${OL.getLucideSVG(isExpanded ? 'chevron-up' : 'chevron-down',10,'var(--text-muted)')}
                  </div>
                </div>
              </div>
            </div>
            <div class="fv-consol-body" style="display:${isExpanded ? 'flex' : 'none'};">
              ${members.map(m => {
                const tc = OL._fvGetType(m.res.type);
                const appBadge = m.step.appName
                  ? `<span class="fv-step-badge" style="background:var(--accent-glow);color:var(--accent);margin-top:4px;">${esc(m.step.appName.substring(0,14))}</span>`
                  : '';
                return `<div class="fv-consol-instance" style="cursor:pointer;"
                            onclick="event.stopPropagation();OL._fvSelectStep('${m.res.id}','${m.step.id}')">
                  <div style="font-size:9px;font-weight:700;color:${tc.color};text-transform:uppercase;letter-spacing:0.04em;margin-bottom:3px;">${esc(m.res.name)}</div>
                  <div style="font-size:11px;color:var(--text-main);line-height:1.3;">${esc(m.step.name||'Unnamed Step')}</div>
                  ${appBadge}
                  ${m === titleM
                    ? `<div style="font-size:9px;font-weight:700;color:var(--accent);margin-top:4px;">Card title</div>`
                    : `<button class="fv-col-btn no-print" style="margin-top:4px;width:auto;padding:1px 6px;font-size:9px;" title="Name the card after this step"
                         onclick="event.stopPropagation();OL._fvSetGroupTitle('${m.res.id}','${m.step.id}')">Use as card title</button>`}
                </div>`;
              }).join('')}
            </div>`;
          frag.appendChild(consolEl);

          // Invisible anchor divs so _fvDrawStepConnections can find consolidated member steps.
          // data-consol-card-id lets drawConnections use the real card rect when this is the SOURCE.
          const consolAnchors = [];
          members.forEach(m => {
            const anchor = document.createElement('div');
            anchor.id = `fv-step-${fvDomKey(m.res)}-${m.step.id}`;
            if (m.res._inst) anchor.dataset.inst = m.res._inst;
            anchor.dataset.consolCardId = consolEl.id; anchor._consolEl = consolEl;
            anchor.style.cssText = `position:absolute;left:${Math.round(consolCenterX - 1)}px;top:${cardY}px;width:2px;height:1px;pointer-events:none;opacity:0;`;
            frag.appendChild(anchor);
            consolAnchors.push(anchor);
          });

          members.forEach(m => { m.step.coords = { x: cardX, y: cardY }; });
          const _cx = item.lane ? cardX + cardW / 2 : consolCenterX;
          if (item.lane) consolAnchors.forEach(a => { a.style.left = Math.round(_cx - 1) + 'px'; });
          seqMeta.push({ type: 'consolidated', lane: !!item.lane, laneRes: item.laneRes, el: consolEl, members, cardX, cardW, consolCenterX: _cx, estH: CONSOL_H, anchors: consolAnchors });
          if (!item.lane) estY += CONSOL_H + STEP_GAP;
        }
      });

      const estWfH = WF_PAD + WF_HDR + RES_HDR + estY - colY0 + WF_PAD;
      wfMetaList.push({ wfBgEl, wfLblEl, resMeta, seqMeta, wfContentTop, colY0, wfWidth, wfCont: !!workflow._isCont });
      wfY += estWfH + WF_GAP;
    });

    stageMeta.push({ stageBgEl, stageLblEl, stage, stageTop, wfMetaList });
    currentY = wfY + STAGE_GAP;
  });

  canvas.appendChild(frag);

  // ── Measurement pass ─────────────────────────────────────────────────────────
  requestAnimationFrame(() => {
    // Read every card's height up front. Card heights don't depend on where they're placed, and
    // reading a height right after moving another card forces the browser to re-lay out the whole
    // map; interleaving the two for every card is what made this view take so long to appear.
    const _heights = new Map();
    canvas.querySelectorAll('.fv-step-card').forEach(el => _heights.set(el, el.offsetHeight));
    stageMeta.forEach(({ wfMetaList }) => wfMetaList.forEach(({ seqMeta }) => (seqMeta || []).forEach(item => {
      if (item.type === 'consolidated' && item.el && !_heights.has(item.el)) _heights.set(item.el, item.el.offsetHeight);
      (item.sectionCards || []).forEach(sc => { if (sc.el && !_heights.has(sc.el)) _heights.set(sc.el, sc.el.offsetHeight); });
    })));
    const hOfRaw = (el) => (_heights.has(el) ? _heights.get(el) : el.offsetHeight);
    _heights.forEach((h, el) => _fvStepHeights.set(el, h));   // the line drawer reuses these

    // The ways out of each step are small cards beside it, joined by an arrow from the tag they belong to (the tag whose name is in the
    // jump's text, e.g. "Form completed: <form>"). Worked out here, before the cards are stacked, so a step with several of them
    // gets the room under it for the stack.
    OL._fv._inlineJumps = [];
    const sideInfo = new Map();      // card element -> { res, step, items: [{ c, when, relY, h, anchorY, chip }], extra }
    const sideExtra = new Map();
    const _norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
    stageMeta.forEach(({ wfMetaList }) => wfMetaList.forEach(({ seqMeta }) => (seqMeta || []).forEach((item) => (item.sectionCards || []).forEach((sc) => {
      let cards = typeof OL.fvJumpCardsOf === 'function' ? OL.fvJumpCardsOf(sc.step, sc.res) : [];
      // One workflow open: a process called from here that is drawn in this workflow shows its steps, so no callout; a line goes to it instead
      if (cards.length && (_fWf || cards.some(c => c.stepId))) {
        const drawn = new Set(allActiveResources.filter(r => _fWf || r._hand).map(r => String(r.id)));   // with no workflow open, only a copy drawn for a link counts
        cards = cards.filter(c => { if (!c.missing && String(c.resId) !== String(sc.res.id) && (_fWf || c.stepId) && drawn.has(String(c.resId))) { (OL._fv._inlineJumps = OL._fv._inlineJumps || []).push({ res: sc.res, step: sc.step, c }); return false; } return true; });
      }
      if (!cards.length) return;
      const cardH = hOfRaw(sc.el);
      const cr = sc.el.getBoundingClientRect();
      const kz = sc.el.offsetHeight ? (cr.height / sc.el.offsetHeight) || 1 : 1;
      const chips = Array.from(sc.el.querySelectorAll('.fv-callout-chip[data-co-key]')).map((chip) => {
        const name = _norm(String(chip.getAttribute('title') || '').replace(/^[^:]*:\s*/, ''));
        const r = chip.getBoundingClientRect();
        return { chip, name, midY: ((r.top + r.bottom) / 2 - cr.top) / kz };
      }).filter((c) => c.name);
      const items = []; let nextY = 0;
      cards.forEach((c) => {
        const lbl = _norm(c.label);
        const hit = chips.filter((k) => lbl.includes(k.name)).sort((a, b) => b.name.length - a.name.length)[0] || null;
        let when = c.label;
        if (hit) { const stripped = c.label.replace(new RegExp(hit.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '').replace(/^[\s:\u00b7-]+|[\s:\u00b7-]+$/g, ''); if (stripped) when = stripped; }
        const whenLines = when ? Math.ceil(when.length / 24) : 0;
        const toLines = Math.ceil(((c.label ? '' : 'See ') + c.name).length / 17);
        const h = Math.ceil(3 + 14 + whenLines * 13 + (when ? 2 : 0) + toLines * 15 + 13 + 4);
        const anchorY = hit ? hit.midY : 22;
        const relY = Math.max(nextY, anchorY - h / 2);
        items.push({ c, when, relY, h, anchorY, chip: hit ? hit.chip : null });
        nextY = relY + h + 10;
      });
      const extra = Math.max(0, Math.ceil(nextY - 10 - cardH));
      sideInfo.set(sc.el, { res: sc.res, step: sc.step, items, extra });
      if (extra) sideExtra.set(sc.el, extra);
    }))));
    const hOf = (el) => hOfRaw(el) + (sideExtra.get(el) || 0);

    // Height of the condition tag that sits on a line (the same wrapping the tag drawing uses): on screen a one-line pill, on paper the
    // whole condition wrapped onto as many lines as it needs. Cards are spaced so the tag fits between them.
    const ruleTagH = (rule) => {
      const txt = String(rule || '').trim();
      if (!txt || !(OL._fv && OL._fv._printing)) return 20;
      let lines = 0; let cur = '';
      txt.split(/\s+/).forEach((word) => { if (cur && (cur + ' ' + word).length > 28) { lines++; cur = word; } else cur = cur ? cur + ' ' + word : word; });
      if (cur) lines++;
      return Math.max(20, Math.max(16, lines * 11.5 + 6));
    };
    // extra room (beyond the usual gap) each lane card needs under it for the tag on its line down to the card below in the same column
    const laneExtraOf = (res, cards, lay, gap) => {
      const extra = new Map();
      cards.forEach(({ step, el }) => {
        const from = lay && lay[String(step.id)]; if (!from) return;
        let need = 0;
        _fvGetEffectiveOut(step, res).forEach((l) => {
          if (!l.targetId || l._implicit) return;
          const rule = String(l.rule || '').trim(); if (!rule) return;
          const k = OL._refSplitIdx(l.targetId);
          if (String(l.targetId.substring(0, k)) !== String(res.id)) return;
          const to = lay[l.targetId.substring(k + 1)];
          if (!to || to.colOffset !== from.colOffset) return;
          need = Math.max(need, ruleTagH(rule) + 18 - gap);
        });
        if (need > 0) extra.set(el, Math.ceil(need));
      });
      return extra;
    };

    let curStageY = PAD_Y;

    stageMeta.forEach(({ stageBgEl, stageLblEl, stage, stageTop, wfMetaList }) => {
      if (stageLblEl) stageLblEl.style.top = (curStageY + 10) + 'px';
      if (stageBgEl)  stageBgEl.style.top  = curStageY + 'px';

      let wfY = curStageY + ZONE_PAD + (stage ? ZONE_HDR : 0);
      let stageBottom = wfY;

      wfMetaList.forEach(({ wfBgEl, wfLblEl, resMeta, seqMeta, wfContentTop, colY0, wfWidth, wfCont }) => {
        const layoutOf = new Map((resMeta || []).map(rm => [rm.res, rm.layout]));
        const wfTop     = wfY;
        // Room under the headings = the tallest heading in THIS workflow as drawn (its title lines, notes / collateral chips, "used in" chip)
        // plus a little air, instead of the allowance made for the tallest heading anywhere on the map.
        // With the column names hidden the heading band shrinks to what is really in it (a continued row has no label at all), so the
        // rows are not held apart by room for names that are not shown.
        const _quiet = !OL.fvShowResNames() && !PRINTING;
        const _hdrOwn = (hdrEl) => { let h = 0; Array.from(hdrEl.children).forEach((c) => { if (c.classList.contains('fv-col-ctl') || c.style.display === 'none') return; h += c.offsetHeight; }); return h; };
        const _hdrTall = Math.max(0, ...(resMeta || []).map(({ hdrEl }) => (hdrEl && (_quiet ? _hdrOwn(hdrEl) : hdrEl.offsetHeight)) || 0));
        const wfHdr = _quiet && wfCont ? 0 : WF_HDR;
        const resHdrUsed = _quiet ? (_hdrTall > 0 ? Math.min(RES_HDR, 2 + _hdrTall + 14) : 10) : (_hdrTall > 0 ? Math.min(RES_HDR, 2 + _hdrTall + 14) : RES_HDR);
        const actualColY = wfTop + WF_PAD + wfHdr + resHdrUsed;

        if (wfLblEl) wfLblEl.style.top = (wfTop + 9) + 'px';
        if (wfBgEl)  wfBgEl.style.top  = wfTop + 'px';
        resMeta.forEach(({ hdrEl }) => { hdrEl.style.top = (wfTop + WF_PAD + wfHdr + 2) + 'px'; });

        let y = actualColY;
        let wfBottom = actualColY;

        seqMeta.forEach(item => {
          if (item.type === 'columns') {
            // Group cards by resource
            const byRes = new Map();
            item.sectionCards.forEach(sc => {
              if (!byRes.has(sc.res)) byRes.set(sc.res, []);
              byRes.get(sc.res).push(sc);
            });

            // Build lookup: 'resId-stepId' → card, for steps in this section only
            const cardByKey = new Map();   // 'resId-stepId' -> the cards that show it (a section can be drawn more than once)
            item.sectionCards.forEach(sc => {
              const k = `${sc.res.id}-${sc.step.id}`; if (!cardByKey.has(k)) cardByKey.set(k, []); cardByKey.get(k).push(sc);
            });
            // the copy a link leads to: the one drawn for the resource it leaves from, else another one that is not the source's own
            const cardFor = (link, sc) => {
              const l = cardByKey.get(String(link.targetId)) || []; if (!l.length) return null;
              return l.find(c => c.res._hand && c.res._handFrom === fvDomKey(sc.res)) || l.find(c => c.res !== sc.res && !c.res._hand) || l.find(c => c.res !== sc.res) || null;
            };
            // a step's ways on: its lines, and the "See ..." cards that point at a step or a section
            const linksOf = (sc) => (sc.step.logic?.out || []).concat((typeof OL.fvJumpsOf === 'function' ? OL.fvJumpsOf(sc.step) : []).filter(j => j && j.resId && j.stepId).map(j => ({ targetId: `${j.resId}-${j.stepId}` })));

            // The combined cards of an imported Zap are stacked with that Zap's own steps (they have a cell in its lane grid)
            const laneCons = seqMeta.filter(it => it.type === 'consolidated' && it.lane);
            laneCons.forEach(it => { if (byRes.has(it.laneRes)) byRes.get(it.laneRes).push({ res: it.laneRes, step: it.members[0].step, el: it.el, idx: 0, laneItem: it }); });

            // Pass 1: compute natural (independent) Y for each card via simple stacking
            const naturalTopY = new Map(); // el → top Y from simple stacking
            byRes.forEach((cards, res) => {
              const lay = layoutOf.get(res);
              if (isLaneLayout(lay)) {   // imported Zap: every column (lane) stacks on its own
                const _ex1 = laneExtraOf(res, cards, lay, gapFor(res));
                stackColumns(cards, lay, y, gapFor(res), (el) => hOf(el) + (_ex1.get(el) || 0)).tops.forEach((t, el) => naturalTopY.set(el, t));
                return;
              }
              let ry = y;
              cards.forEach(({ el }) => { naturalTopY.set(el, ry); ry += hOf(el) + STEP_GAP; });
            });

            // Pass 2: for each cross-resource outbound link within this section,
            // record the minimum Y (source bottom) the target card must sit at
            const minY = new Map(); // el → minimum allowed top Y
            item.sectionCards.forEach(sc => {
              linksOf(sc).forEach(link => {
                if (!link.targetId || link._implicit) return;
                const targetCard = cardFor(link, sc);
                if (!targetCard || targetCard.res === sc.res) return; // same resource, skip
                const srcBottom = naturalTopY.get(sc.el) + hOf(sc.el);
                const prev = minY.get(targetCard.el) || 0;
                minY.set(targetCard.el, Math.max(prev, srcBottom));
              });
            });

            // Time rows: steps that start at the same moment sit in the same row across the columns (a Calendly email and the Zap it triggers,
            // or the paths that leave a "parallel paths" step). A card's row is its place in its own process, shifted down until it is
            // below the step that leads to it in another process.
            if (OL._fv.timeRows !== false && !PRINTING) {
              const allC = []; byRes.forEach((cs) => cs.forEach((c) => allC.push(c)));
              const baseOf = new Map(), off = new Map();
              byRes.forEach((cs, res) => {
                const lay = layoutOf.get(res); off.set(res, 0);
                cs.forEach((c, i) => { const lr = isLaneLayout(lay) ? (lay[String(c.step.id)] || {}).row : undefined; baseOf.set(c, Number.isFinite(lr) ? lr : i); });
              });
              const depthOf = (c) => baseOf.get(c) + (off.get(c.res) || 0);
              for (let pass = 0; pass < 12; pass++) {
                let changed = false;
                allC.forEach((sc) => {
                  linksOf(sc).forEach((link) => {
                    if (!link.targetId || link._implicit) return;
                    const tc = cardFor(link, sc);
                    if (!tc || tc.res === sc.res) return;
                    const need = depthOf(sc) + 1 - baseOf.get(tc);
                    if (need > (off.get(tc.res) || 0) && need < 60) { off.set(tc.res, need); changed = true; }
                  });
                });
                if (!changed) break;
              }
              const byDepth = new Map();
              allC.forEach((c) => { const d = depthOf(c); if (!byDepth.has(d)) byDepth.set(d, []); byDepth.get(d).push(c); });
              const ds = [...byDepth.keys()].sort((m, n) => m - n);
              let ty = y; const topOfDepth = new Map(); let prevD = null;
              ds.forEach((d) => {
                if (prevD !== null) { const ph = Math.max(...byDepth.get(prevD).map((c) => hOf(c.el))); ty += ph + 38; }
                topOfDepth.set(d, ty); prevD = d;
              });
              allC.forEach((c) => { const f = topOfDepth.get(depthOf(c)); if (f !== undefined && f > (minY.get(c.el) || 0)) minY.set(c.el, f); });
            }

            // Pass 3: position each column, honouring minY constraints as steps are stacked
            let maxBottom = y;
            const classicRuns = [];
            byRes.forEach((cards, res) => {
                 const lay = layoutOf.get(res);
                 if (isLaneLayout(lay)) {   // imported Zap: paths sit side by side, each lane stacks down from its path step
                     const _ex2 = laneExtraOf(res, cards, lay, gapFor(res));
                     const out = stackColumns(cards, lay, y, gapFor(res), (el) => hOf(el) + (_ex2.get(el) || 0), (el) => minY.get(el));
                     cards.forEach(({ step, el, laneItem }) => {
                         const top = out.tops.get(el);
                          { el.style.top = top + 'px'; step.coords.y = top; }   // pins are ignored here: the layout always decides
                          if (laneItem) { laneItem.anchors.forEach(a => { a.style.top = top + 'px'; }); laneItem.members.forEach(m => { m.step.coords.y = top; }); }
                          const _sec = (lay[String(step.id)] || {}).sectionStart;     // a map section starts here: its title sits above the card
                          if (_sec && el.parentNode) {
                              const t = document.createElement('div'); t.className = 'fv-map-section-title';
                              t.style.cssText = `position:absolute;left:${el.style.left};top:${top - 28}px;width:${CARD_W}px;font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--accent,#3dd9c5);border-bottom:1px solid var(--accent,#3dd9c5);padding-bottom:3px;pointer-events:none;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;`;
                              t.textContent = _sec; el.parentNode.appendChild(t);
                          }
                    });
                maxBottom = Math.max(maxBottom, out.bottom);
                return;
              }
              // A step and the branch steps that hang off it share a layout row (_fvLayoutResource) and sit SIDE BY SIDE,
              // like the flowchart view already does. This used to stack every card one under the other in array order,
              // so branch steps (which are already shifted to the right) stepped down diagonally and the lines crossed cards.
              const rowsMap = new Map();
              cards.forEach((c, i) => {
                const lr = lay && lay[c.step.id] ? lay[c.step.id].row : undefined;
                const key = lr === undefined ? 100000 + i : lr;   // a step with no layout entry keeps its own row
                if (!rowsMap.has(key)) rowsMap.set(key, []);
                rowsMap.get(key).push(c);
              });
              classicRuns.push({ res, lay, rowsMap, keys: [...rowsMap.keys()].sort((x, y2) => x - y2), ry: y });
            });

            // Put one row of cards at its top and work out where the next row of that process starts. Room is left under the row for the
            // lines that run down to the next one: a plain arrow needs a little, a link with logic (the lambda badge) needs more so the
            // badge and arrowhead aren't squeezed between cards.
            const rowFloor = (rowCards, ry) => {
              let rowTop = ry;
              rowCards.forEach(({ el }) => { const constraint = minY.get(el); if (constraint !== undefined && constraint > rowTop) rowTop = constraint; });
              return rowTop;
            };
            const placeRow = (run, key, rowTop) => {
              const rowCards = run.rowsMap.get(key); const { res, lay } = run;
              let rowH = 0;
              rowCards.forEach(({ step, el }) => {
                { el.style.top = rowTop + 'px'; step.coords.y = rowTop; }
                rowH = Math.max(rowH, hOf(el));
              });
              let gapAfter = STEP_GAP;
              rowCards.forEach(({ step }) => {
                _fvGetEffectiveOut(step, res).forEach(l => {
                  if (!l.targetId) return;
                  const k = OL._refSplitIdx(l.targetId);
                  if (String(l.targetId.substring(0, k)) !== String(res.id)) return;
                  const tRow = lay && lay[l.targetId.substring(k + 1)] ? lay[l.targetId.substring(k + 1)].row : undefined;
                  if (tRow === undefined || tRow <= key) return;   // sideways / upward links don't need vertical room
                  const types = l.types || [l.type || 'next'];
                  const hasLogic = types.some(t => ['condition', 'loop', 'delay'].includes(t))
                      || (l.rule || '').toString().trim() || (l.loopLimit || '').toString().trim() || (l.delayValue || '').toString().trim();
                  gapAfter = Math.max(gapAfter, hasLogic ? Math.max(64, ruleTagH(l.rule) + 30) : 40);
                });
              });
              maxBottom = Math.max(maxBottom, rowTop + rowH);
              return rowTop + rowH + gapAfter;
            };
            if (PRINTING && classicRuns.length > 1) {
              // On paper the processes side by side share their rows: the 1st step of each starts at one height, then the 2nd, and so on.
              // Pages are cut along a straight line between rows, and with every column on its own stagger there was no such line,
              // so pages ended early with a blank bottom.
              let shared = y;
              const most = Math.max(...classicRuns.map((r) => r.keys.length));
              for (let i = 0; i < most; i++) {
                const live = classicRuns.filter((r) => r.keys[i] !== undefined);
                const top = Math.max(shared, ...live.map((r) => rowFloor(r.rowsMap.get(r.keys[i]), shared)));
                const nexts = live.map((r) => placeRow(r, r.keys[i], top));
                shared = Math.max(shared, ...nexts);
              }
            } else {
              classicRuns.forEach((run) => {
                let ry = run.ry;
                run.keys.forEach((key) => { const top = rowFloor(run.rowsMap.get(key), ry); ry = placeRow(run, key, top); });
              });
            }

            y = maxBottom + STEP_GAP;
            wfBottom = Math.max(wfBottom, maxBottom);

          } else if (item.type === 'consolidated' && item.lane) {
            // placed with its Zap's lanes (above)
          } else if (item.type === 'consolidated') {
            item.el.style.top = y + 'px';
            // Keep anchor divs aligned to top-center of card for arrow targeting
            item.anchors.forEach(anchor => {
              anchor.style.top  = y + 'px';
              anchor.style.left = Math.round(item.consolCenterX - 1) + 'px';
            });
            item.members.forEach(m => { m.step.coords.y = y; });
            y += hOf(item.el) + STEP_GAP * 2;
            wfBottom = Math.max(wfBottom, y - STEP_GAP);
          }
        });

        if (!PRINTING && OL._fv.timeRows !== false && OL._fv.treeLayout !== false) {
          try {
            const _tb = fvTreeLayoutWf(canvas, (resMeta || []).map((rm) => rm.res), actualColY, PAD_X, CARD_W, SIDE_W, SIDE_GAP, hOf);
            if (_tb !== null && Number.isFinite(_tb)) {
              wfBottom = _tb;
              // The steps are one flow now, not one column per process: each process name sits just above its own first step
              if (OL.fvShowResNames()) (resMeta || []).forEach((rm) => {
                const k = fvDomKey(rm.res);
                const head = canvas.querySelector('#fv-reshead-' + CSS.escape(k)); if (!head) return;
                let first = null;
                canvas.querySelectorAll('[id^="fv-step-' + k + '-"]').forEach((c) => { if (c._consolEl) return; if (!first || parseFloat(c.style.top) < parseFloat(first.style.top)) first = c; });
                if (!first || !Number.isFinite(parseFloat(first.style.top))) return;
                const h = head.offsetHeight || 20;
                head.style.left = first.style.left; head.style.width = CARD_W + 'px';
                head.style.top = (parseFloat(first.style.top) - h - 4) + 'px';
              });
            }
          } catch (e) { console.warn('Tree layout skipped:', e); }
        }
        const actualWfH = wfBottom - wfTop + WF_PAD * 2;
        if (wfBgEl) wfBgEl.style.height = actualWfH + 'px';
        if (false && wfBgEl && wfBgEl.parentNode) {   // the dashed column dividers are gone: steps are one flow, not one column per process
          // (was: column names are hidden: draw a thin divider between neighbouring resources so the columns still read as separate
          const xs = [...new Set((resMeta || []).map(m => m.colX))].sort((a, b) => a - b);
          for (let i = 1; i < xs.length; i++) {
            const dv = document.createElement('div');
            dv.className = 'fv-res-divider';
            dv.style.cssText = `position:absolute;left:${xs[i] - COL_GAP / 2}px;top:${wfTop + WF_PAD + (wfCont ? 0 : WF_HDR)}px;width:0;height:${Math.max(0, wfBottom - (wfTop + WF_PAD + (wfCont ? 0 : WF_HDR)) + WF_PAD)}px;border-left:1px dashed var(--line);opacity:0.7;pointer-events:none;z-index:1;`;
            wfBgEl.parentNode.appendChild(dv);
          }
        }
        stageBottom = Math.max(stageBottom, wfBottom + WF_PAD * 2);
        wfY = wfTop + actualWfH + WF_GAP;
      });

      const actualStageH = stageBottom - curStageY + ZONE_PAD;
      if (stageBgEl) {
        stageBgEl.style.height = actualStageH + 'px';
        // Width: widest workflow
        const maxWfW = Math.max(...wfMetaList.map(w => w.wfWidth), 100);
        stageBgEl.style.width = (maxWfW + 52) + 'px';
      }
      curStageY += actualStageH + STAGE_GAP;
    });

    // place the side cards now that every card has its final position, and remember the arrows to them
    const jumpArrows = []; const jumpReturns = []; const jumpChains = []; const hideLines = new Set();
    const sideFollow = [];   // what was drawn beside each card, so it can follow if a later pass moves the card
    sideInfo.forEach((info, el) => {
      const cl = parseFloat(el.style.left) || 0, ct = parseFloat(el.style.top) || 0;
      const sl = cl + CARD_W + SIDE_GAP;
      let prevCallout = null;
      const mine = { el, cl, ct, cards: [], arrows: [], chains: [], returns: [] }; sideFollow.push(mine);
      info.items.forEach((it) => {
        const top = Math.round(ct + it.relY);
        if (prevCallout) { jumpChains.push({ x: sl + SIDE_W / 2, y1: prevCallout, y2: top }); mine.chains.push(jumpChains[jumpChains.length - 1]); }   // callout to callout, in the order they are listed
        prevCallout = top + it.h;
        canvas.insertAdjacentHTML('beforeend', OL.fvJumpCardHtml(info.step, info.res, it.c, it.when, { left: sl, top, w: SIDE_W, h: it.h }));
        mine.cards.push(canvas.lastElementChild);
        if (it.chip) it.chip.classList.add('fv-co-linked');
        jumpArrows.push({ x1: cl + CARD_W, y1: ct + it.anchorY, x2: sl, y2: top + it.h / 2 });
        mine.arrows.push(jumpArrows[jumpArrows.length - 1]);
        // "Continue original flow": the callout draws the line on to the next step, and the step's own direct line to it is not drawn
        if (it.c.continues && !it.c.missing) {
          const sts = info.res.steps || []; const at = sts.findIndex((x) => String(x.id) === String(info.step.id));
          let nextId = it.c.continueStepId ? String(it.c.continueStepId) : '';
          if (!nextId) {
            const outs = ((info.step.logic && info.step.logic.out) || []).filter((l) => l && l.targetId);
            for (const l of outs) { const k = OL._refSplitIdx(l.targetId); if (k > 0 && String(l.targetId).slice(0, k) === String(info.res.id)) { nextId = String(l.targetId).slice(k + 1); break; } }
            if (!nextId && at >= 0 && sts[at + 1]) nextId = String(sts[at + 1].id);
          }
          const nEl = nextId ? canvas.querySelector(`[id="fv-step-${fvDomKey(info.res)}-${nextId}"]`) : null;
          if (nEl && nEl !== el) { jumpReturns.push({ x1: sl + SIDE_W / 2, y1: top + it.h, nEl }); mine.returns.push(jumpReturns[jumpReturns.length - 1]); hideLines.add(`${info.res.id}|${info.step.id}|${nextId}`); }
        }
      });
    });
    OL._fv._jumpArrows = jumpArrows;
    OL._fv._jumpReturns = jumpReturns; OL._fv._jumpChains = jumpChains; OL._fv._hideLines = hideLines;

    // A Zap started by a hand-off sits beside the one that starts it. The steps down to the hand-off then stand centred over the two, and
    // the rest of the starting Zap stays to the left, so the two flows read as a fork instead of one far off to the side.
    try {
      const _moved = new Set();
      stageMeta.forEach(({ wfMetaList }) => wfMetaList.forEach(({ resMeta, wfBgEl }) => {
        const _wfTop = wfBgEl ? (parseFloat(wfBgEl.style.top) || 0) : 0;
        (resMeta || []).forEach(({ res: T, colX: xT }) => {
          (resMeta || []).forEach(({ res: C }) => {
            if (C === T) return;
            let lowest = null;
            (C.steps || []).forEach((st) => {
              if (!((st.logic && st.logic.out) || []).some((l) => l && l._hookdir && l.targetId && String(l.targetId).startsWith(String(T.id) + '-'))) return;
              let el = canvas.querySelector(`[id="fv-step-${fvDomKey(C)}-${st.id}"]`);
              if (el && el.dataset.consolCardId) el = document.getElementById(el.dataset.consolCardId) || el;
              if (!el) return;
              const top = parseFloat(el.style.top) || 0;
              if (!lowest || top > lowest.top) lowest = { el, top };
            });
            if (!lowest) return;
            const L0 = parseFloat(lowest.el.style.left) || 0;
            if (xT - L0 < CARD_W / 2) return;
            const shift = Math.round(Math.min((xT - L0) / 2, (CARD_W + COL_GAP) / 2));   // never more than half a column, however far off the next flow sits
            canvas.querySelectorAll('.fv-step-card, [id^="fv-consol-"]').forEach((el) => {
              if (_moved.has(el) || Math.abs((parseFloat(el.style.left) || 0) - L0) > 2) return;
              const _t = parseFloat(el.style.top) || 0;
              if (_t > lowest.top + 2 || _t < _wfTop) return;
              el.style.left = ((parseFloat(el.style.left) || 0) + shift) + 'px';
              _moved.add(el);
            });
          });
        });
      }));
      // The same where a step splits into paths that run in columns of their own: the steps down to the split stand centred over the paths,
      // and the lines leave from underneath it.
      stageMeta.forEach(({ wfMetaList }) => wfMetaList.forEach(({ resMeta, wfBgEl }) => {
        const _wfTop = wfBgEl ? (parseFloat(wfBgEl.style.top) || 0) : 0;
        (resMeta || []).forEach(({ res: C }) => {
          const key = fvDomKey(C);
          let best = null;
          (C.steps || []).forEach((st) => {
            const el = canvas.querySelector(`[id="fv-step-${key}-${st.id}"]`); if (!el || el.dataset.consolCardId) return;
            const sl = parseFloat(el.style.left) || 0, stp = parseFloat(el.style.top) || 0;
            let far = 0;
            ((st.logic && st.logic.out) || []).forEach((l) => {
              if (!l || !l.targetId || l._hookdir) return;
              const k = OL._refSplitIdx(String(l.targetId)); if (k === -1 || String(l.targetId).substring(0, k) !== String(C.id)) return;
              const te = canvas.querySelector(`[id="fv-step-${key}-${String(l.targetId).substring(k + 1)}"]`); if (!te) return;
              if ((parseFloat(te.style.top) || 0) > stp && (parseFloat(te.style.left) || 0) - sl > CARD_W / 2) far = Math.max(far, (parseFloat(te.style.left) || 0) - sl);
            });
            if (far && (!best || stp < best.top)) best = { el, top: stp, L0: sl, far };
          });
          if (!best || _moved.has(best.el)) return;
          const shift = Math.round(Math.min(best.far / 2, 200));
          canvas.querySelectorAll('.fv-step-card, [id^="fv-consol-"]').forEach((el) => {
            if (_moved.has(el) || Math.abs((parseFloat(el.style.left) || 0) - best.L0) > 2) return;
            const t = parseFloat(el.style.top) || 0;
            if (t > best.top + 2 || t < _wfTop) return;
            el.style.left = ((parseFloat(el.style.left) || 0) + shift) + 'px'; _moved.add(el);
            if (el === best.el) el.dataset.forked = '1';
          });
        });
      }));
    } catch (e) { console.warn('Fork centring skipped:', e); }


    // Steps are one flow, not one column per process: a stack of cards (a lane) that would sit on another process's cards moves sideways into a
    // column that is free at its height, preferring the column of whatever sits straight above it, then the left-most free column.
    try {
      if (OL._fv.timeRows !== false && !PRINTING) {
        const cs = Array.from(canvas.querySelectorAll('.fv-step-card'));
        const mt = (el) => ({ l: parseFloat(el.style.left) || 0, t: parseFloat(el.style.top) || 0, w: parseFloat(el.style.width) || CARD_W, h: hOf(el) });
        const lanes = new Map();
        cs.forEach((el) => { const m = mt(el); const k = (el.dataset.resId || '') + '|' + (el.dataset.inst || '') + '|' + Math.round(m.l / 2); if (!lanes.has(k)) lanes.set(k, []); lanes.get(k).push(el); });
        const L = Array.from(lanes.values()).map((els) => { const ms = els.map(mt); return { els, l: ms[0].l, w: ms[0].w, top: Math.min(...ms.map(m => m.t)), bot: Math.max(...ms.map(m => m.t + m.h)) }; }).sort((x, y) => x.top - y.top || x.l - y.l);
        const lefts = Array.from(new Set(L.map(x => Math.round(x.l)))).sort((x, y) => x - y);
        const placed = [];
        const free = (l, w, top, bot) => !placed.some((q) => l < q.l + q.w - 2 && q.l < l + w - 2 && top < q.bot + 24 && q.top < bot + 24);
        L.forEach((ln) => {
          if (!free(ln.l, ln.w, ln.top, ln.bot)) {
            const above = placed.filter((q) => q.bot <= ln.top + 1).sort((x, y) => y.bot - x.bot)[0];
            const tries = (above ? [above.l] : []).concat(lefts);
            const to = tries.find((c) => free(c, ln.w, ln.top, ln.bot));
            if (to !== undefined && to !== ln.l) {
              const d = to - ln.l;
              ln.els.forEach((el) => { el.style.left = ((parseFloat(el.style.left) || 0) + d) + 'px'; });
              canvas.querySelectorAll('.fv-map-section-title').forEach((t) => { const tl = parseFloat(t.style.left) || 0, tt = parseFloat(t.style.top) || 0; if (Math.abs(tl - ln.l) < 2 && tt >= ln.top - 40 && tt <= ln.bot) t.style.left = (tl + d) + 'px'; });
              ln.l = to;
            }
          }
          placed.push(ln);
        });
      }
    } catch (e) { console.warn('Column packing skipped:', e); }

    // Cards of different processes that share a column (a hand-off stacked under its caller, paths side by side) must not sit on one another:
    // push the lower one, and the rest of its column, down until it clears.
    try {
      if (OL._fv.timeRows !== false && !PRINTING) {
        const cs = Array.from(canvas.querySelectorAll('.fv-step-card'));
        const mt = (el) => ({ l: parseFloat(el.style.left) || 0, t: parseFloat(el.style.top) || 0, w: parseFloat(el.style.width) || CARD_W, h: hOf(el), k: (el.dataset.resId || '') + '|' + (el.dataset.inst || '') });
        for (let n = 0; n < 120; n++) {
          let hit = null;
          for (let i = 0; i < cs.length && !hit; i++) for (let j = 0; j < cs.length && !hit; j++) {
            if (i === j) continue;
            const A = mt(cs[i]), B = mt(cs[j]);
            if (A.k === B.k || A.t > B.t) continue;
            if (A.l < B.l + B.w - 2 && B.l < A.l + A.w - 2 && B.t < A.t + A.h + 14) hit = { B, el: cs[j], to: A.t + A.h + 38 };
          }
          if (!hit) break;
          const d = hit.to - hit.B.t;
          cs.forEach((c) => { const m = mt(c); if (m.k === hit.B.k && Math.abs(m.l - hit.B.l) < 2 && m.t >= hit.B.t - 0.5) c.style.top = (m.t + d) + 'px'; });
        }
      }
    } catch (e) { console.warn('Overlap clearing skipped:', e); }

    // The passes above move step cards (centring, free columns, overlaps): the small cards beside them, and their lines, move with them
    sideFollow.forEach((m) => {
      const dx = (parseFloat(m.el.style.left) || 0) - m.cl, dy = (parseFloat(m.el.style.top) || 0) - m.ct;
      if (!dx && !dy) return;
      m.cards.forEach((c) => { if (!c) return; c.style.left = ((parseFloat(c.style.left) || 0) + dx) + 'px'; c.style.top = ((parseFloat(c.style.top) || 0) + dy) + 'px'; });
      m.arrows.forEach((a) => { a.x1 += dx; a.x2 += dx; a.y1 += dy; a.y2 += dy; });
      m.chains.forEach((a) => { a.x += dx; a.y1 += dy; a.y2 += dy; });
      m.returns.forEach((a) => { a.x1 += dx; a.y1 += dy; });
    });

    const allCards = Array.from(canvas.querySelectorAll('.fv-step-card, .fv-jump-card'));
    const maxX = allCards.reduce((m, el) => Math.max(m, (parseFloat(el.style.left)||0) + (parseFloat(el.style.width)||CARD_W)), 800);
    const maxY = allCards.reduce((m, el) => Math.max(m, (parseFloat(el.style.top)||0) + (el.classList.contains('fv-jump-card') ? (parseFloat(el.style.height) || 0) : hOf(el)) + 60), 600);
    canvas.style.width  = (maxX + PAD_X) + 'px';
    canvas.style.height = maxY + 'px';
    {   // a narrow map (a single column) sits in the middle of the window instead of hard against the left edge
      const wrapW = (document.getElementById('fv-canvas-wrap') || {}).clientWidth || 0;
      const host = document.getElementById('fv-canvas');
      if (host) host.style.marginLeft = Math.max(0, Math.round((wrapW - (maxX + PAD_X) * (OL._fv.zoom || 1)) / 2)) + 'px';
    }

    // a copy drawn for a pick stands in the same column as the step that leads to it (the centring above may have moved that step)
    {
      const _done = new Set();
      (OL._fv._inlineJumps || []).forEach((ij) => {
        const fEl = canvas.querySelector(`[id="fv-step-${fvDomKey(ij.res)}-${ij.step.id}"]`); if (!fEl) return;
        const _ft = parseFloat(fEl.style.top) || 0;
        const first = [...canvas.querySelectorAll(`[id^="fv-step-${ij.c.resId}~"]`)].filter((e) => e.offsetWidth && (parseFloat(e.style.top) || 0) > _ft).sort((a, b) => (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0))[0];
        if (!first) return;
        const pre = first.id.slice(0, first.id.lastIndexOf('-') + 1); if (_done.has(pre)) return;
        const l0 = parseFloat(first.style.left) || 0, dx = (parseFloat(fEl.style.left) || 0) - l0;
        _done.add(pre); if (!dx) return;
        canvas.querySelectorAll('.fv-step-card').forEach((e) => {
          if (!e.id.startsWith(pre) || Math.abs((parseFloat(e.style.left) || 0) - l0) > 2) return;
          e.style.left = ((parseFloat(e.style.left) || 0) + dx) + 'px';
        });
      });
    }
    OL._fvDrawStepConnections(allActiveResources);
  });
};

export function _fvToggleConsolidated(headerEl) {
  const groupName = headerEl.dataset.group;
  if (!groupName) return;
  if (!OL._fv.expandedGroups) OL._fv.expandedGroups = new Set();
  if (OL._fv.expandedGroups.has(groupName)) {
    OL._fv.expandedGroups.delete(groupName);
  } else {
    OL._fv.expandedGroups.add(groupName);
  }
  // Re-render so the measurement pass uses the correct expanded card height
  // and repositions all cards below it correctly
  OL.renderVisualizer();
};

// Make this step the one that names its group's combined card
export function _fvSetGroupTitle(resId, stepId) {
  const data = OL.getCurrentProjectData();
  const all  = data.localResources || data.resources || [];
  const res  = all.find(r => String(r.id) === String(resId));
  const step = res && (res.steps || []).find(s => String(s.id) === String(stepId));
  if (!step || !step.stepGroup) return;
  all.forEach(r => (r.steps || []).forEach(s => { if (s.stepGroup === step.stepGroup) delete s.groupTitle; }));
  step.groupTitle = true;
  OL.persist();
  OL.renderVisualizer();
};

// Set or clear a step's consolidation group
export function _fvSetStepGroup(resId, stepId, groupName) {
  const data = OL.getCurrentProjectData();
  const res  = (data.localResources || data.resources || []).find(r => String(r.id) === String(resId));
  if (!res) return;
  const step = (res.steps || []).find(s => String(s.id) === String(stepId));
  if (!step) return;
  step.stepGroup = groupName ? groupName.trim() : undefined;
  OL.persist();
  OL.renderVisualizer();
};

// Draw connections between step cards
// A step's links in the order the flow reaches them: when one link's target leads on to another link's target, it comes first (so the tags
// under a card read in the order things happen).
const _fvReachMemo = new Map();
function fvReaches(fromKey, toKey) {
  const ck = `${fromKey}>${toKey}`; if (_fvReachMemo.has(ck)) return _fvReachMemo.get(ck);
  const data = OL.getCurrentProjectData(); const resById = new Map((data.resources || []).map(r => [String(r.id), r]));
  const seen = new Set([fromKey]); const q = [fromKey]; let hit = false;
  while (q.length && !hit && seen.size < 600) {
    const cur = q.shift(); const i = OL._refSplitIdx(cur); if (i < 0) continue;
    const r = resById.get(cur.substring(0, i)); const st = r && (r.steps || []).find(x => String(x.id) === cur.substring(i + 1)); if (!st) continue;
    for (const l of (st.logic && st.logic.out) || []) { if (!l.targetId) continue; const t = String(l.targetId); if (t === toKey) { hit = true; break; } if (!seen.has(t)) { seen.add(t); q.push(t); } }
  }
  _fvReachMemo.set(ck, hit); return hit;
}
function fvUpstreamFirst(outs) {
  _fvReachMemo.clear();
  const list = outs.slice();
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    if (list[i].targetId && list[j].targetId && fvReaches(String(list[j].targetId), String(list[i].targetId)) === false && fvReaches(String(list[i].targetId), String(list[j].targetId))) { /* already in order */ }
    else if (list[i].targetId && list[j].targetId && fvReaches(String(list[j].targetId), String(list[i].targetId)) && !fvReaches(String(list[i].targetId), String(list[j].targetId))) { const t = list[i]; list[i] = list[j]; list[j] = t; }
  }
  return list;
}

export function _fvDrawStepConnections(resources) {
  OL._fv._pairsDrawn = new Set();
  const svg    = document.getElementById('fv-svg-layer');
  const canvas = document.getElementById('fv-content');
  if (!svg || !canvas) return;

  // Card boxes come from the positions/sizes the view itself set, in the same coordinates the SVG
  // uses. (Reading them from the browser forced a full layout of ~24k elements, and at zoom levels
  // other than 100% the scaled numbers didn't match the SVG's coordinates anyway.)
  const cRect = { left: 0, top: 0 };

  svg.innerHTML = `
    <defs>
      <marker id="fv-arr" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
        <path d="M0,0 L8,3 L0,6 Z" fill="#3dd9c5"/>
      </marker>
      <marker id="fv-arr-no" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
        <path d="M0,0 L8,3 L0,6 Z" fill="#d4472a"/>
      </marker>
      <marker id="fv-arr-loop" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
        <path d="M0,0 L8,3 L0,6 Z" fill="#d97706"/>
      </marker>
    </defs>
    <g id="fv-lines"></g>
  `;

  svg.style.width  = canvas.style.width;
  svg.style.height = canvas.style.height;

  // arrows from a step's tag to the small card of each of its jumps (drawn even when the other connections are hidden)
  {
    const g0 = document.getElementById('fv-lines');
    const ns = 'http://www.w3.org/2000/svg';
    (OL._fv._jumpArrows || []).forEach((a) => {
      const mx = Math.round(a.x1 + (a.x2 - a.x1) / 2);
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', Math.abs(a.y2 - a.y1) < 2 ? `M${a.x1} ${a.y1} H${a.x2}` : `M${a.x1} ${a.y1} H${mx} V${a.y2} H${a.x2}`);
      p.setAttribute('fill', 'none'); p.setAttribute('stroke', '#3dd9c5'); p.setAttribute('stroke-width', '1.6'); p.setAttribute('stroke-linejoin', 'round');
      p.setAttribute('marker-end', 'url(#fv-arr)');
      p.style.pointerEvents = 'none';
      g0.appendChild(p);
    });
  }

  // callout to callout (a step with several), and, with one workflow open, a line from the calling step to the process it calls
  {
    const g2 = document.getElementById('fv-lines'); const ns2 = 'http://www.w3.org/2000/svg';
    const add = (d, dashed) => { const p = document.createElementNS(ns2, 'path'); p.setAttribute('d', d); p.setAttribute('fill', 'none'); p.setAttribute('stroke', '#3dd9c5'); p.setAttribute('stroke-width', '1.6'); if (dashed) p.setAttribute('stroke-dasharray', '5 4'); p.setAttribute('stroke-linejoin', 'round'); p.setAttribute('marker-end', 'url(#fv-arr)'); p.style.pointerEvents = 'none'; g2.appendChild(p); };
    (OL._fv._jumpChains || []).forEach((a) => add(`M${a.x} ${a.y1} V${a.y2}`, true));
    (OL._fv._inlineJumps || []).forEach((ij) => {
      const fEl = canvas.querySelector(`[id="fv-step-${fvDomKey(ij.res)}-${ij.step.id}"]`);
      const tRes = (OL.getCurrentProjectData().resources || []).find((r) => String(r.id) === String(ij.c.resId));
      const tStepId = ij.c.stepId || (tRes && (tRes.steps || [])[0] && tRes.steps[0].id);
      let tEl = tStepId ? (canvas.querySelector(`[id="fv-step-${ij.c.resId}-${tStepId}"]`) || canvas.querySelector(`[id^="fv-step-${ij.c.resId}~"][id$="-${tStepId}"]`)) : null;
      if (!fEl) return;
      // the picked step may be hidden on the map (a trigger): the line then goes to the first drawn card of that copy below the source
      if (!tEl) {
        const _ft = parseFloat(fEl.style.top) || 0;
        tEl = [...canvas.querySelectorAll(`[id^="fv-step-${ij.c.resId}~"]`)].filter((e) => e.offsetWidth && (parseFloat(e.style.top) || 0) > _ft).sort((a, b) => (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0))[0] || null;
      }
      if (!tEl) return;
      const fl = parseFloat(fEl.style.left) || 0, ft = parseFloat(fEl.style.top) || 0, fw = fEl.offsetWidth || 180, fh = fEl.offsetHeight || 80;
      const tl = parseFloat(tEl.style.left) || 0, tt = parseFloat(tEl.style.top) || 0, tw = tEl.offsetWidth || 180, th = tEl.offsetHeight || 80;
      if (tl >= fl + fw + 8) { const x1 = fl + fw, y1 = ft + fh / 2, x2 = tl, y2 = tt + th / 2, mx = Math.round(x1 + (x2 - x1) / 2); add(`M${x1} ${y1} H${mx} V${y2} H${x2}`, false); }
      else if (tl + tw <= fl - 8) { const x1 = fl, y1 = ft + fh / 2, x2 = tl + tw, y2 = tt + th / 2, mx = Math.round(x2 + (x1 - x2) / 2); add(`M${x1} ${y1} H${mx} V${y2} H${x2}`, false); }
      else { const x1 = fl + fw / 2, y1 = ft + fh, x2 = tl + tw / 2, y2 = tt; const my = Math.round(y1 + Math.max(10, (y2 - y1) / 2)); add(`M${x1} ${y1} V${my} H${x2} V${y2}`, false); }
    });
  }

  // the "continue here" line from a callout (jump to another process) down to the next step in this flow
  {
    const g1 = document.getElementById('fv-lines');
    const ns1 = 'http://www.w3.org/2000/svg';
    (OL._fv._jumpReturns || []).forEach((a) => {
      const nl = parseFloat(a.nEl.style.left) || 0, nt = parseFloat(a.nEl.style.top) || 0, nh = a.nEl.offsetHeight || 80;
      const x2 = nl + (a.nEl.offsetWidth || 180), y2 = nt + nh / 2;
      const p = document.createElementNS(ns1, 'path');
      p.setAttribute('d', y2 > a.y1 ? `M${a.x1} ${a.y1} V${y2} H${x2}` : `M${a.x1} ${a.y1} V${a.y1 + 14} H${x2 + 14} V${y2} H${x2}`);
      p.setAttribute('fill', 'none'); p.setAttribute('stroke', '#3dd9c5'); p.setAttribute('stroke-width', '1.6'); p.setAttribute('stroke-dasharray', '5 4'); p.setAttribute('stroke-linejoin', 'round');
      p.setAttribute('marker-end', 'url(#fv-arr)');
      p.style.pointerEvents = 'none';
      g1.appendChild(p);
    });
  }

  if (!OL._fv.showConnections) return;

  const group = document.getElementById('fv-lines');

  // Measure each card once and add every line in one batch at the end. Measuring right after adding a
  // line forced the browser to re-lay out the whole map per line; with every step linked, that was one
  // full re-layout per step and the step view froze on larger projects.
  const frag = document.createDocumentFragment();
  const rectCache = new Map();
  const rectOf = (el) => {
    let r = rectCache.get(el);
    if (!r) {
      const left = parseFloat(el.style.left) || 0, top = parseFloat(el.style.top) || 0;
      const width = parseFloat(el.style.width) || (el.classList.contains('fv-step-card') ? 180 : 0);
      let height = _fvStepHeights.get(el);
      if (height === undefined) height = parseFloat(el.style.height) || el.offsetHeight;
      r = { left, top, width, height, right: left + width, bottom: top + height };
      rectCache.set(el, r);
    }
    return r;
  };
  const elById = new Map();
  canvas.querySelectorAll('[id^="fv-step-"], [id^="fv-consol-"]').forEach(el => elById.set(el.id, el));
  // every card's box in line coordinates: the condition / wait / loop labels are placed so they never sit on one
  const cardBoxes = [];
  elById.forEach(el => { const r = rectOf(el); if (r.width > 20 && r.height > 20) cardBoxes.push({ left: r.left - cRect.left, top: r.top - cRect.top, right: r.right - cRect.left, bottom: r.bottom - cRect.top }); });
  const labelBoxes = [];          // pills already placed, so two labels never sit on each other
  const gutterRegs = new Map();   // per process: the side runs already used by lines that go round the cards, so no two share one
  const hitsCard = (x, y, W, H, pad = 4) => cardBoxes.concat(labelBoxes).some(b => x < b.right + pad && x + W > b.left - pad && y < b.bottom + pad && y + H > b.top - pad);

  // A resource placed in several workflows has a copy in each (see fvInstanceOf). A copy draws its own arrows; a link to another
  // resource is drawn from the copy that sits in the same workflow as that resource.
  const _wfs = OL.getWorkflows() || [];
  const copiesOf = new Map();
  resources.forEach(r => { const k = String(r.id); if (!copiesOf.has(k)) copiesOf.set(k, []); copiesOf.get(k).push(r); });
  const wfsHolding = new Map();
  _wfs.forEach(w => (w.resourceIds || []).forEach(id => { const k = String(id); if (!wfsHolding.has(k)) wfsHolding.set(k, new Set()); wfsHolding.get(k).add(String(w.id)); }));
  const copyWf = (r) => (r._inst ? String(r._inst) : fvFirstHome(r, _wfs));

  resources.forEach(sourceRes => {
    const _myKey = fvDomKey(sourceRes);
    const _myCopies = copiesOf.get(String(sourceRes.id)) || [sourceRes];
    (sourceRes.steps || []).forEach((sourceStep, sourceIdx) => {
      // Lines that leave a card for steps below and off to one side run down, across at a height of their own and down again, so
      // the lines of one card never lie on top of each other or on each other's tags. The one that goes furthest runs highest,
      // so none of them has to cross another.
      const _busRank = new Map();
      {
        const fe0 = elById.get(`fv-step-${_myKey}-${sourceStep.id}`);
        const fe = (fe0 && fe0.dataset.consolCardId && elById.get(fe0.dataset.consolCardId)) || fe0;
        if (fe) {
          const fr = rectOf(fe); const fxc = fr.left + fr.width / 2; const list = [];
          OL._fvGetEffectiveOut(sourceStep, sourceRes).forEach((o) => {
            if (!o.targetId || o._implicit) return;
            const k = OL._refSplitIdx(String(o.targetId)); if (k === -1) return;
            if (String(o.targetId.substring(0, k)) !== String(sourceRes.id)) return;
            const tid = o.targetId.substring(k + 1);
            if (String(tid) === String(sourceStep.id)) return;
            const te0 = elById.get(`fv-step-${_myKey}-${tid}`); if (!te0) return;
            const tr = rectOf((te0.dataset.consolCardId && elById.get(te0.dataset.consolCardId)) || te0);
            if (tr.top < fr.bottom - 2) return;
            const dx0 = tr.left + tr.width / 2 - fxc;
            if (Math.abs(dx0) < 40) return;
            list.push({ tid: String(tid), dx: dx0 });
          });
          [1, -1].forEach((sg) => list.filter((x) => Math.sign(x.dx) === sg).sort((a, b) => Math.abs(b.dx) - Math.abs(a.dx)).forEach((x, i) => {
            _busRank.set(x.tid, i);
            // the bar a forked step's lines run along is kept clear of the condition tags, so no tag sits on another path's line
            if (fe0 && fe0.dataset.forked) { const by0 = fr.bottom + 16 + i * 13; labelBoxes.push({ left: Math.min(fxc, fxc + x.dx), right: Math.max(fxc, fxc + x.dx), top: by0 - 3, bottom: by0 + 3 }); }
          }));
        }
      }
      fvUpstreamFirst(OL._fvGetEffectiveOut(sourceStep, sourceRes)).forEach(outRule => {
        if (!outRule.targetId) return;

        // Skip implicit synthetic fallbacks — real links drawn below
        if (outRule._implicit) return;

        const lastH = OL._refSplitIdx(String(outRule.targetId));
        if (lastH === -1) return;
        const tResId  = outRule.targetId.substring(0, lastH);
        const tStepId = outRule.targetId.substring(lastH + 1);
        if (OL._fv._hideLines && OL._fv._hideLines.has(`${sourceRes.id}|${sourceStep.id}|${tStepId}`) && String(tResId) === String(sourceRes.id)) return;   // a callout continues the flow instead

        let _toKey = String(tResId);
        if (String(tResId) === String(sourceRes.id)) _toKey = _myKey;
        else if (_myCopies.length > 1 || (copiesOf.get(String(tResId)) || []).length > 1) {
          const tw = wfsHolding.get(String(tResId)) || new Set();
          if (_myCopies.length > 1 && _myCopies.some(c => tw.has(copyWf(c))) && !tw.has(copyWf(sourceRes))) return;   // another copy of this resource leads there
          const tc2 = (copiesOf.get(String(tResId)) || []).find(c => copyWf(c) === copyWf(sourceRes));
          if (tc2) _toKey = fvDomKey(tc2);
        }
        {   // a launched section drawn in place under this step: the line goes to that copy, the nearest one when several workflows draw it
          const _all = (copiesOf.get(String(tResId)) || []).filter(c => elById.has(`fv-step-${fvDomKey(c)}-${tStepId}`));
          const _hc = _all.some(c => c._hand) ? _all : [];   // only when a launched copy exists: then the nearest copy of any kind (one you placed here counts too)
          const _fe = elById.get(`fv-step-${_myKey}-${sourceStep.id}`);
          if (_hc.length && _fe) {
            const f0 = rectOf(_fe); let best = null, bd = Infinity;
            _hc.forEach(c => { const r0 = rectOf(elById.get(`fv-step-${fvDomKey(c)}-${tStepId}`)); const dd = Math.hypot(r0.left - f0.left, r0.top - f0.top); if (dd < bd) { bd = dd; best = c; } });
            if (best) _toKey = fvDomKey(best);
          }
        }
        if (!elById.has(`fv-step-${_toKey}-${tStepId}`)) {      // the step is in another section of that Zap: find the copy that shows it
          const hit = (copiesOf.get(String(tResId)) || []).find(c => elById.has(`fv-step-${fvDomKey(c)}-${tStepId}`));
          if (hit) _toKey = fvDomKey(hit);
        }
        // All-stages view draws a shared resource once; the chip in each other workflow stands for its lines there.
        if (!(OL._fv && OL._fv.stageFilter) && !(OL._fv && OL._fv._printing) && String(tResId) !== String(sourceRes.id)) {
          const tRes0 = (copiesOf.get(String(tResId)) || [])[0];
          if (tRes0 && (sourceRes.isGlobal || tRes0.isGlobal)) {
            const sw0 = wfsHolding.get(String(sourceRes.id)) || new Set(), tw0 = wfsHolding.get(String(tResId)) || new Set();
            if ((sourceRes.isGlobal && !tw0.has(fvFirstHome(sourceRes, _wfs))) || (tRes0.isGlobal && !sw0.has(fvFirstHome(tRes0, _wfs)))) return;
          }
        }
        const fromElRaw = elById.get(`fv-step-${_myKey}-${sourceStep.id}`);
        // If fromEl is a consolidated anchor (tiny proxy div), use the real card for exit coords
        const fromEl = (fromElRaw?.dataset.consolCardId && elById.get(fromElRaw.dataset.consolCardId)) || fromElRaw;
        const toEl   = elById.get(`fv-step-${_toKey}-${tStepId}`);

        if (!fromEl || !toEl) return;

        // the several versions behind a grouped card (one per advisor) all lead to the same next card: one line, not one per version
        if (String(fromEl.id).startsWith('fv-consol-') || String(toEl.id).startsWith('fv-consol-')) {
          const _pk = fromEl.id + '>' + toEl.id;
          if (!OL._fv._pairsDrawn) OL._fv._pairsDrawn = new Set();
          if (OL._fv._pairsDrawn.has(_pk)) return;
          OL._fv._pairsDrawn.add(_pk);
        }

        // a path that goes to another section of the same Zap: a short stub and a "continues in" tag instead of a line across the map
        const _viaHand = !!(copiesOf.get(String(tResId)) || []).find(c => fvDomKey(c) === _toKey && c._hand);   // the copy was drawn for this very link: a real line, not a tag
        if (!_viaHand && ((String(tResId) === String(sourceRes.id) && _toKey !== _myKey) || (String(tResId) !== String(sourceRes.id) && (rectOf(toEl).top - rectOf(fromEl).bottom > 450 || rectOf(fromEl).top - rectOf(toEl).bottom > 200)))) {
          const fr = rectOf(fromEl), tr = rectOf(toEl);   // (a hand-off to another Zap far below is a tag too: a line down the whole map crosses everything between)
          if (String(tResId) !== String(sourceRes.id) || Math.hypot(tr.left - fr.left, tr.top - fr.top) > 520 || ((OL._fv._nonTree || new Set()).has(fromEl.id + '>' + toEl.id) && Math.hypot(tr.left - fr.left, tr.top - fr.top) > 300)) {
            const tCopy = (copiesOf.get(String(tResId)) || []).find(c => fvDomKey(c) === _toKey);
            const _tRes0 = (copiesOf.get(String(tResId)) || [])[0];
            const _secPart = _tRes0 && _tRes0.type === 'Zap' ? mapSectionParts(_tRes0.steps ? _tRes0 : sourceRes).find(pt => pt.ids.has(String(tStepId))) : null;
            let label = (String(tResId) === String(sourceRes.id) ? 'part of ' : 'launches ') + String((tCopy && tCopy.name) || 'another section').replace(/\s*\(from .*\)$/, '');
            if (_secPart && _secPart.marked && !label.includes(_secPart.name)) label += ` \u2014 ${_secPart.name}`;   // says which section, so tags to different sections of one Zap are not identical
            label = label.slice(0, 80);
            fromEl._stubLabels = fromEl._stubLabels || new Set();
            if (fromEl._stubLabels.has(label)) return;   // the same hand-off is drawn once
            fromEl._stubLabels.add(label);
            const g3 = document.getElementById('fv-lines'), ns3 = 'http://www.w3.org/2000/svg';
            const x = fr.left - cRect.left + fr.width / 2 + ((_busRank.get(tStepId) || 0) * 14), y0 = fr.bottom - cRect.top;
            const _off = fromEl._stubY || 0;   // a second tag under the same card goes below the first, not on top of it
            const pth = document.createElementNS(ns3, 'path');
            pth.setAttribute('d', `M${x} ${y0 + _off} V${y0 + _off + 22}`); pth.setAttribute('fill', 'none'); pth.setAttribute('stroke', '#3dd9c5');
            pth.setAttribute('stroke-width', '1.6'); pth.setAttribute('stroke-dasharray', '4 3'); pth.style.pointerEvents = 'none'; g3.appendChild(pth);
            // the tag wraps to the width of its card (so neighbours do not run into each other) and jumps to the section when clicked
            const tx3 = document.createElementNS(ns3, 'text');
            tx3.setAttribute('x', x + 5); tx3.setAttribute('y', y0 + _off + 18); tx3.setAttribute('font-size', '10'); tx3.setAttribute('fill', '#0f9d8c');
            const _words = label.split(' '); const _lines = []; let _cur = '';
            _words.forEach(w => { if ((_cur + ' ' + w).trim().length > 28 && _cur) { _lines.push(_cur); _cur = w; } else { _cur = (_cur + ' ' + w).trim(); } });
            if (_cur) _lines.push(_cur);
            fromEl._stubY = _off + Math.min(_lines.length, 3) * 12 + 16;
            _lines.slice(0, 3).forEach((ln, li) => { const ts = document.createElementNS(ns3, 'tspan'); ts.setAttribute('x', x + 5); ts.setAttribute('dy', li ? '12' : '0'); ts.textContent = ln; tx3.appendChild(ts); });
            tx3.style.pointerEvents = 'all'; tx3.style.cursor = 'pointer'; tx3.setAttribute('text-decoration', 'underline');
            tx3.addEventListener('click', (ev) => {
              ev.stopPropagation();
              toEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
              const _o = toEl.style.outline, _t = toEl.style.transition; toEl.style.transition = 'outline-color .3s'; toEl.style.outline = '3px solid #3dd9c5';
              setTimeout(() => { toEl.style.outline = _o; toEl.style.transition = _t; }, 1800);
            });
            g3.appendChild(tx3);
            return;
          }
        }

        const fRect = rectOf(fromEl);
        // a step that is part of a combined card is reached at the real card (its stand-in is a dot at the card's top centre, which
        // made a line from the side end at the top)
        const tRect = rectOf((toEl.dataset.consolCardId && elById.get(toEl.dataset.consolCardId)) || toEl);

        // Determine best anchor based on relative positions
        const fx_center = fRect.left - cRect.left + fRect.width / 2;
        const fy_center = fRect.top  - cRect.top  + fRect.height / 2;
        const tx_center = tRect.left - cRect.left  + tRect.width / 2;
        const ty_center = tRect.top  - cRect.top   + tRect.height / 2;

        const dx = tx_center - fx_center;
        const dy = ty_center - fy_center;
        const isCrossResource = String(tResId) !== String(sourceRes.id);
        const isSelfLink = !isCrossResource && String(tStepId) === String(sourceStep.id);

        let fx, fy, tx, ty, isVert;
        if (isCrossResource) {
          // Cross-resource: a target below leaves the bottom and enters the top; only a target level with the card or above it is reached from the side
          if (dx > 0 && tRect.top < fRect.bottom - 2) {
            // Target is to the right — exit right, enter left
            fx = fRect.right - cRect.left; fy = fy_center;
            tx = tRect.left  - cRect.left; ty = ty_center;
            isVert = false;
          } else {
            // Target is below (or same column) — exit bottom, enter top
            fx = fx_center; fy = fRect.bottom - cRect.top;
            tx = tx_center; ty = tRect.top    - cRect.top;
            isVert = true;
          }
        } else if (isSelfLink) {
          // A step that loops back to itself ("restart this step"): a small bracket on the card's right edge, instead of a
          // line from its top to its bottom that ran through the card and sat on top of the line to the next step.
          fx = fRect.right - cRect.left; fy = fRect.top - cRect.top + fRect.height * 0.35;
          tx = fx;                       ty = fRect.top - cRect.top + fRect.height * 0.65;
          isVert = false;
        } else if (Math.abs(dy) >= Math.abs(dx) || tRect.top >= fRect.bottom - 2) {
          // Same resource, primarily vertical, or a target that starts below this card: the line leaves the card's bottom and
          // arrives at the target's top, however far across it is. Only a target beside the card (level with it, or above it
          // and further across than up) is reached from the side.
          if (dy > 0) {
            fx = fx_center; fy = fRect.bottom - cRect.top;
            tx = tx_center; ty = tRect.top    - cRect.top;
          } else {
            fx = fx_center; fy = fRect.top    - cRect.top;
            tx = tx_center; ty = tRect.bottom - cRect.top;
          }
          isVert = true;
        } else {
          // Same resource, primarily horizontal
          if (dx > 0) {
            fx = fRect.right - cRect.left; fy = fy_center;
            tx = tRect.left  - cRect.left; ty = ty_center;
          } else {
            fx = fRect.left  - cRect.left; fy = fy_center;
            tx = tRect.right - cRect.left; ty = ty_center;
          }
          // two cards side by side on one row: one level straight line at a height both of them cover, not a wiggle between their centres
          if (Math.abs(fRect.top - tRect.top) < 24) { const sy = fRect.top - cRect.top + Math.min(fRect.height, tRect.height) / 2; fy = sy; ty = sy; }
          isVert = false;
        }

        // two cards nearly one above the other: a straight line down, not an S-curve between slightly different centres
        if (isVert && !isSelfLink && Math.abs(tx - fx) < 60 && dy > 0) tx = fx;
        const tension = Math.max(50, Math.abs(isVert ? dy : dx) * 0.4);
        const cp1x = isSelfLink ? fx + 56 : isVert ? fx : fx + (dx > 0 ?  tension : -tension);
        const cp1y = isVert && !isSelfLink ? fy + (dy > 0 ?  tension : -tension) : fy;
        const cp2x = isSelfLink ? tx + 56 : isVert ? tx : tx + (dx > 0 ? -tension :  tension);
        const cp2y = isVert && !isSelfLink ? ty + (dy > 0 ?  -tension :  tension) : ty;

        let d = `M ${fx} ${fy} C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${tx} ${ty}`;

        // Processes made in Frame-out: lines run in straight pieces through the gaps between cards, so they never cross one
        let draftRoute = null;
        if (!isCrossResource && sourceRes.isDraft && sourceRes.source === 'frameout') try {
          const others = (sourceRes.steps || []).filter((x) => x.id !== sourceStep.id && String(x.id) !== String(tStepId))
            .map((x) => elById.get(`fv-step-${_myKey}-${x.id}`)).filter(Boolean).map((el) => { const r = rectOf(el); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
          draftRoute = routeDraftLink(
            { left: fRect.left, top: fRect.top, right: fRect.right, bottom: fRect.bottom },
            { left: tRect.left, top: tRect.top, right: tRect.right, bottom: tRect.bottom }, 28, others,
            /^(yes|no)$/i.test((outRule.rule || '').trim()),
            (gutterRegs.get(String(sourceRes.id)) || (gutterRegs.set(String(sourceRes.id), []), gutterRegs.get(String(sourceRes.id)))));
          if (draftRoute) {
            const R = 22, pts = draftRoute.points;
            d = `M ${pts[0][0]} ${pts[0][1]}`;
            for (let i = 1; i < pts.length; i++) {
              const [px, py] = pts[i - 1], [cx, cy] = pts[i];
              if (i < pts.length - 1) {                       // round the corner at pts[i]
                const [nx, ny] = pts[i + 1];
                const r = Math.min(R, Math.hypot(cx - px, cy - py) / 2, Math.hypot(nx - cx, ny - cy) / 2);
                const ux = Math.sign(cx - px), uy = Math.sign(cy - py), vx = Math.sign(nx - cx), vy = Math.sign(ny - cy);
                d += ` L ${cx - ux * r} ${cy - uy * r} Q ${cx} ${cy} ${cx + vx * r} ${cy + vy * r}`;
              } else d += ` L ${cx} ${cy}`;
            }
          }
        } catch (err) { draftRoute = null; console.warn('Draft line routing skipped:', err); }

        // A step that fans out to several paths (Parallel Paths, a decision): out of its bottom, one shared run across just above the row of
        // targets, and down into each one. Side routes from its edges crossed the neighbouring paths and tangled the map.
        const _fan = !isCrossResource && !isSelfLink && ((typeof _fvGetEffectiveOut === 'function' ? _fvGetEffectiveOut(sourceStep, sourceRes) : []) || []).filter((l) => l && l.targetId).length > 1;
        if (!draftRoute && _fan && isVert && dy > 0 && !(sourceRes.isDraft && sourceRes.source === 'frameout')) {
          const sy = fRect.bottom - cRect.top, ey = tRect.top - cRect.top;
          const my = Math.max(sy + 14, ey - 40);
          if (Math.abs(tx - fx) < 24) { /* straight down */ }
          else if (ey - sy > 30) {
            const hit = (x1, y1, x2, y2) => hitsCard(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1) || 2, Math.abs(y2 - y1) || 2, 2);
            if (!hit(fx, sy + 2, fx, my) && !hit(fx, my, tx, my) && !hit(tx, my, tx, ey - 4)) {
              const pts = [[fx, sy], [fx, my], [tx, my], [tx, ey]];
              const R = 18; let dd = `M ${pts[0][0]} ${pts[0][1]}`;
              for (let i = 1; i < pts.length; i++) {
                const [px, py] = pts[i - 1], [cx, cy] = pts[i];
                if (i < pts.length - 1) {
                  const [nx, ny] = pts[i + 1];
                  const r = Math.min(R, Math.hypot(cx - px, cy - py) / 2, Math.hypot(nx - cx, ny - cy) / 2);
                  const ux = Math.sign(cx - px), uy = Math.sign(cy - py), vx = Math.sign(nx - cx), vy = Math.sign(ny - cy);
                  dd += ` L ${cx - ux * r} ${cy - uy * r} Q ${cx} ${cy} ${cx + vx * r} ${cy + vy * r}`;
                } else dd += ` L ${cx} ${cy}`;
              }
              d = dd; draftRoute = { points: pts, kind: 'bus' };
            }
          }
        }

        // A step beside-and-below (the next path across): out of the card's right edge, down the gap beside the target, and into the
        // target's left side, when nothing is in the way. Otherwise the run-across line below.
        if (false && !draftRoute && !_fan && !isCrossResource && !isSelfLink && isVert && dy > 0 && !(sourceRes.isDraft && sourceRes.source === 'frameout') && !(fromEl && fromEl.dataset.forked)) {
          const sx = fRect.right - cRect.left, ex = tRect.left - cRect.left;
          if (ex - sx >= 60) {
            const fmid = fRect.top - cRect.top + fRect.height / 2, tmid = tRect.top - cRect.top + tRect.height / 2;
            const gx = ex - 28;
            const hit = (x1, y1, x2, y2) => hitsCard(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1) || 2, Math.abs(y2 - y1) || 2, 2);
            if (tmid - fmid > 24 && !hit(sx + 4, fmid, gx, fmid) && !hit(gx, fmid, gx, tmid) && !hit(gx, tmid, ex - 4, tmid)) {
              const pts = [[sx, fmid], [gx, fmid], [gx, tmid], [ex, tmid]];
              const sc = fvSCurve(sx, fmid, ex, tmid, 'h'); d = sc.d;
              draftRoute = { points: sc.pts, kind: 'side' };
            }
          }
        }

        // The same for a step beside-and-below on the left: out of the card's left edge, down the gap beside the target, into the
        // target's right side. (Two paths that join the same steps then each arrive at a side of their own, not on one line.)
        if (false && !draftRoute && !_fan && !isCrossResource && !isSelfLink && isVert && dy > 0 && !(sourceRes.isDraft && sourceRes.source === 'frameout') && !(fromEl && fromEl.dataset.forked)) {
          const sx = fRect.left - cRect.left, ex = tRect.right - cRect.left;
          if (sx - ex >= 60) {
            const fmid = fRect.top - cRect.top + fRect.height / 2, tmid = tRect.top - cRect.top + tRect.height / 2;
            const gx = ex + 28;
            const hit = (x1, y1, x2, y2) => hitsCard(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1) || 2, Math.abs(y2 - y1) || 2, 2);
            if (tmid - fmid > 24 && !hit(gx, fmid, sx - 4, fmid) && !hit(gx, fmid, gx, tmid) && !hit(ex + 4, tmid, gx, tmid)) {
              const pts = [[sx, fmid], [gx, fmid], [gx, tmid], [ex, tmid]];
              const sc = fvSCurve(sx, fmid, ex, tmid, 'h'); d = sc.d;
              draftRoute = { points: sc.pts, kind: 'side' };
            }
          }
        }

        // the run-across line (see _busRank above)
        if (!draftRoute && !isCrossResource && !isSelfLink && isVert && dy > 0 && _busRank.has(String(tStepId)) && !(sourceRes.isDraft && sourceRes.source === 'frameout')) {
          const sy = fRect.bottom - cRect.top, ey = tRect.top - cRect.top;
          const by = Math.min(sy + 16 + _busRank.get(String(tStepId)) * 13, ey - 14);
          if (by > sy + 6 && Math.abs(tx - fx) >= 24) {
            const sc = fvSCurve(fx, sy, tx, ey, 'v'); d = sc.d;
            draftRoute = { points: sc.pts, kind: 'bus' };
          }
        }

        // Any link that goes back UP the map (the target is above the step): out of the side of the step, up a lane beside the cards, and into the
        // side of the target. A line from the bottom up through the cards between read as pointing the wrong way.
        if (!draftRoute && !isSelfLink && tRect.top < fRect.top - 10 && ty_center < fy_center - 30 && !(sourceRes.isDraft && sourceRes.source === 'frameout') && !(isCrossResource && /^Then posts to/i.test(outRule.rule || ''))) {
          const sy = fRect.top - cRect.top + Math.min(fRect.height / 2, 40), ey = tRect.top - cRect.top + Math.min(tRect.height / 2, 40);
          const tryLane = (side) => {
            const sx = (side < 0 ? fRect.left : fRect.right) - cRect.left, ex = (side < 0 ? tRect.left : tRect.right) - cRect.left;
            const gx = side < 0 ? Math.min(sx, ex) - 26 : Math.max(sx, ex) + 26;
            if (gx < 14) return null;
            const R = Math.min(18, Math.abs(gx - sx) / 2, Math.abs(gx - ex) / 2, (sy - ey) / 2);
            const hit = (x1, y1, x2, y2) => hitsCard(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1) || 2, Math.abs(y2 - y1) || 2, 0);
            if (hit(sx + side * 3, sy, gx, sy) || hit(gx, ey, gx, sy) || hit(gx, ey, ex + side * 3, ey)) return null;
            return { pts: [[sx, sy], [gx, sy], [gx, ey], [ex, ey]],
              d: `M ${sx} ${sy} L ${gx - side * R} ${sy} Q ${gx} ${sy} ${gx} ${sy - R} L ${gx} ${ey + R} Q ${gx} ${ey} ${gx - side * R} ${ey} L ${ex} ${ey}` };
          };
          const first = dx < 0 ? -1 : 1;
          const lane = tryLane(first) || tryLane(-first);
          if (lane) { d = lane.d; draftRoute = { kind: 'loop-back', points: lane.pts }; }
        }

        // A line back UP to another flow (a "then posts to" callback): out of the card's right side, up the right-hand margin past every card,
        // and into the target's right side, rather than a straight diagonal across the map.
        if (!draftRoute && isCrossResource && !isSelfLink && dy < -60 && /^Then posts to/i.test(outRule.rule || '')) {
          let maxR = 0; elById.forEach((el) => { const r = rectOf(el); if (r.right > maxR) maxR = r.right; });
          const sx = fRect.right - cRect.left, sy = fRect.top - cRect.top + fRect.height / 2;
          const ex = tRect.right - cRect.left, ey = tRect.top - cRect.top + Math.min(tRect.height / 2, 40);
          const gx = Math.max(maxR - cRect.left, sx, ex) + 36 + (_busRank.size ? 0 : 0);
          const pts = [[sx, sy], [gx, sy], [gx, ey], [ex, ey]];
          const R = Math.min(22, (gx - sx) / 2, (sy - ey) / 2, (gx - ex) / 2);
          d = `M ${sx} ${sy} L ${gx - R} ${sy} Q ${gx} ${sy} ${gx} ${sy - R} L ${gx} ${ey + R} Q ${gx} ${ey} ${gx - R} ${ey} L ${ex} ${ey}`;
          draftRoute = { kind: 'margin', points: pts };
        }

        // A line to a process that starts lower down and to the right (a hand-off to the next flow): out of the bottom of the card, down,
        // and across into the side of the target, so it starts underneath instead of cutting out through the side.
        if (!draftRoute && isCrossResource && dx > 0 && !isSelfLink) {
          const sy = fRect.bottom - cRect.top, tl = tRect.left - cRect.left, tmid = tRect.top - cRect.top + Math.min(tRect.height / 2, 40);
          const bx = fRect.left - cRect.left + fRect.width / 2;
          if (tmid - sy > 40 && tl - bx > 30 && !hitsCard(bx - 1, sy + 3, 2, tmid - sy - 3, 0) && !hitsCard(bx, tmid - 1, tl - bx - 4, 2, 0)) {
            const R = 22;
            const sc = { d: `M ${bx} ${sy} C ${bx} ${tmid}, ${bx} ${tmid}, ${tl - 18} ${tmid} L ${tl} ${tmid}`, pts: [] };
            for (let q = 0; q <= 16; q++) { const t = q / 16, u = 1 - t; sc.pts.push([u*u*u*bx + 3*u*u*t*bx + 3*u*t*t*bx + t*t*t*tl, u*u*u*sy + 3*u*u*t*tmid + 3*u*t*t*tmid + t*t*t*tmid]); }
            d = sc.d; draftRoute = { kind: 'under', points: sc.pts };
          }
        }

        // A line to another process that lies straight below (the cards of this column in between): out of the bottom, down the gutter
        // beside the column and into the top of the target, instead of straight through the cards in between.
        if (!draftRoute && isCrossResource && isVert && dy > 0) {
          const sy = fRect.bottom - cRect.top, ey = tRect.top - cRect.top;
          if (ey - sy > 40 && hitsCard(Math.min(fx, tx) - 1, sy + 3, Math.abs(tx - fx) + 2, ey - sy - 6, 0)) {
            const R = 22;
            const tryGutter = (gx) => {
              const sg = Math.sign(gx - fx) || 1, sg2 = Math.sign(tx - gx) || 1;
              const a = sy + 14, b = ey - 14;
              if (b <= a + 2) return null;
              if (hitsCard(Math.min(fx, gx), a - 1, Math.abs(gx - fx), 2, 0) || hitsCard(gx - 1, a, 2, b - a, 0) || hitsCard(Math.min(gx, tx), b - 1, Math.abs(tx - gx), 2, 0)) return null;
              return { pts: [[fx, sy], [fx, a], [gx, a], [gx, b], [tx, b], [tx, ey]], d: `M ${fx} ${sy} L ${fx} ${a - R} Q ${fx} ${a} ${fx + sg * R} ${a} L ${gx - sg * R} ${a} Q ${gx} ${a} ${gx} ${a + R} L ${gx} ${b - R} Q ${gx} ${b} ${gx + sg2 * R} ${b} L ${tx - sg2 * R} ${b} Q ${tx} ${b} ${tx} ${b + R} L ${tx} ${ey}` };
            };
            const leftX = Math.min(fRect.left, tRect.left) - cRect.left - 16, rightX = Math.max(fRect.right, tRect.right) - cRect.left + 16;
            // the right side first: a tag sits across its line, and on the left it ran off the edge of the map
            const dd = tryGutter(rightX) || (leftX > 170 ? tryGutter(leftX) : null);
            if (dd) { d = dd.d; draftRoute = { kind: 'gutter', points: dd.pts }; }
          }
        }

        const isNo   = outRule.type === 'no' || outRule.rule?.toLowerCase().includes('no');
        const isBackLoop = !!(draftRoute && draftRoute.kind === 'loop-back');   // a link back up to an earlier step: amber and dashed
        const isLoop     = outRule.type === 'loop' || isBackLoop;
        const isImplicit = !!outRule._implicit;
        const color      = isImplicit ? '#3dd9c5' : isBackLoop ? '#d97706' : isLoop ? '#f5b800' : isNo ? '#d4472a' : '#3dd9c5';

        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', color);
        path.setAttribute('stroke-width', isImplicit ? '1' : '1.5');
        path.setAttribute('stroke-opacity', isImplicit ? '0.3' : isBackLoop ? '0.9' : '0.7');
        path.setAttribute('marker-end', isBackLoop ? 'url(#fv-arr-loop)' : isNo ? 'url(#fv-arr-no)' : 'url(#fv-arr)');
        if (isImplicit) path.setAttribute('stroke-dasharray', '4,4');
        else if (isNo || isLoop) path.setAttribute('stroke-dasharray', '5,3');
        frag.appendChild(path);

        // A draft process's decision lines say Yes or No in words, beside the decision, instead of the logic icon
        if (draftRoute && draftRoute.label && /^(yes|no)$/i.test((outRule.rule || '').trim())) {
          const word = (outRule.rule || '').trim().replace(/^./, (c) => c.toUpperCase());
          const lw = word.length * 6.4 + 12;
          labelBoxes.push({ left: draftRoute.label[0] - lw / 2, top: draftRoute.label[1] - 8, right: draftRoute.label[0] + lw / 2, bottom: draftRoute.label[1] + 8 });
          const pill = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          pill.setAttribute('x', draftRoute.label[0] - lw / 2); pill.setAttribute('y', draftRoute.label[1] - 8);
          pill.setAttribute('width', lw); pill.setAttribute('height', 16); pill.setAttribute('rx', 8);
          pill.style.fill = 'var(--panel)'; pill.setAttribute('stroke', color); pill.setAttribute('stroke-width', '1');
          frag.appendChild(pill);
          const lt = document.createElementNS('http://www.w3.org/2000/svg', 'text');
          lt.setAttribute('x', draftRoute.label[0]); lt.setAttribute('y', draftRoute.label[1] + 3.5);
          lt.setAttribute('text-anchor', 'middle'); lt.setAttribute('font-size', '9.5'); lt.setAttribute('font-weight', '700');
          lt.setAttribute('fill', color); lt.setAttribute('font-family', 'DM Sans, sans-serif'); lt.setAttribute('pointer-events', 'none');
          lt.textContent = word;
          frag.appendChild(lt);
          return;
        }

        // Logic icon on line midpoint (implicit links get no icon)
        const types    = outRule.types || [outRule.type || 'next'];
        const hasRule  = !isImplicit && !!(outRule.rule && outRule.rule.trim());
        const hasDelay = !isImplicit && (types.includes('delay') || outRule.type === 'delay' || parseInt(outRule.delayValue) > 0 || !!outRule.delayAnchor);
        const hasLoop  = !isImplicit && (isLoop || types.includes('loop'));
        // lucide icons (24x24 drawing, scaled down) in a small pill at the middle of the line: loop, wait, condition
        const LUCIDE = {
          repeat:   ['<path d="m17 2 4 4-4 4"/>', '<path d="M3 11v-1a4 4 0 0 1 4-4h14"/>', '<path d="m7 22-4-4 4-4"/>', '<path d="M21 13v1a4 4 0 0 1-4 4H3"/>'],
          clock:    ['<circle cx="12" cy="12" r="10"/>', '<polyline points="12 6 12 12 16 14"/>'],
          branch:   ['<line x1="6" x2="6" y1="3" y2="15"/>', '<circle cx="18" cy="6" r="3"/>', '<circle cx="6" cy="18" r="3"/>', '<path d="M18 9a9 9 0 0 1-9 9"/>'],
        };
        const marks = [];
        if (hasLoop) marks.push('repeat');
        if (hasDelay) marks.push('clock');
        if (hasRule) marks.push('branch');

        if (marks.length) {
          const size = 14, gap = 3, w = marks.length * size + (marks.length - 1) * gap + 10;
          const ruleOrig = hasRule ? String(outRule.rule).trim() : '';
          const ruleFull = fvShortRule(ruleOrig);
          // A loop that goes up the left margin has no room beside it for a label, so its label stands up along the line,
          // reading from the bottom to the top; the words are cut to the length of that run (hover for all of them)
          const rp = draftRoute && draftRoute.kind === 'loop-back' ? draftRoute.points : null;
          const vertLeft = !!(rp && rp.length === 4 && rp[1][0] < rp[0][0]);
          const runLen = vertLeft ? Math.abs(rp[2][1] - rp[1][1]) : 0;
          const maxText = vertLeft ? Math.min(34, Math.floor((runLen - 30 - w - 4 - 14) / 5.8)) : 34;
          // On paper there is no hover, so the whole condition is printed, wrapped onto as many lines as it needs. On screen it is
          // cut short and the pill's tooltip has the rest. (A label standing along a loop up the margin stays cut short.)
          const wrapForPrint = !!(OL._fv && OL._fv._printing) && !vertLeft && hasRule;
          let ruleLines = null;
          if (wrapForPrint) {
            ruleLines = []; let cur = '';
            ruleFull.split(/\s+/).forEach((word) => {
              if (cur && (cur + ' ' + word).length > 28) { ruleLines.push(cur); cur = word; } else cur = cur ? cur + ' ' + word : word;
            });
            if (cur) ruleLines.push(cur);
          }
          const ruleShown = wrapForPrint ? ruleFull : (!hasRule || maxText < 5 ? '' : (ruleFull.length > maxText ? ruleFull.slice(0, maxText - 1) + '\u2026' : ruleFull));
          const ruleW = ruleShown ? (ruleLines ? Math.max(...ruleLines.map(l => l.length)) : ruleShown.length) * 5.8 + 14 : 0;
          const ruleH = ruleLines ? Math.max(16, ruleLines.length * 11.5 + 6) : 16;
          const labelW = w + (ruleShown ? 4 + ruleW : 0), labelH = Math.max(20, ruleH);

          // Where to put it: a point on the line (the middle first, then further along either way), centred on the line,
          // else beside it on the right or the left, taking the first spot that touches no card.
          const pointAt = (t) => {
            if (draftRoute && draftRoute.points.length > 1) {
              const P = draftRoute.points; const segs = []; let tot = 0;
              for (let i = 1; i < P.length; i++) { const l = Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); segs.push(l); tot += l; }
              let d0 = t * tot;
              for (let i = 0; i < segs.length; i++) { if (d0 <= segs[i] || i === segs.length - 1) { const k = segs[i] ? Math.min(1, d0 / segs[i]) : 0; return [P[i][0] + (P[i + 1][0] - P[i][0]) * k, P[i][1] + (P[i + 1][1] - P[i][1]) * k]; } d0 -= segs[i]; }
            }
            const u = 1 - t;
            return [u * u * u * fx + 3 * u * u * t * cp1x + 3 * u * t * t * cp2x + t * t * t * tx,
                    u * u * u * fy + 3 * u * u * t * cp1y + 3 * u * t * t * cp2y + t * t * t * ty];
          };
          let bx = null, by = null;
          // A long line across to a step far off carries its label near the step it reaches, not in the middle of the stretch.
          const nearEnd = [];
          if (!vertLeft && draftRoute && draftRoute.kind === 'bus' && draftRoute.points.length > 3) {
            const P = draftRoute.points; let tot = 0; P.forEach((q, i) => { if (i) tot += Math.hypot(q[0] - P[i - 1][0], q[1] - P[i - 1][1]); });
            const last = Math.hypot(P[P.length - 1][0] - P[P.length - 2][0], P[P.length - 1][1] - P[P.length - 2][1]);
            const run = Math.hypot(P[P.length - 2][0] - P[P.length - 3][0], P[P.length - 2][1] - P[P.length - 3][1]);
            for (let d = labelW / 2 + 40; d < run * 0.8 && nearEnd.length < 6; d += 70) nearEnd.push((tot - last - d) / tot);
          }
          const ts = vertLeft ? [] : nearEnd.length ? nearEnd.concat([0.62, 0.7, 0.54, 0.78, 0.46, 0.38, 0.86, 0.3]) : (draftRoute && (draftRoute.kind === 'bus' || draftRoute.kind === 'side')) ? [0.62, 0.7, 0.54, 0.78, 0.46, 0.38, 0.86, 0.3] : [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.18, 0.82, 0.12, 0.88];
          search:
          for (const t of ts) {
            const [px, py] = pointAt(t);
            // A line that runs down a gutter to a step beside it keeps its label on the side of the step it comes from (under that
            // step), not on the line itself where it sits out in the gap.
            const towardSrc = draftRoute && draftRoute.kind === 'side' && draftRoute.points.length > 2
              ? (draftRoute.points[0][0] > draftRoute.points[1][0] ? [px + 8, px - labelW / 2, px - 8 - labelW] : [px - 8 - labelW, px - labelW / 2, px + 8])
              : [px - labelW / 2, px + 8, px - 8 - labelW];
            for (const x of towardSrc) {
              if (!hitsCard(x, py - labelH / 2, labelW, labelH)) { bx = x; by = py - labelH / 2; break search; }
            }
          }
          let rot = null; let _iconOnly = false;
          if (vertLeft) {
            const cx = rp[1][0], cy = (rp[1][1] + rp[2][1]) / 2;
            bx = cx - labelW / 2; by = cy - labelH / 2;
            rot = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            rot.setAttribute('transform', `rotate(-90 ${cx} ${cy})`);
            labelBoxes.push({ left: cx - labelH / 2, top: cy - labelW / 2, right: cx + labelH / 2, bottom: cy + labelW / 2 });
          } else {
            if (bx === null) {
              const [px, py] = pointAt(0.5);
              if (ruleShown) { _iconOnly = true; bx = px - w / 2; by = py - 10; }   // no room beside the line for the words: just the icon (the words are in its tooltip)
              else { bx = px - labelW / 2; by = py - labelH / 2; }
            }
            labelBoxes.push({ left: bx, top: by, right: bx + (_iconOnly ? w : labelW), bottom: by + (_iconOnly ? 20 : labelH) });
          }
          const mx = bx + w / 2;          // centre of the icon pill
          const my = by + labelH / 2;
          const tipParts = [];
          if (hasRule) tipParts.push(outRule.rule);
          if (hasDelay) tipParts.push(outRule.delayAnchor ? `${outRule.delayValue ? outRule.delayValue + ' ' + (outRule.delayUnit || 'days') + ' ' : ''}${outRule.delayAnchor} ${outRule.delayAnchorName || 'the meeting'}` : `wait ${outRule.delayValue || '?'} ${outRule.delayUnit || 'days'}`);
          if (hasLoop) tipParts.push(`repeats${outRule.loopLimit ? ' (' + outRule.loopLimit + ')' : ''}`);

          const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
          g.style.cursor = 'help'; g.style.pointerEvents = 'all';
          const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
          bg.setAttribute('x', mx - w / 2); bg.setAttribute('y', my - 10); bg.setAttribute('width', w); bg.setAttribute('height', 20); bg.setAttribute('rx', 10);
          bg.style.fill = 'var(--panel)'; bg.setAttribute('stroke', color); bg.setAttribute('stroke-width', '1.5');
          g.appendChild(bg);
          marks.forEach((m, i) => {
            const ic = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            const x0 = mx - w / 2 + 5 + i * (size + gap);
            ic.setAttribute('transform', `translate(${x0} ${my - size / 2}) scale(${size / 24})`);
            ic.setAttribute('fill', 'none'); ic.setAttribute('stroke', color); ic.setAttribute('stroke-width', '2.4');
            ic.setAttribute('stroke-linecap', 'round'); ic.setAttribute('stroke-linejoin', 'round');
            ic.setAttribute('pointer-events', 'none');
            ic.innerHTML = LUCIDE[m].join('');
            g.appendChild(ic);
          });
          if (tipParts.length) { const tt = document.createElementNS('http://www.w3.org/2000/svg', 'title'); tt.textContent = tipParts.join(' | '); g.appendChild(tt); }
          (rot || frag).appendChild(g);

          // The condition itself, in words beside the icon (like Yes / No on a decision), cut short on the map;
          // hovering the pill or the icon shows all of it.
          if (ruleShown && !_iconOnly) {
            const full = ruleOrig, shown = ruleShown;
            const lw = ruleW, lx = bx + w + 4, ly = my;
            const cg = document.createElementNS('http://www.w3.org/2000/svg', 'g');
            cg.style.cursor = 'help'; cg.style.pointerEvents = 'all';   // the line layer ignores the mouse, so the tag has to ask for it or the hover text never shows
            const cp = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            cp.setAttribute('x', lx); cp.setAttribute('y', ly - ruleH / 2); cp.setAttribute('width', lw); cp.setAttribute('height', ruleH); cp.setAttribute('rx', Math.min(8, ruleH / 2));
            cp.style.fill = 'var(--panel)'; cp.setAttribute('stroke', color); cp.setAttribute('stroke-width', '1');
            cg.appendChild(cp);
            const ct = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            ct.setAttribute('x', lx + lw / 2); ct.setAttribute('y', ruleLines ? ly - (ruleLines.length - 1) * 5.75 + 3.5 : ly + 3.5); ct.setAttribute('text-anchor', 'middle');
            ct.setAttribute('font-size', '9.5'); ct.setAttribute('font-weight', '600'); ct.setAttribute('fill', color);
            ct.setAttribute('font-family', 'DM Sans, sans-serif'); ct.setAttribute('pointer-events', 'none');
            if (ruleLines) {
              ruleLines.forEach((line, n) => {
                const ts = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
                ts.setAttribute('x', lx + lw / 2); ts.setAttribute('dy', n ? '11.5' : '0'); ts.textContent = line;
                ct.appendChild(ts);
              });
            } else ct.textContent = shown;
            cg.appendChild(ct);
            const ctt = document.createElementNS('http://www.w3.org/2000/svg', 'title'); ctt.textContent = full; cg.appendChild(ctt);
            (rot || frag).appendChild(cg);
          }
          if (rot) frag.appendChild(rot);
        }
      });
    });
  });
  group.appendChild(frag);
  // Lines that arrive at the same point keep one arrowhead between them (two heads on one spot read as a double arrow).
  // The head goes to the line that runs furthest (it reaches the card), so no line pokes out past the arrowhead.
  {
    const groups = new Map();
    group.querySelectorAll('path[marker-end]').forEach((pa) => {
      const nums = (pa.getAttribute('d') || '').match(/-?\d+(?:\.\d+)?/g); if (!nums || nums.length < 2) return;
      const x = +nums[nums.length - 2], y = +nums[nums.length - 1];
      const k = Math.round(x / 6) + ',' + Math.round(y / 6) + ',' + pa.getAttribute('marker-end');
      (groups.get(k) || groups.set(k, []).get(k)).push({ pa, y });
    });
    groups.forEach((list) => {
      if (list.length < 2) return;
      let keep = list[0]; list.forEach((o) => { if (o.y > keep.y) keep = o; });
      list.forEach((o) => { if (o !== keep) o.pa.removeAttribute('marker-end'); });
    });
  }
};

// ── STAGE NAME EDITING ────────────────────────────────────
export function _fvEditStageName(stageId, name) {
    const data  = OL.getCurrentProjectData();
    const stage = (data.stages || []).find(s => String(s.id) === String(stageId));
    if (!stage) return;

    if (name && name.trim()) {
        // Called from contenteditable onblur — just save
        stage.name = name.trim();
        OL.persist();
        // No re-render needed — contenteditable already shows the new name
    } else if (!name) {
        // Called from pencil button — show prompt
        const newName = prompt('Stage name:', stage.name);
        if (!newName?.trim()) return;
        stage.name = newName.trim();
        OL.persist();
        OL.renderVisualizer();
    }
};

// ── JUMP TO LANE ─────────────────────────────────────────
export function _fvJumpToLane(stageId) {
  const lane = document.getElementById(`fv-lane-${stageId}`);
  if (!lane) return;
  lane.scrollIntoView({ behavior: 'smooth', block: 'start' });
  // Flash highlight
  lane.style.transition = 'background 0.2s';
  lane.style.background = 'rgba(61,217,197,0.08)';
  setTimeout(() => { lane.style.background = ''; }, 1200);
};

// Sync rail label heights to their matching swimlane
let _fvRailSyncPending = false;
export function _fvSyncRailHeights() {
  // A single render asked for this 2-3 times (each redrawing every connection); once per frame is enough.
  if (_fvRailSyncPending) return;
  _fvRailSyncPending = true;
  requestAnimationFrame(() => {
    _fvRailSyncPending = false;
    const data = OL.getCurrentProjectData();
    const stages = [
      ...(data.stages || []),
      { id: '__none__', name: 'Unassigned' }
    ];

    // Read every height first, then write, so the page is laid out once instead of once per stage.
    const pairs = stages.map(stage => ({
      lane: document.getElementById(`fv-lane-${stage.id}`),
      rail: document.getElementById(`fv-rail-${stage.id}`)
    })).filter(p => p.lane && p.rail);
    const heights = pairs.map(p => p.lane.offsetHeight + 1);   // +1 for the border-bottom
    pairs.forEach((p, i) => {
      p.rail.style.height    = heights[i] + 'px';
      p.rail.style.minHeight = heights[i] + 'px';
    });

    // Draw connections after heights settle
    const resources = (data.resources || [])
      .filter(r => !r.isDeleted && !r.isLocked);
    OL._fvDrawConnections(resources);

    if (window.lucide) lucide.createIcons();
  });
};

// Draw SVG connection lines
export function _fvDrawConnections(resources) {
  const svg    = document.getElementById('fv-svg-layer');
  const canvas = document.getElementById('fv-canvas');
  if (!svg || !canvas) return;

  svg.innerHTML = `
    <defs>
      <marker id="fv-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
        <path d="M0,0 L8,3 L0,6 Z" fill="#3dd9c5" opacity="0.9"/>
      </marker>
      <marker id="fv-arrow-cross" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
        <path d="M0,0 L8,3 L0,6 Z" fill="#d4472a" opacity="0.8"/>
      </marker>
      <marker id="fv-arrow-global" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
        <path d="M0,0 L8,3 L0,6 Z" fill="#7c3aed" opacity="0.8"/>
      </marker>
    </defs>
    <g id="fv-lines"></g>
  `;

  if (!OL._fv.showConnections) return;

  svg.setAttribute('width',  canvas.scrollWidth  || 2000);
  svg.setAttribute('height', canvas.scrollHeight || 2000);
  svg.style.width  = (canvas.scrollWidth  || 2000) + 'px';
  svg.style.height = (canvas.scrollHeight || 2000) + 'px';

  const group = document.getElementById('fv-lines');
  const canvasRect = canvas.getBoundingClientRect();
  // Each card is measured once and every line is added in one batch at the end. Measuring right after
  // adding a line forced a full re-layout of the map per line, which scaled badly with big projects.
  const rectCache = new Map();
  const rectOf = (el) => { let r = rectCache.get(el); if (!r) { r = el.getBoundingClientRect(); rectCache.set(el, r); } return r; };
   const cardEls = new Map();
   document.querySelectorAll('[id^="fv-card-"]').forEach(el => cardEls.set(el.id, el));
  // A card's element id carries its workflow (fv-card-<id>-<workflow>), so the lookups below by fv-card-<id> never
  // matched and no arrow between two cards was drawn. Also index every card by its plain resource id.
  document.querySelectorAll('.fv-card[data-res-id]').forEach(el => {
    const k = `fv-card-${el.dataset.resId}`;
    if (!cardEls.has(k)) cardEls.set(k, el);
  });
   const frag = document.createDocumentFragment();
   const globalIds = new Set(
     (resources || []).filter(r => r.isGlobal).map(r => String(r.id))
  );

  (resources || []).forEach(sourceRes => {
    (sourceRes.steps || []).forEach(step => {
      (step.logic?.out || []).forEach(outRule => {
        if (!outRule.targetId) return;

        const lastH = OL._refSplitIdx(String(outRule.targetId));
        if (lastH === -1) return;
        const targetResId = outRule.targetId.substring(0, lastH);
        if (targetResId === String(sourceRes.id)) return; // skip same-card

        const fromEl = cardEls.get(`fv-card-${sourceRes.id}`);
        const toEl   = cardEls.get(`fv-card-${targetResId}`);
        if (!fromEl || !toEl) return;

        const fRect = rectOf(fromEl);
        const tRect = rectOf(toEl);

        const fx = fRect.left - canvasRect.left + fRect.width / 2;
        const fy = fRect.top  - canvasRect.top  + fRect.height;
        const tx = tRect.left - canvasRect.left  + tRect.width / 2;
        const ty = tRect.top  - canvasRect.top;

        const isGlobalLink = globalIds.has(String(sourceRes.id)) || globalIds.has(targetResId);
        const isCross = fromEl.dataset.stageId !== toEl.dataset.stageId;
        const isLoop  = outRule.type === 'loop';

        const color  = isGlobalLink ? '#7c3aed' : isLoop ? '#f5b800' : isCross ? '#d4472a' : '#3dd9c5';
        const marker = isGlobalLink ? 'url(#fv-arrow-global)' : isCross ? 'url(#fv-arrow-cross)' : 'url(#fv-arrow)';
        const tension = Math.max(40, Math.abs(ty - fy) * 0.45);

        const d = isCross
          ? `M ${fx} ${fy} C ${fx} ${fy+tension}, ${tx} ${ty-tension}, ${tx} ${ty}`
          : `M ${fx} ${fy-fRect.height/2} C ${fx+60} ${fy-fRect.height/2}, ${tx-60} ${ty+tRect.height/2}, ${tx} ${ty+tRect.height/2}`;

        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', color);
        path.setAttribute('stroke-width', '1.5');
        path.setAttribute('stroke-opacity', '0.6');
        path.setAttribute('marker-end', marker);
        path.setAttribute('data-from', sourceRes.id);
        path.setAttribute('data-to', targetResId);
        if (isCross || isGlobalLink) path.setAttribute('stroke-dasharray', '5,3');
        frag.appendChild(path);
      });
    });
  });
  group.appendChild(frag);
};

// Highlight global connections on hover
export function _fvHighlightGlobalConnections(resId, on) {
  document.querySelectorAll(`[data-from="${resId}"], [data-to="${resId}"]`).forEach(path => {
    path.setAttribute('stroke-opacity', on ? '1' : '0.6');
    path.setAttribute('stroke-width',   on ? '2.5' : '1.5');
  });
  document.querySelectorAll('.fv-card').forEach(card => {
    const id = card.dataset.resId;
    const isConnected = document.querySelector(`[data-from="${resId}"][data-to="${id}"], [data-from="${id}"][data-to="${resId}"]`);
    if (id !== resId) {
      card.classList.toggle('global-hover', on && !!isConnected);
      card.classList.toggle('dimmed', on && !isConnected);
    }
  });
};

// WORKBENCH PANEL

// Put the resources of a workflow in the order the flow runs: whatever hands off to another resource comes before it. Stable (the saved order breaks ties) and
// never saved. A workflow that shows the same resource twice keeps its saved order.
function fvFlowOrder(list) {
  if (!Array.isArray(list) || list.length < 2) return list;
  const ids = list.map(r => String(r.id));
  if (new Set(ids).size !== ids.length) return list;
  const pos = new Map(ids.map((id, i) => [id, i]));
  const outTo = ids.map(() => new Set());
  const indeg = ids.map(() => 0);
  list.forEach((r, i) => (r.steps || []).forEach(st => ((st.logic && st.logic.out) || []).forEach(l => {
    if (!l || !l.targetId) return;
    const k = OL._refSplitIdx(String(l.targetId)); if (k === -1) return;
    const t = pos.get(String(l.targetId).substring(0, k));
    if (t === undefined || t === i || outTo[i].has(t)) return;
    outTo[i].add(t); indeg[t]++;
  })));
  const done = new Set(), res = [];
  while (res.length < list.length) {
    let pick = -1;
    for (let i = 0; i < list.length; i++) if (!done.has(i) && indeg[i] === 0) { pick = i; break; }
    if (pick === -1) { for (let i = 0; i < list.length; i++) if (!done.has(i)) { pick = i; break; } }   // a loop between resources: saved order
    done.add(pick); res.push(list[pick]);
    outTo[pick].forEach(t => { indeg[t]--; });
  }
  return res;
}

export function _fvToggleWb(tab) {
  OL._fv._wbTab = OL._fv._wbTab === tab ? null : tab;
    if (state.us) {
        state.ui.sidebarSearchQuery = "";
    }
    if (typeof OL.syncResourceLibraryFilters === 'function') {
        OL.syncResourceLibraryFilters();
    }
  OL.renderVisualizer();
};

export function _fvPopulateWb(tab, resources) {
    const content = document.getElementById('fv-wb-content');
    if (!content) return;
    const drawer = document.getElementById('fv-wb-drawer');
    if (drawer) {
        drawer.ondragover = (e) => {
            e.preventDefault();
            drawer.style.background = 'rgba(61,217,197,0.08)';
            drawer.style.borderLeft = '2px solid #3dd9c5';
        };
        drawer.ondragleave = () => {
            drawer.style.background = '';
            drawer.style.borderLeft = '';
        };
        drawer.ondrop = (e) => {
            e.preventDefault();
            drawer.style.background = '';
            drawer.style.borderLeft = '';
            const resId = e.dataTransfer.getData('application/fv-resource') || 
                          e.dataTransfer.getData('text/plain');
            if (resId) OL._fvUnmapResource(resId);
        };
    }

    const client       = getActiveClient();
    const data         = OL.getCurrentProjectData();
    const masterGuides = OL.masterGuidesFor ? OL.masterGuidesFor(client) : (state.master?.howToLibrary || []);
    const localGuides  = client?.projectData?.localHowTo || [];
    const datapoints   = (OL.dataPool ? OL.dataPool() : []).length ? OL.dataPool() : (state.master?.datapoints || []);

    if (tab === 'unplaced') {
        content.innerHTML = `
            <div style="padding:8px;display:flex;flex-direction:column;gap:6px;">
                <input type="text" id="fv-wb-search-unplaced" placeholder="Search..." value="${esc(OL._fv._unplacedQ || '')}"
                       oninput="OL._fv._unplacedQ=this.value;OL._fvPopulateWb('unplaced', OL.getCurrentProjectData().resources || [])"
                       style="width:100%;padding:6px 8px;border:1px solid rgba(255,255,255,0.1);border-radius:6px;background:rgba(0,0,0,0.2);color:#fff;font-size:11px;outline:none;box-sizing:border-box;font-family:inherit;">
                <button type="button" class="btn tiny" onclick="OL.fvAutoPlaceAll()">Auto-place by links</button>
                ${state.ui.autoPlaceMsg ? `<div class="tiny muted">${esc(state.ui.autoPlaceMsg)}</div>` : ''}
            </div>
            <div id="fv-wb-items-unplaced"></div>`;
        fvRenderUnplaced(document.getElementById('fv-wb-items-unplaced'), (resources || []).filter(r => !r.isDeleted && !r.isLocked), OL._fv._unplacedQ || '');
        if (window.lucide) lucide.createIcons();
        return;
    }

    let allItems = [];

    if (tab === 'flows') {
        allItems = resources.filter(r => 
            ['Workflow','Zap','Email Campaign'].includes(r.type) &&
            !r.isArchived && (!r.stageId || r.isGlobal)
        );
    } else if (tab === 'assets') {
        allItems = resources.filter(r => 
            !['Workflow','Zap','Email Campaign'].includes(r.type) &&
            !r.isArchived && (!r.stageId || r.isGlobal)
        );
    } else if (tab === 'guides') {
        // Only show client-facing guides in the workbench
        allItems = [...masterGuides, ...localGuides].filter(g => g.isShared === true);
    } else if (tab === 'data') {
        allItems = datapoints;
    }

    const searchId = `fv-wb-search-${tab}`;
    const listId   = `fv-wb-items-${tab}`;

    content.innerHTML = `
        <div style="padding:8px 8px 4px;">
            <input type="text" id="${searchId}"
                   placeholder="Search..."
                   oninput="OL._fvFilterWb('${tab}')"
                   style="width:100%;padding:6px 8px;border:1px solid rgba(255,255,255,0.1);
                          border-radius:6px;background:rgba(0,0,0,0.2);color:#fff;
                          font-size:11px;outline:none;box-sizing:border-box;font-family:inherit;">
        </div>
        ${tab === 'data' ? `<div style="display:flex;gap:6px;padding:0 8px 6px;">
            <input type="text" id="fv-wb-newtag" placeholder="New data tag name"
                   onkeydown="if(event.key==='Enter'){event.preventDefault();OL.fvCreateDataTag(this.value).then(()=>{const i=document.getElementById('fv-wb-newtag');if(i)i.value='';});}"
                   style="flex:1;min-width:0;padding:6px 8px;border:1px solid rgba(255,255,255,0.1);border-radius:6px;background:rgba(0,0,0,0.2);color:#fff;font-size:11px;outline:none;box-sizing:border-box;font-family:inherit;">
            <button type="button" class="btn tiny primary" onclick="OL.fvCreateDataTag(document.getElementById('fv-wb-newtag').value).then(()=>{const i=document.getElementById('fv-wb-newtag');if(i)i.value='';})">Create</button>
        </div>` : ''}
        <div id="${listId}">
            ${OL._fvRenderWbItems(allItems, tab)}
        </div>
    `;

    if (window.lucide) lucide.createIcons();
};

export function _fvRenderWbItems(items, tab) {
    if (!items.length) return `<div style="padding:20px; text-align:center; color:var(--text-muted); font-size:12px; font-style:italic;">No ${tab} found</div>`;
    
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];

    return items.map((item, idx) => {
        const tc     = OL._fvGetType(item.type);
        const name   = item.name || item.title || 'Unnamed';
        const isData = tab === 'data';
        
        // 🎯 RENDER LOGIC FOR STAGES TRAY CARDS
        if (tab === 'stages') {
            const stageResCount = resources.filter(r => String(r.stageId) === String(item.id)).length;
            
            return `
                <div class="fv-wb-item fv-stage-sort-row"
                     draggable="true"
                     data-id="${item.id}"
                     data-stage-idx="${idx}"
                     id="stage-sort-row-${item.id}"
                     ondragstart="OL.handleStageSortDragStart(event, ${idx})"
                     ondragover="event.preventDefault(); this.style.borderTop='2px solid var(--accent)';"
                     ondragleave="this.style.borderTop='';"
                     ondrop="OL.handleStageSortDrop(event, ${idx})"
                     style="display:flex; align-items:center; gap:10px; padding:10px 12px; border-bottom:1px solid var(--line); cursor:grab;">
                    
                    <div class="fv-wb-item-icon" style="background:rgba(61,217,197,0.1); color:var(--accent); font-weight:bold; font-size:10px; width:24px; height:24px; border-radius:4px; display:flex; align-items:center; justify-content:center; flex-shrink:0;">
                        #${idx + 1}
                    </div>
                    
                    <div class="fv-wb-item-info" style="flex:1; min-width:0;">
                        <input type="text" value="${esc(name)}" 
                               style="background:transparent; border:none; color:white; font-size:12px; font-weight:600; width:100%; outline:none; padding:0; margin:0;"
                               onchange="OL.renameStage('${item.id}', this.value)">
                        <div style="font-size:9px; color:var(--text-muted); margin-top:2px;">
                            ${stageResCount} Resource${stageResCount !== 1 ? 's' : ''}
                        </div>
                    </div>

                    <div style="display:flex; gap:2px; align-items:center; flex-shrink:0;">
                        <button class="btn-icon-tiny" title="Move Up" onclick="event.stopPropagation(); OL.moveStageIndex(${idx}, ${idx - 1})" ${idx === 0 ? 'disabled style="opacity:0.2; cursor:not-allowed;"' : ''}>▲</button>
                        <button class="btn-icon-tiny" title="Move Down" onclick="event.stopPropagation(); OL.moveStageIndex(${idx}, ${idx + 1})" ${idx === items.length - 1 ? 'disabled style="opacity:0.2; cursor:not-allowed;"' : ''}>▼</button>
                        <button onclick="event.stopPropagation(); OL.deleteStage('${item.id}')"
                                style="border:none; background:none; cursor:pointer; color:var(--text-muted); display:flex; align-items:center; justify-content:center; padding:2px; margin-left:4px;">
                            <i data-lucide="trash-2" style="width:12px; height:12px;"></i>
                        </button>
                    </div>
                </div>
            `;
        }

        // Standard return path fallback loops for assets/flows
        return `
            <div class="fv-wb-item"
                 draggable="true"
                 data-id="${item.id}"
                 data-type="${tab}"
                 ondragstart="OL._fvWbDragStart(event,'${item.id}','${tab}')"
                 onclick="OL.openInspector('${item.id}', null, 'cards')"
                 style="cursor:grab;${item.isGlobal ? 'border:1.5px solid #7c3aed;box-shadow:0 0 0 1px rgba(124,58,237,0.15);' : ''}">
                <div class="fv-wb-item-icon"
                     style="background:${isData ? 'rgba(124,58,237,0.1)' : tc.color+'18'};
                            color:${isData ? '#7c3aed' : tc.color};">
                    ${isData ? 'DP' : tc.abbr}
                </div>
                <div class="fv-wb-item-info">
                    <div class="fv-wb-item-name">${esc(name.substring(0,24))}</div>
                    ${!isData ? `<div class="fv-wb-item-type">${esc(item.type||'')}</div>` : ''}
                </div>
               <div style="margin-left:auto;display:flex;align-items:center;gap:4px;">
                    ${item.isGlobal ? OL.getLucideSVG('globe', 10, '#7c3aed') : ''}
                    <span style="color:rgba(255,255,255,0.2);font-size:10px;">⠿</span>
                </div>
            </div>
        `;
    }).join('');
    
    if (window.lucide) lucide.createIcons();
};

export function _fvFilterWb(tab) {
    const input = document.getElementById(`fv-wb-search-${tab}`);
    const q = (input?.value || '').toLowerCase().trim();
    const data = OL.getCurrentProjectData();
    const resources = (data.resources || []).filter(r => !r.isDeleted && !r.isLocked);
    const client = getActiveClient();

    let items = [];
    if (tab === 'flows') {
        items = resources.filter(r =>
            ['Workflow','Zap','Email Campaign'].includes(r.type) &&
            !r.isArchived && (!r.stageId || r.isGlobal)
        );
    } else if (tab === 'assets') {
        items = resources.filter(r =>
            !['Workflow','Zap','Email Campaign'].includes(r.type) &&
            !r.isArchived && (!r.stageId || r.isGlobal)
        );
    } else if (tab === 'guides') {
        items = [...(OL.masterGuidesFor ? OL.masterGuidesFor(client) : (state.master?.howToLibrary || [])), ...(client?.projectData?.localHowTo || [])];
    } else if (tab === 'data') {
        items = (OL.dataPool ? OL.dataPool() : []).length ? OL.dataPool() : (state.master?.datapoints || []);
    }

    if (q) items = items.filter(i => (i.name || i.title || '').toLowerCase().includes(q));

    const list = document.getElementById(`fv-wb-items-${tab}`);
    if (list) list.innerHTML = OL._fvRenderWbItems(items, tab);
};

export function _fvWbDragStart(e, id, type) {
  e.dataTransfer.setData('application/fv-resource', id);
  e.dataTransfer.setData('application/fv-tab', type);
  // A data tag: also say so in the form the step's "Drop tags here" zone reads (handleUniversalDropOnStep)
  if (type === 'data') {
    e.dataTransfer.setData('application/sphynx-type', 'datapoint');
    e.dataTransfer.setData('application/sphynx-id', id);
  }
  e.dataTransfer.effectAllowed = 'move';
  // Visual feedback. currentTarget is cleared once the event has been handled, so keep the element itself.
  const el = e.currentTarget;
  if (el && el.style) {
    el.style.opacity = '0.4';
    el.addEventListener('dragend', () => { el.style.opacity = '1'; }, { once: true });
  }
};

// RAIL SCROLL AND CANVAS CLICK
export function _fvSetupRailScroll() {
  const wrap = document.getElementById('fv-canvas-wrap');
  const rail = document.getElementById('fv-lane-rail');
  if (!wrap || !rail) return;

  wrap.addEventListener('scroll', () => {
    rail.scrollTop = wrap.scrollTop;
  }, { passive: true });
};

// Places a resource from the inspector's "Stage & Workflow" dropdown.
// Local resources: root stageId/workflowId, exactly as before.
// Global resources: never touch the root (handleResourceSave aborts those on purpose); placement is
// the workflow's resourceIds array, the same thing drag and drop does.
export function setResourcePlacement(resId, stageId, workflowId) {
    const data = OL.getCurrentProjectData();
    const res = (data.resources || []).find(r => String(r.id) === String(resId));
    if (!res) return;

    if (!res.isGlobal) {
        // A normal resource lives in exactly one place. The flow map reads workflow.resourceIds, so take it out of every
        // workflow first (this used to leave it in the old one, so it showed in both), then put it in the new one.
        const wfs = data.workflows || [];
        wfs.forEach(w => { w.resourceIds = (w.resourceIds || []).filter(x => String(x) !== String(resId)); });
        const target = workflowId ? wfs.find(w => String(w.id) === String(workflowId)) : null;
        const newStage = stageId || (target && target.stageId) || '';
        OL.logResourceEdit(resId, 'stageId', res.stageId, newStage);
        res.stageId = newStage;
        res.workflowId = target ? target.id : '';
        if (target) target.resourceIds.push(String(resId));
        OL.persist();
        if (window.location.hash.includes('visualizer')) OL.renderVisualizer();
        return;
    }

    const workflows = data.workflows || [];
    const holds = (wf) => (wf.resourceIds || []).map(String).includes(String(res.id));
    const homes = workflows.filter(holds);
    const drop = (wf) => { wf.resourceIds = (wf.resourceIds || []).filter(id => String(id) !== String(res.id)); };

    if (workflowId) {
        const target = workflows.find(w => String(w.id) === String(workflowId));
        if (!target) return;
        // A global that lives in exactly one other workflow is moved; one shared across several is only added.
        if (homes.length === 1 && String(homes[0].id) !== String(target.id)) drop(homes[0]);
        if (!target.resourceIds) target.resourceIds = [];
        if (!holds(target)) target.resourceIds.push(String(res.id));
    } else if (stageId) {
        console.warn(`Global resource "${res.name}" can only be placed in a workflow, not a bare stage.`);
        return;
    } else {
        // Remove assignment: from its only workflow, or from the one being viewed if it is in several.
        if (homes.length === 1) drop(homes[0]);
        else {
            const active = homes.find(w => String(w.id) === String(OL._fv?.activeWorkflowId));
            if (active) drop(active);
            else { console.warn(`Global resource "${res.name}" is in ${homes.length} workflows; open one to remove it from that one.`); return; }
        }
    }

    res.isTopShelf = false;
    res.isDeleted = false;
    OL.persist();
    if (window.location.hash.includes('visualizer')) OL.renderVisualizer();
};

export async function _fvUnmapResource(resId, contextWorkflowId = null) {
    const data = OL.getCurrentProjectData();
    const res = (data.resources || []).find(r => String(r.id) === String(resId));
    if (!res) return;

    console.group(`🧼 Unmapping Resource: ${res.name}`);

    // 🎯 IF WE KNOW EXACTLY WHICH WORKFLOW TRAY IT CAME FROM
    if (contextWorkflowId) {
        const wf = (data.workflows || []).find(w => String(w.id) === String(contextWorkflowId));
        if (wf && wf.resourceIds) {
            wf.resourceIds = wf.resourceIds.filter(id => String(id) !== String(resId));
            console.log(`❌ Removed instance reference from Workflow array: ${contextWorkflowId}`);
        }
    } 
    // 🔍 FALLBACK: If dragged to the sidebar rail and contextWorkflowId wasn't passed,
    // look up which workflow currently holds it under the cursor
    else {
        (data.workflows || []).forEach(wf => {
            if (wf.resourceIds && wf.resourceIds.includes(String(resId))) {
                // If it's global, we only want to drop it from the workflow we are interacting with.
                // For safety in a global drag-to-rail fallback without context, we check if it matches the current view state.
                if (!res.isGlobal || String(wf.id) === String(OL._fv.activeWorkflowId)) {
                    wf.resourceIds = wf.resourceIds.filter(id => String(id) !== String(resId));
                }
            }
        });
    }

    // 🏠 LOCAL MECHANICS ONLY: Global master attributes remain completely untouched!
    if (!res.isGlobal) {
        res.stageId = null;
        res.workflowId = null;
        if (res.coords) delete res.coords;
        console.log("🧹 Local asset wiped clean from root properties.");
    }

    console.groupEnd();

    await OL.persist();
    OL.renderVisualizer();
};

export function _fvHandleCanvasClick(e) {
    const isCard      = e.target.closest('.fv-card, .fv-step-card, .fv-list-item, .fv-card-footer, .fv-card-body, .fv-card-steps-preview');
    const isBtn       = e.target.closest('button, select, input, a, textarea, label');
    const isInspector = e.target.closest('#v2-inspector-panel, #inspector-panel');
    const isWb        = e.target.closest('#fv-wb-rail, #fv-wb-drawer');
    const isLaneRail  = e.target.closest('#fv-lane-rail');
    const isTopbar    = e.target.closest('#fv-topbar');

    if (isCard || isBtn || isInspector || isWb || isLaneRail || isTopbar) return;

    document.querySelectorAll('.fv-card.selected, .fv-step-card.selected, .fv-list-item.selected')
        .forEach(el => el.classList.remove('selected'));

    OL.closeInspectorPanel();
};

export function closeInspectorPanel() {
    OL._fv._lastInspectorResId = null;
    OL._fv._instCtx = null;

    const panel = document.getElementById('v2-inspector-panel') || document.getElementById('inspector-panel');
    if (panel) {
        panel.classList.remove('open'); if (typeof OL.fvPositionItemsDrawer === 'function') OL.fvPositionItemsDrawer();
        panel.id = 'inspector-panel';
        panel.style.width = '0';
        panel.style.minWidth = '0';
    }

    const layout = document.querySelector('.three-pane-layout');
    if (layout) {
        const sidebarCollapsed = document.querySelector('.sidebar.collapsed');
        const leftCol = sidebarCollapsed ? '65px' : '240px';
        layout.style.gridTemplateColumns = `${leftCol} 1fr 0px`;
    }
};

// Scroll the map to a resource's copy in another workflow and flash its heading.
export function fvJumpToPlacement(resId, wfId) {
  const res = (OL.getCurrentProjectData().resources || []).find(r => String(r.id) === String(resId));
  if (!res) return;
  const first = fvFirstHome(res, OL.getWorkflows() || []);
  const key = String(wfId) === first ? String(resId) : `${resId}~${wfId}`;
  const el = document.getElementById(`fv-reshead-${key}`);
  const wrap = document.getElementById('fv-canvas-wrap');
  if (!el || !wrap) return;
  const z = (OL._fv && OL._fv.zoom) || 1;
  wrap.scrollTo({ left: Math.max(0, (parseFloat(el.style.left) || 0) * z - 120), top: Math.max(0, (parseFloat(el.style.top) || 0) * z - 120), behavior: 'smooth' });
  el.style.transition = 'box-shadow .3s'; el.style.boxShadow = '0 0 0 3px #7c3aed88';
  setTimeout(() => { el.style.boxShadow = ''; }, 1600);
}

// The (+) under a card: open the step's panel at "Where it goes next", where the next step, section or process is chosen or replaced
export function fvNextPaths(resId, stepId, inst) {
  _fvSelectStep(resId, stepId, inst || '');
  let tries = 0;
  const go = () => {
    const panel = document.getElementById('v2-inspector-panel');
    const hd = panel && [...panel.querySelectorAll('.fvi-sub')].find((e) => /where it goes next/i.test(e.textContent));
    if (hd) { hd.scrollIntoView({ block: 'start', behavior: 'smooth' }); return; }
    if (++tries < 12) setTimeout(go, 150); else throw new Error('The paths section did not open for this step');
  };
  setTimeout(go, 150);
}
export function _fvSelectStep(resId, stepId, inst) {
  document.querySelectorAll('.fv-step-card.selected').forEach(el => el.classList.remove('selected'));
  const card = document.getElementById(`fv-step-${resId}${inst ? '~' + inst : ''}-${stepId}`);
  if (card) card.classList.add('selected');
  OL._fv._instCtx = { resId: String(resId), stepId: String(stepId), inst: inst ? String(inst) : '' };   // which copy the side panel is editing
  OL.openInspector(resId, stepId);
};

// ══════════════════════════════════════════════
// LIST VIEW
// ══════════════════════════════════════════════

export function _fvBuildListShell(stages, resources) {
    window._fvRenderedStepRegistry = new Set();
    window._fvMergeSkip = new Map();
    const filter = OL._fv.stageFilter;
    const globalIds = new Set(resources.filter(r => r.isGlobal).map(r => String(r.id)));
    const workflows = OL.getWorkflows() || [];

    const displayStages = [...stages];

    const stagesHtml = displayStages.map((stage, si) => {
        // Handle explicit stage filtering context paths
        if (filter && filter.startsWith('stage-') && stage.id !== filter.replace('stage-', '')) return '';
        
        // Handle specific workflow context paths
        if (filter && !filter.startsWith('stage-') && filter !== '') {
            const activeWf = workflows.find(w => w.id === filter);
            if (!activeWf || activeWf.stageId !== stage.id) return '';
        }

        // Get workflows explicitly tied to this structural stage index lane
        const stageWorkflows = workflows.filter(w => w.stageId === stage.id);
        
        // 🎯 TRACK RENDERED GLOBAL ASSETS
        // Keep a running record of any global resource ID that successfully renders inside an active workflow group
        const globalsRenderedInWorkflows = new Set();

        let stageWorkflowsHtml = '';
        let totalStageStepsCount = 0;

        // 🏢 1. GROUP AND RENDER WORKFLOW BUCKETS UNDER STAGE
        stageWorkflows.forEach(wf => {
            if (filter && !filter.startsWith('stage-') && filter !== '' && wf.id !== filter) return;

            // THE MULTI-INSTANCE BRIDGE:
            const wfResources0 = (wf.resourceIds || [])
                .map(id => {
                    const found = resources.find(r => String(r.id) === id);
                    if (!found) return null;
                    
                    if (found.isGlobal) {
                        globalsRenderedInWorkflows.add(String(found.id));
                        return {
                            ...found,
                            stageId: stage.id,
                            workflowId: wf.id,
                            isGlobalInstanceCopy: true,
                            placementLabel: ((found.placements || []).find(p => String(p.workflowId) === String(wf.id)) || {}).label || '',
                            placementWhen: OL.placementWhenText(found, (found.placements || []).find(p => String(p.workflowId) === String(wf.id)))
                        };
                    }
                    return found;
                })
                .filter(r => r && (OL._fv.showArchived || !r.isArchived));

            // The same sections as the Steps map: a Zap with map sections is listed as the sections that belong in this workflow, so a
            // conditional path shows only under the section it was assigned to; sections chosen for this workflow from another Zap join the end.
            const _wfAll = (OL.getCurrentProjectData() || {}).workflows || [];
            const _homeOfL = (r) => { const w = _wfAll.find(x => (x.resourceIds || []).map(String).includes(String(r.id))); return w ? String(w.id) : ''; };
            const _secOfL = (r) => (r && r.type === 'Zap' && !r._inst && !r.isGlobalInstanceCopy) ? mapSectionParts(r) : [];
            const wfResources = [];
            wfResources0.forEach(r => {
                const parts = _secOfL(r);
                if (!parts.length) { wfResources.push(r); return; }
                parts.forEach((pt, k) => { const hs = fvSectionHomes(r, pt, _homeOfL(r) || wf.id); if (hs.includes(String(wf.id))) wfResources.push(fvSectionInstance(r, pt, k, hs.length > 1 ? wf.id : '')); });
            });
            resources.forEach(r => {
                const parts = _secOfL(r); if (!parts.length) return;
                const home = _homeOfL(r); if (home === String(wf.id)) return;
                parts.forEach((pt, k) => { const hs = fvSectionHomes(r, pt, home); if (hs.includes(String(wf.id)) && (r.sectionWf || {})[String(pt.startId)]) {
                    const inst = fvSectionInstance(r, pt, k, hs.length > 1 ? wf.id : '');
                    if (!wfResources.some(x => fvDomKey(x) === fvDomKey(inst))) wfResources.push(inst);
                } });
            });

            if (wfResources.length === 0) return;

            // Map out steps nested directly within this workflow bucket container
            // the same groups as the Steps map: the steps of one group in this workflow are listed once, however many versions there are
            const _lgOpen = OL._fv.expandedGroups || new Set(); const _lgFirst = new Map(), _lgCount = new Map();
            wfResources.forEach(res => (res.steps || []).forEach(st => { const g = st && st.stepGroup; if (!g || _lgOpen.has(g) || (!OL._fv.showArchived && st.isArchived)) return; if (!_lgFirst.has(g)) _lgFirst.set(g, st.id); _lgCount.set(g, (_lgCount.get(g) || 0) + 1); }));
            // steps in the order the flow runs, mixing the resources, with a resource heading wherever it changes
            const _ord = typeof OL.fvStepOrder === 'function' ? OL.fvStepOrder(wf) : new Map();
            const _lrows = []; let _pos = 0;
            wfResources.forEach(res => (res.steps || []).forEach((st, idx) => {
                if (!(OL._fv.showArchived || !st.isArchived)) return;
                if (st.hideOnMap && !OL._fv.showHiddenSteps) return;   // a posting step and its catch hook are one hand-off, as on the Steps map
                if (st.stepGroup && !_lgOpen.has(st.stepGroup) && _lgCount.get(st.stepGroup) > 1 && String(_lgFirst.get(st.stepGroup)) !== String(st.id)) return;
                const q = _ord.get(`${res.id}-${st.id}`);
                _lrows.push({ res, step: st, idx, q: q == null ? 1e6 + _pos : q, pos: _pos++ });
            }));
            _lrows.sort((x, y) => x.q - y.q || x.pos - y.pos);
            { const _all = new Set(_lrows.map(r => `${r.res.id}-${r.step.id}`));
              for (let i = _lrows.length - 1; i >= 0; i--) { const u = _lrows[i].step.listUnder; if (u && _all.has(String(u)) && String(u) !== `${_lrows[i].res.id}-${_lrows[i].step.id}`) _lrows.splice(i, 1); } }
            window._fvListedKeys = new Set(_lrows.map(r => `${r.res.id}-${r.step.id}`));   // what this workflow lists: a branch into one of these is nested, one into another workflow's section is a jump
            totalStageStepsCount += _lrows.length;
            // the shape of the flow, as on the Steps map: which step follows which, and which steps sit under a branch
            const _grpHead = new Map(), _alias = new Map();
            wfResources.forEach(res => (res.steps || []).forEach(st => { const g = st && st.stepGroup; if (!g || _lgOpen.has(g) || !(_lgCount.get(g) > 1)) return; const k = `${res.id}-${st.id}`; if (String(_lgFirst.get(g)) === String(st.id)) _grpHead.set(g, k); }));
            wfResources.forEach(res => (res.steps || []).forEach(st => { const g = st && st.stepGroup; if (!g || _lgOpen.has(g) || !(_lgCount.get(g) > 1) || String(_lgFirst.get(g)) === String(st.id)) return; if (_grpHead.has(g)) _alias.set(`${res.id}-${st.id}`, _grpHead.get(g)); }));
            const _tree = buildListTree(_lrows, {
                effOut: (st, r) => OL._fvGetEffectiveOut(st, r),
                refSplit: (t) => OL._refSplitIdx(t),
                alias: (k) => _alias.get(k) || k,
                rank: (n, e) => { const po = n.step.pathOrder; if (Array.isArray(po) && po.length) { const i = po.indexOf(`${e.link.targetId}|${e.link.rule || ''}`); return i < 0 ? 1e6 : i; } return /^["'\s]*(not|no)\b/i.test(e.rule) ? 0 : 1; },
            });
            _tree.alwaysRuns = (k) => !!(_tree.info.get(k) && _tree.info.get(k).step.alwaysRuns);
            window._fvTree = _tree;
            const _rowOf = new Map(_lrows.map(r => [`${r.res.id}-${r.step.id}`, r]));
            const _flat0 = []; const _walk0 = (k) => { _flat0.push(k); inLine(_tree.info.get(k), _tree.alwaysRuns).forEach(_walk0); }; _tree.roots.forEach(_walk0);
            let _lastRes = null;
            const wfStepsContentHtml = _flat0.map(k => _rowOf.get(k)).map(row => {
                const { res, step, idx } = row;
                const head = !_lastRes || String(_lastRes.id) !== String(res.id) ? _fvListResHead(res) : '';
                _lastRes = res;
                const contextWfId = res.isGlobalInstanceCopy ? wf.id : null;
                const _gN = step.stepGroup && !_lgOpen.has(step.stepGroup) ? _lgCount.get(step.stepGroup) : 0;
                return head + (_gN > 1 ? `<div class="tiny muted" style="margin:6px 0 0 24px;">${esc(step.stepGroup)}: ${_gN} versions in one</div>` : '') + OL._fvRenderListStep(step, res, idx, globalIds, resources, 0, new Set(), contextWfId);
            }).join('') + wfResources.map(res => (res.isDraft && typeof OL.foInlineAddRow === 'function' ? OL.foInlineAddRow(res.id) : '')).join('');

            stageWorkflowsHtml += `${stageWorkflowsHtml ? '<div style="height:1px;background:var(--line, rgba(127,127,127,0.3));margin:40px 0 0;"></div>' : ''}
                <div class="fv-list-workflow-group" 
                     id="fv-workflow-group-${wf.id}" 
                     ondragover="event.preventDefault();"
                     ondrop="OL.handleCanvasDrop(event);"
                     style="margin-top: 24px; margin-bottom: 15px; padding-left: 10px; border-left: 2px solid var(--accent);">
                     
                    <div style="display:flex; align-items:center; gap:6px; margin-bottom:10px;">
                        <i data-lucide="workflow" style="width:14px; height:14px; color:var(--accent);"></i>
                        <span style="font-size:13px; font-weight:800; text-transform:uppercase; color:var(--text-main, var(--text)); letter-spacing:0.05em;">
                            Process: ${esc(wf.name)}
                        </span>
                    </div>
                    ${wfStepsContentHtml}
                </div>
            `;
        });
        
        // 🏢 2. RENDER UNASSIGNED COMPONENT CORES UNDER STAGE
        // 🎯 THE SURGICAL DE-DUPLICATION FILTER
        // A resource qualifies for the fallback bottom tray if it belongs to this stage,
        // is NOT assigned to a local workflow sequence, and has NOT already been rendered as a global instance copy.
        const assignedResIds = new Set(stageWorkflows.flatMap(w => w.resourceIds || []));
        const unassignedResources = resources.filter(r => 
            r.stageId === stage.id && 
            !assignedResIds.has(String(r.id)) && 
            !globalsRenderedInWorkflows.has(String(r.id))
        );

        if (unassignedResources.length > 0 && (!filter || filter.startsWith('stage-'))) {
            const unassignedStepsContentHtml = unassignedResources.map(res => {
                const steps = (res.steps || []).filter(s => OL._fv.showArchived || !s.isArchived);
                totalStageStepsCount += steps.length;
                
                return (steps.length ? _fvListResHead(res) : '') + steps.map((step, idx) => 
                    OL._fvRenderListStep(step, res, idx, globalIds, resources, 0, new Set())
                ).join('');
            }).join('');

            stageWorkflowsHtml += `
                <div class="fv-list-workflow-group unassigned" style="margin-top: 12px; margin-bottom: 15px; padding-left: 10px; border-left: 2px dashed #6b7280;">
                    <div style="display:flex; align-items:center; gap:6px; margin-bottom:10px; opacity:0.5;">
                        <i data-lucide="help-circle" style="width:12px; height:12px;"></i>
                        <span style="font-size:11px; font-weight:700; text-transform:uppercase; color:var(--text-muted); letter-spacing:0.05em;">
                            Unassigned Resources
                        </span>
                    </div>
                    ${unassignedStepsContentHtml}
                </div>
            `;
        }

        if (totalStageStepsCount === 0) return '';

        return `
            <div style="display:flex; align-items:center; gap:8px; padding:4px 0;">
                <button class="fv-btn" style="padding:2px 8px; font-size:10px; opacity:0.5;" onclick="OL.addStageBetween(${si})">
                    <i data-lucide="plus" style="width:10px; height:10px;"></i> Add Stage
                </button>
                <div style="flex:1; height:1px; background:var(--line);"></div>
            </div>
            <div class="fv-list-stage" id="fv-list-stage-${stage.id}">
                <div class="fv-list-stage-header" style="display:flex; align-items:center; gap:10px; background:var(--panel-soft); padding:8px 12px; border-radius:6px;">
                    <div class="fv-list-stage-num" style="background:var(--accent); color:black; font-weight:bold; width:20px; height:20px; border-radius:4px; display:flex; align-items:center; justify-content:center; font-size:11px;">${si + 1}</div>
                    <div class="fv-list-stage-name fv-rename-target" data-fv-rename="stage" data-id="${esc(stage.id)}" title="Double-click to rename" style="font-weight:bold; font-size:14px; color:var(--text-main);">${esc(stage.name)}</div>
                    <div class="fv-list-stage-line" style="flex:1; height:1px; background:var(--line); margin:0 10px;"></div>
                    <div class="fv-list-stage-count" style="font-size:11px; color:var(--text-muted); font-weight:500;">${totalStageStepsCount} steps</div>
                    
                    <button class="fv-btn" style="padding:3px 8px; font-size:10px;"
                            onclick="document.querySelectorAll('#fv-list-stage-${stage.id} [id^=fv-substeps-]').forEach(el=>el.style.display='none');
                                     document.querySelectorAll('#fv-list-stage-${stage.id} .fv-substep-toggle').forEach(b=>b.textContent='+');">
                        Collapse
                    </button>
                    <button class="fv-btn" style="padding:3px 8px; font-size:10px;"
                            onclick="document.querySelectorAll('#fv-list-stage-${stage.id} [id^=fv-substeps-]').forEach(el=>el.style.display='block');
                                     document.querySelectorAll('#fv-list-stage-${stage.id} .fv-substep-toggle').forEach(b=>b.textContent='-');">
                        Expand
                    </button>
                </div>
                <div style="padding:5px 0 15px 0;">
                    ${stageWorkflowsHtml}
                </div>
            </div>
        `;
    }).join('');

    return `
        <div id="fv-list-wrap" onclick="OL._fvHandleCanvasClick(event)" style="padding:20px; max-height:100%; overflow-y:auto;">
            ${stagesHtml || `
                <div class="fv-loading-state" style="text-align:center; padding:100px; opacity:0.5;">
                    <i data-lucide="inbox" style="width:32px; height:32px; margin-bottom:10px;"></i>
                    <div>No stages or steps found. Assign resources to workflows to generate data fields.</div>
                </div>`}
        </div>
    `;
};

export function _fvOpenStepsList(resId) {
  OL._fv._lastInspectorResId = resId;
  const data   = OL.getCurrentProjectData();
  const res    = (data.resources||[]).find(r => String(r.id) === resId);
  if (!res) return;

  // Ensure correct panel ID in visualizer context
  const rawPanel = document.getElementById('inspector-panel');
  if (rawPanel && !document.getElementById('v2-inspector-panel')) {
      rawPanel.id = 'v2-inspector-panel';
  }
  const panel = document.getElementById('v2-inspector-panel');
  if (!panel) return;

  // Always get content RELATIVE to panel to avoid stale references
  let content = panel.querySelector('#inspector-content');
  if (!content) {
      const scrollWrap = panel.querySelector('.inspector-scroll-content');
      if (scrollWrap) {
          content = document.createElement('div');
          content.id = 'inspector-content';
          scrollWrap.innerHTML = '';
          scrollWrap.appendChild(content);
      }
  }
  if (!content) return;

  content.innerHTML = '';
    console.group('🔍 Inspector Debug');
    console.log('resId:', resId);
    console.log('res found:', !!res);
    console.log('panel el:', panel);
    console.log('panel.id:', panel?.id);
    console.log('panel has open class:', panel?.classList.contains('open'));
    console.log('panel width:', panel?.style.width);
    console.log('panel offsetWidth:', panel?.offsetWidth);
    console.log('content el:', content);
    console.log('content parent:', content?.parentElement);
    console.log('content in DOM:', document.contains(content));
    console.log('panel in DOM:', document.contains(panel));
    console.groupEnd();

  panel.classList.add('open'); if (typeof OL.fvPositionItemsDrawer === 'function') OL.fvPositionItemsDrawer();
    panel.style.width = '';
  panel.style.minWidth = '';

  const layout = document.querySelector('.three-pane-layout');
  if (layout) {
      const sidebarCollapsed = document.querySelector('.sidebar.collapsed');
      const leftCol = sidebarCollapsed ? '65px' : '240px';
      layout.style.gridTemplateColumns = `${leftCol} 1fr 380px`;
  }

  const tc     = OL._fvGetType(res.type);
  const stages = data.stages || [];
  const client = getActiveClient();

  if (!OL._fv._stepsOpen) OL._fv._stepsOpen = {};
  if (OL._fv._stepsOpen[resId] === undefined) OL._fv._stepsOpen[resId] = true;
  const stepsOpen = OL._fv._stepsOpen[resId];
  const stageName = stages.find(s => s.id === res.stageId)?.name || '';

  // ── APP SECTION ──────────────────────────────────────
  // Same rules as the resource modal: a resource whose type is tied to a function gets that function's app when it has none,
  // and an app picked by hand is never replaced (it is marked as a custom override).
  const rawType    = String(res.type || 'General');
  const typeDef    = (state.master?.resourceTypes||[])
    .find(t => t.type.toLowerCase() === rawType.toLowerCase());
  const isZap      = rawType.toLowerCase() === 'zap';
  const isLockedType = !!(typeDef?.matchedFunctionId || res.matchedFunctionId);
  const autoApp    = (!isZap && isLockedType)
    ? OL.getAppByFunction?.(rawType, res.matchedFunctionId) : null;
  if (autoApp && !res.appId) {
    res.appId = autoApp.id;
    res.appName = autoApp.name;
    OL.handleResourceSave(res.id, 'appId', autoApp.id);
    OL.handleResourceSave(res.id, 'appName', autoApp.name);
  }
  const isManualOverride = !!(res.appId && autoApp && String(res.appId) !== String(autoApp.id));

  const appSection = isZap
    ? `<div class="fvi-value muted">Multi-app automation.</div>`
    : res.appId
      ? `<div style="display:flex;align-items:center;gap:6px;">
           <div style="display:flex;align-items:center;gap:6px;flex:1;
                       padding:7px 10px;border:1px solid var(--panel-border);
                       border-radius:8px;background:var(--panel-soft);">
             <span style="font-size:12px;font-weight:500;color:var(--text-main);">
               ${esc(res.appName||'')}
             </span>
             ${isManualOverride ? '<span class="tiny accent bold" style="font-size:8px;letter-spacing:0.5px;margin-left:auto;">CUSTOM OVERRIDE</span>' : ''}
           </div>
           <button onclick="OL.handleResourceSave('${res.id}','appId',null);
                            OL.handleResourceSave('${res.id}','appName',null);"
                   title="Clear and revert"
                   style="padding:7px;border:1px solid var(--panel-border);border-radius:8px;
                          background:var(--panel);cursor:pointer;color:var(--text-muted);
                          transition:color 0.15s;">
             <i data-lucide="x" style="width:12px;height:12px;"></i>
           </button>
         </div>`
      : `<div style="position:relative;">
           <input type="text" class="fvi-input"
                  placeholder="Search apps…"
                  onfocus="OL.filterAppSearch('${res.id}',null,true,'')"
                  oninput="OL.filterAppSearch('${res.id}',null,true,this.value)">
           <div id="res-app-results" class="search-results-overlay"></div>
         </div>
         ${isLockedType && !autoApp && !isZap ? '<div class="tiny muted italic" style="margin-top:6px;">No primary tool found for this function in the registry.</div>' : ''}`;

  // the external link lives in one field, externalUrl; a link saved by the old sidebar field is carried across
  if (res.externalLink !== undefined) {
    if (!res.externalUrl && res.externalLink) res.externalUrl = res.externalLink;
    delete res.externalLink;
    OL.persist();
  }

  // resource assignees (people and roles; not for Zaps)
  const resAssignees = res.assignees || [];
  const assigneeSection = isZap ? '' : `
      <div class="fvi-section">
        <div class="fvi-label">
          <i data-lucide="users" style="width:11px;height:11px;"></i>
          Assignees
        </div>
        <div id="res-assignee-pills-${res.id}" style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px;">
          ${resAssignees.length ? resAssignees.map((a, idx) => `
            <span title="${a.type === 'role' ? esc(fvRoleTip(a)) : ''}" style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:99px;font-size:10px;font-weight:600;
                         background:var(--accent-glow);color:var(--accent);border:1px solid rgba(61,217,197,0.3);">
              <i data-lucide="${a.type === 'person' ? 'user' : 'users'}" style="width:10px;height:10px;"></i>
              ${esc(a.name)}
              <span onclick="OL.removeResourceAssignee('${res.id}', ${idx})" style="opacity:0.5;cursor:pointer;margin-left:2px;font-size:12px;line-height:1;">×</span>
            </span>`).join('') : '<div class="tiny muted italic">Unassigned</div>'}
        </div>
        <div style="position:relative;">
          <input type="text" class="fvi-input" placeholder="Search people or roles…"
                 onfocus="OL.filterResourceAssignmentSearch('${res.id}', '')"
                 oninput="OL.filterResourceAssignmentSearch('${res.id}', this.value)">
          <div id="res-assignment-results" class="search-results-overlay"></div>
        </div>
      </div>`;

  // ── STEPS LIST ───────────────────────────────────────
  const stepsList = (res.steps||[]).length > 0
    ? (res.steps).map((s, i) => {
        const assigneeBadges = (s.assignees||[]).map(a =>
          `<span class="fvi-badge fvi-badge-gray">${esc(a.name||'')}</span>`
        ).join('');
        const appBadge = s.appName
          ? `<span class="fvi-badge fvi-badge-blue">${esc(s.appName)}</span>`
          : '';
        const stepOut = (s.logic?.out || []).filter(l => l.targetId);
        const icons = [];
        if (stepOut.some(l => l.type === 'loop'))      icons.push('↺');
        if (stepOut.some(l => l.type === 'delay'))     icons.push('◷');
        if (stepOut.some(l => l.type === 'condition') || stepOut.length > 1) icons.push('◆');
        else if (stepOut.length === 1 && !icons.length) icons.push('→');
        const logicIcon = icons.map(ic =>
            `<span class="fvi-badge" style="background:var(--accent-glow);color:var(--accent);">${ic}</span>`
        ).join('');
        const hasBadges = s.appName || (s.assignees||[]).length > 0;

        return `
          <div class="fvi-step-row v2-step-item"
               draggable="true"
               ondragstart="OL.handleStepDragStart(event, '${res.id}', ${i})"
               ondragover="event.preventDefault(); event.stopPropagation(); this.classList.add('drag-over')"
               ondragleave="this.classList.remove('drag-over')"
               ondrop="this.classList.remove('drag-over'); OL.handleStepDrop(event, '${res.id}', ${i})"
               style="cursor:default;">
            <span class="drag-handle"
                  style="cursor:grab;opacity:0.2;flex-shrink:0;font-size:14px;
                         padding-right:4px;user-select:none;">⠿</span>
            <div class="fvi-step-num" style="background:${tc.color}18;color:${tc.color};">
              ${i+1}
            </div>
            <div style="flex:1;min-width:0;cursor:pointer;"
                 onclick="event.stopPropagation(); OL.openInspector('${res.id}','${s.id}')">
              <div class="fvi-step-name">${esc(s.name||'Unnamed Step')} ${typeof OL.updatedPillHtml === 'function' ? OL.updatedPillHtml(s) : ''}</div>
              ${hasBadges ? `
                <div style="display:flex;flex-wrap:wrap;gap:3px;margin-top:4px;">
                  ${appBadge}${assigneeBadges}
                </div>` : ''}
              ${typeof OL.fvPathSummary === 'function' ? OL.fvPathSummary(res, s) : ''}
            </div>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
              <i data-lucide="chevron-right"
                 style="width:11px;height:11px;color:var(--line);cursor:pointer;"
                 onclick="event.stopPropagation(); OL.openInspector('${res.id}','${s.id}')"></i>
              <button onclick="event.stopPropagation(); OL.duplicateStep('${res.id}','${s.id}')" title="Duplicate step"
                      style="border:none;background:none;cursor:pointer;color:var(--text-muted);font-size:10px;padding:0 2px;">⧉</button>
              <button onclick="event.stopPropagation(); OL.deleteStep('${res.id}','${s.id}')"
                      style="width:16px;height:16px;border:none;background:none;cursor:pointer;
                             color:var(--line);display:flex;align-items:center;justify-content:center;
                             border-radius:4px;padding:0;transition:color 0.15s;"
                      onmouseover="this.style.color='#ef4444'"
                      onmouseout="this.style.color='var(--line)'"
                      title="Delete step">
                <i data-lucide="x" style="width:10px;height:10px;pointer-events:none;"></i>
              </button>
            </div>
          </div>
        `;
      }).join('')
    : `<div style="padding:16px;text-align:center;color:var(--text-muted);
                   font-size:11px;font-style:italic;">
         No steps yet
       </div>`;

  // ── FULL PANEL ───────────────────────────────────────
  content.innerHTML = `
    <div class="fvi-panel">

      <!-- HEADER -->
      <div class="fvi-header">
        <div class="fvi-header-icon" style="background:${tc.color}18;color:${tc.color};">
          ${tc.abbr}
        </div>
        <div style="flex:1;min-width:0;">
          <textarea class="fvi-name-input"
                    onblur="OL.handleResourceSave('${res.id}','name',this.value)"
                    rows="1"
                    oninput="this.style.height='auto';this.style.height=this.scrollHeight+'px';"
          >${esc(res.name)}</textarea>
          <div class="fvi-header-meta">
            <span style="color:${tc.color};font-weight:700;">${esc(res.type||'')}</span>
            <span class="fvi-meta-sep">·</span>
            <span>${(res.steps||[]).length} step${(res.steps||[]).length!==1?'s':''}</span>
            ${stageName ? `<span class="fvi-meta-sep">·</span><span>${esc(stageName)}</span>` : ''}
          </div>
        </div>
        <button class="fvi-add-step-btn"
                onclick="event.stopPropagation(); OL._fvOpenStepCanvas('${res.id}')">
            <i data-lucide="workflow" style="width:11px;height:11px;"></i>
            Flow
        </button>
      </div>

      <!-- RESOURCE DETAILS -->
      <div class="fvi-section">
        <div class="fvi-label">
          <i data-lucide="smartphone" style="width:11px;height:11px;"></i>
          Primary Application
        </div>
        ${appSection}
      </div>

      <!-- EXTERNAL LINK (one field: externalUrl) -->
      <div class="fvi-section">
        <div class="fvi-label">
          <i data-lucide="link" style="width:11px;height:11px;"></i>
          ${isZap ? 'Zapier Link' : 'External Link'}
        </div>
        <input type="url" class="fvi-input"
               placeholder="https://…"
               value="${esc(res.externalUrl||'')}"
               onblur="if(this.value.trim() !== '${esc(res.externalUrl||'').replace(/'/g, "\\'")}') OL.handleResourceSave('${res.id}','externalUrl',this.value.trim())">
      </div>

      ${assigneeSection}

      <!-- STAGE -->
      <div class="fvi-section">
        <div class="fvi-label">
            <i data-lucide="map-pin" style="width:11px;height:11px;"></i>
            Stage & Workflow
        </div>
        ${OL.placementsEditor(res.id)}
    </div>

      <!-- CLASSIFICATION -->
      <div class="fvi-section">
        <div class="fvi-label">
          <i data-lucide="folder" style="width:11px;height:11px;"></i>
          Classification
        </div>
        <div style="display:flex;gap:6px;align-items:center;">
          <select class="fvi-select" style="flex:1;"
                  onchange="OL.handleResourceSave('${res.id}','type',this.value)">
            <option value="General" ${res.type==='General'?'selected':''}>General</option>
            ${[...new Set([...(state.master?.resourceTypes||[]).map(t => t.type), res.type].filter(t => t && t !== 'General'))].map(t =>
              `<option value="${esc(t)}"
                       ${res.type===t?'selected':''}>
                 ${esc(t)}
               </option>`
            ).join('')}
          </select>
          <button onclick="event.preventDefault(); event.stopPropagation(); OL.duplicateResourceV2('${res.id}');"
                  title="Duplicate this resource (all its steps) into the same workflow"
                  style="padding:7px 10px;border-radius:8px;font-size:11px;cursor:pointer;flex-shrink:0;border:1px solid var(--panel-border);background:var(--panel-soft);color:var(--text-dim);">
            Duplicate
          </button>
          <button onclick="event.preventDefault(); event.stopPropagation(); OL.handleResourceSave('${res.id}','isArchived',${!res.isArchived});"
                  title="${res.isArchived ? 'Unarchive' : 'Archive'}"
                  style="padding:7px;border-radius:8px;cursor:pointer;flex-shrink:0;border:1px solid var(--panel-border);background:var(--panel);color:${res.isArchived ? '#ef4444' : 'var(--text-muted)'};">
            <i data-lucide="${res.isArchived ? 'archive-restore' : 'archive'}" style="width:12px;height:12px;"></i>
          </button>
        </div>
      </div>


      <!-- DESCRIPTION -->
      <div class="fvi-section">
        <div class="fvi-label">
          <i data-lucide="file-text" style="width:11px;height:11px;"></i>
          Description
        </div>
        <textarea class="fvi-textarea"
                  placeholder="Notes…"
                  onblur="OL.handleResourceSave('${res.id}','description',this.value)"
        >${esc(res.description||'')}</textarea>
      </div>

      <!-- DIVIDER: resource details above, steps below -->
      <div style="margin:6px 14px 0;border-top:2px solid var(--panel-border);padding-top:10px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
        <span class="tiny muted bold uppercase" style="letter-spacing:0.08em;">Steps</span>
        <button class="fvi-add-step-btn" onclick="event.stopPropagation(); OL.openResourceModal('${res.id}')" title="Open the full resource: comments, history, relationships and more">
          <i data-lucide="panel-top" style="width:11px;height:11px;"></i>
          Resource details
        </button>
      </div>

      <!-- STEPS -->
      <div class="fvi-section" style="padding-bottom:0;">
        <div class="fvi-label fvi-label-row">
          <span style="display:flex;align-items:center;gap:5px;">
            <i data-lucide="list" style="width:11px;height:11px;"></i>
            Steps
          </span>
          <div style="display:flex;align-items:center;gap:6px;margin-left:auto;">
            <button class="fvi-add-step-btn"
                    onclick="event.stopPropagation(); OL.addNewStepToCard('${res.id}')">
              <i data-lucide="plus" style="width:11px;height:11px;"></i>
              Add
            </button>
            <button class="fvi-toggle-steps-btn"
                    onclick="OL._fvToggleStepsPanel('${res.id}')"
                    title="${stepsOpen ? 'Collapse steps' : 'Expand steps'}">
              <i data-lucide="${stepsOpen ? 'chevron-up' : 'chevron-down'}"
                 style="width:12px;height:12px;"></i>
            </button>
          </div>
        </div>
        <div id="fvi-steps-list-${res.id}"
             style="display:${stepsOpen ? 'block' : 'none'};">
          ${stepsList}
        </div>
      </div>

    </div>
  `;

  if (window.lucide) lucide.createIcons();

    // 2. Fix textarea height AFTER paint
  requestAnimationFrame(() => {
    const nameInput = content.querySelector('.fvi-name-input');
    if (nameInput) {
      nameInput.style.height = 'auto';
      nameInput.style.height = nameInput.scrollHeight + 'px';
    }
    if (window.lucide) lucide.createIcons();
  });
};


// ── PLACEMENTS ───────────────────────────────────────────────────────────────────────────────────────────────────
// A resource can sit in several workflows (Strategy Session: two meetings). res.placements is the list the editor works on:
//   [{ id, workflowId, stageId, label, when: { formId, tagId, value } | null }]
// workflow.resourceIds stays the source the map renders from; setPlacements keeps both in step. A resource with two or more
// workflow placements is "global" automatically (isGlobal is derived, not chosen), so the flag no longer needs its own button.
const plcId = () => 'plc-' + Math.random().toString(36).slice(2, 8);
function plcData() { return OL.getCurrentProjectData(); }
export function getPlacements(res) {
  if (Array.isArray(res.placements)) {
    // drop placements whose workflow was deleted
    const wfs = plcData().workflows || [];
    return res.placements.filter((p) => !p.workflowId || wfs.some((w) => String(w.id) === String(p.workflowId)));
  }
  const data = plcData();
  const homes = (data.workflows || []).filter((w) => (w.resourceIds || []).map(String).includes(String(res.id)));
  if (homes.length) return homes.map((w) => ({ id: plcId(), workflowId: String(w.id), stageId: String(w.stageId || ''), label: '', when: null }));
  if (res.stageId) return [{ id: plcId(), workflowId: '', stageId: String(res.stageId), label: '', when: null }];
  return [];
}
export function setPlacements(resId, list) {
  const data = plcData();
  const res = (data.resources || []).find((r) => String(r.id) === String(resId));
  if (!res) return;
  const wfs = data.workflows || [];
  let next = (list || []).map((p) => ({ id: p.id || plcId(), workflowId: String(p.workflowId || ''), stageId: String(p.stageId || ''), label: String(p.label || ''), when: p.when && p.when.formId ? p.when : null, stepGroups: p.stepGroups && typeof p.stepGroups === 'object' ? p.stepGroups : undefined }));
  // several placements must each be in a workflow, and each workflow holds the resource once
  if (next.length > 1) {
    const seen = new Set();
    next = next.filter((p) => { if (!p.workflowId) { p.stageId = ''; return true; } if (seen.has(p.workflowId)) return false; seen.add(p.workflowId); return true; });
  }
  wfs.forEach((w) => { w.resourceIds = (w.resourceIds || []).filter((x) => String(x) !== String(resId)); });
  next.forEach((p) => {
    const w = wfs.find((x) => String(x.id) === p.workflowId);
    if (w) { if (!w.resourceIds) w.resourceIds = []; w.resourceIds.push(String(resId)); if (!p.stageId) p.stageId = String(w.stageId || ''); }
  });
  res.placements = next;
  const first = next.find((p) => p.workflowId) || next[0];
  res.stageId = first ? (first.stageId || null) : null;
  res.workflowId = first && first.workflowId ? first.workflowId : null;
  res.isGlobal = next.filter((p) => p.workflowId).length > 1;
  if (!next.length) delete res.coords;
  res.isTopShelf = false;
}
function plcCommit(resId) {
  OL.persist().then(() => {
    if (typeof OL.autoAlignNodes === 'function') OL.autoAlignNodes();
    if (window.location.hash.includes('visualizer')) OL.renderVisualizer();
  });
  document.querySelectorAll(`[data-plc="${resId}"]`).forEach((el) => { el.innerHTML = placementsInner(resId); });
  if (window.lucide) lucide.createIcons();
}
function plcEdit(resId, fn) {
  const res = (plcData().resources || []).find((r) => String(r.id) === String(resId));
  if (!res) return;
  const list = getPlacements(res).map((p) => ({ ...p }));
  fn(list);
  setPlacements(resId, list);
  plcCommit(resId);
}
export function placementSet(resId, idx, value) {
  plcEdit(resId, (list) => {
    const p = list[idx]; if (!p) return;
    if (!value) { list.splice(idx, 1); return; }
    if (value.startsWith('stage:')) { p.stageId = value.slice(6); p.workflowId = ''; }
    else if (value.startsWith('wf:')) { const [, wf, st] = value.split(':'); p.workflowId = wf; p.stageId = st || ''; }
  });
}
export function placementAdd(resId) {
  plcEdit(resId, (list) => { list.push({ id: plcId(), workflowId: '', stageId: '', label: '', when: null }); });
}
export function placementRemove(resId, idx) { plcEdit(resId, (list) => { list.splice(idx, 1); }); }
export function placementLabel(resId, idx, text) {
  const res = (plcData().resources || []).find((r) => String(r.id) === String(resId)); if (!res) return;
  const list = getPlacements(res).map((p) => ({ ...p })); if (!list[idx]) return;
  list[idx].label = String(text || '').trim().slice(0, 60);
  setPlacements(resId, list); OL.persist().then(() => { if (window.location.hash.includes('visualizer')) OL.renderVisualizer(); });
}
// "chosen when": which form answer picks this placement
export function placementWhen(resId, idx, part, value) {
  plcEdit(resId, (list) => {
    const p = list[idx]; if (!p) return;
    if (part === 'form') p.when = value ? { formId: value, tagId: '', value: '' } : null;
    else if (p.when && part === 'field') p.when = { ...p.when, tagId: value, value: '' };
    else if (p.when && part === 'value') p.when = { ...p.when, value };
  });
}
function plcForms(res) {
  const all = (plcData().resources || []).filter((r) => Array.isArray(r.formFields) && r.formFields.length);
  const mine = new Set();
  (res.steps || []).forEach((s) => { (s.callouts || []).forEach((c) => c && c.libId && mine.add(String(c.libId))); (s.links || []).forEach((l) => l && l.id && mine.add(String(l.id))); });
  return all.sort((a, b) => (mine.has(String(b.id)) ? 1 : 0) - (mine.has(String(a.id)) ? 1 : 0));
}
export function placementWhenText(res, p) {
  if (!p || !p.when || !p.when.formId) return '';
  const f = (plcData().resources || []).find((r) => String(r.id) === String(p.when.formId));
  const fld = f && (f.formFields || []).find((x) => String(x.tagId) === String(p.when.tagId));
  if (!fld) return '';
  return p.when.value ? `${fld.label} = ${p.when.value}` : fld.label;
}
function placementsInner(resId) {
  const data = plcData();
  const res = (data.resources || []).find((r) => String(r.id) === String(resId));
  if (!res) return '';
  const list = getPlacements(res);
  const multi = list.length > 1;
  const stages = data.stages || [];
  const forms = plcForms(res);
  const opt = (v, text, sel) => `<option value="${esc(v)}" ${sel ? 'selected' : ''}>${text}</option>`;
  const rows = list.map((p, i) => {
    const cur = p.workflowId ? `wf:${p.workflowId}:${p.stageId}` : (p.stageId ? `stage:${p.stageId}` : '');
    const picker = `<select class="modal-input tiny" style="flex:1;min-width:0;" onchange="OL.placementSet('${res.id}',${i},this.value)">
      ${opt('', i === 0 && !multi ? '— Workbench (Unassigned) —' : '— Choose a workflow —', !cur)}
      ${stages.map((s) => {
        const wfs = (data.workflows || []).filter((w) => String(w.stageId) === String(s.id));
        return `${multi || i > 0 ? '' : opt('stage:' + s.id, esc(s.name), cur === 'stage:' + s.id)}
          ${multi || i > 0 ? `<optgroup label="${esc(s.name)}">` : ''}
          ${wfs.map((w) => opt(`wf:${w.id}:${s.id}`, `${multi || i > 0 ? '' : '&nbsp;&nbsp;↳ '}${esc(w.name)}`, cur === `wf:${w.id}:${s.id}`)).join('')}
          ${multi || i > 0 ? '</optgroup>' : ''}`;
      }).join('')}
    </select>`;
    let when = '';
    if (multi && forms.length) {
      const f = forms.find((x) => String(x.id) === String(p.when && p.when.formId));
      const fld = f && (f.formFields || []).find((x) => String(x.tagId) === String(p.when.tagId));
      const vals = fld && (fld.options || []);
      when = `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;align-items:center;">
        <span class="small muted" style="font-size:10.5px;">Chosen when</span>
        <select class="modal-input tiny" style="flex:1;min-width:120px;" onchange="OL.placementWhen('${res.id}',${i},'form',this.value)">
          ${opt('', 'Not tied to an answer', !f)}${forms.map((x) => opt(String(x.id), esc(x.name || 'Form'), f && String(f.id) === String(x.id))).join('')}
        </select>
        ${f ? `<select class="modal-input tiny" style="flex:1;min-width:120px;" onchange="OL.placementWhen('${res.id}',${i},'field',this.value)">
          ${opt('', 'Field…', !fld)}${(f.formFields || []).map((x) => opt(String(x.tagId), esc(x.label), fld && String(fld.tagId) === String(x.tagId))).join('')}
        </select>` : ''}
        ${fld ? (vals.length
          ? `<select class="modal-input tiny" style="flex:1;min-width:100px;" onchange="OL.placementWhen('${res.id}',${i},'value',this.value)">${opt('', 'is…', !p.when.value)}${vals.map((v) => opt(v, esc(v), p.when.value === v)).join('')}</select>`
          : `<input type="text" class="modal-input tiny" style="flex:1;min-width:100px;" maxlength="120" placeholder="is… (answer)" value="${esc(p.when.value || '')}" onchange="OL.placementWhen('${res.id}',${i},'value',this.value)">`) : ''}
      </div>`;
    }
    return `<div style="border:1px solid var(--panel-border);border-radius:8px;padding:8px;margin-bottom:6px;">
      <div style="display:flex;gap:6px;align-items:center;">
        ${picker}
        ${multi ? `<input type="text" class="modal-input tiny" style="width:34%;min-width:90px;" maxlength="60" placeholder="Label, e.g. Meeting 1" value="${esc(p.label || '')}" onchange="OL.placementLabel('${res.id}',${i},this.value)">` : ''}
        ${list.length > 0 && (multi || cur) ? `<button type="button" class="btn tiny" title="Remove this placement" onclick="OL.placementRemove('${res.id}',${i})">×</button>` : ''}
      </div>${when}
    </div>`;
  }).join('');
  const placeOpts = stages.map((s) => opt('stage:' + s.id, esc(s.name), false) + (data.workflows || []).filter((w) => String(w.stageId) === String(s.id)).map((w) => opt(`wf:${w.id}:${s.id}`, '&nbsp;&nbsp;↳ ' + esc(w.name), false)).join('')).join('');
  return `${rows || `<div class="small muted" style="margin-bottom:6px;">On the workbench (not placed on the map yet).</div>
    <select class="modal-input tiny" onchange="if(this.value) OL.placementPlace('${res.id}', this.value)">${opt('', '— Choose where it goes —', true)}${placeOpts}</select>`}
    ${list.length ? `<button type="button" class="btn tiny" style="margin-top:2px;" onclick="OL.placementAdd('${res.id}')">+ Add another placement</button>` : ''}
    ${multi ? `<div class="small muted" style="margin-top:6px;font-size:10.5px;">Shown on the map in each workflow, with its label. Each workflow holds it once.</div>` : ''}`;
}
// Every Zap with paths is split into named map sections: each path's first step starts a section (named from the path's rule, else the step).
// A Zap you already marked by hand is left alone, and a Zap is only looked at once (autoSplitDone), so merging a section back stays merged.
// Only the map changes; the Zap and its links are untouched. Returns how many sections it started.
export function fvAutoSplitAll(resources) {
  let made = 0, changed = false;
  (resources || []).forEach((res) => {
    if (!res || res.type !== 'Zap' || res.autoSplitDone || res.isDeleted) return;
    const all = res.steps || [];
    if (!all.length) return;
    res.autoSplitDone = true; changed = true;
    if (all.some((st) => typeof st.mapSection === 'string' && st.mapSection.trim())) return;
    const byId = new Map(all.map((st) => [String(st.id), st]));
    const rid = String(res.id); const first = String(all[0].id);
    const picks = new Map();
    all.forEach((st) => {
      const ls = ((st.logic && st.logic.out) || []).filter((l) => l && l.targetId);
      const tg = [];
      ls.forEach((l) => { const ix = OL._refSplitIdx(String(l.targetId)); if (ix < 0 || String(l.targetId).substring(0, ix) !== rid) return; const t = String(l.targetId).substring(ix + 1); if (byId.has(t) && t !== String(st.id) && !tg.some((x) => x.t === t)) tg.push({ t, rule: String(l.rule || '').trim() }); });
      if (tg.length < 2) return;
      tg.forEach(({ t, rule }) => { const ts = byId.get(t); if (t === first || ts.hideOnMap || picks.has(t)) return; picks.set(t, rule && rule.length <= 48 ? rule : String(ts.name || ts.label || 'Path').trim() || 'Path'); });
    });
    picks.forEach((name, t) => { const ts = byId.get(t); ts.mapSection = name; ts.autoSection = true; made++; });
  });
  if (changed && typeof OL.persist === 'function') OL.persist();
  return made;
}
// Place every resource that is not on the map yet next to the resources it is connected to (hand-off links, webhooks, references)
export function fvAutoPlaceAll() {
  const data = plcData();
  const resources = data.resources || [];
  if (!resources.length) throw new Error('There are no resources to place');
  const { plan, left } = planAutoPlace({ resources, placementsOf: getPlacements, refSplit: (x) => OL._refSplitIdx(x) });
  plan.forEach((p) => {
    const res = resources.find((r) => String(r.id) === String(p.resId));
    if (!res) throw new Error('Resource ' + p.resId + ' not found while placing');
    setPlacements(p.resId, [{ workflowId: p.workflowId, stageId: p.stageId, label: '', when: null }]);
    if (!(res.placements || []).length) throw new Error('Could not place ' + (res.name || p.resId));
  });
  state.ui.autoPlaceMsg = plan.length ? `Placed ${plan.length} resource${plan.length === 1 ? '' : 's'} by their links. ${left.length} could not be placed automatically.` : `Nothing new to place by links. ${left.length} resource${left.length === 1 ? ' has' : 's have'} no connection to a placed resource.`;
  return OL.persist().then(() => {
    if (typeof OL.autoAlignNodes === 'function') OL.autoAlignNodes();
    if (window.location.hash.includes('visualizer')) OL.renderVisualizer();
    if (typeof OL.renderWorkbenchItemsOnly === 'function') OL.renderWorkbenchItemsOnly();
  });
}
export function placementPlace(resId, value) {
  plcEdit(resId, (list) => { list.length = 0; list.push({ id: plcId(), workflowId: '', stageId: '', label: '', when: null }); });
  placementSet(resId, 0, value);
}
export function placementsEditor(resId) { return `<div data-plc="${esc(String(resId))}">${placementsInner(resId)}</div>`; }

export function _fvAssignStageAndWorkflow(resId, value) {
    // single-placement assignment now goes through the placements list (keeps extra placements intact)
    const res = (OL.getCurrentProjectData().resources || []).find(r => String(r.id) === String(resId));
    if (res && getPlacements(res).length) { placementSet(resId, 0, value || ''); OL._fvOpenStepsList(resId); return; }
    if (value) { placementPlace(resId, value); OL._fvOpenStepsList(resId); }
}
export function _fvAssignStageAndWorkflowLegacy(resId, value) {
    const data = OL.getCurrentProjectData();
    const res  = (data.resources || []).find(r => String(r.id) === String(resId));
    if (!res) return;

    console.group(`🎯 Re-assigning Lane Context for: ${res.name}`);
    const wasGlobal = !!res.isGlobal;

    if (!value) {
        // Option selected is Unassigned
        if (!wasGlobal) (data.workflows || []).forEach(w => { w.resourceIds = (w.resourceIds || []).filter(x => String(x) !== String(resId)); });
        res.stageId = null;
        res.workflowId = null;
        res.isGlobal = true;
        delete res.coords;
    } 
    else if (value.startsWith('stage:')) {
        // Raw Stage lane selected (not assigned to a specific workflow process track)
        const targetStageId = value.replace('stage:', '');
        if (!wasGlobal) (data.workflows || []).forEach(w => { w.resourceIds = (w.resourceIds || []).filter(x => String(x) !== String(resId)); });
        res.stageId = targetStageId;
        res.workflowId = null;
        res.isGlobal = false;
    } 
    else if (value.startsWith('wf:')) {
        // Nested Workflow Process track selected
        const [, wfId, targetStageId] = value.split(':');
        if (!wasGlobal) (data.workflows || []).forEach(w => { w.resourceIds = (w.resourceIds || []).filter(x => String(x) !== String(resId)); });
        res.stageId = targetStageId || ((data.workflows || []).find(w => String(w.id) === String(wfId)) || {}).stageId || '';
        res.workflowId = wfId;
        res.isGlobal = false;
        
        // Push the resource ID directly into the workflow structure array if missing
        const targetWf = (data.workflows || []).find(w => String(w.id) === String(wfId));
        if (targetWf) {
            if (!targetWf.resourceIds) targetWf.resourceIds = [];
            if (!targetWf.resourceIds.includes(String(resId))) {
                targetWf.resourceIds.push(String(resId));
            }
        }
    }

    console.groupEnd();

    // Persist to Firestore and snap layouts back into place safely
    OL.persist().then(() => {
        if (typeof OL.autoAlignNodes === 'function') OL.autoAlignNodes();
        if (typeof OL.syncLogicPorts === 'function') OL.syncLogicPorts();
        
        // Re-render open side views cleanly
        OL._fvOpenStepsList(resId);
    });
};

export function _fvOpenStepCanvas(resId, breadcrumb) {
    const data      = OL.getCurrentProjectData();
    const resources = data.resources || [];
    const res       = resources.find(r => String(r.id) === String(resId));
    if (!res) return;

    const tc     = OL._fvGetType(res.type);
    const steps  = res.steps || [];
    const trail  = breadcrumb || [];

    // Save scroll position
    const canvasWrap = document.getElementById('fv-canvas-wrap');
    const scrollTop  = canvasWrap?.scrollTop  || 0;
    const scrollLeft = canvasWrap?.scrollLeft || 0;

    // Build step cards top to bottom, branches to the right
    const CARD_W  = 180;
    const CARD_H  = 100;
    const GAP_X   = 80;
    const GAP_Y   = 40;
    const PAD     = 40;

    // Use _fvLayoutResource (same logic as main steps canvas) to assign row/colOffset
    const layout = OL._fvLayoutResource(res);

    // Convert layout rows → y positions using actual array order for main-path steps
    const rowY = {};
    let y = PAD;
    steps.forEach((step, idx) => {
        const li = layout[step.id];
        if (!li || li.colOffset !== 0) return; // branch — skip
        rowY[li.row] = y;
        y += CARD_H + GAP_Y;
    });

    // Build posMap: main-path steps in column 0, branches to the right
    const posMap = {};
    steps.forEach((step, idx) => {
        const li = layout[step.id] || { colOffset: 0, row: idx };
        posMap[String(step.id)] = {
            x: PAD + li.colOffset * (CARD_W + GAP_X),
            y: li.laneMode ? PAD + li.row * (CARD_H + GAP_Y) : (rowY[li.row] !== undefined ? rowY[li.row] : PAD + idx * (CARD_H + GAP_Y)),
         };
     });

    // Calculate canvas size
    const maxX = Math.max(...Object.values(posMap).map(p => p.x), 0) + CARD_W + PAD;
    const maxY = Math.max(...Object.values(posMap).map(p => p.y), 0) + CARD_H + PAD;

    // Build SVG arrows
    let svgArrows = '';
    steps.forEach(s => {
        const fromPos = posMap[String(s.id)];
        if (!fromPos) return;
        (s.logic?.out || []).filter(l => l.targetId).forEach(rule => {
            const lastH   = OL._refSplitIdx(String(rule.targetId));
            const tResId  = rule.targetId.substring(0, lastH);
            const tStepId = rule.targetId.substring(lastH + 1);
            const toPos   = posMap[tStepId];
            
            // 🎯 CONTEXT MATCH CORRECTION:
            // If the target step exists within our local posMap structure array, use it.
            // If not, we scan via tracking contexts to resolve cross-card references.
            if (!toPos) return;

            const isCross = String(tResId) !== String(resId);
            const isVertical = toPos.y > fromPos.y + CARD_H / 2;
            let x1, y1, x2, y2, pathD;
            if (isVertical) {
                // Bottom-center to top-center (vertical next-step arrow)
                x1 = fromPos.x + CARD_W / 2; y1 = fromPos.y + CARD_H;
                x2 = toPos.x   + CARD_W / 2; y2 = toPos.y;
                const mid = (y1 + y2) / 2;
                pathD = `M${x1},${y1} C${x1},${mid} ${x2},${mid} ${x2},${y2}`;
            } else {
                // Right-center to left-center (horizontal branch arrow)
                x1 = fromPos.x + CARD_W; y1 = fromPos.y + CARD_H / 2;
                x2 = toPos.x;            y2 = toPos.y   + CARD_H / 2;
                pathD = `M${x1},${y1} C${x1 + 40},${y1} ${x2 - 40},${y2} ${x2},${y2}`;
            }

            const color = isCross ? '#a78bfa' :
                rule.type === 'condition' ? '#f5b800' :
                rule.type === 'loop'      ? '#f97316' :
                rule.type === 'delay'     ? '#7c3aed' : '#3dd9c5';

            const dash = isCross ? '6,3' :
                rule.type === 'condition' ? '4,3' : 'none';

            svgArrows += `
                <path d="${pathD}"
                      fill="none" stroke="${color}" stroke-width="1.5"
                      ${dash !== 'none' ? `stroke-dasharray="${dash}"` : ''}
                      opacity="0.7"/>
                <circle cx="${x2}" cy="${y2}" r="3" fill="${color}" opacity="0.7"/>
            `;

            // Label for conditions/delays/loops
            if (rule.type && rule.type !== 'next') {
                const mx = isVertical ? x1 : (x1 + x2) / 2;
                const my = isVertical ? (y1 + y2) / 2 - 8 : (y1 + y2) / 2 - 8;
                const label = rule.type === 'condition' ? `If: ${(rule.rule||'').substring(0,20)}` :
                              rule.type === 'delay'     ? `◷ ${rule.delayValue||'?'} ${rule.delayUnit||'days'}` :
                              rule.type === 'loop'      ? `↺ ${rule.loopLimit||''}` : '';
                if (label) svgArrows += `
                    <rect x="${mx - 30}" y="${my - 8}" width="60" height="14"
                          rx="3" fill="white" opacity="0.9"/>
                    <text x="${mx}" y="${my + 2}" text-anchor="middle"
                          font-size="8" fill="${color}" font-family="inherit">
                        ${esc(label.substring(0, 18))}
                    </text>
                `;
            }
        });
    });

    // Build step cards
    const cardsHtml = steps.map(s => {
        const pos = posMap[String(s.id)];
        if (!pos) return '';

        const outRules   = (s.logic?.out || []).filter(l => l.targetId);
        const crossLinks = outRules.filter(rule => {
            const lastH  = OL._refSplitIdx(String(rule.targetId));
            const tResId = rule.targetId.substring(0, lastH);
            return String(tResId) !== String(resId);
        });

        // Ghost cards for cross-resource connections
        const ghostsHtml = crossLinks.map(rule => {
            const lastH   = OL._refSplitIdx(String(rule.targetId));
            const tResId  = rule.targetId.substring(0, lastH);
            const tStepId = rule.targetId.substring(lastH + 1);
            const tRes    = resources.find(r => String(r.id) === tResId);
            const tStep   = tRes?.steps?.find(st => String(st.id) === tStepId);
            if (!tRes || !tStep) return '';

            const ghostX = pos.x + CARD_W + GAP_X;
            const ghostY = pos.y;

            return `
                <div style="position:absolute;left:${ghostX}px;top:${ghostY}px;
                            width:${CARD_W}px;
                            background:var(--panel-soft);border:1.5px dashed #a78bfa;
                            border-radius:10px;padding:10px;
                            opacity:0.75;cursor:pointer;"
                     onclick="OL._fvOpenStepCanvas('${tResId}', ${JSON.stringify([...trail, {resId, name: res.name}])})">
                    <div style="font-size:8px;font-weight:700;text-transform:uppercase;
                                letter-spacing:0.06em;color:#a78bfa;margin-bottom:4px;">
                        ${esc(tRes.name.substring(0, 16))}
                    </div>
                    <div style="font-size:11px;font-weight:500;color:var(--text-dim);
                                line-height:1.3;">
                        ${esc(tStep.name || 'Unnamed')}
                    </div>
                    <div style="font-size:9px;color:#a78bfa;margin-top:6px;">
                        Switch context →
                    </div>
                </div>
            `;
        }).join('');

        const icons = [];
        if (outRules.some(l => l.type === 'loop'))      icons.push('↺');
        if (outRules.some(l => l.type === 'delay'))     icons.push('◷');
        if (outRules.some(l => l.type === 'condition')) icons.push('◆');

        // 🎯 UNIQUE ELEMENT REGISTRY: Match contextual id identifiers per copy on step layout canvas
        const stepContainerHtmlId = res.workflowId ? `fvi-step-${s.id}-${res.workflowId}` : `fvi-step-${s.id}`;

        return `
            ${ghostsHtml}
            <div style="position:absolute;left:${pos.x}px;top:${pos.y}px;
                        width:${CARD_W}px;
                        background:var(--panel);border:1.5px solid #e5e7eb;
                        border-radius:10px;overflow:hidden;cursor:pointer;
                        box-shadow:0 1px 3px rgba(0,0,0,0.06);
                        transition:border-color 0.15s,box-shadow 0.15s;"
                 id="${stepContainerHtmlId}"
                 onmouseover="this.style.borderColor='#3dd9c5';this.style.boxShadow='0 4px 14px rgba(61,217,197,0.2)'"
                 onmouseout="this.style.borderColor='#e5e7eb';this.style.boxShadow='0 1px 3px rgba(0,0,0,0.06)'"
                 onclick="OL.openInspector('${res.id}','${s.id}')">
                <div style="height:3px;background:${tc.color};"></div>
                <div style="padding:8px 10px;">
                    <div style="font-size:9px;font-weight:700;text-transform:uppercase;
                                letter-spacing:0.06em;color:${tc.color};margin-bottom:4px;">
                        ${tc.abbr} · ${String(steps.indexOf(s) + 1).padStart(2,'0')}
                    </div>
                    <div style="font-size:12px;font-weight:500;color:var(--text-main);
                                line-height:1.35;margin-bottom:6px;">
                        ${esc(s.name || 'Unnamed Step')}
                    </div>
                    <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                        ${s.appName ? `<span style="font-size:9px;padding:1px 5px;border-radius:99px;
                                                    background:#f5f6f8;color:var(--text-dim);">${esc(s.appName)}</span>` : ''}
                        ${icons.map(ic => `<span style="font-size:9px;padding:1px 5px;border-radius:99px;
                                                    background:var(--accent-glow);color:var(--accent);
                                                    font-weight:700;">${ic}</span>`).join('')}
                    </div>
                </div>
            </div>
        `;
    }).join('');

    // Breadcrumb trail
    const breadcrumbHtml = trail.length > 0 ? `
        <div style="position:sticky;top:0;z-index:20;background:var(--panel);
                    border-bottom:0.5px solid var(--panel-border);padding:8px 16px;
                    display:flex;align-items:center;gap:6px;font-size:11px;">
            <span onclick="OL.renderVisualizer()"
                  style="color:var(--text-muted);cursor:pointer;">
                <i data-lucide="layout-dashboard" style="width:11px;height:11px;"></i> Map
            </span>
            ${trail.map((t, i) => `
                <span style="color:var(--line);">›</span>
                <span onclick="OL._fvOpenStepCanvas('${t.resId}', ${JSON.stringify(trail.slice(0,i))})"
                      style="color:#3dd9c5;cursor:pointer;">
                    ${esc(t.name)}
                </span>
            `).join('')}
            <span style="color:var(--line);">›</span>
            <span style="color:var(--text-main);font-weight:500;">${esc(res.name)}</span>
            <button onclick="OL.renderVisualizer()"
                    class="fv-btn fv-icon" style="margin-left:auto;">
                <i data-lucide="x" style="width:12px;height:12px;"></i>
            </button>
        </div>
    ` : `
        <div style="position:sticky;top:0;z-index:20;background:var(--panel);
                    border-bottom:0.5px solid var(--panel-border);padding:8px 16px;
                    display:flex;align-items:center;gap:8px;">
            <button onclick="OL.renderVisualizer()" class="fv-btn" style="font-size:11px;">
                <i data-lucide="arrow-left" style="width:12px;height:12px;"></i> Back to map
            </button>
            <div style="width:8px;height:8px;border-radius:50%;background:${tc.color};"></div>
            <span style="font-size:13px;font-weight:500;color:var(--text-main);">${esc(res.name)}</span>
            <span style="font-size:11px;color:var(--text-muted);">${steps.length} steps</span>
            <button onclick="OL.addNewStepToCard('${res.id}')"
                    class="fv-btn" style="margin-left:auto;font-size:11px;">
                <i data-lucide="plus" style="width:12px;height:12px;"></i> Add Step
            </button>
        </div>
    `;

    // Replace main canvas content
    const mainArea = document.getElementById('mainContent');
    if (!mainArea) return;

    mainArea.innerHTML = `
        <div style="display:flex;flex-direction:column;height:100%;overflow:hidden;">
            ${breadcrumbHtml}
            <div style="flex:1;overflow:auto;position:relative;background:#f5f6f8;">
                <div style="position:relative;width:${maxX}px;height:${maxY}px;min-width:100%;min-height:100%;">
                    <svg style="position:absolute;top:0;left:0;width:100%;height:100%;
                                pointer-events:none;overflow:visible;">
                        <defs>
                            <marker id="sc-arrow" markerWidth="6" markerHeight="6"
                                    refX="5" refY="3" orient="auto">
                                <path d="M0,0 L0,6 L6,3 z" fill="#3dd9c5" opacity="0.7"/>
                            </marker>
                        </defs>
                        ${svgArrows}
                    </svg>
                    ${cardsHtml}
                </div>
            </div>
        </div>
    `;

    if (window.lucide) lucide.createIcons();
};

// Toggle steps list open/closed without full re-render
export function _fvToggleStepsPanel(resId) {
  if (!OL._fv._stepsOpen) OL._fv._stepsOpen = {};
  OL._fv._stepsOpen[resId] = !OL._fv._stepsOpen[resId];
  const isOpen = OL._fv._stepsOpen[resId];

  const list = document.getElementById(`fvi-steps-list-${resId}`);
  if (list) list.style.display = isOpen ? 'block' : 'none';

  // Update chevron
  const btn = list?.previousElementSibling?.querySelector('.fvi-toggle-steps-btn i');
  if (btn) {
    btn.setAttribute('data-lucide', isOpen ? 'chevron-up' : 'chevron-down');
    if (window.lucide) lucide.createIcons();
  }
};

// The steps that simply follow a branch's first step (each reached only from the one before it) belong to that branch, so they are listed with it.
function _fvBranchChain(first, res, depth, visited, contextWfId, globalIds, allResources) {
    const incoming = new Map();
    (res.steps || []).forEach(st => ((st.logic && st.logic.out) || []).forEach(l => { if (l.targetId) incoming.set(String(l.targetId), (incoming.get(String(l.targetId)) || 0) + 1); }));
    let html = '', cur = first; const chainSeen = new Set([`${res.id}-${first.id}`]);
    for (let guard = 0; guard < 40; guard++) {
        // the plain "next" links to steps of this Zap: links to other Zaps are shown as hand-offs on the step itself
        const outs = ((cur.logic && cur.logic.out) || []).filter(l => l.targetId && String(l.targetId).substring(0, OL._refSplitIdx(String(l.targetId))) === String(res.id));
        if (outs.length !== 1 || outs[0].type === 'loop' || outs[0].type === 'condition' || (outs[0].rule || '').trim()) break;
        const key = String(outs[0].targetId);
        const k = OL._refSplitIdx(key);
        const _shared = (incoming.get(key) || 0) > 1;   // a step several branches lead to is listed under each of them
        const nxt = (res.steps || []).find(x => String(x.id) === key.substring(k + 1));
        if (!nxt || nxt.alwaysRuns || (nxt.hideOnMap && !OL._fv.showHiddenSteps) || nxt.isArchived) break;
        if (window._fvListedKeys && !window._fvListedKeys.has(`${res.id}-${nxt.id}`)) break;   // not in this workflow's list (another section, or a catch hook merged into its post)
        const rk = contextWfId ? `${res.id}-${nxt.id}-${contextWfId}` : `${res.id}-${nxt.id}`;
        if (!_shared && window._fvRenderedStepRegistry && window._fvRenderedStepRegistry.has(rk)) break;
        if (!window._fvRenderedStepRegistry) window._fvRenderedStepRegistry = new Set();
        window._fvRenderedStepRegistry.add(rk);
        if (chainSeen.has(key)) break; chainSeen.add(key);
        html += OL._fvRenderListStep(nxt, res, res.steps.indexOf(nxt), globalIds, allResources, depth, new Set(), contextWfId);
        cur = nxt;
    }
    return html;
}

export function _fvRenderListStep(step, res, stepIdx, globalIds, allResources, depth, visited, contextWfId = null) {
    // Guard against infinite recursion and excessive depth
    if (depth > 14) return '';
    if (!visited) visited = new Set();
    
    // 🎯 UNIQUE REGISTRY KEYS FOR GLOBAL COPIES
    // We add the context ID string to the tracking key so the anti-duplication shield 
    // treats separate workflow tracks as completely independent lane instances.
    const stepKey = contextWfId ? `${res.id}-${step.id}-${contextWfId}` : `${res.id}-${step.id}`;
    if (visited.has(stepKey)) return '';
    visited.add(stepKey);

    const tc = OL._fvGetType(res.type);
    const isGlobal      = globalIds.has(String(res.id));
    const isDecision    = (step.logic?.out || []).filter(l => l.targetId).length > 1;
    const hasLoop       = (step.logic?.out || []).some(l => l.type === 'loop');
    const isConditional = isDecision || (step.logic?.out || []).some(l => l.rule?.trim());
    
    const outRules = (step.logic?.out || []).filter(l => {
        if (!l.targetId) return false;
        if (OL._fv.showArchived) return true;
        const lastH  = OL._refSplitIdx(String(l.targetId));
        const tResId = l.targetId.substring(0, lastH);
        const tRes   = allResources.find(r => String(r.id) === String(tResId));
        return !tRes?.isArchived;
    });

    const _me = window._fvTree && window._fvTree.info.get(`${res.id}-${step.id}`);   // this step's place in the flow's shape, when the list has one
    // where a rule leads
    const _tgt = (t) => { const k = OL._refSplitIdx(String(t)); const r = allResources.find(x => String(x.id) === String(t).substring(0, k)); return { res: r, step: r && (r.steps || []).find(x => String(x.id) === String(t).substring(k + 1)) }; };
    // does the branch go on to another resource (the flow carries on), or does it end here?
    const _carriesOn = (r0, s0, d0 = 0, seen = new Set()) => {
        if (!s0 || d0 > 8 || seen.has(`${r0.id}-${s0.id}`)) return false; seen.add(`${r0.id}-${s0.id}`);
        return ((s0.logic && s0.logic.out) || []).some(l => { if (!l.targetId) return false; const t = _tgt(l.targetId); if (!t.step) return false; return String(t.res.id) !== String(r0.id) || _carriesOn(t.res, t.step, d0 + 1, seen); });
    };
    // branches that end come first, the one the flow continues through comes last
    if (!_me && outRules.length > 1 && Array.isArray(step.pathOrder) && step.pathOrder.length) {
        // the order a person chose in the step's paths
        const _po = step.pathOrder; const _ix = (l) => { const n = _po.indexOf(`${l.targetId}|${l.rule || ''}`); return n < 0 ? 1e6 : n; };
        outRules.sort((x, y) => _ix(x) - _ix(y));
    } else if (!_me && outRules.length > 1) {
        // "Not ..." paths first, then branches that end, and the branch the flow continues through last
        const _isNot = (l) => /^["'\s]*(not|no)\b/i.test(String(l.rule || ''));
        const w = new Map(outRules.map(l => { const t = _tgt(l.targetId); return [l, (_isNot(l) ? 0 : 2) + (t.step && _carriesOn(t.res, t.step) ? 1 : 0)]; }));
        outRules.sort((x, y) => w.get(x) - w.get(y));
    }
    // branches that each go on to the same step meet there: it is listed once after them, not inside the first one
    let _mergeKey = '';
    if (!_me && outRules.length > 1) {
        const m = new Map();
        outRules.forEach(l => { const t = _tgt(l.targetId); const o = t.step && ((t.step.logic && t.step.logic.out) || []).filter(x => x.targetId); if (o && o.length === 1 && String(o[0].targetId) !== `${t.res.id}-${t.step.id}`) m.set(String(o[0].targetId), (m.get(String(o[0].targetId)) || 0) + 1); });
        const best = [...m.entries()].find(([, n]) => n >= 2); if (best) _mergeKey = best[0];
    }
    if (_mergeKey) { if (!window._fvMergeSkip) window._fvMergeSkip = new Map(); outRules.forEach(l => { const t = _tgt(l.targetId); const o = t.step && ((t.step.logic && t.step.logic.out) || []).filter(x => x.targetId); if (o && o.length === 1 && String(o[0].targetId) === _mergeKey) window._fvMergeSkip.set(`${t.res.id}-${t.step.id}`, _mergeKey); }); }

    // 🎯 CONTEXT-AWARE HOOK IDENTIFIERS
    const collapseId = contextWfId ? `fv-substeps-${step.id}-${contextWfId}` : `fv-substeps-${step.id}`;
    const resBadgeBg = tc.color + '18';
    
    const resBadge = `<span class="fv-list-res-badge"
        style="background:${resBadgeBg};color:${tc.color};border:1px solid ${tc.color}30;cursor:pointer;"
        onclick="event.stopPropagation();
                 document.querySelectorAll('.fv-list-item.selected').forEach(e=>e.classList.remove('selected'));
                 OL._fvOpenStepsList('${res.id}');">
        ${tc.abbr} ${esc(res.name.substring(0, 14))}
      </span>`;

    let inlineRoutingBadgesHtml = '';
    let nestedBranchesHtml = '';
    let _alwaysAfter = '';
    let hasNesting = false;
    
    const isIndentedChild = depth > 0;

    outRules.forEach(rule => {
        const lastH   = OL._refSplitIdx(String(rule.targetId));
        const tResId  = rule.targetId.substring(0, lastH);
        const tStepId = rule.targetId.substring(lastH + 1);
        const tRes    = allResources.find(r => String(r.id) === String(tResId));
        const tStep   = tRes?.steps?.find(s => String(s.id) === String(tStepId));
        if (!tRes || !tStep) return;
        if (tStep.hideOnMap && !OL._fv.showHiddenSteps) return;
        // the flow's shape (see list-tree.js): a step that is a branch of this one, comes next in line, or is listed after the branches is not repeated here
        const _tk = `${tRes.id}-${tStep.id}`;
        if (_me) {
            const _isKid = _me.kids.some(c => c.key === _tk) || _me.after.includes(_tk);
            const _tn = window._fvTree.info.get(_tk);
            if ((_isKid || (_tn && _tn.merged)) && rule.type !== 'delay' && rule.type !== 'loop') return;
        }
        if (tStep.listUnder && window._fvListedKeys && window._fvListedKeys.has(String(tStep.listUnder))) return;   // it is listed under the step chosen for it
        if (window._fvMergeSkip && window._fvMergeSkip.get(`${res.id}-${step.id}`) === String(rule.targetId)) return;   // listed once after the branches that meet there

        const nextSequentialStep = res.steps[stepIdx + 1];
        const isSubsequentLocalStep = (String(tResId) === String(res.id)) && nextSequentialStep && (String(tStepId) === String(nextSequentialStep.id));

        const isLoop  = rule.type === 'loop';
        const isDelay = rule.type === 'delay';
        const isCond  = rule.type === 'condition' || (rule.rule && rule.rule.trim().length > 0);
        
        const targetLabel = `${tRes.name.substring(0,12)} › ${tStep.name || 'Step'}`;
        
        // 🎯 TARGET CLONE COPIES IN SCROLL JUMPS
        // If the current step lives in a workflow context lane, ensure the smooth-scrolling target
        // looks for its neighboring step copy inside that exact same layout track!
        const jumpTargetHtmlId = contextWfId ? `fv-list-step-${tStepId}-${contextWfId}` : `fv-list-step-${tStepId}`;

        // a path into another section of the same Zap is a jump to that section, not nested here: each section lists its own steps
        const _inThisSection = String(tRes.id) !== String(res.id) || (window._fvListedKeys ? window._fvListedKeys.has(`${tRes.id}-${tStep.id}`) : (res.steps || []).some(x => String(x.id) === String(tStep.id) && !(x.hideOnMap && !OL._fv.showHiddenSteps)));   // only what this workflow lists is nested here   // a section keeps the other sections' steps, flagged hidden
        // a step marked "runs every time" is listed in line, never as an IF branch of its source
        if (tStep.alwaysRuns && isCond) {
            // listed in line. One in another Zap that this workflow does not list is shown right here, after the other branches, with no IF
            if (window._fvListedKeys && !window._fvListedKeys.has(`${tRes.id}-${tStep.id}`) && !(tStep.hideOnMap && !OL._fv.showHiddenSteps)) {
                hasNesting = true;
                _alwaysAfter += `<div class="fv-list-branch" style="margin-top:6px;position:relative;">${OL._fvRenderListStep(tStep, tRes, tRes.steps.indexOf(tStep), globalIds, allResources, depth + 1, new Set(visited), contextWfId)}</div>`;
            }
            return;
        }
        // 🔀 PATH A: Structural Conditional Cascading
        // a condition whose branch is the next section of this same Zap (listed right below) nests that whole section under the branch point
        const _nextSection = isCond && String(tRes.id) === String(res.id) && tRes.type === 'Zap' && window._fvListedKeys && window._fvListedKeys.has(`${tRes.id}-${tStep.id}`)
            ? mapSectionParts(tRes.steps ? tRes : res).find(pt => pt.ids.has(String(tStep.id)) && !pt.ids.has(String(step.id))) : null;
        // (in the flow's shape only a hand-off to a step this workflow does not list is shown nested here, as the step it starts)
        if (_me ? (isCond && rule._hookdir && !window._fvTree.info.has(_tk) && String(tRes.id) !== String(res.id) && !tStep.alwaysRuns) : (isCond && (_inThisSection || _nextSection))) {
            hasNesting = true;
            const ruleText = rule.rule && rule.rule.trim() ? rule.rule.trim() : 'Conditional';

            // the step this branch nests is now shown under this one, so it is not listed again on its own. (This used to register the
            // current step instead, which made every step with a conditional path skip itself and disappear from the list.)
            if (!window._fvRenderedStepRegistry) window._fvRenderedStepRegistry = new Set();
            window._fvRenderedStepRegistry.add(contextWfId ? `${tRes.id}-${tStep.id}-${contextWfId}` : `${tRes.id}-${tStep.id}`);

            nestedBranchesHtml += `
                <div class="fv-list-branch" style="margin-top: 6px; position: relative;">
                    <div class="fv-branch-label" style="color:#10b981; display:flex; align-items:center; gap:6px; font-size:11px; font-weight:700; letter-spacing:0.02em; padding-left: ${28 + (depth * 12)}px; margin-bottom: 4px;">
                        <i data-lucide="git-commit" style="width:12px; height:12px; color:#10b981;"></i> 
                        <span>IF: ${esc(ruleText.toUpperCase())}</span>
                    </div>
                    ${_nextSection
                        ? tRes.steps.filter(x => _nextSection.ids.has(String(x.id)) && !x.hideOnMap).map(x => {
                            window._fvRenderedStepRegistry.add(contextWfId ? `${tRes.id}-${x.id}-${contextWfId}` : `${tRes.id}-${x.id}`);
                            return OL._fvRenderListStep(x, tRes, tRes.steps.indexOf(x), globalIds, allResources, depth + 1, new Set(visited), contextWfId);
                        }).join('')
                        : OL._fvRenderListStep(tStep, tRes, tRes.steps.indexOf(tStep), globalIds, allResources, depth + 1, visited, contextWfId)
                          + _fvBranchChain(tStep, tRes, depth + 1, visited, contextWfId, globalIds, allResources)}
                </div>`;
        } 
        // 🔀 PATH B: Flat Inline Badge Indicators (Loops, Delays, Jumps)
        else if (isLoop || isDelay || !isSubsequentLocalStep || _me) {
            let badgeStyle = "background:rgba(255,255,255,0.03); color:var(--text-muted); border:1px solid var(--line);";
            let badgeText = `➔ Jump: ${targetLabel}`;
            let clickAction = '';

            if (!isSubsequentLocalStep) {
                clickAction = `onclick="event.stopPropagation(); const targetRow = document.getElementById('${jumpTargetHtmlId}'); if(targetRow) { targetRow.scrollIntoView({ behavior: 'smooth', block: 'center' }); document.querySelectorAll('.fv-list-item.selected').forEach(e=>e.classList.remove('selected')); targetRow.classList.add('selected'); targetRow.style.outline='2px solid var(--accent)'; setTimeout(()=>targetRow.style.outline='',1500); }"`;
            }

            if (isLoop) {
                badgeStyle = "background:rgba(245,184,0,0.06); color:#f5b800; border:1px solid rgba(245,184,0,0.2);";
                badgeText = `Loop${rule.loopLimit ? ` (${rule.loopLimit})` : ''} ➔ ${targetLabel}`;
            } else if (isDelay) {
                badgeStyle = "background:rgba(167,139,250,0.06); color:#a78bfa; border:1px solid rgba(167,139,250,0.2);";
                badgeText = `Delay: ${rule.delayValue || '?'} ${rule.delayUnit || 'days'} ➔ ${targetLabel}`;
            } else if (!isSubsequentLocalStep) {
                badgeStyle = "background:rgba(56,189,248,0.08); color:#38bdf8; border:1px solid rgba(56,189,248,0.25); cursor:pointer;";
                badgeText = `Skip To: ${targetLabel} ➔`;
            }

            if (rule.rule && rule.rule.trim() && !isCond) {
                badgeText = `[If: "${rule.rule.trim()}"] ${badgeText}`;
            }

            inlineRoutingBadgesHtml += `
                <span class="pill tiny split-jump-badge" ${clickAction} style="display:inline-flex; align-items:center; gap:4px; font-size:9px; font-weight:700; padding:2px 6px; border-radius:4px; ${badgeStyle}">
                    ${esc(badgeText)}
                </span>`;
        }
    });

    if (_me) {
        const _tr = window._fvTree;
        _me.kids.forEach(kid => {
            if (!nestsKid(_me, kid, _tr.alwaysRuns)) return;
            const seq = []; const walk = (k) => { seq.push(k); inLine(_tr.info.get(k), _tr.alwaysRuns).forEach(walk); }; walk(kid.key);
            const label = kid.cond ? `IF: ${kid.rule || 'Conditional'}` : '';
            hasNesting = true;
            nestedBranchesHtml += `<div class="fv-list-branch" style="margin-top: 6px; position: relative;">
                ${label ? `<div class="fv-branch-label" style="color:#10b981; display:flex; align-items:center; gap:6px; font-size:11px; font-weight:700; letter-spacing:0.02em; padding-left: ${28 + (depth * 12)}px; margin-bottom: 4px;"><i data-lucide="git-commit" style="width:12px; height:12px; color:#10b981;"></i><span>${esc(label.toUpperCase())}</span></div>` : ''}
                ${seq.map(k => { const n = _tr.info.get(k); return OL._fvRenderListStep(n.step, n.res, n.res.steps.indexOf(n.step), globalIds, allResources, depth + 1, new Set(), contextWfId); }).join('')}
            </div>`;
        });
    }
    nestedBranchesHtml += _alwaysAfter;
    {
        const _me = `${res.id}-${step.id}`; const _kids = [];
        allResources.forEach(r2 => (r2.steps || []).forEach(s2 => { if (s2.listUnder && String(s2.listUnder) === _me && !s2.isArchived && !(s2.hideOnMap && !OL._fv.showHiddenSteps)) _kids.push([r2, s2]); }));
        _kids.forEach(([r2, s2]) => {
            const rk = contextWfId ? `${r2.id}-${s2.id}-${contextWfId}` : `${r2.id}-${s2.id}`;
            if (window._fvRenderedStepRegistry && window._fvRenderedStepRegistry.has(rk)) return;
            if (!window._fvRenderedStepRegistry) window._fvRenderedStepRegistry = new Set();
            window._fvRenderedStepRegistry.add(rk);
            hasNesting = true;
            nestedBranchesHtml = `<div class="fv-list-branch" style="margin-top:6px;position:relative;">${OL._fvRenderListStep(s2, r2, r2.steps.indexOf(s2), globalIds, allResources, depth + 1, new Set(visited), contextWfId)}${_fvBranchChain(s2, r2, depth + 1, visited, contextWfId, globalIds, allResources)}</div>` + nestedBranchesHtml;   // steps placed under this one come first, straight after it
        });
    }
    if (_mergeKey) {
        const mt = _tgt(_mergeKey);
        if (mt.step && !(mt.step.hideOnMap && !OL._fv.showHiddenSteps) && !(window._fvRenderedStepRegistry && window._fvRenderedStepRegistry.has(contextWfId ? `${mt.res.id}-${mt.step.id}-${contextWfId}` : `${mt.res.id}-${mt.step.id}`))) {
            if (!window._fvRenderedStepRegistry) window._fvRenderedStepRegistry = new Set();
            window._fvRenderedStepRegistry.add(contextWfId ? `${mt.res.id}-${mt.step.id}-${contextWfId}` : `${mt.res.id}-${mt.step.id}`);
            hasNesting = true;
            nestedBranchesHtml += `<div class="fv-list-branch" style="margin-top:6px;position:relative;">${OL._fvRenderListStep(mt.step, mt.res, mt.res.steps.indexOf(mt.step), globalIds, allResources, depth + 1, new Set(visited), contextWfId)}</div>`;
        }
    }

    // 🛡️ THE ANTI-DUPLICATION SHIELD:
    if (!isIndentedChild && window._fvRenderedStepRegistry && window._fvRenderedStepRegistry.has(stepKey)) {
        return ''; 
    }

    const tags = [
        step.draft && typeof OL.foDraftStepBadges === 'function' ? OL.foDraftStepBadges(step) : '',
        isGlobal ? `<span class="fv-list-tag global">Global</span>` : '',
        hasLoop   ? `<span class="fv-list-tag loop">↺ Loop</span>`      : '',
        (isDecision) ? `<span class="fv-list-tag conditional">◆ Decision</span>` : '',
        (isConditional && !isDecision) ? `<span class="fv-list-tag conditional">◆ Conditional</span>` : ''
    ].filter(Boolean).join('');

    // 🎯 CONTEXT-ISOLATED INTERACTION SURFACE
    const customRowElementHtmlId = contextWfId ? `fv-list-step-${step.id}-${contextWfId}` : `fv-list-step-${step.id}`;

    return `
    <div style="margin-bottom: 4px; margin-left:${isIndentedChild ? '24px' : '0px'};">
      <div class="fv-list-row" style="${isIndentedChild ? 'border-left: 2px dashed rgba(61,217,197,0.25); padding-left: 12px;' : ''}">
        <div class="fv-tree-connector"></div>
        <div class="fv-list-item ${isDecision ? 'is-decision' : ''} ${isGlobal ? 'is-global' : ''}"
             id="${customRowElementHtmlId}"
             data-step-id="${step.id}"
             data-res-id="${res.id}"
             data-context-wf-id="${contextWfId || ''}"
             draggable="true"
             ondragstart="event.stopPropagation(); OL.handleStepDragStart(event, '${res.id}', ${res.steps.indexOf(step)})"
             ondragover="event.preventDefault(); event.stopPropagation(); this.classList.add('drag-over')"
             ondragleave="this.classList.remove('drag-over')"
             ondrop="event.stopPropagation(); this.classList.remove('drag-over'); OL.handleStepDrop(event, '${res.id}', ${res.steps.indexOf(step)})"
             onclick="event.stopPropagation();
                      document.querySelectorAll('.fv-list-item.selected').forEach(e=>e.classList.remove('selected'));
                      this.classList.add('selected');
                      OL.openInspector('${res.id}', '${step.id}');">
          <span class="drag-handle" style="cursor:grab; opacity:0.25; flex-shrink:0; padding-right:4px; font-size:14px;">⠿</span>
          <div class="fv-list-type-dot" style="background:${tc.color}; margin-top:5px;"></div>
          
          <div style="display:flex; flex-direction:column; gap:1px; flex:1; min-width:0;">
              ${typeof OL.fvJumpRowsIn === 'function' ? OL.fvJumpRowsIn(step, res) : ''}
              <span class="fv-list-step-name ${isDecision ? 'decision-name' : ''}" style="font-weight:600; font-size:13px; color:var(--text-main);">${esc(step.name || 'Unnamed Step')}</span>
              ${typeof OL.updatedPillHtml === 'function' ? OL.updatedPillHtml(step, { withName: true }) : ''}
              ${inlineRoutingBadgesHtml ? `<div style="display:flex; flex-wrap:wrap; gap:4px; margin-top:4px;">${inlineRoutingBadgesHtml}</div>` : ''}
              ${typeof OL.fvJumpRowsOut === 'function' ? OL.fvJumpRowsOut(step, res) : ''}
              ${typeof OL.fvStepCalloutStrip === 'function' ? OL.fvStepCalloutStrip(step, res, 'row') : ''}
          </div>

          ${tags}
          ${typeof OL.fvFlagHtml === 'function' ? OL.fvFlagHtml(step, res) : ''}
          ${resBadge}
          ${hasNesting ? `
            <span class="fv-substep-toggle"
                      onclick="event.stopPropagation();
                               const el=document.getElementById('${collapseId}');
                               const collapsed=el.style.display==='none';
                               el.style.display=collapsed?'block':'none';
                               this.textContent=collapsed?'−':'+';
                               this.title=collapsed?'Collapse':'Expand';"
                      title="Collapse"
                      style="margin-left:auto; flex-shrink:0; width:18px; height:18px;
                             border-radius:4px; background:rgba(255,255,255,0.03); border:1px solid var(--line);
                             display:flex; align-items:center; justify-content:center;
                             font-size:11px; font-weight:700; color:var(--text-muted); cursor:pointer;
                             line-height:1;">−</span>
            ` : ''}
        </div>
      </div>
      ${hasNesting ? `<div id="${collapseId}">${nestedBranchesHtml}</div>` : ''}
    </div>
  `;
};

// ══════════════════════════════════════════════
// SHARED CONTROLS
// ══════════════════════════════════════════════

// Wraps the searched text in the step names on screen in <mark>, putting every name back first so marks never pile up.
function fvMarkSearchText(q) {
  document.querySelectorAll('[data-fv-orig]').forEach(el => { el.textContent = el.dataset.fvOrig; delete el.dataset.fvOrig; });
  if (!q) return;
  const lower = q.toLowerCase();
  document.querySelectorAll('.fv-list-step-name, .fv-step-name').forEach(el => {
    const text = el.textContent;
    if (!text.toLowerCase().includes(lower)) return;
    el.dataset.fvOrig = text;
    const frag = document.createDocumentFragment();
    let at = 0, i;
    while ((i = text.toLowerCase().indexOf(lower, at)) !== -1) {
      if (i > at) frag.appendChild(document.createTextNode(text.slice(at, i)));
      const mark = document.createElement('mark');
      mark.className = 'fv-search-hit';
      mark.textContent = text.slice(i, i + q.length);
      frag.appendChild(mark);
      at = i + q.length;
    }
    if (at < text.length) frag.appendChild(document.createTextNode(text.slice(at)));
    el.textContent = '';
    el.appendChild(frag);
  });
}

export function fvSearch(query) {
  OL._fv._searchQuery = query;
  const q   = (query || '').toLowerCase().trim();
  const nav = document.getElementById('fv-search-nav');

  // Clear every view's highlight classes: the Steps map, the Flowchart cards and the List rows.
  document.querySelectorAll('.fv-card, .fv-step-card, .fv-list-item').forEach(el => el.classList.remove('search-match','search-active','dimmed'));

  if (!q) {
    fvMarkSearchText('');
    OL._fv.searchMatches = []; OL._fv.searchIdx = -1;
    if (nav) nav.style.display = 'none';
    return;
  }

  const data = OL.getCurrentProjectData();
  const resources = (data.resources || []).filter(r => !r.isDeleted && !r.isLocked);

  let matches = [];
  if (OL._fv.layout === 'flowchart') {
    matches = resources
      .filter(r => (r.name||'').toLowerCase().includes(q) || (r.type||'').toLowerCase().includes(q))
      .map(r => ({ type: 'card', id: r.id }));
    document.querySelectorAll('.fv-card').forEach(el => {
      const hit = matches.some(m => m.id === el.dataset.resId);
      el.classList.toggle('search-match', hit);
      el.classList.toggle('dimmed', !hit);
    });
  } else {
    // Match what is drawn: every card on screen is checked once. (Checking every step in the library found steps that are not
    // on the map, so a search could stop on a hit that does not exist on screen, and each card was compared with every hit.)
    const nameOf = new Map(resources.map(r => [String(r.id), (r.name || '').toLowerCase()]));
    const seen = new Set(); const hitKeys = new Set();
    const cards = document.querySelectorAll('.fv-step-card, .fv-list-item');
    cards.forEach(el => {
      const stepId = String(el.dataset.stepId || ''); const resId = String(el.dataset.resId || '');
      const key = `${resId}|${stepId}`;
      const nameEl = el.querySelector('.fv-step-name, .fv-list-step-name');
      const hit = ((nameEl ? nameEl.textContent : '').toLowerCase().includes(q)) || (nameOf.get(resId) || '').includes(q);
      if (hit) { hitKeys.add(key); if (!seen.has(key)) { seen.add(key); matches.push({ type: 'step', id: stepId, resId }); } }
    });
    cards.forEach(el => {
      const hit = hitKeys.has(`${String(el.dataset.resId || '')}|${String(el.dataset.stepId || '')}`);
      el.classList.toggle('search-match', hit);
      el.classList.toggle('dimmed', !hit);
    });
  }

  fvMarkSearchText(q);
  OL._fv.searchMatches = matches;
  OL._fv.searchIdx = matches.length > 0 ? 0 : -1;

  if (nav) nav.style.display = matches.length ? 'flex' : 'none';
  if (matches.length) OL.fvActivateMatch();

  const count = document.getElementById('fv-match-count');
  if (count) count.textContent = matches.length ? `1/${matches.length}` : '0/0';
};

export function fvNextMatch() {
  if (!OL._fv.searchMatches?.length) return;
  OL._fv.searchIdx = (OL._fv.searchIdx + 1) % OL._fv.searchMatches.length;
  OL.fvActivateMatch();
};
export function fvPrevMatch() {
  if (!OL._fv.searchMatches?.length) return;
  OL._fv.searchIdx = (OL._fv.searchIdx - 1 + OL._fv.searchMatches.length) % OL._fv.searchMatches.length;
  OL.fvActivateMatch();
};
export function fvActivateMatch() {
  const match = OL._fv.searchMatches[OL._fv.searchIdx];
  if (!match) return;

  document.querySelectorAll('.fv-card.search-active, .fv-step-card.search-active, .fv-list-item.search-active')
    .forEach(el => el.classList.remove('search-active'));

  let sel = null;
  if (OL._fv.layout === 'flowchart') {
    sel = document.getElementById(`fv-card-${match.id}`);
  } else {
    // Steps map and List view: find the card/row by its step id (and resource), since DOM ids carry extra workflow/copy suffixes.
    const esc = (v) => (window.CSS && CSS.escape) ? CSS.escape(String(v)) : String(v).replace(/"/g, '\\"');
    sel = document.querySelector(`.fv-step-card[data-step-id="${esc(match.id)}"][data-res-id="${esc(match.resId)}"]`)
       || document.querySelector(`.fv-list-item[data-step-id="${esc(match.id)}"][data-res-id="${esc(match.resId)}"]`)
       || document.querySelector(`.fv-step-card[data-step-id="${esc(match.id)}"], .fv-list-item[data-step-id="${esc(match.id)}"]`);
  }

  if (sel) {
    sel.classList.add('search-active');
    const wrap = document.getElementById('fv-canvas-wrap');
    if (OL._fv.layout === 'steps' && wrap && sel.classList.contains('fv-step-card')) {
      // Cards are absolutely placed on a zoomed canvas: centre the card in the visible area at the current zoom.
      const z = (OL._fv && OL._fv.zoom) || 1;
      const cx = ((parseFloat(sel.style.left) || 0) + sel.offsetWidth / 2) * z;
      const cy = ((parseFloat(sel.style.top) || 0) + sel.offsetHeight / 2) * z;
      wrap.scrollTo({ left: Math.max(0, cx - wrap.clientWidth / 2), top: Math.max(0, cy - wrap.clientHeight / 2), behavior: 'smooth' });
    } else {
      sel.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    }
  } else {
    throw new Error(`Flow map search: could not find the step "${match.id}" on screen. It may be hidden by a stage or workflow filter.`);
  }
  const count = document.getElementById('fv-match-count');
  if (count) count.textContent = `${OL._fv.searchIdx + 1}/${OL._fv.searchMatches.length}`;
};
export function fvClearSearch() {
  OL._fv._searchQuery = '';
  const input = document.getElementById('fv-search');
  if (input) input.value = '';
  OL.fvSearch('');
};

export function fvToggleConnections() {
  OL._fv.showConnections = !OL._fv.showConnections;
  const data = OL.getCurrentProjectData();
  const resources = (data.resources || []).filter(r => !r.isDeleted && !r.isLocked);
  OL._fvDrawConnections(resources);
  // Re-render just the button
  const btn = document.getElementById('fv-conn-btn');
  if (btn) btn.classList.toggle('fv-active', OL._fv.showConnections);
};

export function _fvSetupZoom() {
  const wrap = document.getElementById('fv-canvas-wrap');
  if (!wrap) return;
  wrap.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    OL.fvZoom(e.deltaY > 0 ? -0.08 : 0.08);
  }, { passive: false });
};

export function fvZoom(delta) {
  OL._fv.zoom = Math.min(2, Math.max(0.3, (OL._fv.zoom || 1) + delta));
  const canvas = document.getElementById('fv-canvas');
  if (canvas) { canvas.style.transform = `scale(${OL._fv.zoom})`; canvas.style.transformOrigin = 'top left'; }
  const label = document.getElementById('fv-zoom-label');
  if (label) label.textContent = Math.round(OL._fv.zoom * 100) + '%';
};

export function handleSidebarSearch(e) {
    const val = e.target.value;
    
    // 1. Update the global state immediately
    state.ui.sidebarSearchQuery = val;
    
    // 2. ONLY render the items, do NOT call OL.renderVisualizer()
    // This prevents the map, stages, and toolbar from flashing/resetting
    OL.renderWorkbenchItemsOnly();
    
    // 3. Force focus back just in case the browser tried to blur it
    e.target.focus();
};

export function getStepIcon(step) {
    if (!step.links || step.links.length === 0) return 'circle'; // Generic dot
    
    const linked = step.links.map(l => ({
        ...l,
        res: OL.getResourceById(l.id)
    }));

    const check = (str) => {
        const s = str.toLowerCase();
        return linked.some(l => 
            l.type?.toLowerCase().includes(s) || 
            l.res?.type?.toLowerCase().includes(s) ||
            l.name?.toLowerCase().includes(s)
        );
    };

    // Return Lucide Icon Slugs
    if (check('email')) return 'mail';
    if (check('form')) return 'file-text';
    if (check('event') || check('scheduler')) return 'calendar';
    if (check('guide') || check('sop')) return 'book-open';
    if (check('signature') || check('sig-')) return 'pen-tool';
    
    if (check('zap') || check('automation')) return 'zap';
    if (check('database') || check('sheet')) return 'table-2';
    if (check('legal') || check('contract')) return 'file-signature';
    if (check('folder') || check('file')) return 'folder';
    if (check('video') || check('recording')) return 'video';
    if (check('payment') || check('invoice')) return 'banknote';

    return 'link'; 
};

export function renderWorkbenchTabs() {
    const tabs = [
        { id: 'unplaced', label: 'Unplaced', icon: 'inbox', color: '#f97316' },
        { id: 'flows', label: 'Flows', icon: 'workflow', color: 'var(--accent)' },
        { id: 'assets', label: 'Assets', icon: 'database', color: '#38bdf8' },
        { id: 'guides', label: 'Guides', icon: 'book-open', color: '#fbbf24' },
        { id: 'data', label: 'Data', icon: 'tag', color: '#a78bfa' }
    ];

    return `
        <div class="workbench-header" style="background: rgba(0,0,0,0.3); border-bottom: 1px solid var(--line);">
            <div class="workbench-tab-bar" style="display: flex;">
                ${tabs.map(t => `
                    <div class="wb-tab ${state.ui.activeWorkbenchTab === t.id ? 'active' : ''}" 
                        onclick="OL.switchWorkbenchTab('${t.id}')" 
                        style="flex:1; padding: 12px 5px; text-align:center; cursor:pointer; 
                                border-bottom: 2px solid ${state.ui.activeWorkbenchTab === t.id ? t.color : 'transparent'};
                                color: ${state.ui.activeWorkbenchTab === t.id ? t.color : 'var(--text-dim)'};
                                display: flex; flex-direction: column; align-items: center; gap: 4px;">
                        
                        <i data-lucide="${t.icon}" style="width:14px; height:14px;"></i>
                        <span style="font-size:9px; font-weight:bold;">${t.label.toUpperCase()}</span>
                    </div>
                `).join('')}
            </div>
            
            <div class="sidebar-search-wrap" style="padding: 10px; border-top: 1px solid rgba(255,255,255,0.05); display: flex; flex-direction: column; gap: 8px;">
                <input type="text" id="sidebar-search-input" 
                  placeholder="Search ${state.ui.activeWorkbenchTab}..." 
                  value="${state.ui.sidebarSearchQuery || ''}"
                  oninput="OL.handleSidebarSearch(event)"
                  autocomplete="off"
                  style="width: 100%; background: rgba(0,0,0,0.2); border: 1px solid var(--line); color: white; padding: 6px 10px; border-radius: 4px; font-size: 11px;">
                
                <button type="button" class="btn tiny" onclick="OL.fvAutoPlaceAll()"><i data-lucide="wand-2" style="width:12px;height:12px;"></i> Auto-place unplaced resources</button>
                ${state.ui.autoPlaceMsg ? `<div class="tiny muted">${esc(state.ui.autoPlaceMsg)}</div>` : ''}
                <div id="sidebar-sub-filter-container">
                    ${state.ui.activeWorkbenchTab === 'assets' ? OL.renderSidebarTypeFilter() : ''}
                </div>
            </div>
        </div>
    `;
};

if (state.v2.hideLinkedAssets === undefined) state.v2.hideLinkedAssets = false;

export function renderSidebarTypeFilter() {
    const activeTab = state.ui.activeWorkbenchTab;
    const hideLinked = state.v2.hideLinkedAssets;
    
    // 🛡️ Guard: Only show filters for Assets and Guides
    if (activeTab !== 'assets' && activeTab !== 'guides') return '';

    // Only show the type dropdown if we are on the Assets tab
    let typeDropdown = '';
    if (activeTab === 'assets') {
        const data = OL.getCurrentProjectData();
        const resources = data.resources || [];
        const types = [...new Set(resources.filter(r => !['Workflow', 'Zap', 'Email Campaign'].includes(r.type)).map(r => r.type))].filter(Boolean).sort();
        
        typeDropdown = `
            <select class="modal-input tiny" 
                    onchange="state.v2.trayTypeFilter = this.value; OL.renderWorkbenchItemsOnly();" 
                    style="margin:0; background: rgba(0,0,0,0.2); border-color: var(--line); font-size: 10px; color: white; width: 100%;">
                <option value="All">All Asset Types</option>
                ${types.map(t => `<option value="${t}" ${state.v2.trayTypeFilter === t ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
        `;
    }

    // 🏗️ The Wrapper: This now returns for both Assets AND Guides
    return `
        <div style="display: flex; flex-direction: column; gap: 8px; padding-top: 4px;">
            ${typeDropdown}
            <label style="display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; padding-left: 2px;">
                <input type="checkbox" ${hideLinked ? 'checked' : ''} 
                       onchange="state.v2.hideLinkedAssets = this.checked; OL.renderWorkbenchItemsOnly();"
                       style="width: 12px; height: 12px; cursor: pointer;">
                <span class="tiny muted" style="font-size: 9px; text-transform: uppercase; font-weight: bold; letter-spacing: 0.5px;">
                    Hide Already Linked
                </span>
            </label>
        </div>
    `;
};

// Side panel list of everything that is not on the map yet: each resource, its sections and its steps, each draggable onto a workflow
export function fvRenderUnplaced(host, resources, query) {
  const q = String(query || '').trim().toLowerCase();
  const wfAll = OL.getWorkflows() || [];
  const placedSec = (r, pt) => { const w = (r.sectionWf || {})[String(pt.startId)]; return !!(Array.isArray(w) ? w.length : w); };
  const list = resources.filter((r) => !r.archived && (r.steps || []).length && getPlacements(r).length === 0)
    .filter((r) => !q || String(r.name || '').toLowerCase().includes(q) || (r.steps || []).some((st) => String(st.name || '').toLowerCase().includes(q)));
  if (!list.length) { host.innerHTML = '<div class="tiny muted" style="padding:12px;">Every resource is on the map.</div>'; return; }
  const drag = (el, payload, wholeRes) => { el.draggable = true; el.addEventListener('dragstart', (e) => { e.stopPropagation(); if (wholeRes) { e.dataTransfer.setData('text/plain', wholeRes); } else e.dataTransfer.setData('application/fv-part', JSON.stringify(payload)); e.dataTransfer.effectAllowed = 'move'; }); };
  host.innerHTML = '';
  const open = (OL._fv._unplacedOpen = OL._fv._unplacedOpen || new Set());
  list.forEach((r) => {
    const parts = mapSectionParts(r, true); const id = String(r.id);
    const isOpen = open.has(id) || !!q;
    const box = document.createElement('div'); box.style.cssText = 'border-bottom:1px solid rgba(255,255,255,0.12);padding:8px 10px;';
    const head = document.createElement('div'); head.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:grab;font-size:12.5px;font-weight:700;color:#f1f5f9;';
    head.innerHTML = `<span data-tg style="cursor:pointer;display:inline-flex;padding:2px;" title="Show sections and steps"><i data-lucide="${isOpen ? 'chevron-down' : 'chevron-right'}" style="width:14px;height:14px;color:#cbd5e1;"></i></span><span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.name || '')}">${esc(r.name || 'Resource')}</span><span style="font-size:10.5px;font-weight:600;color:#94a3b8;">${(r.steps || []).length}</span>`;
    head.querySelector('[data-tg]').addEventListener('click', (e) => { e.stopPropagation(); if (open.has(id)) open.delete(id); else open.add(id); fvRenderUnplaced(host, resources, query); });
    drag(head, null, id); box.appendChild(head);
    if (isOpen) {
      const body = document.createElement('div'); body.style.cssText = 'margin:6px 0 2px 20px;';
      const row = (label, payload, extra) => { const d = document.createElement('div'); d.style.cssText = 'display:flex;align-items:center;gap:6px;cursor:grab;font-size:12px;line-height:1.35;padding:3px 0;color:#e2e8f0;' + (extra || ''); d.innerHTML = `<i data-lucide="grip-vertical" style="width:12px;height:12px;color:#94a3b8;flex-shrink:0;"></i><span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(label)}">${esc(label)}</span>`; drag(d, payload); return d; };
      if (parts.length > 1) parts.forEach((pt) => {
        body.appendChild(row((pt.marked ? pt.name : 'Opening section') + (placedSec(r, pt) ? ' (placed)' : ''), { kind: 'section', resId: id, id: String(pt.startId) }, 'font-weight:700;color:#5eead4;margin-top:4px;'));
        pt.members.forEach((st) => body.appendChild(row(st.name || 'Step', { kind: 'step', resId: id, id: String(st.id) }, 'margin-left:14px;')));
      });
      else (r.steps || []).forEach((st) => body.appendChild(row(st.name || 'Step', { kind: 'step', resId: id, id: String(st.id) })));
      box.appendChild(body);
    }
    host.appendChild(box);
  });
  if (window.lucide) lucide.createIcons();
}

export function renderWorkbenchItemsOnly() {
    const workbenchContents = document.getElementById('workbench-contents');
    if (!workbenchContents) return;

    const activeTab = state.ui.activeWorkbenchTab || 'flows';
    const query = (state.ui.sidebarSearchQuery || "").toLowerCase();
    const data = OL.getCurrentProjectData();
    const resources = (data.resources || []).filter(r => !r.isDeleted && !r.isLocked);

    // 🕵️ BUILD LINKED SET
    const linkedIds = new Set();
    resources.forEach(res => {
        (res.steps || []).forEach(step => {
            (step.links || []).forEach(link => linkedIds.add(String(link.id)));
            if (step.howToIds) step.howToIds.forEach(id => linkedIds.add(String(id)));
        });
    });

    if (activeTab === 'unplaced') { workbenchContents.innerHTML = ''; fvRenderUnplaced(workbenchContents, resources, query); return; }
    let items = [];
    if (activeTab === 'flows') {
        items = resources.filter(r => ['Workflow', 'Zap', 'Email Campaign'].includes(r.type) && !r.coords);
    } else if (activeTab === 'assets') {
        items = resources.filter(r => !['Workflow', 'Zap', 'Email Campaign'].includes(r.type) && !r.coords);
    } else if (activeTab === 'guides') {
        items = [...(OL.masterGuidesFor ? OL.masterGuidesFor(getActiveClient()) : (state.master.howToLibrary || [])), ...(getActiveClient()?.projectData?.localHowTo || [])];
    } else if (activeTab === 'data') {
        const client = getActiveClient();
        items = client?.projectData?.localDatapoints?.length 
            ? client.projectData.localDatapoints 
            : (state.master.datapoints || []);
    }

    if (query.trim()) {
        items = items.filter(i => (i.name || i.title || "").toLowerCase().includes(query.trim()));
    }

    workbenchContents.innerHTML = '';
    
    items.forEach(item => {
        const div = document.createElement('div');
        div.id = `wb-node-${item.id}`;
        div.className = activeTab === 'data' ? 'data-tag-draggable' : 'v2-node-card on-shelf';
        div.draggable = true;
        
        div.addEventListener('dragstart', (e) => {
            if (activeTab === 'data') {
                e.dataTransfer.setData("application/sphynx-type", "datapoint");
                e.dataTransfer.setData("application/sphynx-id", item.id);
            } else {
                e.dataTransfer.setData('text/plain', item.id);
                e.dataTransfer.effectAllowed = "move";
            }
            e.target.style.opacity = "0.5";
        });

        div.addEventListener('dragend', (e) => { e.target.style.opacity = "1"; });

        // 🎯 FIXED: Icon Resolution using 'item' instead of 'res'
        let iconName = "";
        if (activeTab === 'data') {
            iconName = item.isBundle ? "package" : "tag";
        } else {
            // Using the registry helper we updated earlier
            iconName = OL.getRegistryIcon(item.type);
        }

        div.innerHTML = `
            <div class="v2-node-header" style="pointer-events: none;">
                <div class="header-row-content" style="display:flex; align-items:center;">
                    <i data-lucide="${iconName}" style="width:14px; height:14px; margin-right:8px; color: var(--accent); flex-shrink:0;"></i>
                    <b class="res-name-text" style="font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                        ${esc(item.name || item.title)}
                    </b>
                </div>
            </div>`;
            
        workbenchContents.appendChild(div);
    });

    // 🚀 THE REPAINT TRIGGER
    if (window.lucide) {
        window.lucide.createIcons();
    }
};

export function switchWorkbenchTab(tabId) {
    // 1. Update the logical state
    state.ui.activeWorkbenchTab = tabId;
    
    // 2. 🚀 SURGICAL CSS UPDATE: Update tab highlights without a full redraw
    const tabs = document.querySelectorAll('.wb-tab');
    tabs.forEach(tab => {
        // We look for the function call inside the onclick to identify the tab
        if (tab.getAttribute('onclick').includes(`'${tabId}'`)) {
            tab.classList.add('active');
            // Force the specific styling you defined in renderWorkbenchTabs
            tab.style.color = "var(--accent)"; 
            tab.style.borderBottom = "2px solid var(--accent)";
        } else {
            tab.classList.remove('active');
            tab.style.color = "var(--text-dim)";
            tab.style.borderBottom = "2px solid transparent";
        }
    });

    // 3. Update the sidebar sub-filters (important for the Assets checkbox)
    const filterContainer = document.getElementById('sidebar-sub-filter-container');
    if (filterContainer) {
        filterContainer.innerHTML = OL.renderSidebarTypeFilter();
    }

    // 4. Refresh the list content
    OL.renderWorkbenchItemsOnly();
};


// DRAG ASSET/GUIDE
export function handleAssetDragStart(e, id, type) {
    e.dataTransfer.setData("application/sphynx-type", type); // 'asset' or 'guide'
    e.dataTransfer.setData("application/sphynx-id", id);
    e.dataTransfer.effectAllowed = "link";
};

// DRAG DATAPOINT
export function handleDataDragStart(e, id) {
    e.dataTransfer.setData("application/sphynx-type", "datapoint");
    e.dataTransfer.setData("application/sphynx-id", id);
};

// STEP DROP ZONE HANDLER (Update your existing Step HTML to include this)
// ondrop="OL.handleUniversalDropOnStep(event, '${res.id}', '${step.id}')"
export async function handleUniversalDropOnStep(e, resId, stepId) {
    e.preventDefault();
    const type = e.dataTransfer.getData("application/sphynx-type");
    const id = e.dataTransfer.getData("application/sphynx-id");

    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(resId));
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    
    if (!step) return;

    await OL.updateAndSync(() => {
        if (type === 'datapoint') {
            if (!step.datapoints) step.datapoints = [];
            const pools = [...(OL.dataPool ? OL.dataPool() : []), ...(state.master.datapoints || [])];
            const dp = pools.find(d => String(d.id) === String(id));
            if (!dp) { console.warn('Data tag not found:', id); return; }
            
            if (dp.isBundle) {
                // Expand bundle and add all children
                dp.childIds.forEach(childId => {
                    const child = pools.find(c => String(c.id) === String(childId));
                    if (child && !step.datapoints.some(existing => existing.id === child.id)) {
                        step.datapoints.push(child);
                    }
                });
            } else {
                if (!step.datapoints.some(existing => existing.id === id)) {
                    step.datapoints.push(dp);
                }
            }
            console.log(`🏷️ Mapped data to step: ${step.name}`);
        }
    });

    OL.renderVisualizer();
    // the step editor is still open beside the map: redraw it so the new tag shows in its list
    if (document.querySelector('.inspector-scroll-content') && typeof OL._fvRefreshInspector === 'function') {
        requestAnimationFrame(() => requestAnimationFrame(() => OL._fvRefreshInspector(resId, stepId)));
    }
};

// Make a data tag from the flow map. With a step (resId + stepId) the new tag is also mapped to that step.
// Goes into the same list the Data screen shows (dataPool): the shared list in the vault, this project's own list in a project.
export async function fvCreateDataTag(name, resId = null, stepId = null) {
    const clean = String(name || '').trim();
    if (!clean) return null;
    const pool = OL.dataPool ? OL.dataPool(true) : null;
    if (!pool) return null;
    let tag = pool.find(d => !d.isBundle && String(d.name || '').toLowerCase() === clean.toLowerCase());
    if (!tag) {
        tag = { id: 'dp-' + Date.now(), name: clean, key: `{${clean.replace(/\s+/g, '').toLowerCase()}}`, isBundle: false, childIds: null, category: 'General' };
        pool.push(tag);
    }
    await OL.updateAndSync(() => {
        const data = OL.getCurrentProjectData();
        const step = resId && stepId ? (data.resources || []).find(r => String(r.id) === String(resId))?.steps?.find(x => String(x.id) === String(stepId)) : null;
        if (step) {
            if (!step.datapoints) step.datapoints = [];
            if (!step.datapoints.some(d => String(d.id) === String(tag.id))) step.datapoints.push(tag);
        }
    });
    if (OL._fv && OL._fv._wbTab === 'data') OL._fvFilterWb('data');
    OL.renderVisualizer();
    if (resId && stepId && document.querySelector('.inspector-scroll-content') && typeof OL._fvRefreshInspector === 'function') {
        requestAnimationFrame(() => requestAnimationFrame(() => OL._fvRefreshInspector(resId, stepId)));
    }
    return tag;
};

export function renderTrayContent(isVault, query = "", typeFilter = "All") {
};

document.addEventListener('mousedown', function(e) {
    const badge = e.target.closest('.action-duplicate');
    if (badge) {
        // 🛑 KILL THE EVENT IMMEDIATELY
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        const resId = badge.getAttribute('data-id');
        console.log("🚀 Manual Intercept: Duplicating", resId);
        
        // Trigger the duplicate function
        OL.duplicateResourceV2(resId);
    }
}, true); // The 'true' is critical: it uses 'Capture' phase to catch the click first

// Global to track the dragged index
state.draggingStepIdx = null;

// "Edit on flow map" in a resource's modal leaves a note (which resource, how far the page was scrolled). However the map is left,
// the page it came from is drawn again and the modal is opened on top of it. The page is redrawn more than once by the route, so
// this keeps checking for a few seconds and reopens the modal whenever it is not showing, once the page has stopped changing.
let _fvReturning = false;
const PENDING_KEY = 'ol_pending_reopen';
export function _fvReturnToResource() {
    // move the note into a pending record that survives a full page reload (the fallback redraw of a page can reload it)
    const resNote = sessionStorage.getItem('map_return_resource');
    if (resNote) {
        sessionStorage.setItem(PENDING_KEY, JSON.stringify({
            resId: resNote, at: Date.now(),
            scroll: Number(sessionStorage.getItem('map_return_scroll') || 0),
            winScroll: Number(sessionStorage.getItem('map_return_winscroll') || 0),
        }));
        ['map_return_resource', 'map_return_scroll', 'map_return_winscroll'].forEach((k) => sessionStorage.removeItem(k));
    }
    let pending = null;
    try { pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'); } catch (e) { pending = null; }
    if (!pending || !pending.resId || Date.now() - pending.at > 60000) { sessionStorage.removeItem(PENDING_KEY); return; }
    if (_fvReturning) return;
    _fvReturning = true;

    const { resId, scroll, winScroll } = pending;
    const host = () => document.getElementById('mainContent');
    const modalShowing = () => { const l = document.getElementById('modal-layer'); return !!(l && l.style.display !== 'none' && l.innerHTML.trim()); };
    const restore = () => { const h = host(); if (h) h.scrollTop = scroll; window.scrollTo(0, winScroll); };
    const dataReady = () => { try { const pd = OL.getCurrentProjectData ? OL.getCurrentProjectData() : null; return !!pd && [...(pd.resources || []), ...(pd.localResources || [])].some((r) => String(r.id) === String(resId)); } catch (e) { return false; } };
    let lastChange = Date.now();
    let opened = 0;
    let shownSince = 0;
    const startedAt = Date.now();
    let observer = null;
    if (typeof MutationObserver === 'function' && host()) {
        observer = new MutationObserver(() => { lastChange = Date.now(); });
        observer.observe(host(), { childList: true, subtree: true });
    }
    const finish = (why) => {
        clearInterval(timer);
        if (observer) observer.disconnect();
        _fvReturning = false;
        sessionStorage.removeItem(PENDING_KEY);
        console.info('[return to resource]', why);
    };
    const timer = setInterval(() => {
        const h = host();
        const onPage = !!h && h.children.length > 0 && !document.getElementById('fv-canvas-wrap') && !h.querySelector('.fv-spinner')
            && !window.location.hash.includes('visualizer');
        const settled = Date.now() - lastChange > 400;
        const ready = dataReady();
        if (onPage && settled && ready && !modalShowing() && opened < 4 && typeof OL.openResourceModal === 'function') {
            opened++; restore(); shownSince = 0;
            console.info('[return to resource] opening the modal', { resId, attempt: opened });
            OL.openResourceModal(resId);
            setTimeout(restore, 80); setTimeout(restore, 400);
            lastChange = Date.now();
        }
        if (modalShowing() && opened) { if (!shownSince) shownSince = Date.now(); else if (Date.now() - shownSince > 2500) return finish('done'); }
        else shownSince = 0;
        if (Date.now() - startedAt > 45000) finish(`gave up (page ${onPage ? 'drawn' : 'not drawn'}, settled ${settled}, data ${ready ? 'ready' : 'not ready'}, modal opened ${opened}x)`);
    }, 150);
}
window.addEventListener('hashchange', () => {
    if (!window.location.hash.includes('visualizer') && sessionStorage.getItem('map_return_resource')) OL._fvReturnToResource();
});
// a page reload in between (leaving the map can fall back to one) picks the pending reopen up again on the other side
if (sessionStorage.getItem(PENDING_KEY) && !window.location.hash.includes('visualizer')) setTimeout(() => OL._fvReturnToResource(), 0);

export function renderFocusControls() {
    let scopeBtn = document.getElementById('exit-focus-btn');
    
    // 1. If no focus, remove the button and stop
    if (!OL.focusedResourceId) {
        if (scopeBtn) scopeBtn.remove();
        return;
    }

    // 2. Determine destination text
    const savedPath = sessionStorage.getItem('map_return_path') || "/scoping-sheet";
    const destinationName = savedPath.includes('resources') ? 'Library' : 'Scope';

    // 3. Create button if it doesn't exist
    if (!scopeBtn) {
        scopeBtn = document.createElement('button');
        scopeBtn.id = 'exit-focus-btn';
        document.body.appendChild(scopeBtn);
    }

    // 4. Update Button Content & Action
    scopeBtn.innerHTML = `Back to ${destinationName}`;
    scopeBtn.style.display = 'block';
    
    scopeBtn.onclick = () => {
        const savedPath = sessionStorage.getItem('map_return_path') || "/scoping-sheet";

        // reopen the resource it was launched from (also runs on any other way of leaving the map, see below)
        OL._fvReturnToResource();

        // 1. Reset Focus State
        OL.focusedResourceId = null;
        sessionStorage.removeItem('active_resource_id');
        sessionStorage.removeItem('map_return_path');

        // 2. Nuke the Map Container (Instant)
        const mainArea = document.getElementById('mainContent');
        if (mainArea) mainArea.innerHTML = ''; 

        // 3. Update the URL (Silent)
        window.location.hash = savedPath;

        // 4. THE "INSTANT SWAP": draw the page we came from with its own render function. (The names this used to look for,
        // renderResources and showResources, do not exist, so the old code fell through to a full page reload.) If a function
        // is not found, the route change above draws the page; the page is never reloaded.
        const call = (...names) => { for (const n of names) { const f = OL[n] || window[n]; if (typeof f === 'function') { f(); return true; } } return false; };
        if (savedPath.includes('scoping-sheet')) {
            call('renderScopingSheet', 'renderScope');
        } else if (savedPath.includes('resources')) {
            call('renderResourceManager', 'renderResources', 'showResources');
        }

        scopeBtn.remove();
    };
        
    // 🛑 REMOVED: The self-calling line that was causing the crash
};

export function exitVisualFocus() {
    // 1. Clear the focus variable
    OL.focusedResourceId = null;

    // 2. Re-render the map (this removes the .node-dimmed classes)
    OL.renderVisualizer();

    // 3. Hide the focus controls
    OL.renderFocusControls();

    // 4. Optional: If you want to literally switch 'Views' back to a list
    // if (typeof OL.setView === 'function') OL.setView('scope');
};

export async function addNewResourceToCanvas() {
    const data = OL.getCurrentProjectData();
    const stages = data.stages || [];
    if (stages.length === 0) return alert("Please create a stage first.");

    // 1. Calculate Viewport Center
    const scrollWrap = document.getElementById('v2-canvas-scroll-wrap');
    const zoom = state.v2.zoom || 1;
    
    const centerX = (scrollWrap.scrollLeft + (scrollWrap.offsetWidth / 2)) / zoom;
    const centerY = (scrollWrap.scrollTop + (scrollWrap.offsetHeight / 2)) / zoom;

    // 2. Identify the target Stage (Lane) based on centerX
    let targetStage = stages[0];
    let accX = 0;
    for (let s of stages) {
        const w = s.width || 320;
        if (centerX >= accX && centerX <= accX + w) {
            targetStage = s;
            break;
        }
        accX += w;
    }

    // 3. Define Step ID and Resource ID
    const newResId = 'res-' + Date.now();
    const initialStepId = uid();

    // 4. Create the Resource Object
    const newRes = {
        id: newResId,
        name: "New Resource", // Default placeholder
        type: "General",
        stageId: targetStage.id,
        isGlobal: false,
        isExpanded: true,
        coords: { x: centerX - 140, y: centerY - 50 },
        steps: [{ 
            id: initialStepId, 
            name: "Initial Step", 
            logic: { in: [], out: [] } 
        }],
        createdDate: new Date().toISOString()
    };

    // 5. Save and Prep the UI
    await OL.updateAndSync(() => {
        data.resources.push(newRes);
        // Clear old highlights and set this as the single active match
        state.canvasMatches = [newResId];
        state.currentCanvasMatchIdx = 0;
    });

    // 6. Refresh the Canvas
    OL.renderVisualizer();
    
    // 7. SURGICAL HANDOFF: Scroll, Pulse, and Inspect
    setTimeout(() => {
        const el = document.getElementById(`v2-node-${newResId}`);
        if (el) {
            el.classList.add('search-focus');
            el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
            
            // 🚀 OPEN INSPECTOR IMMEDIATELY
            // We pass the newResId and null to open the card-level metadata inspector
            //OL.openInspector(newResId, null, 'cards');
            OL._fvOpenStepsList('${res.id}')

            // ⌨ BONUS: Auto-focus the name field in the inspector if it exists
            const nameInput = document.getElementById('modal-res-name');
            if (nameInput) {
                nameInput.select(); // Select the "New Resource" text so they can just type over it
            }
        }
    }, 150);
};

export function toggleLogicMenu(id) {
    const target = document.getElementById(`logic-menu-${id}`);
    const isAlreadyOpen = target.style.display === 'block';

    // Close all other open menus
    document.querySelectorAll('.v2-logic-menu').forEach(m => m.style.display = 'none');

    // Toggle the clicked one
    if (target) {
        target.style.display = isAlreadyOpen ? 'none' : 'block';
    }
};

export function setTraceMode(startId, direction) {
    if (!startId) {
        state.v2.activeTrace = null;
        state.v2.highlightedIds = [];
        OL.renderVisualizer();
        return;
    }

    // 🚀 THE FIX: Get the freshest data directly from the state
    const currentData = OL.getCurrentProjectData();
    const resources = currentData.resources || [];
    
    const highlighted = new Set();
    const rootId = String(startId);
    highlighted.add(rootId);

    console.log(`🚀 STARTING CRAWL: ${direction} from ${rootId}`);
    console.log(`Total resources in pool: ${resources.length}`);

    function crawl(currentId) {
        // Force string comparison for the ID
        const res = resources.find(r => String(r.id) === String(currentId));
        
        if (!res) {
            console.warn(`⚠️ Crawler lost: Could not find ${currentId} among ${resources.length} resources.`);
            // Debug: Log the first resource ID to see the format difference
            if (resources.length > 0) console.log("Sample Resource ID in data:", resources[0].id);
            return;
        }

        const steps = res.steps || [];
        steps.forEach((step, sIdx) => {
            // Check 'out' for trace-end, 'in' for trace-start
            const logicPool = (direction === 'trace-end') ? (step.logic?.out || []) : (step.logic?.in || []);
            
            logicPool.forEach(link => {
                // Determine property name based on direction
                const rawTarget = (direction === 'trace-end') ? link.targetId : link.sourceId;
                
                if (rawTarget) {
                    // Standardize ID: "local-prj-123-step_0" -> "local-prj-123"
                    const idParts = String(rawTarget).split('-');
                    if (idParts.length > 1) idParts.pop();
                    const cleanedId = idParts.join('-');

                    if (cleanedId && !highlighted.has(cleanedId)) {
                        console.log(`✅ Connection found: ${currentId} -> ${cleanedId}`);
                        highlighted.add(cleanedId);
                        crawl(cleanedId); // Recurse
                    }
                }
            });
        });
    }

    crawl(rootId);

    // Update global state
    state.v2.activeTrace = { resId: rootId, mode: direction };
    state.v2.highlightedIds = Array.from(highlighted);

    console.log("🏁 FINAL HIGHLIGHTED SET:", state.v2.highlightedIds);

    OL.renderVisualizer();
    if (OL.drawConnections) OL.drawConnections();
};

export function handleStepDragStart(e, resId, index) {
    state.draggingStepResId = resId;
    state.draggingStepIdx = index;
    e.dataTransfer.effectAllowed = 'move';

    // Fix: list view uses .fv-list-item, not .v2-step-item
    const row = e.target.closest('.fv-list-item') || e.target.closest('.v2-step-item');
    if (row) row.classList.add('is-dragging');
};

export function handleStepDragOver(e) {
    e.preventDefault(); 
    const item = e.currentTarget.closest('.v2-step-item');
    if (item && !item.classList.contains('is-dragging')) {
        item.classList.add('drag-over');
    }
};

export function handleStepDragLeave(e) {
    const item = e.currentTarget.closest('.v2-step-item');
    if (item) item.classList.remove('drag-over');
};

export async function handleStepDrop(e, targetResId, droppedOnIdx) {
    e.preventDefault();
    e.stopPropagation();
    
    document.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));

    const sourceStepResId = state.draggingStepResId;
    const draggedStepIdx = state.draggingStepIdx;
    
    let sourceResId = null;
    try {
        const resourceData = JSON.parse(e.dataTransfer.getData('application/json') || '{}');
        sourceResId = resourceData.id;
    } catch(err) {
        sourceResId = e.dataTransfer.getData('text/plain');
    }

    // --- CASE 1: INTERNAL STEP REORDER ---
    if (sourceStepResId === targetResId && draggedStepIdx !== null) {
        if (draggedStepIdx === droppedOnIdx) return;
        
        const res = OL.getResourceById(targetResId);
        if (!res || !res.steps) return;
        
        const [movedStep] = res.steps.splice(draggedStepIdx, 1);
        res.steps.splice(droppedOnIdx, 0, movedStep);
        
        await OL.persist();
    
        if (document.getElementById('active-modal-box')) {
            const stepListContainer = document.getElementById('sop-step-list');
            if (stepListContainer) {
                stepListContainer.innerHTML = window.renderSopStepList(res);
            } else {
                OL.openResourceModal(targetResId);
            }
        } else {
            // Covers both inspector and list view
            OL.renderVisualizer();
        }
        return;
    }
    // --- 🔵 CASE 2: EXTERNAL RESOURCE DROP ---
    if (sourceResId && sourceResId !== targetResId) {
        
        // 🎯 LOGIC SPLIT: Did they drop on a STEP or the HEADER?
        if (droppedOnIdx !== null) {
            // 🔗 LINK LOGIC (Dropped specifically on a step row)
            const sourceRes = OL.getResourceById(sourceResId);
            const targetRes = OL.getResourceById(targetResId);
            const step = targetRes.steps[droppedOnIdx];

            if (confirm(`Link "${sourceRes.name}" to step: "${step.name}"?`)) {
                if (!step.links) step.links = [];
                step.links.push({ id: sourceRes.id, name: sourceRes.name, type: sourceRes.type });
                await OL.persist();
                OL.renderVisualizer();
            }
        } else {
            // 🏛️ MERGE LOGIC (Dropped on the card header/empty space)
            const sourceRes = OL.getResourceById(sourceResId);
            const targetRes = OL.getResourceById(targetResId);

            if (confirm(`MERGE: Move all steps from "${sourceRes.name}" into "${targetRes.name}"?`)) {
                targetRes.steps = [...(targetRes.steps || []), ...(sourceRes.steps || [])];
                sourceRes.coords = null; // Send back to tray or delete
                await OL.persist();
                OL.renderVisualizer();
            }
        }
    }
};

export function save() {
    // 💾 Push the current master state into the browser's local cache
    localStorage.setItem('OL_FS_TEST', JSON.stringify(this.state));
    console.log("💾 State Cached");
};

export function getPartNumberHtml(res) {
    // 🎯 THE FIX: If res.originId doesn't exist (it's the Master), use its own ID
    const searchId = res.originId || res.id;
    if (!searchId) return '';

    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];

    // Filter map resources that point back to this Master/Origin
    const family = resources.filter(r => 
        String(r.originId) === String(searchId) || 
        String(r.masterRefId) === String(searchId)
    );
    
    // If it hasn't been placed on the map, don't show the badge
    if (family.length === 0) return '';

    // If we are on the map, show "1/3". If we are in the List, just show the Total "3"
    const isMapNode = !!res.originId; 

    if (isMapNode) {
        const sortedFamily = family.sort((a, b) => (a.coords?.y || 0) - (b.coords?.y || 0));
        const index = sortedFamily.findIndex(r => r.id === res.id) + 1;
        return `
            <span class="v2-card-part" 
                  onclick="event.stopPropagation(); OL.highlightFamily('${searchId}')"
                  title="Part ${index} of ${family.length}">
                ${index}/${family.length}
            </span>
        `;
    } else {
        // 🏠 List View: Just show the family total count (the "Family Number")
        return `
            <span class="v2-card-part family-badge" 
                  onclick="event.stopPropagation(); OL.highlightFamily('${res.id}')"
                  style="cursor: pointer; background: rgba(var(--accent-rgb), 0.1); border: 1px solid var(--accent); color: var(--accent);"
                  title="Total instances on map. Click to highlight.">
                ${family.length}
            </span>
        `;
    }
};

export function toggleMasterExpand(forceExpand = null) {
    const data = OL.getCurrentProjectData();
    if (!data.resources) return;

    // Determine target state: 
    // If forceExpand is provided (true/false), use it. 
    // Otherwise, toggle based on the first resource's current state.
    const currentState = data.resources[0]?.isExpanded || false;
    const newState = forceExpand !== null ? forceExpand : !currentState;

    data.resources.forEach(res => {
        res.isExpanded = newState;
    });

    // 🚀 Update and Redraw
    OL.save(data);
    OL.renderVisualizer(); // Re-renders nodes
    
    // Crucial: Redraw connections since card heights just changed!
    setTimeout(() => {
        OL.drawConnections();
    }, 50); 
};

export function closeModal() {
    window.isMatrixActive = false;
    const quickInput = document.getElementById('quick-step-input');
 
    if (quickInput && quickInput.value.trim().length > 2) {
        const resId = quickInput.getAttribute('data-res-id');
        const valToSave = quickInput.value;
        quickInput.value = "";
        console.log("💾 Auto-saving draft before close...");
        OL.commitQuickStep(resId, valToSave);
        return;
    }
 
    const layer = document.getElementById('modal-layer');
    if (layer) {
        layer.style.display = 'none';
        layer.innerHTML = '';
    }
 
    OL.isSavingStep = false;
    OL.quickAddState = {
        name: "", app: "", appId: null,
        assignee: [], links: [], target: null,
        delay: 0, note: "", rule: ""
    };
 
    const hash = window.location.hash;
 
    // 🎯 Preserve scroll position across the refresh, whichever branch below fires.
    const scrollHost = document.getElementById('mainContent');
    const savedScrollTop = scrollHost ? scrollHost.scrollTop : 0;
    const restoreScroll = () => {
        requestAnimationFrame(() => {
            const host = document.getElementById('mainContent');
            if (host) host.scrollTop = savedScrollTop;
        });
    };
 
    if (hash.includes('resources')) {
        if (typeof renderResourceManager === "function") renderResourceManager();
        restoreScroll();
    }
    else if (hash.includes('applications') || hash.includes('apps')) {
        if (typeof renderAppsGrid === "function") renderAppsGrid();
        restoreScroll();
    }
    // 🚀 THE FIX: this branch was missing entirely, so Functions-page modal
    // closes fell through to the heavy window.handleRoute() path below.
    else if (hash.includes('functions')) {
        if (typeof renderFunctionsGrid === "function") renderFunctionsGrid();
        restoreScroll();
    }
    else if (hash.includes('analyze')) {
        if (typeof renderAnalysisModule === "function") renderAnalysisModule();
        restoreScroll();
    }
    else if (hash.includes('visualizer')) {
        if (typeof OL.renderVisualizer === "function") OL.renderVisualizer();
    }
    else {
        window.handleRoute();
    }
};

export function addNewStepToCard(resId) {
    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(resId));
    const functionMappings = data.functions || {};
    
    // 🚀 1. PRE-DETERMINE THE ASSIGNEE
    let autoAssigneeObj = null; 

    if (res) {
        const rawType = typeof res.type === 'object' ? res.type.label : res.type;
        const resType = String(rawType || '').toLowerCase();
        const functionMappings = data.functions || {};

        let foundName = null;

        // 1. Determine the Name
        if (resType.includes('zap')) {
            foundName = "Zapier";
        } else if (resType.includes('scheduler') || resType.includes('scheduling')) {
            foundName = functionMappings["Scheduling"];
        } else if (resType.includes('form') || resType.includes('gathering')) {
            foundName = functionMappings["Data Gathering"];
        } else if (resType.includes('database')) {
            foundName = functionMappings["Database"];
        } else if (resType.includes('email')) {
            foundName = functionMappings["Email Marketing"];
        }

        // 2. Wrap the Name in the required Object Structure
        if (foundName) {
            autoAssigneeObj = { 
                name: String(foundName), 
                type: "app", 
                id: `auto-${Date.now()}` // Gives it a unique key for React/Lists
            };
        }
    }

    // 🚀 2. INITIALIZE STATE WITH THE AUTO-ASSIGNEE
    OL.quickAddState = { 
        name: "", 
        app: "", 
        appId: null, 
        assignee: autoAssigneeObj ? [autoAssigneeObj] : [],
        links: [], 
        target: null, 
        delay: 0, 
        note: "", 
        rule: "" 
    };

    const dockedPanel = document.getElementById('v2-inspector-panel') || document.getElementById('inspector-panel');    
    const launchedFromInspector = !!(dockedPanel && dockedPanel.classList.contains('open') && window.location.hash.includes('visualizer'));    
    OL._quickAddOrigin = launchedFromInspector ? 'inspector' : 'modal';

    const html = `
        <div id="quick-add-modal"> 
            <div class="modal-head">
                <div class="modal-title-text">Power Add Step</div>
                ${autoAssigneeObj ? `<div style="font-size:10px; color:var(--accent); margin-top:4px;">Auto-assigning to: ${autoAssigneeObj.name}</div>` : ''}
            </div>
            <div class="modal-body" style="position:relative;">
                <div id="quick-add-container">
                    <input type="text" id="quick-step-input" data-res-id="${resId}" class="modal-input" 
                           placeholder="Task Name /..."
                           autocomplete="off"
                           oninput="OL.handleQuickAddInput(event, '${resId}')"
                           onkeydown="OL.handleQuickAddKeys(event, '${resId}')"
                           style="font-size: 16px; padding: 15px; border: 2px solid var(--accent); width:100%;">
                    
                    <div id="slash-menu" class="slash-menu"></div>
                </div>
                <div id="step-preview-zone" style="margin-top:15px; display:none; background: rgba(0,0,0,0.2); border: 1px solid var(--line); padding: 15px; border-radius: 8px;"></div>
            </div>
        </div>
    `;
    openModal(html);
    setTimeout(() => document.getElementById('quick-step-input').focus(), 100);
};

export function parseStepInput(rawText) {
    // 🏷️ Mapping Synonyms to Fields
    const config = {
        assignee: ['assign', 'who', 'owner', '@'],
        delay:    ['delay', 'wait', 'after', 'pause'],
        dueDate:  ['due', 'date', 'by', 'deadline'],
        app:      ['app', 'tool', 'via', 'using'],
        note:     ['note', 'desc', 'info', 'details'],
        rule:     ['rule', 'if', 'logic', 'when']
    };

    const parts = rawText.split('/');
    const taskName = parts[0].trim();
    
    let result = {
        name: taskName || "New Step",
        appName: null,
        assigneeName: null,
        timingValue: 0,
        dueDate: null,
        notes: "",
        rule: ""
    };

    parts.slice(1).forEach(part => {
        const lowerPart = part.toLowerCase().trim();
        
        // Check which field this "shortcut" belongs to
        for (const [field, keywords] of Object.entries(config)) {
            const match = keywords.find(k => lowerPart.startsWith(k));
            if (match) {
                const content = part.substring(part.indexOf(':') + 1).trim();
                if (field === 'assignee') result.assigneeName = content;
                if (field === 'delay')    result.timingValue = parseInt(content) || 0;
                if (field === 'dueDate')  result.dueDate = content;
                if (field === 'app')      result.appName = content;
                if (field === 'note')     result.notes = content;
                if (field === 'rule')     result.rule = content;
            }
        }
    });

    return result;
};

export function handleQuickAddInput(e, resId) {
    const inputEl = e.target;
    const val = inputEl.value; 
    const menu = document.getElementById('slash-menu');
    
    // 1. Get the Apps from the REAL source
    const client = getActiveClient();
    const projectApps = client?.projectData?.localApps || [];

    // 2. Sync State Name
    OL.quickAddState.name = val;

    // 🔍 3. DYNAMIC APP SCANNING (Using localApps)
    let detectedApp = null;

    if (val.trim().length > 2) {
        projectApps.forEach(app => {
            const appName = app.name || "";
            if (!appName) return;

            const searchStr = val.toLowerCase();
            const targetApp = appName.toLowerCase();

            // Match if the typed text contains the app name
            if (searchStr.includes(targetApp)) {
                detectedApp = app;
            }
        });
    }

    if (detectedApp) {
        OL.quickAddState.app = detectedApp.name;
        OL.quickAddState.appId = detectedApp.id || null;
        console.log("✅ Sync Match Found:", detectedApp.name);
    } else {
        // Only clear if no slash command or previous detection is active
        // This prevents flickering while typing
        if (!val.includes('/app:')) {
            OL.quickAddState.app = "";
            OL.quickAddState.appId = null;
        }
    }

    // ⚡ 4. SLASH MENU LOGIC
    const lastSlashIndex = val.lastIndexOf('/');
    if (lastSlashIndex !== -1) {
        const query = val.substring(lastSlashIndex + 1);
        if (query.includes(':')) {
            const parts = query.split(':');
            const command = parts[0].toLowerCase().trim();
            const paramQuery = parts[1] ? parts[1].trim() : ""; 
            
            const subTypeMap = {
                'assign': 'team', 'who': 'team', 'app': 'apps', 'tool': 'apps'
            };
            
            const subType = subTypeMap[command];
            if (subType && typeof OL.showSubMenu === 'function') {
                OL.showSubMenu(subType, paramQuery.toLowerCase()); 
            }
        } else if (typeof OL.showSlashMenu === 'function') {
            OL.showSlashMenu(query.toLowerCase().trim(), resId);
        }
    } else if (menu) {
        menu.style.display = 'none';
    }

    // 🚀 5. THE UI REFRESH
    if (typeof OL.updateQuickAddPreview === 'function') {
        OL.updateQuickAddPreview();
    }
};

export function updateQuickAddPreview() {
    const preview = document.getElementById('step-preview-zone');
    if (!preview) return;

    const state = OL.quickAddState;
    const data = OL.getCurrentProjectData();
    
    // 🔍 Find the actual app object to get its icon
    const appObj = (data.apps || []).find(a => a.name === state.app || a.id === state.appId);
    const iconHtml = appObj?.icon ? `<img src="${appObj.icon}" style="width:16px; height:16px; margin-right:8px;">` : '<i data-lucide="wrench" style="width:16px;height:16px;display:inline-block;vertical-align:middle;"></i>';

    if (state.name || state.app || state.assignee.length > 0) {
        preview.style.display = 'block';
        
        // Build the Preview HTML
        preview.innerHTML = `
            <div style="display:flex; align-items:center; gap:10px;">
                <div style="flex-shrink:0;">${iconHtml}</div>
                <div style="flex-grow:1;">
                    <div style="font-weight:bold; color:white;">${state.name || 'Untitled Task'}</div>
                    <div style="font-size:11px; color:var(--text-dim);">
                        App: <span style="color:var(--accent);">${state.app || 'Auto'}</span> | 
                        Who: <span style="color:var(--accent);">${state.assignee.map(a => a.name).join(', ') || 'Unassigned'}</span>
                    </div>
                </div>
            </div>
        `;
    } else {
        preview.style.display = 'none';
    }
};

export function showSlashMenu(query, resId) {
    const menu = document.getElementById('slash-menu');
    const options = [
        { label: 'Assignee', key: 'Assign:', icon: 'user', sub: 'team' },
        { label: 'Application', key: 'App:', icon: 'monitor', sub: 'apps' },
        { label: 'Delay', key: 'Delay:', icon: 'timer', sub: null },
        { label: 'Note', key: 'Note:', icon: 'pencil', sub: null },
        { label: 'Due Date', key: 'Due:', icon: 'calendar', sub: 'due' }, // ✨ New Option
        { label: 'Rules', key: 'Rule:', icon: 'λ', sub: 'logic' },
        { label: 'Link Assets', key: 'Link:', icon: 'link', sub: 'links' },
        { label: 'Target Resource', key: 'Target:', icon: 'target', sub: 'target' }
    ];

    const filtered = options.filter(o => o.label.toLowerCase().includes(query.toLowerCase()));
    
    if (filtered.length > 0) {
        menu.innerHTML = filtered.map((o, i) => `
            <div class="slash-option ${i === 0 ? 'selected' : ''}" 
                 data-label="${o.key}" 
                 data-sub="${o.sub || ''}"
                 onmousedown="event.preventDefault(); OL.selectMenuOption('${o.key}', '${o.sub || ''}')">
                <span><i data-lucide="${o.icon}" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> ${o.label}</span>
            </div>
        `).join('');
        menu.style.display = 'block';
    } else {
        menu.style.display = 'none';
    }
};

export function insertCommand(key, subType) {
    const input = document.getElementById('quick-step-input');
    if (!input) return;

    const val = input.value;
    const lastSlash = val.lastIndexOf('/');
    
    // Insert the command (e.g., /App:)
    input.value = val.substring(0, lastSlash + 1) + key + " ";
    
    // Hide the level-1 menu
    document.getElementById('slash-menu').style.display = 'none';
    input.focus();

    // 🚀 FORCE RE-SCAN: This triggers handleQuickAddInput again immediately
    const inputEvent = new Event('input', { bubbles: true });
    input.dispatchEvent(inputEvent);
};

export function handleQuickAddKeys(e, resId) {
    const menu = document.getElementById('slash-menu');
    const isMenuVisible = menu && menu.style.display === 'block';
    const input = e.target;
    
    if (isMenuVisible) {
        const options = menu.querySelectorAll('.slash-option');
        if (options.length === 0) return; // Nothing to select

        let activeIdx = Array.from(options).findIndex(opt => opt.classList.contains('selected'));

        if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            e.stopImmediatePropagation(); // Stop modal from saving
            
            // Default to first option if none highlighted
            const selectedIdx = activeIdx >= 0 ? activeIdx : 0;
            const selectedEl = options[selectedIdx];

            if (selectedEl) {
                // 🕵️ Instead of firing the mouse event, we look at the data we stored
                const label = selectedEl.getAttribute('data-label');
                const sub = selectedEl.getAttribute('data-sub');
                OL.selectMenuOption(label, sub);
            }
            return false;
        }

        // 1. Navigation
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopImmediatePropagation();
            
            if (activeIdx >= 0) options[activeIdx].classList.remove('selected');
            
            if (e.key === 'ArrowDown') activeIdx = (activeIdx + 1) % options.length;
            else activeIdx = (activeIdx - 1 + options.length) % options.length;
            
            options[activeIdx].classList.add('selected');
            options[activeIdx].scrollIntoView({ block: 'nearest' });
            return false;
        }

        // 2. 🎯 THE FIX: Enter / Tab / Right Arrow
        if (e.key === 'Enter' || e.key === 'Tab' || e.key === 'ArrowRight') {
            e.preventDefault();
            e.stopImmediatePropagation();
            
            // If nothing is highlighted, grab the first available option
            const selected = (activeIdx >= 0) ? options[activeIdx] : options[0];
            
            if (selected) {
                // Trigger the mousedown logic
                selected.onmousedown(); 
            }
            return false;
        }

        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            menu.style.display = 'none';
            return false;
        }
    }

    // 🏁 3. Standard Step Commit (Only if menu is hidden)
    if (e.key === 'Enter' && !e.shiftKey) {
        const val = input.value;
        const lastSlash = val.lastIndexOf('/');

        if (lastSlash !== -1) {
            const cmdPart = val.substring(lastSlash + 1);
            if (cmdPart.includes(':')) {
                // We are mid-command! 
                e.preventDefault();
                e.stopImmediatePropagation();

                const parts = cmdPart.split(':');
                const cmd = parts[0].toLowerCase().trim();
                const content = parts.slice(1).join(':').trim(); // Join in case they typed colons in a note

                if (content.length > 0) {
                    // 💾 Save to state (Mapping synonyms)
                    if (cmd === 'delay' || cmd === 'wait') OL.quickAddState.delay = content;
                    if (cmd === 'note' || cmd === 'desc' || cmd === 'description') OL.quickAddState.note = content;
                    if (cmd === 'due' || cmd === 'date') OL.quickAddState.due = content;
                    if (cmd === 'rule' || cmd === 'if') OL.quickAddState.rule = content;
                    
                    // 🧹 Clear the command from input, keep the base task name
                    input.value = val.substring(0, lastSlash).trim() + " ";
                    
                    // 🔄 FORCE REFRESH PREVIEW
                    OL.updateStepPreview(input.value);
                    return false;
                }
            }
        }
        
        // Final Save Step (Only if no slash command was found above)
        OL.commitQuickStep(resId);
    }
};

export function updateStepPreview(val) {
    const previewZone = document.getElementById('step-preview-zone');
    if (!previewZone) return;

    const taskName = (val || "").split('/')[0].trim();
    const s = OL.quickAddState;

    // 1. Check if we have anything to show
    const hasData = taskName || s.app || s.assignee || s.delay || s.note || s.rule || s.due;
    
    if (!hasData) {
        previewZone.style.display = 'none';
        return;
    }

    previewZone.style.display = 'block';
    previewZone.innerHTML = `
        <div style="display: flex; flex-direction: column; gap: 8px;">
            <div style="font-size: 13px; color: var(--accent); font-weight: bold; border-bottom: 1px solid rgba(255,255,255,0.1); padding-bottom: 5px;">
                ${taskName || '<span style="opacity:0.5">Untitled Action...</span>'}
            </div>
            
            <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                ${s.app ? `<span class="pill status-primary">${s.app}</span>` : ''}
                ${(s.assignee || []).map(a => `
                    <span class="pill vault-gold" style="font-size: 10px;">${a.name}</span> `).join('')}
                ${s.delay ? `<span class="pill">${s.delay}</span>` : ''}
                ${s.due ? `<span class="pill" style="border: 1px solid #ff4757; color: #ff4757;">${s.due}</span>` : ''}
                ${s.rule ? `<span class="pill" style="border: 1px solid var(--warning); color: var(--warning);">λ ${s.rule}</span>` : ''}
            </div>

            ${s.note ? `
                <div style="font-size: 11px; background: rgba(255,255,255,0.05); padding: 8px; border-radius: 4px; color: #000; font-style: italic; border-left: 2px solid var(--accent);">
                    " ${s.note} "
                </div>
            ` : ''}
        </div>
    `;
};

export function showSubMenu(subType, filterQuery = "") {
    const menu = document.getElementById('slash-menu');
    if (!menu) return;

    const q = (filterQuery || "").toLowerCase().trim();
    let menuHtml = "";

    // 1. SELECT DATA BASED ON TYPE
    switch (subType) {
        case 'team':
            const matches = OL.getFilteredAssigneeOptions(q);
            menuHtml = `<div class="search-category-label">Assign to... (Multi-select)</div>`;
            menuHtml += `
                <div class="slash-option exit-option" style="border-bottom: 1px solid var(--line); color: var(--accent); font-weight:bold;" 
                     onmousedown="event.preventDefault(); OL.exitSubMenu()">
                    <span>Done Selecting</span>
                </div>
            `;
            menuHtml += matches.map((item) => {
                const isSelected = (OL.quickAddState.assignee || []).some(a => a.id === item.id);
                return `
                    <div class="slash-option ${isSelected ? 'active' : ''}" 
                         onmousedown="event.preventDefault(); OL.selectMultiAssignee('${item.id}', '${esc(item.name)}', '${item.type}')">
                        <span><i data-lucide="${item.icon}" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> ${esc(item.name)}</span>
                        ${isSelected ? '<span class="tiny" style="margin-left:auto;"><i data-lucide="circle-check" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></span>' : ''}
                    </div>
                `;
            }).join('');
            break;

        case 'due':
            const dueOptions = [
                { label: 'Same Day', icon: 'zap' },
                { label: '+1 Day', icon: 'sunrise' },
                { label: '+2 Days', icon: 'calendar' },
                { label: '+1 Week', icon: 'calendar-range' },
                { label: 'Immediate', icon: 'rocket' }
            ];
            menuHtml = `<div class="search-category-label">Select Due Offset...</div>`;
            menuHtml += dueOptions.filter(o => o.label.toLowerCase().includes(q)).map(o => `
                <div class="slash-option" onmousedown="event.preventDefault(); OL.selectMenuOption('${o.label}')">
                    <span><i data-lucide="${o.icon}" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> ${o.label}</span>
                </div>
            `).join('');
            break;

        case 'apps':
            const client = getActiveClient();
            const apps = (client?.projectData?.localApps || []).filter(a => a.name.toLowerCase().includes(q));
            menuHtml = `<div class="search-category-label">Select Application...</div>`;
            menuHtml += apps.map(a => `
                <div class="slash-option" onmousedown="event.preventDefault(); OL.selectMenuOption('${esc(a.name)}', null, '${a.id}')">
                    <span>${esc(a.name)}</span>
                </div>
            `).join('');
            break;

        case 'logic':
            const logicOptions = [
                { label: 'If Approved', icon: 'λ' }, 
                { label: 'If Rejected', icon: 'λ' }, 
                { label: 'On Success', icon: 'λ' }
            ];
            menuHtml = `<div class="search-category-label">Select Logic Rule...</div>`;
            menuHtml += logicOptions.filter(o => o.label.toLowerCase().includes(q)).map(o => `
                <div class="slash-option" onmousedown="event.preventDefault(); OL.selectMenuOption('${o.label}')">
                    <span><i data-lucide="${o.icon}" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> ${o.label}</span>
                </div>
            `).join('');
            break;
        
        // Inside OL.showSubMenu switch statement:

        case 'links': // 📖 Guides & Assets
            const clientData = getActiveClient();
            const allRes = [...(state.master.resources || []), ...(clientData?.projectData?.localResources || [])];
            const allSOPs = [...(OL.masterGuidesFor ? OL.masterGuidesFor(clientData) : (state.master.howToLibrary || [])), ...(clientData?.projectData?.localHowTo || [])];
            
            // Combine and filter
            const linkMatches = [...allRes, ...allSOPs].filter(item => item.name.toLowerCase().includes(q));

            menuHtml = `<div class="search-category-label">Link Assets/SOPs (Multi)</div>`;
            menuHtml += linkMatches.map(item => {
                const isSelected = (OL.quickAddState.links || []).some(l => l.id === item.id);
                const icon = item.type === 'SOP' || item.content !== undefined ? 'book-open' : 'monitor';
                return `
                    <div class="slash-option ${isSelected ? 'active' : ''}" 
                        onmousedown="event.preventDefault(); OL.selectMultiLink('${item.id}', '${esc(item.name)}', '${item.type || 'sop'}')">
                        <span><i data-lucide="${icon}" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> ${esc(item.name)}</span>
                        ${isSelected ? '<span class="tiny"><i data-lucide="circle-check" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></span>' : ''}
                    </div>
                `;
            }).join('');
            break;

        case 'target': // 🎯 The "Milestone" Resource
            const data = OL.getCurrentProjectData();
            const targetMatches = (data.resources || []).filter(r => r.name.toLowerCase().includes(q));

            menuHtml = `<div class="search-category-label">Set Target Resource (Milestone)</div>`;
            menuHtml += targetMatches.map(r => `
                <div class="slash-option" onmousedown="event.preventDefault(); OL.selectTargetResource('${r.id}', '${esc(r.name)}')">
                    <span>${esc(r.name)}</span>
                </div>
            `).join('');
            break;
    }

    // 2. RENDER OR HIDE
    if (menuHtml && menuHtml.length > 50) { // Safety check to ensure we didn't just render a label
        menu.innerHTML = menuHtml;
        menu.style.display = 'block';
    } else {
        menu.style.display = 'none';
    }
};

export function selectMultiLink(id, name, type) {
    if (!OL.quickAddState.links) OL.quickAddState.links = [];
    const idx = OL.quickAddState.links.findIndex(l => l.id === id);
    if (idx === -1) OL.quickAddState.links.push({ id, name, type });
    else OL.quickAddState.links.splice(idx, 1);
    
    OL.updateStepPreview(document.getElementById('quick-step-input').value);
    OL.showSubMenu('links', ''); 
};

export function selectTargetResource(id, name) {
    OL.quickAddState.target = { id, name };
    OL.exitSubMenu(); // Targets are usually single-select, so we auto-exit
};

export function selectMultiAssignee(id, name, type) {
    if (!Array.isArray(OL.quickAddState.assignee)) OL.quickAddState.assignee = [];
    
    const idx = OL.quickAddState.assignee.findIndex(a => a.id === id);
    if (idx === -1) {
        OL.quickAddState.assignee.push({ id, name, type });
    } else {
        OL.quickAddState.assignee.splice(idx, 1);
    }

    const input = document.getElementById('quick-step-input');
    
    // 🛡️ Guard against the null error
    if (input) {
        OL.updateStepPreview(input.value);
        
        // Use a tiny timeout or animation frame to let the click event finish
        // before forcing focus back into the box.
        requestAnimationFrame(() => {
            if (input) input.focus();
        });
    }

    // Refresh the submenu so checkmarks appear/disappear instantly
    OL.showSubMenu('team', ''); 
};

export function exitSubMenu() {
    const input = document.getElementById('quick-step-input');
    const menu = document.getElementById('slash-menu');
    if (!input) return;

    const val = input.value;
    const lastSlash = val.lastIndexOf('/');

    // 🧹 Strip the command part but keep the base task name
    // e.g., "Send Invoice /Assign: " -> "Send Invoice "
    if (lastSlash !== -1) {
        input.value = val.substring(0, lastSlash).trim() + " ";
    }

    if (menu) menu.style.display = 'none';
    input.focus();
    
    // Refresh the preview one last time
    OL.updateStepPreview(input.value);
};

export function completeSubMenuValue(value) {
    const input = document.getElementById('quick-step-input');
    const val = input.value;
    
    // Find where the last command started
    const lastColon = val.lastIndexOf(':');
    
    // Construct new value: Everything up to the colon + the selected value
    input.value = val.substring(0, lastColon + 1) + " " + value + " ";
    
    document.getElementById('slash-menu').style.display = 'none';
    input.focus();
    OL.updateStepPreview(input.value);
};

// 📦 A temporary object to hold our draft step data
OL.quickAddState = { name: "", app: "", assignee: "", delay: 0 };

export function selectMenuOption(label, subType = null, appId = null) {
    const input = document.getElementById('quick-step-input');
    if (!input) return;

    const val = input.value;
    const lastSlash = val.lastIndexOf('/');
    const isCommandStart = label.endsWith(':');

    if (isCommandStart) {
        input.value = val.substring(0, lastSlash).trim() + " /" + label + " ";
        document.getElementById('slash-menu').style.display = 'none';
        input.focus();
        if (subType && subType !== 'null' && subType !== '') {
            input.dispatchEvent(new Event('input', { bubbles: true }));
        } else {
            OL.updateStepPreview(input.value);
        }
    } 
    else {
        const commandText = val.substring(lastSlash); 
        
        // 🎯 THE FIX: Capture the ID for the Inspector
        if (commandText.includes('App:')) {
            OL.quickAddState.app = label;
            OL.quickAddState.appId = appId; 
        }
        
        // Existing mappings...
        if (commandText.includes('Assign:')) OL.quickAddState.assignee = label; // Handled by selectMultiAssignee usually
        if (commandText.includes('Delay:')) OL.quickAddState.delay = label;
        if (commandText.includes('Due:')) OL.quickAddState.due = label;
        if (commandText.includes('Note:')) OL.quickAddState.note = label;
        if (commandText.includes('Rule:')) OL.quickAddState.rule = label;

        input.value = val.substring(0, lastSlash).trim() + " ";
        document.getElementById('slash-menu').style.display = 'none';
        input.focus();
        OL.updateStepPreview(input.value);
    }
};

OL.isSavingStep = false; // Global flag


export async function commitQuickStep(resId) {
    if (OL.isSavingStep) return;
 
    const input = document.getElementById('quick-step-input');
    if (!input) return;
 
    const taskName = input.value.split('/')[0].trim();
    const s = OL.quickAddState;
 
    if (!taskName && !s.note) {
        OL.isSavingStep = false;
        OL.closeModal();
        return;
    }
 
    OL.isSavingStep = true;
    input.value = "";
 
    let succeeded = false;
 
    try {
        const newStep = {
            id: "step_" + Date.now(),
            name: taskName || "Untitled Action",
            appId: s.appId || null,
            appName: s.app || null,
            assignees: Array.isArray(s.assignee) ? s.assignee : [],
            description: s.note || "",
            timingValue: parseInt(s.delay) || 0,
            timingType: 'after_prev',
            dueDate: s.due || null,
            rule: s.rule || "",
            logic: { in: [], out: [] },
            links: s.links || [],
            targetResourceId: s.target?.id || null,
            targetResourceName: s.target?.name || null,
        };
 
        const client = getActiveClient();
        const isVault = window.location.hash.includes('vault');
        const resourcePool = isVault ? state.master.resources : client.projectData.localResources;
        const resource = resourcePool.find(r => String(r.id) === String(resId));
 
        if (resource) {
            if (!resource.steps) resource.steps = [];
            resource.steps.push(newStep);
            resource.isExpanded = true;
 
            await OL.persist();
            if (window.location.hash.includes('visualizer')) OL.renderVisualizer();
            succeeded = true;
        }
    } catch (err) {
        console.error("❌ Power Add Sync Failure:", err);
    } finally {
        OL.isSavingStep = false;
 
        // 🚀 THE FIX: go back to the Resource Modal you were already in,
        // instead of routing away to the underlying page.
        const modalLayer = document.getElementById('modal-layer');
        if (modalLayer) {
            modalLayer.style.display = 'none';
            modalLayer.innerHTML = '';
        }
        const cameFromInspector = OL._quickAddOrigin === 'inspector';        
        OL._quickAddOrigin = null;
        if (succeeded && resId) {
            if (cameFromInspector && window.location.hash.includes('visualizer')) {                
                OL._fvOpenStepsList(resId);            
            } else {                
                // Not returning to the docked Inspector — make sure it isn't                
                // left open behind the modal from an earlier Visualizer visit.                
                const dockedPanel = document.getElementById('v2-inspector-panel') || document.getElementById('inspector-panel');                
                if (dockedPanel) dockedPanel.classList.remove('open');                if (typeof OL.fvPositionItemsDrawer === 'function') OL.fvPositionItemsDrawer();
                OL.openResourceModal(resId);            
            }        
        } else {
            OL.closeModal();
        }
    }
};

export function updateStepName(resId, stepIdx, newName) {
    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(resId));
    const step = res?.steps?.[stepIdx];

    if (step) {
        step.name = newName || 'Untitled Step';
        
        // 💾 Save change (Surgical update, no need to re-align)
        OL.persist();
        
        // 🚀 SURGICAL DOM UPDATE: Update the step text on the canvas directly
        // to avoid a full re-render while the user is typing in the inspector.
        const stepEl = document.querySelector(`[data-step-id="${resId}-${stepIdx}"] span`);
        if (stepEl) stepEl.innerText = `• ${step.name}`;
    }
};

export function deleteStep(resId, stepId) {
    const data = OL.getCurrentProjectData();
    const res = (data.resources || []).find(r => String(r.id) === String(resId));
    if (!res) return;

    const step = (res.steps || []).find(s => String(s.id) === String(stepId));
    if (!step) return;

    if (!confirm(`Delete step "${step.name}"? This will also remove any logic links connected to it.`)) return;

    // 1. Cleanup: remove all logic links pointing to this step
    const fullId = `${resId}-${stepId}`;
    (data.resources || []).forEach(r => {
        (r.steps || []).forEach(s => {
            if (s.logic?.out) s.logic.out = s.logic.out.filter(l => l.targetId !== fullId);
            if (s.logic?.in)  s.logic.in  = s.logic.in.filter(l => l.sourceId !== fullId);
        });
    });

    // 2. Delete the step
    res.steps = res.steps.filter(s => String(s.id) !== String(stepId));

    // 3. Persist and go back to resource view
    OL.persist();
    // The flow map is never redrawn by live refresh (it manages its own state), so redraw the canvas here or the
    // deleted step and its lines stay on screen until a reload. Canvas first, then the inspector list.
    if (window.location.hash.includes('visualizer') && typeof OL.renderVisualizer === 'function') OL.renderVisualizer();
    OL._fvOpenStepsList(resId);
};

export function toggleSteps(id) {
    // 🎯 1. Use the context-aware helper
    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(id));
    
    if (res) {
        // 🔄 2. Toggle state
        res.isExpanded = !res.isExpanded;
        
        // 💾 3. Persist change
        OL.save(); 

        // 📏 4. Re-calculate spacing
        // We pass 'false' because we only want to fix the Y-gap, 
        // not move cards to different columns.
        OL.autoAlignNodes(false); 
        
        // ⚡ 5. Urgent Connection Refresh
        // Since the card height changed, logic ports moved.
        // 50ms gives the browser enough time to finish the render layout.
        setTimeout(() => {
            if (typeof OL.drawConnections === 'function') {
                OL.drawConnections();
            }
        }, 50);
    }
};

export function splitCardAtStep(resourceId, stepIndex) {
    // 🎯 1. Get correct context (fixes currentData is not defined)
    const data = OL.getCurrentProjectData(); 
    const resources = data.resources;
    
    const originalRes = resources.find(r => String(r.id) === String(resourceId));
    if (!originalRes || !originalRes.steps) return;

    // Ensure we track the family lineage
    if (!originalRes.originId) originalRes.originId = originalRes.id;

    // ✂️ 2. IDENTIFY AND MOVE STEPS
    const movedSteps = originalRes.steps.splice(stepIndex + 1).filter(s => s !== null);
    if (movedSteps.length === 0) return;
    const newId = 'r' + Date.now();

    // 🚀 3. THE REPAIR MAPPING
    // We need to tell the world that [OldID]-StepX is now [NewID]-StepY
    const repairMap = {};
    movedSteps.forEach((step, i) => {
        const oldFullId = `${originalRes.id}-${stepIndex + 1 + i}`;
        const newFullId = `${newId}-${i}`;
        repairMap[oldFullId] = newFullId;
    });

    // 🚀 4. UPDATE GLOBAL CONNECTIONS
    // Scan every card to update any logic links pointing to the moved steps
    resources.forEach(res => {
        res.steps?.forEach(step => {
            ['in', 'out'].forEach(dir => {
                const key = dir === 'out' ? 'targetId' : 'sourceId';
                step.logic?.[dir]?.forEach(link => {
                    if (repairMap[link[key]]) {
                        console.log(`🛠️ Repairing Link: ${link[key]} -> ${repairMap[link[key]]}`);
                        link[key] = repairMap[link[key]];
                    }
                });
            });
        });
    });

    // 🏗️ 5. CREATE THE NEW CARD
    const newCard = {
        id: newId,
        originId: originalRes.originId,
        name: originalRes.name, // Will be updated by refreshFamilyNaming
        type: originalRes.type,
        stageId: originalRes.stageId,
        isGlobal: false,
        isExpanded: true,
        _col: originalRes._col || 0,
        // Position it slightly below the original
        coords: { 
            x: originalRes.coords.x, 
            y: originalRes.coords.y + (originalRes.isExpanded ? 150 : 80) 
        },
        steps: movedSteps
    };

    resources.push(newCard);
    
    // 🏷️ 6. REFRESH FAMILY NAMING
    // This ensures both cards get their (1/2) and (2/2) badges immediately
    if (typeof OL.refreshFamilyNaming === 'function') {
        OL.refreshFamilyNaming(newCard, resources);
    }

    // 🏁 7. SYNC & SAVE
    this.syncLogicPorts(); 
    this.save();
    this.autoAlignNodes(false); 
};

export function highlightFamily(originId) {
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];

    const nodeLayer = document.getElementById('v2-node-layer');
    const mainContent = document.getElementById('mainContent');
    const activeLayer = nodeLayer || mainContent;

    if (!activeLayer) return;

    // Toggle Off
    if (activeLayer.classList.contains('canvas-dimmed')) {
        activeLayer.classList.remove('canvas-dimmed');
        document.querySelectorAll('.family-focus').forEach(el => el.classList.remove('family-focus'));
        return;
    }

    // Toggle On
    activeLayer.classList.add('canvas-dimmed');
    
    // 🔍 Find the Family
    resources.forEach(res => {
        const isMatch = String(res.originId) === String(originId) || 
                        String(res.masterRefId) === String(originId) || 
                        String(res.id) === String(originId);

        if (isMatch) {
            // Check for Map Node OR Resource Card
            const el = document.getElementById(`v2-node-${res.id}`) || 
                       document.getElementById(`res-card-${res.id}`); // Matches your renderResourceCard ID
            
            if (el) el.classList.add('family-focus');
        }
    });

    const clearFocus = (e) => {
        if (['v2-canvas', 'v2-node-layer', 'mainContent'].includes(e.target.id)) {
            activeLayer.classList.remove('canvas-dimmed');
            document.querySelectorAll('.family-focus').forEach(el => el.classList.remove('family-focus'));
            window.removeEventListener('mousedown', clearFocus);
        }
    };
    window.addEventListener('mousedown', clearFocus);
};

export async function toggleScopingStatus(resId) {
    const client = getActiveClient();
    if (!client || !client.projectData) return;

    // 1. Data Logic (Same as before)
    const sheet = client.projectData.scopingSheets?.[0] || { lineItems: [] };
    const targetId = String(resId);
    const existingItem = OL.isResourceInScope(targetId);

    // 🚀 2. Instant UI Flip (Detects badge on ANY page)
    const badges = document.querySelectorAll(`[id="badge-${targetId}"], [oncontextmenu*="${targetId}"]`);
    badges.forEach(badgeEl => {
        if (existingItem) {
            badgeEl.classList.replace('is-on', 'is-off');
        } else {
            badgeEl.classList.replace('is-off', 'is-on');
        }
    });

    // 3. Update the Array. Requests are the unit on the scoping sheet and resources are linked to them, so "in scope"
    // means "covered by a request": switching it on makes a Pending request covering the resource (promote it into a
    // round from the sheet), and switching it off takes the resource off the requests that cover it, leaving the
    // request itself in place.
    if (existingItem) {
        sheet.lineItems.forEach((item) => {
            if (Array.isArray(item.resourceIds)) item.resourceIds = item.resourceIds.filter((id) => String(id) !== targetId);
            if (String(item.resourceId) === targetId) item.resourceId = 'reqline-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        });
    } else {
        const res = OL.getResourceById(targetId);
        client.projectData.scopingSheets[0].lineItems.push({
            id: `li-${Date.now()}`,
            resourceId: 'reqline-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            resourceIds: [targetId],
            name: res?.name || "New request",
            requestType: 'build', status: 'Backlog', round: null, responsibleParty: 'Sphynx',
            teamMode: 'everyone', teamIds: [], data: {}, manualHours: 0, dependencies: [],
            receivedAt: new Date().toISOString().slice(0, 10),
        });
    }

    // 4. Persist
    await OL.persist(); 
    
    // 5. Smart Refresh: Only re-render the heavy stuff if we are on that page
    const currentHash = window.location.hash;
    if (currentHash.includes('visualizer')) {
        OL.renderVisualizer(); 
    } else if (currentHash.includes('resources')) {
        // If you have a specific refresh for the resources table, call it here
        // OL.renderResourcesPage(); 
    }
};

export function getAppByFunction(resourceType) {
    const data = OL.getCurrentProjectData();
    const master = state.master || {};
    const apps = (data.localApps && data.localApps.length > 0) ? data.localApps : (master.apps || []);
    
    // 🔍 Find the Type Definition in your registry
    const typeDef = (master.resourceTypes || []).find(t => t.type.toLowerCase() === String(resourceType).toLowerCase());
    
    // If there's no mapping set in the Resource Manager, we stop here
    const targetFunctionId = typeDef ? typeDef.matchedFunctionId : null;
    if (!targetFunctionId) return null;

    // 🎯 Find the app that is PRIMARY for this specific Function ID
    return apps.find(a => {
        return (a.functionIds || []).some(f => 
            String(f.id || f) === targetFunctionId && f.status === 'primary'
        );
    }) || apps.find(a => {
        // Fallback: Just any app that has this function mapped
        return (a.functionIds || []).some(f => String(f.id || f) === targetFunctionId);
    });
};

export function getResourceIcon(type) {
    const registry = (state.master && state.master.resourceTypes) ? state.master.resourceTypes : [];
    const match = registry.find(t => t.type.toLowerCase() === String(type).toLowerCase());
    return match ? match.icon : '📄'; // Fallback to a page icon
};

// 🔍 Open Inspector
export function openInspector(resId = null, stepTarget = null, mode = 'steps') {
    const onVisualizer = window.location.hash.includes('visualizer');
 
    // 🚀 THE FIX: outside the Visualizer, "open inspector" for a resource
    // should just open the normal full Resource Modal — the docked 380px
    // panel only makes sense alongside the flow-map canvas.
    if (!onVisualizer) {
        if (resId && stepTarget === null) {
            return OL.openResourceModal(resId);
        }
        if (resId && stepTarget !== null) {
            // Step-level deep link from outside the visualizer: open the
            // resource modal — there's no flow-map canvas to dock next to.
            return OL.openResourceModal(resId);
        }
        return;
    }
    
    // the flow map's panel rules (scrolling included) are written for id v2-inspector-panel; a panel that was re-made
    // since the map drew still has the original id, so give it the map's id before it opens
    const rawPanel = document.getElementById('inspector-panel');
    if (rawPanel && !document.getElementById('v2-inspector-panel')) rawPanel.id = 'v2-inspector-panel';
    const panel = document.getElementById('v2-inspector-panel') || document.getElementById('inspector-panel');
    const content = document.getElementById('inspector-content');
    if (!panel || !content) return;
 
    // 🎯 RESTORE INTERNAL SCROLL LAYER VISIBILITY
    // Opening again after the panel was closed: closing leaves it at width 0 (and leaving the flow map hides it), and
    // only the other opener (the resource list) used to clear that. Without this the step editor opened at zero width:
    // the grid column was 380px wide but the panel inside it was empty.
    panel.style.display = '';
    panel.style.width = '';
    panel.style.minWidth = '';
    panel.style.overflow = '';
    const scrollContent = panel.querySelector('.inspector-scroll-content');
    if (scrollContent) {
        scrollContent.style.display = 'block'; // Bring it back to life!
    }

    // 🎯 Get Context Data
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];
    panel.classList.add('open'); if (typeof OL.fvPositionItemsDrawer === 'function') OL.fvPositionItemsDrawer();

    // Force grid open
    const layout = document.querySelector('.three-pane-layout');
    if (layout) {
        const sidebarCollapsed = document.querySelector('.sidebar.collapsed');
        const leftCol = sidebarCollapsed ? '65px' : '240px';
        layout.style.gridTemplateColumns = `${leftCol} 1fr 380px`;
    }

    try {
        OL._buildInspectorContent(resId, stepTarget, mode, panel, content, data, resources);
    } catch (err) {
        console.error("❌ Inspector render failed:", err);
        content.innerHTML = `
            <div style="padding:24px;color:#ef4444;font-size:12px;line-height:1.6;">
                <strong>Inspector failed to render.</strong><br>
                ${esc(err.message || String(err))}
                <div style="margin-top:10px;opacity:0.6;font-size:10px;">
                    Check the browser console for the full stack trace.
                </div>
            </div>`;
    }
};

export function _buildInspectorContent(resId, stepTarget, mode, panel, content, data, resources) {
    // 📑 2. STEP DETAIL MODE
    // 🚀 FIX: Using stepTarget to check against null
    if (resId && stepTarget !== null) { 
        const res = resources.find(r => String(r.id) === String(resId));
        if (!res) return;

        // 🧠 HYBRID LOOKUP: Hunt by ID first, fallback to Index if numeric
        let step = res.steps.find(s => String(s.id) === String(stepTarget));
        if (!step && isFinite(stepTarget)) {
            step = res.steps[stepTarget];
        }
        
        if (!step) {
            console.error("❌ Inspector Error: Step not found", resId, stepTarget);
            content.innerHTML = `<div class="muted-notice" style="padding:40px; text-align:center; opacity:0.5;">Step not found: ${stepTarget}</div>`;
            return;
        }

        // 🔢 CALCULATE THE DYNAMIC INDEX (For the UI Label)
        const currentIdx = res.steps.indexOf(step);
        
        // 🛡️ Data Safety
        if (!step.logic) step.logic = { in: [], out: [] };
        if (!step.assignees) step.assignees = [];
        
        const allOptions = this.getAllStepOptions();

        content.innerHTML = `
            <div class="breadcrumb" onclick="OL._fvOpenStepsList('${resId}')"
                 style="display:flex;align-items:center;gap:4px;cursor:pointer;">
                <i data-lucide="arrow-left" style="width:10px;height:10px;"></i> Back to Resource
            </div>
            
            <div class="inspector-header">
                <div class="section-label">EDIT STEP ${currentIdx + 1}</div>
                <input type="text" class="inspector-name-input" 
                      value="${esc(step.name)}" 
                      onblur="OL.updateAtomicStep('${resId}', '${step.id}', 'name', this.value)"
                      placeholder="Step Name">
                <button onclick="OL.duplicateStep('${resId}','${step.id}')" title="Insert a copy of this step right below it"
                        style="padding:4px 8px;border-radius:6px;font-size:10px;cursor:pointer;flex-shrink:0;border:1px solid var(--panel-border);background:var(--panel-soft);color:var(--text-dim);">Duplicate</button>
                <button onclick="OL.openCopyStepsDialog('${resId}','${step.id}')" title="Copy this step (and others) into another resource"
                        style="padding:4px 8px;border-radius:6px;font-size:10px;cursor:pointer;flex-shrink:0;border:1px solid var(--panel-border);background:var(--panel-soft);color:var(--text-dim);">Copy to…</button>
                <button onclick="OL.deleteStep('${resId}','${step.id}')"
                        style="padding:4px 8px;border-radius:6px;font-size:10px;cursor:pointer;
                               border:1px solid rgba(239,68,68,0.3);background:rgba(239,68,68,0.06);
                               color:#ef4444;flex-shrink:0;">
                    Delete step
                </button>
                <button onclick="event.preventDefault(); event.stopPropagation(); 
                                 OL.handleResourceSave('${res.id}', 'isArchived', ${!res.isArchived}); 
                                 renderResourceManager();"
                        title="${res.isArchived ? 'Unarchive' : 'Archive'}"
                        style="color:${res.isArchived ? '#ef4444' : 'var(--text-muted)'};">
                    <i data-lucide="archive" style="width:12px;height:12px;"></i>
                </button>
            </div>

            <div class="inspector-body">
                <div class="inspector-section">
                    <label class="section-label"><i data-lucide="flag" style="width:11px;height:11px;"></i> MILESTONE</label>
                    <label style="display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;">
                        <input type="checkbox" ${step.milestone ? 'checked' : ''} onchange="OL.updateAtomicStep('${resId}','${step.id}','milestone',this.checked)">
                        Mark this step as a milestone (shown on the Timeline)
                    </label>
                    <input type="text" class="inspector-name-input" style="margin-top:6px;" value="${esc(step.milestoneName || '')}" placeholder="Milestone name (optional, defaults to the step name)"
                           onblur="OL.updateAtomicStep('${resId}','${step.id}','milestoneName',this.value)">
                </div>
                ${(res.type === 'Zap') ? `<div class="inspector-section">
                    <label class="section-label"><i data-lucide="split" style="width:11px;height:11px;"></i> MAP SECTION</label>
                    <div class="tiny muted" style="margin-bottom:6px;">Start a new section of this Zap here. The map draws each section as its own flow, and a section can be shown in another workflow or stage. The Zap itself keeps all its steps. Leave blank for no section.</div>
                    <input type="text" class="inspector-name-input" value="${esc(step.mapSection || '')}" placeholder="Section name, e.g. Find household"
                           onblur="OL.updateAtomicStep('${resId}','${step.id}','mapSection',this.value.trim())">
                    ${(() => {
                        const _parts = mapSectionParts(res, true); if (_parts.length < 2) return '';
                        const _wf = OL.getWorkflows() || []; const _sg = OL.getCurrentProjectData().stages || [];
                        const _where = (w) => { const x = _wf.find(q => String(q.id) === String(w)); const g = x && _sg.find(q => String(q.id) === String(x.stageId)); return x ? ((g ? g.name + ' › ' : '') + (x.name || 'Workflow')) : 'with the rest of this Zap'; };
                        return `<div class="tiny" style="margin:8px 0 2px;font-weight:700;">Sections of this Zap and where each is shown</div>` + _parts.map((pt, i) => {
                            const here = String(pt.startId) === String(step.id);
                            const w0 = (res.sectionWf || {})[String(pt.startId)] || ''; const w = Array.isArray(w0) ? w0.join(', ') : w0;
                            return `<div class="tiny" style="padding:2px 0;${here ? 'color:var(--accent);font-weight:700;' : ''}">${i + 1}. ${esc(pt.marked ? pt.name : 'Opening section')} <span class="muted">— ${esc(w ? (Array.isArray(w0) ? w0.map(_where).join(' + ') : _where(w)) : 'with the rest of this Zap')}</span></div>`;
                        }).join('');
                    })()}
                    ${step.mapSection ? `<button class="btn tiny" style="margin-top:6px;" onclick="OL.updateAtomicStep('${resId}','${step.id}','mapSection','')">Merge back into the section before it</button>` : ''}
                    ${step.mapSection ? (() => {
                        const _st = OL.getCurrentProjectData().stages || [];
                        const _wfs = OL.getWorkflows() || [];
                        const _c0 = (res.sectionWf || {})[String(step.id)] || '';
                        const _cur = (Array.isArray(_c0) ? _c0 : (_c0 ? [_c0] : [])).map(String);
                        const _opts = (sel) => `<option value="">${sel === null ? 'Choose where it goes' : 'With the rest of this Zap'}</option>` + _wfs.map(w => { const sg = _st.find(x => String(x.id) === String(w.stageId)); return `<option value="${esc(String(w.id))}" ${String(w.id) === String(sel) ? 'selected' : ''}>${esc((sg ? sg.name + ' › ' : '') + (w.name || 'Workflow'))}</option>`; }).join('');
                        const _rows = (_cur.length ? _cur : ['']).map((w, i) => `<div style="display:flex;gap:6px;align-items:center;margin-bottom:6px;">
                            <select class="modal-input tiny" style="flex:1;min-width:0;" onchange="OL.fvSectionPlace('${resId}','${step.id}',${i},this.value)">${_opts(w)}</select>
                            ${_cur.length ? `<button type="button" class="btn tiny" title="Remove this placement" onclick="OL.fvSectionPlace('${resId}','${step.id}',${i},'')">×</button>` : ''}
                        </div>`).join('');
                        return `<label class="section-label" style="margin-top:8px;">SHOW THIS SECTION IN</label>${_rows}
                        ${_cur.length ? `<div id="fv-secplace-new-${step.id}" style="display:none;margin-bottom:6px;"><select class="modal-input tiny" style="width:100%;" onchange="OL.fvSectionPlace('${resId}','${step.id}',-1,this.value)">${_opts(null)}</select></div>
                        <button type="button" class="btn tiny" onclick="document.getElementById('fv-secplace-new-${step.id}').style.display='block';this.style.display='none';">+ Add another placement</button>
                        <div class="small muted" style="margin-top:6px;font-size:10.5px;">Shown on the map in each workflow. Each workflow holds it once.</div>` : ''}`; })() : ''}
                    <button class="btn tiny" style="margin-top:6px;" onclick="OL.fvSuggestSections('${resId}')">Suggest sections for this Zap</button>
                </div>` : ''}
                <div class="inspector-section">
                    <label class="section-label">
                        <i data-lucide="users" style="width:11px;height:11px;"></i> ASSIGNEES (WHO?)
                    </label>
                    <div class="pill-display" style="display:flex; flex-wrap:wrap; gap:4px; margin-bottom:8px;">
                        ${step.assignees.length > 0 ? step.assignees.map((a, idx) => `
                            <span title="${a.type==='role' ? esc(fvRoleTip(a)) : ''}" style="display:inline-flex;align-items:center;gap:5px;
                                         padding:3px 8px;border-radius:99px;font-size:10px;font-weight:600;
                                         background:var(--accent-glow);color:var(--accent);
                                         border:1px solid rgba(61,217,197,0.3);">
                                <i data-lucide="${a.type==='person' ? 'user' : a.type==='role' ? 'users' : 'smartphone'}" 
                                   style="width:10px;height:10px;"></i>
                                ${esc(a.name)}
                                <span onclick="OL.removeAssignee('${resId}','${step.id}',${idx})"
                                      style="opacity:0.5;cursor:pointer;margin-left:2px;font-size:12px;line-height:1;">×</span>
                            </span>
                        `).join('') : '<div class="tiny muted italic" style="padding: 5px;">Unassigned</div>'}
                    </div>
                    <div class="search-map-container">
                        <input type="text" class="modal-input tiny" placeholder="Add Person, Role, or App..."
                               onfocus="OL.filterAssignmentSearch('${resId}', '${step.id}', false, '')"
                               oninput="OL.filterAssignmentSearch('${resId}', '${step.id}', false, this.value)">
                        <div id="assignment-search-results" class="search-results-overlay"></div>
                    </div>
                </div>

                <div class="inspector-section">
                    <label class="section-label">
                        <i data-lucide="smartphone" style="width:11px;height:11px;"></i> PRIMARY APPLICATION (TOOL)
                    </label>
                    ${step.appId ? `
                        <div class="pill-display" style="margin-bottom:8px;">
                            <span style="display:inline-flex;align-items:center;gap:5px;
                                         padding:3px 8px;border-radius:99px;font-size:10px;font-weight:600;
                                         background:var(--accent-glow);color:var(--accent);
                                         border:1px solid rgba(61,217,197,0.3);">
                                <i data-lucide="smartphone" style="width:10px;height:10px;"></i>
                                ${esc(step.appName)}
                                <span onclick="OL.removeAppFromStep('${resId}','${step.id}')"
                                      style="opacity:0.5;cursor:pointer;margin-left:2px;font-size:12px;line-height:1;">×</span>
                            </span>
                        </div>
                    ` : `
                        <div class="search-map-container">
                            <input type="text" class="modal-input tiny" placeholder="Link Application..." 
                                  onfocus="OL.filterAppSearch('${resId}', '${step.id}', '')"
                                  oninput="OL.filterAppSearch('${resId}', '${step.id}', this.value)">
                            <div id="app-search-results" class="search-results-overlay"></div>
                        </div>
                    `}
                </div>

                <div class="inspector-section">
                    <label class="section-label">
                        <i data-lucide="notebook-pen" style="width:11px;height:11px;"></i> INTERNAL NOTES
                    </label>
                    <textarea class="modal-textarea" style="min-height:60px;"
                              onblur="OL.updateAtomicStep('${resId}', '${step.id}', 'description', this.value)">${esc(step.description || '')}</textarea>
                </div>

                <div class="inspector-section">
                    <label class="section-label">
                        <i data-lucide="webhook" style="width:11px;height:11px;"></i> WEBHOOK
                    </label>
                    <input class="modal-input" style="width:100%;font-family:monospace;font-size:11.5px;" placeholder="Catch hook URL or ID (hooks.zapier.com/hooks/catch/…)"
                           list="fv-hook-list" value="${esc(step.hookUrl || '')}"
                           onchange="OL.fvStepHookSet('${resId}', '${step.id}', this.value)">
                    <datalist id="fv-hook-list">${typeof OL.fvStepHookOptions === 'function' ? OL.fvStepHookOptions() : ''}</datalist>
                    <div class="tiny muted" style="margin-top:4px;">${esc(typeof OL.fvStepHookInfo === 'function' ? OL.fvStepHookInfo(resId, step) : '')}</div>
                    <div class="tiny muted" style="margin-top:2px;">The address this step posts to, or on a trigger the one that starts this Zap. It is added to the webhook table, and the map draws the lines.</div>
                </div>

                ${typeof OL.fvStepCalloutInspector === 'function' ? OL.fvStepCalloutInspector(resId, step) : ''}

                <div class="inspector-section">
<div class="section-label"><i data-lucide="git-branch" style="width:11px;height:11px;"></i> PATHS</div>
                     <div class="fvi-sub">Comes in from</div>
                    ${step.logic.in.map((l, i) => OL.renderLogicBlock(resId, step.id, 'in', i, l, allOptions)).join('')}
                                   <div class="fvi-sub">Where it goes next</div>
                    ${typeof OL.fvPathsEditor === 'function' ? OL.fvPathsEditor(resId, step) : ''}
                                </div>

                <div class="inspector-section">
                    <label class="section-label">
                        <i data-lucide="tag" style="width:11px;height:11px;"></i> DATA REQUIREMENTS (INPUT/OUTPUT)
                    </label>
                    <div class="pill-display" style="display:flex; flex-wrap:wrap; gap:4px; margin-bottom:8px;">
                        ${step.datapoints && step.datapoints.length > 0 
                            ? OL.renderDataTagPills(resId, step.id, step.datapoints) 
                            : '<div class="tiny muted italic">No data mapped. Drag tags from sidebar to add.</div>'}
                    </div>
                    
                    <div class="data-drop-zone-hint" 
                        ondragover="event.preventDefault(); this.style.borderColor='var(--accent)';" 
                        ondragleave="this.style.borderColor='transparent';"
                        ondrop="OL.handleUniversalDropOnStep(event, '${resId}', '${step.id}')"
                        style="border: 1px dashed transparent; border-radius: 4px; padding: 5px; text-align: center; transition: 0.2s;">
                        <small class="tiny muted" style="font-size: 8px;">Drop tags here to map</small>
                    </div>
                    <div style="display:flex; gap:6px; margin-top:6px;">
                        <input type="text" id="fvi-newtag-${step.id}" class="modal-input" placeholder="New data tag name"
                               style="flex:1; min-width:0; font-size:11px;"
                               onkeydown="if(event.key==='Enter'){event.preventDefault();OL.fvCreateDataTag(this.value,'${resId}','${step.id}');}">
                        <button type="button" class="btn tiny primary"
                                onclick="OL.fvCreateDataTag(document.getElementById('fvi-newtag-${step.id}').value,'${resId}','${step.id}')">Create &amp; add</button>
                    </div>
                </div>

                <div class="inspector-section">
                    <label class="section-label">
                        <i data-lucide="git-merge" style="width:11px;height:11px;"></i> CONSOLIDATION GROUP
                    </label>
                    ${typeof OL.fvGroupEditor === 'function' ? OL.fvGroupEditor(resId, step) : ''}
                </div>

                <div class="inspector-section">
                    <div class="section-label">
                        <i data-lucide="corner-right-up" style="width:11px;height:11px;"></i>
                        Move to resource
                    </div>
                    <select class="fvi-select"
                            onchange="if(this.value) OL.executeStepMove('${resId}', '${step.id}', this.value); this.value='';">
                        <option value="">— Keep in ${esc(res.name)} —</option>
                        <optgroup label="Same stage">
                            ${(OL.getCurrentProjectData().resources || [])
                                .filter(r => String(r.id) !== String(resId) && r.stageId === res.stageId)
                                .sort((a,b) => a.name.localeCompare(b.name))
                                .map(r => `<option value="${r.id}">${esc(r.name)} (${(r.steps||[]).length} steps)</option>`)
                                .join('')}
                        </optgroup>
                        <optgroup label="All resources">
                            ${(OL.getCurrentProjectData().resources || [])
                                .filter(r => String(r.id) !== String(resId) && r.stageId !== res.stageId)
                                .sort((a,b) => a.name.localeCompare(b.name))
                                .map(r => `<option value="${r.id}">${esc(r.name)} (${(r.steps||[]).length} steps)</option>`)
                                .join('')}
                        </optgroup>
                    </select>
                </div>
            </div>
        `;
        if (window.lucide) window.lucide.createIcons();
        return;
    }
    // 📑 3. RESOURCE (CARD) DETAIL MODE
// The separate "Edit resource" view is gone: its fields are at the top of the resource panel (_fvOpenStepsList), above the steps.
    if (mode === 'cards' && resId) {
        OL._fvOpenStepsList(String(resId));
        return;
    }

    content.innerHTML = `<div class="muted-notice">Select a card or step to inspect.</div>`;
    if (window.lucide) window.lucide.createIcons();
}; 

export function executeStepMove(fromResId, stepId, toResId) {
    const data = OL.getCurrentProjectData();
    const fromRes = data.resources.find(r => String(r.id) === String(fromResId));
    const toRes   = data.resources.find(r => String(r.id) === String(toResId));
    if (!fromRes || !toRes) return;

    const stepIdx = (fromRes.steps || []).findIndex(s => String(s.id) === String(stepId));
    if (stepIdx === -1) return;

    const [movedStep] = fromRes.steps.splice(stepIdx, 1);
    if (!toRes.steps) toRes.steps = [];
    toRes.steps.push(movedStep);

    OL.persist();

    // Refresh whichever view is active
    const modalOpen = document.getElementById('modal-layer')?.style.display === 'flex';
    if (modalOpen) {
        OL.openResourceModal(fromResId);
    } else {
        OL._fvOpenStepsList(fromResId);
    }
};

export function _fvToggleLogicType(resId, stepId, idx, type) {
    const data = OL.getCurrentProjectData();
    const res  = (data.resources||[]).find(r => String(r.id) === resId);
    const step = res?.steps?.find(s => String(s.id) === stepId);
    if (!step?.logic?.out?.[idx]) return;

    const rule = step.logic.out[idx];
    if (!rule.types) rule.types = [rule.type || 'next'];

    const pos = rule.types.indexOf(type);
    if (pos === -1) {
        rule.types.push(type);
    } else {
        rule.types.splice(pos, 1);
        if (rule.types.length === 0) rule.types = ['next'];
    }
    // Keep legacy type field in sync with first type
    rule.type = rule.types[0];

    OL.persist();
    OL._fvRefreshInspector(resId, stepId);
};

export function _fvOpenTargetPicker(resId, stepId, idx) {
    const pickerId = `target-picker-${resId}-${stepId}-${idx}`;
    const picker   = document.getElementById(pickerId);
    if (!picker) return;

    const isOpen = picker.style.display === 'block';
    document.querySelectorAll('.search-results-overlay').forEach(el => el.style.display = 'none');
    if (isOpen) return;

    const data      = OL.getCurrentProjectData();
    const resources = (data.resources||[]).filter(r => !r.isDeleted && !r.isLocked);

    const buildList = (q) => {
        let html = '';
        resources.forEach(res => {
            if (!(res.steps||[]).length) return;
            const steps = res.steps.filter(s => 
                !q || 
                (s.name||'').toLowerCase().includes(q) || 
                res.name.toLowerCase().includes(q)
            );
            if (!steps.length) return;
            html += `<div style="padding:6px 10px;font-size:9px;font-weight:700;
                                 text-transform:uppercase;letter-spacing:0.08em;
                                 color:var(--text-muted);background:var(--panel-soft);">
                       ${esc(res.name)}
                     </div>`;
            steps.forEach(s => {
                const fullId = `${res.id}-${s.id}`;
                html += `<div class="search-result-item"
                              onmousedown="OL.updateStepTarget('${resId}','${stepId}','out',${idx},'${fullId}')">
                           ${esc(s.name || 'Unnamed Step')}
                         </div>`;
            });
        });
        return html || '<div class="search-result-item muted">No steps found.</div>';
    };

    picker.innerHTML = `
        <div style="padding:8px;border-bottom:1px solid #e5e7eb;position:sticky;top:0;background:var(--panel);z-index:1;">
            <input type="text" class="fvi-input" placeholder="Search steps..."
                   style="margin:0;"
                   oninput="document.getElementById('${pickerId}-list').innerHTML = 
                       (function(q){ 
                           ${resources.map(res => '').join('')}
                       })(this.value.toLowerCase().trim())"
                   autofocus>
        </div>
        <div id="${pickerId}-list">${buildList('')}</div>
    `;

    // Wire up the search properly after render
    const input = picker.querySelector('input');
    if (input) {
        input.addEventListener('input', () => {
            const list = document.getElementById(`${pickerId}-list`);
            if (list) list.innerHTML = buildList(input.value.toLowerCase().trim());
        });
        setTimeout(() => input.focus(), 50);
    }

    picker.style.display = 'block';
};

export function renderStepResources(resId, step) {
    const links = step.links || [];
    if (links.length === 0) return '<div class="tiny muted" style="padding:5px;opacity:0.6;">No linked items.</div>';
    
    return links.map((link, idx) => {
        const isSOP = link.type === 'sop' || link.type === 'guide';
        const icon = isSOP ? 'book-open' : 'database';
        const openAction = isSOP ? `OL.openGuideEditor('${link.id}')` : `OL.openResourceModal('${link.id}')`;
        const deleteAction = `event.stopPropagation(); OL.removeStepLink('${resId}', '${step.id}', ${idx})`;

        return `
            <span onclick="${openAction}"
                  style="display:inline-flex;align-items:center;gap:5px;
                         padding:3px 8px;border-radius:99px;font-size:10px;font-weight:600;
                         background:var(--accent-glow);color:var(--accent);
                         border:1px solid rgba(61,217,197,0.3);
                         cursor:pointer;margin-bottom:4px;margin-right:4px;">
                <i data-lucide="${icon}" style="width:10px;height:10px;pointer-events:none;"></i>
                <span style="max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                    ${esc(link.name)}
                </span>
                <span onclick="${deleteAction}"
                      style="opacity:0.5;cursor:pointer;margin-left:2px;font-size:12px;line-height:1;">×</span>
            </span>
        `;
    }).join('');
};

// Suggest where to split a Zap into map sections: each path that leaves a search step ("Find ... by Email", "Found" / "Not found" paths)
// starts a stage of its own. Shows the proposal; nothing changes until it is accepted.
export function fvSuggestSections(resId) {
  const data = OL.getCurrentProjectData();
  const res = (data.resources || data.localResources || []).find((r) => String(r.id) === String(resId));
  if (!res) return;
  const steps = res.steps || [];
  const byId = new Map(steps.map((st) => [`${res.id}-${st.id}`, st]));
  const picks = [];
  steps.forEach((st, i) => {
    const role = st.zap && st.zap.role; const isSearch = role === 'search' || /^\s*find\b/i.test(st.name || '');
    if (!isSearch) return;
    ((st.logic && st.logic.out) || []).forEach((l) => { const t = l && l.targetId && byId.get(String(l.targetId)); if (t && t !== steps[0] && !picks.includes(t)) picks.push(t); });
  });
  // the paths that leave a "parallel paths" step (or any step with three or more ways out) are separate stages too
  steps.forEach((st) => {
    const outs = ((st.logic && st.logic.out) || []).map((l) => l && l.targetId && byId.get(String(l.targetId))).filter(Boolean);
    const par = /parallel/i.test(String((st.zap && st.zap.action) || '') + ' ' + String(st.name || ''));
    if (par || outs.length >= 3) outs.forEach((t) => { if (t !== steps[0] && !picks.includes(t)) picks.push(t); });
  });
  const named = picks.filter((st) => !st.hideOnMap);
  if (!named.length) { alert('No split points found: this Zap has no search step with paths leaving it. Set a section name on a step by hand instead.'); return; }
  const list = named.map((st) => `  • ${st.mapSection ? st.name + '  (already a section)' : st.name}`).join('\n');
  if (!confirm(`Start a new map section at these ${named.length} steps (each named after its step)?\n\n${list}\n\nThe Zap itself is not changed. You can rename or clear any of them on the step.`)) return;
  OL.updateAndSync(() => { named.forEach((st) => { if (!st.mapSection) st.mapSection = String(st.name || '').trim(); }); });
  refreshFlowMap(resId, named[0].id);
}

// Choose the workflow (and so the stage) a map section is shown in. Only the map changes: the Zap and its steps stay as they are.
export function fvSectionPlace(resId, stepId, idx, wfId) {
  if (!Number.isInteger(idx)) throw new Error('Section placement needs a position');
  OL.updateAndSync(() => {
    const d = OL.getCurrentProjectData();
    const live = (d.resources || d.localResources || []).find((r) => String(r.id) === String(resId));
    if (!live) throw new Error('Zap not found for the section');
    const c = (live.sectionWf || {})[String(stepId)];
    const list = (Array.isArray(c) ? c : (c ? [c] : [])).map(String);
    if (idx === -1) { if (wfId) list.push(String(wfId)); }
    else if (idx < 0 || idx > list.length) throw new Error('Placement ' + idx + ' does not exist');
    else if (wfId) list[idx] = String(wfId); else list.splice(idx, 1);
    const uniq = list.filter((w, i) => list.indexOf(w) === i);
    live.sectionWf = Object.assign({}, live.sectionWf || {});
    if (!uniq.length) delete live.sectionWf[String(stepId)];
    else live.sectionWf[String(stepId)] = uniq.length === 1 ? uniq[0] : uniq;
    if (!Object.keys(live.sectionWf).length) delete live.sectionWf;
  });
  refreshFlowMap(resId, stepId);
}

export function fvSetSectionWorkflow(resId, stepId, wfId) {
  const data = OL.getCurrentProjectData();
  const res = (data.resources || data.localResources || []).find((r) => String(r.id) === String(resId));
  if (!res) throw new Error('Zap not found for the section');
  OL.updateAndSync(() => {
    const live = (OL.getCurrentProjectData().resources || OL.getCurrentProjectData().localResources || []).find((r) => String(r.id) === String(resId));
    if (!live) throw new Error('Zap not found for the section');
    live.sectionWf = Object.assign({}, live.sectionWf || {});
    if (wfId) live.sectionWf[String(stepId)] = String(wfId); else delete live.sectionWf[String(stepId)];
    if (!Object.keys(live.sectionWf).length) delete live.sectionWf;
  });
  refreshFlowMap(resId, stepId);
}

// The webhook box on the step inspector: the ID inside a pasted catch-hook URL (or the ID typed on its own)
export function _fvHookNoteText(v) {
    const t = String(v || '').trim(); if (!t) return '';
    const m = t.match(/hooks\.zapier\.com\/hooks\/catch\/(\d+)\/(\w+)/);
    if (m) return 'Account ' + m[1] + ' · Hook ID ' + m[2];
    return /^\w{5,}$/.test(t) ? 'Hook ID ' + t : 'Not a Zapier catch-hook address (kept as typed)';
}
export function _fvHookNote(stepId, v) { const el = document.getElementById('fv-hook-note-' + stepId); if (el) el.textContent = _fvHookNoteText(v); }

export function updateAtomicStep(resId, stepId, field, value) {
    const data = OL.getCurrentProjectData(); 
    const projectResources = data.resources || [];
    
    let targetRes = projectResources.find(r => String(r.id) === String(resId));
    if (!targetRes) {
        targetRes = (state.master?.resources || []).find(r => String(r.id) === String(resId));
    }
    if (!targetRes?.steps) return;

    const step = targetRes.steps.find(s => String(s.id) === String(stepId));
    if (!step) return;

    step[field] = value;
    OL.persist();

    // Surgical DOM updates — no full re-render
    if (field === 'name') {
        // Update step name in list view if visible
        const stepRow = document.getElementById(`fv-list-step-${stepId}`);
        if (stepRow) {
            const nameEl = stepRow.querySelector('.fv-list-step-name');
            if (nameEl) nameEl.textContent = value;
        }
        // Update step in inspector steps list
        const fviRow = document.querySelector(`[onclick*="'${stepId}'"] .fvi-step-name`);
        if (fviRow) fviRow.textContent = value;
        // Update card in flowchart if visible
        const cardStep = document.querySelector(`.fv-card-step-name[data-step-id="${stepId}"]`);
        if (cardStep) cardStep.textContent = value;
        // The map's step cards have no hook for the surgical update above: redraw the map (and come back to this step)
        if (window.location.hash.includes('visualizer')) refreshFlowMap(resId, stepId);
    }
    else if (field === 'mapSection') {
        if (!value) { delete step.mapSection; if (targetRes.sectionWf) { delete targetRes.sectionWf[String(stepId)]; if (!Object.keys(targetRes.sectionWf).length) delete targetRes.sectionWf; } }
        OL.persist();
        if (window.location.hash.includes('visualizer') || window.location.hash.includes('flow')) refreshFlowMap(resId, stepId);
        else OL._fvRefreshInspector(resId, stepId);
    }
    // For all other fields, refresh just the inspector content
    // preserving scroll position
    else {
        OL._fvRefreshInspector(resId, stepId);
    }
};

// Add this helper:
export function _fvRefreshInspector(resId, stepId) {
    // Save scroll position
    const scrollContent = document.querySelector('.inspector-scroll-content');
    const scrollTop = scrollContent?.scrollTop || 0;
    
    // Re-render inspector content only
    OL.openInspector(resId, stepId);
    
    // Restore scroll
    requestAnimationFrame(() => {
        const newScrollContent = document.querySelector('.inspector-scroll-content');
        if (newScrollContent) newScrollContent.scrollTop = scrollTop;
    });
};

export function filterAppSearch(parentId, stepId, arg3, arg4) {
    // Two calling conventions exist in the codebase:
    //   (parentId, stepId, query)                  → step-level search, results in #app-search-results
    //   (parentId, stepId, isResourceLevel, query)  → resource-level search, results in #res-app-results
    let query, isResourceLevel;
    if (arg4 !== undefined) {
        isResourceLevel = !!arg3;
        query = arg4;
    } else {
        isResourceLevel = false;
        query = arg3;
    }
 
    const resultsId = isResourceLevel ? 'res-app-results' : 'app-search-results';
    const resultsOverlay = document.getElementById(resultsId);
    if (!resultsOverlay) return;
 
    const q = String(query || "").toLowerCase().trim();
    const client = getActiveClient();
    const localApps = client?.projectData?.localApps || [];
    const matches = localApps.filter(a => a.name.toLowerCase().includes(q));
 
    if (matches.length === 0) {
        resultsOverlay.innerHTML = `<div class="p-10 tiny muted">No apps found.</div>`;
        resultsOverlay.style.display = 'block';
        return;
    }
 
    const selectFn = isResourceLevel ? 'OL.selectAppForResource' : 'OL.selectAppForStep';
 
    resultsOverlay.innerHTML = matches.map(app => `
        <div class="search-result-item"
             style="cursor: pointer; padding: 8px; border-bottom: 1px solid var(--line);"
             onmousedown="event.preventDefault(); event.stopPropagation(); ${selectFn}('${parentId}', '${stepId}', '${app.id}', '${esc(app.name)}');">
            <div style="display:flex; align-items:center; gap:8px;">
                <span><i data-lucide="monitor" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></span>
                <div>${esc(app.name)}</div>
            </div>
        </div>
    `).join('');
 
    resultsOverlay.style.display = 'block';
};
 
// 🚀 NEW: resource-level counterpart to the existing OL.selectAppForStep.
// This didn't exist before — the resource-level search had nothing to call
// even if it had worked.
export async function selectAppForResource(resId, _unused, appId, appName) {
    const overlay = document.getElementById('res-app-results');
    if (overlay) overlay.style.display = 'none';
 
    // OL.handleResourceSave already persists and refreshes whichever view
    // (modal / inspector / grid) is currently showing this resource.
    OL.handleResourceSave(resId, 'appId', appId);
    OL.handleResourceSave(resId, 'appName', appName);
};
 
export async function selectAppForStep(parentId, stepId, appId, appName) {
    const res = OL.getResourceById(parentId);
    if (!res) return;
    const step = (res.steps || []).find(s => String(s.id) === String(stepId));
    if (!step) return;

    // 1. Update data
    step.appId   = appId;
    step.appName = appName;

    // 2. Hide overlay immediately
    const overlay = document.getElementById('app-search-results');
    if (overlay) overlay.style.display = 'none';

    // 3. Persist
    OL.persist();

    // 4. Re-render inspector with correct argument order
    OL.openInspector(parentId, stepId);
};

export async function removeAppFromStep(resId, stepId) {
    const res = OL.getResourceById(resId);
    if (!res) return;

    const step = (res.steps || []).find(s => String(s.id) === String(stepId));
    if (step) {
        // Clear the linkage data
        step.appId = null;
        step.appName = null;
        
        await OL.persist();
        
        // 🔄 Force re-render of the inspector to hide the pill and show the search box
        console.log("🔄 App removed. Re-rendering inspector.");
        OL._fvRefreshInspector(resId, stepId);
    }
};

// Who holds a role on this project (Team Members tab), for the map's role badges and the assignee search
export function fvRoleHolders(name) {
    return (OL.roleHolders ? OL.roleHolders(name) : []);
}
const fvRoleTip = (a) => { const h = fvRoleHolders(a.name); return `Role: ${a.name}${h.length ? ' - ' + h.join(', ') : ' - no one holds this role yet'}`; };
const fvManageRolesRow = `<div class="search-result-item" style="border-top:1px solid var(--line);color:var(--accent);font-weight:600;" onmousedown="event.preventDefault(); OL.openRolesManager()"><i data-lucide="shield" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> Manage roles</div>`;
const fvAssigneeLabel = (o) => `${esc(o.name)}${o.type === 'role' && fvRoleHolders(o.name).length ? ` <span class="tiny muted">${esc(fvRoleHolders(o.name).join(', '))}</span>` : ''}`;

export function getFilteredAssigneeOptions(query) {
    const q = (query || "").toLowerCase().trim();
    const client = getActiveClient();
    
    // 1. Define Virtual & Global Options
    const virtualOptions = [
        { id: 'any-team', name: 'Any Team Member', type: 'role', icon: 'users' },
        { id: 'all-client', name: 'Any Client', type: 'role', icon: 'house' },
        { id: 'role-client-1', name: 'Client 1', type: 'role', icon: 'user' },
        { id: 'role-client-2', name: 'Client 2', type: 'role', icon: 'user' },
        { id: 'role-coi', name: 'COI', type: 'role', icon: 'user' },
        { id: 'role-sphynx', name: 'Sphynx', type: 'role', icon: 'user' }
    ];

    // 2. Gather Dynamic Data
    const masterRoles = [];   // the company's default Sphynx team roles are not offered on client projects; roles are managed per project (Team Members tab)
    const clientRoles = (OL.roleRows && client ? OL.roleRows(client) : (client?.projectData?.roles || [])).map(r => ({ id: r.id, name: r.name, type: 'role', icon: 'users' }));
    
    // Extract roles defined within the team member objects themselves
    const teamList = [...(state.master.teamMembers || []), ...(client?.projectData?.teamMembers || [])];
    const inlineRoles = [...new Set(teamList.flatMap(m => m.roles || []))].map(r => ({ id: `role-${r}`, name: r, type: 'role', icon: 'users' }));

    const people = teamList.map(m => ({ id: m.id, name: m.name, type: 'person', icon: 'user' }));
    const apps = (client?.projectData?.localApps || []).map(a => ({ id: a.id, name: a.name, type: 'app', icon: 'monitor' }));

    // 3. Combine and Filter
    const all = [...virtualOptions, ...masterRoles, ...clientRoles, ...inlineRoles, ...people, ...apps];
    
    // Deduplicate by name (in case a role is in multiple lists)
    const unique = Array.from(new Map(all.map(item => [item.name.toLowerCase(), item])).values());

    return unique.filter(item => item.name.toLowerCase().includes(q));
};

export function filterAssignmentSearch(parentId, stepId, isResource, query) {
    const resultsOverlay = document.getElementById('assignment-search-results');
    if (!resultsOverlay) return;

    const q = (query || "").toLowerCase().trim();
    if (!q && !document.activeElement.matches(':focus')) {
        resultsOverlay.style.display = 'none';
        return;
    }

    const matches = OL.getFilteredAssigneeOptions(q);

    if (matches.length === 0) {
        resultsOverlay.innerHTML = `<div class="p-10 tiny muted">No matches found.</div>`;
        resultsOverlay.style.display = 'block';
        return;
    }

    // Group by type for the labels
    const groups = {
        role: { label: 'Roles & Clients', items: [] },
        person: { label: 'Team Members', items: [] },
        app: { label: 'Applications', items: [] }
    };

    matches.forEach(opt => groups[opt.type].items.push(opt));

    let html = '';
    Object.values(groups).forEach(g => {
        if (g.items.length === 0) return;
        html += `<div class="search-category-label">${g.label}</div>`;
        html += g.items.map(item => `
            <div class="search-result-item" onmousedown="event.preventDefault(); OL.executeAssignment('${parentId}', '${stepId}', false, '${item.id}', '${esc(item.name)}', '${item.type}')">
                <i data-lucide="${item.icon}" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> ${fvAssigneeLabel(item)}
            </div>
        `).join('');
    });

    resultsOverlay.innerHTML = html + fvManageRolesRow;
    resultsOverlay.style.display = 'block';
};

export async function executeAssignment(parentId, stepId, isResource, assigneeId, assigneeName, type) {
    const res = OL.getResourceById(parentId);
    if (!res) return;

    const step = (res.steps || []).find(s => String(s.id) === String(stepId));
    if (step) {
        // Initialize as array if it doesn't exist
        if (!step.assignees) step.assignees = [];

        // Prevent duplicate assignments
        const exists = step.assignees.some(a => a.id === assigneeId);
        if (!exists) {
            step.assignees.push({
                id: assigneeId,
                name: assigneeName,
                type: type
            });
            await OL.persist();
        }
        
        // Clear search and refresh
        const overlay = document.getElementById('assignment-search-results');
        if (overlay) overlay.style.display = 'none';
        if (window.location.hash.includes('visualizer')) refreshFlowMap(parentId, stepId);   // the badges on the map's cards
        else OL.openInspector(parentId, stepId);
    }
    // Add this line to the end of window.OL.executeAssignment
    const searchInput = document.querySelector('.inspector-section input[placeholder*="Add Person"]');
    if (searchInput) {
        searchInput.value = '';
        searchInput.focus(); // Keep focus if you want to add multiple people quickly
    }
};

// ---- resource-level assignees (people and roles on the resource itself, not on a step) ----
export function filterResourceAssignmentSearch(resId, query) {
    const box = document.getElementById('res-assignment-results');
    if (!box) return;
    const q = (query || '').toLowerCase().trim();
    const res = OL.getResourceById(resId);
    const have = new Set(((res && res.assignees) || []).map((a) => String(a.id)));
    const matches = OL.getFilteredAssigneeOptions(q).filter((o) => o.type !== 'app' && !have.has(String(o.id)));
    if (!matches.length) { box.innerHTML = '<div class="p-10 tiny muted">No matches found.</div>'; box.style.display = 'block'; return; }
    const groups = { role: { label: 'Roles & Clients', items: [] }, person: { label: 'Team Members', items: [] } };
    matches.forEach((o) => { if (groups[o.type]) groups[o.type].items.push(o); });
    box.innerHTML = Object.values(groups).filter((g) => g.items.length).map((g) =>
        `<div class="search-category-label">${g.label}</div>` + g.items.map((o) => `
            <div class="search-result-item" onmousedown="event.preventDefault(); OL.addResourceAssignee('${esc(resId)}', '${esc(o.id)}', '${esc(o.name).replace(/'/g, "\\'")}', '${o.type}')">
                <i data-lucide="${o.icon}" style="width:13px;height:13px;display:inline-block;vertical-align:middle;"></i> ${fvAssigneeLabel(o)}
            </div>`).join('')).join('') + fvManageRolesRow;
    box.style.display = 'block';
    if (window.lucide) window.lucide.createIcons();
};

export async function addResourceAssignee(resId, assigneeId, name, type) {
    const res = OL.getResourceById(resId);
    if (!res) return;
    if (!Array.isArray(res.assignees)) res.assignees = [];
    if (!res.assignees.some((a) => String(a.id) === String(assigneeId))) res.assignees.push({ id: assigneeId, name, type });
    await OL.persist();
    OL._fvOpenStepsList(String(resId));
};

export async function removeResourceAssignee(resId, index) {
    const res = OL.getResourceById(resId);
    if (!res || !Array.isArray(res.assignees)) return;
    res.assignees.splice(index, 1);
    await OL.persist();
    OL._fvOpenStepsList(String(resId));
};

export async function removeAssignee(parentId, stepId, index) {
    const res = OL.getResourceById(parentId);
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    if (step && step.assignees) {
        step.assignees.splice(index, 1);
        await OL.persist();
        if (window.location.hash.includes('visualizer')) refreshFlowMap(parentId, stepId);
        else OL.openInspector(parentId, stepId);
    }
};

state.filterMatches = [];
state.canvasMatches = [];
state.currentCanvasMatchIdx = -1;

// Add this inside your toolbar initialization or global scope
document.addEventListener('keydown', (e) => {
    const searchInput = document.getElementById('canvas-filter-input');
    
    // If the user hits 'Enter' while inside the search box...
    if (e.key === 'Enter' && document.activeElement === searchInput) {
        e.preventDefault();
        OL.centerNextCanvasMatch(); // The cycling function we built earlier
    }
});

// 1. Filter Resources for the Target/Milestone search
export function filterTargetSearch(resId, stepId, query) {
    const resultsOverlay = document.getElementById('target-search-results');
    if (!resultsOverlay) return;

    const q = (query || "").toLowerCase().trim();
    const data = OL.getCurrentProjectData();
    // Show all resources except the one we are currently inside
    const matches = (data.resources || []).filter(r => 
        String(r.id) !== String(resId) && r.name.toLowerCase().includes(q)
    );

    if (matches.length === 0) {
        resultsOverlay.innerHTML = `<div class="p-10 tiny muted">No matching resources found.</div>`;
        resultsOverlay.style.display = 'block';
        return;
    }

    resultsOverlay.innerHTML = matches.map(r => `
        <div class="search-result-item" onmousedown="event.preventDefault(); OL.setStepTargetResource('${resId}', '${stepId}', '${r.id}', '${esc(r.name)}')">
            ${esc(r.name)}
        </div>
    `).join('');
    
    resultsOverlay.style.display = 'block';
};

// 2. Set the Milestone Target
export async function setStepTargetResource(resId, stepId, targetId, targetName) {
    const res = OL.getResourceById(resId);
    const step = res?.steps?.find(s => String(s.id) === String(stepId));
    
    if (step) {
        step.targetResourceId = targetId;
        step.targetResourceName = targetName;
        await OL.persist();
        
        // Hide overlay and refresh inspector
        const overlay = document.getElementById('target-search-results');
        if (overlay) overlay.style.display = 'none';
        OL._fvRefreshInspector(resId, stepId);
    }
};

export function filterResourceSearch(resId, stepId, query) {
    const resultsOverlay = document.getElementById(`resource-results-${stepId}`);
    if (!resultsOverlay) return;
    const q = (query || "").toLowerCase().trim();
    if (!q) {
        resultsOverlay.style.display = 'none';
        return;
    }
    const client = getActiveClient();
    
    const allResources = [...(state.master.resources || []), ...(client?.projectData?.localResources || [])];
    const filteredRes = allResources.filter(r => r.id !== resId && r.name.toLowerCase().includes(q));
    const allHowTos = [...(OL.masterGuidesFor ? OL.masterGuidesFor(client) : (state.master.howToLibrary || [])), ...(client?.projectData?.localHowTo || [])];
    const filteredHowTos = allHowTos.filter(h => h.name.toLowerCase().includes(q));

    if (!filteredRes.length && !filteredHowTos.length) {
        resultsOverlay.innerHTML = `<div class="p-10 tiny muted">No matches found.</div>`;
        resultsOverlay.style.display = 'block';
        return;
    }

    let html = '';

    if (filteredRes.length) {
        html += `<div class="search-category-label">Project Assets</div>`;
        html += filteredRes.map(r => `
            <div class="search-result-item" style="display:flex; align-items:center; gap:8px;"
                 onmousedown="event.preventDefault(); OL.addLinkToStep('${resId}', '${stepId}', '${r.id}', '${esc(r.name)}', '${esc(r.type)}')">
                ${OL.getLucideSVG(OL.getRegistryIcon(r.type), 13, 'var(--accent)')}
                ${esc(r.name)}
            </div>`).join('');
    }

    if (filteredHowTos.length) {
        html += `<div class="search-category-label">How-To Guides</div>`;
        html += filteredHowTos.map(h => `
            <div class="search-result-item" style="display:flex; align-items:center; gap:8px;"
                 onmousedown="event.preventDefault(); OL.addLinkToStep('${resId}', '${stepId}', '${h.id}', '${esc(h.name)}', 'SOP')">
                ${OL.getLucideSVG('book-open', 13, 'var(--accent)')}
                ${esc(h.name)}
            </div>`).join('');
    }

    resultsOverlay.innerHTML = html;
    resultsOverlay.style.display = 'block';
};

export function toggleFilterMenu(e) {
    if (e) e.stopPropagation();
    const menu = document.getElementById('v2-filter-submenu');
    const btn = document.getElementById('filter-menu-btn');
    
    const isShowing = menu.style.display === 'flex';
    
    menu.style.display = isShowing ? 'none' : 'flex';
    btn.classList.toggle('active', !isShowing);
};

export function syncCanvasFilters() {
    const query = document.getElementById('canvas-filter-input')?.value.toLowerCase().trim() || "";
    const statusF = document.getElementById('filter-scoped')?.value || ""; 
    const typeF = document.getElementById('filter-type')?.value || "";
    const appF = document.getElementById('filter-app')?.value || "";
    const assigneeF = document.getElementById('filter-assignee')?.value || "";
    const dataTagF = document.getElementById('filter-data-tag')?.value || "";

    state.canvasMatches = [];
    const nodes = document.querySelectorAll('.v2-node-card');
    
    // 💡 Determine if we are actively filtering right now
    const isFiltering = !!(query || statusF || typeF || appF || assigneeF || dataTagF);

    nodes.forEach(node => {
        const resId = node.id.replace('v2-node-', '');
        const res = OL.getResourceById(resId);
        if (!res) return;

        // --- CRITERIA CHECKS ---
        const matchesQuery = !query || res.name.toLowerCase().includes(query);
        const matchesType = !typeF || res.type === typeF;
        const matchesApp = !appF || (res.steps || []).some(s => s.appName === appF);
        // Update this specific block inside OL.syncCanvasFilters

        const matchesAssignee = !assigneeF || (res.steps || []).some(s => {
            // 🛡️ THE SHIELD: If step is null or undefined, skip it safely
            if (!s) return false; 

            // 1. Check the new 'assignees' array (Multi-select)
            const inArray = Array.isArray(s.assignees) && s.assignees.some(a => {
                if (!a) return false;
                return (a.name || a) === assigneeF;
            });
            
            // 2. Check the legacy 'assigneeName' string (as a fallback)
            const isLegacyMatch = s.assigneeName === assigneeF;

            return inArray || isLegacyMatch;
        });
         

        // 🚀 STATUS CHECK (Scoped vs Unscoped)
        let matchesStatus = true;
        const isInScope = !!OL.isResourceInScope(resId);
        if (statusF === "scoped") matchesStatus = isInScope;
        if (statusF === "unscoped") matchesStatus = !isInScope;

        const matchesDataTag = !dataTagF || (res.steps || []).some(s => 
            (s.datapoints || []).some(d => d.id === dataTagF)
        );

        // --- FINAL DECISION ---
        const isMatch = matchesQuery && matchesType && matchesApp && matchesAssignee 
        && matchesStatus && matchesDataTag;

        if (isMatch) {
            node.classList.remove('node-dimmed', 'filter-hidden'); // Ensure it's visible
            node.classList.add('search-match');
            
            // Only add to navigation if it's on the canvas
            if (node.closest('#v2-node-layer')) {
                state.canvasMatches.push(node.id);
            }
        } else {
            node.classList.remove('search-match', 'search-active');
            // 🚀 If we are filtering, DIM the non-matches. If not, reset them.
            if (isFiltering) {
                node.classList.add('node-dimmed');
            } else {
                node.classList.remove('node-dimmed');
            }
        }
    });

    // --- UI COUNTER & NAV ---
    const nav = document.getElementById('search-nav-controls');
    const countLabel = document.getElementById('canvas-match-count');

    if (isFiltering && state.canvasMatches.length > 0) {
        nav.classList.add('is-visible');
        if (state.currentCanvasMatchIdx === -1) state.currentCanvasMatchIdx = 0;
        countLabel.innerText = `${state.currentCanvasMatchIdx + 1}/${state.canvasMatches.length}`;
    } else {
        nav.classList.remove('is-visible');
    }

    // Update lines (which now handle dimming internally)
    if (window.OL.drawConnections) OL.drawConnections();
};

export function centerNextCanvasMatch() {
    if (state.canvasMatches.length === 0) return;

    // Cycle through indices
    state.currentCanvasMatchIdx = (state.currentCanvasMatchIdx + 1) % state.canvasMatches.length;
    const targetId = state.canvasMatches[state.currentCanvasMatchIdx];
    
    document.getElementById('canvas-match-count').innerText = 
        `${state.currentCanvasMatchIdx + 1}/${state.canvasMatches.length}`;

    OL.centerCanvasNode(targetId);
};

export function centerPrevCanvasMatch() {
    if (!state.canvasMatches || state.canvasMatches.length === 0) return;

    state.currentCanvasMatchIdx--;
    if (state.currentCanvasMatchIdx < 0) {
        state.currentCanvasMatchIdx = state.canvasMatches.length - 1;
    }
    
    const targetId = state.canvasMatches[state.currentCanvasMatchIdx];
    
    // Update UI Counter
    const countLabel = document.getElementById('canvas-match-count');
    if (countLabel) {
        countLabel.innerText = `${state.currentCanvasMatchIdx + 1}/${state.canvasMatches.length}`;
    }

    OL.centerCanvasNode(targetId);
};

export function centerCanvasNode(nodeId) {
    let nodeEl = document.getElementById(nodeId) || document.getElementById(`v2-node-${nodeId}`);
    
    // The current flowchart names its cards fv-card-<id>-<workflow> and tags them with data-res-id, so look for
    // that too. (The old v2-node-<id> names above no longer exist in the flowchart.)
    if (!nodeEl) {
        const safeId = (window.CSS && CSS.escape) ? CSS.escape(String(nodeId)) : String(nodeId).replace(/["\\]/g, '\\$&');
        nodeEl = document.querySelector(`.fv-card[data-res-id="${safeId}"]`) || document.getElementById(`wb-node-${nodeId}`);
        if (nodeEl && nodeEl.classList.contains('fv-card')) {
            nodeEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
            document.querySelectorAll('.fv-card.search-active').forEach(el => el.classList.remove('search-active'));
            nodeEl.classList.add('search-active');
            return;
        }
    }

    if (!nodeEl) {
      console.warn("❌ Centering failed: Could not find element with ID", nodeId);
      return;
    }
    
    // 1. 🔍 THE AUTO-OPEN CHECK
    // Check if the node is inside a tray/sidebar
    const workbench = document.getElementById('v2-workbench-sidebar');
    const shelf = document.getElementById('global-shelf');

    // 1. 🔍 THE AUTO-OPEN CHECK
    const viewport = document.getElementById('v2-viewport');

    // Workbench Check
    if (nodeEl.closest('#v2-workbench-sidebar')) {
        if (viewport.classList.contains('tray-closed')) {
            OL.toggleWorkbenchTray();
        }
    }

    // 🚀 ADDED: Global Shelf Check
    if (nodeEl.closest('#global-shelf')) {
        const shelf = document.getElementById('global-shelf');
        // If you have a specific class or style that hides the shelf, toggle it here
        // Example: if (shelf.style.display === 'none') shelf.style.display = 'block';
        
        // Smooth scroll to the item in the shelf list
        nodeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    // If it's in the workbench, make sure the workbench is open
    if (nodeEl.closest('#v2-workbench-sidebar')) {
        if (viewport.classList.contains('tray-closed')) {
            console.log("📂 Auto-opening Workbench for search match...");
            OL.toggleWorkbenchTray(); // Use your existing toggle function
        }
    }
    
    // 2. 🎯 SNAP TO CENTER (Only if it's on the Canvas)
    if (nodeEl.closest('#v2-node-layer')) {
        const nodeX = parseFloat(nodeEl.style.left) || 0;
        const nodeY = parseFloat(nodeEl.style.top) || 0;
        const viewW = viewport ? viewport.offsetWidth : window.innerWidth;
        const viewH = viewport ? viewport.offsetHeight : window.innerHeight;

        const moveX = (viewW / 2) - (nodeX + (nodeEl.offsetWidth / 2));
        const moveY = (viewH / 2) - (nodeY + (nodeEl.offsetHeight / 2));

        const layer = document.getElementById('v2-node-layer');
        if (layer) {
            layer.style.transition = "transform 0.5s cubic-bezier(0.2, 0.8, 0.2, 1)";
            layer.style.transform = `translate(${moveX}px, ${moveY}px)`;
        }
    } else {
        // 💫 If it's in a sidebar, just wiggle/highlight it since we can't "center" it
        nodeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }

    // 3. ✨ VISUAL FOCUS
    document.querySelectorAll('.v2-node-card').forEach(n => n.classList.remove('search-focus'));
    nodeEl.classList.add('search-focus');
};

export function refreshFilterDropdowns() {
    const client = getActiveClient();
    const apps = client?.projectData?.localApps || [];
    const team = [
        ...(state.master.teamMembers || []), 
        ...(client?.projectData?.teamMembers || []),
        { name: 'Client 1' }, { name: 'Client 2' } // Include your Ghost Roles
    ];

    const appSelect = document.getElementById('filter-app');
    const assigneeSelect = document.getElementById('filter-assignee');

    if (appSelect) {
        appSelect.innerHTML = `<option value="">All Apps</option>` + 
            apps.map(a => `<option value="${esc(a.name)}">${esc(a.name)}</option>`).join('');
    }

    if (assigneeSelect) {
        assigneeSelect.innerHTML = `<option value="">All Owners</option>` + 
            team.map(t => `<option value="${esc(t.name)}">${esc(t.name)}</option>`).join('');
    }
};

export function clearAllFilters() {
    // 1. 📝 CLEAR THE INPUTS
    const searchInput = document.getElementById('canvas-filter-input');
    if (searchInput) searchInput.value = "";
    
    const selects = document.querySelectorAll('#v2-filter-submenu select');
    selects.forEach(select => { select.selectedIndex = 0; });

    // 2. 🚀 REMOVE ALL CSS CLASSES
    const allNodes = document.querySelectorAll('.v2-node-card');
    allNodes.forEach(node => {
        node.classList.remove('search-match', 'search-active', 'filter-hidden', 'node-dimmed', 'search-focus');
    });

    // 3. 🗺️ RESET NAVIGATION & UI
    state.canvasMatches = [];
    state.currentCanvasMatchIdx = -1;
    
    // Reset the "1/5" counter text
    const countLabel = document.getElementById('canvas-match-count');
    if (countLabel) countLabel.innerText = "0/0";

    // Hide the navigation row
    const nav = document.getElementById('search-nav-controls');
    if (nav) nav.classList.remove('is-visible');

    // Reset the "active filter" count pill on the main button
    const countPill = document.getElementById('active-filter-count');
    if (countPill) {
        countPill.innerText = "0";
        countPill.style.display = 'none';
    }

    // Close the submenu if open
    const filterMenu = document.getElementById('v2-filter-submenu');
    if (filterMenu) filterMenu.style.display = 'none';
    const filterBtn = document.getElementById('filter-menu-btn');
    if (filterBtn) filterBtn.classList.remove('active');

    // 4. 🔗 RESTORE CONNECTIONS
    document.querySelectorAll('#v2-connections path').forEach(path => {
        path.style.opacity = "0.7";
    });

    // 5. 🔄 FINAL SYNC
    OL.syncCanvasFilters(); 
    console.log("✨ Canvas and Search Bar fully reset.");

    // 6. 🚀 RESET SCROLL & VIEWPORT POSITION
    const nodeLayer = document.getElementById('v2-node-layer');
    const stageLayer = document.getElementById('v2-stage-layer');
    const lineGroup = document.getElementById('line-group');

    if (nodeLayer) {
        nodeLayer.classList.remove('canvas-dimmed');
        // Reset the CSS translation (centering) applied during search
        nodeLayer.style.transform = "translate(0, 0)"; 
        nodeLayer.style.transition = "transform 0.3s ease"; // Smooth snap back
    }

    if (stageLayer) {
        stageLayer.style.transform = "translate(0, 0)";
        stageLayer.style.transition = "transform 0.3s ease";
    }

    // 🔗 Restore all connection lines to full visibility
    if (lineGroup) {
        const paths = lineGroup.querySelectorAll('path');
        paths.forEach(p => {
            p.style.opacity = "0.7"; // Your default opacity
            p.style.strokeWidth = "2px";
        });
    }

    // Reset the "active trace" logic so highlight flows disappear
    state.v2.activeTrace = null;
    state.v2.highlightedIds = [];

    // Trigger one final redraw of the visualizer to snap everything into place
    OL.renderVisualizer();
};

export async function addLinkToStep(resId, stepId, linkId, linkName, type) {
    const res = OL.getResourceById(resId);
    if (!res) return;
    const step = (res.steps || []).find(s => String(s.id) === String(stepId));
    if (!step) return;

    if (step.links?.some(l => l.id === linkId)) return; // already linked

    const relType = await OL.promptLinkType(linkName);
    if (!relType) return; // user cancelled

    if (!step.links) step.links = [];
    step.links.push({ id: linkId, name: linkName, type, relType });

    await OL.persist();

    const overlay = document.getElementById(`resource-results-${stepId}`);
    if (overlay) overlay.style.display = 'none';

    OL._fvRefreshInspector(resId, stepId);
};

export function promptLinkType(name) {
    return new Promise(resolve => {
        const id = 'link-type-picker-' + Date.now();
        const html = `
            <div class="modal-head">
                <div class="modal-title-text">How is "${esc(name)}" used?</div>
            </div>
            <div class="modal-body">
                <div style="display:flex; flex-direction:column; gap:8px;">
                    ${[
                        { key: 'triggers',  icon: 'zap',           label: 'Triggers',  desc: 'This step fires or sends this asset',        color: '#f59e0b' },
                        { key: 'requires',  icon: 'arrow-down-to-line', label: 'Requires',  desc: 'This step needs this asset to run',          color: '#38bdf8' },
                        { key: 'produces',  icon: 'arrow-up-from-line', label: 'Produces',  desc: 'This step creates or outputs this asset',    color: '#10b981' },
                        { key: 'references',icon: 'link-2',        label: 'References', desc: 'This step refers to or reads from this asset', color: '#a78bfa' },
                    ].map(t => `
                        <div onclick="window._resolveLinkType('${t.key}')"
                             style="display:flex; align-items:center; gap:12px; padding:12px;
                                    border:1px solid var(--line); border-radius:8px; cursor:pointer;
                                    transition:all 0.15s;"
                             onmouseover="this.style.borderColor='${t.color}'; this.style.background='${t.color}18';"
                             onmouseout="this.style.borderColor='var(--line)'; this.style.background='transparent';">
                            <div style="width:32px; height:32px; border-radius:6px; flex-shrink:0;
                                        background:${t.color}18; border:1px solid ${t.color}44;
                                        display:flex; align-items:center; justify-content:center;">
                                <i data-lucide="${t.icon}" style="width:16px; height:16px; color:${t.color};"></i>
                            </div>
                            <div>
                                <div style="font-weight:600; font-size:13px;">${t.label}</div>
                                <div class="tiny muted">${t.desc}</div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
        window._resolveLinkType = (val) => {
            delete window._resolveLinkType;
            OL.closeModal();
            resolve(val);
        };
        openModal(html);
        if (window.lucide) lucide.createIcons();
    });
};

export async function removeStepLink(resId, stepId, linkIdx) {
    const res = OL.getResourceById(resId);
    if (!res) return;

    // Find the specific step
    const step = (res.steps || []).find(s => String(s.id) === String(stepId));
    
    if (step && step.links) {
        // Remove the item at the specific index
        step.links.splice(linkIdx, 1);
        
        // Save state
        await OL.persist();
        
        // 🔄 Immediate UI Refresh
        console.log("🗑️ Attachment removed from step:", stepId);
        OL._fvRefreshInspector(resId, stepId);
    }
};

export function renderLogicBlock(resId, stepId, dir, i, logic, allOptions) {
    const myFullId = `${resId}-${stepId}`; 
    const targetId = dir === 'out' ? (logic.targetId || "") : (logic.sourceId || "");
    const isReadOnly = dir === 'in';
    
    let displayLabel = '-- Select Step --';

    if (targetId) {
        if (targetId === myFullId) {
            displayLabel = '[Current Step / Loopback]';
        } else {
            // 🚀 THE FIX: Robust Parsing for IDs with multiple hyphens
            // This finds the LAST hyphen to separate Resource ID from Step ID
            const lastHyphenIdx = OL._refSplitIdx(String(targetId));
            const tResId = targetId.substring(0, lastHyphenIdx);
            const tStepId = targetId.substring(lastHyphenIdx + 1);
            
            const data = OL.getCurrentProjectData();
            const targetRes = data.resources.find(r => String(r.id) === String(tResId));
            
            if (targetRes) {
                // Find by unique ID string
                const targetStep = (targetRes.steps || []).find(s => String(s.id) === String(tStepId));
                
                // Fallback: If it's old index-based data
                const finalStep = targetStep || targetRes.steps[parseInt(tStepId)];
                
                const locationPrefix = targetRes.isTopShelf ? 'Top shelf: ' : (targetRes.isGlobal ? 'Global: ' : 'Local: ');
                displayLabel = `${locationPrefix}${targetRes.name} > ${finalStep?.name || 'Unnamed Step'}`;
            } else {
                displayLabel = 'Missing Resource';
            }
        }
    }

    const isLoop = (logic.type === 'loop') || (String(targetId) === String(myFullId));
    const isNextStep = logic.type === 'next';
    const isDelay = logic.type === 'delay';

    return `
        <div class="logic-item ${isReadOnly ? 'is-readonly' : ''}" 
             style="border-left: 3px solid ${isLoop ? 'var(--warning)' : (dir === 'out' ? 'var(--accent)' : '#4a90e2')}; 
                    padding: 12px; margin-bottom: 10px; position: relative; background: rgba(255,255,255,0.03); border-radius: 6px;">
            
            <div style="display:flex; justify-content:space-between; align-items:flex-start; margin-bottom:6px; gap: 8px;">
                <div style="flex-grow: 1;">
                    <div class="section-label tiny" style="margin-bottom: 4px; color: ${isReadOnly ? 'var(--text-muted)' : 'var(--text-main)'}; font-weight: bold; letter-spacing: 0.5px;">
                        ${dir === 'out' ? 'OUTGOING OUTPUT' : 'INCOMING INPUT'} ${isReadOnly ? '<i data-lucide="lock" style="width:11px;height:11px;display:inline-block;vertical-align:middle;"></i>' : ''}
                    </div>

                    ${dir === 'out' ? `
                        <select class="modal-input tiny" style="margin:0; height:24px;" onchange="OL.updateStepLogic('${resId}', '${stepId}', '${dir}', ${i}, 'type', this.value)">
                            <option value="next" ${isNextStep ? 'selected' : ''}>➔ Next Step</option>
                            <option value="link" ${!isLoop ? 'selected' : ''}>Standard Link</option>
                            <option value="loop" ${isLoop ? 'selected' : ''}>Loop/Repeat</option>
                            <option value="delay" ${isDelay ? 'selected' : ''}> Wait For</option>
                        </select>
                    ` : ''}
                </div>

                ${!isReadOnly ? `
                    <button class="logic-delete-btn" onclick="OL.removeStepLogic('${resId}', '${stepId}', '${dir}', ${i})" title="Remove Rule">×</button>
                ` : ''}
            </div>

            <div style="background: rgba(0,0,0,0.2); padding: 6px 8px; border-radius: 4px; margin-bottom: 8px; display: flex; align-items: center; justify-content: space-between; border: 1px solid var(--line);">
                <span style="font-size: 10px; color: var(--text-main);">${esc(displayLabel)}</span>
                ${targetId ? `<button class="logic-jump-btn" onclick="OL.centerCanvasNode('${String(targetId).substring(0, OL._refSplitIdx(targetId))}')" title="Jump to Card"><i data-lucide="target" style="width:14px;height:14px;display:inline-block;vertical-align:middle;"></i></button>` : ''}
            </div>

            <input class="modal-input tiny" value="${esc(logic.rule || '')}" 
                   ${isReadOnly ? 'readonly' : ''}
                   placeholder="${isReadOnly ? 'No condition' : 'Condition (e.g. If Approved)'}" 
                   style="width: 100%; margin-bottom: 8px; ${isReadOnly ? 'border-color: transparent; background: transparent; pointer-events: none; opacity: 0.6;' : ''}"
                   onblur="OL.updateStepLogic('${resId}', '${stepId}', '${dir}', ${i}, 'rule', this.value)">
            
            ${!isReadOnly ? `
                <div class="search-map-container" style="position:relative;">
                    <input type="text" class="modal-input tiny" 
                           placeholder="Search target resource/step..." 
                           onfocus="OL.filterLogicTargetSearch('${resId}', '${stepId}', '${dir}', ${i}, '')"
                           oninput="OL.filterLogicTargetSearch('${resId}', '${stepId}', '${dir}', ${i}, this.value)">
                    <div id="logic-search-results-${resId}-${stepId}-${i}" class="search-results-overlay" style="max-height: 200px; overflow-y: auto;"></div>
                </div>
            ` : ''}

            ${isLoop && dir === 'out' ? `
                <div style="margin-top:10px; padding-top: 8px; border-top: 1px dashed rgba(255,255,255,0.1);">
                    <div class="section-label" style="font-size:8px; color: var(--warning);">LOOP LIMIT / EXIT CRITERIA</div>
                    <input class="modal-input tiny" value="${esc(logic.loopLimit || '')}" 
                           placeholder="e.g. 3 times..." 
                           style="border-style:dashed; color: var(--warning); border-color: var(--warning);"
                           onblur="OL.updateStepLogic('${resId}', '${stepId}', '${dir}', ${i}, 'loopLimit', this.value)">
                </div>
            ` : ''}
        </div>
    `;
};

export function filterLogicTargetSearch(resId, stepId, dir, logicIdx, query) {
    const listEl = document.getElementById(`logic-search-results-${resId}-${stepId}-${logicIdx}`);
    if (!listEl) return;

    const q = (query || "").toLowerCase().trim();
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];
    const myFullId = `${resId}-${stepId}`;

    // 1. Get all resources that actually have steps defined
    const activeResources = resources.filter(res => (res.steps || []).length > 0);

    let html = "";

    activeResources.forEach(res => {
        // Identify physical location
        const familyPrefix = res.isTopShelf ? '[SHELF] ' : (res.isGlobal ? '[WORKBENCH] ' : '[CANVAS] ');
        
        // Filter steps within this resource
        const matchedSteps = res.steps.filter((s, idx) => {
            return res.name.toLowerCase().includes(q) || (s.name || "").toLowerCase().includes(q);
        });

        if (matchedSteps.length > 0) {
            html += `<div class="search-category-label" style="background: rgba(var(--accent-rgb), 0.1); color: var(--accent); padding: 4px 8px; font-size: 10px; margin-top: 5px; border-radius: 4px; font-weight:bold;">${familyPrefix}${esc(res.name)}</div>`;

            matchedSteps.forEach((s) => {
                // Construct the ID: [ResourceID]-[StepID]
                const targetFullId = `${res.id}-${s.id}`; 
                const stepName = s.name || `Unnamed Step`;
                const isSelf = targetFullId === myFullId;

                html += `
                    <div class="search-result-item" 
                        style="padding-left: 20px; font-size: 11px; display: flex; justify-content: space-between; align-items:center;"
                        onmousedown="event.preventDefault(); OL.updateStepTarget('${resId}', '${stepId}', '${dir}', ${logicIdx}, '${targetFullId}')">
                        <span>• ${esc(stepName)}</span>
                        ${isSelf ? '<span style="font-size:8px; background:var(--warning); color:black; padding:1px 4px; border-radius:3px;">LOOP</span>' : ''}
                    </div>
                `;
            });
        }
    });

    listEl.innerHTML = html || '<div class="search-result-item muted">No matches found.</div>';
    listEl.style.display = 'block';

    // Auto-close overlay when clicking elsewhere
    const closeListener = (e) => {
        if (!listEl.contains(e.target) && e.target.tagName !== 'INPUT') {
            listEl.style.display = 'none';
            document.removeEventListener('mousedown', closeListener);
        }
    };
    document.addEventListener('mousedown', closeListener);
};

export function getAllStepOptions() {
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];
    const stages = data.stages || [];
    let options = [];

    // 1. Filter out Resources that have 0 steps first
    const activeResources = resources.filter(res => res.steps && res.steps.length > 0);

    stages.forEach(stage => {
        // 2. Find only resources that belong to this stage AND have steps
        const stageResources = activeResources.filter(r => r.stageId === stage.id);
        
        // 🚀 THE FIX: If this stage has no resources with steps, skip the stage header entirely
        if (stageResources.length === 0) return;

        // 📂 Add the STAGE header
        options.push({ id: 'header', label: `${stage.name.toUpperCase()}`, isHeader: true });

        stageResources.forEach(res => {
            const family = activeResources.filter(r => r.originId === res.originId);
            const partNum = family.length > 1 ? ` (${family.findIndex(r => r.id === res.id) + 1}/${family.length})` : '';
            
            // 📦 Add the RESOURCE (Indented level 1)
            options.push({ id: 'header', label: `\u00A0\u00A0${res.name}${partNum}`, isHeader: true });

            // ⚡ Add the STEPS (Indented level 2)
            res.steps.forEach((step, idx) => {
                options.push({
                    id: `${res.id}-${idx}`,
                    label: `\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0• ${step.name || 'Step ' + (idx + 1)}`
                });
            });
        });
    });

    return options;
};

// ➕ Add Logic to a Step
export function addStepLogic(resId, stepId, direction) {
    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(resId));
    if (!res) return;

    const step = res.steps.find(s => String(s.id) === String(stepId));
    if (!step) return;

    // 1. Initialize logic if it doesn't exist, and make sure BOTH arrays exist.
    // Older steps can have a logic object that is missing 'in' or 'out'; pushing onto undefined threw
    // and silently added nothing.
    if (!step.logic) step.logic = { in: [], out: [] };
    if (!Array.isArray(step.logic.in)) step.logic.in = [];
    if (!Array.isArray(step.logic.out)) step.logic.out = [];
    
    // 2. Push a clean new logic object
    step.logic[direction].push({
        type: 'next',
        rule: '',
        condition: "If...",
        targetId: null,
        action: "Go to Step"
    });

    // 3. Save in the background and redraw RIGHT AWAY. persist() waits ~1.5s before it writes and only
    // resolves after the database write, so redrawing inside .then() made the new output appear to do nothing
    // (and a reload in that window lost it).
    if (direction === 'out') step.noAutoNext = true;   // a hand-added output: don't also auto-add the default next link
    OL.persist();
    OL._fvRefreshInspector(resId, stepId);
    refreshFlowMap(resId, stepId);
};

// The resources-grid "inline step editor" drawer draws its own copy of a step's logic rows (with their indexes).
// The handlers below only redrew the inspector panel, so after removing or retargeting a row the drawer kept showing
// the OLD rows and indexes: a later pick then pointed at a row that no longer existed. Redraw the drawer if it is open.
function refreshInlineStepEditor(resId, stepId) {
    try {
        const drawer = document.getElementById(`fvi-inline-step-editor-${stepId}`);
        if (drawer && drawer.style.display === 'block' && typeof OL.toggleInlineStepEditor === 'function') {
            OL.toggleInlineStepEditor(resId, stepId);   // closes it
            OL.toggleInlineStepEditor(resId, stepId);   // and reopens it with the current rows
        }
    } catch (e) { console.warn('Could not refresh the step editor:', e); }
}

// The flow map is deliberately left out of the automatic page redraw (core/live-refresh.js), so a change made in the
// inspector has to ask for it. renderVisualizer reopens the resource's step LIST, so go back to the step afterwards.
function refreshFlowMap(resId, stepId) {
    if (!window.location.hash.includes('visualizer')) return;
    try {
        OL.renderVisualizer();
        if (stepId) requestAnimationFrame(() => requestAnimationFrame(() => OL.openInspector(resId, stepId, 'steps')));
    } catch (e) { console.warn('Could not redraw the flow map:', e); }
}

// 💾 Update Logic Value (Rule or Target)
export async function updateStepLogic(resId, stepTarget, direction, logicIdx, field, value) {
    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(resId));
    
    // 🎯 FIX: ID-Aware lookup
    let step = res?.steps.find(s => String(s.id) === String(stepTarget));
    if (!step && isFinite(stepTarget)) step = res?.steps[stepTarget];
    
    if (step && step.logic?.[direction]?.[parseInt(logicIdx)]) {
        step.logic[direction][parseInt(logicIdx)][field] = value;

        OL.syncLogicPorts();
        const saving = OL.persist(); 
        
        // Use requestAnimationFrame for smooth line updates
        requestAnimationFrame(() => {
            if (typeof OL.drawConnections === 'function') OL.drawConnections();
        });
        if (field === 'type') { refreshInlineStepEditor(resId, step.id); refreshFlowMap(resId, step.id); }
        await saving;
    }
};

export async function removeStepLogic(resId, stepTarget, direction, logicIdx) {
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];
    const res = resources.find(r => String(r.id) === String(resId));
    
    // 🎯 ID-Aware lookup
    let step = res?.steps.find(s => String(s.id) === String(stepTarget));
    if (!step && isFinite(stepTarget)) step = res?.steps[stepTarget];

    if (!step || !step.logic) return;

    // 1. 🔍 IDENTIFY THE PARTNER before deleting
    const itemToRemove = (step.logic[direction] || [])[logicIdx];
    if (!itemToRemove) { refreshInlineStepEditor(resId, step.id); return; }   // already gone; just show what is really there
    const myFullId = `${resId}-${step.id}`;
    
    // If we're deleting an Output, the partner is the TargetId. 
    // If we're deleting an Input, the partner is the SourceId.
    const partnerFullId = direction === 'out' ? itemToRemove.targetId : itemToRemove.sourceId;

    if (partnerFullId) {
        const lastHyphen = OL._refSplitIdx(String(partnerFullId));
        const pResId = partnerFullId.substring(0, lastHyphen);
        const pStepId = partnerFullId.substring(lastHyphen + 1);
        
        const partnerRes = resources.find(r => String(r.id) === String(pResId));
        const partnerStep = partnerRes?.steps.find(s => String(s.id) === String(pStepId));

        if (partnerStep && partnerStep.logic) {
            // 🧹 Clean the mirror side
            if (direction === 'out') {
                // We are 'Out', so remove the 'In' from the target
                partnerStep.logic.in = (partnerStep.logic.in || []).filter(l => l.sourceId !== myFullId);
            } else {
                // We are 'In', so remove the 'Out' from the source
                partnerStep.logic.out = (partnerStep.logic.out || []).filter(l => l.targetId !== myFullId);
            }
        }
    }

    // 2. 🔥 DELETE THE LOCAL RULE
    step.logic[direction].splice(logicIdx, 1);
    if (direction === 'out') step.noAutoNext = true;   // removed on purpose: the renderer must not re-add the default next link
    
    // 3. 💾 PERSIST (background) & REFRESH right away
    const saving = OL.persist(); 
    
    // Draw connections to clear the lines from the map
    if (typeof OL.drawConnections === 'function') OL.drawConnections();
    
    // Refresh the inspector to show the rule is gone
    OL.openInspector(resId, step.id); 
    refreshInlineStepEditor(resId, step.id);
    refreshFlowMap(resId, step.id);
    console.log(`🧹 Ghost link removed from ${partnerFullId}`);
    await saving;
};

export async function updateStepTarget(resId, stepId, direction, logicIdx, newPartnerFullId) {
    const data = OL.getCurrentProjectData();
    const res = data.resources.find(r => String(r.id) === String(resId));
    if (!res) return;

    // 🎯 1. FIND THE STEP BY ID (Not Index)
    // This ensures we are saving to the correct step even if the list order changed
    const step = res.steps.find(s => String(s.id) === String(stepId));
    if (!step || !step.logic) {
        console.error("❌ Step logic block not found for stepId:", stepId);
        return;
    }

    if (!Array.isArray(step.logic[direction])) step.logic[direction] = [];
    let item = step.logic[direction][parseInt(logicIdx)];
    if (!item) {
        // The row this pick was made against is gone (the list changed since it was drawn). Don't throw and lose
        // the pick: add the link as a new row, then redraw so the screen shows what is really saved.
        item = { type: 'next', targetId: null, rule: '' };
        step.logic[direction].push(item);
        console.warn(`Logic row ${logicIdx} no longer existed on step ${stepId}; added it as a new row.`);
    }
    const myFullId = `${res.id}-${stepId}`;
    if (direction === 'out') step.noAutoNext = true;   // outputs are being managed by hand

    console.log(`🔗 Saving Logic: [${direction}] at index ${logicIdx} set to target ${newPartnerFullId}`);

    if (direction === 'out') {
        item.targetId = String(newPartnerFullId);
        // Automatic Loop Detection
        item.type = (newPartnerFullId === myFullId) ? 'loop' : 'link';
    } else {
        item.sourceId = String(newPartnerFullId);
    }

    // 💾 2. PERSIST (in the background; the screen below updates immediately)
    OL.syncLogicPorts(); 
    const saving = OL.persist();
    
    // 🧹 3. UI CLEANUP
    // Close the specific search overlay
    const overlay = document.getElementById(`logic-search-results-${resId}-${stepId}-${logicIdx}`);
    if (overlay) overlay.style.display = 'none';

    // 🔄 4. REFRESH
    // Pass the unique stepId back to the inspector
    OL.openInspector(resId, stepId, 'steps');
    refreshInlineStepEditor(resId, stepId);
    refreshFlowMap(resId, stepId);
    await saving;
};

export function syncLogicPorts() {
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];

    // 1. Wipe all 'In' arrays to rebuild from 'Out' rules
    resources.forEach(res => {
        (res.steps || []).forEach(step => {
            if (step.logic) step.logic.in = []; 
        });
    });

    // 2. Rebuild 'In' links based on 'Out' rules
    resources.forEach(sourceRes => {
        sourceRes.steps?.forEach((step) => {
            if (!step.logic?.out) return;

            // Filter out rules that might have become invalid
            step.logic.out = step.logic.out.filter(outRule => {
                if (!outRule.targetId) return true; // Keep empty rules for editing

                // 🚀 ROBUST PARSING (Matches renderLogicBlock)
                const lastHyphenIdx = OL._refSplitIdx(String(outRule.targetId));
                if (lastHyphenIdx === -1) return false; // Invalid format

                const tResId = outRule.targetId.substring(0, lastHyphenIdx);
                const tStepId = outRule.targetId.substring(lastHyphenIdx + 1);
                
                const targetRes = resources.find(r => String(r.id) === String(tResId));
                if (!targetRes) return false; // Resource deleted? Drop the link.

                // Find step by ID or Index
                const targetStep = (targetRes.steps || []).find(s => String(s.id) === String(tStepId)) 
                                   || targetRes.steps[parseInt(tStepId)];

                if (targetStep) {
                    // It exists! Create the mirrored 'In' rule
                    if (!targetStep.logic) targetStep.logic = { in: [], out: [] };
                    targetStep.logic.in.push({
                        sourceId: `${sourceRes.id}-${step.id}`,
                        rule: outRule.rule || "",
                        type: outRule.type || "link"
                    });
                    return true;
                }
                
                return false; // Step deleted? Drop the link.
            });
        });
    });
};

export function updateStepLink(resId, stepIdx, direction, logicIdx, newTargetId) {
    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];

    const res = resources.find(r => String(r.id) === String(resId));
    const step = res?.steps?.[stepIdx];
    if (!step || !step.logic) return;

    const oldLogic = step.logic[direction][logicIdx];
    const oldTargetId = direction === 'out' ? oldLogic.targetId : oldLogic.sourceId;

    // 1. Clean up the "Old" partner
    if (oldTargetId) {
        this.clearMirrorLink(`${resId}-${stepIdx}`, oldTargetId);
    }

    // 2. Set the "New" link
    if (direction === 'out') {
        oldLogic.targetId = newTargetId;
    } else {
        oldLogic.sourceId = newTargetId;
    }

    // 3. Create the "New" mirror
    if (newTargetId) {
        this.createMirrorLink(`${resId}-${stepIdx}`, newTargetId, direction, oldLogic.rule);
    }

    OL.save();
    this.drawConnections();
    this.openInspector(resId, stepIdx); 
};

export function createMirrorLink(myFullId, partnerFullId, myDirection, myRule) {
    if (myFullId === partnerFullId) return; 

    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];

    const [pResId, pStepIdx] = partnerFullId.split('-');
    const partnerRes = resources.find(r => String(r.id) === String(pResId));
    const partnerStep = partnerRes?.steps?.[parseInt(pStepIdx)];
    
    if (!partnerStep) return;
    if (!partnerStep.logic) partnerStep.logic = { in: [], out: [] };

    const pDir = myDirection === 'out' ? 'in' : 'out';
    const key = pDir === 'in' ? 'sourceId' : 'targetId';

    // Add mirror link if it doesn't exist
    if (!partnerStep.logic[pDir].some(l => l[key] === myFullId)) {
        partnerStep.logic[pDir].push({ [key]: myFullId, rule: myRule, type: 'link' });
    }
};

export function clearMirrorLink(myFullId, partnerFullId) {
    if (myFullId === partnerFullId) return; 

    const data = OL.getCurrentProjectData();
    const resources = data.resources || [];

    const [pResId, pStepIdx] = partnerFullId.split('-');
    const pRes = resources.find(r => String(r.id) === String(pResId));
    const pStep = pRes?.steps?.[parseInt(pStepIdx)];

    if (pStep && pStep.logic) {
        pStep.logic.in = pStep.logic.in.filter(l => l.sourceId !== myFullId);
        pStep.logic.out = pStep.logic.out.filter(l => l.targetId !== myFullId);
    }
};

// Helper to find the X/Y of a card's edge
export function getCardConnectionPoint(resId, stepId, side) {
    const nodeEl = document.getElementById(`v2-node-${resId}`);
    const svgEl = document.getElementById('v2-connections');
    if (!nodeEl || !svgEl) return { x: 0, y: 0 };

    const stepFullId = String(stepId).includes(resId) ? stepId : `${resId}-${stepId}`;
    
    // 1. Identify specific port
    const isIntake = (side === 'left' || side === 'top');
    const portId = isIntake ? `port-in-${stepFullId}` : `port-out-${stepFullId}`;
    
    // 🔍 Try Icon -> then Step Row -> then Card Node
    let targetEl = document.getElementById(portId) || 
                   document.querySelector(`[data-step-id="${stepFullId}"]`) || 
                   nodeEl;

    const isIcon = targetEl.classList.contains('step-logic-icon');
    const isStaticShelf = !!targetEl.closest('#global-shelf');
    
    // 2. Get Geometry
    const rect = targetEl.getBoundingClientRect();
    const svgRect = svgEl.getBoundingClientRect();
    const zoom = isStaticShelf ? 1 : (OL.state.v2.zoom || 1);

    // 📐 THE PRECISION MATH
    // Calculate Y: Always the vertical center of the element
    const y = (rect.top - svgRect.top + (rect.height / 2)) / zoom;
    
    // Calculate X: 
    let x;
    if (isIcon) {
        // If it's the λ icon, we DO want the center of that tiny circle
        x = (rect.left - svgRect.left + (rect.width / 2)) / zoom;
    } else {
        // 🎯 THE FIX: If we fell back to the Row or Card, use the EXTERIOR EDGES
        if (side === 'left' || side === 'top') {
            x = (rect.left - svgRect.left) / zoom; // Flush Left
        } else {
            x = (rect.right - svgRect.left) / zoom; // Flush Right
        }
    }

    return { x, y };
};

export function drawConnections() {
    const svg = document.getElementById('v2-connections');
    const lineGroup = document.getElementById('line-group');
    const shelfLineGroup = document.getElementById('shelf-line-group');
    const shelfEl = document.getElementById('global-shelf');
    if (!svg || !lineGroup) return;

    // 🧹 1. RESET
    lineGroup.innerHTML = ''; 
    if (shelfLineGroup) shelfLineGroup.innerHTML = '';

    // 🕵️ 2. DATA LOAD
    const data = OL.getCurrentProjectData();
    const resources = data?.resources || []; 
    const trace = state.v2?.activeTrace;
    const highlightedIds = (state.v2?.highlightedIds || []).map(id => String(id));
    const zoom = state.v2.zoom || 1;

    if (trace && !trace.resId && !trace.mode) return;

    // 🔄 3. MAIN LOOP
    resources.forEach(sourceRes => {
        if (!sourceRes || !sourceRes.steps) return;
        const sourceResId = String(sourceRes.id); 
        const sourceEl = document.getElementById(`v2-node-${sourceResId}`);
        if (sourceEl && sourceEl.classList.contains('filter-hidden')) return;

        sourceRes.steps.forEach((step) => {
            if (!step.logic?.out) return;

            step.logic.out.forEach(outLogic => {
                if (!outLogic?.targetId) return;

                // 🚀 ROBUST PARSER (Correctly handles multiple hyphens)
                const targetFullId = String(outLogic.targetId);
                const lastHyphen = OL._refSplitIdx(targetFullId);
                if (lastHyphen === -1) return; // Malformed ID

                const targetResId = targetFullId.substring(0, lastHyphen);
                const targetStepId = targetFullId.substring(lastHyphen + 1);

                let shouldDraw = false;

                // --- 🚦 TRACE RULES ---
                const hasTrace = !!(trace && trace.mode && trace.resId);

                if (hasTrace) {
                    const mode = trace.mode;
                    const focusId = String(trace.resId);

                    // 📥 INPUTS: Draw if the target is our focused card
                    if (mode === 'in' && targetResId === focusId) {
                        shouldDraw = true;
                    }
                    // 📤 OUTPUTS: Draw if the source is our focused card
                    else if (mode === 'out' && sourceResId === focusId) {
                        shouldDraw = true;
                    }
                    // ↔️ BOTH: Draw if either side matches
                    else if (mode === 'both' && (sourceResId === focusId || targetResId === focusId)) {
                        shouldDraw = true;
                    }
                    // ⏪⏩ RECURSIVE FLOWS: Draw if both IDs are in the pre-calculated highlight list
                    else if ((mode === 'trace-start' || mode === 'trace-end') && 
                            highlightedIds.includes(sourceResId) && 
                            highlightedIds.includes(targetResId)) {
                        shouldDraw = true;
                    }
                } else {
                    // Keep it clean if no trace is active
                    shouldDraw = false;
                }

                if (shouldDraw) {
                    const targetRes = resources.find(r => String(r.id) === targetResId);
                    const targetEl = document.getElementById(`v2-node-${targetResId}`);
                    
                    if (!targetRes || (targetEl && targetEl.classList.contains('filter-hidden'))) return;

                    let start, end, sSide, tSide;

                    // 📐 4. PORT LOGIC
                    const isSourceTrulyGlobal = (!!sourceRes.isGlobal || !!sourceRes.isTopShelf) && !sourceRes.coords;
                    const isTargetTrulyGlobal = (!!targetRes.isGlobal || !!targetRes.isTopShelf) && !targetRes.coords;

                    if (isSourceTrulyGlobal && !isTargetTrulyGlobal) {
                        tSide = 'top';
                        end = OL.getCardConnectionPoint(targetRes.id, targetStepId, tSide);
                        const sRect = sourceEl.getBoundingClientRect();
                        const svgRect = svg.getBoundingClientRect();
                        const visualMidX = sRect.left + (sRect.width / 2);
                        start = { x: (visualMidX - svgRect.left) / zoom, y: 0 };
                    } 
                    else if (!isSourceTrulyGlobal && isTargetTrulyGlobal) {
                        sSide = 'top';
                        start = OL.getCardConnectionPoint(sourceRes.id, step.id, sSide);
                        const tRect = targetEl.getBoundingClientRect();
                        const svgRect = svg.getBoundingClientRect();
                        const visualMidX = tRect.left + (tRect.width / 2);
                        end = { x: (visualMidX - svgRect.left) / zoom, y: 0 };
                    } 
                    else if (targetRes.coords && sourceRes.coords) {
                        const dx = targetRes.coords.x - sourceRes.coords.x;
                        const isVertical = Math.abs(dx) < 150; 
                        sSide = isVertical ? 'right' : (dx > 0 ? 'right' : 'left');
                        tSide = isVertical ? 'right' : (dx > 0 ? 'left' : 'right');

                        start = OL.getCardConnectionPoint(sourceRes.id, step.id, sSide);
                        end = OL.getCardConnectionPoint(targetResId, targetStepId, tSide);
                    }

                    // 🎢 5. DRAW PATH
                    if (start && end) {
                        let targetX = end.x, targetY = end.y;
                        const gap = 15; 
                        if (tSide === 'left') targetX -= gap;
                        if (tSide === 'right') targetX += gap;
                        if (tSide === 'top') targetY -= gap;
                        if (tSide === 'bottom') targetY += gap;

                        let d;
                        const absDx = Math.abs(targetX - start.x);
                        const absDy = Math.abs(targetY - start.y);

                        if (isSourceTrulyGlobal || isTargetTrulyGlobal) {
                            // Shelf curves: Horizontal start, vertical drop
                            const midY = (start.y + targetY) / 2;
                            d = `M ${start.x} ${start.y} C ${start.x} ${midY}, ${targetX} ${midY}, ${targetX} ${targetY}`;
                        } 
                        else if (sSide === tSide) {
                            // Same-side "C" curve (e.g. Loop)
                            const sweep = Math.min(100, absDy * 0.4 + 40); 
                            const direction = (sSide === 'right') ? 1 : -1;
                            d = `M ${start.x} ${start.y} C ${start.x + (sweep * direction)} ${start.y}, ${targetX + (sweep * direction)} ${targetY}, ${targetX} ${targetY}`;
                        } 
                        else {
                            // 🌊 Standard S-Curve (The one in your screenshot)
                            // 🎯 THE FIX: Force CP1.y to match start.y and CP2.y to match targetY
                            // This makes the line "plug in" horizontally to the icon.
                            const tension = Math.max(50, Math.min(absDx * 0.7, 180));
                            
                            const cp1x = start.x + (sSide === 'right' ? tension : -tension);
                            const cp2x = targetX + (tSide === 'right' ? tension : -tension);
                            
                            // We use start.y for CP1 and targetY for CP2 to prevent the "diagonal dive"
                            d = `M ${start.x} ${start.y} 
                                C ${cp1x} ${start.y}, 
                                  ${cp2x} ${targetY}, 
                                  ${targetX} ${targetY}`;
                        }
                        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                        path.setAttribute('d', d);
                        path.setAttribute('fill', 'none');
                        path.setAttribute('marker-end', 'url(#arrowhead)');
                        
                        const isGlobalLink = isSourceTrulyGlobal || isTargetTrulyGlobal;
                        path.setAttribute('stroke', isGlobalLink ? 'var(--text-dim)' : (outLogic.type === 'loop' ? 'var(--warning)' : 'var(--accent)'));
                        if (isGlobalLink) path.setAttribute('stroke-dasharray', '5,5');
                        
                        lineGroup.appendChild(path);

                        if (outLogic.rule?.trim()) {
                            try {
                                // 📏 Calculate the actual midpoint of the curved path
                                const pathLength = path.getTotalLength();
                                const midPoint = path.getPointAtLength(pathLength / 2);
                                
                                OL.drawLogicIcon(lineGroup, midPoint.x, midPoint.y, outLogic.rule, outLogic.type === 'loop', outLogic.loopLimit || '');
                            } catch (e) {
                                // Fallback for non-rendered paths
                                OL.drawLogicIcon(lineGroup, (start.x + targetX)/2, (start.y + targetY)/2, outLogic.rule, outLogic.type === 'loop', outLogic.loopLimit || '');
                            }
                        }
                    }
                }
            });
        });
    });
};

// 🚀 THE FIX: Attach to document so it works even if the element is rendered later
let _fvScrollFramePending = false;
document.addEventListener('scroll', (e) => {
    if (e.target && e.target.id === 'v2-canvas-scroll-wrap') {
        // At most one redraw per frame: a fast scroll fires many events per frame, and each one
        // used to queue its own full redraw of every line.
        if (_fvScrollFramePending) return;
        _fvScrollFramePending = true;
        requestAnimationFrame(() => {
            _fvScrollFramePending = false;
            if (typeof OL.drawConnections === 'function') {
                OL.drawConnections();
            }
        });
    }
}, true); // 'true' enables Capture mode, which is required for scroll events to bubble up

export function drawLogicIcon(group, x, y, rule, isLoop = false, limit = '') {
    if (type === 'next' && !rule) return; // Don't draw bubbles for plain arrows

    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', `logic-gate-container ${isLoop ? 'is-loop-gate' : ''}`);
    g.setAttribute('pointer-events', 'all'); // Force hover detection
    g.style.cursor = 'pointer';
    
    // 1. The Rule Label (Hover Reveal)
    const labelGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    labelGroup.setAttribute('class', 'logic-rule-label');
    
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    
    text.setAttribute('x', x);
    text.setAttribute('y', y - 22);
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('fill', 'var(--text-main)');
    text.setAttribute('font-size', '10px');
    text.textContent = rule;

    const textWidth = rule.length * 6 + 20;
    rect.setAttribute('x', x - textWidth / 2); 
    rect.setAttribute('y', y - 35);
    rect.setAttribute('width', textWidth);
    rect.setAttribute('height', '20');
    rect.setAttribute('rx', '4');
    rect.setAttribute('fill', 'var(--bg-card)');
    rect.setAttribute('stroke', isLoop ? 'var(--warning)' : 'var(--accent)');
    
    labelGroup.appendChild(rect);
    labelGroup.appendChild(text);

    // 2. The Main Icon Circle
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', x);
    circle.setAttribute('cy', y);
    circle.setAttribute('r', '8');
    circle.setAttribute('fill', 'var(--bg-panel)');
    circle.setAttribute('stroke', isLoop ? 'var(--warning)' : 'var(--accent)');

    const iconText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    iconText.setAttribute('x', x);
    iconText.setAttribute('y', y + 4); 
    iconText.setAttribute('text-anchor', 'middle');
    iconText.setAttribute('fill', isLoop ? 'var(--warning)' : 'var(--accent)');
    iconText.setAttribute('font-size', isLoop ? '12px' : '9px');
    iconText.style.pointerEvents = 'none';
    iconText.textContent = isLoop ? '↺' : 'λ';

    // 🚀 3. THE LOOP LIMIT BADGE (Visible by default)
    if (isLoop && limit) {
        const badgeG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        const bRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        const bText = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        
        const bWidth = limit.length * 5 + 8;
        bRect.setAttribute('x', x + 10);
        bRect.setAttribute('y', y - 6);
        bRect.setAttribute('width', bWidth);
        bRect.setAttribute('height', '12');
        bRect.setAttribute('rx', '6');
        bRect.setAttribute('fill', 'var(--warning)');
        
        bText.setAttribute('x', x + 10 + bWidth / 2);
        bText.setAttribute('y', y + 3);
        bText.setAttribute('text-anchor', 'middle');
        bText.setAttribute('fill', '#000');
        bText.setAttribute('font-size', '8px');
        bText.setAttribute('font-weight', 'bold');
        bText.textContent = limit;
        
        badgeG.appendChild(bRect);
        badgeG.appendChild(bText);
        g.appendChild(badgeG);
    }

    g.appendChild(labelGroup);
    g.appendChild(circle);
    g.appendChild(iconText);
    group.appendChild(g);
};

export function zoom(delta) {
    const canvas = document.getElementById('v2-canvas');
    if (!canvas) return;

    // 1. Calculate new zoom level
    let newZoom = (state.v2.zoom || 1) + delta;
    
    // 2. Clamp values (0.2x min, 2.0x max)
    if (newZoom < 0.2) newZoom = 0.2;
    if (newZoom > 2.0) newZoom = 2.0;

    // 3. Update State
    state.v2.zoom = newZoom;

    // 4. Apply to DOM immediately for smoothness
    // Note: We include the pan coordinates so zooming doesn't reset your position
    const { x, y } = state.v2.pan || { x: 0, y: 0 };
    canvas.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${newZoom})`;
    
    console.log(`🔍 Zoom Level: ${Math.round(newZoom * 100)}%`);
};

export function refreshFamilyNaming(targetRes, resources) {
    if (!targetRes || !resources) return;

    // 1. Get the 'Base Name' by stripping any existing (1/2) suffixes
    const baseName = targetRes.name.replace(/\s\(\d+\/\d+\)$/, "").trim();
    
    // 2. Find all current parts on the canvas that share this base name within the provided resource array
    const family = resources.filter(r => {
        const rBase = r.name.replace(/\s\(\d+\/\d+\)$/, "").trim();
        return rBase === baseName;
    }).sort((a, b) => (a.coords?.y || 0) - (b.coords?.y || 0));

    // 3. Re-assign the counters based on the new current total
    if (family.length <= 1) {
        family[0].name = baseName;
    } else {
        family.forEach((member, i) => {
            member.name = `${baseName} (${i + 1}/${family.length})`;
        });
    }
};

export async function duplicateResourceV2(resourceId) {
    // 🛡️ Secondary shield against bubbling
    if (window.event) {
        window.event.stopPropagation();
        window.event.preventDefault();
    }

    const isVault = window.location.hash.includes('vault');
    const client = getActiveClient();
    
    // 1. Resolve Data Source
    let source = isVault ? state.master.resources : client?.projectData?.localResources;
    if (!source) return console.error("❌ Source array not found");

    // 2. Find Original
    const original = source.find(r => String(r.id) === String(resourceId));
    if (!original) return console.error("❌ Original not found");

    // 3. Clone and Save
    await OL.updateAndSync(() => {
        const clone = JSON.parse(JSON.stringify(original));
        const timestamp = Date.now();
        
        clone.id = (isVault ? 'res-vlt-' : 'local-prj-') + timestamp;
        clone.name = original.name.replace(/\s\(\d+\/\d+\)$/, "").replace(" (Copy)", "") + " (Copy)";
        
        // Offset so it's not hidden behind the original
        if (clone.coords) {
            clone.coords.x += 50;
            clone.coords.y += 50;
        }

        // Wipe instance-specific flags
        delete clone.masterRefId; 
        
        // The copy's own links point at the copy (not back into the original), and it sits in the same workflow.
        if (typeof OL.fvRewriteResourceRefs === 'function') OL.fvRewriteResourceRefs(clone, original.id);
        source.push(clone);
        if (!isVault && typeof OL.fvPlaceLikeOriginal === 'function') OL.fvPlaceLikeOriginal(clone, original.id);
        console.log("✅ Duplicated to:", clone.id);
    });

    // 4. Force UI to Draw (the flow map, and the library list if that is what is showing)
    if (window.location.hash.includes('visualizer')) OL.renderVisualizer();
    if (document.getElementById('resource-library-results') && typeof OL.syncResourceLibraryFilters === 'function') OL.syncResourceLibraryFilters();
};

export function toggleWorkbenchTray() {
    const viewport = document.getElementById('v2-viewport');
    if (!viewport) return;

    // 1. Force a boolean check. If it's undefined, assume it's currently OPEN (true)
    if (state.ui.sidebarOpen === undefined) {
        state.ui.sidebarOpen = true;
    }

    // 2. Flip the state
    state.ui.sidebarOpen = !state.ui.sidebarOpen;

    // 3. Update the DOM immediately
    if (state.ui.sidebarOpen) {
        viewport.classList.remove('tray-closed');
    } else {
        viewport.classList.add('tray-closed');
    }

    // 4. Update the Button Icon if you have one
    const btn = document.querySelector('.v2-tray-toggle-btn');
    if (btn) btn.innerHTML = state.ui.sidebarOpen ? '▣' : '▢';
};

// hashchange listener already registered near the top of the file

// 🛑 GLOBAL REFRESH SHIELD
// This stops the browser from navigating if a drop fails or is mishandled
['dragover', 'drop'].forEach(eventName => {
    window.addEventListener(eventName, e => {
        e.preventDefault();
        e.stopPropagation();
    }, false);
});

// ---- bridge: keep OL.*/window.* calls working until callers import directly ----
window.OL = window.OL || {};
Object.assign(window.OL, {
    initWBMotion, handleCanvasDrop, autoAlignNodes, getCurrentProjectData,
    _fvNormalizeStepCoords, _fvGetEffectiveOut, _fvLayoutResource, _fvAutoLinkSteps,
    renderVisualizer, _fvTogglePrintMenu, _fvHandleDrawerDrop, _fvRenderFlowchart,
    _fvRenderList, _fvBuildFlowchartShell, _fvDropAtIndex, _fvRailDrop,
    _fvLaneDragOver, _fvLaneDragLeave, _fvLaneDrop, _fvComputeLayout,
    getLucideSVG, _fvBuildCard, _fvCardDragStart, _fvCardDragEnd,
    _fvToggleCardSteps, _fvRenderSteps, _fvToggleConsolidated, _fvSetStepGroup, _fvSetGroupTitle,
    _fvToggleCardSteps, _fvRenderSteps, _fvToggleConsolidated, _fvSetStepGroup, fvSetFlowShape, printFlowDiagram,
    _fvDrawStepConnections, _fvEditStageName, _fvJumpToLane,
    _fvSyncRailHeights, _fvDrawConnections, _fvHighlightGlobalConnections,
    _fvToggleWb, _fvPopulateWb, _fvHookNote, _fvHookNoteText,
    _fvRenderWbItems, _fvFilterWb, _fvWbDragStart, _fvSetupRailScroll,
    _fvUnmapResource, _fvHandleCanvasClick, closeInspectorPanel, _fvSelectStep,
    _fvBuildListShell, _fvOpenStepsList, _fvReturnToResource, _fvAssignStageAndWorkflow, _fvOpenStepCanvas, fvJumpToPlacement, placementsEditor, placementSet, placementAdd, placementRemove, placementLabel, placementWhen, placementPlace, fvAutoPlaceAll, fvAutoSplitAll, fvNextPaths, fvDropPart, fvRenderUnplaced, placementWhenText, getPlacements,
    _fvToggleStepsPanel, _fvRenderListStep, fvSearch, fvNextMatch,
    fvPrevMatch, fvActivateMatch, fvClearSearch, fvToggleConnections,
    _fvSetupZoom, fvZoom, handleSidebarSearch, getStepIcon,
    renderWorkbenchTabs, renderSidebarTypeFilter, renderWorkbenchItemsOnly, switchWorkbenchTab,
    handleAssetDragStart, handleDataDragStart, handleUniversalDropOnStep, fvCreateDataTag, renderTrayContent,
    renderFocusControls, exitVisualFocus, addNewResourceToCanvas, toggleLogicMenu,
    setTraceMode, handleStepDragStart, handleStepDragOver, handleStepDragLeave,
    handleStepDrop, save, getPartNumberHtml, toggleMasterExpand,
    closeModal, addNewStepToCard, parseStepInput, handleQuickAddInput,
    updateQuickAddPreview, showSlashMenu, insertCommand, handleQuickAddKeys,
    updateStepPreview, showSubMenu, selectMultiLink, selectTargetResource,
    selectMultiAssignee, exitSubMenu, completeSubMenuValue, selectMenuOption,
    commitQuickStep, updateStepName, deleteStep, toggleSteps, fvSuggestSections, fvSetSectionWorkflow, fvSectionPlace,
    splitCardAtStep, highlightFamily, toggleScopingStatus, getAppByFunction,
    getResourceIcon, openInspector, _buildInspectorContent, executeStepMove,
    _fvToggleLogicType, _fvOpenTargetPicker, renderStepResources, updateAtomicStep,
    _fvRefreshInspector, filterAppSearch, selectAppForResource, selectAppForStep,
    removeAppFromStep, getFilteredAssigneeOptions, filterAssignmentSearch, executeAssignment,
    filterResourceAssignmentSearch, fvRoleHolders, addResourceAssignee, removeResourceAssignee,
    removeAssignee, filterTargetSearch, setStepTargetResource, filterResourceSearch,
    toggleFilterMenu, syncCanvasFilters, centerNextCanvasMatch, centerPrevCanvasMatch,
    centerCanvasNode, refreshFilterDropdowns, clearAllFilters, addLinkToStep,
    promptLinkType, removeStepLink, renderLogicBlock, filterLogicTargetSearch,
    getAllStepOptions, addStepLogic, updateStepLogic, removeStepLogic,
    updateStepTarget, syncLogicPorts, updateStepLink, createMirrorLink,
    clearMirrorLink, getCardConnectionPoint, drawConnections, drawLogicIcon,
    fvOpenStage, fvShowResNames, fvToggleResNames, zoom, refreshFamilyNaming, duplicateResourceV2, toggleWorkbenchTray, setResourcePlacement, _refSplitIdx
});
// Called bare from app.js's router — bridge onto window directly.
window.renderVisualizer = renderVisualizer;

// This ran immediately at this spot in the original file, right after
// switchWorkbenchTab's own definition — safe there in the old plain
// script (definition === the OL.x assignment). In this module, it has
// to run down here instead, after the bridge above, since its body
// calls OL.renderWorkbenchItemsOnly() and that isn't attached to OL
// until the Object.assign block runs.
switchWorkbenchTab(state.ui.activeWorkbenchTab);

// build stamp: type OL.build in the browser console to see which version of each file is running
(window.OL = window.OL || {}).build = Object.assign(window.OL.build || {}, { flowCore: '2026-10-23.loops', loopRouting: String(routeDraftLink).includes('gutters') });
