/* Family Survivor League — all logic, no build step, no framework.
   ------------------------------------------------------------------
   HOUSE RULES (settled with the commissioner, 2 Sep 2026):
     1. Missed week   -> 0 points, NOT a loss, and the team is NOT used up.
     2. Deadline      -> per game. You may pick or change until that game
                         kicks off. Once your team's game starts you are locked.
     3. Visibility    -> a pick is hidden from everyone else until its game
                         starts, then it is public.
     4. Season        -> regular season only, weeks 1-18.
     5. Standings     -> wins first, cumulative margin ("points") as tiebreak.
     6. Ties          -> neither a win nor a loss. Margin 0. Team still used.
   ------------------------------------------------------------------
   STORAGE: picks are the ONLY thing stored. Results, records and standings
   are computed live from ESPN's free public scoreboard every time the page
   renders, which is why there is no results table, no cron job and no way
   for a viewer to poison a score. It also means standings tick live on a
   Sunday afternoon, which is the point. */

'use strict';

/* Shown in the footer so the commissioner can ask "what does yours say?" and
   tell instantly whether somebody is on an old copy. It is the app's BUILD
   NUMBER — one per shipped change to survivor/ — so a bigger number is
   always newer and two people can compare at a glance.
   ⚠️ BUMP THIS ON EVERY SHIP. It is only a diagnostic (the service worker is
   what actually delivers updates), but a version that lies is worse than no
   version — that is exactly how `?v=1` went stale for sixteen releases. */
const APP_V = 'v95';

const SEASON = 2026;
const LAST_WEEK = 18;                 // regular season only (house rule 4)
const ESPN_SB = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
const ESPN_SUMMARY = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary';

/* ---- Supabase config -------------------------------------------------
   Leave these blank to run in on-device mode (great for testing, useless
   for a 20-person league). Paste your project's URL and its anon /
   publishable key to go multi-device. The anon key is DESIGNED to sit in a
   public file: every write goes through a database function that checks the
   token, and the players table itself is not readable. See schema.sql.
   🚨 THEY MUST LIVE HERE, NOT IN THE ADMIN SCREEN'S PASTE BOX. That box
   writes to localStorage, which configures ONE DEVICE — the commissioner's.
   Every relative opens the same web address with nothing saved and silently
   gets the on-device store, so nobody would see anybody else's picks and
   the app would look like it was working. These two lines are the switch. */
let SUPABASE_URL = 'https://rjbvcvnwbubxeaxcklgg.supabase.co';
let SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJqYnZjdm53YnVieGVheGNrbGdnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg0MDU2MzYsImV4cCI6MjEwMzk4MTYzNn0.JcdyzoZ4Cf6MhYEVR73H4PGCyBryyQ1H_TrxPhPmY1I';

/* v91 — quiet members. Player IDs (never names) the commissioner does not want
   chased: they are left out of the three "Still to pick" lists (the Standings
   card, Admin readiness and the copied reminder) and, from v92, out of the
   "Week N picks" list for any week they have no pick in (a week they DID pick
   still shows their row — history is never rewritten). The standings table,
   history and Stats are unchanged, and NOTHING is ever displayed saying why.
   Real league only — demo IDs are unrelated. Edit this list to add/remove.
   v93: the list is empty. A member who leaves the league altogether is not
   quieted, they are SHELVED in the database (database/shelf.sql) and are then
   simply not in the roster this file ever sees. */
const QUIET_IDS = new Set([]);
const isQuiet = (p) => !S.demo && QUIET_IDS.has(p.id);

/* Named in the "ask X for your link" message. Change it to the commissioner. */
const LEAGUE_ADMIN_NAME = 'Jack';

/* ---- the six house rules, ONCE ---------------------------------------
   🚨 THIS IS THE ONLY PLACE THE RULES ARE WRITTEN IN FAMILY LANGUAGE.
   They were previously stated in the comment at the top of this file and
   nowhere else; the moment the Rules sheet renders its own prose there are
   two statements of the same rules, free to drift apart — which is exactly
   how `?v=1` sat unchanged through sixteen releases and how the README
   claimed "856 checks" for three of them. The comment above is the
   ENGINEERING statement (what the code enforces); this is what the family
   reads, and `tests/help.js` pins the sheet to this array so a rule can
   never be reworded on screen without being reworded here.
   ⚠️ Each entry maps to a numbered house rule. Adding one means changing
   the rule, which is the commissioner's call and not a copy edit. */
const HOUSE_RULES = [
  ['Pick one team a week — the one you think will win.',
   "That's the whole game. Weeks 1 to 18, regular season only."],
  ['You can never pick the same team twice.',
   "Once you've used the Chiefs, they're gone for the rest of the season."],
  ['You can change your pick until that game kicks off.',
   'The moment your team&rsquo;s game starts, your pick is locked. Every game has its own ' +
   "deadline, so a Sunday pick isn't stopped by Thursday night."],
  ['Nobody sees your pick until your game starts.',
   "Then it's public, and you see everyone else's the same way."],
  ['Miss a week and nothing bad happens.',
   "No loss, no points, and you don't lose the team. You simply don't score that week."],
  ['Most wins leads. Points break a tie.',
   'Points are your winning margins added up — win by 20 and you bank 20. A tie is ' +
   'neither a win nor a loss: worth 0 points, and the team is still used up.'],
];

const TEAMS = {
  ARI: ['Arizona Cardinals', 'Cardinals'],  ATL: ['Atlanta Falcons', 'Falcons'],
  BAL: ['Baltimore Ravens', 'Ravens'],      BUF: ['Buffalo Bills', 'Bills'],
  CAR: ['Carolina Panthers', 'Panthers'],   CHI: ['Chicago Bears', 'Bears'],
  CIN: ['Cincinnati Bengals', 'Bengals'],   CLE: ['Cleveland Browns', 'Browns'],
  DAL: ['Dallas Cowboys', 'Cowboys'],       DEN: ['Denver Broncos', 'Broncos'],
  DET: ['Detroit Lions', 'Lions'],          GB:  ['Green Bay Packers', 'Packers'],
  HOU: ['Houston Texans', 'Texans'],        IND: ['Indianapolis Colts', 'Colts'],
  JAX: ['Jacksonville Jaguars', 'Jaguars'], KC:  ['Kansas City Chiefs', 'Chiefs'],
  LAC: ['Los Angeles Chargers', 'Chargers'],LAR: ['Los Angeles Rams', 'Rams'],
  LV:  ['Las Vegas Raiders', 'Raiders'],    MIA: ['Miami Dolphins', 'Dolphins'],
  MIN: ['Minnesota Vikings', 'Vikings'],    NE:  ['New England Patriots', 'Patriots'],
  NO:  ['New Orleans Saints', 'Saints'],    NYG: ['New York Giants', 'Giants'],
  NYJ: ['New York Jets', 'Jets'],           PHI: ['Philadelphia Eagles', 'Eagles'],
  PIT: ['Pittsburgh Steelers', 'Steelers'], SEA: ['Seattle Seahawks', 'Seahawks'],
  SF:  ['San Francisco 49ers', '49ers'],    TB:  ['Tampa Bay Buccaneers', 'Buccaneers'],
  TEN: ['Tennessee Titans', 'Titans'],      WSH: ['Washington Commanders', 'Commanders'],
};
const ABBRS = Object.keys(TEAMS);
const teamName  = (a) => (TEAMS[a] || [a, a])[0];
const teamShort = (a) => (TEAMS[a] || [a, a])[1];
const teamLogo  = (a) => `https://a.espncdn.com/i/teamlogos/nfl/500/${String(a).toLowerCase()}.png`;

/* The helmets, and what happens when one does not arrive.
   ⚠️ These used to be `onerror="this.remove()"`, which is permanent: a single
   failed load — a tunnel, a dead spot, an ESPN hiccup — deleted that logo for
   the life of the render, and since a whole slate loads at once a bad moment
   could strip every helmet on the page. Now it retries once and, only if that
   also fails, leaves the team's abbreviation in the same space. There is
   always SOMETHING, the hole never appears, and nothing shifts. */
function logoHTML(abbr, lazy) {
  return `<img src="${teamLogo(abbr)}" alt="" data-abbr="${esc(String(abbr).toUpperCase())}"${
    lazy ? ' loading="lazy"' : ''} decoding="async" onerror="logoFail(this)">`;
}
function logoFail(img) {
  if (!img || !img.parentNode) return;
  if (!img.dataset.retried) {
    img.dataset.retried = '1';
    const src = img.src.split('?')[0];
    setTimeout(() => { if (img.parentNode) img.src = `${src}?r=${Date.now()}`; }, 700);
    return;
  }
  const fb = document.createElement('span');
  fb.className = 'lg-fb';
  fb.textContent = img.dataset.abbr || '';
  img.replaceWith(fb);
}
window.logoFail = logoFail;

/* ESPN sometimes uses a different code than we key on. Normalize on the way in. */
const ABBR_FIX = { WAS: 'WSH', JAC: 'JAX', LA: 'LAR', SD: 'LAC', OAK: 'LV', STL: 'LAR' };
const fixAbbr = (a) => ABBR_FIX[String(a || '').toUpperCase()] || String(a || '').toUpperCase();

/* ---- tiny helpers ----------------------------------------------------- */
const $  = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function el(tag, cls, html) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
}
/* ⚠️ The notch matches THE TOP OF THE PAGE, which since v51 is the green band
   rather than the page ground — a cream strip above a dark green header was
   the one visible seam on the home-screen icon. With dark mode withdrawn
   (v67) there is only one answer, so it is a static `#16301f` in index.html's
   <head> and `setThemeColor()` is gone: a function whose whole job was to
   follow a palette that can no longer change is a thing that lies later. */

/* Every cached week. The cache is written once a week is entirely final and
   then never re-fetched, so a bad snapshot (a corrected score, a game marked
   final before it was played) would otherwise be permanent. */
function clearWeekCache() {
  let n = 0;
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith('survivor:wk:')) { localStorage.removeItem(k); n++; }
    }
  } catch (e) {}
  return n;
}

/* Does this browser actually remember anything? Safari in private mode throws
   on access, and iOS evicts site storage from apps that have not been opened
   in a while — which is precisely this app's usage pattern, once a week. When
   storage is dead the app cannot sign anybody in, and the difference between
   "your link is wrong" and "your phone is not saving anything" is the
   difference between texting the commissioner and fixing it yourself. */
function storageWorks() {
  try {
    const k = 'survivor:canary';
    localStorage.setItem(k, '1');
    const ok = localStorage.getItem(k) === '1';
    localStorage.removeItem(k);
    return ok;
  } catch (e) { return false; }
}

const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
const lsDel = (k)    => { try { localStorage.removeItem(k); } catch (e) {} };
const jGet = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } };
const jSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

/* 🚨 THE DEMO AND THE REAL LEAGUE MUST NOT SHARE AN IDENTITY.
   localStorage is per-ORIGIN, so both modes live in one bucket — and
   `survivor:me` was one key for both. Flipping demo on therefore left the
   REAL token sitting there, `whoami` could not resolve it against the
   on-device store, and the app dropped to the join screen; flipping back
   could leave the DEMO token in place instead. Two modes, two keys: each
   remembers its own sign-in and neither can overwrite the other. */
const meKey = () => (lsGet('survivor:demo', '0') === '1' ? 'survivor:me:demo' : 'survivor:me');

/* Turn a name into a URL-safe token: "Nana Rose" -> "nana-rose". */
function slug(s) {
  return String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'player';
}
const signed = (n) => (n > 0 ? `+${n}` : String(n));

/* A personal link is the whole security model, so the token cannot be the
   person's name — "?u=nana" and "?u=jack" were guessable, and guessing the
   commissioner's got you admin. Name stays as a readable prefix; the tail is
   random. */
function randTail(n = 6) {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';   // no look-alike characters
  const a = new Uint32Array(n);
  (crypto || window.crypto).getRandomValues(a);
  return Array.from(a, (x) => abc[x % abc.length]).join('');
}
const mintToken = (name) => `${slug(name)}-${randTail()}`;

function fmtKick(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return '';
  return d.toLocaleString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/* The condensed list splits the kickoff string: the day becomes a section
   heading, the clock stays on the row. A locale with no comma degrades to
   the whole string on the row, which is wrong-looking but never wrong. */
const other = (k) => (k === 'home' ? 'away' : 'home');
/* Every kickoff a GAME shows goes through this. A real ESPN game formats its
   own timestamp; the demo carries `whenLabel` instead, because its instants
   have to stay relative to Date.now() (or opening it in the evening finds
   every game already kicked off) while the CLOCK it shows has to be a real
   NFL slot. One is the deadline, the other is the label — they are different
   jobs and only the fixture ever needs them to disagree. */
const kickWhen  = (g) => (g && g.whenLabel) || fmtKick(g && g.date);
const kickClock = (g) => String(kickWhen(g)).split(',').pop().trim();
const kickDay   = (g) => String(kickWhen(g)).split(',').slice(0, 2).join(',').trim();

/* ---- app state -------------------------------------------------------- */
const S = {
  me: null,          // { id, display_name, is_admin, token }
  players: [],       // [{ id, display_name, is_admin }]
  picks: [],         // [{ player_id, week, team, entered_by }]
  week: 1,           // the week the Pick screen defaults to
  games: {},         // week -> [game]
  screen: 'pick',
  schemaCheck: null, // Admin's "does the database have every function" probe (v66)
  apWeek: 1,         // the week the admin "enter a pick" card is looking at
  apWho: null,      // keep the commissioner's chosen member when changing weeks
  weekPinned: false, // true once the user navigates weeks by hand
  liveWeek: null,    // the week the NFL is actually on, so we can offer a way back
  stView: 'table',   // 'table' | 'grid' — the standings' two looks
  renameOpen: false, // hold the "Change my name" fold open after a refusal
  /* Same reason as renameOpen: render() rebuilds a <details> SHUT, so a
     message about what just happened would appear attached to a control
     that folded itself away in the same frame. */
  newPhoneOpen: false, // hold the "Moving to a new phone?" fold open
  renameTried: null, // ...and keep what they typed, rather than binning it
  /* How the Pick screen orders the slate. 'time' is the default and is the
     schedule as the NFL plays it. 'odds' answers a different question — "who
     is most likely to win, out of the teams I have LEFT" — so it drops the
     teams already spent and ranks what remains. Deliberately in memory only:
     the owner's rule is that the week opens on kickoff order, so a reload
     goes back to it, while switching weeks inside one visit does not. */
  pickSort: 'time',  // 'time' | 'odds'
  fullWeek: null,    // the week the user asked to see in full, once locked
  sheet: null,       // id of the game whose matchup card is open
  confirming: null,  // { team, gameId } while the confirm step is up
  naming: null,      // player id awaiting "are you X?" confirmation
  reloading: false,  // guards the one-shot reload when a new version lands
  saving: false,     // a pick is being written — hold any auto-reload
  demo: lsGet('survivor:demo', '0') === '1',
  store: null,
  msg: null,         // { kind:'ok'|'bad', text }
};

/* ======================================================================
   STORAGE
   Two implementations behind one interface. LocalStore is this device only
   (fine for testing, useless for a league); SupaStore is the real one.
   Nothing above or below this block knows which is in use.
   ====================================================================== */

const LocalStore = {
  kind: 'local',
  _db() { return jGet('survivor:local', { players: [], picks: [], seq: 1 }); },
  /* ⚠️ Returns whether it actually stored. `jSet` swallows its exception, so
     a full or disabled localStorage used to look identical to a successful
     write — and `submitPick` returned {ok:true} regardless, so the app said
     "Locked in" over a pick that was never saved and the very next render
     showed no pick at all. */
  _save(db) {
    // ⚠️ NOT via `jSet` — that swallows the exception, and reading the key back
    // afterwards proves nothing because the PREVIOUS value is still sitting
    // there. Write directly so a refusal is actually visible.
    try { localStorage.setItem('survivor:local', JSON.stringify(db)); return true; }
    catch (e) { return false; }
  },
  _isAdmin(db, token) {
    const a = db.players.find((p) => p.token === token);
    return !!(a && a.is_admin);
  },

  async listPlayers() {
    return this._db().players.map((p) => ({
      id: p.id, display_name: p.display_name, is_admin: !!p.is_admin, claimed: !!p.claimed_at,
    }));
  },
  async listPicks() {
    return this._db().picks.filter((p) => p.season === SEASON);
  },
  async whoami(token) {
    const p = this._db().players.find((x) => x.token === token);
    return p ? { id: p.id, display_name: p.display_name, is_admin: !!p.is_admin, token: p.token } : null;
  },
  async tokenFor(adminToken, playerId) {
    const db = this._db();
    if (!this._isAdmin(db, adminToken)) return null;
    return (db.players.find((p) => p.id === playerId) || {}).token || null;
  },

  async submitPick(token, week, team, kickoffISO) {
    const db = this._db();
    const me = db.players.find((p) => p.token === token);
    if (!me) return { ok: false, error: 'Unknown link.' };
    // No kickoff means no game: the team is on bye (or the page is stale).
    // House rule 1 makes NO pick free, so burning a team on a bye would be
    // strictly worse than doing nothing — refuse it.
    if (!kickoffISO) return { ok: false, error: `The ${teamShort(team)} are not playing in week ${week}.` };
    // ⚠️ Fail CLOSED. `new Date('nonsense') <= new Date()` is FALSE, so a
    // corrupt kickoff from ESPN made the deadline check silently never fire
    // and the game pickable forever. A date we cannot read is a game we
    // cannot judge, which is the same as no game at all.
    const kick = new Date(kickoffISO);
    if (isNaN(kick)) return { ok: false, error: `We can't read the kickoff time for the ${teamShort(team)} — try again in a minute.` };
    if (kick <= new Date()) return { ok: false, error: 'That game has already started.' };
    const dup = db.picks.find((p) => p.player_id === me.id && p.season === SEASON && p.team === team && p.week !== week);
    if (dup) return { ok: false, error: `You already used the ${teamShort(team)} in week ${dup.week}.` };
    const cur = db.picks.find((p) => p.player_id === me.id && p.season === SEASON && p.week === week);
    // 🚨 Your week locks when YOUR game starts, not when the new one does.
    // Without this you could pick a Thursday team, watch it lose, then switch
    // to a Sunday team — the loss vanishes AND the spent team comes back,
    // because the row is overwritten rather than added to. That breaks "never
    // the same team twice", which is not a matter of interpretation.
    if (cur && cur.team !== team && cur.kickoff && new Date(cur.kickoff) <= new Date()) {
      return { ok: false, error: `Your ${teamShort(cur.team)} game has already started, so week ${week} is locked in.` };
    }
    if (cur) { cur.team = team; cur.kickoff = kickoffISO; cur.entered_by = 'self'; cur.updated_at = new Date().toISOString(); }
    else db.picks.push({ id: db.seq++, player_id: me.id, season: SEASON, week, team, kickoff: kickoffISO, entered_by: 'self', updated_at: new Date().toISOString() });
    if (!this._save(db)) {
      return { ok: false, error: 'This phone would not save your pick — its storage may be full, or Private Browsing is on.' };
    }
    return { ok: true };
  },

  /* Take this week's pick back off the board entirely (v65).
     House rule 1 makes a missed week FREE — no loss, no points, no team
     burned — so "no pick at all" is a legitimate place to end up, and until
     now the only way out of a pick was into a different one. Clearing hands
     the team back exactly as changing your mind already does.
     🚨 The deadline guard is the SAME one submitPick carries, for the same
     reason: once your game has started the week is decided, and clearing it
     would erase a result AND hand back a spent team — the v41 hole, reopened
     through a different door. ⚠️ It fails CLOSED on a kickoff we cannot read:
     a week we cannot judge must not be erasable. */
  async clearPick(token, week) {
    const db = this._db();
    const me = db.players.find((p) => p.token === token);
    if (!me) return { ok: false, error: 'Unknown link.' };
    const cur = db.picks.find((p) => p.player_id === me.id && p.season === SEASON && p.week === week);
    if (!cur) return { ok: true };            // nothing to clear is not a failure
    if (cur.kickoff) {
      const kick = new Date(cur.kickoff);
      if (isNaN(kick)) return { ok: false, error: `We can't read the kickoff time for the ${teamShort(cur.team)} — try again in a minute.` };
      if (kick <= new Date()) return { ok: false, error: `Your ${teamShort(cur.team)} game has already started, so week ${week} is locked in.` };
    }
    db.picks = db.picks.filter((p) => p !== cur);
    if (!this._save(db)) {
      return { ok: false, error: 'This phone would not save the change — its storage may be full, or Private Browsing is on.' };
    }
    return { ok: true };
  },

  async claimPlayer(playerId) {
    const db = this._db();
    const p = db.players.find((x) => x.id === playerId);
    if (!p) return { ok: false, error: 'That name is not in the league.' };
    if (p.claimed_at) return { ok: false, error: 'Somebody has already taken that name. Ask the commissioner.' };
    p.claimed_at = new Date().toISOString();
    this._save(db);
    return { ok: true, token: p.token, display_name: p.display_name, is_admin: !!p.is_admin };
  },
  async recoverPlayer(name) {
    const matches = this._db().players.filter(p => recoveryName(p.display_name) === recoveryName(name));
    const p = matches.length === 1 ? matches[0] : null;
    if (!p || p.is_admin || !p.claimed_at || p.archived) return { ok: false, error: 'Could not restore that name. Use your own link or ask the commissioner.' };
    return { ok: true, token: p.token };
  },
  async joinLeague(name) {
    const db = this._db();
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, error: 'Please type your name.' };
    // `maxlength` is a keyboard courtesy, not a rule — a paste or a stale page
    // walks straight past it, and a 500-character name breaks a card layout
    // somewhere for everybody.
    if (nm.length > 28) return { ok: false, error: 'That name is too long — 28 letters at most.' };
    if (db.players.some((p) => p.display_name.toLowerCase() === nm.toLowerCase())) {
      return { ok: false, error: 'That name is already in the league — tap it in the list instead.' };
    }
    let token = mintToken(nm);
    while (db.players.some((p) => p.token === token)) token = mintToken(nm);
    db.players.push({ id: db.seq++, display_name: nm, token, is_admin: false, claimed_at: new Date().toISOString() });
    this._save(db);
    return { ok: true, token };
  },
  async releaseMe(token) {
    const db = this._db();
    const me = db.players.find((x) => x.token === token);
    if (!me) return { ok: false, error: 'Unknown link.' };
    if (db.picks.some((x) => x.player_id === me.id && x.season === SEASON)) {
      return { ok: false, error: 'You have already made picks — ask the commissioner to sort this out.' };
    }
    me.claimed_at = null;
    this._save(db);
    return { ok: true };
  },
  /* 🚨 The token is NOT re-minted. It is derived from the name at creation
     and is the credential ever after — in localStorage, in the address bar,
     in whatever Home Screen icon they made. Re-minting it here would sign
     somebody out of their own bookmark, which is the one thing this app
     promises never to make them deal with. */
  async renameMe(token, name) {
    const db = this._db();
    const me = db.players.find((x) => x.token === token);
    if (!me) return { ok: false, error: 'Unknown link.' };
    const nm = String(name || '').trim();
    if (!nm) return { ok: false, error: 'Please type your name.' };
    if (nm.length > 28) return { ok: false, error: 'That name is too long — 28 letters at most.' };
    // Excluding yourself, so "nana" -> "Nana" is a fix rather than a clash.
    if (db.players.some((p) => p.id !== me.id && p.display_name.toLowerCase() === nm.toLowerCase())) {
      return { ok: false, error: 'Somebody in the league is already called that.' };
    }
    me.display_name = nm;
    this._save(db);
    return { ok: true, display_name: nm };
  },
  async unclaim(adminToken, playerId) {
    const db = this._db();
    if (!this._isAdmin(db, adminToken)) return { ok: false, error: 'Not an admin.' };
    const p = db.players.find((x) => x.id === playerId);
    if (p) { p.claimed_at = null; this._save(db); }
    return { ok: true };
  },
  async hideName(adminToken, playerId) {
    const db = this._db();
    if (!this._isAdmin(db, adminToken)) return { ok: false, error: 'Not an admin.' };
    const p = db.players.find((x) => x.id === playerId);
    if (!p) return { ok: false, error: 'That name is not in the league.' };
    p.claimed_at = p.claimed_at || new Date().toISOString();
    if (!this._save(db)) return { ok: false, error: 'This phone could not save the change. Try again.' };
    return { ok: true };
  },

  async addPlayer(adminToken, name) {
    const db = this._db();
    if (db.players.length && !this._isAdmin(db, adminToken)) return { ok: false, error: 'Not an admin.' };
    let token = mintToken(name);
    while (db.players.some((p) => p.token === token)) token = mintToken(name);
    const first = db.players.length === 0;   // the very first player is the commissioner
    db.players.push({ id: db.seq++, display_name: name, token, is_admin: first });
    this._save(db);
    return { ok: true, token };
  },
  async removePlayer(adminToken, playerId) {
    const db = this._db();
    if (!this._isAdmin(db, adminToken)) return { ok: false, error: 'Not an admin.' };
    const me = db.players.find((x) => x.token === adminToken);
    const target = db.players.find((x) => x.id === playerId);
    if (!target) return { ok: true };
    /* 🚨 The one unrecoverable action in the app — see admin_del_player in
       schema.sql. A league with no admin cannot get one back from inside the
       app, because admin_add_player only bootstraps while players is empty
       and join_league never grants admin. */
    if (me && me.id === target.id) {
      return { ok: false, error: 'You cannot remove yourself — you are the commissioner. Use "Put back on list" if you want to sign in again on a new phone.' };
    }
    if (target.is_admin && db.players.filter((x) => x.is_admin).length <= 1) {
      return { ok: false, error: 'That is the only commissioner — removing them would leave the league with nobody in charge, and it cannot be undone from inside the app.' };
    }
    db.players = db.players.filter((p) => p.id !== playerId);
    db.picks = db.picks.filter((p) => p.player_id !== playerId);
    this._save(db);
    return { ok: true };
  },
  async adminSetPick(adminToken, playerId, week, team, kickoffISO) {
    const db = this._db();
    if (!this._isAdmin(db, adminToken)) return { ok: false, error: 'Not an admin.' };
    if (team && !kickoffISO) return { ok: false, error: `The ${teamShort(team)} are on bye in week ${week}.` };
    // Without this the commissioner could enter a pick on a game that has
    // already kicked off — or finished — which is a pick made with hindsight.
    if (team && isNaN(new Date(kickoffISO))) {
      return { ok: false, error: `We can't read the kickoff time for the ${teamShort(team)} — try again in a minute.` };
    }
    if (team && new Date(kickoffISO) <= new Date()) {
      return { ok: false, error: `That game has already started — you cannot enter a pick for it.` };
    }
    if (team) {
      const dup = db.picks.find((p) => p.player_id === playerId && p.season === SEASON && p.team === team && p.week !== week);
      if (dup) return { ok: false, error: `They already used the ${teamShort(team)} in week ${dup.week}.` };
    }
    // 🚨 A decided week is decided for the commissioner too — otherwise
    // "helping Nana with her late pick" erases the result she already has and
    // hands her spent team back. Same guard as submitPick.
    const cur = db.picks.find((p) => p.player_id === playerId && p.season === SEASON && p.week === week);
    if (cur && cur.team !== team && cur.kickoff && new Date(cur.kickoff) <= new Date()) {
      return { ok: false, error: `Their ${teamShort(cur.team)} game has already started, so week ${week} is locked in.` };
    }
    db.picks = db.picks.filter((p) => !(p.player_id === playerId && p.season === SEASON && p.week === week));
    if (team) db.picks.push({ id: db.seq++, player_id: playerId, season: SEASON, week, team, kickoff: kickoffISO, entered_by: 'admin', updated_at: new Date().toISOString() });
    this._save(db);
    return { ok: true };
  },
};

/* Every database function this file calls. ⚠️ tests/schema.js asserts this
   equals the set of _rpc('…') call sites, both ways — a function added to the
   app but not to this list is one the Admin probe would never notice missing,
   which is exactly the silence v66 exists to break. */
const LEAGUE_RPCS = ['whoami', 'claim_player', 'join_league', 'admin_unclaim', 'admin_hide_name', 'release_me', 'rename_me',
  'submit_pick', 'clear_pick', 'admin_add_player', 'admin_del_player', 'admin_token_for', 'admin_set_pick', 'recover_player'];
const OPTIONAL_RPCS = ['league_health', 'admin_pick_history', 'admin_archive_player'];

/* --- Supabase. Plain fetch against PostgREST; no SDK, no build step. ---- */
const SupaStore = {
  kind: 'cloud',
  capabilities: new Set(),
  async _rpc(fn, body) {
    // ⚠️ A ceiling, like the ESPN calls have. Without one, a phone on a bad
    // signal sits on a silently pending write with the dialog already closed
    // and no way to tell whether it worked.
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 20000);
    let r;
    try {
      r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
        method: 'POST', signal: ctl.signal,
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
      });
    } catch (e) {
      throw new Error(e && e.name === 'AbortError'
        ? 'That took too long — check your signal and try again.'
        : "Couldn't reach the league. Check your signal and try again.");
    } finally { clearTimeout(to); }
    if (!r.ok) {
      // ⚠️ Read the body. Postgres puts the useful sentence in `message`, and
      // throwing the bare status put "submit_pick failed (409)" on a
      // 95-year-old's screen — which reads as "the app is broken" and ends in
      // a phone call to the commissioner.
      let why = '', code = '';
      try { const j = await r.json(); why = j && (j.message || j.hint || j.details) || ''; code = (j && j.code) || ''; } catch (e) {}
      /* 🚨 A FUNCTION THE APP CALLS THAT THE DATABASE DOES NOT HAVE (v66).
         v65 shipped clear_pick in schema.sql, and the owner tapped the button
         before the file had been re-run in Supabase — so a relative-facing
         screen printed "Could not find the function public.clear_pick(p_token,
         p_week) in the schema cache". That is PostgREST's sentence, not a
         person's, and it will recur on every release that adds a function.
         Name the cause and the one person who can fix it; the commissioner
         gets the function's name too, because for him it IS the fix. */
      if (code === 'PGRST202' || /could not find the function/i.test(why)) {
        const mine = S.me && S.me.is_admin;
        why = `This part of the app needs ${LEAGUE_ADMIN_NAME} to update the league database — nothing is wrong with your phone.`
          + (mine ? ` (Missing: ${fn}. Paste schema.sql into the Supabase SQL editor and Run — the Admin tab checks this for you.)` : '');
      }
      throw Object.assign(new Error(why || (r.status >= 500
        ? 'The league is not answering right now. Try again in a minute.'
        : 'That did not save. Try again.')), { status: r.status });
    }
    return r.json();
  },
  /* Which functions the database actually has. PostgREST publishes an
     OpenAPI document at the API root listing every exposed /rpc/<name>, so
     the Admin screen can tell the commissioner "your database is missing X"
     BEFORE a relative finds out by tapping. Degrades to null: a probe that
     cannot run is "could not check", never "all good". */
  async rpcNames() {
    const j = await this._get('');
    if (!j || !j.paths || typeof j.paths !== 'object') return null;
    return Object.keys(j.paths).filter((k) => k.startsWith('/rpc/')).map((k) => k.slice(5));
  },
  async _get(path) {
    /* ⚠️ Same treatment as _rpc, and for the same reason. This had no
       try/catch and no timeout, so a phone with no signal threw the browser's
       own "Failed to fetch" — and that string was printed straight onto the
       boot screen. "Failed to fetch" tells a 95-year-old nothing except that
       something is broken, which is how a blip becomes a phone call. */
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 20000);
    let r;
    try {
      r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        signal: ctl.signal,
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
      });
    } catch (e) {
      throw new Error(e && e.name === 'AbortError'
        ? 'That took too long — check your signal and try again.'
        : "Couldn't reach the league. Check your signal and try again.");
    } finally { clearTimeout(to); }
    if (!r.ok) {
      let why = '';
      try { const j = await r.json(); why = j && (j.message || j.hint) || ''; } catch (e) {}
      throw new Error(why || (r.status >= 500
        ? 'The league is not answering right now. Try again in a minute.'
        : 'That did not load. Try again.'));
    }
    return r.json();
  },

  // players_public is a VIEW that omits the token column, so the anon key can
  // read the roster without handing out everybody's personal link.
  listPlayers() { return this._get(`players_public?select=id,display_name,is_admin,claimed${this.capabilities.has('admin_archive_player') ? ',archived' : ''}&order=display_name`); },
  claimPlayer(playerId) { return this._rpc('claim_player', { p_player_id: playerId }); },
  recoverPlayer(name) { return this._rpc('recover_player', { p_name: name }); },
  joinLeague(name)      { return this._rpc('join_league', { p_name: name }); },
  unclaim(adminToken, id) { return this._rpc('admin_unclaim', { p_admin_token: adminToken, p_player_id: id }); },
  hideName(adminToken, id) { return this._rpc('admin_hide_name', { p_admin_token: adminToken, p_player_id: id }); },
  releaseMe(token)        { return this._rpc('release_me', { p_token: token }); },
  renameMe(token, name)   { return this._rpc('rename_me', { p_token: token, p_name: name }); },
  listPicks() { return this._get(`picks?season=eq.${SEASON}&select=player_id,week,team,kickoff,entered_by`); },
  pickHistory(token) { return this._rpc('admin_pick_history', { p_admin_token: token }); },
  archivePlayer(token, id, archived) { return this._rpc('admin_archive_player', { p_admin_token: token, p_player_id: id, p_archived: archived }); },
  health(token) { return this._rpc('league_health', { p_admin_token: token }); },
  async whoami(token) {
    const r = await this._rpc('whoami', { p_token: token });
    return r && r.id ? r : null;
  },
  async tokenFor(adminToken, playerId) {
    const r = await this._rpc('admin_token_for', { p_admin_token: adminToken, p_player_id: playerId });
    return r && r.token ? r.token : null;
  },
  submitPick(token, week, team, kickoffISO) {
    return this._rpc('submit_pick', { p_token: token, p_week: week, p_team: team, p_kickoff: kickoffISO || null });
  },
  clearPick(token, week) {
    return this._rpc('clear_pick', { p_token: token, p_week: week });
  },
  addPlayer(adminToken, name)        { return this._rpc('admin_add_player', { p_admin_token: adminToken, p_name: name }); },
  removePlayer(adminToken, id)       { return this._rpc('admin_del_player', { p_admin_token: adminToken, p_player_id: id }); },
  adminSetPick(adminToken, id, w, t, kickoffISO) {
    return this._rpc('admin_set_pick', { p_admin_token: adminToken, p_player_id: id, p_week: w, p_team: t || null, p_kickoff: kickoffISO || null });
  },
};

