import { clamp } from 'three/src/math/MathUtils.js'
import { Game } from './Game.js'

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
        
        this.setLocations()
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