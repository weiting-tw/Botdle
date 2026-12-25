// Public settings for the Botdle web page. The publishable key is meant to be
// public (Row Level Security protects the data); never put a secret key here.
export const SUPABASE_URL = "https://rccnjvmhmorgtmeymwti.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_itI5ZL50kTlCjwqCIuUC7g__rr5_adC";
// Where files in Cloudflare R2 are: https://<account id>.r2.cloudflarestorage.com/<bucket>/ (docs/files-r2.md).
// Empty: all files are in Supabase Storage. The CSP in index.html must allow the same address.
export const FILES_URL = "";
export const HUB_API = `${SUPABASE_URL}/functions/v1/api`;
