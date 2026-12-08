// 训练页图表：K 线 + 成交量 + 买卖点。只画「已推进」的 bar，绝不出现未来数据。
import * as echarts from 'echarts/core'
import { BarChart, CandlestickChart, LineChart, ScatterChart } from 'echarts/charts'
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  LegendComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

echarts.use([
  CandlestickChart,
  LineChart,
  BarChart,
  ScatterChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  DataZoomComponent,
  AxisPointerComponent,
  MarkLineComponent,
  CanvasRenderer,
])

const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim()
const n2 = (v) => (v == null || !Number.isFinite(+v) ? '-' : (+v).toFixed(2))
const pct = (v) => (v == null || !Number.isFinite(+v) ? '-' : (v * 100).toFixed(2) + '%')

// 买卖箭头不画在成交价上（那正好是收盘价，会压在 K 线实体上），
// 改为吸附到底/顶外侧：买入挂在当根最低价下方，卖出挂最高价上方，用像素偏移留出空隙。
const MARKER_SIZE = 12
const MARKER_OFFSET = MARKER_SIZE / 2 + 4

/**
 * @param {object} p
 * @param {Array} p.bars 已推进的 bar（{ts,date,open,high,low,close,volume}）
 * @param {Array} p.trades 成交记录（含 barTs, side, qty, price）
 * @param {number} p.avgCost 当前持仓成本，用于画成本线
 */
