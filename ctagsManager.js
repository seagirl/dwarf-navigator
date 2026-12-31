const workspace = require('./core/workspace');
const path = require('path');
const fs = require('fs');
const { exec, execSync } = require('child_process');

/**
 * ctags のタグエントリ
 * @typedef {{ symbol: string, file: string, pattern: string, kind: string, line: number }} TagEntry
 */

/** @type {Map<string, TagEntry[]>} */
let tagCache = new Map();

/** @type {string[]} すべてのシンボル名（補完用） */
let allSymbols = [];

let isGenerating = false;

/** @type {string[] | null} @INC パスのキャッシュ */
let perlIncCache = null;

/**
 * perl -e 'print join("\n", @INC)' で @INC パスを取得しキャッシュする
 * @returns {string[]}
 */
function getPerlIncPaths() {
    if (perlIncCache !== null) return perlIncCache;

    try {
        const output = execSync("perl -e 'print join(\"\\n\", @INC)'", {
            encoding: 'utf8',
            timeout: 5000,
        });
        perlIncCache = output.split('\n').filter(p => p && p !== '.' && fs.existsSync(p));
    } catch (error) {
        console.error('Failed to detect @INC:', error.message);
        perlIncCache = [];
    }
    return perlIncCache;
}

/**
 * ctags 設定を取得する
 */
function getCtagsConfig() {
    return {
        enabled: workspace.getSetting('ctags.enabled', true),
        path: workspace.getSetting('ctags.path', 'ctags'),
        tagFile: workspace.getSetting('ctags.tagFile', '.vstags'),
        autoGenerate: workspace.getSetting('ctags.autoGenerate', true),
        completion: workspace.getSetting('ctags.completion', true),
        extraArgs: workspace.getSetting('ctags.extraArgs', ''),
    };
}

/**
 * ワークスペースルートを取得
 */
function getWorkspaceRoot() {
    return workspace.getRootPath();
}

/**
 * タグファイルの絶対パスを取得
 */
function getTagFilePath() {
    const root = getWorkspaceRoot();
    if (!root) return null;
    const config = getCtagsConfig();
    return path.join(root, config.tagFile);
}

/**
 * ctags を実行してタグファイルを生成する
 * @param {boolean} append - true の場合は追記モード (ctags -a)
 * @param {string} [targetFile] - 追記モード時の対象ファイル
 * @returns {Promise<void>}
 */
function generateTags(append = false, targetFile = null) {
    return new Promise((resolve) => {
        const config = getCtagsConfig();
        if (!config.enabled || !config.autoGenerate) {
            resolve();
            return;
        }

        const root = getWorkspaceRoot();
        if (!root) { resolve(); return; }

        const libBasePath = path.join(root, workspace.getSetting('libBasePath', 'app/lib'));
        if (!fs.existsSync(libBasePath)) { resolve(); return; }

        if (isGenerating) { resolve(); return; }
        isGenerating = true;

        const tagFilePath = getTagFilePath();
        const libPath = path.join(root, 'app/lib');
        const localLibPath = path.join(root, 'app/local/lib/perl5');

        const ctagsPath = config.path;
        const extraArgs = config.extraArgs ? ` ${config.extraArgs}` : '';

        let cmd;
        if (append && targetFile) {
            // インクリメンタル更新: 既存タグから対象ファイルのエントリを削除してから追記
            removeFileEntries(tagFilePath, root, targetFile);
            cmd = `${ctagsPath} --languages=Perl --fields=+nK -a -f "${tagFilePath}"${extraArgs} "${targetFile}"`;
        } else {
            // フル生成
            const targets = [];
            if (fs.existsSync(libPath)) targets.push(`"${libPath}"`);
            if (fs.existsSync(localLibPath)) targets.push(`"${localLibPath}"`);

            // @INC パスも追加
            const incPaths = getPerlIncPaths();
            for (const incPath of incPaths) {
                targets.push(`"${incPath}"`);
            }

            if (targets.length === 0) { isGenerating = false; resolve(); return; }

            cmd = `${ctagsPath} --languages=Perl --fields=+nK -R -f "${tagFilePath}"${extraArgs} ${targets.join(' ')}`;
        }

        exec(cmd, { cwd: root, timeout: 30000 }, (error) => {
            isGenerating = false;
            if (error) {
                console.error('ctags generation failed:', error.message);
            } else {
                loadTags();
            }
            resolve();
        });
    });
}

