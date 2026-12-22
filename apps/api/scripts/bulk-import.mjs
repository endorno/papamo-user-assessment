// サービス開始時に、スプレッドシートで管理していたコーチとお子さまをまとめて登録する（手順は docs/bulk-import.md）。
// サーバーの保守用API（/api/maintenance/coaches・children）を少しずつ呼ぶ。まず書き込まずに確かめ（dryRun）、
// 結果を見せて確認してから書き込む。同じ CSV を何度流しても、登録済みの分は作り直さない（直した行だけが進む）。
//
//   read -rs MAINTENANCE_TOKEN && export MAINTENANCE_TOKEN
//   pnpm --filter @papamo/api import:coaches <local|staging|production> --csv tmp/coaches.csv --users tmp/users.json
//   pnpm --filter @papamo/api import:children <local|staging|production> --csv tmp/children.csv --actor admin@example.com
//
// 出力はコーチのメールアドレスと、お子さまの会員番号・CSV の行番号だけ（お子さまの名前は出さない）。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { readCsvTable } from './lib/csv.mjs';
import { baseUrlOf, confirm, maintenanceEndpoint, runScript, StopError } from './lib/maintenance-api.mjs';

// 列名はサービス開始時のシート（2026-12-21 受領）に合わせる。変えるときはここと docs/bulk-import.md の表を直す。
// コーチのシートの「User ID」列は読まない（ID は --users のユーザー一覧から、その環境の ID を引く）。
const COACH_COLUMNS = {
  email: { header: 'Email', required: true },
  // 空欄は「指定なし」（登録済みのコーチの表示名を変えない）。指定があれば、登録済みのコーチも上書きする。
  displayName: { header: 'コーチ名', required: true },
};
const CHILD_COLUMNS = {
  memberNumber: { header: '会員番号', required: true },
  name: { header: '名前', required: true },
  honorific: { header: '敬称', required: true },
  gender: { header: '性別', required: false },
  grade: { header: '現在の学年', required: true },
  // 入会月は年と月の2列。送る前に1つにまとめる（childCellsOf）。
  joinedYear: { header: '入会月（年）', required: true },
  joinedMonthOfYear: { header: '入会月（月）', required: true },
  ownerEmail: { header: '担当コーチEmail', required: true },
  memberEmails: { header: 'ほかの担当のメールアドレス', required: false },
};

// 1回のリクエストで送る行数（packages/shared の COACH_BULK_IMPORT_MAX_ROWS・CHILD_BULK_IMPORT_MAX_ROWS と同じ）。
const COACH_BATCH_SIZE = 50;
const CHILD_BATCH_SIZE = 20;
// packages/shared の MAX_ACTIVE_CHILDREN_PER_COACH と同じ。CSV の中で超えそうなコーチを先に知らせる（目安）。
const MAX_ACTIVE_CHILDREN_PER_COACH = 100;

function emailKey(value) {
  return value.normalize('NFKC').trim().toLowerCase();
}

/** pnpm --filter で呼ぶと作業フォルダが apps/api になるので、コマンドを打ったフォルダから見たパスにする。 */
function pathFromCaller(path) {
  return resolve(process.env.INIT_CWD ?? process.cwd(), path);
}

function progress(text) {
  if (process.stdout.isTTY) process.stdout.write(`\r${text}`);
}

/** 行を API の上限ずつに分けて送り、送った順に結果を返す。 */
async function sendInBatches(items, batchSize, label, send) {
  const results = [];
  for (let start = 0; start < items.length; start += batchSize) {
    const batch = items.slice(start, start + batchSize);
    const batchResults = await send(batch);
    if (batchResults.length !== batch.length) throw new StopError('サーバーの応答の行数が、送った行数と合いません。');
    results.push(...batchResults);
    progress(`${label} ${Math.min(start + batchSize, items.length)}/${items.length}`);
  }
  if (process.stdout.isTTY && items.length > 0) process.stdout.write('\n');
  return results;
}

