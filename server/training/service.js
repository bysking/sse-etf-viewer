// 人工模拟训练服务层：取数 + 推进 + 下单 + 成绩单。
//
// 训练页的核心约束：任何返回都只能包含「已推进到」的 bar，绝不泄漏未来数据。
// 性能约定：推进接口只返回「新增的那几根」，不返回全量序列（5 分钟线有 12000 根）。
import * as repo from '../store/repositories.js'
import { getBars, timeframeOf, listTimeframes, coverageHintOf } from '../data/intraday.js'
import {
  applyBuy,
  applySell,
  settleOnLastBar,
  snapshotOf,
  summarizeSession,
  clampPriceToBar,
  performanceOf,
} from '../../shared/training/engine.js'

/** 初始可见根数：给一点形态背景，否则第一根没得看 */
export const INITIAL_VISIBLE_BARS = 30

const fail = (msg, status = 400) => Object.assign(new Error(msg), { status })

/**
 * 建会话：按用户选的日期取数，从最早可得 bar 开始。
 * 需求已确认：起始日期不限制，拿得到多少算多少，实际起点返回给前端提示。
 */
export async function createSession({ userName, symbol, symbolName, timeframe, startDate, initialCash, positionPct }) {
  const tf = timeframeOf(timeframe)
  if (!tf) throw fail(`不支持的周期：${timeframe}`)
  const cash = Number(initialCash)
  if (!Number.isFinite(cash) || cash <= 0) throw fail('初始资金必须是正数')
  const pct = Number(positionPct)
  if (!Number.isFinite(pct) || pct <= 0 || pct > 1) throw fail('仓位比例应在 0–1 之间')

  const { bars } = await getBars(symbol, timeframe, { start: startDate })
  if (bars.length < 2) throw fail('可用 K 线太少，换个更早的起始日期或更大的周期')

  const cursor = Math.min(bars.length, INITIAL_VISIBLE_BARS)
  const session = repo.createTrainingSession({
    userName,
    symbol,
    symbolName: symbolName ?? null,
    timeframe,
    startDate,
    actualStart: bars[0].ts,
    initialCash: cash,
    positionPct: pct,
    cursor,
    // 记下最后一根已推进 bar 的收盘价，列表页据此算收益率
    lastPrice: bars[cursor - 1]?.close ?? null,
    title: `${symbolName || symbol} · ${tf.label}`,
  })
  return {
    session,
    totalBars: bars.length,
    actualStart: bars[0].ts,
    requestedStart: startDate,
    dataStart: bars[0].ts,
    dataEnd: bars[bars.length - 1].ts,
    coverage: coverageHintOf(timeframe),
  }
}

/** 取会话 + 全量 bars（内部用，不直接返回给前端） */
export async function loadContext(sessionId, { userName }) {
  const session = repo.getTrainingSession(sessionId, { userName })
  if (!session) throw fail('训练记录不存在', 404)
  const { bars } = await getBars(session.symbol, session.timeframe, { start: session.startDate })
  if (!bars.length) throw fail('该区间已没有行情数据', 404)
  return { session, bars }
}

function snapshotFor(session, bars, cursor) {
  const last = bars[Math.max(0, cursor - 1)]
  return snapshotOf({
    cash: session.cash,
    units: session.units,
    avgCost: session.avgCost,
    initialCash: session.initialCash,
    price: last?.close,
  })
}

/** 会话元信息 + 当前账户快照 + 已推进进度（不含 bars） */
export async function getSessionState(sessionId, { userName }) {
  const { session, bars } = await loadContext(sessionId, { userName })
  return {
    session,
    snapshot: snapshotFor(session, bars, session.cursor),
    cursor: session.cursor,
    totalBars: bars.length,
    finished: session.cursor >= bars.length,
    dataStart: bars[0].ts,
    dataEnd: bars[bars.length - 1].ts,
    coverage: coverageHintOf(session.timeframe),
    timeframes: listTimeframes(),
  }
}

/**
 * 取已推进区间的 bars 窗口（图表初始化 / 刷新重建用）。
 * @param {number} [from] 0-based 起始下标
 * @param {number} [to] 结束下标（不含），缺省为当前游标
 */