function pickStore() {
  /* 🚨 DEMO MODE IS ALWAYS ON-DEVICE, whatever is configured. It replaces the
     schedule with a made-up one, so a pick made while it is on carries a fake
     kickoff — and before this it still wrote to the REAL league, meaning a
     demo pick could slip past a real deadline and "Load a demo family" would
     have put the invented relatives into the actual roster. There was a
     confirm dialog in front of that, which is not the same as it being safe.
     The demo is a sandbox on your own phone now; nothing it does can reach
     anybody else. (It is also what lets the test suite drive the app with no
     network at all.) */
  if (lsGet('survivor:demo', '0') === '1') return LocalStore;
  const cfg = jGet('survivor:sb', null);
  if (cfg && cfg.url && cfg.key) { SUPABASE_URL = cfg.url; SUPABASE_KEY = cfg.key; }
  return (SUPABASE_URL && SUPABASE_KEY) ? SupaStore : LocalStore;
}

/* ======================================================================
   GAMES — real ones from ESPN, or a deterministic demo season.
   The demo exists because the real season does not start until 10 Sep 2026,
   so without it there is literally nothing to grade and the standings and
   history screens cannot be exercised at all.
   ====================================================================== */

const DEMO_WEEK = 10;  // the demo "today": weeks 1-9 are played, week 10 is in progress
/* Games REMOVED from a demo week, to put teams on bye. Without this the demo
   plays all 32 teams every week and bye handling cannot be exercised at all —
   which is exactly how the admin bye hole survived the first test pass. */
const DEMO_BYES = { 5: 1, 6: 2, 7: 3, 8: 3, 9: 2, 10: 2 };
/* One real tie, so the "neither a win nor a loss" rule can be seen. */
const DEMO_TIE = { week: 3, game: 5 };

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* Circle-method round robin: 16 games, all 32 teams, nobody twice. */
function roundRobin(round) {
  const rest = ABBRS.slice(1);
  const r = round % rest.length;
  const rot = rest.slice(r).concat(rest.slice(0, r));
  const arr = [ABBRS[0]].concat(rot);
  const out = [];
  for (let i = 0; i < 16; i++) out.push([arr[i], arr[31 - i]]);
  return out;
}

/* Records as they stood BEFORE the given week, from the demo season itself,
   so the matchup card's numbers agree with its own standings. */
const _demoRecCache = {};
function demoRecords(beforeWeek) {
  if (_demoRecCache[beforeWeek]) return _demoRecCache[beforeWeek];
  const r = {};
  for (const a of ABBRS) r[a] = { w: 0, l: 0, t: 0, hw: 0, hl: 0, aw: 0, al: 0 };
  for (let w = 1; w < beforeWeek; w++) {
    for (const g of demoGames(w)) {
      if (g.state !== 'post') continue;
      const d = g.home.score - g.away.score;
      const H = r[g.home.abbr], A = r[g.away.abbr];
      if (!H || !A) continue;
      if (d > 0) { H.w++; H.hw++; A.l++; A.al++; }
      else if (d < 0) { H.l++; H.hl++; A.w++; A.aw++; }
      else { H.t++; A.t++; }
    }
  }
  return (_demoRecCache[beforeWeek] = r);
}
const recStr = (o) => `${o.w}-${o.l}${o.t ? `-${o.t}` : ''}`;

/* The real slots an NFL week is played in, Eastern, in the order they run.
   `at` is hours from the Sunday-1:00 kickoff, so the whole week hangs off one
   anchor; `state` is what that slot looks like from a Sunday just after one.
   Everyone in this league is on the east coast, so ET labels are the times
   they will actually see on television. */
const DEMO_SLOTS = [
  { key: 'THU',  day: 4, at: -68.75, label: '8:15 PM', state: 'post' },  // Thursday night
  { key: 'SUN1', day: 0, at:   0,    label: '1:00 PM', state: 'in'   },  // the early window
  { key: 'SUN4', day: 0, at:   3.08, label: '4:05 PM', state: 'pre'  },  // late afternoon
  { key: 'SUN425', day: 0, at: 3.42, label: '4:25 PM', state: 'pre'  },
  { key: 'SNF',  day: 0, at:   7.33, label: '8:20 PM', state: 'pre'  },  // Sunday night
  { key: 'MON',  day: 1, at:  31.25, label: '8:15 PM', state: 'pre'  },  // Monday night
];

/* Which slot each game of a week lands in. A real week is one Thursday game,
   most of the slate at 1:00, a handful in the late afternoon, then the two
   night games — and it has to keep that SHAPE at any slate size, because bye
   weeks change how many games there are. */
function demoSlotFor(i, n) {
  if (i === 0) return DEMO_SLOTS[0];                    // Thursday
  if (n >= 5 && i === n - 1) return DEMO_SLOTS[5];      // Monday night
  if (n >= 5 && i === n - 2) return DEMO_SLOTS[4];      // Sunday night
  const mid = n - (n >= 5 ? 3 : 1);                     // games between them
  const late = Math.max(2, Math.round(mid * 0.3));      // the 4:05 / 4:25 window
  const early = mid - late;
  if (i <= early) return DEMO_SLOTS[1];                 // 1:00
  return (i - early) % 2 ? DEMO_SLOTS[2] : DEMO_SLOTS[3];
}

/* The Sunday a demo week is played on, so its labels carry a real date.
   Week 1 of the 2026 season opens Thursday 10 Sep, so Sunday of week N is
   13 Sep + (N-1) weeks. Display only — never a deadline. */
function demoSunday(week) {
  const d = new Date(Date.UTC(SEASON, 8, 13, 17, 0, 0));   // 13 Sep, 1:00 PM ET
  d.setUTCDate(d.getUTCDate() + (week - 1) * 7);
  return d;
}

function demoGames(week) {
  const rnd = mulberry32(week * 7919 + 13);
  const dayMs = 86400000;
  const rec = week > 1 ? demoRecords(week) : null;
  const drop = DEMO_BYES[week] || 0;
  const n = 16 - drop;
  return roundRobin(week - 1).slice(0, n).map((pair, i) => {
    // ⚠️ The INSTANT stays relative to Date.now(), always. Pinning it to a
    // clock time meant opening the demo in the evening found every upcoming
    // game already kicked off and refused every pick. The LABEL is separate
    // (`whenLabel`) and carries the real NFL slot, which is what makes the
    // slate readable — a 5:00 AM kickoff is not a thing.
    const slot = demoSlotFor(i, n);
    let state, date, whenLabel = null;
    const hours = (h) => new Date(Date.now() + h * 3600000);
    const sun = demoSunday(week);
    const dayName = (off) => new Date(sun.getTime() + off * dayMs)
      .toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' });
    if (week < DEMO_WEEK)      { state = 'post'; date = new Date(Date.now() + (week - DEMO_WEEK) * 7 * dayMs); }
    else if (week > DEMO_WEEK) { state = 'pre';  date = new Date(Date.now() + (week - DEMO_WEEK) * 7 * dayMs); }
    else {
      state = slot.state;
      // 20 minutes past the 1:00 kickoff: the early window is under way, the
      // afternoon and both night games are still there to be picked.
      date = hours(slot.at - 0.34);
    }
    // Every demo game gets a real-looking kickoff, past weeks included.
    const dayOff = slot.day === 4 ? -3 : slot.day === 1 ? 1 : 0;
    whenLabel = `${dayName(dayOff)}, ${slot.label}`;
    if (week === DEMO_WEEK) date.setSeconds(0, 0); else date.setMinutes(0, 0, 0);
    const scored = state === 'post' || state === 'in';
    let hs = scored ? 10 + Math.floor(rnd() * 29) : null;
    let as = scored ? 10 + Math.floor(rnd() * 29) : null;
    // Twenty minutes in is the FIRST QUARTER, so these are first-quarter
    // scores. The old 0.6 scaling put 20-odd points on the board next to a
    // "1Q" clock, which is the kind of detail that makes a fixture feel fake.
    if (state === 'in') { hs = Math.floor(hs * 0.2); as = Math.floor(as * 0.2); }
    if (state === 'post' && week === DEMO_TIE.week && i === DEMO_TIE.game) { as = hs; }

    // A plausible, deterministic line so the matchup card is testable offline.
    const homeFav = rnd() < 0.58;                       // home teams are favoured more often
    const by = Math.round((1 + rnd() * 12) * 2) / 2;    // 1.0 .. 13.0, on the half point
    const favAbbr = homeFav ? pair[1] : pair[0];
    const ml = (fav) => {
      const p = ncdf(by / 13.5);                        // the favourite's win probability
      const q = fav ? p : 1 - p;
      return q >= 0.5 ? -Math.round((q / (1 - q)) * 100) : Math.round(((1 - q) / q) * 100);
    };
    const side = (abbr, isHome) => {
      const o = rec && rec[abbr];
      return {
        abbr, score: isHome ? hs : as,
        rec: o ? recStr(o) : '0-0',
        recHome: o ? `${o.hw}-${o.hl}` : '0-0',
        recRoad: o ? `${o.aw}-${o.al}` : '0-0',
      };
    };
    return {
      id: `demo-${week}-${i}`, week, date: date.toISOString(), state, whenLabel,
      statusText: state === 'post' ? 'Final'
        // 20 minutes of real time in, allowing for stoppages: mid-first-quarter.
        : state === 'in' ? `1Q · ${5 + Math.floor(rnd() * 5)}:${10 + Math.floor(rnd() * 49)}`
        : whenLabel,
      tv: slot.key === 'THU' ? 'Prime Video' : slot.key === 'MON' ? 'ESPN'
        : slot.key === 'SNF' ? 'NBC' : (i % 3 === 0 ? 'CBS' : 'FOX'),
      odds: {
        det: `${favAbbr} -${by}`, favAbbr, favBy: by,
        ou: Math.round((38 + rnd() * 14) * 2) / 2,
        hML: ml(homeFav), aML: ml(!homeFav),
        homeFav, awayFav: !homeFav, provider: 'Demo book',
      },
      away: side(pair[0], false), home: side(pair[1], true),
    };
  });
}

/* ⚠️ ESPN PUBLISHES ODDS IN (AT LEAST) THREE SHAPES, and which one a given
   week returns has varied — exactly like broadcasts (see the note in
   `normGame`, where reading only one shape would have shown a blank channel on
   real NFL games while every demo game showed one). Two are documented below;
   the third, the one actually observed live, is at the moneyline read further
   down. The long-standing scoreboard shape is flat:
     { details:"SEA -3.5", spread:-3.5, overUnder:44.5,
       homeTeamOdds:{ favorite:true,  moneyLine:-180 },
       awayTeamOdds:{ favorite:false, moneyLine:150  } }
   The newer one nests every price under current / close / open, with the
   moneyline as an OBJECT whose number is a STRING carrying a leading +:
     { homeTeamOdds:{ current:{ moneyLine:{ american:"-180", value:-180 },
                                pointSpread:{ alternateDisplayValue:"-3.5" } } },
       current:{ total:{ alternateDisplayValue:"o44.5" } } }
   ⚠️ Reading only the flat one is not a visible error — `hML`/`aML` come back
   null and every win percentage silently drops to the spread (a `~`) or to
   nothing at all, on the one screen where somebody is choosing. The sandbox
   reaches neither ESPN nor any other book, so this reads BOTH shapes and
   `tests/espnodds.js` feeds it both verbatim. */
function normOdds(comp) {
  const o = (comp.odds || [])[0];
  if (!o) return null;
  const num = (v) => (v == null || v === '' || isNaN(Number(v)) ? null : Number(v));
  /* A price in either shape: a bare number, or an object whose number may be a
     STRING with a leading + ("+150"). `Number('+150')` is 150, so nothing needs
     parsing — but `Number({})` is NaN, which is exactly why reading the flat key
     against the nested shape returned null quietly instead of throwing. */
  const val = (v) => (v == null ? null
    : typeof v !== 'object' ? num(v)
    : num(v.american != null ? v.american : v.value != null ? v.value : v.displayValue));
  /* The first of the side itself / current / close / open that carries a price.
     `close` is the final posted price on a finished game; `open` is a last resort. */
  const from = (t, field) => {
    for (const b of [t, t.current, t.close, t.open]) {
      const hit = b ? val(b[field]) : null;
      if (hit != null) return hit;
    }
    return null;
  };
  const hT = o.homeTeamOdds || {}, aT = o.awayTeamOdds || {};
  /* 🚨 THE THIRD SHAPE — the one ESPN ACTUALLY SERVES (v62), read off the
     owner's phone on 6 Sep 2026 after two rounds of guessing at it. The
     moneyline is not inside homeTeamOdds/awayTeamOdds at all: it is a SIBLING
     key on the odds entry, LOWERCASE, with home/away each carrying close/open
     and the price as a string under `odds`:
       "moneyline": { "home": { "close": { "odds": "-180" }, "open": { "odds": "-192" } },
                      "away": { "close": { "odds": "+150" }, ... } }
     `close` is the latest posted price on a game not yet played (it opened at
     -192 and had moved to -180), so it is preferred over `open`; `current` is
     read first in case a live game carries one. ⚠️ JSON keys are
     case-sensitive: `moneyline` and `moneyLine` are different keys, and the
     two shapes above use the capitalised one. */
  const mlBlock = o.moneyline && typeof o.moneyline === 'object' ? o.moneyline : null;
  const mlOf = (t, side) => {
    const direct = from(t, 'moneyLine');
    if (direct != null) return direct;
    const blk = mlBlock && mlBlock[side];
    return blk && typeof blk === 'object' ? from(blk, 'odds') : null;
  };
  const hML = mlOf(hT, 'home'), aML = mlOf(aT, 'away');

  const det = o.details || '';                       // e.g. "BAL -6.5"
  let favAbbr = null, favBy = null;
  const m = det.match(/([A-Z]{2,4})\s*[-]\s*(\d+(?:\.\d)?)/);
  if (m) { favAbbr = fixAbbr(m[1]); favBy = Math.abs(Number(m[2])); }

  /* The spread, home-oriented: negative means the home side is laying points.
     ⚠️ Only the DISPLAY strings carry the line in the nested shape —
     `pointSpread.american` is the price ON the spread (-110), not the number of
     points, so reading it the way a moneyline is read puts a 110-point spread
     on the card. */
  const lineOf = (t) => {
    for (const b of [t.current, t.close, t.open]) {
      const ps = b && b.pointSpread;
      const s = ps ? (num(ps.alternateDisplayValue) ?? num(ps.displayValue)) : null;
      if (s != null) return s;
    }
    return null;
  };
  let homeSpread = num(o.spread);
  if (homeSpread == null) homeSpread = lineOf(hT);
  if (homeSpread == null) { const a = lineOf(aT); if (a != null) homeSpread = -a; }
  if (favBy == null && homeSpread != null) favBy = Math.abs(homeSpread);

  /* 🚨 THE TOTAL, and the bug v61 shipped here (fixed v63). ESPN puts a
     `total` OBJECT beside `overUnder`, exactly as it puts a `moneyline` object
     beside the team odds — and v61 preferred `total`, found no number inside
     it, and RETURNED, never falling back to the `overUnder: 44.5` sitting one
     key away. The card read "Total —" on live games while every fixture
     passed, because no fixture carried both keys at once.
     ⚠️ The rule this is written to: **a candidate that yields nothing must
     never block the next candidate.** Try them all, take the first that
     actually produces a number. `overUnder` goes first because it is the one
     shape observed live. */
  // "o44.5" / "u44.5" carry a prefix; a bare number does not.
  const numOU = (v) => num(String(v == null ? '' : v).replace(/^[ou]/i, ''));
  /* A total as an OBJECT: sometimes it states the line directly, sometimes it
     only hangs it off over/under → close/open, next to that side's price.
     ⚠️ `odds` there is the PRICE (-110); `line` is the number of points —
     the same trap as `pointSpread.american` above. */
  const digTotal = (t) => {
    if (t == null) return null;
    if (typeof t !== 'object') return numOU(t);
    const direct = numOU(t.alternateDisplayValue ?? t.displayValue ?? t.value ?? t.line);
    if (direct != null) return direct;
    for (const side of [t.over, t.under]) {
      if (!side || typeof side !== 'object') continue;
      for (const b of [side, side.current, side.close, side.open]) {
        const n = b ? numOU(b.line ?? b.value ?? b.alternateDisplayValue ?? b.displayValue) : null;
        if (n != null) return n;
      }
    }
    return null;
  };
  const totalOf = () => {
    for (const b of [o, o.current, o.close, o.open]) {
      if (!b) continue;
      for (const cand of [b.overUnder, b.total]) {
        const n = digTotal(cand);
        if (n != null) return n;
      }
    }
    return null;
  };

  /* Which side is favoured. The flags exist only on the flat shape, so fall back
     to the sign of the spread and then to the moneylines — `matchupRead` needs
     one of these to point a spread at a team when `details` names nobody. */
  let homeFav = !!hT.favorite, awayFav = !!aT.favorite;
  if (!homeFav && !awayFav) {
    if (homeSpread != null && homeSpread !== 0) { homeFav = homeSpread < 0; awayFav = !homeFav; }
    else if (hML != null && aML != null && hML !== aML) { homeFav = hML < aML; awayFav = !homeFav; }
  }

  return {
    det, favAbbr, favBy,
    ou: totalOf(),
    hML, aML, homeFav, awayFav,
    provider: (o.provider && o.provider.name) || '',
  };
}

function normGame(ev, week) {
  const comp = (ev.competitions || [])[0] || {};
  const cs = comp.competitors || [];
  const h = cs.find((c) => c.homeAway === 'home') || cs[0] || {};
  const a = cs.find((c) => c.homeAway === 'away') || cs[1] || {};
  const st = (ev.status && ev.status.type) || (comp.status && comp.status.type) || {};
  const recOf = (c, type) => {
    const rs = c.records || [];
    const hit = rs.find((r) => r.type === type) || (type === 'total' ? rs[0] : null);
    return (hit && hit.summary) || '';
  };
  const side = (c) => ({
    abbr: fixAbbr((c.team || {}).abbreviation),
    score: c.score == null || c.score === '' ? null : Number(c.score),
    rec: recOf(c, 'total'),
    recHome: recOf(c, 'home'),
    recRoad: recOf(c, 'road'),
  });
  // ESPN publishes the channel in two shapes and which one it uses varies by
  // sport and by week, so read both — the main Sports-Hub app learned this the
  // same way. `geoBroadcasts` is the richer one when it is there.
  const names = [];
  (comp.geoBroadcasts || []).forEach((b) => {
    const n = (b.media && (b.media.shortName || b.media.callLetters)) || '';
    if (n) names.push(n);
  });
  if (!names.length) (comp.broadcasts || []).forEach((b) => (b.names || []).forEach((n) => n && names.push(n)));
  return {
    id: ev.id, week,
    date: ev.date || comp.date,
    state: st.state || 'pre',                       // 'pre' | 'in' | 'post'
    statusText: st.shortDetail || st.detail || st.description || '',
    tv: [...new Set(names)].join(', '),
    odds: normOdds(comp),
    home: side(h), away: side(a),
  };
}

const memCache = {};
const SCORE_MAX_AGE = 6 * 60 * 60 * 1000;
const scoreFetchedAt = {}, scoreStale = {};
/* Keep quotes separate from the scoreboard: ESPN often removes odds from a
   final game's scoreboard. A saved pregame quote survives that refresh; an
   explicit closing quote from the event summary supersedes it. Never infer a
   historical quote from an in-play or final scoreboard's current odds. */
const priceCache = {}, priceAttempts = {};
function priceKey(g) { return `survivor:price:${SEASON}:${g.week}:${g.id}`; }
function savedPrice(g) {
  if (!g?.id || !g.home?.abbr || !g.away?.abbr) return null;
  const key = priceKey(g);
  const entry = priceCache[key] || jGet(key, null);
  if (!entry || entry.season !== SEASON || entry.week !== g.week || String(entry.id) !== String(g.id)
      || entry.home !== g.home.abbr || entry.away !== g.away.abbr
      || Date.parse(entry.date) !== Date.parse(g.date) || !Number.isFinite(Date.parse(g.date))) return null;
  priceCache[key] = entry;
  return entry;
}
function savePrice(g, odds, origin) {
  const date = Date.parse(g.date), old = savedPrice(g);
  if (!Number.isFinite(date) || !g.id || !g.home?.abbr || !g.away?.abbr) return false;
  if (origin === 'pregame' && (g.state !== 'pre' || Date.now() >= date || old?.origin === 'close')) return false;
  if (origin !== 'close' && origin !== 'pregame') return false;
  if (matchupRead({ ...g, odds }).pHome == null) return false;
  const entry = { season: SEASON, week: g.week, id: String(g.id), date: g.date,
    home: g.home.abbr, away: g.away.abbr, origin, capturedAt: Date.now(), odds };
  priceCache[priceKey(g)] = entry;
  jSet(priceKey(g), entry);
  return true;
}
function summaryClosingOdds(payload, g) {
  const header = payload?.header, comp = header?.competitions?.[0];
  const sides = comp?.competitors || [];
  if (header?.season?.year !== SEASON || header?.season?.type !== 2 || header.week !== g.week
      || String(header.id) !== String(g.id) || String(comp.id) !== String(g.id)
      || !Number.isFinite(Date.parse(comp.date)) || Date.parse(comp.date) !== Date.parse(g.date)
      || comp.status?.type?.state !== 'post'
      || fixAbbr(sides.find((s) => s.homeAway === 'home')?.team?.abbreviation) !== g.home.abbr
      || fixAbbr(sides.find((s) => s.homeAway === 'away')?.team?.abbreviation) !== g.away.abbr) return null;
  const close = payload.pickcenter?.[0];
  const number = (value) => value == null || value === '' ? null :
    Number.isFinite(Number(value)) ? Number(value) : null;
  const hML = number(close?.moneyline?.home?.close?.odds);
  const aML = number(close?.moneyline?.away?.close?.odds);
  const spread = number(close?.pointSpread?.home?.close?.line);
  if ((hML == null || aML == null) && spread == null) return null;
  return { hML, aML, favBy: spread == null ? null : Math.abs(spread),
    favAbbr: spread == null ? null : spread <= 0 ? g.home.abbr : g.away.abbr,
    homeFav: spread != null && spread <= 0, awayFav: spread != null && spread > 0,
    provider: close.provider?.name || '' };
}
let recoveringPrices = null;
async function recoverHistoricalOdds() {
  if (S.demo || recoveringPrices) return recoveringPrices;
  const unique = new Map();
  for (const p of S.picks) {
    const g = gameForTeam(S.games[p.week] || [], p.team);
    if (g?.state === 'post' && Number.isFinite(Date.parse(g.date))
        && Number.isFinite(g.home.score) && Number.isFinite(g.away.score)
        && savedPrice(g)?.origin !== 'close' && Date.now() - (priceAttempts[priceKey(g)] || 0) > 300000) {
      unique.set(priceKey(g), g);
    }
  }
  const games = [...unique.values()];
  if (!games.length) return;
  recoveringPrices = (async () => {
    let changed = false, i = 0;
    await Promise.all(Array.from({ length: Math.min(3, games.length) }, async () => {
      while (i < games.length) {
        const g = games[i++];
        priceAttempts[priceKey(g)] = Date.now();
        const ctl = new AbortController(), timeout = setTimeout(() => ctl.abort(), 9000);
        try {
          const response = await fetch(`${ESPN_SUMMARY}?event=${encodeURIComponent(g.id)}`, { signal: ctl.signal });
          if (!response.ok) continue;
          const odds = summaryClosingOdds(await response.json(), g);
          if (odds) changed = savePrice(g, odds, 'close') || changed;
        } catch (e) { /* Keep the last known price, and retry on a later visit. */ }
        finally { clearTimeout(timeout); }
      }
    }));
    if (changed && S.screen === 'stats') {
      if (S.sheet?.startsWith('stats:')) {
        const id = S.players.find((p) => String(p.id) === S.sheet.slice(6))?.id;
        if (id != null) openPlayerStats(id);
      }
      else renderStats();
    }
  })().finally(() => { recoveringPrices = null; });
  return recoveringPrices;
}
async function weekGames(week, force = false) {
  if (S.demo) return (S.games[week] = demoGames(week));
  if (!force && S.games[week]?.length) return S.games[week];
  const ck = `survivor:wk:${SEASON}:${week}`;
  const cached = jGet(ck, null);
  const saved = Array.isArray(cached) ? cached : cached?.games;
  const usable = saved?.length && saved.every((g) => g?.home && g?.away
    && g.state === 'post' && Number.isFinite(g.home.score) && Number.isFinite(g.away.score));
  const fallback = S.games[week]?.length ? S.games[week] : usable ? saved : [];
  if (!force && usable && Date.now() - (cached.fetchedAt || 0) < SCORE_MAX_AGE) {
    scoreFetchedAt[week] = cached.fetchedAt;
    return (S.games[week] = saved);
  }
  const mk = `w${week}`, hit = memCache[mk];
  if (!force && hit && Date.now() - hit.at < 45000) return (S.games[week] = hit.games);
  const ctl = new AbortController();
  const timeout = setTimeout(() => ctl.abort(), 9000);
  try {
    const response = await fetch(`${ESPN_SB}?dates=${SEASON}&seasontype=2&week=${week}`, { signal: ctl.signal });
    if (!response.ok) throw new Error('Scores unavailable');
    const payload = await response.json();
    const games = (payload.events || []).map((ev) => normGame(ev, week)).filter((g) => g.home.abbr && g.away.abbr);
    const ids = new Set(games.map((g) => g.id));
    if (!games.length || ids.size !== games.length || (fallback.length && fallback.some((g) => !ids.has(g.id)))) {
      throw new Error('Incomplete scoreboard');
    }
    const at = Date.now();
    for (const g of games) savePrice(g, g.odds, 'pregame');
    memCache[mk] = { at, games }; scoreFetchedAt[week] = at; scoreStale[week] = false;
    if (games.every((g) => g.state === 'post' && Number.isFinite(g.home.score) && Number.isFinite(g.away.score))) {
      jSet(ck, { fetchedAt: at, games });
    }
    return (S.games[week] = games);
  } catch (e) {
    scoreStale[week] = true;
    console.warn('[survivor] retaining last scores for week', week);
    return (S.games[week] = fallback);
  } finally { clearTimeout(timeout); }
}

/* Which week are we in? ESPN's dateless scoreboard tells us directly. */
/* ======================================================================
   WHEN THE LEAGUE MOVES ON
   The owner's rule: the app rolls to the following week on **TUESDAY at
   4 AM Eastern** — after Monday night is finished and everyone is asleep,
   and Eastern because everybody in this league is.
   ⚠️ This is the league's OWN clock, not ESPN's. ESPN flips its `week.number`
   on its own schedule (often Tuesday afternoon, sometimes Wednesday), so the
   app could sit on a finished week for a day and a half, still offering picks
   for games that had already been played. The clock decides now; ESPN is only
   asked for scores.
   ⚠️ 4 AM, not midnight, for the same reason Sports-Hub's `sportsDate()` uses
   it: a west-coast Monday-night game can run past midnight Eastern, and
   somebody looking at the app right after it should still see that week.
   ====================================================================== */
const ROLLOVER_HOUR = 4;                       // 4 AM, Eastern
const ROLLOVER_TZ = 'America/New_York';
/* The first rollover of the season: the Tuesday after week 1's Monday night
   game. Week 1 opens Thu 10 Sep 2026, so week 2 begins Tue 15 Sep at 4 AM.
   ⚠️ ONE DATE TO CHANGE EACH SEASON, and it must be a TUESDAY. */
const WEEK2_TUESDAY = Date.UTC(2026, 8, 15);   // 15 Sep 2026

/* Eastern wall-clock parts of an instant. Uses Intl rather than a fixed UTC
   offset so the November switch out of daylight saving is handled for us —
   4 AM Eastern is 08:00 UTC in September and 09:00 UTC in December, and
   hardcoding either one would slip the rollover by an hour for half the
   season. */
function etParts(d) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: ROLLOVER_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', hour12: false,
  });
  const p = {};
  for (const part of f.formatToParts(d)) if (part.type !== 'literal') p[part.type] = part.value;
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24 };
}

/* The date the league considers "today": Eastern, with anything before 4 AM
   still belonging to the day before. */
function leagueDay(now) {
  const t = etParts(now);
  const ms = Date.UTC(t.y, t.m - 1, t.d);
  return t.h < ROLLOVER_HOUR ? ms - 86400000 : ms;
}

/* Which week the league is on, from the clock alone. */
function weekFromClock(now) {
  const day = leagueDay(now || new Date());
  if (day < WEEK2_TUESDAY) return 1;
  return Math.min(LAST_WEEK, 2 + Math.floor((day - WEEK2_TUESDAY) / (7 * 86400000)));
}

async function currentWeek() {
  if (S.demo) return DEMO_WEEK;
  return weekFromClock();
}

/* ======================================================================
   SCORING
   ====================================================================== */

/* Teams with NO game in a given week. Derived from the schedule rather than
   stored, like everything else here — if ESPN lists 13 games, the other 6
   teams are on bye by definition. */
function byeTeams(week) {
  const games = S.games[week];
  if (!games || !games.length) return null;          // week not loaded: unknown, not "none"
  const playing = new Set();
  for (const g of games) { playing.add(g.home.abbr); playing.add(g.away.abbr); }
  return ABBRS.filter((a) => !playing.has(a));
}
/* The game a team plays in a week, or null if they are on bye. */
function gameFor(week, team) {
  return ((S.games[week] || []).find((g) => g.home.abbr === team || g.away.abbr === team)) || null;
}

function gameForTeam(games, team) {
  return games.find((g) => g.home.abbr === team || g.away.abbr === team) || null;
}

/* One pick -> { status, margin, game, opp }.
   status: 'win' | 'loss' | 'tie' | 'pending' | 'nogame' */
function gradePick(team, games) {
  const g = gameForTeam(games, team);
  if (!g) return { status: 'nogame', margin: 0, game: null };   // bye week or feed gap
  const mine = g.home.abbr === team ? g.home : g.away;
  const opp  = g.home.abbr === team ? g.away : g.home;
  if (g.state !== 'post' || mine.score == null || opp.score == null) {
    return { status: 'pending', margin: 0, game: g, opp: opp.abbr };
  }
  const margin = mine.score - opp.score;
  return {
    status: margin > 0 ? 'win' : margin < 0 ? 'loss' : 'tie',
    margin, game: g, opp: opp.abbr, mine: mine.score, them: opp.score,
  };
}

/* House rule 3: a pick is secret until its own game starts. */
function pickVisible(team, games) {
  if (!team) return false; // server redacts other members' unrevealed teams
  const g = gameForTeam(games || [], team);
  // An unavailable or unrecognised game status is not evidence of kickoff.
  return !!g && (g.state === 'in' || g.state === 'post');
}

function picksOf(playerId) {
  return S.picks.filter((p) => p.player_id === playerId);
}
function pickIn(playerId, week) {
  return S.picks.find((p) => p.player_id === playerId && p.week === week) || null;
}
function usedTeams(playerId, exceptWeek) {
  const m = {};
  for (const p of picksOf(playerId)) if (p.week !== exceptWeek) m[p.team] = p.week;
  return m;
}

/* 🚨 The same thing, but safe to show ABOUT SOMEBODY ELSE.
   House rule 3 hides a pick until its own game starts — and a count can give
   it away as surely as a name can. "Teams left" and "best left" are computed
   from what a player has spent, so folding in this week's secret pick drops
   their count by one and removes that team from their best-left list. Since
   the sensible play is usually your best remaining team, the name that
   disappeared very often IS the hidden pick.
   Your own hidden pick is still yours to see; everyone else's is withheld
   until kickoff, exactly as the season grid already does. */
function usedTeamsVisible(playerId, exceptWeek) {
  const mine = S.me && S.me.id === playerId;
  const m = {};
  for (const p of picksOf(playerId)) {
    if (p.week === exceptWeek) continue;
    if (!mine && !pickVisible(p.team, S.games[p.week] || [])) continue;
    m[p.team] = p.week;
  }
  return m;
}

/* Full-season tally for one player. Missed weeks contribute nothing at all
   (house rule 1): not a loss, no points, no team burned. */
function tallyFor(playerId, allGames, uptoWeek) {
  let w = 0, l = 0, t = 0, pts = 0;
  const rows = [];
  // `uptoWeek` exists ONLY so the standings can rank the league as it stood a
  // week ago and show which way each person is moving. Every other caller
  // omits it and gets the full season, unchanged.
  const last = uptoWeek == null ? LAST_WEEK : uptoWeek;
  for (let wk = 1; wk <= last; wk++) {
    const p = pickIn(playerId, wk);
    if (!p) { rows.push({ week: wk, pick: null }); continue; }
    const g = gradePick(p.team, allGames[wk] || []);
    if (g.status === 'win') { w++; pts += g.margin; }
    else if (g.status === 'loss') { l++; pts += g.margin; }
    else if (g.status === 'tie') { t++; }
    rows.push({ week: wk, pick: p, ...g, running: pts });
  }
  return { w, l, t, pts, rows, used: picksOf(playerId).length };
}

/* The last week that is FINISHED — every game in it final.
   ⚠️ This used to be the last week with any GRADED pick, which mid-week is the
   week in progress: the arrows then measured a half-played week, so they sat
   empty all Sunday morning and appeared one at a time as games ended. The
   owner: "The trend should still be live from the week before... just make it
   show the trend that we have and then when final game in finished we update
   standings for the new." So the arrows hold the completed week's shake-up and
   only move on once the next week is genuinely done. */
function weekIsComplete(week, allGames) {
  const games = allGames[week] || [];
  const teams = games.flatMap((g) => [g.home?.abbr, g.away?.abbr]);
  return games.length > 0 && new Set(teams).size === teams.length
    && (week > 2 || ABBRS.every((team) => teams.includes(team)))
    && games.every((g) => g.state === 'post' && Number.isFinite(g.home?.score) && Number.isFinite(g.away?.score))
    && S.picks.every((p) => p.week !== week || !!gameForTeam(games, p.team));
}
function lastCompleteWeek(allGames) {
  for (let wk = LAST_WEEK; wk >= 1; wk--) {
    if (weekIsComplete(wk, allGames)) return wk;
  }
  return 0;
}

