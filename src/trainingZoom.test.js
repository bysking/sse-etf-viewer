import { test } from 'node:test'
import assert from 'assert/strict'
import { readZoomWindow, zoomPercentFor, tailWindow } from './trainingZoom.js'

// dataZoom model 桩：只实现 readZoomWindow 用到的 getPercentRange
const stubModel = (start, end) => ({ getPercentRange: () => [start, end] })

test('readZoomWindow：把百分比换算成可见根数、左端下标与距右端根数', () => {
  // 100 根、60%~100%：显示 40 根、左端 60、贴住最新一根
  assert.deepEqual(readZoomWindow(stubModel(60, 100), 100), {
    count: 40,
    startIndex: 60,
    rightGap: 0,
    pinned: true,
  })
  // 100 根、40%~70%：显示 30 根、左端 40、右端距最新 30 根 -> 没贴右端
  assert.deepEqual(readZoomWindow(stubModel(40, 70), 100), {
    count: 30,
    startIndex: 40,
    rightGap: 30,
    pinned: false,
  })
})

test('readZoomWindow：右端只差 1 根也算贴住（滑块难精确停在最右）', () => {
  const win = readZoomWindow(stubModel(40, 99), 100)
  assert.equal(win.rightGap, 1)
  assert.equal(win.pinned, true)
})

test('readZoomWindow：非法 model 与非法百分比返回 null', () => {
  assert.equal(readZoomWindow(null, 100), null)
  assert.equal(readZoomWindow(stubModel(60, 100), 0), null)
  assert.equal(readZoomWindow(stubModel(NaN, 100), 100), null)
  assert.equal(readZoomWindow(stubModel(100, 100), 100), null, '窗口为空')
})

test('readZoomWindow：model 抛错时不抛出，按 null 处理', () => {
  const bad = {
    getPercentRange: () => {
      throw new Error('boom')
    },
  }
  assert.equal(readZoomWindow(bad, 100), null)
})

test('zoomPercentFor：bars 变多时可见根数不变（这就是「保持缩放」）', () => {
  const win = { count: 20, startIndex: 80, rightGap: 0, pinned: true }
  const before = zoomPercentFor(win, 100)
  assert.equal(before.start, 80)
  assert.equal(before.end, 100)
  // 推进到 200 根：仍然是 20 根可见，而不是按 80% 变成 40 根
  const after = zoomPercentFor(win, 200)
    // 贴右端 -> 左端 180/200 = 90%
  assert.equal(after.start, 90)
  assert.equal(after.end, 100)
  const visibleAfter = ((after.end - after.start) / 100) * 200
  assert.equal(Math.round(visibleAfter), 20, '可见根数必须还是 20')
})

test('zoomPercentFor：翻看历史时窗口原地不动，不被最新一根拖走', () => {
  const win = { count: 30, startIndex: 40, rightGap: 30, pinned: false }
  // 100 根时窗口 40~70
  const before = zoomPercentFor(win, 100)
  assert.equal(before.start, 40)
  assert.equal(before.end, 70)
  // 变 200 根后仍是左端 40、根数 30 —— 绝不往右滑
  const after = zoomPercentFor(win, 200)
  assert.equal(after.start, 20, '左端下标 40 / 200 = 20%')
  assert.equal(after.end, 35, '(40+30) / 200 = 35%')
  const visible = ((after.end - after.start) / 100) * 200
  assert.equal(Math.round(visible), 30)
})

test('zoomPercentFor：翻看历史时连续推进，视野始终不动', () => {
  const win = { count: 30, startIndex: 40, rightGap: 30, pinned: false }
  for (const n of [101, 102, 103, 110, 130]) {
    const pct = zoomPercentFor(win, n)
    const startIdx = Math.round((pct.start / 100) * n)
    const count = Math.round(((pct.end - pct.start) / 100) * n)
    assert.equal(startIdx, 40, `总数 ${n} 时左端下标应仍是 40`)
    assert.equal(count, 30, `总数 ${n} 时可见根数应仍是 30`)
  }
})

test('zoomPercentFor：首次进入按默认窗口显示尾部', () => {
  // 30 根、默认 180 -> 全显示
  assert.deepEqual(zoomPercentFor(null, 30), { start: 0, end: 100 })
  // 1000 根、默认 180 -> 从 82% 开始
  const pct = zoomPercentFor(null, 1000, 180)
  assert.equal(pct.end, 100)
  assert.equal(pct.start, 82)
})

test('zoomPercentFor：左端下标越界时被夹到还放得下的位置', () => {
  // 旧窗口左端 500，但新数据只有 100 根
  const pct = zoomPercentFor({ count: 20, startIndex: 500, pinned: false }, 100)
  assert.equal(pct.start, 80, '夹到 100-20')
  assert.equal(pct.end, 100)
})

test('zoomPercentFor：数据太少时至少留 1 根可见，避免空图', () => {
  const pct = zoomPercentFor({ count: 1, startIndex: 0, pinned: true }, 1)
  assert.equal(pct.start, 0)
  assert.equal(pct.end, 100)
  const empty = zoomPercentFor({ count: 0, startIndex: 0, pinned: false }, 1)
  assert.equal(empty.start, 0)
  assert.equal(empty.end, 100)
})

test('tailWindow：默认只显示尾部 count 根', () => {
  const pct = tailWindow(1000, 180)
  assert.equal(pct.end, 100)
  assert.equal(pct.start, 82)
  assert.deepEqual(tailWindow(100, 180), { start: 0, end: 100 })
})
