import { Game } from '../Game.js'
import { I18n } from '../I18n.js'
import { GameStateBridge } from './GameStateBridge.js'

/**
 * DeepTutor 嵌入面板
 *
 * 由 ARIA 交互触发，用 iframe 打开 DeepTutor 完整网页（默认 http://localhost:3782）。
 * - 首次打开时才设置 iframe src，避免拖慢游戏首屏
 * - 打开时释放鼠标锁定并给输入加 tutor 过滤，关闭后恢复
 * - 检测不到服务时显示离线提示，同时保留「在新标签页打开」
 */
export class TutorPanel
{
    constructor()
    {
        this.game = Game.getInstance()
        this.url = (import.meta.env.VITE_DEEPTUTOR_URL || 'http://localhost:3782').replace(/\/+$/, '')
        this.isOpen = false
        this.hasLoaded = false
        this.loadTimer = null
        this.abortController = null

        this.bridge = new GameStateBridge()
        this.bridge.onChange = (state, short) =>
        {
            this.updateContext(short)
        }

        this.setElement()
        this.setEvents()
    }

    setElement()
    {
        this.element = document.createElement('div')
        this.element.classList.add('tutor-overlay')
        this.element.innerHTML = /* html */`
            <div class="tutor-panel">
                <header class="tutor-head">
                    <div class="tutor-title">
                        <span class="tutor-dot"></span>
                        ARIA · DeepTutor
                    </div>
                    <div class="tutor-actions">
                        <span class="tutor-context js-tutor-context"></span>
                        <a class="tutor-link js-tutor-external" href="${this.url}" target="_blank" rel="noopener noreferrer">${I18n.t('tutor.openExternal')}</a>
                        <button class="tutor-close js-tutor-close" aria-label="${I18n.t('tutor.close')}">&#215;</button>
                    </div>
                </header>
                <div class="tutor-body">
                    <iframe class="js-tutor-frame" title="${I18n.t('tutor.frameTitle')}" allow="clipboard-read; clipboard-write; microphone; autoplay; fullscreen" referrerpolicy="no-referrer"></iframe>
                    <div class="tutor-status js-tutor-loading">${I18n.t('tutor.loading')}</div>
                    <div class="tutor-status is-offline js-tutor-offline" hidden>
                        <div class="tutor-offline-title">${I18n.t('tutor.offlineTitle')}</div>
                        <div class="tutor-offline-text">${I18n.t('tutor.offline')}</div>
                        <a class="tutor-offline-link" href="${this.url}" target="_blank" rel="noopener noreferrer">${I18n.t('tutor.openExternal')}</a>
                    </div>
                </div>
            </div>
        `

        document.body.append(this.element)

        this.panelElement = this.element.querySelector('.tutor-panel')
        this.frameElement = this.element.querySelector('.js-tutor-frame')
        this.loadingElement = this.element.querySelector('.js-tutor-loading')
        this.offlineElement = this.element.querySelector('.js-tutor-offline')
        this.offlineTitleElement = this.element.querySelector('.tutor-offline-title')
        this.offlineTextElement = this.element.querySelector('.tutor-offline-text')
        this.externalElement = this.element.querySelector('.js-tutor-external')
        this.offlineLinkElement = this.element.querySelector('.tutor-offline-link')
        this.closeElement = this.element.querySelector('.js-tutor-close')
        this.contextElement = this.element.querySelector('.js-tutor-context')
    }

    updateContext(text)
    {
        this.contextElement.textContent = text || ''
    }

    refreshLabels()
    {
        this.closeElement.setAttribute('aria-label', I18n.t('tutor.close'))
        this.frameElement.setAttribute('title', I18n.t('tutor.frameTitle'))
        this.loadingElement.textContent = I18n.t('tutor.loading')
        this.offlineTitleElement.textContent = I18n.t('tutor.offlineTitle')
        this.offlineTextElement.textContent = I18n.t('tutor.offline')
        this.externalElement.textContent = I18n.t('tutor.openExternal')
        this.offlineLinkElement.textContent = I18n.t('tutor.openExternal')
    }

    setEvents()
    {
        this.element.querySelector('.js-tutor-close').addEventListener('click', () =>
        {
            this.close()
        })

        this.element.addEventListener('click', (event) =>
        {
            if(!this.panelElement.contains(event.target))
                this.close()
        })

        this.panelElement.addEventListener('click', (event) =>
        {
            event.stopPropagation()
        })

        this.frameElement.addEventListener('load', () =>
        {
            // 首次加载（含错误页）后先收起 loading；离线由 reachability 检测兜底
            if(!this.frameElement.src)
                return

            this.hasLoaded = true
            this.loadingElement.hidden = true

            if(this.isOpen)
                this.bridge.attach(this.frameElement, new URL(this.url).origin)
        })

        this.externalElement.addEventListener('click', (event) =>
        {
            event.stopPropagation()
        })
    }

    open()
    {
        if(this.isOpen)
            return

        this.isOpen = true
        this.element.classList.add('is-visible')
        this.game.inputs.filters.add('tutor')
        this.refreshLabels()

        if(document.pointerLockElement)
            document.exitPointerLock()

        this.setFrameSource()

        if(this.hasLoaded)
            this.bridge.attach(this.frameElement, new URL(this.url).origin)

        this.checkReachable()
        document.addEventListener('keydown', this.onKeyDown, true)
    }

    close()
    {
        if(!this.isOpen)
            return

        this.isOpen = false
        this.element.classList.remove('is-visible')
        this.game.inputs.filters.delete('tutor')
        this.bridge.detach()
        clearTimeout(this.loadTimer)

        document.removeEventListener('keydown', this.onKeyDown, true)
        this.abortController?.abort()
    }

    onKeyDown = (event) =>
    {
        if(event.code === 'Escape')
        {
            event.preventDefault()
            event.stopPropagation()
            this.close()
        }
    }

    setFrameSource()
    {
        if(this.frameElement.src)
            return

        this.loadingElement.hidden = false
        this.offlineElement.hidden = true
        this.frameElement.src = this.url

        clearTimeout(this.loadTimer)
        this.loadTimer = window.setTimeout(() =>
        {
            if(!this.hasLoaded)
            {
                this.loadingElement.hidden = true
                this.offlineElement.hidden = false
            }
        }, 12000)
    }

    checkReachable()
    {
        this.abortController?.abort()
        this.abortController = new AbortController()

        const timeout = window.setTimeout(() =>
        {
            this.abortController?.abort()
        }, 5000)

        fetch(this.url, { mode: 'no-cors', cache: 'no-store', signal: this.abortController.signal })
            .then(() =>
            {
                clearTimeout(timeout)
                this.offlineElement.hidden = true
            })
            .catch(() =>
            {
                clearTimeout(timeout)
                this.loadingElement.hidden = true
                this.offlineElement.hidden = false
            })
    }
}
