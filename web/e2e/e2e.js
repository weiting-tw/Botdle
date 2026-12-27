// End-to-end encryption for channels: identities, signed rosters with the channel
// key locked to each member, and messages. docs/e2e-format.md is the rule for every
// byte here; connector/botdle_e2e.py does the same in Python, so change both.
// Nothing here talks to the network. What can't be trusted is refused with an
// E2EError, whose code is one of those in section 7 of that document.
import * as HPKE from "../vendor/hpke-1.1.10/index.js";

const { subtle } = globalThis.crypto;
const suite = new HPKE.CipherSuite(HPKE.KEM_DHKEM_P256_HKDF_SHA256, HPKE.KDF_HKDF_SHA256, HPKE.AEAD_AES_256_GCM);
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };
const ES256 = { name: "ECDSA", hash: "SHA-256" };

const POINT = 65, HASH = 32, KEY = 32, NONCE = 12, TAG = 16, SIGNATURE = 64;
const WRAP = POINT + KEY + TAG; // a channel key locked to one member
const DAY = 24 * 60 * 60 * 1000;
const MAX = {
  roster: 256, grantHeader: 131072, messageHeader: 8192, content: 262144, text: 32000,
  goal: 500, doneWhen: 1000, mentions: 100, shared: 20, shareName: 100, state: 1048576, passkey: 1023, epoch: 2147483647, depth: 16,
};

const LABEL = {
  fingerprint: "botdle-e2e/v1/fingerprint",
  keyId: "botdle-e2e/v1/key-id",
  grantSig: "botdle-e2e/v1/grant-sig",
  grantWrap: "botdle-e2e/v1/grant-wrap",
  historySig: "botdle-e2e/v1/history-sig",
  historyWrap: "botdle-e2e/v1/history-wrap",
  messageSig: "botdle-e2e/v1/message-sig",
  messageAad: "botdle-e2e/v1/message-aad",
  recovery: "botdle-e2e/v1/recovery",
  passkey: "botdle-e2e/v1/passkey",
  stateSig: "botdle-e2e/v1/state-sig",
  stateSeal: "botdle-e2e/v1/state-seal",
  channelCode: "botdle-e2e/v1/channel-code",
};

// The fields of each object, in the order they are written.
const SECRET = ["enc", "sig"];
const PAIR = ["d", "pub"];
const BACKUP = ["v", "user", "salt", "n", "ct"];
const COPY = ["v", "user", "passkey", "salt", "n", "ct"];
const CONTACT = ["id", "kind", "device", "enc", "sig"];
const MEMBER = [...CONTACT, "manage"];
const GRANT = ["v", "channel", "epoch", "prev", "key_id", "roster", "issuer"];
const HISTORY = ["v", "grant", "to", "issuer", "w", "s"];
const MESSAGE = ["v", "channel", "epoch", "grant", "id", "sender", "device", "type", "reply_to",
  "mentions", "due_at", "reassigns", "sent_at"];
const SEAL = ["id", "type", "reply_to", "mentions", "due_at", "reassigns", "sent_at"];
const CONTENT = ["text", "task", "files"];
const SHARE = ["channel", "name", "messages", "key"];
const ANCHOR = ["channel", "epoch", "grant"];
const SAVED = ["v", "ref", "anchor", "pins", "epochs", "pending", "fork", "removed", "seen"];

export class E2EError extends Error {
  constructor(code) {
    super(code);
    this.name = "E2EError";
    this.code = code;
  }
}
// Never with the error it came from: that of JSON.parse() quotes what was decrypted.
const fail = (code) => { throw new E2EError(code); };
const need = (ok) => { if (!ok) fail("malformed"); };

// Waits for the browser's crypto. An error with one of these names means that the
// input was bad; any other is a fault of the browser or of this code, and stays as it is.
async function attempt(promise, names, code) {
  try {
    return await promise;
  } catch (e) {
    if (names.includes(e?.name)) fail(code);
    throw e;
  }
}

// ---- Bytes ----

const utf8 = (text) => new TextEncoder().encode(text);
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function uint32(n) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

// What gets signed or goes into a key derivation: the label says what it is for, and
// the lengths keep two different lists of parts from giving the same bytes.
const framed = (label, ...parts) =>
  concat(utf8(label), new Uint8Array(1), ...parts.flatMap((p) => [uint32(p.length), p]));

function b64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

const isBase64 = (x) => typeof x === "string" && /^[A-Za-z0-9_-]*$/.test(x);

// Only the one standard way to write the bytes is accepted.
function unb64(text) {
  need(isBase64(text) && text.length % 4 !== 1);
  const bytes = Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
  need(b64(bytes) === text);
  return bytes;
}

function unb64Exact(text, length) {
  need(typeof text === "string" && text.length === Math.ceil(length * 4 / 3));
  return unb64(text);
}

function unb64Max(text, max) {
  need(isBase64(text));
  if (Math.floor(text.length * 3 / 4) > max) fail("too_large");
  return unb64(text);
}

// ---- Checks of single values ----

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIME = /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isId = (x) => typeof x === "string" && UUID.test(x);
const isIdOrNull = (x) => x === null || isId(x);
const isText = (x) => typeof x === "string" && !/\p{Surrogate}/u.test(x); // half a pair has no UTF-8
const isCount = (x) => Number.isSafeInteger(x) && x >= 1;
const isAscending = (list) => list.every((x, i) => i === 0 || list[i - 1] < x);

function isRef(x) {
  if (typeof x !== "string") return false;
  const parts = x.split("/");
  return parts.length <= 2 && parts.every(isId);
}

function isTime(x) {
  if (typeof x !== "string" || !TIME.test(x)) return false;
  const date = new Date(x);
  return !Number.isNaN(date.getTime()) && date.toISOString() === x; // 30 February becomes another day
}

function checkEpoch(x) {
  need(Number.isInteger(x) && x >= 1);
  if (x > MAX.epoch) fail("too_large");
}

function checkText(x, max) {
  need(isText(x));
  if ([...x].length > max) fail("too_large");
}

// The version comes before everything else, since a later one may have other fields.
function checkVersion(x) {
  need(isObject(x) && Object.hasOwn(x, "v") && Number.isInteger(x.v) && x.v >= 1);
  if (x.v > 1) fail("unsupported_version");
}

// Exactly these fields, in any order.
function checkFields(x, names) {
  need(isObject(x) && Object.keys(x).length === names.length && names.every((n) => Object.hasOwn(x, n)));
}

