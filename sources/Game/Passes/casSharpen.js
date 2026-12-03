import { TempNode } from 'three/webgpu'
import { Fn, nodeObject, uv, uniform, convertToTexture, vec2, vec4, min, max, clamp } from 'three/tsl'

/**
 * 轻量锐化（类 CAS）：十字 5 采样，把中心像素与四邻域均值做反差增强，
 * 并将结果钳制在邻域最小/最大值之间，避免出现明显白边与过冲。
 * 只增加一次全屏 pass，适合放到后处理末端提升整体清晰度。
 */
class CASSharpenNode extends TempNode
{
    static get type()
    {
        return 'CASSharpenNode'
    }

    constructor(textureNode, resolution)
    {
        super('vec4')

        this.textureNode = textureNode
        // 绘制缓冲像素尺寸，用于换算 1 像素的 UV 偏移
        this.resolution = resolution
        // 锐化强度：0.4 → 0.2。采样数不变，只改反差增强系数，
        // 画面更接近原生、白边更少（对 GPU 耗时没有影响）
        this.amount = uniform(0.2)
    }

    setup()
    {
        return Fn(() =>
        {
            const tex = this.textureNode
            const texel = vec2(1).div(this.resolution)
            const uvCenter = uv()

            const center = tex.sample(uvCenter)
            const north = tex.sample(uvCenter.add(vec2(0, texel.y)))
            const south = tex.sample(uvCenter.sub(vec2(0, texel.y)))
            const east = tex.sample(uvCenter.add(vec2(texel.x, 0)))
            const west = tex.sample(uvCenter.sub(vec2(texel.x, 0)))

            const c = center.rgb
            const average = north.rgb.add(south.rgb).add(east.rgb).add(west.rgb).mul(0.25)
            const sharpened = c.add(c.sub(average).mul(this.amount))

            // 邻域钳制，防止锐化过冲产生白边
            const lowest = min(min(north.rgb, south.rgb), min(min(east.rgb, west.rgb), c))
            const highest = max(max(north.rgb, south.rgb), max(max(east.rgb, west.rgb), c))

            return vec4(clamp(sharpened, lowest, highest), center.a)
        })()
    }
}

export const casSharpen = (node, resolution) => nodeObject(new CASSharpenNode(convertToTexture(node), resolution))
