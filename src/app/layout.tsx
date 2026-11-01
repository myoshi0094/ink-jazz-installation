import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "墨と即興",
  description: "墨絵 × ジャズ。気配と即興が対話する、動く一枚の和紙。",
};

export const viewport: Viewport = {
  themeColor: "#f6f2e8",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
