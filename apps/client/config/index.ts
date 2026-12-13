import { defineConfig } from "@tarojs/cli";

export default defineConfig({
  projectName: "Milo",
  date: "2026-12-11",
  designWidth: 375,
  deviceRatio: { 375: 2 },
  sourceRoot: "src",
  outputRoot:
    process.env.TARO_ENV === "h5" ? "../web/public/app" : "dist/weapp",
  framework: "react",
  compiler: "webpack5",
  plugins: ["@tarojs/plugin-platform-h5", "@tarojs/plugin-platform-weapp"],
  h5: {
    publicPath: "/app/",
    router: { mode: "hash" },
    postcss: { pxtransform: { enable: false } },
  },
  mini: { postcss: { pxtransform: { enable: false } } },
});
