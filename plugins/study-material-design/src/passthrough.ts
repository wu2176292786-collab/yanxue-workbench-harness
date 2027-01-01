/**
 * Data domains forwarded verbatim (method, path, query, body, content-type)
 * to the study backend. Generation endpoints are deliberately absent.
 * `context` = 企业业务上下文中心（docs/context-hub/CONTRACT.md）：供应商库导入
 * (multipart ≤5MB)、方案参考库上传 (≤20MB) 都在 readRaw 的 40MB 上限之内；
 * 模板 .xlsx / 失败行 .csv / 原文下载的 content-disposition 原样转回浏览器。
 * 浏览器带来的 x-yx-actor 不转发（authHeaders 只取凭据），由后端依据代理签名判断身份。
 * `studio` = 图像工作台物料层（物料目录、提示词拼装；只读，生成本身仍不经过这里）。
 * `telemetry` = 使用埋点（界面事件上报与本租户的汇总；只有元数据）。
 * `image-capabilities` = 生图模型能力表（图像工作台按当前模型过滤比例用；不含租户数据）。
 * `bid` = 研学标书（/study/api/bid/* → 后端 /api/bid/*）：上传 ≤32MB 在 readRaw 40MB 内；身份仍由代理注入租户凭据。
 */
export const PASSTHROUGH_PREFIX = /^\/study\/api\/(templates|assets|projects|library|plans|workspace|workspaces|auth|health|context|learning|image-capabilities|studio|telemetry|bid)(\/|$)/
