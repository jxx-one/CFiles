import { config } from '@vue/test-utils'
import ElementPlus from 'element-plus'

/**
 * 全量注册 Element Plus：页面里用的是 el-* 组件，测试如果只挂载单个组件，
 * 不注册就会退化成一堆无法解析的原生标签，断言自然全错。
 *
 * 主题切换、对话框等行为依赖真实插件，这里不再用 stub 简化。
 */
config.global.plugins = [ElementPlus]

// happy-dom 没有实现 visualViewport，部分浮层定位逻辑会读它。
if (typeof window !== 'undefined' && !('visualViewport' in window)) {
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    writable: true,
    value: {
      width: 1024,
      height: 768,
      offsetLeft: 0,
      offsetTop: 0,
      pageLeft: 0,
      pageTop: 0,
      scale: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
}

/**
 * happy-dom 不实现 canvas 2D 上下文，而仪表盘用 ECharts 绘制趋势图。
 * 没有 getContext 时 zrender 会在动画帧里反复读到 null 并抛错，污染整个
 * 测试进程。这里提供一个什么都不画的空上下文，足够让图表组件挂载和卸载。
 */
function createStubContext(): CanvasRenderingContext2D {
  const noop = (): void => {}
  const stub: Record<string, unknown> = {
    canvas: null,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    shadowBlur: 0,
    shadowColor: 'transparent',
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    miterLimit: 10,
  }

  const methods = [
    'save',
    'restore',
    'scale',
    'rotate',
    'translate',
    'transform',
    'setTransform',
    'resetTransform',
    'clearRect',
    'fillRect',
    'strokeRect',
    'beginPath',
    'closePath',
    'moveTo',
    'lineTo',
    'bezierCurveTo',
    'quadraticCurveTo',
    'arc',
    'arcTo',
    'ellipse',
    'rect',
    'fill',
    'stroke',
    'clip',
    'isPointInPath',
    'fillText',
    'strokeText',
    'measureText',
    'drawImage',
    'createLinearGradient',
    'createRadialGradient',
    'createPattern',
    'putImageData',
    'getImageData',
    'setLineDash',
    'getLineDash',
  ]
  for (const name of methods) {
    stub[name] = noop
  }
  stub.measureText = () => ({ width: 0 })
  stub.createLinearGradient = () => ({ addColorStop: noop })
  stub.createRadialGradient = () => ({ addColorStop: noop })
  stub.createPattern = () => null
  stub.getImageData = () => ({ data: new Uint8ClampedArray(4) })
  stub.isPointInPath = () => false

  return stub as unknown as CanvasRenderingContext2D
}

/**
 * happy-dom 里所有元素的 getBoundingClientRect() 都是 0，Element Plus 的浮层
 * 基于 floating-ui 反复纠正位置，会退化成 “Maximum recursive updates exceeded
 * in component <ElDropdown>”。真实浏览器有布局不会发生，这里给零尺寸元素补一个
 * 稳定的占位尺寸，让定位能一次收敛。
 */
/**
 * happy-dom 没有真实布局，Element Plus 浮层依赖的 ResizeObserver 不存在时会退回
 * 到 scroll/resize 监听 + 每帧纠正位置，测试里没有帧循环就会退化成
 * “Maximum recursive updates exceeded in component <ElDropdown>”。
 * 真实浏览器有布局不会发生（已在 dev server 里点开行内菜单验证过），
 * 这里给一个只记录不回调的空实现，让定位只计算一次。
 */
if (typeof window !== 'undefined') {
  class NoopResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  ;(window as unknown as { ResizeObserver: unknown }).ResizeObserver =
    NoopResizeObserver
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver =
    NoopResizeObserver
}

if (typeof Element !== 'undefined') {
  const originalRect = Element.prototype.getBoundingClientRect

  Element.prototype.getBoundingClientRect = function getBoundingClientRect(
    this: Element,
  ): DOMRect {
    const rect = originalRect.call(this)
    if (rect.width !== 0 || rect.height !== 0) {
      return rect
    }
    const placeholder = {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: 120,
      bottom: 32,
      width: 120,
      height: 32,
      toJSON() {
        return this
      },
    }
    return placeholder as DOMRect
  }
}

if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = function getContext(
    this: HTMLCanvasElement,
  ): CanvasRenderingContext2D {
    const context = createStubContext()
    ;(context as unknown as { canvas: HTMLCanvasElement }).canvas = this
    return context
  } as unknown as HTMLCanvasElement['getContext']
}
