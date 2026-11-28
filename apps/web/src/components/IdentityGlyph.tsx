import { useId } from "react";

/** A stable two-tone identity mark derived from a public fingerprint. */
export function IdentityGlyph({
  seed,
  size = "default",
}: {
  seed: string;
  size?: "default" | "small";
}) {
  const id = useId();
  let hash = 2166136261;
  for (const character of seed) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  const shape = Math.abs(hash) % 3;
  const reverse = (hash & 8) !== 0;
  const shapeNode = shape === 0
    ? <circle cx="12" cy="12" r="8.5" />
    : shape === 1
      ? <rect x="4" y="4" width="16" height="16" rx="2" />
      : <path d="M12 3.5 21 20H3z" />;

  return (
    <svg className={`zc-identity-glyph${size === "small" ? " is-small" : ""}`} viewBox="0 0 24 24" aria-hidden="true">
      <defs>
        <clipPath id={`${id}-half`}><rect x={reverse ? 0 : 12} y="0" width="12" height="24" /></clipPath>
      </defs>
      <g fill="var(--zc-secondary)">{shapeNode}</g>
      <g fill="var(--zc-text)" clipPath={`url(#${id}-half)`}>{shapeNode}</g>
    </svg>
  );
}