/* Where each player sat a week ago, so the table can show an arrow. Returns
   null when there is nothing to compare against (week 1, or a fresh league) —
   an arrow with no history behind it would be a lie. */
function trendMap(allGames) {
  const wk = lastCompleteWeek(allGames);
  if (wk < 2) return null;
  // Both sides are settled weeks, so the arrows are stable: they say what the
  // completed week did to the table and do not flicker while the next one is
  // being played. The note above the table names the week they belong to.
  const baseline = wk;                     // the week whose results these are
  const before = standings(allGames, wk - 1);
  const now = standings(allGames, wk);
  const was = new Map(before.map((r) => [r.p.id, r.rank]));
  const m = new Map();
  for (const r of now) {
    const w = was.get(r.p.id);
    if (w != null) m.set(r.p.id, w - r.rank);   // positive = climbed
  }
  m.baseline = baseline;
  return m;
}

/* House rule 5: wins first, cumulative margin as the tiebreak. */
/* v94: the standings streak — the SAME rule statsFor() uses for the Stats
   sheet's "Current run", so the two never disagree. A missed week neither extends nor breaks a run (house rule
   1); a pending pick is skipped too, so a run only moves on a FINAL result. */
function streakOf(rows) {
  let cur = 0, best = 0;
  for (const r of rows) {
    if (!r.pick) continue;
    if (r.status === 'win') { cur++; best = Math.max(best, cur); }
    else if (r.status === 'loss' || r.status === 'tie') cur = 0;
  }
  return { cur, best };
}
/* The standings show a run only from this length up. Jack, 30 Nov 2026: 2+.
   One win is not a streak, and a flame on most rows would mean nothing. */
const STREAK_MIN = 2;

function standings(allGames, uptoWeek) {
  return S.players
    .map((p) => ({ p, ...tallyFor(p.id, allGames, uptoWeek) }))
    .sort((a, b) => b.w - a.w || b.pts - a.pts || a.p.display_name.localeCompare(b.p.display_name))
    .map((r, i, arr) => {
      const prev = arr[i - 1];
      r.rank = prev && prev.w === r.w && prev.pts === r.pts ? prev.rank : i + 1;
      return r;
    });
}

/* Recaps begin AFTER Week 2, never Week 1. Use the same settled scores and
   ranking rules as the league. A missing feed is not a completed week. The
   opening two weeks have no byes: require all 32 teams, not a partial slate. */
function recapWeeks() {
  const weeks = [];
  for (let wk = 1; wk <= LAST_WEEK; wk++) {
    const games = S.games[wk] || [];
    const teams = games.flatMap((g) => [g.home?.abbr, g.away?.abbr]);
    if (!games.length || new Set(teams).size !== teams.length
      || (wk <= 2 && !ABBRS.every((a) => teams.includes(a)))
      || games.some((g) => g.state !== 'post' || !Number.isFinite(g.home?.score) || !Number.isFinite(g.away?.score))
      || S.picks.some((p) => p.week === wk && !gameForTeam(games, p.team))) break;
    if (wk >= 2) weeks.push(wk);
  }
  return weeks.reverse();
}
function recapSeenKey() {
  return `survivor:recap-seen:${S.demo ? 'demo' : 'league'}:${SEASON}:${S.me.id}`;
}
function recapEntryHTML(withNotice = false) {
  const wk = recapWeeks()[0];
  if (!wk) return '';
  const unseen = Number(lsGet(recapSeenKey(), '0')) < wk;
  return `${withNotice && unseen ? `<section class="recap-notice" aria-label="New weekly recap">
    <p class="recap-kicker">The family roundup</p><h2>Week ${wk} is in the books</h2>
    <p>Your result, the big moves, and this week's winners.</p>
    <div class="recap-actions"><button class="btn pri" data-recap="${wk}">Read my recap</button>
    <button class="btn" data-recap-dismiss="${wk}">Maybe later</button></div></section>` : ''}
    <button class="btn wide recap-entry" data-recap="${wk}"><span>Weekly recaps</span><span class="recap-entry-week">Week ${wk} <span aria-hidden="true">→</span></span></button>`;
}
function recapData(wk) {
  if (!recapWeeks().includes(wk)) return null;
  const now = standings(S.games, wk), before = standings(S.games, wk - 1);
  const rows = now.map((r) => ({ ...r, result: r.rows[wk - 1],
    move: before.find((p) => p.p.id === r.p.id).rank - r.rank }));
  const counts = { win: 0, loss: 0, tie: 0, missed: 0 };
  const crowd = new Map();
  for (const r of rows) {
    counts[r.result.pick ? r.result.status : 'missed']++;
    if (r.result.pick) {
      const team = r.result.pick.team;
      crowd.set(team, (crowd.get(team) || 0) + 1);
    }
  }
  const most = Math.max(0, ...crowd.values());
  const climb = Math.max(0, ...rows.map((r) => r.move));
  return { rows, counts, mine: rows.find((r) => r.p.id === S.me.id),
    leaders: rows.filter((r) => r.rank === 1),
    climbers: climb ? rows.filter((r) => r.move === climb) : [],
    popular: [...crowd].filter(([, n]) => n === most),
    winner: weeklyWinners().find((w) => w.week === wk) };
}
function recapHTML(wk) {
  const d = recapData(wk);
  if (!d) return '<p>The recap will be ready when all results are final.</p>';
  const names = (rows) => rows.map((r) => esc(r.p.display_name)).join(', ');
  const mine = d.mine, r = mine?.result;
  const outcome = { win: 'A win for you', loss: 'A tough week', tie: 'A tie this week' };
  const movement = mine ? mine.move > 0 ? `↑ ${mine.move} ${mine.move === 1 ? 'place' : 'places'}`
    : mine.move < 0 ? `↓ ${-mine.move} ${mine.move === -1 ? 'place' : 'places'}` : 'No change' : '';
  const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
  const c = d.counts;
  const winners = d.winner?.winners || [];
  const sameSpotlight = winners.length > 0 && winners.length === d.climbers.length
    && winners.every((winner) => d.climbers.some((climber) => climber.p.id === winner.p.id));
  const climbDetail = d.climbers.length
    ? `↑ ${d.climbers[0].move} ${d.climbers[0].move === 1 ? 'place' : 'places'}`
    : 'Everyone held their place this week.';
  return `<article class="weekly-recap">
    <header class="recap-heading"><p class="recap-kicker">The family roundup · ${SEASON}</p>
      <h2>Week ${wk} recap</h2><p>All games final · Everyone plays next week</p></header>
    ${mine ? `<section class="recap-personal"><p class="recap-kicker">Your week · ${esc(mine.p.display_name)}</p>
      <h3>${r.pick ? outcome[r.status] : 'No pick this week'}</h3>
      <p class="recap-score">${r.pick ? `${esc(teamShort(r.pick.team))} ${r.mine} — ${esc(teamShort(r.opp))} ${r.them}` : 'No loss, no points deducted, no team used.'}</p>
      <div class="recap-position"><strong>${ordinal(mine.rank)} place</strong><span class="recap-movement ${mine.move > 0 ? 'up' : mine.move < 0 ? 'down' : ''}">${movement}</span></div>
      <p class="recap-season">${mine.w} season ${mine.w === 1 ? 'win' : 'wins'} · ${mine.pts > 0 ? '+' : ''}${mine.pts} points</p></section>` : ''}
    <section class="recap-family"><h3>The family this week</h3>
      <div class="recap-family-box"><div class="recap-family-totals"><strong>${c.win} won</strong><strong>${c.loss} lost</strong></div>
        <div class="recap-bar" role="img" aria-label="${c.win} won, ${c.loss} lost, ${c.tie} tied, ${c.missed} missed out of ${d.rows.length} members"><span class="recap-bar-win" style="width:${d.rows.length ? c.win / d.rows.length * 100 : 0}%"></span><span class="recap-bar-loss" style="width:${d.rows.length ? c.loss / d.rows.length * 100 : 0}%"></span><span class="recap-bar-tie" style="width:${d.rows.length ? c.tie / d.rows.length * 100 : 0}%"></span><span class="recap-bar-missed" style="width:${d.rows.length ? c.missed / d.rows.length * 100 : 0}%"></span></div>
        <p>${d.rows.length} ${d.rows.length === 1 ? 'member' : 'members'} · ${c.tie} ${c.tie === 1 ? 'tie' : 'ties'} · ${c.missed} ${c.missed === 1 ? 'missed pick' : 'missed picks'}</p></div></section>
    <section class="recap-spotlight"><p class="recap-kicker">★ &nbsp;${winners.length > 1 ? 'Weekly co-winners' : 'Weekly winner'}</p>
      <p class="recap-names">${winners.length ? names(winners) : 'No winning picks this week'}</p>
      ${winners.length ? `<p>+${d.winner.margin} winning margin</p>` : '<p>A fresh chance next week.</p>'}
      ${sameSpotlight ? `<div class="recap-spotlight-climb"><span>Biggest climb</span><strong>${climbDetail}</strong></div>` : ''}</section>
    ${sameSpotlight ? '' : `<section class="recap-row recap-climbers"><h3>Biggest climb</h3><p class="recap-names">${d.climbers.length ? names(d.climbers) : climbDetail}</p>
      ${d.climbers.length ? `<p class="recap-climb-detail">${climbDetail}</p>` : ''}</section>`}
    <section class="recap-row recap-popular"><h3>${d.popular.length > 1 ? 'Most popular picks' : 'Most popular pick'}</h3>
      ${d.popular.length ? d.popular.map(([team, n]) => `<div class="recap-pick"><strong>${esc(teamShort(team))}</strong><span>${n} ${n === 1 ? 'member' : 'members'}</span><span class="recap-pick-result">${{ win: 'Won', loss: 'Lost', tie: 'Tied' }[gradePick(team, S.games[wk]).status]}</span></div>`).join('') : '<p>No picks were submitted.</p>'}</section>
    <section class="recap-row recap-leaders"><h3>${d.leaders.length > 1 ? 'Sharing the lead' : 'Leading the family'}</h3><p class="recap-names">${names(d.leaders)}</p></section>
    <p class="recap-footnote">Through Week ${wk} · Wins first; points break ties.</p>
    <nav class="recap-week-nav" aria-label="Choose recap week"><span>Recap week</span><div>${recapWeeks().map((w) => `<button class="btn" data-recap="${w}" ${w === wk ? 'aria-current="true"' : ''}>Week ${w}</button>`).join('')}</div></nav></article>`;
}
function openRecap(wk) {
  if (!recapWeeks().includes(wk)) return;
  const alreadyOpen = !!S.sheet;
  lsSet(recapSeenKey(), String(Math.max(wk, Number(lsGet(recapSeenKey(), '0')))));
  render();
  S.sheet = `recap:${wk}`;
  $('#sheet-body').innerHTML = recapHTML(wk);
  setSheetLabel(`Week ${wk} family recap`);
  $('#sheet').hidden = false;
  if (!alreadyOpen) pinBody();
  $('#sheet-close').focus({ preventScroll: true });
}

/* ======================================================================
   MATCHUP READ
   The "projected winner" here is THE BETTING MARKET'S view, not a model of
   our own. That is deliberate: porting Sports-Hub's model would drag half of
   app.js into a page twenty relatives can open, and the market is both a
   better forecaster and far easier to state honestly. When no line is posted
   we fall back to records and say so.
   ====================================================================== */

/* Standard normal CDF (Abramowitz & Stegun 26.2.17). */
function ncdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-z * z / 2);
  const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}
/* An American moneyline as an implied probability (still carrying the vig). */
function mlProb(ml) {
  if (ml == null || isNaN(ml)) return null;
  return ml < 0 ? (-ml) / (-ml + 100) : 100 / (ml + 100);
}
const fmtML = (v) => (v == null ? '' : v > 0 ? `+${v}` : String(v));
/* ⚠️ Deliberately UNUSED for win probability since v39 — the percentage comes
   from the moneyline only. Kept as the demo's own spread-to-price conversion
   (`demoGames` prices its fixtures with it) and as a note that the conversion
   exists and was rejected for the real read. */
const NFL_SD = 13.5;   // points; the textbook spread-to-win-probability scale

function recTotals(str) {
  const m = String(str || '').match(/^(\d+)-(\d+)(?:-(\d+))?$/);
  if (!m) return null;
  return { w: +m[1], l: +m[2], t: +(m[3] || 0) };
}

/* Everything the matchup card needs, derived from one game object. */
function matchupRead(g) {
  const o = g.odds || {};
  let homeSpread = null;                 // negative = the home side is laying points
  if (o.favBy != null) {
    if (o.favAbbr) homeSpread = o.favAbbr === g.home.abbr ? -o.favBy : o.favBy;
    else if (o.homeFav) homeSpread = -o.favBy;
    else if (o.awayFav) homeSpread = o.favBy;
  }

  /* Win probability comes from the DE-VIGGED MONEYLINE and nothing else.
     ⚠️ It used to fall back to converting the spread through a normal curve
     (`ncdf(-spread / 13.5)`), which is a rule of thumb, not a market price:
     it assumes every game has the same scoring variance and it invents a
     precision the book never quoted. The owner's call — "the win percentage
     should be based on money line not the spread as well" — and he is right,
     because the two look identical on screen while only one of them is
     actually somebody's money.
     The SPREAD is still read, still shown on the card and still names the
     favourite when no moneyline is posted; it just no longer becomes a
     percentage. When there is no moneyline the card shows the projected
     winner with no number, which is the honest amount to say. */
  /* 🥇 THE MONEYLINE FIRST, THE SPREAD AS A BACKUP (v58). The owner:
     "use the spread as percentage as a backup if or when the ML is not
     available." v39 had removed the spread conversion entirely, and the
     reason was sound — it is a rule of thumb, not a market price: it assumes
     every game carries the same scoring variance and invents a precision the
     book never quoted. But a WEEK OUT the books post spreads long before
     moneylines, so "moneyline only" meant no percentages at all on exactly
     the screen where somebody is choosing.
     ⚠️ The v39 concern was never the number, it was that the two were
     INDISTINGUISHABLE on screen while only one of them was somebody's money.
     So the fallback is allowed and always LABELLED: `basis` says which, the
     ⓘ card names it in words, and a spread-derived percentage is prefixed
     with ~ on the team button. Never show one of these as if it were the
     other. */
  let pHome = null, basis = null;
  const ph = mlProb(o.hML), pa = mlProb(o.aML);
  if (ph != null && pa != null && ph + pa > 0) { pHome = ph / (ph + pa); basis = 'moneyline'; }
  else if (homeSpread != null) { pHome = ncdf(-homeSpread / NFL_SD); basis = 'spread'; }

  let favSide = null;
  if (pHome != null) favSide = pHome >= 0.5 ? 'home' : 'away';
  else if (homeSpread != null) favSide = homeSpread < 0 ? 'home' : 'away';

  // No market at all — fall back to records, and label it as the weaker read.
  let fromRecords = false;
  if (!favSide) {
    const rh = recTotals(g.home.rec), ra = recTotals(g.away.rec);
    const pct = (r) => (r && r.w + r.l + r.t ? (r.w + r.t / 2) / (r.w + r.l + r.t) : null);
    const a = pct(rh), b = pct(ra);
    if (a != null && b != null && a !== b) { favSide = a > b ? 'home' : 'away'; fromRecords = true; }
    else if (a != null && b != null) { favSide = 'home'; fromRecords = true; }   // home field breaks a tie
  }

  const fav = favSide ? g[favSide] : null;
  const dog = favSide ? g[favSide === 'home' ? 'away' : 'home'] : null;
  const pFav = pHome == null ? null : (favSide === 'home' ? pHome : 1 - pHome);
  return {
    homeSpread, pHome, pFav, basis, favSide, fav, dog, fromRecords,
    ou: o.ou == null ? null : o.ou,
    favBy: homeSpread == null ? null : Math.abs(homeSpread),
    hML: o.hML, aML: o.aML, provider: o.provider || '',
    hasLine: homeSpread != null || (o.hML != null && o.aML != null),
  };
}

function confidenceWord(p) {
  if (p == null) return null;
  if (p >= 0.78) return 'one of the safer picks on the board';
  if (p >= 0.66) return 'a solid favourite';
  if (p >= 0.57) return 'a modest favourite';
  return 'close to a coin flip';
}

/* A short written read. Every sentence is built from a real number — nothing
   here is invented, and when a number is missing the sentence is dropped. */
function matchupBlurb(g, r) {
  const out = [];
  const homeName = teamShort(g.home.abbr), awayName = teamShort(g.away.abbr);

  if (g.state === 'post') {
    const d = g.home.score - g.away.score;
    out.push(d === 0
      ? `Final: ${awayName} ${g.away.score}, ${homeName} ${g.home.score} — a tie, so it is worth 0 points either way.`
      : `Final: ${d > 0 ? homeName : awayName} won by ${Math.abs(d)}, ${g.away.score}-${g.home.score}.`);
    return out;
  }

  if (r.fav && r.hasLine) {
    const where = r.favSide === 'home' ? 'at home' : 'on the road';
    const pct = r.pFav == null ? null : Math.round(r.pFav * 100);
    /* ⚠️ Name the SOURCE in words, every time. A spread-derived percentage is
       a conversion, not a price somebody is taking bets at, and the reader is
       entitled to know which one they are looking at. */
    out.push(`${teamShort(r.fav.abbr)} are favoured by ${r.favBy} ${where}`
      + (pct == null ? '.'
         : r.basis === 'moneyline'
           ? `, and the moneyline puts them at about a ${pct}% chance of winning.`
           : `. No moneyline is posted yet, so that spread works out at roughly a ${pct}% chance — a rule of thumb, not a price anybody is quoting.`));
  } else if (r.fav && r.fromRecords) {
    out.push(`No line is posted yet. On records alone ${teamShort(r.fav.abbr)} (${r.fav.rec}) look the stronger side — a much rougher guide than a real line.`);
  } else {
    out.push('No line is posted for this game yet, and neither side has a record to separate them.');
  }

  const rh = recTotals(g.home.rec), ra = recTotals(g.away.rec);
  if (rh && ra && (rh.w + rh.l + rh.t > 0 || ra.w + ra.l + ra.t > 0)) {
    out.push(`${homeName} come in ${g.home.rec}${g.home.recHome ? ` (${g.home.recHome} at home)` : ''}. `
      + `${awayName} are ${g.away.rec}${g.away.recRoad ? ` (${g.away.recRoad} on the road)` : ''}.`);
  }

  if (r.ou != null) {
    out.push(r.ou >= 48 ? `The total is set at ${r.ou}, so a high-scoring game is expected.`
      : r.ou <= 41 ? `The total is set at ${r.ou} — the books expect a low-scoring game.`
      : `The total is set at ${r.ou}, about an average night for points.`);
  }

  const word = confidenceWord(r.pFav);
  if (word && r.fav) out.push(`For survivor purposes that makes ${teamShort(r.fav.abbr)} ${word}.`);
  return out;
}

function matchupHTML(g) {
  const r = matchupRead(g);
  const used = usedTeams(S.me.id, S.week);
  const mine = pickIn(S.me.id, S.week);
  const nm = (side) => teamName(g[side].abbr);

  let h = `<div class="sh-head">
      <div class="sh-title">${esc(nm('away'))} <span class="sh-at">at</span> ${esc(nm('home'))}</div>
      <div class="sh-when">${esc(g.state === 'post' ? (g.statusText || 'Final') : kickWhen(g))}${g.tv ? ` · ${esc(g.tv)}` : ''}</div>
    </div>`;

  if (r.fav) {
    const pct = r.pFav == null ? null : Math.round(r.pFav * 100);
    h += `<div class="sh-proj">
      <div class="sh-k">${g.state === 'post' ? 'Was projected to win' : 'Projected winner'}</div>
      <div class="sh-team">${esc(teamName(r.fav.abbr))}</div>
      <div class="sh-sub">${r.fromRecords ? 'on records only — no line posted'
        : `${esc(teamShort(r.fav.abbr))} by ${r.favBy}${pct ? ` · about ${pct}%${r.basis === 'moneyline' ? ' on the moneyline' : ' from the spread'}` : ''}`}</div>
      ${pct ? `<div class="sh-bar"><i style="width:${Math.max(2, Math.min(98, pct))}%"></i></div>
        <div class="sh-split"><span>${esc(teamShort(r.fav.abbr))} ${pct}%</span><span>${esc(teamShort(r.dog.abbr))} ${100 - pct}%</span></div>` : ''}
    </div>`;
  }

  h += `<h3 class="sh-h">The read</h3><div class="sh-blurb">${
    matchupBlurb(g, r).map((p) => `<p>${esc(p)}</p>`).join('')}</div>`;

  h += `<h3 class="sh-h">Vegas line</h3>`;
  if (r.hasLine) {
    h += `<table class="sh-t"><tbody>
      <tr><td>Spread</td><td>${esc(r.fav ? `${teamShort(r.fav.abbr)} -${r.favBy}` : '—')}</td></tr>
      <tr><td>Total</td><td>${r.ou == null ? '—' : `O/U ${r.ou}`}</td></tr>
      <tr><td>Moneyline <span class="sh-gloss">(straight-up odds)</span></td><td>${r.hML != null && r.aML != null
        ? `${esc(g.away.abbr)} ${fmtML(r.aML)} · ${esc(g.home.abbr)} ${fmtML(r.hML)}`
        : '—'}</td></tr>
    </tbody></table>
    <p class="note sh-note">${r.provider ? `Line from ${esc(r.provider)}. ` : ''}For reference only — it is what the book is offering, not a guarantee.</p>`;
  } else {
    h += `<p class="note">No line posted for this game yet. Books usually put NFL numbers up early in the week.</p>`;
  }

  h += `<h3 class="sh-h">Records</h3>
    <table class="sh-t"><thead><tr><th></th><th>Overall</th><th>Home</th><th>Away</th></tr></thead><tbody>
      <tr><td class="sh-tm">${esc(teamShort(g.away.abbr))}</td><td>${esc(g.away.rec || '—')}</td><td>${esc(g.away.recHome || '—')}</td><td>${esc(g.away.recRoad || '—')}</td></tr>
      <tr><td class="sh-tm">${esc(teamShort(g.home.abbr))}</td><td>${esc(g.home.rec || '—')}</td><td>${esc(g.home.recHome || '—')}</td><td>${esc(g.home.recRoad || '—')}</td></tr>
    </tbody></table>`;

  // The single most useful line in a survivor pool: can you even take them?
  const notes = [];
  for (const side of ['away', 'home']) {
    const ab = g[side].abbr;
    if (used[ab]) notes.push(`You already used the ${teamShort(ab)} in week ${used[ab]}, so they are not available.`);
    else if (mine && mine.team === ab) notes.push(`The ${teamShort(ab)} are your current week ${S.week} pick.`);
  }
  if (notes.length) h += `<div class="sh-you">${notes.map((n) => `<p>${esc(n)}</p>`).join('')}</div>`;

  // Pick straight from the card, when it is still legal to.
  if (g.state === 'pre') {
    const opts = ['away', 'home'].filter((sd) => !used[g[sd].abbr]);
    if (opts.length) {
      h += `<div class="sh-act">${opts.map((sd) =>
        `<button class="btn ${mine && mine.team === g[sd].abbr ? '' : 'pri'}" data-team="${g[sd].abbr}" data-sheetpick="1">${
          mine && mine.team === g[sd].abbr ? `✓ ${esc(teamShort(g[sd].abbr))}` : `Pick ${esc(teamShort(g[sd].abbr))}`}</button>`).join('')}</div>`;
    }
  }
  return h;
}

let _scrollY = 0;
let _pinned = 0;
/* 🚨 The backdrop hides the app VISUALLY; it does not hide it from VoiceOver
   or from Tab. From the confirm dialog's own focus, ONE Tab press left the
   dialog and walked the header, the tab bar and the week nav — all still
   focusable and clickable behind a full-screen overlay — and activating the
   Standings tab there genuinely switched the screen underneath an unanswered
   "Is this right?". Swipe-navigation follows the DOM, not the z-index, so
   this is the likeliest accessibility path for this audience, not a
   keyboard-only edge case. `inert` takes the whole background out of the
   accessibility tree and out of the tab order at once. */
const INERT_WHILE_OPEN = ['.hd', '#tabs', '#viewas', '#main', '.ft'];
function setBackgroundInert(on, keep) {
  for (const sel of INERT_WHILE_OPEN) {
    const n = document.querySelector(sel);
    if (!n || (keep && n.contains(keep))) continue;
    if (on) n.setAttribute('inert', ''); else n.removeAttribute('inert');
  }
}
function pinBody() {
  if (_pinned++) return;
  _scrollY = window.scrollY;
  // ⚠️ #main holds the open sheet's own content in the sheet case, so never
  // inert the subtree that contains the dialog itself.
  setBackgroundInert(true, document.querySelector('#sheet:not([hidden]), #confirm:not([hidden])'));
  document.body.style.position = 'fixed';
  document.body.style.top = `-${_scrollY}px`;
  document.body.style.width = '100%';
}
function unpinBody(force) {
  if (force) _pinned = 0; else if (--_pinned > 0) return;
  _pinned = 0;
  setBackgroundInert(false);
  document.body.style.position = '';
  document.body.style.top = '';
  document.body.style.width = '';
  window.scrollTo(0, _scrollY);
}

/* ---- confirm a pick ---------------------------------------------------
   A tap on a team never saves straight away. Shaky hands, pockets and
   scrolling all produce accidental taps, and a pick spends a team for the
   whole season — so it always goes through this. */
/* "away at the Lions · Thu, 11/19, 8:15 PM" — the one description of a game,
   used by the pick card and the confirmation alike so they can never word the
   same fixture differently.
   ⚠️ "at home VS", not "at home TO" (v68). The owner: *"this should say at
   home vs the saints. Seems wrong for any team I pick."* He is right and it
   was wrong on every home game all season: "at home to the Saints" is how
   British football writes a fixture, and it reads to an American eye as an
   unfinished sentence. The away side stays "away at the Lions", which is
   ordinary American usage. */
function matchupLine(g, team) {
  if (!g) return '';
  const opp = g.home.abbr === team ? g.away.abbr : g.home.abbr;
  const where = g.home.abbr === team ? 'at home vs' : 'away at';
  return `${where} the ${teamShort(opp)} · ${kickWhen(g)}`;
}

function askConfirm(team) {
  if (S.saving) return;
  const games = S.games[S.week] || [];
  const g = gameForTeam(games, team);
  if (!g) { say('bad', `The ${teamShort(team)} are not playing in week ${S.week}.`); render(); return; }
  closeSheet();                                  // never stack two overlays
  S.confirming = { team, gameId: g.id };
  /* ⚠️ There were `opp` and `where` here, computing the fixture wording a
     SECOND time — dead since matchupLine() took the job, and the reason the
     "at home to" fix looked like it needed making in two places. A duplicate
     that nothing reads is worse than one that does: it drifts silently and
     the next person changes the wrong copy. */
  const current = pickIn(S.me.id, S.week);
  const replacing = current && current.team !== team ? current.team : null;

  $('#confirm-body').innerHTML = `
    <div class="cf-k" id="cf-title">Week ${S.week} — is this right?</div>
    <div class="cf-team">
      ${logoHTML(team, false)}
      <span>${esc(teamName(team))}</span>
    </div>
    <p class="cf-game">${esc(matchupLine(g, team))}</p>
    ${g.tv ? `<p class="cf-tv">📺 ${esc(g.tv)}</p>` : ''}
    ${replacing ? `<p class="cf-replace">This replaces your pick of the ${esc(teamShort(replacing))}.</p>` : ''}
    <span class="cf-arm">
      <button class="btn pri wide cf-yes" id="cf-yes" disabled>Yes — that's my pick</button>
      <i aria-hidden="true"></i>
    </span>
    <button class="btn wide cf-no" id="cf-no">No, go back</button>
    <p class="cf-note">You can still change it any time before this game starts.</p>`;
  $('#confirm').hidden = false;
  pinBody();
  $('#cf-no').focus({ preventScroll: true });    // the SAFE option takes focus
  armYes('#cf-yes');
}

/* Taking the week back off the board (v65).
   ⚠️ It goes through the SAME confirmation as making a pick, and for the same
   reason: this is one tap that undoes a decision, and the tremor work in v49
   is about exactly that. It also names what happens next in the terms house
   rule 1 uses — no loss, no points, the team comes back — because "clear" on
   its own does not say whether it costs anything. */
function askClear() {
  if (S.saving) return;
  const mine = pickIn(S.me.id, S.week);
  if (!mine) return;
  closeSheet();
  S.confirming = { clear: true, team: mine.team };
  $('#confirm-body').innerHTML = `
    <div class="cf-k" id="cf-title">Week ${S.week} — clear this pick?</div>
    <div class="cf-team cf-ask"><span>Take the ${esc(teamShort(mine.team))} back?</span></div>
    <p class="cf-game">You would have no pick for week ${S.week}. That costs nothing —
      no loss and no points — and the ${esc(teamShort(mine.team))} go back on your list to use another week.</p>
    <span class="cf-arm">
      <button class="btn pri wide cf-yes" id="cl-yes" disabled>Yes — clear it</button>
      <i aria-hidden="true"></i>
    </span>
    <button class="btn wide cf-no" id="cf-no">No, keep my pick</button>
    <p class="cf-note">You can pick again any time before that game starts.</p>`;
  $('#confirm').hidden = false;
  pinBody();
  $('#cf-no').focus({ preventScroll: true });   // the SAFE option takes focus
  armYes('#cl-yes');
}

/* 🚨 THE TREMOR GUARD. The confirmation exists so a shaky hand cannot save a
   pick by accident — and for a fifth of the slate it was doing the opposite.
   Two taps ~90ms apart at the SAME POINT (a normal finger-tremor double
   contact) had the first open this panel and the second land on "Yes", because
   that is exactly where Yes renders over a card scrolled to the middle of the
   screen. Measured: 2 of 10 pickable buttons, deciding by scroll position
   alone. `touch-action: manipulation` means iOS does not swallow the second
   tap as a zoom either, so on a real phone it fires.
   ⚠️ A time gate ALONE would be worse: a button that looks tappable and is
   not is exactly the confusion this app cannot afford. So it looks disabled
   for the same window — and CONFIRM_ARM_MS is well under the time it takes to
   read a team name, so somebody doing this deliberately never meets it. */
const CONFIRM_ARM_MS = 600;
function armYes(sel) {
  const b = $(sel);
  if (!b) return;
  if (S.confirming) S.confirming.armAt = Date.now() + CONFIRM_ARM_MS;
  setTimeout(() => {
    // The panel may already have been answered or dismissed.
    const still = $(sel);
    if (still && S.confirming) still.disabled = false;
  }, CONFIRM_ARM_MS);
}
/* Belt and braces: even if a synthetic or replayed event reaches the handler
   while the button is still arming, refuse it. */
const yesArmed = () => !S.confirming || !S.confirming.armAt || Date.now() >= S.confirming.armAt;
/* Choosing who you are is a bigger commitment than a pick — it takes a name
   off the list for everybody else — so it confirms too. */
const recoveryName = (name) => String(name || "").trim().replace(/\s+/g, " ").toLowerCase();
function askName(playerId, returning = false) {
  const p = S.players.find((x) => x.id === playerId);
  if (!p) return;
  S.naming = playerId;
  S.confirming = { name: p.display_name, returning };
  /* ⚠️ The extra `cf-ask` class below is load-bearing. This panel's .cf-team
     holds a QUESTION about a person, not a team name, and the v51 condensed
     treatment on .cf-team would otherwise set it as "ARE YOU GRANDPA JOE?" —
     which is not how you ask a 95-year-old who she is. */
  $('#confirm-body').innerHTML = `
    <div class="cf-k" id="cf-title">${returning ? "Welcome back!" : "Just to be sure"}</div>
    <div class="cf-team cf-ask"><span>Are you ${esc(p.display_name)}?</span></div>
    <p class="cf-game">${returning ? "Your picks and history are still here. This phone will remember you again." : "This phone will remember you, and this name comes off the list for everyone else."}</p>
    <span class="cf-arm">
      <button class="btn pri wide cf-yes" id="nm-yes" disabled>Yes — that's me</button>
      <i aria-hidden="true"></i>
    </span>
    <button class="btn wide cf-no" id="nm-no">No, go back</button>`;
  $('#confirm').hidden = false;
  pinBody();
  $('#nm-no').focus({ preventScroll: true });
  // Choosing who you are takes a name off the list for everybody else, so it
  // gets the same guard as a pick.
  armYes('#nm-yes');
}

function closeConfirm() {
  if (!S.confirming) return;
  S.confirming = null;
  $('#confirm').hidden = true;
  unpinBody();
}

function openSheet(gameId) {
  const g = (S.games[S.week] || []).find((x) => x.id === gameId);
  if (!g) return;
  S.sheet = gameId;
  $('#sheet-body').innerHTML = matchupHTML(g);
  setSheetLabel(`${teamShort(g.away.abbr)} at ${teamShort(g.home.abbr)}`);
  $('#sheet').hidden = false;
  // iOS Safari ignores `overflow:hidden` on <body>, so the page carries on
  // scrolling behind the sheet. Pinning it is the only lock that holds.
  pinBody();
  $('#sheet-close').focus({ preventScroll: true });
}
function closeSheet() {
  if (!S.sheet) return;
  const wasRecap = String(S.sheet).startsWith('recap:');
  S.sheet = null;
  $('#sheet').hidden = true;
  // Put the dialog's name back, or the NEXT thing to open #sheet inherits
  // whatever the last one called itself. See setSheetLabel.
  setSheetLabel(null);
  unpinBody();
  if (wasRecap) $(`#s-${S.screen} .recap-entry`)?.focus({ preventScroll: true });
}

/* ⚠️ #sheet is SHARED — matchups, the deep-stats card and now help all render
   into it — but its aria-label was hardcoded "Matchup details" in index.html.
   So the stats sheet has been announcing itself as a matchup to VoiceOver
   ever since it shipped, and help would have inherited the same lie. Same
   family as the v49 dangling `aria-labelledby`: the markup looks right, and
   the one user who depends on it is told something false. */
