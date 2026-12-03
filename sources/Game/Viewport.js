import { Events } from './Events.js'

export class Viewport
{
    constructor(domElement, quality)
    {
        this.domElement = domElement
        this.quality = quality

        this.events = new Events()

        // 运行时自适应像素比上限（由 Rendering.setAdaptiveResolution 控制，null = 未干预）
        this.pixelRatioAdaptive = null

        this.measure()
        this.setResize()

        // 画质切换时重新计算分辨率上限：高画质允许超采样/原生 2x，低画质控制在 1.5x
        this.quality?.events.on('change', () =>
        {
            this.pixelRatioAdaptive = null
            this.updatePixelRatioCap()
            this.applyPixelRatio()
            this.events.trigger('change')
        })
    }

    measure()
    {
        const bounding = this.domElement.getBoundingClientRect()

        this.width = bounding.width
        this.height = bounding.height
        this.ratio = this.width / this.height

        this.pixelRatioPure = window.devicePixelRatio
        this.updatePixelRatioCap()
        this.applyPixelRatio()
    }

    updatePixelRatioCap()
    {
        const native = this.pixelRatioPure

        if(this.quality?.level === 0)
        {
            // 高画质：1x 屏做 1.5x 超采样提升边缘锐度；高分屏最高 2x
            this.pixelRatioMax = Math.min(2, Math.max(native, 1.5))
        }
        else
        {
            // 低画质：优先原生，但不超过 1.5x
            this.pixelRatioMax = Math.min(1.5, Math.max(native, 1))
        }
    }

    applyPixelRatio()
    {
        // 高画质允许超过原生 DPR（1x 屏做 1.5x 超采样），低画质上限可能低于原生
        let pixelRatio = this.pixelRatioMax

        if(this.pixelRatioAdaptive !== null)
            pixelRatio = Math.min(this.pixelRatioAdaptive, this.pixelRatioMax)

        this.pixelRatio = pixelRatio
    }

    setResize()
    {
        const throttleDuration = 400
        let throttleTimeout = null
        addEventListener('resize', () =>
        {
            this.measure()
            this.events.trigger('change')

            if(throttleTimeout)
            {
                clearTimeout(throttleTimeout)
            }

            throttleTimeout = setTimeout(() =>
            {
                throttleTimeout = null
                this.events.trigger('throttleChange')
            }, throttleDuration)
        })
    }
}