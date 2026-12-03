import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'
import { Foliage } from './Foliage.js'
import { color, uniform } from 'three/tsl'
import { freezeMatrix } from '../utilities/freezeMatrix.js'

export class Trees
{
    constructor(name, visual, references, colorA, colorB)
    {
        this.game = Game.getInstance()

        // Debug
        if(this.game.debug.active)
        {
            this.debugPanel = this.game.debug.panel.addFolder({
                title: `🌳 ${name}`,
                expanded: false,
            })
        }

        this.visual = visual
        this.references = references
        this.colorA = colorA
        this.colorB = colorB

        this.setModelParts()
        this.setBodies()
        this.setLeaves()
        this.setPhysical()
    }

    setModelParts()
    {
        this.modelParts = {}
        this.modelParts.leaves = []
        this.modelParts.body = null
        
        this.visual.traverse((_child) =>
        {
            if(_child.isMesh)
            {
                if(_child.name.startsWith('treeLeaves'))
                    this.modelParts.leaves.push(_child)
                else if(_child.name.startsWith('treeBody'))
                    this.modelParts.body = _child
            }
        })
    }

    setBodies()
    {
        this.game.materials.updateObject(this.modelParts.body)

        const geometry = this.modelParts.body.geometry
        const material = this.modelParts.body.material

        // 按 32m 空间网格拆分实例：整片树林做成一个 InstancedMesh 时包围球覆盖全图，
        // 永远无法被视锥剔除，主 pass 与阴影 pass 都要处理全部树木三角形。
        // 拆成小网格后只有视野附近的格子参与绘制。
        const cellSize = 32
        const cells = new Map()

        for(const treeReference of this.references)
        {
            const x = treeReference.matrix.elements[12]
            const z = treeReference.matrix.elements[14]
            const key = `${Math.floor(x / cellSize)}_${Math.floor(z / cellSize)}`

            if(!cells.has(key))
                cells.set(key, [])

            cells.get(key).push(treeReference)
        }

        this.bodies = []

        for(const references of cells.values())
        {
            const bodies = new THREE.InstancedMesh(geometry, material, references.length)
            bodies.instanceMatrix.setUsage(THREE.StaticDrawUsage)
            bodies.castShadow = true
            bodies.receiveShadow = true

            for(let i = 0; i < references.length; i++)
                bodies.setMatrixAt(i, references[i].matrix)

            bodies.instanceMatrix.needsUpdate = true
            bodies.computeBoundingSphere()

            this.game.scene.add(bodies)
            // 树干实例矩阵是 StaticDrawUsage 且网格本身不移动，冻结后跳过每帧矩阵遍历
            freezeMatrix(bodies)

            this.bodies.push(bodies)
        }
    }

    setLeaves()
    {
        const references = []
        
        for(const treeReference of this.references)
        {
            for(const leaves of this.modelParts.leaves)
            {
                const finalMatrix = leaves.matrix.clone().premultiply(treeReference.matrixWorld)
                const reference = new THREE.Object3D()
                reference.applyMatrix4(finalMatrix)

                references.push(reference)
            }
        }

        const leavesColorANode = uniform(color(this.colorA))
        const leavesColorBNode = uniform(color(this.colorB))
        this.leaves = new Foliage(references, leavesColorANode, leavesColorBNode, true)

        // Debug
        if(this.game.debug.active)
        {
            this.game.debug.addThreeColorBinding(this.debugPanel, leavesColorANode.value, 'leavesColorA')
            this.game.debug.addThreeColorBinding(this.debugPanel, leavesColorBNode.value, 'leavesColorB')
            this.debugPanel.addBinding(this.leaves.material.shadowOffset, 'value', { label: 'shadowOffset', min: 0, max: 2, step: 0.001 })
            this.debugPanel.addBinding(this.leaves.material.threshold, 'value', { label: 'threshold', min: 0, max: 1, step: 0.001 })
            this.debugPanel.addBinding(this.leaves.material.seeThroughEdgeMin, 'value', { label: 'seeThroughEdgeMin', min: 0, max: 1, step: 0.001 })
            this.debugPanel.addBinding(this.leaves.material.seeThroughEdgeMax, 'value', { label: 'seeThroughEdgeMax', min: 0, max: 1, step: 0.001 })
        }
    }

    setPhysical()
    {
        for(const treeReference of this.references)
        {
            this.game.objects.add(
                null,
                {
                    type: 'fixed',
                    position: treeReference.position.add(new THREE.Vector3(0, 2.5, 0)),
                    rotation: treeReference.quaternion,
                    friction: 0.7,
                    sleeping: true,
                    colliders: [ { shape: 'cylinder', parameters: [ 2.5, 0.15 ], category: 'object' } ],
                    onCollision: (force, position) =>
                    {
                        this.game.audio.groups.get('hitDefault').playRandomNext(force, position)
                    }
                }
            )
        }
    }
}