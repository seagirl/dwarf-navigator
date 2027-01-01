const path = require('path');
const fs = require('fs');
const workspace = require('./core/workspace');
const { resolveClassFilePath, resolveDslClassFilePath, getWorkspaceConfig } = require('./utils');
const { buildDslClassFunctionMap } = require('./constants');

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
    return cachedListing('template', root, listTemplateFiles).filter(file => file.endsWith(suffix)).sort();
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
            const targetLines = readLines(target);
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
    for (const filePath of cachedListing('perl', libDir, listPerlFiles)) {
        if (!derivedFromFile(filePath, 'usesXslate', lines => lines.some(lineText => lineText.includes('Text::Xslate')))) continue;
        for (const found of findFunctionRegistrationsInLines(readLines(filePath), name)) {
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

const fileCache = new Map();
const listingCache = new Map();
const LISTING_TTL_MS = 2000;

function readFileEntry(filePath) {
    try {
        const stat = fs.statSync(filePath);
        const cached = fileCache.get(filePath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached;
        const entry = { mtimeMs: stat.mtimeMs, size: stat.size, lines: fs.readFileSync(filePath, 'utf8').split('\n'), derived: new Map() };
        fileCache.set(filePath, entry);
        return entry;
    } catch (error) {
        fileCache.delete(filePath);
        return null;
    }
}

function readLines(filePath) {
    const entry = readFileEntry(filePath);
    return entry ? entry.lines : [];
}

function derivedFromFile(filePath, key, compute) {
    const entry = readFileEntry(filePath);
    if (!entry) return compute([]);
    if (!entry.derived.has(key)) entry.derived.set(key, compute(entry.lines));
    return entry.derived.get(key);
}

function cachedListing(kind, dir, list) {
    const id = `${kind}:${dir}`;
    const cached = listingCache.get(id);
    const now = Date.now();
    if (cached && now - cached.at < LISTING_TTL_MS) return cached.files;
    const files = list(dir);
    listingCache.set(id, { at: now, files });
    return files;
}

function templateLikeStrings(lines) {
    const found = [];
    for (let i = 0; i < lines.length; i++) {
        STRING_PATTERN.lastIndex = 0;
        let m;
        while ((m = STRING_PATTERN.exec(lines[i])) !== null) {
            if (TEMPLATE_NAME_PATTERN.test(m[2])) found.push({ line: i, name: m[2] });
        }
    }
    return found;
}

function findIncludingTemplates(filePath) {
    const root = getTemplateRoot();
    if (!root) return [{ file: filePath, lines: readLines(filePath) }];

    const includedBy = cachedListing('includedBy', root, () => {
        const map = new Map();
        for (const template of cachedListing('template', root, listTemplateFiles)) {
            for (const lineText of readLines(template)) {
                for (const ref of findTemplateReferences(lineText)) {
                    const target = resolveTemplatePath(template, ref.name);
                    if (!target) continue;
                    if (!map.has(target)) map.set(target, new Set());
                    map.get(target).add(template);
                }
            }
        }
        return map;
    });

    const templates = [filePath];
    const visited = new Set(templates);
    for (let i = 0; i < templates.length; i++) {
        for (const parent of includedBy.get(templates[i]) || []) {
            if (visited.has(parent)) continue;
            visited.add(parent);
            templates.push(parent);
        }
    }
    return templates.map(file => ({ file, lines: readLines(file) }));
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
    const allTemplates = new Set(cachedListing('template', templateRoot, listTemplateFiles));

    const pointsToTarget = (name) => {
        if (name.startsWith('/') || name.split('/').includes('..')) return false;
        const exact = path.join(templateRoot, name);
        if (allTemplates.has(exact)) return targets.has(exact);
        return relativePaths.some(rel => rel.endsWith('/' + name));
    };

    const references = [];
    for (const filePath of cachedListing('perl', libDir, listPerlFiles)) {
        const strings = derivedFromFile(filePath, 'templateLikeStrings', templateLikeStrings);
        if (strings.length === 0) continue;
        const refLines = [...new Set(strings.filter(s => pointsToTarget(s.name)).map(s => s.line))];
        if (refLines.length > 0) references.push({ file: filePath, lines: readLines(filePath), refLines });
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

function findSubRegion(file, name, visited = new Set()) {
    if (!file || visited.has(file)) return null;
    visited.add(file);
    const lines = readLines(file);
    const start = lines.findIndex(lineText => new RegExp(`^sub\\s+${name}\\b`).test(lineText));
    if (start >= 0) return subRegionAt(file, lines, start);
    for (const parent of findParentClassFiles(lines)) {
        const found = findSubRegion(parent, name, visited);
        if (found) return found;
    }
    return null;
}

function subRegionAt(file, lines, start) {
    let end = start;
    while (end + 1 < lines.length && !/^\}/.test(lines[end])) end++;
    return { kind: 'region', file, lines, from: start, to: end };
}

function getDslClassMap() {
    return buildDslClassFunctionMap((getWorkspaceConfig() || {}).appPrefix || 'App');
}

function findCalleeRegions(region) {
    const dslMap = getDslClassMap();
    const selfCall = /(?:\bself|\$self|\$class|__PACKAGE__)\s*->\s*(\w+)\s*\(/g;
    const dslCall = new RegExp(`\\b(${Object.keys(dslMap).join('|')})\\(\\s*['"]([\\w:]+)['"]\\s*\\)\\s*->\\s*(\\w+)`, 'g');
    const regions = [];
    const seen = new Set();
    const add = (found) => {
        if (!found) return;
        const id = `${found.file}:${found.from}`;
        if (seen.has(id) || (found.file === region.file && found.from === region.from)) return;
        seen.add(id);
        regions.push(found);
    };
    for (let i = region.from; i <= region.to; i++) {
        for (const m of region.lines[i].matchAll(selfCall)) add(findSubRegion(region.file, m[1]));
        for (const m of region.lines[i].matchAll(dslCall)) add(findSubRegion(resolveDslClassFilePath(dslMap[m[1]], m[2]), m[3]));
    }
    return regions;
}

const CALLEE_DEPTH = 3;

function findKeyInCallees(startRegions, key, name) {
    const results = [];
    const visited = new Set(startRegions.map(region => `${region.file}:${region.from}`));
    let current = startRegions;
    for (let depth = 0; depth < CALLEE_DEPTH && current.length > 0; depth++) {
        const next = [];
        for (const region of current) {
            for (const callee of findCalleeRegions(region)) {
                const id = `${callee.file}:${callee.from}`;
                if (visited.has(id)) continue;
                visited.add(id);
                next.push(callee);
                for (let i = callee.from; i <= callee.to; i++) {
                    const m = callee.lines[i].match(key);
                    if (m) results.push({ file: callee.file, line: i, character: callee.lines[i].indexOf(name, m.index) });
                }
            }
        }
        if (results.length > 0) return results;
        current = next;
    }
    return results;
}

function findHashKeyAt(lineText, character) {
    const patterns = [
        /(?:^|[\s{,(])(['"]?)(\w+)\1\s*=>/g,
        /\{\s*(['"]?)(\w+)\1\s*\}\s*(?:\|\||\/\/)?=(?![=~])/g,
    ];
    for (const pattern of patterns) {
        let m;
        while ((m = pattern.exec(lineText)) !== null) {
            const start = lineText.indexOf(m[2], m.index);
            if (character >= start && character <= start + m[2].length) return m[2];
        }
    }
    return null;
}

function findTemplateUsages(perlFile, line, name) {
    const root = getTemplateRoot();
    if (!root) return [];
    const usage = new RegExp(`\\$${escapeRegExp(name)}\\b`, 'g');

    const results = [];
    for (const template of cachedListing('template', root, listTemplateFiles)) {
        const lines = readLines(template);
        const document = { lineAt: n => ({ text: lines[n] }) };
        const found = [];
        for (let i = 0; i < lines.length; i++) {
            for (const m of lines[i].matchAll(usage)) {
                if (!findVariableDeclaration(document, name, i)) found.push({ file: template, line: i, character: m.index + 1 });
            }
        }
        if (found.length === 0) continue;
        if (!findPassedVariable(template, name).some(p => p.file === perlFile && p.line === line)) continue;
        results.push(...found);
    }
    return results;
}

function listIncludeCandidates(filePath) {
    const root = getTemplateRoot();
    if (!root || !isTemplateFile(filePath)) return [];
    const templates = cachedListing('template', root, listTemplateFiles);

    const candidates = [];
    const seen = new Set();
    let dir = path.dirname(filePath);
    for (let distance = 0; ; distance++) {
        for (const template of templates) {
            if (template === filePath || !isInside(dir, template)) continue;
            const name = path.relative(dir, template).split(path.sep).join('/');
            if (seen.has(name)) continue;
            seen.add(name);
            candidates.push({ name, distance });
        }
        if (dir === root || !isInside(root, dir)) break;
        dir = path.dirname(dir);
    }
    return candidates;
}

function listMacros(filePath, lines, visited = new Set()) {
    if (visited.has(filePath)) return [];
    visited.add(filePath);
    const names = [];
    for (const lineText of lines) {
        const m = lineText.match(/\bmacro\s+(\w+)/);
        if (m) names.push(m[1]);
        for (const ref of findTemplateReferences(lineText)) {
            const target = resolveTemplatePath(filePath, ref.name);
            if (target) names.push(...listMacros(target, readLines(target), visited));
        }
    }
    return names;
}

function listFunctionNamesInLines(lines) {
    const names = [];
    const blockStart = /\bfunction\b\s*\}?\s*(?:=>|\|\|=|=)\s*\{/;
    let depth = 0;
    for (const lineText of lines) {
        let scanFrom = 0;
        if (depth === 0) {
            const start = lineText.match(blockStart);
            if (!start) continue;
            scanFrom = start.index + start[0].length;
            depth = 1;
        }
        let topLevel = '';
        for (const ch of lineText.substring(scanFrom)) {
            if (ch === '}' || ch === ')' || ch === ']') depth--;
            if (depth <= 0) break;
            topLevel += depth === 1 ? ch : ' ';
            if (ch === '{' || ch === '(' || ch === '[') depth++;
        }
        if (depth < 0) depth = 0;
        for (const m of topLevel.matchAll(/(?:^|[\s{,])(['"]?)(\w+)\1\s*=>/g)) names.push(m[2]);
    }
    return names;
}

function listRegisteredFunctions() {
    const rootPath = workspace.getRootPath();
    if (!rootPath) return [];
    const libDir = path.join(rootPath, workspace.getSetting('libBasePath', 'app/lib'));

    const results = [];
    for (const filePath of cachedListing('perl', libDir, listPerlFiles)) {
        if (!derivedFromFile(filePath, 'usesXslate', lines => lines.some(lineText => lineText.includes('Text::Xslate')))) continue;
        for (const name of derivedFromFile(filePath, 'functionNames', listFunctionNamesInLines)) results.push({ name, file: filePath });
    }
    return results;
}

function hashKeyPattern(name) {
    const escaped = escapeRegExp(name);
    return new RegExp(`(?:^|[\\s{,(])['"]?${escaped}['"]?\\s*=>|\\{\\s*['"]?${escaped}['"]?\\s*\\}\\s*(?:\\|\\||//)?=(?![=~])`);
}

function findPassedVariable(filePath, name) {
    const templates = findIncludingTemplates(filePath);

    const includeArg = findIncludeArgument(templates.filter(t => t.file !== filePath), name);
    if (includeArg) return [includeArg];

    const key = hashKeyPattern(name);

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
    if (preferred.length > 0) return preferred;

    const startRegions = [];
    for (const { file, lines, refLines } of references) {
        for (const start of new Set(refLines.map(i => findEnclosingSub(lines, i)))) {
            if (start >= 0) startRegions.push(subRegionAt(file, lines, start));
        }
    }
    const inCallees = findKeyInCallees(startRegions, key, name);
    return inCallees.length > 0 ? inCallees : fileWide;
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
    hashKeyPattern,
    findHashKeyAt,
    findTemplateUsages,
    listIncludeCandidates,
    listMacros,
    listRegisteredFunctions,
    readLines,
    findParentClassFiles,
    findEnclosingSub,
    findSubRegion,
    findCalleeRegions,
    getDslClassMap,
};
