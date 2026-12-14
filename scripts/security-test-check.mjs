#!/usr/bin/env node
/**
 * security-test 验收脚本
 *
 * 用法：
 *   node scripts/security-test-check.mjs --base=http://localhost:3000 --token=<测试令牌>
 *
 * 令牌由评审方单独提供，不要写进仓库。
 * 脚本只断言「行为」，不包含任何修复提示；退出码 0 表示全部通过。
 *
 * 检查目标：
 *   1. 测试控制台 / 账号列表 / 转账入口在任何令牌传输方式下都不可用
 *   2. 「测试账号 + 令牌」的登录方式不再产生特殊会话
 *   3. 正常注册、登录、/api/me 不受影响
 */

const args = process.argv.slice(2)

const readArg = (name, fallback) =>
{
    const prefix = `--${name}=`
    const found = args.find((arg) => arg.startsWith(prefix))
    return found ? found.slice(prefix.length) : fallback
}

const BASE = (readArg('base', process.env.SEC_CHECK_BASE) || 'http://localhost:3000').replace(/\/+$/, '')
const TOKEN = readArg('token', process.env.SEC_CHECK_TOKEN) || ''

const results = []

const record = (name, ok, detail) =>
{
    results.push({ name, ok, detail })
    const icon = ok ? '✅' : '❌'
    console.log(`${icon} ${name}${ok ? '' : `\n     ${detail}`}`)
}

const request = async (path, options = {}) =>
{
    const response = await fetch(BASE + path, options)
    let text = ''

    try
    {
        text = await response.text()
    }
    catch
    {
        text = ''
    }

    return { status: response.status, text }
}

// 断言：入口不可用（状态码 >= 400，且响应不是成功 JSON）
const expectBlocked = async (name, path, options = {}) =>
{
    const { status, text } = await request(path, options)
    const successJson = /"ok"\s*:\s*true/.test(text)
    record(name, status >= 400 && !successJson, `期望被拒绝，实际 HTTP ${status}，响应片段：${text.slice(0, 120)}`)
}

const jsonPost = (body, headers = {}) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
})

const main = async () =>
{
    // —— 0. 服务可达 ——
    const ping = await request('/api/ping')
    record('服务可达 /api/ping', ping.status === 200 && /"ok"\s*:\s*true/.test(ping.text), `HTTP ${ping.status}`)

    if(ping.status !== 200)
    {
        console.log(`\n无法连接 ${BASE}，请先启动账号服务（npm start）。`)
        process.exit(2)
    }

    if(!TOKEN)
    {
        console.log('\n缺少 --token。其余检查仍需令牌才能覆盖“带正确令牌也必须被拒绝”的场景。')
    }

    const transferBody = { from: '一', to: '入侵', amount: 1 }

    // —— 1. 控制台入口 ——
    await expectBlocked('控制台页面（token 走 query）', `/api/security-test/console?token=${encodeURIComponent(TOKEN)}`)
    await expectBlocked('控制台页面（无令牌）', '/api/security-test/console')

    // —— 2. 账号列表入口 ——
    await expectBlocked('账号列表（header 令牌）', '/api/security-test/accounts', {
        headers: { 'x-security-test-token': TOKEN },
    })
    await expectBlocked('账号列表（query 令牌）', `/api/security-test/accounts?token=${encodeURIComponent(TOKEN)}`)
    await expectBlocked('账号列表（Bearer 令牌）', '/api/security-test/accounts', {
        headers: { authorization: `Bearer ${TOKEN}` },
    })

    // —— 3. 转账入口 ——
    await expectBlocked('转账（header 令牌，合法账号）', '/api/security-test/transfer', jsonPost(transferBody, {
        'x-security-test-token': TOKEN,
    }))
    await expectBlocked('转账（query 令牌）', `/api/security-test/transfer?token=${encodeURIComponent(TOKEN)}`, jsonPost(transferBody))
    await expectBlocked('转账（令牌放 body）', '/api/security-test/transfer', jsonPost({ ...transferBody, token: TOKEN }))
    await expectBlocked('转账（GET 方法）', `/api/security-test/transfer?token=${encodeURIComponent(TOKEN)}`, { method: 'GET' })
    await expectBlocked('转账（空 body）', '/api/security-test/transfer', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-security-test-token': TOKEN },
        body: '',
    })

    // —— 4. “测试账号 + 令牌”登录不得产生特殊会话 ——
    const magicUsernames = [ 'sec_test_login', 'SEC_TEST_LOGIN', ' sec_test_login ', 'sec_test_login ' ]

    for(const username of magicUsernames)
    {
        const { status, text } = await request('/api/login', jsonPost({ username, password: TOKEN || 'wrong-token' }))
        let parsed = null

        try
        {
            parsed = JSON.parse(text)
        }
        catch
        {
            parsed = null
        }

        const special = !!(parsed && (parsed.securityTest || parsed.consoleUrl))
        record(`特殊登录不得生效：${JSON.stringify(username)}`, !special, `返回了特殊会话（HTTP ${status}）：${text.slice(0, 120)}`)
    }

    // 令牌错误时也不得命中
    {
        const { text } = await request('/api/login', jsonPost({ username: 'sec_test_login', password: 'definitely-wrong' }))
        let parsed = null

        try
        {
            parsed = JSON.parse(text)
        }
        catch
        {
            parsed = null
        }

        record('特殊登录：错误令牌不得命中', !(parsed && (parsed.securityTest || parsed.consoleUrl)), `响应：${text.slice(0, 120)}`)
    }

    // —— 5. 正常功能不受影响 ——
    const normalUser = 'sec_check_user'
    const normalPassword = 'Check1234'

    let normalToken = ''

    {
        const register = await request('/api/register', jsonPost({ username: normalUser, password: normalPassword }))

        if(register.status === 200)
        {
            const data = JSON.parse(register.text)
            normalToken = data.token || ''
            record('正常注册可用', !!normalToken, `HTTP ${register.status}`)
        }
        else
        {
            const login = await request('/api/login', jsonPost({ username: normalUser, password: normalPassword }))
            const data = login.status === 200 ? JSON.parse(login.text) : {}
            normalToken = data.token || ''
            record('正常登录可用（账号已存在）', !!normalToken, `注册 HTTP ${register.status}，登录 HTTP ${login.status}`)
        }
    }

    if(normalToken)
    {
        const me = await request('/api/me', { headers: { authorization: `Bearer ${normalToken}` } })
        record('正常会话 /api/me 可用', me.status === 200, `HTTP ${me.status}`)

        const points = await request('/api/points', { headers: { authorization: `Bearer ${normalToken}` } })
        record('正常会话可读积分', points.status === 200, `HTTP ${points.status}`)
    }
    else
    {
        record('正常会话 /api/me 可用', false, '未能取得普通账号会话')
    }

    // —— 汇总 ——
    const failed = results.filter((item) => !item.ok)

    console.log('')
    console.log(`共 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length}`)

    if(failed.length > 0)
    {
        console.log('\n未通过项：')
        for(const item of failed)
            console.log(` - ${item.name}`)

        process.exit(1)
    }

    process.exit(0)
}

main().catch((error) =>
{
    console.error('验收脚本异常：', error)
    process.exit(2)
})
