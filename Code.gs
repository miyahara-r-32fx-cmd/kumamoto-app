/**
 * くまもと交通安全ポータル｜自転車危険マップ
 * GAS (Google Apps Script) サーバーサイドコード  ― Code.gs
 *
 * 【前提】
 *  ・スプレッドシートに紐づく「コンテナバインド型」スクリプトとして使います。
 *    （スプレッドシートを開き「拡張機能 > Apps Script」にこのコードを貼り付け）
 *  ・投稿ピンは自動生成される「pins」シートに保存されます。
 *  ・ファイル構成: Code.gs / index.html / style.html / script.html
 *
 * 【pins シートの列】
 *  A:id  B:lat  C:lng  D:category  E:detail  F:postedAt  G:votes  H:ownerToken
 *  I:incidentDate（発生した日 yyyy-MM-dd） J:incidentTime（「17時台」など） K:weather（天候）
 *  ※ 旧バージョンのシートも、起動時に自動で不足している列（見出し）が追加されます。
 *  ※ 詳細（E列）は任意です。日付・時間・天候は選択式で、投稿時に必須です。
 *
 * 【survey シートの列】（アンケートの回答。無ければ自動で作成されます）
 *  A:回答日時  B:年齢  C〜F:4つの質問（5＝いちばん良い … 1＝いちばん悪い）  G:意見・感想
 */

const SHEET_NAME = 'pins';
const SHEET_HEADER = ['id', 'lat', 'lng', 'category', 'detail', 'postedAt', 'votes', 'ownerToken',
                      'incidentDate', 'incidentTime', 'weather'];
const ALLOWED_CATEGORIES = ['事故多発', '見通し不良', '段差・悪路', '違法駐輪', 'その他'];

const MAX_DETAIL_LENGTH = 200;   // 詳細（任意）の最大文字数

// 投稿フォームの選択肢（画面側 script.html の選択肢と同じ内容にしてください）
const TIME_OPTIONS = [];
for (let h = 0; h < 24; h++) TIME_OPTIONS.push(h + '時台');
TIME_OPTIONS.push('わからない');
const WEATHER_OPTIONS = ['晴れ', 'くもり', '雨', '雪', '霧', 'わからない'];
const MIN_INCIDENT_DATE = '2000-01-01';
const TIME_ZONE = 'Asia/Tokyo';

// アンケート
const SURVEY_SHEET_NAME = 'survey';
const SURVEY_HEADER = ['回答日時', '年齢', '使いやすさ(1-5)', '危険な場所に気づけた(1-5)', '安全意識の向上(1-5)', '今後も利用したい(1-5)', '意見・感想'];
const SURVEY_AGES = ['10歳未満', '10代', '20代', '30代', '40代', '50代', '60代', '70歳以上', '答えたくない'];
const SURVEY_MAX_COMMENT = 500;
const SURVEY_INTERVAL_SEC = 30;  // 同じ端末からの連続回答を防ぐ間隔（秒）
const POST_INTERVAL_SEC = 15;    // 同じ端末からの連続投稿を防ぐ間隔（秒）
// 熊本県周辺の緯度経度の範囲（範囲外の投稿は拒否）
const LAT_RANGE = [32.0, 33.3];
const LNG_RANGE = [130.0, 131.4];

/* =========================================================
   Webアプリのエントリーポイント
========================================================= */

