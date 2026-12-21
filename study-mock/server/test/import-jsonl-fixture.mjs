/**
 * 导入器验收用的合成快照：覆盖评审要求的全部数据形态。
 *
 * 覆盖清单（评审验收标准 3/5 逐条对应）：
 * - 多租户（t_alpha / t_beta）、legacy（无 tenantId 的项目、schemaVersion 0 的模板）；
 * - 相同 id 不同 scope 的上下文实体；
 * - 项目与物料：追加、单改、批改、删行、整项目删除；
 * - 模板：官方种子 + 用户模板 + 已删除模板 + legacy 规范化；
 * - 素材：父子文件夹、回收站、purging、已彻底清除（deleteAsset/deleteFolder）；
 * - 工作区：成员（含未加入的 invited）、已接受邀请、待接受邀请、已过期邀请、删空间连带清除；
 * - 策划：多版本历史、删除后重建；
 * - 上下文：多版本报价（1 分 / 0 分 free / 待询价 / 大额安全整数）、引用快照、小数数量；
 * - 视觉：spec 增量、hero 设置与清空、hero-only、整份删除。
 *
 * 同时返回一份「独立预期」清单（不经过回放器，纯手写），供测试做独立核对。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const T0 = 1735689600000; // 2025-01-01T00:00:00.000Z
const D = 86_400_000;

const line = (obj) => JSON.stringify(obj);
export const encode = (lines) => lines.map(line).join('\n') + '\n';

/** 目标库需要预置的可信测试用户（工作区引用）。 */
export const TRUSTED_USERS = [
  { id: 'u_imp_owner', phone: '13800001001', name: '导入验收-拥有者' },
  { id: 'u_imp_member', phone: '13800001002', name: '导入验收-成员' },
  { id: 'u_imp_third', phone: '13800001003', name: '导入验收-第三人' },
];

