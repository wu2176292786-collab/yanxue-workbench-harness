import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DockerRuntime } from '../src/instances/docker-runtime.ts';

const id = 'b'.repeat(64);
const synthetic = 'synthetic.payload.replacement';

// Run the submitted in-container program over a disposable directory. The fake CLI
// never touches /data, even if the test process is running as root in CI.
function fixture(t, mode = 'ok') {
  const dir = mkdtempSync(join(tmpdir(), 'yx-token-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'token');
  const dockerBin = join(dir, 'docker.cjs');
  const log = join(dir, 'args.json');
  writeFileSync(file, 'previous', {mode: 0o400});
  writeFileSync(dockerBin, `#!/usr/bin/env node
const fs = require('node:fs');
const vm = require('node:vm');
const mode = ${JSON.stringify(mode)};
const args = process.argv.slice(2);
if (args[0] === 'inspect') { process.stdout.write('harness\\n'); process.exit(0); }
process.chdir(__dirname);
fs.writeFileSync('args.json', JSON.stringify(args));
if (mode === 'fail') {
  const value = fs.readFileSync(0);
  process.stdout.write(value);
  process.stderr.write(value);
  process.exitCode = 1;
} else {
  const input = fs.readFileSync(0);
  // Whitelist the operations of the writer and keep all actual filesystem I/O local.
  const local = p => { if (!/^[.a-zA-Z0-9_-]+$/.test(p) || p === '..') throw Error('nonlocal path'); return p; };
  const files = {
    readFileSync(fd) {
      if (fd !== 0) throw Error('expected stdin');
      return mode === 'short' ? input.subarray(0, -1) : input;
    },
    statSync(p) { return {...fs.statSync(local(p)), uid: 10001, mode: mode === 'public' ? 0o755 : 0o700}; },
    openSync(p, flags, permissions) {
      local(p);
      if (p === 'token' || flags !== 'wx' || permissions !== 0o400) throw Error('unsafe open');
      if (mode === 'collision') fs.writeFileSync(p, 'not ours');
      return fs.openSync(p, flags, permissions);
    },
    writeFileSync(fd, data) { if (typeof fd !== 'number') throw Error('no fd'); fs.writeFileSync(fd, data); },
    fchmodSync: fs.fchmodSync, closeSync: fs.closeSync,
    renameSync(p, to) {
      if (to !== 'token' || (fs.statSync(local(p)).mode & 0o777) !== 0o400 ||
          fs.readFileSync(to, 'utf8') !== 'previous' || !fs.readFileSync(p).equals(input)) throw Error('non-atomic');
      if (mode === 'rename') throw Error('synthetic rename failure');
      fs.renameSync(p, to);
    },
    unlinkSync(p) { fs.unlinkSync(local(p)); },
  };
  const pilot = mode === 'pilot';
  const directory = pilot ? '/tmp/yx-pilot-tenant' : '/data/tenant';
  const localProcess = {
    env: { YX_EXPERT_PROFILE: pilot ? 'study-experts' : 'study-lite' },
    argv: ['node', ...args.slice(8)],
    getuid: () => mode === 'root' ? 0 : 10001,
    chdir(p) { if (p !== directory) throw Error('wrong directory'); },
    cwd: () => mode === 'symlink' ? '/data/other' : directory,
    exit: code => process.exit(code),
  };
  vm.runInNewContext(args[7], {
    process: localProcess,
    require(name) {
      if (name === 'node:fs') return files;
      if (name === 'node:crypto') return require(name);
      throw Error('unexpected import');
    },
  });
}
`, { mode: 0o700 });
  const runtime = new DockerRuntime({dockerBin, endpointMode:'container-ip', network:'', publishHost:'', memoryMb:768, pidsLimit:256});
  return {dir, file, runtime, log};
}

test('only stdin transports the credential; replace atomically under the image user', async t => {
  const {runtime, file, log, dir} = fixture(t);
  const previous = statSync(file).ino;
  await runtime.replaceTenantToken(id, synthetic);
  const args = JSON.parse(readFileSync(log, 'utf8'));
  assert.deepEqual(args.slice(0,7), ['exec','-i','-u','harness',id,'node','-e']);
  assert.ok(!args.join(' ').includes(synthetic));
  assert.equal(readFileSync(file, 'utf8'), synthetic);
  assert.notEqual(statSync(file).ino, previous);
  assert.equal(statSync(file).mode & 0o777, 0o400);
  assert.deepEqual(readdirSync(dir).sort(), ['args.json','docker.cjs','token']);
});

test('only a pilot image accepts a pilot renewal and the regular writer cannot target it', async t => {
  const pilot = fixture(t, 'pilot');
  const regular = fixture(t);
  await assert.rejects(pilot.runtime.replaceTenantToken(id, synthetic));
  await assert.rejects(regular.runtime.replaceTenantToken(id, synthetic, 'pilot'));
  for (const { file } of [pilot, regular]) assert.equal(readFileSync(file, 'utf8'), 'previous');
  await pilot.runtime.replaceTenantToken(id, synthetic, 'pilot');
  assert.equal(readFileSync(pilot.file, 'utf8'), synthetic);
  assert.equal(statSync(pilot.file).mode & 0o777, 0o400);
});

for (const mode of ['fail', 'short', 'root', 'public', 'symlink', 'rename', 'collision']) {
  test(`keep previous credential on ${mode} and discard CLI output`, async t => {
    const {runtime, file, dir} = fixture(t, mode);
    await assert.rejects(runtime.replaceTenantToken(id, synthetic), error => {
      assert.equal(error.name, 'ContainerRuntimeError');
      assert.ok(![String(error), error.stack, JSON.stringify(error)].join('').includes(synthetic));
      assert.equal(error.cause, undefined);
      return true;
    });
    assert.equal(readFileSync(file, 'utf8'), 'previous');
    const extra = readdirSync(dir).filter(p => !['token','docker.cjs','args.json'].includes(p));
    assert.deepEqual(extra.map(p => readFileSync(join(dir,p), 'utf8')), mode === 'collision' ? ['not ours'] : []);
  });
}

test('reject unverified container references and malformed input before starting docker', async t => {
  const {runtime, log} = fixture(t);
  for (const invalid of ['--user=0', '', id.slice(0,12)]) await assert.rejects(runtime.replaceTenantToken(invalid, synthetic));
  for (const invalid of ['', 'bad\ninput', 'a.b.c\n', 'a.b.' + 'x'.repeat(8192)]) await assert.rejects(runtime.replaceTenantToken(id, invalid));
  assert.equal(existsSync(log), false);
});