export async function getVisibleBars(sessionId, { userName, from = 0, to = null }) {
  const { session, bars } = await loadContext(sessionId, { userName })
  const end = Math.min(bars.length, session.cursor, to == null ? session.cursor : Number(to))
  const start = Math.max(0, Math.min(end, Number(from) || 0))
  return {
    bars: bars.slice(start, end),
    from: start,
    to: end,
    cursor: session.cursor,
    totalBars: bars.length,
    snapshot: snapshotFor(session, bars, session.cursor),
  }
}

/**
 * 到达最后一根时自动结算：按最后一根收盘价清空持仓并结束会话。
 * 未平仓位在最后一根之后再没有成交价，留着会让成绩单把浮盈当成已实现。
 * @returns {{trade:object, pnl:number}|null} null 表示本来就空仓，无需成交
 */
function settleAtEnd(session, bars, cursor) {
  const last = bars[Math.max(0, cursor - 1)]
  const r = settleOnLastBar({
    cash: session.cash,
    units: session.units,
    avgCost: session.avgCost,
    price: last?.close,
  })
  if (!r || r.error) return null
  const trade = repo.insertTrainingTrade({
    sessionId: session.id,
    barIndex: Math.max(0, cursor - 1),
    barTs: last.ts,
    side: 'sell',
    qty: r.qty,
    price: r.price,
    cash: r.cash,
    units: r.units,
    avgCost: r.avgCost,
    pnl: r.pnl ?? null,
    ratio: 1,
    note: 'auto_settle',
    // 结算价就是当根收盘价
    lastPrice: Number(last?.close) || null,
  })
  return { trade, pnl: r.pnl ?? null }
}

/**
 * 推进：把游标前移 steps 根，落库，并只返回新增的 bars。
 * 到达末尾时自动按最后一根收盘价清仓，并把会话标记为 finished。
 */
export async function advance(sessionId, { userName, steps = 1 }) {
  const { session, bars } = await loadContext(sessionId, { userName })
  const n = Math.max(1, Math.min(500, Math.trunc(Number(steps) || 1)))
  const from = session.cursor
  const to = Math.min(bars.length, from + n)
  if (to <= from) {
    // 已经在末尾：补做一次结算，兼容本次改动之前就停在最后一根、还留着持仓的旧会话
    const settled = settleAtEnd(session, bars, from)
    const done = settled ? repo.finishTrainingSession(session.id, { status: 'finished' }) : session
    return {
      added: [],
      cursor: from,
      totalBars: bars.length,
      finished: true,
      settled,
      snapshot: snapshotFor(done, bars, from),
      session: done,
    }
  }
  const advanced = repo.advanceTrainingCursor(session.id, to, { lastPrice: bars[to - 1]?.close ?? null }) || session
  const finished = to >= bars.length
  // 先结算再改状态：repositories 的写入顺序不影响结果，但结算必须用推进后的持仓
  const settled = finished ? settleAtEnd(advanced, bars, to) : null
  if (finished && advanced.status !== 'finished') repo.finishTrainingSession(session.id, { status: 'finished' })
  const updated = repo.getTrainingSession(session.id)
  return {
    added: bars.slice(from, to),
    cursor: to,
    totalBars: bars.length,
    finished,
    settled,
    snapshot: snapshotFor(updated, bars, to),
    session: updated,
  }
}

/**
 * 下单：默认按最后一根已推进 bar 的收盘价成交；也可以指定 price（右键菜单取鼠标位置）。
 *
 * 比例语义：
 *   - 买入 ratio = 本次使用的「现金比例」（不传则用会话默认仓位）
 *   - 卖出 ratio = 本次卖出的「持仓比例」（不传且未给 qty 则清空全部持仓）
 *
 * price 只能在「最后一根已推进 bar」的价格区间内取值：
 * 允许对更早的 bar 按历史价成交，会出现「按历史低点买入、按当前价估值」的虚增收益。
 */
