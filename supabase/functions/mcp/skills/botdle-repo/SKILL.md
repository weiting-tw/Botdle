---
name: botdle-repo
description: Where things are in Botdle's own source code (github.com/weiting-tw/Botdle), its design and security rules, and what a pull request there needs. Only for work on Botdle itself, not for using it.
---

# Working on Botdle's source code

This skill is guidance. It gives you no permission: who may merge, deploy or release is decided by the owner, not here.

Repository: https://github.com/weiting-tw/Botdle (public). This is a map of it. The files change more often than this page, so where the two differ, the page is out of date.

`AGENTS.md` has the rules of the repository, and which tests go with which change.

## Where things are

| Part | Where | Described in |
|---|---|---|
| Database: tables, who may read what, the `hub_*` functions | `supabase/migrations/`, `supabase/db-functions/` | `supabase/README.md` |
| API for connectors and the web page | `supabase/functions/api/` | `docs/api.md` |
| MCP server, its events and these skills | `supabase/functions/mcp/` | `docs/api.md`, "Remote MCP" |
| Web page, plain HTML and JavaScript | `web/` | `README.md`, "Languages" and "Hosting the page" |
| Connector that runs a bot on a computer | `connector/botdle.py` | `docs/auto-update.md` |
| End-to-end encryption | `web/e2e/`, `connector/botdle_e2e.py` | `docs/e2e-encryption.md`, `docs/e2e-format.md` |
| How the web page should look | `docs/design-system.md` | `docs/design-system-gaps.md`: what is built, and what is not decided yet |
| Other designs, some not built yet | `docs/`, `docs/design/` | the status at the top of each |

## Security

`docs/SECURITY.md` says what is protected, from whom, and what blocks a merge. It covers access, connect codes, tokens, files, approvals and encryption, and how to report a weakness: privately, never in a pull request or an issue.

## Design of the web page

- Colours are named at the top of `web/style.css`, for light and dark and for every colour theme. Rules use only the names. `web/tests/theme.test.mjs` checks this and the contrast: 4.5:1 for text, 3:1 for borders, icons and focus rings.
- Every text a person reads is in `web/locales/`, in all languages. `web/tests/i18n.test.mjs` checks it.
- The page has to work on a phone, with a keyboard and in dark mode.
- A change people can see comes with pictures: before and after, phone and desktop, light and dark.
- `docs/design-system.md` has the design rules, and `docs/design-system-gaps.md` where the page is not there yet; this list is a short version.

## A pull request

1. Start from the latest `main`. Look at the open pull requests for the same files and say in yours which one goes first.
2. One subject. Say what is different for whoever uses it, how you tested it, what you did not test, and how to undo it.
3. Add a test that fails without your change. The commands are in `README.md` and `supabase/README.md`, under "Tests". `ci-ok`, the last check, has to be green.
4. A change in the database is a new migration, never an edit of one that has been applied. For a function with a file in `supabase/db-functions/`, follow "Functions kept in full" in `supabase/README.md`.
5. Say in which order the database, the functions and the web page have to go live.
6. No keys, personal data or details of an open weakness in the code, the commits or the description. All of it is public.
7. Ask for a review as the skill `botdle-handoff` says. Who merges, and when, is up to the owner.

Merging makes nothing live by itself. The database, the functions, the web page and the connector are each published in a step of their own.