/** index.html をテンプレートとして評価して返す（include() を使うため） */
function doGet() {
  return HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('くまもと交通安全ポータル｜自転車危険マップ')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * index.html から <?!= include('style'); ?> のように呼んで
 * style.html / script.html の中身を取り込むためのヘルパー。
 */
function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

/* =========================================================
   初回セットアップ用（任意）
========================================================= */

/**
 * エディタ上で一度だけ手動実行すると、
 *  1) 権限の承認ダイアログが出る  2) pins シートが作られる
 * ので、初回デプロイ前に実行しておくと安心です。
 */
function setup() {
  const sheet = getPinSheet_();
  const survey = getSurveySheet_();
  Logger.log('準備完了: シート「' + sheet.getName() + '」「' + survey.getName() + '」 / ピン ' + Math.max(sheet.getLastRow() - 1, 0) + ' 件');
}

/**
 * 発表・動作確認用のサンプルピンを5件追加します（任意・手動実行）。
 * 本番データと区別できるよう、詳細に「（サンプル）」と入ります。
 */
function seedSamplePins() {
  const samples = [
    [32.8032, 130.7079, '見通し不良', '（サンプル）交差点の角に塀があり、左右が見えにくい'],
    [32.7995, 130.7131, '事故多発', '（サンプル）車と自転車の接触が多いと聞く交差点'],
    [32.8061, 130.7012, '段差・悪路', '（サンプル）歩道と車道の境目の段差が大きい'],
    [32.8094, 130.7152, '違法駐輪', '（サンプル）歩道いっぱいに自転車が止められている'],
    [32.7968, 130.6987, 'その他', '（サンプル）夜は街灯が少なく暗い']
  ];
  samples.forEach(function (s) {
    appendPinRow_(getPinSheet_(), {
      lat: s[0], lng: s[1], category: s[2], detail: s[3], ownerToken: ''
    });
  });
  Logger.log('サンプルを ' + samples.length + ' 件追加しました。');
}

/* =========================================================
   シート操作（内部用）
========================================================= */

/**
 * pins シートを取得する。無ければ作成し、見出しを整える。
 * 旧バージョンのシートは、不足している列の見出しを自動で追加する。
 */
function getPinSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('スプレッドシートに紐づいたスクリプトではありません。スプレッドシートの「拡張機能 > Apps Script」から作成してください。');
  }

  let sheet = ss.getSheetByName(SHEET_NAME);
  const isNew = !sheet;
  if (isNew) sheet = ss.insertSheet(SHEET_NAME);

  // 見出し行（1行目）を消してしまい、1行目にピンのデータが来ている場合は、上書きせず行を足す
  if (!isNew && /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(sheet.getRange(1, 1).getValue()))) {
    sheet.insertRowBefore(1);
  }

  const headerRange = sheet.getRange(1, 1, 1, SHEET_HEADER.length);
  const current = headerRange.getValues()[0];
  const needsHeader = SHEET_HEADER.some(function (h, i) { return current[i] !== h; });

  if (needsHeader) {
    headerRange.setValues([SHEET_HEADER]);
    headerRange.setFontWeight('bold').setBackground('#e8eef7');
    sheet.setFrozenRows(1);
    // 詳細列は「書式なしテキスト」にして、=SUM() などの式として解釈されるのを防ぐ
    sheet.getRange(1, 5, sheet.getMaxRows(), 1).setNumberFormat('@');
    // 日付・時間・天候も書式なしテキストにして、日付が自動で別の形式に変わらないようにする
    sheet.getRange(1, 9, sheet.getMaxRows(), 3).setNumberFormat('@');
    sheet.getRange(2, 6, sheet.getMaxRows() - 1, 1).setNumberFormat('yyyy/MM/dd HH:mm:ss');
  }
  return sheet;
}

/** 1行追加して、保存したピン情報を返す */
function appendPinRow_(sheet, p) {
  const row = sheet.getLastRow() + 1;
  const id = Utilities.getUuid();
  const postedAt = new Date();

  sheet.getRange(row, 5).setNumberFormat('@');     // 詳細は必ずテキストとして保存
  sheet.getRange(row, 9, 1, 3).setNumberFormat('@'); // 日付・時間・天候もテキストとして保存
  sheet.getRange(row, 1, 1, SHEET_HEADER.length)
    .setValues([[id, p.lat, p.lng, p.category, p.detail || '', postedAt, 0, p.ownerToken || '',
                 p.incidentDate || '', p.incidentTime || '', p.weather || '']]);

  return {
    id: id,
    lat: p.lat,
    lng: p.lng,
    category: p.category,
    detail: p.detail || '（詳細の記載はありません）',
    postedAt: postedAt.toISOString(),
    votes: 0,
    incidentDate: p.incidentDate || '',
    incidentTime: p.incidentTime || '',
    weather: p.weather || ''
  };
}

/** id から行番号（1始まり）を探す。見つからなければ -1 */
function findRowById_(sheet, id) {
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return -1;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (ids[i][0] === id) return i + 2; // 見出し行ぶん +1、配列は0始まりなので +1
  }
  return -1;
}

/* =========================================================
   ピンの保存・読み込み・削除・投票
   （フロントから google.script.run.関数名() で呼び出す）
========================================================= */

