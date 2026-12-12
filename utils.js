const path = require('path');
const fs = require('fs');
const workspace = require('./core/workspace');

/**
 * ワークスペースルートと設定を取得
 */
function getWorkspaceConfig() {
    const rootPath = workspace.getRootPath();
    if (!rootPath) return null;

    const appPrefix = workspace.getSetting('appPrefix', 'App');
    const libBasePath = workspace.getSetting('libBasePath', 'app/lib');

    return { rootPath, appPrefix, libBasePath };
}

/**
 * クラスファイルのパスを解決する
 * app/lib と app/local/lib/perl5 の両方を検索する
 */
function resolveClassFilePath(className) {
    const ctx = getWorkspaceConfig();
    if (!ctx) return null;

    const relativePath = className.replace(/::/g, '/') + '.pm';

    const searchPaths = [
        path.join(ctx.rootPath, ctx.libBasePath, relativePath),
        path.join(ctx.rootPath, 'app/local/lib/perl5', relativePath),
    ];

    for (const filePath of searchPaths) {
        if (fs.existsSync(filePath)) {
            return filePath;
        }
    }
    return null;
}

/**
 * モデル名からファイルパスを解決する (appPrefix::Model:: prefix 付き)
 */
function resolveModelFilePath(modelName, appPrefix = 'App') {
    return resolveDslClassFilePath(`${appPrefix}::Model::`, modelName);
}

/**
 * DSL 関数のクラス名からファイルパスを解決する
 * @param {string} prefix - クラスプレフィックス (例: 'App::Model::')
 * @param {string} name - クラス名 (例: 'Auth')
 */
function resolveDslClassFilePath(prefix, name) {
    const ctx = getWorkspaceConfig();
    if (!ctx) return null;

    const relativePath = `${prefix}${name}`.replace(/::/g, '/');
    const filePath = path.join(
        ctx.rootPath,
        ctx.libBasePath,
        `${relativePath}.pm`
    );

    return fs.existsSync(filePath) ? filePath : null;
}

/**
 * Perl クラスファイルから sub メソッド一覧を抽出する
 * 親クラス (use parent / use base / extends) も再帰的に辿る
 * プラグインメソッドも含める
 */
function extractMethodsFromClass(className, visited = new Set(), { includePrivate = false, includePlugins = true } = {}) {
    if (visited.has(className)) return [];
    visited.add(className);

    const filePath = resolveClassFilePath(className);
    if (!filePath) return [];

    const methods = [];

    try {
        const content = fs.readFileSync(filePath, 'utf8');
        const lines = content.split('\n');

        // 親クラスを検出
        const parentClasses = [];
        for (const line of lines) {
            let m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?['"]([^'"]+)['"]/);
            if (m) { parentClasses.push(m[1]); continue; }

            m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?qw\(([^)]+)\)/);
            if (m) { parentClasses.push(...m[1].trim().split(/\s+/)); continue; }

            m = line.match(/use\s+base\s+['"]([^'"]+)['"]/);
            if (m) { parentClasses.push(m[1]); continue; }

            m = line.match(/use\s+base\s+qw\(([^)]+)\)/);
            if (m) { parentClasses.push(...m[1].trim().split(/\s+/)); continue; }

            m = line.match(/extends\s+['"]([^'"]+)['"]/);
            if (m) { parentClasses.push(m[1]); continue; }
        }

        // メソッド定義を抽出
        const subPattern = /^\s*sub\s+(\w+)\b/;
        const SKIP_METHODS = ['new', 'DESTROY', 'import', 'BEGIN', 'END', 'AUTOLOAD', 'BUILDARGS', 'BUILD', 'DEMOLISH'];

        for (let i = 0; i < lines.length; i++) {
            const match = lines[i].match(subPattern);
            if (match) {
                const methodName = match[1];
                if (SKIP_METHODS.includes(methodName) || (!includePrivate && methodName.startsWith('_'))) {
                    continue;
                }
                methods.push({ name: methodName, className, line: i, filePath });
            }
        }

        // Dwarf::Accessor で宣言されたアクセサメソッドを抽出
        const accessorMethods = extractAccessorMethods(content, className, filePath);
        for (const am of accessorMethods) {
            if (!methods.some(m => m.name === am.name)) {
                methods.push(am);
            }
        }

        // プラグインメソッドを抽出
        if (includePlugins) {
            for (const name of extractPluginMethods(className)) {
                if (!methods.some(m => m.name === name)) {
                    methods.push({ name, className, isPlugin: true });
                }
            }
        }

        // 親クラスのメソッドを再帰的に取得
        for (const parentClass of parentClasses) {
            const parentMethods = extractMethodsFromClass(parentClass, visited, { includePrivate, includePlugins });
            for (const pm of parentMethods) {
                if (!methods.some(m => m.name === pm.name)) {
                    methods.push(pm);
                }
            }
        }
    } catch (error) {
        console.error(`Error extracting methods from ${className}:`, error);
    }

    return methods;
}

