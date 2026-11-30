import {
  fingerprintPublicKey,
  generateIdentityKeyPair,
  type IdentityAlgorithm,
  type IdentityKeyPair,
} from "@zerocloud/shared";

export type StoredIdentity = IdentityKeyPair & { fingerprint: string };
type IdentityRecord = {
  id: string;
  algorithm: IdentityAlgorithm;
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicKeyRaw: ArrayBuffer;
  fingerprint: string;
};
type ActiveIdentityRecord = { id: "active-identity"; fingerprint: string };

const DATABASE_NAME = "zerocloud-identity";
const STORE_NAME = "records";
const PINS_STORE_NAME = "workspace-member-pins";
const VERIFIED_CHANGE_EVENT = "zerocloud:verified-peers-changed";
let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 3);
    request.onupgradeneeded = (event) => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) {
        request.result.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
      if (!request.result.objectStoreNames.contains(PINS_STORE_NAME)) {
        request.result.createObjectStore(PINS_STORE_NAME, { keyPath: ["workspaceId", "userId"] });
      }
      if ((event as IDBVersionChangeEvent).oldVersion < 3) {
        const store = request.transaction?.objectStore(STORE_NAME);
        const legacyRequest = store?.get("identity");
        if (legacyRequest && store) {
          legacyRequest.onsuccess = () => {
            const legacy = legacyRequest.result as IdentityRecord | undefined;
            if (!legacy) return;
            legacy.id = legacy.fingerprint;
            store.put(legacy);
            store.put({ id: "active-identity", fingerprint: legacy.fingerprint } satisfies ActiveIdentityRecord);
            store.delete("identity");
          };
        }
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(request.error ?? new Error("Could not open identity database"));
    request.onblocked = () =>
      reject(new Error("Identity database upgrade is blocked"));
  });
  return databasePromise;
}

export type WorkspaceMemberPin = {
  workspaceId: string;
  userId: string;
  fingerprint: string;
  publicKey: string;
};

export type PinResult = "pinned" | "match" | "mismatch" | "invalid";

export async function pinWorkspaceMemberKey(
  candidate: WorkspaceMemberPin,
): Promise<PinResult> {
  let actual: string;
  try {
    actual = await fingerprintPublicKey(
      Uint8Array.from(atob(candidate.publicKey), (char) => char.charCodeAt(0)),
    );
  } catch {
    return "invalid";
  }
  if (actual !== candidate.fingerprint) return "invalid";
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(PINS_STORE_NAME, "readwrite");
    const store = transaction.objectStore(PINS_STORE_NAME);
    const request = store.get([candidate.workspaceId, candidate.userId]);
    let result: PinResult = "pinned";
    request.onsuccess = () => {
      const existing = request.result as WorkspaceMemberPin | undefined;
      if (!existing) store.add(candidate);
      else result = existing.fingerprint === candidate.fingerprint && existing.publicKey === candidate.publicKey ? "match" : "mismatch";
    };
    request.onerror = () => reject(request.error ?? new Error("Could not read member key pin"));
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not store member key pin"));
    transaction.onabort = () => reject(transaction.error ?? new Error("Member key pin operation was aborted"));
  });
}

export async function confirmWorkspaceMemberKeyPinUpdate(
  candidate: WorkspaceMemberPin,
): Promise<void> {
  const result = await pinWorkspaceMemberKey(candidate);
  if (result === "invalid") throw new Error("Member public key fingerprint is invalid");
  if (result === "mismatch") {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(PINS_STORE_NAME, "readwrite");
      transaction.objectStore(PINS_STORE_NAME).put(candidate);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Could not update member key pin"));
      transaction.onabort = () => reject(transaction.error ?? new Error("Member key pin update was aborted"));
    });
  }
}

async function readRecord<T>(id: string): Promise<T | undefined> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () =>
      reject(request.error ?? new Error("Could not read identity data"));
  });
}

export async function getOrCreateIdentity(
  forceP256 = false,
): Promise<StoredIdentity> {
  const active = await loadExistingIdentity();
  if (active) return active;
  const pair = await generateIdentityKeyPair(forceP256);
  const fingerprint = await fingerprintPublicKey(pair.publicKeyRaw);
  await saveIdentity({ ...pair, fingerprint });
  await setActiveIdentity(fingerprint);
  return { ...pair, fingerprint };
}

export async function loadExistingIdentity(): Promise<StoredIdentity | null> {
  const active = await readRecord<ActiveIdentityRecord>("active-identity");
  if (!active) return null;
  const record = await readRecord<IdentityRecord>(active.fingerprint);
  return record ? toStoredIdentity(record) : null;
}

