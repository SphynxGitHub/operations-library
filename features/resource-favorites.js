// Favorites for the project resource library: each person stars the resources they use most and can show only those.
// Stored on the project (projectData.resourceFavorites = { "<person>": ["<resource id>", ...] }) so they follow the person
// to any device and one person's stars never change another person's view.
import { state, getActiveClient, esc } from '../core/data.js';

const OL = window.OL = window.OL || {};

const who = () => String((typeof OL.getCurrentUserName === 'function' ? OL.getCurrentUserName() : '') || state.currentUser?.name || 'Sphynx Team').trim() || 'Sphynx Team';
const inVault = () => window.location.hash.startsWith('#/vault');

// Set of resource ids (as text) the signed-in person has starred on the open project.
OL.resFavSet = function () {
    const pd = getActiveClient()?.projectData;
    const list = pd && pd.resourceFavorites && pd.resourceFavorites[who()];
    return new Set(Array.isArray(list) ? list.map(String) : []);
};
OL.resIsFav = (id) => OL.resFavSet().has(String(id));

OL.toggleResFavorite = function (id) {
    const client = getActiveClient();
    if (!client || !client.projectData || inVault()) { alert('Favorites are kept per project. Open a client project to use them.'); return; }
    const me = who();
    const key = String(id);
    OL.updateAndSync(() => {
        const pd = client.projectData;
        if (!pd.resourceFavorites || typeof pd.resourceFavorites !== 'object' || Array.isArray(pd.resourceFavorites)) pd.resourceFavorites = {};
        const cur = new Set((Array.isArray(pd.resourceFavorites[me]) ? pd.resourceFavorites[me] : []).map(String));
        if (cur.has(key)) cur.delete(key); else cur.add(key);
        pd.resourceFavorites[me] = [...cur];
    });
    if (typeof OL.syncResourceLibraryFilters === 'function') OL.syncResourceLibraryFilters();
};

// The star button for a card or row (hover tools). Empty in the Master Vault, where favorites are not kept.
OL.resFavButtonHtml = function (res, size = 12) {
    if (inVault() || !res) return '';
    const on = OL.resIsFav(res.id);
    return `<button class="card-delete-btn" style="position:static; padding:2px; background:none; border:none; cursor:pointer; color:${on ? '#f59e0b' : 'var(--text-muted)'};" title="${on ? 'Remove from your favorites' : 'Add to your favorites'}" onclick="event.stopPropagation(); OL.toggleResFavorite('${esc(String(res.id))}')"><i data-lucide="star" style="width:${size}px;height:${size}px;${on ? 'fill:#f59e0b;' : ''}"></i></button>`;
};
// A small always-visible star beside the name of a favorited resource.
OL.resFavMarkHtml = function (res) {
    if (inVault() || !res || !OL.resIsFav(res.id)) return '';
    return `<i data-lucide="star" title="Your favorite" style="width:12px;height:12px;fill:#f59e0b;color:#f59e0b;vertical-align:-1px;margin-right:4px;"></i>`;
};
