// 图表右键菜单：纯展示组件，只负责把菜单项画在鼠标位置并回调点击。
// 命中哪根 K 线、能不能下单等逻辑都在 trainingMenu.js 里算好再传进来。
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

const MENU_WIDTH = 232
const PAD = 8

/**
 * 买卖比例组：一行标题 + 一排比例按钮。
 * 菜单项里 kind 相同（buy/sell）的连续项在这里合并成一行，避免八行平铺。
 */
function RatioRow({ items, groupTitle, tone, onSelect }) {
  const allDisabled = items.every((it) => it.disabled)
  const reason = items.find((it) => it.reason)?.reason || ''
  return (
    <div className={`chart-menu-ratio ${tone}`}>
      <div className="chart-menu-ratio-head">
        <i className="dot" />
        {groupTitle}
        {allDisabled && reason && <span className="why">{reason}</span>}
      </div>
      <div className="chart-menu-ratio-btns">
        {items.map((it) => (
          <button
            type="button"
            key={it.key}
            className="chart-menu-ratio-btn"
            disabled={it.disabled}
            title={it.disabled ? it.reason : it.hint}
            onClick={() => {
              if (it.disabled) return
              onSelect?.(it)
            }}
          >
            {it.short}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * @param {object} p
 * @param {{x:number,y:number,items:Array,title:string,subtitle:string,notice:string}|null} p.menu 菜单数据，null 表示关闭
 * @param {(item)=>void} p.onSelect 点击可用菜单项
 * @param {()=>void} p.onClose 关闭（点别处 / Esc / 滚动）
 * @param {React.RefObject<HTMLElement>} p.boundaryRef 菜单不许超出这个容器
 */
export function ChartContextMenu({ menu, onSelect, onClose, boundaryRef }) {
  const boxRef = useRef(null)
  const [pos, setPos] = useState({ left: 0, top: 0 })

  // 先按鼠标位置放置，再按容器边界回夹，避免菜单被图表右/下边缘截断
  useLayoutEffect(() => {
    if (!menu) return
    const box = boxRef.current
    const boundary = boundaryRef?.current
    const h = box?.offsetHeight || 220
    const w = box?.offsetWidth || MENU_WIDTH
    const bw = boundary?.clientWidth || w + PAD * 2
    const bh = boundary?.clientHeight || h + PAD * 2
    const left = Math.max(PAD, Math.min(menu.x + 2, bw - w - PAD))
    // 放不下就往上翻，仍放不下则贴顶
    const below = menu.y + 2
    const top = below + h > bh - PAD ? Math.max(PAD, menu.y - h - 2) : below
    setPos({ left, top })
  }, [menu, boundaryRef])

  useEffect(() => {
    if (!menu) return
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose?.()
      }
    }
    const onDown = (e) => {
      if (boxRef.current && !boxRef.current.contains(e.target)) onClose?.()
    }
    // capture 阶段拦下 Esc，避免训练页把 Esc 当成别的操作
    window.addEventListener('keydown', onKey, { capture: true })
    window.addEventListener('mousedown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true })
      window.removeEventListener('mousedown', onDown, true)
    }
  }, [menu, onClose])

  if (!menu) return null

  // 把连续的 buy/sell 项合成一组，其余项逐行渲染
  const blocks = []
  for (const it of menu.items) {
    const last = blocks[blocks.length - 1]
    if ((it.kind === 'buy' || it.kind === 'sell') && last?.kind === it.kind) {
      last.items.push(it)
    } else {
      blocks.push(
        it.kind === 'buy' || it.kind === 'sell'
          ? { kind: it.kind, items: [it] }
          : { kind: 'plain', item: it },
      )
    }
  }

  return (
    <div
      ref={boxRef}
      className="chart-menu"
      style={{ left: pos.left, top: pos.top, minWidth: MENU_WIDTH }}
      // 菜单本身也要吃掉右键，否则会在菜单上再次弹菜单
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="chart-menu-head">
        <div className="t">{menu.title}</div>
        {menu.subtitle && <div className="s">{menu.subtitle}</div>}
      </div>
      {blocks.map((b, i) =>
        b.kind === 'plain' ? (
          b.item.key.startsWith('divider') ? (
            // eslint-disable-next-line react/no-array-index-key
            <div className="chart-menu-divider" key={`${b.item.key}-${i}`} />
          ) : (
            <button
              type="button"
              key={b.item.key}
              className={`chart-menu-item ${b.item.kind} ${b.item.disabled ? 'disabled' : ''}`}
              disabled={b.item.disabled}
              title={b.item.disabled ? b.item.reason : ''}
              onClick={() => {
                if (b.item.disabled) return
                onSelect?.(b.item)
              }}
            >
              <span className="l">{b.item.label}</span>
              <span className="h">{b.item.disabled ? b.item.reason : b.item.hint}</span>
            </button>
          )
        ) : (
          <RatioRow
            key={`${b.kind}-${i}`}
            items={b.items}
            tone={b.kind}
            groupTitle={b.kind === 'buy' ? '买入（按光标价，本次现金占比）' : '卖出（按光标价，本次持仓占比）'}
            onSelect={onSelect}
          />
        ),
      )}
      {menu.notice && <div className="chart-menu-foot">{menu.notice}</div>}
    </div>
  )
}
