import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@par/shared", "@par/chain"],
  reactStrictMode: true,
};

export default config;