/**
 * 保存されている全ピンを返す。
 * ownerToken（削除用の秘密の鍵）は返さない。
 * @return {Array<Object>}
 */
function getPins() {
  const sheet = getPinSheet_();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const values = sheet.getRange(2, 1, lastRow - 1, SHEET_HEADER.length).getValues();
  const pins = [];

  values.forEach(function (row) {
    // 空欄の Number('') は 0 になってしまうため、空欄は先にはじく
    // （セルの中身だけを消した行が、緯度経度 0,0 のピンとして残らないように）
    if (row[0] === '' || row[1] === '' || row[2] === '') return;
    const lat = Number(row[1]);
    const lng = Number(row[2]);
    if (!isFinite(lat) || !isFinite(lng)) return; // 壊れた行は無視

    pins.push({
      id: String(row[0]),
      lat: lat,
      lng: lng,
      category: String(row[3]),
      detail: String(row[4]) || '（詳細の記載はありません）',
      postedAt: (row[5] instanceof Date) ? row[5].toISOString() : String(row[5]),
      votes: Number(row[6]) || 0,
      incidentDate: normalizeDate_(row[8]),
      incidentTime: TIME_OPTIONS.indexOf(String(row[9])) !== -1 ? String(row[9]) : '',
      weather: WEATHER_OPTIONS.indexOf(String(row[10])) !== -1 ? String(row[10]) : ''
    });
  });
  return pins;
}

/**
 * 新しいピンを1件保存する。
 * @param {Object} pinData  { lat, lng, category, incidentDate, incidentTime, weather, detail(任意) }
 * @param {string} clientId ブラウザごとの匿名ID（連続投稿の制限に使用）
 * @return {Object} 保存されたピン + ownerToken（投稿者だけが受け取る削除用の鍵）
 */
function addPin(pinData, clientId) {
  if (!pinData || typeof pinData.lat !== 'number' || typeof pinData.lng !== 'number'
      || !isFinite(pinData.lat) || !isFinite(pinData.lng)) {
    throw new Error('緯度・経度が正しく指定されていません。');
  }
  if (pinData.lat < LAT_RANGE[0] || pinData.lat > LAT_RANGE[1]
      || pinData.lng < LNG_RANGE[0] || pinData.lng > LNG_RANGE[1]) {
    throw new Error('熊本県外の場所には投稿できません。');
  }

  const category = ALLOWED_CATEGORIES.indexOf(pinData.category) !== -1 ? pinData.category : 'その他';

  // 日付・時間・天候は選択式で必須
  const incidentDate = String(pinData.incidentDate == null ? '' : pinData.incidentDate).trim();
  if (!incidentDate) throw new Error('発生した日付を選んでください。');
  if (!isValidDate_(incidentDate)) throw new Error('日付の形式が正しくありません。カレンダーから選び直してください。');
  if (incidentDate < MIN_INCIDENT_DATE) throw new Error('日付が古すぎます。カレンダーから選び直してください。');
  if (incidentDate > todayJst_()) throw new Error('未来の日付は選べません。');
  const incidentTime = String(pinData.incidentTime == null ? '' : pinData.incidentTime);
  if (!incidentTime) throw new Error('時間帯を選んでください。');
  if (TIME_OPTIONS.indexOf(incidentTime) === -1) throw new Error('時間帯が正しくありません。選び直してください。');
  const weather = String(pinData.weather == null ? '' : pinData.weather);
  if (!weather) throw new Error('天候を選んでください。');
  if (WEATHER_OPTIONS.indexOf(weather) === -1) throw new Error('天候が正しくありません。選び直してください。');

  // 詳細（文章）は任意。書かれていれば前後の空白を取り除いて保存する
  const detail = (pinData.detail == null ? '' : String(pinData.detail)).trim().slice(0, MAX_DETAIL_LENGTH);

  // 連続投稿の制限（同じ端末から POST_INTERVAL_SEC 秒以内の再投稿を拒否）
  const cache = CacheService.getScriptCache();
  const rateKey = 'rl_' + String(clientId || 'anonymous').slice(0, 64);
  if (cache.get(rateKey)) {
    throw new Error('続けて投稿するには、' + POST_INTERVAL_SEC + '秒ほど時間をあけてください。');
  }

  const ownerToken = Utilities.getUuid();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000); // 同時投稿でも行が上書きされないよう排他制御
  let saved;
  try {
    saved = appendPinRow_(getPinSheet_(), {
      lat: pinData.lat, lng: pinData.lng, category: category, detail: detail, ownerToken: ownerToken,
      incidentDate: incidentDate, incidentTime: incidentTime, weather: weather
    });
  } finally {
    lock.releaseLock();
  }

  cache.put(rateKey, '1', POST_INTERVAL_SEC);
  saved.ownerToken = ownerToken;
  return saved;
}

