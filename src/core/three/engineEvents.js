/**
 * 引擎的 DOM 事件绑定/解绑（从 ViewerEngine 抽出的第二批）。
 *
 * 为什么单独成文件：这些监听器的**绑定点在构造函数末尾、解绑点在 dispose() 里**，
 * 两边隔着上千行。一旦某次改动只加绑定、忘了解绑，症状是 dispose 之后
 * 回调还在跑（访问已释放的 renderer），表现为"退出查看器后偶发报错"或内存不释放。
 *
 * 把 bind / unbind 放在同一个文件里相邻排布，就是为了让"加了就要能拆"这件事无法被忽略。
 * 每个 unbind 必须与对应 bind 的**事件名、回调引用、options 完全相同**才能真的摘掉，
 * 所以回调引用统一存在 `engine` 上（contextLostHandler / activityHandler），
 * 不在解绑时重新创建闭包。
 */

/**
 * 绑定画布与容器的全部 DOM 事件，并把句柄挂到 `engine` 上以便 dispose 时摘除。
 *
 * 产出字段：contextLostHandler / activityEvents / activityHandler
 * @param {import('./ViewerEngine.js').ViewerEngine} engine
 */
export function bindActivityEvents(engine) {
  engine.contextLostHandler = (event) => {
    // 阻止默认行为才能拿到「可恢复」的上下文
    event.preventDefault()
    console.error('[ViewerEngine] WebGL 上下文丢失')
    engine.onContextLost?.()
  }
  engine.canvas.addEventListener('webglcontextlost', engine.contextLostHandler, false)

  // 任何用户输入都唤醒渲染循环（空闲时 rAF 已被停掉）
  engine.activityEvents = ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown']
  engine.activityHandler = () => engine.noteActivity()
  for (const eventName of engine.activityEvents) {
    engine.canvas.addEventListener(eventName, engine.activityHandler, { passive: true })
  }
}

/**
 * 摘除 `bindActivityEvents` 绑定的全部监听器。
 *
 * 只应在 dispose 末尾调用；调用后 `engine.canvas` 仍然是有效引用（随后才 remove）。
 * @param {import('./ViewerEngine.js').ViewerEngine} engine
 */
export function unbindActivityEvents(engine) {
  if (engine.contextLostHandler) {
    engine.canvas.removeEventListener('webglcontextlost', engine.contextLostHandler)
    engine.contextLostHandler = null
  }
  if (engine.activityHandler && engine.activityEvents) {
    for (const eventName of engine.activityEvents) {
      engine.canvas.removeEventListener(eventName, engine.activityHandler)
    }
    engine.activityHandler = null
  }
}