function setSheetLabel(label) {
  const n = $('#sheet');
  n.setAttribute('aria-label', label || n.dataset.baselabel || 'Details');
}

/* ---- the commissioner's share card ------------------------------------
   The owner: "a share button for me as the admin in the standings section
   that gives me a one page visual download with top 5 season standings and
   the week priors stand out performance."

   🚨 IT IS DRAWN ON A CANVAS, BY HAND, AND THAT IS NOT A STYLE CHOICE.
   The obvious way to turn a screen into an image is html2canvas — which is a
   ~200KB dependency, and this app has none and no build step. So the card is
   ~40 lines of 2D drawing instead. It costs nothing at rest and keeps
   survivor.css's promise that it imports nothing.

   🚨 NO HELMETS ON IT, EVER. They are fetched from a.espncdn.com, and drawing
   a cross-origin image onto a canvas TAINTS it — `toBlob` then throws a
   SecurityError and the download silently fails. Team abbreviations only,
   which is the same fallback logoHTML already uses when a logo will not load.

   🚨 IT CAN NEVER LEAK A HIDDEN PICK, BY CONSTRUCTION. Everything on it comes
   from `lastCompleteWeek()` — a week in which every game is final, so every
   pick in it is already public under house rule 3. That satisfies the
   `pickVisible()` rule structurally rather than by a check I could forget,
   which matters because this is the third feature to read more than one
   player's picks (see the Stats leak of v41). Before any week is complete
   there is no card, and the button says so rather than drawing an empty one. */
const CARD_W = 1080, CARD_H = 1350;

/* A five-stop plate, 135deg — the same construction as --grad and --grad-pos,
   transcribed because canvas cannot read a CSS gradient. ⚠️ If the gold ever
   moves in survivor.css it must move here too; tests/sharecard.js pins these
   against the live tokens so the two cannot drift apart. */
const CARD_GOLD = ['#f0dc9e', '#d7b34a', '#b8942f', '#e6d290', '#bf9c33'];
const CARD_GREEN = ['#1d7350', '#115a40', '#0b4632', '#1a6d4c', '#0f523a'];
const CARD_STOPS = [0, .26, .52, .74, 1];

/* What the card says. Split out from the drawing so a test can assert the
   CONTENT without rasterising anything, and so the button can ask "is there
   anything to share yet?" without building an image. */
function shareCardData() {
  const wk = lastCompleteWeek(S.games);
  if (!wk) return null;
  const rows = standings(S.games, wk);
  if (!rows.length) return null;
  const trend = trendMap(S.games);
  const win = weeklyWinners().find((w) => w.week === wk);
  const wteams = win ? winnerTeams(win) : [];
  /* ⚠️ The score line names ONE fixture, so it is only honest when the week
     was won on a single team. Two teams tied on margin have two scores, and
     printing either would be picking a favourite between them. */
  const g = wteams.length === 1 ? gradePick(wteams[0], S.games[wk] || []) : null;
  return {
    week: wk,
    sub: `Standings · after week ${wk}`,
    top: rows.slice(0, 5).map((r) => ({
      rank: r.rank,
      name: r.p.display_name,
      rec: `${r.w}-${r.l}${r.t ? `-${r.t}` : ''}`,
      pts: signed(r.pts),
      move: trend ? (trend.get(r.p.id) || 0) : 0,
    })),
    /* ⚠️ `weeklyWinners()` only ever returns a WIN, so a week everybody lost
       has no standout and the block is dropped rather than faked. */
    standout: win ? {
      /* Everybody who won the week, exactly as the Stats tab names them —
         the two read the same `weeklyWinners()`, so they cannot disagree. */
      names: win.winners.map((x) => x.p.display_name),
      line: `Took ${andList(wteams.map((t) => teamShort(t)), 'the ')}`,
      verdict: `Won by ${win.margin}`,
      score: g && g.opp && g.mine != null
        ? `${teamShort(wteams[0])} ${g.mine}, ${teamShort(g.opp)} ${g.them}` : '',
    } : null,
    foot: `Family Survivor League · week ${wk} of ${LAST_WEEK}`,
  };
}

/* v95: the standout names, wrapped. ⚠️ A week can be won by many people and
   canvas does not wrap, so the line is measured glyph by glyph (the card's
   text is tracked) and broken after a comma. The biggest size that fits in
   two lines wins; past that it drops to 46px and takes as many lines as it
   needs. Nobody is ever cut — v70 says the card names every winner. */
function wrapNames(x, names, maxW) {
  const up = names.map((n) => String(n).toUpperCase());
  const width = (str) => { let w = -1; for (const ch of str) w += x.measureText(ch).width + 1; return w; };
  const wrap = (px) => {
    x.font = `800 ${px}px "Barlow Condensed", Arial, sans-serif`;
    const lines = [];
    let cur = '';
    up.forEach((n, i) => {
      const piece = n + (i < up.length - 1 ? ',' : '');
      const tryStr = cur ? `${cur} ${piece}` : piece;
      if (!cur || width(tryStr) <= maxW) cur = tryStr;
      else { lines.push(cur); cur = piece; }
    });
    if (cur) lines.push(cur);
    return { lines, f: x.font, lh: Math.round(px * 1.1) };
  };
  for (const px of [62, 54]) {
    const r = wrap(px);
    if (r.lines.length <= 2) return r;
  }
  return wrap(46);
}

function drawShareCard(o) {
  const c = el('canvas');
  c.width = CARD_W; c.height = CARD_H;
  let x = c.getContext('2d');
  /* v95: every standout winner is named — never "+N more" (Jack's call). Names
     wrap onto as many lines as they need, and the green card and the image
     grow taller to hold them. Laid out BEFORE anything is drawn, because
     resizing a canvas wipes it. */
  const NAME_W = CARD_W - 64 * 2 - 80;
  const nm = o.standout ? wrapNames(x, o.standout.names, NAME_W) : null;
  const extra = nm ? (nm.lines.length - 1) * nm.lh : 0;
  if (extra) { c.height = CARD_H + extra; x = c.getContext('2d'); }
  const W = CARD_W, H = CARD_H + extra, M = 64;
  const BAND = '#16301f', CREAM = '#f3f1ec', SF = '#ffffff';
  const INK = '#17150f', GY = '#5f584a', AC = '#b8942f', ONAC = '#1a1509';
  const ONBAND = '#f4f1e6', GL = 'rgba(184,148,47,.42)';
  const COND = '"Barlow Condensed", Arial, sans-serif';
  const SANS = '-apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

  const plate = (gx, gy, gw, gh, cols) => {
    const g = x.createLinearGradient(gx, gy, gx + gw, gy + gh);
    CARD_STOPS.forEach((p, i) => g.addColorStop(p, cols[i]));
    return g;
  };
  const rr = (px, py, pw, ph, r) => {
    x.beginPath();
    x.moveTo(px + r, py);
    x.arcTo(px + pw, py, px + pw, py + ph, r);
    x.arcTo(px + pw, py + ph, px, py + ph, r);
    x.arcTo(px, py + ph, px, py, r);
    x.arcTo(px, py, px + pw, py, r);
    x.closePath();
  };
  /* ⚠️ Canvas has no letter-spacing in Safari, so tracked text is drawn glyph
     by glyph. Everything condensed on this card is tracked, which is why. */
  const txt = (s, px, py, o2) => {
    x.font = o2.font; x.fillStyle = o2.fill;
    const align = o2.align || 'left';
    if (!o2.track) { x.textAlign = align; x.fillText(s, px, py); return x.measureText(s).width; }
    x.textAlign = 'left';
    let w = -o2.track;
    for (const ch of s) w += x.measureText(ch).width + o2.track;
    let cx = align === 'right' ? px - w : align === 'center' ? px - w / 2 : px;
    for (const ch of s) { x.fillText(ch, cx, py); cx += x.measureText(ch).width + o2.track; }
    return w;
  };

  x.textBaseline = 'alphabetic';
  x.fillStyle = CREAM; x.fillRect(0, 0, W, H);
  x.fillStyle = BAND; x.fillRect(0, 0, W, 206);
  txt('🏈', M, 116, { font: `56px ${SANS}`, fill: ONBAND });
  txt('FAMILY SURVIVOR', M + 78, 116, { font: `800 62px ${COND}`, fill: ONBAND, track: 1 });
  txt(o.sub.toUpperCase(), M + 78, 166, { font: `700 30px ${COND}`, fill: AC, track: 5 });
  x.fillStyle = AC; x.fillRect(0, 206, W, 5);

  let y = 300;
  const heading = (label, yy) => {
    const w = txt(label.toUpperCase(), M, yy, { font: `800 40px ${COND}`, fill: INK, track: 3 });
    x.strokeStyle = GL; x.lineWidth = 2;
    x.beginPath(); x.moveTo(M + w + 30, yy - 12); x.lineTo(W - M, yy - 12); x.stroke();
  };
  heading('Top 5', y);

  y += 34;
  const RH = 108;
  o.top.forEach((r, i) => {
    const ry = y + i * RH;
    x.fillStyle = SF; rr(M, ry, W - M * 2, RH - 12, 18); x.fill();
    x.strokeStyle = GL; x.lineWidth = 1.5; x.stroke();
    const bx = M + 22, by = ry + 18, bs = 60;
    // Leading the table is the gold state — rank 1 wears the metal and nobody
    // else does, exactly as the standings table itself draws it.
    rr(bx, by, bs, bs, 14);
    if (i === 0) { x.fillStyle = plate(bx, by, bs, bs, CARD_GOLD); x.fill(); }
    else { x.strokeStyle = 'rgba(23,21,15,.16)'; x.lineWidth = 2; x.stroke(); }
    txt(String(r.rank), bx + bs / 2, by + 44, { font: `800 40px ${COND}`, fill: i === 0 ? ONAC : GY, align: 'center' });
    txt(r.name, bx + bs + 26, ry + 44, { font: `800 40px ${SANS}`, fill: INK });
    txt(r.rec, bx + bs + 26, ry + 76, { font: `600 27px ${SANS}`, fill: GY });
    const px = W - M - 26;
    txt(r.pts, px, ry + 58, { font: `800 46px ${COND}`, fill: INK, align: 'right' });
    const pw = x.measureText(r.pts).width;
    txt('PTS', px, ry + 84, { font: `700 22px ${COND}`, fill: GY, align: 'right', track: 2 });
    // ⚠️ No mark at all for somebody who has not moved — the v36 rule. A dash
    // under a rank reads as a stray mark, or as a minus sign on the number.
    if (r.move) {
      const up = r.move > 0;
      txt(`${up ? '▲' : '▼'}${Math.abs(r.move)}`, px - pw - 22, ry + 58,
        { font: `800 30px ${SANS}`, fill: up ? '#116b48' : '#a52a1e', align: 'right' });
    }
  });

  y += o.top.length * RH + 62;
  if (o.standout) {
    heading(`Week ${o.week} standout`, y);
    y += 30;
    const ch = 286 + extra;
    rr(M, y, W - M * 2, ch, 24);
    // Green, not gold: v25 settled that gold means "still your pick" and a
    // colour means something is decided. A standout week is decided.
    x.fillStyle = plate(M, y, W - M * 2, ch, CARD_GREEN); x.fill();
    nm.lines.forEach((ln, k) => txt(ln, M + 40, y + 76 + k * nm.lh, { font: nm.f, fill: '#fff', track: 1 }));
    y += extra;
    txt(o.standout.line, M + 40, y + 122, { font: `600 30px ${SANS}`, fill: 'rgba(255,255,255,.88)' });
    txt(o.standout.verdict.toUpperCase(), M + 40, y + 208, { font: `800 84px ${COND}`, fill: '#fff', track: 1 });
    // The verdict and the score are separate lines that each name their teams
    // — the v24 rule. "Won by 28 — 37-9" read as one run of numbers.
    if (o.standout.score) txt(o.standout.score, M + 40, y + 246, { font: `600 27px ${SANS}`, fill: 'rgba(255,255,255,.88)' });
  }
  txt(o.foot, W / 2, H - 46, { font: `700 26px ${COND}`, fill: GY, align: 'center', track: 3 });
  return c;
}

/* ⚠️ The condensed face must be LOADED before anything is drawn, or the card
   silently rasterises in Arial and looks nothing like the app. `document.fonts`
   is the only way to know; a font that never arrives must not hang the button,
   so the wait is capped and the card is drawn either way. */
async function cardFontsReady() {
  if (!document.fonts || !document.fonts.load) return;
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load('800 62px "Barlow Condensed"'),
        document.fonts.load('700 30px "Barlow Condensed"'),
      ]),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  } catch (e) { /* draw in the fallback face rather than not at all */ }
}

async function shareStandingsCard() {
  const data = shareCardData();
  if (!data) {
    say('bad', 'No week has finished yet, so there is nothing to share. This works once a week’s games are all final.');
    render(); return;
  }
  say('ok', 'Building the image…'); render();
  await cardFontsReady();
  const canvas = drawShareCard(data);
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  if (!blob) { say('bad', 'That image could not be made on this phone.'); render(); return; }
  const name = `family-survivor-week-${data.week}.png`;
  const file = new File([blob], name, { type: 'image/png' });

  /* navigator.share is the ONLY route on iOS that reaches Messages, so it is
     tried first. ⚠️ canShare({files}) must be consulted — Safari exposes
     `share` but refuses files in some versions, and an unchecked call rejects
     after the user gesture has expired, leaving nothing at all. */
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: `Family Survivor — after week ${data.week}` });
      say('ok', 'Shared.'); render(); return;
    }
  } catch (e) {
    // ⚠️ A cancelled share sheet is not a failure — the same rule as v60's
    // "Send my link to myself". Being told it broke when you changed your
    // mind is worse than saying nothing.
    if (e && e.name === 'AbortError') { say('', ''); render(); return; }
  }
  const url = URL.createObjectURL(blob);
  const a = el('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  say('ok', `Saved ${name} to your downloads.`);
  render();
}

/* ---- help & the rules -------------------------------------------------
   Two header buttons, two sheets, one function. They are deliberately NOT
   one sheet with two halves: the rules are the thing somebody goes looking
   for BY NAME, mid-argument, and making them scroll past a tour of the app
   to reach it would be answering a question with a menu.
   ⚠️ Both reuse #sheet rather than adding an overlay, so they inherit the
   body pin, the `inert` background, Escape, the backdrop tap and the focus
   move for free — and can never stack with the confirm panel, which closes
   the sheet before it opens. */
function helpRulesHTML() {
  return `
    <div class="sh-head"><div class="sh-title">The rules</div></div>
    <div class="hlp-lede">
      <b>You are never knocked out.</b>
      <p>Lose every week and you still play all season. This is a points league, not
         a last-one-standing league.</p>
    </div>
    <ol class="hlp-rules">
      ${HOUSE_RULES.map(([t, d]) => `<li><b>${t}</b><span>${d}</span></li>`).join('')}
    </ol>
    <div class="sh-you"><p>Any question about the rules goes to ${esc(LEAGUE_ADMIN_NAME)}.</p></div>`;
}

/* ⚠️ Every topic here is a CLOSED <details>, which means its contents have no
   offsetParent — the exact condition that hid every fold in this app from the
   a11y type-floor sweep until v52. tests/help.js opens them all before it
   measures anything. */
function helpHowHTML() {
  const topic = (sum, body) => `<details class="usedstrip hlp-t"><summary>${sum}</summary>
    <div class="ub" style="display:block">${body}</div></details>`;
  return `
    <div class="sh-head"><div class="sh-title">How the app works</div></div>
    <div class="hlp-lede">
      <b>Nothing to install, nothing to remember.</b>
      <p>Open the same link every week. This phone already knows who you are.</p>
    </div>
    ${topic('Making your pick',
      `<p>Tap a team on the <b>Pick</b> screen. You get a panel naming the team, who they
        play and what channel it is on — tap <b>Yes</b> and it is saved.</p>
       <p>Tapped the wrong one? Just tap another. You can change your mind right up until
        that game kicks off. Teams you have already used are crossed out.</p>`)}
    ${topic('The buttons along the top',
      `<p><b>Pick</b> — this week's games.<br>
         <b>Standings</b> — how everyone is doing. There is a second view that shows the
         whole season week by week.<br>
         <b>My Picks</b> — every pick you have made and how it turned out.<br>
         <b>Stats</b> — the deeper numbers, if you like that sort of thing.</p>`)}
    ${topic('The ⓘ button, and the percentages',
      `<p>&ldquo;68% to win&rdquo; is the <b>betting market's</b> view of a game, not ours.
        Tap <b>ⓘ</b> on any game for the line, both teams' records and a short read.</p>
       <p>A <b>~</b> in front of a percentage means no moneyline is posted yet, so it is a
        rough estimate from the spread rather than a real price.</p>`)}
    ${topic('Looking at other weeks',
      `<p>Use <b>&lsaquo;</b> and <b>&rsaquo;</b> above the games to look back at earlier
        weeks or ahead at later ones. If you wander off, a
        <b>&#8617;&#xFE0E; Back to this week</b> button brings you home.</p>`)}
    ${topic('Making everything bigger',
      /* ⚠️ NOT <sup> — it renders at 15.00px inside the sheet, just under the
         15.5px floor, and tests/help.js caught it. The header button can use
         one because .hd-btn sup has its own rem size; body copy cannot. */
      `<p><b>A+ Text</b> at the top of the screen makes every word in the app
        larger. This phone remembers it, so you only ever tap it once.</p>`)}
    ${topic('Changing your name',
      `<p>At the bottom of <b>My Picks</b>. Your picks, your record and your link all stay
        exactly as they are — only the name on them changes.</p>`)}
    ${topic('Keeping it on your Home Screen',
      `<p>In Safari, tap the share button and then <b>Add to Home Screen</b>. Check your
        name is showing at the top of the app first — an icon keeps its own separate
        memory, so it only knows you if it knew you when you made it.</p>`)}
    <div class="sh-you"><p>Stuck on something that isn't here? Ask ${esc(LEAGUE_ADMIN_NAME)}.</p></div>`;
}

function openHelp(which) {
  const rules = which === 'rules';
  S.sheet = `help:${which}`;
  $('#sheet-body').innerHTML = rules ? helpRulesHTML() : helpHowHTML();
  setSheetLabel(rules ? 'The rules' : 'How the app works');
  $('#sheet').hidden = false;
  pinBody();
  $('#sheet-close').focus({ preventScroll: true });
}

/* ======================================================================
   DEEP STATS
   Everything here is derived from picks x the ESPN scoreboard. Two rules it
   must never break:
     1. Anything that reads MORE THAN ONE player's picks goes through
        pickVisible() — a stats screen must not become a side channel for
        reading somebody's hidden pick before kickoff.
     2. Anything built on the betting market states how many picks it could
        actually use. We only ever see a finished game's LAST posted line, so
        these are closing-line approximations, not pick-time ones.
   ====================================================================== */

/* 🚨 A TEAM IS NOT RATED UNTIL IT HAS PLAYED A FEW GAMES (v71).
   This used to be a raw win rate off whatever record we had last seen, which
   on the Sunday of WEEK 1 means a one-game sample: the Cardinals upset the
   Chargers and every single person in the league was told their best
   remaining team was the Cardinals, 1.000 being the highest number on the
   board. It was the same team for everybody, it was chosen by one result,
   and the owner's reaction is the only review that matters: "Cardinals are
   far from the best team remaining for anyone."

   Two things fix it, and they fix different halves:
   - `RATING_MIN_G` — under three games played a team has NO rating at all,
     so nothing is named "best" off one afternoon. Early season the app says
     it does not know yet, which is true and is better than a confident
     wrong answer. Same instinct as v39 refusing to quote a percentage with
     no moneyline posted.
   - `RATING_PRIOR` — the rate is then steadied toward .500 by six phantom
     .500 games, so a 3-0 team (.667) does not outrank an 8-1 one (.700).
     ⚠️ Raw rates get this WRONG the moment bye weeks make n differ, which
     is most of the season.
   ⚠️ The point differential is a TIE-BREAK ONLY and is never displayed: the
   number on screen is a win rate and must stay one. It exists because "the
   best of the teams tied on record" has to be decided by something, and an
   arbitrary tie-break is still a rule (v70). */
const RATING_MIN_G = 3;
const RATING_PRIOR = 6;

/* Every team we can rate: how often they win, steadied, plus the season point
   differential that breaks ties. `pct` is null for a team with too few games
   played — callers must treat that as "not known yet", never as zero. */
function teamRatings() {
  const out = {};
  const weeks = Object.keys(S.games).map(Number).sort((a, b) => a - b);
  // Records come from the scoreboard itself, so they are season-to-date and
  // do not depend on which weeks this device happened to load. Ascending, so
  // the most recent week we hold is the one that wins.
  for (const wk of weeks) {
    for (const g of S.games[wk] || []) {
      for (const side of ['home', 'away']) {
        const r = recTotals(g[side].rec);
        if (!r) continue;
        const n = r.w + r.l + r.t;
        if (!n) continue;
        out[g[side].abbr] = {
          n, diff: 0,
          pct: n < RATING_MIN_G ? null
            : (r.w + r.t / 2 + RATING_PRIOR / 2) / (n + RATING_PRIOR),
        };
      }
    }
  }
  // The tie-break, from the finished games this device holds.
  for (const wk of weeks) {
    for (const g of S.games[wk] || []) {
      if (g.state !== 'post' || g.home.score == null || g.away.score == null) continue;
      const m = g.home.score - g.away.score;
      if (out[g.home.abbr]) out[g.home.abbr].diff += m;
      if (out[g.away.abbr]) out[g.away.abbr].diff -= m;
    }
  }
  return out;
}

/* Strongest first, with the differential and then the abbreviation settling
   the ties, so the order is decided by something rather than by the order the
   scoreboard happened to list teams in. ⚠️ RATED teams only — an unrated one
   has a null `pct` and would sort as NaN. */
function byRating(rt) {
  return (a, b) => (rt[b].pct - rt[a].pct) || (rt[b].diff - rt[a].diff)
    || (a < b ? -1 : a > b ? 1 : 0);
}

/* The market's probability that a given pick won, or null when no line. */
function pickProb(team, week) {
  return pickProbInfo(team, week).probability;
}
function pickProbInfo(team, week) {
  const g = gameForTeam(S.games[week] || [], team);
  if (!g) return { probability: null, basis: null };
  const historical = !S.demo && g.state !== 'pre';
  const quote = historical ? savedPrice(g) : null;
  if (historical && !quote) return { probability: null, basis: null };
  const r = matchupRead(historical ? { ...g, odds: quote.odds } : g);
  return { probability: r.pHome == null ? null : g.home.abbr === team ? r.pHome : 1 - r.pHome, basis: r.basis };
}

function statsFor(playerId) {
  const t = tallyFor(playerId, S.games);
  const graded = t.rows.filter((r) => r.pick && ['win', 'loss', 'tie'].includes(r.status));

  // Luck vs skill: actual wins against what the market expected.
  let xw = 0, xwN = 0, xwWins = 0, xwSpread = 0;
  for (const r of graded) {
    const info = pickProbInfo(r.pick.team, r.week), p = info.probability;
    if (p != null) { xw += p; xwN++; if (r.status === 'win') xwWins++; if (info.basis === 'spread') xwSpread++; }
  }

  // Chalk vs dog: how big a favourite they tend to back (all picks, not just
  // graded — this is about style, not results).
  let chalk = 0, chalkN = 0, dogWins = 0;
  for (const r of t.rows) {
    if (!r.pick) continue;
    const p = pickProb(r.pick.team, r.week);
    if (p == null) continue;
    chalk += p; chalkN++;
    if (p < 0.5 && r.status === 'win') dogWins++;
  }

  // Streaks. A missed week neither extends nor breaks a run (house rule 1).
  // ⚠️ Kept inline, not a call to streakOf(): tests/reliability loads this
  // function alone into a bare context. Same rule — change both together.
  let cur = 0, best = 0;
  for (const r of t.rows) {
    if (!r.pick) continue;
    if (r.status === 'win') { cur++; best = Math.max(best, cur); }
    else if (r.status === 'loss' || r.status === 'tie') cur = 0;
  }

  // Bench strength: how good are the teams they have NOT spent.
  // ⚠️ The VISIBLE view — this is rendered about other people.
  // ⚠️ An unrated team is left OUT of both the average and the list rather
  // than counted as .500: early in the season that is every team, and the
  // honest answer then is no number at all (see teamRatings).
  const rt = teamRatings();
  const used = usedTeamsVisible(playerId, null);
  const left = ABBRS.filter((a) => !used[a]);
  const rated = left.filter((a) => rt[a] && rt[a].pct != null);
  const bench = rated.length ? rated.reduce((s, a) => s + rt[a].pct, 0) / rated.length : null;
  const benchTop = rated.slice().sort(byRating(rt)).slice(0, 3);

  const wins = graded.filter((r) => r.status === 'win');
  const losses = graded.filter((r) => r.status === 'loss');
  const blowout = wins.length ? wins.reduce((a, b) => (b.margin > a.margin ? b : a)) : null;
  const beat = losses.length ? losses.reduce((a, b) => (b.margin < a.margin ? b : a)) : null;

  return {
    t, graded: graded.length,
    xw, xwN, xwWins, xwSpread, luck: xwN ? xwWins - xw : null,
    chalk: chalkN ? chalk / chalkN : null, chalkN, dogWins,
    streak: cur, best,
    bench, benchTop, teamsLeft: left.length, ratedLeft: rated.length,
    blowout, beat,
    avgWin: wins.length ? wins.reduce((s, r) => s + r.margin, 0) / wins.length : null,
    avgLoss: losses.length ? losses.reduce((s, r) => s + r.margin, 0) / losses.length : null,
  };
}

/* Average share of other players who picked a different team. Only weeks
   where at least two picks are PUBLIC count, so this cannot leak a hidden pick. */
function contrarianFor(playerId) {
  let sum = 0, n = 0;
  for (let wk = 1; wk <= LAST_WEEK; wk++) {
    const games = S.games[wk] || [];
    if (!games.length) continue;
    const field = S.picks.filter((p) => p.week === wk && pickVisible(p.team, games));
    if (field.length < 2) continue;
    const mine = field.find((p) => p.player_id === playerId);
    if (!mine) continue;
    const same = field.filter((p) => p.player_id !== playerId && p.team === mine.team).length;
    sum += same / (field.length - 1);
    n++;
  }
  return n ? { score: 1 - sum / n, weeks: n } : null;
}

/* Who had the best week. Same sort key as the season standings.
   ⚠️ A WEEK CAN BE WON BY SEVERAL PEOPLE AT ONCE, and in this league that
   is the ordinary case rather than the freak one: the family piles onto one
   team most weeks (see `crowdStats`), so when that team wins by the most,
   everybody who took it won the week together. It used to keep a single
   `best` and replace it only on a STRICT improvement, so everyone who matched
   the top margin afterwards was silently dropped — and since the live league
   lists players alphabetically (`order=display_name`), the same name won every
   shared week forever with nothing on screen saying a tie had happened.
   It is a LIST now. Two different teams can tie on margin too, so each winner
   carries its own team rather than the week carrying one. */
function weeklyWinners(includeUnfinished = false) {
  const out = [];
  for (let wk = 1; wk <= LAST_WEEK; wk++) {
    const games = S.games[wk] || [];
    if (!games.length) continue;
    const complete = weekIsComplete(wk, S.games);
    if (!complete && !includeUnfinished) continue;
    let best = null, winners = [];
    for (const p of S.players) {
      const pk = pickIn(p.id, wk);
      if (!pk) continue;
      const g = gradePick(pk.team, games);
      if (g.status !== 'win' && g.status !== 'loss' && g.status !== 'tie') continue;
      const rank = (g.status === 'win' ? 1 : 0) * 1000 + g.margin;
      if (!best || rank > best.rank) {
        best = { rank, margin: g.margin, status: g.status };
        winners = [{ p, team: pk.team }];
      } else if (rank === best.rank) winners.push({ p, team: pk.team });
    }
    if (best && best.status === 'win') out.push({ week: wk, winners, margin: best.margin, status: best.status, complete });
  }
  return out.reverse();
}

/* The teams behind a week's winners, in the order they were named, without
   repeating one that several people shared. */
const winnerTeams = (w) => [...new Set(w.winners.map((x) => x.team))];

/* "the Bills and the 49ers" — a plain English list, because a card the family
   reads is not a place for a slash or a bullet between two team names. */
function andList(items, each = '') {
  const xs = items.map((i) => each + i);
  if (xs.length < 2) return xs.join('');
  return `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`;
}

/* Which teams the family has leaned on. Public picks only. */
function teamPopularity() {
  const n = {};
  for (const p of S.picks) {
    const games = S.games[p.week] || [];
    if (!games.length || !pickVisible(p.team, games)) continue;
    n[p.team] = (n[p.team] || 0) + 1;
  }
  return Object.entries(n).sort((a, b) => b[1] - a[1]);
}

/* Weekly favorites are shown for completed, scored weeks only. A tied top
   count lists every tied team; member comparisons need a UNIQUE favorite
   backed by at least two people among three visible graded picks. Missing
   games/scores make a week incomplete, never a misleading partial result.
   Every cross-member pick read still goes through pickVisible(). */
function crowdStats() {
  const weeks = [];
  for (let wk = 1; wk <= LAST_WEEK; wk++) {
    const games = S.games[wk] || [];
    const teams = games.flatMap((g) => [g.home?.abbr, g.away?.abbr]);
    if (!games.length || new Set(teams).size !== teams.length
      || (wk <= 2 && !ABBRS.every((a) => teams.includes(a)))
      || games.some((g) => g.state !== 'post' || !Number.isFinite(g.home?.score) || !Number.isFinite(g.away?.score))
      || S.picks.some((p) => p.week === wk && p.team && !gameForTeam(games, p.team))) continue;
    const picks = S.picks.filter((p) => p.week === wk && pickVisible(p.team, games)
      && ['win', 'loss', 'tie'].includes(gradePick(p.team, games).status));
    const n = {};
    for (const p of picks) n[p.team] = (n[p.team] || 0) + 1;
    const best = Math.max(0, ...Object.values(n));
    const top = Object.keys(n).filter((t) => n[t] === best);
    const favorites = top.map((team) => ({ team, n: best,
      status: gradePick(team, games).status }));
    const team = picks.length >= 3 && best >= 2 && top.length === 1 ? top[0] : null;
    weeks.push({ wk, picks, favorites, total: picks.length, team, n: best,
      status: team ? favorites[0].status : null });
  }

  const packed = weeks.filter((w) => w.team);
  // Count each weekly favorite once, including every team tied for the top.
  // Keep unique-favorite eligibility separate for the member comparison.
  const favorites = weeks.flatMap((w) => w.favorites);
  const crowdW = favorites.filter((f) => f.status === 'win').length;
  const crowdL = favorites.filter((f) => f.status === 'loss').length;
  const crowdT = favorites.filter((f) => f.status === 'tie').length;   // house rule 6
  const per = S.players.map((pl) => {
    let withN = 0, eligible = 0, aw = 0, al = 0, at = 0;
    for (const w of packed) {
      const mine = w.picks.find((p) => p.player_id === pl.id);
      if (!mine) continue;
      eligible++;
      if (mine.team === w.team) { withN++; continue; }
      const st = gradePick(mine.team, S.games[w.wk] || []).status;
      if (st === 'win') aw++; else if (st === 'loss') al++; else if (st === 'tie') at++;
    }
    return { pl, eligible, withN, off: eligible - withN, aw, al, at };
  }).sort((a, b) => a.pl.display_name.localeCompare(b.pl.display_name));

  return { weeks, packed, crowdW, crowdL, crowdT, per };
}

/* ======================================================================
   RENDER
   ====================================================================== */

function msgHTML() {
  if (!S.msg) return '';
  /* `role="status"` (an implicit polite live region) so "Saving your pick…"
     and "You already used the Raiders in week 3" are actually SPOKEN. Without
     it a screen-reader user taps Yes and nothing happens as far as they can
     tell — and the usual response to that is tapping again. */
  const h = `<div class="msg ${S.msg.kind === 'ok' ? 'ok' : 'bad'}" role="status">${esc(S.msg.text)}</div>`;
  S.msg = null;            // one shot: a message never survives the next render
  return h;
}

function weekNavHTML(week) {
  const prev = week > 1 ? week - 1 : null;
  const next = week < LAST_WEEK ? week + 1 : null;
  const live = S.liveWeek;
  // Wandering a few weeks back and not finding the way home is exactly the
  // kind of stuck this app cannot afford, so the way back is always one tap
  // and always says where it goes.
  const lost = live && week !== live
    ? `<button class="btn pri wide backnow" data-nowweek="${live}">${
        week < live ? '↩︎' : '↩︎'} Back to this week (Week ${live})</button>`
    : '';
  return `<div class="wknav">
    <button class="btn sm" data-week="${prev}" ${prev ? '' : 'disabled'} aria-label="Previous week">‹</button>
    <span class="wknav-l">Week ${week}${live && week !== live ? '<i>not this week</i>' : ''}</span>
    <button class="btn sm" data-week="${next}" ${next ? '' : 'disabled'} aria-label="Next week">›</button>
  </div>${lost}`;
}

function teamBtnHTML(abbr, opts) {
  const o = opts || {};
  /* `won` / `lost` / `playing` only ever ride on a game that has started, and
     they exist so a finished matchup can be drawn as a RESULT instead of as a
     dimmed choice: the winner keeps full ink and its score takes the green
     plate, the loser is the only side that recedes, and a game still in
     progress takes gold. Before v51 the whole card sat at opacity .6, which
     faded the score — the one thing on it worth reading. */
  const cls = ['pk', o.chosen ? 'chosen' : '', o.used ? 'used' : '',
    o.outcome || ''].filter(Boolean).join(' ');
  const tag = o.used ? `<span class="pk-used-tag">USED WK ${o.used}</span>` : (o.rec ? `<span class="pk-rec">${esc(o.rec)}</span>` : '');
  const score = o.score == null ? '' : `<span class="pk-rec">${o.score}</span>`;
  // The market's chance this side wins THIS game — the same number the ⓘ card
  // shows, so the two can never disagree. Absent when no line is posted.
  /* ⚠️ `~` when it came from the spread rather than the moneyline. v39's real
     complaint was that the two looked identical while only one was a market
     price; one character keeps them apart without another line of type. */
  const win = o.win == null ? '' : `<span class="pk-win">${o.winApprox ? '~' : ''}${Math.round(o.win * 100)}% to win</span>`;
  return `<button class="${cls}${o.row ? ' pkrow' : ''}" type="button" data-team="${abbr}" ${o.disabled ? 'disabled' : ''}>
    ${logoHTML(abbr, true)}
    <span class="pk-name">${esc(teamShort(abbr))}</span>
    ${score || tag}
    ${win}
  </button>`;
}

