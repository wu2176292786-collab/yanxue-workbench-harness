/**
 * 正向白名单校验器：按 Lima VM 上 pinned Docker CLI 29.10.2 的真实抓包形状
 * （test/fixtures/shapes.jsonl 记录 /tmp/shape-rec 实抓）逐字段验收。
 *
 * 设计口径（工作包 2-2 任务卡）：
 * - 不是「转发任意 HTTP 再 grep 禁词」——每个端点独立校验 method/路径/查询/正文字段；
 * - owner 是服务端固定配置，绝不接受请求自称；
 * - 合法请求是 CLI 的完整形状：字段集合显式枚举，未知字段一律拒绝——
 *   不为「兼容未知字段」放开危险面。
 *
 * 每个校验函数返回：
 *   { ok: true, body? }   —— 放行；body 存在时表示要替换原正文（重写后的）
 *   { ok: false, code, reason } —— 拒绝；reason 是稳定的机器可读拒绝码
 */

import type { ProxyConfig } from "./config.ts";
import {
  CONTAINER_ID_PATTERN,
  INSTANCE_ID_PATTERN,
  INSTANCE_NAME_PATTERN,
  LAUNCH_TOKEN_CAT_ARGV,
  REPLACE_TOKEN_SCRIPT,
  TENANT_ID_PATTERN,
  VOLUME_NAME_PATTERN,
  normalizeOwner,
} from "./shapes.ts";

export interface Verdict {
  ok: boolean;
  code?: string;
  /** 重写后的正文（JSON 对象）；undefined = 原样转发。 */
  body?: unknown;
}

const PASS: Verdict = { ok: true };
function reject(code: string): Verdict {
  return { ok: false, code };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function emptyOrNull(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

function zeroOrNull(value: unknown): boolean {
  return value === null || value === undefined || value === 0;
}

function emptyArrayOrNull(value: unknown): boolean {
  return value === null || value === undefined || (Array.isArray(value) && value.length === 0);
}

function emptyObjectOrNull(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (isPlainObject(value) && Object.keys(value).length === 0)
  );
}

/** 请求路径解析：剥版本前缀，拒绝歧义形态。返回 null = 拒绝。 */
export function normalizePath(
  rawPath: string,
): { path: string; query: URLSearchParams } | null {
  if (!rawPath.startsWith("/")) return null;
  const qIndex = rawPath.indexOf("?");
  const pathPart = qIndex >= 0 ? rawPath.slice(0, qIndex) : rawPath;
  const queryPart = qIndex >= 0 ? rawPath.slice(qIndex + 1) : "";
  // 编码歧义：%2f/%2e/反斜杠/控制字符一律拒绝，不做「善意解码」。
  if (/%2f|%5c|%00/i.test(pathPart)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathPart);
  } catch {
    return null;
  }
  if (/[^\x20-\x7e]/.test(decoded)) return null;
  if (decoded.includes("\\") || decoded.includes("\0")) return null;
  // 段级规范化：空段（重复斜杠）、`.`、`..` 一律拒绝。
  const segments = decoded.split("/");
  for (const segment of segments) {
    if (segment === "." || segment === "..") return null;
  }
  if (segments.some((segment, index) => index > 0 && segment === "" && index < segments.length - 1)) {
    return null;
  }
  // 版本前缀：/vX.Y/... 前缀剥掉。注意只把 v+数字 开头的段当版本——
  // /volumes 是合法端点不是版本前缀（首个版本后才发现的实证坑）。
  let path = decoded;
  if (/^\/v\d/.test(path)) {
    const match = /^\/v(\d+)\.(\d+)(\/|$)/.exec(path);
    if (!match) return null;
    const major = Number(match[1]);
    const minor = Number(match[2]);
    if (major !== 1 || minor < 24 || minor > 99) return null;
    path = path.slice(match[0].length - 1);
    if (!path.startsWith("/")) path = `/${path}`;
  }
  if (path.length > 1 && path.endsWith("/")) return null;
  return { path, query: new URLSearchParams(queryPart) };
}

/** 目标标识（容器 ID/名称、exec id、卷名）的形态检查。 */
export function cleanTargetId(raw: string): string | null {
  if (raw.length === 0 || raw.length > 128) return null;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(raw)) return null;
  return raw;
}

function queryKeys(query: URLSearchParams, allowed: string[]): boolean {
  const keys = new Set<string>();
  for (const key of query.keys()) keys.add(key);
  return [...keys].every((key) => allowed.includes(key));
}

