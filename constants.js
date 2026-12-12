/**
 * Dwarf DSL キーワード定義
 * Dwarf::Module::DSL が export する関数一覧
 */
const DWARF_DSL_KEYWORDS = [
    // Context/Module
    { name: 'self',           detail: 'Dwarf DSL', documentation: 'モジュール自身のインスタンスを返す', returnType: '__SELF__' },
    { name: 'app',            detail: 'Dwarf DSL', documentation: 'アプリケーションコンテキストを返す（c のエイリアス）', returnType: 'App' },
    { name: 'c',              detail: 'Dwarf DSL', documentation: 'アプリケーションコンテキストを返す', returnType: 'App' },

    // Model
    { name: 'model',          detail: 'Dwarf DSL', documentation: "モデルのシングルトンインスタンスを取得\n\n```perl\nmodel('Auth')->check(...)\n```", snippet: "model('${1:ModelName}')" },
    { name: 'm',              detail: 'Dwarf DSL', documentation: "model のショートハンド\n\n```perl\nm('Auth')->check(...)\n```", snippet: "m('${1:ModelName}')" },
    { name: 'repository',    detail: 'Dwarf DSL', documentation: "リポジトリのインスタンスを取得\n\n```perl\nrepository('Order')->find(...)\n```", snippet: "repository('${1:RepositoryName}')" },
    { name: 'qbuilder',      detail: 'Dwarf DSL', documentation: "クエリビルダーのインスタンスを取得\n\n```perl\nqbuilder('Order')->build(...)\n```", snippet: "qbuilder('${1:QueryBuilderName}')" },
    { name: 'presenter',     detail: 'Dwarf DSL', documentation: "プレゼンターのインスタンスを取得\n\n```perl\npresenter('Order')->format(...)\n```", snippet: "presenter('${1:PresenterName}')" },
    { name: 'usecase',       detail: 'Dwarf DSL', documentation: "ユースケースのインスタンスを取得\n\n```perl\nusecase('CreateOrder')->execute(...)\n```", snippet: "usecase('${1:UsecaseName}')" },

    // Config & DB
    { name: 'conf',           detail: 'Dwarf DSL', documentation: "設定値を取得\n\n```perl\nconf('/session/state/name')\n```", snippet: "conf('${1:path}')" },
    { name: 'db',             detail: 'Dwarf DSL', documentation: "データベース接続を取得\n\n```perl\ndb->search('table', { ... })\ndb->single('table', { ... })\n```", returnType: 'App::DB' },
    { name: 'env',            detail: 'Dwarf DSL', documentation: '環境変数ハッシュを取得' },

    // SQLBuilder
    { name: 'new_query',       detail: 'Dwarf DSL', documentation: "SQLBuilder::Query のインスタンスを生成\n\n```perl\nmy $q = new_query;\n$q->select('*')->from('users')->where('id = ?', 1);\n```", returnType: 'Dwarf::SQLBuilder::Query' },
    { name: 'new_named_query', detail: 'Dwarf DSL', documentation: "SQLBuilder::NamedQuery のインスタンスを生成（名前付きパラメータ）\n\n```perl\nmy $q = new_named_query;\n$q->select('*')->from('users')->where('id = :id', id => 1);\n```", returnType: 'Dwarf::SQLBuilder::NamedQuery' },

    // Error
    { name: 'error',          detail: 'Dwarf DSL', documentation: 'エラーハンドラを取得', returnType: 'Dwarf::Error' },
    { name: 'e',              detail: 'Dwarf DSL', documentation: "error のショートハンド\n\n```perl\ne->ERROR()\ne->INVALID_PARAM()\n```", returnType: 'Dwarf::Error' },

    // Logging
    { name: 'log',            detail: 'Dwarf DSL', documentation: 'ログ出力', returnType: 'Log::Dispatch' },
    { name: 'debug',          detail: 'Dwarf DSL', documentation: 'デバッグログ出力' },

    // Session & Request
    { name: 'session',        detail: 'Dwarf DSL', documentation: "HTTPセッションを取得\n\n```perl\nsession->param('login')\n```", returnType: 'Dwarf::Session' },
    { name: 'param',          detail: 'Dwarf DSL', documentation: "リクエストパラメータを取得\n\n```perl\nparam('id')\n```", snippet: "param('${1:name}')" },
    { name: 'parameters',     detail: 'Dwarf DSL', documentation: '全リクエストパラメータを取得' },
    { name: 'request',        detail: 'Dwarf DSL', documentation: 'リクエストオブジェクトを取得', returnType: 'Dwarf::Request' },
    { name: 'req',            detail: 'Dwarf DSL', documentation: 'request のショートハンド', returnType: 'Dwarf::Request' },
    { name: 'method',         detail: 'Dwarf DSL', documentation: 'HTTPメソッドを取得（GET, POST 等）' },

    // Response
    { name: 'response',       detail: 'Dwarf DSL', documentation: 'レスポンスオブジェクトを取得', returnType: 'Dwarf::Response' },
    { name: 'res',            detail: 'Dwarf DSL', documentation: 'response のショートハンド', returnType: 'Dwarf::Response' },
    { name: 'status',         detail: 'Dwarf DSL', documentation: 'HTTPステータスコードを設定/取得', snippet: 'status(${1:200})' },
    { name: 'type',           detail: 'Dwarf DSL', documentation: 'レスポンスの Content-Type を設定', snippet: "type('${1:text/html}')" },
    { name: 'header',         detail: 'Dwarf DSL', documentation: 'レスポンスヘッダを設定', snippet: "header('${1:name}', '${2:value}')" },
    { name: 'headers',        detail: 'Dwarf DSL', documentation: '複数のレスポンスヘッダを設定' },
    { name: 'body',           detail: 'Dwarf DSL', documentation: 'レスポンスボディを設定' },

    // HTTP Status
    { name: 'not_found',      detail: 'Dwarf DSL', documentation: '404 Not Found レスポンスを返す' },
    { name: 'unauthorized',   detail: 'Dwarf DSL', documentation: '401 Unauthorized レスポンスを返す' },
    { name: 'finish',         detail: 'Dwarf DSL', documentation: 'レスポンスを終了する' },
    { name: 'redirect',       detail: 'Dwarf DSL', documentation: "リダイレクトレスポンスを返す\n\n```perl\nredirect('/')\n```", snippet: "redirect('${1:url}')" },

    // Environment
    { name: 'is_cli',         detail: 'Dwarf DSL', documentation: 'CLI モードかどうかを返す' },
    { name: 'is_production',  detail: 'Dwarf DSL', documentation: '本番環境かどうかを返す' },

    // Plugins
    { name: 'load_plugin',    detail: 'Dwarf DSL', documentation: 'プラグインを読み込む', snippet: "load_plugin('${1:PluginName}')" },
    { name: 'load_plugins',   detail: 'Dwarf DSL', documentation: '複数のプラグインを読み込む' },

    // Rendering & Utilities
    { name: 'render',         detail: 'Dwarf DSL', documentation: "テンプレートをレンダリング\n\n```perl\nrender('template.html', { key => 'value' })\n```", snippet: "render('${1:template}', ${2:\\{ \\}})" },
    { name: 'dump',           detail: 'Dwarf DSL', documentation: 'データをダンプ出力（デバッグ用）' },
    { name: 'args',           detail: 'Dwarf DSL', documentation: "Data::Validator で引数を検証・抽出\n\n```perl\nmy $args = args {\n    name => 'Str',\n    age  => 'Int?',\n}, @_;\n```" },
];