/**
 * ファイル内で sub 定義の位置を探す
 * @returns {{ line: number, column: number } | null}
 */
function findSubDefinition(lines, methodName) {
    const subPattern = new RegExp(`^\\s*sub\\s+${methodName}\\b`);

    for (let i = 0; i < lines.length; i++) {
        if (subPattern.test(lines[i])) {
            const subMatch = lines[i].match(/sub\s+(\w+)/);
            const column = subMatch ? lines[i].indexOf(subMatch[1]) : 0;
            return { line: i, column };
        }
    }

    // Dwarf::Accessor 宣言内のアクセサ名を検索
    // 複数行にまたがる qw/.../; にも対応
    for (let i = 0; i < lines.length; i++) {
        if (!/use\s+Dwarf::Accessor\b/.test(lines[i])) continue;

        // セミコロンまでの範囲を特定
        let endLine = i;
        let combined = lines[i];
        while (!combined.includes(';') && endLine + 1 < lines.length) {
            endLine++;
            combined += '\n' + lines[endLine];
        }

        // combined 内の qw ブロックからメソッド名を探す
        const accessorPattern = /\bqw[\/(]\s*([^\/\)]+)[\/)]/g;
        let m;
        while ((m = accessorPattern.exec(combined)) !== null) {
            const names = m[1].trim().split(/\s+/);
            if (names.includes(methodName)) {
                // 実際にメソッド名がある行を特定
                for (let j = i; j <= endLine; j++) {
                    const col = lines[j].indexOf(methodName);
                    if (col >= 0) {
                        return { line: j, column: col };
                    }
                }
                return { line: i, column: 0 };
            }
        }

        i = endLine;
    }

    return null;
}

/**
 * Dwarf::Accessor 宣言からアクセサメソッド一覧を抽出する
 * 書式1: use Dwarf::Accessor qw/name1 name2/;  (全て rw)
 * 書式2: use Dwarf::Accessor { ro => [qw/name1/], rw => [qw/name2/] };
 * @param {string} content - ファイル全体のテキスト
 * @param {string} className - クラス名
 * @param {string} filePath - ファイルパス
 * @returns {Array<{name: string, className: string, line: number, filePath: string, accessorType: string}>}
 */
