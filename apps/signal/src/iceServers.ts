export type IceServerSet = { iceServers: RTCIceServer[]; ttlSeconds: number; relayAvailable: boolean };
export type IceConfig = { ICE_MODE: "provider" | "static" | "disabled"; ICE_STUN_URLS: string; CLOUDFLARE_TURN_KEY_ID?: string | undefined; CLOUDFLARE_TURN_API_TOKEN?: string | undefined; TURN_URLS: string; TURN_USERNAME?: string | undefined; TURN_CREDENTIAL?: string | undefined };

export function stunIceServers(config: Pick<IceConfig, "ICE_STUN_URLS">): RTCIceServer[] {
  return config.ICE_STUN_URLS.split(",").map((value) => value.trim()).filter(Boolean).map((urls) => ({ urls }));
}

export async function issueIceServers(config: IceConfig, fetcher: typeof fetch = fetch, ttlSeconds = 900): Promise<IceServerSet> {
  const iceServers = stunIceServers(config);
  if (config.ICE_MODE === "disabled") return { iceServers, ttlSeconds: 0, relayAvailable: false };
  if (config.ICE_MODE === "static") {
    const urls = config.TURN_URLS.split(",").map((value) => value.trim()).filter(Boolean);
    return {
      iceServers: [...iceServers, { urls, ...(config.TURN_USERNAME ? { username: config.TURN_USERNAME } : {}), ...(config.TURN_CREDENTIAL ? { credential: config.TURN_CREDENTIAL } : {}) }],
      ttlSeconds: 3600,
      relayAvailable: true,
    };
  }
  const response = await fetcher(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(config.CLOUDFLARE_TURN_KEY_ID ?? "")}/credentials/generate-ice-servers`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.CLOUDFLARE_TURN_API_TOKEN ?? ""}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl: ttlSeconds }),
  });
  if (!response.ok) throw new Error(`TURN credential issuer returned ${response.status}`);
  const body: unknown = await response.json();
  if (!body || typeof body !== "object" || !("iceServers" in body) || !Array.isArray(body.iceServers)) throw new Error("TURN credential issuer response was invalid");
  return { iceServers: [...iceServers, ...body.iceServers as RTCIceServer[]], ttlSeconds, relayAvailable: true };
}
