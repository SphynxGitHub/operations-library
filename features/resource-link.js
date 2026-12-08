// A button on resource cards and rows that opens the resource's external link (its Calendly event, Jotform form, Zap and so
// on) in a new tab. Shown only when the resource has a web address.
import { esc } from '../core/data.js';

const OL = window.OL = window.OL || {};

OL.resourceExternalUrl = function (res) {
    if (!res) return '';
    const own = String(res.externalUrl || res.externalLink || '').trim();
    if (/^https?:\/\//i.test(own)) return own;
    if (res.originalZapId && /^[A-Za-z0-9_-]+$/.test(String(res.originalZapId))) return `https://zapier.com/editor/${res.originalZapId}`;
    return '';
};
OL.resNewTabButtonHtml = function (res, size = 13) {
    const url = OL.resourceExternalUrl(res);
    if (!url) return '';
    // a plain link, so the browser opens it itself (no pop-up blocking) and it can be middle-clicked or copied
    return `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" class="card-delete-btn" style="position:static; padding:3px; display:inline-flex; align-items:center; color:var(--text-muted);" title="Open the link in a new tab" onclick="event.stopPropagation()"><i data-lucide="square-arrow-out-up-right" style="width:${size}px;height:${size}px;"></i></a>`;
};