function linesOf(items, keyOf) {
  const lines = new Map();
  for (const item of items) {
    const key = keyOf(item);
    if (key) lines.set(key, [...(lines.get(key) ?? []), item.line]);
  }
  return lines;
}

function printTable(title, rows) {
  console.log(`\n${title}`);
  const width = Math.max(...rows.map(([label]) => label.length));
  for (const [label, value] of rows) console.log(`  ${label.padEnd(width, '　')}  ${value}`);
}

function printErrors(items) {
  const errors = items.filter((item) => item.error);
  if (errors.length === 0) return;
  console.log(`\n直す必要がある行（${errors.length}行）：`);
  for (const item of errors) console.log(`  ${item.line}行目（${item.tag}）：${item.error}`);
}

/** メニュー構築サイトのユーザー一覧（/api/admin/users の応答）から、メールアドレス → ユーザーID を引けるようにする。 */
function readAccounts(path) {
  let json;
  try {
    json = JSON.parse(readFileSync(path, 'utf8'));
  } catch (caught) {
    throw new StopError(`${path} を JSON として読めませんでした（${caught.code === 'ENOENT' ? 'ファイルがありません' : caught.message}）。`);
  }
  const users = Array.isArray(json) ? json : json?.users;
  if (!Array.isArray(users)) throw new StopError(`${path} にユーザーの一覧（users）がありません。メニュー構築サイトの /api/admin/users の応答をそのまま保存してください。`);
  const accounts = new Map();
  for (const user of users) {
    if (typeof user?.id === 'string' && typeof user?.email === 'string') accounts.set(emailKey(user.email), { id: user.id, email: user.email });
  }
  return accounts;
}

async function importCoaches(target, { csv, users, yes }) {
  if (!csv || !users) throw new StopError('--csv（コーチの CSV）と --users（メニュー構築サイトのユーザー一覧の JSON）を指定してください。');
  const baseUrl = baseUrlOf(target);
  const rows = readCsvTable(pathFromCaller(csv), COACH_COLUMNS);
  const accounts = readAccounts(pathFromCaller(users));
  const call = maintenanceEndpoint(target, '/coaches');

  const items = rows.map((row) => ({ line: row.line, cells: row.cells, tag: emailKey(row.cells.email) || 'メールアドレスなし' }));
  const duplicates = linesOf(items, (item) => emailKey(item.cells.email));
  for (const item of items) {
    const email = emailKey(item.cells.email);
    const account = accounts.get(email);
    if (!email) item.error = 'メールアドレスが空です。';
    else if (duplicates.get(email).length > 1) item.error = `同じメールアドレスの行が ${duplicates.get(email).join('・')}行目にあります。1行にまとめてください。`;
    else if (!account) item.error = 'メニュー構築サイトにこのメールアドレスのアカウントがありません。先にメニュー構築サイトで作ってから、ユーザー一覧の JSON を保存し直してください。';
    else item.payload = { id: account.id, email: account.email, displayName: item.cells.displayName };
  }

  const send = (dryRun) => async (batch) => (await call({
    method: 'POST',
    body: JSON.stringify({ dryRun, coaches: batch.map((item) => item.payload) }),
  })).results;
  const apply = (batch, results) => batch.forEach((item, index) => {
    const result = results[index];
    item.status = result.status;
    if (result.error) item.error = result.error;
  });

  const checkable = items.filter((item) => item.payload);
  apply(checkable, await sendInBatches(checkable, COACH_BATCH_SIZE, '確かめています', send(true)));
  const count = (status) => items.filter((item) => !item.error && item.status === status).length;
  const errorCount = items.filter((item) => item.error).length;
  printTable(`コーチ ${items.length}名（${target}）を確かめました：`, [
    ['新しく登録する', `${count('new')}名`],
    ['表示名を入れる', `${count('named')}名（一度ログインしたが表示名が無い）`],
    ['表示名を変える', `${count('renamed')}名（登録済みの表示名を CSV の表示名で上書きする）`],
    ['登録済み・変えない', `${count('unchanged')}名`],
    ['直す必要がある', `${errorCount}名`],
  ]);
  printErrors(items);

  const toWrite = items.filter((item) => !item.error && ['new', 'named', 'renamed'].includes(item.status));
  if (toWrite.length === 0) {
    console.log('\n書き込むものはありません。');
    return errorCount > 0 ? 1 : 0;
  }
  const skipped = errorCount > 0 ? `直す必要がある ${errorCount}名は飛ばします。` : '';
  const question = `\n${target}（${baseUrl}）で、コーチ ${count('new')}名を登録し、${count('named')}名に表示名を入れ、`
    + `${count('renamed')}名の表示名を変えます。${skipped}続けますか？`;
  if (!(await confirm(question, { yes }))) return 1;

  apply(toWrite, await sendInBatches(toWrite, COACH_BATCH_SIZE, '登録しています', send(false)));
  const done = toWrite.filter((item) => !item.error);
  printTable(`コーチを取り込みました（${target}）：`, [
    ['登録した', `${done.filter((item) => item.status === 'new').length}名`],
    ['表示名を入れた', `${done.filter((item) => item.status === 'named').length}名`],
    ['表示名を変えた', `${done.filter((item) => item.status === 'renamed').length}名`],
    ['直す必要がある', `${items.filter((item) => item.error).length}名`],
  ]);
  printErrors(items);
  return items.some((item) => item.error) ? 1 : 0;
}

