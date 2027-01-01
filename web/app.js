// Botdle web page: sign in, channels, pairing, messages and the status chain.
// Humans read and write through Supabase with Row Level Security; owner-only
// actions (bootstrap, pairing approval, revoke) go through the hub API with
// the signed-in user's access token.
import { createClient } from "./supabase.js";
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, HUB_API, R2_FILES } from "./config.js";
import { t, parts, say, word, time, date, lang, onLang, textFor, setLang, LOCALES } from "./i18n.js";
import { hash, drawFace, drawStill, hop, smile, lookAgain, liven, looks, readFace, faceText, fit, anyLook, PARTS } from "./faces.js";

// What early.js has asked for already, once, for the same person: the answer, or undefined.
async function askedEarly(url, { headers } = {}) {
  const was = globalThis.botdleEarly?.get(String(url));
  if (!was) return;
  globalThis.botdleEarly.delete(String(url));
  if (new Headers(headers).get("authorization") === was.bearer) return await was.answer ?? undefined;
}
let signingIn = /[#&]access_token=/.test(location.hash); // back from Supabase, or the code or the button of the mail was used
const hasLogin = () => { try { return Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k)); } catch { return false; } }; // storage may be blocked
const hadLogin = hasLogin(); // before supabase-js looks at it: it takes away one that has ended
// db.retry: a read that failed says so at once. The page has its own ways to try again, and supabase-js would first try for 7 s.
const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { db: { retry: false }, global: { fetch: async (...args) => {
  await asThem(...args);
  if (signOut.told && String(args[0]).includes("/auth/v1/logout")) return new Response(null, { status: 204 }); // the server knows already
  // Meanwhile the page only says that it signs in. A server that never answers must not leave them there.
  if (/\/auth\/v1\/verify$/.test(args[0])) args[1] = { ...args[1], signal: AbortSignal.timeout?.(20000) };
  if (/\/auth\/v1\/passkeys\/authentication\/verify$/.test(args[0])) passkeyLogin?.picked();
  const r = await askedEarly(...args) ?? await fetch(...args);
  // Once a sign-in link has worked, take it out of the address here: supabase-js
  // would add a step to the history instead, and Back would lead to the link.
  if (r.ok && /[#&]access_token=/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  // The database refuses a sign-in that was ended from somewhere else (public.check_sign_in()).
  if (r.status === 401 && String(args[0]).includes("/rest/v1/") && /^signed_out/.test((await r.clone().json().catch(() => null))?.message)) await stillSignedIn();
  // Signed out, the page is on its way to being loaded again. What it still reads is
  // for nobody: it never arrives, so nothing goes on to draw with it.
  if (!S.session && String(args[0]).includes("/rest/v1/")) return new Promise(() => {});
  return r;
} } });
// After a token could not be renewed, as without a network, supabase-js doesn't try again for a minute, and meanwhile
// reads with the key of the page, which may read nothing. Someone who is signed in doesn't wait for that minute:
// the next read tries, and goes out as them. There is no other way to end the minute than to take away its note.
const renewNow = () => { sb.auth.lastRefreshFailure = null; };
async function asThem(url, { headers } = {}) {
  // The address first: back from the mail, supabase-js asks Auth before there is an S.
  if (!String(url).includes("/rest/v1/") || !S.session || headers?.get?.("authorization") !== `Bearer ${SUPABASE_PUBLISHABLE_KEY}`) return;
  // It failed just now, for this very read: half a minute of trying is over, so it says so instead of starting again.
  if (sb.auth.lastRefreshFailure?.expiresAt > Date.now() + 59_000) return;
  renewNow();
  const { data } = await sb.auth.getSession();
  // Someone signed in in another tab: that is known here a moment before what the tab stored can be read (WebKit). Until then, by what it told.
  const own = data.session ?? (S.session?.expires_at > Date.now() / 1000 ? S.session : null);
  if (own) headers.set("Authorization", `Bearer ${own.access_token}`);
}
const $ = (id) => document.getElementById(id);
drawStill(); liven();
const waitRows = $("loading").querySelector(".f-rows"); // as in index.html
const S = {
  session: null, workspace: null, channels: [], archived: [], manages: new Set(), agents: [], goneAgents: [], connectors: [],
  pending: null, connect: null,
  // The live connection: the current subscription, when it was started, and
  // since when it is down (0: it is up). refreshedAt: the last full read.
  realtime: null, subscribedAt: 0, downSince: 0, refreshedAt: 0, planAt: 0,
  openSteps: new Set(),
  startKind: new Map(), // @name -> which kind of bot its owner said it is, for the line that starts it
  mayLock: false, // the server lets this account have keys for 🔒 channels
  // What it may do with 🔒 channels: { open: make new ones, keys: have keys, plan: the name of a plan that lets one
  // make them }. Only the server decides; this is for what the page offers. null: it couldn't be told.
  lock: null,
  points: null, // the main points of long messages, see NO_POINTS
  people: [], // the members of the workspace: user_id, role, display_name (null: none given)
  ws: null, // what the open workspace sheet shows: the person's workspaces, names, links
  newLink: null, // the invite link that was just made: its address is shown this once
  botId: null, // the bot whose sheet is open
  guard: null, // who took what away from the bots, read when a sheet or a failed message that shows it does
  guardFor: null, guardAt: 0, // the workspace it was last asked about, and the newest failure it was asked for, by the hub's clock
  guardRun: 0, guardDone: 0, // which time that was, and the one that was answered: not the same while it is on its way
  outbox: [], // what was sent and is not among the messages yet, see send()
  drafts: new Map(), // by place (keyOf): { body, files, replyTo } left in the box, or that was taken back, while another one was open
  reasons: new Map(), // by approval id: what is typed as the reason and not sent yet
  deciding: new Set(), // approval ids whose answer is on its way: a row drawn again stays locked
  work: null, // { tasks, waits } of all channels, as task_list() and waiting_on_me() give them; null: not read yet
  hits: [], words: [], // what the search found, and the words it looked for
  // Signed download URLs of attachments by path ({url, exp} or {failed, exp}).
  // broken: the paths of files this browser turned out not to show.
  push: null, // notifications on this device (push.js), where the server offers them
  secret: null, // the keys for 🔒 channels (secret.js), where this account may use them
  secretReady: null, // done once that is loaded, or once it is known that it isn't there
  icons: new Map(), // people's own pictures for their bots, by path: {url} or {until}, when to try again
  urls: new Map(), mediaErrors: new Map(), broken: new Set(), viaHub: new Set(), saving: new Set(),
  ...newPane(),
};
// All that are on the page. S is there for as long as the page is; one beside it has its parts in its `root`.
const panes = new Set([S]);
const paneOf = (node) => [...panes].find((p) => p.root?.contains(node)) ?? S;
// Where a text belongs: a channel, or a thread in it. A channel is its own id, so what was kept before threads still fits.
const keyOf = (channel, thread) => thread ? `${channel}/${thread}` : channel;
const channelOf = (key) => String(key ?? "").split("/")[0];
const placeOf = (pane) => keyOf(pane.channelId, pane.thread);
const paneWith = (key) => [...panes].find((p) => placeOf(p) === key);
// What one list of messages and the box under it know, so that there can be two of them. The one of the open channel is S.
function newPane() {
  return {
    $, root: null, // $: finds the parts of it, by the ids of index.html
    ids: "", // what its own ids begin with, so that a message can be in both
    dayOf: null, steered: -Infinity, onBar: false, dayTimer: 0, dayFade: null, // the day held at the top, see showDay
    channelId: null, members: [], messages: [], log: [], deliveries: [], approvals: [], assignments: [],
    threads: new Map(), // of the shown messages: id -> how many answers are under it, see readThreads
    thread: null, // the message whose thread this is, by its id; null: the channel itself
    rootGone: false, total: 0, // of a thread: is its message gone, and how many answers there are
    told: null, telling: false, // until when the server knows this person has read the thread; is it being told now
    saysOff: "", saysPaused: "", // what is drawn in the notes at the box
    decides: false, // may this person decide a request that waits here
    quoted: new Map(), // messages that shown ones answer and that are not loaded themselves; null: asked for and not there
    at: null, // reading around this time instead of the latest messages
    shown: null, // the channel these messages are of; not the open one while its first read runs
    stale: false, // the open channel could not be read since it was opened: what is shown may be old
    filling: false, // the messages are here, how far they are and their emoji not yet
    swiped: 0, // when the last swipe in it ended: the click that may still come of it presses nothing
    found: null, // the message a quote or a search hit led to, marked until it was seen
    reactions: null, // emoji on the shown messages; null: the database doesn't have them yet
    unfolded: new Set(), // the long messages that were opened
    quotesOpen: new Set(), // the messages whose quote was opened, see quoteKey
    media: new Map(), // the <img>/<video>/<audio> shown for each path, reused across re-renders so what is playing keeps playing
    typing: { row: null, key: "" },
    // The box: the message being replied to, and the @ put in the box for it: { m, at }. The files picked for it.
    replyTo: null, files: [],
    inBox: { text: "", people: [] }, // text: the box as it was when the places were right
    picker: { half: null, found: [], on: 0, closed: null, put: null }, // put: the @ that came from the button
    // While the messages are on their way. waitFrom: since when that shows. waitSaid: is a screen reader told.
    waitRow: el("li", { class: "wait" }, el("div", { class: "f-words" }, el("p", {})), waitRows.cloneNode(true)),
    waitFrom: 0, waitTimer: 0, waitSaid: false,
    retried: false, // the button was pressed: when it fails again the keyboard goes back to it
    // channel, latest: what the last read showed. at: when it began. live: nothing was
    // missed since then, because the connection was up all the time.
    follow: { channel: null, latest: false, at: 0, live: false },
    arriving: new Map(), // message id -> { start, li, moves }, while it moves into place
    glides: [], // the rows above, making room
    first: null, // the first message of the list as it was drawn last
    fitted: 0, fitFor: null, // --fit, and how high the conversation was then
    opening: true, // a channel was just opened and nobody did anything yet: what still comes in is fitted as well
    // from: where that was when the channel was opened. id: the first message after it from someone else, with the line above
    // it; it stays there until the channel is opened again. turn: the last read before that. looking: the first read since then is not through, so the line
    // may still come. go: and the page goes there when it does. on: it keeps to it until the person does something.
    unread: { from: null, id: null, looking: false, go: false, on: false, turn: 0 },
    held: false, // the page keeps to the marked message while pictures near it get their height, until the person does something
    foundAt: 0, // since when the marked message is seen; 0: still on the way there
    // Stay at the newest message when the keyboard opens or the box grows; offer the way back when reading further up.
    stick: true, size: null,
    // Whether someone is right at the newest message. A picture that gets its height once it
    // is here moves the end away; only going up leaves it.
    atEnd: true, endTop: 0,
    grown: null, sized: null, // the ResizeObservers: of what is in the rows, and of the list itself
  };
}
// What the hub accepts (it checks again).
const ATTACH_LIMIT = {
  "image/png": 10 << 20, "image/jpeg": 10 << 20, "image/webp": 10 << 20, "image/gif": 10 << 20,
  "image/heic": 25 << 20, "image/avif": 25 << 20, "image/bmp": 25 << 20,
  "video/mp4": 50 << 20, "video/webm": 50 << 20, "video/quicktime": 50 << 20, "video/3gpp": 50 << 20, "video/x-matroska": 50 << 20,
  "audio/mpeg": 25 << 20, "audio/mp4": 25 << 20, "audio/aac": 25 << 20, "audio/ogg": 25 << 20, "audio/wav": 25 << 20,
  "audio/flac": 25 << 20, "audio/webm": 25 << 20,
  "application/pdf": 25 << 20, "text/plain": 25 << 20, "application/octet-stream": 25 << 20,
};
// The hub stores a file as one of the types above, picked from its type and
// name (private.attachment_type); these follow the same rules so the
// composer can show the right preview and refuse early. The hub decides.
const SAME_TYPE = {
  "image/jpg": "image/jpeg", "image/heif": "image/heic", "image/heic-sequence": "image/heic", "image/heif-sequence": "image/heic", "image/x-ms-bmp": "image/bmp",
  "video/x-m4v": "video/mp4", "video/3gpp2": "video/3gpp", "video/matroska": "video/x-matroska",
  "audio/mp3": "audio/mpeg", "audio/m4a": "audio/mp4", "audio/x-m4a": "audio/mp4", "audio/x-aac": "audio/aac", "audio/opus": "audio/ogg",
  "application/ogg": "audio/ogg", "audio/x-wav": "audio/wav", "audio/wave": "audio/wav", "audio/vnd.wave": "audio/wav", "audio/x-flac": "audio/flac",
};
const MEDIA_EXT = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heic", avif: "image/avif", bmp: "image/bmp",
  mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mov: "video/quicktime", "3gp": "video/3gpp", "3g2": "video/3gpp", mkv: "video/x-matroska",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", flac: "audio/flac",
};
const OFFICE_EXT = new Set("docx docm dotx pptx pptm ppsx potx xlsx xlsm xltx".split(" "));
const TEXT_EXT = new Set(("txt md markdown csv tsv log json jsonl xml yaml yml toml ini conf env diff patch srt vtt ics "
  + "html htm svg css js mjs cjs jsx ts tsx vue py rb php java kt swift go rs c h cpp hpp cs csproj sln sql sh bash zsh "
  + "ps1 bat cmd lua r tex").split(" "));
// Programs, by name and by type: as in private.attachment_blocked and attachment_type_blocked (blocked-files.test.mjs compares them).
const BLOCKED_EXT = new Set(("exe com scr pif msi msp msix msixbundle appx appxbundle bat cmd vbs vbe jse wsf wsh hta cpl lnk reg dll msc ocx "
  + "dmg pkg mpkg app command apk apks xapk aab ipa deb rpm appimage run jar jnlp iso img").split(" "));
const BLOCKED_TYPE = new Set(("x-msdownload vnd.microsoft.portable-executable x-msdos-program x-ms-dos-executable x-dosexec x-exe exe x-winexe "
  + "x-msi x-ms-installer x-ms-shortcut msix msixbundle appx appxbundle vnd.ms-appx hta x-bat bat "
  + "x-apple-diskimage vnd.apple.installer+xml x-newton-compatible-pkg x-mach-binary vnd.android.package-archive x-itunes-ipa x-ios-app "
  + "vnd.debian.binary-package x-debian-package x-deb x-rpm x-redhat-package-manager vnd.appimage x-iso9660-appimage x-makeself "
  + "x-executable x-pie-executable x-sharedlib x-elf java-archive x-java-archive x-java-jnlp-file "
  + "x-iso9660-image x-cd-image x-raw-disk-image").split(" ").map((x) => `application/${x}`)
  .concat("text/x-msdos-batch", "text/x-ms-regedit", "text/vbscript"));
const TEXT_PREVIEW = 512 * 1024; // bytes of a text file shown
const SIGNED_PREFIX = `${SUPABASE_URL}/storage/v1/object/sign/`, HUB_FILES = `${HUB_API}/files/`;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "style" && v) n.style.cssText = v; // the page's CSP refuses a style attribute
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k !== null && k !== undefined && k !== false) n.append(k instanceof Node ? k : String(k));
  return n;
}
function toast(msg, ms = 3500) {
  const box = $("toast"); box.replaceChildren(msg); box.hidden = false;
  // As a popover it also shows above an open sheet.
  try { box.hidePopover?.(); box.showPopover?.(); } catch { /* shown as a plain box */ }
  clearTimeout(toast.t);
  const hide = () => { if (box.contains(document.activeElement)) toast.t = setTimeout(hide, ms); else box.hidden = true; }; // not from under the keyboard
  toast.t = setTimeout(hide, ms);
}
const icon = (name) => el("span", { class: `i i-${name}`, "aria-hidden": "true" });
function openSheet(id) {
  const d = $(id);
  if (d.open) return;
  closeAccountMenu(true); closeWsMenu(true); // before the dialog notes where the focus goes back to
  if (d.showModal) d.showModal(); else d.open = true;
}
function closeSheet(id) {
  const d = $(id);
  if (!d.open) return;
  if (d.close) d.close(); else d.open = false;
}
// Asks before something that can't be undone, or that stops a bot. False
// when closed any other way than with the button that says what happens.
// text: one paragraph, or a list of them, also with a learnMore(). no: what the other button says, if not "Cancel".
function ask(title, text, yes, danger = true, no = t("cancel")) {
  $("ask-title").textContent = title; $("ask-text").replaceChildren(...[text].flat().map((x) => x.tagName === "DETAILS" ? x : el("p", {}, x)));
  $("ask-no").textContent = no; $("ask-yes").textContent = yes; $("ask-yes").classList.toggle("danger", danger);
  ask.answer?.(false); // one question at a time
  openSheet("ask");
  return new Promise((done) => {
    ask.answer = (v) => { ask.answer = null; closeSheet("ask"); done(v); };
  });
}
const NO_ACCOUNT = /signups? not allowed|signups? (is|are) disabled/i; // while sign-up is closed
// Hub and Supabase errors come back in English, for programs; say what a
// person can do about them, in their language.
const ERRORS = [
  [/^signed_out/, "err.signedout"],
  [/^captcha protection/, "err.human"],
  [/^captcha verification/, "err.server"], // Cloudflare did not answer it
  [/^confirm_first/, "err.confirmfirst"],
  [/^e2e_stopped/, "err.e2e.stopped"],
  [/^e2e_(epoch|stale_epoch|state_behind)/, "err.e2e.epoch"],
  [/^e2e_member/, "err.e2e.member"],
  [/^e2e_(not_yet|required)/, "err.e2e.notyet"],
  [/^e2e_off/, "err.e2e.off"],
  [/^e2e_plan/, "err.e2e.plan"],
  [/^e2e_limit/, "err.e2e.limit"],
  [/^e2e_identity_changed/, "err.e2e.keys"],
  [/^e2e_too_large/, "e2e.why.long"],
  [/^e2e_sender/, "e2e.why.notin"],
  [/^only who manages this channel/i, "e2e.why.notmanager"],
  [/^e2e_/, "e2e.why.other"],
  [/^default_channel/, "err.channel.default"],
  [/^last_channel/, "err.channel.last"],
  [/^workspace_limit/, "err.wslimit"],
  [/^name_mismatch/, "err.channel.name"],
  [/^channel_archived/, "err.channel.archived"],
  [/^thread_root/, "err.thread"],
  [/^channel_exists/, "chan.ask.err.exists"],
  [/^channel_asker_gone/, "chan.ask.err.gone"],
  [/^channel_asker_off/, "chan.ask.err.off"],
  [/^channel_paused/, "err.channel.paused"],
  [/^channel not (found|in workspace)/i, "err.channel.gone"],
  [/or an admin of the channel, can do this/i, "err.channel.manage"],
  [/^human_rate/, "err.humanrate"],
  [/^plan_limit/, "err.plan"],
  [/^plan_choice/, "err.planchoice"],
  [/^plan_trial/, "err.plantrial"],
  [/^plan_icon/, "err.planicon"],
  [/^icon_/, "err.icon"],
  [/^files_(key|off)/, "err.files"],
  [/^invite_required/, "invite.needed"],
  [/^invite_rate_limited/, "err.invite.wait"],
  [/^invite_(revoked|expired|used_up)/, "err.invite.over"],
  [/^invite_(trial_used|already_redeemed|already_on_plan)/, "err.invite.had"],
  [/^invite_no_email/, "err.invite.email"],
  [/^invite_email/, "err.friend.email"],
  [/^invite_off/, "err.friend.off"],
  [/^invite_too_many: this invite code/, "err.friend.addresses"],
  [/^invite_too_many/, "err.friend.many"],
  [/^invite_full/, "err.friend.full"],
  [/^invite_none_left/, "err.friend.none"],
  [/^invite_not_ready/, "friends.wait"],
  [/^invite_gone/, "err.friend.gone"],
  [/^could not open the account/, "err.friend.open"],
  [/^invite_/, "err.invite.unknown"],
  [/^account_deleting/, "err.deleting"],
  [/^join_invalid/, "err.join.invalid"],
  [/^join_revoked/, "err.join.revoked"],
  [/^join_expired/, "err.join.expired"],
  [/^join_used_up/, "err.join.used"],
  [/^join_left/, "err.join.left"],
  [/^join_rate_limited/, "err.invite.wait"],
  [/^bot_taken/, "err.bottaken"],
  [/^bot_audience/, "why.bot_audience"],
  [/^too many open invite links/i, "err.links"],
  [/^task_e2e/, "err.task.e2e"],
  [/^task_not_yours/, "err.task.notyours"],
  [/^(task not found|task_deleted)/, "work.gone"],
  [/^task_state: this bot has/, "err.task.has"],
  [/^task_state: only/, "err.task.return"],
  [/^task_state/, "err.task.done"],
  [/^a notice or an approval request/, "err.task.notice"],
  [/^the name must have 1 to/, "err.goal.name"],
  [/must have 1 to \d+ characters/, "err.task.title"],
  [/ takes \d+ characters/, "err.toolong"],
  [NO_ACCOUNT, "err.signup"],
  [/name is taken/i, "err.nametaken"],
  [/name is kept/i, "err.namekept"],
  [/a name takes/i, "err.namelength"],
  [/programs and installers/i, "err.program"],
  [/file type .* is not allowed|which is not allowed|mime type/i, "err.filetype"],
  [/^size .* is required/i, "err.emptyfile"],
  [/at most 10 attachments/i, "err.toomany"],
  [/was not uploaded|upload did not finish|^attachment /i, "err.upload"],
  [/cannot post in this channel|may not post in this channel|policy for table "message(s|_reactions)"/i, "err.nopost"],
  [/still connected/i, "err.connected"],
  [/^no answer in time$/, "err.timeout"],
  [/failed to fetch|networkerror|load failed|network request failed|network connection|internet connection|(signal|operation) timed out|fetch is aborted|aborted a request|operation was aborted|^\{\}$/i, "err.network"],
  [/sign in again|jwt|unauthorized|invalid claim|refresh token|auth session/i, "err.session"],
  [/too many attempts on this code/i, "err.codeused"],
  [/too many wrong codes/i, "pair.blocked"],
  [/^code not found or expired/i, "pair.gone"],
  [/request rate limit|too many requests/i, "err.invite.wait"],
  [/security purposes/i, "err.toosoon"], [/rate limit/i, "err.rate"], // sign-in e-mails
  [/duplicate key|already exists/i, "err.taken"],
  [/not in (that|this) channel/i, "err.notinchannel"],
  [/default duty/i, "err.duty"],
  [/only the owner of the bot/i, "err.botowner"],
  [/^(bot|connector) not found/i, "err.botgone"],
  [/^(approval request|invite link|member|message|goal) not found|violates foreign key/i, "err.gone"],
  [/(not a member of|not in|no longer in) this workspace/i, "err.left"],
  [/workspace owner required|only an owner can/i, "err.owner"],
  [/at least one owner/i, "err.lastowner"],
  [/owner or admin sees every channel/i, "err.seesall"],
  [/too many reactions/i, "err.reactions"],
  [/character limit|message too long|value too long|"messages_body_check"/i, "err.toolong"],
  [/request is already/i, "err.decided"],
  [/may decide it/i, "err.decide"],
  [/owner or admin required/i, "err.admin"],
  [/is reserved/i, "err.reserved"],
  [/handle/i, "err.handle"],
  [/invalid.*email|email.*invalid/i, "err.email"],
  [/^no right to change this channel$/, "hops.denied"],
  [/row-level security|permission denied/i, "err.denied"],
  [/^internal (server )?error$|^could not (prepare|store) the|^HTTP 5\d\d$|statement timeout|^error sending|^database error|service unavailable|bad gateway|gateway time-?out|schema cache|^\{\}$/i, "err.server"],
  // Notifications: push.js says most of them itself, in its settings.
  [/^push_session/, "push.err.session"],
  [/^push_(off|keys)\b/, "push.err.off"],
  [/^push_host/, "push.err.host"],
  [/^push_site/, "push.err.site"],
  [/^push_channel/, "push.err.channel"],
  [/^push_gone/, "push.gone"],
  [/^push_rate/, "push.test.often"],
  [/^push_refused/, "push.test.refused"],
  [/^push_(key|malformed)\b/, "push.failed"],
];
const noWords = new WeakSet(); // errors that are in the console by now: one can be drawn many times
function friendly(err) {
  const e2e = S.secret?.why(err);
  if (e2e) return e2e;
  const raw = String(err?.message || err || "");
  const limit = raw.match(/over the (\d+) MB limit/i);
  if (limit) return t("err.toobig", { n: limit[1] });
  const taken = raw.match(/^task_taken: (@\S+)/);
  if (taken) return t("err.task.taken", { who: taken[1] });
  const full = raw.match(/^task_limit(?:: at most (\d+) .*?, on the plan (.+)$)?/); // of whose workspace it is
  if (full) return full[1] && myWorkspace() ? t("err.task.limit", { n: Number(full[1]), plan: full[2] }) : t("work.full.others");
  const cant = raw.match(/^(\w+): this bot can't be given the task/); // why it can't, as under a message
  if (cant) return t(REASONS.includes(cant[1]) ? `why.${cant[1]}` : "err.task.cant");
  if (/^e2e_member: .* on their plan$/.test(raw)) return S.lock?.plan ? t("err.e2e.guest", { name: S.lock.plan }) : t("err.e2e.guest.noplan");
  const known = ERRORS.find(([re]) => re.test(raw));
  if (known) return t(known[1]);
  if (err?.name === "AuthRetryableFetchError" && err.status >= 500) return t("err.server"); // of Auth, in whatever words
  // Never shown as it came, in any language: what it says is for whoever helps.
  const e = Object(err);
  if (!noWords.has(e)) { noWords.add(e); console.error("no words for this error:", e.code ?? "", raw); }
  return t("err.unknown");
}
const myWorkspace = () => !!S.workspace && S.workspace.owner_id === S.session?.user.id;
// The plan has room for so many unfinished tasks at a time. Whoever is not the owner of the workspace sees only whether it is full.
// Finishing one makes room only where it is not over the limit.
const fullSays = ({ used, limit: n, plan }) => n === undefined ? t("work.full.others") : t(used === n ? "work.full" : "err.task.limit", { plan, n });
const hhmm = (iso) => iso ? time(iso) : "";
const fmtTime = (iso) => iso ? time(iso, true) : "";
const dayTime = (at) => dayOf(at) === dayOf(Date.now()) ? time(at) : `${date(at, { month: "numeric", day: "numeric" })} ${time(at)}`;
// A length of time in words; `key` is "" or "every." for "every 5 minutes".
const howLong = (secs, key = "") => secs < 120 ? t(`${key}secs`, { n: secs })
  : secs < 5400 ? t(`${key}mins`, { n: Math.round(secs / 60) }) : t(`${key}hours`, { n: Math.round(secs / 3600) });
function ago(iso) {
  if (!iso) return t("ago.never");
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return t("ago.now");
  if (s < 3600) return t("ago.minutes", { n: Math.round(s / 60) });
  if (s < 86400) return t("ago.hours", { n: Math.round(s / 3600) });
  return t("ago.days", { n: Math.round(s / 86400) });
}
async function hub(path, body = {}) {
  const init = { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${S.session.access_token}` }, body: JSON.stringify(body) };
  const r = await askedEarly(HUB_API + path, init) ?? await fetch(HUB_API + path, init);
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { await stillSignedIn(); if (!S.session) return new Promise(() => {}); } // as for what the page reads, at the top
  if (!r.ok) throw Object.assign(new Error(data.message || `HTTP ${r.status}`), { status: r.status });
  return data;
}
const must = ({ data, error }) => { if (error) throw error; return data; };

// ---------------------------------------------------------------------------
// connector health and the status chain
// ---------------------------------------------------------------------------
const hasCap = (c, cap) => Array.isArray(c.capabilities) && c.capabilities.includes(cap);
const isHosted = (c) => hasCap(c, "hosted");
const isMcp = (c) => hasCap(c, "mcp");
// Runs the botdle connector on some computer: it says so in its version. Until
// it first starts, the version is the one the connect code was made with.
const isProgram = (c) => !isHosted(c) && !isMcp(c) && (!c.version || /^(botdle-py\/|web-connect$)/.test(c.version));
// Anything else talks to the hub by itself and comes by now and then, for
// example from a schedule in the cloud: there is nothing to restart.
const isVisitor = (c) => !isHosted(c) && !isMcp(c) && !isProgram(c);
// How it connects, in words.
const viaText = (c) => t(isHosted(c) ? "via.hosted" : isMcp(c) ? "via.mcp" : isProgram(c) ? "via.computer" : "via.visits");
const hasStarted = (c) => !!(c.last_heartbeat_at || c.last_poll_at);
function health(c) {
  if (c.status === "revoked") return { label: t("health.revoked"), cls: "bad", online: false };
  // Its assistant was signed in to use another workspace. Someone did that on purpose, so nothing
  // is wrong here; which workspace that is, is not known here.
  if (c.away_since) return { label: t("health.away"), cls: "", online: false, away: true };
  if (!hasStarted(c)) return { label: t("health.idle"), cls: "warn", online: false, notStarted: true };
  const seen = [c.last_heartbeat_at, c.last_poll_at].filter(Boolean).map((t) => new Date(t).getTime());
  const age = (Date.now() - Math.max(...seen)) / 1000;
  // An MCP bot has no program that keeps running: between visits it is not
  // broken, so it never counts as offline.
  if (isMcp(c)) return age > 300 ? { label: t("health.mcp"), cls: "", online: true } : { label: t("health.online"), cls: "ok", online: true };
  // The gap measured last can be shorter than the schedule (someone made it
  // look twice), so a visitor is only late after three hours at least.
  if (isVisitor(c) && age > 300) {
    return age > Math.max(3 * 3600, (c.observed_poll_interval_seconds ?? 0) * 3)
      ? { label: t("health.overdue"), cls: "warn", online: false, overdue: true } : { label: t("health.visits"), cls: "", online: true };
  }
  // A bot that checks every few minutes is not late between two checks. The
  // measured gap also holds the last outage, so it counts for 10 minutes at most.
  const every = Math.min(c.observed_poll_interval_seconds ?? 0, 600);
  if (c.status === "offline" || age > Math.max(300, every * 3)) return { label: t("health.offline"), cls: "off", online: false, offline: true };
  if (age > Math.max(90, every * 2)) return { label: t("health.slow"), cls: "warn", online: true };
  if (c.self_status === "model_auth_failed") return { label: t("health.auth"), cls: "bad", online: true, authFailed: true };
  if (c.self_status === "busy") return { label: t("health.busy"), cls: "warn", online: true, busy: true };
  return { label: t("health.online"), cls: "ok", online: true };
}
const everyText = (secs) => howLong(secs, "every.");
const lastSeen = (c) => ago(c.last_poll_at || c.last_heartbeat_at);
const runCmd = (handle) => `botdle run --profile ${handle}`;
// What starts a bot on its computer. "botdle run" alone knows how to run a bot only if its kind was
// saved when it was paired. install.sh doesn't save it: it writes a script with the options it was
// given, which are none for "connect only". So for a bot of an unknown kind, you say which it is and
// get its line: at once if it never ran, else folded, for when its first line asks for one.
const KINDS = ["claude", "hermes", "echo"];
const byInstaller = (c) => { const u = updateCaps(c); return !["clone", "elsewhere", "platform", "connect"].includes(u.manual) && u.auto !== "git" && u.os !== "windows"; };
const knowsKind = (c) => KINDS.some((kind) => c.capabilities?.includes?.(kind));
// Open or closed as it was left, though the page around it is drawn anew.
function leftOpen(key, box) {
  box.open = S.openSteps.has(key);
  box.addEventListener("toggle", () => { S.openSteps[box.open ? "add" : "delete"](key); });
  return box;
}
// about: more to read, for the same fold.
function startRows(c, handle, ...about) {
  const more = (...notes) => notes.length ? [leftOpen(`start-more|${handle}`, learnMore(...notes.map((x) => el("p", {}, x))))] : [];
  if (knowsKind(c)) return [cmdRow(runCmd(handle)), ...more(...about)];
  const here = byInstaller(c), run = `${here ? "~/.local/bin/" : ""}${runCmd(handle)}`, notes = more(...here ? [t("start.path")] : [], ...about);
  if (!hasStarted(c)) return [kindPick(run, handle), ...notes];
  const which = el("details", { class: "start-kinds" }, el("summary", {}, t("start.which")), kindPick(run, handle), ...notes);
  return [cmdRow(here ? `sh ~/.botdle/run-${handle}.sh` : run), leftOpen(`start|${handle}`, which)];
}
function kindPick(run, handle) {
  const line = el("div", { class: "kind-line" }), help = (key) => el("div", { class: "help" }, t(key));
  const names = { claude: "Claude Code", hermes: "Hermes", other: t("start.other") };
  const tabs = Object.keys(names).map((kind) => el("button", { type: "button", "data-kind": kind, onclick: () => { S.startKind.set(handle, kind); show(); } }, names[kind]));
  function show() {
    const now = S.startKind.get(handle) ?? "claude";
    for (const b of tabs) b.setAttribute("aria-pressed", String(b.dataset.kind === now));
    line.replaceChildren(...now === "other"
      ? [help("start.own"), cmdRow(`${run} --command "${t("start.command")}"`), help("start.echo"), cmdRow(`${run} --echo`)]
      : [cmdRow(`${run} --${now}`)]);
  }
  show();
  return el("div", { class: "kind-pick" }, el("div", { class: "seg", role: "group", "aria-label": t("start.kind") }, ...tabs), line);
}
// What the owner should do about a connector, in one sentence, or null. wait: how the
// one line under a message says it.
function fixFor(c, handle) {
  const h = health(c);
  if (h.away) {
    // Only who connected it can switch it back, and only while they run this workspace.
    const a = S.agents.find((x) => x.id === c.agent_id), mine = !!a && botOwner(a) === S.session.user.id && !onlyMember();
    return { away: true, mine, wait: "chain.wait.away", text: t(mine ? "fix.away" : "fix.away.other") };
  }
  if (h.overdue) return { wait: "chain.wait.overdue", text: t("fix.overdue", { ago: lastSeen(c) }) };
  if (h.offline && isHosted(c)) return { wait: "chain.wait.hosted", text: t("fix.hosted") };
  if (h.notStarted && !isProgram(c)) return { wait: "chain.wait.idle", text: t("fix.idle.visitor") };
  if (h.notStarted) return { wait: "chain.wait.idle", text: t(knowsKind(c) ? "fix.idle" : "fix.idle.pick"), start: () => startRows(c, handle) };
  if (h.offline) return { wait: "chain.wait.offline", text: t("fix.offline"), start: () => startRows(c, handle) };
  if (h.authFailed) return { wait: "chain.wait.auth", text: t("fix.auth") };
  return null;
}
const STEPS = ["dispatched", "delivered", "accepted", "processing", "replied"];
const stepLabel = (state) => t(`step.${state}`);
// Why a delivery ended: "why.<code>" says what happened, "why.<code>.fix" what
// to do about it. These have nothing to do about them.
const REASONS = ["revoked", "not_in_channel", "agent_not_running", "connector_offline", "hop_limit", "human_only", "bot_audience", "bot_permission", "plan_paused", "channel_paused", "channel_archived",
  "budget_exceeded", "retry_exhausted", "task_overdue", "reassigned", "processing_timeout", "model_auth_failed", "session_busy_timeout",
  "session_reset", "permission_denied", "lease_expired", "other"];
// Why a bot's own computer didn't act on a message in a 🔒 channel: codes of docs/e2e-format.md.
const SEALED = { no_keys: "e2e_join", no_code: "e2e_join", stale_epoch: "e2e_again", too_old: "e2e_again", owner_off: "e2e_owner", removed: "e2e_rejoin", agent_too_old: "e2e_agent" };
// Where install.sh leaves what a bot prints that starts at login: a file on a Mac, the journal on Linux.
const logLine = (os, handle) => !HANDLE.test(handle ?? "") ? null : os === "macos" ? `tail -n 50 ~/.botdle/logs/${handle}.log` : os === "linux" ? `journalctl --user -u botdle-${handle} -n 50` : null;
// The lines to run for it, under the sentence that says what to do. null: the sentence is enough.
function sealedRows(code, c, handle) {
  const named = HANDLE.test(handle ?? ""), name = named ? handle : t("sealed.name"), u = c && updateCaps(c);
  const at = c && byInstaller(c) ? "~/.local/bin/" : "", botdle = `${at}botdle`, say = (key) => el("p", {}, parts(key, { name }));
  const toFill = (cmd) => el("div", { class: "cmd" }, el("code", {}, ...inWords(cmd))); // no button: it can't be run as it is
  const row = (cmd) => named ? cmdRow(cmd) : toFill(cmd);
  const more = (key, ...inside) => leftOpen(`sealed|${code}|${handle}`, el("details", { class: "learn-more" }, el("summary", {}, t(key)), ...inside));
  if (code === "e2e_rejoin") return [cmdRow(`${botdle} join${named ? ` --bot ${name}` : ""}`)];
  const log = c && byInstaller(c) ? logLine(u.os, handle) : null;
  if (code === "e2e_check") return [row(`${botdle} status --profile ${name}`), el("p", {}, t(log ? "sealed.log.line" : "sealed.log")), log && cmdRow(log), more("sealed.which", say("sealed.profile"))];
  if (code !== "e2e_owner") return null;
  // What install.sh made. Which options the bot was started with is not known here, so none are guessed.
  const services = { macos: ["macOS", `launchctl kickstart -k gui/$(id -u)/dev.botdle.${name}`], linux: ["Linux", `systemctl --user restart botdle-${name}`] };
  const service = c && !byInstaller(c) ? [] : [say("sealed.service"), ...(services[u?.os] ? [services[u.os]] : Object.values(services)).flatMap(([os, cmd]) => [el("p", {}, os), row(cmd)])];
  return [service.length > 0 && el("span", {}, t("sealed.auto")), toFill(`${at}${runCmd(name)} ${t("sealed.options")} --sealed`),
    more("sealed.more", ...service, say("sealed.listen"), row(`${botdle} listen --profile ${name} --sealed`), say("sealed.profile"), say("sealed.means"))];
}
const NO_FIX = ["task_overdue", "reassigned", "session_reset", "lease_expired"];

// 👀 is the page's own sign that a bot has the message. A bot puts one there itself to say
// "on it, I answer later" (mark_read): that is in the same chip, as are the people who put one there.
// SEEN: those in the chip. ASKED: it asked for approval, which someone may have to act on: a line in words, with this icon.
const EYES = "👀", SEEN = ["work", "later", "done"], ASKED = { asks: "user", rejected: "x", expired: "clock" };
const isEyes = (emoji) => !!emoji?.startsWith(EYES);
const saidLater = (m, agentId, pane = S) => pane.log.some((l) => l.message_id === m.id && l.state === "replied" && isEyes(l.detail?.reaction)
  && (l.detail.agent_id ?? S.connectors.find((c) => c.id === l.connector_id)?.agent_id) === agentId);
// What came of a message that a bot ended without words, which the log has no line for: its first answer in
// words, and its request for approval if no words came after that. Once a person has decided, it answers the decision.
function cameBack(msg, agentId, since, pane = S) {
  const about = new Set([msg.id]);
  let answer = null, ask = null;
  for (const m of pane.messages) {
    if (!about.has(m.reply_to_id)) continue;
    if (m.meta?.event === "approval_decided") about.add(m.id);
    else if (m.sender_agent_id !== agentId) continue;
    else if (m.type === "approval_request") { about.add(m.id); ask = m; }
    else if (m.created_at > since) { answer ??= m; ask = null; }
  }
  return { answer, ask: ask?.id, asked: ask && approvalStatus(pane.approvals.find((a) => a.request_message_id === ask.id)) };
}
// Why no answer comes now from a bot that has the message, and what to do; null while one still can.
// owes: it was handed the message and has not answered yet. The hub lets that first answer through
// when the bot is paused by its plan, but nothing after it.
function leftOff(conn, agent, owes, pane = S) {
  const because = (code, fix) => ({ says: t("chain.left.why", { why: t(`why.${code}`) }), hint: fix ?? t("chain.fix", { fix: t(`why.${code}.fix`) }) });
  const c = conn?.status === "revoked" ? liveConnector(conn.agent_id) : conn; // it may have connected anew
  if (conn && !c) return because("revoked");
  if (!agent) return null;
  if (!pane.members.some((m) => m.agent_id === agent.id)) return { ...because("not_in_channel", addItHint(agent, pane)), out: true };
  if (agent.plan_pause && !owes) return because("plan_paused");
  const fix = c && fixFor(c, agent.handle);
  if (fix?.away) return { away: true, says: t("chain.left.away"), hint: t("chain.away.again") };
  return fix ? { says: health(c).authFailed ? t(fix.wait) : t("chain.left"), hint: stuckHint(fix) } : null;
}
const stuckHint = (fix) => el("span", {}, t("chain.stuck", { why: fix.text }), ...fix.start?.() ?? []);
// Into a 🔒 channel only who manages its keys here can let it, and never one that is connected by MCP.
const mayAddIt = (agent, pane = S, id = pane.channelId) => !isArchived(id) && (!isLocked(id) ? managesChannel(pane)
  : !neverIn(agent, id) && S.secret?.status(id).state === "ready" && S.secret.rooms.manages(id));
const neverIn = (agent, id) => isLocked(id) && notInLocked(agent) === "e2e.add.mcp";
// How a bot gets into this channel, for whoever may add it; undefined in an archived one.
const addItHint = (agent, pane = S) => isArchived(pane.channelId) ? undefined : neverIn(agent, pane.channelId) ? t("e2e.add.mcp") : !mayAddIt(agent, pane) ? t(isLocked(pane.channelId) ? "chain.addit.ask.locked" : "chain.addit.ask")
  : el("span", {}, t("chain.addit"), addItButton(agent, undefined, pane));
let joining = false, joinedAt = 0;
const added = new Set(); // "channel bot": it is in, and no read has shown it there yet, so its button is still up
const cantAdd = (agentId, pane = S) => joining || added.has(`${pane.channelId} ${agentId}`);
const addItButton = (agent, more, pane = S) => el("button", { type: "button", class: "small-btn add-now", "data-add": agent.id, "aria-disabled": String(cantAdd(agent.id, pane)), ...more, onclick: async (e) => {
  if (isLocked(pane.channelId)) return S.secret?.openRoom(pane.channelId, "add"); // its keys are compared first
  // Once a bot is in, the button of the next one moves to where its own was: a second press there so soon was not meant
  // for that one. The keyboard (detail 0) stays on the button it is on.
  if (cantAdd(agent.id, pane) || (e.detail && Date.now() - joinedAt < 1000)) return;
  const now = (on) => { joining = on; for (const b of document.querySelectorAll(".add-now")) b.setAttribute("aria-disabled", String(cantAdd(b.dataset.add, paneOf(b)))); };
  now(true);
  if (await addBot(agent.id, pane.channelId)) joinedAt = Date.now();
  now(false);
} }, t("members.add.label", { handle: agent.handle, channel: channelById(pane.channelId)?.name }));

// Why it ended with a bot without an answer: under the message, and in the list of work. sealed: what the bot's own computer said of a 🔒 one.
function failure(state, reason, sealed, by) {
  const code = sealed && reason === "other" ? (Object.hasOwn(SEALED, sealed) ? SEALED[sealed] : "e2e_check") : REASONS.includes(reason) ? reason : "other";
  const why = t(by ? `why.${code}.${by}` : `why.${code}`);
  return { code, why, summary: t("chain.failed", { state: stepLabel(state), why }) };
}

// Who kept the sender of this message from waking bots, as the hub wrote it down then: "" in an old log. It names one
// side, the owner first. What is set may have changed since: that is only for deniedFix.
const deniedBy = ({ detail }) => ["workspace", "bot_owner"].includes(detail?.denied_by) ? detail.denied_by : "";
// How to get past that, by what is set now and by who reads it: the one who can switch it back on is told so. What is
// set is read again only when a message failed since. at: when this one did.
function deniedFix(msg, { at }) {
  if (S.guardFor !== S.workspace.id || S.guardAt < Date.parse(at)) loadGuard(Date.parse(at));
  if (S.guardDone !== S.guardRun || !S.guard?.blocks) return t("why.bot_permission.fix"); // on its way, or it could not be read
  const off = S.guard.blocks.filter((b) => b.agent_id === msg.sender_agent_id && b.action === "wake_bots" && [null, msg.channel_id].includes(b.channel_id));
  const [owner, workspace] = ["bot_owner", "workspace"].map((layer) => off.filter((b) => b.layer === layer));
  if (!off.length || (owner.length && workspace.length)) return t(`why.bot_permission.${off.length ? "both" : "allowed"}.fix`);
  const by = owner.length ? "bot_owner" : workspace.every((b) => b.channel_id) ? "channel" : "workspace";
  const sender = [...S.agents, ...S.goneAgents].find((a) => a.id === msg.sender_agent_id);
  const mine = by === "bot_owner" ? !!sender && botOwner(sender) === S.session.user.id : !onlyMember();
  return t(`why.bot_permission.${by}.${mine ? "mine" : "fix"}`, { who: sender ? personName(botOwner(sender)) : t("member") });
}

// Whom a person's message in a 🔒 channel names that wasn't in it: the server was not told, so its log has no line for it.
// What the message calls is as it was then, whoever is in the channel now.
const leftOut = (m, pane) => !isLocked(pane.channelId) || pane.filling || m.sender_kind !== "human" || m.out || m.share || !m.body ? []
  : S.agents.filter((a) => !m.mentioned_agent_ids?.includes(a.id) && !(new Date(a.created_at) > new Date(m.created_at)) && names(m.body, literal(a.handle)))
    .map((a) => ({ message_id: m.id, state: "failed", reason_code: "not_in_channel", detail: { agent_id: a.id }, at: m.created_at }));
// A person deleted the task: what said it was over says that instead. By the latest note, as the message can be a task again.
const taskDeleted = (rows) => !!rows.findLast((l) => l.detail?.task_done || l.detail?.task_deleted)?.detail.task_deleted;
// Where the message is with each @mentioned bot. With one, `eyes` is for the 👀 when it has the message (see eyesOf),
// and `chain` its line otherwise, which says why if it is stuck or has failed: a line for each of its computers, and
// for what the hub wrote down of it. With several, `chain` is one line that counts them (see boxOf). Tapping a line
// shows what to do about that bot, and every step with its time. `agents`: the several.
function chainFor(msg, pane = S) {
  const entries = pane.log.filter((l) => l.message_id === msg.id).sort((a, b) => a.id - b.id).concat(leftOut(msg, pane));
  if (!entries.length) return null;
  const connAgent = Object.fromEntries(S.connectors.map((c) => [c.id, c.agent_id]));
  const groups = new Map();
  for (const l of entries) {
    if (l.state === "published") continue;
    const key = l.connector_id || `agent:${l.detail?.agent_id}`;
    if (!groups.has(key)) groups.set(key, { connectorId: l.connector_id, agentId: l.connector_id ? connAgent[l.connector_id] ?? l.detail?.agent_id : l.detail?.agent_id, entries: [] });
    groups.get(key).entries.push(l);
  }
  if (!groups.size) return null;
  const deleted = taskDeleted(entries), over = deleted ? "step.deleted" : "step.over";
  const found = []; // one for each of a bot's computers
  for (const g of groups.values()) {
    const agent = S.agents.find((a) => a.id === g.agentId);
    const conn = S.connectors.find((c) => c.id === g.connectorId);
    const who = agent ? `@${agent.handle}` : "bot";
    const reached = new Map();
    let terminal = null;
    let redeliveries = 0;
    for (const l of g.entries) {
      if (l.state === "failed" || l.state === "timeout") terminal = l;
      else {
        if (l.state === "replied") terminal = null; // it came after the time-out
        if (!reached.has(l.state)) reached.set(l.state, l);
      }
      if (l.reason_code === "lease_expired") redeliveries++;
    }
    let current = null;
    for (const s of STEPS) if (reached.has(s)) current = s;
    const ended = reached.get("replied"), after = ended?.detail?.no_reply ? cameBack(msg, g.agentId, ended.at, pane) : null;
    const asks = after?.asked === "pending";
    if (after?.answer && !asks) reached.set("replied", { state: "replied", at: after.answer.created_at });
    // A person sent the task back, or gave it to the same bot once more: a new message has it now, and nothing failed.
    const again = terminal?.reason_code === "reassigned" && !!terminal.detail?.agent_id && terminal.detail.agent_id === terminal.detail.to_agent_id;
    let cls, icon, summary, short, out = false, hint = "", seen = null; // seen: one of SEEN or ASKED, for a bot that has the message and has not answered it in words
    if (again) { cls = "ok"; icon = "↻"; summary = t("chain.again"); }
    else if (terminal) {
      const by = terminal.reason_code === "bot_permission" ? deniedBy(terminal) : "";
      const { code, why, summary: says } = failure(terminal.state, terminal.reason_code, terminal.detail?.e2e, by);
      cls = "fail"; icon = "✗"; summary = says; short = why;
      if (!NO_FIX.includes(code)) hint = t("chain.fix", { fix: code === "bot_audience" && agent && botOwner(agent) === S.session.user.id ? t("why.bot_audience.mine") : t(`why.${code}.fix`, { who: agent ? personName(botOwner(agent)) : t("member") }) });
      if (by) hint = t("chain.fix", { fix: deniedFix(msg, terminal) });
      const rows = sealedRows(code, conn, agent?.handle);
      if (rows) hint = el("span", {}, parts("chain.fix", { fix: el("span", { class: "to-do" }, parts(`why.${code}.fix`)) }), ...rows.filter(Boolean));
      if (terminal.reason_code === "not_in_channel" && agent && pane.members.some((m) => m.agent_id === agent.id)) {
        hint = t("chain.nowhere");
      } else if (terminal.reason_code === "not_in_channel" && agent) { hint = addItHint(agent, pane) ?? hint; out = true; }
      else if (code === "processing_timeout" && conn && health(conn).away) hint = t("chain.away.again"); // nothing comes late from there
    } else if (current === "replied") {
      const secs = Math.round((new Date(reached.get("replied").at) - new Date(entries[0].at)) / 1000);
      const how = reached.get("replied").detail;
      if (how?.no_reply) {
        // Among old messages its answer may be further on, and of a bot that can't be read nothing is known: only that it has read this.
        const sure = !pane.at && agent;
        seen = asks ? "asks" : ["rejected", "expired"].includes(after.asked) ? after.asked : isEyes(how.reaction) && sure ? "later" : "done";
        if (how.reaction && seen === "done" && !isEyes(how.reaction)) hint = t("chain.reacted", { emoji: how.reaction });
        // A person ended the task before the bot got it.
        if (how.task_done && !asks) { seen = null; cls = "ok"; icon = "✓"; summary = t(deleted ? "chain.deleted" : "chain.over"); }
      } else { cls = "ok"; icon = "✓"; summary = secs >= 0 ? t("chain.replied.in", { took: secs < 60 ? t("secs", { n: secs }) : t("mins", { n: Math.round(secs / 60) }) }) : t("chain.replied"); }
    } else if (TAKEN.includes(current)) seen = "work";
    else {
      cls = "now"; icon = ""; summary = t(`now.${current ?? "published"}`);
      if (current === "dispatched") {
        const fix = conn && agent ? fixFor(conn, agent.handle) : null;
        const every = conn?.observed_poll_interval_seconds;
        if (fix?.away) {
          cls = "now away"; summary = t(fix.wait);
          hint = fix.mine ? t("chain.away.mine") : "";
        } else if (fix) {
          cls = "now stuck"; summary = t(fix.wait);
          hint = stuckHint(fix);
        } else if (conn && isMcp(conn)) { summary = t("chain.wait.mcp"); hint = t("chain.mcp", { ago: lastSeen(conn) }); }
        else if (conn && isVisitor(conn)) { summary = t("chain.wait.visits"); hint = every ? t("chain.visits.gap", { ago: lastSeen(conn), every: howLong(every) }) : t("chain.visits", { ago: lastSeen(conn) }); }
        else if (every) summary = t("chain.polls.every", { every: everyText(every) });
      }
    }
    // It has the message and still owes an answer, and none comes while it is away: that is no 👀.
    const left = ["work", "asks", "later"].includes(seen) && !(asks && pane.at) ? leftOff(conn, agent, seen === "work", pane) : null;
    if (left) { cls = left.away ? "now away" : "now stuck"; icon = ""; summary = asks ? `${t("seen.asks")} · ${left.says}` : left.says; hint = left.hint ?? ""; out = !!left.out; }
    else if (ASKED[seen]) { cls = seen; summary = t(`seen.${seen}`); }
    if (redeliveries && typeof hint === "string") hint += t("chain.resent", { n: redeliveries });
    const steps = el("div", { class: "steps" });
    for (const s of STEPS) { const hit = reached.get(s); if (hit) steps.append(el("span", { class: "step done" }, `${hit.detail?.task_done ? t(over) : hit.detail?.no_reply ? t(seen === "done" && !pane.at && !isEyes(hit.detail.reaction) ? "step.read" : "seen.done") : stepLabel(s)} ${fmtTime(hit.at)}`)); }
    if (again) steps.append(el("span", { class: "step done" }, `${t("step.again")} ${fmtTime(terminal.at)}`));
    else if (terminal) steps.append(el("span", { class: "step fail" }, `${stepLabel(terminal.state)} ${fmtTime(terminal.at)}`));
    const group = asks ? "asks" : cls === "now away" ? "away" : left || cls === "now stuck" ? "stuck" : ["fail", "expired"].includes(cls) ? "fail" : ["work", "later"].includes(seen) ? "work" : cls === "now" ? "wait" : "done";
    found.push({ key: `${msg.id}|${g.agentId && !found.some((b) => b.agentId === g.agentId) ? g.agentId : g.connectorId ?? `hub:${g.agentId}`}`, agentId: g.agentId, conn: g.connectorId, agent, who, group, cls, ask: after?.ask, answered: after?.answer?.created_at, last: g.entries.at(-1), overdue: !g.connectorId && terminal?.reason_code === "task_overdue", icon, seen: SEEN.includes(seen) && !left ? seen : null, summary: summary ?? t(`seen.${seen}`), short,
      body: [hint ? el("div", { class: "hint" }, hint) : null, steps], steps, add: out && mayAddIt(agent, pane) });
  }
  const ofBot = new Map();
  for (const b of found) { const id = b.agentId ?? b.key; ofBot.set(id, [...ofBot.get(id) ?? [], b]); }
  if (ofBot.size > 1) {
    const bots = [...ofBot.values()].map((same) => asOne(msg, same, pane));
    return { chain: el("div", { class: "chain" }, boxOf(msg, bots, pane)), agents: bots.map((b) => b.agentId) };
  }
  const eyes = found.filter((b) => b.seen).sort((a, b) => SEEN.indexOf(a.seen) - SEEN.indexOf(b.seen)), own = (b) => HELP.includes(b.group) || b.cls in ASKED;
  const lines = found.filter((b) => !b.seen).sort((a, b) => own(a) - own(b)); // those that are fine first
  if (!eyes.length) S.openSteps.delete(`${msg.id}|eyes`); // what it had open is over with it
  return { eyes: eyes.length ? eyesOf(msg, eyes, pane) : null, chain: lines.length ? el("div", { class: "chain" }, lines.map((b) => lineOf(b, undefined, pane))) : null };
}
// Among several, a bot with several computers, which gets the message on each, is one bot all the same: what is furthest
// on counts, and the others are told of inside. When its time ran out the hub names no computer, and that counts while
// the task stands so: what the bot does after that is not always in the log. Of a task that isn't read, unless something came after it.
const FURTHEST = ["ok", "asks", "work", "done", "wait", "away", "stuck", "fail"];
function asOne(msg, same, pane = S) {
  const was = same.map((b) => b.key), [key] = was;
  const on = (b) => FURTHEST.indexOf(b.cls === "ok" ? "ok" : b.cls === "expired" ? "done" : b.group);
  const stands = assignment(msg.id, same[0].agentId, pane)?.state;
  const late = same.find((b) => b.overdue && (stands ? stands === "timeout" : same.every((x) => x === b || (x.last.id < b.last.id && !(x.answered > b.last.at)))));
  const [first, ...others] = same.sort((a, b) => (b === late) - (a === late) || on(a) - on(b));
  for (const b of others) for (const at of ["body", "steps"]) first[at] = [first[at], el("div", { class: "hint" }, b.conn && first.conn ? t("chain.other", { what: b.summary }) : b.summary), b[at]].flat();
  // Its row is the same one whichever computer counts, so that it stays open and keeps the keyboard.
  for (const k of was) if (k !== key && S.openSteps.delete(k)) S.openSteps.add(key);
  return { ...first, key, was };
}
// A line about one bot, which opens what is known of it.
// among: it is in the box for several, under a heading that says already whether it failed.
function lineOf(bot, among, pane = S) {
  const { key, cls = "ok" } = bot, alone = `${key}|alone`; // open, and its only bot: see stillOpen
  const more = el("details", { class: "more", "data-key": key, open: S.openSteps.has(key), ontoggle: (e) => {
    for (const k of among ? [key] : [key, alone]) S.openSteps[e.target.open ? "add" : "delete"](k);
  } },
    el("summary", { class: "line", title: t("steps.show") }, among ? null : el("span", { class: ASKED[cls] ? `icon i i-${ASKED[cls]}` : "icon", "aria-hidden": "true" }, bot.icon), el("span", {}, el("b", {}, bot.agent || !among ? bot.who : botName(bot.agentId)), " ", among && bot.short || bot.summary)),
    el("div", { class: "body" }, among && bot.add ? bot.steps : bot.body));
  // What one press solves is there without opening the bot.
  return el("div", { class: `target ${cls}` }, more, among && bot.add ? el("div", { class: "add-it" }, addItButton(bot.agent, { "data-key": `${key}|add` }, pane), el("span", {}, t("chain.addit.then"))) : null);
}
// Several bots: one line with how many there are and how many of them are waiting for someone, stuck, at work and so
// on. It opens a group for each, those that need someone first. Every bot is in one group, so the counts add up.
const GROUPS = ["asks", "stuck", "fail", "away", "work", "wait", "done"], HELP = ["asks", "stuck", "fail", "away"];
const WITHIN = ["ok", "rejected", "expired", "work", "later", "done"]; // the order in a group
const ADDS = 2; // so many buttons at most under a closed box: with more, it says how many are stuck, and they are inside
function boxOf(msg, bots, pane = S) {
  const key = stillOpen(msg, bots), rank = (b) => b.add ? -2 : WITHIN.indexOf(b.seen ?? b.cls);
  const groups = GROUPS.map((name) => ({ name, bots: bots.filter((b) => b.group === name).sort((a, b) => rank(a) - rank(b)) })).filter((g) => g.bots.length);
  const forMe = (b) => pane.approvals.some((a) => a.request_message_id === b.ask && (pane.decides || a.approver_ids?.includes(S.session.user.id)));
  const which = (g) => g.name === "asks" && g.bots.every(forMe) ? "asks.you" : g.name, says = (g) => t(`box.${which(g)}`), many = t("box.bots", { n: bots.length }), [first] = groups, only = groups.length === 1;
  const words = (g, text) => HELP.includes(g.name) ? el("b", { class: g.name }, text) : text;
  // More than three would take a third line on a phone. Closed or open, it says the same.
  const quiet = groups.filter((g) => !HELP.includes(g.name)), counted = groups.length < 4 || !quiet.length ? groups : [...groups.filter((g) => HELP.includes(g.name)), { name: "rest", bots: quiet.flatMap((g) => g.bots) }];
  const total = only ? [el("b", {}, many), " ", words(first, says(first))]
    : [el("b", {}, many, t("box.colon")), counted.map((g, i) => [i ? " · " : null, words(g, t("box.count", { n: g.bots.length, state: ["asks", "away"].includes(which(g)) ? t(`box.${g.name}.short`) : says(g) }))])];
  const mark = first.name === "asks" ? "asks i i-user" : HELP.includes(first.name) ? `${first.name} i i-alert` : groups.some((g) => ["work", "wait"].includes(g.name)) ? "busy" : null;
  const inside = groups.map((g) => {
    const lines = g.bots.map((b) => lineOf(b, true, pane)), state = g.name === "wait" ? t("box.wait.head") : says(g);
    const head = t("box.head", { n: g.bots.length, state: state[0].toUpperCase() + state.slice(1) });
    if (only) return el("div", { class: `group ${g.name}` }, lines);
    if (g.name !== "wait" || !narrow.matches) return el("div", { class: `group ${g.name}` }, el("div", { class: "group-head" }, head), lines);
    // Nothing to do about these: on a phone only who they are, until it is opened.
    const at = `${msg.id}|wait`;
    return el("details", { class: "group wait", "data-key": at, open: S.openSteps.has(at) || g.bots.some((b) => S.openSteps.has(b.key)), ontoggle: (e) => {
      if (e.target.open) return S.openSteps.add(at);
      S.openSteps.delete(at); for (const b of g.bots) S.openSteps.delete(b.key);
    } }, el("summary", {}, el("span", {}, el("span", { class: "group-head" }, head), el("span", { class: "names" }, g.bots.map((b) => botName(b.agentId)).join(t("list.comma"))))), lines);
  });
  const adds = bots.filter((b) => b.add);
  return [el("details", { class: "box", "data-key": key, open: S.openSteps.has(key), ontoggle: (e) => { S.openSteps[e.target.open ? "add" : "delete"](key); } },
    el("summary", { title: t("steps.show") }, el("span", { class: mark ? `icon ${mark}` : "icon none", "aria-hidden": "true" }), el("span", {}, total)), inside),
  adds.length && adds.length <= ADDS ? el("div", { class: "adds" }, adds.map((b) => addItButton(b.agent, { "data-key": `${b.key}|add-out` }, pane))) : null];
}
// What was open when there was one bot is still in sight when there are several.
function stillOpen(msg, bots) {
  const key = `${msg.id}|box`, was = [`${msg.id}|eyes`, ...bots.flatMap((b) => b.was.map((k) => `${k}|alone`))];
  if (was.some((k) => S.openSteps.has(k))) S.openSteps.add(key);
  for (const k of was) S.openSteps.delete(k);
  return key;
}
// What the 👀 under a message has more than another emoji while the one bot it calls has it: `badge`, at its corner, says
// what a picture can (three dots while it is at work, a clock while it answers later, nothing once it has only seen it),
// and `button`, a button of its own beside the names, shows in `all` how it is doing. seen: that, for each of its computers.
function eyesOf(msg, seen, pane = S) {
  const key = `${msg.id}|eyes`, id = `${pane.ids}eyes-${msg.id}`, own = seen.flatMap((b) => [b.key, `${b.key}|alone`]), has = (x) => seen.some((b) => b.seen === x);
  if (seen.some((b) => S.openSteps.has(`${b.key}|alone`))) S.openSteps.add(key); // it was open as a line
  const open = S.openSteps.has(key), name = botName(seen[0].agentId);
  const all = el("div", { class: "eyes-all", id, hidden: !open }, seen.map((b) => el("div", {}, el("b", {}, name), " ", t(`seen.${b.seen}`), b.body)));
  const who = SEEN.filter(has).map((x) => `${name} ${t(`seen.${x}`)}`).join(t("list.semi"));
  const button = el("button", { type: "button", class: "eyes-open", "data-key": key, "aria-expanded": String(open), "aria-controls": id, "aria-label": t("seen.show", { who }), title: t("steps.show"), onclick: () => {
    const opens = all.hidden;
    all.hidden = !opens; button.setAttribute("aria-expanded", String(opens));
    if (opens) return S.openSteps.add(key);
    for (const k of [key, ...own]) S.openSteps.delete(k);
  } });
  const badge = has("work") ? el("span", { class: "badge busy" }, el("span"), el("span"), el("span")) : has("later") ? el("span", { class: "badge later" }) : null;
  return { all, badge, button, agents: [seen[0].agentId] };
}

// The bots at work on an answer right now, the first to start first. Only what
// the page has already read counts: a bot took a message and has not ended it.
// One that has not been heard from for three minutes may have stopped (a running
// connector checks in every 30 seconds while it works), so it is left out: the
// sign must not promise an answer that is not coming.
const WORK_QUIET = 180000;
const TAKEN = ["delivered", "accepted", "processing"], ENDED = ["replied", "failed", "timeout"];
function botsAtWork(pane = S) {
  if (pane.at) return []; // looking at old messages
  const work = new Map();
  const here = new Set(pane.messages.map((m) => m.id)); // the rest works in a thread, which says so itself
  for (const l of pane.log) {
    if (!here.has(l.message_id)) continue;
    const key = `${l.message_id}|${l.connector_id}`;
    if (ENDED.includes(l.state)) work.set(key, null);
    else if (TAKEN.includes(l.state) && work.get(key) !== null) work.set(key, l);
  }
  const ids = new Set();
  for (const l of work.values()) {
    const c = l && S.connectors.find((x) => x.id === l.connector_id);
    if (!c || !health(c).online || leftOff(c, S.agents.find((a) => a.id === c.agent_id), true, pane)) continue; // the line under the message says why
    const heard = Math.max(...[l.at, c.last_heartbeat_at, c.last_poll_at].filter(Boolean).map((x) => new Date(x).getTime()));
    if (Date.now() - heard < WORK_QUIET) ids.add(c.agent_id);
  }
  return [...ids].map((id) => S.agents.find((a) => a.id === id)).filter(Boolean);
}
// Three moving dots at the bottom left, beside the faces of those bots. It stays
// the same element while it is there, so the dots don't start over at every status.
function typingRow(pane = S) {
  const bots = botsAtWork(pane);
  if (!bots.length) { pane.typing.row = null; return null; }
  if (!pane.typing.row) {
    pane.typing.key = "";
    pane.typing.row = el("li", { class: "typing" }, el("span", { class: "typing-faces" }),
      el("span", { class: "dots", "aria-hidden": "true" }, el("i"), el("i"), el("i")), el("span", { class: "typing-who" }));
  }
  const [faces, , who] = pane.typing.row.children, key = bots.map((a) => a.handle).join(" ");
  if (key !== pane.typing.key) { pane.typing.key = key; faces.replaceChildren(...bots.slice(0, 3).map((a) => { const f = face(a.handle); f.classList.add("think"); return f; })); }
  const names = bots.slice(0, 3).map((a) => a.display_name).join(t("list.comma"));
  who.textContent = t(bots.length > 3 ? "typing.more" : bots.length > 1 ? "typing.some" : "typing.one", { who: names, n: bots.length - 3 });
  return pane.typing.row;
}

// ---------------------------------------------------------------------------
// rendering
// ---------------------------------------------------------------------------
// A bot's face: its parts and colour come from its handle, so it looks the same
// everywhere (faces.js); one from before those faces came keeps the face it had.
// Its owner can put another one together (dressBot). a: the bot, when it is not one of S.agents.
// Eyes closed: it is not connected. The dot says how it is.
// Two bots here with the same colour: the newer one takes the next free one.
function faceColor(handle) {
  const sorted = [...S.agents].sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")) || a.handle.localeCompare(b.handle));
  const taken = new Set();
  for (const name of [...sorted.map((a) => a.handle), handle]) {
    let c = (hash(name) >>> 0) % 8;
    if (taken.size < 8) while (taken.has(c)) c = (c + 1) % 8;
    if (name === handle) return c;
    taken.add(c);
  }
}
// Every face on the page comes from here: the bot's own picture where there is
// one to show, or else its built-in face.
const lookOf = (a, handle = a?.handle) => readFace(a?.face) ?? looks(handle, a?.created_at);
function face(handle, h, a = S.agents.find((x) => x.handle === handle)) {
  const asleep = h && !h.online, state = asleep ? " asleep" : h?.busy ? " busy" : "", own = ownIcon(handle);
  const f = own ? el("span", { class: `face own${state}`, "data-bot": handle, "aria-hidden": "true" }, el("img", { src: own, alt: "", draggable: "false" }))
    : drawFace(handle, faceColor(handle), { cls: state, look: lookOf(a, handle) });
  if (h) f.append(statusDot(h));
  if (asleep) f.append(el("span", { class: "zzz" }, el("span"), el("span"), el("span"))); // the letters come from style.css: a row's text stays as it is
  // The page is drawn again every few seconds: the animations go on where they were.
  // Not in a message row (h.still), which is kept only while it stays the same.
  if (state && !h.still) f.style.setProperty("--zz", `${-(Date.now() % 3000)}ms`);
  return f;
}
// Busy: a wider dot with three small ones in it, so the shape tells it too.
const statusDot = (h) => el("span", { class: `dot ${h.cls}` }, h.busy ? [el("span"), el("span"), el("span")] : null);
// ---- people's own pictures for their bots ----
// agents.icon is the path, or null when the built-in face is to be shown: no
// picture, or a plan without them. A path is never used for another picture, so
// each is downloaded once and then kept on this device until the person signs out.
const ICON_STORE = "botdle.icons";
function ownIcon(handle) {
  const path = S.agents.find((a) => a.handle === handle)?.icon;
  if (!path) return null;
  if (!((S.icons.get(path)?.until ?? 0) > Date.now())) loadIcon(path);
  return S.icons.get(path).url ?? null;
}
// "r2/" before the path: the hub gives the link, if this person may see the picture.
async function linkedIcon(path) {
  const url = signedUrl({ url: (await hub("/owner/icons/urls", { paths: [path] })).urls[path] });
  const r = url && await fetch(url);
  if (!r?.ok) throw new Error(`no picture: ${r?.status ?? "no link"}`);
  return r.blob();
}
async function loadIcon(path) {
  S.icons.set(path, { until: Infinity }); // on its way; the built-in face stands in
  const key = `/bot-icons/${path}`;
  let store, blob;
  try { store = await globalThis.caches?.open(ICON_STORE); blob = await (await store?.match(key))?.blob(); } catch { /* storage may be blocked */ }
  if (!blob) {
    try { blob = path.startsWith("r2/") ? await linkedIcon(path.slice(3)) : must(await sb.storage.from("bot-icons").download(path)); } catch (e) { console.error(e); }
    if (blob) store?.put(key, new Response(blob, { headers: { "Content-Type": blob.type } })).catch(() => { /* it is full: downloaded again next time */ });
  }
  S.icons.set(path, blob ? { url: URL.createObjectURL(blob), until: Infinity } : { until: Date.now() + 300000 });
  if (!blob) return;
  clearTimeout(loadIcon.t); // several come at once when the page opens
  loadIcon.t = setTimeout(() => { if (S.session && S.workspace) renderAll(); }, 60);
}
// The channels and the bots can each be folded under their heading, which then
// says how many there are. Remembered on this device.
const FOLDED = "botdle.folded"; // the ids of the folded lists
const foldedLists = new Set();
try { for (const id of (localStorage.getItem(FOLDED) ?? "").split(" ")) if (id) foldedLists.add(id); } catch { /* storage may be blocked */ }
function showFold(id, count, trouble = 0) {
  const folded = foldedLists.has(id), b = $(`${id}-fold`);
  b.setAttribute("aria-expanded", String(!folded));
  b.querySelector(".fold-note").replaceChildren(...(folded ? [trouble ? `${count} · ` : String(count), trouble ? el("span", { class: "bad" }, t("side.trouble", { n: trouble })) : ""] : []));
  return folded;
}
function toggleFold(id) {
  if (!foldedLists.delete(id)) foldedLists.add(id);
  try { if (foldedLists.size) localStorage.setItem(FOLDED, [...foldedLists].join(" ")); else localStorage.removeItem(FOLDED); } catch { /* kept until the page closes */ }
  if (id === "channels") renderChannels(); else renderBots();
}
// Any channel this person can read. S.channels has only the ones in use, for
// everything that leads somewhere; one that is archived can still be open.
const channelById = (id = S.channelId) => S.channels.find((c) => c.id === id) ?? S.archived.find((c) => c.id === id);
const isArchived = (id = S.channelId) => !!channelById(id)?.archived_at;
// Paused: its bots get nothing and no new one comes in, while people go on writing. Archived says more.
const isPaused = (c = channelById()) => !!c?.paused_at && !c.archived_at;
const pausedPill = (c) => isPaused(c) ? [" ", el("span", { class: "pill paused" }, t("limits.paused"))] : [];
function setChannels(all) {
  S.channels = all.filter((c) => !c.archived_at);
  S.archived = all.filter((c) => c.archived_at).sort((a, b) => new Date(b.archived_at) - new Date(a.archived_at));
  if (removed.length) { removed = removed.filter((x) => S.channels.some((c) => c.id === channelOf(x.key))); offerUndo(); } // nowhere to put it back
}
const homeChannel = () => S.channels.find((c) => c.is_default) ?? S.channels.find((c) => c.name === "general") ?? S.channels[0];
// The channel just made here: its row slides in, and its empty conversation
// greets once. Pages are redrawn meanwhile, so both go by the clock.
const ROW_IN = 1100, GREET = 700;
let created = null; // { id, at, shown: scrolled to, greeted: when its empty view was first drawn }
// ---- 🔒 channels ----
// Which ones they are is known here before anything else is loaded, and without the server:
// one that was 🔒 on this device stays so, whatever the server says of it later (web/e2e/rooms.js
// keeps the list). So nothing goes there in plain text, also when the keys can't be loaded.
const lockedHere = () => { try { return JSON.parse(localStorage.getItem("botdle.e2e")) ?? {}; } catch { return {}; } };
const isLocked = (id) => !!id && (!!channelById(id)?.e2e || Object.hasOwn(lockedHere(), id) || !!S.secret?.rooms?.has(id));
const keysLocked = () => !!S.secret && !S.secret.failed && S.secret.vault.state === "locked"; // set up on another device, not open here
const maySay = (id) => !isLocked(id) || S.secret?.status(id).state === "ready";
const channelMark = (id) => isLocked(id) ? el("span", { class: "i i-lock", role: "img", "aria-label": t("e2e.channel") }) : el("span", {}, "#");
const hashName = (c) => [channelMark(c.id), ` ${c.name}`];
// Opened on this device: what the search can find. In memory only.
const unsealed = new Map();
async function unseal(ch, messages) {
  if (!messages.length || !isLocked(ch)) return messages;
  await S.secretReady;
  const rooms = S.secret?.rooms;
  if (rooms) await rooms.open(ch, messages);
  else for (const m of messages) if (m.sender_kind !== "system") Object.assign(m, { body: "", closed: m.e2e ? "nokeys" : "plain" });
  for (const m of messages) if (m.body && !m.closed && m.sender_kind !== "system") unsealed.set(m.id, m);
  return messages;
}
// The newest list of who is in, before the messages that were written for it.
async function syncLocked(ch) {
  if (!isLocked(ch)) return;
  await S.secretReady;
  try { await S.secret?.rooms?.look(ch); } catch (e) { console.warn("🔒", e?.code ?? e?.name); } // sending looks again, and stops
}
const CLOSED = { plain: "e2e.closed.plain", nokeys: "e2e.closed.nokeys", unknown_epoch: "e2e.closed.nokey", waiting: "e2e.closed.waiting" };
const closedText = (m) => t(CLOSED[m.closed] ?? "e2e.closed.bad");
// Whom a message calls: the server can't read it, so the page says it.
function calledIn(text, ch) {
  const inside = new Set(S.secret.rooms.roster(ch).filter((x) => x.kind === "bot").map((x) => x.id));
  const all = names(text, "all");
  return S.agents.filter((a) => inside.has(a.id) && ((all && !a.human_only) || names(text, literal(a.handle)))).map((a) => a.id);
}
// Without the code for the keys: this account may not have any, or it couldn't be loaded.
const noKeysSay = () => t(S.lock?.keys === false ? "e2e.bar.none" : "e2e.bar.unloaded");
const noKeysBar = () => [el("span", {}, noKeysSay()), S.lock?.keys === false ? null
  : el("button", { type: "button", class: "link-btn", onclick: async () => {
    await askLock(); renderLocked();
    if (S.session && !S.secret && S.lock?.keys !== false) toast(t("e2e.still")); // the bar says the same as before
  } }, t("retry"))].filter(Boolean);
function renderLocked() {
  const ch = S.channelId, locked = isLocked(ch), note = $("e2e-note"), had = note.contains(document.activeElement);
  $("channel").classList.toggle("locked", locked);
  const calm = locked && maySay(ch); // one can write: whatever it says stops nothing
  const bar = !locked || S.shown !== ch || (calm && isArchived(ch)) ? null : S.secret ? S.secret.banner(ch) : noKeysBar();
  note.hidden = !bar; note.classList.toggle("quiet", calm);
  note.replaceChildren(...bar ?? []);
  // Its button is drawn anew, or there is nothing left to press: then on to writing. A phone would open its keyboard for that.
  if (had) (note.querySelector("button") ?? $(touch || $("composer").hidden ? "channel-gear" : "body")).focus({ preventScroll: true });
}

function renderChannels() {
  const ul = $("channels"), had = ul.contains(document.activeElement) && document.activeElement;
  const back = had && [had.closest("li").dataset.id, had.className];
  const rows = [], folded = showFold("channels", S.channels.length);
  for (const c of S.channels) {
    const on = c.id === S.channelId && !work.open;
    if (folded && c.id !== S.channelId) continue; // where you are stays in sight
    const li = el("li", { class: on ? "active" : "", "data-id": c.id, onclick: () => { closeMenu(); chooseChannel(c.id).catch((e) => { console.error(e); toast(t("load.failed", { why: friendly(e) })); }); } },
      el("button", { type: "button", "aria-current": on && "true" }, channelMark(c.id), " ", el("span", { class: "cname" }, c.name), pausedPill(c)),
      el("button", { type: "button", class: "channel-more", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": t("channel.more", { channel: c.name }), title: t("channel.more", { channel: c.name }),
        onclick: (e) => { e.stopPropagation(); if (channelMenu.id === c.id) closeChannelMenu(true); else openChannelMenu(c.id); } }, icon("more")));
    rows.push(li);
    if (c.id !== created?.id || Date.now() - created.at >= ROW_IN) continue;
    li.classList.add("arriving");
    li.style.setProperty("--in", `${created.at - Date.now()}ms`);
  }
  putRows(ul, rows); // the mark may be on its way
  if (back && !ul.contains(document.activeElement)) [...ul.querySelectorAll("button")].find((b) => b.closest("li").dataset.id === back[0] && b.className === back[1])?.focus({ preventScroll: true });
  keepChannelMenu();
  fitRows();
}
// The two lists share the height of the side bar, each of them in whole rows: a short one takes what it needs, two long ones
// about half each. What is left over goes to the rows (--grow in style.css). When all fits, nothing is set.
function fitRows() {
  const box = $("side-scroll");
  if (!box.clientHeight) return; // the side bar is put away
  const lists = ["channels", "bots"].map((id) => {
    const ul = $(id), rows = [...ul.children], box = $(`${id}-rows`), note = ul.querySelector(".side-note"), top = box.scrollTop;
    if (note) note.style.minHeight = "0";
    // As high as the highest needs to be. With large letters that is more than the least, and not the same for each.
    const needs = rows.map((li) => (note ?? li.querySelector(".bot-text, .cname") ?? li).getBoundingClientRect().height);
    if (note) note.style.minHeight = "";
    const high = Math.ceil(Math.max(parseFloat(getComputedStyle(ul).getPropertyValue("--row")) || 0, ...needs));
    return { id, box, count: rows.length, high, top };
  });
  for (const x of lists) $(x.id).style.setProperty("--high", `${x.high}px`);
  const [c, b] = lists, all = (x) => x.count * x.high, room = [...box.children].reduce((left, n) => n.matches(".side-rows") ? left : left - n.offsetHeight, box.clientHeight);
  const fit = (x, high) => Math.min(x.count, Math.max(1, Math.floor(high / x.high)));
  const long = all(c) + all(b) > room;
  let grow = 0, rest = 0;
  if (long) {
    c.shown = fit(c, Math.max(room / 2, room - all(b)));
    b.shown = fit(b, room - c.shown * c.high);
    c.shown = fit(c, room - b.shown * b.high);
    rest = Math.max(0, room - c.shown * c.high - b.shown * b.high);
    grow = Math.floor(rest / (c.shown + b.shown));
    rest -= grow * (c.shown + b.shown);
  }
  box.style.setProperty("--grow", `${grow}px`);
  box.style.paddingTop = `${rest}px`; // the last few pixels are above, where nothing ends
  lists.forEach((x) => {
    x.box.style.maxHeight = long ? `${x.shown * (x.high + grow)}px` : "";
    const was = fitRows.high?.[x.id] ?? x.high + grow;
    if (!x.top || was === x.high + grow) return;
    x.box.scrollTop = x.top / was * (x.high + grow); // at the same row
    if (x === c && showRow.top === x.top) showRow.top = x.box.scrollTop;
  });
  fitRows.high = Object.fromEntries(lists.map((x) => [x.id, x.high + grow]));
}
// Its own box, not the room in it, which fitRows() changes. In the next frame, as that changes the lists in it, which the
// browser has told already.
if (window.ResizeObserver) new ResizeObserver(() => requestAnimationFrame(() => { if (S.session && !newWidth()) fitRows(); })).observe($("side-scroll"), { box: "border-box" });
// A long list is brought to the row just made, and to the channel that was opened: each once, then it is the person's to
// scroll. After all of the side bar is drawn, as the bots take from the height of the channels.
function showRow() {
  const box = $("channels-rows"), view = box.getBoundingClientRect(), made = created && !created.shown && box.querySelector(".arriving");
  const li = made || (showRow.at !== S.channelId && box.querySelector("li.active"));
  if (made) created.shown = true;
  if (!li || !view.height) return; // the side bar is put away: when it is back
  showRow.at = S.channelId;
  const row = li.getBoundingClientRect(), above = row.top - view.top, below = row.top + Math.max(row.height, 36) - view.bottom;
  if (above < 0 || below > 0) box.scrollTop += made ? above - view.height / 2 : above < 0 ? above : below;
  showRow.top = box.scrollTop;
}
// A phone is turned, a note comes: the list got lower, and the row stays in sight unless the person scrolled.
if (window.ResizeObserver) new ResizeObserver(() => { if (S.session && $("channels-rows").scrollTop === showRow.top) { showRow.at = null; showRow(); } }).observe($("channels-rows"));
// ---- pausing, archiving and deleting a channel ----
// The first two are in the menu of a channel's row and near the end of its
// settings, each with the sentence that tells it apart ("option.<id>.what"); the
// question before it says the same. Deleting is only at the very end of the
// settings. Here people only see what they may do: the hub and the database decide.
const runsWorkspace = () => S.workspace.owner_id === S.session.user.id || ["owner", "admin"].includes(person(S.session.user.id)?.role);
// Without `archived_at` the database is one from before 20261225090000_channel_archive.
const mayArchive = (c) => "archived_at" in c && (runsWorkspace() || S.manages.has(c.id)); // as private.channel_to_manage
const mayDelete = (c) => "archived_at" in c && runsWorkspace(); // it takes everyone's messages: not for who only made the channel
function channelOptions(c) {
  const manage = mayArchive(c) && !c.is_default;
  return [
    c.archived_at || !runsWorkspace() ? null : c.paused_at ? { id: "resume", run: () => savePause(c, false) } : { id: "pause", run: () => pauseChannel(c) },
    !manage ? null : c.archived_at ? { id: "restore", run: () => restoreChannel(c) } : { id: "archive", run: () => archiveChannel(c) },
  ].filter(Boolean);
}
const deleteOption = (c) => mayDelete(c) && !c.is_default ? [{ id: "delete", danger: true, run: () => openDelete(c) }] : [];
const mustStay = (c) => mayArchive(c) && c.is_default;
async function pauseChannel(c) {
  if (await ask(t("option.pause.ask", { channel: c.name }), [t("option.pause.what"), t("limits.pause.help")], t("option.pause"), false)) await savePause(c, true);
}
async function archiveChannel(c) {
  if (!await ask(t("option.archive.ask", { channel: c.name }), [t("option.archive.what"), t("option.archive.more", { settings: t("set.title"), archived: t("archived.title") })], t("option.archive"), false)) return;
  try { await hub(`/owner/channels/${c.id}/archive`, { archived: true }); } catch (err) { toast(t("option.archive.failed", { why: friendly(err) })); return; }
  await channelChanged(c, { archived_at: new Date().toISOString(), archived_by: S.session.user.id });
  toast(el("span", {}, t("option.archive.done", { channel: c.name }), " ", toArchived(() => ($("toast").hidden = true))), 8000); // longer, for the button
}
// Where an archived channel is restored: a button under what says that it is there.
const toArchived = (leave) => el("button", { type: "button", class: "link-btn", onclick: () => { leave(); openSet("archived"); } }, t("archived.go", { archived: t("archived.title") }));
const restoring = new Set(); // ids on their way: a second press waits for the first
async function restoreChannel(c) {
  if (restoring.has(c.id)) return;
  restoring.add(c.id);
  try {
    await hub(`/owner/channels/${c.id}/archive`, { archived: false });
    await channelChanged(c, { archived_at: null, archived_by: null });
    toast(t("option.restore.done", { channel: c.name }));
  } catch (err) { toast(t("option.restore.failed", { why: friendly(err) })); } finally { restoring.delete(c.id); }
}
// Shown at once, and read again. change: null when the channel is deleted. Who
// had it open goes to the default channel, unless it is only back in the list.
async function channelChanged(c, change) {
  setChannels([...S.channels, ...S.archived].flatMap((x) => x.id !== c.id ? [x] : change ? [{ ...x, ...change }] : []).sort((a, b) => a.name < b.name ? -1 : 1));
  refreshSoon(true);
  if (c.id === S.channelId && (!change || change.archived_at)) { closeSheet("channel-sheet"); closeMenu(); await openChannel(homeChannel()?.id ?? null).catch(console.error); }
  else renderAll();
  // Its row had the focus and is gone.
  if (document.activeElement === document.body) ($("menu").hidden ? $("channels").querySelector("li.active button") : $("menu"))?.focus();
}
let deleting = null; // the channel whose name is being typed: { c, busy }
const typedName = () => $("delete-name").value.trim().replace(/^#/, "");
function renderDelete() {
  const { c, busy } = deleting;
  $("delete-title").textContent = t("option.delete.ask", { channel: c.name });
  $("delete-channel").textContent = c.name;
  $("delete-instead").hidden = isArchived(c.id);
  $("delete-name").readOnly = busy;
  $("delete-yes").disabled = busy || typedName() !== c.name;
  $("delete-yes").textContent = t(busy ? "option.delete.busy" : "option.delete");
}
function openDelete(c) {
  deleting = { c, busy: false };
  $("delete-form").reset(); $("delete-msg").textContent = ""; $("delete-more").open = false;
  // Copying fills nothing in: pasting it is the step that keeps this from happening by mistake. The focus moves within
  // the press, as an iPhone opens its keyboard only then.
  const copy = copyChip(c.name, "channel");
  copy.setAttribute("aria-describedby", "delete-channel");
  copy.addEventListener("click", () => $("delete-name").focus());
  $("delete-copy").replaceChildren($("delete-channel"), copy);
  renderDelete(); openSheet("delete-sheet"); $("delete-name").focus();
}
async function deleteChannel(e) {
  e.preventDefault();
  const now = deleting;
  if (!now || now.busy || typedName() !== now.c.name) return;
  now.busy = true; $("delete-msg").textContent = ""; renderDelete();
  try {
    await hub(`/owner/channels/${now.c.id}/delete`, { name: now.c.name });
    if (deleting === now) closeSheet("delete-sheet");
    await channelChanged(now.c, null);
    for (const key of [...S.drafts.keys()]) if (channelOf(key) === now.c.id) S.drafts.delete(key);
    toast(t("option.delete.done", { channel: now.c.name }));
  } catch (err) {
    now.busy = false;
    const why = t("option.delete.failed", { why: friendly(err) });
    if (deleting === now) { $("delete-msg").textContent = why; renderDelete(); } else toast(why); // the question was closed meanwhile
  }
}
// ---- the menu of a channel's row ----
// Outside the list, which scrolls and would cut it off.
const channelMenu = { id: null, drawn: "" };
const moreButton = (id) => [...$("channels").children].find((li) => li.dataset.id === id)?.querySelector(".channel-more");
function openChannelMenu(id) {
  closeChannelMenu(); closeWsMenu();
  channelMenu.id = id;
  drawChannelMenu();
  $("channel-menu").firstChild.focus({ preventScroll: true });
}
const menuSays = (c) => JSON.stringify([lang, c.name, channelOptions(c).map((o) => o.id), mustStay(c)]);
function drawChannelMenu() {
  const c = channelById(channelMenu.id), box = $("channel-menu");
  const item = (id, run, ...kids) => el("button", { type: "button", role: "menuitem", tabindex: "-1", "data-do": id, "aria-labelledby": `menu-${id}`, "aria-describedby": kids.length > 1 && `menu-${id}-what`,
    onclick: () => { closeChannelMenu(true); run(); } }, kids);
  channelMenu.drawn = menuSays(c);
  box.setAttribute("aria-label", t("channel.more", { channel: c.name }));
  box.replaceChildren(item("settings", () => channelSettings(c.id), el("b", { id: "menu-settings" }, t("channel.settings"))),
    ...channelOptions(c).map((o) => item(o.id, o.run, el("b", { id: `menu-${o.id}` }, t(`option.${o.id}`)), el("small", { id: `menu-${o.id}-what` }, t(`option.${o.id}.what`)))),
    ...(mustStay(c) ? [el("div", { role: "menuitem", tabindex: "-1", "aria-disabled": "true" }, t("option.default"))] : []));
  box.hidden = false; box.scrollTop = 0;
  placeChannelMenu();
}
// Under the button, or above it where there is more room, and never off the screen.
function placeChannelMenu() {
  placeMenu($("channel-menu"), moreButton(channelMenu.id));
}
function placeMenu(box, button) {
  const at = button.getBoundingClientRect(), gap = 8, down = box.scrollTop;
  button.setAttribute("aria-expanded", "true");
  box.style.maxHeight = "";
  const tall = box.offsetHeight, below = window.innerHeight - at.bottom - gap - 4, above = at.top - gap - 4, under = tall <= below || below >= above;
  box.style.maxHeight = `${Math.max(120, under ? below : above)}px`;
  box.style.left = `${Math.max(gap, Math.min(at.left, window.innerWidth - box.offsetWidth - gap))}px`;
  box.style.top = `${under ? at.bottom + 4 : Math.max(gap, at.top - 4 - box.offsetHeight)}px`;
  box.scrollTop = down; // without its limit it was as tall as all it has, and went back to the top
}
// The list was drawn again: the menu stays, unless its row is gone or it would say something else.
function keepChannelMenu() {
  if (!channelMenu.id) return;
  const c = S.channels.find((x) => x.id === channelMenu.id);
  if (!c || !moreButton(c.id) || menuSays(c) !== channelMenu.drawn) closeChannelMenu(true); else placeChannelMenu();
}
function closeChannelMenu(back = false) {
  if (!channelMenu.id) return;
  const button = moreButton(channelMenu.id), box = $("channel-menu");
  back &&= box.contains(document.activeElement);
  channelMenu.id = null;
  box.hidden = true;
  button?.setAttribute("aria-expanded", "false");
  if (back) button?.focus({ preventScroll: true });
}
const channelMenuKey = (e) => menuKey(e, closeChannelMenu);
function menuKey(e, close) {
  const all = [...e.currentTarget.querySelectorAll('[role^="menuitem"]')], at = all.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
  if (to !== undefined) { e.preventDefault(); all.at(to % all.length).focus(); }
  else if (e.key === "Escape") { e.preventDefault(); close(true); }
  else if (e.key === "Tab") close(true); // and on from its button
}
// ---- the menu of the workspaces ----
// Under the name at the top of the left side. It opens with what is known by then, and is drawn again when the hub has said it.
// known: the last answer. news, max_owned and owned are missing when only the table could be read.
const wsMenu = { open: false, known: null, failed: false, drawn: "", run: 0 };
const wsFull = () => wsMenu.known?.owned >= wsMenu.known?.max_owned;
// Why there can be no more than n: because of the plan, if n is what it gives and another one gives more.
function wsFullText(n) {
  const all = planNow()?.plans ?? [], own = all.find((x) => x.id === S.plan.plan);
  const more = all.reduce((a, x) => x.workspaces > (a?.workspaces ?? n) ? x : a, null);
  return own?.workspaces === n && more ? t("ws.full.plan", { n, plan: own.name, more: more.name, most: more.workspaces }) : t("ws.full", { n });
}
function openWsMenu() {
  closeChannelMenu(); closeAccountMenu();
  wsMenu.open = true;
  drawWsMenu(); $("ws-menu").scrollTop = 0;
  $("ws-menu").querySelector('[aria-checked="true"]').focus({ preventScroll: true });
  readWorkspaces();
}
async function readWorkspaces() {
  if (!S.session) return; // signed out while a channel was read
  const run = ++wsMenu.run, me = S.session.user.id, gone = () => run !== wsMenu.run || S.session?.user.id !== me;
  let known = null;
  try { known = must(await sb.rpc("my_workspaces")); } catch { /* a database that doesn't know it yet: from the table */ }
  if (gone()) return;
  if (!Array.isArray(known?.workspaces)) {
    try { known = { workspaces: must(await sb.from("workspaces").select("id,name,owner_id").order("created_at")).map((w) => ({ ...w, mine: w.owner_id === me })) }; } catch { known = null; }
    if (gone()) return;
  }
  wsMenu.failed = !known; wsMenu.known = known ?? wsMenu.known;
  if (wsMenu.open) drawWsMenu();
}
function drawWsMenu() {
  const { id, name, owner_id } = S.workspace, box = $("ws-menu"), owner = isOwner(), known = wsMenu.known?.workspaces ?? [], full = wsFull() && wsFullText(wsMenu.known.max_owned);
  const all = known.some((w) => w.id === id) ? known : [{ id, mine: owner_id === S.session.user.id }, ...known];
  const says = JSON.stringify([lang, id, name, owner, all, full, wsMenu.failed]);
  if (says !== wsMenu.drawn || box.hidden) {
    wsMenu.drawn = says;
    const at = box.contains(document.activeElement) && document.activeElement.dataset.key;
    const item = (key, mark, run, ...kids) => el("button", { type: "button", role: "menuitem", tabindex: "-1", "data-key": key, onclick: run && (() => { closeWsMenu(true); run(); }) }, icon(mark), el("span", {}, kids));
    const row = (w) => {
      const here = w.id === id, n = item(w.id, "check", here ? () => {} : () => goToWorkspace(w.id), el("b", {}, here ? name : w.name),
        el("small", {}, t(w.mine ? "ws.mine" : "ws.others"), !here && w.news && el("span", { class: "news" }, t("ws.news"))));
      n.setAttribute("role", "menuitemradio"); n.setAttribute("aria-checked", String(here));
      return n;
    };
    const add = item("add", "plus", full ? null : openNewWs, el("b", {}, t("ws.new")), full && el("small", {}, full));
    if (full) add.setAttribute("aria-disabled", "true");
    box.replaceChildren(el("div", { role: "group", "aria-label": t("ws.yours") }, all.map(row)),
      ...(wsMenu.failed && !known.length ? [el("p", { class: "help", role: "status" }, t("ws.unread"))] : []),
      item("settings", "gear", renameHere, el("b", {}, t(owner ? "ws.rename" : "ws.settings"))), add);
    box.hidden = false;
    if (at) (box.querySelector(`[data-key="${at}"]`) ?? box.querySelector("button")).focus({ preventScroll: true });
  }
  placeWsMenu();
}
function placeWsMenu() { if (wsMenu.open) placeMenu($("ws-menu"), $("ws-name")); }
function closeWsMenu(back = false) {
  if (!wsMenu.open) return;
  const box = $("ws-menu"), had = document.activeElement;
  back &&= had === document.body || box.contains(had);
  wsMenu.open = false; box.hidden = true;
  $("ws-name").setAttribute("aria-expanded", "false");
  if (back) $("ws-name").focus({ preventScroll: true });
}
// Tells the hub that this workspace was looked at up to now, so that what came before is no news elsewhere. gap: not again within so many ms.
async function sawWorkspace(gap = 0) {
  if (!S.session || !S.workspace || (gap && Date.now() - (sawWorkspace.at ?? 0) < gap)) return;
  sawWorkspace.at = Date.now();
  try { await sb.rpc("workspace_seen", { p_workspace_id: S.workspace.id }); } catch { /* said again later */ }
}
// The same as the page is left. supabase-js first waits for the session, and by then there is no page: this one goes out at once.
// A page that goes away can still cut it off, so goToWorkspace waits for it.
async function leftWorkspace() {
  if (!S.session || !S.workspace) return;
  sawWorkspace.at = Date.now();
  await fetch(`${SUPABASE_URL}/rest/v1/rpc/workspace_seen`, { method: "POST", keepalive: true, body: JSON.stringify({ p_workspace_id: S.workspace.id }),
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${S.session.access_token}`, "Content-Type": "application/json" } }).catch(() => {});
}
// ---- another workspace of one's own ----
// asked: the request for each name that was sent, the same for every try, so that an answer that got lost doesn't make two.
// unclear: no answer said whether it was made. Then the form opens again as it was.
const freshWs = () => ({ asked: new Map(), busy: false, unclear: false });
let newWs = freshWs();
function openNewWs() {
  if (!newWs.busy && !newWs.unclear) {
    newWs = freshWs();
    $("ws-new").reset(); $("ws-new-msg").textContent = "";
  }
  showNewWs();
}
function showNewWs() {
  $("ws-new-plan").hidden = !planNow();
  openSheet("ws-new-sheet"); $("ws-new-name").focus();
}
async function createWs(e) {
  e.preventDefault();
  const now = newWs, msg = $("ws-new-msg"), btn = $("ws-new-go"), name = $("ws-new-name").value.trim();
  if (now.busy) return;
  if (!name) { msg.textContent = t("ws.name.blank"); $("ws-new-name").focus(); return; }
  if (!now.asked.has(name)) now.asked.set(name, crypto.randomUUID()); // the hub would answer another name with the one it made before
  const make = async () => {
    try {
      const { workspace } = await hub("/owner/workspaces/create", { name, request_id: now.asked.get(name) });
      now.unclear = false;
      return workspace;
    } catch (err) { now.unclear ||= !(err.status < 500); throw err; }
  };
  const free = () => { now.busy = btn.disabled = false; say(btn, () => t("ws.new.go")); };
  now.busy = btn.disabled = true; msg.textContent = ""; say(btn, () => t("ws.new.busy"));
  try {
    const made = await make();
    if (now !== newWs) return; // signed out meanwhile
    free(); closeSheet("ws-new-sheet"); closeSheet("settings-sheet");
    const done = t("ws.new.done", { name: made.name });
    const stay = () => { toast(done, 6000); readWorkspaces(); };
    goToWorkspace(made.id, done).then((went) => { if (went === false) stay(); });
  } catch (err) {
    if (now !== newWs) return;
    free();
    if (/^invite_required/.test(err.message)) {
      closeSheet("ws-new-sheet"); closeSheet("settings-sheet"); $("app").hidden = true;
      askInvite(async () => {
        const made = await make(), done = t("ws.new.done", { name: made.name });
        if (await leavesLocked()) openAgain(made.id, done); else { backToApp(); toast(done, 6000); readWorkspaces(); }
      }, () => { backToApp(); showNewWs(); });
      return;
    }
    const limit = /^workspace_limit\D*(\d*)/.exec(err.message), max = limit && (Number(limit[1]) || wsMenu.known?.max_owned); // the menu's number may be older than a change of plan
    const why = max ? wsFullText(max) : t(now.unclear ? "ws.new.unclear" : "ws.own.failed", { why: friendly(err) });
    msg.textContent = why;
    if (!$("ws-new-sheet").open) toast(why, 6000);
  }
}
// ---- the account's menu ----
// Above one's own row at the foot of the left side. Opened, the menu itself has the focus: on a phone
// a focused select may open its list by itself.
const accountOpen = () => !$("account-menu").hidden;
function openAccountMenu() {
  closeChannelMenu(); closeWsMenu();
  $("account-menu").hidden = false; $("account-menu").scrollTop = 0; // a browser remembers how far it was scrolled
  placeAccountMenu();
  $("account-menu").focus({ preventScroll: true });
}
// From the settings, where people may look for the language and for signing out: the side may be put away.
function toAccountMenu() {
  closeSheet("settings-sheet");
  if (!(isDrawer() ? layout.drawer : layout.side)) setMenu(true);
  openAccountMenu();
}
// The same for the menu of the workspaces: from the settings and from the search panel.
function toWsMenu() {
  closeSheet("settings-sheet");
  if (!(isDrawer() ? layout.drawer : layout.side)) setMenu(true);
  openWsMenu();
}
function placeAccountMenu() { if (accountOpen()) placeMenu($("account-menu"), $("me")); }
function closeAccountMenu(back = false) {
  if (!accountOpen()) return;
  const box = $("account-menu"), had = document.activeElement;
  back &&= had === document.body || box.contains(had);
  box.hidden = true;
  $("me").setAttribute("aria-expanded", "false");
  if (back) $("me").focus({ preventScroll: true });
}
// Is the list of a select open? Then the keys are its own. undefined: this browser can't tell.
const listOpen = (n) => { try { return n.matches("select") && n.matches(":open"); } catch { return undefined; } };
function accountMenuKey(e) {
  const all = [...$("account-menu").querySelectorAll("button, select")].filter((n) => !n.hidden && !n.disabled), at = all.indexOf(document.activeElement);
  const to = { ArrowDown: at + 1, ArrowUp: at < 1 ? -1 : at - 1, Home: 0, End: -1 }[e.key];
  if (to !== undefined && !e.altKey && listOpen(e.target) === false) { e.preventDefault(); all.at(to % all.length).focus(); }
  else if (e.key === "Tab" && (e.shiftKey ? at < 1 : at === all.length - 1)) closeAccountMenu(true); // and on from its button
}
async function channelSettings(id) {
  closeMenu(); leaveWork();
  try { if (id !== S.channelId) await openChannel(id); } catch (err) { toast(t("load.failed", { why: friendly(err) })); return; }
  if (id === S.channelId) $("channel-gear").click();
}
// ---- the archived channels ----
function renderArchived() {
  const list = $("archived-list"), at = list.contains(document.activeElement) && document.activeElement.dataset.key, open = list.querySelector("details[open]")?.dataset.id;
  list.replaceChildren(...S.archived.map((c) => el("li", {},
    el("button", { type: "button", class: "archived-name", "data-key": `${c.id} open`, onclick: () => { closeSheet("settings-sheet"); closeMenu(); openChannel(c.id); } }, el("b", {}, hashName(c)),
      el("small", {}, c.archived_by ? t("archived.by", { who: personName(c.archived_by), ago: ago(c.archived_at) }) : t("archived.at", { ago: ago(c.archived_at) }))),
    mayArchive(c) ? el("div", { class: "row" },
      el("button", { type: "button", class: "small-btn", "data-key": `${c.id} restore`, "aria-label": t("archived.restore.label", { channel: c.name }), onclick: () => restoreChannel(c) }, t("option.restore")),
      mayDelete(c) && el("details", { "data-id": c.id, open: open === c.id }, el("summary", { "data-key": `${c.id} more`, "aria-label": t("channel.more", { channel: c.name }), title: t("channel.more", { channel: c.name }) }, icon("more")),
        el("button", { type: "button", class: "small-btn danger", "data-key": `${c.id} delete`, "aria-label": t("archived.delete.label", { channel: c.name }), onclick: () => openDelete(c) }, t("archived.delete")))) : null)));
  $("archived-none").hidden = S.archived.length > 0;
  // The keyboard stays in the list, also when the row it was on has left it.
  if (at) ([...list.querySelectorAll("button, summary")].find((b) => b.dataset.key === at) ?? list.querySelector("button") ?? $("set-heading")).focus({ preventScroll: true });
}
// What stands where the message box was. The draft in the box stays there, out
// of sight, and is back when the channel is.
function renderReadOnly(ch, pane = S) {
  const off = !!ch?.archived_at, box = pane.$("archived-note");
  if (off) closeEmoji();
  // A thread whose message is gone takes no answers. What is in the box can still be copied out of it.
  pane.$("composer").hidden = off || !S.channelId || (!!pane.rootGone && !pane.$("body").value.trim() && !pane.files.length);
  box.hidden = !off;
  if (pane.thread) $("thread-copy").hidden = pane.rootGone; // its link would open nothing
  const says = off ? JSON.stringify([lang, ch.id, mayArchive(ch)]) : "";
  if (says === pane.saysOff) return;
  pane.saysOff = says;
  box.replaceChildren(...(off ? [el("span", {}, t("archived.note")), mayArchive(ch) ? el("button", { type: "button", onclick: () => restoreChannel(channelById(ch.id) ?? ch) }, t("option.restore")) : ""] : []));
}
// Over the message box for as long as the channel is paused, to everyone; who may, resumes it here.
function renderPaused(ch, pane = S) {
  const on = isPaused(ch), box = pane.$("paused-note"), may = on && runsWorkspace();
  const says = on ? JSON.stringify([lang, ch.id, may]) : "";
  if (says === pane.saysPaused) return;
  pane.saysPaused = says;
  const had = box.contains(document.activeElement);
  box.hidden = !on;
  box.replaceChildren(...(on ? [el("span", {}, t("paused.note")), may ? el("button", { type: "button", id: `${pane.ids}paused-resume`, onclick: () => savePause(channelById(ch.id) ?? ch, false) }, t("option.resume")) : el("span", {}, t("paused.ask"))] : []));
  if (had && !on && !touch) pane.$("body").focus(); // the button is gone
}
// Each word goes to the next line whole: a break after one of its hyphens looks like a space.
const inWords = (cmd) => cmd.split(/( )/).map((x) => x === " " ? x : el("span", { class: x.startsWith("--") ? "flag" : "word" }, x));
const cmdRow = (cmd) => el("div", { class: "cmd" }, el("code", {}, ...inWords(cmd)), copyChip(cmd, "command"));
const learnMore = (...inside) => el("details", { class: "learn-more" }, el("summary", {}, t("more.about")), ...inside);
function copyChip(text, what) {
  const b = el("button", { type: "button", class: "small-btn", "data-i18n": "copy", onclick: () => copyText(text, what, b) }, t("copy"));
  return b;
}
// The connection that stands for a bot: its newest one not revoked, or null.
const liveConnector = (agentId) => S.connectors.filter((c) => c.agent_id === agentId && c.status !== "revoked").pop() ?? null;
const wasRevoked = (a) => S.connectors.some((c) => c.agent_id === a.id && c.status === "revoked");
// How a bot is, also when it has no connection at all.
function botHealth(a) {
  const c = liveConnector(a.id);
  return c ? health(c) : wasRevoked(a) ? { label: t("health.revoked"), cls: "bad", online: false } : { label: t("health.none"), cls: "", online: false };
}
const waitingFor = (c) => S.deliveries.filter((d) => d.connector_id === c.id && d.state === "dispatched").length;
function unstyled(row) {
  const copy = row.cloneNode(true);
  for (const f of copy.querySelectorAll(".face")) f.removeAttribute("style");
  return copy;
}
// Where the eyes look and how far an animation is (the face's style) make no other
// row: a new element would break off a click, and start the animation over.
function sameRow(list, row) {
  const was = list.querySelector(`[data-id="${row.dataset.id}"]`);
  return was && unstyled(was).isEqualNode(unstyled(row)) ? was : row;
}
// The list shows a bot's name, which has the row to itself. Its @handle comes beside it only
// when the name does not say which bot it is: another has the same one, or it is nothing like the handle.
const letters = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
function needsHandle(a) {
  const name = letters(a.display_name), handle = letters(a.handle);
  return !name || !(name.includes(handle) || handle.includes(name)) || S.agents.some((b) => b !== a && letters(b.display_name) === name);
}
// A name too long for its row is cut here and not by CSS, so that the page knows what is left to see. The end is
// cut off ("claude-comp…"), or, where another bot would then look the same, the middle ("claude-wo…taipei-01"):
// as much of the end as tells them apart. -> what to write, and whether another can still look like it.
const signs = globalThis.Intl?.Segmenter && new Intl.Segmenter(undefined, { granularity: "grapheme" });
const signsOf = (text) => signs ? [...signs.segment(text)].map((x) => x.segment) : [...text]; // an emoji of several characters is one
// The room for a bot's text in the list, in pixels, and the fonts of what stands there (style.css, .bot); null until a row is laid out.
let side = null;
function sideRoom() {
  const b = $("bots").querySelector(".bot-head b"), wide = b?.closest(".bot-text").clientWidth;
  if (!wide) return null;
  const { fontSize, fontFamily } = getComputedStyle(b);
  return { wide, name: `650 ${fontSize} ${fontFamily}`, small: `400 13px ${fontFamily}`, pill: `550 12px ${fontFamily}` }; // asleep a name is lighter; the cut stays where it is
}
let pen = null;
const widthOf = (text, font) => { pen ??= document.createElement("canvas").getContext("2d"); pen.font = font; return pen.measureText(text).width; };
function cutName(name, others, font = side?.name, wide = side?.wide) {
  const text = name.normalize(), rest = others.map((x) => x.normalize());
  const fits = (s) => widthOf(s, font) <= wide - 1;
  if (!side || fits(text)) return { text, alike: rest.includes(text) };
  const all = signsOf(text), letter = (x) => /[\p{L}\p{N}]/u.test(x);
  // As much of the start as there is room for beside this end.
  const cut = (at) => {
    const end = all.slice(at).join("");
    let few = 0, many = at;
    while (few < many) { const n = Math.ceil((few + many) / 2); if (fits(`${all.slice(0, n).join("").trimEnd()}…${end}`)) few = n; else many = n - 1; }
    const start = all.slice(0, few).join("").trimEnd();
    return few < 4 && end ? null : { text: `${start}…${end}`, alike: rest.some((x) => x.startsWith(start) && x.endsWith(end)) };
  };
  const ends = all.map((_, i) => i).reverse(), words = ends.filter((i) => i && letter(all[i]) && !letter(all[i - 1])), plain = cut(all.length);
  if (!plain.alike) return plain;
  for (const at of [...words, ...ends]) { const c = cut(at); if (c && !c.alike) return c; }
  return plain;
}
// An @handle too long is cut like a name. Where all that tells it apart is in the middle, that is what stays ("…taipei-build…").
function cutHandle(handle, others, wide) {
  const c = cutName(handle, others, side.small, wide);
  if (!c.alike) return c.text;
  for (let n = handle.length; n; n--) for (let i = 0; i + n <= handle.length; i++) {
    const some = handle.slice(i, i + n);
    if (widthOf(`…${some}…`, side.small) <= wide - 1 && !others.some((x) => x.includes(some))) return `…${some}…`;
  }
  return c.text;
}
// The first line of a bot's row: its name, and where that is not enough its @handle, which has the first claim to the room.
function headOf(a) {
  const others = S.agents.filter((b) => b !== a), names = others.map((b) => b.display_name), name = cutName(a.display_name, names), handle = `@${a.handle}`;
  if (!name.alike && !needsHandle(a)) return [name.text];
  if (!side) return [a.display_name, handle];
  const wide = side.wide - 8, at = cutHandle(handle, others.map((b) => `@${b.handle}`), Math.max(wide - widthOf(a.display_name, side.name), wide * .6));
  return [cutName(a.display_name, names.filter((x) => x !== a.display_name), side.name, wide - widthOf(at, side.small)).text, at];
}
// The second line: what there is room for, whole, from the start, and how many more there are. The first one is always there.
// pieces: [words or a label, whether something is wrong]. When that is among what has no room, the number has a mark.
function fitLine(pieces) {
  const all = pieces.map(([x]) => x), hidden = (n) => pieces.slice(n).some(([, wrong]) => wrong);
  const write = (n) => all.slice(0, n).map((x, i) => typeof x === "string" && typeof all[i + 1] === "string" && i < n - 1 ? `${x} ·` : x);
  const wide = (n) => write(n).reduce((sum, x) => sum + 4 + (typeof x === "string" ? widthOf(x, side.small) : widthOf(x.textContent, side.pill) + 16), -4)
    + (n < all.length ? 4 + widthOf(`+${all.length - n}`, side.small) + (hidden(n) ? 18 : 0) : 0);
  let n = all.length;
  if (side) while (n > 1 && wide(n) > side.wide - 1) n--;
  const more = all.slice(n).map((x) => x.textContent ?? x);
  return [...write(n).map((x) => typeof x === "string" ? el("span", {}, x) : x),
    more.length ? el("span", { class: hidden(n) ? "more wrong" : "more" }, hidden(n) ? icon("alert") : null, el("span", { "aria-hidden": "true" }, `+${more.length}`), el("span", { class: "sr" }, more.join(" "))) : null].filter(Boolean);
}
function renderBots() {
  const ul = $("bots"), rows = [], had = ul.contains(document.activeElement) && document.activeElement.closest("li").dataset.id;
  // A bot that stopped working is still noticed, also one that hasn't come by for
  // long. A revoked one was stopped on purpose.
  const stopped = (a) => { const h = botHealth(a); return liveConnector(a.id) && (h.cls === "bad" || h.offline || h.overdue); };
  const folded = showFold("bots", S.agents.length, S.agents.filter(stopped).length);
  if (!folded && !S.agents.length) rows.push(el("li", { class: "side-note" }, t("side.nobots")));
  for (const a of folded ? [] : S.agents) {
    const main = liveConnector(a.id), h = botHealth(a);
    const update = botUpdate(a)?.[1].todo;
    const pending = main ? waitingFor(main) : 0;
    // A second line only when there is something to know: here and up to date needs none.
    const fine = h.cls === "ok", says = [fine ? null : h.label, pending ? t("bot.waiting", { n: pending }) : null, update ? t("bot.new") : null].filter(Boolean);
    const handle = `@${a.handle}`, [name, at] = headOf(a);
    // What is wrong comes first, and what only is so (busy, waiting, an update) after it.
    const pause = planPill(a), only = a.human_only ? el("span", { class: "pill only", title: t("bot.humanonly.title") }, t("bot.humanonly")) : null;
    const wrong = !fine && !h.busy && !h.away && (!h.online || !!h.cls), label = [fine ? null : h.label, wrong];
    const under = fitLine([[pause, true], wrong ? label : [], [only, true], wrong ? [] : label, ...says.slice(fine ? 0 : 1).map((x) => [x, false])].filter(([x]) => x));
    const li = el("li", { class: h.online ? "bot" : "bot off", "data-id": a.id, title: [`${a.display_name} ${handle}`, pause?.textContent, fine ? h.label : null, ...says, only?.textContent].filter(Boolean).join(" · "), onclick: () => openBot(a.id) },
      el("button", { type: "button", "aria-haspopup": "dialog" }, face(a.handle, h),
        el("span", { class: "bot-text" },
          el("span", { class: "sr" }, `${a.display_name} ${handle} ${fine ? h.label : ""}`),
          el("span", { class: "bot-head", "aria-hidden": "true" }, el("b", {}, name), at ? el("span", { class: "bot-at" }, at) : null),
          under.length ? el("span", { class: `bot-sub ${h.cls}` }, under.flatMap((x, i) => i ? [" ", x] : [x])) : null)));
    rows.push(sameRow(ul, li));
  }
  putRows(ul, rows);
  if (had && !ul.contains(document.activeElement)) [...ul.children].find((li) => li.dataset.id === had)?.querySelector("button").focus({ preventScroll: true });
  if (!side && (side = sideRoom())) return renderBots(); // the first rows there are: now the names can be cut
  fitRows();
  renderBotSheet();
}
// Drawn anew when a name has more or less room: the side bar got wider or narrower, or a scroll bar came.
function newWidth() {
  const now = sideRoom();
  if (!now || now.wide === side?.wide) return false;
  side = now; renderBots(); return true;
}
// By itself, a scroll bar beside it or larger letters: in the next frame, as this may change the heights around it, which the
// browser has told already.
if (window.ResizeObserver) {
  const lists = new ResizeObserver(() => requestAnimationFrame(() => { if (S.session && !newWidth()) fitRows(); }));
  for (const id of ["channels", "bots"]) lists.observe($(id));
}
// Stopped by its owner's plan (agents.plan_pause); only "rate" needs a person to end it.
const PLAN_PAUSE = { rate: "plan.pause.rate", quota: "plan.pause.quota", choice: "plan.pause.choice", connections: "plan.pause.connections" };
const planPill = (a) => a.plan_pause ? el("span", { class: "pill warn" }, t("task.plan_paused")) : null;
// The person's plan and what plans cost; nothing while limits are off.
const money = (plan, n) => `${plan.currency === "USD" ? "US$" : `${plan.currency} `}${n}`;
const planNow = () => S.plan?.enforced ? S.plan : null;
// Limits are on, and the hub counts tasks: only then is anything asked of the migration task_limit, so that a database
// from before it is asked for nothing that it would refuse.
const countsTasks = () => !!planNow()?.tasks;
function setPlan(plan) {
  const was = countsTasks();
  Object.assign(S, { plan });
  if (wsMenu.open) drawWsMenu();
  if (countsTasks() !== was) { readWork(); refreshSoon(); } // which hand-offs are not in the list comes with the messages
}
const planName = (id) => S.plan.plans.find((x) => x.id === id)?.name ?? id;
const planDay = (at) => date(at, { dateStyle: "medium" });
const daysTo = (at) => (new Date(at) - Date.now()) / 86400000;
// The hub leaves out an introductory price that is over; this page may have been open longer.
const introOn = (x) => x.intro_price_month != null && !(x.intro_until && daysTo(x.intro_until) <= 0);
const planPrice = (x) => el("div", {}, introOn(x) ? t("plan.price.intro", { name: x.name, price: money(x, x.intro_price_month), regular: money(x, x.price_month) })
  : t("plan.price", { name: x.name, price: money(x, x.price_month) }),
x.price_year != null ? t("plan.price.year", { price: money(x, x.price_year) }) : null);
const unitsOf = (bots) => bots.reduce((n, b) => n + Number(b.units), 0);
const overPlan = (p) => unitsOf(p.choice.bots) > p.choice.units;
const roomFor = (p) => p.plans.find((x) => x.id === p.choice.plan)?.bots ?? p.choice.units;
function renderPlan() {
  renderSetNav();
  const p = planNow();
  // The page's clock comes here every few seconds: leave what is the same, someone may be on its button.
  const put = (id, ...kids) => {
    const box = $(id), next = el("div", {}, ...kids);
    box.hidden = !kids.length;
    if (box.textContent !== next.textContent) box.replaceChildren(...next.childNodes);
  };
  const note = p && planNote(p);
  put("plan-note", ...(note ? [note, " ", el("button", { type: "button", class: "link-btn", "aria-haspopup": "dialog", onclick: openPlan }, t("plan.open"))] : []));
}
// What the person has to know in time: more bots than their plan will have room
// for (2 weeks ahead), or the end of the introductory price they pay (30 days).
function planNote(p) {
  const { from, made, auto_from: auto } = p.choice, own = p.plans.find((x) => x.id === p.plan);
  if (!made && overPlan(p) && !(from && daysTo(from) > 14)) {
    return [t(from ? "plan.note.choose.from" : "plan.note.choose", { n: roomFor(p), date: from && planDay(from) }), auto && t("plan.note.auto", { date: planDay(auto) })].filter(Boolean).join("");
  }
  if (p.source === "manual" && !p.expires_at && own && introOn(own) && own.intro_until && daysTo(own.intro_until) <= 30) {
    return t("plan.note.price", { name: own.name, date: planDay(own.intro_until), price: money(own, own.intro_price_month), regular: money(own, own.price_month), free: freeName(p) });
  }
  return null;
}
const freeName = (p) => p.plans.find((x) => x.price_month === 0)?.name ?? "";
function openPlan() { S.planKeep = null; openSet("plan"); }
function renderPlanSheet() {
  const p = planNow();
  if (!p) { $("plan-body").replaceChildren(); return; }
  if (!setOpen("plan")) return;
  const own = p.plans.find((x) => x.id === p.plan), { bots, units, from, made, auto_from: auto } = p.choice;
  const box = [el("div", {}, el("b", {}, t("plan.mine", { name: planName(p.plan) })),
    p.expires_at ? el("div", {}, t("plan.ends", { date: planDay(p.expires_at), free: freeName(p) })) : null,
    el("div", { class: "muted small" }, t("plan.used", { n: p.bot_messages.used, limit: own?.bot_messages_per_month })),
    p.tasks?.limit != null ? el("div", { class: "muted small" }, t("plan.tasks.used", { n: p.tasks.used, limit: p.tasks.limit })) : null)];
  if (overPlan(p)) {
    const keep = S.planKeep ??= new Set(bots.filter((b) => b.kept).map((b) => b.agent_id));
    const sum = el("p", { class: "help", role: "status" });
    const save = el("button", { type: "button", class: "primary", onclick: () => changePlan("choose", { agent_ids: bots.filter((b) => keep.has(b.agent_id)).map((b) => b.agent_id) }) }, t("plan.keep"));
    const count = () => {
      const n = unitsOf(bots.filter((b) => keep.has(b.agent_id)));
      sum.textContent = t("plan.keep.sum", { n, limit: units });
      save.disabled = !n || n > units;
    };
    count();
    box.push(el("fieldset", {}, el("legend", {}, t("plan.keep.title")),
      el("p", { class: "help" }, t(from ? "plan.keep.from" : "plan.keep.now", { n: roomFor(p), date: from && planDay(from) }), auto ? t("plan.keep.auto", { date: planDay(auto) }) : null),
      el("div", { class: "picks" }, bots.map((b) => el("label", {}, el("input", { type: "checkbox", value: b.agent_id, checked: keep.has(b.agent_id),
        onchange: (e) => { if (e.target.checked) keep.add(b.agent_id); else keep.delete(b.agent_id); count(); } }),
      el("span", {}, `${b.display_name} @${b.handle}`, Number(b.units) !== 1 ? el("small", { class: "muted" }, ` ${t("plan.keep.takes", { n: Number(b.units) })}`) : null)))),
      sum, el("div", { class: "row" }, made ? el("button", { type: "button", onclick: () => changePlan("choose", { agent_ids: null }) }, t("plan.keep.undo")) : null, save)));
  }
  if (p.trial) {
    const name = planName(p.trial.plan);
    box.push(el("div", {}, el("p", { class: "help" }, t("plan.trial.text", { name, days: p.trial.days, free: freeName(p) })),
      el("button", { type: "button", class: "primary", id: "plan-trial", onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true; await changePlan("trial", {}); b.disabled = false;
      } }, t("plan.trial"))));
  }
  box.push(...p.plans.map((x) => el("div", { class: "plan" }, x.price_month > 0 ? planPrice(x) : el("div", {}, x.name),
    el("div", { class: "muted small" }, t("plan.gives", { n: x.bots, messages: x.bot_messages_per_month })),
    x.poll_seconds ? el("div", { class: "muted small" }, t("plan.gives.poll", { every: t("every.mins", { n: x.poll_seconds / 60 }), n: 1 / p.light_per_bot })) : null,
    x.tasks !== undefined ? el("div", { class: "muted small" }, x.tasks === null ? t("plan.gives.tasks.all") : t("plan.gives.tasks", { n: x.tasks })) : null,
    x.workspaces !== undefined ? el("div", { class: "muted small" }, t("plan.gives.workspaces", { n: x.workspaces })) : null,
    x.own_icon ? el("div", { class: "muted small" }, t("plan.gives.icon")) : null,
    x.e2e_channels ? el("div", { class: "muted small" }, t("plan.gives.e2e")) : null)),
  el("p", { class: "help" }, t("plan.light", { n: p.light_per_bot })), learnMore(el("p", { class: "help" }, own?.poll_seconds > 60 ? parts("plan.light.more.slow", { every: t("every.mins", { n: own.poll_seconds / 60 }), s: own.poll_seconds }) : parts("plan.light.more")))); // a bot on a computer slows down to a minute by itself, no further
  if (p.source === "manual" && own?.price_month > 0 && (p.leaving || !p.expires_at)) {
    box.push(el("button", { type: "button", onclick: () => p.leaving ? changePlan("leave", { leave: false }) : leavePlan(p, own) },
      p.leaving ? t("plan.stay", { name: own.name }) : t("plan.leave", { free: freeName(p) })));
  }
  const next = el("div", {}, box.filter(Boolean));
  const drawn = $("plan-body");
  next.querySelector(".learn-more").open = !!drawn.querySelector(".learn-more")?.open;
  if (drawn.textContent !== next.textContent || drawn.keep !== S.planKeep) { drawn.replaceChildren(...next.childNodes); drawn.keep = S.planKeep; } // the page's clock comes here too: someone may be on a button. Its boxes change `keep`, so another one is drawn
}
// While the introductory price runs it can be taken back until its end; after that it is at once.
async function leavePlan(p, own) {
  const free = freeName(p);
  if (!(introOn(own) && own.intro_until) && !await ask(t("plan.leave.ask", { free }), t("plan.leave.text", { name: own.name }), t("plan.leave", { free }))) return;
  changePlan("leave", { leave: true });
}
async function changePlan(what, body) {
  const { id } = S.session.user;
  try {
    const plan = await hub(`/owner/plan/${what}`, body);
    if (S.session?.user.id !== id) return;
    setPlan(plan); Object.assign(S, { planKeep: null, planAt: Date.now() });
    renderPlan(); renderPlanSheet(); refreshSoon(true);
  } catch (err) { toast(t("save.failed", { why: friendly(err) })); }
}
// At sign-in, when the reader comes back, and every 5 minutes: nothing tells the page of a change.
async function loadPlan() {
  const { id } = S.session.user;
  S.planAt = Date.now();
  let plan;
  try { plan = await hub("/owner/plan"); } catch { return; } // the page works without it
  if (S.session?.user.id === id) { setPlan(plan); renderPlan(); renderPlanSheet(); }
}
// A bot's one window, however it is reached. It opens on how the bot is.
function openBot(id) {
  S.botId = id; cardWhy = S.seats = null; // both are read again
  for (const x of BOT_TABS) $(`bot-page-${x}`).replaceChildren();
  botTab = "state"; renderBotSheet(); showBotTab("state"); openSheet("bot-sheet"); fromTop("bot-body");
  loadGuard(); loadSeats(id); sayHi("bot-sheet");
  if (S.channelId) loadAbout().catch((err) => { if (S.botId === id) cardWhy = err; }).then(() => { if (S.botId === id) renderBotSheet(); });
}
// ---- its four pages: how it is, settings, what it may do, its connection ----
const BOT_TABS = ["state", "set", "rights", "link"];
let botTab = "state", cardWhy = null; // cardWhy: why what the hub knows of it could not be read
const botTabs = () => BOT_TABS.map((x) => $(`bot-tab-${x}`)).filter((n) => !n.hidden);
function showBotTab(name, focus) {
  if ($(`bot-tab-${name}`).hidden) name = "state";
  const moved = botTab !== name;
  botTab = name;
  for (const x of BOT_TABS) {
    const on = x === name, tab = $(`bot-tab-${x}`);
    $(`bot-page-${x}`).hidden = !on; tab.setAttribute("aria-selected", String(on)); tab.tabIndex = on ? 0 : -1;
  }
  if (moved) fromTop("bot-body");
  if (focus) $(`bot-tab-${name}`).focus();
}
function botTabKey(e) {
  const all = botTabs(), at = all.indexOf(e.target.closest("[role=tab]"));
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
  if (to === undefined || at < 0) return;
  e.preventDefault();
  showBotTab(BOT_TABS.find((x) => $(`bot-tab-${x}`) === all.at(to % all.length)), true);
}
// Back on the page a form was opened from, on the button that opened it.
function backInBot(name, button) { renderBotSheet(); showBotTab(name); $(`bot-page-${name}`).querySelector(button)?.focus({ preventScroll: true }); }
// The browser keeps how far a closed window was scrolled, emptied or not. Only
// once it is shown again can that be undone.
function fromTop(id) { $(id).scrollTop = 0; }
// The bot whose card was opened says hello (or sleeps on, when it is not connected).
function sayHi(id) { setTimeout(() => { const f = $(id).querySelector(".bot-hero .face"); if (!f) return; hop(f); smile(f.dataset.bot); }, 260); }
const STOPS = "button, input, textarea, summary, a[href], [tabindex]";
// Everything about one bot. A form in the settings is left alone; the rest goes on.
function renderBotSheet() {
  const a = S.agents.find((x) => x.id === S.botId);
  if (!a) { if (S.botId) { S.botId = null; closeSheet("bot-sheet"); } return; }
  const all = S.connectors.filter((c) => c.agent_id === a.id);
  const live = all.filter((c) => c.status !== "revoked");
  const h = botHealth(a), owner = S.workspace.owner_id === S.session.user.id;
  // The hub decides whose bot it is; this is only who gets a field to type in.
  const mine = writesUsual(a), edits = mine || writesHere();
  // The face and who it is stay in the title row, which does not scroll.
  $("bot-title").textContent = a.display_name;
  $("bot-face").replaceChildren(face(a.handle, h));
  $("bot-state").replaceChildren(...[el("span", { class: `pill ${h.cls}` }, h.label), el("b", {}, `@${a.handle}`),
    a.human_only ? el("span", { class: "pill only" }, t("bot.humanonly")) : null, planPill(a)].filter(Boolean));
  // Whoever can't change a thing finds all there is to read on the first page.
  $("bot-tab-set").hidden = !edits; $("bot-tab-link").hidden = onlyMember(); // the hub takes the latter from an owner or admin only
  const limits = limitsBox(a);
  $("bot-rights-dot").hidden = !limits;
  if ($(`bot-tab-${botTab}`).hidden) showBotTab("state");

  // The keyboard stays where it is, though what it is on may be drawn anew. That
  // may also be gone, such as the button to update once the bot has been asked.
  const was = document.activeElement, page = was?.closest("#bot-body > [role=tabpanel]"), kind = was?.dataset.upd;
  const row = was?.closest("#bot-body [data-id]")?.dataset.id;
  const stops = () => !page ? [] : [...page.querySelectorAll(!row ? ".fix.update" : `[data-id="${row}"]`)].flatMap((n) => [...n.querySelectorAll(STOPS)]);
  const at = stops().indexOf(was);
  putRows($("bot-page-state"), stateRows(a, h, all, live, limits, edits));
  if (!$("bot-page-set").querySelector("form")) putRows($("bot-page-set"), edits ? settingRows(a, owner) : []); // else someone is writing
  putRows($("bot-page-rights"), S.guard ? [guardSection(a), guardEach(a)].filter(Boolean) : [el("p", { class: "muted small" }, t("loading"))]);
  putRows($("bot-page-link"), onlyMember() ? [] : linkRows(a, live, all.length - live.length));
  if (!page || was.isConnected || page.contains(document.activeElement)) return;
  const now = stops(), to = (k) => now.find((n) => n.dataset.upd === k);
  // preventScroll: a redraw must not pull the sheet back to this box.
  ((kind ? to(kind) ?? to("asked") ?? now[0] : at < 0 ? null : now[at] ?? now.at(-1)) ?? $(`bot-tab-${botTab}`)).focus({ preventScroll: true });
}
const writesUsual = (a) => botOwner(a) === S.session.user.id;
const writesHere = () => runsWorkspace() || !!aboutHere()?.admin;
const seatHere = (a) => S.members.find((x) => x.agent_id === a.id && x.channel_id === S.channelId);
// Is it there, what is in the way and what to do about it; then where it is and what it is there for.
function stateRows(a, h, all, live, limits, edits) {
  const main = liveConnector(a.id), box = [];
  if (a.plan_pause) box.push(el("div", { class: "fix", "data-id": "plan" }, el("div", {}, t(PLAN_PAUSE[a.plan_pause])),
    a.plan_pause === "rate" && !onlyMember() ? el("div", {}, el("button", { type: "button", class: "primary", onclick: () => resumeBot(a) }, t("plan.resume"))) : null,
    a.plan_pause === "choice" && botOwner(a) === S.session.user.id ? el("div", {}, el("button", { type: "button", class: "primary", onclick: () => { closeSheet("bot-sheet"); openPlan(); } }, t("plan.keep.title"))) : null));
  const fix = main ? fixFor(main, a.handle) : { text: t(all.length > live.length ? "fix.revoked" : "fix.none") };
  // Yellow is for what needs someone now; the rest only says how things are.
  if (fix) box.push(el("div", { class: main && health(main).authFailed ? "fix" : "fix quiet", "data-id": "fix" }, el("div", {}, fix.text), ...fix.start?.() ?? []));
  if (limits) box.push(limits);
  if (S.guard?.failed) box.push(guardFailed());
  const stale = botUpdate(a);
  if (stale) box.push(updateBox(a, ...stale, edits && (a.audience !== "owner" || botOwner(a) === S.session.user.id))); // it would not hear them ask
  box.push(factsOf(a, h, main));
  const ch = channelById(), m = seatHere(a);
  if (m && ch && !ch.archived_at) box.push(el("button", { type: "button", class: "primary wide mention-bot", "data-id": "mention", onclick: () => { closeSheet("bot-sheet"); closeSheet("channel-sheet"); mention(a.handle); } }, t("search.mention")));
  box.push(channelsOf(a));
  return box;
}
// A section that is drawn again in place: what is open or half-written in it stays.
function steadyBox(id, kids) {
  const box = document.querySelector(`#bot-body [data-id="${id}"]`) ?? el("div", { class: "section", "data-id": id });
  fill(box, kids);
  return box;
}
const openFirst = (list) => [...list].sort((x, y) => (y.id === S.channelId) - (x.id === S.channelId));
// Which bots can be in a 🔒 channel, and why another can't.
const byConnector = (a) => { const c = liveConnector(a.id); return !!c && !isHosted(c) && !isMcp(c); };
const canLock = (a) => { const c = liveConnector(a.id); return !!versionOf(c?.version) && !older(c, [0, 19, 0]); }; // before 0.19.0 none can; none said is no yes
const notInLocked = (a) => !liveConnector(a.id) ? "e2e.add.noconnection" : !byConnector(a) ? "e2e.add.mcp" : canLock(a) ? null : "e2e.add.oldconnector";
// Hermes, programs of their own and `botdle listen` answer in a 🔒 channel only when started with --sealed. The connector
// doesn't say whether it was, and install.sh tells no kind: see KINDS. One that `run` keeps up says update_command, one with listen never does.
const askSealed = (a) => { const c = a && liveConnector(a.id); return !c ? null : hasCap(c, "hermes") ? "e2e.sealed.hermes" : !knowsKind(c) ? "e2e.sealed.maybe" : updateCaps(c).command ? null : "e2e.sealed.listen"; };
const channelTitle = (c) => [hashName(c), pausedPill(c), c.archived_at && [" ", el("span", { class: "pill paused" }, t("archived.pill"))], c.id === S.channelId && [" ", el("span", { class: "pill you" }, t("seats.here"))]].flat().filter(Boolean);
const managesThe = (c) => !onlyMember() || S.manages.has(c.id); // as private.is_channel_manager
// What it usually does, then the channels it is in and what it does in each. Only who may change a thing has something to press.
function channelsOf(a) {
  const seats = S.seats?.id === a.id ? S.seats : null, says = (text, none) => el("span", { class: text ? "" : "unset" }, text || none);
  const row = (key, head, body) => body.length ? foldRow(key, head, body) : el("div", { class: "member", "data-row": key }, head);
  const box = [el("div", { class: "rows", "data-row": "usual box" }, row("usual", titled(t("duty.usual.title"), says(a.duty, t("duty.none"))), writesUsual(a) ? [dutyForm(a, null, a.duty, t("duty.usual.help"))] : [])),
    el("h3", { "data-row": "title" }, t("seats.title"))];
  if (seats?.failed) box.push(el("p", { class: "help", "data-row": "failed" }, t("seats.failed", { why: friendly(seats.failed) })));
  if (!seats?.channels) { if (!seats) box.push(el("p", { class: "muted small", "data-row": "loading" }, t("loading"))); return steadyBox(`channels ${a.id}`, box); }
  // An archived one only while it is open: there is nothing to change in it, but what the bot did there is still read.
  const inside = openFirst([...S.channels, ...S.archived.filter((c) => c.id === S.channelId)].filter((c) => seats.channels.has(c.id)));
  // Who is in a 🔒 channel is signed on a device that has its key, in its settings.
  const others = openFirst(S.channels.filter((c) => !seats.channels.has(c.id) && managesThe(c)));
  const rows = inside.map((c) => {
    const duty = seats.duties.get(c.id), locked = isLocked(c.id), out = managesThe(c) && !locked && outButton(a, c);
    if (c.archived_at) return row(c.id, titled(channelTitle(c), says(duty, t("duty.same"))), []);
    return row(c.id, titled(channelTitle(c), says(duty, t("duty.same"))), [runsWorkspace() ? dutyForm(a, c, duty, t("duty.same.help"), out) : out, managesThe(c) && locked && el("p", { class: "help" }, t("seats.locked"))].filter(Boolean));
  });
  if (others.length) rows.push(foldRow("add", [el("span", { class: "row-plus" }, icon("plus")), el("b", { class: "row-text" }, t("seats.add"))], others.map((c) => {
    const no = (isLocked(c.id) && notInLocked(a)) || (isPaused(c) ? "seats.paused" : isLocked(c.id) ? "seats.locked" : null), why = no && `seat-no-${c.id}`;
    return el("div", { class: "member", "data-row": c.id }, titled(channelTitle(c), ...no ? [el("span", { id: why }, t(no))] : []),
      !isLocked(c.id) && el("button", { type: "button", class: "small-btn add-seat", "aria-label": t("members.add.label", { handle: a.handle, channel: c.name }), disabled: !!no, "aria-describedby": why, onclick: async () => { if (await addBot(a.id, c.id)) loadSeats(a.id); } }, t("members.add")));
  })));
  if (!inside.length) box.push(el("p", { class: "muted small", "data-row": "none" }, t("seats.none")));
  if (rows.length) box.push(el("div", { class: "rows", "data-row": "rows" }, rows));
  if (onlyMember()) box.push(el("p", { class: "help", "data-row": "yours" }, t("seats.yours")));
  return steadyBox(`channels ${a.id}`, box);
}
const outButton = (a, c) => el("button", { type: "button", class: "small-btn remove-bot", onclick: async () => { if (await removeBot(S.seats?.rows?.get(c.id), a, c)) loadSeats(a.id); } }, t("members.remove.here"));
// One sentence: the usual one (c: null), which the bot's owner writes, or the one of a channel, which the workspace's owner and admins write.
function dutyForm(a, c, value, help, out) {
  const id = `duty-help-${c?.id ?? "usual"}`, box = el("textarea", { rows: 2, maxlength: 120, "aria-label": c ? t("botcard.here", { channel: c.name }) : t("duty.usual.title"), "aria-describedby": id }, value ?? "");
  const msg = el("p", { class: "error", role: "alert" }), save = el("button", { class: "primary small-btn" }, t("brief.save"));
  const form = el("form", { class: "duty-form" }, box, el("p", { class: "help", id }, help), msg, el("div", { class: "row" }, out, save));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (save.disabled) return;
    const sent = box.value;
    save.disabled = true; msg.textContent = "";
    try {
      if (sent.trim() !== box.defaultValue.trim()) {
        const { duty } = await hub(c ? `/owner/channels/${c.id}/bots/${a.id}/duty` : `/owner/agents/${a.id}/duty`, { duty: sent });
        if (!c) for (const x of S.agents) { if (x.id === a.id) x.duty = duty; }
        else {
          if (S.seats?.id === a.id) S.seats.duties?.set(c.id, duty);
          for (const x of S.members) if (x.agent_id === a.id && x.channel_id === c.id) x.duty = duty;
        }
        box.defaultValue = duty ?? "";
        toast(t("duty.saved", { handle: a.handle })); refreshSoon(true);
        if (c && S.botId === a.id) loadSeats(a.id); // and not what a read from before it still brings
      }
      if (box.value === sent) { // else more was typed since
        const fold = form.closest("details"), had = form.contains(document.activeElement) || document.activeElement === document.body;
        box.value = box.defaultValue;
        if (fold) fold.open = false;
        if (had) fold?.querySelector("summary").focus({ preventScroll: true });
      }
    } catch (err) { msg.textContent = t("save.failed", { why: friendly(err) }); }
    save.disabled = false; renderBotSheet();
  });
  return form;
}
// What the connection tells, then what the hub knows of it in this channel.
function factsOf(a, h, main) {
  const list = [], r = seatHere(a) && aboutHere()?.roster.find((x) => x.agent_id === a.id);
  if (main) {
    if (h.away) { /* how it answers and when it was last here do not apply */ }
    else if (isHosted(main)) list.push(t("bot.hosted"));
    else if (isMcp(main)) list.push(t("bot.mcp"));
    else if (isVisitor(main)) list.push(t("bot.visits"));
    if (!h.notStarted && !h.away && !isHosted(main)) list.push(t(isVisitor(main) ? "bot.last.visit" : "bot.last.seen", { ago: lastSeen(main) }));
    if (main.observed_poll_interval_seconds != null && isProgram(main) && h.online) list.push(t("bot.every", { every: everyText(main.observed_poll_interval_seconds) }));
    if (waitingFor(main)) list.push(t("bot.has.waiting", { n: waitingFor(main) }));
  }
  // The pills say that it takes people only, and that it is offline: then "answers when
  // mentioned" would mislead, as it would someone it doesn't listen to. When it was last seen is said once.
  const deaf = hearsSome(a) && a.audience !== "members" && botOwner(a) !== S.session.user.id;
  if (r && !cardWhy) list.push(...rosterLines({ ...r, human_only: false, last_seen_at: main && !h.notStarted && !isHosted(main) ? null : r.last_seen_at }).filter((x) => ((h.online && !deaf) || x !== t("roster.at_once")) && !(h.away && x === t("bot.away")))); // the box above says it
  else if (seatHere(a)) list.push(cardWhy ? t("botcard.failed", { why: friendly(cardWhy) }) : t("loading"));
  if (hearsSome(a) && botOwner(a) !== S.session.user.id) list.push(audienceText(a));
  return el("ul", { class: "facts", "data-id": "facts" }, list.map((x) => el("li", {}, x)));
}
// Rows to press for what is written or drawn, switches for the rest.
function settingRows(a, owner) {
  // These buttons stay the same elements (putRows), so what they open is looked up when pressed.
  const asNow = (open) => () => { const now = S.agents.find((x) => x.id === a.id); if (now) open(now); };
  const row = (cls, open, label, value, more = {}) => el("button", { type: "button", class: cls, ...more, onclick: asNow(open) }, el("span", {}, label), value, icon("next"));
  const box = [el("div", { class: "set-rows", "data-id": `rows ${a.id}` }, row("rename", renameBot, t("rename"), el("span", { class: "now" }, a.display_name)),
    // Its own picture covers the built-in face: another one of those would not be seen.
    a.icon ? null : row("dress-open", dressBot, t("face.change")),
    iconPlan() ? row("change-icon", openIcon, t("icon.change"), null, { "aria-haspopup": "dialog" }) : null)];
  if (hearsSome(a) && botOwner(a) === S.session.user.id) box.push(el("div", { class: "section", "data-id": `audience ${a.id}` }, audienceSetting(a)));
  if (owner) box.push(el("div", { class: "section", "data-id": `people ${a.id}` }, humanOnlySetting(a)));
  return box;
}
// Its connections. What can't be taken back is at the very bottom, in a box of its own:
// first the connection is revoked, then the bot can be deleted.
function linkRows(a, live, revoked) {
  const id = (c) => String(c.id).slice(0, 8), box = [];
  if (live.length) box.push(el("div", { class: "section manage" }, el("h3", {}, t("bot.connection")),
    live.map((c) => el("div", { class: "conn muted small" }, el("span", { class: "via-line" }, viaText(c)),
      isMcp(c) && !health(c).away && el("span", {}, t("via.mcp.note")), el("span", {}, t(c.paired_at ? "bot.conn.since" : "bot.conn.id", { id: id(c), ago: ago(c.paired_at) })),
      c.version && el("span", {}, t("bot.version", { version: c.version })))),
    live.some(isProgram) ? el("p", { class: "help" }, t("bot.revoke.keep")) : null,
    revoked ? el("p", { class: "help" }, t("bot.revoke.past", { n: revoked })) : null));
  // By its connections too: the button revokes the one it was drawn for (putRows keeps what looks the same).
  box.push(el("div", { class: "section danger-zone", "data-id": `danger ${a.id} ${live.map((c) => c.id)}` }, el("h3", {}, t("bot.danger")),
    el("p", { class: "help" }, t(live.length ? "bot.revoke.help" : "bot.delete.help")),
    live.length ? live.map((c) => el("button", { class: "danger revoke", type: "button", onclick: () => revoke(c, a) }, t("bot.revoke"), live.length > 1 ? ` ${id(c)}` : null))
      : el("button", { class: "danger", type: "button", onclick: () => deleteBot(a) }, t("bot.delete"))));
  return box;
}
// The name people see. The @handle stays, so old mentions and connections keep working.
function renameBot(a) {
  const inp = el("input", { required: true, maxlength: 80, autocomplete: "off", value: a.display_name });
  const msg = el("p", { class: "error", role: "alert" }), save = el("button", { class: "primary" }, t("brief.save"));
  const done = () => { form.remove(); backInBot("set", ".rename"); };
  const form = el("form", { class: "rename-form" }, el("label", { class: "field" }, el("span", {}, t("rename.label")), inp),
    el("p", { class: "help" }, t("rename.help", { handle: a.handle })), msg,
    el("div", { class: "row" }, el("button", { type: "button", onclick: done }, t("cancel")), save));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true; msg.textContent = "";
    try {
      const { display_name } = await hub(`/owner/agents/${a.id}/name`, { name: inp.value });
      for (const x of S.agents) if (x.id === a.id) x.display_name = display_name; // read again since, maybe
      toast(t("rename.saved", { handle: a.handle, name: display_name }));
      const here = form.isConnected;
      form.remove(); renderAll(); refreshSoon(true);
      if (here) backInBot(botTab, ".rename");
    } catch (err) { msg.textContent = t("save.failed", { why: friendly(err) }); }
    save.disabled = false;
  });
  $("bot-page-set").prepend(form);
  inp.focus(); inp.select?.();
}
// ---- a picture of one's own for a bot ----
// Only while plans are on, and one of them has it. The hub decides for this bot.
const iconPlan = () => planNow()?.plans.find((x) => x.own_icon);
const ICON_TYPES = "image/png,image/jpeg,image/webp,image/gif,image/avif,image/heic,image/heif,image/bmp";
async function openIcon(a) {
  S.iconId = a.id;
  $("icon-title").textContent = t("icon.title", { name: a.display_name });
  $("icon-body").replaceChildren(el("p", { class: "muted" }, t("loading")));
  openSheet("icon-sheet");
  let state;
  try { state = await hub(`/owner/agents/${a.id}/icon`); } catch (err) {
    if (S.iconId === a.id) $("icon-body").replaceChildren(el("p", { class: "error", role: "alert" }, friendly(err)));
    return;
  }
  if (S.iconId === a.id) showIcon(a, state);
}
// What it has now, and what can be done about it.
function showIcon(a, state, why = "") {
  const name = iconPlan()?.name ?? "";
  const msg = el("p", { class: "error", role: "alert" }, why);
  const box = [el("div", { class: "icon-now" }, face(a.handle))];
  if (state.allowed) {
    const inp = el("input", { type: "file", accept: ICON_TYPES, hidden: true, onchange: () => { if (inp.files[0]) pickIcon(a, state, inp.files[0]); } });
    box.push(inp, el("button", { type: "button", class: "primary wide", onclick: () => inp.click() }, t("icon.pick")), msg, el("p", { class: "help" }, t("icon.help")), learnMore(el("p", { class: "help" }, t("icon.help.more"))));
  } else {
    box.push(el("div", { class: "fix" }, el("div", {}, t(state.yours ? "icon.plan.yours" : "icon.plan.theirs", { name })), state.stored ? el("div", {}, t("icon.kept", { name })) : null,
      state.yours ? el("div", {}, el("button", { type: "button", class: "primary", onclick: () => { closeSheet("icon-sheet"); closeSheet("bot-sheet"); openPlan(); } }, t("plan.open"))) : null), msg);
  }
  if (state.stored) box.push(el("button", { type: "button", class: "wide", onclick: () => dropIcon(a, state) }, t(state.allowed ? "icon.builtin" : "icon.delete")));
  const read = !!$("icon-body").querySelector(".learn-more")?.open;
  $("icon-body").replaceChildren(...box);
  if (read && state.allowed) $("icon-body").querySelector(".learn-more").open = true;
}
async function pickIcon(a, state, file) {
  const type = SAME_TYPE[file.type] ?? file.type;
  if (!ICON_TYPES.split(",").includes(type)) return showIcon(a, state, t("icon.badtype"));
  if (file.size > 25 << 20) return showIcon(a, state, t("err.toobig", { n: 25 }));
  let tool, picture;
  try { tool = await import("./icon.js"); picture = await tool.openPicture(file); } catch (e) {
    console.error(e);
    const why = !tool && await gone(new URL("icon.js", import.meta.url).href) ? reloadNote() : t("icon.unreadable");
    return S.iconId === a.id && showIcon(a, state, why);
  }
  if (S.iconId !== a.id) return;
  const canvas = el("canvas", { class: "crop", tabindex: "0", role: "img", "aria-label": t("icon.crop.label") });
  const small = el("canvas", { width: 128, height: 128 });
  const msg = el("p", { class: "error", role: "alert" }), save = el("button", { class: "primary" }, t("brief.save"));
  const crop = tool.cropper(picture, canvas, () => { const c = small.getContext("2d"); c.clearRect(0, 0, 128, 128); c.drawImage(canvas, 0, 0, 128, 128); });
  const form = el("form", {}, canvas, el("p", { class: "help" }, t("icon.crop")),
    el("label", { class: "field" }, el("span", {}, t("icon.zoom")), el("input", { type: "range", min: 1, max: 4, step: .01, value: 1, oninput: (e) => crop.zoom(Number(e.target.value)) })),
    el("div", { class: "icon-small" }, el("span", { class: "face own", "aria-hidden": "true" }, small), el("span", { class: "muted small" }, t("icon.small"))), msg,
    el("div", { class: "row" }, el("button", { type: "button", onclick: () => showIcon(a, state) }, t("cancel")), save));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true; msg.textContent = "";
    try {
      const blob = await tool.toFile(canvas);
      const { icon } = await hub(`/owner/agents/${a.id}/icon`, { image: await tool.toBase64(blob) });
      S.icons.set(icon, { url: URL.createObjectURL(blob), until: Infinity }); // no need to download it
      iconSet(a, icon, t("icon.saved", { handle: a.handle }));
    } catch (err) { msg.textContent = t("save.failed", { why: friendly(err) }); }
    save.disabled = false;
  });
  $("icon-body").replaceChildren(form);
}
async function dropIcon(a, state) {
  const yes = t(state.allowed ? "icon.builtin" : "icon.delete");
  if (!await ask(t(state.allowed ? "icon.drop.ask" : "icon.delete.ask"), t("icon.drop.text"), yes)) return;
  try {
    await hub(`/owner/agents/${a.id}/icon`, { image: null });
    iconSet(a, null, t("icon.removed", { handle: a.handle }));
  } catch (err) { if (S.iconId === a.id) showIcon(a, state, t("save.failed", { why: friendly(err) })); }
}
function iconSet(a, icon, said) {
  for (const x of S.agents) if (x.id === a.id) x.icon = icon; // read again since, maybe
  toast(said);
  S.typing.key = null; // as in dressBot
  if (S.iconId === a.id) closeSheet("icon-sheet");
  renderAll(); refreshSoon(true);
}
// ---- another face for a bot ----
// Put together from the parts that faces.js draws, or a random one. What it had
// from the start stays one press away. While this is open it is all there is in the sheet.
const PIPS = { 1: "5", 2: "19", 3: "159", 4: "1379", 5: "13579", 6: "134679" }; // which of the nine places have a dot
const dieArt = (n) => `<svg viewBox="0 0 24 24"><rect x="1" y="1" width="22" height="22" rx="6"/>${[...PIPS[n]].map((k) => `<circle cx="${6.5 + ((k - 1) % 3) * 5.5}" cy="${6.5 + Math.floor((k - 1) / 3) * 5.5}" r="2"/>`).join("")}</svg>`;
function dressBot(a) {
  const colour = faceColor(a.handle), had = readFace(a.face);
  let rolling = 0, look = had, part = "head"; // look null: the face it had from the start
  const drawn = (l) => drawFace("", colour, { look: l ?? looks(a.handle, a.created_at) }); // without its name: what the bot does elsewhere, such as a smile, would hide the eyes
  const stage = el("div", { class: "dress-stage" }), options = el("div", { class: "dress-options", role: "group" });
  const tabs = el("div", { class: "dress-tabs", role: "group", "aria-label": t("face.change") }), msg = el("p", { class: "error", role: "alert" });
  const save = el("button", { class: "primary" }, t("brief.save"));
  const own = el("button", { type: "button", onclick: () => wear(null) }, t("face.original"));
  const die = el("span", { class: "die", "aria-hidden": "true" }); let pips = 5; die.innerHTML = dieArt(pips);
  const dice = el("button", { type: "button", class: "dress-any", onclick: () => roll() }, die, t("face.random"));
  const show = () => {
    const base = look ?? looks(a.handle); // a face from before has no parts to change: begin with the new one of its name
    stage.replaceChildren(drawn(look));
    own.disabled = !look; save.disabled = !!rolling || (look && faceText(look)) === (had && faceText(had));
    tabs.replaceChildren(...Object.keys(PARTS).map((k) => el("button", { type: "button", "data-part": k, "aria-pressed": String(k === part), onclick: () => { part = k; show(); tabs.querySelector("[aria-pressed=true]").focus(); } }, t(`face.${k}`))));
    options.setAttribute("aria-label", t(`face.${part}`));
    options.replaceChildren(...PARTS[part].map((x, i) => el("button", { type: "button", "data-x": x, "aria-label": t("face.option", { part: t(`face.${part}`), n: i + 1 }), "aria-pressed": String(look?.[part] === x),
      onclick: () => { wear(fit({ ...base, [part]: x }, part)); options.children[i].focus({ preventScroll: true }); } }, drawn(fit({ ...base, [part]: x }, part)))));
  };
  const wear = (l) => { land(); look = l; msg.textContent = ""; show(); hop(stage.firstChild); };
  // The dice: it tumbles, a few faces go by, and one stays. Choosing a part meanwhile ends it.
  const land = () => { clearTimeout(rolling); rolling = 0; dice.classList.remove("rolling"); };
  const turn = () => { pips = (pips + Math.floor(Math.random() * 5)) % 6 + 1; die.innerHTML = dieArt(pips); }; // never the same number twice
  const roll = () => {
    if (rolling) return;
    turn();
    if (calm()) return wear(anyLook());
    let left = 5;
    dice.classList.add("rolling"); save.disabled = true;
    const next = () => {
      if (!form.isConnected) return land();
      if (!left--) return wear(anyLook());
      turn(); stage.replaceChildren(drawn(anyLook()));
      rolling = setTimeout(next, 90);
    };
    rolling = setTimeout(next, 90);
  };
  const form = el("form", { class: "dress" }, stage,
    el("div", { class: "dress-acts" }, dice, own),
    tabs, options, el("p", { class: "help" }, t("face.help")), msg,
    el("div", { class: "row" }, el("button", { type: "button", onclick: () => { form.remove(); backInBot("set", ".dress-open"); } }, t("cancel")), save));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true; msg.textContent = "";
    try {
      const { face: saved } = await hub(`/owner/agents/${a.id}/face`, { face: look && faceText(look) });
      for (const x of S.agents) if (x.id === a.id) x.face = saved; // read again since, maybe
      toast(t(saved ? "face.saved" : "face.back", { handle: a.handle }));
      const here = form.isConnected;
      form.remove();
      S.typing.key = null; // the row that says who is at work keeps its faces
      renderAll(); refreshSoon(true);
      if (here) backInBot(botTab, ".dress-open");
    } catch (err) { msg.textContent = t("save.failed", { why: friendly(err) }); save.disabled = false; }
  });
  show();
  $("bot-page-set").prepend(form);
  form.querySelector(".dress-any").focus({ preventScroll: true });
}
// ---- what the person is called in this workspace ----
function renderMe() {
  const name = person(S.session.user.id)?.display_name;
  // Writing even the same text under the pointer breaks off a click in WebKit.
  const put = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
  put("me-name", name ?? t("me.none"));
  $("me-name").classList.toggle("none", !name);
  put("me-face", personLetter(S.session.user.id));
  put("account-name", name ?? "");
  if (name && document.activeElement === $("account-set-name")) $("account-menu").focus(); // a hidden button loses it
  $("account-name").hidden = !name; $("account-set-name").hidden = !!name;
  placeAccountMenu();
}
// ---- settings: the kinds on the left, the one picked on the right ----
// On a phone the kinds come first, and the picked one covers them (class "in").
const SETS = [...$("set-nav").querySelectorAll("[data-set]")].map((b) => b.dataset.set);
const setOpen = (...ids) => $("settings-sheet").open && ids.includes(openSet.at);
function openSet(id = null) {
  const box = $("settings-sheet");
  if (!box.open) {
    $("me-input").value = person(S.session.user.id)?.display_name ?? "";
    say($("me-msg"), () => "");
    // Safari does not focus a pressed button, and the dialog gives the focus back to what had it.
    if (document.activeElement === document.body) $("set-open").focus();
    S.ws = S.newLink = null;
    renderSetNav();
    openSheet("settings-sheet");
  }
  const read = showSet(id ?? "me", !!id);
  if (!id && narrow.matches) $("me-open").focus();
  return read;
}
function showSet(id, into = true) {
  const other = openSet.at !== id || !into;
  openSet.at = id;
  $("settings-sheet").classList.toggle("in", into);
  for (const x of SETS) {
    $(`set-${x}`).hidden = x !== id;
    if (x === id) $(`${x}-open`).setAttribute("aria-current", "true"); else $(`${x}-open`).removeAttribute("aria-current");
  }
  say($("set-heading"), () => t(SET_TITLE[id]));
  if (other) $("set-body").scrollTop = 0;
  if (into && narrow.matches) $("set-heading").focus(); // what was pressed is out of sight now
  return SET_READ[id]?.();
}
const SET_TITLE = { me: "set.me", look: "look.title", push: "push.title", ws: "set.ws", people: "people.title", archived: "archived.title", plan: "plan.title", friends: "friends.title", audit: "audit.title", help: "set.help" };
const SET_READ = {
  me: () => { askLock(); return Promise.all([readDevices(), readPasskeys()]); }, // waited for by toPasskeys
  ws: () => openWs(), people: () => openWs(), archived: () => renderArchived(),
  plan: () => { renderPlanSheet(); loadPlan(); }, friends: () => { renderFriends(); return loadFriends(); }, audit: () => openAudit(),
  push: () => S.push?.open(),
};
function backToSets() { $("settings-sheet").classList.remove("in"); $(`${openSet.at}-open`).focus(); }
// Which kinds there are for this person. One that is gone while it is open gives way to the first;
// the archived channels stay, to say that there are none left.
function renderSetNav() {
  $("audit-open").hidden = !S.session || !runsWorkspace();
  $("plan-open").hidden = !planNow();
  $("friends-open").hidden = !S.friends?.enabled;
  $("archived-open").hidden = !S.archived.length;
  $("push-open").hidden = !S.push;
  const put = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
  put("people-count", S.people.length ? t("set.people", { n: S.people.length }) : "");
  put("archived-count", S.archived.length ? String(S.archived.length) : "");
  put("plan-name", planNow() ? planName(S.plan.plan) : "");
  if (setOpen("audit", "plan", "friends") && $(`${openSet.at}-open`).hidden) showSet("me", $("settings-sheet").classList.contains("in"));
}
// passkeys.js, where the browser knows passkeys and the owner has switched them on; null everywhere else. Asked once.
let keysPart = null;
const passkeysPart = () => keysPart ??= !globalThis.PublicKeyCredential ? Promise.resolve(null)
  : import("./passkeys.js").then(async (m) => await m.offered() ? m : null).catch(() => (keysPart = null)); // no network: again the next time
let passkeyLogin = null, passkeys = null, offering = null;
// What a passkey they signed in with brought along to open 🔒 channels: in memory only, as a key that can't be read out.
// It waits here for loadSecret(), and nowhere else, until that has used it, the server says that this account has no keys,
// or they sign out. While there is no answer it stays, or they would have to be asked for the passkey again.
let withPasskey = null;
function takeHeld() {
  const before = withPasskey; // still there when loading is tried again
  if (passkeyLogin) withPasskey = passkeysPart().then((m) => m?.takeHeld() ?? before);
}
// What a press on the sign-in page came to: on a small phone it can be below what is in view.
const seeMsg = () => $("login-msg").scrollIntoView?.({ block: "nearest" });
// The page opened with why a link did not work. The passkey button comes a moment later and pushes that down, so this waits
// for it, a second at most. Once only, and not for someone who is typing by then.
const seeWhy = () => Promise.race([offering, new Promise((ok) => setTimeout(ok, 1000))]).then(() => { if (!document.activeElement?.closest("#login input")) seeMsg(); });
async function offerPasskey() {
  const m = await passkeysPart();
  if (!m || S.session || $("login").hidden) return;
  await loadCheck();
  if (S.session || $("login").hidden) return;
  passkeyLogin ??= m.openLogin({ sb, friendly, asPerson, unseen: async (signal) => check?.take(signal), tell: (words, bad) => { $("login-msg").className = bad ? "error" : "muted"; say($("login-msg"), words); seeMsg(); } });
  passkeyLogin.show();
}
async function openKeys() {
  const m = await passkeysPart();
  if (!m || !S.session) return null;
  return passkeys ??= m.openPasskeys({ sb, el, ask, ago, friendly, toast, openSheet, closeSheet, linkToken, email: () => S.session?.user.email, me: () => S.session?.user.id, stillIn: stillSignedIn, added: endPasskeyTip,
    opens: () => S.secret?.opens() ?? null, changed: () => S.secret?.lookCopies(),
    hasKeys: () => !!S.secret?.hasKeys, old: () => S.secret?.old() ?? null, left: (ids) => S.secret?.oldLeft(ids) });
}
const readPasskeys = async () => { await (await openKeys())?.load(); };
// The devices stand above them, so both have to be there first.
async function toPasskeys() {
  await openSet("me");
  if (!setOpen("me") || $("passkeys").hidden) return;
  $("passkeys").scrollIntoView(); $("passkeys").focus({ preventScroll: true });
}
// Adding one from elsewhere. It starts at once: browsers open their window only shortly after a press.
async function addPasskey() {
  const read = openSet("me");
  (await openKeys())?.add();
  await read;
  if (setOpen("me") && !$("passkeys").hidden) $("passkeys").scrollIntoView({ block: "end" });
}
// Right after signing in by mail, an account without a passkey is asked whether to add one: once. The answer goes with
// the account, like that of the guide, as a passkey does: who said no on the phone is not asked again on the computer.
const PASSKEY_TIP = "botdle.passkey-tip."; // by person: "off" on this device, until the account has it
const tipOver = (user) => user.user_metadata?.passkey_tip === "off";
function endPasskeyTip() {
  $("passkey-tip").hidden = true;
  if (!tipOver(S.session.user)) markAccount(PASSKEY_TIP + S.session.user.id, "passkey_tip", "off");
}
$("passkey-tip-no").addEventListener("click", () => { endPasskeyTip(); $("body").focus({ preventScroll: true }); });
// How and when this sign-in was made is in its token, also after the page was loaded again. The database has the last word
// on the time. Those of the last ten minutes: [{ method, timestamp }].
function justSignedIn() {
  try {
    const { amr } = JSON.parse(atob(S.session.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return amr.filter((x) => Date.now() - x.timestamp * 1000 < 600000);
  } catch { return []; }
}
const justByMail = () => justSignedIn().some((x) => ["otp", "magiclink", "invite", "email/signup"].includes(x.method));
// Signed in where the keys of 🔒 channels, made on another device, are not open yet: said until it is answered or they are
// open, for each sign-in. Where something else is asked or said at the same place, that comes first (style.css), so
// that it is shown here doesn't mean that it was seen.
const LOCKED_TIP = "botdle.locked-tip"; // the last sign-in it was answered for
let lockedAt = null; // the sign-in it is said for
function tellLocked() {
  lockedAt = null;
  const [last] = justSignedIn();
  if (!last || !keysLocked()) return;
  const which = `${S.session.user.id} ${last.timestamp}`;
  try { if (localStorage.getItem(LOCKED_TIP) === which) return; } catch { /* storage may be blocked */ }
  lockedAt = which; $("locked-tip").hidden = false;
}
function toldLocked() {
  try { if (lockedAt) localStorage.setItem(LOCKED_TIP, lockedAt); } catch { /* storage may be blocked */ }
  lockedAt = null;
}
$("locked-tip-go").addEventListener("click", () => {
  toldLocked();
  S.secret?.open();
  // Opened: the button that had the focus is gone with the line.
  $("e2e-sheet")?.addEventListener("close", () => { if ($("locked-tip").hidden) $("body").focus({ preventScroll: true }); }, { once: true });
});
$("locked-tip-no").addEventListener("click", () => { toldLocked(); $("locked-tip").hidden = true; $("body").focus({ preventScroll: true }); });
async function offerPasskeyTip(guided) {
  const { user } = S.session;
  if (tipOver(user) || !justByMail()) return;
  try { if (localStorage.getItem(PASSKEY_TIP + user.id) === "off") { endPasskeyTip(); return; } } catch { /* storage may be blocked */ }
  await guided;
  const may = () => S.session?.user.id === user.id && !tipOver(S.session.user) && !guide.on && $("push-note").hidden;
  if (may()) await (await openKeys())?.offer(may);
}
// Where this person is signed in, and the AI assistants that use their account: devices.js.
let devices = null;
async function readDevices() {
  try {
    devices ??= (await import("./devices.js")).openDevices({ sb, el, ask, learnMore, ago, howLong, friendly, toast, revoke, stillIn: stillSignedIn,
      lifetime: () => S.session?.expires_in ?? 3600, passkeys: () => !!passkeys?.any(), renewKeys: () => S.secret?.hasKeys ? () => S.secret.renew() : null });
  } catch (err) { $("devices").replaceChildren(el("p", { class: "error" }, t("devices.failed", { why: friendly(err) }))); return; }
  await devices.load();
}
async function saveMe(e) {
  e.preventDefault();
  $("me-save").disabled = true; say($("me-msg"), () => "");
  try {
    const { display_name } = await hub("/owner/me/name", { workspace_id: S.workspace.id, name: $("me-input").value });
    const me = person(S.session.user.id);
    if (me) me.display_name = display_name;
    toast(display_name ? t("me.saved", { name: display_name }) : t("me.cleared"));
    renderMe(); refreshSoon(true);
  } catch (err) { say($("me-msg"), () => t("save.failed", { why: friendly(err) })); }
  $("me-save").disabled = false;
  if ($("settings-sheet").open && document.activeElement === document.body) $("me-save").focus(); // a disabled button loses it
}
// ---- pressing a bot in the conversation ----
// A button that opens its window. In the middle of a sentence it is a span, so that the
// words around it still wrap and can be selected.
const pressBot = (a, cls, ...kids) => el("button", { type: "button", class: cls, "aria-haspopup": "dialog", title: t("botcard.open", { name: a.display_name }), onclick: () => openBot(a.id) }, kids);
const atBot = (a, text) => el("span", { class: "at-bot", role: "button", tabindex: "0", "aria-haspopup": "dialog", title: t("botcard.open", { name: a.display_name }), onclick: () => openBot(a.id),
  onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openBot(a.id); } } }, text);
// Only the workspace owner may change it; the hub checks again.
function humanOnlySetting(a) {
  const inp = el("input", { type: "checkbox", class: "human-only", checked: a.human_only });
  inp.addEventListener("change", () => saveHumanOnly(a, inp));
  return el("label", { class: "switch" }, inp, el("span", {}, el("b", {}, t("bot.humanonly.set")),
    el("span", { class: "help" }, t("bot.humanonly.help"))));
}
// Whose bot it is, as the hub decides it: who connected it, while they are still here.
const botOwner = (a) => person(a.created_by) ? a.created_by : S.workspace.owner_id;
// In someone else's workspace, and neither owner nor admin there.
const onlyMember = () => S.workspace.owner_id !== S.session.user.id && person(S.session.user.id)?.role === "member";
// Who may change the open channel: an owner or admin of the workspace, and who made it.
const managesChannel = (pane = S) => !onlyMember() || pane.members.some((m) => m.user_id === S.session.user.id && m.permission === "admin");
// Whom the bot listens to. Its owner changes it; the others see how it is. Alone in the workspace there is nothing to it.
const hearsSome = (a) => a.audience && (S.people.length > 1 || a.audience === "members");
const audienceText = (a) => a.audience === "members" ? t("bot.audience.members") : t("bot.audience.owner", { who: personName(botOwner(a)) });
function audienceSetting(a) {
  const inp = el("input", { type: "checkbox", class: "audience", checked: a.audience === "members" });
  inp.addEventListener("change", async () => {
    inp.disabled = true;
    try {
      const { audience, failed_events: n } = await hub(`/owner/agents/${a.id}/audience`, { audience: inp.checked ? "members" : "owner" });
      for (const x of S.agents) if (x.id === a.id) x.audience = audience;
      toast(audience === "members" ? t("bot.audience.on", { handle: a.handle }) : n ? t("bot.audience.off.failed", { handle: a.handle, n }) : t("bot.audience.off", { handle: a.handle }));
      refreshSoon(true);
    } catch (err) { inp.checked = !inp.checked; toast(t("save.failed", { why: friendly(err) })); }
    inp.disabled = false;
  });
  return el("label", { class: "switch" }, inp, el("span", {}, el("b", {}, t("bot.audience.set")), el("span", { class: "help" }, t("bot.audience.help"))));
}
// What a bot may do in Botdle. Only the hub enforces it; here people see and
// change the two layers, each its own: the bot's owner, and the workspace's
// owner or admins, who can also do it for one channel.
const GUARDED = ["wake_bots", "create_tasks", "attach_files"];
// And one that has three answers, for the workspace as a whole: no row is "ask".
const ASKED_FIRST = "create_channels", RULES = ["off", "ask", "allow"];
async function loadGuard(failedAt = 0) { // failedAt: when the message failed that asks
  const run = ++S.guardRun; S.guardAt = Math.max(S.guardFor === S.workspace.id ? S.guardAt : 0, failedAt); S.guardFor = S.workspace.id;
  if (failedAt) { await null; if (S.guardRun !== run) return; } // several messages drawn at once ask once
  let guard;
  try {
    const [blocks, people] = await Promise.all([
      sb.from("bot_permission_blocks").select("*").eq("workspace_id", S.workspace.id).then(must),
      sb.from("workspace_members").select("user_id,role").eq("workspace_id", S.workspace.id).then(must)]);
    guard = { blocks, people };
  } catch (err) { guard = { failed: err }; } // said where the settings would be
  if (S.guardRun !== run) return; // asked again meanwhile, or signed out
  S.guard = guard; S.guardDone = run;
  const at = document.activeElement?.dataset.guard; // the keyboard stays on the box it just changed
  renderBotSheet(); if ($("channel-sheet").open) renderRoom(channelById()); // it is also read for a failed message
  renderLists(); // which says whom to ask
  if (at) document.querySelector(`dialog[open] [data-guard="${at}"]`)?.focus();
}
const isAdmin = () => S.workspace.owner_id === S.session.user.id
  || S.guard.people.some((p) => p.user_id === S.session.user.id && ["owner", "admin"].includes(p.role));
// As the hub decides it: who added the bot, while they are still here.
const ownerOf = (a) => S.guard.people.some((p) => p.user_id === a.created_by) ? a.created_by : S.workspace.owner_id;
// What was taken away. A row can also give something: then it is no block.
const blocksOf = (a) => S.guard.blocks.filter((b) => b.agent_id === a.id && b.mode !== "allow");
// As private.bot_channel_rule: what a former owner of the bot allowed no longer counts.
function ruleOf(a, layer) {
  const row = S.guard.blocks.find((b) => b.agent_id === a.id && b.action === ASKED_FIRST && b.layer === layer);
  return !row || (layer === "bot_owner" && row.mode === "allow" && row.set_by !== ownerOf(a)) ? "ask" : row.mode ?? "off";
}
const same = (b, layer, channel) => b.layer === layer && (b.channel_id ?? null) === channel;
// A task needs waking as well, as in the hub (private.bot_denied_by).
const stoppedBy = (action) => action === "create_tasks" ? ["create_tasks", "wake_bots"] : [action];
const cannot = (a, action, channel) => blocksOf(a).some((b) => stoppedBy(action).includes(b.action) && (b.channel_id == null || b.channel_id === channel));
function guardBox(a, layer, channel, action, mayChange, more = {}) {
  const inp = el("input", { type: "checkbox", checked: !blocksOf(a).some((b) => b.action === action && same(b, layer, channel)), disabled: !mayChange,
    "data-guard": [a.id, layer, channel ?? "", action].join(" "), ...more });
  inp.addEventListener("change", async () => {
    try {
      await hub(`/owner/agents/${a.id}/permissions`, { layer, action, allowed: inp.checked, channel_id: channel });
      toast(t(inp.checked ? "guard.on" : "guard.off", { handle: a.handle, what: t(`guard.${action}`) }));
    } catch (err) { inp.checked = !inp.checked; toast(t("save.failed", { why: friendly(err) })); }
    loadGuard();
  });
  return inp;
}
// Three rows. A tick is what is set for this channel; one that does nothing now, as someone else or another switch is in
// its way, keeps its tick, in grey, and says so in words.
function guardRows(a, channel, mayChange) {
  let idle = false;
  const rows = GUARDED.map((action) => {
    const inp = guardBox(a, "workspace", channel, action, mayChange);
    const all = blocksOf(a).filter((b) => b.action === action && b.channel_id == null).map((b) => b.layer), here = !inp.checked;
    const why = all.length > 1 || (here && all[0] === "bot_owner") ? "guard.off.both" : all.length ? `guard.off.${all[0]}`
      : here ? "guard.off.channel" : cannot(a, action, channel) ? "guard.off.wake" : null, off = why && inp.checked;
    if (off) { inp.classList.add("idle"); idle = true; }
    return el("label", { class: "switch", "data-row": action }, inp, el("span", {}, el("b", {}, t(`guard.${action}`)), off && [" ", el("span", { class: "pill" }, t("guard.idle"))],
      why && el("span", { class: "help" }, t(why))));
  });
  return [el("div", { class: "rows guards", "data-row": "guards" }, rows), idle && el("p", { class: "help" }, t("guard.idle.help"))];
}
// Why it can't do this in any channel, or null when it can.
function whyNot(a, action) {
  const off = blocksOf(a).filter((b) => b.action === action && b.channel_id == null);
  return off.length > 1 ? "guard.off.both" : off.length ? `guard.off.${off[0].layer}` : cannot(a, action, null) ? "guard.off.wake" : null;
}
// What was taken away for one channel only, a line each.
const guardChannels = (a) => S.channels.map((c) => [c, blocksOf(a).filter((b) => b.channel_id === c.id).map((b) => t(`guard.${b.action}`))]).filter(([, x]) => x.length)
  .map(([c, what]) => el("p", { class: "help" }, t("guard.channels", { channel: c.name, what: what.join(t("list.comma")) }), pausedPill(c)));
// On the first page of its window: what it can't do now, and why. Null: nothing was taken away.
function limitsBox(a) {
  if (!S.guard || S.guard.failed) return null;
  const no = new Map();
  for (const action of [...GUARDED, ASKED_FIRST]) { const why = whyNot(a, action); if (why) no.set(why, [...(no.get(why) ?? []), t(`guard.${action}`)]); }
  const n = [...no.values()].flat().length, channels = guardChannels(a);
  return n || channels.length ? el("div", { class: "fix limits", "data-id": "limits" }, n ? el("b", {}, t("guard.cannot", { n })) : null,
    [...no].map(([why, what]) => el("div", {}, t("guard.cannot.why", { what: what.join(t("list.comma")), why: t(why) }))), channels,
    el("div", {}, el("button", { type: "button", class: "small-btn", onclick: () => showBotTab("rights", true) }, t("guard.see")))) : null;
}
const guardLine = (key, cls = "pill") => el("p", { class: "help" }, el("span", { class: cls }, t(key)), " ", t(`${key}.help`));
const guardMore = () => [guardLine("guard.sure", "pill ok"), ...["guard.claim.more", "guard.sent"].map((k) => el("p", { class: "help" }, t(k)))];
// Making channels: how far each side lets it go, and what comes of both.
function askedFirst(a, layers, may) {
  const why = whyNot(a, ASKED_FIRST), what = t(`guard.${ASKED_FIRST}`);
  const pick = (layer) => {
    const was = ruleOf(a, layer), sel = el("select", { disabled: !may[layer], "data-guard": [a.id, layer, "", ASKED_FIRST].join(" "), "aria-label": t("guard.box", { what, who: t(`guard.${layer}`) }),
      onchange: async () => {
        const mode = sel.value;
        sel.disabled = true;
        try {
          await hub(`/owner/agents/${a.id}/permissions`, { layer, action: ASKED_FIRST, mode });
          toast(t("guard.create_channels.saved", { handle: a.handle, mode: t(`guard.create_channels.${mode}`) }));
        } catch (err) { sel.value = was; toast(t("save.failed", { why: friendly(err) })); }
        sel.disabled = false; sel.focus(); // before it is drawn again, which leaves the keyboard where it is
        loadGuard();
      } }, RULES.map((m) => el("option", { value: m }, t(`guard.create_channels.${m}`))));
    sel.value = was;
    return el("label", {}, el("span", {}, t(`guard.${layer}`)), sel);
  };
  return el("div", { class: "guard-ask", role: "group", "aria-label": what }, el("div", {}, el("b", {}, what),
    why ? el("span", { class: "why" }, t(why)) : el("span", { class: "help" }, t(layers.every((l) => ruleOf(a, l) === "allow") ? "guard.create_channels.direct" : "guard.create_channels.asks"))),
    el("div", { class: "guard-picks" }, layers.map(pick)), el("p", { class: "help" }, t("guard.create_channels.both")));
}
const guardFailed = () => el("p", { class: "help" }, t("guard.failed", { why: friendly(S.guard.failed) }));
function guardSection(a) {
  if (S.guard.failed) return el("div", { class: "section guard" }, el("h3", {}, t("guard.title")), guardFailed());
  const may = { bot_owner: ownerOf(a) === S.session.user.id, workspace: isAdmin() }, layers = Object.keys(may);
  const more = learnMore(el("p", { class: "help" }, t("guard.both.more")), guardMore());
  more.open = !!$("bot-page-rights").querySelector(`[data-id="guard ${a.id}"] .learn-more[open]`); // it stays open when a box is changed
  return el("div", { class: "section guard", "data-id": `guard ${a.id}` }, el("h3", { id: "bot-guard-title" }, t("guard.title")),
    el("table", { "aria-labelledby": "bot-guard-title" }, el("thead", {}, el("tr", {}, el("th", { scope: "col" }, t("guard.everywhere")), layers.map((l) => el("th", { scope: "col" }, t(`guard.${l}`))))),
      el("tbody", {}, GUARDED.map((action) => {
        const why = whyNot(a, action);
        return el("tr", {}, el("th", { scope: "row" }, t(`guard.${action}`), why ? el("span", { class: "why" }, t(why)) : el("span", { class: "help" }, t("guard.can"))),
          layers.map((l) => el("td", {}, el("label", {}, guardBox(a, l, null, action, may[l], { "aria-label": t("guard.box", { what: t(`guard.${action}`), who: t(`guard.${l}`) }) })))));
      }))),
    !may.workspace && guardChannels(a), el("p", { class: "help" }, t("guard.both")), askedFirst(a, layers, may), guardLine("guard.claim"), more);
}
// What an owner or admin of the workspace allows it in one channel only; the others read above what was taken away there.
function guardEach(a) {
  if (S.guard.failed || !isAdmin()) return null;
  const id = `each ${a.id}`, seats = S.seats?.id === a.id ? S.seats : null, fresh = !document.querySelector(`#bot-body [data-id="${id}"]`);
  const inside = (c) => c.id === S.channelId ? seatHere(a) || seats?.channels?.has(c.id) : seats?.channels?.has(c.id);
  const list = openFirst(S.channels.filter((c) => (inside(c) && !isLocked(c.id)) || blocksOf(a).some((b) => b.channel_id === c.id)));
  if (seats?.channels?.size && !seats.failed && !list.length) return null; // it is in some, but none where this can be set
  return steadyBox(id, [el("h3", { "data-row": "title" }, t("guard.each.title")),
    !seats ? el("p", { class: "muted small", "data-row": "loading" }, t("loading")) : seats.failed && el("p", { class: "help", "data-row": "failed" }, t("seats.failed", { why: friendly(seats.failed) })),
    seats?.channels && !list.length && el("p", { class: "muted small", "data-row": "none" }, t("seats.none")),
    list.length > 0 && el("div", { class: "rows", "data-row": "rows" }, list.map((c) => {
      const no = GUARDED.filter((x) => cannot(a, x, c.id)).map((x) => t(`guard.${x}`));
      const row = foldRow(c.id, titled(channelTitle(c), ...no.length ? [t("guard.no", { what: no.join(t("list.comma")) })] : []), guardRows(a, c.id, true));
      if (fresh && c.id === S.channelId) row.open = true;
      return row;
    }))]);
}
// The newest connector for install.sh, git and a fresh download is the one on
// main. If it can't be read, they get no update hint.
const CONNECTOR_SRC = "https://raw.githubusercontent.com/weiting-tw/Botdle/main/connector/botdle.py";
const updateCmd = () => `curl -fsSL ${SITE}install.sh | sh`;
let latestVersion = null;
// The signed file that connectors update from, by themselves or with
// `botdle update`. main may be ahead of it.
const RELEASE_URL = "https://raw.githubusercontent.com/weiting-tw/Botdle/connector-release/botdle.py.signed";
let publishedVersion = null, publishedAskedAt = 0;
const RELEASE_RETRY = 10 * 60000; // after it could not be read
const versionOf = (s) => /botdle-py\/(\d+)\.(\d+)\.(\d+)/.exec(s ?? "")?.slice(1).map(Number);
async function readVersion(url) {
  try {
    const r = await fetch(url);
    return r.ok ? versionOf(/^VERSION = .*$/m.exec(await r.text())?.[0]) : null;
  } catch { return null; } // offline or blocked
}
async function loadLatestVersion() {
  latestVersion = await readVersion(CONNECTOR_SRC);
  if (latestVersion && S.workspace) renderBots();
}
// Only read when a connector can update from it.
async function loadPublishedVersion() {
  if (publishedVersion || Date.now() - publishedAskedAt < RELEASE_RETRY || !S.connectors.some((c) => { const u = updateCaps(c); return u.command || u.failed || usesRelease(u); })) return;
  publishedAskedAt = Date.now();
  publishedVersion = await readVersion(RELEASE_URL);
  if (publishedVersion && S.workspace) renderBots();
}
function older(c, than) {
  const v = versionOf(c.version);
  if (!v || !than) return false;
  const i = v.findIndex((n, k) => n !== than[k]);
  return i >= 0 && v[i] < than[i];
}
// What a connector says about updating. The bot writes these, so only the exact
// forms count and everything else is ignored.
function updateCaps(c) {
  const u = { os: "other", command: false, auto: null, failed: null, manual: null };
  for (const cap of Array.isArray(c.capabilities) ? c.capabilities : []) {
    if (typeof cap !== "string") continue;
    let m;
    if ((m = /^os:(macos|linux|windows|other)$/.exec(cap))) u.os = m[1];
    else if (cap === "update_command") u.command = true;
    else if ((m = /^auto_update(:git)?$/.exec(cap))) u.auto = m[1] ? "git" : "self";
    else if ((m = /^update_failed:(\d+\.\d+\.\d+)?:(start|crash|signature|download|write)$/.exec(cap))) u.failed = { version: m[1] ?? "", code: m[2] };
    else if ((m = /^update_manual:(off|tool|clone|elsewhere|platform|connect)$/.exec(cap))) u.manual = m[1];
  }
  return u;
}
// A connector that says anything of these updates from the release, by itself or
// with `botdle update`, except where that can't check or replace the file. One that
// runs `botdle listen` has no update_command: a "/update" goes to its agent.
const usesRelease = (u) => !!(u.command || u.auto === "self" || u.failed || u.manual) && !["tool", "clone", "platform"].includes(u.manual);
// Where a connector stands, or null when there is nothing to update. todo: a
// person has to do something, as the connector won't by itself.
function updateState(c) {
  if (!isProgram(c)) return null;
  const u = updateCaps(c);
  // Windows has no automatic updates, also for a connector too old to say so.
  if (!u.failed && !u.manual && !u.auto && u.os === "windows") u.manual = "platform";
  // A bad signature is told whatever any version says, and names none.
  if (u.failed?.code === "signature") return { ...u, code: "signature", todo: true, version: "" };
  const published = u.failed || usesRelease(u);
  // With the release unreadable and no failed version to name, main tells
  // whether there is anything newer at all.
  const to = published ? publishedVersion ?? (u.failed && !u.failed.version ? latestVersion : null) : latestVersion;
  // A failed update is told even when the release can't be read.
  if (!older(c, to) && !(u.failed && !to)) return null;
  const code = u.failed?.code ?? u.manual;
  const version = published && !publishedVersion ? u.failed.version : to.join(".");
  return { ...u, code, todo: !!(u.failed || u.manual || !u.auto), version };
}
// The connector whose update a bot shows, with where it stands, or null. The
// connection that stands for the bot counts before any older one.
function botUpdate(a) {
  const main = liveConnector(a.id);
  const list = main && isProgram(main) ? [main] : S.connectors.filter((c) => c.agent_id === a.id && c.status !== "revoked");
  const states = list.map((c) => [c, updateState(c)]).filter(([, u]) => u);
  return states.find(([, u]) => u.todo) ?? states[0] ?? null;
}

// ---- getting a connector updated ----
// First it updates itself, then someone asks it in a channel, and after that its
// owner does it on that computer.
const ASK_WAIT = 10 * 60000; // then asking has not worked
const HANDLE = /^[a-z0-9][a-z0-9_-]*$/; // only such a handle goes into a command
const NO_SLASH = ["off", "tool", "elsewhere", "clone", "platform", "connect"]; // /update can't do it then
const askedHere = new Map(), asking = new Set();
function askedFor(a, version) {
  let x;
  try { x = JSON.parse(localStorage.getItem(`botdle.update.${a.id}`)); } catch { /* storage may be blocked */ }
  x ??= askedHere.get(a.id);
  return x?.version === version && Number.isFinite(x.at) ? x : null;
}
// The channels the bot is in, for where to ask it, and what was written there of what it does.
let seatsRead = 0;
async function loadSeats(id) {
  const run = ++seatsRead;
  try {
    const rows = await sb.from("channel_members").select("id,channel_id,agent_id,duty").eq("workspace_id", S.workspace.id).eq("agent_id", id).then(must);
    if (S.botId !== id || run !== seatsRead) return; // another bot was opened meanwhile, or it is read again
    S.seats = { id, channels: new Set(rows.map((r) => r.channel_id)), duties: new Map(rows.map((r) => [r.channel_id, r.duty])), rows: new Map(rows.map((r) => [r.channel_id, r])) };
  } catch (e) { // not known, which is not the same as in none
    console.error(e);
    if (S.botId !== id || run !== seatsRead) return;
    S.seats = { ...S.seats, id, failed: e }; // what was read before stays, and what is typed in it
  }
  renderBotSheet();
}
// The open channel if the bot is in it, or the first one it is in. A paused
// channel delivers nothing.
function channelToAsk(a) {
  const open = S.channels.filter((c) => !c.paused_at && !isLocked(c.id));
  return (S.members.some((m) => m.agent_id === a.id && m.channel_id === S.channelId) && open.find((c) => c.id === S.channelId))
    || open.find((c) => S.seats.channels.has(c.id));
}
// The line that updates a connector installed by install.sh. A version that failed
// is tried again before it is put in place, which `botdle update` doesn't do.
const RETRY = "~/.local/bin/botdle auto-update retry";
const oneLine = (u) => ["start", "crash"].includes(u.code) ? RETRY : usesRelease(u) ? "~/.local/bin/botdle update" : updateCmd();
// A connector that knows /update does it itself; an older one hands the request
// to its agent, which may say no.
const takesSlash = (u) => u.command && !NO_SLASH.includes(u.code);
function askText(a, u) {
  if (takesSlash(u)) return `@${a.handle} /update`;
  const how = { clone: "clone", platform: "windows", elsewhere: "elsewhere" }[u.code] ?? "install";
  const key = how === "install" && u.code === "connect" ? "connect" : how;
  return t(`upd.request.${key}`, { handle: a.handle, version: u.version, cmd: oneLine(u) });
}
async function askUpdate(a, u, ch) {
  if (asking.has(a.id)) return;
  asking.add(a.id); renderBotSheet();
  try {
    must(await sb.from("messages").insert({
      workspace_id: S.workspace.id, channel_id: ch.id, sender_kind: "human",
      sender_user_id: S.session.user.id, body: askText(a, u), idempotency_key: crypto.randomUUID(),
    }));
    const x = { version: u.version, at: Date.now(), channel: ch.id, slash: takesSlash(u) };
    askedHere.set(a.id, x);
    try { localStorage.setItem(`botdle.update.${a.id}`, JSON.stringify(x)); } catch { /* kept until the page closes */ }
    toast(t("upd.sent", { channel: ch.name }));
    refreshSoon();
  } catch (err) { toast(t("send.failed", { why: friendly(err) })); }
  asking.delete(a.id); renderBotSheet();
}
// What to run on that computer.
function byHand(a, c, u) {
  const help = (key, params) => el("p", { class: "help" }, parts(key, params));
  const named = HANDLE.test(a.handle);
  const os = ["macos", "linux", "windows"].includes(u.os) ? u.os : "other";
  const out = [help(c.paired_at ? "upd.machine" : "upd.machine.nodate",
    { date: c.paired_at && date(c.paired_at, { year: "numeric", month: "numeric", day: "numeric" }), handle: a.handle, what: t(`upd.os.${os}`) })];
  if (u.code === "start" || u.code === "crash") { // install.sh would put in the very version that fails
    out.push(help("upd.retry"), cmdRow(RETRY));
    const log = logLine(os, a.handle);
    if (log) out.push(help("upd.log"), cmdRow(log), learnMore(help("upd.log.more")));
  } else if (u.code === "download") { // nothing to install: it tries again by itself
    out.push(help("upd.network"));
  } else if (u.code === "off") {
    out.push(help("upd.on"), cmdRow("~/.local/bin/botdle auto-update on"), help("upd.once"), cmdRow(oneLine(u)));
  } else if (u.code === "clone") {
    out.push(help("upd.clone"), cmdRow("git pull --ff-only"));
  } else if (u.code === "elsewhere") {
    out.push(help("upd.elsewhere"), cmdRow("python3 botdle.py update"), learnMore(help("upd.elsewhere.more")));
  } else if (u.code === "platform") {
    out.push(help("upd.windows"), el("a", { href: CONNECTOR_SRC, target: "_blank", rel: "noopener" }, "botdle.py"));
  } else {
    out.push(help(u.code === "connect" ? "upd.run.connect" : usesRelease(u) ? "upd.run.idle" : "upd.run"), cmdRow(oneLine(u)));
    // Its connect code is used up, so it can't be started the way it was.
    if (u.code === "connect") out.push(help("upd.restart"), ...(named ? [cmdRow(`~/.local/bin/${runCmd(a.handle)}`)] : []));
  }
  return out;
}
function updateBox(a, c, u, may) {
  const v = u.version ? ` ${u.version}` : "";
  const online = health(c).online;
  const box = el("div", { class: "fix update" }, el("div", {}, parts(u.todo ? "upd.new" : online ? "upd.auto" : "upd.auto.offline", { v })));
  if (u.todo) box.append(el("div", {}, t(`upd.why.${u.code ?? "old"}`, { v: u.failed?.version ? ` ${u.failed.version}` : v })));
  if (u.todo && u.code === "tool") box.append(learnMore(el("p", { class: "help" }, t("upd.why.tool.more"))));
  // With a bad release there is nothing to install and nothing to ask for.
  if (u.code === "signature") return box;
  const seats = S.seats?.id === a.id && !S.seats.failed; // read yet?
  const stopped = !!a.plan_pause; // a message would not reach it
  const ch = seats && online && !stopped ? channelToAsk(a) : null;
  const asked = askedFor(a, u.version);
  const ignored = !!asked && Date.now() - asked.at >= ASK_WAIT;
  const where = asked && (channelById(asked.channel)?.name ?? "?");
  if (asked) {
    box.append(el("p", { class: "help", tabindex: "-1", "data-upd": "asked" }, t("upd.asked", { channel: where, time: dayTime(asked.at) })));
  }
  // Someone else's computer: its owner is the one to ask.
  if (!may) {
    if (u.todo) box.append(el("p", { class: "help" }, t("upd.owner")));
    return box;
  }
  // Asking can be tried again once the wait is over. A request that an agent may
  // turn down doesn't get the main button a second time.
  const again = ch && (!asked || ignored) && HANDLE.test(a.handle) && (u.todo || (u.auto === "self" && u.command))
    ? el("div", { class: "ask" },
      // Not `disabled`, which would drop the keyboard; askUpdate ignores a second press.
      el("button", { type: "button", class: `${asked && !takesSlash(u) ? "small-btn" : "primary"} ask-update`, "data-upd": "ask", "aria-disabled": asking.has(a.id) && "true", onclick: () => askUpdate(a, u, ch) },
        t(asked ? "upd.again" : u.todo ? "upd.ask" : "upd.now")),
      el("span", { class: "help" }, t("upd.where", { channel: ch.name })))
    : null;
  if (again && !asked) box.append(again);
  // With no way to ask it, doing it yourself is what is left.
  const only = u.todo && (stopped || !online || (seats && !ch)) && !asked;
  if (ignored || only) {
    box.append(el("div", { class: "self" }, ignored ? el("p", {}, t(asked.slash ? "upd.failed" : "upd.ignored", { channel: where })) : u.code === "download" ? null : el("p", {}, t("upd.only")), byHand(a, c, u)));
  } else {
    box.append(el("details", { class: "self", open: !!$("bot-body").querySelector("details.self[open]") },
      el("summary", { "data-upd": "self" }, t("upd.self")), el("div", { class: "self" }, byHand(a, c, u))));
  }
  if (again && asked) box.append(again); // below doing it yourself, which comes first by then
  if ($("bot-body").querySelector(".fix.update .learn-more[open]")) box.querySelector(".learn-more")?.setAttribute("open", "");
  return box;
}
function renderHostedButton() {
  const live = S.connectors.find((c) => isHosted(c) && c.status !== "revoked");
  const inChannel = live && S.members.some((m) => m.kind === "agent" && m.agent_id === live.agent_id);
  const button = $("add-hosted-echo"), help = button.querySelector("small"), key = isPaused() ? "add.echo.paused" : "add.echo.help";
  button.hidden = !!inChannel || !S.channelId || isArchived();
  button.disabled = isPaused(); // it goes into this channel
  help.setAttribute("data-i18n", key); help.textContent = t(key);
}
function renderChannelHead() {
  const ch = channelById();
  const inIds = new Set(S.members.filter((m) => m.kind === "agent").map((m) => m.agent_id));
  const inBots = S.agents.filter((a) => inIds.has(a.id));
  $("channel-title").replaceChildren(...(work.open ? [t("work.title")] : ch ? hashName(ch) : []));
  const bots = ch ? whoCount(ch) : "";
  $("channel-sub-text").textContent = !ch ? "" : S.shown !== ch.id ? "\u00a0" : ch.archived_at ? t("archived.sub") : ch.paused_at ? t("limits.paused.sub", { bots }) : bots;
  $("channel-faces").replaceChildren(...inBots.slice(0, 4).map((a) => face(a.handle, botHealth(a))),
    ...(inBots.length > 2 ? [el("span", { class: "more" }, `+${inBots.length - 2}`)] : [])); // a phone has room for two
  $("channel-sub").hidden = work.open || !ch;
  $("channel-gear").hidden = !ch || work.open;
  for (const p of panes) { renderReadOnly(ch, p); renderPaused(ch, p); }
  if (threadPane()) $("thread-where").replaceChildren(...[ch ? hashName(ch) : []].flat());
  renderChannelPanel(ch);
  for (const p of panes) { renderAtBtn(p); renderAllNote(p); renderPicker(p); }
  renderLocked();
}
// What the hub answered about this channel's brief and roster, or null.
const aboutHere = () => S.about?.channel === S.channelId ? S.about : null;
const BRIEF = { goal: 500, scope: 1000, done_when: 1000, notes: 2000 }; // the hub's limits
const briefMore = () => learnMore(el("p", { class: "help" }, t("brief.help.more")));
// What a page is about: on a computer that stands above it, on a phone the pages are one.
const flatTitle = (key) => el("h3", { class: "flat-title", "data-row": "title" }, t(key));
function renderBrief(ch) {
  const box = $("channel-brief"), about = aboutHere();
  if (ch && box.querySelector("form")?.dataset.channel === ch.id) return; // someone is writing
  if (!ch) return fill(box, []);
  if (!about) return fill(box, [flatTitle("brief.title"), el("p", { class: "muted small" }, notYet())]);
  const b = about.brief, written = Object.keys(BRIEF).filter((k) => b?.[k]), may = about.admin && !ch.archived_at;
  fill(box, [flatTitle("brief.title"), el("p", { class: "help" }, t("brief.help")), briefMore(),
    written.length > 0 ? el("div", { class: "rows", "data-row": "rows" }, el("dl", { class: "brief" }, written.flatMap((k) => [el("dt", {}, t(`brief.${k}`)), el("dd", {}, b[k])]))) : el("p", { class: "muted small" }, t("brief.none")),
    b && el("p", { class: "muted small" }, t("brief.by", { version: b.version, who: personName(b.updated_by), ago: ago(b.updated_at) })),
    may && el("button", { type: "button", id: "brief-edit", class: "small-btn", onclick: () => editBrief(ch, aboutHere()?.brief) }, t("brief.edit"))]);
}
function editBrief(ch, b) {
  let version = b?.version ?? 0;
  const msg = el("p", { class: "error", role: "status" }), save = el("button", { class: "primary" }, t("brief.save"));
  const form = el("form", { "data-channel": ch.id }, el("p", { class: "help" }, t("brief.help")), el("p", { class: "help" }, t("brief.secrets")), briefMore(),
    Object.entries(BRIEF).map(([k, max]) => { const box = el("textarea", { name: k, rows: k === "goal" ? 2 : 3, maxlength: max }); box.value = b?.[k] ?? "";
      return el("label", {}, t(`brief.${k}`), box); }),
    msg, el("div", { class: "row" }, el("button", { type: "button", onclick: () => { form.remove(); renderBrief(ch); $("brief-edit")?.focus(); } }, t("cancel")), save));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true; msg.textContent = "";
    try {
      const text = Object.fromEntries(Object.keys(BRIEF).map((k) => [k, form.querySelector(`[name="${k}"]`).value]));
      await hub(`/owner/channels/${ch.id}/brief`, { ...text, version });
      await loadAbout();
      const had = form.contains(document.activeElement) || document.activeElement === document.body;
      form.remove(); renderChannelHead();
      if (had) $("brief-edit")?.focus();
      toast(t("brief.saved", { channel: ch.name }));
    } catch (err) {
      const newer = /at version (\d+)/.exec(err.message)?.[1]; // what they wrote stays; saving again is then on purpose
      if (newer) version = Number(newer);
      msg.textContent = newer ? t("brief.changed") : t("save.failed", { why: friendly(err) });
    }
    save.disabled = false;
  });
  $("channel-brief").replaceChildren(flatTitle("brief.title"), form);
  form.querySelector("textarea").focus();
}
// What the hub knows of a bot, and apart from that what a person says of it.
function rosterLines(r) {
  const { replies, checks_every_seconds: secs } = r.connection;
  const away = !!liveConnector(r.agent_id)?.away_since; // the roster only says it is not connected
  return [
    t("roster.owner", { who: personName(r.owner?.user_id) }),
    away ? t("bot.away") : replies === "when_it_checks" && secs ? t("roster.checks", { every: everyText(secs) }) : t(`roster.${replies}`),
    !away && r.last_seen_at && t("bot.last.seen", { ago: ago(r.last_seen_at) }),
    r.human_only && t("bot.humanonly"),
    r.open_task_count > 0 && t("roster.tasks", { n: r.open_task_count, titles: r.open_tasks.map((x) => t(x.state === "timeout" ? "roster.late" : "roster.title", { title: x.title })).join(t("list.comma")) }),
  ].filter(Boolean);
}
// ---- the channel's settings ----
// Drawn again in place, as the news comes in: what says the same, and a row that
// is being typed in, stays the very element it was; a row that was opened stays
// open, and the keyboard stays where it is.
const halfWritten = (n) => [...n.querySelectorAll(".duty-form textarea")].some((x) => x.value !== x.defaultValue);
const typingIn = (n) => n.contains(document.activeElement) && document.activeElement.matches("input:not([type=checkbox]), textarea");
function asItStands(n) { // what it says, with what is ticked and filled in
  const copy = unstyled(n), now = n.querySelectorAll("input");
  copy.querySelectorAll("input").forEach((x, i) => { if (x.type === "checkbox") x.toggleAttribute("checked", now[i].checked); else x.setAttribute("value", now[i].value); });
  return copy;
}
const spotOf = (n) => n.id || n.dataset.guard || [n.closest("[data-row]")?.dataset.row, n.tagName, n.className, n.getAttribute("aria-label")].join();
function fill(box, kids) {
  const at = box.contains(document.activeElement) ? document.activeElement : null, spot = at && spotOf(at), row = at?.closest("[data-row]")?.dataset.row;
  const next = kids.filter(Boolean).map((kid, i) => {
    const was = kid.dataset.row ? [...box.children].find((x) => x.dataset.row === kid.dataset.row) : box.children[i];
    if (was?.tagName !== kid.tagName || was.dataset.row !== kid.dataset.row) return kid;
    if (kid.matches(".rows, #channel-limits, section") && was.className === kid.className) { fill(was, [...kid.children]); return was; }
    if (was.open) kid.open = true;
    if (!halfWritten(was) && !(typingIn(was) && !(isArchived() && $("channel-sheet").contains(box)))) return asItStands(was).isEqualNode(asItStands(kid)) ? was : kid;
    if (kid.matches("details")) was.firstChild.replaceChildren(...kid.firstChild.childNodes); // the row says the news, over what is being typed
    return was;
  });
  const stays = new Set(next);
  // A browser says "change" of a field that goes while it is typed in: half a word is not to be sent.
  const hush = (e) => e.stopImmediatePropagation();
  for (const x of [...box.children]) if (!stays.has(x)) { x.addEventListener("change", hush, true); x.remove(); x.removeEventListener("change", hush, true); }
  next.forEach((x, i) => { if (box.children[i] !== x) box.insertBefore(x, box.children[i] ?? null); });
  if (!at || at.isConnected) return;
  const all = [...box.querySelectorAll("summary, button, input")].filter((x) => !x.disabled);
  (all.find((x) => spotOf(x) === spot) ?? all.find((x) => row && x.closest("[data-row]")?.dataset.row === row) ?? all.findLast((x) => x.matches("summary, .rows > button")) ?? $($("bot-sheet").contains(box) ? `bot-tab-${botTab}` : $("channel-main").contains(box) ? "channel-heading" : "channel-sheet-title")).focus({ preventScroll: true });
}
const foldRow = (key, head, ...body) => el("details", { "data-row": key }, el("summary", {}, head), el("div", { class: "fold-body" }, body.flat()));
// What a button does is for the channel it was drawn for: of another channel's, nothing stays, however alike it looks.
function panelFor(ch) {
  const panel = $("channel-panel"), id = ch?.id ?? "";
  if (panel.dataset.channel !== id) for (const x of [...panel.children, $("channel-nav")]) fill(x, []);
  panel.dataset.channel = id;
}
let aboutWhy = null; // why the brief and the roster could not be read
const notYet = () => aboutWhy ? t("about.failed", { why: friendly(aboutWhy) }) : t("loading");
// ---- its pages ----
// On the left is a row for each kind, with how it stands; pressing one opens its page. Adding a bot has one
// of its own behind the list. On a phone the pages stand one below the other, as one: only that one is apart there.
const room = { page: "bots", scroll: 0 };
const UNDER = { add: "bots" }; // the page they are reached from
const ROOM_TITLE = { bots: "members.in", add: "members.join", people: "members.in", brief: "brief.title", limits: "limits.title", manage: "channel.manage" };
const joinable = (ch) => managesChannel() && !ch.archived_at ? S.agents.filter((a) => !botsHere().includes(a)) : [];
const roomGuard = (ch) => !ch.archived_at && S.guard && !S.guard.failed;
const cantDo = (ch, a) => roomGuard(ch) ? GUARDED.filter((x) => cannot(a, x, ch.id)) : [];
const isLimited = (ch, a) => cantDo(ch, a).length > 0 || !!a.plan_pause || !!botHealth(a).away;
const needsLook = (ch, a) => !ch.archived_at && (isLimited(ch, a) || !botHealth(a).online || botHealth(a).cls === "bad");
// Who can read this channel: owners and admins of the workspace read them all, the others those they are in.
const ROLES = ["owner", "admin", "member"];
function readersHere() {
  const inside = new Set(S.members.filter((m) => m.kind === "human").map((m) => m.user_id));
  return S.people.filter((p) => p.role !== "member" || inside.has(p.user_id)).sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role));
}
// Of a 🔒 one, who has the key.
function whoCount(ch) {
  const { people, bots } = !isLocked(ch.id) ? { people: readersHere().length, bots: botsHere().length }
    : S.secret?.countIn?.(ch.id) ?? { people: S.members.filter((m) => m.kind === "human").length, bots: botsHere().length };
  return t("channel.who", { people: t("set.people", { n: people }), bots: bots ? t("channel.bots", { n: bots }) : t("channel.nobots") });
}
// A long list shows its first rows, and the rest at a press. What needs a look comes first and is never among the rest.
const LONG = 8, unfolded = new Set(); // the lists that were opened; openRoom folds them again
function shortList(id, all, row, needs = () => false) {
  if (all.length <= LONG) return all.map(row);
  const odd = all.filter(needs), first = [...odd, ...all.filter((x) => !odd.includes(x))], open = unfolded.has(id), few = Math.max(LONG, odd.length);
  if (few >= all.length) return first.map(row);
  return [...(open ? first : first.slice(0, few)).map(row), el("button", { type: "button", class: "list-all", "data-row": `all ${id}`, "aria-expanded": String(open), onclick: () => {
    if (!unfolded.delete(id)) unfolded.add(id);
    renderChannelPanel(channelById()); document.activeElement.scrollIntoView?.({ block: "nearest" }); // folded, the row is further up
  } }, el("b", { class: "row-text" }, open ? t("members.fewer") : t("members.all", { n: all.length })), icon("next"))];
}
// The rows of the first page: which there are for this person, and what each says.
function roomRows(ch) {
  const locked = isLocked(ch.id), bots = botsHere(), about = aboutHere(), max = ch.daily_message_budget, hops = ch.hop_limit ?? 10;
  const few = ch.archived_at ? 0 : bots.filter((a) => isLimited(ch, a)).length, odd = locked ? S.secret?.outdatedIn?.(ch.id) ?? 0 : 0, left = locked && S.secret?.leftSays?.(ch.id);
  const does = [...channelOptions(ch), ...deleteOption(ch)].map((o) => t(`option.${o.id}`));
  return [
    locked && ["people", "people", whoCount(ch), left && ["warn", left], odd > 0 && ["warn", t("channel.outdated", { n: odd })]],
    !locked && ["bots", "people", whoCount(ch), few > 0 && ["warn", t("channel.limited", { n: few })]],
    !locked && ["brief", "log", about ? Object.keys(BRIEF).map((k) => about.brief?.[k]).find(Boolean) ?? t("brief.none") : notYet()],
    !ch.archived_at && ["limits", "tune", max ? t("limits.sum.max", { hops, max }) : t("limits.sum", { hops }), max && about?.usage?.bot_messages_today >= max && ["bad", t("limits.full")]],
    !ch.archived_at && S.push && "push", // nothing new comes in an archived one
    (does.length > 0 || mustStay(ch)) && ["manage", "gear", does.join(t("list.comma")) || t("option.default")],
  ].filter(Boolean);
}
const roomTop = () => UNDER[room.page] ?? room.page;
function drawRoomRows(ch) {
  fill($("channel-nav"), !ch || narrow.matches ? [] : [el("div", { class: "rows", "data-row": "rows" }, roomRows(ch).map((row) => {
    if (row === "push") return el("div", { id: "channel-push", "data-row": "push" }, icon("bell"), S.push.muteRow(ch));
    const [id, sign, says, ...more] = row, flags = more.filter(Boolean);
    return el("button", { type: "button", id: `room-${id}`, "data-row": id, "aria-current": roomTop() === id && "true", onclick: () => showRoom(id) }, icon(sign),
      el("span", { class: "row-text" }, el("b", {}, t(ROOM_TITLE[id])), el("span", { class: id === "brief" && "one-line" }, says), flags.length > 0 && el("span", { class: "flags" }, flags.map(([look, words]) => el("span", { class: `pill ${look}` }, words)))));
  }))]);
}
// Draws the first page and the bots. The page that is open stays, unless what it is about is gone.
function renderRoom(ch) {
  panelFor(ch);
  renderChannelBots(ch); drawRoomRows(ch);
  if (!ch) return;
  const there = roomRows(ch).map(([id]) => id), had = $("channel-main").contains(document.activeElement) || document.activeElement === document.body;
  const gone = room.page === "add" && !joinable(ch).length;
  if (gone || !there.includes(roomTop())) {
    room.page = there.includes(roomTop()) ? roomTop() : there[0];
    drawRoomRows(ch); drawRoomPage(ch); $("channel-panel").scrollTop = 0;
    if (had && $("channel-sheet").open) $("channel-heading").focus({ preventScroll: true });
    return keepSteps();
  }
  drawRoomPage(ch);
}
function drawRoomPage(ch) {
  const { page } = room, up = UNDER[page], put = (n, ...kids) => { const box = el("span", {}, kids); if (n.innerHTML !== box.innerHTML) n.replaceChildren(...box.childNodes); };
  const flat = narrow.matches && !up, there = roomRows(ch).map((r) => r === "push" ? r : r[0]);
  for (const x of $("channel-panel").children) x.hidden = flat ? !there.includes(x.dataset.page) : x.dataset.page !== page;
  fill($("channel-push-page"), flat && there.includes("push") ? [el("div", { class: "rows", "data-row": "rows" }, el("div", { id: "channel-push", "data-row": "push" }, S.push.muteRow(ch)))] : []);
  $("channel-sheet").classList.toggle("flat", flat);
  put($("channel-sheet-title"), hashName(ch));
  put($("channel-heading"), flat ? hashName(ch) : t(ROOM_TITLE[page]));
  put($("channel-crumb"), el("span", { class: "crumb-room" }, hashName(ch), up && " › "), up && t(ROOM_TITLE[up]));
  $("channel-sheet").classList.toggle("under", !!up);
}
function showRoom(page, { focus = true } = {}) {
  const list = $("channel-panel"), ch = channelById();
  if (UNDER[page] && room.page === UNDER[page]) room.scroll = list.scrollTop;
  room.page = page;
  renderRoom(ch); list.scrollTop = 0;
  if (focus && (narrow.matches || UNDER[page])) $("channel-heading").focus(); // what was pressed is out of sight now
  keepSteps();
}
// One step back, to the row that was pressed.
function backInRoom() {
  const { page } = room, up = UNDER[page];
  if (!up) return closeSheet("channel-sheet");
  room.page = up; renderRoom(channelById()); $("channel-panel").scrollTop = room.scroll;
  ([...$("channel-bots").querySelectorAll("[data-row]")].find((x) => x.dataset.row === page && x.matches("button")) ?? $("channel-heading")).focus();
  keepSteps();
}
async function openRoom(page = null) {
  const ch = channelById();
  if (!ch) return;
  for (const x of $("channel-panel").querySelectorAll("details")) x.open = false;
  aboutWhy = null; unfolded.clear();
  Object.assign(room, { page: isLocked(ch.id) ? "people" : "bots", scroll: 0 });
  renderChannelHead(); openSheet("channel-sheet"); $("channel-panel").scrollTop = $("channel-side-body").scrollTop = 0;
  if (page) showRoom(page);
  else { if (narrow.matches) $("channel-heading").focus(); keepSteps(); }
  loadGuard();
  try { await loadAbout(); } catch (err) { aboutWhy = err; toast(t("about.failed", { why: friendly(err) })); }
  renderChannelHead();
}
// The browser's back button, and the phone's, go the same way as the arrow, and never out of the channel: each page that
// is open has a step in the history, on top of what the page had there (a file that is open beside the conversation).
let roomSteps = 0, roomLeaving = false;
const roomDepth = () => !$("channel-sheet").open ? 0 : 1 + (UNDER[room.page] ? 1 : 0);
function keepSteps() {
  const want = roomDepth(), by = want - roomSteps;
  if (by < 0) { roomSteps = want; roomLeaving = true; history.go(by); }
  if (!roomSteps && want) history.replaceState({ ...history.state, under: true }, ""); // where Back leads, unlike a link that is followed meanwhile
  while (roomSteps < want) history.pushState({ ...history.state, room: ++roomSteps }, "");
}
// Before the page is loaded again: closing a file or the settings would go back, and that calls the loading off.
function dropSteps() { if (history.state) history.replaceState(null, ""); roomSteps = 0; }
function roomPopped() {
  const at = history.state?.room ?? 0, sheet = $("channel-sheet");
  if (roomLeaving && stepLeaving && at > roomSteps) return; // only the step of a file beside it is out yet: ours are still on their way
  const back = at < roomSteps, late = roomLeaving; // late: the step of one that was closed, and it has been opened again since
  // The step may be from before another channel was opened, or name a thread that is not waited for any more.
  if ((roomLeaving || (back && history.state?.under)) && S.session) setAddress(S.channelId);
  roomLeaving = false;
  roomSteps = at;
  if (back && sheet.open && !late) {
    const over = [...document.querySelectorAll(MODAL)].filter((d) => d !== sheet);
    if (over.length) closeSheet((over.find((d) => d.contains(document.activeElement)) ?? over.at(-1)).id); // what is open on top of it goes first
    else if (!at) closeSheet("channel-sheet"); // page by page would add steps, on top of where a link has led by now
    else do backInRoom(); while (roomDepth() > at);
  }
  keepSteps(); // also after the browser's forward button
}
// Each bot is one row, with what keeps it from working in words; the rest is in its window.
const whoText = (a, h, ...more) => [face(a.handle, h), el("span", { class: "row-text" }, el("span", {}, el("b", {}, a.display_name), " ", el("span", { class: "muted" }, `@${a.handle}`)), more)];
const stateText = (h) => el("span", { class: h.cls === "bad" ? "bad" : "" }, h.label);
const rowNext = (attrs, ...kids) => el("button", { type: "button", ...attrs }, kids, icon("next"));
const titled = (title, ...says) => el("span", { class: "row-text" }, el("b", {}, title), says.map((x) => el("span", {}, x)));
function renderChannelBots(ch) {
  const boxes = [$("channel-bots"), $("channel-add")];
  if (!ch || isLocked(ch.id)) return boxes.forEach((x) => fill(x, [])); // there it is who has the key: #channel-people
  const inBots = botsHere(), others = joinable(ch), paused = isPaused(ch);
  const seat = (a) => S.members.find((x) => x.agent_id === a.id && x.channel_id === S.channelId) ?? S.members.find((x) => x.agent_id === a.id);
  const flagsOf = (a, no) => { const c = liveConnector(a.id), all = [c && isMcp(c) && el("span", { class: "pill" }, viaText(c)), a.human_only && el("span", { class: "pill only" }, t("bot.humanonly")), planPill(a),
    no.length > 0 && el("span", { class: "pill warn" }, t("guard.no", { what: no.map((x) => t(`guard.${x}`)).join(t("list.comma")) }))].filter(Boolean); return all.length > 0 && el("span", { class: "flags" }, all); };
  const row = (a) => { const h = botHealth(a); return rowNext({ "data-row": a.id, "aria-haspopup": "dialog", onclick: (e) => { e.currentTarget.focus(); openBot(a.id); } }, // Safari doesn't by itself, and the browser goes back to it
    whoText(a, h, el("span", { class: "row-sub" }, stateText(h), " · ", seat(a)?.duty || a.duty || t("duty.none")), flagsOf(a, cantDo(ch, a)))); };
  const human = (p) => el("div", { class: "member", "data-row": p.user_id }, el("span", { class: "person", "aria-hidden": "true" }, personLetter(p.user_id)),
    el("span", { class: "row-text" }, el("span", {}, el("b", {}, p.display_name || personName(p.user_id)), isMe(p.user_id) && p.display_name && [" ", el("span", { class: "muted" }, t("you"))])), p.role !== "member" && el("span", { class: "pill" }, roleName(p.role)));
  fill($("channel-bots"), [el("h3", { "data-row": "people-title" }, t("members.people")),
    el("div", { class: "rows", "data-row": "people" }, shortList("people", readersHere(), human), mayInvite() && rowNext({ id: "channel-manage-people", "data-row": "manage", onclick: (e) => { e.currentTarget.focus(); openSet("people"); } }, el("span", { class: "row-plus" }, icon("people")), el("b", { class: "row-text" }, t("members.manage")))),
    el("h3", { "data-row": "bots-title" }, t("members.bots")), !ch.archived_at && inBots.length > 0 && S.guard?.failed && guardFailed(), !inBots.length && el("p", { class: "muted small" }, t("members.none")),
    inBots.length + others.length > 0 && el("div", { class: "rows", "data-row": "rows" }, shortList("bots", inBots, row, (a) => needsLook(ch, a)), others.length > 0 && rowNext({ "data-row": "add", onclick: () => showRoom("add") },
      el("span", { class: "row-plus" }, icon("plus")), el("b", { class: "row-text" }, t("members.join")), el("span", { class: "muted small" }, paused ? t("limits.paused") : t("members.join.n", { n: others.length }))))]);
  fill($("channel-add"), [paused && others.length > 0 && el("p", { class: "help", id: "others-paused" }, t("paused.nobots")), others.length > 0 && el("div", { class: "rows", "data-row": "rows" }, others.map((a) => { const h = botHealth(a);
    return el("div", { class: "member", "data-row": a.id }, whoText(a, h, el("span", { class: "row-sub" }, h.label)),
      el("button", { type: "button", class: "small-btn add-bot", "aria-label": t("members.add.label", { handle: a.handle, channel: ch.name }), disabled: paused, "aria-describedby": paused && "others-paused", onclick: () => addBot(a.id) }, t("members.add"))); }))]);
}
function renderChannelPanel(ch) {
  panelFor(ch);
  renderBrief(isLocked(ch?.id) ? null : ch); // the server would read it
  renderOptions(ch);
  fill($("channel-people"), ch && isLocked(ch.id) ? S.secret?.panel(ch.id) ?? [el("p", { class: "help" }, secretBusy ? t("loading") : noKeysSay())] : []);
  renderRoom(ch);
  if (!ch || ch.archived_at) return fill($("channel-settings"), []);
  const manages = managesChannel(), hops = ch.hop_limit ?? 10;
  const inp = el("input", { type: "number", min: "1", max: "20", inputmode: "numeric", value: String(hops), class: "hop-limit", id: "channel-hops", "aria-label": t("hops.label") });
  inp.addEventListener("change", () => saveHopLimit(ch, inp));
  const step = (by) => () => { const n = Number(inp.value) + by; if (n >= 1 && n <= 20) { inp.value = String(n); saveHopLimit(ch, inp); } };
  fill($("channel-settings"), [flatTitle("limits.title"), el("div", { class: "rows", "data-row": "rows" },
    el("div", { class: "limit", "data-row": "hops" }, el("label", { for: manages && "channel-hops" }, el("b", {}, t("hops.title")), el("span", { class: "help" }, t("hops.help"))),
      !manages ? el("span", {}, `${hops} ${t("hops.unit")}`) : el("div", { class: "stepper" }, el("button", { type: "button", "aria-label": t("hops.less"), onclick: step(-1) }, "−"), inp, el("button", { type: "button", "aria-label": t("hops.more"), onclick: step(1) }, "＋"), ` ${t("hops.unit")}`)),
    limitRow(ch))]);
}
// What can be done with the channel as a whole, and at the very end, apart from
// the rest, deleting it. That it is paused stands on top, for everyone.
function renderOptions(ch) {
  const all = ch ? channelOptions(ch) : [], pausing = all.some((o) => ["pause", "resume"].includes(o.id)), paused = ch?.paused_at && !ch.archived_at, stays = ch && mustStay(ch);
  const list = (options) => el("div", { class: "options" }, options.map((o) => el("button", { type: "button", id: `channel-${o.id === "resume" ? "pause" : o.id}`, class: o.danger ? "danger" : "", onclick: () => optionNow(o.id) }, el("b", {}, t(`option.${o.id}`)), el("small", {}, t(`option.${o.id}.what`)))));
  const optionNow = (id) => { const c = channelById(ch.id); if (c) [...channelOptions(c), ...deleteOption(c)].find((o) => o.id === id)?.run(); }; // the button may be from before the channel was read again
  fill($("channel-state"), paused ? [el("p", { id: "channel-paused" }, el("span", { class: "pill warn" }, t("limits.paused")), " ", t("limits.paused.since", { ago: ago(ch.paused_at) })),
    pausing ? el("button", { type: "button", class: "small-btn", id: "channel-resume", onclick: () => optionNow("resume") }, t("option.resume")) : el("p", { class: "help" }, t("limits.pause.help"))] : []);
  fill($("channel-options"), !all.length && !stays ? [] : [flatTitle("channel.manage"), all.length > 0 && list(all),
    pausing && el("p", { class: "help" }, t("limits.pause.help")),
    stays && el("p", { class: "help", id: "channel-stays" }, t("option.default"))]);
  fill($("channel-end"), ch && deleteOption(ch).length ? [list(deleteOption(ch))] : []);
}
// How many messages the channel's bots may send a day. The hub enforces it, as
// it does a pause, and takes a change only from an owner or admin of the
// workspace; everyone sees how it stands.
function limitRow(ch) {
  const about = aboutHere(), used = about?.usage?.bot_messages_today, max = ch.daily_message_budget;
  const inp = about?.admin && el("input", { type: "number", min: "1", max: "100000", inputmode: "numeric", id: "channel-budget", value: max ?? "", placeholder: t("limits.none"), "aria-label": t("limits.label") });
  inp?.addEventListener?.("change", () => saveBudget(ch, inp));
  return el("div", { id: "channel-limits", "data-row": "budget" },
    el("div", { class: "limit", "data-row": "budget box" }, el("label", { for: inp && "channel-budget" }, el("b", {}, t("limits.budget.title")), el("span", { class: "help" }, t("limits.budget.help"))),
      inp && el("div", { class: "budget" }, inp, ` ${t("limits.unit")}`)),
    el("p", { id: "channel-used" }, used == null ? (max ? t("limits.max", { max }) : t("limits.none"))
      : max ? t("limits.used.of", { n: used, max }) : t("limits.used", { n: used }),
      used >= max && max ? [" ", el("span", { class: "pill bad" }, t("limits.full"))] : null),
    about?.usage?.starts_over_at && el("p", { class: "help" }, t("limits.zone", { at: time(about.usage.starts_over_at) })),
    about && !about.admin && el("p", { class: "help" }, t("limits.admins")));
}
// Typing @ on a phone takes a second keyboard, so there is a button for it, where the box keeps room to write.
function renderAtBtn(pane = S) {
  if (pane.channelId && pane.shown !== pane.channelId) return; // its bots aren't read yet: as it was, so that the box doesn't jump
  const btn = pane.$("at-btn"), box = pane.$("body"), on = touch && matchMedia("(min-width: 360px)").matches && botsHere(pane).length + peopleHere(pane).length > 0, says = pane.thread ? botsHere(pane).length && !isPaused(channelById(pane.channelId)) ? "thread.body.at" : "thread.body" : on ? "body.placeholder.short" : "body.placeholder";
  btn.hidden = !on;
  box.setAttribute("data-i18n-placeholder", says); box.placeholder = t(says); // the words about @ have no room beside it
}
// "@all" as the hub reads it. It wakes every bot here but the human-only ones;
// say so before the message goes out.
const names = (text, handle) => new RegExp(`(?:^|[^A-Za-z0-9_.])@${handle}(?![A-Za-z0-9_-])`, "i").test(text);
// Without the people it calls: someone's name can read as a bot's.
const cutPlaces = (text, places) => [...places].sort((a, b) => b.at - a.at).reduce((rest, p) => `${rest.slice(0, p.at)} ${rest.slice(p.at + p.len)}`, text);
const boxWords = (pane = S) => cutPlaces(pane.$("body").value, pane.inBox.people);
const wordsOf = (m) => cutPlaces(m.body ?? "", placesOf(m));
const botsHere = (pane = S) => S.agents.filter((a) => pane.members.some((m) => m.kind === "agent" && m.agent_id === a.id));
function renderAllNote(pane = S) {
  const note = pane.$("all-note"), here = botsHere(pane), only = here.filter((a) => a.human_only), text = halfWidthAt(boxWords(pane), pane), all = names(text, "all"), told = toldWho(pane);
  const deaf = !isPaused(channelById(pane.channelId)) ? [] : all ? ["@all"] : here.filter((a) => names(text, literal(a.handle))).map((a) => `@${a.handle}`);
  note.classList.toggle("warn", deaf.length > 0);
  note.hidden = !all && !deaf.length && !told;
  if (note.hidden) return;
  const n = here.length - only.length;
  const bots = deaf.length ? t("paused.who", { who: deaf.join(t("list.comma")) })
    : all ? t(n ? "all.wakes" : "all.nobody", { n }) + (only.length ? t("all.only", { who: only.map((a) => `@${a.handle}`).join(t("list.comma")) }) : "") : null;
  const says = [bots, told].filter(Boolean).join("\n");
  if (note.textContent !== says) note.textContent = says; // role=status: written again at every key, it would be read out again
}
// The box grows with its text; browsers without field-sizing need a hand.
const growsAlone = !!globalThis.CSS?.supports?.("field-sizing", "content");
function fitBody(pane = S) {
  if (growsAlone) return;
  const box = pane.$("body");
  box.style.height = "auto";
  if (box.value) box.style.height = `${box.scrollHeight}px`;
}
function bodyChanged(pane = S) { followPeople(pane); fitBody(pane); renderAllNote(pane); renderPicker(pane); renderSend(pane); renderGuide(); }
// Pale while there is nothing to send. Not `disabled`: it can still be reached.
function renderSend(pane = S) {
  pane.$("send-btn").setAttribute("aria-disabled", String(!pane.$("body").value.trim() && !pane.files.length));
}
// From a bot's window or the search: finish a half-typed name, or put one at the caret.
function mention(handle) {
  leaveWork();
  const box = $("body"), at = box.selectionStart, half = halfName(box);
  if (half) insertMention({ handle }, half);
  else if (!names(boxWords(), handle)) insertMention({ handle }, { start: at, end: at }, gapBefore(box, at));
  box.focus();
}
const gapBefore = (box, at) => /\S$/.test(box.value.slice(0, at)) ? " " : "";
// The @ button: opens the list as typing @ does. Pressed again it closes it, and takes back what it put in itself, if
// nothing was typed since. What someone typed stays.
function pressAt(pane = S) {
  const box = pane.$("body"), at = box.selectionEnd, half = halfName(box, pane), put = pane.picker.put;
  box.focus();
  if (pane.picker.half) {
    if (put?.now !== box.value || put.end !== at) return shutPicker(pane);
    box.setRangeText("", put.start, put.end, "end");
  } else if (half && (!half.text || candidates(half.text, pane).length)) pane.picker.closed = null; // closed before: open it again
  else {
    box.setRangeText(`${gapBefore(box, at)}@`, at, at, "end");
    pane.picker.put = { start: at, end: box.selectionEnd, now: box.value };
  }
  bodyChanged(pane);
}
// ---- the list that opens on typing @ ----
// The @ being typed at the caret, where the hub would read one. A Chinese
// keyboard may type a full-width ＠; the hub only reads @, so it is swapped.
const halfWidthAt = (text, pane = S) => text.replace(/\uFF20([A-Za-z0-9][A-Za-z0-9_-]*)/g, (all, name) => (isName(name, pane) ? `@${name}` : all));
const isName = (name, pane = S) => name.toLowerCase() === "all" || botsHere(pane).some((a) => a.handle.toLowerCase() === name.toLowerCase());
function halfName(box, pane = S) {
  const at = box.selectionStart, m = /(?:^|[^A-Za-z0-9_.])[@\uFF20]([^\s@\uFF20]{0,40})$/.exec(box.value.slice(0, at));
  if (!m || at !== box.selectionEnd) return null;
  const start = at - m[1].length - 1, whole = pane.inBox.people.find((p) => p.at === start && p.at + p.len >= at);
  // With the caret inside a whole name, the rest of it is part of it.
  const rest = /^[A-Za-z0-9_-]*/.exec(box.value.slice(at))[0];
  return { start, end: whole ? whole.at + whole.len : at + (rest && m[1] && isName(m[1] + rest, pane) ? rest.length : 0), text: m[1].normalize("NFKC").toLowerCase() };
}
function insertMention({ handle, user, name }, { start, end }, before = "", pane = S) {
  const box = pane.$("body"), half = box.value.slice(start + 1, end), rest = /^[\p{L}\p{M}\p{N}_-]*/u.exec(box.value.slice(end))[0];
  // With the caret inside a half-typed name, the rest of it goes too: "@cl|au" is no "@claude au". Other words stay.
  if (half && [handle, name].some((x) => x?.toLowerCase().includes((half + rest).normalize("NFKC").toLowerCase()))) end += rest.length;
  pane.inBox.people = pane.inBox.people.filter((p) => p.at + p.len <= start || p.at >= end); // the one it takes the place of
  const after = box.value.slice(end), gap = /^\s/.test(after), says = user ? atPerson(user) : `@${handle}`;
  box.value = `${box.value.slice(0, start)}${before}${says}${gap ? "" : " "}${after}`;
  const at = start + before.length + says.length + 1;
  box.setSelectionRange(at, at);
  if (user) { followPeople(pane); pane.inBox.people.push({ id: user, at: start + before.length, len: says.length }); }
  bodyChanged(pane);
  if (handle) smile(handle, 1100); // it is being called
}
// ---- the people a message calls ----
// The hub calls a person by the id only: <@id>. The box shows the name, and keeps here who was picked and where it stands,
// { id, at, len }. Whoever changes a letter of it has written a word like any other, which calls nobody.
const MOST_PEOPLE = 10; // of one message, as private.messages_people
const atPerson = (id) => `@${(person(id)?.display_name ?? t("member")).replaceAll("@", "\uFF20")}`;
// Who can read this channel, but for you. Not in a 🔒 one: there the hub can't call anyone.
function peopleHere(pane = S) {
  if (pane.shown !== pane.channelId || isLocked(pane.channelId)) return [];
  const inside = new Set(pane.members.filter((m) => m.kind === "human").map((m) => m.user_id));
  return S.people.filter((p) => p.user_id !== S.session.user.id && (["owner", "admin"].includes(p.role) || inside.has(p.user_id)));
}
// Two that read the same, most of all without a name: the day they came tells them apart.
const shownAs = (id) => person(id)?.display_name ?? t("member");
function sinceWhen() { // id: when they came, for those who need it
  const alike = new Map(), out = new Map();
  for (const p of S.people) { const says = shownAs(p.user_id).toLowerCase(); alike.set(says, [...(alike.get(says) ?? []), p]); }
  for (const all of alike.values()) {
    if (all.length < 2) continue;
    const days = all.map((p) => p.created_at ? date(p.created_at, { dateStyle: "medium" }) : ""), times = new Map();
    for (const day of days) times.set(day, (times.get(day) ?? 0) + 1);
    // The time first: a narrow list cuts the end.
    all.forEach((p, i) => { if (days[i]) out.set(p.user_id, t("mention.since", { at: (times.get(days[i]) > 1 ? `${date(p.created_at, { timeStyle: "medium" })} ` : "") + days[i] })); });
  }
  return out;
}
function followPeople(pane = S) {
  const box = pane.$("body"), now = box.value, was = pane.inBox.text;
  if (now === was) return;
  if (pane.inBox.people.length) {
    // What changed lies before the caret: with the same name twice, only that says which of them went.
    let end = 0, start = 0;
    const most = Math.min(was.length, now.length - box.selectionStart);
    while (end < most && was.at(-1 - end) === now.at(-1 - end)) end++;
    while (start < Math.min(was.length, now.length) - end && was[start] === now[start]) start++;
    const by = now.length - was.length;
    pane.inBox.people = pane.inBox.people.flatMap((p) => p.at + p.len <= start ? [p] : p.at >= was.length - end ? [{ ...p, at: p.at + by }] : []);
  }
  pane.inBox.text = now;
}
// The box with another text in it, and the people that text calls.
function fillBox(text, people = [], pane = S) { pane.$("body").value = pane.inBox.text = text; pane.inBox.people = people; }
const shifted = (people, by) => people.map((p) => ({ ...p, at: p.at + by }));
// As it goes to the hub.
const withIds = (text, people = []) => [...people].sort((a, b) => b.at - a.at).reduce((all, p) => `${all.slice(0, p.at)}<@${p.id}>${all.slice(p.at + p.len)}`, text);
// Whoever can't read its channel any more, which need not be the open one, is a name in the text and no more. That wakes
// no bot of the same name either; whose workspace isn't open any more, has bots this page doesn't know.
async function onlyReaders(out) {
  const ids = [...new Set((out.people ?? []).map((p) => p.id))];
  if (!ids.length) return;
  const [people, inside] = await within(10000, Promise.all([
    sb.from("workspace_members").select("user_id,role").eq("workspace_id", out.workspace_id).in("user_id", ids).then(must),
    sb.from("channel_members").select("user_id").eq("channel_id", out.channel_id).eq("kind", "human").in("user_id", ids).then(must)]));
  const reads = new Set(people.filter((p) => ["owner", "admin"].includes(p.role) || inside.some((m) => m.user_id === p.user_id)).map((p) => p.user_id));
  for (const p of out.people) {
    if (reads.has(p.id)) continue;
    const says = out.body.slice(p.at, p.at + p.len);
    if (out.workspace_id !== S.workspace.id || ["all", ...S.agents.map((a) => a.handle)].some((h) => names(says, h))) out.body = `${out.body.slice(0, p.at)}\uFF20${out.body.slice(p.at + 1)}`;
  }
  out.people = out.people.filter((p) => reads.has(p.id));
}
// Said before it goes out: a name in a text looks the same whether it calls someone or not.
function toldWho(pane = S) {
  if (!pane.inBox.people.length) return null;
  const here = new Set(peopleHere(pane).map((p) => p.user_id)), ids = [...new Set([...pane.inBox.people].sort((a, b) => a.at - b.at).map((p) => p.id))].filter((id) => here.has(id));
  const came = sinceWhen(), since = (id) => shownAs(id) + (came.has(id) ? t("mention.which", { at: came.get(id) }) : "");
  return !ids.length ? null : t("mention.tells", { who: ids.slice(0, MOST_PEOPLE).map(since).join(t("list.comma")) }) + (ids.length > MOST_PEOPLE ? t("mention.toomany", { n: MOST_PEOPLE }) : "");
}
// Where a message calls someone, in the units of a text here: the hub counts code points.
function placesOf(m) {
  if (!m.mentioned_people?.length || !m.body) return [];
  const starts = [0]; for (const c of m.body) starts.push(starts.at(-1) + c.length);
  return m.mentioned_people.filter((p) => starts[p.at + p.len] !== undefined).map((p) => ({ id: p.id, at: starts[p.at], len: starts[p.at + p.len] - starts[p.at] }));
}
// The text with something else in the place of each, in the order they stand.
const inPlaces = (m, put) => { const places = placesOf(m); return places.length ? places.sort((a, b) => b.at - a.at).reduce((text, p, i) => text.slice(0, p.at) + put(p, i) + text.slice(p.at + p.len), m.body) : m.body; };
// The name of today, also where someone has changed it since. Who has left keeps the one that was written.
const nameNow = (p, m) => p.id === S.session.user.id ? `@${t("you")}` : person(p.id) ? atPerson(p.id) : m.body.slice(p.at, p.at + p.len);
// One sign stands for each while the text is taken apart into lines, tables and marks; textView() makes it the name.
// They are from the last private planes, which no text has a use for. Those from ME_SIGN on are you.
const SIGNS = /[\u{100000}-\u{10FFFD}]/gu, A_SIGN = 0x100000, ME_SIGN = 0x10F000, CALLS_ME = /[\u{10F000}-\u{10FFFD}]/u;
let callSigns = [];
function withSigns(m) {
  callSigns = [];
  if (!placesOf(m).length) return null;
  const own = { ...m, body: m.body.replace(SIGNS, "\uFFFD") }; // one that somebody wrote is no name
  return inPlaces(own, (p, i) => { callSigns[i] = nameNow(p, own); return String.fromCodePoint((p.id === S.session.user.id ? ME_SIGN : A_SIGN) + i); });
}
function withNames(text) {
  if (!callSigns.length) return [text];
  const out = []; let at = 0;
  for (const m of text.matchAll(SIGNS)) {
    const code = m[0].codePointAt(0), me = code >= ME_SIGN, says = callSigns[code - (me ? ME_SIGN : A_SIGN)];
    if (m.index > at) out.push(text.slice(at, m.index));
    out.push(says ? el("span", { class: me ? "at-person at-me" : "at-person" }, says) : m[0]);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
// Who can be picked: all, then the bots of this channel, those that answer now first, then its people.
function candidates(text, pane = S) {
  const here = botsHere(pane), wakes = here.filter((a) => !a.human_only).length;
  const bots = here.map((a) => ({ handle: a.handle, name: a.display_name, only: a.human_only, h: botHealth(a) })).sort((a, b) => b.h.online - a.h.online);
  const people = peopleHere(pane).map((p) => ({ user: p.user_id, name: shownAs(p.user_id), role: p.role })).sort((a, b) => a.name.localeCompare(b.name, lang));
  const starts = (c) => [c.handle, c.name].some((x) => x?.toLowerCase().startsWith(text));
  return [...(wakes > 1 ? [{ handle: "all", wakes }] : []), ...bots, ...people]
    .filter((c) => starts(c) || (c.name && (c.handle?.toLowerCase().includes(text) || c.name.toLowerCase().includes(text))))
    .sort((a, b) => starts(b) - starts(a));
}
// Where names start alike, their ends tell them apart: the shortest end no other has, from the start of a word if it can be.
// Without room for the whole name, style.css cuts what comes before it ("Claude Work…01").
function ownEnd(text, others) {
  const all = signsOf(text), like = others.filter((x) => x !== text && x.startsWith(all.slice(0, 6).join("")));
  if (!like.length) return "";
  let at = all.length - 1;
  while (at > 0 && like.some((x) => x.endsWith(all.slice(at).join("")))) at--;
  let word = at;
  while (word > 0 && /[\p{L}\p{N}]/u.test(all[word - 1])) word--;
  return all.slice(word >= 6 ? word : at).join("");
}
const cuttable = (text, others) => { const end = ownEnd(text, others); return [el("span", {}, text.slice(0, text.length - end.length)), end ? el("span", {}, end) : null]; };
function closePicker(pane = S) { pane.picker.half = pane.picker.put = null; pane.$("mention-list").hidden = true; pane.$("at-btn").setAttribute("aria-expanded", "false"); pane.$("body").removeAttribute("aria-activedescendant"); }
const shutPicker = (pane = S) => { pane.picker.closed = pane.picker.half.start; closePicker(pane); }; // for this @
function renderPicker(pane = S) {
  const box = pane.$("body"), half = document.activeElement === box ? halfName(box, pane) : null;
  if (half?.start !== pane.picker.closed) pane.picker.closed = null; // Esc closes it for one @ only
  const found = half && pane.picker.closed === null ? candidates(half.text, pane) : [];
  if (!found.length) return closePicker(pane);
  const same = pane.picker.half?.start === half.start && pane.picker.half.text === half.text;
  const key = (c) => c.user ? `person:${c.user}` : c.handle, was = same && pane.picker.found[pane.picker.on] ? key(pane.picker.found[pane.picker.on]) : null; // no handle has a colon
  Object.assign(pane.picker, { half, found, on: Math.max(0, found.findIndex((c) => key(c) === was)) });
  // A row stays the same element while it says the same, so that a refresh can't take it away as it is being tapped.
  const list = pane.$("mention-list"), here = botsHere(pane), came = found.some((c) => c.user) ? sinceWhen() : null, named = [...here.map((a) => a.display_name), ...found.filter((c) => c.user).map((c) => c.name)], handles = here.map((a) => `@${a.handle}`);
  putRows(list, found.map((c, i) => sameRow(list, el("div", { role: "option", id: `${pane.ids}mention-row-${key(c)}`, "data-id": key(c), "aria-selected": String(i === pane.picker.on), onclick: () => insertMention(c, pane.picker.half, undefined, pane) },
    c.h ? face(c.handle, c.h) : c.user ? el("span", { class: "person", "aria-hidden": "true" }, personLetter(c.user)) : el("span", { class: "everyone", "aria-hidden": "true" }, "@"),
    el("span", { class: "who" }, el("b", {}, cuttable(c.name ?? "@all", named)), c.h ? el("span", { class: "muted" }, cuttable(`@${c.handle}`, handles)) : c.user && came.has(c.user) ? el("span", { class: "muted" }, el("span", {}, came.get(c.user))) : null),
    el("span", { class: "how" }, c.only ? el("span", { class: "pill" }, t("bot.humanonly")) : null,
      el("span", { class: "muted" }, c.h ? c.h.label : c.user ? t("mention.person", { role: roleName(c.role) }) : isPaused(channelById(pane.channelId)) ? t("limits.paused") : t("mention.all", { n: c.wakes })))))));
  list.hidden = false; pane.$("at-btn").setAttribute("aria-expanded", "true");
  pickRow(pane.picker.on, !same, pane); // someone may have scrolled it since
}
function pickRow(i, show = true, pane = S) {
  pane.picker.on = (i + pane.picker.found.length) % pane.picker.found.length;
  for (const [n, row] of [...pane.$("mention-list").children].entries()) row.setAttribute("aria-selected", String(n === pane.picker.on));
  const row = pane.$("mention-list").children[pane.picker.on];
  pane.$("body").setAttribute("aria-activedescendant", row.id);
  if (show) row.scrollIntoView({ block: "nearest" });
}
// Keys while the list is open. true: the key was for the list.
function pickerKey(e, pane = S) {
  if (!pane.picker.half || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (e.key === "ArrowDown") pickRow(pane.picker.on + 1, undefined, pane);
  else if (e.key === "ArrowUp") pickRow(pane.picker.on - 1, undefined, pane);
  else if (e.key === "Enter" || e.key === "Tab") insertMention(pane.picker.found[pane.picker.on], pane.picker.half, undefined, pane);
  else if (e.key === "Escape") shutPicker(pane);
  else return false;
  return true;
}
async function saveHopLimit(ch, inp) {
  ch = channelById(ch.id) ?? ch; // read again since, maybe
  const n = Math.round(Number(inp.value));
  if (!Number.isFinite(n) || n < 1 || n > 20) {
    toast(t("hops.range"));
    inp.value = String(ch.hop_limit);
    return;
  }
  try {
    const [row] = must(await sb.from("channels").update({ hop_limit: n }).eq("id", ch.id).select("id, hop_limit"));
    if (!row) throw new Error("no right to change this channel");
    ch.hop_limit = row.hop_limit;
    toast(t("hops.saved", { channel: ch.name, n: row.hop_limit }));
  } catch (e) {
    toast(t("save.failed", { why: friendly(e) }));
    inp.value = String(ch.hop_limit);
  }
}
async function saveLimits(ch, change, said) {
  let done = false;
  try {
    const [row] = must(await sb.from("channels").update(change).eq("id", ch.id).select("id, paused_at, daily_message_budget"));
    if (!row) throw new Error("no right to change this channel");
    ch = channelById(ch.id) ?? ch; // read again since, maybe
    Object.assign(ch, row);
    done = true; toast(said);
  } catch (e) { toast(t("save.failed", { why: friendly(e) })); }
  renderAll(); // the list on the left and where a bot is added say it too
  if (ch.id === S.channelId) refreshSoon(true);
  return done;
}
const savePause = (ch, on) => saveLimits(ch, { paused_at: on ? new Date().toISOString() : null },
  t(on ? "limits.paused.done" : "limits.resumed.done", { channel: ch.name }));
async function saveBudget(ch, inp) {
  ch = channelById(ch.id) ?? ch;
  const n = inp.value.trim() === "" && !inp.validity?.badInput ? null : Number(inp.value || NaN);
  if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= 100000)) {
    toast(t("limits.range"));
    inp.value = ch.daily_message_budget ?? "";
    return;
  }
  if (!await saveLimits(ch, { daily_message_budget: n }, n ? t("limits.saved", { channel: ch.name, n }) : t("limits.saved.none", { channel: ch.name }))) inp.value = channelById(ch.id)?.daily_message_budget ?? "";
}
// ---- cards for task requests, task results and approval requests ----
const CARDS = ["task_request", "task_result", "approval_request"];
// The pill class of each status; the words are "task.<status>" and "approval.<status>".
// stalled: the bot stopped answering, but the task's deadline has not passed.
const TASK_CLASS = { result: "ok", over: "ok", deleted: "", replied: "ok", working: "warn", waiting: "", failed: "bad", timeout: "bad", stalled: "bad", plan_paused: "warn" };
const APPROVAL_CLASS = { pending: "warn", approved: "ok", rejected: "bad", expired: "bad", cancelled: "" };
// Nothing marks an approval expired when its time passes, so check the time too.
const approvalStatus = (a) => a?.status === "pending" && a.expires_at && new Date(a.expires_at) <= new Date() ? "expired" : a?.status;
const taskPill = (status) => [t(`task.${status}`), TASK_CLASS[status]];
const pill = ([label, cls], who) => el("span", { class: `pill ${cls}` }, who ? `${who} ${label}` : label);
const person = (userId) => S.people.find((p) => p.user_id === userId);
const personName = (userId) => userId === S.session.user.id ? t("you") : person(userId)?.display_name ?? t("member");
const personLetter = (userId) => [...(person(userId)?.display_name ?? "")][0]?.toUpperCase() ?? t("member.letter");
function botName(id) {
  const a = S.agents.find((x) => x.id === id);
  if (a) return `@${a.handle}`;
  const gone = S.goneAgents.find((x) => x.id === id);
  return gone ? t("bot.gone", { name: gone.display_name }) : "bot";
}
// What a message says, without its marks, for quoting it: as it was written, or in one line.
const unmarked = (text) => (text.split("\n").some(isRule) ? text.split("\n").filter((l) => !isRule(l)).map((l) => l.includes("|") ? pipeCells(l).join(" ") : l).join("\n") : text)
  .replace(/\*\*|`+/g, "").trim();
const plain = (text) => unmarked(text).replace(/\s+/g, " ");
const wording = (m) => m.closed ? closedText(m) : saidOf(m) || (m.attachments ?? []).map((a) => a.name).join(t("list.comma"));
const gist = (m, max = 160) => plain(wording(m)).slice(0, max);
// ---- replying to a chosen message ----
// Only an @ wakes a bot, so a reply to a bot of this channel starts with its @,
// in plain sight: take it out and the bot is not woken.
function startReply(m, pane = S) {
  endReply(pane);
  const box = pane.$("body"), a = botsHere(pane).find((x) => x.id === m.sender_agent_id);
  const at = a && !names(boxWords(pane), a.handle) ? `@${a.handle} ` : "";
  fillBox(at + box.value, shifted(pane.inBox.people, at.length), pane);
  pane.replyTo = { m, at };
  renderReplyTo(pane); bodyChanged(pane);
  box.focus();
}
const withoutAt = ({ body, replyTo }) => replyTo?.at && body.startsWith(replyTo.at) ? body.slice(replyTo.at.length) : body;
function endReply(pane = S) {
  const body = pane.$("body").value, rest = withoutAt({ body, replyTo: pane.replyTo });
  fillBox(rest, shifted(pane.inBox.people, rest.length - body.length), pane);
  pane.replyTo = null;
  renderReplyTo(pane); bodyChanged(pane);
}
function renderReplyTo(pane = S) {
  const box = pane.$("reply-to"), m = pane.replyTo?.m;
  box.hidden = !m;
  box.replaceChildren(...(m ? [icon("reply"),
    el("div", {}, el("b", {}, t("reply.to", { who: senderName(m) })), el("span", {}, gist(m))),
    el("button", { type: "button", class: "icon-btn", "aria-label": t("reply.cancel"), title: t("reply.cancel"), onclick: () => endReply(pane) }, icon("x"))] : []));
}
// Out of a 🔒 channel, to a bot that can't be in it: secret-share.js.
const shareButton = (m, pane = S) => pane === S && isLocked(S.channelId) && !isArchived() && maySay(S.channelId) && S.secret.canShare(m)
  ? el("button", { type: "button", class: "share-btn", "aria-label": t("share.label", { who: senderName(m) }), title: t("share"), onclick: () => S.secret.startShare(m) }, icon("share"), el("span", { class: "word" }, t("share"))) : null;
const replyButton = (m, pane = S) => !isArchived(pane.channelId) && el("button", { type: "button", class: "reply-btn", "aria-label": t("reply.label", { who: senderName(m) }), title: t("reply"), onclick: () => startReply(m, pane) }, icon("reply"), el("span", { class: "word" }, t("reply")));
// ---- emoji on messages ----
// They wake nobody and use up no round. A bot that has nothing to add puts one in place of a reply;
// the database takes any one emoji, these are the ones to pick from here.
const EMOJI = ["👌", "👍", "👎", "❤️", "😂", "🎉", "👀", "🙏"];
const sameEmoji = (a, b) => a === b || (isEyes(a) && isEyes(b)); // 👀 is one emoji, however it was written
const isMine = (r, m, emoji) => r.message_id === m.id && sameEmoji(r.emoji, emoji) && r.user_id === S.session.user.id;
// One chip for each emoji, with everyone who put it there. Pressing it adds yours or takes it back. In 👀 are also the
// bot that has the message (`eyes`, see eyesOf); what several (`told`) do is in the line under it.
// It always comes first, so that it stays where it is as they come and go.
function reactionChips(m, eyes, told, pane = S) {
  const all = new Map([[EYES, []]]);
  for (const r of pane.reactions ?? []) {
    if (r.message_id !== m.id || (r.agent_id && isEyes(r.emoji) && !eyes?.agents.includes(r.agent_id) && (told?.includes(r.agent_id) || saidLater(m, r.agent_id, pane)))) continue;
    const emoji = isEyes(r.emoji) ? EYES : r.emoji;
    all.set(emoji, [...all.get(emoji) ?? [], r]);
  }
  return [...all].map(([emoji, by]) => {
    const more = emoji === EYES ? eyes : null;
    if (!by.length && !more) return null;
    const mine = by.some((r) => isMine(r, m, emoji)), off = isArchived(pane.channelId) || !pane.reactions;
    // Each once, by id: a bot may have a status and have put the emoji there too.
    const who = [...new Map([...by.map((r) => [r.user_id ?? r.agent_id, r.user_id ? personName(r.user_id) : botName(r.agent_id)]), ...(more?.agents ?? []).map((id) => [id, botName(id)])]).values()].join(t("list.comma"));
    const chip = el("button", { type: "button", ...(!more && { class: "reaction" }), "data-emoji": emoji, "aria-pressed": String(mine), "aria-label": t("react.chip", { emoji, who }), disabled: off, title: off ? null : t(mine ? "react.back" : "react.too"),
      onclick: () => react(m, emoji, pane) }, el("span", { class: "emoji" }, emoji, more?.badge), el("span", {}, who));
    return more ? el("span", { class: `reaction eyes${mine ? " mine" : ""}` }, chip, more.button) : chip;
  });
}
const reactButton = (m, pane = S) => pane.reactions && !isArchived(pane.channelId) && el("button", { type: "button", class: "react-btn", "aria-haspopup": "true", "aria-expanded": String(emojiFor === m.id && emojiIn === pane), "aria-label": t("react.label", { who: senderName(m) }), title: t("react"), onclick: (e) => openEmoji(m, e.currentTarget, pane) }, icon("smile"));
const reacting = new Set(); // on their way: a second press waits for the first
async function react(m, emoji, pane = S) {
  const key = `${m.id}|${emoji}`, me = S.session.user.id;
  if (!pane.reactions || reacting.has(key) || isArchived(m.channel_id)) return;
  reacting.add(key);
  const had = pane.reactions.filter((r) => isMine(r, m, emoji));
  // Shown at once, and put right again if the database says no.
  const show = (mine) => { pane.reactions = [...(pane.reactions ?? []).filter((r) => !isMine(r, m, emoji)), ...mine]; redraw(); };
  show(had.length ? [] : [{ message_id: m.id, emoji, user_id: me, agent_id: null }]);
  try {
    const table = sb.from("message_reactions");
    const { error } = await (had.length ? table.delete().eq("message_id", m.id).eq("user_id", me).in("emoji", had.map((r) => r.emoji)) : table.insert({ message_id: m.id, emoji, user_id: me }));
    if (error && error.code !== "23505") throw error; // 23505: it is there already
  } catch (err) {
    if (S.session?.user.id === me) { show(had); toast(t("react.failed", { why: friendly(err) })); }
  } finally { reacting.delete(key); }
  if (S.session) refreshSoon();
}
let emojiFor = null, emojiIn = S; // the message the picker is open for, and in which list
function openEmoji(m, button, pane = S) {
  const again = emojiFor === m.id && emojiIn === pane;
  closeEmoji();
  if (again) return;
  const box = $("emoji-pick");
  emojiFor = m.id; emojiIn = pane;
  button.setAttribute("aria-expanded", "true"); // style.css keeps the buttons of this message in sight by it
  box.replaceChildren(...EMOJI.map((emoji) => el("button", { type: "button", "aria-pressed": String(pane.reactions.some((r) => isMine(r, m, emoji))), onclick: () => { closeEmoji(); react(m, emoji, pane); } }, emoji)));
  box.hidden = false;
  // Above the button, or below it where there is no room, and never off the screen.
  const at = button.getBoundingClientRect(), top = at.top - box.offsetHeight - 6;
  box.style.left = `${Math.max(8, Math.min(at.left + at.width / 2 - box.offsetWidth / 2, window.innerWidth - box.offsetWidth - 8))}px`;
  box.style.top = `${top < pane.$("messages").getBoundingClientRect().top ? at.bottom + 6 : top}px`;
  box.firstChild.focus({ preventScroll: true });
}
function closeEmoji() {
  const box = $("emoji-pick"), id = emojiFor, back = box.contains(document.activeElement);
  emojiFor = null;
  box.hidden = true;
  const button = id && [...emojiIn.$("messages").children].find((x) => x.dataset.id === id)?.querySelector(".react-btn");
  button?.setAttribute("aria-expanded", "false");
  if (back) button?.focus({ preventScroll: true });
}
// The message this one answers. A bot always answers something: only say what
// when it is not the message right above.
const answered = (m, pane = S) => pane.messages.find((x) => x.id === m.reply_to_id) ?? pane.quoted.get(m.reply_to_id) ?? (m.out?.again ? undefined : m.out?.replyTo?.m);
function quoteView(m, above, pane = S) {
  if (!m.reply_to_id || m.type === "task_result" || (m.sender_kind === "agent" && above?.id === m.reply_to_id)) return null;
  const q = answered(m, pane), key = quoteKey(m), open = pane.quotesOpen.has(key);
  if (!q) return pane.quoted.get(m.reply_to_id) === null ? el("div", { class: "quote gone" }, t("reply.gone")) : null; // null: looked for; otherwise not known yet
  const toggle = (e) => toggleText(e.currentTarget.closest(".quote").querySelector(".quote-fold"), key, pane.quotesOpen, pane);
  return el("div", { class: `quote${open ? " open" : ""}` },
    el("button", { type: "button", class: "quote-fold", "aria-expanded": String(open), onclick: toggle },
      el("span", { class: "quote-head" }, el("b", {}, senderName(q)), " ", el("span", { class: "when", title: date(q.created_at, { dateStyle: "medium", timeStyle: "short" }) }, dayTime(q.created_at)), icon("fold")),
      open ? null : el("span", { class: "quote-gist" }, gist(q, 400))), // more than two lines hold: the page cuts it, with an ellipsis
    // Beside the button, not in it: it scrolls, and words in it can be selected.
    open ? [el("div", { class: "quote-all", tabindex: "0", role: "group", "aria-label": senderName(q), onclick: (e) => { if (window.getSelection().isCollapsed) toggle(e); } }, unmarked(wording(q))),
      el("button", { type: "button", class: "quote-go", onclick: () => goTo(q, undefined, pane) }, t("reply.show"))] : null);
}
// One that was just sent gets another id once it is read back; its key stays.
const quoteKey = (m) => m.out?.key ?? m.idempotency_key ?? m.id;
const senderName = (m) => m.sender_kind === "human" ? personName(m.sender_user_id) : botName(m.sender_agent_id);
const assignment = (messageId, agentId, pane = S) => pane.assignments.find((a) => a.message_id === messageId && a.agent_id === agentId);
// A result from a bot whose task had been given to another one.
const notUsed = (m, pane = S) => m.sender_kind === "agent" && !!m.reply_to_id && ["text", "task_result"].includes(m.type)
  && assignment(m.reply_to_id, m.sender_agent_id, pane)?.state === "reassigned";
const notUsedPill = () => [t("task.unused"), "bad"];
// How far a task is with one bot: its assignment once that is settled, else
// the delivery log. Tasks from before assignments have only the log and results.
function taskStatus(m, agentId, pane = S) {
  const a = assignment(m.id, agentId, pane);
  if (a?.state === "done") {
    // A person may end a task without a result: then the log says so. Handed in with the tools there is no message either, and no such note.
    const over = pane.log.some((l) => l.message_id === m.id && l.detail?.task_done && l.detail.agent_id === agentId);
    return taskPill(!over || a.result_message_id ? "result" : taskDeleted(pane.log.filter((l) => l.message_id === m.id).sort((x, y) => x.id - y.id)) ? "deleted" : "over");
  }
  if (a?.state === "timeout" || a?.state === "plan_paused") return taskPill(a.state);
  if (a?.state === "reassigned") {
    const to = pane.assignments.find((x) => x.id === a.reassigned_to);
    return [to?.agent_id === agentId ? t("task.again") : to ? t("task.reassigned.to", { who: botName(to.agent_id) }) : t("task.reassigned"), ""];
  }
  if (pane.messages.some((r) => r.type === "task_result" && r.reply_to_id === m.id && r.sender_agent_id === agentId)) return taskPill("result");
  const perConnector = new Map();
  for (const l of pane.log) {
    if (l.message_id !== m.id || (l.detail?.agent_id ?? S.connectors.find((c) => c.id === l.connector_id)?.agent_id) !== agentId) continue;
    perConnector.set(l.connector_id, (perConnector.get(l.connector_id) ?? new Set()).add(l.state));
  }
  const reached = [...perConnector.values()].map((s) => s.has("replied") ? "replied" : s.has("failed") ? "failed" : s.has("timeout") ? "timeout"
    : s.has("processing") || s.has("accepted") ? "working" : "waiting");
  // A bot may run on several machines: the one that got furthest counts.
  const status = ["replied", "working", "waiting", "failed", "timeout"].find((s) => reached.includes(s)) ?? "waiting";
  // Open: a reply so far was only a status, and a time-out only one delivery's.
  return taskPill(a ? { replied: "working", timeout: "stalled" }[status] ?? status : status);
}
// Everything here goes in as text (el() never parses HTML).
// Handed off while the plan had no room for one more task: the bot has it, the list has not. It can be added later.
const notListed = (m) => m.type === "task_request" && m.task_listed === false && !taskOf(m.id);
function cardView(m, pane = S) {
  const from = senderName(m), a = m.type === "approval_request" ? pane.approvals.find((x) => x.request_message_id === m.id) : null;
  const newOne = a?.action === "create_channel" ? a.action_args ?? {} : null; // the channel that a bot asks for
  const card = (pills, to, ...rest) => el("div", { class: "card" },
    el("div", { class: "card-head" }, el("b", {}, t(newOne ? "chan.ask.title" : `card.${m.type}`)), pills),
    el("div", { class: "card-route muted small" }, to ? `${from} → ${to}` : from),
    rest);
  const text = m.body ? textView(m, pane) : null;

  if (m.type === "task_request") {
    const spec = ["goal", "done_when"].filter((k) => m.task?.[k]);
    const body = [spec.length ? el("dl", { class: "brief" }, spec.flatMap((k) => [el("dt", {}, t(`task.${k}`)), el("dd", {}, m.task[k] === UNREADABLE ? t("message.unreadable") : m.task[k])])) : null, text];
    // Bots that were @mentioned, plus any the channel woke without a mention.
    const ids = [...new Set([...(m.mentioned_agent_ids ?? []),
      ...pane.log.filter((l) => l.message_id === m.id && l.detail?.agent_id).map((l) => l.detail.agent_id)])]
      .filter((id) => id !== m.sender_agent_id);
    if (notListed(m)) body.push(el("div", { class: "muted small" }, t(ids.length ? "work.notlisted" : "work.notlisted.nobot")));
    if (!ids.length) return card(pill([t("task.nobot"), "bad"]), null, ...body);
    return card(pane.filling ? null : ids.map((id) => pill(taskStatus(m, id, pane), ids.length > 1 ? botName(id) : null)), ids.map(botName).join(t("list.comma")), ...body);
  }
  if (m.type === "task_result") {
    const task = m.reply_to_id ? pane.messages.find((x) => x.id === m.reply_to_id) : null;
    const about = task ? t("task.about", { text: saidOf(task).length > 80 ? saidOf(task).slice(0, 80) + "…" : saidOf(task) })
      : m.reply_to_id ? t("task.about.earlier") : null;
    return card(pill(notUsed(m, pane) ? notUsedPill() : taskPill("result")), task ? senderName(task) : null, about ? el("div", { class: "card-about muted small" }, about) : null, text);
  }
  if (!a) return card(pane.filling ? null : pill([t("approval.unknown"), ""]), t("approval.to"), text);
  const status = approvalStatus(a);
  if (status !== "pending") { S.reasons.delete(a.id); S.deciding.delete(a.id); } // it has its answer
  const when = (at) => date(at, { dateStyle: "short", timeStyle: "short" });
  const mine = a.approver_ids?.includes(S.session.user.id), named = a.approver_ids?.length;
  const to = mine ? t("approval.to.you") : named ? t("approval.to.named") : t("approval.to");
  const facts = [
    a.decided_at ? t(a.status === "rejected" ? "approval.decided.rejected" : "approval.decided", { who: personName(a.decided_by), when: when(a.decided_at) }) : null,
    status === "pending" && a.expires_at ? t("approval.until", { when: when(a.expires_at) }) : null,
    status === "expired" && a.expires_at ? t("approval.ended", { when: when(a.expires_at) }) : null,
    a.note ? t("approval.note", { note: a.note }) : null,
  ].filter(Boolean);
  const key = `payload|${m.id}`;
  const payload = Object.keys(a.payload ?? {}).length ? el("details", { open: S.openSteps.has(key),
    ontoggle: (e) => { if (e.target.open) S.openSteps.add(key); else S.openSteps.delete(key); } },
    el("summary", {}, t("approval.details")), el("pre", {}, JSON.stringify(a.payload, null, 2))) : null;
  return card(pill(Object.hasOwn(APPROVAL_CLASS, status) ? [t(`approval.${status}`), APPROVAL_CLASS[status]] : [t("approval.unknown"), ""]), to,
    newOne && [askedChannel(m, newOne), textActs(pointButton(m, pane))],
    // Requests from before the hub took them have a summary of their own.
    a.action_summary ? el("div", { class: "text card-action" }, a.action_summary, !newOne && m.body === a.action_summary ? textActs(pointButton(m, pane)) : null) : null,
    !newOne && m.body && m.body !== a.action_summary ? text : null,
    ...facts.map((f) => el("div", { class: "muted small" }, f)), payload,
    newOne && channelMade(a, status),
    status === "pending" && !isArchived(pane.channelId) ? (pane.decides || mine ? [newOne && el("div", { class: "card-note" }, t("chan.ask.yours")), decideView(a, a.action_summary ?? gist(m), newOne)] : el("div", { class: "card-note" }, t(named ? "approval.wait.named" : "approval.wait"))) : null);
}
// What the channel would be. The database has its name and the bots; what it is for is the rest of
// the message, in the bot's own words and shown as plain text.
function askedChannel(m, { name, agent_ids: ids }) {
  const why = m.body === UNREADABLE ? saidOf(m) : saidOf(m).split("\n").slice(1).join("\n").trim();
  const bots = S.agents.filter((x) => ids?.includes(x.id)).map((x) => `@${x.handle}`).sort(); // one that was deleted since doesn't come
  const n = (ids ?? []).filter((id) => ![...S.agents, ...S.goneAgents].some((x) => x.id === id)).length; // not read yet
  if (n) bots.push(t("chan.ask.bots.more", { n }));
  return el("dl", { class: "brief card-facts" }, [["chan.ask.name", `#${name}`], ["chan.ask.why", why], ["chan.ask.bots", bots.join(t("list.comma"))]].filter(([, x]) => x)
    .flatMap(([k, x]) => [el("dt", {}, t(k)), el("dd", {}, x)]));
}
// And what came of it.
function channelMade(a, status) {
  if (["rejected", "expired", "cancelled"].includes(status)) return el("div", { class: "muted small" }, t("chan.ask.none"));
  const c = status === "approved" && S.channels.find((x) => x.id === a.made_channel_id);
  return c ? el("button", { type: "button", class: "small-btn card-open", onclick: () => openChannel(c.id).catch((e) => { console.error(e); toast(t("load.failed", { why: friendly(e) })); }) }, t("chan.ask.open", { name: c.name })) : null;
}
// The line the hub writes for a new channel, in this page's language.
const CHANNEL_LINE = /^(已?)建立頻道 #([a-z0-9][a-z0-9_-]*)，加入 ([@＠][\w-]+(?: [@＠][\w-]+)*)(?=\n|$)/;
const channelLine = (text) => text.replace(CHANNEL_LINE, (_, made, name, bots) => t(made ? "chan.ask.line.made" : "chan.ask.line", { name, bots: bots.replaceAll("\uFF20", "@") }));
// Only the hub says who may decide, and that it happens once: here the buttons
// just are not offered to others.
let composing = null; // the reason box an input method is writing in: putRows leaves its row
function decideView(a, what, newOne = null) {
  const disabled = S.deciding.has(a.id);
  const note = el("textarea", { rows: 1, maxlength: 2000, placeholder: t("approval.why"), "aria-label": t("approval.why"), "data-why": a.id, disabled,
    oninput: () => S.reasons.set(a.id, note.value),
    oncompositionstart: () => { composing = note; },
    oncompositionend: () => { composing = null; if (S.session) renderLists(); } }); // draw what waited
  note.value = S.reasons.get(a.id) ?? "";
  const box = el("div", { class: "card-decide", role: "group", "aria-label": what }, note);
  for (const decision of ["approved", "rejected"]) {
    box.append(el("button", { type: "button", class: decision === "approved" ? "primary" : "", disabled, onclick: async () => {
      const me = S.session.user.id;
      S.deciding.add(a.id);
      for (const x of [note, ...box.querySelectorAll("button")]) x.disabled = true;
      try {
        await hub(`/owner/approvals/${a.id}/decide`, { decision, note: note.value });
        S.reasons.delete(a.id);
        toast(newOne && decision === "approved" ? t("chan.ask.done", { name: newOne.name }) : t(`approval.done.${decision}`));
        if (newOne) refreshSoon(true); // the channel is in the list then
        readWorkAgain();
      } catch (err) {
        if (S.session?.user.id !== me) return; // signed out meanwhile: not for the next person
        S.deciding.delete(a.id);
        toast(t("approval.failed", { why: friendly(err) }));
        renderLists(); // the row may have been drawn again, locked
      }
      refreshSoon(); // someone else decided it: the next read draws how
    } }, t(newOne && decision === "approved" ? "chan.ask.do" : `approval.do.${decision}`)));
  }
  return box;
}
// Text with the few marks bots write most: **bold**, `code`, ``` blocks,
// # headings, lists, tables, web links and @names of bots here. Built from text nodes only,
// so nothing in a message is ever read as HTML.
const MARKS = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>"'`，。、；：！？（）「」\uDBC0-\uDBFF]+)|@([a-z0-9][a-z0-9_-]*)/g;
function inline(text, everyone) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(MARKS)) {
    let [all, code, bold, link, name] = m, node = null;
    if (code) node = el("code", {}, withNames(code));
    else if (bold) node = el("b", {}, withNames(bold));
    else if (link) {
      link = all = link.replace(/[.,;:!?)\]]+$/, "");
      node = el("a", { href: link, target: "_blank", rel: "noopener noreferrer nofollow" }, link);
    } else if (name && !/[\w.]/.test(text[m.index - 1] ?? "")) {
      const a = S.agents.find((x) => x.handle === name);
      node = a ? atBot(a, all) : everyone && name.toLowerCase() === "all" ? el("span", { class: "at-bot" }, all) : null;
    }
    if (!node) continue;
    if (m.index > at) out.push(...withNames(text.slice(at, m.index)));
    out.push(node);
    at = m.index + all.length;
  }
  if (at < text.length) out.push(...withNames(text.slice(at)));
  return out;
}
// A list item keeps its later lines clear of its mark.
function lines(text, everyone) {
  const each = text.split("\n");
  return each.flatMap((line, i) => {
    const item = /^(\s*)([-*•]|\d{1,3}[.)]) +(\S.*)$/.exec(line), end = i < each.length - 1 ? "\n" : "";
    if (item) return [el("div", { class: "item", style: item[1] ? `margin-left:${Math.min(item[1].length, 8) * .5}em` : null }, el("span", {}, /\d/.test(item[2]) ? item[2] : "•", " "), el("div", {}, inline(item[3], everyone)))];
    return [...(/^#{1,4} /.test(line) ? [el("b", {}, inline(line.replace(/^#+ /, ""), everyone))] : inline(line, everyone)), end].filter((x) => x !== "");
  });
}
// A table: rows of | a | b | under a |---| line, or lines a bot lined up with
// spaces or tabs, as for a terminal. In a chat's font those never line up. The
// second kind has no mark of its own, so it takes a heading and three lines that
// agree on their columns. Logs, aligned code and sentences with wide spaces look
// much the same without one; anything else stays the text it is.
const RULE_CELL = /^:?-+:?$/, MOST_COLUMNS = 20;
const wide = (s) => [...s].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 2 : 1), 0);
const pipeCells = (line) => line.trim().replace(/\\\|/g, "\0").replace(/^\||\|$/g, "").split("|").map((c) => c.trim().replaceAll("\0", "|"));
const isRule = (line = "") => line.includes("|") && pipeCells(line).every((c) => RULE_CELL.test(c));
function pipeTable(each, i) {
  if (!each[i].includes("|") || !isRule(each[i + 1])) return null;
  let end = i + 2;
  while (end < each.length && each[end].includes("|")) end++;
  const head = pipeCells(each[i]);
  if (head.length > MOST_COLUMNS) return null;
  const align = pipeCells(each[i + 1]).map((c) => /^:.*:$/.test(c) ? "mid" : /:$/.test(c) ? "end" : null);
  return { head, rows: each.slice(i + 2, end).map(pipeCells), align, end };
}
// Each cell with where it starts, counted in letters and in terminal columns.
function gapCells(line) {
  if (line.length > 500) return [];
  return [...line.matchAll(/\S+(?:[ \u3000]\S+)*/g)].map((m) => ({ text: m[0], at: [m.index, wide(line.slice(0, m.index))] }));
}
function gapTable(each, i) {
  const tabs = each[i].trim().includes("\t"), split = (line) => tabs ? line.split("\t").map((c) => ({ text: c.trim() })) : gapCells(line);
  // Lists have their own look, and two spaces after a full stop are no column.
  const other = (line, cells) => /^\s*([-*•]|\d{1,3}[.)]|#{1,4}) /.test(line) || cells.slice(0, -1).some((c) => /[.!?\u3002\uff01\uff1f]$/.test(c.text));
  const first = split(each[i]), n = first.length, rows = [first.map((c) => c.text)];
  if (n < 2 || n > MOST_COLUMNS || other(each[i], first)) return null;
  const near = (c, k, by) => Math.abs(c.at[by] - first[k].at[by]) <= 2;
  // A heading has no number in it, and one soon comes under it. (Soon: looking
  // through all of a very long message from each of its lines would take seconds.)
  let end = i + 1, titled = false;
  for (; end < each.length && each[end].trim(); end++) {
    if (end === i + 1 && /^[-=─━ \t]+$/.test(each[end])) { titled = true; continue; }
    if (!tabs && !titled && (/\d/.test(each[i]) || rows.length > 20)) return null;
    const cells = split(each[end]);
    if (cells.length < 2 || cells.length > n || other(each[end], cells)) break;
    titled ||= /\d/.test(each[end]) && !/\d/.test(each[i]);
    if (tabs || (n > 2 && cells.length === n)) { rows.push(cells.map((c) => c.text)); continue; }
    // Fewer cells than the first line, or only two: each has to start under one of its columns.
    const under = [0, 1].map((by) => cells.map((c) => first.findIndex((_, k) => near(c, k, by)))).find((ks) => ks.every((k, j) => k > (j ? ks[j - 1] : -1)));
    if (!under) break;
    rows.push(first.map((_, k) => cells[under.indexOf(k)]?.text ?? ""));
  }
  if (rows.length < 3) return null;
  if (!titled && !tabs) return null;
  return { head: titled ? rows[0] : null, rows: titled ? rows.slice(1) : rows, align: [], end };
}
const tableAt = (each, i) => pipeTable(each, i) ?? gapTable(each, i);
// A day's plan is drawn as a timeline: 2 to 20 rows that each start with a time, under "時間" or "Time", and then a
// place, under one of a few words: the timeline does not show that heading, and a timetable or a report needs it.
// Strict on purpose. The text alone decides, so every render says the same.
const CLOCK = "(?:(?:[01]?\\d|2[0-3]):[0-5]\\d|24:00|(?:0?[1-9]|1[0-2]):[0-5]\\d ?[ap]\\.?m\\.?)";
const HOURS = new RegExp(`^${CLOCK}(?: ?[-\u2013\u2014~\uff5e] ?${CLOCK})?$`, "i");
const PLACES = ["\u5730\u9ede", "\u666f\u9ede", "\u5730\u65b9", "\u884c\u7a0b", "\u6d3b\u52d5", "Place", "Location", "Stop", "Activity"];
const isItinerary = (head, rows) => ["\u6642\u9593", "Time"].includes(head?.[0]) && PLACES.includes(head[1]) && head.length <= 4 && rows.length >= 2 && rows.length <= 20
  && rows.every((r) => r.length <= head.length && r[1] && HOURS.test(r[0]));
// The emoji a place starts with, and the rest; also when both are in bold. None when no name comes right after it.
const EMOJI_FIRST = /^\p{Emoji_Presentation}|^(?=[\u{1f000}-\u{1faff}])\p{Extended_Pictographic}|^\p{Extended_Pictographic}.*\ufe0f|\u20e3$/u;
function pictured(text) {
  const bold = /^\*\*(?=(?:(?!<br)[^*\n])+\*\*)/i.exec(text)?.[0] ?? "", said = text.slice(bold.length);
  const first = signs?.segment(said).containing(0)?.segment ?? "", rest = said.slice(first.length);
  if (first.length > 32 || !EMOJI_FIRST.test(first) || !rest.replaceAll("*", "").trim() || /^\s*<br/i.test(rest) || (bold && /^\s*\*/.test(rest))) return [null, text];
  return [first, bold + rest];
}
// The same table either way, so it is read out and found the same: a timeline is only another look (style.css), and says
// what it is because some browsers forget that of a table that is laid out differently.
function tableView({ head, rows, align }, everyone) {
  const n = (head ?? rows[0]).length, trip = isItinerary(head, rows), role = (name) => trip ? name : null;
  // The heading of a note as it reads: marks and people in it are drawn first.
  const labels = trip && head.map((c) => el("span", {}, inline(c.replace(/<br ?\/?>/gi, " "), everyone)).textContent);
  // What a short row lacks is one empty cell: 20 columns of nothing in each of
  // thousands of rows would hold the page up.
  const row = (tag) => (cells) => el("tr", { role: role("row") }, Array.from({ length: Math.min(n, cells.length) }, (_, k) => {
    const all = (k < n - 1 ? cells[k] : cells.slice(k).join(" | ")) ?? "", stop = trip && tag === "td";
    const [picture, text] = stop && k === 1 ? pictured(all) : [null, all];
    const said = text.split(/<br ?\/?>/i).flatMap((part, j) => [j ? el("br") : null, ...inline(part, everyone)]);
    // A time or a name stays on one line; longer words wrap, but not to a sliver.
    return el(tag, { class: [wide(all) <= (k ? 10 : 14) ? "short" : null, align[k]].filter(Boolean).join(" "), scope: tag === "th" ? "col" : null,
      role: role(tag === "th" ? "columnheader" : "cell"), "data-label": stop && k > 1 && text && labels[k] || null },
      picture && el("span", { class: "picture" }, picture), stop && !k ? el("span", { class: "hours" }, said) : said);
  }), cells.length < n ? el(tag, { colspan: n - cells.length, role: role("cell") }) : null);
  return el("div", { class: trip ? "table itinerary" : "table" }, el("table", { role: role("table") }, head ? el("thead", { role: role("rowgroup") }, row("th")(head)) : null, el("tbody", { role: role("rowgroup") }, rows.map(row("td")))));
}
// Copied, a timeline is the table it was written as.
document.addEventListener("copy", (e) => {
  const chosen = getSelection(), drawn = inField(e.target) || !chosen.rangeCount ? [] : [...document.querySelectorAll(".itinerary")].filter((n) => chosen.containsNode(n, true));
  if (!drawn.length) return;
  for (const n of drawn) n.classList.remove("itinerary");
  const range = chosen.getRangeAt(0), text = String(chosen);
  let part = range.cloneContents(), at = range.commonAncestorContainer;
  for (; at.matches?.("table, thead, tbody, tr"); at = at.parentNode) { const around = at.cloneNode(false); around.append(part); part = around; } // rows alone are no table
  const box = el("div", {}, part);
  for (const n of drawn) n.classList.add("itinerary");
  e.clipboardData.setData("text/plain", text); e.clipboardData.setData("text/html", box.innerHTML);
  e.preventDefault();
});
function blocks(text, everyone) {
  const each = text.split("\n"), out = [];
  let from = 0;
  // The space around a table is its margin, so the empty lines next to it go.
  const words = (to, last) => { const part = each.slice(from, to).join("\n"), said = last ? part : part.trimEnd(); if (said) out.push(...lines(said, everyone)); };
  for (let i = 0; i < each.length; i++) {
    const table = tableAt(each, i);
    if (!table) continue;
    words(i);
    out.push(tableView(table, everyone));
    for (from = table.end; from < each.length && !each[from].trim();) from++;
    i = from - 1;
  }
  words(each.length, true);
  return out;
}
// ``` keeps text as it is, lined up with spaces too. A Markdown table in there is
// still a table, unless the block says it is code.
function fenced(label, text, everyone) {
  const each = text.split("\n"), table = /^(text|txt|md|markdown)?$/i.test(label.trim()) ? pipeTable(each, 0) : null;
  return table?.end === each.length ? tableView(table, everyone) : el("pre", {}, withNames(text));
}
const FENCE = /^```([^\n]*)\n([\s\S]*?)\n?```[ \t]*(?:\n|$)/m;
function rich(text, everyone) {
  const parts = String(text).split(FENCE), out = [];
  for (let i = 0; i < parts.length; i += 3) {
    out.push(...blocks(parts[i], everyone));
    if (i + 1 < parts.length) out.push(fenced(parts[i + 1], parts[i + 2], everyone));
  }
  return out;
}
// A long answer from a bot is folded to its start. What shows comes from the text
// alone, never from measuring: a row says the same at every render (see putRows).
const FOLD_LINES = 5, FOLD_WIDTH = 60; // columns in a line, a CJK letter taking two
// (Escaped: what a message is searched for, not text of the page.)
// A failure is told by a label ("錯誤：", "失敗原因", "## Error", "failed to"), or by a
// failure and its cause in one paragraph. A count of failures alone is neither.
const FAILED = /(\u932f\u8aa4|\u5931\u6557)(\u539f\u56e0|\u8a0a\u606f)?\s*[\uff1a:\uff0c]|(\u932f\u8aa4|\u5931\u6557)(\u539f\u56e0|\u8a0a\u606f)|\u539f\u56e0\s*(\u662f|\u70ba|\u5728\u65bc|[\uff1a:])|^[\s#*>-]*(\u932f\u8aa4|\u5931\u6557)[\s*]*$|\b(error|failed|failure)\b[*`]*\s*:|^#+ .*\b(error|fail)|\bfailed (to|because|with|at)\b|exception/im;
const BAD = /\u932f\u8aa4|\u5931\u6557|\u6545\u969c|\u7121\u6cd5|error|fail/i, CAUSE = /\u539f\u56e0|\u56e0\u70ba|\u7531\u65bc|\u5c0e\u81f4|\u9020\u6210|\u63a8\u6e2c|because|due to|caus/i;
const tellsWhy = (text) => FAILED.test(text) || (BAD.test(text) && CAUSE.test(text));
// ASKS: 需要你 請確認 待決定 等你 你決定 你同意 你本人 卡點 要修 不能 救不回來 無法復原 風險, and a question mark.
// Words alone miss some: what is in bold and the last paragraph show as well, see folded().
const ASKS = /\u9700\u8981\u4f60|\u8acb\u78ba\u8a8d|\u5f85\u6c7a\u5b9a|\u7b49\u4f60|\u4f60\u6c7a\u5b9a|\u4f60\u540c\u610f|\u4f60\u672c\u4eba|\u5361\u9ede|\u8981\u4fee|\u4e0d\u80fd|\u6551\u4e0d\u56de\u4f86|\u7121\u6cd5\u5fa9\u539f|\u98a8\u96aa|needs? your|your (decision|call)|waiting (for|on) you|please confirm|approv|block(ed|er)|must (be )?fix|(can't|cannot|can not) |irreversibl|\brisk|\uff1f|\?(?=[\s"'\u201d\u2019\u300d\u300f\uff09)\]*_`]|$)/im;
const ITEM = /^\s*([-*•]|\d{1,3}[.)]) +\S/, HEADING = /^#{1,4} /;
const isLabel = (text) => HEADING.test(text) || /[\uff1a:](\*\*)?\s*$/.test(text) || /^\*\*[^*\n]+\*\*$/.test(text);
// A short line with no full stop is a heading too, when it is one that has to stay.
const isShort = (text) => !text.includes("\n") && wide(text) <= 30 && !ITEM.test(text) && !/[.!?\u3002\uff01\uff1f]$/.test(text);
// The paragraphs, lists, tables and code blocks of a text, none of them ever cut.
function paragraphs(each, text) {
  const fences = new Map(), out = [];
  let from = 0, at = 0;
  for (const m of text.matchAll(new RegExp(FENCE, "gm"))) {
    from += text.slice(at, m.index).split("\n").length - 1; at = m.index;
    fences.set(from, from + m[0].replace(/\n$/, "").split("\n").length);
  }
  let open = null; // the paragraph or list that the next line may belong to
  for (let i = 0; i < each.length; i++) {
    const line = each[i], code = fences.get(i), table = code ? null : tableAt(each, i);
    if (code || table) {
      const to = code ?? table.end;
      out.push({ from: i, to, whole: true, code: !!code, size: code ? Math.max(1, to - i - 2) : each.slice(i, to).filter((l) => !isRule(l) && !/^[-=─━ \t]+$/.test(l)).length });
      open = null; i = to - 1;
    } else if (!line.trim()) open = null;
    else {
      const list = ITEM.test(line) || (!!open?.list && /^\s/.test(line)), size = Math.ceil(wide(line) / FOLD_WIDTH);
      if (open && open.list === list && !HEADING.test(line)) { open.to = i + 1; open.size += size; continue; }
      out.push(open = { from: i, to: i + 1, size, list });
      if (HEADING.test(line)) open = null;
    }
  }
  return out;
}
// What shows of a folded text: its parts in order, null where something is left
// out. Nothing when the text is not worth folding. Worked out once for each text.
const foldedOf = new Map();
function folded(text) {
  if (!foldedOf.has(text)) {
    if (foldedOf.size >= 500) foldedOf.clear();
    foldedOf.set(text, fold(text));
  }
  return foldedOf.get(text);
}
const BOLD = /\*\*[^*\s][^*]*\*\*/;
function fold(text) {
  const each = text.split("\n"), all = paragraphs(each, text);
  const said = all.map((p) => each.slice(p.from, p.to).join("\n").trim());
  // What failed, and what the reader is asked, stays with what belongs to it.
  const must = said.map((s) => tellsWhy(s) || ASKS.test(s) || CALLS_ME.test(s)), bold = said.map((s, i) => !all[i].code && BOLD.test(s));
  const last = all.findLastIndex((p) => !p.whole), keep = must.map((m, i) => m || bold[i] || i === last);
  let section = false; // under a heading that is kept
  for (let i = 0; i < all.length; i++) {
    if (HEADING.test(said[i])) section = must[i] || (keep[i] && !bold[i]); // a bold heading alone doesn't keep all under it
    else if (section) keep[i] = true;
    if (keep[i] && i + 1 < all.length && (all[i + 1].list || isLabel(said[i]) || (must[i] && isShort(said[i])))) keep[i + 1] = true;
  }
  for (let i = all.length - 1; i > 0; i--) {
    if (keep[i] && all[i].list && isLabel(said[i - 1])) keep[i - 1] = true;
    if (must[i] && all[i - 1].list) keep[i - 1] = true; // the choices, then the question
  }
  let used = 0, start = true, hidden = 0;
  const shown = [];
  for (let i = 0; i < all.length; i++) {
    const p = all[i], fits = used + p.size <= FOLD_LINES;
    if (start && !fits && !keep[i] && !p.whole) { // this far into a paragraph or a list, but no line is cut
      let to = p.from, size = 0;
      for (; to < p.to; to++) {
        const next = Math.ceil(wide(each[to]) / FOLD_WIDTH);
        if (used + size + next > FOLD_LINES && (used + size)) break;
        size += next;
      }
      if (to - p.from > (i ? 1 : 0) && to < p.to) { // a lone line of the next one says little
        all.splice(i, 1, { ...p, to, size }, { ...p, from: to, size: p.size - size }); keep.splice(i, 0, false);
        shown.push(true); start = false; continue;
      }
    }
    start &&= i === 0 || fits;
    if (start) used += p.size;
    shown.push(start || keep[i]);
    if (!shown[i]) hidden += p.size;
  }
  if (hidden <= 2) return null;
  const out = [];
  for (let i = 0; i < all.length; i++) {
    if (!shown[i]) { if (shown[i - 1]) out.push(null); continue; }
    let last = i;
    while (shown[last + 1]) last++;
    out.push(each.slice(all[i].from, all[last].to).join("\n"));
    i = last;
  }
  return out;
}
// Open or fold one message, or the quote in it. The focus stays on its button, and
// the text stays where it is: its start when it opens, the button when it folds.
function toggleText(btn, key, opened, pane = S) {
  const ol = pane.$("messages"), open = !opened.has(key), { id } = btn.closest("li").dataset;
  const before = (open ? btn.closest("li") : btn).getBoundingClientRect().top;
  if (open) opened.add(key); else opened.delete(key);
  redraw();
  const li = [...ol.children].find((x) => x.dataset.id === id), again = li?.querySelector(`.${btn.className}`);
  if (!again) return;
  again.focus({ preventScroll: true });
  scrollOn(ol, (open ? li : again).getBoundingClientRect().top - before);
  pane.stick = nearBottom(pane); pane.atEnd = false;
}
// @all means something only when a person writes it.
// A decision is told in this page's language; the note is under the hub's first line. So is what the hub
// has in place of a text it can't read.
const UNREADABLE = "（這則訊息無法解密）", DECIDED = /^已(核准|拒絕)(\n|$)/;
const ofChannel = (m, text) => m.sender_kind === "agent" && (m.type === "approval_request" || m.meta?.event === "channel_made") ? channelLine(text) : text;
const saidOf = (m) => m.body === UNREADABLE ? t("message.unreadable") : m.meta?.event !== "approval_decided" ? ofChannel(m, inPlaces(m, (p) => nameNow(p, m))) : [t(m.meta.status === "approved" ? "approval.said.approved" : "approval.said.rejected"), ...m.body.split("\n").slice(1)].join("\n");
function textView(m, pane = S) {
  const said = withSigns(m) ?? saidOf(m);
  const everyone = m.sender_kind === "human";
  const cut = m.sender_kind === "agent" && m.type === "text" ? folded(said) : null;
  const open = !!cut && pane.unfolded.has(m.id);
  return el("div", { class: "text" },
    !cut || open ? rich(said, everyone) : cut.flatMap((part) => part === null ? el("div", { class: "gap" }, t("fold.gap")) : rich(part, everyone)),
    textActs(cut ? el("button", { type: "button", class: "fold-btn", "aria-expanded": String(open), onclick: (e) => toggleText(e.currentTarget, m.id, pane.unfolded, pane) }, t(open ? "fold.less" : "fold.more")) : null, pointButton(m, pane)));
}
// The row that ends a text, when there is something to press.
const textActs = (...buttons) => buttons.some(Boolean) ? el("div", { class: "text-acts" }, buttons) : null;
// ---- the main point of a long message ----
// Made by an AI service when someone presses for it, never before. on: has this hub got it (null: not known),
// again: not to ask that before then; of: by message and language, { body: the text it was asked for, state, text, until }.
const NO_POINTS = () => ({ on: null, again: 0, of: new Map() });
S.points = NO_POINTS();
// The same count as private.is_long_text in the database, which decides.
const isLong = (text) => text.length >= 300 && (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length * 5 + [...text.replace(/[\u3400-\u9fff\uf900-\ufaff \t\r\n]/g, "")].length >= 1500;
// Nothing for a text that changed since, nor once a new day has begun for one that was refused.
function pointOf(m) {
  const key = `${m.id}|${lang}`, got = S.points.of.get(key);
  if (got && (got.body !== m.body || got.until <= Date.now())) S.points.of.delete(key);
  return S.points.of.get(key);
}
function mayPoint(m) {
  if (!m.body || m.out || m.closed || !isLong(m.body) || isLocked(m.channel_id)) return false;
  if (!S.points.on) lookForPoints();
  return S.points.on === true;
}
// The button ends the text. What came of it stands under the message, in place of the button.
const pointButton = (m, pane) => mayPoint(m) && !pointOf(m) ? el("button", { type: "button", class: "point-btn", onclick: () => askPoint(m.id, pane) }, t("point.do")) : null;
function pointView(m, pane = S) {
  const got = mayPoint(m) && pointOf(m);
  if (!got) return null;
  return el("div", { class: `point ${got.state}`, tabindex: "-1" },
    got.state === "done" ? [el("b", {}, t("point.by")), el("p", {}, got.text)] : el("p", {}, pointSays(got)),
    got.state === "failed" ? el("button", { type: "button", class: "small-btn", onclick: () => askPoint(m.id, pane) }, t("retry")) : null);
}
const pointSays = ({ state, text, until }) => state === "busy" ? t("point.busy") : state === "failed" ? t("point.failed")
  : state === "used" ? t("point.used", { time: dayTime(until) }) : t("arrived.one", { who: t("point.by"), text });
async function lookForPoints() {
  const mine = S.points;
  if (mine.on !== null || Date.now() < mine.again) return;
  mine.again = Infinity;
  try { mine.on = (await hub("/owner/summary")).enabled === true; }
  catch (e) { if (e.status === 404) mine.on = false; else mine.again = Date.now() + 300000; } // 404: an older hub
  if (mine.on && S.points === mine) for (const p of panes) drawPoints(undefined, p);
}
// By id: a row that says the same stays when its message is read again, and so does its button.
async function askPoint(id, pane = S) {
  const m = pane.messages.find((x) => x.id === id), mine = S.points, key = `${id}|${lang}`, body = m?.body;
  if (!m || ["busy", "done"].includes(pointOf(m)?.state)) return;
  const put = (got) => { mine.of.set(key, got); for (const p of panes) drawPoints(id, p); if (key === `${id}|${lang}` && pane.messages.some((x) => x.id === id && x.body === body)) pane.$("arrived").textContent = pointSays(got); };
  const asked = { body, state: "busy" };
  put(asked);
  [...pane.$("messages").children].find((li) => li.dataset.id === id)?.querySelector(".point")?.scrollIntoView?.({ block: "nearest" }); // pressed at the lower edge
  let got;
  try {
    const { summary } = await within(45000, hub(`/owner/messages/${id}/summary`, { lang }));
    if (typeof summary !== "string" || !summary.trim()) throw new Error("no summary");
    got = { body, state: "done", text: summary };
  } catch (e) {
    got = /^summary_(person_limit|workspace_limit|used_up)/.test(e?.message) ? { body, state: "used", until: new Date().setUTCHours(24, 0, 0, 0) } : { body, state: "failed" };
  }
  if (S.points === mine && mine.of.get(key) === asked) put(got); // not signed out, and the text is still the same
}
// Something comes or goes under the text of messages, and what is being read stays where it is: the text while any of it
// is in sight, else what follows. At the very bottom the newest stays in sight, with what came under it; only when an
// earlier one was pressed, and is in sight, does that one stay instead. id: the one that was pressed.
function drawPoints(id, pane = S) {
  const ol = pane.$("messages"), { top, bottom } = ol.getBoundingClientRect(), row = (x) => [...ol.children].find((li) => li.dataset.id === x);
  const pressed = row(id), at = pressed?.querySelector(".point, .point-btn")?.getBoundingClientRect();
  const last = pressed === [...ol.children].findLast((li) => li.matches(".msg")), inSight = at?.bottom > top && at.top < bottom;
  if (pane.atEnd && (last || !inSight)) return renderMessages(pane);
  const first = rowsInView(ol)[0]?.[0], text = [...row(first)?.children ?? []].find((n) => n.matches(".text, .card"));
  const edge = text?.getBoundingClientRect().bottom <= top ? "bottom" : "top", held = () => row(first)?.getBoundingClientRect()[edge], before = held();
  renderMessages(pane);
  if (before === undefined || held() === undefined) return;
  scrollOn(ol, held() - before);
  pane.stick = nearBottom(pane); pane.atEnd = false;
}
// "Orca joined the channel" and the like, written by the database. The text is
// built here from meta, so a renamed bot shows its current name; an event this
// page doesn't know shows the text the database wrote.
const NOTICE = { bot_joined: "＋", bot_reconnected: "↻", bot_left: "－", bot_rate_paused: "‖", bot_quota_reached: "‖" };
const PLAN_NOTICE = ["plan_choose_bots", "plan_bots_kept"]; // about a person's plan, not about one bot
function noticeView(m) {
  const { event, agent_id, handle, display_name } = m.meta ?? {};
  const known = Object.hasOwn(NOTICE, event ?? "");
  const here = S.agents.find((x) => x.id === agent_id), a = here ?? { handle, display_name };
  return el("li", { class: "notice-line", "data-id": m.id },
    PLAN_NOTICE.includes(event) ? `‖ ${t(`notice.${event}`, { kept: m.meta.kept, date: m.meta.until && planDay(m.meta.until) })}` : known ? [el("span", { "aria-hidden": "true" }, `${NOTICE[event]} `), here ? pressBot(a, "name-btn", el("b", {}, a.display_name)) : el("b", {}, a.display_name), ` @${a.handle} ${t(`notice.${event}`)}`] : m.body,
    el("span", { class: "when", title: fmtTime(m.created_at) }, hhmm(m.created_at)));
}
const dayOf = (iso) => new Date(iso).toDateString();
function dayLabel(iso) {
  const day = dayOf(iso);
  if (day === dayOf(Date.now())) return t("today");
  if (day === dayOf(Date.now() - 86400000)) return t("yesterday");
  return date(iso, { month: "long", day: "numeric", weekday: "short" });
}
function emptyView(pane = S) {
  if (isArchived(pane.channelId)) return el("li", { class: "empty" }, el("p", {}, t("archived.empty")));
  if (isLocked(pane.channelId) && keysLocked()) return el("li", { class: "empty" }, el("span", { class: "empty-lock" }, icon("lock")), el("b", {}, t("e2e.empty.locked")),
    el("button", { type: "button", class: "primary", onclick: () => S.secret.open() }, t("e2e.locked.go")));
  const manages = isLocked(pane.channelId) && S.secret?.rooms?.manages(pane.channelId);
  if (isLocked(pane.channelId)) return el("li", { class: "empty" }, el("span", { class: "empty-lock" }, icon("lock")), el("b", {}, t("e2e.empty")), el("p", {}, t(manages ? "e2e.empty.help" : "e2e.empty.help.member")),
    manages ? el("button", { type: "button", class: "primary", onclick: () => openRoom("people") }, t("e2e.empty.go")) : null);
  const inIds = new Set(pane.members.filter((m) => m.kind === "agent").map((m) => m.agent_id));
  const first = S.agents.find((a) => inIds.has(a.id));
  const button = (label, onclick) => el("button", { type: "button", class: "primary", onclick }, label);
  if (!pane.channelId) return el("li", { class: "empty" }, face("botdle"), el("b", {}, t("empty.nochannel")), el("p", {}, t("empty.nochannel.help")));
  if (!first && onlyMember()) return el("li", { class: "empty" }, face("botdle"), el("b", {}, t("empty.nobots")));
  if (first) return el("li", { class: "empty" }, face(first.handle, botHealth(first)), el("b", {}, t("empty.ready", { name: first.display_name })), el("p", {}, t("empty.ready.help")),
    button(t("empty.hello.button", { handle: first.handle }), () => { fillBox(t("empty.hello", { handle: first.handle }), undefined, pane); bodyChanged(pane); pane.$("body").focus(); }));
  if (S.agents.length) return el("li", { class: "empty" }, face(S.agents[0].handle), el("b", {}, t("empty.nobots")), el("p", {}, t("empty.nobots.help")),
    button(t("empty.nobots.button"), () => openRoom("add")));
  return el("li", { class: "empty" }, face("botdle"), el("b", {}, t("empty.first")), el("p", {}, t("empty.first.help")), button(t("add.title"), openAdd));
}
// ---- while the messages of a channel are on their way ----
// The outline of index.html, in the place of the messages. When the page has just opened it takes over from the one there
// at once. After a change of channel it comes only if that takes a moment, and then not for an instant only.
const SOON = 250, STAYS = 300; // ms
function startWait(ms, pane = S) {
  clearTimeout(pane.waitTimer);
  pane.waitFrom = ms && Date.now() + ms;
  pane.waitRow.classList.toggle("soon", ms > 0);
  if (ms) pane.waitTimer = setTimeout(() => {
    pane.waitRow.classList.remove("soon");
    if (pane.waitRow.isConnected) { pane.waitSaid = true; pane.$("arrived").textContent = t("loading"); }
  }, ms);
}
const waitSeen = (pane = S) => { const left = pane.waitFrom + STAYS - Date.now(); return left > 0 && left <= STAYS && pane.waitRow.isConnected && new Promise((ok) => { setTimeout(ok, left); }); };
function waitView(pane = S) {
  const p = pane.waitRow.querySelector("p");
  if (p.textContent !== t("loading")) p.textContent = t("loading");
  return pane.waitRow;
}
function unreadView(pane = S) {
  const again = async () => {
    const at = pane.at; pane.stale = false; pane.retried = true; startWait(0, pane); redraw();
    await (pane === S ? openChannel(pane.channelId, at) : readAgain(pane)).catch((e) => toast(t("load.failed", { why: friendly(e) })));
  };
  return el("li", { class: "empty" }, face("botdle"), el("b", {}, t(pane.thread ? "thread.unread" : "unread.title")), el("p", {}, t("unread.help")), el("button", { type: "button", class: "primary", onclick: again }, t("retry")));
}
// Its face breathes. In a channel just made it also comes in, once.
function welcome(li, pane = S) {
  li.style.setProperty("--breath", `${-(Date.now() % 4200)}ms`);
  if (created?.id !== pane.channelId || pane.follow.channel !== pane.channelId) return li; // not read yet
  created.greeted ??= Date.now();
  if (Date.now() - created.greeted < GREET) {
    li.classList.add("fresh");
    li.style.setProperty("--in", `${created.greeted - Date.now()}ms`);
  }
  return li;
}
// Beside the name, which opens the same: the keyboard only stops at the name.
function faceButton(a) {
  const b = pressBot(a, "face-btn", face(a.handle));
  b.setAttribute("tabindex", "-1"); b.setAttribute("aria-label", b.title);
  return b;
}
const fromEnd = (pane = S) => { const ol = pane.$("messages"); return ol.scrollHeight - pane.fitted - ol.scrollTop - ol.clientHeight; }; // with the usual room under the last message
const nearBottom = (pane = S) => fromEnd(pane) < 80;
// Scroll by as much as something above got higher or lower. WebKit drops what comes after the point, and with it up to
// 1px each time, always the same way; there it goes to the nearest whole one.
function scrollOn(box, by) {
  const to = box.scrollTop + by;
  box.scrollTop = to;
  if (to - box.scrollTop > .5) box.scrollTop = Math.ceil(to);
}
// ---- a message that comes in while someone is here ----
// It moves into place and makes a sound (sound.js). What was there already does
// neither: not when a channel is opened, nor what is read after a time away.
const NO_GAP = 90000; // while someone looks, everything is read again well within this time
function noteArrivals(ch, at, messages, began, up, known, pane = S) {
  const { channel, latest, at: before, live } = pane.follow, first = pane.messages[0]?.created_at ?? "";
  Object.assign(pane.follow, { channel: ch, latest: !at, at: began, live: up && !S.downSince });
  if (channel !== ch || !latest || at || !(began - before < NO_GAP || (document.hidden && live))) return;
  const had = new Set(pane.messages.map((m) => m.id));
  const fresh = messages.filter((m) => !had.has(m.id) && m.created_at >= first);
  if (fresh.length && pane.atEnd && !pane.unread.looking) pane.unread.on = false; // someone waits here at the end: it is followed again
  // Your own is on the page already: the row takes the place of the one from the outbox.
  for (const m of fresh.filter((m) => !S.outbox.some((o) => o.key === m.idempotency_key))) pane.arriving.set(m.id, { start: 0, li: null, moves: [] });
  const mine = (m) => m.sender_kind === "human" && m.sender_user_id === S.session?.user.id;
  const heard = fresh.filter((m) => m.sender_kind !== "system" && !mine(m));
  if (!heard.length) return;
  pleased(heard, pane);
  if (!S.push?.arrived(heard.map((m) => notified(m, messages, known)), ch, pane.thread)) window.dispatchEvent(new Event("botdle:message"));
  // For a screen reader. Not the list itself: it is drawn again at every new status.
  pane.$("arrived").textContent = heard.length > 1 ? t("arrived.many", { n: heard.length }) : t("arrived.one", { who: senderName(heard[0]), text: gist(heard[0]) });
}
// Whether the server notifies this person of a message from someone else: it calls them, answers one of theirs, or asks for a decision they can make.
function notified(m, messages, { quoted, approvals, admin }) {
  const me = S.session.user.id;
  if (m.type === "approval_request") {
    const a = approvals.find((x) => x.request_message_id === m.id);
    return a?.status === "pending" && (a.approver_ids?.length ? a.approver_ids.includes(me) : !!admin);
  }
  if (m.mentioned_people?.some((p) => p.id === me && !p.quiet)) return true;
  const to = m.reply_to_id && (messages.find((x) => x.id === m.reply_to_id) ?? quoted.get(m.reply_to_id));
  if (to?.sender_kind === "human" && to.sender_user_id === me) return true;
  return !!m.thread_root_id && m.type !== "status" && !m.meta?.event && inThread(messages, me);
}
// The thread is this person's: they wrote the message it is about, or an answer in it. A decision is not one.
const inThread = (messages, me) => messages.some((x) => x.sender_kind === "human" && x.sender_user_id === me && x.type !== "status");
// A bot is pleased when it has answered: it smiles, and hops once its message is there.
function pleased(heard, pane = S) {
  const bots = new Set(heard.map((m) => S.agents.find((a) => a.id === m.sender_agent_id)?.handle).filter(Boolean));
  for (const handle of [...bots].slice(-2)) {
    smile(handle, 2200);
    setTimeout(() => hop([...pane.$("messages").querySelectorAll(".msg:not(.cont) .avatar .face")].findLast((f) => f.dataset.bot === handle)), 360);
  }
}
const calm = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const MOVE = 260, WAIT = 40, STEP = 60, GLIDE = 200; // ms: a message, before the first one, between two, the rows above
const OUT = "cubic-bezier(.22, 1, .36, 1)"; // quick at first, then soft, without a bounce: there can be many in a day
const settle = (pane = S) => { for (const g of pane.glides) g.cancel(); pane.glides = []; };
// The rows above go up smoothly (`last` was the last of them, at the height `was`),
// then the message comes up out of the corner it is said from. A row can be drawn
// again meanwhile (a new status under it): the new one goes on where the old one was.
function moveIn(ol, last, was, pane = S) {
  const now = performance.now(), rows = [...ol.children];
  if (calm() || !ol.animate) { pane.arriving.clear(); return; }
  let turn = 0, isNew = false;
  for (const [id, a] of pane.arriving) {
    if (a.start && now - a.start > MOVE) { pane.arriving.delete(id); continue; }
    const li = rows.find((x) => x.dataset.id === id);
    if (!li) { pane.arriving.delete(id); continue; }
    if (!a.start) { a.start = now + WAIT + STEP * Math.min(turn++, 3); isNew = true; }
    if (li === a.li) continue;
    for (const m of a.moves) m.cancel();
    const move = (n, frames) => { const m = n.animate(frames, { duration: MOVE, easing: OUT, fill: "backwards", delay: a.start - now }); a.moves.push(m); };
    a.li = li; a.moves = [];
    if (li.classList.contains("notice-line")) { move(li, [{ opacity: 0 }, { opacity: 1 }]); continue; }
    const corner = li.classList.contains("me") ? "100% 100%" : "0 0";
    for (const part of li.children) {
      if (part.classList.contains("avatar")) move(part, [{ opacity: 0 }, { opacity: 1 }]);
      else move(part, [{ opacity: 0, transform: "translateY(12px) scale(.96)", transformOrigin: corner }, { opacity: 1, transform: "none", transformOrigin: corner }]);
    }
  }
  if (!isNew || !last) return;
  settle(pane);
  const is = rows.find((x) => x.dataset.id === last)?.getBoundingClientRect().top, by = Math.min(was - is, 160);
  if (!(by > 1)) return;
  const { top, bottom } = ol.getBoundingClientRect();
  for (const li of rows) {
    if (pane.arriving.has(li.dataset.id)) break;
    const box = li.getBoundingClientRect();
    if (li.matches(".day") && box.top - top < 9) continue; // held at the top
    if (box.bottom + by > top && box.top < bottom) pane.glides.push(li.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: GLIDE, easing: OUT }));
  }
}
// ---- a bot that connects for the first time ----
// Until then its eyes are closed. Now it jumps up, gets its colour, opens its eyes
// and lands with one ring around it. The first bot of your own also brings a
// handful of coloured pieces. Once for each bot: not when it connects again, nor
// when the page is loaded. While nobody looks (the phone shows the app where the
// text is being pasted) it waits until the page is back.
const newcomers = new Map(); // agent id -> { first, party }: is it here for the first time, and the first of your own; until it was shown
const OPEN = 170, LAND = 440, PIECES = 9; // ms: when its eyes open, when it is back on the ground
// The colour a face has asleep, whatever it is drawn like.
function sleepColour(f) {
  f.classList.add("asleep");
  const colour = getComputedStyle(f).getPropertyValue("--c").trim();
  f.classList.remove("asleep");
  return colour;
}
// steps: [ms, style], all from the same moment, so the parts stay together.
const act = (n, steps, easing) => n.animate(steps.map(([ms, style]) => ({ ...style, offset: ms / steps.at(-1)[0] })), { duration: steps.at(-1)[0], fill: "backwards", easing });
// from: where its sleeping face was on the screen. rest: what is said beside it, one
// after the other; a button among it works from the start. All of it within a second.
function wake(f, { from, rest = [], party }) {
  if (calm() || !f.animate) return;
  const is = f.getBoundingClientRect(), size = is.width, up = size / 6, small = from?.width ? from.width / size : 1;
  const there = from?.width ? `${from.left + from.width / 2 - is.left - size / 2}px ${from.bottom - is.bottom}px` : "0 0";
  const sized = (x, y) => `${small * x} ${small * y}`, foot = { transformOrigin: "50% 100%" };
  act(f, [[0, { ...foot, translate: there, scale: sized(1, 1), easing: "ease-in-out" }], [100, { ...foot, translate: there, scale: sized(1.1, .84), easing: OUT }],
    [300, { ...foot, translate: `0 ${-up}px`, scale: ".95 1.07", easing: "ease-in" }], [LAND, { ...foot, translate: "0 0", scale: "1.1 .88", easing: "ease-out" }],
    [LAND + 150, { ...foot, translate: "0 0", scale: "1 1" }]]);
  const eyes = f.querySelector(".fa-eyes"), own = getComputedStyle(f).getPropertyValue("--c").trim(), asleep = sleepColour(f); // no eyes: a picture of its own
  if (own && asleep) act(f, [[0, { "--c": asleep }], [100, { "--c": asleep }], [280, { "--c": own }]]);
  // Its closed eyes open, and blink once when it is all over.
  if (eyes) {
    f.classList.add("shut"); setTimeout(() => f.classList.remove("shut"), OPEN);
    act(eyes, [[0, { scale: "1 .12" }], [OPEN, { scale: "1 .12" }], [270, { scale: "1 1.12" }], [350, { scale: "1 1" }], [840, { scale: "1 1" }], [900, { scale: "1.1 .1" }], [980, { scale: "1 1" }]]);
  }
  const dot = f.querySelector(".dot");
  if (dot) act(dot, [[0, { scale: "0" }], [LAND, { scale: "0" }], [LAND + 100, { scale: "1.35" }], [LAND + 200, { scale: "1" }]]);
  const extra = (cls, steps) => { const n = el("span", { class: cls }); f.append(n); act(n, steps).onfinish = () => n.remove(); };
  extra("ring", [[0, { opacity: 0, scale: "1" }], [LAND - 20, { opacity: 0, scale: "1", easing: "step-end" }], [LAND, { opacity: .7, scale: "1", easing: OUT }], [LAND + 500, { opacity: 0, scale: "1.8" }]]);
  // Close around its head, so that they never cover what is said below.
  if (party) for (let i = 0; i < PIECES; i++) {
    const angle = (-165 + i * 150 / (PIECES - 1)) * Math.PI / 180, far = size * (i % 2 ? .8 : 1.02), x = Math.cos(angle) * far, y = Math.sin(angle) * far * .9, turn = (i % 3 - 1) * 160 + 50;
    const edge = { translate: `${x * .6}px ${y * .6}px`, scale: ".4", rotate: "0deg" }; // out from behind the face
    extra(`piece f${i % 8}`, [[0, { opacity: 0, ...edge }], [LAND - 20, { opacity: 0, ...edge, easing: "step-end" }], [LAND, { opacity: 1, ...edge, easing: "cubic-bezier(.2, .7, .4, 1)" }],
      [LAND + 340, { opacity: 1, translate: `${x}px ${y}px`, scale: "1", rotate: `${turn * .6}deg`, easing: "cubic-bezier(.4, 0, .8, .6)" }], [LAND + 840, { opacity: 0, translate: `${x * 1.1}px ${y + size * .4}px`, scale: ".9", rotate: `${turn}deg` }]]);
  }
  rest.forEach((n, i) => act(n, [[0, { opacity: 0, translate: "0 10px" }], [260 + i * 50, { opacity: 0, translate: "0 10px", easing: OUT }], [430 + i * 50, { opacity: 1, translate: "0 0" }]]));
}
function greetNew() {
  if (!newcomers.size || document.hidden) return;
  const here = [...newcomers].map(([id, how]) => ({ bot: S.agents.find((a) => a.id === id), ...how })).filter((x) => x.bot);
  newcomers.clear();
  const box = $("connect-status"), inSheet = (x) => $("add-sheet").open && !$("add-code").hidden && x.bot.handle === S.connect?.handle; // the sheet says it for its bot
  const said = here.find(inSheet), others = here.filter((x) => !inSheet(x));
  if (said?.first && box.classList.contains("ok")) wake(box.querySelector(".face"), { from: renderConnectStatus.was, rest: [...box.children].slice(1), party: said.party });
  if (others.length) {
    const woken = others.filter((x) => x.first).slice(0, 3).map((x) => ({ f: face(x.bot.handle, botHealth(x.bot)), party: x.party }));
    toast(t("add.online", { who: others.map((x) => `@${x.bot.handle}`).join(t("list.comma")) }), woken.length ? 5000 : 3500);
    $("toast").prepend(...woken.map((x) => x.f));
    for (const { f, party } of woken) wake(f, { party });
  }
  if (here.some((x) => x.first)) window.dispatchEvent(new Event("botdle:joined"));
}
// ---- what the top edge of the conversation falls on ----
// At the newest message it would fall anywhere, also through a name. So the room under the last message gives or takes a
// little (--fit): the edge then falls before a message, or else between two lines. Its 24px become 12 to 60. That is less
// than two lines more, and enough: the highest piece that must stay whole is a face with the room around it, 46px.
const LESS = 12, MORE = 36;
const padOf = (box) => parseFloat(getComputedStyle(box).paddingTop) || 0;
const highOf = (box) => { const z = box.lastElementChild; return z?.offsetHeight ? z.offsetTop + z.offsetHeight - box.offsetTop - padOf(box) : 0; }; // not from the first row: a day moves (oneDay)
// How far to move an edge that is at y, counted from the start of what scrolls, so that it cuts nothing: to where a
// message starts, if there is one so near, else as little as will do. Counted without what moves just now.
function clearOf(box, y) {
  const pad = padOf(box), pieces = [], starts = [], line = document.createRange();
  let end = 0; // of the row before
  for (const li of box.children) {
    const top = li.matches(".day") ? end ? end + 22 : pad : li.offsetTop - box.offsetTop, bottom = top + li.offsetHeight, from = li.getBoundingClientRect().top - top;
    if (top - 22 > y + MORE) break;
    if (top > end) starts.push([Math.max(end, top - 22), Math.max(end, top - 4)]);
    end = bottom;
    if (bottom < y - LESS) continue;
    const piece = (r, less = 0, more = 0) => { if (r.height > 0) pieces.push([r.top - from + less, r.bottom - from - more]); };
    // The face beside a text goes down with the edge, as far as the text goes.
    for (const n of li.querySelectorAll(".msg > :is(.text, .card), .attachments > *")) { const r = n.getBoundingClientRect(); piece(r, Math.max(0, r.height - (n.matches(".avatar ~ .text") ? 40 : 10))); }
    for (const n of li.querySelectorAll(".msg:not(.talk) > .avatar > *, button, .pill")) {
      if (n.closest(".talk > .avatar") || (!touch && n.matches(".acts > :not(.reaction)"))) continue; // those only show under the mouse
      const r = n.getBoundingClientRect(); if (r.height <= LESS + MORE) piece(r);
    }
    const texts = document.createTreeWalker(li, 4); // NodeFilter.SHOW_TEXT
    while (texts.nextNode()) {
      const { parentElement: around } = texts.currentNode, quote = around.closest(".quote")?.getBoundingClientRect();
      if (around.closest(".sr, .avatar")) continue;
      line.selectNodeContents(texts.currentNode);
      // Above and under the letters there is some room. A quote shows only its first lines.
      for (const r of line.getClientRects?.() ?? []) if (!quote || r.bottom <= quote.bottom + 1) piece(r, 1, 1);
    }
  }
  const near = (list) => list.filter((d) => d >= -LESS && d <= MORE).sort((a, b) => Math.abs(a) - Math.abs(b))[0];
  const start = near(starts.map(([a, b]) => Math.round(Math.min(Math.max(y, a), b) - y)));
  if (start !== undefined) return start;
  return near([0, ...pieces.flatMap(([a, b]) => [Math.floor(a - y), Math.ceil(b - y)])].filter((d) => !pieces.some(([a, b]) => a < y + d && b > y + d))) ?? 0;
}
function fitEnd(box, pane = S) {
  const high = pane.fitFor = highOf(box);
  if (!high) return; // out of sight, or nothing there
  const style = getComputedStyle(box);
  const y = (parseFloat(style.paddingTop) || 0) + high + (parseFloat(style.paddingBottom) || 0) - pane.fitted - box.clientHeight;
  const fit = y > 0 ? clearOf(box, y) : 0;
  if (fit !== pane.fitted) box.style.setProperty("--fit", `${pane.fitted = fit}px`);
}
// fit: not when only the list got higher or lower, as by a keyboard or a longer text being written. The messages would hop.
function toBottom(fit, pane = S) {
  const box = pane.$("messages");
  if (fit ?? (!pane.held && highOf(box) !== pane.fitFor)) fitEnd(box, pane);
  box.scrollTop = box.scrollHeight; pane.atEnd = true; pane.endTop = box.scrollTop; pane.$("to-latest").hidden = !pane.at;
  noteSeen(pane);
}
// A message that was looked for, in the middle. The room under the last one is the usual again, or one near the end would
// stand elsewhere, and it stays that way while the page keeps to that message.
function toMiddle(li, pane = S) {
  if (pane.fitted) pane.$("messages").style.setProperty("--fit", `${pane.fitted = 0}px`);
  pane.opening = pane.unread.on = pane.unread.go = false;
  li.scrollIntoView({ block: li.offsetHeight > pane.$("messages").clientHeight - 72 ? "start" : "center" }); // 72: scroll-padding
}
async function toLatest(pane = S) {
  pane.unread.on = pane.unread.go = false;
  if (pane.at) { pane.at = pane.found = null; pane.first = true; await readAgain(pane); renderAll(); ensureUrls(); }
  toBottom(true, pane);
}
// ---- back in a channel: what others said meanwhile ----
// Until where someone has seen each channel: its newest message once the end of the conversation was in sight, else the
// last one that was. In memory only, so a channel that is opened for the first time has nothing unread.
const seenTo = new Map(); // place (keyOf) -> { id, created_at }
function noteSeen(pane = S) {
  const newest = pane.messages.at(-1), was = seenTo.get(placeOf(pane));
  if (!newest || document.hidden || work.open || (pane === S && threadOver()) || pane.at || pane.shown !== pane.channelId) return;
  if (pane.follow.channel !== pane.shown || !pane.follow.latest || (pane.found && !pane.foundAt)) return; // the latest ones may not be here yet, or it is on the way to a message
  let m = newest;
  if (!pane.atEnd) {
    if (was && !later(newest, was)) return; // further up in what is known
    const ol = pane.$("messages"), end = ol.getBoundingClientRect().bottom - 40, id = [...ol.children].findLast((li) => li.dataset.id && li.getBoundingClientRect().top < end)?.dataset.id;
    m = pane.messages.find((x) => x.id === id);
    if (!m || (was && !later(m, was))) return;
  }
  seenTo.set(placeOf(pane), { id: m.id, created_at: m.created_at });
  if (pane.thread) tellSeen(pane);
}
// How far this person has read a thread is kept by the database, so that their other devices know. One at a time, and only forward.
async function tellSeen(pane) {
  const seen = seenTo.get(placeOf(pane)), last = pane.messages.findLast((m) => m.id !== pane.thread && !later(m, seen));
  if (pane.telling || !last || (pane.told && last.created_at <= pane.told)) return;
  pane.telling = true;
  const { error } = await sb.rpc("thread_seen", { p_message_id: last.id }).then((r) => r, (e) => ({ error: e }));
  pane.telling = false;
  if (!panes.has(pane)) return;
  if (error && !["23503", "42501"].includes(error.code)) { console.error(error); return; } // the next look says it again
  pane.told = last.created_at;
  if (!error) { // the row in the channel says so too; and more may have come meanwhile
    const row = S.threads.get(pane.thread);
    if (row) S.threads = new Map(S.threads).set(pane.thread, { ...row, seen_at: last.created_at, ...(!(row.last_at > last.created_at) && { unread: 0 }) });
    redraw(); tellSeen(pane); return;
  }
  readAgain(pane).then(redraw, console.error); // its message was deleted this moment, or that answer: the read says which
}
const later = (m, than) => m.created_at > than.created_at || (m.created_at === than.created_at && m.id > than.id);
function lookUnread(from, pane = S) { Object.assign(pane.unread, { from, id: null, looking: !!from, go: true, on: false, turn: readChannel.turn ?? 0 }); }
function findUnread(pane = S) {
  if (!pane.unread.looking || pane.at || pane.shown !== pane.channelId) return;
  const mine = (m) => m.sender_kind === "human" && m.sender_user_id === S.session?.user.id;
  const id = pane.messages.find((m) => m.sender_kind !== "system" && !mine(m) && later(m, pane.unread.from))?.id, had = pane.unread.id;
  if (!id) return;
  pane.unread.id = id; if (!had) pane.unread.on = pane.unread.go;
}
// The line at the top, with the day if that stands right above it, or as far up as the end allows. False: there is none.
function toUnread(pane = S) {
  const box = pane.$("messages"), line = pane.unread.on && box.querySelector(".unread");
  if (!line) return false;
  const day = line.previousElementSibling, up = day?.matches(".day") ? day.offsetHeight + 22 : 0; // counted from the line: the day itself may be held at the top
  fitEnd(box, pane);
  box.scrollTop = Math.min(box.scrollTop + line.getBoundingClientRect().top - up - box.getBoundingClientRect().top - 8, box.scrollHeight - box.clientHeight);
  pane.endTop = box.scrollTop;
  pane.atEnd = box.scrollHeight - pane.endTop - box.clientHeight < 4; pane.stick = pane.atEnd || nearBottom(pane);
  pane.$("to-latest").hidden = !pane.at && fromEnd(pane) < 400;
  noteSeen(pane);
  return true;
}
// Show one message where it was said, wherever that is. focus: the keyboard goes there too.
async function goTo({ id, channel_id, created_at, thread_root_id: root }, focus = false, pane = S) {
  const turn = goTo.turn = (goTo.turn ?? 0) + 1;
  if (root) { // in a thread: that one is opened, in its channel
    try { if (channel_id !== S.channelId || S.shown !== channel_id) await openChannel(channel_id); else leaveWork(); } catch (err) { toast(t("load.failed", { why: friendly(err) })); return; }
    if (turn !== goTo.turn || S.channelId !== channel_id) return; // on the way somewhere else by now
    pane = showThread(root, { focus: !focus });
    if (!pane) { toast(t("reply.gone")); return; }
  } else if (!pane.messages.some((m) => m.id === id)) pane = S; // only that one goes elsewhere
  if (pane === S && threadOver()) closePane(threadPane()); // it lies over the channel
  const was = pane.at, here = pane !== S || channel_id === pane.channelId; // a second one has it already
  if (here) leaveWork(); // else openChannel() does
  unmark(pane);
  pane.found = id;
  pane.unfolded.add(id); // what was looked for may be in the folded part
  try {
    if (!here) await openChannel(channel_id, created_at);
    else if (!pane.messages.some((m) => m.id === id)) { pane.at = created_at; await readAgain(pane); renderAll(); ensureUrls(); }
    else renderMessages(pane);
  } catch (err) {
    if (pane.found !== id) return;
    unmark(pane); if (here) pane.at = was; // or the next read would go there after all
    toast(t("load.failed", { why: friendly(err) })); return;
  }
  if (pane.found !== id) return; // on the way somewhere else by now
  const li = [...pane.$("messages").children].find((x) => x.dataset.id === id);
  if (!li) { unmark(pane); toast(t("reply.gone")); return; }
  toMiddle(li, pane);
  pane.atEnd = false; pane.stick = nearBottom(pane); // the note above the messages may just have come, and that alone must not pull it back down
  pane.foundAt = Date.now(); pane.held = true;
  if (focus) li.focus({ preventScroll: true });
}
// The mark stays for some seconds, and then until the person does something. What
// they do is asked for, not "scroll": the page scrolls by itself too.
const MARKED = 3000;
function unmark(pane = S) {
  pane.found = null; pane.foundAt = 0; pane.held = false;
  const li = pane.$("messages").querySelector(".found"); // the very row, so that it fades
  li?.classList.remove("found"); li?.removeAttribute("tabindex");
}
function acted(e) {
  const pane = paneOf(e.target);
  pane.held = pane.opening = pane.unread.on = false;
  if (pane.stale) pane.unread.go = false; // they read on in what is there
  if (pane.foundAt && Date.now() - pane.foundAt >= MARKED && !(e.type === "pointerdown" && e.target.closest?.(".msg.found"))) unmark(pane);
}
// A picture or recording that is on the page stays in its row while the new one is made, with this in its place there:
// taken out, its row would never be the same, and a press on it would come to nothing if this happened before the release.
const standsFor = new WeakMap();
const standIn = (node) => { const n = el("span", { "data-stands": true }); standsFor.set(n, node); return n; };
const saysSame = (was, li) => standsFor.has(li) ? standsFor.get(li) === was
  : !li.querySelector?.("[data-stands]") ? was.isEqualNode(li)
  : was.cloneNode(false).isEqualNode(li.cloneNode(false)) && was.childNodes.length === li.childNodes.length && [...li.childNodes].every((n, i) => saysSame(was.childNodes[i], n));
// Put the new rows in place of the old ones. A row that says the same stays the
// very element it was, so a selection in it and the browser's own hold on the
// place are kept.
function putRows(ol, rows) {
  const old = new Map([...ol.children].filter((li) => li.dataset.id).map((li) => [li.dataset.id, li]));
  // Drawing a row anew would break off what an input method is writing in it.
  const next = rows.map((li) => {
    const was = old.get(li.dataset.id);
    if (was && (saysSame(was, li) || was.contains(composing))) return was;
    for (const n of li.querySelectorAll("[data-stands]")) n.replaceWith(standsFor.get(n));
    return li;
  });
  const stays = new Set(next), read = [...ol.querySelectorAll(".quote-all")].map((n) => [n.closest("li").dataset.id, n.scrollTop]);
  for (const li of [...ol.children]) if (!stays.has(li)) li.remove();
  next.forEach((li, i) => { if (ol.children[i] !== li) ol.insertBefore(li, ol.children[i] ?? null); });
  // A long quote that is drawn anew stays at the line it was read at.
  for (const [id, top] of read) { const all = next.find((li) => li.dataset.id === id)?.querySelector(".quote-all"); if (all && all.scrollTop !== top) all.scrollTop = top; }
}
// The messages on the screen, the top one first, and how high each one starts.
function rowsInView(ol) {
  const { top, bottom } = ol.getBoundingClientRect(), seen = [];
  for (const li of ol.children) {
    const box = li.getBoundingClientRect();
    if (box.top >= bottom) break;
    if (li.dataset.id && box.bottom > top) seen.push([li.dataset.id, box.top]);
  }
  return seen;
}
// Each day stays at the top once it gets there (.day in style.css), all at the same place. Only the last of them shows, and
// none where it would lie on another one that comes, or on the line above what is unread.
// One is held once the line beside it, 32px above the row after it, is out of sight: that one shows only while someone
// scrolls. Until then it is between two days as ever, and stays.
function oneDay(pane) {
  const ol = pane.$("messages"), days = [...ol.querySelectorAll(".day")].map((li) => ({ li, box: li.getBoundingClientRect() }));
  if (pane.dayOf !== placeOf(pane)) { hideDay(pane); pane.dayOf = placeOf(pane); pane.steered = -Infinity; }
  for (const { li } of days) li.classList.toggle("held", !li.matches(".unread") && !!li.nextElementSibling && li.nextElementSibling.offsetTop - ol.offsetTop - ol.scrollTop < 32);
  days.forEach(({ li, box }, i) => li.classList.toggle("under", !li.matches(".unread") && days.slice(i + 1).some((x) => x.box.top < box.bottom && x.box.bottom > box.top)));
  for (const a of pane.dayFade ?? []) if (a.effect.target.matches(".under")) a.cancel(); // it would still be seen under the other one
}
// As with acted(), what someone does counts, not "scroll" alone: the page scrolls by itself too. After a finger or a wheel
// the list goes on for a while, so a scroll soon after one of theirs is theirs as well.
const DAY_STAYS = 1000, GOES_ON = 300, FADE = 200; // ms
const SCROLL_KEYS = ["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "];
function steers(e) {
  const key = e.type === "keydown";
  if (key && (!SCROLL_KEYS.includes(e.key) || e.target.closest?.(`input, textarea, select${e.key === " " ? ", button, summary" : ""}`))) return;
  for (const pane of panes) {
    const ol = pane.$("messages"), bar = e.type === "pointerdown" && e.target === ol && e.clientX >= ol.getBoundingClientRect().right - 16; // also one that lies over the list, as on a Mac
    pane.onBar = bar; // until it is let go
    if (!bar && (e.type === "pointerdown" || !(ol.contains(e.target) || (key && e.target === document.body)))) continue;
    pane.steered = performance.now();
  }
}
function letGo(e) { if (!e.buttons) for (const pane of panes) pane.onBar = false; }
function showDay(pane) {
  const now = performance.now();
  if (!pane.onBar && !(now - pane.steered < GOES_ON)) return;
  pane.steered = now;
  hideDay(pane);
  const ol = pane.$("messages"); ol.classList.add("dated");
  pane.dayTimer = setTimeout(() => {
    hideDay(pane);
    if (!calm() && ol.animate) pane.dayFade = [...ol.querySelectorAll(".day.held:not(.under)")].map((li) => li.animate([{ opacity: 1 }, { opacity: 0 }], FADE));
  }, DAY_STAYS);
}
function hideDay(pane) {
  clearTimeout(pane.dayTimer);
  for (const a of pane.dayFade ?? []) a.cancel();
  pane.dayFade = null;
  pane.$("messages").classList.remove("dated");
}
const lastRow = (ol) => [...ol.children].findLast((li) => li.dataset.id)?.dataset.id;
const renderLists = () => { for (const pane of panes) renderMessages(pane); };
function renderMessages(pane = S) {
  const ol = pane.$("messages"), rows = [];
  // Go down with a new message, or with one that grows while you are right at
  // the bottom. Everywhere else what you read stays where it is. A picture may
  // just have got its height, and `grown` not be told yet: still at the bottom.
  const near = nearBottom(pane), atBottom = ol.scrollHeight - ol.scrollTop - ol.clientHeight < 4 || (pane.atEnd && ol.scrollTop >= pane.endTop - 1);
  if (!atBottom) settle(pane);
  const seen = atBottom ? [] : rowsInView(ol), newest = lastRow(ol);
  const end = near && pane.arriving.size ? [...ol.children].findLast((li) => li.dataset.id) : null, was = end?.getBoundingClientRect().top;
  // Only bots coming and going so far: still say how to start.
  const all = pane.at ? pane.messages : [...pane.messages, ...S.outbox.filter((o) => keyOf(o.channel_id, o.thread) === placeOf(pane)).map(outMessage)];
  const here = pane.shown === pane.channelId, empty = here && !pane.thread && all.every((m) => m.sender_kind === "system") ? welcome(emptyView(pane), pane) : null;
  let last = null, above = null; // above: the last message that is no notice
  for (const m of all) {
    if (!last || dayOf(last.created_at) !== dayOf(m.created_at)) {
      if (!empty) rows.push(el("li", { class: "day" }, dayLabel(m.created_at)));
      last = null;
    }
    if (m.id === pane.unread.id && !empty) { rows.push(el("li", { class: "day unread" }, t("unread.line"))); last = null; }
    if (m.sender_kind === "system") { rows.push(noticeView(m)); last = m; continue; }
    const agent = m.sender_agent_id ? S.agents.find((a) => a.id === m.sender_agent_id) : null;
    const gone = !agent && m.sender_agent_id ? S.goneAgents.find((a) => a.id === m.sender_agent_id) : null;
    const me = m.sender_kind === "human" && m.sender_user_id === S.session.user.id;
    // The same sender again within five minutes: no second name, and the face only
    // comes out when you scroll down beside it (see .msg.cont::before in style.css).
    const cont = last && last.sender_kind === m.sender_kind && last.sender_user_id === m.sender_user_id && last.sender_agent_id === m.sender_agent_id
      && new Date(m.created_at) - new Date(last.created_at) < 300000;
    last = m;
    const talk = m.body && !CARDS.includes(m.type), quote = quoteView(m, above, pane), point = pointView(m, pane), { eyes, chain, agents: told } = chainFor(m, pane) ?? {};
    const opens = talk && !m.out && mayThread(pane) && (!isArchived(pane.channelId) || pane.threads.has(m.id)); // where a button for it is too
    const li = el("li", { class: `msg ${m.sender_kind}${opens ? " opens" : ""}${me ? " me" : ""}${cont ? " cont" : ""}${talk ? " talk" : ""}${quote ? " quoted" : ""}${m.id === pane.found ? " found" : ""}${m.id === pane.thread ? " root" : ""}${!pane.thread && m.id === threadPane()?.thread ? " open" : ""}${m.out ? ` out ${m.out.state}` : ""}`, "data-id": m.id, tabindex: m.id === pane.found && "-1", "aria-current": !pane.thread && m.id === threadPane()?.thread && "true" },
      me ? null : el("span", { class: "avatar" }, cont && !talk ? null : m.sender_kind === "human" ? el("span", { class: "person", "aria-hidden": "true" }, personLetter(m.sender_user_id)) : agent ? faceButton(agent) : face(gone?.display_name, { cls: "", online: false, still: true })),
      el("div", { class: "msg-head" },
        agent ? pressBot(agent, "name-btn", el("span", { class: "who" }, agent.display_name), " ", el("span", { class: "at" }, `@${agent.handle}`))
          : el("span", { class: "who" }, m.sender_kind === "human" ? personName(m.sender_user_id) : gone ? t("bot.gone", { name: gone.display_name }) : "bot"),
        el("span", { class: "when", title: fmtTime(m.created_at) }, hhmm(m.created_at) + (m.hop > 1 ? t("msg.hop", { n: m.hop }) : "")),
        m.out ? el("span", { class: "out-now" }, outNow(m.out)) : me ? el("span", { class: "acts" }, shareButton(m, pane), reactButton(m, pane), replyButton(m, pane), moreOnMessage(m, pane)) : null),
      quote,
      CARDS.includes(m.type) ? cardView(m, pane) : m.share && S.secret ? S.secret.shareView(m) : talk ? textView(m, pane) : null, point,
      m.closed ? el("div", { class: "closed" }, icon("lock"), closedText(m)) : null,
      m.marks?.length ? m.marks.map((k) => el("div", { class: "closed warn" }, t(`e2e.mark.${k}`))) : null,
      m.type === "text" && notUsed(m, pane) ? el("div", {}, pill(notUsedPill())) : null,
      m.attachments?.length ? el("div", { class: "attachments" }, m.attachments.map((a, i, all) => attachmentView(a, i, all, pane))) : null,
      threadRow(m, pane), m.out ? outFiles(m.out) : null, m.out?.state === "failed" ? outFailed(m.out, pane) :
      me ? el("div", { class: "acts" }, reactionChips(m, eyes, told, pane)) : el("div", { class: "acts" }, reactionChips(m, eyes, told, pane), replyButton(m, pane), reactButton(m, pane), shareButton(m, pane), moreOnMessage(m, pane)),
      eyes?.all, chain);
    above = m;
    rows.push(li);
    if (m.id === pane.thread && pane.total) { rows.push(el("li", { class: "thread-count" }, threadCount(pane))); last = { created_at: m.created_at }; } // who comes next is named again
  }
  if (empty) rows.push(empty);
  if (here && pane.rootGone) rows.unshift(el("li", { class: "empty" }, el("p", {}, t("thread.gone"))));
  if (!here) rows.splice(rows.findIndex((li) => li.dataset.id === pane.thread) + 1, 0, pane.stale ? unreadView(pane) : waitView(pane)); // what I just wrote stands under it
  if (pane.waitSaid && (here || pane.stale)) { pane.waitSaid = false; pane.$("arrived").textContent = ""; }
  const busy = typingRow(pane);
  if (busy) rows.push(busy);
  // A reason being typed stays in hand, with what is selected, when its row is drawn anew.
  const on = ol.contains(document.activeElement) ? document.activeElement : null;
  const typing = on?.dataset.why ? on : null;
  const picked = typing && [typing.selectionStart, typing.selectionEnd, typing.selectionDirection];
  const onPoint = on?.closest(".point, .point-btn")?.closest("li").dataset.id;
  // So does the line or the emoji under a message that the keyboard is on.
  const held = on?.closest(":is(.chain summary, .chain [data-key], .eyes-open, [data-emoji])"), heldOf = held?.closest("li").dataset.id;
  // And the buttons that answer a message, mark it or show all of it: a mouse or the keyboard on them is all that keeps them in sight.
  const act = on?.closest(".reply-btn, .share-btn, .react-btn, .more-btn, .thread-row, .fold-btn"), actOf = act?.closest("li").dataset.id;
  const onRow = document.activeElement?.parentNode === ol && document.activeElement.dataset.id; // the message that was gone to
  const retry = pane.retried || !!on?.closest(".empty button");
  bareSwipe(pane); putRows(ol, rows); keepSwipe(pane); // bare, or its row would not be the same
  queueMicrotask(() => oneDay(pane)); // once it is scrolled to its place, and before it is seen
  if (onRow && document.activeElement?.parentNode !== ol) [...ol.children].find((li) => li.dataset.id === onRow)?.focus({ preventScroll: true });
  if (here || pane.stale) pane.retried = false;
  if (retry && !here && pane.stale && document.activeElement === document.body) ol.querySelector(".empty button")?.focus({ preventScroll: true });
  if (held && !held.isConnected) {
    const li = [...ol.children].find((x) => x.dataset.id === heldOf), key = held.closest("[data-key]")?.dataset.key, emoji = held.matches(".eyes-open") ? EYES : held.dataset.emoji;
    // Gone, as 👀 and the line for several are once all have answered: what shows how the bots are doing, or another
    // emoji. An arrow that is gone leaves the emoji it was at.
    const at = (key && li?.querySelector(`[data-key="${key}"]`)) || [...li?.querySelectorAll("[data-emoji]:enabled") ?? []].find((n) => n.dataset.emoji === emoji)
      || li?.querySelector("[data-key]") || li?.querySelector("[data-emoji]:enabled, .react-btn");
    let on = at;
    for (let n = at; n; n = n.parentElement?.closest("details:not([open])")) on = n; // put away in one that is closed: that one
    (on?.querySelector("summary") ?? on)?.focus({ preventScroll: true });
  }
  if (act && !act.isConnected) [...ol.children].find((li) => li.dataset.id === actOf)?.querySelector(`.${act.className}`)?.focus({ preventScroll: true });
  // The button gives way to what came of it, and the keyboard goes on from there.
  if (onPoint && !document.activeElement?.closest?.(".point, .point-btn")) {
    const point = [...ol.children].find((li) => li.dataset.id === onPoint)?.querySelector(".point, .point-btn");
    (point?.querySelector("button") ?? point)?.focus({ preventScroll: true });
  }
  if (typing && document.activeElement !== typing) {
    const box = ol.querySelector(`[data-why="${typing.dataset.why}"]`);
    box?.focus({ preventScroll: true }); box?.setSelectionRange(...picked);
  }
  pane.$("old-note").hidden = !pane.at;
  if (pane.at) pane.$("to-latest").hidden = false;
  if (toUnread(pane)) {
    pane.first = false;
    if (pane.atEnd && pane.arriving.size) moveIn(ol, end?.dataset.id, was, pane); else pane.arriving.clear();
    return;
  }
  if (pane.first || atBottom || (near && lastRow(ol) !== newest)) {
    toBottom(pane.first || pane.opening || undefined, pane); pane.first &&= !here;
    if (pane.arriving.size) moveIn(ol, end?.dataset.id, was, pane);
    return;
  }
  // Someone reads further up: only the button that leads down shows it.
  if (pane.arriving.size) { pane.arriving.clear(); if (!calm()) pane.$("to-latest").animate?.([{ transform: "none" }, { transform: "translateY(-5px)", offset: .35 }, { transform: "none" }], { duration: 300, easing: "ease-out" }); }
  for (const [id, top] of seen) {
    const li = [...ol.children].find((x) => x.dataset.id === id);
    if (!li) continue; // gone: hold on to the next one
    const moved = li.getBoundingClientRect().top - top;
    if (moved) scrollOn(ol, moved);
    return;
  }
}
// ---------------------------------------------------------------------------
// one thread: beside the channel, or over the whole page (layout)
// ---------------------------------------------------------------------------
// Its list and its box are a copy of those of the channel, made before anything is in them.
const threadPane = () => [...panes].find((p) => p.thread);
const secondTalk = $("talk").cloneNode(true);
for (const id of ["e2e-note", "push-note", "guide", "passkey-tip", "locked-tip"]) secondTalk.querySelector(`#${id}`).remove();
for (const n of [secondTalk, ...secondTalk.querySelectorAll("[id]")]) { n.dataset.part = n.id; n.id = `second-${n.id}`; }
for (const n of secondTalk.querySelectorAll("[aria-controls]")) n.setAttribute("aria-controls", `second-${n.getAttribute("aria-controls")}`);
{ const box = secondTalk.querySelector('[data-part="body"]'); for (const x of ["label", "placeholder"]) box.setAttribute(`data-i18n-${x}`, "thread.body"); }
// What a link or a notification names opens after some reading. What they do themselves meanwhile counts more: writing,
// another place for the keyboard, a thread opened or closed, a window or the side bar of a phone. Gives a question: is it
// all as it was at this moment?
let stirred = 0; // how often something was typed, or a thread opened or closed
document.addEventListener("input", () => { stirred++; }, { capture: true });
function asItWas() {
  const now = () => { const at = document.activeElement; return [stirred, goTo.turn, work.open, [...document.querySelectorAll("dialog[open]")].map((d) => d.id).join(), at?.matches("input, textarea") ? at : null, $("body").value, S.replyTo, S.files.length, layout.drawer]; };
  const was = now();
  return () => { const is = now(); return is.every((x, i) => x === was[i] || (i === 4 && !x)); }; // out of a box is no harm
}
// Opens it, or stays with it when it is open. Undefined: there are none here.
// slide: they pressed for it, so a new panel comes in from the side.
function showThread(id, { focus = true, slide = false } = {}) {
  const ch = S.channelId;
  if (!threadsHere(ch)) { setAddress(ch); return; }
  awaited = null;
  leaveWork(); shutViewer(); closeEmoji(); closeMsgMenu(); closeMenu();
  let pane = threadPane();
  if (pane?.thread !== id) {
    const had = !!pane;
    keepPlace(() => {
      if (pane) closePane(pane, true);
      const root = secondTalk.cloneNode(true);
      word(root); $("thread").append(root);
      pane = addPane(root);
      Object.assign(pane, { channelId: ch, thread: id, members: S.members, deliveries: S.deliveries, assignments: S.assignments,
        messages: S.messages.filter((m) => m.id === id), quoted: new Map([...S.quoted, ...S.messages.map((m) => [m.id, m])]), log: S.log, reactions: S.reactions }); // what the channel knows of it shows at once
      $("thread").hidden = false; syncLayout();
    });
    stepIntoThread(id);
    startWait(SOON, pane); bringBack(pane);
    redraw(); S.push?.looks();
    if (slide && !had && !calm()) $("thread").animate?.([{ opacity: .4, transform: "translateX(24px)" }, { opacity: 1, transform: "none" }], { duration: 180, easing: OUT });
  }
  if (focus) (touch ? $("thread-title") : pane.$("body")).focus({ preventScroll: true });
  return pane;
}
// The thread of a link, or a notification (then without id), while the channel can't be read or it is not known yet whether
// there are threads (the first answer was an error): it stays in the address, and the next read that tells goes on with it.
// As { ch, id, same }.
let awaited = null;
const againSoon = () => { S.refreshedAt = Math.min(S.refreshedAt, Date.now() - 45000); }; // tick() asks again in 15 seconds, not in a minute
function openAwaited() {
  if (!awaited || S.shown !== awaited.ch) return;
  const { ch, id, same } = awaited;
  if (id) openThread(id, same); else goToNews(ch, same);
}
// True: not now. It waits for the next read, or they did something since it was asked for. A thread they press themselves
// (without same) opens also in a channel that could not be read again. failed: what was asked for it just now.
function holdOff(id, same, failed = false) {
  const ch = S.channelId;
  awaited = null;
  if (same && !same()) { setAddress(ch); return true; }
  if (S.threadsOn === false || isLocked(ch) || (S.threadsOn && !failed && !(same && S.stale))) return false;
  awaited = { ch, id, same: same ?? asItWas() }; setAddress(ch);
  againSoon(); // each time: a full read has just set the clock to a minute again
  return true;
}
// A channel they choose themselves, also the one that is open: then no thread is waited for.
function chooseChannel(id) {
  stirred++;
  if (awaited) { awaited = null; setAddress(S.channelId); }
  return openChannel(id);
}
// same: asItWas() from when it was asked for, if that was not just now. linked: a link named it, they did not press on it here.
async function openThread(id, same = null, linked = !!same) {
  if (holdOff(id, same)) return;
  const pane = showThread(id, { slide: !linked });
  if (!pane) { if (linked) toast(t("link.missing.thread"), 6000); return; }
  pane.linked = linked;
  if (pane.at) return toLatest(pane);
  try { await readThread(pane); } catch (e) { console.error(e); S.refreshedAt = Date.now() - 45000; } // it says so, and tick() reads it again
  redraw(); ensureUrls();
}
// Closed by the person: the keyboard goes back to what it was opened from.
function closeThread() {
  const pane = threadPane(), id = pane?.thread;
  if (!pane) return;
  closePane(pane); redraw();
  const li = [...$("messages").children].find((x) => x.dataset.id === id);
  (li?.querySelector(".thread-row") ?? li?.querySelector(".more-btn") ?? $(touch || $("composer").hidden ? "channel-gear" : "body")).focus({ preventScroll: true });
}
// Closed by something else: the keyboard goes back only if it was in there.
function leaveThread(pane) {
  if ($("thread").contains(document.activeElement)) closeThread(); else { closePane(pane); redraw(); }
}
// Under a message of the channel: who answered, how many, and what is new to this person.
function threadRow(m, pane) {
  const x = !pane.thread && !m.out && threadsHere(pane.channelId) && pane.threads.get(m.id);
  if (!x) return null;
  const seen = seenTo.get(keyOf(pane.channelId, m.id)), fresh = seen && x.last_at <= seen.created_at ? 0 : x.unread;
  const faces = (x.people ?? []).slice(0, 3).reverse().map((p) => {
    const a = p.agent_id && [...S.agents, ...S.goneAgents].find((a) => a.id === p.agent_id);
    return p.agent_id ? face(a?.handle, { cls: "", online: true, still: true }) : el("span", { class: "person" }, personLetter(p.user_id));
  });
  const says = [t("thread.replies", { n: x.replies }), fresh > 0 && t("thread.new", { n: fresh }), t("thread.last", { time: dayTime(x.last_at) })];
  return el("button", { type: "button", class: "thread-row", "aria-label": t("thread.row", { what: says.filter(Boolean).join(", ") }), "aria-expanded": String(threadPane()?.thread === m.id), "aria-controls": "thread", onclick: () => openThread(m.id) },
    el("span", { class: "thread-faces" }, faces), el("b", {}, says[0]), fresh > 0 && el("span", { class: "new" }, says[1]), el("span", { class: "last" }, says[2]), icon("next"));
}
function threadCount(pane) {
  const shown = pane.messages.filter((m) => m.id !== pane.thread && isAnswer(m)).length;
  return shown < pane.total ? t(pane.at ? "thread.part" : "thread.some", { n: pane.total, shown }) : t("thread.replies", { n: pane.total });
}
// An open thread has one step in the history, so that Back closes it and stays in the channel, and its address has the
// thread, so that a page loaded again opens it. The step under it has only the channel. A file or the settings add theirs
// on top of it; while one of those is still going, popstate goes on with this one.
let threadLeaving = false; // our step is being taken out
function stepIntoThread(id, now = false) {
  if (threadLeaving || history.state?.viewer || history.state?.room || (stepLeaving && !now)) return;
  if (!history.state?.thread) { setAddress(S.channelId, null); history.pushState({ thread: id }, ""); }
  else history.replaceState({ ...history.state, thread: id }, "");
  setAddress(S.channelId, id);
}
function stepOutOfThread() {
  if (!history.state?.thread) { setAddress(S.channelId); return; }
  if (threadLeaving) return;
  threadLeaving = true;
  if (!history.state.viewer && !history.state.room && !stepLeaving) history.back();
}
function threadPopped() {
  const pane = threadPane(), here = history.state?.thread, free = !history.state?.viewer && !history.state?.room;
  if (threadLeaving) {
    if (!free) return;
    if (here) { history.back(); return; }
    threadLeaving = false;
    if (S.session) setAddress(S.channelId, null);
    if (pane) stepIntoThread(pane.thread, true); // another one was opened meanwhile
  } else if (pane && free && here !== pane.thread) {
    if (stepLeaving || roomLeaving) stepIntoThread(pane.thread, true); // that one was on top, or in the way
    else if (!here && ["", `#c=${S.channelId}`].includes(location.hash)) leaveThread(pane); // Back; another address is a link, for hashchange
  }
}
// Of these messages, the ones the server notifies this person of.
async function callsMe(said) {
  if (!said.length) return [];
  const me = S.session.user.id, roots = [...new Set(said.map((m) => m.thread_root_id).filter(Boolean))], asks = said.filter((m) => m.type === "approval_request").map((m) => m.id);
  const [own, wrote, quoted, approvals, admin] = await Promise.all([
    sb.from("messages").select("id").in("id", roots).eq("sender_user_id", me).then(must),
    sb.from("messages").select("thread_root_id").in("thread_root_id", roots).eq("sender_user_id", me).neq("type", "status").limit(1000).then(must),
    readQuoted(said), readApprovals(asks), asks.length > 0 && mayDecide()]);
  const ours = new Set([...own.map((m) => m.id), ...wrote.map((m) => m.thread_root_id)]), known = { quoted, approvals, admin };
  return said.filter((m) => notified(m, said, known) || (ours.has(m.thread_root_id) && !["status", "approval_request"].includes(m.type) && !m.meta?.event));
}
// A notification says which channel it is from, not which message. The latest answer in a thread that calls this person
// and is not read yet, unless something newer in the channel does: then a thread that lies over the channel is closed. It
// stays when the news was in it, which may have been read the moment the page was seen again.
async function goToNews(id, same = asItWas()) {
  if (S.channelId !== id || holdOff(null, same)) return;
  setAddress(id); // it may have waited there
  if (!threadsHere(id)) return;
  const turn = openChannel.turn, mine = (m) => m.sender_kind === "human" && m.sender_user_id === S.session?.user.id;
  const latest = (which) => which(sb.from("messages").select(MESSAGE).eq("channel_id", id)).order("created_at", { ascending: false }).limit(50).then(must);
  try {
    const [answers, own] = await Promise.all([latest((q) => q.not("thread_root_id", "is", null)), latest((q) => q.is("thread_root_id", null))]);
    const theirs = [...answers, ...own].filter((m) => m.sender_kind !== "system" && !mine(m)), roots = [...new Set(theirs.map((m) => m.thread_root_id).filter(Boolean))];
    const about = roots.length ? await readThreads(id, roots) : null;
    const calls = await callsMe(theirs.filter((m) => !m.thread_root_id || about?.has(m.thread_root_id)));
    if (turn !== openChannel.turn || !S.session || !same()) return;
    const there = calls.find((m) => !m.thread_root_id), m = calls.find((m) => m.thread_root_id && !(m.created_at <= about.get(m.thread_root_id).seen_at));
    if (m && !(there && later(there, m))) { await goTo(m); return; }
    const over = threadOver() && threadPane(), seen = seenTo.get(id), last = over && calls.find((m) => m.thread_root_id === over.thread);
    if (over && there && !(seen && !later(there, seen)) && !(last && later(last, there))) { closePane(over); redraw(); }
  } catch (e) { console.error(e); if (S.session && turn === openChannel.turn) holdOff(null, same, true); } // the channel is open: the row there shows what is new
}

// ---------------------------------------------------------------------------
// files: what they are, cards in messages, tiles in the composer, the viewer
// ---------------------------------------------------------------------------
// What can't be seen in a name or turns the writing direction, and what doesn't count at its end: as in private.attachment_ext.
const plainName = (name) => String(name).replace(/[\u0001-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu, "");
const extOf = (name) => /\.([^.]+)$/.exec(plainName(name).replace(/[. \u00a0\u1680\u2000-\u200a\u202f\u205f\u2800\u3000]+$/, ""))?.[1].toLowerCase() ?? "";
const isProgramFile = (f) => BLOCKED_EXT.has(extOf(f.name)) || BLOCKED_TYPE.has(f.type.split(";")[0].trim().toLowerCase());
function storedType(f) {
  const ext = extOf(f.name), type = SAME_TYPE[f.type] ?? f.type;
  if (/^(image|video|audio)\//.test(type) && ATTACH_LIMIT[type]) return type;
  if (type === "application/pdf" || ext === "pdf") return "application/pdf";
  if (/^text\/|\+(xml|json)$|^application\/(json|xml|(x-)?javascript|(x-)?yaml|toml|sql|x-sh)$/.test(type)) return "text/plain";
  return (Object.hasOwn(MEDIA_EXT, ext) && MEDIA_EXT[ext]) || (TEXT_EXT.has(ext) ? "text/plain" : "application/octet-stream");
}
// How a file is shown: image, video, audio, pdf, office, text, file (download
// only), or null for a type the hub doesn't store.
function kindOf(mime, name) {
  if (!ATTACH_LIMIT[mime]) return null;
  if (mime === "application/octet-stream") return OFFICE_EXT.has(extOf(name)) ? "office" : "file";
  return { "application/pdf": "pdf", "text/plain": "text" }[mime] ?? mime.split("/")[0];
}
// A coloured square with the file's extension.
const fileIcon = (name, kind, cls = "") => el("span", { class: `file-icon ${kind}${cls}`, "aria-hidden": "true" }, extOf(name).slice(0, 4).toUpperCase() || t(`kind.${["image", "video", "audio", "pdf"].includes(kind) ? kind : "file"}`));
const PLAYABLE = ["image", "video", "audio"]; // by the browser itself, if it knows the format
// Browsers that can say so up front save downloading a HEIC photo for nothing.
let noHeic = false;
globalThis.ImageDecoder?.isTypeSupported?.("image/heic").then((ok) => { noHeic = !ok; }, () => {});
// A video whose picture can't be decoded still "plays", as sound on black.
const noPicture = (v) => v.videoWidth === 0;
const mb = (n) => n >= 1 << 20 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
// Storage and the hub answer this address with Content-Disposition: attachment, so the
// browser saves the file instead of opening it.
const downloadUrl = (url, name) => `${url}&download=${encodeURIComponent(name)}`;
// files.js, once the hub says that the page gets encrypted files from R2 itself. Null: they come through the hub.
let opener = null;
const opensHere = (a, link) => !!opener?.works() && !S.viaHub.has(a.path) && link.startsWith(HUB_FILES);
const signedUrl = (u) => [SIGNED_PREFIX, HUB_FILES].some((x) => u?.url?.startsWith(x)) ? u.url : null;

// One attachment: an image (opens in the viewer), a video or audio player, a card
// with preview and download, or a name chip while its link is on the way. A picture or
// recording this browser can't show becomes a card with the reason. Built with
// DOM APIs only; only types the hub stores, and only links signed by this
// project's Storage, are used.
function attachmentView(a, _i, all, pane = S) {
  const kind = kindOf(a.mime, a.name);
  const u = S.urls.get(a.path);
  const href = signedUrl(u);
  if (!kind || !href) {
    const label = !kind ? t("file.unsupported", { name: a.name }) : u?.failed ? t("file.failed", { name: a.name }) : a.name;
    return el("span", { class: "file-chip muted", title: a.name }, label);
  }
  if (!PLAYABLE.includes(kind)) return fileCard(a, kind, href, undefined, pane);
  if (a.mime === "image/heic" && noHeic) return fileCard(a, kind, href, true, pane);
  if (S.broken.has(a.path)) return fileCard(a, kind, href, true, pane);
  let node = pane.media.get(a.path);
  if (!node) {
    const giveUp = () => { pane.media.delete(a.path); S.broken.add(a.path); renderLists(); };
    // A link that stopped working (expired) is signed again once; failing with
    // a new link too means the browser can't show the file.
    const onerror = () => {
      if (pane.media.get(a.path) !== node) return; // drawn anew since, or its list is closed
      S.viaHub.add(a.path); // what doesn't work from R2 comes through the hub
      const n = (S.mediaErrors.get(a.path) ?? 0) + 1;
      S.mediaErrors.set(a.path, n);
      if (n >= 2) { giveUp(); return; }
      for (const p of panes) p.media.delete(a.path); // all of them had that link
      S.urls.delete(a.path);
      renderLists();
      ensureUrls();
    };
    const works = () => S.mediaErrors.delete(a.path);
    const here = opensHere(a, href), src = here ? null : href;
    const onloadedmetadata = () => { if (kind === "video" && noPicture(node)) giveUp(); else works(); };
    node = kind === "image"
      ? el("button", { type: "button", class: "photo", title: a.name, "data-file": a.path, onclick: () => openPhoto(a, all, pane) },
          el("img", { src, alt: a.name, loading: "lazy", onload: works, onerror }))
      : el(kind, { src, controls: true, preload: "metadata", playsinline: kind === "video", title: a.name, onerror, onloadedmetadata });
    if (here && kind === "image") whenNear(node, async () => {
      try { node.firstChild.src = await opener.picture(a.path, await freshUrl(a)); } catch (e) { console.warn(e); onerror(); }
    });
    else if (here) opener.playable(() => freshUrl(a)).then((at) => { node.src = at ?? href; });
    pane.media.set(a.path, node); pane.grown?.observe(node);
  }
  if (kind === "image") node.setAttribute("aria-label", t("file.enlarge", { name: a.name })); // kept across a change of language
  const here = node.isConnected ? standIn(node) : node;
  return kind === "audio" ? el("div", { class: "audio-card" }, fileCard(a, kind, href, undefined, pane), here) : here;
}
// Runs `show` once the node is on the page and not far from what is seen, as loading="lazy" does for an address.
const near = globalThis.IntersectionObserver && new IntersectionObserver((seen) => {
  for (const { isIntersecting, target } of seen) if (isIntersecting) { near.unobserve(target); near.shows.get(target)?.(); near.shows.delete(target); }
}, { rootMargin: "1200px" });
if (near) near.shows = new WeakMap();
function whenNear(node, show) { if (near) { near.shows.set(node, show); near.observe(node); } else show(); }
// The link leads to the hub. Where the page opens files itself, a plain press gets the file from R2 and saves it under its
// name. Not in the app on an iPhone's home screen: it has no downloads of its own, and shows what the link leads to.
async function saveHere(e, a) {
  const u = signedUrl(S.urls.get(a.path));
  if (!u || !opensHere(a, u) || e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey || document.body.classList.contains("ios-app")) return;
  e.preventDefault();
  if (S.saving.has(a.path)) return;
  const said = () => { renderLists(); if (opened?.att?.path === a.path) $("viewer-download").textContent = saveText(a); };
  S.saving.add(a.path); said();
  const file = await freshUrl(a).then((url) => opener.fileBlob(url)).catch(async (err) => {
    console.warn(err); S.viaHub.add(a.path);
    const r = await fetch(await freshUrl(a, true), { referrerPolicy: "no-referrer" });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.blob();
  }).catch((err) => { console.error(err); return null; });
  S.saving.delete(a.path); said();
  if (!file) return toast(t("file.failed", { name: a.name }));
  const href = URL.createObjectURL(file);
  el("a", { href, download: a.name }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60000);
}
const saveText = (a) => t(S.saving.has(a.path) ? "file.saving" : "file.download");
// `broken`: this browser can't show the file, though it is a picture or a recording.
function fileCard(a, kind, href, broken = false, pane = S) {
  const canView = ["pdf", "office", "text"].includes(kind);
  const info = [extOf(a.name).slice(0, 8).toUpperCase(), mb(a.size),
    broken ? t(`file.cannot.${kind}`) : canView ? t("file.preview") : kind === "file" ? t("file.nopreview") : ""].filter(Boolean).join(" · ");
  const inside = [fileIcon(a.name, kind),
    el("span", { class: "file-text" }, el("span", { class: "file-name" }, a.name), el("span", { class: "muted small" }, info))];
  return el("div", { class: "file-card", title: a.name },
    canView
      ? el("button", { type: "button", class: "file-main", "data-file": a.path, onclick: () => openViewer({ name: a.name, size: a.size, kind, att: a, pane }) }, inside)
      : el("div", { class: "file-main" }, inside),
    el("a", { class: "file-dl", href: downloadUrl(href, a.name), target: "_blank", rel: "noopener noreferrer", "aria-label": t("file.download.label", { name: a.name }), "aria-busy": S.saving.has(a.path) && "true", onclick: (e) => saveHere(e, a) }, saveText(a)));
}

// The viewer, for a file on a message (att) or one picked in the composer (file):
// beside the conversation when both fit, else over everything (see the layout part
// further down). File content never becomes part of this page: text goes in as
// text, and PDF and Office files are drawn in a sandboxed frame without an origin.
let viewing = 0, frameView = null;
let stepLeaving = false; // our history step is being taken out, which takes the browser a moment
let opened = null; // the file in it, the pane it was opened from, and full: over everything although it fits beside
const isPhoto = (kind, mime) => kind === "image" && !(mime === "image/heic" && noHeic);
// Images of one message, or picked for one, open as a set to go through.
const openPhoto = (a, all, pane = S) => {
  const set = all.filter((x) => isPhoto(kindOf(x.mime, x.name), x.mime) && !S.broken.has(x.path)).map((x) => ({ name: x.name, size: x.size, kind: "image", att: x }));
  openViewer({ ...set.find((x) => x.att === a), set, pane });
};
async function openViewer({ name, size, kind, att, file, set = [], pane }) {
  const id = ++viewing;
  const photo = kind === "image";
  const v = $("viewer"), focused = document.activeElement, inside = v.contains(focused);
  const at = set.findIndex((x) => (att ? x.att === att : x.file === file));
  const box = $("viewer-body"), dl = $("viewer-download");
  const note = (text) => box.replaceChildren(el("p", { class: "center-note" }, text));
  $("viewer-name").textContent = name;
  $("viewer-size").textContent = [set.length > 1 ? `${at + 1} / ${set.length}` : "", mb(size)].filter(Boolean).join(" · ");
  dl.hidden = true;
  dl.onclick = att ? (e) => saveHere(e, att) : null;
  dl.textContent = att ? saveText(att) : t("file.download");
  note(t("loading"));
  opened = { att, file, pane, photo, full: v.open && opened.full };
  placeViewer();
  addViewerStep();
  if (!inside) $("viewer-close").focus(); // also when another file was still open there
  try {
    if (photo) {
      const turned = focused?.classList?.contains("turn") && (focused.classList.contains("next") ? "next" : "back"); // keep the focus on the arrows
      const go = (d) => { const next = set[at + d]; if (next) openViewer({ ...next, set, pane }); return !!next; };
      const show = async (again) => {
        const link = att && await freshUrl(att, again);
        const src = !att ? thumbUrl(file) : again || !opensHere(att, link) ? link : await opener.picture(att.path, link).catch((e) => { console.warn(e); return link; });
        if (id !== viewing) return;
        if (att) { dl.href = downloadUrl(link, name); dl.hidden = false; }
        const img = el("img", { src, alt: name, draggable: "false", onerror: () => {
          if (id !== viewing) return;
          if (att && !again) show(true).catch(() => { if (id === viewing) note(t("viewer.image.failed")); });
          else note(t(att ? "file.cannot.image" : "viewer.cannot"));
        } });
        const arrow = (d, label, icon) => set[at + d] && el("button", { type: "button", class: `icon-btn turn ${icon}`, "aria-label": t(label), title: t(label), "data-i18n-label": label, "data-i18n-title": label, onclick: () => go(d) }, el("span", { class: `i i-${icon}` }));
        const stage = el("div", { class: "stage" }, img);
        box.replaceChildren(...[stage, arrow(-1, "viewer.prev", "back"), arrow(1, "viewer.next", "next")].filter(Boolean));
        if (turned) (box.querySelector(`.turn.${turned}`) ?? box.querySelector(".turn"))?.focus?.();
        zoomable(stage, img, go);
      };
      await show(false);
      return;
    }
    let source = file;
    if (att) {
      const url = await freshUrl(att);
      if (id !== viewing) return;
      dl.href = downloadUrl(url, name);
      dl.hidden = false;
      source = opensHere(att, url) ? await opener.fileBlob(url, kind === "text" ? TEXT_PREVIEW : undefined).catch((e) => { console.warn(e); return null; }) : null;
      source ??= await fetch(url, { referrerPolicy: "no-referrer" });
      if (source.ok === false) throw new Error(`HTTP ${source.status}`);
    }
    if (PLAYABLE.includes(kind)) { // a picked file; those on messages show in the message
      const onerror = () => { if (id === viewing) note(t("viewer.cannot")); };
      const onloadedmetadata = (e) => { if (kind === "video" && noPicture(e.target)) onerror(); };
      const src = thumbUrl(file);
      box.replaceChildren(el(kind, { src, controls: true, playsinline: kind === "video", onerror, onloadedmetadata }));
    }
    else if (kind === "text") {
      const { bytes, cut } = await firstBytes(source, TEXT_PREVIEW);
      if (id !== viewing) return;
      const text = decodeText(bytes, cut);
      if (text === null) { note(t("viewer.nottext")); return; }
      box.replaceChildren(...(cut ? [el("p", { class: "notice" }, t("viewer.cut", { size: mb(TEXT_PREVIEW) }))] : []), el("pre", {}, text));
    } else {
      const bytes = await source.arrayBuffer();
      if (id === viewing) showInFrame(box, kind, bytes);
    }
  } catch (e) {
    console.error(e);
    if (id === viewing) note(t(att ? "viewer.failed" : "viewer.unreadable"));
  }
}
// One step in the history while the viewer is open, so the phone's back button
// closes it. The browser's forward button can lead back to an old one: use that.
function addViewerStep() {
  if (history.state?.viewer) return;
  history.replaceState({ ...history.state, under: true }, ""); // as in keepSteps()
  history.pushState({ ...(history.state?.thread && { thread: history.state.thread }), viewer: true }, "");
}
function shutViewer() {
  const v = $("viewer");
  if (v.open) keepPlace(() => { v.close(); syncLayout(); });
}
function closeViewer() { // also stops a video, the frame and a download on its way
  if ($("viewer").open) return; // it only moved (see placeViewer), or was opened again before the browser told us
  // Back to the card of this file: the browser only knows the first one that was
  // opened, and new messages draw the cards again.
  const at = document.activeElement;
  if (opened?.att && (!at || at === document.body || at.dataset?.file)) {
    [...opened.pane.$("messages").querySelectorAll("[data-file]")].find((n) => n.dataset.file === opened.att.path)?.focus({ preventScroll: true });
  }
  opened = null;
  viewing++;
  clearTimeout(frameView?.slow);
  frameView = null;
  $("viewer-body").replaceChildren();
  if (history.state?.viewer && !stepLeaving) { stepLeaving = true; history.back(); } // closed some other way: take its step out again
}
// Pinch, double tap, wheel or click to zoom in and out; drag to look around, or
// sideways to the next image when not zoomed in. A tap beside the image closes it
// when it is over everything.
const MAX_ZOOM = 6;
function zoomable(stage, img, go) {
  const on = new Map(); // the fingers (or mouse button) that are down
  let s = 1, x = 0, y = 0, moved = false, mouse = false, lastTap = 0, start = null;
  const draw = (smooth) => {
    const w = Math.max(0, (img.offsetWidth * s - stage.clientWidth) / 2), h = Math.max(0, (img.offsetHeight * s - stage.clientHeight) / 2);
    if (s > 1) { x = Math.min(w, Math.max(-w, x)); y = Math.min(h, Math.max(-h, y)); }
    img.style.transition = smooth ? "transform .18s ease" : "none";
    img.style.transform = s === 1 && !x ? "" : `translate(${x}px, ${y}px) scale(${s})`;
    stage.classList.toggle("zoomed", s > 1);
  };
  // Zoom, keeping what is under (cx, cy) where it is.
  const zoom = (to, cx, cy, smooth) => {
    const r = stage.getBoundingClientRect(), k = Math.min(MAX_ZOOM, Math.max(1, to)) / s;
    const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
    x = px - (px - x) * k; y = py - (py - y) * k; s *= k;
    if (s < 1.02) { s = 1; x = y = 0; }
    draw(smooth);
  };
  const middle = () => { const p = [...on.values()]; return { x: (p[0].x + p.at(-1).x) / 2, y: (p[0].y + p.at(-1).y) / 2, d: Math.hypot(p[0].x - p.at(-1).x, p[0].y - p.at(-1).y) }; };
  stage.onpointerdown = (e) => {
    if (e.button) return;
    if (!on.size) { moved = false; mouse = e.pointerType === "mouse"; start = { x: e.clientX, y: e.clientY }; } else moved = true;
    on.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  stage.onpointermove = (e) => {
    if (!on.has(e.pointerId)) return;
    if (e.pointerType === "mouse" && !e.buttons) { up(e); return; } // let go outside the window
    const a = middle();
    on.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const b = middle();
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) moved = true;
    if (!moved) return;
    if (on.size > 1) { if (a.d) zoom(s * b.d / a.d, b.x, b.y); if (s > 1) { x += b.x - a.x; y += b.y - a.y; } }
    else if (s > 1) { x += b.x - a.x; y += b.y - a.y; }
    else x = e.clientX - start.x;
    draw();
  };
  const up = (e) => {
    if (!on.delete(e.pointerId) || on.size) return;
    if (s > 1) return;
    const dx = x;
    x = y = 0;
    if (Math.abs(dx) > 60 && e.type === "pointerup" && go(dx < 0 ? 1 : -1)) return;
    draw(true);
  };
  stage.onpointerup = stage.onpointercancel = up;
  stage.onclick = (e) => {
    if (moved) { moved = false; return; }
    if (e.target !== img) { if (!isBeside()) shutViewer(); return; }
    const twice = e.timeStamp - lastTap < 320;
    lastTap = twice ? 0 : e.timeStamp;
    if (mouse || twice) zoom(s > 1 ? 1 : 2.5, e.clientX, e.clientY, true);
  };
  stage.onwheel = (e) => { e.preventDefault(); zoom(s * Math.exp(-e.deltaY / 400), e.clientX, e.clientY); };
  zoomable.key = (key) => {
    if (key === "ArrowRight") go(1);
    else if (key === "ArrowLeft") go(-1);
    else if ("+=-".includes(key)) { const r = stage.getBoundingClientRect(); zoom(s * (key === "-" ? 1 / 1.5 : 1.5), r.left + r.width / 2, r.top + r.height / 2, true); }
  };
}
// `again`: the link looks valid but didn't work, so have it signed anew.
async function freshUrl(a, again) {
  let u = S.urls.get(a.path);
  while (ensureUrls.busy && (again || !signedUrl(u) || u.exp < Date.now())) { await ensureUrls.busy; u = S.urls.get(a.path); }
  if (again || !signedUrl(u) || u.exp < Date.now()) { await ensureUrls(a.path); u = S.urls.get(a.path); }
  if (!signedUrl(u) || u.exp < Date.now()) throw new Error("no download link");
  return u.url;
}
// At most `max` bytes of a File or a fetch Response, without loading the rest.
async function firstBytes(source, max) {
  if (source instanceof Blob) return { bytes: new Uint8Array(await source.slice(0, max).arrayBuffer()), cut: source.size > max };
  const reader = source.body.getReader();
  const parts = [];
  let n = 0;
  while (n <= max) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); n += value.length;
  }
  if (n > max) reader.cancel().catch(() => {});
  const bytes = new Uint8Array(n);
  let at = 0;
  for (const p of parts) { bytes.set(p, at); at += p.length; }
  return { bytes: bytes.subarray(0, max), cut: n > max };
}
// UTF-8 as a rule; text that isn't is often Big5 in Taiwan (Excel's CSV).
function decodeText(bytes, cut) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes.includes(0)) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: cut }); }
  catch (_) { return new TextDecoder("big5").decode(bytes); }
}
// Publishing takes away the oldest version folders, so a page left open through many
// publishes may ask for a file that is not there. Only a 404 says so: without a
// connection the fetch fails, and nothing is claimed.
const gone = (url) => fetch(url, { method: "HEAD", cache: "no-store" }).then((r) => r.status === 404, () => false);
const reloadNote = () => el("span", {}, t("update.stale"), " ", el("button", { type: "button", class: "link-btn", onclick: () => $("update-now").click() }, t("update.now")));
// The codes each frame can answer with; the words are "viewer.<kind>.<code>".
const FRAMES = {
  pdf: { src: new URL("pdf-view.html?v=4", import.meta.url).href, errors: ["password", "invalid"] },
  office: { src: new URL("office-view.html?v=3", import.meta.url).href, errors: ["old", "invalid", "big"] },
};
function showInFrame(box, kind, bytes) {
  const { src } = FRAMES[kind];
  const status = el("p", { class: "center-note" }, t(`viewer.${kind}.loading`));
  // allow-scripts without allow-same-origin: the page runs, but as nobody.
  const frame = el("iframe", { sandbox: "allow-scripts", src, title: t(`viewer.${kind}.title`), referrerpolicy: "no-referrer" });
  const slow = setTimeout(() => { status.textContent = t(`viewer.${kind}.slow`); }, 15000);
  frameView = { frame, kind, bytes, status, slow };
  box.replaceChildren(frame, status);
  gone(src).then((yes) => {
    if (!yes || !status.isConnected) return; // its document did show, or another file is open by now
    clearTimeout(slow);
    box.replaceChildren(el("p", { class: "center-note", role: "status" }, reloadNote()));
  });
}
window.addEventListener("message", (e) => {
  const v = frameView;
  if (!v || e.source !== v.frame.contentWindow || e.data?.botdle !== v.kind) return;
  if (e.data.type === "ready" && v.bytes) {
    v.frame.contentWindow.postMessage({ bytes: v.bytes, lang, text: textFor(`${v.kind}.`) }, "*", [v.bytes]); // "*": a sandboxed frame has no origin to name
    v.bytes = null;
  } else if (e.data.type === "shown" || e.data.type === "error") {
    clearTimeout(v.slow);
    if (e.data.type === "shown") { v.status.remove(); return; }
    v.frame.remove();
    v.status.textContent = t(`viewer.${v.kind}.${FRAMES[v.kind].errors.includes(e.data.code) ? e.data.code : "other"}`);
  }
});

// Ask the hub for download links of the shown messages' files that have none,
// and a new one for `path`.
async function ensureUrls(path) {
  const now = Date.now();
  const missing = (a) => {
    if (a.path === path) return true;
    if (S.media.has(a.path) && !a.mime.startsWith("audio/")) return false; // audio has a download link to keep fresh
    const u = S.urls.get(a.path);
    return !u || u.exp - now < (u.failed ? 0 : 5 * 60 * 1000);
  };
  const need = [...panes].flatMap((p) => p.messages).filter((m) => (m.attachments ?? []).some(missing));
  if (!need.length || ensureUrls.busy) return;
  let done;
  ensureUrls.busy = new Promise((ok) => { done = ok; });
  try {
    const r = await hub("/owner/attachments/urls", { message_ids: need.map((m) => m.id).slice(-200) });
    const exp = now + (r.expires_in ?? 3600) * 1000;
    if (r.direct && R2_FILES) opener ??= await import("./files.js").catch(() => null); // gone after many publishes: through the hub
    for (const m of need) {
      for (const a of m.attachments ?? []) {
        if (r.urls?.[a.path]) S.urls.set(a.path, { url: r.urls[a.path], exp });
        else if (missing(a)) S.urls.set(a.path, { failed: true, exp: now + 60000 });
      }
    }
    renderLists();
  } catch (e) { console.error(e); } finally { ensureUrls.busy = null; done(); }
}
// Object URLs of picked images, videos and audio, for those elements only.
const thumbs = new Map();
function thumbUrl(f) {
  if (!thumbs.has(f)) thumbs.set(f, URL.createObjectURL(f));
  return thumbs.get(f);
}
function sweepThumbs() {
  for (const [f, u] of thumbs) if (![...panes].some((p) => p.files.includes(f)) && !S.outbox.some((o) => o.files.includes(f))) { URL.revokeObjectURL(u); thumbs.delete(f); }
}
function renderFiles(pane = S) {
  sweepThumbs();
  if (opened?.file && opened.pane === pane && !pane.files.includes(opened.file)) shutViewer(); // taken out, or sent
  const box = pane.$("attach-list");
  box.hidden = !pane.files.length;
  if (!pane.files.length) say(pane.$("attach-said"), () => ""); // sent or taken out
  renderSend(pane);
  const picked = () => pane.files.filter((f) => kindOf(storedType(f), f.name) === "image").map((f) => ({ name: f.name, size: f.size, kind: "image", file: f }));
  box.replaceChildren(...pane.files.map((f) => {
    const kind = kindOf(storedType(f), f.name);
    const icon = () => fileIcon(f.name, kind, " shot");
    const shot = kind === "image" ? el("img", { class: "shot", src: thumbUrl(f), alt: "", onerror: (e) => e.target.replaceWith(icon()) })
      : kind === "video" ? el("video", { class: "shot", src: `${thumbUrl(f)}#t=0.1`, muted: true, preload: "metadata", playsinline: true })
      : icon();
    const inside = [shot, el("span", { class: "label" }, el("span", {}, f.name), el("span", { class: "muted" }, mb(f.size)))];
    return el("div", { class: "tile", title: f.name },
      kind === "file" ? el("div", { class: "open" }, inside)
        : el("button", { type: "button", class: "open", "aria-label": t("file.preview.label", { name: f.name }), onclick: () => openViewer({ name: f.name, size: f.size, kind, file: f, set: kind === "image" ? picked() : [], pane }) }, inside),
      el("button", { type: "button", class: "x", title: t("file.remove", { name: f.name }), "aria-label": t("file.remove", { name: f.name }),
        onclick: (e) => takeOut(f, !e.detail, pane) }, "×")); // no detail: pressed with a key
  }));
}
// What × took out, for as long as it can come back: each with its channel and what stood before and after it.
// It is offered in a box of its own, so that no other toast takes its place. Its time stands still
// while the mouse or the focus is on it (resting); left is what remains of it.
let removed = [], removedIn = S, left = 0, since = 0; // removedIn: where the last one was
const resting = new Set();
function countDown() {
  clearTimeout(takeOut.t);
  if (removed.length && !resting.size) { since = Date.now(); takeOut.t = setTimeout(forgetRemoved, left); }
}
function rest(what, on) {
  if (!removed.length || resting.has(what) === on) return;
  if (!resting.size) left = Math.max(0, left - (Date.now() - since));
  if (on) resting.add(what); else resting.delete(what);
  countDown();
}
function takeOut(f, byKey, pane = S) {
  const i = pane.files.indexOf(f);
  removedIn = pane; removed.push({ f, key: placeOf(pane), before: pane.files.slice(0, i), after: pane.files.slice(i + 1) });
  pane.files = pane.files.filter((x) => x !== f); renderFiles(pane);
  left = 5000; countDown();
  offerUndo();
  if (byKey) $("undo-btn").focus();
}
const forgetRemoved = () => { removed = []; offerUndo(); };
function offerUndo() {
  const box = $("undo"), n = removed.length, name = removed[0]?.f.name;
  if (!n) {
    const had = box.contains(document.activeElement);
    clearTimeout(takeOut.t); resting.clear(); box.hidden = true; say($("undo-said"), () => "");
    if (had) removedIn.$("body").focus();
    return;
  }
  if (box.hidden) {
    box.hidden = false;
    try { box.hidePopover?.(); box.showPopover?.(); } catch { /* shown as a plain box */ }
  }
  say($("undo-said"), () => n === 1 ? t("file.removed", { name }) : t("file.removed.many", { n }));
}
function putBack() {
  const back = new Map(); // pane -> the names
  let over = 0;
  for (const { f, key, before, after } of [...removed].reverse()) { // the last one first: then its neighbours are there
    const here = paneWith(key), draft = S.drafts.get(key), files = here ? here.files : draft?.files ?? [];
    if (files.length >= 10) { over++; continue; }
    const next = files.findIndex((x) => after.includes(x)), at = next < 0 ? Math.max(-1, ...before.map((x) => files.indexOf(x))) + 1 : next;
    const all = [...files.slice(0, at), f, ...files.slice(at)];
    if (here) { here.files = all; back.set(here, [f.name, ...back.get(here) ?? []]); } else S.drafts.set(key, { body: "", replyTo: null, ...draft, files: all });
  }
  forgetRemoved(); for (const pane of panes) renderFiles(pane);
  for (const [pane, names] of back) { const n = pane.files.length; say(pane.$("attach-said"), () => t("attach.said", { names: names.join(t("list.comma")), n })); }
  if (over) toast(t("file.undo.toomany", { n: over }));
}
// `why`: refusals there already are; one toast says them all, a line each.
function addFiles(list, refocus = true, why = [], pane = S) {
  const added = [];
  for (const f of list) {
    const lim = ATTACH_LIMIT[storedType(f)];
    if (isProgramFile(f)) { why.push(t("file.program", { name: plainName(f.name) })); continue; }
    if (!f.size) { why.push(t("file.empty", { name: f.name })); continue; }
    if (f.size > lim) { why.push(t("file.toobig", { name: f.name, n: lim >> 20 })); continue; }
    if (pane.files.length >= 10) { why.push(t("file.toomany")); break; }
    pane.files.push(f); added.push(f.name);
  }
  if (why.length) toast(why.join("\n"), 3500 + 1500 * (why.length - 1));
  renderFiles(pane);
  if (!added.length) return;
  const n = pane.files.length;
  say(pane.$("attach-said"), () => t("attach.said", { names: added.join(t("list.comma")), n }));
  if (refocus) pane.$("body").focus();
}

// Pasting and dragging files in. Both end in addFiles, like the paperclip.
const canAttach = (pane = S) => !!(S.session && !$("app").hidden && pane.channelId && !isLocked(pane.channelId) && !isArchived(pane.channelId) && !work.open && !document.querySelector(MODAL) && !layout.drawer);
const inField = (n) => !!n.closest?.("input:not([type=file]), textarea, select, [contenteditable]:not([contenteditable=false])");
// The files and the folders of a paste or a drop. Items only last as long as the event.
function taken(data) {
  const files = [], folders = [];
  const items = [...data.items ?? []].filter((i) => i.kind === "file");
  for (const i of items) {
    const entry = i.webkitGetAsEntry?.(), f = i.getAsFile();
    if (entry?.isDirectory) folders.push(entry.name);
    else if (f) files.push(f);
  }
  return { files: items.length ? files : [...data.files ?? []], folders };
}
function attach({ files, folders }, pane = S) {
  addFiles(files, true, folders.length ? [t("file.folder", { name: folders.join(t("list.comma")) })] : [], pane);
}
// A picture the browser made a File of has a made-up name (Firefox 163+: a random one).
const browserMade = (f) => f.type.startsWith("image/") && (!f.name || /^image(_[0-9a-f]{16})?\.\w+$/i.test(f.name));
// Those get a name that starts with the time: a tile only shows how a name begins.
function named(files, pane = S) {
  const used = new Set([...pane.files, ...files.filter((f) => !browserMade(f))].map((f) => f.name));
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  const at = `${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`, day = `image-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return files.map((f) => {
    if (!browserMade(f)) return f;
    const ext = (SAME_TYPE[f.type] ?? f.type).slice("image/".length).replace(/\+.*/, "").replace("jpeg", "jpg");
    let name = `${at}-${day}.${ext}`;
    for (let n = 2; used.has(name); n++) name = `${at}-${n}-${day}.${ext}`;
    used.add(name);
    return new File([f], name, { type: f.type, lastModified: f.lastModified });
  });
}
// Excel, Word and web pages put a picture beside the text that was copied: then
// the text is what is meant. True when the text only says which files these are.
function onlyTheFiles(data, files) {
  const text = data.getData("text/plain").trim(); // nbsp is trimmed too
  if (!text) return true;
  const names = files.map((f) => f.name);
  if (text.split(/[\r\n]+/).every((line) => names.includes(line.trim()))) return true;
  if (text === data.getData("text/uri-list").trim()) return true;
  const page = new DOMParser().parseFromString(data.getData("text/html"), "text/html"); // read, never put in the page
  const images = page.querySelectorAll("img");
  return images.length === 1 && !page.querySelector("table") && !page.body.textContent.trim() && images[0].getAttribute("src") === text;
}
document.addEventListener("paste", (e) => {
  const data = e.clipboardData, pane = paneOf(e.target);
  if (!data || e.defaultPrevented || !canAttach(pane) || (e.target !== pane.$("body") && inField(e.target))) return;
  const got = taken(data);
  if (!got.folders.length && !(got.files.length && (got.files.some((f) => !browserMade(f)) || onlyTheFiles(data, got.files)))) return;
  e.preventDefault();
  attach({ ...got, files: named(got.files, pane) }, pane);
});
// For iOS Safari, which offers no Paste on a text box when there is only a picture.
async function pasteFiles(pane = S) {
  const channel = pane.channelId, files = [];
  try {
    for (const item of await navigator.clipboard.read()) { // at once: it needs the press
      const type = item.types.includes("image/png") ? "image/png" : item.types.find((x) => x.startsWith("image/"));
      if (type) files.push(new File([await item.getType(type)], "", { type }));
    }
  } catch { toast(t("paste.failed")); return; }
  if (!canAttach(pane) || pane.channelId !== channel) return; // gone elsewhere while it was read
  if (!files.length) { toast(t("paste.none")); return; }
  addFiles(named(files, pane), !touch, undefined, pane);
}
// A drag of files from outside: not of something on this page, and not a
// picture out of another tab, which comes with its HTML.
let ownDrag = false, leaving = 0;
function dropNote(on, pane = S) {
  const note = $("drop-note");
  if (note.hidden !== on && dropNote.pane === pane) return; // only a change, or it flickers
  dropNote.pane = pane;
  if (on) {
    (pane === S ? $("channel") : pane.root.parentNode).append(note); // over the one it would go to
    $("drop-text").textContent = pane.thread ? t("thread.drop") : t("drop.note", { channel: channelName(pane.channelId) });
  }
  note.hidden = !on;
}
function dragGone() {
  clearTimeout(leaving);
  dropNote(false);
  document.body.classList.remove("file-drag");
}
const takesDrop = (n, pane) => (pane !== S || $("channel").contains(n)) && canAttach(pane);
function fileDrag(e) {
  const types = [...e.dataTransfer?.types ?? []];
  if (ownDrag || !types.includes("Files")) return;
  clearTimeout(leaving);
  document.body.classList.add("file-drag"); // the frames let the drag through to here
  const picture = types.includes("text/html"), pane = paneOf(e.target), here = !picture && takesDrop(e.target, pane);
  dropNote(here, pane);
  if (picture && inField(e.target)) return;
  e.preventDefault(); // or the browser opens the file
  e.dataTransfer.dropEffect = here ? "copy" : "none";
}
for (const type of ["dragenter", "dragover"]) document.addEventListener(type, fileDrag);
document.addEventListener("dragleave", (e) => {
  if (e.relatedTarget) return; // still on the page: where it went to decides
  if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) { dragGone(); return; }
  clearTimeout(leaving); leaving = setTimeout(dragGone, 600); // old Safari never says where it went
});
document.addEventListener("drop", (e) => {
  const own = ownDrag, types = [...e.dataTransfer?.types ?? []];
  ownDrag = false;
  dragGone();
  if (own || !types.includes("Files")) return;
  if (types.includes("text/html")) { if (!inField(e.target)) e.preventDefault(); return; }
  e.preventDefault();
  const pane = paneOf(e.target);
  if (takesDrop(e.target, pane)) attach(taken(e.dataTransfer), pane);
});
document.addEventListener("dragstart", (e) => { ownDrag = !e.defaultPrevented; });
document.addEventListener("dragend", () => { ownDrag = false; dragGone(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") dragGone(); });
// None come during a drag, so one of these says it is over.
document.addEventListener("pointermove", () => { ownDrag = false; if (document.body.classList.contains("file-drag")) dragGone(); });
// Where a new bot goes: the channel that is open, until someone picks. A paused one is there and says so, but can't be picked.
function renderBotChannels(box) {
  const had = box.children.length > 0, says = JSON.stringify([lang, S.channels.map((c) => [c.id, c.name, isPaused(c), isLocked(c.id)])]);
  if (had && box.says === says) return; // the keyboard stays on the box it is at
  box.says = says;
  const keep = new Set([...box.querySelectorAll("input:checked")].map((i) => i.value));
  box.replaceChildren();
  for (const c of S.channels.filter((x) => !isLocked(x.id))) { // a bot gets into those by its key
    const paused = isPaused(c), checked = !paused && (had ? keep.has(c.id) : c.id === S.channelId);
    box.append(el("label", {}, el("input", { type: "checkbox", value: c.id, checked, disabled: paused, "aria-describedby": paused && `${box.id}-paused` }), ` #${c.name}`, pausedPill(c)));
  }
  if (S.channels.some((c) => isPaused(c) && !isLocked(c.id))) box.append(el("p", { class: "help", id: `${box.id}-paused` }, t("paused.nobots")));
}
// Shown once the live connection has been down for a while, not on every blip.
const liveLost = () => S.downSince > 0 && Date.now() - S.downSince > 8000;
// Over the list of work the note is about that list.
function renderNotes() {
  const stale = work.open ? !!work.failed && !!S.work : S.stale && S.shown === S.channelId;
  $("stale-note").hidden = !stale; $("live-note").hidden = !liveLost() || (work.open ? stale : S.stale);
}
function renderAll() { renderWsName(); renderNotes(); renderWork(); drawTask(); $("add-open").hidden = onlyMember(); renderMe(); renderChannels(); renderBots(); showRow(); renderPlan(); renderPlanSheet(); renderHostedButton(); renderChannelHead(); renderGuide(); renderLists(); renderBotChannels($("connect-channels")); if (S.pending) renderBotChannels($("pair-channels")); for (const x of document.querySelectorAll("[data-paused]")) x.hidden = !isPaused(channelById(x.dataset.paused)); S.secret?.pauseSeen?.(); renderConnectStatus(); for (const p of panes) renderSend(p); if (setOpen("archived")) renderArchived(); if (setOpen("friends")) renderFriends(); freshAuditKinds(); greetNew(); lookAgain(); }

// ---------------------------------------------------------------------------
// data
// ---------------------------------------------------------------------------
// Put new connections in place; say so when one came online for the first time,
// wherever the person is on the page (greetNew, once this is drawn).
function setConnectors(connectors) {
  const before = S.connectors.filter(hasStarted), started = new Set(before.map((c) => c.id));
  const fresh = S.sig ? connectors.filter((c) => c.status !== "revoked" && hasStarted(c) && !started.has(c.id)) : [];
  S.connectors = connectors;
  loadPublishedVersion();
  // A bot that was here before only has a new connection: it doesn't wake up again.
  // Of several that come at once, one is the first of your own.
  let none = !before.some((c) => !isHosted(c));
  for (const c of fresh) {
    if (newcomers.get(c.agent_id)?.first) continue;
    const party = none && !isHosted(c);
    if (party) none = false;
    newcomers.set(c.agent_id, { first: !before.some((x) => x.agent_id === c.agent_id), party });
  }
}
const readWsName = async (ws) => must(await sb.from("workspaces").select("name").eq("id", ws))[0]?.name;
const readPeople = async (ws) => must(await sb.from("workspace_members").select("user_id,role,display_name,created_at").eq("workspace_id", ws));
// Removed from here meanwhile: the page opens again, in the usual workspace.
function stillIn(people) {
  const am = (list) => list.some((p) => p.user_id === S.session.user.id);
  if (am(S.people) && !am(people)) { openAgain(null, t("ws.left", { name: S.workspace.name })); throw new Error("no longer in this workspace"); }
}
// `icon` is there from 20261224150936_bot_icons. A page that is published before
// that is applied goes on without it, instead of not opening at all.
async function loadAgents(ws) {
  const read = (what) => sb.from("agents").select(what).eq("workspace_id", ws).order("handle");
  const r = await read("*,icon");
  return must(r.error?.code === "42703" ? await read("*") : r);
}
const CONNECTOR = "id,agent_id,mode,status,self_status,last_heartbeat_at,last_poll_at,observed_poll_interval_seconds,last_error_code,version,can_wake_session,capabilities,paired_at,revoked_at,away_since";
// Whoever made a channel is its admin, until they leave it: then they come back as a plain member.
// Without them only the buttons to archive and restore are missing.
const readManages = () => sb.from("channel_members").select("channel_id").eq("kind", "human").eq("user_id", S.session.user.id).eq("permission", "admin").then(must).catch((e) => { console.error(e); return []; });
// `had`: what pickWorkspace() has read already.
async function loadWorkspace(had = {}) {
  const ws = S.workspace.id, called = S.workspace.name;
  const [channels, agents, people, connectors, manages, name] = await Promise.all([
    had.channels ?? sb.from("channels").select("*").eq("workspace_id", ws).order("name").then(must),
    // All bots, deleted ones too: those only name the sender of old messages.
    had.agents ?? loadAgents(ws),
    // Only names: without them the page still works, with those it had.
    had.people ?? readPeople(ws).catch((e) => { console.error(e); return S.people; }),
    had.connectors ?? sb.from("connectors").select(CONNECTOR).eq("workspace_id", ws).order("paired_at").then(must),
    had.manages ?? readManages(),
    // For a rename that no live event told of. Unread, the one the page has stays.
    had.channels ? called : readWsName(ws).catch((e) => { console.error(e); }),
  ]);
  if (!S.session) throw new Error("signed out meanwhile");
  stillIn(people);
  setChannels(channels);
  Object.assign(S, { people, manages: new Set(manages.map((m) => m.channel_id)),
    agents: agents.filter((a) => !a.archived_at), goneAgents: agents.filter((a) => a.archived_at) });
  setConnectors(connectors);
  // A name that came while this was read, live or saved here, is the newer one.
  if (name && S.workspace.name === called) setWsName(name);
  // One that was archived meanwhile stays open, to read.
  const before = S.channelId, gone = before && !channelById();
  if (gone) { closePanes(); S.at = null; keepDraft(); shutViewer(); closeSheet("channel-sheet"); }
  if (!before || gone) { S.channelId = homeChannel()?.id ?? null; setAddress(S.channelId); }
  if (gone) {
    openChannel.turn = (openChannel.turn ?? 0) + 1; // one that is still being opened doesn't count anymore
    lookUnread(seenTo.get(S.channelId) ?? null); takeChannel(); S.first = true;
    if (S.realtime) subscribe(); // the live connection was for the one that is gone; signing in, openChannel() does it
  }
  bringBack(); // the open one may be another now
}
// The latest 100 messages, or the 50 up to `at` and the 50 after it. With fewer
// than 50 after it, that is among the latest 100 anyway. `from`: all since then,
// but no more than the latest 200, as many as the hub signs file links for at once.
// Text may be stored encrypted: body_text gives it in the clear, to whoever may
// read the message.
const MESSAGE = "id,workspace_id,channel_id,thread_root_id,reply_to_id,sender_kind,sender_user_id,sender_agent_id,type,body:body_text,mentioned_agent_ids,mentioned_people,attachments,meta,hop,task_due_at,task:task_spec,created_at,idempotency_key";
// `e2e` is there from 20261225200000_e2e_channels: a page that is published before goes on without.
const messageColumns = () => `${MESSAGE}${S.channels.some((c) => "e2e" in c) ? ",e2e" : ""}${askMessages.old || !countsTasks() ? "" : ",task_listed"}`;
// `task_listed` is there from the migration task_limit. As above: the first read finds out, the others leave it.
async function askMessages(which) {
  const read = () => which(sb.from("messages").select(messageColumns())), r = await read();
  if (r.error?.code !== "42703" || !/task_listed/.test(r.error.message)) return must(r);
  askMessages.old = true;
  return must(await read());
}
// Those written in one transaction have the same time: by id too, or two reads could give them in two orders and move
// what is being read.
async function readMessages(ch, at, from, root = null) { // root: of the thread under this message; else what is in the channel itself
  const of = (q) => root ? q.eq("channel_id", ch).eq("thread_root_id", root) : q.eq("channel_id", ch).is("thread_root_id", null);
  const sorted = (q, ascending) => q.order("created_at", { ascending }).order("id", { ascending });
  if (at) {
    const [before, after] = await Promise.all([
      askMessages((q) => sorted(of(q).lte("created_at", at), false).limit(50)),
      askMessages((q) => sorted(of(q).gt("created_at", at), true).limit(50)),
    ]);
    if (after.length === 50) return { at, messages: [...before.reverse(), ...after] };
  }
  const latest = (q) => from ? q.gte("created_at", from).limit(200) : q.limit(root ? 200 : 100);
  return { at: null, messages: (await askMessages((q) => sorted(latest(of(q)), false))).reverse() };
}
// Messages that loaded ones answer, from further back.
async function readQuoted(messages, pane = S) {
  const have = new Set(messages.map((m) => m.id)), had = pane.quoted; // the same one throughout: another read may put a new one in place
  const ids = [...new Set(messages.map((m) => m.reply_to_id).filter((id) => id && !have.has(id)))];
  const missing = ids.filter((id) => !had.has(id));
  const rows = missing.length ? await askMessages((q) => q.in("id", missing)) : [];
  await unseal(messages[0]?.channel_id, rows);
  return new Map(ids.map((id) => [id, had.get(id) ?? rows.find((m) => m.id === id) ?? null])); // null: deleted, or not for this person; not asked for again
}
// Emoji on these messages, oldest first. null: a database from before them. If
// they can't be read just now, the messages still show, with what was known.
async function readReactions(ch, messages, pane = S) {
  if (isLocked(ch)) return null; // none there yet: the server would see them
  if (!messages.length) return pane.reactions;
  try {
    if (pane.thread) return (await inParts(messages, (ids) => sb.from("message_reactions").select("message_id,emoji,user_id,agent_id,created_at").in("message_id", ids).order("created_at").limit(1000)))
      .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
    const { data, error } = await sb.from("message_reactions").select("message_id,emoji,user_id,agent_id")
      .eq("channel_id", ch).gte("created_at", messages[0].created_at).order("created_at", { ascending: false }).limit(1000);
    if (["PGRST205", "42P01"].includes(error?.code)) return null;
    if (error) throw error;
    return data.reverse();
  } catch (e) { console.error(e); return pane.reactions; }
}
// What belongs to these messages, asked for by their ids: a hundred at a time, or the address gets too long.
async function inParts(messages, ask) {
  const ids = messages.map((m) => m.id), parts = [];
  for (let i = 0; i < ids.length; i += 100) parts.push(ask(ids.slice(i, i + 100)).then(must));
  return (await Promise.all(parts)).flat();
}
// ---- the channels that were open stay in memory ----
// Going back to one shows it at once, as it was left, and it is read again meanwhile.
const NOTHING = () => ({ members: [], messages: [], quoted: new Map(), log: [], approvals: [], decides: false, assignments: [], reactions: S.reactions && [], threads: new Map() });
const kept = new Map(); // channel id -> what NOTHING() lists, of its latest messages
function keepChannel() {
  if (!S.channelId || S.shown !== S.channelId || S.at || S.filling || S.follow.channel !== S.shown || !S.follow.latest) return; // the latest ones may not be here yet
  kept.set(S.shown, { ...Object.fromEntries(Object.keys(NOTHING()).map((k) => [k, S[k]])), messages: S.messages.slice(-100) });
}
// Another channel is the open one now: what is known of it, and nothing of the one before.
function takeChannel() {
  const had = S.at ? null : kept.get(S.channelId);
  Object.assign(S, NOTHING(), had, { shown: had ? S.channelId : null, filling: false, stale: false });
  takeChannel.turn = readChannel.turn ?? 0;
  if (!had) startWait(SOON);
  Object.assign(news, { ids: new Set(), log: [], deliveries: [] }); news.coming.clear(); // they were for the one before
  Object.assign(threadNews, { roots: new Set(), said: [] });
}
// ---- threads ----
// How many answers there are under these messages, who wrote them, and how many are new to this person. Null: threads are not
// offered here, because the channel is locked or the database is from before them (S.threadsOn, which the first answer tells).
async function readThreads(ch, ids) {
  if (S.threadsOn === false || isLocked(ch)) return null;
  const { data, error } = await sb.rpc("channel_threads", { p_channel_id: ch, p_root_ids: ids });
  if (NO_FUNCTION.includes(error?.code) || (!error && !Array.isArray(data))) { S.threadsOn = false; return null; }
  if (error) throw error;
  S.threadsOn = true;
  return new Map(data.map((x) => [x.root_id, x]));
}
const threadsHere = (ch = S.channelId) => !!S.threadsOn && !!ch && !isLocked(ch);
const channelThreads = (ch, messages) => readThreads(ch, messages.filter((m) => m.sender_kind !== "system").map((m) => m.id))
  .catch((e) => { console.error(e); return S.shown === ch ? S.threads : null; }); // the messages show without it, with what was known
const isAnswer = (m) => m.sender_kind !== "system"; // what the database counts
// One place read again, whichever it is.
const readAgain = (pane) => pane.thread ? readThread(pane) : loadChannel();
// The message it is about, then the answers: the latest 200, or those around pane.at.
async function readThread(pane) {
  const ch = pane.channelId, root = pane.thread, began = Date.now(), up = !S.downSince, turn = pane.turn = (pane.turn ?? 0) + 1;
  let wanted = pane.at;
  const gone = () => !panes.has(pane) || pane.at !== wanted || turn < (pane.done ?? 0);
  try {
    const [[start], { at, messages: answers }, about] = await Promise.all([
      askMessages((q) => q.eq("channel_id", ch).eq("id", root).is("thread_root_id", null)),
      readMessages(ch, wanted, null, root),
      readThreads(ch, [root]).catch((e) => { console.error(e); }),
    ]);
    if (gone()) return;
    const messages = [...(start ? [start] : []), ...answers], told = about?.get(root);
    const first = pane.shown !== ch;
    if (first) await waitSeen(pane);
    if (gone()) return;
    // A link to what isn't there, or not for them: back to the channel. Unless words wait in its box, to be copied out.
    if (first && !start && pane.linked && !pane.$("body").value.trim()) { leaveThread(pane); toast(t("link.missing.thread"), 6000); return; }
    if (first) {
      const seen = [seenTo.get(placeOf(pane)), told?.seen_at && { created_at: told.seen_at, id: "\uffff" }].filter(Boolean).reduce((a, b) => (a && later(a, b) ? a : b), null);
      lookUnread(seen, pane);
      pane.told = told?.seen_at ?? null;
      Object.assign(pane, { shown: ch, filling: true, stale: false, at, messages, rootGone: !start, total: told?.replies ?? answers.filter(isAnswer).length });
      wanted = at; pane.first = !at;
      findUnread(pane); emptyOutbox(); redraw(); ensureUrls();
    }
    const asks = messages.filter((m) => m.type === "approval_request").map((m) => m.id);
    const [quoted, log, reactions, approvals, admin] = await Promise.all([
      readQuoted(messages, pane),
      inParts(messages, (ids) => sb.from("message_state_log").select(LOG).in("message_id", ids).order("id", { ascending: false }).limit(1000)),
      readReactions(ch, messages, pane),
      readApprovals(asks),
      asks.length > 0 && mayDecide(),
    ]);
    if (gone()) return;
    noteArrivals(ch, at, messages, began, up, { quoted, approvals, admin }, pane);
    pane.done = turn;
    const all = !at && answers.length < 200, n = answers.filter(isAnswer).length;
    Object.assign(pane, { at, messages, quoted, log: log.sort((a, b) => a.id - b.id), approvals, decides: admin && approvals.some((a) => a.status === "pending"), reactions,
      rootGone: !start, total: all ? n : told?.replies ?? pane.total, filling: false, stale: false });
    findUnread(pane); pane.unread.looking = false;
    S.outbox = S.outbox.filter((o) => !(o.state === "sent" && o.thread === root && !at && o.sentAt < began));
    emptyOutbox();
    if (S.shown === ch && about) { // the row in the channel says the same number
      const threads = new Map(S.threads), row = told && { ...told, ...(all ? { replies: n } : {}) };
      if (row?.replies) threads.set(root, row); else threads.delete(root);
      S.threads = threads;
    }
  } catch (e) {
    if (gone()) return;
    pane.unread.go = false;
    pane.stale = pane.shown !== ch;
    throw e;
  }
}
// A read failed. If the open channel was not read since it was opened, what is shown may be old.
function readFailed() { if (!S.opening) S.unread.go = false; /* they read on in what is there */ S.stale = !!S.channelId && (readChannel.done ?? 0) <= (takeChannel.turn ?? 0); redraw(); }
let loads = 0; // how many reads of a channel are running
async function loadChannel() {
  loads++;
  try { await readChannel(); } finally { loads--; }
  openAwaited();
}
const readApprovals = async (asks) => asks.length ? must(await sb.from("approvals")
  .select("*,note:approval_note") // all: a database from before bots_ask_for_channels has fewer
  .in("request_message_id", asks)) : [];
const LOG = "id,message_id,delivery_event_id,connector_id,state,component,attempt,reason_code,detail,at", DELIVERY = "id,message_id,connector_id,state,attempt";
async function readChannel() {
  if (!S.channelId) { Object.assign(S, NOTHING(), { at: null, shown: null, deliveries: [] }); return; }
  let wanted = S.at;
  const ch = S.channelId, began = Date.now(), up = !S.downSince, turn = readChannel.turn = (readChannel.turn ?? 0) + 1;
  // Something else was opened meanwhile, or a later read was faster.
  const gone = () => S.channelId !== ch || S.at !== wanted || turn < (readChannel.done ?? 0);
  // New messages push the oldest out of the latest 100. While you read further up
  // it reads from the oldest one shown, until you are back at the bottom.
  const oldest = S.first || nearBottom() ? null : S.messages[0];
  const { looking, from } = S.unread;
  const [members, { at, messages }] = await Promise.all([
    sb.from("channel_members").select("*").eq("channel_id", ch).then(must),
    readMessages(ch, wanted, oldest?.channel_id === ch ? oldest.created_at : null)
      // More came than one read gives: from the first of them on, up to 200.
      .then((got) => looking && !got.at && got.messages.length === 100 && later(got.messages[0], from) ? readMessages(ch, null, from.created_at) : got),
    ($("channel-sheet").open || $("bot-sheet").open) && loadAbout().catch(console.error),
    syncLocked(ch),
  ]);
  if (gone()) return;
  await unseal(ch, messages);
  if (S.shown !== ch) await waitSeen();
  if (gone()) return;
  if (S.shown !== ch) { // opened for the first time: the messages at once, the rest when it is here
    Object.assign(S, NOTHING(), { shown: ch, filling: true, at, members, messages });
    wanted = at; // too few newer ones for a view of older messages: these are the latest
    S.first = !at;
    findUnread(); emptyOutbox(); redraw(); ensureUrls();
    if (S.follow.channel) comeIn(); // not when the page has just been loaded
  }
  const since = messages[0]?.created_at ?? new Date().toISOString();
  const asks = messages.filter((m) => m.type === "approval_request").map((m) => m.id);
  const [quoted, log, deliveries, assignments, reactions, approvals, admin, threads] = await Promise.all([
    readQuoted(messages),
    sb.from("message_state_log").select(LOG)
      .eq("channel_id", ch).gte("at", since).order("id", { ascending: false }).limit(2000).then(must), // too many: the newest count
    sb.from("delivery_events").select(DELIVERY).eq("workspace_id", S.workspace.id).eq("state", "dispatched").then(must),
    sb.from("task_assignments").select("id,message_id,agent_id,state,reassigned_to,result_message_id")
      .eq("channel_id", ch).order("id", { ascending: false }).limit(500).then(must),
    readReactions(ch, messages),
    readApprovals(asks),
    asks.length > 0 && mayDecide(),
    channelThreads(ch, messages),
  ]);
  const decides = admin && approvals.some((a) => a.status === "pending");
  if (gone()) return;
  noteArrivals(ch, at, messages, began, up, { quoted, approvals, admin });
  readChannel.done = turn;
  for (const m of members) added.delete(`${ch} ${m.agent_id}`); // a read without it may have begun before it got in
  Object.assign(S, { at, members, messages, quoted, log: log.reverse(), deliveries, approvals, decides, assignments, reactions, threads: threads ?? new Map(), filling: false, stale: false });
  if (turn > S.unread.turn) { findUnread(); S.unread.looking = false; } // what comes from now on comes while they are here
  // One that was sent before this read and is not in it was deleted again.
  S.outbox = S.outbox.filter((o) => !(o.state === "sent" && o.channel_id === ch && !o.thread && !at && o.sentAt < began));
  emptyOutbox();
}
// The real one is here, whether this or the answer to sending it came first.
function emptyOutbox() {
  const keys = new Set([...panes].flatMap((p) => p.messages.map((m) => m.idempotency_key)));
  S.outbox = S.outbox.filter((o) => !keys.has(o.key));
  sweepThumbs();
}
// The brief and the roster: only read while the channel's settings or a bot's window are open.
async function loadAbout() {
  const channel = S.channelId;
  const [[brief], roster, admin, usage] = await Promise.all([
    sb.from("channel_briefs").select("*").eq("channel_id", channel).then(must),
    sb.rpc("channel_roster", { p_channel_id: channel }).then(must),
    mayDecide(),
    sb.rpc("channel_usage", { p_channel_id: channel }).then((r) => r.data), // the rest shows without it
  ]);
  if (S.channelId === channel) { S.about = { channel, brief, roster, admin, usage }; cardWhy = null; }
}
// The workspace's owner and admins decide approval requests, besides whom one names.
async function mayDecide() {
  if (S.workspace.owner_id === S.session.user.id) return true;
  try {
    const [me] = must(await sb.from("workspace_members").select("role").eq("workspace_id", S.workspace.id).eq("user_id", S.session.user.id)), here = person(S.session.user.id);
    if (me && here) here.role = me.role; // what the page offers goes by the newest answer
    return ["owner", "admin"].includes(me?.role);
  } catch { return false; }
}
// ---- the audit log ----
// Read straight from the table, newest first: Row Level Security gives rows to
// the workspace's owner and admins only, and lets nobody change them.
const AUDIT_PAGE = 50;
const AUDIT_KINDS = {
  members: ["workspace_invite.created", "workspace_invite.revoked", "member.joined", "member.channels_changed", "member.role_changed", "member.removed", "member.renamed", "workspace.bootstrapped", "workspace.renamed"],
  bots: ["agent.renamed", "agent.face_changed", "agent.icon_changed", "agent.icon_removed", "agent.duty_changed", "agent.human_only_changed", "agent.audience_changed", "agent.permission_changed", "agent.deleted"],
  connections: ["pairing.approved", "connector.paired", "connector.credential_added", "connector.token_reissued",
    "connector.connected", "connector.disconnected", "connector.revoked"],
  channels: ["channel.brief_changed", "channel.paused", "channel.resumed", "channel.daily_budget_changed", "channel.archived", "channel.restored", "channel.deleted", "channel.created"],
  tasks: ["task.reassigned", "task.deleted"],
  approvals: ["approval.requested", "approval.cancelled", "approval.approved", "approval.rejected"],
  e2e: ["e2e.channel_created", "e2e.rekeyed", "e2e.identity_changed", "e2e.bot_key"],
};
const audit = { rows: [], people: [], run: 0, busy: false, sealed: false }; // sealed: an entry about 🔒 was read since signing in
// The kinds about 🔒 are listed only where there can be any. This is for the list alone: the entries
// always show, and "Other" goes by all of AUDIT_KINDS.
const sealedListed = () => S.mayLock || audit.sealed || [...S.channels, ...S.archived].some((c) => isLocked(c.id));
function auditPerson(id) {
  if (id === S.session.user.id) return t("you");
  const p = audit.people.find((x) => x.user_id === id), short = String(id).slice(0, 8);
  if (!p?.name) return t("audit.someone", { id: short });
  return audit.people.some((x) => x !== p && x.name === p.name) ? `${p.name} (${short})` : p.name;
}
const auditChannel = (id) => { const c = channelById(id); return c ? `${isLocked(id) ? "🔒 " : "#"}${c.name}` : t("audit.nochannel"); };
const auditRole = (r) => ["owner", "admin", "member"].includes(r) ? t(`audit.role.${r}`) : String(r);
function auditActor(e) {
  if (e.actor_kind === "human") return e.actor_user_id ? auditPerson(e.actor_user_id) : t("audit.noaccount");
  return e.actor_agent_id ? botName(e.actor_agent_id) : t("audit.system");
}
function auditTarget({ target_type: type, target_id: id }) {
  if (type === "user") return auditPerson(id);
  if (type === "agent") return botName(id);
  if (type === "channel") return auditChannel(id);
  return ""; // an id that says nothing to people; it is in the entry itself
}
const auditAsked = (x) => ({ by: x.requested_by_agent_id ? botName(x.requested_by_agent_id) : x.requested_by_user_id ? auditPerson(x.requested_by_user_id) : t("audit.noaccount"),
  channel: auditChannel(x.channel_id) });
// What happened, as a key and its values. What people wrote (a brief, a duty, a
// reason) is not repeated here: it is in the entry itself, one press further.
const AUDIT_SAYS = {
  "workspace.bootstrapped": () => ["audit.is.created"],
  "workspace.renamed": (e, x) => ["audit.is.renamed.ws", { from: x.from, to: x.to }],
  "workspace_invite.created": (e, x) => ["audit.is.link", { role: auditRole(x.role) }],
  "workspace_invite.revoked": (e, x) => x.reason === "creator_changed" ? ["audit.is.link.gone", { by: x.created_by ? auditPerson(x.created_by) : t("audit.noaccount") }] : ["audit.is.link.off"],
  "member.joined": (e, x) => ["audit.is.entered", { by: x.invited_by ? auditPerson(x.invited_by) : t("audit.noaccount") }],
  "member.channels_changed": (e) => ["audit.is.channels", { whom: auditTarget(e) }],
  "member.role_changed": (e, x) => ["audit.is.role", { whom: auditTarget(e), from: auditRole(x.from), to: auditRole(x.to) }],
  "member.removed": (e, x) => x.left ? ["audit.is.left"] : ["audit.is.removed", { whom: auditTarget(e) }],
  "member.renamed": (e, x) => x.to ? ["audit.is.renamed", { name: x.to }] : ["audit.is.unnamed"],
  "agent.renamed": (e, x) => ["audit.is.renamed.bot", { name: x.to }],
  "agent.face_changed": () => ["audit.is.face"],
  "agent.icon_changed": () => ["audit.is.icon"],
  "agent.icon_removed": () => ["audit.is.icon.none"],
  "pairing.approved": () => ["audit.is.approved"],
  "connector.paired": (e, x) => ["audit.is.paired", { by: auditPerson(x.approved_by) }],
  "connector.credential_added": (e, x) => ["audit.is.joined", { by: auditPerson(x.approved_by) }],
  "connector.token_reissued": () => ["audit.is.reissued"],
  "connector.connected": () => ["audit.is.online"],
  "connector.disconnected": () => ["audit.is.offline"],
  "connector.revoked": () => ["audit.is.revoked"],
  "agent.deleted": (e, x) => ["audit.is.deleted", { bot: x.handle ? `@${x.handle}` : botName(e.actor_agent_id) }],
  "agent.human_only_changed": (e, x) => [x.human_only ? "audit.is.humanonly" : "audit.is.anyone"],
  "agent.audience_changed": (e, x) => [x.audience === "members" ? "audit.is.audience.members" : "audit.is.audience.owner"],
  "agent.duty_changed": (e, x) => x.channel_id ? ["audit.is.duty.here", { channel: auditChannel(x.channel_id) }] : ["audit.is.duty"],
  "agent.permission_changed": (e, x) => x.action === ASKED_FIRST ? ["audit.is.rule", { what: t(`guard.${ASKED_FIRST}`), rule: RULES.includes(x.mode) ? t(`guard.create_channels.${x.mode}`) : x.mode,
    where: t(x.layer === "bot_owner" ? "audit.side.owner" : "audit.side.workspace") }] : [x.allowed ? "audit.is.allowed" : "audit.is.blocked", {
    what: ["wake_bots", "create_tasks", "attach_files"].includes(x.action) ? t(`guard.${x.action}`) : x.action,
    where: x.channel_id ? auditChannel(x.channel_id) : t(x.layer === "bot_owner" ? "audit.side.owner" : "audit.side.workspace") }],
  "channel.brief_changed": (e, x) => x.version && Array.isArray(x.changed)
    ? ["audit.is.brief", { channel: auditTarget(e), version: x.version, what: x.changed.map((k) => Object.hasOwn(BRIEF, k) ? t(`brief.${k}`) : k).join(t("list.comma")) }]
    : ["audit.is.brief.plain", { channel: auditTarget(e) }],
  "channel.paused": (e) => ["audit.is.paused", { channel: auditTarget(e) }],
  "channel.resumed": (e) => ["audit.is.resumed", { channel: auditTarget(e) }],
  "channel.daily_budget_changed": (e, x) => x.to ? ["audit.is.budget", { channel: auditTarget(e), n: x.to }] : ["audit.is.budget.none", { channel: auditTarget(e) }],
  "e2e.channel_created": (e) => ["audit.is.e2e.made", { channel: auditTarget(e) }],
  "e2e.rekeyed": (e) => ["audit.is.e2e.rekeyed", { channel: auditTarget(e) }],
  "e2e.identity_changed": () => ["audit.is.e2e.keys"],
  "e2e.bot_key": () => ["audit.is.e2e.bot"],
  "channel.created": (e, x) => [x.requested_by_agent_id ? "audit.is.made" : e.actor_kind === "agent" ? "audit.is.made.direct" : "audit.is.made.plain",
    { channel: x.name ? `#${x.name}` : auditTarget(e), ...(x.requested_by_agent_id && { bot: botName(x.requested_by_agent_id) }) }],
  // By the name it had then: a deleted one is not there to look up.
  "channel.archived": (e, x) => ["audit.is.archived", { channel: x.name ? `#${x.name}` : auditTarget(e) }],
  "channel.restored": (e, x) => ["audit.is.restored", { channel: x.name ? `#${x.name}` : auditTarget(e) }],
  "channel.deleted": (e, x) => ["audit.is.deleted.channel", { channel: x.name ? `#${x.name}` : auditTarget(e), n: x.messages ?? 0, files: x.files ?? 0 }],
  "task.reassigned": (e, x) => ["audit.is.reassigned", { from: botName(x.from_agent_id), to: botName(x.to_agent_id) }],
  "task.deleted": (e, x) => ["audit.is.deleted.task", { channel: auditChannel(x.channel_id) }],
  "approval.requested": (e, x) => ["audit.is.asked", { channel: auditChannel(x.channel_id) }],
  "approval.cancelled": (e, x) => ["audit.is.withdrawn", { channel: auditChannel(x.channel_id) }],
  "approval.approved": (e, x) => ["audit.is.agreed", auditAsked(x)],
  "approval.rejected": (e, x) => ["audit.is.refused", auditAsked(x)],
};
function auditSentence(e) {
  const target = auditTarget(e);
  // A kind that is newer than this page still says who, what and whom.
  const [key, values] = Object.hasOwn(AUDIT_SAYS, e.action) ? AUDIT_SAYS[e.action](e, e.detail ?? {})
    : [target ? "audit.is.other" : "audit.is.other.plain", { action: e.action, target }];
  const named = { who: auditActor(e), bot: botName(e.actor_agent_id), ...values };
  return parts(key, Object.fromEntries(Object.entries(named).map(([k, v]) => [k, ["version", "what", "action", "rule"].includes(k) ? String(v) : el("b", {}, v)])));
}
const auditRow = (e) => el("li", {}, el("time", { datetime: e.at, class: "muted small" }, date(e.at, { dateStyle: "medium", timeStyle: "short" })),
  el("p", { class: "audit-what" }, auditSentence(e)),
  el("details", {}, el("summary", {}, t("audit.raw")), el("pre", {}, JSON.stringify(e, null, 2))));
function renderAuditFilters() {
  const kind = $("audit-kind").value;
  const option = (value, text) => el("option", { value }, text);
  const fill = (id, ...kids) => { const was = $(id).value; $(id).replaceChildren(...kids); $(id).value = was; if ($(id).selectedIndex < 0) $(id).value = ""; };
  fill("audit-kind", option("", t("audit.all")),
    ...Object.entries(AUDIT_KINDS).filter(([g]) => g !== "e2e" || sealedListed()).map(([g, kinds]) => el("optgroup", { label: t(`audit.group.${g}`) }, kinds.map((k) => option(k, t(`audit.kind.${k}`))))),
    option("other", t("audit.kind.other")));
  const label = (p) => p.role ? auditPerson(p.user_id) : t("audit.former", { who: auditPerson(p.user_id) });
  fill("audit-person", option("", t("audit.all")), ...audit.people.map((p) => option(p.user_id, label(p))));
  countAuditFilters(); // someone picked may be gone from the list
  if (kind && !$("audit-kind").value && setOpen("audit")) loadAudit(); // so may a kind: what shows is all again
}
// Drawn again only when the kinds about 🔒 come or go, not under someone's finger.
function freshAuditKinds() {
  const list = $("audit-kind");
  if (list.options.length && !!list.querySelector(`[value="${AUDIT_KINDS.e2e[0]}"]`) !== sealedListed()) renderAuditFilters();
}
// The filters fold away, so their heading says how many are applied.
let auditFiltersOpen = null; // what the person chose; until then only a phone starts folded
function countAuditFilters() {
  const n = ["kind", "person", "from", "to"].filter((id) => $(`audit-${id}`).value).length;
  say($("audit-filter-title"), () => n ? t("audit.filters.on", { n }) : t("audit.filters"));
}
function auditQuery() {
  let q = sb.from("audit_log").select("id,at,actor_kind,actor_user_id,actor_agent_id,actor_connector_id,action,target_type,target_id,detail").eq("workspace_id", S.workspace.id);
  const kind = $("audit-kind").value, person = $("audit-person").value;
  // A day is the person's own, from midnight to midnight.
  const midnight = (id, days) => { const [y, m, d] = $(id).value.split("-").map(Number); return new Date(y, m - 1, d + days).toISOString(); };
  if (kind === "other") q = q.not("action", "in", `(${Object.values(AUDIT_KINDS).flat().join(",")})`);
  else if (kind) q = q.eq("action", kind);
  if (person) q = q.or(`actor_user_id.eq.${person},and(target_type.eq.user,target_id.eq.${person})`);
  if ($("audit-from").value) q = q.gte("at", midnight("audit-from", 0));
  if ($("audit-to").value) q = q.lt("at", midnight("audit-to", 1));
  return q;
}
// Starts a read; only the last one started counts.
function startAudit(more) {
  audit.busy = true;
  if (!more) { audit.rows = []; $("audit-list").replaceChildren(); $("audit-more").hidden = true; }
  say($("audit-note"), () => t("loading"));
  return ++audit.run;
}
async function auditPeople() {
  try {
    const people = await sb.rpc("audit_people", { p_workspace_id: S.workspace.id }).then(must);
    return people.sort((a, b) => !a.name - !b.name || String(a.name).localeCompare(String(b.name)));
  } catch (err) {
    // For who is no admin anymore the log would look empty. Without names it can still be read.
    if (/owner or admin required/.test(err.message)) throw err;
    console.error(err);
    return [];
  }
}
// The first page with the names, or the page after what is shown.
async function loadAudit(more = false) {
  if (more && audit.busy) return;
  const run = startAudit(more);
  try {
    let q = auditQuery();
    if (more) q = q.lt("id", audit.rows.at(-1).id);
    const [rows, people] = await Promise.all([q.order("id", { ascending: false }).limit(AUDIT_PAGE + 1).then(must), more ? audit.people : auditPeople()]);
    if (run !== audit.run) return;
    // The filters are only drawn again for other names, not under someone's finger.
    const others = JSON.stringify(people) !== JSON.stringify(audit.people);
    audit.people = people;
    const page = rows.slice(0, AUDIT_PAGE);
    audit.rows.push(...page);
    audit.sealed ||= page.some((e) => AUDIT_KINDS.e2e.includes(e.action));
    $("audit-list").append(...page.map(auditRow));
    $("audit-more").hidden = rows.length <= AUDIT_PAGE;
    say($("audit-note"), () => audit.rows.length ? "" : t("audit.none"));
    if (others) renderAuditFilters(); else freshAuditKinds();
  } catch (err) {
    if (run === audit.run) say($("audit-note"), () => t("audit.failed", { why: friendly(err) }));
  } finally { if (run === audit.run) audit.busy = false; }
}
function openAudit() {
  if (!$("audit-kind").options.length) renderAuditFilters(); // also when nothing can be read
  $("audit-filter-box").open = auditFiltersOpen ?? !narrow.matches;
  loadAudit();
}
function clearAudit() {
  Object.assign(audit, { rows: [], people: [], run: audit.run + 1, busy: false, sealed: false });
  for (const id of ["list", "kind", "person"]) $(`audit-${id}`).replaceChildren();
  for (const id of ["from", "to"]) $(`audit-${id}`).value = "";
  auditFiltersOpen = null;
  countAuditFilters();
}
// Draw again only when something you can see changed, so buttons don't move
// under a finger and open panels stay as they are. Polls touch last_poll_at
// every few seconds; only what shows (health, the minute in "last seen") counts.
function redraw() {
  if (!S.session) return; // signed out: whatever still ends, well or not, has nothing to draw
  for (const p of panes) if (p.thread && S.shown === p.channelId) Object.assign(p, { members: S.members, deliveries: S.deliveries, assignments: S.assignments }); // read once, for the whole channel
  // A bot that has gone quiet leaves the row of dots without anything new to read.
  const atWork = [...panes].flatMap((p) => botsAtWork(p)).map((a) => a.id).join();
  if (atWork !== redraw.atWork) { redraw.atWork = atWork; S.sig = ""; }
  const conns = S.connectors.map((c) => [c.id, c.status, c.self_status, c.paired_at, c.observed_poll_interval_seconds, c.version, c.capabilities, health(c).label]);
  const sig = JSON.stringify([S.channelId, Math.floor(Date.now() / 60000), liveLost(), S.channels, S.archived, [...S.manages], S.agents, S.people, conns, S.outbox.map((o) => o.key), S.about, S.threadsOn,
    [...panes].map((p) => [p.channelId, [...p.unfolded], [...p.quotesOpen], p.members, p.at, p.shown, p.filling, p.stale, p.unread.id, p.messages, p.messages.filter(notListed).length, [...p.quoted], p.log, p.deliveries, p.approvals, p.decides, p.assignments, p.reactions, [...p.threads], p.rootGone, p.total, S.secret?.status(p.channelId)])]);
  if (sig !== S.sig) { S.sig = sig; renderAll(); }
}
// Read again, soon and one at a time. Calls that come together become one
// read, of everything if any of them asked for that; a call during a read
// makes one more after it, since the running one may have missed the change.
// A phone can leave a request hanging: after 20 seconds it is not waited for.
const pendingRead = { timer: null, startedAt: 0, wanted: false, all: false };
const reading = () => pendingRead.startedAt > 0 && Date.now() - pendingRead.startedAt < 20000;
function refreshSoon(all = false) {
  pendingRead.all ||= all;
  pendingRead.wanted = true;
  if (!reading()) pendingRead.timer ??= setTimeout(readNow, 150);
}
async function readNow() {
  if (!S.session) return; // signed out while it waited: the page is about to be loaded again
  const everything = pendingRead.all, startedAt = Date.now();
  Object.assign(pendingRead, { timer: null, startedAt, wanted: false, all: false });
  try {
    if (everything) {
      const was = S.channelId;
      S.refreshedAt = Date.now(); await loadWorkspace();
      if (!was && S.channelId) subscribe(); // this is the first; loadWorkspace does it when the open one is gone
    }
    // The open thread too. When only that one fails, the channel still shows.
    const threads = [...panes].filter((p) => p.thread).map((p) => readThread(p).catch((e) => { if (S.session) console.error(e); S.refreshedAt = Date.now() - 45000; }));
    await loadChannel();
    await Promise.all(threads);
    redraw(); if (S.botId) loadSeats(S.botId); // its other channels too; not for one event, which reads nothing
    ensureUrls();
  } catch (e) {
    if (S.session) { // or they signed out while it read
      console.error(e);
      readFailed();
      S.refreshedAt = Date.now() - 45000; // tick() tries again in 15 seconds, not in a minute
    }
  }
  if (everything) readWork(); // after the page is drawn, and nothing waits for it
  if (pendingRead.startedAt !== startedAt) return; // given up on, a newer one runs
  pendingRead.startedAt = 0;
  if (pendingRead.wanted) refreshSoon();
}
// ---- one change, without reading the channel again ----
// An ordinary message, how far it is with a bot and what waits for a bot are put in
// place as the event tells them. Only the text is read, for that message alone: it can
// be stored encrypted. Whatever touches more than that (cards, tasks, approvals, notices,
// a message that changed, an event that doesn't fit) still reads everything, and so does
// tick() once a minute, for what no event told.
const news = { timer: null, ids: new Set(), log: [], deliveries: [], coming: new Set() }; // coming: messages whose text is being read
const applies = ({ new: row, errors }) => !!row?.id && row.channel_id === S.shown && S.shown === S.channelId && !errors?.length && !S.at && !S.downSince && !loads && !reading() && !pendingRead.wanted;
const columns = (row, names) => Object.fromEntries(names.split(",").map((k) => [k, row[k] ?? null]));
const isPlain = (id) => news.coming.has(id) || S.messages.find((m) => m.id === id)?.type === "text";
const applySoon = () => { news.timer ??= setTimeout(applyNews, 50); };
function messageChanged(change) {
  const { eventType, new: m } = change;
  if (eventType === "INSERT" && !document.hidden) sawWorkspace(60000);
  // A request for approval, its decision, and a late answer: the list of work hears of no other channel's until the next read of everything.
  if (m?.type === "approval_request" || m?.meta?.event || (m?.reply_to_id && S.work?.waits.some((x) => x.message_id === m.reply_to_id))) workSoon();
  if (m?.thread_root_id && eventType === "INSERT" && m.channel_id === S.channelId) { threadChanged(change); return; }
  if (!applies(change) || eventType !== "INSERT" || m.type !== "text" || m.sender_kind === "system" || m.meta?.event
    || (S.messages.some((x) => x.id === m.reply_to_id) && !isPlain(m.reply_to_id))) { refreshSoon(); return; }
  news.ids.add(m.id); news.coming.add(m.id); applySoon();
}
function logChanged(change) {
  const root = answersOf(change.new?.message_id);
  if (root && applies(change)) { if (threadPane()?.thread === root) threadSoon(root); return; } // of a closed one, nothing of it shows
  if (!applies(change) || change.eventType !== "INSERT" || !isPlain(change.new.message_id)) { refreshSoon(); return; }
  news.log.push(columns(change.new, LOG)); applySoon();
}
function deliveryChanged(change) {
  if (!applies(change) || !(isPlain(change.new.message_id) || answersOf(change.new.message_id))) { refreshSoon(); return; }
  news.deliveries.push(columns(change.new, DELIVERY)); applySoon();
}
// An answer in a thread: the channel shows only how many there are. The open thread is read again, of the others the rows.
const threadNews = { timer: null, again: null, roots: new Set(), said: [], in: new Map() }; // in: which thread an answer that came is in, of the last 200
const answersOf = (id) => threadNews.in.get(id) ?? (threadPane()?.messages.some((m) => m.id === id && m.thread_root_id) ? threadPane().thread : null);
const threadSoon = (root) => { threadNews.roots.add(root); threadNews.timer ??= setTimeout(applyThreads, 50); };
function threadChanged(change) {
  const m = change.new, root = m.thread_root_id;
  if (!threadsHere(m.channel_id)) { refreshSoon(); return; }
  threadNews.in.set(m.id, root);
  if (threadNews.in.size > 200) threadNews.in.delete(threadNews.in.keys().next().value); // what comes later about that one only costs a full read
  if (m.sender_kind !== "system" && !(m.sender_kind === "human" && m.sender_user_id === S.session.user.id)) threadNews.said.push(m);
  if (!applies(change)) refreshSoon();
  threadSoon(root);
}
async function applyThreads() {
  const roots = [...threadNews.roots], said = threadNews.said, ch = S.channelId, open = threadPane(), other = roots.filter((id) => id !== open?.thread);
  Object.assign(threadNews, { timer: null, roots: new Set(), said: [] });
  try {
    const [about] = await Promise.all([other.length ? readThreads(ch, other) : null, open && roots.includes(open.thread) && readThread(open)]);
    if (S.shown !== ch || S.channelId !== ch) return;
    if (about) {
      const threads = new Map(S.threads);
      for (const id of other) if (about.has(id)) threads.set(id, about.get(id)); else threads.delete(id);
      S.threads = threads;
    }
    redraw(); ensureUrls();
    // The open one tells of its own (noteArrivals). Of the others only what calls this person, and was not read meanwhile.
    const read = (m) => [about.get(m.thread_root_id).seen_at, seenTo.get(keyOf(ch, m.thread_root_id))?.created_at].some((at) => m.created_at <= at);
    const calls = await callsMe(said.filter((m) => m.channel_id === ch && about?.has(m.thread_root_id) && !read(m)));
    if (!calls.length || S.channelId !== ch) return;
    if (!S.push?.arrived(calls.map(() => true), ch, calls[0].thread_root_id)) window.dispatchEvent(new Event("botdle:message"));
    (threadPane() ?? S).$("arrived").textContent = t("thread.arrived");
  } catch (e) {
    if (!S.session) return;
    console.error(e); refreshSoon();
    // That read brings the rows, but tells of nothing: what was not told yet is tried again, also while the page is hidden.
    for (const m of said) if (other.includes(m.thread_root_id)) { threadNews.said.push(m); threadNews.roots.add(m.thread_root_id); }
    clearTimeout(threadNews.again);
    threadNews.again = setTimeout(() => { if (S.session) applyThreads(); }, 15000);
  }
}
async function applyNews() {
  const { log, deliveries } = news, ids = [...news.ids], sub = S.realtime;
  Object.assign(news, { timer: null, ids: new Set(), log: [], deliveries: [] });
  const add = (old, more, order) => [...old.filter((x) => !more.some((y) => y.id === x.id)), ...more].sort(order);
  // At once, in the order they came: a later one must not be undone by one that waits for its text.
  Object.assign(S, { log: add(S.log, log, (a, b) => a.id - b.id),
    deliveries: add(S.deliveries, [...new Map(deliveries.map((x) => [x.id, x])).values()], () => 0).filter((x) => x.state === "dispatched") });
  let fresh = [], quoted = [];
  try {
    if (ids.length) {
      fresh = await unseal(S.channelId, await askMessages((q) => q.in("id", ids)));
      quoted = await readQuoted([...S.messages, ...fresh]);
    }
  } catch (e) { console.error(e); fresh = []; } finally { for (const id of ids) news.coming.delete(id); }
  if (S.realtime !== sub) return; // another channel, or a new connection: that one reads everything
  if (fresh.length < ids.length || S.at || loads || reading() || pendingRead.wanted) { refreshSoon(); return; } // a read that runs may have begun before this
  const less = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const messages = add(S.messages, fresh, (a, b) => less(a.created_at, b.created_at) || less(a.id, b.id)); // as readMessages() sorts them
  if (fresh.length) noteArrivals(S.channelId, null, messages, Date.now(), true, { quoted, approvals: [], admin: false }); // plain text only
  Object.assign(S, { messages, quoted: new Map([...S.quoted, ...quoted]) });
  emptyOutbox();
  redraw();
  if (fresh.some((m) => m.attachments?.length)) ensureUrls();
}
// A connection changed. The event carries the whole row (what this person may
// select), so a check-in shows at once and needs no reading.
function connectorChanged({ new: row }) {
  const known = row?.id && S.connectors.some((c) => c.id === row.id);
  if (!known || reading()) { refreshSoon(true); return; }
  setConnectors(S.connectors.map((c) => c.id === row.id ? { ...c, ...row } : c));
  redraw();
}
function subscribe() {
  const old = S.realtime;
  const ch = S.channelId, ws = S.workspace.id;
  S.subscribedAt = Date.now();
  S.downSince ||= S.subscribedAt;
  S.follow.live = false;
  // A new name every time: leaving the old subscription must not take a new
  // one of the same name with it.
  const sub = sb.channel(`botdle-${ch}-${crypto.randomUUID()}`);
  S.realtime = sub;
  if (old) sb.removeChannel(old);
  if (ch) sub.on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `channel_id=eq.${ch}` }, messageChanged)
    .on("postgres_changes", { event: "*", schema: "public", table: "message_state_log", filter: `channel_id=eq.${ch}` }, logChanged)
    .on("postgres_changes", { event: "*", schema: "public", table: "delivery_events", filter: `channel_id=eq.${ch}` }, deliveryChanged);
  sub.on("postgres_changes", { event: "*", schema: "public", table: "connectors", filter: `workspace_id=eq.${ws}` }, connectorChanged)
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "workspaces", filter: `id=eq.${ws}` }, ({ new: row }) => { if (row?.name) setWsName(row.name); })
    .on("postgres_changes", { event: "*", schema: "public", table: "agents", filter: `workspace_id=eq.${ws}` }, () => refreshSoon(true))
    // Deletes don't pass a filter; the timed read in tick() finds those.
    .on("postgres_changes", { event: "*", schema: "public", table: "channels", filter: `workspace_id=eq.${ws}` }, () => refreshSoon(true))
    // "SUBSCRIBED" only says that the channel is open. Whether the changes above will
    // come is said here, a moment later: refused, there is silence.
    .on("system", {}, ({ extension, status, message }) => {
      if (extension !== "postgres_changes" || S.realtime !== sub) return;
      if (status === "error") down(message); else if (S.downSince) up();
    });
  // Who is in changed, and with it the key. The table is there where the server knows such channels.
  if (channelById(ch)?.e2e) sub.on("postgres_changes", { event: "*", schema: "public", table: "e2e_channels", filter: `channel_id=eq.${ch}` }, () => refreshSoon());
  const down = (why) => { S.downSince ||= Date.now(); S.follow.live = false; console.warn("realtime:", why); };
  // Up, for the first time or again: read what happened while it was not.
  const up = () => { S.downSince = 0; refreshSoon(true); if (S.guardFor && (S.guard?.failed || S.guardDone !== S.guardRun)) loadGuard(); };
  // Join as the person who is signed in. The first time supabase-js still holds the key
  // of the page, with which nobody may read these tables, and after a sleep a token that
  // has run out; this gets the one of now. Without one it is tried all the same.
  Promise.resolve().then(() => { renewNow(); return sb.realtime.setAuth(); }).catch((e) => console.warn("realtime:", e)).then(() => {
    if (S.realtime !== sub) return; // replaced meanwhile
    sub.subscribe((status) => {
      if (S.realtime !== sub) return;
      if (status === "SUBSCRIBED") up(); else down(status);
    });
  });
}
// Every 5 seconds while the page is visible: let health go stale on time (a
// bot that stops sends nothing), read everything once a minute for what is not
// pushed (every 15 seconds while the live connection is down), and start over
// when it stays down. Hidden, only the live connection is kept: a sound has to tell of a message then, and
// supabase-js doesn't connect again by itself while the page is hidden.
function tick() {
  if (document.hidden && S.session && S.downSince) { renewNow(); sb.realtime.connect(); } // as the person, not with the key of the page
  if (!S.session || !S.workspace || document.hidden) return;
  stillSignedIn(300000);
  sawWorkspace(60000); // what comes in the other channels doesn't say so here
  if (Date.now() - S.planAt >= 300000) loadPlan(); else { renderPlan(); renderPlanSheet(); } // an introductory price may have ended
  if (S.downSince && S.channelId && Date.now() - Math.max(S.downSince, S.subscribedAt) > 30000) subscribe();
  if (Date.now() - S.refreshedAt >= (S.downSince ? 15000 : 60000)) refreshSoon(true);
  else {
    if (pendingRead.wanted) refreshSoon(); // it was held by a read that hangs
    redraw();
  }
  lookWakes();
}
// `at`: open it at the messages from around then.
// One that was open before is there at once, at what came since it was seen, else at its newest
// message, also when it was left further up. Of several opened quickly after each other the last one counts.
async function openChannel(id, at = null) {
  noteSeen(); // before the list of work closes: what came under it was not seen
  // From that list back to the channel under it. It was read all the time, so nothing has to be read now.
  if (leaveWork() && id === S.channelId && S.shown === id && !S.stale && !S.at && !at && !loads) {
    lookUnread(seenTo.get(id) ?? null); findUnread(); S.unread.looking = false; S.opening = true; unmark(); redraw();
    if (!toUnread()) toBottom(true);
    return;
  }
  const turn = openChannel.turn = (openChannel.turn ?? 0) + 1, other = id !== S.channelId, was = $("channels").querySelector(".active button")?.getBoundingClientRect();
  if (other) { awaited = null; closePanes(); keepDraft(); shutViewer(); S.quotesOpen.clear(); keepChannel(); } // what was typed stays in its channel, and so does a file
  S.channelId = id; S.opening = true;
  lookUnread(at ? null : seenTo.get(id) ?? null);
  setAddress(id);
  const past = !other && S.at; // what is there are older messages
  S.at = at;
  if (!at) unmark(); // not on the way to a message (anymore)
  if (other) takeChannel();
  if (!past) findUnread();
  bringBack();
  S.first = !at;
  closeEmoji(); closeMsgMenu();
  redraw(); // what is in the box goes there, also while it is still being read
  S.push?.looks();
  if (other) { slideTo(was); if (S.shown) comeIn(); }
  if (S.shown && !at) { if (!toUnread()) toBottom(true); ensureUrls(); }
  try { await loadChannel(); } catch (e) {
    if (turn === openChannel.turn) { readFailed(); S.refreshedAt = Date.now() - 45000; subscribe(); } // both read again
    throw e;
  }
  if (turn !== openChannel.turn) return;
  redraw();
  subscribe();
  ensureUrls();
  if (!document.hidden) sawWorkspace(60000);
  if (!wsMenu.known) readWorkspaces(); // so that the menu has them all when it opens
}
const TURN = 200; // ms, for a change of channel. What moves is there from the start and can be read
function comeIn() {
  comeIn.now?.cancel();
  comeIn.now = calm() ? null : $("messages").animate?.([{ opacity: .4, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: TURN, easing: OUT });
}
// The mark of the open channel in the list goes from the one before to this one.
function slideTo(was) {
  const btn = $("channels").querySelector(".active button"), now = btn?.getBoundingClientRect();
  if (!was?.height || !now?.height || was.top === now.top || calm() || !btn.animate) return;
  btn.animate([{ transform: `translateY(${was.top - now.top}px)` }, { transform: "none" }], { duration: TURN, easing: OUT, pseudoElement: "::before" });
  btn.animate([{ color: "var(--on-sidebar)" }, {}], { duration: TURN, easing: OUT });
}

// ---------------------------------------------------------------------------
// the list of work: tasks of all channels, and what else waits for this person
// ---------------------------------------------------------------------------
// The database says how each task stands (task_list) and what else waits (waiting_on_me); here it is only shown. It is in
// memory only, as the messages are. It lies over the conversation, which stays laid out under it, unseen: where someone was
// reading, the draft and the files are the same when they come back.
// off: the database has no such functions yet, and nothing of this shows. again: something changed while it was read.
// noQuota: the database knows of no limit. run: which reads still count. due: when the timer ends. readAt: when the last read began. sub: its own live connection. going: ids of tasks with a change on its way.
// goals: made here, maybe without a task yet: the database names a goal only with a task.
const WAITS_MOST = 100, OPEN_MOST = 500, DONE_MOST = 200; // as many as those two give
const work = { open: false, off: false, failed: null, busy: false, again: false, timer: null, due: 0, readAt: 0, run: 0, noQuota: false, sub: null, going: new Set(), goals: [] };
const NO_FUNCTION = ["PGRST202", "42883"];
function openWork() {
  closeMenu();
  if (work.open || work.off) return;
  closePanes(); shutViewer(); closeEmoji(); closeMsgMenu();
  const at = document.activeElement, lost = !at || at === document.body || $("talk").contains(at);
  work.open = true;
  showWork();
  $("work").scrollTop = 0;
  if (lost) $("work").focus({ preventScroll: true });
  if (!S.work || work.timer) readWork();
}
// True when it was open. Whatever leads to a channel comes through here.
function leaveWork() {
  if (!work.open) return false;
  work.open = false;
  goToWork.turn = (goToWork.turn ?? 0) + 1; // a message that is still being looked up doesn't lead anywhere anymore
  showWork();
  return true;
}
function putWork() { $("talk").inert = work.open; $("channel").classList.toggle("working", work.open); $("work").hidden = !work.open; }
function showWork() { putWork(); renderNotes(); renderChannels(); renderChannelHead(); renderWork(); S.push?.looks(); }
function clearWork() {
  clearTimeout(work.timer);
  if (work.sub) sb.removeChannel(work.sub);
  Object.assign(work, { open: false, off: false, failed: null, busy: false, again: false, timer: null, due: 0, readAt: 0, run: work.run + 1, noQuota: false, sub: null, going: new Set(), goals: [] });
  S.work = null;
  putWork();
  $("work-groups").replaceChildren(); $("work-none").replaceChildren(); drawNoWork.says = "";
  drawQuota(); $("task-add-full").textContent = $("task-add-msg").textContent = "";
  countWork(0);
  for (const id of ["task-sheet", "task-add-sheet"]) closeSheet(id);
}
// Changes that come together become one read. While neither the list nor a task is open only the number shows, and where bots
// report all the time it is read at most every ten seconds. Hidden, it waits: catchUp() reads everything.
function workSoon() {
  if (work.off || document.hidden) return;
  const now = Date.now(), due = work.open || $("task-sheet").open ? now + 1000 : Math.max(now + 1000, Math.min(work.readAt, now) + 10000);
  if (work.timer && work.due <= due) return;
  clearTimeout(work.timer);
  Object.assign(work, { timer: setTimeout(readWork, due - now), due });
}
// After a change of one's own. What is still on its way was read before it, and would undo it here.
function readWorkAgain() { work.run++; work.busy = false; readWork(); }
async function readWork() {
  clearTimeout(work.timer); work.timer = null;
  if (work.off || !S.session || !S.workspace) return;
  if (work.busy) { work.again = true; return; }
  const run = work.run, args = { p_workspace_id: S.workspace.id };
  Object.assign(work, { busy: true, again: false, readAt: Date.now() });
  const ask = async (name) => { try { return { rows: must(await within(20000, sb.rpc(name, args))) ?? [] }; } catch (failed) { return { failed }; } };
  const [tasks, waits, quota] = await Promise.all([ask("task_list"), ask("waiting_on_me"), work.noQuota || !countsTasks() ? { rows: null } : ask("task_quota")]);
  if (run !== work.run) return; // for someone who has left, or from before a change made here
  work.busy = false;
  if (NO_FUNCTION.includes(tasks.failed?.code)) { work.off = true; S.work = null; leaveWork(); renderAll(); return; } // a database from before it
  if (NO_FUNCTION.includes(waits.failed?.code)) { delete waits.failed; waits.rows = []; }
  if (NO_FUNCTION.includes(quota.failed?.code)) { work.noQuota = true; quota.rows = null; }
  work.failed = tasks.failed ?? waits.failed ?? null;
  if (work.failed) console.warn("work:", work.failed.code ?? "", work.failed.message);
  if (tasks.rows) S.work = { tasks: tasks.rows, waits: waits.rows ?? S.work?.waits ?? [], quota: quota.rows === undefined ? S.work?.quota ?? null : quotaOf(quota.rows) };
  renderNotes(); renderWork();
  if (S.messages.some((m) => m.task_listed === false)) redraw(); // one may be in the list now
  if (S.work) hearWork();
  if ($("task-sheet").open) refreshTask();
  if ($("task-add-sheet").open) drawAddTask();
  if (work.again) workSoon();
}
// Asked while someone waits for the answer, so not for long: "add" can't be pressed meanwhile.
const askQuota = async () => quotaOf(must(await within(5000, sb.rpc("task_quota", { p_workspace_id: S.workspace.id }))));
// As the hub says it: { used, limit, plan } to the owner, { full } to the others. null: no limit, or limits are off.
const quotaOf = (x) => typeof x?.full === "boolean" ? { full: x.full }
  : !(x?.limit >= 0 && x.used >= 0) ? null : myWorkspace() ? { ...x, full: x.used >= x.limit } : { full: x.used >= x.limit };
const fullNow = () => S.work?.quota?.full ? S.work.quota : null;
// Live, over all channels: that some task changed, and that a message failed. Only a sign to read the list again. On its own
// connection: a server without this table would refuse all that is asked for together with it. When it goes down, the
// next read of everything (tick) starts another.
function hearWork() {
  if (work.sub) return;
  const ws = S.workspace.id, sub = work.sub = sb.channel(`botdle-work-${ws}-${crypto.randomUUID()}`);
  const down = (why) => { if (work.sub !== sub) return; work.sub = null; console.warn("realtime, work:", why); sb.removeChannel(sub); };
  sub.on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter: `workspace_id=eq.${ws}` }, () => workSoon())
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "message_state_log", filter: "state=in.(failed,timeout)" }, ({ new: row }) => { if (!row?.workspace_id || row.workspace_id === ws) workSoon(); })
    // A deleted task is told by its note in the log: deletes don't pass a filter.
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "message_state_log", filter: "component=eq.owner" }, ({ new: row }) => { if (!row?.workspace_id || row.workspace_id === ws) workSoon(); })
    // Only now changes are told: what happened since the list was read is in the next one.
    .on("system", {}, ({ extension, status, message }) => { if (extension === "postgres_changes" && work.sub === sub) { if (status === "error") down(message); else workSoon(); } });
  Promise.resolve().then(() => sb.realtime.setAuth()).catch((e) => console.warn("realtime:", e)).then(() => {
    if (work.sub === sub) sub.subscribe((status) => { if (status !== "SUBSCRIBED") down(status); });
  });
}
// ---- what is in it ----
const isMe = (id) => !!id && id === S.session.user.id;
// Something went wrong: it is open again, or its message failed or timed out.
const taskFailed = (x) => ["open", "doing"].includes(x.state) && !!x.reason_code;
const waitsForMe = (x) => x.state === "review" || taskFailed(x) ? isMe(x.confirm_user_id) : x.state === "blocked" && isMe(x.waiting_user_id);
// As private.task_require_manager. Of a task that nobody has, anyone who may post can do more.
const runsTask = (x) => isMe(x.added_by_user_id) || isMe(x.confirm_user_id) || runsWorkspace();
// It waits for this person, who can't send it back: they answer where it was said.
const answersThere = (x) => x.state === "blocked" && waitsForMe(x) && !runsTask(x);
const mayGive = (x) => x.state !== "done" && (x.state === "open" || runsTask(x));
const taskOf = (messageId) => S.work?.tasks.find((x) => x.source_message_id === messageId || x.message_id === messageId);
const newest = (a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
// A row: { id, kind: "task", "message" or "approval", at, x: as the database gives it }.
function workItems() {
  const here = (x) => S.channels.some((c) => c.id === x.channel_id); // not of one that is archived or can't be read
  const tasks = (S.work?.tasks ?? []).filter(here), given = new Set(tasks.flatMap((x) => [x.source_message_id, x.message_id]));
  return [...tasks.map((x) => ({ id: x.task_id, kind: "task", at: x.state_at, x })),
    // The two were read one beside the other: what became a task in between is that task.
    ...(S.work?.waits ?? []).slice(0, WAITS_MOST).filter((x) => here(x) && !given.has(x.message_id)).map((x) => ({ id: x.message_id, kind: x.kind, at: x.at, x }))];
}
// What waits for me, then by goal, the one with the latest change first; what has no goal last. Nothing is in two of them.
function workGroups() {
  const items = workItems(), mine = items.filter((i) => i.kind !== "task" || waitsForMe(i.x)), by = new Map();
  for (const i of items.filter((i) => !mine.includes(i)).sort((a, b) => (a.x.state === "done") - (b.x.state === "done") || newest(a, b))) {
    const key = i.x.goal_id ?? "none";
    if (!by.has(key)) by.set(key, { key, title: i.x.goal_id ? i.x.goal_name ?? t("message.unreadable") : t("work.nogoal"), rows: [], done: [] });
    by.get(key)[i.x.state === "done" ? "done" : "rows"].push(i);
  }
  const rank = (i) => (i.kind === "approval" ? 3 : i.kind === "message" || taskFailed(i.x) ? 2 : i.x.state === "blocked" ? 1 : 0);
  return [...(mine.length ? [{ key: "you", title: t("work.you"), rows: mine.sort((a, b) => rank(a) - rank(b) || newest(a, b)), done: [] }] : []),
    ...[...by.values()].sort((a, b) => (a.key === "none") - (b.key === "none"))];
}
// ---- its words ----
// What a bot wrote of a task calls a person by the id: here by the name.
const sayNames = (text, name = (id) => `@${personName(id)}`) => (text ?? "").replace(/<@([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})>/gi, (_, id) => name(id.toLowerCase()));
// The first line that says something, without the names it starts with and without marks: what a message is about.
function firstLine({ body, files = [] }, name) {
  const text = body === UNREADABLE ? "" : unmarked(sayNames(body, name).replace(/^\s*```.*$/gm, ""));
  const known = new Set(["all", ...[...S.agents, ...S.goneAgents].map((a) => a.handle?.toLowerCase())]);
  let rest = text;
  for (let m; (m = /^\s*[@\uFF20]([A-Za-z0-9][A-Za-z0-9_-]*)(?!['\u2019])[\s,\uFF0C\u3001:\uFF1A]*/.exec(rest)) && known.has(m[1].toLowerCase());) rest = rest.slice(m[0].length);
  const first = (s) => s.split("\n").map((l) => l.replace(/^\s*(#{1,6}|[-*>])\s+/, "").replace(/\s+/g, " ").trim()).find(Boolean);
  return first(rest) ?? first(text) ?? files.join(t("list.comma"));
}
// Of a 🔒 channel never anything, whatever the server sent or was opened here.
const workTitle = ({ kind, x }) => isLocked(x.channel_id) ? t("work.locked") : kind === "task" ? sayNames(x.title) || t("message.unreadable")
  : firstLine(kind === "approval" ? { ...x, body: channelLine(x.body ?? "") } : x) || t(x.body === UNREADABLE ? "message.unreadable" : kind === "approval" ? "card.approval_request" : "body.label");
const taskPillOf = (x) => pill(x.state === "review" ? [isMe(x.confirm_user_id) ? t("work.review.you") : t("work.review", { who: personName(x.confirm_user_id) }), "you"]
  : { open: [t("work.open"), ""], doing: [t("work.doing"), "warn"], blocked: [t("work.blocked"), "bad"], done: [t("work.done"), "ok"] }[x.state]);
const taskBot = (x) => !x.agent_id ? null : S.agents.some((a) => a.id === x.agent_id) || S.goneAgents.some((a) => a.id === x.agent_id) ? botName(x.agent_id) : `@${x.agent_handle}`;
const whyOf = (code) => t(`why.${REASONS.includes(code) ? code : "other"}`);
// Why it does not go on, or null. In the words of the line under a message.
function taskWhy(x) {
  if (x.state === "blocked") return { cls: "fail", say: [sayNames(x.reason), " · ", isMe(x.waiting_user_id) ? t("work.waits.you") : t("work.waits", { who: x.waiting_agent_id ? botName(x.waiting_agent_id) : personName(x.waiting_user_id) })] };
  if (x.state === "review") return x.handed_in === "reply" ? { cls: "", say: t("work.replied") } : null;
  if (taskFailed(x)) return { cls: "fail", say: ["✗ ", x.state === "open" ? t("work.returned", { why: whyOf(x.reason_code) }) : t("chain.failed", { state: stepLabel(x.reason_code === "processing_timeout" ? "timeout" : "failed"), why: whyOf(x.reason_code) })] };
  return null;
}
// Its bot is not there: while it should be at work, that is worth a word.
function botAway(x) {
  const a = x.state === "doing" && S.agents.find((a) => a.id === x.agent_id), h = a && botHealth(a);
  return h && (!h.online || h.authFailed) ? h.label : null;
}
const namesOf = (who) => who.length > 6 ? `${who.slice(0, 5).join(" ")} ${t("work.others", { n: who.length - 5 })}` : who.join(" ");
// Of a message only the bots that failed: those of which the same is said stand together.
function failedBots(bots) {
  const says = new Map();
  for (const b of bots) if (["failed", "timeout"].includes(b.state)) {
    const { summary } = failure(b.state, b.reason, b.sealed);
    says.set(summary, [...says.get(summary) ?? [], botName(b.agent_id)]);
  }
  return [...says].map(([say, who]) => el("span", { class: "work-why fail" }, "✗ ", el("b", {}, namesOf(who)), " ", say));
}
// Whom a stuck task can go to with one press: a bot that was given it too and is there, first one that has answered.
const otherBot = (x) => x.also.filter((o) => o.replied || ["open", "done"].includes(o.state)).sort((a, b) => b.replied - a.replied)
  .map((o) => S.agents.find((a) => a.id === o.agent_id)).find((a) => a && botHealth(a).online);
// ---- one row ----
// The buttons under a row, as [what, words, class]. The rest is in the task's own window.
function workActs({ kind, x }) {
  if (kind === "message") return isLocked(x.channel_id) ? [] : [["add", t("work.add")]];
  if (kind !== "task" || !waitsForMe(x)) return [];
  if (x.state === "review") return runsTask(x) ? [["done", t("work.do.done"), "primary"], ["return", t("work.do.return")]] : [];
  if (x.state === "blocked") return runsTask(x) ? [["answer", t("work.do.answer")]] : [];
  const to = otherBot(x);
  return !mayGive(x) ? [] : to ? [["give", t("work.do.give", { who: `@${to.handle}` })]] : [["pick", t("work.do.pick")]];
}
// The first button stays the one it was, also when it says something else or goes to another group: a press or the
// keyboard on it is not lost.
function workRow(item, was) {
  const { id, kind, x, at } = item, li = was ?? el("li", { "data-id": id }, el("button", { type: "button", class: "work-row", "data-do": "go" }));
  const c = channelById(x.channel_id), away = kind === "task" && botAway(x), why = kind === "task" && taskWhy(x), bots = kind === "task" ? [taskBot(x)] : kind === "approval" ? x.bots.map((b) => botName(b.agent_id)) : [];
  const now = el("span", {}, el("span", { class: "work-what" }, workTitle(item)), " ",
    kind === "message" ? failedBots(x.bots) : null, why ? [el("span", { class: `work-why ${why.cls}` }, why.say), " "] : null,
    kind === "task" && answersThere(x) ? [el("span", { class: "work-why" }, t("work.reply")), " "] : null,
    el("span", { class: "work-how" }, kind === "message" ? null : [kind === "task" ? taskPillOf(x) : pill([t("approval.pending"), "warn"]), " "],
      bots.filter(Boolean).map((b) => [el("b", {}, b), " "]), away ? [el("span", { class: "stuck" }, away), " "] : null,
      el("span", { class: "work-channel" }, hashName(c)), pausedPill(c), " ", el("time", { datetime: at }, ago(at))));
  if (!li.firstChild.firstChild?.isEqualNode(now)) li.firstChild.replaceChildren(now);
  const label = t("work.more", { title: workTitle(item) }), going = work.going.has(id) && "true", acts = workActs(item);
  const rest = [kind === "task" ? el("button", { type: "button", class: "icon-btn work-more", "data-do": "more", "aria-haspopup": "dialog", "aria-label": label, title: t("work.details") }, icon("more")) : null,
    acts.length ? el("div", { class: "work-acts" }, acts.map(([what, words, cls = ""]) => el("button", { type: "button", class: `small-btn ${cls}`, "data-do": what, "aria-disabled": going }, words))) : null].filter(Boolean);
  const had = [...li.children].slice(1);
  if (had.length !== rest.length || !rest.every((n, i) => n.isEqualNode(had[i]))) li.replaceChildren(li.firstChild, ...rest);
  return li;
}
async function workPressed(e) {
  const button = e.target.closest("[data-do]"), id = button?.closest("li").dataset.id, item = id && workItems().find((i) => i.id === id);
  if (!item || button.getAttribute("aria-disabled") === "true") return;
  // Once it is done its row leaves (changeTask() says when), and the next one comes under the finger: the second of two presses is not for that one.
  if (e.detail && ["done", "return", "give"].includes(button.dataset.do)) {
    const was = workPressed.last, now = workPressed.last = { id, at: performance.now(), x: e.clientX, y: e.clientY };
    if (was && was.id !== id && (work.going.has(was.id) || now.at - was.at < 1000) && Math.hypot(now.x - was.x, now.y - was.y) < 24) { workPressed.last = was; return; }
  }
  const { x, kind } = item;
  const run = { go: () => goToWork(item), more: () => openTask(x), pick: () => openTask(x, "task-bot"), answer: () => openTask(x, "task-note"),
    add: () => openAddTask({ id: x.message_id, channel_id: x.channel_id, body: x.body, attachments: (x.files ?? []).map((name) => ({ name })) }),
    done: () => changeTask(x, "decide", { decision: "done" }), return: () => changeTask(x, "decide", { decision: "return" }),
    give: () => { const to = otherBot(x); return to && changeTask(x, "give", { agent_id: to.id }); } };
  if (kind) await run[button.dataset.do]();
}
// To the message it came from. When that was written is not in the list, and says where to read.
async function goToWork({ kind, x }) {
  const id = kind === "task" ? x.source_message_id : x.message_id, turn = goToWork.turn = (goToWork.turn ?? 0) + 1;
  const place = () => [openChannel.turn, work.open, $("task-sheet").open && task.x?.task_id].join(), from = place();
  const moved = () => turn !== goToWork.turn || !S.session || place() !== from; // another row was pressed, or they went somewhere else
  let m = kind === "task" ? S.messages.find((m) => m.id === id) : { id, channel_id: x.channel_id, created_at: x.created_at, thread_root_id: x.thread_root_id };
  try { m ??= must(await sb.from("messages").select("id,channel_id,created_at,thread_root_id").eq("id", id))[0]; } catch (err) { if (!moved()) toast(t("load.failed", { why: friendly(err) })); return; }
  if (moved()) return;
  if (!m) { toast(t("reply.gone")); return; }
  closeSheet("task-sheet"); closeMenu();
  await goTo(m, true);
}
// One change of a task by the hub, which answers with how it stands now. Null when it did not go through.
async function changeTask(x, what, body) {
  const id = x.task_id, me = S.session.user.id;
  if (work.going.has(id)) return null;
  work.going.add(id); renderWork(); drawTask();
  let now = null;
  try {
    now = await hub(`/owner/tasks/${id}/${what}`, body);
    if (S.session?.user.id !== me) return null;
    putTask(now, x);
    // The bot could not take it back: that it went to nobody is not what was pressed.
    if (body.decision === "return" && now.state === "open" && now.reason_code) toast(t("work.returned", { why: whyOf(now.reason_code) }));
  } catch (err) {
    if (S.session?.user.id !== me) return null;
    toast(t("work.failed", { why: friendly(err) }));
  } finally { work.going.delete(id); }
  if (workPressed.last?.id === id) workPressed.last.at = performance.now(); // its row leaves now
  renderWork(); drawTask(); readWorkAgain();
  return now;
}
// was: how it stood before, null when it is new. x: null when it is deleted. The owner's number of the plan follows at once, the next read says it again.
function putTask(x, was) {
  const more = (!!x && x.state !== "done") - (!!was && was.state !== "done"), quota = S.work?.quota;
  if (S.work) S.work = { ...S.work, quota: quota?.limit === undefined ? quota : quotaOf({ ...quota, full: undefined, used: quota.used + more }), tasks: [...(x ? [x] : []), ...S.work.tasks.filter((y) => y.task_id !== (x ?? was).task_id)] };
  if (x && task.x?.task_id === x.task_id) task.x = x;
}
// ---- drawing it ----
function countWork(n) {
  const count = $("work-count"), says = n ? n > 99 ? t("work.count.many") : t("work.count", { n }) : "";
  if (count.dataset.says === says) return;
  count.dataset.says = says;
  count.hidden = !n;
  count.replaceChildren(...(n ? [el("span", { "aria-hidden": "true" }, n > 99 ? "99+" : n), el("span", { class: "sr" }, says)] : []));
  $("menu").classList.toggle("waits", n > 0); // on a phone the side bar is put away
  $("menu-count").hidden = !n;
  $("menu-count").textContent = n > 99 ? "99+" : n || "";
  $("menu-waits").textContent = says;
}
function renderWork() {
  const open = $("work-open"), groups = workGroups();
  open.hidden = work.off;
  if (work.open) open.setAttribute("aria-current", "true"); else open.removeAttribute("aria-current");
  countWork(groups[0]?.key === "you" ? groups[0].rows.length : 0);
  if (work.open) drawWork(groups);
}
function workGroup({ key }) {
  return el("section", { class: "work-group", "data-group": key, "aria-labelledby": `work-h-${key}` }, el("h2", { id: `work-h-${key}` }), el("ul"),
    el("details", {}, el("summary"), el("ul")));
}
function drawWork(groups) {
  const view = $("work"), box = $("work-groups"), top = view.getBoundingClientRect().top, old = [...box.querySelectorAll("li")], was = new Map(old.map((li) => [li.dataset.id, li]));
  const on = view.contains(document.activeElement) ? document.activeElement : null, row = on?.closest("li"), at = old.indexOf(row);
  // Further down, what is being read stays in place when rows come and go above it.
  const read = view.scrollTop > 0 ? old.map((li) => ({ li, ul: li.parentNode, box: li.getBoundingClientRect() })).filter((x) => x.box.bottom > top) : [];
  const had = new Map([...box.children].map((n) => [n.dataset.group, n]));
  const put = (list, items) => {
    const next = items.map((i) => workRow(i, was.get(i.id))), stays = new Set(next);
    for (const li of [...list.children]) if (!stays.has(li)) li.remove();
    next.forEach((li, i) => { if (list.children[i] !== li) list.insertBefore(li, list.children[i] ?? null); });
  };
  const next = groups.map((g) => {
    const n = had.get(g.key) ?? workGroup(g), [head, rows, done] = n.children;
    if (head.textContent !== g.title) head.textContent = g.title;
    rows.hidden = !g.rows.length; put(rows, g.rows);
    done.hidden = !g.done.length; put(done.lastChild, g.done);
    const count = t("work.done.count", { n: g.done.length });
    if (done.firstChild.textContent !== count) done.firstChild.textContent = count;
    return n;
  });
  for (const n of [...box.children]) if (!next.includes(n)) n.remove();
  next.forEach((n, i) => { if (box.children[i] !== n) box.insertBefore(n, box.children[i] ?? null); });
  drawQuota();
  const tasks = S.work?.tasks ?? [], done = tasks.filter((x) => x.state === "done").length;
  $("work-most").replaceChildren(...[[S.work?.waits.length > WAITS_MOST, "waits", WAITS_MOST], [tasks.length - done >= OPEN_MOST, "open", OPEN_MOST], [done >= DONE_MOST, "done", DONE_MOST]]
    .filter(([more]) => more).map(([, what, n]) => el("p", { class: "help" }, t(`work.most.${what}`, { n }))));
  drawNoWork(!groups.length);
  const mark = read.find((x) => x.li.parentNode === x.ul), moved = mark && mark.li.getBoundingClientRect().top - mark.box.top;
  if (moved) view.scrollTop += moved;
  if (!on || document.activeElement === on) return;
  // What the keyboard was on went to another group, or is gone: then its row, or the one in its place.
  const all = [...box.querySelectorAll("li")].filter((li) => !li.closest("details:not([open])"));
  const to = on.isConnected && !on.closest("details:not([open])") ? on : row && all.includes(row) ? row.querySelector(`[data-do="${on.dataset.do}"]`) ?? row.firstChild : all[Math.min(Math.max(at, 0), all.length - 1)]?.firstChild;
  (to ?? $("work-none").querySelector("button") ?? view).focus({ preventScroll: true });
}
// How much of the plan is taken, for its owner; when that is all, what then.
function drawQuota() {
  const q = S.work?.quota?.limit === undefined ? null : S.work.quota, box = $("work-quota"), full = $("work-full"), why = fullNow();
  // It counts for all workspaces of the owner: full, there may be fewer to finish here, or none.
  const more = !!q?.full && workItems().filter(({ kind, x }) => kind === "task" && x.state !== "done").length < q.used, says = q || why ? JSON.stringify([lang, q, more]) : "";
  if ((box.dataset.says ?? "") === says) return;
  box.dataset.says = says;
  box.hidden = !q; full.hidden = !why;
  box.replaceChildren(...(q ? [el("span", { "aria-hidden": "true" }, t("work.quota"), " ", el("b", {}, `${q.used} / ${q.limit}`)), el("span", { class: "sr" }, t("work.quota.sr", { n: q.used, limit: q.limit }))] : []));
  full.textContent = why ? fullSays(why) : "";
  $("work-unlisted").hidden = !more; $("work-unlisted").textContent = more ? t("work.unlisted") : "";
}
// In place of the rows: that there are none, that it is still being read, or that it can't be.
function drawNoWork(none) {
  const box = $("work-none"), c = channelById(), name = c && `${isLocked(c.id) ? "🔒 " : "#"}${c.name}`;
  const says = !none ? "" : JSON.stringify([lang, S.work ? name : work.failed ? friendly(work.failed) : null, !!S.work, !!fullNow()]);
  box.hidden = !none;
  if (says === drawNoWork.says) return;
  drawNoWork.says = says;
  const button = (label, onclick) => el("button", { type: "button", onclick }, label);
  box.replaceChildren(...(!none ? [] : S.work ? [icon("work"), el("p", {}, t(fullNow() ? "work.none.full" : "work.none")), c ? button(t("work.back", { channel: name }), () => chooseChannel(S.channelId).catch(console.error)) : ""]
    : work.failed ? [el("p", { class: "error" }, el("span", { "aria-hidden": "true" }, "⚠ "), t("load.failed", { why: friendly(work.failed) })), button(t("retry"), () => { work.failed = null; readWork(); renderWork(); })]
      : [el("p", { class: "wait" }, t("loading"))]));
}
// ---- what the two windows share ----
const goalsOf = (channel) => [...new Map([...(S.work?.tasks ?? []).filter((x) => x.channel_id === channel && x.goal_id && x.goal_name).map((x) => [x.goal_id, x.goal_name]),
  ...work.goals.filter((g) => g.channel === channel).map((g) => [g.id, g.name])])].sort((a, b) => a[1].localeCompare(b[1]));
const NEW_GOAL = "new";
// at: what the ids of its three nodes start with.
function fillGoals(at, channel, now) {
  const list = $(`${at}-goal`), opts = [["", t("work.nogoal")], ...goalsOf(channel), [NEW_GOAL, t("work.goal.new")]];
  list.replaceChildren(...opts.map(([value, name]) => el("option", { value }, name)));
  list.value = opts.some(([v]) => v === now) ? now : "";
  $(`${at}-new`).hidden = list.value !== NEW_GOAL;
}
function goalPicked(at) {
  const isNew = $(`${at}-goal`).value === NEW_GOAL;
  $(`${at}-new`).hidden = !isNew;
  if (isNew) $(`${at}-goal-name`).focus();
}
// The id of the goal that is picked, made first when it is a new one. Of the same name there is one already: that one.
async function pickedGoal(at, channel) {
  const value = $(`${at}-goal`).value, name = $(`${at}-goal-name`).value.replace(/\s+/g, " ").trim();
  if (value !== NEW_GOAL) return value || null;
  if (!name) { $(`${at}-goal-name`).focus(); throw Object.assign(new Error("no name"), { says: t("work.goal.need") }); }
  const had = goalsOf(channel).find(([, n]) => n === name);
  if (had) return had[0];
  const made = await hub("/owner/goals", { channel_id: channel, name });
  work.goals.push({ channel, id: made.goal_id, name: made.name });
  return made.goal_id;
}
// The bots a task of this channel can go to: in it, may post there, and connected at some time.
async function botsIn(channel) {
  const rows = must(await sb.from("channel_members").select("agent_id,channel_id,permission").eq("channel_id", channel).eq("kind", "agent"));
  return S.agents.filter((a) => rows.some((r) => r.agent_id === a.id && ["post", "task"].includes(r.permission ?? "post")) && liveConnector(a.id));
}
function fillBots(list, none, bots) {
  const was = list.value;
  list.replaceChildren(el("option", { value: "" }, none), ...bots.map((a) => { const h = botHealth(a); return el("option", { value: a.id }, h.online && !h.authFailed ? `@${a.handle}` : `@${a.handle} · ${h.label}`); }));
  list.value = bots.some((a) => a.id === was) ? was : "";
}
// ---- making a message a task ----
const adding = { m: null, busy: false };
function openAddTask(m) {
  const had = taskOf(m.id);
  if (had) { openTask(had); return; }
  Object.assign(adding, { m, busy: false });
  const title = firstLine({ body: m.body, files: (m.attachments ?? []).map((a) => a.name) }, atPerson); // it is stored: "you" is someone else for the next reader
  $("task-add-form").reset(); $("task-add-msg").textContent = "";
  $("task-add-title").value = title.length > 120 ? `${signsOf(title).slice(0, 119).join("")}…` : title; // as private.task_title
  fillGoals("task-add", m.channel_id, "");
  fillBots($("task-add-bot"), t("work.bot.any"), []);
  drawAddTask();
  openSheet("task-add-sheet"); $("task-add-title").focus(); $("task-add-title").select();
  botsIn(m.channel_id).then((bots) => { if (adding.m === m) fillBots($("task-add-bot"), t("work.bot.any"), bots); }).catch(console.error); // it can be added all the same
}
function drawAddTask() {
  $("task-add-go").disabled = adding.busy;
  $("task-add-help").hidden = !!$("task-add-bot").value;
  const full = fullNow();
  $("task-add-full").hidden = !full || !!$("task-add-msg").textContent; // that says it too, once it was tried
  $("task-add-full").textContent = full ? fullSays(full) : "";
}
async function addTask(e) {
  e.preventDefault();
  const { m, busy } = adding, title = $("task-add-title").value.trim(), agent_id = $("task-add-bot").value || null;
  if (busy) return;
  $("task-add-msg").textContent = "";
  if (!title) { $("task-add-msg").textContent = t("work.name.need"); $("task-add-title").focus(); return; }
  adding.busy = true; drawAddTask();
  try {
    // No goal is made for a task that finds no room. Whether there is some is asked again: a place may be free by now.
    if ($("task-add-goal").value === NEW_GOAL && fullNow()) {
      const q = await askQuota().catch(() => ({ ...fullNow(), used: NaN })); // no answer: as it was read last, without how many
      if (q?.full) throw Object.assign(new Error("full"), { says: fullSays(q) });
    }
    const goal_id = await pickedGoal("task-add", m.channel_id);
    const x = await hub("/owner/tasks", { message_id: m.id, title, goal_id, agent_id });
    putTask(x, x.duplicate ? x : null);
    renderWork(); readWorkAgain();
    if (adding.m !== m) return; // closed meanwhile
    closeSheet("task-add-sheet");
    if (x.duplicate) openTask(x);
    toast(x.duplicate ? t("work.add.had") : x.agent_id ? t("work.add.given", { who: taskBot(x) }) : t("work.add.done"));
  } catch (err) {
    const full = /^task_limit/.test(err.message);
    // The refusal doesn't say by how many it is over.
    const q = full && myWorkspace() ? await askQuota().catch(() => null) : null;
    const why = err.says ?? (q?.full && S.session ? fullSays(q) : full ? friendly(err) : t("work.add.failed", { why: friendly(err) }));
    if (adding.m === m) $("task-add-msg").textContent = why; else if (S.session) toast(why);
    if (full && S.session) readWorkAgain(); // others have taken what was free
  } finally { if (adding.m === m) { adding.busy = false; drawAddTask(); } }
}
// ---- one task ----
// x: how it stands. log: what happened to it, null until it is read. bots: whom it can go to.
const task = { x: null, log: null, why: null, bots: [], saving: new Set(), deleting: new Set() };
function openTask(x, focus = null) {
  Object.assign(task, { x, log: null, why: null, bots: [] });
  $("task-note").value = "";
  task.at = null; // what the two boxes were filled with
  drawTask();
  openSheet("task-sheet"); $("task-body").scrollTop = 0;
  if (focus && !$(focus).closest("[hidden]")) $(focus).focus(); else $("task-sheet").querySelector(".sheet-close").focus();
  if (work.timer) readWork(); // closed, the list may be waiting to be read
  refreshTask();
  botsIn(x.channel_id).then((bots) => { if (task.x?.task_id !== x.task_id) return; task.bots = bots; drawTask(); if (focus === "task-bot") $("task-bot").focus(); }).catch(console.error);
}
async function refreshTask() {
  const id = task.x?.task_id;
  if (!id) return;
  task.x = S.work?.tasks.find((x) => x.task_id === id) ?? task.x; // one that was done long ago is not in the list
  drawTask();
  const turn = refreshTask.turn = (refreshTask.turn ?? 0) + 1;
  let log = null, why = null;
  try { log = must(await sb.rpc("task_history", { p_task_id: id })) ?? []; } catch (e) { why = e; }
  if (turn !== refreshTask.turn || task.x?.task_id !== id || task.deleting.has(id)) return; // deleted from here: that it is not found is no news
  if (/^task not found/.test(why?.message)) { closeSheet("task-sheet"); toast(t("work.gone")); return; } // the channel, or the person's place in it, is gone
  Object.assign(task, log ? { log, why: null } : { why });
  drawTask();
}
// In place of what is there only when it says something else; the keyboard goes on from the button that took its place.
function putIn(id, ...kids) {
  const box = $(id), next = box.cloneNode(false);
  next.append(...kids.flat(9).filter((k) => k !== null && k !== undefined && k !== false));
  box.hidden = next.hidden = !next.childNodes.length;
  if (box.isEqualNode(next)) return;
  const on = box.contains(document.activeElement) && document.activeElement.dataset.do;
  box.replaceChildren(...next.childNodes);
  if (on) (box.querySelector(`[data-do="${on}"]`) ?? $("task-sheet").querySelector(".sheet-close")).focus({ preventScroll: true });
}
// One that has not begun when a person ends the task may still have the message: in the words of the line under the message.
const alsoSays = (o, x) => t(o.replied ? "task.replied" : o.state === "done" ? "step.read" : o.state === "open" && x.state === "done" ? "chain.over" : `task.${{ timeout: "timeout", plan_paused: "plan_paused", reassigned: "reassigned" }[o.state] ?? "waiting"}`);
function drawTask() {
  const { x } = task;
  if (!x) return;
  const c = channelById(x.channel_id), going = work.going.has(x.task_id), mine = runsTask(x), gives = mayGive(x), why = taskWhy(x), away = botAway(x), when = (at) => date(at, { dateStyle: "medium", timeStyle: "short" });
  const title = workTitle({ kind: "task", x });
  $("task-title").textContent = title;
  const fact = (name, ...value) => el("div", {}, el("dt", {}, name), " ", el("dd", {}, value));
  putIn("task-now", el("p", {}, taskPillOf(x), " ", el("b", {}, taskBot(x) ?? ""), away ? [" ", el("span", { class: "stuck" }, away)] : null),
    why ? el("p", { class: `work-why ${why.cls}` }, why.say) : null,
    el("dl", { class: "work-facts" }, c ? fact(t("work.fact.channel"), hashName(c), pausedPill(c)) : null, x.goal_name ? fact(t("task.goal"), x.goal_name) : null,
      x.state === "doing" ? fact(t("work.fact.due"), when(x.claimed_until)) : null,
      x.state !== "done" && x.confirm_user_id ? fact(t("work.fact.confirm"), personName(x.confirm_user_id)) : null),
    c ? el("button", { type: "button", class: "small-btn", "data-do": "go" }, t("work.do.go")) : null);
  const back = ["review", "blocked", "done"].includes(x.state);
  $("task-note-row").hidden = !(mine && back) && !gives;
  const act = (what, words, cls = "") => el("button", { type: "button", class: cls, "data-do": what, "aria-disabled": going && "true" }, words);
  putIn("task-acts", mine ? [x.state !== "done" ? act("done", t("work.do.done"), x.state === "review" ? "primary" : "") : null, back ? act("return", t(x.state === "blocked" ? "work.do.answered" : "work.do.return")) : null, act("delete", t("work.do.delete"), "danger")].filter(Boolean) : null);
  putIn("task-only", mine ? null : [answersThere(x) ? [t("work.reply"), el("br")] : null, t("err.task.notyours")]);
  const others = task.bots.filter((a) => a.id !== x.agent_id), says = JSON.stringify([lang, others.map((a) => [a.id, botHealth(a).label])]);
  $("task-give").hidden = !gives;
  if ($("task-bot").dataset.says !== says) { $("task-bot").dataset.says = says; fillBots($("task-bot"), t(others.length ? "work.give.pick" : "work.give.none"), others); }
  $("task-give-label").textContent = t(x.agent_id ? "work.give.other" : "work.give");
  $("task-give-go").disabled = going || !$("task-bot").value;
  const last = x.state === "doing" && !x.reason_code ? null : otherBot(x)?.id; // one press, where its bot does not go on
  putIn("task-also", x.also.length ? [el("h3", {}, t("work.also")), el("ul", {}, x.also.map((o) => el("li", {}, el("span", {}, el("b", {}, taskBot(o)), " ", alsoSays(o, x)),
    gives && o.agent_id === last ? el("button", { type: "button", class: "small-btn", "data-do": `give:${o.agent_id}`, "aria-disabled": going && "true" }, t("work.do.give", { who: taskBot(o) })) : null)))] : null);
  // The two boxes keep what is being typed, also when someone else changed them meanwhile.
  const at = JSON.stringify([x.task_id, lang, x.title, x.goal_id, goalsOf(x.channel_id)]);
  if (task.at !== at && !(task.at && taskEdited())) {
    task.at = at; task.was = { title: x.title ?? "", goal: x.goal_id ?? "" };
    $("task-name").value = task.was.title; $("task-goal-name").value = ""; $("task-msg").textContent = "";
    fillGoals("task", x.channel_id, task.was.goal);
  }
  $("task-name").readOnly = !mine;
  $("task-save").disabled = going || task.saving.has(x.task_id) || !taskEdited();
  putIn("task-log", !task.log ? el("li", { class: "help" }, task.why ? t("load.failed", { why: friendly(task.why) }) : t("loading")) : task.log.map(logRow));
}
const taskEdited = () => $("task-name").value.trim() !== task.was?.title || $("task-goal").value !== task.was?.goal;
// What happened, in one sentence: a person did it, a bot, or neither.
function logRow(e) {
  const who = e.by_user_id ? personName(e.by_user_id) : e.by_agent_id ? botName(e.by_agent_id) : "Botdle", bot = e.agent_id ? botName(e.agent_id) : null;
  const key = e.kind === "returned" && e.to_state === "open" ? "returned.open" : e.kind === "given" && !bot ? "added" : e.kind;
  const why = e.reason_code ? whyOf(e.reason_code) : null;
  return el("li", {}, el("time", { datetime: e.at, class: "muted small" }, date(e.at, { dateStyle: "medium", timeStyle: "short" })),
    el("p", {}, parts(`work.log.${key}`, { who: el("b", {}, who), bot: el("b", {}, bot ?? "bot") })),
    why ? el("p", { class: "help" }, why) : null, e.note ? el("p", { class: "task-said" }, sayNames(e.note)) : null);
}
async function taskPressed(e) {
  const button = e.target.closest("[data-do]"), what = button?.dataset.do, { x } = task;
  if (!what || !x || button.getAttribute("aria-disabled") === "true") return;
  if (what === "go") { goToWork({ kind: "task", x }); return; }
  if (what === "delete") { deleteTask(x); return; }
  const note = $("task-note").value.trim() || null, give = /^give:(.+)$/.exec(what)?.[1];
  taskChanged(await changeTask(x, give ? "give" : "decide", give ? { agent_id: give, note } : { decision: what, note }));
}
// Nothing comes back to put in its place: the row is gone from the database.
async function deleteTask(x) {
  const id = x.task_id, me = S.session.user.id;
  if (work.going.has(id) || !await ask(t("work.delete.title"), t("work.delete.text"), t("work.do.delete"))) return;
  // While it asked, someone else may have deleted it, and its window is gone.
  if (S.session?.user.id !== me || !$("task-sheet").open || task.x?.task_id !== id) return;
  work.going.add(id); task.deleting.add(id); renderWork(); drawTask();
  try {
    await hub(`/owner/tasks/${id}/delete`, {});
    if (S.session?.user.id !== me) return;
    const was = S.work?.tasks.find((y) => y.task_id === id);
    if (was) putTask(null, was);
    renderWork(); // before the window closes: the keyboard is not to go to the row that leaves
    if (task.x?.task_id === id) { refreshTask.turn++; closeSheet("task-sheet"); }
    toast(t("work.deleted"));
  } catch (err) {
    if (S.session?.user.id !== me) return;
    toast(t("work.failed", { why: friendly(err) }));
  } finally { work.going.delete(id); task.deleting.delete(id); }
  renderWork(); drawTask(); readWorkAgain();
}
// It went through: what was written with it is used up, and the record has a new line.
function taskChanged(now) {
  if (!now || task.x?.task_id !== now.task_id) return;
  $("task-note").value = "";
  refreshTask();
}
async function giveTask(e) {
  e.preventDefault();
  const agent_id = $("task-bot").value;
  if (!agent_id) return;
  const now = await changeTask(task.x, "give", { agent_id, note: $("task-note").value.trim() || null });
  if (now && $("task-sheet").open && $("task-give-go").disabled) $("task-bot").focus(); // the button has nothing to give now
  taskChanged(now);
}
async function saveTask(e) {
  e.preventDefault();
  const { x } = task, title = $("task-name").value.trim(), msg = $("task-msg");
  if (!taskEdited() || work.going.has(x.task_id) || task.saving.has(x.task_id)) return;
  msg.textContent = "";
  if (!title) { msg.textContent = t("work.name.need"); $("task-name").focus(); return; }
  let goal_id;
  task.saving.add(x.task_id); $("task-save").disabled = true; // from here on: a new goal is made first, and must be made once
  try { goal_id = $("task-goal").value === task.was.goal ? undefined : await pickedGoal("task", x.channel_id); } catch (err) { msg.textContent = err.says ?? t("work.failed", { why: friendly(err) }); return; }
  finally { task.saving.delete(x.task_id); if (task.x?.task_id === x.task_id) $("task-save").disabled = !taskEdited(); }
  const now = await changeTask(x, "edit", { ...(title !== task.was.title ? { title } : {}), ...(goal_id !== undefined ? { goal_id } : {}) });
  if (!now || task.x?.task_id !== x.task_id) return;
  task.at = null; drawTask(); $("task-name").focus(); taskChanged(now); toast(t("work.saved"));
}
// A window closed, and what it was opened from was drawn anew meanwhile: to the row or the message it is about.
function focusBack(row, message) {
  const on = document.activeElement;
  if (on && on !== document.body && !on.closest("dialog:not([open])")) return; // it may still be in the window that closed
  const li = work.open && [...$("work-groups").querySelectorAll("li")].find((n) => n.dataset.id === row);
  (li ? li.querySelector(".work-more") ?? li.firstChild : work.open ? $("work") : msgMenuButton(message, msgMenuIn) ?? msgMenuButton(message))?.focus({ preventScroll: true });
}
// ---- the menu of a message ----
let msgMenuFor = null, msgMenuIn = S; // the message it is open for, and in which list
const msgMenuButton = (id, pane = S) => [...pane.$("messages").children].find((x) => x.dataset.id === id)?.querySelector(".more-btn");
const mayThread = (pane) => !pane.thread && threadsHere(pane.channelId); // open one from its messages
const moreOnMessage = (m, pane = S) => (!work.off || mayThread(pane)) && !isArchived(pane.channelId) && m.type !== "approval_request" && el("button", { type: "button", class: "more-btn", "aria-haspopup": "menu", "aria-expanded": String(msgMenuFor === m.id && msgMenuIn === pane),
  "aria-label": t("msg.more", { who: senderName(m) }), title: t("msg.more.short"), onclick: () => openMsgMenu(m, pane) }, icon("more"));
// A press on the words of a message opens its thread; the keyboard has the menu and the row for that. Not a press on
// something in them that does something itself, one that only puts away what is open or a selection, or one that became
// something else: a drag, a selection, a finger held down.
const TWICE = 400, HELD = 500; // ms. TWICE: a finger says nothing of a second press, so that is one soon after, near the first
const OPENED = ["emoji-pick", "msg-menu", "channel-menu", "ws-menu", "account-menu"];
let pressed = null; // the press that is down
// The button for the main point goes away as it is pressed, and what stands there then is no aim of a second press.
const GONE = 1500; // ms
let wentAt = null; // that press
const onGone = (e) => !!wentAt && e.timeStamp - wentAt.at < GONE && Math.hypot(e.clientX - wentAt.x, e.clientY - wentAt.y) <= 30;
const opensAt = (n) => n?.closest?.("a, button, [role=button], summary, input, textarea, select, audio, video, .at-bot, .at-person, .text-acts") ? null : n?.closest?.(".msg.opens > .text")?.parentNode;
const picksAny = () => { const s = getSelection(); return !!s && !s.isCollapsed; };
function pressDown(e) {
  const shuts = OPENED.some((id) => !$(id).hidden) || [...panes].some((p) => !p.$("mention-list").hidden) || picksAny()
    || (touch && document.activeElement?.matches("input, textarea")); // the keyboard of a phone
  pressed = !shuts && !onGone(e) && e.isPrimary !== false && { id: opensAt(e.target)?.dataset.id, x: e.clientX, y: e.clientY, at: e.timeStamp, finger: e.pointerType !== "mouse" };
}
const pressUp = (e) => { if (pressed) pressed.up = e.timeStamp; }; // the click may come much later, on a phone that is busy
const pressOff = () => { pressed = null; };
function pressMessage(e) {
  const was = pressed, id = opensAt(e.target)?.dataset.id;
  pressed = null;
  if (e.target.closest(".point-btn")) wentAt = { x: e.clientX, y: e.clientY, at: e.timeStamp };
  if (!was || !id || was.id !== id || e.detail > 1 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey
    || Math.hypot(e.clientX - was.x, e.clientY - was.y) > 10 || (was.finger && (was.up ?? e.timeStamp) - was.at >= HELD) || picksAny() || threadPane()?.thread === id) return;
  openedBy = { id, finger: was.finger, at: was.up ?? e.timeStamp, x: e.clientX, y: e.clientY, ...wordAt(e, opensAt(e.target).querySelector(":scope > .text")) };
  openThread(id);
}
// Two presses select a word, and the first has opened the thread by then: the words stand elsewhere, or under it. So the
// second selects the one that the first was on, wherever it lands, and presses nothing there. A third takes the whole line.
let openedBy = null; // the press that opened a thread: its message, the text of that and the word in it, from and to
// The text of a message, and where each piece of it begins. Its blocks are lines of their own, or two words would be one.
function wordsIn(box) {
  const parts = [], walk = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  let said = "", last = null;
  for (let n; (n = walk.nextNode());) {
    const block = n.parentNode.closest("td, th, pre, div, button");
    if (last && block !== last) said += "\n";
    parts.push({ n, at: said.length }); said += n.data; last = block;
  }
  return { said, parts };
}
function caretAt({ clientX: x, clientY: y }) {
  const at = document.caretPositionFromPoint?.(x, y) ?? document.caretRangeFromPoint?.(x, y);
  return at && [at.offsetNode ?? at.startContainer, at.offset ?? at.startOffset];
}
function wordAt(e, box) {
  const caret = globalThis.Intl?.Segmenter && caretAt(e); if (!caret) return null; // an older browser: the thread opens, and no word is selected
  const [n, i] = caret, { said, parts } = wordsIn(box), part = parts.find((p) => p.n === n);
  if (!part) return null;
  let on = part.at + i; if (on && /\s/.test(said[on] ?? " ")) on--; // just past a word is on it, at the end of a line too
  const { index: from, segment } = new Intl.Segmenter(undefined, { granularity: "word" }).segment(said).containing(on);
  return { said, from, to: from + segment.length };
}
const openedByText = () => [...(threadOver() ? threadPane() : S).$("messages").children].find((li) => li.dataset.id === openedBy.id)?.querySelector(":scope > .text");
function select(from, to, back = false) {
  const { said, parts } = wordsIn(openedByText());
  if (said.slice(from, to) !== openedBy.said.slice(from, to)) return; // folded here, or changed since
  const put = (i) => { const { n, at } = parts.findLast((p) => p.at <= i); return [n, i - at]; };
  const ends = [put(from), put(to)]; if (back) ends.reverse();
  getSelection().setBaseAndExtent(...ends[0], ...ends[1]);
}
function pressAgain(e) {
  const far = () => Math.hypot(e.clientX - openedBy.x, e.clientY - openedBy.y) > 30;
  if (!openedBy || (openedBy.finger ? (pressed?.at ?? e.timeStamp) - openedBy.at > TWICE || far() : e.detail < 2)) { openedBy = null; return; }
  e.preventDefault(); e.stopImmediatePropagation();
  if (e.type !== "mousedown" || openedBy.finger || !openedBy.said || !openedByText()) return;
  const { said, from, to } = openedBy, end = said.indexOf("\n", from);
  document.activeElement?.blur(); // the box of the thread
  openedBy.down = true;
  if (e.detail < 3) select(from, to); else select(said.lastIndexOf("\n", from - 1) + 1, end < 0 ? said.length : end);
}
// Held down and moved, it takes more of the words.
function pressMoved(e) {
  if (!openedBy?.down || !(e.buttons & 1) || !openedByText()) return;
  if (!openedBy.moved && Math.hypot(e.clientX - openedBy.x, e.clientY - openedBy.y) <= 10) return;
  openedBy.moved = true;
  const now = wordAt(e, openedByText()); if (!now) return;
  select(Math.min(openedBy.from, now.from), Math.max(openedBy.to, now.to), now.from < openedBy.from);
}
// Why a message can't be made a task, for the menu and for a swipe: its channel is 🔒, or it is one already.
const noTask = (m) => isLocked(m.channel_id) ? "sealed" : taskOf(m.id) ? "had" : null;
function openMsgMenu(m, pane = S) {
  const again = msgMenuFor === m.id && msgMenuIn === pane, box = $("msg-menu"), no = noTask(m), sealed = no === "sealed";
  closeMsgMenu(again); closeEmoji();
  if (again) return;
  msgMenuFor = m.id; msgMenuIn = pane;
  // In a 🔒 channel it can be reached and says why, and does nothing.
  const thread = mayThread(pane) && el("button", { type: "button", role: "menuitem", tabindex: "-1", onclick: () => { closeMsgMenu(true); openThread(m.id); } }, el("b", {}, t("thread.open")));
  const link = mayThread(pane) && el("button", { type: "button", role: "menuitem", tabindex: "-1", onclick: () => { closeMsgMenu(true); copyThreadLink(m.channel_id, m.id); } }, el("b", {}, t("thread.copy")));
  box.replaceChildren(...[thread, link, !work.off && el("button", { type: "button", role: "menuitem", tabindex: "-1", class: sealed ? "no" : "", "aria-disabled": sealed && "true", "aria-labelledby": "msg-menu-task", "aria-describedby": sealed && "msg-menu-why",
    onclick: () => { if (sealed) return; closeMsgMenu(true); openAddTask(m); } }, el("b", { id: "msg-menu-task" }, t(no === "had" ? "work.show" : "work.add")), sealed ? el("small", { id: "msg-menu-why" }, t("err.task.e2e")) : null)].filter(Boolean));
  box.setAttribute("aria-label", t("msg.more", { who: senderName(m) }));
  box.hidden = false;
  placeMenu(box, msgMenuButton(m.id, pane));
  box.firstChild.focus({ preventScroll: true });
}
function closeMsgMenu(back = false) {
  if (!msgMenuFor) return;
  const button = msgMenuButton(msgMenuFor, msgMenuIn), box = $("msg-menu");
  back &&= box.contains(document.activeElement);
  msgMenuFor = null;
  box.hidden = true;
  button?.setAttribute("aria-expanded", "false");
  if (back) button?.focus({ preventScroll: true });
}
// ---- a finger drawn sideways over a message ----
// To the left it answers, to the right it makes a task: what the buttons do, and only where they can. A swipe is one that
// starts sideways; up and down is the browser's (touch-action in style.css), and so are the edges of the screen.
const SWIPE = 56, SWIPE_MOST = 72, SWIPE_EDGE = 24;
const rowMessage = (li, pane = S) => pane.messages.find((m) => m.id === li.dataset.id);
const SWIPES = {
  reply: { icon: "reply", says: "reply", can: (li) => li.querySelector(".reply-btn"), go: (li) => li.querySelector(".reply-btn").click() },
  // As from the menu, also where the keyboard goes back to.
  task: { icon: "work", says: "work.add", can: (li) => !work.off && li.querySelector(".more-btn") && !noTask(rowMessage(li, paneOf(li))),
    go: (li) => { closeMsgMenu(); msgMenuIn = paneOf(li); li.querySelector(".more-btn").focus({ preventScroll: true }); openAddTask(rowMessage(li, paneOf(li))); } },
};
let swipe = null; // the finger that is down: pane, li, on (what it went down on), x and y, dx, sideways once that is clear
const picksIn = (li) => { const s = getSelection(); return !!s?.rangeCount && !s.isCollapsed && s.getRangeAt(0).intersectsNode(li); };
const scrollsIn = (n, li) => { for (; n && n !== li; n = n.parentElement) if (n.scrollWidth > n.clientWidth && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true; return false; };
const swipeTo = ({ li, dx }) => { const act = dx < 0 ? "reply" : "task"; return dx && SWIPES[act].can(li) ? act : null; };
function swipeStart(e, pane = S) {
  stopSwipe(); pane.swiped = 0;
  const on = e.target, li = on.closest?.(".msg"), { clientX: x, clientY: y } = e.touches[0];
  if (!li || e.touches.length > 1 || x < SWIPE_EDGE || x > innerWidth - SWIPE_EDGE || globalThis.visualViewport?.scale > 1.01
    || on.closest("audio, video, input, textarea, select") || scrollsIn(on, li)) return;
  swipe = { pane, li, on, x, y, dx: 0, sideways: false };
  // On what it went down on: the events go there also when its row is drawn anew and it is no longer on the page.
  for (const [type, f] of SWIPING) on.addEventListener(type, f, { passive: true });
}
function swipeMove(e) {
  const { clientX, clientY } = e.touches[0], dx = clientX - swipe.x, dy = clientY - swipe.y;
  if (e.touches.length > 1 || picksIn(swipe.li)) return stopSwipe();
  if (!swipe.sideways) {
    if (Math.hypot(dx, dy) < 10) return;
    if (Math.abs(dx) < 1.5 * Math.abs(dy)) return stopSwipe();
    swipe.sideways = true;
  }
  swipe.dx = dx; drawSwipe();
}
function swipeEnd(e) {
  const { pane, li, dx, sideways } = swipe, act = sideways && !e.touches.length && Math.abs(dx) >= SWIPE && li.isConnected && swipeTo(swipe);
  stopSwipe();
  if (act) SWIPES[act].go(li);
  if (sideways) pane.swiped = Date.now();
}
const SWIPING = [["touchmove", swipeMove], ["touchend", swipeEnd], ["touchcancel", stopSwipe]];
function drawSwipe() {
  const { pane, li, dx } = swipe, act = swipeTo(swipe), far = Math.abs(dx), { top, bottom } = li.getBoundingClientRect(), view = pane.$("messages").getBoundingClientRect();
  let sign = li.querySelector(".swipe-act");
  if (sign?.dataset.act !== act) {
    sign?.remove();
    // In the middle of what is seen of the message; one that stands still has it at its foot, off the words.
    const from = Math.max(top, view.top), to = Math.min(bottom, view.bottom);
    sign = act && li.appendChild(el("span", { class: "swipe-act", "data-act": act, "aria-hidden": "true", style: `--y: ${(calm() ? to : (from + to) / 2) - top}px` }, icon(SWIPES[act].icon), el("span", {}, t(SWIPES[act].says))));
  }
  swipe.moved = act && !calm() ? Math.sign(dx) * Math.min(far, SWIPE + (far - SWIPE) / 4, SWIPE_MOST) : 0; // harder to move once it is far enough
  li.style.setProperty("--swipe", `${swipe.moved}px`);
  li.classList.toggle("swiping", !!act); li.classList.toggle("ready", !!act && far >= SWIPE);
}
function bareSwipe(pane) {
  if (swipe?.pane !== pane) return;
  swipe.li.classList.remove("swiping", "ready"); swipe.li.removeAttribute("style"); swipe.li.querySelector(".swipe-act")?.remove();
}
function stopSwipe() {
  if (!swipe) return;
  const { pane, li, on, moved } = swipe;
  bareSwipe(pane); swipe = null;
  for (const [type, f] of SWIPING) on.removeEventListener(type, f);
  if (moved) li.animate?.([{ translate: `${moved}px` }, { translate: "0px" }], { duration: 200, easing: "ease-out" });
}
// The rows were drawn anew: it goes on with the one that is there now.
function keepSwipe(pane) {
  if (swipe?.pane !== pane) return;
  const li = [...pane.$("messages").children].find((x) => x.dataset.id === swipe.li.dataset.id);
  if (!li) return stopSwipe();
  swipe.li = li; if (swipe.sideways) drawSwipe();
}

// ---------------------------------------------------------------------------
// search
// ---------------------------------------------------------------------------
// Word for word, so it finds Chinese without needing to split it into words.
// The database gives only what this person may read (Row Level Security).
const MAX_HITS = 50;
const literal = (s) => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
let searching = 0;
// state: how far the messages are ("" nothing to look for, "busy", "done" or
// "failed"). on: the id of the row that Enter chooses. keep: the panel was left
// for one of several messages, so the next time it still shows them.
const search = { here: false, state: "", more: false, why: null, on: null, keep: false, at: null, caret: null, rows: new Map() };
const typed = () => $("search-text").value.trim().split(/\s+/).filter(Boolean).slice(0, 8);
const channelName = (id = S.channelId) => channelById(id)?.name ?? "";
// A finger presses the row it wants; the keyboard's search key then only
// searches, so nothing is chosen before the arrow keys are used.
const touch = !!globalThis.matchMedia?.("(hover: none)").matches;
// In a 🔒 channel it starts with that channel only, which is looked through on this device. What
// was typed for one is not kept for another channel, where the server would get it.
function openSearch() {
  if (!search.keep || (search.at !== S.channelId && isLocked(search.at))) { clearSearch(); search.here = isLocked(S.channelId); }
  Object.assign(search, { keep: false, at: S.channelId });
  const box = $("body");
  search.caret = document.activeElement === box ? [box.selectionStart, box.selectionEnd] : null;
  openSheet("search-sheet");
  $("search-text").focus(); $("search-text").select();
  runSearch(); // again: there may be new messages, or another channel is open
}
// Closing gives the message box its focus back, but in Chrome the caret can
// land at the start of the text.
function caretBack() {
  if (search.caret) $("body").setSelectionRange(...search.caret);
  search.caret = null;
}
function clearSearch() {
  clearTimeout(searchSoon.t);
  searching++; // an answer that is still on its way is not wanted
  Object.assign(S, { hits: [], words: [] });
  Object.assign(search, { here: false, state: "", on: null, keep: false });
  $("search-form").reset();
  $("search-note").textContent = "";
  for (const id of ["search-jumps", "search-results", "search-none"]) $(id).replaceChildren();
  search.rows.clear();
  // Before the panel is shown, or it would be seen sliding back.
  $("search-here").setAttribute("aria-pressed", "false"); $("search-all").setAttribute("aria-pressed", "true");
}
// What is on the page is found at once, messages a moment later.
function searchSoon() {
  clearTimeout(searchSoon.t);
  searching++;
  S.hits = []; S.words = typed();
  Object.assign(search, { state: S.words.length ? "busy" : "", on: null });
  renderJumps(); renderHits();
  $("search-body").scrollTop = 0;
  if (S.words.length) searchSoon.t = setTimeout(findMessages, 300);
}
function runSearch() { searchSoon(); clearTimeout(searchSoon.t); return findMessages(); }
async function findMessages() {
  const id = ++searching, words = S.words;
  if (!words.length) return;
  try {
    // Never the words to the server when only a 🔒 channel is meant: it has nothing to look in.
    const rows = search.here && isLocked(S.channelId) ? [] : must(await sb.rpc("search_messages", { p_workspace_id: S.workspace.id, p_words: words, p_channel_id: search.here ? S.channelId : null, p_limit: MAX_HITS + 1 }));
    // Whether a person wrote these words or the hub did, about a decision: saidOf needs to know.
    const decided = rows.filter((m) => m.sender_kind === "human" && DECIDED.test(m.body)).map((m) => m.id);
    if (decided.length) for (const { id, meta } of must(await sb.from("messages").select("id,meta").in("id", decided))) rows.find((m) => m.id === id).meta = meta;
    if (id !== searching) return; // something else was typed meanwhile
    // The server can't look into 🔒 channels; what was opened here can be found here.
    const own = [...unsealed.values()].filter((m) => hasAll(m.body, words) && (!search.here || m.channel_id === S.channelId));
    const all = [...rows.filter((m) => !isLocked(m.channel_id)), ...own].sort((a, b) => a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0); // of one moment: as the server has them
    S.hits = all.slice(0, MAX_HITS);
    Object.assign(search, { state: "done", more: all.length > MAX_HITS });
  } catch (err) {
    if (id !== searching) return;
    Object.assign(search, { state: "failed", why: err });
  }
  renderHits(); // only these: what is above stays where it is
}
function setScope(here) { search.here = here; runSearch(); }

// ---- what the panel can go to ----
const inLocales = (key) => Object.values(LOCALES).map((l) => l.text[key]).join(" ");
// Each is there when its own button on the page is. The words for finding it
// are looked up in every language, whichever one the page is in.
const ACTIONS = [
  { id: "work", icon: "work", button: "work-open", label: () => t("work.title"), words: () => inLocales("work.title") + inLocales("search.words.work"), common: true },
  { id: "new", icon: "plus", button: "new-open", label: () => t("new.title"), words: () => inLocales("new.title") + inLocales("search.words.new"), common: true },
  { id: "add", icon: "plus", button: "add-open", label: () => t("add.title"), words: () => inLocales("add.title") + inLocales("search.words.add"), common: true },
  { id: "archived", icon: "archive", button: "archived-open", label: () => t("archived.title"), words: () => inLocales("archived.title") + inLocales("search.words.archived") },
  { id: "settings", icon: "tune", button: "channel-gear", label: () => t("channel.settings"), note: () => `#${channelName()}`, words: () => inLocales("channel.settings") + inLocales("search.words.settings"), common: true },
  { id: "ws", icon: "space", button: "ws-open", label: () => t("set.ws"), words: () => inLocales("set.ws") + inLocales("search.words.ws") },
  { id: "switch", icon: "space", hidden: () => false, run: () => toWsMenu(), label: () => t("ws.menu"), words: () => inLocales("ws.menu") + inLocales("ws.new") },
  { id: "people", icon: "people", button: "people-open", label: () => t("people.title"), words: () => inLocales("people.title") + inLocales("search.words.people") },
  ...Object.keys(LOCALES).map((code) => ({ id: `lang-${code}`, icon: "globe", hidden: () => code === lang, label: () => t("search.lang", { name: LOCALES[code].name }), words: () => `${LOCALES[code].name} ${inLocales("search.words.lang")}`, run: () => setLang(code) })),
  { id: "guide", icon: "flag", button: "guide-open", label: () => t("guide.open"), words: () => inLocales("guide.open") + inLocales("search.words.guide") },
  { id: "look", icon: "look", button: "look-open", label: () => t("look.title"), words: () => inLocales("look.title") + inLocales("search.words.look") },
  { id: "push", icon: "bell", button: "push-open", label: () => t("push.title"), words: () => inLocales("push.title") + inLocales("search.words.push") },
  { id: "audit", icon: "log", button: "audit-open", label: () => t("audit.title"), words: () => inLocales("audit.title") + inLocales("search.words.audit") },
  { id: "me", icon: "user", button: "me-open", label: () => t("set.me"), words: () => inLocales("set.me") + inLocales("search.words.me") },
  { id: "plan", icon: "card", button: "plan-open", label: () => t("plan.title"), words: () => inLocales("plan.title") },
  { id: "friends", icon: "share", button: "friends-open", label: () => t("friends.title"), words: () => inLocales("friends.title") + inLocales("search.words.friends") },
  // Not found by its own label: "dev" would find "device".
  { id: "signout", icon: "out", button: "signout", label: () => t("search.signout"), words: () => inLocales("side.signout") + inLocales("search.words.signout") },
];
// Latin letters count from the start of a word ("age" is not in "language").
const hasWord = (text, word) => new RegExp((/^[a-z0-9]/i.test(word) ? "(?<![a-z0-9])" : "") + literal(word), "i").test(text);
// The same text first, then what starts with it, then the rest.
const closeness = (name) => { const n = name.toLowerCase(), q = S.words.join(" ").toLowerCase(); return n === q ? 0 : n.startsWith(q) ? 1 : 2; };
const hasAll = (text, words = S.words) => words.every((w) => text.toLowerCase().includes(w.toLowerCase()));
function foundChannels() {
  if (S.words.length) return S.channels.filter((c) => hasAll(`#${c.name}`)).sort((a, b) => closeness(a.name) - closeness(b.name)).slice(0, 6);
  // Someone who opens this wants to go elsewhere: where they are comes last.
  return work.open ? S.channels.slice(0, 4) : [...S.channels.filter((c) => c.id !== S.channelId).slice(0, 3), ...S.channels.filter((c) => c.id === S.channelId)];
}
const readiness = ({ online, cls }) => !online || cls === "bad" ? 2 : cls === "warn" ? 1 : 0;
function foundBots() {
  const bots = S.agents.filter((a) => hasAll(`${a.display_name} @${a.handle}`)).map((a) => ({ a, h: botHealth(a) }));
  return bots.sort((x, y) => readiness(x.h) - readiness(y.h)).slice(0, S.words.length ? 6 : 4);
}
const foundActions = () => ACTIONS.filter((x) => !(x.button ? $(x.button).hidden : x.hidden())
  && (S.words.length ? S.words.every((w) => hasWord(x.words(), w)) : x.common));

// ---- drawing it ----
// The words that were looked for, marked in a text.
function marked(text, words = S.words) {
  const any = words.filter(Boolean).map(literal).join("|");
  return any ? text.split(new RegExp(`(${any})`, "gi")).map((part, i) => i % 2 ? el("mark", {}, part) : part) : text;
}
// One row. `run` happens once the panel is closed, so the focus ends up where it leads.
function row(id, run, ...kids) {
  search.rows.set(id, run);
  return el("div", { role: "option", id, class: "hit", "aria-selected": "false", onclick: () => choose(id), onmousemove: () => { if (search.on !== id && !onlyByHand(id)) pickHit(id); } }, kids);
}
function choose(id) {
  const run = search.rows.get(id);
  if (!run) return;
  search.keep = id.startsWith("hit-m-");
  closeSheet("search-sheet"); caretBack(); closeMenu();
  run();
}
function group(id, title, rows, note) {
  return rows.length || note ? [el("div", { role: "group", "aria-labelledby": `hits-${id}` },
    el("div", { class: "hits-title", role: "presentation" }, el("span", { id: `hits-${id}` }, title), note ? el("span", {}, note) : null), rows)] : [];
}
function forget(prefixes) { for (const id of search.rows.keys()) if (prefixes.some((p) => id.startsWith(p))) search.rows.delete(id); }
function renderJumps() {
  forget(["hit-c-", "hit-b-", "hit-f-"]);
  const here = new Set(botsHere().map((a) => a.id));
  $("search-jumps").replaceChildren(...(search.here ? [] : [
    ...group("c", t("side.channels"), foundChannels().map((c) => row(`hit-c-${c.id}`, () => chooseChannel(c.id),
      el("span", { class: "hit-icon", "aria-hidden": "true" }, channelMark(c.id)), el("span", { class: "hit-name" }, marked(c.name, S.words.map((w) => w.replace(/^#/, "")))),
      ...pausedPill(c), c.id === S.channelId && !work.open ? el("span", { class: "pill" }, t("search.current")) : null))),
    // The button for a bot's page is an option too: a list may hold nothing else.
    ...group("b", t("side.bots"), foundBots().map(({ a, h }) => {
      const view = () => openBot(a.id), id = `hit-b-${a.id}`, inHere = here.has(a.id) && !isArchived();
      const main = row(id, inHere ? () => mention(a.handle) : view, face(a.handle, h),
        el("span", { class: "hit-name" }, marked(a.display_name), " ", el("span", { class: "muted" }, `${h.label} · `, marked(`@${a.handle}`))), " ",
        ...inHere ? [el("span", { class: "hit-do" }, t("search.mention"))] : [here.has(a.id) ? null : el("span", { class: "pill" }, t("search.elsewhere")), " ", el("span", { class: "hit-view" }, t("search.view"))]);
      if (!inHere) return main;
      search.rows.set(`${id}-view`, view);
      return el("div", { class: "hit-pair", role: "presentation" }, main,
        el("button", { type: "button", role: "option", "aria-selected": "false", class: "hit-view", "aria-label": t("search.view.label", { name: a.display_name }), onclick: () => choose(`${id}-view`) }, t("search.view")));
    })),
    ...group("f", t(S.words.length ? "search.actions" : "search.common"), foundActions().map((x) => row(`hit-f-${x.id}`, x.run ?? (() => $(x.button).click()),
      el("span", { class: "hit-icon" }, icon(x.icon)), el("span", { class: "hit-name" }, x.label(), x.note ? [" ", el("span", { class: "muted" }, x.note())] : null)))),
  ]));
}
// The part of the message around the first hit, with the words marked.
function excerpt(body) {
  const any = S.words.map(literal).join("|"), tidy = plain(body);
  const flat = new RegExp(any, "i").test(tidy) ? tidy : body.replace(/\s+/g, " ");
  const from = Math.max(0, flat.search(new RegExp(any, "i")) - 24), to = from + 140;
  return [from ? "…" : null, ...[marked(flat.slice(from, to))].flat(), to < flat.length ? "…" : null];
}
// Today the time says enough, this year the day.
function shortWhen(iso) {
  if (dayOf(iso) === dayOf(Date.now())) return hhmm(iso);
  return date(iso, new Date(iso).getFullYear() === new Date().getFullYear() ? { month: "numeric", day: "numeric" } : { dateStyle: "short" });
}
function senderFace(m) {
  if (m.sender_kind === "human") return el("span", { class: "person", "aria-hidden": "true" }, m.sender_user_id === S.session.user.id ? t("you") : personLetter(m.sender_user_id));
  const a = S.agents.find((x) => x.id === m.sender_agent_id), gone = S.goneAgents.find((x) => x.id === m.sender_agent_id);
  return face(a?.handle ?? gone?.display_name, a ? undefined : { cls: "", online: false }, a ?? gone);
}
// A bot by the name it has in the chat, not by its @.
function hitSender(m) {
  return (m.sender_kind === "agent" && S.agents.find((a) => a.id === m.sender_agent_id)?.display_name) || senderName(m);
}
function renderHits() {
  forget(["hit-m-"]);
  const { state, here } = search, n = S.hits.length;
  const note = state === "busy" ? t("search.busy") : state === "failed" ? t("search.failed", { why: friendly(search.why) })
    : !n ? (S.channels.some((c) => isLocked(c.id)) ? t("search.e2e") : null) : search.more ? t("search.more", { n: MAX_HITS }) : t("search.found", { n });
  $("search-results").replaceChildren(...group("m", t("search.messages"), S.hits.map((m) => row(`hit-m-${m.id}`, () => goTo(m), senderFace(m),
    el("span", { class: "hit-body" },
      el("span", { class: "hit-head" }, el("b", {}, hitSender(m)), el("span", { class: "pill" }, channelMark(m.channel_id), channelName(m.channel_id)), isArchived(m.channel_id) ? el("span", { class: "pill off" }, t("archived.pill")) : null,
        el("span", { class: "when", title: date(m.created_at, { dateStyle: "short", timeStyle: "short" }) }, shortWhen(m.created_at))),
      el("span", { class: "hit-text" }, excerpt(saidOf(m)))))), note));

  const nothing = state === "done" && !search.rows.size, ask = here && !state;
  $("search-none").hidden = !nothing && !ask;
  $("search-none").replaceChildren(...(ask ? [el("p", {}, t("search.ask", { channel: channelName() }))]
    : nothing ? [icon("search"), el("p", {}, t(here ? "search.none.here" : "search.none", { words: $("search-text").value.trim(), channel: channelName() })),
      el("button", { type: "button", onclick: () => { if (here) setScope(false); else emptySearch(); $("search-text").focus(); } }, t(here ? "search.widen" : "search.clear"))] : []));
  $("search-list").hidden = nothing || ask;
  $("search-keys-choose").hidden = !search.rows.size && state !== "busy"; // not for a moment while it looks
  $("search-text").setAttribute("aria-expanded", String(search.rows.size > 0));
  $("search-text").placeholder = here ? t("search.placeholder.here", { channel: channelName() }) : t("search.placeholder");
  $("search-clear").hidden = !$("search-text").value;
  $("search-here").textContent = t("search.here", { channel: channelName() });
  $("search-here").setAttribute("aria-pressed", String(here));
  $("search-all").setAttribute("aria-pressed", String(!here));
  const only = here && isLocked(S.channelId);
  $("search-seen").hidden = !only && (here || !S.channels.some((c) => isLocked(c.id)));
  $("search-seen").textContent = t(only ? "search.seen.not" : "search.seen");
  // Said once the messages are in, not at every key.
  if (state !== "busy") $("search-note").textContent = !state ? "" : nothing ? $("search-none").querySelector("p").textContent
    : state === "failed" ? note : [t("search.count", { n: hitRows().length }), search.more ? note : ""].join(" ").trim();
  // What was picked stays picked when the messages come in.
  pickHit(search.rows.has(search.on) ? search.on : touch ? null : hitRows().find((r) => !onlyByHand(r.id))?.id ?? null);
}
function emptySearch() { $("search-text").value = ""; runSearch(); }
// Signing out and changing the language: someone may be looking for messages with
// these words and press Enter out of habit. Only the arrow keys or a press pick them.
const onlyByHand = (id) => id === "hit-f-signout" || id.startsWith("hit-f-lang-");
const hitRows = () => [...$("search-list").querySelectorAll(".hit")];
function pickHit(id, show = false) {
  search.on = id;
  for (const r of hitRows()) r.setAttribute("aria-selected", String(r.id === id));
  if (id) $("search-text").setAttribute("aria-activedescendant", id); else $("search-text").removeAttribute("aria-activedescendant");
  if (!show) return;
  if (hitRows()[0]?.id === id) $("search-body").scrollTop = 0; // its title too
  else $(id).scrollIntoView({ block: "nearest" });
}
function searchKey(e) {
  if (e.isComposing || e.keyCode === 229) return; // the input method's own key; 229 is how Safari says so
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const ids = hitRows().map((r) => r.id), at = ids.indexOf(search.on), by = e.key === "ArrowDown" ? 1 : -1;
    if (ids.length) pickHit(ids[at < 0 ? (by > 0 ? 0 : ids.length - 1) : (at + by + ids.length) % ids.length], true);
    $("search-text").focus();
  } else if (e.key === "Enter" && e.target === $("search-text")) {
    e.preventDefault();
    if (search.on) choose(search.on); else { runSearch(); if (touch) $("search-text").blur(); }
  }
}
// Command-K on a Mac, where Ctrl-K cuts the rest of a line; Ctrl-K elsewhere.
const mac = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");
function searchShortcut(e) {
  // A keyboard in another script may give its own letter for that key.
  const k = e.key?.toLowerCase() === "k" || (e.code === "KeyK" && !/^[a-z]$/i.test(e.key));
  if (!k || e.shiftKey || e.altKey || e.isComposing || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
  if (!S.session || $("app").hidden) return;
  e.preventDefault();
  if ($("search-sheet").open) closeSheet("search-sheet");
  else if (!document.querySelector(MODAL)) openSearch(); // not over a question or a half-filled form
}

// ---------------------------------------------------------------------------
// actions
// ---------------------------------------------------------------------------
const tooMany = (pane = S) => t("file.over", { n: pane.files.length, over: pane.files.length - 10 });
// The box belongs to the channel that is open: what is in it must not go out in the
// next one. In memory while the page is open; leaveTexts() keeps the words when it goes.
const joined = (...texts) => texts.filter((x) => x.trim()).join("\n");
// The same for a draft before another text, with the people both call.
const joinedWith = ({ body, people = [] }, text, more) => [joined(body, text), [...(body.trim() ? people : []), ...(text.trim() ? shifted(more, body.trim() ? body.length + 1 : 0) : [])]];
function keepDraft(pane = S) {
  const body = pane.$("body").value, { files, replyTo } = pane;
  if (body.trim() || files.length || replyTo) S.drafts.set(placeOf(pane), { body, people: pane.inBox.people, files, replyTo });
  fillBox("", undefined, pane); pane.replyTo = null; pane.files = [];
  renderReplyTo(pane); bodyChanged(pane); renderFiles(pane);
}
// Puts the draft of this channel back in the box, before what was typed and added
// since. That can be too many files: send() waits until some are out.
function bringBack(pane = S) {
  const was = S.drafts.get(placeOf(pane)), box = pane.$("body");
  if (!was) return;
  S.drafts.delete(placeOf(pane));
  endReply(pane); // one message answers one: the one that failed keeps its own
  fillBox(...joinedWith(was, box.value, pane.inBox.people), pane);
  pane.replyTo = was.replyTo;
  pane.files = [...was.files, ...pane.files];
  renderReplyTo(pane); bodyChanged(pane); renderFiles(pane);
  if (pane.files.length > 10) toast(tooMany(pane));
}
function send(e, pane = S) {
  e.preventDefault();
  const typed = pane.$("body").value, body = halfWidthAt(typed, pane).trim(), people = shifted(pane.inBox.people, typed.trimStart().length - typed.length);
  const files = pane.files.slice(), { replyTo, channelId: channel_id, thread } = pane; // it goes here, whatever is opened meanwhile
  if ((!body && !files.length) || isArchived(channel_id)) return;
  if (files.length > 10) { toast(tooMany(pane)); return; }
  const locked = isLocked(channel_id);
  if (locked && !maySay(channel_id)) { toast(t("err.e2e.stopped")); S.secret?.openRoom(channel_id); return; } // the text stays in the box
  if (locked && files.length) { toast(t("err.e2e.notyet")); return; }
  guide.sent = cutPlaces(body, people);
  const out = { key: crypto.randomUUID(), me: S.session.user.id, channel_id, thread, channel: channelName(pane.channelId), body, people, files, replyTo, locked, at: new Date().toISOString(),
    workspace_id: S.workspace.id, uploaded: [], state: "sending", doing: null, tried: false, why: null, sentAt: 0 };
  S.outbox.push(out);
  fillBox("", undefined, pane); pane.replyTo = null; renderReplyTo(pane); bodyChanged(pane); pane.files = []; renderFiles(pane);
  if (pane.at) { pane.at = null; if (pane === S) refreshSoon(); else readAgain(pane).then(redraw, (e) => { console.error(e); S.refreshedAt = Date.now() - 45000; redraw(); }); } // the new message is among the latest
  pane.arriving.set(outId(out), { start: 0, li: null, moves: [] });
  pane.unread.on = pane.unread.go = false;
  pane.first = true; // your own message: always scroll down to it
  renderMessages(pane);
  deliver(out);
}
// ---- the outbox: sent, and not among the messages yet ----
// It is shown at once, as the last message. state: "sending", "sent" (until a read brings
// the real one) or "failed". The key is made once and goes along every time it is sent, so
// the database takes it only once, and a read tells by it that the real one is there.
// tried: it may have arrived although no answer came. workspace_id: where it was written, whichever is open by now.
// again: from the page before this one (leaveTexts), so its files are only what the hub has of them.
// "sending" with a why: takeBack() is only asking whether it arrived.
const outId = (out) => `out-${out.key}`;
const outMessage = (out) => ({ id: outId(out), sender_kind: "human", sender_user_id: out.me, type: "text", body: out.body, mentioned_people: signPlaces(out), created_at: out.at, hop: 0, reply_to_id: out.replyTo?.m.id ?? null, out });
// As the hub will note them.
const signPlaces = ({ body, people = [] }) => [...people].sort((a, b) => a.at - b.at).filter((p, _, all) => new Set(all.slice(0, all.indexOf(p) + 1).map((x) => x.id)).size <= MOST_PEOPLE)
  .map((p) => ({ id: p.id, at: [...body.slice(0, p.at)].length, len: [...body.slice(p.at, p.at + p.len)].length }));
const outNow = (out) => out.state !== "sending" ? null : out.doing ? t("send.uploading", out.doing) : t("out.sending");
const outFiles = (out) => out.files.length ? el("div", { class: "attachments" }, out.files.map((f) => kindOf(storedType(f), f.name) === "image"
  ? el("span", { class: "photo" }, el("img", { src: thumbUrl(f), alt: f.name }))
  : el("span", { class: "file-chip", title: f.name }, f.name)))
  : out.again && out.uploaded.length ? el("div", { class: "attachments" }, out.uploaded.map(({ name }) => el("span", { class: "file-chip", title: name }, name))) : null;
const outFailed = (out, pane = S) => el("div", { class: "out-failed" }, el("p", {}, t("send.failed", { why: friendly(out.why) })),
  !isArchived(out.channel_id) && el("div", { class: "row" }, el("button", { type: "button", onclick: () => { deliver(out); renderMessages(pane); if (!touch) pane.$("body").focus(); } }, t("out.again")),
    el("button", { type: "button", class: "link-btn", onclick: () => takeBack(out, pane) }, t("out.back"))));
// A phone can leave a request hanging. Sending it again does no harm, so it is not waited for forever.
const within = (ms, request) => Promise.race([request, new Promise((_, no) => { setTimeout(() => no(new Error("no answer in time")), ms); })]);
const waits = (out) => S.session?.user.id === out.me && S.outbox.includes(out); // not signed out meanwhile, nor shown by a read
// A file gets a minute, and longer the bigger it is: 100 KB a second is a slow phone.
const uploadTime = (f) => 60000 + f.size / 100;
// Safari ends what is on its way as soon as the page is to be loaded again, and says "pagehide" only later. That is no failure:
// the next page sends it on. So without an answer it is still "sending" for this long; a refusal is said at once.
const MAY_GO = 3000;
const queues = new Map(); // by place (keyOf): one after the other, so they arrive in the order they were sent
function deliver(out) {
  Object.assign(out, { state: "sending", doing: null, why: null });
  const key = keyOf(out.channel_id, out.thread);
  queues.set(key, (queues.get(key) ?? Promise.resolve()).then(() => carry(out)).catch(console.error));
}
// A slot without a token is for the hub, which encrypts the file.
async function uploadToHub(slot, f) {
  const r = await fetch(slot.upload_url, { method: slot.method, headers: slot.headers, body: f });
  if (r.ok) return {};
  throw Object.assign(new Error((await r.json().catch(() => null))?.message ?? `upload did not finish: ${r.status}`), { status: r.status });
}
async function carry(out) {
  if (!waits(out)) return;
  try {
    // Same flow as a bot: ask the hub for an upload slot, upload, then name
    // the files in the message (the database checks them again).
    const n = Math.max(out.files.length, out.uploaded.length);
    while (out.uploaded.length < n) {
      const f = out.files[out.uploaded.length];
      out.doing = { i: out.uploaded.length + 1, n }; renderLists();
      const slot = await within(30000, hub("/owner/attachments", { channel_id: out.channel_id, name: f.name, mime: f.type, size: f.size }));
      // Upload as the type the hub picked. supabase-js takes a Blob's own type,
      // not contentType, so give it a copy with that type.
      const { mime } = slot.attachment;
      const { error } = await within(uploadTime(f), slot.token
        ? sb.storage.from("attachments").uploadToSignedUrl(slot.path, slot.token, f.slice(0, f.size, mime), { contentType: mime }) : uploadToHub(slot, f));
      if (error) throw error;
      if (!waits(out)) return;
      out.uploaded.push(slot.attachment);
    }
    if (out.doing) { out.doing = null; renderLists(); }
    const insert = async () => {
      const locked = out.locked || isLocked(out.channel_id);
      if (!locked) await onlyReaders(out);
      const text = locked ? await sealed(out) : { body: withIds(out.body, out.people), ...(n ? { attachments: out.uploaded } : {}), ...(out.replyTo ? { reply_to_id: out.replyTo.m.id } : {}), ...(out.thread ? { thread_root_id: out.thread } : {}) };
      if (!waits(out)) return {};
      out.tried = true;
      return within(30000, sb.from("messages").insert({ workspace_id: out.workspace_id, channel_id: out.channel_id, sender_kind: "human", sender_user_id: out.me, idempotency_key: out.key, ...text }));
    };
    let { error } = await insert();
    if (/^e2e_stale_epoch/.test(error?.message)) ({ error } = await insert()); // the key changed on the way: sealed again, with the same id
    if (error && error.code !== "23505") throw error; // 23505: it had arrived the time before
  } catch (err) {
    if (!err.code && !err.status) await new Promise((go) => { setTimeout(go, MAY_GO); }); // the database answers with a code, hub() and the storage with a status
    const there = out.tried && waits(out) ? await arrived(out).catch(() => null) : false; // null: could not find out
    if (!waits(out)) return;
    if (!there) {
      if (there === false && err.code) Object.assign(out, { tried: false, uploaded: out.again ? out.uploaded : [] }); // refused, maybe for its files
      Object.assign(out, { state: "failed", doing: null, why: err });
      guide.sent = ""; renderGuide(); renderLists();
      const here = paneWith(keyOf(out.channel_id, out.thread));
      toast(t(here ? "send.failed" : "send.failed.there", { channel: out.channel, why: friendly(err) }), here ? 3500 : 8000);
      return;
    }
  }
  if (!waits(out)) return;
  Object.assign(out, { state: "sent", doing: null, sentAt: Date.now() });
  if (!paneWith(keyOf(out.channel_id, out.thread))) { S.outbox = S.outbox.filter((o) => o !== out); sweepThumbs(); }
  renderLists();
  // While the connection is up its event brings the real one; if not, a read does.
  if (S.downSince) refreshSoon(); else setTimeout(() => { if (S.outbox.includes(out)) refreshSoon(); }, 1500);
}
// For a 🔒 channel: nothing readable leaves the device. Whom it answers and calls is in the
// envelope, signed, and the database takes it from there.
async function sealed(out) {
  if (out.files.length) throw new Error("e2e_not_yet");
  await S.secretReady;
  if (!S.secret?.rooms) throw new Error("e2e_stopped");
  const e2e = await S.secret.rooms.seal(out.channel_id, { key: out.key, text: out.body, mentions: calledIn(out.body, out.channel_id), replyTo: out.replyTo?.m.id ?? null });
  return { id: out.key, body: "", e2e };
}
async function arrived(out) {
  const rows = must(await within(10000, sb.from("messages").select("idempotency_key").eq("sender_user_id", out.me).eq("idempotency_key", out.key).limit(1)));
  return rows.some((m) => m.idempotency_key === out.key);
}
// Back into the box, to change it or to drop it. It becomes a new message then, so
// first make sure that it did not arrive after all.
async function takeBack(out, pane = S) {
  if (out.state !== "failed") return;
  if (out.tried) {
    Object.assign(out, { state: "sending" }); renderMessages(pane);
    let there = null;
    try { there = await arrived(out); } catch (err) { if (waits(out)) toast(t("out.unsure", { why: friendly(err) }), 5000); }
    if (!waits(out)) return;
    out.state = there ? "sent" : "failed"; out.sentAt = Date.now();
    if (there) { toast(t("out.arrived")); refreshSoon(); }
    renderLists(); // its channel may be in another one by now
    if (there !== false || placeOf(pane) !== keyOf(out.channel_id, out.thread)) return;
  }
  S.outbox = S.outbox.filter((o) => o !== out);
  S.drafts.set(placeOf(pane), out.again ? { ...out, replyTo: null } : out);
  bringBack(pane); renderReadOnly(channelById(pane.channelId), pane); renderMessages(pane); pane.$("body").focus();
  if (out.again && out.uploaded.length) toast(t("out.files.again"), 6000);
}
function openNewChannel() {
  $("new-channel").reset(); $("new-channel-msg").textContent = ""; lockAsked = false;
  newKind();
  $("new-channel-bots").replaceChildren(...S.agents.map((a) => el("label", {}, el("input", { type: "checkbox", value: a.id }), face(a.handle, botHealth(a)), el("span", {}, a.display_name))));
  openSheet("new-sheet");
  const look = () => { if ($("new-sheet").open) newKind(); };
  S.secretReady?.then(look); // what is known by then: askLock() may ask once more
  askLock().then(look);
}
// Everyone sees the switch where some plan has 🔒 channels. Pressed by who may not make one, it stays off and says why;
// by who may but has no keys here yet, it leads to them, and is on once they are made. Only the person turns it off:
// whatever changes meanwhile, a normal channel is never made of what was asked for as a 🔒 one.
let lockAsked = false; // pressed without the plan: the reason stays
const mayLock = () => !!S.lock?.open && !!S.secret?.rooms && S.channels.every((c) => "e2e" in c);
const wantsLocked = () => $("new-kind-locked").checked;
function pressLock(e) {
  if (!e.target.checked || mayLock()) return;
  e.preventDefault(); // it stays off
  if (S.lock?.open) getKeys(); else { lockAsked = true; setTimeout(newKind); } // it still counts as on until this click is over
}
// The keys are here now. Whoever went back before that keeps it off.
function keysMade(here) {
  if (!$("new-sheet").open) return;
  if (here && mayLock()) { $("new-kind-locked").checked = true; $("new-kind-locked").focus(); }
  newKind();
}
function newKind() {
  const { plan: name, open } = S.lock ?? {}, on = wantsLocked(), pill = $("new-kind-plan");
  $("new-channel-kind").hidden = !on && !open && !name;
  pill.hidden = !!open || !name; pill.textContent = name ?? "";
  $("new-channel-pick").hidden = !S.agents.length || on; // bots come into a 🔒 one after comparing keys
  const note = $("new-kind-note"), next = [
    !open && (on || lockAsked) ? el("div", { class: "lock-plan" },
      el("p", {}, t(name ? "new.kind.plan" : "new.kind.noplan", { name }), S.secret?.hasKeys ? el("span", {}, t("new.kind.kept")) : null),
      planNow() ? el("button", { type: "button", class: "small-btn", onclick: openPlan }, t("plan.open")) : null) : null,
    on ? el("ul", {}, ["new.lock.sealed", "new.lock.sees", "new.lock.bots", "new.lock.code", "e2e.unreviewed"].map((k) => el("li", {}, t(k)))) : null].filter(Boolean);
  if (note.textContent !== next.map((n) => n.textContent).join("")) note.replaceChildren(...next); // the same again would be read out again
}
// The keys couldn't be read or loaded, or there are none yet.
async function getKeys(then = keysMade) {
  if (!S.secret) await askLock();
  if (!$("new-sheet").open) return;
  if (!S.secret) { toast(t("e2e.still")); return; }
  if (S.secret.rooms) then(true); else S.secret.open(then);
}
async function newChannel(e) {
  e.preventDefault();
  const msg = $("new-channel-msg"), btn = $("new-channel-submit");
  const name = $("new-channel-name").value.trim().toLowerCase().replace(/^#/, "").replace(/\s+/g, "-");
  if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(name)) {
    msg.textContent = t(name ? "new.badname" : "new.noname");
    $("new-channel-name").focus();
    return;
  }
  const bots = [...$("new-channel-bots").querySelectorAll("input:checked")].map((i) => i.value);
  const locked = wantsLocked();
  if (locked && !S.secret?.rooms) { // the keys went since it was turned on
    msg.textContent = "";
    if (!S.lock?.open) msg.textContent = t("new.failed", { why: friendly({ message: "e2e_plan" }) });
    else getKeys((here) => { // here again, but nothing was made: whoever pressed is told, on the button to press
      keysMade(here);
      if (here && mayLock() && $("new-sheet").open) { msg.textContent = t("new.again", { button: t("new.title") }); btn.focus(); }
    });
    return;
  }
  msg.textContent = ""; btn.disabled = true; say(btn, () => t("new.busy"));
  try {
    const c = locked ? { id: await S.secret.rooms.create(S.workspace.id, name), name }
      : must(await sb.from("channels").insert({ workspace_id: S.workspace.id, name, created_by: S.session.user.id }).select())[0];
    let missed = null;
    if (bots.length && !locked) {
      const { error } = await sb.from("channel_members").insert(bots.map((agent_id) => ({ workspace_id: S.workspace.id, channel_id: c.id, kind: "agent", agent_id, permission: "post", added_by: S.session.user.id })));
      missed = error;
    }
    await loadWorkspace();
    closeSheet("new-sheet"); closeMenu();
    created = { id: c.id, at: Date.now() };
    await openChannel(c.id);
    toast(missed ? t("new.done.nobots", { channel: c.name, why: friendly(missed) }) : t("new.done", { channel: c.name }));
  } catch (err) {
    const taken = err.code === "23505" && S.archived.some((c) => c.name === name);
    msg.textContent = taken ? t("new.archived", { channel: name, settings: t("set.title"), archived: t("archived.title") }) : t("new.failed", { why: friendly(err) });
    if (taken) msg.append(" ", toArchived(() => closeSheet("new-sheet")));
    if (/^e2e_plan/.test(err.message) && S.lock) { S.lock.open = false; newKind(); } // over since the page asked
  }
  finally { btn.disabled = false; say(btn, () => t("new.title")); }
}
async function addBot(agentId, channel = S.channelId) { // another may be open by the time it answers
  try {
    const { error } = await within(15000, sb.from("channel_members").insert({ workspace_id: S.workspace.id, channel_id: channel, kind: "agent", agent_id: agentId, permission: "post", added_by: S.session.user.id }));
    if (error && error.code !== "23505") throw error; // 23505: it is in already, as after an answer that came too late
    added.add(`${channel} ${agentId}`);
    const a = S.agents.find((x) => x.id === agentId);
    if (a) toast(t("members.added", { handle: a.handle, channel: channelById(channel)?.name }));
    refreshSoon();
    return true;
  } catch (err) { toast(t("members.add.failed", { why: friendly(err) })); refreshSoon(); } // it may have got in all the same
}
async function removeBot(m, a, c) {
  if (!m || !await ask(t("members.remove.ask", { who: `@${a.handle}`, channel: c.name }), t("members.remove.text"), t("members.remove"), false)) return;
  try {
    const gone = must(await sb.from("channel_members").delete().eq("id", m.id).select("id")); refreshSoon();
    if (gone.length) return true;
    toast(t("members.remove.failed", { why: t("members.remove.none") })); loadSeats(a.id); // no error: the hub only leaves out what one may not take away, or what is gone
  } catch (err) { toast(t("members.remove.failed", { why: friendly(err) })); }
}
async function revoke(c, a, text = t("bot.revoke.text")) {
  if (!await ask(t("bot.revoke.ask", { handle: a.handle }), text, t("bot.revoke.yes"))) return;
  try {
    const r = await hub(`/owner/connectors/${c.id}/revoke`, { reason: "revoked from web" });
    toast(t("bot.revoke.done", { n: r.failed_events }));
    refreshSoon(true);
  } catch (err) { toast(t("bot.revoke.failed", { why: friendly(err) })); }
}

async function saveHumanOnly(a, inp) {
  try {
    const r = await hub(`/owner/agents/${a.id}/human-only`, { human_only: inp.checked });
    toast(t(!r.human_only ? "bot.humanonly.off" : r.failed_events ? "bot.humanonly.on.failed" : "bot.humanonly.on", { handle: a.handle, n: r.failed_events }));
    refreshSoon(true);
  } catch (err) { inp.checked = !inp.checked; toast(t("save.failed", { why: friendly(err) })); }
}

async function resumeBot(a) {
  try {
    await hub(`/owner/agents/${a.id}/resume`);
    toast(t("plan.resumed", { handle: a.handle }));
    refreshSoon(true);
  } catch (err) { toast(t("save.failed", { why: friendly(err) })); }
}

const neverCame = (a) => !S.connectors.some((c) => c.agent_id === a.id);
// The hub takes back the connect codes of a bot that is deleted.
async function deleteBot(a) {
  if (!await ask(t("bot.delete.ask", { handle: a.handle }), t(neverCame(a) ? "bot.delete.never" : "bot.delete.text", { handle: a.handle }), t("bot.delete.yes"))) return;
  try {
    const r = await hub(`/owner/agents/${a.id}/delete`, {});
    closeSheet("bot-sheet");
    if (S.connect?.handle === a.handle) connectDone(); // its code is no good any more
    toast(t("bot.delete.done", { handle: r.handle ?? a.handle }));
    refreshSoon(true);
  } catch (err) { toast(t("bot.delete.failed", { why: friendly(err) })); }
}

async function addHostedEcho() {
  try {
    const r = await hub("/owner/hosted-echo", { workspace_id: S.workspace.id, channel_ids: [S.channelId] });
    closeSheet("add-sheet"); closeMenu();
    toast(t(r.created ? "echo.created" : "echo.added"));
    refreshSoon(true);
  } catch (err) { toast(t("members.add.failed", { why: friendly(err) })); }
}

const SITE = "https://weiting-tw.github.io/Botdle/";
const MCP_URL = SUPABASE_URL + "/functions/v1/mcp";
function connectCommand(code) {
  const how = $("connect-run").value;
  return `curl -fsSL ${SITE}install.sh | sh -s -- ${code}${how ? " " + how : ""}`;
}
function agentPrompt(code) {
  const how = $("connect-run").value;
  const path = how ? t("prompt.run", { command: connectCommand(code) }) : t("prompt.choose");
  return t("prompt", { url: `${SITE}llms.txt`, code, path });
}
// Text to copy: an address breaks only after its host, the code stands out.
function showCopyable(id, text) {
  $(id).replaceChildren(...text.split(/(https:\/\/\S+|bdd_\S+|--[a-z]+)/).map((part) => {
    if (part.startsWith("bdd_")) return el("b", {}, part);
    if (/^--[a-z]/.test(part)) return el("span", { class: "whole" }, part);
    const url = /^(https:\/\/[^/]+\/)(.*)$/.exec(part);
    return url ? el("span", {}, el("span", { class: "whole" }, url[1]), el("wbr"), el("span", { class: "whole" }, url[2])) : part;
  }));
}
// The add sheet: pick how the bot connects, then only that way's steps.
const ADD_TITLE = { pick: "add.title", code: "add.title", mcp: "add.title.mcp", pair: "add.title.pair" };
function showAdd(view) {
  for (const v of Object.keys(ADD_TITLE)) $(`add-${v}`).hidden = v !== view;
  say($("add-title"), () => t(ADD_TITLE[view]));
  $("add-back").hidden = view === "pick" || !!S.connect; // a code that was made stays in view until it is connected
  if (view === "mcp") for (const li of $("add-mcp").querySelectorAll("li.done")) li.classList.remove("done"); // ticked for the bot before
  if (view === "code") { say($("add-place"), addPlace); renderConnectPreview(); renderConnectStatus(); }
}
const addPlace = () => parts("add.place", { name: S.workspace?.name ?? "" });
// Closing while it waits keeps the code: "add a bot" comes back to it.
function openAdd() { showAdd(S.connect ? "code" : "pick"); openSheet("add-sheet"); lookWakes(); }
function renderConnectPreview() {
  const name = $("connect-name").value.trim(), handle = $("connect-handle").value.trim();
  $("connect-preview").replaceChildren(face(handle || "bot"), el("span", {}, el("b", {}, name || t("add.preview.name")), el("span", {}, `@${handle || t("add.preview.handle")}`)));
}
function addStep(n) {
  [...$("add-steps").children].forEach((li, i) => { li.className = i < n ? (i === n - 1 ? "on now" : "on") : ""; });
}
function showWay(way) {
  for (const w of ["prompt", "cmd"]) $(`way-${w}`).hidden = w !== way;
  say($("way-other"), () => t(way === "cmd" ? "add.way.prompt" : "add.way.cmd"));
}
// The command and the sentence for the agent, for the code in S.connect.
// What the picked way means, in a sentence under the menu.
const showRun = () => say($("connect-run-help"), () => { const how = $("connect-run").value; return !how ? t("add.run.none.help") : how === "--echo" ? t("add.run.echo.help") : t("add.run.auto.help"); });
function showConnect() {
  if (!S.connect?.code) return;
  for (const [id, text] of [["connect-cmd", connectCommand(S.connect.code)], ["connect-prompt", agentPrompt(S.connect.code)]]) {
    if ($(id).textContent !== text) $(id).closest("li").classList.remove("done"); // what was copied is another text
    showCopyable(id, text);
  }
}
// The code, how to hand it over, and until when. A phone may load this page again
// while someone is in another app handing the code to their bot, so the tab keeps it
// until it is used, has expired, or they sign out.
const CONNECT = "botdle.connect";
const dropCode = () => { try { sessionStorage.removeItem(CONNECT); sessionStorage.removeItem(RESUME); } catch { /* storage may be blocked */ } };
function showCode() {
  const c = S.connect;
  showConnect();
  showRun();
  say($("connect-note"), () => t("add.note", { time: hhmm(c.expiresAt) }) + (c.joins ? t("add.note.joins", { handle: c.handle }) : ""));
  $("connect-form").hidden = true;
  $("connect-result").hidden = false;
}
function restoreConnect() {
  try {
    const { user, workspace, ...c } = JSON.parse(sessionStorage.getItem(CONNECT)) ?? {};
    if (user === S.session.user.id && workspace && workspace !== S.workspace.id) return; // it is there again when they go back
    if (user === S.session.user.id && Date.now() < new Date(c.expiresAt).getTime()) { S.connect = c; showCode(); } else dropCode();
  } catch { dropCode(); }
}
// A bot that is here already stays in its channels: it may be in none but paused ones, which can't be picked.
const staysPut = (handle) => S.agents.some((a) => a.handle === handle) && S.channels.some((c) => isPaused(c));
async function createConnect(e, again = null) {
  e?.preventDefault();
  const handle = $("connect-handle").value.trim() || slug($("connect-name").value);
  const channel_ids = again ?? [...document.querySelectorAll("#connect-channels input:checked")].map((i) => i.value);
  say($("connect-msg"), () => "");
  if (!channel_ids.length && !staysPut(handle)) { say($("connect-msg"), () => t("add.nochannel")); return; }
  const btn = $("connect-submit");
  btn.disabled = true; say(btn, () => t("add.busy"));
  try {
    const r = await hub("/owner/connect", {
      workspace_id: S.workspace.id, handle, display_name: $("connect-name").value.trim() || handle, channel_ids,
    });
    // The code was made 30 minutes before it expires, by the server's clock.
    const madeAt = r.expires_at ? new Date(r.expires_at).getTime() - 30 * 60 * 1000 : Date.now();
    S.connect = { handle: r.agent.handle, display_name: r.agent.display_name, channel_ids, code: r.connect_code, expiresAt: r.expires_at, madeAt, joins: !!r.joins_existing };
    try { sessionStorage.setItem(CONNECT, JSON.stringify({ user: S.session.user.id, workspace: S.workspace.id, ...S.connect })); } catch { /* storage may be blocked */ }
    showCode();
    showAdd("code");
    refreshSoon(true); renderGuide();
  } catch (err) { say($("connect-msg"), () => t("add.failed", { why: friendly(err) })); }
  finally { btn.disabled = false; say(btn, () => t("add.next")); }
}
async function connectAgain() {
  const c = S.connect; if (!c) return;
  $("connect-handle").value = c.handle; $("connect-name").value = c.display_name || c.handle;
  await createConnect(null, c.channel_ids); // it is in these, also when one is paused by now
}
function forgetConnect() {
  S.connect = null; dropCode();
  $("connect-result").hidden = true; $("connect-form").hidden = false;
  $("connect-form").reset(); delete $("connect-handle").dataset.touched;
  for (const d of document.querySelectorAll("#connect-howto .full-text")) d.open = false; // folded again for the next bot
  showWay("prompt"); showAdd("pick");
}
// ---- a bot on MCP: does a mention wake it? ----
// Not unless it subscribed to mentions, which only the roster tells. S.connect.wakes is what is known of the bot that
// is connected: yes is undefined until the first answer, and false when that didn't come. An answer goes to the object
// it was asked for, so one about another bot, workspace or person changes nothing here.
const schedulePrompt = (handle) => t("schedule.prompt", { you: handle ? t("schedule.you", { handle }) : "" });
const WAKES_AGAIN = 15000;
async function lookWakes() {
  const c = S.connect, w = c?.wakes;
  if (!w || w.busy || !$("add-sheet").open || document.hidden || Date.now() - w.at < WAKES_AGAIN) return;
  Object.assign(w, { busy: true, at: Date.now() });
  try {
    const late = new Promise((_, no) => { setTimeout(() => no(new Error("no answer in time")), 10000); }); // a phone can leave a request hanging
    const roster = await Promise.race([sb.rpc("channel_roster", { p_channel_id: c.channel_ids[0] }).then(must), late]);
    w.yes = roster.find((b) => b.agent_id === w.agent)?.connection?.kind === "mcp_webhook";
  } catch (err) { console.error(err); w.yes ??= false; }
  w.busy = false;
  if (S.session && S.connect?.wakes === w) renderConnectStatus();
}
// The line under its name and what to paste to it, put in place: the face may be waking up, and the button may say "copied".
function renderWakes(c, agent) {
  const box = $("connect-status"), help = $("connect-help"), part = $("connect-schedule"), pre = $("connect-schedule-text");
  if (!agent) c.wakes = null;
  else if (c.wakes?.agent !== agent.id) c.wakes = { agent: agent.id, yes: undefined, at: 0, busy: false };
  const w = c.wakes, tall = $("add-sheet").offsetHeight, was = part.hidden;
  const says = !w ? t("add.ok.help") : w.yes === undefined ? "" : t(w.yes ? "add.ok.help" : "add.ok.mcp.help");
  if (help && help.textContent !== says) help.textContent = says;
  part.hidden = !w || w.yes === true;
  part.classList.toggle("wait", !!w && w.yes === undefined);
  const prompt = part.hidden ? "" : schedulePrompt(c.handle);
  if (pre.textContent !== prompt) pre.textContent = prompt;
  if (!was && part.hidden) fillSheet(box, tall); else if (was && !part.hidden) box.style.minHeight = "";
  lookWakes();
}
// What went out of the sheet leaves its room to the bot, so that the sheet doesn't jump.
function fillSheet(box, tall) {
  const less = tall - $("add-sheet").offsetHeight;
  if (less > 0) box.style.minHeight = `${box.offsetHeight + less}px`;
}
function connectDone() { forgetConnect(); closeSheet("add-sheet"); }
// The live line at the top of the add sheet's result: has the bot used the code,
// is it running, and what to do next.
function renderConnectStatus() {
  const c = S.connect, box = $("connect-status");
  if (!c) { box.replaceChildren(); $("connect-schedule").hidden = true; $("connect-howto").hidden = false; $("connect-again").hidden = false; addStep(1); return; }
  const agent = S.agents.find((a) => a.handle === c.handle);
  $("connect-cancel").hidden = !agent || !neverCame(agent); // one that was here before is not taken away
  // A code for an existing bot joins its connector: watch for that connector
  // checking in after the code was made instead of for a new one.
  const since = (t) => t && new Date(t).getTime() >= c.madeAt - 60 * 1000;
  const conn = agent && S.connectors
    .filter((x) => x.agent_id === agent.id && x.status !== "revoked"
      && (since(x.paired_at) || (c.joins && (since(x.last_poll_at) || since(x.last_heartbeat_at)))))
    .sort((x, y) => new Date(y.paired_at) - new Date(x.paired_at))[0];
  // Drawn again only when it says something else, or a check-in would cut the
  // waking up short. The dot follows how the bot is.
  const h = conn && health(conn), ch = S.channels.find((x) => x.id === c.channel_ids[0]);
  const expired = !conn && c.expiresAt && Date.now() > new Date(c.expiresAt).getTime();
  const says = JSON.stringify([lang, c.handle, !conn ? (expired ? "expired" : "waiting") : h.notStarted ? "idle" : isMcp(conn) ? "mcp" : "ok", conn && ch && [ch.id, ch.name]]);
  const same = box.firstChild && says === renderConnectStatus.says;
  renderConnectStatus.says = says;
  const asleep = box.querySelector(".face")?.getBoundingClientRect(), tall = $("add-sheet").offsetHeight;
  // Once the code is used it is spent: hide the sentence and the command.
  if (conn) dropCode();
  const held = $("connect-howto").contains(document.activeElement);
  $("connect-howto").hidden = !!conn || !!expired; // nobody should paste a code that is no good any more
  $("connect-again").hidden = !!conn;
  $("connect-other").hidden = !!conn;
  $("connect-done").textContent = t(conn ? "done" : "add.later");
  c.online = false;
  addStep(conn ? 3 : 2);
  $("connect-again").classList.toggle("primary", !!expired);
  if (held && $("connect-howto").hidden) $(conn ? "connect-done" : "connect-again").focus({ preventScroll: true }); // what had the focus is gone
  if (conn && !h.notStarted) c.online = true;
  const mcp = c.online && isMcp(conn) ? agent : null;
  if (same) {
    const dot = box.querySelector(".dot");
    if (dot && conn) { dot.className = `dot ${h.cls}`; dot.replaceChildren(...statusDot(h).childNodes); dot.parentNode.classList.toggle("busy", !!h.busy); }
    renderWakes(c, mcp);
    return;
  }
  box.className = "status-box"; box.style.minHeight = ""; $("connect-schedule").hidden = true;
  if (!conn) {
    box.classList.add(expired ? "bad" : "wait");
    box.replaceChildren(...(expired
      ? [el("span", {}, t("add.expired"))]
      : [face(c.handle, { cls: "", online: false }), el("b", {}, t("add.waiting", { handle: c.handle }))]));
    return;
  }
  if (h.notStarted) {
    const said = /^--(claude|hermes|echo)/.exec($("connect-run").value)?.[1]; // picked for the command, one page back
    if (said && !S.startKind.has(c.handle)) S.startKind.set(c.handle, said === "echo" ? "other" : said);
    box.classList.add("warn");
    box.replaceChildren(el("b", {}, t("add.idle", { handle: c.handle })),
      t(knowsKind(conn) ? "add.idle.help" : "add.idle.pick"), ...startRows(conn, c.handle, t("add.idle.more")));
    return;
  }
  box.classList.add("ok");
  renderConnectStatus.was = asleep;
  box.replaceChildren(face(c.handle, h), el("b", {}, t(mcp ? "add.ok.mcp" : "add.ok", { handle: c.handle })),
    el("span", { id: "connect-help" }),
    ...(ch ? [el("button", { type: "button", class: "primary wide", onclick: () => greet(ch.id, c.handle) }, t("add.greet", { channel: ch.name }))] : []));
  renderWakes(c, mcp);
  fillSheet(box, tall); // at the very moment there is something to look at
}
async function greet(channelId, handle) {
  closeMenu();
  connectDone();
  await openChannel(channelId);
  fillBox(...joinedWith({ body: t("add.greeting", { handle }) }, $("body").value, S.inBox.people)); bodyChanged(); // there can be a draft
  $("body").focus();
}
// Copy that works on phones too: the Clipboard API where allowed, otherwise
// a hidden textarea and execCommand("copy"). The button itself says so, and
// after a moment its own words again (data-i18n). what: "command", "prompt" or "url".
// The textarea goes into the open sheet the button is in: outside of it nothing can take the focus, and nothing is copied.
function legacyCopy(text, btn) {
  const ta = el("textarea", { readonly: true, style: "position:fixed;top:0;left:0;opacity:0;font-size:16px" });
  const had = document.activeElement;
  ta.value = text;
  (btn?.closest("dialog[open]") ?? document.body).append(ta);
  ta.focus({ preventScroll: true }); ta.select(); ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (_) { ok = false; }
  ta.remove();
  had?.focus({ preventScroll: true });
  return ok;
}
async function copyText(text, what, btn) {
  let ok = false;
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; } } catch (_) { ok = false; }
  if (!ok) ok = legacyCopy(text, btn);
  if (btn) {
    btn.textContent = t(ok ? "copied" : "copy.hold");
    btn.classList.toggle("done", ok);
    btn.closest(".do-steps > li")?.classList.toggle("done", ok); // that step is ticked off
    const full = btn.parentNode?.querySelector(".full-text");
    if (full && !ok) full.open = true; // to select and copy by hand
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = t(btn.getAttribute("data-i18n")); btn.classList.remove("done"); }, 2500);
  }
  toast(ok ? t("copied.what", { what: t(`what.${what}`) }) : t("copy.failed"));
  return ok;
}

// The link to a thread. Where nothing can be copied it is shown, marked, to be copied by hand.
async function copyThreadLink(channel, thread) {
  const url = `${location.origin}${location.pathname}#c=${channel}&t=${thread}`;
  if (await copyText(url, "thread")) return;
  const box = el("input", { type: "text", readonly: true, value: url, "aria-label": t("what.thread"), onfocus: () => box.select() });
  const again = ask(t("thread.copy"), [box], t("retry"), false, t("close"));
  box.focus();
  if (await again) copyThreadLink(channel, thread);
}

function slug(s) { return (s || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "bot"; }
// Why looking up, approving or rejecting a pairing code failed. After too many
// wrong codes the hub refuses all three, right code or not.
const pairWhy = (err, key, why = friendly(err)) => /too many wrong codes/i.test(err.message) ? t("pair.blocked") : t(key, { why });
async function pairLookup(e) {
  e?.preventDefault();
  const code = $("pair-code").value.trim();
  if (!code) return;
  say($("pair-msg"), () => "");
  try {
    const info = await hub("/owner/pair/lookup", { user_code: code });
    S.pending = { code, info };
    const caps = info.capabilities || [];
    const rows = (list) => list.flatMap(([k, v]) => [el("dt", {}, t(`pair.${k}`)), el("dd", {}, v)]);
    say($("pair-info"), S.pairSays = () => rows([["workspace", S.workspace.name], ["name", info.requested_name || t("pair.noname")],
      ["wakes", t(caps.includes("session_wake") ? "pair.wakes.yes" : "pair.wakes.no")], ["until", fmtTime(info.expires_at)]]));
    say($("pair-more"), () => rows([["mode", info.requested_mode], ["caps", caps.join(", ") || t("pair.nocaps")], ["version", info.connector_version || "?"]]));
    $("pair-more").parentNode.open = false;
    $("pair-handle").value = slug(info.requested_name);
    $("pair-display").value = info.requested_name || "";
    $("pair-channels").replaceChildren(); renderBotChannels($("pair-channels"));
    $("pair-review").hidden = false;
  } catch (err) { say($("pair-msg"), () => pairWhy(err, "pair.notfound")); }
}
async function pairApprove() {
  const p = S.pending; if (!p || !$("pair-handle").reportValidity()) return;
  const channel_ids = [...document.querySelectorAll("#pair-channels input:checked")].map((i) => i.value);
  if (!channel_ids.length && !staysPut($("pair-handle").value.trim())) { say($("pair-msg"), () => t("add.nochannel")); return; }
  say($("pair-msg"), () => "");
  try {
    const r = await hub("/owner/pair/approve", {
      user_code: p.code, workspace_id: S.workspace.id, handle: $("pair-handle").value.trim(),
      display_name: $("pair-display").value.trim(), channel_ids,
    });
    $("pair-review").hidden = true; $("pair-code").value = ""; S.pending = null;
    say($("pair-msg"), () => t("pair.approved", { handle: r.agent.handle }));
    sessionStorage.removeItem("botdle.pair");
    refreshSoon(true);
  } catch (err) { say($("pair-msg"), () => pairWhy(err, "pair.failed")); }
}
async function pairCancel() {
  const p = S.pending; if (!p) return;
  let r;
  try { r = await hub("/owner/pair/cancel", { user_code: p.code }); }
  catch (err) { say($("pair-msg"), () => pairWhy(err, "pair.deny.failed")); return; }
  $("pair-review").hidden = true; S.pending = null;
  // Not cancelled: it ran out, or was approved or rejected in another tab.
  say($("pair-msg"), () => t(r.cancelled ? "pair.denied" : "pair.gone"));
  sessionStorage.removeItem("botdle.pair");
}

// ---------------------------------------------------------------------------
// first steps: from signing in to the first answer from your own bot
// ---------------------------------------------------------------------------
// Three steps above the conversation, for someone whose own bot never said anything
// here: say hello to the built-in one, connect your own, ask it something. A step is
// done when the data says so, not when a button was pressed. That it was put away
// ("off"), or asked for again ("on"), goes with the account, in its user_metadata, so
// that it is the same on every device. People can write that themselves: it says what
// to show, never what someone may do.
// A plain member can't connect a bot, so they get one step instead: which bots are here,
// and how to call one. It has a mark of its own (guide_member): someone who is made an
// admin later still gets the three.
const GUIDE = "botdle.guide."; // by person: "off" on this device, until the account has it
// hello: the built-in bot has answered. by: the id of their own bot that did.
// again: asked for after all was done, so it stays until it is closed. open: unfolded,
// on a phone. sent: what was just sent, until it is among the messages. member: it is the
// one step, and since: only an answer to what they said after this counts as its end.
const guide = { member: false, since: 0, on: false, hello: false, by: null, again: false, open: false, drawn: "", sent: "", run: 0 };
const isBuiltin = (a) => S.connectors.some((c) => c.agent_id === a.id && isHosted(c));
const hadOwnBot = () => S.connectors.some((c) => !isHosted(c) && (hasStarted(c) || c.status === "revoked"));
// Whether an answer still counts: for the same person, and nothing was started since.
function guideRun() {
  const run = ++guide.run, me = S.session.user.id;
  return () => run === guide.run && S.session?.user.id === me;
}
const guideKey = () => GUIDE + (guide.member ? "member." : "") + S.session.user.id;
const markGuide = (mark) => markAccount(guideKey(), guide.member ? "guide_member" : "guide", mark);
async function markAccount(key, name, mark) {
  try { if (mark === "off") localStorage.setItem(key, mark); else localStorage.removeItem(key); } catch { /* storage may be blocked */ }
  try {
    const { error } = await (markAccount.now = sb.auth.updateUser({ data: { [name]: mark } })); // the server leaves the other keys alone
    if (!error && mark === "off") localStorage.removeItem(key);
  } catch { /* "off" is sent again when the page is loaded the next time */ }
}
// Who has said anything, in any channel: { hello, by }. null: it can't be read.
async function whoSpoke() {
  const one = async (hosted) => {
    const ids = [...new Set(S.connectors.filter((c) => isHosted(c) === hosted).map((c) => c.agent_id))];
    if (!ids.length) return null;
    const [m] = must(await sb.from("messages").select("sender_agent_id").eq("workspace_id", S.workspace.id).in("sender_agent_id", ids).limit(1));
    return m?.sender_agent_id ?? null;
  };
  try {
    const [hello, by] = await Promise.all([one(true), one(false)]);
    return { hello: !!hello, by };
  } catch (e) { console.error(e); return null; }
}
const fromMe = (m) => m.sender_kind === "human" && m.sender_user_id === S.session.user.id;
const sentAt = (m) => new Date(m.created_at).getTime();
// What this person said last in this workspace, in any channel, and whether a bot has
// answered it: { last, answered }. null: it can't be read.
async function whatISaid() {
  const read = () => sb.from("messages").select("id,created_at").eq("workspace_id", S.workspace.id);
  try {
    const mine = must(await read().eq("sender_user_id", S.session.user.id).order("created_at", { ascending: false }).limit(20));
    const answers = mine.length ? must(await read().eq("sender_kind", "agent").in("reply_to_id", mine.map((m) => m.id)).limit(1)) : [];
    return { last: mine.length ? sentAt(mine[0]) : 0, answered: answers.length > 0 };
  } catch (e) { console.error(e); return null; }
}
// Signing in doesn't wait for this.
async function startGuide() {
  Object.assign(guide, { member: onlyMember(), since: 0 });
  const current = guideRun(), key = guideKey(), name = guide.member ? "guide_member" : "guide";
  let kept = null;
  try {
    kept = localStorage.getItem(key);
    if (kept && kept !== "off") localStorage.removeItem(key); // "on hello": the steps were kept here once
  } catch { /* storage may be blocked */ }
  if (kept === "off") { markGuide("off"); return; }
  if (S.session.user.user_metadata?.[name] === "off") return;
  // The session kept here may be from before it was put away on another device.
  const latest = async () => { try { return (await sb.auth.getUser()).data.user; } catch { return null; } };
  const [user, spoke] = await Promise.all([latest(), guide.member ? whatISaid() : whoSpoke()]);
  if (!current()) return;
  const mark = (user ?? S.session.user).user_metadata?.[name];
  if (mark === "off") return;
  if (guide.member) {
    if (!spoke) return; // it can't be read: better not to welcome someone who has long been here
    if (mark === "on" ? spoke.answered : spoke.last) { markGuide("off"); return; }
    guide.on = true;
    if (mark !== "on") markGuide("on"); // so that it goes on when they have said something and wait for the answer
    renderGuide(); return;
  }
  if (spoke?.by) { markGuide("off"); return; }
  if (!spoke && hadOwnBot()) return;
  if (mark !== "on" && S.connectors.some((c) => !isHosted(c) && c.status === "revoked")) return; // had one before
  Object.assign(guide, spoke, { on: true });
  renderGuide();
}
async function openGuide() {
  guide.member = onlyMember();
  const current = guideRun(), spoke = await (guide.member ? whatISaid() : whoSpoke());
  if (!current()) return;
  if (guide.member) { // only to look at again: what the account has stays
    Object.assign(guide, { on: true, open: true, drawn: "", since: spoke?.last ?? Math.max(0, ...S.messages.filter(fromMe).map(sentAt)) });
    renderGuide(); $("guide").querySelector("button:not(.guide-fold)")?.focus(); return;
  }
  Object.assign(guide, spoke, { on: true, open: true, drawn: "" }); // drawn again: it may be there already, folded
  guide.again = guideAt().step === 3;
  if (!guide.again) markGuide("on");
  renderGuide(); $("guide").querySelector("button:not(.guide-fold)")?.focus();
}
function closeGuide() {
  guide.run++; // nor may an answer on its way bring it back
  const { again } = guide;
  Object.assign(guide, { on: false, again: false });
  renderGuide();
  if (!again) markGuide("off");
}
// Bots that don't answer at once: with MCP only when something else starts them,
// others when their schedule has them look, for example once an hour.
function pace(c) {
  return isMcp(c) ? "mcp." : isVisitor(c) || (c.observed_poll_interval_seconds ?? 0) >= 300 ? "slow." : "";
}
// Where someone is: { step, bot, how }. how: what there is to say about that step.
function guideAt() {
  const here = botsHere(), echo = here.find(isBuiltin), own = S.agents.filter((a) => !isBuiltin(a));
  const said = (a) => S.messages.some((m) => m.sender_agent_id === a.id);
  // The one that is here first, then the one connected last.
  const running = own.filter((a) => { const c = liveConnector(a.id); return c && hasStarted(c) && !c.away_since; })
    .sort((x, y) => here.includes(y) - here.includes(x) || new Date(liveConnector(y.id).paired_at) - new Date(liveConnector(x.id).paired_at));
  // Asking a bot: written, sent, or stuck because the bot isn't running.
  const asking = (a) => {
    const asked = S.messages.findLastIndex((m) => m.sender_kind === "human" && m.sender_user_id === S.session.user.id && names(wordsOf(m), a.handle));
    const c = liveConnector(a.id);
    if (c && fixFor(c, a.handle)) return "stuck";
    if (names(boxWords(), a.handle)) return "written";
    if (names(guide.sent, a.handle) && !S.messages.some((m) => wordsOf(m) === guide.sent)) return "sent";
    return asked >= 0 && !S.messages.slice(asked).some((m) => m.sender_agent_id === a.id) ? "sent" : "ask";
  };
  guide.by ??= own.find(said)?.id ?? null;
  if (guide.by) return { step: 3, bot: [...S.agents, ...S.goneAgents].find((a) => a.id === guide.by) };
  if (running.length) return { step: 2, bot: running[0], how: asking(running[0]), when: pace(liveConnector(running[0].id)) };
  const idle = own.find((a) => liveConnector(a.id) && !liveConnector(a.id).away_since); // has its credential, was never started
  const left = own.find((a) => !liveConnector(a.id) && !wasRevoked(a)); // named once, and the code is gone
  guide.hello ||= !!echo && said(echo);
  if (echo && !guide.hello && !idle && !left && !S.connect) return { step: 0, bot: echo, how: asking(echo) };
  if (idle) return { step: 1, bot: idle, how: "idle" };
  if (S.connect) return { step: 1, bot: { handle: S.connect.handle }, how: Date.now() > new Date(S.connect.expiresAt).getTime() ? "expired" : "waiting" };
  return left ? { step: 1, bot: left, how: "left" } : { step: 1, how: "add" };
}
// The one step of a plain member: { how, bot, answered, bots }. bots: everyone in this
// channel, with why they can't be called, if so. A button is only for a bot that listens
// to this person and has a program that comes for the message.
function memberAt() {
  const here = botsHere(), me = S.session.user.id;
  const hears = (a) => a.audience !== "owner" || botOwner(a) === me;
  const answers = (a) => { const c = liveConnector(a.id); return !!c && !a.plan_pause && !isMcp(c) && health(c).online && !fixFor(c, a.handle); };
  const slow = (a) => pace(liveConnector(a.id)) !== "";
  const can = here.filter((a) => hears(a) && answers(a)).sort((x, y) => slow(x) - slow(y) || readiness(botHealth(x)) - readiness(botHealth(y)));
  const bots = [...can, ...here.filter((a) => !can.includes(a))].map((a) => ({ a, why: can.includes(a) ? null : !hears(a) ? t("guide.member.owner") : a.plan_pause ? t("task.plan_paused") : liveConnector(a.id) && isMcp(liveConnector(a.id)) && !botHealth(a).away ? t("health.mcp") : botHealth(a).label }));
  const mine = S.messages.filter((m) => fromMe(m) && sentAt(m) > guide.since);
  const stepOf = (m, a) => S.log.findLast((l) => l.message_id === m.id && (S.connectors.find((c) => c.id === l.connector_id)?.agent_id ?? l.detail?.agent_id) === a.id)?.state;
  const everyone = [...S.agents, ...S.goneAgents];
  // An answer says what it answers; without that, it is the next thing said by a bot they called.
  const answered = everyone.find((a) => mine.some((m) => stepOf(m, a) === "replied"
    || S.messages.some((r) => r.sender_agent_id === a.id && (r.reply_to_id ? r.reply_to_id === m.id : sentAt(r) > sentAt(m) && names(wordsOf(m), a.handle)))));
  const at = (how, bot) => ({ how, bot, bots, answered, when: bot && can.includes(bot) && slow(bot) ? "slow." : "" });
  if (!S.channelId) return at("nochannel");
  if (channelById()?.paused_at) return at("paused");
  if (isLocked(S.channelId)) return at(maySay(S.channelId) ? "sealed" : "locked");
  if (!here.length) return at("none");
  const called = (text) => can.find((a) => names(text ?? "", a.handle));
  const written = called(boxWords()), sending = !mine.some((m) => wordsOf(m) === guide.sent) && called(guide.sent);
  if (written) return at("written", written);
  if (sending) return at("sent", sending);
  const last = mine.findLast((m) => here.some((a) => names(wordsOf(m), a.handle))), asked = last && here.find((a) => names(wordsOf(last), a.handle));
  if (asked && stepOf(last, asked) === "failed") return at("failed", asked);
  if (asked && can.includes(asked)) return at("sent", asked);
  return can.length ? at("ask", can[0]) : at(here.some(hears) ? "asleep" : "owner.only");
}
const MEMBER_BOTS = 4; // as many are listed; the side has them all
function renderMemberGuide(box) {
  if (S.shown !== S.channelId) return; // which bots are here isn't read yet
  const { how, bot, bots, answered, when } = memberAt(), handle = (answered ?? bot)?.handle ?? "";
  if (answered) { // what it was for; said once they are back to read it
    if (!document.hidden) { closeGuide(); toast(t("guide.member.done", { handle }), 8000); }
    return;
  }
  const full = how !== "sent" && !S.at && S.messages.every((m) => m.sender_kind === "system");
  const listed = bots.slice(0, MEMBER_BOTS).map(({ a, why }) => ({ handle: a.handle, name: a.display_name, why, duty: S.members.find((m) => m.agent_id === a.id)?.duty || a.duty || "" }));
  const sig = JSON.stringify([lang, full, handle, how, when, listed, bots.length, S.workspace.name]);
  if (sig === guide.drawn) return;
  guide.drawn = sig;
  const waiting = how === "sent", title = t("guide.member.title", { name: S.workspace.name });
  const line = { written: "guide.hello.written", sent: `guide.ask.${when}sent`, nochannel: "empty.nochannel.help" }[how] ?? `guide.member.${when}${how}`;
  const now = [listed.length ? el("ul", { class: "guide-bots" }, listed.map((b) => el("li", {}, face(b.handle), el("span", {}, el("b", {}, b.name), ` @${b.handle}`, b.duty ? el("span", { class: "help" }, b.duty) : null), b.why ? el("span", { class: "pill" }, b.why) : null)),
    bots.length > listed.length ? el("li", { class: "help" }, t("guide.member.more", { n: bots.length - listed.length })) : null) : null,
  el("p", { class: `help${waiting ? " wait" : ""}`, role: "status" }, parts(line, { handle })),
  how === "ask" ? el("div", { class: "row" }, el("button", { type: "button", class: "primary", onclick: () => { const a = S.agents.find((x) => x.id === bot.id); if (a) guideAsk(a, "empty.hello"); } }, t("guide.hello.go", { handle }))) : null].filter(Boolean);
  const skip = () => { closeGuide(); toast(t("guide.skipped"), 5000); };
  box.replaceChildren(...full ? [el("div", { class: "guide-page" }, face(handle || "botdle"), el("h2", {}, title), el("p", { class: "muted" }, t("guide.member.lead")),
    el("div", { class: "guide-one" }, now), el("button", { type: "button", class: "link-btn", onclick: skip }, t("guide.skip")))]
    : [guideHead(null, waiting, title, t("guide.skip"), skip), el("div", { id: "guide-now", class: "guide-now" }, el("p", { class: "help" }, t("guide.member.lead")), now)]);
  box.classList.remove("done"); box.classList.toggle("open", guide.open);
  $("channel").classList.toggle("welcome", full);
  box.hidden = false;
}
// The strip's first line. On a phone it is all there is, and its title unfolds the rest (style.css).
function guideHead(mark, waiting, title, away, skip) {
  const box = $("guide"), fold = el("button", { type: "button", class: "guide-fold", "aria-labelledby": "guide-title", "aria-controls": "guide-now", "aria-expanded": String(guide.open),
    onclick: () => { guide.open = !guide.open; fold.setAttribute("aria-expanded", String(guide.open)); box.classList.toggle("open", guide.open); } }, icon("fold"));
  return el("div", { class: "guide-head" }, mark, waiting ? el("span", { class: "guide-wait wait" }) : null, el("b", { id: "guide-title" }, title), fold,
    el("button", { type: "button", class: "icon-btn", "aria-label": away, title: away, onclick: skip }, icon("x")));
}
function renderGuide() {
  const box = $("guide");
  if (guide.on && S.session && S.workspace && guide.member !== onlyMember()) { guide.on = false; startGuide(); } // their role changed: the other one is theirs now
  if (!guide.on || !S.session || !S.workspace || isArchived()) { box.hidden = true; box.replaceChildren(); guide.drawn = ""; $("channel").classList.remove("welcome"); return; }
  if (guide.member) { renderMemberGuide(box); return; }
  const { step, bot, how, when } = guideAt(), handle = bot?.handle ?? "";
  if (step === 3 && !guide.again) { // the answer they were waiting for: nothing is left to do here
    if (!document.hidden) { closeGuide(); toast(t("guide.done.toast", { handle }), 8000); } // or once they are back to read it
    return;
  }
  // The whole page while nothing was said yet, a strip above the messages afterwards.
  const full = step < 3 && !S.at && S.shown === S.channelId && S.messages.every((m) => m.sender_kind === "system");
  const sig = JSON.stringify([lang, full, step, handle, how, when]);
  if (sig === guide.drawn) return; // buttons stay under the finger, and the focus where it is
  guide.drawn = sig;
  const button = (key, onclick, cls = "primary") => el("button", { type: "button", class: cls, onclick }, t(key, { handle }));
  const waiting = ["waiting", "sent"].includes(how);
  const line = (key) => el("p", { class: `help${waiting ? " wait" : ""}`, role: "status" }, parts(key, { handle }));
  const own = () => button("guide.own", openAdd, "link-btn");
  const now = [
    () => [line(`guide.hello.${how}`), el("div", { class: "row" }, how === "ask" ? button("guide.hello.go", () => guideAsk(bot, "empty.hello")) : null, own())],
    () => [line(`guide.add.${how}`), el("div", { class: "row" }, button(`guide.add.${how}.go`, { idle: () => openBot(bot.id), left: () => connectFor(bot) }[how] ?? openAdd))],
    () => [line(`guide.ask.${["ask", "sent"].includes(how) ? when : ""}${how}`),
      el("div", { class: "row" }, how === "ask" ? button("guide.ask.go", () => guideAsk(bot, "add.greeting")) : how === "stuck" ? button("guide.ask.stuck.go", () => openBot(bot.id)) : null)],
    () => [line("guide.done.help"), el("div", { class: "row" }, button("guide.done.go", closeGuide), button("guide.done.add", () => { closeGuide(); openAdd(); }, ""), button("guide.done.channel", () => { closeGuide(); openNewChannel(); }, ""))],
  ][step]();
  const title = (i) => t(["guide.hello", "guide.add", "guide.ask", "guide.done"][i], { handle });
  const skip = () => { closeGuide(); if (step < 3) toast(t("guide.skipped"), 5000); };
  box.replaceChildren(...full ? [el("div", { class: "guide-page" },
    face(handle && step !== 1 ? handle : "botdle"), el("h2", {}, t("guide.title")), el("p", { class: "muted" }, t("guide.lead")),
    el("ol", {}, [0, 1, 2].map((i) => el("li", { class: i < step ? "done" : i === step ? "now" : "", "aria-current": i === step && "step" },
      el("span", { class: "num" }, i < step ? icon("check") : i + 1), el("div", {}, el("b", {}, title(i)), i < step ? el("span", { class: "sr" }, t("guide.ticked")) : null, i === step ? now : null)))),
    el("button", { type: "button", class: "link-btn", onclick: skip }, t("guide.skip")))]
    : [guideHead(step < 3 ? el("span", { class: "count" }, t("guide.count", { n: step + 1 })) : icon("check"), waiting, title(step), t(step < 3 ? "guide.skip" : "close"), skip),
    el("div", { id: "guide-now", class: "guide-now" }, now)]);
  box.classList.toggle("done", step === 3); box.classList.toggle("open", guide.open);
  $("channel").classList.toggle("welcome", full);
  box.hidden = false;
}
// Writes the first words to a bot, in a channel it is in. Sending them is up to the person.
async function guideAsk(a, key) {
  try {
    if (!botsHere().includes(a)) {
      const rows = must(await sb.from("channel_members").select("channel_id").eq("agent_id", a.id));
      const ch = rows.find((r) => S.channels.some((c) => c.id === r.channel_id))?.channel_id;
      if (!ch) { openRoom("add"); return; } // in no channel: put it in this one
      await openChannel(ch);
    }
    fillBox(...joinedWith({ body: t(key, { handle: a.handle }) }, $("body").value, S.inBox.people)); bodyChanged(); $("body").focus();
  } catch (err) { toast(t("load.failed", { why: friendly(err) })); }
}
// A new code for a bot that has a name but never came.
function connectFor(a) {
  $("connect-form").reset();
  $("connect-name").value = a.display_name; $("connect-handle").value = a.handle; $("connect-handle").dataset.touched = "1";
  $("connect-result").hidden = true; $("connect-form").hidden = false;
  showAdd("code"); openSheet("add-sheet");
}

// ---------------------------------------------------------------------------
// the workspaces a person is in, their members and invite links
// ---------------------------------------------------------------------------
// One workspace is open at a time, and going to another loads the page again: so
// nothing of this one can stay behind. The text of drafts comes along; they are
// kept by channel, so each is found where it was written.
const HERE = "botdle.workspace."; // + the person's id: the one this tab is in, and on this device the one opened last, for a new tab
const DRAFTS = "botdle.drafts", SAID = "botdle.said"; // for the page that opens next in this tab
const KEEPERS = [() => sessionStorage, () => localStorage]; // each may be blocked: then the other, or their own opens
function rememberWorkspace(id, where = KEEPERS) {
  const key = HERE + S.session.user.id;
  for (const at of where) try { if (id) at().setItem(key, id); else at().removeItem(key); } catch { /* blocked */ }
}
function lastWorkspace() { // as early.js asks for it
  for (const at of KEEPERS) try { const id = at().getItem(HERE + S.session.user.id); if (id) return id; } catch { /* blocked */ }
  return null;
}
// With what loadWorkspace() starts with, in the same answer: asked for one after the other, a phone waits twice.
// early.js asks in the same words.
const WHOLE = `*,channels(*),agents(*,icon,connectors(${CONNECTOR})),people:workspace_members(user_id,role,display_name,created_at)`;
const inOrder = (q, at = "") => q.order("name", { referencedTable: `${at}channels` }).order("handle", { referencedTable: `${at}agents` });
function unpack(row, manages) {
  const { channels, agents, people, ...workspace } = row;
  if (!channels || !people || !agents?.every((a) => a.connectors)) return { workspace: row, had: { manages } };
  const connectors = agents.flatMap((a) => a.connectors).sort((a, b) => new Date(a.paired_at) - new Date(b.paired_at));
  return { workspace, had: { channels, people, connectors, manages, agents: agents.map(({ connectors: _, ...a }) => a) } };
}
async function pickWorkspace(id) {
  const manages = readManages();
  id ??= lastWorkspace();
  if (id) {
    const r = await inOrder(sb.from("workspaces").select(WHOLE).eq("id", id));
    const [ws] = must(r.error ? await sb.from("workspaces").select("*").eq("id", id) : r);
    if (ws) { rememberWorkspace(id); return unpack(ws, manages); }
  }
  // Any they are in, their own first, then the oldest: as hub_bootstrap picks it, but without waiting for an edge function.
  let mine = [];
  try { mine = must(await inOrder(sb.from("workspace_members").select(`role,workspace:workspaces(${WHOLE})`).eq("user_id", S.session.user.id), "workspace.")).filter((m) => m.workspace); } catch { /* then the function says */ }
  mine.sort((a, b) => (b.role === "owner") - (a.role === "owner") || new Date(a.workspace.created_at) - new Date(b.workspace.created_at));
  const usual = mine[0]?.workspace ?? (await hub("/owner/bootstrap", { lang })).workspace; // someone new gets one there
  rememberWorkspace(usual.id, KEEPERS.slice(0, 1)); // in this tab, or another one could take it along
  return unpack(usual, manages);
}
// What this page leaves for the one that opens next in this tab: the words of drafts, and messages that are still on their
// way or may have arrived, with their key, so that the database takes each once. all: to go to another workspace, where one
// that surely didn't arrive is a draft again; otherwise the page was loaded again or left. Nothing of a 🔒 channel is
// written down, ever. Files can't be kept, only what the hub has of them.
// (The box has autocomplete="off": else, on Back, the browser puts its text there too, in whatever channel is open.)
let leftMark = null, allLeft = false, resuming = ""; // the mark on it; all is left already; what botdle:reload kept of the box
const lockedText = (key, x) => !!x.locked || isLocked(channelOf(key));
const goesAlong = (o, all) => (o.state === "sending" || (o.state === "failed" && (!all || o.tried))) && !lockedText(o.channel_id, o) && o.uploaded.length >= o.files.length;
// What is in each box, as a draft would be.
const inBoxes = () => [...panes].map((p) => [placeOf(p), { body: p.$("body").value, people: p.inBox.people, replyTo: p.replyTo }]);
function leaveTexts(all) {
  for (const p of panes) followPeople(p);
  const may = ([ch, x]) => !lockedText(ch, x);
  const out = S.outbox.filter((o) => goesAlong(o, all));
  const back = S.outbox.filter((o) => o.state !== "sent" && !out.includes(o)).map((o) => [keyOf(o.channel_id, o.thread), o]).filter(may);
  const drafts = [...S.drafts, ...back, ...inBoxes().filter(([, x], i) => x.body !== (i ? "" : resuming))].filter(may); // S is the first
  const texts = drafts.map(([ch, x]) => { const body = withoutAt(x); return [ch, body, shifted(x.people ?? [], body.length - x.body.length)]; }).filter(([, body]) => body.trim());
  leftMark = null;
  try {
    if (!all && back.length) sessionStorage.setItem(SAID, t("out.files.lost"));
    if (!texts.length && !out.length && !back.length) return;
    const page = crypto.randomUUID();
    sessionStorage.setItem(DRAFTS, JSON.stringify({ user: S.session.user.id, page, at: Date.now(), texts,
      out: out.map((o) => ({ ...o, state: o.why ? "failed" : o.state, files: [], again: true, doing: null, replyTo: o.replyTo && { m: { id: o.replyTo.m.id } }, why: o.why && { message: o.why.message, code: o.why.code } })) }));
    leftMark = page;
  } catch { /* storage may be blocked */ }
}
window.addEventListener("pagehide", () => { if (S.session && !allLeft) leaveTexts(); });
// The browser had kept this page whole, and Back brought it: what it left is still in it. Unless another page of this tab
// took that meanwhile: then that one had the last word.
window.addEventListener("pageshow", (e) => {
  if (!e.persisted || !S.session) return;
  let now = null;
  try { now = JSON.parse(sessionStorage.getItem(DRAFTS))?.page ?? null; } catch { /* storage may be blocked */ }
  if (now !== leftMark) { allLeft = true; location.reload(); return; }
  if (leftMark) for (const k of [DRAFTS, SAID]) sessionStorage.removeItem(k);
  leftMark = null;
  if (S.workspace) rememberWorkspace(S.workspace.id);
});
// Opens the page again in this workspace (null: the usual one), with something to say there, at this channel (null: the usual one) and thread. pressed: a notification of it was pressed.
function openAgain(id, said, channel = null, thread = null, pressed = false) {
  for (const p of panes) keepDraft(p);
  forgetRemoved();
  leaveTexts(true); allLeft = true;
  try { if (said) sessionStorage.setItem(SAID, said); } catch { /* storage may be blocked */ }
  rememberWorkspace(id);
  $("app").hidden = true; showLoading(t("load.channels"));
  underSteps(() => {
    dropSteps();
    setAddress(channel, thread, pressed); // the one that is open now is of the workspace they leave
    for (const d of document.querySelectorAll("dialog")) closeSheet(d.id);
    location.reload();
  });
}
// First back to under the steps of what is open: Back would find a channel of the workspace they left there.
function underSteps(then) {
  const { thread, viewer, room } = history.state ?? {};
  if (!(thread || viewer || room) || threadLeaving || stepLeaving || roomLeaving) return then(); // with one on its way out already, another would be too far
  window.addEventListener("popstate", () => underSteps(then), { once: true }); // the last to hear of it: what was open has closed
  history.back();
}
const carried = []; // messages the page before was still sending
function takeAlong() {
  let kept = null, said = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(DRAFTS)); said = sessionStorage.getItem(SAID);
    sessionStorage.removeItem(DRAFTS); sessionStorage.removeItem(SAID);
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(HERE) && k !== HERE + S.session.user.id) sessionStorage.removeItem(k); // somebody else's
  } catch { /* storage may be blocked */ }
  if (kept?.user === S.session.user.id) {
    for (const [ch, text, called = []] of kept.texts) {
      const [body, people] = joinedWith(S.drafts.get(ch) ?? { body: "" }, text, called);
      S.drafts.set(ch, { body, people, files: [], replyTo: null });
    }
    for (const o of kept.out ?? []) {
      // Not by itself when the tab is opened again much later.
      if (o.state === "sending" && Date.now() - kept.at > 300000) Object.assign(o, { state: "failed", why: { message: "no answer in time" } });
      S.outbox.push(o);
      if (o.state === "sending") carried.push(o);
    }
  }
  if (said) toast(said, 8000);
}
// What isn't sent in a 🔒 channel goes with the page (leaveTexts), so that is said first. False: they stay.
async function leavesLocked() {
  const unsent = [...inBoxes(), ...S.drafts, ...S.outbox.filter((o) => o.state !== "sent").map((o) => [keyOf(o.channel_id, o.thread), o])];
  const channels = new Set(unsent.filter(([key, x]) => lockedText(key, x) && withoutAt(x).trim()).map(([key]) => `#${channelName(channelOf(key))}`));
  return !channels.size || ask(t("ws.unsent", { channels: [...channels].join(t("ws.unsent.and")) }), t("ws.unsent.text"), t("ws.go"), true, t("ws.stay"));
}
let going = 0;
async function goToWorkspace(id, said, channel, thread, pressed) {
  const run = ++going, elsewhere = () => run !== going || !S.session; // they chose another one meanwhile, or signed out
  let told = false;
  const sending = () => {
    const some = S.outbox.some((o) => o.state === "sending");
    if (some && !told) { told = true; toast(t("ws.sending"), 8000); }
    return some;
  };
  sending(); // said at once
  // Before the questions: what is typed while this waits is asked about too. What is sent meanwhile is waited for, and what
  // came in while that took was seen as well: so it is said again, until nothing is on its way when it was said.
  for (;;) {
    await Promise.race([leftWorkspace(), new Promise((go) => { setTimeout(go, 1000); })]);
    if (elsewhere()) return;
    if (!sending()) break;
    while (sending()) await new Promise((go) => { setTimeout(go, 200); });
    if (elsewhere()) return;
  }
  // From here to openAgain() nothing can be sent: the questions are over the page.
  const files = [...panes].some((p) => p.files.length) || [...S.drafts.values(), ...S.outbox.filter((o) => o.state === "failed" && !goesAlong(o, true))].some((x) => x.files.length || x.uploaded?.length);
  if (files && !await ask(t("ws.files"), t("ws.files.text"), t("ws.go"))) return false; // they stay
  if (!await leavesLocked()) return false;
  openAgain(id, said, channel, thread, pressed);
}
const roleName = (role) => t(`audit.role.${role}`);
const mayInvite = () => !onlyMember();
const isOwner = () => S.workspace.owner_id === S.session.user.id || person(S.session.user.id)?.role === "owner";
// The name at the top of the side bar.
function renderWsName() {
  const { name } = S.workspace;
  if ($("ws-name").textContent !== name) $("ws-name").textContent = name;
  if (wsMenu.open) drawWsMenu();
}
// Its name, wherever the page shows it. Someone else's rename must not cost what is being typed, or move the focus:
// so the open sheet is changed in place, not drawn again.
function setWsName(name) {
  const was = S.workspace.name;
  if (name === was) return;
  S.workspace.name = name;
  const shown = $("ws-shown"), inp = $("ws-rename");
  if (shown) shown.textContent = name; // who can't rename it reads it here
  if (inp) { if (inp.value === was) inp.value = name; inp.defaultValue = name; } // one that was typed in keeps its text
  if (!$("pair-review").hidden && S.pairSays) say($("pair-info"), S.pairSays);
  say($("add-place"), addPlace);
  renderWsName();
}
let toRename = false; // the sheet was opened to change the name: the field gets the focus when it is there
function renameHere() { toRename = true; openSet("ws"); }
// The workspace and its members are read together, and drawn each in its own kind.
function openWs() {
  if (S.ws) renderWs(); else for (const id of ["ws-body", "people-body"]) $(id).replaceChildren(el("p", { class: "muted" }, t("loading")));
  loadWs();
}
async function loadWs() {
  const ws = S.workspace.id;
  try {
    const [people, names, links, inChannels] = await Promise.all([
      readPeople(ws),
      mayInvite() ? auditPeople() : [], // these say who someone is before they gave a name
      mayInvite() ? hub("/owner/workspace-invites/list", { workspace_id: ws }).then((r) => r.invites) : [],
      mayInvite() ? sb.from("channel_members").select("channel_id,user_id").eq("workspace_id", ws).eq("kind", "human").then(must) : [],
    ]);
    stillIn(people); S.people = people;
    if (!setOpen("ws", "people")) { toRename = false; return; }
    S.ws = { names, links, inChannels };
    renderWs();
    if (toRename) { toRename = false; $("ws-rename")?.focus(); $("ws-rename")?.select(); }
  } catch (err) { if (setOpen("ws", "people")) for (const id of ["ws-body", "people-body"]) $(id).replaceChildren(el("p", { class: "error", role: "alert" }, t("load.failed", { why: friendly(err) })), el("button", { type: "button", onclick: loadWs }, t("retry"))); }
}
const nameOf = (id) => id === S.session.user.id ? personName(id) : person(id)?.display_name ?? S.ws.names.find((x) => x.user_id === id)?.name ?? t("member");
// Who is in a 🔒 channel is only what its signed roster says, so those are not picked here.
const pickable = (c) => !isLocked(c.id);
const channelPicks = (who, channels, on, change) => el("div", { class: "picks" }, channels.map((c) => {
  const inp = el("input", { type: "checkbox", id: `see-${who}-${c.id}`, value: c.id, checked: on(c) }); // the id: the keyboard stays on it
  if (change) inp.addEventListener("change", () => change(inp));
  return el("label", {}, inp, el("span", {}, `# ${c.name}${c.archived_at ? ` · ${t("archived.pill")}` : ""}`), el("span", { class: "pill paused", "data-paused": c.id, hidden: !isPaused(c) }, t("limits.paused")));
}));
const first = (text) => [...text][0]?.toUpperCase() ?? "";
const picked = (box) => [...box.querySelectorAll(".picks input:checked")].map((i) => i.value);
function renderWs() {
  const open = $("people-body").querySelector("details[open]")?.dataset.user;
  const row = (letter, name, note, ...acts) => el("div", { class: "member" }, el("span", { class: "person", "aria-hidden": "true" }, letter), el("div", { class: "bot-text" }, el("b", {}, name), el("span", {}, note)), acts);
  const others = [...S.people].sort((a, b) => ["owner", "admin", "member"].indexOf(a.role) - ["owner", "admin", "member"].indexOf(b.role));
  const said = document.activeElement?.id;
  const old = $("ws-rename"), typed = old && old.value !== old.defaultValue ? old.value : null, at = old && [old.selectionStart, old.selectionEnd];
  const value = (n) => n.type === "checkbox" ? "checked" : "value", half = [...$("link-form")?.querySelectorAll("input, select") ?? []].map((n) => [n.id, n[value(n)]]);
  $("ws-body").replaceChildren(
    isOwner() ? renameWs() : el("div", { class: "set-row" }, el("span", {}, t("ws.name")), el("span", { class: "set-value", id: "ws-shown" }, S.workspace.name)),
    el("p", { class: "help" }, el("span", {}, t("ws.switch")), " ", el("button", { type: "button", class: "link-btn to-spaces" }, t("ws.switch.go"))));
  $("people-body").replaceChildren(
    el("div", { class: "section", id: "ws-people" }, others.map((p) => {
      const name = nameOf(p.user_id), line = row(first(name), name, roleName(p.role));
      const acts = memberActs(p, name);
      return acts ? el("details", { "data-user": p.user_id, open: open === p.user_id }, el("summary", { id: `person-${p.user_id}`, "aria-label": t("people.manage", { name }) }, line), el("div", { class: "member-acts" }, acts)) : line;
    })),
    ...(mayInvite() ? [linkSection()] : []));
  for (const [id, was] of half) { const n = $(id); if (n) n[value(n)] = was; } // a link that is being filled in stays as it is
  if (typed !== null && $("ws-rename")) $("ws-rename").value = typed; // and so does a new name
  $("link-role")?.onchange();
  if (said) $(said)?.focus();
  if (said === "ws-rename") $(said)?.setSelectionRange(...at);
}
function renameWs() {
  const inp = el("input", { id: "ws-rename", required: true, maxlength: 80, autocomplete: "off", value: S.workspace.name });
  const form = el("form", { class: "set-row" }, el("label", { for: "ws-rename" }, t("ws.name")), el("span", { class: "set-do" }, inp, el("button", {}, t("brief.save"))));
  inp.addEventListener("input", () => inp.setCustomValidity(""));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const sent = inp.value, name = sent.trim();
    if (!name) { inp.setCustomValidity(t("ws.name.blank")); inp.reportValidity(); return; }
    if (name === S.workspace.name) return;
    try {
      const saved = (await hub("/owner/workspaces/rename", { workspace_id: S.workspace.id, name })).name;
      if (inp.value === sent) inp.value = saved; // as it is stored, cleaned; not over what was typed since
      setWsName(saved);
      toast(t("ws.renamed", { name: saved })); loadWs();
    } catch (err) { toast(t("save.failed", { why: friendly(err) })); }
  });
  return form;
}
// Runs one change, says how it went, and reads the sheet again: also after an
// error, because the switch or the box shows what was not saved.
async function wsChange(run, done) {
  try { toast(done(await run())); } catch (err) { toast(t("save.failed", { why: friendly(err) }), 6000); }
  await loadWs();
  refreshSoon(true);
}
// What the person looking may do with someone, or null. The hub decides it again.
function memberActs(p, name) {
  const ws = S.workspace.id, self = p.user_id === S.session.user.id;
  if (self) return p.role === "owner" ? null : [el("button", { type: "button", class: "danger", onclick: leaveWs }, t("people.leave"))];
  if (!mayInvite() || p.role === "owner") return null;
  const acts = [];
  if (isOwner()) {
    const to = p.role === "admin" ? "member" : "admin";
    acts.push(el("button", { type: "button", onclick: async () => {
      if (to === "admin" && !await ask(t("people.admin.ask", { name }), t("people.admin.text"), t("people.admin"), false)) return;
      wsChange(() => hub(`/owner/members/${p.user_id}/role`, { workspace_id: ws, role: to }), () => t("people.role.saved", { name, role: roleName(to) }));
    } }, t(to === "admin" ? "people.admin" : "people.member")));
  }
  if (p.role === "member") {
    const sees = (c) => S.ws.inChannels.some((m) => m.user_id === p.user_id && m.channel_id === c.id);
    // An archived one is still read by who is in it, so that can be ended here too.
    const box = el("fieldset", {}, el("legend", {}, t("people.channels")), channelPicks(p.user_id, [...S.channels, ...S.archived.filter(sees)].filter(pickable), sees,
      (inp) => { box.disabled = true; wsChange(() => seeChannel(p.user_id, inp.value, inp.checked), () => t("people.channels.saved", { name })); }));
    acts.unshift(box);
  } else acts.unshift(el("p", { class: "help" }, t("people.channels.all")));
  acts.push(el("button", { type: "button", class: "danger", onclick: async () => {
    if (await ask(t("people.remove.ask", { name }), [t("people.remove.text"), learnMore(el("p", {}, t("ask.files")))], t("people.remove"))) wsChange(() => hub(`/owner/members/${p.user_id}/remove`, { workspace_id: ws }), () => t("people.removed", { name }));
  } }, t("people.remove")));
  return acts;
}
// The hub takes the whole list, so it is made from what is there now: the sheet may be a while old.
async function seeChannel(user_id, channel, on) {
  const ws = S.workspace.id, now = must(await sb.from("channel_members").select("channel_id").eq("workspace_id", ws).eq("kind", "human").eq("user_id", user_id)).map((m) => m.channel_id);
  await hub(`/owner/members/${user_id}/channels`, { workspace_id: ws, channel_ids: [...now.filter((id) => id !== channel), ...(on ? [channel] : [])] });
}
async function leaveWs() {
  const { id, name } = S.workspace;
  if (!await ask(t("people.leave.ask", { name }), t("people.leave.text"), t("people.leave"))) return;
  try { await hub(`/owner/members/${S.session.user.id}/remove`, { workspace_id: id }); openAgain(null, t("ws.left", { name })); } catch (err) { toast(t("save.failed", { why: friendly(err) })); }
}
const backToApp = () => { showLoading(null); $("app").hidden = false; syncLayout(); }; // from the page that asks for an invite code
async function ownWorkspace() {
  try { goToWorkspace((await hub("/owner/workspaces/own", { lang })).workspace.id); } catch (err) {
    if (/^invite_required/.test(err.message)) { closeSheet("settings-sheet"); $("app").hidden = true; askInvite(async () => { const { workspace } = await hub("/owner/workspaces/own", { lang }); if (await leavesLocked()) openAgain(workspace.id); else backToApp(); }, backToApp); return; }
    toast(t("ws.own.failed", { why: friendly(err) }));
  }
}
// ---- invite links ----
const inviteUrl = (token) => `${location.origin}${location.pathname}#invite=${token}`;
function linkSection() {
  const role = el("select", { id: "link-role" }, el("option", { value: "member" }, roleName("member")), el("option", { value: "admin" }, roleName("admin")));
  const uses = el("input", { type: "number", id: "link-uses", min: 1, max: 100, value: 1, required: true, inputmode: "numeric" }), days = el("input", { type: "number", id: "link-days", min: 1, max: 30, value: 7, required: true, inputmode: "numeric" });
  const which = el("fieldset", {}, el("legend", {}, t("link.channels")), channelPicks("link", S.channels.filter(pickable), (c) => c.id === S.channelId));
  const all = el("p", { class: "help", hidden: true }, t("people.channels.all"));
  role.onchange = () => { which.hidden = role.value === "admin"; all.hidden = !which.hidden; };
  const msg = el("p", { class: "error", role: "alert" }), make = el("button", { class: "primary" }, t("link.make"));
  const form = el("form", { id: "link-form" }, isOwner() && el("label", { class: "set-row" }, el("span", {}, t("link.role")), role), which, all,
    el("label", { class: "set-row" }, el("span", {}, t("link.uses")), uses), el("label", { class: "set-row" }, el("span", {}, t("link.days")), days), msg, make);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const channel_ids = role.value === "admin" ? [] : picked(which);
    if (role.value === "member" && !channel_ids.length) { msg.textContent = t("link.nochannel"); return; }
    make.disabled = true; msg.textContent = "";
    try {
      S.newLink = await hub("/owner/workspace-invites/create", { workspace_id: S.workspace.id, role: role.value, channel_ids, max_uses: Number(uses.value), valid_days: Number(days.value) });
      await loadWs();
      $("link-copy")?.focus();
    } catch (err) { msg.textContent = t("link.failed", { why: friendly(err) }); make.disabled = false; }
  });
  const made = S.newLink && el("div", { class: "status-box ok", id: "link-made" }, el("b", {}, t("link.once")), el("pre", { class: "copyable", id: "link-url" }, inviteUrl(S.newLink.token)),
    el("button", { type: "button", class: "primary copy", id: "link-copy", "data-i18n": "link.copy", onclick: (e) => copyText(inviteUrl(S.newLink.token), "link", e.target) }, t("link.copy")));
  const lines = S.ws.links.map((i) => el("div", { class: "member" }, el("div", { class: "bot-text" },
    el("b", {}, i.role === "admin" ? roleName("admin") : i.channels.map((c) => `# ${c.name}`).join(t("list.comma")) || t("audit.nochannel")),
    el("span", {}, t("link.line", { by: i.created_by ? nameOf(i.created_by) : t("audit.noaccount"), uses: i.uses, max: i.max_uses, date: date(i.expires_at, { month: "short", day: "numeric" }) }))),
    i.status === "open" ? el("button", { type: "button", class: "small-btn", onclick: () => { if (S.newLink?.id === i.id) S.newLink = null; wsChange(() => hub(`/owner/workspace-invites/${i.id}/revoke`), () => t("link.revoked")); } }, t("link.revoke"))
      : el("span", { class: "pill" }, t(`link.status.${i.status}`))));
  return el("div", { class: "section", id: "ws-links" }, el("h3", {}, t("link.title")), el("p", { class: "help" }, t("link.help")), made || form, S.newLink ? el("button", { type: "button", class: "link-btn", onclick: () => { S.newLink = null; renderWs(); } }, t("link.another")) : null, lines);
}

// ---------------------------------------------------------------------------
// inviting friends to Botdle, into an account of their own
// ---------------------------------------------------------------------------
// Only while the server has it on (private.invite_settings.member_codes_enabled). A link is shown once;
// after that the page only knows that there is one, and what became of it.
const friendUrl = (code) => `${location.origin}${location.pathname}#code=${code}`;
const shortDay = (at) => date(at, { month: "short", day: "numeric" });
async function loadFriends() {
  const { id } = S.session.user;
  let mine;
  try { mine = await hub("/owner/invites/mine"); } catch { if (setOpen("friends") && !S.friends) backToSets(); return; } // the page works without it
  if (S.session?.user.id === id) setFriends(mine);
}
function setFriends(mine) {
  if (mine.code) S.newFriend = { code: mine.code, id: mine.invites[0]?.id };
  S.friends = mine;
  renderSetNav();
  if (setOpen("friends")) renderFriends();
}
function renderFriends() {
  const says = JSON.stringify([document.documentElement.lang, S.friends, S.newFriend]);
  if (says === renderFriends.says) return; // drawn again while it says the same, it would take the focus along
  renderFriends.says = says;
  const { left = 0, ready, invites = [] } = S.friends ?? {}, made = S.newFriend;
  const msg = el("p", { class: "error", role: "alert" });
  const change = async (btn, path) => {
    btn.disabled = true; msg.textContent = "";
    try { setFriends(await hub(path)); return true; } catch (err) { btn.disabled = false; msg.textContent = friendly(err); return false; }
  };
  const make = el("button", { type: "button", class: made ? "" : "primary", id: "friend-make", onclick: async () => { if (await change(make, "/owner/invites/mine/create")) $("friend-copy")?.focus(); } }, t(made ? "link.another" : "friends.make"));
  const back = (i) => el("button", { type: "button", class: "small-btn", onclick: async (e) => {
    if (!await ask(t("friends.back.ask"), t("friends.back.text"), t("link.revoke"))) return;
    const was = S.newFriend;
    if (was?.id === i.id) S.newFriend = null;
    if (await change(e.target, `/owner/invites/mine/${i.id}/take-back`)) toast(t("friends.back.done")); else S.newFriend = was;
  } }, t("link.revoke"));
  const line = (i) => el("div", { class: "member" }, el("div", { class: "bot-text" }, el("b", {}, t(`friends.state.${i.state}`)),
    el("span", {}, t(i.state === "open" ? "friends.line.open" : "friends.line", { made: shortDay(i.created_at), ends: i.expires_at && shortDay(i.expires_at) }))),
    i.state === "open" ? back(i) : i.state === "connected" ? el("span", { class: "i i-check", "aria-hidden": "true" }) : null);
  $("friends-body").replaceChildren(...[
    el("p", { class: "help" }, t("friends.help")),
    made && el("div", { class: "status-box ok", id: "friend-made" }, el("b", {}, t("link.once")), el("pre", { class: "copyable", id: "friend-url" }, friendUrl(made.code)),
      el("button", { type: "button", class: "primary copy", id: "friend-copy", "data-i18n": "friends.copy", onclick: (e) => copyText(friendUrl(made.code), "link", e.target) }, t("friends.copy"))),
    !S.friends ? null : !ready ? el("p", { class: "status-box", id: "friends-wait" }, t("friends.wait")) : el("div", { class: "row", id: "friends-left" }, left > 0 && make, el("span", { class: "muted" }, t(left > 0 ? "friends.left" : "friends.none", { n: left }))),
    msg,
    invites.length > 0 && el("div", { class: "section", id: "friends-list" }, el("h3", {}, t("friends.list")), invites.map(line), el("p", { class: "help" }, t("friends.sees"))),
  ].filter(Boolean));
}

// ---- coming with such a link ----
// Like an invite to a workspace, below: out of the address at once, and on this device for an hour. The code
// opens the account when they ask for the sign-in mail; from then on the server knows it, on any device.
const FRIEND = "botdle.code";
let friend = null; // { code, until, here?, by? }
function takeFriend() {
  const code = new URLSearchParams(location.hash.slice(1)).get("code");
  if (!code) return false;
  history.replaceState(history.state, "", location.pathname + location.search);
  friend = { code, until: Date.now() + 3600000 };
  try { localStorage.setItem(FRIEND, JSON.stringify(friend)); } catch { friend.here = true; } // storage may be blocked: it works in this tab
  return true;
}
function dropFriend() { friend = null; try { localStorage.removeItem(FRIEND); } catch { /* storage may be blocked */ } }
function keptFriend() {
  if (!friend) try { friend = JSON.parse(localStorage.getItem(FRIEND)); } catch { /* storage may be blocked */ }
  if (friend && !(friend.until > Date.now())) dropFriend();
  return friend?.code ?? null;
}
// Nobody is signed in yet: the code is what counts.
async function hubOpen(path, body) {
  const r = await fetch(HUB_API + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.message || `HTTP ${r.status}`);
  return data;
}
const codeIsOver = (err) => /^invite_(off|invalid|revoked|expired|used_up)/.test(err.message); // it will not work later either
// Who invites them, on the sign-in page, or why the link doesn't work any more.
function renderFriend(why = null) {
  const on = !!keptFriend(), by = friend?.by, box = $("login-friend");
  box.hidden = !on && !why; box.classList.toggle("warn", !!why);
  if (why) { box.replaceChildren(el("span", {})); say(box.firstChild, () => /^invite_used_up/.test(why.message) ? t("friend.used") : friendly(why)); return; }
  box.replaceChildren(...on ? [el("b", {}), el("span", {})] : []);
  if (!on) return;
  say(box.firstChild, () => by ? t("friend.by", { who: by }) : t("friend.someone"));
  say(box.lastChild, () => t("friend.how"));
}
async function lookFriend() {
  const code = keptFriend();
  if (!code || S.session) return;
  try {
    const { invited_by } = await hubOpen("/v1/invites/look", { code });
    if (keptFriend() !== code) return;
    friend.by = invited_by; renderFriend();
  } catch (err) {
    if (keptFriend() === code && codeIsOver(err)) { dropFriend(); renderFriend(err); } // else no network: asking for the mail tries again
  }
}
// In without typing a code: the one that opened this account, or the one this browser came with.
async function redeemKept() {
  let why = null;
  const opened = await hub("/owner/invites/redeem", {}).catch((err) => { if (!/^invite_invalid/.test(err.message)) why = err; return {}; }); // an api from before it wants a code
  if (opened.status === "ok") { dropFriend(); return true; }
  const code = keptFriend(); // perhaps a newer link than the one that opened the account
  if (!code && why) throw why;
  if (!code) return false;
  dropFriend();
  return (await hub("/owner/invites/redeem", { code })).status === "ok";
}

// ---------------------------------------------------------------------------
// coming with an invite link
// ---------------------------------------------------------------------------
// The token is in the part of the address that is not sent anywhere (#invite=), and
// is taken out of it at once. It is kept on this device for an hour, because the
// link in the sign-in e-mail opens another tab.
const INVITE = "botdle.invite";
let invite = null;
function takeInvite() {
  const token = new URLSearchParams(location.hash.slice(1)).get("invite");
  if (!token) return false;
  history.replaceState(history.state, "", location.pathname + location.search);
  invite = { token, until: Date.now() + 3600000 };
  try { localStorage.setItem(INVITE, JSON.stringify(invite)); } catch { invite.here = true; } // storage may be blocked: it works in this tab
  return true;
}
function dropInvite() { invite = null; try { localStorage.removeItem(INVITE); } catch { /* storage may be blocked */ } }
function keptInvite() {
  if (!invite?.here) try { invite = JSON.parse(localStorage.getItem(INVITE)); } catch { /* storage may be blocked */ } // another tab may have answered it
  if (invite && !(invite.until > Date.now())) dropInvite();
  return invite?.token ?? null;
}
// Who invites, where to, and what one gets to see; joining only after a yes.
// Gives the id of the workspace to open, or nothing: the usual one.
async function answerInvite() {
  const token = keptInvite();
  if (!token) return null;
  showLoading(t("join.busy"));
  const show = (...kids) => showInstead(el("div", { id: "join" }, ...kids));
  const button = (key, cls, onclick) => el("button", { type: "button", class: cls, onclick }, t(key));
  const failed = (err) => new Promise((go) => {
    const over = /^join_(?!rate)/.test(err.message); // it will not work later either
    if (over) dropInvite();
    show(el("p", { role: "alert" }, friendly(err)), el("div", { class: "row" }, over ? button("join.on", "primary", () => go(null))
      : [button("join.no", "", () => { dropInvite(); go(null); }), button("retry", "primary", () => go(answerInvite()))]));
  });
  let it;
  try { it = await hub("/owner/workspace-invites/look", { token }); } catch (err) { return failed(err); }
  if (it.status === "already_member") { dropInvite(); toast(t("join.already"), 6000); return it.workspace_id; }
  const { name } = it.workspace, admin = it.role === "admin";
  return new Promise((go) => {
    const nick = el("input", { id: "join-name", maxlength: 40, autocomplete: "nickname", placeholder: t("me.placeholder") });
    const yes = el("button", { class: "primary" }, t("join.yes")), form = el("form", {}, el("h2", {}, t("join.title", { name })),
      el("p", {}, t("join.by", { who: it.invited_by ?? t("audit.noaccount"), role: roleName(it.role) })),
      el("p", {}, t(admin ? "join.all" : "join.channels")), !admin && el("ul", {}, it.channels.map((c) => el("li", {}, `# ${c}`))),
      el("label", { class: "field" }, el("span", {}, t("me.label")), nick), el("p", { class: "help" }, t("join.as", { email: S.session.user.email ?? "" }), " ", button("join.other", "link-btn", () => $("signout").click())), // the invite waits
      el("div", { class: "row" }, button("join.no", "", () => { dropInvite(); go(null); }), yes));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      yes.disabled = true;
      try {
        const { workspace_id } = await hub("/owner/workspace-invites/accept", { token });
        dropInvite(); toast(t("join.done", { name }), 6000);
        if (nick.value.trim()) await hub("/owner/me/name", { workspace_id, name: nick.value }).catch((err) => toast(t("save.failed", { why: friendly(err) }), 6000));
        go(workspace_id);
      } catch (err) { go(failed(err)); }
    });
    show(form);
  });
}

// ---------------------------------------------------------------------------
// the address of a channel
// ---------------------------------------------------------------------------
// <page>#c=<the channel's id> opens it, with &t=<the id of its first message> a thread in it, and the address follows the open one. What someone may
// not read, the database doesn't give: they stay where they are. Signed out, the link waits on this
// device for an hour, because the button in the sign-in mail opens another tab, and works once.
const LINK = "botdle.link";
let linked = null, linking = 0; // the one to open, as { id, thread, told: from a notification, cut: its thread is not a whole id, until, user: whose page it was, if known }; the latest that was looked for
let cut = false; // a link came that names a channel or a thread, but not a whole one: said once the page is there
const threadIn = (hash) => linkIn(hash, "t");
function linkIn(hash, name = "c") {
  const id = new URLSearchParams(hash.slice(1)).get(name);
  return /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ? id.toLowerCase() : null;
}
// In place, with the state as it is: Back does what it did, and the open file keeps its step.
function setAddress(id, thread = id && id === S.channelId ? threadPane()?.thread ?? (awaited?.ch === id ? awaited.id : null) : null, told = !thread && awaited?.ch === id) {
  const hash = id && linkIn(`#c=${id}`) ? `#c=${id}${thread && threadIn(`#t=${thread}`) ? `&t=${thread}` : ""}${told ? "&told" : ""}` : "";
  if (hash ? location.hash !== hash : linkIn(location.hash)) history.replaceState(history.state, "", location.pathname + location.search + hash);
}
function takeLink() {
  const id = linkIn(location.hash), has = new URLSearchParams(location.hash.slice(1));
  cut = has.has("t") ? !(id && threadIn(location.hash)) : has.has("c") && !id; // of the latest one
  if (id) linked = { id, thread: threadIn(location.hash), told: has.has("told"), cut, until: Date.now() + 3600000 };
  return !!id;
}
const sayMissing = (link) => toast(t(link.cut ? "link.cut" : "link.missing"), 6000);
function sayCut() { if (cut) toast(t("link.cut"), 6000); cut = false; }
function keptLink() {
  try { const was = JSON.parse(localStorage.getItem(LINK)); return was?.until > Date.now() && linkIn(`#c=${was.id}`) && (!was.thread || linkIn(`#t=${was.thread}`, "t")) ? was : null; } catch { return null; } // storage may be blocked
}
function dropKeptLink() { try { localStorage.removeItem(LINK); } catch { /* storage may be blocked */ } }
// Nobody is signed in: out of the address, unless it can't be kept anywhere else.
function keepLink() {
  if (!linked) return;
  try { localStorage.setItem(LINK, JSON.stringify(linked)); setAddress(null); } catch { /* storage may be blocked */ }
}
// Someone signed in. Back in the address until the channel is open, in case the page is loaded again before that.
function useLink() {
  if (!(linked?.until > Date.now())) linked = keptLink();
  dropKeptLink();
  if (linked?.user && linked.user !== S.session.user.id) { linked = null; setAddress(null); } // where somebody else was
  if (linked) setAddress(linked.id, linked.thread, linked.told);
}
const findChannel = async (id) => must(await sb.from("channels").select("id,workspace_id").eq("id", id))[0];
// With the page open. Whatever they open themselves meanwhile counts more.
async function openLink() {
  const link = linked, { id, thread, told } = link, run = ++linking, turn = openChannel.turn;
  const inside = (same) => { if (S.channelId !== id) return; if (thread) openThread(thread, same, true); else if (told) goToNews(id, same); };
  let same;
  linked = awaited = null;
  if (id === S.channelId && !thread) return;
  try {
    if (id === S.channelId) {
      for (const d of document.querySelectorAll("dialog:not(#viewer)")) closeSheet(d.id);
      return inside();
    }
    const there = channelById(id) ?? await findChannel(id);
    if (run !== linking || turn !== openChannel.turn || !S.session) return;
    setAddress(S.channelId); // until the other one is open
    if (there && !channelById(id)) {
      if (there.workspace_id !== S.workspace.id) { await goToWorkspace(there.workspace_id, undefined, id, thread, told); return; }
      await loadWorkspace(); // made, or opened to them, a moment ago
      if (run !== linking || turn !== openChannel.turn || !S.session) return;
    }
    if (!channelById(id)) { sayMissing(link); return; }
    for (const d of document.querySelectorAll("dialog:not(#viewer)")) closeSheet(d.id);
    closeMenu();
    const opening = openChannel(id); same = asItWas(); // the box can be used while the messages are read
    await opening;
    inside(same);
  } catch (e) {
    if (!S.session) return;
    console.error(e);
    const why = t("load.failed", { why: friendly(e) });
    if (run === linking) { setAddress(S.channelId); if (same) inside(same); } // it waits there
    if (run !== linking || same) { toast(why); return; }
    const again = () => { $("toast").hidden = true; linked = { ...link, until: Date.now() + 3600000 }; openLink(); };
    toast(el("span", {}, why, " ", el("button", { type: "button", class: "link-btn", onclick: again }, t("retry"))), 8000); // longer, for the button
  }
}

// ---------------------------------------------------------------------------
// boot
// ---------------------------------------------------------------------------
const outline = [...$("loading").children], loadingText = $("loading-text"); // as in index.html
function showLoading(text) {
  const box = $("loading");
  if (text === null) { box.hidden = true; box.classList.remove("ahead"); startWait(0); return; } // laid out once is enough
  loadingText.removeAttribute("data-i18n");
  if (loadingText.textContent !== text) loadingText.textContent = text;
  box.classList.remove("over"); box.classList.add("frame"); // only for who is signed in
  box.hidden = false;
  if (!loadingText.isConnected) box.replaceChildren(...outline);
}
// A question, or what went wrong, in the middle of the page instead.
function showInstead(...nodes) {
  $("loading").classList.remove("frame");
  $("loading").hidden = false; $("loading").replaceChildren(...nodes);
}
// The bots on the sign-in page come to life when it is shown (home.js).
let home = null;
function showHome(on) {
  if (!on) { home?.then((h) => h?.stop()); return; }
  if (globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true) return;
  home ??= import("./home.js").catch(() => null); // they just stand still then
  home.then((h) => { if (!$("login").hidden) h?.start($("login-art"), $("login-card")); });
}
// Sign-up needs an invite code (private.invite_settings; off by default).
async function askInvite(then = () => { if (S.session) signedIn(S.session); }, back = null) { // the session as it is by then: it may have been renewed
  let why = "";
  showLoading(t("load.channels"));
  try { if (await redeemKept()) return await then(); } catch (err) { why = friendly(err); }
  const code = el("input", { id: "invite-code", required: true, autocomplete: "off", autocapitalize: "characters", spellcheck: "false" });
  const send = el("button", { class: "primary wide" }, t("invite.send")), msg = el("p", { class: "error", role: "status" }, why);
  const form = el("form", { id: "invite-form" }, el("label", { for: "invite-code" }, t("invite.needed")), code, send, msg,
    back && el("button", { type: "button", class: "link-btn", onclick: back }, t("add.back")));
  let taken = false; // a code works once: what comes after it can be tried again
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    send.disabled = true; msg.textContent = "";
    try {
      if (!taken) await hub("/owner/invites/redeem", { code: code.value });
      taken = code.readOnly = true;
      await then();
    } catch (err) { send.disabled = false; msg.textContent = friendly(err); }
  });
  showInstead(form);
}
// The installed app moves to a new version by loading the page again (phone.js),
// and asks here first. No, while something is on its way or would be lost. By
// itself it also leaves alone someone who is typing, reading older messages,
// playing something or has a window open. The channel, and on their own press the
// text in the box, are kept for that one load, for the same person only.
// Nothing typed in a 🔒 channel is: they send it or take it out first.
const RESUME = "botdle.resume";
let picking = null; // the list whose box has the phone's file picker over the page
const isTyped = (nodes) => [...document.querySelectorAll(nodes)].some((n) => n.value.trim());
document.addEventListener("botdle:reload", (e) => {
  const { asked } = e, body = $("body").value.trim() ? $("body").value : "";
  let no = !!body && isLocked(S.channelId) || S.outbox.some((o) => o.state !== "sent") || [...panes].some((p) => p.files.length > 0 || !!p.replyTo || (p !== S && p.$("body").value.trim())) || S.drafts.size > 0 || S.reasons.size > 0 || S.deciding.size > 0
    || $("login-send").disabled || $("login-code-go").disabled || !!mailLink || $("login-link-go").disabled || $("password-go").disabled || isTyped(S.session ? "#loading input" : "#email, #login-digits, #password-email, #password");
  if (!asked) no ||= !!picking || removed.length > 0 || !!body || [...panes].some((p) => !p.$("to-latest").hidden) || work.open || !!document.querySelector("dialog[open]") || [...document.querySelectorAll("audio, video")].some((n) => !n.paused);
  if (!no && S.session) {
    try { sessionStorage.setItem(RESUME, JSON.stringify({ user: S.session.user.id, channel: S.channelId, body, people: S.inBox.people })); resuming = body; } catch { no = !!body; }
  }
  if (!no) return;
  e.preventDefault();
  if (asked) toast(t("update.wait"));
});
function resume() {
  try {
    const was = JSON.parse(sessionStorage.getItem(RESUME));
    sessionStorage.removeItem(RESUME);
    if (was?.user !== S.session.user.id || !was.channel) return;
    S.channelId = was.channel; // loadWorkspace opens another one if it is gone
    if (was.body) S.drafts.set(was.channel, { body: was.body, people: was.people, files: [], replyTo: null });
  } catch { /* storage may be blocked */ }
}
function clearTyped() { for (const n of document.querySelectorAll("input:not([type=checkbox], [type=radio]), textarea")) n.value = ""; }
// ---- signed out from somewhere else ----
// The database refuses the next request of a sign-in that was ended, and then the page asks Auth whether its own is
// still there; and by itself at most every `gap` ms, for when the database doesn't look (private.sign_in_check).
// When it is gone, supabase-js drops it and says SIGNED_OUT; no network, a server error or a token that just ran out
// change nothing. Several who ask at once share one question.
async function stillSignedIn(gap = 0) {
  if (!S.session || Date.now() - (stillSignedIn.at ?? 0) < gap) return;
  stillSignedIn.at = Date.now();
  // Given the token, getUser() waits for nothing else: it can be asked from inside another request. Nobody waits longer than 20 s for it.
  const ask = async () => { try { await Promise.race([sb.auth.getUser(S.session.access_token), new Promise((ok) => setTimeout(ok, 20000))]); } catch { /* asked again later */ } };
  await (stillSignedIn.now ??= ask().finally(() => { stillSignedIn.now = null; }));
}
// Why the sign-in page is there, unless they pressed "sign out" in this browser: LEFT is when they did, for its
// other tabs too, and WAS_OUT goes along when the page is loaded again.
const LEFT = "botdle.left", WAS_OUT = "botdle.out";
function leftHere(yes) { try { if (yes) localStorage.setItem(LEFT, Date.now()); else localStorage.removeItem(LEFT); } catch { /* storage may be blocked */ } }
function noteOut() {
  try { if (!(Date.now() - localStorage.getItem(LEFT) < 120000)) sessionStorage.setItem(WAS_OUT, "1"); } catch { /* storage may be blocked */ }
}
function sayOut() {
  let out = false;
  try { out = !!sessionStorage.getItem(WAS_OUT); sessionStorage.removeItem(WAS_OUT); } catch { /* storage may be blocked */ }
  if (out && !mailLink && !$("login-msg").textContent) say($("login-msg"), () => t("login.out"));
}
const SAYS_MAIL = ["me-mail", "me-line", "account-mail"];
async function signedIn(session) {
  S.session = session;
  takeHeld();
  leftHere(false);
  clearTyped(); // going back can bring what someone typed on an earlier page of this tab, and nothing says who
  resume(); takeAlong(); useLink(); // at once: when the page goes again meanwhile, it leaves all of it
  showHome(false); passkeyLogin?.stop(); check?.stop();
  setMailed(null); clearTimeout(waiting);
  dropByPassword();
  if (mailLink) alreadyIn();
  $("login").hidden = true; $("signout").hidden = false; $("left-keys")?.remove();
  for (const id of SAYS_MAIL) $(id).textContent = session.user.email ?? "";
  const words = () => t(signingIn ? "login.busy" : "load.channels");
  showLoading(words());
  let guided;
  try {
    const id = await answerInvite();
    if (id) { linked = null; setAddress(null); } // the invite they just answered counts more than a link
    let { workspace, had } = await pickWorkspace(id);
    const link = linked;
    if (link) {
      const here = had.channels?.some((c) => c.id === link.id), there = here ? workspace.id : (await findChannel(link.id))?.workspace_id;
      if (there && there !== workspace.id) ({ workspace, had } = await pickWorkspace(there));
      if (there) S.channelId = link.id; // instead of the one resume() put there; what was typed in that one waits in it
    }
    S.workspace = workspace;
    showLoading(words());
    $("ws-name").textContent = S.workspace.name;
    S.people = [];
    await loadWorkspace(had);
    if (linked === link) linked = null;
    guided = startGuide(); restoreConnect();
    for (const o of carried.splice(0)) deliver(o);
    showLoading(null); $("app").hidden = false; syncLayout();
    loadPlan(); loadFriends();
    if (keptFriend() && !onlyMember()) { dropFriend(); toast(t("friend.had"), 8000); } // a member of other people's workspaces may need it for one of their own
    S.secretReady = loadSecret(session);
    if (link && !linked && S.channelId !== link.id) sayMissing(link); // linked: another one came meanwhile
    sayCut();
    const opening = openChannel(S.channelId), same = asItWas();
    try { await opening; } catch (e) {
      if (S.session?.user.id !== session.user.id || !S.stale) throw e;
      toast(t("load.failed", { why: friendly(e) })); // the page is there, and says it in the place of the messages
    }
    if (link && S.channelId === link.id) { if (link.thread) openThread(link.thread, same); else if (link.told) goToNews(link.id, same); }
    if (linked) openLink(); // another one came while this was loading
  } catch (e) {
    if (S.session?.user.id !== session.user.id) return; // signed out while it opened: the page is about to be loaded again
    if (/^invite_required/.test(e.message)) { askInvite(); return; }
    showInstead(el("p", {}, t("load.failed", { why: friendly(e) })),
      el("button", { type: "button", class: "primary", onclick: () => { S.session = null; signedIn(session); } }, t("retry")));
    return;
  }
  if (S.session?.user.id !== session.user.id) return; // or while the channel was read
  loadPush(session);
  const oauth = localStorage.getItem("botdle.oauth");
  if (oauth) { localStorage.removeItem("botdle.oauth"); location.href = `oauth/consent/?authorization_id=${encodeURIComponent(oauth)}`; return; }
  const code = sessionStorage.getItem("botdle.pair");
  if (code && onlyMember()) { // only an owner or admin connects bots here
    if (await ask(t("pair.elsewhere"), t("pair.elsewhere.text", { name: S.workspace.name }), t("pair.elsewhere.go"), false)) ownWorkspace(); else sessionStorage.removeItem("botdle.pair");
  } else if (code) { showAdd("pair"); openSheet("add-sheet"); $("pair-code").value = code; pairLookup(); }
  else offerPasskeyTip(guided);
}
// The keys for 🔒 channels, for an account the server lets have some. Everyone else loads none of it.
// Having them doesn't depend on a plan that is over: whoever made keys can always read, write and repair what they are in.
let secretRun = 0, secretBusy = false;
async function loadSecret(session) {
  // By person, not by the session object: supabase-js hands out another one right after signing in and at every refresh.
  const run = ++secretRun, gone = () => run !== secretRun || S.session?.user.id !== session.user.id;
  S.secret?.stop(); S.secret = null; // loading was tried again
  secretBusy = true;
  try {
    const { data: lock } = await sb.rpc("e2e_access");
    if (gone()) return;
    if (lock) S.lock = lock;
    if (!S.lock?.keys) return;
    S.mayLock = true; freshAuditKinds(); // also when the keys can't be loaded
    const { openSecret } = await import("./secret.js"), held = await withPasskey;
    const made = await openSecret({ sb, user: session.user.id, held, gone, passkeysOn: () => passkeysPart().then(Boolean), copied: () => passkeys?.draw(), toPasskeys, addPasskey, el, ask, copyChip, cmdRow, learnMore, openSheet, closeSheet, friendly, toast, personName, botName, channelName,
      changed: () => { if (!keysLocked()) $("locked-tip").hidden = true; if (S.secret?.vault.state === "ready") toldLocked(); if (gone() || !S.sig) return; S.sig = ""; redraw(); refreshSoon(); },
      faceOf: (m) => { const a = m.kind === "bot" && S.agents.find((x) => x.id === m.id); return a ? face(a.handle, botHealth(a)) : el("span", { class: "person", "aria-hidden": "true" }, m.kind === "bot" ? "?" : personLetter(m.id)); },
      shortList, needsLook: (id, m) => { const a = S.agents.find((x) => x.id === m.id), ch = channelById(id); return !!a && !!ch && needsLook(ch, a); }, stateOf: (m) => { const a = S.agents.find((x) => x.id === m.id); return a && stateText(botHealth(a)); },
      notInLocked, askSealed,
      byMcp: (a) => { const c = liveConnector(a.id); return !!c && isMcp(c); },
      writer: (m, handle = false) => m.sender_kind === "agent" ? (handle ? `@${S.agents.find((a) => a.id === m.sender_agent_id)?.handle ?? "bot"}` : senderName(m)) : handle ? person(m.sender_user_id)?.display_name ?? t("member") : senderName(m),
      when: (m) => fmtTime(m.created_at), isLocked, within, goTo, goChannel: (id) => openChannel(id).catch((e) => toast(t("load.failed", { why: friendly(e) }))),
      inside: () => JSON.stringify([S.members.map((m) => m.user_id ?? m.agent_id).sort(), S.connectors.filter((c) => c.status === "revoked").map((c) => c.id).sort()]), // another one: someone may have left
      account: () => S.session.user, saving: (p) => { markAccount.now = p; },
      around: () => ({ workspace: S.workspace.id, agents: S.agents, people: S.people, plan: S.lock?.plan ?? null, channels: S.channels, channel: S.channelId, messages: S.messages, paused: (id) => isPaused(channelById(id)) }) });
    if (gone()) made.stop(); else { S.secret = made; passkeys?.draw(); tellLocked(); }
  } catch (e) { console.warn("🔒", e?.code ?? e?.name); } // the rest of the page works without it
  finally {
    if (run === secretRun) secretBusy = false;
    if (!gone() && !S.secret && $("channel-sheet").open) renderChannelPanel(channelById()); // it says that it is loading
    if (!gone() && (S.secret || S.lock?.keys === false)) withPasskey = null; // another run that has begun still needs it
  }
}
// Asked again where the answer shows, while it is no or nothing came of it: since the page was loaded their plan may
// have changed. Quietly, and nothing once they may do everything.
let asksLock = null;
const askLock = () => asksLock ??= lookLock().finally(() => { asksLock = null; });
async function lookLock() {
  await S.secretReady;
  const { session } = S;
  if (!session || (S.secret && S.lock?.open)) return;
  if (!S.secret) { await (S.secretReady = loadSecret(session)); return; }
  const { data: lock } = await sb.rpc("e2e_access");
  if (lock && S.session?.user.id === session.user.id) S.lock = lock;
}
// Notifications (push.js), once the page is there: only where the server offers them, and only at the address they are
// for. Everyone else loads none of it, but for taking away what somebody left in this browser.
let pushRun = 0;
const pushKept = () => { try { return localStorage.getItem("botdle.push"); } catch { return null; } }; // who switched them on here
async function loadPush(session) {
  const run = ++pushRun, user = session.user.id, gone = () => run !== pushRun || S.session?.user.id !== user;
  S.push?.stop(); S.push = null;
  try {
    const { data: state } = await sb.rpc("push_state");
    if (gone()) return;
    if (state?.offered !== true || state.site !== location.origin) { if (pushKept() && pushKept() !== user) await dropPush(); return; }
    const { openPush } = await import("./push.js");
    if (gone()) return;
    const made = await openPush({ state, user, sb, hub, el, toast, friendly, openSheet, openSettings: () => openSet("push"),
      around: () => ({ channel: work.open ? null : S.channelId, thread: threadPane()?.thread ?? null, over: threadOver(), token: S.session?.access_token, guide: ["guide", "passkey-tip", "locked-tip"].some((id) => !$(id).hidden) }),
      go: goToChannel, has: (id) => !!channelById(id), changed: () => renderChannelPanel(channelById()) });
    if (gone()) return made.stop();
    S.push = made; renderSetNav(); renderChannelPanel(channelById());
  } catch (e) { console.warn("push", e?.code ?? e?.name); } // the rest of the page works without it
}
// The same address as in a link to it. A window that is open stays in front only of the channel it is about.
function goToChannel(id) {
  if (id !== S.channelId) { linked = { id, told: true }; openLink(); return; }
  for (const d of document.querySelectorAll("dialog:not(#viewer)")) closeSheet(d.id);
  leaveWork(); closeMenu(); const latest = toLatest(), same = asItWas(); latest.catch(console.error).then(() => goToNews(id, same));
}
// This device gets no more notifications: before signing out, and when nobody is signed in. True when they were on.
async function dropPush(asWhom = null) {
  if (S.push) return S.push.leave();
  if (!pushKept()) return false;
  try { return await (await import("./push.js")).leavePush(asWhom); } catch { return false; } // the next page tries again
}
// Signed out by the server or by time, the keys stay here on purpose: it could otherwise make
// people type their recovery code whenever it likes. The login page offers to take them away.
async function offerLeftKeys() {
  try {
    if (S.session || !(await indexedDB.databases()).some((d) => d.name === "botdle-e2e")) return;
    const { leftKeys } = await import("./secret.js");
    const box = await leftKeys({ el, ask, toast, friendly });
    $("left-keys")?.remove();
    if (box && !S.session) $("login-card").append(box);
  } catch { /* blocked storage, or a browser that can't list it: nothing to offer */ }
}
function signedOut() {
  pushRun++; S.push?.stop(); S.push = null; $("push-open").hidden = true;
  secretRun++; S.secret?.stop(); S.secret = S.secretReady = withPasskey = null; S.mayLock = false; unsealed.clear();
  S.session = null; dropCode(); dropLeft(); renderGuide();
  Object.assign(guide, { on: false, hello: false, by: null, again: false, open: false, sent: "" });
  if (S.realtime) sb.removeChannel(S.realtime);
  Object.assign(S, { realtime: null, downSince: 0, sig: null, plan: null, planKeep: null, iconId: null, lock: null }); // sig: the next person's bots are not news
  globalThis.caches?.delete(ICON_STORE).catch(() => { /* storage may be blocked */ });
  renderPlan(); renderPlanSheet();
  showLoading(null);
  for (const d of document.querySelectorAll("dialog")) closeSheet(d.id);
  closeMenu(); closeEmoji(); closeChannelMenu(); closeAccountMenu(); closeWsMenu();
  wsMenu.run++; wsMenu.known = null; wsMenu.failed = false; $("ws-menu").replaceChildren(); newWs = freshWs(); $("ws-new-go").disabled = false; say($("ws-new-go"), () => t("ws.new.go"));
  closePanes(); $("messages").replaceChildren(); $("e2e-note").hidden = $("passkey-tip").hidden = $("locked-tip").hidden = true;
  seenTo.clear(); lookUnread(null); kept.clear(); Object.assign(S, NOTHING(), { shown: null, stale: false, reactions: null, deliveries: [] }); S.unfolded.clear(); S.quotesOpen.clear(); foldedOf.clear(); S.points = NO_POINTS(); $("arrived").textContent = "";
  S.archived = []; S.guard = S.guardFor = null; S.guardRun++; S.friends = S.newFriend = null; S.manages.clear(); S.drafts.clear(); S.outbox = []; S.files = []; renderFiles(); forgetRemoved(); fillBox("");
  S.reasons.clear(); S.deciding.clear();
  endReply(); clearSearch(); clearAudit(); clearWork(); // nothing of theirs is left for the next person
  if (mailed && !mailLink && !byPassword && !$("login-msg").textContent) saySent();
  showLogin();
  keepLink(); sayCut();
  $("login").hidden = false; $("login-invited").hidden = !keptInvite(); renderFriend(); lookFriend(); $("app").hidden = true; $("signout").hidden = true; for (const id of [...SAYS_MAIL, "me-face", "me-name", "account-name"]) $(id).textContent = "";
  syncLayout(); showHome(true); checkHere(); offering = offerPasskey();
  if ($("login-msg").className === "error" && $("login-msg").textContent) seeWhy();
  offerLeftKeys();
  // Not when only the connection is gone: the browser then still has the login, and the page goes on with it later.
  try { if (!Object.keys(localStorage).some((k) => /^sb-.+-auth-token$/.test(k))) dropPush(); } catch { /* storage may be blocked */ }
}

// Nothing of one person may be left for the next one in this tab: not what is on
// the page or was typed, nor an answer still on its way. So the page is loaded
// again, which also covers whatever is added to it later. The tab remembers who was
// here last, because some browsers put typed text back when a page is loaded again.
const LAST = "botdle.user";
function dropLeft() {
  try { for (const k of Object.keys(sessionStorage)) if (k === DRAFTS || k === SAID || k.startsWith(HERE)) sessionStorage.removeItem(k); } catch { /* storage may be blocked */ }
}
function lastUser(id) {
  try {
    if (id === undefined) return sessionStorage.getItem(LAST);
    if (id) sessionStorage.setItem(LAST, id); else sessionStorage.removeItem(LAST);
  } catch { /* storage may be blocked */ }
  return null;
}
// True when the page is on its way out. The new one comes here again, to clear
// what the browser and the tab kept.
function startOver() {
  if (S.session) {
    dropSteps();
    linked = null; dropKeptLink(); setAddress(null); // the channel they had open is not for the next person
    signedOut();
    location.reload();
    return true;
  }
  const was = lastUser();
  if (linked && was) linked.user ??= was; // their sign-in had ended before the page was opened again: only they go back there
  lastUser(null);
  dropCode();
  dropLeft();
  try { sessionStorage.removeItem("botdle.pair"); } catch { /* storage may be blocked */ }
  clearTyped();
  return false;
}

const url = new URL(location.href);
// Accounts with a password are only the ones the operator made for reviewers, so the form for
// one shows only for ?signin=password: docs/reviewer-account.md. Until they are signed in.
let byPassword = url.searchParams.get("signin") === "password";
function dropByPassword() {
  if (!byPassword) return;
  byPassword = false;
  const at = new URL(location.href);
  at.searchParams.delete("signin");
  history.replaceState(history.state, "", at.toString());
}
// OAuth sign-in for MCP agents: Supabase sends the user to Site URL +
// Authorization Path; if that lands here, hand over to the consent page.
if (url.searchParams.get("authorization_id")) {
  location.replace(`oauth/consent/?authorization_id=${encodeURIComponent(url.searchParams.get("authorization_id"))}${byPassword ? "&signin=password" : ""}`);
}
if (url.searchParams.get("pair")) {
  sessionStorage.setItem("botdle.pair", url.searchParams.get("pair"));
  lastUser(null); // the code is for whoever signs in now
  url.searchParams.delete("pair");
  history.replaceState(null, "", url.toString());
}

if (url.searchParams.has("mail")) { // only the sign-in mail needed it, see the login form
  url.searchParams.delete("mail");
  history.replaceState(null, "", url.toString());
}

// The button in the mail opens this page with a one-time token after the #. Out of the
// address at once; used only when they press the button here.
let mailLink = "";
function takeMailLink() {
  const token = new URLSearchParams(location.hash.slice(1)).get("token_hash");
  if (!token) return false;
  mailLink = token;
  history.replaceState(history.state, "", location.pathname + location.search);
  return true;
}
if (!takeLink()) linked = keptLink(); // before the others: they clear the address
takeMailLink();

takeInvite(); takeFriend();
// Opened in a tab that has the page already: only the part after # changes then.
window.addEventListener("hashchange", () => {
  if (takeMailLink()) {
    if (S.session) { alreadyIn(); if (S.workspace) setAddress(S.channelId); } else { say($("login-msg"), () => ""); showLogin(); }
    return;
  }
  if (takeFriend()) {
    if (!S.session) { renderFriend(); lookFriend(); }
    else if (S.workspace) { setAddress(S.channelId); if (!onlyMember()) dropFriend(); toast(t(onlyMember() ? "friend.own" : "friend.had"), 8000); }
    else location.reload();
    return;
  }
  if (!takeInvite()) {
    const whole = takeLink(), there = !$("app").hidden;
    if (!S.session) { if (whole) keepLink(); sayCut(); }
    else if (there) { if (cut) setAddress(S.channelId); if (whole) openLink(); sayCut(); } // still loading, signedIn() does
    return;
  }
  if (!S.session) $("login-invited").hidden = false;
  else if (S.workspace) { setAddress(S.channelId); goToWorkspace(S.workspace.id); } // the page asks when it opens again
  else location.reload();
});

// A magic link that was expired or already used comes back with the reason in
// the URL hash; say it plainly instead of showing a silent login form.
{
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get("error")) {
    const code = h.get("error_code") || "";
    const expired = /expired|otp/i.test(code + h.get("error_description")), why = h.get("error_description") || code;
    say($("login-msg"), () => t(expired ? "login.expired" : "login.error", { why }));
    $("login-msg").className = "error";
    history.replaceState(null, "", location.pathname + location.search);
  }
}
// Three steps, one at a time: the address; then the code from the mail; or, opened with
// the button in the mail, one more press. Mail programs that open links to check them
// must not use up the sign-in, and the code and the link are one: either ends both.
// Where the mail went is kept for the hour it works: an iPhone may close the app
// while someone is in their mail.
const MAILED = "botdle.mailed", WORKS = 3600000, AGAIN = 60000; // Supabase: Email OTP expiration, Minimum interval per user
let mailed = null, waiting = 0;
try { mailed = JSON.parse(localStorage.getItem(MAILED)); } catch { /* storage may be blocked */ }
function setMailed(to) {
  mailed = to;
  try { if (to) localStorage.setItem(MAILED, JSON.stringify(to)); else localStorage.removeItem(MAILED); } catch { /* kept until the page closes */ }
}
function alreadyIn() { mailLink = ""; toast(t("login.already", { email: S.session.user.email }), 8000); }
function showLogin() {
  const age = Date.now() - mailed?.at;
  if (mailed && !(age >= 0 && age < WORKS)) setMailed(null);
  $("login-link").hidden = !mailLink; $("login-password").hidden = !!mailLink || !byPassword;
  $("login-code").hidden = !!mailLink || byPassword || !mailed; $("login-form").hidden = !!mailLink || byPassword || !!mailed;
  if (mailed) countAgain();
  check?.tidy(); checkHere();
}
function saySent() {
  $("login-msg").className = "ok-text";
  const { email } = mailed;
  say($("login-msg"), () => parts("login.sent", { email }));
}
function countAgain() {
  clearTimeout(waiting);
  if (!mailed) return;
  const btn = $("login-again"), n = Math.ceil((mailed.at + AGAIN - Date.now()) / 1000);
  btn.disabled = n > 0;
  say(btn, () => n > 0 ? t("login.wait", { n }) : t("login.again"));
  if (n > 0) waiting = setTimeout(countAgain, 1000);
}
// human.js, for as long as the sign-in page is shown and has something to send: not for the button in the mail, nor for
// whoever is signed in. Without it everything goes on as before, and the server says if it wants it.
let checkPart = null, check = null;
const loadCheck = () => checkPart ??= import("./human.js").then((m) => (check = m.openCheck($("login-check")))).catch(() => (checkPart = null));
async function checkHere() {
  if (S.session || $("login").hidden || mailLink) return;
  const here = await loadCheck();
  if (here && !S.session && !$("login").hidden && !mailLink) here.start();
}
// run(captchaToken) gives back { error }. btn: the one that was pressed; while it is the person's turn it can be pressed again.
async function asPerson(run, btn, word) {
  const here = await loadCheck();
  if (!here) return run();
  const got = await here.pass(run, (yes) => { btn.disabled = !yes; if (word) say(btn, () => t(yes ? word : "login.sending")); });
  return got;
}
async function sendMail(email, btn, word) {
  let over = null; // why the code they came with doesn't count
  if (keptFriend()) try { await hubOpen("/v1/invites/open", { code: friend.code, email }); } catch (err) {
    if (/^invite_email/.test(err.message)) { $("login-msg").className = "error"; say($("login-msg"), () => t("login.failed", { why: friendly(err) })); seeMsg(); return; }
    over = err; // they may have an account all the same, so the mail is asked for
    if (codeIsOver(err)) { dropFriend(); renderFriend(err); }
  }
  // The mail reads its language at the end of the address.
  const { error, stopped } = await asPerson((captchaToken) => sb.auth.signInWithOtp({ email, options: { captchaToken, emailRedirectTo: `${location.origin}${location.pathname}?mail=${lang}` } }), btn, word);
  if (stopped) return true;
  if (error) {
    $("login-msg").className = "error";
    const invited = !!keptInvite() && NO_ACCOUNT.test(error.message); // who invited them can help
    say($("login-msg"), () => t("login.failed", { why: over && NO_ACCOUNT.test(error.message) ? friendly(over) : invited ? t("err.signup.invited") : friendly(error) }));
    seeMsg();
    return;
  }
  home?.then((h) => h?.sent());
  setMailed({ email, at: Date.now() });
  $("login-digits").value = ""; say($("login-code-msg"), () => "");
  saySent(); showLogin();
  $("login-digits").focus();
}
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("login-send");
  btn.disabled = true; say(btn, () => t("login.sending"));
  if (await sendMail($("email").value.trim(), btn, "login.send")) return; // pressed again, or another address: that goes on
  btn.disabled = false; say(btn, () => t("login.send"));
  if (!$("login-form").hidden && document.activeElement === document.body) btn.focus();
});
$("login-again").addEventListener("click", async () => {
  const btn = $("login-again");
  btn.disabled = true; say(btn, () => t("login.sending"));
  if (!await sendMail(mailed.email, btn, "login.again")) countAgain();
});
$("login-other").addEventListener("click", () => {
  check?.cancel();
  setMailed(null); clearTimeout(waiting);
  say($("login-msg"), () => ""); $("login-digits").value = "";
  showLogin(); $("email").focus();
});
// What was typed is another now: what waits for the person must not go on with the one before.
for (const id of ["email", "password-email", "password"]) $(id).addEventListener("input", () => check?.cancel());
// The one-time token in a sign-in link of this project, "" for anything else: the link
// in our mail, or the one in Supabase's own, which has no code. Some mail programs put
// the link inside one of their own (?url=, ?q=).
function linkToken(text) {
  const parse = (s) => { try { return new URL(s); } catch { return null; } };
  for (const found of text.match(/https?:\/\/[^\s<>"]+/g) ?? []) {
    const outer = parse(found);
    for (const u of [outer, ...[...outer?.searchParams.values() ?? []].map(parse)]) {
      if (u?.origin === new URL(SUPABASE_URL).origin && u.pathname === "/auth/v1/verify") return u.searchParams.get("token") ?? "";
      if (u?.origin === location.origin && u.pathname === location.pathname) return new URLSearchParams(u.hash.slice(1)).get("token_hash") ?? "";
    }
  }
  return "";
}
// "email" fits new and known people, code and link.
const verify = (what) => signIn(() => sb.auth.verifyOtp({ ...what, type: "email" }));
// onAuthStateChange does the rest.
async function signIn(ask) {
  signingIn = true; $("login").hidden = true;
  $("loading").classList.add("ahead"); showLoading(t("login.busy"));
  let error;
  try { ({ error } = await ask()); } catch (e) { error = e; }
  if (error && !S.session) { signingIn = false; showLoading(null); $("login").hidden = false; } // another tab may have signed in meanwhile
  return error;
}
const verifyWhy = (error, over) => /over_request|rate limit/i.test(`${error.code} ${error.message}`) ? t("login.many")
  : /expired/i.test(`${error.code} ${error.message}`) ? t(over) : t("login.code.failed", { why: friendly(error) });
$("login-code").addEventListener("submit", async (e) => {
  e.preventDefault();
  const typed = $("login-digits").value, btn = $("login-code-go"), msg = $("login-code-msg");
  const token = typed.normalize("NFKC").replace(/[\s-]/g, ""), token_hash = linkToken(typed);
  $("login-digits").value = ""; // as good as a password: kept nowhere, not logged either
  if (!token_hash && !/^\d{6}$/.test(token)) { say(msg, () => t("login.code.short")); return; }
  say(msg, () => ""); btn.disabled = true;
  const error = await verify(token_hash ? { token_hash } : { email: mailed.email, token });
  btn.disabled = false;
  if (error) { say(msg, () => verifyWhy(error, token_hash ? "login.expired" : "login.code.wrong")); $("login-digits").focus(); }
});
// Only signs in: this call never makes an account.
$("login-password").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("password-go"), msg = $("password-msg"), email = $("password-email").value.trim(), password = $("password").value;
  $("password").value = "";
  say(msg, () => ""); btn.disabled = true;
  const { error, stopped } = await asPerson(async (captchaToken) => ({ error: await signIn(() => sb.auth.signInWithPassword({ email, password, options: { captchaToken } })) }), btn);
  if (stopped) return;
  btn.disabled = false;
  if (!error) return;
  // One text for every refusal: which part was wrong would tell who has an account.
  const refused = error.code !== "captcha_failed" && error.status >= 400 && error.status < 500 && error.status !== 429;
  say(msg, () => refused ? t("login.password.wrong") : verifyWhy(error, "login.password.wrong"));
  $("password").focus();
});
$("login-link").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("login-link-go"), token_hash = mailLink;
  say($("login-msg"), () => ""); btn.disabled = true;
  mailLink = ""; // before the answer: signedIn() asks whether one is left over
  const error = await verify({ token_hash });
  btn.disabled = false;
  if (!error) return;
  const over = /expired/i.test(`${error.code} ${error.message}`);
  if (!over) mailLink = token_hash; // it was not used: it can be tried again
  $("login-msg").className = "error"; say($("login-msg"), () => verifyWhy(error, "login.expired"));
  showLogin(); seeMsg();
});
$("login-link-no").addEventListener("click", () => {
  mailLink = "";
  say($("login-msg"), () => ""); if (mailed) saySent();
  showLogin();
});
// The keys of 🔒 channels go first. A passkey may be opening them just now, so this waits for that, but not for a
// server that never answers. False when the person stays.
async function leaveKeysHere() {
  const { user } = S.session;
  if (!S.secret && S.secretReady) {
    $("signout").disabled = true; say($("signout"), () => t("signout.busy"));
    let timer;
    await Promise.race([S.secretReady, new Promise((ok) => { timer = setTimeout(ok, KEYS_WAIT); })]);
    clearTimeout(timer); $("signout").disabled = false; say($("signout"), () => t("signout.here"));
    if (S.session?.user.id !== user.id) return false;
  }
  if (S.secret) return S.secret.leave();
  secretRun++; // what is still on its way opens nothing any more
  if (!globalThis.indexedDB) return true;
  try { if (!(await indexedDB.databases()).some((d) => d.name === "botdle-e2e")) { withPasskey = null; return true; } } catch { /* a browser that can't list them: look */ }
  let gone = false;
  try { gone = await (await import("./secret.js")).leaveKeys(user.id, { ask, toast, friendly }); } catch (e) { toast(t("e2e.out.failed", { why: friendly(e) }), 8000); }
  if (gone) withPasskey = null; else if (S.session) S.secretReady = loadSecret(S.session);
  return gone;
}
const KEYS_WAIT = 5000;
let leavingKeys = false; // a second press, also from the search, waits for the first
// Pressed in the account's menu, or found by the search.
async function signOut() {
  if (leavingKeys) return;
  leavingKeys = true;
  try { if (!await leaveKeysHere()) return; } finally { leavingKeys = false; }
  let hadPush = false;
  $("signout").disabled = true; say($("signout"), () => t("signout.busy")); // offline this can take half a minute
  // From the search, or once the menu made room for the question about the keys, the button is not in sight.
  const busy = !accountOpen() && t("signout.busy");
  if (busy) toast(busy, 60_000);
  leftHere(true); signOut.told = false;
  try {
    if (S.push || pushKept()) hadPush = await dropPush(hub); // first: afterwards nobody may tell the server
    await markAccount.now?.catch(() => {}); // its answer would put the session back
    // The server first. supabase-js forgets the session before it asks, and the page is loaded again at that: the
    // request could be cut off, or fail, and this device would stay signed in there with nobody told.
    renewNow();
    const { data, error } = await sb.auth.getSession();
    if (error) throw error;
    if (data.session) {
      const { error: kept } = await sb.auth.admin.signOut(data.session.access_token, "local");
      // Over there already: these, and what supabase-js makes of "session_not_found" (its status is 400 then).
      if (kept && kept.name !== "AuthSessionMissingError" && ![401, 403, 404].includes(kept.status)) throw kept;
    }
    signOut.told = true;
    // Only here: without a scope every device of this person is signed out.
    await sb.auth.signOut({ scope: "local" });
  } catch (err) {
    // A session that was already refused ends with an error too, but it ends: onAuthStateChange has done the rest.
    if (S.session) leftHere(false);
    if (S.session) toast(t("signout.failed", { why: friendly(err) }), 8000); // a toast: the search panel gets here with the window closed
    if (S.secret) S.secret.reload(); else if (S.session) S.secretReady = loadSecret(S.session); // its keys are gone from here by now
    if (S.session && hadPush) toast(`${t("signout.failed", { why: friendly(err) })} ${t("push.signout.failed")}`, 8000); // instead of the one above
  }
  if (busy && $("toast").textContent === busy) $("toast").hidden = true;
  $("signout").disabled = false; say($("signout"), () => t("signout.here"));
  if (document.activeElement === document.body && accountOpen()) $("signout").focus(); // a disabled button loses it
}
$("signout").addEventListener("click", signOut);
$("undo-btn").addEventListener("click", putBack);
for (const [type, on] of [["pointerenter", true], ["pointerleave", false]]) $("undo").addEventListener(type, (e) => { if (e.pointerType === "mouse") rest("mouse", on); });
for (const [type, on] of [["focusin", true], ["focusout", false]]) $("undo").addEventListener(type, () => rest("focus", on));
// Enter held down a moment too long on × goes on here, and from here in the text box: it may neither undo nor send.
$("undo-btn").addEventListener("keydown", (e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); });
$("undo-btn").addEventListener("mousedown", (e) => e.preventDefault()); // a mouse or a finger leaves the focus where it is
$("viewer-close").addEventListener("click", shutViewer);
$("viewer-full").addEventListener("click", () => { opened.full = !opened.full; placeViewer(); $("viewer-full").focus(); });
$("viewer").addEventListener("close", closeViewer);
$("viewer").addEventListener("keydown", (e) => { if ($("viewer").querySelector(".stage") && !e.ctrlKey && !e.metaKey && !e.altKey) zoomable.key(e.key); });
if (history.state?.viewer) history.replaceState(history.state.thread ? { thread: history.state.thread } : null, ""); // reloaded with a file open
window.addEventListener("popstate", threadPopped); // before the next one, which ends stepLeaving
window.addEventListener("popstate", () => {
  const ours = stepLeaving && !history.state?.viewer; // else it was a step of the settings, on top of ours
  if (ours) stepLeaving = false;
  // The step before was made when the file was opened. If another channel closed it, that is the open one now, and it may
  // name a thread that is not waited for any more: hashchange, which comes next, must not find the old one.
  if ((ours || ($("viewer").open && history.state?.under)) && S.session) setAddress(S.channelId);
  if (!$("viewer").open || history.state?.viewer) return;
  if (ours) addViewerStep(); // opened again while the old step was going
  else shutViewer(); // beside the conversation too: back puts the file away and stays in the channel
});
document.addEventListener("pointerdown", (e) => { if (emojiFor && !e.target.closest?.("#emoji-pick, .react-btn")) closeEmoji(); });
$("emoji-pick").addEventListener("keydown", (e) => {
  const all = [...$("emoji-pick").children], by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
  if (by) { e.preventDefault(); all[(all.indexOf(document.activeElement) + by + all.length) % all.length].focus(); }
  else if (e.key === "Escape") { e.preventDefault(); closeEmoji(); }
});
document.addEventListener("pointerdown", (e) => { if (msgMenuFor && !e.target.closest?.("#msg-menu, .more-btn")) closeMsgMenu(); });
$("msg-menu").addEventListener("keydown", (e) => menuKey(e, closeMsgMenu));
$("thread-close").addEventListener("click", closeThread);
$("thread-copy").addEventListener("click", () => { const pane = threadPane(); if (pane) copyThreadLink(pane.channelId, pane.thread); });
$("work-open").addEventListener("click", openWork);
$("work-groups").addEventListener("click", workPressed);
$("task-add-form").addEventListener("submit", addTask);
$("task-add-goal").addEventListener("change", () => goalPicked("task-add"));
$("task-add-bot").addEventListener("change", drawAddTask);
$("task-add-sheet").addEventListener("close", () => { const id = adding.m?.id; adding.m = null; focusBack(id, id); });
$("task-body").addEventListener("click", taskPressed);
$("task-bot").addEventListener("change", drawTask);
$("task-give").addEventListener("submit", giveTask);
$("task-edit").addEventListener("submit", saveTask);
// Before what is open is closed by the same press.
document.addEventListener("pointerdown", pressDown, { capture: true, passive: true });
document.addEventListener("pointerup", pressUp, { capture: true, passive: true });
for (const type of ["pointercancel", "wheel", "keydown", "contextmenu"]) document.addEventListener(type, pressOff, { capture: true, passive: true });
for (const type of ["mousedown", "click"]) document.addEventListener(type, pressAgain, { capture: true });
document.addEventListener("mousemove", pressMoved, { passive: true });
$("task-edit").addEventListener("input", () => { $("task-save").disabled = task.saving.has(task.x?.task_id) || !taskEdited(); });
$("task-goal").addEventListener("change", () => goalPicked("task"));
$("task-sheet").addEventListener("close", () => { const { x } = task; task.x = null; focusBack(x?.task_id, x?.source_message_id); });
const byHover = globalThis.matchMedia?.("(hover: hover) and (pointer: fine)");
// A laptop whose screen is touched: it says it has a mouse, but a finger can't bring the buttons of a message in sight, so
// from then on they all are (style.css), until the mouse moves again. The tap that does it presses none it went down unseen on.
let downOn = null, unseen = false; // what was pressed, and whether the buttons were out of sight then: never so on a phone
const hand = (e) => { if (e.type === "pointerdown") { downOn = e.target; unseen = !!byHover?.matches && !document.body.classList.contains("touching"); } document.body.classList.toggle("touching", e.pointerType === "touch"); };
for (const type of ["pointerdown", "pointermove"]) document.addEventListener(type, hand, { capture: true, passive: true });
// What comes above or among the messages moves their buttons, also the one that is being pressed. Let go where it stood, it
// is pressed all the same: the browser would give the click to what is there by now, or to nothing.
// The other way round, a finger that went down on none presses none that came under it: a mouse does not, but a finger's click
// goes to what is there when it is let go. One that did not move counts, as a phone gives it the taps just beside it. And one
// that went down on a button presses no other: only the same one, when its message was drawn anew meanwhile.
const whichButton = (x) => [x.closest("[data-id]")?.dataset.id, x.dataset.emoji ?? x.dataset.file ?? x.className + x.textContent].join();
const rowButton = (n) => { const btn = n.closest?.("button"); return btn && paneOf(btn).$("messages").contains(btn) ? btn : null; };
let stood = null; // where each of them stood then
let pressOn = null; // the button, where it stood, and where it was pressed: some can be a little beside what is seen of them
document.addEventListener("pointerdown", (e) => {
  const btn = e.button === 0 ? rowButton(e.target) : null;
  pressOn = btn && { btn, box: btn.getBoundingClientRect(), x: e.clientX, y: e.clientY };
  stood = !btn && e.pointerType === "touch" ? new Map([...panes].flatMap((p) => [...p.$("messages").querySelectorAll("button")]).map((x) => [x, x.getBoundingClientRect()])) : null;
}, { capture: true, passive: true });
document.addEventListener("pointercancel", () => { pressOn = stood = null; }, { capture: true, passive: true }); // no click comes of it
document.addEventListener("wheel", () => { pressOn = null; }, { capture: true, passive: true }); // they moved it themselves
document.addEventListener("click", (e) => {
  if (!e.isTrusted) return;
  const was = pressOn, had = stood; pressOn = stood = null;
  const into = e.detail && rowButton(e.target), drop = () => { if (into) { e.preventDefault(); e.stopImmediatePropagation(); } };
  if (had && into) {
    const a = had.get(into), b = into.getBoundingClientRect();
    if (!a || Math.abs(a.left - b.left) > 1 || Math.abs(a.top - b.top) > 1) drop();
    return;
  }
  if (!was || !e.detail || was.btn.contains(e.target) || document.querySelector(MODAL)) return; // no detail: with a key
  const { btn, box, x, y } = was, now = btn.getBoundingClientRect(), { clientX, clientY } = e;
  if (!now.width) { if (into && whichButton(into) !== whichButton(btn)) drop(); return; } // out of sight, or drawn anew
  if (now.left === box.left && now.top === box.top) return; // where it stood: they let go beside it
  const within = (x, y) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
  if (!within(clientX, clientY) && (within(x, y) || Math.hypot(clientX - x, clientY - y) > 10)) return drop();
  e.preventDefault(); e.stopImmediatePropagation();
  btn.click();
}, true);
// Zoomed in, a finger moves the page over the messages too (style.css).
globalThis.visualViewport?.addEventListener?.("resize", () => document.body.classList.toggle("zoomed", visualViewport.scale > 1.01));
window.addEventListener("resize", () => { if (emojiFor) closeEmoji(); closeMsgMenu(); closeChannelMenu(); placeAccountMenu(); placeWsMenu(); for (const p of panes) renderAtBtn(p); });
document.addEventListener("pointerdown", (e) => { if (!e.target.closest?.("#channel-menu, .channel-more")) closeChannelMenu(); });
$("channel-menu").addEventListener("keydown", channelMenuKey);
$("sidebar").addEventListener("scroll", () => closeChannelMenu(), { capture: true, passive: true }); // the lists in it scroll, and "scroll" doesn't bubble
$("delete-form").addEventListener("submit", deleteChannel);
$("delete-name").addEventListener("input", renderDelete);
// Enter held down on the copy button goes on in the box: it must not delete.
$("delete-name").addEventListener("keydown", (e) => { if (e.repeat && e.key === "Enter") e.preventDefault(); });
$("delete-no").addEventListener("click", () => closeSheet("delete-sheet"));
$("delete-instead").addEventListener("click", () => { const { c } = deleting; closeSheet("delete-sheet"); archiveChannel(c); });
$("delete-sheet").addEventListener("close", () => { deleting = null; });
$("new-channel").addEventListener("submit", newChannel);
$("new-channel-kind").addEventListener("change", () => { $("new-channel-msg").textContent = ""; newKind(); });
$("new-kind-locked").addEventListener("click", pressLock);
$("pair-lookup").addEventListener("submit", pairLookup);
$("pair-approve").addEventListener("click", pairApprove);
$("pair-cancel").addEventListener("click", pairCancel);
$("add-hosted-echo").addEventListener("click", addHostedEcho);
$("connect-form").addEventListener("submit", createConnect);
$("connect-again").addEventListener("click", connectAgain);
$("connect-done").addEventListener("click", () => { if ($("connect-again").hidden) connectDone(); else closeSheet("add-sheet"); });
$("connect-other").addEventListener("click", forgetConnect);
$("connect-cancel").addEventListener("click", () => { const a = S.agents.find((x) => x.handle === S.connect?.handle); if (a) deleteBot(a); });
$("add-sheet").addEventListener("close", () => { if (S.connect?.online) forgetConnect(); });
for (const id of ["channel-gear", "channel-sub"]) $(id).addEventListener("click", () => openRoom());
$("channel-back").addEventListener("click", backInRoom);
$("channel-sheet").addEventListener("cancel", (e) => { if (e.target === e.currentTarget && narrow.matches && UNDER[room.page]) { e.preventDefault(); backInRoom(); } });
$("channel-sheet").addEventListener("close", keepSteps);
if (history.state?.room) { const { room: _, ...rest } = history.state; history.replaceState(rest, ""); } // loaded again with the settings open
window.addEventListener("popstate", roomPopped);
for (const id of SETS) $(`${id}-open`).addEventListener("click", () => openSet(id));
$("set-back").addEventListener("click", backToSets);
// On a phone Esc and the back button go one step, as the arrow does.
$("settings-sheet").addEventListener("cancel", (e) => { if (e.target === e.currentTarget && narrow.matches && e.currentTarget.classList.contains("in")) { e.preventDefault(); backToSets(); } });
$("ws-name").addEventListener("click", () => { if (wsMenu.open) closeWsMenu(true); else openWsMenu(); });
$("ws-menu").addEventListener("keydown", (e) => menuKey(e, closeWsMenu));
$("ws-new").addEventListener("submit", createWs);
$("settings-sheet").addEventListener("close", () => { S.ws = S.newLink = S.planKeep = null; $("plan-body").replaceChildren(); toRename = false; $("ws-body").replaceChildren(); $("people-body").replaceChildren(); }); // a link that was made is shown once
for (const id of ["kind", "person", "from", "to"]) $(`audit-${id}`).addEventListener("change", () => { countAuditFilters(); loadAudit(); });
// Before the box opens or closes: only a press is the person's own choice.
$("audit-filter-box").querySelector("summary").addEventListener("click", () => { auditFiltersOpen = !$("audit-filter-box").open; });
$("audit-more").addEventListener("click", () => loadAudit(true));
for (const id of ["channels", "bots"]) $(`${id}-fold`).addEventListener("click", () => toggleFold(id));
$("new-open").addEventListener("click", openNewChannel);
$("guide-open").addEventListener("click", () => { closeSheet("settings-sheet"); closeMenu(); leaveWork(); if (isArchived()) openChannel(homeChannel().id).catch(console.error); openGuide(); });
$("add-open").addEventListener("click", openAdd);
$("set-open").addEventListener("click", () => openSet());
$("me").addEventListener("click", () => { if (accountOpen()) closeAccountMenu(true); else openAccountMenu(); });
$("account-menu").addEventListener("keydown", accountMenuKey);
$("settings-sheet").addEventListener("click", (e) => { if (e.target.closest(".to-account")) toAccountMenu(); else if (e.target.closest(".to-spaces")) toWsMenu(); });
$("account-set-name").addEventListener("click", () => { closeAccountMenu(true); openSet("me"); $("me-input").focus(); });
// The press that closes it goes on to take the focus away, unless it is on something that takes it. A press that turns into a scroll has no "mouseup".
let pressedOutside = null; // the button of the menu that was open
document.addEventListener("pointerdown", (e) => {
  const out = (nodes) => !e.target.closest?.(`${nodes}, #scrim`);
  pressedOutside = accountOpen() && out("#account-menu, #me") ? "me" : wsMenu.open && out("#ws-menu, #ws-name") ? "ws-name" : null;
  if (pressedOutside) { closeAccountMenu(true); closeWsMenu(true); }
});
document.addEventListener("mouseup", () => {
  if (pressedOutside && document.activeElement === document.body) $(pressedOutside).focus({ preventScroll: true });
  pressedOutside = null;
});
$("me-form").addEventListener("submit", saveMe);
$("add-back").addEventListener("click", () => showAdd("pick"));
for (const v of ["code", "mcp", "pair"]) $(`pick-${v}`).addEventListener("click", () => showAdd(v));
$("way-other").addEventListener("click", () => showWay($("way-cmd").hidden ? "cmd" : "prompt"));
showWay("prompt");
// Every sheet closes with its ✕, by pressing beside it, and with Esc or the phone's back button.
for (const d of document.querySelectorAll("dialog.sheet")) {
  for (const x of d.querySelectorAll(".sheet-close")) x.addEventListener("click", () => closeSheet(d.id));
  d.addEventListener("click", (e) => { if (e.target === d) closeSheet(d.id); });
}
$("bot-sheet").addEventListener("close", () => {
  // This comes a moment after it closed: where the keyboard has gone since, it stays.
  if (!$("bot-sheet").contains(document.activeElement) && ![document.body, $("channel-sheet")].includes(document.activeElement)) { S.botId = null; return; }
  // The list of members may have been drawn anew under it.
  if ($("channel-sheet").open) ([...$("channel-bots").querySelectorAll("button[data-row]")].find((x) => x.dataset.row === S.botId) ?? $("channel-heading")).focus({ preventScroll: true });
  // So may its row in the list at the side, which the browser then no longer finds to go back to.
  else $("bots").querySelector(`[data-id="${S.botId}"] button`)?.focus({ preventScroll: true });
  S.botId = null;
});
for (const x of BOT_TABS) $(`bot-tab-${x}`).addEventListener("click", () => showBotTab(x));
$("bot-tabs").addEventListener("keydown", botTabKey);
$("ask").addEventListener("close", () => { if (!$("ask").open) ask.answer?.(false); }); // it comes a moment later: a next question may be open by then
$("ask-yes").addEventListener("click", () => ask.answer?.(true));
$("ask-no").addEventListener("click", () => ask.answer?.(false));
$("search-open").addEventListener("click", openSearch);
$("search-form").addEventListener("submit", (e) => e.preventDefault());
$("search-text").addEventListener("input", searchSoon);
$("search-all").addEventListener("click", () => setScope(false));
$("search-here").addEventListener("click", () => setScope(true));
$("search-clear").addEventListener("click", () => { emptySearch(); $("search-text").focus(); });
$("search-close").addEventListener("click", () => closeSheet("search-sheet"));
$("search-sheet").addEventListener("click", (e) => { if (e.target === $("search-sheet")) closeSheet("search-sheet"); });
$("search-sheet").addEventListener("close", caretBack);
$("search-sheet").addEventListener("keydown", searchKey);
// Pressing something here leaves the cursor in the box, and a phone's keyboard as it was.
$("search-sheet").addEventListener("mousedown", (e) => { if (e.target.closest("button, .hit")) e.preventDefault(); });
document.addEventListener("keydown", searchShortcut);
$("search-shortcut").textContent = mac ? "⌘K" : "Ctrl K";
$("search-open").setAttribute("aria-keyshortcuts", mac ? "Meta+K" : "Control+K");
const sizeOf = (box) => `${box.offsetWidth}/${box.offsetHeight}`;
function scrolled(pane = S) {
  const box = pane.$("messages");
  // Not only by wheel, finger or key: a screen reader scrolls as well.
  if (pane.unread.on && pane.size === sizeOf(box) && Math.abs(box.scrollTop - pane.endTop) > 1) pane.unread.on = false;
  if (pane.size && pane.size !== sizeOf(box)) return; // the browser, fitting the text to another width: not someone reading
  pane.atEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 4 || (pane.atEnd && box.scrollTop >= pane.endTop - 1);
  pane.endTop = box.scrollTop;
  pane.stick = pane.atEnd || nearBottom(pane);
  pane.$("to-latest").hidden = !pane.at && fromEnd(pane) < 400;
  noteSeen(pane);
}
// Everything that listens to the parts of one list and its box, until closePane().
function wire(pane) {
  const on = (id, type, f, how) => pane.$(id).addEventListener(type, f, { ...how, signal: pane.gone?.signal });
  on("composer", "submit", (e) => send(e, pane));
  on("paste-btn", "click", () => pasteFiles(pane));
  on("attach-input", "click", () => { picking = pane; });
  on("attach-input", "cancel", () => { picking = null; });
  on("attach-input", "change", (e) => { picking = null; addFiles([...e.target.files], !touch, undefined, pane); e.target.value = ""; });
  // A finger has no drag, and focusing the box would bring up its keyboard.
  pane.$("paste-btn").hidden = !(touch && navigator.clipboard?.read);
  if (touch) { pane.$("attach-btn").setAttribute("data-i18n-title", "attach.title.touch"); pane.$("attach-btn").title = t("attach.title.touch"); }
  on("body", "input", () => bodyChanged(pane));
  on("body", "keydown", (e) => {
    if (e.isComposing || e.keyCode === 229) return; // the input method's own key; 229 is how Safari says so
    if (pickerKey(e, pane)) e.preventDefault();
    else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (!e.repeat) pane.$("composer").requestSubmit(); }
  });
  on("body", "compositionend", () => bodyChanged(pane));
  on("body", "click", () => renderPicker(pane));
  on("body", "keyup", (e) => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) renderPicker(pane); });
  on("body", "blur", () => closePicker(pane));
  on("at-btn", "click", () => pressAt(pane));
  for (const id of ["mention-list", "at-btn"]) on(id, "mousedown", (e) => e.preventDefault()); // the box keeps the focus, and a phone its keyboard
  on("messages", "scroll", () => { if (emojiFor && emojiIn === pane) closeEmoji(); if (msgMenuIn === pane) closeMsgMenu(); }, { passive: true });
  on("messages", "click", (e) => { const btn = e.pointerType === "touch" && e.target.closest(".reply-btn, .share-btn, .react-btn, .more-btn"); if (btn && unseen && !btn.contains(downOn)) e.stopPropagation(); }, { capture: true });
  on("messages", "touchstart", (e) => swipeStart(e, pane), { passive: true });
  on("messages", "click", (e) => { if (Date.now() - pane.swiped < 400) { e.preventDefault(); e.stopPropagation(); } }, { capture: true });
  on("messages", "click", pressMessage);
  for (const id of ["to-latest", "old-latest"]) on(id, "click", () => toLatest(pane));
  on("messages", "scroll", () => { oneDay(pane); showDay(pane); scrolled(pane); });
  // What someone opens grows below the fold: they read it, so it is no late picture to go down with.
  on("messages", "click", (e) => {
    const line = e.target.closest("summary, .eyes-open"); if (!line) return;
    pane.atEnd = false;
    if (line.matches(".eyes-open")) return line.closest(".msg").querySelector(".eyes-all").scrollIntoView?.({ block: "nearest" }); // open by now, or without a place
    // Under the last message it would open out of sight. The click comes before it opens.
    if (line.closest(".chain")) setTimeout(() => { if (line.isConnected && line.parentNode.open) line.parentNode.scrollIntoView?.({ block: "nearest" }); });
  });
  if (!globalThis.ResizeObserver) return;
  pane.grown = new ResizeObserver(() => {
    const li = pane.held && pane.$("messages").querySelector(".found"); // first: it can be so near the end that both hold
    if (li) toMiddle(li, pane);
    else if (!toUnread(pane) && pane.atEnd) toBottom(undefined, pane);
    oneDay(pane);
  });
  pane.sized = new ResizeObserver(() => { pane.size = sizeOf(pane.$("messages")); if (toUnread(pane)) return; if (pane.stick) toBottom(pane.opening, pane); else scrolled(pane); });
  pane.sized.observe(pane.$("messages"), { box: "border-box" });
}
wire(S);
// A second list with its box, in `root`: what has an id in index.html has it there as data-part. gone: ends what it
// listens to; the first one is never closed.
function addPane(root) {
  stirred++;
  const pane = { ...newPane(), gone: new AbortController(), root, ids: "second-", $: (id) => root.querySelector(`[data-part="${id}"]`) };
  panes.add(pane);
  wire(pane);
  return pane;
}
// What was typed in it is kept as a draft. Nothing listens, watches or waits for it any more.
// next: another thread comes in its place.
function closePane(pane, next = false) {
  stirred++;
  keepDraft(pane); hideDay(pane);
  // Nothing keeps hold of it either: what was typed may be secret.
  if (emojiIn === pane) { closeEmoji(); emojiIn = S; }
  if (msgMenuIn === pane) { closeMsgMenu(); msgMenuIn = S; }
  if (removedIn === pane) removedIn = S;
  if (picking === pane) picking = null;
  if (swipe?.pane === pane) stopSwipe();
  if (opened?.pane === pane) shutViewer();
  pane.gone.abort(); pane.grown?.disconnect(); pane.sized?.disconnect(); startWait(0, pane);
  panes.delete(pane); sweepThumbs();
  pane.channelId = pane.found = null; // for what is still on its way to it
  pane.media.clear(); pane.root.remove();
  if (!pane.thread || next) return;
  keepPlace(() => { $("thread").hidden = true; syncLayout(); });
  stepOutOfThread();
  S.push?.looks();
}
function closePanes() { for (const pane of panes) if (pane !== S) closePane(pane); }
for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) { document.addEventListener(type, acted, { passive: true, capture: true }); document.addEventListener(type, steers, { passive: true, capture: true }); }
for (const type of ["pointerup", "pointermove"]) document.addEventListener(type, letGo, { passive: true, capture: true });
document.addEventListener("visibilitychange", () => { for (const p of panes) noteSeen(p); });
document.addEventListener("visibilitychange", () => { for (const p of panes) if (p.foundAt) p.foundAt = Date.now(); }); // not seen while the page was hidden
// Another window or a turned phone: once it stays as it is, not at every step on the way.
let still = 0;
window.addEventListener("resize", () => {
  for (const p of panes) p.opening = false;
  clearTimeout(still); still = setTimeout(() => { for (const p of panes) if (p.atEnd && !p.held) toBottom(true, p); }, 250);
});
for (const [btn, box, what] of [["connect-copy", "connect-cmd", "command"], ["connect-copy-prompt", "connect-prompt", "prompt"], ["mcp-copy", "mcp-url", "url"], ["mcp-schedule-copy", "mcp-schedule-text", "prompt"], ["connect-schedule-copy", "connect-schedule-text", "prompt"]]) {
  $(btn).addEventListener("click", () => copyText($(box).textContent, what, $(btn)));
  $(box).addEventListener("click", () => copyText($(box).textContent, what, $(btn)));
}
$("connect-run").addEventListener("change", showConnect); $("connect-run").addEventListener("change", showRun);
$("connect-name").addEventListener("input", () => { if (!$("connect-handle").dataset.touched) $("connect-handle").value = slug($("connect-name").value); renderConnectPreview(); });
$("connect-handle").addEventListener("input", () => { $("connect-handle").dataset.touched = "1"; renderConnectPreview(); });
$("mcp-url").textContent = MCP_URL;
say($("mcp-schedule-text"), () => schedulePrompt());
loadLatestVersion();

// ---------------------------------------------------------------------------
// layout: the left side, the conversation, and a file on the right
// ---------------------------------------------------------------------------
// The left side is a column that can be put away, or a drawer over the page
// where there is no room for it: on a phone, and on a smaller screen while a
// file is open beside the conversation.
const media = (query, without) => globalThis.matchMedia?.(query) ?? { matches: without };
const narrow = media("(max-width: 760px)", false);
narrow.addEventListener?.("change", () => { if ($("channel-sheet").open) renderRoom(channelById()); }); // its pages are one there
const beside = media("(min-width: 960px)", false); // the conversation and a file, 480 px each
const roomy = media("(min-width: 1240px)", true); // and the left side as well
const SIDE = "botdle.side"; // "off" when it was put away, on this device
const layout = { drawer: false, side: true }; // is the drawer open; is the column there
try { layout.side = localStorage.getItem(SIDE) !== "off"; } catch { /* storage may be blocked */ }
const MODAL = "dialog[open]:not(.beside)"; // what has to be answered or closed first
const isBeside = () => $("viewer").open && $("viewer").classList.contains("beside");
const threadBeside = () => !$("thread").hidden && beside.matches, threadOver = () => !$("thread").hidden && !beside.matches; // over the whole page
const isDrawer = () => narrow.matches || ((isBeside() || threadBeside()) && !roomy.matches);

function syncLayout() {
  const drawer = isDrawer();
  if (!drawer) layout.drawer = false;
  if (drawer ? !layout.drawer : !layout.side) { closeAccountMenu(); closeWsMenu(); } // their button is out of sight
  document.body.classList.toggle("side-drawer", drawer);
  document.body.classList.toggle("menu-open", layout.drawer);
  document.body.classList.toggle("side-off", !drawer && !layout.side);
  const over = threadOver();
  $("viewer").inert = $("thread").inert = layout.drawer; // they are under it
  $("channel").inert = layout.drawer || over; $("sidebar").inert = over;
  $("thread-close").querySelector(".i").className = over ? "i i-back" : "i i-x";
  $("menu").hidden = !S.session || !S.workspace || (!drawer && layout.side);
  $("menu").setAttribute("aria-expanded", String(layout.drawer));
  $("menu").querySelector(".i").className = drawer ? "i i-menu" : "i i-side";
  $("menu-close").querySelector(".i").className = drawer ? "i i-x" : "i i-side";
}
function setMenu(open) {
  if (isDrawer()) layout.drawer = open;
  else {
    layout.side = open;
    try { if (open) localStorage.removeItem(SIDE); else localStorage.setItem(SIDE, "off"); } catch { /* kept until the page closes */ }
  }
  keepPlace(syncLayout);
  $(open ? "menu-close" : "menu").focus({ preventScroll: true }); // the button that was pressed is gone
}
// After going somewhere from the drawer. The column stays.
function closeMenu() {
  if (!layout.drawer) return;
  const inside = $("sidebar").contains(document.activeElement);
  layout.drawer = false;
  syncLayout();
  if (inside) $("menu").focus({ preventScroll: true });
}
// The conversation gets wider or narrower: what is being read stays in place.
function keepPlace(change) {
  const top = (li) => li.getBoundingClientRect().top;
  const were = [...panes].map((pane) => {
    const box = pane.$("messages"), view = box.getBoundingClientRect();
    const seen = (li) => li.getBoundingClientRect().bottom > view.top && top(li) < view.bottom;
    const pressed = [...box.children].find((li) => li.contains(document.activeElement));
    const li = pane.stick ? null : pressed && seen(pressed) ? pressed : [...box.children].find((x) => !x.matches(".day") && seen(x));
    return { pane, box, li, before: li && top(li), width: box.clientWidth };
  });
  change();
  for (const { pane, box, li, before, width } of were) {
    if (box.clientWidth === width) continue;
    if (pane.stick) toBottom(undefined, pane); else if (li) scrollOn(box, top(li) - before);
  }
}
// Puts the open file on the right, or over everything when it doesn't fit there
// or that was asked for.
function placeViewer() {
  const v = $("viewer"), side = beside.matches && !opened.full && $("thread").hidden;
  if (!v.open || isBeside() !== side) {
    keepPlace(() => {
      layout.drawer = false;
      // An open dialog can't change from one to the other. By the time its
      // close event comes it is open again, so closeViewer leaves it alone.
      if (v.open) v.close();
      v.classList.toggle("beside", side);
      if (side) v.show(); else v.showModal();
      syncLayout();
    });
  }
  v.classList.toggle("photo", opened.photo);
  v.classList.toggle("dark", opened.photo && !side);
  $("viewer-close").querySelector(".i").className = opened.photo || side ? "i i-x" : "i i-back";
  const full = $("viewer-full"), label = side ? "viewer.full" : "viewer.side";
  full.hidden = !beside.matches || !$("thread").hidden;
  full.querySelector(".i").className = side ? "i i-full" : "i i-right";
  for (const [data, attr] of [["data-i18n-label", "aria-label"], ["data-i18n-title", "title"]]) {
    full.setAttribute(data, label); full.setAttribute(attr, t(label));
  }
}
// A dialog over everything closes with Esc by itself; these two don't. In the
// conversation Esc is left alone, so that writing beside a file doesn't lose it.
function escapeKey(e) {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || document.querySelector(MODAL)) return;
  if (accountOpen()) { if (!listOpen(e.target)) { e.preventDefault(); closeAccountMenu(true); } }
  else if (wsMenu.open) { e.preventDefault(); closeWsMenu(true); }
  else if (layout.drawer) setMenu(false);
  else if (isBeside() && !$("channel").contains(document.activeElement)) shutViewer();
  else if (!$("thread").hidden && !$("channel").contains(document.activeElement)) closeThread();
}
$("menu").addEventListener("click", () => setMenu(true));
$("menu-close").addEventListener("click", () => setMenu(false));
$("scrim").addEventListener("click", () => { if (accountOpen()) closeAccountMenu(true); else if (wsMenu.open) closeWsMenu(true); else setMenu(false); }); // one thing at a time
document.addEventListener("keydown", escapeKey);
for (const m of [narrow, beside, roomy]) m.addEventListener?.("change", () => { if ($("viewer").open) placeViewer(); syncLayout(); });
narrow.addEventListener?.("change", () => { if (S.channelId) renderLists(); });

setInterval(tick, 5000);
// Phones pause background tabs and may drop the live connection while you are
// in another app (say, pasting the connect sentence to an agent). Catch up and
// reconnect as soon as the page is visible again.
let hiddenSince = 0;
function catchUp(reconnect) {
  if (!S.session || !S.workspace || document.hidden) return;
  stillSignedIn(60000);
  refreshSoon(true);
  loadPlan();
  if (reconnect && S.channelId) subscribe();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { hiddenSince = Date.now(); leftWorkspace(); return; } // also as the page is left
  greetNew(); renderGuide(); // a bot may have connected or answered meanwhile
  catchUp(Date.now() - hiddenSince > 5000);
});
window.addEventListener("focus", () => catchUp(false));
window.addEventListener("online", () => catchUp(true));

// Another language was picked: i18n.js words the page itself again, this the
// parts drawn from data. What was typed, picked and opened stays.
onLang(() => {
  if (S.workspace && S.session) renderAll();
  for (const p of panes) { renderFiles(p); renderReplyTo(p); }
  if (S.session && $("search-sheet").open) { renderJumps(); renderHits(); }
  if (S.ws) renderWs();
  if (S.session && setOpen("audit")) { renderAuditFilters(); $("audit-list").replaceChildren(...audit.rows.map(auditRow)); }
  renderConnectPreview();
  showConnect();
  S.secret?.redraw(); newKind();
  devices?.draw(); passkeys?.draw();
  if (deleting) renderDelete();
});

$("loading").classList.add("ahead"); // see style.css
let booted = false, reloading = false;
sb.auth.onAuthStateChange((event, session) => {
  const last = S.session?.user.id ?? lastUser();
  // It ended while the page was open, or was over when it opened. Still kept: it could only not be checked, as without a network.
  if (!session && (S.session || (!booted && hadLogin && !signingIn && !hasLogin()))) noteOut();
  if (session) reloading = false; // someone is in before that, or the page stayed
  else if (reloading) return; // said twice, as when two requests were refused: what is kept is for the page that comes
  if (last && last !== session?.user.id && startOver()) { reloading = true; return; }
  if (session) lastUser(session.user.id);
  if (session && (!booted || event === "SIGNED_IN") && S.session?.user?.id !== session.user.id) {
    if (!booted && !signingIn) setTimeout(() => stillSignedIn()); // one that was kept, not made just now
    booted = true;
    signedIn(session).catch((e) => toast(t("load.failed", { why: friendly(e) }), 8000));
  } else if (session) {
    S.session = session; // token refresh
    if (tipOver(session.user)) $("passkey-tip").hidden = true; // answered in another tab
    if (S.secret && ["USER_UPDATED", "TOKEN_REFRESHED"].includes(event)) { S.secret.keptNow(session.user); renderLocked(); } // others tell it as it was when this session was kept
  } else {
    const first = !booted;
    booted = true; signedOut(); sayOut();
    // The link from the mail did not get them in: say why, instead of a sign-in page like any other.
    if (first && signingIn) sb.auth.initialize().then(({ error }) => {
      if (!error || S.session) return;
      $("login-msg").className = "error";
      const again = error.name === "AuthRetryableFetchError"; // the link was not looked at: it still works when the page is loaded again
      say($("login-msg"), () => t(again ? "load.failed" : "login.error", { why: friendly(error) }));
      seeWhy();
    });
  }
});
