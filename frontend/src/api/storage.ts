export const storageEndpoint = '/api/account/storage'
export type StorageSummary = {
  configured: boolean; limitBytes: number; usedBytes: number; cleanupEnabled: boolean; cleanupTime: string
}
export type FileItem = { name: string; size: number; uploadedAt: string }

const beijing = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})
export function date(value: string) { return beijing.format(new Date(value)) }
export function bytes(size: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let unit = 0
  while (size >= 1000 && unit < units.length - 1) { size /= 1000; unit++ }
  return Number(size.toFixed(2)) + ' ' + units[unit]
}
export function space(files: FileItem[]) { return bytes(files.reduce((sum, file) => sum + file.size, 0)) }
export function filename(file: FileItem) {
  return file.name.startsWith('private:') ? '成员文件 · ' + file.name.slice(8, 16) : file.name.replace(/^[\w-]{22}_\d{8}-\d{6}_/, '')
}
