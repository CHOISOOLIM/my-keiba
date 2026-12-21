import type { NextConfig } from "next";

// 한국 경마 서비스 종료: 예전 경주 페이지 주소는 모두 종료 안내(첫 화면)로 보낸다.
const nextConfig: NextConfig = {
  cacheComponents: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async redirects() {
    return [{ source: "/race/:path*", destination: "/", permanent: false }];
  },
};

export default nextConfig;
