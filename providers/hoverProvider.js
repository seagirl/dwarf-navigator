const { MarkdownBuilder, hover } = require('../core/results');
const workspace = require('../core/workspace');
const fs = require('fs');
const { getWorkspaceConfig, parseMethodArgs, findSubDefinition, resolveClassFilePath, resolvePluginMethod, parseAppConstants, parseErrorPluginDefinitions, parseMethodReturnType, findAccessorType, findAccessorTypeFromContent } = require('../utils');
const { DWARF_DSL_KEYWORDS, buildDslClassFunctionMap, resolveReturnTypeWithPrefix } = require('../constants');
const DwarfModelDefinitionProvider = require('./definitionProvider');
const ctagsManager = require('../ctagsManager');

// DSL キーワード名のセット
const DSL_KEYWORD_NAMES = new Set(DWARF_DSL_KEYWORDS.map(kw => kw.name));

/**
 * Hover Provider - マウスホバーで型情報と引数を表示
 */
class DwarfModelHoverProvider {
    constructor() {
        this.definitionProvider = new DwarfModelDefinitionProvider();
    }

    getAppPrefix() {
        const ctx = getWorkspaceConfig();
        return ctx ? ctx.appPrefix : 'App';
    }

    provideHover(document, position) {
        const line = document.lineAt(position.line).text;
        const wordRange = document.getWordRangeAtPosition(position);
        const appPrefix = this.getAppPrefix();
        const classMap = buildDslClassFunctionMap(appPrefix);
        const dslFuncNames = Object.keys(classMap).join('|');

        if (wordRange) {
            const methodName = document.getText(wordRange);
            const textBeforeWord = line.substring(0, wordRange.start.character);

            // model('...')->methodName / repository('...')->methodName etc.
            const dslMethodPattern = new RegExp(`\\b(${dslFuncNames})\\s*\\(\\s*(['"])([^'"]+)\\2\\s*\\)\\s*->\\s*\\w*$`);
            const methodMatch = textBeforeWord.match(dslMethodPattern);

            if (methodMatch) {
                const funcName = methodMatch[1];
                const prefix = classMap[funcName];
                const className = methodMatch[3];
                const fullPackage = `${prefix}${className}`;
                const accessorType = findAccessorType(fullPackage, methodName);
                if (accessorType) {
                    return this.buildAccessorHover(fullPackage, methodName, accessorType);
                }
                const params = this.definitionProvider.parseMethodParametersWithPrefix(prefix, className, methodName);
                const retType = this.resolveReturnType(fullPackage, methodName);
                return this.buildMethodHover(fullPackage, methodName, params, '', retType);
            }

            // DSL キーワード経由のメソッド: db->find_or_create, session->param など
            const dslKeywordNames = Array.from(DSL_KEYWORD_NAMES).join('|');
            const dslKeywordMethodPattern = new RegExp(`\\b(${dslKeywordNames})\\s*->\\s*\\w*$`);
            const dslKeywordMethodMatch = textBeforeWord.match(dslKeywordMethodPattern);

            if (dslKeywordMethodMatch) {
                const dslKeyword = dslKeywordMethodMatch[1];
                const returnType = resolveReturnTypeWithPrefix(appPrefix, dslKeyword);

                if (returnType && returnType !== '__SELF__') {
                    // Dwarf::Error の場合、Error プラグイン定義を検索
                    if (returnType === 'Dwarf::Error') {
                        const errorDefs = parseErrorPluginDefinitions(appPrefix).filter(d => d.name === methodName);
                        if (errorDefs.length > 0) {
                            const first = errorDefs[0];
                            const sources = errorDefs.map(d => d.source).join(', ');
                            const markdown = new MarkdownBuilder();
                            markdown.appendCodeblock(`e->${methodName}  [${first.code}]`, 'perl');
                            if (first.message) {
                                markdown.appendMarkdown(`\n\n"${first.message}"\n`);
                            }
                            markdown.appendMarkdown(`\n\nDefined in: **${sources}**`);
                            return hover(markdown);
                        }
                        // Dwarf::Error 自体に定義されたメソッド (throw, flush 等) のみ表示
                        const params = this.parsePluginMethodParameters(returnType, methodName);
                        if (params) {
                            return this.buildMethodHover(returnType, methodName, params);
                        }
                        return null;
                    }

                    const kwAccessorType = findAccessorType(returnType, methodName);
                    if (kwAccessorType) {
                        return this.buildAccessorHover(returnType, methodName, kwAccessorType);
                    }
                    const params = this.parsePluginMethodParameters(returnType, methodName);
                    const suffix = params ? '' : ' (plugin method)';
                    const retType = this.resolveReturnType(returnType, methodName);
                    return this.buildMethodHover(returnType, methodName, params, suffix, retType);
                }
            }

            // self->methodName
            const selfMatch = textBeforeWord.match(/\bself\s*->\s*\w*$/);
            if (selfMatch) {
                const packageName = this.extractPackageName(document);
                if (packageName) {
                    const selfAccessorType = findAccessorTypeFromContent(document.getText(), methodName);
                    if (selfAccessorType) {
                        return this.buildAccessorHover(packageName, methodName, selfAccessorType);
                    }
                    const params = this.parseSelfMethodParameters(document, methodName);
                    const retType = this.resolveSelfReturnType(document, methodName);
                    return this.buildMethodHover(packageName, methodName, params, ' (self)', retType);
                }
            }
        }

        // model('...') / repository('...') 自体のホバー
        const dslPattern = new RegExp(`\\b(${dslFuncNames})\\s*\\(\\s*(['"])([^'"]+)\\2\\s*\\)`, 'g');
        let match;
        while ((match = dslPattern.exec(line)) !== null) {
            const matchStart = match.index;
            const matchEnd = matchStart + match[0].length;
            if (position.character >= matchStart && position.character <= matchEnd) {
                const funcName = match[1];
                const prefix = classMap[funcName];
                const fullPackage = `${prefix}${match[3]}`;
                const markdown = new MarkdownBuilder();
                markdown.appendCodeblock(fullPackage, 'perl');
                markdown.appendMarkdown(`\n\nDwarf DSL \`${funcName}()\` returns singleton instance of **${fullPackage}**`);
                return hover(markdown);
            }
        }

        // App::Constant 定数のホバー (ORDER_STATUS_MAKING など)
        if (wordRange) {
            const word = document.getText(wordRange);
            if (/^[A-Z][A-Z0-9_]*$/.test(word)) {
                const constants = parseAppConstants(appPrefix);
                const entry = constants.get(word);
                if (entry) {
                    const markdown = new MarkdownBuilder();
                    markdown.appendCodeblock(`${appPrefix}::Constant::${word} = ${entry.value}`, 'perl');
                    markdown.appendMarkdown(`\n\nConstant defined in **${appPrefix}::Constant**`);
                    return hover(markdown);
                }
            }
        }

        // ctags フォールバック
        if (ctagsManager.isEnabled()) {
            const qualifiedRange = document.getWordRangeAtPosition(position, /[\w:]+/);
            const candidates = [];
            if (qualifiedRange) {
                const qualified = document.getText(qualifiedRange);
                if (qualified.includes('::')) {
                    candidates.push(qualified);
                    const lastSep = qualified.lastIndexOf('::');
                    if (lastSep > 0) candidates.push(qualified.substring(0, lastSep));
                }
            }
            if (wordRange) candidates.push(document.getText(wordRange));

            for (const candidate of candidates) {
                const entries = ctagsManager.findDefinition(candidate);
                if (entries.length > 0) {
                    const markdown = new MarkdownBuilder();
                    const entry = entries[0];
                    const relativePath = workspace.asRelativePath(entry.file);
                    markdown.appendCodeblock(`${candidate}  (${entry.kind})`, 'perl');
                    markdown.appendMarkdown(`\n\nDefined in **${relativePath}:${entry.line + 1}**`);
                    if (entries.length > 1) {
                        markdown.appendMarkdown(`\n\n_+${entries.length - 1} other definition(s)_`);
                    }
                    return hover(markdown);
                }
            }

            // use Module qw/func/ でインポートされた関数 → Module 情報を表示
            if (wordRange) {
                const word = document.getText(wordRange);
                const sourceModule = this.findImportSource(document, word);
                if (sourceModule) {
                    const moduleEntries = ctagsManager.findDefinition(sourceModule);
                    if (moduleEntries.length > 0) {
                        const entry = moduleEntries[0];
                        const relativePath = workspace.asRelativePath(entry.file);
                        const markdown = new MarkdownBuilder();
                        markdown.appendCodeblock(`${sourceModule}::${word}  (imported)`, 'perl');
                        markdown.appendMarkdown(`\n\nImported from **${sourceModule}**\n\nDefined in **${relativePath}:${entry.line + 1}**`);
                        return hover(markdown);
                    }
                }
            }
        }

        return null;
    }

