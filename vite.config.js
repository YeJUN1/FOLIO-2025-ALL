import 'dotenv/config'
import restart from 'vite-plugin-restart'
import wasm from 'vite-plugin-wasm'
import topLevelAwait from 'vite-plugin-top-level-await'
import basicSsl from '@vitejs/plugin-basic-ssl'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

export default {
    root: 'sources/', // Sources files (typically where index.html is)
    envDir: '../',  // Directory where the env file is located
    publicDir: '../static/', // Path from "root" to static assets (files that are served as they are)
    base: './', // Public path (what's after the domain)
    server:
    {
        // https: true,
        host: true, // Open to local network and display URL
        open: true, // Open in browser
        proxy:
        {
            // 登录 / 注册 / 进度接口转发到账户服务（account-login/server，默认 3000）
            '/api':
            {
                target: process.env.VITE_ACCOUNT_URL || 'http://localhost:3000',
                changeOrigin: true
            }
        }
    },
    preview:
    {
        // 预演生产包时同样把 /api 转给账户服务，否则登录界面永远显示离线
        proxy:
        {
            '/api':
            {
                target: process.env.VITE_ACCOUNT_URL || 'http://localhost:3000',
                changeOrigin: true
            }
        }
    },
    build:
    {
        outDir: '../dist', // Output in the dist/ folder
        emptyOutDir: true, // Empty the folder first
        sourcemap: false, // Add sourcemap
        minify: 'esbuild', // 显式开启压缩（默认值在这套插件组合下可能不生效）
        cssMinify: true,
        // 把体积最大的依赖拆成独立 chunk：首次加载能并行下载，
        // 之后改业务代码也不会让浏览器把 three / rapier 整包重新拉一遍。
        rollupOptions:
        {
            output:
            {
                manualChunks(id)
                {
                    if(!id.includes('node_modules'))
                        return

                    if(id.includes('node_modules/three'))
                        return 'three'

                    if(id.includes('@dimforge/rapier3d'))
                        return 'rapier'

                    if(id.includes('tweakpane') || id.includes('stats-gl') || id.includes('howler') || id.includes('gsap'))
                        return 'vendor'
                }
            }
        }
    },
    plugins:
    [
        wasm(),
        topLevelAwait(),
        restart({ restart: [ '../static/**', ] }), // Restart server on static file change
        // 只补浏览器真正缺的 Node 内置模块；全量补（默认）会把 vm/crypto/http/stream 等整包打进来
        nodePolyfills({
            include: [ 'buffer', 'process', 'events', 'util', 'stream' ],
            globals: { Buffer: true, process: true, global: true }
        }),
        // basicSsl()
    ]
}