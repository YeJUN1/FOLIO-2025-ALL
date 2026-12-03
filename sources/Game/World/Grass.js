import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'
import { mul, max, step, output, color, sin, smoothstep, mix, matcapUV, float, mod, texture, transformNormalToView, uniformArray, varying, vertexIndex, cameraPosition, vec4, vec3, vec2, modelWorldMatrix, Fn, attribute, uniform, normalWorld, atan, rotateUV } from 'three/tsl'
import { MeshDefaultMaterial } from '../Materials/MeshDefaultMaterial.js'
import { freezeMatrix } from '../utilities/freezeMatrix.js'

export class Grass
{
    constructor()
    {
        this.game = Game.getInstance()

        // 草叶间距固定，近景密度与叶片尺寸保持不变；
        // 循环平铺范围只覆盖相机周围 1.3 × 视距半径，超出部分由距离淡出处理。
        // 草叶颜色本就取自地形色（colorNode 是 terrain.colorNode），
        // 缩小覆盖范围没有可见差异，但顶点数按面积平方下降：
        // 覆盖半径 30.8 m → 20.0 m 后，草叶从 78,400 片降到约 3.3 万片（-58%）。
        this.cellSize = 0.22
        // 覆盖半径 = 视野半径 × 比例。草叶间距固定，缩小半径按面积平方减少草叶数，
        // 是当前唯一能真正降低草地填充率的手段（叶片尺寸不变）。
        // 0.55 → 约 16.9 m 覆盖、23,716 片（原 0.65 → 20 m / 33,124 片）。
        // 草色取自地形色，远处地面与草同色，边界不明显。
        this.coverageRatio = 0.55

        const coverageRadius = this.game.view.optimalArea.radius * this.coverageRatio
        this.size = coverageRadius * 2
        this.subdivisions = Math.max(1, Math.round(this.size / this.cellSize))
        this.count = this.subdivisions * this.subdivisions
        this.fragmentSize = this.size / this.subdivisions

        this.setGeometry()
        this.setMaterial()
        this.setMesh()

        this.game.ticker.events.on('tick', () =>
        {
            this.update()
        }, 10)

        // Resize
        this.game.viewport.events.on('throttleChange', () =>
        {
            const coverageRadius = this.game.view.optimalArea.radius * this.coverageRatio
            this.size = coverageRadius * 2
            this.subdivisions = Math.max(1, Math.round(this.size / this.cellSize))
            this.count = this.subdivisions * this.subdivisions
            this.fragmentSize = this.size / this.subdivisions

            this.sizeUniform.value = this.size
            this.fadeStart.value = this.size * 0.5 * 0.55
            this.fadeEnd.value = this.size * 0.5 * 1.05

            this.geometry.dispose()
            this.setGeometry()
            this.mesh.geometry = this.geometry
        }, 2)
    }

