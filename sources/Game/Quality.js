import { Events } from './Events.js'
import { Game } from './Game.js'

export class Quality
{
    constructor()
    {
        this.game = Game.getInstance()

        this.events = new Events()

        const isMobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
        this.level = isMobile || this.isWeakDesktop() ? 1 : 0 // 0 = highest quality

        // Debug
        if(this.game.debug.active)
        {
            const debugPanel = this.game.debug.panel.addFolder({
                title: '⚙️ Quality',
                expanded: false,
            })

            this.game.debug.addButtons(
                debugPanel,
                {
                    low: () =>
                    {
                        this.changeLevel(1)
                    },
                    high: () =>
                    {
                        this.changeLevel(0)
                    },
                },
                'change'
            )
        }
    }

    /**
     * 判断是不是性能偏弱的桌面机（老核显、软件渲染、内存很小）。
     * 这类机器开最高画质时，首帧编译着色器就要几十秒，看起来像卡死在紫色网格上。
     */
    isWeakDesktop()
    {
        try
        {
            const canvas = document.createElement('canvas')
            const gl = canvas.getContext('webgl2')

            if(!gl)
                return true

            const extension = gl.getExtension('WEBGL_debug_renderer_info')
            const name = extension ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : ''

            gl.getExtension('WEBGL_lose_context')?.loseContext()

            if(/swiftshader|llvmpipe|software|basic render/i.test(name))
                return true

            if(/intel.*(hd|uhd) graphics/i.test(name))
                return true

            if(typeof navigator.deviceMemory === 'number' && navigator.deviceMemory <= 4)
                return true

            return false
        }
        catch
        {
            return false
        }
    }

    changeLevel(level = 0)
    {
        // Same
        if(level === this.level)
            return
            
        this.level = level
        this.events.trigger('change', [ this.level ])
    }
}