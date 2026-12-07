import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 開発中の画面左下に出る Next.js の表示を消す（作品の画面に重なるため）。エラーは引き続き表示される
  devIndicators: false,
};

export default nextConfig;