/**
 * 「入会月（年）」「入会月（月）」の2列を「2025年4月」の形にまとめる（「2025年」「4月」でも「2025」「4」でもよい）。
 * 書き方のゆれと誤りは、サーバーが入会月の1つの値として確かめる。2列とも空なら空にする（入会月が空、として止まる）。
 */
function joinedMonthOf(year, month) {
  const yearPart = year.normalize('NFKC').trim().replace(/年$/, '');
  const monthPart = month.normalize('NFKC').trim().replace(/月$/, '');
  return yearPart || monthPart ? `${yearPart}年${monthPart}月` : '';
}

/** CSV の1行を、保守用API に送るセルの形にする。 */
function childCellsOf({ joinedYear, joinedMonthOfYear, ...cells }) {
  return { ...cells, joinedMonth: joinedMonthOf(joinedYear, joinedMonthOfYear) };
}

/** 同じお子さま（会員番号とお名前が同じ）の行が CSV の中で重なっていたら、どれも登録しない（どちらが正しいか決められないため）。 */
function markCsvDuplicates(items) {
  const keyOf = (item) => (item.memberNumber ? `${item.memberNumber}\u0000${item.cells.name.trim()}` : null);
  const duplicates = linesOf(items, keyOf);
  for (const item of items) {
    const lines = duplicates.get(keyOf(item));
    if (lines && lines.length > 1) {
      item.status = 'error';
      item.error = `同じ会員番号・お名前の行が ${lines.join('・')}行目にあります。1行にまとめてください。`;
    }
  }
}

/** CSV で担当が上限を超えるコーチを先に知らせる（いま担当している人数は数えない目安。超えた分は書き込むときに止まる）。 */
function warnCoachLoad(items) {
  const load = new Map();
  for (const item of items.filter((candidate) => !candidate.error)) {
    const emails = new Set([item.cells.ownerEmail, ...item.cells.memberEmails.normalize('NFKC').split(/[\s,;、]+/)].map(emailKey).filter(Boolean));
    for (const email of emails) load.set(email, (load.get(email) ?? 0) + 1);
  }
  const over = [...load].filter(([, total]) => total > MAX_ACTIVE_CHILDREN_PER_COACH);
  if (over.length === 0) return;
  console.warn(`\n担当が${MAX_ACTIVE_CHILDREN_PER_COACH}名を超えるコーチがいます（超えた分は登録・担当の追加が止まります）：`);
  for (const [email, total] of over) console.warn(`  ${email}：${total}名`);
}

