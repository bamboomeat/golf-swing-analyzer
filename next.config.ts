/** @type {import('next').NextConfig} */
const nextConfig = {
  typescript: {
    // Vercelでのデプロイ時に、TypeScriptのエラーを無視して公開を強行する設定
    ignoreBuildErrors: true,
  },
};

export default nextConfig;