import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'
import { Floor } from './Floor.js'
import { Grid } from './Grid.js'
import { Grass } from './Grass.js'
import { color, float, Fn, instance, normalWorld, positionLocal, texture, vec3, vec4 } from 'three/tsl'
import { WaterSurface } from './WaterSurface.js'
import { Areas } from './Areas/Areas.js'
import { WindLines } from './WindLines.js'
import { Leaves } from './Leaves.js'
import { Lightnings } from './Lightnings.js'
import { Snow } from './Snow.js'
import { Whispers } from './Whispers.js'
import { VisualVehicle } from './VisualVehicle.js'
import { VisualTornado } from './VisualTornado.js'
import { Flowers } from './Flowers.js'
import { Bricks } from './Bricks.js'
import { Trees } from './Trees.js'
import { Bushes } from './Bushes.js'
import { MeshDefaultMaterial } from '../Materials/MeshDefaultMaterial.js'
import { Fireballs } from './Fireballs.js'
import { ExplosiveCrates } from './ExplosiveCrates.js'
import { RainLines } from './RainLines.js'
import { Confetti } from './Confetti.js'
import { Intro } from './Intro.js'
import { PoleLights } from './PoleLights.js'
import { Lanterns } from './Lanterns.js'
import { Fences } from './Fences.js'
import { Benches } from './Benches.js'
import { Scenery } from './Scenery.js'
import { Spiderman } from './Spiderman.js'
import { Dog } from './Dog.js'
import { CarFactory } from './CarFactory.js'
import { CarFactoryService } from './CarFactoryService.js'
import { PandoraFence } from './PandoraFence.js'
import { Territory } from './Territory.js'
import { Boats } from './Boats.js'
import { COMMAND_BASE_CONFIG } from './commandBaseConfig.js'
import { Agent } from './Agent.js'

export class World
{
    constructor()
    {
        this.game = Game.getInstance()

        this.step(0)

        // this.setAxesHelper()
        // this.setCollisionGroupsTest()
        // this.setNormalTest()
        // this.setTestMesh()
        // this.setTestShadow()
    }

    step(step)
    {
        if(step === 0)
        {
            this.grid = new Grid()
            this.intro = new Intro()
        }
        else if(step === 1)
        {
            // 车辆模型改为进入后渐进加载，先用占位对象避免依赖报错
            this.visualVehicle = {
                __progressiveStub: true,
                screenPosition: new THREE.Vector3(0, - 999, 0),
                destroy() {},
            }
            this.floor = new Floor()
            this.waterSurface = new WaterSurface()
            this.grass = new Grass()
            this.windLines = new WindLines()
            this.confetti = new Confetti()
            this.leaves = new Leaves()
            this.rain = new RainLines()
            this.lightnings = new Lightnings()
            this.fireballs = new Fireballs()
            this.snow = new Snow()
            this.visualTornado = new VisualTornado()
            this.bushes = new Bushes()
            this.birchTrees = new Trees('Birch Tree', this.game.resources.birchTreesVisualModel.scene, this.filterSceneryOutside(this.game.resources.birchTreesReferencesModel.scene.children), '#ff4f2b', '#ff903f')
            this.oakTrees = new Trees('Oak Tree', this.game.resources.oakTreesVisualModel.scene, this.filterSceneryOutside(this.game.resources.oakTreesReferencesModel.scene.children), '#b4b536', '#d8cf3b')
            this.cherryTrees = new Trees('Cherry Tree', this.game.resources.cherryTreesVisualModel.scene, this.filterSceneryOutside(this.game.resources.cherryTreesReferencesModel.scene.children), '#ff6d6d', '#ff9990')
            this.flowers = new Flowers()
            this.bricks = new Bricks()
            this.fences = new Fences()
            this.benches = new Benches()
            this.explosiveCrates = new ExplosiveCrates()
            this.poleLights = new PoleLights()
            this.lanterns = new Lanterns()
            this.scenery = new Scenery()
            // 场景区域模型改为进入后渐进加载，先保留空对象
            this.areas = {}
            this.areasLoaded = false
            this.areasBuilding = false
            // 蜘蛛侠 / 狗 / 玩家角色模型改为进入后渐进加载，先留空
            this.spiderman = null
            this.dog = null
            this.pandoraFence = new PandoraFence()
            this.territory = new Territory()
            this.agent = new Agent()

            // 可驾驶的船：必须在 floor（要读地形顶点算水深）以及 player / interactivePoints / map 都建好之后
            this.boats = new Boats()
        }
        else if(step === 2)
        {
            this.whispers = new Whispers()
        }
    }