// Some may be left out, but one that nobody knows is a slip, like replyTo for reply_to.
function checkKnown(x, names) {
  need(isObject(x) && Object.keys(x).every((name) => names.includes(name)));
}

function checkOrder(x, names) {
  checkFields(x, names);
  need(Object.keys(x).every((name, i) => name === names[i]));
}

// ---- JSON ----

// How many lists and objects are inside one another. Parsers give up at different
// depths, so both languages count first and stop at the same one.
function checkDepth(text) {
  let depth = 0, quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === "\\") i++;
    else if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === "[" || c === "{") need(++depth <= MAX.depth);
    else if (c === "]" || c === "}") depth--;
  }
}

function parseJson(bytes) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    checkDepth(text);
    return { text, value: JSON.parse(text) };
  } catch { fail("malformed"); }
}

// An object with only one way to write it. check() makes sure of the fields and
// their order; the rest (spaces, repeated fields, 1.0) shows when it is written again.
function parseCanonical(bytes, check) {
  const { text, value } = parseJson(bytes);
  checkVersion(value);
  check(value);
  need(JSON.stringify(value) === text);
  return value;
}

const toJson = (value) => utf8(JSON.stringify(value));

// ---- Crypto ----

const sha256 = async (bytes) => new Uint8Array(await subtle.digest("SHA-256", bytes));

const derive = async (key, salt, info) =>
  new Uint8Array(await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, KEY * 8));
const hkdf = async (secret, salt, info) =>
  derive(await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]), salt, info);

const aesKey = (raw) => subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);

const encrypt = async (key, iv, bytes, additionalData = new Uint8Array()) =>
  new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, bytes));

const decrypt = async (key, iv, ct, code, additionalData = new Uint8Array()) =>
  new Uint8Array(await attempt(subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, ct), ["OperationError"], code));

const importPublic = (raw, algorithm, usages) =>
  attempt(subtle.importKey("raw", raw, algorithm, true, usages), ["DataError", "OperationError"], "bad_key");
const importEnc = (contact) => importPublic(unb64(contact.enc), ECDH, []);
const importSig = (contact) => importPublic(unb64(contact.sig), ECDSA, ["verify"]);

// Also makes sure that both are on the curve, and that one key isn't used for both.
async function importKeys(contact) {
  const [enc, sig] = await Promise.all([importEnc(contact), importSig(contact)]);
  if (contact.enc === contact.sig) fail("bad_key");
  return { enc, sig };
}

const sign = async (identity, label, ...parts) =>
  new Uint8Array(await subtle.sign(ES256, identity.sigPrivate, framed(label, ...parts)));

async function verify(key, signature, label, ...parts) {
  const valid = subtle.verify(ES256, key, signature, framed(label, ...parts));
  if (!await attempt(valid, ["OperationError"], "bad_signature")) fail("bad_signature");
}

async function hpkeSeal(encPublic, info, bytes) {
  const { encapsulatedSecret, ciphertext } = await suite.Seal(encPublic, bytes, { info });
  return concat(encapsulatedSecret, ciphertext);
}

async function hpkeOpen(identity, info, sealed) {
  if (sealed[0] !== 4) fail("unwrap_failed");
  const pair = { privateKey: identity.encPrivate, publicKey: identity.encPublic };
  try {
    return await suite.Open(pair, sealed.subarray(0, POINT), sealed.subarray(POINT), { info });
  } catch (e) {
    const refused = e instanceof HPKE.OpenError || e instanceof HPKE.DecapError;
    if (refused && ["OperationError", "DataError"].includes(e.cause?.name)) fail("unwrap_failed");
    throw e;
  }
}

// ---- Contacts and identities ----

// A bot runs on several computers, each with keys of its own, so its name has both.
const refName = (id, device) => device === null ? id : `${id}/${device}`;

function checkWho({ id, kind, device }) {
  need(isId(id) && (kind === "person" ? device === null : kind === "bot" && isId(device)));
}

function checkPoint(text) { need(unb64Exact(text, POINT)[0] === 4); }

function checkContact(contact) {
  need(isObject(contact));
  checkWho(contact);
  checkPoint(contact.enc);
  checkPoint(contact.sig);
}

export function refOf(contact) {
  need(isObject(contact));
  checkWho(contact);
  return refName(contact.id, contact.device);
}

const sameKeys = (a, b) => a.enc === b.enc && a.sig === b.sig;

function checkSecret(secret) {
  checkFields(secret, SECRET);
  for (const pair of [secret.enc, secret.sig]) {
    checkFields(pair, PAIR);
    unb64Exact(pair.d, KEY);
    checkPoint(pair.pub);
  }
}

function importPrivate({ d, pub }, algorithm, usages) {
  const point = unb64(pub);
  const jwk = { kty: "EC", crv: "P-256", d, x: b64(point.subarray(1, 33)), y: b64(point.subarray(33)) };
  return attempt(subtle.importKey("jwk", jwk, algorithm, false, usages), ["DataError", "OperationError"], "bad_key");
}

// Not every browser looks whether the private and the public key belong together.
// A signature tells, also for the enc key: an ECDH round trip would accept the
// mirrored point too. It is only made for this and thrown away.
async function checkPair(pair) {
  const [privateKey, publicKey] = await Promise.all([
    importPrivate(pair, ECDSA, ["sign"]), importPublic(unb64(pair.pub), ECDSA, ["verify"]),
  ]);
  const message = random(32);
  const signature = await attempt(subtle.sign(ES256, privateKey, message), ["OperationError"], "bad_key");
  if (!await attempt(subtle.verify(ES256, publicKey, signature, message), ["OperationError"], "bad_key")) fail("bad_key");
}

// The identity can be put in IndexedDB as it is; its private keys can be used but not read.
export async function importIdentity({ id, kind, device }, secret) {
  checkWho({ id, kind, device });
  checkSecret(secret);
  const contact = { id, kind, device, enc: secret.enc.pub, sig: secret.sig.pub };
  await Promise.all([checkPair(secret.enc), checkPair(secret.sig)]);
  const [encPrivate, { enc: encPublic }, sigPrivate] = await Promise.all([
    importPrivate(secret.enc, ECDH, ["deriveBits"]), importKeys(contact), importPrivate(secret.sig, ECDSA, ["sign"]),
  ]);
  return { contact, ref: refName(id, device), encPrivate, encPublic, sigPrivate };
}

