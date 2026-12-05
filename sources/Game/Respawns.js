import * as THREE from 'three/webgpu'
import { Game } from './Game.js'

export class Respawns
{
    constructor(defaultName = 'territoryYeJun')
    {
        this.game = Game.getInstance()
        this.defaultName = defaultName

        this.setItems()
    }

    setItems()
    {
        this.items = new Map()

        for(const child of this.game.resources.respawnsReferencesModel.scene.children)
        {
            child.rotation.reorder('YXZ')

            let name = child.name.replace(/^respawn(.+)$/i, '$1')

            name = name.charAt(0).toLowerCase() + name.slice(1)

            const item = {
                name: name,
                position: new THREE.Vector3(
                    child.position.x,
                    4,
                    child.position.z
                ),
                rotation: child.rotation.y
            }

            this.items.set(name, item)
        }

        // 「划地盘」额外命名出生点：落在各地块的陆地中心（坐标取自 terrain.glb 高度采样，见 docs/划地盘.md）
        // 供 .env 的 VITE_PLAYER_SPAWN 或地图传送使用；y 由物理自由落体到地面，此处给 4 即可
        this.items.set('territoryChenAilin', {
            name: 'territoryChenAilin',
            position: new THREE.Vector3(-51, 4, 21),
            rotation: 0,
        })

        // 丁浩宸 PlotFence 木栅栏地块中心出生点（x∈[-6.5,46.5], z∈[-73.3,-40.3]）
        this.items.set('fence', {
            name: 'fence',
            position: new THREE.Vector3(20, 4, -57),
            rotation: 0,
        })

        // 叶俊（叶老师）地盘出生点（x∈[-42,10], z∈[-8,22]，无导弹区）
        // 不取几何中心 (-16, 7)：那里落在陈艾琳旧木栏（x ≤ -12，四周闭合无门）圈内，出生会被关住；
        // 改到她栏外东侧的主直道路面（离栏 3m、离路东缘 2.5m，平地 y=0），落地就能开走
        this.items.set('territoryYeJun', {
            name: 'territoryYeJun',
            position: new THREE.Vector3(-9, 4, 8),
            rotation: 0,
        })

        // 「划地盘」各领地中心出生点，坐标取 sources/Game/Map.js 里领地矩形的中心
        // 登录界面的「出生地盘」下拉选谁，就把车传送到谁的地盘中心
        const territorySpawns = [
            [ 'territoryDingHaochen',  20,    -56.8 ], // 丁浩宸（x -6.5~46.5, z -73.3~-40.3）
            [ 'territoryTangYilin',    51,    -4.8  ], // 唐一琳（x 16~86,    z -37~27.4）
            [ 'territoryXuYiheng',     40.8,  61.6  ], // 须翊恒（x -13.5~95.1, z 28.7~94.4）
            [ 'territoryGongHaoxiang', -54.8, 51.5  ], // 龚浩翔（x -96~-13.5, z 23~80）
            [ 'territoryShuWen',       -66.6, -56.1 ], // 舒雯（x -96~-37.2, z -96~-16.2）
            [ 'territoryHuangXiao',    -84,   88    ], // 黄骁（x -94~-74,   z 81~95）
        ]

        for(const [ name, x, z ] of territorySpawns)
        {
            this.items.set(name, {
                name,
                position: new THREE.Vector3(x, 4, z),
                rotation: 0,
            })
        }

        // 上次在登录界面选过的地盘：初始位置（开场环、相机、玩家的车）直接落在那边，
        // 不必等登录后再传送一次
        try
        {
            const saved = window.localStorage.getItem('spawnTerritory')

            if(saved && this.items.has(saved))
                this.defaultName = saved
        }
        catch(error)
        {}
    }

    getByName(name)
    {
        return this.items.get(name)
    }

    getDefault()
    {
        return this.items.get(this.defaultName)
    }

    getClosest(position)
    {
        let closestItem = null
        let closestDistance = Infinity

        this.items.forEach((item) =>
        {
            const distance = Math.hypot(item.position.x - position.x, item.position.z - position.z)

            if(distance < closestDistance)
            {
                closestDistance = distance
                closestItem = item
            }
        })

        return closestItem
    }
}