// ────────────────────────────────────────────────────────────────────────────
// containers/create —— 最危险入口：全字段枚举校验 + 强制覆盖。
// ────────────────────────────────────────────────────────────────────────────

const TOP_KEYS = new Set([
  "AttachStderr", "AttachStdin", "AttachStdout", "Cmd", "Domainname", "Entrypoint",
  "Env", "HostConfig", "Hostname", "Image", "Labels", "NetworkingConfig", "OpenStdin",
  "StdinOnce", "Tty", "User", "Volumes", "WorkingDir",
]);

const HOST_KEYS = new Set([
  "AutoRemove", "Binds", "BlkioDeviceReadBps", "BlkioDeviceReadIOps", "BlkioDeviceWriteBps",
  "BlkioDeviceWriteIOps", "BlkioWeight", "BlkioWeightDevice", "CapAdd", "CapDrop", "Cgroup",
  "CgroupParent", "CgroupnsMode", "ConsoleSize", "ContainerIDFile", "CpuCount", "CpuPercent",
  "CpuPeriod", "CpuQuota", "CpuRealtimePeriod", "CpuRealtimeRuntime", "CpuShares", "CpusetCpus",
  "CpusetMems", "DeviceCgroupRules", "DeviceRequests", "Devices", "Dns", "DnsOptions", "DnsSearch",
  "ExtraHosts", "GroupAdd", "IOMaximumBandwidth", "IOMaximumIOps", "IpcMode", "Isolation", "Links",
  "LogConfig", "MaskedPaths", "Memory", "MemoryReservation", "MemorySwap", "MemorySwappiness",
  "NanoCpus", "NetworkMode", "OomKillDisable", "OomScoreAdj", "PidMode", "PidsLimit",
  "PortBindings", "Privileged", "PublishAllPorts", "ReadonlyPaths", "ReadonlyRootfs",
  "RestartPolicy", "Runtime", "SecurityOpt", "ShmSize", "Tmpfs", "UTSMode", "Ulimits",
  "UsernsMode", "VolumeDriver", "VolumesFrom",
]);

const MANAGED_LABEL = "yx.spawner.managed";
const OWNER_LABEL = "yx.spawner.owner";
const INSTANCE_LABEL = "yx.instance-id";
const TENANT_LABEL = "yx.tenant-id";
const PREWARM_LABEL = "yx.prewarm";
/** Compose 系统标签前缀：伪造它可冒充其他 compose 项目的成员。 */
const FORBIDDEN_LABEL_PREFIXES = ["com.docker.compose.", "com.docker.swarm.", "com.docker.stack."];

