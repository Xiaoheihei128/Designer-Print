/**
 * ui-features —— 未完善功能可见性开关
 *
 * 默认隐藏用户列出的全部入口；宿主可通过 showFeature / setHiddenFeatures 恢复。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { computed } from 'vue'
import {
  DEFAULT_HIDDEN_FEATURES,
  hideFeature,
  isFeatureVisible,
  setHiddenFeatures,
  showFeature,
  type UiFeatureKey,
} from './ui-features'

/** 2026-11-30 用户要求隐藏的入口（2026-12-03 追加：高级组件 / 标签网格 / 导出 / 云端徽标 / 返回） */
const USER_HIDDEN: UiFeatureKey[] = [
  'template-market',
  'flow-label',
  'printer-probe',
  'ai-assistant',
  'settings',
  'demo-template',
  'chart-bar',
  'chart-line',
  'chart-pie',
  'cond-block',
  'data-block',
  'page-break',
  'advanced-components',
  'label-grid',
  'export',
  'backend-badge',
  'back-button',
]

beforeEach(() => {
  setHiddenFeatures(DEFAULT_HIDDEN_FEATURES)
})

describe('默认隐藏列表', () => {
  it('用户列出的 17 个入口默认全部隐藏', () => {
    for (const key of USER_HIDDEN) {
      expect(isFeatureVisible(key), key).toBe(false)
    }
  })

  it('默认隐藏列表与用户要求一致', () => {
    expect([...DEFAULT_HIDDEN_FEATURES].sort()).toEqual([...USER_HIDDEN].sort())
  })
})

describe('恢复 / 隐藏', () => {
  it('showFeature 恢复单个入口，其余仍隐藏', () => {
    showFeature('settings')
    expect(isFeatureVisible('settings')).toBe(true)
    expect(isFeatureVisible('template-market')).toBe(false)
  })

  it('hideFeature 重新隐藏单个入口', () => {
    setHiddenFeatures([])
    expect(isFeatureVisible('ai-assistant')).toBe(true)
    hideFeature('ai-assistant')
    expect(isFeatureVisible('ai-assistant')).toBe(false)
  })

  it('setHiddenFeatures([]) = 全部显示', () => {
    setHiddenFeatures([])
    for (const key of USER_HIDDEN) {
      expect(isFeatureVisible(key), key).toBe(true)
    }
  })

  it('setHiddenFeatures 整组覆盖：只隐藏列表内的，未列出的显示', () => {
    setHiddenFeatures(['chart-bar'])
    expect(isFeatureVisible('chart-bar')).toBe(false)
    expect(isFeatureVisible('chart-line')).toBe(true)
    expect(isFeatureVisible('settings')).toBe(true)
  })

  it('重复 show/hide 幂等', () => {
    showFeature('settings')
    showFeature('settings')
    expect(isFeatureVisible('settings')).toBe(true)
    hideFeature('settings')
    hideFeature('settings')
    expect(isFeatureVisible('settings')).toBe(false)
  })
})

describe('响应式', () => {
  it('computed 读取会随开关变化自动更新（工具栏/组件库重新渲染的依据）', () => {
    const visible = computed(() => isFeatureVisible('template-market'))
    expect(visible.value).toBe(false)
    showFeature('template-market')
    expect(visible.value).toBe(true)
    hideFeature('template-market')
    expect(visible.value).toBe(false)
  })
})
