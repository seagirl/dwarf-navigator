const path = require('path');
const fs = require('fs');
const workspace = require('./core/workspace');
const { resolveClassFilePath } = require('./utils');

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

function readLines(filePath) {
    try {
        return fs.readFileSync(filePath, 'utf8').split('\n');
    } catch (error) {
        return [];
    }
}

function findIncludingTemplates(filePath) {
    const root = getTemplateRoot();
    if (!root) return [filePath];

    const includedBy = new Map();
    const linesByFile = new Map();
    for (const template of listTemplateFiles(root)) {
        const lines = readLines(template);
        linesByFile.set(template, lines);
        for (const lineText of lines) {
            for (const ref of findTemplateReferences(lineText)) {
                const target = resolveTemplatePath(template, ref.name);
                if (!target) continue;
                if (!includedBy.has(target)) includedBy.set(target, new Set());
                includedBy.get(target).add(template);
            }
        }
    }

    const templates = [filePath];
    const visited = new Set(templates);
    for (let i = 0; i < templates.length; i++) {
        for (const parent of includedBy.get(templates[i]) || []) {
            if (visited.has(parent)) continue;
            visited.add(parent);
            templates.push(parent);
        }
    }
    return templates.map(file => ({ file, lines: linesByFile.get(file) || readLines(file) }));
}

function findIncludeArgument(templates, name) {
    const key = new RegExp(`(?:^|[\\s{,])(['"]?)${escapeRegExp(name)}\\1\\s*=>`);
    for (const { file, lines } of templates) {
        for (let i = 0; i < lines.length; i++) {
            const include = lines[i].match(/\binclude\b[^{\n]*\{/);
            if (!include) continue;
            const argsStart = include.index + include[0].length - 1;
            const m = lines[i].substring(argsStart).match(key);
            if (m) return { file, line: i, character: lines[i].indexOf(name, argsStart + m.index) };
        }
    }
    return null;
}

function findPerlReferences(templateFiles) {
    const rootPath = workspace.getRootPath();
    const templateRoot = getTemplateRoot();
    if (!rootPath || !templateRoot) return [];
    const libDir = path.join(rootPath, workspace.getSetting('libBasePath', 'app/lib'));

    const targets = new Set(templateFiles);
    const relativePaths = templateFiles.map(file => path.relative(templateRoot, file).split(path.sep).join('/'));
    const allTemplates = new Set(listTemplateFiles(templateRoot));

    const pointsToTarget = (name) => {
        if (!TEMPLATE_NAME_PATTERN.test(name) || name.startsWith('/') || name.split('/').includes('..')) return false;
        const exact = path.join(templateRoot, name);
        if (allTemplates.has(exact)) return targets.has(exact);
        return relativePaths.some(rel => rel.endsWith('/' + name));
    };

    const references = [];
    for (const filePath of listPerlFiles(libDir)) {
        const lines = readLines(filePath);
        const refLines = [];
        for (let i = 0; i < lines.length; i++) {
            STRING_PATTERN.lastIndex = 0;
            let m;
            while ((m = STRING_PATTERN.exec(lines[i])) !== null) {
                if (pointsToTarget(m[2])) { refLines.push(i); break; }
            }
        }
        if (refLines.length > 0) references.push({ file: filePath, lines, refLines });
    }
    return references;
}

function findEnclosingSub(lines, lineIndex) {
    for (let i = lineIndex; i >= 0; i--) {
        if (/^sub\s+\w+/.test(lines[i])) return i;
    }
    return -1;
}

function findParentClassFiles(lines) {
    const files = [];
    for (const lineText of lines) {
        const m = lineText.match(/^\s*(?:use\s+(?:parent|base)\b|extends\b)(.*)/);
        if (!m) continue;
        const names = [];
        for (const quoted of m[1].matchAll(/['"]([\w:]+)['"]/g)) names.push(quoted[1]);
        for (const list of m[1].matchAll(/qw\s*[(\/\[{]([^)\/\]}]*)/g)) names.push(...list[1].split(/\s+/).filter(Boolean));
        for (const className of names) {
            const file = resolveClassFilePath(className);
            if (file) files.push(file);
        }
    }
    return files;
}

function findWillRenderRanges(lines) {
    const start = /^\s*(?:sub\s+will_render\b|(?:before|after|around)\s+['"]?will_render['"]?\s*=>)/;
    const ranges = [];
    for (let i = 0; i < lines.length; i++) {
        if (!start.test(lines[i])) continue;
        let end = i;
        while (end + 1 < lines.length && !/^\}/.test(lines[end])) end++;
        ranges.push([i, end]);
        i = end;
    }
    return ranges;
}

function findWillRenderAssignments(startFiles, key, name) {
    const results = [];
    const visited = new Set();
    const queue = startFiles.map(({ file, lines }) => ({ file, lines }));
    while (queue.length > 0) {
        const { file, lines } = queue.shift();
        if (visited.has(file)) continue;
        visited.add(file);
        for (const [from, to] of findWillRenderRanges(lines)) {
            for (let i = from; i <= to; i++) {
                const m = lines[i].match(key);
                if (m) results.push({ file, line: i, character: lines[i].indexOf(name, m.index) });
            }
        }
        for (const parent of findParentClassFiles(lines)) {
            if (!visited.has(parent)) queue.push({ file: parent, lines: readLines(parent) });
        }
    }
    return results;
}

function findPassedVariable(filePath, name) {
    const templates = findIncludingTemplates(filePath);

    const includeArg = findIncludeArgument(templates.filter(t => t.file !== filePath), name);
    if (includeArg) return [includeArg];

    const escaped = escapeRegExp(name);
    const key = new RegExp(`(?:^|[\\s{,(])['"]?${escaped}['"]?\\s*=>|\\{\\s*['"]?${escaped}['"]?\\s*\\}\\s*(?:\\|\\||//)?=(?![=~])`);

    const sameSub = [];
    const fileWide = [];
    const references = findPerlReferences(templates.map(t => t.file));
    for (const { file, lines, refLines } of references) {
        const subs = new Set(refLines.map(i => findEnclosingSub(lines, i)));
        for (let i = 0; i < lines.length; i++) {
            const m = lines[i].match(key);
            if (!m) continue;
            const found = { file, line: i, character: lines[i].indexOf(name, m.index) };
            fileWide.push(found);
            if (subs.has(findEnclosingSub(lines, i))) sameSub.push(found);
        }
    }
    const willRender = findWillRenderAssignments(references, key, name);
    const seen = new Set();
    const preferred = [...sameSub, ...willRender].filter(found => {
        const id = `${found.file}:${found.line}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
    });
    return preferred.length > 0 ? preferred : fileWide;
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
    findPassedVariable,
};
