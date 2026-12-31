const { location } = require('../core/results');
const fs = require('fs');
const { getWorkspaceConfig, resolveClassFilePath, resolveDslClassFilePath, findSubDefinition, parseMethodArgs, resolvePluginMethod, parseAppConstants, parseErrorPluginDefinitions } = require('../utils');
const { DWARF_DSL_KEYWORDS, buildDslClassFunctionMap, resolveReturnTypeWithPrefix } = require('../constants');
const ctagsManager = require('../ctagsManager');
const xslate = require('../xslate');

// DSL キーワード名のセット (redirect, session, db, etc.)
const DSL_KEYWORD_NAMES = new Set(DWARF_DSL_KEYWORDS.map(kw => kw.name));


/**
 * Definition Provider - model() / repository() / self-> からの定義ジャンプ
 */
class DwarfModelDefinitionProvider {
    getAppPrefix() {
        const ctx = getWorkspaceConfig();
        return ctx ? ctx.appPrefix : 'App';
    }

    resolveTemplatePath(position, line) {
        const name = xslate.findStringLiteralAt(line, position.character);
        if (!name) return null;
        const files = xslate.findTemplatesByName(name);
        if (files.length === 0) return null;
        return files.length === 1 ? location(files[0], 0, 0) : files.map(file => location(file, 0, 0));
    }

    getDslClassFunctionMap() {
        return buildDslClassFunctionMap(this.getAppPrefix());
    }

    provideDefinition(document, position) {
        const line = document.lineAt(position.line).text;
        const classMap = this.getDslClassFunctionMap();
        const dslFuncNames = Object.keys(classMap).join('|');

        const templateDef = this.resolveTemplatePath(position, line);
        if (templateDef) return templateDef;

        // 変数定義ジャンプ: $var, @arr, %hash (最優先)
        const varDef = this.resolveVariableDefinition(document, position, line);
        if (varDef) return varDef;

        // メソッド呼び出し: model('Auth')->check, repository('Order')->find
        const methodDef = this.resolveDslMethodCall(document, position, line, classMap, dslFuncNames);
        if (methodDef) return methodDef;

        // DSL キーワード経由のメソッド呼び出し: db->find_or_create, session->param など
        const dslKeywordMethodDef = this.resolveDslKeywordMethodCall(document, position, line);
        if (dslKeywordMethodDef) return dslKeywordMethodDef;

        // self->method
        const selfDef = this.resolveSelfMethodCall(document, position, line);
        if (selfDef) return selfDef;

        // model('Auth') / repository('Order') 自体
        const dslPattern = new RegExp(`\\b(?:${dslFuncNames})\\s*\\(\\s*(['"])([^'"]+)\\1\\s*\\)`, 'g');
        let match;
        while ((match = dslPattern.exec(line)) !== null) {
            const matchStart = match.index;
            const matchEnd = matchStart + match[0].length;
            if (position.character >= matchStart && position.character <= matchEnd) {
                const funcName = match[0].match(new RegExp(`^(${dslFuncNames})`))[1];
                const prefix = classMap[funcName];
                return this.resolveDslDefinition(prefix, match[2]);
            }
        }

        // DSL キーワード自体の定義ジャンプ (redirect, session, db など)
        // デリゲートパターン shift->c->redirect(@_) の場合は実際の定義元まで辿る
        const wordRange = document.getWordRangeAtPosition(position);
        if (wordRange) {
            const word = document.getText(wordRange);
            if (DSL_KEYWORD_NAMES.has(word)) {
                const resolved = this.resolveDslKeywordDefinition(word);
                if (resolved) return resolved;
            }

            // Validator Constraint ルールの定義ジャンプ (DEFAULT, UINT, CHOICE など)
            // validate() 内の大文字キーワードを rule/filter/alias 定義にジャンプ
            if (/^[A-Z][A-Z0-9_]*$/.test(word)) {
                const resolved = this.resolveValidatorConstraint(word);
                if (resolved) return resolved;

                // App::Constant 定数の定義ジャンプ (ORDER_STATUS_MAKING など)
                const constantDef = this.resolveAppConstant(word);
                if (constantDef) return constantDef;
            }
        }

        // ctags フォールバック
        const ctagsDef = this.resolveCtagsDefinition(document, position);
        if (ctagsDef) return ctagsDef;

        return null;
    }