/**
 * タグファイルから対象ファイルのエントリを取り除く (追記前の重複防止)
 */
function removeFileEntries(tagFilePath, root, targetFile) {
    if (!fs.existsSync(tagFilePath)) return;
    const target = path.resolve(root, targetFile);
    const lines = fs.readFileSync(tagFilePath, 'utf8').split('\n');
    const kept = lines.filter(line => {
        if (line.length === 0 || line.startsWith('!')) return true;
        const file = line.split('\t')[1];
        return !file || path.resolve(root, file) !== target;
    });
    let content = kept.join('\n');
    if (content.length > 0 && !content.endsWith('\n')) content += '\n';
    fs.writeFileSync(tagFilePath, content);
}

/**
 * タグファイルをパースしてメモリにキャッシュする
 */
function loadTags() {
    const tagFilePath = getTagFilePath();
    if (!tagFilePath || !fs.existsSync(tagFilePath)) return;

    const root = getWorkspaceRoot();
    if (!root) return;

    try {
        const content = fs.readFileSync(tagFilePath, 'utf8');
        const lines = content.split('\n');
        const newCache = new Map();
        const symbols = [];
        const seen = new Set();

        for (const line of lines) {
            // コメント行・空行をスキップ
            if (line.startsWith('!') || line.length === 0) continue;

            const entry = parseTagLine(line, root);
            if (!entry) continue;

            const key = `${entry.symbol}\t${entry.file}\t${entry.line}`;
            if (seen.has(key)) continue;
            seen.add(key);

            if (!newCache.has(entry.symbol)) {
                newCache.set(entry.symbol, []);
                symbols.push(entry.symbol);
            }
            newCache.get(entry.symbol).push(entry);
        }

        tagCache = newCache;
        allSymbols = symbols;
    } catch (error) {
        console.error('Failed to load tags:', error.message);
    }
}

/**
 * ctags の1行をパースする
 * 形式: symbol\tfile\t/^pattern$/;"\tkind\tline:N
 * @param {string} line
 * @param {string} root - ワークスペースルート
 * @returns {TagEntry | null}
 */
function parseTagLine(line, root) {
    const parts = line.split('\t');
    if (parts.length < 3) return null;

    const symbol = parts[0];
    const rawFile = parts[1];
    const file = path.isAbsolute(rawFile) ? rawFile : path.join(root, rawFile);

    // pattern (3番目のフィールド) は /^...$/;" で終わる
    let kind = '';
    let lineNum = 0;

    for (let i = 3; i < parts.length; i++) {
        const field = parts[i];
        if (field.startsWith('line:')) {
            lineNum = parseInt(field.substring(5), 10) - 1; // 0-indexed
        } else if (!field.includes(':') && !field.startsWith('/')) {
            kind = field;
        }
    }

    return { symbol, file, pattern: parts[2], kind, line: lineNum };
}

/**
 * シンボル名で定義を検索する
 * @param {string} symbol
 * @returns {TagEntry[]}
 */
function findDefinition(symbol) {
    return tagCache.get(symbol) || [];
}

/**
 * プレフィックスに一致するシンボル一覧を取得する (補完用)
 * @param {string} prefix
 * @param {number} limit
 * @returns {TagEntry[]}
 */
function findSymbolsByPrefix(prefix, limit = 50) {
    const results = [];
    const lowerPrefix = prefix.toLowerCase();

    for (const symbol of allSymbols) {
        if (symbol.toLowerCase().startsWith(lowerPrefix)) {
            const entries = tagCache.get(symbol);
            if (entries && entries.length > 0) {
                results.push(entries[0]);
            }
            if (results.length >= limit) break;
        }
    }
    return results;
}

/**
 * ctags が有効かどうか
 */
function isEnabled() {
    return getCtagsConfig().enabled;
}

/**
 * ctags 補完が有効かどうか
 */
function isCompletionEnabled() {
    const config = getCtagsConfig();
    return config.enabled && config.completion;
}

/**
 * 既存のタグファイルがあればロードする (activate 時用)
 */
function initFromExistingTags() {
    const tagFilePath = getTagFilePath();
    if (tagFilePath && fs.existsSync(tagFilePath)) {
        loadTags();
    }
}

module.exports = {
    generateTags,
    loadTags,
    findDefinition,
    findSymbolsByPrefix,
    isEnabled,
    isCompletionEnabled,
    initFromExistingTags,
    getTagFilePath,
};
