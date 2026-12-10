// Also embedded in the Harness tool output renderer by the image build.
export function toolErrorLabel(code: string): string {
  switch (code) {
    case 'APPROVAL_REJECTED': return '你已拒绝这次操作'
    case 'APPROVAL_CANCELLED': return '这次审批已取消'
    case 'APPROVAL_UNAVAILABLE': return '当前无法发起审批'
    case 'AUTO_REVIEW_DENIED': return '自动审核未通过'
    case 'TOOL_CONTEXT_UNAVAILABLE': return '当前无法使用这个工具'
    case 'UNKNOWN_TOOL': return '找不到这个工具'
    case 'NO_KEY': return '服务密钥未配置'
    case 'ABORTED':
    case 'ABORTED_BEFORE_DISPATCH': return '操作已中断'
    default: return '操作未完成'
  }
}
