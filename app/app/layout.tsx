import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Data agent for a unified-API company (synthetic demo)",
  description: "Asks business questions through governed metrics and a queryable metadata layer.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
