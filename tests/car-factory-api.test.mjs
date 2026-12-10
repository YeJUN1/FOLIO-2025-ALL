// 造车厂 P1 接口集成测试（报价 / 下单 / 工时 / 提车 / 取消）
//
// 运行：npm test 或 node --test tests/car-factory-api.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SERVER = path.join(ROOT, 'account-login', 'server', 'account-server.js')
const PASSWORD = 'Test123456!'

async function waitForPing(base, child, stderr)
{
    for(let i = 0; i < 100; i++)
    {
        if(child.exitCode !== null)
            throw new Error(`账号服务提前退出：${stderr()}`)

        try
        {
            const response = await fetch(`${base}/api/ping`)

            if(response.ok)
                return
        }
        catch
        {
            // 还没起来
        }

        await new Promise((resolve) => setTimeout(resolve, 100))
    }

    throw new Error(`账号服务启动超时：${stderr()}`)
}

async function startServer()
{
    const tempDir = await mkdtemp(path.join(tmpdir(), 'folio-cars-test-'))
    const port = 41000 + Math.floor(Math.random() * 2000)
    const base = `http://127.0.0.1:${port}`
    let stderr = ''

    const child = spawn(process.execPath, [ SERVER ], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(port),
            HOST: '127.0.0.1',
            ACCOUNT_DB_FILE: path.join(tempDir, 'data.db'),
            ACCOUNT_PEPPER_FILE: path.join(tempDir, 'pepper.txt'),
            ADMIN_USERNAMES: 'admin',
            MULTIPLAYER_INTERNAL_SECRET: 'test-secret',
            MULTIPLAYER_INTERNAL_URL: 'http://127.0.0.1:1',
        },
        stdio: [ 'ignore', 'pipe', 'pipe' ],
    })

    child.stdout.resume()
    child.stderr.on('data', (chunk) =>
    {
        stderr += chunk
    })

    await waitForPing(base, child, () => stderr)

    return {
        base,
        child,
        tempDir,
        dbFile: path.join(tempDir, 'data.db'),
        stderr: () => stderr,
    }
}

async function stopServer(server)
{
    if(server.child.exitCode === null)
    {
        server.child.kill()

        await new Promise((resolve) =>
        {
            const timer = setTimeout(resolve, 3000)

            server.child.once('exit', () =>
            {
                clearTimeout(timer)
                resolve()
            })
        })
    }

    await rm(server.tempDir, { recursive: true, force: true })
}

async function api(base, pathname, options = {})
{
    const headers = {}

    if(options.token)
        headers.Authorization = `Bearer ${options.token}`

    if(options.body)
        headers['Content-Type'] = 'application/json'

    const response = await fetch(`${base}${pathname}`, {
        method: options.method || 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
    })

    let data = null

    try
    {
        data = await response.json()
    }
    catch
    {
        // 非 JSON
    }

    return { status: response.status, data }
}

async function register(base, username)
{
    const result = await api(base, '/api/register', {
        method: 'POST',
        body: { username, password: PASSWORD },
    })

    assert.equal(result.status, 200, `注册 ${username} 失败：${JSON.stringify(result.data)}`)

    return result.data
}

async function mint(base, token, to, amount)
{
    const result = await api(base, '/api/points/mint', {
        token,
        method: 'POST',
        body: { to, amount },
    })

    assert.equal(result.status, 200, `加分失败：${JSON.stringify(result.data)}`)
}

function carConfig(overrides = {})
{
    return {
        model: 'gt',
        paint: { h: 0.61, s: 0.82, l: 0.5, finish: 'gloss' },
        wheels: 'classic',
        wing: 'none',
        lights: 'stock',
        livery: 'none',
        express: false,
        ...overrides,
    }
}

async function quote(base, token, config = carConfig())
{
    return api(base, '/api/cars/quote', {
        token,
        method: 'POST',
        body: { config },
    })
}

async function order(base, token, quoteId)
{
    return api(base, '/api/cars/orders', {
        token,
        method: 'POST',
        body: { quote_id: quoteId },
    })
}

