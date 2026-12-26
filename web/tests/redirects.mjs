// Where a _redirects file of Cloudflare sends people, for the tests. As Cloudflare reads it: a line with * or :name is a
// pattern, and so is every line after the first of them, plain or not. Plain lines above it are looked up first. Which of
// two patterns wins is not to be relied on: online it was not the one further up.
export function readRedirects(text) {
  const plain = new Map(), patterns = new Map(), late = []; // late: plain lines that count as patterns
  for (const [from, to] of text.trim().split("\n").map((line) => line.split(" "))) {
    const pattern = /\*|:[A-Za-z]/.test(from), into = pattern || patterns.size ? patterns : plain;
    if (into === patterns && !pattern) late.push(from);
    if (!plain.has(from) && !patterns.has(from)) into.set(from, to); // of the same address twice, the first counts
  }
  const fits = (from, at) => new RegExp(`^${from.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/:[A-Za-z]\w*/g, "[^/]+")}$`).test(at);
  // undefined: nowhere. Patterns that disagree give all their targets, which is no address and fails the check.
  const sent = (at) => plain.get(at) ?? ([...new Set([...patterns].filter(([from]) => fits(from, at)).map(([, to]) => to))].join(" or ") || undefined);
  return { late, sent };
}
