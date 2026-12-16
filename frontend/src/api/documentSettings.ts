import { request } from './wiki.ts'

const endpoint = '/api/admin/document-settings'
type DocumentSettings = { referenceAssets: boolean }

export async function getDocumentSettings() {
  const settings = await request<DocumentSettings>(endpoint, 'GET', undefined, AbortSignal.timeout(10_000))
  if (typeof settings?.referenceAssets !== 'boolean') throw new Error('文档设置格式无效')
  return settings
}

export function saveDocumentSettings(settings: DocumentSettings) {
  return request<DocumentSettings>(endpoint, 'PUT', settings, AbortSignal.timeout(10_000))
}
