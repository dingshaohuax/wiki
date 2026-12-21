// 站内资源名由原文件指纹、上传时间和转义后的文件名组成。指纹本身也可包含下划线。
export function parseAssetName(ref: string) {
  const match = /^([\w-]{22})_(\d{8}-\d{6})_([\w.~%-]+)$/.exec(ref)
  if (!match) return
  const [, hash, time, encoded] = match
  try {
    const name = decodeURIComponent(encoded)
    if (!name.trim() || name === '.' || name === '..' || /[/\\\p{Cc}]/u.test(name)) return
    return { name, hash, key: hash + '_' + time + '_' + name }
  } catch { /* 文件名转义无效 */ }
}
