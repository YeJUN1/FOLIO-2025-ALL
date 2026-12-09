import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import * as THREE from 'three/webgpu'
import { Game } from './Game.js'

export class ResourcesLoader
{
    constructor()
    {
        this.game = Game.getInstance()
        this.loaders = new Map()
        this.cache = new Map()

        // 同时下载上限：浏览器对同一域名只开 6 条 HTTP/1.1 连接。世界资源一上来就
        // 全量并发，会把 6 条全占满，登录 / 存档 / ping 这些小请求只能排在大文件后面，
        // 点「登录」能等上好几秒（服务器出网带宽低时尤其明显）。
        // 固定留 2 条空闲给接口请求；总下载时间基本不变（瓶颈是带宽，不是并发数）。
        this.maxConcurrentLoads = 4
        this.activeLoads = 0
        this.pendingLoads = []
    }

    getLoader(_type)
    {
        if(this.loaders.has(_type))
            return this.loaders.get(_type)

        let loader = null
        
        if(_type === 'texture')
        {
            loader = new THREE.TextureLoader()
        }
        else if(_type === 'textureKtx')
        {
            loader = new KTX2Loader()
            loader.setTranscoderPath('./basis/')
            loader.detectSupport(this.game.rendering.renderer)
        }
        else if(_type === 'draco')
        {
            loader = new DRACOLoader()
            loader.setDecoderPath('./draco/')
            loader.preload()
        }
        else if(_type === 'gltf')
        {
            const dracoLoader = this.getLoader('draco')

            const ktx2Loader = this.getLoader('textureKtx')
            
            loader = new GLTFLoader()
            loader.setDRACOLoader(dracoLoader)
            loader.setKTX2Loader(ktx2Loader)
        }

        this.loaders.set(_type, loader)

        return loader
    }

    load(_files, _progressCallback = null)
    {
        return new Promise((resolve, reject) =>
        {
            let toLoad = _files.length
            const loadedResources = {}

            // Progress
            const progress = () =>
            {
                toLoad--

                if(typeof _progressCallback === 'function')
                    _progressCallback(toLoad, _files.length)
                
                if(toLoad === 0)
                    resolve(loadedResources)
            }

            // Save
            const save = (_file, _resource) =>
            {
                // Apply modifier
                if(typeof _file[3] !== 'undefined')
                    _file[3](_resource)
                    
                // Save in resources object
                loadedResources[_file[0]] = _resource

                // Save in cache
                this.cache.set(_file[1], _resource)
            }

            // Error
            const error = (_file) =>
            {
                console.log(`Resources > Couldn't load file ${_file[1]}`)
                reject(_file[1])
            }

            // Each file
            for(const _file of _files)
            {
                // In cache
                if(this.cache.has(_file[1]))
                {
                    // Save cached file directly in resources object
                    loadedResources[_file[0]] = this.cache.get(_file[1])

                    progress()
                }

                // Not in cache
                else
                {
                    const loader = this.getLoader(_file[2])

                    this.pendingLoads.push(() =>
                    {
                        loader.load(
                            _file[1],
                            resource => {
                                save(_file, resource)
                                this.releaseLoad()
                                progress()
                            },
                            undefined,
                            () => {
                                this.releaseLoad()
                                error(_file)
                            }
                        )
                    })

                    this.pumpLoads()
                }
            }
        })
    }

    pumpLoads()
    {
        while(this.activeLoads < this.maxConcurrentLoads && this.pendingLoads.length)
        {
            const start = this.pendingLoads.shift()
            this.activeLoads++

            try
            {
                start()
            }
            catch(error)
            {
                this.activeLoads--
                console.log(`Resources > Couldn't start load: ${error}`)
            }
        }
    }

    releaseLoad()
    {
        this.activeLoads--
        this.pumpLoads()
    }
}