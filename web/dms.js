// Direct messages: the list of them on the left side, starting one, the card behind a name, and how far each is read.
// A direct message is a channel that the server keeps out of the list of channels; my_dms() says which there are. app.js
// shows its messages as those of any channel, and asks channel() here for what stands in for the channel's row.
// Until the server says that they are on in this workspace, none of this is there to see: no heading, no button, no name
// that can be pressed.
import { el } from "./el.js";
import { t, lang } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const NO_FUNCTION = ["PGRST202", "42883"]; // a database from before direct messages
const icon = (name) => el("span", { class: `i i-${name}`, "aria-hidden": "true" });
const first = (name) => [...name ?? ""][0]?.toUpperCase();

// page: what this needs of app.js.
//   me(), workspace(): ids. person(id): the member, or undefined. people(): all members. open(): the id of the open channel;
//   seen(): it is in sight, at its end. push(): the notifications, or null. role(role): its name.
//   show(id): opens a conversation. home(): opens the usual channel, false where there is none. draw(): draws the page if
//   something changed. again(): reads everything again. fold(id, count, text): as showFold. rows(ul, lis): as putRows.
//   fit(): shares the height of the side bar. place(box, button), keys(e, close): of a menu. closeMenus(), closeDrawer().
//   closeAll(): every window. write(): puts the keyboard in the message box. look(): notes what is in sight as seen.
//   covered(): the list of work lies over the conversation.
//   sb, toast, friendly, openSheet, closeSheet.
export function directMessages(page) {
  const { sb, toast, friendly } = page;
  const NONE = () => ({ on: false, most: 0, list: [] });
  let now = NONE(), missing = false, run = 0, sub = null, timer = null, busy = false, again = false, telling = false, starting = null;
  const told = new Map(); // id of a conversation -> how far the server was told that it is read

  // ---- what there is ----
  const row = (id) => now.list.find((x) => x.channel_id === id);
  const nameIn = (p) => page.person(p.user_id)?.display_name ?? p.name ?? t(p.user_id ? "member" : "dm.former");
  const here = (p) => !!p.user_id && !p.left;
  const title = (x) => x.people.map(nameIn).join(t("list.comma"));
  const gone = (x) => !x.can_post; // nobody is left to write to
  // In place of the channel's row. archived_at: nothing new can be written, as in an archived channel.
  const channel = (id) => { const x = row(id); return x && { id, name: title(x), dm: x, archived_at: gone(x) ? x.at : null, paused_at: null }; };
  const muted = (id) => !!page.push()?.isMuted(id);
  const unread = (x) => x.channel_id === page.open() && page.seen() ? 0 : x.unread;
  const many = (n) => n > 99 ? "99+" : String(n);
  const face = (x) => x.group ? el("span", { class: "person pair", "aria-hidden": "true" }, x.people.slice(0, 2).map((p) => el("span", {}, first(nameIn(p)))))
    : el("span", { class: "person", "aria-hidden": "true" }, first(nameIn(x.people[0])) ?? t("member.letter"));
  const shown = () => now.on && (now.list.length > 0 || others().length > 0);
  const others = () => page.people().filter((p) => p.user_id !== page.me());

  // The answer for this workspace, or what there was when it can't be read. put() takes it once the page is ready for it.
  async function read(workspace) {
    if (missing) return NONE();
    const mine = ++run, { data, error } = await sb.rpc("my_dms", { p_workspace_id: workspace }).then((r) => r, (e) => ({ error: e }));
    if (mine !== run) return null; // a later one has it
    if (error) {
      if (NO_FUNCTION.includes(error.code)) { missing = true; return NONE(); }
      console.warn("dms:", error.code ?? error.message);
      return null;
    }
    return data?.enabled ? { on: true, most: data.max_people, list: data.dms } : NONE();
  }
  function put(got) {
    if (!got) return;
    const was = now.on && new Map(now.list.map((x) => [x.channel_id, x.unread]));
    now = got;
    if (was && now.list.some((x) => x.unread > (was.get(x.channel_id) ?? 0) && !muted(x.channel_id))) page.push()?.offer();
    if (now.on) hear(); else deaf();
  }
  function soon() { timer ??= setTimeout(reread, 150); }
  async function reread() {
    timer = null;
    if (!page.workspace()) return;
    if (busy) { again = true; return; }
    busy = true;
    const ws = page.workspace(), got = await read(ws);
    busy = false;
    if (page.workspace() === ws) {
      const open = page.open(), had = !!row(open);
      put(got);
      if (had && !row(open)) page.again(); // it finds another channel to show
      page.draw(); page.look();
    }
    if (again) { again = false; soon(); }
  }
  // Each message changes this person's own row of the conversation. On its own connection: a server without this table would
  // refuse all that is asked for together with it. When it goes down, the next read of everything starts another.
  function hear() {
    if (sub) return;
    const ws = page.workspace(), it = sub = sb.channel(`botdle-dms-${ws}-${crypto.randomUUID()}`);
    const down = (why) => { if (sub !== it) return; sub = null; console.warn("realtime, dms:", why); sb.removeChannel(it); };
    it.on("postgres_changes", { event: "*", schema: "public", table: "dm_members", filter: `user_id=eq.${page.me()}` }, ({ new: x }) => { if (!x?.workspace_id || x.workspace_id === ws) soon(); })
      .on("system", {}, ({ extension, status, message }) => { if (extension === "postgres_changes" && sub === it) { if (status === "error") down(message); else soon(); } });
    Promise.resolve().then(() => sb.realtime.setAuth()).catch((e) => console.warn("realtime:", e)).then(() => {
      if (sub === it) it.subscribe((status) => { if (status !== "SUBSCRIBED") down(status); });
    });
  }
  function deaf() { const it = sub; sub = null; if (it) sb.removeChannel(it); }

  // ---- how far it is read ----
  // One at a time, and only forward; a failure is said again with the next look.
  async function saw(id, message) {
    const x = row(id);
    if (!x || telling || message.created_at <= (told.get(id) ?? "") || !x.unread) return;
    telling = true;
    const { error } = await sb.rpc("dm_seen", { p_channel_id: id, p_message_id: message.id }).then((r) => r, (e) => ({ error: e }));
    telling = false;
    if (error) return void console.warn("dms:", error.code ?? error.message);
    told.set(id, message.created_at);
    soon();
  }

  // ---- the list on the left side ----
  function draw() {
    const ul = $("dms"), on = shown();
    for (const id of ["dms-head", "dms-rows"]) $(id).hidden = !on;
    $("side-scroll").classList.toggle("three", on);
    $("sidebar").setAttribute("data-i18n-label", on ? "side.label.dm" : "side.label"); $("sidebar").setAttribute("aria-label", t(on ? "side.label.dm" : "side.label"));
    if (!on) { ul.replaceChildren(); closeMenu(); closeCard(); if ($("dm-sheet").open) page.closeSheet("dm-sheet"); return; }
    const at = ul.contains(document.activeElement) && document.activeElement, back = at && [at.closest("li").dataset.id, at.className];
    const list = now.list.filter((x) => !x.hidden || x.channel_id === page.open()), waiting = list.reduce((n, x) => n + unread(x), 0);
    const folded = page.fold("dms", waiting ? t("dm.unread", { n: many(waiting) }) : list.length);
    page.rows(ul, list.length || folded ? list.filter((x) => !folded || x.channel_id === page.open()).map(line) : [el("li", { class: "side-note", "data-id": "none" }, t("dm.none"))]);
    if (back && !ul.contains(document.activeElement)) [...ul.querySelectorAll("button")].find((b) => b.closest("li").dataset.id === back[0] && b.className === back[1])?.focus({ preventScroll: true });
    if (menu.id) { if (!row(menu.id) || !menu.button()) closeMenu(true); else drawMenu(); }
    if ($("dm-sheet").open) drawPeople();
  }
  function line(x) {
    const id = x.channel_id, on = id === page.open() && !page.covered(), n = unread(x), quiet = muted(id), name = title(x);
    return el("li", { class: [on && "active", n && "news", (quiet || gone(x)) && "quiet"].filter(Boolean).join(" "), "data-id": id, onclick: () => { page.closeDrawer(); show(id); } },
      el("button", { type: "button", "aria-current": on && "true" }, face(x), el("span", { class: "cname" }, name), gone(x) && el("span", { class: "dm-left" }, t("dm.left")),
        quiet && el("span", { class: "i i-bell-off", role: "img", "aria-label": t("dm.muted") }), n > 0 && el("span", { class: "dm-count" }, many(n), el("span", { class: "sr" }, ` ${t("dm.count")}`))),
      el("button", { type: "button", class: "channel-more", "aria-haspopup": "menu", "aria-expanded": String(menu.id === id && menu.inList), "aria-label": t("dm.more", { name }), title: t("dm.more", { name }),
        onclick: (e) => { e.stopPropagation(); toggleMenu(id, true); } }, icon("more")));
  }
  const show = (id) => page.show(id).catch((e) => { console.error(e); toast(t("load.failed", { why: friendly(e) })); });

  // ---- the menu of a conversation: from its row, and from the top of it ----
  const moreOf = (id) => [...$("dms").children].find((li) => li.dataset.id === id)?.querySelector(".channel-more");
  const menu = { id: null, inList: false, drawn: "", from: null, button: () => menu.inList ? moreOf(menu.id) : menu.id === page.open() && !$("channel-gear").hidden ? menu.from : null };
  function toggleMenu(id, inList = false, from = $("channel-gear")) {
    const same = menu.id === id && menu.inList === inList && (inList || menu.from === from);
    page.closeMenus(); closeMenu(same); closeCard();
    if (same || !row(id)) return;
    Object.assign(menu, { id, inList, from, drawn: "" });
    drawMenu();
    $("dm-menu").querySelector("button")?.focus({ preventScroll: true });
  }
  function drawMenu() {
    const { id } = menu, box = $("dm-menu"), push = page.push(), off = muted(id), x = row(id);
    const drawn = JSON.stringify([lang, title(x), off, !!push]);
    if (drawn !== menu.drawn) {
      const on = box.contains(document.activeElement) && document.activeElement.dataset.do;
      const item = (what, go, words, more) => el("button", { type: "button", role: "menuitem", tabindex: "-1", "data-do": what, "aria-labelledby": `dm-menu-${what}`, "aria-describedby": `dm-menu-${what}-what`, onclick: () => { closeMenu(true); go(); } },
        el("b", { id: `dm-menu-${what}` }, words), el("small", { id: `dm-menu-${what}-what` }, more));
      menu.drawn = drawn;
      box.setAttribute("aria-label", t("dm.more", { name: title(x) }));
      box.replaceChildren(...[push && item("mute", () => push.mute(id, !off), t(off ? "dm.unmute" : "push.mute"), t("dm.mute.what")), item("hide", () => hide(id), t("dm.hide"), t("dm.hide.what"))].filter(Boolean));
      if (on) box.querySelector(`[data-do="${on}"]`)?.focus({ preventScroll: true });
    }
    box.hidden = false;
    page.place(box, menu.button());
  }
  function closeMenu(back = false) {
    if (!menu.id) return;
    const button = menu.button(), box = $("dm-menu");
    back &&= box.contains(document.activeElement);
    menu.id = null; box.hidden = true;
    button?.setAttribute("aria-expanded", "false");
    if (back) button?.focus({ preventScroll: true });
  }
  async function hide(id) {
    const { error } = await sb.rpc("dm_hide", { p_channel_id: id }).then((r) => r, (e) => ({ error: e }));
    if (error) return toast(t("save.failed", { why: friendly(error) }));
    const x = row(id);
    if (x) x.hidden = true;
    if (id === page.open()) await page.home()?.catch((e) => console.error(e));
    page.draw(); soon();
  }

  // ---- starting one ----
  // Every way in leads to the same conversation with someone: the database finds it, or makes it.
  async function start(user) {
    if (starting) return;
    starting = user; drawPeople();
    try {
      let id = now.list.find((x) => !x.group && !x.hidden && !gone(x) && x.people[0].user_id === user)?.channel_id;
      if (!id) {
        const ws = page.workspace(), { data, error } = await sb.rpc("dm_open", { p_workspace_id: ws, p_people: [user] });
        if (error) throw error;
        id = data.channel_id;
        put(await read(ws));
        if (page.workspace() !== ws) return;
        if (!row(id)) { page.again(); throw new Error("channel not found"); }
      }
      closeCard(); page.closeAll(); page.closeDrawer();
      const opening = show(id);
      page.write(); // while its messages are read
      await opening;
    } catch (e) { toast(t("dm.failed", { why: friendly(e) })); } finally { starting = null; drawPeople(); }
  }
  function openNew() {
    if (!shown()) return;
    page.closeMenus(); $("dm-find").value = "";
    page.openSheet("dm-sheet"); drawPeople();
    $("dm-find").focus();
  }
  function drawPeople() {
    if (!$("dm-sheet").open) return;
    const words = $("dm-find").value.trim().toLowerCase(), box = $("dm-people"), at = box.contains(document.activeElement) && document.activeElement.dataset.id;
    const all = others().map((p) => ({ id: p.user_id, name: p.display_name ?? t("member"), role: p.role })).sort((a, b) => a.name.localeCompare(b.name, lang));
    const found = all.filter((p) => p.name.toLowerCase().includes(words));
    box.replaceChildren(...found.map((p) => el("button", { type: "button", "data-id": p.id, "aria-disabled": starting ? "true" : null, onclick: () => start(p.id) },
      el("span", { class: "person", "aria-hidden": "true" }, first(p.name)), el("b", { class: "row-text" }, p.name), p.role !== "member" && el("span", { class: "pill" }, page.role(p.role)), icon("next"))));
    box.hidden = !found.length;
    const says = found.length ? "" : t(all.length ? "dm.find.none" : "dm.find.alone");
    if ($("dm-find-none").textContent !== says) $("dm-find-none").textContent = says;
    if (at) ([...box.children].find((b) => b.dataset.id === at) ?? $("dm-find")).focus({ preventScroll: true });
  }

  // ---- the card behind a name ----
  const card = { id: null, button: null };
  const reach = (id) => now.on && id !== page.me() && !!page.person(id); // someone who can be written to
  function openCard(id, button) {
    const same = card.id === id && card.button === button, p = page.person(id);
    page.closeMenus(); closeMenu(); closeCard(same);
    if (same || !p) return;
    Object.assign(card, { id, button });
    const box = $("dm-card"), name = p.display_name ?? t("member");
    box.replaceChildren(el("span", { class: "person", "aria-hidden": "true" }, first(name)), el("b", { id: "dm-card-name" }, name), el("span", { class: "muted small" }, page.role(p.role)),
      el("button", { type: "button", class: "primary wide", onclick: () => start(id) }, t("dm.write")));
    box.hidden = false;
    page.place(box, button);
    box.querySelector("button").focus({ preventScroll: true });
  }
  function closeCard(back = false) {
    if (!card.id) return;
    const { button } = card, box = $("dm-card");
    back &&= box.contains(document.activeElement);
    Object.assign(card, { id: null, button: null }); box.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (back) button.focus({ preventScroll: true });
  }
  // The name of who wrote a message: pressed, it shows their card. Not where it would only lead back to where one is.
  function who({ id: message, sender_user_id: id, channel_id }, name) {
    const x = row(channel_id);
    if (!reach(id) || (x && !x.group)) return null;
    return el("button", { type: "button", class: "name-btn dm-name", "aria-haspopup": "dialog", "aria-expanded": String(card.id === id && card.button.closest("li")?.dataset.id === message), title: t("dm.card", { name }), onclick: (e) => openCard(id, e.currentTarget) }, el("span", { class: "who" }, name));
  }
  const writeTo = (id, name) => reach(id) && el("button", { type: "button", class: "small-btn dm-write", "data-dm": id, "aria-label": t("dm.write.to", { name }), onclick: () => start(id) }, t("dm.write"));

  // ---- the conversation ----
  const sees = (x) => x.people.filter(here).length + 1;
  const sub_ = (x) => gone(x) ? t("dm.left.sub") : x.group ? t("dm.some", { n: sees(x) }) : t("dm.two");
  function empty(x) {
    const how = document.querySelector('#set-help .policies a[href*="privacy"]'); // once that page is online
    return el("li", { class: "empty dm-start" }, face(x), el("b", {}, x.group ? title(x) : t("dm.start", { name: title(x) })), !gone(x) && el("p", {}, x.group ? t("dm.start.some", { n: sees(x) }) : t("dm.start.two")),
      how && el("a", { href: how.href, target: "_blank", rel: "noopener" }, t("dm.how")));
  }

  $("dm-open").addEventListener("click", openNew);
  $("dm-find").addEventListener("input", drawPeople);
  $("dm-form").addEventListener("submit", (e) => { e.preventDefault(); const all = $("dm-people").children; if (all.length === 1) all[0].click(); }); // Enter, with one left
  $("dm-menu").addEventListener("keydown", (e) => page.keys(e, closeMenu));
  $("dm-card").addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); closeCard(true); } else if (e.key === "Tab") closeCard(true); });
  document.addEventListener("pointerdown", (e) => {
    if (menu.id && !e.target.closest?.("#dm-menu") && !menu.button()?.contains(e.target)) closeMenu();
    if (card.id && !e.target.closest?.("#dm-card") && !card.button.contains(e.target)) closeCard();
  });

  return {
    read, put, draw, channel, soon, saw, start, openNew, toggleMenu, who, writeTo, empty,
    sub: sub_, face, gone, title,
    on: () => now.on,
    sig: () => [now, now.list.map((x) => muted(x.channel_id))],
    // Who can read it, by id. Nobody else, whatever they run in the workspace.
    inside: (x) => new Set([page.me(), ...x.people.filter(here).map((p) => p.user_id)]),
    // Who wrote in it and has left: the name they had.
    nameOf(x, id) { const p = x.people.find((p) => p.user_id === id && !!id); return p ? nameIn(p) : t("dm.former"); },
    close() { closeMenu(); closeCard(); },
    clear() { deaf(); clearTimeout(timer); timer = null; run++; told.clear(); now = NONE(); missing = again = false; closeMenu(); closeCard(); $("dm-find").value = ""; $("dm-people").replaceChildren(); draw(); },
  };
}
