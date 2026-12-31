const path = require('path');
const fs = require('fs');
const workspace = require('./core/workspace');

function getTemplateRoot() {
    const rootPath = workspace.getRootPath();
    if (!rootPath) return null;
    return path.join(rootPath, workspace.getSetting('templateBasePath', 'app/tmpl'));
}

function isInside(dir, filePath) {
    const rel = path.relative(dir, filePath);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function isTemplateFile(filePath) {
    const root = getTemplateRoot();
    if (!root || !filePath) return false;
    return isInside(root, filePath);
}

function resolveTemplatePath(fromFile, name) {
    const root = getTemplateRoot();
    if (!root || !name) return null;

    let dir = path.dirname(fromFile);
    for (;;) {
        const candidate = path.join(dir, name);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        if (dir === root || !isInside(root, dir)) return null;
        dir = path.dirname(dir);
    }
}

const TEMPLATE_REF_PATTERN = /\b(include|cascade)\b([^;}\n]*)/g;
const STRING_PATTERN = /(["'])([^"'\n]+)\1/g;

function findTemplateReferences(lineText) {
    const refs = [];
    TEMPLATE_REF_PATTERN.lastIndex = 0;
    let stmt;
    while ((stmt = TEMPLATE_REF_PATTERN.exec(lineText)) !== null) {
        const keyword = stmt[1];
        const argsStart = stmt.index + keyword.length;
        let args = stmt[2];
        if (keyword === 'include') {
            const brace = args.indexOf('{');
            if (brace >= 0) args = args.substring(0, brace);
        }
        STRING_PATTERN.lastIndex = 0;
        let str;
        while ((str = STRING_PATTERN.exec(args)) !== null) {
            const start = argsStart + str.index;
            refs.push({ name: str[2], start, end: start + str[0].length });
            if (keyword === 'include') break;
        }
    }
    return refs;
}

function listTemplateFiles(dir, out = []) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
        return out;
    }
    for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            listTemplateFiles(fullPath, out);
        } else if (entry.isFile()) {
            out.push(fullPath);
        }
    }
    return out;
}

const TEMPLATE_NAME_PATTERN = /^[^\s$@]+\.\w+$/;

function findTemplatesByName(name) {
    const root = getTemplateRoot();
    if (!root || !name || !TEMPLATE_NAME_PATTERN.test(name)) return [];
    if (name.startsWith('/') || name.split('/').includes('..')) return [];

    const exact = path.join(root, name);
    if (fs.existsSync(exact) && fs.statSync(exact).isFile()) return [exact];

    const suffix = path.sep + name.split('/').join(path.sep);
    return listTemplateFiles(root).filter(file => file.endsWith(suffix)).sort();
}

function findStringLiteralAt(lineText, character) {
    STRING_PATTERN.lastIndex = 0;
    let m;
    while ((m = STRING_PATTERN.exec(lineText)) !== null) {
        if (character >= m.index && character <= m.index + m[0].length) return m[2];
    }
    return null;
}

function findTemplateReferenceAt(lineText, character) {
    return findTemplateReferences(lineText).find(ref => character >= ref.start && character <= ref.end) || null;
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findMacroInLines(lines, name) {
    const pattern = new RegExp(`\\bmacro\\s+${escapeRegExp(name)}\\b`);
    for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(pattern);
        if (m) return { line: i, character: lines[i].indexOf(name, m.index) };
    }
    return null;
}

function findMacro(filePath, lines, name, visited = new Set()) {
    if (visited.has(filePath)) return null;
    visited.add(filePath);

    const found = findMacroInLines(lines, name);
    if (found) return { file: filePath, ...found };

    for (const lineText of lines) {
        for (const ref of findTemplateReferences(lineText)) {
            const target = resolveTemplatePath(filePath, ref.name);
            if (!target || visited.has(target)) continue;
            let targetLines;
            try {
                targetLines = fs.readFileSync(target, 'utf8').split('\n');
            } catch (error) {
                continue;
            }
            const inherited = findMacro(target, targetLines, name, visited);
            if (inherited) return inherited;
        }
    }
    return null;
}

function listPerlFiles(dir, out = []) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
        return out;
    }
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            listPerlFiles(fullPath, out);
        } else if (entry.isFile() && entry.name.endsWith('.pm')) {
            out.push(fullPath);
        }
    }
    return out;
}

function findFunctionRegistrationsInLines(lines, name) {
    const results = [];
    const blockStart = /\bfunction\b\s*\}?\s*(?:=>|\|\|=|=)\s*\{/;
    const entry = new RegExp(`(?:^|[\\s{,])(['"]?)${escapeRegExp(name)}\\1\\s*=>`);

    let depth = 0;
    for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        let scanFrom = 0;
        if (depth === 0) {
            const start = lineText.match(blockStart);
            if (!start) continue;
            scanFrom = start.index + start[0].length;
            depth = 1;
        }

        const body = lineText.substring(scanFrom);
        if (depth === 1) {
            const m = body.match(entry);
            if (m) {
                results.push({ line: i, character: scanFrom + body.indexOf(name, m.index) });
            }
        }
        for (const ch of body) {
            if (ch === '{') depth++;
            else if (ch === '}') depth--;
            if (depth === 0) break;
        }
        if (depth < 0) depth = 0;
    }
    return results;
}

function findFunctionRegistrations(name) {
    const rootPath = workspace.getRootPath();
    if (!rootPath) return [];
    const libDir = path.join(rootPath, workspace.getSetting('libBasePath', 'app/lib'));

    const results = [];
    for (const filePath of listPerlFiles(libDir)) {
        let content;
        try {
            content = fs.readFileSync(filePath, 'utf8');
        } catch (error) {
            continue;
        }
        if (!content.includes('Text::Xslate')) continue;
        for (const found of findFunctionRegistrationsInLines(content.split('\n'), name)) {
            results.push({ file: filePath, ...found });
        }
    }
    return results;
}

function findVariableDeclaration(document, name, beforeLine) {
    const variable = `\\$${escapeRegExp(name)}\\b`;
    const arrowParams = new RegExp(`->\\s*\\(?[^{()\\n]*${variable}`);
    const myDecl = new RegExp(`\\bmy\\s+${variable}`);
    const target = new RegExp(variable);

    for (let i = beforeLine; i >= 0; i--) {
        const lineText = document.lineAt(i).text;
        const m = lineText.match(myDecl) || lineText.match(arrowParams);
        if (!m) continue;
        const rest = lineText.substring(m.index);
        const pos = rest.match(target);
        return { line: i, character: m.index + (pos ? pos.index : 0) };
    }
    return null;
}

module.exports = {
    getTemplateRoot,
    isTemplateFile,
    resolveTemplatePath,
    findTemplateReferences,
    findTemplateReferenceAt,
    findTemplatesByName,
    findStringLiteralAt,
    findMacro,
    findFunctionRegistrations,
    findFunctionRegistrationsInLines,
    findVariableDeclaration,
};