async function importChildren(target, { csv, actor, yes }) {
  if (!csv || !actor) throw new StopError('--csv（お子さまの CSV）と --actor（取り込みを行う管理者のメールアドレス）を指定してください。');
  const baseUrl = baseUrlOf(target);
  const rows = readCsvTable(pathFromCaller(csv), CHILD_COLUMNS);
  const call = maintenanceEndpoint(target, '/children');

  const items = rows.map((row) => ({ line: row.line, cells: childCellsOf(row.cells), tag: row.cells.memberNumber.trim() || '会員番号なし' }));
  const send = (dryRun) => async (batch) => (await call({
    method: 'POST',
    body: JSON.stringify({ dryRun, actorEmail: actor, children: batch.map((item) => item.cells) }),
  })).results;
  const apply = (batch, results) => batch.forEach((item, index) => {
    const result = results[index];
    item.status = result.status;
    item.addedMembers = result.addedMembers;
    item.error = result.error;
    // 行の見出しは、そろえた会員番号（管理画面で会員番号から探せる）。
    if (result.memberNumber) {
      item.memberNumber = result.memberNumber;
      item.tag = result.memberNumber;
    }
  });

  apply(items, await sendInBatches(items, CHILD_BATCH_SIZE, '確かめています', send(true)));
  markCsvDuplicates(items);
  warnCoachLoad(items);

  const newItems = items.filter((item) => item.status === 'new');
  const growing = items.filter((item) => item.status === 'existing' && item.addedMembers > 0);
  const sum = (list) => list.reduce((total, item) => total + item.addedMembers, 0);
  const errorCount = items.filter((item) => item.status === 'error').length;
  printTable(`お子さま ${items.length}名（${target}）を確かめました：`, [
    ['新しく登録する', `${newItems.length}名（ほかの担当 ${sum(newItems)}名）`],
    ['登録済み・担当を足す', `${growing.length}名（ほかの担当 ${sum(growing)}名）`],
    ['登録済み・変えない', `${items.filter((item) => item.status === 'existing' && item.addedMembers === 0).length}名`],
    ['直す必要がある', `${errorCount}名`],
  ]);
  printErrors(items);

  const toWrite = [...newItems, ...growing].sort((first, second) => first.line - second.line);
  if (toWrite.length === 0) {
    console.log('\n書き込むものはありません。');
    return errorCount > 0 ? 1 : 0;
  }
  const skipped = errorCount > 0 ? `直す必要がある ${errorCount}名は飛ばします。` : '';
  const question = `\n${target}（${baseUrl}）で、お子さま ${newItems.length}名を登録し、ほかの担当を ${sum(newItems) + sum(growing)}名足します`
    + `（管理者 ${actor} の操作として記録します）。${skipped}続けますか？`;
  if (!(await confirm(question, { yes }))) return 1;

  apply(toWrite, await sendInBatches(toWrite, CHILD_BATCH_SIZE, '登録しています', send(false)));
  const created = toWrite.filter((item) => item.status === 'new');
  printTable(`お子さまを取り込みました（${target}）：`, [
    ['登録した', `${created.length}名`],
    ['足したほかの担当', `${sum(toWrite)}名`],
    ['直す必要がある', `${items.filter((item) => item.status === 'error').length}名`],
  ]);
  printErrors(items);
  if (created.length > 0) {
    console.log(`\nGoogleドライブのフォルダは、続けて drive:backfill ${target} で作ってください（docs/google-drive.md）。`);
  }
  return items.some((item) => item.status === 'error') ? 1 : 0;
}

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        csv: { type: 'string' },
        users: { type: 'string' },
        actor: { type: 'string' },
        yes: { type: 'boolean', default: false },
      },
    });
  } catch (caught) {
    throw new StopError(`指定のしかたを確かめてください（docs/bulk-import.md）：${caught.message}`);
  }
  const [kind, target] = parsed.positionals;
  if (kind === 'coaches') return importCoaches(target, parsed.values);
  if (kind === 'children') return importChildren(target, parsed.values);
  throw new StopError('coaches か children を指定してください（docs/bulk-import.md）。');
}

await runScript(main);
