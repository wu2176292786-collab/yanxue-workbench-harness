/**
 * Docker CLI 容器运行时（TASK-3.3）。
 *
 * 设计取舍：
 * - 用 `docker` CLI 而不是 Docker API 库：依赖少、行为与运维命令一致；
 * - 环境变量通过 0600 临时 env-file 传入，避免出现在宿主机 `ps` 参数里
 *   （容器 inspect 仍能看到 env，这是实例运行所必需，管理员本来就可见）；
 * - 不打印、不记录任何 env 值；错误只带操作名与 docker stderr 摘要；
 * - 不 publish 端口是生产默认；仅 macOS 本机测试用 published 模式映射到
 *   127.0.0.1 随机端口（Docker Desktop 无法直连容器 IP）。
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ContainerRuntimeError,
  type ContainerEndpoint,
  type ContainerInfo,
  type ContainerRuntime,
  type ContainerSpec,
  type ContainerStats,
  type CreatedContainer,
} from "./runtime.ts";

const execFileAsync = promisify(execFile);

// 由镜像默认用户执行。先固定工作目录，后续只在这里创建和替换文件。
// 长度校验防止 Docker 输入流提前关闭时把半截凭据写回去。
const replaceTokenScript = `
const fs = require('node:fs');
const pilot = process.argv[2] === 'pilot';
if (pilot !== (process.env.YX_EXPERT_PROFILE === 'study-experts')) process.exit(1);
const dir = pilot ? '/tmp/yx-pilot-tenant' : '/data/tenant';
process.chdir(dir);
const stat = fs.statSync('.');
if (process.getuid() === 0 || stat.uid !== process.getuid() || (stat.mode & 0o077) || process.cwd() !== dir) process.exit(1);
const input = fs.readFileSync(0);
if (input.length !== Number(process.argv[1])) process.exit(1);
const temp = '.token-' + require('node:crypto').randomBytes(16).toString('hex');
const fd = fs.openSync(temp, 'wx', 0o400);
try {
  try {
    fs.writeFileSync(fd, input);
    fs.fchmodSync(fd, 0o400);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temp, 'token');
} catch {
  fs.unlinkSync(temp);
  process.exit(1);
}`;

export interface DockerInspectShape {
  Id: string;
  Image?: string;
  Mounts?: Array<{ Type?: string; Name?: string; Destination?: string }>;
  State?: { Running?: boolean };
  Config?: { Labels?: Record<string, string> };
  NetworkSettings?: {
    Ports?: Record<string, Array<{ HostIp?: string; HostPort?: string }> | null>;
    Networks?: Record<string, { IPAddress?: string }>;
  };
}

export interface EndpointResolveContext {
  mode: "container-ip" | "published";
  network: string;
  publishHost: string;
}

/**
 * D12 的替换点：不同运行时/网络插件（gVisor、CNI）可能返回不同结构。
 * 返回 null 表示地址不可解析，上层应把实例判为 failed。
 */
export type EndpointResolver = (
  details: DockerInspectShape,
  context: EndpointResolveContext,
) => ContainerEndpoint | null;

export const defaultEndpointResolver: EndpointResolver = (details, context) => {
  if (context.mode === "published") {
    const bindings = details.NetworkSettings?.Ports?.["3180/tcp"] ?? [];
    const binding = bindings.find((item) => item?.HostPort);
    if (!binding?.HostPort) return null;
    const port = Number(binding.HostPort);
    if (!Number.isInteger(port) || port <= 0) return null;
    const host = binding.HostIp && binding.HostIp !== "0.0.0.0" ? binding.HostIp : context.publishHost;
    return { host, port };
  }

  const networks = details.NetworkSettings?.Networks ?? {};
  const chosen = context.network ? networks[context.network] : Object.values(networks)[0];
  const ip = chosen?.IPAddress;
  if (!ip) return null;
  return { host: ip, port: 3180 };
};

export interface DockerRuntimeOptions {
  dockerBin?: string;
  /** TASK-4.1：runsc（gVisor，生产）/ runc（本机开发）。缺省沿用 Docker 默认。 */
  runtime?: string;
  /**
   * Path B（R3 §6.1）：宿主机上的自定义 seccomp profile 绝对路径。
   * 非空时加 `--security-opt seccomp=<path>`；空串/未设置则用 Docker 默认 profile。
   */
  seccompProfile?: string;
  endpointMode: "container-ip" | "published";
  network: string;
  publishHost: string;
  memoryMb: number;
  pidsLimit: number;
  endpointResolver?: EndpointResolver;
  /**
   * 实例归属（2026-12-21，PR #33 返修 P0）：写入实例容器与数据卷的
   * `yx.spawner.owner` 标签。同机多 compose 项目共存时按它区分归属。
   * 缺省 yx-cloud 与既有部署一致。
   */
  owner?: string;
}

