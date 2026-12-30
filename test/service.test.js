const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'service.js');

// 本物の systemd には触れない。systemctl・loginctl・journalctl の偽物だけが入った PATH で scripts/service.js を動かし、
// 呼ばれたコマンドを calls に記録する。サービスファイルは一時フォルダ（XDG_CONFIG_HOME）に書かれる
const FAKE = `#!/bin/sh
echo "\${0##*/} $*" >> "$FAKE_LOG"
case "\${0##*/} $*" in
  *show-environment*) [ -z "$FAKE_NO_BUS" ] || { echo "Failed to connect to bus" >&2; exit 1; } ;;
  *enable-linger*) [ -z "$FAKE_LINGER_DENIED" ] || { echo "Access denied" >&2; exit 1; } ;;
  *show-user*) echo "\${FAKE_LINGER:-no}" ;;
  "systemctl --user show "*)
    echo "ActiveState=\${FAKE_ACTIVE:-active}"
    echo "MainPID=\${FAKE_PID:-4321}"
    echo "UnitFileState=\${FAKE_ENABLED:-disabled}" ;;
esac
`;

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'iruinai-service-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'calls.log');
  fs.mkdirSync(bin);
  for (const name of ['systemctl', 'loginctl', 'journalctl']) fs.writeFileSync(path.join(bin, name), FAKE, { mode: 0o755 });
  const unit = path.join(dir, 'config', 'systemd', 'user', 'room-calendar.service');
  return {
    dir,
    unit,
    writeUnit(text) {
      fs.mkdirSync(path.dirname(unit), { recursive: true });
      fs.writeFileSync(unit, text);
    },
    async run(args, env = {}) {
      fs.writeFileSync(log, '');
      const inherited = { ...process.env };
      delete inherited.SERVICE_NAME;
      const r = await new Promise((resolve) => {
        const options = { env: { ...inherited, PATH: bin, XDG_CONFIG_HOME: path.join(dir, 'config'), FAKE_LOG: log, ...env } };
        execFile(process.execPath, [SCRIPT, ...args], options, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr }));
      });
      return { ...r, calls: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) };
    },
  };
}

const called = (r, text) => r.calls.some((c) => c.includes(text));