function extractAccessorMethods(content, className, filePath) {
    const methods = [];
    const lines = content.split('\n');

    // 複数行にまたがる use Dwarf::Accessor 文を結合して処理
    let i = 0;
    while (i < lines.length) {
        const line = lines[i];
        if (!/use\s+Dwarf::Accessor\b/.test(line)) {
            i++;
            continue;
        }

        // セミコロンまで結合
        let statement = line;
        let startLine = i;
        while (!statement.includes(';') && i + 1 < lines.length) {
            i++;
            statement += ' ' + lines[i];
        }

        // 書式1: use Dwarf::Accessor qw/name1 name2/;
        const qwMatch = statement.match(/use\s+Dwarf::Accessor\s+qw[\/(]\s*([^\/\)]+)[\/)]/);
        if (qwMatch) {
            const names = qwMatch[1].trim().split(/\s+/);
            for (const name of names) {
                if (name) {
                    // アクセサ名が宣言されている行を探す
                    const defLine = findAccessorNameLine(lines, startLine, i, name);
                    methods.push({ name, className, line: defLine, filePath, accessorType: 'rw' });
                }
            }
            i++;
            continue;
        }

        // 書式2: use Dwarf::Accessor { ro => [...], rw => [...] };
        for (const type of ['ro', 'rw']) {
            const typePattern = new RegExp(`${type}\\s*=>\\s*\\[\\s*qw[\\/(]\\s*([^\\/\\)]+)[\\/)\\]]`);
            const typeMatch = statement.match(typePattern);
            if (typeMatch) {
                const names = typeMatch[1].trim().split(/\s+/);
                for (const name of names) {
                    if (name) {
                        const defLine = findAccessorNameLine(lines, startLine, i, name);
                        methods.push({ name, className, line: defLine, filePath, accessorType: type });
                    }
                }
            }
        }

        i++;
    }

    return methods;
}

/**
 * 指定クラスのファイル内で、メソッド名がアクセサとして宣言されているか調べる
 * @param {string} className - クラス名
 * @param {string} methodName - メソッド名
 * @returns {'ro' | 'rw' | null}
 */
function findAccessorType(className, methodName) {
    const filePath = resolveClassFilePath(className);
    if (!filePath) return null;
    try {
        const content = fs.readFileSync(filePath, 'utf8');
        const methods = extractAccessorMethods(content, className, filePath);
        const found = methods.find(m => m.name === methodName);
        return found ? found.accessorType : null;
    } catch (error) {
        return null;
    }
}

/**
 * ドキュメントテキストからアクセサタイプを検索する (self-> 用)
 * @param {string} content - ドキュメントテキスト
 * @param {string} methodName - メソッド名
 * @returns {'ro' | 'rw' | null}
 */
function findAccessorTypeFromContent(content, methodName) {
    const methods = extractAccessorMethods(content, '', '');
    const found = methods.find(m => m.name === methodName);
    return found ? found.accessorType : null;
}

/**
 * アクセサ名が宣言されている行番号を特定する
 */
function findAccessorNameLine(lines, startLine, endLine, name) {
    for (let j = startLine; j <= endLine; j++) {
        if (lines[j].includes(name)) {
            return j;
        }
    }
    return startLine;
}

/**
 * args { ... } ブロックから引数定義を抽出
 * Data::Validator の仕様に対応
 */
