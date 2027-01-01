// Public entry point and command-line tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as es3d from '../src/index.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const cli = (...args) => spawnSync(process.execPath, ['scripts/es3d-cli.mjs', ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

test('the package entry exposes the pipeline and runs without a browser', () => {
  const r = es3d.compile('es3d version=1 { repeat n=3 step="translate(2,0,0)" { box s=0.5 } }');
  assert.ok(r.ok);
  assert.equal(r.scene.count, 3);
  const back = es3d.parse(es3d.serialize(r.doc, { syntax: 'json', pretty: false }));
  assert.equal(es3d.serialize(back, { syntax: 'compact', pretty: false }), es3d.serialize(r.doc, { syntax: 'compact', pretty: false }));
  assert.equal(typeof es3d.createRenderer, 'function');
  const camera = new es3d.Camera().frame(r.scene.bounds);
  assert.ok(camera.distance > 0);
});

test('es3d CLI: validate exit codes and canonical diagnostics', () => {
  const ok = cli('validate', 'docs/public/examples/02-primitives.es3d');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /0 errors/);
  const bad = cli('validate', 'docs/public/examples/13-error-demo.es3d');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /ES3D Parse Error\nline \d+, column \d+\n\nUnknown attribute: raduis\n\nDid you mean: radius\?/);
  const usage = cli('frobnicate', 'x.es3d');
  assert.equal(usage.status, 2);
});

test('es3d CLI: stats --json reports invalid documents like validate --json', () => {
  const file = 'docs/public/examples/13-error-demo.es3d';
  const stats = cli('stats', '--json', file);
  assert.equal(stats.status, 1);
  assert.equal(stats.stderr, '');
  const report = JSON.parse(stats.stdout);
  assert.equal(report.ok, false);
  assert.ok(report.diagnostics.length > 0);
  assert.deepEqual(report, JSON.parse(cli('validate', '--json', file).stdout));
});

test('es3d CLI: validate reports geometry errors such as a revolve that crosses the axis', () => {
  const run = (args, input) => spawnSync(process.execPath, ['scripts/es3d-cli.mjs', ...args], { cwd: root, encoding: 'utf8', input });
  const bad = '<es3d version="1"><revolve d="M-1,0 L1,0 L1,1 Z"/></es3d>';
  const good = '<es3d version="1"><revolve d="M0.5,0 L1,0 L1,1 L0.5,1 Z"/></es3d>';
  const text = run(['validate', '-'], bad);
  assert.equal(text.status, 1, text.stderr);
  assert.match(text.stderr, /The revolve profile crosses the axis/);
  assert.match(text.stdout, /1 error/);
  const json = run(['validate', '-', '--json'], bad);
  assert.equal(json.status, 1, json.stderr);
  const body = JSON.parse(json.stdout);
  assert.equal(body.ok, false);
  assert.equal(body.diagnostics[0].code, 'E_REVOLVE_AXIS');
  const stats = run(['stats', '-'], bad);
  assert.equal(stats.status, 1, stats.stderr);
  assert.match(stats.stderr, /The revolve profile crosses the axis/);
  const stl = run(['stl', '-', '--ascii'], bad);
  assert.equal(stl.status, 1, stl.stderr);
  assert.match(stl.stderr, /The revolve profile crosses the axis/);
  const ok = run(['validate', '-'], good);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /0 errors/);
});

