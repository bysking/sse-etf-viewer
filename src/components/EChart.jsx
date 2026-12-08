import React, { useEffect, useRef } from 'react'
import { echarts } from '../researchChart.js'

/**
 * 通用 ECharts 容器。研究页与 AI 页用 option 全量替换；
 * 训练页需要高频追加数据并且要保住用户的缩放，所以传 autoUpdate={false}，
 * 由调用方拿到实例后自己 setOption。
 *
 * @param {object} p
 * @param {object} p.option 图表配置
 * @param {number} [p.height] 高度
 * @param {boolean} [p.autoUpdate] 是否由本组件负责 setOption，默认 true；
 *   设为 false 时本组件只在挂载时建实例，option 变化完全不碰（否则会盖掉调用方维护的缩放状态）
 */
export const EChart = React.forwardRef(function EChart({ option, height = 620, autoUpdate = true }, ref) {
  const elRef = useRef(null)
  const instRef = useRef(null)

  useEffect(() => {
    instRef.current = echarts.init(elRef.current)
    if (ref) {
      if (typeof ref === 'function') ref(instRef.current)
      else ref.current = instRef.current
    }
    const onResize = () => instRef.current?.resize()
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('resize', onResize)
      instRef.current?.dispose()
      instRef.current = null
      if (ref && typeof ref !== 'function') ref.current = null
    }
  }, [ref])

  useEffect(() => {
    if (!autoUpdate) return
    instRef.current?.setOption(option, true)
  }, [option, autoUpdate])

  return <div className="chart" style={{ height }} ref={elRef} />
})