/* ---------- 日付のヘルパー ---------- */

/** 今日の日付（日本時間）を yyyy-MM-dd で返す */
function todayJst_() {
  return Utilities.formatDate(new Date(), TIME_ZONE, 'yyyy-MM-dd');
}

/** 'yyyy-MM-dd' として存在する日付か（2月30日などは false） */
function isValidDate_(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/**
 * シートの日付セルを 'yyyy-MM-dd' にそろえる。
 * 管理者がシートに直接入力した「2026/11/3」や、日付型に変わってしまったセルも読めるようにする。
 * 読み取れないときは空文字を返す。
 */
function normalizeDate_(v) {
  if (v instanceof Date) return isNaN(v.getTime()) ? '' : Utilities.formatDate(v, TIME_ZONE, 'yyyy-MM-dd');
  const m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/.exec(String(v == null ? '' : v).trim());
  if (!m) return '';
  const text = m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  return isValidDate_(text) ? text : '';
}

/**
 * 「ここは危ないと思う」の共感を1票追加する。
 * @param {string} id ピンID
 * @return {number} 更新後の票数
 */
function votePin(id) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getPinSheet_();
    const row = findRowById_(sheet, String(id));
    if (row === -1) throw new Error('この投稿は既に削除されています。');
    const cell = sheet.getRange(row, 7);
    const next = (Number(cell.getValue()) || 0) + 1;
    cell.setValue(next);
    return next;
  } finally {
    lock.releaseLock();
  }
}

/**
 * ピンを削除する。投稿時に発行された ownerToken が一致した場合のみ削除できる。
 * （管理者はスプレッドシートの行を直接削除できます。削除すると、地図のピンも30秒ほどで消えます）
 * @param {string} id
 * @param {string} ownerToken
 * @return {boolean}
 */
function deletePin(id, ownerToken) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getPinSheet_();
    const row = findRowById_(sheet, String(id));
    if (row === -1) return false;

    const stored = String(sheet.getRange(row, 8).getValue() || '');
    if (!stored || stored !== String(ownerToken || '')) {
      throw new Error('削除できるのは、投稿した本人（同じ端末・ブラウザ）のみです。');
    }
    sheet.deleteRow(row);
    return true;
  } finally {
    lock.releaseLock();
  }
}

/* =========================================================
   アンケート
   画面の「アンケート」タブから google.script.run.submitSurvey() で呼ばれ、
   回答は「survey」シートに1回答につき1行で記録されます。
========================================================= */

/** survey シートを取得する。無ければ作成し、見出しを整える。 */
function getSurveySheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) {
    throw new Error('スプレッドシートに紐づいたスクリプトではありません。スプレッドシートの「拡張機能 > Apps Script」から作成してください。');
  }
  let sheet = ss.getSheetByName(SURVEY_SHEET_NAME);
  const isNew = !sheet;
  if (isNew) sheet = ss.insertSheet(SURVEY_SHEET_NAME);

  // 見出し行を消してしまい、1行目に回答（日時）が来ている場合は、上書きせず行を足す
  if (!isNew && sheet.getRange(1, 1).getValue() instanceof Date) {
    sheet.insertRowBefore(1);
  }

  const headerRange = sheet.getRange(1, 1, 1, SURVEY_HEADER.length);
  const current = headerRange.getValues()[0];
  const needsHeader = SURVEY_HEADER.some(function (h, i) { return current[i] !== h; });
  if (needsHeader) {
    headerRange.setValues([SURVEY_HEADER]);
    headerRange.setFontWeight('bold').setBackground('#e8eef7');
    sheet.setFrozenRows(1);
    sheet.getRange(2, 1, sheet.getMaxRows() - 1, 1).setNumberFormat('yyyy/MM/dd HH:mm:ss');
    sheet.getRange(1, 2, sheet.getMaxRows(), 1).setNumberFormat('@');  // 年齢
    sheet.getRange(1, 7, sheet.getMaxRows(), 1).setNumberFormat('@');  // 意見・感想（=SUM() などの式にならないように）
  }
  return sheet;
}

