/**
 * 路由组 → LiteLLM routing_groups 的纯转换（2026-12-18）。
 *
 * 只做数据形状转换，不碰数据库、不发请求，方便单测。
 * LiteLLM 的 priority 路由组要求：
 *   - group_name 不能和已有 model_name / alias 重名（由 PlatformService 校验）；
 *   - models 非空、互不重复；
 *   - model_priorities 的键集合必须恰好等于 models，值为 >= 1 的整数；
 *   - 数字小的先试，相同数字的成员分摊流量。
 */

export interface RouteGroupSpec {
  name: string;
  members: Array<{ modelName: string; priority: number }>;
}

export interface LitellmRoutingGroup {
  group_name: string;
  models: string[];
  routing_strategy: "priority";
  model_priorities: Record<string, number>;
}

export function buildLitellmRoutingGroups(groups: RouteGroupSpec[]): LitellmRoutingGroup[] {
  return groups.map((group) => {
    const ordered = [...group.members].sort(
      (a, b) => a.priority - b.priority || a.modelName.localeCompare(b.modelName),
    );
    const models: string[] = [];
    const model_priorities: Record<string, number> = {};
    for (const member of ordered) {
      if (models.includes(member.modelName)) continue;
      models.push(member.modelName);
      Object.defineProperty(model_priorities, member.modelName, { value: member.priority, enumerable: true });
    }
    return {
      group_name: group.name,
      models,
      routing_strategy: "priority",
      model_priorities,
    };
  });
}