export async function loadIdentityByFingerprint(fingerprint: string): Promise<StoredIdentity | null> {
  const record = await readRecord<IdentityRecord>(fingerprint);
  return record ? toStoredIdentity(record) : null;
}

export async function saveIdentity(identity: StoredIdentity): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put({
      id: identity.fingerprint,
      algorithm: identity.algorithm,
      privateKey: identity.privateKey,
      publicKey: identity.publicKey,
      publicKeyRaw: identity.publicKeyRaw.slice().buffer as ArrayBuffer,
      fingerprint: identity.fingerprint,
    } satisfies IdentityRecord);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save browser identity"));
    transaction.onabort = () => reject(transaction.error ?? new Error("Saving browser identity was aborted"));
  });
}

export async function setActiveIdentity(fingerprint: string): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const lookup = store.get(fingerprint);
    lookup.onsuccess = () => {
      if (!lookup.result) { transaction.abort(); return; }
      store.put({ id: "active-identity", fingerprint } satisfies ActiveIdentityRecord);
    };
    lookup.onerror = () => reject(lookup.error ?? new Error("Could not activate browser identity"));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not activate browser identity"));
    transaction.onabort = () => reject(transaction.error ?? new Error("Identity activation was aborted"));
  });
}

export async function clearActiveIdentity(): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete("active-identity");
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not clear active browser identity"));
  });
}

function toStoredIdentity(record: IdentityRecord): StoredIdentity {
  return {
    algorithm: record.algorithm,
    privateKey: record.privateKey,
    publicKey: record.publicKey,
    publicKeyRaw: new Uint8Array(record.publicKeyRaw),
    fingerprint: record.fingerprint,
  };
}

export async function loadVerifiedFingerprints(): Promise<Set<string>> {
  const record = await readRecord<{ id: "verified"; fingerprints: string[] }>(
    "verified",
  );
  return new Set(record?.fingerprints ?? []);
}

export async function saveVerifiedFingerprint(
  fingerprint: string,
): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get("verified");
    request.onsuccess = () => {
      const existing = request.result as { fingerprints?: string[] } | undefined;
      const fingerprints = new Set(existing?.fingerprints ?? []);
      fingerprints.add(fingerprint);
      store.put({ id: "verified", fingerprints: [...fingerprints] });
    };
    request.onerror = () => reject(request.error ?? new Error("Could not read verified fingerprints"));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save verified fingerprint"));
    transaction.onabort = () => reject(transaction.error ?? new Error("Saving verified fingerprint was aborted"));
  });
  notifyVerifiedPeersChanged();
}

export async function removeVerifiedFingerprint(fingerprint: string): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get("verified");
    request.onsuccess = () => {
      const existing = request.result as { fingerprints?: string[] } | undefined;
      store.put({ id: "verified", fingerprints: (existing?.fingerprints ?? []).filter((item) => item !== fingerprint) });
    };
    request.onerror = () => reject(request.error ?? new Error("Could not read verified fingerprints"));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not remove verified fingerprint"));
    transaction.onabort = () => reject(transaction.error ?? new Error("Removing verified fingerprint was aborted"));
  });
  notifyVerifiedPeersChanged();
}

export function subscribeVerifiedPeersChanged(callback: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(VERIFIED_CHANGE_EVENT, callback);
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(VERIFIED_CHANGE_EVENT);
  if (channel) channel.onmessage = callback;
  return () => { window.removeEventListener(VERIFIED_CHANGE_EVENT, callback); channel?.close(); };
}

function notifyVerifiedPeersChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(VERIFIED_CHANGE_EVENT));
  if (typeof BroadcastChannel !== "undefined") {
    const channel = new BroadcastChannel(VERIFIED_CHANGE_EVENT);
    channel.postMessage("changed");
    channel.close();
  }
}

export async function resetIdentity(fingerprint?: string): Promise<void> {
  const database = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const activeRequest = store.get("active-identity");
    activeRequest.onsuccess = () => {
      const active = activeRequest.result as ActiveIdentityRecord | undefined;
      const remove = fingerprint ?? active?.fingerprint;
      if (remove) store.delete(remove);
      if (!fingerprint || active?.fingerprint === fingerprint) store.delete("active-identity");
    };
    activeRequest.onerror = () => reject(activeRequest.error ?? new Error("Could not find active browser identity"));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("Could not reset identity"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("Resetting identity was aborted"));
  });
}
