import { beforeEach, describe, expect, it } from "vitest";
import { useNearbyStore } from "./nearby-store";

const peer = { peerId: "00000000-0000-4000-8000-000000000001", alias: "Test Peer", fingerprint: "a".repeat(64), keyAlg: "X25519" as const };

describe("Nearby discovery sources", () => {
  beforeEach(() => useNearbyStore.getState().reset());

  it("merges source joins idempotently and removes a peer only after its final source", () => {
    const store = useNearbyStore.getState();
    store.addPeerSource(peer, "network");
    store.addPeerSource(peer, "room");
    store.addPeerSource(peer, "room");
    expect(useNearbyStore.getState().peers[peer.peerId]?.sources).toEqual(["network", "room"]);
    expect(useNearbyStore.getState().removePeerSource(peer.peerId, "room")).toBe(false);
    expect(useNearbyStore.getState().peers[peer.peerId]?.sources).toEqual(["network"]);
    expect(useNearbyStore.getState().removePeerSource(peer.peerId, "network")).toBe(true);
    expect(useNearbyStore.getState().peers[peer.peerId]).toBeUndefined();
  });

  it("reconciles one source without dropping peers from the other", () => {
    const store = useNearbyStore.getState();
    store.addPeerSource(peer, "network");
    store.setPeersForSource([peer], "room");
    store.setPeersForSource([], "network");
    expect(useNearbyStore.getState().peers[peer.peerId]?.sources).toEqual(["room"]);
  });
});