/* The owner approved this design for every member. Keep the legacy fold-key
   prefix so existing expanded sections survive; the old opt-in is unused. */
function designFoldKey(part) {
  return `survivor:design-preview:v1:${S.demo ? 'demo' : 'league'}:${S.me?.id}:${part}`;
}
function familyDesignOn() {
  return !!S.me;
}
function paintFamilyDesign() {
  document.documentElement.toggleAttribute('data-family-design', familyDesignOn());
}
function designFocus() {
  const e = document.activeElement;
  return familyDesignOn() && e?.matches('summary') ? e.parentElement.dataset.previewFold : null;
}
function restoreDesignFocus(key) {
  if (!key || !familyDesignOn()) return;
  const d = Array.from(document.querySelectorAll('[data-preview-fold]')).find(e => e.dataset.previewFold === key);
  d?.querySelector('summary')?.focus({ preventScroll: true });
}
function designFold(key, title, nodes, open = false) {
  const d = document.createElement('details');
  d.className = 'pv-fold'; d.dataset.previewFold = key;
  const summary = document.createElement('summary'); summary.textContent = title;
  d.append(summary);
  const body = document.createElement('div'); body.className = 'pv-fold-body';
  for (const n of nodes) body.append(n);
  d.append(body);
  const storageKey = designFoldKey(`fold:${key}`);
  d.open = lsGet(storageKey, open ? '1' : '0') === '1';
  d.addEventListener('toggle', () => {
    if (d.isConnected && familyDesignOn()) lsSet(storageKey, d.open ? '1' : '0');
  });
  return d;
}
function designEarlier(host, selector, key, title) {
  const rows = Array.from(host.querySelectorAll(selector));
  if (rows.length <= 2) return;
  const parent = rows[0].parentElement;
  parent.append(designFold(key, `${title} (${rows.length - 2})`, rows.slice(2)));
}
function applyStatsDesign(host) {
  if (!familyDesignOn()) return;
  // Existing cards, calculations, co-winners and tied favorites are retained.
  const headings = Array.from(host.querySelectorAll(':scope > h2.rule'));
  const keys = ['winners', 'crowd', 'people', 'popular'];
  headings.forEach((heading, i) => {
    const nodes = []; let next = heading.nextElementSibling;
    while (next && next.tagName !== 'H2') { nodes.push(next); next = next.nextElementSibling; }
    const anchor = document.createComment('stats section'); heading.before(anchor);
    const fold = designFold(`stats-${keys[i]}`, heading.textContent, nodes, i < 2);
    heading.remove(); anchor.replaceWith(fold);
  });
  const winners = host.querySelector('[data-preview-fold="stats-winners"]');
  if (winners) designEarlier(winners, '.wp-row', 'earlier-winners', 'Earlier week winners');
  const weeks = host.querySelector('.cw-weeks');
  if (weeks) {
    // The source crowd list is oldest-first; show the latest week first.
    Array.from(weeks.querySelectorAll('.cw-week')).reverse().forEach(n => weeks.append(n));
    designEarlier(weeks, '.cw-week', 'earlier-crowd', 'Earlier weeks');
  }
  const explanation = host.querySelector('.cw-key');
  if (explanation) {
    const anchor = document.createComment('comparison explanation'); explanation.before(anchor);
    anchor.replaceWith(designFold('crowd-explanation', 'How this comparison works', [explanation]));
  }
}
function applyMemberScreenDesign() {
  if (!familyDesignOn()) return;
  const host = $(`#s-${S.screen}`);
  if (S.screen === 'pick') {
    const card = host.querySelector('.locked');
    const pick = pickIn(S.me.id, S.week), game = pick && gameForTeam(S.games[S.week] || [], pick.team);
    let anchor = card || host.querySelector('.sub') || host.querySelector('.weeknav');
    if (card) {
      const label = card.querySelector('.lk-k');
      label.textContent = !game ? 'Your pick is saved · schedule unavailable'
        : game.state === 'pre' ? 'Your pick is saved'
        : game.state === 'in' ? 'Your pick · live and locked' : 'Your pick · final result';
      const hint = card.querySelector('.lk-hint');
      if (hint) hint.textContent = game ? 'Change it until kickoff.' : 'Your pick is saved. Game details are unavailable right now.';
    } else if (!pick && anchor) {
      const status = document.createElement('p'); status.className = 'pv-status';
      status.textContent = `No pick saved for Week ${S.week}`; anchor.before(status);
    }
    if (anchor) {
      const freshness = document.createElement('p'); freshness.className = 'pv-freshness';
      const checked = scoreFetchedAt[S.week];
      freshness.textContent = S.demo ? 'Demo season · sample results'
        : scoreStale[S.week] ? 'Showing the last available game details.'
        : checked ? `Game details checked ${new Date(checked).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
        : 'Waiting for updated game details.';
      anchor.after(freshness);
    }
  } else if (S.screen === 'standings') {
    const row = standings(S.games).find(r => r.p.id === S.me.id);
    if (!row) return;
    const trend = trendMap(S.games), move = trend?.get(S.me.id) || 0;
    const incomplete = picksOf(S.me.id).some(p => !gameForTeam(S.games[p.week] || [], p.team));
    const hero = document.createElement('section'); hero.className = 'pv-season card';
    hero.setAttribute('aria-label', 'Your season at a glance');
    hero.innerHTML = `<h3>Your season at a glance</h3><div class="pv-season-grid">
      <div><span>Place</span><strong>${incomplete ? '—' : row.rank}</strong></div>
      <div><span>W–L–T</span><strong>${row.w}–${row.l}–${row.t}</strong></div>
      <div><span>Points</span><strong>${signed(row.pts)}</strong></div></div>
      <p>${incomplete ? 'Some game results are unavailable. Totals shown are partial.' : trend
        ? `${move > 0 ? `↑ Up ${move}` : move < 0 ? `↓ Down ${-move}` : 'No change'} after Week ${trend.baseline}`
        : 'Weekly movement appears after Week 2 is final.'}</p>`;
    const title = host.querySelector('h2.hh'); title?.after(hero);
    let anchor = hero;
    for (const recap of host.querySelectorAll('.recap-notice, .recap-entry')) { anchor.after(recap); anchor = recap; }
  } else if (S.screen === 'history') {
    const rows = tallyFor(S.me.id, S.games).rows.filter(r => r.pick || r.week <= S.week);
    host.querySelectorAll('.hrow').forEach((el, i) => {
      const r = rows[i]; if (!r) return;
      const outcome = document.createElement('span'); outcome.className = `pv-outcome ${r.status || 'missed'}`;
      outcome.textContent = !r.pick ? 'No pick' : ({ win: 'Won', loss: 'Lost', tie: 'Tied', pending: 'Pending', nogame: 'Results unavailable' })[r.status];
      if (r.pick) el.querySelector('.h-team')?.parentElement.append(outcome);
      const margin = el.querySelector('.h-mar'), total = el.querySelector('.h-run');
      if (margin) {
        const value = r.status === 'tie' ? '0' : ['win', 'loss'].includes(r.status) ? signed(r.margin) : '—';
        margin.innerHTML = `<span class="pv-number-label">This week</span><b>${value}</b>`;
      }
      if (total) total.innerHTML = `<span class="pv-number-label">Season total</span><b>${r.status === 'pending' || r.status === 'nogame' ? '—' : signed(r.running)}</b>`;
    });
  }
}

function renderPick() {
  const host = $('#s-pick');
  if (S.players.find((p) => p.id === S.me.id)?.archived) {
    host.innerHTML = '<h2 class="hh">Your season history is safe</h2><p>Your entry is archived. Ask the commissioner to restore it when you are ready to play again.</p>';
    return;
  }
  const games = (S.games[S.week] || []).slice().sort((a, b) => new Date(a.date) - new Date(b.date));
  const mine = pickIn(S.me.id, S.week);
  const used = usedTeams(S.me.id, S.week);
  const myGame = mine ? gameForTeam(games, mine.team) : null;
  const locked = !!(mine && myGame && myGame.state !== 'pre');

  let h = msgHTML();

  const seen = lsGet('survivor:welcomed', '0') === '1';
  if (!seen && !picksOf(S.me.id).length) {
    h += `<div class="welcome">
      <b>Hi ${esc(S.me.display_name)} 👋</b>
      <p>This is the family football pool. Every week you pick <b>one team you think will win</b>.</p>
      <p>You are never knocked out — you play all season. The only rule is you can't pick the same team twice.</p>
      <p>Nothing to install and nothing to remember. Just open this same link each week.</p>
      <button class="btn pri wide" id="wl-ok">Got it — let's pick</button>
    </div>`;
  }

  // Before their first pick, tapping the wrong name is still trivially undone.
  if (!picksOf(S.me.id).length) {
    h += `<p class="notme">Not ${esc(S.me.display_name)}? <button id="notme" class="linkbtn">Tap here to pick a different name</button></p>`;
  }

  h += weekNavHTML(S.week);

  if (locked) {
    const g = gradePick(mine.team, games);
    // "Lost by 7 — 19-26" put an em dash and a hyphen side by side, so the
    // margin and the score read as one run of numbers. The score is its own
    // element now and names both teams, so there is nothing to untangle.
    const score = g.opp && g.mine != null
      ? `${esc(teamShort(mine.team))} ${g.mine},&nbsp;${esc(teamShort(g.opp))} ${g.them}` : '';
    const verdict = g.status === 'win' ? `Won by ${g.margin}`
      : g.status === 'loss' ? `Lost by ${Math.abs(g.margin)}`
      : g.status === 'tie'  ? 'Tied — worth 0 points' : '';
    // ⚠️ A live game's score used to live ONLY in the "Already started" list,
    // which the condensed view folds away — so it moves onto the card, or the
    // one game you care most about becomes the one game with no score.
    const liveScore = myGame && myGame.state === 'in' && myGame.home.score != null
      ? `${esc(teamShort(mine.team))} ${g.mine != null ? g.mine : (myGame.home.abbr === mine.team ? myGame.home.score : myGame.away.score)},&nbsp;${
          esc(teamShort(myGame.home.abbr === mine.team ? myGame.away.abbr : myGame.home.abbr))} ${
          myGame.home.abbr === mine.team ? myGame.away.score : myGame.home.score}` : '';
    const res = g.status === 'pending'
      ? `<span class="lk-res">Playing now…</span>${
          liveScore ? `<span class="lk-score">${esc(myGame.statusText || 'In progress')} · ${liveScore}</span>` : ''}${
          myGame && myGame.tv ? `<span class="lk-meta">📺 ${esc(myGame.tv)}</span>` : ''}`
      : verdict ? `<span class="lk-res ${g.status}">${esc(verdict)}</span>${
          score ? `<span class="lk-score">Final score: ${score}</span>` : ''}`
      : '';
    // The whole card carries the result: green won, red lost, gold still
    // playing. Looking back through the season should not need reading.
    const tone = ['win', 'loss', 'tie'].includes(g.status) ? ` ${g.status}` : '';
    h += `<div class="locked${tone}">
      <div class="lk-k">Your Week ${S.week} pick — locked in</div>
      <div class="lk-team">${esc(teamName(mine.team))}</div>
      <div class="lk-sub">${res}</div>
    </div>`;
  } else if (mine) {
    // Everything you would otherwise have to go hunting for: who they play,
    // when, and where to watch it.
    h += `<div class="locked">
      <div class="lk-k">Your Week ${S.week} pick</div>
      <div class="lk-team">${esc(teamName(mine.team))}</div>
      <div class="lk-sub">${myGame ? `<span class="lk-meta">${esc(matchupLine(myGame, mine.team))}</span>` : ''}${
        myGame && myGame.tv ? `<span class="lk-meta">📺 ${esc(myGame.tv)}</span>` : ''}
        <span class="lk-hint">You can still change it — just tap a different team.</span></div>
      <button class="btn sm lk-clear" id="pk-clear" type="button">Clear my pick</button>
    </div>`;
  } else {
    h += `<h2 class="hh">Week ${S.week} — tap who you think wins</h2>
      <p class="sub">Pick one team. You can change your mind right up until that game starts.
        The percentages are the betting market's own view, not a guarantee. A <b>~</b> is a rougher estimate — tap ⓘ.</p>`;
  }

  if (!games.length) {
    h += `<div class="card"><p class="note">No games loaded for week ${S.week} yet.${
      S.demo ? '' : ' If this keeps saying that, the NFL schedule feed may be unreachable right now.'}</p></div>`;
    host.innerHTML = h;
    return;
  }

  const open = games.filter((g) => g.state === 'pre');
  const shut = games.filter((g) => g.state !== 'pre');

  const gameHTML = (g, started) => {
    const r = matchupRead(g);
    const row = (side) => {
      const abbr = g[side].abbr;
      const isUsed = used[abbr];
      /* Who is ahead, and by extension who fades. A live game gives neither
         side the result colour — it is gold on both, because nothing is
         decided yet — and a game with no scores in it yet gives nothing. */
      const mineSc = g[side].score, theirSc = g[other(side)].score;
      const outcome = !started ? ''
        : g.state === 'in' ? 'playing'
        : (mineSc == null || theirSc == null) ? ''
        : mineSc > theirSc ? 'won' : mineSc < theirSc ? 'lost' : '';
      return teamBtnHTML(abbr, {
        chosen: mine && mine.team === abbr,
        used: isUsed,
        outcome,
        rec: g[side].rec,
        score: started ? g[side].score : null,
        // ⚠️ `locked` too: a decided week cannot be re-picked, so a live
        // button there is an invitation to an error message. Before v41 the
        // store accepted the change, which was the bug.
        disabled: started || !!isUsed || locked,
        // Only before kickoff: a chance-to-win on a game already played is
        // noise at best and contradicts the score at worst.
        win: started || r.pHome == null ? null : (side === 'home' ? r.pHome : 1 - r.pHome),
        winApprox: r.basis === 'spread',
      });
    };
    const tip = started ? '' : (r.fav && r.hasLine
      ? `${teamShort(r.fav.abbr)} -${r.favBy}`
      : r.fav ? `${teamShort(r.fav.abbr)} favoured` : 'no line yet');
    return `<div class="game ${started ? 'started' : ''}">
      <div class="game-when">
        <span>${esc(started ? (g.statusText || 'Final') : kickWhen(g))}</span>
        <button class="ibtn" type="button" data-info="${esc(g.id)}" aria-label="Matchup details">${
          tip ? `<span class="ibtn-l">${esc(tip)}</span>` : ''}<span class="ibtn-i">ⓘ</span></button>
      </div>
      <div class="game-pair">${row('away')}<span class="game-at">at</span>${row('home')}</div>
    </div>`;
  };

  /* Once YOUR game has kicked off there is nothing left to do this week —
     the pick cannot change and no other team can be picked — so the rest of
     the slate stops being a set of choices and becomes something to follow.
     It folds into one row per game. Nothing is removed: the toggle restores
     the full cards, and every row still opens the same matchup card.
     `S.fullWeek` holds a week number rather than a boolean so that walking
     to another week starts condensed again, with no extra bookkeeping. */
  const showFull = !locked || S.fullWeek === S.week;

  /* ---- ordering the slate ------------------------------------------------
     Two questions, and they are not the same one. Kickoff order is the
     schedule — it is the default because it is how the week actually
     happens, and it is what someone looking for a particular game expects.
     "Best chance" is the question you ask when you are choosing: out of the
     teams I have LEFT, who is most likely to win? So that view is a list of
     TEAMS, not of games — a used team is not an option, and showing it
     greyed out among your options would be answering the question wrongly.
     ⚠️ Only offered on this week and the ones ahead of it. A past week has
     nothing to choose, so a "best chance" ranking there is a ranking of
     decisions already made. */
  /* ⚠️ `!locked` matters. Once your own game has kicked off the v41 rule
     says the week is decided, so the store refuses a change — and a list
     headed "every team you can still pick" would be offering something that
     comes back as an error message. There is nothing to choose, so there is
     nothing to sort. */
  const canSort = showFull && !locked && S.week >= S.liveWeek && open.length > 1;
  const byOdds = canSort && S.pickSort === 'odds';

  /* One entry per team you could still pick. `p` is the market's chance that
     side wins ITS game — the same number the ⓘ card and the team button
     show, so the three can never disagree. Moneyline where one is posted,
     otherwise converted from the spread and flagged `approx` so the ~ shows
     here too (v58). Null only when there is no line at all. */
  const optionsFor = () => {
    const out = [];
    for (const g of open) {
      const r = matchupRead(g);
      for (const side of ['away', 'home']) {
        const abbr = g[side].abbr;
        if (used[abbr]) continue;                    // spent — not an option
        out.push({ g, side, abbr, rec: g[side].rec,
          approx: r.basis === 'spread',
          p: r.pHome == null ? null : (side === 'home' ? r.pHome : 1 - r.pHome) });
      }
    }
    /* ⚠️ A team with no line posted is NOT dropped — it is still a team you
       could pick, and silently hiding an option is worse than showing one
       without a number. It sorts to the end, in kickoff order, under a line
       saying why it has no percentage. */
    out.sort((a, b) => {
      if ((a.p == null) !== (b.p == null)) return a.p == null ? 1 : -1;
      if (a.p == null) return new Date(a.g.date) - new Date(b.g.date);
      return b.p - a.p;
    });
    return out;
  };

  const optRow = (o) => {
    const g = o.g, opp = g[other(o.side)].abbr;
    return `<div class="op">
      ${teamBtnHTML(o.abbr, { chosen: mine && mine.team === o.abbr, rec: o.rec, win: o.p, winApprox: o.approx, row: true })}
      <div class="op-m">
        <span class="op-vs">${esc(o.side === 'away' ? 'at' : 'vs')} ${esc(teamShort(opp))} · ${esc(kickWhen(g))}</span>
        <button class="ibtn" type="button" data-info="${esc(g.id)}" aria-label="Matchup details for ${esc(teamShort(o.abbr))}"><span class="ibtn-i">\u24d8</span></button>
      </div>
    </div>`;
  };

  if (canSort) {
    h += `<div class="vtog psort">
      <button type="button" data-psort="time" class="${byOdds ? '' : 'on'}">By kickoff</button>
      <button type="button" data-psort="odds" class="${byOdds ? 'on' : ''}">Best chance</button>
    </div>`;
  }

  if (showFull && byOdds) {
    const opts = optionsFor();
    const priced = opts.filter((o) => o.p != null);
    const unpriced = opts.filter((o) => o.p == null);
    const spent = Object.keys(used).length;
    h += `<p class="sub psort-n">Every team you can still pick this week, most likely to win first.${
      spent ? ` The ${spent} team${spent === 1 ? '' : 's'} you've already used ${spent === 1 ? 'is' : 'are'} not in this list.` : ''}</p>`;
    if (!opts.length) {
      h += `<div class="card"><p class="note">Every team playing this week is one you've already used. Skipping a week costs you nothing — no loss, and no team used up.</p></div>`;
    } else {
      h += `<div class="oplist">${priced.map(optRow).join('')}</div>`;
      if (unpriced.length) {
        h += `<p class="sub psort-n">No moneyline posted yet for ${unpriced.length === 1 ? 'this one' : 'these'}, so there is no percentage to quote — they are still yours to pick.</p>
          <div class="oplist">${unpriced.map(optRow).join('')}</div>`;
      }
    }
    if (shut.length) {
      h += `<h2 class="hh rule">Already started</h2><p class="sub">These can't be picked any more.</p>`;
      h += shut.map((g) => gameHTML(g, true)).join('');
    }
    if (locked) h += `<button class="btn wide" id="cg-less" type="button">Back to the short list</button>`;
  } else if (showFull) {
    /* Two groups, each named, with a gold rule under the name. The slate
       changes character halfway down — above it every card is a decision, and
       below it every card is a result — and until v51 nothing said so except
       one heading in the middle. The first label is only worth drawing when
       there is actually a second group to tell it apart from. */
    if (shut.length && open.length) h += `<h2 class="hh rule">Still to kick off</h2>`;
    h += open.map((g) => gameHTML(g, false)).join('');
    if (shut.length) {
      h += `<h2 class="hh rule">Already started</h2><p class="sub">These can't be picked any more.</p>`;
      h += shut.map((g) => gameHTML(g, true)).join('');
    }
    if (locked) h += `<button class="btn wide" id="cg-less" type="button">Back to the short list</button>`;
  } else {
    const rest = games.filter((g) => g !== myGame);
    const cgRow = (g) => {
      const done = g.state !== 'pre';
      const side = (k) => {
        const win = done && g[k].score != null && g[other(k)].score != null && g[k].score > g[other(k)].score;
        return `<span class="cg-side${win ? ' w' : ''}"><span class="cg-t">${esc(teamShort(g[k].abbr))}</span>${
          done ? `<span class="cg-s">${g[k].score == null ? '–' : g[k].score}</span>` : ''}</span>`;
      };
      // Under a FINAL heading, repeating "Final" on every row says nothing —
      // the day it was played does. A status that carries more than that
      // ("Final/OT") still wins.
      // Under a FINAL heading, repeating "Final" on every row says nothing —
      // the DAY it was played does, and the weekday alone says it in a third
      // of the width, which the two long-name-plus-score rows need.
      const when = g.state === 'post'
        ? (g.statusText && !/^final$/i.test(g.statusText.trim()) ? g.statusText
           : String(kickWhen(g)).split(',')[0].trim())
        : g.state === 'in' ? (g.statusText || 'Live') : kickClock(g);
      return `<button class="cg${done ? ' done' : ''}${g.state === 'in' ? ' live' : ''}" type="button" data-info="${esc(g.id)}">
        <span class="cg-when">${esc(when)}</span>
        <span class="cg-body">${side('away')}<span class="cg-at">at</span>${side('home')}</span>
        <span class="cg-go">›</span>
      </button>`;
    };
    const sec = (label, list, byDay) => {
      if (!list.length) return '';
      if (!byDay) return `<div class="cg-lab">${esc(label)}</div>` + list.map(cgRow).join('');
      // A day change has to be visible, or Friday's 5:00 AM reads as today's.
      const days = [...new Set(list.map(kickDay))];
      return days.map((d, i) => `<div class="cg-lab">${esc(i ? d : `${label} · ${d}`)}</div>`
        + list.filter((g) => kickDay(g) === d).map(cgRow).join('')).join('');
    };
    h += `<div class="restbar">
      <div class="rb-h"><b>Rest of week ${S.week}</b><span>${rest.length} game${rest.length === 1 ? '' : 's'}</span></div>
      <p class="rb-n">Your pick is locked in${myGame && myGame.state === 'in' ? ' and playing' : ''} — these are just to follow along.</p>
    </div>
    <div class="cglist">${
      sec('Playing now', rest.filter((g) => g.state === 'in'), false)
      + sec('Final', rest.filter((g) => g.state === 'post'), false)
      + sec('Still to play', rest.filter((g) => g.state === 'pre'), true)}</div>
    <button class="btn wide" id="cg-more" type="button">Show the full matchups</button>`;
  }

  const bye = byeTeams(S.week);
  if (bye && bye.length) {
    h += `<div class="byebar"><b>On bye in week ${S.week}</b><span>${
      esc(bye.map(teamShort).join(' · '))}</span>
      <em>These teams are not playing this week. Skipping them costs you nothing — no loss, and you don't use them up.</em></div>`;
  }

  const usedList = Object.entries(used).sort((a, b) => a[1] - b[1]);
  h += `<details class="usedstrip">
    <summary>Teams you've already used (${usedList.length} of 32)</summary>
    <div class="ub">${usedList.length
      ? usedList.map(([t, w]) => `<span class="uchip"><b>${esc(teamShort(t))}</b> · wk ${w}</span>`).join('')
      : '<span class="note">None yet — every team is still available to you.</span>'}</div>
  </details>`;

  host.innerHTML = h;
}


/* The week-by-week board the family already knows from their old pool:
   one row per player, one column per week, coloured by result. It reads the
   SAME tallyFor() the table does, so the two views can never disagree. */
function seasonGridHTML(rows) {
  const upto = Math.max(S.week, ...S.picks.map((p) => p.week), 1);
  const weeks = Array.from({ length: upto }, (_, i) => i + 1);

  let h = `<div class="grid-wrap"><table class="gr">
    <thead><tr><th class="gnm">Player</th><th></th>${
      weeks.map((w) => `<th>Wk ${w}</th>`).join('')}</tr></thead><tbody>`;

  for (const r of rows) {
    h += `<tr class="${r.p.id === S.me.id ? 'you' : ''}">
      <td class="gnm">${esc(r.p.display_name)}</td>
      <td class="grec">${r.w}-${r.l}${r.t ? `-${r.t}` : ''}</td>`;
    for (const wk of weeks) {
      const row = r.rows[wk - 1];
      if (!row || !row.pick) { h += `<td><span class="gcell none">—</span></td>`; continue; }
      const own = r.p.id === S.me.id;
      // House rule 3 applies here too: another player's unstarted pick is secret.
      if (!own && !pickVisible(row.pick.team, S.games[wk] || [])) {
        h += `<td><span class="gcell p" title="hidden until kickoff">🔒</span></td>`;
        continue;
      }
      const cls = row.status === 'win' ? 'w' : row.status === 'loss' ? 'l'
        : row.status === 'tie' ? 't' : 'p';
      const mar = row.status === 'win' || row.status === 'loss' ? signed(row.margin)
        : row.status === 'tie' ? 'tie' : '·';
      const tip = `${teamShort(row.pick.team)} ${mar}`;
      h += `<td><span class="gcell ${cls}" title="${esc(tip)}">
        <b>${esc(row.pick.team)}</b><i>${esc(mar)}</i></span></td>`;
    }
    h += `</tr>`;
  }
  h += `</tbody></table></div>
    <div class="gr-legend">
      <span><i class="w"></i> won</span><span><i class="l"></i> lost</span>
      <span><i></i> tie / not played</span><span><i class="n"></i> no pick</span>
      <span>🔒 hidden until kickoff</span>
      <span>The number under each team is how much they won or lost by.</span>
    </div>
    <p class="note" style="margin-top:10px">Scroll sideways for later weeks.</p>`;
  return h;
}

/* v94: the current win streak, stacked UNDER the W-L-T the same way the
   ▲▼ arrow sits under the rank — it costs the name column nothing (Jack, 30
   Nov 2026: "do what u rec if it helps with width"). Nothing at all below
   STREAK_MIN: absence says "no run", exactly as a missing arrow says "no
   move". Built only from graded results, which exist only after kickoff, so
   it cannot reveal a hidden pick. */
function streakHTML(rows) {
  const n = streakOf(rows).cur;
  if (n < STREAK_MIN) return '';
  return `<span class="stk" title="${n} wins in a row" aria-label="${n} wins in a row">${STREAK_FLAME}${n}</span>`;
}
const STREAK_FLAME = '<svg viewBox="0 0 13 15" aria-hidden="true" focusable="false"><path d="M6.5 0C7 3 10.5 4.6 10.5 9a4 4 0 0 1-8 0c0-2 1-3 1.6-3.8.2 1.4.9 2.2 1.6 2.4C5.4 5.4 5.3 2.6 6.5 0Z" fill="#d9682a"/><path d="M6.6 7c.4 1.4 1.9 2 1.9 3.6a2 2 0 0 1-4 0c0-1 .6-1.6 1-2 .1.6.4.9.7 1 .2-1 0-1.7.4-2.6Z" fill="#f4b23a"/></svg>';

function renderStandings() {
  const host = $('#s-standings');
  const rows = standings(S.games);
  const games = S.games[S.week] || [];
  // ⚠️ `S.games` (the whole season, week -> games), NOT `games`, which is only
  // THIS week's slate — passing that produced no arrows at all and no error,
  // exactly the kind of silent nothing a test has to catch rather than an eye.
  const trend = trendMap(S.games);
  const trendNote = trend
    ? `▲▼ is how the table moved when week ${trend.baseline} was played.`
    : '';

  const grid = S.stView === 'grid';
  let h = msgHTML() + recapEntryHTML(true) + `<h2 class="hh">Standings</h2>
    <p class="sub">${grid
      ? 'Every pick of the season, week by week.'
      : `Sorted by wins. Points are how much your teams have won or lost by, added up all season — that's the tiebreaker.${
          trendNote ? ` ${trendNote}` : ''}${
          rows.some((r) => streakOf(r.rows).cur >= STREAK_MIN)
            ? ` ${STREAK_FLAME.replace('<svg', '<svg class="stk-key"')} is wins in a row.` : ''}`}</p>
    <div class="vtog">
      <button type="button" data-stview="table" class="${grid ? '' : 'on'}">Table</button>
      <button type="button" data-stview="grid" class="${grid ? 'on' : ''}">Week by week</button>
    </div>`;

  if (grid) {
    h += seasonGridHTML(rows);
    // The current week is the one people care about; without this the grid
    // opens on week 1 and the live column is off the right edge.
    requestAnimationFrame(() => {
      const w = $('#s-standings .grid-wrap');
      if (w) w.scrollLeft = w.scrollWidth;
    });
  } else {

  h += `<div class="card" style="padding:6px 16px"><table class="st">
    <thead><tr><th>#</th><th>Name</th><th>W-L-T</th><th>Points</th></tr></thead><tbody>`;
  for (const r of rows) {
    const cls = r.pts > 0 ? 'p' : r.pts < 0 ? 'n' : '';
    // Stacked under the rank rather than given a column of its own: the names
    // only just fit, and a "Teams left"-shaped column is what crowded them.
    const mv = trend ? trend.get(r.p.id) : null;
    // ⚠️ Nothing at all when nobody moved. A dash under every rank read as a
    // stray mark — or worse, as a minus sign attached to the number — and
    // mid-week that is EVERY row. Absence is the cleaner way to say "no
    // change", and the note above the table already explains the arrows.
    const arrow = !mv ? ''
      : mv > 0 ? `<span class="tr up" title="Up ${mv} since last week">▲${mv}</span>`
      : `<span class="tr dn" title="Down ${-mv} since last week">▼${-mv}</span>`;
    /* The rank is a badge and the points are a plate — the same gold, green
       and red fills the pick card uses, so a result reads identically
       wherever it appears. Leading the table is the gold state, which is why
       rank 1 wears the metal and nobody else does. */
    h += `<tr class="${r.p.id === S.me.id ? 'you' : ''}">
      <td><span class="rk${r.rank === 1 ? ' lead' : ''}">${r.rank}</span>${arrow}</td>
      <td class="nm">${esc(r.p.display_name)}</td>
      <td>${r.w}-${r.l}${r.t ? `-${r.t}` : ''}${streakHTML(r.rows)}</td>
      <td class="pts"><span class="ptv ${cls}">${signed(r.pts)}</span></td>
    </tr>`;
  }
  h += `</tbody></table></div>`;
  }

  /* The commissioner's share card. ⚠️ ADMIN ONLY, and gated the same way the
     Admin tab is — a relative must never see it, because it is his thing to
     send, not a control on the family's screen. Asserted, not assumed. */
  if (S.me && S.me.is_admin) {
    h += `<div class="sharecard">
      <button type="button" id="st-share" class="btn wide">📤 Share the standings</button>
      <p class="note">A one-page image of the top 5 and last week's standout — for the family group chat.</p>
    </div>`;
  }

  // Who still owes a pick this week — this is the commissioner's chase list.
  // v91: a quiet member is left out silently. No label, ever: it is the
  // commissioner's private choice and must never be printed.
  const missing = S.players.filter((p) => !isQuiet(p) && !pickIn(p.id, S.week));
  if (missing.length) {
    h += `<div class="card waiting"><b>Still to pick for week ${S.week}:</b> ${
      esc(missing.map((p) => p.display_name).join(', '))}</div>`;
  } else if (S.players.length) {
    h += `<div class="card waiting">Everybody has picked for week ${S.week}. 🎉</div>`;
  }

  h += `<h2 class="hh rule">Week ${S.week} picks</h2>
    <p class="sub">A pick stays secret until that team's game kicks off.</p>`
    + weekNavHTML(S.week) + `
    <div class="card"><div class="wk-picks">`;
  for (const p of S.players) {
    const pk = pickIn(p.id, S.week);
    // v92: a quiet member with no pick this week is simply not listed — no
    // "no pick yet" row, no label. A week they picked in still shows them.
    if (!pk && isQuiet(p)) continue;
    let team = '<span class="wp-hidden">no pick yet</span>', res = '', rc = '';
    if (pk) {
      const own = p.id === S.me.id;
      if (own || pickVisible(pk.team, games)) {
        team = `<span class="wp-team">${esc(teamShort(pk.team))}</span>`;
        const g = gradePick(pk.team, games);
        if (g.status === 'win')  { res = signed(g.margin); rc = 'w'; }
        if (g.status === 'loss') { res = signed(g.margin); rc = 'l'; }
        if (g.status === 'tie')  { res = 'tie'; rc = 't'; }
        if (own && !pickVisible(pk.team, games)) team += ' <span class="wp-hidden">only you see this</span>';
      } else {
        team = '<span class="wp-hidden">🔒 hidden until kickoff</span>';
      }
    }
    h += `<div class="wp-row"><span class="wp-nm">${esc(p.display_name)}</span>${team}<span class="wp-res ${rc}">${esc(res)}</span></div>`;
  }
  h += `</div></div>`;
  host.innerHTML = h;
}