    /**
     * 进入后渐进加载车辆与场景模型，避免首屏等待这两份资源。
     * 加载完成后替换占位车辆，并按帧分批构建区域对象。
     */
    loadDeferredResources(attempt = 0)
    {
        if(this.deferredLoaded || this.deferredLoading)
            return

        this.deferredLoading = true

        const compressed = !!import.meta.env.VITE_COMPRESSED
        const suffix = compressed ? '-compressed' : ''
        const cb = '?cb=1'

        this.game.resourcesLoader.load([
            // 角色模型最大（约 6.5MB），排在最前面先下载，下车时基本已就绪
            [ 'characterModel', `character/character${suffix}.glb${cb}`, 'gltf' ],
            [ 'vehicle', `vehicle/revuelto${suffix}.glb${cb}`, 'gltf' ],
            [ 'areasModel', `areas/areas${suffix}.glb${cb}`, 'gltf' ],
            [ 'spidermanModel', `spiderman/spiderman${suffix}.glb${cb}`, 'gltf' ],
            [ 'dogModel', `dog/dog${suffix}.glb${cb}`, 'gltf' ],
            [ 'carFactoryModel', `carFactory/carFactory.glb${cb}`, 'gltf' ],
        ]).then((resources) =>
        {
            this.game.resources = { ...resources, ...this.game.resources }

            // 玩家角色：模型到位后填进 Character 的占位容器
            if(resources.characterModel && this.game.character)
                this.game.character.setModel(resources.characterModel)

            // 纯装饰模型：资源到位再建，失败就不出现，不影响玩法
            if(resources.spidermanModel && !this.spiderman)
                this.spiderman = new Spiderman()

            if(resources.dogModel && !this.dog)
                this.dog = new Dog()

            if(this.visualVehicle && this.visualVehicle.__progressiveStub)
                this.visualVehicle = new VisualVehicle(resources.vehicle.scene)

            // 造车厂：同样等渐进资源到位后再摆进场景
            try
            {
                this.carFactory = new CarFactory(resources.carFactoryModel)
            }
            catch(error)
            {
                console.warn('[folio] 造车厂加载失败', error)
            }

            // 造车厂服务：4 个交互点 + 面板（依赖厂房位置与物理世界）
            if(this.carFactory)
            {
                try
                {
                    this.carFactoryService = new CarFactoryService()
                }
                catch(error)
                {
                    console.warn('[folio] 造车厂服务初始化失败', error)
                }
            }

            if(!this.areasLoaded && !this.areasBuilding)
            {
                this.areas = new Areas()
                this.areasBuilding = true

                // 每帧用约 8ms 预算分批构建区域，避免 13 个区域一次性同步构建卡住主线程
                const buildAreas = () =>
                {
                    const start = performance.now()
                    let hasMore = true

                    while(hasMore && performance.now() - start < 8)
                        hasMore = this.areas.buildNext()

                    if(hasMore)
                        requestAnimationFrame(buildAreas)
                    else
                    {
                        this.areasBuilding = false
                        this.areasLoaded = true
                    }
                }

                requestAnimationFrame(buildAreas)
            }

            this.deferredLoading = false
            this.deferredLoaded = true
        }).catch((error) =>
        {
            this.deferredLoading = false
            console.warn(`[folio] 渐进资源加载失败：${error}`)

            if(attempt < 2)
                setTimeout(() => this.loadDeferredResources(attempt + 1), 3000)
        })
    }

    /**
     * 剔除私塾落点半径内的树木引用，避免大树/树冠穿过建筑（「夹杂」问题）。
     * 只影响传进 Trees 的数组副本，不动原始资源；草是程序化散布，不在此列。
     */
    filterSceneryOutside(_children)
    {
        const { x, z } = COMMAND_BASE_CONFIG.position
        const radiusSq = COMMAND_BASE_CONFIG.clearRadius * COMMAND_BASE_CONFIG.clearRadius

        return _children.filter((child) =>
        {
            const dx = child.position.x - x
            const dz = child.position.z - z

            return dx * dx + dz * dz > radiusSq
        })
    }

    setPhysicalFloor()
    {
        this.game.objects.add(
            null,
            {
                type: 'fixed',
                friction: 0.25,
                restitution: 0,
                colliders: [
                    { shape: 'cuboid', parameters: [ 1000, 1, 1000 ], position: { x: 0, y: - 1.01, z: 0 }, category: 'floor' },
                ]
            }
        )
    }

