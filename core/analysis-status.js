//======================= CORE / ANALYSIS STATUS =======================//
// Where an analysis document stands on a project. Kept per project (projectData.analysisStatus = { "<analysis id>": status })
// so a master template shared with several projects can be Complete on one and still In Review on another.
// "Sent" and "In Review" count as open: the client has it and a decision is still pending.

export const ANALYSIS_STATUSES = ['Drafting', 'Sent', 'In Review', 'Complete'];
export const OPEN_ANALYSIS_STATUSES = ['Sent', 'In Review'];

export function analysisStatus(client, analysisId) {
    const s = client?.projectData?.analysisStatus?.[String(analysisId)];
    return ANALYSIS_STATUSES.includes(s) ? s : 'Drafting';
}

export const isAnalysisOpen = (client, analysisId) => OPEN_ANALYSIS_STATUSES.includes(analysisStatus(client, analysisId));

// Writes the status on the project. Throws on an unknown status or a project that cannot hold it.
export function setAnalysisStatusIn(client, analysisId, status) {
    if (!ANALYSIS_STATUSES.includes(status)) throw new Error(`Unknown analysis status: ${status}`);
    if (!client || !client.projectData) throw new Error('Open a client project to set an analysis status.');
    if (!client.projectData.analysisStatus || typeof client.projectData.analysisStatus !== 'object' || Array.isArray(client.projectData.analysisStatus)) client.projectData.analysisStatus = {};
    client.projectData.analysisStatus[String(analysisId)] = status;
}

// Every analysis on the project: the master templates shared with it plus its own local ones.
export function analysesFor(client, masterAnalyses) {
    const shared = (masterAnalyses || []).filter((t) => (client?.sharedMasterIds || []).includes(t.id));
    return [...shared, ...(client?.projectData?.localAnalyses || [])];
}
