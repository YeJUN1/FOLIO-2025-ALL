/**
 * 造车厂定价与配置校验（前端 / 服务端共用同一份，避免两边价格漂移）
 *
 * 服务端只信任这里的计算结果：前端传来的配置先 normalize，再由 quoteCar 算价，
 * 报价落库后下单直接读库里的价格，客户端改不了价。
 */

export const CAR_MODELS = {
    compact: { price: 800, buildSeconds: 3 * 60 },
    gt: { price: 1600, buildSeconds: 6 * 60 },
    baja: { price: 2400, buildSeconds: 10 * 60 },
}

export const CAR_FINISHES = { gloss: 0, matte: 0, metal: 200 }
export const CAR_WHEELS = { classic: 0, sport: 300, offroad: 500 }
export const CAR_WINGS = { none: 0, small: 250, big: 450 }
export const CAR_LIGHTS = { stock: 0, neon: 200, breath: 350 }
export const CAR_LIVERIES = { none: 0, stripes: 400, gradient: 600 }

export const CAR_EXPRESS_MULTIPLIER = 1.4
export const CAR_QUOTE_TTL_MS = 10 * 60 * 1000
export const CAR_DAILY_ORDER_LIMIT = 3
export const CAR_CANCEL_REFUND_RATE = 0.8

function clamp01(value, fallback)
{
    const number = Number(value)

    return Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : fallback
}

function pick(value, options, fallback)
{
    const key = String(value || '')

    return Object.prototype.hasOwnProperty.call(options, key) ? key : fallback
}

/**
 * 校验并归一化配置。非法配置返回 null。
 */
export function normalizeCarConfig(raw)
{
    if(!raw || typeof raw !== 'object' || Array.isArray(raw))
        return null

    const model = String(raw.model || '')

    if(!Object.prototype.hasOwnProperty.call(CAR_MODELS, model))
        return null

    const paint = raw.paint && typeof raw.paint === 'object' ? raw.paint : {}
    const finish = pick(paint.finish ?? raw.finish, CAR_FINISHES, null)

    if(!finish)
        return null

    return {
        model,
        paint: {
            h: clamp01(paint.h, 0.61),
            s: clamp01(paint.s, 0.82),
            l: clamp01(paint.l, 0.5),
            finish,
        },
        wheels: pick(raw.wheels, CAR_WHEELS, 'classic'),
        wing: pick(raw.wing, CAR_WINGS, 'none'),
        lights: pick(raw.lights, CAR_LIGHTS, 'stock'),
        livery: pick(raw.livery, CAR_LIVERIES, 'none'),
        express: raw.express === true,
    }
}

/**
 * 按配置算价与工时。配置必须来自 normalizeCarConfig。
 */
export function quoteCar(config)
{
    const model = CAR_MODELS[config.model]

    const breakdown = {
        base: model.price,
        paint: CAR_FINISHES[config.paint.finish],
        wheels: CAR_WHEELS[config.wheels],
        wing: CAR_WINGS[config.wing],
        lights: CAR_LIGHTS[config.lights],
        livery: CAR_LIVERIES[config.livery],
        express: 0,
    }

    let price = breakdown.base + breakdown.paint + breakdown.wheels + breakdown.wing + breakdown.lights + breakdown.livery
    let buildSeconds = model.buildSeconds

    if(config.express)
    {
        const expressPrice = Math.ceil(price * CAR_EXPRESS_MULTIPLIER)

        breakdown.express = expressPrice - price
        price = expressPrice
        buildSeconds = Math.max(30, Math.round(buildSeconds * 0.5))
    }

    return { price, breakdown, buildSeconds }
}
