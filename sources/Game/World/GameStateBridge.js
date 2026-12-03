import { Game } from '../Game.js'
import { I18n } from '../I18n.js'
import { getTier } from '../PointsConfig.js'

/**
 * 游戏状态桥接层
 *
 * 把当前游戏状态整理成结构化快照，通过 postMessage 发给嵌入的 DeepTutor：
 * - 打开面板 / iframe 加载完成后主动推送
 * - 之后每秒检查一次，状态变化才推送（坐标保留 1 位小数，避免高频刷屏）
 * - 收到 DeepTutor 的 `folio:request-game-context` 时立即回推
 *
 * 消息格式（父窗口 -> DeepTutor）：
 * {
 *   type: 'folio:game-context',
 *   version: 1,
 *   sentAt: 1680000000000,
 *   state: { language, player, location, points, server, session },
 *   summary: '【游戏状态】...'
 * }
 *
 * 消息格式（DeepTutor -> 父窗口）：
 * { type: 'folio:request-game-context' }
 *
 * DeepTutor 侧可按 origin 与 event.source 校验后读取 state / summary。
 */

const MESSAGE_TYPE = 'folio:game-context'
const REQUEST_TYPE = 'folio:request-game-context'
const VERSION = 1

const AREA_LABELS = {
    achievements: 'Achievements',
    altar: 'Altar',
    behindTheScene: 'Behind the scene',
    bowling: 'Bowling',
    career: 'Career',
    circuit: 'Circuit',
    cookie: 'Cookie',
    lab: 'Lab',
    landing: 'Landing',
    projects: 'Projects',
    social: 'Social',
    toilet: 'Toilet',
    timeMachine: 'Time machine',
}

export class GameStateBridge
{
    constructor()
    {
        this.game = Game.getInstance()
        this.territories = []
        this.frameElement = null
        this.targetWindow = null
        this.targetOrigin = ''
        this.timer = null
        this.lastSignature = ''
        this.onChange = null

        this.loadTerritories()
    }

    async loadTerritories()
    {
        try
        {
            const response = await fetch('territory/territory.json?cb=1')

            if(!response.ok)
                return

            const description = await response.json()
            this.territories = Array.isArray(description?.territories)
                ? description.territories
                : description?.rect ? [ { rect: description.rect, name: null } ] : []
        }
        catch
        {
            // 没有领地数据时只上报坐标
        }
    }

    attach(frameElement, origin)
    {
        this.detach()

        this.frameElement = frameElement
        this.targetWindow = frameElement.contentWindow
        this.targetOrigin = origin

        this.frameLoadHandler = () =>
        {
            this.send(true)
        }
        frameElement.addEventListener('load', this.frameLoadHandler)

        window.addEventListener('message', this.onMessage)

        this.timer = window.setInterval(() =>
        {
            this.send()
        }, 1000)

        this.send(true)
    }

    detach()
    {
        if(this.timer)
            window.clearInterval(this.timer)

        this.timer = null
        window.removeEventListener('message', this.onMessage)

        if(this.frameElement && this.frameLoadHandler)
            this.frameElement.removeEventListener('load', this.frameLoadHandler)

        this.frameLoadHandler = null
        this.frameElement = null
        this.targetWindow = null
        this.targetOrigin = ''
    }

    onMessage = (event) =>
    {
        if(!this.targetWindow || event.source !== this.targetWindow)
            return

        if(this.targetOrigin && event.origin !== this.targetOrigin)
            return

        if(event.data?.type === REQUEST_TYPE)
            this.send(true)
    }

    send(force = false)
    {
        if(!this.targetWindow)
            return

        const state = this.collect()

        if(!state)
            return

        const signature = JSON.stringify(state)

        if(!force && signature === this.lastSignature)
            return

        this.lastSignature = signature

        const summary = this.formatContext(state)

        this.targetWindow.postMessage({
            type: MESSAGE_TYPE,
            version: VERSION,
            sentAt: Date.now(),
            state,
            summary,
        }, this.targetOrigin)

        if(this.onChange)
            this.onChange(state, this.formatShort(state))
    }

