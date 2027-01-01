/**
 * 标书域错误：错误码闭集（docs/bid/DESIGN.md §5）+ 可附带的顶层响应字段。
 * 全局错误处理器把 payload 展开进 {error, message, ...payload}。
 */
import { HttpError } from '../errors.ts';

export class BidHttpError extends HttpError {
  payload: Record<string, unknown>;

  constructor(status: number, code: string, message: string, payload: Record<string, unknown> = {}) {
    super(status, code, message);
    this.name = 'BidHttpError';
    this.payload = payload;
  }
}

export const BID_ERROR_CODES = [
  'auth_required',
  'forbidden',
  'invalid_body',
  'invalid_field',
  'missing_expected_revision',
  'missing_file',
  'invalid_multipart',
  'bid_project_not_found',
  'bid_file_not_found',
  'bid_task_not_found',
  'bid_analysis_item_not_found',
  'bid_project_conflict',
  'bid_project_archived',
  'bid_parse_not_ready',
  'bid_parse_in_progress',
  'bid_analysis_missing',
  'bid_analysis_conflict',
  'bid_analysis_incomplete',
  'bid_draft_not_found',
  'bid_file_too_large',
  'bid_file_invalid',
  'bid_parse_failed',
  'bid_needs_ocr',
  'bid_generation_failed',
  'bid_task_cancelled',
  'bid_llm_not_configured',
  'bid_store_unavailable',
] as const;
