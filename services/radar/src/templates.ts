/**
 * 行业订阅模板与关键词库（Study-Radar.md §03「行业关键词知识库」）。
 * 只用于帮用户快速建规则，用户可以随意增删，不是平台强制过滤器。
 */

import { BIDDABLE_NOTICE_TYPES } from "./spec.ts";

export const KEYWORD_LIBRARY = [
  { group: "核心业务", words: ["研学旅行", "研学实践", "研学服务", "研学课程", "研学活动"] },
  { group: "关联业务", words: ["综合实践", "劳动教育", "社会实践", "校外教育", "营地教育", "国防教育"] },
  { group: "活动场景", words: ["春游", "秋游", "夏令营", "冬令营", "红色教育", "科普教育", "学生实践活动"] },
  { group: "潜在项目", words: ["基地运营", "课程开发", "教育服务", "活动组织", "文旅融合"] },
  { group: "采购主体", words: ["教育局", "中小学", "青少年活动中心", "文旅局", "教育集团"] },
  { group: "默认排除候选", words: ["道路施工", "监控设备", "办公家具", "实验器材", "厨房设备", "建筑工程"] },
] as const;

export const RULE_TEMPLATES = [
  {
    id: "core-service",
    name: "中小学研学服务",
    description: "研学旅行、研学实践和综合实践类服务采购",
    filter: {
      regions: [],
      includeAny: ["研学旅行", "研学实践", "研学服务", "综合实践", "社会实践"],
      includeAll: [],
      exclude: ["道路施工", "建筑工程", "监控设备", "办公家具"],
      excludeScope: "title",
      budgetMinCny: null,
      budgetMaxCny: null,
      includeUnknownBudget: true,
      noticeTypes: [...BIDDABLE_NOTICE_TYPES],
      minRemainingDays: 3,
      includeUnknownDeadline: true,
    },
  },
  {
    id: "labor-camp",
    name: "劳动教育与营地",
    description: "劳动教育、营地教育、夏令营冬令营",
    filter: {
      regions: [],
      includeAny: ["劳动教育", "营地教育", "夏令营", "冬令营", "实践基地"],
      includeAll: [],
      exclude: ["厨房设备", "建筑工程", "道路施工"],
      excludeScope: "title",
      budgetMinCny: null,
      budgetMaxCny: null,
      includeUnknownBudget: true,
      noticeTypes: [...BIDDABLE_NOTICE_TYPES],
      minRemainingDays: null,
      includeUnknownDeadline: true,
    },
  },
  {
    id: "base-operation",
    name: "基地运营与课程开发",
    description: "研学基地运营、课程开发、文旅融合项目",
    filter: {
      regions: [],
      includeAny: ["基地运营", "课程开发", "研学基地", "文旅融合"],
      includeAll: [],
      exclude: ["道路施工", "建筑工程", "监控设备"],
      excludeScope: "title",
      budgetMinCny: 100000,
      budgetMaxCny: null,
      includeUnknownBudget: true,
      noticeTypes: [...BIDDABLE_NOTICE_TYPES],
      minRemainingDays: null,
      includeUnknownDeadline: true,
    },
  },
] as const;
