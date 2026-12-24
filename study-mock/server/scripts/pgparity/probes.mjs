/**
 * 探针清单与执行器（工作包 2-1）。
 *
 * 每个探针：{ id, method, path, identity, kind, note? }。
 *   identity:
 *     public        —— 无凭据
 *     tenantAlpha   —— t_alpha 租户 JWT
 *     tenantBeta    —— t_beta 租户 JWT（跨租户对照）
 *     tenantAlphaUser —— t_alpha JWT + 浏览器证明（actor=user，覆盖脱敏差异对）
 *     u_f1/u_f2/u_f3 —— legacy 会话（用该侧各自登录拿到的 token）
 *   kind: json / binary / csv / export
 *
 * 路径里出现的 id 全部来自合成快照（两侧逐字节同一份拷贝）——因此探针响应
 * 里的业务 id/时间戳/计数不应该需要归一化。确实需要归一化的字段只走
 * compare.mjs 的显式规则表（逐条写明理由）。
 */

export const PROBES = [
  // ── 公共面 ──
  { id: 'health', method: 'GET', path: '/api/health', identity: 'public', kind: 'json', asserts: 'drivers' },
  { id: 'materials', method: 'GET', path: '/api/materials', identity: 'public', kind: 'json' },
  { id: 'image-capabilities', method: 'GET', path: '/api/image-capabilities', identity: 'public', kind: 'json' },
  { id: 'template-refs-manifest', method: 'GET', path: '/api/template-refs/manifest', identity: 'public', kind: 'json' },
  { id: 'template-refs-missing', method: 'GET', path: '/api/template-refs/not-there.png', identity: 'public', kind: 'json' },
  { id: 'wechat-login-unconfigured', method: 'POST', path: '/api/auth/wechat-login', identity: 'public', kind: 'json', body: { code: 'x' } },
  { id: 'browser-proof-deck-no-proof', method: 'POST', path: '/api/browser-proof/deck', identity: 'public', kind: 'json', body: { path: '/study-deck/api/x', type: 'application/json', digest: 'a'.repeat(64) } },

  // ── 错误形态（鉴权/方法/未知路由/无效 JSON）──
  { id: 'projects-list-public', method: 'GET', path: '/api/projects', identity: 'public', kind: 'json', note: 'TENANT_AUTH_MODE=optional 下未认证公开读面如实返回 200——这是配置语义不是缺陷，探针钉住的是两侧同形态' },
  { id: 'err-unknown-route', method: 'GET', path: '/api/definitely-not-a-route', identity: 'public', kind: 'json' },
  { id: 'err-invalid-json', method: 'POST', path: '/api/projects', identity: 'tenantAlpha', kind: 'json', rawBody: '{invalid json', contentType: 'application/json' },
  { id: 'err-cross-tenant-project', method: 'GET', path: '/api/projects/p_imp_main', identity: 'tenantBeta', kind: 'json' },
  { id: 'err-cross-tenant-context', method: 'GET', path: '/api/context/suppliers/sup_alpha_1', identity: 'tenantBeta', kind: 'json', note: 't_beta 有同名 id 供应商——这其实命中自己的记录，证明的是 scope 隔离而不是 404；真正的 404 用不存在的 id' },
  { id: 'err-context-404', method: 'GET', path: '/api/context/suppliers/sp_nonexistent', identity: 'tenantAlpha', kind: 'json' },
  { id: 'err-project-404', method: 'GET', path: '/api/projects/p_nonexistent', identity: 'tenantAlpha', kind: 'json' },
  { id: 'err-legacy-to-tenant-project', method: 'GET', path: '/api/projects/p_imp_main', identity: 'u_f1', kind: 'json', note: 'tenant 项目对 legacy 会话不可见——身份隔离语义' },
  { id: 'err-tenant-bad-signature', method: 'GET', path: '/api/projects', identity: 'tenantBadSignature', kind: 'json', note: '401 形态：签名伪造的租户 JWT（结构合法但 HMAC 不匹配）——未认证拒绝路径' },
  { id: 'err-tenant-garbage-jwt', method: 'GET', path: '/api/projects', identity: 'tenantGarbageJwt', kind: 'json', note: '401 形态：三段式但 payload 非合法 JSON 的伪 JWT' },
  { id: 'err-tenant-readonly-write', method: 'POST', path: '/api/projects', identity: 'tenantReadonly', kind: 'json', body: { name: 'x' }, note: '403 形态：租户凭据已认证但 scope 只有 study:read，写操作被 tenant_scope_forbidden 拒——已认证无权路径' },

  // ── 认证与 legacy 面 ──
  { id: 'auth-me', method: 'GET', path: '/api/auth/me', identity: 'u_f1', kind: 'json' },
  { id: 'auth-me-tenant', method: 'GET', path: '/api/auth/me', identity: 'tenantAlpha', kind: 'json' },
  { id: 'workspace-overview', method: 'GET', path: '/api/workspace/overview', identity: 'u_f1', kind: 'json' },
  { id: 'workspaces-list', method: 'GET', path: '/api/workspaces', identity: 'u_f1', kind: 'json' },
  { id: 'workspaces-list-f3', method: 'GET', path: '/api/workspaces', identity: 'u_f3', kind: 'json', note: '被邀请未接受的成员视角' },
  { id: 'workspace-detail', method: 'GET', path: '/api/workspaces/ws_imp_team', identity: 'u_f1', kind: 'json' },
  { id: 'workspace-members', method: 'GET', path: '/api/workspaces/ws_imp_team/members', identity: 'u_f1', kind: 'json', note: 'maskPhone 富化依赖 auth 用户播种——播种语义关键用例' },
  { id: 'workspace-members-as-member', method: 'GET', path: '/api/workspaces/ws_imp_team/members', identity: 'u_f2', kind: 'json' },
  { id: 'workspace-invites', method: 'GET', path: '/api/workspaces/invites', identity: 'u_f1', kind: 'json' },

  // ── 项目面 ──
  { id: 'projects-list', method: 'GET', path: '/api/projects', identity: 'tenantAlpha', kind: 'json' },
  { id: 'projects-list-beta', method: 'GET', path: '/api/projects', identity: 'tenantBeta', kind: 'json', note: '数组顺序敏感——同一租户视角的列表顺序两侧必须一致' },
  { id: 'projects-list-legacy', method: 'GET', path: '/api/projects', identity: 'u_f1', kind: 'json' },
  { id: 'project-detail', method: 'GET', path: '/api/projects/p_imp_main', identity: 'tenantAlpha', kind: 'json' },
  { id: 'project-detail-unicode', method: 'GET', path: '/api/projects/p_par_unicode', identity: 'tenantAlpha', kind: 'json', note: 'Unicode/emoji/制表符/null 字段' },
  { id: 'project-detail-empty', method: 'GET', path: '/api/projects/p_par_empty', identity: 'tenantAlpha', kind: 'json', note: '空集合/headcount 0/null 字段' },
  { id: 'project-detail-legacy-owned', method: 'GET', path: '/api/projects/p_imp_legacy', identity: 'u_f3', kind: 'json', note: 'legacy 用户自己的项目（非租户作用域）' },

  // ── 模板与素材 ──
  { id: 'templates-list', method: 'GET', path: '/api/templates', identity: 'tenantAlpha', kind: 'json' },
  { id: 'template-detail', method: 'GET', path: '/api/templates/tpl_imp_user1', identity: 'tenantAlpha', kind: 'json' },
  { id: 'template-detail-seed', method: 'GET', path: '/api/templates/seed_poster_nature', identity: 'tenantAlpha', kind: 'json' },
  { id: 'assets-list', method: 'GET', path: '/api/assets', identity: 'tenantAlpha', kind: 'json' },
  { id: 'assets-list-beta', method: 'GET', path: '/api/assets', identity: 'tenantBeta', kind: 'json' },
  { id: 'assets-folders', method: 'GET', path: '/api/assets/folders', identity: 'tenantAlpha', kind: 'json' },
  { id: 'assets-list-legacy', method: 'GET', path: '/api/assets', identity: 'u_f1', kind: 'json', note: 'legacy Bearer 素材列表——租户素材对 legacy 身份的可见性语义（fixture 素材全部 tenant 作用域）' },
  { id: 'assets-folders-legacy', method: 'GET', path: '/api/assets/folders', identity: 'u_f1', kind: 'json', note: 'legacy Bearer 文件夹列表' },
  { id: 'asset-detail-legacy-tenant-asset', method: 'GET', path: '/api/assets/a_imp_poster', identity: 'u_f1', kind: 'json', note: 'legacy 读租户素材——跨身份隔离形态（按应用语义 404 或可见，两侧一致为准）' },
  { id: 'print-source-missing', method: 'GET', path: '/api/assets/a_imp_poster/print-source', identity: 'tenantAlpha', kind: 'json' },

  // ── 遥测（off 两侧同为空）──
  { id: 'telemetry-summary', method: 'GET', path: '/api/telemetry/summary?days=7', identity: 'tenantAlpha', kind: 'json' },

  // ── context 家族（agent 默认 vs user 证明 脱敏对）──
  { id: 'context-categories', method: 'GET', path: '/api/context/categories', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-suppliers', method: 'GET', path: '/api/context/suppliers', identity: 'tenantAlpha', kind: 'json', note: 'agent 视角——电话/地址脱敏' },
  { id: 'context-suppliers-user', method: 'GET', path: '/api/context/suppliers', identity: 'tenantAlphaUser', kind: 'json', note: 'user 视角——完整字段；与上一条构成脱敏差异对（两两各自对拍）' },
  { id: 'context-supplier-detail', method: 'GET', path: '/api/context/suppliers/sup_alpha_1', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-supplier-detail-user', method: 'GET', path: '/api/context/suppliers/sup_alpha_1', identity: 'tenantAlphaUser', kind: 'json' },
  { id: 'context-quote-impact', method: 'GET', path: '/api/context/quotes/q_alpha_1/impact', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-match', method: 'GET', path: '/api/context/match?keyword=大巴', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-imports', method: 'GET', path: '/api/context/imports', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-import-detail', method: 'GET', path: '/api/context/imports/batch_imp_1', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-import-sheet-missing', method: 'GET', path: '/api/context/imports/batch_imp_1/sheet', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-import-failures-csv', method: 'GET', path: '/api/context/imports/batch_imp_1/failures.csv', identity: 'tenantAlpha', kind: 'csv' },
  { id: 'context-import-template', method: 'GET', path: '/api/context/imports/template', identity: 'tenantAlpha', kind: 'export' },
  { id: 'context-references', method: 'GET', path: '/api/context/references', identity: 'tenantAlpha', kind: 'json', note: 't_alpha 作用域——fixture 参考在 local scope，这里验证空集合形态' },
  { id: 'context-references-search', method: 'GET', path: '/api/context/references/search?q=研学', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-references-search-limited', method: 'GET', path: '/api/context/references/search?q=研学&limit=1', identity: 'tenantAlpha', kind: 'json', note: 'limit=1 截断——检索命中数多于返回数的收窄形态（seed 三份文档均含「研学」）' },
  { id: 'context-references-list-page1', method: 'GET', path: '/api/context/references?limit=2&offset=0', identity: 'tenantAlpha', kind: 'json', note: '分页第一页：updatedAt 倒序 + documentId 决胜——数组顺序敏感的排序证据（seed 三份文档确定排序）' },
  { id: 'context-references-list-page2', method: 'GET', path: '/api/context/references?limit=2&offset=2', identity: 'tenantAlpha', kind: 'json', note: '分页第二页：与第一页不重叠（同一排序游标两侧一致）' },
  { id: 'context-reference-detail-seeded', method: 'GET', path: '/api/context/references/{seededReferenceId0}', identity: 'tenantAlpha', kind: 'json', dynamic: true, note: 'seed 上传的参考文档详情——索引状态/分块计数/标签的读回' },
  { id: 'context-reference-detail', method: 'GET', path: '/api/context/references/ref_1', identity: 'tenantAlpha', kind: 'json', note: 'ref_1 在 local scope——tenant 视角 404/错误形态两侧一致' },
  { id: 'context-reference-file-missing', method: 'GET', path: '/api/context/references/ref_1/file', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-profile', method: 'GET', path: '/api/context/profile', identity: 'tenantAlpha', kind: 'json', note: 't_alpha 无 profile——空档案形态' },
  { id: 'context-overview', method: 'GET', path: '/api/context/overview', identity: 'tenantAlpha', kind: 'json' },
  { id: 'context-overview-beta', method: 'GET', path: '/api/context/overview', identity: 'tenantBeta', kind: 'json' },

  // ── planning 家族 ──
  { id: 'planning-doc', method: 'GET', path: '/api/projects/p_par_unicode/planning', identity: 'tenantAlpha', kind: 'json', note: '补种后的有效形状文档（200 级）；回放形状文档的 500 形态由 planning-doc-thin 覆盖' },
  { id: 'planning-doc-thin', method: 'GET', path: '/api/projects/p_imp_main/planning', identity: 'tenantAlpha', kind: 'json', note: '回放形状文档——活读视图组装的错误形态两侧一致（fixture 面向导入器验收，不是活读形状）' },
  { id: 'planning-doc-reborn', method: 'GET', path: '/api/projects/p_imp_reborn/planning', identity: 'tenantAlpha', kind: 'json', note: '删除后重建的版本链' },
  { id: 'planning-history', method: 'GET', path: '/api/projects/p_par_unicode/planning/history', identity: 'tenantAlphaUser', kind: 'json', note: 'history 需要用户 actor（agent 403）——带浏览器证明' },
  { id: 'planning-hub-status', method: 'GET', path: '/api/projects/p_par_unicode/planning/hub-status', identity: 'tenantAlpha', kind: 'json' },
  { id: 'planning-revision', method: 'GET', path: '/api/projects/p_imp_main/planning/revision', identity: 'tenantAlpha', kind: 'json' },
  { id: 'planning-budget-csv', method: 'GET', path: '/api/projects/p_par_unicode/planning/budget.csv', identity: 'tenantAlpha', kind: 'csv' },
  { id: 'planning-export-proposal-md', method: 'GET', path: '/api/projects/p_par_unicode/planning/export/proposal.md', identity: 'tenantAlpha', kind: 'csv', note: 'Markdown 文本逐字节（内容由数据驱动）' },
  { id: 'planning-export-proposal-docx', method: 'GET', path: '/api/projects/p_par_unicode/planning/export/proposal.docx', identity: 'tenantAlpha', kind: 'export' },
  { id: 'planning-export-budget-xlsx', method: 'GET', path: '/api/projects/p_par_unicode/planning/export/budget.xlsx', identity: 'tenantAlpha', kind: 'export' },
  { id: 'handbook-get', method: 'GET', path: '/api/projects/p_par_unicode/planning/handbooks/student', identity: 'tenantAlpha', kind: 'json' },
  { id: 'handbook-render', method: 'GET', path: '/api/projects/p_par_unicode/planning/handbooks/student/render', identity: 'tenantAlpha', kind: 'json' },
  { id: 'handbook-file-missing', method: 'GET', path: '/api/projects/p_imp_main/planning/handbooks/student/files/ed1/deadbeef', identity: 'tenantAlpha', kind: 'json' },

  // ── visual ──
  { id: 'visual-get', method: 'GET', path: '/api/projects/p_imp_main/visual', identity: 'tenantAlpha', kind: 'json' },
  { id: 'visual-get-beta', method: 'GET', path: '/api/projects/p_imp_beta/visual', identity: 'tenantBeta', kind: 'json', note: 'hero-only 项目（无 spec 行）' },

  // ── studio ──
  { id: 'studio-materials', method: 'GET', path: '/api/studio/materials', identity: 'tenantAlpha', kind: 'json' },
  { id: 'studio-background-pending', method: 'GET', path: '/api/studio/background/pending', identity: 'tenantAlpha', kind: 'json' },
  { id: 'studio-sheet', method: 'GET', path: '/api/projects/p_imp_main/studio/sheet', identity: 'tenantAlpha', kind: 'json', note: '物料行 specs.studio 形状（fixture pm_imp_1 有 rev 3）' },

  // ── 二进制文件面 ──
  { id: 'files-binary-tenant', method: 'GET', path: '/api/files/tenants/t_alpha/uploads/parity-alpha.png', identity: 'tenantAlpha', kind: 'binary', note: '租户文件——二进制 sha256/长度/content-type 三要素' },
  { id: 'files-binary-cross-tenant', method: 'GET', path: '/api/files/tenants/t_alpha/uploads/parity-alpha.png', identity: 'tenantBeta', kind: 'json', note: '跨租户读别人的文件——隔离语义两侧一致' },
  { id: 'files-binary-own-beta', method: 'GET', path: '/api/files/tenants/t_beta/uploads/parity-beta.png', identity: 'tenantBeta', kind: 'binary' },
  { id: 'files-binary-legacy-nonpublic', method: 'GET', path: '/api/files/uploads/parity-legacy.png', identity: 'tenantAlpha', kind: 'json', note: '非 public 无租户前缀路径对租户不可读（既有隔离规则）' },
  { id: 'files-binary-missing', method: 'GET', path: '/api/files/tenants/t_alpha/uploads/not-there.png', identity: 'tenantAlpha', kind: 'json' },

  // ── 写后重读（seed 写入的有效性面）──
  // 由 seeds.mjs 写入、这些探针读回；id 动态发现——用占位符，执行时从 seed 结果解析。
  { id: 'seeded-supplier-detail', method: 'GET', path: '/api/context/suppliers/{seededSupplierId}', identity: 'tenantAlphaUser', kind: 'json', dynamic: true, note: 'API 写入供应商的读回——有效形状的完整观测面' },
  { id: 'seeded-quote-impact', method: 'GET', path: '/api/context/quotes/{seededQuoteId}/impact', identity: 'tenantAlpha', kind: 'json', dynamic: true },
  { id: 'seeded-planning-after-patch', method: 'GET', path: '/api/projects/p_par_unicode/planning', identity: 'tenantAlpha', kind: 'json', note: 'PATCH 写入后的 unicode 项目策划文档' },
];

/** 探针 id 清单（catalog-probe 对照用）。 */
export function probeIds() {
  return PROBES.map((p) => p.id);
}

/**
 * 身份解析。ctx: { sessions: {jsonl, pg}, users }，side ∈ 'jsonl'|'pg'。
 * 返回 { token?, proofHeaders?(path, method, body) }。
 */
import { mintTenantJwt, mintBrowserProof } from './mint.mjs';

export function resolveIdentity(identity, ctx, side) {
  switch (identity) {
    case 'public':
      return {};
    case 'tenantAlpha':
      return { token: mintTenantJwt({ sub: 't_alpha' }) };
    case 'tenantBeta':
      return { token: mintTenantJwt({ sub: 't_beta' }) };
    case 'tenantBadSignature':
      return { token: mintTenantJwt({ sub: 't_alpha', badSignature: true }) };
    case 'tenantGarbageJwt':
      return { token: `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from('not json at all').toString('base64url')}.deadbeef` };
    case 'tenantReadonly':
      return { token: mintTenantJwt({ sub: 't_alpha', scope: 'study:read' }) };
    case 'tenantAlphaUser': {
      // 浏览器证明逐请求铸造（绑定 method/path/字节、75 秒、一次性 nonce）。
      return {
        token: mintTenantJwt({ sub: 't_alpha' }),
        prove(method, path, type, bodyBytes) {
          return mintBrowserProof({ tenant: 't_alpha', inst: 'inst_pgparity_test', method, path, type, bodyBytes });
        },
      };
    }
    case 'u_f1':
    case 'u_f2':
    case 'u_f3': {
      const sess = ctx.sessions[side][identity];
      if (!sess) throw new Error(`没有 ${identity} 在 ${side} 侧的会话`);
      return { token: sess.token };
    }
    default:
      throw new Error(`未知身份 ${identity}`);
  }
}
