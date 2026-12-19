// Favorites for how-to guides, the same way as for resources: each person stars the guides they use most and can show only
// those; an admin (or someone an admin allowed) can also star a guide for the whole team. Stored on the project
// (projectData.howToFavorites = { "<person>": ["<guide id>", ...] }) so they follow the person to any device.
import { state, getActiveClient, esc } from '../core/data.js';

const OL = window.OL = window.OL || {};

const who = () => String((typeof OL.getCurrentUserName === 'function' ? OL.getCurrentUserName() : '') || state.currentUser?.name || 'Sphynx Team').trim() || 'Sphynx Team';
const inVault = () => window.location.hash.startsWith('#/vault');
const TEAM = '__team__';

const loginMember = () => {
    const memberId = state.loginMemberId;
    if (!memberId) return null;
    return (getActiveClient()?.projectData?.teamMembers || []).find((x) => String(x.id) === String(memberId)) || null;
};
// Same rule as resource favorites: admins always may; a client team member may when an admin switched it on for them.
const canSetTeam = () => {
    if (typeof OL.canManageTeamAccess === 'function' && OL.canManageTeamAccess()) return true;
    const m = loginMember();
    return !!(m && m.canSetTeamFavorites === true);
};

const listOf = (key) => {
    const pd = getActiveClient()?.projectData;
    const list = pd && pd.howToFavorites && pd.howToFavorites[key];
    return Array.isArray(list) ? list.map(String) : [];
};
// Guide ids (as text) the signed-in person has starred on the open project; with includeTeam, plus the team's.
// In the Master Vault there is no project to keep them on, so each master guide records who starred it (ht.favoredBy, a list of
// names). Those stars are personal only: there are no team favorites in the Vault.
const vaultFavSet = () => new Set((state.master.howToLibrary || []).filter((g) => Array.isArray(g.favoredBy) && g.favoredBy.includes(who())).map((g) => String(g.id)));
OL.guideFavSet = function (includeTeam = false) {
    if (inVault()) return vaultFavSet();
    const out = new Set(listOf(who()));
    if (includeTeam) listOf(TEAM).forEach((x) => out.add(x));
    return out;
};
OL.guideIsFav = (id) => OL.guideFavSet(true).has(String(id));
OL.guideIsTeamFav = (id) => listOf(TEAM).includes(String(id));

OL.toggleGuideFavorite = async function (id, asTeam = false) {
    const client = getActiveClient();
    if (inVault()) {
        try {
            if (asTeam) throw new Error('The Master Vault has personal favorites only.');
            const ht = (state.master.howToLibrary || []).find((g) => String(g.id) === String(id));
            if (!ht) throw new Error(`Guide ${id} was not found in the master library.`);
            const me = who();
            const cur = new Set(Array.isArray(ht.favoredBy) ? ht.favoredBy : []);
            if (cur.has(me)) cur.delete(me); else cur.add(me);
            ht.favoredBy = [...cur];
            await OL.persist();
        } catch (e) {
            alert(e.message);
            throw e;
        }
        const box = document.getElementById('howto-results');
        if (box && typeof OL.searchHowTo === 'function') OL.searchHowTo(document.getElementById('howto-search')?.value || '');
        return;
    }
    try {
        if (!client || !client.projectData || inVault()) throw new Error('Favorites are kept per project. Open a client project to use them.');
        if (asTeam && !canSetTeam()) throw new Error('You do not have permission to set team favorites. Ask an admin to switch it on for you.');
        const me = asTeam ? TEAM : who();
        const key = String(id);
        await OL.updateAndSync(() => {
            const pd = client.projectData;
            if (!pd.howToFavorites || typeof pd.howToFavorites !== 'object' || Array.isArray(pd.howToFavorites)) pd.howToFavorites = {};
            const cur = new Set((Array.isArray(pd.howToFavorites[me]) ? pd.howToFavorites[me] : []).map(String));
            if (cur.has(key)) cur.delete(key); else cur.add(key);
            pd.howToFavorites[me] = [...cur];
        });
    } catch (e) {
        alert(e.message);
        throw e;
    }
    // redraw whatever shows guides right now
    const box = document.getElementById('howto-results');
    if (box && typeof OL.searchHowTo === 'function') OL.searchHowTo(document.getElementById('howto-search')?.value || '');
    if (window.location.hash.includes('client-home') && typeof OL.renderClientHome === 'function') OL.renderClientHome();
};

// The star button for a guide card or row. In the Master Vault it is the personal star only.
OL.guideFavButtonHtml = function (ht, size = 14) {
    if (!ht) return '';
    if (inVault()) {
        const on = OL.guideFavSet().has(String(ht.id));
        return `<span style="display:inline-flex;align-items:center;" onclick="event.stopPropagation()"><button type="button" class="card-delete-btn" style="position:static;padding:2px;background:none;border:none;cursor:pointer;color:${on ? '#f59e0b' : 'var(--text-muted)'};" title="${on ? 'Remove from your favorites' : 'Add to your favorites'}" onclick="event.stopPropagation();OL.toggleGuideFavorite('${esc(String(ht.id))}')"><i data-lucide="star" style="width:${size}px;height:${size}px;${on ? 'fill:#f59e0b;' : ''}"></i></button></span>`;
    }
    const mine = OL.guideFavSet().has(String(ht.id));
    const team = OL.guideIsTeamFav(ht.id);
    const id = esc(String(ht.id));
    const teamBtn = canSetTeam() ? `<button type="button" class="card-delete-btn" style="position:static;padding:2px;background:none;border:none;cursor:pointer;color:${team ? '#3b82f6' : 'var(--text-muted)'};" title="${team ? 'Remove from team favorites' : 'Add to team favorites (everyone on this project sees it)'}" onclick="event.stopPropagation();OL.toggleGuideFavorite('${id}', true)"><i data-lucide="users" style="width:${size}px;height:${size}px;"></i></button>` : '';
    return `<span style="display:inline-flex;align-items:center;" onclick="event.stopPropagation()"><button type="button" class="card-delete-btn" style="position:static;padding:2px;background:none;border:none;cursor:pointer;color:${mine ? '#f59e0b' : 'var(--text-muted)'};" title="${mine ? 'Remove from your favorites' : 'Add to your favorites'}" onclick="event.stopPropagation();OL.toggleGuideFavorite('${id}')"><i data-lucide="star" style="width:${size}px;height:${size}px;${mine ? 'fill:#f59e0b;' : ''}"></i></button>${teamBtn}</span>`;
};
