/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Explicitly NOT setting `typescript.ignoreBuildErrors` or
  // `eslint.ignoreDuringBuilds`. Both default to false; stating it here so
  // nobody "fixes" a red build by silencing the compiler.
  poweredByHeader: false,
};

export default nextConfig;
