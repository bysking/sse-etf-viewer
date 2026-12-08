// 训练页的缩放保持：bars 只增不减，但用户的缩放窗口必须原样留着，
// 否则每按一次「前进一根」图表都会跳回默认窗口。
//
// 两个坑：
//   1. 用百分比表达窗口是错的。bars 从 100 涨到 200 根时，同样的 start=60%
//      会从「显示 40 根」变成「显示 80 根」，视觉上就是被拉远了。要按「根数」表达。
//   2. 光保住根数还不够。用户若已翻到历史里看（窗口不贴右端），推进时窗口应该原地不动，
//      不能每根都往右滑一格；只有窗口贴住最新一根时，才该继续跟着最新一根走。

/**
 * 读出当前 dataZoom 窗口。
 * @param {object} model ECharts 的 dataZoom model（inst.getModel().getComponent('dataZoom') 的某一项）
 * @param {number} total 当前 bars 总根数
 * @returns {{count:number, startIndex:number, rightGap:number, pinned:boolean}|null}
 *   count 可见根数；startIndex 左端所在的下标；rightGap 右端距最新一根的根数；
 *   pinned 表示窗口贴住最新一根（推进时应继续跟随）。读不到时返回 null。
 */
export function readZoomWindow(model, total) {
  const n = Number(total)
  if (!model || !Number.isFinite(n) || n <= 0) return null
  let start = null
  let end = null
  try {
    const range = model.getPercentRange?.()
    if (Array.isArray(range)) {
      start = Number(range[0])
      end = Number(range[1])
    }
  } catch {
    /* 读不到就走默认窗口 */
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  start = Math.max(0, Math.min(100, start))
  end = Math.max(0, Math.min(100, end))
  if (end <= start) return null
  const count = Math.max(1, Math.round(((end - start) / 100) * n))
  const startIndex = Math.max(0, Math.round((start / 100) * n))
  const rightGap = Math.max(0, Math.round(((100 - end) / 100) * n))
  return {
    count: Math.min(n, count),
    startIndex: Math.min(Math.max(0, n - count), startIndex),
    rightGap,
    // 容 1 根的误差：滑块很难精确停在最右端
    pinned: rightGap <= 1,
  }
}

/**
 * 把旧窗口换算成新的 start/end 百分比。
 *   - 窗口贴住最新一根（pinned）：继续保持贴右端，根数不变；
 *   - 窗口停在历史里：左边原位不动，根数不变（新 bar 落在右端屏幕外，不会把视野拖走）。
 *
 * @param {object|null} win readZoomWindow 的结果，null 表示首次进入，用默认窗口
 * @param {number} total 新的 bars 总根数
 * @param {number} defaultCount 首次进入时默认显示尾部多少根
 * @returns {{start:number, end:number}}
 */
export function zoomPercentFor(win, total, defaultCount = 180) {
  const n = Math.max(1, Number(total) || 1)
  if (!win) {
    // 首次进入：显示尾部 defaultCount 根
    const count = Math.min(n, Math.max(1, Number(defaultCount) || 1))
    return { start: ((n - count) / n) * 100, end: 100 }
  }
  const count = Math.min(n, Math.max(1, Number(win.count) || 1))
  // pinned 时贴住右端；否则保留原左端下标（越界就夹到还放得下的位置）
  const startIndex = win.pinned
    ? n - count
    : Math.max(0, Math.min(n - count, Math.round(Number(win.startIndex) || 0)))
  const start = (startIndex / n) * 100
  const end = ((startIndex + count) / n) * 100
  return { start: Math.max(0, start), end: Math.min(100, end) }
}

/** 默认窗口：只显示尾部 count 根（bars 不足时全显示） */
export function tailWindow(total, count = 180) {
  return zoomPercentFor(null, total, count)
}
