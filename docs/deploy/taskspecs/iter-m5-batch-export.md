# ITER-M5 手册、A5 与批量导出优化

- 任务 ID：`iter-m5-batch-export`
- 分支：`task/iter-m5-batch-export`
- 来源：《研学实践宝迭代开发清单》M5；评估 §P1-6（A5 试点关闭、无批量导出包）
- 基准：`main` 89519d3a（2026-12-29）
- 依赖：M1（交付文件包与模板注册）；建议在 M1 之后
- 状态：待开始

## 目标

激活已有手册与 A5 能力，减少逐个对话触发与手工打包，形成按角色分类的完整交付包。

## 变更范围

- 后端：`backend/study/src/planning/{handbook.ts,handbook-files.ts,handbook-store.ts,routes.ts}`、`planning/student-a5/`、`backend/study/src/studio/{sheet.ts,press.ts,routes.ts}`。
- 渲染：`services/handbook-render`、press 容器、A5 renderer。
- 前端：`plugins/study-planning/src/client/stages/Artifacts.tsx`、`Delivery.tsx`；app59 入口。
- 不改：模板内容与合规规则（属 M0/M1）。

## 功能任务

- [ ] 为试点租户开启 A5 学生稿环境变量，并在界面提供可见入口。
- [ ] 手册生成任务状态、失败原因与重新生成按钮。
- [ ] 整包 ZIP：方案、预算、报价、手册、家长文件、点名表。
- [ ] 按“校方版 / 家长版 / 带队老师版 / 供应商版”选择导出内容。
- [ ] 导出文件名统一包含项目名、版本、日期与文件类型。
- [ ] 手册继续执行隐私拦截（价格、报价、联系人、手机号、邮箱、供应商名）。
- [ ] 批量印刷 PDF 增加页数、尺寸、字体与图片完整性检查。

## 验收行为

1. 用户无需多轮对话即可触发生成；一次操作获得按角色分类的文件包。
2. A5 试点租户可从界面直接进入并导出。
3. 手册与家长版文件不出现内部成本、报价与供应商信息。

## 验证命令

```sh
node scripts/review-scope.mjs 89519d3a
node scripts/check.mjs --changed 89519d3a
```

## 剩余事项与风险

- A5 生产未启用（租户环境变量为空），需先灰度再全量。
- 批量导出耗时与体积上升，需走 M0 的异步任务与下载中心。
- 印刷 PDF 的字体与尺寸问题需在预发环境实测。
