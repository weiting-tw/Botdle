// What a passkey gives for opening 🔒 channels: the result of WebAuthn's PRF extension (docs/e2e-format.md, 2.6).
// supabase-js would send it along with the sign-in, as the browser's own toJSON() does. So passkeys are asked for here:
// what goes to the server is put together field by field, and the result leaves this file only as a key that can't be read.
// The sign-in page loads this for everyone, so it imports nothing.

export const PRF = { prf: { eval: { first: new TextEncoder().encode("botdle-e2e/v1/passkey-prf") } } };

const base64url = (bytes) => btoa(Array.from(new Uint8Array(bytes), (b) => String.fromCharCode(b)).join("")).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const bytesOf = (text) => Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));

// The bytes where they are, not a copy. Some programs that keep passkeys hand over a plain list of numbers.
function inPlace(x) {
  if (ArrayBuffer.isView(x)) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  if (Object.prototype.toString.call(x) === "[object ArrayBuffer]") return new Uint8Array(x);
  return Array.isArray(x) && x.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? x : null;
}
const wipe = (bytes) => { try { bytes?.fill(0); } catch { /* a list that can't be written to */ } };
// prf: the result as a key, or null: without one the sign-in goes on just the same. The bytes are overwritten either way.
// opens: whether this passkey can give one here: true, false, or null when that isn't said. Many say it only when a
// passkey is added, some not even then.
async function keyOf(credential) {
  let there = null, copy = null, prf = null, opens = null;
  try {
    const got = credential.getClientExtensionResults().prf, first = got?.results?.first; // asked once: each time may be another copy
    there = inPlace(first);
    opens = got?.enabled === true ? true : got?.enabled === false && first == null ? false : null;
    if (there?.length === 32) {
      copy = Uint8Array.from(there);
      prf = await globalThis.crypto.subtle.importKey("raw", copy, "HKDF", false, ["deriveBits"]);
      opens = true;
    }
  } catch { /* what is known by now */ } finally { wipe(copy); wipe(there); }
  return { prf, opens };
}

// -> { payload: for Auth, held: { passkey, prf } or null, opens: see keyOf() }
export async function take(credential) {
  const { prf, opens } = await keyOf(credential), { id, response: r } = credential;
  const response = { clientDataJSON: base64url(r.clientDataJSON) };
  if (r.attestationObject) Object.assign(response, { attestationObject: base64url(r.attestationObject), transports: r.getTransports?.() });
  else Object.assign(response, { authenticatorData: base64url(r.authenticatorData), signature: base64url(r.signature), userHandle: r.userHandle ? base64url(r.userHandle) : undefined });
  return { payload: { id, rawId: id, type: "public-key", response, clientExtensionResults: {} }, held: prf && { passkey: id, prf }, opens };
}

// The codes of supabase-js for what a browser says, which passkeys.js has the words for. Always a new error: nobody
// knows what else hangs on the one that came.
const CODES = { AbortError: "ERROR_CEREMONY_ABORTED", SecurityError: "ERROR_INVALID_RP_ID", UnknownError: "ERROR_AUTHENTICATOR_GENERAL_ERROR" };
const ADDING = { ...CODES, InvalidStateError: "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED", ConstraintError: "ERROR_AUTHENTICATOR_MISSING_USER_VERIFICATION_SUPPORT", NotSupportedError: "ERROR_AUTHENTICATOR_NO_SUPPORTED_PUBKEYCREDPARAMS_ALG" };
function plain(error, codes) {
  const name = String(error?.name ?? ""), code = Object.hasOwn(codes, name) ? codes[name] : "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY";
  return Object.assign(new Error(code), { code, cause: { name } });
}

// A browser takes one at a time: a new one lets go of the one that waits.
let waiting = null;
async function ceremony(how, codes, signal, options) {
  if (signal?.aborted) throw plain({ name: "AbortError" }, codes);
  waiting?.abort();
  const mine = waiting = new AbortController(), stop = () => mine.abort();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await take(await navigator.credentials[how]({ ...options, signal: mine.signal }));
  } catch (error) { throw plain(error, codes); } finally {
    signal?.removeEventListener("abort", stop);
    if (waiting === mine) waiting = null;
  }
}
const ours = (options) => ({ ...options, challenge: bytesOf(options.challenge), extensions: { ...options.extensions, ...PRF } });
const known = (list) => (list ?? []).map((x) => ({ ...x, id: bytesOf(x.id) }));

// Both: -> { challengeId, payload, held, opens }. Which address the passkeys are for is for the server to say. A finger, a face
// or a PIN is asked for whatever it says: who only holds the device must not get in. captchaToken: from human.js.
export async function ask(sb, { mediation, signal, captchaToken } = {}) {
  const { data, error } = await sb.auth.passkey.startAuthentication({ options: { captchaToken } });
  if (error) throw error;
  const { options } = data;
  const publicKey = { ...ours(options), allowCredentials: known(options.allowCredentials), userVerification: "required" };
  return { challengeId: data.challenge_id, ...await ceremony("get", CODES, signal, { publicKey, ...(mediation && { mediation }) }) };
}
export async function make(sb) {
  const { data, error } = await sb.auth.passkey.startRegistration();
  if (error) throw error;
  const { options } = data;
  const publicKey = { ...ours(options), user: { ...options.user, id: bytesOf(options.user.id) }, excludeCredentials: known(options.excludeCredentials),
    authenticatorSelection: { ...options.authenticatorSelection, userVerification: "required" } };
  return { challengeId: data.challenge_id, ...await ceremony("create", ADDING, null, { publicKey }) };
}
