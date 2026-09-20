import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Emit a self-contained server bundle with only the dependencies actually
  // reached. The container then carries that rather than the whole of
  // node_modules, which is the difference between an image of a few hundred
  // megabytes and one well over a gigabyte.
  output: "standalone",
  experimental: {
    // The NLP pipeline modules are pure TS and safe to bundle for server actions.
    serverActions: { bodySizeLimit: "4mb" },
  },
};

export default nextConfig;
