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
// The client team member who is signed in (null for Sphynx staff and for anyone not signed in as a member).
const loginMember = () => {
    const memberId = state.loginMemberId;
    if (!memberId) return null;
    return (getActiveClient()?.projectData?.teamMembers || []).find((x) => String(x.id) === String(memberId)) || null;
};
// A client team member marked Admin by Sphynx staff or by another client admin.
OL.isClientAdmin = () => !!(loginMember() && loginMember().isClientAdmin === true);
// Who may change team access on the member cards: Sphynx staff (admin mode) and the client's own admins.
OL.canManageTeamAccess = () => isAdmin() || OL.isClientAdmin();
// Admins always may. A client's own team member may when an admin has switched on "Can set team favorites" on their card.
const canSetTeam = () => {
    if (OL.canManageTeamAccess()) return true;
    const m = loginMember();
    return !!(m && m.canSetTeamFavorites === true);
};
// A client team member sees only favorites (their own and the team's) when "Can see all resources" is switched off on their card.
// Not switched off (including never set) means they see everything, as before. Admins and Sphynx staff always see everything.
OL.favoritesOnlyForMe = () => {
    if (OL.canManageTeamAccess()) return false;
    const m = loginMember();
    return !!(m && m.canSeeAllResources === false);
};
function memberForChange(memberId, what) {
    if (!OL.canManageTeamAccess()) throw new Error(`Only an admin can change ${what}.`);
    const m = (getActiveClient()?.projectData?.teamMembers || []).find((x) => String(x.id) === String(memberId));
    if (!m) throw new Error('That team member could not be found. Reload the page and try again.');
    return m;
}
// These three are called from checkboxes: a refusal or failure is shown to the person (and raised), never ignored.
function changeMember(memberId, what, apply) {
    try { const m = memberForChange(memberId, what); OL.updateAndSync(() => apply(m)); }
    catch (e) { alert(e.message); throw e; }
    if (typeof OL.syncResourceLibraryFilters === 'function') OL.syncResourceLibraryFilters();
}
OL.setMemberCanSetTeamFavorites = (memberId, on) => changeMember(memberId, 'who may set team favorites', (m) => { m.canSetTeamFavorites = !!on; });
OL.setMemberCanSeeAllResources = (memberId, on) => changeMember(memberId, 'who may see all resources', (m) => { m.canSeeAllResources = !!on; });
OL.setMemberIsClientAdmin = (memberId, on) => changeMember(memberId, 'who is an admin', (m) => {
    // An admin cannot remove their own access; another admin or Sphynx staff does that, so a project is never left with nobody who can manage it.
    if (!on && !isAdmin() && String(m.id) === String(state.loginMemberId)) throw new Error('You cannot remove your own admin access. Ask another admin to do it.');
    m.isClientAdmin = !!on;
});
const listOf = (key) => {
    const pd = getActiveClient()?.projectData;
    const list = pd && pd.resourceFavorites && pd.resourceFavorites[key];
    return Array.isArray(list) ? list.map(String) : [];
};
// Set of resource ids (as text) the signed-in person has starred on the open project; with includeTeam, plus the team favorites.
// In the Master Vault there is no project to keep them on, so each master resource records who starred it (res.favoredBy, a list
// of names), the same as master guides. Those stars are personal only: there are no team favorites in the Vault.
const vaultFavSet = () => new Set((state.master.resources || []).filter((r) => Array.isArray(r.favoredBy) && r.favoredBy.includes(who())).map((r) => String(r.id)));
OL.resFavSet = function (includeTeam = false) {
    if (inVault()) return vaultFavSet();
    const out = new Set(listOf(who()));
    if (includeTeam) listOf(TEAM).forEach((x) => out.add(x));
    return out;
};
OL.resIsFav = (id) => OL.resFavSet(true).has(String(id));
OL.resIsTeamFav = (id) => listOf(TEAM).includes(String(id));