test('es3d CLI: validate reports a polygon that encloses no area', () => {
  const run = (input) => spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'validate', '-'], { cwd: root, encoding: 'utf8', input });
  const empty = run('<es3d version="1"><polygon points="0,0 1,0 2,0"/></es3d>');
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(empty.stderr, /The polygon encloses no area/);
  assert.match(empty.stdout, /0 errors, 1 warning/);
  const bow = run('<es3d version="1"><polygon points="0,0 1,1 0,1 1,0"/></es3d>');
  assert.equal(bow.status, 0, bow.stderr);
  assert.match(bow.stderr, /The polygon encloses no area/);
  const dup = run('<es3d version="1"><polygon points="0,0 1,0 1,0"/></es3d>');
  assert.equal(dup.status, 0, dup.stderr);
  assert.match(dup.stderr, /fewer than three distinct points/);
  assert.match(dup.stderr, /The polygon encloses no area/);
  const cross = run('<es3d version="1"><polygon points="0,0 4,1 0,2 3,3 3,-1"/></es3d>');
  assert.equal(cross.status, 0, cross.stderr);
  assert.match(cross.stderr, /self-intersecting/);
  const good = run('<es3d version="1"><polygon points="0,0 1,0 0,1"/></es3d>');
  assert.equal(good.status, 0, good.stderr);
  assert.equal(good.stderr, '');
  assert.match(good.stdout, /0 errors, 0 warnings/);
});

test('es3d CLI: repeated warnings group in text and stay in json', () => {
  const src = `<es3d version="1.1">${'<polygon points="0,0 1,0 0,1"><x-anchors nodes="a b c"/></polygon>'.repeat(4)}</es3d>`;
  const run = (args) => spawnSync(process.execPath, ['scripts/es3d-cli.mjs', ...args], { cwd: root, encoding: 'utf8', input: src });
  const text = run(['validate', '-']);
  assert.equal(text.status, 0, text.stderr);
  assert.equal(text.stderr.split('Extension element <x-anchors>').length - 1, 1);
  assert.match(text.stderr, /Reported 4 times\. Showing the first\./);
  assert.match(text.stdout, /0 errors, 4 warnings, 4 instances/);
  const json = run(['validate', '-', '--json']);
  assert.equal(json.status, 0, json.stderr);
  const body = JSON.parse(json.stdout);
  assert.equal(body.ok, true);
  assert.equal(body.diagnostics.filter((d) => d.code === 'W_EXTENSION').length, 4);
});

