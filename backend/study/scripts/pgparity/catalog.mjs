/**
 * 路由清单（受评审交付物，工作包 2-1）。
 *
 * EXP-10 合入后共 204 处注册。172 处字面量和 32 处动态拼装
 * 展开为 172 + 40 = 212 条路由。
 * 每条标注：method、路径模板、文件、认证类别、响应类型、覆盖状态。
 * 覆盖状态取值：
 *   probed          —— 有 service 级对拍探针（catalog-probe 校验探针真实存在）
 *   probed-error    —— 对拍覆盖错误形态（鉴权失败/404/无效输入），不覆盖成功路径
 *   write           —— 写路由：基线构造或探针涉及过它，但对拍不比较其响应语义
 *                      （写语义验收在业务测试；这里只在「写后重读」里覆盖其效果）
 *   out-of-scope    —— 不覆盖；reason 必须给出理由
 *   mode-dependent  —— 对拍 boot 配置下路由不注册（A5 试点/press 制版），两侧同样缺席
 *
 * 认证类别（auth）：
 *   public    —— tenantPublicPath：健康/物料目录/认证端点/公共文件
 *   tenant    —— 租户 JWT 作用域（t sub 隔离）
 *   legacy    —— legacy 会话用户作用域（optional 模式下）
 *   mixed     —— 两种身份都可达（optional 模式业务面）
 *   agent     —— 行为随 actor(agent/user) 变化（浏览器证明）
 *   internal  —— 内部证明路由（browser-proof/deck）
 *
 * 响应类型（response）：json / binary / export / csv / redirect-or-binary
 */

const courseStateReason = '草稿、锁与回执依赖独立用户身份、批次及手改历史，当前 PG 对拍样本没有这些状态。权限与并发另见 planning.test.mjs，尚未做逐接口双库对拍。';

