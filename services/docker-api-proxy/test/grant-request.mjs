export function create(g, image, network = "internal", runtime = "runsc") {
  const adopted = g.volume.startsWith("yx-prewarm-");
  return {
    Image: image,
    Labels: { "yx.instance-id": g.instance, "yx.spawner.managed": "true",
      ...(adopted ? { "yx.prewarm": "true", "yx.adopted-tenant-id": g.tenant } : { "yx.tenant-id": g.tenant }) },
    Env: ["YX_TENANT_ID=" + g.tenant, "YX_INSTANCE_ID=" + g.instance],
    HostConfig: {
      Binds: [g.volume + ":/data"], NetworkMode: network, Runtime: runtime,
      Privileged: false, OomKillDisable: false, AutoRemove: false, ReadonlyRootfs: true, CapDrop: ["ALL"],
      Tmpfs: { "/tmp": "nosuid,nodev,noexec,size=16m" }, PublishAllPorts: false,
      Memory: 268435456, NanoCpus: 1000000000, PidsLimit: 64, RestartPolicy: {}, LogConfig: {}, SecurityOpt: [],
    },
  };
}
