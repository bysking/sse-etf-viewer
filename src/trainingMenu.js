// 训练页图表右键菜单的纯逻辑：把「鼠标落在哪根 K 线、什么价格、当前能不能买卖」
// 折算成一份菜单项清单。抽出来是为了能脱离浏览器单测（不做 DOM、不碰 echarts）。
import { clampPriceToBar, qtyForBuy, qtyForSell } from '../shared/training/engine.js'

/** 只允许对最后一根已推进的 K 线成交，否则会出现「按历史低点买入、按当前价估值」的虚增收益 */
export const LATEST_ONLY_REASON = '只能对最后一根已推进的 K 线成交'
/** 到达最后一根即自动清仓并结束，之后不允许再下单 */
export const FINISHED_REASON = '已到最后一根 K 线，本次训练已结束'

/**
 * 右键菜单里的快捷比例。
 * 买入按「本次使用的现金比例」成交，卖出按「本次卖出的持仓比例」，语义与 RatioButtons 一致。
 */
export const QUICK_RATIOS = [
  { key: 'half', ratio: 1 / 2, label: '1/2' },
  { key: 'third', ratio: 1 / 3, label: '1/3' },
  { key: 'fifth', ratio: 1 / 5, label: '1/5' },
  { key: 'all', ratio: 1, label: '全部' },
]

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
 * 生成菜单项。每项：{ key, label, short, hint, kind, disabled, reason, ratio }
 * kind 决定点了之后执行什么：buy / sell / advance / detail；key 以 divider 开头的项是分隔线。
 *
 * 买卖都给出 1/2、1/3、1/5、全部 四档快捷比例：右键菜单自己就够用，不必先回工具栏改比例。
 * 同一 side 的连续项会被菜单渲染成一行比例按钮（short 是按钮上的字，hint 是悬停提示）。
 *
 * @param {object} p
 * @param {object} p.bar 命中的 bar
 * @param {number} p.price 鼠标位置对应的成交价（已夹到该 bar 的 [low, high]）
 * @param {boolean} p.isLatest 是否是最后一根已推进的 K 线
 * @param {boolean} p.finished 训练是否已结束
 * @param {number} p.cash 可用现金
 * @param {number} p.units 当前持仓
 */
export function buildTradeMenuItems({ bar, price, isLatest, finished, cash, units }) {
  const noCash = !(Number(cash) > 0)
  const noUnits = !(Number(units) > 0)
  const notLatest = !isLatest
  // 已到最后一根时服务端已自动清仓并结束会话，再下单必然被拒，这里直接置灰
  const ended = Boolean(finished)
  const priceText = Number.isFinite(Number(price)) ? Number(price).toFixed(2) : '-'
  const cashNum = Number(cash) || 0
  const unitsNum = Number(units) || 0

  const blockReason = (base) => (ended ? FINISHED_REASON : notLatest ? LATEST_ONLY_REASON : base)

  // 买入档位：hint 按本次现金比例算出的大致份额；买不起一手时明确说明
  const buyItems = QUICK_RATIOS.map((q) => {
    const qty = qtyForBuy({ cash: cashNum, price, positionPct: q.ratio })
    const hint = noCash
      ? '没有可用现金'
      : qty > 0
        ? `${q.label} 现金 → 约 ${qty} 份 @ ${priceText}`
        : `${q.label} 现金不足以买 1 手 @ ${priceText}`
    return {
      key: `buy-${q.key}`,
      kind: 'buy',
      label: `买入 ${q.label}`,
      short: q.label,
      hint,
      ratio: q.ratio,
      disabled: ended || notLatest || noCash,
      reason: blockReason(noCash ? '没有可用现金' : '现金不足 1 手'),
    }
  })

  // 卖出档位：hint 按持仓比例算出的大致份额；不足一手时引擎会兜底卖一手
  const sellItems = QUICK_RATIOS.map((q) => {
    const qty = qtyForSell({ units: unitsNum, positionPct: q.ratio })
    const hint = noUnits ? '当前没有持仓' : `${q.label} 持仓 → 约 ${qty} 份 @ ${priceText}`
    return {
      key: `sell-${q.key}`,
      kind: 'sell',
      label: `卖出 ${q.label}`,
      short: q.label,
      hint,
      ratio: q.ratio,
      disabled: ended || notLatest || noUnits,
      reason: blockReason('当前没有持仓'),
    }
  })

  return [
    ...buyItems,
    ...sellItems,
    { key: 'divider-action' },
    {
      key: 'advance',
      kind: 'advance',
      label: '前进一根',
      short: '前进一根',
      hint: finished ? '已到最后一根 K 线' : '键盘 → 同样可用',
      disabled: Boolean(finished),
      reason: '已到最后一根 K 线',
    },
    {
      key: 'detail',
      kind: 'detail',
      label: '查看这根 K 线',
      short: '查看这根 K 线',
      hint: bar?.ts ? String(bar.ts).slice(-11) : '',
      disabled: false,
      reason: '',
    },
  ]
}