/**
 * DSL キーワード名から returnType を引くためのマップ
 */
const DSL_RETURN_TYPE_MAP = new Map();
for (const kw of DWARF_DSL_KEYWORDS) {
    if (kw.returnType) {
        DSL_RETURN_TYPE_MAP.set(kw.name, kw.returnType);
    }
}

/**
 * DSL 関数名からクラスプレフィックスへのマッピング（デフォルト値）
 * model('Auth') -> App::Model::Auth
 * repository('Order') -> App::Repository::Order
 * etc.
 */
const DSL_CLASS_FUNCTION_MAP = {
    model:      'App::Model::',
    m:          'App::Model::',
    repository: 'App::Repository::',
    qbuilder:   'App::QueryBuilder::',
    presenter:  'App::Presenter::',
    usecase:    'App::Usecase::',
};

/**
 * appPrefix を使って DSL_CLASS_FUNCTION_MAP を動的に生成する
 * @param {string} appPrefix - アプリケーション名前空間 (例: 'App')
 */
function buildDslClassFunctionMap(appPrefix) {
    return {
        model:      `${appPrefix}::Model::`,
        m:          `${appPrefix}::Model::`,
        repository: `${appPrefix}::Repository::`,
        qbuilder:   `${appPrefix}::QueryBuilder::`,
        presenter:  `${appPrefix}::Presenter::`,
        usecase:    `${appPrefix}::Usecase::`,
    };
}

/**
 * DSL_RETURN_TYPE_MAP の App:: を appPrefix:: に差し替えて返す
 * @param {string} appPrefix - アプリケーション名前空間 (例: 'App')
 * @param {string} keyword - DSL キーワード名
 * @returns {string|undefined}
 */
function resolveReturnTypeWithPrefix(appPrefix, keyword) {
    const type = DSL_RETURN_TYPE_MAP.get(keyword);
    if (!type) return undefined;
    if (type === '__SELF__') return type;
    return type.replace(/^App::/, `${appPrefix}::`);
}

module.exports = { DWARF_DSL_KEYWORDS, DSL_RETURN_TYPE_MAP, DSL_CLASS_FUNCTION_MAP, buildDslClassFunctionMap, resolveReturnTypeWithPrefix };
