/** 全局模型/插件分发的基础设施单测（不连数据库、不发网络请求）。 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { boundaryFrom, parseMultipart } = await import("../src/platform/multipart.ts");
const { inspectPluginTarball, inspectPluginTarballDetails } = await import("../src/platform/plugin-package.ts");

function multipartBody(boundary, parts) {
  const chunks = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\n`));
    const disposition = `form-data; name="${part.name}"${part.filename ? `; filename="${part.filename}"` : ""}`;
    chunks.push(Buffer.from(`Content-Disposition: ${disposition}\r\n`));
    if (part.contentType) chunks.push(Buffer.from(`Content-Type: ${part.contentType}\r\n`));
    chunks.push(Buffer.from("\r\n"));
    chunks.push(Buffer.isBuffer(part.data) ? part.data : Buffer.from(part.data));
    chunks.push(Buffer.from("\r\n"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

describe("multipart", () => {
  test("extracts text fields and one file", () => {
    const boundary = "----yx-test-boundary";
    const body = multipartBody(boundary, [
      { name: "note", data: "hello" },
      { name: "package", filename: "pkg.tgz", contentType: "application/gzip", data: Buffer.from([1, 2, 3]) },
    ]);
    const form = parseMultipart(body, boundary);
    assert.equal(form.fields.get("note"), "hello");
    assert.equal(form.files.length, 1);
    assert.equal(form.files[0].filename, "pkg.tgz");
    assert.deepEqual([...form.files[0].data], [1, 2, 3]);
  });

  test("reads boundary from content-type", () => {
    assert.equal(boundaryFrom('multipart/form-data; boundary="abc"'), "abc");
    assert.equal(boundaryFrom("multipart/form-data; boundary=abc"), "abc");
    assert.equal(boundaryFrom("application/json"), null);
  });
});

describe("plugin package", () => {
  test("accepts an npm pack style dsh plugin", () => {
    const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-test-"));
    try {
      const pkgDir = join(workdir, "package");
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
        name: "dsh-test-plugin",
        version: "0.0.1",
        dsh: { manifestVersion: 1 },
      }));
      writeFileSync(join(pkgDir, "index.js"), "export const name = 'dsh-test-plugin'\n");
      const tarballPath = join(workdir, "pkg.tgz");
      execFileSync("tar", ["-czf", tarballPath, "-C", workdir, "package"]);
      const info = inspectPluginTarball(readFileSync(tarballPath));
      assert.equal(info.packageName, "dsh-test-plugin");
      assert.equal(info.version, "0.0.1");
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });


  test("details expose the file tree and text file contents for admin review", () => {
    const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-test-"));
    try {
      const pkgDir = join(workdir, "package");
      mkdirSync(join(pkgDir, "src"), { recursive: true });
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
        name: "dsh-review-plugin",
        version: "2.0.0",
        dsh: { bundle: { patch: "./cordis.patch.yml" } },
      }));
      writeFileSync(join(pkgDir, "cordis.patch.yml"), "- insert:\n    - id: demo\n");
      writeFileSync(join(pkgDir, "src", "index.ts"), "export const answer = 42\n");
      writeFileSync(join(pkgDir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const tarballPath = join(workdir, "pkg.tgz");
      execFileSync("tar", ["-czf", tarballPath, "-C", workdir, "package"]);
      const details = inspectPluginTarballDetails(readFileSync(tarballPath));
      assert.equal(details.packageName, "dsh-review-plugin");
      assert.equal(details.files.find((file) => file.path === "src/index.ts")?.content, "export const answer = 42\n");
      assert.equal(details.files.find((file) => file.path === "logo.png")?.kind, "binary");
      assert.equal(details.files.find((file) => file.path === "logo.png")?.content, undefined);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });

  // 二进制 tar 清单校验的安全语义：这些行为由 src 侧解析器实现，必须持续有覆盖。
  function tarHeader(name, type, size, prefix = "") {
    const header = Buffer.alloc(512);
    header.write(name.slice(0, 99), 0, "utf8");
    header.write(type === "5" ? "0000755\0" : "0000644\0", 100, "ascii");
    header.write("0000000\0", 108, "ascii");
    header.write("0000000\0", 116, "ascii");
    header.write(size.toString(8).padStart(11, "0") + "\0", 124, "ascii");
    header.write("00000000000\0", 136, "ascii");
    header.fill(0x20, 148, 156);
    header[156] = type.charCodeAt(0);
    header.write("ustar\0", 257, "ascii");
    header.write("00", 263, "ascii");
    header.write(prefix.slice(0, 154), 345, "utf8");
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
    return header;
  }

  function tarEntry(name, type, payload = Buffer.alloc(0), prefix = "") {
    const header = tarHeader(name, type, payload.length, prefix);
    const padded = Buffer.alloc(Math.ceil(payload.length / 512) * 512);
    payload.copy(padded);
    return Buffer.concat([header, padded]);
  }

  // pax 记录 "<len> <key>=<value>\n"：len 含自身长度，位数依赖自身，迭代收敛。
  function paxPayload(records) {
    const parts = [];
    for (const [key, value] of Object.entries(records)) {
      let length = key.length + value.length + 4;
      for (;;) {
        const next = key.length + value.length + 3 + String(length).length;
        if (next === length) break;
        length = next;
      }
      parts.push(`${length} ${key}=${value}\n`);
    }
    return Buffer.from(parts.join(""));
  }

  function pluginTarball(entries) {
    const gzip = execFileSync("gzip", ["-c"], {
      input: Buffer.concat([...entries, Buffer.alloc(1024)]),
      maxBuffer: 16 * 1024 * 1024,
    });
    return gzip;
  }

  function validManifestEntries() {
    const manifest = Buffer.from(JSON.stringify({ name: "p", version: "1.0.0", dsh: { manifestVersion: 1 } }));
    return [tarEntry("package/", "5"), tarEntry("package/package.json", "0", manifest)];
  }

  test("rejects tar entries that are symlinks, hardlinks or device nodes", () => {
    for (const type of ["2", "1", "3", "4", "6"]) {
      const tarball = pluginTarball([...validManifestEntries(), tarEntry("package/evil", type)]);
      assert.throws(() => inspectPluginTarball(tarball), /链接或特殊文件/);
    }
  });

  test("rejects path traversal entries including pax path overrides", () => {
    for (const name of ["../evil", "package/../../evil", "/absolute/evil"]) {
      const tarball = pluginTarball([...validManifestEntries(), tarEntry(name, "0", Buffer.from("x"))]);
      assert.throws(() => inspectPluginTarball(tarball), /不安全的路径/);
    }
    // pax 'x' 扩展头：path 覆盖到安全之外必须同样被拒绝。
    const tarball = pluginTarball([
      tarEntry("PaxHeader/evil", "x", paxPayload({ path: "package/../../evil" })),
      ...validManifestEntries(),
    ]);
    assert.throws(() => inspectPluginTarball(tarball), /不安全的路径/);
  });

  test("accepts long filenames carried by pax path or GNU longname entries", () => {
    const longName = `package/${"a".repeat(120)}.js`;
    for (const carrier of [
      () => {
        const payload = paxPayload({ path: longName });
        return [
          tarEntry("PaxHeader/long", "x", payload),
          tarEntry("package/" + "a".repeat(90), "0", Buffer.from("x")),
        ];
      },
      () => [
        tarEntry("././@LongLink", "L", Buffer.from(longName + "\0")),
        tarEntry("package/" + "a".repeat(90), "0", Buffer.from("x")),
      ],
    ]) {
      const tarball = pluginTarball([...validManifestEntries(), ...carrier()]);
      assert.equal(inspectPluginTarball(tarball).packageName, "p");
    }
  });

  test("rejects truncated or malformed archives and pax global headers", () => {
    const garbage = Buffer.from("not a gzip at all");
    assert.throws(() => inspectPluginTarball(garbage), /不是有效的 \.tgz/);
    const truncated = pluginTarball(validManifestEntries()).subarray(0, 20);
    assert.throws(() => inspectPluginTarball(truncated), /不是有效的 \.tgz|清单格式异常/);
    const withGlobal = pluginTarball([
      tarEntry("PaxHeader/global", "g", paxPayload({ comment: "x" })),
      ...validManifestEntries(),
    ]);
    assert.throws(() => inspectPluginTarball(withGlobal), /不支持的归档格式/);
  });

  test("rejects a package without the dsh field", () => {
    const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-test-"));
    try {
      const pkgDir = join(workdir, "package");
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: "plain", version: "1.0.0" }));
      const tarballPath = join(workdir, "pkg.tgz");
      execFileSync("tar", ["-czf", tarballPath, "-C", workdir, "package"]);
      assert.throws(() => inspectPluginTarball(readFileSync(tarballPath)), /dsh 字段/);
    } finally {
      rmSync(workdir, { recursive: true, force: true });
    }
  });
});
