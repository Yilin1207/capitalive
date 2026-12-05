import type { Metadata } from "next";
import type { ReactNode } from "react";
import SiteHeader from "./site-header";
import "./market-feed.css";

export const metadata: Metadata = {
  title: "Capitalive — графики и исследования",
  appleWebApp: { capable: true, title: "Capitalive" },
  icons: { apple: { url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" } },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="ru">
      <body><SiteHeader />{children}</body>
    </html>
  );
}
