/**
 * 造车厂接口（报价 / 下单 / 订单 / 提车 / 车库 / 展厅 / 点赞）
 *
 * 由 account-server.js 注入数据库与账号/积分工具，保持「余额权威在账号服务」这条线：
 * - 报价落库，10 分钟内有效；下单只认库里的价格，前端改不了价
 * - 支付与扣款在同一个事务里完成，并写 point_ledger（kind = car_order）
 * - 同一报价只能下一单，重复提交幂等返回原订单，不会重复扣款
 * - 工时按服务端时间算，离线也继续；提车后写入 cars，订单变 delivered
 * - 展厅公开可看；点赞每人每车一次、可取消，车主 +5 积分（24 小时上限 50）
 */

import crypto from 'node:crypto'
import {
    CAR_CANCEL_REFUND_RATE,
    CAR_DAILY_ORDER_LIMIT,
    CAR_MODELS,
    CAR_QUOTE_TTL_MS,
    normalizeCarConfig,
    quoteCar,
} from '../../shared/carPricing.js'

const ORDER_WINDOW_MS = 24 * 60 * 60 * 1000
const FACTORY_ACCOUNT = 'factory'
const MAX_LISTED_ORDERS = 30
const MAX_LISTED_CARS = 50

// 展厅与点赞
const CAR_LIKE_BONUS = 5
const CAR_LIKE_DAILY_CAP = 50
const MAX_SHOWROOM_CARS = 120
const SHOWROOM_SORTS = new Set([ 'latest', 'likes', 'price' ])

export function ensureCarTables(db)
{
    db.exec(`
        -- 报价单：价格与工时分由服务端算好落库，10 分钟内可用
        CREATE TABLE IF NOT EXISTS car_quotes (
            id             TEXT PRIMARY KEY,
            owner          TEXT NOT NULL,
            config         TEXT NOT NULL,
            price          INTEGER NOT NULL,
            build_seconds  INTEGER NOT NULL,
            created_at     INTEGER NOT NULL,
            expires_at     INTEGER NOT NULL,
            used           INTEGER NOT NULL DEFAULT 0
        );

        -- 订单：quoted 阶段不落库，付款成功即进入 building
        CREATE TABLE IF NOT EXISTS car_orders (
            id            TEXT PRIMARY KEY,
            quote_id      TEXT NOT NULL,
            owner         TEXT NOT NULL,
            config        TEXT NOT NULL,
            price         INTEGER NOT NULL,
            status        TEXT NOT NULL,
            quote_at      INTEGER NOT NULL,
            paid_at       INTEGER,
            ready_at      INTEGER,
            delivered_at  INTEGER,
            cancelled_at  INTEGER
        );

        -- 车库：提车后写入，一条订单最多对应一辆车
        CREATE TABLE IF NOT EXISTS cars (
            id          TEXT PRIMARY KEY,
            owner       TEXT NOT NULL,
            order_id    TEXT,
            model       TEXT NOT NULL,
            config      TEXT NOT NULL,
            price       INTEGER NOT NULL,
            created_at  INTEGER NOT NULL
        );

        -- 展厅点赞：每人每车一条，取消即删除
        CREATE TABLE IF NOT EXISTS car_likes (
            car_id    TEXT NOT NULL,
            username  TEXT NOT NULL,
            at        INTEGER NOT NULL,
            PRIMARY KEY (car_id, username)
        );

        CREATE INDEX IF NOT EXISTS car_quotes_owner ON car_quotes (owner, expires_at);
        CREATE UNIQUE INDEX IF NOT EXISTS car_orders_quote ON car_orders (quote_id);
        CREATE INDEX IF NOT EXISTS car_orders_owner ON car_orders (owner, quote_at);
        CREATE INDEX IF NOT EXISTS cars_owner ON cars (owner, created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS cars_order ON cars (order_id);
        CREATE INDEX IF NOT EXISTS car_likes_car ON car_likes (car_id);
    `)
}

function parseJson(text)
{
    try
    {
        return JSON.parse(text)
    }
    catch
    {
        return null
    }
}

function settleOrder(db, row, now)
{
    if(row.status === 'building' && row.ready_at && now >= row.ready_at)
    {
        db.prepare("UPDATE car_orders SET status = 'ready' WHERE id = ? AND status = 'building'").run(row.id)
        row.status = 'ready'
    }

    return row
}

