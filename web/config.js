// Public settings for the Botdle web page. The publishable key is meant to be
// public (Row Level Security protects the data); never put a secret key here.
export const SUPABASE_URL = "https://rccnjvmhmorgtmeymwti.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_itI5ZL50kTlCjwqCIuUC7g__rr5_adC";
export const HUB_API = `${SUPABASE_URL}/functions/v1/api`;
// Where Cloudflare's check for robots runs (human.js): the page web/human-check/, at an address of its own, because the
// keys of 🔒 channels are at this one. The CSP in index.html names it too.
export const HUMAN_CHECK = "https://botdle.com/human-check/";
