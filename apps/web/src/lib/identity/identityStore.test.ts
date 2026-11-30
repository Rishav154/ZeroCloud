import "fake-indexeddb/auto";
import { beforeAll, describe, expect, it } from "vitest";
import { generateIdentityKeyPair, fingerprintPublicKey } from "@zerocloud/shared";
import {
  confirmWorkspaceMemberKeyPinUpdate,
  pinWorkspaceMemberKey,
  clearActiveIdentity,
  loadExistingIdentity,
  loadIdentityByFingerprint,
  resetIdentity,
  saveIdentity,
  saveVerifiedFingerprint,
  loadVerifiedFingerprints,
  removeVerifiedFingerprint,
  setActiveIdentity,
} from "./identityStore";

const workspaceId = "1b81ed69-7e3b-4f9d-a726-83f6572cb67b";
const userId = "c6b8f79d-9082-4f41-9d38-224f34d6b36b";
let legacyFingerprint = "";

beforeAll(async () => {
  const pair = await generateIdentityKeyPair();
  legacyFingerprint = await fingerprintPublicKey(pair.publicKeyRaw);
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("zerocloud-identity", 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("records", { keyPath: "id" });
      request.result.createObjectStore("workspace-member-pins", { keyPath: ["workspaceId", "userId"] });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction("records", "readwrite");
    transaction.objectStore("records").put({
      id: "identity", algorithm: pair.algorithm, privateKey: pair.privateKey,
      publicKey: pair.publicKey, publicKeyRaw: pair.publicKeyRaw.slice().buffer,
      fingerprint: legacyFingerprint,
    });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
});

async function candidate(): Promise<{ workspaceId: string; userId: string; fingerprint: string; publicKey: string }> {
  const pair = await generateIdentityKeyPair();
  return {
    workspaceId,
    userId,
    fingerprint: await fingerprintPublicKey(pair.publicKeyRaw),
    publicKey: Buffer.from(pair.publicKeyRaw).toString("base64"),
  };
}

describe("workspace member key pins", () => {
  it("pins the first valid key, matches it later, and rejects an unconfirmed change", async () => {
    const first = await candidate();
    expect(await pinWorkspaceMemberKey(first)).toBe("pinned");
    expect(await pinWorkspaceMemberKey(first)).toBe("match");
    const replacement = await candidate();
    expect(await pinWorkspaceMemberKey(replacement)).toBe("mismatch");
    await confirmWorkspaceMemberKeyPinUpdate(replacement);
    expect(await pinWorkspaceMemberKey(replacement)).toBe("match");
  });

  it("rejects a directory fingerprint that does not match its public key", async () => {
    const value = await candidate();
    expect(await pinWorkspaceMemberKey({ ...value, fingerprint: "0".repeat(64) })).toBe("invalid");
  });
});

describe("multiple browser identities", () => {
  it("migrates the previous single identity slot", async () => {
    expect((await loadExistingIdentity())?.fingerprint).toBe(legacyFingerprint);
    expect(await loadIdentityByFingerprint(legacyFingerprint)).not.toBeNull();
  });

  it("keeps accounts separate, preserves entries on sign out, and removes only one identity", async () => {
    const firstPair = await generateIdentityKeyPair();
    const first = { ...firstPair, fingerprint: await fingerprintPublicKey(firstPair.publicKeyRaw) };
    const secondPair = await generateIdentityKeyPair();
    const second = { ...secondPair, fingerprint: await fingerprintPublicKey(secondPair.publicKeyRaw) };
    await saveIdentity(first);
    await saveIdentity(second);
    await setActiveIdentity(first.fingerprint);
    expect((await loadExistingIdentity())?.fingerprint).toBe(first.fingerprint);
    await setActiveIdentity(second.fingerprint);
    expect((await loadExistingIdentity())?.fingerprint).toBe(second.fingerprint);
    await clearActiveIdentity();
    expect(await loadExistingIdentity()).toBeNull();
    expect(await loadIdentityByFingerprint(first.fingerprint)).not.toBeNull();
    expect(await loadIdentityByFingerprint(second.fingerprint)).not.toBeNull();
    await setActiveIdentity(second.fingerprint);
    await resetIdentity(second.fingerprint);
    expect(await loadIdentityByFingerprint(second.fingerprint)).toBeNull();
    expect(await loadIdentityByFingerprint(first.fingerprint)).not.toBeNull();
  });
});

describe("verified peers", () => {
  it("stores and removes a fingerprint without disturbing other verifications", async () => {
    const first = "a".repeat(64);
    const second = "b".repeat(64);
    await saveVerifiedFingerprint(first);
    await saveVerifiedFingerprint(second);
    await removeVerifiedFingerprint(first);
    expect(await loadVerifiedFingerprints()).toEqual(new Set([second]));
  });
});
