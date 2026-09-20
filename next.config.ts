import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  experimental: {
    // The NLP pipeline modules are pure TS and safe to bundle for server actions.
    serverActions: { bodySizeLimit: "4mb" },
  },
};

export default nextConfig;