export function buildSnapshot() {
  // ---------- projects.jsonl ----------
  const mainProject = {
    projectId: 'p_imp_main', userId: 'u_imp_owner', tenantId: 't_alpha', workspaceId: 'ws_imp_team',
    anonKey: null, name: '验收项目·春游', school: '验收实验小学', theme: '自然探索',
    activityDate: '2026-04-18', location: '验收植物园', audience: '四年级', headcount: 96,
    courses: ['植物观察', '自然笔记'], logoUploadId: null, brandColor: '#226644',
    extra: { source: 'import-fixture' }, status: 'active', createdAt: T0, updatedAt: T0,
  };
  const row1 = { id: 'pm_imp_1', materialId: 'poster', quantity: 2, specs: { size: 'a3', studio: { rev: 3 } }, status: 'done', taskId: null, assetId: 'a_imp_poster', createdAt: T0, updatedAt: T0 };
  const row2 = { id: 'pm_imp_2', materialId: 'banner', quantity: 1, specs: { size: '800x70' }, status: 'pending', taskId: null, assetId: null, createdAt: T0 + 1, updatedAt: T0 + 1 };
  const rowGone = { id: 'pm_imp_gone', materialId: 'sign', quantity: 5, specs: {}, status: 'pending', taskId: null, assetId: null, createdAt: T0 + 2, updatedAt: T0 + 2 };
  const legacyProject = {
    projectId: 'p_imp_legacy', userId: 'u_imp_third', workspaceId: null, anonKey: 'anon-legacy-1',
    name: '旧数据项目', school: null, theme: null, activityDate: null, location: null, audience: null,
    headcount: null, courses: [], logoUploadId: null, brandColor: null, extra: {}, status: 'archived',
    createdAt: T0 - 10 * D, updatedAt: T0 - 10 * D,
    // 注意：没有 tenantId —— legacy 记录，回放后应为 null。
  };
  const betaProject = {
    projectId: 'p_imp_beta', userId: null, tenantId: 't_beta', workspaceId: null, anonKey: null,
    name: '乙租户项目', school: '乙租户学校', theme: '科技研学', activityDate: '2026-05-01',
    location: null, audience: null, headcount: 40, courses: [], logoUploadId: null, brandColor: null,
    extra: {}, status: 'active', createdAt: T0 + D, updatedAt: T0 + D,
  };
  const projectsJsonl = encode([
    { kind: 'create', projectId: 'p_imp_main', at: T0, record: mainProject, materials: [row1, row2, rowGone] },
    // 单改：数量与规格
    { kind: 'patch', projectId: 'p_imp_main', at: T0 + 10, materialPatch: { rowId: 'pm_imp_1', patch: { quantity: 3 } } },
    // 批改：两行一起改
    { kind: 'patch', projectId: 'p_imp_main', at: T0 + 20, materialPatches: [
      { rowId: 'pm_imp_1', patch: { status: 'done', assetId: 'a_imp_poster' } },
      { rowId: 'pm_imp_2', patch: { specs: { size: '800x70', note: '验收批注' } } },
    ] },
    // 删行
    { kind: 'patch', projectId: 'p_imp_main', at: T0 + 30, materialDelete: { rowId: 'pm_imp_gone' } },
    // 追加一行
    { kind: 'patch', projectId: 'p_imp_main', at: T0 + 40, materials: [
      { id: 'pm_imp_3', materialId: 'badge', quantity: 100, specs: {}, status: 'pending', taskId: null, assetId: null, createdAt: T0 + 40, updatedAt: T0 + 40 },
    ] },
    // 项目字段 patch
    { kind: 'patch', projectId: 'p_imp_main', at: T0 + 50, patch: { headcount: 97, updatedAt: T0 + 50 } },
    { kind: 'create', projectId: 'p_imp_legacy', at: T0 - 10 * D, record: legacyProject, materials: [] },
    { kind: 'create', projectId: 'p_imp_beta', at: T0 + D, record: betaProject, materials: [] },
    // 已删除项目：先建后删，不应存活
    { kind: 'create', projectId: 'p_imp_deleted', at: T0, record: { ...mainProject, projectId: 'p_imp_deleted', tenantId: 't_alpha', name: '被删项目' }, materials: [
      { id: 'pm_imp_dead', materialId: 'poster', quantity: 1, specs: {}, status: 'pending', taskId: null, assetId: null, createdAt: T0, updatedAt: T0 },
    ] },
    { kind: 'delete', projectId: 'p_imp_deleted', at: T0 + 100 },
    // 已删除项目的迟到补丁：回放时空操作，不应复活
    { kind: 'patch', projectId: 'p_imp_deleted', at: T0 + 110, patch: { name: '不应出现' } },
    // 空行之外的「同 id 重建」：删除后又用同 id 创建（合法存活）
    { kind: 'create', projectId: 'p_imp_reborn', at: T0, record: { ...mainProject, projectId: 'p_imp_reborn', tenantId: 't_alpha', name: '重建前' }, materials: [] },
    { kind: 'delete', projectId: 'p_imp_reborn', at: T0 + 5 },
    { kind: 'create', projectId: 'p_imp_reborn', at: T0 + 6, record: { ...mainProject, projectId: 'p_imp_reborn', tenantId: 't_alpha', name: '重建后的项目', createdAt: T0 + 6, updatedAt: T0 + 6 }, materials: [] },
  ]);

  // ---------- templates.jsonl ----------
  const seedTemplate = {
    id: 'seed_poster_nature', title: '自然探索海报（官方）', materialId: 'poster', theme: '自然探索', style: '自然编辑插画',
    compositionNotes: '大面积留白', textSlots: [{ key: 'title', label: '主标题', defaultText: '', maxChars: 20 }],
    referenceImages: [{ src: '/study/template-refs/poster/ref-a.jpeg', sourceUrl: 'https://example.com/work/1', author: '原作者', sourceName: '站酷', capturedAt: '2026-01-01', note: '留白好' }],
    origin: 'seed', schemaVersion: 1, previewTaskId: null, userId: null, tenantId: null, workspaceId: null, anonKey: null,
    createdAt: T0 - 30 * D, updatedAt: T0 - 30 * D,
  };
  const userTemplate = {
    id: 'tpl_imp_user1', title: '用户自定义条幅', materialId: 'banner', theme: '红色教育', style: '复古户外',
    compositionNotes: '', textSlots: [], referenceImages: [], origin: 'user', schemaVersion: 1,
    previewTaskId: null, userId: 'u_imp_owner', tenantId: 't_alpha', workspaceId: 'ws_imp_team', anonKey: null,
    createdAt: T0, updatedAt: T0,
  };
  const legacyV0Template = {
    // schemaVersion 0 的旧形状：中文物料名 + prompt 字段 —— 规范化后 materialId=poster / schemaVersion=1
    id: 'tpl_imp_legacy', material: '海报', prompt: '旧提示词内容', title: '旧模板',
    theme: '自然探索', style: '', textSlots: [], schemaVersion: 0, origin: 'user',
    userId: 'u_imp_third', createdAt: T0 - 20 * D, updatedAt: T0 - 20 * D,
  };
  const templatesJsonl = encode([
    { kind: 'put', id: seedTemplate.id, at: T0 - 30 * D, record: seedTemplate },
    { kind: 'put', id: userTemplate.id, at: T0, record: userTemplate },
    { kind: 'put', id: legacyV0Template.id, at: T0 - 20 * D, record: legacyV0Template },
    // 模板更新（同 id 后写覆盖）
    { kind: 'put', id: userTemplate.id, at: T0 + 60, record: { ...userTemplate, title: '用户自定义条幅·改', updatedAt: T0 + 60 } },
    // 删除的用户模板
    { kind: 'put', id: 'tpl_imp_dead', at: T0, record: { ...userTemplate, id: 'tpl_imp_dead', title: '被删模板' } },
    { kind: 'delete', id: 'tpl_imp_dead', at: T0 + 70 },
  ]);

  // ---------- assets.jsonl ----------
  const folderRoot = { id: 'af_imp_root', name: '验收根文件夹', parentId: null, ownerUserId: 'u_imp_owner', tenantId: 't_alpha', createdAt: new Date(T0).toISOString() };
  const folderChild = { id: 'af_imp_child', name: '子文件夹', parentId: 'af_imp_root', ownerUserId: 'u_imp_owner', tenantId: 't_alpha', createdAt: new Date(T0 + 1).toISOString() };
  const assetBase = {
    kind: 'upload', filename: '验收图.png', contentType: 'image/png', mediaKind: 'image', size: 12345,
    width: 1024, height: 768, tags: ['验收', '海报'], ownerUserId: 'u_imp_owner', tenantId: 't_alpha',
    workspaceId: null, projectId: 'p_imp_main', materialId: 'poster', materialRowId: 'pm_imp_1',
    attachmentId: null, source: 'agent', trashedAt: null,
  };
  const assetsJsonl = encode([
    { folder: folderRoot },
    { asset: { ...assetBase, id: 'a_imp_inroot', folderId: 'af_imp_root', createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString() } },
    // 子文件夹后建
    { folder: folderChild },
    // 移入子文件夹 + 打标签（整记录重写）
    { asset: { ...assetBase, id: 'a_imp_poster', folderId: 'af_imp_child', createdAt: new Date(T0 + 2).toISOString(), updatedAt: new Date(T0 + 3).toISOString() } },
    // 回收站素材
    { asset: { ...assetBase, id: 'a_imp_trashed', folderId: 'af_imp_root', trashedAt: new Date(T0 + 4).toISOString(), createdAt: new Date(T0 + 2).toISOString(), updatedAt: new Date(T0 + 4).toISOString() } },
    // purging 素材（回收站清除过程中）
    { asset: { ...assetBase, id: 'a_imp_purging', folderId: 'af_imp_root', purging: true, trashedAt: new Date(T0 + 4).toISOString(), createdAt: new Date(T0 + 2).toISOString(), updatedAt: new Date(T0 + 5).toISOString() } },
    // 彻底删除的素材与文件夹：先建后删，不存活
    { asset: { ...assetBase, id: 'a_imp_gone', folderId: null, createdAt: new Date(T0).toISOString(), updatedAt: new Date(T0).toISOString() } },
    { deleteAsset: 'a_imp_gone' },
    { folder: { id: 'af_imp_gone', name: '被删文件夹', parentId: null, ownerUserId: 'u_imp_owner', createdAt: new Date(T0).toISOString() } },
    { deleteFolder: 'af_imp_gone' },
    // 乙租户素材（无文件夹）
    { asset: { ...assetBase, id: 'a_imp_beta', folderId: null, ownerUserId: null, tenantId: 't_beta', projectId: 'p_imp_beta', createdAt: new Date(T0 + D).toISOString(), updatedAt: new Date(T0 + D).toISOString() } },
  ]);

  // ---------- workspaces.jsonl ----------
  const wsTeam = {
    id: 'ws_imp_team', name: '验收团队空间', ownerUserId: 'u_imp_owner', kind: 'team',
    brandColor: '#112233', logoAssetId: null, plan: 'free', createdAt: T0, updatedAt: T0,
  };
  const wsPersonal = {
    id: 'ws_imp_personal', name: '导入验收-拥有者的个人空间', ownerUserId: 'u_imp_owner', kind: 'personal',
    brandColor: null, logoAssetId: null, plan: 'free', createdAt: T0 - D, updatedAt: T0 - D,
  };
  const memberOwner = { workspaceId: 'ws_imp_team', userId: 'u_imp_owner', role: 'owner', status: 'active', invitedBy: null, joinedAt: T0, createdAt: T0, updatedAt: T0 };
  const memberEditor = { workspaceId: 'ws_imp_team', userId: 'u_imp_member', role: 'editor', status: 'active', invitedBy: 'u_imp_owner', joinedAt: T0 + D, createdAt: T0 + D, updatedAt: T0 + D };
  const memberInvited = { workspaceId: 'ws_imp_team', userId: 'u_imp_third', role: 'viewer', status: 'invited', invitedBy: 'u_imp_owner', joinedAt: null, createdAt: T0 + 2 * D, updatedAt: T0 + 2 * D };
  const inviteAccepted = {
    id: 'wsi_imp_accepted', workspaceId: 'ws_imp_team', phone: '13800001002', role: 'editor',
    tokenHash: 'hash-accepted-fixture', invitedBy: 'u_imp_owner', expiresAt: T0 + 30 * D,
    acceptedAt: T0 + D, acceptedBy: 'u_imp_member', createdAt: T0,
  };
  const invitePending = {
    id: 'wsi_imp_pending', workspaceId: 'ws_imp_team', phone: '13800001009', role: 'viewer',
    tokenHash: 'hash-pending-fixture', invitedBy: 'u_imp_owner', expiresAt: T0 + 30 * D,
    acceptedAt: null, acceptedBy: null, createdAt: T0 + D,
  };
  const inviteExpired = {
    id: 'wsi_imp_expired', workspaceId: 'ws_imp_team', phone: '13800001010', role: 'viewer',
    tokenHash: 'hash-expired-fixture', invitedBy: 'u_imp_owner', expiresAt: T0 - D,
    acceptedAt: null, acceptedBy: null, createdAt: T0 - 2 * D,
  };
  const workspacesJsonl = encode([
    { kind: 'workspace', at: T0 - D, workspace: wsPersonal },
    { kind: 'workspace', at: T0, workspace: wsTeam },
    { kind: 'workspacePatch', at: T0 + 3, id: 'ws_imp_team', patch: { name: '验收团队空间·改', updatedAt: T0 + 3 } },
    { kind: 'member', at: T0, member: memberOwner },
    { kind: 'member', at: T0 + D, member: memberEditor },
    { kind: 'member', at: T0 + 2 * D, member: memberInvited },
    // 被移除的成员：先加后删
    { kind: 'member', at: T0, member: { ...memberEditor, userId: 'u_imp_gone_member', role: 'viewer' } },
    { kind: 'memberDelete', at: T0 + 5 * D, workspaceId: 'ws_imp_team', userId: 'u_imp_gone_member' },
    { kind: 'invite', at: T0, invite: inviteAccepted },
    // 接受邀请走 inviteAccept 事件
    { kind: 'inviteAccept', at: T0 + D, id: 'wsi_imp_accepted', userId: 'u_imp_member', acceptedAt: T0 + D },
    { kind: 'invite', at: T0 + D, invite: invitePending },
    { kind: 'invite', at: T0 - 2 * D, invite: inviteExpired },
    // 被删空间：连带成员与邀请消失
    { kind: 'workspace', at: T0, workspace: { ...wsTeam, id: 'ws_imp_dead', name: '被删空间', ownerUserId: 'u_imp_third' } },
    { kind: 'member', at: T0, member: { workspaceId: 'ws_imp_dead', userId: 'u_imp_third', role: 'owner', status: 'active', invitedBy: null, joinedAt: T0, createdAt: T0, updatedAt: T0 } },
    { kind: 'invite', at: T0, invite: { ...invitePending, id: 'wsi_imp_dead', workspaceId: 'ws_imp_dead', tokenHash: 'hash-dead-fixture' } },
    { kind: 'workspaceDelete', at: T0 + 6 * D, id: 'ws_imp_dead' },
  ]);

  // ---------- planning.jsonl ----------
  const budgetItems = [
    // 1 分单价 × 小数数量（2500 千分之一 = 2.5）：2500 × 33 / 1000 半数进位 = 83 分
    { itemId: 'bi_imp_bus', category: 'transport', name: '大巴车', resourceId: null, quantityMilli: 2500, unit: '车天', unitPriceMinor: 33, priceSource: 'quote', validUntil: '2026-04-01', note: null, source: 'user',
      hubRef: { supplierId: 'sup_alpha_1', serviceId: 'svc_alpha_1', quoteId: 'q_alpha_1', quoteRevision: 2, snapshot: { supplierName: '甲供应商', serviceName: '33 座大巴', billingUnit: '车天', priceState: 'priced', amountMinor: 33, priceSource: 'quote', validUntil: '2026-04-01', status: 'confirmed', takenAt: T0 } } },
    // 未核价：unitPriceMinor null —— 不是 0
    { itemId: 'bi_imp_ticket', category: 'base', name: '基地门票', resourceId: null, quantityMilli: 97000, unit: '人次', unitPriceMinor: null, priceSource: 'estimate', validUntil: null, note: null, source: 'agent' },
    // 0 元（免费但经确认）
    { itemId: 'bi_imp_free', category: 'other', name: '讲解器', resourceId: null, quantityMilli: 1000, unit: '套', unitPriceMinor: 0, priceSource: 'confirmed', validUntil: null, note: null, source: 'user' },
    // 大额安全整数
    { itemId: 'bi_imp_big', category: 'lodging', name: '大额住宿费', resourceId: null, quantityMilli: 1000, unit: '批', unitPriceMinor: 999999999999, priceSource: 'contract', validUntil: null, note: null, source: 'user' },
    // 1 分
    { itemId: 'bi_imp_cent', category: 'materials', name: '一分钱物料', resourceId: null, quantityMilli: 1000, unit: '份', unitPriceMinor: 1, priceSource: 'actual', validUntil: null, note: null, source: 'user' },
  ];
  const reqValue = (value, source = 'user', status = 'confirmed') => ({ value, source, sourceRef: null, status, updatedAt: T0 });
  const planningDoc = (revision, updatedAt, extras = {}) => ({
    projectId: 'p_imp_main', tenantId: 't_alpha', revision, updatedAt, updatedBy: revision === 1 ? 'user' : 'agent',
    requirements: {
      school: reqValue('验收实验小学'), students: reqValue(97), teachers: reqValue(6),
      budgetPerHead: reqValue(35000, 'user', 'pending'), budgetBasis: reqValue('students'),
    },
    budgetItems,
    confirmedStages: {}, ahead: null,
    ...extras,
  });
  const planningJsonl = encode([
    { kind: 'put', projectId: 'p_imp_main', doc: planningDoc(1, T0) },
    { kind: 'put', projectId: 'p_imp_main', doc: planningDoc(2, T0 + D) },
    { kind: 'put', projectId: 'p_imp_main', doc: planningDoc(3, T0 + 2 * D) },
    // 删除后重建：rev1/rev2 → delete → rev1/rev2（重建版本独立）
    { kind: 'put', projectId: 'p_imp_reborn', doc: { ...planningDoc(1, T0), projectId: 'p_imp_reborn' } },
    { kind: 'put', projectId: 'p_imp_reborn', doc: { ...planningDoc(2, T0 + 100), projectId: 'p_imp_reborn' } },
    { kind: 'delete', projectId: 'p_imp_reborn' },
    { kind: 'put', projectId: 'p_imp_reborn', doc: { ...planningDoc(1, T0 + 200, { note: '重建' }), projectId: 'p_imp_reborn' } },
    { kind: 'put', projectId: 'p_imp_reborn', doc: { ...planningDoc(2, T0 + 300, { note: '重建' }), projectId: 'p_imp_reborn' } },
    // 彻底删除：不留任何版本
    { kind: 'put', projectId: 'p_imp_deleted', doc: { ...planningDoc(1, T0), projectId: 'p_imp_deleted' } },
    { kind: 'delete', projectId: 'p_imp_deleted' },
  ]);

  // ---------- context.jsonl ----------
  const supplierAlpha = {
    supplierId: 'sup_alpha_1', name: '甲供应商', categories: ['transport'], tags: [], phones: ['02100000000'],
    contactRedacted: false, serviceRegions: '华东', qualifications: [], commercial: { payment: null, prepay: null, cancellation: null },
    registry: { taxId: null, bankName: null, bankAccount: null, legalPerson: null, otherCode: null },
    purpose: '交通', discounts: null, history: null, note: null, revision: 1,
    createdAt: T0, updatedAt: T0, source: { kind: 'manual', batchId: null },
  };
  const serviceAlpha = {
    serviceId: 'svc_alpha_1', supplierId: 'sup_alpha_1', name: '33 座大巴', billingUnit: 'per_vehicle_day',
    capacity: 33, capacityNote: null, durationMinutes: null, ageGroups: [], note: null, revision: 1,
    createdAt: T0, updatedAt: T0,
  };
  const quoteAlpha = {
    quoteId: 'q_alpha_1', serviceId: 'svc_alpha_1', supplierId: 'sup_alpha_1', audience: 'general', season: 'spring',
    revisions: [
      // 第一版：待询价
      { revision: 1, priceState: 'pending_inquiry', amountMinor: null, priceSource: 'reference', inquiredAt: null, validFrom: null, validUntil: null, status: 'pending', note: null, createdAt: T0, createdBy: 'import', batchId: null },
      // 第二版：33 分
      { revision: 2, priceState: 'priced', amountMinor: 33, priceSource: 'quote', inquiredAt: '2026-01-05', validFrom: null, validUntil: '2026-04-01', status: 'confirmed', note: null, createdAt: T0 + 100, createdBy: 'user', batchId: null },
      // 第三版：1 分（边界）
      { revision: 3, priceState: 'priced', amountMinor: 1, priceSource: 'quote', inquiredAt: '2026-01-06', validFrom: null, validUntil: null, status: 'pending', note: null, createdAt: T0 + 200, createdBy: 'user', batchId: null },
      // 第四版：0 分免费
      { revision: 4, priceState: 'free', amountMinor: 0, priceSource: 'quote', inquiredAt: '2026-01-07', validFrom: null, validUntil: null, status: 'confirmed', note: null, createdAt: T0 + 300, createdBy: 'user', batchId: null },
      // 第五版：大额安全整数
      { revision: 5, priceState: 'priced', amountMinor: 999999999999, priceSource: 'contract', inquiredAt: '2026-01-08', validFrom: null, validUntil: null, status: 'confirmed', note: null, createdAt: T0 + 400, createdBy: 'user', batchId: null },
      // 第六版：zero_unverified（导入来的 0 元，未经核实）
      { revision: 6, priceState: 'zero_unverified', amountMinor: 0, priceSource: 'reference', inquiredAt: null, validFrom: null, validUntil: null, status: 'pending', note: '导入', createdAt: T0 + 500, createdBy: 'import', batchId: 'batch_imp_1' },
    ],
  };
  const contextJsonl = encode([
    { op: 'put', scope: 'tenant:t_alpha', kind: 'supplier', id: 'sup_alpha_1', rev: 1, at: T0, record: supplierAlpha },
    { op: 'put', scope: 'tenant:t_alpha', kind: 'supplier', id: 'sup_alpha_1', rev: 2, at: T0 + 100, record: { ...supplierAlpha, revision: 2, note: '第二版备注' } },
    // 相同 id 不同 scope —— 独立两行
    { op: 'put', scope: 'tenant:t_beta', kind: 'supplier', id: 'sup_alpha_1', rev: 1, at: T0, record: { ...supplierAlpha, name: '乙租户同名供应商' } },
    { op: 'put', scope: 'tenant:t_alpha', kind: 'service', id: 'svc_alpha_1', rev: 1, at: T0, record: serviceAlpha },
    { op: 'put', scope: 'tenant:t_alpha', kind: 'quote', id: 'q_alpha_1', rev: 1, at: T0, record: quoteAlpha },
    { op: 'put', scope: 'tenant:t_alpha', kind: 'quote', id: 'q_alpha_1', rev: 2, at: T0 + 500, record: quoteAlpha },
    // 用户 scope + local scope
    { op: 'put', scope: 'user:u_imp_owner', kind: 'profile', id: 'profile_1', rev: 1, at: T0, record: { companyName: '验收旅行社' } },
    { op: 'put', scope: 'local', kind: 'reference', id: 'ref_1', rev: 1, at: T0, record: { title: '参考方案', segments: ['第一段', '第二段'] } },
    { op: 'put', scope: 'local', kind: 'chunks', id: 'chk_1', rev: 1, at: T0, record: { chunks: ['甲', '乙', '丙'] } },
    { op: 'put', scope: 'tenant:t_alpha', kind: 'import', id: 'batch_imp_1', rev: 1, at: T0, record: { sheet: 'Sheet1', rows: 3 } },
    // 已删除实体：先建后删
    { op: 'put', scope: 'tenant:t_alpha', kind: 'supplier', id: 'sup_gone', rev: 1, at: T0, record: { ...supplierAlpha, supplierId: 'sup_gone', name: '被删供应商' } },
    { op: 'del', scope: 'tenant:t_alpha', kind: 'supplier', id: 'sup_gone' },
  ]);

  // ---------- visual.jsonl ----------
  const visualSpec = (revision, updatedAt) => ({
    projectId: 'p_imp_main', tenantId: 't_alpha', revision, updatedAt, source: 'ai',
    primaryColor: '#226644', secondaryColor: '#ffffff', accentColor: '#ffcc00',
    illustrationStyle: '扁平插画', coreElements: ['树叶', '放大镜', '脚印'], titleStyle: '手写体',
    forbiddenElements: ['二维码'],
  });
  const visualJsonl = encode([
    // spec 增量两版 + hero 设置 + hero 清空 + 再设
    { kind: 'spec', projectId: 'p_imp_main', spec: visualSpec(1, T0) },
    { kind: 'spec', projectId: 'p_imp_main', spec: visualSpec(2, T0 + D) },
    { kind: 'hero', projectId: 'p_imp_main', hero: { assetId: 'a_imp_poster', url: '/api/files/x', specRevision: 2, setAt: T0 + 2 * D } },
    { kind: 'hero', projectId: 'p_imp_main', hero: null },
    { kind: 'hero', projectId: 'p_imp_main', hero: { assetId: 'a_imp_poster', url: '/api/files/y', specRevision: 2, setAt: T0 + 3 * D } },
    // hero-only 项目：没有 spec 行（spec_revision 应为 0，租户按项目补齐）
    { kind: 'hero', projectId: 'p_imp_beta', hero: { assetId: 'a_imp_beta', url: '/api/files/z', specRevision: 0, setAt: T0 + 4 * D } },
    // 已删除视觉
    { kind: 'spec', projectId: 'p_imp_deleted', spec: { ...visualSpec(1, T0), projectId: 'p_imp_deleted' } },
    { kind: 'delete', projectId: 'p_imp_deleted' },
  ]);

  return {
    files: {
      'projects.jsonl': projectsJsonl,
      'templates.jsonl': templatesJsonl,
      'assets.jsonl': assetsJsonl,
      'workspaces.jsonl': workspacesJsonl,
      'planning.jsonl': planningJsonl,
      'context.jsonl': contextJsonl,
      'visual.jsonl': visualJsonl,
    },
    /** 独立预期：不经过回放器，按业务语义手写。 */
    expected: {
      projectIds: ['p_imp_main', 'p_imp_legacy', 'p_imp_beta', 'p_imp_reborn'],
      materialIdsByProject: {
        p_imp_main: ['pm_imp_1', 'pm_imp_2', 'pm_imp_3'],
        p_imp_legacy: [],
        p_imp_beta: [],
        p_imp_reborn: [],
      },
      // 主项目物料行的最终状态（单改/批改/删行/追加之后）
      mainRows: {
        pm_imp_1: { quantity: 3, status: 'done', assetId: 'a_imp_poster', specs: { size: 'a3', studio: { rev: 3 } } },
        pm_imp_2: { quantity: 1, status: 'pending', assetId: null, specs: { size: '800x70', note: '验收批注' } },
        pm_imp_3: { quantity: 100, status: 'pending', assetId: null, specs: {} },
      },
      templateIds: ['seed_poster_nature', 'tpl_imp_user1', 'tpl_imp_legacy'],
      templateTitles: { seed_poster_nature: '自然探索海报（官方）', tpl_imp_user1: '用户自定义条幅·改', tpl_imp_legacy: '旧模板' },
      legacyTemplateMaterialId: 'poster',
      legacyTemplateCompositionNotes: '旧提示词内容',
      folderIds: ['af_imp_root', 'af_imp_child'],
      assetIds: ['a_imp_inroot', 'a_imp_poster', 'a_imp_trashed', 'a_imp_purging', 'a_imp_beta'],
      trashedAssetIds: ['a_imp_trashed', 'a_imp_purging'],
      workspaceIds: ['ws_imp_personal', 'ws_imp_team'],
      memberKeys: [
        ['ws_imp_team', 'u_imp_owner'],
        ['ws_imp_team', 'u_imp_member'],
        ['ws_imp_team', 'u_imp_third'],
      ],
      inviteIds: ['wsi_imp_accepted', 'wsi_imp_pending', 'wsi_imp_expired'],
      planningCurrent: { p_imp_main: 3, p_imp_reborn: 2 },
      planningHistoryCounts: { p_imp_main: 3, p_imp_reborn: 2 },
      contextKeys: [
        ['tenant:t_alpha', 'supplier', 'sup_alpha_1'],
        ['tenant:t_beta', 'supplier', 'sup_alpha_1'],
        ['tenant:t_alpha', 'service', 'svc_alpha_1'],
        ['tenant:t_alpha', 'quote', 'q_alpha_1'],
        ['user:u_imp_owner', 'profile', 'profile_1'],
        ['local', 'reference', 'ref_1'],
        ['local', 'chunks', 'chk_1'],
        ['tenant:t_alpha', 'import', 'batch_imp_1'],
      ],
      visualProjectIds: ['p_imp_main', 'p_imp_beta'],
      visualBetaSpecRevision: 0,
      visualBetaTenant: 't_beta',
    },
  };
}

/** 把快照写入目录，返回目录路径。 */
export function writeSnapshotDir(dir) {
  mkdirSync(dir, { recursive: true });
  const snapshot = buildSnapshot();
  for (const [file, content] of Object.entries(snapshot.files)) {
    writeFileSync(join(dir, file), content);
  }
  return { dir, ...snapshot };
}
