// supabase-js for every page: the file from npm in vendor/ sets the global `supabase`.
import "./vendor/supabase-js-2.49.4/supabase.js";
export const { createClient } = globalThis.supabase;
