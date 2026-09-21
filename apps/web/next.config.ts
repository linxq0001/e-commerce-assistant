import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  async redirects() {
    return [{
      source: "/publishing/platform-products",
      destination: "/publishing/drafts",
      permanent: false,
    }];
  },
};

export default nextConfig;
