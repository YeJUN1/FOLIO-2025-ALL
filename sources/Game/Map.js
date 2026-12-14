import { clamp } from 'three/src/math/MathUtils.js'
import { Game } from './Game.js'
import { fenceEnclosureZone } from '../data/fenceEnclosure.js'

export class Map
{
    constructor()
    {
        this.game = Game.getInstance()

        this.initiated = false
        this.pendingTerritoryLabels = []
        this.territoryLabelElements = []
        this.modal = this.game.modals.items.get('map')
        this.element = this.modal.element.querySelector('.js-map-container')

        this.setTrigger()
        this.setInputs()

        this.modal.events.on('open', () =>
        {
            if(!this.initiated)
                this.init()

            this.texture.update()
        })
    }

    init()
    {
        this.initiated = true

        this.setTerritoryZones()
        this.setLocations()
        this.setFencedZone()
        this.setPlayer()
        this.setBoats()
        this.setTexture()

        // 补画 init 之前登记过的领地标注（Territory 异步数据可能早于地图初始化）
        for(const territory of this.pendingTerritoryLabels)
            this.addTerritoryLabel(territory)
        this.pendingTerritoryLabels = []

        this.game.ticker.events.on('tick', () =>
        {
            this.update()
        }, 14)
    }

    /**
     * 领地色块：半透明填充方框 + 中心人名（无边框、无其他文字）。
     * 数据与 scripts/territory-map.mjs 登记册保持一致，改范围/配色两处同步。
     */
    setTerritoryZones()
    {
        for(const zone of Map.TERRITORY_ZONES)
        {
            const a = this.worldToMap({ x: zone.rect.minX, z: zone.rect.minZ })
            const b = this.worldToMap({ x: zone.rect.maxX, z: zone.rect.maxZ })

            const element = document.createElement('div')
            element.classList.add('territory-zone')
            element.style.left = `${a.x * 100}%`
            element.style.top = `${a.y * 100}%`
            element.style.width = `${(b.x - a.x) * 100}%`
            element.style.height = `${(b.y - a.y) * 100}%`
            element.style.background = this.hexToRgba(zone.color, 0.35)
            element.innerHTML = /* html */`<span class="name">${zone.name}</span>`

            this.element.append(element)
        }
    }