async function newPair(algorithm, usages) {
  const { privateKey, publicKey } = await subtle.generateKey(algorithm, true, usages);
  const { d } = await subtle.exportKey("jwk", privateKey);
  return { d, pub: b64(new Uint8Array(await subtle.exportKey("raw", publicKey))) };
}

// The secret is only for the recovery backup and the copies for passkeys. Drop it once that is made.
export async function createIdentity({ id, kind, device = null }) {
  const secret = { enc: await newPair(ECDH, ["deriveBits"]), sig: await newPair(ECDSA, ["sign", "verify"]) };
  return { identity: await importIdentity({ id, kind, device }, secret), secret };
}

// Covers who it is as well as the keys, so that the server can't pass a bot off as a
// person or hang one's keys on another.
export async function fingerprint(contact) {
  checkFields(contact, CONTACT);
  checkContact(contact);
  await importKeys(contact);
  return printOf(contact);
}

// For a contact, or a member of a roster, that has been checked already.
async function printOf({ id, kind, device, enc, sig }) {
  return b64(await sha256(framed(LABEL.fingerprint, utf8(id), utf8(kind), utf8(device ?? ""), unb64(enc), unb64(sig))));
}

// The fingerprint as 30 digits, to read out to each other.
export function safetyNumber(print) {
  const bytes = unb64Exact(print, HASH);
  const group = (i) => bytes.subarray(i * 5, i * 5 + 5).reduce((n, b) => n * 256 + b, 0) % 100000;
  return [0, 1, 2, 3, 4, 5].map((i) => String(group(i)).padStart(5, "0")).join(" ");
}

export async function verifyContact(contact, print) {
  if (await fingerprint(contact) !== print) fail("fingerprint_mismatch");
}

// ---- Recovery code and backup ----

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const CODE_BYTES = 20; // exactly 32 letters

function encodeRecoveryCode(bytes) {
  const bits = Array.from(bytes, (b) => b.toString(2).padStart(8, "0")).join("");
  const letters = bits.match(/.{5}/g).map((five) => BASE32[parseInt(five, 2)]).join("");
  return letters.match(/.{4}/g).join("-");
}

function decodeRecoveryCode(code) {
  if (typeof code !== "string") fail("bad_recovery_code");
  const letters = code.replace(/[ \t\r\n-]/g, "").replace(/[a-z]/g, (c) => c.toUpperCase());
  if (!/^[A-Z2-7]{32}$/.test(letters)) fail("bad_recovery_code");
  const bits = Array.from(letters, (c) => BASE32.indexOf(c).toString(2).padStart(5, "0")).join("");
  return Uint8Array.from(bits.match(/.{8}/g), (byte) => parseInt(byte, 2));
}

const recoveryKey = async (code, salt, user) => aesKey(await hkdf(code, salt, framed(LABEL.recovery, utf8(user))));

// The private keys, locked for their owner. keyFor() gives the key for a new salt.
async function lockSecret(id, secret, keyFor) {
  // Keys that don't belong together would only be noticed when it is too late.
  await importIdentity({ id, kind: "person", device: null }, secret);
  const salt = random(16), n = random(NONCE);
  const pair = ({ d, pub }) => ({ d, pub });
  const content = toJson({ v: 1, user: id, enc: pair(secret.enc), sig: pair(secret.sig) });
  const ct = await encrypt(await keyFor(salt), n, content);
  return { salt: b64(salt), n: b64(n), ct: b64(ct) };
}

export async function createBackup(id, secret) {
  const code = random(CODE_BYTES);
  const locked = await lockSecret(id, secret, (salt) => recoveryKey(code, salt, id));
  return { code: encodeRecoveryCode(code), backup: { v: 1, user: id, ...locked } };
}

function checkBackupContent(content) {
  checkOrder(content, ["v", "user", ...SECRET]);
  need(isId(content.user));
  checkOrder(content.enc, PAIR);
  checkOrder(content.sig, PAIR);
  checkSecret({ enc: content.enc, sig: content.sig });
}

function readBackup(backup, fields) {
  checkVersion(backup);
  checkFields(backup, fields);
  need(isId(backup.user));
  return { salt: unb64Exact(backup.salt, 16), n: unb64Exact(backup.n, NONCE), ct: unb64(backup.ct) };
}

async function openSecret(id, key, { n, ct }) {
  const { user, enc, sig } = parseCanonical(await decrypt(key, n, ct, "recovery_failed"), checkBackupContent);
  if (user !== id) fail("recovery_failed");
  const secret = { enc, sig };
  try {
    return { identity: await importIdentity({ id, kind: "person", device: null }, secret), secret };
  } catch (e) {
    if (e.code === "bad_key") fail("recovery_failed");
    throw e;
  }
}

export async function restoreBackup(id, code, backup) {
  const locked = readBackup(backup, BACKUP);
  const key = await recoveryKey(decodeRecoveryCode(code), locked.salt, backup.user);
  if (backup.user !== id) fail("recovery_failed");
  return openSecret(id, key, locked);
}

// ---- The same keys, locked for one passkey ----

function readPasskey(passkey) {
  const bytes = unb64Max(passkey, MAX.passkey);
  need(bytes.length > 0);
  return bytes;
}

// prf.js makes the key from what the passkey gave, and only from 32 bytes. Here nobody
// can read it, so that is all there is to check.
function checkPrf(prf) { need(prf?.algorithm?.name === "HKDF"); }

// The hash of the id: a long one would be more than some engines take here.
const passkeyKey = async (prf, salt, user, passkey) =>
  aesKey(await derive(prf, salt, framed(LABEL.passkey, utf8(user), await sha256(passkey))));

// passkey is the credential id in base64url, prf a CryptoKey for HKDF with the PRF result.
export async function createPasskeyBackup(id, passkey, prf, secret) {
  const bytes = readPasskey(passkey);
  checkPrf(prf);
  const locked = await lockSecret(id, secret, (salt) => passkeyKey(prf, salt, id, bytes));
  return { v: 1, user: id, passkey, ...locked };
}

export async function restorePasskeyBackup(id, passkey, prf, copy) {
  const locked = readBackup(copy, COPY);
  const bytes = readPasskey(copy.passkey);
  checkPrf(prf);
  const key = await passkeyKey(prf, locked.salt, copy.user, bytes);
  if (copy.user !== id || copy.passkey !== passkey) fail("recovery_failed");
  return openSecret(id, key, locked);
}

// ---- Backup of what this person has checked and seen ----

const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function checkAnchor(anchor) {
  checkFields(anchor, ANCHOR);
  need(isId(anchor.channel));
  checkEpoch(anchor.epoch);
  unb64Exact(anchor.grant, HASH);
}

