const { completionItem } = require('../core/results');
const workspace = require('../core/workspace');
const path = require('path');
const fs = require('fs');
const { DWARF_DSL_KEYWORDS, buildDslClassFunctionMap, resolveReturnTypeWithPrefix } = require('../constants');
const { getWorkspaceConfig, extractMethodsFromClass, extractPluginMethods, resolveDslClassFilePath, parseMethodArgs, findAccessorType } = require('../utils');
const ctagsManager = require('../ctagsManager');

/**
 * Completion Provider - model()/repository() 補完、DSL キーワード補完、メソッド補完
 */
class DwarfModelCompletionProvider {
    getAppPrefix() {
        const ctx = getWorkspaceConfig();
        return ctx ? ctx.appPrefix : 'App';
    }

    provideCompletionItems(document, position) {
        const line = document.lineAt(position.line).text;
        const textBeforeCursor = line.substring(0, position.character);
        const appPrefix = this.getAppPrefix();
        const classMap = buildDslClassFunctionMap(appPrefix);
        const dslFuncNames = Object.keys(classMap).join('|');

        // パターン1: model('Auth')-> / repository('Order')-> メソッド補完
        const methodPattern = new RegExp(`\\b(${dslFuncNames})\\s*\\(\\s*(['"])([^'"]+)\\2\\s*\\)\\s*->\\s*(\\w*)$`);
        const methodMatch = textBeforeCursor.match(methodPattern);
        if (methodMatch) {
            const funcName = methodMatch[1];
            const prefix = classMap[funcName];
            return this.provideDslMethodCompletions(prefix, methodMatch[3]);
        }

        // パターン2: DSL キーワード-> メソッド補完 (req->, db->, self-> など)
        const dslMethodPattern = /\b(\w+)\s*->\s*(\w*)$/;
        const dslMethodMatch = textBeforeCursor.match(dslMethodPattern);
        if (dslMethodMatch) {
            const keyword = dslMethodMatch[1];
            let resolvedType = resolveReturnTypeWithPrefix(appPrefix, keyword);

            const isSelf = resolvedType === '__SELF__';
            if (isSelf) {
                const pkgMatch = document.getText().match(/^package\s+([\w:]+)/m);
                resolvedType = pkgMatch ? pkgMatch[1] : null;
            }

            if (resolvedType) {
                const completions = [];

                // 通常のクラスメソッドを抽出
                const methods = extractMethodsFromClass(resolvedType, undefined, { includePrivate: isSelf });
                for (const method of methods) {
                    const kind = method.accessorType
                        ? 'property'
                        : 'method';
                    const item = completionItem(method.name, kind);
                    const accessorLabel = method.accessorType ? ` (${method.accessorType})` : '';
                    item.detail = `${resolvedType}::${method.name}${accessorLabel}`;
                    if (method.accessorType) {
                        const label = method.accessorType === 'ro' ? 'read-only' : 'read-write';
                        item.documentation = `**${label}** accessor via \`Dwarf::Accessor\`${method.className !== resolvedType ? ` (inherited from \`${method.className}\`)` : ''}`;
                    } else if (method.isPlugin) {
                        item.documentation = `Plugin method from \`${method.className}\``;
                    } else if (method.className && method.className !== resolvedType) {
                        item.documentation = `Inherited from \`${method.className}\``;
                    }
                    completions.push(item);
                }

                // プラグインメソッドを抽出
                const pluginMethods = extractPluginMethods(resolvedType);
                for (const methodName of pluginMethods) {
                    // 既に追加されているメソッドと重複しないようにチェック
                    const exists = completions.some(c => c.label === methodName);
                    if (!exists) {
                        const item = completionItem(
                            methodName,
                            'method'
                        );
                        item.detail = `${resolvedType}::${methodName}`;
                        item.documentation = `Plugin method from \`${resolvedType}\``;
                        completions.push(item);
                    }
                }

                return completions;
            }
        }

        // -> が含まれている場合は DSL キーワード補完を出さない
        if (textBeforeCursor.includes('->')) {
            return [];
        }

        // パターン3: model('...') / repository('...') クラス名補完
        const dslCallPattern = new RegExp(`\\b(${dslFuncNames})\\s*\\(\\s*`, 'g');
        let match;
        while ((match = dslCallPattern.exec(line)) !== null) {
            const funcName = match[0].match(new RegExp(`\\b(${dslFuncNames})`))[1];
            const prefix = classMap[funcName];
            const endPos = match.index + match[0].length;
            if (endPos < line.length && (line[endPos] === "'" || line[endPos] === '"')) {
                const quoteChar = line[endPos];
                const quoteStartPos = endPos + 1;
                let quoteEndPos = line.indexOf(quoteChar, quoteStartPos);
                if (quoteEndPos === -1) quoteEndPos = line.length;

                if (position.character >= quoteStartPos && position.character <= quoteEndPos) {
                    const replaceRange = {
                        start: { line: position.line, character: quoteStartPos },
                        end: { line: position.line, character: quoteEndPos },
                    };
                    return this.provideDslClassNameCompletions(prefix, replaceRange);
                }
            }
        }

        // パターン4: DSL キーワード補完
        const dslCompletions = this.provideDSLKeywordCompletions();

        // パターン5: ctags 補完 (DSL キーワード補完と合わせて返す)
        if (ctagsManager.isCompletionEnabled()) {
            const wordRange = document.getWordRangeAtPosition(position);
            if (wordRange) {
                const prefix = document.getText(wordRange);
                if (prefix.length >= 2) {
                    const tagEntries = ctagsManager.findSymbolsByPrefix(prefix);
                    for (const entry of tagEntries) {
                        const kind = entry.kind === 'subroutine'
                            ? 'function'
                            : entry.kind === 'package'
                            ? 'class'
                            : 'variable';
                        const item = completionItem(entry.symbol, kind);
                        const relativePath = workspace.asRelativePath(entry.file);
                        item.detail = `${entry.symbol} (${entry.kind})`;
                        item.documentation = `Defined in \`${relativePath}\``;
                        item.sortText = `z_${entry.symbol}`; // DSL キーワードより後に表示
                        dslCompletions.push(item);
                    }
                }
            }
        }

        return dslCompletions;
    }

