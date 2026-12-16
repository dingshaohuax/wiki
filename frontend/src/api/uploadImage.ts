const webp = 'image/webp'

export function convertibleImageType(file: File) {
  const type = !file.type || file.type === 'application/octet-stream'
    ? file.name.match(/\.([^.]+)$/)?.[1].toLowerCase()
    : file.type.replace(/^image\//, '')
  return type && ['jpg', 'jpeg', 'png', 'bmp', 'avif'].includes(type) ? type : undefined
}

export function webpName(name: string) {
  const dot = name.lastIndexOf('.')
  return (dot > 0 ? name.slice(0, dot) : name || 'image') + '.webp'
}

// APNG 的 acTL 块在第一个 IDAT 之前。只读块头，避免把动图转成首帧。
async function animatedPng(file: File) {
  let offset = 8
  while (offset + 8 <= file.size) {
    const header = new DataView(await file.slice(offset, offset + 8).arrayBuffer())
    const type = header.getUint32(4)
    if (type === 0x6163544c) return true // acTL
    if (type === 0x49444154) return false // IDAT
    offset += header.getUint32(0) + 12
  }
  return false
}

async function encode(canvas: HTMLCanvasElement, quality: number) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, webp, quality))
  if (blob?.type === webp && blob.size) return blob

  // 部分浏览器不支持 WebP 导出，会返回 PNG。仅在需要时加载本地编码器。
  const { default: encodeWebp } = await import('@jsquash/webp/encode.js')
  const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
  // 无损模式下 quality 只控制压缩耗时，避免在主线程用最高档反复搜索。
  const bytes = await encodeWebp(pixels, quality === 1
    ? { lossless: 1, quality: 60 }
    : { quality: Math.round(quality * 100) })
  return new Blob([bytes], { type: webp })
}

async function convert(file: File, type: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (type === 'png' && await animatedPng(file)) return file
  if (type === 'avif' && (await file.slice(0, 128).text()).includes('avis')) return file

  const image = new Image()
  const canvas = document.createElement('canvas')
  const src = URL.createObjectURL(file)
  try {
    image.src = src
    await image.decode().catch(() => { throw new Error('无法读取图片，请检查图片是否完整、格式是否受支持。') })
    signal?.throwIfAborted()
    const { naturalWidth: width, naturalHeight: height } = image
    // 截图保留更多像素。长截图不按照片的长边等比缩成窄条。
    const graphic = type === 'png' || type === 'bmp'
    const pixels = width * height
    const scale = Math.min(1, 2560 / width, 8192 / height, Math.sqrt((graphic ? 8_000_000 : 4_000_000) / pixels))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('无法处理图片，请尝试缩小尺寸。')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    let output = await encode(canvas, graphic ? 0.9 : 0.82)
    signal?.throwIfAborted()
    // 文字和纯色区域多的图片，最高质量编码往往更小、边缘更清晰。
    if (graphic && file.size < pixels) {
      const sharp = await encode(canvas, 1)
      if (sharp.size < output.size) output = sharp
    }
    signal?.throwIfAborted()
    return new File([output], webpName(file.name), { type: webp, lastModified: file.lastModified })
  } finally {
    URL.revokeObjectURL(src)
    canvas.width = canvas.height = 0
  }
}

// 编辑器批量粘贴时并发调用上传，串行解码以免多张大图同时占用内存。
let pending = Promise.resolve()
export function prepareImage(file: File, signal?: AbortSignal): Promise<File> {
  const type = convertibleImageType(file)
  if (!type) return Promise.resolve(file)

  const result = pending.then(() => convert(file, type, signal))
  pending = result.then(() => {}, () => {})
  return result
}
