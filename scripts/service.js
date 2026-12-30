// サーバーを systemd のユーザーサービスとして動かす（バックグラウンドでの常駐と、OS 起動時の自動起動）。依存パッケージなし。
//   npm run service:start   など。使い方は docs/setup.md
// 同じマシンで2つ動かすときは、SERVICE_NAME でサービスの名前を分ける（既定は room-calendar）。
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const NAME = process.env.SERVICE_NAME || 'room-calendar';
const UNIT = `${NAME}.service`;
const UNIT_FILE = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user', UNIT);
const USER = os.userInfo().username;

class ServiceError extends Error {}

// % は systemd の置き換え記号なので %% と書く。WorkingDirectory は行末までがそのまま値になり、引用符は要らない
const percent = (s) => s.replaceAll('%', '%%');
const quote = (s) => `"${percent(s).replace(/["\\]/g, '\\$&')}"`;

function unitText({ root, node }) {
  return `# scripts/service.js が書いたファイル。直接は編集しない（start・restart・enable のときに書き直される）
[Unit]
Description=在室カレンダー

[Service]
WorkingDirectory=${percent(root)}
ExecStart=${quote(node)} server.js
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
}

const readUnit = () => (fs.existsSync(UNIT_FILE) ? fs.readFileSync(UNIT_FILE, 'utf8') : null);

function run(command, args) {
  const r = spawnSync(command, args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: r.stdout || '', err: (r.stderr || r.error?.message || '').trim() };
}

function systemctl(...args) {
  const r = run('systemctl', ['--user', ...args]);
  if (!r.ok) throw new ServiceError(`systemctl --user ${args.join(' ')} に失敗しました: ${r.err}`);
  return r.out;
}

function checkSystemd() {
  const r = run('systemctl', ['--user', 'show-environment']);
  if (!r.ok) {
    throw new ServiceError(`systemd のユーザーサービスを使えません: ${r.err}
systemd のある Linux で、サーバーを動かすユーザーとしてログインして実行してください（sudo や su では動きません）`);
  }
}

// 同じ名前のサービスが別のフォルダのものなら、触らない（別の場所に置いたもう1つのサーバーを、止めたり置き換えたりしないため）。
// 元のフォルダに server.js がもうなければ、フォルダを移したとみなして続ける
function checkOwner() {
  const root = readUnit()?.match(/^WorkingDirectory=(.*)$/m)?.[1].replaceAll('%%', '%');
  if (!root || path.resolve(root) === ROOT || !fs.existsSync(path.join(root, 'server.js'))) return;
  throw new ServiceError(`サービス ${NAME} は、別のフォルダのサーバーとして登録されています: ${root}
そのフォルダで操作するか、SERVICE_NAME で別の名前を付けてください（例: SERVICE_NAME=room-calendar-2 npm run service:start）`);
}

function requireUnit() {
  if (readUnit() === null) throw new ServiceError(`サービス ${NAME} は登録されていません。npm run service:start で登録して起動します`);
}

// サービスファイルを今の内容に合わせる。書き直したら true
function writeUnit() {
  const text = unitText({ root: ROOT, node: process.execPath });
  if (readUnit() === text) return false;
  fs.mkdirSync(path.dirname(UNIT_FILE), { recursive: true });
  fs.writeFileSync(UNIT_FILE, text);
  systemctl('daemon-reload');
  return true;
}

function state() {
  const out = systemctl('show', UNIT, '--property=ActiveState,MainPID,UnitFileState');
  return Object.fromEntries(out.trim().split('\n').map((line) => line.split(/=(.*)/s).slice(0, 2)));
}

const lingerOn = () => run('loginctl', ['show-user', USER, '--property=Linger', '--value']).out.trim() === 'yes';

// systemctl は、プロセスを作れた時点で成功になる。ポートが使用中などですぐ落ちることがあるので、少しの間、動き続けているかを見る
async function waitUntilStable() {
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (state().ActiveState !== 'active') {
      throw new ServiceError(`起動できませんでした（5秒ごとに起動し直しています）。理由はログで見られます: npm run service:logs
やめるときは npm run service:stop`);
    }
  }
  console.log('バックグラウンドで起動しました。ログは npm run service:logs、停止は npm run service:stop');
  if (!lingerOn()) console.log(`このままだと、${USER} がログアウトすると止まります。動かし続けるには npm run service:enable（OS の起動時の自動起動もオンになります）`);
}

const COMMANDS = {
  async start() {
    systemctl(writeUnit() ? 'restart' : 'start', UNIT);
    await waitUntilStable();
  },
  async restart() {
    writeUnit();
    systemctl('restart', UNIT);
    await waitUntilStable();
  },
  stop() {
    requireUnit();
    systemctl('stop', UNIT);
    console.log('停止しました');
    if (state().UnitFileState === 'enabled') console.log('自動起動は有効なままです。解除は npm run service:disable');
  },
  enable() {
    writeUnit();
    systemctl('enable', UNIT);
    // linger がオフだと、ユーザーサービスはそのユーザーがログインするまで起動しない
    const r = run('loginctl', ['enable-linger', USER]);
    if (!r.ok) {
      throw new ServiceError(`ログインなしで起動する設定（linger）をオンにできませんでした: ${r.err}
管理者の権限で、次を実行してください: sudo loginctl enable-linger ${USER}`);
    }
    console.log('OS の起動時に、自動で起動するようにしました。解除は npm run service:disable');
    if (state().ActiveState !== 'active') console.log('サーバーは今は止まっています。すぐに動かすには npm run service:start');
  },
  disable() {
    requireUnit();
    systemctl('disable', UNIT);
    console.log('自動起動を解除しました。動いているサーバーはそのままです（停止は npm run service:stop）');
    printLingerHint();
  },
  uninstall() {
    requireUnit();
    systemctl('disable', '--now', UNIT);
    fs.rmSync(UNIT_FILE);
    systemctl('daemon-reload');
    console.log('停止して、サービスの登録を消しました。データ（data/）と .env は残っています');
    printLingerHint();
  },
  status() {
    requireUnit();
    const s = state();
    const running = { active: `動いています（PID ${s.MainPID}）`, activating: '起動できず、やり直しています（理由は npm run service:logs）' };
    console.log(`動作: ${running[s.ActiveState] || '止まっています'}`);
    if (s.UnitFileState !== 'enabled') console.log('自動起動: オフ');
    else if (lingerOn()) console.log('自動起動: オン');
    else console.log(`自動起動: ${USER} がログインするまで起動しません（linger がオフ。npm run service:enable でオンにできます）`);
  },
  logs() {
    requireUnit();
    spawnSync('journalctl', ['--user', '--unit', UNIT, '--lines', '100', '--follow'], { stdio: 'inherit' });
  },
};

// linger は同じユーザーの他のサービスにも関わるので、勝手には戻さない
function printLingerHint() {
  if (lingerOn()) console.log(`ログインなしで起動する設定（linger）はオンのままです。他のサービスで使っていなければ、loginctl disable-linger ${USER} で戻せます`);
}

async function main(command) {
  if (!Object.hasOwn(COMMANDS, command)) throw new ServiceError(`使い方: npm run service:<${Object.keys(COMMANDS).join('|')}>`);
  checkSystemd();
  checkOwner();
  await COMMANDS[command]();
}

if (require.main === module) {
  main(process.argv[2] ?? '').catch((err) => {
    console.error(err instanceof ServiceError ? err.message : err);
    process.exitCode = 1;
  });
}

module.exports = { unitText };