function extractArgsBlock(lines, startLine) {
    let braceCount = 0;
    let argsText = '';
    let foundStart = false;

    for (let i = startLine; i < Math.min(startLine + 50, lines.length); i++) {
        const line = lines[i];
        for (const char of line) {
            if (char === '{') { braceCount++; foundStart = true; }
            else if (char === '}') { braceCount--; }
        }
        argsText += line + '\n';
        if (foundStart && braceCount === 0) break;
    }

    const paramMap = new Map();
    const validatorAttributes = ['isa', 'does', 'optional', 'default', 'xor', 'rules', 'coerce', 'documentation'];

    // パターン1: key => 'Type'
    const simplePattern = /(\w+)\s*=>\s*['"]([^'"]+)['"]/g;
    let match;

    while ((match = simplePattern.exec(argsText)) !== null) {
        const paramName = match[1];
        const paramType = match[2];

        if (validatorAttributes.includes(paramName)) {
            const beforeMatch = argsText.substring(0, match.index);
            let braceDepth = 0;
            for (let i = 0; i < beforeMatch.length; i++) {
                if (beforeMatch[i] === '{') braceDepth++;
                if (beforeMatch[i] === '}') braceDepth--;
            }
            if (braceDepth >= 2) continue;
        }

        const isOptional = paramType.endsWith('?');
        const cleanType = isOptional ? paramType.slice(0, -1) : paramType;

        paramMap.set(paramName, {
            name: paramName,
            type: cleanType,
            optional: isOptional,
            attributes: [],
        });
    }

    // パターン2: key => { ... }
    const hashBlockPattern = /(\w+)\s*=>\s*\{([^}]+)\}/g;

    while ((match = hashBlockPattern.exec(argsText)) !== null) {
        const paramName = match[1];
        const hashContent = match[2];

        const param = { name: paramName, type: null, optional: false, attributes: [] };

        const isaMatch = hashContent.match(/isa\s*=>\s*['"]([^'"]+)['"]/);
        if (isaMatch) param.type = isaMatch[1];

        const doesMatch = hashContent.match(/does\s*=>\s*['"]([^'"]+)['"]/);
        if (doesMatch) { param.type = doesMatch[1]; param.attributes.push('does'); }

        const optionalMatch = hashContent.match(/optional\s*=>\s*(\d+|['"]?\w+['"]?)/);
        if (optionalMatch) {
            const optValue = optionalMatch[1].replace(/['"]/g, '');
            param.optional = optValue === '1' || optValue === 'true';
        }

        const defaultMatch = hashContent.match(/default\s*=>\s*([^,}]+)/);
        if (defaultMatch) {
            param.attributes.push(`default: ${defaultMatch[1].trim()}`);
            param.optional = true;
        }

        const xorMatch = hashContent.match(/xor\s*=>\s*['"]([^'"]+)['"]/);
        if (xorMatch) param.attributes.push(`xor: ${xorMatch[1]}`);

        const rulesMatch = hashContent.match(/rules\s*=>\s*([^,}]+)/);
        if (rulesMatch) param.attributes.push(`rules: ${rulesMatch[1].trim()}`);

        const coerceMatch = hashContent.match(/coerce\s*=>\s*(\d+)/);
        if (coerceMatch && coerceMatch[1] === '1') param.attributes.push('coerce');

        const docMatch = hashContent.match(/documentation\s*=>\s*['"]([^'"]+)['"]/);
        if (docMatch) param.attributes.push(`doc: ${docMatch[1]}`);

        if (param.type) {
            let typeDisplay = param.type;
            if (param.attributes.length > 0) {
                typeDisplay += ` (${param.attributes.join(', ')})`;
            }
            param.typeDisplay = typeDisplay;
            paramMap.set(paramName, param);
        }
    }

    const params = [];
    for (const param of paramMap.values()) {
        if (param.type) {
            params.push({
                name: param.name,
                type: param.typeDisplay || param.type,
                optional: param.optional,
            });
        }
    }

    return params.length > 0 ? params : null;
}

/**
 * メソッド定義の後にある args ブロックを探して解析する
 */
function parseMethodArgs(lines, methodStartLine) {
    const argsPattern = /my\s+\$\w+\s*=\s*args\s*{/;

    // メソッドのスコープ末尾を特定（次の sub 定義まで）
    let scopeEnd = lines.length;
    for (let i = methodStartLine + 1; i < scopeEnd; i++) {
        if (/^\s*sub\s+\w+\b/.test(lines[i])) {
            scopeEnd = i;
            break;
        }
    }

    for (let i = methodStartLine; i < scopeEnd; i++) {
        if (argsPattern.test(lines[i])) {
            return extractArgsBlock(lines, i);
        }
    }
    return null;
}

/**
 * クラスファイルから load_plugin 呼び出しを抽出する
 * @param {string[]} lines - ファイルの行配列
 * @returns {string[]} - プラグイン名の配列 (例: ['FindOrCreate', 'Count'])
 */
function extractLoadedPlugins(lines) {
    const plugins = [];
    const loadPluginPattern = /__PACKAGE__->load_plugin\s*\(\s*['"]([^'"]+)['"]\s*\)/;

    for (const line of lines) {
        // コメントアウトされている行をスキップ
        if (line.trim().startsWith('#')) continue;

        const match = line.match(loadPluginPattern);
        if (match) {
            plugins.push(match[1]);
        }
    }

    return plugins;
}

/**
 * プラグインモジュール内でメソッド定義を検索する
 * @param {string} baseClassName - ベースクラス名 (例: 'Teng', 'App::DB', 'App::Model')
 * @param {string} pluginName - プラグイン名 (例: 'FindOrCreate')
 * @param {string} methodName - メソッド名 (例: 'find_or_create')
 * @returns {{ filePath: string, line: number, column: number } | null}
 */
function findPluginMethodDefinition(baseClassName, pluginName, methodName) {
    // プラグインクラス名の候補を構築
    // 1. ベースクラス自身のプラグイン (例: App::DB::Plugin::FindOrCreate)
    // 2. 親クラスのプラグイン (例: Teng::Plugin::FindOrCreate)
    const pluginCandidates = [
        `${baseClassName}::Plugin::${pluginName}`,
    ];

    // ベースクラスの親クラスを取得してプラグイン候補に追加
    const baseClassFilePath = resolveClassFilePath(baseClassName);
    if (baseClassFilePath) {
        try {
            const content = fs.readFileSync(baseClassFilePath, 'utf8');
            const lines = content.split('\n');

            for (const line of lines) {
                let m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?['"]([^'"]+)['"]/);
                if (m) {
                    pluginCandidates.push(`${m[1]}::Plugin::${pluginName}`);
                    continue;
                }

                m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?qw\(([^)]+)\)/);
                if (m) {
                    const parents = m[1].trim().split(/\s+/);
                    for (const parent of parents) {
                        pluginCandidates.push(`${parent}::Plugin::${pluginName}`);
                    }
                    continue;
                }

                m = line.match(/use\s+base\s+['"]([^'"]+)['"]/);
                if (m) {
                    pluginCandidates.push(`${m[1]}::Plugin::${pluginName}`);
                    continue;
                }

                m = line.match(/use\s+base\s+qw\(([^)]+)\)/);
                if (m) {
                    const parents = m[1].trim().split(/\s+/);
                    for (const parent of parents) {
                        pluginCandidates.push(`${parent}::Plugin::${pluginName}`);
                    }
                    continue;
                }
            }
        } catch (error) {
            console.error(`Error reading base class ${baseClassName}:`, error);
        }
    }

    // 各候補を順番に検索
    for (const pluginClassName of pluginCandidates) {
        const pluginFilePath = resolveClassFilePath(pluginClassName);

        if (!pluginFilePath) continue;

        try {
            const content = fs.readFileSync(pluginFilePath, 'utf8');
            const lines = content.split('\n');
            const found = findSubDefinition(lines, methodName);

            if (found) {
                return {
                    filePath: pluginFilePath,
                    line: found.line,
                    column: found.column,
                };
            }
        } catch (error) {
            console.error(`Error reading plugin ${pluginClassName}:`, error);
        }
    }

    return null;
}

