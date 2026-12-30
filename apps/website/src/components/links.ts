const repository = "https://github.com/liuxzzz/Milo";
const readme = `${repository}/blob/main/README.zh-CN.md`;
const version = "v0.2.0";
const files = `${repository}/releases/download/${version}`;

export const links = {
  repository,
  version,
  release: `${repository}/releases/tag/${version}`,
  download: `${files}/Milo-${version}-Apple-Silicon.tar.gz`,
  checksum: `${files}/SHA256SUMS.txt`,
  installation: `${readme}#apple-silicon-mac-试用包`,
  source: `${readme}#从源码启动`,
  privacy: `${readme}#数据和隐私`,
  mobile: `${readme}#在手机上使用`,
  upgrade: `${repository}/blob/main/docs/BACKUP-RESTORE.zh-CN.md#apple-silicon-试用包升级`,
  license: `${repository}/blob/main/LICENSE`,
  marginReport:
    "https://smic.cdn.shwebspace.com/uploads/6af574c6/ER_EN.pdf#page=1",
};
