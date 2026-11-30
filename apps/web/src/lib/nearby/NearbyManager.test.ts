import { afterEach, describe, expect, it, vi } from "vitest";
import { NearbyManager, classifyNearbyCandidateType, shouldRejectLargeRelayedRoomFile } from "./NearbyManager";
import type { StoredIdentity } from "../identity/identityStore";

describe("NearbyManager connection requests", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("fails after ten seconds without an offer and retries with a new request", () => {
    vi.useFakeTimers();
    vi.stubGlobal("RTCPeerConnection", vi.fn(() => ({ close: vi.fn() })));
    const sent: Array<{ type: string; to: string; data: unknown }> = [];
    const manager = new NearbyManager({} as unknown as StoredIdentity, (message) => { sent.push(message); return true; });
    const smaller = "00000000-0000-4000-8000-000000000001";
    manager.localPeerId = "00000000-0000-4000-8000-000000000002";
    manager.enable([{ peerId: smaller, alias: "Bronze Locust", fingerprint: "a".repeat(64), keyAlg: "P-256" }]);
    const states: string[] = [];
    manager.events.on("peer", (peer) => states.push(peer.state));
    manager.connect(smaller);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.data).toEqual({ kind: "connect-request" });
    vi.advanceTimersByTime(10_000);
    expect(states).toContain("failed");
    expect(manager.connect(smaller)).toBeUndefined();
    manager.updateDirectory([{ peerId: smaller, alias: "Bronze Locust", fingerprint: "a".repeat(64), keyAlg: "P-256" }]);
    manager.connect(smaller);
    expect(sent).toHaveLength(2);
    manager.disable();
  });
});

describe("Nearby ICE candidate classification", () => {
  const stats = (remoteType: string, selected = true): RTCStatsReport => new Map<string, unknown>([
    ["pair", { id: "pair", type: "candidate-pair", selected, localCandidateId: "local", remoteCandidateId: "remote" }],
    ["local", { id: "local", type: "local-candidate", candidateType: "host" }],
    ["remote", { id: "remote", type: "remote-candidate", candidateType: remoteType }],
  ]) as unknown as RTCStatsReport;
  it("reports relay if either selected candidate is relayed and direct for host/srflx", () => {
    expect(classifyNearbyCandidateType(stats("relay"))).toBe("relay");
    expect(classifyNearbyCandidateType(stats("srflx"))).toBe("direct");
    expect(classifyNearbyCandidateType(stats("srflx", false))).toBeNull();
  });
  it("limits only files above 50 MB on relayed room connections", () => {
    expect(shouldRejectLargeRelayedRoomFile(true, "relay", 51 * 1024 * 1024)).toBe(true);
    expect(shouldRejectLargeRelayedRoomFile(true, "direct", 51 * 1024 * 1024)).toBe(false);
    expect(shouldRejectLargeRelayedRoomFile(false, "relay", 51 * 1024 * 1024)).toBe(false);
    expect(shouldRejectLargeRelayedRoomFile(true, "relay", 50 * 1024 * 1024)).toBe(false);
  });
});
