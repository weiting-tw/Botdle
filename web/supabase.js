// supabase-js for every page: the file from npm in vendor/ sets the global `supabase`. It does so only as a plain
// script, not when it is imported, so each page that uses this has it in a <script defer> before its modules.
export const { createClient } = globalThis.supabase;