OL.toggleResFavorite = function (id, asTeam = false) {
    if (inVault()) {
        try {
            if (asTeam) throw new Error('The Master Vault has personal favorites only.');
            const res = (state.master.resources || []).find((r) => String(r.id) === String(id));
            if (!res) throw new Error(`Resource ${id} was not found in the master library.`);
            const me = who(), cur = new Set(Array.isArray(res.favoredBy) ? res.favoredBy : []);
            if (cur.has(me)) cur.delete(me); else cur.add(me);
            res.favoredBy = [...cur];
            OL.persist();
        } catch (e) { alert(e.message); throw e; }
        if (typeof OL.syncResourceLibraryFilters === 'function') OL.syncResourceLibraryFilters();
        return;
    }
    const client = getActiveClient();
    if (!client || !client.projectData) { alert('Favorites are kept per project. Open a client project to use them.'); return; }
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
    repaintFavorite(key);
};

// Repaints only this resource's star and marker in place, which is instant, instead of redrawing the whole library (about a second on
// a big project, longer on a slower machine). The full redraw is only needed when the list itself can change: while the Favorites
// filter is on, or when this person is limited to favorites, an unstarred resource has to leave the list. That redraw is deferred
// a moment so the star changes on screen first.
function repaintFavorite(id) {
    const q = (attr) => [...document.querySelectorAll(`[${attr}]`)].filter((el) => el.getAttribute(attr) === id);
    const byId = (id2) => ((inVault() ? state.master.resources : getActiveClient()?.projectData?.localResources) || []).find((r) => String(r.id) === id2);
    const res = byId(id);
    if (res) {
        q('data-fav-btn').forEach((el) => { el.innerHTML = favButtonInner(res, Number(el.getAttribute('data-fav-size')) || 12); });
        q('data-fav-mark').forEach((el) => { el.innerHTML = favMarkInner(res); });
        if (window.lucide) window.lucide.createIcons();
    }
    const listCanChange = !!(state.libQuick && state.libQuick.favorites) || (typeof OL.favoritesOnlyForMe === 'function' && OL.favoritesOnlyForMe());
    if (!res || listCanChange) setTimeout(() => { if (typeof OL.syncResourceLibraryFilters === 'function') OL.syncResourceLibraryFilters(); }, 30);
}

// The star button for a card or row (hover tools). Empty in the Master Vault, where favorites are not kept.
OL.resFavButtonHtml = function (res, size = 12) {
    if (!res) return '';
    return `<span data-fav-btn="${esc(String(res.id))}" data-fav-size="${size}" style="display:contents;">${favButtonInner(res, size)}</span>`;
};
function favButtonInner(res, size) {
    const mine = OL.resFavSet().has(String(res.id));
    const team = OL.resIsTeamFav(res.id);
    const on = mine;
    // Admins, and anyone an admin allowed, also get a second button for the whole team.
    const teamBtn = (canSetTeam() && !inVault()) ? `<button class="card-delete-btn" style="position:static; padding:2px; background:none; border:none; cursor:pointer; color:${team ? '#3b82f6' : 'var(--text-muted)'};" title="${team ? 'Remove from the team favorites' : 'Add to everyone\'s favorites on this project'}" onclick="event.stopPropagation(); OL.toggleResFavorite('${esc(String(res.id))}', true)"><i data-lucide="users" style="width:${size}px;height:${size}px;${team ? 'fill:rgba(59,130,246,.25);' : ''}"></i></button>` : '';
    return `<button class="card-delete-btn" style="position:static; padding:2px; background:none; border:none; cursor:pointer; color:${on ? '#f59e0b' : 'var(--text-muted)'};" title="${on ? 'Remove from your favorites' : 'Add to your favorites'}" onclick="event.stopPropagation(); OL.toggleResFavorite('${esc(String(res.id))}')"><i data-lucide="star" style="width:${size}px;height:${size}px;${on ? 'fill:#f59e0b;' : ''}"></i></button>` + teamBtn;
};
// A small always-visible star beside the name of a favorited resource.
OL.resFavMarkHtml = function (res) {
    if (!res) return '';
    return `<span data-fav-mark="${esc(String(res.id))}" style="display:contents;">${favMarkInner(res)}</span>`;
};
function favMarkInner(res) {
    const mine = OL.resFavSet().has(String(res.id));
    const team = OL.resIsTeamFav(res.id);
    return (mine ? `<i data-lucide="star" title="Your favorite" style="width:12px;height:12px;fill:#f59e0b;color:#f59e0b;vertical-align:-1px;margin-right:4px;"></i>` : '')
        + (team ? `<i data-lucide="users" title="Team favorite (shared with everyone on this project)" style="width:12px;height:12px;color:#3b82f6;vertical-align:-1px;margin-right:4px;"></i>` : '');
};
