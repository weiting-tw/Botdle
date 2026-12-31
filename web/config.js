// Public settings for the Botdle web page. The publishable key is meant to be
// public (Row Level Security protects the data); never put a secret key here.
export const SUPABASE_URL = "https://rccnjvmhmorgtmeymwti.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_itI5ZL50kTlCjwqCIuUC7g__rr5_adC";
export const HUB_API = `${SUPABASE_URL}/functions/v1/api`;
// Where Cloudflare's check for robots runs (human.js): the page web/human-check/, at an address of its own, because the
// keys of 🔒 channels are at this one. The CSP in index.html names it too.
export const HUMAN_CHECK = "https://botdle.com/human-check/";
// Where the page gets encrypted files itself (files.js, docs/files-r2.md): the address of R2 with the bucket, ending in /.
// It is not a secret: whoever gets a file sees it. Used once the function has R2_DIRECT=on. Empty: files come through the
// hub. connect-src of the CSP in index.html names it too.
export const R2_FILES = "https://53767eb8238dccf25629653a9f7bfd6c.r2.cloudflarestorage.com/botdle-files/";