    setGeometry()
    {
        const position = new Float32Array(this.count * 3 * 2)
        const heightRandomness = new Float32Array(this.count * 3)

        for(let iX = 0; iX < this.subdivisions; iX++)
        {
            const fragmentX = (iX / this.subdivisions - 0.5) * this.size + this.fragmentSize * 0.5
            
            for(let iZ = 0; iZ < this.subdivisions; iZ++)
            {
                const fragmentZ = (iZ / this.subdivisions - 0.5) * this.size + this.fragmentSize * 0.5

                const i = (iX * this.subdivisions + iZ)
                const i3 = i * 3
                const i6 = i * 6

                // Center of the blade
                const positionX = fragmentX + (Math.random() - 0.5) * this.fragmentSize
                const positionZ = fragmentZ + (Math.random() - 0.5) * this.fragmentSize

                position[i6    ] = positionX
                position[i6 + 1] = positionZ

                position[i6 + 2] = positionX
                position[i6 + 3] = positionZ

                position[i6 + 4] = positionX
                position[i6 + 5] = positionZ

                // Randomness
                heightRandomness[i3    ] = Math.random()
                heightRandomness[i3 + 1] = Math.random()
                heightRandomness[i3 + 2] = Math.random()
            }
        }
        
        this.geometry = new THREE.BufferGeometry()
        this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1)
        this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 2))
        this.geometry.setAttribute('heightRandomness', new THREE.Float32BufferAttribute(heightRandomness, 1))
    }

    setMaterial()
    {
        this.center = uniform(new THREE.Vector2())
        // this.tracksDelta = uniform(new THREE.Vector2())

        const vertexLoopIndex = varying(vertexIndex.toFloat().mod(3))
        const tipness = varying(step(vertexLoopIndex, 0.5))
        const wind = varying(vec2())
        const bladePosition = varying(vec2())

        // 草叶间距固定后不再有「面积越大越稀疏」的问题，尺寸直接取原视觉值
        this.bladeWidth = uniform(0.145)
        this.bladeHeight = uniform(0.87)
        this.bladeHeightRandomness = uniform(0.6)
        this.sizeUniform = uniform(this.size)

        // 距离淡出：草叶的颜色直接取自地形色（colorNode 是 terrain.colorNode），
        // 远处草叶在屏幕上不足一个像素，却仍要跑顶点着色与光栅化。
        // 把超出 fadeStart 的草叶按距离平滑缩到 0 面积，远处画面与纯地形色一致，
        // 但省掉这部分亚像素图元的填充开销。半径 = size * 0.5（循环平铺边长的一半）
        this.fadeStart = uniform(this.size * 0.5 * 0.55)
        this.fadeEnd = uniform(this.size * 0.5 * 1.05)

        const bladeShape = uniformArray([

                // Tip
                0,
                1,

                // Left side
                1,
                0,

                // Right side
                - 1,
                0,
        ])

        const hiddenThreshold = 0.1
        // const terrainUv = this.game.terrain.worldPositionToUvNode(bladePosition)
        const terrainData = this.game.terrain.terrainNode(bladePosition)
        const terrainDataGrass = terrainData.g
        const hidden = step(terrainData.g.sub(0.4), hiddenThreshold)

        // Instance
        const tipnessShadowMix = tipness.oneMinus().mul(terrainDataGrass)

        this.material = new MeshDefaultMaterial({
            colorNode: this.game.terrain.colorNode(terrainData),
            normalNode: vec3(0, 1, 0),
            hasWater: false,
            hasLightBounce: false,
            shadowNode: tipnessShadowMix
        })

        this.material.positionNode = Fn(() =>
        {
            // Blade position
            const position = attribute('position')

            const loopPosition = position.sub(this.center)
            const halfSize = this.sizeUniform.mul(0.5)
            loopPosition.x.assign(mod(loopPosition.x.add(halfSize), this.sizeUniform).sub(halfSize))
            loopPosition.y.assign(mod(loopPosition.y.add(halfSize), this.sizeUniform).sub(halfSize))

            const position3 = vec3(loopPosition.x, 0, loopPosition.y).add(vec3(this.center.x, 0, this.center.y))
            const worldPosition = modelWorldMatrix.mul(position3)
            bladePosition.assign(worldPosition.xz)

            // Height
            const heightVariation = texture(this.game.noises.perlin, bladePosition.mul(0.0321)).r.add(0.5)
            const height = this.bladeHeight
                .mul(this.bladeHeightRandomness.mul(attribute('heightRandomness')).add(this.bladeHeightRandomness.oneMinus()))
                .mul(heightVariation)
                .mul(terrainDataGrass)

            // 距离淡出：近处（< fadeStart）完整保留，超出 fadeEnd 完全缩为 0
            const distanceToCamera = worldPosition.xz.sub(cameraPosition.xz).length()
            const fade = distanceToCamera.smoothstep(this.fadeStart, this.fadeEnd).oneMinus()

            // Shape
            const shape = vec3(
                bladeShape.element(vertexLoopIndex.mod(3).mul(2)).mul(this.bladeWidth).mul(terrainDataGrass).mul(fade),
                bladeShape.element(vertexLoopIndex.mod(3).mul(2).add(1)).mul(height).mul(fade),
                0
            )

            // Vertex positioning
            const vertexPosition = position3.add(shape)

            // Vertex rotation
            const angleToCamera = atan(worldPosition.z.sub(cameraPosition.z), worldPosition.x.sub(cameraPosition.x)).add(- Math.PI * 0.5)
            vertexPosition.xz.assign(rotateUV(vertexPosition.xz, angleToCamera, worldPosition.xz))

            // Wind
            wind.assign(this.game.wind.offsetNode(worldPosition.xz).mul(tipness).mul(height).mul(2))
            vertexPosition.addAssign(vec3(wind.x, 0, wind.y))

            // Hide (far above)
            vertexPosition.y.addAssign(hidden.mul(100))

            return vertexPosition
        })()

        // Debug
        if(this.game.debug.active)
        {
            const debugPanel = this.game.debug.panel.addFolder({
                title: '🌱 Grass',
                expanded: false,
            })

            debugPanel.addBinding(this.bladeWidth, 'value', { label: 'bladeWidth', min: 0, max: 1, step: 0.001 })
            debugPanel.addBinding(this.bladeHeight, 'value', { label: 'bladeHeight', min: 0, max: 2, step: 0.001 })
            debugPanel.addBinding(this.bladeHeightRandomness, 'value', { label: 'bladeHeightRandomness', min: 0, max: 1, step: 0.001 })
            debugPanel.addBinding(this.fadeStart, 'value', { label: 'fadeStart', min: 0, max: 60, step: 0.5 })
            debugPanel.addBinding(this.fadeEnd, 'value', { label: 'fadeEnd', min: 0, max: 60, step: 0.5 })
        }
    }

    setMesh()
    {
        this.mesh = new THREE.Mesh(this.geometry, this.material)
        this.mesh.frustumCulled = false
        this.mesh.receiveShadow = true
        // this.mesh.visible = false
        this.game.scene.add(this.mesh)
        // 草叶位置完全由着色器计算，网格自身不移动，冻结矩阵更新
        freezeMatrix(this.mesh)
    }

    update()
    {
        this.center.value.set(this.game.view.optimalArea.position.x, this.game.view.optimalArea.position.z)
    }
}