    collect()
    {
        const game = this.game
        const player = game.player

        if(!player)
            return null

        const walking = !!game.character?.active
        const onboardTrain = !!game.trainBoarded
        const position = walking ? game.character.position : player.position

        if(!position)
            return null

        const x = Math.round(position.x * 10) / 10
        const z = Math.round(position.z * 10) / 10
        const rawSpeed = walking ? game.character.speed : game.physicalVehicle?.xzSpeed || 0
        const speed = Math.max(0, Math.round(rawSpeed * 3.6))
        const mode = onboardTrain ? 'train' : walking ? 'walking' : 'driving'

        const balance = Number(game.points?.state?.balance) || 0
        const { index, tier } = getTier(balance)
        const tierKey = `tier.${tier.name}`
        const tierLabel = I18n.t(tierKey) === tierKey ? tier.name : I18n.t(tierKey)

        return {
            language: I18n.language,
            player: {
                x,
                z,
                speed,
                mode,
            },
            location: {
                territory: this.findTerritory(x, z),
                area: this.findNearestArea(x, z),
            },
            points: {
                balance,
                tier: tier.name,
                tierLabel,
                level: index + 1,
                rank: game.points?.online?.rank || 0,
                onlineCount: game.points?.online?.count || 0,
            },
            server: {
                connected: !!game.server?.connected,
            },
            session: {
                elapsedSeconds: Math.round(game.ticker?.elapsed || 0),
            },
        }
    }

    findTerritory(x, z)
    {
        for(const territory of this.territories)
        {
            const rect = territory.rect

            if(!rect)
                continue

            if(x >= rect.minX && x <= rect.maxX && z >= rect.minZ && z <= rect.maxZ)
                return territory.name || null
        }

        return null
    }

    findNearestArea(x, z)
    {
        const areas = this.game.world?.areas

        if(!areas)
            return null

        let nearest = null

        for(const [ key, area ] of Object.entries(areas))
        {
            const center = area?.position || area?.center

            if(!center || !Number.isFinite(center.x) || !Number.isFinite(center.z))
                continue

            const distance = Math.hypot(center.x - x, center.z - z)

            if(!nearest || distance < nearest.distance)
                nearest = { key, label: AREA_LABELS[key] || key, distance: Math.round(distance) }
        }

        // 超过 150m 就不算「靠近」
        return nearest && nearest.distance <= 150 ? nearest : null
    }

    formatShort(state)
    {
        const place = state.location.territory
            || state.location.area?.label
            || I18n.t('bridge.island')

        const motion = state.player.mode === 'train'
            ? I18n.t('bridge.onTrain')
            : state.player.mode === 'walking'
                ? I18n.t('bridge.onFoot')
                : `${state.player.speed} km/h`

        return `📍 ${place} · ${state.points.tierLabel} · ${motion}`
    }

    formatContext(state, language = I18n.language)
    {
        const { player, location, points, server } = state
        const territory = location.territory
        const area = location.area?.label
        const rank = points.rank ? ` ${points.rank}/${points.onlineCount}` : ''

        if(language === 'zh')
        {
            const place = territory
                ? `位于「${territory}」领地`
                : area ? `靠近 ${area}` : '在岛屿上'
            const motion = player.mode === 'train'
                ? '正在乘坐火车'
                : player.mode === 'walking'
                    ? '正在步行'
                    : `正在驾驶（${player.speed} km/h）`

            return `【游戏状态】${place}，坐标 (${player.x}, ${player.z})；${motion}；积分 ${points.balance}（${points.tierLabel}${rank}）；多人服务器${server.connected ? '在线' : '离线'}。`
        }

        const place = territory
            ? `inside ${territory}'s territory`
            : area ? `near ${area}` : 'on the island'
        const motion = player.mode === 'train'
            ? 'riding the train'
            : player.mode === 'walking'
                ? 'on foot'
                : `driving at ${player.speed} km/h`

        return `[Game state] ${place} at (${player.x}, ${player.z}); ${motion}; points ${points.balance} (${points.tierLabel}${rank}); multiplayer ${server.connected ? 'online' : 'offline'}.`
    }
}
