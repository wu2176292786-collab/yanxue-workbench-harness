/**
 * 容器运行时抽象（TASK-3.3）。
 *
 * 生产实现是 Docker CLI（不引入 dockerode，减少依赖面）；测试使用替身。
 * 关键可替换点（D12）：`EndpointResolver` 决定怎么拿到实例的 HTTP 地址——
 * 生产 Linux 用 tenant-net 内的容器 IP，本机 macOS 用 127.0.0.1 映射端口。
 */

export interface ContainerEndpoint {
  host: string;
  port: number;
}

export interface ContainerSpec {
  name: string;
  image: string;
  instanceId: string;
  /** 预热实例为 null。 */
  tenantId: string | null;
  volumeName: string;
  /** 公开 authority，只写入环境变量 / 标签，不用于容器网络。 */
  publicHost: string;
  env: Record<string, string>;
  labels?: Record<string, string>;
}

export interface CreatedContainer {
  id: string;
  endpoint: ContainerEndpoint;
}

export interface ContainerInfo {
  id: string;
  imageId?: string;
  dataVolume?: string;
  running: boolean;
  endpoint: ContainerEndpoint | null;
  labels: Record<string, string>;
}

export interface ContainerStats {
  /** 容器当前内存占用（字节）；只统计正在运行的容器。 */
  memoryBytes: number | null;
  cpuPercent: number | null;
}

export interface ContainerRuntime {
  ensureVolume(name: string): Promise<void>;
  removeVolume(name: string): Promise<void>;
  /** 数据卷是否仍然存在（TASK-3.6 删除验收用，必须查运行时而不是缓存）。 */
  volumeExists(name: string): Promise<boolean>;
  create(spec: ContainerSpec): Promise<CreatedContainer>;
  start(containerId: string): Promise<void>;
  stop(containerId: string, graceSeconds: number): Promise<void>;
  remove(containerId: string): Promise<void>;
  inspect(containerId: string): Promise<ContainerInfo | null>;
  /** 读取容器内文件；不存在或不可读时返回空串（token 不得进日志）。 */
  readFile(containerId: string, path: string): Promise<string>;
  /** 按已核实的实例范围，原子替换正式卷或试点临时目录中的凭据。 */
  replaceTenantToken?(containerId: string, token: string, scope?: "pilot"): Promise<void>;
  /** 按标签列出 Spawner 管理的容器，用于启动对账。 */
  listManaged(): Promise<ContainerInfo[]>;
  /** 可选：启动时检查 Docker 可用性。 */
  ping?(): Promise<void>;
  /** 可选：容器实时资源占用（运营控制台实例监控）。不支持时缺省返回 null。 */
  stats?(containerId: string): Promise<ContainerStats | null>;
}

/** 实例内 token 文件路径（D3：entrypoint 写 secret 文件）。 */
export const LAUNCH_TOKEN_PATH = "/data/dsh-home/run/launch-token";
export const BIND_HOST_PATH = "/data/dsh-home/run/bind-host";
export const READY_PATH = "/data/dsh-home/run/ready";

export class ContainerRuntimeError extends Error {
  readonly operation: string;
  constructor(operation: string, message: string) {
    super(`${operation} 失败：${message}`);
    this.name = "ContainerRuntimeError";
    this.operation = operation;
  }
}
