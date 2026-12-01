// A search box for the Apps and Functions pages. The text is kept per page so it survives a redraw; typing redraws the page
// (the grid is rebuilt from the filtered list) and puts the cursor back where it was.
window.OL = window.OL || {};
const OL = window.OL;
const queries = {};

export const gridQuery = (key) => String(queries[key] || '').trim().toLowerCase();
export const gridMatches = (key, ...texts) => { const q = gridQuery(key); return !q || texts.some((t) => String(t || '').toLowerCase().includes(q)); };

export function gridSearchBox(key, redraw, placeholder) {
    if (!key || typeof redraw !== 'string') throw new Error('gridSearchBox needs a page key and the name of its redraw function');
    return `<div style="margin:10px 0 4px;position:relative;max-width:420px;">
        <input type="text" id="grid-search-${key}" class="modal-input" autocomplete="off" placeholder="${placeholder || 'Search...'}" value="${String(queries[key] || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"
               oninput="OL.gridSearch('${key}', this.value, '${redraw}')" style="width:100%;">
    </div>`;
}

OL.gridSearch = function (key, value, redraw) {
    queries[key] = String(value || '');
    const fn = typeof window[redraw] === 'function' ? window[redraw] : OL[redraw];
    if (typeof fn !== 'function') throw new Error('Cannot redraw ' + key + ': ' + redraw + ' is not available');
    fn();
    const el = document.getElementById('grid-search-' + key);
    if (el) { el.focus(); const n = el.value.length; try { el.setSelectionRange(n, n); } catch (e) { /* not a text field */ } }
};