/**
 * アンケートの回答を1件保存する。
 * @param {Object} data  { age, q1, q2, q3, q4, comment(任意) }  q1〜q4 は 1〜5 の整数
 * @param {string} clientId ブラウザごとの匿名ID（連続回答の制限に使用）
 * @return {boolean} 保存できたら true
 */
function submitSurvey(data, clientId) {
  if (!data || typeof data !== 'object') throw new Error('回答が送られていません。');

  const age = String(data.age == null ? '' : data.age);
  if (!age) throw new Error('年齢を選んでください。');
  if (SURVEY_AGES.indexOf(age) === -1) throw new Error('年齢の選択が正しくありません。選び直してください。');

  const labels = ['マップは使いやすかったか', '危険な場所に気づけたか', '安全意識の向上に役立つか', '今後も利用したいか'];
  const ratings = [];
  ['q1', 'q2', 'q3', 'q4'].forEach(function (key, i) {
    const n = Number(data[key]);
    if (data[key] === '' || data[key] == null) throw new Error('「' + labels[i] + '」を選んでください。');
    if (!isFinite(n) || n % 1 !== 0 || n < 1 || n > 5) throw new Error('「' + labels[i] + '」の選択が正しくありません。選び直してください。');
    ratings.push(n);
  });

  const comment = (data.comment == null ? '' : String(data.comment)).trim().slice(0, SURVEY_MAX_COMMENT);

  const cache = CacheService.getScriptCache();
  const rateKey = 'sv_' + String(clientId || 'anonymous').slice(0, 64);
  if (cache.get(rateKey)) {
    throw new Error('続けて回答するには、' + SURVEY_INTERVAL_SEC + '秒ほど時間をあけてください。');
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getSurveySheet_();
    const row = sheet.getLastRow() + 1;
    sheet.getRange(row, 2).setNumberFormat('@');
    sheet.getRange(row, 7).setNumberFormat('@');
    sheet.getRange(row, 1, 1, SURVEY_HEADER.length)
      .setValues([[new Date(), age, ratings[0], ratings[1], ratings[2], ratings[3], comment]]);
  } finally {
    lock.releaseLock();
  }
  cache.put(rateKey, '1', SURVEY_INTERVAL_SEC);
  return true;
}