    /**
     * ctags を使って定義を解決する (フォールバック)
     * 単語単体 + :: を含む完全修飾名の両方で検索する
     */
    /**
     * 変数の定義元 (my/our/local 宣言) にジャンプする
     * $var, @arr, %hash に対応。$hash{key} → %hash, $arr[0] → @array も検索
     */
    resolveVariableDefinition(document, position, line) {
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange) return null;

        const varName = document.getText(wordRange);
        const startCol = wordRange.start.character;

        // 直前の文字が sigil ($, @, %) でなければ変数ではない
        if (startCol === 0) return null;
        const sigil = line.charAt(startCol - 1);
        if (sigil !== '$' && sigil !== '@' && sigil !== '%') return null;

        // 検索対象の sigil+name パターンを構築
        // $hash{key} → %hash / $hash も探す, $arr[0] → @arr / $arr も探す
        const searchSigils = new Set([sigil]);
        if (sigil === '$') {
            // $name{...} → %name, $name[...] → @name の可能性
            const afterWord = line.substring(wordRange.end.character);
            if (/^\s*\{/.test(afterWord)) {
                searchSigils.add('%');
            } else if (/^\s*\[/.test(afterWord)) {
                searchSigils.add('@');
            }
        }

        const escapedName = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

        // カーソル行より上を逆方向にスキャン（最も近い宣言を見つける）
        for (let i = position.line - 1; i >= 0; i--) {
            const scanLine = document.lineAt(i).text;

            // my/our/local 宣言を検索
            if (!/\b(?:my|our|local)\b/.test(scanLine)) continue;

            for (const s of searchSigils) {
                const es = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

                // パターン1: my $var / my @arr / my %hash (単独宣言)
                const singlePattern = new RegExp(`\\b(?:my|our|local)\\s+${es}${escapedName}\\b`);
                const singleMatch = scanLine.match(singlePattern);
                if (singleMatch) {
                    const col = scanLine.indexOf(s + varName, singleMatch.index);
                    return location(document.uri.fsPath, i, col >= 0 ? col : 0);
                }

                // パターン2: my ($var, $other) / my (%hash, @arr) (リスト宣言)
                const listPattern = new RegExp(`\\b(?:my|our|local)\\s*\\(`);
                if (listPattern.test(scanLine)) {
                    const varInList = new RegExp(`${es}${escapedName}\\b`);
                    const varMatch = scanLine.match(varInList);
                    if (varMatch) {
                        return location(document.uri.fsPath, i, varMatch.index);
                    }
                }
            }
        }

        return null;
    }

    resolveCtagsDefinition(document, position) {
        if (!ctagsManager.isEnabled()) return null;

        const line = document.lineAt(position.line).text;

        // :: を含む完全修飾名を取得 (例: LWP::UserAgent, Dwarf::Util::Xslate::format_yen)
        const qualifiedRange = document.getWordRangeAtPosition(position, /[\w:]+/);
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange && !qualifiedRange) return null;

        const candidates = [];

        // 1. :: を含む完全修飾名で検索 (例: LWP::UserAgent, Dwarf::Util::Xslate)
        if (qualifiedRange) {
            const qualified = document.getText(qualifiedRange);
            if (qualified.includes('::')) {
                candidates.push(qualified);
                // Package::Name::func → Package::Name でも検索
                const lastSep = qualified.lastIndexOf('::');
                if (lastSep > 0) {
                    candidates.push(qualified.substring(0, lastSep));
                }
            }
        }

        // 2. 単語単体で検索 (例: format_yen, new)
        if (wordRange) {
            candidates.push(document.getText(wordRange));
        }

        for (const candidate of candidates) {
            const entries = ctagsManager.findDefinition(candidate);
            if (entries.length > 0) {
                return entries.map(entry =>
                    location(entry.file, entry.line, 0)
                );
            }
        }

        // use Module qw/func/ でインポートされた関数 → Module のパッケージにフォールバック
        if (wordRange) {
            const word = document.getText(wordRange);
            const sourceModule = this.findImportSource(document, word);
            if (sourceModule) {
                const moduleEntries = ctagsManager.findDefinition(sourceModule);
                if (moduleEntries.length > 0) {
                    return moduleEntries.map(entry =>
                        location(entry.file, entry.line, 0)
                    );
                }
            }
        }

        return null;
    }

