/**
 * Canonical area presets for FoodWho's Compose form and filters.
 * Mirrors the backend taxonomy in worker/ai/areas.ts so users tap clean
 * chips instead of typing free-text strings (e.g. store names or room numbers).
 */

export const CAMPUS_AREA_PRESETS = [
  '管理學院',
  '科技學院',
  '人文學院',
  '教育學院',
  '圖書館',
  '學生宿舍',
  '學餐',
  '學生活動中心',
  '行政大樓',
  '體育館',
  '護理暨健康福祉學院',
  '水沙連學院',
] as const

export const OPEN_AREA_PRESETS = [
  '埔里市區',
  '暨大周邊',
  '桃米',
  '公館',
  '大安區',
  '信義區',
] as const

export function isCampusAreaPreset(val: string): boolean {
  return (CAMPUS_AREA_PRESETS as readonly string[]).includes(val)
}
