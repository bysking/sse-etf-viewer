// 训练页图表右键菜单的纯逻辑：把「鼠标落在哪根 K 线、什么价格、当前能不能买卖」
// 折算成一份菜单项清单。抽出来是为了能脱离浏览器单测（不做 DOM、不碰 echarts）。
import { clampPriceToBar, qtyForSell } from '../shared/training/engine.js'

/** 只允许对最后一根已推进的 K 线成交，否则会出现「按历史低点买入、按当前价估值」的虚增收益 */
export const LATEST_ONLY_REASON = '只能对最后一根已推进的 K 线成交'

/**
 * 把浏览器给的鼠标坐标折算成「图表上命中的那根 bar」。
 * 坐标必须是相对图表容器的像素（clientX - rect.left）。
 *
 * @returns {{index:number, price:number, raw:number, inside:boolean}|null}
 *   price 是夹到当根 [low, high] 后的成交价，raw 是光标所在位置的原始价格。
 *   inside=false 表示鼠标不在价格图区内。
 */
export function resolveChartHit(inst, { bars, x, y }) {
  if (!inst || !Array.isArray(bars) || !bars.length) return null
  // 只有价格图区（gridIndex 0）才有意义；量图区与轴标签区一律不弹菜单
  if (typeof inst.containPixel === 'function' && !inst.containPixel({ gridIndex: 0 }, [x, y])) {
    return null
  }
  const hit = inst.convertFromPixel({ gridIndex: 0 }, [x, y])
  if (!Array.isArray(hit)) return null
  const rawIndex = Number(hit[0])
  const rawPrice = Number(hit[1])
  if (!Number.isFinite(rawIndex) || !Number.isFinite(rawPrice)) return null
  // 类别轴会直接给到 band 下标（整数），这里再夹一次防止越界
  const index = Math.max(0, Math.min(bars.length - 1, Math.round(rawIndex)))
  const bar = bars[index]
  return { index, price: clampPriceToBar(bar, rawPrice), raw: rawPrice, inside: true }
}

/** 光标价是否被 K 线区间夹过（用于提示「实际成交价与光标位置不同」） */
export function priceAdjusted(requested, actual) {
  // null / undefined 不能被 Number() 折成 0，否则会被误判成「夹过」
  if (requested == null || actual == null) return false
  const a = Number(requested)
  const b = Number(actual)
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false
  return Math.abs(a - b) > 1e-9
}

/**
 * 生成菜单项。每项：{ key, label, hint, kind, disabled, reason }
 * kind 决定点了之后执行什么：buy / sell / advance / detail；key 以 divider 开头的项是分隔线。
 *
 * @param {object} p
 * @param {object} p.bar 命中的 bar
 * @param {number} p.price 鼠标位置对应的成交价（已夹到该 bar 的 [low, high]）
 * @param {boolean} p.isLatest 是否是最后一根已推进的 K 线
 * @param {boolean} p.finished 训练是否已结束
 * @param {number} p.cash 可用现金
 * @param {number} p.units 当前持仓
 * @param {number} p.positionPct 会话默认仓位
 */
export function buildTradeMenuItems({ bar, price, isLatest, finished, cash, units, positionPct }) {
  const noCash = !(Number(cash) > 0)
  const noUnits = !(Number(units) > 0)
  const notLatest = !isLatest
  const buyDefault = Number.isFinite(Number(positionPct)) && Number(positionPct) > 0 ? Number(positionPct) : null
  const halfQty = qtyForSell({ units: Number(units) || 0, positionPct: 0.5 })
  const priceText = Number.isFinite(Number(price)) ? Number(price).toFixed(2) : '-'

  const blockReason = (base) => (notLatest ? LATEST_ONLY_REASON : base)

  return [
    {
      key: 'buy-default',
      kind: 'buy',
      label: buyDefault == null ? '买入（会话默认仓位）' : `买入（默认仓位 ${(buyDefault * 100).toFixed(0)}%）`,
      hint: `@ ${priceText}`,
      ratio: buyDefault,
      disabled: notLatest || noCash,
      reason: blockReason('没有可用现金'),
    },
    {
      key: 'sell-all',
      kind: 'sell',
      label: '卖出（全部）',
      hint: noUnits ? '@ -' : `@ ${priceText}`,
      ratio: 1,
      disabled: notLatest || noUnits,
      reason: blockReason('当前没有持仓'),
    },
    {
      key: 'sell-half',
      kind: 'sell',
      label: '卖出 1/2',
      hint: noUnits ? '@ -' : `约 ${halfQty} 份 @ ${priceText}`,
      ratio: 0.5,
      disabled: notLatest || noUnits,
      reason: blockReason('当前没有持仓'),
    },
    { key: 'divider' },
    {
      key: 'advance',
      kind: 'advance',
      label: '前进一根',
      hint: finished ? '-' : '键盘 → 同样可用',
      disabled: Boolean(finished),
      reason: '已到最后一根 K 线',
    },
    {
      key: 'detail',
      kind: 'detail',
      label: '查看这根 K 线',
      hint: bar?.ts ? String(bar.ts).slice(-11) : '',
      disabled: false,
      reason: '',
    },
  ]
}
