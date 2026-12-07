// 服务器端部署：构建 -> 校验 -> 原子替换线上 dist
// 用法：npm run deploy [-- --skip-build] [-- --dry-run]
import { execFileSync } from 'node:child_process'
import { access, chmod, cp, mkdir, readdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = resolve(process.env.FOLIO_BUILD_DIR || join(projectRoot, 'dist'))
const liveDir = resolve(process.env.FOLIO_LIVE_DIR || '/var/www/folio/dist')
const stagingDir = `${liveDir}.new`
const backupDir = `${liveDir}.old`
const skipBuild = process.argv.includes('--skip-build')
const dryRun = process.argv.includes('--dry-run')

const log = (message) => console.log(`[deploy] ${message}`)

const exists = async (path) =>
{
    try
    {
        await access(path)
        return true
    }
    catch
    {
        return false
    }
}

const assertBuild = async (directory) =>
{
    await access(join(directory, 'index.html'))
    await access(join(directory, 'assets'))
}

const walk = async (directory) =>
{
    const files = []

    for(const entry of await readdir(directory, { withFileTypes: true }))
    {
        const path = join(directory, entry.name)

        if(entry.isDirectory())
            files.push(...await walk(path))
        else if(entry.isFile())
            files.push(path)
    }

    return files
}

// 生产包不能把本地开发地址带进浏览器
const findLocalSocket = async (directory) =>
{
    for(const path of await walk(directory))
    {
        if(!path.endsWith('.js'))
            continue

        if((await readFile(path, 'utf8')).includes('ws://localhost:3200'))
            return path
    }

    return null
}

const setPermissions = async (directory) =>
{
    await chmod(directory, 0o755)

    for(const entry of await readdir(directory, { withFileTypes: true }))
    {
        const path = join(directory, entry.name)

        if(entry.isDirectory())
            await setPermissions(path)
        else if(entry.isFile())
            await chmod(path, 0o644)
    }
}

const checkHttp = async () =>
{
    try
    {
        const response = await fetch('http://127.0.0.1/', { signal: AbortSignal.timeout(5000) })
        const html = await response.text()

        if(response.status !== 200 || !html.includes('<title>'))
            throw new Error(`HTTP ${response.status}`)

        log('HTTP 检查通过')
        return true
    }
    catch(error)
    {
        log(`HTTP 检查失败：${error.message}`)
        return false
    }
}

if(!skipBuild)
{
    log('开始生产构建')
    execFileSync('npm', [ 'run', 'build:deploy' ], {
        cwd: projectRoot,
        stdio: 'inherit',
        shell: process.platform === 'win32'
    })
}
else
    log('跳过构建，使用现有 dist')

await assertBuild(buildDir)

const localSocket = await findLocalSocket(buildDir)
if(localSocket)
{
    console.error(`[deploy] 构建产物仍包含本地 WebSocket 地址：${localSocket}`)
    console.error('[deploy] 请确认 .env.production 中 VITE_SERVER_URL 为空，且 vite.config.js 未加载 .env')
    process.exit(1)
}

log('构建产物校验通过')

if(dryRun)
{
    log('dry-run：不替换线上文件')
    process.exit(0)
}

if(process.platform === 'win32' && !process.env.FOLIO_LIVE_DIR)
{
    console.error('[deploy] 该脚本默认部署到服务器路径，请在服务器执行，或设置 FOLIO_LIVE_DIR')
    process.exit(1)
}

log(`准备部署到 ${liveDir}`)
await mkdir(dirname(liveDir), { recursive: true })
await rm(stagingDir, { recursive: true, force: true })
await rm(backupDir, { recursive: true, force: true })
await cp(buildDir, stagingDir, { recursive: true })
await setPermissions(stagingDir)
await assertBuild(stagingDir)

const hadLive = await exists(liveDir)
if(hadLive)
    await rename(liveDir, backupDir)

try
{
    await rename(stagingDir, liveDir)

    if(!(await checkHttp()))
        throw new Error('替换后 HTTP 检查失败')
}
catch(error)
{
    if(hadLive)
    {
        await rm(liveDir, { recursive: true, force: true }).catch(() => {})
        await rename(backupDir, liveDir).catch(() => {})
        log('已回滚到上一版本')
    }

    throw error
}

log(`部署完成：${liveDir}`)
log(hadLive ? `上一版本保留在 ${backupDir}` : '首次部署，无历史版本')
