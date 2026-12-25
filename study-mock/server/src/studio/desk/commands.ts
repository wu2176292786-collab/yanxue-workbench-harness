import { createSet } from './starter.ts';
import { recordDelivery } from './bundle.ts';
import { adoptGeneration, reconcileGeneration } from './results.ts';
import { cancelBatchJob } from './batch.ts';
import { factCommands } from './factReview.ts';
import { styleBatchCommands } from './styleBatch.ts';
import { finalCommands } from './final.ts';
import { quoteCommands } from './quotes.ts';
import { proofCommands } from './proof.ts';
import { recoveryCommands } from './recovery.ts';
import { visualCommands } from './visual.ts';
import { reviewCommands } from './review.ts';
import { briefCommands } from './brief.ts';
import { itemCommands } from './items.ts';
import { HttpError } from '../../errors.ts';
import type { DeskCommands } from './types.ts';

// 只注册服务端定义的操作。校验指定字段后修改本次请求的独立快照。
export const commands: DeskCommands = {
  createSet,
  recordDelivery,
  cancelBatchJob,
  reconcileGeneration,
  adoptGeneration,
  ...styleBatchCommands,
  ...quoteCommands,
  ...proofCommands,
  ...briefCommands,
  ...visualCommands,
  ...itemCommands,
  ...recoveryCommands,
  ...reviewCommands,
  ...finalCommands,
  ...factCommands,
  setLayout({ state }, { layout }) {
    if (layout !== 'grid' && layout !== 'list') throw new HttpError(400, 'invalid_layout', '请选择列表或网格');
    state.layout = layout;
  },
};