async function deliverCar(base, token, dbFile, config = carConfig())
{
    const created = await quote(base, token, config)
    const placed = await order(base, token, created.data.quote.id)

    assert.equal(placed.status, 200, `下单失败：${JSON.stringify(placed.data)}`)

    const database = new DatabaseSync(dbFile)
    database.prepare('UPDATE car_orders SET ready_at = ? WHERE id = ?')
        .run(Date.now() - 1000, placed.data.order.id)
    database.close()

    const delivered = await api(base, `/api/cars/orders/${placed.data.order.id}/deliver`, {
        token,
        method: 'POST',
        body: {},
    })

    assert.equal(delivered.status, 200, `提车失败：${JSON.stringify(delivered.data)}`)

    return delivered.data.car
}

test('造车厂：展厅公开列表与点赞加分', async (t) =>
{
    const server = await startServer()
    t.after(() => stopServer(server))

    const bob = await register(server.base, 'bob')
    const alice = await register(server.base, 'alice')
    const carol = await register(server.base, 'carol')
    const admin = await register(server.base, 'admin')

    await mint(server.base, admin.token, 'bob', 5000)

    const car = await deliverCar(server.base, bob.token, server.dbFile)

    await t.test('展厅公开可看：未登录也能拿到已交付车辆', async () =>
    {
        const result = await api(server.base, '/api/showroom')

        assert.equal(result.status, 200)
        assert.equal(result.data.cars.length, 1)

        const entry = result.data.cars[0]

        assert.equal(entry.id, car.id)
        assert.equal(entry.model, 'gt')
        assert.equal(entry.owner, 'bob')
        assert.equal(entry.ownerName, 'bob')
        assert.equal(entry.ownerAdmin, false)
        assert.equal(entry.likeCount, 0)
        assert.equal(entry.likedByMe, false)
        assert.equal(entry.mine, false)
        assert.ok(entry.createdAt > 0)
    })

    await t.test('按车型筛选', async () =>
    {
        const match = await api(server.base, '/api/showroom?model=gt')
        const other = await api(server.base, '/api/showroom?model=compact')

        assert.equal(match.data.cars.length, 1)
        assert.equal(other.data.cars.length, 0)
    })

    await t.test('未登录不能点赞 / 不存在的车', async () =>
    {
        const anonymous = await api(server.base, `/api/cars/${car.id}/like`, { method: 'POST', body: {} })

        assert.equal(anonymous.status, 401)
        assert.equal(anonymous.data.error, 'auth')

        const missing = await api(server.base, '/api/cars/does-not-exist/like', {
            token: alice.token,
            method: 'POST',
            body: {},
        })

        assert.equal(missing.status, 404)
        assert.equal(missing.data.error, 'notFound')
    })

    await t.test('点赞：车主 +5、可取消、再点赞再次加分', async () =>
    {
        const first = await api(server.base, `/api/cars/${car.id}/like`, {
            token: alice.token,
            method: 'POST',
            body: {},
        })

        assert.equal(first.status, 200)
        assert.equal(first.data.liked, true)
        assert.equal(first.data.likeCount, 1)
        assert.equal(first.data.bonus, 5)

        const points = await api(server.base, '/api/points?leaderboard=1', { token: bob.token })

        assert.equal(points.data.balance, 3405)
        assert.equal(points.data.ledger[0].kind, 'car_like_bonus')
        assert.equal(points.data.ledger[0].from.username, 'factory')
        assert.equal(points.data.ledger[0].to.username, 'bob')
        assert.equal(points.data.ledger[0].amount, 5)

        // 再次调用是取消点赞，不回收已加的分
        const off = await api(server.base, `/api/cars/${car.id}/like`, {
            token: alice.token,
            method: 'POST',
            body: {},
        })

        assert.equal(off.data.liked, false)
        assert.equal(off.data.likeCount, 0)
        assert.equal(off.data.bonus, 0)

        const afterOff = await api(server.base, '/api/points?brief=1', { token: bob.token })
        assert.equal(afterOff.data.balance, 3405)

        // 再点赞还是 +5
        const again = await api(server.base, `/api/cars/${car.id}/like`, {
            token: alice.token,
            method: 'POST',
            body: {},
        })

        assert.equal(again.data.liked, true)
        assert.equal(again.data.likeCount, 1)
        assert.equal(again.data.bonus, 5)

        const afterAgain = await api(server.base, '/api/points?brief=1', { token: bob.token })
        assert.equal(afterAgain.data.balance, 3410)
    })

    await t.test('点赞带登录态：likedByMe / mine 正确', async () =>
    {
        const asAlice = await api(server.base, '/api/showroom', { token: alice.token })
        const asBob = await api(server.base, '/api/showroom', { token: bob.token })

        assert.equal(asAlice.data.cars[0].likedByMe, true)
        assert.equal(asAlice.data.cars[0].mine, false)
        assert.equal(asAlice.data.cars[0].likeCount, 1)
        assert.equal(asBob.data.cars[0].mine, true)
        assert.equal(asBob.data.cars[0].likedByMe, false)
    })

    await t.test('给自己点赞不产生积分', async () =>
    {
        const result = await api(server.base, `/api/cars/${car.id}/like`, {
            token: bob.token,
            method: 'POST',
            body: {},
        })

        assert.equal(result.data.liked, true)
        assert.equal(result.data.bonus, 0)
        assert.equal(result.data.likeCount, 2)

        const points = await api(server.base, '/api/points?brief=1', { token: bob.token })
        assert.equal(points.data.balance, 3410)
    })

    await t.test('每日点赞收益上限 50', async () =>
    {
        // 直接补 10 条 5 分流水，模拟今天已达上限
        const database = new DatabaseSync(server.dbFile)

        for(let i = 0; i < 10; i++)
        {
            database.prepare(`
                INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                VALUES (?, 'car_like_bonus', 'factory', 'bob', 5, 0)
            `).run(Date.now() - 1000 - i)
        }

        database.close()

        const result = await api(server.base, `/api/cars/${car.id}/like`, {
            token: carol.token,
            method: 'POST',
            body: {},
        })

        assert.equal(result.data.liked, true)
        assert.equal(result.data.bonus, 0)
        assert.equal(result.data.likeCount, 3)

        const points = await api(server.base, '/api/points?brief=1', { token: bob.token })
        assert.equal(points.data.balance, 3410)
    })

    await t.test('按点赞数排序', async () =>
    {
        await mint(server.base, admin.token, 'bob', 3)

        const second = await deliverCar(server.base, bob.token, server.dbFile, carConfig({ model: 'compact' }))

        assert.ok(second.id)

        const before = await api(server.base, '/api/showroom?sort=likes')

        assert.equal(before.data.cars[0].model, 'gt')
        assert.ok(before.data.cars[0].likeCount >= before.data.cars[1].likeCount)

        const sortedByPrice = await api(server.base, '/api/showroom?sort=price')

        assert.equal(sortedByPrice.data.cars[0].model, 'gt')
        assert.equal(sortedByPrice.data.cars[1].model, 'compact')
    })
})