function serializeOrder(row, now)
{
    return {
        id: row.id,
        config: parseJson(row.config),
        price: row.price,
        status: row.status,
        quoteAt: row.quote_at,
        paidAt: row.paid_at,
        readyAt: row.ready_at,
        deliveredAt: row.delivered_at,
        cancelledAt: row.cancelled_at,
        remainingSeconds: row.status === 'building'
            ? Math.max(0, Math.ceil((row.ready_at - now) / 1000))
            : 0,
    }
}

function serializeCar(row)
{
    return {
        id: row.id,
        orderId: row.order_id,
        model: row.model,
        config: parseJson(row.config),
        price: row.price,
        createdAt: row.created_at,
    }
}

function serializeShowroomCar(row, likeCount, likedByMe, viewer)
{
    return {
        id: row.id,
        orderId: row.order_id,
        model: row.model,
        config: parseJson(row.config),
        price: row.price,
        createdAt: row.created_at,
        owner: row.owner,
        ownerName: row.owner_display || row.owner,
        ownerAdmin: row.owner_role === 'admin',
        likeCount,
        likedByMe,
        mine: Boolean(viewer && viewer.username === row.owner),
    }
}

function countRecentOrders(db, username, now)
{
    const row = db.prepare(`
        SELECT COUNT(*) AS count
        FROM car_orders
        WHERE owner = ? AND quote_at > ?
    `).get(username, now - ORDER_WINDOW_MS)

    return Number(row ? row.count : 0)
}

