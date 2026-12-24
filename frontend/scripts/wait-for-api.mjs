import { setTimeout as delay } from 'node:timers/promises'

const url = `http://localhost:${process.env.HTTP_PORT || '18081'}/api/session`
const signal = AbortSignal.timeout(120_000)
console.log(`等待 Go API 就绪 ${url}`)

while (true) {
  try {
    const response = await fetch(url, { method: 'HEAD', signal })
    if (!response.ok) throw new Error(`${url} 返回 HTTP ${response.status}`)
    break
  } catch (error) {
    if (signal.aborted) throw new Error(`等待 Go API 超时，请检查后端日志和端口配置 ${url}`)
    if (error.cause?.code !== 'ECONNREFUSED') throw error
    await delay(250)
  }
}