function renderHistory() {
  const host = $('#s-history');
  const t = tallyFor(S.me.id, S.games);
  let h = msgHTML() + `<h2 class="hh">${esc(S.me.display_name)}</h2>
    <p class="sub">Every week you've picked, and how your points added up.</p>`;

  h += `<div class="tot">
    <div><div class="k">Record</div><div class="v">${t.w}-${t.l}${t.t ? `-${t.t}` : ''}</div></div>
    <div><div class="k">Points</div><div class="v" style="color:${t.pts > 0 ? 'var(--pos)' : t.pts < 0 ? 'var(--neg)' : 'inherit'}">${signed(t.pts)}</div></div>
    <div><div class="k">Teams left</div><div class="v">${32 - t.used}</div></div>
  </div>`;

  const shown = t.rows.filter((r) => r.pick || r.week <= S.week);
  h += `<div class="card">`;
  for (const r of shown) {
    if (!r.pick) {
      h += `<div class="hrow miss"><span class="h-wk">WK ${r.week}</span>
        <span class="h-team">no pick — 0 points, no team used</span><span></span><span></span></div>`;
      continue;
    }
    const cls = r.status === 'win' ? 'w' : r.status === 'loss' ? 'l' : r.status === 'tie' ? 't' : '';
    const mar = r.status === 'pending' ? '—'
      : r.status === 'nogame' ? '⚠️'
      : r.status === 'tie' ? 'tie' : signed(r.margin);
    const line = r.status === 'pending'
      ? (r.opp ? `vs ${teamShort(r.opp)} · ${kickWhen(r.game)}` : 'not played yet')
      : r.status === 'nogame' ? 'game results are unavailable right now — your pick is still saved'
      : r.opp ? `vs ${teamShort(r.opp)} · ${r.mine}-${r.them}` : '';
    h += `<div class="hrow">
      <span class="h-wk">WK ${r.week}</span>
      <span><span class="h-team">${esc(teamShort(r.pick.team))}</span><span class="h-opp">${esc(line)}</span></span>
      <span class="h-mar ${cls}">${esc(mar)}</span>
      <span class="h-run">${r.status === 'pending' || r.status === 'nogame' ? '' : signed(r.running)}</span>
    </div>`;
  }
  h += `</div>`;

  const used = Object.entries(usedTeams(S.me.id, null)).sort((a, b) => a[1] - b[1]);
  h += `<h2 class="hh rule">Teams you've used</h2>
    <div class="card"><div class="ub" style="border:0;padding:0;background:none;display:flex;flex-wrap:wrap;gap:8px">${
      used.length ? used.map(([tm, w]) => `<span class="uchip"><b>${esc(teamShort(tm))}</b> · wk ${w}</span>`).join('')
                  : '<span class="note">None yet.</span>'}</div></div>`;
  /* ⚠️ LAST on the screen, not first. It sat directly under the heading —
     which is where it belongs by meaning, and the wrong place by use: a
     control somebody touches once ever was pushing the record, the points
     and every week's pick down the page on every single visit. Same mistake
     the Admin setup panel had, and the same fix. */
  /* People change what they are called — "Nana" on the list but "Grandma" to
     half the family, or a name typed in a hurry on a phone keyboard.
     ⚠️ Unlike "Not Nana?" (release_me, which refuses once picks exist) this
     stays available ALL SEASON, because it takes nothing away from anybody:
     same row, same id, same picks, same token. There is nothing for the
     commissioner to adjudicate, so there is no reason to involve him.
     ⚠️ It lives HERE and not on the Pick screen. That screen has one job. */
  h += `<details class="usedstrip renamefold" ${S.renameOpen ? 'open' : ''}>
    <summary>Change my name</summary>
    <div class="ub" style="display:block">
      <p class="note" style="margin:0 0 10px">Everyone will see the new name straight away — in the standings, the grid and your picks. Nothing else changes: your picks are kept and your link keeps working.</p>
      <label class="fld"><span>What should we call you?</span><input maxlength="28" id="rn-name" type="text" autocomplete="name" value="${esc(S.renameOpen && S.renameTried != null ? S.renameTried : S.me.display_name)}"></label>
      <button class="btn pri wide" id="rn-go">Save my new name</button>
    </div>
  </details>`;

  host.innerHTML = h;
}

/* ---- admin ------------------------------------------------------------ */

/* True only when picks actually travel between devices. */
const isShared = () => S.store && S.store.kind === 'cloud';

/* Running from a Home Screen icon rather than a Safari tab. iOS sets
   navigator.standalone; everything else answers the media query. It changes
   only what we SAY — an icon has its own storage, so "open it in Safari" is
   real advice there and nonsense in a tab. */
function isStandalone() {
  try {
    return navigator.standalone === true
      || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  } catch (e) { return false; }
}

/* 🚨 "Is a real league configured" is NOT the same question as "are we talking
   to it right now", and conflating the two made the Admin screen lie.
   Since v46 demo mode forces LocalStore whatever is configured, so with the
   league LIVE the commissioner opening Admin in the demo was met with a red
   "⚠️ Not shared yet — do not send links · connect a free Supabase project
   below" — which is false about his actual league, and invites him to paste
   config into a box that only ever configures his own phone.
   That is the third time this app has blamed the wrong thing: v46 told a dead
   browser store to check its signal, and v50 told a phone stuck in demo that
   the league had never been switched on. The cause has to be named, so the
   two states get two predicates. */
const leagueConfigured = () => {
  const cfg = jGet('survivor:sb', null);
  return !!((cfg && cfg.url && cfg.key) || (SUPABASE_URL && SUPABASE_KEY));
};

/* Guard on anything that hands a link to another human. */
function linkWarnOK(what) {
  if (isShared()) return true;
  return confirm(
    `This league is NOT connected to a shared database yet.\n\n` +
    `${what} will not work for anyone else — they would open an empty app on ` +
    `their own phone, and their picks would never reach you.\n\n` +
    `Connect Supabase first (Admin \u2192 Shared database).\n\nCopy anyway, just to test?`
  );
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
  try {
    const ta = el('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:0;top:0;opacity:0;font-size:16px';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove(); return ok;
  } catch (e) { return false; }
}

function pctStr(x) { return x == null ? '—' : `${Math.round(x * 100)}%`; }

function renderStats() {
  const heldFocus = designFocus();
  const host = $('#s-stats');
  let h = msgHTML() + `<h2 class="hh">Stats</h2>
    <p class="sub">The deeper read. None of it changes how the league is scored.</p>`;

  // ---- who's had the best weeks ----
  const wins = weeklyWinners(true);
  h += `<h2 class="hh rule">Week winners</h2>
    <p class="sub">Best result each week. Leaders are provisional until every game is final.</p>
    <div class="card">`;
  if (!wins.length) h += `<p class="note">No completed weeks yet.</p>`;
  /* ⚠️ The week and the PERSON swapped classes here. `.wp-team` is condensed
     uppercase because everywhere else it holds a team; this row is the one
     place it held a human being, and "GRANDPA JOE" in condensed caps is not
     how anybody's name should be set. The week takes the gold tag instead. */
  /* ⚠️ EVERY winner is named, not just the first one the loop happened to
     meet (v70). The usual shape is several people on the same blowout, so the
     row lists the names and states the team ONCE. When the top margin was
     shared by different TEAMS, naming one of them would be wrong and naming
     none would lose the fixture, so each name carries its own and the plate
     holds the margin alone. */
  else h += wins.map((w) => {
    const teams = winnerTeams(w);
    const names = w.winners
      .map((x) => esc(x.p.display_name) + (teams.length > 1 ? ` (${esc(teamShort(x.team))})` : ''))
      .join(', ');
    const res = teams.length === 1
      ? `${esc(teamShort(teams[0]))} ${signed(w.margin)}` : signed(w.margin);
    return `<div class="wp-row">
      <span class="wk-tag">Wk ${w.week}</span>
      <span class="wp-nm">${w.complete ? '' : 'Leading so far: '}${names}</span>
      <span class="wp-res w">${res}</span>
    </div>`;
  }).join('');
  h += `</div>`;

  // ---- with the crowd, or against it ----
  const cw = crowdStats();
  h += `<h2 class="hh rule">With the crowd, or against it</h2>
    <p class="sub">See each completed week's most popular teams and their results.</p>
    <div class="card cw-summary">
      <h3>Most-picked teams' record</h3>
      <strong class="cw-score">${cw.crowdW} ${cw.crowdW === 1 ? 'win' : 'wins'} · ${cw.crowdL} ${cw.crowdL === 1 ? 'loss' : 'losses'}${cw.crowdT ? ` · ${cw.crowdT} ${cw.crowdT === 1 ? 'tie' : 'ties'}` : ''}</strong>
      <p>Includes teams tied for the most picks. Each team counts once per completed week.</p>
    </div>
    <div class="card cw-weeks"><h3>Who the family picked</h3>`;
  if (!cw.weeks.length) h += `<p class="note">No completed weeks to show yet.</p>`;
  for (const w of cw.weeks) {
    h += `<div class="cw-week"><span class="cw-wk">Week ${w.wk}</span>`;
    if (!w.favorites.length) h += `<p>No visible picks this week.</p>`;
    else {
      if (w.favorites.length > 1) h += `<p class="cw-tied">Tied for most picks</p>`;
      for (const f of w.favorites) h += `<div class="cw-team-row">
        <div><strong>${esc(teamShort(f.team))}</strong><span>${f.n} ${f.n === 1 ? 'person' : 'people'} picked this team</span></div>
        <span class="cw-result ${f.status}">${f.status === 'win' ? 'Won' : f.status === 'loss' ? 'Lost' : 'Tied'}</span>
      </div>`;
    }
    h += `</div>`;
  }
  h += `</div>`;

  // ---- per player ----
  /* ⚠️ Early in the season no team has played enough for a strength to mean
     anything (v71), so the headline is "—" for everybody and the copy has to
     say why rather than leave a column of dashes explaining itself. */
  const rows = S.players.map((p) => ({ p, s: statsFor(p.id) }))
    .sort((x, y) => (y.s.bench ?? -1) - (x.s.bench ?? -1)
      || (y.s.t.w - x.s.t.w) || (y.s.t.pts - x.s.t.pts)
      || x.p.display_name.localeCompare(y.p.display_name));
  const anyRated = rows.some((r) => r.s.bench != null);
  h += `<h2 class="hh rule">Everyone</h2>
    <p class="sub">${anyRated
      ? `The big number is how strong each person's <b>unused teams</b> are — you can never pick a team twice, so that is what they have left to play with. Higher is better. Tap anyone for more.`
      : `The big number will be how strong each person's <b>unused teams</b> are. No team has played enough games yet to say how good it is, so it fills in once the season is a few weeks old. Tap anyone for more.`}</p>
    <div class="card">`;
  for (const { p, s: st } of rows) {
    h += `<button class="statrow" data-pstat="${p.id}">
      <span class="sr-nm">${esc(p.display_name)}${p.id === S.me.id ? ' (you)' : ''}</span>
      <span class="sr-v">${st.bench == null ? '—' : pctStr(st.bench)}</span>
      <span class="sr-k">${st.teamsLeft} teams left${st.benchTop.length ? ` · best: ${esc(teamShort(st.benchTop[0]))}` : ''}</span>
      <span class="sr-go">›</span>
    </button>`;
  }
  h += `</div>`;

  // ---- team popularity ----
  const pop = teamPopularity();
  h += `<h2 class="hh rule">Most-picked teams</h2>
    <p class="sub">Most leaned on this season. Only counts games that have kicked off, so nothing upcoming is revealed.</p>
    <div class="card">`;
  if (!pop.length) h += `<p class="note">Nothing to count yet.</p>`;
  else {
    const max = pop[0][1];
    h += pop.slice(0, 10).map(([t, n]) => `<div class="popr">
      <span class="pop-t">${esc(teamShort(t))}</span>
      <span class="pop-bar"><i style="width:${Math.round((n / max) * 100)}%"></i></span>
      <span class="pop-n">${n}</span>
    </div>`).join('');
  }
  h += `</div>`;
  host.innerHTML = h;
  applyStatsDesign(host);
  restoreDesignFocus(heldFocus);
}

/* One player's full numbers. Compact rows with a SHORT footnote under each —
   enough to know what a number means, not a lecture. Anyone who wants the
   full definitions opens the accordion at the bottom. */
function statRow(label, value, foot, tone) {
  const col = tone === 'pos' ? 'var(--pos)' : tone === 'neg' ? 'var(--neg)' : '';
  return `<tr><td>${esc(label)}</td><td${col ? ` style="color:${col}"` : ''}>${value}${
    foot ? `<span class="st-n">${esc(foot)}</span>` : ''}</td></tr>`;
}

function openPlayerStats(playerId) {
  const p = S.players.find((x) => x.id === playerId);
  if (!p) return;
  const st = statsFor(playerId);
  const con = contrarianFor(playerId);
  const you = p.id === S.me.id;
  const yr = you ? 'your' : 'their';
  const alreadyOpen = !$('#sheet').hidden;

  let h = `<div class="sh-head"><div class="sh-title">${esc(p.display_name)}</div>
    <div class="sh-when">${st.t.w}-${st.t.l}${st.t.t ? `-${st.t.t}` : ''} · ${signed(st.t.pts)} points</div></div>`;

  h += `<h3 class="sh-h">Teams still in hand</h3><table class="sh-t"><tbody>
    ${statRow('How strong', st.bench == null ? '—' : pctStr(st.bench),
      st.bench == null ? 'no team has played enough yet' : 'how often unused teams win')}
    ${statRow('How many', String(st.teamsLeft), you
      ? 'of 32; saved upcoming picks count as used'
      : 'of 32; hidden future picks are excluded')}
    ${statRow('Best left', st.benchTop.length ? st.benchTop.map(teamShort).map(esc).join(' · ') : '—',
      st.benchTop.length ? 'strongest teams not yet used'
        : `needs ${RATING_MIN_G} games played to say`)}
  </tbody></table>`;

  // Same completed, priced sample as statsFor's expected and actual wins.
  // A future pick, an unfinished game, and a finished game without odds
  // each contribute nothing to either comparison or the weekly list.
  const priced = st.t.rows.filter((r) => r.pick && ['win', 'loss', 'tie'].includes(r.status))
    .map((r) => ({ r, info: pickProbInfo(r.pick.team, r.week) }))
    .filter(({ info }) => info.probability != null);
  const coverage = st.graded ? `Based on ${st.xwN} of ${st.graded} completed picks.` : 'No completed picks yet.';
  const difference = st.xwN ? Number(st.luck.toFixed(1)) : null;
  h += `<h3 class="sh-h">Pick strength</h3>
    <div class="pick-strength">
      <div class="ps-head"><span>Average win chance</span><strong>${st.xwN ? `${st.xwSpread ? '~' : ''}${pctStr(st.xw / st.xwN)}` : 'Unknown'}</strong></div>
      ${st.xwN ? `<div class="ps-track" role="img" aria-label="${st.xwSpread ? 'Approximate ' : ''}average predicted win chance: ${Math.round(st.xw / st.xwN * 100)} percent"><i style="width:${Math.round(st.xw / st.xwN * 100)}%"></i></div>` : ''}
      <p class="ps-sub">How likely ${you ? 'your' : 'their'} chosen teams were to win, based on available odds.</p>
      ${priced.length ? `<div class="ps-weeks">${priced.map(({ r, info }) => `<div class="ps-week">
        <span>Week ${r.week} · ${esc(teamShort(r.pick.team))} · ${info.basis === 'spread' ? '~' : ''}${pctStr(info.probability)} chance</span>
        <strong class="${r.status}">${r.status === 'win' ? 'Won' : r.status === 'loss' ? 'Lost' : 'Tied'}</strong>
      </div>`).join('')}</div>` : '<p class="ps-empty">No completed picks with usable odds yet.</p>'}
    </div>`;

  h += `<h3 class="sh-h">Results vs expectations</h3>
    <div class="pick-strength">
      <div class="ps-compare"><div>Expected wins<strong>${st.xwN ? st.xw.toFixed(1) : '—'}</strong></div>
        <div>Actual wins<strong>${st.xwN ? st.xwWins : '—'}</strong></div></div>
      ${st.xwN ? `<p class="ps-result ${difference > 0 ? 'up' : difference < 0 ? 'down' : 'level'}">${difference === 0 ? 'In line with expectation' : `${difference > 0 ? '+' : ''}${difference.toFixed(1)} wins ${difference > 0 ? 'above' : 'below'} expectation`}</p>`
        : '<p class="ps-result level">Not enough odds yet.</p>'}
      <p class="ps-sub">Expected wins add each listed chance. Actual wins count only those same completed picks; a tied game is not a win.</p>
      <details class="ps-how"><summary>How is this calculated?</summary>
        <p>${coverage} ${st.graded - st.xwN ? `${st.graded - st.xwN} without usable odds ${st.graded - st.xwN === 1 ? 'is' : 'are'} omitted.` : ''} The average divides the expected wins by ${st.xwN || 'the number of'} priced picks.</p>
        <p>Completed games use ESPN's closing line when available, otherwise a pregame quote saved on this device. A ~ marks a rough spread estimate${st.xwSpread ? ` (${st.xwSpread} of ${st.xwN} picks)` : ''}. These may differ from the odds when the pick was made.</p>
      </details>
    </div>
    <p class="note ps-note">${coverage} ${st.graded - st.xwN ? `${st.graded - st.xwN} without usable odds omitted. ` : ''}A small sample is not a verdict on skill or luck.</p>`;

  h += `<h3 class="sh-h">Style</h3><table class="sh-t"><tbody>
    ${statRow('Picked differently', con ? pctStr(con.score) : '—',
      con ? `other visible pickers on different teams · ${con.weeks} weeks` : 'not enough public picks yet')}
  </tbody></table>`;

  h += `<h3 class="sh-h">Form</h3><table class="sh-t"><tbody>
    ${statRow('Current run', st.streak ? `${st.streak} in a row` : 'none', 'a missed week does not break it')}
    ${statRow('Best run', st.best ? `${st.best} in a row` : '—', 'longest of the season')}
    ${statRow('Average win by', st.avgWin == null ? '—' : `+${st.avgWin.toFixed(1)}`,
      'margin is the tiebreaker', st.avgWin == null ? '' : 'pos')}
    ${statRow('Average loss by', st.avgLoss == null ? '—' : st.avgLoss.toFixed(1),
      'narrow losses cost far less', st.avgLoss == null ? '' : 'neg')}
    ${statRow('Biggest win', st.blowout ? `${esc(teamShort(st.blowout.pick.team))} ${signed(st.blowout.margin)}` : '—',
      st.blowout ? `week ${st.blowout.week}` : '', st.blowout ? 'pos' : '')}
    ${statRow('Worst beat', st.beat ? `${esc(teamShort(st.beat.pick.team))} ${signed(st.beat.margin)}` : '—',
      st.beat ? `week ${st.beat.week}` : '', st.beat ? 'neg' : '')}
  </tbody></table>`;

  // The long version, folded away for anyone who actually wants it.
  h += `<details class="usedstrip statwhat">
    <summary>What do these mean?</summary>
    <div class="ub" style="display:block">
      <p><b>How strong.</b> You can never pick a team twice, so the teams you have not spent are your ammunition. This is how often those teams win — higher means the good ones are still available. A team that has played fewer than ${RATING_MIN_G} games is left out of it altogether, and the rest are steadied early on, so one upset cannot make a team look unbeatable.</p>
      <p><b>Picked differently.</b> The average share of other people whose visible picks were on different teams in weeks you both picked. 100% means none of them picked your team in those weeks.</p>
      <p><b>Average win / loss by.</b> Margin is the standings tiebreaker, so comfortable wins and narrow losses both help.</p>
    </div>
  </details>`;

  $('#sheet-body').innerHTML = h;
  S.sheet = `stats:${playerId}`;
  setSheetLabel(`${p.display_name} — the numbers`);
  $('#sheet').hidden = false;
  if (!alreadyOpen) {
    pinBody();
    $('#sheet-close').focus({ preventScroll: true });
  }
  if (!S.demo) void recoverHistoricalOdds();
}

/* 🚨 IS THE DATABASE UP TO DATE WITH THE APP? (v66)
   schema.sql lives in the repo and is pasted into Supabase by hand, ONCE — so
   every release that adds a function ships an app that calls something the
   database has not got. v65 did exactly that: the first tap on "Clear my
   pick" put a PostgREST error on the owner's screen, and it would have been
   a relative's. The test suite cannot see this (it never reaches Supabase)
   and neither could the commissioner, until now: Admin asks PostgREST for
   its function list and names anything the app needs that is not there.
   ⚠️ Once per page load, and only in cloud mode. "Could not check" is its own
   state — a probe that fails must never read as "all good". */
function schemaCheckHTML() {
  const c = S.schemaCheck;
  if (!c) { checkSchema(); return `<p class="note" id="ad-schema" style="margin:8px 0 0">Checking the database has every function this app needs…</p>`; }
  if (c.state === 'checking') return `<p class="note" id="ad-schema" style="margin:8px 0 0">Checking the database has every function this app needs…</p>`;
  if (c.state === 'ok') {
    return `<div class="note" id="ad-schema" style="margin:8px 0 0"><p>✅ Core database up to date — all ${c.n} functions required for the existing league are installed.</p>${S.leagueHealth?.version >= 2 ? `<p>Server protection version ${S.leagueHealth.version}. Last recovery copy: ${esc(S.leagueHealth.last_backup || 'not available')}.</p>` : '<p>The additional server protection upgrade has not been enabled. Existing member links and pick rules remain in place.</p>'}</div>`;
  }
  if (c.state === 'missing') {
    return `<div class="warnbox" id="ad-schema" style="margin-top:10px">
      <b>⚠️ Your database is missing: ${c.missing.map(esc).join(', ')}</b>
      <p>This version of the app calls ${c.missing.length === 1 ? 'a function' : 'functions'} the league database has not got yet, so that part of the app <b>will fail for everybody</b> until it is added. Nothing is lost.</p>
      <p><b>Fix:</b> open <b>schema.sql</b> from the repo, paste the whole file into the Supabase SQL editor and Run. It is safe to run again — every statement is create-or-replace.</p>
      <button class="btn sm" id="ad-schema-again" type="button">Check again</button>
    </div>`;
  }
  return `<p class="note" id="ad-schema" style="margin:8px 0 0">⚠️ Could not check the database's functions just now (${esc(c.why || 'no answer')}). <button class="btn sm" id="ad-schema-again" type="button" style="margin-top:6px">Check again</button></p>`;
}
async function checkSchema() {
  if (S.store.kind !== 'cloud') return;
  S.schemaCheck = { state: 'checking' };
  try {
    const have = await S.store.rpcNames();
    if (!have) S.schemaCheck = { state: 'unknown', why: 'the function list did not come back' };
    else {
      const missing = LEAGUE_RPCS.filter((f) => !have.includes(f));
      S.schemaCheck = missing.length ? { state: 'missing', missing } : { state: 'ok', n: LEAGUE_RPCS.length };
      S.store.capabilities = new Set(have);
      if (have.includes('league_health')) S.leagueHealth = await S.store.health(S.me.token);
    }
  } catch (e) {
    S.schemaCheck = { state: 'unknown', why: String((e && e.message) || e) };
  }
  // Repaint only the line, not the screen — a full render() would fold every
  // <details> the commissioner has open (see v52/v60).
  const el = $('#ad-schema');
  if (el && S.screen === 'admin') el.outerHTML = schemaCheckHTML();
}

/* Commissioner-only snapshot. Count members, not rows, and always use the
   live week even when the commissioner has browsed an older Pick week. */
function adminReadiness() {
  const week = S.liveWeek || S.week;
  const players = S.players.filter((p) => !p.archived && !isQuiet(p));   // v91: quiet = not chased
  const picked = new Set(S.picks.filter((p) => p.week === week && p.team).map((p) => p.player_id));
  const missing = players.filter((p) => !picked.has(p.id));
  return { week, players, missing, saved: players.length - missing.length };
}
function adminReadinessHTML() {
  const { week, players, missing, saved } = adminReadiness();
  return `<section id="ad-readiness" aria-label="This week's picks">
    <div class="card ad-readiness-card">
      <p class="ad-eyebrow">${S.demo ? 'Demo season · ' : ''}Week ${week}</p>
      <h3 class="ad-count"><strong>${saved} of ${players.length}</strong> picks saved</h3>
      <progress value="${saved}" max="${players.length || 1}" aria-label="${saved} of ${players.length} members have a Week ${week} pick"></progress>
      <p class="ad-status">${!players.length ? 'Add family members below to get started.' : missing.length ? `${missing.length} still to pick. Each game has its own deadline.` : 'Everyone has a pick saved for this week.'}</p>
      <button class="btn pri wide" id="ad-reminder" type="button">Copy this week's reminder</button>
      <button class="btn wide" id="ad-refresh" type="button">Refresh pick status</button>
      <p class="note ad-refresh-note" role="status">${S.adminRefreshError ? 'Could not refresh. Showing the last available picks; try again.' : S.adminCheckedAt ? `Checked ${esc(S.adminCheckedAt)}.` : 'Refresh to check for new picks.'}</p>
    </div>
    ${missing.length ? `<details class="usedstrip" id="ad-missing">
      <summary>Still to pick (${missing.length})</summary>
      <div class="ub ad-missing-list">${missing.map((p) => `<div class="ad-missing-row">
        <span>${esc(p.display_name)}${p.claimed ? '' : '<small>On sign-in list</small>'}</span>
        <button class="btn" type="button" data-admin-pick="${p.id}" aria-label="Enter a pick for ${esc(p.display_name)}">Enter pick</button>
      </div>`).join('')}</div>
    </details>` : ''}
  </section>`;
}
function repaintAdminReadiness() {
  const el = $('#ad-readiness');
  if (!el || S.screen !== 'admin' || !S.me?.is_admin) return;
  const open = $('#ad-missing')?.open;
  const focused = el.contains(document.activeElement) ? document.activeElement.id : null;
  el.outerHTML = adminReadinessHTML();
  if (open && $('#ad-missing')) $('#ad-missing').open = true;
  if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
}

function adminFamilyRowsHTML() {
  return S.players.map((p) => `<details class="plrow" data-player-row="${p.id}">
    <summary><span class="pn">${esc(p.display_name)}${p.is_admin ? ' 👑' : ''}${p.archived ? ' · archived' : ''}${
      !p.claimed && !p.archived ? '<small class="pn-wait">On sign-in list</small>' : ''}</span></summary>
    <div class="plrow-acts">
      ${p.archived ? '' : p.claimed
        ? `<button class="btn sm" data-unclaim="${p.id}" title="Put this name back on the sign-in list">Put back on list</button>`
        : `<button class="btn sm" data-hide-name="${p.id}">Remove from sign-in list</button>`}
      <button class="btn sm" data-view="${p.id}">View as</button>
      ${(p.id === S.me.id || (p.is_admin && S.players.filter((x) => x.is_admin).length <= 1))
        ? '' : S.store.capabilities?.has('admin_archive_player') ? `<button class="btn sm" data-archive="${p.id}" data-archived="${p.archived ? '0' : '1'}">${p.archived ? 'Restore' : 'Archive'} ${esc(p.display_name)}</button>` : ''}
    </div>
  </details>`).join('') || '<p class="note">Nobody yet. Add yourself first — the first person added becomes the commissioner.</p>';
}
function nameListCountText() {
  const n = S.players.filter((p) => !p.claimed && !p.archived).length;
  return `${n} ${n === 1 ? 'name available' : 'names available'} on the sign-in list.`;
}
function repaintAdminFamily() {
  const el = $('#ad-family-list');
  if (!el || S.screen !== 'admin' || !S.me?.is_admin) return;
  const open = new Set([...el.querySelectorAll('details[open]')].map((x) => x.dataset.playerRow));
  const focusedRow = el.contains(document.activeElement) ? document.activeElement.closest('[data-player-row]')?.dataset.playerRow : null;
  if (focusedRow) S.nameListFocusRow = focusedRow;
  el.innerHTML = adminFamilyRowsHTML();
  for (const row of el.querySelectorAll('details')) if (open.has(row.dataset.playerRow)) row.open = true;
  for (const button of el.querySelectorAll('[data-unclaim], [data-hide-name]')) button.disabled = !!S.nameListBusy;
  const refresh = $('#ad-names-refresh');
  if (refresh) refresh.disabled = !!S.nameListBusy;
  const status = $('#ad-name-list-status');
  if (status) {
    status.textContent = S.nameListMessage || '';
    status.hidden = !S.nameListMessage;
  }
  const count = $('#ad-name-list-count');
  if (count) count.textContent = nameListCountText();
  if (!S.nameListBusy) {
    const id = S.nameListFocusRow;
    if (id && (focusedRow || document.activeElement === document.body)) {
      el.querySelector(`[data-player-row="${id}"] [data-unclaim], [data-player-row="${id}"] [data-hide-name]`)?.focus({ preventScroll: true });
    }
    S.nameListFocusRow = null;
  }
}
async function refreshAdminNames() {
  const players = await S.store.listPlayers();
  if (!Array.isArray(players)) throw new Error('The name list did not load. Try refreshing it again.');
  S.players = players;
}