    /**
     * ドキュメント内の use 文から関数のインポート元モジュールを検索する
     * @param {TextDocument} document
     * @param {string} funcName - 関数名 (例: encode_base64)
     * @returns {string | null} モジュール名 (例: MIME::Base64)
     */
    findImportSource(document, funcName) {
        const text = document.getText();
        const lines = text.split('\n');

        for (const line of lines) {
            // use Module qw/func1 func2/; or use Module qw(func1 func2);
            let m = line.match(/use\s+((?:[A-Za-z]\w*::)*[A-Za-z]\w*)\s+qw[\/(]\s*([^\/\)]+)[\/)]/);
            if (m) {
                const funcs = m[2].trim().split(/\s+/);
                if (funcs.includes(funcName)) return m[1];
                continue;
            }

            // use Module 'func';
            m = line.match(/use\s+((?:[A-Za-z]\w*::)*[A-Za-z]\w*)\s+['"](\w+)['"]/);
            if (m && m[2] === funcName) return m[1];

            // use Module ('func1', 'func2');
            m = line.match(/use\s+((?:[A-Za-z]\w*::)*[A-Za-z]\w*)\s+\(([^)]+)\)/);
            if (m) {
                const funcList = m[2].match(/['"](\w+)['"]/g);
                if (funcList) {
                    for (const f of funcList) {
                        if (f.replace(/['"]/g, '') === funcName) return m[1];
                    }
                }
            }
        }
        return null;
    }

    resolveDslMethodCall(document, position, line, classMap, dslFuncNames) {
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange) return null;

        const methodName = document.getText(wordRange);
        const textBeforeWord = line.substring(0, wordRange.start.character);
        const pattern = new RegExp(`\\b(?:${dslFuncNames})\\s*\\(\\s*(['"])([^'"]+)\\1\\s*\\)\\s*->\\s*\\w*$`);

        let match = textBeforeWord.match(pattern);
        if (!match && position.line > 0) {
            const prevLine = document.lineAt(position.line - 1).text;
            match = (prevLine + '\n' + textBeforeWord).match(pattern);
        }

        if (match) {
            const funcName = match[0].match(new RegExp(`\\b(${dslFuncNames})`))[1];
            const prefix = classMap[funcName];
            return this.resolveDslMethodDefinition(prefix, match[2], methodName);
        }
        return null;
    }

    /**
     * DSL キーワード経由のメソッド呼び出しを解決する
     * 例: db->find_or_create, session->param, req->method など
     */
    resolveDslKeywordMethodCall(document, position, line) {
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange) return null;

        const methodName = document.getText(wordRange);
        const textBeforeWord = line.substring(0, wordRange.start.character);

        // DSL キーワード名のパターン (db, session, req, etc.)
        const dslKeywordNames = Array.from(DSL_KEYWORD_NAMES).join('|');
        const pattern = new RegExp(`\\b(${dslKeywordNames})\\s*->\\s*\\w*$`);

        let match = textBeforeWord.match(pattern);
        if (!match && position.line > 0) {
            const prevLine = document.lineAt(position.line - 1).text;
            match = (prevLine + '\n' + textBeforeWord).match(pattern);
        }

        if (match) {
            const dslKeyword = match[1];
            const returnType = resolveReturnTypeWithPrefix(this.getAppPrefix(), dslKeyword);

            if (!returnType || returnType === '__SELF__') return null;

            // まず通常のクラス内でメソッドを検索
            const classFilePath = resolveClassFilePath(returnType);
            if (classFilePath) {
                try {
                    const content = require('fs').readFileSync(classFilePath, 'utf8');
                    const lines = content.split('\n');
                    const found = findSubDefinition(lines, methodName);
                    if (found) {
                        return location(classFilePath, found.line, found.column);
                    }

                    // メソッドが見つからなければ親クラスを辿って検索
                    const inherited = this.resolveInheritedMethodCall(lines, methodName);
                    if (inherited) return inherited;
                } catch (error) {
                    console.error('Error reading class file:', error);
                }
            }

            // 見つからなければプラグインメソッドを検索
            const pluginResult = resolvePluginMethod(returnType, methodName);
            if (pluginResult) {
                return location(pluginResult.filePath, pluginResult.line, pluginResult.column);
            }

            // Dwarf::Error の場合、Controller Base の Error プラグイン定義を検索
            if (returnType === 'Dwarf::Error') {
                const errorDefs = parseErrorPluginDefinitions(this.getAppPrefix()).filter(d => d.name === methodName);
                if (errorDefs.length > 0) {
                    return errorDefs.map(d => location(d.filePath, d.line, 0));
                }
            }
        }

        return null;
    }

    resolveSelfMethodCall(document, position, line) {
        const wordRange = document.getWordRangeAtPosition(position);
        if (!wordRange) return null;

        const methodName = document.getText(wordRange);
        const textBeforeWord = line.substring(0, wordRange.start.character);
        const selfPattern = /\bself\s*->\s*\w*$/;

        let match = textBeforeWord.match(selfPattern);
        if (!match && position.line > 0) {
            const prevLine = document.lineAt(position.line - 1).text;
            match = (prevLine + '\n' + textBeforeWord).match(selfPattern);
        }

        if (match) {
            const content = document.getText();
            const lines = content.split('\n');

            // まず現在のファイル内を検索
            const found = findSubDefinition(lines, methodName);
            if (found) {
                return location(document.uri.fsPath, found.line, found.column);
            }

            // 見つからなければ親クラスを辿って検索
            return this.resolveInheritedMethodCall(lines, methodName);
        }
        return null;
    }

    resolveInheritedMethodCall(lines, methodName, visited = new Set()) {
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

        for (const parentClass of parentClasses) {
            if (visited.has(parentClass)) continue;
            visited.add(parentClass);

            const filePath = resolveClassFilePath(parentClass);
            if (!filePath) continue;

            try {
                const content = fs.readFileSync(filePath, 'utf8');
                const parentLines = content.split('\n');
                const found = findSubDefinition(parentLines, methodName);
                if (found) {
                    return location(filePath, found.line, found.column);
                }
                // さらに親を辿る
                const inherited = this.resolveInheritedMethodCall(parentLines, methodName, visited);
                if (inherited) return inherited;
            } catch (error) {
                console.error(`Error reading parent class ${parentClass}:`, error);
            }
        }
        return null;
    }

    /**
     * DSL キーワードの定義元を解決する
     * shift->c->redirect(@_) のようなデリゲートパターンは実際の定義元まで辿る
     */
    resolveDslKeywordDefinition(keyword) {
        const dslFilePath = resolveClassFilePath('Dwarf::Module::DSL');
        if (!dslFilePath) return null;

        try {
            const content = fs.readFileSync(dslFilePath, 'utf8');
            const dslLines = content.split('\n');
            const found = findSubDefinition(dslLines, keyword);
            if (!found) return null;

            const line = dslLines[found.line];

            // デリゲートパターン: shift->KEYWORD->METHOD(@_)
            const delegateMatch = line.match(/shift->(\w+)->(\w+)\s*\(/);
            if (delegateMatch) {
                const intermediateKeyword = delegateMatch[1];
                const targetMethod = delegateMatch[2];

                // DSL_RETURN_TYPE_MAP から中間キーワードの型を解決
                const targetClass = resolveReturnTypeWithPrefix(this.getAppPrefix(), intermediateKeyword);
                if (targetClass && targetClass !== '__SELF__') {
                    const targetFilePath = resolveClassFilePath(targetClass);
                    if (targetFilePath) {
                        const targetContent = fs.readFileSync(targetFilePath, 'utf8');
                        const targetLines = targetContent.split('\n');
                        const targetFound = findSubDefinition(targetLines, targetMethod);
                        if (targetFound) {
                            return location(targetFilePath, targetFound.line, targetFound.column);
                        }
                        // 親クラスも辿る
                        const inherited = this.resolveInheritedMethodCall(targetLines, targetMethod);
                        if (inherited) return inherited;
                    }
                }
            }

            // デリゲートでない場合は DSL.pm の定義自体にジャンプ
            return location(dslFilePath, found.line, found.column);
        } catch (error) {
            console.error('Error resolving DSL keyword definition:', error);
        }
        return null;
    }

    /**
     * Validator Constraint の定義元を解決する
     * rule UINT => sub { ... } / filter DEFAULT => sub { ... } / alias NOT_NULL => 'REQUIRED'
     */
    resolveValidatorConstraint(keyword) {
        const appPrefix = this.getAppPrefix();
        const constraintFiles = [
            `${appPrefix}::Validator::Constraint::Default`,
            'Dwarf::Validator::Constraint::Default',
        ];

        const pattern = new RegExp(`^\\s*(?:rule|filter|alias)\\s+${keyword}\\b`);

        for (const className of constraintFiles) {
            const filePath = resolveClassFilePath(className);
            if (!filePath) continue;

            try {
                const content = fs.readFileSync(filePath, 'utf8');
                const lines = content.split('\n');
                for (let i = 0; i < lines.length; i++) {
                    if (pattern.test(lines[i])) {
                        const col = lines[i].indexOf(keyword);
                        return location(filePath, i, col >= 0 ? col : 0);
                    }
                }
            } catch (error) {
                console.error(`Error reading constraint file ${className}:`, error);
            }
        }
        return null;
    }

    /**
     * App::Constant 定数の定義元を解決する
     */
    resolveAppConstant(keyword) {
        const appPrefix = this.getAppPrefix();
        const constants = parseAppConstants(appPrefix);
        const entry = constants.get(keyword);
        if (!entry) return null;

        const filePath = resolveClassFilePath(`${appPrefix}::Constant`);
        if (!filePath) return null;

        return location(filePath, entry.line, 0);
    }

    resolveDslMethodDefinition(prefix, className, methodName) {
        const filePath = resolveDslClassFilePath(prefix, className);
        if (!filePath) return null;

        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n');
            const found = findSubDefinition(lines, methodName);
            if (found) {
                return location(filePath, found.line, found.column);
            }

            // メソッドが見つからなければ親クラスを辿って検索
            const inherited = this.resolveInheritedMethodCall(lines, methodName);
            if (inherited) return inherited;
        } catch (error) {
            console.error('Error reading file for method definition:', error);
        }
        return null;
    }

    resolveDslDefinition(prefix, className) {
        const filePath = resolveDslClassFilePath(prefix, className);
        if (!filePath) return null;

        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n');
            for (let i = 0; i < lines.length; i++) {
                if (lines[i].includes('package ')) {
                    return location(filePath, i, 0);
                }
            }
        } catch (error) {
            console.error('Error reading file:', error);
        }
        return location(filePath, 0, 0);
    }

    /**
     * メソッドの引数定義を解析 (HoverProvider から利用)
     */
    parseMethodParametersWithPrefix(prefix, className, methodName) {
        const filePath = resolveDslClassFilePath(prefix, className);
        if (!filePath) return null;

        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n');
            const found = findSubDefinition(lines, methodName);
            if (!found) return null;
            return parseMethodArgs(lines, found.line);
        } catch (error) {
            console.error('Error parsing method parameters:', error);
        }
        return null;
    }
}

module.exports = DwarfModelDefinitionProvider;
