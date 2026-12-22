import { ConfigError } from "./config.ts";

/**
 * 工作包 2-2 防错配校验（启动期）：spawner 的实例 owner 必须与它将要使用的
 * docker-api-proxy 的服务端固定 owner 一致。错配（生产 spawner 指向预发代理
 * 或反向）在这里 fail-fast，而不是等到实例操作被静默拒绝/误放行。
 * 代理不可达也是 fatal：代理是唯一的 Docker 通道，半可用状态没有意义。
 */
export async function assertDockerProxyOwner(dockerProxyUrl: string, owner: string): Promise<void> {
  const url = `${dockerProxyUrl}/yx-proxy-meta`;
  let body: string;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.text();
  } catch (error) {
    throw new ConfigError([
      `docker-api-proxy 不可达（${url}：${error instanceof Error ? error.message : String(error)}）——` +
        "spawner 的唯一 Docker 通道不可用，拒绝半可用启动",
    ]);
  }
  let meta: { owner?: unknown };
  try {
    meta = JSON.parse(body) as { owner?: unknown };
  } catch {
    throw new ConfigError(["docker-api-proxy 元信息不是合法 JSON——对端可能不是 docker-api-proxy，拒绝启动"]);
  }
  if (meta.owner !== owner) {
    throw new ConfigError([
      `docker-api-proxy owner 错配：代理固定 owner=${typeof meta.owner === "string" ? meta.owner : "未知"}，` +
        `spawner YX_INSTANCE_OWNER=${owner}——两栈配置必须一致（工作包 2-2），拒绝启动`,
    ]);
  }
}