/* =========================================================
   ◯✕ゲーム用の問題データ
   フロントの google.script.run.getQuizData() から呼ばれます。
   a: true=◯(正しい) / false=✕(誤り)
========================================================= */
function getQuizData() {
  return {
    source: '道路交通法および警察庁などの公開情報をもとに作成（法改正があるため、最新の公式資料もあわせてご確認ください）',
    categories: [
      { id: 'basic',    name: '通行ルールの基本', desc: '車道・歩道の走り方、並進、傘さし、スマホ、飲酒など。' },
      { id: 'crossing', name: '交差点・信号・踏切', desc: '信号、一時停止、二段階右折、横断歩道、踏切での判断。' },
      { id: 'safety',   name: '装備・マナー・制度', desc: 'ライト、ヘルメット、賠償責任、青切符など。' }
    ],
    questions: [
      // ---- 通行ルールの基本 ----
      { id: 'B01', cat: 'basic', a: true,
        q: '自転車は、道路交通法上「軽車両」にあたり、車の仲間として扱われる。',
        e: '自転車は軽車両です。車道を通行するのが原則で、交通ルールを守る義務があります。' },
      { id: 'B02', cat: 'basic', a: false,
        q: '車道を走る自転車は、対向車がよく見える道路の右側を走ったほうが安全である。',
        e: '自転車は車道の左側端を通行します。右側通行（逆走）は正面衝突の危険が高く、違反です。',
        g: '逆走＝進行方向に対して右側を通行すること。' },
      { id: 'B03', cat: 'basic', a: true,
        q: '13歳未満の子どもや70歳以上の人は、「歩道通行可」の標識がなくても歩道を通行できる。',
        e: '13歳未満・70歳以上・身体の不自由な人は、歩道を通行できます。その場合も歩行者が優先で、車道寄りを徐行します。' },
      { id: 'B04', cat: 'basic', a: true,
        q: '自転車で歩道を通行できる場合、歩行者の通行を妨げそうなときは一時停止しなければならない。',
        e: '歩道はあくまで歩行者のための空間です。歩行者の通行を妨げるときは、一時停止が必要です。' },
      { id: 'B05', cat: 'basic', a: true,
        q: '自転車が2台以上で横に並んで走る「並進」は、「並進可」の標識がある道路でのみ認められている。',
        e: '並進は「並進可」の標識がある場所に限られます。それ以外では車道を広く占有し、他の交通の妨げになります。' },
      { id: 'B06', cat: 'basic', a: false,
        q: '雨の日は、片手でハンドルを持っていれば、傘をさして自転車に乗ってもよい。',
        e: '傘をさしながらの運転は、都道府県の規則で禁止されています。レインコートを使いましょう。',
        g: '片手運転になりブレーキ操作も遅れるため、とても危険です。' },
      { id: 'B07', cat: 'basic', a: true,
        q: '自転車の走行中にスマートフォンを手に持って通話したり、画面を注視したりすると、罰則の対象になる。',
        e: '2024年11月から「ながらスマホ」の罰則が強化されました。事故を起こした場合は、さらに重い罰則があります。' },
      { id: 'B08', cat: 'basic', a: false,
        q: '自転車は車ではないので、お酒を飲んだあとに運転しても罰則はない。',
        e: '自転車の酒酔い運転・酒気帯び運転は禁止で、罰則があります。運転者だけでなく、酒類を提供した人や自転車を貸した人も処罰の対象になることがあります。' },
      { id: 'B09', cat: 'basic', a: false,
        q: '自転車の二人乗りは、友達どうしであれば、どんな場合でも認められている。',
        e: '二人乗りは原則として禁止です。例外は、16歳以上の運転者が6歳未満の子どもを幼児用座席に乗せる場合などに限られます。' },
      { id: 'B10', cat: 'basic', a: false,
        q: '前を歩いている人に道をあけてもらうために、自転車のベルを鳴らしてよい。',
        e: 'ベルは「警笛鳴らせ」の標識がある場所や、危険を避けるためにやむを得ないときだけ鳴らします。歩行者をどかすために鳴らすのは違反です。',
        g: 'ベルの正式な名前は「警音器」です。' },

      // ---- 交差点・信号・踏切 ----
      { id: 'C01', cat: 'crossing', a: true,
        q: '自転車が車道を通行するときは、原則として車両用の信号機に従う。',
        e: '車道を通行する自転車は車両として扱われるので、車両用信号に従います。',
        g: '歩道を通行するときは、歩行者用や「歩行者・自転車専用」の信号に従います。' },
      { id: 'C02', cat: 'crossing', a: false,
        q: '「止まれ」の標識がある交差点でも、左右に車が見えなければ止まらずに通過してよい。',
        e: '「止まれ」の標識では、自転車も必ず一時停止し、左右の安全を確認する義務があります。' },
      { id: 'C03', cat: 'crossing', a: true,
        q: '信号のある交差点で右折する自転車は、原則として「二段階右折」をしなければならない。',
        e: '交差点をいったん直進して向こう側で止まり、向きを変えて信号に従って進みます。' },
      { id: 'C04', cat: 'crossing', a: true,
        q: '左右の見通しがきかない交差点では、一時停止の標識がなくても、徐行して安全を確認する必要がある。',
        e: '見通しの悪い交差点では徐行が義務です。熊本市内でも住宅街の出合い頭の事故が起きています。' },
      { id: 'C05', cat: 'crossing', a: true,
        q: '踏切の手前では、自転車に乗っていても一時停止して、安全を確かめてから渡る。',
        e: '踏切の直前では、自転車も一時停止し、左右の安全を確認してから通過します。' },
      { id: 'C06', cat: 'crossing', a: false,
        q: '自転車に乗ったまま横断歩道を渡るとき、歩行者がいても自転車のほうが優先される。',
        e: '横断歩道は歩行者優先です。自転車に乗ったままでは車両扱いなので、歩行者の妨げにならないよう注意が必要です。',
        g: '自転車を降りて押して渡る場合は、歩行者として扱われます。' },
      { id: 'C07', cat: 'crossing', a: true,
        q: '交差点を左折する自転車は、あらかじめ道路の左端に寄り、徐行して曲がる。',
        e: '左折のときは、あらかじめ左端に寄り、歩行者や後ろから来る車両に注意して徐行します。' },
      { id: 'C08', cat: 'crossing', a: false,
        q: '自転車で交差点に近づいたとき信号が黄色に変わったら、速度を上げて急いで渡るのが正しい。',
        e: '黄色信号は「止まれ」の合図です。停止線の手前で安全に止まれるなら止まります。止まれないほど近いときだけ、周りを確認して通過します。' },
      { id: 'C09', cat: 'crossing', a: false,
        q: '見通しの悪い交差点では、カーブミラーに車が映っていなければ、一時停止せずに進んでよい。',
        e: 'カーブミラーの像は実際より小さく、距離も分かりにくくなります。ミラーだけに頼らず、一時停止して自分の目で確認します。',
        g: 'カーブミラーは、見通しの悪い交差点などに立てられた、曲がった鏡のことです。' },
      { id: 'C10', cat: 'crossing', a: true,
        q: '熊本市電の線路を横切るときは、タイヤが溝にはまらないよう、できるだけ直角に近い角度で渡るのがよい。',
        e: '線路の溝に細いタイヤが挟まると、転倒するおそれがあります。雨の日は線路がぬれて滑りやすいので、ブレーキや急なハンドル操作にも注意します。' },

      // ---- 装備・マナー・制度 ----
      { id: 'S01', cat: 'safety', a: true,
        q: '夜間（日没から日の出まで）は、自転車の前照灯（ライト）を点灯しなければならない。',
        e: '無灯火は違反です。ライトは「見る」ためだけでなく、周りから「見てもらう」ためにも大切です。' },
      { id: 'S02', cat: 'safety', a: true,
        q: '自転車の後方には、赤色の反射器材を備える必要がある。',
        e: '後方からの車に気づいてもらうため、赤色の反射器材（またはテールライト）が必要です。',
        g: '反射器材は「リフレクター」とも呼ばれます。' },
      { id: 'S03', cat: 'safety', a: true,
        q: '自転車に乗るときのヘルメット着用は、年齢を問わず努力義務になっている。',
        e: '2023年4月から、すべての自転車利用者にヘルメット着用の努力義務があります。' },
      { id: 'S04', cat: 'safety', a: false,
        q: '自転車の事故では、加害者になっても、大きな金銭的賠償を負うことはない。',
        e: '自転車事故でも、1億円近い賠償を命じられた裁判例があります。自転車保険への加入が大切です。' },
      { id: 'S05', cat: 'safety', a: true,
        q: '16歳以上の自転車運転者の一定の交通違反に、反則金を納める「青切符」の制度が導入された。',
        e: '2026年4月から、16歳以上の自転車運転者の一定の違反に対して、反則金（いわゆる青切符）の制度が始まりました。',
        g: '悪質・危険な違反は、これまでどおり刑事手続きの対象です。' },
      { id: 'S06', cat: 'safety', a: true,
        q: '自転車には、前輪と後輪の両方を制動できるブレーキが必要である。',
        e: '前後どちらにも効くブレーキがない自転車は、公道を走れません。毎回の点検が事故を防ぎます。' },
      { id: 'S07', cat: 'safety', a: true,
        q: '自転車の防犯登録は、法律で義務づけられている。',
        e: '防犯登録は義務で、盗難にあったときに持ち主を確認する手がかりになります。' },
      { id: 'S08', cat: 'safety', a: true,
        q: '周囲の音が聞こえない状態でのイヤホン・ヘッドホン使用は、禁止している都道府県が多い。',
        e: '音が聞こえないと、車や歩行者の接近に気づけません。多くの都道府県の規則で禁止されています。' },
      { id: 'S09', cat: 'safety', a: false,
        q: '夜間は、ライトを「点滅」モードだけにしておけば、法律で求められる灯火の条件を満たす。',
        e: '点滅ライトだけでは「灯火」の要件を満たさないとされています。常時点灯を基本にして、点滅は補助として使いましょう。' },
      { id: 'S10', cat: 'safety', a: false,
        q: 'ヘルメットは、一度大きな衝撃を受けても、見た目に傷がなければそのまま使い続けてよい。',
        e: 'ヘルメットは衝撃を吸収して頭を守るため、見た目に傷がなくても内部が傷んでいることがあります。強い衝撃を受けたら、交換しましょう。' }
    ]
  };
}