/** 字面量注册清单（172 条）。按文件分组排序，probe 字段是探针 id 或 null。 */
const deskScope = '独立桌面库按租户授权，使用 desk-tenants.test.mjs 验证。未做双库对拍。';
export const LITERAL_ROUTES = [
  { file: 'studio/desk/routes.ts', method: 'GET', path: '/api/studio/desk', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: deskScope },
  { file: 'studio/desk/routes.ts', method: 'GET', path: '/api/studio/desk/projects', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/press.ts', method: 'GET', path: '/api/studio/press/pending', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: '离线制版队列在专用 SQLite 中，另测待处理任务。' },
  { file: 'planning/course-drafts.ts', method: 'GET', path: '/api/workspace/draft-reminders', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/course-check/:batch', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/course-drafts/save', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/course-drafts/suggestions', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/course-lock', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  // ─────────── app.ts（28 条）───────────
  { file: 'app.ts', method: 'GET', path: '/api/health', auth: 'public', response: 'json', coverage: 'probed', probe: 'health', note: 'drivers.authStore 两侧分别断言 memory/postgres，不是忽略' },
  { file: 'app.ts', method: 'GET', path: '/api/materials', auth: 'public', response: 'json', coverage: 'probed', probe: 'materials' },
  { file: 'app.ts', method: 'GET', path: '/api/image-capabilities', auth: 'public', response: 'json', coverage: 'probed', probe: 'image-capabilities' },
  { file: 'app.ts', method: 'POST', path: '/api/auth/send-code', auth: 'public', response: 'json', coverage: 'write', note: 'auth 生命周期验收覆盖（验证码不落任何读面）；devCode 随机——形状相同、值不可比' },
  { file: 'app.ts', method: 'POST', path: '/api/auth/login', auth: 'public', response: 'json', coverage: 'write', note: '登录响应含 personalWorkspace.backfilled 计数——内存侧在快照时点真实回填、PG 侧登录时数据已在库无需回填，该字段按构造不同，如实记录不比较；token/session 在 auth 生命周期验收覆盖' },
  { file: 'app.ts', method: 'POST', path: '/api/auth/logout', auth: 'public', response: 'json', coverage: 'write', note: 'auth 生命周期验收覆盖（logout 后 401 两侧一致）' },
  { file: 'app.ts', method: 'GET', path: '/api/auth/me', auth: 'mixed', response: 'json', coverage: 'probed', probe: 'auth-me' },
  { file: 'app.ts', method: 'POST', path: '/api/auth/wechat-login', auth: 'public', response: 'json', coverage: 'probed-error', probe: 'wechat-login-unconfigured', note: 'WECHAT 未配置时如实 503，两侧同形态' },
  { file: 'app.ts', method: 'POST', path: '/api/uploads', auth: 'mixed', response: 'json', coverage: 'write', note: '上传：二进制存储驱动语义，不在 PG 切换范围（文件二进制不落 PG）' },
  { file: 'app.ts', method: 'GET', path: '/api/plans/parse-status', auth: 'mixed', response: 'json', coverage: 'out-of-scope', reason: '仅读取文本解析配置是否可用，不涉及存储' },
  { file: 'app.ts', method: 'POST', path: '/api/plans/parse', auth: 'mixed', response: 'json', coverage: 'write', note: 'LLM 调用端点：不配真实 LLM，不属于存储语义' },
  { file: 'app.ts', method: 'POST', path: '/api/projects', auth: 'mixed', response: 'json', coverage: 'write', note: '基线构造覆盖其写效果；响应含服务端时间戳，写后重读覆盖' },
  { file: 'app.ts', method: 'GET', path: '/api/projects', auth: 'mixed', response: 'json', coverage: 'probed', probe: 'projects-list' },
  { file: 'app.ts', method: 'GET', path: '/api/projects/:id', auth: 'mixed', response: 'json', coverage: 'probed', probe: 'project-detail' },
  { file: 'app.ts', method: 'PATCH', path: '/api/projects/:id', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（projects-list/project-detail 探针覆盖项目快照读面）' },
  { file: 'app.ts', method: 'DELETE', path: '/api/projects/:id', auth: 'mixed', response: 'json', coverage: 'write', reason: '删除语义：删除成功的判据是后续读面变化（projects-list 探针）；删除响应无可比的稳定内容。负控变异组（行删除）专测该方向' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/archive', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（projects-list/project-detail 探针覆盖项目快照读面）' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/unarchive', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（projects-list/project-detail 探针覆盖项目快照读面）' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/adopt', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（projects-list/project-detail 探针覆盖项目快照读面）' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/duplicate', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（projects-list/project-detail 探针覆盖项目快照读面）' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/materials', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（studio-sheet 探针覆盖物料清单读面；complete 归档写资产由 assets 读面覆盖）' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/materials/suggest', auth: 'mixed', response: 'json', coverage: 'write', note: 'LLM 建议端点，不配真实 LLM' },
  { file: 'app.ts', method: 'PATCH', path: '/api/projects/:id/materials/:materialRowId', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（studio-sheet 探针覆盖物料清单读面；complete 归档写资产由 assets 读面覆盖）' },
  { file: 'app.ts', method: 'DELETE', path: '/api/projects/:id/materials/:materialRowId', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（studio-sheet 探针覆盖物料清单读面；complete 归档写资产由 assets 读面覆盖）' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/materials/:materialRowId/review', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（studio-sheet 探针覆盖物料清单读面；complete 归档写资产由 assets 读面覆盖）' },
  { file: 'app.ts', method: 'POST', path: '/api/projects/:id/materials/:materialRowId/complete', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（studio-sheet 探针覆盖物料清单读面；complete 归档写资产由 assets 读面覆盖）' },
  { file: 'app.ts', method: 'GET', path: '/api/workspace/overview', auth: 'legacy', response: 'json', coverage: 'probed', probe: 'workspace-overview' },
  { file: 'app.ts', method: 'GET', path: '/api/files/*', auth: 'mixed', response: 'redirect-or-binary', coverage: 'probed', probe: 'files-binary-tenant', note: '本地存储驱动下是二进制直出；etag 派生自 mtime，快照复制保时间戳' },
  { file: 'app.ts', method: 'POST', path: '/api/browser-proof/deck', auth: 'internal', response: 'json', coverage: 'probed-error', probe: 'browser-proof-deck-no-proof', note: '无证明一律 403，两侧同形态；证明铸造依赖 spawner 签名链，不属于存储语义' },

  // ─────────── assets/routes.ts（10 条）───────────
  { file: 'assets/routes.ts', method: 'POST', path: '/api/assets/upload', auth: 'mixed', response: 'json', coverage: 'write', reason: '二进制上传：文件字节落二进制存储驱动（不落业务 PG），写效果由 assets-list/asset-detail 探针覆盖；写响应 id/时间戳不比' },
  { file: 'assets/routes.ts', method: 'GET', path: '/api/assets', auth: 'mixed', response: 'json', coverage: 'probed', probe: 'assets-list' },
  { file: 'assets/routes.ts', method: 'POST', path: '/api/assets/folders', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（assets-folders 探针覆盖目录读面）' },
  { file: 'assets/routes.ts', method: 'GET', path: '/api/assets/folders', auth: 'mixed', response: 'json', coverage: 'probed', probe: 'assets-folders' },
  { file: 'assets/routes.ts', method: 'PATCH', path: '/api/assets/folders/:id', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（assets-folders 探针覆盖目录读面）' },
  { file: 'assets/routes.ts', method: 'DELETE', path: '/api/assets/folders/:id', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（assets-folders 探针覆盖目录读面）' },
  { file: 'assets/routes.ts', method: 'PATCH', path: '/api/assets/:id', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（assets-list/asset-detail 探针覆盖资产读面）' },
  { file: 'assets/routes.ts', method: 'DELETE', path: '/api/assets/:id', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（assets-list/asset-detail 探针覆盖资产读面）' },
  { file: 'assets/routes.ts', method: 'GET', path: '/api/assets/:id/print-source', auth: 'mixed', response: 'json', coverage: 'probed-error', probe: 'print-source-missing', note: '无印刷源时 404 两侧一致；印刷源文件属于二进制存储' },
  // POST /:id/trash 与 /:id/restore 由 for-of 循环动态生成（assets/routes.ts:402）——
  // 见 DYNAMIC_ROUTES；POST /:id/share 是字面量在下行。
  { file: 'assets/routes.ts', method: 'POST', path: '/api/assets/:id/share', auth: 'legacy', response: 'json', coverage: 'write', note: '团队库共享——legacy 体系专属（租户实例 401）' },

  // ─────────── workspaces/routes.ts（11 条）───────────
  { file: 'workspaces/routes.ts', method: 'GET', path: '/api/workspaces', auth: 'legacy', response: 'json', coverage: 'probed', probe: 'workspaces-list' },
  { file: 'workspaces/routes.ts', method: 'POST', path: '/api/workspaces', auth: 'legacy', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（workspaces-list/workspace-detail 探针覆盖）' },
  { file: 'workspaces/routes.ts', method: 'GET', path: '/api/workspaces/invites', auth: 'legacy', response: 'json', coverage: 'probed', probe: 'workspace-invites' },
  { file: 'workspaces/routes.ts', method: 'POST', path: '/api/workspaces/invites/:token/accept', auth: 'legacy', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（邀请/成员状态由 workspace-invites/workspace-members 探针覆盖）' },
  { file: 'workspaces/routes.ts', method: 'GET', path: '/api/workspaces/:id', auth: 'legacy', response: 'json', coverage: 'probed', probe: 'workspace-detail' },
  { file: 'workspaces/routes.ts', method: 'PATCH', path: '/api/workspaces/:id', auth: 'legacy', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（workspaces-list/workspace-detail 探针覆盖）' },
  { file: 'workspaces/routes.ts', method: 'DELETE', path: '/api/workspaces/:id', auth: 'legacy', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（workspaces-list/workspace-detail 探针覆盖）' },
  { file: 'workspaces/routes.ts', method: 'GET', path: '/api/workspaces/:id/members', auth: 'legacy', response: 'json', coverage: 'probed', probe: 'workspace-members', note: 'maskPhone 富化依赖 auth 用户存在——这是播种语义的关键用例' },
  { file: 'workspaces/routes.ts', method: 'PATCH', path: '/api/workspaces/:id/members/:userId', auth: 'legacy', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（成员读面由 workspace-members 探针覆盖——含 maskPhone 富化方向）' },
  { file: 'workspaces/routes.ts', method: 'DELETE', path: '/api/workspaces/:id/members/:userId', auth: 'legacy', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（成员读面由 workspace-members 探针覆盖——含 maskPhone 富化方向）' },
  { file: 'workspaces/routes.ts', method: 'POST', path: '/api/workspaces/:id/invites', auth: 'legacy', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（邀请/成员状态由 workspace-invites/workspace-members 探针覆盖）' },

  // ─────────── templates/routes.ts（5 条）───────────
  { file: 'templates/routes.ts', method: 'GET', path: '/api/templates', auth: 'mixed', response: 'json', coverage: 'probed', probe: 'templates-list' },
  { file: 'templates/routes.ts', method: 'POST', path: '/api/templates', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（templates-list/template-detail 探针覆盖）' },
  { file: 'templates/routes.ts', method: 'GET', path: '/api/templates/:id', auth: 'mixed', response: 'json', coverage: 'probed', probe: 'template-detail' },
  { file: 'templates/routes.ts', method: 'DELETE', path: '/api/templates/:id', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（templates-list/template-detail 探针覆盖）' },
  { file: 'templates/routes.ts', method: 'POST', path: '/api/templates/:id/fill', auth: 'mixed', response: 'json', coverage: 'write', note: '提示词填充是计算语义不是存储语义；fill 结果不回写 store' },

  // ─────────── templates/refs.ts（2 条）───────────
  { file: 'templates/refs.ts', method: 'GET', path: '/api/template-refs/manifest', auth: 'public', response: 'json', coverage: 'probed', probe: 'template-refs-manifest' },
  { file: 'templates/refs.ts', method: 'GET', path: '/api/template-refs/*', auth: 'public', response: 'binary', coverage: 'probed-error', probe: 'template-refs-missing', note: '平台模板参考图目录在 harness 不铺真实图片（44 张平台资产不属于对拍数据面）；缺失 404 两侧一致，二进制等价在 /api/files/* 覆盖' },

  // ─────────── telemetry/index.ts（2 条）───────────
  { file: 'telemetry/index.ts', method: 'POST', path: '/api/telemetry/ui', auth: 'mixed', response: 'json', coverage: 'write', note: '遥测无论哪种模式都写 JSONL（任务卡裁决）——本就对拍范围外；YX_TELEMETRY=off 时接收但不落盘' },
  { file: 'telemetry/index.ts', method: 'GET', path: '/api/telemetry/summary', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'telemetry-summary', note: 'YX_TELEMETRY=off 两侧同为空汇总——形态可比' },

  // ─────────── context/routes.ts（36 条）───────────
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/categories', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-categories' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/suppliers', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-suppliers', note: 'agent 脱敏（电话/地址隐去）与 user 完整两种 actor 各一组探针' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/suppliers', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（播种即走该写路径；context-suppliers/context-supplier-detail 双 actor 探针覆盖读面）' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/suppliers/batch-delete', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（批量删除的判据是列表读面变化：context-suppliers 探针）' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/suppliers/:id', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-supplier-detail' },
  { file: 'context/routes.ts', method: 'PATCH', path: '/api/context/suppliers/:id', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（播种即走该写路径；context-suppliers/context-supplier-detail 双 actor 探针覆盖读面）' },
  { file: 'context/routes.ts', method: 'DELETE', path: '/api/context/suppliers/:id', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（播种即走该写路径；context-suppliers/context-supplier-detail 双 actor 探针覆盖读面）' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/suppliers/:id/services', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（服务/报价读面由 context-supplier-detail（服务+报价内嵌）与 context-categories 探针覆盖）' },
  { file: 'context/routes.ts', method: 'PATCH', path: '/api/context/services/:serviceId', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（服务/报价读面由 context-supplier-detail（服务+报价内嵌）与 context-categories 探针覆盖）' },
  { file: 'context/routes.ts', method: 'DELETE', path: '/api/context/services/:serviceId', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（服务/报价读面由 context-supplier-detail（服务+报价内嵌）与 context-categories 探针覆盖）' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/services/:serviceId/quotes', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（报价版本/确认状态由 context-supplier-detail 内嵌读面与 context-quote-impact 覆盖；负控金额篡改变异组专测该链）' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/quotes/:quoteId/revisions', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（报价版本/确认状态由 context-supplier-detail 内嵌读面与 context-quote-impact 覆盖；负控金额篡改变异组专测该链）' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/quotes/:quoteId/confirm', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（报价版本/确认状态由 context-supplier-detail 内嵌读面与 context-quote-impact 覆盖；负控金额篡改变异组专测该链）' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/quotes/:quoteId/impact', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-quote-impact', note: 'fixture 引用快照形状不全时如实 500——两侧同形态也算对拍成立（见 probes 注释）；有效形状由写后重读组覆盖' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/match', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-match' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/imports', auth: 'tenant', response: 'json', coverage: 'write', reason: 'multipart 上传 + 批次状态机入口：写效果由 context-imports/context-import-detail 探针覆盖；导入提交流程的业务验收在 context 测试' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/imports', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-imports' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/imports/template', auth: 'tenant', response: 'binary', coverage: 'probed', probe: 'context-import-template', note: '导入模板 xlsx——生成物含时间元数据时按 export 类归一化规则处理' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/imports/:batchId', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-import-detail' },
  { file: 'context/routes.ts', method: 'DELETE', path: '/api/context/imports/:batchId', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（批次读面由 context-imports/context-import-detail 探针覆盖）' },
  { file: 'context/routes.ts', method: 'PATCH', path: '/api/context/imports/:batchId', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（批次读面由 context-imports/context-import-detail 探针覆盖）' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/imports/:batchId/sheet', auth: 'tenant', response: 'json', coverage: 'probed-error', probe: 'context-import-sheet-missing', note: 'fixture 导入批次无原始表格文件——如实错误形态两侧一致' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/imports/:batchId/proposal', auth: 'tenant', response: 'json', coverage: 'write', note: 'Agent 唯一能写的 context 接口——写语义' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/imports/:batchId/confirm-quotes', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（报价确认后的读面由 context-supplier-detail 覆盖）' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/imports/:batchId/commit', auth: 'tenant', response: 'json', coverage: 'write', reason: '导入提交是终端状态机转移：提交后实体读面由 context-suppliers/context-imports 探针覆盖；提交响应含服务端时间戳不比。导入幂等性由 import 双跑验收覆盖' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/imports/:batchId/failures.csv', auth: 'tenant', response: 'csv', coverage: 'probed-error', probe: 'context-import-failures-csv', note: 'fixture 批次无失败行文件——错误形态两侧一致' },
  { file: 'context/routes.ts', method: 'POST', path: '/api/context/references', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（播种即走 multipart 真实上传；读面由 context-references/search/list-page/detail 探针组覆盖）' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/references', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-references' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/references/search', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-references-search', note: '分页/排序/数组顺序敏感探针（多关键词与分页参数两两对拍）' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/references/:id', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-reference-detail' },
  { file: 'context/routes.ts', method: 'PATCH', path: '/api/context/references/:id', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（reference 读面由 context-references-* 探针组覆盖）' },
  { file: 'context/routes.ts', method: 'DELETE', path: '/api/context/references/:id', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（reference 读面由 context-references-* 探针组覆盖）' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/references/:id/file', auth: 'tenant', response: 'binary', coverage: 'probed-error', probe: 'context-reference-file-missing', note: 'fixture 参考条目无原文文件——错误形态两侧一致；二进制等价在 /api/files/* 覆盖' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/profile', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-profile' },
  { file: 'context/routes.ts', method: 'PUT', path: '/api/context/profile', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（context-profile 探针覆盖读面）' },
  { file: 'context/routes.ts', method: 'GET', path: '/api/context/overview', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'context-overview' },

  // ─────────── planning/routes.ts（28 条 = 26 字面 + handbooks 2 动态）───────────
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'planning-doc' },
  { file: 'planning/routes.ts', method: 'PATCH', path: '/api/projects/:id/planning', auth: 'tenant', response: 'json', coverage: 'write', reason: '播种即走该写路径（含 expectedRevision 乐观锁链）；planning-doc/planning-history/planning-revision 三探针覆盖读面；写响应回显服务端修订号/时间戳不比。负控金额与字段篡改变异组专测该链' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/history', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'planning-history' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/diff', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: 'M3 版本对比只读接口：返回需求字段前后值、来源、时间与受影响模块；读面由 planning-next-actions 测试覆盖，不参与 PG 对拍' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/hub-select', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（计调快照读面由 planning-hub-status 探针覆盖）' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/hub-status', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'planning-hub-status' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/hub-refresh', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（计调快照读面由 planning-hub-status 探针覆盖）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/suggestions', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（建议读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/suggestions/:suggestionId/decision', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（建议读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/stages/:stage/confirm', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（阶段状态/连做许可读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/stages/:stage/reopen', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（阶段状态/连做许可读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/transport/query', auth: 'tenant', response: 'json', coverage: 'write', note: '地图查询端点：无 YX_WEB_PROXY 配置时如实 503（mode-dependent 同形态），路由表查询不落策划 store' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/transport/:routeId/delete', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（路线表读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/restore', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（恢复语义由 planning-history/planning-revision 探针覆盖；历史版本链业务验收在 planning 测试）' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/revision', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'planning-revision' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/review', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（审查记录读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/review/delete', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（审查记录读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/ahead', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（阶段状态/连做许可读面内嵌于 planning-doc 探针）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/artifacts', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（成果登记读面内嵌于 planning-doc 探针；成果二进制本身不落业务 store）' },
  { file: 'planning/routes.ts', method: 'PATCH', path: '/api/projects/:id/planning/artifacts/:artifactId', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（成果登记读面内嵌于 planning-doc 探针；成果二进制本身不落业务 store）' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/artifacts/:artifactId/delete', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（成果登记读面内嵌于 planning-doc 探针；成果二进制本身不落业务 store）' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/export/:file', auth: 'tenant', response: 'export', coverage: 'probed', probe: 'planning-export-proposal-docx', note: 'docx/xlsx/zip 导出：zip 容器含时间元数据——按 export 类规则做显式归一化（zip 目录逐项比对 + 内容 hash），不归一化处字节相同则直接字节相等' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/budget.csv', auth: 'tenant', response: 'csv', coverage: 'probed', probe: 'planning-budget-csv' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/export/audit', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: 'M0 审计日志骨架，Feature Flag 默认关闭；仅进程内留痕，无对拍基线。' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/export/jobs', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: 'M0 异步导出任务骨架，Feature Flag 默认关闭；worker 未接线，无对拍基线。' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/export/jobs/:jobId', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: 'M0 异步导出任务骨架，Feature Flag 默认关闭；worker 未接线，无对拍基线。' },
  { file: 'planning/routes.ts', method: 'POST', path: '/api/projects/:id/planning/export/jobs', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: 'M0 异步导出任务骨架，Feature Flag 默认关闭；worker 未接线，无对拍基线。' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/delivery/templates', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: 'M1 交付文件包模板清单，Feature Flag 默认关闭；字段装配在进程内完成，无对拍基线。' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/delivery/files', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: 'M1 交付文件生成记录（进程内骨架），无对拍基线。' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/delivery/pack.zip', auth: 'tenant', response: 'export', coverage: 'out-of-scope', reason: 'M1 交付文件整包 ZIP，Feature Flag 默认关闭；二进制不落业务 store，无对拍基线。' },
  { file: 'planning/routes.ts', method: 'GET', path: '/api/projects/:id/planning/delivery/:template', auth: 'tenant', response: 'export', coverage: 'out-of-scope', reason: 'M1 单份交付模板 DOCX，Feature Flag 默认关闭；二进制不落业务 store，无对拍基线。' },

  // ─────────── visual/routes.ts（6 条）───────────
  { file: 'visual/routes.ts', method: 'GET', path: '/api/projects/:id/visual', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'visual-get' },
  { file: 'visual/routes.ts', method: 'PUT', path: '/api/projects/:id/visual/spec', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（播种即走该写路径；visual-get 探针覆盖读面）' },
  { file: 'visual/routes.ts', method: 'POST', path: '/api/projects/:id/visual/spec/generate', auth: 'tenant', response: 'json', coverage: 'write', note: 'LLM 生成端点，不配真实 LLM' },
  { file: 'visual/routes.ts', method: 'POST', path: '/api/projects/:id/visual/scene-plan', auth: 'tenant', response: 'json', coverage: 'write', note: 'LLM 端点' },
  { file: 'visual/routes.ts', method: 'PUT', path: '/api/projects/:id/visual/hero', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（主视觉状态由 visual-get 探针覆盖）' },
  { file: 'visual/routes.ts', method: 'DELETE', path: '/api/projects/:id/visual/hero', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（主视觉状态由 visual-get 探针覆盖）' },

  // ─────────── studio/routes.ts（15 条 = 14 字面 + artwork 1 多行字面）───────────
  { file: 'studio/routes.ts', method: 'GET', path: '/api/studio/materials', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'studio-materials' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/studio/prompt', auth: 'tenant', response: 'json', coverage: 'write', note: '提示词拼装是计算语义——但其输入（物料行/项目资料/视觉规范）的全链路一致性由其它读面覆盖' },
  { file: 'studio/routes.ts', method: 'GET', path: '/api/studio/background/pending', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'studio-background-pending' },
  { file: 'studio/routes.ts', method: 'GET', path: '/api/projects/:id/studio/sheet', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'studio-sheet' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/items', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（studio-sheet 探针覆盖清单读面）' },
  { file: 'studio/routes.ts', method: 'PATCH', path: '/api/projects/:id/studio/sheet/items/:rowId', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（清单行状态机读面由 studio-sheet 探针覆盖）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/items/:rowId/confirm', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（清单行状态机读面由 studio-sheet 探针覆盖）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/items/:rowId/reopen', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（清单行状态机读面由 studio-sheet 探针覆盖）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/items/:rowId/prompt', auth: 'tenant', response: 'json', coverage: 'write', reason: '提示词预览是计算语义（只读不派发）；输入一致性由 studio-sheet/studio-materials 读面覆盖，派发的硬成本闸验收在 studio 测试' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/items/:rowId/dispatch', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（派发/批次状态读面由 studio-sheet 与 studio-background-pending 探针覆盖；批准指纹原子消费语义在 studio 测试验收）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/items/:rowId/background', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（派发/批次状态读面由 studio-sheet 与 studio-background-pending 探针覆盖；批准指纹原子消费语义在 studio 测试验收）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/items/:rowId/artwork', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（派发/批次状态读面由 studio-sheet 与 studio-background-pending 探针覆盖；批准指纹原子消费语义在 studio 测试验收）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/confirm', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（清单行状态机读面由 studio-sheet 探针覆盖）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/runs', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（派发/批次状态读面由 studio-sheet 与 studio-background-pending 探针覆盖；批准指纹原子消费语义在 studio 测试验收）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/sheet/runs/:runId/cancel', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（派发/批次状态读面由 studio-sheet 与 studio-background-pending 探针覆盖；批准指纹原子消费语义在 studio 测试验收）' },
  { file: 'studio/routes.ts', method: 'POST', path: '/api/projects/:id/studio/compose', auth: 'tenant', response: 'json', coverage: 'write', note: '合成是计算+二进制语义，不落业务 store 读面对拍' },

  // ─────────── learning/routes.ts（26 条，2026-12-23 学习引擎合入）───────────
  // out-of-scope 理由（逐条同一口径，2026-12-23 收编评审确认）：学习引擎为独立子系统，
  // 其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖（test/learning*.test.mjs），
  // PG 切换对拍（study-backend 主域）不含学习子系统路由；后续若做学习引擎 PG 对拍再单独立项。
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/snapshot', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/memory', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/memory', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/methods', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/method-search', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/material-methods', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/methods/:name', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/methods', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/methods/:name/restore', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/methods/:name/archive', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/ledger', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/ledger/:id/rollback', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/settings', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'PATCH', path: '/api/learning/settings', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/reviews', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/reviews', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/notices', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/notices/ack', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/', auth: 'tenant', response: 'json', coverage: 'out-of-scope', note: '机器扫描误读：实际注册是 for-of 循环拼装的 /api/learning/consent 与 /api/learning/pause（learning/routes.ts:521，路径前缀字面拼接），扫描器把前缀当成字面量；语义路由见 DYNAMIC_ROUTES。引擎子系统分类同本节上两条说明' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/share', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/candidates', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/candidates/:id/decision', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/purge/preview', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'POST', path: '/api/learning/purge', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/purge/:id', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', method: 'GET', path: '/api/learning/metrics', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },

];

/**
 * 动态拼装路由（路径含模板变量或循环展开，机器扫描不认作字面量）。
 * 与 LITERAL_ROUTES 同一契约：method/路径模板/文件/认证类别/响应类型/覆盖状态。
 * 这些是「扫描到的 32 处动态注册」展开后的路由语义清单——一处注册可产多套路由。
 */
export const DYNAMIC_ROUTES = [
  { file: 'planning/course-drafts.ts', line: 139, method: 'GET', path: '/api/projects/:id/planning/course-drafts/shared/:taskId', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/course-drafts.ts', line: 153, method: 'GET', path: '/api/projects/:id/planning/course-drafts/share', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/course-drafts.ts', line: 164, method: 'POST', path: '/api/projects/:id/planning/course-drafts/share', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/course-drafts.ts', line: 178, method: 'GET', path: '/api/projects/:id/planning/course-drafts', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/course-drafts.ts', line: 186, method: 'GET', path: '/api/projects/:id/planning/course-drafts/suggestions', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/course-drafts.ts', line: 192, method: 'POST', path: '/api/projects/:id/planning/course-drafts/rebase', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/course-drafts.ts', line: 245, method: 'POST', path: '/api/projects/:id/planning/course-drafts', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  { file: 'planning/course-drafts.ts', line: 246, method: 'POST', path: '/api/projects/:id/planning/course-drafts/discard', auth: 'agent', response: 'json', coverage: 'out-of-scope', reason: courseStateReason },
  // planning/routes.ts:276/280 —— handbooks 常量拼接 + for-of ['', '/render']
  { file: 'planning/routes.ts', line: 306, method: 'GET', path: '/api/projects/:id/planning/handbooks/:audience', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'handbook-get' },
  { file: 'planning/routes.ts', line: 306, method: 'GET', path: '/api/projects/:id/planning/handbooks/:audience/render', auth: 'tenant', response: 'json', coverage: 'probed', probe: 'handbook-render' },
  { file: 'planning/routes.ts', line: 310, method: 'PATCH', path: '/api/projects/:id/planning/handbooks/:audience', auth: 'tenant', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（handbook-get/handbook-render 探针覆盖读面）' },
  // planning/handbook-files.ts:31/38 —— route 常量拼接
  { file: 'planning/handbook-files.ts', line: 31, method: 'GET', path: '/api/projects/:id/planning/handbooks/:audience/files/:edition/:digest', auth: 'tenant', response: 'binary', coverage: 'probed-error', probe: 'handbook-file-missing', note: 'fixture 无手册入库文件——错误形态两侧一致' },
  { file: 'planning/handbook-files.ts', line: 38, method: 'POST', path: '/api/projects/:id/planning/handbooks/:audience/files/:edition/:digest', auth: 'tenant', response: 'json', coverage: 'write', reason: '手册文件入库是二进制存储语义（文件不落业务 store 读面）；缺失形态由 handbook-file-missing 负控探针覆盖' },
  // assets/routes.ts:402 —— for-of ['trash','restore'] 循环展开
  { file: 'assets/routes.ts', line: 402, method: 'POST', path: '/api/assets/:id/trash', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（回收站状态由 assets-list 探针覆盖；动态路由由 trash/restore 循环展开，业务测试验收其写语义）' },
  { file: 'assets/routes.ts', line: 402, method: 'POST', path: '/api/assets/:id/restore', auth: 'mixed', response: 'json', coverage: 'write', reason: '基线构造已走该路由的真实写路径（写不通基线即失败），写效果由读面对拍覆盖；写响应回显服务端生成的时间戳/修订号等不稳定值，响应体本身不比（回收站状态由 assets-list 探针覆盖；动态路由由 trash/restore 循环展开，业务测试验收其写语义）' },
  { file: 'studio/desk/bundle.ts', line: 61, method: 'POST', path: '/api/projects/:id/studio/desk/bundle', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/paid.ts', line: 233, method: 'POST', path: '/api/studio/desk-worker/claim', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: '单实例凭据与独立工人或复核授权，使用 desk-paid-pilot.test.mjs 验证。' },
  { file: 'studio/desk/paid.ts', line: 272, method: 'POST', path: '/api/studio/desk-worker/result', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: '单实例凭据与独立工人或复核授权，使用 desk-paid-pilot.test.mjs 验证。' },
  { file: 'studio/desk/paid.ts', line: 336, method: 'POST', path: '/api/studio/desk-worker/review', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: '单实例凭据与独立工人或复核授权，使用 desk-paid-pilot.test.mjs 验证。' },
  { file: 'studio/desk/press.ts', line: 98, method: 'POST', path: '/api/projects/:id/studio/desk/press/status', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/press.ts', line: 98, method: 'POST', path: '/api/projects/:id/studio/desk/press/submit', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/press.ts', line: 98, method: 'POST', path: '/api/projects/:id/studio/desk/press/pdf', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/routes.ts', line: 236, method: 'GET', path: '/api/projects/:id/studio/desk/assets/:assetId', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/routes.ts', line: 247, method: 'GET', path: '/api/projects/:id/studio/desk/results/:resultId', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/routes.ts', line: 271, method: 'GET', path: '/api/projects/:id/studio/desk', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/routes.ts', line: 271, method: 'POST', path: '/api/projects/:id/studio/desk', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: deskScope },
  { file: 'studio/desk/sample.ts', line: 153, method: 'POST', path: '/api/projects/:id/studio/desk/sample', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: deskScope },
  // studio/press.ts:218/228 —— path 常量拼接（mode-dependent）
  { file: 'studio/press.ts', line: 218, method: 'POST', path: '/api/projects/:id/studio/sheet/items/:rowId/press/:jobId/cancel', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: '制版路由只在 YX_PRESS_DIR 配置时注册（harness 两侧同样不配）；spool 是 sqlite 独立通道，不属于 PG 切换的七域' },
  { file: 'studio/press.ts', line: 228, method: 'GET', path: '/api/projects/:id/studio/sheet/items/:rowId/press/:jobId/:file', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: '同上' },
  // planning/student-a5/authoring-routes.ts:64/77 —— base 常量拼接（试点 mode-dependent）
  { file: 'planning/student-a5/authoring-routes.ts', line: 64, method: 'GET', path: '/api/projects/:id/planning/student-a5', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: 'A5 付费试点路由只在试点租户/实例配置时激活（harness 不配）；付费试点不属于本次切换验收范围' },
  { file: 'planning/student-a5/authoring-routes.ts', line: 77, method: 'PUT', path: '/api/projects/:id/planning/student-a5', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: '同上' },
  // student-a5/delivery/render-routes.ts:70/93 —— prefix 拼接（同上）
  { file: 'student-a5/delivery/render-routes.ts', line: 70, method: 'POST', path: '/api/projects/:id/planning/student-a5/render', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: 'A5 试点（同上）' },
  { file: 'student-a5/delivery/render-routes.ts', line: 93, method: 'GET', path: '/api/projects/:id/planning/student-a5/files/:idKey/:digest', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: 'A5 试点（同上）' },
  // student-a5/delivery/paid-routes.ts:70/76/89/95/107 —— prefix 拼接（同上）
  { file: 'student-a5/delivery/paid-routes.ts', line: 70, method: 'GET', path: '/api/projects/:id/planning/student-a5/art', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: 'A5 付费试点（同上）' },
  { file: 'student-a5/delivery/paid-routes.ts', line: 76, method: 'POST', path: '/api/projects/:id/planning/student-a5/art/generate', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: 'A5 付费试点（同上）' },
  { file: 'student-a5/delivery/paid-routes.ts', line: 89, method: 'POST', path: '/api/projects/:id/planning/student-a5/art/reconcile', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: 'A5 付费试点（同上）' },
  { file: 'student-a5/delivery/paid-routes.ts', line: 95, method: 'POST', path: '/api/projects/:id/planning/student-a5/art/decision', auth: 'tenant', response: 'json', coverage: 'mode-dependent', reason: 'A5 付费试点（同上）' },
  { file: 'student-a5/delivery/paid-routes.ts', line: 107, method: 'GET', path: '/api/projects/:id/planning/student-a5/art/image/:sha', auth: 'tenant', response: 'binary', coverage: 'mode-dependent', reason: 'A5 付费试点（同上）' },
  // learning/routes.ts:396 —— flagRoute 模板字面量展开（2026-12-23 学习引擎合入；out-of-scope 口径同 LITERAL 段）
  { file: 'learning/routes.ts', line: 396, method: 'POST', path: '/api/learning/methods/:name/pin', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '学习引擎为独立子系统，其 JSONL/PG 双存储语义由 learning-* 专项测试覆盖；PG 切换对拍（study-backend 主域）不含学习子系统路由，后续若做学习引擎 PG 对拍再单独立项' },
  { file: 'learning/routes.ts', line: 396, method: 'POST', path: '/api/learning/methods/:name/lock', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '同上' },
  // learning/routes.ts:521 —— for-of ['consent','pause'] 前缀拼接（机器扫描把前缀误当字面量 POST /api/learning/，见 LITERAL 段说明）
  { file: 'learning/routes.ts', line: 521, method: 'POST', path: '/api/learning/consent', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '同上' },
  { file: 'learning/routes.ts', line: 521, method: 'POST', path: '/api/learning/pause', auth: 'tenant', response: 'json', coverage: 'out-of-scope', reason: '同上' },
  // learning/admin-routes.ts:273 —— ADMIN_PATH 常量拼接（x-yx-learning-admin-key 内部认证，不经租户/会话）
  { file: 'learning/admin-routes.ts', line: 273, method: 'POST', path: '/internal/learning/admin', auth: 'internal', response: 'json', coverage: 'out-of-scope', reason: '学习引擎内部管理路由（x-yx-learning-admin-key 内部密钥认证，不经租户/会话身份）；引擎子系统分类同 LITERAL 段' },
];

/** 机器枚举对照表：catalog 必须解释 grep 扫到的每一处注册（含动态）。
 *  catalog-probe.mjs 会重新扫描 src/ 并与本表对账——漏解释即失败。 */
export const SCAN_EXPECTED = {
  literalCount: 182,
  dynamicSites: [
    { file: 'studio/desk/bundle.ts', line: 61, catalogedAs: 'POST …/desk/bundle' },
    { file: 'studio/desk/paid.ts', line: 233, catalogedAs: 'POST …/desk-worker/claim' },
    { file: 'studio/desk/paid.ts', line: 272, catalogedAs: 'POST …/desk-worker/result' },
    { file: 'studio/desk/paid.ts', line: 336, catalogedAs: 'POST …/desk-worker/review' },
    { file: 'studio/desk/press.ts', line: 98, catalogedAs: 'POST …/desk/press/status, POST …/desk/press/submit, POST …/desk/press/pdf' },
    { file: 'studio/desk/routes.ts', line: 236, catalogedAs: 'GET …/desk/assets/:assetId' },
    { file: 'studio/desk/routes.ts', line: 247, catalogedAs: 'GET …/desk/results/:resultId' },
    { file: 'studio/desk/routes.ts', line: 271, catalogedAs: 'GET …/desk, POST …/desk' },
    { file: 'studio/desk/sample.ts', line: 153, catalogedAs: 'POST …/desk/sample' },
    { file: 'planning/course-drafts.ts', line: 139, catalogedAs: 'GET …/course-drafts/shared/:taskId（DYNAMIC_ROUTES）' },
    { file: 'planning/course-drafts.ts', line: 153, catalogedAs: 'GET …/course-drafts/share（DYNAMIC_ROUTES）' },
    { file: 'planning/course-drafts.ts', line: 164, catalogedAs: 'POST …/course-drafts/share（DYNAMIC_ROUTES）' },
    { file: 'planning/course-drafts.ts', line: 178, catalogedAs: 'GET …/course-drafts（DYNAMIC_ROUTES）' },
    { file: 'planning/course-drafts.ts', line: 186, catalogedAs: 'GET …/course-drafts/suggestions（DYNAMIC_ROUTES）' },
    { file: 'planning/course-drafts.ts', line: 192, catalogedAs: 'POST …/course-drafts/rebase（DYNAMIC_ROUTES）' },
    { file: 'planning/course-drafts.ts', line: 245, catalogedAs: 'POST …/course-drafts（DYNAMIC_ROUTES）' },
    { file: 'planning/course-drafts.ts', line: 246, catalogedAs: 'POST …/course-drafts/discard（DYNAMIC_ROUTES）' },
    { file: 'studio/press.ts', line: 218, catalogedAs: 'POST …/press/:jobId/cancel（DYNAMIC_ROUTES）' },
    { file: 'studio/press.ts', line: 228, catalogedAs: 'GET …/press/:jobId/:file（DYNAMIC_ROUTES）' },
    { file: 'planning/handbook-files.ts', line: 31, catalogedAs: 'GET …/handbooks/:audience/files/:edition/:digest（DYNAMIC_ROUTES）' },
    { file: 'planning/handbook-files.ts', line: 38, catalogedAs: 'POST …/handbooks/:audience/files/:edition/:digest（DYNAMIC_ROUTES）' },
    { file: 'planning/routes.ts', line: 306, catalogedAs: 'GET …/handbooks/:audience (+/render)（DYNAMIC_ROUTES）' },
    { file: 'planning/routes.ts', line: 310, catalogedAs: 'PATCH …/handbooks/:audience（DYNAMIC_ROUTES）' },
    { file: 'planning/student-a5/authoring-routes.ts', line: 64, catalogedAs: 'GET …/student-a5（DYNAMIC_ROUTES）' },
    { file: 'planning/student-a5/authoring-routes.ts', line: 77, catalogedAs: 'PUT …/student-a5（DYNAMIC_ROUTES）' },
    { file: 'student-a5/delivery/paid-routes.ts', line: 70, catalogedAs: 'GET …/student-a5/art（DYNAMIC_ROUTES）' },
    { file: 'student-a5/delivery/paid-routes.ts', line: 76, catalogedAs: 'POST …/art/generate（DYNAMIC_ROUTES）' },
    { file: 'student-a5/delivery/paid-routes.ts', line: 89, catalogedAs: 'POST …/art/reconcile（DYNAMIC_ROUTES）' },
    { file: 'student-a5/delivery/paid-routes.ts', line: 95, catalogedAs: 'POST …/art/decision（DYNAMIC_ROUTES）' },
    { file: 'student-a5/delivery/paid-routes.ts', line: 107, catalogedAs: 'GET …/art/image/:sha（DYNAMIC_ROUTES）' },
    { file: 'student-a5/delivery/render-routes.ts', line: 70, catalogedAs: 'POST …/student-a5/render（DYNAMIC_ROUTES）' },
    { file: 'student-a5/delivery/render-routes.ts', line: 93, catalogedAs: 'GET …/student-a5/files/:idKey/:digest（DYNAMIC_ROUTES）' },
    { file: 'assets/routes.ts', line: 402, catalogedAs: 'POST /api/assets/:id/{trash,restore}（DYNAMIC_ROUTES，for-of 循环）' },
    { file: 'learning/routes.ts', line: 396, catalogedAs: 'POST /api/learning/methods/:name/{pin,lock}（DYNAMIC_ROUTES，flagRoute 模板字面量）' },
    { file: 'learning/admin-routes.ts', line: 273, catalogedAs: 'POST /internal/learning/admin（DYNAMIC_ROUTES，ADMIN_PATH 常量拼接）' },
  ],
  totalRegistrations: 217,
};

/** 统计（catalog-probe 输出与 PR 说明引用）。 */
export function coverageStats() {
  const all = [...LITERAL_ROUTES, ...DYNAMIC_ROUTES];
  const stats = { total: all.length, literal: LITERAL_ROUTES.length, dynamic: DYNAMIC_ROUTES.length, byCoverage: {}, byAuth: {} };
  for (const r of all) {
    stats.byCoverage[r.coverage] = (stats.byCoverage[r.coverage] ?? 0) + 1;
    stats.byAuth[r.auth] = (stats.byAuth[r.auth] ?? 0) + 1;
  }
  return stats;
}
