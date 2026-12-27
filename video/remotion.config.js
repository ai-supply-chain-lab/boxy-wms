import path from 'node:path'
import { Config } from '@remotion/cli/config'

Config.setChromiumOpenGlRenderer('angle') // the graphics card draws the 3D
Config.setBrowserExecutable('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
Config.setPublicDir('../public')
Config.setConcurrency(4)
Config.setCrf(17)
Config.setColorSpace('bt709')
Config.setOverwriteOutput(true)
Config.overrideWebpackConfig((c) => ({ ...c, resolve: { ...c.resolve, alias: { ...c.resolve.alias, three$: path.resolve('node_modules/three/build/three.module.js') } } })) // the scene lives in the app's folder
