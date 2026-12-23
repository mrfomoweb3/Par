import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@par/shared"],
  reactStrictMode: true,
};

export default config;
