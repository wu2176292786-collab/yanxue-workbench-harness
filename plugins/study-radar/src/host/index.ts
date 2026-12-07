/**
 * 商机雷达 Host 插件：刻意为空。
 *
 * 定时监测、数据源调用和通知都在平台 Spawner 后台运行（Study-Radar.md §04：不放进用户
 * Harness 实例，也不放进模型循环）。实例没有外网和控制面凭据，浏览器经同源
 * `/__yx/radar/*` 平台桥读写，身份由平台会话决定。
 */
export const name = 'dsh-study-radar'

export function apply(): void {}