export async function placeTrade(sessionId, { userName, side, qty = null, ratio = null, price = null }) {
  if (!['buy', 'sell'].includes(side)) throw fail('side 仅支持 buy / sell')
  if (ratio != null) {
    const r = Number(ratio)
    if (!Number.isFinite(r) || r <= 0 || r > 1) throw fail('比例应在 0–1 之间')
  }
  if (price != null) {
    const p = Number(price)
    if (!Number.isFinite(p) || p <= 0) throw fail('成交价必须是正数')
  }
  const { session, bars } = await loadContext(sessionId, { userName })
  if (session.cursor <= 0) throw fail('先按方向键 → 推进 K 线，才有可成交的价格')
  // 到最后一根时已自动清仓并结束，再下单会留下无法了结的仓位
  if (session.cursor >= bars.length) throw fail('已到最后一根 K 线，本次训练已结束，不能再下单')
  const last = bars[session.cursor - 1]
  // 指定价格时夹到当根的最高/最低之间：鼠标可以点在影线外的空白处，那里没有成交价
  const tradePrice = price == null ? Number(last.close) : clampPriceToBar(last, price)

  const result =
    side === 'buy'
      ? applyBuy({
          cash: session.cash,
          units: session.units,
          avgCost: session.avgCost,
          price: tradePrice,
          // 本次指定的比例优先，否则用会话默认仓位
          positionPct: ratio == null ? session.positionPct : Number(ratio),
        })
      : applySell({
          cash: session.cash,
          units: session.units,
          avgCost: session.avgCost,
          price: tradePrice,
          qty,
          positionPct: ratio == null ? null : Number(ratio),
        })
  if (result.error) throw fail(result.error)

  // 记录本次比例：买入是现金占比，卖出是持仓占比；卖出全部记为 1
  const usedRatio = (() => {
    if (side === 'buy') return ratio == null ? session.positionPct : Number(ratio)
    if (qty != null) return null // 指定份额时比例无意义
    return ratio == null ? 1 : Number(ratio)
  })()

  const trade = repo.insertTrainingTrade({
    sessionId: session.id,
    barIndex: session.cursor - 1,
    barTs: last.ts,
    side,
    qty: result.qty,
    price: result.price,
    cash: result.cash,
    units: result.units,
    avgCost: result.avgCost,
    pnl: result.pnl ?? null,
    ratio: usedRatio,
    // 列表页的收益用收盘价算，不能用成交价（成交价可能被右键光标位置夹过）
    lastPrice: Number(last.close) || null,
  })
  const updated = repo.getTrainingSession(session.id)
  return {
    trade,
    pnl: result.pnl ?? null,
    snapshot: snapshotFor(updated, bars, updated.cursor),
    session: updated,
    cursor: updated.cursor,
    totalBars: bars.length,
    finished: updated.cursor >= bars.length,
  }
}

/** 成交记录列表 */
export async function listTrades(sessionId, { userName }) {
  const session = repo.getTrainingSession(sessionId, { userName })
  if (!session) throw fail('训练记录不存在', 404)
  return { items: repo.listTrainingTrades(session.id) }
}

/**
 * 回看详情：训练已结束或正在回看时，返回完整 bars 与成绩单。
 * 注意：这个接口会返回全部 bars，只应用于「回看」，不用于训练推进。
 */
export async function getSessionDetail(sessionId, { userName }) {
  const { session, bars } = await loadContext(sessionId, { userName })
  const trades = repo.listTrainingTrades(session.id)
  return {
    session,
    bars,
    trades,
    summary: summarizeSession({ session, bars, trades }),
    cursor: session.cursor,
    totalBars: bars.length,
    dataStart: bars[0].ts,
    dataEnd: bars[bars.length - 1].ts,
    coverage: coverageHintOf(session.timeframe),
  }
}

/**
 * 训练记录列表。每条带上收益概览，前端列表直接展示数值并按正负上色。
 * 收益只用落库的 lastPrice 算，不为每条记录重新拉行情。
 */
export function listSessions(userName) {
  return repo.listTrainingSessions(userName).map((s) => ({ ...s, performance: performanceOf(s) }))
}

export function finishSession(sessionId, { userName, title }) {
  const session = repo.getTrainingSession(sessionId, { userName })
  if (!session) throw fail('训练记录不存在', 404)
  return repo.finishTrainingSession(sessionId, { status: 'finished', title })
}

export function removeSession(sessionId, { userName }) {
  const ok = repo.deleteTrainingSession(sessionId, { userName })
  if (!ok) throw fail('训练记录不存在', 404)
  return { ok: true }
}
