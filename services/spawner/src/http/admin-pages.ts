/**
 * 管理台页面入口。实现已按域拆到 ./admin/*；本文件只做再导出，保持既有 import 路径。
 */
export type { AdminTab } from "./admin/layout.ts";
export { PASTE_PARSE_JS, layout } from "./admin/layout.ts";
export {
  renderAdminPage,
  renderAdminInvitesPage,
  type AdminPageOptions,
  type AdminInvitesPageOptions,
} from "./admin/users.ts";
export { renderAdminInstancesPage, renderAdminUsagePage } from "./admin/instances.ts";
export {
  renderAdminModelsPage,
  renderAdminModelEditPage,
  renderAdminRoutesPage,
  renderAdminPluginsPage,
  renderAdminBuiltinPluginPage,
  renderAdminUploadedPluginPage,
  VENDOR_PRESETS,
  VENDOR_GROUP_LABELS,
  type VendorPreset,
  type VendorPresetGroup,
} from "./admin/platform.ts";
export {
  renderAdminRadarPage,
  type AdminRadarView,
  type AdminRadarProviderView,
} from "./admin/radar.ts";
export { renderAdminCreditsPage } from "./admin/credits.ts";
export {
  renderDeleteConfirmPage,
  renderAdminForbidden,
  renderAccountDeletedPage,
  adminFlash,
} from "./admin/shared.ts";