interface RunResult {
  stdout: string;
  stderr: string;
}

function safeError(operation: string, error: unknown): ContainerRuntimeError {
  const err = error as { stderr?: string; message?: string; code?: number | string };
  const detail = (err.stderr || err.message || "unknown").trim().split("\n").slice(-3).join(" ");
  return new ContainerRuntimeError(operation, detail.slice(0, 300));
}

function isNotFound(error: unknown): boolean {
  const err = error as { stderr?: string; message?: string };
  const text = `${err.stderr ?? ""} ${err.message ?? ""}`.toLowerCase();
  return text.includes("no such") || text.includes("not found");
}

// The API proxy hides foreign volumes behind the same 404. It independently
// verifies ownership before forwarding volume creation or a container mount.
function isMissingVolume(error: unknown): boolean {
  return error instanceof Error && /(?:no such volume\b|\bvolume_not_found$)/i.test(error.message.trim());
}

export class DockerRuntime implements ContainerRuntime {
  private readonly dockerBin: string;
  private readonly options: DockerRuntimeOptions;
  private readonly resolveEndpoint: EndpointResolver;

  constructor(options: DockerRuntimeOptions) {
    this.dockerBin = options.dockerBin ?? process.env.YX_DOCKER_BIN ?? "docker";
    this.options = options;
    this.resolveEndpoint = options.endpointResolver ?? defaultEndpointResolver;
  }

  /** 本 runtime 写入的实例归属；未配置时与既有部署一致（yx-cloud）。 */
  owner(): string {
    return this.options.owner ?? "yx-cloud";
  }

  private async run(args: string[], timeoutMs = 30_000): Promise<RunResult> {
    try {
      const result = await execFileAsync(this.dockerBin, args, {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      });
      return { stdout: result.stdout, stderr: result.stderr };
    } catch (error) {
      throw safeError(args[0] ?? "docker", error);
    }
  }

  async ping(): Promise<void> {
    await this.run(["version", "--format", "{{.Server.Version}}"], 10_000);
  }

  async ensureVolume(name: string): Promise<void> {
    try {
      await this.run(["volume", "inspect", name], 10_000);
      return;
    } catch (error) {
      if (!isMissingVolume(error)) throw safeError(`检查数据卷 ${name}`, error);
    }
    try {
      await this.run([
        "volume", "create",
        "--label", "yx.spawner.managed=true",
        "--label", `yx.spawner.owner=${this.owner()}`,
        name,
      ], 20_000);
    } catch (error) {
      // 并发创建时另一个请求可能已成功；再 inspect 一次确认。
      try {
        await this.run(["volume", "inspect", name], 10_000);
      } catch {
        throw safeError(`创建数据卷 ${name}`, error);
      }
    }
  }

  async volumeExists(name: string): Promise<boolean> {
    try {
      await this.run(["volume", "inspect", name], 10_000);
      return true;
    } catch (error) {
      if (isMissingVolume(error)) return false;
      throw safeError(`检查数据卷 ${name}`, error);
    }
  }

  async removeVolume(name: string): Promise<void> {
    try {
      await this.run(["volume", "rm", "-f", name], 20_000);
    } catch (error) {
      if (!isNotFound(error)) throw safeError(`删除数据卷 ${name}`, error);
    }
  }