// start と restart は、起動を見届けるのに約2秒かかる。1件ずつ待たないように、並行して動かす
describe('scripts/service.js', { concurrency: 8 }, () => {
  test('start: サービスファイルを書いて起動する。自動起動は設定しない', async (t) => {
    const s = setup(t);
    const r = await s.run(['start']);
    assert.equal(r.code, 0, r.out);
    const unit = fs.readFileSync(s.unit, 'utf8');
    assert.ok(unit.includes(`ExecStart="${process.execPath}" server.js`), unit);
    assert.ok(unit.includes(`WorkingDirectory=${ROOT}\n`), unit);
    assert.match(unit, /^Restart=always$/m); // 落ちても起動し直す
    assert.match(unit, /^WantedBy=default\.target$/m);
    assert.ok(called(r, 'daemon-reload'));
    assert.ok(called(r, 'systemctl --user restart room-calendar.service'));
    assert.ok(!called(r, ' enable'));
    assert.ok(!called(r, 'linger'));
  });

  test('start: サービスファイルが変わっていなければ、動いているサーバーを再起動しない', async (t) => {
    const s = setup(t);
    await s.run(['start']);
    const r = await s.run(['start']);
    assert.equal(r.code, 0, r.out);
    assert.ok(!called(r, 'daemon-reload'));
    assert.ok(!called(r, ' restart '));
    assert.ok(called(r, 'systemctl --user start room-calendar.service'));
  });

  test('start: 起動した直後にサーバーが落ちたら、失敗として終わり、ログの見方を出す', async (t) => {
    const r = await setup(t).run(['start'], { FAKE_ACTIVE: 'activating' });
    assert.equal(r.code, 1);
    assert.match(r.out, /起動できません/);
    assert.match(r.out, /npm run service:logs/);
  });

  test('start: linger がオフなら、ログアウトすると止まることと、続ける方法を知らせる', async (t) => {
    const s = setup(t);
    const off = await s.run(['start'], { FAKE_LINGER: 'no' });
    assert.equal(off.code, 0, off.out);
    assert.match(off.out, /ログアウトすると止まります/);
    assert.match(off.out, /npm run service:enable/);
    const on = await s.run(['start'], { FAKE_LINGER: 'yes' });
    assert.doesNotMatch(on.out, /ログアウトすると止まります/);
  });

  test('restart: サービスファイルを書き直してから再起動する（Node.js の場所が変わったときのため）', async (t) => {
    const s = setup(t);
    s.writeUnit(`[Service]\nWorkingDirectory=${ROOT}\nExecStart="/old/node" server.js\n`);
    const r = await s.run(['restart']);
    assert.equal(r.code, 0, r.out);
    assert.ok(fs.readFileSync(s.unit, 'utf8').includes(process.execPath));
    assert.ok(called(r, 'daemon-reload'));
    assert.ok(called(r, 'systemctl --user restart room-calendar.service'));
  });

  test('stop: 止めるだけで、自動起動の設定とサービスファイルは残す', async (t) => {
    const s = setup(t);
    await s.run(['start']);
    const r = await s.run(['stop']);
    assert.equal(r.code, 0, r.out);
    assert.ok(called(r, 'systemctl --user stop room-calendar.service'));
    assert.ok(!called(r, 'disable'));
    assert.ok(fs.existsSync(s.unit));
  });

  test('enable: 自動起動を有効にし、ログインしなくても起動するように linger もオンにする', async (t) => {
    const s = setup(t);
    const r = await s.run(['enable']);
    assert.equal(r.code, 0, r.out);
    assert.ok(fs.existsSync(s.unit));
    assert.ok(called(r, 'systemctl --user enable room-calendar.service'));
    assert.ok(called(r, `loginctl enable-linger ${os.userInfo().username}`));
  });

  test('enable: linger をオンにできなければ、失敗として終わり、管理者が実行するコマンドを出す', async (t) => {
    const r = await setup(t).run(['enable'], { FAKE_LINGER_DENIED: '1' });
    assert.equal(r.code, 1);
    assert.ok(r.out.includes(`sudo loginctl enable-linger ${os.userInfo().username}`), r.out);
  });

  test('disable: 自動起動だけを解除する。サーバーは止めず、linger は戻し方を出すだけ', async (t) => {
    const s = setup(t);
    await s.run(['enable']);
    const r = await s.run(['disable'], { FAKE_LINGER: 'yes' });
    assert.equal(r.code, 0, r.out);
    assert.ok(called(r, 'systemctl --user disable room-calendar.service'));
    assert.ok(!called(r, ' stop '));
    assert.ok(!called(r, '--now'));
    assert.ok(!called(r, 'disable-linger'));
    assert.match(r.out, /loginctl disable-linger/);
  });

  test('uninstall: 停止と自動起動の解除をしてから、サービスファイルを消す', async (t) => {
    const s = setup(t);
    await s.run(['enable']);
    const r = await s.run(['uninstall']);
    assert.equal(r.code, 0, r.out);
    assert.ok(called(r, 'systemctl --user disable --now room-calendar.service'));
    assert.ok(called(r, 'daemon-reload'));
    assert.ok(!fs.existsSync(s.unit));
  });

  test('status: 動作と自動起動の状態を出す', async (t) => {
    const s = setup(t);
    await s.run(['start']);
    const on = await s.run(['status'], { FAKE_ENABLED: 'enabled', FAKE_LINGER: 'yes' });
    assert.equal(on.code, 0, on.out);
    assert.match(on.out, /動作: 動いています（PID 4321）/);
    assert.match(on.out, /自動起動: オン/);
    const off = await s.run(['status'], { FAKE_ACTIVE: 'inactive', FAKE_PID: '0' });
    assert.equal(off.code, 0, off.out);
    assert.match(off.out, /動作: 止まっています/);
    assert.match(off.out, /自動起動: オフ/);
  });

  test('status: 自動起動が有効でも linger がオフなら、ログインするまで起動しないことを知らせる', async (t) => {
    const s = setup(t);
    await s.run(['start']);
    const r = await s.run(['status'], { FAKE_ENABLED: 'enabled', FAKE_LINGER: 'no' });
    assert.doesNotMatch(r.out, /自動起動: オン/);
    assert.match(r.out, /ログインするまで/);
  });

  test('logs: このサービスのログを journalctl で追う', async (t) => {
    const s = setup(t);
    await s.run(['start']);
    const r = await s.run(['logs']);
    assert.equal(r.code, 0, r.out);
    assert.ok(r.calls.some((c) => c.startsWith('journalctl --user ') && c.includes('room-calendar.service')), r.calls.join('\n'));
  });

  test('登録していないときは、登録の仕方を出して何もしない', async (t) => {
    const s = setup(t);
    for (const command of ['stop', 'status', 'logs', 'disable', 'uninstall']) {
      const r = await s.run([command]);
      assert.equal(r.code, 1, command);
      assert.match(r.out, /登録されていません/, command);
      assert.match(r.out, /npm run service:start/, command);
      assert.ok(!called(r, 'room-calendar.service'), command);
    }
  });

  test('別のフォルダのサーバーが同じ名前で登録されていれば、上書きも停止もしない', async (t) => {
    const s = setup(t);
    const other = path.join(s.dir, 'other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'server.js'), '');
    const text = `[Service]\nWorkingDirectory=${other}\n`;
    s.writeUnit(text);
    for (const command of ['start', 'stop', 'restart', 'enable', 'disable', 'uninstall']) {
      const r = await s.run([command]);
      assert.equal(r.code, 1, command);
      assert.ok(r.out.includes(other), r.out);
      assert.ok(!called(r, 'room-calendar.service'), command);
    }
    assert.equal(fs.readFileSync(s.unit, 'utf8'), text);
  });

  test('登録したあとにフォルダを移したときは、いまのフォルダで登録し直せる', async (t) => {
    const s = setup(t);
    s.writeUnit(`[Service]\nWorkingDirectory=${path.join(s.dir, 'moved-away')}\n`);
    const r = await s.run(['start']);
    assert.equal(r.code, 0, r.out);
    assert.ok(fs.readFileSync(s.unit, 'utf8').includes(`WorkingDirectory=${ROOT}\n`));
  });

  test('SERVICE_NAME で、サービスの名前を変えられる', async (t) => {
    const s = setup(t);
    const r = await s.run(['start'], { SERVICE_NAME: 'room-b' });
    assert.equal(r.code, 0, r.out);
    assert.ok(called(r, 'room-b.service'));
    assert.ok(!fs.existsSync(s.unit));
  });

  test('systemd のユーザーサービスを使えない環境では、理由を出して止まる', async (t) => {
    const s = setup(t);
    const noBus = await s.run(['start'], { FAKE_NO_BUS: '1' });
    assert.equal(noBus.code, 1);
    assert.match(noBus.out, /systemd/);
    assert.match(noBus.out, /Failed to connect to bus/);
    const noSystemd = await s.run(['start'], { PATH: s.dir });
    assert.equal(noSystemd.code, 1);
    assert.match(noSystemd.out, /systemd/);
    assert.ok(!fs.existsSync(s.unit));
  });

  test('知らないコマンドや、コマンドなしのときは、使い方を出して止まる', async (t) => {
    const s = setup(t);
    for (const args of [[], ['toString'], ['begin']]) {
      const r = await s.run(args);
      assert.equal(r.code, 1, args.join());
      assert.match(r.out, /使い方/);
      assert.deepEqual(r.calls, []);
    }
  });

  test('unitText: 空白・%・引用符を含むパスも、systemd が元のパスとして読める形で書く', () => {
    const { unitText } = require('../scripts/service');
    const text = unitText({ root: '/srv/my room 100%', node: '/opt/a "b" 5%/node' });
    assert.ok(text.includes('WorkingDirectory=/srv/my room 100%%\n'), text);
    assert.ok(text.includes('ExecStart="/opt/a \\"b\\" 5%%/node" server.js\n'), text);
  });

  test('package.json: service:* のコマンドが、scripts/service.js の各コマンドを呼ぶ', () => {
    const { scripts } = require('../package.json');
    for (const command of ['start', 'stop', 'restart', 'status', 'logs', 'enable', 'disable', 'uninstall']) {
      assert.equal(scripts[`service:${command}`], `node scripts/service.js ${command}`);
    }
  });
});
