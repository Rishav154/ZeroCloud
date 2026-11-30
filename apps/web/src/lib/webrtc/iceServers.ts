import { z } from "zod";
import { publicConfig } from "../config";

const responseSchema = z.object({ iceServers: z.array(z.object({ urls: z.union([z.string(), z.array(z.string())]), username: z.string().optional(), credential: z.string().optional() })), ttlSeconds: z.number().int().nonnegative() });

export async function fetchWorkspaceIceServers(accessToken: string): Promise<{ iceServers: RTCIceServer[]; ttlSeconds: number }> {
  const response = await fetch(`${publicConfig.NEXT_PUBLIC_API_URL.replace(/\/$/, "")}/ice-servers`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
  if (!response.ok) throw new Error("ICE server configuration is unavailable");
  const parsed = responseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("ICE server response is invalid");
  return { iceServers: parsed.data.iceServers.map((server) => ({ urls: server.urls, ...(server.username ? { username: server.username } : {}), ...(server.credential ? { credential: server.credential } : {}) })), ttlSeconds: parsed.data.ttlSeconds };
}