  async create(spec: ContainerSpec): Promise<CreatedContainer> {
    const envFile = join(tmpdir(), `yx-instance-env-${randomBytes(8).toString("hex")}`);
    // Preserve the prewarm origin on a subsequent cold start. Docker's proxy requires
    // the volume name to match this exact instance. The manager checks the adoption label against the database.
    const adopted = spec.tenantId && spec.volumeName === `yx-prewarm-${spec.instanceId}-data`;
    const labels = [
      "yx.spawner.managed=true",
      `yx.spawner.owner=${this.owner()}`,
      `yx.instance-id=${spec.instanceId}`,
      ...(adopted ? ["yx.prewarm=true", `yx.adopted-tenant-id=${spec.tenantId}`]
        : spec.tenantId ? [`yx.tenant-id=${spec.tenantId}`] : ["yx.prewarm=true"]),
      ...Object.entries(spec.labels ?? {}).map(([key, value]) => `${key}=${value}`),
    ];

    const pinned = /^sha256:[0-9a-f]{64}$/.test(spec.image);
    const args = [
      "create",
      ...(pinned ? ["--pull=never"] : []),
      "--name", spec.name,
      ...labels.flatMap((label) => ["--label", label]),
      ...(this.options.runtime ? ["--runtime", this.options.runtime] : []),
      "--read-only",
      "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",
      "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges:true",
      ...(this.options.seccompProfile
        ? ["--security-opt", `seccomp=${this.options.seccompProfile}`]
        : []),
      "--memory", `${this.options.memoryMb}m`,
      "--cpus", (process.env.YX_INSTANCE_CPUS?.trim() || "1.5"),
      "--pids-limit", String(this.options.pidsLimit),
      "--restart", "no",
      "-v", `${spec.volumeName}:/data`,
      ...(this.options.endpointMode === "published"
        ? ["-p", `${this.options.publishHost}::3180`]
        : []),
      ...(this.options.network ? ["--network", this.options.network] : []),
      "--env-file", envFile,
      spec.image,
    ];

    try {
      writeFileSync(
        envFile,
        Object.entries(spec.env)
          .map(([key, value]) => {
            if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || /[\r\n\u0000]/.test(value)) {
              throw new ContainerRuntimeError("create", `非法环境变量 ${key}`);
            }
            return `${key}=${value}`;
          })
          .join("\n") + "\n",
        { mode: 0o600 },
      );
      chmodSync(envFile, 0o600);

      const created = await this.run(args, 60_000);
      const containerId = created.stdout.trim();
      if (!containerId) throw new ContainerRuntimeError("create", "docker create 未返回容器 ID");

      let info: ContainerInfo | null;
      try {
        info = await this.inspect(containerId);
        if (pinned && info?.imageId !== spec.image) {
          throw new ContainerRuntimeError("create", "实例镜像与固定版本不一致");
        }
      } catch (error) {
        // 无法确认实际镜像时不启动；移除刚创建的同名容器以免阻塞回滚，保留数据卷。
        if (pinned) await this.remove(containerId);
        throw error;
      }
      if (!info?.endpoint) {
        // Docker 在 `create` 阶段不分配地址：published 模式缺随机端口，
        // container-ip 模式缺 IP（云上 Docker 29 实测）。两者都在 start 之后
        // 才能解析；上层（InstanceManager.resolveStartedEndpoint）会重新 inspect。
        // port=0 标记「待解析」，waitForReady 之前一定会被真实值替换。
        const placeholderHost =
          this.options.endpointMode === "published" ? this.options.publishHost : "0.0.0.0";
        return { id: containerId, endpoint: { host: placeholderHost, port: 0 } };
      }
      return { id: containerId, endpoint: info.endpoint };
    } finally {
      try { rmSync(envFile, { force: true }); } catch { /* ignore */ }
    }
  }

  async start(containerId: string): Promise<void> {
    await this.run(["start", containerId], 60_000);
  }

  async stop(containerId: string, graceSeconds: number): Promise<void> {
    try {
      await this.run(["stop", "-t", String(graceSeconds), containerId], (graceSeconds + 20) * 1000);
    } catch (error) {
      if (!isNotFound(error)) throw safeError("停止容器", error);
    }
  }

  async remove(containerId: string): Promise<void> {
    try {
      await this.run(["rm", "-f", containerId], 30_000);
    } catch (error) {
      if (!isNotFound(error)) throw safeError("删除容器", error);
    }
  }

  async inspect(containerId: string): Promise<ContainerInfo | null> {
    let parsed: DockerInspectShape[];
    try {
      const result = await this.run(["inspect", "--type", "container", containerId], 15_000);
      parsed = JSON.parse(result.stdout) as DockerInspectShape[];
    } catch (error) {
      if (isNotFound(error)) return null;
      throw safeError("检查容器", error);
    }
    const details = parsed[0];
    if (!details) return null;
    const endpoint = this.resolveEndpoint(details, {
      mode: this.options.endpointMode,
      network: this.options.network,
      publishHost: this.options.publishHost,
    });
    return {
      id: details.Id,
      imageId: details.Image,
      dataVolume: details.Mounts?.find(mount => mount.Destination === "/data" && mount.Type === "volume")?.Name,
      running: details.State?.Running === true,
      endpoint,
      labels: details.Config?.Labels ?? {},
    };
  }

  async readFile(containerId: string, path: string): Promise<string> {
    try {
      const result = await this.run(["exec", containerId, "cat", path], 10_000);
      return result.stdout.trim();
    } catch {
      // 文件尚未生成 / 容器已停：交给上层重试；不抛出、不记录内容。
      return "";
    }
  }

  async replaceTenantToken(containerId: string, token: string, scope?: "pilot"): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(containerId) || token.length > 8192 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
      throw new ContainerRuntimeError("replaceTenantToken", "容器 ID 或租户凭据格式错误");
    }
    // 替换脚本刻意拒绝 root（getuid() === 0 即退出）：/data/tenant 属于镜像
    // 运行用户（harness），必须以容器自己的用户 exec。docker exec 默认 root，
    // 不认领前预热实例的真实 Docker 环境会稳定失败——2026-12-15 云上演练实测。
    let user = "harness";
    try {
      // 空值（镜像未指定用户）按 harness 处理；脚本内部的属主校验仍是最终防线。
      const result = await this.run(["inspect", "--format", "{{.Config.User}}", containerId], 10_000);
      const configured = result.stdout.trim();
      if (/^[a-z_][a-z0-9_-]{0,31}$/.test(configured)) user = configured;
    } catch {
      // inspect 失败也按 harness 试一次。
    }
    // 仅 stdin 传值。Docker 或实例可能回显输入，禁止透传错误、stdout 或 stderr。
    const args = ["exec", "-i", "-u", user, containerId, "node", "-e", replaceTokenScript, String(token.length)];
    if (scope === "pilot") args.push(scope);
    try {
      await new Promise<void>((resolve, reject) => {
        const child = execFile(this.dockerBin, args, { timeout: 15_000, maxBuffer: 8192, windowsHide: true },
          error => error ? reject() : resolve());
        if (!child.stdin) return reject();
        // stdin 的 EPIPE 是异步事件，可能先于或后于进程正常退出（exit 0）到达，
        // 用它 reject 会产生随机误报（CI 实测约 2%，仅 Linux 高负载下出现）。
        // 投递失败不需要靠它发现：容器内脚本先完整读入 stdin 再校验字节数，
        // 只要内容没送达就非零退出，exit 回调已覆盖全部真实失败。
        // 监听器本身必须保留：error 事件没有监听者会作为未捕获异常使进程崩溃。
        child.stdin.on("error", () => {});
        child.stdin.end(token);
      });
    } catch {
      throw new ContainerRuntimeError("replaceTenantToken", "未能替换实例租户凭据");
    }
  }

  /**
   * `docker stats --no-stream` 单次快照。容器已停/不存在返回 null；
   * runsc 下 cgroup 读数偶尔为空，此时字段为 null 而不是报错（面板显示「—」）。
   */
  async stats(containerId: string): Promise<ContainerStats | null> {
    let stdout: string;
    try {
      const result = await this.run(
        ["stats", "--no-stream", "--format", "{{json .}}", containerId],
        15_000,
      );
      stdout = result.stdout.trim();
    } catch (error) {
      if (isNotFound(error)) return null;
      throw safeError("读取容器资源占用", error);
    }
    const line = stdout.split("\n").find((item) => item.trim().length > 0);
    if (!line) return null;
    let parsed: { MemUsage?: string; CPUPerc?: string };
    try {
      parsed = JSON.parse(line) as { MemUsage?: string; CPUPerc?: string };
    } catch {
      return null;
    }
    // MemUsage 形如 "176.5MiB / 768MiB"，只取使用量部分。
    const usedText = (parsed.MemUsage ?? "").split("/")[0]?.trim() ?? "";
    const memoryBytes = parseMemoryBytes(usedText);
    const cpuText = (parsed.CPUPerc ?? "").replace(/%$/, "");
    const cpuPercent = Number.isFinite(Number(cpuText)) ? Number(cpuText) : null;
    return { memoryBytes, cpuPercent };
  }

  async listManaged(): Promise<ContainerInfo[]> {
    let ids: string[];
    try {
      const result = await this.run(
        ["ps", "-a", "--filter", "label=yx.spawner.managed=true", "--format", "{{.ID}}"],
        20_000,
      );
      ids = result.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
    } catch (error) {
      throw safeError("列出受管容器", error);
    }
    const infos: ContainerInfo[] = [];
    for (const id of ids) {
      const info = await this.inspect(id).catch(() => null);
      if (info) infos.push(info);
    }
    return infos;
  }
}

/** "176.5MiB" / "1.2GiB" / "512KiB" / "128B" → 字节数；无法解析返回 null。 */
function parseMemoryBytes(text: string): number | null {
  const match = /^([\d.]+)\s*(B|KiB|MiB|GiB|kB|KB|MB|GB)?$/i.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return null;
  const unit = (match[2] ?? "B").toLowerCase();
  const factor: Record<string, number> = {
    b: 1,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    kb: 1000,
    mb: 1000 ** 2,
    gb: 1000 ** 3,
  };
  const multiplier = factor[unit];
  if (!multiplier) return null;
  return Math.round(value * multiplier);
}
