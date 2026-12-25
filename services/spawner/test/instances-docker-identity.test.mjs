import assert from "node:assert/strict";
import test from "node:test";
import { DockerRuntime } from "../src/instances/docker-runtime.ts";

test("recreating an adopted volume keeps its immutable pool origin and binds the new container to its tenant", async () => {
  const runtime = new DockerRuntime({
    endpointMode: "container-ip", network: "tenant-net", publishHost: "", memoryMb: 768, pidsLimit: 256,
  });
  const instanceId = "inst_0123456789abcdef";
  const tenantId = "t_aabbccddeeff0011";
  const volumeName = `yx-prewarm-${instanceId}-data`;
  const image = "sha256:" + "a".repeat(64);
  const id = "c".repeat(64);
  let labels;
  runtime.run = async args => {
    if (args[0] === "create") {
      const flags = args.flatMap((flag,i) => flag === "--label" ? [args[i+1].split("=")] : []);
      labels = Object.fromEntries(flags);
      assert.equal(args[args.indexOf("-v")+1], volumeName + ":/data");
      return { stdout: id };
    }
    assert.equal(args[0], "inspect");
    return { stdout: JSON.stringify([{ Id: id, Image: image, Config: { Labels: labels },
      Mounts: [{ Type: "volume", Name: volumeName, Destination: "/data" }] }]) };
  };
  await runtime.create({
    name: `yx-inst-${instanceId}`, image, instanceId, tenantId, volumeName, publicHost: "test.localhost",
    env: { YX_TENANT_ID: tenantId },
  });
  const info = await runtime.inspect(id);
  assert.equal(info.dataVolume, volumeName);
  assert.equal(info.labels["yx.instance-id"], instanceId);
  assert.equal(info.labels["yx.prewarm"], "true");
  assert.equal(info.labels["yx.adopted-tenant-id"], tenantId);
  assert.equal(info.labels["yx.tenant-id"], undefined);
});