export function validateContainerCreate(
  rawBody: unknown,
  nameQuery: string | null,
  config: ProxyConfig,
): Verdict {
  if (!isPlainObject(rawBody)) return reject("create_body_not_object");
  for (const key of Object.keys(rawBody)) {
    if (!TOP_KEYS.has(key)) return reject(`create_unknown_top_key`);
  }
  const host = rawBody.HostConfig;
  if (!isPlainObject(host)) return reject("create_hostconfig_missing");
  for (const key of Object.keys(host)) {
    if (!HOST_KEYS.has(key)) return reject(`create_unknown_host_key`);
  }

  // ── 镜像允许集 ──
  const image = rawBody.Image;
  if (typeof image !== "string" || !config.allowedImages.includes(image)) {
    return reject("create_image_not_allowed");
  }

  // ── 名称与实例标签一致性 ──
  if (!nameQuery || !INSTANCE_NAME_PATTERN.test(nameQuery)) return reject("create_name_invalid");
  const instanceId = nameQuery.slice("yx-inst-".length);
  if (!INSTANCE_ID_PATTERN.test(instanceId)) return reject("create_name_invalid");

  const labels = rawBody.Labels;
  if (!isPlainObject(labels)) return reject("create_labels_missing");
  for (const [key, value] of Object.entries(labels)) {
    if (typeof value !== "string") return reject("create_label_value_type");
    if (key === "yx.spawner.historical" || key === "yx.study-profile" || key === "yx.tenant-token-file") return reject("create_image_label_override");
    for (const prefix of FORBIDDEN_LABEL_PREFIXES) {
      if (key.startsWith(prefix)) return reject("create_label_forbidden_prefix");
    }
  }
  if (labels[MANAGED_LABEL] !== "true") return reject("create_label_managed");
  // owner 不接受请求自称：若提供了必须恰好是服务端 owner，缺失由代理补齐——
  // 真正决定权在代理重写（下面强制覆盖），这里是防止「写了假 owner 还成功」的歧义。
  if (labels[OWNER_LABEL] !== undefined && labels[OWNER_LABEL] !== config.owner) {
    return reject("create_label_owner_mismatch");
  }
  if (labels[INSTANCE_LABEL] !== instanceId) return reject("create_label_instance_mismatch");
  // 上面已逐值校验 typeof value === "string"，这里向编译器收窄。
  const stringLabels = labels as Record<string, string>;
  const tenant = stringLabels[TENANT_LABEL];
  const prewarm = stringLabels[PREWARM_LABEL];
  const adopted = stringLabels["yx.adopted-tenant-id"];
  if (adopted !== undefined && (prewarm !== "true" || !TENANT_ID_PATTERN.test(adopted))) {
    return reject("create_label_adoption_invalid");
  }
  if (tenant !== undefined && prewarm !== undefined) return reject("create_label_tenant_prewarm_both");
  if (tenant !== undefined && !TENANT_ID_PATTERN.test(tenant)) return reject("create_label_tenant_invalid");
  if (prewarm !== undefined && prewarm !== "true") return reject("create_label_prewarm_invalid");
  if (tenant === undefined && prewarm !== "true") return reject("create_label_tenant_missing");

  // ── 顶层运行身份：不可覆盖镜像默认 ──
  if (!emptyOrNull(rawBody.User)) return reject("create_user_override");
  if (rawBody.Cmd !== null && rawBody.Cmd !== undefined) return reject("create_cmd_override");
  if (rawBody.Entrypoint !== null && rawBody.Entrypoint !== undefined) return reject("create_entrypoint_override");
  if (!emptyOrNull(rawBody.Hostname)) return reject("create_hostname");
  if (!emptyOrNull(rawBody.Domainname)) return reject("create_domainname");
  if (!emptyOrNull(rawBody.WorkingDir)) return reject("create_workingdir");
  if (!emptyObjectOrNull(rawBody.Volumes)) return reject("create_volumes_declared");
  if (rawBody.Tty === true) return reject("create_tty");
  if (rawBody.AttachStdin === true || rawBody.OpenStdin === true || rawBody.StdinOnce === true) {
    return reject("create_stdin_attached");
  }

  // ── Env：数组 KEY=VALUE，键合法、无 Docker 控制变量、总大小限额 ──
  // 抓包实证：CLI 不带 --env-file 时发送 Env:null（不是省略也不是 []），
  // 语义等同空数组；spawner 真实路径总是带 env-file 所以总是数组。
  const env = rawBody.Env;
  if (env !== null && env !== undefined && !Array.isArray(env)) return reject("create_env_type");
  let totalBytes = 0;
  const seenKeys = new Set<string>();
  for (const entry of Array.isArray(env) ? env : []) {
    if (typeof entry !== "string") return reject("create_env_entry_type");
    const eq = entry.indexOf("=");
    if (eq <= 0) return reject("create_env_entry_shape");
    const key = entry.slice(0, eq);
    if (key === "YX_EXPERT_PROFILE") return reject("create_image_profile_override");
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return reject("create_env_key_invalid");
    if (seenKeys.has(key)) return reject("create_env_key_duplicate");
    seenKeys.add(key);
    if (/^DOCKER_|^BUILDKIT|^COMPOSE_/i.test(key)) return reject("create_env_docker_control");
    totalBytes += Buffer.byteLength(entry, "utf8") + 1;
  }
  if (adopted !== undefined && (!Array.isArray(env) || !env.includes(`YX_TENANT_ID=${adopted}`))) {
    return reject("create_adopted_tenant_mismatch");
  }
  const expectedTenant = adopted ?? tenant ?? "__prewarm__";
  if (Array.isArray(env)) {
    const production = env.includes("YX_STUDY_PRODUCTION=1");
    if ((production || seenKeys.has("YX_TENANT_ID")) && !env.includes(`YX_TENANT_ID=${expectedTenant}`)) {
      return reject("create_tenant_identity");
    }
    if ((production || seenKeys.has("YX_INSTANCE_ID")) && !env.includes(`YX_INSTANCE_ID=${instanceId}`)) {
      return reject("create_instance_identity");
    }
  }
  if (totalBytes > config.envTotalBytesMax) return reject("create_env_too_large");

  // ── 提权面全禁 ──
  if (host.Privileged !== false) return reject("create_privileged");
  if (host.CapAdd !== null && host.CapAdd !== undefined && !(Array.isArray(host.CapAdd) && host.CapAdd.length === 0)) {
    return reject("create_capadd");
  }
  if (!Array.isArray(host.CapDrop) || host.CapDrop.length !== 1 || host.CapDrop[0] !== "ALL") {
    return reject("create_capdrop");
  }
  if (host.ReadonlyRootfs !== true) return reject("create_readonly");
  if (!emptyOrNull(host.PidMode)) return reject("create_pidmode");
  if (!emptyOrNull(host.IpcMode)) return reject("create_ipcmode");
  if (!emptyOrNull(host.UTSMode)) return reject("create_utsmode");
  if (!emptyOrNull(host.UsernsMode)) return reject("create_userns");
  if (!emptyOrNull(host.CgroupnsMode)) return reject("create_cgroupns");
  if (!emptyOrNull(host.Cgroup)) return reject("create_cgroup");
  if (!emptyOrNull(host.CgroupParent)) return reject("create_cgroupparent");
  if (!emptyOrNull(host.Isolation)) return reject("create_isolation");
  if (!emptyArrayOrNull(host.Devices)) return reject("create_devices");
  if (!emptyArrayOrNull(host.DeviceRequests)) return reject("create_devicerequests");
  if (!emptyArrayOrNull(host.DeviceCgroupRules) && host.DeviceCgroupRules !== null) {
    return reject("create_devicecgrouprules");
  }
  if (!emptyArrayOrNull(host.GroupAdd)) return reject("create_groupadd");
  if (!emptyArrayOrNull(host.VolumesFrom)) return reject("create_volumesfrom");
  if (!emptyArrayOrNull(host.Links)) return reject("create_links");
  if (host.Dns !== null && host.Dns !== undefined && !(Array.isArray(host.Dns) && host.Dns.length === 0)) {
    return reject("create_dns");
  }
  if (!emptyArrayOrNull(host.DnsOptions)) return reject("create_dnsoptions");
  if (!emptyArrayOrNull(host.DnsSearch)) return reject("create_dnssearch");
  if (!emptyArrayOrNull(host.ExtraHosts)) return reject("create_extrahosts");
  if (host.MaskedPaths !== null && host.MaskedPaths !== undefined) return reject("create_maskedpaths");
  if (host.ReadonlyPaths !== null && host.ReadonlyPaths !== undefined) return reject("create_readonlypaths");
  if (!zeroOrNull(host.MemorySwappiness) && host.MemorySwappiness !== -1) return reject("create_swappiness");
  if (host.OomKillDisable !== false) return reject("create_oomkill");
  if (!zeroOrNull(host.OomScoreAdj)) return reject("create_oomscore");
  if (!emptyOrNull(host.VolumeDriver)) return reject("create_volumedriver");
  if (!emptyOrNull(host.ContainerIDFile)) return reject("create_containeridfile");
  if (!zeroOrNull(host.ShmSize)) return reject("create_shmsize");
  if (!emptyArrayOrNull(host.Ulimits) && host.Ulimits !== null) return reject("create_ulimits");
  for (const cpuField of ["CpuCount", "CpuPercent", "CpuPeriod", "CpuQuota", "CpuRealtimePeriod", "CpuRealtimeRuntime", "CpuShares", "BlkioWeight", "IOMaximumBandwidth", "IOMaximumIOps"] as const) {
    if (!zeroOrNull(host[cpuField])) return reject("create_cpu_blkio_injection");
  }
  if (!emptyOrNull(host.CpusetCpus)) return reject("create_cpuset");
  if (!emptyOrNull(host.CpusetMems)) return reject("create_cpuset");
  for (const blkio of ["BlkioDeviceReadBps", "BlkioDeviceReadIOps", "BlkioDeviceWriteBps", "BlkioDeviceWriteIOps", "BlkioWeightDevice"] as const) {
    if (!emptyArrayOrNull(host[blkio])) return reject("create_blkio_injection");
  }

  // ── 挂载：恰好一个命名卷挂 /data；禁止一切 host bind ──
  if (!Array.isArray(host.Binds) || host.Binds.length !== 1) return reject("create_binds_shape");
  const bind = host.Binds[0];
  if (typeof bind !== "string") return reject("create_bind_type");
  const bindMatch = /^([^:]+):\/data(:rw)?$/.exec(bind);
  if (!bindMatch) return reject("create_bind_shape");
  const volumeName = bindMatch[1]!;
  if (!VOLUME_NAME_PATTERN.test(volumeName)) return reject("create_volume_name");
  // 卷名与实例身份一致性：prewarm 卷必须对应本实例。
  if (prewarm === "true" && volumeName !== `yx-prewarm-${instanceId}-data`) {
    return reject("create_volume_instance_mismatch");
  }
  if (tenant !== undefined && volumeName !== `yx-tenant-${tenant}-data`) {
    return reject("create_volume_tenant_mismatch");
  }
  if (bind.startsWith("/") || volumeName.startsWith("/") || volumeName.includes("..")) {
    return reject("create_host_bind");
  }

  // ── tmpfs：只有 /tmp，选项精确，大小上限 ──
  const tmpfs = host.Tmpfs;
  if (!isPlainObject(tmpfs)) return reject("create_tmpfs_shape");
  const tmpfsKeys = Object.keys(tmpfs);
  if (tmpfsKeys.length !== 1 || tmpfsKeys[0] !== "/tmp") return reject("create_tmpfs_paths");
  const tmpfsValue = tmpfs["/tmp"];
  if (typeof tmpfsValue !== "string") return reject("create_tmpfs_value");
  const tmpfsOptions = tmpfsValue.split(",").filter(Boolean).sort();
  const sizeOptions = tmpfsOptions.filter((option) => option.startsWith("size="));
  // P2-1：重复 size= 必须拒绝（排序后 .find 只取第一个，但 daemon 用最后
  // 一个——`size=1,size=8g` 曾通过校验却挂上 8GB tmpfs）。
  if (sizeOptions.length > 1) return reject("create_tmpfs_size_duplicate");
  const sizeOption = sizeOptions[0];
  const flags = tmpfsOptions.filter((option) => !option.startsWith("size="));
  // 字典序排序后比较（nodev < noexec）：rw 可选缺失但三个安全旗标缺一不可。
  if (flags.join(",") !== "nodev,noexec,nosuid,rw" && flags.join(",") !== "nodev,noexec,nosuid") {
    return reject("create_tmpfs_flags");
  }
  if (!sizeOption) return reject("create_tmpfs_size_missing");
  const sizeMatch = /^size=(\d+)(k|m|g)?$/.exec(sizeOption);
  if (!sizeMatch) return reject("create_tmpfs_size_shape");
  const unit = sizeMatch[2] ?? "";
  const factor = unit === "k" ? 1024 : unit === "m" ? 1024 ** 2 : unit === "g" ? 1024 ** 3 : 1;
  if (Number(sizeMatch[1]) * factor > config.tmpfsSizeMax) return reject("create_tmpfs_size_too_large");

  // ── 网络：唯一 tenant-net，无端口发布，无额外 endpoints ──
  if (host.NetworkMode !== config.tenantNetwork) return reject("create_networkmode");
  if (!emptyObjectOrNull(host.PortBindings)) return reject("create_portbindings");
  if (host.PublishAllPorts !== false) return reject("create_publishall");
  const networking = rawBody.NetworkingConfig;
  if (networking !== undefined && networking !== null) {
    if (!isPlainObject(networking)) return reject("create_networking_shape");
    const networkingKeys = Object.keys(networking);
    if (networkingKeys.some((key) => key !== "EndpointsConfig")) return reject("create_networking_keys");
    const endpoints = networking.EndpointsConfig;
    if (endpoints !== undefined && endpoints !== null) {
      if (!isPlainObject(endpoints)) return reject("create_endpoints_shape");
      const endpointKeys = Object.keys(endpoints);
      if (endpointKeys.length > 1) return reject("create_endpoints_extra");
      if (endpointKeys.length === 1 && endpointKeys[0] !== config.tenantNetwork) {
        return reject("create_endpoints_wrong_network");
      }
      // P2-3：endpoint 值必须是空对象/null——Aliases/IPAMConfig/Links/
      // MacAddress/DriverOpts 任一字段都能在共享 tenant-net 上造成 DNS
      // 假冒或网络注入（实证：Aliases ["p40-spoof","gateway-front"] 注册成功）。
      if (endpointKeys.length === 1) {
        const endpointValue = endpoints[endpointKeys[0]!];
        if (!emptyObjectOrNull(endpointValue)) return reject("create_endpoints_value");
      }
    }
  }

  // ── 资源与重启策略 ──
  if (typeof host.Memory !== "number" || !Number.isInteger(host.Memory)) return reject("create_memory_type");
  if (host.Memory < config.memoryMin || host.Memory > config.memoryMax) return reject("create_memory_range");
  if (typeof host.NanoCpus !== "number" || !Number.isInteger(host.NanoCpus)) return reject("create_cpus_type");
  if (host.NanoCpus < config.nanoCpusMin || host.NanoCpus > config.nanoCpusMax) return reject("create_cpus_range");
  if (typeof host.PidsLimit !== "number" || !Number.isInteger(host.PidsLimit)) return reject("create_pids_type");
  if (host.PidsLimit < config.pidsMin || host.PidsLimit > config.pidsMax) return reject("create_pids_range");
  // P2-2：派生内存/控制台字段——这三个键在 HOST_KEYS 允许清单里，但此前
  // 从不检查取值（实证：MemorySwap=-1 与 8GiB 均 201 放行）。
  // MemorySwap：必须是 0/null/缺省（=跟随 Memory）或不超过 Memory 的正整数；
  //   -1（docker 语义的"无限 swap"）永远拒绝。
  if (host.MemorySwap !== undefined && host.MemorySwap !== null && host.MemorySwap !== 0) {
    if (
      typeof host.MemorySwap !== "number" ||
      !Number.isInteger(host.MemorySwap) ||
      host.MemorySwap <= 0 ||
      host.MemorySwap > host.Memory
    ) {
      return reject("create_memoryswap_range");
    }
  }
  // MemoryReservation：0/null/缺省或不超过 Memory 的正整数。
  if (host.MemoryReservation !== undefined && host.MemoryReservation !== null && host.MemoryReservation !== 0) {
    if (
      typeof host.MemoryReservation !== "number" ||
      !Number.isInteger(host.MemoryReservation) ||
      host.MemoryReservation <= 0 ||
      host.MemoryReservation > host.Memory
    ) {
      return reject("create_memoryreservation_range");
    }
  }
  // ConsoleSize：缺省/null 或精确 [0,0]（非 TTY 实例不存在有意义的控制台尺寸）。
  if (host.ConsoleSize !== undefined && host.ConsoleSize !== null) {
    if (
      !Array.isArray(host.ConsoleSize) ||
      host.ConsoleSize.length !== 2 ||
      host.ConsoleSize[0] !== 0 ||
      host.ConsoleSize[1] !== 0
    ) {
      return reject("create_consolesize_shape");
    }
  }
  const restart = host.RestartPolicy;
  if (!isPlainObject(restart)) return reject("create_restart_shape");
  if (restart.Name !== "no" && restart.Name !== "" && restart.Name !== undefined) return reject("create_restart_policy");
  if (!zeroOrNull(restart.MaximumRetryCount)) return reject("create_restart_retries");
  if (host.AutoRemove !== false) return reject("create_autoremove");
  const logConfig = host.LogConfig;
  if (!isPlainObject(logConfig)) return reject("create_logconfig_shape");
  if (!emptyOrNull(logConfig.Type)) return reject("create_logconfig_type");
  if (!emptyObjectOrNull(logConfig.Config)) return reject("create_logconfig_config");

  // ── 运行时与 SecurityOpt：strip seccomp/no-new-privileges 后必须为空 ──
  if (config.runtime) {
    if (host.Runtime !== config.runtime) return reject("create_runtime");
  }
  if (!Array.isArray(host.SecurityOpt)) return reject("create_securityopt_type");
  for (const opt of host.SecurityOpt) {
    if (typeof opt !== "string") return reject("create_securityopt_entry");
    const normalized = opt.startsWith("seccomp=") ? "seccomp" : opt;
    if (normalized !== "no-new-privileges:true" && normalized !== "no-new-privileges" && normalized !== "seccomp") {
      return reject("create_securityopt_entry");
    }
  }

  // ── 通过：重写正文（强制覆盖归属/运行时/seccomp/只读，修正大小写歧义） ──
  const rewrittenLabels: Record<string, string> = { ...(labels as Record<string, string>) };
  rewrittenLabels[MANAGED_LABEL] = "true";
  rewrittenLabels[OWNER_LABEL] = config.owner;
  rewrittenLabels[INSTANCE_LABEL] = instanceId;
  const securityOpt = ["no-new-privileges:true"];
  if (config.seccompJson) securityOpt.push(`seccomp=${config.seccompJson}`);
  const rewrittenBody = {
    ...rawBody,
    Labels: rewrittenLabels,
    HostConfig: {
      ...host,
      SecurityOpt: securityOpt,
      ...(config.runtime ? { Runtime: config.runtime } : {}),
      Privileged: false,
      ReadonlyRootfs: true,
      PublishAllPorts: false,
      AutoRemove: false,
    },
  };
  return { ok: true, body: rewrittenBody };
}