    provideDSLKeywordCompletions() {
        return DWARF_DSL_KEYWORDS.map(kw => {
            const item = completionItem(kw.name, 'keyword');
            item.detail = kw.detail;
            item.documentation = kw.documentation;
            if (kw.snippet) {
                item.insertText = kw.snippet;
                item.isSnippet = true;
            }
            return item;
        });
    }

    provideDslClassNameCompletions(prefix, replaceRange) {
        const ctx = getWorkspaceConfig();
        if (!ctx) return null;

        const classDir = path.join(
            ctx.rootPath,
            ctx.libBasePath,
            prefix.replace(/::/g, '/')
        );
        if (!fs.existsSync(classDir)) return null;

        const completions = [];
        this.scanClassFiles(classDir, classDir, prefix, completions, replaceRange);
        return completions;
    }

    provideDslMethodCompletions(prefix, className) {
        const filePath = resolveDslClassFilePath(prefix, className);
        if (!filePath) return null;

        const fullClassName = `${prefix}${className}`;
        const completions = [];

        try {
            const content = fs.readFileSync(filePath, 'utf8');
            const lines = content.split('\n');
            const subPattern = /^\s*sub\s+(\w+)\b/;
            const SKIP = ['new', 'DESTROY', 'import', 'BEGIN', 'END', 'AUTOLOAD'];

            for (let i = 0; i < lines.length; i++) {
                const match = lines[i].match(subPattern);
                if (!match) continue;

                const methodName = match[1];
                if (SKIP.includes(methodName)) continue;

                const item = completionItem(methodName, 'method');
                item.detail = `${fullClassName}::${methodName}`;

                const params = parseMethodArgs(lines, i);
                if (params && params.length > 0) {
                    item.documentation = `**Parameters:**\n\n${params.map(p => {
                        const opt = p.optional ? ' _(optional)_' : ' _(required)_';
                        return `- \`${p.name}\`: **${p.type}**${opt}`;
                    }).join('\n')}`;
                    const snippetParams = params.map((p, idx) => `${p.name} => \${${idx + 1}}`).join(', ');
                    item.insertText = `${methodName}(${snippetParams})`;
                    item.isSnippet = true;
                } else {
                    item.documentation = `Method **${methodName}** on **${fullClassName}**`;
                }

                completions.push(item);
            }

            // Dwarf::Accessor で宣言されたアクセサメソッドを追加
            const accessorMethods = extractMethodsFromClass(fullClassName);
            for (const am of accessorMethods) {
                if (!am.accessorType) continue;
                if (completions.some(c => c.label === am.name)) continue;
                const aItem = completionItem(am.name, 'property');
                const label = am.accessorType === 'ro' ? 'read-only' : 'read-write';
                aItem.detail = `${fullClassName}::${am.name} (${am.accessorType})`;
                aItem.documentation = `**${label}** accessor via \`Dwarf::Accessor\``;
                completions.push(aItem);
            }
        } catch (error) {
            console.error('Error reading file for method completion:', error);
        }

        return completions;
    }

    scanClassFiles(baseDir, currentDir, prefix, completions, replaceRange) {
        try {
            const entries = fs.readdirSync(currentDir, { withFileTypes: true });
            for (const entry of entries) {
                const fullPath = path.join(currentDir, entry.name);
                if (entry.isDirectory()) {
                    this.scanClassFiles(baseDir, fullPath, prefix, completions, replaceRange);
                } else if (entry.isFile() && entry.name.endsWith('.pm')) {
                    const relativePath = path.relative(baseDir, fullPath);
                    const className = relativePath.replace(/\.pm$/, '').replace(/[/\\]/g, '::');

                    const item = completionItem(className, 'class');
                    item.detail = `${prefix}${className}`;
                    item.documentation = `Dwarf: \`${prefix}${className}\``;
                    if (replaceRange) item.range = replaceRange;
                    completions.push(item);
                }
            }
        } catch (error) {
            console.error('Error scanning class directory:', error);
        }
    }
}

module.exports = DwarfModelCompletionProvider;