/**
 * クラスとその継承チェーンからプラグインメソッドを検索する
 * @param {string} className - クラス名 (例: 'App::DB')
 * @param {string} methodName - メソッド名 (例: 'find_or_create')
 * @param {Set} visited - 訪問済みクラスのセット（循環参照防止）
 * @returns {{ filePath: string, line: number, column: number } | null}
 */
function resolvePluginMethod(className, methodName, visited = new Set()) {
    if (visited.has(className)) return null;
    visited.add(className);

    const classFilePath = resolveClassFilePath(className);
    if (!classFilePath) return null;

    try {
        const content = fs.readFileSync(classFilePath, 'utf8');
        const lines = content.split('\n');

        // このクラスで読み込まれているプラグインを取得
        const plugins = extractLoadedPlugins(lines);

        // 各プラグイン内でメソッドを検索
        for (const pluginName of plugins) {
            const result = findPluginMethodDefinition(className, pluginName, methodName);
            if (result) return result;
        }

        // プラグインが見つからなければ親クラスを辿る
        const parentClasses = [];
        for (const line of lines) {
            let m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?['"]([^'"]+)['"]/);
            if (m) { parentClasses.push(m[1]); continue; }

            m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?qw\(([^)]+)\)/);
            if (m) { parentClasses.push(...m[1].trim().split(/\s+/)); continue; }

            m = line.match(/use\s+base\s+['"]([^'"]+)['"]/);
            if (m) { parentClasses.push(m[1]); continue; }

            m = line.match(/use\s+base\s+qw\(([^)]+)\)/);
            if (m) { parentClasses.push(...m[1].trim().split(/\s+/)); continue; }
        }

        // 親クラスのプラグインも検索
        for (const parentClass of parentClasses) {
            const result = resolvePluginMethod(parentClass, methodName, visited);
            if (result) return result;
        }
    } catch (error) {
        console.error(`Error resolving plugin method in ${className}:`, error);
    }

    return null;
}