function renderAdmin() {
  const host = $('#s-admin');
  if (!S.me?.is_admin) { host.innerHTML = ''; return; }
  const cloud = S.store.kind === 'cloud';
  /* THREE states, not two. "Demo, and the real league is fine" is a different
     thing from "no league exists yet", and saying the second when the first is
     true is the misdiagnosis leagueConfigured() exists to prevent. */
  const connectionStatus = cloud
    ? `<div class="card"><b>☁️ Shared league — connected</b>
        <p class="note" style="margin:6px 0 0">Picks are saved to your Supabase project. Everyone in the family reads and writes the same league, and standings update for all of them.</p>
        ${schemaCheckHTML()}</div>`
    : leagueConfigured()
    ? `<div class="card"><b>🧪 You're in the demo season</b>
        <p class="note" style="margin:6px 0 0">The real league <b>is</b> connected and untouched — you just are not looking at it. Everything on this screen while the demo is on describes a made-up season saved on this phone alone, so nothing here can reach the family.</p>
        <button class="btn pri wide" id="ad-demo-off" type="button" style="margin-top:10px">Leave demo mode and open the real league</button>
      </div>`
    : `<div class="warnbox">
        <b>⚠️ Not shared yet — do not send links</b>
        <p>Picks are saved <b>in this browser only</b>. If you send someone a link right now they will open an empty app on their own phone, make picks nobody can see, and none of it will reach you.</p>
        <p>Connect a free Supabase project below and this becomes a real league. Everything you have built so far keeps working — only where the picks live changes.</p>
      </div>`;

  let h = msgHTML() + `<h2 class="hh">Commissioner</h2>`;
  if (!cloud && !leagueConfigured()) h += connectionStatus;
  h += adminReadinessHTML();
  h += `<h2 class="hh">Help a family member</h2>
    <div class="card">
      <label class="fld"><span>View the app as</span><select id="ad-view-who">${
        S.players.filter((p) => !p.archived && p.id !== S.me.id).map((p) => `<option value="${p.id}">${esc(p.display_name)}</option>`).join('')}</select></label>
      <button class="btn wide" id="ad-view-member" type="button" ${S.players.some((p) => !p.archived && p.id !== S.me.id) ? '' : 'disabled'}>View as this member</button>
      <p class="note">See their screen to help them. Back to my account brings you home.</p>
    </div>`;

  // --- enter a pick on someone's behalf ---
  h += `<h2 class="hh">Enter a pick for someone</h2>
    <p class="sub">For when Nana texts you her pick instead of tapping it.</p>
    <div class="card" id="ad-proxy">
      <label class="fld"><span>Who</span><select id="ap-who">${
        S.players.map((p) => `<option value="${p.id}" ${p.id === S.apWho ? 'selected' : ''}>${esc(p.display_name)}</option>`).join('')}</select></label>
      <label class="fld"><span>Week</span><select id="ap-week">${
        Array.from({ length: LAST_WEEK }, (_, i) => i + 1)
          .map((w) => `<option value="${w}" ${w === S.apWeek ? 'selected' : ''}>Week ${w}</option>`).join('')}</select></label>
      <label class="fld"><span>Team</span><select id="ap-team">${adminTeamOptions()}</select></label>
      <p class="note">${adminTeamNote()}</p>
      <button class="btn pri wide" id="ap-save">Save that pick</button>
    </div>`;

  h += `<h2 class="hh">Family (${S.players.length})</h2>
    <p class="sub">Choose which names appear on the sign-in list. Removing a name from that list keeps their account, saved login and picks.</p>
    <button class="btn sm" id="ad-names-refresh" type="button">Refresh sign-in list</button>
    <p class="note" id="ad-name-list-status" role="status" ${S.nameListMessage ? '' : 'hidden'}>${esc(S.nameListMessage || '')}</p>
    <details class="usedstrip">
      <summary>What do these buttons do?</summary>
      <div class="ub" style="display:block">
        <p><b>Put back on list</b> — makes their name tappable on the join screen again. Two reasons you'd use it: somebody tapped the <em>wrong</em> name, or somebody got a new phone and needs to sign in on it. Their picks are kept either way, and a phone they are already signed in on keeps working.</p>
        <p><b>Remove from sign-in list</b> — hides their name from the tap-to-sign-in list. Their existing link, saved login and picks keep working. You can put the name back whenever you want. This does not block name-based recovery.</p>
        <p><b>View as</b> — see the app exactly as they see it, to help over the phone. A bar across the top brings you back to your own account.</p>
        <p><b>Archive</b> — pauses an entry while keeping every pick and its place in the season history. Restore brings it back. Permanent deletion is not offered.</p>
      </div>
    </details>
    <div class="card" id="ad-family-list">${adminFamilyRowsHTML()}</div>
    <div class="card">
      <label class="fld"><span>Add somebody</span><input maxlength="28" id="ad-name" type="text" placeholder="Type your name" autocomplete="off"></label>
      <button class="btn pri wide" id="ad-add">Add to the league</button>
    </div>`;

  // --- people ---
  // ONE link for the whole family. Everybody opens the same address and taps
  // their own name — tapping beats typing for the people this exists for.
  h += `<h2 class="hh">The league link</h2>
    <p class="sub">Text this one address to the whole family. Each person taps their own name once, and that phone remembers them from then on.</p>
    <div class="card">
      <p class="mono">${esc(location.origin + location.pathname)}</p>
      <button class="btn pri wide" id="ad-copyjoin">Copy the league link</button>
      <p class="note" id="ad-name-list-count" style="margin-top:10px">${nameListCountText()}</p>
    </div>`;

  /* 🚨 THE COMMISSIONER'S OWN LINK — the way back in, and it was nowhere.
     Per-person links were dropped as a leftover of the mint-and-text-20-links
     design, which was right for everybody else: a relative who loses their
     phone gets "Put back on list" and taps their name again. But that path
     runs THROUGH the commissioner, so it cannot be the commissioner's own
     path, and his name is claimed like anybody's — so on any device that does
     not already know him (a new phone, or a Home Screen icon, which on iOS
     gets its own storage container) he was locked out of his own league with
     no route back short of the SQL editor. He hit exactly that.
     ⚠️ This is HIS link and it carries admin. It is shown only to somebody
     already signed in as an admin, and the copy says plainly not to send it. */
  h += `<h2 class="hh">Your own link</h2>
    <p class="sub">Save this. It is how you get back in on a new phone, and it is what a Home Screen icon needs to remember you.</p>
    <div class="card">
      <p class="mono">${esc(location.origin + location.pathname)}?u=${esc(S.me.token)}</p>
      <button class="btn pri wide" id="ad-copymine">Copy my own link</button>
      <div class="warnbox" style="margin-top:12px">
        <b>⚠️ This one is yours alone — do not send it to anybody</b>
        <p>It signs whoever opens it in as <b>you</b>, with the commissioner's powers. The league link below is the one for the family.</p>
      </div>
      <p class="note" style="margin-top:10px">To make a Home Screen icon that remembers you: open this link in Safari, then Share → Add to Home Screen.</p>
    </div>
    <details class="usedstrip" id="ad-newphone" ${S.newPhoneOpen ? 'open' : ''}>
      <summary>Moving to a new phone?</summary>
      <div class="ub" style="display:block">
        <p><b>Do this BEFORE you switch, while you still have the old phone.</b>
          Your link is the only thing that proves you are the commissioner, and
          it lives on this phone. Copying it to the clipboard is not enough —
          a clipboard does not survive a new phone.</p>
        <p><b>1.</b> Tap <b>Send my link to myself</b> below and mail or message it
          to yourself. Anywhere you can still read it from the new phone works —
          email is the safest.</p>
        <p><b>2.</b> On the new phone, open that message and tap the link. You are
          straight back in as commissioner, with every pick and every name intact.</p>
        <p><b>3.</b> Then Share → Add to Home Screen on the new phone, so the icon
          remembers you too.</p>
        <button class="btn pri wide" id="ad-sendmine">Send my link to myself</button>
        <div class="warnbox" style="margin-top:12px">
          <b>⚠️ Do NOT use "Put back on list" on yourself</b>
          <p>It would put <b>your</b> name back on the family join screen — and
            your name carries the commissioner's powers, so whoever tapped it
            first would become the commissioner instead of you. Use the saved
            link above; that is what it is for.</p>
        </div>
        <p class="note">Nothing is ever lost either way: picks and names live in
          the league database, not on your phone. The worst case is that you have
          to get back in.</p>
      </div>
    </details>`;

  h += `<details class="usedstrip"><summary>League records</summary><div class="ub" style="display:block">
    <p>Save a copy of the current member list and picks. Personal sign-in links are never included.</p>
    <button class="btn wide" id="ad-export">Download league records</button>
    ${S.store.capabilities?.has('admin_pick_history') ? '<button class="btn wide" id="ad-audit">View pick-change history</button>' : '<p class="note">Pick-change history and safe member archiving are waiting for the database protection upgrade.</p>'}
    </div></details>`;

  if (cloud || leagueConfigured()) h += connectionStatus;

  // --- connection ---
  const cfg = jGet('survivor:sb', { url: '', key: '' });
  /* ⚠️ FOLDED once the league exists. This section is a five-minute job done
     ONCE, and it was taking roughly 40% of the Admin screen for the rest of
     the season — pushing the roster and the proxy-pick box, which are used
     every week, below a wall of finished setup. It is open when there is no
     league yet, because then it is the most important thing on the page, and
     shut afterwards with a summary that says so.
     ⚠️ Any test reading `.steps` or the `#sb-*` inputs must open the
     <details> first — a closed one has no innerText. Same rule as the
     per-person rows in the roster. */
  const setupDone = leagueConfigured();
  h += `<details class="usedstrip setupfold" ${setupDone ? '' : 'open'}>
    <summary>${setupDone ? 'Shared database — already set up' : 'Shared database — set this up first'}</summary>
    <div class="ub" style="display:block">
    <p class="sub">${setupDone
      ? 'Already done — the two values are written into <b>survivor.js</b>, which is what puts every phone in the league. These steps are here for reference, or for setting it up again.'
      : 'This is what makes it a real league. Free, about five minutes, once.'}</p>
    <ol class="steps">
      <li>Make a free project at <b>supabase.com</b>.</li>
      <li>SQL Editor → paste all of <b>schema.sql</b> → Run.</li>
      <li>Still in the SQL editor, make yourself commissioner:<br>
        <code>select admin_add_player('bootstrap', 'Jack');</code><br>
        then <code>select display_name, token from players;</code> and keep your token.</li>
      <li>Settings → API → copy the <b>Project URL</b> and the <b>anon</b> key into the boxes below.</li>
      <li>Save &amp; reload, open your own link, then add everyone else.</li>
    </ol>
    <p class="note">Step 3 matters: whoever is added first becomes commissioner, and the key below is public once the site is live. Claim it from the SQL editor, not from the app.</p>
    <div class="card">
      <label class="fld"><span>Project URL</span><input id="sb-url" type="url" placeholder="https://xxxx.supabase.co" value="${esc(cfg.url || '')}"></label>
      <label class="fld"><span>Anon key</span><input id="sb-key" type="text" placeholder="eyJ..." value="${esc(cfg.key || '')}"></label>
      <button class="btn pri wide" id="sb-save">Save &amp; reload</button>
      <button class="btn wide" id="sb-copycfg">Copy the 2 lines for the deployed app</button>
      <button class="btn wide" id="sb-clear">Disconnect (back to this device only)</button>
    </div>
    <div class="warnbox">
      <b>⚠️ Saving here only configures THIS phone</b>
      <p>The boxes above are stored on this device. Everyone else opens the same web address on their own phone, where there is nothing saved — so they would still be offline.</p>
      <p>To make it work for the whole family the two values must be written into <b>survivor.js</b> itself and redeployed. Tap <b>Copy the 2 lines</b> and send them to whoever maintains the app.</p>
    </div>
    </div>
  </details>`;

  // --- demo ---
  h += `<h2 class="hh">Demo season</h2>
    <p class="sub">The real season starts 10 Sep 2026, so until then there is nothing to grade. Demo mode invents a season already in progress so every screen has something real in it.</p>
    <div class="card">
      <b>What's loaded, and what to go and look at</b>
      <ul class="steps demo-guide" style="margin-top:10px">
        <li><b>17 relatives, 9 weeks played, week 10 live.</b> One game finished Thursday, three are in progress right now, the rest kick off later.</li>
        <li><b>Standings → Week by week.</b> Scroll it sideways. Green won, red lost, the number under each team is the margin.</li>
        <li><b>Three people haven't joined yet</b> (Colleen, Brian, Maureen). Open the league link in a private tab to see the join screen and tap one of them.</li>
        <li><b>Nana missed weeks 2 and 7</b> — check My Picks and see it cost her nothing.</li>
        <li><b>There's a real tie in week 3</b> — neither a win nor a loss.</li>
        <li><b>Grandpa Joe and Patti haven't picked this week</b> — they're on the chase list at the bottom of Standings.</li>
        <li><b>Teams are on bye from week 5 onward</b> — the Pick screen names them, and the admin form below won't offer them.</li>
        <li><b>Tap ⓘ on any game</b> for the projected winner, the line and both records.</li>
      </ul>
    </div>
    <div class="card">
      <button class="btn ${S.demo ? 'pri' : ''} wide" id="dm-toggle">${S.demo ? 'Demo mode is ON — turn it off' : 'Turn demo mode ON'}</button>
      <button class="btn wide" id="dm-seed">Load a demo family &amp; three weeks of picks</button>
      <button class="btn wide" id="dm-wipe">Erase everything on this device</button>
    </div>
    <h2 class="hh">Cached results</h2>
    <p class="sub">Finished weeks are stored on this device so history loads instantly. If a score ever looks wrong, clear it and it will be fetched fresh.</p>
    <div class="card">
      <button class="btn wide" id="ck-clear">Re-fetch all results from ESPN</button>
    </div>`;

  host.innerHTML = h;
}

/* Only teams that actually PLAY in the chosen week may be offered — this list
   used to be all 32, which is how a commissioner could burn somebody's team on
   a bye by taking a pick over the phone. */
function adminTeamOptions() {
  const wk = S.apWeek;
  const games = S.games[wk];
  let h = '<option value="">— clear their pick —</option>';
  if (!games || !games.length) return h;
  const playing = [];
  // Only games that have not kicked off. The player-facing pick screen has
  // always done this; the admin form did not.
  for (const g of games) {
    if (g.state !== 'pre') continue;
    playing.push(g.away.abbr); playing.push(g.home.abbr);
  }
  playing.sort((a, b) => teamName(a).localeCompare(teamName(b)));
  for (const a of playing) h += `<option value="${a}">${esc(teamName(a))}</option>`;
  return h;
}
function adminTeamNote() {
  const wk = S.apWeek;
  const games = S.games[wk];
  if (!games || !games.length) return `Loading week ${wk}'s schedule…`;
  const bye = byeTeams(wk) || [];
  const started = games.filter((g) => g.state !== 'pre').length;
  let n = `Only teams whose week ${wk} game has not kicked off yet are listed.`;
  if (started) n += ` ${started} game${started > 1 ? 's have' : ' has'} already started.`;
  if (bye.length) n += ` On bye: ${bye.map(teamShort).join(', ')}.`;
  return n;
}

/* ---- demo seed -------------------------------------------------------- */
/* Seventeen, to match the real league. The last three are deliberately left
   UNCLAIMED and pickless so the join screen and the first-run welcome can
   both be exercised. */
const DEMO_FAMILY = [
  'Jack', 'Nana', 'Uncle Bob', 'Aunt Mary', 'Cousin Dave', 'Kate', 'Tommy',
  'Grandpa Joe', 'Aunt Sue', 'Michael', 'Rose', 'Danny', 'Patti', 'Uncle Rich',
  'Colleen', 'Brian', 'Maureen',
];
const DEMO_UNCLAIMED = 3;                       // have not tapped their name yet
const DEMO_NO_PICK_THIS_WEEK = ['Grandpa Joe', 'Patti'];   // the chase list
const DEMO_MISSED = { Nana: [2, 7], 'Uncle Rich': [4] };   // missed weeks cost nothing

async function seedDemo() {
  lsSet('survivor:demo', '1');
  S.demo = true;
  lsDel('survivor:welcomed');
  clearWeekCache();
  jSet('survivor:local', { players: [], picks: [], seq: 1 });
  const store = LocalStore;
  // The first add bootstraps the commissioner; every add after it must carry
  // that token, or addPlayer correctly refuses as "not an admin".
  let adminToken = null;
  for (const n of DEMO_FAMILY) {
    const r = await store.addPlayer(adminToken, n);
    if (r && r.ok && !adminToken) adminToken = r.token;
  }

  const db = store._db();
  const rnd = mulberry32(20260902);

  // Who has actually joined. The last few have not tapped their name yet, so
  // the join screen has something to offer and the welcome card can be seen.
  const claimedCount = db.players.length - DEMO_UNCLAIMED;
  db.players.forEach((p, i) => { p.claimed_at = i < claimedCount ? new Date().toISOString() : null; });

  // Pre-compute each week's schedule once — 10 weeks x 16 games otherwise gets
  // rebuilt for every player.
  const weeks = {};
  for (let wk = 1; wk <= DEMO_WEEK; wk++) {
    const byTeam = {};
    for (const g of demoGames(wk)) { byTeam[g.away.abbr] = g; byTeam[g.home.abbr] = g; }
    weeks[wk] = byTeam;
  }

  for (const p of db.players) {
    if (!p.claimed_at) continue;                       // hasn't joined, so no picks
    const used = new Set();
    const missed = DEMO_MISSED[p.display_name] || [];
    for (let wk = 1; wk <= DEMO_WEEK; wk++) {
      if (missed.includes(wk)) continue;               // a missed week costs nothing
      if (wk === DEMO_WEEK && DEMO_NO_PICK_THIS_WEEK.includes(p.display_name)) continue;
      const free = Object.keys(weeks[wk]).filter((t) => !used.has(t));
      if (!free.length) continue;
      const team = free[Math.floor(rnd() * free.length)];
      used.add(team);
      // ⚠️ The kickoff has to be seeded too, or every demo pick looks like it
      // was made on a game that never started and the "your week is locked"
      // guard has nothing to test — i.e. the fixture could not express the
      // rule it is meant to prove.
      const g = (weeks[wk] || {})[team];
      db.picks.push({
        id: db.seq++, player_id: p.id, season: SEASON, week: wk, team,
        kickoff: g && g.date ? g.date : null,
        entered_by: 'self', updated_at: new Date().toISOString(),
      });
    }
  }
  store._save(db);
  lsSet(meKey(), db.players[0].token);                 // land on the commissioner
}

/* ---- identity --------------------------------------------------------- */

function renderPicker() {
  $('#boot').hidden = true;
  const host = $('#s-pick');
  host.hidden = false;
  $('#tabs').hidden = true;
  const cloud = isShared();
  const hadToken = !!new URLSearchParams(location.search).get('u');

  /* 🚨 Blame the right thing, and check it FIRST. If the browser is not
     storing anything, the link is fine — "ask the commissioner" sends
     somebody down a dead end they cannot get out of, since the token is in
     the URL and this screen would be permanent. ⚠️ This used to sit inside
     the `hadToken` branch, so somebody arriving with NO link on a browser
     that saves nothing was offered the first-run setup instead: they would
     have built a league that could not survive closing the tab. */
  if (!storageWorks()) {
    host.innerHTML = `<h2 class="hh">This phone isn't saving anything</h2>
      <div class="warnbox">
        <b>⚠️ Nothing is wrong with your link</b>
        <p>Your browser is refusing to remember anything, so the app can't sign you in or keep your pick.</p>
        <p>This is usually <b>Private Browsing</b>. Close this tab, open your normal browser window, and tap the link again.</p>
      </div>`;
    return;
  }

  /* 🚨 DEMO MODE IS A DEAD END WITHOUT THIS, and it is one the owner hit.
     Since v46 demo forces the on-device store, so a phone left in demo mode
     cannot resolve a REAL token — and this screen said "this league hasn't
     been switched on yet", blaming the league. Worse, it is unescapable: the
     way out is the Admin tab, and you cannot reach Admin because you cannot
     sign in. Name the actual cause and put the exit on the screen.
     ⚠️ `hadToken` MATTERS. The first cut fired on demo mode alone, which
     hijacked the demo's own join screen — arriving with no link at all in
     demo mode is not a dead end, it is the normal way in. Twelve suites went
     red at once and were right to: this branch is only for a REAL link that
     cannot resolve because the phone is showing the practice season. */
  if (S.demo && hadToken) {
    host.innerHTML = `<h2 class="hh">This phone is in demo mode</h2>
      <div class="warnbox">
        <b>⚠️ Nothing is wrong with your link</b>
        <p>This phone is showing the practice season, so it can't open the real
           league. The demo is only ever on this device — nothing you did in it
           has touched anybody else.</p>
        <button class="btn pri wide" id="demo-off" type="button">Leave demo mode and open the real league</button>
      </div>`;
    const off = $('#demo-off');
    if (off) off.onclick = () => goMode(false);
    return;
  }

  // A personal link that did not resolve. Never offer to start a league here —
  // they would create an empty one of their own and be lost.
  if (hadToken) {
    host.innerHTML = `<h2 class="hh">This link isn't working</h2>
      <div class="warnbox">
        <b>⚠️ We couldn't sign you in</b>
        <p>${cloud
          ? 'That link is not recognised. It may have been cut short by a text message.'
          : "This league hasn't been switched on yet, so there is nothing for the link to open."}</p>
        <p>Ask ${esc(LEAGUE_ADMIN_NAME)} to send you the league link again — nothing is wrong with your phone.</p>
      </div>`;
    return;
  }

  // Nobody in the league at all: this is the commissioner's very first visit.
  if (!S.players.length) {
    host.innerHTML = msgHTML() + `<h2 class="hh">Set up the league</h2>
      <p class="sub">Nothing on this device yet.</p>
      <div class="card">
        <p class="note">Add yourself first — whoever is added first is the commissioner.</p>
        <label class="fld"><span>Your name</span><input maxlength="28" id="first-name" type="text" placeholder="e.g. Jack" autocomplete="off"></label>
        <button class="btn pri wide" id="first-go">Start the league</button>
        <button class="btn wide" id="first-demo">Or load a demo family to poke around</button>
      </div>`;
    return;
  }

  /* THE JOIN SCREEN.
     ------------------------------------------------------------------
     ⚠️ TYPING IS THE MAIN WAY IN, and the tap list is the shortcut (v64).
     It used to be the other way round — the pre-added names filled the
     screen and "type your name" hid inside a fold labelled "My name isn't
     on the list". The owner, before sending the real links: "I'm not
     adding many names, it should say at the top type your name here."
     With a roster of one that fold was the ONLY way in for every relative,
     and it was the one control the screen played down. Tapping still beats
     typing for whoever IS pre-added, so the list stays — underneath, where
     it costs a person who needs it one glance and costs everybody else
     nothing. */
  const free = S.players.filter((p) => !p.claimed && !p.archived);
  let h = msgHTML() + `<h2 class="hh">Welcome 👋</h2>
    <p class="sub">This is the family football pool. Put your name in to get started — you only do this once on this phone.</p>
    <div class="card">
      <label class="fld"><span>Type your name here</span><input maxlength="28" id="join-name" type="text" placeholder="Type your name" autocomplete="name"></label>
      <button class="btn pri wide" id="join-go">Join the league</button>
    </div>`;

  if (free.length) {
    h += `<h2 class="hh rule">Or tap your name</h2>
      <p class="sub">If ${esc(LEAGUE_ADMIN_NAME)} already added you, tap it instead of typing.</p>`;
    if (isStandalone()) {
      h += `<div class="card"><p class="note">This Home Screen icon keeps separate memory from Safari. <b>Don't see your own name?</b> Type it above to return to your picks. <b>Do not tap somebody else's name.</b></p></div>`;
    }
    h += `<div class="card namelist">${free.map((p) =>
      `<button class="btn wide namebtn" data-claim="${p.id}">${esc(p.display_name)}</button>`).join('')}</div>
      <p class="note" style="margin-top:14px">Tap the wrong one? Ask ${esc(LEAGUE_ADMIN_NAME)} — he can put it back.</p>`;
  }

  h += `<h2 class="hh rule">Been here before?</h2>
    <div class="card">
      <p class="note"><b>Type your name above</b> using the same spelling as before. Uppercase or lowercase is fine. Confirm it is you to return to your picks.</p>
      <p class="note">Your own personal link still works too. For commissioner access, use your personal link.</p>
    </div>`;
  host.innerHTML = h;
}

/* Sign in on this device and put the token in the address bar, so a bookmark
   or Home Screen icon captures it and they never see this screen again. */
/* 🚨 THE ADDRESS BAR IS THE ONLY BRIDGE TO A HOME SCREEN ICON, so it has to
   be capture-ready at ALL TIMES, not just in the second after somebody taps
   their name. An iOS Home Screen web app gets its own storage container:
   whatever is in localStorage in Safari does not come across, so an icon
   added from a bare URL opens as a stranger — and by then their name is
   claimed, so there is nothing to tap. The owner hit this; every relative
   would have.
   `urlForMe()` is the one description of "the URL this phone should be
   showing", and boot() puts it back on every load (see normaliseURL).

   ⚠️ IN DEMO MODE IT CARRIES NO TOKEN, deliberately. Demo identities are
   per-device — a fresh container reseeds with NEW tokens — so a captured
   `?u=<demo token>` would resolve to nothing and produce "this link isn't
   working". `?demo=1` alone reseeds and lands on the commissioner, which is
   the right thing for a demo icon to do. */
/* 🚨 SWITCHING MODE IS A NAVIGATION, NOT A RELOAD. Now that `demo=1` stays
   in the address bar it is the AUTHORITY — applyModeFromURL runs before
   anything reads the stored flag — so "set the flag and reload" put you
   straight back where you were. Found by tests/share.js, which does exactly
   that to flip modes. Every switch goes through here. */
function goMode(on) {
  lsSet('survivor:demo', on ? '1' : '0');
  location.href = location.origin + location.pathname + (on ? '?demo=1' : '');
}

function urlForMe(token) {
  const base = location.origin + location.pathname;
  if (S.demo) return `${base}?demo=1`;
  return token ? `${base}?u=${encodeURIComponent(token)}` : base;
}

function signInWith(token) {
  lsSet(meKey(), token);
  /* ⚠️ NOT `location.search = ...`, which replaces the WHOLE query string —
     that is what silently destroyed `demo=1` the moment somebody tapped a
     name in the demo, leaving an address bar that pointed at the real
     league while the phone itself was still in the demo. */
  location.href = urlForMe(token);
}

/* ======================================================================
   WIRING + BOOT
   ====================================================================== */

function setScreen(name, scroll) {
  const changed = S.screen !== name;
  S.screen = name;
  for (const s of ['pick', 'standings', 'history', 'stats', 'admin']) $(`#s-${s}`).hidden = s !== name;
  /* ⚠️ `aria-selected` as well as the class. The active tab was communicated
     ONLY by a CSS class, which assistive tech cannot see — so to VoiceOver
     the primary navigation of the whole app was five identical unlabelled
     buttons. The panels gained `role="tabpanel"` and a label back to their
     tab at the same time, so switching tabs announces something. */
  $$('#tabs .tab').forEach((b) => {
    const on = b.dataset.screen === name;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  // Only a genuine screen change jumps to the top. render() runs after every
  // pick and every week change too, and yanking the page up each time loses
  // the reader's place in a long list of games.
  if (changed || scroll) window.scrollTo(0, 0);
}

function paintViewAs() {
  const bar = $('#viewas');
  if (!bar) return;
  const mine = lsGet('survivor:viewas', '');
  // Stale key (already back on our own account) — clear it rather than nag.
  if (mine && S.me && mine === S.me.token) { lsDel('survivor:viewas'); }
  const on = !!lsGet('survivor:viewas', '') && S.me;
  bar.hidden = !on;
  if (!on) return;
  bar.innerHTML = `<span>👀 You're viewing as <b>${esc(S.me.display_name)}</b></span>
    <button class="btn sm" id="va-back">Back to my account</button>`;
}

function render() {
  const heldDesignFocus = designFocus();
  /* ⚠️ The team grid is replaced wholesale by innerHTML on every render, and
     the live-score poller renders every 60s — so a keyboard or switch user
     who focused a team button and paused to think had focus silently dropped
     to <body> mid-decision. Remember which team was focused and put it back.
     (The tab bar survives a render because those nodes persist.) */
  const focusTeam = document.activeElement && document.activeElement.dataset
    ? document.activeElement.dataset.team : null;
  $('#boot').hidden = true;
  $('#tabs').hidden = false;
  $('#tab-admin').hidden = !S.me.is_admin;
  $('#whoami').hidden = false;
  // ⚠️ No "· Week N" here any more — the gold WK chip in the band above says
  // it, larger and first. Two statements of the same number on two adjacent
  // lines is how a header stops being read at all.
  $('#whoami').innerHTML = `Signed in as <b>${esc(S.me.display_name)}</b>${S.demo ? ' · <b>DEMO</b>' : ''}`;
  // The week, in gold, in the band. It is the first question anybody opening
  // the app has, and until v51 the only answer was a line of grey small print.
  const wk = $('#hd-wk');
  if (wk) wk.textContent = `Wk ${S.week}`;
  $('#ft-mode').innerHTML = `<span class="pillmode">${S.store.kind === 'cloud' ? '☁️ shared league' : '📱 this device only'}${S.demo ? ' · demo season' : ''} · ${APP_V}</span>${S.refreshError || Object.values(scoreStale).some(Boolean) ? '<p class="note" role="status">Showing the last available data. Retrying automatically.</p>' : ''}`;
  paintViewAs();
  paintFamilyDesign();
  if (S.screen === 'pick') renderPick();
  else if (S.screen === 'standings') renderStandings();
  else if (S.screen === 'history') renderHistory();
  else if (S.screen === 'stats') renderStats();
  else if (S.screen === 'admin') renderAdmin();
  applyMemberScreenDesign();
  setScreen(S.screen);
  restoreDesignFocus(heldDesignFocus);
  if (focusTeam) {
    const back = document.querySelector(`#s-${S.screen} [data-team="${focusTeam}"]`);
    if (back && !back.disabled) back.focus({ preventScroll: true });
  }
}

function refreshBusy() {
  return !S.me || S.confirming || S.saving || S.naming || S.sheet || S.recapLoading || S.screen === 'admin'
    || document.activeElement?.matches('input, select, textarea');
}
async function refreshLeague(force = false) {
  if (document.hidden || refreshBusy() || S.refreshing || (!force && Date.now() - (S.refreshAttempt || 0) < 30000)) return;
  S.refreshing = true; S.refreshAttempt = Date.now();
  const identity = S.me.id, writeEpoch = S.writeEpoch || 0;
  try {
    const [players, picks, wk] = await Promise.all([S.store.listPlayers(), S.store.listPicks(), currentWeek()]);
    if (refreshBusy() || S.me.id !== identity || (S.writeEpoch || 0) !== writeEpoch) return;
    S.players = players; S.picks = picks; S.liveWeek = wk;
    if (!S.weekPinned) { S.week = wk; S.apWeek = wk; }
    const weeks = new Set([wk, S.week, ...picks.map((p) => p.week)]);
    for (let w = 1; w <= wk; w++) weeks.add(w);
    const todo = [...weeks].filter((w) => w >= 1 && w <= LAST_WEEK &&
      (!S.games[w]?.length || S.games[w].some((g) => g.state !== 'post') || Date.now() - (scoreFetchedAt[w] || 0) > SCORE_MAX_AGE));
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(FETCH_LANES, todo.length) }, async () => {
      while (i < todo.length) await weekGames(todo[i++], true);
    }));
    S.lastLeagueSync = Date.now(); S.refreshError = false;
  } catch (e) { S.refreshError = true; }
  finally { S.refreshing = false; }
  if (!refreshBusy() && S.me.id === identity) render();
  if (S.screen === 'stats') void recoverHistoricalOdds();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshLeague(); });
window.addEventListener('focus', () => refreshLeague());

async function reloadPicks() {
  try {
    const picks = await S.store.listPicks();
    if (!Array.isArray(picks)) throw new Error('Incomplete picks response.');
    S.picks = picks; return true;
  }
  catch (e) { S.refreshError = true; console.warn('[survivor] picks reload failed', e); return false; }
}
async function reloadPlayers() {
  try { S.players = await S.store.listPlayers(); return true; }
  catch (e) { S.refreshError = true; console.warn('[survivor] players reload failed', e); return false; }
}
/* Weeks are fetched a few at a time rather than all at once. On a first visit
   in week 15 the old Promise.all fired 16 scoreboard requests inside 200ms —
   a burst that a CDN is entitled to throttle, and that nobody needs, since
   finished weeks are cached on the device afterwards and never re-fetched. */
const FETCH_LANES = 3;
async function ensureWeeks(weeks) {
  const todo = weeks.filter((w) => w >= 1 && w <= LAST_WEEK && !(S.games[w] && S.games[w].length));
  if (!todo.length) return;
  // The current week first — it is the one the screen is waiting on.
  todo.sort((a, b) => Math.abs(a - S.week) - Math.abs(b - S.week));
  let i = 0;
  const lane = async () => { while (i < todo.length) await weekGames(todo[i++]); };
  await Promise.all(Array.from({ length: Math.min(FETCH_LANES, todo.length) }, lane));
}
/* Every week ANY player has a pick in, plus the current one. The standings sum
   over all 18 weeks, so a week that was never fetched grades as 'nogame' and
   silently vanishes from that player's record — which made two people looking
   at the same standings see different numbers. */
function weeksInPlay() {
  const set = new Set([S.week]);
  for (const p of S.picks) set.add(p.week);
  return Array.from(set);
}

function say(kind, text) { S.msg = { kind, text }; }

/* The only path that writes a pick from the player's side. */
async function savePick(team) {
  if (S.saving || !S.me) return;
  const week = S.week, playerId = S.me.id, token = S.me.token;
  S.writeEpoch = (S.writeEpoch || 0) + 1;
  const g = gameForTeam(S.games[week] || [], team);
  S.saving = true;   // an auto-update must not reload over a pick being written
  // On a bad signal this is a network round trip with the dialog already
  // closed, so SAY something. Silence reads as "did that work?" and the usual
  // answer to that is tapping again.
  say('ok', `Saving your ${teamShort(team)} pick…`);
  render();
  try {
    let r, unanswered = false;
    try { r = await S.store.submitPick(token, week, team, g && g.date); }
    catch (e) {
      if (e.status >= 400 && e.status < 500) r = { ok: false, error: e.message };
      else unanswered = true;
    }
    if (r && r.ok) {
      // An acknowledged write is saved even if the following read fails.
      // Keep that confirmed pick on screen until a fresh snapshot arrives.
      S.picks = S.picks.filter((p) => p.player_id !== playerId || p.week !== week);
      S.picks.push({ player_id: playerId, week, team, kickoff: g && g.date, entered_by: 'self' });
      const fresh = await reloadPicks();
      if (fresh && pickIn(playerId, week)?.team !== team) {
        say('bad', `Your Week ${week} pick changed again. Check the pick shown before making another change.`);
      } else say('ok', `Pick saved: the ${teamShort(team)} for week ${week}.`);
    } else if (unanswered) {
      // A dropped response can follow a committed write. Read back once;
      // never replay the write or claim success from the previous snapshot.
      const fresh = await reloadPicks();
      const saved = fresh && pickIn(playerId, week)?.team === team;
      say(saved ? 'ok' : 'bad', saved
        ? `Pick saved: the ${teamShort(team)} for week ${week}.`
        : fresh ? `We couldn't confirm that save. Check your Week ${week} pick before trying again.`
        : `We couldn't confirm that save. Your last loaded pick is shown. Check your signal and try again.`);
    } else say('bad', (r && r.error) || 'Could not save that pick.');
  } finally { S.saving = false; }
  render();
}

/* The only path that removes a pick from the player's side. */
async function clearPick() {
  if (S.saving || !S.me) return;
  S.writeEpoch = (S.writeEpoch || 0) + 1;
  const week = S.week, playerId = S.me.id, token = S.me.token;
  S.saving = true;              // an auto-update must not reload over a write
  say('ok', 'Clearing your pick…');
  render();
  try {
    let r, unanswered = false;
    try { r = await S.store.clearPick(token, week); }
    catch (e) {
      if (e.status >= 400 && e.status < 500) r = { ok: false, error: e.message };
      else unanswered = true;
    }
    if (r && r.ok) {
      S.picks = S.picks.filter((p) => p.player_id !== playerId || p.week !== week);
      const fresh = await reloadPicks();
      if (fresh && pickIn(playerId, week)) {
        say('bad', `A Week ${week} pick is saved again. Check the pick shown before making another change.`);
      } else say('ok', `Week ${week} is clear — you have no pick for it.`);
    } else if (unanswered) {
      const fresh = await reloadPicks();
      const cleared = fresh && !pickIn(playerId, week);
      say(cleared ? 'ok' : 'bad', cleared
        ? `Week ${week} is clear — you have no pick for it.`
        : fresh ? `We couldn't confirm that change. Your Week ${week} pick is still saved.`
        : `We couldn't confirm that change. Your last loaded pick is shown. Check your signal and try again.`);
    } else say('bad', (r && r.error) || 'Could not clear that pick.');
  } finally { S.saving = false; }
  render();
}