// ────────────────────────────────────────────────────────────────────────────
// volumes/create —— 仅本 owner 命名实例卷，注入归属标签。
// ────────────────────────────────────────────────────────────────────────────

export function validateVolumeCreate(rawBody: unknown, config: ProxyConfig): Verdict {
  if (!isPlainObject(rawBody)) return reject("volume_body_not_object");
  for (const key of Object.keys(rawBody)) {
    if (!["Name", "Driver", "Labels", "DriverOpts"].includes(key)) return reject("volume_unknown_key");
  }
  const name = rawBody.Name;
  if (typeof name !== "string" || !VOLUME_NAME_PATTERN.test(name)) return reject("volume_name");
  if (!emptyOrNull(rawBody.Driver) && rawBody.Driver !== "local") return reject("volume_driver");
  if (rawBody.DriverOpts !== undefined && rawBody.DriverOpts !== null && !emptyObjectOrNull(rawBody.DriverOpts)) {
    return reject("volume_driveropts");
  }
  const labels = rawBody.Labels;
  if (labels !== undefined && labels !== null) {
    if (!isPlainObject(labels)) return reject("volume_labels_type");
    for (const [key, value] of Object.entries(labels)) {
      if (typeof value !== "string") return reject("volume_label_value_type");
      for (const prefix of FORBIDDEN_LABEL_PREFIXES) {
        if (key.startsWith(prefix)) return reject("volume_label_forbidden_prefix");
      }
    }
  }
  const rewritten = {
    Name: name,
    Driver: "local",
    Labels: {
      ...(isPlainObject(labels) ? (labels as Record<string, string>) : {}),
      [MANAGED_LABEL]: "true",
      [OWNER_LABEL]: config.owner,
    },
  };
  return { ok: true, body: rewritten };
}

