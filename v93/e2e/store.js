// Keeps identities and what Channel.save() gives in this browser's IndexedDB. The
// private keys go in as they are: usable from here, but not to be read out.
// Each call has everything it needs before its transaction starts, since one ends by
// itself as soon as it has to wait for something else.
const NAME = "botdle-e2e";
const IDENTITIES = "identities"; // user id -> identity
const CHANNELS = "channels"; // [user id, channel id] -> { revision, saved }
const REMEMBERED = "remembered"; // user id -> what stays after signing out, see signOut
const ALL = [IDENTITIES, CHANNELS, REMEMBERED];

// Another tab has saved this channel since it was loaded here, or signed this person out.
// Load it again and do the change anew. Don't send what was made from the old one.
export class StaleError extends Error {
  constructor() {
    super("the channel was changed elsewhere");
    this.name = "StaleError";
  }
}

function openDatabase() {
  return new Promise((done, failed) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => {
      for (const name of ALL) request.result.createObjectStore(name);
    };
    request.onsuccess = () => done(request.result);
    request.onerror = () => failed(request.error);
  });
}

// Runs work(store by name) in one transaction. Done only once it is really written:
// a bot message may be acted on after its save, and signOut() must not promise too early.
async function transact(mode, work) {
  const database = await openDatabase();
  try {
    return await new Promise((done, failed) => {
      const transaction = database.transaction(ALL, mode, { durability: "strict" });
      transaction.oncomplete = () => done(result());
      transaction.onabort = () => failed(transaction.error);
      const result = work((name) => transaction.objectStore(name));
    });
  } finally {
    database.close();
  }
}

// All channels of one person: a list sorts after any text.
const channelsOf = (userId) => IDBKeyRange.bound([userId], [userId, []]);

export const saveIdentity = (identity) => transact("readwrite", (store) => {
  store(IDENTITIES).put(identity, identity.contact.id);
  return () => undefined;
});

export const loadIdentity = (userId) => transact("readonly", (store) => {
  const found = store(IDENTITIES).get(userId);
  return () => found.result ?? null;
});

// Whose keys are here: for the login page, where nobody is signed in.
export const identityOwners = () => transact("readonly", (store) => {
  const found = store(IDENTITIES).getAllKeys();
  return () => found.result;
});

// revision: what loadChannels() or the last saveChannel() gave, null for a new channel.
// Gives the next one, a random one: numbers would start again after signing out, and
// then an old tab could have the right one. Two tabs would otherwise each sign a roster for the same epoch, or
// the slower one would undo that the channel has stopped.
export async function saveChannel(userId, channelId, saved, revision) {
  const next = globalThis.crypto.randomUUID();
  const written = await transact("readwrite", (store) => {
    const key = [userId, channelId];
    const owner = store(IDENTITIES).getKey(userId), before = store(CHANNELS).get(key);
    let fits = false;
    before.onsuccess = () => {
      fits = owner.result !== undefined && (before.result?.revision ?? null) === revision;
      if (fits) store(CHANNELS).put({ revision: next, saved }, key);
    };
    return () => fits;
  });
  if (!written) throw new StaleError();
  return next;
}

// Ask this after seal(), before sending: it doesn't save, so a tab that is behind would
// not notice that it wrote with the key of an epoch that is over.
export const isCurrent = (userId, channelId, revision) => transact("readonly", (store) => {
  const found = store(CHANNELS).get([userId, channelId]);
  return () => found.result !== undefined && found.result.revision === revision;
});

// channel id -> { revision, saved }
export const loadChannels = (userId) => transact("readonly", (store) => {
  const keys = store(CHANNELS).getAllKeys(channelsOf(userId));
  const found = store(CHANNELS).getAll(channelsOf(userId));
  return () => new Map(keys.result.map(([, channelId], i) => [channelId, found.result[i]]));
});

function removeKeys(store, userId) {
  store(IDENTITIES).delete(userId);
  store(CHANNELS).delete(channelsOf(userId));
}

// Removes this person's private keys and channels, and keeps in the same step what the
// server could lie about at the next sign-in. channels: [{ channel, revision, stopped }]
// for every one that is stored; state: from sealState(). What stays has no keys, and
// nothing here needs the network. A tab that is behind gets a StaleError: it would leave
// an old record. Someone who has signed out already keeps the record from then, and so does
// a channel in it that this device hasn't joined again since.
export async function signOut(userId, { channels, state }) {
  const done = await transact("readwrite", (store) => {
    const owner = store(IDENTITIES).getKey(userId);
    const keys = store(CHANNELS).getAllKeys(channelsOf(userId)), found = store(CHANNELS).getAll(channelsOf(userId));
    const before = store(REMEMBERED).get(userId);
    let fits = true;
    before.onsuccess = () => {
      if (owner.result === undefined) return;
      const given = new Map(channels.map((c) => [c.channel, c.revision]));
      fits = given.size === keys.result.length
        && keys.result.every(([, channel], i) => given.get(channel) === found.result[i].revision);
      if (!fits) return;
      const absent = (before.result?.channels ?? []).filter((c) => !given.has(c.channel));
      const present = channels.map(({ channel, stopped }) => ({ channel, stopped }));
      store(REMEMBERED).put({ channels: [...absent, ...present], state }, userId);
      removeKeys(store, userId);
    };
    return () => fits;
  });
  if (!done) throw new StaleError();
}

export const loadRemembered = (userId) => transact("readonly", (store) => {
  const found = store(REMEMBERED).get(userId);
  return () => found.result ?? null;
});

// Removes everything, also what signOut() keeps. After this the device is like a new one,
// which can't tell an old roster from the newest.
export const forget = (userId) => transact("readwrite", (store) => {
  removeKeys(store, userId);
  store(REMEMBERED).delete(userId);
  return () => undefined;
});
