"use client";

import { useLayoutEffect, useRef } from "react";

export function TransferProgress({ progress }: { progress: number }) {
  const valueRef = useRef<SVGCircleElement>(null);
  useLayoutEffect(() => {
    valueRef.current?.style.setProperty("--progress", String(Math.max(0, Math.min(100, progress * 100))));
  }, [progress]);
  return <svg className="zc-device-progress" viewBox="0 0 52 52" aria-label={`Sending ${Math.round(progress * 100)} percent`}><circle cx="26" cy="26" r="24" pathLength="100" /><circle ref={valueRef} className="zc-progress-value" cx="26" cy="26" r="24" pathLength="100" /></svg>;
}

export function ActivityBar({ value, maximum, today }: { value: number; maximum: number; today: boolean }) {
  const barRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    barRef.current?.style.setProperty("--bar-height", `${Math.max(3, value / maximum * 28)}px`);
  }, [maximum, value]);
  return <i ref={barRef} className={today ? "is-today" : ""} />;
}
