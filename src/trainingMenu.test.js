import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveChartHit,
  buildTradeMenuItems,
  priceAdjusted,
  LATEST_ONLY_REASON,
} from './trainingMenu.js'
import { clampPriceToBar } from '../shared/training/engine.js'

const bars = [
  { ts: '2024-01-02', open: 10, high: 10.6, low: 9.4, close: 10.2, volume: 100 },
  { ts: '2024-01-03', open: 10.2, high: 11.2, low: 9.8, close: 10.9, volume: 120 },
]

// 极简 echarts 实例桩：只实现 resolveChartHit 用到的两个方法
function stubInst({ inside = true, hit = null } = {}) {
  return {
    containPixel: () => inside,
    convertFromPixel: () => hit,
  }
}

test('resolveChartHit：容器外/量图区返回 null', () => {
  assert.equal(resolveChartHit(stubInst({ inside: false, hit: [1, 10.5] }), { bars, x: 10, y: 10 }), null)
  assert.equal(resolveChartHit(null, { bars, x: 0, y: 0 }), null)
  assert.equal(resolveChartHit(stubInst(), { bars: [], x: 0, y: 0 }), null)
})

test('resolveChartHit：价格夹在当根的最高/最低之间', () => {
  const hit = resolveChartHit(stubInst({ hit: [1, 12.5] }), { bars, x: 100, y: 100 })
  assert.equal(hit.index, 1)
  // 12.5 超出 high=11.2，要收回到 11.2
  assert.equal(hit.price, 11.2)
  assert.equal(hit.inside, true)
})

test('resolveChartHit：下标越界被夹到首尾', () => {
  assert.equal(resolveChartHit(stubInst({ hit: [-1, 10] }), { bars, x: 0, y: 0 }).index, 0)
  assert.equal(resolveChartHit(stubInst({ hit: [99, 10] }), { bars, x: 0, y: 0 }).index, 1)
})

test('resolveChartHit：反算结果非法时返回 null', () => {
  assert.equal(resolveChartHit(stubInst({ hit: null }), { bars, x: 0, y: 0 }), null)
  assert.equal(resolveChartHit(stubInst({ hit: ['x', 'y'] }), { bars, x: 0, y: 0 }), null)
})

test('clampPriceToBar：超出影线时收回端点，非法输入回退收盘价', () => {
  const bar = bars[1]
  assert.equal(clampPriceToBar(bar, 12.5), 11.2)
  assert.equal(clampPriceToBar(bar, 9.0), 9.8)
  assert.equal(clampPriceToBar(bar, 10.5), 10.5)
  assert.equal(clampPriceToBar(bar, NaN), 10.9)
  assert.equal(clampPriceToBar({ close: 10 }, 5), 10, '没有高低价时退回收盘价')
})

test('priceAdjusted：光标价被夹过时返回 true', () => {
  assert.equal(priceAdjusted(12.5, 11.2), true)
  assert.equal(priceAdjusted(10.2, 10.2), false)
  assert.equal(priceAdjusted(null, 10), false)
})

test('resolveChartHit：raw 保留光标原始价格，price 是夹过之后的成交价', () => {
  const hit = resolveChartHit(stubInst({ hit: [1, 12.5] }), { bars, x: 100, y: 100 })
  assert.equal(hit.raw, 12.5)
  assert.equal(hit.price, 11.2)
  assert.equal(priceAdjusted(hit.raw, hit.price), true)
})

test('buildTradeMenuItems：含买入/卖出全部/卖出 1/2/前进一根/查看', () => {
  const items = buildTradeMenuItems({
    bar: bars[1],
    price: 10.5,
    isLatest: true,
    finished: false,
    cash: 50000,
    units: 1000,
    positionPct: 0.3,
  })
  const kinds = items.filter((i) => !i.key.startsWith('divider')).map((i) => i.kind)
  assert.deepEqual(kinds, ['buy', 'sell', 'sell', 'advance', 'detail'])
  // 买入提示用会话默认仓位
  assert.match(items[0].label, /30%/)
  // 卖出 1/2 的提示里带上约等于的份额
  assert.match(items[2].hint, /500 份/)
})

test('buildTradeMenuItems：非最后一根时买入/卖出全部置灰并给出原因', () => {
  const items = buildTradeMenuItems({
    bar: bars[0],
    price: 10,
    isLatest: false,
    finished: false,
    cash: 50000,
    units: 1000,
    positionPct: 0.3,
  })
  for (const it of items.filter((i) => i.kind === 'buy' || i.kind === 'sell')) {
    assert.equal(it.disabled, true, `${it.key} 应禁用`)
    assert.equal(it.reason, LATEST_ONLY_REASON)
  }
  // 前进一根仍然可用
  assert.equal(items.find((i) => i.kind === 'advance').disabled, false)
})

test('buildTradeMenuItems：无现金不可买、无持仓不可卖', () => {
  const items = buildTradeMenuItems({
    bar: bars[1],
    price: 10.5,
    isLatest: true,
    finished: false,
    cash: 0,
    units: 0,
    positionPct: 0.3,
  })
  assert.equal(items.find((i) => i.kind === 'buy').disabled, true)
  assert.match(items.find((i) => i.kind === 'buy').reason, /现金/)
  for (const it of items.filter((i) => i.kind === 'sell')) {
    assert.equal(it.disabled, true)
    assert.match(it.reason, /持仓/)
  }
})

test('buildTradeMenuItems：训练已结束时「前进一根」置灰', () => {
  const items = buildTradeMenuItems({
    bar: bars[1],
    price: 10.5,
    isLatest: true,
    finished: true,
    cash: 1000,
    units: 100,
    positionPct: 0.3,
  })
  const advance = items.find((i) => i.kind === 'advance')
  assert.equal(advance.disabled, true)
  assert.match(advance.reason, /最后一根/)
})

test('buildTradeMenuItems：会话默认仓位非法时买入仍可用，但 ratio 为 null', () => {
  const items = buildTradeMenuItems({
    bar: bars[1],
    price: 10.5,
    isLatest: true,
    finished: false,
    cash: 1000,
    units: 100,
    positionPct: 0,
  })
  const buy = items.find((i) => i.kind === 'buy')
  assert.equal(buy.ratio, null)
  assert.equal(buy.disabled, false)
})
