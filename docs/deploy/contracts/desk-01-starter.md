# DESK-01 试排、起稿与回执

D1 服务端与 D2 物料设计台已核对以下增量契约。复用项目设计台
`POST /api/projects/:id/studio/desk` 的 `{revision,command,payload}` 和既有权限校验。
单件补做与整套新增走同一流程。旧客户端仅带固定主题编号及原字段的 `createSet` 仍可用。

## previewSet

- `payload` 含 `projectId`、`expectedActorId`、`briefVersion`、`theme` 和 `rows`。
  `theme` 为基础排版 `"neutral"`、已确认方向 `"visual"`（须带 `visualVersion`）或用户指定的插画主题 `0 | 1 | 2`。
  方向仅使用已核对版本的模板、字体、色板和标识。参考图不充当底图。
- `rows` 按顺序列出 1 至 4 件新增稿。每项含 `materialId`，可带 `purpose`、`sizeIndex`、`rowId`、`quantity`、`quantityPending`。
  独立新增按用途分别处理。学生胸牌省略份数时可绑定核准人数。未核准的印量用 `quantityPending:true` 试排，界面只显示待核对，补齐后重新试排才能保存。
  关联原行时使用其印量、规格。项目 `sheetRows` 增加 `rev?`、`sizeIndex?`、`customSize?:{w,h,unit}`，未确认的助手提议、自定义或不支持的规格须另行处理。
- 返回当前项目文档及 `previewSet:{items:DeskItem[],previewId:string}`。仅试排稿可有 `quantityPending:true`，方向稿记录 `visualVersion`。
  试排稿编号不作正式关联依据。试排不改变修订、清单、任务、稿件或回执。

## createSet

- 使用同一修订与试排参数，额外传 `previewId`、本批唯一的 `requestId`（建议 UUID）。
  首次保存时服务端重算并核对预览，整批同时保存或整批失败。遇到版本、归属、素材或清单变化时保留本机选择，重读后重新试排。
- 同一操作者在同一项目用相同批次号和原参数重试，仅返回当前文档及原回执。批次号与参数不符时报冲突。
  `GET` 和命令返回的 `state.setReceipts?` 仅列本人回执，每条含 `requestId,actorId,itemIds,createdAt`。
  `itemIds` 按原顺序记录已保存的稿，后续编辑、移除和新批次不改写回执。
- 刷新恢复和手动核实使用原接口的 `GET ?recovery=1`。沿用项目访问权限和本人回执筛选，仅返回缓存方向或中性兜底，不生成方向、不重价写入。
- 发送前按账号和项目在本机保存原批次号及剩余选择。断线或刷新后重验账号、项目及权限，按原批次号查询。
  无确证时显示“保存结果待核实”，不自动重提，不清除余项，不把其他人的新稿当作回执。

## 可复现的试排字体

- 新试排件及其副本标记 `fixedFonts:true`，旧件沿用原渲染规则。基础排版使用思源黑体。选择宋体方向时，免费预览前会说明本次采用霞鹜文楷，可改选基础排版后重新预览。
- 项目响应的可选 `glyphs` 按 `sans`（思源黑体）和 `serif`（霞鹜文楷）索引当前可见文字的 SVG 轮廓。两端使用同一版式和字形，客户端不提交轮廓。试排、写入和取件均核对字形。缺字时提示调整文字或改选字体后重新预览。