// ────────────────────────────────────────────────────────────────────────────
// exec create —— 两种合法 argv 之一，字段枚举 + 用户约束。
// ────────────────────────────────────────────────────────────────────────────

const EXEC_CREATE_KEYS = new Set([
  "User", "Privileged", "Tty", "AttachStdin", "AttachStderr", "AttachStdout",
  "DetachKeys", "Env", "WorkingDir", "Cmd",
]);

function argvEquals(actual: unknown, expected: string[]): boolean {
  return (
    Array.isArray(actual) &&
    actual.length === expected.length &&
    actual.every((item, index) => item === expected[index])
  );
}

const TOKEN_LEN_PATTERN = /^([1-9]\d{0,3})$/;

export function validateExecCreate(rawBody: unknown): Verdict {
  if (!isPlainObject(rawBody)) return reject("exec_body_not_object");
  for (const key of Object.keys(rawBody)) {
    if (!EXEC_CREATE_KEYS.has(key)) return reject("exec_unknown_key");
  }
  if (rawBody.Privileged !== false) return reject("exec_privileged");
  if (rawBody.Tty !== false) return reject("exec_tty");
  if (rawBody.DetachKeys !== "" && rawBody.DetachKeys !== undefined) return reject("exec_detachkeys");
  if (rawBody.Env !== null && rawBody.Env !== undefined) return reject("exec_env");
  if (!emptyOrNull(rawBody.WorkingDir)) return reject("exec_workingdir");

  const cmd = rawBody.Cmd;
  const user = rawBody.User;
  const isLaunchTokenRead = argvEquals(cmd, LAUNCH_TOKEN_CAT_ARGV);
  // 凭据替换的真实形状（CLI 29.10.2 抓包实证）：["node","-e",<script>,<len>] 四元。试点仅允许额外的固定参数 pilot。
  const isTokenReplace =
    !isLaunchTokenRead &&
    Array.isArray(cmd) &&
    (cmd.length === 4 || (cmd.length === 5 && cmd[4] === "pilot")) &&
    cmd[0] === "node" &&
    cmd[1] === "-e" &&
    cmd[2] === REPLACE_TOKEN_SCRIPT &&
    typeof cmd[3] === "string" &&
    TOKEN_LEN_PATTERN.test(cmd[3]) &&
    Number(cmd[3]) <= 8192;
  if (!isLaunchTokenRead && !isTokenReplace) return reject("exec_argv");

  if (isLaunchTokenRead) {
    // 读取 launch-token：不可指定用户（镜像默认用户），不可 stdin。
    if (!emptyOrNull(user)) return reject("exec_user_cat");
    if (rawBody.AttachStdin === true) return reject("exec_cat_stdin");
  } else {
    // 凭据替换：必须是容器内非 root 运行用户（harness 或镜像声明用户）。
    if (typeof user !== "string" || !/^[a-z_][a-z0-9_-]{0,31}$/.test(user) || user === "root") {
      return reject("exec_user_token");
    }
    // stdin 必须开启（凭据经 stdin 传入），stdout 必须捕获。
    if (rawBody.AttachStdin !== true) return reject("exec_token_stdin");
  }
  if (rawBody.AttachStdout !== true || rawBody.AttachStderr !== true) return reject("exec_attach");
  return PASS;
}

