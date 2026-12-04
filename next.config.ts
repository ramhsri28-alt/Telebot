import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // No remote image hosts, no experimental flags: Stage 1 stays on platform defaults.
};

export default nextConfig;
