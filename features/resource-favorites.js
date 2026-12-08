// Favorites for the project resource library: each person stars the resources they use most and can show only those.
// Stored on the project (projectData.resourceFavorites = { "<person>": ["<resource id>", ...] }) so they follow the person
// to any device and one person's stars never change another person's view.
import { state, getActiveClient, esc } from '../core/data.js';

const OL = window.OL = window.OL || {};

const who = () => String((typeof OL.getCurrentUserName === 'function' ? OL.getCurrentUserName() : '') || state.currentUser?.name || 'Sphynx Team').trim() || 'Sphynx Team';
const inVault = () => window.location.hash.startsWith('#/vault');

// Team favorites are starred by an admin and show in the Favorites view of everyone on that project, including the client's own team members.
const TEAM = '__team__';
const isAdmin = () => state.adminMode === true && !window.IS_GUEST;
// Admins always may. A client's own team member may when an admin has switched on "Can set team favorites" on their card.
const canSetTeam = () => {
    if (isAdmin()) return true;
    const memberId = state.loginMemberId;
    if (!memberId) return false;
    const m = (getActiveClient()?.projectData?.teamMembers || []).find((x) => String(x.id) === String(memberId));
    return !!(m && m.canSetTeamFavorites === true);
};
OL.setMemberCanSetTeamFavorites = function (memberId, on) {
    if (!isAdmin()) { alert('Only an admin can change who may set team favorites.'); return; }
    const m = (getActiveClient()?.projectData?.teamMembers || []).find((x) => String(x.id) === String(memberId));
    if (!m) { alert('That team member could not be found. Reload the page and try again.'); return; }
    OL.updateAndSync(() => { m.canSetTeamFavorites = !!on; });
};
const listOf = (key) => {
    const pd = getActiveClient()?.projectData;
    const list = pd && pd.resourceFavorites && pd.resourceFavorites[key];
    return Array.isArray(list) ? list.map(String) : [];
};
// Set of resource ids (as text) the signed-in person has starred on the open project; with includeTeam, plus the team favorites.
OL.resFavSet = function (includeTeam = false) {
    const out = new Set(listOf(who()));
    if (includeTeam) listOf(TEAM).forEach((x) => out.add(x));
    return out;
};
OL.resIsFav = (id) => OL.resFavSet(true).has(String(id));
OL.resIsTeamFav = (id) => listOf(TEAM).includes(String(id));

OL.toggleResFavorite = function (id, asTeam = false) {
    const client = getActiveClient();
    if (!client || !client.projectData || inVault()) { alert('Favorites are kept per project. Open a client project to use them.'); return; }
    if (asTeam && !canSetTeam()) { alert('You do not have permission to set team favorites. Ask an admin to switch it on for you.'); return; }
    const me = asTeam ? TEAM : who();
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
    const mine = OL.resFavSet().has(String(res.id));
    const team = OL.resIsTeamFav(res.id);
    const on = mine;
    // Admins, and anyone an admin allowed, also get a second button for the whole team.
    const teamBtn = canSetTeam() ? `<button class="card-delete-btn" style="position:static; padding:2px; background:none; border:none; cursor:pointer; color:${team ? '#3b82f6' : 'var(--text-muted)'};" title="${team ? 'Remove from the team favorites' : 'Add to everyone\'s favorites on this project'}" onclick="event.stopPropagation(); OL.toggleResFavorite('${esc(String(res.id))}', true)"><i data-lucide="users" style="width:${size}px;height:${size}px;${team ? 'fill:rgba(59,130,246,.25);' : ''}"></i></button>` : '';
    return `<button class="card-delete-btn" style="position:static; padding:2px; background:none; border:none; cursor:pointer; color:${on ? '#f59e0b' : 'var(--text-muted)'};" title="${on ? 'Remove from your favorites' : 'Add to your favorites'}" onclick="event.stopPropagation(); OL.toggleResFavorite('${esc(String(res.id))}')"><i data-lucide="star" style="width:${size}px;height:${size}px;${on ? 'fill:#f59e0b;' : ''}"></i></button>` + teamBtn;
};
// A small always-visible star beside the name of a favorited resource.
OL.resFavMarkHtml = function (res) {
    if (inVault() || !res) return '';
    const mine = OL.resFavSet().has(String(res.id));
    const team = OL.resIsTeamFav(res.id);
    return (mine ? `<i data-lucide="star" title="Your favorite" style="width:12px;height:12px;fill:#f59e0b;color:#f59e0b;vertical-align:-1px;margin-right:4px;"></i>` : '')
        + (team ? `<i data-lucide="users" title="Team favorite (shared with everyone on this project)" style="width:12px;height:12px;color:#3b82f6;vertical-align:-1px;margin-right:4px;"></i>` : '');
};
