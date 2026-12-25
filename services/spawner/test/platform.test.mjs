/** 全局模型/插件分发的基础设施单测（不连数据库、不发网络请求）。 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";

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

  test("rejects a link in a plugin even when the target is an ordinary package file", () => {
    const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-test-"));
    try {
      const pkgDir = join(workdir, "package");
      mkdirSync(pkgDir);
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify({
        name: "dsh-link-test", version: "1.0.0", dsh: { manifestVersion: 1 },
      }));
      symlinkSync("package.json", join(pkgDir, "alias.json"));
      const archive = execFileSync("tar", ["-czf", "-", "-C", workdir, "package"]);
      assert.throws(() => inspectPluginTarball(archive), /不允许的链接/);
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

  test("rejects valid gzip with a truncated tar stream", () => {
    // 与「截断 gzip 头」不同：gzip 完整、tar 流在条目中途结束，必须走 scanTarEntries 的边界检查。
    
    const full = Buffer.concat([...validManifestEntries(), Buffer.alloc(1024)]);
    for (const cut of [512, 700, 1024]) {
      const partial = gzipSync(full.subarray(0, cut));
      assert.throws(() => inspectPluginTarball(partial), /清单格式异常/);
      // 夹具自证：截断后的流确实能正常 gunzip（不是 gzip 层失败）。
      assert.equal(gunzipSync(partial).length, cut);
    }
  });

  test("rejects entries with corrupted header checksums", () => {
    const entries = validManifestEntries();
    for (const corrupt of entries) {
      const corrupted = Buffer.from(corrupt);
      corrupted[100] ^= 0x01; // 篡改 mode 域：存储校验和不再匹配头部内容
      const tarball = pluginTarball(entries.map((entry) => (entry === corrupt ? corrupted : entry)));
      assert.throws(() => inspectPluginTarball(tarball), /清单格式异常/);
    }
    // 控制组：未篡改的同构造必须接受，证明断言针对的是校验和而非夹具其他缺陷。
    assert.equal(inspectPluginTarball(pluginTarball(validManifestEntries())).packageName, "p");
  });

  test("enforces the extracted-bytes cap on declared sizes", () => {
    // 声明大小超 100MB 即拒绝，无需真实数据（上限在跳读载荷前生效）。
    const header = tarHeader("package/big.bin", "0", 100 * 1024 * 1024 + 1);
    const tarball = pluginTarball([...validManifestEntries(), header]);
    assert.throws(() => inspectPluginTarball(tarball), /超过安全上限/);
    // pax size 覆盖同样计入上限。
    const bigOverride = pluginTarball([
      tarEntry("PaxHeader/big", "x", paxPayload({ size: String(100 * 1024 * 1024 + 1) })),
      ...validManifestEntries(),
    ]);
    assert.throws(() => inspectPluginTarball(bigOverride), /超过安全上限/);
  });

  test("enforces the entry-count cap on real entries only", () => {
    const many = [];
    for (let i = 0; i < 5001; i++) many.push(tarEntry(`package/f${i}`, "0"));
    assert.throws(() => inspectPluginTarball(pluginTarball([...validManifestEntries(), ...many])), /文件数量过多/);
    // 恰好 5000 个真实条目（含 manifest 两条）可接受，证明计数不含末尾填充且边界正确。
    const justUnder = validManifestEntries();
    for (let i = 0; i < 4998; i++) justUnder.push(tarEntry(`package/f${i}`, "0"));
    assert.equal(inspectPluginTarball(pluginTarball(justUnder)).packageName, "p");
    // x/L 元数据头不占名额：2500 个文件各带一个 x 头（合计 2500 元数据头）仍应接受。
    const withMeta = validManifestEntries();
    for (let i = 0; i < 2500; i++) {
      withMeta.push(tarEntry("PaxHeader/f" + i, "x", paxPayload({ mtime: "1" })));
      withMeta.push(tarEntry(`package/m${i}`, "0"));
    }
    assert.equal(inspectPluginTarball(pluginTarball(withMeta)).packageName, "p");
  });

  test("enforces the decompressed archive output cap", () => {
    // 129MB 全零 tar：gzip 很小，解压输出超 128MB 上限，gunzipSync 拒绝。
    
    const huge = gzipSync(Buffer.alloc(129 * 1024 * 1024));
    assert.throws(() => inspectPluginTarball(huge), /不是有效的 \.tgz/);
  });

  // GNU base-256：首字节 0x80 是标记位，其余 95 位是大端数值。
  function base256Bytes(value) {
    const bytes = Buffer.alloc(12);
    let rest = BigInt(value);
    for (let i = 11; i >= 0; i--) {
      bytes[i] = Number(rest & 0xffn);
      rest >>= 8n;
    }
    bytes[0] |= 0x80;
    return bytes;
  }

  function base256Entry(name, value) {
    const header = tarHeader(name, "0", 0);
    base256Bytes(value).copy(header, 124);
    header.fill(0x20, 148, 156); // 重算校验和前 chksum 域必须按空格参与
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, "ascii");
    return header;
  }

  test("decodes small base-256 sizes and rejects out-of-range ones", () => {
    // size=3 的 base256 头必须正常解码并接受。
    const small = pluginTarball([
      ...validManifestEntries(),
      base256Entry("package/tiny", 3),
      Buffer.concat([Buffer.from("abc"), Buffer.alloc(509)]),
    ]);
    assert.equal(inspectPluginTarball(small).packageName, "p");
    // 2^63 与 2^63+3：超出安全范围必须拒绝（评审实测旧实现把 2^63+3 错解为 3 放行扫描路径）。
    for (const value of [2n ** 63n, 2n ** 63n + 3n, 2n ** 64n + 3n]) {
      const tarball = pluginTarball([...validManifestEntries(), base256Entry("package/huge", value)]);
      assert.throws(() => inspectPluginTarball(tarball), /超过安全上限/);
    }
    // 负数（补码）：同样按溢出拒绝，绝不参与跳读。
    const negative = pluginTarball([...validManifestEntries(), base256Entry("package/neg", 2n ** 95n - 1n)]);
    assert.throws(() => inspectPluginTarball(negative), /超过安全上限/);
  });

  test("follows pax size overrides across 512-block boundaries", () => {
    // pax size=600、header size=5：跳读按 600 对齐到 1024，后续条目仍能正确解析。
    
    const fileHeader = tarHeader("package/padded.bin", "0", 5);
    const fileRegion = Buffer.alloc(1024); // 按 pax 声明 600 对齐 1024 的物理存储
    fileRegion.write("hello", 0, "ascii");
    const rest = validManifestEntries();
    const tar = Buffer.concat([
      tarEntry("PaxHeader/padded", "x", paxPayload({ size: "600" })),
      fileHeader,
      fileRegion,
      ...rest,
      Buffer.alloc(1024),
    ]);
    const info = inspectPluginTarball(gzipSync(tar));
    assert.equal(info.packageName, "p");
  });

  test("rejects mixed or stacked x/L path overrides", () => {
    const evil = Buffer.from("evil");
    const xPath = tarEntry("PaxHeader/a", "x", paxPayload({ path: "package/a.js" }));
    const lEntry = tarEntry("././@LongLink", "L", Buffer.from("package/b.js\0"));
    // x path 之后再来 L、连续两个 x path：优先级在 GNU/bsdtar 之间不一致，整体拒绝。
    for (const entries of [
      [xPath, lEntry, tarEntry("package/x", "0", evil)],
      [xPath, tarEntry("PaxHeader/c", "x", paxPayload({ path: "package/c.js" })), tarEntry("package/x", "0", evil)],
    ]) {
      const tarball = pluginTarball([...validManifestEntries(), ...entries]);
      assert.throws(() => inspectPluginTarball(tarball), /清单格式异常/);
    }
    // L 载荷路径本身越界：到达即拒绝，不等到最终覆盖值。
    const evilL = pluginTarball([
      ...validManifestEntries(),
      tarEntry("././@LongLink", "L", Buffer.from("../evil.js\0")),
      tarEntry("package/x", "0", evil),
    ]);
    assert.throws(() => inspectPluginTarball(evilL), /不安全的路径/);
  });

  test("rejects absolute raw names hidden behind a ustar prefix", () => {
    // rawName 以 / 开头但拼接 prefix 后不再 startsWith '/'——必须对拼接前的 rawName 单独判绝对路径。
    const entry = tarEntry("/etc/passwd", "0", Buffer.from("x"), "package");
    const tarball = pluginTarball([...validManifestEntries(), entry]);
    assert.throws(() => inspectPluginTarball(tarball), /不安全的路径/);
  });

  test("rejects consecutive x headers regardless of field overlap", () => {
    // 2026-12-22 二审 P1：GNU tar 只应用最后一个 x（前一个 path/size 整体丢弃），
    // bsdtar 直接失败——合并语义无法与各解包器一致，连续扩展头一律拒绝。
    const file = () => tarEntry("package/f.js", "0", Buffer.from("x"));
    const xSize = () => tarEntry("PaxHeader/s", "x", paxPayload({ size: "1" }));
    const xPath = () => tarEntry("PaxHeader/p", "x", paxPayload({ path: "package/f.js" }));
    const xMeta = () => tarEntry("PaxHeader/m", "x", paxPayload({ mtime: "1" }));
    for (const pair of [
      [xSize(), xPath()],  // 二审 P1 原始构造：x(size=小) → x(path)
      [xSize(), xMeta()],  // x(size) → x(metadata only)
      [xMeta(), xSize()],  // 反向
      [xPath(), xMeta()],  // x(path) 后跟只含 mtime 的 x
      [xMeta(), xMeta()],  // 连续两个纯元数据 x 同样拒绝
      [xPath(), tarEntry("././@LongLink", "L", Buffer.from("package/g.js\0"))],  // x → L
    ]) {
      const tarball = pluginTarball([...validManifestEntries(), ...pair, file()]);
      assert.throws(() => inspectPluginTarball(tarball), /清单格式异常/);
    }
    // 控制组：单个 x（含 path+size+元数据）+ 真实条目仍接受。
    const single = pluginTarball([
      ...validManifestEntries(),
      tarEntry("PaxHeader/one", "x", paxPayload({ mtime: "1", size: "1" })),
      file(),
    ]);
    assert.equal(inspectPluginTarball(single).packageName, "p");
  });

  test("entries after a zero block are unreachable for scanner and extractor alike", () => {
    // 系统 tar（GNU/bsd 一致）在首个零块停止读取——零块之后的数据对解包器
    // 不可达，扫描在同一位置结束与之语义一致，接受是正确的（控制组）。
    // 真正的危险是扫描在解包器仍可读的位置提前终止（载荷内零块偏移错位），
    // 已由「连续 x 拒绝」与「未决扩展头遇零块拒绝」封死，见相邻用例。
    const hiddenSymlink = tarEntry("package/hidden-link", "2");
    const tar = Buffer.concat([
      ...validManifestEntries(),
      tarEntry("package/f.js", "0", Buffer.from("x")),
      Buffer.alloc(512), // 零块：归档对一切 tar 实现到此为止
      hiddenSymlink,
      Buffer.alloc(1024),
    ]);
    assert.equal(inspectPluginTarball(gzipSync(tar)).packageName, "p");
    // 带未决扩展头时结尾零块必须拒绝：x 头之后直接放零块，
    // 防止载荷错位后扫描器读到「假结尾」而解包器按真实大小继续。
    const dangling = gzipSync(Buffer.concat([
      ...validManifestEntries(),
      tarEntry("PaxHeader/d", "x", paxPayload({ mtime: "1" })),
      Buffer.alloc(1024),
    ]));
    assert.throws(() => inspectPluginTarball(dangling), /清单格式异常/);
  });

  test("rejects undercounted sizes with hidden trailing entries", () => {
    // 二审 P1 构造的小尺寸等效：x(size=1) → x(path) → 真实头声明 4096，
    // 载荷里放零块、其后藏符号链接。连续 x 必须先行拒绝，纵深二层是
    // 大声明本身超限时拒绝。手工构造不走 pluginTarball 的自动 size。
    const xSize = tarEntry("PaxHeader/s", "x", paxPayload({ size: "1" }));
    const xPath = tarEntry("PaxHeader/p", "x", paxPayload({ path: "package/big.txt" }));
    const realHeader = tarHeader("package/home.txt", "0", 4096);
    const payload = Buffer.concat([Buffer.from("UNDERCOUNT-PROOF"), Buffer.alloc(4096 - 16)]);
    const hiddenSymlink = tarEntry("package/hidden-link", "2");
    const tar = Buffer.concat([
      ...validManifestEntries(),
      xSize, xPath, realHeader, payload,
      hiddenSymlink,
      Buffer.alloc(1024),
    ]);
    assert.throws(() => inspectPluginTarball(gzipSync(tar)), /清单格式异常/);
  });

  test("truncates oversized text files in tarball details", () => {
    // details 单文件文本内联上限 1MiB：超大文本只保留前缀并标记 truncated。
    const bigContent = Buffer.alloc(2 * 1024 * 1024, "a");
    const entries = [...validManifestEntries(), tarEntry("package/big.txt", "0", bigContent)];
    const details = inspectPluginTarballDetails(pluginTarball(entries));
    const big = details.files.find((file) => file.path === "big.txt");
    assert.equal(big.size, 2 * 1024 * 1024);
    assert.equal(big.truncated, true);
    assert.equal(big.content.length < big.size, true);
    // 控制组：小文本完整保留且无截断标记。
    const small = details.files.find((file) => file.path === "package.json");
    assert.equal(small.truncated, undefined);
    // 二进制不读内容：构造 2MiB png 的 size 正确且无 content。
    const binEntries = [...validManifestEntries(), tarEntry("package/blob.png", "0", bigContent)];
    const binDetails = inspectPluginTarballDetails(pluginTarball(binEntries));
    const blob = binDetails.files.find((file) => file.path === "blob.png");
    assert.equal(blob.size, 2 * 1024 * 1024);
    assert.equal(blob.content, undefined);
  });

  test("rejects malformed numeric metadata consistently across platforms", () => {
    // GNU tar 对 uid/mtime 的畸形值整包 rc2、bsdtar 忽略——扫描层统一拒绝。
    for (const records of [
      { mtime: "not-a-number" }, { mtime: "123junk" }, { uid: "-1" },
      { uid: "4294967296" }, { uid: "99999999999999999999999999" }, { gid: "abc" },
    ]) {
      const tarball = pluginTarball([
        tarEntry("PaxHeader/n", "x", paxPayload(records)),
        ...validManifestEntries(),
      ]);
      assert.throws(() => inspectPluginTarball(tarball), /清单格式异常/);
    }
    // 合法值（含负数与小数秒 mtime，node-tar 的真实产出）放行。
    for (const records of [{ mtime: "1766396400.5" }, { mtime: "-123" }, { uid: "1000", gid: "4294967295" }]) {
      const tarball = pluginTarball([
        tarEntry("PaxHeader/n", "x", paxPayload(records)),
        ...validManifestEntries(),
      ]);
      assert.equal(inspectPluginTarball(tarball).packageName, "p");
    }
  });

  test("rejects GNU sparse archives including handcrafted huge realsize", () => {
    // 真实 GNU tar --sparse --format=posix 产物（gzip 1.5KB，解出逻辑 136MB 稀疏文件）。
    const gnuSparsePosix = Buffer.from(
      "H4sIAAAAAAAAA+3XTW/TMBwH4J7zKaqeUWbntZ20K3BCSAjuGYQRWLupHTCB+O6kZRVj3QuH0jHteS5W7URx6/7+dtK9l83587Z5184Xe6fN20/NUTvYstCrimLV9q62IeZxEMs8ZnldhzIOQoxVzAbD821P5DqfF2fNvJ/KLp71H8rDcHrWTduDWE/qSSz6dUjLYjzuV2VcJdlk2GyM5uNiEqss6W99e/Ot9/3F+CsXkd/7l89YZryuy19ttWpjXf7O/7IW/Jn/rMj6/Jf/clJr6/x//XzcNbOjG6+7a/yBWq//5i6QflyczLbyjLvrf3Zl/YuQRfV/F26v//3oZv2/PGoDeODW+d966C9Z5b8qbqz/MZRX81+HYjDcSSYfef3/Ppo103a0P1qcNvNFezo/OWxHT0Zf+o2gO5n1/TENaeh73i0+jPa/j6bNrHvfLs7erC+IP36I+sN1zf5/2B2lh90Wq8Bd+38eN85/dV8u7P87kGXDZy9ep7/Sn06bjyfzg5hc6e1mfW9I8vJy77JuHKz/Phf/mSTPL18yb5vjRfetPyDkVR6XJ4PlG+U15426riZ5fsNxI6tiGYrVy+g1x42LW+/7d3yo1gvYr9qr1aI97Y7bNCursiy2VQlu2/+LEOPm+1/d1wT7/y7kSUhiKMZlXSWrlIZ6XCRFmFx8XIU2iBcAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMAjdX7fEwAAAAAAAGC7fgL7+Ei+AEAQAA==",
      "base64",
    );
    assert.throws(() => inspectPluginTarball(gnuSparsePosix), /不支持的归档格式/);
    assert.throws(() => inspectPluginTarballDetails(gnuSparsePosix), /不支持的归档格式/);
    // 手工大 realsize 变体：522B 级归档声明 10TB 逻辑大小，同样必须在扫描层拒绝。
    for (const sparseKeys of [
      { "GNU.sparse.major": "1", "GNU.sparse.minor": "0", "GNU.sparse.name": "package/big.bin", "GNU.sparse.realsize": "10000000000000" },
      { "GNU.sparse.major": "0", "GNU.sparse.minor": "1", "GNU.sparse.numblocks": "1" },
    ]) {
      const tarball = pluginTarball([
        tarEntry("PaxHeader/sparse", "x", paxPayload(sparseKeys)),
        ...validManifestEntries(),
      ]);
      assert.throws(() => inspectPluginTarball(tarball), /不支持的归档格式/);
    }
    // 控制组：同结构的纯元数据 x 头仍接受，证明拒绝针对 GNU.sparse.* 而非 x 头本身。
    const benign = pluginTarball([
      tarEntry("PaxHeader/ok", "x", paxPayload({ mtime: "123", uname: "w" })),
      ...validManifestEntries(),
    ]);
    assert.equal(inspectPluginTarball(benign).packageName, "p");
  });

  test("rejects unknown and extraction-affecting pax keywords", () => {
    for (const key of ["linkpath", "GNU.whatever", "SCHILY.xxx", "devmajor", "mystery.key"]) {
      const records = { mtime: "1" };
      records[key] = "1";
      const tarball = pluginTarball([
        tarEntry("PaxHeader/k", "x", paxPayload(records)),
        ...validManifestEntries(),
      ]);
      assert.throws(() => inspectPluginTarball(tarball), /不支持的归档格式/);
    }
    // 白名单内的无害元数据放行。
    const ok = pluginTarball([
      tarEntry("PaxHeader/ok", "x", paxPayload({
        mtime: "1", atime: "2", ctime: "3", uname: "u", gname: "g",
        "SCHILY.xattr.user.k": "v", "LIBARCHIVE.xattr.user.k": "v",
      })),
      ...validManifestEntries(),
    ]);
    assert.equal(inspectPluginTarball(ok).packageName, "p");
  });

  test("rejects malformed pax record lengths and missing newlines", () => {
    function rawPaxTarball(payloadText) {
      return pluginTarball([
        tarEntry("PaxHeader/bad", "x", Buffer.from(payloadText)),
        ...validManifestEntries(),
      ]);
    }
    // hex 长度、缺失结尾换行、key 为空：GNU/bsdtar 按 malformed pax 拒绝，解析器必须一致。
    for (const payload of ["0x19 path=package/a\n", "26 path=package/abcdef", "8 =v\n12 path=x\n"]) {
      assert.throws(() => inspectPluginTarball(rawPaxTarball(payload)), /清单格式异常/);
    }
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
