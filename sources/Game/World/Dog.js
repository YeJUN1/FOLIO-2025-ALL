import * as THREE from 'three/webgpu'
import { Game } from '../Game.js'

/**
 * 边境牧羊犬（混元3D 生成，scripts 后处理后导出为 static/dog/dog.glb）
 * 摆在唐一琳的竹子围栏地盘中心，纯视觉、不参与物理
 */
export class Dog
{
    constructor()
    {
        this.game = Game.getInstance()

        const model = this.game.resources.dogModel.scene

        // 模型长度沿 X、最高点（耳朵）在 +X 一侧，即狗头朝 +X；转到面朝 +Z
        model.rotation.y = - Math.PI / 2

        // 放大两倍：头顶约 1.24m
        const targetHeight = 1.24
        let box = new THREE.Box3().setFromObject(model)
        const size = box.getSize(new THREE.Vector3())
        model.scale.setScalar(targetHeight / size.y)

        // 底面贴地
        box = new THREE.Box3().setFromObject(model)
        const bottomOffset = - box.min.y

        // 唐一琳竹子围栏地盘中心（x ∈ [16, 86]，z ∈ [-37, 27.4]）
        const position = { x: 51, z: - 4.8 }
        model.position.set(position.x, bottomOffset, position.z)

        this.game.objects.add({
            model: model
        })

        // 物理世界第一次 step 之前 raycast 打不到地形，所以等第一帧再贴地
        const placeOnGround = () =>
        {
            const ray = new this.game.RAPIER.Ray(
                { x: position.x, y: 5, z: position.z },
                { x: 0, y: - 1, z: 0 }
            )
            const hit = this.game.physics.world.castRay(ray, 10, true)

            if(!hit)
                return

            model.position.y = 5 - hit.timeOfImpact + bottomOffset
            this.game.ticker.events.off('tick', placeOnGround)
        }

        this.game.ticker.events.on('tick', placeOnGround, 0)
    }
}
