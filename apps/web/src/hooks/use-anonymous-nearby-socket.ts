"use client";
import { useCallback, useEffect, useRef } from "react";
import { publicConfig } from "../lib/config";
const configured = publicConfig.NEXT_PUBLIC_SIGNAL_URL;
const socketUrl = configured.replace(/^http/, "ws").replace(/\/ws\/?$/, "").replace(/\/$/, "") + "/ws/nearby";
export function useAnonymousNearbySocket(onMessage: (message: unknown) => void, onOpen: () => void, active: boolean, onDisconnect: () => void) {
  const ref = useRef<WebSocket | null>(null);
  const callbacks = useRef({ onMessage, onOpen, onDisconnect }); callbacks.current = { onMessage, onOpen, onDisconnect };
  useEffect(() => {
    if (!active) return;
    let disposed = false; let hidden = false; let retry: ReturnType<typeof setTimeout> | null = null;
    let registrationTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;
    const clearRegistrationTimer = (): void => { if (registrationTimer) clearTimeout(registrationTimer); registrationTimer = null; };
    const scheduleReconnect = (): void => {
      if (disposed || hidden || retry) return;
      const delay = Math.min(1000 * 2 ** retryAttempt, 30_000) + Math.floor(Math.random() * 500);
      retryAttempt += 1;
      retry = setTimeout(() => { retry = null; connect(); }, delay);
    };
    const connect = (): void => {
      if (disposed) return;
      let socket: WebSocket;
      try { socket = new WebSocket(socketUrl); }
      catch { scheduleReconnect(); return; }
      ref.current = socket;
      socket.addEventListener("open", () => {
        if (ref.current !== socket) return;
        callbacks.current.onOpen();
        clearRegistrationTimer();
        registrationTimer = setTimeout(() => {
          if (ref.current === socket && socket.readyState === WebSocket.OPEN) socket.close(4000, "Nearby registration timed out");
        }, 10_000);
      });
      socket.addEventListener("message", (event) => {
        if (ref.current !== socket || typeof event.data !== "string") return;
        try {
          const message = JSON.parse(event.data) as { type?: unknown };
          if (message.type === "nearby-group-info") { retryAttempt = 0; clearRegistrationTimer(); }
          callbacks.current.onMessage(message);
        } catch { /* Ignore malformed server frames. */ }
      });
      socket.addEventListener("close", () => {
        if (ref.current !== socket) return;
        clearRegistrationTimer();
        ref.current = null;
        callbacks.current.onDisconnect();
        scheduleReconnect();
      });
    };
    const pagehide = (): void => { hidden = true; if (retry) clearTimeout(retry); retry = null; const socket = ref.current; if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "nearby-disable" })); socket?.close(1000, "Page hidden"); };
    const pageshow = (): void => { if (document.visibilityState === "visible" && hidden && !disposed) { hidden = false; if (retry) clearTimeout(retry); retry = null; connect(); } };
    const visibility = (): void => { if (document.visibilityState === "visible") pageshow(); };
    window.addEventListener("pagehide", pagehide);
    window.addEventListener("pageshow", pageshow);
    document.addEventListener("visibilitychange", visibility);
    connect();
    return () => { disposed = true; window.removeEventListener("pagehide", pagehide); window.removeEventListener("pageshow", pageshow); document.removeEventListener("visibilitychange", visibility); if (retry) clearTimeout(retry); clearRegistrationTimer(); ref.current?.close(1000, "Nearby screen closed"); ref.current = null; };
  }, [active]);
  const send = useCallback((message: unknown): boolean => { const socket = ref.current; if (!socket || socket.readyState !== WebSocket.OPEN) return false; socket.send(JSON.stringify(message)); return true; }, []);
  return { send, socket: ref };
}
