// FOLIO 回访加速 Service Worker
// 策略：
// - 页面导航：网络优先，失败回退缓存（断网也能进入加载页）
// - 带 hash 的 /assets/：缓存优先（文件名可变即 URL 变，天然免失效）
// - 其余同源静态资源（模型 / 贴图 / 字体 / 音频）：先返回缓存，后台静默更新
// - 不缓存跨域、非 GET、Range 请求和超过 8MB 的文件

// 构建时由 scripts/stamp-sw.mjs 把占位符替换成当次版本号，
// 版本一变 activate 就会清掉旧缓存，避免回访用户缓存无限增长
const CACHE = 'folio-runtime-__FOLIO_BUILD__'
const MAX_BYTES = 8 * 1024 * 1024
const INDEX_URL = new URL('index.html', self.registration.scope).href

self.addEventListener('install', (event) =>
{
    event.waitUntil(
        caches.open(CACHE)
            .then(cache => cache.add(new Request(INDEX_URL, { cache: 'reload' })))
            .catch(() => undefined)
            .then(() => self.skipWaiting())
    )
})

self.addEventListener('activate', (event) =>
{
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
            .then(() => self.clients.claim())
    )
})

const canCache = response =>
    response && response.ok && response.status === 200 && response.type === 'basic' &&
    Number(response.headers.get('content-length')) <= MAX_BYTES

const put = async (cache, request, response) =>
{
    if(canCache(response))
        await cache.put(request, response.clone())
}

const networkFirst = async (request, cache) =>
{
    try
    {
        const response = await fetch(request)

        if(response.ok)
        {
            await put(cache, request, response)

            // /folio/ 与 /folio/index.html 共用同一份离线页面
            if(request.mode === 'navigate')
                await put(cache, INDEX_URL, response)
        }

        return response
    }
    catch(error)
    {
        const cached = await cache.match(request, { ignoreSearch: true })
        if(cached)
            return cached

        const index = await cache.match(INDEX_URL)
        if(index)
            return index

        throw error
    }
}

const cacheFirst = async (request, cache) =>
{
    const cached = await cache.match(request)
    if(cached)
        return cached

    const response = await fetch(request)
    await put(cache, request, response)

    return response
}

const staleWhileRevalidate = async (request, cache) =>
{
    const cached = await cache.match(request)

    const network = fetch(request)
        .then(async response =>
        {
            await put(cache, request, response)
            return response
        })
        .catch(() => null)

    if(cached)
        return cached

    const response = await network
    if(response)
        return response

    return Response.error()
}

self.addEventListener('fetch', (event) =>
{
    const request = event.request

    if(request.method !== 'GET')
        return

    const url = new URL(request.url)
    if(url.origin !== self.location.origin)
        return

    if(request.headers.has('range'))
        return

    event.respondWith((async () =>
    {
        const cache = await caches.open(CACHE)

        if(request.mode === 'navigate')
            return networkFirst(request, cache)

        if(url.pathname.includes('/assets/'))
            return cacheFirst(request, cache)

        return staleWhileRevalidate(request, cache)
    })())
})
