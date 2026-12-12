// spike 桩：原仓库 getWorkBuddyPaths 依赖 Project/工作区目录，这里只保留快照目录语义
import path from "path";
export function getWorkBuddyPaths() {
  const syncDir = process.env.SPIKE_SYNC_DIR || path.join(process.cwd(), "output", "deck-snapshots");
  return { syncDir };
}