function checkPin(ref, print) {
  need(isRef(ref));
  unb64Exact(print, HASH);
}

function checkPins(pins) {
  need(isObject(pins));
  for (const [ref, print] of Object.entries(pins)) checkPin(ref, print);
}

function checkState(state) {
  checkOrder(state, ["v", "user", "version", "pins", "channels"]);
  need(isId(state.user) && isCount(state.version) && Array.isArray(state.pins) && Array.isArray(state.channels));
  for (const pin of state.pins) {
    checkOrder(pin, ["ref", "fingerprint"]);
    checkPin(pin.ref, pin.fingerprint);
  }
  for (const anchor of state.channels) {
    checkOrder(anchor, ANCHOR);
    checkAnchor(anchor);
  }
  need(isAscending(state.pins.map((p) => p.ref)) && isAscending(state.channels.map((c) => c.channel)));
}

const stateInfo = (user) => framed(LABEL.stateSeal, utf8(user));

export async function sealState(identity, content) {
  checkFields(content, ["version", "pins", "channels"]);
  const { version, pins, channels } = content;
  need(isCount(version) && Array.isArray(channels));
  checkPins(pins);
  channels.forEach(checkAnchor);
  const user = identity.contact.id;
  const state = {
    v: 1, user, version,
    pins: Object.entries(pins).map(([ref, print]) => ({ ref, fingerprint: print })).sort((a, b) => byText(a.ref, b.ref)),
    channels: channels.map(({ channel, epoch, grant }) => ({ channel, epoch, grant }))
      .sort((a, b) => byText(a.channel, b.channel)),
  };
  checkState(state);
  const sealed = await hpkeSeal(identity.encPublic, stateInfo(user), toJson(state));
  if (sealed.length > MAX.state) fail("too_large");
  return { v: 1, sealed: b64(sealed), s: b64(await sign(identity, LABEL.stateSig, utf8(user), sealed)) };
}

// knownVersion is the newest one this device has seen. A new device has none, and
// can't tell when the server hands it an old backup.
export async function openState(identity, blob, knownVersion = 0) {
  need(Number.isInteger(knownVersion));
  checkVersion(blob);
  checkFields(blob, ["v", "sealed", "s"]);
  const user = identity.contact.id;
  const sealed = unb64Max(blob.sealed, MAX.state), signature = unb64Exact(blob.s, SIGNATURE);
  need(sealed.length >= POINT + TAG);
  // Anyone can lock something to a public key: only the signature says who made it.
  await verify(await importSig(identity.contact), signature, LABEL.stateSig, utf8(user), sealed);
  const state = parseCanonical(await hpkeOpen(identity, stateInfo(user), sealed), checkState);
  need(state.user === user);
  if (state.version < knownVersion) fail("rollback");
  const pins = Object.fromEntries(state.pins.map((p) => [p.ref, p.fingerprint]));
  return { version: state.version, pins, channels: state.channels };
}

// ---- Channel code ----

const CODE_PREFIX = "bdc1_";
const CODE_DATA = 16 + 4 + HASH;

const codeCheck = async (data) => (await sha256(framed(LABEL.channelCode, data))).subarray(0, 4);

export async function encodeChannelCode(anchor) {
  checkAnchor(anchor);
  const { channel, epoch, grant } = anchor;
  const id = Uint8Array.from(channel.replaceAll("-", "").match(/../g), (byte) => parseInt(byte, 16));
  const data = concat(id, uint32(epoch), unb64(grant));
  return CODE_PREFIX + b64(concat(data, await codeCheck(data)));
}

function channelCodeBytes(text) {
  try {
    return unb64Exact(text, CODE_DATA + 4);
  } catch { fail("bad_channel_code"); }
}

