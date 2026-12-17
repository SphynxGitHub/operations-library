// The hourly rate a request is priced at.
// Work that is not yet Approved or Complete is priced at today's rate (the project's own rate if it has one, else the master rate).
// Once a round is marked Approved or Complete, its rate is locked in (lockedRate on the round, or on the sheet for the old sheet-wide
// status) so a later change to the master rate never reprices work that was already agreed.

const isLockedStatus = (s) => s === 'Approved' || s === 'Complete';

export function currentBaseRate(client, master) {
    return client?.projectData?.customBaseRate || master?.rates?.baseHourlyRate || 300;
}

export function lockedRateFor(sheet, round) {
    if (!sheet) return null;
    const entry = sheet.roundApprovals?.[String(round)] || {};
    const status = entry.status || sheet.status || '';
    if (!isLockedStatus(status)) return null;
    const locked = parseFloat(entry.lockedRate ?? sheet.lockedRate);
    return locked > 0 ? locked : null;
}

export function baseRateFor(client, master, item) {
    const sheet = client?.projectData?.scopingSheets?.[0];
    return lockedRateFor(sheet, parseInt(item?.round, 10) || 1) || currentBaseRate(client, master);
}

// Called when a round (or the whole sheet) is marked Approved or Complete. Locks today's rate unless it was already approved.
export function lockRateOnStatus(client, master, holder, previousStatus, nextStatus) {
    if (!isLockedStatus(nextStatus)) return;
    if (isLockedStatus(previousStatus) && parseFloat(holder.lockedRate) > 0) return;
    holder.lockedRate = currentBaseRate(client, master);
}