    buildMethodHover(packageName, methodName, params, suffix = '', returnType = null) {
        const markdown = new MarkdownBuilder();

        const retTypeStr = returnType ? returnType.type : null;
        const retOptional = returnType ? returnType.optional : false;

        let signature = `${packageName}::${methodName}`;
        if (params && params.length > 0) {
            const paramList = params.map(p => {
                const optional = p.optional ? '?' : '';
                return `${p.name}: ${p.type}${optional}`;
            }).join(', ');
            signature += `(${paramList})`;
        }
        if (retTypeStr) {
            signature += ` → ${retTypeStr}${retOptional ? '?' : ''}`;
        }
        markdown.appendCodeblock(signature, 'perl');

        markdown.appendMarkdown(`\n\nMethod **${methodName}** on **${packageName}**${suffix}`);

        if (params && params.length > 0) {
            markdown.appendMarkdown('\n\n**Parameters:**\n\n');
            for (const param of params) {
                const optional = param.optional ? ' _(optional)_' : ' _(required)_';
                markdown.appendMarkdown(`- \`${param.name}\`: **${param.type}**${optional}\n`);
            }
        }

        if (returnType) {
            const optLabel = retOptional ? ' _(optional)_' : ' _(required)_';
            let retDisplay = `\`${retTypeStr}\`${optLabel}`;
            if (returnType.attributes && returnType.attributes.length > 0) {
                retDisplay += ` (${returnType.attributes.join(', ')})`;
            }
            markdown.appendMarkdown(`\n\n**Returns:** ${retDisplay}`);
        }

        return hover(markdown);
    }