export function createCarFactory({
    getDb,
    sendJson,
    requireAccount,
    withTransaction,
    ensureWallet,
    getBalance,
    notifyMultiplayer,
    readJsonBody,
    getAccountFromRequest,
})
{
    // POST /api/cars/quote：校验配置并生成 10 分钟有效的报价
    async function quote(request, response)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        const account = requireAccount(request, response)

        if(!account)
            return

        const body = await readJsonBody(request)
        const config = normalizeCarConfig(body && body.config)

        if(!config)
            return sendJson(response, 400, { error: 'config' })

        const priced = quoteCar(config)
        const now = Date.now()
        const id = crypto.randomUUID()
        const expiresAt = now + CAR_QUOTE_TTL_MS

        db.prepare(`
            INSERT INTO car_quotes (id, owner, config, price, build_seconds, created_at, expires_at, used)
            VALUES (?, ?, ?, ?, ?, ?, ?, 0)
        `).run(id, account.username, JSON.stringify(config), priced.price, priced.buildSeconds, now, expiresAt)

        // 顺手清掉一小时前的过期报价，表不会无限长大
        db.prepare('DELETE FROM car_quotes WHERE expires_at < ?').run(now - 60 * 60 * 1000)

        sendJson(response, 200, {
            ok: true,
            quote: {
                id,
                config,
                price: priced.price,
                breakdown: priced.breakdown,
                buildSeconds: priced.buildSeconds,
                expiresAt,
            },
            balance: getBalance(account.username),
        })
    }

    // POST /api/cars/orders：按报价单支付并开始生产
    async function createOrder(request, response)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        const account = requireAccount(request, response)

        if(!account)
            return

        const body = await readJsonBody(request)
        const quoteId = String((body && body.quote_id) || '').trim()

        if(!quoteId)
            return sendJson(response, 400, { error: 'quoteInvalid' })

        const quoteRow = db.prepare('SELECT * FROM car_quotes WHERE id = ?').get(quoteId)

        if(!quoteRow || quoteRow.owner !== account.username)
            return sendJson(response, 400, { error: 'quoteInvalid' })

        // 同一报价重复提交：直接返回原订单，不重复扣款
        const existing = db.prepare('SELECT * FROM car_orders WHERE quote_id = ?').get(quoteId)

        if(existing)
        {
            const now = Date.now()
            settleOrder(db, existing, now)

            return sendJson(response, 200, {
                ok: true,
                repeated: true,
                order: serializeOrder(existing, now),
                balance: getBalance(account.username),
            })
        }

        if(quoteRow.used)
            return sendJson(response, 400, { error: 'quoteInvalid' })

        const now = Date.now()

        if(quoteRow.expires_at < now)
            return sendJson(response, 400, { error: 'quoteExpired' })

        if(countRecentOrders(db, account.username, now) >= CAR_DAILY_ORDER_LIMIT)
            return sendJson(response, 400, { error: 'orderLimit' })

        let result

        try
        {
            result = withTransaction(() =>
            {
                ensureWallet(account.username)

                const wallet = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(account.username)
                const balance = Math.max(0, wallet ? wallet.balance : 0)

                if(balance < quoteRow.price)
                    return { error: 'balance' }

                const next = balance - quoteRow.price
                const orderId = crypto.randomUUID()
                const paidAt = Date.now()

                db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                    .run(next, paidAt, account.username)
                db.prepare(`
                    INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                    VALUES (?, 'car_order', ?, ?, ?, ?)
                `).run(paidAt, account.username, FACTORY_ACCOUNT, quoteRow.price, next)
                db.prepare(`
                    INSERT INTO car_orders (id, quote_id, owner, config, price, status, quote_at, paid_at, ready_at)
                    VALUES (?, ?, ?, ?, ?, 'building', ?, ?, ?)
                `).run(
                    orderId,
                    quoteId,
                    account.username,
                    quoteRow.config,
                    quoteRow.price,
                    quoteRow.created_at,
                    paidAt,
                    paidAt + quoteRow.build_seconds * 1000
                )
                db.prepare('UPDATE car_quotes SET used = 1 WHERE id = ?').run(quoteId)

                return { orderId, balance: next }
            })
        }
        catch(error)
        {
            // 同一报价并发提交时，唯一索引会挡住第二笔；此时返回已创建的订单
            const raced = db.prepare('SELECT * FROM car_orders WHERE quote_id = ?').get(quoteId)

            if(raced)
            {
                const racedNow = Date.now()
                settleOrder(db, raced, racedNow)

                return sendJson(response, 200, {
                    ok: true,
                    repeated: true,
                    order: serializeOrder(raced, racedNow),
                    balance: getBalance(account.username),
                })
            }

            console.error('下单失败：', error)
            return sendJson(response, 500, { error: 'server' })
        }

        if(result.error === 'balance')
            return sendJson(response, 400, { error: 'balance' })

        notifyMultiplayer([ account.username ])

        const row = db.prepare('SELECT * FROM car_orders WHERE id = ?').get(result.orderId)
        const settledNow = Date.now()

        settleOrder(db, row, settledNow)

        sendJson(response, 200, {
            ok: true,
            order: serializeOrder(row, settledNow),
            balance: result.balance,
        })
    }

    // GET /api/cars/orders：我的订单（含倒计时）
    async function listOrders(request, response)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        const account = requireAccount(request, response)

        if(!account)
            return

        const now = Date.now()
        const rows = db.prepare(`
            SELECT * FROM car_orders
            WHERE owner = ?
            ORDER BY quote_at DESC
            LIMIT ?
        `).all(account.username, MAX_LISTED_ORDERS)

        for(const row of rows)
            settleOrder(db, row, now)

        sendJson(response, 200, {
            ok: true,
            now,
            orders: rows.map((row) => serializeOrder(row, now)),
        })
    }

    // POST /api/cars/orders/:id/cancel：取消并退 80%
    async function cancelOrder(request, response, id)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        const account = requireAccount(request, response)

        if(!account)
            return

        const orderRow = db.prepare('SELECT * FROM car_orders WHERE id = ?').get(id)

        if(!orderRow || orderRow.owner !== account.username)
            return sendJson(response, 404, { error: 'notOwner' })

        const now = Date.now()

        settleOrder(db, orderRow, now)

        if(orderRow.status === 'cancelled')
        {
            return sendJson(response, 200, {
                ok: true,
                repeated: true,
                refund: 0,
                order: serializeOrder(orderRow, now),
                balance: getBalance(account.username),
            })
        }

        if(orderRow.status === 'delivered')
            return sendJson(response, 400, { error: 'status' })

        const refund = Math.floor(orderRow.price * CAR_CANCEL_REFUND_RATE)
        let balance

        try
        {
            balance = withTransaction(() =>
            {
                ensureWallet(account.username)

                const wallet = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(account.username)
                const next = Math.max(0, wallet ? wallet.balance : 0) + refund
                const at = Date.now()

                db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                    .run(next, at, account.username)
                db.prepare(`
                    INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                    VALUES (?, 'car_refund', ?, ?, ?, ?)
                `).run(at, FACTORY_ACCOUNT, account.username, refund, next)
                db.prepare("UPDATE car_orders SET status = 'cancelled', cancelled_at = ? WHERE id = ?")
                    .run(at, id)

                return next
            })
        }
        catch(error)
        {
            console.error('取消订单失败：', error)
            return sendJson(response, 500, { error: 'server' })
        }

        notifyMultiplayer([ account.username ])

        orderRow.status = 'cancelled'
        orderRow.cancelled_at = Date.now()

        sendJson(response, 200, {
            ok: true,
            refund,
            order: serializeOrder(orderRow, Date.now()),
            balance,
        })
    }

    // POST /api/cars/orders/:id/deliver：提车，写入车库
    async function deliverOrder(request, response, id)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        const account = requireAccount(request, response)

        if(!account)
            return

        const orderRow = db.prepare('SELECT * FROM car_orders WHERE id = ?').get(id)

        if(!orderRow || orderRow.owner !== account.username)
            return sendJson(response, 404, { error: 'notOwner' })

        const now = Date.now()

        settleOrder(db, orderRow, now)

        // 已交付：幂等返回同一辆车
        if(orderRow.status === 'delivered')
        {
            const existingCar = db.prepare('SELECT * FROM cars WHERE order_id = ?').get(id)

            return sendJson(response, 200, {
                ok: true,
                repeated: true,
                order: serializeOrder(orderRow, now),
                car: existingCar ? serializeCar(existingCar) : null,
            })
        }

        if(orderRow.status !== 'ready')
            return sendJson(response, 400, { error: 'status' })

        const config = parseJson(orderRow.config)
        const carId = crypto.randomUUID()

        try
        {
            withTransaction(() =>
            {
                db.prepare(`
                    INSERT INTO cars (id, owner, order_id, model, config, price, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                `).run(carId, account.username, id, config.model, orderRow.config, orderRow.price, Date.now())
                db.prepare("UPDATE car_orders SET status = 'delivered', delivered_at = ? WHERE id = ?")
                    .run(Date.now(), id)
            })
        }
        catch(error)
        {
            console.error('提车失败：', error)
            return sendJson(response, 500, { error: 'server' })
        }

        orderRow.status = 'delivered'
        orderRow.delivered_at = Date.now()

        const car = db.prepare('SELECT * FROM cars WHERE id = ?').get(carId)

        notifyMultiplayer([ account.username ])

        sendJson(response, 200, {
            ok: true,
            order: serializeOrder(orderRow, Date.now()),
            car: serializeCar(car),
        })
    }

    // GET /api/cars：我的车库
    async function listCars(request, response)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        const account = requireAccount(request, response)

        if(!account)
            return

        const rows = db.prepare(`
            SELECT * FROM cars
            WHERE owner = ?
            ORDER BY created_at DESC
            LIMIT ?
        `).all(account.username, MAX_LISTED_CARS)

        sendJson(response, 200, { ok: true, cars: rows.map(serializeCar) })
    }

    // GET /api/showroom：展厅公开列表（带 token 时补上「我点过赞 / 是我的车」）
    async function showroom(request, response)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        let url = null

        try
        {
            url = new URL(request.url, 'http://localhost')
        }
        catch
        {
            url = null
        }

        const model = url ? String(url.searchParams.get('model') || '') : ''
        const requestedSort = url ? String(url.searchParams.get('sort') || '') : ''
        const sort = SHOWROOM_SORTS.has(requestedSort) ? requestedSort : 'latest'
        const viewer = typeof getAccountFromRequest === 'function' ? getAccountFromRequest(request) : null

        const rows = db.prepare(`
            SELECT cars.*, users.display AS owner_display, users.role AS owner_role
            FROM cars
            LEFT JOIN users ON users.username = cars.owner
            ORDER BY cars.created_at DESC
            LIMIT ?
        `).all(MAX_SHOWROOM_CARS)

        const likeCounts = new Map()

        for(const row of db.prepare('SELECT car_id, COUNT(*) AS count FROM car_likes GROUP BY car_id').all())
            likeCounts.set(row.car_id, Number(row.count) || 0)

        const liked = new Set()

        if(viewer)
        {
            for(const row of db.prepare('SELECT car_id FROM car_likes WHERE username = ?').all(viewer.username))
                liked.add(row.car_id)
        }

        let cars = rows.map((row) => serializeShowroomCar(
            row,
            likeCounts.get(row.id) || 0,
            liked.has(row.id),
            viewer
        ))

        if(Object.prototype.hasOwnProperty.call(CAR_MODELS, model))
            cars = cars.filter((car) => car.model === model)

        if(sort === 'likes')
            cars.sort((a, b) => b.likeCount - a.likeCount || b.createdAt - a.createdAt)
        else if(sort === 'price')
            cars.sort((a, b) => b.price - a.price || b.createdAt - a.createdAt)

        sendJson(response, 200, {
            ok: true,
            now: Date.now(),
            sort,
            viewer: viewer ? viewer.username : null,
            cars,
        })
    }

    // POST /api/cars/:id/like：点赞 / 取消，幂等；车主 +5 积分，24 小时上限 50
    async function toggleLike(request, response, id)
    {
        const db = getDb()

        if(!db)
            return sendJson(response, 503, { error: 'server' })

        const account = requireAccount(request, response)

        if(!account)
            return

        const car = db.prepare('SELECT * FROM cars WHERE id = ?').get(id)

        if(!car)
            return sendJson(response, 404, { error: 'notFound' })

        const existing = db.prepare('SELECT * FROM car_likes WHERE car_id = ? AND username = ?').get(id, account.username)
        let liked = false
        let bonus = 0

        if(existing)
            db.prepare('DELETE FROM car_likes WHERE car_id = ? AND username = ?').run(id, account.username)
        else
        {
            // 并发重复点赞时只有第一条 INSERT 生效，避免重复加分
            const inserted = db.prepare('INSERT OR IGNORE INTO car_likes (car_id, username, at) VALUES (?, ?, ?)')
                .run(id, account.username, Date.now())

            liked = true

            // 给自己点赞不产生收益，避免用点赞给自己刷分
            if(inserted.changes > 0 && car.owner !== account.username)
                bonus = awardLikeBonus(db, car.owner)
        }

        const countRow = db.prepare('SELECT COUNT(*) AS count FROM car_likes WHERE car_id = ?').get(id)
        const likeCount = Number(countRow ? countRow.count : 0) || 0

        if(bonus > 0)
            notifyMultiplayer([ car.owner ])

        sendJson(response, 200, {
            ok: true,
            liked,
            likeCount,
            bonus,
            balance: getBalance(account.username),
        })
    }

    // 车主加分：按 24 小时流水累计，避免取消防刷
    function awardLikeBonus(db, owner)
    {
        try
        {
            return withTransaction(() =>
            {
                const now = Date.now()
                const row = db.prepare(`
                    SELECT COALESCE(SUM(amount), 0) AS total
                    FROM point_ledger
                    WHERE kind = 'car_like_bonus' AND to_username = ? AND at > ?
                `).get(owner, now - ORDER_WINDOW_MS)

                const earned = Number(row ? row.total : 0) || 0
                const room = CAR_LIKE_DAILY_CAP - earned

                if(room <= 0)
                    return 0

                const amount = Math.min(CAR_LIKE_BONUS, room)

                ensureWallet(owner)

                const wallet = db.prepare('SELECT balance FROM wallets WHERE username = ?').get(owner)
                const next = Math.max(0, wallet ? wallet.balance : 0) + amount

                db.prepare('UPDATE wallets SET balance = ?, updated_at = ? WHERE username = ?')
                    .run(next, now, owner)
                db.prepare(`
                    INSERT INTO point_ledger (at, kind, from_username, to_username, amount, balance_after)
                    VALUES (?, 'car_like_bonus', ?, ?, ?, ?)
                `).run(now, FACTORY_ACCOUNT, owner, amount, next)

                return amount
            })
        }
        catch(error)
        {
            console.error('点赞加分失败：', error)
            return 0
        }
    }

    return {
        quote,
        createOrder,
        listOrders,
        cancelOrder,
        deliverOrder,
        listCars,
        showroom,
        toggleLike,
    }
}