/* One delegated listener for the whole app — every screen is re-rendered
   from scratch, so per-element handlers would leak. */
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;

  // --- header ---
  if (t.id === 'rules-btn') { openHelp('rules'); return; }
  if (t.id === 'help-btn')  { openHelp('how');   return; }
  if (t.id === 'big-btn') {
    const on = document.documentElement.hasAttribute('data-big');
    if (on) { document.documentElement.removeAttribute('data-big'); lsSet('survivor:big', '0'); }
    else { document.documentElement.setAttribute('data-big', '1'); lsSet('survivor:big', '1'); }
    return;
  }
  if (t.dataset.screen) {
    /* ⚠️ `inert` stops a PERSON reaching the tab bar behind an open dialog —
       it does not stop a dispatched click, and the app should not depend on
       the overlay being the only thing in the way. Switching the screen out
       from under an unanswered "Is this right?" is disorienting however it
       gets triggered, so refuse it here as well. */
    if (S.confirming) return;
    const to = t.dataset.screen;
    setScreen(to, true); render();
    if (to === 'standings' || to === 'history' || to === 'stats') {
      // Load every week that has a pick before trusting the totals.
      const before = weeksInPlay().filter((w) => !(S.games[w] && S.games[w].length)).length;
      if (before) { await ensureWeeks(weeksInPlay()); render(); }
    }
    if (to === 'stats') void recoverHistoricalOdds();
    return;
  }

  // --- first run / identity picker ---
  if (t.id === 'first-go') {
    const name = ($('#first-name') || {}).value;
    if (!name || !name.trim()) return;
    const r = await S.store.addPlayer(null, name.trim());
    if (!r.ok) { alert(r.error || 'Could not add.'); return; }
    lsSet(meKey(), r.token);
    location.search = `?u=${encodeURIComponent(r.token)}`;
    return;
  }
  if (t.id === 'wl-ok') { lsSet('survivor:welcomed', '1'); render(); return; }
  if (t.id === 'first-demo') { await seedDemo(); location.search = ''; return; }
  if (t.dataset.claim) { askName(Number(t.dataset.claim)); return; }
  if (t.id === 'nm-yes') {
    if (!yesArmed()) return;
    const id = S.naming;
    const returning = S.confirming && S.confirming.returning;
    const name = S.confirming && S.confirming.name;
    if (!id) { closeConfirm(); return; }
    t.disabled = true;
    closeConfirm();
    S.naming = null;
    const r = await (returning ? S.store.recoverPlayer(name) : S.store.claimPlayer(id)).catch((e) => ({ ok: false, error: String(e.message || e) }));
    if (r && r.ok && r.token) { signInWith(r.token); return; }
    say('bad', (r && r.error) || 'Could not sign you in.');
    await reloadPlayers(); renderPicker(); return;
  }
  if (t.id === 'nm-no') { S.naming = null; closeConfirm(); renderPicker(); return; }

  // "That isn't me" — undo a mis-tap without needing the commissioner.
  if (t.id === 'notme') {
    const r = await S.store.releaseMe(S.me.token).catch((e) => ({ ok: false, error: String(e.message || e) }));
    if (r && r.ok) { lsDel(meKey()); lsDel('survivor:welcomed'); location.search = ''; return; }
    say('bad', (r && r.error) || 'Could not undo that.');
    render(); return;
  }
  if (t.id === 'rn-go') {
    const nm = (($('#rn-name') || {}).value || '').trim();
    /* ⚠️ say() only sets S.msg — nothing paints without render(). Both of
       these returned without one, so the two most likely mistakes (an empty
       box, and tapping Save without changing anything) produced complete
       silence, which reads as a broken button. Found by test. */
    if (!nm) { S.renameOpen = true; say('bad', 'Please type your name.'); render(); return; }
    if (nm === S.me.display_name) { S.renameOpen = true; say('ok', `You're already called ${nm}.`); render(); return; }
    t.disabled = true;
    const r = await S.store.renameMe(S.me.token, nm)
      .catch((e) => ({ ok: false, error: String((e && e.message) || e) }));
    t.disabled = false;
    if (r && r.ok) {
      /* Read the name back from the store rather than trusting the input —
         the same reason the pick save verifies. A save that reports success
         while the value never landed is the v41 bug. */
      S.renameOpen = false; S.renameTried = null;
      try { S.me = await S.store.whoami(S.me.token); } catch (e) {}
      await reloadPlayers();
      say('ok', `You're now ${S.me.display_name}.`);
      render(); return;
    }
    /* ⚠️ Hold the fold open and keep what they typed. render() rebuilds the
       <details> shut, so a refused name used to slam the panel closed AND
       throw away the typing — leaving an error message pointing at a control
       that is no longer on screen. */
    S.renameOpen = true; S.renameTried = nm;
    say('bad', (r && r.error) || 'Could not change your name.');
    render(); return;
  }
  if (t.id === 'join-go') {
    const nm = (($('#join-name') || {}).value || '').trim();
    if (!nm) { say('bad', 'Please type your name.'); renderPicker(); return; }
    t.disabled = true;
    if (!await reloadPlayers()) {
      say('bad', "Couldn't reach the league. Check your signal and try again."); renderPicker(); return;
    }
    const matches = S.players.filter(p => recoveryName(p.display_name) === recoveryName(nm));
    if (matches.length) {
      const p = matches[0];
      if (matches.length !== 1 || p.is_admin || p.archived) {
        say('bad', p.is_admin ? 'For commissioner access, open your own personal link.' : 'Please use your own link or ask the commissioner to help with that name.');
        renderPicker(); return;
      }
      t.disabled = false;
      askName(p.id, !!p.claimed); return;
    }
    const r = await S.store.joinLeague(nm).catch((e) => ({ ok: false, error: String(e.message || e) }));
    if (r && r.ok && r.token) { signInWith(r.token); return; }
    say('bad', (r && r.error) || 'Could not join.');
    await reloadPlayers(); renderPicker(); return;
  }
  if ((t.dataset.unclaim || t.dataset.hideName) && S.me?.is_admin) {
    if (S.nameListBusy) return;
    const hide = !!t.dataset.hideName;
    const id = Number(t.dataset.hideName || t.dataset.unclaim);
    if (!S.players.some((p) => p.id === id && !p.archived)) return;
    /* 🚨 PUTTING YOUR OWN NAME BACK IS NOT THE SAME ACTION AS PUTTING
       SOMEBODY ELSE'S BACK. claim_player hands out the row's is_admin, so the
       commissioner's name sitting on the family join screen makes the next
       person to tap it the commissioner — and the natural moment to reach for
       this button is a new phone, i.e. exactly when the league link has just
       gone to twenty relatives. It is not blocked: holding both phones, an
       unclaim-and-immediately-reclaim is a legitimate few seconds. But it must
       never be one silent tap, and the safe route is named. */
    if (!hide && id === S.me.id && !confirm(
      'Put YOUR OWN name back on the join list?\n\n'
      + 'Your name carries the commissioner\'s powers, so the next person to tap '
      + 'it in the family list would become the commissioner instead of you.\n\n'
      + 'To get into a new phone, use "Send my link to myself" under Your own '
      + 'link instead.\n\nPut my name back anyway?')) { render(); return; }
    S.nameListBusy = true; S.writeEpoch = (S.writeEpoch || 0) + 1;
    S.nameListMessage = 'Updating the sign-in list…'; repaintAdminFamily();
    let result, refreshed = false;
    try {
      result = await (hide ? S.store.hideName(S.me.token, id) : S.store.unclaim(S.me.token, id));
    } catch (e) { result = { uncertain: true, error: String(e.message || e) }; }
    // A lost response may follow a successful write. Read once; never replay it.
    try { await refreshAdminNames(); refreshed = true; } catch (e) {}
    const verified = refreshed && S.players.find((p) => p.id === id)?.claimed === hide;
    S.nameListMessage = verified && (result?.ok || result?.uncertain)
      ? hide ? 'Removed from the sign-in list. Their saved login and picks still work.' : 'That name is free again on the sign-in list.'
      : result?.ok ? 'The change was saved, but the list could not be confirmed. Tap Refresh sign-in list.'
      : result?.error || 'Could not update the sign-in list. Try again.';
    S.nameListBusy = false; S.writeEpoch += 1;
    repaintAdminFamily(); repaintAdminReadiness(); return;
  }
  if (t.dataset.stview) { S.stView = t.dataset.stview; render(); return; }
  if (t.dataset.recap) {
    // An open phone may predate another member's last pick. Read the shared
    // picks before presenting a recap; never silently call a stale tally final.
    if (S.recapLoading) return;
    S.recapLoading = true; t.disabled = true;
    const screen = S.screen, sheet = S.sheet;
    try {
      const picks = await S.store.listPicks();
      S.picks = picks;
      if (S.screen === screen && S.sheet === sheet) openRecap(Number(t.dataset.recap));
    } catch (e) {
      if (S.sheet) $('#sheet-body').insertAdjacentHTML('afterbegin', '<p role="alert">Could not refresh the recap. Please close it and try again.</p>');
      else { say('bad', 'Could not refresh the recap. Please try again.'); render(); }
    } finally { S.recapLoading = false; t.disabled = false; }
    return;
  }
  if (t.dataset.recapDismiss) {
    lsSet(recapSeenKey(), t.dataset.recapDismiss);
    render();
    $(`#s-${S.screen} .recap-entry`)?.focus({ preventScroll: true });
    return;
  }
  if (t.id === 'st-share') { shareStandingsCard(); return; }
  if (t.dataset.psort) { S.pickSort = t.dataset.psort; render(); return; }
  if (t.dataset.pstat) { openPlayerStats(Number(t.dataset.pstat)); return; }

  // --- confirm a pick ---
  if (t.id === 'cf-yes') {
    if (!yesArmed()) return;                 // a tremor double-contact
    const team = S.confirming && S.confirming.team;
    if (!team) { closeConfirm(); return; }
    t.disabled = true;
    $('#cf-no').disabled = true;
    closeConfirm();
    await savePick(team);
    return;
  }
  if (t.id === 'cl-yes') {
    if (!yesArmed()) return;                 // a tremor double-contact
    if (!S.confirming || !S.confirming.clear) { closeConfirm(); return; }
    t.disabled = true;
    $('#cf-no').disabled = true;
    closeConfirm();
    await clearPick();
    return;
  }
  if (t.id === 'cf-no' || t.dataset.cfcancel) { closeConfirm(); return; }

  // --- matchup sheet ---
  if (t.id === 'cg-more') { S.fullWeek = S.week; render(); return; }
  if (t.id === 'cg-less') { S.fullWeek = null; render(); return; }
  if (t.dataset.info) { openSheet(t.dataset.info); return; }
  if (t.dataset.close) { closeSheet(); return; }
  if (t.dataset.sheetpick) { askConfirm(t.dataset.team); return; }

  // --- week nav ---
  if (t.dataset.nowweek) {
    S.week = Number(t.dataset.nowweek);
    S.weekPinned = false;          // let it follow the season again
    S.apWeek = S.week;
    await ensureWeeks([S.week]);
    render();
    return;
  }
  if (t.dataset.week && t.dataset.week !== 'null') {
    S.week = Number(t.dataset.week);
    S.weekPinned = true;
    await ensureWeeks([S.week]);
    render();
    return;
  }

  // --- making a pick ---
  if (t.id === 'pk-clear') { askClear(); return; }
  if (t.dataset.team && S.screen === 'pick') {
    askConfirm(t.dataset.team);
    return;
  }

  // --- admin ---
  if (t.id === 'ad-names-refresh' && S.me?.is_admin) {
    if (S.nameListBusy) return;
    S.nameListBusy = true; repaintAdminFamily();
    try { await refreshAdminNames(); S.nameListMessage = 'Sign-in list refreshed.'; }
    catch (e) { S.nameListMessage = String(e.message || e); }
    S.nameListBusy = false;
    repaintAdminFamily(); repaintAdminReadiness(); return;
  }
  if (t.id === 'ad-refresh' && S.me.is_admin) {
    const restoreFocus = document.activeElement === t;
    t.disabled = true;
    t.textContent = 'Checking…';
    const epoch = S.writeEpoch || 0, beforePlayers = S.players, beforePicks = S.picks;
    try {
      const [players, picks, week] = await Promise.all([S.store.listPlayers(), S.store.listPicks(), currentWeek()]);
      if (!Array.isArray(players) || !Array.isArray(picks)) throw new Error('Incomplete league response.');
      // Never replace a snapshot with a read that overlapped a pick write.
      if (epoch !== (S.writeEpoch || 0) || S.players !== beforePlayers || S.picks !== beforePicks || S.screen !== 'admin' || !S.me?.is_admin) return;
      S.players = players; S.picks = picks; S.liveWeek = week;
      S.adminRefreshError = false;
      S.adminCheckedAt = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    } catch (e) {
      S.adminRefreshError = true;
    } finally {
      const focusWasLost = restoreFocus && document.activeElement === document.body;
      repaintAdminReadiness();
      repaintAdminFamily();
      if (focusWasLost) $('#ad-refresh')?.focus({ preventScroll: true });
    }
    return;
  }
  if (t.dataset.adminPick && S.me.is_admin) {
    const id = Number(t.dataset.adminPick);
    if (!S.players.some((p) => p.id === id && !p.archived)) return;
    S.apWho = id; S.apWeek = S.liveWeek || S.week;
    await ensureWeeks([S.apWeek]);
    render();
    $('#ap-who')?.focus();
    return;
  }
  if (t.id === 'ad-copyjoin') {
    if (!linkWarnOK('The league link')) return;
    const url = location.origin + location.pathname;
    const ok2 = await copyText(`Family survivor pool — tap this, then tap your name:\n${url}`);
    say(ok2 ? 'ok' : 'bad', ok2 ? 'Copied. Paste it into the family group text.' : `Could not copy. The link is ${url}`);
    render(); return;
  }
  if ((t.dataset.view || t.id === 'ad-view-member') && S.me.is_admin) {
    const id = Number(t.dataset.view || $('#ad-view-who')?.value);
    if (!S.players.some((p) => p.id === id && !p.archived)) return;
    const tok = await S.store.tokenFor(S.me.token, id);
    if (!tok) { say('bad', 'Could not open that account.'); render(); return; }
    // Keep the ORIGINAL admin token if we are already viewing as somebody —
    // hopping from one person to another must not lose the way home.
    if (!lsGet('survivor:viewas', '')) lsSet('survivor:viewas', S.me.token);
    lsSet(meKey(), tok);
    /* ⚠️ urlForMe, not `location.search = '?u=…'`. Two reasons, and the second
       is why tests/viewas.js caught this: replacing the whole query string
       drops `demo=1`, so "View as" in the demo threw the phone out of the
       demo; and in the demo a token in the URL is meaningless anyway, because
       demo identities are per-device. The token is already written to
       meKey(), so the reload picks it up either way. */
    location.href = urlForMe(tok);
    return;
  }
  if (t.id === 'va-back') {
    const mine = lsGet('survivor:viewas', '');
    lsDel('survivor:viewas');
    if (mine) { lsSet(meKey(), mine); location.href = urlForMe(mine); }
    else location.href = urlForMe('');
    return;
  }
  if (t.dataset.del) { say('bad', 'Permanent deletion is no longer offered. Archive an entry to preserve its history.'); render(); return; }
  if (t.dataset.archive && S.me.is_admin) {
    const p = S.players.find((x) => x.id === Number(t.dataset.archive));
    const archived = t.dataset.archived === '1';
    if (!p || !confirm(`${archived ? 'Archive' : 'Restore'} ${p.display_name}? All picks and history will be kept.`)) return;
    try {
      const r = await S.store.archivePlayer(S.me.token, p.id, archived);
      say(r?.ok ? 'ok' : 'bad', r?.ok ? (archived ? 'Archived. History is preserved.' : 'Restored.') : r?.error || 'Please try again.');
      await reloadPlayers(); render();
    } catch (e) { say('bad', e.message); render(); }
    return;
  }
  if (['ad-export', 'ad-reminder', 'ad-audit'].includes(t.id) && S.me.is_admin) {
    t.disabled = true;
    try {
      const [players, picks] = await Promise.all([S.store.listPlayers(), S.store.listPicks()]);
      if (t.id === 'ad-export') {
        const data = { format: 'family-survivor-records-v1', season: SEASON, exported_at: new Date().toISOString(),
          note: 'Member records and visible picks only. No sign-in tokens. Preserve the original player IDs when recovering data.',
          players: players.map(({ id, display_name, is_admin, claimed, archived }) => ({ id, display_name, is_admin, claimed, archived: !!archived })),
          picks: picks.map(({ player_id, week, team, kickoff, entered_by }) => ({ player_id, week, team, kickoff, entered_by })) };
        const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        const a = document.createElement('a'); a.href = url; a.download = `family-survivor-${SEASON}-records.json`;
        a.click(); setTimeout(() => URL.revokeObjectURL(url), 60000);
        say('ok', 'League records downloaded. Keep the file somewhere safe.'); render();
      } else if (t.id === 'ad-reminder') {
        const wk = await currentWeek();
        const missing = players.filter((p) => !p.archived && !isQuiet(p) && !picks.some((pick) => pick.week === wk && pick.player_id === p.id));
        const message = missing.length ? `Family Survivor — Week ${wk} reminder for ${missing.map((p) => p.display_name).join(', ')}: choose an unused team before its game starts. Every game has its own deadline.\n${location.origin + location.pathname}` : `Family Survivor — everyone has a Week ${wk} pick submitted. Good luck!`;
        const copied = await copyText(message);
        say(copied ? 'ok' : 'bad', copied ? 'Reminder copied. Paste it into the family chat.' : 'Could not copy. Please try again.'); render();
      } else {
        const history = await S.store.pickHistory(S.me.token);
        if (!Array.isArray(history)) throw new Error('Could not load pick history.');
        S.sheet = 'audit';
        $('#sheet-body').innerHTML = `<h2 class="hh">Pick-change history</h2><p class="sub">Most recent changes first. History begins when protection is enabled.</p>${history.length ? history.map((r) => `<section class="recap-story"><h3>${esc(players.find((p) => p.id === r.player_id)?.display_name || 'Member')} · Week ${r.week}</h3><p>${esc(r.old_team || 'No pick')} → ${esc(r.new_team || 'No pick')}</p><p class="sub">${esc(r.actor)} · ${esc(new Date(r.created_at).toLocaleString())}</p></section>`).join('') : '<p>No changes recorded yet.</p>'}`;
        setSheetLabel('Pick-change history'); $('#sheet').hidden = false; pinBody(); $('#sheet-close').focus({ preventScroll: true });
      }
    } catch (e) { say('bad', e.message || 'Please try again.'); render(); }
    finally { t.disabled = false; }
    return;
  }
  if (t.id === 'ad-add') {
    const name = ($('#ad-name') || {}).value;
    if (!name || !name.trim()) return;
    const r = await S.store.addPlayer(S.me.token, name.trim());
    say(r && r.ok ? 'ok' : 'bad', r && r.ok ? `Added ${name.trim()}.` : (r && r.error) || 'Could not add.');
    await reloadPlayers(); render(); return;
  }
  if (t.id === 'ap-save') {
    const who = Number(($('#ap-who') || {}).value);
    const wk = Number(($('#ap-week') || {}).value);
    const team = ($('#ap-team') || {}).value;
    const g = team ? gameFor(wk, team) : null;
    if (team && !g) { say('bad', `The ${teamShort(team)} are on bye in week ${wk} — pick somebody who is playing.`); render(); return; }
    if (g && new Date(g.date) <= new Date()) { say('bad', `That game has already started — you cannot enter a pick for it.`); render(); return; }
    /* ⚠️ The player's own pick flow has asked "is this right?" since v18. This
       one wrote straight through — so a mis-tapped name or week on a phone
       silently replaced somebody's pick, and the commissioner was never even
       told they had one. Two 18-long dropdowns is exactly where that happens. */
    const whoP = S.players.find((x) => x.id === who);
    const had = pickIn(who, wk);
    if (had && had.team !== team) {
      const msg = team
        ? `${whoP ? whoP.display_name : 'They'} already have the ${teamShort(had.team)} for week ${wk}.\n\nReplace it with the ${teamShort(team)}?`
        : `Clear ${whoP ? whoP.display_name + "'s" : 'their'} week ${wk} pick (the ${teamShort(had.team)})?\n\nThey will have no pick for that week.`;
      if (!confirm(msg)) { say('ok', 'Left it alone.'); render(); return; }
    }
    const r = await S.store.adminSetPick(S.me.token, who, wk, team || null, g && g.date);
    say(r && r.ok ? 'ok' : 'bad', r && r.ok ? 'Saved.' : (r && r.error) || 'Could not save.');
    await reloadPicks(); render(); return;
  }
  if (t.id === 'sb-save') {
    const url = (($('#sb-url') || {}).value || '').trim().replace(/\/+$/, '');
    const key = (($('#sb-key') || {}).value || '').trim();
    if (!url || !key) { say('bad', 'Need both the URL and the key.'); render(); return; }
    jSet('survivor:sb', { url, key });
    location.reload(); return;
  }
  if (t.id === 'sb-copycfg') {
    const url = (($('#sb-url') || {}).value || '').trim().replace(/\/+$/, '');
    const key = (($('#sb-key') || {}).value || '').trim();
    if (!url || !key) { say('bad', 'Fill in both boxes first.'); render(); return; }
    const snippet = `let SUPABASE_URL = '${url}';\nlet SUPABASE_KEY = '${key}';`;
    const ok2 = await copyText(snippet);
    say(ok2 ? 'ok' : 'bad', ok2
      ? 'Copied. Those two lines replace the empty ones at the top of survivor.js.'
      : 'Could not copy — the two lines are the URL and key you typed above.');
    render(); return;
  }
  if (t.id === 'sb-clear') { lsDel('survivor:sb'); location.reload(); return; }
  /* The Admin status box's own way out of the demo. Same effect as dm-toggle
     further down the screen, but it sits where the wrong message used to be,
     which is where somebody who is confused about which league they are
     looking at is actually reading. */
  /* 🚨 A CLIPBOARD DOES NOT SURVIVE A NEW PHONE. "Copy my own link" is the
     right control for making a Home Screen icon on THIS phone, and exactly the
     wrong one for the case it reads as solving — the commissioner's link has to
     leave the device before the device does. The share sheet is the only thing
     on iOS that can put it into Mail or Messages, so that is the primary path;
     a mailto: is the fallback where there is no share sheet, and the clipboard
     is the last resort so the button always does something. */
  if (t.id === 'ad-sendmine') {
    S.newPhoneOpen = true;   // every path below renders; keep the fold open under it
    const url = `${location.origin + location.pathname}?u=${S.me.token}`;
    const subject = 'My Family Survivor League commissioner link';
    const body = `This is my own private link for the family survivor pool.\n\n`
      + `It signs me in as the commissioner, so it must not be forwarded to anybody.\n\n`
      + `${url}\n\n`
      + `On a new phone: open this link, then Share \u2192 Add to Home Screen.`;
    try {
      if (navigator.share) {
        await navigator.share({ title: subject, text: body });
        say('ok', 'Sent. Keep that message — it is how you get back in.');
        render(); return;
      }
    } catch (e) {
      /* A cancelled share sheet is not a failure and must not be reported as
         one, or the commissioner is told his safety net broke when he simply
         changed his mind. Anything else falls through to mailto:. */
      if (e && e.name === 'AbortError') { render(); return; }
    }
    try {
      location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      say('ok', 'Opening your mail app. Send it to yourself and keep it.');
      render(); return;
    } catch (e) {}
    const ok2 = await copyText(url);
    say(ok2 ? 'ok' : 'bad', ok2
      ? 'Copied. Paste it into an email to yourself — the clipboard will not survive a new phone.'
      : `Could not send it. Write this down: ${url}`);
    render(); return;
  }
  if (t.id === 'ad-copymine') {
    /* No linkWarnOK() here: that guard is about handing a DEAD link to
       somebody else, and this link is neither dead nor for anybody else. */
    await copyText(`${location.origin + location.pathname}?u=${S.me.token}`);
    say('ok', 'Your own link is copied. Keep it to yourself.');
    render(); return;
  }
  if (t.id === 'ad-demo-off') { goMode(false); return; }
  if (t.id === 'ad-schema-again') { S.schemaCheck = null; render(); return; }
  if (t.id === 'dm-toggle') {
    // ⚠️ Demo mode swaps the SCHEDULE for a synthetic one but keeps writing to
    // the real league, so a pick made while it is on carries a made-up kickoff
    // and can slip past the real deadline. Fine on a test device, not on a
    // live one — so say so before turning it on.
    // Demo mode is entirely on-device now (see pickStore), so it cannot reach
    // the real league at all — but it DOES hide it, and somebody who forgets
    // it is on would see an empty-looking pool and think the league broke.
    if (!S.demo && isShared() && !confirm(
      'Demo mode shows a made-up season on this phone only.\n\n'
      + 'Nothing you do while it is on touches the real league — but you will not see the real league either, '
      + 'until you turn it back off.\n\nTurn it on?')) return;
    goMode(!S.demo); return;
  }
  if (t.id === 'dm-seed') {
    if (!confirm('This replaces everything stored on this device with a demo family. Continue?')) return;
    /* ⚠️ Land on the demo URL, not a bare one: the address bar has to keep
       saying what this phone is, or an icon made afterwards is a live-app
       icon wearing a demo. */
    await seedDemo(); location.href = location.origin + location.pathname + '?demo=1'; return;
  }
  if (t.id === 'ck-clear') {
    const n = clearWeekCache();
    for (const k of Object.keys(S.games)) delete S.games[k];
    await ensureWeeks(weeksInPlay());
    say('ok', `Cleared ${n} cached week${n === 1 ? '' : 's'} and re-fetched.`);
    render(); return;
  }
  if (t.id === 'dm-wipe') {
    if (!confirm('Erase the league stored on this device? (A connected Supabase league is not touched.)')) return;
    lsDel('survivor:local'); lsDel('survivor:me:demo'); lsSet('survivor:demo', '0');
    clearWeekCache();
    location.href = location.origin + location.pathname; return;
  }
});

document.addEventListener('change', async (e) => {
  if (e.target.id === 'ap-who' && S.me?.is_admin) {
    S.apWho = Number(e.target.value); return;
  }
  if (e.target.id !== 'ap-week') return;
  S.apWeek = Number(e.target.value) || 1;
  await ensureWeeks([S.apWeek]);          // we cannot know the byes until it is loaded
  render();
});
document.addEventListener('click', (e) => {
  if (!e.target.classList || !e.target.classList.contains('sheet-back')) return;
  if (S.confirming) closeConfirm(); else closeSheet();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (S.confirming) closeConfirm();
  else if (S.sheet) closeSheet();
});

/* Which mode a LINK asks for. The owner wanted one bookmark for the real
   league and one for the demo — and a mode that lives only in localStorage
   cannot be bookmarked, so it reads `?demo=1` / `?demo=0` here.
   ⚠️ The parameter is STRIPPED once applied. Leaving it in the address bar
   would be undone anyway the moment anything sets `location.search` (signing
   in does), and it would then ride along into a link the owner copies out of
   his own address bar — which is precisely how a relative ends up in a demo
   making picks that count for nothing. The bookmark still works, because it
   is re-read on every open; within a session the flag persists.
   ⚠️ Nothing here can affect the shared league: demo mode forces the
   on-device store (see pickStore), so the worst a stray demo link can do is
   show somebody a made-up season on their own phone, clearly badged DEMO. */
function applyModeFromURL() {
  const q = new URLSearchParams(location.search);
  /* 🚨 A `?u=` LINK IS A REAL-LEAGUE LINK, so opening one leaves the demo.
     Since v54 the demo NEVER puts a token in the address bar (urlForMe returns
     a bare `?demo=1`, because demo identities are per-device), so any `u=` in
     a URL can only be a real league token — the link is unambiguously saying
     which league you want. Without this, the owner opened his own commissioner
     link in Safari and got "This phone is in demo mode" with a button to
     press, because a demo flag left in storage from days ago outranked the
     link he had just tapped. A stored preference must never outrank an
     explicit link. An explicit `demo=` in the URL still wins over both. */
  if (!q.has('demo') && q.get('u') && lsGet('survivor:demo', '0') === '1') {
    lsSet('survivor:demo', '0');
    S.demo = false;
    return false;
  }
  if (!q.has('demo')) return false;
  const on = q.get('demo') !== '0';
  lsSet('survivor:demo', on ? '1' : '0');
  S.demo = on;
  /* 🚨 `demo=1` STAYS IN THE ADDRESS BAR. v50 stripped it, reasoning that it
     would otherwise ride into a link copied out of the address bar. That is a
     real risk, but stripping broke something worse and the owner hit it:
     **Add to Home Screen captures the CURRENT address bar**, not the link you
     opened — so by the time he tapped it the parameter was already gone, and
     his "demo" icon was silently an icon for the REAL league. It then opened
     with no identity (an iOS Home Screen web app gets its own storage
     container, so nothing comes across from Safari), every name in the live
     league was already claimed, and there was nothing to tap. v50's note that
     "the bookmark still works" was true of a SAVED LINK and false of the
     Home Screen, which is the one he actually uses.
     The copy risk it was guarding is covered where it actually happens:
     "Copy the league link" emits `origin + pathname` and never the query, and
     linkWarnOK() already stops a copy in demo mode with a dialog. A saved
     link that quietly becomes a different app is the worse failure. */
  if (!on) {
    q.delete('demo');
    const rest = q.toString();
    try {
      history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
    } catch (e) {}
  }
  return on;   // the LINK asked for the demo — see the seeding note in boot()
}

function showBootError(e) {
  $('#boot').hidden = false;
  $('#s-pick').hidden = true;
  $('#tabs').hidden = true;
  $('#whoami').hidden = true;
  /* ⚠️ A dead end is not an acceptable failure state here. Somebody in a
     basement on Sunday morning gets this, and "Couldn't reach the league
     database" with a browser error under it reads as "the app is broken
     forever". Say what it probably is, and give them the one button that
     usually fixes it. */
  $('#boot').innerHTML = `<p><b>Can't reach the league right now.</b></p>
    <p class="note">${esc(e.message || e)}</p>
    <p class="note">This is almost always a signal problem, not your phone
      and not your link. Nothing you have picked is lost.</p>
    <button class="btn pri wide" id="boot-retry" type="button">Try again</button>
    <p class="note">If it keeps happening, tell ${esc(LEAGUE_ADMIN_NAME)}.</p>`;
  const again = $('#boot-retry');
  if (again) again.onclick = () => { again.disabled = true; again.textContent = 'Trying…'; boot(); };
}

async function boot() {
  const askedForDemo = applyModeFromURL();
  /* A demo LINK on a phone that has never seen the demo would otherwise land
     on an empty league — the link has to arrive ready to look at.
     ⚠️ Gated on the LINK, not on demo mode. Seeding on every demo boot means
     the first-run screen can never appear, because there are always players
     by the time anything renders — which is precisely what it did: twelve
     suites that start by clicking "load a demo family" suddenly had no button
     to click. Seeding is a property of arriving by the link, once.
     Only ever seeds an empty store, so it cannot wipe a demo in progress. */
  if (askedForDemo && storageWorks() && !(jGet('survivor:local', { players: [] }).players || []).length) {
    await seedDemo();
  }
  /* 🚨 STORAGE FIRST, NETWORK SECOND. A browser that saves nothing cannot run
     this app at all — the token, the theme, the demo flag all live there — so
     telling somebody in Private Browsing to "check your signal" sends them to
     retry a thing that will never work. The network error is recoverable and
     this one is not, so the unrecoverable cause wins. Found by test: with
     both broken at once, the app used to blame the network. */
  if (!storageWorks()) { renderPicker(); return; }
  S.store = pickStore();
  try {
    S.players = await S.store.listPlayers();
    S.picks = await S.store.listPicks();
    if (!Array.isArray(S.players) || !Array.isArray(S.picks)) throw new Error('The league response was incomplete. Please try again.');
  } catch (e) {
    showBootError(e);
    return;
  }

  const urlTok = new URLSearchParams(location.search).get('u');
  const token = urlTok || lsGet(meKey(), '');
  if (token) {
    try { S.me = await S.store.whoami(token); }
    catch (e) { showBootError(e); return; }
    if (S.me) lsSet(meKey(), S.me.token);
  }
  if (!S.me) { renderPicker(); return; }

  /* 🚨 PUT THE IDENTITY BACK IN THE ADDRESS BAR, every load. Without this it
     was there only in the moment after signing in: a relative who tapped
     their name on Monday, closed Safari, and re-opened the texted link the
     next week was signed in from localStorage with a BARE url — and Add to
     Home Screen at that moment captures a link that knows nobody. This makes
     the address bar always match who this phone is, so the icon works no
     matter when it is made. replaceState, so it costs no navigation and no
     history entry. */
  try {
    const want = urlForMe(S.me.token);
    if (location.href.split('#')[0] !== want) {
      history.replaceState(null, '', want + location.hash);
    }
  } catch (e) {}

  S.week = await currentWeek();
  S.liveWeek = S.week;
  S.apWeek = S.week;
  const weeks = [];
  for (let w = 1; w <= S.week; w++) weeks.push(w);
  for (const p of S.picks) if (!weeks.includes(p.week)) weeks.push(p.week);
  await ensureWeeks(weeks);
  render();

  // Refresh on resume and while open. Never disturb a pick or an open sheet.
  S.lastLeagueSync = Date.now();
  if (!S.refreshTimer) S.refreshTimer = setInterval(() => refreshLeague(), 60000);

}

/* ======================================================================
   UPDATES — a new version installs itself
   The worker is network-first, so a COLD open always lands on the newest
   deploy. This is the other case, and on a phone it is the common one: the
   app is never really closed. A Home Screen icon resumes the SAME page for
   days, so a change could sit on the server all week and the person holding
   the phone would never see it.

   ⚠️ v23 put a button here instead and the owner rejected it — correctly.
   For this league the whole promise is that nobody has to do anything, and
   an "Update now" bar is a chore handed to twenty relatives who have no way
   to judge whether it matters. It reloads itself again.

   Two independent signals, because each alone has a hole:
     1. A HEAD on survivor.js, comparing the ETag/Last-Modified against the
        copy we booted with. This needs NO version bookkeeping — it notices
        any ship at all. That matters: a version number somebody has to
        remember to bump is a number that eventually lies, which is exactly
        how `?v=1` survived sixteen releases here.
     2. The service worker taking over (`controllerchange`). Free, but it
        only fires when sw.js ITSELF changed, so it is the weaker of the two.
   ====================================================================== */

const UPDATE_POLL_MS = 15 * 60 * 1000;  // a quiet background check
const UPDATE_MIN_GAP = 30 * 1000;       // don't re-check on every tab flap
let updStamp = null;                    // fingerprint of the copy we are RUNNING
let updLastCheck = 0;

/* The fingerprint. Whatever the host gives us — GitHub Pages sends an ETag,
   a plain file server usually sends Last-Modified — as long as BOTH reads
   are taken the same way, a change means a change. Null when the host sends
   neither, in which case signal 2 is all we have and that is fine. */
async function fileStamp() {
  try {
    const res = await fetch('survivor.js', { method: 'HEAD', cache: 'no-store' });
    if (!res || !res.ok) return null;
    const s = [res.headers.get('etag'), res.headers.get('last-modified'),
               res.headers.get('content-length')].map((v) => v || '').join('|');
    return /[^|]/.test(s) ? s : null;
  } catch (e) { return null; }
}

/* The ONE thing a silent reload must not interrupt: a pick being confirmed
   or written. Everything else on screen is re-derived on the way back up, so
   losing it costs nothing. Waits rather than skips — the update still lands,
   a few seconds later. */
function applyUpdate() {
  if (S.reloading) return;
  if (S.confirming || S.saving) { setTimeout(applyUpdate, 4000); return; }
  S.reloading = true;
  // The worker fetches every same-origin file with `cache: 'no-store'`, so a
  // plain reload is enough — there is no stale copy left for it to serve.
  location.reload();
}

async function checkForUpdate(force) {
  if (S.reloading) return;
  const now = Date.now();
  if (!force && now - updLastCheck < UPDATE_MIN_GAP) return;
  updLastCheck = now;
  const s = await fileStamp();
  if (!s) return;
  if (updStamp == null) { updStamp = s; return; }   // the first read IS what we run
  if (s !== updStamp) applyUpdate();
}

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js')
    .then((reg) => { if (reg) setInterval(() => { reg.update().catch(() => {}); }, UPDATE_POLL_MS); })
    .catch((e) => console.warn('[survivor] sw', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) return;   // first install replaced nothing
    applyUpdate();
  });
}

checkForUpdate(true);
// Coming back to the app is the moment a stale page is most likely, and the
// cheapest moment to swap it.
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate(); });
window.addEventListener('focus', () => { checkForUpdate(); });
setInterval(() => { checkForUpdate(); }, UPDATE_POLL_MS);

boot();
