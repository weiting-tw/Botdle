// The faults that flows.mjs can put in the served page (BREAK=<name>), to show that a part notices them.
export const PARTS = ["mail", "channel", "drafts", "tabs", "menu", "switch", "threads", "phone", "bots", "rename", "password", "devices", "passkeys", "locked", "update", "limit", "pro", "dm"];
// name: the part that must notice, and what is replaced in which served file. Each `find` is there exactly once.
export const BREAKS = {
  "mail-language-lost": ["mail", "app.js", "?mail=${lang}", ""],
  "other-tab-too-soon": ["mail", "app.js", "S.session?.expires_at > Date.now() / 1000 ? S.session : null", "null"],
  "link-without-press": ["mail", "app.js", "\ntakeMailLink();\n", '\nif (takeMailLink()) setTimeout(() => $("login-link-go").click());\n'],
  "draft-not-kept": ["drafts", "app.js", "S.drafts.set(placeOf(pane), { body, people: pane.inBox.people, files, replyTo });", ";"],
  "tab-forgets": ["tabs", "app.js", "const KEEPERS = [() => sessionStorage, () => localStorage];", "const KEEPERS = [() => localStorage];"],
  "new-key-after-reload": ["tabs", "app.js", "      S.outbox.push(o);", "      o.key = crypto.randomUUID(); S.outbox.push(o);"],
  "sent-to-open-workspace": ["tabs", "app.js", "insert({ workspace_id: out.workspace_id,", "insert({ workspace_id: S.workspace.id,"],
  "draft-follows": ["drafts", "app.js", 'fillBox("", undefined, pane); pane.replyTo = null; pane.files = [];', ""],
  "draft-stored": ["drafts", "app.js", "S.drafts.set(placeOf(pane), { body, people: pane.inBox.people, files, replyTo });", '{ S.drafts.set(placeOf(pane), { body, people: pane.inBox.people, files, replyTo }); sessionStorage.setItem("botdle.draft", body); }'],
  // Signing out loads the page again, which hides what is only in memory: what stays on the device is what can be seen ...
  "signout-stores-draft": ["drafts", "app.js", "S.drafts.clear();", 'if (S.drafts.size) localStorage.setItem("botdle.left", $("body").value + JSON.stringify([...S.drafts])); S.drafts.clear();'],
  // ... and without that reload, what was not cleared.
  "signout-no-clear": ["drafts", "app.js", "S.drafts.clear();", "", 'renderFiles(); forgetRemoved(); fillBox("");', "renderFiles(); forgetRemoved();", "location.reload();\n    return true;", "return false;"],
  "tap-does-not-open": ["phone", "app.js", "onclick: () => { closeMenu(); chooseChannel(c.id)", "onclick: () => { closeMenu(); Promise.resolve()"],
  "drawer-stays": ["phone", "app.js", "onclick: () => { closeMenu(); chooseChannel(c.id)", "onclick: () => { chooseChannel(c.id)"],
  "file-not-attached": ["phone", "app.js", "? { attachments", "&& 0 ? { attachments"],
  "no-live": ["phone", "app.js", "S.realtime = sub;", "S.realtime = sub; return;"],
  "search-not-full": ["phone", "style.css", "#search-sheet { width: 100vw;", "#search-sheet { width: 90vw;"],
  "search-wrong-channel": ["phone", "app.js", "await openChannel(channel_id, created_at)", "await 0"],
  "name-not-saved": ["phone", "app.js", '{ display_name } = await hub("/owner/me/name", ', '{ display_name } = ((path, b) => ({ display_name: b.name }))("", '],
  "language-not-kept": ["phone", "i18n.js", "localStorage.setItem(STORE, choice)", "0"],
  "seen-read-again": ["switch", "app.js", "const had = S.at ? null : kept.get(S.channelId);", "const had = null;"],
  "first-waits-for-all": ["switch", "app.js", "if (S.shown !== ch) { // opened for the first time", "if (false) { // opened for the first time"],
  "picture-not-followed": ["switch", "app.js", "else if (!toUnread(pane) && pane.atEnd) toBottom(undefined, pane);", ";"],
  "place-remembered": ["switch", "app.js", "keepChannel(); }", '(openChannel.left ??= {})[S.channelId] = $("messages").scrollTop; keepChannel(); }',
    "if (S.shown && !at) { if (!toUnread()) toBottom(true); ensureUrls(); }", 'if (S.shown && !at) { if (!toUnread()) toBottom(true); ensureUrls(); $("messages").scrollTop = openChannel.left?.[id] ?? $("messages").scrollTop; }'],
  "turn-slow": ["switch", "app.js", "const TURN = 200;", "const TURN = 600;"],
  "turn-gone": ["switch", "app.js", "comeIn.now = calm() ? null :", "comeIn.now = true ? null :"],
  "motion-not-reduced": ["switch", "app.js", "comeIn.now = calm() ? null :", "comeIn.now = false ? null :"],
  "older-read-wins": ["switch", "app.js", "read.gone = () => pane.channelId !== ch || pane.at !== read.at || turn < pane.done;", "read.gone = () => false;"],
  "nothing-folds": ["bots", "app.js", "? folded(said) : null", "? null : null"],
  "person-folded": ["bots", "app.js", 'm.sender_kind === "agent" && m.type === "text" ? folded(said)', 'm.type === "text" ? folded(said)'],
  "last-paragraph-folded": ["bots", "message-text.js", "last = all.findLastIndex((p) => !p.whole)", "last = -1"],
  "short-gets-button": ["bots", "app.js", 'cut ? el("button"', 'cut || m.sender_kind === "agent" ? el("button"'],
  "button-dead": ["bots", "app.js", "if (open) opened.add(key); else opened.delete(key);", ""],
  "no-refold": ["bots", "app.js", "if (open) opened.add(key); else opened.delete(key);", "opened.add(key);"],
  // With an id of its own: the page keeps one element for each id, and would drop a copy at the next drawing.
  "reply-twice": ["bots", "app.js", "rows.push(li);\n    if (m.id === pane.thread", 'rows.push(li); if (m.sender_kind === "agent") { const two = li.cloneNode(true); two.dataset.id += "-2"; rows.push(two); }\n    if (m.id === pane.thread'],
  "no-summary": ["bots", "app.js", "if (ofBot.size > 1) {", "if (false) {"],
  "counts-wrong": ["bots", "app.js", 't("box.count", { n: g.bots.length,', 't("box.count", { n: 1,'],
  "no-names": ["bots", "app.js", 'el("b", {}, who)', 'el("b", {}, "bot")'],
  "no-steps": ["bots", "app.js", "if (hit) steps.append(", "if (0) steps.append("],
  "failed-hidden": ["bots", "app.js", "const inside = groups.map((g) => {", 'const inside = groups.filter((g) => g.name !== "fail").map((g) => {'],
  "no-reason": ["bots", "app.js", "why: t(`why.${code}`) }", 'why: "" }'],
  "out-not-noticed": ["devices", "app.js", "sb.auth.getUser(S.session.access_token)", "0"],
  "out-without-reason": ["devices", "app.js", 'if (out && !mailLink', "if (false && !mailLink"],
  "passkey-no-code": ["passkeys", "passkeys.js", "if (!proof && await needed(sb)) await first();", ""],
  "passkey-start-over": ["passkeys", "passkeys.js", "if (await check()) { ok = true;", "if (await check()) { ok = false;"],
  "passkey-stray-sign-in": ["passkeys", "passkeys.js", "const was = proof; proof = null;", "const was = null; proof = null;"],
  "passkey-silent": ["passkeys", "app.js", "passkeyLogin?.picked();", ";"],
  "passkey-lost-code": ["passkeys", "passkeys.js", "if (!error) mailed = { email, at: Date.now() };", ""],
  "passkey-not-suggested": ["passkeys", "app.js", "passkeyLogin.show();", '$("login-passkey").hidden = false;'],
  "locked-prf-sent": ["locked", "e2e/prf.js", "const { prf, opens } = await keyOf(credential), {", "const all = credential.toJSON().clientExtensionResults, { prf, opens } = await keyOf(credential), {", "clientExtensionResults: {} }", "clientExtensionResults: all }"],
  "locked-prf-stored": ["locked", "e2e/prf.js", "copy = Uint8Array.from(there);", 'copy = Uint8Array.from(there); localStorage.setItem("botdle.prf", base64url(copy));'],
  "locked-prf-logged": ["locked", "e2e/prf.js", "copy = Uint8Array.from(there);", "copy = Uint8Array.from(there); console.debug(Array.from(copy).join());"],
  "locked-no-finger": ["locked", "e2e/prf.js", 'allowCredentials: known(options.allowCredentials), userVerification: "required" }', "allowCredentials: known(options.allowCredentials) }"],
  "locked-not-opened": ["locked", "app.js", "held = await withPasskey;", "held = null;"],
  "locked-stuck": ["locked", "e2e/prf.js", "held: prf && { passkey: id, prf }, opens };", 'held: prf ? { passkey: id, prf } : (() => { throw new Error("no prf"); })(), opens };'],
  "locked-keys-stay": ["locked", "secret.js", 'try { await Vault.leave(user); } catch (e) { app.toast(', "try { await 0; } catch (e) { app.toast("],
  "login-lost": ["update", "app.js", "const hadLogin = hasLogin();", 'for (const k of Object.keys(localStorage)) if (/^sb-.+-auth-token$/.test(k)) localStorage.removeItem(k); const hadLogin = hasLogin();'],
  "out-not-told": ["update", "app.js", 'await sb.auth.admin.signOut(data.session.access_token, "local")', "{}"],
  "link-without-thread": ["threads", "app.js", "#c=${channel}&t=${thread}`;", "#c=${channel}`;"],
  "kept-link-without-thread": ["threads", "app.js", "localStorage.setItem(LINK, JSON.stringify(linked))", "localStorage.setItem(LINK, JSON.stringify({ ...linked, thread: null }))"],
  "dm-not-live": ["dm", "dms.js", "if (now.on) hear(); else deaf();", ""],
  "dm-never-read": ["dm", "dms.js", 'if (!x || telling || ', "if (x || "],
  "dm-shown-while-off": ["dm", "dms.js", "data?.enabled ?", "data ?"],
  "rename-not-live": ["rename", "app.js", "if (row?.name) setWsName(row.name);", ";"],
};

export function once(text, find, replace, what) {
  const n = text.split(find).length - 1;
  if (n !== 1) throw new Error(`${what}: ${JSON.stringify(find)} is there ${n} times, not once`);
  return text.replace(find, () => replace);
}
// The text of the file that this one is in, with the fault.
export function breakIt(name, text) {
  const [, file, ...edits] = BREAKS[name];
  for (let i = 0; i < edits.length; i += 2) text = once(text, edits[i], edits[i + 1], `BREAK=${name}, ${file}`);
  return text;
}