    setTestKtx()
    {
        const mesh = new THREE.Mesh(
            new THREE.BoxGeometry(10, 10, 10),
            new THREE.MeshBasicNodeMaterial(),
        )
        mesh.material.outputNode = vec4(
            texture(this.game.resources.paletteTexture).rgb,
            1
        )
        mesh.position.copy(this.game.player.position)
        mesh.position.y += 2
        this.game.scene.add(mesh)
    }

    setTestShadow()
    {
        // Geometry
        const geometry = new THREE.BoxGeometry(0.5, 0.5, 0.5)

        // Material
        const material = new THREE.MeshLambertNodeMaterial()
        material.castShadowNode = vec4(0, 0, 0, 1)

        // Mesh
        const mesh = new THREE.Mesh(geometry, material)
        mesh.position.y = 2
        mesh.receiveShadow = true
        mesh.castShadow = true
        this.game.scene.add(mesh)

        // // Receiver
        // const receiver = new THREE.Mesh(
        //     new THREE.PlaneGeometry(3, 3),
        //     new THREE.MeshLambertNodeMaterial()
        // )
        // receiver.rotation.x = - Math.PI * 0.5
        // receiver.position.y = 1
        // receiver.receiveShadow = true
        // receiver.castShadow = true
        // this.game.scene.add(receiver)
    }


    setTestMesh()
    {
        console.log(this.game.rendering.renderer.library)
        const testMesh = new THREE.Mesh(
            new THREE.SphereGeometry(1, 32, 32),
            new THREE.MeshBasicMaterial()
        )
        // console.log(testMesh.material.outputNode = vec4(1, 0, 0, 1))
        // testMesh.material.outputNode = Fn(() =>
        // {
        //     return vec4(1, 0, 0, 1)
        // })()
        // setTimeout(() =>
        // {

        //     testMesh.material.outputNode = Fn(() =>
        //     {
        //         return vec4(1, 1, 0, 1)
        //     })()
        //     testMesh.material.needsUpdate = true
        // }, 2000)
        // testMesh.receiveShadow = true
        testMesh.position.z = 3
        this.game.scene.add(testMesh)

        // const testMesh2 = new THREE.Mesh(
        //     new THREE.SphereGeometry(1, 32, 32),
        //     new MeshDefaultMaterial({
        //         colorNode: color(0xffffff),
        //         hasCoreShadows: true,
        //         hasDropShadows: true,
        //     })
        // )
        // testMesh2.receiveShadow = true
        // testMesh2.position.x = 3
        // this.game.scene.add(testMesh2)
    }

    setAxesHelper()
    {
        const axesHelper = new THREE.AxesHelper()
        axesHelper.position.y = 0.1
        this.game.scene.add(axesHelper)
    }

    setCollisionGroupsTest()
    {
        // // Left (object)
        // this.game.objects.add(
        //     {
        //         type: 'dynamic',
        //         position: { x: 4, y: 2, z: 0.1 },
        //         colliders: [ { shape: 'cuboid', parameters: [ 0.5, 0.5, 0.5 ], category: 'object' } ]
        //     }
        // )

        // Right (terrain)
        this.game.objects.add(
            null,
            {
                type: 'dynamic',
                position: { x: 4, y: 2, z: -1.1 },
                colliders: [ { shape: 'cuboid', parameters: [ 0.5, 0.5, 0.5 ], category: 'floor' } ]
            }
        )

        // // Top (bumper)
        // this.game.objects.add(
        //     {
        //         type: 'dynamic',
        //         position: { x: 4, y: 4, z: -0.5 },
        //         colliders: [ { shape: 'cuboid', parameters: [ 0.5, 0.5, 0.5 ], category: 'bumper' } ]
        //     }
        // )
    }

    // setNormalTest()
    // {
    //     const geometry = new THREE.IcosahedronGeometry(1, 2)

    //     const material = new THREE.MeshLambertNodeMaterial()

    //     material.normalNode = normalView
    //     // const newNormal = 
    //     // material.normalNode = vec3(0, 1, 0)

    //     // material.positionNode = Fn(() =>
    //     // {
    //     //     // materialNormal.assign(vec3(0, 1, 0))
    //     //     return positionGeometry
    //     // })()
    //     material.outputNode = vec4(transformedNormalWorld, 1)

    //     const mesh = new THREE.Mesh(geometry, material)
    //     mesh.position.y = 2

    //     this.game.scene.add(mesh)
    // }
}