test('造车厂：报价、下单、工时、提车与取消', async (t) =>
{
    const server = await startServer()
    t.after(() => stopServer(server))

    const alice = await register(server.base, 'alice')
    const bob = await register(server.base, 'bob')
    const carol = await register(server.base, 'carol')
    const dave = await register(server.base, 'dave')
    const admin = await register(server.base, 'admin')

    const tokens = {
        alice: alice.token,
        bob: bob.token,
        carol: carol.token,
        dave: dave.token,
        admin: admin.token,
    }

    await mint(server.base, tokens.admin, 'alice', 5000)
    await mint(server.base, tokens.admin, 'carol', 20000)
    await mint(server.base, tokens.admin, 'dave', 5000)

    let aliceQuoteId = null
    let aliceOrderId = null

    await t.test('未登录不能报价', async () =>
    {
        const result = await api(server.base, '/api/cars/quote', {
            method: 'POST',
            body: { config: carConfig() },
        })

        assert.equal(result.status, 401)
        assert.equal(result.data.error, 'auth')
    })

    await t.test('非法配置被拒绝', async () =>
    {
        const result = await quote(server.base, tokens.alice, carConfig({ model: 'rocket' }))

        assert.equal(result.status, 400)
        assert.equal(result.data.error, 'config')
    })

    await t.test('报价：基础价、工时、有效期与余额', async () =>
    {
        const result = await quote(server.base, tokens.alice)

        assert.equal(result.status, 200)
        assert.equal(result.data.balance, 5000)
        assert.equal(result.data.quote.price, 1600)
        assert.equal(result.data.quote.breakdown.base, 1600)
        assert.equal(result.data.quote.breakdown.paint, 0)
        assert.equal(result.data.quote.buildSeconds, 360)
        assert.ok(result.data.quote.expiresAt > Date.now())
        assert.equal(result.data.quote.config.model, 'gt')

        aliceQuoteId = result.data.quote.id
    })

    await t.test('加急：工时减半、价格 +40%', async () =>
    {
        const result = await quote(server.base, tokens.alice, carConfig({ express: true }))

        assert.equal(result.status, 200)
        assert.equal(result.data.quote.price, 2240)
        assert.equal(result.data.quote.breakdown.express, 640)
        assert.equal(result.data.quote.buildSeconds, 180)
    })

    await t.test('余额不足：下单被拒绝且不扣款、不记账', async () =>
    {
        const bobQuote = await quote(server.base, tokens.bob)
        const failed = await order(server.base, tokens.bob, bobQuote.data.quote.id)

        assert.equal(failed.status, 400)
        assert.equal(failed.data.error, 'balance')

        const points = await api(server.base, '/api/points?leaderboard=1', { token: tokens.bob })
        assert.equal(points.data.balance, 0)
        // 流水是公共的：只确认 bob 没有任何扣款记录
        assert.equal(
            points.data.ledger.filter((entry) => entry.from.username === 'bob' || entry.to.username === 'bob').length,
            0
        )
    })

    await t.test('下单：原子扣款、写流水、进入生产', async () =>
    {
        const result = await order(server.base, tokens.alice, aliceQuoteId)

        assert.equal(result.status, 200)
        assert.equal(result.data.balance, 3400)
        assert.equal(result.data.order.status, 'building')
        assert.ok(result.data.order.remainingSeconds > 0)
        assert.equal(result.data.order.price, 1600)

        aliceOrderId = result.data.order.id

        const points = await api(server.base, '/api/points?leaderboard=1', { token: tokens.alice })

        assert.equal(points.data.balance, 3400)
        assert.equal(points.data.ledger[0].kind, 'car_order')
        assert.equal(points.data.ledger[0].from.username, 'alice')
        assert.equal(points.data.ledger[0].to.username, 'factory')
        assert.equal(points.data.ledger[0].amount, 1600)
    })

    await t.test('同一报价重复提交：幂等，不重复扣款', async () =>
    {
        const again = await order(server.base, tokens.alice, aliceQuoteId)

        assert.equal(again.status, 200)
        assert.equal(again.data.repeated, true)
        assert.equal(again.data.order.id, aliceOrderId)
        assert.equal(again.data.balance, 3400)

        const points = await api(server.base, '/api/points?brief=1', { token: tokens.alice })
        assert.equal(points.data.balance, 3400)
    })

    await t.test('过期报价不能下单', async () =>
    {
        const fresh = await quote(server.base, tokens.alice)

        const database = new DatabaseSync(server.dbFile)
        database.prepare('UPDATE car_quotes SET expires_at = ? WHERE id = ?')
            .run(Date.now() - 1000, fresh.data.quote.id)
        database.close()

        const result = await order(server.base, tokens.alice, fresh.data.quote.id)

        assert.equal(result.status, 400)
        assert.equal(result.data.error, 'quoteExpired')
    })

    await t.test('每日下单上限 3 次', async () =>
    {
        for(let i = 0; i < 3; i++)
        {
            const created = await quote(server.base, tokens.carol, carConfig({ model: 'compact' }))
            const placed = await order(server.base, tokens.carol, created.data.quote.id)

            assert.equal(placed.status, 200, JSON.stringify(placed.data))
        }

        const fourthQuote = await quote(server.base, tokens.carol, carConfig({ model: 'compact' }))
        const fourthOrder = await order(server.base, tokens.carol, fourthQuote.data.quote.id)

        assert.equal(fourthOrder.status, 400)
        assert.equal(fourthOrder.data.error, 'orderLimit')
    })

    await t.test('未到工时不能提车', async () =>
    {
        const result = await api(server.base, `/api/cars/orders/${aliceOrderId}/deliver`, {
            token: tokens.alice,
            method: 'POST',
            body: {},
        })

        assert.equal(result.status, 400)
        assert.equal(result.data.error, 'status')
    })

    await t.test('工时结束后变待交付，提车写入车库', async () =>
    {
        const database = new DatabaseSync(server.dbFile)
        database.prepare('UPDATE car_orders SET ready_at = ? WHERE id = ?')
            .run(Date.now() - 1000, aliceOrderId)
        database.close()

        const list = await api(server.base, '/api/cars/orders', { token: tokens.alice })
        const orderRow = list.data.orders.find((item) => item.id === aliceOrderId)

        assert.equal(orderRow.status, 'ready')

        const delivered = await api(server.base, `/api/cars/orders/${aliceOrderId}/deliver`, {
            token: tokens.alice,
            method: 'POST',
            body: {},
        })

        assert.equal(delivered.status, 200)
        assert.equal(delivered.data.order.status, 'delivered')
        assert.equal(delivered.data.car.model, 'gt')
        assert.equal(delivered.data.car.config.paint.finish, 'gloss')

        const cars = await api(server.base, '/api/cars', { token: tokens.alice })
        assert.equal(cars.data.cars.length, 1)
        assert.equal(cars.data.cars[0].orderId, aliceOrderId)

        // 重复提车幂等
        const again = await api(server.base, `/api/cars/orders/${aliceOrderId}/deliver`, {
            token: tokens.alice,
            method: 'POST',
            body: {},
        })

        assert.equal(again.status, 200)
        assert.equal(again.data.repeated, true)
        assert.equal(again.data.car.id, delivered.data.car.id)
    })

    await t.test('非车主不能提车 / 取消', async () =>
    {
        const deliver = await api(server.base, `/api/cars/orders/${aliceOrderId}/deliver`, {
            token: tokens.bob,
            method: 'POST',
            body: {},
        })

        assert.equal(deliver.status, 404)
        assert.equal(deliver.data.error, 'notOwner')

        const cancel = await api(server.base, `/api/cars/orders/${aliceOrderId}/cancel`, {
            token: tokens.bob,
            method: 'POST',
            body: {},
        })

        assert.equal(cancel.status, 404)
        assert.equal(cancel.data.error, 'notOwner')
    })

    await t.test('取消订单：退 80%，写退款流水，重复取消幂等', async () =>
    {
        const created = await quote(server.base, tokens.dave, carConfig())
        const placed = await order(server.base, tokens.dave, created.data.quote.id)

        assert.equal(placed.status, 200)
        assert.equal(placed.data.balance, 3400)

        const cancelled = await api(server.base, `/api/cars/orders/${placed.data.order.id}/cancel`, {
            token: tokens.dave,
            method: 'POST',
            body: {},
        })

        assert.equal(cancelled.status, 200)
        assert.equal(cancelled.data.refund, 1280)
        assert.equal(cancelled.data.balance, 4680)
        assert.equal(cancelled.data.order.status, 'cancelled')

        const points = await api(server.base, '/api/points?leaderboard=1', { token: tokens.dave })
        assert.equal(points.data.ledger[0].kind, 'car_refund')
        assert.equal(points.data.ledger[0].from.username, 'factory')
        assert.equal(points.data.ledger[0].to.username, 'dave')
        assert.equal(points.data.ledger[0].amount, 1280)

        const again = await api(server.base, `/api/cars/orders/${placed.data.order.id}/cancel`, {
            token: tokens.dave,
            method: 'POST',
            body: {},
        })

        assert.equal(again.status, 200)
        assert.equal(again.data.repeated, true)
        assert.equal(again.data.refund, 0)

        const pointsAgain = await api(server.base, '/api/points?brief=1', { token: tokens.dave })
        assert.equal(pointsAgain.data.balance, 4680)
    })

    await t.test('已提车订单不能取消', async () =>
    {
        const result = await api(server.base, `/api/cars/orders/${aliceOrderId}/cancel`, {
            token: tokens.alice,
            method: 'POST',
            body: {},
        })

        assert.equal(result.status, 400)
        assert.equal(result.data.error, 'status')
    })
})