export function buildTrainingOption({ bars = [], trades = [], avgCost = 0 } = {}) {
  const times = bars.map((b) => b.ts)
  const byTime = new Map(bars.map((b) => [b.ts, b]))
  const UP = css('--up') || '#e5484d'
  const DOWN = css('--down') || '#12a150'
  const text = css('--text')
  const muted = css('--muted')
  const line = css('--line')
  const accent = css('--accent')
  const idx = css('--idx')

  const candles = bars.map((b) => [b.open, b.close, b.low, b.high])
  const vols = bars.map((b) => ({
    value: b.volume,
    itemStyle: { color: b.close >= b.open ? UP : DOWN, opacity: 0.5 },
  }))

  const tradesByTime = new Map()
  for (const t of trades) {
    if (!tradesByTime.has(t.barTs)) tradesByTime.set(t.barTs, [])
    tradesByTime.get(t.barTs).push(t)
  }
  const buys = trades.filter((t) => t.side === 'buy' && byTime.has(t.barTs))
  const sells = trades.filter((t) => t.side === 'sell' && byTime.has(t.barTs))

  // 箭头贴到 K 线外侧：买入挂最低价下方，卖出挂最高价上方。
  // 同一根 bar 有多笔成交时按根数横向散开，避免几个箭头完全叠在一起。
  const markerOf = (list, atLow) => {
    const counts = new Map()
    for (const t of list) counts.set(t.barTs, (counts.get(t.barTs) || 0) + 1)
    const seen = new Map()
    return list.map((t) => {
      const bar = byTime.get(t.barTs)
      const n = counts.get(t.barTs) || 1
      const k = seen.get(t.barTs) || 0
      seen.set(t.barTs, k + 1)
      const anchor = atLow ? bar.low ?? bar.close : bar.high ?? bar.close
      return {
        value: [t.barTs, anchor],
        symbolOffset: [(k - (n - 1) / 2) * (MARKER_SIZE + 3), atLow ? MARKER_OFFSET : -MARKER_OFFSET],
      }
    })
  }

  // 默认显示尾部 180 根，避免分钟线挤成一团。
  // 这只是首帧的默认值：之后每推进一根，training.jsx 会按「可见根数不变」复写窗口。
  const startPct = bars.length > 180 ? Math.max(0, 100 - (180 / bars.length) * 100) : 0

  return {
    animation: false,
    textStyle: { color: text },
    legend: { top: 2, textStyle: { color: text }, data: ['K线', '成交量', '买入', '卖出'] },
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross' },
      backgroundColor: 'rgba(20,24,32,0.92)',
      borderColor: line,
      textStyle: { color: '#fff', fontSize: 12 },
      // 鼠标右键会在鼠标右下方弹出交易菜单，而 ECharts 默认把浮层放在鼠标右下方 20px，
      // 于是两个浮层叠在一起、把菜单标题行压住。这里把浮层固定挪到鼠标左上方，
      // 与菜单成对角关系；左/上放不下时换到同侧的另一象限，始终避开右下角。
      position: (point, params, el, rect, size) => {
        const gap = 14
        const [w, h] = size.contentSize
        const [viewW, viewH] = size.viewSize
        const px = point[0]
        const py = point[1]
        // 左上优先
        let x = px - w - gap
        let y = py - h - gap
        if (x < 0) x = Math.min(px + gap, Math.max(0, viewW - w))
        if (y < 0) y = Math.min(py + gap, Math.max(0, viewH - h))
        return [Math.max(0, x), Math.max(0, y)]
      },
      formatter(params) {
        const p = params.find((x) => x.seriesType === 'candlestick')
        const ts = p?.axisValue || params[0]?.axisValue
        const bar = byTime.get(ts)
        if (!bar) return ts
        const chg = bar.open ? bar.close / bar.open - 1 : 0
        const lines = [
          `<b>${ts}</b>`,
          `开 ${n2(bar.open)}　高 ${n2(bar.high)}　低 ${n2(bar.low)}　收 ${n2(bar.close)}`,
          `<span style="color:${chg >= 0 ? UP : DOWN}">当根 ${pct(chg)}</span>　量 ${(bar.volume / 1e4).toFixed(1)} 万`,
        ]
        const tr = tradesByTime.get(ts)
        if (tr?.length) {
          lines.push(
            tr
              .map((t) => `<span style="color:${t.side === 'buy' ? UP : DOWN}">${t.side === 'buy' ? '买入' : '卖出'} ${t.qty} 份 @ ${n2(t.price)}</span>`)
              .join('<br/>'),
          )
        }
        return lines.join('<br/>')
      },
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: [
      { left: 62, right: 20, top: 32, height: '60%' },
      { left: 62, right: 20, top: '74%', height: '14%' },
    ],
    xAxis: [
      {
        type: 'category',
        data: times,
        gridIndex: 0,
        boundaryGap: true,
        axisLabel: { color: muted, fontSize: 11, formatter: (v) => String(v).slice(-11) },
        axisLine: { lineStyle: { color: line } },
      },
      {
        type: 'category',
        data: times,
        gridIndex: 1,
        boundaryGap: true,
        axisLabel: { show: false },
        axisLine: { lineStyle: { color: line } },
      },
    ],
    yAxis: [
      {
        type: 'value',
        scale: true,
        gridIndex: 0,
        name: '价格',
        nameTextStyle: { color: muted, align: 'left' },
        axisLabel: { color: muted },
        splitLine: { lineStyle: { color: line } },
        // 上下留 6% 余量，给挂在最低价/最高价外侧的买卖箭头腾出空间，
        // 否则贴边的箭头会被网格裁掉或压到价格轴标签上
        min: (v) => (v.min === v.max ? v.min - 1 : v.min - (v.max - v.min) * 0.06),
        max: (v) => (v.min === v.max ? v.max + 1 : v.max + (v.max - v.min) * 0.06),
      },
      {
        type: 'value',
        gridIndex: 1,
        name: '量',
        nameTextStyle: { color: muted, align: 'left' },
        axisLabel: { show: false },
        splitLine: { show: false },
      },
    ],
    dataZoom: [
      // start/end 只是首帧的默认值：真正下发窗口由 training.jsx 按「可见根数不变」复写，
      // 否则每推进一根百分比语义就变了，缩放会被视觉性重置
      { type: 'inside', xAxisIndex: [0, 1], start: startPct, end: 100 },
      {
        type: 'slider',
        xAxisIndex: [0, 1],
        bottom: 2,
        height: 18,
        borderColor: line,
        textStyle: { color: muted },
        start: startPct,
        end: 100,
      },
    ],
    series: [
      {
        name: 'K线',
        type: 'candlestick',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: candles,
        itemStyle: { color: UP, color0: DOWN, borderColor: UP, borderColor0: DOWN },
        markLine:
          avgCost > 0
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: { color: idx, type: 'dashed', width: 1 },
                label: { color: idx, fontSize: 11, formatter: `成本 ${n2(avgCost)}`, position: 'insideEndTop' },
                data: [{ yAxis: avgCost }],
              }
            : undefined,
      },
      { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vols, barWidth: '60%' },
      {
        name: '买入',
        type: 'scatter',
        xAxisIndex: 0,
        yAxisIndex: 0,
        symbol: 'triangle',
        symbolSize: MARKER_SIZE,
        symbolOffset: [0, MARKER_OFFSET],
        itemStyle: { color: UP },
        data: markerOf(buys, true),
        clip: false,
        z: 10,
      },
      {
        name: '卖出',
        type: 'scatter',
        xAxisIndex: 0,
        yAxisIndex: 0,
        symbol: 'triangle',
        symbolRotate: 180,
        symbolSize: MARKER_SIZE,
        symbolOffset: [0, -MARKER_OFFSET],
        itemStyle: { color: DOWN },
        data: markerOf(sells, false),
        clip: false,
        z: 10,
      },
    ],
    color: [accent, idx, UP, DOWN],
  }
}

export { echarts }
