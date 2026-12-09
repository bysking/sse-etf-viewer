// 策略 / 回测任务的基础仓储。所有 JSON 字段在读写边界做序列化/反序列化。
import { randomUUID } from 'node:crypto'
import { getDb } from './db.js'

const now = () => new Date().toISOString()
const parse = (s, fallback = null) => {
  if (s == null) return fallback
  try {
    return JSON.parse(s)
  } catch {
    return fallback
  }
}

const mapStrategy = (row) =>
  row
    ? {
        id: row.id,
        name: row.name,
        config: parse(row.config_json, {}),
        engineVersion: row.engine_version,
        enabled: !!row.enabled,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    : null

const mapRun = (row) =>
  row
    ? {
        id: row.id,
        strategyId: row.strategy_id,
        strategyVersionId: row.strategy_version_id ?? null,
        configSnapshot: parse(row.config_snapshot, {}),
        engineVersion: row.engine_version,
        codeHash: row.code_hash ?? null,
        dataVersion: row.data_version ?? null,
        symbol: row.symbol,
        start: row.start,
        end: row.end,
        status: row.status,
        progress: row.progress,
        metrics: parse(row.metrics_json, null),
        equity: parse(row.equity_json, null),
        trades: parse(row.trades_json, null),
        error: row.error,
        createdAt: row.created_at,
        finishedAt: row.finished_at,
      }
    : null

export function createStrategy({ name, config, engineVersion = 'wyckoff-v1', enabled = true }) {
  const db = getDb()
  const id = randomUUID()
  const ts = now()
  db.prepare(
    `INSERT INTO strategies (id, name, config_json, engine_version, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, String(name), JSON.stringify(config ?? {}), engineVersion, enabled ? 1 : 0, ts, ts)
  return getStrategy(id)
}

export function getStrategy(id) {
  const row = getDb().prepare('SELECT * FROM strategies WHERE id = ?').get(id)
  return mapStrategy(row)
}

export function listStrategies() {
  return getDb()
    .prepare('SELECT * FROM strategies ORDER BY updated_at DESC')
    .all()
    .map(mapStrategy)
}

export function updateStrategy(id, patch = {}) {
  const cur = getStrategy(id)
  if (!cur) return null
  const name = patch.name != null ? String(patch.name) : cur.name
  const config = patch.config != null ? patch.config : cur.config
  const enabled = patch.enabled != null ? (patch.enabled ? 1 : 0) : cur.enabled ? 1 : 0
  getDb()
    .prepare('UPDATE strategies SET name = ?, config_json = ?, enabled = ?, updated_at = ? WHERE id = ?')
    .run(name, JSON.stringify(config), enabled, now(), id)
  return getStrategy(id)
}

export function deleteStrategy(id) {
  getDb().prepare('DELETE FROM strategy_versions WHERE strategy_id = ?').run(id)
  const r = getDb().prepare('DELETE FROM strategies WHERE id = ?').run(id)
  return r.changes > 0
}

/* ---------------------------- 策略版本 ---------------------------- */

export const VERSION_STATUSES = ['draft', 'validated', 'active', 'archived']

const mapVersion = (row) =>
  row
    ? {
        id: row.id,
        strategyId: row.strategy_id,
        version: row.version,
        kind: row.kind,
        config: parse(row.config_json, {}),
        code: row.code ?? null,
        codeHash: row.code_hash ?? null,
        manifest: parse(row.manifest_json, null),
        engineVersion: row.engine_version,
        status: row.status,
        provenance: parse(row.provenance_json, null),
        validation: parse(row.validation_json, null),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    : null

function nextVersion(strategyId) {
  const row = getDb()
    .prepare('SELECT MAX(version) AS v FROM strategy_versions WHERE strategy_id = ?')
    .get(strategyId)
  return (Number(row?.v) || 0) + 1
}

export function createStrategyVersion({
  strategyId,
  kind = 'dsl',
  config,
  code = null,
  codeHash = null,
  manifest = null,
  engineVersion = 'wyckoff-v1',
  status = 'draft',
  provenance = null,
  validation = null,
}) {
  if (!VERSION_STATUSES.includes(status)) throw new Error(`未知版本状态：${status}`)
  if (kind !== 'dsl' && kind !== 'js') throw new Error('kind 仅支持 dsl / js')
  const db = getDb()
  const id = randomUUID()
  const ts = now()
  const version = nextVersion(strategyId)
  db.prepare(
    `INSERT INTO strategy_versions
     (id, strategy_id, version, kind, config_json, code, code_hash, manifest_json,
      engine_version, status, provenance_json, validation_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    strategyId,
    version,
    kind,
    JSON.stringify(config ?? {}),
    code,
    codeHash,
    manifest == null ? null : JSON.stringify(manifest),
    engineVersion,
    status,
    provenance == null ? null : JSON.stringify(provenance),
    validation == null ? null : JSON.stringify(validation),
    ts,
    ts,
  )
  return getStrategyVersion(id)
}

export function getStrategyVersion(id) {
  return mapVersion(getDb().prepare('SELECT * FROM strategy_versions WHERE id = ?').get(id))
}

export function listStrategyVersions(strategyId) {
  return getDb()
    .prepare('SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version DESC')
    .all(strategyId)
    .map(mapVersion)
}

export function getLatestStrategyVersion(strategyId) {
  return mapVersion(
    getDb()
      .prepare('SELECT * FROM strategy_versions WHERE strategy_id = ? ORDER BY version DESC LIMIT 1')
      .get(strategyId),
  )
}

export function getActiveStrategyVersion(strategyId) {
  return mapVersion(
    getDb()
      .prepare(`SELECT * FROM strategy_versions WHERE strategy_id = ? AND status = 'active' ORDER BY version DESC LIMIT 1`)
      .get(strategyId),
  )
}

/** 版本内容不可变；只允许更新状态、校验结果和 provenance */
export function setStrategyVersionStatus(id, status, { validation = null } = {}) {
  if (!VERSION_STATUSES.includes(status)) throw new Error(`未知版本状态：${status}`)
  const cur = getStrategyVersion(id)
  if (!cur) return null
  if (status === 'active') {
    // 同一策略只能有一个 active 版本
    getDb()
      .prepare(`UPDATE strategy_versions SET status = 'archived', updated_at = ? WHERE strategy_id = ? AND status = 'active'`)
      .run(now(), cur.strategyId)
  }
  getDb()
    .prepare('UPDATE strategy_versions SET status = ?, validation_json = COALESCE(?, validation_json), updated_at = ? WHERE id = ?')
    .run(status, validation == null ? null : JSON.stringify(validation), now(), id)
  return getStrategyVersion(id)
}

export function setStrategyVersionValidation(id, validation) {
  const cur = getStrategyVersion(id)
  if (!cur) return null
  getDb()
    .prepare('UPDATE strategy_versions SET validation_json = ?, updated_at = ? WHERE id = ?')
    .run(JSON.stringify(validation ?? null), now(), id)
  return getStrategyVersion(id)
}

export function createRun({
  strategyId,
  strategyVersionId = null,
  configSnapshot,
  engineVersion,
  codeHash = null,
  dataVersion = null,
  symbol,
  start,
  end,
}) {
  const db = getDb()
  const id = randomUUID()
  db.prepare(
    `INSERT INTO backtest_runs
     (id, strategy_id, strategy_version_id, config_snapshot, engine_version, code_hash, data_version,
      symbol, start, end, status, progress, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, ?)`,
  ).run(
    id,
    strategyId,
    strategyVersionId,
    JSON.stringify(configSnapshot ?? {}),
    engineVersion,
    codeHash,
    dataVersion,
    symbol,
    start,
    end,
    now(),
  )
  return getRun(id)
}

export function listRunsByVersion(versionId) {
  return getDb()
    .prepare('SELECT * FROM backtest_runs WHERE strategy_version_id = ? ORDER BY created_at DESC')
    .all(versionId)
    .map(mapRun)
}

export function getRun(id) {
  const row = getDb().prepare('SELECT * FROM backtest_runs WHERE id = ?').get(id)
  return mapRun(row)
}

export function listRuns(strategyId) {
  return getDb()
    .prepare('SELECT * FROM backtest_runs WHERE strategy_id = ? ORDER BY created_at DESC')
    .all(strategyId)
    .map(mapRun)
}

export function setRunDataVersion(id, dataVersion) {
  getDb().prepare('UPDATE backtest_runs SET data_version = ? WHERE id = ?').run(dataVersion ?? null, id)
}

export function setRunProgress(id, status, progress) {
  getDb().prepare('UPDATE backtest_runs SET status = ?, progress = ? WHERE id = ?').run(status, progress, id)
}

export function finishRun(id, { metrics, equity, trades }) {
  getDb()
    .prepare(
      `UPDATE backtest_runs
       SET status = 'done', progress = 1, metrics_json = ?, equity_json = ?, trades_json = ?, finished_at = ?
       WHERE id = ?`,
    )
    .run(JSON.stringify(metrics ?? null), JSON.stringify(equity ?? null), JSON.stringify(trades ?? null), now(), id)
}

export function failRun(id, error) {
  getDb()
    .prepare(`UPDATE backtest_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`)
    .run(String(error ?? 'unknown error'), now(), id)
}

export function insertSignal(signal) {
  const id = signal.id || randomUUID()
  const ts = now()
  try {
    getDb()
      .prepare(
        `INSERT INTO signals
         (id, strategy_id, symbol, range_id, event_type, occurred_at, detected_at, action, price, evidence_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        signal.strategyId,
        signal.symbol,
        signal.rangeId ?? null,
        signal.eventType,
        signal.occurredAt ?? null,
        signal.detectedAt,
        signal.action,
        signal.price ?? null,
        JSON.stringify(signal.evidence ?? {}),
        signal.status ?? 'candidate',
        ts,
      )
    return { ...signal, id, createdAt: ts }
  } catch (e) {
    if (/UNIQUE|constraint/i.test(e.message)) return null
    throw e
  }
}

/* ---------------------------- AI 用量 ---------------------------- */

export function recordAiUsage({ kind, model = null, usage = null, symbol = null, ok = true, error = null }) {
  getDb()
    .prepare(
      `INSERT INTO ai_usage
       (id, kind, model, prompt_tokens, completion_tokens, total_tokens, symbol, ok, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      randomUUID(),
      kind,
      model,
      usage?.prompt_tokens ?? null,
      usage?.completion_tokens ?? null,
      usage?.total_tokens ?? (usage ? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0) : null),
      symbol,
      ok ? 1 : 0,
      error,
      now(),
    )
}

/** 汇总：总调用、失败数、token 合计与按类型/模型分组 */
export function summarizeAiUsage({ days = 30 } = {}) {
  const since = new Date(Date.now() - days * 864e5).toISOString()
  const db = getDb()
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS calls,
              SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failed,
              SUM(COALESCE(total_tokens,0)) AS tokens,
              SUM(COALESCE(prompt_tokens,0)) AS promptTokens,
              SUM(COALESCE(completion_tokens,0)) AS completionTokens
       FROM ai_usage WHERE created_at >= ?`,
    )
    .get(since)
  const byKind = db
    .prepare(
      `SELECT kind, COUNT(*) AS calls, SUM(COALESCE(total_tokens,0)) AS tokens
       FROM ai_usage WHERE created_at >= ? GROUP BY kind ORDER BY calls DESC`,
    )
    .all(since)
  const byModel = db
    .prepare(
      `SELECT model, COUNT(*) AS calls, SUM(COALESCE(total_tokens,0)) AS tokens
       FROM ai_usage WHERE created_at >= ? GROUP BY model ORDER BY calls DESC`,
    )
    .all(since)
  const recent = db
    .prepare('SELECT * FROM ai_usage ORDER BY created_at DESC LIMIT 50')
    .all()
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      model: r.model,
      promptTokens: r.prompt_tokens,
      completionTokens: r.completion_tokens,
      totalTokens: r.total_tokens,
      symbol: r.symbol,
      ok: !!r.ok,
      error: r.error,
      createdAt: r.created_at,
    }))
  return {
    days,
    totals: {
      calls: totals?.calls ?? 0,
      failed: totals?.failed ?? 0,
      tokens: totals?.tokens ?? 0,
      promptTokens: totals?.promptTokens ?? 0,
      completionTokens: totals?.completionTokens ?? 0,
    },
    byKind,
    byModel,
    recent,
  }
}

/* ---------------------------- 策略运行状态 ---------------------------- */

export function getStrategyState(strategyId) {
  const row = getDb().prepare('SELECT * FROM strategy_state WHERE strategy_id = ?').get(strategyId)
  if (!row) return null
  const parsed = parse(row.state_json, {})
  return {
    strategyId: row.strategy_id,
    symbol: row.symbol,
    lastBar: row.last_bar,
    lastPhase: row.last_phase,
    lastConfidence: row.last_confidence,
    lastAction: row.last_action,
    lastEventKey: row.last_event_key,
    updatedAt: row.updated_at,
    // 扩展字段（持仓、账本状态）存在 state_json 里，避免频繁改表
    ...parsed,
  }
}

export function setStrategyState(strategyId, patch = {}) {
  const cur = getStrategyState(strategyId) || {}
  const next = { ...cur, ...patch }
  const db = getDb()
  const ts = now()
  db.prepare(
    `INSERT INTO strategy_state
     (strategy_id, symbol, last_bar, last_phase, last_confidence, last_action, last_event_key, state_json, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(strategy_id) DO UPDATE SET
       symbol = excluded.symbol,
       last_bar = excluded.last_bar,
       last_phase = excluded.last_phase,
       last_confidence = excluded.last_confidence,
       last_action = excluded.last_action,
       last_event_key = excluded.last_event_key,
       state_json = excluded.state_json,
       updated_at = excluded.updated_at`,
  ).run(
    strategyId,
    next.symbol ?? '',
    next.lastBar ?? null,
    next.lastPhase ?? null,
    next.lastConfidence ?? null,
    next.lastAction ?? null,
    next.lastEventKey ?? null,
    JSON.stringify({ holding: next.holding ?? false, ...(next.extra ?? {}) }),
    ts,
  )
  return getStrategyState(strategyId)
}

/* ---------------------------- 分红 / 除息 ---------------------------- */

const mapDividend = (row) =>
  row
    ? {
        id: row.id,
        code: row.code,
        exDate: row.ex_date,
        amount: row.amount,
        dropPct: row.drop_pct,
        source: row.source,
        confirmed: !!row.confirmed,
        note: row.note,
        createdAt: row.created_at,
      }
    : null

export function listDividends(code, { onlyConfirmed = false } = {}) {
  const sql = onlyConfirmed
    ? 'SELECT * FROM dividend_events WHERE code = ? AND confirmed = 1 ORDER BY ex_date'
    : 'SELECT * FROM dividend_events WHERE code = ? ORDER BY ex_date'
  return getDb()
    .prepare(sql)
    .all(code)
    .map(mapDividend)
}

/** 人工确认/取消确认（confirmed=1 才参与复权） */
export function setDividendConfirmed(id, confirmed = true) {
  const r = getDb()
    .prepare('UPDATE dividend_events SET confirmed = ?, source = ? WHERE id = ?')
    .run(confirmed ? 1 : 0, 'manual', id)
  return r.changes > 0
}

/** 写入自动识别的除息事件；已人工确认的记录不被覆盖 */
export function upsertDividends(code, items = [], { source = 'auto' } = {}) {
  const db = getDb()
  let added = 0
  for (const it of items) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(it.date || '')) continue
    const existing = db.prepare('SELECT id, confirmed FROM dividend_events WHERE code = ? AND ex_date = ?').get(code, it.date)
    if (existing) {
      if (existing.confirmed) continue
      db.prepare('UPDATE dividend_events SET amount = ?, drop_pct = ?, source = ? WHERE id = ?').run(
        Number(it.amount) || 0,
        Number(it.dropPct) || 0,
        source,
        existing.id,
      )
      continue
    }
    db.prepare(
      `INSERT INTO dividend_events (id, code, ex_date, amount, drop_pct, source, confirmed, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, NULL, ?)`,
    ).run(randomUUID(), code, it.date, Number(it.amount) || 0, Number(it.dropPct) || 0, source, now())
    added++
  }
  return added
}

export function deleteDividend(id) {
  return getDb().prepare('DELETE FROM dividend_events WHERE id = ?').run(id).changes > 0
}

export function getSetting(key, fallback = null) {
  const row = getDb().prepare('SELECT value_json FROM settings WHERE key = ?').get(key)
  if (!row) return fallback
  try {
    return JSON.parse(row.value_json)
  } catch {
    return fallback
  }
}

export function setSetting(key, value) {
  const ts = now()
  getDb()
    .prepare(
      `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(value ?? null), ts)
  return value
}

export const SIGNAL_STATUSES = ['candidate', 'confirmed', 'ignored', 'expired']

export function getSignal(id) {
  const r = getDb().prepare('SELECT * FROM signals WHERE id = ?').get(id)
  if (!r) return null
  return {
    id: r.id,
    strategyId: r.strategy_id,
    symbol: r.symbol,
    rangeId: r.range_id,
    eventType: r.event_type,
    occurredAt: r.occurred_at,
    detectedAt: r.detected_at,
    action: r.action,
    price: r.price,
    evidence: parse(r.evidence_json, {}),
    status: r.status,
    createdAt: r.created_at,
  }
}

/** 人工确认/忽略信号；只有 candidate 能改，避免重复确认 */
export function setSignalStatus(id, status) {
  if (!SIGNAL_STATUSES.includes(status)) throw new Error(`未知信号状态：${status}`)
  const cur = getSignal(id)
  if (!cur) return null
  if (cur.status !== 'candidate') return { ...cur, unchanged: true }
  getDb().prepare('UPDATE signals SET status = ? WHERE id = ?').run(status, id)
  return getSignal(id)
}

export function listSignals(strategyId, limit = 100) {
  const rows = getDb()
    .prepare('SELECT * FROM signals WHERE strategy_id = ? ORDER BY detected_at DESC LIMIT ?')
    .all(strategyId, limit)
  return rows.map((r) => ({
    id: r.id,
    strategyId: r.strategy_id,
    symbol: r.symbol,
    rangeId: r.range_id,
    eventType: r.event_type,
    occurredAt: r.occurred_at,
    detectedAt: r.detected_at,
    action: r.action,
    price: r.price,
    evidence: parse(r.evidence_json, {}),
    status: r.status,
    createdAt: r.created_at,
  }))
}

/* ---------------------------- 人工模拟训练 ---------------------------- */

export const TRAINING_TIMEFRAMES = ['1w', '1d', '60m', '30m', '15m', '5m']
export const TRAINING_STATUSES = ['active', 'finished']

const mapTrainingSession = (row) =>
  row
    ? {
        id: row.id,
        userName: row.user_name,
        symbol: row.symbol,
        symbolName: row.symbol_name,
        timeframe: row.timeframe,
        startDate: row.start_date,
        actualStart: row.actual_start,
        initialCash: row.initial_cash,
        positionPct: row.position_pct,
        cursor: row.cursor,
        cash: row.cash,
        units: row.units,
        avgCost: row.avg_cost,
        // 最后一根已推进 bar 的收盘价；旧的记录没有这个值（null），前端显示「-」
        lastPrice: row.last_price ?? null,
        title: row.title,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }
    : null

const mapTrainingTrade = (row) =>
  row
    ? {
        id: row.id,
        sessionId: row.session_id,
        seq: row.seq,
        barIndex: row.bar_index,
        barTs: row.bar_ts,
        side: row.side,
        qty: row.qty,
        price: row.price,
        cashAfter: row.cash_after,
        unitsAfter: row.units_after,
        avgCostAfter: row.avg_cost_after,
        note: row.note,
        createdAt: row.created_at,
        pnl: row.pnl ?? null,
        ratio: row.ratio ?? null,
      }
    : null

/** 规范化用户名：去空白、限长；空字符串直接拒绝（用于隔离数据） */
export function normalizeUserName(value) {
  const name = String(value ?? '').trim().slice(0, 40)
  if (!name) throw new Error('用户名不能为空')
  return name
}

export function createTrainingSession({
  userName,
  symbol,
  symbolName = null,
  timeframe,
  startDate,
  actualStart,
  initialCash,
  positionPct,
  cursor = 0,
  lastPrice = null,
  title = null,
}) {
  if (!TRAINING_TIMEFRAMES.includes(timeframe)) throw new Error(`不支持的周期：${timeframe}`)
  const user = normalizeUserName(userName)
  const db = getDb()
  const id = randomUUID()
  const ts = now()
  db.prepare(
    `INSERT INTO training_sessions
     (id, user_name, symbol, symbol_name, timeframe, start_date, actual_start, initial_cash,
      position_pct, cursor, cash, units, avg_cost, last_price, title, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, 'active', ?, ?)`,
  ).run(
    id,
    user,
    String(symbol),
    symbolName,
    timeframe,
    startDate,
    actualStart,
    Number(initialCash),
    Number(positionPct),
    Math.max(0, Math.trunc(cursor)),
    Number(initialCash),
    lastPrice == null ? null : Number(lastPrice),
    title,
    ts,
    ts,
  )
  return getTrainingSession(id)
}

export function getTrainingSession(id, { userName = null } = {}) {
  const row = getDb().prepare('SELECT * FROM training_sessions WHERE id = ?').get(id)
  if (!row) return null
  // 指定用户名时做归属校验，避免看到别人的记录
  if (userName != null && row.user_name !== normalizeUserName(userName)) return null
  return mapTrainingSession(row)
}

export function listTrainingSessions(userName, { limit = 100 } = {}) {
  const user = normalizeUserName(userName)
  return getDb()
    .prepare('SELECT * FROM training_sessions WHERE user_name = ? ORDER BY created_at DESC LIMIT ?')
    .all(user, limit)
    .map(mapTrainingSession)
}

/** 推进游标；lastPrice 是新的最后一根 bar 的收盘价，供列表页算收益 */
export function advanceTrainingCursor(id, cursor, { lastPrice = null } = {}) {
  const cur = getTrainingSession(id)
  if (!cur) return null
  const price = lastPrice == null ? null : Number(lastPrice)
  if (price == null) {
    getDb()
      .prepare('UPDATE training_sessions SET cursor = ?, updated_at = ? WHERE id = ?')
      .run(Math.max(0, Math.trunc(cursor)), now(), id)
  } else {
    getDb()
      .prepare('UPDATE training_sessions SET cursor = ?, last_price = ?, updated_at = ? WHERE id = ?')
      .run(Math.max(0, Math.trunc(cursor)), price, now(), id)
  }
  return getTrainingSession(id)
}

/** 写入一笔成交并同步账户状态（同一事务语义：先校验再写） */
export function insertTrainingTrade({
  sessionId,
  barIndex,
  barTs,
  side,
  qty,
  price,
  cash,
  units,
  avgCost,
  pnl = null,
  ratio = null,
  note = null,
  lastPrice = null,
}) {
  const db = getDb()
  const session = getTrainingSession(sessionId)
  if (!session) throw new Error('训练会话不存在')
  const seq =
    (Number(
      db.prepare('SELECT MAX(seq) AS m FROM training_trades WHERE session_id = ?').get(sessionId)?.m,
    ) || 0) + 1
  const id = randomUUID()
  const ts = now()
  db.prepare(
    `INSERT INTO training_trades
     (id, session_id, seq, bar_index, bar_ts, side, qty, price, cash_after, units_after, avg_cost_after, pnl, ratio, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, sessionId, seq, barIndex, barTs, side, qty, price, cash, units, avgCost, pnl, ratio, note, ts)
  // 同步账户；顺手记下当根收盘价，列表页靠它算收益（成交价可能被光标位置夹过，不能用它）
  const lp = lastPrice == null ? null : Number(lastPrice)
  if (lp == null) {
    db.prepare(
      'UPDATE training_sessions SET cash = ?, units = ?, avg_cost = ?, updated_at = ? WHERE id = ?',
    ).run(cash, units, avgCost, ts, sessionId)
  } else {
    db.prepare(
      'UPDATE training_sessions SET cash = ?, units = ?, avg_cost = ?, last_price = ?, updated_at = ? WHERE id = ?',
    ).run(cash, units, avgCost, lp, ts, sessionId)
  }
  return mapTrainingTrade(db.prepare('SELECT * FROM training_trades WHERE id = ?').get(id))
}

export function listTrainingTrades(sessionId) {
  return getDb()
    .prepare('SELECT * FROM training_trades WHERE session_id = ? ORDER BY seq')
    .all(sessionId)
    .map(mapTrainingTrade)
}

export function finishTrainingSession(id, { status = 'finished', title = undefined } = {}) {
  if (!TRAINING_STATUSES.includes(status)) throw new Error(`未知训练状态：${status}`)
  const cur = getTrainingSession(id)
  if (!cur) return null
  getDb()
    .prepare('UPDATE training_sessions SET status = ?, title = ?, updated_at = ? WHERE id = ?')
    .run(status, title === undefined ? cur.title : title, now(), id)
  return getTrainingSession(id)
}

export function deleteTrainingSession(id, { userName = null } = {}) {
  const cur = getTrainingSession(id, { userName })
  if (!cur) return false
  const db = getDb()
  db.prepare('DELETE FROM training_trades WHERE session_id = ?').run(id)
  return db.prepare('DELETE FROM training_sessions WHERE id = ?').run(id).changes > 0
}
