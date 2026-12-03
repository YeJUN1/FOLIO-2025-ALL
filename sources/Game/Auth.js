import { Game } from './Game.js'
import { I18n } from './I18n.js'

/**
 * 账号登录：把积分身份从「浏览器随机 uuid」升级为「昵称 + 密码」的账号。
 *
 * 登录 / 注册成功后，服务端把当前连接的身份切换为账号 id，
 * 余额、流水、排名都跟账号走；token 存 localStorage，断线重连时用 hello 恢复会话。
 * 未登录时仍然使用匿名 uuid，积分照常可用。
 */
export class Auth
{
    constructor()
    {
        this.game = Game.getInstance()
        this.token = localStorage.getItem('folioToken') || ''
        this.account = null
        this.busy = false

        this.setElement()
        this.setEvents()
    }

    setElement()
    {
        this.element = document.createElement('div')
        this.element.className = 'auth-ui'
        this.element.innerHTML = /* html */`
            <button class="auth-toggle" type="button">${I18n.t('auth.title')}</button>
            <div class="auth-panel">
                <div class="auth-signed" hidden>
                    <span class="auth-signed-name"></span>
                    <button class="auth-logout" type="button">${I18n.t('auth.logout')}</button>
                </div>
                <form class="auth-form">
                    <label>
                        <span>${I18n.t('auth.nickname')}</span>
                        <input class="js-auth-name" type="text" maxlength="16" autocomplete="username" spellcheck="false">
                    </label>
                    <label>
                        <span>${I18n.t('auth.password')}</span>
                        <input class="js-auth-password" type="password" maxlength="64" autocomplete="current-password">
                    </label>
                    <div class="auth-actions">
                        <button class="js-auth-login" type="submit">${I18n.t('auth.login')}</button>
                        <button class="js-auth-register" type="button">${I18n.t('auth.register')}</button>
                    </div>
                    <div class="auth-error"></div>
                    <div class="auth-hint">${I18n.t('auth.hint')}</div>
                </form>
            </div>
        `
        document.body.appendChild(this.element)

        this.toggleElement = this.element.querySelector('.auth-toggle')
        this.panelElement = this.element.querySelector('.auth-panel')
        this.formElement = this.element.querySelector('.auth-form')
        this.nameElement = this.element.querySelector('.js-auth-name')
        this.passwordElement = this.element.querySelector('.js-auth-password')
        this.errorElement = this.element.querySelector('.auth-error')
        this.signedElement = this.element.querySelector('.auth-signed')
        this.signedNameElement = this.element.querySelector('.auth-signed-name')
    }

    setEvents()
    {
        const server = this.game.server

        this.toggleElement.addEventListener('click', () =>
        {
            this.element.classList.toggle('is-open')
        })

        this.formElement.addEventListener('submit', (event) =>
        {
            event.preventDefault()
            this.submit('login')
        })

        this.element.querySelector('.js-auth-register').addEventListener('click', () => this.submit('register'))

        // 退出登录：清掉 token 后刷新，回到匿名身份（最稳妥的复位方式）
        this.element.querySelector('.auth-logout').addEventListener('click', () =>
        {
            localStorage.removeItem('folioToken')
            window.location.reload()
        })

        // 连接建立后：有 token 就恢复会话
        server.events.on('connected', () =>
        {
            this.resume()
        })

        server.events.on('message', (data) =>
        {
            if(data.type === 'auth')
                this.onAuth(data)
        })
    }

    resume()
    {
        if(this.token && !this.account)
            this.game.server.send({ type: 'hello', token: this.token })
    }

    submit(mode)
    {
        if(this.busy)
            return

        if(!this.game.server.connected)
        {
            this.showError('offline')
            return
        }

        const name = this.nameElement.value.trim()
        const password = this.passwordElement.value

        if(name.length < 2 || password.length < 6)
        {
            this.showError('invalid')
            return
        }

        this.busy = true

        // 注册时带上当前匿名余额，服务端会把它作为账号初始余额
        this.game.server.send({
            type: mode,
            name,
            password,
            balance: this.game.points?.state?.balance ?? 0,
        })
    }

    onAuth(data)
    {
        this.busy = false

        if(!data.ok)
        {
            this.showError(data.reason || 'invalid')
            return
        }

        this.token = data.token
        localStorage.setItem('folioToken', this.token)
        this.account = data.account

        // 身份切换：后续 presence / 转账都使用账号 id
        this.game.server.uuid = data.account.id

        const points = this.game.points

        if(points)
        {
            points.nickname = data.account.name
            localStorage.setItem('folioNickname', data.account.name)
            points.applyBalance(data.account.balance)
            points.sendPresence()
        }

        this.renderAccount()
    }

    renderAccount()
    {
        const signedIn = !!this.account

        this.element.classList.toggle('is-signed', signedIn)
        this.signedElement.hidden = !signedIn
        this.formElement.hidden = signedIn
        this.toggleElement.textContent = signedIn ? this.account.name : I18n.t('auth.title')

        if(signedIn)
            this.signedNameElement.textContent = I18n.t('auth.signedIn', { name: this.account.name })

        this.errorElement.textContent = ''
    }

    showError(reason)
    {
        this.busy = false
        this.errorElement.textContent = I18n.t(`auth.error.${reason}`)
        this.element.classList.add('is-open')
    }
}