    buildAccessorHover(packageName, methodName, accessorType) {
        const markdown = new MarkdownBuilder();
        const label = accessorType === 'ro' ? 'read-only' : 'read-write';
        markdown.appendCodeblock(`${packageName}::${methodName}  (${accessorType} accessor)`, 'perl');
        markdown.appendMarkdown(`\n\n**${label}** accessor declared via \`Dwarf::Accessor\` on **${packageName}**`);
        return hover(markdown);
    }

    extractPackageName(document) {
        const match = document.getText().match(/^package\s+([\w:]+)/m);
        return match ? match[1] : null;
    }

    parseSelfMethodParameters(document, methodName) {
        const lines = document.getText().split('\n');
        const found = findSubDefinition(lines, methodName);
        if (!found) return null;
        return parseMethodArgs(lines, found.line);
    }

    /**
     * クラスファイルからメソッドの返り値型を取得する
     */
    resolveReturnType(className, methodName) {
        const classFilePath = resolveClassFilePath(className);
        if (!classFilePath) return null;
        try {
            const content = fs.readFileSync(classFilePath, 'utf8');
            const lines = content.split('\n');
            const found = findSubDefinition(lines, methodName);
            if (found) {
                return parseMethodReturnType(lines, found.line);
            }
        } catch (error) {
            // ignore
        }
        return null;
    }

    /**
     * 同一ドキュメント内のメソッドの返り値型を取得する (self-> 用)
     */
    resolveSelfReturnType(document, methodName) {
        const lines = document.getText().split('\n');
        const found = findSubDefinition(lines, methodName);
        if (!found) return null;
        return parseMethodReturnType(lines, found.line);
    }

    /**
     * プラグインメソッドの引数情報を解析
     * まず通常のクラス内を検索し、見つからなければプラグイン内を検索
     */
    parsePluginMethodParameters(className, methodName) {
        // まず通常のクラス内でメソッドを検索
        const classFilePath = resolveClassFilePath(className);
        if (classFilePath) {
            try {
                const content = fs.readFileSync(classFilePath, 'utf8');
                const lines = content.split('\n');
                const found = findSubDefinition(lines, methodName);
                if (found) {
                    return parseMethodArgs(lines, found.line);
                }
            } catch (error) {
                console.error('Error reading class file for hover:', error);
            }
        }

        // 見つからなければプラグインメソッドを検索
        const pluginResult = resolvePluginMethod(className, methodName);
        if (pluginResult) {
            try {
                const content = fs.readFileSync(pluginResult.filePath, 'utf8');
                const lines = content.split('\n');
                return parseMethodArgs(lines, pluginResult.line);
            } catch (error) {
                console.error('Error reading plugin file for hover:', error);
            }
        }

        return null;
    }

    /**
     * ドキュメント内の use 文から関数のインポート元モジュールを検索する
     */
    findImportSource(document, funcName) {
        const lines = document.getText().split('\n');
        for (const line of lines) {
            let m = line.match(/use\s+((?:[A-Za-z]\w*::)*[A-Za-z]\w*)\s+qw[\/(]\s*([^\/\)]+)[\/)]/);
            if (m) {
                const funcs = m[2].trim().split(/\s+/);
                if (funcs.includes(funcName)) return m[1];
                continue;
            }
            m = line.match(/use\s+((?:[A-Za-z]\w*::)*[A-Za-z]\w*)\s+['"](\w+)['"]/);
            if (m && m[2] === funcName) return m[1];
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
}

module.exports = DwarfModelHoverProvider;