// ────────────────────────────────────────────────────────────────────────────
// exec start —— hijack 请求的 JSON 正文（{"Detach":false,"Tty":false}）。
// ────────────────────────────────────────────────────────────────────────────

export function validateExecStart(rawBody: unknown): Verdict {
  if (!isPlainObject(rawBody)) return reject("execstart_body_not_object");
  for (const key of Object.keys(rawBody)) {
    if (key !== "Detach" && key !== "Tty") return reject("execstart_unknown_key");
  }
  if (rawBody.Detach !== false) return reject("execstart_detach");
  if (rawBody.Tty !== false) return reject("execstart_tty");
  return PASS;
}

// ────────────────────────────────────────────────────────────────────────────
// 查询参数与目标解析辅助。
// ────────────────────────────────────────────────────────────────────────────

export function validContainerListQuery(query: URLSearchParams): boolean {
  // CLI `docker ps -a --filter label=yx.spawner.managed=true` 的固定形状：
  // all=1 + filters={"label":{"yx.spawner.managed=true":true}}。只接受这一种受管查询。
  if (!queryKeys(query, ["all", "filters", "limit", "size"])) return false;
  const all = query.get("all");
  if (all !== "1" && all !== "true") return false;
  const size = query.get("size");
  if (size !== null && size !== "0" && size !== "false") return false;
  if (query.get("limit") !== null) return false;
  const filtersRaw = query.get("filters");
  if (filtersRaw === null) return false;
  let filters: unknown;
  try {
    filters = JSON.parse(filtersRaw);
  } catch {
    return false;
  }
  if (!isPlainObject(filters)) return false;
  const keys = Object.keys(filters);
  if (keys.length !== 1 || keys[0] !== "label") return false;
  const labelFilter = filters.label;
  if (!isPlainObject(labelFilter)) return false;
  const labelKeys = Object.keys(labelFilter);
  return (
    labelKeys.length === 1 &&
    labelKeys[0] === "yx.spawner.managed=true" &&
    labelFilter["yx.spawner.managed=true"] === true
  );
}

