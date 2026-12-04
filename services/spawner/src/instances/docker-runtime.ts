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
  type CreatedContainer,
} from "./runtime.ts";

const execFileAsync = promisify(execFile);

export interface DockerInspectShape {
  Id: string;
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

export class DockerRuntime implements ContainerRuntime {
  private readonly dockerBin: string;
  private readonly options: DockerRuntimeOptions;
  private readonly resolveEndpoint: EndpointResolver;

  constructor(options: DockerRuntimeOptions) {
    this.dockerBin = options.dockerBin ?? process.env.YX_DOCKER_BIN ?? "docker";
    this.options = options;
    this.resolveEndpoint = options.endpointResolver ?? defaultEndpointResolver;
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
      if (!isNotFound(error)) { /* 继续尝试创建；创建失败会报真实原因 */ }
    }
    try {
      await this.run(["volume", "create", "--label", "yx.spawner.managed=true", name], 20_000);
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
      if (isNotFound(error)) return false;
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
    const labels = [
      "yx.spawner.managed=true",
      `yx.instance-id=${spec.instanceId}`,
      ...(spec.tenantId ? [`yx.tenant-id=${spec.tenantId}`] : ["yx.prewarm=true"]),
      ...Object.entries(spec.labels ?? {}).map(([key, value]) => `${key}=${value}`),
    ];

    const args = [
      "create",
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

      const info = await this.inspect(containerId);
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
