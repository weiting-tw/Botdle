// The text of a message: how it is drawn (rich), and what shows of a long answer from a bot (folded).
// It knows nobody by itself. Whoever calls rich() says who is who, in `names`:
//   bot(handle, text): what is drawn for @handle, or null where no bot has that name
//   people(text): a piece of text as a list, with the people called in it drawn
//   everyone: whether @all is a call
import { el } from "./el.js";

export const signs = globalThis.Intl?.Segmenter && new Intl.Segmenter(undefined, { granularity: "grapheme" });
// Text with the few marks bots write most: **bold**, `code`, ``` blocks,
// # headings, lists, tables, web links and @names of bots here. Built from text nodes only,
// so nothing in a message is ever read as HTML.
const MARKS = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>"'`，。、；：！？（）「」\uDBC0-\uDBFF]+)|@([a-z0-9][a-z0-9_-]*)/g;
function inline(text, names) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(MARKS)) {
    let [all, code, bold, link, name] = m, node = null;
    if (code) node = el("code", {}, names.people(code));
    else if (bold) node = el("b", {}, names.people(bold));
    else if (link) {
      link = all = link.replace(/[.,;:!?)\]]+$/, "");
      node = el("a", { href: link, target: "_blank", rel: "noopener noreferrer nofollow" }, link);
    } else if (name && !/[\w.]/.test(text[m.index - 1] ?? "")) {
      node = names.bot(name, all) ?? (names.everyone && name.toLowerCase() === "all" ? el("span", { class: "at-bot" }, all) : null);
    }
    if (!node) continue;
    if (m.index > at) out.push(...names.people(text.slice(at, m.index)));
    out.push(node);
    at = m.index + all.length;
  }
  if (at < text.length) out.push(...names.people(text.slice(at)));
  return out;
}
// A list item keeps its later lines clear of its mark.
function lines(text, names) {
  const each = text.split("\n");
  return each.flatMap((line, i) => {
    const item = /^(\s*)([-*•]|\d{1,3}[.)]) +(\S.*)$/.exec(line), end = i < each.length - 1 ? "\n" : "";
    if (item) return [el("div", { class: "item", style: item[1] ? `margin-left:${Math.min(item[1].length, 8) * .5}em` : null }, el("span", {}, /\d/.test(item[2]) ? item[2] : "•", " "), el("div", {}, inline(item[3], names)))];
    return [...(/^#{1,4} /.test(line) ? [el("b", {}, inline(line.replace(/^#+ /, ""), names))] : inline(line, names)), end].filter((x) => x !== "");
  });
}
// A table: rows of | a | b | under a |---| line, or lines a bot lined up with
// spaces or tabs, as for a terminal. In a chat's font those never line up. The
// second kind has no mark of its own, so it takes a heading and three lines that
// agree on their columns. Logs, aligned code and sentences with wide spaces look
// much the same without one; anything else stays the text it is.
const RULE_CELL = /^:?-+:?$/, MOST_COLUMNS = 20;
const wide = (s) => [...s].reduce((n, c) => n + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(c) ? 2 : 1), 0);
export const pipeCells = (line) => line.trim().replace(/\\\|/g, "\0").replace(/^\||\|$/g, "").split("|").map((c) => c.trim().replaceAll("\0", "|"));
export const isRule = (line = "") => line.includes("|") && pipeCells(line).every((c) => RULE_CELL.test(c));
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
export const tableAt = (each, i) => pipeTable(each, i) ?? gapTable(each, i);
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
export function tableView({ head, rows, align }, names) {
  const n = (head ?? rows[0]).length, trip = isItinerary(head, rows), role = (name) => trip ? name : null;
  // The heading of a note as it reads: marks and people in it are drawn first.
  const labels = trip && head.map((c) => el("span", {}, inline(c.replace(/<br ?\/?>/gi, " "), names)).textContent);
  // What a short row lacks is one empty cell: 20 columns of nothing in each of
  // thousands of rows would hold the page up.
  const row = (tag) => (cells) => el("tr", { role: role("row") }, Array.from({ length: Math.min(n, cells.length) }, (_, k) => {
    const all = (k < n - 1 ? cells[k] : cells.slice(k).join(" | ")) ?? "", stop = trip && tag === "td";
    const [picture, text] = stop && k === 1 ? pictured(all) : [null, all];
    const said = text.split(/<br ?\/?>/i).flatMap((part, j) => [j ? el("br") : null, ...inline(part, names)]);
    // A time or a name stays on one line; longer words wrap, but not to a sliver.
    return el(tag, { class: [wide(all) <= (k ? 10 : 14) ? "short" : null, align[k]].filter(Boolean).join(" "), scope: tag === "th" ? "col" : null,
      role: role(tag === "th" ? "columnheader" : "cell"), "data-label": stop && k > 1 && text && labels[k] || null },
      picture && el("span", { class: "picture" }, picture), stop && !k ? el("span", { class: "hours" }, said) : said);
  }), cells.length < n ? el(tag, { colspan: n - cells.length, role: role("cell") }) : null);
  return el("div", { class: trip ? "table itinerary" : "table" }, el("table", { role: role("table") }, head ? el("thead", { role: role("rowgroup") }, row("th")(head)) : null, el("tbody", { role: role("rowgroup") }, rows.map(row("td")))));
}
function blocks(text, names) {
  const each = text.split("\n"), out = [];
  let from = 0;
  // The space around a table is its margin, so the empty lines next to it go.
  const words = (to, last) => { const part = each.slice(from, to).join("\n"), said = last ? part : part.trimEnd(); if (said) out.push(...lines(said, names)); };
  for (let i = 0; i < each.length; i++) {
    const table = tableAt(each, i);
    if (!table) continue;
    words(i);
    out.push(tableView(table, names));
    for (from = table.end; from < each.length && !each[from].trim();) from++;
    i = from - 1;
  }
  words(each.length, true);
  return out;
}
// ``` keeps text as it is, lined up with spaces too. A Markdown table in there is
// still a table, unless the block says it is code.
function fenced(label, text, names) {
  const each = text.split("\n"), table = /^(text|txt|md|markdown)?$/i.test(label.trim()) ? pipeTable(each, 0) : null;
  return table?.end === each.length ? tableView(table, names) : el("pre", {}, names.people(text));
}
const FENCE = /^```([^\n]*)\n([\s\S]*?)\n?```[ \t]*(?:\n|$)/m;
export function rich(text, names) {
  const parts = String(text).split(FENCE), out = [];
  for (let i = 0; i < parts.length; i += 3) {
    out.push(...blocks(parts[i], names));
    if (i + 1 < parts.length) out.push(fenced(parts[i + 1], parts[i + 2], names));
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
export const foldedOf = new Map();
export function folded(text) {
  if (!foldedOf.has(text)) {
    if (foldedOf.size >= 500) foldedOf.clear();
    foldedOf.set(text, fold(text));
  }
  return foldedOf.get(text);
}
// What stands in a text for the name of whoever reads it (ME_SIGN in app.js): a paragraph that calls them isn't folded away.
const CALLS_ME = /[\u{10F000}-\u{10FFFD}]/u;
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