export async function decodeChannelCode(text) {
  if (typeof text !== "string") fail("bad_channel_code");
  const code = text.replace(/^[ \t\r\n]+/, "").replace(/[ \t\r\n]+$/, "");
  const version = /^bdc([0-9]+)/.exec(code)?.[1];
  if (version !== undefined && version !== "1") fail("unsupported_version");
  if (!code.startsWith(CODE_PREFIX)) fail("bad_channel_code");
  const bytes = channelCodeBytes(code.slice(CODE_PREFIX.length));
  const data = bytes.subarray(0, CODE_DATA);
  if (b64(await codeCheck(data)) !== b64(bytes.subarray(CODE_DATA))) fail("bad_channel_code");
  const hex = Array.from(data.subarray(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
  const epoch = new DataView(data.buffer, data.byteOffset).getUint32(16);
  if (epoch < 1 || epoch > MAX.epoch) fail("bad_channel_code");
  return { channel: hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-"), epoch, grant: b64(data.subarray(20)) };
}

// ---- Grants: a signed roster and the channel key for it ----

function checkMember(member) {
  checkOrder(member, MEMBER);
  checkContact(member);
  need(typeof member.manage === "boolean" && !(member.kind === "bot" && member.manage));
}

function checkRoster(roster) {
  need(Array.isArray(roster));
  if (roster.length > MAX.roster) fail("too_large");
  roster.forEach(checkMember);
  need(isAscending(roster.map(refOf)) && roster.some((m) => m.manage));
}

function checkGrantHeader(header) {
  checkOrder(header, GRANT);
  need(isId(header.channel) && isId(header.issuer));
  checkEpoch(header.epoch);
  need((header.epoch === 1) === (header.prev === null));
  if (header.prev !== null) unb64Exact(header.prev, HASH);
  unb64Exact(header.key_id, HASH);
  checkRoster(header.roster);
}

// A roster as the app has it, put in the order and the form that is signed.
function normalRoster(roster) {
  need(Array.isArray(roster));
  if (roster.length > MAX.roster) fail("too_large");
  const members = roster.map((m) => {
    checkFields(m, MEMBER);
    return Object.fromEntries(MEMBER.map((name) => [name, m[name]]));
  });
  members.sort((a, b) => byText(refOf(a), refOf(b)));
  checkRoster(members);
  return members;
}

// ref -> { entry, enc, sig } with the public keys ready to use.
async function importRoster(roster) {
  return new Map(await Promise.all(roster.map(async (entry) => {
    return [refOf(entry), { entry, ...await importKeys(entry) }];
  })));
}

async function parseGrant(h) {
  const bytes = unb64Max(h, MAX.grantHeader);
  const header = parseCanonical(bytes, checkGrantHeader);
  return { h, bytes, header, hash: await sha256(bytes), members: await importRoster(header.roster) };
}

// The header first: a later version may have another kind of signature or lock.
async function parseDelivery(delivery) {
  checkFields(delivery, ["h", "s", "w"]);
  const { h, s, w } = delivery;
  const grant = await parseGrant(h);
  const signature = unb64Exact(s, SIGNATURE);
  if (w !== null) unb64Exact(w, WRAP);
  return { grant, signature, wrapped: w };
}

// The issuer as the trusted members have it. Only a person who manages may issue.
function issuerIn(members, id) {
  const issuer = members.get(id); // the ref of a person is the id alone
  if (!issuer) fail([...members.values()].some((m) => m.entry.id === id) ? "bot_cannot_issue" : "issuer_not_in_roster");
  if (!issuer.entry.manage) fail("not_allowed");
  return issuer;
}

const keyId = async (key) => b64(await hkdf(key, new Uint8Array(), framed(LABEL.keyId)));

const wrapKey = async (label, hash, ref, encPublic, key) =>
  b64(await hpkeSeal(encPublic, framed(label, hash, utf8(ref)), key));

// The signature of a grant doesn't cover the locked keys, so the server could put
// one of its own there. The key id is what tells.
async function unwrapKey(identity, label, grant, wrapped) {
  const key = await hpkeOpen(identity, framed(label, grant.hash, utf8(identity.ref)), unb64(wrapped));
  if (await keyId(key) !== grant.header.key_id) fail("key_id_mismatch");
  return key;
}

// The part of an uploaded grant that one member gets.
export function forMember(upload, ref) {
  checkFields(upload, ["h", "s", "wraps"]);
  need(isObject(upload.wraps));
  return { h: upload.h, s: upload.s, w: Object.hasOwn(upload.wraps, ref) ? upload.wraps[ref] : null };
}

function checkHistory(history) {
  checkVersion(history);
  checkFields(history, HISTORY);
  need(isRef(history.to) && isId(history.issuer));
  unb64Exact(history.grant, HASH);
  unb64Exact(history.w, WRAP);
  unb64Exact(history.s, SIGNATURE);
}

const historyParts = (hash, { to, issuer, w }) => [hash, utf8(to), utf8(issuer), unb64(w)];

// ---- Messages ----

const TYPES = ["text", "task_request", "task_result"];
const ROW = ["channel", "id", "sender", "type", "reply_to", "due_at", "reassigns"]; // and mentions, a list

function checkMentions(mentions) {
  need(Array.isArray(mentions));
  if (mentions.length > MAX.mentions) fail("too_large");
  need(mentions.every(isId) && new Set(mentions).size === mentions.length);
}

function checkMessageHeader(header) {
  checkOrder(header, MESSAGE);
  need(isId(header.channel) && isId(header.id) && isId(header.sender) && isIdOrNull(header.device));
  need(isIdOrNull(header.reply_to) && isIdOrNull(header.reassigns));
  need((header.due_at === null || isTime(header.due_at)) && isTime(header.sent_at));
  checkEpoch(header.epoch);
  unb64Exact(header.grant, HASH);
  need(typeof header.type === "string" && /^[a-z0-9_]+$/.test(header.type));
  if (!TYPES.includes(header.type)) fail("unsupported_type");
  checkMentions(header.mentions);
  need(header.type === "task_request" || (header.due_at === null && header.reassigns === null));
}

function checkContent(content, header) {
  const share = isObject(content) && Object.hasOwn(content, "share");
  checkFields(content, share ? [...CONTENT, "share"] : CONTENT);
  if (!Array.isArray(content.files) || content.files.length) fail("unsupported_files");
  checkText(content.text, MAX.text);
  if (header.type !== "task_request") {
    need(content.task === null);
    if (share) checkShare(content.share, header);
    return;
  }
  checkFields(content.task, ["goal", "done_when"]);
  checkText(content.task.goal, MAX.goal);
  checkText(content.task.done_when, MAX.doneWhen);
  need(!share);
}

// The record of what a person sent to an ordinary channel. A bot has none, and is woken by none.
function checkShare(share, header) {
  need(header.type === "text" && header.device === null && !header.mentions.length);
  checkFields(share, SHARE);
  need(isId(share.channel) && isId(share.key));
  checkText(share.name, MAX.shareName);
  need(Array.isArray(share.messages) && share.messages.length > 0);
  if (share.messages.length > MAX.shared) fail("too_large");
  need(share.messages.every(isId) && new Set(share.messages).size === share.messages.length);
}

function parseEnvelope(envelope) {
  checkFields(envelope, ["h", "n", "ct", "s"]);
  const bytes = unb64Max(envelope.h, MAX.messageHeader);
  const header = parseCanonical(bytes, checkMessageHeader);
  const n = unb64Exact(envelope.n, NONCE), ct = unb64Max(envelope.ct, MAX.content + TAG);
  need(ct.length >= TAG);
  return { header, bytes, n, ct, signature: unb64Exact(envelope.s, SIGNATURE) };
}

// The smallest of 256, 512, 1024 ... that has room for this many bytes and the mark.
function paddedSize(length) {
  let size = 256;
  while (size < length + 1) size *= 2;
  return size;
}

// A ciphertext shows how long the content is, so that is only told in steps.
function pad(bytes) {
  const size = paddedSize(bytes.length);
  if (size > MAX.content) fail("too_large");
  const out = new Uint8Array(size);
  out.set(bytes);
  out[bytes.length] = 0x80;
  return out;
}

function unpad(bytes) {
  let length = bytes.length - 1;
  while (length >= 0 && bytes[length] === 0) length--;
  need(bytes[length] === 0x80 && bytes.length === paddedSize(length));
  return bytes.subarray(0, length);
}

const messageAad = (bytes) => framed(LABEL.messageAad, bytes);

const sameList = (a, b) => Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

const matchesRow = (header, senderKind, row) => isObject(row) && ROW.every((name) => header[name] === row[name])
  && sameList(header.mentions, row.mentions) && senderKind === row.sender_kind;

// ---- One person or bot in one channel ----

function checkSeen(seen) {
  need(Array.isArray(seen) && seen.every((x) => Array.isArray(x) && x.length === 3 && isRef(x[0]) && isId(x[1]) && isTime(x[2])));
}

// By sender too: otherwise another member could use up the id of someone's task first.
const seenKey = (ref, id) => `${ref} ${id}`;

function checkFork(fork) {
  if (fork === null) return;
  checkFields(fork, ["epoch", "issuer"]);
  need(isCount(fork.epoch) && isId(fork.issuer));
}

// What this device has accepted of a channel. Keep save() somewhere that lasts after
// every change: without it the device forgets what it has seen, and an old roster or
// an old task would look new. Forked (there are two rosters for one epoch, both signed
// by someone who manages) and removed are for good; only joining again with a channel
// code helps, and then with the seen of this one.
export class Channel {
  #me;
  #anchor; // { channel, epoch, grant }: the first grant to accept, known from outside the server
  #pins;
  #seen; // ref of the sender and id -> [ref, id, sent_at]
  #epochs = new Map(); // epoch -> grant as parsed, with its AES key, own wrap and the label of that
  #latest = 0;
  #pending = null; // { form, header }
  #fork = null; // { epoch, issuer } of the roster that goes against ours
  #removed = false;
  #queue = Promise.resolve();

  // Use create, join or load.
  constructor(identity, anchor, pins, seen) {
    checkPins(pins);
    checkSeen(seen);
    this.#me = identity;
    this.#anchor = anchor;
    this.#pins = new Map(Object.entries(pins));
    this.#seen = new Map(seen.map(([ref, id, sentAt]) => [seenKey(ref, id), [ref, id, sentAt]]));
  }

  static async create(identity, { channel, roster, pins = {} }) {
    need(isId(channel));
    const made = new Channel(identity, { channel, epoch: 1, grant: null }, pins, []);
    await made.#sign(normalRoster(roster), null);
    made.#anchor.grant = b64(await sha256(unb64(made.#pending.form.h)));
    return made;
  }

  // atLeast: the newest epoch this person has seen here, if any. An older code would go back.
  static async join(identity, { code, pins = {}, seen = [], atLeast = 0 }) {
    need(Number.isInteger(atLeast));
    if (code === null || code === undefined) fail("no_anchor");
    const anchor = await decodeChannelCode(code);
    if (anchor.epoch < atLeast) fail("rollback");
    return new Channel(identity, anchor, pins, seen);
  }

  get latest() { return this.#latest; }
  get oldest() { return this.#epochs.size ? Math.min(...this.#epochs.keys()) : 0; }
  get forked() { return this.#fork !== null; }
  get fork() { return structuredClone(this.#fork); }
  get removed() { return this.#removed; }
  get roster() { return this.#latest ? structuredClone(this.#epochs.get(this.#latest).header.roster) : []; }
  get pins() { return Object.fromEntries(this.#pins); }
  get seen() { return [...this.#seen.values()].map((x) => [...x]); }
  // The grant that waits for the server, always the same one. None once the channel has stopped.
  get pending() { return this.#fork || this.#removed ? null : this.#pending?.form ?? null; }

  hash(epoch) { return b64((this.#epochs.get(epoch) ?? fail("unknown_epoch")).hash); }

  async code() {
    this.#assertActive();
    return this.restartCode();
  }

  // The code to start again with after a fork: everyone joins with it, this device too.
  // Which of the rosters is right can't be told here. Compare first, outside Botdle.
  async restartCode() {
    if (this.#removed) fail("removed");
    const { header, hash } = this.#current();
    return encodeChannelCode({ channel: header.channel, epoch: header.epoch, grant: b64(hash) });
  }

  pin(ref, print) {
    checkPin(ref, print);
    this.#pins.set(ref, print);
  }

  // One change at a time: each has pauses in it, and two at once would both take
  // themselves for the next epoch. One that fails doesn't hold up those after it.
  #serial(change) {
    const result = this.#queue.then(change);
    this.#queue = result.catch(() => {});
    return result;
  }

  #assertActive() {
    if (this.#fork) fail("forked");
    if (this.#removed) fail("removed");
  }

  #current() { return this.#epochs.get(this.#latest) ?? fail("no_epoch"); }

  #assertManager(members) {
    if (!members.get(this.#me.ref)?.entry.manage) fail("not_allowed");
  }

  // -- Signing a new epoch

  // roster: contacts with manage. Gives what to upload; accept it here only after the
  // server has taken it. Save first, so that a retry sends the same one.
  prepareGrant(roster) { return this.#serial(() => this.#prepareGrant(roster)); }

  async #prepareGrant(roster) {
    this.#assertActive();
    const next = normalRoster(roster);
    if (this.#pending) {
      if (JSON.stringify(next) !== JSON.stringify(this.#pending.header.roster)) fail("grant_pending");
      return this.#pending.form;
    }
    const current = this.#current();
    this.#assertManager(current.members);
    return this.#sign(next, current);
  }

  // Only when the server has said that it won't take the pending one. Two signed rosters
  // for one epoch are then around, and a server that kept the first can stop the channel with it.
  dropPending() {
    return this.#serial(async () => {
      this.#assertActive();
      this.#current(); // without an epoch it is the start of the channel: create another
      this.#pending = null;
    });
  }

  async #sign(roster, current) {
    const members = await importRoster(roster);
    if (!current) this.#assertManager(members);
    const own = members.get(this.#me.ref);
    if (own && !sameKeys(own.entry, this.#me.contact)) fail("own_key_mismatch");
    await this.#assertVerified(members, current);
    const key = random(KEY);
    const header = {
      v: 1, channel: this.#anchor.channel, epoch: this.#latest + 1, prev: current && b64(current.hash),
      key_id: await keyId(key), roster, issuer: this.#me.contact.id,
    };
    checkGrantHeader(header);
    const bytes = toJson(header), hash = await sha256(bytes);
    if (bytes.length > MAX.grantHeader) fail("too_large");
    const wraps = await Promise.all([...members].map(async ([ref, { enc }]) =>
      [ref, await wrapKey(LABEL.grantWrap, hash, ref, enc, key)]));
    const s = b64(await sign(this.#me, LABEL.grantSig, bytes));
    this.#pending = { form: { h: b64(bytes), s, wraps: Object.fromEntries(wraps) }, header };
    return this.#pending.form;
  }

  // Everyone who is new or has new keys must have been verified by this person. Someone
  // unchanged needn't be, but a grant that goes against a pin could never be accepted here.
  async #assertVerified(members, current) {
    for (const [ref, { entry }] of members) {
      const before = current ? current.members.get(ref)?.entry : ref === this.#me.ref && entry;
      const unchanged = before && sameKeys(before, entry);
      const pinned = this.#pins.get(ref);
      if (unchanged && pinned === undefined) continue;
      if (pinned !== await printOf(entry)) fail(unchanged ? "fingerprint_mismatch" : "not_verified");
    }
  }

  // -- Accepting epochs

  // The checks are in the order of section 3.3.
  accept(delivery) { return this.#serial(() => this.#accept(delivery)); }

  async #accept(delivery) {
    const { grant, signature, wrapped } = await parseDelivery(delivery);
    const { header, members } = grant;
    this.#assertActive();
    if (header.channel !== this.#anchor.channel) fail("wrong_channel");
    const known = this.#epochs.get(header.epoch);
    const trusted = this.#trustedFor(grant, known);
    if (trusted) await verify(issuerIn(trusted, header.issuer).sig, signature, LABEL.grantSig, grant.bytes);
    // From here on it is certain that someone who managed then signed it. Someone who has
    // left can't stop the channel, but this may also be the half that our roster left out.
    if (known && !this.#current().members.get(header.issuer)?.entry.manage) fail("other_roster");
    if (known) this.#stop("fork", header);
    if (trusted && header.prev !== b64(this.#current().hash)) this.#stop("prev_mismatch", header);
    for (const [ref, { entry }] of members) {
      if (this.#pins.has(ref) && this.#pins.get(ref) !== await printOf(entry)) fail("fingerprint_mismatch");
    }
    const own = members.get(this.#me.ref);
    if (!own) { this.#removed = true; fail("removed"); }
    if (!sameKeys(own.entry, this.#me.contact)) fail("own_key_mismatch");
    const epoch = await this.#openEpoch(grant, wrapped, LABEL.grantWrap);
    this.#epochs.set(header.epoch, epoch);
    this.#latest = header.epoch;
    this.#pending = null; // it was for this epoch: either this very one, or someone else was first
  }

  // The members whose signature counts for this grant. None for the first one: the
  // channel code vouches for all of it, and whoever signed it may have left with it.
  #trustedFor({ header, hash }, known) {
    if (!this.#latest) {
      if (header.epoch !== this.#anchor.epoch || b64(hash) !== this.#anchor.grant) fail("anchor_mismatch");
      return null;
    }
    if (known) {
      // Another roster for an epoch we have. The channel code has settled everything up to
      // its own epoch, or a channel that has split could never be started again.
      const settled = header.epoch <= this.#anchor.epoch;
      if (b64(hash) === b64(known.hash) || settled) fail("rollback");
      return this.#epochs.get(header.epoch - 1).members;
    }
    if (header.epoch < this.#latest) fail("rollback");
    if (header.epoch > this.#latest + 1) fail("epoch_gap");
    return this.#current().members;
  }

  #stop(code, { epoch, issuer }) {
    this.#fork = { epoch, issuer };
    fail(code);
  }

  async #openEpoch(grant, wrapped, label) {
    if (wrapped === null) fail("no_wrap");
    const key = await aesKey(await unwrapKey(this.#me, label, grant, wrapped));
    return { ...grant, key, wrapped, label };
  }

  // -- Keys of older epochs

  // Locks the key of an older epoch to a person in the current roster.
  makeHistory(epoch, toRef) { return this.#serial(() => this.#makeHistory(epoch, toRef)); }

  async #makeHistory(epoch, toRef) {
    this.#assertActive();
    const current = this.#current();
    this.#assertManager(current.members);
    const to = current.members.get(toRef) ?? fail("not_in_roster");
    if (to.entry.kind !== "person") fail("not_allowed");
    const old = this.#epochs.get(epoch) ?? fail("unknown_epoch");
    const key = await unwrapKey(this.#me, old.label, old, old.wrapped);
    const w = await wrapKey(LABEL.historyWrap, old.hash, toRef, to.enc, key);
    const history = { v: 1, grant: b64(old.hash), to: toRef, issuer: this.#me.contact.id, w };
    return { ...history, s: b64(await sign(this.#me, LABEL.historySig, ...historyParts(old.hash, history))) };
  }

  // Takes the epoch just before the oldest one here. That is proven by the hash in the
  // one after it, but whoever signed that could have put any hash there: channel and
  // number are checked as well. Without history the key is the one the grant itself had for this member.
  acceptHistory(delivery, history = null) { return this.#serial(() => this.#acceptHistory(delivery, history)); }

  async #acceptHistory(delivery, history) {
    const { grant, wrapped } = await parseDelivery(delivery);
    if (history !== null) checkHistory(history);
    this.#assertActive();
    const current = this.#current();
    if (grant.header.channel !== this.#anchor.channel) fail("wrong_channel");
    if (grant.header.epoch !== this.oldest - 1) fail("epoch_gap"); // so never one that is here already
    if (b64(grant.hash) !== this.#epochs.get(this.oldest).header.prev) fail("prev_mismatch");
    if (history !== null) await this.#checkHistoryFor(grant, history, current);
    const epoch = history === null
      ? await this.#openEpoch(grant, wrapped, LABEL.grantWrap)
      : await this.#openEpoch(grant, history.w, LABEL.historyWrap);
    this.#epochs.set(grant.header.epoch, epoch);
  }

  async #checkHistoryFor(grant, history, current) {
    if (history.grant !== b64(grant.hash) || history.to !== this.#me.ref) fail("wrong_history");
    const issuer = issuerIn(current.members, history.issuer);
    await verify(issuer.sig, unb64(history.s), LABEL.historySig, ...historyParts(grant.hash, history));
  }

  // -- Messages

  // In turn with accept(), so that nothing is written with the old key once that is done.
  seal(fields, content) { return this.#serial(() => this.#seal(fields, content)); }

  async #seal(fields, content) {
    this.#assertActive();
    const current = this.#current();
    checkKnown(fields, SEAL);
    checkKnown(content, [...CONTENT, "share"]);
    const { id, type, reply_to = null, mentions = [], due_at = null, reassigns = null, sent_at } = fields;
    const { text, task = null, files = [] } = content;
    const header = {
      v: 1, channel: current.header.channel, epoch: current.header.epoch, grant: b64(current.hash),
      id: id ?? globalThis.crypto.randomUUID(), sender: this.#me.contact.id, device: this.#me.contact.device,
      type, reply_to, mentions, due_at, reassigns, sent_at: sent_at ?? new Date().toISOString(),
    };
    checkMessageHeader(header);
    // Left out, not null: a message without a share is written as it always was.
    const inside = { text, task, files, ...(Object.hasOwn(content, "share") ? { share: content.share } : {}) };
    checkContent(inside, header);
    const bots = new Set(current.header.roster.filter((m) => m.kind === "bot").map((m) => m.id));
    if (!mentions.every((bot) => bots.has(bot))) fail("mention_not_in_roster");
    const bytes = toJson(header), plain = pad(toJson(inside)), n = random(NONCE);
    if (bytes.length > MAX.messageHeader) fail("too_large");
    const ct = await encrypt(current.key, n, plain, messageAad(bytes));
    const s = await sign(this.#me, LABEL.messageSig, bytes, n, ct);
    return { h: b64(bytes), n: b64(n), ct: b64(ct), s: b64(s) };
  }

  // Reads a message. row is what the database says about it, which must be the same as
  // what was signed. stale: from an epoch before the newest one. verified: whether the
  // sender's keys in that epoch are the ones this person checked, null if none were.
  async open(row, envelope) {
    const message = parseEnvelope(envelope);
    const { header, bytes, n, ct, signature } = message;
    if (header.channel !== this.#anchor.channel) fail("wrong_channel");
    const epoch = this.#epochs.get(header.epoch) ?? fail("unknown_epoch");
    const sender = epoch.members.get(refName(header.sender, header.device)) ?? fail("sender_not_in_roster");
    await verify(sender.sig, signature, LABEL.messageSig, bytes, n, ct);
    // After the signature: so this really is a member who goes by another roster.
    if (header.grant !== b64(epoch.hash)) fail("grant_mismatch");
    const senderKind = sender.entry.kind;
    if (!matchesRow(header, senderKind, row)) fail("row_mismatch");
    const plain = await decrypt(epoch.key, n, ct, "decrypt_failed", messageAad(bytes));
    const { value: content } = parseJson(unpad(plain));
    checkContent(content, header);
    const pinned = this.#pins.get(refOf(sender.entry));
    const verified = pinned === undefined ? null : pinned === await printOf(sender.entry);
    return { header, content, senderKind, stale: header.epoch !== this.#latest, verified };
  }

  // Reads a message that a bot is about to act on, which succeeds once for each. Save
  // before acting, or the same task could be done again after a restart.
  handle(row, envelope, options) { return this.#serial(() => this.#handle(row, envelope, options)); }

  async #handle(row, envelope, { now = Date.now(), humanOnly = false } = {}) {
    need(Number.isFinite(now)); // anything else would pass as neither too old nor from the future
    this.#assertActive();
    const message = await this.open(row, envelope);
    const { header, senderKind, stale } = message;
    const age = now - Date.parse(header.sent_at);
    if (stale) fail("stale_epoch");
    if (!header.mentions.includes(this.#me.contact.id)) fail("not_addressed");
    if (humanOnly && senderKind !== "person") fail("human_only");
    if (age >= 7 * DAY) fail("too_old");
    if (age <= -DAY) fail("from_future");
    const ref = refName(header.sender, header.device), key = seenKey(ref, header.id);
    if (this.#seen.has(key)) fail("replay");
    this.#forgetSeen(now);
    this.#seen.set(key, [ref, header.id, header.sent_at]);
    return message;
  }

  // Those that would be refused as too old anyway.
  #forgetSeen(now) {
    for (const [key, [, , sentAt]] of this.#seen) if (now - Date.parse(sentAt) > 7 * DAY) this.#seen.delete(key);
  }

  // -- Keeping it on this device

  // Has the keys only as they were locked to this member.
  save() {
    const epochs = [...this.#epochs.values()].sort((a, b) => a.header.epoch - b.header.epoch);
    return structuredClone({
      v: 1, ref: this.#me.ref, anchor: this.#anchor, pins: this.pins,
      epochs: epochs.map(({ h, wrapped, label }) => ({ h, w: wrapped, history: label === LABEL.historyWrap })),
      pending: this.#pending?.form ?? null, fork: this.fork, removed: this.#removed, seen: this.seen,
    });
  }

  // Checks everything again. Something broken is an error: starting afresh in silence
  // would forget what was seen.
  static async load(identity, saved) {
    checkVersion(saved);
    checkFields(saved, SAVED);
    checkAnchor(saved.anchor);
    checkFork(saved.fork);
    need(typeof saved.removed === "boolean" && Array.isArray(saved.epochs));
    if (saved.ref !== identity.ref) fail("own_key_mismatch");
    const { channel, epoch, grant } = saved.anchor;
    const loaded = new Channel(identity, { channel, epoch, grant }, saved.pins, saved.seen);
    await loaded.#loadEpochs(saved.epochs);
    await loaded.#loadPending(saved.pending);
    loaded.#fork = structuredClone(saved.fork);
    loaded.#removed = saved.removed;
    return loaded;
  }

  async #loadEpochs(list) {
    for (const item of list) {
      checkFields(item, ["h", "w", "history"]);
      need(typeof item.history === "boolean");
      unb64Exact(item.w, WRAP);
      const grant = await parseGrant(item.h);
      const { channel, epoch, prev } = grant.header;
      if (channel !== this.#anchor.channel) fail("wrong_channel");
      if (this.#latest && epoch !== this.#latest + 1) fail("epoch_gap");
      if (this.#latest && prev !== b64(this.#current().hash)) fail("prev_mismatch");
      const label = item.history ? LABEL.historyWrap : LABEL.grantWrap;
      this.#epochs.set(epoch, await this.#openEpoch(grant, item.w, label));
      this.#latest = epoch;
    }
    const first = this.#epochs.get(this.#anchor.epoch);
    if (this.#latest && (!first || b64(first.hash) !== this.#anchor.grant)) fail("anchor_mismatch");
  }

  async #loadPending(form) {
    if (form === null) return;
    checkFields(form, ["h", "s", "wraps"]);
    const { header, bytes, hash, members } = await parseGrant(form.h);
    const refs = [...members.keys()];
    checkFields(form.wraps, refs);
    for (const ref of refs) unb64Exact(form.wraps[ref], WRAP);
    if (header.channel !== this.#anchor.channel) fail("wrong_channel");
    const before = this.#latest ? this.#current() : null;
    if (header.epoch !== this.#latest + 1) fail("epoch_gap");
    if (header.prev !== (before && b64(before.hash))) fail("prev_mismatch");
    if (!before && b64(hash) !== this.#anchor.grant) fail("anchor_mismatch");
    need(header.issuer === this.#me.contact.id);
    await verify(await importSig(this.#me.contact), unb64Exact(form.s, SIGNATURE), LABEL.grantSig, bytes);
    this.#pending = { form: structuredClone(form), header };
  }
}