/**
 * クラスとその親クラスから読み込まれているプラグインの全メソッドを抽出する
 * @param {string} className - クラス名 (例: 'App::DB')
 * @param {Set} visited - 訪問済みクラスのセット（循環参照防止）
 * @returns {string[]} メソッド名の配列
 */
function extractPluginMethods(className, visited = new Set()) {
    if (visited.has(className)) return [];
    visited.add(className);

    const methods = [];
    const classFilePath = resolveClassFilePath(className);
    if (!classFilePath) return methods;

    try {
        const content = fs.readFileSync(classFilePath, 'utf8');
        const lines = content.split('\n');

        // このクラスで読み込まれているプラグインを取得
        const plugins = extractLoadedPlugins(lines);

        // プラグインクラス名の候補を構築（親クラスも考慮）
        const pluginCandidates = [];

        for (const pluginName of plugins) {
            // 1. このクラス自身のプラグイン
            pluginCandidates.push(`${className}::Plugin::${pluginName}`);

            // 2. 親クラスのプラグイン
            for (const line of lines) {
                let m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?['"]([^'"]+)['"]/);
                if (m) {
                    pluginCandidates.push(`${m[1]}::Plugin::${pluginName}`);
                    continue;
                }

                m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?qw\(([^)]+)\)/);
                if (m) {
                    const parents = m[1].trim().split(/\s+/);
                    for (const parent of parents) {
                        pluginCandidates.push(`${parent}::Plugin::${pluginName}`);
                    }
                    continue;
                }

                m = line.match(/use\s+base\s+['"]([^'"]+)['"]/);
                if (m) {
                    pluginCandidates.push(`${m[1]}::Plugin::${pluginName}`);
                    continue;
                }

                m = line.match(/use\s+base\s+qw\(([^)]+)\)/);
                if (m) {
                    const parents = m[1].trim().split(/\s+/);
                    for (const parent of parents) {
                        pluginCandidates.push(`${parent}::Plugin::${pluginName}`);
                    }
                    continue;
                }
            }
        }

        // 各プラグインからメソッドを抽出
        for (const pluginClassName of pluginCandidates) {
            const pluginFilePath = resolveClassFilePath(pluginClassName);
            if (!pluginFilePath) continue;

            try {
                const pluginContent = fs.readFileSync(pluginFilePath, 'utf8');
                const pluginLines = pluginContent.split('\n');

                // sub で定義されているメソッドを抽出
                for (const line of pluginLines) {
                    const subMatch = line.match(/^\s*sub\s+(\w+)\s*\{?/);
                    if (subMatch) {
                        const methodName = subMatch[1];
                        // 特殊メソッドを除外
                        if (!['new', 'DESTROY', 'AUTOLOAD', 'BEGIN', 'END', 'CHECK', 'INIT', 'UNITCHECK'].includes(methodName)) {
                            methods.push(methodName);
                        }
                    }
                }
            } catch (error) {
                // プラグインファイルが読めない場合はスキップ
            }
        }

        // 親クラスのプラグインメソッドも取得
        const parentClasses = [];
        for (const line of lines) {
            let m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?['"]([^'"]+)['"]/);
            if (m) { parentClasses.push(m[1]); continue; }

            m = line.match(/use\s+parent\s+(?:-norequire\s*,?\s*)?qw\(([^)]+)\)/);
            if (m) { parentClasses.push(...m[1].trim().split(/\s+/)); continue; }

            m = line.match(/use\s+base\s+['"]([^'"]+)['"]/);
            if (m) { parentClasses.push(m[1]); continue; }

            m = line.match(/use\s+base\s+qw\(([^)]+)\)/);
            if (m) { parentClasses.push(...m[1].trim().split(/\s+/)); continue; }
        }

        for (const parentClass of parentClasses) {
            const parentMethods = extractPluginMethods(parentClass, visited);
            methods.push(...parentMethods);
        }

    } catch (error) {
        console.error(`Error extracting plugin methods from ${className}:`, error);
    }

    // 重複を排除
    return [...new Set(methods)];
}

