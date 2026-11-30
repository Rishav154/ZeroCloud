import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "ZeroCloud",
    short_name: "ZeroCloud",
    description: "Peer-to-peer sharing and encrypted workspaces.",
    start_url: "/",
    display: "standalone",
    background_color: "#0f1110",
    theme_color: "#0f1110",
    icons: [
      { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/apple-icon.png", sizes: "180x180", type: "image/png" },
    ],
  };
}
