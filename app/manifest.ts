import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/chart",
    name: "Capitalive — графики",
    short_name: "Capitalive",
    lang: "ru",
    start_url: "/chart",
    scope: "/",
    display: "standalone",
    background_color: "#101114",
    theme_color: "#16171b",
    icons: [
      { src: "/icons/capitalive-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/capitalive-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    ],
  };
}
