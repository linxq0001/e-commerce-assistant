import type { NextConfig } from "next";

const DEFAULT_API_ORIGIN = ["http://", "127.0.0.1", ":4000"].join("");

const nextConfig: NextConfig = {
  agentRules: false,
  async redirects() {
    return [
      {
        source: "/publishing/platform-products",
        destination: "/publishing/drafts",
        permanent: false,
      },
    ];
  },
  async rewrites() {
    const apiOrigin = (
      process.env.API_BASE_URL
      ?? process.env.NEXT_PUBLIC_API_BASE_URL
      ?? DEFAULT_API_ORIGIN
    ).replace(/\/+$/, "");

    return [
      {
        source: "/api/:path*",
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
