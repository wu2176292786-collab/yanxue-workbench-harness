/**
 * 界面把一件事交给研学 Agent：只把请求填进对话输入框，由用户确认后发送。
 * 这里绝不替用户发送，也不调用任何工具——要不要花对话额度由用户自己决定。
 */
export type AskResult = 'draft' | 'copied' | 'failed'
export type AskAgent = (text: string) => Promise<AskResult>

/** 交给 Agent 之后界面要说的话（给运营人员看，不出现技术词）。 */
export const ASK_RESULT_TEXT: Record<AskResult, string> = {
  draft: '已经新建对话并把请求填进输入框，点发送即可（会消耗一次对话额度）。Agent 填好后，回到这里就能看到结果。',
  copied: '没能直接填进对话框，请求已复制。请粘贴到对话框里发送（会消耗一次对话额度）。',
  failed: '没能填进对话框，也没复制成功。请手动告诉 Agent：要分析的导入批次编号。',
}
