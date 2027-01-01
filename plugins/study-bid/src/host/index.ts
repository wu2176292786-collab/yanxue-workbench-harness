/**
 * 研学标书 Host 插件：刻意为空。
 * 页面只读写出 /study/api/bid/*，由研学后端完成持久化与解析；Agent 工具不在 S0–S2 范围内。
 */
export const name = 'dsh-study-bid'

export function apply(): void {}