export function validStopQuery(query: URLSearchParams): boolean {
  if (!queryKeys(query, ["t", "signal"])) return false;
  if (query.get("signal") !== null) return false;
  const t = query.get("t");
  if (t === null) return false;
  if (!/^\d{1,3}$/.test(t)) return false;
  const value = Number(t);
  return value >= 0 && value <= 300;
}

export function validRemoveQuery(query: URLSearchParams): boolean {
  if (!queryKeys(query, ["force", "v", "link"])) return false;
  // v=true 会连带删卷——卷生命周期单独受控，这里必须 v=false。
  const v = query.get("v");
  if (v !== null && v !== "0" && v !== "false") return false;
  const link = query.get("link");
  if (link !== null && link !== "0" && link !== "false") return false;
  return true;
}

export function validVolumeRemoveQuery(query: URLSearchParams): boolean {
  if (!queryKeys(query, ["force"])) return false;
  const force = query.get("force");
  return force === null || force === "1" || force === "true" || force === "0" || force === "false";
}

export function validStatsQuery(query: URLSearchParams): boolean {
  if (!queryKeys(query, ["stream", "one-shot"])) return false;
  const stream = query.get("stream");
  if (stream !== "false" && stream !== "0") return false;
  const oneShot = query.get("one-shot");
  return oneShot === null || oneShot === "true" || oneShot === "false" || oneShot === "0" || oneShot === "1";
}

export function validRestartQuery(query: URLSearchParams): boolean {
  if (!queryKeys(query, ["t", "signal"])) return false;
  if (query.get("signal") !== null) return false;
  const t = query.get("t");
  if (t === null) return true;
  if (!/^\d{1,3}$/.test(t)) return false;
  return Number(t) <= 300;
}

/** 目标容器/卷的 owner 核验：按真实 daemon 对象的规范化 owner 对比本代理 owner。 */
export function ownerMatches(
  labels: Record<string, string> | undefined | null,
  config: ProxyConfig,
): boolean {
  return normalizeOwner(labels, config.legacyOwner) === config.owner;
}

export { normalizeOwner, CONTAINER_ID_PATTERN };