test('es3d CLI: OBJ export needs -o and writes the .mtl beside it', () => {
  const ex = 'docs/public/examples/01-rotating-cube.es3d';
  const stdout = cli('obj', ex);
  assert.equal(stdout.status, 2, stdout.stderr);
  assert.match(stdout.stderr, /OBJ needs -o/);
  assert.doesNotMatch(stdout.stdout, /mtllib/);
  const help = cli('--help').stdout;
  assert.match(help, /obj\s+export Wavefront OBJ and \.mtl; needs -o/);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-cli-obj-'));
  try {
    const obj = path.join(tmp, 'cube.obj');
    const r = cli('obj', ex, '-o', obj);
    assert.equal(r.status, 0, r.stderr);
    const text = fs.readFileSync(obj, 'utf8');
    assert.match(text, /^# ES3D export: cube\nmtllib cube\.mtl\n/);
    const mtl = path.join(tmp, 'cube.mtl');
    assert.ok(fs.existsSync(mtl), 'cube.mtl');
    assert.match(fs.readFileSync(mtl, 'utf8'), /newmtl /);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('es3d CLI: every documented export command runs, and glb honours its options', () => {
  const ex = 'docs/public/examples/02-primitives.es3d';
  for (const cmd of ['x3d', 'usd', 'scad', 'js']) {
    const r = cli(cmd, ex);
    assert.equal(r.status, 0, `${cmd}: ${r.stderr}`);
    assert.ok(r.stdout.length > 0, cmd);
  }
  const help = cli('--help').stdout;
  for (const cmd of help.split('Options')[0].matchAll(/^ {2}(\w+) {2,}/gm)) {
    const r = cli(cmd[1]);
    assert.doesNotMatch(r.stderr, /unknown command/, `${cmd[1]} is in --help but rejected`);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-cli-'));
  try {
    const glb = (...args) => {
      const out = path.join(tmp, `${args.join('_') || 'plain'}.glb`);
      const r = cli('glb', ex, '-o', out, ...args);
      assert.equal(r.status, 0, r.stderr);
      return es3d.parseGLB(new Uint8Array(fs.readFileSync(out))).json;
    };
    assert.ok(!(glb().extensionsUsed || []).includes('KHR_mesh_quantization'));
    assert.ok(glb('--quantize').extensionsRequired.includes('KHR_mesh_quantization'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('es3d CLI: bad option values fail instead of being ignored', () => {
  const ex = 'docs/public/examples/02-primitives.es3d';
  for (const args of [['--lod', 'abc'], ['--lod', '7'], ['--precision', 'x'], ['--up', 'q']]) {
    const r = cli('obj', ex, ...args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, new RegExp(args[0]));
  }
  const one = spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'validate', '-'], { cwd: root, encoding: 'utf8', input: 'es3d version=1 { box }' });
  assert.match(one.stdout, /, 1 instance$/m);
});

test('es3d CLI: optimize and expand honour --precision', () => {
  const run = (args, input) => spawnSync(process.execPath, ['scripts/es3d-cli.mjs', ...args], { cwd: root, encoding: 'utf8', input });
  const box = '<es3d version="1"><box position="0.12345,0,0"/></es3d>\n';
  const kept = run(['optimize', '-'], box);
  assert.equal(kept.status, 0, kept.stderr);
  assert.match(kept.stdout, /0\.12345/);
  const rounded = run(['optimize', '-', '--precision', '1'], box);
  assert.equal(rounded.status, 0, rounded.stderr);
  assert.match(rounded.stdout, /position="0\.1,0,0"/);
  assert.doesNotMatch(rounded.stdout, /0\.12345/);
  const repeat = '<es3d version="1"><repeat count="2" step="translate(1.23456,0,0)"><box position="0.12345,0,0"/></repeat></es3d>\n';
  const expanded = run(['expand', '-'], repeat);
  assert.equal(expanded.status, 0, expanded.stderr);
  assert.match(expanded.stdout, /0\.12345/);
  assert.match(expanded.stdout, /1\.23456/);
  const expandedRounded = run(['expand', '-', '--precision', '1'], repeat);
  assert.equal(expandedRounded.status, 0, expandedRounded.stderr);
  assert.match(expandedRounded.stdout, /0\.1/);
  assert.match(expandedRounded.stdout, /1\.2/);
  assert.doesNotMatch(expandedRounded.stdout, /0\.12345|1\.23456/);
  const materials = '<es3d version="1"><material id="a" color="#ff0000"/><material id="b" color="#ff0000"/><box material="a"/><box material="b" position="1.23456,0,0"/></es3d>\n';
  const merged = run(['optimize', '-', '--precision', '1'], materials);
  assert.equal(merged.status, 0, merged.stderr);
  assert.match(merged.stdout, /material="a"/);
  assert.doesNotMatch(merged.stdout, /material="b"|id="b"/);
  assert.match(merged.stdout, /position="1\.2,0,0"/);
  const mesh = '<es3d version="1"><mesh positions="0.12345 0 0 1 0 0 0 1 0 0.12345 0 0" indices="0 1 2 3 1 2"/></es3d>\n';
  const welded = run(['optimize', '-', '--precision', '1'], mesh);
  assert.equal(welded.status, 0, welded.stderr);
  assert.match(welded.stdout, /positions="0\.1 0 0 1 0 0 0 1 0"/);
  assert.match(welded.stdout, /indices="0 1 2 0 1 2"/);
  const boxes = '<es3d version="1"><box position="0,0,0" size="1,2,3"/><box position="1.23456,0,0" size="1,2,3"/><box position="2.46912,0,0" size="1,2,3"/></es3d>\n';
  const patterned = run(['optimize', '-', '--precision', '1'], boxes);
  assert.equal(patterned.status, 0, patterned.stderr);
  assert.match(patterned.stdout, /step="translate\(1\.2,0,0\)"/);
  assert.doesNotMatch(patterned.stdout, /1\.23456/);
});

test('es3d CLI: expand keeps the input syntax with and without precision', () => {
  const inputs = {
    xml: '<es3d version="1"><repeat count="3" step="translate(1.234,0,0)"><box/></repeat></es3d>',
    compact: 'es3d version=1 { repeat count=3 step="translate(1.234,0,0)" { box } }',
    json: '["es3d",{"version":"1"},["repeat",{"count":"3","step":"translate(1.234,0,0)"},["box"]]]',
  };
  for (const [syntax, input] of Object.entries(inputs)) {
    for (const args of [[], ['--precision', '1']]) {
      const r = spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'expand', '-', ...args], { cwd: root, encoding: 'utf8', input });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(es3d.detectSyntax(r.stdout), syntax);
      const result = es3d.compile(r.stdout);
      assert.ok(result.ok, r.stdout);
      assert.equal(result.scene.count, 3);
      assert.doesNotMatch(r.stdout, /repeat/);
      if (args.length) assert.doesNotMatch(r.stdout, /1\.234/);
      else assert.match(r.stdout, /1\.234/);
    }
  }
});

test('es3d CLI: expand keeps comments before and after the root with and without precision', () => {
  const cases = [
    {
      syntax: 'xml',
      input: '<!-- keep me -->\n<es3d version="1"><repeat count="2" step="translate(1.234,0,0)"><box size="1"/></repeat></es3d>\n<!-- after -->\n',
      leading: /<!-- keep me -->/,
      trailing: /<!-- after -->/,
    },
    {
      syntax: 'compact',
      input: '// keep me\nes3d version=1 {\n  repeat count=2 step="translate(1.234,0,0)" { box size=1 }\n}\n// after\n',
      leading: /\/\/ keep me/,
      trailing: /\/\/ after/,
    },
  ];
  for (const { syntax, input, leading, trailing } of cases) {
    for (const args of [[], ['--precision', '1']]) {
      const r = spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'expand', '-', ...args], { cwd: root, encoding: 'utf8', input });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(es3d.detectSyntax(r.stdout), syntax);
      assert.match(r.stdout, leading, `${syntax} ${args.join(' ')} leading comment`);
      assert.match(r.stdout, trailing, `${syntax} ${args.join(' ')} trailing comment`);
      const result = es3d.compile(r.stdout);
      assert.ok(result.ok, r.stdout);
      assert.equal(result.scene.count, 2);
    }
  }
});

test('es3d CLI: fmt keeps the JSON syntax', () => {
  const json = cli('json', 'docs/public/examples/02-primitives.es3d');
  const r = spawnSync(process.execPath, ['scripts/es3d-cli.mjs', 'fmt', '-'], { cwd: root, encoding: 'utf8', input: json.stdout });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(es3d.detectSyntax(r.stdout), 'json');
});

test('es3d CLI: conversions are readable again', () => {
  const compact = cli('compact', 'docs/public/examples/04-forest.es3d', '--min');
  assert.equal(compact.status, 0, compact.stderr);
  const r = es3d.compile(compact.stdout);
  assert.ok(r.ok);
  assert.equal(r.scene.count, 7401);
  const stats = cli('stats', 'docs/public/examples/04-forest.es3d', '--json');
  assert.equal(JSON.parse(stats.stdout).instances, 7401);
});

test('es3d CLI: truncated gzip reports a short error without a stack trace', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es3d-gz-'));
  try {
    const validPath = path.join(dir, 'box.es3d.gz');
    const truncPath = path.join(dir, 'trunc.es3d.gz');
    const compressed = zlib.gzipSync(Buffer.from('<es3d version="1"><box/></es3d>\n', 'utf8'));
    fs.writeFileSync(validPath, compressed);
    fs.writeFileSync(truncPath, compressed.subarray(0, 12));

    const ok = cli('validate', validPath);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /0 errors, 0 warnings, 1 instance/);

    for (const cmd of ['validate', 'import']) {
      const bad = cli(cmd, truncPath);
      assert.equal(bad.status, 1, `expected exit 1 for ${cmd}, got ${bad.status}`);
      assert.match(bad.stderr, /es3d: cannot unpack /);
      assert.doesNotMatch(bad.stderr, /\n\s+at /);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