    hexToRgba(_hex, _alpha)
    {
        const n = parseInt(_hex.slice(1), 16)

        return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${_alpha})`
    }

    /**
     * 「划地盘」领地名字标注：在矩形中心加一个常驻名牌，随地图数据（territory.json）
     * 同步给所有玩家（共享同一份 static 资源）
     */
    addTerritoryLabel(_territory)
    {
        if(!this.initiated)
        {
            this.pendingTerritoryLabels.push(_territory)
            return
        }

        const rect = _territory.rect
        const center = this.worldToMap({ x: (rect.minX + rect.maxX) / 2, z: (rect.minZ + rect.maxZ) / 2 })

        const element = document.createElement('div')
        element.classList.add('territory-label')
        element.innerHTML = /* html */`<div class="name">${_territory.name}</div>`
        element.style.left = `${center.x * 100}%`
        element.style.top = `${center.y * 100}%`
        element.style.zIndex = Math.round(center.y * 1000)

        this.element.append(element)
        this.territoryLabelElements.push(element)
    }

    setLocations()
    {
        this.locations = {}
        this.locations.items = [
            { name: 'Achievements', respawnName: 'achievements', offset: { x: 0, y: -0.01 } },
            { name: 'Altar', respawnName: 'altar', offset: { x: 0, y: -0.05 } },
            { name: 'Behind<br /> the scene', respawnName: 'behindTheScene', offset: { x: 0.01, y: 0 } },
            { name: 'Bowling', respawnName: 'bowling', offset: { x: -0.08, y: 0.03 } },
            { name: 'Career', respawnName: 'career', offset: { x: 0, y: -0.06 } },
            { name: 'Circuit', respawnName: 'circuit', offset: { x: -0.08, y: -0.05 } },
            { name: 'Cookie', respawnName: 'cookie', offset: { x: -0.02, y: -0.01 } },
            { name: 'Lab', respawnName: 'lab', offset: { x: -0.03, y: 0 } },
            { name: 'Landing', respawnName: 'landing', offset: { x: 0.02, y: 0 } },
            { name: 'Projects', respawnName: 'projects', offset: { x: 0, y: -0.02 } },
            { name: 'Social', respawnName: 'social', offset: { x: -0.01, y: -0.04 } },
            { name: 'Time Machine', respawnName: 'timeMachine', offset: { x: 0, y: 0 } },
        ]

        for(const item of this.locations.items)
        {
            const respawn = this.game.respawns.getByName(item.respawnName)
            const mapPosition = this.worldToMap(respawn.position)

            // HTML
            const html = /* html */`
                <div class="pin"></div>
                <div class="name-container">
                    <div class="name">${item.name}</div>
                </div>
            `

            const element = document.createElement('div')
            element.classList.add('location')
            element.innerHTML = html
            element.style.left = `${(mapPosition.x + item.offset.x)* 100}%`
            element.style.top = `${(mapPosition.y + item.offset.y)* 100}%`
            element.style.zIndex = Math.round(mapPosition.y * 1000)
            
            this.element.append(element)

            element.addEventListener('click', () =>
            {
                this.game.player.respawn(item.respawnName, () =>
                {
                    this.game.view.focusPoint.isTracking = true
                })
                this.game.modals.close()
            })
        }
    }
    
    setFencedZone()
    {
        // Outline the area the player drew on the map and which is now fenced (World/Fences.js)
        const northWest = this.worldToMap({ x: fenceEnclosureZone.west, z: fenceEnclosureZone.north })
        const southEast = this.worldToMap({ x: fenceEnclosureZone.east, z: fenceEnclosureZone.south })

        const element = document.createElement('div')
        element.classList.add('fenced-zone')
        element.innerHTML = /* html */`
            <div class="name-container">
                <div class="name">Fenced<br /> area</div>
            </div>
        `
        element.style.left = `${northWest.x * 100}%`
        element.style.top = `${northWest.y * 100}%`
        element.style.width = `${(southEast.x - northWest.x) * 100}%`
        element.style.height = `${(southEast.y - northWest.y) * 100}%`

        this.element.append(element)
    }

    setPlayer()
    {
        this.player = {}
        this.player.element = this.element.querySelector('.js-player')
        this.player.roundedPosition = { x: 0, y: 0 }
    }
    
    setTexture()
    {
        this.texture = {}
        this.texture.element = this.element.querySelector('.js-texture')
        this.texture.previousUrl = null

        this.texture.element.addEventListener('load', () =>
        {
            this.texture.element.classList.add('is-visible')
        })
        
        this.texture.update = () =>
        {
            const url = this.game.dayCycles.intervalEvents.get('night').inInterval ? 'ui/map/map-night.webp' : 'ui/map/map-day.webp'

            if(url !== this.texture.previousUrl)
            {
                this.texture.element.classList.remove('is-visible')
                this.texture.previousUrl = url
                this.texture.element.src = url
            }
        }
    }

    setTrigger()
    {
        const element = this.game.domElement.querySelector('.js-map-trigger')
        
        element.addEventListener('click', (event) =>
        {
            this.game.modals.open('map')
        })
        element.addEventListener('keydown', (event) =>
        {
            event.preventDefault()
        })
    }

    setInputs()
    {
        // Inputs keyboard
        this.game.inputs.addActions([
            { name: 'map', categories: [ 'modal', 'menu', 'wandering' ], keys: [ 'Keyboard.m', 'Keyboard.KeyM' ] },
        ])
        this.game.inputs.events.on('map', (action) =>
        {
            if(action.active)
            {
                if(!this.modal.isOpen)
                    this.game.modals.open('map')
                else
                    this.game.modals.close()
            }
        })
    }

    worldToMap(coordinates)
    {
        let x = coordinates.x
        let y = typeof coordinates.z !== 'undefined' ? coordinates.z : coordinates.y

        x /= this.game.terrain.size
        y /= this.game.terrain.size

        x += 0.5
        y += 0.5

        x = clamp(x, 0, 1)
        y = clamp(y, 0, 1)

        return { x, y }
    }

    update()
    {
        if(!this.modal.isOpen)
            return

        const playerRoundedX = Math.round(this.game.player.position.x)
        const playerRoundedY = Math.round(this.game.player.position.z)

        if(playerRoundedX !== this.player.roundedPosition.x || playerRoundedY !== this.player.roundedPosition.y)
        {
            this.player.roundedPosition.x = playerRoundedX
            this.player.roundedPosition.y = playerRoundedY

            const playerCoordinates = this.worldToMap(this.player.roundedPosition)
            const x = Math.round(playerCoordinates.x * 1000) / 10
            const y = Math.round(playerCoordinates.y * 1000) / 10

            this.player.element.style.left = `${x}%`
            this.player.element.style.top = `${y}%`
            // 开船时箭头跟着船转（getActiveVehicle 零分支）
            this.player.element.style.transform = `rotate(${-this.game.player.getActiveVehicle().yRotation}rad)`
        }

        this.updateBoats()
    }

    /**
     * 地图上给每条船一个会随船移动 / 旋转的图标（像车那样）。
     * Map 比 Boats 先建，所以这里拿不到船也没关系：updateBoats 里会按需补建。
     */
    setBoats()
    {
        this.boats = {}
        this.boats.elements = {}

        const boats = this.game.boats

        if(!boats)
            return

        for(const boat of boats.list)
            this.createBoatElement(boat)
    }

    createBoatElement(boat)
    {
        const el = document.createElement('div')
        el.style.cssText = 'position:absolute;top:0;left:0;pointer-events:none;'

        // 一个向上指的青绿三角，用 rotate(-yRotation) 把船头方向映到图上
        const arrow = document.createElement('div')
        arrow.style.cssText = 'width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;border-bottom:15px solid #4dd6ff;filter:drop-shadow(0 0 3px #251f2b);transform:translate(-50%,-50%);'
        el.appendChild(arrow)

        this.element.appendChild(el)

        this.boats.elements[boat.id] = { el, arrow }
    }

    updateBoats()
    {
        const boats = this.game.boats

        if(!boats || !this.boats || !this.boats.elements)
            return

        for(const boat of boats.list)
        {
            let entry = this.boats.elements[boat.id]

            if(!entry)
            {
                this.createBoatElement(boat)
                entry = this.boats.elements[boat.id]
            }

            const pos = boat.position
            const coords = this.worldToMap({ x: Math.round(pos.x), z: Math.round(pos.z) })

            entry.el.style.left = `${coords.x * 100}%`
            entry.el.style.top = `${coords.y * 100}%`
            entry.arrow.style.transform = `translate(-50%,-50%) rotate(${-boat.yRotation}rad)`
        }
    }
}

// 领地色块登记册（与 scripts/territory-map.mjs 一致；世界坐标 x/z ∈ [-96,96]）
Map.TERRITORY_ZONES = [
    { name: '舒雯',   color: '#ff80ab', rect: { minX: -96,   maxX: -37.2, minZ: -96,   maxZ: -16.2 } },
    { name: '须翊恒', color: '#ffd600', rect: { minX: -13.5, maxX: 95.1,  minZ: 28.7,  maxZ: 94.4 } },
    { name: '唐一琳', color: '#00e5ff', rect: { minX: 16,    maxX: 86,    minZ: -37,   maxZ: 27.4 } },
    { name: '丁浩宸', color: '#00c853', rect: { minX: -6.5,  maxX: 46.5,  minZ: -73.3, maxZ: -40.3 } },
    { name: '龚浩翔', color: '#2979ff', rect: { minX: -96,   maxX: -13.5, minZ: 23,    maxZ: 80 } },
    { name: '陈艾琳', color: '#d500f9', rect: { minX: -96,   maxX: -12,   minZ: -6,    maxZ: 46 } },
    { name: '黄骁',   color: '#b0bec5', rect: { minX: -94,   maxX: -74,   minZ: 81,    maxZ: 95 } },
    { name: '叶俊',   color: '#ff1744', rect: { minX: -42,   maxX: 10,    minZ: -8,    maxZ: 22 } },
]