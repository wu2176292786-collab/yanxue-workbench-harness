/**
 * 邀请码生成 CLI（TASK-3.2；TASK-3.5 管理页之前的过渡工具）。
 *
 *   npm run invite -- --note "张三 研学A机构" --uses 1 --days 7
 *   npm run invite -- --count 5
 *
 * 完整邀请码只在这里打印一次；数据库只存摘要与末 4 位。
 * 不要把输出贴进群聊/日志/工单；逐个私发给受邀人。
 */

import { loadConfig } from "../config.ts";
import { createPool } from "../db.ts";
import { writeAudit } from "../audit.ts";
import { createInvite } from "../auth/invites.ts";

interface Args {
  note: string | null;
  uses: number;
  days: number | null;
  count: number;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { note: null, uses: 1, days: null, count: 1 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`${arg} 缺少值`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "--note":
        args.note = next();
        break;
      case "--uses":
        args.uses = Number(next());
        break;
      case "--days":
        args.days = Number(next());
        break;
      case "--count":
        args.count = Number(next());
        break;
      case "--help":
      case "-h":
        console.log("用法：npm run invite -- [--note 文本] [--uses 1] [--days 7] [--count 1]");
        process.exit(0);
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  if (!Number.isInteger(args.uses) || args.uses < 1) throw new Error("--uses 必须是正整数");
  if (!Number.isInteger(args.count) || args.count < 1 || args.count > 100) {
    throw new Error("--count 必须在 1–100 之间");
  }
  if (args.days !== null && (!Number.isFinite(args.days) || args.days <= 0)) {
    throw new Error("--days 必须是正数");
  }
  return args;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig();
  const pool = createPool(config);
  try {
    const expiresAt = args.days === null ? null : new Date(Date.now() + args.days * 86_400_000);
    for (let index = 0; index < args.count; index += 1) {
      const invite = await createInvite(pool, {
        note: args.note,
        maxUses: args.uses,
        expiresAt,
      });
      await writeAudit(pool, {
        action: "invite.created",
        targetType: "invite",
        targetId: invite.id,
        metadata: { maxUses: invite.maxUses, expiresAt: invite.expiresAt?.toISOString() ?? null },
      });
      const expiry = invite.expiresAt ? ` 到期：${invite.expiresAt.toISOString()}` : " 不过期";
      console.log(`${invite.code}  可用 ${invite.maxUses} 次${expiry}  末四位 ${invite.codeHint}`);
    }
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`生成邀请码失败：${message}`);
  process.exitCode = 1;
});