/**
 * メソッド定義の後にある ret 文から返り値型を抽出する
 * 単純形式: ret VALUE, 'Type'
 * HashRef形式: ret VALUE, { isa => 'Type', ... }
 * @param {string[]} lines - ファイルの行配列
 * @param {number} methodStartLine - sub 定義の行番号
 * @returns {{ type: string, optional: boolean, attributes: string[] } | null}
 */
function parseMethodReturnType(lines, methodStartLine) {
    // 単純形式: ret 'Type', VALUE または ret 'Type' => VALUE
    const simplePattern = /\bret\s+['"]([^'"]+)['"]\s*(?:,|=>)/;
    // HashRef形式の開始: ret { isa => 'Type', ... }, VALUE
    const hashRefStartPattern = /\bret\s+\{/;

    for (let i = methodStartLine; i < Math.min(methodStartLine + 100, lines.length); i++) {
        const line = lines[i];

        // 次の sub 定義に到達したら終了
        if (i > methodStartLine && /^\s*sub\s+\w+/.test(line)) {
            break;
        }

        // HashRef形式を先にチェック（ { isa => 'Type', ... } ）
        if (hashRefStartPattern.test(line)) {
            // ブレース内のテキストを収集
            let braceDepth = 0;
            let hashText = '';
            let foundStart = false;
            for (let j = i; j < Math.min(i + 10, lines.length); j++) {
                for (const char of lines[j]) {
                    if (char === '{') { braceDepth++; foundStart = true; }
                    else if (char === '}') { braceDepth--; }
                }
                hashText += lines[j] + '\n';
                if (foundStart && braceDepth <= 0) break;
            }

            const isaMatch = hashText.match(/isa\s*=>\s*['"]([^'"]+)['"]/);
            if (isaMatch) {
                const result = { type: isaMatch[1], optional: false, attributes: [] };

                const doesMatch = hashText.match(/does\s*=>\s*['"]([^'"]+)['"]/);
                if (doesMatch) { result.type = doesMatch[1]; result.attributes.push('does'); }

                const optionalMatch = hashText.match(/optional\s*=>\s*(\d+|['"]?\w+['"]?)/);
                if (optionalMatch) {
                    const optValue = optionalMatch[1].replace(/['"]/g, '');
                    result.optional = optValue === '1' || optValue === 'true';
                }

                const defaultMatch = hashText.match(/default\s*=>\s*([^,}]+)/);
                if (defaultMatch) {
                    result.attributes.push(`default: ${defaultMatch[1].trim()}`);
                    result.optional = true;
                }

                return result;
            }
        }

        // 単純形式チェック
        const simpleMatch = line.match(simplePattern);
        if (simpleMatch) {
            const rawType = simpleMatch[1];
            const isOptional = rawType.endsWith('?');
            return {
                type: isOptional ? rawType.slice(0, -1) : rawType,
                optional: isOptional,
                attributes: [],
            };
        }
    }
    return null;
}

/**
 * App::Constant.pm をパースして定数名・値・行番号を取得する
 * @returns {Map<string, { value: string, line: number }>}
 */
function parseAppConstants(appPrefix = 'App') {
    const filePath = resolveClassFilePath(`${appPrefix}::Constant`);
    if (!filePath) return new Map();

    try {
        const content = fs.readFileSync(filePath, 'utf8');
        const lines = content.split('\n');
        const constants = new Map();
        const keyPattern = /^\s+([A-Z][A-Z0-9_]*)\s*=>\s*(.+)/;

        for (let i = 0; i < lines.length; i++) {
            const match = lines[i].match(keyPattern);
            if (match) {
                let value = match[2].replace(/,\s*$/, '').trim();
                // ハッシュリファレンスの場合は '{...}' と表示
                if (value === '{') {
                    value = '{...}';
                }
                // クォートを除去
                value = value.replace(/^['"]|['"]$/g, '');
                constants.set(match[1], { value, line: i });
            }
        }

        return constants;
    } catch (error) {
        console.error(`Error parsing ${appPrefix}::Constant:`, error);
        return new Map();
    }
}

/**
 * Controller Base クラスの Error プラグイン定義をパースする
 * ApiBase → WebBase → CliBase の順で返す（優先度順）
 * @returns {Array<{ name: string, code: string, message: string, line: number, filePath: string, source: string }>}
 */
function parseErrorPluginDefinitions(appPrefix = 'App') {
    const baseClasses = [
        { className: `${appPrefix}::Controller::ApiBase`, source: 'ApiBase' },
        { className: `${appPrefix}::Controller::WebBase`, source: 'WebBase' },
        { className: `${appPrefix}::Controller::CliBase`, source: 'CliBase' },
    ];

    const results = [];
    const errorPattern = /^\s+([A-Z][A-Z0-9_]+)\s*=>\s*sub\s*\{.*?throw\((\d+),\s*(?:sprintf\()?\s*['"]([^'"]*)['"]/;

    for (const { className, source } of baseClasses) {
        const filePath = resolveClassFilePath(className);
        if (!filePath) continue;

        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n');
            let inErrorBlock = false;
            let braceDepth = 0;

            for (let i = 0; i < lines.length; i++) {
                const line = lines[i];

                // 'Error' => { の開始を検出
                if (!inErrorBlock && /['"]Error['"]\s*=>\s*\{/.test(line)) {
                    inErrorBlock = true;
                    braceDepth = 1;
                    continue;
                }

                if (inErrorBlock) {
                    const match = line.match(errorPattern);
                    if (match) {
                        results.push({
                            name: match[1],
                            code: match[2],
                            message: match[3],
                            line: i,
                            filePath,
                            source,
                        });
                    }

                    // ブレース深度の追跡
                    for (const char of line) {
                        if (char === '{') braceDepth++;
                        else if (char === '}') braceDepth--;
                    }
                    if (braceDepth <= 0) {
                        inErrorBlock = false;
                    }
                }
            }
        } catch (error) {
            console.error(`Error parsing error definitions in ${className}:`, error);
        }
    }

    return results;
}

module.exports = {
    getWorkspaceConfig,
    resolveClassFilePath,
    resolveModelFilePath,
    resolveDslClassFilePath,
    extractMethodsFromClass,
    findSubDefinition,
    extractArgsBlock,
    parseMethodArgs,
    extractLoadedPlugins,
    extractPluginMethods,
    findPluginMethodDefinition,
    resolvePluginMethod,
    parseAppConstants,
    parseErrorPluginDefinitions,
    parseMethodReturnType,
    findAccessorType,
    findAccessorTypeFromContent,
};
